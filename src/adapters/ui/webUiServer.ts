import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import { ROLE_POLICIES } from '../../config/agentPolicies';
import { loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { ContextWindowBreakdown } from '../../core/contextWindow';
import { getProjectDataDir } from '../../core/harnessPaths';
import { evaluateRunFriction } from '../../core/evaluationAgent';
import { collectFrictionFromSession } from '../../core/frictionCollector';
import {
  FrictionMoment,
  listImprovementProposals,
  updateImprovementProposalEvalGate,
} from '../../core/improvementStore';
import { runSkillEvalGate } from '../../core/skillEvalGate';
import { discoverSkills } from '../../core/skillLoader';
import {
  MAX_HTTP_BODY_BYTES,
  PayloadTooLargeError,
  extractAuthToken,
  readJsonBodyBounded,
  timingSafeEqualToken,
  validateLocalRequestOriginAndHost,
} from '../shared/httpSecurity';
import { dispatchSharedHarnessApi } from '../shared/harnessApiDispatcher';
import { createRunTelemetryWiring, launchCoordinatedRun } from '../shared/runSessionCoordinator';
import {
  AttachedContextFile,
  SpecSession,
  flowModeToFlowType,
  listSpecSessions,
  loadSpecSession,
  normalizeAgentRole,
  normalizeFlowMode,
} from '../../core/specStore';
import {
  UiTheme,
  getDefaultUiStatePath,
  loadSavedTheme,
  saveLastWorkspaceRoot,
  saveSavedTheme,
} from '../../core/uiStateStore';
import { WorkflowUsageSummary } from '../../core/usageTracker';
import { getEvalScenariosMeta, loadLatestEvalReport, runEvalSuite } from '../../evals/evalRunner';
import { EVAL_SCENARIOS } from '../../evals/scenarios';
import {
  ConfiguredProviderOption,
  createUnifiedLlmProvider,
  listAvailableModelsForProvider,
  listConfiguredProviders,
  resolveProviderName,
} from '../../providers/providerFactory';
import { getCurrentBranch, isGitRepo, listGitBranches } from '../../tools/gitTools';
import { SfOrgInfo, listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { openBrowserUrl, pickFolderNative } from '../../utils/nativeDesktop';
import { hydrateOnePasswordSecrets } from '../../utils/onePassword';
import { AgentActivityItem, GateRequestEvent, ModelUsageInfo, PackageStatusInfo, ToolActivityInfo, UiEvent } from './uiEvents';
import { getUiHtmlAsset } from './uiHtml';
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

import { applyGitHubReleaseUpdate, checkForGitHubReleaseUpdate } from '../../core/selfUpdater';

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return readJsonBodyBounded(req, MAX_HTTP_BODY_BYTES);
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

export class UiSnapshotState {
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
      case 'reasoning_activity':
        this.pushAgentActivity({
          id: ev.id,
          timestamp: ev.timestamp,
          role: ev.role,
          packageId: ev.packageId,
          kind: 'reasoning',
          status: ev.status,
          title: ev.status === 'running' ? 'Thinking...' : 'Reasoning',
          detail: ev.text,
        });
        break;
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
    let snapshotActiveSpec = this.activeSpec;
    if (this.activeSpec && this.rawFeed) {
      const { transcript: _omitted, ...rest } = this.activeSpec;
      snapshotActiveSpec = rest as SpecSession;
    }
    return {
      type: 'snapshot',
      isRunning,
      rawFeed: this.rawFeed,
      stageIndex: this.stageIndex,
      liveStatus: this.liveStatus,
      activeSpec: snapshotActiveSpec,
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
    authToken?: string;
  }
): Promise<{ url: string; authToken: string; close: () => void }> {
  let currentWorkspaceRoot = path.resolve(initialWorkspaceRoot);
  let activeModelOverride = options?.modelOverride;
  const authToken = options?.authToken?.trim() || crypto.randomBytes(24).toString('hex');
  const persistWorkspace = options?.persistWorkspace !== false;
  const stateFilePath = options?.stateFilePath ?? getDefaultUiStatePath();
  let activeTheme: UiTheme | undefined = await loadSavedTheme(stateFilePath).catch(() => undefined);
  const sseClients = new Set<http.ServerResponse>();
  const snapshot = new UiSnapshotState();

  let activeAdapter: WebUiHostAdapter | undefined;
  let activeAbortController: AbortController | undefined;
  let isRunning = false;
  let boundPort = options?.port && options.port > 0 ? options.port : 0;

  const broadcast = (event: UiEvent | Record<string, unknown>) => {
    snapshot.applyEvent(event as UiEvent);
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of Array.from(sseClients)) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      try {
        client.write(payload);
        if (client.writableEnded || client.destroyed) {
          sseClients.delete(client);
        }
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const makeOrgsRefreshedHandler = (targetRoot: string) =>
    options?.skipOrgLookup
      ? undefined
      : (orgs: SfOrgInfo[]) => {
          if (currentWorkspaceRoot === targetRoot) {
            broadcast({ type: 'orgs_updated', orgs });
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
      makeOrgsRefreshedHandler(currentWorkspaceRoot)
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
      if (harnessConfig?.selfHealing?.enabled === false || session.status === 'aborted') {
        broadcast({
          type: 'evaluation_finished',
          runId,
          createdCount: 0,
          skippedReason:
            harnessConfig?.selfHealing?.enabled === false
              ? 'Self-healing er slået fra.'
              : 'Kørslen blev afbrudt.',
        });
        return;
      }
      const report = collectFrictionFromSession(session, liveMoments, flowModeToFlowType(session.flowMode));
      if (report.moments.length === 0) {
        await evaluateRunFriction(workspaceRoot, report, async () => '{"proposals":[]}');
        broadcast({
          type: 'evaluation_finished',
          runId,
          createdCount: 0,
          skippedReason: 'Ingen friktion eller instruks-behov registreret i dette run.',
        });
        return;
      }
      const fastEvalModel =
        harnessConfig?.models?.fast?.trim() ||
        (providerName === 'copilot' ? 'gpt-4.1-mini' : undefined);
      evalProvider = createUnifiedLlmProvider({
        provider: providerName,
        modelOverride: fastEvalModel,
        tierModels: harnessConfig?.models,
        maxAgentTurns: 1,
        maxInlineToolResultChars: harnessConfig?.context?.maxInlineToolResultChars,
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

  const sharedApiCtx = {
    getWorkspaceRoot: () => currentWorkspaceRoot,
    getModelOverride: () => activeModelOverride,
    setModelOverride: (next: string | undefined) => {
      activeModelOverride = next;
    },
    providerOverride: options?.providerOverride,
    broadcast,
  };

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort || 80}`);
    const urlPath = parsedUrl.pathname;
    const method = req.method ?? 'GET';

    try {
      const originCheck = validateLocalRequestOriginAndHost(req, '127.0.0.1', boundPort);
      if (!originCheck.ok) {
        return sendJson(res, originCheck.status, { error: originCheck.error });
      }

      if (method === 'GET' && urlPath === '/') {
        const { html, etag } = getUiHtmlAsset('http', activeTheme, authToken);
        const ifNoneMatch = req.headers['if-none-match'];
        const matchesEtag =
          typeof ifNoneMatch === 'string' &&
          ifNoneMatch
            .split(',')
            .map((part) => part.trim())
            .some((tag) => tag === etag || tag === `W/${etag}` || tag === '*');
        if (matchesEtag) {
          res.writeHead(304, {
            'Cache-Control': 'no-cache',
            ETag: etag,
          });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
          ETag: etag,
        });
        res.end(html);
        return;
      }

      if (urlPath.startsWith('/api/')) {
        const providedToken = extractAuthToken(req, parsedUrl);
        if (!providedToken || !timingSafeEqualToken(providedToken, authToken)) {
          return sendJson(res, 401, { error: 'Unauthorized: missing or invalid auth token.' });
        }
      }

      // Delegate shared API endpoints (MCP, Routing, Chat, Specs, Config, Sandbox, Checkpoints, Rollback, Improvements)
      const hasBodyMethod = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
      const SHARED_PREFIXES = [
        '/api/specs',
        '/api/spec',
        '/api/config',
        '/api/sandbox/docker-check',
        '/api/sandbox/allowed-hosts',
        '/api/sandbox/allowed-paths',
        '/api/sandbox/write-paths',
        '/api/sandbox/conflicts',
        '/api/skills/content',
        '/api/models',
        '/api/onepassword/',
        '/api/mcp',
        '/api/routing/',
        '/api/chat',
        '/api/checkpoints',
        '/api/rollback',
        '/api/factory',
        '/api/eval/',
        '/api/heal',
      ];
      const isSharedRoute =
        SHARED_PREFIXES.some((prefix) => urlPath === prefix || urlPath.startsWith(prefix)) ||
        (urlPath === '/api/improvements' && (method === 'GET' || method === 'PATCH'));

      if (isSharedRoute) {
        const body = hasBodyMethod ? await readJsonBody(req) : {};
        const result = await dispatchSharedHarnessApi(method, req.url ?? urlPath, body, sharedApiCtx);
        if (result) {
          return sendJson(res, result.status, result.body);
        }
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
        if (parsedUrl.searchParams.get('refreshOrgs') === 'true') {
          cachedOrgsByWorkspace.delete(currentWorkspaceRoot);
        }
        const ctx = await buildWorkspaceContext(
          currentWorkspaceRoot,
          activeModelOverride,
          makeOrgsRefreshedHandler(currentWorkspaceRoot)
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

      if (method === 'GET' && urlPath === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const cleanupClient = () => sseClients.delete(res);
        req.on('close', cleanupClient);
        res.on('close', cleanupClient);
        res.on('error', cleanupClient);
        sseClients.add(res);
        try {
          res.write('\n');
          if (snapshot.hasContent(isRunning)) {
            res.write(`data: ${JSON.stringify(snapshot.toSnapshotEvent(isRunning))}\n\n`);
          }
        } catch {
          sseClients.delete(res);
        }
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
          outputDir: getProjectDataDir(currentWorkspaceRoot, 'evals'),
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

        try {
          const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
          if (harnessConfig?.onePassword?.enabled && !activeAbortController.signal.aborted) {
            await hydrateOnePasswordSecrets(harnessConfig.onePassword, currentWorkspaceRoot).catch(() => {});
          }
          if (activeAbortController.signal.aborted) {
            isRunning = false;
            activeAbortController = undefined;
            broadcast({ type: 'run_finished', success: false, aborted: true });
            return;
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
            maxParallelToolCalls: harnessConfig?.budgets?.maxParallelToolCalls,
            maxInlineToolResultChars: harnessConfig?.context?.maxInlineToolResultChars,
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
                const wasAborted = activeAbortController?.signal.aborted ?? false;
                isRunning = false;
                activeAdapter = undefined;
                activeAbortController = undefined;
                await Promise.race([
                  provider.dispose().catch(() => {}),
                  new Promise<void>((resolve) => setTimeout(resolve, wasAborted ? 2_500 : 10_000)),
                ]);
                if (activeRunSpecId && !wasAborted) {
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
        } catch (err: unknown) {
          isRunning = false;
          activeAdapter = undefined;
          activeAbortController = undefined;
          broadcast({
            type: 'run_finished',
            success: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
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

      if (method === 'POST' && urlPath === '/api/cancel') {
        if (isRunning && activeAbortController) {
          if (activeAbortController.signal.aborted) {
            // Second click while winding down: force-unlock UI state immediately
            activeAdapter?.cancelAllGates();
            isRunning = false;
            activeAdapter = undefined;
            activeAbortController = undefined;
            broadcast({
              type: 'run_finished',
              success: false,
              aborted: true,
              error: 'Workflow force-stopped by user.',
            });
            return sendJson(res, 200, { cancelling: true, forced: true });
          }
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
      if (err instanceof PayloadTooLargeError) {
        return sendJson(res, 413, { error: err.message });
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  const listenPort = options?.port && options.port > 0 ? options.port : 0;
  await new Promise<void>((resolve) => server.listen(listenPort, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 3000;
  boundPort = port;
  const url = `http://127.0.0.1:${port}`;

  if (options?.openBrowser !== false) {
    openBrowserUrl(url);
  }

  return {
    url,
    authToken,
    close: () => {
      activeAdapter?.cancelAllGates();
      for (const client of sseClients) client.end();
      sseClients.clear();
      server.close();
    },
  };
}
