use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use billes_harness_adapter::{is_compatible_protocol, BridgeConfig, BridgeEvent, HarnessBridge};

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
