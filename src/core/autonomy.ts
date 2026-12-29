import * as path from 'node:path';
import type { AutonomyPlanGuardrails, HarnessConfig } from '../config/schemas/qualityConfig';
import type { SwarmPlan } from '../config/schemas/swarmPlan';
import {
  commitAndPushBranch,
  createFeatureBranch,
  createOrGetPullRequest,
  getCurrentBranch,
  isGitRepo,
} from '../tools/gitTools';
import type { SpecSession } from './specStore';
import type { WorkflowUsageSummary } from './usageTracker';

export type CircuitBreakerKind =
  | 'PLAN_GUARDRAIL'
  | 'MAX_DEV_RETRIES'
  | 'MAX_RUN_COST'
  | 'UNRECOVERABLE_ERROR';

export class CircuitBreakerError extends Error {
  constructor(
    public readonly breaker: CircuitBreakerKind,
    message: string,
    public readonly details: string[] = []
  ) {
    super(message);
    this.name = 'CircuitBreakerError';
  }
}

export interface PlanGuardrailResult {
  passed: boolean;
  violations: string[];
  packageCount: number;
  uniqueFilesCount: number;
}

/**
 * Returns true when the harness is configured for autonomous `spec-to-pr` mode.
 */
export function isSpecToPrMode(config: HarnessConfig): boolean {
  return config.autonomy?.mode === 'spec-to-pr';
}

function normalizeRepoPath(rawPath: string): string {
  return path.posix.normalize(rawPath.replace(/\\/g, '/').trim()).replace(/^\.\//, '');
}

function matchesProtectedPrefix(filePath: string, protectedPrefix: string): boolean {
  const normalizedFile = normalizeRepoPath(filePath);
  const normalizedPrefix = normalizeRepoPath(protectedPrefix);
  const cleanPrefix = normalizedPrefix.endsWith('/') ? normalizedPrefix : `${normalizedPrefix}/`;
  const exactPrefix = normalizedPrefix.replace(/\/+$/, '');
  return (
    normalizedFile === exactPrefix ||
    normalizedFile.startsWith(cleanPrefix) ||
    normalizedFile.startsWith('../') ||
    normalizedFile === '..' ||
    path.posix.isAbsolute(normalizedFile)
  );
}

const DESTRUCTIVE_FILE_PATTERN = /(^|\/)destructiveChanges(Pre|Post)?\.xml$/i;
const DESTRUCTIVE_TEXT_PATTERN =
  /\b(destructiveChanges(Pre|Post)?\.xml|git\s+rm\b|delete\s+custom\s+object|drop\s+table|purge\s+metadata)\b/i;

/**
 * Deterministically validates a Solution Architect SwarmPlan against configured guardrails
 * before autonomous execution proceeds.
 */
export function evaluatePlanGuardrails(
  plan: SwarmPlan,
  guardrails: AutonomyPlanGuardrails
): PlanGuardrailResult {
  const violations: string[] = [];
  const packageCount = plan.developerPackages.length;

  if (packageCount > guardrails.maxPackages) {
    violations.push(
      `Plan has ${packageCount} developer package(s), exceeding maxPackages=${guardrails.maxPackages}.`
    );
  }

  const uniqueFiles = new Set<string>();
  for (const pkg of plan.developerPackages) {
    for (const file of pkg.allowedFiles) {
      const normalized = normalizeRepoPath(file);
      uniqueFiles.add(normalized);

      for (const protectedPrefix of guardrails.protectedPaths) {
        if (matchesProtectedPrefix(normalized, protectedPrefix)) {
          violations.push(
            `Package "${pkg.id}" targets protected path "${file}" (matches "${protectedPrefix}").`
          );
        }
      }

      if (guardrails.blockDestructiveChanges && DESTRUCTIVE_FILE_PATTERN.test(normalized)) {
        violations.push(
          `Package "${pkg.id}" includes destructive manifest "${file}" while blockDestructiveChanges=true.`
        );
      }
    }

    if (guardrails.blockDestructiveChanges) {
      const pkgText = `${pkg.title}\n${pkg.instructions}`;
      if (DESTRUCTIVE_TEXT_PATTERN.test(pkgText)) {
        violations.push(
          `Package "${pkg.id}" references destructive changes in its specification while blockDestructiveChanges=true.`
        );
      }
    }
  }

  if (guardrails.blockDestructiveChanges && DESTRUCTIVE_TEXT_PATTERN.test(plan.architectureSummary)) {
    violations.push(
      'Architecture summary references destructive changes while blockDestructiveChanges=true.'
    );
  }

  if (uniqueFiles.size > guardrails.maxFilesChanged) {
    violations.push(
      `Plan targets ${uniqueFiles.size} unique file(s), exceeding maxFilesChanged=${guardrails.maxFilesChanged}.`
    );
  }

  return {
    passed: violations.length === 0,
    violations,
    packageCount,
    uniqueFilesCount: uniqueFiles.size,
  };
}

const COPILOT_USD_PER_AI_CREDIT = 0.04;

/**
 * Estimates run cost in USD from WorkflowUsageSummary.
 * Computes token-based USD cost when token telemetry is present (so AI credits are
 * never conflated 1:1 with USD), falling back to `$0.04 / AI credit` only when token
 * counts are unavailable.
 */
export function estimateRunCostUsd(summary: WorkflowUsageSummary): number {
  const uncachedInput = Math.max(0, summary.totalInputTokens - summary.totalCacheReadTokens);
  if (summary.totalInputTokens > 0 || summary.totalOutputTokens > 0) {
    // Conservative blended estimate ($3 / 1M uncached input, $0.30 / 1M cached, $15 / 1M output)
    return (
      (uncachedInput * 3 + summary.totalCacheReadTokens * 0.3 + summary.totalOutputTokens * 15) /
      1_000_000
    );
  }
  if (summary.totalAiCredits > 0) {
    return summary.totalAiCredits * COPILOT_USD_PER_AI_CREDIT;
  }
  return 0;
}

/**
 * Throws a CircuitBreakerError if cumulative run cost exceeds `maxRunCostUsd`.
 */
export function assertRunCostWithinBudget(
  summary: WorkflowUsageSummary | undefined,
  maxRunCostUsd: number
): void {
  if (!summary || maxRunCostUsd <= 0) {
    return;
  }
  const estimatedUsd = estimateRunCostUsd(summary);
  if (estimatedUsd > maxRunCostUsd) {
    throw new CircuitBreakerError(
      'MAX_RUN_COST',
      `Run cost circuit breaker tripped: estimated cost \$${estimatedUsd.toFixed(4)} exceeds maxRunCostUsd=\$${maxRunCostUsd.toFixed(2)}.`,
      [
        `Input tokens: ${summary.totalInputTokens}`,
        `Output tokens: ${summary.totalOutputTokens}`,
        `AI credits: ${summary.totalAiCredits.toFixed(4)}`,
      ]
    );
  }
}

export interface OpenDraftPrOnFailureOptions {
  workspaceRoot: string;
  session: SpecSession;
  baseBranch: string;
  error: unknown;
  workedFiles?: string[];
}

export interface OpenDraftPrOnFailureResult {
  opened: boolean;
  prUrl?: string;
  compareUrl?: string;
  message: string;
}

/**
 * Opens a Draft Pull Request containing partial work and circuit-breaker diagnostics
 * when an autonomous `spec-to-pr` run fails after Gate 1.
 */
export async function openDraftPrOnFailure(
  options: OpenDraftPrOnFailureOptions
): Promise<OpenDraftPrOnFailureResult> {
  const { workspaceRoot, session, baseBranch, error } = options;
  if (!(await isGitRepo(workspaceRoot))) {
    return { opened: false, message: 'Workspace is not a Git repository; skipping draft PR.' };
  }

  const featureBranch =
    session.featureBranch ??
    session.plan?.suggestedBranchName ??
    `feat/draft-${session.id.slice(0, 8)}`;

  const currentBranch = await getCurrentBranch(workspaceRoot);
  if (currentBranch !== featureBranch) {
    await createFeatureBranch(workspaceRoot, baseBranch, featureBranch).catch(() => {});
  }

  const featureTitle = session.brief?.featureTitle ?? session.featureTitle ?? session.id;
  const errMsg = error instanceof Error ? error.message : String(error);
  const breakerKind = error instanceof CircuitBreakerError ? error.breaker : 'UNRECOVERABLE_ERROR';

  const pushRes = await commitAndPushBranch(
    workspaceRoot,
    featureBranch,
    `chore(draft): ${featureTitle} [${breakerKind}]`,
    options.workedFiles ?? []
  );

  if (!pushRes.pushed) {
    return {
      opened: false,
      message: `Draft PR skipped: ${pushRes.message}`,
    };
  }

  const detailsSection =
    error instanceof CircuitBreakerError && error.details.length > 0
      ? `\n### Diagnostics\n${error.details.map((d) => `- ${d}`).join('\n')}\n`
      : '';

  const body = [
    `> [!WARNING]`,
    `> **Autonomous \`spec-to-pr\` run halted by \`${breakerKind}\`**`,
    ``,
    `**Spec ID:** \`${session.id}\``,
    `**Stage:** \`${session.currentStage}\``,
    ``,
    `### Failure Reason`,
    '```',
    errMsg,
    '```',
    detailsSection,
    `### Next Steps`,
    `- Review the failure diagnostics and partial changes on \`${featureBranch}\`.`,
    `- Push fixes or resume the run locally with \`billes-harness run --resume ${session.id}\`.`,
  ]
    .filter(Boolean)
    .join('\n');

  const prRes = await createOrGetPullRequest(workspaceRoot, {
    headBranch: featureBranch,
    baseBranch,
    title: `[Draft] feat: ${featureTitle} (${breakerKind})`,
    body,
    draft: true,
  });

  return {
    opened: Boolean(prRes.url || prRes.compareUrl),
    prUrl: prRes.url,
    compareUrl: prRes.compareUrl,
    message: prRes.message,
  };
}
