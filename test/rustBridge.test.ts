import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { RUST_BRIDGE_PROTOCOL_VERSION, startRustBridge } from '../src/adapters/rust/rustBridge';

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

test('startRustBridge emits bridge_ready, handles ping, api_request, invalid JSON, and shutdown', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const collector = createLineCollector(output);

  const bridge = startRustBridge({
    workspaceRoot: process.cwd(),
    input,
    output,
    redirectConsoleToStderr: false,
  });

  const ready = await collector.nextMessage();
  assert.equal(ready.type, 'bridge_ready');
  assert.equal(ready.protocolVersion, RUST_BRIDGE_PROTOCOL_VERSION);

  // ping -> pong
  input.write(`${JSON.stringify({ type: 'ping', requestId: 'p1' })}\n`);
  const pong = await collector.nextMessage();
  assert.equal(pong.type, 'pong');
  assert.equal(pong.requestId, 'p1');

  // invalid JSON -> bridge_error
  input.write('{bad-json\n');
  const errEv = await collector.nextMessage();
  assert.equal(errEv.type, 'bridge_error');

  // api_request -> api_response
  input.write(`${JSON.stringify({ type: 'api_request', requestId: 'a1', method: 'GET', endpoint: '/api/config' })}\n`);
  const apiRes = await collector.nextMessage();
  assert.equal(apiRes.type, 'api_response');
  assert.equal(apiRes.requestId, 'a1');
  assert.equal(apiRes.status, 200);
  assert.ok(apiRes.body && typeof apiRes.body === 'object');

  // shutdown -> ack & closes cleanly
  input.write(`${JSON.stringify({ type: 'shutdown', requestId: 's1' })}\n`);
  const ack = await collector.nextMessage();
  assert.equal(ack.type, 'ack');
  assert.equal(ack.requestId, 's1');
  assert.equal(ack.ok, true);

  await bridge.done;
});

test('startRustBridge supports command-center factory jobs, worker lifecycle, and /api/monitoring', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-rust-bridge-cmd-'));
  await fs.mkdir(path.join(tmpRoot, '.harness'), { recursive: true });
  await fs.writeFile(
    path.join(tmpRoot, '.harness', 'quality.json'),
    JSON.stringify({ factory: { pollIntervalMs: 200, concurrency: 1 } }),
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

  try {
    const ready = await collector.nextMessage();
    assert.equal(ready.type, 'bridge_ready');

    // Start & stop the factory worker pool while queue is empty
    input.write(
      `${JSON.stringify({
        type: 'api_request',
        requestId: 'w1',
        method: 'POST',
        endpoint: '/api/factory/worker',
        body: { action: 'start', concurrency: 1 },
      })}\n`
    );
    const startWorkerUpdate = await collector.nextMessage();
    assert.equal(startWorkerUpdate.type, 'factory_updated');
    const startWorkerRes = await collector.nextMessage();
    assert.equal(startWorkerRes.status, 200);
    const startWorkerBody = startWorkerRes.body as { worker: { running: boolean; concurrency: number } };
    assert.equal(startWorkerBody.worker.running, true);
    assert.equal(startWorkerBody.worker.concurrency, 1);

    input.write(
      `${JSON.stringify({
        type: 'api_request',
        requestId: 'w2',
        method: 'POST',
        endpoint: '/api/factory/worker',
        body: { action: 'stop' },
      })}\n`
    );
    const stopWorkerUpdate = await collector.nextMessage();
    assert.equal(stopWorkerUpdate.type, 'factory_updated');
    const stopWorkerRes = await collector.nextMessage();
    assert.equal(stopWorkerRes.status, 200);
    const stopWorkerBody = stopWorkerRes.body as { worker: { running: boolean } };
    assert.equal(stopWorkerBody.worker.running, false);

    // Enqueue a factory job
    input.write(
      `${JSON.stringify({
        type: 'api_request',
        requestId: 'j1',
        method: 'POST',
        endpoint: '/api/factory/jobs',
        body: {
          title: 'Monitor Test Job',
          featureRequest: 'Create Account health monitor Apex service',
          baseBranch: 'main',
          priority: 2,
          autoApproveSpec: true,
        },
      })}\n`
    );
    const enqueueUpdate = await collector.nextMessage();
    assert.equal(enqueueUpdate.type, 'factory_updated');
    assert.equal((enqueueUpdate.jobs as Array<unknown>).length, 1);
    const enqueueRes = await collector.nextMessage();
    assert.equal(enqueueRes.type, 'api_response');
    assert.equal(enqueueRes.requestId, 'j1');
    assert.equal(enqueueRes.status, 200);
    const enqueueBody = enqueueRes.body as { job: { id: string; status: string } };
    assert.ok(enqueueBody.job.id);
    assert.equal(enqueueBody.job.status, 'queued');

    // Fetch unified monitoring snapshot
    input.write(
      `${JSON.stringify({
        type: 'api_request',
        requestId: 'm1',
        method: 'GET',
        endpoint: '/api/monitoring',
      })}\n`
    );
    const monRes = await collector.nextMessage();
    assert.equal(monRes.type, 'api_response');
    assert.equal(monRes.requestId, 'm1');
    assert.equal(monRes.status, 200);
    const monBody = monRes.body as {
      workspaceRoot: string;
      activeRun: unknown;
      activeRuns: unknown[];
      worker: { running: boolean };
      factory: { counts: { total: number; queued: number }; recentJobs: Array<{ id: string }> };
      specs: { total: number };
      usage: { factoryCostUsd: number; activeRunInputTokens: number };
    };
    assert.equal(monBody.workspaceRoot, tmpRoot);
    assert.equal(monBody.activeRun, null);
    assert.deepEqual(monBody.activeRuns, []);
    assert.equal(monBody.factory.counts.total, 1);
    assert.equal(monBody.factory.counts.queued, 1);
    assert.equal(monBody.factory.recentJobs[0].id, enqueueBody.job.id);
    assert.equal(typeof monBody.usage.factoryCostUsd, 'number');
    assert.equal(monBody.usage.activeRunInputTokens, 0);

    // Cancel the queued job via command-center action
    input.write(
      `${JSON.stringify({
        type: 'api_request',
        requestId: 'j2',
        method: 'POST',
        endpoint: '/api/factory/jobs/action',
        body: { jobId: enqueueBody.job.id, action: 'cancel' },
      })}\n`
    );
    const cancelUpdate = await collector.nextMessage();
    assert.equal(cancelUpdate.type, 'factory_updated');
    const cancelRes = await collector.nextMessage();
    assert.equal(cancelRes.status, 200);
    const cancelBody = cancelRes.body as { jobs: Array<{ id: string; status: string }> };
    assert.equal(cancelBody.jobs[0].status, 'cancelled');

    input.write(`${JSON.stringify({ type: 'shutdown', requestId: 's2' })}\n`);
    const ack = await collector.nextMessage();
    assert.equal(ack.type, 'ack');
    await bridge.done;
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('startRustBridge supports eval, self-healing (heal), and skill improvements API routes', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-rust-bridge-eval-'));
  await fs.mkdir(path.join(tmpRoot, '.harness', 'checkpoints'), { recursive: true });

  const input = new PassThrough();
  const output = new PassThrough();
  const collector = createLineCollector(output);

  const bridge = startRustBridge({
    workspaceRoot: tmpRoot,
    input,
    output,
    redirectConsoleToStderr: false,
  });

  try {
    const ready = await collector.nextMessage();
    assert.equal(ready.type, 'bridge_ready');

    // GET /api/eval/scenarios
    input.write(
      `${JSON.stringify({ type: 'api_request', requestId: 'e1', method: 'GET', endpoint: '/api/eval/scenarios' })}\n`
    );
    const scenariosRes = await collector.nextMessage();
    assert.equal(scenariosRes.status, 200);
    const scenariosBody = scenariosRes.body as { scenarios: Array<{ id: string }> };
    assert.ok(Array.isArray(scenariosBody.scenarios));
    assert.ok(scenariosBody.scenarios.length > 0);

    // GET /api/eval/latest (none yet -> null)
    input.write(
      `${JSON.stringify({ type: 'api_request', requestId: 'e2', method: 'GET', endpoint: '/api/eval/latest' })}\n`
    );
    const latestRes = await collector.nextMessage();
    assert.equal(latestRes.status, 200);
    assert.equal((latestRes.body as { report: unknown }).report, null);

    // POST /api/eval/replay without recordingPath -> 400
    input.write(
      `${JSON.stringify({ type: 'api_request', requestId: 'e3', method: 'POST', endpoint: '/api/eval/replay', body: {} })}\n`
    );
    const replayErrRes = await collector.nextMessage();
    assert.equal(replayErrRes.status, 400);

    // POST /api/heal without recordingPath -> 400
    input.write(
      `${JSON.stringify({ type: 'api_request', requestId: 'h1', method: 'POST', endpoint: '/api/heal', body: {} })}\n`
    );
    const healErrRes = await collector.nextMessage();
    assert.equal(healErrRes.status, 400);

    // POST /api/heal dryRun with empty checkpoints -> 200 with 0 signatures
    input.write(
      `${JSON.stringify({
        type: 'api_request',
        requestId: 'h2',
        method: 'POST',
        endpoint: '/api/heal',
        body: { recordingPath: 'nonexistent-recording.json', dryRun: true },
      })}\n`
    );
    let healOkRes = await collector.nextMessage();
    if (healOkRes.type === 'heal_progress') {
      healOkRes = await collector.nextMessage();
    }
    assert.equal(healOkRes.type, 'api_response');
    assert.equal(healOkRes.status, 200);
    const healBody = healOkRes.body as {
      signaturesDetected: number;
      proposalsGenerated: number;
      proposalsApproved: number;
      stagedFiles: string[];
    };
    assert.equal(healBody.signaturesDetected, 0);
    assert.equal(healBody.proposalsGenerated, 0);
    assert.equal(healBody.proposalsApproved, 0);
    assert.deepEqual(healBody.stagedFiles, []);

    // GET /api/improvements
    input.write(
      `${JSON.stringify({ type: 'api_request', requestId: 'i1', method: 'GET', endpoint: '/api/improvements' })}\n`
    );
    const impRes = await collector.nextMessage();
    assert.equal(impRes.status, 200);
    assert.ok(Array.isArray((impRes.body as { proposals: unknown[] }).proposals));

    input.write(`${JSON.stringify({ type: 'shutdown', requestId: 's3' })}\n`);
    const ack = await collector.nextMessage();
    assert.equal(ack.type, 'ack');
    await bridge.done;
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
