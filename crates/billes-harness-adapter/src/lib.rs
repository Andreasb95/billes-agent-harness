pub mod bridge;
pub mod dispatcher;
pub mod host_api;
pub mod protocol;
pub mod supervisor;

pub use bridge::{BridgeConfig, BridgeError, HarnessBridge};
pub use dispatcher::BridgeEventLoop;
pub use host_api::{
    dispatch_host_api_call, ChangeProposeParams, ChangeProposeResult, DiagnosticsGetParams,
    DiagnosticsGetResult, DiffHunk, FsReadParams, FsReadResult, FsWriteParams, FsWriteResult,
    HostApiHandler, PermissionRequestParams, PermissionRequestResult, TerminalRunParams,
    TerminalRunResult,
};
pub use protocol::{
    is_compatible_protocol, ActiveRunSummary, ApexLogContentResult, ApexLogListResult,
    ApexLogSummary, AttachedFile, BlastRadiusParams, BlastRadiusReport, BridgeCommand, BridgeEvent,
    ChatCommandsResponse, ChatMessage, ChatMode, ChatRequestParams, ChatResponse, ChatSlashCommand,
    ChatToolUsed, ChatUsage, ConfiguredProviderOption, DescribeSObjectParams,
    DescribeSObjectResult, DockerCheckResult, EvalReplayParams, EvalRunParams, EvalRunResult,
    EvalScenarioMeta, EvalScenarioSummary, FactoryEnqueueParams, FactoryInboxSaveParams,
    FactoryJob, FactoryJobAction, FactoryJobCounts, FactoryJobStatus, FactoryOrgMode,
    FactoryOverview, FactoryWorkerStatus, FlowAgentPolicyOverride, FlowDescriptor, FlowUiHints,
    GateKind, GateResponse, GitBranchList, GitWorktreeInfo, HostMethod, ImprovementProposal,
    ImprovementProposalSource, ManifestGenerateParams, ManifestGenerateResult, McpServerConfig,
    McpServerTestParams, McpTestResult, McpTransport, ModelsListResponse, MonitoringSnapshot,
    MonitoringUsageStats, OnePasswordStatus, OrgLimitsResponse, OrgMetadataItem,
    OrgMetadataListResult, PackageKind, PackageStatus, ProviderModelOption, QuarantineAction,
    QuarantineRecord, QuarantineStatus, ReasoningStatus, ReleaseQuarantineParams,
    ReleaseQuarantineResult, RollbackExecuteParams, RollbackExecuteResult, RollbackFileEntry,
    RollbackSnapshotManifest, RoutingDecision, RoutingSimulateParams, SObjectListResult,
    SandboxConflictParams, SandboxConflictResult, ScratchOrgPoolEntry, ScratchOrgPoolStatus,
    SelfHealingParams, SelfHealingResult, SfOrgInfo, SfOrgLimit, SkillContentResponse,
    SkillSummary, SoqlQueryParams, SoqlQueryResult, SpecSummary, SpecsOverview, StartRunParams,
    StepCheckpoint, ToolActivityStatus, UpdateApplyResult, UpdateCheckResult, WorkspaceContext,
    BRIDGE_PROTOCOL_VERSION,
};
pub use supervisor::{SupervisedBridge, SupervisorConfig};
