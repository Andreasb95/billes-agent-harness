use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use thiserror::Error;

use crate::host_api::{dispatch_host_api_call, HostApiHandler};
use crate::protocol::{
    ApexLogContentResult, ApexLogListResult, BlastRadiusParams, BlastRadiusReport, BridgeCommand,
    BridgeEvent, ChatCommandsResponse, ChatMessage, ChatRequestParams, ChatResponse,
    DescribeSObjectParams, DescribeSObjectResult, DockerCheckResult, EvalReplayParams,
    EvalRunParams, EvalRunResult, EvalScenarioSummary, FactoryEnqueueParams,
    FactoryInboxSaveParams, FactoryJob, FactoryJobAction, FactoryWorkerStatus, FlowDescriptor,
    GateResponse, GitBranchList, GitWorktreeInfo, ImprovementProposal, ManifestGenerateParams,
    ManifestGenerateResult, McpServerConfig, McpServerTestParams, McpTestResult,
    ModelsListResponse, MonitoringSnapshot, OnePasswordStatus, OrgLimitsResponse,
    OrgMetadataListResult, QuarantineRecord, ReleaseQuarantineParams, ReleaseQuarantineResult,
    RollbackExecuteParams, RollbackExecuteResult, RollbackSnapshotManifest, RoutingDecision,
    RoutingSimulateParams, SObjectListResult, SandboxConflictParams, SandboxConflictResult,
    ScratchOrgPoolStatus, SelfHealingParams, SelfHealingResult, SfOrgInfo, SkillContentResponse,
    SkillSummary, SoqlQueryParams, SoqlQueryResult, SpecSummary, StartRunParams, StepCheckpoint,
    UpdateApplyResult, UpdateCheckResult, WorkspaceContext,
};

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
    #[error("bridge process disconnected before responding")]
    Disconnected,
    #[error("bridge returned error: {0}")]
    Remote(String),
}

const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
const SHUTDOWN_POLL_INTERVAL: Duration = Duration::from_millis(20);
const STDERR_RING_BUFFER_MAX_BYTES: usize = 8 * 1024;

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
    pub fn for_node_cli(
        cli_js_path: impl Into<PathBuf>,
        workspace_root: impl Into<PathBuf>,
    ) -> Self {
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
    disconnected: Arc<AtomicBool>,
    stderr_buf: Arc<Mutex<String>>,
    next_id: AtomicU64,
    _reader_thread: JoinHandle<()>,
    _stderr_thread: Option<JoinHandle<()>>,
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
            .stderr(Stdio::piped());

        let mut child = cmd.spawn()?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or(BridgeError::StdinClosed)?;
        let stderr = child.stderr.take();

        let (tx, rx) = mpsc::channel::<BridgeEvent>();
        let pending: PendingWaiters = Arc::new(Mutex::new(HashMap::new()));
        let pending_clone = Arc::clone(&pending);
        let disconnected = Arc::new(AtomicBool::new(false));
        let disconnected_clone = Arc::clone(&disconnected);
        let stderr_buf = Arc::new(Mutex::new(String::new()));

        let reader_thread = thread::spawn(move || {
            let reader = BufReader::new(stdout);
            run_reader_loop(reader, &pending_clone, &disconnected_clone, &tx);
        });

        let stderr_thread = stderr.map(|mut stderr_pipe| {
            let stderr_buf_clone = Arc::clone(&stderr_buf);
            thread::spawn(move || {
                let mut chunk = [0u8; 1024];
                loop {
                    match stderr_pipe.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let text = String::from_utf8_lossy(&chunk[..n]);
                            if let Ok(mut buf) = stderr_buf_clone.lock() {
                                append_ring_buffer(&mut buf, &text, STDERR_RING_BUFFER_MAX_BYTES);
                            }
                        }
                    }
                }
            })
        });

        Ok(Self {
            child: Mutex::new(child),
            stdin: Mutex::new(stdin),
            events_rx: Mutex::new(Some(rx)),
            pending,
            disconnected,
            stderr_buf,
            next_id: AtomicU64::new(1),
            _reader_thread: reader_thread,
            _stderr_thread: stderr_thread,
        })
    }

    /// Returns up to the most recent 8 KB captured from the bridge child's `stderr`.
    #[must_use]
    pub fn recent_stderr(&self) -> String {
        self.stderr_buf
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    /// Returns `true` while the bridge child's stdout reader has not yet reached EOF.
    #[must_use]
    pub fn is_alive(&self) -> bool {
        !self.disconnected.load(Ordering::Acquire)
    }

    /// Pings the bridge and returns `Ok(true)` on pong, or `Ok(false)` when
    /// disconnected or timed out.
    pub fn health_check(&self, timeout: Duration) -> Result<bool, BridgeError> {
        if !self.is_alive() {
            return Ok(false);
        }
        match self.ping(timeout) {
            Ok(_) => Ok(true),
            Err(BridgeError::Timeout | BridgeError::Disconnected | BridgeError::StdinClosed) => {
                Ok(false)
            }
            Err(err) => Err(err),
        }
    }

    /// Takes ownership of the event receiver channel (can be called once).
    pub fn take_event_receiver(&self) -> Option<mpsc::Receiver<BridgeEvent>> {
        self.events_rx
            .lock()
            .ok()
            .and_then(|mut guard| guard.take())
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

    /// Answer a `BridgeEvent::HostRequest` from the harness.
    pub fn respond_host(
        &self,
        request_id: impl Into<String>,
        result: Result<Value, String>,
    ) -> Result<(), BridgeError> {
        let (ok, result, error) = match result {
            Ok(v) => (true, Some(v), None),
            Err(e) => (false, None, Some(e)),
        };
        self.send_command(&BridgeCommand::HostResponse {
            request_id: request_id.into(),
            ok,
            result,
            error,
        })
    }

    /// Dispatches an incoming `BridgeEvent::HostRequest` to a [`HostApiHandler`]
    /// implementation and automatically sends the corresponding `host_response`.
    pub fn dispatch_host_request(
        &self,
        handler: &dyn HostApiHandler,
        request_id: &str,
        method: &str,
        params: Value,
    ) -> Result<(), BridgeError> {
        let outcome = dispatch_host_api_call(handler, method, params);
        self.respond_host(request_id, outcome)
    }

    pub fn set_workspace(&self, workspace_root: impl Into<String>) -> Result<(), BridgeError> {
        let request_id = self.next_request_id();
        self.send_command(&BridgeCommand::SetWorkspace {
            request_id: Some(request_id),
            workspace_root: workspace_root.into(),
        })
    }

    fn register_pending(
        &self,
        request_id: &str,
    ) -> Result<mpsc::Receiver<BridgeEvent>, BridgeError> {
        let mut map = self.pending.lock().map_err(|_| BridgeError::Disconnected)?;
        if self.disconnected.load(Ordering::Acquire) {
            return Err(BridgeError::Disconnected);
        }
        let (tx, rx) = mpsc::channel();
        map.insert(request_id.to_string(), tx);
        Ok(rx)
    }

    fn wait_for_pending(
        &self,
        request_id: &str,
        rx: mpsc::Receiver<BridgeEvent>,
        timeout: Duration,
    ) -> Result<BridgeEvent, BridgeError> {
        wait_for_pending_response(&self.pending, request_id, rx, timeout)
    }

    /// Sends a synchronous-style `ping` command and waits for `Pong { timestamp }`.
    pub fn ping(&self, timeout: Duration) -> Result<String, BridgeError> {
        let request_id = self.next_request_id();
        let rx = self.register_pending(&request_id)?;

        if let Err(err) = self.send_command(&BridgeCommand::Ping {
            request_id: Some(request_id.clone()),
        }) {
            if let Ok(mut map) = self.pending.lock() {
                map.remove(&request_id);
            }
            return Err(err);
        }

        match self.wait_for_pending(&request_id, rx, timeout)? {
            BridgeEvent::Pong { timestamp, .. } => Ok(timestamp),
            BridgeEvent::BridgeError { message, .. } => Err(BridgeError::Remote(message)),
            _ => Err(BridgeError::Remote("Unexpected pong event".to_string())),
        }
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
        let rx = self.register_pending(&request_id)?;

        if let Err(err) = self.send_command(&BridgeCommand::ApiRequest {
            request_id: request_id.clone(),
            method: method.to_string(),
            endpoint: endpoint.to_string(),
            body,
        }) {
            if let Ok(mut map) = self.pending.lock() {
                map.remove(&request_id);
            }
            return Err(err);
        }

        match self.wait_for_pending(&request_id, rx, timeout)? {
            BridgeEvent::ApiResponse { status, body, .. } => Ok((status, body)),
            BridgeEvent::BridgeError { message, .. } => Err(BridgeError::Remote(message)),
            _ => Err(BridgeError::Remote("Unexpected response event".to_string())),
        }
    }

    fn api_json<T: DeserializeOwned>(
        &self,
        method: &str,
        endpoint: &str,
        body: Option<Value>,
        timeout: Duration,
    ) -> Result<T, BridgeError> {
        let (status, payload) = self.api_request(method, endpoint, body, timeout)?;
        if status >= 400 {
            let err_msg = payload
                .get("error")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| payload.to_string());
            return Err(BridgeError::Remote(format!("HTTP {status}: {err_msg}")));
        }
        serde_json::from_value(payload).map_err(BridgeError::from)
    }

    /// Fetches unified command-center telemetry: active run, factory worker/jobs, specs, and usage.
    pub fn get_monitoring(&self, timeout: Duration) -> Result<MonitoringSnapshot, BridgeError> {
        self.api_json("GET", "/api/monitoring", None, timeout)
    }

    /// Fetches harness quality config and active model override.
    pub fn get_config(&self, timeout: Duration) -> Result<Value, BridgeError> {
        self.api_json("GET", "/api/config", None, timeout)
    }

    /// Lists recorded spec sessions in the active workspace.
    pub fn list_specs(&self, timeout: Duration) -> Result<Vec<SpecSummary>, BridgeError> {
        #[derive(serde::Deserialize)]
        struct SpecsEnvelope {
            #[serde(default)]
            specs: Vec<SpecSummary>,
        }
        let env: SpecsEnvelope = self.api_json("GET", "/api/specs", None, timeout)?;
        Ok(env.specs)
    }

    /// Loads full details for a single spec session by ID.
    pub fn get_spec(&self, spec_id: &str, timeout: Duration) -> Result<Option<Value>, BridgeError> {
        let endpoint = format!("/api/spec?id={}", encode_query_component(spec_id));
        let payload: Value = self.api_json("GET", &endpoint, None, timeout)?;
        Ok(payload.get("spec").cloned().filter(|v| !v.is_null()))
    }

    /// Deletes a persisted spec session by ID.
    pub fn delete_spec(&self, spec_id: &str, timeout: Duration) -> Result<bool, BridgeError> {
        let endpoint = format!("/api/spec?id={}", encode_query_component(spec_id));
        let payload: Value = self.api_json("DELETE", &endpoint, None, timeout)?;
        Ok(payload
            .get("deleted")
            .and_then(|v| v.as_bool())
            .unwrap_or(false))
    }

    /// Lists all factory queue jobs along with current worker pool status.
    pub fn list_factory_jobs(
        &self,
        timeout: Duration,
    ) -> Result<(Vec<FactoryJob>, FactoryWorkerStatus), BridgeError> {
        #[derive(serde::Deserialize)]
        struct JobsEnvelope {
            #[serde(default)]
            jobs: Vec<FactoryJob>,
            worker: FactoryWorkerStatus,
        }
        let env: JobsEnvelope = self.api_json("GET", "/api/factory/jobs", None, timeout)?;
        Ok((env.jobs, env.worker))
    }

    /// Enqueues a new headless factory job into `.harness/jobs`.
    pub fn enqueue_factory_job(
        &self,
        params: FactoryEnqueueParams,
        timeout: Duration,
    ) -> Result<FactoryJob, BridgeError> {
        #[derive(serde::Deserialize)]
        struct EnqueueEnvelope {
            job: FactoryJob,
        }
        let body = serde_json::to_value(params)?;
        let env: EnqueueEnvelope =
            self.api_json("POST", "/api/factory/jobs", Some(body), timeout)?;
        Ok(env.job)
    }

    /// Ingests spec files from the factory inbox directory into the job queue.
    pub fn ingest_factory_inbox(
        &self,
        dev_org: Option<&str>,
        auto_start: Option<bool>,
        max_workers: Option<u32>,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        let body = json!({
            "devOrg": dev_org,
            "autoStart": auto_start,
            "maxWorkers": max_workers,
        });
        self.api_json("POST", "/api/factory/jobs/ingest", Some(body), timeout)
    }

    /// Saves a spec or markdown document into the factory inbox directory.
    pub fn save_factory_inbox(
        &self,
        params: &FactoryInboxSaveParams,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/factory/inbox/save", Some(body), timeout)
    }

    /// Performs a lifecycle action (`retry`, `cancel`, `delete`) on a factory job.
    pub fn factory_job_action(
        &self,
        job_id: &str,
        action: FactoryJobAction,
        timeout: Duration,
    ) -> Result<Vec<FactoryJob>, BridgeError> {
        #[derive(serde::Deserialize)]
        struct ActionEnvelope {
            #[serde(default)]
            jobs: Vec<FactoryJob>,
        }
        let body = json!({
            "jobId": job_id,
            "action": action.as_str(),
        });
        let env: ActionEnvelope =
            self.api_json("POST", "/api/factory/jobs/action", Some(body), timeout)?;
        Ok(env.jobs)
    }

    /// Reads the log tail/content for a factory job.
    pub fn get_factory_job_log(
        &self,
        job_id: &str,
        timeout: Duration,
    ) -> Result<String, BridgeError> {
        let endpoint = format!(
            "/api/factory/jobs/log?id={}",
            encode_query_component(job_id)
        );
        let payload: Value = self.api_json("GET", &endpoint, None, timeout)?;
        Ok(payload
            .get("log")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string())
    }

    /// Fetches full detail for a factory job (`{ job, spec, log }`).
    pub fn get_factory_job_detail(
        &self,
        job_id: &str,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        let endpoint = format!(
            "/api/factory/jobs/detail?id={}",
            encode_query_component(job_id)
        );
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Starts (or ensures running) the autonomous FactoryWorkerPool for the active workspace.
    pub fn start_factory_worker(
        &self,
        concurrency: Option<usize>,
        dev_org: Option<&str>,
        auto_scale: Option<bool>,
        timeout: Duration,
    ) -> Result<FactoryWorkerStatus, BridgeError> {
        #[derive(serde::Deserialize)]
        struct WorkerEnvelope {
            worker: FactoryWorkerStatus,
        }
        let body = json!({
            "action": "start",
            "concurrency": concurrency,
            "devOrg": dev_org,
            "autoScale": auto_scale,
        });
        let env: WorkerEnvelope =
            self.api_json("POST", "/api/factory/worker", Some(body), timeout)?;
        Ok(env.worker)
    }

    /// Stops the active FactoryWorkerPool gracefully.
    pub fn stop_factory_worker(
        &self,
        timeout: Duration,
    ) -> Result<FactoryWorkerStatus, BridgeError> {
        #[derive(serde::Deserialize)]
        struct WorkerEnvelope {
            worker: FactoryWorkerStatus,
        }
        let env: WorkerEnvelope = self.api_json(
            "POST",
            "/api/factory/worker",
            Some(json!({ "action": "stop" })),
            timeout,
        )?;
        Ok(env.worker)
    }

    /// Fetches current Salesforce Scratch Org Pool status (`GET /api/factory/scratch-pool`).
    pub fn get_scratch_org_pool_status(
        &self,
        timeout: Duration,
    ) -> Result<ScratchOrgPoolStatus, BridgeError> {
        self.api_json("GET", "/api/factory/scratch-pool", None, timeout)
    }

    /// Prunes expired scratch orgs from the pool (`POST /api/factory/scratch-pool/prune`).
    pub fn prune_scratch_org_pool(&self, timeout: Duration) -> Result<Value, BridgeError> {
        self.api_json("POST", "/api/factory/scratch-pool/prune", None, timeout)
    }

    /// Lists all available benchmark eval scenarios.
    pub fn list_eval_scenarios(
        &self,
        timeout: Duration,
    ) -> Result<Vec<EvalScenarioSummary>, BridgeError> {
        let payload: Value = self.api_json("GET", "/api/eval/scenarios", None, timeout)?;
        deserialize_list_or_wrapped(payload, "scenarios")
    }

    /// Fetches the latest persisted eval report from `.harness/evals`, if any.
    pub fn get_latest_eval(&self, timeout: Duration) -> Result<Option<EvalRunResult>, BridgeError> {
        let payload: Value = self.api_json("GET", "/api/eval/latest", None, timeout)?;
        match payload.get("report") {
            Some(v) if !v.is_null() => serde_json::from_value(v.clone())
                .map(Some)
                .map_err(BridgeError::from),
            _ => Ok(None),
        }
    }

    /// Runs the benchmark eval suite and returns `{ report, jsonPath, markdownPath }`.
    pub fn run_eval(
        &self,
        params: EvalRunParams,
        timeout: Duration,
    ) -> Result<EvalRunResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/eval/run", Some(body), timeout)
    }

    /// Re-runs a recorded run against evals with the current model/skills ("What-If Eval Replay").
    pub fn replay_eval(
        &self,
        params: EvalReplayParams,
        timeout: Duration,
    ) -> Result<EvalRunResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/eval/replay", Some(body), timeout)
    }

    /// Runs the evidence-gated self-healing pass (`Detect -> Propose -> Validate -> Stage`).
    pub fn run_self_healing(
        &self,
        params: SelfHealingParams,
        timeout: Duration,
    ) -> Result<SelfHealingResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/heal", Some(body), timeout)
    }

    /// Lists agent skill improvement proposals stored in `.harness/improvements`.
    pub fn list_improvements(
        &self,
        timeout: Duration,
    ) -> Result<Vec<ImprovementProposal>, BridgeError> {
        let payload: Value = self.api_json("GET", "/api/improvements", None, timeout)?;
        deserialize_list_or_wrapped(payload, "proposals")
    }

    /// Approves, applies, or rejects a skill improvement proposal by ID.
    pub fn update_improvement(
        &self,
        id: &str,
        status: &str,
        rejection_note: Option<&str>,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        let body = json!({
            "id": id,
            "status": status,
            "rejectionNote": rejection_note,
        });
        self.api_json("PATCH", "/api/improvements", Some(body), timeout)
    }

    /// Triggers post-run improvement evaluation for a completed run ID.
    pub fn evaluate_run_improvements(
        &self,
        run_id: &str,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        self.api_json(
            "POST",
            "/api/improvements/evaluate",
            Some(json!({ "runId": run_id })),
            timeout,
        )
    }

    /// Runs the eval-gate verification for a skill improvement proposal.
    pub fn run_improvement_eval_gate(
        &self,
        id: &str,
        scenario_id: Option<&str>,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        self.api_json(
            "POST",
            "/api/improvements/eval-gate",
            Some(json!({ "id": id, "scenarioId": scenario_id })),
            timeout,
        )
    }

    // -------------------------------------------------------------------------
    // General AI Chat
    // -------------------------------------------------------------------------

    /// Sends a general AI chat turn (`agent` or `ask` mode) with optional `#context` tags & files.
    pub fn chat(
        &self,
        params: &ChatRequestParams,
        timeout: Duration,
    ) -> Result<ChatResponse, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/chat", Some(body), timeout)
    }

    /// Summarizes and compacts a chat transcript to reclaim context window space.
    pub fn compact_chat(
        &self,
        messages: &[ChatMessage],
        model_override: Option<&str>,
        timeout: Duration,
    ) -> Result<String, BridgeError> {
        #[derive(serde::Deserialize)]
        struct CompactEnvelope {
            #[serde(default)]
            summary: String,
        }
        let body = json!({
            "messages": messages,
            "modelOverride": model_override,
        });
        let env: CompactEnvelope =
            self.api_json("POST", "/api/chat/compact", Some(body), timeout)?;
        Ok(env.summary)
    }

    /// Lists available chat slash commands (core, provider-specific, and discovered skills).
    pub fn list_chat_commands(
        &self,
        provider: Option<&str>,
        timeout: Duration,
    ) -> Result<ChatCommandsResponse, BridgeError> {
        let endpoint = match provider {
            Some(p) if !p.is_empty() => {
                format!("/api/chat/commands?provider={}", encode_query_component(p))
            }
            _ => "/api/chat/commands".to_string(),
        };
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Searches workspace files for `#file` chat mentions.
    pub fn search_chat_files(
        &self,
        query: Option<&str>,
        timeout: Duration,
    ) -> Result<Vec<String>, BridgeError> {
        #[derive(serde::Deserialize)]
        struct FilesEnvelope {
            #[serde(default)]
            files: Vec<String>,
        }
        let endpoint = match query {
            Some(q) if !q.is_empty() => format!("/api/chat/files?q={}", encode_query_component(q)),
            _ => "/api/chat/files".to_string(),
        };
        let env: FilesEnvelope = self.api_json("GET", &endpoint, None, timeout)?;
        Ok(env.files)
    }

    // -------------------------------------------------------------------------
    // Workspace Context, Orgs, Skills, Agents, Flows & Git
    // -------------------------------------------------------------------------

    /// Fetches the full workspace context payload (orgs, branches, specs, config, skills, policies).
    pub fn get_context(&self, timeout: Duration) -> Result<WorkspaceContext, BridgeError> {
        self.api_json("GET", "/api/context", None, timeout)
    }

    /// Lists authenticated Salesforce orgs (optionally forcing a live refresh).
    pub fn list_orgs(
        &self,
        refresh: bool,
        timeout: Duration,
    ) -> Result<Vec<SfOrgInfo>, BridgeError> {
        let endpoint = if refresh {
            "/api/orgs?refresh=true"
        } else {
            "/api/orgs"
        };
        let payload: Value = self.api_json("GET", endpoint, None, timeout)?;
        deserialize_list_or_wrapped(payload, "orgs")
    }

    /// Fetches Salesforce governor/API limits for a target org alias or username.
    pub fn get_org_limits(
        &self,
        target_org: &str,
        timeout: Duration,
    ) -> Result<OrgLimitsResponse, BridgeError> {
        let endpoint = format!(
            "/api/orgs/limits?targetOrg={}",
            encode_query_component(target_org)
        );
        self.api_json("GET", &endpoint, None, timeout)
    }

    // -------------------------------------------------------------------------
    // Headless Salesforce DX APIs
    // -------------------------------------------------------------------------

    /// Runs a SOQL (or Tooling API SOQL) query against a target Salesforce org.
    pub fn query_soql(
        &self,
        params: SoqlQueryParams,
        timeout: Duration,
    ) -> Result<SoqlQueryResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/sf/soql", Some(body), timeout)
    }

    /// Describes a Salesforce SObject's schema, fields, and relationships.
    pub fn describe_sobject(
        &self,
        params: DescribeSObjectParams,
        timeout: Duration,
    ) -> Result<DescribeSObjectResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/sf/describe", Some(body), timeout)
    }

    /// Lists recent Apex debug logs in the target Salesforce org.
    pub fn list_apex_logs(
        &self,
        target_org: &str,
        timeout: Duration,
    ) -> Result<ApexLogListResult, BridgeError> {
        let endpoint = format!(
            "/api/sf/logs?targetOrg={}",
            encode_query_component(target_org)
        );
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Fetches Apex debug log content by specific `log_id` or recent count (`number`).
    pub fn get_apex_log(
        &self,
        target_org: &str,
        log_id: Option<&str>,
        number: Option<u32>,
        timeout: Duration,
    ) -> Result<ApexLogContentResult, BridgeError> {
        let mut query_parts = vec![format!("targetOrg={}", encode_query_component(target_org))];
        if let Some(id) = log_id {
            if !id.is_empty() {
                query_parts.push(format!("logId={}", encode_query_component(id)));
            }
        }
        if let Some(n) = number {
            query_parts.push(format!("number={n}"));
        }
        let endpoint = format!("/api/sf/logs?{}", query_parts.join("&"));
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Lists org metadata components of a given `metadata_type`, optionally filtered by name.
    pub fn list_metadata(
        &self,
        target_org: &str,
        metadata_type: &str,
        name_filter: Option<&str>,
        timeout: Duration,
    ) -> Result<OrgMetadataListResult, BridgeError> {
        let mut query_parts = vec![
            format!("targetOrg={}", encode_query_component(target_org)),
            format!("type={}", encode_query_component(metadata_type)),
        ];
        if let Some(filter) = name_filter {
            if !filter.is_empty() {
                query_parts.push(format!("filter={}", encode_query_component(filter)));
            }
        }
        let endpoint = format!("/api/sf/metadata?{}", query_parts.join("&"));
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Lists SObjects in a target Salesforce org, optionally filtered by `scope` and `name_filter`.
    pub fn list_sobjects(
        &self,
        target_org: &str,
        scope: Option<&str>,
        name_filter: Option<&str>,
        timeout: Duration,
    ) -> Result<SObjectListResult, BridgeError> {
        let mut query_parts = vec![format!("targetOrg={}", encode_query_component(target_org))];
        if let Some(s) = scope {
            if !s.is_empty() {
                query_parts.push(format!("scope={}", encode_query_component(s)));
            }
        }
        if let Some(filter) = name_filter {
            if !filter.is_empty() {
                query_parts.push(format!("filter={}", encode_query_component(filter)));
            }
        }
        let endpoint = format!("/api/sf/sobjects?{}", query_parts.join("&"));
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Generates delta `package.xml` and optional `destructiveChangesPost.xml` manifests.
    pub fn generate_sf_manifest(
        &self,
        params: ManifestGenerateParams,
        timeout: Duration,
    ) -> Result<ManifestGenerateResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/sf/manifest", Some(body), timeout)
    }

    /// Lists discovered workspace and bundled skills.
    pub fn list_skills(&self, timeout: Duration) -> Result<Vec<SkillSummary>, BridgeError> {
        let payload: Value = self.api_json("GET", "/api/skills", None, timeout)?;
        deserialize_list_or_wrapped(payload, "skills")
    }

    /// Reads a skill's `SKILL.md` (or a named resource file within that skill).
    pub fn get_skill_content(
        &self,
        name: &str,
        file: Option<&str>,
        timeout: Duration,
    ) -> Result<SkillContentResponse, BridgeError> {
        let endpoint = match file {
            Some(f) if !f.is_empty() => format!(
                "/api/skills/content?name={}&file={}",
                encode_query_component(name),
                encode_query_component(f)
            ),
            _ => format!("/api/skills/content?name={}", encode_query_component(name)),
        };
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Lists agent role policies (required skills, allowed tools, SF operations, tiers).
    pub fn list_agent_policies(&self, timeout: Duration) -> Result<Value, BridgeError> {
        self.api_json("GET", "/api/agents", None, timeout)
    }

    /// Lists agent role policies resolved for a specific workflow ID (`GET /api/agents?flowId=...`).
    pub fn list_agent_policies_for_flow(
        &self,
        flow_id: &str,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        let endpoint = format!("/api/agents?flowId={}", encode_query_component(flow_id));
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Lists built-in and workspace workflow definitions.
    pub fn list_flows(
        &self,
        include_hidden: bool,
        timeout: Duration,
    ) -> Result<Vec<FlowDescriptor>, BridgeError> {
        let endpoint = if include_hidden {
            "/api/flows?includeHidden=true"
        } else {
            "/api/flows"
        };
        let payload: Value = self.api_json("GET", endpoint, None, timeout)?;
        deserialize_list_or_wrapped(payload, "flows")
    }

    /// Lists Git branches in the active workspace.
    pub fn list_git_branches(&self, timeout: Duration) -> Result<GitBranchList, BridgeError> {
        self.api_json("GET", "/api/git/branches", None, timeout)
    }

    /// Lists active Git worktrees for the workspace repository.
    pub fn list_git_worktrees(
        &self,
        timeout: Duration,
    ) -> Result<Vec<GitWorktreeInfo>, BridgeError> {
        let payload: Value = self.api_json("GET", "/api/git/worktrees", None, timeout)?;
        deserialize_list_or_wrapped(payload, "worktrees")
    }

    /// Removes a Git worktree at `path`.
    pub fn remove_git_worktree(&self, path: &str, timeout: Duration) -> Result<Value, BridgeError> {
        let endpoint = format!("/api/git/worktrees?path={}", encode_query_component(path));
        self.api_json("DELETE", &endpoint, Some(json!({ "path": path })), timeout)
    }

    // -------------------------------------------------------------------------
    // Salesforce Enterprise Safety & Analysis
    // -------------------------------------------------------------------------

    /// Computes a static + Tooling API blast-radius impact report for modified files.
    pub fn analyze_blast_radius(
        &self,
        params: &BlastRadiusParams,
        timeout: Duration,
    ) -> Result<BlastRadiusReport, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/blast-radius", Some(body), timeout)
    }

    /// Lists persisted step checkpoints for a spec session.
    pub fn list_checkpoints(
        &self,
        spec_id: &str,
        timeout: Duration,
    ) -> Result<Vec<StepCheckpoint>, BridgeError> {
        #[derive(serde::Deserialize)]
        struct CheckpointsEnvelope {
            #[serde(default)]
            checkpoints: Vec<StepCheckpoint>,
        }
        let endpoint = format!(
            "/api/checkpoints?specId={}",
            encode_query_component(spec_id)
        );
        let env: CheckpointsEnvelope = self.api_json("GET", &endpoint, None, timeout)?;
        Ok(env.checkpoints)
    }

    /// Lists saved pre-deploy rollback snapshot manifests.
    pub fn list_rollback_snapshots(
        &self,
        timeout: Duration,
    ) -> Result<Vec<RollbackSnapshotManifest>, BridgeError> {
        #[derive(serde::Deserialize)]
        struct RollbackEnvelope {
            #[serde(default)]
            snapshots: Vec<RollbackSnapshotManifest>,
        }
        let env: RollbackEnvelope = self.api_json("GET", "/api/rollback", None, timeout)?;
        Ok(env.snapshots)
    }

    /// Executes (or dry-runs) a reverse-deploy rollback from a saved snapshot.
    pub fn execute_rollback(
        &self,
        params: &RollbackExecuteParams,
        timeout: Duration,
    ) -> Result<RollbackExecuteResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/rollback", Some(body), timeout)
    }

    /// Checks a shared sandbox org for conflicting remote edits since initial sync.
    pub fn check_sandbox_conflicts(
        &self,
        params: &SandboxConflictParams,
        timeout: Duration,
    ) -> Result<SandboxConflictResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/sandbox/conflicts", Some(body), timeout)
    }

    // -------------------------------------------------------------------------
    // Quarantine Overrides
    // -------------------------------------------------------------------------

    /// Lists quarantined file writes awaiting review (`discard`, `patch`, or `force`).
    pub fn list_quarantine(&self, timeout: Duration) -> Result<Vec<QuarantineRecord>, BridgeError> {
        #[derive(serde::Deserialize)]
        struct QuarantineEnvelope {
            #[serde(default, alias = "quarantine", alias = "items")]
            records: Vec<QuarantineRecord>,
        }
        let env: QuarantineEnvelope = self.api_json("GET", "/api/quarantine", None, timeout)?;
        Ok(env.records)
    }

    /// Releases a quarantined file write via `discard`, `patch`, or `force`.
    pub fn release_quarantine(
        &self,
        params: &ReleaseQuarantineParams,
        timeout: Duration,
    ) -> Result<ReleaseQuarantineResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/quarantine/release", Some(body), timeout)
    }

    // -------------------------------------------------------------------------
    // Settings, Sandbox, 1Password & Models
    // -------------------------------------------------------------------------

    /// Persists harness configuration and optional active model override.
    pub fn save_config(
        &self,
        config: &Value,
        model_override: Option<&str>,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        let body = json!({
            "config": config,
            "modelOverride": model_override,
        });
        self.api_json("POST", "/api/config", Some(body), timeout)
    }

    /// Lists available models for the configured or requested provider.
    pub fn list_models(
        &self,
        provider: Option<&str>,
        live: bool,
        timeout: Duration,
    ) -> Result<ModelsListResponse, BridgeError> {
        let mut query_parts = Vec::new();
        if let Some(p) = provider {
            if !p.is_empty() {
                query_parts.push(format!("provider={}", encode_query_component(p)));
            }
        }
        if live {
            query_parts.push("live=true".to_string());
        }
        let endpoint = if query_parts.is_empty() {
            "/api/models".to_string()
        } else {
            format!("/api/models?{}", query_parts.join("&"))
        };
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Checks whether Docker is installed and reachable for sandboxed execution.
    pub fn check_docker(&self, timeout: Duration) -> Result<DockerCheckResult, BridgeError> {
        self.api_json("GET", "/api/sandbox/docker-check", None, timeout)
    }

    /// Updates the sandbox network allowlist (`allowedHosts`).
    pub fn save_allowed_hosts(
        &self,
        allowed_hosts: &[String],
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        self.api_json(
            "POST",
            "/api/sandbox/allowed-hosts",
            Some(json!({ "allowedHosts": allowed_hosts })),
            timeout,
        )
    }

    /// Updates the sandbox read-write path allowlist (`readwritePaths`).
    pub fn save_write_paths(
        &self,
        readwrite_paths: &[String],
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        self.api_json(
            "POST",
            "/api/sandbox/write-paths",
            Some(json!({ "readwritePaths": readwrite_paths })),
            timeout,
        )
    }

    /// Checks 1Password CLI availability and sign-in status.
    pub fn get_onepassword_status(
        &self,
        timeout: Duration,
    ) -> Result<OnePasswordStatus, BridgeError> {
        self.api_json("GET", "/api/onepassword/status", None, timeout)
    }

    /// Tests resolving a `op://...` 1Password secret reference.
    pub fn test_onepassword_ref(
        &self,
        reference: &str,
        account: Option<&str>,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        self.api_json(
            "POST",
            "/api/onepassword/test",
            Some(json!({ "ref": reference, "account": account })),
            timeout,
        )
    }

    // -------------------------------------------------------------------------
    // Model Routing
    // -------------------------------------------------------------------------

    /// Fetches the active model routing configuration and available model metadata.
    pub fn get_routing_config(&self, live: bool, timeout: Duration) -> Result<Value, BridgeError> {
        let endpoint = format!("/api/routing/config?live={live}");
        self.api_json("GET", &endpoint, None, timeout)
    }

    /// Validates and saves a model routing configuration.
    pub fn save_routing_config(
        &self,
        config: &Value,
        timeout: Duration,
    ) -> Result<Value, BridgeError> {
        self.api_json(
            "PUT",
            "/api/routing/config",
            Some(json!({ "config": config })),
            timeout,
        )
    }

    /// Simulates a deterministic model routing decision for a given role/context.
    pub fn simulate_routing(
        &self,
        params: &RoutingSimulateParams,
        timeout: Duration,
    ) -> Result<RoutingDecision, BridgeError> {
        #[derive(serde::Deserialize)]
        struct DecisionEnvelope {
            decision: RoutingDecision,
        }
        let body = serde_json::to_value(params)?;
        let env: DecisionEnvelope =
            self.api_json("POST", "/api/routing/simulate", Some(body), timeout)?;
        Ok(env.decision)
    }

    // -------------------------------------------------------------------------
    // MCP Servers
    // -------------------------------------------------------------------------

    /// Lists configured outbound MCP servers from `.mcp.json` and `.vscode/mcp.json`.
    pub fn list_mcp_servers(&self, timeout: Duration) -> Result<Vec<McpServerConfig>, BridgeError> {
        #[derive(serde::Deserialize)]
        struct McpEnvelope {
            #[serde(default)]
            servers: Vec<McpServerConfig>,
        }
        let env: McpEnvelope = self.api_json("GET", "/api/mcp", None, timeout)?;
        Ok(env.servers)
    }

    /// Adds or updates an outbound MCP server configuration.
    pub fn upsert_mcp_server(
        &self,
        server: &McpServerConfig,
        timeout: Duration,
    ) -> Result<Vec<McpServerConfig>, BridgeError> {
        #[derive(serde::Deserialize)]
        struct McpEnvelope {
            #[serde(default)]
            servers: Vec<McpServerConfig>,
        }
        let body = serde_json::to_value(server)?;
        let env: McpEnvelope = self.api_json("PUT", "/api/mcp", Some(body), timeout)?;
        Ok(env.servers)
    }

    /// Deletes a configured MCP server by name.
    pub fn delete_mcp_server(&self, name: &str, timeout: Duration) -> Result<Value, BridgeError> {
        let endpoint = format!("/api/mcp?name={}", encode_query_component(name));
        self.api_json("DELETE", &endpoint, None, timeout)
    }

    /// Tests connecting to an MCP server (by saved name or inline config) and lists its tools.
    pub fn test_mcp_server(
        &self,
        params: &McpServerTestParams,
        timeout: Duration,
    ) -> Result<McpTestResult, BridgeError> {
        let body = serde_json::to_value(params)?;
        self.api_json("POST", "/api/mcp/test", Some(body), timeout)
    }

    // -------------------------------------------------------------------------
    // Self-Update
    // -------------------------------------------------------------------------

    /// Checks GitHub Releases for a newer harness version.
    pub fn check_update(&self, timeout: Duration) -> Result<UpdateCheckResult, BridgeError> {
        self.api_json("GET", "/api/update/check", None, timeout)
    }

    /// Applies an available GitHub Release self-update.
    pub fn apply_update(&self, timeout: Duration) -> Result<UpdateApplyResult, BridgeError> {
        self.api_json("POST", "/api/update/apply", Some(json!({})), timeout)
    }

    pub fn shutdown(&self) -> Result<(), BridgeError> {
        let _ = self.send_command(&BridgeCommand::Shutdown {
            request_id: Some(self.next_request_id()),
        });
        if let Ok(mut stdin_guard) = self.stdin.lock() {
            *stdin_guard = None;
        }
        if let Ok(mut child) = self.child.lock() {
            wait_with_timeout_or_kill(&mut child, SHUTDOWN_TIMEOUT);
        }
        Ok(())
    }
}

impl Drop for HarnessBridge {
    fn drop(&mut self) {
        let _ = self.shutdown();
    }
}

fn run_reader_loop<R: BufRead>(
    reader: R,
    pending: &PendingWaiters,
    disconnected: &AtomicBool,
    events_tx: &mpsc::Sender<BridgeEvent>,
) {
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
            if let Ok(mut map) = pending.lock() {
                if let Some(waiter) = map.remove(req_id) {
                    let _ = waiter.send(event.clone());
                }
            }
        }

        if events_tx.send(event).is_err() {
            break;
        }
    }

    let drained: Vec<_> = pending
        .lock()
        .map(|mut map| {
            disconnected.store(true, Ordering::Release);
            map.drain().collect()
        })
        .unwrap_or_else(|_| {
            disconnected.store(true, Ordering::Release);
            Vec::new()
        });
    drop(drained);
}

fn wait_for_pending_response(
    pending: &PendingWaiters,
    request_id: &str,
    rx: mpsc::Receiver<BridgeEvent>,
    timeout: Duration,
) -> Result<BridgeEvent, BridgeError> {
    match rx.recv_timeout(timeout) {
        Ok(event) => Ok(event),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            if let Ok(mut map) = pending.lock() {
                map.remove(request_id);
            }
            Err(BridgeError::Timeout)
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            if let Ok(mut map) = pending.lock() {
                map.remove(request_id);
            }
            Err(BridgeError::Disconnected)
        }
    }
}

fn wait_with_timeout_or_kill(child: &mut Child, timeout: Duration) {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => {
                let now = Instant::now();
                if now >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return;
                }
                let remaining = deadline.saturating_duration_since(now);
                thread::sleep(SHUTDOWN_POLL_INTERVAL.min(remaining));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return;
            }
        }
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

fn deserialize_list_or_wrapped<T: DeserializeOwned>(
    payload: Value,
    field: &str,
) -> Result<Vec<T>, BridgeError> {
    if payload.is_array() {
        serde_json::from_value(payload).map_err(BridgeError::from)
    } else if let Some(inner) = payload.get(field).cloned() {
        serde_json::from_value(inner).map_err(BridgeError::from)
    } else {
        Ok(Vec::new())
    }
}

fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn append_ring_buffer(buf: &mut String, chunk: &str, max_bytes: usize) {
    if max_bytes == 0 || chunk.is_empty() {
        return;
    }
    buf.push_str(chunk);
    if buf.len() > max_bytes {
        let mut cut = buf.len() - max_bytes;
        while cut < buf.len() && !buf.is_char_boundary(cut) {
            cut += 1;
        }
        buf.drain(..cut);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn pending_requests_fail_fast_on_reader_eof() {
        let pending: PendingWaiters = Arc::new(Mutex::new(HashMap::new()));
        let disconnected = Arc::new(AtomicBool::new(false));
        let (events_tx, _events_rx) = mpsc::channel();

        let request_id = "rust-eof-1";
        let (waiter_tx, waiter_rx) = mpsc::channel();
        pending
            .lock()
            .expect("pending mutex should not be poisoned")
            .insert(request_id.to_string(), waiter_tx);

        let pending_reader = Arc::clone(&pending);
        let disconnected_reader = Arc::clone(&disconnected);
        let reader_handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(20));
            let eof_reader = Cursor::new(Vec::<u8>::new());
            run_reader_loop(
                eof_reader,
                &pending_reader,
                &disconnected_reader,
                &events_tx,
            );
        });

        let started = Instant::now();
        let result =
            wait_for_pending_response(&pending, request_id, waiter_rx, Duration::from_secs(5));
        let elapsed = started.elapsed();

        reader_handle.join().expect("reader thread should finish");

        assert!(
            matches!(result, Err(BridgeError::Disconnected)),
            "expected Disconnected error on EOF, got: {result:?}"
        );
        assert!(
            elapsed < Duration::from_millis(200),
            "pending request should fail fast on EOF, took {elapsed:?}"
        );
        assert!(
            disconnected.load(Ordering::Acquire),
            "disconnected flag should be set after reader exits"
        );
        assert!(
            pending
                .lock()
                .expect("pending mutex should not be poisoned")
                .is_empty(),
            "pending map should be drained after reader exits"
        );
    }

    #[test]
    fn wait_with_timeout_or_kill_reaps_hung_child_promptly() {
        let mut child = Command::new("node")
            .arg("-e")
            .arg("setTimeout(() => {}, 10000)")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("node should spawn for hung child test");

        let started = Instant::now();
        wait_with_timeout_or_kill(&mut child, Duration::from_millis(100));
        let elapsed = started.elapsed();

        assert!(
            elapsed < Duration::from_millis(2500),
            "hung child should be killed and reaped promptly, took {elapsed:?}"
        );
        assert!(
            child
                .try_wait()
                .expect("try_wait after reap should succeed")
                .is_some(),
            "child process should be exited and reaped"
        );
    }

    #[test]
    fn wait_with_timeout_or_kill_returns_immediately_for_exiting_child() {
        let mut child = Command::new("node")
            .arg("-e")
            .arg("process.exit(0)")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("node should spawn for clean exit test");

        let started = Instant::now();
        wait_with_timeout_or_kill(&mut child, Duration::from_secs(2));
        let elapsed = started.elapsed();

        assert!(
            elapsed < Duration::from_secs(2),
            "cleanly exiting child should not wait full timeout, took {elapsed:?}"
        );
        let status = child
            .try_wait()
            .expect("try_wait after clean exit should succeed")
            .expect("child process should have exited");
        assert!(status.success(), "child should have exited cleanly");
    }

    #[test]
    fn deserialize_list_or_wrapped_handles_envelopes_and_bare_arrays() {
        let wrapped = json!({
            "orgs": [
                { "alias": "dev-sb", "username": "dev@example.com", "type": "sandbox" }
            ],
            "cached": true
        });
        let from_wrapped: Vec<SfOrgInfo> =
            deserialize_list_or_wrapped(wrapped, "orgs").expect("wrapped orgs");
        assert_eq!(from_wrapped.len(), 1);
        assert_eq!(from_wrapped[0].alias.as_deref(), Some("dev-sb"));

        let bare = json!([
            { "alias": "scratch-1", "username": "s@example.com", "type": "scratch" }
        ]);
        let from_bare: Vec<SfOrgInfo> =
            deserialize_list_or_wrapped(bare, "orgs").expect("bare orgs array");
        assert_eq!(from_bare.len(), 1);
        assert_eq!(from_bare[0].alias.as_deref(), Some("scratch-1"));

        let empty: Vec<SfOrgInfo> =
            deserialize_list_or_wrapped(json!({}), "orgs").expect("missing key defaults empty");
        assert!(empty.is_empty());
    }

    #[test]
    fn append_ring_buffer_caps_at_max_bytes_on_utf8_boundaries() {
        let mut buf = String::new();
        append_ring_buffer(&mut buf, "hello ", 10);
        append_ring_buffer(&mut buf, "world!", 10);
        assert_eq!(buf, "llo world!");
        assert!(buf.len() <= 10);

        let mut utf8_buf = String::new();
        // Each 'é' is 2 bytes in UTF-8.
        append_ring_buffer(&mut utf8_buf, "ééééé", 5);
        assert!(utf8_buf.len() <= 5);
        assert_eq!(utf8_buf, "éé");
    }

    #[test]
    fn captures_child_stderr_and_reports_dead_after_exit() {
        let bridge = HarnessBridge::spawn(BridgeConfig {
            program: "node".to_string(),
            base_args: vec![
                "-e".to_string(),
                "console.error('bridge-stderr-probe'); process.exit(0);".to_string(),
            ],
            workspace_root: PathBuf::from("."),
            provider: None,
            model: None,
        })
        .expect("spawn short-lived node process");

        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if !bridge.is_alive() && bridge.recent_stderr().contains("bridge-stderr-probe") {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }

        assert!(
            bridge.recent_stderr().contains("bridge-stderr-probe"),
            "expected stderr probe to be captured, got: {:?}",
            bridge.recent_stderr()
        );
        assert!(!bridge.is_alive(), "exited child should report not alive");
        assert!(
            !bridge
                .health_check(Duration::from_millis(100))
                .expect("health_check on dead bridge should return Ok(false)"),
            "health_check on dead bridge should be false"
        );
    }
}
