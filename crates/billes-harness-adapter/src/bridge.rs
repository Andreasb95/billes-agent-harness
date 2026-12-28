use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde_json::Value;
use thiserror::Error;

use crate::protocol::{BridgeCommand, BridgeEvent, GateResponse, StartRunParams};

#[derive(Debug, Error)]
pub enum BridgeError {
    #[error("failed to spawn harness bridge process: {0}")]
    Spawn(#[from] std::io::Error),
    #[error("failed to serialize command: {0}")]
    Serialize(#[from] serde_json::Error),
    #[error("bridge stdin is closed")]
    StdinClosed,
    #[error("bridge request timed out waiting for response")]
    Timeout,
    #[error("bridge returned error: {0}")]
    Remote(String),
}

#[derive(Debug, Clone)]
pub struct BridgeConfig {
    /// Executable to run, e.g. `"billes-harness"` or `"node"`.
    pub program: String,
    /// Arguments before `bridge`, e.g. `["dist/cli.js"]` when `program == "node"`.
    pub base_args: Vec<String>,
    /// Target workspace root for the harness.
    pub workspace_root: PathBuf,
    /// Optional provider override (`copilot`, `anthropic`, `openai`, `gemini`).
    pub provider: Option<String>,
    /// Optional model override.
    pub model: Option<String>,
}

impl BridgeConfig {
    pub fn for_node_cli(cli_js_path: impl Into<PathBuf>, workspace_root: impl Into<PathBuf>) -> Self {
        Self {
            program: "node".to_string(),
            base_args: vec![cli_js_path.into().to_string_lossy().into_owned()],
            workspace_root: workspace_root.into(),
            provider: None,
            model: None,
        }
    }

    pub fn for_global_cli(workspace_root: impl Into<PathBuf>) -> Self {
        Self {
            program: "billes-harness".to_string(),
            base_args: Vec::new(),
            workspace_root: workspace_root.into(),
            provider: None,
            model: None,
        }
    }
}

type PendingWaiters = Arc<Mutex<HashMap<String, mpsc::Sender<BridgeEvent>>>>;

/// Thread-safe handle to the `billes-harness bridge` child process.
///
/// Bille's IDE can poll `events()` (e.g. inside `egui`/`iced`/`gpui` frame updates)
/// or move the `Receiver<BridgeEvent>` to a background UI dispatcher thread.
pub struct HarnessBridge {
    child: Mutex<Child>,
    stdin: Mutex<Option<ChildStdin>>,
    events_rx: Mutex<Option<mpsc::Receiver<BridgeEvent>>>,
    pending: PendingWaiters,
    next_id: AtomicU64,
    _reader_thread: JoinHandle<()>,
}

impl HarnessBridge {
    pub fn spawn(config: BridgeConfig) -> Result<Self, BridgeError> {
        let mut cmd = Command::new(&config.program);
        for arg in &config.base_args {
            cmd.arg(arg);
        }
        cmd.arg("bridge")
            .arg("--project")
            .arg(&config.workspace_root);

        if let Some(provider) = &config.provider {
            cmd.arg("--provider").arg(provider);
        }
        if let Some(model) = &config.model {
            cmd.arg("--model").arg(model);
        }

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());

        let mut child = cmd.spawn()?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or(BridgeError::StdinClosed)?;

        let (tx, rx) = mpsc::channel::<BridgeEvent>();
        let pending: PendingWaiters = Arc::new(Mutex::new(HashMap::new()));
        let pending_clone = Arc::clone(&pending);

        let reader_thread = thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(event) = serde_json::from_str::<BridgeEvent>(trimmed) else {
                    continue;
                };

                if let Some(req_id) = extract_request_id(&event) {
                    if let Ok(mut map) = pending_clone.lock() {
                        if let Some(waiter) = map.remove(req_id) {
                            let _ = waiter.send(event.clone());
                        }
                    }
                }

                if tx.send(event).is_err() {
                    break;
                }
            }
        });

        Ok(Self {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            events_rx: Mutex::new(Some(rx)),
            pending,
            next_id: AtomicU64::new(1),
            _reader_thread: reader_thread,
        })
    }

    /// Takes ownership of the event receiver channel (can be called once).
    pub fn take_event_receiver(&self) -> Option<mpsc::Receiver<BridgeEvent>> {
        self.events_rx.lock().ok().and_then(|mut guard| guard.take())
    }

    fn next_request_id(&self) -> String {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        format!("rust-{id}")
    }

    pub fn send_command(&self, command: &BridgeCommand) -> Result<(), BridgeError> {
        let line = serde_json::to_string(command)?;
        let mut guard = self.stdin.lock().map_err(|_| BridgeError::StdinClosed)?;
        let stdin = guard.as_mut().ok_or(BridgeError::StdinClosed)?;
        stdin.write_all(line.as_bytes())?;
        stdin.write_all(b"\n")?;
        stdin.flush()?;
        Ok(())
    }

    pub fn start_run(&self, params: StartRunParams) -> Result<String, BridgeError> {
        let request_id = self.next_request_id();
        self.send_command(&BridgeCommand::StartRun {
            request_id: Some(request_id.clone()),
            params,
        })?;
        Ok(request_id)
    }

    pub fn cancel_run(&self) -> Result<(), BridgeError> {
        let request_id = self.next_request_id();
        self.send_command(&BridgeCommand::CancelRun {
            request_id: Some(request_id),
        })
    }

    pub fn respond_gate(
        &self,
        gate_id: impl Into<String>,
        value: GateResponse,
    ) -> Result<(), BridgeError> {
        let request_id = self.next_request_id();
        self.send_command(&BridgeCommand::RespondGate {
            request_id: Some(request_id),
            gate_id: gate_id.into(),
            value,
        })
    }

    pub fn set_workspace(&self, workspace_root: impl Into<String>) -> Result<(), BridgeError> {
        let request_id = self.next_request_id();
        self.send_command(&BridgeCommand::SetWorkspace {
            request_id: Some(request_id),
            workspace_root: workspace_root.into(),
        })
    }

    /// Sends a synchronous-style `/api/*` request over the NDJSON bridge and waits for `ApiResponse`.
    pub fn api_request(
        &self,
        method: &str,
        endpoint: &str,
        body: Option<Value>,
        timeout: Duration,
    ) -> Result<(u16, Value), BridgeError> {
        let request_id = self.next_request_id();
        let (tx, rx) = mpsc::channel();
        if let Ok(mut map) = self.pending.lock() {
            map.insert(request_id.clone(), tx);
        }

        self.send_command(&BridgeCommand::ApiRequest {
            request_id: request_id.clone(),
            method: method.to_string(),
            endpoint: endpoint.to_string(),
            body,
        })?;

        match rx.recv_timeout(timeout) {
            Ok(BridgeEvent::ApiResponse { status, body, .. }) => Ok((status, body)),
            Ok(BridgeEvent::BridgeError { message, .. }) => Err(BridgeError::Remote(message)),
            Ok(_) => Err(BridgeError::Remote("Unexpected response event".to_string())),
            Err(_) => {
                if let Ok(mut map) = self.pending.lock() {
                    map.remove(&request_id);
                }
                Err(BridgeError::Timeout)
            }
        }
    }

    pub fn shutdown(&self) -> Result<(), BridgeError> {
        let _ = self.send_command(&BridgeCommand::Shutdown {
            request_id: Some(self.next_request_id()),
        });
        if let Ok(mut stdin_guard) = self.stdin.lock() {
            *stdin_guard = None;
        }
        if let Ok(mut child) = self.child.lock() {
            let _ = child.wait();
        }
        Ok(())
    }
}

impl Drop for HarnessBridge {
    fn drop(&mut self) {
        let _ = self.shutdown();
    }
}

fn extract_request_id(event: &BridgeEvent) -> Option<&str> {
    match event {
        BridgeEvent::Pong { request_id, .. }
        | BridgeEvent::Ack { request_id, .. }
        | BridgeEvent::BridgeError { request_id, .. } => request_id.as_deref(),
        BridgeEvent::ApiResponse { request_id, .. } => Some(request_id.as_str()),
        _ => None,
    }
}
