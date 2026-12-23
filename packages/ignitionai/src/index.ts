// ─── Core ────────────────────────────────────────────────────────────────────
export {
  IgnitionEnv,
  mergeDefaults,
  validateTrainingEnv,
  validateInferenceEnv,
  ExperienceSchema,
} from '@ignitionai/core';

export type {
  TrainingEnv,
  InferenceEnv,
  AgentInterface,
  AgentFactory,
  AlgorithmType,
  Experience,
  StepResult,
  CheckpointableAgent,
  ActionSpace,
  ObservationSpace,
  DiscreteSpace,
  BoxSpace,
  MultiDiscreteSpace,
  ObservationGroupKind,
  ObservationGroupSpec,
  WorldStochasticity,
  WorldSpec,
} from '@ignitionai/core';

// ─── Backend TF.js (training) ────────────────────────────────────────────────
export {
  IgnitionEnvTFJS,
  IgnitionEnvTFJS as TrainingRunner,
  DQNAgent,
  PPOAgent,
  QTableAgent,
  DQN_DEFAULTS,
  PPO_DEFAULTS,
  QTABLE_DEFAULTS,
  ALGORITHM_DEFAULTS,
  DQNConfigSchema,
  PPOConfigSchema,
  QTableConfigSchema,
} from '@ignitionai/backend-tfjs';

export type {
  DQNConfig,
  PPOConfig,
  QTableConfig,
} from '@ignitionai/backend-tfjs';

// ─── Ignition JEPA (world model + latent MPC) ────────────────────────────────
export {
  generateJepaTopology,
  validateJepaArchitecture,
  estimateTopologyMetrics,
  inferActionSpace,
  getActionDim,
  JepaTopologySpecSchema,
  ActionSpaceSchema,
  ObservationGroupSpecSchema,
  JepaModelTFJS,
  computeVicregLoss,
  SequenceReplayBuffer,
  JepaTrainer,
  encodeActionToArray,
  JepaAgent,
  CompiledJepaRuntime,
  JepaMpcPlanner,
  encodeQuantizedJepaBundle,
  decodeQuantizedJepaBundle,
  serializeJepaBundle,
  deserializeJepaBundle,
} from '@ignitionai/jepa';

export type {
  JepaActivation,
  JepaEncoderMode,
  JepaEncoderSpec,
  JepaPredictorSpec,
  JepaHeadsSpec,
  JepaRegularizationSpec,
  JepaPlannerConfig,
  JepaTopologySpec,
  JepaTopologyOverrides,
  DenseLayerWeights,
  LayerNormWeights,
  JepaWeightsPayload,
  JepaBundle,
  ValidationIssue,
  TopologyMetrics,
  ValidationReport,
  ValidateJepaOptions,
  SequenceSample,
  JepaTrainerConfig,
  JepaTrainMetrics,
  OfflineCollectOptions,
  JepaAgentConfig,
  QuantizationDtype,
  PlanResult,
} from '@ignitionai/jepa';

// ─── Backend ONNX (inference) ────────────────────────────────────────────────
export {
  OnnxAgent,
  OnnxAgentConfigSchema,
  saveForOnnxExport,
  generateConversionScript,
  loadOnnxModelFromHub,
  createOnnxSession,
  runInference,
  inspectSession,
  generateJepaOnnxBuildScript,
  generateJepaOnnxPythonScript,
  exportJepaForOnnx,
  OnnxJepaAgent,
} from '@ignitionai/backend-onnx';

// Universal runtime (auto-detects Node vs Browser)
export {
  createOnnxSession as createOnnxSessionUniversal,
  runInference as runInferenceUniversal,
  inspectSession as inspectSessionUniversal,
} from '@ignitionai/backend-onnx';

export type {
  OnnxAgentConfig,
  ExportResult,
  JepaOnnxExportOptions,
  JepaOnnxExportResult,
  JepaOnnxSessionAdapter,
  OnnxJepaAgentConfig,
  OnnxJepaPlanResult,
  OnnxJepaTensorNames,
} from '@ignitionai/backend-onnx';

// ─── Storage ─────────────────────────────────────────────────────────────────
export {
  HuggingFaceProvider,
  hfStorageConfigSchema,
  parseHFConfig,
} from '@ignitionai/storage';

export type {
  ModelStorageProvider,
  ModelInfo,
  HFStorageConfig,
} from '@ignitionai/storage';

// ─── Environments ────────────────────────────────────────────────────────────
export {
  GridWorldEnv,
  CartPoleEnv,
  MountainCarEnv,
} from '@ignitionai/environments';
