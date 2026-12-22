import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import { ROLE_POLICIES } from '../../config/agentPolicies';
import {
  McpClientManager,
  deleteMcpServerConfig,
  loadAllMcpServerConfigs,
  testMcpServerConnection,
  upsertMcpServerConfig,
} from '../mcp/mcpClient';
import {
  loadModelRoutingConfig,
  parseModelRoutingConfig,
  saveModelRoutingConfig,
  validateModelRoutingConfigWithIssues,
} from '../../config/schemas/modelRoutingConfig';
import {
  loadHarnessConfig,
  saveAllowedHostsConfig,
  saveHarnessConfig,
  saveWritePathsConfig,
} from '../../config/schemas/qualityConfig';
import { ModelRouter } from '../../core/modelRouter';
import { checkDockerAvailability } from '../../core/dockerSandbox';
import { listStepCheckpoints } from '../../core/checkpointStore';
import { applyGitHubReleaseUpdate, checkForGitHubReleaseUpdate } from '../../core/selfUpdater';
import { ContextWindowBreakdown } from '../../core/contextWindow';
import { evaluateRunFriction } from '../../core/evaluationAgent';
import { collectFrictionFromSession, createLiveFrictionTracker } from '../../core/frictionCollector';
import {
  FrictionMoment,
  ProposalStatus,
  listImprovementProposals,
  updateImprovementProposalEvalGate,
  updateImprovementProposalStatus,
} from '../../core/improvementStore';
import {
  checkSharedSandboxConflicts,
  executeRollbackSnapshot,
  listRollbackSnapshots,
} from '../../core/rollbackSnapshot';
import { runSkillEvalGate } from '../../core/skillEvalGate';
import { discoverSkills, listSkillResources, loadSkillContent } from '../../core/skillLoader';
import { createRunTelemetryWiring, launchCoordinatedRun } from '../shared/runSessionCoordinator';
import { ApplySkillResult, applyImprovementProposal } from '../../core/skillApplier';
import {
  AttachedContextFile,
  SpecSession,
  deleteSpecSession,
  flowModeToFlowType,
  listSpecSessions,
  loadSpecSession,
  normalizeAgentRole,
  normalizeFlowMode,
} from '../../core/specStore';
import { PipelineAbortedError } from '../../core/telemetry';
import {
  UiTheme,
  getDefaultUiStatePath,
  loadSavedTheme,
  saveLastWorkspaceRoot,
  saveSavedTheme,
} from '../../core/uiStateStore';
import { UsageTracker, WorkflowUsageSummary } from '../../core/usageTracker';
import { EvalSuiteReport, getEvalScenariosMeta, loadLatestEvalReport, runEvalSuite } from '../../evals/evalRunner';
import { EVAL_SCENARIOS } from '../../evals/scenarios';
import {
  ConfiguredProviderOption,
  createUnifiedLlmProvider,
  fetchAllAvailableModelsWithMetadata,
  listAvailableModelsForProvider,
  listConfiguredProviders,
  resolveProviderName,
} from '../../providers/providerFactory';
import { getCurrentBranch, isGitRepo, listGitBranches } from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { execLocalCommand } from '../../utils/processRunner';
import { SfOrgInfo, listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { openBrowserUrl, pickFolderNative } from '../../utils/nativeDesktop';
import {
  checkOnePasswordStatus,
  hydrateOnePasswordSecrets,
  resolveOnePasswordRef,
} from '../../utils/onePassword';
import { AgentActivityItem, GateRequestEvent, ModelUsageInfo, PackageStatusInfo, ToolActivityInfo, UiEvent } from './uiEvents';
import { getUiHtml } from './uiHtml';
import { WebUiHostAdapter } from './webUiHostAdapter';

export {
  getDefaultUiStatePath,
  loadLastWorkspaceRoot,
  loadSavedTheme,
  loadUiState,
  saveLastWorkspaceRoot,
  saveSavedTheme,
  saveUiState,
  type UiState,
  type UiTheme,
} from '../../core/uiStateStore';
export { getEvalScenariosMeta, loadLatestEvalReport } from '../../evals/evalRunner';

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
  if (!raw) {
    return {};
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

function parseAttachedFiles(rawFiles: unknown): AttachedContextFile[] {
  if (!Array.isArray(rawFiles)) {
    return [];
  }
  return rawFiles
    .filter(
      (f): f is { name: string; content: string } =>
        Boolean(f && typeof f === 'object' && typeof (f as any).name === 'string' && typeof (f as any).content === 'string')
    )
    .map((f) => ({ name: f.name, content: f.content }));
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

  const [orgs, gitRepo, specs, hasSfdxProject, qualityConfig, latestEvalReport, improvements, availableSkills] =
    await Promise.all([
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
      discoverSkills(workspaceRoot).catch(() => []),
    ]);

  const [branches, currentBranch] = gitRepo
    ? await Promise.all([
        listGitBranches(workspaceRoot).catch(() => []),
        getCurrentBranch(workspaceRoot).catch(() => undefined),
      ])
    : [[], undefined];

  const activeProvider = resolveProviderName(undefined, (qualityConfig as { provider?: any })?.provider);
  const availableProviders: ConfiguredProviderOption[] = listConfiguredProviders(
    qualityConfig as Parameters<typeof listConfiguredProviders>[0]
  );
  const availableModels = await listAvailableModelsForProvider(
    activeProvider,
    (qualityConfig as { models?: any })?.models
  );

  return {
    workspaceRoot,
    isSalesforceProject: hasSfdxProject,
    orgs,
    branches,
    currentBranch,
    specs,
    qualityConfig,
    modelOverride,
    availableProviders,
    availableModels,
    availableSkills,
    rolePolicies: ROLE_POLICIES,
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
    port?: number;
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
  let activeTheme: UiTheme | undefined = await loadSavedTheme(stateFilePath).catch(() => undefined);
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
      const report = collectFrictionFromSession(session, liveMoments, flowModeToFlowType(session.flowMode));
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
        res.end(getUiHtml('http', activeTheme));
        return;
      }

      if (method === 'POST' && urlPath === '/api/theme') {
        const body = await readJsonBody(req);
        const theme =
          body.theme === 'light' || body.theme === 'dark' || body.theme === 'cyberpunk' ? body.theme : undefined;
        if (!theme) {
          return sendJson(res, 400, { error: 'theme must be "light" or "dark".' });
        }
        activeTheme = theme;
        await saveSavedTheme(theme, stateFilePath);
        return sendJson(res, 200, { theme });
      }

      if (method === 'GET' && urlPath === '/api/update/check') {
        const status = await checkForGitHubReleaseUpdate();
        return sendJson(res, 200, status);
      }

      if (method === 'POST' && urlPath === '/api/update/apply') {
        const result = await applyGitHubReleaseUpdate();
        return sendJson(res, 200, result);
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

      if (method === 'GET' && urlPath === '/api/skills/content') {
        const name = (parsedUrl.searchParams.get('name') ?? '').trim();
        const subFile = (parsedUrl.searchParams.get('file') ?? '').trim() || undefined;
        if (!name) {
          return sendJson(res, 400, { error: 'Missing "name" query parameter.' });
        }
        try {
          const [content, resources] = await Promise.all([
            loadSkillContent(currentWorkspaceRoot, name, subFile),
            listSkillResources(currentWorkspaceRoot, name).catch(() => []),
          ]);
          return sendJson(res, 200, { name, file: subFile ?? 'SKILL.md', content, resources });
        } catch (err: unknown) {
          return sendJson(res, 404, { error: err instanceof Error ? err.message : String(err) });
        }
      }

      if (method === 'GET' && urlPath === '/api/models') {
        const config = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const reqProv = parsedUrl.searchParams.get('provider') ?? undefined;
        const prov = resolveProviderName(reqProv, config?.provider);
        const live = parsedUrl.searchParams.get('live') === 'true';
        const models = await listAvailableModelsForProvider(prov, config?.models, {
          queryLiveCopilot: live,
        });
        return sendJson(res, 200, { provider: prov, models });
      }

      if (method === 'GET' && urlPath === '/api/onepassword/status') {
        const status = await checkOnePasswordStatus(currentWorkspaceRoot);
        return sendJson(res, 200, status);
      }

      if (method === 'POST' && urlPath === '/api/onepassword/test') {
        const body = await readJsonBody(req);
        const ref = String(body.ref ?? '').trim();
        const account = typeof body.account === 'string' && body.account.trim() ? body.account.trim() : undefined;
        const result = await resolveOnePasswordRef(ref, currentWorkspaceRoot, account);
        return sendJson(res, result.value ? 200 : 400, {
          ok: Boolean(result.value),
          error: result.error,
        });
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

      if (method === 'GET' && urlPath === '/api/mcp') {
        const servers = await loadAllMcpServerConfigs(currentWorkspaceRoot, { interpolate: false });
        return sendJson(res, 200, { servers });
      }

      if (method === 'PUT' && urlPath === '/api/mcp') {
        const body = await readJsonBody(req);
        const name = String(body.name ?? '').trim();
        const transport = body.transport === 'http' ? 'http' : 'stdio';
        if (!name) {
          return sendJson(res, 400, { error: 'MCP server name is required.' });
        }
        if (transport === 'http' && !String(body.url ?? '').trim()) {
          return sendJson(res, 400, { error: 'URL is required for HTTP/SSE MCP servers.' });
        }
        if (transport === 'stdio' && !String(body.command ?? '').trim()) {
          return sendJson(res, 400, { error: 'Command is required for stdio MCP servers.' });
        }
        const servers = await upsertMcpServerConfig(currentWorkspaceRoot, {
          name,
          transport,
          command: typeof body.command === 'string' ? body.command : undefined,
          args: Array.isArray(body.args) ? body.args.map((a) => String(a)) : undefined,
          env: body.env && typeof body.env === 'object' ? (body.env as Record<string, string>) : undefined,
          cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
          url: typeof body.url === 'string' ? body.url : undefined,
          headers:
            body.headers && typeof body.headers === 'object'
              ? (body.headers as Record<string, string>)
              : undefined,
          disabled: Boolean(body.disabled),
          toolPermissions: body.toolPermissions === 'require-approval' ? 'require-approval' : 'auto-allow',
          agentScope: Array.isArray(body.agentScope) ? (body.agentScope as never[]) : undefined,
        });
        return sendJson(res, 200, { servers });
      }

      if (method === 'DELETE' && urlPath === '/api/mcp') {
        const nameFromQuery = (parsedUrl.searchParams.get('name') ?? '').trim();
        const body = nameFromQuery ? undefined : await readJsonBody(req).catch(() => ({}));
        const name = nameFromQuery || String((body as Record<string, unknown>)?.name ?? '').trim();
        if (!name) {
          return sendJson(res, 400, { error: 'MCP server name is required.' });
        }
        const result = await deleteMcpServerConfig(currentWorkspaceRoot, name);
        return sendJson(res, result.deleted ? 200 : 404, result);
      }

      if (method === 'POST' && urlPath === '/api/mcp/test') {
        const body = await readJsonBody(req);
        const harnessCfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        if (harnessCfg?.onePassword?.enabled) {
          await hydrateOnePasswordSecrets(harnessCfg.onePassword, currentWorkspaceRoot).catch(() => {});
        }
        const target =
          typeof body.name === 'string' && !body.command && !body.url
            ? body.name.trim()
            : {
                name: String(body.name ?? 'test-server').trim() || 'test-server',
                transport: (body.transport === 'http' ? 'http' : 'stdio') as 'stdio' | 'http',
                command: typeof body.command === 'string' ? body.command : undefined,
                args: Array.isArray(body.args) ? body.args.map((a) => String(a)) : [],
                env:
                  body.env && typeof body.env === 'object' ? (body.env as Record<string, string>) : undefined,
                url: typeof body.url === 'string' ? body.url : undefined,
                headers:
                  body.headers && typeof body.headers === 'object'
                    ? (body.headers as Record<string, string>)
                    : undefined,
              };
        const result = await testMcpServerConnection(currentWorkspaceRoot, target, {
          sandbox: harnessCfg?.sandbox,
        });
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (method === 'GET' && urlPath === '/api/chat/commands') {
        const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const providerName = resolveProviderName(
          parsedUrl.searchParams.get('provider') ?? undefined,
          harnessConfig?.provider
        );
        const sfEnabled = harnessConfig?.features?.salesforce ?? true;
        const agentforceEnabled = sfEnabled && (harnessConfig?.features?.agentforce ?? true);
        const disabledSkills = new Set(harnessConfig?.agents?.disabledSkills ?? []);
        const SF_ONLY_SKILLS = new Set([
          'agentforce-dx',
          'automation-flow-generate',
          'dx-code-analyzer-run',
          'experience-lwc-generate',
          'flows',
          'triggers',
        ]);

        const commands: Array<{
          command: string;
          description: string;
          template: string;
          category: 'core' | 'provider' | 'skill';
        }> = [
          { command: '/plan', description: 'Create a step-by-step implementation plan before editing', template: '/plan ', category: 'core' },
          { command: '/explain', description: 'Explain code, architecture, or #file', template: '/explain ', category: 'core' },
          { command: '/fix', description: 'Diagnose and fix a bug or failing test', template: '/fix ', category: 'core' },
          { command: '/test', description: 'Write or review unit tests', template: '/test ', category: 'core' },
          { command: '/review', description: 'Critical code review of #file or #git-diff', template: '/review ', category: 'core' },
          { command: '/mcp', description: 'Inspect or invoke connected MCP tools', template: '/mcp ', category: 'core' },
          { command: '/compact', description: 'Summarize & compact chat history to save context', template: '/compact', category: 'core' },
          ...(providerName === 'copilot'
            ? [
                {
                  command: '/copilot-sandbox',
                  description: 'Inspect Copilot CLI sandbox & allowed hosts/paths',
                  template: '/copilot-sandbox ',
                  category: 'provider' as const,
                },
              ]
            : [
                {
                  command: '/reasoning',
                  description: `Run with deeper ${providerName} reasoning`,
                  template: '/reasoning ',
                  category: 'provider' as const,
                },
              ]),
          { command: '/clear', description: 'Clear chat conversation', template: '/clear', category: 'core' },
          { command: '/help', description: 'Show available slash commands and # mentions', template: '/help', category: 'core' },
        ];

        const skills = await discoverSkills(currentWorkspaceRoot).catch(() => []);
        for (const skill of skills) {
          if (disabledSkills.has(skill.name)) continue;
          if (!sfEnabled && (SF_ONLY_SKILLS.has(skill.name) || skill.name.startsWith('platform-'))) continue;
          if (!agentforceEnabled && skill.name === 'agentforce-dx') continue;
          commands.push({
            command: `/skill:${skill.name}`,
            description: skill.description.slice(0, 90),
            template: `/skill:${skill.name} `,
            category: 'skill',
          });
        }

        // Dynamically discover Copilot / workspace prompt files (.github/prompts/*.prompt.md) when using copilot
        if (providerName === 'copilot') {
          const promptsDir = path.join(currentWorkspaceRoot, '.github', 'prompts');
          const promptFiles = await fs.readdir(promptsDir).catch(() => [] as string[]);
          for (const pf of promptFiles) {
            if (!pf.endsWith('.prompt.md')) continue;
            const slug = pf.replace(/\.prompt\.md$/i, '');
            commands.push({
              command: `/${slug}`,
              description: `Copilot prompt (.github/prompts/${pf})`,
              template: `/${slug} `,
              category: 'provider',
            });
          }
        }

        return sendJson(res, 200, { provider: providerName, commands });
      }

      if (method === 'GET' && urlPath === '/api/chat/files') {
        const q = (parsedUrl.searchParams.get('q') ?? '').trim().toLowerCase();
        const collected: string[] = [];
        const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.harness', '.vscode']);
        async function walk(dir: string, relBase: string): Promise<void> {
          if (collected.length >= 250) return;
          const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
          for (const ent of entries) {
            if (collected.length >= 250) return;
            if (SKIP_DIRS.has(ent.name)) continue;
            const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
            if (ent.isDirectory()) {
              await walk(path.join(dir, ent.name), rel);
            } else {
              if (!q || rel.toLowerCase().includes(q)) {
                collected.push(rel);
              }
            }
          }
        }
        await walk(currentWorkspaceRoot, '');
        return sendJson(res, 200, { files: collected.slice(0, 30) });
      }

      if (method === 'POST' && urlPath === '/api/chat/compact') {
        const body = await readJsonBody(req);
        const rawMessages = Array.isArray(body.messages) ? body.messages : [];
        if (rawMessages.length === 0) {
          return sendJson(res, 400, { error: 'messages array is required.' });
        }
        const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const resolvedProvider = resolveProviderName(options?.providerOverride, harnessConfig?.provider);
        const reqModel =
          typeof body.modelOverride === 'string' && body.modelOverride.trim()
            ? body.modelOverride.trim()
            : activeModelOverride;

        const transcript = rawMessages
          .filter(
            (m): m is { role: 'user' | 'assistant'; content: string } =>
              Boolean(m) &&
              typeof m === 'object' &&
              (m.role === 'user' || m.role === 'assistant') &&
              typeof m.content === 'string'
          )
          .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 4000)}`)
          .join('\n\n');

        const provider = createUnifiedLlmProvider({
          provider: resolvedProvider,
          modelOverride: reqModel,
          tierModels: harnessConfig?.models,
          maxAgentTurns: 1,
          sandbox: harnessConfig?.sandbox,
          workingDirectory: currentWorkspaceRoot,
        });

        try {
          const summary = await provider(
            [
              {
                role: 'system',
                content:
                  'Summarize the conversation below into a concise, factual checkpoint preserving key decisions, file paths, open tasks, and technical constraints.',
              },
              { role: 'user', content: transcript },
            ],
            [],
            'fast',
            { role: 'developer', workspaceRoot: currentWorkspaceRoot, sessionKey: 'general-chat-compact' }
          );
          return sendJson(res, 200, { summary });
        } catch (err: unknown) {
          return sendJson(res, 500, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (method === 'POST' && urlPath === '/api/chat') {
        const body = await readJsonBody(req);
        const rawMessages = Array.isArray(body.messages) ? body.messages : [];
        const mode = body.mode === 'ask' ? 'ask' : 'agent';
        const selectedAgent = normalizeAgentRole(body.agentRole);
        const contextTags = Array.isArray(body.contextTags)
          ? body.contextTags.filter((t): t is string => typeof t === 'string')
          : [];
        const attachedFiles = Array.isArray(body.attachedFiles)
          ? body.attachedFiles.filter(
              (f): f is { name: string; content: string } =>
                Boolean(f) &&
                typeof f === 'object' &&
                typeof (f as { name?: unknown }).name === 'string' &&
                typeof (f as { content?: unknown }).content === 'string'
            )
          : [];
        if (rawMessages.length === 0) {
          return sendJson(res, 400, { error: 'messages array is required.' });
        }

        const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        if (harnessConfig?.onePassword?.enabled) {
          await hydrateOnePasswordSecrets(harnessConfig.onePassword, currentWorkspaceRoot).catch(() => {});
        }

        const resolvedProvider = resolveProviderName(options?.providerOverride, harnessConfig?.provider);
        const reqModel =
          typeof body.modelOverride === 'string' && body.modelOverride.trim()
            ? body.modelOverride.trim()
            : activeModelOverride;

        const mcpManager = new McpClientManager(currentWorkspaceRoot, {
          sandbox: harnessConfig?.sandbox,
          timeoutMs: 8000,
        });
        let mcpTools: ReturnType<McpClientManager['getTools']> = [];
        try {
          mcpTools = await mcpManager.start().catch(() => []);
        } catch {
          mcpTools = [];
        }

        // Resolve #context tags from the latest message + explicit contextTags
        const lastUserMsg = [...rawMessages]
          .reverse()
          .find((m) => m && typeof m === 'object' && m.role === 'user');
        const lastText = String((lastUserMsg as { content?: unknown })?.content ?? '');
        const hashMatches = Array.from(lastText.matchAll(/#([A-Za-z0-9_./-]+)/g)).map((m) => m[1]);
        const allTags = Array.from(new Set([...contextTags, ...hashMatches]));

        const resolvedContextBlocks: string[] = [];
        for (const f of attachedFiles.slice(0, 8)) {
          resolvedContextBlocks.push(
            `[Attached File: ${f.name}]\n\`\`\`\n${f.content.slice(0, 14_000)}\n\`\`\``
          );
        }
        const skillMatches = Array.from(lastText.matchAll(/\/skill:([a-z0-9-]+)/gi)).map((m) => m[1]);
        for (const skillName of skillMatches.slice(0, 2)) {
          const skillContent = await loadSkillContent(currentWorkspaceRoot, skillName).catch(() => undefined);
          if (skillContent) {
            resolvedContextBlocks.push(
              `[/skill:${skillName}]\n${skillContent.slice(0, 12_000)}`
            );
          }
        }

        for (const tag of allTags.slice(0, 8)) {
          if (tag === 'git-diff') {
            const diffRes = await execLocalCommand('git', ['diff', '--stat'], currentWorkspaceRoot, 5000).catch(
              () => undefined
            );
            const statusRes = await execLocalCommand('git', ['status', '--short'], currentWorkspaceRoot, 5000).catch(
              () => undefined
            );
            resolvedContextBlocks.push(
              `[#git-diff]\nStatus:\n${statusRes?.stdout?.trim() || '(clean)'}\nDiff stat:\n${diffRes?.stdout?.trim() || '(no unstaged diff)'}`
            );
          } else if (tag === 'config') {
            resolvedContextBlocks.push(
              `[#config]\n${JSON.stringify({
                provider: harnessConfig?.provider,
                features: harnessConfig?.features,
                orgStrategy: harnessConfig?.orgStrategy,
                sandbox: harnessConfig?.sandbox?.mode,
              })}`
            );
          } else if (tag === 'mcp') {
            resolvedContextBlocks.push(
              `[#mcp]\nConnected MCP tools (${mcpTools.length}): ${mcpTools.map((t) => t.name).join(', ') || '(none)'}`
            );
          } else {
            const candidatePath = path.resolve(currentWorkspaceRoot, tag);
            if (candidatePath.startsWith(path.resolve(currentWorkspaceRoot))) {
              const content = await fs.readFile(candidatePath, 'utf-8').catch(() => undefined);
              if (content !== undefined) {
                resolvedContextBlocks.push(
                  `[#${tag}]\n\`\`\`\n${content.slice(0, 14_000)}\n\`\`\``
                );
              }
            }
          }
        }

        const READ_ONLY_TOOL_NAMES = new Set(['read_project_file', 'search_project_files', 'list_project_files']);
        const baseTools = createScopedTools(
          currentWorkspaceRoot,
          mode === 'agent' ? ['**/*'] : [],
          undefined,
          mode === 'agent' ? { allowCreateUnderPrefixes: ['.'] } : undefined
        ).filter((t) => mode === 'agent' || READ_ONLY_TOOL_NAMES.has(t.name));

        const toolsUsed: Array<{ name: string; ok: boolean }> = [];
        const allTools = [...baseTools, ...mcpTools].map((tool) => ({
          ...tool,
          execute: async (args: unknown) => {
            try {
              const result = await tool.execute(args);
              toolsUsed.push({ name: tool.name, ok: true });
              return result;
            } catch (err: unknown) {
              toolsUsed.push({ name: tool.name, ok: false });
              throw err;
            }
          },
        }));

        const sfEnabled = harnessConfig?.features?.salesforce ?? true;
        const agentRoleSection = selectedAgent
          ? `Active Agent Persona: ${selectedAgent} (respond and operate from this SDD role's perspective).`
          : '';
        const systemPrompt = [
          'You are the Billes Agent Harness AI Assistant.',
          `Workspace: ${currentWorkspaceRoot}`,
          `Mode: ${mode === 'agent' ? 'Agent (can read, search, and edit workspace files + call MCP tools)' : 'Ask (read-only workspace inspection + MCP tools)'}.`,
          agentRoleSection,
          sfEnabled
            ? 'Salesforce features are enabled in this workspace.'
            : 'Salesforce features are disabled; treat this as a general software/Git repository.',
          'Answer concisely and accurately. Use your tools to inspect files before answering questions about code. Support slash commands like /plan (outline a clear step-by-step plan without editing files yet), /explain, /fix, /test, /review, and /mcp naturally.',
          resolvedContextBlocks.length > 0
            ? `\nAttached #context:\n${resolvedContextBlocks.join('\n\n')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n');

        const chatMessages = [
          { role: 'system' as const, content: systemPrompt },
          ...rawMessages
            .filter(
              (m): m is { role: 'user' | 'assistant'; content: string } =>
                Boolean(m) &&
                typeof m === 'object' &&
                (m.role === 'user' || m.role === 'assistant') &&
                typeof m.content === 'string'
            )
            .slice(-24),
        ];

        let selectedModel = reqModel || resolvedProvider;
        const turnUsage = {
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          aiCredits: 0,
        };
        const provider = createUnifiedLlmProvider({
          provider: resolvedProvider,
          modelOverride: reqModel,
          tierModels: harnessConfig?.models,
          maxAgentTurns: 12,
          sandbox: harnessConfig?.sandbox,
          workingDirectory: currentWorkspaceRoot,
          onModelSelected: (info) => {
            selectedModel = info.model;
          },
          onUsage: (event) => {
            turnUsage.inputTokens += event.inputTokens ?? 0;
            turnUsage.cacheReadTokens += event.cacheReadTokens ?? 0;
            turnUsage.cacheWriteTokens += event.cacheWriteTokens ?? 0;
            turnUsage.outputTokens += event.outputTokens ?? 0;
            turnUsage.aiCredits += event.aiCredits ?? 0;
          },
        });

        try {
          const reply = await provider(chatMessages, allTools, 'standard', {
            role: selectedAgent ?? 'developer',
            workspaceRoot: currentWorkspaceRoot,
            sessionKey: 'general-chat',
          });
          return sendJson(res, 200, {
            reply,
            model: selectedModel,
            provider: resolvedProvider,
            toolsUsed,
            usage: turnUsage,
          });
        } catch (err: unknown) {
          return sendJson(res, 500, {
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          await mcpManager.close().catch(() => {});
        }
      }

      if (method === 'GET' && urlPath === '/api/routing/config') {
        const harnessCfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const config = await loadModelRoutingConfig(currentWorkspaceRoot, harnessCfg?.modelRoutingConfigPath);
        const live = parsedUrl.searchParams.get('live') !== 'false';
        const availableModels = await fetchAllAvailableModelsWithMetadata(harnessCfg, {
          queryLiveCopilot: live,
        });
        return sendJson(res, 200, { config, availableModels });
      }

      if (method === 'PUT' && urlPath === '/api/routing/config') {
        const body = await readJsonBody(req);
        const payload = body && typeof body === 'object' && 'config' in body ? body.config : body;
        const validation = validateModelRoutingConfigWithIssues(payload);
        if (!validation.success) {
          return sendJson(res, 400, {
            error: 'Invalid model routing configuration.',
            issues: validation.issues,
          });
        }
        const harnessCfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const saved = await saveModelRoutingConfig(
          currentWorkspaceRoot,
          validation.data,
          harnessCfg?.modelRoutingConfigPath
        );
        return sendJson(res, 200, { config: saved });
      }

      if (method === 'POST' && urlPath === '/api/routing/simulate') {
        const body = await readJsonBody(req);
        try {
          const harnessCfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
          const routingCfg =
            body.config !== undefined
              ? parseModelRoutingConfig(body.config, 'draftConfig')
              : await loadModelRoutingConfig(currentWorkspaceRoot, harnessCfg?.modelRoutingConfigPath);
          const profile = typeof body.profile === 'string' && body.profile.trim() ? body.profile.trim() : undefined;
          const router = new ModelRouter(routingCfg, { profile });
          const decision = router.resolve({
            role: typeof body.role === 'string' && body.role.trim() ? body.role.trim() : undefined,
            attemptNumber:
              typeof body.attemptNumber === 'number' && Number.isFinite(body.attemptNumber)
                ? body.attemptNumber
                : undefined,
            estimatedInputTokens:
              typeof body.estimatedTokens === 'number' && Number.isFinite(body.estimatedTokens)
                ? body.estimatedTokens
                : undefined,
            flowMode:
              body.flowMode === 'sdd' || body.flowMode === 'system-design' || body.flowMode === 'build-on-the-go'
                ? body.flowMode
                : undefined,
            complexity:
              body.complexity === 'low' || body.complexity === 'medium' || body.complexity === 'high'
                ? body.complexity
                : undefined,
            fileCount:
              typeof body.fileCount === 'number' && Number.isFinite(body.fileCount) ? body.fileCount : undefined,
          });
          return sendJson(res, 200, { decision });
        } catch (err: unknown) {
          return sendJson(res, 400, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (method === 'POST' && urlPath === '/api/sandbox/allowed-hosts') {
        const body = await readJsonBody(req);
        const allowedHosts = await saveAllowedHostsConfig(currentWorkspaceRoot, body.allowedHosts);
        const config = await loadHarnessConfig(currentWorkspaceRoot);
        return sendJson(res, 200, { allowedHosts, config });
      }

      if (method === 'POST' && (urlPath === '/api/sandbox/allowed-paths' || urlPath === '/api/sandbox/write-paths')) {
        const body = await readJsonBody(req);
        const readwritePaths = await saveWritePathsConfig(currentWorkspaceRoot, body.readwritePaths);
        const config = await loadHarnessConfig(currentWorkspaceRoot);
        return sendJson(res, 200, { readwritePaths, config });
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
          outputDir: path.join(currentWorkspaceRoot, '.harness', 'evals'),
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
        const resumeFrom =
          typeof body.resumeFrom === 'string' && body.resumeFrom.trim() ? body.resumeFrom.trim() : undefined;
        const featureRequest = String(body.featureRequest ?? '').trim();
        if (!featureRequest && !resumeSpecId) {
          return sendJson(res, 400, { error: 'featureRequest or resumeSpecId is required.' });
        }

        const attachedFiles = parseAttachedFiles(body.attachedFiles);
        let flowMode = body.flowMode !== undefined ? normalizeFlowMode(body.flowMode) : undefined;
        if (!flowMode && resumeSpecId) {
          const existing = await loadSpecSession(currentWorkspaceRoot, resumeSpecId).catch(() => undefined);
          flowMode = existing?.flowMode;
        }
        const agentRole = normalizeAgentRole(body.agentRole);
        const devOrg = typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined;
        const baseBranch =
          typeof body.baseBranch === 'string' && body.baseBranch.trim() ? body.baseBranch.trim() : undefined;
        const skipTests = Boolean(body.skipTests);

        isRunning = true;
        activeAbortController = new AbortController();
        sendJson(res, 202, { started: true });

        const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        if (harnessConfig?.onePassword?.enabled) {
          await hydrateOnePasswordSecrets(harnessConfig.onePassword, currentWorkspaceRoot).catch(() => {});
        }
        const { usageTracker, providerCallbacks } = createRunTelemetryWiring(harnessConfig, broadcast);

        const resolvedProvider = resolveProviderName(options?.providerOverride, harnessConfig?.provider);
        const reqModel =
          typeof body.modelOverride === 'string' && body.modelOverride.trim()
            ? body.modelOverride.trim()
            : activeModelOverride;
        const provider = createUnifiedLlmProvider({
          provider: resolvedProvider,
          modelOverride: reqModel,
          tierModels: harnessConfig?.models,
          maxAgentTurns: harnessConfig?.budgets?.maxAgentTurns,
          sandbox: harnessConfig?.sandbox,
          workingDirectory: currentWorkspaceRoot,
          signal: activeAbortController.signal,
          ...providerCallbacks,
        });

        if (activeAbortController.signal.aborted) {
          isRunning = false;
          activeAbortController = undefined;
          await provider.dispose().catch(() => {});
          broadcast({ type: 'run_finished', success: false, aborted: true });
          return;
        }

        const coordinated = launchCoordinatedRun(
          {
            workspaceRoot: currentWorkspaceRoot,
            featureRequest,
            flowMode,
            agentRole,
            resumeSpecId,
            resumeFrom,
            attachedFiles,
            devOrg,
            baseBranch,
            skipTests,
            harnessConfig,
            abortSignal: activeAbortController.signal,
            emitEvent: broadcast,
            completionDriver: provider,
            onFinished: async ({ activeRunSpecId, liveMoments }) => {
              isRunning = false;
              activeAdapter = undefined;
              activeAbortController = undefined;
              await provider.dispose();
              if (activeRunSpecId) {
                void runAsyncPostEvaluation(
                  currentWorkspaceRoot,
                  activeRunSpecId,
                  liveMoments,
                  resolvedProvider,
                  harnessConfig
                );
              }
            },
          },
          usageTracker
        );
        activeAdapter = coordinated.adapter;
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

      if (method === 'GET' && urlPath === '/api/checkpoints') {
        const specId = parsedUrl.searchParams.get('specId') ?? '';
        if (!specId) {
          return sendJson(res, 400, { error: 'specId query param is required.' });
        }
        const checkpoints = await listStepCheckpoints(currentWorkspaceRoot, specId).catch(() => []);
        return sendJson(res, 200, { checkpoints });
      }

      if (method === 'GET' && urlPath === '/api/rollback') {
        const snapshots = await listRollbackSnapshots(currentWorkspaceRoot).catch(() => []);
        return sendJson(res, 200, { snapshots });
      }

      if (method === 'POST' && urlPath === '/api/rollback') {
        const body = await readJsonBody(req);
        const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
        if (!runId) {
          return sendJson(res, 400, { error: 'runId is required.' });
        }
        const targetOrg = typeof body.targetOrg === 'string' && body.targetOrg.trim() ? body.targetOrg.trim() : undefined;
        const dryRun = Boolean(body.dryRun);
        const result = await executeRollbackSnapshot(currentWorkspaceRoot, runId, { targetOrg, dryRun });
        return sendJson(res, result.success ? 200 : 400, result);
      }

      if (method === 'POST' && urlPath === '/api/sandbox/conflicts') {
        const body = await readJsonBody(req);
        const specId = typeof body.specId === 'string' ? body.specId.trim() : '';
        const spec = specId ? await loadSpecSession(currentWorkspaceRoot, specId).catch(() => undefined) : undefined;
        const targetOrg =
          (typeof body.targetOrg === 'string' && body.targetOrg.trim() ? body.targetOrg.trim() : undefined) ??
          spec?.devOrg;
        const baselineHashes = spec?.baselineFileHashes ?? {};
        const files = spec?.retrievedFiles ?? Object.keys(baselineHashes);
        if (!targetOrg) {
          return sendJson(res, 400, { error: 'targetOrg (or specId with devOrg) is required.' });
        }
        const conflictResult = await checkSharedSandboxConflicts(
          currentWorkspaceRoot,
          targetOrg,
          files,
          baselineHashes
        );
        return sendJson(res, 200, conflictResult);
      }

      if (method === 'POST' && urlPath === '/api/improvements/eval-gate') {
        if (isRunning) {
          return sendJson(res, 409, { error: 'Another workflow or eval is already running.' });
        }
        const body = await readJsonBody(req);
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        const scenarioId =
          typeof body.scenarioId === 'string' && body.scenarioId.trim() ? body.scenarioId.trim() : undefined;
        const proposalsList = await listImprovementProposals(currentWorkspaceRoot);
        const proposal = proposalsList.find((p) => p.id === id);
        if (!proposal) {
          return sendJson(res, 404, { error: `Proposal "${id}" not found.` });
        }
        const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const resolvedProvider = resolveProviderName(options?.providerOverride, harnessConfig?.provider);
        isRunning = true;
        try {
          const evalGateResult = await runSkillEvalGate(currentWorkspaceRoot, proposal, {
            scenarioId,
            provider: resolvedProvider,
            modelOverride: activeModelOverride,
          });
          const updated = await updateImprovementProposalEvalGate(currentWorkspaceRoot, id, evalGateResult);
          const proposals = await listImprovementProposals(currentWorkspaceRoot);
          broadcast({ type: 'improvements_updated', proposals });
          return sendJson(res, 200, { updated, evalGateResult, proposals });
        } finally {
          isRunning = false;
        }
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
          (existing.targetType === 'skill' || existing.targetType === 'agent-prompt' || Boolean(existing.skillAction))
        ) {
          appliedSkill = await applyImprovementProposal(currentWorkspaceRoot, existing);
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
          broadcast({ type: 'status', message: 'Stopping workflow...', stageIndex: -1 });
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

  const listenPort = options?.port && options.port > 0 ? options.port : 0;
  await new Promise<void>((resolve) => server.listen(listenPort, '127.0.0.1', () => resolve()));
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
