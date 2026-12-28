pub mod bridge;
pub mod protocol;

pub use bridge::{BridgeConfig, BridgeError, HarnessBridge};
pub use protocol::{
    AttachedFile, BridgeCommand, BridgeEvent, GateKind, GateResponse, PackageKind, PackageStatus,
    StartRunParams, ToolActivityStatus,
};
