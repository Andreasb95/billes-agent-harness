import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getLegacyRepoHarnessDir, getProjectDataDir } from './harnessPaths';
import type { AttachedContextFile, SpecStage } from './specStore';
import type { WorkflowUsageSummary } from './usageTracker';

export type FactoryJobStatus =
  | 'queued'
  | 'running'
  | 'pr_opened'
  | 'draft_pr'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'dead_letter';

export const TERMINAL_JOB_STATUSES: ReadonlySet<FactoryJobStatus> = new Set<FactoryJobStatus>([
  'cancelled',
  'completed',
  'pr_opened',
  'draft_pr',
  'dead_letter',
]);

export function isTerminalJobStatus(status: FactoryJobStatus): boolean {
  return TERMINAL_JOB_STATUSES.has(status);
}

export interface UpdateJobStatusOptions {
  allowFromTerminal?: boolean;
}

export interface FactoryJobToolEntry {
  id: string;
  toolName: string;
  role: string;
  summary: string;
  status: 'running' | 'done' | 'error';
  durationMs?: number;
  timestamp: string;
}

export interface FactoryJobTelemetry {
  activeModel?: string;
  activeTier?: 'fast' | 'standard' | 'reasoning';
  activeRole?: string;
  routingReason?: string;
  contextWindow?: {
    usedTokens: number;
    maxTokens?: number;
    usagePct?: number;
    role?: string;
    model?: string;
  };
  recentTools?: FactoryJobToolEntry[];
}

export type FactoryJobOrgMode = 'sandbox' | 'scratch-org-pool';

export interface ClaimNextJobOptions {
  leaseMs?: number;
  avoidConflicts?: boolean;
}

export interface FactoryJob {
  id: string;
  title: string;
  featureRequest: string;
  specPath?: string;
  attachedFiles?: AttachedContextFile[];
  baseBranch?: string;
  devOrg?: string;
  orgMode?: FactoryJobOrgMode;
  domainHints?: string[];
  externalId?: string;
  repairAttemptCount?: number;
  repairedSignalIds?: string[];
  provider?: string;
  model?: string;
  autoApproveSpec: boolean;
  status: FactoryJobStatus;
  priority: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  workerId?: string;
  leaseExpiresAt?: string;
  specId?: string;
  currentStage?: SpecStage;
  stageTimingsMs?: Partial<Record<SpecStage, number>>;
  progressMessage?: string;
  prUrl?: string;
  branchName?: string;
  costUsd?: number;
  usageSummary?: WorkflowUsageSummary;
  telemetry?: FactoryJobTelemetry;
  error?: string;
  lastError?: string;
  logsPath?: string;
  attemptCount?: number;
  maxAttempts?: number;
  nextRetryAt?: string;
}

export interface EnqueueJobInput {
  title?: string;
  featureRequest: string;
  specPath?: string;
  attachedFiles?: AttachedContextFile[];
  baseBranch?: string;
  devOrg?: string;
  orgMode?: FactoryJobOrgMode;
  domainHints?: string[];
  externalId?: string;
  repairAttemptCount?: number;
  repairedSignalIds?: string[];
  provider?: string;
  model?: string;
  autoApproveSpec?: boolean;
  priority?: number;
  maxAttempts?: number;
}

const DEFAULT_LEASE_MS = 15 * 60 * 1000;
const LOCK_STALE_MS = 30 * 1000;
export const DEFAULT_MAX_ATTEMPTS = 3;
const LIST_JOBS_BATCH_SIZE = 32;
const DEFAULT_PRUNE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const TRANSIENT_ERROR_PATTERN =
  /\b(429|502|503|504)\b|rate[\s_-]?limit|ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up|timeout|timed out/i;

/**
 * Returns true if the error looks like a transient infrastructure/rate-limit failure
 * that is safe to retry with exponential backoff.
 */
export function isTransientJobError(err: unknown): boolean {
  if (err == null) return false;
  const parts: string[] = [];
  if (typeof err === 'string') {
    parts.push(err);
  } else if (err instanceof Error) {
    if (err.message) parts.push(err.message);
    const code = (err as NodeJS.ErrnoException).code;
    if (typeof code === 'string') parts.push(code);
    const status = (err as { status?: unknown; statusCode?: unknown }).status ??
      (err as { statusCode?: unknown }).statusCode;
    if (typeof status === 'number' || typeof status === 'string') parts.push(String(status));
    if (err.cause && err.cause !== err) {
      if (isTransientJobError(err.cause)) return true;
    }
  } else if (typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    for (const key of ['message', 'code', 'status', 'statusCode', 'error']) {
      const val = rec[key];
      if (typeof val === 'string' || typeof val === 'number') {
        parts.push(String(val));
      }
    }
  } else {
    parts.push(String(err));
  }
  return parts.some((p) => TRANSIENT_ERROR_PATTERN.test(p));
}

const jobMutationQueues = new Map<string, Promise<unknown>>();

async function withJobMutationLock<T>(
  workspaceRoot: string,
  jobId: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = getJobFilePath(workspaceRoot, jobId);
  const prev = jobMutationQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => fn());
  const sentinel = next.then(
    () => undefined,
    () => undefined
  );
  jobMutationQueues.set(key, sentinel);
  try {
    return await next;
  } finally {
    if (jobMutationQueues.get(key) === sentinel) {
      jobMutationQueues.delete(key);
    }
  }
}

export function getJobsDir(workspaceRoot: string): string {
  return getProjectDataDir(workspaceRoot, 'jobs');
}

export function getJobLogsDir(workspaceRoot: string): string {
  return path.join(getJobsDir(workspaceRoot), 'logs');
}

export function getInboxDir(workspaceRoot: string, customInboxDir?: string): string {
  if (!customInboxDir || customInboxDir === '.harness/inbox') {
    return getProjectDataDir(workspaceRoot, 'inbox');
  }
  return path.isAbsolute(customInboxDir)
    ? customInboxDir
    : path.join(workspaceRoot, customInboxDir);
}

function getJobFilePath(workspaceRoot: string, jobId: string): string {
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) {
    throw new Error(`Invalid job id: "${jobId}"`);
  }
  return path.join(getJobsDir(workspaceRoot), `${safeId}.json`);
}

function deriveJobTitle(featureRequest: string, specPath?: string): string {
  const lines = featureRequest.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const heading = lines.find((l) => l.startsWith('#'));
  if (heading) {
    return heading.replace(/^#+\s*/, '').slice(0, 120);
  }
  if (specPath) {
    return path.basename(specPath, path.extname(specPath)).slice(0, 120);
  }
  return (lines[0] ?? 'Factory Spec Job').slice(0, 120);
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
        continue;
      }
      await fs.rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }
}

/**
 * Acquires a short-lived directory/file lock so concurrent workers do not claim the same job.
 */
async function withClaimLock<T>(workspaceRoot: string, fn: () => Promise<T>): Promise<T> {
  const jobsDir = getJobsDir(workspaceRoot);
  await fs.mkdir(jobsDir, { recursive: true });
  const lockPath = path.join(jobsDir, '.claim.lock');

  const maxWaitMs = 5000;
  const start = Date.now();
  while (true) {
    try {
      const handle = await fs.open(lockPath, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), 'utf-8');
      await handle.close();
      break;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') {
        throw err;
      }
      // Recover stale locks left by crashed processes
      const stat = await fs.stat(lockPath).catch(() => undefined);
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        await fs.unlink(lockPath).catch(() => {});
        continue;
      }
      if (Date.now() - start > maxWaitMs) {
        throw new Error('Timed out waiting for factory job queue claim lock.');
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }

  try {
    return await fn();
  } finally {
    await fs.unlink(lockPath).catch(() => {});
  }
}

const DOMAIN_HINT_STOPWORDS = new Set([
  'github',
  'javascript',
  'typescript',
  'salesforce',
  'graphql',
  'oauth',
  'devops',
  'powershell',
  'onedrive',
  'readme',
]);

function normalizeDomainHint(raw: string): string | undefined {
  const cleaned = raw
    .trim()
    .replace(/^[`"'(\[]+|[`"')\].,;:!?]+$/g, '')
    .replace(/^\.\//, '')
    .replace(/\\/g, '/')
    .toLowerCase();
  if (!cleaned || cleaned.length < 2) return undefined;
  if (DOMAIN_HINT_STOPWORDS.has(cleaned)) return undefined;
  return cleaned;
}

/**
 * Extracts normalized domain/conflict hints from a job's title and feature request:
 * - Explicit file paths (e.g. `force-app/main/default/classes/AccountService.cls`, `src/core/jobQueue.ts`)
 * - Custom objects / fields / metadata (`*__c`, `*__mdt`, `*__e`, `*__r`)
 * - PascalCase Apex class / trigger / handler / service identifiers (e.g. `AccountService`, `OrderTriggerHandler`)
 * - Backticked single-token identifiers or paths (e.g. `` `myLwcComponent` ``)
 */
export function extractJobDomainHints(title: string, featureRequest: string): string[] {
  const text = `${title ?? ''}\n${featureRequest ?? ''}`;
  const hints = new Set<string>();

  const add = (value: string) => {
    const normalized = normalizeDomainHint(value);
    if (normalized) hints.add(normalized);
  };

  // 1. Explicit file paths (must contain a slash and a file extension)
  const filePathRegex =
    /(?:^|[\s`"'(\[])((?:\.?\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9-]+)(?=$|[\s`"')\].,;:!?])/g;
  for (const match of text.matchAll(filePathRegex)) {
    const fullPath = match[1];
    if (!fullPath || /^https?:\/\//i.test(fullPath)) continue;
    add(fullPath);
  }

  // 2. Salesforce custom objects, fields, custom metadata, platform events (*__c, *__mdt, *__e, *__r, etc.)
  const customSfRegex = /\b([A-Za-z][A-Za-z0-9_]*__(?:c|r|mdt|e|b|x|pc|ka|kav))\b/g;
  for (const match of text.matchAll(customSfRegex)) {
    if (match[1]) add(match[1]);
  }

  // 3. Compound PascalCase identifiers (e.g. AccountService, OrderTriggerHandler, InvoiceController)
  const pascalCaseRegex = /\b([A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*)\b/g;
  for (const match of text.matchAll(pascalCaseRegex)) {
    if (match[1]) add(match[1]);
  }

  // 4. Backticked single-token identifiers / paths
  const backtickRegex = /`([^`\r\n]{2,120})`/g;
  for (const match of text.matchAll(backtickRegex)) {
    const token = match[1]?.trim();
    if (!token || /\s/.test(token)) continue;
    if (/^[A-Za-z0-9_./:-]+$/.test(token)) {
      add(token);
    }
  }

  return Array.from(hints);
}

export async function enqueueJob(
  workspaceRoot: string,
  input: EnqueueJobInput
): Promise<FactoryJob> {
  const featureRequest = input.featureRequest.trim();
  if (!featureRequest) {
    throw new Error('Cannot enqueue a factory job with an empty featureRequest.');
  }

  const now = new Date().toISOString();
  const stamp = now.replace(/[:.]/g, '-').slice(0, 19);
  const rand = crypto.randomBytes(3).toString('hex');
  const id = `job-${stamp}-${rand}`;
  const title = input.title?.trim() || deriveJobTitle(featureRequest, input.specPath);

  const normalizedExplicitHints = input.domainHints
    ? Array.from(
        new Set(
          input.domainHints
            .map((h) => normalizeDomainHint(h))
            .filter((h): h is string => Boolean(h))
        )
      )
    : undefined;
  const domainHints =
    normalizedExplicitHints !== undefined
      ? normalizedExplicitHints
      : extractJobDomainHints(title, featureRequest);

  const job: FactoryJob = {
    id,
    title,
    featureRequest,
    ...(input.specPath ? { specPath: input.specPath } : {}),
    ...(input.attachedFiles?.length ? { attachedFiles: input.attachedFiles } : {}),
    ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
    ...(input.devOrg ? { devOrg: input.devOrg } : {}),
    ...(input.orgMode ? { orgMode: input.orgMode } : {}),
    ...(domainHints.length > 0 ? { domainHints } : {}),
    ...(input.externalId ? { externalId: input.externalId } : {}),
    ...(typeof input.repairAttemptCount === 'number'
      ? { repairAttemptCount: input.repairAttemptCount }
      : {}),
    ...(input.repairedSignalIds?.length ? { repairedSignalIds: [...input.repairedSignalIds] } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.model ? { model: input.model } : {}),
    autoApproveSpec: input.autoApproveSpec ?? true,
    status: 'queued',
    priority: input.priority ?? 0,
    attemptCount: 0,
    maxAttempts: Math.max(1, input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
    createdAt: now,
    updatedAt: now,
    logsPath: path.posix.join('.harness', 'jobs', 'logs', `${id}.log`),
  };

  await writeJsonAtomic(getJobFilePath(workspaceRoot, id), job);
  return job;
}

export async function getJob(workspaceRoot: string, jobId: string): Promise<FactoryJob | undefined> {
  try {
    const raw = await fs.readFile(getJobFilePath(workspaceRoot, jobId), 'utf-8');
    return JSON.parse(raw) as FactoryJob;
  } catch {
    return undefined;
  }
}

export async function listJobs(
  workspaceRoot: string,
  filter?: { status?: FactoryJobStatus | FactoryJobStatus[] }
): Promise<FactoryJob[]> {
  const jobsDir = getJobsDir(workspaceRoot);
  const entries = await fs.readdir(jobsDir, { withFileTypes: true }).catch(() => []);
  const jsonEntries = entries.filter(
    (entry) => entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.')
  );
  const allowedStatuses = filter?.status
    ? Array.isArray(filter.status)
      ? filter.status
      : [filter.status]
    : undefined;

  const jobs: FactoryJob[] = [];

  for (let i = 0; i < jsonEntries.length; i += LIST_JOBS_BATCH_SIZE) {
    const batch = jsonEntries.slice(i, i + LIST_JOBS_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (entry) => {
        try {
          const raw = await fs.readFile(path.join(jobsDir, entry.name), 'utf-8');
          return JSON.parse(raw) as FactoryJob;
        } catch {
          // Ignore malformed job files
          return undefined;
        }
      })
    );
    for (const job of results) {
      if (!job) continue;
      if (allowedStatuses && !allowedStatuses.includes(job.status)) continue;
      jobs.push(job);
    }
  }

  jobs.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.createdAt.localeCompare(a.createdAt);
  });
  return jobs;
}

async function applyJobStatusUpdateUnlocked(
  workspaceRoot: string,
  jobId: string,
  patch: Partial<Omit<FactoryJob, 'id' | 'createdAt'>>,
  options?: UpdateJobStatusOptions
): Promise<FactoryJob | undefined> {
  const existing = await getJob(workspaceRoot, jobId);
  if (!existing) return undefined;

  if (isTerminalJobStatus(existing.status) && !options?.allowFromTerminal) {
    return existing;
  }

  const updated: FactoryJob = {
    ...existing,
    ...patch,
    id: existing.id,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(getJobFilePath(workspaceRoot, jobId), updated);
  return updated;
}

export async function updateJobStatus(
  workspaceRoot: string,
  jobId: string,
  patch: Partial<Omit<FactoryJob, 'id' | 'createdAt'>>,
  options?: UpdateJobStatusOptions
): Promise<FactoryJob | undefined> {
  return withJobMutationLock(workspaceRoot, jobId, () =>
    applyJobStatusUpdateUnlocked(workspaceRoot, jobId, patch, options)
  );
}

/**
 * Atomically claims the next eligible queued job (highest priority, then FIFO by createdAt).
 * Also reclaims running jobs whose worker lease has expired, transitioning them to
 * `dead_letter` once `attemptCount >= maxAttempts`.
 *
 * When `avoidConflicts` is enabled (default `true`), queued jobs whose `domainHints` overlap
 * with any currently running job (with a non-expired lease) are temporarily skipped so
 * non-conflicting jobs can proceed concurrently. Jobs without `domainHints` are never blocked.
 */
export async function claimNextJob(
  workspaceRoot: string,
  workerId: string,
  leaseMsOrOptions: number | ClaimNextJobOptions = DEFAULT_LEASE_MS
): Promise<FactoryJob | undefined> {
  const leaseMs =
    typeof leaseMsOrOptions === 'number'
      ? leaseMsOrOptions
      : (leaseMsOrOptions?.leaseMs ?? DEFAULT_LEASE_MS);
  const avoidConflicts =
    typeof leaseMsOrOptions === 'number'
      ? true
      : (leaseMsOrOptions?.avoidConflicts !== false);

  return withClaimLock(workspaceRoot, async () => {
    const all = await listJobs(workspaceRoot);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const eligible: FactoryJob[] = [];
    const activeDomainHints = new Set<string>();

    for (const j of all) {
      if (j.status === 'queued') {
        if (j.nextRetryAt) {
          const retryAtMs = Date.parse(j.nextRetryAt);
          if (!Number.isNaN(retryAtMs) && retryAtMs > nowMs) {
            continue;
          }
        }
        eligible.push(j);
        continue;
      }

      if (j.status === 'running') {
        const isExpired = Boolean(j.leaseExpiresAt && Date.parse(j.leaseExpiresAt) < nowMs);
        if (!isExpired) {
          if (j.domainHints?.length) {
            for (const hint of j.domainHints) {
              const normalized = normalizeDomainHint(hint);
              if (normalized) activeDomainHints.add(normalized);
            }
          }
          continue;
        }

        const attempts = j.attemptCount ?? 1;
        const maxAttempts = j.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
        if (attempts >= maxAttempts) {
          const deadLetterReason = `Job lease expired after ${attempts}/${maxAttempts} attempt(s); moved to dead_letter queue.`;
          await withJobMutationLock(workspaceRoot, j.id, async () => {
            const latest = await getJob(workspaceRoot, j.id);
            if (!latest || latest.status !== 'running') return;
            const deadLettered: FactoryJob = {
              ...latest,
              status: 'dead_letter',
              error: deadLetterReason,
              lastError: deadLetterReason,
              finishedAt: nowIso,
              leaseExpiresAt: undefined,
              nextRetryAt: undefined,
              updatedAt: nowIso,
            };
            await writeJsonAtomic(getJobFilePath(workspaceRoot, j.id), deadLettered);
          });
          continue;
        }
        eligible.push(j);
      }
    }

    if (eligible.length === 0) return undefined;

    // Sort highest priority first, then oldest createdAt (FIFO)
    eligible.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.createdAt.localeCompare(b.createdAt);
    });

    for (const candidate of eligible) {
      if (avoidConflicts && activeDomainHints.size > 0 && candidate.domainHints?.length) {
        const hasConflict = candidate.domainHints.some((hint) => {
          const normalized = normalizeDomainHint(hint);
          return Boolean(normalized && activeDomainHints.has(normalized));
        });
        if (hasConflict) {
          continue;
        }
      }

      const claimed = await withJobMutationLock(workspaceRoot, candidate.id, async () => {
        const latest = await getJob(workspaceRoot, candidate.id);
        if (!latest || isTerminalJobStatus(latest.status)) {
          return undefined;
        }
        const leaseIso = new Date(nowMs + leaseMs).toISOString();
        const prevAttempts =
          latest.status === 'running' ? (latest.attemptCount ?? 1) : (latest.attemptCount ?? 0);
        const nextJob: FactoryJob = {
          ...latest,
          status: 'running',
          workerId,
          attemptCount: prevAttempts + 1,
          maxAttempts: latest.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
          startedAt: latest.startedAt ?? nowIso,
          leaseExpiresAt: leaseIso,
          nextRetryAt: undefined,
          updatedAt: nowIso,
        };
        await writeJsonAtomic(getJobFilePath(workspaceRoot, latest.id), nextJob);
        return nextJob;
      });
      if (claimed) return claimed;
    }

    return undefined;
  });
}

export async function renewJobLease(
  workspaceRoot: string,
  jobId: string,
  workerId: string,
  leaseMs: number = DEFAULT_LEASE_MS
): Promise<void> {
  await withJobMutationLock(workspaceRoot, jobId, async () => {
    const existing = await getJob(workspaceRoot, jobId);
    if (!existing || existing.status !== 'running' || existing.workerId !== workerId) {
      return;
    }
    await applyJobStatusUpdateUnlocked(workspaceRoot, jobId, {
      leaseExpiresAt: new Date(Date.now() + leaseMs).toISOString(),
    });
  });
}

export async function cancelJob(workspaceRoot: string, jobId: string): Promise<FactoryJob | undefined> {
  return withJobMutationLock(workspaceRoot, jobId, async () => {
    const existing = await getJob(workspaceRoot, jobId);
    if (!existing) return undefined;
    if (existing.status !== 'queued' && existing.status !== 'running') {
      return existing;
    }
    return applyJobStatusUpdateUnlocked(workspaceRoot, jobId, {
      status: 'cancelled',
      finishedAt: new Date().toISOString(),
      leaseExpiresAt: undefined,
      nextRetryAt: undefined,
    });
  });
}

export async function retryJob(workspaceRoot: string, jobId: string): Promise<FactoryJob | undefined> {
  return withJobMutationLock(workspaceRoot, jobId, async () => {
    const existing = await getJob(workspaceRoot, jobId);
    if (!existing) return undefined;
    return applyJobStatusUpdateUnlocked(
      workspaceRoot,
      jobId,
      {
        status: 'queued',
        workerId: undefined,
        leaseExpiresAt: undefined,
        startedAt: undefined,
        finishedAt: undefined,
        specId: undefined,
        currentStage: undefined,
        stageTimingsMs: undefined,
        progressMessage: undefined,
        prUrl: undefined,
        branchName: undefined,
        usageSummary: undefined,
        telemetry: undefined,
        costUsd: undefined,
        error: undefined,
        lastError: undefined,
        attemptCount: 0,
        nextRetryAt: undefined,
      },
      { allowFromTerminal: true }
    );
  });
}

export async function deleteJob(workspaceRoot: string, jobId: string): Promise<boolean> {
  return withJobMutationLock(workspaceRoot, jobId, async () => {
    try {
      await fs.unlink(getJobFilePath(workspaceRoot, jobId));
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Deletes terminal/finished jobs older than `maxAgeMs` (default 7 days) along with their log files.
 * Active jobs (`queued`, `running`) are never pruned.
 */
export async function pruneOldTerminalJobs(
  workspaceRoot: string,
  maxAgeMs: number = DEFAULT_PRUNE_MAX_AGE_MS
): Promise<number> {
  const jobs = await listJobs(workspaceRoot);
  const nowMs = Date.now();
  let pruned = 0;

  for (const job of jobs) {
    if (!isTerminalJobStatus(job.status) && job.status !== 'failed') {
      continue;
    }
    const refTime = Date.parse(job.finishedAt ?? job.updatedAt ?? job.createdAt);
    if (Number.isNaN(refTime) || nowMs - refTime < maxAgeMs) {
      continue;
    }
    const removed = await withJobMutationLock(workspaceRoot, job.id, async () => {
      const latest = await getJob(workspaceRoot, job.id);
      if (!latest || (!isTerminalJobStatus(latest.status) && latest.status !== 'failed')) {
        return false;
      }
      try {
        await fs.unlink(getJobFilePath(workspaceRoot, latest.id));
        const safeId = latest.id.replace(/[^a-zA-Z0-9_-]/g, '');
        await fs.unlink(path.join(getJobLogsDir(workspaceRoot), `${safeId}.log`)).catch(() => {});
        return true;
      } catch {
        return false;
      }
    });
    if (removed) pruned += 1;
  }

  return pruned;
}

export async function appendJobLog(
  workspaceRoot: string,
  jobId: string,
  line: string
): Promise<void> {
  const logsDir = getJobLogsDir(workspaceRoot);
  await fs.mkdir(logsDir, { recursive: true });
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, '');
  const logFile = path.join(logsDir, `${safeId}.log`);
  await fs.appendFile(logFile, line, 'utf-8');
}

export async function readJobLog(workspaceRoot: string, jobId: string): Promise<string> {
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, '');
  const logFile = path.join(getJobLogsDir(workspaceRoot), `${safeId}.log`);
  return fs.readFile(logFile, 'utf-8').catch(() => '');
}

/**
 * Scans `.harness/inbox/` (or custom inbox dir) for `.md` and `.txt` spec files,
 * enqueues each as a FactoryJob, and moves the source file to `inbox/processed/`.
 */
export async function ingestInboxSpecs(
  workspaceRoot: string,
  defaults?: Omit<EnqueueJobInput, 'featureRequest' | 'specPath' | 'title'> & { inboxDir?: string }
): Promise<FactoryJob[]> {
  const primaryInbox = getInboxDir(workspaceRoot, defaults?.inboxDir);
  const dirsToScan = [primaryInbox];
  if (!defaults?.inboxDir || defaults.inboxDir === '.harness/inbox') {
    const legacyInbox = getLegacyRepoHarnessDir(workspaceRoot, 'inbox');
    if (legacyInbox !== primaryInbox) {
      dirsToScan.push(legacyInbox);
    }
  }

  const created: FactoryJob[] = [];
  for (const inboxDir of dirsToScan) {
    const entries = await fs.readdir(inboxDir, { withFileTypes: true }).catch(() => []);
    const specFiles = entries.filter(
      (e) =>
        e.isFile() &&
        !e.name.startsWith('.') &&
        /\.(md|markdown|txt)$/i.test(e.name)
    );
    if (specFiles.length === 0) continue;

    const processedDir = path.join(inboxDir, 'processed');
    await fs.mkdir(processedDir, { recursive: true });

    for (const file of specFiles) {
      const fullPath = path.join(inboxDir, file.name);
      const content = await fs.readFile(fullPath, 'utf-8').catch(() => '');
      if (!content.trim()) continue;

      const job = await enqueueJob(workspaceRoot, {
        featureRequest: content,
        specPath: path.relative(workspaceRoot, fullPath).replace(/\\/g, '/'),
        baseBranch: defaults?.baseBranch,
        devOrg: defaults?.devOrg,
        provider: defaults?.provider,
        model: defaults?.model,
        autoApproveSpec: defaults?.autoApproveSpec ?? true,
        priority: defaults?.priority ?? 0,
      });
      created.push(job);

      const archivedPath = path.join(processedDir, `${job.id}-${file.name}`);
      await fs.rename(fullPath, archivedPath).catch(async () => {
        await fs.copyFile(fullPath, archivedPath);
        await fs.unlink(fullPath);
      });
    }
  }

  return created;
}
