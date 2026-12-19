import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { loadHarnessConfig, saveHarnessConfig } from '../../config/schemas/qualityConfig';
import { checkDockerAvailability } from '../../core/dockerSandbox';
import { ContextWindowBreakdown } from '../../core/contextWindow';
import { evaluateRunFriction } from '../../core/evaluationAgent';
import { collectFrictionFromSession, createLiveFrictionTracker } from '../../core/frictionCollector';
import {
  FrictionMoment,
  ProposalStatus,
  listImprovementProposals,
  updateImprovementProposalStatus,
} from '../../core/improvementStore';
import { runSalesforceSddPipeline } from '../../core/sfSddOrchestrator';
import { ApplySkillResult, applySkillProposal } from '../../core/skillApplier';
import {
  AttachedContextFile,
  SpecSession,
  deleteSpecSession,
  listSpecSessions,
  loadSpecSession,
} from '../../core/specStore';
import { PipelineAbortedError } from '../../core/telemetry';
import { UsageTracker, WorkflowUsageSummary } from '../../core/usageTracker';
import { EvalSuiteReport, runEvalSuite } from '../../evals/evalRunner';
import { EVAL_SCENARIOS } from '../../evals/scenarios';
import { createUnifiedLlmProvider, resolveProviderName } from '../../providers/providerFactory';
import { getCurrentBranch, isGitRepo, listGitBranches } from '../../tools/gitTools';
import { SfOrgInfo, listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { AgentActivityItem, GateRequestEvent, ModelUsageInfo, PackageStatusInfo, ToolActivityInfo, UiEvent } from './uiEvents';
import { getUiHtml } from './uiHtml';
import { WebUiHostAdapter } from './webUiHostAdapter';

const execFileAsync = promisify(execFile);

export function getDefaultUiStatePath(): string {
  return path.join(os.homedir(), '.sf-sdd-harness', 'ui-state.json');
}

export async function loadLastWorkspaceRoot(stateFilePath = getDefaultUiStatePath()): Promise<string | undefined> {
  try {
    const raw = await fs.readFile(stateFilePath, 'utf-8');
    const parsed = JSON.parse(raw) as { lastWorkspaceRoot?: unknown };
    if (typeof parsed.lastWorkspaceRoot !== 'string' || !parsed.lastWorkspaceRoot.trim()) {
      return undefined;
    }
    const resolved = path.resolve(parsed.lastWorkspaceRoot);
    const stat = await fs.stat(resolved).catch(() => undefined);
    return stat?.isDirectory() ? resolved : undefined;
  } catch {
    return undefined;
  }
}

export async function saveLastWorkspaceRoot(
  workspaceRoot: string,
  stateFilePath = getDefaultUiStatePath()
): Promise<void> {
  const resolved = path.resolve(workspaceRoot);
  await fs.mkdir(path.dirname(stateFilePath), { recursive: true });
  await fs.writeFile(stateFilePath, JSON.stringify({ lastWorkspaceRoot: resolved }, null, 2), 'utf-8');
}

function openBrowserUrl(url: string): void {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/d', '/c', 'start', '', url], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

async function pickFolderNative(initialDir: string): Promise<string | undefined> {
  if (process.platform === 'win32') {
    const safeInit = initialDir.replace(/'/g, "''");
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      "$d.Description = 'Select your Salesforce DX project folder'",
      `$d.SelectedPath = '${safeInit}'`,
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }',
    ].join('; ');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', psScript],
      { timeout: 120_000 }
    );
    return stdout.trim() || undefined;
  }

  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync(
      'osascript',
      ['-e', 'POSIX path of (choose folder with prompt "Select your Salesforce DX project folder")'],
      { timeout: 120_000 }
    );
    return stdout.trim() || undefined;
  }

  const { stdout } = await execFileAsync(
    'zenity',
    ['--file-selection', '--directory', '--title=Select Salesforce DX project folder'],
    { timeout: 120_000 }
  );
  return stdout.trim() || undefined;
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function parseAttachedFiles(rawFiles: unknown): AttachedContextFile[] {
  if (!Array.isArray(rawFiles)) return [];
  return rawFiles
    .filter(
      (f): f is { name: string; content: string } =>
        Boolean(f && typeof f === 'object' && typeof (f as any).name === 'string' && typeof (f as any).content === 'string')
    )
    .map((f) => ({ name: f.name, content: f.content }));
}

export async function loadLatestEvalReport(workspaceRoot: string): Promise<EvalSuiteReport | undefined> {
  const dir = path.join(workspaceRoot, '.sf-sdd', 'evals');
  try {
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith('eval-') && f.endsWith('.json')).sort().reverse();
    if (files.length === 0) return undefined;
    const raw = await fs.readFile(path.join(dir, files[0]), 'utf-8');
    return JSON.parse(raw) as EvalSuiteReport;
  } catch {
    return undefined;
  }
}

export function getEvalScenariosMeta() {
  return EVAL_SCENARIOS.map(({ id, title, domain, featureRequest }) => ({
    id,
    title,
    domain,
    featureRequest,
  }));
}

const cachedOrgsByWorkspace = new Map<string, SfOrgInfo[]>();

async function buildWorkspaceContext(
  workspaceRoot: string,
  modelOverride?: string,
  onOrgsRefreshed?: (orgs: SfOrgInfo[]) => void
) {
  const cachedOrgs = cachedOrgsByWorkspace.get(workspaceRoot);
  if (!cachedOrgs && onOrgsRefreshed) {
    void listAuthenticatedOrgs(workspaceRoot)
      .then((fresh) => {
        cachedOrgsByWorkspace.set(workspaceRoot, fresh);
        onOrgsRefreshed(fresh);
      })
      .catch(() => {});
  }

  const [orgs, gitRepo, specs, hasSfdxProject, qualityConfig, latestEvalReport, improvements] = await Promise.all([
    cachedOrgs !== undefined
      ? Promise.resolve(cachedOrgs)
      : onOrgsRefreshed
        ? Promise.resolve([])
        : listAuthenticatedOrgs(workspaceRoot).catch(() => []),
    isGitRepo(workspaceRoot).catch(() => false),
    listSpecSessions(workspaceRoot).catch(() => []),
    fs
      .access(path.join(workspaceRoot, 'sfdx-project.json'))
      .then(() => true)
      .catch(() => false),
    loadHarnessConfig(workspaceRoot).catch(() => ({ reviewer: { qualityTools: [] } })),
    loadLatestEvalReport(workspaceRoot),
    listImprovementProposals(workspaceRoot).catch(() => []),
  ]);

  const [branches, currentBranch] = gitRepo
    ? await Promise.all([
        listGitBranches(workspaceRoot).catch(() => []),
        getCurrentBranch(workspaceRoot).catch(() => undefined),
      ])
    : [[], undefined];

  return {
    workspaceRoot,
    isSalesforceProject: hasSfdxProject,
    orgs,
    branches,
    currentBranch,
    specs,
    qualityConfig,
    modelOverride,
    evalScenarios: getEvalScenariosMeta(),
    latestEvalReport,
    improvements,
  };
}

class UiSnapshotState {
  rawFeed = '';
  stageIndex = -1;
  liveStatus = 'Waiting to start...';
  activeSpec: SpecSession | undefined;
  activeGate: GateRequestEvent | undefined;
  packageStatuses = new Map<string, PackageStatusInfo>();
  toolActivities: ToolActivityInfo[] = [];
  agentActivities: AgentActivityItem[] = [];
  modelUsages = new Map<string, ModelUsageInfo>();
  usageSummary: WorkflowUsageSummary | undefined;
  contextWindows = new Map<string, ContextWindowBreakdown>();
  cycle: { cycle: number; maxCycles: number } | undefined;

  private pushAgentActivity(item: AgentActivityItem): void {
    const idx = this.agentActivities.findIndex((a) => a.id === item.id);
    if (idx !== -1) {
      this.agentActivities[idx] = item;
    } else {
      this.agentActivities.push(item);
      if (this.agentActivities.length > 200) {
        this.agentActivities = this.agentActivities.slice(-200);
      }
    }
  }

  applyEvent(ev: UiEvent): void {
    switch (ev.type) {
      case 'run_started':
        this.rawFeed = '';
        this.stageIndex = -1;
        this.liveStatus = 'Starting workflow...';
        this.activeGate = undefined;
        this.packageStatuses.clear();
        this.toolActivities = [];
        this.agentActivities = [];
        this.modelUsages.clear();
        this.usageSummary = undefined;
        this.contextWindows.clear();
        this.cycle = undefined;
        break;
      case 'markdown':
        this.rawFeed += ev.chunk;
        break;
      case 'status':
        this.liveStatus = ev.message;
        if (ev.stageIndex >= 0) this.stageIndex = ev.stageIndex;
        this.pushAgentActivity({
          id: `status-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: new Date().toISOString(),
          role: 'orchestrator',
          kind: 'status',
          status: 'done',
          title: ev.message,
        });
        break;
      case 'spec_updated':
      case 'spec_loaded':
        this.activeSpec = ev.spec;
        break;
      case 'gate_request':
        this.activeGate = ev;
        break;
      case 'gate_resolved':
      case 'run_finished':
        this.activeGate = undefined;
        break;
      case 'package_status':
        this.packageStatuses.set(ev.packageId, ev);
        this.pushAgentActivity({
          id: `pkg-${ev.packageId}-${ev.cycle}`,
          timestamp: new Date().toISOString(),
          role: ev.kind,
          packageId: ev.packageId,
          kind: 'package',
          status: ev.status === 'running' ? 'running' : ev.status === 'failed' ? 'error' : 'done',
          title: `${ev.title} (${ev.status})`,
          detail: ev.errorSummary,
        });
        break;
      case 'tool_activity': {
        const idx = this.toolActivities.findIndex((t) => t.id === ev.id);
        if (idx !== -1) this.toolActivities[idx] = ev;
        else this.toolActivities.push(ev);
        this.pushAgentActivity({
          id: `tool-${ev.id}`,
          timestamp: ev.timestamp,
          role: ev.role,
          packageId: ev.packageId,
          kind: 'tool',
          status: ev.status,
          title: ev.toolName,
          detail: ev.summary,
          durationMs: ev.durationMs,
        });
        break;
      }
      case 'model_used':
        this.modelUsages.set(`${ev.role}:${ev.packageId ?? ''}`, ev);
        this.pushAgentActivity({
          id: `model-${ev.role}-${ev.packageId ?? ''}-${ev.timestamp}`,
          timestamp: ev.timestamp,
          role: ev.role,
          packageId: ev.packageId,
          kind: 'model',
          status: 'done',
          title: `Model: ${ev.model} (${ev.tier})`,
        });
        break;
      case 'agent_activity':
        this.pushAgentActivity(ev.item);
        break;
      case 'workflow_usage':
        this.usageSummary = ev.usage;
        break;
      case 'context_window':
        this.contextWindows.set(`${ev.breakdown.role}:${ev.breakdown.packageId ?? ''}`, ev.breakdown);
        break;
      case 'cycle_update':
        this.cycle = { cycle: ev.cycle, maxCycles: ev.maxCycles };
        break;
    }
  }

  hasContent(isRunning: boolean): boolean {
    return Boolean(isRunning || this.rawFeed || this.activeSpec || this.activeGate);
  }

  toSnapshotEvent(isRunning: boolean): UiEvent {
    return {
      type: 'snapshot',
      isRunning,
      rawFeed: this.rawFeed,
      stageIndex: this.stageIndex,
      liveStatus: this.liveStatus,
      activeSpec: this.activeSpec,
      activeGate: this.activeGate,
      packageStatuses: Array.from(this.packageStatuses.values()),
      toolActivities: this.toolActivities.slice(-30),
      modelUsages: Array.from(this.modelUsages.values()),
      agentActivities: this.agentActivities.slice(-150),
      usageSummary: this.usageSummary,
      contextWindows: Array.from(this.contextWindows.values()),
      cycle: this.cycle,
    };
  }
}

export async function startWebUiServer(
  initialWorkspaceRoot: string,
  options?: {
    providerOverride?: string;
    modelOverride?: string;
    openBrowser?: boolean;
    persistWorkspace?: boolean;
    stateFilePath?: string;
    skipOrgLookup?: boolean;
  }
): Promise<{ url: string; close: () => void }> {
  let currentWorkspaceRoot = path.resolve(initialWorkspaceRoot);
  let activeModelOverride = options?.modelOverride;
  const persistWorkspace = options?.persistWorkspace !== false;
  const stateFilePath = options?.stateFilePath ?? getDefaultUiStatePath();
  const sseClients = new Set<http.ServerResponse>();
  const snapshot = new UiSnapshotState();

  let activeAdapter: WebUiHostAdapter | undefined;
  let activeAbortController: AbortController | undefined;
  let isRunning = false;

  const broadcast = (event: UiEvent | Record<string, unknown>) => {
    snapshot.applyEvent(event as UiEvent);
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of sseClients) {
      client.write(payload);
    }
  };

  const switchWorkspace = async (nextRoot: string) => {
    currentWorkspaceRoot = path.resolve(nextRoot);
    if (persistWorkspace) {
      await saveLastWorkspaceRoot(currentWorkspaceRoot, stateFilePath).catch(() => {});
    }
    const ctx = await buildWorkspaceContext(
      currentWorkspaceRoot,
      activeModelOverride,
      options?.skipOrgLookup
        ? undefined
        : () => {
            void buildWorkspaceContext(currentWorkspaceRoot, activeModelOverride).then((freshCtx) => {
              broadcast({ type: 'context', ...freshCtx });
            });
          }
    );
    broadcast({ type: 'context', ...ctx });
    return ctx;
  };

  const runAsyncPostEvaluation = async (
    workspaceRoot: string,
    runId: string,
    liveMoments: FrictionMoment[],
    providerName: ReturnType<typeof resolveProviderName>,
    harnessConfig?: Awaited<ReturnType<typeof loadHarnessConfig>>
  ): Promise<void> => {
    broadcast({ type: 'evaluation_started', runId });
    let evalProvider: ReturnType<typeof createUnifiedLlmProvider> | undefined;
    try {
      const session = await loadSpecSession(workspaceRoot, runId);
      if (!session) {
        broadcast({
          type: 'evaluation_finished',
          runId,
          createdCount: 0,
          skippedReason: `Spec session "${runId}" blev ikke fundet.`,
        });
        return;
      }
      const report = collectFrictionFromSession(session, liveMoments, 'SDD');
      evalProvider = createUnifiedLlmProvider({
        provider: providerName,
        modelOverride: activeModelOverride,
        tierModels: harnessConfig?.models,
        maxAgentTurns: 3,
        sandbox: harnessConfig?.sandbox,
        workingDirectory: workspaceRoot,
      });

      const result = await evaluateRunFriction(workspaceRoot, report, evalProvider);
      if (result.createdProposals.length > 0) {
        const all = await listImprovementProposals(workspaceRoot);
        broadcast({ type: 'improvements_updated', proposals: all });
      }
      broadcast({
        type: 'evaluation_finished',
        runId,
        createdCount: result.createdProposals.length,
        ...(result.skippedReason ? { skippedReason: result.skippedReason } : {}),
      });
    } catch (err: unknown) {
      broadcast({
        type: 'evaluation_finished',
        runId,
        createdCount: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      await evalProvider?.dispose().catch(() => {});
    }
  };

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;
    const method = req.method ?? 'GET';

    try {
      if (method === 'GET' && urlPath === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(getUiHtml('http'));
        return;
      }

      if (method === 'GET' && urlPath === '/api/context') {
        const ctx = await buildWorkspaceContext(
          currentWorkspaceRoot,
          activeModelOverride,
          options?.skipOrgLookup
            ? undefined
            : () => {
                void buildWorkspaceContext(currentWorkspaceRoot, activeModelOverride).then((freshCtx) => {
                  broadcast({ type: 'context', ...freshCtx });
                });
              }
        );
        return sendJson(res, 200, ctx);
      }

      if (method === 'POST' && urlPath === '/api/workspace') {
        if (isRunning) {
          return sendJson(res, 409, { error: 'Cannot switch project while a workflow is running.' });
        }
        const body = await readJsonBody(req);
        const requestedPath = String(body.workspaceRoot ?? '').trim();
        if (!requestedPath) {
          return sendJson(res, 400, { error: 'workspaceRoot is required.' });
        }
        const resolved = path.resolve(requestedPath);
        const stat = await fs.stat(resolved).catch(() => undefined);
        if (!stat || !stat.isDirectory()) {
          return sendJson(res, 400, { error: `Directory not found: "${resolved}"` });
        }
        const ctx = await switchWorkspace(resolved);
        return sendJson(res, 200, ctx);
      }

      if (method === 'POST' && urlPath === '/api/browse-folder') {
        if (isRunning) {
          return sendJson(res, 409, { error: 'Cannot switch project while a workflow is running.' });
        }
        const picked = await pickFolderNative(currentWorkspaceRoot).catch(() => undefined);
        if (!picked) {
          return sendJson(res, 200, { cancelled: true });
        }
        const ctx = await switchWorkspace(picked);
        return sendJson(res, 200, { cancelled: false, ...ctx });
      }

      if (method === 'GET' && urlPath === '/api/specs') {
        const specs = await listSpecSessions(currentWorkspaceRoot).catch(() => []);
        return sendJson(res, 200, { specs });
      }

      if (method === 'GET' && urlPath === '/api/spec') {
        const specId = parsedUrl.searchParams.get('id') ?? '';
        const spec = await loadSpecSession(currentWorkspaceRoot, specId);
        return sendJson(res, 200, { spec });
      }

      if (method === 'DELETE' && urlPath === '/api/spec') {
        const specId = parsedUrl.searchParams.get('id') ?? '';
        const deleted = await deleteSpecSession(currentWorkspaceRoot, specId);
        const specs = await listSpecSessions(currentWorkspaceRoot).catch(() => []);
        broadcast({ type: 'specs_updated', specs });
        return sendJson(res, deleted ? 200 : 404, { deleted, specs });
      }

      if (method === 'GET' && urlPath === '/api/config') {
        const config = await loadHarnessConfig(currentWorkspaceRoot).catch(() => ({ reviewer: { qualityTools: [] } }));
        return sendJson(res, 200, { config, modelOverride: activeModelOverride });
      }

      if (method === 'GET' && urlPath === '/api/sandbox/docker-check') {
        const status = await checkDockerAvailability();
        return sendJson(res, 200, status);
      }

      if (method === 'POST' && urlPath === '/api/config') {
        const body = await readJsonBody(req);
        const saved = await saveHarnessConfig(currentWorkspaceRoot, body.config);
        activeModelOverride =
          typeof body.modelOverride === 'string' && body.modelOverride.trim()
            ? body.modelOverride.trim()
            : undefined;
        return sendJson(res, 200, { config: saved, modelOverride: activeModelOverride });
      }

      if (method === 'GET' && urlPath === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write('\n');
        sseClients.add(res);
        if (snapshot.hasContent(isRunning)) {
          res.write(`data: ${JSON.stringify(snapshot.toSnapshotEvent(isRunning))}\n\n`);
        }
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (method === 'GET' && urlPath === '/api/evals') {
        const latestEvalReport = await loadLatestEvalReport(currentWorkspaceRoot);
        return sendJson(res, 200, {
          scenarios: getEvalScenariosMeta(),
          latestEvalReport,
        });
      }

      if (method === 'POST' && urlPath === '/api/run_eval') {
        if (isRunning) {
          return sendJson(res, 409, { error: 'A workflow or benchmark is already running.' });
        }
        const body = await readJsonBody(req);
        const scenarioIds = Array.isArray(body.scenarioIds)
          ? body.scenarioIds.map((x) => String(x).trim()).filter(Boolean)
          : undefined;
        const reqProvider = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : undefined;
        const reqModel =
          typeof body.modelOverride === 'string' && body.modelOverride.trim()
            ? body.modelOverride.trim()
            : activeModelOverride;

        const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const resolvedProvider = resolveProviderName(reqProvider ?? options?.providerOverride, harnessConfig?.provider);

        isRunning = true;
        sendJson(res, 202, { started: true });
        broadcast({
          type: 'eval_started',
          scenarioIds: scenarioIds ?? EVAL_SCENARIOS.map((s) => s.id),
          provider: resolvedProvider,
        });

        runEvalSuite({
          scenarioIds,
          provider: resolvedProvider,
          modelOverride: reqModel,
          outputDir: path.join(currentWorkspaceRoot, '.sf-sdd', 'evals'),
          onProgress: (message) => broadcast({ type: 'eval_progress', message }),
        })
          .then(({ report, markdownPath, jsonPath }) => {
            broadcast({
              type: 'eval_finished',
              success: true,
              report,
              markdownPath,
              jsonPath,
            });
          })
          .catch((err: unknown) => {
            broadcast({
              type: 'eval_finished',
              success: false,
              error: err instanceof Error ? err.message : String(err),
            });
          })
          .finally(() => {
            isRunning = false;
          });
        return;
      }

      if (method === 'POST' && urlPath === '/api/start') {
        if (isRunning) {
          return sendJson(res, 409, { error: 'Workflow is already running.' });
        }

        const body = await readJsonBody(req);
        const resumeSpecId =
          typeof body.resumeSpecId === 'string' && body.resumeSpecId.trim() ? body.resumeSpecId.trim() : undefined;
        const featureRequest = String(body.featureRequest ?? '').trim();
        if (!featureRequest && !resumeSpecId) {
          return sendJson(res, 400, { error: 'featureRequest or resumeSpecId is required.' });
        }

        const attachedFiles = parseAttachedFiles(body.attachedFiles);
        const devOrg = typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined;
        const baseBranch =
          typeof body.baseBranch === 'string' && body.baseBranch.trim() ? body.baseBranch.trim() : undefined;
        const skipTests = Boolean(body.skipTests);

        isRunning = true;
        activeAbortController = new AbortController();
        sendJson(res, 202, { started: true });

        const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const usageTracker = new UsageTracker({
          maxCreditsPerRun: harnessConfig?.budgets?.maxCreditsPerRun,
          maxTokensPerRun: harnessConfig?.budgets?.maxTokensPerRun,
        });

        const reqProvider = typeof body.provider === 'string' && body.provider.trim() ? body.provider.trim() : undefined;
        const resolvedProvider = resolveProviderName(reqProvider ?? options?.providerOverride, harnessConfig?.provider);
        const provider = createUnifiedLlmProvider({
          provider: resolvedProvider,
          modelOverride: activeModelOverride,
          tierModels: harnessConfig?.models,
          maxAgentTurns: harnessConfig?.budgets?.maxAgentTurns,
          sandbox: harnessConfig?.sandbox,
          workingDirectory: currentWorkspaceRoot,
          onModelSelected: ({ tier, model, meta }) => {
            broadcast({
              type: 'model_used',
              role: meta?.role ?? 'unknown',
              packageId: meta?.packageId,
              tier,
              model,
              timestamp: new Date().toISOString(),
            });
          },
          onUsage: (u) => {
            const summary = usageTracker.recordUsage(u);
            broadcast({ type: 'workflow_usage', usage: summary });
          },
          onContextWindow: (breakdown) => {
            broadcast({ type: 'context_window', breakdown });
          },
        });
        const liveFriction = createLiveFrictionTracker();
        let activeRunSpecId: string | undefined = resumeSpecId;
        activeAdapter = new WebUiHostAdapter(
          currentWorkspaceRoot,
          devOrg,
          baseBranch,
          (ev) => {
            if (ev.type === 'tool_activity' && ev.status === 'running') {
              const summary = usageTracker.recordToolCall(ev.role, ev.packageId);
              broadcast({ type: 'workflow_usage', usage: summary });
            }
            if (ev.type === 'tool_activity') {
              liveFriction.recordToolActivity(ev);
            }
            if (ev.type === 'spec_updated' && ev.spec?.id) {
              activeRunSpecId = ev.spec.id;
            }
            broadcast(ev);
          },
          provider,
          undefined,
          activeAbortController.signal,
          skipTests
        );
        const wrappedAdapter = liveFriction.wrapAdapter(activeAdapter);

        broadcast({
          type: 'run_started',
          featureRequest: featureRequest || `Resuming ${resumeSpecId}`,
          resumeSpecId,
          skipTests,
        });
        runSalesforceSddPipeline(featureRequest, wrappedAdapter, {
          attachedFiles: attachedFiles.length > 0 ? attachedFiles : undefined,
          resumeSpecId,
        })
          .then(() => broadcast({ type: 'run_finished', success: true }))
          .catch((err: unknown) => {
            const aborted = activeAbortController?.signal.aborted || err instanceof PipelineAbortedError;
            broadcast({
              type: 'run_finished',
              success: false,
              aborted,
              error: err instanceof Error ? err.message : String(err),
            });
          })
          .finally(async () => {
            isRunning = false;
            activeAdapter = undefined;
            activeAbortController = undefined;
            await provider.dispose();
            const specs = await listSpecSessions(currentWorkspaceRoot).catch(() => []);
            broadcast({ type: 'specs_updated', specs });

            const targetSpecId = activeRunSpecId ?? specs[0]?.id;
            if (targetSpecId) {
              void runAsyncPostEvaluation(
                currentWorkspaceRoot,
                targetSpecId,
                liveFriction.getMoments(),
                resolvedProvider,
                harnessConfig
              );
            }
          });
        return;
      }

      if (method === 'GET' && urlPath === '/api/improvements') {
        const proposals = await listImprovementProposals(currentWorkspaceRoot);
        return sendJson(res, 200, { proposals });
      }

      if (method === 'POST' && urlPath === '/api/improvements/evaluate') {
        const body = await readJsonBody(req);
        const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
        if (!runId) {
          return sendJson(res, 400, { error: 'runId is required.' });
        }
        const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const resolvedProvider = resolveProviderName(options?.providerOverride, harnessConfig?.provider);
        sendJson(res, 202, { started: true, runId });
        void runAsyncPostEvaluation(currentWorkspaceRoot, runId, [], resolvedProvider, harnessConfig);
        return;
      }

      if (method === 'PATCH' && urlPath === '/api/improvements') {
        const body = await readJsonBody(req);
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        const status = body.status as ProposalStatus | undefined;
        const rejectionNote = typeof body.rejectionNote === 'string' ? body.rejectionNote : undefined;
        if (!id || !status || !['new', 'accepted', 'rejected', 'implemented'].includes(status)) {
          return sendJson(res, 400, { error: 'Valid id and status are required.' });
        }
        const existingList = await listImprovementProposals(currentWorkspaceRoot);
        const existing = existingList.find((p) => p.id === id);
        if (!existing) {
          return sendJson(res, 404, { error: `Proposal "${id}" not found.` });
        }
        let appliedSkill: ApplySkillResult | undefined;
        if (
          status === 'accepted' &&
          !existing.appliedSkillPath &&
          (existing.targetType === 'skill' || Boolean(existing.skillAction))
        ) {
          appliedSkill = await applySkillProposal(currentWorkspaceRoot, existing);
        }
        const updated = await updateImprovementProposalStatus(
          currentWorkspaceRoot,
          id,
          status,
          rejectionNote,
          appliedSkill ? { appliedSkillPath: appliedSkill.relativePath } : undefined
        );
        const proposals = await listImprovementProposals(currentWorkspaceRoot);
        broadcast({ type: 'improvements_updated', proposals });
        return sendJson(res, 200, { updated, appliedSkill, proposals });
      }

      if (method === 'POST' && urlPath === '/api/cancel') {
        if (isRunning && activeAbortController) {
          activeAbortController.abort();
          activeAdapter?.cancelAllGates();
          return sendJson(res, 200, { cancelling: true });
        }
        return sendJson(res, 200, { cancelling: false });
      }

      if (method === 'POST' && urlPath === '/api/gate') {
        const body = await readJsonBody(req);
        const gateId = String(body.gateId ?? '');
        const resolved = activeAdapter?.resolveGate(gateId, body.value) ?? false;
        return sendJson(res, resolved ? 200 : 404, { resolved });
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    } catch (err: unknown) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 3000;
  const url = `http://127.0.0.1:${port}`;

  if (options?.openBrowser !== false) {
    openBrowserUrl(url);
  }

  return {
    url,
    close: () => {
      activeAdapter?.cancelAllGates();
      for (const client of sseClients) client.end();
      sseClients.clear();
      server.close();
    },
  };
}
