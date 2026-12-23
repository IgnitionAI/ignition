---
name: ignition-jepa
description: Build, validate, train, quantize, and deploy latent world models with @ignitionai/jepa (v0.2.0). Use when declaring a WorldSpec with vector or entity_set DeepSets groups, calling generateJepaTopology or validateJepaArchitecture, running bounded JepaAgent offline/online training, deploying zero-dependency Float16/Int8 bundles via @ignitionai/jepa/runtime and JepaMpcPlanner with dynamic goalObs or hazardWeight without retraining, exporting encoder/predictor/heads to ONNX via exportJepaForOnnx and OnnxJepaAgent, or deciding between JEPA and DQN/PPO.
---

# Build a world model with Ignition JEPA

Use this skill to go from a `TrainingEnv` with a declarative `WorldSpec` to a validated, trained, quantized latent world model and real-time MPC planner using **`@ignitionai/jepa` 0.2.0** (also re-exported from `ignitionai`).

Do not claim a JEPA policy outperforms DQN/PPO on a task unless you measured returns, completion rates, and latency across declared seeds (at least three).

## 1. When to choose JEPA vs DQN / PPO

Pick the algorithm that matches the problem rather than assuming one wins everywhere (matches `packages/web/content/en/algorithms/jepa.mdx`):

| Scenario | Recommended | Why |
|---|---|---|
| Dynamic goals or runtime re-routing (swap `goalObs` without retraining) | **JEPA** | `JepaMpcPlanner.plan(obs, goalObs)` scores latent distance at inference time |
| Tunable safety constraints on demand | **JEPA** | Override `hazardWeight` in `JepaMpcPlanner` with zero retraining |
| Zero-TF.js browser / edge deployment | **JEPA** | `@ignitionai/jepa/runtime` runs pure `Float32Array` ops from Float16/Int8 binary bundles |
| Permutation-invariant sets of nearby objects | **JEPA** | `kind: 'entity_set'` auto-selects the structured DeepSets encoder |
| Fixed reward, closed deterministic track, max lap speed | **DQN / Double-DQN** | Single forward pass (`~0.8 ms`), sharper reflexive control (2.5–3× faster solo laps on fixed circuits) |
| Continuous `box` action spaces with fixed objectives | **PPO** | `JepaMpcPlanner` v1 throws on continuous `box` action planning |

Honest benchmark summary (`packages/web/content/en/algorithms/jepa.mdx`, 5 seeds, `demo-car-circuit`): JEPA+ achieved 5/5 solo completion on an unseen track (Harbour) and compressed to `25.2 KB` Int8, while DQN-11 / Double-DQN-11 were 2.5–3× faster solo, completed 10/10 traffic runs vs 0/10 for JEPA+ v1, and ran at `~0.8 ms` vs `~7.5 ms`.

## 2. Declare `WorldSpec` on your `TrainingEnv`

`WorldSpec` (`packages/core/src/types.ts:123-140`) describes dynamics and flat `observe()` slices so the topology generator can size the encoder, predictor, and planner automatically.

```ts
import type { TrainingEnv, WorldSpec } from '@ignitionai/core';

const worldSpec: WorldSpec = {
  dt: 0.1,                       // simulation step (seconds)
  planningHorizonSec: 0.6,       // target physical lookahead (seconds)
  actionRepeat: 1,               // env steps per macro-action (default: 1)
  stochasticity: 'low',          // 'deterministic' | 'low' | 'high'
  inferenceBudgetMs: 8,          // target decision latency budget (default: 4)
  actionSpace: { type: 'discrete', n: 5 },
  observations: [
    // kind: 'continuous' | 'periodic_angle' | 'entity_set'
    { name: 'ego', slice: [0, 4], kind: 'continuous' },
    // entity_set requires entityDim * maxEntities === slice[1]
    { name: 'hazards', slice: [4, 6], kind: 'entity_set', entityDim: 3, maxEntities: 2 },
  ],
  goalObservation: () => [0.8, 0.8, 0, 0, 0, 0, 0, 0, 0, 0],
};

// Attach `worldSpec` directly on your `TrainingEnv` implementation:
// const env: TrainingEnv = { actions: 5, observe, step, reward, done, reset, worldSpec };
```

Key rules checked by the validator:
- `ObservationGroupSpec.kind` is `'continuous' | 'periodic_angle' | 'entity_set'` (`packages/core/src/types.ts:101`).
- Every `slice` is `[startIndex, length]` and must stay within `obsDim` without overlapping (`packages/jepa/src/validator.ts:207-245`).
- Any `entity_set` group triggers `encoder.mode = 'structured'` (shared per-entity dense + activation + mean-pool) (`packages/jepa/src/generator.ts:74-75`, `packages/jepa/src/runtime/bundle.ts:176-203`).

## 3. Generate and dry-run validate the topology

Always run `validateJepaArchitecture` before training. By default (`runDryRun: true`), it runs schema checks, cross-module dimension checks, FLOPs/latency estimates, AND a 1-step TF.js dry-run verifying finite loss/gradients, non-collapsed initial latent std, stop-gradient isolation on heads, and zero tensor leaks (`packages/jepa/src/validator.ts:135-541`).

```ts
import {
  generateJepaTopology,
  validateJepaArchitecture,
} from '@ignitionai/jepa';

const topology = generateJepaTopology(env, {
  horizon: 6,
  numCandidates: 24,
  seed: 11,
});

const report = validateJepaArchitecture(topology, { env, runDryRun: true, seed: 11 });
if (!report.valid) {
  throw new Error(report.errors.map((e) => `[${e.code}] ${e.message}`).join('; '));
}
// Inspect report.warnings and report.metrics.{paramCount, estimatedLatencyMs, tensorLeakCount}
```

## 4. Run bounded offline (and optional online) training

Declare **seeds (>= 3)** and **budget** (episodes, max steps, train steps) before calling `pretrainOffline`. `JepaTrainer` automatically runs `validateJepaArchitecture` unless `skipValidation: true` (`packages/jepa/src/trainer.ts:151-159`).

```ts
import { JepaAgent } from '@ignitionai/jepa';

const SEEDS = [11, 29, 47];

const agent = new JepaAgent(topology, {
  batchSize: 16,
  trainHorizon: 4,
  seed: SEEDS[0],
});

// Phase 1: offline trajectory collection + world model & stop-grad head training
const history = agent.pretrainOffline(
  env,
  { episodes: 20, maxStepsPerEpisode: 120, seed: SEEDS[0] },
  400,
);

// Export portable JepaBundle (version: 'jepa-bundle-v1') and free TF.js tensors
const bundle = agent.exportBundle({ seed: SEEDS[0], trainSteps: history.length });
agent.dispose();
```

For Phase 2 online refinement, pass `agent` to a loop calling `getAction(obs)`, `remember(exp)`, and `train()` when `shouldTrain()` is true. Remember to call `syncPlanner()` if you invoke `agent.trainer.trainStep()` directly (`packages/jepa/src/agent.ts:96-99`).

## 5. Deploy zero-dependency with Float16 / Int8 quantization

Import runtime APIs from **`@ignitionai/jepa/runtime`**, which has zero `@tensorflow/tfjs` or `zod` imports (`packages/jepa/src/runtime/index.ts:1-27`). Dense kernels are packed as `float32`, `float16`, or symmetric per-tensor `int8`; biases and LayerNorm parameters remain `float32` (`packages/jepa/src/runtime/quantize.ts:246-254`).

```ts
import {
  encodeQuantizedJepaBundle,
  decodeQuantizedJepaBundle,
  JepaMpcPlanner,
} from '@ignitionai/jepa/runtime';

// Build / offline step: pack to "JEPA" v1 binary format
const f16Bytes = encodeQuantizedJepaBundle(bundle, 'float16'); // ~2x smaller weights vs f32
const int8Bytes = encodeQuantizedJepaBundle(bundle, 'int8');   // ~4x smaller weights vs f32

// Production / browser loop (zero TF.js):
const runtimeBundle = decodeQuantizedJepaBundle(f16Bytes);
const planner = new JepaMpcPlanner(runtimeBundle, {
  horizon: 6,
  hazardWeight: 20, // tighten or relax safety without retraining
  goalWeight: 1.5,  // enable latent goal attraction when passing goalObs
  seed: 11,
});

const { action, bestEnergy, bestSequence, latencyMs } = planner.plan(
  env.observe(),
  dynamicGoalObs, // optional — swap target at any frame with zero retraining
);
```

Direct low-level inference without MPC: `CompiledJepaRuntime.fromBinary(f16Bytes)` exposes `encodeInto`, `predictNextInto`, `predictCost`, `predictHazard`, `predictValue`, and `predictPolicyProbs` (`packages/jepa/src/runtime/bundle.ts:67-327`).

## 6. Multi-module ONNX export

For native engines (Unity Sentis, Unreal NNE, C++/Rust ORT), `@ignitionai/backend-onnx` exports a `JepaBundle` into three validated ONNX graphs (`encoder.onnx`, `predictor.onnx`, `heads.onnx`) via a pure `onnx` + `numpy` Python script (no TensorFlow or PyTorch required):

```ts
import { exportJepaForOnnx, OnnxJepaAgent } from '@ignitionai/backend-onnx';

// 1. Writes jepa_bundle.json + build_jepa_onnx.py (opset integer >= 11, default: 17)
const exported = await exportJepaForOnnx(bundle, './artifacts/jepa-onnx', { opset: 17 });
// Run outside Node (requires `pip install onnx numpy`):
// bash or: python3 ./artifacts/jepa-onnx/build_jepa_onnx.py --bundle ... --output-dir ... --opset 17

// 2. Serve the 3 graphs with batched latent MPC (Node or Browser)
const onnxAgent = new OnnxJepaAgent({
  encoderModel: exported.onnxPaths.encoder,
  predictorModel: exported.onnxPaths.predictor,
  headsModel: exported.onnxPaths.heads,
  topology: bundle.topology,
});
await onnxAgent.load();
const decision = await onnxAgent.plan(env.observe(), dynamicGoalObs);
onnxAgent.dispose();
```

`OnnxJepaAgent` also accepts an injectable `sessionAdapter: JepaOnnxSessionAdapter` for deterministic tests without native ORT binaries (`packages/backend-onnx/src/agents/onnx-jepa-agent.ts:23-50`).

## Pitfalls

- Do not use `kind: 'vector'` in `ObservationGroupSpec`; valid kinds are `'continuous' | 'periodic_angle' | 'entity_set'`.
- Always specify `slice: [start, len]` on every `ObservationGroupSpec`, and ensure `entityDim * maxEntities === len` for `entity_set`.
- `JepaMpcPlanner` and `OnnxJepaAgent` support `discrete` and `multidiscrete` action spaces only in v1; `box` throws.
- `JepaAgent.pretrainOffline` allocates TF.js tensors; always call `agent.dispose()` when done.
- Do not bundle `@ignitionai/jepa` root in a zero-TF.js production app — import from `@ignitionai/jepa/runtime`.

## Executable example & references

- Full symbol & `file:line` index: [references/api.md](references/api.md)
- Runnable 3-seed example: `examples/skill-jepa.ts` (tested by `examples/skill-jepa.test.ts` and `skill.test.ts`)
