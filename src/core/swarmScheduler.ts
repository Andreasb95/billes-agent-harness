import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ResolvedRolePolicy,
  isToolAllowed,
  resolveEffectiveTier,
  resolveRolePolicy,
} from '../config/agentPolicies';
import { ArchitectBrief } from '../config/schemas/architectBrief';
import { formatDesignDecisionsSection } from '../config/schemas/designDecisions';
import {
  DeveloperHandover,
  DeveloperHandoverSchema,
  verifyDeveloperHandover,
} from '../config/schemas/developerHandover';
import {
  CopilotSandboxConfig,
  HarnessConfig,
  OrgEnvironmentMode,
  loadHarnessConfig,
} from '../config/schemas/qualityConfig';
import { SwarmPlan, TestPackage, WorkPackage } from '../config/schemas/swarmPlan';
import { TesterReport, TesterReportSchema } from '../config/schemas/testerReport';
import { wrapToolsWithBudget } from '../providers/llmDecorators';
import { createGitWorktree, isGitRepo, removeGitWorktree } from '../tools/gitTools';
import { createLwcBrowserVerifyTool } from '../tools/lwcBrowserVerifyTool';
import { createLwcJestTool } from '../tools/lwcJestTool';
import { createFastApplyHandler, createScopedTools, SharedSandboxWriteGuard } from '../tools/scopedFileTools';
import { createSfCliTool } from '../tools/sfCliTool';
import { createWorkspaceCommandTool } from '../tools/workspaceCommandTool';
import type { WorkspaceCommandsConfig } from '../config/schemas/qualityConfig';
import { toCompactPromptSchemaJson } from '../utils/processRunner';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';
import { getRoleScopedFingerprint } from './codebaseFingerprint';
import { runLocalMetadataPreflightGate } from './gates/localMetadataPreflightGate';
import { runSalesforceValidationGate } from './gates/salesforceValidationGate';
import { IdeHostAdapter, ToolDefinition } from './hostAdapter';
import { createLoadReferenceTool, loadRoleReferences } from './referenceLoader';
import {
  buildSalesforceScopePromptInstruction,
  type SalesforceScope,
} from './salesforceScope';
import { discoverSkills, indexRoleSkills } from './skillLoader';
import { generateValidatedJson } from './stages/pipelineHelpers';
import { PipelineAbortedError, assertNotAborted, wrapToolsWithTelemetry } from './telemetry';

export interface DeveloperWorktreeResult {
  packageId: string;
  worktreeRoot: string;
  isGitWorktree: boolean;
  writtenFiles: string[];
  cleanup: () => Promise<void>;
}

export interface SwarmPartialFailureDetails {
  failedPackageId?: string;
  cause: unknown;
  completedHandovers?: DeveloperHandover[];
  completedReports?: TesterReport[];
  completedWorkedFiles?: Map<string, Set<string>>;
}

export class SwarmPartialFailureError extends Error {
  public readonly failedPackageId?: string;
  public readonly cause: unknown;
  public readonly completedHandovers?: DeveloperHandover[];
  public readonly completedReports?: TesterReport[];
  public readonly completedWorkedFiles?: Map<string, Set<string>>;

  constructor(details: SwarmPartialFailureDetails, message?: string) {
    const causeMsg = details.cause instanceof Error ? details.cause.message : String(details.cause);
    const prefix = details.failedPackageId
      ? `Swarm package "${details.failedPackageId}" failed: `
      : 'Swarm execution failed: ';
    super(message ?? `${prefix}${causeMsg}`, { cause: details.cause });
    this.name = 'SwarmPartialFailureError';
    this.failedPackageId = details.failedPackageId;
    this.cause = details.cause;
    this.completedHandovers = details.completedHandovers;
    this.completedReports = details.completedReports;
    this.completedWorkedFiles = details.completedWorkedFiles;
  }
}

type SwarmTaskOutcome =
  | { ok: true; packageId: string }
  | { ok: false; packageId: string; error: unknown };

function findAbortError(
  primaryError: unknown,
  settledRest: PromiseSettledResult<SwarmTaskOutcome>[]
): PipelineAbortedError | undefined {
  if (primaryError instanceof PipelineAbortedError) {
    return primaryError;
  }
  for (const res of settledRest) {
    if (res.status === 'fulfilled' && !res.value.ok && res.value.error instanceof PipelineAbortedError) {
      return res.value.error;
    }
    if (res.status === 'rejected' && res.reason instanceof PipelineAbortedError) {
      return res.reason;
    }
  }
  return undefined;
}

function cloneWorkedFilesMap(map: Map<string, Set<string>>): Map<string, Set<string>> {
  const copy = new Map<string, Set<string>>();
  for (const [pkgId, files] of map.entries()) {
    copy.set(pkgId, new Set(files));
  }
  return copy;
}

export interface DeveloperSwarmOptions {
  devOrg?: string;
  retrievedFiles: Set<string>;
  createdFiles?: Set<string>;
  workedFilesByPackage?: Map<string, Set<string>>;
  priorSummaries?: Map<string, string>;
  feedbackByPackage?: Map<string, string[]>;
  handovers?: DeveloperHandover[];
  handoverWarnings?: string[];
  maxToolCallsPerAgent?: number;
  maxConcurrency?: number;
  cycle?: number;
  maxJsonAttempts?: number;
  projectFingerprint?: string;
  attachedSection?: string;
  sandbox?: CopilotSandboxConfig;
  workspaceCommands?: WorkspaceCommandsConfig;
  harnessConfig?: HarnessConfig;
  flowId?: string;
  orgStrategy?: OrgEnvironmentMode;
  features?: { salesforce?: boolean; agentforce?: boolean };
  salesforceScope?: SalesforceScope;
  /** Enable fast_apply_file LLM-merge tool (disabled by default to avoid extra LLM sessions). */
  fastApplyEnabled?: boolean;
  /** Run each developer package in its own isolated git worktree / temp workspace for Coordinator merge. */
  usePackageWorktrees?: boolean;
  /** Populated with each developer package's isolated worktree & written files when `usePackageWorktrees` is true. */
  worktreeResults?: DeveloperWorktreeResult[];
  /** Optional Best-of-N candidate count (for complexity === 'high' WorkPackages). */
  bestOfN?: number;
  /** Optional deterministic candidate scorer hook used in Best-of-N selection / tests. */
  candidateEvaluator?: (params: {
    candidateIndex: number;
    candidateWorkspace: string;
    pkg: WorkPackage;
    filesWritten: string[];
    handover: DeveloperHandover;
  }) => Promise<number>;
}

export interface TesterSwarmOptions {
  devOrg?: string;
  retrievedFiles: Set<string>;
  createdFiles?: Set<string>;
  developerWorkedFilesByPackage?: Map<string, Set<string>>;
  developerSummaries: Map<string, string>;
  feedbackByPackage?: Map<string, string[]>;
  maxToolCallsPerAgent?: number;
  maxConcurrency?: number;
  cycle?: number;
  maxJsonAttempts?: number;
  projectFingerprint?: string;
  attachedSection?: string;
  sandbox?: CopilotSandboxConfig;
  workspaceCommands?: WorkspaceCommandsConfig;
  harnessConfig?: HarnessConfig;
  flowId?: string;
  orgStrategy?: OrgEnvironmentMode;
  features?: { salesforce?: boolean; agentforce?: boolean };
  salesforceScope?: SalesforceScope;
  /** Enable fast_apply_file LLM-merge tool (disabled by default to avoid extra LLM sessions). */
  fastApplyEnabled?: boolean;
  /** Optional Best-of-N candidate count (for complexity === 'high' WorkPackages). */
  bestOfN?: number;
  /** Optional deterministic candidate scorer hook used in Best-of-N selection / tests. */
  candidateEvaluator?: (params: {
    candidateIndex: number;
    candidateWorkspace: string;
    pkg: WorkPackage;
    filesWritten: string[];
    handover: DeveloperHandover;
  }) => Promise<number>;
}

const SPECIALTY_DEFAULT_SKILLS: Record<WorkPackage['specialty'], string[]> = {
  'apex-backend': ['platform-apex-generate'],
  'apex-trigger': ['triggers', 'platform-apex-generate'],
  'salesforce-flow': ['flows'],
  'lwc-frontend': ['experience-lwc-generate'],
  'metadata-config': [
    'platform-permission-set-generate',
    'platform-custom-field-generate',
    'platform-validation-rule-generate',
  ],
  'agentforce-ai': ['agentforce-dx', 'platform-apex-generate'],
};

function emitInitialPackageStatuses(
  adapter: IdeHostAdapter,
  kind: 'developer' | 'tester',
  packages: Array<{ id: string; title: string; specialty?: string }>,
  cycle: number
): void {
  for (const pkg of packages) {
    adapter.onPackageStatus?.({
      packageId: pkg.id,
      kind,
      title: pkg.title,
      specialty: pkg.specialty ?? 'apex-test',
      status: 'pending',
      cycle,
    });
    adapter.lifecycle?.emitAgentUpdate({
      run_id: adapter.runId,
      agent_id: pkg.id,
      role: kind,
      status: 'spawning',
      detail: `${pkg.title} (cycle ${cycle})`,
    });
  }
}

async function buildPackageTools(params: {
  adapter: IdeHostAdapter;
  role: 'developer' | 'tester';
  policy: ResolvedRolePolicy;
  packageId: string;
  allowedFiles: string[];
  reservedFiles: string[];
  writtenFiles: Set<string>;
  extraValidateFiles?: string[];
  defaultTestClasses?: string[];
  createdFiles?: Set<string>;
  devOrg?: string;
  retrievedFiles: Set<string>;
  packagePrefixes?: string[];
  maxToolCallsPerAgent?: number;
  sandbox?: CopilotSandboxConfig;
  workspaceCommands?: WorkspaceCommandsConfig;
  harnessConfig?: HarnessConfig;
  flowId?: string;
  orgStrategy?: OrgEnvironmentMode;
  features?: { salesforce?: boolean; agentforce?: boolean };
  salesforceScope?: SalesforceScope;
  fastApplyEnabled?: boolean;
}): Promise<ToolDefinition[]> {
  const {
    adapter,
    role,
    policy,
    packageId,
    allowedFiles,
    reservedFiles,
    writtenFiles,
    extraValidateFiles,
    createdFiles,
    devOrg,
    retrievedFiles,
    packagePrefixes,
    maxToolCallsPerAgent,
  } = params;
  const sandboxGuard: SharedSandboxWriteGuard = {
    requireRetrieveBeforeModify: Boolean(devOrg) && (params.orgStrategy ?? 'shared-sandbox') === 'shared-sandbox',
    retrievedFiles,
  };

  const validateFiles = new Set<string>(writtenFiles);
  for (const f of extraValidateFiles ?? []) {
    validateFiles.add(f);
  }

  const loadedReferences = new Set<string>(policy.inlineReferences ?? []);
  const loadedSkills = new Set<string>();
  const availableFlowSkills =
    role === 'developer'
      ? (await discoverSkills(adapter.workspaceRoot).catch(() => []))
          .map((s) => s.name)
          .filter((name) => name === 'flows' || name === 'automation-flow-generate')
      : [];
  const flowWritePrerequisites =
    role === 'developer' && availableFlowSkills.length > 0
      ? {
          extensions: ['.flow-meta.xml'],
          requiredAnySkill: availableFlowSkills,
          loadedReferences,
          loadedSkills,
        }
      : undefined;

  const tools: ToolDefinition[] = [
    ...createScopedTools(adapter.workspaceRoot, allowedFiles, sandboxGuard, {
      fileBackend: adapter.fileBackend,
      allowCreateUnderPrefixes: packagePrefixes && packagePrefixes.length > 0 ? packagePrefixes : ['force-app/'],
      reservedFiles,
      createdFiles,
      writtenFiles,
      forbidTestClasses: role === 'developer',
      forbidDeprecatedTestPatterns: role === 'tester',
      salesforceScope: params.salesforceScope,
      writePrerequisites: flowWritePrerequisites,
      fastApplyFn: Boolean(params.fastApplyEnabled) ? createFastApplyHandler(adapter) : undefined,
      quarantine: adapter.quarantineStore
        ? {
            store: adapter.quarantineStore,
            runId: adapter.runId,
            lifecycle: adapter.lifecycle,
          }
        : undefined,
    }),
    createLoadReferenceTool(adapter.workspaceRoot, policy.references, (refName) => loadedReferences.add(refName)),
  ];

  const sfEnabled = params.features?.salesforce ?? true;
  const agentforceEnabled = sfEnabled && (params.features?.agentforce ?? true);

  if (role === 'tester' && sfEnabled) {
    tools.push(createLwcJestTool(adapter.workspaceRoot, params.sandbox));
    tools.push(createLwcBrowserVerifyTool(adapter.workspaceRoot, { targetOrg: devOrg, sandbox: params.sandbox }));
  }

  if (
    isToolAllowed('run_workspace_command', policy.allowedTools) &&
    params.workspaceCommands?.enabled !== false
  ) {
    tools.push(createWorkspaceCommandTool(adapter.workspaceRoot, params.sandbox, params.workspaceCommands, adapter.commandHost));
  }

  if (devOrg && sfEnabled && policy.allowedSfOperations.length > 0) {
    const allowedSfOps = agentforceEnabled
      ? policy.allowedSfOperations
      : policy.allowedSfOperations.filter((op) => op !== 'run_agent_tests');
    if (allowedSfOps.length > 0) {
      tools.push(
        createSfCliTool(adapter.workspaceRoot, allowedSfOps, {
          defaultOrg: devOrg,
          retrievedFiles,
          allowedValidateFiles: validateFiles,
          defaultTestClasses: params.defaultTestClasses,
        })
      );
    }
  }

  tools.push(...(adapter.getExternalTools?.() ?? []));

  const permitted = tools.filter((t) => isToolAllowed(t.name, policy.allowedTools));
  let budgetWarned = false;
  const budgeted = wrapToolsWithBudget(permitted, {
    maxToolCalls: maxToolCallsPerAgent,
    onBudgetExhausted: (count, limit) => {
      if (!budgetWarned) {
        budgetWarned = true;
        const target = packageId ? `${role} (${packageId})` : role;
        adapter.streamText(
          `\n> **Tool Budget Exhausted (${target}):** Reached ${limit} tool call limit (call #${count}); stopping tool execution.\n`
        );
      }
    },
  });
  return wrapToolsWithTelemetry(adapter, role, budgeted, packageId);
}

const orgValidationLockQueues = new Map<string, Promise<void>>();

/**
 * Serializes Metadata API validation calls targeting the same Salesforce org so
 * concurrent Best-of-N candidates do not trigger org deployment queue / row locks.
 */
async function withOrgValidationLock<T>(targetOrg: string, fn: () => Promise<T>): Promise<T> {
  const key = targetOrg.trim().toLowerCase();
  const prev = orgValidationLockQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  orgValidationLockQueues.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (orgValidationLockQueues.get(key) === chained) {
      orgValidationLockQueues.delete(key);
    }
  }
}

async function isWorkspacePopulated(primaryRoot: string, targetRoot: string): Promise<boolean> {
  const primaryStat = await fs.stat(primaryRoot).catch(() => undefined);
  if (!primaryStat || !primaryStat.isDirectory()) {
    return false;
  }
  const primaryRaw = await fs.readdir(primaryRoot).catch(() => undefined);
  if (!primaryRaw) {
    return false;
  }
  const primaryEntries = primaryRaw.filter(
    (name) => name !== '.git' && name !== '.harness'
  );
  if (primaryEntries.length === 0) {
    return true;
  }
  const targetRaw = await fs.readdir(targetRoot).catch(() => undefined);
  if (!targetRaw) {
    return false;
  }
  const targetEntries = targetRaw.filter((name) => name !== '.git');
  if (targetEntries.length === 0) {
    return false;
  }
  if (primaryEntries.includes('sfdx-project.json') && !targetEntries.includes('sfdx-project.json')) {
    return false;
  }
  return true;
}

export async function prepareIsolatedCandidateWorkspace(
  primaryRoot: string,
  pkg: WorkPackage,
  candidateIdx: number,
  extraSeedFiles: Array<{ sourceRoot: string; relPath: string }> = []
): Promise<{ workspaceRoot: string; isGitWorktree: boolean; cleanup: () => Promise<void> }> {
  const primaryStat = await fs.stat(primaryRoot).catch(() => undefined);
  if (!primaryStat || !primaryStat.isDirectory()) {
    throw new Error(
      `Cannot prepare isolated workspace for ${pkg.id}: source workspace "${primaryRoot}" does not exist or is not a directory.`
    );
  }
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const shortPkg = pkg.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'wp';
  // Place worktrees in os.tmpdir() with a short path to avoid polluting the target workspace,
  // OneDrive sync locks, and Windows MAX_PATH (260-char) checkout failures.
  const wtAbs = path.join(os.tmpdir(), 'billes-wt', `${shortPkg}-c${candidateIdx}-${stamp}`);

  const seedExtraFiles = async (targetRoot: string): Promise<void> => {
    for (const item of extraSeedFiles) {
      const src = path.resolve(item.sourceRoot, item.relPath);
      const dst = path.resolve(targetRoot, item.relPath);
      const exists = await fs
        .access(src)
        .then(() => true)
        .catch(() => false);
      if (exists) {
        await fs.mkdir(path.dirname(dst), { recursive: true });
        await fs.cp(src, dst, { recursive: true, force: true }).catch(() => {});
      }
    }
  };

  const mirrorItems = async (targetRoot: string, items: string[]): Promise<void> => {
    for (const item of Array.from(new Set(items))) {
      const cleanItem = item.replace(/\/+$/, '');
      if (!cleanItem) continue;
      const src = path.resolve(primaryRoot, cleanItem);
      const dst = path.resolve(targetRoot, cleanItem);
      const exists = await fs
        .access(src)
        .then(() => true)
        .catch(() => false);
      if (exists) {
        await fs.mkdir(path.dirname(dst), { recursive: true });
        await fs.cp(src, dst, { recursive: true, force: true }).catch(() => {});
      }
    }
  };

  if (await isGitRepo(primaryRoot)) {
    let createdWtPath: string | undefined;
    try {
      const wt = await createGitWorktree(primaryRoot, {
        worktreePath: wtAbs,
        baseBranch: 'HEAD',
        detach: true,
      });
      createdWtPath = wt.worktreePath;
      // Mirror any uncommitted local changes on allowedFiles, sfdx-project.json, .forceignore, and .agent/ into the candidate worktree
      await mirrorItems(wt.worktreePath, ['sfdx-project.json', '.forceignore', '.agent', ...pkg.allowedFiles]);
      await seedExtraFiles(wt.worktreePath);
      if (await isWorkspacePopulated(primaryRoot, wt.worktreePath)) {
        return {
          workspaceRoot: wt.worktreePath,
          isGitWorktree: true,
          cleanup: () => removeGitWorktree(primaryRoot, wt.worktreePath),
        };
      }
      // Git worktree succeeded but produced an empty/unpopulated root (e.g. sparse-checkout or unborn/empty HEAD); clean up and fall back.
      await removeGitWorktree(primaryRoot, wt.worktreePath).catch(() => {});
    } catch {
      if (createdWtPath) {
        await removeGitWorktree(primaryRoot, createdWtPath).catch(() => {});
      }
      // Fall back to isolated temp directory copy below
    }
  }

  const sfdxInfo = await loadSfdxProjectInfo(primaryRoot).catch(() => ({ packagePrefixes: ['force-app'] }));
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `billes-wt-${shortPkg}-c${candidateIdx}-`));
  const pkgAllowedWithMeta = pkg.allowedFiles.flatMap((f) =>
    f.endsWith('-meta.xml') ? [f] : [f, `${f}-meta.xml`]
  );
  let hasExistingAllowed = false;
  for (const rel of pkgAllowedWithMeta) {
    const ok = await fs
      .access(path.resolve(primaryRoot, rel))
      .then(() => true)
      .catch(() => false);
    if (ok) {
      hasExistingAllowed = true;
      break;
    }
  }
  await mirrorItems(tmpDir, [
    'sfdx-project.json',
    'package.json',
    '.forceignore',
    '.agent',
    ...pkgAllowedWithMeta,
    ...(hasExistingAllowed ? [] : sfdxInfo.packagePrefixes),
  ]);
  await seedExtraFiles(tmpDir);
  if (!(await isWorkspacePopulated(primaryRoot, tmpDir))) {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw new Error(
      `Failed to prepare isolated workspace for ${pkg.id}: neither git worktree nor temp copy populated project files from "${primaryRoot}".`
    );
  }
  return {
    workspaceRoot: tmpDir,
    isGitWorktree: false,
    cleanup: () => fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}),
  };
}

async function runSpeculativeBestOfNDeveloperPackage(params: {
  n: number;
  pkg: WorkPackage;
  brief: ArchitectBrief;
  plan: SwarmPlan;
  systemPrompt: string;
  policy: ResolvedRolePolicy;
  adapter: IdeHostAdapter;
  options: DeveloperSwarmOptions;
  completedSummaries: Map<string, string>;
  packagePrefixes: string[];
  cycle: number;
}): Promise<void> {
  const { n, pkg, brief, plan, systemPrompt, policy, adapter, options, completedSummaries, packagePrefixes, cycle } = params;
  adapter.reportProgress(
    `[${pkg.specialty}] Running Best-of-${n} speculative candidates in isolated worktrees for high-complexity package ${pkg.id}...`
  );
  adapter.onPackageStatus?.({
    packageId: pkg.id,
    kind: 'developer',
    title: pkg.title,
    specialty: pkg.specialty,
    status: 'running',
    cycle,
  });

  const candidateSettled = await Promise.allSettled(
    Array.from({ length: n }, (_, idx) => prepareIsolatedCandidateWorkspace(adapter.workspaceRoot, pkg, idx + 1))
  );
  const candidateHandles: Array<{ workspaceRoot: string; isGitWorktree: boolean; cleanup: () => Promise<void> }> = [];
  let prepFailure: unknown;
  for (const res of candidateSettled) {
    if (res.status === 'fulfilled') {
      candidateHandles.push(res.value);
    } else if (prepFailure === undefined) {
      prepFailure = res.reason;
    }
  }
  if (prepFailure !== undefined) {
    await Promise.all(candidateHandles.map((h) => h.cleanup().catch(() => {})));
    throw prepFailure;
  }

  interface ScoredCandidate {
    index: number;
    workspaceRoot: string;
    score: number;
    handover?: DeveloperHandover;
    warnings: string[];
    summary?: string;
    createdFiles: Set<string>;
    writtenFiles: Set<string>;
    error?: string;
  }

  try {
    const results: ScoredCandidate[] = await Promise.all(
      candidateHandles.map(async (handle, idx): Promise<ScoredCandidate> => {
        const candidateIdx = idx + 1;
        const candidateCreated = new Set<string>(options.createdFiles ?? []);
        const candidateWorkedMap = new Map<string, Set<string>>();
        const candidateHandovers: DeveloperHandover[] = [];
        const candidateWarnings: string[] = [];
        const candidateSummaries = new Map<string, string>(completedSummaries);

        const candidateAdapter: IdeHostAdapter = Object.assign(
          Object.create(Object.getPrototypeOf(adapter)),
          adapter,
          {
            workspaceRoot: handle.workspaceRoot,
            streamText: () => {},
            reportProgress: () => {},
            onPackageStatus: undefined,
            generateCompletion: (
              messages: Parameters<IdeHostAdapter['generateCompletion']>[0],
              tools: Parameters<IdeHostAdapter['generateCompletion']>[1],
              tier: Parameters<IdeHostAdapter['generateCompletion']>[2],
              meta?: Parameters<IdeHostAdapter['generateCompletion']>[3]
            ) =>
              adapter.generateCompletion(messages, tools, tier, {
                ...meta,
                packageId: `${pkg.id}#candidate-${candidateIdx}`,
                sessionKey: `${pkg.id}-c${candidateIdx}-${Date.now()}`,
                workspaceRoot: handle.workspaceRoot,
              }),
          }
        );

        try {
          await runSingleDeveloperPackage({
            pkg,
            brief,
            plan,
            systemPrompt,
            policy,
            adapter: candidateAdapter,
            options: {
              ...options,
              bestOfN: 1,
              createdFiles: candidateCreated,
              workedFilesByPackage: candidateWorkedMap,
              handovers: candidateHandovers,
              handoverWarnings: candidateWarnings,
            },
            completedSummaries: candidateSummaries,
            packagePrefixes,
            cycle,
            suppressStatusEmit: true,
          });

          const handover = candidateHandovers[0];
          const workedSet = candidateWorkedMap.get(pkg.id) ?? new Set<string>(pkg.allowedFiles);
          const candidateFiles = Array.from(new Set([...workedSet, ...candidateCreated]));

          // Deterministic gate 1: Local Metadata & XML / Agentforce Pre-Flight Gate
          const preflight = await runLocalMetadataPreflightGate(handle.workspaceRoot, candidateFiles, {
            requireCompanionMeta: true,
          });
          let score = handover?.status === 'completed' ? 40 : 10;
          score += Math.max(0, 35 - preflight.failures.length * 15);
          score -= Math.min(10, candidateWarnings.length * 5);

          // Deterministic gate 2: Salesforce Validation Gate (when devOrg is connected)
          if (options.devOrg && preflight.failures.length === 0) {
            const existingDirs: string[] = [];
            for (const rel of candidateFiles) {
              const ok = await fs
                .stat(path.resolve(handle.workspaceRoot, rel))
                .then(() => true)
                .catch(() => false);
              if (ok) existingDirs.push(rel);
            }
            if (existingDirs.length > 0) {
              const valRes = await withOrgValidationLock(options.devOrg, () =>
                runSalesforceValidationGate(handle.workspaceRoot, options.devOrg!, {
                  sourceDirs: existingDirs,
                })
              );
              score += valRes.success ? 25 : Math.max(0, 20 - valRes.componentFailures.length * 10);
            }
          } else if (!options.devOrg && preflight.failures.length === 0) {
            score += 25;
          }

          if (options.candidateEvaluator && handover) {
            score += await options.candidateEvaluator({
              candidateIndex: candidateIdx,
              candidateWorkspace: handle.workspaceRoot,
              pkg,
              filesWritten: candidateFiles,
              handover,
            });
          }

          return {
            index: candidateIdx,
            workspaceRoot: handle.workspaceRoot,
            score,
            handover,
            warnings: candidateWarnings,
            summary: candidateSummaries.get(pkg.id),
            createdFiles: candidateCreated,
            writtenFiles: workedSet,
          };
        } catch (err: unknown) {
          return {
            index: candidateIdx,
            workspaceRoot: handle.workspaceRoot,
            score: -100,
            warnings: [],
            createdFiles: candidateCreated,
            writtenFiles: new Set(),
            error: err instanceof Error ? err.message : String(err),
          };
        }
      })
    );

    const validCandidates = results
      .filter((r) => r.handover !== undefined)
      .sort((a, b) => b.score - a.score || a.index - b.index);

    if (validCandidates.length === 0) {
      const errDetail = results.map((r) => `c${r.index}: ${r.error ?? 'failed'}`).join('; ');
      adapter.onPackageStatus?.({
        packageId: pkg.id,
        kind: 'developer',
        title: pkg.title,
        specialty: pkg.specialty,
        status: 'failed',
        cycle,
        errorSummary: errDetail,
      });
      throw new Error(`All Best-of-${n} candidates failed for ${pkg.id} (${errDetail}).`);
    }

    const winner = validCandidates[0];
    const filesToSync = Array.from(new Set([...winner.writtenFiles, ...winner.createdFiles]));
    for (const rel of filesToSync) {
      const src = path.resolve(winner.workspaceRoot, rel);
      const exists = await fs
        .stat(src)
        .then((s) => s.isFile())
        .catch(() => false);
      if (exists) {
        const dst = path.resolve(adapter.workspaceRoot, rel);
        await fs.mkdir(path.dirname(dst), { recursive: true });
        await fs.copyFile(src, dst);
      }
    }

    for (const cf of winner.createdFiles) {
      options.createdFiles?.add(cf);
    }
    const mergedWorked = options.workedFilesByPackage?.get(pkg.id) ?? new Set<string>();
    for (const wf of winner.writtenFiles) {
      mergedWorked.add(wf);
    }
    options.workedFilesByPackage?.set(pkg.id, mergedWorked);
    if (winner.handover) {
      options.handovers?.push(winner.handover);
    }
    if (winner.warnings.length > 0) {
      options.handoverWarnings?.push(...winner.warnings);
    }
    if (winner.summary) {
      completedSummaries.set(pkg.id, winner.summary);
    }

    adapter.onPackageStatus?.({
      packageId: pkg.id,
      kind: 'developer',
      title: pkg.title,
      specialty: pkg.specialty,
      status: 'passed',
      cycle,
    });
    const scoreboard = results.map((r) => `c${r.index}=${r.score}`).join(', ');
    adapter.streamText(
      `- **Developer [Best-of-${n}]** selected candidate **#${winner.index}** (${scoreboard}) for **${pkg.title}** (\`${pkg.id}\`)\n`
    );
  } finally {
    await Promise.all(candidateHandles.map((h) => h.cleanup().catch(() => {})));
  }
}

export interface DeveloperPromptParams {
  pkg: WorkPackage;
  orgContext: string;
  skillIndexSection: string;
  upstreamSection: string;
  feedbackSection: string;
  existingFilesToRetrieve: string[];
  isRetry: boolean;
}

/**
 * Builds the Developer WorkPackage user prompt with static-first ordering so initial
 * and retry invocations share an identical KV-cache prefix (retry/feedback always at tail).
 */
export function buildDeveloperPackageUserPrompt(params: DeveloperPromptParams): string {
  const { pkg, orgContext, skillIndexSection, upstreamSection, feedbackSection, existingFilesToRetrieve, isRetry } = params;
  return [
    orgContext,
    skillIndexSection,
    `WORK PACKAGE (${pkg.id} / ${pkg.specialty}): ${pkg.title}`,
    `INSTRUCTIONS:\n${pkg.instructions}`,
    `ALLOWED FILES:\n${pkg.allowedFiles.map((f) => `- ${f}`).join('\n')}`,
    existingFilesToRetrieve.length > 0
      ? `PRE-EXISTING FILES FLAGGED FOR SHARED SANDBOX RETRIEVAL:\n${existingFilesToRetrieve.join(', ')}`
      : '',
    upstreamSection,
    isRetry
      ? `RETRY / FIX FOR WORK PACKAGE (${pkg.id} / ${pkg.specialty}): ${pkg.title}\nRead the existing files on disk, preserve all existing requirements above, and apply the targeted fix for the reported issues below.`
      : '',
    feedbackSection,
    `When finished (or if blocked), respond EXCLUSIVELY with valid JSON matching DeveloperHandover (packageId="${pkg.id}").`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export interface TesterPromptParams {
  testPkg: TestPackage;
  orgContext: string;
  skillIndexSection: string;
  handoverSections: string[];
  modifiedWorkspaceSection: string;
  feedbackSection: string;
  isRetry: boolean;
}

/**
 * Builds the Tester TestPackage user prompt with static-first ordering so initial
 * and retry invocations share an identical KV-cache prefix (retry/feedback always at tail).
 */
export function buildTesterPackageUserPrompt(params: TesterPromptParams): string {
  const { testPkg, orgContext, skillIndexSection, handoverSections, modifiedWorkspaceSection, feedbackSection, isRetry } = params;
  return [
    orgContext,
    skillIndexSection,
    `TEST PACKAGE (${testPkg.id}): ${testPkg.title}`,
    `TEST CLASSES: ${testPkg.testClassNames.join(', ')}`,
    `INSTRUCTIONS:\n${testPkg.instructions}`,
    `ALLOWED FILES:\n${testPkg.allowedFiles.map((f) => `- ${f}`).join('\n')}`,
    '=== TECHNICAL IMPLEMENTATION HANDOVER (FROM DEVELOPER — ORIENTATION ONLY, NOT REQUIREMENTS) ===',
    handoverSections.join('\n\n'),
    modifiedWorkspaceSection,
    isRetry
      ? `RETRY / FIX FOR TEST PACKAGE (${testPkg.id}): ${testPkg.title}\nRead existing test/production files, preserve full AC coverage above, and fix the reported issues below.`
      : '',
    feedbackSection,
    `Respond EXCLUSIVELY with valid JSON matching TesterReport (with packageId="${testPkg.id}").`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

async function runSingleDeveloperPackage(params: {
  pkg: WorkPackage;
  brief: ArchitectBrief;
  plan: SwarmPlan;
  systemPrompt: string;
  policy?: ResolvedRolePolicy;
  adapter: IdeHostAdapter;
  options: DeveloperSwarmOptions;
  completedSummaries: Map<string, string>;
  packagePrefixes: string[];
  cycle: number;
  suppressStatusEmit?: boolean;
  onFilesWritten?: (files: string[]) => void;
}): Promise<void> {
  const { pkg, plan, systemPrompt, adapter: baseAdapter, options, completedSummaries, packagePrefixes, cycle, suppressStatusEmit, onFilesWritten } = params;
  const effectiveFlowId =
    options.flowId ?? (options.harnessConfig?.autonomy?.mode === 'spec-to-pr' ? 'factory-sdd' : 'sdd');
  const policy = params.policy ?? resolveRolePolicy('developer', options.harnessConfig, effectiveFlowId);
  const agentSignal = !suppressStatusEmit ? baseAdapter.registerAgentAbortSignal?.(pkg.id, 'developer') : undefined;
  const adapter: IdeHostAdapter =
    agentSignal && agentSignal !== baseAdapter.signal
      ? Object.assign(Object.create(Object.getPrototypeOf(baseAdapter)), baseAdapter, { signal: agentSignal })
      : baseAdapter;

  assertNotAborted(adapter);
  if (!suppressStatusEmit) {
    adapter.reportProgress(`[${pkg.specialty}] Developer starting: ${pkg.title} (${pkg.id})...`);
    adapter.onPackageStatus?.({
      packageId: pkg.id,
      kind: 'developer',
      title: pkg.title,
      specialty: pkg.specialty,
      status: 'running',
      cycle,
    });
    adapter.lifecycle?.emitAgentUpdate({
      run_id: adapter.runId,
      agent_id: pkg.id,
      role: 'developer',
      status: 'running',
      detail: `${pkg.title} (${pkg.specialty})`,
    });
  }

  const devWorkedFiles = options.workedFilesByPackage?.get(pkg.id) ?? new Set<string>();
  for (const file of pkg.allowedFiles) {
    devWorkedFiles.add(file);
  }
  options.workedFilesByPackage?.set(pkg.id, devWorkedFiles);

  const otherPackageFiles = [
    ...plan.developerPackages.filter((p) => p.id !== pkg.id).flatMap((p) => p.allowedFiles),
    ...plan.testPackages.flatMap((tp) => tp.allowedFiles),
  ];

  const specWideValidateFiles = [
    ...plan.developerPackages.flatMap((p) => p.allowedFiles),
    ...plan.testPackages.flatMap((tp) => tp.allowedFiles),
    ...(options.createdFiles ?? []),
  ];
  const actualWrittenInInvocation = new Set<string>();
  const rawTools = await buildPackageTools({
    adapter,
    role: 'developer',
    policy,
    packageId: pkg.id,
    allowedFiles: pkg.allowedFiles,
    reservedFiles: otherPackageFiles,
    writtenFiles: devWorkedFiles,
    extraValidateFiles: specWideValidateFiles,
    defaultTestClasses: plan.testPackages.flatMap((tp) => tp.testClassNames),
    createdFiles: options.createdFiles,
    devOrg: options.devOrg,
    retrievedFiles: options.retrievedFiles,
    packagePrefixes,
    maxToolCallsPerAgent: options.maxToolCallsPerAgent,
    sandbox: options.sandbox,
    orgStrategy: options.orgStrategy,
    features: options.features,
    workspaceCommands: options.workspaceCommands,
    fastApplyEnabled: options.fastApplyEnabled,
    salesforceScope: options.salesforceScope,
  });
  const trackedTools = rawTools.map((t) =>
    t.name === 'write_project_file' || t.name === 'edit_project_file' || t.name === 'fast_apply_file'
      ? {
          ...t,
          execute: async (args: unknown) => {
            const res = await t.execute(args);
            if (res && typeof res === 'object' && 'filePath' in res) {
              actualWrittenInInvocation.add(String((res as { filePath: unknown }).filePath));
            }
            return res;
          },
        }
      : t
  );

  const sfEnabled = options.features?.salesforce ?? true;
  const agentforceEnabled = sfEnabled && (options.features?.agentforce ?? true);
  const SF_SKILLS = new Set([
    'agentforce-dx',
    'automation-flow-generate',
    'dx-code-analyzer-run',
    'experience-lwc-generate',
    'flows',
    'triggers',
  ]);
  const allowedPolicySkillSet = new Set([...policy.requiredSkills, ...policy.allowedOptionalSkills]);
  const suggestedSkills = Array.from(
    new Set([
      ...policy.requiredSkills,
      ...SPECIALTY_DEFAULT_SKILLS[pkg.specialty].filter((s) => allowedPolicySkillSet.has(s)),
      ...pkg.requiredSkills.filter((s) => allowedPolicySkillSet.has(s)),
      ...policy.allowedOptionalSkills,
    ])
  ).filter((s) => {
    if (!sfEnabled && (SF_SKILLS.has(s) || s.startsWith('platform-'))) return false;
    if (!agentforceEnabled && s === 'agentforce-dx') return false;
    return true;
  });
  const feedbackList = options.feedbackByPackage?.get(pkg.id) ?? [];

  const upstreamSection =
    pkg.dependsOn.length > 0
      ? `### Completed Upstream Dependencies\n${pkg.dependsOn
          .map((id) => `- ${id}: ${completedSummaries.get(id) ?? '(completed in earlier phase)'}`)
          .join('\n')}`
      : '';

  const feedbackSection =
    feedbackList.length > 0
      ? `### FAILURES / REVIEW FEEDBACK TO FIX\n${feedbackList.map((f) => `- ${f}`).join('\n')}\n- IMPORTANT: If a test failure is reported above, read the failing test class with read_project_file first to see the exact assertion/setup, fix the root cause in your code, and verify with sf_cli validate_with_tests before returning.`
      : '';

  const hasSiblingMetadata = plan.developerPackages.some(
    (p) => p.id !== pkg.id && p.specialty === 'metadata-config'
  );
  const orgContext = options.devOrg
    ? `${options.orgStrategy === 'scratch-org' ? 'Scratch Org' : options.orgStrategy === 'individual-sandbox' ? 'Individual Sandbox' : 'Shared Development Sandbox Org'}: ${options.devOrg} (${options.orgStrategy === 'shared-sandbox' || !options.orgStrategy ? 'retrieve existing org files via sf_cli if not already present locally; ' : ''}always check local workspace files first — local metadata/Apex files not yet deployed to the org are valid targets, so do NOT block just because a field/class is local-only${hasSiblingMetadata ? '; note: sibling metadata-config packages may not be in the org yet until the combined validation gate runs' : ''}).`
    : 'Offline Workspace Mode (no org connected; skip sf_cli org calls).';

  const skillIndexSection = await indexRoleSkills(adapter.workspaceRoot, suggestedSkills, { role: 'developer' });
  const isRetry = feedbackList.length > 0 || cycle > 1;
  const userPrompt = buildDeveloperPackageUserPrompt({
    pkg,
    orgContext,
    skillIndexSection,
    upstreamSection,
    feedbackSection,
    existingFilesToRetrieve: plan.existingFilesToRetrieve,
    isRetry,
  });

  const effectiveTier = resolveEffectiveTier('developer', {
    complexity: plan.complexity,
    specialty: pkg.specialty,
    hasRetryFeedback: feedbackList.length > 0,
    cycle,
  });

  try {
    const handover = await generateValidatedJson(
      adapter,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      trackedTools,
      DeveloperHandoverSchema,
      effectiveTier,
      `Developer implementing ${pkg.title} (${pkg.id})`,
      Math.max(1, options.maxJsonAttempts ?? 3),
      {
        role: 'developer',
        packageId: pkg.id,
        attemptNumber: cycle,
        complexity: plan.complexity,
        fileCount: pkg.allowedFiles.length,
        specialty: pkg.specialty,
        flowMode: 'sdd',
        ...(feedbackList.length > 0
          ? { escalationReason: 'validation_or_test_failure', previousAttemptFailed: true }
          : {}),
      }
    );

    const verification = verifyDeveloperHandover(handover, actualWrittenInInvocation);
    onFilesWritten?.(Array.from(actualWrittenInInvocation));
    options.handovers?.push(verification.handover);
    if (verification.warnings.length > 0) {
      options.handoverWarnings?.push(...verification.warnings);
      adapter.streamText(`\n> **Handover Warning (${pkg.id}):** ${verification.warnings.join(' ')}\n`);
    }

    const summaryLines = [verification.handover.summary];
    if (verification.handover.entryPoints.length > 0) {
      summaryLines.push(`Entry Points: ${verification.handover.entryPoints.join(', ')}`);
    }
    if (verification.handover.mockableCollaborators.length > 0) {
      summaryLines.push(`Mockable Collaborators: ${verification.handover.mockableCollaborators.join(', ')}`);
    }
    if (verification.handover.notesForTester) {
      summaryLines.push(`Notes for Tester: ${verification.handover.notesForTester}`);
    }
    completedSummaries.set(pkg.id, summaryLines.join('\n'));
    if (!suppressStatusEmit) {
      adapter.onPackageStatus?.({
        packageId: pkg.id,
        kind: 'developer',
        title: pkg.title,
        specialty: pkg.specialty,
        status: 'passed',
        cycle,
      });
      adapter.lifecycle?.emitAgentUpdate({
        run_id: adapter.runId,
        agent_id: pkg.id,
        role: 'developer',
        status: 'completed',
        detail: pkg.title,
      });
      adapter.streamText(`- **Developer** finished **${pkg.title}** (\`${pkg.id}\`)\n`);
    }
  } catch (err: unknown) {
    if (!suppressStatusEmit) {
      const isAborted = agentSignal?.aborted || err instanceof PipelineAbortedError;
      adapter.onPackageStatus?.({
        packageId: pkg.id,
        kind: 'developer',
        title: pkg.title,
        specialty: pkg.specialty,
        status: 'failed',
        cycle,
        errorSummary: err instanceof Error ? err.message : String(err),
      });
      adapter.lifecycle?.emitAgentUpdate({
        run_id: adapter.runId,
        agent_id: pkg.id,
        role: 'developer',
        status: isAborted ? 'aborted' : 'failed',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    throw err;
  } finally {
    if (!suppressStatusEmit) {
      baseAdapter.unregisterAgentAbortSignal?.(pkg.id);
    }
  }
}

export async function runDeveloperSwarm(
  activePackages: WorkPackage[],
  brief: ArchitectBrief,
  plan: SwarmPlan,
  developerRoleMd: string,
  adapter: IdeHostAdapter,
  options: DeveloperSwarmOptions
): Promise<Map<string, string>> {
  const maxConcurrency = options.maxConcurrency ?? 3;
  const remaining = new Map(activePackages.map((p) => [p.id, p]));
  const completedSummaries = new Map<string, string>(options.priorSummaries ?? []);
  const handovers = options.handovers ?? [];
  const workedFilesByPackage = options.workedFilesByPackage ?? new Map<string, Set<string>>();
  const effectiveOptions: DeveloperSwarmOptions = {
    ...options,
    handovers,
    workedFilesByPackage,
  };
  const running = new Set<Promise<SwarmTaskOutcome>>();
  const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
  const harnessConfig =
    options.harnessConfig ?? (await loadHarnessConfig(adapter.workspaceRoot).catch(() => undefined));
  const effectiveFlowId =
    options.flowId ?? (harnessConfig?.autonomy?.mode === 'spec-to-pr' ? 'factory-sdd' : 'sdd');
  const devPolicy = resolveRolePolicy('developer', harnessConfig, effectiveFlowId);
  const sfEnabled = options.features?.salesforce ?? true;
  const shouldInlineSharedSandbox =
    Boolean(options.devOrg) && (options.orgStrategy ?? 'shared-sandbox') === 'shared-sandbox' && sfEnabled;
  const devInlineRefs = shouldInlineSharedSandbox
    ? devPolicy.inlineReferences
    : (devPolicy.inlineReferences ?? []).filter((r) => r !== 'shared-sandbox');
  const roleReferences = await loadRoleReferences(
    adapter.workspaceRoot,
    devPolicy.references,
    devInlineRefs
  );
  const designSection = formatDesignDecisionsSection(
    brief.designDecisions,
    plan.designDecisions,
    [...(brief.openQuestions ?? []), ...(plan.openQuestions ?? [])]
  );
  const handoverSchemaJson = toCompactPromptSchemaJson(DeveloperHandoverSchema);
  const scopeInstruction = options.salesforceScope
    ? buildSalesforceScopePromptInstruction(options.salesforceScope)
    : '';
  const devScopeHints = [
    brief.featureTitle,
    ...brief.affectedDomains,
    ...activePackages.flatMap((p) => [p.specialty, ...p.allowedFiles]),
  ];
  const roleFingerprint = getRoleScopedFingerprint(
    adapter.workspaceRoot,
    'developer',
    options.projectFingerprint,
    devScopeHints
  );
  const writeStepInstruction = options.fastApplyEnabled
    ? 'Turn 2: batch ALL edit_project_file (preferred for existing files), fast_apply_file (only for broader edits using "// ... existing code ..."), or write_project_file (new/small files only) calls in parallel in ONE turn.'
    : 'Turn 2: batch ALL edit_project_file (preferred for existing files) or write_project_file (new/small files) calls in parallel in ONE turn.';
  const devTurnEfficiency = `TURN EFFICIENCY (TARGET 2-3 TURNS TOTAL): Turn 1: batch ALL read_project_file, search_project_files, and (only if needed) load_skill calls in parallel in ONE turn. ${writeStepInstruction} Turn 3: return your DeveloperHandover JSON immediately (skip redundant re-reads after writing).`;
  const sharedDeveloperSystemPrompt = [
    developerRoleMd,
    roleReferences,
    roleFingerprint,
    scopeInstruction,
    devPolicy.extraInstructions ? `## Flow-Specific Policy Instructions\n${devPolicy.extraInstructions}` : '',
    devTurnEfficiency,
    `FEATURE: ${brief.featureTitle}`,
    `ACCEPTANCE CRITERIA:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
    `ARCHITECTURE SUMMARY: ${plan.architectureSummary}`,
    `CODEBASE MOCKING PATTERN (keep code testable for this): ${plan.detectedMockingPattern}`,
    designSection,
    `OUTPUT SCHEMA (DeveloperHandover):\n${handoverSchemaJson}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const cycle = options.cycle ?? 1;
  const completedWorktreeOutputs = new Map<string, { worktreeRoot: string; files: string[] }>();
  const createdWorktrees: Array<{
    packageId: string;
    worktreeRoot: string;
    cleanup: () => Promise<void>;
    cleaned: boolean;
  }> = [];
  const cleanupWorktreeEntry = async (entry: (typeof createdWorktrees)[number]): Promise<void> => {
    if (entry.cleaned) return;
    entry.cleaned = true;
    await entry.cleanup().catch(() => {});
  };

  emitInitialPackageStatuses(adapter, 'developer', activePackages, cycle);

  let swarmSucceeded = false;
  try {
    while (remaining.size > 0 || running.size > 0) {
      assertNotAborted(adapter);
      const ready = Array.from(remaining.values()).filter((pkg) =>
        pkg.dependsOn.every((depId) => completedSummaries.has(depId) || !remaining.has(depId))
      );

      if (ready.length === 0 && running.size === 0) {
        const stuck = Array.from(remaining.keys()).join(', ');
        throw new Error(`Developer swarm deadlock: packages [${stuck}] have unresolved dependencies.`);
      }

      while (ready.length > 0 && running.size < maxConcurrency) {
        const pkg = ready.shift()!;
        remaining.delete(pkg.id);

        const bestOfN = Math.max(1, options.bestOfN ?? 1);
        const runIsolatedPackage = async (): Promise<void> => {
          if (options.usePackageWorktrees) {
            const extraSeedFiles: Array<{ sourceRoot: string; relPath: string }> = [];
            for (const f of options.retrievedFiles) {
              extraSeedFiles.push({ sourceRoot: adapter.workspaceRoot, relPath: f });
            }
            for (const f of options.createdFiles ?? []) {
              extraSeedFiles.push({ sourceRoot: adapter.workspaceRoot, relPath: f });
            }
            for (const tp of plan.testPackages) {
              for (const f of tp.allowedFiles) {
                extraSeedFiles.push({ sourceRoot: adapter.workspaceRoot, relPath: f });
              }
            }
            for (const depId of pkg.dependsOn) {
              const depOut = completedWorktreeOutputs.get(depId);
              if (depOut) {
                for (const f of depOut.files) {
                  extraSeedFiles.push({ sourceRoot: depOut.worktreeRoot, relPath: f });
                }
              }
            }
            const wtHandle = await prepareIsolatedCandidateWorkspace(
              adapter.workspaceRoot,
              pkg,
              cycle,
              extraSeedFiles
            );
            const wtEntry = {
              packageId: pkg.id,
              worktreeRoot: wtHandle.workspaceRoot,
              cleanup: wtHandle.cleanup,
              cleaned: false,
            };
            createdWorktrees.push(wtEntry);
            const wtAdapter: IdeHostAdapter = Object.assign(
              Object.create(Object.getPrototypeOf(adapter)),
              adapter,
              {
                workspaceRoot: wtHandle.workspaceRoot,
              }
            );
            let writtenFiles: string[] = [];
            try {
              await runSingleDeveloperPackage({
                pkg,
                brief,
                plan,
                systemPrompt: sharedDeveloperSystemPrompt,
                policy: devPolicy,
                adapter: wtAdapter,
                options: effectiveOptions,
                completedSummaries,
                packagePrefixes: sfdxInfo.packagePrefixes,
                cycle,
                onFilesWritten: (files) => {
                  writtenFiles = files;
                },
              });
              completedWorktreeOutputs.set(pkg.id, { worktreeRoot: wtHandle.workspaceRoot, files: writtenFiles });
              options.worktreeResults?.push({
                packageId: pkg.id,
                worktreeRoot: wtHandle.workspaceRoot,
                isGitWorktree: wtHandle.isGitWorktree,
                writtenFiles,
                cleanup: () => cleanupWorktreeEntry(wtEntry),
              });
            } catch (err) {
              await cleanupWorktreeEntry(wtEntry);
              throw err;
            }
            return;
          }

          await runSingleDeveloperPackage({
            pkg,
            brief,
            plan,
            systemPrompt: sharedDeveloperSystemPrompt,
            policy: devPolicy,
            adapter,
            options: effectiveOptions,
            completedSummaries,
            packagePrefixes: sfdxInfo.packagePrefixes,
            cycle,
          });
        };

        const runPromise =
          bestOfN > 1 && plan.complexity === 'high'
            ? runSpeculativeBestOfNDeveloperPackage({
                n: bestOfN,
                pkg,
                brief,
                plan,
                systemPrompt: sharedDeveloperSystemPrompt,
                policy: devPolicy,
                adapter,
                options: effectiveOptions,
                completedSummaries,
                packagePrefixes: sfdxInfo.packagePrefixes,
                cycle,
              })
            : runIsolatedPackage();

        const task: Promise<SwarmTaskOutcome> = runPromise
          .then(
            (): SwarmTaskOutcome => ({ ok: true, packageId: pkg.id }),
            (error: unknown): SwarmTaskOutcome => ({ ok: false, packageId: pkg.id, error })
          )
          .finally(() => {
            running.delete(task);
          });

        running.add(task);
      }

      if (running.size > 0) {
        const outcome = await Promise.race(running);
        if (!outcome.ok) {
          const settledRest =
            running.size > 0 ? await Promise.allSettled(Array.from(running)) : [];
          const abortErr = findAbortError(outcome.error, settledRest);
          if (abortErr) {
            throw abortErr;
          }
          throw new SwarmPartialFailureError({
            failedPackageId: outcome.packageId,
            cause: outcome.error,
            completedHandovers: [...handovers],
            completedWorkedFiles: cloneWorkedFilesMap(workedFilesByPackage),
          });
        }
      }
    }

    swarmSucceeded = true;
    return completedSummaries;
  } finally {
    if (running.size > 0) {
      await Promise.allSettled(Array.from(running));
    }
    if (!swarmSucceeded) {
      await Promise.all(createdWorktrees.map((entry) => cleanupWorktreeEntry(entry)));
      if (options.worktreeResults && createdWorktrees.length > 0) {
        const cleanedRoots = new Set(createdWorktrees.map((e) => e.worktreeRoot));
        for (let i = options.worktreeResults.length - 1; i >= 0; i--) {
          if (cleanedRoots.has(options.worktreeResults[i].worktreeRoot)) {
            options.worktreeResults.splice(i, 1);
          }
        }
      }
    } else if (!options.worktreeResults && createdWorktrees.length > 0) {
      await Promise.all(createdWorktrees.map((entry) => cleanupWorktreeEntry(entry)));
    }
  }
}

async function runSingleTesterPackage(params: {
  testPkg: TestPackage;
  plan: SwarmPlan;
  systemPrompt: string;
  policy?: ResolvedRolePolicy;
  adapter: IdeHostAdapter;
  options: TesterSwarmOptions;
  packagePrefixes: string[];
  cycle: number;
}): Promise<TesterReport> {
  const { testPkg, plan, systemPrompt, adapter: baseAdapter, options, packagePrefixes, cycle } = params;
  const effectiveFlowId =
    options.flowId ?? (options.harnessConfig?.autonomy?.mode === 'spec-to-pr' ? 'factory-sdd' : 'sdd');
  const policy = params.policy ?? resolveRolePolicy('tester', options.harnessConfig, effectiveFlowId);
  const agentSignal = baseAdapter.registerAgentAbortSignal?.(testPkg.id, 'tester');
  const adapter: IdeHostAdapter =
    agentSignal && agentSignal !== baseAdapter.signal
      ? Object.assign(Object.create(Object.getPrototypeOf(baseAdapter)), baseAdapter, { signal: agentSignal })
      : baseAdapter;

  assertNotAborted(adapter);
  adapter.reportProgress(`[apex-test] Tester starting: ${testPkg.title} (${testPkg.id})...`);
  adapter.onPackageStatus?.({
    packageId: testPkg.id,
    kind: 'tester',
    title: testPkg.title,
    specialty: 'apex-test',
    status: 'running',
    cycle,
  });
  adapter.lifecycle?.emitAgentUpdate({
    run_id: adapter.runId,
    agent_id: testPkg.id,
    role: 'tester',
    status: 'running',
    detail: testPkg.title,
  });

  const allDevSpecFiles = [
    ...plan.developerPackages.flatMap((p) => p.allowedFiles),
    ...Array.from(options.developerWorkedFilesByPackage?.values() ?? []).flatMap((set) => Array.from(set)),
    ...(options.createdFiles ?? []),
  ];
  const testerWorkedFiles = new Set<string>([...testPkg.allowedFiles, ...allDevSpecFiles]);

  const otherPackageFiles = [
    ...plan.developerPackages.flatMap((p) => p.allowedFiles),
    ...plan.testPackages.filter((tp) => tp.id !== testPkg.id).flatMap((tp) => tp.allowedFiles),
  ];

  const trackedTools = await buildPackageTools({
    adapter,
    role: 'tester',
    policy,
    packageId: testPkg.id,
    allowedFiles: testPkg.allowedFiles,
    reservedFiles: otherPackageFiles,
    writtenFiles: testerWorkedFiles,
    defaultTestClasses: testPkg.testClassNames,
    createdFiles: options.createdFiles,
    devOrg: options.devOrg,
    retrievedFiles: options.retrievedFiles,
    packagePrefixes,
    maxToolCallsPerAgent: options.maxToolCallsPerAgent,
    sandbox: options.sandbox,
    orgStrategy: options.orgStrategy,
    features: options.features,
    workspaceCommands: options.workspaceCommands,
    fastApplyEnabled: options.fastApplyEnabled,
    salesforceScope: options.salesforceScope,
  });

  const handoverListedFiles = new Set<string>();
  const handoverSections = testPkg.targetDeveloperPackages.map((devId) => {
    const devPkg = plan.developerPackages.find((p) => p.id === devId);
    const summary = options.developerSummaries.get(devId) ?? '(No summary provided)';
    const devPkgFiles = Array.from(
      new Set([
        ...(devPkg?.allowedFiles ?? []),
        ...(options.developerWorkedFilesByPackage?.get(devId) ?? []),
      ])
    );
    for (const f of devPkgFiles) {
      handoverListedFiles.add(f);
    }
    const files = devPkgFiles.length > 0 ? devPkgFiles.join(', ') : 'unknown';
    return `### Developer Package: ${devId}\nFiles: ${files}\nHandover:\n${summary}`;
  });
  const additionalDevSpecFiles = Array.from(new Set(allDevSpecFiles)).filter(
    (f) => !handoverListedFiles.has(f)
  );
  const modifiedWorkspaceSection =
    additionalDevSpecFiles.length > 0
      ? `ADDITIONAL MODIFIED / CREATED DEVELOPER FILES (automatically bundled with your test validation):\n${additionalDevSpecFiles.map((f) => `- ${f}`).join('\n')}`
      : '';

  const feedbackList = options.feedbackByPackage?.get(testPkg.id) ?? [];
  const hasCoverageFeedback = feedbackList.some((f) => /coverage|uncovered lines/i.test(f));
  const coverageGuidance = hasCoverageFeedback
    ? '\n- **Coverage Remediation Tip:** Inspect `testSummary.codeCoverage` from `sf_cli validate_with_tests` and read the production `.cls`/`.trigger` file at the listed `uncoveredLines`. Write targeted tests covering those branches; if any uncovered lines are unreachable dead code or untestable without refactoring (e.g. missing `@TestVisible` or DI hooks), report them in `defectsForDeveloper` with exact file path and line numbers.'
    : '';
  const feedbackSection =
    feedbackList.length > 0
      ? `### PRIOR TEST / REVIEW FAILURES TO ADDRESS\n${feedbackList.map((f) => `- ${f}`).join('\n')}${coverageGuidance}`
      : '';

  const orgContext = options.devOrg
    ? `Connected Sandbox Org: ${options.devOrg} (Always inspect local workspace files first. Local Apex/metadata files not yet on the org are valid test targets — write complete unit tests against them and ALWAYS use sf_cli validate_with_tests — NOT run_apex_tests — so all local Developer-modified classes/fields/metadata are validated together with your tests. If an allowed test file in ALLOWED FILES does not exist locally yet, it is a NEW test class to CREATE directly with write_project_file + companion -meta.xml — do NOT fail or abort because retrieving it from the org returns "not found").`
    : 'Offline Workspace Mode (no org connected; set cliValidationExecuted=false, write complete Apex tests, and set passed=true if all tests are written with no code defects — do NOT set passed=false solely because org compilation/execution is unavailable offline).';

  const sfEnabled = options.features?.salesforce ?? true;
  const agentforceEnabled = sfEnabled && (options.features?.agentforce ?? true);
  const SF_SKILLS = new Set([
    'agentforce-dx',
    'automation-flow-generate',
    'dx-code-analyzer-run',
    'experience-lwc-generate',
    'flows',
    'triggers',
  ]);
  const testerSkills = Array.from(new Set([...policy.requiredSkills, ...policy.allowedOptionalSkills])).filter((s) => {
    if (!sfEnabled && (SF_SKILLS.has(s) || s.startsWith('platform-'))) return false;
    if (!agentforceEnabled && s === 'agentforce-dx') return false;
    return true;
  });
  const skillIndexSection = await indexRoleSkills(adapter.workspaceRoot, testerSkills, { role: 'tester' });

  const isRetry = feedbackList.length > 0 || cycle > 1;
  const userPrompt = buildTesterPackageUserPrompt({
    testPkg,
    orgContext,
    skillIndexSection,
    handoverSections,
    modifiedWorkspaceSection,
    feedbackSection,
    isRetry,
  });

  const effectiveTier = resolveEffectiveTier('tester', {
    complexity: plan.complexity,
    hasRetryFeedback: feedbackList.length > 0,
    cycle,
  });

  let parsedReport: TesterReport;
  try {
    try {
      parsedReport = await generateValidatedJson(
        adapter,
        [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        trackedTools,
        TesterReportSchema,
        effectiveTier,
        `Tester verifying ${testPkg.title} (${testPkg.id})`,
        Math.max(1, options.maxJsonAttempts ?? 3),
        {
          role: 'tester',
          packageId: testPkg.id,
          attemptNumber: cycle,
          complexity: plan.complexity,
          fileCount: testPkg.allowedFiles.length,
          specialty: 'apex-test',
          flowMode: 'sdd',
          ...(feedbackList.length > 0
            ? { escalationReason: 'test_or_validation_failure', previousAttemptFailed: true }
            : {}),
        }
      );
    } catch (err: unknown) {
      if (err instanceof PipelineAbortedError || adapter.signal?.aborted) {
        adapter.lifecycle?.emitAgentUpdate({
          run_id: adapter.runId,
          agent_id: testPkg.id,
          role: 'tester',
          status: 'aborted',
          detail: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
      const detail = err instanceof Error ? err.message : String(err);
      const errorSummary = `Tester failed for "${testPkg.id}": ${detail}`;
      adapter.onPackageStatus?.({
        packageId: testPkg.id,
        kind: 'tester',
        title: testPkg.title,
        specialty: 'apex-test',
        status: 'failed',
        cycle,
        errorSummary,
      });
      adapter.lifecycle?.emitAgentUpdate({
        run_id: adapter.runId,
        agent_id: testPkg.id,
        role: 'tester',
        status: 'failed',
        detail: errorSummary,
      });
      throw new Error(errorSummary);
    }

    adapter.onPackageStatus?.({
      packageId: testPkg.id,
      kind: 'tester',
      title: testPkg.title,
      specialty: 'apex-test',
      status: parsedReport.passed ? 'passed' : 'failed',
      cycle,
      errorSummary: parsedReport.passed ? undefined : parsedReport.testsSummary,
    });
    adapter.lifecycle?.emitAgentUpdate({
      run_id: adapter.runId,
      agent_id: testPkg.id,
      role: 'tester',
      status: parsedReport.passed ? 'completed' : 'failed',
      detail: parsedReport.testsSummary,
    });
    const icon = parsedReport.passed ? 'PASSED' : 'FAILED';
    adapter.streamText(
      `- **Tester** [${icon}] **${testPkg.title}** (\`${testPkg.id}\`) — mocking: ${parsedReport.mockingPatternUsed}\n`
    );

    return parsedReport;
  } finally {
    baseAdapter.unregisterAgentAbortSignal?.(testPkg.id);
  }
}

export async function runTesterSwarm(
  testPackages: TestPackage[],
  brief: ArchitectBrief,
  plan: SwarmPlan,
  testerRoleMd: string,
  adapter: IdeHostAdapter,
  options: TesterSwarmOptions
): Promise<TesterReport[]> {
  const maxConcurrency = options.maxConcurrency ?? 2;
  const queue = [...testPackages];
  const reports: TesterReport[] = [];
  const running = new Set<Promise<SwarmTaskOutcome>>();
  const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
  const harnessConfig =
    options.harnessConfig ?? (await loadHarnessConfig(adapter.workspaceRoot).catch(() => undefined));
  const effectiveFlowId =
    options.flowId ?? (harnessConfig?.autonomy?.mode === 'spec-to-pr' ? 'factory-sdd' : 'sdd');
  const testerPolicy = resolveRolePolicy('tester', harnessConfig, effectiveFlowId);
  const roleReferences = await loadRoleReferences(adapter.workspaceRoot, testerPolicy.references);
  const testerReportJsonSchema = toCompactPromptSchemaJson(TesterReportSchema);
  const designSection = formatDesignDecisionsSection(
    brief.designDecisions,
    plan.designDecisions,
    [...(brief.openQuestions ?? []), ...(plan.openQuestions ?? [])]
  );
  const scopeInstruction = options.salesforceScope
    ? buildSalesforceScopePromptInstruction(options.salesforceScope)
    : '';
  const roleFingerprint = getRoleScopedFingerprint(
    adapter.workspaceRoot,
    'tester',
    options.projectFingerprint
  );
  const testerTurnEfficiency =
    'TURN EFFICIENCY (TARGET 2-3 TURNS TOTAL): Turn 1: batch ALL read_project_file, search_project_files, and (only if needed) load_skill calls in parallel in ONE turn. Turn 2: batch ALL write_project_file / edit_project_file calls for your test files in parallel in ONE turn. Turn 3: run verification if connected to an org, then return your TesterReport JSON immediately.';
  const attachedSummary = options.attachedSection
    ? 'ATTACHED REFERENCE FILES: Stakeholder reference attachments were incorporated into the ArchitectBrief specification above.'
    : '';
  const sharedTesterSystemPrompt = [
    testerRoleMd,
    roleReferences,
    roleFingerprint,
    scopeInstruction,
    testerPolicy.extraInstructions ? `## Flow-Specific Policy Instructions\n${testerPolicy.extraInstructions}` : '',
    testerTurnEfficiency,
    '=== AUTHORITATIVE SPECIFICATION (FROM BUSINESS DEVELOPER — SOLE SOURCE OF TRUTH) ===',
    `FEATURE: ${brief.featureTitle}`,
    `BUSINESS SUMMARY: ${brief.businessSummary}`,
    `USER STORY: ${brief.userStory}`,
    `ACCEPTANCE CRITERIA:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
    `FUNCTIONAL REQUIREMENTS:\n${brief.functionalRequirements.map((r) => `- ${r}`).join('\n')}`,
    brief.nonFunctionalRequirements.length > 0
      ? `NON-FUNCTIONAL REQUIREMENTS:\n${brief.nonFunctionalRequirements.map((r) => `- ${r}`).join('\n')}`
      : '',
    brief.edgeCases.length > 0 ? `EDGE CASES:\n${brief.edgeCases.map((e) => `- ${e}`).join('\n')}` : '',
    brief.assumptions.length > 0
      ? `ASSUMPTIONS:\n${brief.assumptions.map((a) => `- ${a}`).join('\n')}`
      : '',
    attachedSummary,
    `ARCHITECTURE SUMMARY: ${plan.architectureSummary}`,
    `DETECTED CODEBASE MOCKING PATTERN (MUST FOLLOW): ${plan.detectedMockingPattern}`,
    designSection,
    `OUTPUT SCHEMA (TesterReport):\n${testerReportJsonSchema}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const cycle = options.cycle ?? 1;

  emitInitialPackageStatuses(adapter, 'tester', testPackages, cycle);

  try {
    while (queue.length > 0 || running.size > 0) {
      assertNotAborted(adapter);
      while (queue.length > 0 && running.size < maxConcurrency) {
        const testPkg = queue.shift()!;
        const task: Promise<SwarmTaskOutcome> = runSingleTesterPackage({
          testPkg,
          plan,
          systemPrompt: sharedTesterSystemPrompt,
          policy: testerPolicy,
          adapter,
          options,
          packagePrefixes: sfdxInfo.packagePrefixes,
          cycle,
        })
          .then(
            (report): SwarmTaskOutcome => {
              reports.push(report);
              return { ok: true, packageId: testPkg.id };
            },
            (error: unknown): SwarmTaskOutcome => ({ ok: false, packageId: testPkg.id, error })
          )
          .finally(() => {
            running.delete(task);
          });

        running.add(task);
      }

      if (running.size > 0) {
        const outcome = await Promise.race(running);
        if (!outcome.ok) {
          const settledRest =
            running.size > 0 ? await Promise.allSettled(Array.from(running)) : [];
          const abortErr = findAbortError(outcome.error, settledRest);
          if (abortErr) {
            throw abortErr;
          }
          throw new SwarmPartialFailureError({
            failedPackageId: outcome.packageId,
            cause: outcome.error,
            completedReports: [...reports],
          });
        }
      }
    }

    return reports;
  } finally {
    if (running.size > 0) {
      await Promise.allSettled(Array.from(running));
    }
  }
}
