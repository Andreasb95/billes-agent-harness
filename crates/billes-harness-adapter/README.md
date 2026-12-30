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
let worker = bridge.start_factory_worker(Some(2), None, Duration::from_secs(5))?;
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
