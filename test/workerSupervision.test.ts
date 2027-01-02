import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import type { UiEvent } from '../src/adapters/ui/uiEvents';
import { FactoryProcessController } from '../src/workers/factoryProcessController';
import {
  appendStderrRingBuffer,
  launchFlowProcessBridge,
  MAX_STDERR_BYTES,
} from '../src/workers/flowProcessBridge';

async function waitFor(predicate: () => boolean, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return predicate();
}

test('appendStderrRingBuffer caps cleanly at 8 KB while preserving the tail', () => {
  assert.equal(MAX_STDERR_BYTES, 8192);

  // Under limit: preserves full content
  let buf = '';
  buf = appendStderrRingBuffer(buf, 'line 1\n');
  buf = appendStderrRingBuffer(buf, 'line 2\n');
  assert.equal(buf, 'line 1\nline 2\n');

  // Exceeding 8 KB across multiple chunks: preserves the exact trailing 8192 bytes
  const head = 'HEAD_MARKER_' + 'A'.repeat(6000);
  const middle = 'B'.repeat(4000);
  const tail = 'TAIL_MARKER_12345';
  let large = appendStderrRingBuffer('', head);
  large = appendStderrRingBuffer(large, middle);
  large = appendStderrRingBuffer(large, tail);

  assert.equal(Buffer.byteLength(large, 'utf8'), MAX_STDERR_BYTES);
  assert.ok(large.endsWith(tail), 'should preserve the trailing marker');
  assert.ok(!large.includes('HEAD_MARKER_'), 'should drop the oldest bytes beyond 8 KB');

  // Multi-byte UTF-8 characters should not be split and byte length must stay <= maxBytes
  const emojiChunk = '🔥'.repeat(3000); // 12,000 bytes
  const cappedUtf8 = appendStderrRingBuffer('', emojiChunk);
  assert.ok(Buffer.byteLength(cappedUtf8, 'utf8') <= MAX_STDERR_BYTES);
  assert.ok(!cappedUtf8.includes('\uFFFD'), 'should not produce invalid UTF-8 replacement chars');
  assert.ok(cappedUtf8.endsWith('🔥'));
});

test('launchFlowProcessBridge captures stderr tail on unexpected exit and enforces toolCallTimeoutMs', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-bridge-supervision-'));
  try {
    // 1. Unexpected exit with stderr content
    const crashingWorkerPath = path.join(tmpDir, 'crashing-worker.js');
    await fs.writeFile(
      crashingWorkerPath,
      [
        'process.stderr.write("fatal crash diagnostic: out of memory\\n");',
        'setTimeout(() => process.exit(42), 30);',
      ].join('\n'),
      'utf-8'
    );

    const events: UiEvent[] = [];
    const abort1 = new AbortController();
    const handle1 = launchFlowProcessBridge({
      flowId: 'system-design',
      userRequest: 'test crash',
      workspaceRoot: tmpDir,
      abortSignal: abort1.signal,
      emitEvent: (ev) => events.push(ev),
      completionDriver: async () => 'unused',
      workerEntryPath: crashingWorkerPath,
    });

    await assert.rejects(
      () => handle1.done,
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Flow worker exited unexpectedly with code 42/);
        assert.match(err.message, /fatal crash diagnostic: out of memory/);
        return true;
      }
    );
    assert.ok(
      events.some(
        (ev) => ev.type === 'status' && ev.message.includes('fatal crash diagnostic: out of memory')
      ),
      'should emit a status warning/log event when stderr has content'
    );

    // 2. Per-tool-call timeout
    const hangingToolWorkerPath = path.join(tmpDir, 'hanging-tool-worker.js');
    await fs.writeFile(
      hangingToolWorkerPath,
      [
        'const readline = require("node:readline");',
        'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
        'rl.on("line", (line) => {',
        '  const msg = JSON.parse(line);',
        '  if (msg.type === "start") {',
        '    process.stdout.write(JSON.stringify({',
        '      type: "llm_request",',
        '      requestId: "llm-1",',
        '      messages: [{ role: "user", content: "hi" }],',
        '      tools: [{ name: "slow_tool", description: "hangs", inputSchema: { type: "object" } }],',
        '      tier: "fast",',
        '    }) + "\\n");',
        '  } else if (msg.type === "llm_response") {',
        '    process.stdout.write(JSON.stringify({ type: "flow_finished", success: true }) + "\\n");',
        '    rl.close();',
        '    process.exit(0);',
        '  }',
        '});',
      ].join('\n'),
      'utf-8'
    );

    const abort2 = new AbortController();
    let observedTimeoutErr: Error | undefined;
    const handle2 = launchFlowProcessBridge({
      flowId: 'system-design',
      userRequest: 'test timeout',
      workspaceRoot: tmpDir,
      abortSignal: abort2.signal,
      emitEvent: () => {},
      workerEntryPath: hangingToolWorkerPath,
      toolCallTimeoutMs: 120,
      completionDriver: async (_messages, tools) => {
        const slowTool = tools.find((t) => t.name === 'slow_tool');
        assert.ok(slowTool, 'slow_tool should be proxied');
        try {
          await slowTool.execute({});
        } catch (err) {
          observedTimeoutErr = err instanceof Error ? err : new Error(String(err));
        }
        return 'handled timeout';
      },
    });

    await handle2.done;
    assert.ok(observedTimeoutErr, 'slow_tool should reject after toolCallTimeoutMs');
    assert.match(observedTimeoutErr.message, /timed out after 120ms/i);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  }
});

test('FactoryProcessController.ping() returns true on a live worker and false when stopped', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-ping-test-'));
  const controller = new FactoryProcessController({
    workspaceRoot: tmpDir,
    concurrency: 1,
    pollIntervalMs: 500,
  });

  try {
    // Before start -> false
    assert.equal(await controller.ping(500), false);

    controller.start();
    const alive = await controller.ping(4000);
    assert.equal(alive, true, 'live factory worker should reply to ping with pong');

    await controller.stop();
    assert.equal(await controller.ping(500), false, 'stopped factory worker should return false');
  } finally {
    controller.forceKill();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  }
});

test('FactoryProcessController bounded autoRestart restarts after unexpected exit and stops at maxRestartsInWindow', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-autorestart-test-'));
  const logs: string[] = [];
  const controller = new FactoryProcessController({
    workspaceRoot: tmpDir,
    concurrency: 1,
    pollIntervalMs: 500,
    autoRestart: true,
    maxRestartsInWindow: 2,
    restartWindowMs: 60_000,
    restartBaseDelayMs: 100,
    onLog: (msg) => logs.push(msg),
  });

  try {
    controller.start();
    const pid1 = controller.getStatus().pid;
    assert.equal(typeof pid1, 'number');
    assert.equal(await controller.ping(4000), true, 'initial worker should be alive');

    // Crash #1: kill child externally (not via stop/forceKill)
    process.kill(pid1!, 'SIGKILL');
    const restarted1 = await waitFor(() => {
      const st = controller.getStatus();
      return st.running && typeof st.pid === 'number' && st.pid !== pid1;
    });
    assert.equal(restarted1, true, 'controller should auto-restart after 1st unexpected exit');
    const pid2 = controller.getStatus().pid!;
    assert.equal(await controller.ping(4000), true, 'restarted worker #1 should respond to ping');

    // Crash #2: kill child externally again
    process.kill(pid2, 'SIGKILL');
    const restarted2 = await waitFor(() => {
      const st = controller.getStatus();
      return st.running && typeof st.pid === 'number' && st.pid !== pid2;
    });
    assert.equal(restarted2, true, 'controller should auto-restart after 2nd unexpected exit');
    const pid3 = controller.getStatus().pid!;
    assert.equal(await controller.ping(4000), true, 'restarted worker #2 should respond to ping');

    // Crash #3: exceeds maxRestartsInWindow (2) -> should NOT restart
    process.kill(pid3, 'SIGKILL');
    const limitLogged = await waitFor(() =>
      logs.some((l) => l.includes('Auto-restart limit (2 within 60000ms) reached'))
    );
    assert.equal(limitLogged, true, 'should log when auto-restart limit is reached');

    // Give it a brief window beyond backoff to confirm it stays stopped
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(controller.getStatus().running, false, 'worker should remain stopped after reaching max restarts');
  } finally {
    controller.forceKill();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  }
});
