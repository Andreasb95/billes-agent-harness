pub mod bridge;
pub mod protocol;

pub use bridge::{BridgeConfig, BridgeError, HarnessBridge};
pub use protocol::{
    ActiveRunSummary, AttachedFile, BridgeCommand, BridgeEvent, FactoryEnqueueParams, FactoryJob,
    FactoryJobAction, FactoryJobCounts, FactoryJobStatus, FactoryOverview, FactoryWorkerStatus,
    GateKind, GateResponse, MonitoringSnapshot, MonitoringUsageStats, PackageKind, PackageStatus,
    ReasoningStatus, SpecSummary, SpecsOverview, StartRunParams, ToolActivityStatus,
};
