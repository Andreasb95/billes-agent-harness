use std::env;
use std::time::Duration;

use billes_harness_adapter::{BridgeConfig, BridgeEvent, HarnessBridge};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let workspace = env::current_dir()?;
    let cli_js = workspace.join("dist").join("cli.js");

    let config = BridgeConfig::for_node_cli(cli_js, &workspace);
    let bridge = HarnessBridge::spawn(config)?;
    let rx = bridge
        .take_event_receiver()
        .expect("event receiver should be available");

    // Fetch unified command-center monitoring snapshot (active runs, factory, specs, usage)
    let snapshot = bridge.get_monitoring(Duration::from_secs(5))?;
    println!(
        "Monitoring -> worker running: {}, factory jobs: {}, specs: {}",
        snapshot.worker.running, snapshot.factory.counts.total, snapshot.specs.total
    );

    // Fetch harness config via the shared API dispatcher
    let cfg = bridge.get_config(Duration::from_secs(5))?;
    println!("GET /api/config -> {cfg}");

    // Drain initial bridge_ready / pending events
    while let Ok(ev) = rx.try_recv() {
        match ev {
            BridgeEvent::BridgeReady {
                protocol_version,
                workspace_root,
            } => {
                println!("Bridge ready (v{protocol_version}) at {workspace_root}");
            }
            other => println!("Event: {other:?}"),
        }
    }

    bridge.shutdown()?;
    Ok(())
}
