# `billes-harness-adapter`

Rust adapter crate for integrating **Bille's Agent Harness** into **Bille's IDE** (or any Rust-based IDE/editor).

## Usage

Add to your IDE's `Cargo.toml`:

```toml
[dependencies]
billes-harness-adapter = { path = "../SF agent harness/crates/billes-harness-adapter" }
```

Connect from Rust:

```rust
use std::time::Duration;
use billes_harness_adapter::{
    BridgeConfig, BridgeEvent, FactoryEnqueueParams, GateResponse, HarnessBridge, StartRunParams,
};

let bridge = HarnessBridge::spawn(BridgeConfig::for_global_cli("/path/to/repo"))?;
let events = bridge.take_event_receiver().unwrap();

// Command center: monitor active runs, factory worker, queue counts & token/credit usage
let snapshot = bridge.get_monitoring(Duration::from_secs(5))?;
println!(
    "Factory running={} queued={} active_jobs={} specs_open={}",
    snapshot.worker.running,
    snapshot.factory.counts.queued,
    snapshot.factory.counts.running,
    snapshot.specs.open_count
);

// Enqueue a factory job & start the autonomous worker pool
let job = bridge.enqueue_factory_job(
    FactoryEnqueueParams {
        feature_request: "Add rate limiting to API routes".to_string(),
        base_branch: Some("main".to_string()),
        auto_approve_spec: Some(true),
        ..Default::default()
    },
    Duration::from_secs(5),
)?;
let worker = bridge.start_factory_worker(Some(2), None, Some(true), Duration::from_secs(5))?;
println!("Queued {} and started worker {}", job.id, worker.worker_pool_id);

// Or start an interactive SDD pipeline run
bridge.start_run(StartRunParams {
    feature_request: Some("Add rate limiting to API routes".to_string()),
    base_branch: Some("main".to_string()),
    use_worktrees: Some(true),
    ..Default::default()
})?;

// In your IDE's event loop / UI thread:
for event in events {
    match event {
        BridgeEvent::Status { message, stage_index } => { /* update stage bar */ }
        BridgeEvent::Markdown { chunk } => { /* append to AI panel */ }
        BridgeEvent::GateRequest { gate_id, title, description, .. } => {
            // Show native IDE modal, then respond:
            bridge.respond_gate(gate_id, GateResponse::approve())?;
        }
        BridgeEvent::RunFinished { success, .. } => break,
        BridgeEvent::HealProgress { message } => { /* stream self-healing progress */ }
        _ => {}
    }
}
```

## Eval, Self-Healing & Skill Improvements APIs

```rust
use billes_harness_adapter::{EvalReplayParams, EvalRunParams, SelfHealingParams};

// List benchmark scenarios & run evals
let scenarios = bridge.list_eval_scenarios(Duration::from_secs(5))?;
let report = bridge.run_eval(
    EvalRunParams {
        scenario_ids: Some(vec!["trigger-handler-one-per-object".to_string()]),
        trials: Some(3),
        ..Default::default()
    },
    Duration::from_secs(120),
)?;

// Replay a recorded run against evals
let replay = bridge.replay_eval(
    EvalReplayParams {
        recording_path: ".harness/recordings/run-123.json".to_string(),
        offline_replay: Some(true),
        ..Default::default()
    },
    Duration::from_secs(30),
)?;

// Run evidence-gated self-healing & manage skill/role improvement proposals
let heal = bridge.run_self_healing(
    SelfHealingParams {
        recording_path: ".harness/recordings/run-123.json".to_string(),
        min_occurrences: Some(2),
        dry_run: Some(true),
    },
    Duration::from_secs(30),
)?;
let improvements = bridge.list_improvements(Duration::from_secs(5))?;
```

## Implementing `HostApiHandler` (Protocol 1.2)

When `StartRunParams::use_host_fs` or `StartRunParams::use_host_terminal` is enabled, the harness emits `BridgeEvent::HostRequest` frames for buffer-aware file IO, IDE diagnostics, terminal execution, permission prompts, and inline diff proposals. Implement `HostApiHandler` (overriding only the methods your IDE supports) and delegate via `HarnessBridge::dispatch_host_request`:

```rust
use billes_harness_adapter::{
    BridgeEvent, FsReadParams, FsReadResult, FsWriteParams, FsWriteResult, HostApiHandler,
    PermissionRequestParams, PermissionRequestResult,
};

struct MyIdeHost;

impl HostApiHandler for MyIdeHost {
    fn fs_read(&self, params: FsReadParams) -> Result<FsReadResult, String> {
        let content = std::fs::read_to_string(&params.path).map_err(|e| e.to_string())?;
        Ok(FsReadResult {
            content,
            dirty: false,
            ..Default::default()
        })
    }

    fn fs_write(&self, params: FsWriteParams) -> Result<FsWriteResult, String> {
        std::fs::write(&params.path, &params.content).map_err(|e| e.to_string())?;
        Ok(FsWriteResult {
            ok: true,
            ..Default::default()
        })
    }

    fn permission_request(
        &self,
        params: PermissionRequestParams,
    ) -> Result<PermissionRequestResult, String> {
        Ok(PermissionRequestResult {
            granted: params.action != "dangerous",
            ..Default::default()
        })
    }
}

// Inside your event loop:
// BridgeEvent::HostRequest { request_id, method, params } => {
//     bridge.dispatch_host_request(&host, &request_id, &method, params)?;
// }
```

## Complete API Overview

`HarnessBridge` provides typed parity with all standalone harness capabilities over the NDJSON stdio bridge. All typed response structs are forward-compatible (`#[serde(default)]` with `extra: HashMap<String, Value>`):

| Domain | `HarnessBridge` Methods | Key Protocol Types |
|---|---|---|
| **Pipeline, Gates, Lifecycle & Host API** | `start_run`, `cancel_run`, `respond_gate`, `respond_host`, `dispatch_host_request`, `set_workspace`, `ping`, `is_alive`, `health_check`, `recent_stderr`, `shutdown` | `StartRunParams`, `GateResponse`, `HostMethod`, `HostApiHandler`, `BridgeEventLoop`, `SupervisedBridge`, `SupervisorConfig`, `FsReadParams`/`FsReadResult`, `FsWriteParams`/`FsWriteResult`, `DiagnosticsGetParams`/`DiagnosticsGetResult`, `TerminalRunParams`/`TerminalRunResult`, `PermissionRequestParams`/`PermissionRequestResult`, `ChangeProposeParams`/`ChangeProposeResult`, `DiffHunk`, `BridgeCommand`, `BridgeEvent` |
| **Headless Salesforce DX** | `query_soql`, `describe_sobject`, `list_apex_logs`, `get_apex_log`, `list_metadata`, `list_sobjects` | `SoqlQueryParams`, `SoqlQueryResult`, `DescribeSObjectParams`, `DescribeSObjectResult`, `ApexLogSummary`, `ApexLogListResult`, `ApexLogContentResult`, `OrgMetadataItem`, `OrgMetadataListResult`, `SObjectListResult` |
| **General AI Chat** | `chat`, `compact_chat`, `list_chat_commands`, `search_chat_files` | `ChatMessage`, `ChatMode`, `ChatRequestParams`, `ChatResponse`, `ChatToolUsed`, `ChatUsage`, `ChatSlashCommand`, `ChatCommandsResponse` |
| **Workspace, Orgs, Skills, Flows & Git** | `get_context`, `get_monitoring`, `list_orgs`, `get_org_limits`, `list_skills`, `get_skill_content`, `list_agent_policies`, `list_flows`, `list_git_branches`, `list_git_worktrees`, `remove_git_worktree` | `WorkspaceContext`, `SfOrgInfo`, `SfOrgLimit`, `OrgLimitsResponse`, `SkillSummary`, `SkillContentResponse`, `FlowDescriptor`, `FlowUiHints`, `GitBranchList`, `GitWorktreeInfo`, `MonitoringSnapshot`, `ActiveRunSummary`, `MonitoringUsageStats` |
| **Specs & Factory Queue** | `list_specs`, `get_spec`, `delete_spec`, `list_factory_jobs`, `enqueue_factory_job`, `ingest_factory_inbox`, `save_factory_inbox`, `factory_job_action`, `get_factory_job_log`, `get_factory_job_detail`, `start_factory_worker`, `stop_factory_worker` | `SpecSummary`, `SpecsOverview`, `FactoryEnqueueParams`, `FactoryInboxSaveParams`, `FactoryJob`, `FactoryJobStatus`, `FactoryJobAction`, `FactoryWorkerStatus`, `FactoryOverview` |
| **Salesforce Enterprise Safety** | `analyze_blast_radius`, `list_checkpoints`, `list_rollback_snapshots`, `execute_rollback`, `check_sandbox_conflicts` | `BlastRadiusParams`, `BlastRadiusReport`, `StepCheckpoint`, `RollbackSnapshotManifest`, `RollbackFileEntry`, `RollbackExecuteParams`, `RollbackExecuteResult`, `SandboxConflictParams`, `SandboxConflictResult` |
| **Quarantine Overrides** | `list_quarantine`, `release_quarantine` | `QuarantineAction`, `QuarantineStatus`, `QuarantineRecord`, `ReleaseQuarantineParams`, `ReleaseQuarantineResult`, `BridgeEvent::QuarantineTriggered` |
| **Settings, Sandbox, 1Password & Models** | `get_config`, `save_config`, `list_models`, `check_docker`, `save_allowed_hosts`, `save_write_paths`, `get_onepassword_status`, `test_onepassword_ref` | `ModelsListResponse`, `ProviderModelOption`, `ConfiguredProviderOption`, `DockerCheckResult`, `OnePasswordStatus` |
| **Model Routing** | `get_routing_config`, `save_routing_config`, `simulate_routing` | `RoutingSimulateParams`, `RoutingDecision` |
| **MCP Servers** | `list_mcp_servers`, `upsert_mcp_server`, `delete_mcp_server`, `test_mcp_server` | `McpTransport`, `McpServerConfig`, `McpServerTestParams`, `McpTestResult` |
| **Evals, Self-Healing & Improvements** | `list_eval_scenarios`, `get_latest_eval`, `run_eval`, `replay_eval`, `run_self_healing`, `list_improvements`, `update_improvement`, `evaluate_run_improvements`, `run_improvement_eval_gate` | `EvalScenarioSummary`, `EvalScenarioMeta`, `EvalRunParams`, `EvalReplayParams`, `EvalRunResult`, `SelfHealingParams`, `SelfHealingResult`, `ImprovementProposal`, `ImprovementProposalSource` |
| **Self-Update** | `check_update`, `apply_update` | `UpdateCheckResult`, `UpdateApplyResult` |
