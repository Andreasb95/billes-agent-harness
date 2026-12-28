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
use billes_harness_adapter::{BridgeConfig, BridgeEvent, GateResponse, HarnessBridge, StartRunParams};

let bridge = HarnessBridge::spawn(BridgeConfig::for_global_cli("/path/to/repo"))?;
let events = bridge.take_event_receiver().unwrap();

// Query existing specs or config
let (_status, specs) = bridge.api_request("GET", "/api/specs", None, Duration::from_secs(5))?;

// Start a pipeline run
bridge.start_run(StartRunParams {
    feature_request: Some("Add rate limiting to API routes".to_string()),
    base_branch: Some("main".to_string()),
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
        _ => {}
    }
}
```
