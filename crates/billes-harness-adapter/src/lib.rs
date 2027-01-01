pub mod bridge;
pub mod protocol;

pub use bridge::{BridgeConfig, BridgeError, HarnessBridge};
pub use protocol::{
    is_compatible_protocol, ActiveRunSummary, AttachedFile, BlastRadiusParams, BlastRadiusReport,
    BridgeCommand, BridgeEvent, ChatCommandsResponse, ChatMessage, ChatMode, ChatRequestParams,
    ChatResponse, ChatSlashCommand, ChatToolUsed, ChatUsage, EvalReplayParams, EvalRunParams,
    EvalScenarioMeta, FactoryEnqueueParams, FactoryInboxSaveParams, FactoryJob, FactoryJobAction,
    FactoryJobCounts, FactoryJobStatus, FactoryOverview, FactoryWorkerStatus, GateKind,
    GateResponse, HostMethod, McpServerConfig, McpServerTestParams, McpTestResult, McpTransport,
    MonitoringSnapshot, MonitoringUsageStats, PackageKind, PackageStatus, QuarantineAction,
    QuarantineRecord, QuarantineStatus, ReasoningStatus, ReleaseQuarantineParams,
    ReleaseQuarantineResult, RollbackExecuteParams, RollbackExecuteResult, RollbackFileEntry,
    RollbackSnapshotManifest, RoutingDecision, RoutingSimulateParams, SandboxConflictParams,
    SandboxConflictResult, SelfHealingParams, SelfHealingResult, SpecSummary, SpecsOverview,
    StartRunParams, StepCheckpoint, ToolActivityStatus, BRIDGE_PROTOCOL_VERSION,
};
