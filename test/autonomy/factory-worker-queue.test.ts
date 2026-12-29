import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { HeadlessHostAdapter } from '../../src/core/headlessHostAdapter';
import {
  cancelJob,
  claimNextJob,
  enqueueJob,
  getInboxDir,
  getJob,
  ingestInboxSpecs,
  listJobs,
  retryJob,
  updateJobStatus,
} from '../../src/core/jobQueue';
import { FactoryWorkerPool } from '../../src/core/workerPool';

async function makeTempWorkspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'billes-factory-test-'));
}

describe('Factory Job Queue & Worker Pool', () => {
  it('enqueues jobs with priority ordering and claims atomically across concurrent workers', async () => {
    const ws = await makeTempWorkspace();
    try {
      const low = await enqueueJob(ws, {
        featureRequest: '# Low Priority Feature\nImplement low priority item.',
        priority: 1,
      });
      const high = await enqueueJob(ws, {
        featureRequest: '# High Priority Feature\nImplement high priority item.',
        priority: 10,
      });

      assert.equal(low.title, 'Low Priority Feature');
      assert.equal(high.title, 'High Priority Feature');

      const [c1, c2, c3] = await Promise.all([
        claimNextJob(ws, 'worker-a'),
        claimNextJob(ws, 'worker-b'),
        claimNextJob(ws, 'worker-c'),
      ]);

      const claimedIds = [c1?.id, c2?.id, c3?.id].filter(Boolean);
      assert.equal(claimedIds.length, 2);
      assert.ok(claimedIds.includes(high.id));
      assert.ok(claimedIds.includes(low.id));
      assert.notEqual(c1?.id, c2?.id);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('reclaims running jobs whose lease has expired', async () => {
    const ws = await makeTempWorkspace();
    try {
      const job = await enqueueJob(ws, { featureRequest: '# Stale Lease Job\nTest lease recovery.' });
      await updateJobStatus(ws, job.id, {
        status: 'running',
        workerId: 'dead-worker',
        leaseExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      });

      const reclaimed = await claimNextJob(ws, 'live-worker');
      assert.ok(reclaimed);
      assert.equal(reclaimed.id, job.id);
      assert.equal(reclaimed.workerId, 'live-worker');
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('ingests markdown specs from .harness/inbox/ and archives them to processed/', async () => {
    const ws = await makeTempWorkspace();
    try {
      const inbox = getInboxDir(ws);
      await fs.mkdir(inbox, { recursive: true });
      await fs.writeFile(
        path.join(inbox, 'rate-limiter.md'),
        '# API Rate Limiter\nAdd token-bucket rate limiting middleware with unit tests.',
        'utf-8'
      );

      const ingested = await ingestInboxSpecs(ws, { baseBranch: 'main' });
      assert.equal(ingested.length, 1);
      assert.equal(ingested[0].title, 'API Rate Limiter');
      assert.equal(ingested[0].baseBranch, 'main');
      assert.equal(ingested[0].autoApproveSpec, true);

      const remaining = await fs.readdir(inbox);
      assert.ok(!remaining.includes('rate-limiter.md'));
      assert.ok(remaining.includes('processed'));

      const processedFiles = await fs.readdir(path.join(inbox, 'processed'));
      assert.equal(processedFiles.length, 1);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('supports cancel and retry lifecycle transitions', async () => {
    const ws = await makeTempWorkspace();
    try {
      const job = await enqueueJob(ws, { featureRequest: 'Cancelable spec' });
      const cancelled = await cancelJob(ws, job.id);
      assert.equal(cancelled?.status, 'cancelled');

      const retried = await retryJob(ws, job.id);
      assert.equal(retried?.status, 'queued');
      assert.equal(retried?.error, undefined);
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  it('HeadlessHostAdapter auto-approves standard gates and blocks requireHuman gates', async () => {
    const adapter = new HeadlessHostAdapter({
      workspaceRoot: process.cwd(),
      completionDriver: async () => 'ok',
    });

    assert.equal(await adapter.requestApproval('Approve Plan', 'Plan details'), true);
    assert.equal(
      await adapter.requestApproval('Deploy Prod', 'Prod deploy', { requireHuman: true }),
      false
    );
    const review = await adapter.requestReviewGate('Review', 'Details');
    assert.equal(review.action, 'approve');
    const answer = await adapter.promptInput('Branch', 'Pick branch', { defaultValue: 'main' });
    assert.equal(answer, 'main');
  });

  it('FactoryWorkerPool executes queued and inbox specs concurrently and records PR URLs', async () => {
    const ws = await makeTempWorkspace();
    try {
      const inbox = getInboxDir(ws);
      await fs.mkdir(inbox, { recursive: true });
      await fs.writeFile(path.join(inbox, 'spec-a.md'), '# Spec A\nBuild A', 'utf-8');
      await enqueueJob(ws, { featureRequest: '# Spec B\nBuild B' });

      const pool = new FactoryWorkerPool({
        workspaceRoot: ws,
        concurrency: 2,
        pollIntervalMs: 50,
        once: true,
        jobRunner: async (job) => ({
          status: 'pr_opened',
          specId: `spec-${job.id}`,
          prUrl: `https://github.com/example/repo/pull/${job.title.includes('A') ? 101 : 102}`,
          branchName: `feat/${job.id}`,
          costUsd: 0.12,
        }),
      });

      pool.start();
      await pool.waitForCompletion();

      const jobs = await listJobs(ws);
      assert.equal(jobs.length, 2);
      for (const j of jobs) {
        const stored = await getJob(ws, j.id);
        assert.equal(stored?.status, 'pr_opened', `Job ${j.id} failed with error: ${stored?.error}`);
        assert.ok(stored?.prUrl?.startsWith('https://github.com/example/repo/pull/'));
      }
    } finally {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });
});
