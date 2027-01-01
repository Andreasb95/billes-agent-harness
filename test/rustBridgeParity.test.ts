import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import {
  applyUiEventToActiveRunSummary,
  startRustBridge,
} from '../src/adapters/rust/rustBridge';
import {
  ActiveRunSummary,
  dispatchSharedHarnessApi,
} from '../src/adapters/shared/harnessApiDispatcher';
import { QuarantineStore } from '../src/core/quarantineStore';

function createLineCollector(stream: PassThrough): {
  nextMessage: () => Promise<Record<string, unknown>>;
} {
  const queue: Record<string, unknown>[] = [];
  const waiters: Array<(msg: Record<string, unknown>) => void> = [];
  let buffer = '';

  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        const waiter = waiters.shift();
        if (waiter) {
          waiter(parsed);
        } else {
          queue.push(parsed);
        }
      }
      idx = buffer.indexOf('\n');
    }
  });

  return {
    nextMessage: () => {
      const queued = queue.shift();
      if (queued) {
        return Promise.resolve(queued);
      }
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
}

test('workflow_usage telemetry populates activeRun usage tokens and AI credits in /api/monitoring', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-bridge-telemetry-'));
  try {
    const nowIso = new Date().toISOString();
    const runSummary: ActiveRunSummary = {
      specId: 'spec-123',
      featureRequest: 'Test telemetry',
      flowMode: 'sdd',
      startedAt: nowIso,
      updatedAt: nowIso,
      packageStatuses: {},
    };

    // Canonical UiEvent shape: { type: 'workflow_usage', usage: WorkflowUsageSummary }
    applyUiEventToActiveRunSummary(runSummary, {
      type: 'workflow_usage',
      usage: {
        totalInputTokens: 12_500,
        totalCacheReadTokens: 4_200,
        totalCacheWriteTokens: 800,
        totalOutputTokens: 3_100,
        totalAiCredits: 1.75,
        totalCalls: 6,
        totalToolCalls: 14,
        byRole: {},
      },
    });

    const mon = await dispatchSharedHarnessApi(
      'GET',
      '/api/monitoring',
      {},
      {
        getWorkspaceRoot: () => tmpRoot,
        getModelOverride: () => undefined,
        setModelOverride: () => {},
        getActiveRunStatus: () => runSummary,
      }
    );

    assert.ok(mon);
    assert.equal(mon.status, 200);
    const usage = mon.body.usage as Record<string, number>;
    assert.equal(usage.activeRunInputTokens, 12_500);
    assert.equal(usage.activeRunCacheReadTokens, 4_200);
    assert.equal(usage.activeRunCacheWriteTokens, 800);
    assert.equal(usage.activeRunOutputTokens, 3_100);
    assert.equal(usage.activeRunAiCredits, 1.75);
    assert.equal(usage.activeRunCalls, 6);
    assert.equal(usage.activeRunToolCalls, 14);

    // Backwards-compatible legacy shape: { type: 'workflow_usage', summary: ... }
    applyUiEventToActiveRunSummary(runSummary, {
      type: 'workflow_usage',
      summary: {
        totalInputTokens: 500,
        totalOutputTokens: 200,
        totalAiCredits: 0.1,
      },
    });
    assert.equal((runSummary.usageSummary as Record<string, number>).totalInputTokens, 500);
    assert.equal((runSummary.usageSummary as Record<string, number>).totalAiCredits, 0.1);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('rustBridge API parity endpoints: context, skills, agents, git/branches, blast-radius, quarantine', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-bridge-parity-'));

  // Seed a minimal Salesforce project with an Apex class, test class, and a custom skill
  await fs.writeFile(
    path.join(tmpRoot, 'sfdx-project.json'),
    JSON.stringify({
      packageDirectories: [{ path: 'force-app', default: true }],
      sourceApiVersion: '62.0',
    }),
    'utf8'
  );
  const classesDir = path.join(tmpRoot, 'force-app', 'main', 'default', 'classes');
  await fs.mkdir(classesDir, { recursive: true });
  await fs.writeFile(
    path.join(classesDir, 'AccountHealthService.cls'),
    'public with sharing class AccountHealthService {\n  public static void check() {}\n}\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(classesDir, 'AccountHealthServiceTest.cls'),
    '@IsTest\nprivate class AccountHealthServiceTest {\n  @IsTest static void testCheck() { AccountHealthService.check(); }\n}\n',
    'utf8'
  );

  const skillDir = path.join(tmpRoot, '.agent', 'skills', 'custom-parity-skill');
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: custom-parity-skill\ndescription: Parity test skill\n---\n# Parity Skill\n',
    'utf8'
  );

  const input = new PassThrough();
  const output = new PassThrough();
  const collector = createLineCollector(output);

  const bridge = startRustBridge({
    workspaceRoot: tmpRoot,
    input,
    output,
    redirectConsoleToStderr: false,
  });

  const apiCall = async (
    requestId: string,
    method: string,
    endpoint: string,
    body?: Record<string, unknown>
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    input.write(`${JSON.stringify({ type: 'api_request', requestId, method, endpoint, body })}\n`);
    const msg = await collector.nextMessage();
    assert.equal(msg.type, 'api_response');
    assert.equal(msg.requestId, requestId);
    return {
      status: msg.status as number,
      body: msg.body as Record<string, unknown>,
    };
  };

  try {
    const ready = await collector.nextMessage();
    assert.equal(ready.type, 'bridge_ready');

    // 1. GET /api/context
    const ctxRes = await apiCall('ctx-1', 'GET', '/api/context');
    assert.equal(ctxRes.status, 200);
    assert.equal(ctxRes.body.workspaceRoot, tmpRoot);
    assert.equal(ctxRes.body.isSalesforceProject, true);
    assert.ok(ctxRes.body.config && typeof ctxRes.body.config === 'object');
    assert.ok(ctxRes.body.features && typeof ctxRes.body.features === 'object');
    assert.ok(Array.isArray(ctxRes.body.branches));
    assert.ok(Array.isArray(ctxRes.body.skills));
    assert.ok(ctxRes.body.rolePolicies && typeof ctxRes.body.rolePolicies === 'object');
    assert.equal(ctxRes.body.specsCount, 0);
    assert.ok(Array.isArray(ctxRes.body.orgs));

    // 2. GET /api/skills
    const skillsRes = await apiCall('sk-1', 'GET', '/api/skills');
    assert.equal(skillsRes.status, 200);
    const skills = skillsRes.body.skills as Array<{ name: string; description: string }>;
    assert.ok(Array.isArray(skills));
    assert.ok(
      skills.some((s) => s.name === 'custom-parity-skill'),
      'Expected custom-parity-skill to be discovered'
    );

    // 3. GET /api/agents
    const agentsRes = await apiCall('ag-1', 'GET', '/api/agents');
    assert.equal(agentsRes.status, 200);
    const rolePolicies = agentsRes.body.rolePolicies as Record<string, unknown>;
    assert.ok(rolePolicies['architect']);
    assert.ok(rolePolicies['developer']);
    assert.ok(rolePolicies['tester']);
    assert.ok(rolePolicies['reviewer']);

    // 4. GET /api/git/branches
    const gitRes = await apiCall('git-1', 'GET', '/api/git/branches');
    assert.equal(gitRes.status, 200);
    assert.equal(gitRes.body.isGitRepo, false);
    assert.equal(gitRes.body.currentBranch, null);
    assert.deepEqual(gitRes.body.branches, []);

    // 5. POST /api/blast-radius
    const blastRes = await apiCall('br-1', 'POST', '/api/blast-radius', {
      hints: ['Update AccountHealthService to add new health metrics'],
    });
    assert.equal(blastRes.status, 200);
    assert.ok(
      (blastRes.body.impactedTestClasses as string[]).includes('AccountHealthServiceTest'),
      'Expected AccountHealthServiceTest in impactedTestClasses'
    );
    assert.ok(
      typeof blastRes.body.formatted === 'string' &&
        (blastRes.body.formatted as string).includes('AccountHealthService'),
      'Expected formatted blast radius output'
    );

    // 6. GET /api/quarantine & POST /api/quarantine/release
    const store = new QuarantineStore();
    const q1 = await store.quarantineWrite({
      workspaceRoot: tmpRoot,
      filePath: 'force-app/main/default/classes/Blocked.cls',
      proposedContent: 'public class Blocked {}',
      guardRule: 'test_guard',
      reason: 'Blocked for parity test',
    });
    const q2 = await store.quarantineWrite({
      workspaceRoot: tmpRoot,
      filePath: 'force-app/main/default/classes/DiscardMe.cls',
      proposedContent: 'public class DiscardMe {}',
      guardRule: 'test_guard',
      reason: 'Discard test',
    });

    const listQRes = await apiCall('q-list', 'GET', '/api/quarantine');
    assert.equal(listQRes.status, 200);
    assert.equal(listQRes.body.pendingCount, 2);
    assert.equal((listQRes.body.items as unknown[]).length, 2);

    // Release q1 via patch
    const patchRes = await apiCall('q-patch', 'POST', '/api/quarantine/release', {
      quarantineId: q1.quarantine_id,
      action: 'patch',
      patchedContent: 'public with sharing class Blocked {}',
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.ok, true);
    assert.equal(patchRes.body.status, 'patched');
    const written = await fs.readFile(
      path.join(tmpRoot, 'force-app/main/default/classes/Blocked.cls'),
      'utf8'
    );
    assert.equal(written, 'public with sharing class Blocked {}');

    // Release q2 via discard
    const discardRes = await apiCall('q-discard', 'POST', '/api/quarantine/release', {
      quarantineId: q2.quarantine_id,
      action: 'discard',
    });
    assert.equal(discardRes.status, 200);
    assert.equal(discardRes.body.ok, true);
    assert.equal(discardRes.body.status, 'discarded');

    // Pending list should now be empty, while ?status=all retains patched record
    const afterPending = await apiCall('q-after-pending', 'GET', '/api/quarantine');
    assert.equal(afterPending.status, 200);
    assert.equal(afterPending.body.pendingCount, 0);
    assert.equal((afterPending.body.items as unknown[]).length, 0);

    const afterAll = await apiCall('q-after-all', 'GET', '/api/quarantine?status=all');
    assert.equal(afterAll.status, 200);
    assert.equal((afterAll.body.items as unknown[]).length, 1);

    // Validation error checks
    const badLimits = await apiCall('lim-bad', 'GET', '/api/orgs/limits');
    assert.equal(badLimits.status, 400);

    const badEval = await apiCall('ev-bad', 'POST', '/api/improvements/evaluate', {});
    assert.equal(badEval.status, 400);

    input.write(`${JSON.stringify({ type: 'shutdown', requestId: 'shut-1' })}\n`);
    const ack = await collector.nextMessage();
    assert.equal(ack.type, 'ack');
    await bridge.done;
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
