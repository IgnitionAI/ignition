import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { JepaBundle } from '@ignitionai/jepa';

export interface JepaOnnxExportOptions {
  /** ONNX opset version (must be an integer >= 11; default: 17) */
  opset?: number;
}

export interface JepaOnnxExportResult {
  /** Resolved output directory containing jepa_bundle.json and build_jepa_onnx.py */
  outputDir: string;
  /** Path to the serialized JEPA bundle JSON file */
  bundlePath: string;
  /** Path to the generated pure-Python ONNX builder script */
  pythonScriptPath: string;
  /** Expected paths of the 3 ONNX graphs produced by running build_jepa_onnx.py */
  onnxPaths: {
    encoder: string;
    predictor: string;
    heads: string;
  };
  /** Shell script (bash) that runs build_jepa_onnx.py to build the 3 .onnx models */
  conversionScript: string;
}

function validateOpset(opset: number): void {
  if (!Number.isInteger(opset) || opset < 11) {
    throw new Error('[ONNX] opset must be a positive integer >= 11.');
  }
}

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

/**
 * Generates the bash script that invokes `build_jepa_onnx.py` to compile a
 * `jepa_bundle.json` file into `encoder.onnx`, `predictor.onnx`, and `heads.onnx`.
 *
 * All paths are safely single-quoted to prevent shell expansion, and `opset`
 * is validated to be an integer >= 11.
 */
export function generateJepaOnnxBuildScript(
  bundlePath: string,
  outputDir: string,
  opset = 17,
): string {
  validateOpset(opset);

  const scriptPath = path.join(outputDir, 'build_jepa_onnx.py');
  return `#!/bin/bash
# IgnitionAI — JEPA Bundle to ONNX (encoder.onnx, predictor.onnx, heads.onnx).
# Pure onnx + numpy builder — no TensorFlow or Keras required.
# Install dependencies: pip install onnx numpy
set -euo pipefail

BUNDLE_PATH=${shellQuote(bundlePath)}
OUTPUT_DIR=${shellQuote(outputDir)}
SCRIPT_PATH=${shellQuote(scriptPath)}
PYTHON="\${PYTHON:-python3}"
mkdir -p "$OUTPUT_DIR"

"$PYTHON" "$SCRIPT_PATH" \\
  --bundle "$BUNDLE_PATH" \\
  --output-dir "$OUTPUT_DIR" \\
  --opset ${opset}
printf 'ONNX JEPA models saved to: %s\\n' "$OUTPUT_DIR"
`;
}

/**
 * Returns the standalone Python script (`build_jepa_onnx.py`) that builds
 * `encoder.onnx`, `predictor.onnx`, and `heads.onnx` directly from a
 * `jepa_bundle.json` using only `onnx` and `numpy`.
 */
export function generateJepaOnnxPythonScript(): string {
  return `#!/usr/bin/env python3
"""
IgnitionAI — Build validated ONNX graphs directly from jepa_bundle.json.

Uses only pure \`onnx\` (onnx.helper / onnx.numpy_helper) and \`numpy\`.
No TensorFlow, Keras, or PyTorch installation is required.

Outputs in --output-dir:
  - encoder.onnx   (inputs: obs [batch, obs_dim] -> outputs: z [batch, latent_dim])
  - predictor.onnx (inputs: z [batch, latent_dim], action [batch, action_dim] -> outputs: z_next [batch, latent_dim])
  - heads.onnx     (inputs: z [batch, latent_dim] -> outputs: cost [batch, 1], hazard_prob [batch, 1])
"""

import argparse
import json
import math
import os
from typing import Dict, List, Tuple

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper


def resolve_ir_version(opset: int) -> int:
    # Pin IR version to match the requested opset rather than the installed onnx
    # package's newest IR version (e.g. onnx 1.24 defaults to IR 14, which
    # onnxruntime-node 1.24 rejects because max supported IR is 13).
    if opset <= 14:
        return 7
    if opset <= 18:
        return 8
    if opset <= 20:
        return 9
    return 10


def add_initializer(
    initializers: List[onnx.TensorProto],
    name: str,
    array: np.ndarray,
) -> str:
    initializers.append(numpy_helper.from_array(array, name=name))
    return name


def add_dense(
    nodes: List[onnx.NodeProto],
    initializers: List[onnx.TensorProto],
    x: str,
    layer: Dict,
    prefix: str,
    out_name: str,
) -> str:
    in_dim = int(layer["inDim"])
    out_dim = int(layer["outDim"])
    kernel = np.asarray(layer["kernel"], dtype=np.float32).reshape(in_dim, out_dim)
    bias = np.asarray(layer["bias"], dtype=np.float32).reshape(out_dim)

    w_name = add_initializer(initializers, f"{prefix}_W", kernel)
    b_name = add_initializer(initializers, f"{prefix}_b", bias)
    mm_name = f"{prefix}_mm"

    nodes.append(helper.make_node("MatMul", [x, w_name], [mm_name], name=f"{prefix}_matmul"))
    nodes.append(helper.make_node("Add", [mm_name, b_name], [out_name], name=f"{prefix}_add"))
    return out_name


def add_activation(
    nodes: List[onnx.NodeProto],
    initializers: List[onnx.TensorProto],
    x: str,
    activation: str,
    prefix: str,
    out_name: str,
) -> str:
    if activation == "relu":
        nodes.append(helper.make_node("Relu", [x], [out_name], name=f"{prefix}_relu"))
        return out_name
    if activation == "tanh":
        nodes.append(helper.make_node("Tanh", [x], [out_name], name=f"{prefix}_tanh"))
        return out_name
    if activation == "gelu":
        # Fast tanh GELU approximation matching @ignitionai/jepa ops.ts & model-tfjs.ts:
        # 0.5 * x * (1 + tanh(sqrt(2 / pi) * (x + 0.044715 * x^3)))
        c_cubic = add_initializer(initializers, f"{prefix}_gelu_c3", np.asarray(0.044715, dtype=np.float32))
        c_scale = add_initializer(
            initializers,
            f"{prefix}_gelu_scale",
            np.asarray(math.sqrt(2.0 / math.pi), dtype=np.float32),
        )
        c_one = add_initializer(initializers, f"{prefix}_gelu_one", np.asarray(1.0, dtype=np.float32))
        c_half = add_initializer(initializers, f"{prefix}_gelu_half", np.asarray(0.5, dtype=np.float32))

        x2 = f"{prefix}_x2"
        x3 = f"{prefix}_x3"
        x3_scaled = f"{prefix}_x3_scaled"
        inner_sum = f"{prefix}_inner_sum"
        inner_scaled = f"{prefix}_inner_scaled"
        tanh_out = f"{prefix}_tanh"
        one_plus = f"{prefix}_one_plus"
        x_mul = f"{prefix}_x_mul"

        nodes.append(helper.make_node("Mul", [x, x], [x2], name=f"{prefix}_mul_x2"))
        nodes.append(helper.make_node("Mul", [x2, x], [x3], name=f"{prefix}_mul_x3"))
        nodes.append(helper.make_node("Mul", [x3, c_cubic], [x3_scaled], name=f"{prefix}_mul_c3"))
        nodes.append(helper.make_node("Add", [x, x3_scaled], [inner_sum], name=f"{prefix}_add_inner"))
        nodes.append(helper.make_node("Mul", [inner_sum, c_scale], [inner_scaled], name=f"{prefix}_mul_scale"))
        nodes.append(helper.make_node("Tanh", [inner_scaled], [tanh_out], name=f"{prefix}_tanh"))
        nodes.append(helper.make_node("Add", [tanh_out, c_one], [one_plus], name=f"{prefix}_add_one"))
        nodes.append(helper.make_node("Mul", [x, one_plus], [x_mul], name=f"{prefix}_mul_x"))
        nodes.append(helper.make_node("Mul", [x_mul, c_half], [out_name], name=f"{prefix}_mul_half"))
        return out_name
    raise ValueError(f"Unsupported activation: {activation}")


def add_reduce_mean(
    nodes: List[onnx.NodeProto],
    initializers: List[onnx.TensorProto],
    x: str,
    axis: int,
    keepdims: int,
    opset: int,
    prefix: str,
    out_name: str,
) -> str:
    if opset >= 18:
        axes_name = add_initializer(initializers, f"{prefix}_axes", np.asarray([axis], dtype=np.int64))
        nodes.append(
            helper.make_node(
                "ReduceMean",
                [x, axes_name],
                [out_name],
                keepdims=keepdims,
                name=f"{prefix}_reduce_mean",
            )
        )
    else:
        nodes.append(
            helper.make_node(
                "ReduceMean",
                [x],
                [out_name],
                axes=[axis],
                keepdims=keepdims,
                name=f"{prefix}_reduce_mean",
            )
        )
    return out_name


def add_layer_norm(
    nodes: List[onnx.NodeProto],
    initializers: List[onnx.TensorProto],
    x: str,
    norm: Dict,
    opset: int,
    prefix: str,
    out_name: str,
) -> str:
    dim = int(norm["dim"])
    gamma = np.asarray(norm["gamma"], dtype=np.float32).reshape(dim)
    beta = np.asarray(norm["beta"], dtype=np.float32).reshape(dim)
    eps = np.asarray(float(norm["epsilon"]), dtype=np.float32)

    gamma_name = add_initializer(initializers, f"{prefix}_gamma", gamma)
    beta_name = add_initializer(initializers, f"{prefix}_beta", beta)
    eps_name = add_initializer(initializers, f"{prefix}_eps", eps)

    mean_name = add_reduce_mean(nodes, initializers, x, -1, 1, opset, f"{prefix}_mean", f"{prefix}_mean_out")
    centered = f"{prefix}_centered"
    sq = f"{prefix}_sq"
    var_eps = f"{prefix}_var_eps"
    std = f"{prefix}_std"
    normed = f"{prefix}_normed"
    scaled = f"{prefix}_scaled"

    nodes.append(helper.make_node("Sub", [x, mean_name], [centered], name=f"{prefix}_sub_mean"))
    nodes.append(helper.make_node("Mul", [centered, centered], [sq], name=f"{prefix}_sq_op"))
    var_name = add_reduce_mean(nodes, initializers, sq, -1, 1, opset, f"{prefix}_var", f"{prefix}_var_out")
    nodes.append(helper.make_node("Add", [var_name, eps_name], [var_eps], name=f"{prefix}_add_eps"))
    nodes.append(helper.make_node("Sqrt", [var_eps], [std], name=f"{prefix}_sqrt"))
    nodes.append(helper.make_node("Div", [centered, std], [normed], name=f"{prefix}_div"))
    nodes.append(helper.make_node("Mul", [normed, gamma_name], [scaled], name=f"{prefix}_mul_gamma"))
    nodes.append(helper.make_node("Add", [scaled, beta_name], [out_name], name=f"{prefix}_add_beta"))
    return out_name


def add_slice_cols(
    nodes: List[onnx.NodeProto],
    initializers: List[onnx.TensorProto],
    x: str,
    start: int,
    length: int,
    prefix: str,
    out_name: str,
) -> str:
    starts = add_initializer(initializers, f"{prefix}_starts", np.asarray([start], dtype=np.int64))
    ends = add_initializer(initializers, f"{prefix}_ends", np.asarray([start + length], dtype=np.int64))
    axes = add_initializer(initializers, f"{prefix}_axes", np.asarray([1], dtype=np.int64))
    nodes.append(helper.make_node("Slice", [x, starts, ends, axes], [out_name], name=f"{prefix}_slice"))
    return out_name


def build_encoder_model(bundle: Dict, opset: int) -> onnx.ModelProto:
    enc_spec = bundle["topology"]["encoder"]
    weights = bundle["weights"]
    obs_dim = int(enc_spec["obsDim"])
    latent_dim = int(enc_spec["latentDim"])
    activation = enc_spec["activation"]

    nodes: List[onnx.NodeProto] = []
    initializers: List[onnx.TensorProto] = []

    current = "obs"

    groups = enc_spec.get("groups") or []
    entity_groups = [g for g in groups if g.get("kind") == "entity_set"]
    non_entity_groups = [g for g in groups if g.get("kind") != "entity_set"]

    if enc_spec.get("mode") == "structured" and len(entity_groups) > 0:
        entity_encoders = weights.get("entityEncoders") or []
        if len(entity_encoders) != len(entity_groups):
            raise ValueError(
                f"Expected {len(entity_groups)} entityEncoders, got {len(entity_encoders)}"
            )

        concat_inputs: List[str] = []

        for idx, grp in enumerate(non_entity_groups):
            start, length = int(grp["slice"][0]), int(grp["slice"][1])
            sliced = add_slice_cols(
                nodes,
                initializers,
                current,
                start,
                length,
                f"enc_non_entity_{idx}",
                f"enc_non_entity_{idx}_out",
            )
            concat_inputs.append(sliced)

        for idx, (grp, ent_layer) in enumerate(zip(entity_groups, entity_encoders)):
            start = int(grp["slice"][0])
            entity_dim = int(grp["entityDim"])
            max_entities = int(grp["maxEntities"])
            total_len = max_entities * entity_dim

            sliced = add_slice_cols(
                nodes,
                initializers,
                current,
                start,
                total_len,
                f"enc_entity_{idx}",
                f"enc_entity_{idx}_flat",
            )
            shape_name = add_initializer(
                initializers,
                f"enc_entity_{idx}_shape",
                np.asarray([-1, max_entities, entity_dim], dtype=np.int64),
            )
            reshaped = f"enc_entity_{idx}_reshaped"
            nodes.append(
                helper.make_node("Reshape", [sliced, shape_name], [reshaped], name=f"enc_entity_{idx}_reshape")
            )
            dense_out = add_dense(
                nodes,
                initializers,
                reshaped,
                ent_layer,
                f"enc_entity_{idx}_dense",
                f"enc_entity_{idx}_dense_out",
            )
            act_out = add_activation(
                nodes,
                initializers,
                dense_out,
                activation,
                f"enc_entity_{idx}_act",
                f"enc_entity_{idx}_act_out",
            )
            pooled = add_reduce_mean(
                nodes,
                initializers,
                act_out,
                axis=1,
                keepdims=0,
                opset=opset,
                prefix=f"enc_entity_{idx}_pool",
                out_name=f"enc_entity_{idx}_pooled",
            )
            concat_inputs.append(pooled)

        if len(concat_inputs) == 1:
            current = concat_inputs[0]
        else:
            current = "enc_structured_input"
            nodes.append(helper.make_node("Concat", concat_inputs, [current], axis=1, name="enc_structured_concat"))

    enc_layers = weights["encoderLayers"]
    has_norm = weights.get("encoderNorm") is not None

    for i, layer in enumerate(enc_layers):
        is_last = i == len(enc_layers) - 1
        dense_out_name = "z" if (is_last and not has_norm) else f"enc_dense_{i}_out"
        current = add_dense(nodes, initializers, current, layer, f"enc_dense_{i}", dense_out_name)
        if not is_last:
            current = add_activation(nodes, initializers, current, activation, f"enc_act_{i}", f"enc_act_{i}_out")

    if has_norm:
        current = add_layer_norm(nodes, initializers, current, weights["encoderNorm"], opset, "enc_norm", "z")

    graph = helper.make_graph(
        nodes,
        "ignition_jepa_encoder",
        [helper.make_tensor_value_info("obs", TensorProto.FLOAT, ["batch", obs_dim])],
        [helper.make_tensor_value_info("z", TensorProto.FLOAT, ["batch", latent_dim])],
        initializer=initializers,
    )
    model = helper.make_model(
        graph,
        opset_imports=[helper.make_opsetid("", opset)],
        ir_version=resolve_ir_version(opset),
    )
    onnx.checker.check_model(model)
    return model


def build_predictor_model(bundle: Dict, opset: int) -> onnx.ModelProto:
    pred_spec = bundle["topology"]["predictor"]
    weights = bundle["weights"]
    latent_dim = int(pred_spec["latentDim"])
    action_dim = int(pred_spec["actionDim"])
    activation = pred_spec["activation"]
    residual = bool(pred_spec["residual"])

    nodes: List[onnx.NodeProto] = []
    initializers: List[onnx.TensorProto] = []

    act_dense = add_dense(nodes, initializers, "action", weights["actionEmbed"], "pred_act_embed", "pred_act_dense")
    act_emb = add_activation(nodes, initializers, act_dense, activation, "pred_act_act", "pred_act_emb")

    pred_in = "pred_concat_in"
    nodes.append(helper.make_node("Concat", ["z", act_emb], [pred_in], axis=1, name="pred_concat"))

    pred_layers = weights["predictorLayers"]
    has_norm = weights.get("predictorNorm") is not None
    current = pred_in

    for i, layer in enumerate(pred_layers):
        is_last = i == len(pred_layers) - 1
        final_direct = is_last and not residual and not has_norm
        dense_out_name = "z_next" if final_direct else f"pred_dense_{i}_out"
        current = add_dense(nodes, initializers, current, layer, f"pred_dense_{i}", dense_out_name)
        if not is_last:
            current = add_activation(nodes, initializers, current, activation, f"pred_act_{i}", f"pred_act_{i}_out")

    if residual:
        res_out = "z_next" if not has_norm else "pred_residual_out"
        nodes.append(helper.make_node("Add", [current, "z"], [res_out], name="pred_residual_add"))
        current = res_out

    if has_norm:
        current = add_layer_norm(nodes, initializers, current, weights["predictorNorm"], opset, "pred_norm", "z_next")

    graph = helper.make_graph(
        nodes,
        "ignition_jepa_predictor",
        [
            helper.make_tensor_value_info("z", TensorProto.FLOAT, ["batch", latent_dim]),
            helper.make_tensor_value_info("action", TensorProto.FLOAT, ["batch", action_dim]),
        ],
        [helper.make_tensor_value_info("z_next", TensorProto.FLOAT, ["batch", latent_dim])],
        initializer=initializers,
    )
    model = helper.make_model(
        graph,
        opset_imports=[helper.make_opsetid("", opset)],
        ir_version=resolve_ir_version(opset),
    )
    onnx.checker.check_model(model)
    return model


def build_heads_model(bundle: Dict, opset: int) -> onnx.ModelProto:
    enc_spec = bundle["topology"]["encoder"]
    weights = bundle["weights"]
    latent_dim = int(enc_spec["latentDim"])
    activation = enc_spec["activation"]

    nodes: List[onnx.NodeProto] = []
    initializers: List[onnx.TensorProto] = []

    # Cost head
    cost_layers = weights["costLayers"]
    cur_cost = "z"
    for i, layer in enumerate(cost_layers):
        is_last = i == len(cost_layers) - 1
        out_name = "cost" if is_last else f"cost_dense_{i}_out"
        cur_cost = add_dense(nodes, initializers, cur_cost, layer, f"cost_dense_{i}", out_name)
        if not is_last:
            cur_cost = add_activation(nodes, initializers, cur_cost, activation, f"cost_act_{i}", f"cost_act_{i}_out")

    # Hazard head + Sigmoid -> hazard_prob
    hazard_layers = weights["hazardLayers"]
    cur_haz = "z"
    for i, layer in enumerate(hazard_layers):
        is_last = i == len(hazard_layers) - 1
        out_name = "hazard_logit" if is_last else f"hazard_dense_{i}_out"
        cur_haz = add_dense(nodes, initializers, cur_haz, layer, f"hazard_dense_{i}", out_name)
        if not is_last:
            cur_haz = add_activation(nodes, initializers, cur_haz, activation, f"hazard_act_{i}", f"hazard_act_{i}_out")

    nodes.append(helper.make_node("Sigmoid", [cur_haz], ["hazard_prob"], name="hazard_sigmoid"))

    graph = helper.make_graph(
        nodes,
        "ignition_jepa_heads",
        [helper.make_tensor_value_info("z", TensorProto.FLOAT, ["batch", latent_dim])],
        [
            helper.make_tensor_value_info("cost", TensorProto.FLOAT, ["batch", 1]),
            helper.make_tensor_value_info("hazard_prob", TensorProto.FLOAT, ["batch", 1]),
        ],
        initializer=initializers,
    )
    model = helper.make_model(
        graph,
        opset_imports=[helper.make_opsetid("", opset)],
        ir_version=resolve_ir_version(opset),
    )
    onnx.checker.check_model(model)
    return model


def build_all(bundle_path: str, output_dir: str, opset: int) -> Tuple[str, str, str]:
    if opset < 11:
        raise ValueError("opset must be an integer >= 11")

    with open(bundle_path, "r", encoding="utf-8") as f:
        bundle = json.load(f)

    if bundle.get("version") != "jepa-bundle-v1":
        raise ValueError(f"Unsupported JEPA bundle version: {bundle.get('version')}")

    os.makedirs(output_dir, exist_ok=True)

    encoder_path = os.path.join(output_dir, "encoder.onnx")
    predictor_path = os.path.join(output_dir, "predictor.onnx")
    heads_path = os.path.join(output_dir, "heads.onnx")

    onnx.save(build_encoder_model(bundle, opset), encoder_path)
    onnx.save(build_predictor_model(bundle, opset), predictor_path)
    onnx.save(build_heads_model(bundle, opset), heads_path)

    return encoder_path, predictor_path, heads_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Build ONNX graphs from an Ignition JEPA bundle.")
    parser.add_argument("--bundle", required=True, help="Path to jepa_bundle.json")
    parser.add_argument("--output-dir", required=True, help="Directory for encoder.onnx, predictor.onnx, heads.onnx")
    parser.add_argument("--opset", type=int, default=17, help="ONNX opset version (>= 11, default: 17)")
    args = parser.parse_args()

    encoder_path, predictor_path, heads_path = build_all(args.bundle, args.output_dir, args.opset)
    print(f"Built ONNX models:\\n  - {encoder_path}\\n  - {predictor_path}\\n  - {heads_path}")


if __name__ == "__main__":
    main()
`;
}

/**
 * Exports a `JepaBundle` into `outputDir` by writing `jepa_bundle.json` and
 * `build_jepa_onnx.py` (pure `onnx` + `numpy` graph builder) and returning
 * the bash conversion script text and expected `.onnx` paths.
 */
export async function exportJepaForOnnx(
  bundle: JepaBundle,
  outputDir: string,
  options: JepaOnnxExportOptions = {},
): Promise<JepaOnnxExportResult> {
  const opset = options.opset ?? 17;
  validateOpset(opset);

  if (!bundle || bundle.version !== 'jepa-bundle-v1' || !bundle.topology || !bundle.weights) {
    throw new Error('[ONNX] Invalid JepaBundle: expected version "jepa-bundle-v1" with topology and weights.');
  }

  const resolvedDir = path.resolve(outputDir);
  await fs.mkdir(resolvedDir, { recursive: true });

  const bundlePath = path.join(resolvedDir, 'jepa_bundle.json');
  const pythonScriptPath = path.join(resolvedDir, 'build_jepa_onnx.py');

  await fs.writeFile(bundlePath, JSON.stringify(bundle), 'utf8');
  await fs.writeFile(pythonScriptPath, generateJepaOnnxPythonScript(), { encoding: 'utf8', mode: 0o755 });

  const conversionScript = generateJepaOnnxBuildScript(bundlePath, resolvedDir, opset);

  return {
    outputDir: resolvedDir,
    bundlePath,
    pythonScriptPath,
    onnxPaths: {
      encoder: path.join(resolvedDir, 'encoder.onnx'),
      predictor: path.join(resolvedDir, 'predictor.onnx'),
      heads: path.join(resolvedDir, 'heads.onnx'),
    },
    conversionScript,
  };
}
