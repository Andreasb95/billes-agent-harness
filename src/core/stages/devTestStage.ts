import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { DeveloperHandover } from '../../config/schemas/developerHandover';
import { SwarmPlan, TestPackage, WorkPackage } from '../../config/schemas/swarmPlan';
import { TesterDefect, TesterReport } from '../../config/schemas/testerReport';
import { commitBranchChanges, getChangedFilesBetweenBranches } from '../../tools/gitTools';
import { runLwcBrowserQaGate } from '../../tools/lwcBrowserVerifyTool';
import { createLwcJestTool } from '../../tools/lwcJestTool';
import { detectLocalDependencyHints } from '../../tools/validationScope';
import { formatChangedFiles } from '../../utils/codeFormatter';
import { execSf } from '../../utils/processRunner';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { CheckpointFailureEntry, recordCheckpointFailures, saveStepCheckpoint } from '../checkpointStore';
import { CircuitBreakerError, isSpecToPrMode } from '../autonomy';
import { buildLocalDependencyGraph, computeBlastRadius } from '../dependencyGraph';
import { routeFailuresToPackages } from '../gates/errorRouter';
import { runLocalMetadataPreflightGate } from '../gates/localMetadataPreflightGate';
import { runSalesforceValidationGate, ValidationGateResult } from '../gates/salesforceValidationGate';
import {
  evaluateValidationQuarantine,
  verifyFailuresOnBaseBranch,
} from '../gates/testImpactQuarantine';
import { runDeveloperSwarm, runTesterSwarm, DeveloperWorktreeResult } from '../swarmScheduler';
import { assertNotAborted } from '../telemetry';
import { resolveDeveloperBlockers } from './blockerResolutionStage';
import { coordinateDeveloperWorktrees, synthesizeTestPackagesFromDeveloperOutput } from './coordinatorStage';
import { SpecSession } from '../specStore';
import {
  requiresUnitTests,
  resolveEffectiveDeployTestPlan,
  type TestStepStatus,
} from '../salesforceScope';
import { PipelineContext, persistSession } from './pipelineHelpers';

export interface DevTestCycleState {
  devOrg?: string;
  retrievedFiles: Set<string>;
  developerSummaries: Map<string, string>;
  developerHandovers: DeveloperHandover[];
  handoverWarnings: string[];
  createdFiles: Set<string>;
  developerWorkedFilesByPackage: Map<string, Set<string>>;
  activeDevPackages: WorkPackage[];
  activeTestPackages: TestPackage[];
  devFeedbackByPackage: Map<string, string[]>;
  testFeedbackByPackage: Map<string, string[]>;
  latestTesterReports: TesterReport[];
  latestValidationResult?: ValidationGateResult;
  testStepStatus?: TestStepStatus;
}

export function shouldResumeDirectlyAtTester(
  plan: SwarmPlan,
  session?: SpecSession,
  resumeFailureContext?: string,
  explicitResumeFrom?: string
): boolean {
  const explicitTarget = explicitResumeFrom?.trim().toLowerCase();
  if (explicitTarget === 'developer') {
    return false;
  }
  if (!session || !resumeFailureContext || plan.testPackages.length === 0) {
    return false;
  }

  const handovers = session.developerHandovers ?? [];
  const allDevelopersCompleted = plan.developerPackages.every((pkg) =>
    handovers.some(
      (h) => h.packageId === pkg.id && h.status !== 'blocked' && h.blockers.length === 0
    )
  );
  if (!allDevelopersCompleted) {
    return false;
  }

  const reports = session.testerReports ?? [];
  const hasDeveloperDefects = reports.some((r) => r.defectsForDeveloper.length > 0);
  if (hasDeveloperDefects) {
    return false;
  }

  const reachedTesterPreviously =
    reports.length > 0 ||
    /\b(tester|coverage|apex test|lwc-browser-qa|sfdx-lwc-jest)\b/i.test(resumeFailureContext);
  return reachedTesterPreviously;
}

/**
 * Creates the initial mutable state shared across development, test, and review-repair cycles,
 * hydrating any previously persisted files/summaries when resuming an interrupted spec.
 */
export function createDevTestCycleState(
  plan: SwarmPlan,
  devOrg: string | undefined,
  retrievedFiles: Set<string>,
  session?: SpecSession,
  resumeFailureContext?: string,
  explicitResumeFrom?: string
): DevTestCycleState {
  const workedFilesByPackage = new Map<string, Set<string>>();
  for (const [pkgId, files] of Object.entries(session?.workedFilesByPackage ?? {})) {
    workedFilesByPackage.set(pkgId, new Set(files));
  }
  const developerSummaries = new Map<string, string>(Object.entries(session?.developerSummaries ?? {}));
  const devFeedbackByPackage = new Map<string, string[]>();
  const testFeedbackByPackage = new Map<string, string[]>();

  if (resumeFailureContext) {
    const resumeBanner = `PREVIOUS RUN FAILURE CONTEXT (address this root cause on resume):\n${resumeFailureContext}`;
    for (const pkg of plan.developerPackages) {
      const handover = (session?.developerHandovers ?? []).find((h) => h.packageId === pkg.id);
      const handoverNote =
        handover && (handover.status === 'blocked' || handover.blockers.length > 0)
          ? `Prior blocker on ${pkg.id}: ${handover.blockers.map((b) => b.question).join('; ') || handover.summary}`
          : undefined;
      devFeedbackByPackage.set(pkg.id, [resumeBanner, ...(handoverNote ? [handoverNote] : [])]);
    }
    for (const tp of plan.testPackages) {
      const report = (session?.testerReports ?? []).find((r) => r.packageId === tp.id);
      const reportNote =
        report && !report.passed ? `Prior test failure on ${tp.id}: ${report.testsSummary}` : undefined;
      testFeedbackByPackage.set(tp.id, [resumeBanner, ...(reportNote ? [reportNote] : [])]);
    }
  }

  const resumeAtTester = shouldResumeDirectlyAtTester(
    plan,
    session,
    resumeFailureContext,
    explicitResumeFrom
  );

  return {
    devOrg,
    retrievedFiles,
    developerSummaries,
    developerHandovers: session?.developerHandovers ?? [],
    handoverWarnings: [],
    createdFiles: new Set<string>(session?.createdFiles ?? []),
    developerWorkedFilesByPackage: workedFilesByPackage,
    activeDevPackages: resumeAtTester ? [] : plan.developerPackages,
    activeTestPackages: plan.testPackages,
    devFeedbackByPackage,
    testFeedbackByPackage,
    latestTesterReports: session?.testerReports ?? [],
    latestValidationResult: undefined,
  };
}

function syncCycleStateToSession(state: DevTestCycleState, session: SpecSession): void {
  session.retrievedFiles = Array.from(state.retrievedFiles);
  session.createdFiles = Array.from(state.createdFiles);
  session.workedFilesByPackage = Object.fromEntries(
    Array.from(state.developerWorkedFilesByPackage.entries()).map(([k, set]) => [k, Array.from(set)])
  );
  session.developerSummaries = Object.fromEntries(state.developerSummaries.entries());
}

/**
 * Returns the deduplicated list of files worked on by developer and tester packages.
 */
export function collectWorkedOnFiles(
  plan: SwarmPlan,
  createdFiles: Set<string>,
  workedFilesByPackage?: Map<string, Set<string>>
): string[] {
  return Array.from(
    new Set([
      ...plan.developerPackages.flatMap((p) => p.allowedFiles),
      ...plan.testPackages.flatMap((p) => p.allowedFiles),
      ...Array.from(workedFilesByPackage?.values() ?? []).flatMap((set) => Array.from(set)),
      ...createdFiles,
    ])
  );
}

export async function computeFilesContentHash(workspaceRoot: string, relFiles: string[]): Promise<string> {
  const hash = crypto.createHash('sha256');
  for (const rel of [...relFiles].sort()) {
    hash.update(rel);
    try {
      const content = await fs.readFile(path.resolve(workspaceRoot, rel));
      hash.update(content);
    } catch {
      hash.update('<missing>');
    }
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * Normalizes and sorts a list of relative source file paths for set equality comparisons.
 */
export function normalizeSourceFileSet(files: string[]): string[] {
  return Array.from(
    new Set(
      files
        .map((f) => f.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim())
        .filter(Boolean)
    )
  ).sort();
}

/**
 * Determines whether a passing Developer Compile Gate result can be reused in place of
 * a redundant declarative-only `NoTestRun` validation call.
 */
export function canReuseDeclarativeCompileGate(options: {
  compileGate?: {
    result: ValidationGateResult;
    sourceDirs: string[];
    filesHash: string;
  };
  validationRequiresTests: boolean;
  testerRan: boolean;
  targetSourceDirs: string[];
  targetFilesHash: string;
}): boolean {
  const { compileGate, validationRequiresTests, testerRan, targetSourceDirs, targetFilesHash } = options;
  if (!compileGate || !compileGate.result.success) return false;
  if (validationRequiresTests || testerRan) return false;
  if (compileGate.filesHash !== targetFilesHash) return false;

  const prevNorm = normalizeSourceFileSet(compileGate.sourceDirs);
  const nextNorm = normalizeSourceFileSet(targetSourceDirs);
  if (prevNorm.length === 0 || prevNorm.length !== nextNorm.length) return false;
  for (let i = 0; i < prevNorm.length; i++) {
    if (prevNorm[i] !== nextNorm[i]) return false;
  }
  return true;
}

/**
 * Resolves Apex class names to relative `.cls` paths inside a workspace/worktree
 * (e.g. a detached base-branch worktree for quarantine verification).
 */
export async function resolveApexClassPathsInWorkspace(
  workspaceRoot: string,
  classNames: string[]
): Promise<{ sourceDirs: string[]; resolvedClasses: string[]; missingClasses: string[] }> {
  const index = await buildApexClassIndex(workspaceRoot);
  const sourceDirs: string[] = [];
  const resolvedClasses: string[] = [];
  const missingClasses: string[] = [];
  const seenPaths = new Set<string>();

  for (const raw of classNames) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const className = trimmed.includes('.') ? trimmed.split('.')[0] : trimmed;
    const hit = index.get(className.toLowerCase());
    if (hit) {
      if (!seenPaths.has(hit.relPath)) {
        seenPaths.add(hit.relPath);
        sourceDirs.push(hit.relPath);
      }
      if (!resolvedClasses.includes(hit.className)) {
        resolvedClasses.push(hit.className);
      }
    } else {
      missingClasses.push(className);
    }
  }

  return { sourceDirs, resolvedClasses, missingClasses };
}

/**
 * Extracts failing Apex test class and `ClassName.methodName` identifiers from
 * `sf apex run test --result-format json` stdout.
 */
export function parseApexRunTestFailures(stdout: string): string[] | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as {
      result?: {
        tests?: Array<{
          ApexClass?: { Name?: string };
          FullName?: string;
          MethodName?: string;
          Outcome?: string;
        }>;
      };
    };
    const tests = parsed.result?.tests;
    if (!Array.isArray(tests)) return undefined;
    const failing: string[] = [];
    for (const t of tests) {
      const outcome = String(t.Outcome ?? '').toLowerCase();
      if (!outcome || outcome === 'pass' || outcome === 'skip') continue;
      const fullName = typeof t.FullName === 'string' ? t.FullName : '';
      const className = t.ApexClass?.Name || (fullName ? fullName.split('.')[0] : '');
      const methodName =
        t.MethodName || (fullName.includes('.') ? fullName.split('.').slice(1).join('.') : '');
      if (className) failing.push(className);
      if (className && methodName) failing.push(`${className}.${methodName}`);
    }
    return failing;
  } catch {
    return undefined;
  }
}

function extractProductionApexNames(files: string[]): string[] {
  const names = new Set<string>();
  for (const f of files) {
    const m = f.match(/\/([A-Za-z0-9_]+)\.(cls|trigger)$/);
    if (m && !/Test$/i.test(m[1])) {
      names.add(m[1]);
    }
  }
  return Array.from(names);
}

async function hasLwcJestConfigured(workspaceRoot: string): Promise<boolean> {
  try {
    const pkgRaw = await fs.readFile(path.join(workspaceRoot, 'package.json'), 'utf-8');
    return pkgRaw.includes('sfdx-lwc-jest');
  } catch {
    return false;
  }
}

function buildFailureFingerprint(
  devErrors: Map<string, string[]>,
  testErrors: Map<string, string[]>,
  unmapped: string[]
): string {
  const parts = [
    ...Array.from(devErrors.entries()).map(([k, v]) => `D:${k}:${v.join('|')}`),
    ...Array.from(testErrors.entries()).map(([k, v]) => `T:${k}:${v.join('|')}`),
    ...unmapped.map((u) => `U:${u}`),
  ].sort();
  return crypto.createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 12);
}

function injectOscillationEscalation(feedbackMap: Map<string, string[]>): void {
  const notice =
    'REPEATED FAILURE ESCALATION: The exact same validation/test failure persisted from the previous cycle. Do NOT repeat the same patch — inspect exact line numbers, imports, and metadata XML structure and change your implementation approach.';
  for (const [pkgId, list] of feedbackMap.entries()) {
    feedbackMap.set(pkgId, [notice, ...list]);
  }
}

async function buildApexClassIndex(
  workspaceRoot: string
): Promise<Map<string, { className: string; relPath: string }>> {
  const index = new Map<string, { className: string; relPath: string }>();
  const skipDirs = new Set(['node_modules', '.git', '.harness', 'dist', '.sfdx', '.sf']);

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skipDirs.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.cls')) {
        const className = entry.name.slice(0, -4);
        const key = className.toLowerCase();
        if (!index.has(key)) {
          index.set(key, {
            className,
            relPath: path.relative(workspaceRoot, full).replace(/\\/g, '/'),
          });
        }
      }
    }
  }

  await walk(workspaceRoot);
  return index;
}

async function findExistingApexClassPath(
  workspaceRoot: string,
  className: string,
  precomputedIndex?: Map<string, { className: string; relPath: string }>
): Promise<{ className: string; relPath: string } | undefined> {
  const index = precomputedIndex ?? (await buildApexClassIndex(workspaceRoot));
  return index.get(className.toLowerCase());
}

async function findEquivalentExistingTestClass(
  workspaceRoot: string,
  plannedName: string,
  precomputedIndex?: Map<string, { className: string; relPath: string }>
): Promise<{ className: string; relPath: string } | undefined> {
  const index = precomputedIndex ?? (await buildApexClassIndex(workspaceRoot));
  const exact = index.get(plannedName.toLowerCase());
  if (exact) return exact;

  const base = plannedName
    .replace(/_?Tests?$/i, '')
    .replace(/^Test_?(?=[A-Za-z])/i, '');
  if (!base || base === plannedName) return undefined;

  for (const variant of [`${base}_Test`, `${base}Test`, `${base}Tests`, `${base}_Tests`, `Test${base}`, `Test_${base}`]) {
    if (variant.toLowerCase() === plannedName.toLowerCase()) continue;
    const hit = index.get(variant.toLowerCase());
    if (hit) return hit;
  }

  const compactBase = base.toLowerCase().replace(/_/g, '');
  for (const entry of index.values()) {
    const compact = entry.className.toLowerCase().replace(/_/g, '');
    if (compact !== compactBase && compact.includes('test') && compact.includes(compactBase)) {
      return entry;
    }
  }
  return undefined;
}

/**
 * Reconciles planned TestPackage testClassNames & allowedFiles with existing test classes on disk
 * (e.g. resolving `ConsentServiceTest` -> `ConsentService_Test` when `_Test` is used in the repo).
 */
export async function reconcileTestPackagesWithExistingClasses(
  workspaceRoot: string,
  testPackages: TestPackage[]
): Promise<boolean> {
  const classIndex = await buildApexClassIndex(workspaceRoot);
  let changed = false;
  for (const tp of testPackages) {
    const updatedNames: string[] = [];
    for (const rawName of tp.testClassNames) {
      const hit = await findEquivalentExistingTestClass(workspaceRoot, rawName, classIndex);
      if (hit && hit.className !== rawName) {
        changed = true;
        updatedNames.push(hit.className);
        const oldClsSuffix = `/${rawName}.cls`;
        const oldMetaSuffix = `/${rawName}.cls-meta.xml`;
        tp.allowedFiles = tp.allowedFiles.filter(
          (f) => !f.replace(/\\/g, '/').endsWith(oldClsSuffix) && !f.replace(/\\/g, '/').endsWith(oldMetaSuffix)
        );
        if (!tp.allowedFiles.includes(hit.relPath)) {
          tp.allowedFiles.push(hit.relPath);
        }
        const metaRel = `${hit.relPath}-meta.xml`;
        if (!tp.allowedFiles.includes(metaRel)) {
          tp.allowedFiles.push(metaRel);
        }
      } else {
        updatedNames.push(rawName);
      }
    }
    tp.testClassNames = Array.from(new Set(updatedNames));
  }
  return changed;
}

async function apexClassExistsInWorkspace(workspaceRoot: string, className: string): Promise<boolean> {
  return Boolean(await findExistingApexClassPath(workspaceRoot, className));
}

export async function requestMaxCyclesTestOverride(
  adapter: PipelineContext['adapter'],
  maxCycles: number,
  summaryMsgs: string[]
): Promise<boolean> {
  const details = summaryMsgs
    .slice(0, 12)
    .map((e) => `- ${e}`)
    .join('\n');

  const description = [
    `Development & Test validation did not pass after ${maxCycles} cycle(s):`,
    '',
    details || '- (No structured error details returned)',
    '',
    'Do you want to OVERRIDE these test/validation failures and continue to Code Review?',
  ].join('\n');

  return adapter.requestApproval(
    `Override Test Failure (Max ${maxCycles} Cycles)?`,
    description
  );
}

/**
 * Resolves planned Apex test class names against files actually present on disk.
 * Drops non-existent planned class names and includes any `@IsTest` classes
 * discovered in `workedFiles`.
 */
export async function resolveExistingApexTestClasses(
  workspaceRoot: string,
  plannedTestClasses: string[],
  workedFiles: string[]
): Promise<{ testClasses: string[]; skippedNonExistent: string[] }> {
  const discoveredTestClasses = new Set<string>();
  const workedClsByLower = new Map<string, string>();

  for (const rel of workedFiles) {
    const match = rel.replace(/\\/g, '/').match(/\/classes\/([A-Za-z0-9_]+)\.cls$/i);
    if (!match) continue;
    const className = match[1];
    workedClsByLower.set(className.toLowerCase(), className);
    try {
      const content = await fs.readFile(path.resolve(workspaceRoot, rel), 'utf-8');
      if (/@isTest\b|\btestMethod\b/i.test(content)) {
        discoveredTestClasses.add(className);
      }
    } catch {
      // Ignore unreadable files
    }
  }

  const resolved = new Set<string>(discoveredTestClasses);
  const skippedNonExistent: string[] = [];

  const clsIndex = await buildApexClassIndex(workspaceRoot);
  for (const rawName of plannedTestClasses) {
    const name = rawName.trim();
    if (!name) continue;
    if (workedClsByLower.has(name.toLowerCase())) {
      resolved.add(workedClsByLower.get(name.toLowerCase())!);
      continue;
    }
    if (await findExistingApexClassPath(workspaceRoot, name, clsIndex)) {
      resolved.add(name);
    } else {
      skippedNonExistent.push(name);
    }
  }

  return {
    testClasses: Array.from(resolved),
    skippedNonExistent,
  };
}
async function resolveUnmappedValidationBypass(
  adapter: PipelineContext['adapter'],
  ignoreAutomatically: boolean,
  gateLabel: string,
  result: ValidationGateResult,
  unmappedErrors: string[]
): Promise<boolean> {
  const details = [
    ...unmappedErrors,
    ...(unmappedErrors.length === 0 && result.rawErrorSummary ? [result.rawErrorSummary] : []),
  ]
    .slice(0, 12)
    .map((e) => `- ${e}`)
    .join('\n');

  if (ignoreAutomatically) {
    adapter.streamText(
      [
        `\n> **${gateLabel} — Unrelated Org Validation Error(s) Ignored:**`,
        '> All worked-on spec files have zero scoped errors. Continuing pipeline automatically with all packages intact past unrelated org error(s):',
        ...(details ? details.split('\n').map((line) => `> ${line}`) : ['> - (Unmapped org validation failure)']),
        '',
      ].join('\n')
    );
    return true;
  }

  const description = [
    `${gateLabel} failed with org validation error(s) outside your worked-on files (for example, pre-existing broken or dependent classes in the sandbox org):`,
    '',
    details || '- (No structured error details returned)',
    '',
    'Approve to **bypass** this org validation check and continue to the next stage, or Reject to stop.',
  ].join('\n');

  return adapter.requestApproval(`Bypass Unrelated Org Validation Errors? (${gateLabel})`, description, {
    requireHuman: true,
  });
}

async function filterExistingSourcePaths(workspaceRoot: string, paths: Iterable<string>): Promise<string[]> {
  const existing: string[] = [];
  for (const rel of paths) {
    const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean) continue;
    const exists = await fs
      .stat(path.resolve(workspaceRoot, clean))
      .then(() => true)
      .catch(() => false);
    if (exists) existing.push(clean);
  }
  return existing;
}

/**
 * Stage 4 & 5: Runs iterative Developer -> Pre-Flight -> Compile Gate -> Tester -> Validation/Coverage/Jest cycles.
 */
export async function runDevTestValidationCycle(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  initialPlan: SwarmPlan,
  state: DevTestCycleState,
  maxCycles: number
): Promise<void> {
  let plan = initialPlan;
  const { adapter, session, rolePrompts, harnessConfig } = ctx;
  const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
  const requireCompanionMeta = Boolean(state.devOrg || sfdxInfo.hasSfdxProjectJson);
  let previousFailureFingerprint: string | undefined;
  let consecutiveCoverageOnlyCycles = 0;

  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    assertNotAborted(adapter);
    adapter.onCycleUpdate?.(cycle, maxCycles);
    adapter.streamText(`\n### 4. Development & Testing Cycle (${cycle}/${maxCycles})\n`);

    if (state.activeDevPackages.length > 0) {
      const roundHandovers: DeveloperHandover[] = [];
      const worktreeResults: DeveloperWorktreeResult[] = [];
      const roundSummaries = await runDeveloperSwarm(
        state.activeDevPackages,
        brief,
        plan,
        rolePrompts.developer,
        adapter,
        {
          devOrg: state.devOrg,
          retrievedFiles: state.retrievedFiles,
          createdFiles: state.createdFiles,
          workedFilesByPackage: state.developerWorkedFilesByPackage,
          priorSummaries: state.developerSummaries,
          feedbackByPackage: state.devFeedbackByPackage,
          handovers: roundHandovers,
          handoverWarnings: state.handoverWarnings,
          maxToolCallsPerAgent: harnessConfig.budgets.maxToolCallsPerAgent,
          maxJsonAttempts: harnessConfig.retries.jsonSchemaAttempts,
          projectFingerprint: ctx.projectFingerprint,
          sandbox: harnessConfig.sandbox,
          workspaceCommands: harnessConfig.workspaceCommands,
          orgStrategy: harnessConfig.orgStrategy,
          features: harnessConfig.features,
          salesforceScope: ctx.salesforceScope ?? session.salesforceScope,
          fastApplyEnabled: harnessConfig.budgets.fastApplyEnabled,
          usePackageWorktrees: true,
          worktreeResults,
          bestOfN: harnessConfig.swarm?.bestOfN,
          cycle,
        }
      );
      for (const [id, summary] of roundSummaries) {
        state.developerSummaries.set(id, summary);
      }
      if (roundHandovers.length > 0) {
        const handoverByPkg = new Map(state.developerHandovers.map((h) => [h.packageId, h]));
        for (const h of roundHandovers) {
          handoverByPkg.set(h.packageId, h);
        }
        const mergedHandovers = Array.from(handoverByPkg.values());
        state.developerHandovers = mergedHandovers;
        session.developerHandovers = mergedHandovers;
      }

      const coordResult = await coordinateDeveloperWorktrees({
        primaryWorkspaceRoot: adapter.workspaceRoot,
        plan,
        state,
        worktreeResults,
        handovers: roundHandovers,
        packagePrefixes: sfdxInfo.packagePrefixes,
      });
      if (coordResult.mergedFiles.length > 0) {
        adapter.streamText(
          `- **Coordinator** merged ${coordResult.mergedFiles.length} file(s) from ${worktreeResults.length} developer worktree(s).\n`
        );
      }
      if (coordResult.synthesizedTestPackages) {
        session.plan = plan;
        await persistSession(adapter, session);
        adapter.streamText(
          `- **Coordinator** synthesized ${coordResult.testPackages.length} test package(s) from merged developer deliverables.\n`
        );
      }
      if (coordResult.conflicts.length > 0) {
        if (cycle < maxCycles) {
          const conflictFeedback = new Map<string, string[]>();
          const affectedIds = new Set<string>();
          for (const c of coordResult.conflicts) {
            for (const id of [c.pkgA, c.pkgB]) {
              affectedIds.add(id);
              conflictFeedback.set(id, [...(conflictFeedback.get(id) ?? []), c.message]);
            }
          }
          state.activeDevPackages = plan.developerPackages.filter((p) => affectedIds.has(p.id));
          state.devFeedbackByPackage = conflictFeedback;
          adapter.streamText(
            `\n> **Coordinator Merge Conflict:** Routing ${coordResult.conflicts.length} conflict(s) back to developers.\n`
          );
          continue;
        }
        throw new Error(
          `Coordinator worktree merge conflict(s): ${coordResult.conflicts.map((c) => c.message).join('; ')}`
        );
      }

      syncCycleStateToSession(state, session);
      await persistSession(adapter, session);
      for (const pkg of state.activeDevPackages) {
        await saveStepCheckpoint(adapter.workspaceRoot, session, {
          stage: 'development-and-test',
          role: 'developer',
          packageId: pkg.id,
          label: `Developer ${pkg.id} (cycle ${cycle})`,
        }).catch(() => {});
      }

      if (roundHandovers.length > 0) {
        const blockerOutcome = await resolveDeveloperBlockers(
          ctx,
          brief,
          plan,
          roundHandovers,
          state.devFeedbackByPackage
        );
        if (blockerOutcome.action === 'stop') {
          throw new Error('Pipeline stopped at Developer blocker resolution gate.');
        }
        if (blockerOutcome.updatedPlan) {
          plan = blockerOutcome.updatedPlan;
          session.plan = plan;
          state.activeTestPackages = plan.testPackages;
          await persistSession(adapter, session);
        }
        if (blockerOutcome.guidanceByPackage.size > 0 && cycle < maxCycles) {
          state.activeDevPackages = plan.developerPackages.filter((p) =>
            blockerOutcome.guidanceByPackage.has(p.id)
          );
          if (state.activeDevPackages.length === 0) {
            state.activeDevPackages = plan.developerPackages;
          }
          state.devFeedbackByPackage = blockerOutcome.guidanceByPackage;
          continue;
        }
        if (
          cycle >= maxCycles &&
          roundHandovers.every((h) => h.status === 'blocked') &&
          blockerOutcome.action !== 'continue'
        ) {
          const blockedIds = roundHandovers.map((h) => h.packageId).join(', ');
          adapter.streamText(
            `\n> **Pipeline Stopped Before Tester:** All developer package(s) (${blockedIds}) remained blocked after final cycle ${cycle}/${maxCycles}.\n`
          );
          throw new Error(
            `All developer packages (${blockedIds}) remained blocked after final cycle ${cycle}/${maxCycles}; stopping before Tester.`
          );
        }
      }

      const devFiles = Array.from(
        new Set([
          ...plan.developerPackages.flatMap((p) => p.allowedFiles),
          ...Array.from(state.developerWorkedFilesByPackage.values()).flatMap((set) => Array.from(set)),
          ...state.createdFiles,
        ])
      );
      await formatChangedFiles(adapter.workspaceRoot, devFiles, {
        autoFormat: harnessConfig.formatting?.autoFormat ?? true,
        maxLineLength: harnessConfig.formatting?.maxLineLength ?? 120,
      });
      const checkpoint = await commitBranchChanges(
        adapter.workspaceRoot,
        `chore(billes-harness): developer checkpoint cycle ${cycle}`,
        devFiles
      );
      if (checkpoint.committed) {
        adapter.streamText(`- ${checkpoint.message}\n`);
      }

      // Fast local millisecond pre-flight check on developer XML & companion -meta.xml files before CLI compile
      if ((harnessConfig.features?.salesforce ?? true) && harnessConfig.validation.enforceLocalMetadataPreflight) {
        const preflight = await runLocalMetadataPreflightGate(adapter.workspaceRoot, devFiles, {
          requireCompanionMeta,
        });
        if (!preflight.success) {
          await recordCheckpointFailures(
            adapter.workspaceRoot,
            session.id,
            preflight.failures.map((f) => ({
              source: 'preflight' as const,
              code: f.componentType || 'PREFLIGHT_FAILURE',
              message: f.problem,
              files: [f.filePath || f.fullName || 'unknown'],
            }))
          ).catch(() => {});
        }
        if (!preflight.success) {
          const preflightRepair = routeFailuresToPackages(
            plan.developerPackages,
            plan.testPackages,
            {
              success: false,
              componentFailures: preflight.failures,
              testFailures: [],
              coverageWarnings: [],
            },
            [],
            state.developerWorkedFilesByPackage
          );
          if (cycle < maxCycles && preflightRepair.developerPackagesToRerun.length > 0) {
            adapter.streamText(
              `\nLocal metadata pre-flight caught ${preflight.failures.length} issue(s) in <15ms — returning directly to Developer...\n`
            );
            state.activeDevPackages = preflightRepair.developerPackagesToRerun;
            state.devFeedbackByPackage = preflightRepair.brokenDeveloperPackages;
            continue;
          }
          if (cycle === maxCycles && preflightRepair.developerPackagesToRerun.length > 0) {
            const summaryItems = preflight.failures.map((f) => `${f.filePath}: ${f.problem}`);
            if (isSpecToPrMode(harnessConfig)) {
              throw new CircuitBreakerError(
                'MAX_DEV_RETRIES',
                `Local metadata pre-flight did not pass after ${maxCycles} cycles.`,
                summaryItems
              );
            }
            const overridden = await requestMaxCyclesTestOverride(adapter, maxCycles, summaryItems);
            if (!overridden) {
              throw new Error(
                `Local metadata pre-flight failed after ${maxCycles} cycles:\n- ${summaryItems.join('\n- ')}`
              );
            }
            adapter.streamText(
              `\n> **Human Override Approved:** Continuing despite local pre-flight issue(s) after ${maxCycles} cycle(s).\n`
            );
          }
        }
      }
    }

    // Quick compile gate for developer files before Tester handover
    let passedDevCompileGate:
      | {
          result: ValidationGateResult;
          sourceDirs: string[];
          filesHash: string;
        }
      | undefined;

    if ((harnessConfig.features?.salesforce ?? true) && state.devOrg && state.activeDevPackages.length > 0) {
      const candidateDevDirs = Array.from(
        new Set([
          ...plan.developerPackages.flatMap((p) => p.allowedFiles),
          ...Array.from(state.developerWorkedFilesByPackage.values()).flatMap((set) => Array.from(set)),
          ...state.createdFiles,
        ])
      );
      const devSourceDirs = await filterExistingSourcePaths(adapter.workspaceRoot, candidateDevDirs);
      if (devSourceDirs.length === 0) {
        adapter.streamText('No existing developer files found on disk — skipping compile check.\n');
      } else {
        adapter.reportProgress(`Compiling developer metadata against "${state.devOrg}"...`);
        const compileGate = await runSalesforceValidationGate(adapter.workspaceRoot, state.devOrg, {
          sourceDirs: devSourceDirs,
        });

        if (!compileGate.success) {
          const compileDepGraph = await buildLocalDependencyGraph(adapter.workspaceRoot).catch(() => undefined);
          const compileRepair = routeFailuresToPackages(
            plan.developerPackages,
            plan.testPackages,
            compileGate,
            [],
            state.developerWorkedFilesByPackage,
            compileDepGraph
          );
          if (compileRepair.developerPackagesToRerun.length > 0 && cycle < maxCycles) {
            adapter.streamText(
              `\nCompile validation failed in ${compileRepair.brokenDeveloperPackages.size} developer package(s) — returning to Developer...\n`
            );
            state.activeDevPackages = compileRepair.developerPackagesToRerun;
            state.devFeedbackByPackage = compileRepair.brokenDeveloperPackages;
            continue;
          }
          if (compileRepair.developerPackagesToRerun.length > 0 && cycle === maxCycles) {
            const summaryItems = Array.from(compileRepair.brokenDeveloperPackages.values()).flat();
            if (isSpecToPrMode(harnessConfig)) {
              throw new CircuitBreakerError(
                'MAX_DEV_RETRIES',
                `Developer compile validation failed on final cycle ${cycle}/${maxCycles}.`,
                summaryItems
              );
            }
            const overridden = await requestMaxCyclesTestOverride(adapter, maxCycles, summaryItems);
            if (!overridden) {
              throw new Error(
                `Developer compile validation failed after ${maxCycles} cycles:\n- ${summaryItems.join('\n- ')}`
              );
            }
            adapter.streamText(
              `\n> **Human Override Approved:** Continuing despite Developer compile error(s) after ${maxCycles} cycle(s).\n`
            );
          } else {
          const bypassed = await resolveUnmappedValidationBypass(
            adapter,
            harnessConfig.validation.ignoreUnrelatedValidationErrors ?? false,
            'Developer Compile Gate',
            compileGate,
            compileRepair.unmappedErrors
          );
          if (bypassed) {
            if (!(harnessConfig.validation.ignoreUnrelatedValidationErrors ?? false)) {
              adapter.streamText(
                '\n> **Compile Gate Bypass Approved:** Continuing past unrelated org validation error(s).\n'
              );
            }
          } else if (
            !(adapter.skipTests || session.skipTests) &&
            plan.testPackages.length > 0 &&
            cycle < maxCycles
          ) {
            adapter.streamText(
              '\nUnmapped compile errors detected — routing to Tester for diagnosis before stopping...\n'
            );
            const diagMsg = `Unmapped compile error(s) — diagnose root cause and report defects:\n${compileGate.rawErrorSummary}`;
            const diagMap = new Map<string, string[]>();
            for (const tp of plan.testPackages) {
              diagMap.set(tp.id, [diagMsg]);
            }
            state.testFeedbackByPackage = diagMap;
            state.activeTestPackages = plan.testPackages;
          } else {
            throw new Error(`Salesforce compile gate failed with unmapped errors: ${compileGate.rawErrorSummary}`);
          }
          }
        } else {
          passedDevCompileGate = {
            result: compileGate,
            sourceDirs: devSourceDirs,
            filesHash: await computeFilesContentHash(adapter.workspaceRoot, devSourceDirs),
          };
          adapter.streamText('Developer compile check passed.\n');
        }
      }
    }

    const sfEnabled = harnessConfig.features?.salesforce ?? true;
    const skipTests = Boolean(adapter.skipTests || session.skipTests);
    const trackedWorkedFiles = collectWorkedOnFiles(plan, state.createdFiles, state.developerWorkedFilesByPackage);
    const gitChangedFiles = session.baseBranch
      ? await getChangedFilesBetweenBranches(adapter.workspaceRoot, session.baseBranch).catch(() => [])
      : [];
    const changedFilesForGate = Array.from(new Set([...trackedWorkedFiles, ...gitChangedFiles]));
    const needsUnitTests = sfEnabled ? requiresUnitTests(changedFilesForGate) : false;

    const currentScope = ctx.salesforceScope ?? session.salesforceScope ?? 'apex';
    if (currentScope === 'declarative' && needsUnitTests) {
      session.salesforceScope = 'mixed';
      ctx.salesforceScope = 'mixed';
      await persistSession(adapter, session);
      adapter.streamText(
        '\n> **Post-Gate Override:** Opgaven startede som `declarative`, men mindst én `.cls`- eller `.trigger`-fil blev ændret — aktiverer unit test-fasen (`requiresUnitTests = true`).\n'
      );
    }

    if (skipTests) {
      state.testStepStatus = 'skipped';
      session.testStepStatus = 'skipped';
      await persistSession(adapter, session);
      adapter.streamText('\n**skipTests enabled** — skipping Tester swarm and Apex test execution.\n');
      return;
    }

    let testerRanThisCycle = false;

    if (!needsUnitTests) {
      state.testStepStatus = 'skipped';
      session.testStepStatus = 'skipped';
      await persistSession(adapter, session);
      adapter.streamText(
        '\n**Rent deklarativ ændring (`requiresUnitTests = false`)** — springer Apex Tester-swarm over (`testStepStatus: skipped`, tæller som `passed` i Definition of Done).\n'
      );
    } else {
      if (state.activeTestPackages.length === 0 && plan.testPackages.length === 0) {
        const synthesized = await synthesizeTestPackagesFromDeveloperOutput({
          plan,
          handovers: state.developerHandovers,
          workedFilesByPackage: state.developerWorkedFilesByPackage,
          packagePrefixes: sfdxInfo.packagePrefixes,
          workspaceRoot: adapter.workspaceRoot,
        });
        if (synthesized.length > 0) {
          plan.testPackages = synthesized;
          session.plan = plan;
          state.activeTestPackages = synthesized;
          if (ctx.resumeFailureContext) {
            const resumeBanner = `PREVIOUS RUN FAILURE CONTEXT (address this root cause on resume):\n${ctx.resumeFailureContext}`;
            for (const tp of synthesized) {
              if (!state.testFeedbackByPackage.has(tp.id)) {
                state.testFeedbackByPackage.set(tp.id, [resumeBanner]);
              }
            }
          }
          await persistSession(adapter, session);
        }
      }

      if (state.activeTestPackages.length > 0) {
        const reconciled = await reconcileTestPackagesWithExistingClasses(
          adapter.workspaceRoot,
          state.activeTestPackages
        );
        if (reconciled) {
          await persistSession(adapter, session);
        }
      }

      // Handover to Tester Swarm
      if (state.activeTestPackages.length > 0) {
        testerRanThisCycle = true;
        state.latestTesterReports = await runTesterSwarm(
          state.activeTestPackages,
          brief,
          plan,
          rolePrompts.tester,
          adapter,
          {
            devOrg: state.devOrg,
            retrievedFiles: state.retrievedFiles,
            createdFiles: state.createdFiles,
            developerWorkedFilesByPackage: state.developerWorkedFilesByPackage,
            developerSummaries: state.developerSummaries,
            feedbackByPackage: state.testFeedbackByPackage,
            maxToolCallsPerAgent: harnessConfig.budgets.maxToolCallsPerAgent,
            cycle,
            maxJsonAttempts: harnessConfig.retries.jsonSchemaAttempts,
            projectFingerprint: ctx.projectFingerprint,
            attachedSection: ctx.attachedSection,
            sandbox: harnessConfig.sandbox,
            workspaceCommands: harnessConfig.workspaceCommands,
            orgStrategy: harnessConfig.orgStrategy,
            features: harnessConfig.features,
            salesforceScope: ctx.salesforceScope ?? session.salesforceScope,
            fastApplyEnabled: harnessConfig.budgets.fastApplyEnabled,
          }
        );
        session.testerReports = state.latestTesterReports;
        const testerFiles = Array.from(
          new Set([
            ...state.activeTestPackages.flatMap((p) => p.allowedFiles),
            ...state.latestTesterReports.flatMap((r) => r.testClassesCreatedOrUpdated),
          ])
        );
        await formatChangedFiles(adapter.workspaceRoot, testerFiles, {
          autoFormat: harnessConfig.formatting?.autoFormat ?? true,
          maxLineLength: harnessConfig.formatting?.maxLineLength ?? 120,
        });
        for (const tf of testerFiles) {
          const exists = await fs
            .stat(path.resolve(adapter.workspaceRoot, tf))
            .then((s) => s.isFile())
            .catch(() => false);
          if (exists) {
            state.createdFiles.add(tf);
          }
        }
        syncCycleStateToSession(state, session);
        await persistSession(adapter, session);
        for (const tp of state.activeTestPackages) {
          await saveStepCheckpoint(adapter.workspaceRoot, session, {
            stage: 'development-and-test',
            role: 'tester',
            packageId: tp.id,
            label: `Tester ${tp.id} (cycle ${cycle})`,
          }).catch(() => {});
        }
      }
    }

    // Collect Tester-reported defects for Developers.
    // Separate explicit code defects (`defectsForDeveloper`) from unattributed `passed=false` flags
    // so unrelated org CLI compile/validation errors do not masquerade as Developer/Tester bugs when
    // deterministic validation confirms zero scoped errors and all acceptance criteria are covered.
    const unattributedFailedReports: TesterReport[] = [];
    const testerDefects: TesterDefect[] = state.latestTesterReports.flatMap((r) => {
      if (r.defectsForDeveloper.length > 0) {
        return r.defectsForDeveloper;
      }
      if (!r.passed) {
        const isOfflineUnverifiedOnly =
          !state.devOrg &&
          !r.cliValidationExecuted &&
          /(offline|no org|not verified|unverified|cannot compile|cannot execute)/i.test(r.testsSummary);
        if (isOfflineUnverifiedOnly) {
          adapter.streamText(
            `\n- Note (${r.packageId}): ${r.testsSummary} (treated as offline pass since no code defects were reported).\n`
          );
          return [];
        }
        const hasFailedAc = r.acceptanceCriteriaCoverage?.some((ac) => ac.status === 'failed');
        if (state.devOrg && !hasFailedAc) {
          unattributedFailedReports.push(r);
          return [];
        }
        return [{ filePath: r.testClassesCreatedOrUpdated[0] ?? 'force-app', reason: r.testsSummary }];
      }
      return [];
    });

    const allWorkedFiles = collectWorkedOnFiles(plan, state.createdFiles, state.developerWorkedFilesByPackage);

    // Run independent post-Tester deterministic gates concurrently (local pre-flight, LWC Jest, LWC Browser-QA)
    const touchedLwcFiles = allWorkedFiles.filter((f) => /\/lwc\/[A-Za-z0-9_]+\//.test(f));
    const lwcNames = Array.from(
      new Set(
        touchedLwcFiles
          .map((f) => f.match(/\/lwc\/([A-Za-z0-9_]+)\//)?.[1])
          .filter((n): n is string => Boolean(n))
      )
    );

    const shouldRunPreflight = sfEnabled && harnessConfig.validation.enforceLocalMetadataPreflight;
    const shouldRunLwcJest =
      sfEnabled &&
      harnessConfig.validation.enforceLwcJest &&
      touchedLwcFiles.length > 0 &&
      (await hasLwcJestConfigured(adapter.workspaceRoot));
    const shouldRunLwcBrowserQa =
      sfEnabled && harnessConfig.validation.enforceLwcBrowserQa && lwcNames.length > 0;

    if (shouldRunLwcJest && shouldRunLwcBrowserQa) {
      adapter.reportProgress(
        `Running post-Tester deterministic gates in parallel (pre-flight, LWC Jest, Browser-QA for ${lwcNames.join(', ')})...`
      );
    } else if (shouldRunLwcJest) {
      adapter.reportProgress(`Running deterministic LWC Jest tests (${lwcNames.join(', ')})...`);
    } else if (shouldRunLwcBrowserQa) {
      adapter.reportProgress(`Running LWC Browser-QA gate (${lwcNames.join(', ')})...`);
    }

    const [preflightResult, jestRes, browserQa] = await Promise.all([
      shouldRunPreflight
        ? runLocalMetadataPreflightGate(adapter.workspaceRoot, allWorkedFiles, {
            requireCompanionMeta,
          })
        : Promise.resolve(undefined),
      shouldRunLwcJest
        ? (createLwcJestTool(adapter.workspaceRoot, harnessConfig.sandbox).execute({
            testPathPattern: lwcNames.join('|'),
            coverage: false,
          }) as Promise<{
            passed: boolean;
            summary?: { numTotalTests: number; numPassedTests: number; numFailedTests: number };
            output: string;
            failedTests?: Array<{ testFilePath: string; fullName: string; failureMessages: string[] }>;
          }>)
        : Promise.resolve(undefined),
      shouldRunLwcBrowserQa
        ? runLwcBrowserQaGate(adapter.workspaceRoot, lwcNames, {
            targetOrg: state.devOrg,
            sandbox: harnessConfig.sandbox,
          })
        : Promise.resolve(undefined),
    ]);

    // Aggregate results in deterministic order: 1) Local Pre-flight, 2) LWC Jest, 3) LWC Browser-QA
    let preflightFailures: ValidationGateResult['componentFailures'] = [];
    if (preflightResult) {
      preflightFailures = preflightResult.failures;
      if (!preflightResult.success && preflightFailures.length > 0) {
        await recordCheckpointFailures(
          adapter.workspaceRoot,
          session.id,
          preflightFailures.map((f) => ({
            source: 'preflight' as const,
            code: f.componentType || 'PREFLIGHT_FAILURE',
            message: f.problem,
            files: [f.filePath || f.fullName || 'unknown'],
          }))
        ).catch(() => {});
      }
    }

    if (jestRes) {
      if (!jestRes.passed) {
        const isRunnerUnavailable =
          !jestRes.summary &&
          /\b(not found|enoent|is not recognized|could not determine executable|cannot find module|command not found|enotfound|eai_again)\b/i.test(
            jestRes.output
          );
        if (isRunnerUnavailable) {
          adapter.streamText(
            `\n> **Deterministic LWC Jest Gate Skipped:** \`sfdx-lwc-jest\` is unavailable in this workspace (\`${jestRes.output.split(/\r?\n/)[0]?.slice(0, 140) || 'missing runner'}\`).\n`
          );
        } else {
          const failedPath = jestRes.failedTests?.[0]?.testFilePath?.replace(/\\/g, '/');
          const matchedLwc = failedPath
            ? touchedLwcFiles.find((f) => {
                const comp = f.match(/\/lwc\/([A-Za-z0-9_]+)\//)?.[1];
                return Boolean(comp && failedPath.includes(`/lwc/${comp}/`));
              })
            : undefined;
          testerDefects.push({
            filePath: matchedLwc ?? touchedLwcFiles[0],
            testName: jestRes.failedTests?.[0]?.fullName ?? 'sfdx-lwc-jest',
            reason: `LWC Jest suite failed:\n${jestRes.output.slice(0, 1500)}`,
          });
        }
      } else {
        adapter.streamText('Deterministic LWC Jest gate passed.\n');
      }
    }

    if (browserQa) {
      if (!browserQa.passed) {
        const errorIssues = browserQa.issues.filter((i) => i.severity === 'error');
        const firstError = errorIssues[0];
        const detailLines = errorIssues
          .slice(0, 5)
          .map((i) => `- [${i.category}] ${i.filePath}${i.line ? `:${i.line}` : ''}: ${i.message}`)
          .join('\n');
        testerDefects.push({
          filePath: firstError?.filePath ?? touchedLwcFiles[0],
          testName: 'lwc-browser-qa',
          reason: detailLines ? `${browserQa.summary}\n${detailLines}` : browserQa.summary,
        });
      } else {
        adapter.streamText(`LWC Browser-QA gate passed (${browserQa.mode}).\n`);
      }
    }

    // Deterministic Salesforce Validation Gate with Apex Tests & Coverage (scoped strictly to worked-on files)
    if (sfEnabled && state.devOrg && preflightFailures.length === 0) {
      const allTestClasses = Array.from(new Set(plan.testPackages.flatMap((tp) => tp.testClassNames)));
      const devOnlyFiles = Array.from(
        new Set([...plan.developerPackages.flatMap((p) => p.allowedFiles), ...state.createdFiles])
      );
      const requiredApexClasses = extractProductionApexNames(devOnlyFiles);

      const requiredTriggerNames = harnessConfig.validation.requireTriggerCoverage
        ? allWorkedFiles
            .map((f) => f.match(/\/([A-Za-z0-9_]+)\.trigger$/)?.[1])
            .filter((n): n is string => Boolean(n))
        : [];
      const existingWorkedFiles = await filterExistingSourcePaths(adapter.workspaceRoot, allWorkedFiles);
      if (existingWorkedFiles.length === 0) {
        adapter.streamText('No existing worked-on files found on disk — skipping Salesforce validation gate.\n');
        state.latestValidationResult = undefined;
      } else {
        const { testClasses: resolvedTestClasses, skippedNonExistent } = await resolveExistingApexTestClasses(
          adapter.workspaceRoot,
          allTestClasses,
          existingWorkedFiles
        );
        if (skippedNonExistent.length > 0) {
          adapter.streamText(
            `Skipped non-existent planned test class(es) not found in workspace: ${skippedNonExistent.join(', ')}\n`
          );
        }

        // Include any existing @IsTest classes in the repo that directly cover the worked-on classes/triggers
        const combinedTestSet = new Set<string>(resolvedTestClasses);
        let depGraph: Awaited<ReturnType<typeof buildLocalDependencyGraph>> | undefined;
        let extraImpacted: string[] = [];
        try {
          depGraph = await buildLocalDependencyGraph(adapter.workspaceRoot);
          if (harnessConfig.validation.scopeToChangedAndBlastRadius ?? true) {
            const blast = computeBlastRadius(depGraph, existingWorkedFiles);
            extraImpacted = blast.impactedTestClasses.filter((cls) => !combinedTestSet.has(cls));
            if (extraImpacted.length > 0) {
              for (const cls of extraImpacted) {
                combinedTestSet.add(cls);
              }
              adapter.streamText(
                `Including impacted repository test class(es) for coverage verification: ${extraImpacted.join(', ')}\n`
              );
            }
          }
        } catch {
          // Non-fatal: continue with resolvedTestClasses if dependency scan fails
        }
        const effectiveTestClasses = Array.from(combinedTestSet);
        const validationPlan = resolveEffectiveDeployTestPlan({
          changedFiles: existingWorkedFiles,
          additionalTestClasses: effectiveTestClasses,
        });

        if (!validationPlan.requiresTests) {
          const currentFilesHash = await computeFilesContentHash(adapter.workspaceRoot, existingWorkedFiles);
          if (
            canReuseDeclarativeCompileGate({
              compileGate: passedDevCompileGate,
              validationRequiresTests: validationPlan.requiresTests,
              testerRan: testerRanThisCycle,
              targetSourceDirs: existingWorkedFiles,
              targetFilesHash: currentFilesHash,
            }) &&
            passedDevCompileGate
          ) {
            state.latestValidationResult = passedDevCompileGate.result;
            const jobNote = passedDevCompileGate.result.jobId
              ? ` (reusing validated job \`${passedDevCompileGate.result.jobId}\` for Quick-Deploy)`
              : '';
            adapter.reportProgress(
              `Skipped redundant declarative Salesforce validation on "${state.devOrg}"${jobNote}.`
            );
            adapter.streamText(
              `\n- **Validation Deduplicated:** Reused passing Developer Compile Gate result on unchanged declarative file set${jobNote}.\n`
            );
          } else {
            adapter.reportProgress(
              `Running deterministic Salesforce metadata validation (NoTestRun) on "${state.devOrg}"...`
            );
            state.latestValidationResult = await runSalesforceValidationGate(adapter.workspaceRoot, state.devOrg, {
              sourceDirs: existingWorkedFiles,
              testLevel: 'NoTestRun',
              minCoveragePct: 0,
              requiredApexClasses: [],
              requiredTriggerNames: [],
            });
          }
        } else {
          const testSummary =
            validationPlan.testLevel === 'RunSpecifiedTests'
              ? validationPlan.testClasses.join(', ')
              : 'RunLocalTests';
          adapter.reportProgress(
            `Running deterministic Salesforce validation & Apex tests (${testSummary}) on "${state.devOrg}"...`
          );
          state.latestValidationResult = await runSalesforceValidationGate(adapter.workspaceRoot, state.devOrg, {
            sourceDirs: existingWorkedFiles,
            testLevel: validationPlan.testLevel,
            ...(validationPlan.testLevel === 'RunSpecifiedTests'
              ? { testClasses: validationPlan.testClasses }
              : {}),
            minCoveragePct: harnessConfig.validation.minApexCoveragePct,
            requiredApexClasses,
            requiredTriggerNames,
          });
        }

        // Unified Diff-Aware Validation Impact Analysis & Pre-Existing Failure Quarantine
        const quarantineCfg = harnessConfig.validation.quarantine;
        if (
          quarantineCfg?.enabled &&
          !state.latestValidationResult.success &&
          (state.latestValidationResult.testFailures.length > 0 ||
            state.latestValidationResult.componentFailures.length > 0)
        ) {
          const gitChanged = session.baseBranch
            ? await getChangedFilesBetweenBranches(adapter.workspaceRoot, session.baseBranch).catch(() => [])
            : [];
          const diffFiles = gitChanged.length > 0 ? gitChanged : existingWorkedFiles;
          const newlyQuarantined: NonNullable<typeof session.quarantinedFailures> = [];

          if (
            quarantineCfg.appliesTo.includes('unit_test') &&
            state.latestValidationResult.testFailures.length > 0
          ) {
            const testQ = await evaluateValidationQuarantine({
              failures: state.latestValidationResult.testFailures.map((tf) => ({
                ...tf,
                category: 'unit_test' as const,
              })),
              changedFiles: diffFiles,
              depGraph,
              config: quarantineCfg,
              defaultCategory: 'unit_test',
              verifyBaseBranch:
                quarantineCfg.verifyOnBaseBranch && session.baseBranch && state.devOrg
                  ? (candidateTestNames) =>
                      verifyFailuresOnBaseBranch({
                        repoRoot: adapter.workspaceRoot,
                        baseBranch: session.baseBranch!,
                        testClasses: candidateTestNames,
                        runBaseTests: async (wtPath, classes) => {
                          const normalizedClasses = Array.from(
                            new Set(
                              classes
                                .map((c) => (c.includes('.') ? c.split('.')[0] : c).trim())
                                .filter(Boolean)
                            )
                          );
                          const { sourceDirs } = await resolveApexClassPathsInWorkspace(wtPath, normalizedClasses);
                          if (sourceDirs.length > 0) {
                            const baseGate = await runSalesforceValidationGate(wtPath, state.devOrg!, {
                              sourceDirs,
                              testClasses: normalizedClasses,
                            });
                            return baseGate.testFailures.flatMap((tf) => [
                              tf.className,
                              `${tf.className}.${tf.methodName}`,
                            ]);
                          }
                          if (normalizedClasses.length === 0) {
                            return [];
                          }
                          // Fallback when candidate test classes do not exist locally on the base branch:
                          // run them directly against the org via `sf apex run test`.
                          const sfRes = await execSf(
                            [
                              'apex',
                              'run',
                              'test',
                              '--tests',
                              ...normalizedClasses,
                              '--target-org',
                              state.devOrg!,
                              '--result-format',
                              'json',
                              '--wait',
                              '15',
                            ],
                            wtPath,
                            16 * 60_000
                          );
                          const parsedFailures = parseApexRunTestFailures(sfRes.stdout);
                          if (!parsedFailures) {
                            throw new Error(
                              `Base-branch Apex test fallback failed for [${normalizedClasses.join(', ')}]: ${sfRes.stderr.trim() || 'no parseable JSON result'}`
                            );
                          }
                          return parsedFailures;
                        },
                      })
                  : undefined,
            });
            if (testQ.quarantined.length > 0) {
              newlyQuarantined.push(...testQ.quarantined);
              state.latestValidationResult.testFailures = testQ.blocking;
            }
          }

          if (
            quarantineCfg.appliesTo.includes('class_validation') &&
            state.latestValidationResult.componentFailures.length > 0
          ) {
            const compCandidates = state.latestValidationResult.componentFailures.map((cf) => ({
              raw: cf,
              category: 'class_validation' as const,
              filePath: cf.filePath,
              className: cf.fullName,
              ruleOrCode: cf.componentType,
              message: cf.problem,
            }));
            const compQ = await evaluateValidationQuarantine({
              failures: compCandidates,
              changedFiles: diffFiles,
              depGraph,
              config: quarantineCfg,
              defaultCategory: 'class_validation',
              verifyBaseBranch:
                quarantineCfg.verifyOnBaseBranch && session.baseBranch && state.devOrg
                  ? (candidatePaths) =>
                      verifyFailuresOnBaseBranch({
                        repoRoot: adapter.workspaceRoot,
                        baseBranch: session.baseBranch!,
                        testClasses: candidatePaths,
                        runBaseTests: async (wtPath, paths) => {
                          const existingBasePaths = await filterExistingSourcePaths(wtPath, paths);
                          if (existingBasePaths.length === 0) {
                            return [];
                          }
                          const baseGate = await runSalesforceValidationGate(wtPath, state.devOrg!, {
                            sourceDirs: existingBasePaths,
                          });
                          return baseGate.componentFailures.flatMap((cf) =>
                            [cf.filePath, cf.fullName].filter(Boolean)
                          );
                        },
                      })
                  : undefined,
            });
            if (compQ.quarantined.length > 0) {
              newlyQuarantined.push(...compQ.quarantined);
              state.latestValidationResult.componentFailures = compQ.blocking.map((b) => b.raw);
            }
          }

          if (newlyQuarantined.length > 0) {
            const existingMap = new Map(
              (session.quarantinedFailures ?? []).map((q) => [q.identifier ?? q.testName, q])
            );
            for (const q of newlyQuarantined) {
              existingMap.set(q.identifier, q);
            }
            session.quarantinedFailures = Array.from(existingMap.values());
            await persistSession(adapter, session);

            adapter.streamText(
              `\n> **Quarantined ${newlyQuarantined.length} Pre-Existing / Unrelated Validation Failure(s):**\n${newlyQuarantined
                .map((q) => `> - [${q.category}] \`${q.identifier}\` (${q.reason}): ${q.evidence}`)
                .join('\n')}\n`
            );

            if (
              state.latestValidationResult.componentFailures.length === 0 &&
              state.latestValidationResult.testFailures.length === 0 &&
              state.latestValidationResult.coverageWarnings.length === 0
            ) {
              state.latestValidationResult.success = true;
            }
          }
        }

        // If validation failed because an extraImpacted pre-existing repo test class (not part of plan.testPackages)
        // failed compilation or assertions without any spec production class/trigger in its stacktrace,
        // automatically re-validate strictly with the spec's own resolvedTestClasses.
        if (
          !state.latestValidationResult.success &&
          extraImpacted.length > 0 &&
          resolvedTestClasses.length > 0 &&
          (harnessConfig.validation.ignoreUnrelatedValidationErrors ?? false)
        ) {
          const extraLower = new Set(extraImpacted.map((c) => c.toLowerCase()));
          const prodStemsLower = new Set(
            [...requiredApexClasses, ...requiredTriggerNames].map((c) => c.toLowerCase())
          );
          const hasExtraImpactedFailure =
            state.latestValidationResult.componentFailures.some((cf) =>
              extraLower.has((cf.fullName ?? '').toLowerCase())
            ) ||
            state.latestValidationResult.testFailures.some((tf) => {
              if (!extraLower.has(tf.className.toLowerCase())) return false;
              const lowerStack = (tf.stackTrace ?? '').toLowerCase();
              for (const stem of prodStemsLower) {
                if (lowerStack.includes(`class.${stem}.`) || lowerStack.includes(`trigger.${stem}`)) {
                  return false;
                }
              }
              return true;
            });

          if (hasExtraImpactedFailure) {
            adapter.streamText(
              `\n> **Excluding Broken Unrelated Repo Test(s) (${extraImpacted.join(', ')}):** Re-running Salesforce validation strictly with spec test class(es) (${resolvedTestClasses.join(', ')})...\n`
            );
            state.latestValidationResult = await runSalesforceValidationGate(adapter.workspaceRoot, state.devOrg, {
              sourceDirs: existingWorkedFiles,
              testClasses: resolvedTestClasses,
              minCoveragePct: harnessConfig.validation.minApexCoveragePct,
              requiredApexClasses,
              requiredTriggerNames,
            });
          }
        }

        if (state.latestValidationResult.success && state.latestValidationResult.jobId) {
          session.validatedDeployJob = {
            jobId: state.latestValidationResult.jobId,
            targetOrg: state.devOrg,
            filesHash: await computeFilesContentHash(adapter.workspaceRoot, existingWorkedFiles),
            validatedAt: new Date().toISOString(),
          };
          await persistSession(adapter, session);
        }
      }
    } else if (preflightFailures.length > 0) {
      state.latestValidationResult = {
        success: false,
        componentFailures: preflightFailures,
        testFailures: [],
        coverageWarnings: [],
        rawErrorSummary: `Local metadata pre-flight failed with ${preflightFailures.length} error(s).`,
      };
    } else {
      state.latestValidationResult = undefined;
    }

    // If deterministic org validation could not run (e.g. preflight failed), preserve any unattributed Tester failures
    if (!state.latestValidationResult && unattributedFailedReports.length > 0) {
      for (const r of unattributedFailedReports) {
        testerDefects.push({
          filePath: r.testClassesCreatedOrUpdated[0] ?? 'force-app',
          reason: r.testsSummary,
        });
      }
    }

    const validationFailed = Boolean(state.latestValidationResult && !state.latestValidationResult.success);
    if (!validationFailed && testerDefects.length === 0) {
      if (needsUnitTests) {
        state.testStepStatus = 'passed';
        session.testStepStatus = 'passed';
        await persistSession(adapter, session);
      }
      adapter.streamText(
        needsUnitTests
          ? '\n**Validation & Apex Tests Passed!**\n'
          : '\n**Metadata Validation Passed (Unit Tests: `skipped` -> `passed`)!**\n'
      );
      return;
    }

    // Emit structured TestGate failure telemetry to .harness/checkpoints/<specId>/failures.json
    const testGateEntries: CheckpointFailureEntry[] = [];
    if (state.latestValidationResult && !state.latestValidationResult.success) {
      for (const cf of state.latestValidationResult.componentFailures) {
        testGateEntries.push({
          source: 'test_gate',
          code: cf.componentType || 'SF_COMPONENT_FAILURE',
          message: cf.problem,
          files: [cf.filePath || cf.fullName || 'unknown'],
        });
      }
      for (const tf of state.latestValidationResult.testFailures) {
        testGateEntries.push({
          source: 'test_gate',
          code: 'APEX_TEST_FAILURE',
          message: `${tf.className}.${tf.methodName}: ${tf.message}`,
          files: [tf.className],
        });
      }
      for (const cw of state.latestValidationResult.coverageWarnings) {
        testGateEntries.push({
          source: 'test_gate',
          code: 'APEX_COVERAGE_WARNING',
          message: cw,
          files: allWorkedFiles,
        });
      }
      if (testGateEntries.length === 0 && state.latestValidationResult.rawErrorSummary) {
        testGateEntries.push({
          source: 'test_gate',
          code: 'SF_VALIDATION_FAILED',
          message: state.latestValidationResult.rawErrorSummary,
          files: allWorkedFiles,
        });
      }
    }
    for (const d of testerDefects) {
      testGateEntries.push({
        source: 'test_gate',
        code: d.testName === 'sfdx-lwc-jest' ? 'LWC_JEST_FAILED' : d.testName === 'lwc-browser-qa' ? 'LWC_BROWSER_QA_FAILED' : 'TESTER_DEFECT',
        message: d.reason,
        files: [d.filePath],
      });
    }
    if (testGateEntries.length > 0) {
      await recordCheckpointFailures(adapter.workspaceRoot, session.id, testGateEntries).catch(() => {});
    }

    const repairDepGraph = await buildLocalDependencyGraph(adapter.workspaceRoot).catch(() => undefined);
    const repair = routeFailuresToPackages(
      plan.developerPackages,
      plan.testPackages,
      state.latestValidationResult,
      testerDefects,
      state.developerWorkedFilesByPackage,
      repairDepGraph
    );

    if (state.latestValidationResult && !state.latestValidationResult.success && state.latestValidationResult.componentFailures.length > 0) {
      const depHints = await detectLocalDependencyHints({
        workspaceRoot: adapter.workspaceRoot,
        failures: state.latestValidationResult.componentFailures,
        allowedFiles: allWorkedFiles,
      }).catch(() => []);
      if (depHints.length > 0) {
        adapter.streamText(`\n> **Local Dependency Hint(s):**\n${depHints.map((h) => `> - ${h}`).join('\n')}\n`);
        for (const list of repair.brokenDeveloperPackages.values()) {
          list.push(...depHints);
        }
        for (const list of repair.brokenTestPackages.values()) {
          list.push(...depHints);
        }
      }
    }

    const currentFingerprint = buildFailureFingerprint(
      repair.brokenDeveloperPackages,
      repair.brokenTestPackages,
      repair.unmappedErrors
    );
    const isOscillating = previousFailureFingerprint === currentFingerprint;
    previousFailureFingerprint = currentFingerprint;

    const hasCoverageGap = Boolean(
      state.latestValidationResult &&
        ((state.latestValidationResult.coverageFailures?.length ?? 0) > 0 ||
          state.latestValidationResult.coverageWarnings.length > 0)
    );
    const isCoverageOnlyFailure =
      hasCoverageGap &&
      (state.latestValidationResult?.componentFailures.length ?? 0) === 0 &&
      (state.latestValidationResult?.testFailures.length ?? 0) === 0 &&
      testerDefects.length === 0;
    consecutiveCoverageOnlyCycles = isCoverageOnlyFailure ? consecutiveCoverageOnlyCycles + 1 : 0;

    if (isOscillating || consecutiveCoverageOnlyCycles >= 2) {
      adapter.streamText(
        consecutiveCoverageOnlyCycles >= 2 && !isOscillating
          ? '\n> **Repeated Coverage Gap Detected:** Escalating uncovered lines to Developer for testability/dead-code review alongside Tester retry.\n'
          : '\n> **Repeated Failure Detected:** Injecting oscillation-breaker escalation guidance into retry prompt.\n'
      );
      if (repair.developerPackagesToRerun.length === 0 && repair.testPackagesToRerun.length > 0) {
        const targetDevIds = new Set<string>(
          repair.testPackagesToRerun.flatMap((tp) => tp.targetDeveloperPackages)
        );
        const repeatedSummary = Array.from(repair.brokenTestPackages.values()).flat().slice(0, 5).join(' | ');
        const escalationMsg =
          consecutiveCoverageOnlyCycles >= 2
            ? `REPEATED COVERAGE FAILURE ESCALATION (${consecutiveCoverageOnlyCycles} cycles): Tester could not reach required Apex coverage (${repeatedSummary}). Inspect the uncovered lines in your production class/trigger: remove dead/unreachable branches, add @TestVisible on private helpers if needed, or introduce DI/mocking hooks so Tester can cover all branches.`
            : `REPEATED TESTER FAILURE ESCALATION: Tester failed identically across cycles (${repeatedSummary}). Inspect whether your production code or metadata is missing a variable, field, method, or behavior required by the tests.`;
        for (const devPkg of plan.developerPackages) {
          if (!targetDevIds.has(devPkg.id)) continue;
          const existing = repair.brokenDeveloperPackages.get(devPkg.id) ?? [];
          existing.push(escalationMsg);
          repair.brokenDeveloperPackages.set(devPkg.id, existing);
          if (!repair.developerPackagesToRerun.some((p) => p.id === devPkg.id)) {
            repair.developerPackagesToRerun.push(devPkg);
          }
        }
      }
      if (isOscillating) {
        injectOscillationEscalation(repair.brokenDeveloperPackages);
        injectOscillationEscalation(repair.brokenTestPackages);
      }
    }

    if (
      repair.developerPackagesToRerun.length === 0 &&
      repair.testPackagesToRerun.length === 0 &&
      (validationFailed || repair.unmappedErrors.length > 0)
    ) {
      const syntheticResult: ValidationGateResult = state.latestValidationResult ?? {
        success: false,
        componentFailures: [],
        testFailures: [],
        coverageWarnings: [],
        rawErrorSummary: repair.unmappedErrors.join('; '),
      };
      const bypassed = await resolveUnmappedValidationBypass(
        adapter,
        harnessConfig.validation.ignoreUnrelatedValidationErrors ?? false,
        'Salesforce Validation Gate',
        syntheticResult,
        repair.unmappedErrors
      );
      if (bypassed) {
        if (!(harnessConfig.validation.ignoreUnrelatedValidationErrors ?? false)) {
          adapter.streamText(
            '\n> **Validation Gate Bypass Approved:** Continuing to Review despite unrelated org validation error(s).\n'
          );
        }
        state.latestValidationResult = undefined;
        return;
      }
    }

    if (cycle === maxCycles) {
      const summaryItems = [
        ...Array.from(repair.brokenDeveloperPackages.values()).flat(),
        ...Array.from(repair.brokenTestPackages.values()).flat(),
        ...repair.unmappedErrors,
        state.latestValidationResult?.rawErrorSummary ?? '',
      ].filter(Boolean);

      if (isSpecToPrMode(harnessConfig)) {
        throw new CircuitBreakerError(
          'MAX_DEV_RETRIES',
          `Development & Test validation did not pass after ${maxCycles} cycles.`,
          summaryItems
        );
      }

      const overridden = await requestMaxCyclesTestOverride(adapter, maxCycles, summaryItems);
      if (overridden) {
        adapter.streamText(
          `\n> **Human Override Approved:** Continuing to Review despite test/validation failure(s) after ${maxCycles} cycle(s).\n`
        );
        return;
      }

      throw new Error(
        `Development & Test validation did not pass after ${maxCycles} cycles:\n- ${summaryItems.join('\n- ')}`
      );
    }

    if (repair.developerPackagesToRerun.length > 0) {
      adapter.streamText(
        `\nFailures detected — returning ${repair.developerPackagesToRerun.length} package(s) to Developer...\n`
      );
      state.activeDevPackages = repair.developerPackagesToRerun;
      state.activeTestPackages =
        repair.testPackagesToRerun.length > 0 ? repair.testPackagesToRerun : plan.testPackages;
      state.devFeedbackByPackage = repair.brokenDeveloperPackages;
      state.testFeedbackByPackage = repair.brokenTestPackages;
    } else if (repair.testPackagesToRerun.length > 0) {
      adapter.streamText(
        `\nTest-only failures detected — re-running ${repair.testPackagesToRerun.length} Tester package(s)...\n`
      );
      state.activeDevPackages = [];
      state.activeTestPackages = repair.testPackagesToRerun;
      state.devFeedbackByPackage = new Map();
      state.testFeedbackByPackage = repair.brokenTestPackages;
    } else {
      throw new Error(
        `Validation failed without package ownership: ${repair.unmappedErrors.join('; ') || state.latestValidationResult?.rawErrorSummary}`
      );
    }
  }
}
