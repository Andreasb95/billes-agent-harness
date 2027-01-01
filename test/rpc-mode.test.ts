import * as assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { RpcGateManager } from '../src/adapters/rpc/rpcGateManager';
import { HarnessEvent, HarnessEventSchema, parseHarnessCommand } from '../src/adapters/rpc/rpcProtocol';
import { RpcRunController } from '../src/adapters/rpc/rpcRunController';
import { applyRuleProposal } from '../src/adapters/rpc/rpcSelfHealing';
import { startRpcServer } from '../src/adapters/rpc/rpcServer';
import { RpcTransport } from '../src/adapters/rpc/rpcTransport';
import { getProjectDataDir } from '../src/core/harnessPaths';
import { HarnessLifecycleEmitter } from '../src/core/lifecycleEvents';
import { QuarantineStore } from '../src/core/quarantineStore';
import { createScopedTools } from '../src/tools/scopedFileTools';

async function makeTempWorkspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'billes-rpc-test-'));
}

function collectNdjsonEvents(stream: PassThrough): HarnessEvent[] {
  const events: HarnessEvent[] = [];
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString('utf-8');
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) {
        events.push(HarnessEventSchema.parse(JSON.parse(line)));
      }
      idx = buffer.indexOf('\n');
    }
  });
  return events;
}

test('RpcTransport validates commands, emits error log on invalid JSON/schema, and handles EOF shutdown', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const events = collectNdjsonEvents(output);

  let shutdownReason: string | undefined;
  const transport = new RpcTransport({
    input,
    output,
    redirectConsole: false,
    installSignalHandlers: false,
    onShutdown: (reason) => {
      shutdownReason = reason;
    },
  });

  const received: string[] = [];
  const listenDone = transport.listen((cmd) => {
    received.push(cmd.type);
  });

  input.write('{bad json\n');
  input.write(JSON.stringify({ type: 'unknown_cmd' }) + '\n');
  input.write(JSON.stringify({ type: 'ping', request_id: 'r1' }) + '\n');
  input.end();

  await listenDone;

  assert.equal(shutdownReason, 'eof');
  assert.deepEqual(received, ['ping']);
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'log');
  if (events[0].type === 'log') {
    assert.equal(events[0].level, 'error');
    assert.match(events[0].message, /Invalid JSON/i);
  }
  assert.equal(events[1].type, 'log');
  if (events[1].type === 'log') {
    assert.equal(events[1].level, 'error');
    assert.match(events[1].message, /Invalid HarnessCommand/i);
  }
});

test('HarnessLifecycleEmitter forwards pipeline_phase and agent_update over RpcTransport', () => {
  const output = new PassThrough();
  const events = collectNdjsonEvents(output);
  const transport = new RpcTransport({ output, redirectConsole: false, installSignalHandlers: false });
  const lifecycle = new HarnessLifecycleEmitter();
  const detach = transport.attachLifecycle(lifecycle);

  lifecycle.emitPipelinePhase({ run_id: 'run-1', phase: 'architect', detail: 'Planning' });
  lifecycle.emitPipelinePhase({ run_id: 'run-1', phase: 'swarm', detail: 'Coding' });
  lifecycle.emitAgentUpdate({
    run_id: 'run-1',
    agent_id: 'dev-1',
    role: 'developer',
    status: 'running',
    model: 'claude-sonnet-4',
    tier: 'standard',
    tokens: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
  });

  detach();
  transport.close();

  assert.equal(events.length, 3);
  assert.equal(events[0].type, 'pipeline_phase');
  assert.equal(events[1].type, 'pipeline_phase');
  if (events[1].type === 'pipeline_phase') {
    assert.equal(events[1].phase, 'swarm');
    assert.equal(events[1].previous_phase, 'architect');
  }
  assert.equal(events[2].type, 'agent_update');
  if (events[2].type === 'agent_update') {
    assert.equal(events[2].agent_id, 'dev-1');
    assert.equal(events[2].tokens?.total_tokens, 150);
  }
});

test('RpcGateManager handles async approve_gate (with edited_spec) and reject_gate', async () => {
  const tmpDir = await makeTempWorkspace();
  try {
    const lifecycle = new HarnessLifecycleEmitter();
    const emitted: HarnessEvent[] = [];
    const output = new PassThrough();
    const transport = new RpcTransport({ output, redirectConsole: false, installSignalHandlers: false });
    transport.attachLifecycle(lifecycle);
    output.on('data', (chunk) => {
      for (const line of chunk.toString('utf-8').split('\n')) {
        if (line.trim()) emitted.push(HarnessEventSchema.parse(JSON.parse(line)));
      }
    });

    const gateManager = new RpcGateManager(tmpDir, lifecycle);
    const specRel = '.harness/specs/spec-1.json';

    // Approve with edited_spec
    const gatePromise1 = gateManager.requestGate({
      runId: 'run-1',
      specPath: specRel,
      summary: 'Architect summary',
      plannedFiles: ['force-app/main/default/classes/AccountService.cls'],
    });
    const gateId1 = gateManager.getPendingGateIds()[0];
    assert.ok(gateId1);
    assert.equal(lifecycle.getCurrentPhase(), 'blocked');

    const editedContent = JSON.stringify({ id: 'spec-1', edited: true });
    const approved = await gateManager.approveGate(gateId1, editedContent);
    assert.equal(approved, true);
    const res1 = await gatePromise1;
    assert.deepEqual(res1, { approved: true, editedSpec: editedContent });
    const writtenSpec = await fs.readFile(path.join(tmpDir, specRel), 'utf-8');
    assert.equal(writtenSpec, editedContent);

    // Reject with feedback
    const gatePromise2 = gateManager.requestGate({
      runId: 'run-1',
      specPath: specRel,
      summary: 'Architect summary',
      plannedFiles: [],
    });
    const gateId2 = gateManager.getPendingGateIds()[0];
    assert.equal(gateManager.rejectGate(gateId2, 'Split into two packages'), true);
    const res2 = await gatePromise2;
    assert.deepEqual(res2, { approved: false, feedback: 'Split into two packages' });

    const gateReqEvents = emitted.filter((e) => e.type === 'human_gate_required');
    assert.equal(gateReqEvents.length, 2);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('QuarantineStore captures blocked file-write guards and supports discard, patch, and force', async () => {
  const tmpDir = await makeTempWorkspace();
  try {
    const lifecycle = new HarnessLifecycleEmitter();
    const store = new QuarantineStore();
    const triggered: Array<{ quarantine_id: string; guard_rule: string; unified_diff: string }> = [];
    lifecycle.on('quarantine_triggered', (ev) => triggered.push(ev));

    const tools = createScopedTools(tmpDir, ['force-app/main/default/classes/DemoService.cls'], undefined, {
      forbidTestClasses: true,
      quarantine: { store, runId: 'run-q', lifecycle },
    });
    const writeTool = tools.find((t) => t.name === 'write_project_file')!;

    // Trigger TEST OWNERSHIP GUARD
    await assert.rejects(
      () =>
        writeTool.execute({
          filePath: 'force-app/main/default/classes/DemoService.cls',
          content: '@IsTest\npublic class DemoService {\n}',
        }),
      /TEST OWNERSHIP GUARD/
    );

    assert.equal(triggered.length, 1);
    const q1 = triggered[0].quarantine_id;
    assert.equal(triggered[0].guard_rule, 'TEST OWNERSHIP GUARD');
    assert.match(triggered[0].unified_diff, /\+@IsTest/);

    // 1. Force write + verify override log
    const forceRes = await store.releaseQuarantine({
      workspaceRoot: tmpDir,
      quarantineId: q1,
      action: 'force',
      lifecycle,
    });
    assert.equal(forceRes.status, 'forced');
    const forcedDisk = await fs.readFile(
      path.join(tmpDir, 'force-app/main/default/classes/DemoService.cls'),
      'utf-8'
    );
    assert.match(forcedDisk, /@IsTest/);
    const overridesLog = await fs.readFile(
      getProjectDataDir(tmpDir, 'quarantine', 'overrides.jsonl'),
      'utf-8'
    );
    assert.match(overridesLog, new RegExp(q1));

    // 2. Patch action
    const rec2 = await store.quarantineWrite({
      workspaceRoot: tmpDir,
      filePath: 'force-app/main/default/classes/Patched.cls',
      proposedContent: 'bad content',
      guardRule: 'TEST_RULE',
      reason: 'Blocked',
      lifecycle,
    });
    const patchRes = await store.releaseQuarantine({
      workspaceRoot: tmpDir,
      quarantineId: rec2.quarantine_id,
      action: 'patch',
      patchedContent: 'public with sharing class Patched {}',
      lifecycle,
    });
    assert.equal(patchRes.status, 'patched');
    const patchedDisk = await fs.readFile(
      path.join(tmpDir, 'force-app/main/default/classes/Patched.cls'),
      'utf-8'
    );
    assert.equal(patchedDisk, 'public with sharing class Patched {}');

    // 3. Discard action
    const rec3 = await store.quarantineWrite({
      workspaceRoot: tmpDir,
      filePath: 'force-app/main/default/classes/Discarded.cls',
      proposedContent: 'discard me',
      guardRule: 'TEST_RULE',
      reason: 'Blocked',
      lifecycle,
    });
    const discardRes = await store.releaseQuarantine({
      workspaceRoot: tmpDir,
      quarantineId: rec3.quarantine_id,
      action: 'discard',
      lifecycle,
    });
    assert.equal(discardRes.status, 'discarded');
    assert.equal(await store.getRecord(tmpDir, rec3.quarantine_id), undefined);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
    await fs.rm(getProjectDataDir(tmpDir), { recursive: true, force: true }).catch(() => {});
  }
});

test('applyRuleProposal deterministically applies staged self-healing unified diff', async () => {
  const tmpDir = await makeTempWorkspace();
  try {
    const targetRel = '.harness/rules/apex.md';
    const targetAbs = path.join(tmpDir, targetRel);
    await fs.mkdir(path.dirname(targetAbs), { recursive: true });
    await fs.writeFile(targetAbs, 'line 1\nline 2\n', 'utf-8');

    const proposalId = 'prop-123';
    const proposalsDir = path.join(tmpDir, '.harness', 'proposals');
    await fs.mkdir(proposalsDir, { recursive: true });
    await fs.writeFile(
      path.join(proposalsDir, `${proposalId}.json`),
      JSON.stringify(
        {
          proposal: {
            proposalId,
            signatureKey: 'sig-1',
            targetFile: targetRel,
            rationale: 'Add bulkification rule',
            unifiedDiff: [
              `--- a/${targetRel}`,
              `+++ b/${targetRel}`,
              '@@ -1,2 +1,3 @@',
              ' line 1',
              ' line 2',
              '+line 3: Always bulkify SOQL',
            ].join('\n'),
          },
          verdict: { approved: true },
          status: 'pending_review',
          stagedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf-8'
    );

    const lifecycle = new HarnessLifecycleEmitter();
    const logs: string[] = [];
    lifecycle.on('log', (l) => logs.push(l.message));

    const res = await applyRuleProposal(tmpDir, proposalId, lifecycle);
    assert.equal(res.applied, true);
    const updated = await fs.readFile(targetAbs, 'utf-8');
    assert.match(updated, /line 3: Always bulkify SOQL/);
    assert.ok(logs.some((m) => m.includes(proposalId)));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('RpcRunController aborts individual agents and global run independently', () => {
  const lifecycle = new HarnessLifecycleEmitter();
  const agentEvents: Array<{ agent_id: string; status: string }> = [];
  lifecycle.on('agent_update', (e) => agentEvents.push({ agent_id: e.agent_id, status: e.status }));

  const controller = new RpcRunController('run-abort', lifecycle);
  const sigA = controller.registerAgent('dev-1', 'developer');
  const sigB = controller.registerAgent('dev-2', 'developer');

  assert.equal(controller.abortAgent('dev-1', 'Stop dev-1'), true);
  assert.equal(sigA.aborted, true);
  assert.equal(sigB.aborted, false);
  assert.equal(controller.signal.aborted, false);

  controller.abortRun('Global abort');
  assert.equal(controller.signal.aborted, true);
  assert.equal(sigB.aborted, true);
  assert.equal(agentEvents.filter((e) => e.status === 'aborted').length, 2);
});

test('CLI --mode=rpc emits ready NDJSON on stdout, isolates console.log, and exits cleanly on shutdown', async () => {
  const tmpDir = await makeTempWorkspace();
  try {
    const cliPath = path.resolve(process.cwd(), 'dist', 'cli.js');
    const child = spawn(process.execPath, [cliPath, '--mode=rpc', '--project', tmpDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutLines: string[] = [];
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) stdoutLines.push(line);
        idx = buffer.indexOf('\n');
      }
    });

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for ready event')), 5000);
      const check = setInterval(() => {
        if (stdoutLines.length >= 1) {
          clearInterval(check);
          clearTimeout(timeout);
          resolve();
        }
      }, 25);
    });

    const readyEv = HarnessEventSchema.parse(JSON.parse(stdoutLines[0]));
    assert.equal(readyEv.type, 'ready');

    child.stdin.write(JSON.stringify({ type: 'ping' }) + '\n');
    child.stdin.write(JSON.stringify({ type: 'shutdown' }) + '\n');
    child.stdin.end();

    const exitCode = await new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
    });
    assert.equal(exitCode, 0);

    // Every stdout line must be valid HarnessEvent NDJSON
    for (const line of stdoutLines) {
      HarnessEventSchema.parse(JSON.parse(line));
    }
    assert.ok(parseHarnessCommand(JSON.stringify({ type: 'ping' })).ok);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('startRpcServer handles in-memory stream lifecycle cleanly', async () => {
  const tmpDir = await makeTempWorkspace();
  try {
    const input = new PassThrough();
    const output = new PassThrough();
    const events = collectNdjsonEvents(output);

    const server = startRpcServer({
      workspaceRoot: tmpDir,
      input,
      output,
      redirectConsole: false,
      installSignalHandlers: false,
    });

    input.write(JSON.stringify({ type: 'ping' }) + '\n');
    input.write(JSON.stringify({ type: 'shutdown' }) + '\n');
    await server.done;

    assert.equal(events[0].type, 'ready');
    assert.equal(events[1].type, 'log');
    if (events[1].type === 'log') {
      assert.equal(events[1].message, 'pong');
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
