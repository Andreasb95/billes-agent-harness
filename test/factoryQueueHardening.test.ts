import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  appendJobLog,
  cancelJob,
  claimNextJob,
  enqueueJob,
  getJob,
  isTransientJobError,
  listJobs,
  pruneOldTerminalJobs,
  readJobLog,
  renewJobLease,
  retryJob,
  updateJobStatus,
} from '../src/core/jobQueue';
import { FactoryWorkerPool } from '../src/core/workerPool';

async function makeTempWorkspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'billes-factory-hardening-'));
}

describe('FLOW-6: Factory Job Queue Hardening', () => {
  it('concurrent cancelJob + updateJobStatus({ status: "running" }) never resurrects a cancelled job', async () => {
    const ws = await makeTempWorkspace();
    try {
      const job = await enqueueJob(ws, { featureRequest: '# Race Condition Test\nCancel vs Running.' });
      const claimed = await claimNextJob(ws, 'worker-race');
      assert.ok(claimed);
      assert.equal(claimed.status, 'running');

      // Fire cancelJob and multiple concurrent status/telemetry/lease updates
      await Promise.all([
        cancelJob(ws, job.id),
        updateJobStatus(ws, job.id, { status: 'running', progressMessage: 'stale telemetry 1' }),
        renewJobLease(ws, job.id, 'worker-race'),
        updateJobStatus(ws, job.id, { status: 'running', progressMessage: 'stale telemetry 2' }),
        updateJobStatus(ws, job.id, { progressMessage: 'late telemetry patch' }),
      ]);

      const after = await getJob(ws, job.id);
      assert.equal(after?.status, 'cancelled');

      // Subsequent non-forced updates after cancellation must still be ignored
      const blocked = await updateJobStatus(ws, job.id, {
        status: 'running',
        progressMessage: 'should not overwrite',
      });
      assert.equal(blocked?.status, 'cancelled');
      assert.notEqual(blocked?.progressMessage, 'should not overwrite');

      // Forced transition via retryJob (allowFromTerminal: true) succeeds
      const retried = await retryJob(ws, job.id);
      assert.equal(retried?.status, 'queued');
      assert.equal(retried?.attemptCount, 0);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('transitions expired-lease running jobs to dead_letter once attemptCount >= maxAttempts', async () => {
    const ws = await makeTempWorkspace();
    try {
      const job = await enqueueJob(ws, {
        featureRequest: '# Infinite Reclaim Guard\nStop after maxAttempts.',
        maxAttempts: 3,
      });

      // Attempt 1
      const c1 = await claimNextJob(ws, 'worker-1');
      assert.ok(c1);
      assert.equal(c1.attemptCount, 1);

      // Expire lease -> Attempt 2
      await updateJobStatus(ws, job.id, {
        leaseExpiresAt: new Date(Date.now() - 5_000).toISOString(),
      });
      const c2 = await claimNextJob(ws, 'worker-2');
      assert.ok(c2);
      assert.equal(c2.attemptCount, 2);
      assert.equal(c2.workerId, 'worker-2');

      // Expire lease -> Attempt 3
      await updateJobStatus(ws, job.id, {
        leaseExpiresAt: new Date(Date.now() - 5_000).toISOString(),
      });
      const c3 = await claimNextJob(ws, 'worker-3');
      assert.ok(c3);
      assert.equal(c3.attemptCount, 3);
      assert.equal(c3.workerId, 'worker-3');

      // Expire lease after attempt 3 -> must move to dead_letter instead of reclaiming
      await updateJobStatus(ws, job.id, {
        leaseExpiresAt: new Date(Date.now() - 5_000).toISOString(),
      });
      const c4 = await claimNextJob(ws, 'worker-4');
      assert.equal(c4, undefined);

      const finalJob = await getJob(ws, job.id);
      assert.equal(finalJob?.status, 'dead_letter');
      assert.ok(finalJob?.lastError?.includes('dead_letter'));
      assert.ok(finalJob?.finishedAt);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('skips queued jobs with future nextRetryAt and claims them once due', async () => {
    const ws = await makeTempWorkspace();
    try {
      const job = await enqueueJob(ws, { featureRequest: '# Backoff Job\nWait until nextRetryAt.' });
      await updateJobStatus(ws, job.id, {
        nextRetryAt: new Date(Date.now() + 60_000).toISOString(),
      });

      const premature = await claimNextJob(ws, 'worker-early');
      assert.equal(premature, undefined);

      // Move nextRetryAt into the past
      await updateJobStatus(ws, job.id, {
        nextRetryAt: new Date(Date.now() - 1_000).toISOString(),
      });

      const due = await claimNextJob(ws, 'worker-ready');
      assert.ok(due);
      assert.equal(due.id, job.id);
      assert.equal(due.status, 'running');
      assert.equal(due.attemptCount, 1);
      assert.equal(due.nextRetryAt, undefined);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('isTransientJobError classifies transient infrastructure errors vs permanent errors', () => {
    const transientCases: unknown[] = [
      new Error('HTTP 429 Too Many Requests'),
      new Error('API rate limit exceeded'),
      Object.assign(new Error('connect failed'), { code: 'ETIMEDOUT' }),
      Object.assign(new Error('connection dropped'), { code: 'ECONNRESET' }),
      new Error('getaddrinfo EAI_AGAIN api.example.com'),
      new Error('socket hang up'),
      '502 Bad Gateway',
      '503 Service Unavailable',
      '504 Gateway Timeout',
      new Error('Request timeout after 30000ms'),
    ];

    for (const tc of transientCases) {
      assert.equal(isTransientJobError(tc), true, `Expected transient for: ${String(tc)}`);
    }

    const permanentCases: unknown[] = [
      null,
      undefined,
      new Error('401 Unauthorized: invalid API key'),
      new Error('404 Not Found'),
      new SyntaxError('Unexpected token in JSON'),
      'Compilation error in Apex class AccountService',
    ];

    for (const pc of permanentCases) {
      assert.equal(isTransientJobError(pc), false, `Expected non-transient for: ${String(pc)}`);
    }
  });

  it('workerPool retries transient errors with exponential backoff and dead-letters when exhausted', async () => {
    const ws = await makeTempWorkspace();
    try {
      const transientJob = await enqueueJob(ws, {
        featureRequest: '# Flaky API Job\nAlways hits 429.',
        maxAttempts: 2,
      });
      const permanentJob = await enqueueJob(ws, {
        featureRequest: '# Permanent Error Job\nInvalid spec.',
        maxAttempts: 3,
      });

      const attemptsByJob = new Map<string, number>();

      const pool = new FactoryWorkerPool({
        workspaceRoot: ws,
        concurrency: 2,
        pollIntervalMs: 200,
        retryBaseDelayMs: 60,
        jobRunner: async (job) => {
          attemptsByJob.set(job.id, (attemptsByJob.get(job.id) ?? 0) + 1);
          if (job.id === transientJob.id) {
            throw new Error('HTTP 429 rate limit exceeded');
          }
          throw new Error('Invalid Apex syntax');
        },
      });

      pool.start();

      // Poll until both jobs reach final states (max ~3s)
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline) {
        const t = await getJob(ws, transientJob.id);
        const p = await getJob(ws, permanentJob.id);
        if (t?.status === 'dead_letter' && p?.status === 'failed') {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      await pool.stop();

      const finalTransient = await getJob(ws, transientJob.id);
      const finalPermanent = await getJob(ws, permanentJob.id);

      assert.equal(finalTransient?.status, 'dead_letter');
      assert.equal(attemptsByJob.get(transientJob.id), 2);
      assert.ok(finalTransient?.lastError?.includes('429'));

      assert.equal(finalPermanent?.status, 'failed');
      assert.equal(attemptsByJob.get(permanentJob.id), 1);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('listJobs batches parallel reads (>32 jobs) and pruneOldTerminalJobs cleans only aged terminal jobs', async () => {
    const ws = await makeTempWorkspace();
    try {
      // Create 40 jobs to exercise multiple batches of BATCH_SIZE = 32
      const created = await Promise.all(
        Array.from({ length: 40 }, (_, i) =>
          enqueueJob(ws, {
            title: `Batch Job ${i}`,
            featureRequest: `Feature ${i}`,
            priority: i % 5,
          })
        )
      );

      const allListed = await listJobs(ws);
      assert.equal(allListed.length, 40);

      // Mark 2 jobs as old terminal jobs (completed & cancelled) with logs
      const oldCompleted = created[0];
      const oldCancelled = created[1];
      const recentCompleted = created[2];
      const activeQueued = created[3];

      const oldIso = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
      await appendJobLog(ws, oldCompleted.id, 'old completed log\n');
      await appendJobLog(ws, oldCancelled.id, 'old cancelled log\n');

      await updateJobStatus(ws, oldCompleted.id, { status: 'completed', finishedAt: oldIso });
      await updateJobStatus(ws, oldCancelled.id, { status: 'cancelled', finishedAt: oldIso });
      await updateJobStatus(ws, recentCompleted.id, {
        status: 'completed',
        finishedAt: new Date().toISOString(),
      });

      const prunedCount = await pruneOldTerminalJobs(ws, 7 * 24 * 60 * 60 * 1000);
      assert.equal(prunedCount, 2);

      assert.equal(await getJob(ws, oldCompleted.id), undefined);
      assert.equal(await getJob(ws, oldCancelled.id), undefined);
      assert.equal(await readJobLog(ws, oldCompleted.id), '');
      assert.equal(await readJobLog(ws, oldCancelled.id), '');

      // Recent terminal job and active queued job must remain intact
      assert.equal((await getJob(ws, recentCompleted.id))?.status, 'completed');
      assert.equal((await getJob(ws, activeQueued.id))?.status, 'queued');
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });
});
