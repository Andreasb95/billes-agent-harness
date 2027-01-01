import * as fs from 'node:fs/promises';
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
  LlmProviderName,
  loadHarnessConfig,
  saveAllowedHostsConfig,
  saveHarnessConfig,
  saveWritePathsConfig,
} from '../../config/schemas/qualityConfig';
import {
  getEvalScenariosMeta,
  loadLatestEvalReport,
  runEvalSuite,
  runWhatIfEvalReplay,
} from '../../evals/evalRunner';
import { runSelfHealingPass } from '../../self-healing';
import { ModelRouter } from '../../core/modelRouter';
import { checkDockerAvailability } from '../../core/dockerSandbox';
import { listStepCheckpoints } from '../../core/checkpointStore';
import { analyzeFeatureBlastRadius, formatBlastRadiusForPrompt } from '../../core/dependencyGraph';
import { evaluateRunFriction } from '../../core/evaluationAgent';
import { collectFrictionFromSession } from '../../core/frictionCollector';
import {
  ProposalStatus,
  listImprovementProposals,
  updateImprovementProposalEvalGate,
  updateImprovementProposalStatus,
} from '../../core/improvementStore';
import { QuarantineRecord, QuarantineStore } from '../../core/quarantineStore';
import {
  checkSharedSandboxConflicts,
  executeRollbackSnapshot,
  listRollbackSnapshots,
} from '../../core/rollbackSnapshot';
import { applyGitHubReleaseUpdate, checkForGitHubReleaseUpdate } from '../../core/selfUpdater';
import { runSkillEvalGate } from '../../core/skillEvalGate';
import { discoverSkills, listSkillResources, loadSkillContent } from '../../core/skillLoader';
import { ApplySkillResult, applyImprovementProposal } from '../../core/skillApplier';
import {
  deleteSpecSession,
  flowModeToFlowType,
  listSpecSessions,
  loadSpecSession,
  normalizeAgentRole,
} from '../../core/specStore';
import {
  cancelJob,
  deleteJob,
  enqueueJob,
  type FactoryJob,
  getInboxDir,
  getJob,
  ingestInboxSpecs,
  listJobs,
  readJobLog,
  retryJob,
} from '../../core/jobQueue';
import { getProjectDataDir } from '../../core/harnessPaths';
import { defaultFlowRegistry, loadWorkspaceFlows, registerBuiltinFlows } from '../../core/flows';
import { type WorkerPoolStatus } from '../../core/workerPool';
import { FactoryProcessController } from '../../workers/factoryProcessController';
import {
  createUnifiedLlmProvider,
  fetchAllAvailableModelsWithMetadata,
  listAvailableModelsForProvider,
  listConfiguredProviders,
  resolveProviderName,
} from '../../providers/providerFactory';
import {
  getCurrentBranch,
  isGitRepo,
  listGitBranches,
  listGitWorktrees,
  removeGitWorktree,
} from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import {
  ORG_ALIAS_REGEX,
  SfOrgInfo,
  fetchOrgLimits,
  listAuthenticatedOrgs,
} from '../../tools/sfOrgUtils';
import { execLocalCommand } from '../../utils/processRunner';
import {
  checkOnePasswordStatus,
  hydrateOnePasswordSecrets,
  resolveOnePasswordRef,
} from '../../utils/onePassword';

export interface HarnessApiResult {
  status: number;
  body: Record<string, unknown>;
}

export interface ActiveRunSummary {
  runId?: string;
  specId?: string;
  featureTitle?: string;
  featureRequest?: string;
  flowMode?: string;
  currentStage?: string;
  stageIndex?: number;
  statusMessage?: string;
  devOrg?: string;
  baseBranch?: string;
  startedAt: string;
  updatedAt: string;
  usageSummary?: Record<string, unknown>;
  packageStatuses?: Record<string, string>;
}

export interface HarnessApiContext {
  getWorkspaceRoot: () => string;
  getModelOverride: () => string | undefined;
  setModelOverride: (next: string | undefined) => void;
  providerOverride?: string;
  broadcast?: (event: Record<string, unknown>) => void;
  getActiveRunStatus?: () => ActiveRunSummary | null;
}

/**
 * Shared backend API handler used by both the HTTP Web UI server (`webUiServer.ts`)
 * and the VS Code Webview extension host (`extension.ts`).
 *
 * Returns `null` when the route is not handled here (e.g. HTTP-only SSE/static routes
 * or stateful run lifecycle routes like `/api/start`, `/api/cancel`, `/api/gate`).
 */
interface WarmChatSessionEntry {
  key: string;
  provider: ReturnType<typeof createUnifiedLlmProvider>;
  mcpManager: McpClientManager;
  mcpTools: ReturnType<McpClientManager['getTools']>;
  onUsageRef: { current?: (ev: { inputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; outputTokens?: number; aiCredits?: number }) => void };
  onModelRef: { current?: (model: string) => void };
  idleTimer?: NodeJS.Timeout;
}

const WARM_CHAT_TTL_MS = 10 * 60 * 1000;
const warmChatSessions = new Map<string, WarmChatSessionEntry>();
const factoryWorkerPools = new Map<string, FactoryProcessController>();
const cachedOrgsByWorkspace = new Map<string, SfOrgInfo[]>();

export async function stopFactoryWorker(workspaceRoot: string): Promise<void> {
  const pool = factoryWorkerPools.get(workspaceRoot);
  if (!pool) return;
  await pool.stop();
  factoryWorkerPools.delete(workspaceRoot);
}

function getFactoryWorkerStatus(workspaceRoot: string, processedCountFallback = 0): WorkerPoolStatus {
  const pool = factoryWorkerPools.get(workspaceRoot);
  return (
    pool?.getStatus() ?? {
      running: false,
      workerPoolId: 'idle',
      concurrency: 2,
      activeJobIds: [],
      processedCount: processedCountFallback,
    }
  );
}

async function ensureFactoryWorkerPoolRunning(
  workspaceRoot: string,
  ctx: HarnessApiContext,
  options?: { devOrg?: string; maxWorkers?: number }
): Promise<FactoryProcessController> {
  let pool = factoryWorkerPools.get(workspaceRoot);
  if (pool && pool.getStatus().running) {
    pool.wakeUp();
    return pool;
  }
  const cfg = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
  const concurrency =
    typeof options?.maxWorkers === 'number' && options.maxWorkers > 0
      ? options.maxWorkers
      : cfg?.factory?.concurrency ?? 8;
  pool = new FactoryProcessController({
    workspaceRoot,
    concurrency,
    autoScale: true,
    pollIntervalMs: cfg?.factory?.pollIntervalMs ?? 5000,
    defaultDevOrg: options?.devOrg,
    providerOverride: ctx.providerOverride,
    modelOverride: ctx.getModelOverride(),
    onJobUpdated: () => {
      void broadcastFactoryUpdated(workspaceRoot, ctx);
    },
    onStatusUpdated: (worker) => {
      void broadcastFactoryUpdated(workspaceRoot, ctx, undefined, worker);
    },
    onImprovementsUpdated: (proposals) => {
      ctx.broadcast?.({ type: 'improvements_updated', proposals });
    },
  });
  factoryWorkerPools.set(workspaceRoot, pool);
  pool.start();
  return pool;
}

async function broadcastFactoryUpdated(
  workspaceRoot: string,
  ctx: HarnessApiContext,
  jobsOverride?: FactoryJob[],
  workerOverride?: WorkerPoolStatus
): Promise<void> {
  if (!ctx.broadcast) return;
  const jobs = jobsOverride ?? (await listJobs(workspaceRoot).catch(() => []));
  const worker = workerOverride ?? getFactoryWorkerStatus(workspaceRoot);
  ctx.broadcast({ type: 'factory_updated', jobs, worker });
}

function disposeWarmChatEntry(key: string): void {
  const entry = warmChatSessions.get(key);
  if (!entry) return;
  warmChatSessions.delete(key);
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  void entry.provider.dispose().catch(() => {});
  void entry.mcpManager.close().catch(() => {});
}

function scheduleWarmChatEviction(entry: WarmChatSessionEntry): void {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => disposeWarmChatEntry(entry.key), WARM_CHAT_TTL_MS);
  entry.idleTimer.unref?.();
}

export async function dispatchSharedHarnessApi(
  method: string,
  endpoint: string,
  body: Record<string, unknown>,
  ctx: HarnessApiContext
): Promise<HarnessApiResult | null> {
  const parsedUrl = new URL(endpoint.startsWith('http') ? endpoint : endpoint, 'http://127.0.0.1');
  const urlPath = parsedUrl.pathname;
  const upperMethod = method.toUpperCase();
  const currentWorkspaceRoot = ctx.getWorkspaceRoot();

  if (upperMethod === 'GET' && urlPath === '/api/context') {
    const includeOrgs =
      parsedUrl.searchParams.get('includeOrgs') === 'true' ||
      parsedUrl.searchParams.get('refresh') === 'true';
    const [orgs, gitRepo, specs, hasSfdxProject, qualityConfig, latestEvalReport, improvements, availableSkills] =
      await Promise.all([
        includeOrgs
          ? listAuthenticatedOrgs(currentWorkspaceRoot)
              .then((fresh) => {
                cachedOrgsByWorkspace.set(currentWorkspaceRoot, fresh);
                return fresh;
              })
              .catch(() => cachedOrgsByWorkspace.get(currentWorkspaceRoot) ?? [])
          : Promise.resolve(cachedOrgsByWorkspace.get(currentWorkspaceRoot) ?? []),
        isGitRepo(currentWorkspaceRoot).catch(() => false),
        listSpecSessions(currentWorkspaceRoot).catch(() => []),
        fs
          .access(path.join(currentWorkspaceRoot, 'sfdx-project.json'))
          .then(() => true)
          .catch(() => false),
        loadHarnessConfig(currentWorkspaceRoot).catch(() => ({ reviewer: { qualityTools: [] } })),
        loadLatestEvalReport(currentWorkspaceRoot).catch(() => undefined),
        listImprovementProposals(currentWorkspaceRoot).catch(() => []),
        discoverSkills(currentWorkspaceRoot).catch(() => []),
      ]);

    const [branches, currentBranch] = gitRepo
      ? await Promise.all([
          listGitBranches(currentWorkspaceRoot).catch(() => []),
          getCurrentBranch(currentWorkspaceRoot).catch(() => undefined),
        ])
      : [[], undefined];

    const activeProvider = resolveProviderName(
      ctx.providerOverride,
      (qualityConfig as { provider?: LlmProviderName })?.provider
    );
    const availableProviders = listConfiguredProviders(
      qualityConfig as Parameters<typeof listConfiguredProviders>[0]
    );
    const availableModels = await listAvailableModelsForProvider(
      activeProvider,
      (qualityConfig as { models?: Parameters<typeof listAvailableModelsForProvider>[1] })?.models
    );

    const features =
      (qualityConfig as { features?: { salesforce?: boolean; agentforce?: boolean } })?.features ?? {
        salesforce: true,
        agentforce: true,
      };

    return {
      status: 200,
      body: {
        workspaceRoot: currentWorkspaceRoot,
        isSalesforceProject: hasSfdxProject,
        config: qualityConfig,
        qualityConfig,
        features,
        modelOverride: ctx.getModelOverride(),
        orgs,
        branches,
        currentBranch: currentBranch ?? null,
        specs,
        specsCount: specs.length,
        skills: availableSkills.map((s) => ({ name: s.name, description: s.description })),
        availableSkills,
        rolePolicies: ROLE_POLICIES,
        availableProviders,
        availableModels,
        evalScenarios: getEvalScenariosMeta(),
        latestEvalReport: latestEvalReport ?? null,
        improvements,
      },
    };
  }

  if (upperMethod === 'GET' && urlPath === '/api/orgs') {
    const refresh = parsedUrl.searchParams.get('refresh') === 'true';
    if (!refresh && cachedOrgsByWorkspace.has(currentWorkspaceRoot)) {
      return {
        status: 200,
        body: { orgs: cachedOrgsByWorkspace.get(currentWorkspaceRoot)!, cached: true },
      };
    }
    const orgs = await listAuthenticatedOrgs(currentWorkspaceRoot).catch(() => []);
    cachedOrgsByWorkspace.set(currentWorkspaceRoot, orgs);
    return { status: 200, body: { orgs, cached: false } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/orgs/limits') {
    const targetOrg = (parsedUrl.searchParams.get('targetOrg') ?? '').trim();
    if (!targetOrg || !ORG_ALIAS_REGEX.test(targetOrg)) {
      return { status: 400, body: { error: 'Valid targetOrg query parameter is required.' } };
    }
    const assessment = await fetchOrgLimits(targetOrg, currentWorkspaceRoot);
    return {
      status: 200,
      body: {
        targetOrg,
        limits: assessment.limits,
        warnings: assessment.warnings,
        critical: assessment.critical,
        ok: assessment.ok,
      },
    };
  }

  if (upperMethod === 'POST' && urlPath === '/api/blast-radius') {
    const rawHints = Array.isArray(body.hints)
      ? body.hints.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
      : typeof body.hints === 'string' && body.hints.trim()
        ? [body.hints.trim()]
        : [];
    if (rawHints.length === 0) {
      return { status: 400, body: { error: 'hints (non-empty string array) is required.' } };
    }
    const devOrg =
      typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined;
    const blastRadius = await analyzeFeatureBlastRadius(currentWorkspaceRoot, rawHints, devOrg);
    const formatted = formatBlastRadiusForPrompt(blastRadius);
    return {
      status: 200,
      body: {
        ...blastRadius,
        blastRadius,
        formatted,
      },
    };
  }

  if (upperMethod === 'GET' && urlPath === '/api/skills') {
    const skills = await discoverSkills(currentWorkspaceRoot).catch(() => []);
    return { status: 200, body: { skills } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/agents') {
    return { status: 200, body: { agents: ROLE_POLICIES, rolePolicies: ROLE_POLICIES } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/git/branches') {
    const repo = await isGitRepo(currentWorkspaceRoot).catch(() => false);
    const [currentBranch, branches] = repo
      ? await Promise.all([
          getCurrentBranch(currentWorkspaceRoot).catch(() => undefined),
          listGitBranches(currentWorkspaceRoot).catch(() => []),
        ])
      : [undefined, []];
    return {
      status: 200,
      body: {
        isGitRepo: repo,
        currentBranch: currentBranch ?? null,
        branches,
      },
    };
  }

  if (upperMethod === 'GET' && urlPath === '/api/git/worktrees') {
    const worktrees = await listGitWorktrees(currentWorkspaceRoot).catch(() => []);
    return { status: 200, body: { worktrees } };
  }

  if (upperMethod === 'DELETE' && urlPath === '/api/git/worktrees') {
    const targetPath = (
      parsedUrl.searchParams.get('path') ??
      (typeof body.path === 'string' ? body.path : '')
    ).trim();
    if (!targetPath) {
      return { status: 400, body: { error: 'path is required.' } };
    }
    const resolvedTarget = path.isAbsolute(targetPath)
      ? path.resolve(targetPath)
      : path.resolve(currentWorkspaceRoot, targetPath);
    if (resolvedTarget === path.resolve(currentWorkspaceRoot)) {
      return { status: 400, body: { error: 'Cannot remove the primary workspace root worktree.' } };
    }
    await removeGitWorktree(currentWorkspaceRoot, targetPath);
    const worktrees = await listGitWorktrees(currentWorkspaceRoot).catch(() => []);
    return { status: 200, body: { removed: true, path: targetPath, worktrees } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/quarantine') {
    const statusFilter = (parsedUrl.searchParams.get('status') ?? 'pending').trim().toLowerCase();
    const quarantineDir = getProjectDataDir(currentWorkspaceRoot, 'quarantine');
    const entries = await fs.readdir(quarantineDir).catch(() => [] as string[]);
    const allItems: QuarantineRecord[] = [];
    for (const file of entries) {
      if (!file.endsWith('.json')) continue;
      try {
        const raw = await fs.readFile(path.join(quarantineDir, file), 'utf-8');
        const parsed = JSON.parse(raw) as QuarantineRecord;
        if (parsed && typeof parsed.quarantine_id === 'string') {
          allItems.push(parsed);
        }
      } catch {
        // Ignore corrupt quarantine files
      }
    }
    allItems.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    const pendingCount = allItems.filter((item) => item.status === 'pending').length;
    const items =
      statusFilter === 'all'
        ? allItems
        : allItems.filter((item) => item.status === statusFilter);
    return { status: 200, body: { items, pendingCount } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/quarantine/release') {
    const quarantineId = (
      typeof body.quarantineId === 'string'
        ? body.quarantineId
        : typeof body.quarantine_id === 'string'
          ? body.quarantine_id
          : ''
    ).trim();
    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const patchedContent =
      typeof body.patchedContent === 'string'
        ? body.patchedContent
        : typeof body.patched_content === 'string'
          ? body.patched_content
          : undefined;
    if (!quarantineId) {
      return { status: 400, body: { error: 'quarantineId is required.' } };
    }
    if (action !== 'discard' && action !== 'patch' && action !== 'force') {
      return { status: 400, body: { error: 'action must be "discard", "patch", or "force".' } };
    }
    try {
      const store = new QuarantineStore();
      const result = await store.releaseQuarantine({
        workspaceRoot: currentWorkspaceRoot,
        quarantineId,
        action,
        patchedContent,
      });
      return { status: 200, body: result as unknown as Record<string, unknown> };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const status = /not found/i.test(message) ? 404 : 400;
      return { status, body: { error: message } };
    }
  }

  if (upperMethod === 'GET' && urlPath === '/api/update/check') {
    try {
      const status = await checkForGitHubReleaseUpdate();
      return { status: 200, body: status as unknown as Record<string, unknown> };
    } catch (err: unknown) {
      return { status: 500, body: { error: err instanceof Error ? err.message : String(err) } };
    }
  }

  if (upperMethod === 'POST' && urlPath === '/api/update/apply') {
    try {
      const result = await applyGitHubReleaseUpdate();
      return { status: 200, body: result as unknown as Record<string, unknown> };
    } catch (err: unknown) {
      return { status: 500, body: { error: err instanceof Error ? err.message : String(err) } };
    }
  }

  if (upperMethod === 'GET' && urlPath === '/api/monitoring') {
    const [jobs, specs] = await Promise.all([
      listJobs(currentWorkspaceRoot).catch(() => []),
      listSpecSessions(currentWorkspaceRoot).catch(() => []),
    ]);
    const worker = getFactoryWorkerStatus(currentWorkspaceRoot);
    const counts = {
      total: jobs.length,
      queued: 0,
      running: 0,
      prOpened: 0,
      draftPr: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
    };
    let factoryCostUsd = 0;
    for (const job of jobs) {
      if (typeof job.costUsd === 'number' && Number.isFinite(job.costUsd)) {
        factoryCostUsd += job.costUsd;
      }
      if (job.status === 'queued') counts.queued += 1;
      else if (job.status === 'running') counts.running += 1;
      else if (job.status === 'pr_opened') counts.prOpened += 1;
      else if (job.status === 'draft_pr') counts.draftPr += 1;
      else if (job.status === 'completed') counts.completed += 1;
      else if (job.status === 'failed') counts.failed += 1;
      else if (job.status === 'cancelled') counts.cancelled += 1;
    }

    const activeRun = ctx.getActiveRunStatus?.() ?? null;
    const runUsage = (activeRun?.usageSummary ?? {}) as Record<string, unknown>;
    return {
      status: 200,
      body: {
        workspaceRoot: currentWorkspaceRoot,
        generatedAt: new Date().toISOString(),
        activeRun,
        activeRuns: activeRun ? [activeRun] : [],
        worker,
        factory: {
          counts,
          activeJobs: jobs.filter((job) => job.status === 'running'),
          recentJobs: jobs.slice(0, 20),
        },
        specs: {
          total: specs.length,
          openCount: specs.filter((spec) => spec.status === 'open').length,
          completedCount: specs.filter((spec) => spec.status === 'completed').length,
          failedCount: specs.filter((spec) => spec.status === 'failed' || spec.status === 'aborted').length,
          recent: specs.slice(0, 15),
        },
        usage: {
          factoryCostUsd: Number(factoryCostUsd.toFixed(6)),
          activeRunInputTokens: Number(runUsage.totalInputTokens ?? 0),
          activeRunCacheReadTokens: Number(runUsage.totalCacheReadTokens ?? 0),
          activeRunCacheWriteTokens: Number(runUsage.totalCacheWriteTokens ?? 0),
          activeRunOutputTokens: Number(runUsage.totalOutputTokens ?? 0),
          activeRunAiCredits: Number(runUsage.totalAiCredits ?? 0),
          activeRunCalls: Number(runUsage.totalCalls ?? 0),
          activeRunToolCalls: Number(runUsage.totalToolCalls ?? 0),
        },
      },
    };
  }

  if (upperMethod === 'GET' && urlPath === '/api/specs') {
    const specs = await listSpecSessions(currentWorkspaceRoot).catch(() => []);
    return { status: 200, body: { specs } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/spec') {
    const specId = parsedUrl.searchParams.get('id') ?? '';
    const spec = await loadSpecSession(currentWorkspaceRoot, specId).catch(() => undefined);
    return { status: 200, body: { spec } };
  }

  if (upperMethod === 'DELETE' && urlPath === '/api/spec') {
    const specId = parsedUrl.searchParams.get('id') ?? String(body.id ?? '');
    const deleted = await deleteSpecSession(currentWorkspaceRoot, specId);
    const specs = await listSpecSessions(currentWorkspaceRoot).catch(() => []);
    ctx.broadcast?.({ type: 'specs_updated', specs });
    return { status: deleted ? 200 : 404, body: { deleted, specs } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/factory/jobs') {
    const jobs = await listJobs(currentWorkspaceRoot).catch(() => []);
    return {
      status: 200,
      body: {
        jobs,
        worker: getFactoryWorkerStatus(currentWorkspaceRoot),
      },
    };
  }

  if (upperMethod === 'POST' && urlPath === '/api/factory/jobs') {
    const featureRequest = typeof body.featureRequest === 'string' ? body.featureRequest.trim() : '';
    if (!featureRequest) {
      return { status: 400, body: { error: 'featureRequest is required.' } };
    }
    const job = await enqueueJob(currentWorkspaceRoot, {
      title: typeof body.title === 'string' ? body.title : undefined,
      featureRequest,
      baseBranch: typeof body.baseBranch === 'string' && body.baseBranch.trim() ? body.baseBranch.trim() : undefined,
      devOrg: typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined,
      priority: typeof body.priority === 'number' ? body.priority : 0,
      autoApproveSpec: body.autoApproveSpec !== false,
    });
    const jobs = await listJobs(currentWorkspaceRoot).catch(() => []);
    const devOrg = typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined;
    const maxWorkers =
      typeof body.maxWorkers === 'number' && body.maxWorkers > 0 ? body.maxWorkers : undefined;
    if (body.autoStart === true) {
      await ensureFactoryWorkerPoolRunning(currentWorkspaceRoot, ctx, { devOrg, maxWorkers });
    } else {
      factoryWorkerPools.get(currentWorkspaceRoot)?.wakeUp();
    }
    await broadcastFactoryUpdated(currentWorkspaceRoot, ctx, jobs);
    return { status: 200, body: { job, jobs } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/factory/jobs/ingest') {
    const cfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const devOrg = typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined;
    const ingested = await ingestInboxSpecs(currentWorkspaceRoot, {
      inboxDir: cfg?.factory?.inboxDir,
      baseBranch: cfg?.autonomy?.defaultBaseBranch,
      devOrg,
    });
    const jobs = await listJobs(currentWorkspaceRoot).catch(() => []);
    const maxWorkers =
      typeof body.maxWorkers === 'number' && body.maxWorkers > 0 ? body.maxWorkers : undefined;
    if (body.autoStart === true && ingested.length > 0) {
      await ensureFactoryWorkerPoolRunning(currentWorkspaceRoot, ctx, { devOrg, maxWorkers });
    } else {
      factoryWorkerPools.get(currentWorkspaceRoot)?.wakeUp();
    }
    await broadcastFactoryUpdated(currentWorkspaceRoot, ctx, jobs);
    return { status: 200, body: { ingested, jobs } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/factory/inbox/save') {
    const specId = typeof body.specId === 'string' ? body.specId.trim() : '';
    const rawTitle = typeof body.title === 'string' ? body.title.trim() : '';
    const rawMarkdown = typeof body.markdown === 'string' ? body.markdown.trim() : '';
    let finalTitle = rawTitle || 'Factory Spec';
    let finalContent = rawMarkdown;
    let fileSlug = 'spec';

    if (specId) {
      const spec = await loadSpecSession(currentWorkspaceRoot, specId).catch(() => undefined);
      if (!spec) {
        return { status: 404, body: { error: `Spec not found: ${specId}` } };
      }
      finalTitle = spec.featureTitle || finalTitle;
      fileSlug =
        (spec.featureTitle || spec.id)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 48) || 'spec';
      if (!finalContent) {
        const assistantReplies = (spec.chatMessages ?? [])
          .filter((m) => m.role === 'assistant' && m.content.trim())
          .map((m) => m.content.trim());
        const latestSpecBody =
          assistantReplies[assistantReplies.length - 1] ??
          (spec.brief ? JSON.stringify(spec.brief, null, 2) : '') ??
          spec.transcript?.trim() ??
          '';
        finalContent = [
          `# ${finalTitle}`,
          '',
          `## Original Request`,
          spec.featureRequest,
          ...(latestSpecBody ? ['', `## Approved Specification`, latestSpecBody] : []),
          '',
        ].join('\n');
      }
    } else if (!finalContent) {
      return { status: 400, body: { error: 'specId or markdown is required.' } };
    }

    const cfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const inboxDir = getInboxDir(currentWorkspaceRoot, cfg?.factory?.inboxDir);
    await fs.mkdir(inboxDir, { recursive: true });
    const suffix = specId ? `-${specId.replace(/[^a-zA-Z0-9_-]/g, '')}` : `-${Date.now()}`;
    const fileName = `${fileSlug}${suffix}.md`;
    const targetPath = path.join(inboxDir, fileName);
    await fs.writeFile(targetPath, finalContent, 'utf-8');
    const relPath = path.relative(currentWorkspaceRoot, targetPath).replace(/\\/g, '/');
    return { status: 200, body: { path: relPath, fileName } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/factory/jobs/action') {
    const action = typeof body.action === 'string' ? body.action : '';
    const jobId = typeof body.jobId === 'string' ? body.jobId : '';
    if (!jobId) return { status: 400, body: { error: 'jobId is required.' } };
    if (action === 'retry') {
      await retryJob(currentWorkspaceRoot, jobId);
      const devOrg = typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined;
      const maxWorkers =
        typeof body.maxWorkers === 'number' && body.maxWorkers > 0 ? body.maxWorkers : undefined;
      if (body.autoStart === true) {
        await ensureFactoryWorkerPoolRunning(currentWorkspaceRoot, ctx, { devOrg, maxWorkers });
      } else {
        factoryWorkerPools.get(currentWorkspaceRoot)?.wakeUp();
      }
    } else if (action === 'cancel') {
      factoryWorkerPools.get(currentWorkspaceRoot)?.abortJob(jobId);
      await cancelJob(currentWorkspaceRoot, jobId);
    } else if (action === 'delete') {
      factoryWorkerPools.get(currentWorkspaceRoot)?.abortJob(jobId);
      await deleteJob(currentWorkspaceRoot, jobId);
    } else {
      return { status: 400, body: { error: `Unknown job action: "${action}"` } };
    }
    const jobs = await listJobs(currentWorkspaceRoot).catch(() => []);
    await broadcastFactoryUpdated(currentWorkspaceRoot, ctx, jobs);
    return { status: 200, body: { jobs } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/factory/jobs/log') {
    const jobId = parsedUrl.searchParams.get('id') ?? '';
    const log = jobId ? await readJobLog(currentWorkspaceRoot, jobId) : '';
    return { status: 200, body: { log } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/factory/jobs/detail') {
    const jobId = parsedUrl.searchParams.get('id') ?? '';
    if (!jobId) {
      return { status: 400, body: { error: 'id is required.' } };
    }
    const job = await getJob(currentWorkspaceRoot, jobId);
    if (!job) {
      return { status: 404, body: { error: `Factory job not found: ${jobId}` } };
    }
    const [spec, log] = await Promise.all([
      job.specId ? loadSpecSession(currentWorkspaceRoot, job.specId).catch(() => undefined) : Promise.resolve(undefined),
      readJobLog(currentWorkspaceRoot, jobId).catch(() => ''),
    ]);
    return { status: 200, body: { job, spec, log } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/factory/worker') {
    const action = typeof body.action === 'string' ? body.action : '';
    let pool = factoryWorkerPools.get(currentWorkspaceRoot);
    if (action === 'start') {
      if (!pool || !pool.getStatus().running) {
        const cfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
        const rawConcurrency =
          typeof body.concurrency === 'number' && body.concurrency > 0 ? body.concurrency : undefined;
        const autoScale =
          typeof body.autoScale === 'boolean' ? body.autoScale : rawConcurrency === undefined;
        const concurrency = rawConcurrency ?? cfg?.factory?.concurrency ?? 8;
        const defaultDevOrg =
          typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined;
        pool = new FactoryProcessController({
          workspaceRoot: currentWorkspaceRoot,
          concurrency,
          autoScale,
          pollIntervalMs: cfg?.factory?.pollIntervalMs ?? 5000,
          defaultDevOrg,
          providerOverride: ctx.providerOverride,
          modelOverride: ctx.getModelOverride(),
          onJobUpdated: () => {
            void broadcastFactoryUpdated(currentWorkspaceRoot, ctx);
          },
          onStatusUpdated: (worker) => {
            void broadcastFactoryUpdated(currentWorkspaceRoot, ctx, undefined, worker);
          },
          onImprovementsUpdated: (proposals) => {
            ctx.broadcast?.({ type: 'improvements_updated', proposals });
          },
        });
        factoryWorkerPools.set(currentWorkspaceRoot, pool);
        pool.start();
      }
      const worker = pool.getStatus();
      await broadcastFactoryUpdated(currentWorkspaceRoot, ctx, undefined, worker);
      return { status: 200, body: { worker } };
    }
    if (action === 'stop') {
      const processedCount = pool?.getStatus().processedCount ?? 0;
      if (pool) {
        await pool.stop();
        factoryWorkerPools.delete(currentWorkspaceRoot);
      }
      const worker = getFactoryWorkerStatus(currentWorkspaceRoot, processedCount);
      await broadcastFactoryUpdated(currentWorkspaceRoot, ctx, undefined, worker);
      return {
        status: 200,
        body: { worker },
      };
    }
    return { status: 400, body: { error: `Unknown worker action: "${action}"` } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/flows') {
    registerBuiltinFlows();
    await loadWorkspaceFlows(currentWorkspaceRoot, defaultFlowRegistry).catch(() => []);
    const includeHidden = parsedUrl.searchParams.get('includeHidden') === 'true';
    return {
      status: 200,
      body: { flows: defaultFlowRegistry.list({ includeHidden }) },
    };
  }

  if (upperMethod === 'GET' && urlPath === '/api/config') {
    const config = await loadHarnessConfig(currentWorkspaceRoot).catch(() => ({ reviewer: { qualityTools: [] } }));
    return { status: 200, body: { config, modelOverride: ctx.getModelOverride() } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/config') {
    const saved = await saveHarnessConfig(currentWorkspaceRoot, body.config);
    const nextOverride =
      typeof body.modelOverride === 'string' && body.modelOverride.trim()
        ? body.modelOverride.trim()
        : undefined;
    ctx.setModelOverride(nextOverride);
    return { status: 200, body: { config: saved, modelOverride: nextOverride } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/sandbox/docker-check') {
    const status = await checkDockerAvailability();
    return { status: 200, body: status as unknown as Record<string, unknown> };
  }

  if (upperMethod === 'POST' && urlPath === '/api/sandbox/allowed-hosts') {
    const allowedHosts = await saveAllowedHostsConfig(currentWorkspaceRoot, body.allowedHosts);
    const config = await loadHarnessConfig(currentWorkspaceRoot);
    return { status: 200, body: { allowedHosts, config } };
  }

  if (upperMethod === 'POST' && (urlPath === '/api/sandbox/allowed-paths' || urlPath === '/api/sandbox/write-paths')) {
    const readwritePaths = await saveWritePathsConfig(currentWorkspaceRoot, body.readwritePaths);
    const config = await loadHarnessConfig(currentWorkspaceRoot);
    return { status: 200, body: { readwritePaths, config } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/skills/content') {
    const name = (parsedUrl.searchParams.get('name') ?? '').trim();
    const subFile = (parsedUrl.searchParams.get('file') ?? '').trim() || undefined;
    if (!name) {
      return { status: 400, body: { error: 'Missing "name" query parameter.' } };
    }
    try {
      const [content, resources] = await Promise.all([
        loadSkillContent(currentWorkspaceRoot, name, subFile),
        listSkillResources(currentWorkspaceRoot, name).catch(() => []),
      ]);
      return { status: 200, body: { name, file: subFile ?? 'SKILL.md', content, resources } };
    } catch (err: unknown) {
      return { status: 404, body: { error: err instanceof Error ? err.message : String(err) } };
    }
  }

  if (upperMethod === 'GET' && urlPath === '/api/models') {
    const config = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const reqProv = parsedUrl.searchParams.get('provider') ?? undefined;
    const prov = resolveProviderName(reqProv, config?.provider);
    const live = parsedUrl.searchParams.get('live') === 'true';
    const models = await listAvailableModelsForProvider(prov, config?.models, {
      queryLiveCopilot: live,
    });
    return { status: 200, body: { provider: prov, models } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/onepassword/status') {
    const status = await checkOnePasswordStatus(currentWorkspaceRoot);
    return { status: 200, body: status as unknown as Record<string, unknown> };
  }

  if (upperMethod === 'POST' && urlPath === '/api/onepassword/test') {
    const ref = String(body.ref ?? '').trim();
    const account = typeof body.account === 'string' && body.account.trim() ? body.account.trim() : undefined;
    const result = await resolveOnePasswordRef(ref, currentWorkspaceRoot, account);
    return {
      status: result.value ? 200 : 400,
      body: { ok: Boolean(result.value), error: result.error },
    };
  }

  if (upperMethod === 'GET' && urlPath === '/api/mcp') {
    const servers = await loadAllMcpServerConfigs(currentWorkspaceRoot, { interpolate: false });
    return { status: 200, body: { servers } };
  }

  if (upperMethod === 'PUT' && urlPath === '/api/mcp') {
    const name = String(body.name ?? '').trim();
    const transport = body.transport === 'http' ? 'http' : 'stdio';
    if (!name) {
      return { status: 400, body: { error: 'MCP server name is required.' } };
    }
    if (transport === 'http' && !String(body.url ?? '').trim()) {
      return { status: 400, body: { error: 'URL is required for HTTP/SSE MCP servers.' } };
    }
    if (transport === 'stdio' && !String(body.command ?? '').trim()) {
      return { status: 400, body: { error: 'Command is required for stdio MCP servers.' } };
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
    return { status: 200, body: { servers } };
  }

  if (upperMethod === 'DELETE' && urlPath === '/api/mcp') {
    const nameFromQuery = (parsedUrl.searchParams.get('name') ?? '').trim();
    const name = nameFromQuery || String(body.name ?? '').trim();
    if (!name) {
      return { status: 400, body: { error: 'MCP server name is required.' } };
    }
    const result = await deleteMcpServerConfig(currentWorkspaceRoot, name);
    return { status: result.deleted ? 200 : 404, body: result as unknown as Record<string, unknown> };
  }

  if (upperMethod === 'POST' && urlPath === '/api/mcp/test') {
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
            env: body.env && typeof body.env === 'object' ? (body.env as Record<string, string>) : undefined,
            url: typeof body.url === 'string' ? body.url : undefined,
            headers:
              body.headers && typeof body.headers === 'object'
                ? (body.headers as Record<string, string>)
                : undefined,
          };
    const result = await testMcpServerConnection(currentWorkspaceRoot, target, {
      sandbox: harnessCfg?.sandbox,
    });
    return { status: result.ok ? 200 : 400, body: result as unknown as Record<string, unknown> };
  }

  if (upperMethod === 'GET' && urlPath === '/api/routing/config') {
    const harnessCfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const config = await loadModelRoutingConfig(currentWorkspaceRoot, harnessCfg?.modelRoutingConfigPath);
    const live = parsedUrl.searchParams.get('live') !== 'false';
    const availableModels = await fetchAllAvailableModelsWithMetadata(harnessCfg, {
      queryLiveCopilot: live,
    });
    return { status: 200, body: { config, availableModels } };
  }

  if (upperMethod === 'PUT' && urlPath === '/api/routing/config') {
    const payload = body && typeof body === 'object' && 'config' in body ? body.config : body;
    const validation = validateModelRoutingConfigWithIssues(payload);
    if (!validation.success) {
      return {
        status: 400,
        body: {
          error: 'Invalid model routing configuration.',
          issues: validation.issues,
        },
      };
    }
    const harnessCfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const saved = await saveModelRoutingConfig(
      currentWorkspaceRoot,
      validation.data,
      harnessCfg?.modelRoutingConfigPath
    );
    return { status: 200, body: { config: saved } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/routing/simulate') {
    try {
      const harnessCfg = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
      const routingCfg =
        body.config !== undefined
          ? parseModelRoutingConfig(body.config, 'draftConfig')
          : await loadModelRoutingConfig(currentWorkspaceRoot, harnessCfg?.modelRoutingConfigPath);
      const profile = typeof body.profile === 'string' && body.profile.trim() ? body.profile.trim() : undefined;
      const router = new ModelRouter(routingCfg, { profile });
      const simRole = typeof body.role === 'string' && body.role.trim() ? body.role.trim() : undefined;
      const simRoleOverride =
        body.config === undefined && simRole ? harnessCfg?.models?.roles?.[simRole]?.trim() || undefined : undefined;
      const decision = router.resolve({
        role: simRole,
        explicitOverride: simRoleOverride,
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
      return { status: 200, body: { decision } };
    } catch (err: unknown) {
      return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
    }
  }

  if (upperMethod === 'GET' && urlPath === '/api/improvements') {
    const proposals = await listImprovementProposals(currentWorkspaceRoot);
    return { status: 200, body: { proposals } };
  }

  if (upperMethod === 'PATCH' && urlPath === '/api/improvements') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    const status = body.status as ProposalStatus | undefined;
    const rejectionNote = typeof body.rejectionNote === 'string' ? body.rejectionNote : undefined;
    if (!id || !status || !['new', 'accepted', 'rejected', 'implemented'].includes(status)) {
      return { status: 400, body: { error: 'Valid id and status are required.' } };
    }
    const existingList = await listImprovementProposals(currentWorkspaceRoot);
    const existing = existingList.find((p) => p.id === id);
    if (!existing) {
      return { status: 404, body: { error: `Proposal "${id}" not found.` } };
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
    ctx.broadcast?.({ type: 'improvements_updated', proposals });
    return { status: 200, body: { updated, appliedSkill, proposals } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/improvements/evaluate') {
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    if (!runId) {
      return { status: 400, body: { error: 'runId is required.' } };
    }
    const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const providerName = resolveProviderName(ctx.providerOverride, harnessConfig?.provider);
    ctx.broadcast?.({ type: 'evaluation_started', runId });
    let evalProvider: ReturnType<typeof createUnifiedLlmProvider> | undefined;
    try {
      const session = await loadSpecSession(currentWorkspaceRoot, runId);
      if (!session) {
        const skippedReason = `Spec session "${runId}" was not found.`;
        ctx.broadcast?.({ type: 'evaluation_finished', runId, createdCount: 0, skippedReason });
        return { status: 404, body: { error: skippedReason, runId, createdCount: 0, skippedReason } };
      }
      if (harnessConfig?.selfHealing?.enabled === false || session.status === 'aborted') {
        const skippedReason =
          harnessConfig?.selfHealing?.enabled === false
            ? 'Self-healing is disabled.'
            : 'Run was aborted.';
        ctx.broadcast?.({ type: 'evaluation_finished', runId, createdCount: 0, skippedReason });
        return { status: 200, body: { runId, createdCount: 0, skippedReason } };
      }
      const report = collectFrictionFromSession(session, [], flowModeToFlowType(session.flowMode));
      if (report.moments.length === 0) {
        await evaluateRunFriction(currentWorkspaceRoot, report, async () => '{"proposals":[]}');
        const skippedReason = 'No friction or instruction gaps recorded in this run.';
        ctx.broadcast?.({ type: 'evaluation_finished', runId, createdCount: 0, skippedReason });
        return { status: 200, body: { runId, createdCount: 0, skippedReason } };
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
        workingDirectory: currentWorkspaceRoot,
      });

      const result = await evaluateRunFriction(currentWorkspaceRoot, report, evalProvider);
      const proposals = await listImprovementProposals(currentWorkspaceRoot);
      if (result.createdProposals.length > 0) {
        ctx.broadcast?.({ type: 'improvements_updated', proposals });
      }
      ctx.broadcast?.({
        type: 'evaluation_finished',
        runId,
        createdCount: result.createdProposals.length,
        ...(result.skippedReason ? { skippedReason: result.skippedReason } : {}),
      });
      return {
        status: 200,
        body: {
          runId,
          createdCount: result.createdProposals.length,
          proposals,
          ...(result.skippedReason ? { skippedReason: result.skippedReason } : {}),
        },
      };
    } catch (err: unknown) {
      const error = err instanceof Error ? err.message : String(err);
      ctx.broadcast?.({ type: 'evaluation_finished', runId, createdCount: 0, error });
      return { status: 500, body: { error, runId, createdCount: 0 } };
    } finally {
      await evalProvider?.dispose().catch(() => {});
    }
  }

  if (upperMethod === 'POST' && urlPath === '/api/improvements/eval-gate') {
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) {
      return { status: 400, body: { error: 'id is required.' } };
    }
    const scenarioId =
      typeof body.scenarioId === 'string' && body.scenarioId.trim() ? body.scenarioId.trim() : undefined;
    const proposalsList = await listImprovementProposals(currentWorkspaceRoot);
    const proposal = proposalsList.find((p) => p.id === id);
    if (!proposal) {
      return { status: 404, body: { error: `Proposal "${id}" not found.` } };
    }
    const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const resolvedProvider = resolveProviderName(ctx.providerOverride, harnessConfig?.provider);
    try {
      const evalGateResult = await runSkillEvalGate(currentWorkspaceRoot, proposal, {
        scenarioId,
        provider: resolvedProvider,
        modelOverride: ctx.getModelOverride(),
      });
      const updated = await updateImprovementProposalEvalGate(currentWorkspaceRoot, id, evalGateResult);
      const proposals = await listImprovementProposals(currentWorkspaceRoot);
      ctx.broadcast?.({ type: 'improvements_updated', proposals });
      return { status: 200, body: { updated, evalGateResult, proposals } };
    } catch (err: unknown) {
      return { status: 500, body: { error: err instanceof Error ? err.message : String(err) } };
    }
  }

  if (upperMethod === 'GET' && urlPath === '/api/eval/scenarios') {
    return { status: 200, body: { scenarios: getEvalScenariosMeta() } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/eval/latest') {
    const report = await loadLatestEvalReport(currentWorkspaceRoot);
    return { status: 200, body: { report: report ?? null } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/eval/run') {
    const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const provider = resolveProviderName(
      typeof body.provider === 'string' ? body.provider : ctx.providerOverride,
      harnessConfig?.provider
    ) as LlmProviderName;
    const scenarioIds = Array.isArray(body.scenarioIds)
      ? body.scenarioIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : undefined;
    const modelOverride =
      typeof body.modelOverride === 'string' && body.modelOverride.trim()
        ? body.modelOverride.trim()
        : ctx.getModelOverride();
    const devOrg =
      typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined;
    const trialsRaw = typeof body.trials === 'number' ? body.trials : Number(body.trials ?? 1);
    const trials = Number.isFinite(trialsRaw) && trialsRaw >= 1 ? Math.floor(trialsRaw) : 1;
    const outputDir =
      typeof body.outputDir === 'string' && body.outputDir.trim()
        ? path.resolve(currentWorkspaceRoot, body.outputDir.trim())
        : getProjectDataDir(currentWorkspaceRoot, 'evals');

    try {
      const { report, jsonPath, markdownPath } = await runEvalSuite({
        scenarioIds,
        provider,
        modelOverride,
        devOrg,
        outputDir,
        trials,
        onProgress: (message) => ctx.broadcast?.({ type: 'eval_progress', message }),
      });
      ctx.broadcast?.({ type: 'eval_finished', success: true, markdownPath });
      return { status: 200, body: { report, jsonPath, markdownPath } };
    } catch (err: unknown) {
      const error = err instanceof Error ? err.message : String(err);
      ctx.broadcast?.({ type: 'eval_finished', success: false, error });
      return { status: 400, body: { error } };
    }
  }

  if (upperMethod === 'POST' && urlPath === '/api/eval/replay') {
    const recordingRaw = typeof body.recordingPath === 'string' ? body.recordingPath.trim() : '';
    if (!recordingRaw) {
      return { status: 400, body: { error: 'recordingPath is required.' } };
    }
    const recordingPath = path.isAbsolute(recordingRaw)
      ? recordingRaw
      : path.resolve(currentWorkspaceRoot, recordingRaw);
    const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const provider = resolveProviderName(
      typeof body.provider === 'string' ? body.provider : ctx.providerOverride,
      harnessConfig?.provider
    ) as LlmProviderName;
    const modelOverride =
      typeof body.modelOverride === 'string' && body.modelOverride.trim()
        ? body.modelOverride.trim()
        : ctx.getModelOverride();
    const overlaySkillsDir =
      typeof body.overlaySkillsDir === 'string' && body.overlaySkillsDir.trim()
        ? path.resolve(currentWorkspaceRoot, body.overlaySkillsDir.trim())
        : undefined;
    const offlineReplay = Boolean(body.offlineReplay);
    const trialsRaw = typeof body.trials === 'number' ? body.trials : Number(body.trials ?? 1);
    const trials = Number.isFinite(trialsRaw) && trialsRaw >= 1 ? Math.floor(trialsRaw) : 1;

    try {
      const result = await runWhatIfEvalReplay({
        recordingPath,
        provider,
        modelOverride,
        overlaySkillsDir,
        trials,
        offlineReplay,
        onProgress: (message) => ctx.broadcast?.({ type: 'eval_progress', message }),
      });
      ctx.broadcast?.({ type: 'eval_finished', success: true });
      return { status: 200, body: { ...result } };
    } catch (err: unknown) {
      const error = err instanceof Error ? err.message : String(err);
      ctx.broadcast?.({ type: 'eval_finished', success: false, error });
      return { status: 400, body: { error } };
    }
  }

  if (upperMethod === 'POST' && urlPath === '/api/heal') {
    const recordingRaw = typeof body.recordingPath === 'string' ? body.recordingPath.trim() : '';
    if (!recordingRaw) {
      return { status: 400, body: { error: 'recordingPath is required.' } };
    }
    const recordingPath = path.isAbsolute(recordingRaw)
      ? recordingRaw
      : path.resolve(currentWorkspaceRoot, recordingRaw);
    const minOccRaw =
      typeof body.minOccurrences === 'number'
        ? body.minOccurrences
        : body.minOccurrences !== undefined
          ? Number(body.minOccurrences)
          : undefined;
    const minOccurrences =
      minOccRaw !== undefined && Number.isFinite(minOccRaw) && minOccRaw >= 1
        ? Math.floor(minOccRaw)
        : undefined;
    const dryRun = Boolean(body.dryRun);

    try {
      const summary = await runSelfHealingPass({
        repoRoot: currentWorkspaceRoot,
        recordingPath,
        minOccurrences,
        dryRun,
        onProgress: (message) => ctx.broadcast?.({ type: 'heal_progress', message }),
      });
      return { status: 200, body: { ...summary } };
    } catch (err: unknown) {
      return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
    }
  }

  if (upperMethod === 'GET' && urlPath === '/api/checkpoints') {
    const specId = parsedUrl.searchParams.get('specId') ?? '';
    if (!specId) {
      return { status: 400, body: { error: 'specId query param is required.' } };
    }
    const checkpoints = await listStepCheckpoints(currentWorkspaceRoot, specId).catch(() => []);
    return { status: 200, body: { checkpoints } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/rollback') {
    const snapshots = await listRollbackSnapshots(currentWorkspaceRoot).catch(() => []);
    return { status: 200, body: { snapshots } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/rollback') {
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    if (!runId) {
      return { status: 400, body: { error: 'runId is required.' } };
    }
    const targetOrg =
      typeof body.targetOrg === 'string' && body.targetOrg.trim() ? body.targetOrg.trim() : undefined;
    const dryRun = Boolean(body.dryRun);
    const result = await executeRollbackSnapshot(currentWorkspaceRoot, runId, { targetOrg, dryRun });
    return {
      status: result.success ? 200 : 400,
      body: result as unknown as Record<string, unknown>,
    };
  }

  if (upperMethod === 'POST' && urlPath === '/api/sandbox/conflicts') {
    const specId = typeof body.specId === 'string' ? body.specId.trim() : '';
    const spec = specId ? await loadSpecSession(currentWorkspaceRoot, specId).catch(() => undefined) : undefined;
    const targetOrg =
      (typeof body.targetOrg === 'string' && body.targetOrg.trim() ? body.targetOrg.trim() : undefined) ??
      spec?.devOrg;
    const baselineHashes = spec?.baselineFileHashes ?? {};
    const files = spec?.retrievedFiles ?? Object.keys(baselineHashes);
    if (!targetOrg) {
      return { status: 400, body: { error: 'targetOrg (or specId with devOrg) is required.' } };
    }
    const conflictResult = await checkSharedSandboxConflicts(
      currentWorkspaceRoot,
      targetOrg,
      files,
      baselineHashes
    );
    return { status: 200, body: conflictResult as unknown as Record<string, unknown> };
  }

  if (upperMethod === 'GET' && urlPath === '/api/chat/commands') {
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

    return { status: 200, body: { provider: providerName, commands } };
  }

  if (upperMethod === 'GET' && urlPath === '/api/chat/files') {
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
        } else if (!q || rel.toLowerCase().includes(q)) {
          collected.push(rel);
        }
      }
    }
    await walk(currentWorkspaceRoot, '');
    return { status: 200, body: { files: collected.slice(0, 30) } };
  }

  if (upperMethod === 'POST' && urlPath === '/api/chat/compact') {
    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    if (rawMessages.length === 0) {
      return { status: 400, body: { error: 'messages array is required.' } };
    }
    const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    const resolvedProvider = resolveProviderName(ctx.providerOverride, harnessConfig?.provider);
    const reqModel =
      typeof body.modelOverride === 'string' && body.modelOverride.trim()
        ? body.modelOverride.trim()
        : ctx.getModelOverride();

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
      return { status: 200, body: { summary } };
    } catch (err: unknown) {
      return { status: 500, body: { error: err instanceof Error ? err.message : String(err) } };
    } finally {
      await provider.dispose().catch(() => {});
    }
  }

  if (upperMethod === 'POST' && urlPath === '/api/chat') {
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
      return { status: 400, body: { error: 'messages array is required.' } };
    }

    const harnessConfig = await loadHarnessConfig(currentWorkspaceRoot).catch(() => undefined);
    if (harnessConfig?.onePassword?.enabled) {
      await hydrateOnePasswordSecrets(harnessConfig.onePassword, currentWorkspaceRoot).catch(() => {});
    }

    const resolvedProvider = resolveProviderName(ctx.providerOverride, harnessConfig?.provider);
    const reqModel =
      typeof body.modelOverride === 'string' && body.modelOverride.trim()
        ? body.modelOverride.trim()
        : ctx.getModelOverride();

    const cacheKey = `${currentWorkspaceRoot}::${resolvedProvider}::${reqModel ?? ''}::${mode}::${selectedAgent ?? 'default'}`;
    let warmEntry = warmChatSessions.get(cacheKey);
    if (!warmEntry) {
      // Keep cache small (max 3 warm chat entries)
      if (warmChatSessions.size >= 3) {
        const oldestKey = warmChatSessions.keys().next().value;
        if (oldestKey) disposeWarmChatEntry(oldestKey);
      }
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

      const onUsageRef: WarmChatSessionEntry['onUsageRef'] = {};
      const onModelRef: WarmChatSessionEntry['onModelRef'] = {};
      const provider = createUnifiedLlmProvider({
        provider: resolvedProvider,
        modelOverride: reqModel,
        tierModels: harnessConfig?.models,
        maxAgentTurns: harnessConfig?.budgets?.maxAgentTurns ?? 12,
        maxParallelToolCalls: harnessConfig?.budgets?.maxParallelToolCalls,
        maxInlineToolResultChars: harnessConfig?.context?.maxInlineToolResultChars,
        sandbox: harnessConfig?.sandbox,
        workingDirectory: currentWorkspaceRoot,
        onModelSelected: (info) => {
          onModelRef.current?.(info.model);
        },
        onUsage: (event) => {
          onUsageRef.current?.(event);
        },
      });
      warmEntry = {
        key: cacheKey,
        provider,
        mcpManager,
        mcpTools,
        onUsageRef,
        onModelRef,
      };
      warmChatSessions.set(cacheKey, warmEntry);
    }
    const mcpTools = warmEntry.mcpTools;

    const lastUserMsg = [...rawMessages]
      .reverse()
      .find((m) => m && typeof m === 'object' && m.role === 'user');
    const lastText = String((lastUserMsg as { content?: unknown })?.content ?? '');
    const hashMatches = Array.from(lastText.matchAll(/#([A-Za-z0-9_./-]+)/g)).map((m) => m[1]);
    const allTags = Array.from(new Set([...contextTags, ...hashMatches]));

    const resolvedContextBlocks: string[] = [];
    for (const f of attachedFiles.slice(0, 8)) {
      resolvedContextBlocks.push(`[Attached File: ${f.name}]\n\`\`\`\n${f.content.slice(0, 14_000)}\n\`\`\``);
    }
    const skillMatches = Array.from(lastText.matchAll(/\/skill:([a-z0-9-]+)/gi)).map((m) => m[1]);
    for (const skillName of skillMatches.slice(0, 2)) {
      const skillContent = await loadSkillContent(currentWorkspaceRoot, skillName).catch(() => undefined);
      if (skillContent) {
        resolvedContextBlocks.push(`[/skill:${skillName}]\n${skillContent.slice(0, 12_000)}`);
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
            resolvedContextBlocks.push(`[#${tag}]\n\`\`\`\n${content.slice(0, 14_000)}\n\`\`\``);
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
    // Keep systemPrompt static across turns so server-side prompt cache stays warm
    const systemPrompt = [
      "You are the Bille's Agent Harness AI Assistant.",
      `Workspace: ${currentWorkspaceRoot}`,
      `Mode: ${mode === 'agent' ? 'Agent (can read, search, and edit workspace files + call MCP tools)' : 'Ask (read-only workspace inspection + MCP tools)'}.`,
      agentRoleSection,
      sfEnabled
        ? 'Salesforce features are enabled in this workspace.'
        : 'Salesforce features are disabled; treat this as a general software/Git repository.',
      'Answer concisely and accurately. Use your tools to inspect files before answering questions about code. Support slash commands like /plan (outline a clear step-by-step plan without editing files yet), /explain, /fix, /test, /review, and /mcp naturally.',
    ]
      .filter(Boolean)
      .join('\n');

    const historySlice = rawMessages
      .filter(
        (m): m is { role: 'user' | 'assistant'; content: string } =>
          Boolean(m) &&
          typeof m === 'object' &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string'
      )
      .slice(-24)
      .map((m) => ({ role: m.role, content: m.content }));

    if (resolvedContextBlocks.length > 0 && historySlice.length > 0) {
      const lastIdx = historySlice.length - 1;
      if (historySlice[lastIdx].role === 'user') {
        historySlice[lastIdx] = {
          role: 'user',
          content: `${historySlice[lastIdx].content}\n\nAttached #context:\n${resolvedContextBlocks.join('\n\n')}`,
        };
      }
    }

    const chatMessages = [{ role: 'system' as const, content: systemPrompt }, ...historySlice];

    let selectedModel = reqModel || resolvedProvider;
    const turnUsage = {
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      aiCredits: 0,
    };
    warmEntry.onModelRef.current = (model) => {
      selectedModel = model;
    };
    warmEntry.onUsageRef.current = (event) => {
      turnUsage.inputTokens += event.inputTokens ?? 0;
      turnUsage.cacheReadTokens += event.cacheReadTokens ?? 0;
      turnUsage.cacheWriteTokens += event.cacheWriteTokens ?? 0;
      turnUsage.outputTokens += event.outputTokens ?? 0;
      turnUsage.aiCredits += event.aiCredits ?? 0;
    };

    try {
      const reply = await warmEntry.provider(chatMessages, allTools, 'standard', {
        role: selectedAgent ?? 'developer',
        workspaceRoot: currentWorkspaceRoot,
        sessionKey: `general-chat-${cacheKey}`,
      });
      scheduleWarmChatEviction(warmEntry);
      return {
        status: 200,
        body: {
          reply,
          model: selectedModel,
          provider: resolvedProvider,
          toolsUsed,
          usage: turnUsage,
        },
      };
    } catch (err: unknown) {
      disposeWarmChatEntry(cacheKey);
      return { status: 500, body: { error: err instanceof Error ? err.message : String(err) } };
    } finally {
      warmEntry.onModelRef.current = undefined;
      warmEntry.onUsageRef.current = undefined;
    }
  }

  return null;
}
