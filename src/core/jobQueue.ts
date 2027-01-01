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
  | 'cancelled';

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

export interface FactoryJob {
  id: string;
  title: string;
  featureRequest: string;
  specPath?: string;
  attachedFiles?: AttachedContextFile[];
  baseBranch?: string;
  devOrg?: string;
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
  logsPath?: string;
}

export interface EnqueueJobInput {
  title?: string;
  featureRequest: string;
  specPath?: string;
  attachedFiles?: AttachedContextFile[];
  baseBranch?: string;
  devOrg?: string;
  provider?: string;
  model?: string;
  autoApproveSpec?: boolean;
  priority?: number;
}

const DEFAULT_LEASE_MS = 15 * 60 * 1000;
const LOCK_STALE_MS = 30 * 1000;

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

  const job: FactoryJob = {
    id,
    title: input.title?.trim() || deriveJobTitle(featureRequest, input.specPath),
    featureRequest,
    ...(input.specPath ? { specPath: input.specPath } : {}),
    ...(input.attachedFiles?.length ? { attachedFiles: input.attachedFiles } : {}),
    ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
    ...(input.devOrg ? { devOrg: input.devOrg } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.model ? { model: input.model } : {}),
    autoApproveSpec: input.autoApproveSpec ?? true,
    status: 'queued',
    priority: input.priority ?? 0,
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
  const jobs: FactoryJob[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) {
      continue;
    }
    try {
      const raw = await fs.readFile(path.join(jobsDir, entry.name), 'utf-8');
      const job = JSON.parse(raw) as FactoryJob;
      if (filter?.status) {
        const allowed = Array.isArray(filter.status) ? filter.status : [filter.status];
        if (!allowed.includes(job.status)) continue;
      }
      jobs.push(job);
    } catch {
      // Ignore malformed job files
    }
  }

  jobs.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.createdAt.localeCompare(a.createdAt);
  });
  return jobs;
}

export async function updateJobStatus(
  workspaceRoot: string,
  jobId: string,
  patch: Partial<Omit<FactoryJob, 'id' | 'createdAt'>>
): Promise<FactoryJob | undefined> {
  const existing = await getJob(workspaceRoot, jobId);
  if (!existing) return undefined;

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

/**
 * Atomically claims the next eligible queued job (highest priority, then FIFO by createdAt).
 * Also reclaims running jobs whose worker lease has expired.
 */
export async function claimNextJob(
  workspaceRoot: string,
  workerId: string,
  leaseMs: number = DEFAULT_LEASE_MS
): Promise<FactoryJob | undefined> {
  return withClaimLock(workspaceRoot, async () => {
    const all = await listJobs(workspaceRoot);
    const nowMs = Date.now();
    const eligible = all.filter((j) => {
      if (j.status === 'queued') return true;
      if (j.status === 'running' && j.leaseExpiresAt) {
        return Date.parse(j.leaseExpiresAt) < nowMs;
      }
      return false;
    });

    if (eligible.length === 0) return undefined;

    // Sort highest priority first, then oldest createdAt (FIFO)
    eligible.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.createdAt.localeCompare(b.createdAt);
    });

    const chosen = eligible[0];
    const nowIso = new Date(nowMs).toISOString();
    const leaseIso = new Date(nowMs + leaseMs).toISOString();
    const claimed: FactoryJob = {
      ...chosen,
      status: 'running',
      workerId,
      startedAt: chosen.startedAt ?? nowIso,
      leaseExpiresAt: leaseIso,
      updatedAt: nowIso,
    };
    await writeJsonAtomic(getJobFilePath(workspaceRoot, chosen.id), claimed);
    return claimed;
  });
}

export async function renewJobLease(
  workspaceRoot: string,
  jobId: string,
  workerId: string,
  leaseMs: number = DEFAULT_LEASE_MS
): Promise<void> {
  const existing = await getJob(workspaceRoot, jobId);
  if (!existing || existing.status !== 'running' || existing.workerId !== workerId) {
    return;
  }
  await updateJobStatus(workspaceRoot, jobId, {
    leaseExpiresAt: new Date(Date.now() + leaseMs).toISOString(),
  });
}

export async function cancelJob(workspaceRoot: string, jobId: string): Promise<FactoryJob | undefined> {
  const existing = await getJob(workspaceRoot, jobId);
  if (!existing) return undefined;
  if (existing.status !== 'queued' && existing.status !== 'running') {
    return existing;
  }
  return updateJobStatus(workspaceRoot, jobId, {
    status: 'cancelled',
    finishedAt: new Date().toISOString(),
  });
}

export async function retryJob(workspaceRoot: string, jobId: string): Promise<FactoryJob | undefined> {
  const existing = await getJob(workspaceRoot, jobId);
  if (!existing) return undefined;
  return updateJobStatus(workspaceRoot, jobId, {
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
  });
}

export async function deleteJob(workspaceRoot: string, jobId: string): Promise<boolean> {
  try {
    await fs.unlink(getJobFilePath(workspaceRoot, jobId));
    return true;
  } catch {
    return false;
  }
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
