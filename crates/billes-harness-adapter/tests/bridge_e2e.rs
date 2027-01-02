use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use billes_harness_adapter::{
    is_compatible_protocol, BlastRadiusParams, BridgeConfig, BridgeEvent, BridgeEventLoop,
    HarnessBridge,
};

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("{prefix}-{pid}-{nanos}"));
        fs::create_dir_all(&path).expect("create temp workspace directory");
        Self { path }
    }

    fn path(&self) -> &PathBuf {
        &self.path
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn end_to_end_rust_to_node_bridge_roundtrip() {
    let cli_script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/cli.js");
    assert!(
        cli_script.exists(),
        "expected compiled CLI at {} (run `npm run build` first)",
        cli_script.display()
    );

    let temp_dir = TempDirGuard::new("billes-bridge-e2e");
    let temp_path = temp_dir.path().clone();

    let bridge = HarnessBridge::spawn(BridgeConfig::for_node_cli(&cli_script, &temp_path))
        .expect("spawn real Node.js harness bridge");

    let events_rx = bridge
        .take_event_receiver()
        .expect("event receiver should be available once");

    // 1. Wait for BridgeReady and verify protocol compatibility.
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut ready_version: Option<String> = None;
    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match events_rx.recv_timeout(remaining.min(Duration::from_millis(250))) {
            Ok(BridgeEvent::BridgeReady {
                protocol_version, ..
            }) => {
                ready_version = Some(protocol_version);
                break;
            }
            Ok(_) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                panic!(
                    "bridge disconnected before BridgeReady; stderr:\n{}",
                    bridge.recent_stderr()
                );
            }
        }
    }

    let protocol_version = ready_version.unwrap_or_else(|| {
        panic!(
            "timed out waiting for BridgeReady; stderr:\n{}",
            bridge.recent_stderr()
        )
    });
    assert!(
        is_compatible_protocol(&protocol_version),
        "incompatible protocol version: {protocol_version}"
    );

    // 2. Verify liveness & health_check.
    assert!(bridge.is_alive(), "bridge should be alive after ready");
    assert!(
        bridge
            .health_check(Duration::from_secs(5))
            .expect("health_check should succeed"),
        "health_check should return true"
    );

    // 3. Verify core NDJSON stdio commands & API endpoints end-to-end.
    let pong_ts = bridge
        .ping(Duration::from_secs(5))
        .expect("ping should succeed");
    assert!(!pong_ts.is_empty(), "pong timestamp should be non-empty");

    let config = bridge
        .get_config(Duration::from_secs(5))
        .expect("get_config should succeed");
    assert!(
        config.is_object(),
        "get_config should return a JSON object, got: {config}"
    );

    let flows = bridge
        .list_flows(false, Duration::from_secs(5))
        .expect("list_flows should succeed");
    assert!(!flows.is_empty(), "expected at least one built-in flow");

    let specs = bridge
        .list_specs(Duration::from_secs(5))
        .expect("list_specs should succeed");
    assert!(
        specs.is_empty(),
        "fresh temp workspace should have no persisted specs"
    );

    bridge
        .set_workspace(temp_path.to_string_lossy().into_owned())
        .expect("set_workspace should succeed");

    // Verify bridge remains responsive after set_workspace.
    let pong_after = bridge
        .ping(Duration::from_secs(5))
        .expect("ping after set_workspace should succeed");
    assert!(!pong_after.is_empty());

    // 4. Clean shutdown & temp directory removal.
    bridge.shutdown().expect("shutdown should exit cleanly");
    drop(bridge);
    drop(temp_dir);
    assert!(
        !temp_path.exists(),
        "temp directory should be removed after test"
    );
}

#[test]
fn end_to_end_event_loop_and_extended_apis() {
    let cli_script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/cli.js");
    assert!(
        cli_script.exists(),
        "expected compiled CLI at {} (run `npm run build` first)",
        cli_script.display()
    );

    let temp_dir = TempDirGuard::new("billes-bridge-e2e-extended");
    let temp_path = temp_dir.path().clone();

    // Seed a minimal Apex class so blast-radius analysis has a real local symbol to resolve.
    let classes_dir = temp_path.join("force-app/main/default/classes");
    fs::create_dir_all(&classes_dir).expect("create force-app classes directory");
    fs::write(
        classes_dir.join("AccountService.cls"),
        "public with sharing class AccountService {\n    public static List<Account> getAccounts() {\n        return [SELECT Id, Name FROM Account LIMIT 10];\n    }\n}\n",
    )
    .expect("write minimal AccountService.cls");

    let bridge = Arc::new(
        HarnessBridge::spawn(BridgeConfig::for_node_cli(&cli_script, &temp_path))
            .expect("spawn real Node.js harness bridge"),
    );

    let event_loop =
        BridgeEventLoop::start(Arc::clone(&bridge), None).expect("start BridgeEventLoop");
    let events_rx = event_loop.subscribe();

    // Confirm bridge is ready and event loop fan-out delivers live events.
    let pong_ts = bridge
        .ping(Duration::from_secs(10))
        .expect("ping should succeed via event-loop bridge");
    assert!(!pong_ts.is_empty(), "pong timestamp should be non-empty");

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut saw_pong = false;
    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match events_rx.recv_timeout(remaining.min(Duration::from_millis(200))) {
            Ok(BridgeEvent::BridgeReady {
                protocol_version, ..
            }) => {
                assert!(
                    is_compatible_protocol(&protocol_version),
                    "incompatible protocol version: {protocol_version}"
                );
            }
            Ok(BridgeEvent::Pong { timestamp, .. }) => {
                assert!(!timestamp.is_empty());
                saw_pong = true;
                break;
            }
            Ok(_) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                panic!(
                    "event loop disconnected unexpectedly; stderr:\n{}",
                    bridge.recent_stderr()
                );
            }
        }
    }
    assert!(
        saw_pong,
        "expected subscriber to receive Pong event from BridgeEventLoop; stderr:\n{}",
        bridge.recent_stderr()
    );

    let timeout = Duration::from_secs(5);

    // 1. list_skills
    let _skills = bridge
        .list_skills(timeout)
        .expect("list_skills should succeed");

    // 2. list_agent_policies
    let policies = bridge
        .list_agent_policies(timeout)
        .expect("list_agent_policies should succeed");
    assert!(
        policies.is_object() || policies.is_array(),
        "list_agent_policies should return structured JSON, got: {policies}"
    );

    // 3. list_git_branches
    let branches = bridge
        .list_git_branches(timeout)
        .expect("list_git_branches should succeed");
    assert!(
        !branches.is_git_repo,
        "fresh temp workspace without .git should report is_git_repo = false"
    );

    // 4. list_quarantine
    let quarantine = bridge
        .list_quarantine(timeout)
        .expect("list_quarantine should succeed");
    assert!(
        quarantine.is_empty(),
        "fresh temp workspace should have no quarantined files"
    );

    // 5. analyze_blast_radius
    let report = bridge
        .analyze_blast_radius(
            &BlastRadiusParams {
                hints: vec!["AccountService".into()],
                dev_org: None,
            },
            timeout,
        )
        .expect("analyze_blast_radius should succeed");
    assert!(
        report
            .seed_components
            .iter()
            .any(|c| c.contains("AccountService")),
        "expected AccountService in seed_components, got: {report:?}"
    );
    assert!(
        report
            .impacted_files
            .iter()
            .any(|f| f.ends_with("AccountService.cls")),
        "expected AccountService.cls in impacted_files, got: {report:?}"
    );

    // Clean shutdown and temp directory cleanup.
    bridge.shutdown().expect("shutdown should exit cleanly");
    drop(events_rx);
    drop(event_loop);
    drop(bridge);
    drop(temp_dir);
    assert!(
        !temp_path.exists(),
        "temp directory should be removed after test"
    );
}
