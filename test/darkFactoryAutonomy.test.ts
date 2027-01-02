import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  claimNextJob,
  enqueueJob,
  extractJobDomainHints,
  getJob,
  listJobs,
  updateJobStatus,
} from '../src/core/jobQueue';
import { FactoryWorkerPool, type ScratchOrgPoolLike } from '../src/core/workerPool';
import {
  detectActionablePrRepairSignals,
  pollOpenPrsForAutoRepair,
} from '../src/core/prAutoRepair';
import { ingestExternalIssues, type ExternalTicket } from '../src/core/externalIntake';

async function makeTempWorkspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'billes-dark-factory-autonomy-'));
}

describe('FACT-2: Dark Factory Autonomy', () => {
  describe('Cross-job conflict-aware scheduling', () => {
    it('extractJobDomainHints extracts file paths, custom objects/fields, Apex classes, and backticked tokens', () => {
      const hints = extractJobDomainHints(
        'Refactor AccountService for Invoice__c',
        'Update `force-app/main/default/classes/AccountService.cls` and field `Total_Amount__c` used by `orderSummaryLwc` and OrderTriggerHandler.'
      );

      assert.ok(hints.includes('accountservice'), `Expected accountservice in ${JSON.stringify(hints)}`);
      assert.ok(hints.includes('invoice__c'), `Expected invoice__c in ${JSON.stringify(hints)}`);
      assert.ok(
        hints.includes('force-app/main/default/classes/accountservice.cls'),
        `Expected file path in ${JSON.stringify(hints)}`
      );
      assert.ok(hints.includes('total_amount__c'), `Expected total_amount__c in ${JSON.stringify(hints)}`);
      assert.ok(hints.includes('ordersummarylwc'), `Expected ordersummarylwc in ${JSON.stringify(hints)}`);
      assert.ok(
        hints.includes('ordertriggerhandler'),
        `Expected ordertriggerhandler in ${JSON.stringify(hints)}`
      );
    });

    it('claimNextJob skips conflicting queued jobs while claiming non-conflicting and hintless jobs concurrently', async () => {
      const ws = await makeTempWorkspace();
      try {
        const jobA = await enqueueJob(ws, {
          title: 'Update AccountService validation',
          featureRequest: 'Modify AccountService to validate billing address.',
          priority: 10,
        });
        const jobB = await enqueueJob(ws, {
          title: 'Add AccountService discount logic',
          featureRequest: 'Extend AccountService with tiered discounts.',
          priority: 9,
        });
        const jobC = await enqueueJob(ws, {
          title: 'Build CaseEscalationBatch',
          featureRequest: 'Create CaseEscalationBatch for SLA breaches.',
          priority: 5,
        });
        const jobD = await enqueueJob(ws, {
          title: 'General docs cleanup',
          featureRequest: 'Fix spelling mistakes in documentation.',
          priority: 1,
        });

        assert.equal(jobD.domainHints, undefined);

        // Worker 1 claims highest-priority jobA (AccountService)
        const claimed1 = await claimNextJob(ws, 'worker-1');
        assert.equal(claimed1?.id, jobA.id);

        // Worker 2 must skip jobB (conflicts on accountservice) and claim non-conflicting jobC
        const claimed2 = await claimNextJob(ws, 'worker-2');
        assert.equal(claimed2?.id, jobC.id);

        // Worker 3 must still skip jobB and claim hintless jobD
        const claimed3 = await claimNextJob(ws, 'worker-3');
        assert.equal(claimed3?.id, jobD.id);

        // Worker 4 gets nothing while jobA is still running
        const claimed4 = await claimNextJob(ws, 'worker-4');
        assert.equal(claimed4, undefined);

        // Unless avoidConflicts is explicitly disabled
        const claimedWhenDisabled = await claimNextJob(ws, 'worker-override', {
          avoidConflicts: false,
        });
        assert.equal(claimedWhenDisabled?.id, jobB.id);
      } finally {
        await fs.rm(ws, { recursive: true, force: true });
      }
    });
  });

  describe('FactoryWorkerPool sandbox vs scratch-org-pool routing', () => {
    it('routes sandbox mode to defaultDevOrg without touching scratchOrgPool', async () => {
      const ws = await makeTempWorkspace();
      try {
        let acquireCalls = 0;
        let releaseCalls = 0;
        const fakePool: ScratchOrgPoolLike = {
          async acquire() {
            acquireCalls += 1;
            return { alias: 'scratch-unused' };
          },
          async release() {
            releaseCalls += 1;
          },
        };

        const seenDevOrgs: Array<{ jobId: string; devOrg?: string }> = [];
        const job = await enqueueJob(ws, {
          title: 'Sandbox Job',
          featureRequest: 'Deploy to shared sandbox.',
        });

        const pool = new FactoryWorkerPool({
          workspaceRoot: ws,
          concurrency: 1,
          pollIntervalMs: 200,
          defaultDevOrg: 'dev-sandbox-1',
          orgMode: 'sandbox',
          scratchOrgPool: fakePool,
          once: true,
          jobRunner: async (j) => {
            seenDevOrgs.push({ jobId: j.id, devOrg: j.devOrg });
            return { status: 'completed' };
          },
        });

        pool.start();
        await pool.waitForCompletion();

        assert.equal(acquireCalls, 0);
        assert.equal(releaseCalls, 0);
        assert.deepEqual(seenDevOrgs, [{ jobId: job.id, devOrg: 'dev-sandbox-1' }]);
        assert.equal((await getJob(ws, job.id))?.status, 'completed');
      } finally {
        await fs.rm(ws, { recursive: true, force: true });
      }
    });

    it('acquires and releases isolated scratch orgs in scratch-org-pool mode and honors per-job sandbox override', async () => {
      const ws = await makeTempWorkspace();
      try {
        const acquiredFor: string[] = [];
        const released: Array<{ alias: string; failed?: boolean }> = [];
        let counter = 0;

        const fakePool: ScratchOrgPoolLike = {
          async acquire(jobId: string) {
            counter += 1;
            acquiredFor.push(jobId);
            return { alias: `scratch-pool-${counter}` };
          },
          async release(alias: string, options?: { failed?: boolean }) {
            released.push({ alias, failed: options?.failed });
          },
        };

        const poolJob = await enqueueJob(ws, {
          title: 'Isolated Scratch Job',
          featureRequest: 'Run in isolated scratch org for BillingService.',
          priority: 10,
        });
        const overrideSandboxJob = await enqueueJob(ws, {
          title: 'Per-Job Sandbox Override',
          featureRequest: 'Run in shared sandbox for LeadService.',
          orgMode: 'sandbox',
          priority: 5,
        });

        const seenByJob = new Map<string, string | undefined>();

        const workerPool = new FactoryWorkerPool({
          workspaceRoot: ws,
          concurrency: 2,
          pollIntervalMs: 200,
          defaultDevOrg: 'shared-dev-sbx',
          orgMode: 'scratch-org-pool',
          scratchOrgPool: fakePool,
          once: true,
          jobRunner: async (j) => {
            seenByJob.set(j.id, j.devOrg);
            return { status: 'completed' };
          },
        });

        workerPool.start();
        await workerPool.waitForCompletion();

        assert.deepEqual(acquiredFor, [poolJob.id]);
        assert.equal(seenByJob.get(poolJob.id), 'scratch-pool-1');
        assert.equal(seenByJob.get(overrideSandboxJob.id), 'shared-dev-sbx');
        assert.deepEqual(released, [{ alias: 'scratch-pool-1', failed: false }]);
      } finally {
        await fs.rm(ws, { recursive: true, force: true });
      }
    });

    it('re-queues cleanly with nextRetryAt backoff when ScratchOrgPoolExhaustedError is thrown', async () => {
      const ws = await makeTempWorkspace();
      try {
        let attempts = 0;
        const fakePool: ScratchOrgPoolLike = {
          async acquire() {
            attempts += 1;
            const err = new Error('Scratch org pool exhausted');
            err.name = 'ScratchOrgPoolExhaustedError';
            throw err;
          },
          async release() {},
        };

        const job = await enqueueJob(ws, {
          title: 'Pool Exhausted Job',
          featureRequest: 'Needs a scratch org from pool.',
          maxAttempts: 2,
        });

        const workerPool = new FactoryWorkerPool({
          workspaceRoot: ws,
          concurrency: 1,
          pollIntervalMs: 200,
          retryBaseDelayMs: 60_000,
          orgMode: 'scratch-org-pool',
          scratchOrgPool: fakePool,
          jobRunner: async () => ({ status: 'completed' }),
        });

        workerPool.start();
        const deadline = Date.now() + 2_000;
        while (Date.now() < deadline) {
          const current = await getJob(ws, job.id);
          if (attempts >= 1 && current?.status === 'queued' && current.nextRetryAt) {
            break;
          }
          await new Promise((r) => setTimeout(r, 40));
        }
        await workerPool.stop();

        const updated = await getJob(ws, job.id);
        assert.equal(attempts, 1);
        assert.equal(updated?.status, 'queued');
        assert.ok(updated?.nextRetryAt);
        assert.equal(updated?.attemptCount, 0);
      } finally {
        await fs.rm(ws, { recursive: true, force: true });
      }
    });
  });

  describe('Autonomous PR feedback & CI auto-repair', () => {
    it('detectActionablePrRepairSignals filters passing checks, bots, resolved comments, and already-repaired signals', () => {
      const signals = detectActionablePrRepairSignals({
        ciChecks: [
          { id: 'chk-1', name: 'Apex Tests', conclusion: 'SUCCESS' },
          { id: 'chk-2', name: 'LWC Jest', conclusion: 'FAILURE', detailsUrl: 'https://ci/2' },
          { id: 'chk-3', name: 'Lint', conclusion: 'FAILURE' },
        ],
        reviewComments: [
          { id: 'c-1', author: 'dependabot[bot]', body: 'Bump deps' },
          { id: 'c-2', author: 'alice', body: 'Already fixed', resolved: true },
          { id: 'c-3', author: 'bob', body: 'Looks good!', state: 'APPROVED' },
          {
            id: 'c-4',
            author: 'carol',
            body: 'Please add null check on accountId.',
            state: 'CHANGES_REQUESTED',
            path: 'force-app/main/default/classes/AccountService.cls',
            line: 42,
          },
          { id: 'c-5', author: 'dave', body: 'Old comment already handled.' },
        ],
        repairedSignalIds: ['ci:chk-3:failure', 'review:c-5'],
      });

      assert.equal(signals.length, 2);
      assert.equal(signals[0]?.signalId, 'ci:chk-2:failure');
      assert.equal(signals[0]?.kind, 'ci_failure');
      assert.equal(signals[1]?.signalId, 'review:c-4');
      assert.equal(signals[1]?.kind, 'review_comment');
      assert.ok(signals[1]?.summary.includes('AccountService.cls:42'));
    });

    it('pollOpenPrsForAutoRepair enqueues bounded repair jobs and never duplicates repaired signals', async () => {
      const ws = await makeTempWorkspace();
      try {
        const prJob = await enqueueJob(ws, {
          title: 'Account Sync Feature',
          featureRequest: 'Implement AccountSyncService.',
          priority: 2,
        });
        await updateJobStatus(ws, prJob.id, {
          status: 'pr_opened',
          prUrl: 'https://github.com/org/repo/pull/101',
          branchName: 'feat/account-sync',
        });

        let pollCall = 0;
        const fetchPrState = async () => {
          pollCall += 1;
          if (pollCall <= 2) {
            return {
              state: 'OPEN',
              ciChecks: [{ id: 'ci-1', name: 'Unit Tests', conclusion: 'FAILURE' }],
              reviewComments: [
                { id: 'rev-1', author: 'reviewer1', body: 'Handle empty list input.' },
              ],
            };
          }
          if (pollCall === 3) {
            return {
              state: 'OPEN',
              ciChecks: [{ id: 'ci-2', name: 'PMD Scan', conclusion: 'FAILURE' }],
              reviewComments: [],
            };
          }
          return {
            state: 'OPEN',
            ciChecks: [{ id: 'ci-3', name: 'Deploy Check', conclusion: 'FAILURE' }],
            reviewComments: [],
          };
        };

        // Poll 1: enqueues repair #1
        const r1 = await pollOpenPrsForAutoRepair(ws, { maxAutoRepairs: 2 }, { fetchPrState });
        assert.equal(r1.enqueuedJobs.length, 1);
        assert.ok((r1.enqueuedJobs[0]?.priority ?? 0) >= 10);
        assert.equal(r1.enqueuedJobs[0]?.baseBranch, 'feat/account-sync');

        // Poll 2: same signals -> must NOT enqueue duplicate
        const r2 = await pollOpenPrsForAutoRepair(ws, { maxAutoRepairs: 2 }, { fetchPrState });
        assert.equal(r2.enqueuedJobs.length, 0);

        // Poll 3: new CI failure -> enqueues repair #2 (hits maxAutoRepairs=2)
        const r3 = await pollOpenPrsForAutoRepair(ws, { maxAutoRepairs: 2 }, { fetchPrState });
        assert.equal(r3.enqueuedJobs.length, 1);

        // Poll 4: another new CI failure -> bounded by maxAutoRepairs=2, must NOT enqueue
        const r4 = await pollOpenPrsForAutoRepair(ws, { maxAutoRepairs: 2 }, { fetchPrState });
        assert.equal(r4.enqueuedJobs.length, 0);

        const parentAfter = await getJob(ws, prJob.id);
        assert.equal(parentAfter?.repairAttemptCount, 2);
        assert.deepEqual(parentAfter?.repairedSignalIds, [
          'ci:ci-1:failure',
          'review:rev-1',
          'ci:ci-2:failure',
        ]);
      } finally {
        await fs.rm(ws, { recursive: true, force: true });
      }
    });
  });

  describe('External issue-tracker intake', () => {
    it('ingestExternalIssues enqueues GitHub and Jira tickets and deduplicates by externalId', async () => {
      const ws = await makeTempWorkspace();
      try {
        const ghTickets: ExternalTicket[] = [
          {
            externalId: 'github#42',
            source: 'github',
            title: 'Add Invoice__c validation rule',
            body: 'Ensure Invoice__c due date is in the future.',
            url: 'https://github.com/org/repo/issues/42',
          },
          {
            externalId: 'github#42',
            source: 'github',
            title: 'Duplicate in same batch',
            body: 'Should be skipped.',
          },
        ];
        const jiraTickets: ExternalTicket[] = [
          {
            externalId: 'jira#SF-101',
            source: 'jira',
            title: 'Optimize OrderSelector SOQL',
            body: 'Add selective filter on Status__c.',
            url: 'https://org.atlassian.net/browse/SF-101',
            priority: 5,
          },
        ];

        const config = {
          enabled: true,
          github: { enabled: true, label: 'factory-ready' },
          jira: { enabled: true, jql: 'labels = factory-ready' },
          defaultOrgMode: 'scratch-org-pool' as const,
        };
        const deps = {
          fetchGithubIssues: async () => ghTickets,
          fetchJiraIssues: async () => jiraTickets,
        };

        const firstRun = await ingestExternalIssues(ws, config, deps);
        assert.equal(firstRun.fetchedCount, 3);
        assert.equal(firstRun.enqueuedJobs.length, 2);
        assert.deepEqual(firstRun.skippedDuplicateIds, ['github#42']);

        const allJobs = await listJobs(ws);
        assert.equal(allJobs.length, 2);
        const ids = allJobs.map((j) => j.externalId).sort();
        assert.deepEqual(ids, ['github#42', 'jira#SF-101']);
        assert.equal(allJobs[0]?.orgMode, 'scratch-org-pool');

        // Second run with the same tickets must skip all of them
        const secondRun = await ingestExternalIssues(ws, config, deps);
        assert.equal(secondRun.enqueuedJobs.length, 0);
        assert.deepEqual(secondRun.skippedDuplicateIds.sort(), ['github#42', 'github#42', 'jira#SF-101']);
        assert.equal((await listJobs(ws)).length, 2);
      } finally {
        await fs.rm(ws, { recursive: true, force: true });
      }
    });
  });
});
