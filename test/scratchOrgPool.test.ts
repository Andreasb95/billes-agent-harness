import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { FactoryConfigSchema, HarnessConfigSchema } from '../src/config/schemas/qualityConfig';
import {
  ScratchOrgPool,
  ScratchOrgPoolExhaustedError,
  type ScratchOrgPoolDeps,
} from '../src/core/scratchOrgPool';

async function withIsolatedHarnessHome<T>(
  fn: (ctx: { workspaceRoot: string; harnessHome: string }) => Promise<T>
): Promise<T> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-scratch-pool-'));
  const workspaceRoot = path.join(tmpRoot, 'workspace');
  const harnessHome = path.join(tmpRoot, 'harness-home');
  await fs.mkdir(workspaceRoot, { recursive: true });
  await fs.mkdir(harnessHome, { recursive: true });

  const previousHome = process.env.BILLES_HARNESS_HOME;
  process.env.BILLES_HARNESS_HOME = harnessHome;
  try {
    return await fn({ workspaceRoot, harnessHome });
  } finally {
    if (previousHome === undefined) {
      delete process.env.BILLES_HARNESS_HOME;
    } else {
      process.env.BILLES_HARNESS_HOME = previousHome;
    }
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

test('FactoryConfigSchema defaults to sandbox orgMode and conflictScheduling enabled', () => {
  const factory = FactoryConfigSchema.parse({});
  assert.equal(factory.orgMode, 'sandbox');
  assert.equal(factory.conflictScheduling.enabled, true);
  assert.equal(factory.scratchOrgPool, undefined);
  assert.equal(factory.prWatch, undefined);
  assert.equal(factory.externalIntake, undefined);

  const harness = HarnessConfigSchema.parse({});
  assert.equal(harness.factory.orgMode, 'sandbox');
  assert.equal(harness.factory.conflictScheduling.enabled, true);
});

test('FactoryConfigSchema parses scratch-org-pool and optional factory sub-configs with defaults', () => {
  const parsed = FactoryConfigSchema.parse({
    orgMode: 'scratch-org-pool',
    scratchOrgPool: {
      devHub: 'my-dev-hub',
    },
    conflictScheduling: { enabled: false },
    prWatch: { enabled: true },
    externalIntake: {
      github: { enabled: true, repo: 'org/repo', label: 'factory' },
      jira: { enabled: true, baseUrl: 'https://example.atlassian.net', projectKey: 'SF' },
    },
  });

  assert.equal(parsed.orgMode, 'scratch-org-pool');
  assert.equal(parsed.conflictScheduling.enabled, false);
  assert.deepEqual(parsed.scratchOrgPool, {
    maxPoolSize: 4,
    devHub: 'my-dev-hub',
    definitionFile: 'config/project-scratch-def.json',
    durationDays: 1,
    recycleAfterRuns: 5,
  });
  assert.deepEqual(parsed.prWatch, {
    enabled: true,
    pollIntervalMs: 60_000,
    maxAutoRepairs: 2,
    autoRepairOnCiFailure: true,
    autoRepairOnReviewComments: true,
  });
  assert.equal(parsed.externalIntake?.github?.repo, 'org/repo');
  assert.equal(parsed.externalIntake?.jira?.projectKey, 'SF');
});

test('ScratchOrgPool acquires new org, releases it to available, and reuses it', async () => {
  await withIsolatedHarnessHome(async ({ workspaceRoot }) => {
    let clock = Date.parse('2026-01-01T00:00:00.000Z');
    const createdAliases: string[] = [];
    const deletedAliases: string[] = [];

    const deps: ScratchOrgPoolDeps = {
      now: () => clock,
      createOrg: async (opts) => {
        createdAliases.push(opts.alias);
        return { alias: opts.alias, username: `${opts.alias}@scratch.example.com` };
      },
      deleteOrg: async (alias) => {
        deletedAliases.push(alias);
      },
    };

    const pool = new ScratchOrgPool(workspaceRoot, { maxPoolSize: 2, recycleAfterRuns: 3 }, deps);

    const first = await pool.acquire('job-1');
    assert.match(first.alias, /^billes-pool-/);
    assert.equal(first.status, 'leased');
    assert.equal(first.leasedByJobId, 'job-1');
    assert.equal(first.runCount, 0);
    assert.equal(createdAliases.length, 1);

    await pool.release(first.alias);
    const statusAfterRelease = await pool.getStatus();
    assert.equal(statusAfterRelease.total, 1);
    assert.equal(statusAfterRelease.available, 1);
    assert.equal(statusAfterRelease.leased, 0);
    assert.equal(statusAfterRelease.orgs[0].runCount, 1);
    assert.equal(statusAfterRelease.orgs[0].leasedByJobId, undefined);

    clock += 60_000;
    const second = await pool.acquire('job-2');
    assert.equal(second.alias, first.alias);
    assert.equal(second.leasedByJobId, 'job-2');
    assert.equal(second.status, 'leased');
    assert.equal(createdAliases.length, 1);
    assert.equal(deletedAliases.length, 0);
  });
});

test('ScratchOrgPool retires and deletes org once recycleAfterRuns is reached or failed', async () => {
  await withIsolatedHarnessHome(async ({ workspaceRoot }) => {
    const deletedAliases: string[] = [];
    let counter = 0;

    const pool = new ScratchOrgPool(
      workspaceRoot,
      { maxPoolSize: 2, recycleAfterRuns: 2 },
      {
        createOrg: async (opts) => {
          counter += 1;
          return { alias: opts.alias, username: `user-${counter}@scratch.example.com` };
        },
        deleteOrg: async (alias) => {
          deletedAliases.push(alias);
        },
      }
    );

    const org1 = await pool.acquire('job-1');
    await pool.release(org1.alias); // runCount = 1 (< 2) -> available
    assert.equal(deletedAliases.length, 0);

    const org1Reused = await pool.acquire('job-2');
    assert.equal(org1Reused.alias, org1.alias);
    await pool.release(org1Reused.alias); // runCount = 2 (>= 2) -> retired & deleted

    assert.deepEqual(deletedAliases, [org1.alias]);
    const statusAfterRecycle = await pool.getStatus();
    assert.equal(statusAfterRecycle.total, 0);

    // Also verify failed release retires immediately
    const org2 = await pool.acquire('job-3');
    await pool.release(org2.alias, { failed: true });
    assert.deepEqual(deletedAliases, [org1.alias, org2.alias]);
    assert.equal((await pool.getStatus()).total, 0);
  });
});

test('ScratchOrgPool throws ScratchOrgPoolExhaustedError when maxPoolSize is reached', async () => {
  await withIsolatedHarnessHome(async ({ workspaceRoot }) => {
    const pool = new ScratchOrgPool(
      workspaceRoot,
      { maxPoolSize: 2 },
      {
        createOrg: async (opts) => ({ alias: opts.alias }),
        deleteOrg: async () => undefined,
      }
    );

    await pool.acquire('job-1');
    await pool.acquire('job-2');

    await assert.rejects(
      () => pool.acquire('job-3'),
      (err: unknown) => err instanceof ScratchOrgPoolExhaustedError && err.maxPoolSize === 2 && err.leasedCount === 2
    );
  });
});

test('ScratchOrgPool pruneExpired deletes and removes expired orgs', async () => {
  await withIsolatedHarnessHome(async ({ workspaceRoot }) => {
    let clock = Date.parse('2026-01-01T00:00:00.000Z');
    const deletedAliases: string[] = [];

    const pool = new ScratchOrgPool(
      workspaceRoot,
      { maxPoolSize: 2, durationDays: 1 },
      {
        now: () => clock,
        createOrg: async (opts) => ({ alias: opts.alias }),
        deleteOrg: async (alias) => {
          deletedAliases.push(alias);
        },
      }
    );

    const org1 = await pool.acquire('job-1');
    await pool.release(org1.alias);

    // Advance 25 hours past 1-day expiration
    clock += 25 * 60 * 60 * 1000;
    const pruned = await pool.pruneExpired();

    assert.deepEqual(pruned, [org1.alias]);
    assert.deepEqual(deletedAliases, [org1.alias]);

    const status = await pool.getStatus('scratch-org-pool');
    assert.equal(status.orgMode, 'scratch-org-pool');
    assert.equal(status.total, 0);
    assert.equal(status.available, 0);
    assert.equal(status.leased, 0);
  });
});
