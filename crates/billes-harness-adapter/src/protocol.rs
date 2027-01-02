use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

/// Bridge protocol version this client was written against.
/// Must equal `RUST_BRIDGE_PROTOCOL_VERSION` in `src/adapters/rust/rustBridge.ts`
/// (enforced by `test/bridge-contract.test.ts`). See PROTOCOL.md.
pub const BRIDGE_PROTOCOL_VERSION: &str = "1.2";

/// Returns true when a server-reported protocol version is compatible with this client
/// (same major version; the server's minor may be newer or equal).
pub fn is_compatible_protocol(server_version: &str) -> bool {
    let major = |v: &str| v.split('.').next().map(str::to_owned);
    major(server_version).is_some() && major(server_version) == major(BRIDGE_PROTOCOL_VERSION)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachedFile {
    pub name: String,
    pub content: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRunParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_request: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flow_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_spec_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attached_files: Option<Vec<AttachedFile>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dev_org: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_tests: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routing_profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_worktrees: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_approve_spec: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub force_spec_to_pr: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_override: Option<String>,
    /// Route agent file IO inside the workspace through the Host API (protocol >= 1.2).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_host_fs: Option<bool>,
    /// Run allowlisted commands in the IDE terminal with a permission prompt (protocol >= 1.2).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_host_terminal: Option<bool>,
    /// Record run trace/telemetry for replay and self-healing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub record_run: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum GateResponse {
    Approval(bool),
    Review {
        action: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        feedback: Option<String>,
    },
    Input(String),
}

impl GateResponse {
    pub fn approve() -> Self {
        Self::Approval(true)
    }

    pub fn reject() -> Self {
        Self::Approval(false)
    }

    pub fn review_approve() -> Self {
        Self::Review {
            action: "approve".to_string(),
            feedback: None,
        }
    }

    pub fn review_revise(feedback: impl Into<String>) -> Self {
        Self::Review {
            action: "revise".to_string(),
            feedback: Some(feedback.into()),
        }
    }

    pub fn review_cancel() -> Self {
        Self::Review {
            action: "cancel".to_string(),
            feedback: None,
        }
    }

    pub fn input(value: impl Into<String>) -> Self {
        Self::Input(value.into())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[allow(clippy::large_enum_variant)]
pub enum BridgeCommand {
    Ping {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
    },
    StartRun {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        #[serde(flatten)]
        params: StartRunParams,
    },
    CancelRun {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
    },
    RespondGate {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        #[serde(rename = "gateId")]
        gate_id: String,
        value: GateResponse,
    },
    SetWorkspace {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        #[serde(rename = "workspaceRoot")]
        workspace_root: String,
    },
    ApiRequest {
        #[serde(rename = "requestId")]
        request_id: String,
        method: String,
        endpoint: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        body: Option<Value>,
    },
    /// Answer to a `BridgeEvent::HostRequest` (protocol >= 1.2).
    HostResponse {
        #[serde(rename = "requestId")]
        request_id: String,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        result: Option<Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    Shutdown {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GateKind {
    Approval,
    Review,
    Input,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PackageKind {
    Developer,
    Tester,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PackageStatus {
    Pending,
    Running,
    Passed,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolActivityStatus {
    Running,
    Done,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FactoryJobStatus {
    Queued,
    Running,
    PrOpened,
    DraftPr,
    Completed,
    Failed,
    Cancelled,
    DeadLetter,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FactoryJobAction {
    Retry,
    Cancel,
    Delete,
}

impl FactoryJobAction {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Retry => "retry",
            Self::Cancel => "cancel",
            Self::Delete => "delete",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FactoryOrgMode {
    #[default]
    Sandbox,
    ScratchOrgPool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FlowAgentPolicyOverride {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub add_tools: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remove_tools: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub add_sf_operations: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remove_sf_operations: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub add_skills: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub remove_skills: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra_instructions: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ScratchOrgPoolEntry {
    pub alias: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leased_by_job_id: Option<String>,
    pub created_at: String,
    pub expires_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<String>,
    pub run_count: u32,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ScratchOrgPoolStatus {
    pub org_mode: FactoryOrgMode,
    pub max_pool_size: usize,
    pub total: usize,
    pub available: usize,
    pub leased: usize,
    pub orgs: Vec<ScratchOrgPoolEntry>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactoryEnqueueParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub feature_request: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dev_org: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub org_mode: Option<FactoryOrgMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_approve_spec: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_start: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_workers: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactoryInboxSaveParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spec_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub markdown: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactoryJob {
    pub id: String,
    pub title: String,
    pub feature_request: String,
    pub spec_path: Option<String>,
    pub attached_files: Option<Vec<AttachedFile>>,
    pub base_branch: Option<String>,
    pub dev_org: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub org_mode: Option<FactoryOrgMode>,
    pub provider: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub auto_approve_spec: bool,
    pub status: FactoryJobStatus,
    #[serde(default)]
    pub priority: i64,
    pub created_at: String,
    pub updated_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub worker_id: Option<String>,
    pub lease_expires_at: Option<String>,
    pub spec_id: Option<String>,
    pub pr_url: Option<String>,
    pub branch_name: Option<String>,
    pub cost_usd: Option<f64>,
    pub error: Option<String>,
    pub logs_path: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactoryWorkerStatus {
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub worker_pool_id: String,
    #[serde(default)]
    pub concurrency: usize,
    pub default_dev_org: Option<String>,
    #[serde(default)]
    pub active_job_ids: Vec<String>,
    #[serde(default)]
    pub processed_count: usize,
    pub started_at: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactoryJobCounts {
    #[serde(default)]
    pub total: usize,
    #[serde(default)]
    pub queued: usize,
    #[serde(default)]
    pub running: usize,
    #[serde(default)]
    pub pr_opened: usize,
    #[serde(default)]
    pub draft_pr: usize,
    #[serde(default)]
    pub completed: usize,
    #[serde(default)]
    pub failed: usize,
    #[serde(default)]
    pub cancelled: usize,
    #[serde(default)]
    pub dead_letter: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactoryOverview {
    #[serde(default)]
    pub counts: FactoryJobCounts,
    #[serde(default)]
    pub active_jobs: Vec<FactoryJob>,
    #[serde(default)]
    pub recent_jobs: Vec<FactoryJob>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecSummary {
    pub id: String,
    pub flow_mode: Option<String>,
    pub agent_role: Option<String>,
    pub feature_title: String,
    pub feature_request: String,
    pub status: String,
    pub current_stage: String,
    pub dev_org: Option<String>,
    pub ephemeral_scratch_org: Option<String>,
    pub base_branch: Option<String>,
    pub feature_branch: Option<String>,
    pub worktree_path: Option<String>,
    pub pr_url: Option<String>,
    pub routing_profile: Option<String>,
    pub last_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecsOverview {
    #[serde(default)]
    pub total: usize,
    #[serde(default)]
    pub open_count: usize,
    #[serde(default)]
    pub completed_count: usize,
    #[serde(default)]
    pub failed_count: usize,
    #[serde(default)]
    pub recent: Vec<SpecSummary>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRunSummary {
    pub run_id: Option<String>,
    pub spec_id: Option<String>,
    pub feature_title: Option<String>,
    pub feature_request: Option<String>,
    pub flow_mode: Option<String>,
    pub current_stage: Option<String>,
    pub stage_index: Option<i32>,
    pub status_message: Option<String>,
    pub dev_org: Option<String>,
    pub base_branch: Option<String>,
    pub started_at: String,
    pub updated_at: String,
    pub usage_summary: Option<Value>,
    pub package_statuses: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitoringUsageStats {
    #[serde(default)]
    pub factory_cost_usd: f64,
    #[serde(default)]
    pub active_run_input_tokens: u64,
    #[serde(default)]
    pub active_run_cache_read_tokens: u64,
    #[serde(default)]
    pub active_run_cache_write_tokens: u64,
    #[serde(default)]
    pub active_run_output_tokens: u64,
    #[serde(default)]
    pub active_run_ai_credits: f64,
    #[serde(default)]
    pub active_run_calls: u64,
    #[serde(default)]
    pub active_run_tool_calls: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitoringSnapshot {
    pub workspace_root: String,
    pub generated_at: String,
    pub active_run: Option<ActiveRunSummary>,
    #[serde(default)]
    pub active_runs: Vec<ActiveRunSummary>,
    #[serde(default)]
    pub worker: FactoryWorkerStatus,
    #[serde(default)]
    pub factory: FactoryOverview,
    #[serde(default)]
    pub specs: SpecsOverview,
    #[serde(default)]
    pub usage: MonitoringUsageStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalScenarioMeta {
    pub id: String,
    pub title: String,
    pub domain: String,
    pub feature_request: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalRunParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scenario_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dev_org: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trials: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_dir: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalReplayParams {
    pub recording_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub overlay_skills_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trials: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offline_replay: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfHealingParams {
    pub recording_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_occurrences: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dry_run: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfHealingResult {
    pub signatures_detected: usize,
    pub proposals_generated: usize,
    pub proposals_approved: usize,
    #[serde(default)]
    pub staged_files: Vec<String>,
    #[serde(default)]
    pub results: Vec<Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReasoningStatus {
    Running,
    Done,
}

/// Typed Host API methods sent in `BridgeEvent::HostRequest` (protocol >= 1.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum HostMethod {
    #[serde(rename = "fs/read")]
    FsRead,
    #[serde(rename = "fs/write")]
    FsWrite,
    #[serde(rename = "diagnostics/get")]
    DiagnosticsGet,
    #[serde(rename = "terminal/run")]
    TerminalRun,
    #[serde(rename = "permission/request")]
    PermissionRequest,
    #[serde(rename = "change/propose")]
    ChangePropose,
}

impl HostMethod {
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::FsRead => "fs/read",
            Self::FsWrite => "fs/write",
            Self::DiagnosticsGet => "diagnostics/get",
            Self::TerminalRun => "terminal/run",
            Self::PermissionRequest => "permission/request",
            Self::ChangePropose => "change/propose",
        }
    }

    #[must_use]
    pub fn parse(method: &str) -> Option<Self> {
        match method {
            "fs/read" => Some(Self::FsRead),
            "fs/write" => Some(Self::FsWrite),
            "diagnostics/get" => Some(Self::DiagnosticsGet),
            "terminal/run" => Some(Self::TerminalRun),
            "permission/request" => Some(Self::PermissionRequest),
            "change/propose" => Some(Self::ChangePropose),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatMode {
    #[default]
    Agent,
    Ask,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequestParams {
    pub messages: Vec<ChatMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<ChatMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_tags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attached_files: Option<Vec<AttachedFile>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_override: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatToolUsed {
    pub name: String,
    pub ok: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatUsage {
    #[serde(default)]
    pub input_tokens: u64,
    #[serde(default)]
    pub cache_read_tokens: u64,
    #[serde(default)]
    pub cache_write_tokens: u64,
    #[serde(default)]
    pub output_tokens: u64,
    #[serde(default)]
    pub ai_credits: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatResponse {
    pub reply: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub tools_used: Vec<ChatToolUsed>,
    #[serde(default)]
    pub usage: ChatUsage,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSlashCommand {
    pub command: String,
    pub description: String,
    pub template: String,
    pub category: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatCommandsResponse {
    pub provider: String,
    #[serde(default)]
    pub commands: Vec<ChatSlashCommand>,
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlastRadiusParams {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hints: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dev_org: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlastRadiusReport {
    #[serde(default)]
    pub seed_components: Vec<String>,
    #[serde(default)]
    pub impacted_files: Vec<String>,
    #[serde(default)]
    pub callers: Vec<String>,
    #[serde(default)]
    pub callees: Vec<String>,
    #[serde(default)]
    pub impacted_triggers: Vec<String>,
    #[serde(default)]
    pub impacted_flows: Vec<String>,
    #[serde(default)]
    pub impacted_validation_rules: Vec<String>,
    #[serde(default)]
    pub impacted_permission_sets: Vec<String>,
    #[serde(default)]
    pub impacted_test_classes: Vec<String>,
    #[serde(default)]
    pub tooling_edges_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepCheckpoint {
    #[serde(default = "default_schema_version")]
    pub version: u32,
    pub checkpoint_id: String,
    pub spec_id: String,
    pub stage: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_id: Option<String>,
    pub label: String,
    pub created_at: String,
    #[serde(default)]
    pub session_snapshot: Value,
    #[serde(default)]
    pub file_snapshots: HashMap<String, Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_blob_hashes: Option<HashMap<String, Option<String>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_summary: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackFileEntry {
    pub rel_path: String,
    pub sha256: Option<String>,
    pub existed_before: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackSnapshotManifest {
    #[serde(default = "default_schema_version")]
    pub version: u32,
    pub run_id: String,
    pub target_org: String,
    pub created_at: String,
    #[serde(default)]
    pub files: Vec<RollbackFileEntry>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackExecuteParams {
    pub run_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_org: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dry_run: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackExecuteResult {
    pub success: bool,
    pub target_org: String,
    #[serde(default)]
    pub restored_files: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted_components: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deploy_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxConflictParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spec_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_org: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxConflictResult {
    pub has_conflicts: bool,
    #[serde(default)]
    pub conflicted_files: Vec<String>,
    #[serde(default)]
    pub checked_files: Vec<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuarantineAction {
    Discard,
    Patch,
    Force,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuarantineStatus {
    Pending,
    Discarded,
    Patched,
    Forced,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuarantineRecord {
    pub quarantine_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    pub file_path: String,
    pub guard_rule: String,
    pub reason: String,
    pub proposed_content: String,
    pub unified_diff: String,
    pub status: QuarantineStatus,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseQuarantineParams {
    pub quarantine_id: String,
    pub action: QuarantineAction,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patched_content: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReleaseQuarantineResult {
    pub ok: bool,
    pub status: QuarantineStatus,
    pub file_path: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutingSimulateParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attempt_number: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flow_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub complexity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutingDecision {
    pub selected_model: String,
    pub profile: String,
    pub matched_rule: String,
    pub attempt_number: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub escalation_reason: Option<String>,
    #[serde(default)]
    pub fallback_used: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_input_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_budget_tokens: Option<u64>,
    pub timestamp: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpTransport {
    #[default]
    Stdio,
    Http,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub name: String,
    #[serde(default)]
    pub transport: McpTransport,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_permissions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_scope: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_file: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerTestParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transport: Option<McpTransport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTestResult {
    pub ok: bool,
    #[serde(default)]
    pub tool_count: usize,
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SfOrgInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    pub username: String,
    #[serde(rename = "type")]
    pub org_type: String,
    pub is_default: bool,
    pub is_sandbox: bool,
    pub is_scratch: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_url: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SfOrgLimit {
    pub name: String,
    pub max: i64,
    pub remaining: i64,
    pub used_pct: f64,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OrgLimitsResponse {
    pub target_org: String,
    pub limits: Vec<SfOrgLimit>,
    pub warnings: Vec<String>,
    pub critical: Vec<String>,
    pub ok: bool,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Parameters for `POST /api/sf/soql`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SoqlQueryParams {
    pub target_org: String,
    pub query: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_tooling_api: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Response from `POST /api/sf/soql`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SoqlQueryResult {
    pub target_org: String,
    pub query: String,
    pub use_tooling_api: bool,
    pub total_size: usize,
    pub done: bool,
    pub records: Vec<Value>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Parameters for `POST /api/sf/describe`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DescribeSObjectParams {
    pub target_org: String,
    pub sobject: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_tooling_api: Option<bool>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Response from `POST /api/sf/describe`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DescribeSObjectResult {
    pub target_org: String,
    pub sobject: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub custom: bool,
    pub fields: Vec<Value>,
    pub child_relationships: Vec<Value>,
    pub record_type_infos: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub describe: Option<Value>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Summary metadata for a single Salesforce Apex debug log.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ApexLogSummary {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub application: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_milliseconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_length: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub operation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_time: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Response from `GET /api/sf/logs` when listing recent Apex debug logs.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ApexLogListResult {
    pub target_org: String,
    pub logs: Vec<ApexLogSummary>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Response from `GET /api/sf/logs` when fetching Apex debug log content.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ApexLogContentResult {
    pub target_org: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_id: Option<String>,
    pub log: String,
    pub logs: Vec<Value>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// A single metadata component returned by `GET /api/sf/metadata`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OrgMetadataItem {
    pub full_name: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub metadata_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_modified_by_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_modified_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manageable_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub namespace_prefix: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Response from `GET /api/sf/metadata`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OrgMetadataListResult {
    pub target_org: String,
    pub metadata_type: String,
    pub items: Vec<OrgMetadataItem>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Response from `GET /api/sf/sobjects`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SObjectListResult {
    pub target_org: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    pub sobjects: Vec<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Parameters for `POST /api/sf/manifest`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ManifestGenerateParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_files: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted_files: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_version: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Response from `POST /api/sf/manifest`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ManifestGenerateResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_xml: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub destructive_changes_post_xml: Option<String>,
    pub included_count: usize,
    pub deleted_count: usize,
    pub unmapped_files: Vec<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SkillSummary {
    pub name: String,
    pub description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dir_path: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SkillContentResponse {
    pub name: String,
    pub file: String,
    pub content: String,
    pub resources: Vec<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FlowUiHints {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launcher_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub banner_label: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FlowDescriptor {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub supports_worktrees: bool,
    pub supports_resume: bool,
    pub supports_spec_to_pr: bool,
    pub hidden_from_launcher: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ui_hints: Option<FlowUiHints>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GitBranchList {
    pub is_git_repo: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_branch: Option<String>,
    pub branches: Vec<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GitWorktreeInfo {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    pub bare: bool,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub release_notes: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_download_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_api_url: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct UpdateApplyResult {
    pub updated: bool,
    pub previous_version: String,
    pub new_version: String,
    pub dependencies_updated: bool,
    pub restart_required: bool,
    pub message: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DockerCheckResult {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OnePasswordStatus {
    pub installed: bool,
    pub signed_in: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    pub message: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProviderModelOption {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tier_hint: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ConfiguredProviderOption {
    pub id: String,
    pub label: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ModelsListResponse {
    pub provider: String,
    pub models: Vec<ProviderModelOption>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct EvalScenarioSummary {
    pub id: String,
    pub title: String,
    pub domain: String,
    pub feature_request: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct EvalRunResult {
    /// Nested suite report when returned from `/api/eval/run` or `/api/eval/replay`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub report: Option<Box<EvalRunResult>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub json_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub markdown_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recording_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_request: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_scenario_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trials: Option<u32>,
    pub total_scenarios: usize,
    pub passed_scenarios: usize,
    pub average_score: f64,
    pub total_duration_ms: u64,
    pub total_input_tokens: u64,
    pub total_cache_read_tokens: u64,
    pub total_output_tokens: u64,
    pub total_ai_credits: f64,
    pub scenarios: Vec<Value>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

impl EvalRunResult {
    /// Returns the inner `report` when this value is an envelope from `/api/eval/run`
    /// or `/api/eval/replay`, or `self` when already a flat suite report.
    #[must_use]
    pub fn effective_report(&self) -> &Self {
        self.report.as_deref().unwrap_or(self)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ImprovementProposalSource {
    pub run_id: String,
    pub flow_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_title: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ImprovementProposal {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub target_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub applied_skill_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub applied_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<ImprovementProposalSource>,
    pub problem_description: String,
    pub proposed_change: String,
    pub friction_moments: Vec<Value>,
    pub status: String,
    pub priority: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rejection_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eval_gate_result: Option<Value>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceContext {
    pub workspace_root: String,
    pub is_salesforce_project: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quality_config: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub features: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_override: Option<String>,
    pub orgs: Vec<SfOrgInfo>,
    pub branches: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_branch: Option<String>,
    pub specs: Vec<SpecSummary>,
    pub specs_count: usize,
    pub skills: Vec<SkillSummary>,
    pub available_skills: Vec<SkillSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role_policies: Option<Value>,
    pub available_providers: Vec<ConfiguredProviderOption>,
    pub available_models: Vec<ProviderModelOption>,
    pub eval_scenarios: Vec<EvalScenarioSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_eval_report: Option<EvalRunResult>,
    pub improvements: Vec<ImprovementProposal>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BridgeEvent {
    /// Harness asks the IDE to do something (fs/read, fs/write, diagnostics/get,
    /// terminal/run, permission/request, change/propose). Answer with `BridgeCommand::HostResponse`.
    HostRequest {
        #[serde(rename = "requestId")]
        request_id: String,
        method: String,
        #[serde(default)]
        params: Value,
    },
    BridgeReady {
        #[serde(rename = "protocolVersion")]
        protocol_version: String,
        #[serde(rename = "workspaceRoot")]
        workspace_root: String,
    },
    HealProgress {
        message: String,
    },
    QuarantineTriggered {
        #[serde(default)]
        run_id: Option<String>,
        quarantine_id: String,
        file_path: String,
        guard_rule: String,
        reason: String,
        #[serde(default)]
        unified_diff: String,
        #[serde(default)]
        proposed_content: String,
        #[serde(default)]
        timestamp: String,
    },
    Pong {
        #[serde(rename = "requestId")]
        request_id: Option<String>,
        timestamp: String,
    },
    Ack {
        #[serde(rename = "requestId")]
        request_id: Option<String>,
        ok: bool,
        detail: Option<String>,
    },
    ApiResponse {
        #[serde(rename = "requestId")]
        request_id: String,
        status: u16,
        body: Value,
    },
    BridgeError {
        #[serde(rename = "requestId")]
        request_id: Option<String>,
        message: String,
    },
    Context {
        #[serde(rename = "workspaceRoot")]
        workspace_root: String,
        #[serde(rename = "isSalesforceProject")]
        is_salesforce_project: Option<bool>,
        orgs: Option<Value>,
        branches: Option<Vec<String>>,
        #[serde(rename = "currentBranch")]
        current_branch: Option<String>,
        #[serde(default)]
        specs: Vec<SpecSummary>,
        #[serde(rename = "qualityConfig")]
        quality_config: Option<Value>,
        #[serde(rename = "modelOverride")]
        model_override: Option<String>,
        #[serde(rename = "availableProviders")]
        available_providers: Option<Value>,
        #[serde(rename = "availableModels")]
        available_models: Option<Value>,
        #[serde(rename = "availableSkills")]
        available_skills: Option<Value>,
        #[serde(rename = "rolePolicies")]
        role_policies: Option<Value>,
        #[serde(rename = "evalScenarios")]
        eval_scenarios: Option<Value>,
        #[serde(rename = "latestEvalReport")]
        latest_eval_report: Option<Value>,
        improvements: Option<Value>,
    },
    RunStarted {
        #[serde(rename = "featureRequest")]
        feature_request: String,
        #[serde(rename = "flowMode")]
        flow_mode: Option<String>,
        #[serde(rename = "agentRole")]
        agent_role: Option<String>,
        #[serde(rename = "resumeSpecId")]
        resume_spec_id: Option<String>,
        #[serde(rename = "skipTests")]
        skip_tests: Option<bool>,
    },
    Status {
        message: String,
        #[serde(rename = "stageIndex")]
        stage_index: i32,
    },
    Markdown {
        chunk: String,
    },
    CycleUpdate {
        cycle: u32,
        #[serde(rename = "maxCycles")]
        max_cycles: u32,
    },
    PackageStatus {
        #[serde(rename = "packageId")]
        package_id: String,
        kind: PackageKind,
        title: String,
        specialty: Option<String>,
        status: PackageStatus,
        cycle: u32,
        #[serde(rename = "errorSummary")]
        error_summary: Option<String>,
    },
    ToolActivity {
        id: String,
        role: String,
        #[serde(rename = "packageId")]
        package_id: Option<String>,
        #[serde(rename = "toolName")]
        tool_name: String,
        summary: String,
        status: ToolActivityStatus,
        #[serde(rename = "durationMs")]
        duration_ms: Option<u64>,
        timestamp: String,
    },
    ReasoningActivity {
        id: String,
        role: String,
        #[serde(rename = "packageId")]
        package_id: Option<String>,
        text: String,
        status: ReasoningStatus,
        timestamp: String,
    },
    AgentActivity {
        item: Value,
    },
    ModelUsed {
        role: String,
        #[serde(rename = "packageId")]
        package_id: Option<String>,
        tier: String,
        model: String,
        timestamp: String,
        #[serde(rename = "routingDecision")]
        routing_decision: Option<Value>,
    },
    WorkflowUsage {
        usage: Value,
    },
    ContextWindow {
        breakdown: Value,
    },
    GateRequest {
        #[serde(rename = "gateId")]
        gate_id: String,
        kind: GateKind,
        title: String,
        description: String,
        choices: Option<Vec<String>>,
        #[serde(rename = "defaultValue")]
        default_value: Option<String>,
        #[serde(rename = "allowCustom")]
        allow_custom: Option<bool>,
        #[serde(rename = "isDeployGate")]
        is_deploy_gate: Option<bool>,
        #[serde(rename = "isOrgSelectionGate")]
        is_org_selection_gate: Option<bool>,
        #[serde(rename = "isInteractiveChat")]
        is_interactive_chat: Option<bool>,
        #[serde(rename = "prUrl")]
        pr_url: Option<String>,
    },
    GateResolved {
        #[serde(rename = "gateId")]
        gate_id: String,
    },
    SpecLoaded {
        spec: Value,
    },
    SpecUpdated {
        spec: Value,
    },
    SpecsUpdated {
        specs: Value,
    },
    OrgsUpdated {
        #[serde(default)]
        orgs: Vec<Value>,
    },
    FactoryUpdated {
        jobs: Vec<FactoryJob>,
        worker: FactoryWorkerStatus,
    },
    ImprovementsUpdated {
        proposals: Value,
    },
    EvaluationStarted {
        #[serde(rename = "runId")]
        run_id: String,
    },
    EvaluationFinished {
        #[serde(rename = "runId")]
        run_id: String,
        #[serde(rename = "createdCount")]
        created_count: u32,
        #[serde(rename = "skippedReason")]
        skipped_reason: Option<String>,
        error: Option<String>,
    },
    RunFinished {
        success: bool,
        error: Option<String>,
        aborted: Option<bool>,
    },
    EvalStarted {
        #[serde(rename = "scenarioIds")]
        scenario_ids: Vec<String>,
        provider: String,
    },
    EvalProgress {
        message: String,
    },
    EvalFinished {
        success: bool,
        report: Option<Value>,
        #[serde(rename = "markdownPath")]
        markdown_path: Option<String>,
        #[serde(rename = "jsonPath")]
        json_path: Option<String>,
        error: Option<String>,
    },
    Snapshot {
        #[serde(rename = "isRunning")]
        is_running: bool,
        #[serde(rename = "rawFeed")]
        raw_feed: String,
        #[serde(rename = "stageIndex")]
        stage_index: i32,
        #[serde(rename = "liveStatus")]
        live_status: String,
        #[serde(rename = "activeSpec")]
        active_spec: Option<Value>,
        #[serde(rename = "activeGate")]
        active_gate: Option<Value>,
        #[serde(rename = "packageStatuses")]
        package_statuses: Value,
        #[serde(rename = "toolActivities")]
        tool_activities: Value,
        #[serde(rename = "modelUsages")]
        model_usages: Option<Value>,
        #[serde(rename = "agentActivities")]
        agent_activities: Option<Value>,
        #[serde(rename = "usageSummary")]
        usage_summary: Option<Value>,
        #[serde(rename = "contextWindows")]
        context_windows: Option<Value>,
        cycle: Option<Value>,
    },
    #[serde(other)]
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_gate_request_and_status() {
        let raw_status = r#"{"type":"status","message":"Architect planning","stageIndex":1}"#;
        let ev: BridgeEvent = serde_json::from_str(raw_status).expect("valid status json");
        match ev {
            BridgeEvent::Status {
                message,
                stage_index,
            } => {
                assert_eq!(message, "Architect planning");
                assert_eq!(stage_index, 1);
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let raw_gate = r#"{"type":"gate_request","gateId":"gate-1","kind":"approval","title":"Approve Spec","description":"Proceed?"}"#;
        let gate: BridgeEvent = serde_json::from_str(raw_gate).expect("valid gate json");
        match gate {
            BridgeEvent::GateRequest {
                gate_id,
                kind,
                title,
                ..
            } => {
                assert_eq!(gate_id, "gate-1");
                assert_eq!(kind, GateKind::Approval);
                assert_eq!(title, "Approve Spec");
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }

    #[test]
    fn serializes_start_run_command() {
        let cmd = BridgeCommand::StartRun {
            request_id: Some("req-1".to_string()),
            params: StartRunParams {
                feature_request: Some("Add healthcheck endpoint".to_string()),
                base_branch: Some("main".to_string()),
                routing_profile: Some("salesforce-enterprise".to_string()),
                use_worktrees: Some(true),
                auto_approve_spec: Some(true),
                force_spec_to_pr: Some(true),
                ..Default::default()
            },
        };
        let json = serde_json::to_string(&cmd).expect("serialize");
        assert!(json.contains(r#""type":"start_run""#));
        assert!(json.contains(r#""featureRequest":"Add healthcheck endpoint""#));
        assert!(json.contains(r#""routingProfile":"salesforce-enterprise""#));
        assert!(json.contains(r#""useWorktrees":true"#));
        assert!(json.contains(r#""autoApproveSpec":true"#));
        assert!(json.contains(r#""forceSpecToPr":true"#));
        assert!(json.contains(r#""requestId":"req-1""#));
    }

    #[test]
    fn deserializes_extended_ui_events_and_monitoring_snapshot() {
        let reasoning_raw = r#"{"type":"reasoning_activity","id":"r1","role":"architect","text":"Checking SOQL selectivity","status":"running","timestamp":"2026-12-29T18:00:00Z"}"#;
        let reasoning: BridgeEvent = serde_json::from_str(reasoning_raw).expect("reasoning");
        assert!(matches!(
            reasoning,
            BridgeEvent::ReasoningActivity {
                status: ReasoningStatus::Running,
                ..
            }
        ));

        let eval_raw =
            r#"{"type":"eval_finished","success":true,"markdownPath":"reports/eval.md"}"#;
        let eval_ev: BridgeEvent = serde_json::from_str(eval_raw).expect("eval");
        assert!(matches!(
            eval_ev,
            BridgeEvent::EvalFinished { success: true, .. }
        ));

        let snapshot_raw = r#"{"type":"snapshot","isRunning":true,"rawFeed":"","stageIndex":2,"liveStatus":"Developing","packageStatuses":[],"toolActivities":[]}"#;
        let snap: BridgeEvent = serde_json::from_str(snapshot_raw).expect("snapshot");
        assert!(matches!(
            snap,
            BridgeEvent::Snapshot {
                is_running: true,
                stage_index: 2,
                ..
            }
        ));

        let monitoring_raw = r#"{
            "workspaceRoot": "/repo",
            "generatedAt": "2026-12-29T18:05:00Z",
            "activeRun": {
                "specId": "spec-1",
                "featureTitle": "Case Escalation",
                "currentStage": "development-and-test",
                "stageIndex": 3,
                "startedAt": "2026-12-29T18:00:00Z",
                "updatedAt": "2026-12-29T18:05:00Z"
            },
            "activeRuns": [],
            "worker": {
                "running": true,
                "workerPoolId": "pool-1",
                "concurrency": 2,
                "activeJobIds": ["job-1"],
                "processedCount": 4
            },
            "factory": {
                "counts": { "total": 2, "queued": 1, "running": 1, "prOpened": 0, "draftPr": 0, "completed": 0, "failed": 0, "cancelled": 0 },
                "activeJobs": [{
                    "id": "job-1",
                    "title": "Apex Trigger",
                    "featureRequest": "Add Account trigger",
                    "autoApproveSpec": true,
                    "status": "running",
                    "priority": 1,
                    "createdAt": "2026-12-29T18:00:00Z",
                    "updatedAt": "2026-12-29T18:04:00Z"
                }],
                "recentJobs": []
            },
            "specs": {
                "total": 3,
                "openCount": 1,
                "completedCount": 2,
                "failedCount": 0,
                "recent": []
            },
            "usage": {
                "factoryCostUsd": 0.42,
                "activeRunInputTokens": 12000,
                "activeRunOutputTokens": 3400,
                "activeRunAiCredits": 1.5
            }
        }"#;
        let monitoring: MonitoringSnapshot =
            serde_json::from_str(monitoring_raw).expect("monitoring snapshot");
        assert!(monitoring.worker.running);
        assert_eq!(monitoring.factory.counts.running, 1);
        assert_eq!(
            monitoring.factory.active_jobs[0].status,
            FactoryJobStatus::Running
        );
        assert_eq!(monitoring.specs.completed_count, 2);
        assert_eq!(monitoring.usage.active_run_input_tokens, 12000);

        let factory_updated_raw = r#"{
            "type": "factory_updated",
            "jobs": [{
                "id": "job-2",
                "title": "LWC Dashboard",
                "featureRequest": "Build Account health LWC",
                "autoApproveSpec": true,
                "status": "queued",
                "priority": 1,
                "createdAt": "2026-12-29T18:10:00Z",
                "updatedAt": "2026-12-29T18:10:00Z"
            }],
            "worker": {
                "running": true,
                "workerPoolId": "pool-2",
                "concurrency": 2,
                "activeJobIds": [],
                "processedCount": 1
            }
        }"#;
        let factory_ev: BridgeEvent =
            serde_json::from_str(factory_updated_raw).expect("factory_updated");
        match factory_ev {
            BridgeEvent::FactoryUpdated { jobs, worker } => {
                assert_eq!(jobs.len(), 1);
                assert_eq!(jobs[0].id, "job-2");
                assert!(worker.running);
                assert_eq!(worker.concurrency, 2);
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }

    #[test]
    fn round_trips_chat_types() {
        let req = ChatRequestParams {
            messages: vec![ChatMessage {
                role: "user".to_string(),
                content: "Explain AccountTrigger #git-diff".to_string(),
            }],
            mode: Some(ChatMode::Ask),
            agent_role: Some("architect".to_string()),
            context_tags: Some(vec!["git-diff".to_string()]),
            attached_files: None,
            model_override: Some("claude-sonnet-4".to_string()),
        };
        let req_json = serde_json::to_string(&req).expect("serialize chat request");
        assert!(req_json.contains(r#""mode":"ask""#));
        assert!(req_json.contains(r#""agentRole":"architect""#));
        let req_back: ChatRequestParams = serde_json::from_str(&req_json).expect("deserialize");
        assert_eq!(req_back.mode, Some(ChatMode::Ask));
        assert_eq!(req_back.messages.len(), 1);

        let resp_raw = r#"{
            "reply": "AccountTrigger delegates to AccountTriggerHandler.",
            "model": "claude-sonnet-4",
            "provider": "anthropic",
            "toolsUsed": [{"name": "read_project_file", "ok": true}],
            "usage": {"inputTokens": 500, "cacheReadTokens": 100, "cacheWriteTokens": 0, "outputTokens": 120, "aiCredits": 0.05}
        }"#;
        let resp: ChatResponse = serde_json::from_str(resp_raw).expect("chat response");
        assert_eq!(resp.tools_used.len(), 1);
        assert!(resp.tools_used[0].ok);
        assert_eq!(resp.usage.input_tokens, 500);

        let cmds_raw = r#"{
            "provider": "copilot",
            "commands": [{"command": "/plan", "description": "Plan first", "template": "/plan ", "category": "core"}]
        }"#;
        let cmds: ChatCommandsResponse = serde_json::from_str(cmds_raw).expect("chat commands");
        assert_eq!(cmds.provider, "copilot");
        assert_eq!(cmds.commands[0].command, "/plan");
    }

    #[test]
    fn round_trips_safety_quarantine_routing_mcp_and_host_types() {
        let blast_req = BlastRadiusParams {
            hints: vec!["AccountService".to_string()],
            dev_org: Some("dev-sandbox".to_string()),
        };
        let blast_json = serde_json::to_string(&blast_req).expect("serialize blast radius");
        assert!(blast_json.contains(r#""hints":["AccountService"]"#));
        assert!(blast_json.contains(r#""devOrg":"dev-sandbox""#));
        let blast_report: BlastRadiusReport = serde_json::from_str(
            r#"{
                "seedComponents": ["AccountService"],
                "impactedFiles": ["force-app/main/default/classes/AccountService.cls"],
                "callers": ["AccountTriggerHandler"],
                "callees": [],
                "impactedTriggers": ["AccountTrigger"],
                "impactedFlows": [],
                "impactedValidationRules": [],
                "impactedPermissionSets": [],
                "impactedTestClasses": ["AccountServiceTest"],
                "toolingEdgesCount": 2
            }"#,
        )
        .expect("blast report");
        assert_eq!(blast_report.tooling_edges_count, 2);
        assert_eq!(
            blast_report.impacted_test_classes,
            vec!["AccountServiceTest"]
        );

        let cp: StepCheckpoint = serde_json::from_str(
            r#"{
                "version": 1,
                "checkpointId": "001-architect",
                "specId": "spec-42",
                "stage": "architecture",
                "role": "architect",
                "label": "Stage architecture (architect)",
                "createdAt": "2027-01-01T00:00:00Z",
                "sessionSnapshot": {},
                "fileSnapshots": {"a.cls": "public class A {}"}
            }"#,
        )
        .expect("checkpoint");
        assert_eq!(cp.checkpoint_id, "001-architect");

        let manifest: RollbackSnapshotManifest = serde_json::from_str(
            r#"{
                "version": 1,
                "runId": "run-9",
                "targetOrg": "dev-sb",
                "createdAt": "2027-01-01T00:00:00Z",
                "files": [{"relPath": "a.cls", "sha256": "abc", "existedBefore": true}]
            }"#,
        )
        .expect("rollback manifest");
        assert_eq!(manifest.files.len(), 1);

        let rb_exec = RollbackExecuteParams {
            run_id: "run-9".to_string(),
            target_org: Some("dev-sb".to_string()),
            dry_run: Some(true),
        };
        let rb_exec_back: RollbackExecuteParams =
            serde_json::from_str(&serde_json::to_string(&rb_exec).expect("ser")).expect("de");
        assert_eq!(rb_exec, rb_exec_back);

        let rb_res: RollbackExecuteResult = serde_json::from_str(
            r#"{"success":true,"targetOrg":"dev-sb","restoredFiles":["a.cls"],"deployId":"0Af000","message":"ok"}"#,
        )
        .expect("rollback result");
        assert!(rb_res.success);

        let conflict: SandboxConflictResult = serde_json::from_str(
            r#"{"hasConflicts":true,"conflictedFiles":["a.cls"],"checkedFiles":["a.cls"],"warnings":[]}"#,
        )
        .expect("sandbox conflict");
        assert!(conflict.has_conflicts);

        let quar_ev: BridgeEvent = serde_json::from_str(
            r#"{
                "type": "quarantine_triggered",
                "run_id": "run-1",
                "quarantine_id": "quar_123",
                "file_path": "force-app/main/default/classes/Bad.cls",
                "guard_rule": "no-soql-in-loop",
                "reason": "SOQL inside loop",
                "unified_diff": "--- a/Bad.cls\n+++ b/Bad.cls",
                "proposed_content": "class Bad {}",
                "timestamp": "2027-01-01T00:00:00Z"
            }"#,
        )
        .expect("quarantine_triggered");
        assert!(matches!(
            quar_ev,
            BridgeEvent::QuarantineTriggered { ref quarantine_id, .. } if quarantine_id == "quar_123"
        ));

        let release = ReleaseQuarantineParams {
            quarantine_id: "quar_123".to_string(),
            action: QuarantineAction::Patch,
            patched_content: Some("class Good {}".to_string()),
        };
        let release_json = serde_json::to_string(&release).expect("serialize release");
        assert!(release_json.contains(r#""action":"patch""#));
        assert!(release_json.contains(r#""quarantineId":"quar_123""#));

        let release_res: ReleaseQuarantineResult = serde_json::from_str(
            r#"{"ok":true,"status":"patched","file_path":"Bad.cls","message":"Patched"}"#,
        )
        .expect("release result");
        assert_eq!(release_res.status, QuarantineStatus::Patched);

        let decision: RoutingDecision = serde_json::from_str(
            r#"{
                "selectedModel": "claude-opus-4",
                "profile": "salesforce-enterprise",
                "matchedRule": "role_default:architect",
                "attemptNumber": 1,
                "fallbackUsed": false,
                "role": "architect",
                "timestamp": "2027-01-01T00:00:00Z"
            }"#,
        )
        .expect("routing decision");
        assert_eq!(decision.selected_model, "claude-opus-4");

        let mcp = McpServerConfig {
            name: "salesforce-dx".to_string(),
            transport: McpTransport::Stdio,
            command: Some("npx".to_string()),
            args: Some(vec!["-y".to_string(), "@salesforce/mcp".to_string()]),
            ..Default::default()
        };
        let mcp_json = serde_json::to_string(&mcp).expect("serialize mcp");
        assert!(mcp_json.contains(r#""transport":"stdio""#));
        let mcp_back: McpServerConfig = serde_json::from_str(&mcp_json).expect("deserialize mcp");
        assert_eq!(mcp, mcp_back);

        let mcp_test: McpTestResult = serde_json::from_str(
            r#"{"ok":true,"toolCount":2,"tools":["run_soql","deploy_metadata"]}"#,
        )
        .expect("mcp test");
        assert!(mcp_test.ok);
        assert_eq!(mcp_test.tool_count, 2);

        for (variant, expected) in [
            (HostMethod::FsRead, r#""fs/read""#),
            (HostMethod::FsWrite, r#""fs/write""#),
            (HostMethod::DiagnosticsGet, r#""diagnostics/get""#),
            (HostMethod::TerminalRun, r#""terminal/run""#),
            (HostMethod::PermissionRequest, r#""permission/request""#),
            (HostMethod::ChangePropose, r#""change/propose""#),
        ] {
            let encoded = serde_json::to_string(&variant).expect("serialize HostMethod");
            assert_eq!(encoded, expected);
            let decoded: HostMethod =
                serde_json::from_str(&encoded).expect("deserialize HostMethod");
            assert_eq!(decoded, variant);
            assert_eq!(HostMethod::parse(variant.as_str()), Some(variant));
        }

        let start = StartRunParams {
            feature_request: Some("Record run test".to_string()),
            record_run: Some(true),
            ..Default::default()
        };
        let start_json = serde_json::to_string(&start).expect("serialize start");
        assert!(start_json.contains(r#""recordRun":true"#));
    }

    #[test]
    fn round_trips_typed_bridge_response_structs_with_forward_compat() {
        let org: SfOrgInfo = serde_json::from_str(
            r#"{"alias":"dev-sb","username":"dev@example.com","type":"sandbox","isDefault":true,"isSandbox":true,"futureField":123}"#,
        )
        .expect("SfOrgInfo");
        assert_eq!(org.alias.as_deref(), Some("dev-sb"));
        assert_eq!(org.org_type, "sandbox");
        assert!(org.is_default);
        assert!(org.extra.contains_key("futureField"));
        let org_back: SfOrgInfo =
            serde_json::from_str(&serde_json::to_string(&org).expect("ser org")).expect("de org");
        assert_eq!(org, org_back);

        let limits: OrgLimitsResponse = serde_json::from_str(
            r#"{
                "targetOrg": "dev-sb",
                "limits": [{"name": "DailyApiRequests", "max": 100000, "remaining": 95000, "usedPct": 5.0}],
                "warnings": [],
                "critical": [],
                "ok": true,
                "extraMeta": "v2"
            }"#,
        )
        .expect("OrgLimitsResponse");
        assert_eq!(limits.target_org, "dev-sb");
        assert_eq!(limits.limits.len(), 1);
        assert_eq!(limits.limits[0].name, "DailyApiRequests");
        assert!(limits.ok);
        assert!(limits.extra.contains_key("extraMeta"));

        let skill: SkillSummary = serde_json::from_str(
            r#"{"name":"triggers","description":"Apex trigger standards","dirPath":".agent/skills/triggers","newFlag":true}"#,
        )
        .expect("SkillSummary");
        assert_eq!(skill.name, "triggers");
        assert!(skill.extra.contains_key("newFlag"));

        let skill_content: SkillContentResponse = serde_json::from_str(
            r##"{"name":"triggers","file":"SKILL.md","content":"# Triggers","resources":["examples.md"]}"##,
        )
        .expect("SkillContentResponse");
        assert_eq!(skill_content.file, "SKILL.md");
        assert_eq!(skill_content.resources, vec!["examples.md"]);

        let flow: FlowDescriptor = serde_json::from_str(
            r#"{
                "id": "sdd",
                "name": "Spec-Driven Development",
                "description": "Full 6-agent SDD pipeline",
                "kind": "pipeline",
                "supportsWorktrees": true,
                "supportsResume": true,
                "supportsSpecToPr": true,
                "uiHints": {"launcherTitle": "SDD Pipeline"}
            }"#,
        )
        .expect("FlowDescriptor");
        assert_eq!(flow.id, "sdd");
        assert!(flow.supports_worktrees);
        assert_eq!(
            flow.ui_hints
                .as_ref()
                .and_then(|h| h.launcher_title.as_deref()),
            Some("SDD Pipeline")
        );

        let branches: GitBranchList = serde_json::from_str(
            r#"{"isGitRepo":true,"currentBranch":"main","branches":["main","feat/s7"]}"#,
        )
        .expect("GitBranchList");
        assert!(branches.is_git_repo);
        assert_eq!(branches.current_branch.as_deref(), Some("main"));
        assert_eq!(branches.branches.len(), 2);

        let wt: GitWorktreeInfo = serde_json::from_str(
            r#"{"path":"/repo/.worktrees/feat","head":"abc123","branch":"feat/s7","bare":false}"#,
        )
        .expect("GitWorktreeInfo");
        assert_eq!(wt.branch.as_deref(), Some("feat/s7"));

        let upd_check: UpdateCheckResult = serde_json::from_str(
            r#"{
                "currentVersion": "0.1.9",
                "latestVersion": "0.1.10",
                "updateAvailable": true,
                "releaseUrl": "https://example.com/release",
                "releaseNotes": "Bug fixes",
                "assetName": "harness.tar.gz"
            }"#,
        )
        .expect("UpdateCheckResult");
        assert!(upd_check.update_available);
        assert_eq!(upd_check.latest_version, "0.1.10");

        let upd_apply: UpdateApplyResult = serde_json::from_str(
            r#"{
                "updated": true,
                "previousVersion": "0.1.9",
                "newVersion": "0.1.10",
                "dependenciesUpdated": false,
                "restartRequired": true,
                "message": "Updated successfully"
            }"#,
        )
        .expect("UpdateApplyResult");
        assert!(upd_apply.updated);
        assert!(upd_apply.restart_required);

        let docker: DockerCheckResult =
            serde_json::from_str(r#"{"available":true,"version":"27.1.1"}"#)
                .expect("DockerCheckResult");
        assert!(docker.available);
        assert_eq!(docker.version.as_deref(), Some("27.1.1"));

        let op: OnePasswordStatus = serde_json::from_str(
            r#"{"installed":true,"signedIn":true,"account":"dev@example.com","message":"ready"}"#,
        )
        .expect("OnePasswordStatus");
        assert!(op.signed_in);
        assert_eq!(op.account.as_deref(), Some("dev@example.com"));

        let models: ModelsListResponse = serde_json::from_str(
            r#"{"provider":"copilot","models":[{"id":"gpt-4.1","label":"GPT-4.1","tierHint":"standard"}]}"#,
        )
        .expect("ModelsListResponse");
        assert_eq!(models.provider, "copilot");
        assert_eq!(models.models.len(), 1);
        assert_eq!(models.models[0].id, "gpt-4.1");

        let scenario: EvalScenarioSummary = serde_json::from_str(
            r#"{"id":"s1","title":"Trigger Handler","domain":"apex","featureRequest":"Build trigger"}"#,
        )
        .expect("EvalScenarioSummary");
        assert_eq!(scenario.id, "s1");

        let eval_run: EvalRunResult = serde_json::from_str(
            r#"{
                "report": {
                    "timestamp": "2027-01-02T00:00:00Z",
                    "provider": "copilot",
                    "totalScenarios": 2,
                    "passedScenarios": 2,
                    "averageScore": 96.5,
                    "totalDurationMs": 4200,
                    "scenarios": []
                },
                "jsonPath": ".harness/evals/eval.json",
                "markdownPath": ".harness/evals/eval.md"
            }"#,
        )
        .expect("EvalRunResult");
        assert_eq!(eval_run.effective_report().passed_scenarios, 2);
        assert_eq!(
            eval_run.markdown_path.as_deref(),
            Some(".harness/evals/eval.md")
        );

        let proposal: ImprovementProposal = serde_json::from_str(
            r#"{
                "id": "prop-1",
                "title": "Tighten SOQL rule",
                "summary": "Add selectivity guidance",
                "targetType": "skill",
                "targetName": "platform-soql-query",
                "source": {"runId": "run-7", "flowType": "SDD", "stage": "review"},
                "problemDescription": "Non-selective query",
                "proposedChange": "Add indexed filter check",
                "frictionMoments": [],
                "status": "new",
                "priority": "high",
                "createdAt": "2027-01-02T00:00:00Z",
                "updatedAt": "2027-01-02T00:00:00Z"
            }"#,
        )
        .expect("ImprovementProposal");
        assert_eq!(proposal.id, "prop-1");
        assert_eq!(
            proposal.source.as_ref().map(|s| s.run_id.as_str()),
            Some("run-7")
        );

        let ctx: WorkspaceContext = serde_json::from_str(
            r#"{
                "workspaceRoot": "/repo",
                "isSalesforceProject": true,
                "orgs": [{"alias": "dev-sb", "username": "dev@example.com", "type": "sandbox"}],
                "branches": ["main"],
                "currentBranch": "main",
                "specs": [],
                "specsCount": 0,
                "skills": [{"name": "triggers", "description": "Triggers"}],
                "availableSkills": [{"name": "triggers", "description": "Triggers"}],
                "availableProviders": [{"id": "copilot", "label": "GitHub Copilot CLI"}],
                "availableModels": [{"id": "gpt-4.1", "label": "GPT-4.1"}],
                "evalScenarios": [{"id": "s1", "title": "Trigger", "domain": "apex", "featureRequest": "Build"}],
                "latestEvalReport": null,
                "improvements": [],
                "serverExtra": "ignored-safely"
            }"#,
        )
        .expect("WorkspaceContext");
        assert!(ctx.is_salesforce_project);
        assert_eq!(ctx.orgs.len(), 1);
        assert_eq!(ctx.skills.len(), 1);
        assert_eq!(ctx.available_providers.len(), 1);
        assert!(ctx.extra.contains_key("serverExtra"));
    }

    #[test]
    fn round_trips_sf_dx_types_and_dead_letter_status() {
        let dead_letter: FactoryJobStatus =
            serde_json::from_str(r#""dead_letter""#).expect("dead_letter status");
        assert_eq!(dead_letter, FactoryJobStatus::DeadLetter);
        assert_eq!(
            serde_json::to_string(&FactoryJobStatus::DeadLetter).expect("ser dead_letter"),
            r#""dead_letter""#
        );

        let soql_params = SoqlQueryParams {
            target_org: "dev-sb".to_string(),
            query: "SELECT Id, Name FROM Account LIMIT 5".to_string(),
            use_tooling_api: Some(false),
            limit: Some(5),
            ..Default::default()
        };
        let soql_json = serde_json::to_string(&soql_params).expect("ser soql params");
        assert!(soql_json.contains(r#""targetOrg":"dev-sb""#));
        assert!(soql_json.contains(r#""useToolingApi":false"#));

        let soql_res: SoqlQueryResult = serde_json::from_str(
            r#"{
                "targetOrg": "dev-sb",
                "query": "SELECT Id FROM Account",
                "useToolingApi": false,
                "totalSize": 1,
                "done": true,
                "records": [{"Id": "001000000000001"}],
                "nextRecordsUrl": null
            }"#,
        )
        .expect("de soql result");
        assert_eq!(soql_res.total_size, 1);
        assert!(soql_res.done);
        assert!(soql_res.extra.contains_key("nextRecordsUrl"));

        let describe_params = DescribeSObjectParams {
            target_org: "dev-sb".to_string(),
            sobject: "Account".to_string(),
            use_tooling_api: None,
            ..Default::default()
        };
        let desc_json = serde_json::to_string(&describe_params).expect("ser describe params");
        assert!(desc_json.contains(r#""sobject":"Account""#));

        let describe_res: DescribeSObjectResult = serde_json::from_str(
            r#"{
                "targetOrg": "dev-sb",
                "sobject": "Account",
                "label": "Account",
                "custom": false,
                "fields": [{"name": "Name", "type": "string"}],
                "childRelationships": [],
                "recordTypeInfos": [],
                "keyPrefix": "001"
            }"#,
        )
        .expect("de describe result");
        assert_eq!(describe_res.sobject, "Account");
        assert_eq!(describe_res.fields.len(), 1);
        assert!(describe_res.extra.contains_key("keyPrefix"));

        let log_list: ApexLogListResult = serde_json::from_str(
            r#"{
                "targetOrg": "dev-sb",
                "logs": [{
                    "id": "07L000000000001AAA",
                    "application": "Browser",
                    "durationMilliseconds": 42,
                    "status": "Success",
                    "logUser": "dev@example.com"
                }]
            }"#,
        )
        .expect("de apex log list");
        assert_eq!(log_list.logs.len(), 1);
        assert_eq!(log_list.logs[0].id, "07L000000000001AAA");
        assert!(log_list.logs[0].extra.contains_key("logUser"));

        let log_content: ApexLogContentResult = serde_json::from_str(
            r#"{
                "targetOrg": "dev-sb",
                "logId": "07L000000000001AAA",
                "log": "59.0 APEX_CODE,DEBUG\nUSER_DEBUG|[1]|Hello"
            }"#,
        )
        .expect("de apex log content");
        assert_eq!(log_content.log_id.as_deref(), Some("07L000000000001AAA"));
        assert!(log_content.log.contains("USER_DEBUG"));

        let metadata_list: OrgMetadataListResult = serde_json::from_str(
            r#"{
                "targetOrg": "dev-sb",
                "metadataType": "ApexClass",
                "items": [{
                    "fullName": "AccountService",
                    "type": "ApexClass",
                    "fileName": "classes/AccountService.cls"
                }]
            }"#,
        )
        .expect("de org metadata list");
        assert_eq!(metadata_list.items.len(), 1);
        assert_eq!(metadata_list.items[0].full_name, "AccountService");

        let sobjects: SObjectListResult = serde_json::from_str(
            r#"{
                "targetOrg": "dev-sb",
                "scope": "custom",
                "sobjects": ["Invoice__c", "Payment__c"]
            }"#,
        )
        .expect("de sobject list");
        assert_eq!(sobjects.sobjects.len(), 2);
        assert_eq!(sobjects.scope.as_deref(), Some("custom"));
    }

    #[test]
    fn round_trips_manifest_generate_types() {
        let params = ManifestGenerateParams {
            changed_files: Some(vec![
                "force-app/main/default/classes/AccountService.cls".to_string()
            ]),
            deleted_files: Some(vec![
                "force-app/main/default/classes/LegacyHelper.cls".to_string()
            ]),
            base_branch: Some("main".to_string()),
            api_version: Some("62.0".to_string()),
            ..Default::default()
        };
        let params_json = serde_json::to_string(&params).expect("ser manifest params");
        assert!(params_json.contains(r#""changedFiles""#));
        assert!(params_json.contains(r#""deletedFiles""#));
        assert!(params_json.contains(r#""baseBranch":"main""#));
        assert!(params_json.contains(r#""apiVersion":"62.0""#));
        let params_back: ManifestGenerateParams =
            serde_json::from_str(&params_json).expect("de manifest params");
        assert_eq!(params, params_back);

        let result: ManifestGenerateResult = serde_json::from_str(
            r#"{
                "apiVersion": "62.0",
                "packageXml": "<Package xmlns=\"http://soap.sforce.com/2006/04/metadata\"></Package>",
                "destructiveChangesPostXml": "<Package></Package>",
                "includedCount": 1,
                "deletedCount": 1,
                "unmappedFiles": ["README.md"],
                "futureField": "preserved"
            }"#,
        )
        .expect("de manifest result");
        assert_eq!(result.api_version.as_deref(), Some("62.0"));
        assert_eq!(result.included_count, 1);
        assert_eq!(result.deleted_count, 1);
        assert_eq!(result.unmapped_files, vec!["README.md"]);
        assert!(result.package_xml.is_some());
        assert!(result.destructive_changes_post_xml.is_some());
        assert_eq!(
            result.extra.get("futureField"),
            Some(&Value::String("preserved".to_string()))
        );
        let result_back: ManifestGenerateResult =
            serde_json::from_str(&serde_json::to_string(&result).expect("ser manifest result"))
                .expect("de manifest result roundtrip");
        assert_eq!(result, result_back);
    }

    #[test]
    fn round_trips_factory_org_mode_and_scratch_org_pool_status() {
        assert_eq!(
            serde_json::to_string(&FactoryOrgMode::Sandbox).expect("ser sandbox"),
            r#""sandbox""#
        );
        assert_eq!(
            serde_json::to_string(&FactoryOrgMode::ScratchOrgPool).expect("ser scratch-org-pool"),
            r#""scratch-org-pool""#
        );
        assert_eq!(
            serde_json::from_str::<FactoryOrgMode>(r#""sandbox""#).expect("de sandbox"),
            FactoryOrgMode::Sandbox
        );
        assert_eq!(
            serde_json::from_str::<FactoryOrgMode>(r#""scratch-org-pool""#)
                .expect("de scratch-org-pool"),
            FactoryOrgMode::ScratchOrgPool
        );

        let enqueue = FactoryEnqueueParams {
            feature_request: "Add trigger".to_string(),
            org_mode: Some(FactoryOrgMode::ScratchOrgPool),
            ..Default::default()
        };
        let enqueue_json = serde_json::to_string(&enqueue).expect("ser enqueue");
        assert!(enqueue_json.contains(r#""orgMode":"scratch-org-pool""#));
        let enqueue_back: FactoryEnqueueParams =
            serde_json::from_str(&enqueue_json).expect("de enqueue");
        assert_eq!(enqueue_back.org_mode, Some(FactoryOrgMode::ScratchOrgPool));

        let status: ScratchOrgPoolStatus = serde_json::from_str(
            r#"{
                "orgMode": "scratch-org-pool",
                "maxPoolSize": 4,
                "total": 2,
                "available": 1,
                "leased": 1,
                "orgs": [{
                    "alias": "factory-scratch-1",
                    "username": "test-1@example.com",
                    "status": "leased",
                    "leasedByJobId": "job-42",
                    "createdAt": "2027-01-01T00:00:00.000Z",
                    "expiresAt": "2027-01-02T00:00:00.000Z",
                    "lastUsedAt": "2027-01-01T12:00:00.000Z",
                    "runCount": 2,
                    "futureEntryField": true
                }],
                "futurePoolField": "preserved"
            }"#,
        )
        .expect("de ScratchOrgPoolStatus");
        assert_eq!(status.org_mode, FactoryOrgMode::ScratchOrgPool);
        assert_eq!(status.max_pool_size, 4);
        assert_eq!(status.total, 2);
        assert_eq!(status.available, 1);
        assert_eq!(status.leased, 1);
        assert_eq!(status.orgs.len(), 1);
        assert_eq!(status.orgs[0].alias, "factory-scratch-1");
        assert_eq!(status.orgs[0].status, "leased");
        assert_eq!(status.orgs[0].run_count, 2);
        assert_eq!(status.orgs[0].leased_by_job_id.as_deref(), Some("job-42"));
        assert_eq!(
            status.orgs[0].extra.get("futureEntryField"),
            Some(&Value::Bool(true))
        );
        assert_eq!(
            status.extra.get("futurePoolField"),
            Some(&Value::String("preserved".to_string()))
        );
        let status_back: ScratchOrgPoolStatus =
            serde_json::from_str(&serde_json::to_string(&status).expect("ser status"))
                .expect("de status roundtrip");
        assert_eq!(status, status_back);
    }

    #[test]
    fn round_trips_flow_agent_policy_override() {
        let override_cfg: FlowAgentPolicyOverride = serde_json::from_str(
            r#"{
                "addTools": ["git_diff"],
                "removeTools": ["run_workspace_command"],
                "addSfOperations": ["apex_run"],
                "removeSfOperations": ["validate"],
                "addSkills": ["triggers"],
                "removeSkills": ["flows"],
                "extraInstructions": "Keep prototypes minimal.",
                "futurePolicyFlag": true
            }"#,
        )
        .expect("de FlowAgentPolicyOverride");
        assert_eq!(override_cfg.add_tools, vec!["git_diff"]);
        assert_eq!(override_cfg.remove_tools, vec!["run_workspace_command"]);
        assert_eq!(override_cfg.add_sf_operations, vec!["apex_run"]);
        assert_eq!(override_cfg.remove_sf_operations, vec!["validate"]);
        assert_eq!(override_cfg.add_skills, vec!["triggers"]);
        assert_eq!(override_cfg.remove_skills, vec!["flows"]);
        assert_eq!(
            override_cfg.extra_instructions.as_deref(),
            Some("Keep prototypes minimal.")
        );
        assert_eq!(
            override_cfg.extra.get("futurePolicyFlag"),
            Some(&Value::Bool(true))
        );

        let serialized = serde_json::to_string(&override_cfg).expect("ser FlowAgentPolicyOverride");
        assert!(serialized.contains(r#""addTools":["git_diff"]"#));
        assert!(serialized.contains(r#""addSfOperations":["apex_run"]"#));
        assert!(serialized.contains(r#""extraInstructions":"Keep prototypes minimal.""#));
        let round_tripped: FlowAgentPolicyOverride =
            serde_json::from_str(&serialized).expect("de FlowAgentPolicyOverride roundtrip");
        assert_eq!(override_cfg, round_tripped);

        let empty: FlowAgentPolicyOverride =
            serde_json::from_str("{}").expect("de empty FlowAgentPolicyOverride");
        assert_eq!(empty, FlowAgentPolicyOverride::default());
        assert_eq!(
            serde_json::to_string(&empty).expect("ser empty FlowAgentPolicyOverride"),
            "{}"
        );
    }
}
