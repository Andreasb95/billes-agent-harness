import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  enqueueJob,
  listJobs,
  updateJobStatus,
  type FactoryJob,
} from './jobQueue';

const execFileAsync = promisify(execFile);

export interface PrCheckStatus {
  id?: string;
  name: string;
  status?: string;
  conclusion?: string;
  detailsUrl?: string;
  summary?: string;
}

export interface PrReviewComment {
  id: string;
  author: string;
  body: string;
  createdAt?: string;
  resolved?: boolean;
  isBot?: boolean;
  state?: string;
  path?: string;
  line?: number;
}

export interface PrRepairSignal {
  signalId: string;
  kind: 'ci_failure' | 'review_comment';
  summary: string;
  details: string;
  url?: string;
}

export interface DetectPrRepairSignalsInput {
  ciChecks: PrCheckStatus[];
  reviewComments: PrReviewComment[];
  repairedSignalIds?: string[];
}

export interface PrStateSnapshot {
  state?: string;
  ciChecks: PrCheckStatus[];
  reviewComments: PrReviewComment[];
}

export interface PrAutoRepairConfig {
  enabled?: boolean;
  maxAutoRepairs?: number;
  repairPriority?: number;
  autoRepairOnCiFailure?: boolean;
  autoRepairOnReviewComments?: boolean;
}

export interface PrAutoRepairDeps {
  fetchPrState?: (prUrl: string, workspaceRoot: string) => Promise<PrStateSnapshot | undefined>;
}

export interface PrAutoRepairPollResult {
  scannedJobs: number;
  signalsDetected: number;
  enqueuedJobs: FactoryJob[];
}

const FAILING_CONCLUSIONS = new Set([
  'failure',
  'failed',
  'timed_out',
  'action_required',
  'startup_failure',
  'error',
]);

const FAILING_STATUSES = new Set(['failure', 'failed', 'error']);

const IGNORED_REVIEW_STATES = new Set(['approved', 'dismissed']);

const BOT_AUTHOR_PATTERN =
  /\[bot\]$|^(github-actions|dependabot|renovate|codecov|sonarcloud|billes-harness)$/i;

function isLikelyBotAuthor(comment: PrReviewComment): boolean {
  if (comment.isBot === true) return true;
  const author = (comment.author ?? '').trim();
  if (!author) return false;
  return BOT_AUTHOR_PATTERN.test(author);
}

/**
 * Pure, deterministic detector for actionable PR repair signals (failing CI checks and
 * unresolved human review comments) that have not already been repaired.
 */
export function detectActionablePrRepairSignals(
  input: DetectPrRepairSignalsInput
): PrRepairSignal[] {
  const repairedSet = new Set((input.repairedSignalIds ?? []).map((id) => id.trim()));
  const seen = new Set<string>();
  const signals: PrRepairSignal[] = [];

  for (const check of input.ciChecks ?? []) {
    const conclusion = (check.conclusion ?? '').trim().toLowerCase();
    const status = (check.status ?? '').trim().toLowerCase();
    const isFailing =
      (conclusion.length > 0 && FAILING_CONCLUSIONS.has(conclusion)) ||
      (conclusion.length === 0 && FAILING_STATUSES.has(status));
    if (!isFailing) continue;

    const checkKey = (check.id ?? check.name).trim();
    const outcome = conclusion || status || 'failure';
    const signalId = `ci:${checkKey}:${outcome}`;
    if (repairedSet.has(signalId) || seen.has(signalId)) continue;
    seen.add(signalId);

    const summary = `CI check "${check.name}" failed (${outcome})`;
    const detailsParts = [summary];
    if (check.summary?.trim()) detailsParts.push(check.summary.trim());
    if (check.detailsUrl?.trim()) detailsParts.push(`Details: ${check.detailsUrl.trim()}`);

    signals.push({
      signalId,
      kind: 'ci_failure',
      summary,
      details: detailsParts.join('\n'),
      ...(check.detailsUrl ? { url: check.detailsUrl } : {}),
    });
  }

  for (const comment of input.reviewComments ?? []) {
    if (comment.resolved === true) continue;
    if (isLikelyBotAuthor(comment)) continue;
    const state = (comment.state ?? '').trim().toLowerCase();
    if (state && IGNORED_REVIEW_STATES.has(state)) continue;
    const body = (comment.body ?? '').trim();
    if (!body) continue;

    const signalId = `review:${comment.id.trim()}`;
    if (repairedSet.has(signalId) || seen.has(signalId)) continue;
    seen.add(signalId);

    const location =
      comment.path && typeof comment.line === 'number'
        ? `${comment.path}:${comment.line}`
        : comment.path;
    const summary = `Review feedback from @${comment.author}${location ? ` on ${location}` : ''}`;
    const details = `${summary}:\n${body}`;

    signals.push({
      signalId,
      kind: 'review_comment',
      summary,
      details,
    });
  }

  return signals;
}

interface GhPrViewPayload {
  state?: string;
  statusCheckRollup?: Array<{
    __typename?: string;
    id?: string;
    name?: string;
    context?: string;
    status?: string;
    state?: string;
    conclusion?: string;
    detailsUrl?: string;
    targetUrl?: string;
  }>;
  comments?: Array<{
    id?: string;
    author?: { login?: string; __typename?: string };
    body?: string;
    createdAt?: string;
    isMinimized?: boolean;
  }>;
  reviews?: Array<{
    id?: string;
    author?: { login?: string; __typename?: string };
    body?: string;
    state?: string;
    submittedAt?: string;
  }>;
}

async function defaultFetchPrStateViaGh(
  prUrl: string,
  workspaceRoot: string
): Promise<PrStateSnapshot | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'gh',
      ['pr', 'view', prUrl, '--json', 'state,statusCheckRollup,comments,reviews'],
      { cwd: workspaceRoot, timeout: 30_000, maxBuffer: 5 * 1024 * 1024 }
    );
    const payload = JSON.parse(stdout) as GhPrViewPayload;

    const ciChecks: PrCheckStatus[] = (payload.statusCheckRollup ?? []).map((item, idx) => ({
      id: item.id || undefined,
      name: item.name || item.context || `check-${idx + 1}`,
      status: item.status || item.state || undefined,
      conclusion: item.conclusion || undefined,
      detailsUrl: item.detailsUrl || item.targetUrl || undefined,
    }));

    const reviewComments: PrReviewComment[] = [];
    for (const c of payload.comments ?? []) {
      if (!c.id || !c.body?.trim()) continue;
      reviewComments.push({
        id: c.id,
        author: c.author?.login ?? 'unknown',
        body: c.body,
        createdAt: c.createdAt,
        resolved: Boolean(c.isMinimized),
        isBot: c.author?.__typename === 'Bot',
      });
    }
    for (const r of payload.reviews ?? []) {
      if (!r.id || !r.body?.trim()) continue;
      reviewComments.push({
        id: r.id,
        author: r.author?.login ?? 'unknown',
        body: r.body,
        createdAt: r.submittedAt,
        state: r.state,
        isBot: r.author?.__typename === 'Bot',
      });
    }

    return {
      state: payload.state,
      ciChecks,
      reviewComments,
    };
  } catch {
    return undefined;
  }
}

function buildRepairFeatureRequest(job: FactoryJob, signals: PrRepairSignal[]): string {
  const lines: string[] = [
    `# Auto-Repair PR: ${job.title}`,
    '',
    `Original Job ID: \`${job.id}\``,
    ...(job.prUrl ? [`Pull Request: ${job.prUrl}`] : []),
    ...(job.branchName ? [`Branch: \`${job.branchName}\``] : []),
    '',
    'Address the following actionable CI failures and/or human review comments, push the fix to the PR branch, and re-verify:',
    '',
  ];

  for (const signal of signals) {
    lines.push(`## [${signal.kind}] ${signal.summary}`);
    lines.push(signal.details);
    lines.push('');
  }

  return lines.join('\n').trim();
}

/**
 * Scans `pr_opened` and `draft_pr` jobs, inspects their PR CI status & review comments,
 * and enqueues bounded high-priority repair jobs for newly detected actionable signals.
 */
export async function pollOpenPrsForAutoRepair(
  workspaceRoot: string,
  config?: PrAutoRepairConfig,
  deps?: PrAutoRepairDeps
): Promise<PrAutoRepairPollResult> {
  if (config?.enabled === false) {
    return { scannedJobs: 0, signalsDetected: 0, enqueuedJobs: [] };
  }

  const maxAutoRepairs = Math.max(0, config?.maxAutoRepairs ?? 2);
  const minRepairPriority = config?.repairPriority ?? 10;
  const fetchPrState = deps?.fetchPrState ?? defaultFetchPrStateViaGh;

  const openPrJobs = await listJobs(workspaceRoot, { status: ['pr_opened', 'draft_pr'] });
  const enqueuedJobs: FactoryJob[] = [];
  let scannedJobs = 0;
  let signalsDetected = 0;

  for (const job of openPrJobs) {
    if (!job.prUrl) continue;
    scannedJobs += 1;

    const currentRepairs = job.repairAttemptCount ?? 0;
    if (currentRepairs >= maxAutoRepairs) continue;

    const prState = await fetchPrState(job.prUrl, workspaceRoot).catch(() => undefined);
    if (!prState) continue;
    if (prState.state && prState.state.toUpperCase() !== 'OPEN') continue;

    const rawSignals = detectActionablePrRepairSignals({
      ciChecks: config?.autoRepairOnCiFailure === false ? [] : prState.ciChecks,
      reviewComments: config?.autoRepairOnReviewComments === false ? [] : prState.reviewComments,
      repairedSignalIds: job.repairedSignalIds,
    });
    const signals = rawSignals;
    if (signals.length === 0) continue;

    signalsDetected += signals.length;
    const repairJob = await enqueueJob(workspaceRoot, {
      title: `Auto-Repair PR: ${job.title}`,
      featureRequest: buildRepairFeatureRequest(job, signals),
      baseBranch: job.branchName ?? job.baseBranch,
      devOrg: job.devOrg,
      orgMode: job.orgMode,
      domainHints: job.domainHints,
      provider: job.provider,
      model: job.model,
      autoApproveSpec: true,
      priority: Math.max((job.priority ?? 0) + 10, minRepairPriority),
    });
    enqueuedJobs.push(repairJob);

    const nextSignalIds = Array.from(
      new Set([...(job.repairedSignalIds ?? []), ...signals.map((s) => s.signalId)])
    );
    await updateJobStatus(
      workspaceRoot,
      job.id,
      {
        repairAttemptCount: currentRepairs + 1,
        repairedSignalIds: nextSignalIds,
      },
      { allowFromTerminal: true }
    );
  }

  return { scannedJobs, signalsDetected, enqueuedJobs };
}
