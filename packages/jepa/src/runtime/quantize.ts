import type {
  DenseLayerWeights,
  JepaBundle,
  JepaTopologySpec,
  JepaWeightsPayload,
  LayerNormWeights,
} from '../spec.js';

export type QuantizationDtype = 'float32' | 'float16' | 'int8';

export interface Int8QuantizedTensor {
  data: Int8Array;
  scale: number;
}

const MAGIC_0 = 0x4a; // 'J'
const MAGIC_1 = 0x45; // 'E'
const MAGIC_2 = 0x50; // 'P'
const MAGIC_3 = 0x41; // 'A'
const FORMAT_VERSION = 1;
const PREFIX_BYTES = 12; // 4 magic + 1 version + 1 dtype + 2 reserved + 4 uint32 headerLen

const DTYPE_TO_CODE: Record<QuantizationDtype, number> = {
  float32: 0,
  float16: 1,
  int8: 2,
};

const CODE_TO_DTYPE: Record<number, QuantizationDtype> = {
  0: 'float32',
  1: 'float16',
  2: 'int8',
};

const DTYPE_BYTES_PER_ELEM: Record<QuantizationDtype, number> = {
  float32: 4,
  float16: 2,
  int8: 1,
};

interface DenseLayerLayout {
  inDim: number;
  outDim: number;
  kernelScale?: number;
}

interface LayerNormLayout {
  dim: number;
  epsilon: number;
}

interface BinaryBundleHeader {
  version: 'jepa-bundle-v1';
  topology: JepaTopologySpec;
  metadata?: Record<string, unknown>;
  layout: {
    entityEncoders?: DenseLayerLayout[];
    encoderLayers: DenseLayerLayout[];
    encoderNorm?: LayerNormLayout;
    actionEmbed: DenseLayerLayout;
    predictorLayers: DenseLayerLayout[];
    predictorNorm?: LayerNormLayout;
    costLayers: DenseLayerLayout[];
    hazardLayers: DenseLayerLayout[];
    valueLayers?: DenseLayerLayout[];
    policyLayers?: DenseLayerLayout[];
  };
}

// Reusable 4-byte scratch buffer for allocation-free IEEE 754 float32 <-> float16 bit conversion
const _f32Buf = new ArrayBuffer(4);
const _f32View = new Float32Array(_f32Buf);
const _u32View = new Uint32Array(_f32Buf);

/**
 * Converts a JS number (IEEE 754 float32) to an IEEE 754 binary16 (uint16) bit pattern
 * using round-to-nearest-even. Handles ±0, subnormals, overflow to ±Inf, and NaN.
 */
export function float32ToFloat16(val: number): number {
  _f32View[0] = val;
  const bits = _u32View[0];

  const sign = (bits >>> 16) & 0x8000;
  const rawExp = (bits >>> 23) & 0xff;
  let mantissa = bits & 0x007fffff;

  // Infinity or NaN
  if (rawExp === 0xff) {
    if (mantissa !== 0) {
      return sign | 0x7e00 | (mantissa >>> 13);
    }
    return sign | 0x7c00;
  }

  let exp = rawExp - 127 + 15;

  // Overflow to ±Infinity
  if (exp >= 31) {
    return sign | 0x7c00;
  }

  // Subnormal or underflow to ±0
  if (exp <= 0) {
    if (exp < -10) {
      return sign;
    }
    mantissa |= 0x00800000; // restore implicit leading 1
    const shift = 14 - exp;
    const half = 1 << (shift - 1);
    const remainder = mantissa & ((1 << shift) - 1);
    let shifted = mantissa >>> shift;
    if (remainder > half || (remainder === half && (shifted & 1) !== 0)) {
      shifted += 1;
    }
    return sign | shifted;
  }

  // Normal number: round to nearest even
  const remainder = mantissa & 0x1fff;
  let hMantissa = mantissa >>> 13;
  if (remainder > 0x1000 || (remainder === 0x1000 && (hMantissa & 1) !== 0)) {
    hMantissa += 1;
    if (hMantissa === 0x0400) {
      hMantissa = 0;
      exp += 1;
      if (exp >= 31) {
        return sign | 0x7c00;
      }
    }
  }

  return sign | (exp << 10) | hMantissa;
}

/**
 * Converts an IEEE 754 binary16 (uint16) bit pattern back to a JS float32 number.
 */
export function float16ToFloat32(half: number): number {
  const h = half & 0xffff;
  const sign = (h & 0x8000) << 16;
  const exp = (h >>> 10) & 0x1f;
  const mantissa = h & 0x03ff;

  let bits: number;
  if (exp === 0) {
    if (mantissa === 0) {
      bits = sign;
    } else {
      let m = mantissa;
      let e = -14;
      while ((m & 0x0400) === 0) {
        m <<= 1;
        e -= 1;
      }
      m &= 0x03ff;
      bits = sign | ((e + 127) << 23) | (m << 13);
    }
  } else if (exp === 31) {
    bits = sign | 0x7f800000 | (mantissa << 13);
  } else {
    bits = sign | ((exp - 15 + 127) << 23) | (mantissa << 13);
  }

  _u32View[0] = bits >>> 0;
  return _f32View[0];
}

/**
 * Symmetric per-tensor Int8 quantization: `scale = maxAbs / 127`, values clamped to `[-127, 127]`.
 */
export function quantizeInt8Symmetric(values: ArrayLike<number>): Int8QuantizedTensor {
  const len = values.length;
  const data = new Int8Array(len);
  let maxAbs = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.abs(values[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs === 0) {
    return { data, scale: 0 };
  }
  const scale = Math.fround(maxAbs / 127);
  const invScale = 1 / scale;
  for (let i = 0; i < len; i++) {
    const q = Math.round(values[i] * invScale);
    data[i] = q > 127 ? 127 : q < -127 ? -127 : q;
  }
  return { data, scale };
}

/**
 * Dequantizes a symmetric per-tensor Int8 tensor back to float numbers.
 */
export function dequantizeInt8Symmetric(data: Int8Array, scale: number): number[] {
  const out = new Array<number>(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] * scale;
  }
  return out;
}

interface PreparedDense {
  layout: DenseLayerLayout;
  kernel: number[];
  kernelInt8?: Int8Array;
  bias: number[];
}

function prepareDense(layer: DenseLayerWeights, dtype: QuantizationDtype): PreparedDense {
  const expectedKernelLen = layer.inDim * layer.outDim;
  if (layer.kernel.length !== expectedKernelLen) {
    throw new Error(
      `[IgnitionJEPA Runtime] Dense kernel length mismatch: expected ${expectedKernelLen}, got ${layer.kernel.length}.`,
    );
  }
  if (layer.bias.length !== layer.outDim) {
    throw new Error(
      `[IgnitionJEPA Runtime] Dense bias length mismatch: expected ${layer.outDim}, got ${layer.bias.length}.`,
    );
  }
  if (dtype === 'int8') {
    const q = quantizeInt8Symmetric(layer.kernel);
    return {
      layout: { inDim: layer.inDim, outDim: layer.outDim, kernelScale: q.scale },
      kernel: layer.kernel,
      kernelInt8: q.data,
      bias: layer.bias,
    };
  }
  return {
    layout: { inDim: layer.inDim, outDim: layer.outDim },
    kernel: layer.kernel,
    bias: layer.bias,
  };
}

function validateLayerNorm(ln: LayerNormWeights): LayerNormLayout {
  if (ln.gamma.length !== ln.dim || ln.beta.length !== ln.dim) {
    throw new Error(
      `[IgnitionJEPA Runtime] LayerNorm length mismatch: expected dim=${ln.dim}, got gamma=${ln.gamma.length}, beta=${ln.beta.length}.`,
    );
  }
  return { dim: ln.dim, epsilon: ln.epsilon };
}

function denseByteSize(layout: DenseLayerLayout, dtype: QuantizationDtype): number {
  const kernelBytes = layout.inDim * layout.outDim * DTYPE_BYTES_PER_ELEM[dtype];
  const biasBytes = layout.outDim * 4; // bias kept in Float32 for accuracy
  return kernelBytes + biasBytes;
}

function layerNormByteSize(layout: LayerNormLayout): number {
  return layout.dim * 2 * 4; // gamma + beta kept in Float32 for accuracy
}

function writeDense(
  view: DataView,
  bytes: Uint8Array,
  offset: number,
  prepared: PreparedDense,
  dtype: QuantizationDtype,
): number {
  let cursor = offset;
  const kernelLen = prepared.kernel.length;

  if (dtype === 'float32') {
    for (let i = 0; i < kernelLen; i++) {
      view.setFloat32(cursor, prepared.kernel[i], true);
      cursor += 4;
    }
  } else if (dtype === 'float16') {
    for (let i = 0; i < kernelLen; i++) {
      view.setUint16(cursor, float32ToFloat16(prepared.kernel[i]), true);
      cursor += 2;
    }
  } else {
    const q = prepared.kernelInt8!;
    bytes.set(new Uint8Array(q.buffer, q.byteOffset, q.byteLength), cursor);
    cursor += kernelLen;
  }

  const bias = prepared.bias;
  for (let i = 0; i < bias.length; i++) {
    view.setFloat32(cursor, bias[i], true);
    cursor += 4;
  }
  return cursor;
}

function writeLayerNorm(view: DataView, offset: number, ln: LayerNormWeights): number {
  let cursor = offset;
  for (let i = 0; i < ln.dim; i++) {
    view.setFloat32(cursor, ln.gamma[i], true);
    cursor += 4;
  }
  for (let i = 0; i < ln.dim; i++) {
    view.setFloat32(cursor, ln.beta[i], true);
    cursor += 4;
  }
  return cursor;
}

function readDense(
  view: DataView,
  bytes: Uint8Array,
  offset: number,
  layout: DenseLayerLayout,
  dtype: QuantizationDtype,
): { layer: DenseLayerWeights; nextOffset: number } {
  let cursor = offset;
  const kernelLen = layout.inDim * layout.outDim;
  let kernel: number[];

  if (dtype === 'float32') {
    kernel = new Array<number>(kernelLen);
    for (let i = 0; i < kernelLen; i++) {
      kernel[i] = view.getFloat32(cursor, true);
      cursor += 4;
    }
  } else if (dtype === 'float16') {
    kernel = new Array<number>(kernelLen);
    for (let i = 0; i < kernelLen; i++) {
      kernel[i] = float16ToFloat32(view.getUint16(cursor, true));
      cursor += 2;
    }
  } else {
    const scale = layout.kernelScale ?? 0;
    const q = new Int8Array(bytes.buffer, bytes.byteOffset + cursor, kernelLen);
    kernel = dequantizeInt8Symmetric(q, scale);
    cursor += kernelLen;
  }

  const bias = new Array<number>(layout.outDim);
  for (let i = 0; i < layout.outDim; i++) {
    bias[i] = view.getFloat32(cursor, true);
    cursor += 4;
  }

  return {
    layer: {
      inDim: layout.inDim,
      outDim: layout.outDim,
      kernel,
      bias,
    },
    nextOffset: cursor,
  };
}

function readLayerNorm(
  view: DataView,
  offset: number,
  layout: LayerNormLayout,
): { norm: LayerNormWeights; nextOffset: number } {
  let cursor = offset;
  const gamma = new Array<number>(layout.dim);
  for (let i = 0; i < layout.dim; i++) {
    gamma[i] = view.getFloat32(cursor, true);
    cursor += 4;
  }
  const beta = new Array<number>(layout.dim);
  for (let i = 0; i < layout.dim; i++) {
    beta[i] = view.getFloat32(cursor, true);
    cursor += 4;
  }
  return {
    norm: {
      dim: layout.dim,
      gamma,
      beta,
      epsilon: layout.epsilon,
    },
    nextOffset: cursor,
  };
}

/**
 * Encodes a `JepaBundle` into the compact binary JEPA wire format (`"JEPA"` v1).
 *
 * Wire layout:
 * - `[0..3]`  Magic `"JEPA"` (4 bytes)
 * - `[4]`     Format version `1` (uint8)
 * - `[5]`     Dtype code (`0=float32`, `1=float16`, `2=int8`, uint8)
 * - `[6..7]`  Reserved (2 zero bytes)
 * - `[8..11]` Header length in bytes (uint32 little-endian)
 * - `[12..12+headerLen-1]` UTF-8 JSON header (topology, metadata, layer layout + int8 scales)
 * - `[12+headerLen..]`     Packed binary tensor payload (quantized dense kernels + float32 biases & LayerNorm)
 */
export function encodeQuantizedJepaBundle(
  bundle: JepaBundle,
  dtype: QuantizationDtype = 'float16',
): Uint8Array {
  if (!bundle || bundle.version !== 'jepa-bundle-v1' || !bundle.topology || !bundle.weights) {
    throw new Error('[IgnitionJEPA Runtime] Invalid JepaBundle for binary encoding.');
  }
  const dtypeCode = DTYPE_TO_CODE[dtype];
  if (dtypeCode === undefined) {
    throw new Error(`[IgnitionJEPA Runtime] Unsupported quantization dtype: ${String(dtype)}.`);
  }

  const { weights } = bundle;
  const entityEncoders = weights.entityEncoders?.map((l) => prepareDense(l, dtype));
  const encoderLayers = weights.encoderLayers.map((l) => prepareDense(l, dtype));
  const encoderNormLayout = weights.encoderNorm ? validateLayerNorm(weights.encoderNorm) : undefined;
  const actionEmbed = prepareDense(weights.actionEmbed, dtype);
  const predictorLayers = weights.predictorLayers.map((l) => prepareDense(l, dtype));
  const predictorNormLayout = weights.predictorNorm
    ? validateLayerNorm(weights.predictorNorm)
    : undefined;
  const costLayers = weights.costLayers.map((l) => prepareDense(l, dtype));
  const hazardLayers = weights.hazardLayers.map((l) => prepareDense(l, dtype));
  const valueLayers = weights.valueLayers?.map((l) => prepareDense(l, dtype));
  const policyLayers = weights.policyLayers?.map((l) => prepareDense(l, dtype));

  const header: BinaryBundleHeader = {
    version: 'jepa-bundle-v1',
    topology: bundle.topology,
    ...(bundle.metadata !== undefined ? { metadata: bundle.metadata } : {}),
    layout: {
      ...(entityEncoders ? { entityEncoders: entityEncoders.map((p) => p.layout) } : {}),
      encoderLayers: encoderLayers.map((p) => p.layout),
      ...(encoderNormLayout ? { encoderNorm: encoderNormLayout } : {}),
      actionEmbed: actionEmbed.layout,
      predictorLayers: predictorLayers.map((p) => p.layout),
      ...(predictorNormLayout ? { predictorNorm: predictorNormLayout } : {}),
      costLayers: costLayers.map((p) => p.layout),
      hazardLayers: hazardLayers.map((p) => p.layout),
      ...(valueLayers ? { valueLayers: valueLayers.map((p) => p.layout) } : {}),
      ...(policyLayers ? { policyLayers: policyLayers.map((p) => p.layout) } : {}),
    },
  };

  const headerBytes = new TextEncoder().encode(JSON.stringify(header));

  let payloadBytes = 0;
  if (entityEncoders) {
    for (const p of entityEncoders) payloadBytes += denseByteSize(p.layout, dtype);
  }
  for (const p of encoderLayers) payloadBytes += denseByteSize(p.layout, dtype);
  if (encoderNormLayout) payloadBytes += layerNormByteSize(encoderNormLayout);
  payloadBytes += denseByteSize(actionEmbed.layout, dtype);
  for (const p of predictorLayers) payloadBytes += denseByteSize(p.layout, dtype);
  if (predictorNormLayout) payloadBytes += layerNormByteSize(predictorNormLayout);
  for (const p of costLayers) payloadBytes += denseByteSize(p.layout, dtype);
  for (const p of hazardLayers) payloadBytes += denseByteSize(p.layout, dtype);
  if (valueLayers) {
    for (const p of valueLayers) payloadBytes += denseByteSize(p.layout, dtype);
  }
  if (policyLayers) {
    for (const p of policyLayers) payloadBytes += denseByteSize(p.layout, dtype);
  }

  const totalBytes = PREFIX_BYTES + headerBytes.byteLength + payloadBytes;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  // Prefix
  out[0] = MAGIC_0;
  out[1] = MAGIC_1;
  out[2] = MAGIC_2;
  out[3] = MAGIC_3;
  out[4] = FORMAT_VERSION;
  out[5] = dtypeCode;
  out[6] = 0;
  out[7] = 0;
  view.setUint32(8, headerBytes.byteLength, true);

  // Header JSON
  out.set(headerBytes, PREFIX_BYTES);

  // Tensor payload
  let cursor = PREFIX_BYTES + headerBytes.byteLength;
  if (entityEncoders) {
    for (const p of entityEncoders) cursor = writeDense(view, out, cursor, p, dtype);
  }
  for (const p of encoderLayers) cursor = writeDense(view, out, cursor, p, dtype);
  if (weights.encoderNorm) cursor = writeLayerNorm(view, cursor, weights.encoderNorm);
  cursor = writeDense(view, out, cursor, actionEmbed, dtype);
  for (const p of predictorLayers) cursor = writeDense(view, out, cursor, p, dtype);
  if (weights.predictorNorm) cursor = writeLayerNorm(view, cursor, weights.predictorNorm);
  for (const p of costLayers) cursor = writeDense(view, out, cursor, p, dtype);
  for (const p of hazardLayers) cursor = writeDense(view, out, cursor, p, dtype);
  if (valueLayers) {
    for (const p of valueLayers) cursor = writeDense(view, out, cursor, p, dtype);
  }
  if (policyLayers) {
    for (const p of policyLayers) cursor = writeDense(view, out, cursor, p, dtype);
  }

  return out;
}

/**
 * Decodes a binary JEPA bundle (`"JEPA"` v1) back into a `JepaBundle`.
 */
export function decodeQuantizedJepaBundle(bytes: Uint8Array): JepaBundle {
  if (!bytes || bytes.byteLength < PREFIX_BYTES) {
    throw new Error('[IgnitionJEPA Runtime] Binary JEPA bundle is truncated (missing header prefix).');
  }
  if (
    bytes[0] !== MAGIC_0 ||
    bytes[1] !== MAGIC_1 ||
    bytes[2] !== MAGIC_2 ||
    bytes[3] !== MAGIC_3
  ) {
    throw new Error('[IgnitionJEPA Runtime] Invalid binary JEPA bundle magic bytes.');
  }

  const formatVersion = bytes[4];
  if (formatVersion !== FORMAT_VERSION) {
    throw new Error(
      `[IgnitionJEPA Runtime] Unsupported binary JEPA format version: ${formatVersion}.`,
    );
  }

  const dtype = CODE_TO_DTYPE[bytes[5]];
  if (!dtype) {
    throw new Error(`[IgnitionJEPA Runtime] Unsupported binary JEPA dtype code: ${bytes[5]}.`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(8, true);
  const payloadStart = PREFIX_BYTES + headerLen;
  if (payloadStart > bytes.byteLength) {
    throw new Error('[IgnitionJEPA Runtime] Binary JEPA bundle is truncated (header exceeds buffer).');
  }

  const headerJson = new TextDecoder().decode(bytes.subarray(PREFIX_BYTES, payloadStart));
  const header = JSON.parse(headerJson) as BinaryBundleHeader;
  if (!header || header.version !== 'jepa-bundle-v1' || !header.topology || !header.layout) {
    throw new Error('[IgnitionJEPA Runtime] Invalid binary JEPA bundle header.');
  }

  const { layout } = header;

  let expectedPayloadBytes = 0;
  if (layout.entityEncoders) {
    for (const l of layout.entityEncoders) expectedPayloadBytes += denseByteSize(l, dtype);
  }
  for (const l of layout.encoderLayers) expectedPayloadBytes += denseByteSize(l, dtype);
  if (layout.encoderNorm) expectedPayloadBytes += layerNormByteSize(layout.encoderNorm);
  expectedPayloadBytes += denseByteSize(layout.actionEmbed, dtype);
  for (const l of layout.predictorLayers) expectedPayloadBytes += denseByteSize(l, dtype);
  if (layout.predictorNorm) expectedPayloadBytes += layerNormByteSize(layout.predictorNorm);
  for (const l of layout.costLayers) expectedPayloadBytes += denseByteSize(l, dtype);
  for (const l of layout.hazardLayers) expectedPayloadBytes += denseByteSize(l, dtype);
  if (layout.valueLayers) {
    for (const l of layout.valueLayers) expectedPayloadBytes += denseByteSize(l, dtype);
  }
  if (layout.policyLayers) {
    for (const l of layout.policyLayers) expectedPayloadBytes += denseByteSize(l, dtype);
  }

  if (payloadStart + expectedPayloadBytes > bytes.byteLength) {
    throw new Error(
      `[IgnitionJEPA Runtime] Binary JEPA bundle is truncated (expected ${payloadStart + expectedPayloadBytes} bytes, got ${bytes.byteLength}).`,
    );
  }

  let cursor = payloadStart;

  let entityEncoders: DenseLayerWeights[] | undefined;
  if (layout.entityEncoders) {
    entityEncoders = [];
    for (const l of layout.entityEncoders) {
      const res = readDense(view, bytes, cursor, l, dtype);
      entityEncoders.push(res.layer);
      cursor = res.nextOffset;
    }
  }

  const encoderLayers: DenseLayerWeights[] = [];
  for (const l of layout.encoderLayers) {
    const res = readDense(view, bytes, cursor, l, dtype);
    encoderLayers.push(res.layer);
    cursor = res.nextOffset;
  }

  let encoderNorm: LayerNormWeights | undefined;
  if (layout.encoderNorm) {
    const res = readLayerNorm(view, cursor, layout.encoderNorm);
    encoderNorm = res.norm;
    cursor = res.nextOffset;
  }

  const actionEmbedRes = readDense(view, bytes, cursor, layout.actionEmbed, dtype);
  const actionEmbed = actionEmbedRes.layer;
  cursor = actionEmbedRes.nextOffset;

  const predictorLayers: DenseLayerWeights[] = [];
  for (const l of layout.predictorLayers) {
    const res = readDense(view, bytes, cursor, l, dtype);
    predictorLayers.push(res.layer);
    cursor = res.nextOffset;
  }

  let predictorNorm: LayerNormWeights | undefined;
  if (layout.predictorNorm) {
    const res = readLayerNorm(view, cursor, layout.predictorNorm);
    predictorNorm = res.norm;
    cursor = res.nextOffset;
  }

  const costLayers: DenseLayerWeights[] = [];
  for (const l of layout.costLayers) {
    const res = readDense(view, bytes, cursor, l, dtype);
    costLayers.push(res.layer);
    cursor = res.nextOffset;
  }

  const hazardLayers: DenseLayerWeights[] = [];
  for (const l of layout.hazardLayers) {
    const res = readDense(view, bytes, cursor, l, dtype);
    hazardLayers.push(res.layer);
    cursor = res.nextOffset;
  }

  let valueLayers: DenseLayerWeights[] | undefined;
  if (layout.valueLayers) {
    valueLayers = [];
    for (const l of layout.valueLayers) {
      const res = readDense(view, bytes, cursor, l, dtype);
      valueLayers.push(res.layer);
      cursor = res.nextOffset;
    }
  }

  let policyLayers: DenseLayerWeights[] | undefined;
  if (layout.policyLayers) {
    policyLayers = [];
    for (const l of layout.policyLayers) {
      const res = readDense(view, bytes, cursor, l, dtype);
      policyLayers.push(res.layer);
      cursor = res.nextOffset;
    }
  }

  const weights: JepaWeightsPayload = {
    ...(entityEncoders ? { entityEncoders } : {}),
    encoderLayers,
    ...(encoderNorm ? { encoderNorm } : {}),
    actionEmbed,
    predictorLayers,
    ...(predictorNorm ? { predictorNorm } : {}),
    costLayers,
    hazardLayers,
    ...(valueLayers ? { valueLayers } : {}),
    ...(policyLayers ? { policyLayers } : {}),
  };

  return {
    version: 'jepa-bundle-v1',
    topology: header.topology,
    weights,
    ...(header.metadata !== undefined ? { metadata: header.metadata } : {}),
  };
}
