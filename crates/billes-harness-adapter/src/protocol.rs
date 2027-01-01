use std::collections::HashMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_approve_spec: Option<bool>,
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
            BridgeEvent::Status { message, stage_index } => {
                assert_eq!(message, "Architect planning");
                assert_eq!(stage_index, 1);
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let raw_gate = r#"{"type":"gate_request","gateId":"gate-1","kind":"approval","title":"Approve Spec","description":"Proceed?"}"#;
        let gate: BridgeEvent = serde_json::from_str(raw_gate).expect("valid gate json");
        match gate {
            BridgeEvent::GateRequest { gate_id, kind, title, .. } => {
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

        let eval_raw = r#"{"type":"eval_finished","success":true,"markdownPath":"reports/eval.md"}"#;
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
        assert_eq!(monitoring.factory.active_jobs[0].status, FactoryJobStatus::Running);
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
}
