import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  ValidationQuarantineCategory,
  ValidationQuarantineConfig,
} from '../../config/schemas/qualityConfig';
import { createGitWorktree, isGitRepo, removeGitWorktree } from '../../tools/gitTools';
import type { QualityToolRunResult } from '../../tools/qualityTools';
import { computeBlastRadius, type MetadataDependencyGraph } from '../dependencyGraph';

export type QuarantineReason = 'unrelated_to_diff' | 'pre_existing_on_base_branch';
export type { ValidationQuarantineCategory };

export interface QuarantinedValidationFailure {
  category: ValidationQuarantineCategory;
  identifier: string;
  /** Backwards-compatible display alias for `identifier`. */
  testName: string;
  className?: string;
  methodName?: string;
  filePath?: string;
  ruleOrCode?: string;
  message: string;
  reason: QuarantineReason;
  evidence: string;
  quarantinedAt: string;
}

export type QuarantinedTestFailure = QuarantinedValidationFailure;

export interface ValidationFailureCandidate {
  category?: ValidationQuarantineCategory;
  className?: string;
  methodName?: string;
  testName?: string;
  filePath?: string;
  ruleOrCode?: string;
  message: string;
  stackTrace?: string;
}

export type TestFailureCandidate = ValidationFailureCandidate;

export interface DiffTestImpact {
  changedFiles: Set<string>;
  impactedFiles: Set<string>;
  changedStems: Set<string>;
  impactedTests: Set<string>;
}

function normalizePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').trim().toLowerCase();
}

function extractStem(filePath: string): string {
  const norm = normalizePath(filePath).replace(/-meta\.xml$/i, '');
  const base = norm.split('/').pop() ?? '';
  return base.replace(/\.[a-z0-9]+$/i, '');
}

function isTestFilePath(filePath: string): boolean {
  const norm = normalizePath(filePath);
  return (
    /(?:test|_test)\.cls$/i.test(norm) ||
    /\.test\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(norm) ||
    /__tests__\//i.test(norm)
  );
}

/**
 * Builds the deterministic set of diff-impacted files, test classes/names, and changed
 * component stems using the local metadata dependency graph and changed file list.
 */
export function classifyDiffImpactedTests(
  changedFiles: string[],
  depGraph?: MetadataDependencyGraph
): DiffTestImpact {
  const normalizedChanged = new Set<string>();
  const impactedFiles = new Set<string>();
  const changedStems = new Set<string>();
  const impactedTests = new Set<string>();

  for (const file of changedFiles) {
    const norm = normalizePath(file);
    if (!norm) continue;
    normalizedChanged.add(norm);
    impactedFiles.add(norm);
    const stem = extractStem(norm);
    if (stem) {
      changedStems.add(stem);
      if (isTestFilePath(norm)) {
        impactedTests.add(stem);
      }
    }
  }

  if (depGraph) {
    const blast = computeBlastRadius(depGraph, changedFiles);
    for (const impFile of blast.impactedFiles) {
      const normImp = normalizePath(impFile);
      if (normImp) impactedFiles.add(normImp);
    }
    for (const testCls of blast.impactedTestClasses) {
      impactedTests.add(testCls.toLowerCase());
    }
    for (const comp of [
      ...blast.seedComponents,
      ...blast.callers,
      ...blast.callees,
      ...blast.impactedTriggers,
      ...blast.impactedFlows,
      ...blast.impactedValidationRules,
    ]) {
      const stem = comp.includes(':') ? comp.split(':').pop()! : comp;
      if (stem) {
        changedStems.add(stem.toLowerCase());
      }
    }
  }

  return {
    changedFiles: normalizedChanged,
    impactedFiles,
    changedStems,
    impactedTests,
  };
}

export interface ImpactCheckResult {
  impacted: boolean;
  ambiguous: boolean;
  reason: string;
}

function matchesAnyPath(targetNorm: string, pathSet: Set<string>): boolean {
  if (!targetNorm) return false;
  if (pathSet.has(targetNorm)) return true;
  for (const p of pathSet) {
    if (p.endsWith(`/${targetNorm}`) || targetNorm.endsWith(`/${p}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Deterministically determines whether a validation failure (unit test, class validation,
 * or quality gate finding) is impacted by the current diff, ambiguous, or proven unrelated.
 */
export function checkFailureDiffImpact(
  failure: ValidationFailureCandidate,
  impact: DiffTestImpact,
  failClosedOnAmbiguity: boolean
): ImpactCheckResult {
  const classLower = (failure.className ?? '').trim().toLowerCase();
  const testNameLower = (failure.testName ?? '').trim().toLowerCase();
  const fileLower = failure.filePath ? normalizePath(failure.filePath) : '';

  if (!classLower && !testNameLower && !fileLower) {
    return {
      impacted: failClosedOnAmbiguity,
      ambiguous: true,
      reason: 'Failure has no className, testName, or filePath metadata.',
    };
  }

  if (fileLower && matchesAnyPath(fileLower, impact.changedFiles)) {
    return {
      impacted: true,
      ambiguous: false,
      reason: `File "${failure.filePath}" was modified in the current diff.`,
    };
  }

  if (fileLower && matchesAnyPath(fileLower, impact.impactedFiles)) {
    return {
      impacted: true,
      ambiguous: false,
      reason: `File "${failure.filePath}" is in the diff blast radius.`,
    };
  }

  const fileStem = fileLower ? extractStem(fileLower) : '';
  if (fileStem && impact.changedStems.has(fileStem)) {
    return {
      impacted: true,
      ambiguous: false,
      reason: `File "${failure.filePath}" matches an impacted component stem "${fileStem}".`,
    };
  }

  if (classLower && impact.impactedTests.has(classLower)) {
    return {
      impacted: true,
      ambiguous: false,
      reason: `Test class "${failure.className}" is in the diff blast radius.`,
    };
  }

  if (testNameLower) {
    const testStem = extractStem(testNameLower).replace(/\..*$/, '');
    if (impact.impactedTests.has(testNameLower) || (testStem && impact.impactedTests.has(testStem))) {
      return {
        impacted: true,
        ambiguous: false,
        reason: `Test "${failure.testName}" is in the diff blast radius.`,
      };
    }
  }

  if (classLower && impact.changedStems.has(classLower)) {
    return {
      impacted: true,
      ambiguous: false,
      reason: `Component "${failure.className}" matches a modified/impacted component stem.`,
    };
  }

  const stackLower = (failure.stackTrace ?? '').toLowerCase();
  const msgLower = failure.message.toLowerCase();
  for (const stem of impact.changedStems) {
    if (!stem) continue;
    if (
      stackLower.includes(`class.${stem}.`) ||
      stackLower.includes(`trigger.${stem}`) ||
      stackLower.includes(`/${stem}.`) ||
      msgLower.includes(`class.${stem}.`) ||
      msgLower.includes(`trigger.${stem}`)
    ) {
      return {
        impacted: true,
        ambiguous: false,
        reason: `Failure stacktrace/message references modified component "${stem}".`,
      };
    }
  }

  if (failClosedOnAmbiguity && !failure.stackTrace && !fileLower && impact.changedStems.size === 0) {
    return {
      impacted: true,
      ambiguous: true,
      reason: 'Insufficient diff/stacktrace/file context to prove failure is unrelated.',
    };
  }

  return {
    impacted: false,
    ambiguous: false,
    reason: 'Failure is outside diff blast radius and references no modified components.',
  };
}

export interface BaseBranchVerificationResult {
  verified: boolean;
  /** Lowercased identifiers/files/classes confirmed failing on the base branch. */
  failingOnBase: Set<string>;
  error?: string;
}

/**
 * Checks out `baseBranch` in a temporary detached Git worktree and runs `runBaseTests`
 * to deterministically prove whether candidate failures are pre-existing.
 */
export async function verifyFailuresOnBaseBranch(options: {
  repoRoot: string;
  baseBranch: string;
  testClasses: string[];
  runBaseTests: (worktreePath: string, items: string[]) => Promise<string[]>;
}): Promise<BaseBranchVerificationResult> {
  const { repoRoot, baseBranch, testClasses, runBaseTests } = options;
  if (testClasses.length === 0) {
    return { verified: true, failingOnBase: new Set() };
  }
  if (!(await isGitRepo(repoRoot))) {
    return {
      verified: false,
      failingOnBase: new Set(),
      error: 'Workspace is not a Git repository; cannot verify on base branch.',
    };
  }

  const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-quarantine-base-'));
  const worktreeDir = path.join(tmpBase, 'wt');

  try {
    await createGitWorktree(repoRoot, {
      worktreePath: worktreeDir,
      baseBranch,
      detach: true,
    });

    const failing = await runBaseTests(worktreeDir, testClasses);
    return {
      verified: true,
      failingOnBase: new Set(failing.map((f) => f.trim().toLowerCase()).filter(Boolean)),
    };
  } catch (err: unknown) {
    return {
      verified: false,
      failingOnBase: new Set(),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await removeGitWorktree(repoRoot, worktreeDir).catch(() => {});
    await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  }
}

export interface EvaluateQuarantineOptions<T extends ValidationFailureCandidate> {
  failures: T[];
  changedFiles: string[];
  depGraph?: MetadataDependencyGraph;
  config: ValidationQuarantineConfig;
  defaultCategory?: ValidationQuarantineCategory;
  verifyBaseBranch?: (candidateIdentifiers: string[]) => Promise<BaseBranchVerificationResult>;
}

export interface EvaluateQuarantineResult<T extends ValidationFailureCandidate> {
  quarantined: QuarantinedValidationFailure[];
  blocking: T[];
  skippedReason?: string;
}

export function formatCandidateIdentifier(f: ValidationFailureCandidate): string {
  if (f.className && f.methodName) {
    return `${f.className}.${f.methodName}`;
  }
  if (f.ruleOrCode && f.filePath) {
    return `${f.ruleOrCode}@${f.filePath}`;
  }
  return f.testName || f.filePath || f.className || 'unknown';
}

function buildLookupKeys(f: ValidationFailureCandidate): string[] {
  const keys = [
    formatCandidateIdentifier(f),
    f.className ?? '',
    f.testName ?? '',
    f.filePath ? normalizePath(f.filePath) : '',
    f.filePath ? extractStem(f.filePath) : '',
  ]
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set(keys));
}

/**
 * Evaluates validation failures across `unit_test`, `class_validation`, and `quality_gate`
 * using diff-aware impact analysis and optional base-branch verification.
 */
export async function evaluateValidationQuarantine<T extends ValidationFailureCandidate>(
  options: EvaluateQuarantineOptions<T>
): Promise<EvaluateQuarantineResult<T>> {
  const {
    failures,
    changedFiles,
    depGraph,
    config,
    defaultCategory = 'unit_test',
    verifyBaseBranch,
  } = options;

  if (!config.enabled || failures.length === 0) {
    return { quarantined: [], blocking: [...failures] };
  }

  const allowedCategories = new Set(config.appliesTo);
  const impact = classifyDiffImpactedTests(changedFiles, depGraph);
  const blocking: T[] = [];
  const candidates: Array<{ failure: T; category: ValidationQuarantineCategory; impactReason: string }> = [];

  for (const failure of failures) {
    const category = failure.category ?? defaultCategory;
    if (!allowedCategories.has(category)) {
      blocking.push(failure);
      continue;
    }

    const check = checkFailureDiffImpact(failure, impact, config.failClosedOnAmbiguity);
    if (check.impacted) {
      blocking.push(failure);
    } else {
      candidates.push({ failure, category, impactReason: check.reason });
    }
  }

  if (candidates.length === 0) {
    return { quarantined: [], blocking };
  }

  const quarantined: QuarantinedValidationFailure[] = [];
  const now = new Date().toISOString();

  if (config.verifyOnBaseBranch) {
    if (!verifyBaseBranch) {
      if (config.failClosedOnAmbiguity) {
        return {
          quarantined: [],
          blocking: [...failures],
          skippedReason: 'verifyOnBaseBranch=true but no base-branch verifier was available (fail-closed).',
        };
      }
      for (const { failure, category, impactReason } of candidates) {
        const identifier = formatCandidateIdentifier(failure);
        quarantined.push({
          category,
          identifier,
          testName: identifier,
          className: failure.className,
          methodName: failure.methodName,
          filePath: failure.filePath,
          ruleOrCode: failure.ruleOrCode,
          message: failure.message,
          reason: 'unrelated_to_diff',
          evidence: impactReason,
          quarantinedAt: now,
        });
      }
    } else {
      const candidateNames = Array.from(
        new Set(
          candidates
            .map((c) => c.failure.filePath || c.failure.className || c.failure.testName || '')
            .filter(Boolean)
        )
      );
      const baseRes = await verifyBaseBranch(candidateNames);

      if (!baseRes.verified) {
        if (config.failClosedOnAmbiguity) {
          return {
            quarantined: [],
            blocking: [...failures],
            skippedReason: `Base-branch verification failed (${baseRes.error ?? 'unknown error'}); failing closed.`,
          };
        }
        for (const { failure, category, impactReason } of candidates) {
          const identifier = formatCandidateIdentifier(failure);
          quarantined.push({
            category,
            identifier,
            testName: identifier,
            className: failure.className,
            methodName: failure.methodName,
            filePath: failure.filePath,
            ruleOrCode: failure.ruleOrCode,
            message: failure.message,
            reason: 'unrelated_to_diff',
            evidence: `${impactReason} (base-branch check unavailable: ${baseRes.error ?? 'n/a'})`,
            quarantinedAt: now,
          });
        }
      } else {
        for (const { failure, category, impactReason } of candidates) {
          const keys = buildLookupKeys(failure);
          const confirmedOnBase = keys.some((k) => baseRes.failingOnBase.has(k));

          if (confirmedOnBase) {
            const identifier = formatCandidateIdentifier(failure);
            quarantined.push({
              category,
              identifier,
              testName: identifier,
              className: failure.className,
              methodName: failure.methodName,
              filePath: failure.filePath,
              ruleOrCode: failure.ruleOrCode,
              message: failure.message,
              reason: 'pre_existing_on_base_branch',
              evidence: `Confirmed failing on base branch; ${impactReason}`,
              quarantinedAt: now,
            });
          } else {
            blocking.push(failure);
          }
        }
      }
    }
  } else {
    for (const { failure, category, impactReason } of candidates) {
      const identifier = formatCandidateIdentifier(failure);
      quarantined.push({
        category,
        identifier,
        testName: identifier,
        className: failure.className,
        methodName: failure.methodName,
        filePath: failure.filePath,
        ruleOrCode: failure.ruleOrCode,
        message: failure.message,
        reason: 'unrelated_to_diff',
        evidence: impactReason,
        quarantinedAt: now,
      });
    }
  }

  // Enforce maxQuarantinedFailures cap (fail-closed for excess failures)
  if (quarantined.length > config.maxQuarantinedFailures) {
    const allowed = quarantined.slice(0, config.maxQuarantinedFailures);
    const excessIds = new Set(quarantined.slice(config.maxQuarantinedFailures).map((q) => q.identifier));
    for (const { failure } of candidates) {
      if (excessIds.has(formatCandidateIdentifier(failure)) && !blocking.includes(failure)) {
        blocking.push(failure);
      }
    }
    return {
      quarantined: allowed,
      blocking,
      skippedReason: `Exceeded maxQuarantinedFailures=${config.maxQuarantinedFailures}; remaining failures kept blocking.`,
    };
  }

  return { quarantined, blocking };
}

export const evaluateTestFailureQuarantine = evaluateValidationQuarantine;

/**
 * Extracts file-scoped findings from a QualityToolRunResult for quarantine evaluation.
 * If findings exist without parseable file paths, returns an ambiguous candidate so
 * `failClosedOnAmbiguity` prevents silent quarantine.
 */
export function parseQualityToolFindings(result: QualityToolRunResult): ValidationFailureCandidate[] {
  if (result.status !== 'findings') {
    return [];
  }

  const candidates: ValidationFailureCandidate[] = [];
  const lines = result.details.split(/\r?\n/);
  const fileLineRegex = /([A-Za-z0-9_./\\-]+\.(?:cls|trigger|js|ts|tsx|html|xml))(?::(\d+))?(?::\d+)?\s*[-:]?\s*(.+)?/i;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(fileLineRegex);
    if (match) {
      candidates.push({
        category: 'quality_gate',
        filePath: match[1].replace(/\\/g, '/'),
        ruleOrCode: result.toolId,
        message: (match[3] || line).trim(),
      });
    }
  }

  if (candidates.length === 0) {
    candidates.push({
      category: 'quality_gate',
      ruleOrCode: result.toolId,
      message: result.summary,
    });
  }

  return candidates;
}
