# API reference for `@ignitionai/jepa` & ONNX JEPA (v0.2.0)

Citations are `file:line` inside this repository. Every symbol below is exported directly from the published packages.

## Core declarative specs — `packages/core/src/types.ts`

- `ObservationGroupKind` (`'continuous' | 'periodic_angle' | 'entity_set'`) — `101`
- `ObservationGroupSpec` (`name`, `slice: [start, length]`, `kind`, `entityDim?`, `maxEntities?`, `bounds?`) — `103:114`
- `WorldStochasticity` (`'deterministic' | 'low' | 'high'`) — `116`
- `WorldSpec` (`dt`, `planningHorizonSec?`, `actionRepeat?`, `actionSpace?`, `observations?`, `stochasticity?`, `inferenceBudgetMs?`, `goalObservation?`) — `123:140`
- `TrainingEnv` (includes optional `worldSpec?: WorldSpec`) — `146:175`
- `AlgorithmType` (includes `'jepa'`) — `189`

## Package index — `packages/jepa/src/index.ts`

Re-exports specs, generator, validator, TF.js model/trainer/agent, and runtime utilities (`1:55`).

### Spec & schemas — `packages/jepa/src/spec.ts`

- `JepaActivation`, `JepaEncoderMode` — `8:9`
- `JepaEncoderSpec`, `JepaPredictorSpec`, `JepaHeadsSpec`, `JepaRegularizationSpec`, `JepaPlannerConfig`, `JepaTopologySpec` — `11:74`
- `DenseLayerWeights`, `LayerNormWeights`, `JepaWeightsPayload`, `JepaBundle` (`version: 'jepa-bundle-v1'`) — `78:112`
- `ActionSpaceSchema`, `ObservationGroupSpecSchema`, `JepaTopologySpecSchema` — `133:200`

### Topology generator — `packages/jepa/src/generator.ts`

- `JepaTopologyOverrides` — `5:18`
- `inferActionSpace(env)` — `28:34`
- `getActionDim(actionSpace)` — `36:45`
- `generateJepaTopology(env, overrides?)` — `52:172` (selects `'structured'` encoder when any `entity_set` group is present at `74:75`)

### Architecture validator — `packages/jepa/src/validator.ts`

- `ValidationIssue`, `TopologyMetrics`, `ValidationReport`, `ValidateJepaOptions` — `8:39`
- `estimateTopologyMetrics(topology)` — `51:128`
- `validateJepaArchitecture(topology, options?)` — `135:541` (static checks + optional TF.js 1-step dry-run for NaN, zero grad, stop-gradient isolation, initial latent std, and tensor leak count)

### TF.js model & VICReg — `packages/jepa/src/model-tfjs.ts`

- `JepaModelTFJS` — `197:573` (`encodeContext`, `encodeTarget`, `predictNext`, `predictCost`, `predictHazardLogit`, `predictValue`, `predictTargetValue`, `predictPolicyLogits`, `updateTargetEMA`, `exportBundle`, `dispose`)
- `computeVicregLoss(z, varTarget, varWeight, covWeight)` — `578:606`

### Replay buffer, trainer & agent

- `SequenceSample`, `SequenceReplayBuffer` — `packages/jepa/src/buffer.ts` `3:14`, `25:176`
- `JepaTrainerConfig`, `JepaTrainMetrics`, `OfflineCollectOptions` — `packages/jepa/src/trainer.ts` `8:44`
- `encodeActionToArray(action, actionSpace, out, offset)` — `packages/jepa/src/trainer.ts` `55:85`
- `JepaTrainer` (`addTransitions`, `collectOffline`, `trainStep`, `trainOffline`, `exportBundle`, `dispose`) — `packages/jepa/src/trainer.ts` `134:492`
- `JepaAgentConfig`, `JepaAgent` (`fromEnv`, `pretrainOffline`, `syncPlanner`, `getAction`, `remember`, `shouldTrain`, `train`, `getLastMetrics`, `exportBundle`, `reset`, `dispose`) — `packages/jepa/src/agent.ts` `12:141`

## Zero-dependency runtime — `packages/jepa/src/runtime/index.ts`

Subpath export `@ignitionai/jepa/runtime` (`packages/jepa/package.json:42-45`). Zero `@tensorflow/tfjs` or `zod` imports.

### Bundle & compiled runtime — `packages/jepa/src/runtime/bundle.ts`

- `serializeJepaBundle(bundle)` / `deserializeJepaBundle(json)` — `17:27`
- `CompiledJepaRuntime` — `33:328`
  - `static fromBinary(bytes)` — `67:69`
  - `encodeInto(obs, outZ)` / `encode(obs)` — `154:231`
  - `predictNextInto(z, action, outNextZ)` — `237:273`
  - `predictCost(z)` / `predictHazard(z)` / `predictValue(z)` / `predictPolicyProbs(z, outProbs)` — `275:327`

### Latent MPC planner — `packages/jepa/src/runtime/planner.ts`

- `PlanResult` (`action`, `bestEnergy`, `bestSequence`, `latencyMs`) — `5:10`
- `JepaMpcPlanner` — `34:312`
  - `constructor(bundle, overrides?)` — `47:59` (override `horizon`, `hazardWeight`, `goalWeight`, `valueWeight`, `policyPriorFraction`, `seed`, etc. without retraining)
  - `plan(observation, goalObservation?)` — `67:195`
  - `getPolicyAction(observation)` — `200:215`
  - `getAction(observation, greedy?)` / `reset()` / `dispose()` — `298:311`

### Binary quantization (`"JEPA"` v1) — `packages/jepa/src/runtime/quantize.ts`

- `QuantizationDtype` (`'float32' | 'float16' | 'int8'`), `Int8QuantizedTensor` — `9:14`
- `float32ToFloat16` / `float16ToFloat32` — `79:166`
- `quantizeInt8Symmetric` / `dequantizeInt8Symmetric` — `171:200`
- `encodeQuantizedJepaBundle(bundle, dtype = 'float16')` — `389:491`
- `decodeQuantizedJepaBundle(bytes)` — `496:657`

### Pure Float32 ops — `packages/jepa/src/runtime/ops.ts`

- `resolveStructuredEncoderLayout`, `compileDense`, `compileLayerNorm`, `denseForward`, `activateInPlace`, `layerNormInPlace`, `sigmoidScalar`, `encodeActionInto` — `29:211`

## Multi-module ONNX export — `packages/backend-onnx/src/`

- `JepaOnnxExportOptions`, `JepaOnnxExportResult` — `packages/backend-onnx/src/jepa-exporter.ts` `5:25`
- `generateJepaOnnxBuildScript(bundlePath, outputDir, opset = 17)` — `packages/backend-onnx/src/jepa-exporter.ts` `44:70`
- `generateJepaOnnxPythonScript()` — `packages/backend-onnx/src/jepa-exporter.ts` `77:550`
- `exportJepaForOnnx(bundle, outputDir, options?)` — `packages/backend-onnx/src/jepa-exporter.ts` `557:591` (writes `jepa_bundle.json` + `build_jepa_onnx.py` for `encoder.onnx`, `predictor.onnx`, `heads.onnx`; opset integer `>= 11`)
- `OnnxJepaTensorNames`, `JepaOnnxSessionAdapter`, `OnnxJepaAgentConfig`, `OnnxJepaPlanResult` — `packages/backend-onnx/src/agents/onnx-jepa-agent.ts` `5:74`
- `OnnxJepaAgent` (`load`, `plan(obs, goalObs?)`, `getAction`, `reset`, `dispose`) — `packages/backend-onnx/src/agents/onnx-jepa-agent.ts` `265:532`

## Umbrella re-exports — `packages/ignitionai/src/index.ts`

- Core `WorldSpec` / `ObservationGroupSpec` types — `24:27`
- `@ignitionai/jepa` values & types — `53:101`
- `exportJepaForOnnx` / `OnnxJepaAgent` values & types — `113:116`, `129:135`
