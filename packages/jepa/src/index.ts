export {
  JepaTopologySpecSchema,
  ActionSpaceSchema,
  ObservationGroupSpecSchema,
  type JepaActivation,
  type JepaEncoderMode,
  type JepaEncoderSpec,
  type JepaPredictorSpec,
  type JepaHeadsSpec,
  type JepaRegularizationSpec,
  type JepaPlannerConfig,
  type JepaTopologySpec,
  type DenseLayerWeights,
  type LayerNormWeights,
  type JepaWeightsPayload,
  type JepaBundle,
} from './spec.js';

export {
  generateJepaTopology,
  inferActionSpace,
  getActionDim,
  type JepaTopologyOverrides,
} from './generator.js';

export {
  validateJepaArchitecture,
  estimateTopologyMetrics,
  type ValidationIssue,
  type TopologyMetrics,
  type ValidationReport,
  type ValidateJepaOptions,
} from './validator.js';

export { JepaModelTFJS, computeVicregLoss } from './model-tfjs.js';
export { SequenceReplayBuffer, type SequenceSample } from './buffer.js';
export {
  JepaTrainer,
  encodeActionToArray,
  type JepaTrainerConfig,
  type JepaTrainMetrics,
  type OfflineCollectOptions,
} from './trainer.js';
export { JepaAgent, type JepaAgentConfig } from './agent.js';

export {
  CompiledJepaRuntime,
  JepaMpcPlanner,
  serializeJepaBundle,
  deserializeJepaBundle,
  encodeQuantizedJepaBundle,
  decodeQuantizedJepaBundle,
  type QuantizationDtype,
  type PlanResult,
} from './runtime/index.js';
