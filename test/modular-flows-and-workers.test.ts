import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {
  FlowRegistry,
  defaultFlowRegistry,
  factorySddFlow,
  registerBuiltinFlows,
  sddFlow,
} from '../src/core/flows';
import { resolveFactorySddConfig } from '../src/core/flows/factorySddFlow';
import { HarnessConfig } from '../src/config/schemas/qualityConfig';
import { FactoryProcessController } from '../src/workers/factoryProcessController';
import { launchFlowProcessBridge, resolveFlowWorkerEntry } from '../src/workers/flowProcessBridge';
import type { UiEvent } from '../src/adapters/ui/uiEvents';

test('FlowRegistry isolates custom flows without modifying built-in flows', () => {
  const registry = new FlowRegistry();
  registerBuiltinFlows(registry);

  assert.equal(registry.has('sdd'), true);
  assert.equal(registry.has('factory-sdd'), true);
  assert.equal(registry.has('system-design'), true);
  assert.equal(registry.has('build-on-the-go'), true);

  const visible = registry.list();
  assert.equal(visible.some((m) => m.id === 'factory-sdd'), false);
  assert.equal(visible.some((m) => m.id === 'sdd'), true);

  const all = registry.list({ includeHidden: true });
  assert.equal(all.some((m) => m.id === 'factory-sdd'), true);

  let customRan = false;
  registry.register({
    metadata: {
      id: 'custom-audit',
      name: 'Custom Audit',
      description: 'Custom read-only audit flow',
      kind: 'interactive',
    },
    run: async () => {
      customRan = true;
    },
  });

  assert.equal(registry.has('custom-audit'), true);
  assert.notEqual(registry.get('sdd'), registry.get('custom-audit'));
  assert.equal(customRan, false);
});

test('factorySddFlow resolves factory overrides without mutating base sdd config', () => {
  registerBuiltinFlows(defaultFlowRegistry);
  assert.equal(sddFlow.resolveConfig, undefined);
  assert.ok(factorySddFlow.resolveConfig);

  const baseConfig = {
    provider: 'openai',
    budgets: { maxCreditsPerRun: 100, maxTokensPerRun: 50000, maxToolCallsPerAgent: 20, maxParallelToolCalls: 4, maxAgentTurns: 15 },
    retries: { devTestCycles: 2, reviewRounds: 1, reviewRepairCycles: 1 },
    autonomy: { mode: 'interactive', autoCreatePr: false, skipDeployGate: false, maxDevRetries: 3, defaultBaseBranch: 'main', onFailure: 'stop' },
    factory: { maxCreditsPerRun: 999, devTestCycles: 5, maxRunCostUsd: 12 },
    reviewer: { qualityTools: [] },
  } as unknown as HarnessConfig;

  const factoryConfig = resolveFactorySddConfig(baseConfig, { autoApproveSpec: true });

  assert.equal(factoryConfig.budgets.maxCreditsPerRun, 999);
  assert.equal(factoryConfig.retries.devTestCycles, 5);
  assert.equal(factoryConfig.autonomy.mode, 'spec-to-pr');
  assert.equal(factoryConfig.autonomy.autoCreatePr, true);
  assert.equal(factoryConfig.autonomy.skipDeployGate, true);
  assert.equal(factoryConfig.autonomy.autoApproveSpec, true);
  assert.equal(factoryConfig.autonomy.maxRunCostUsd, 12);

  // Base config remains untouched
  assert.equal(baseConfig.budgets.maxCreditsPerRun, 100);
  assert.equal(baseConfig.autonomy.mode, 'interactive');
});

test('FactoryProcessController runs FactoryWorkerPool in a separate child process', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-proc-test-'));
  try {
    const statuses: boolean[] = [];
    const controller = new FactoryProcessController({
      workspaceRoot: tmpDir,
      concurrency: 1,
      pollIntervalMs: 250,
      once: true,
      onStatusUpdated: (st) => {
        statuses.push(st.running);
      },
    });

    controller.start();
    assert.equal(controller.getStatus().running, true);

    // Wait for --once worker process to finish polling empty queue and exit
    const deadline = Date.now() + 8000;
    while (controller.getStatus().running && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.equal(controller.getStatus().running, false);
    assert.ok(statuses.length >= 1);
    await controller.stop();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('FlowProcessBridge executes flow in an isolated child process and handles abort', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-proc-test-'));
  try {
    const entry = resolveFlowWorkerEntry(process.cwd());
    assert.ok(entry, 'dist/flow-worker.js should be built');

    const abortController = new AbortController();
    const events: UiEvent[] = [];

    const handle = launchFlowProcessBridge({
      flowId: 'system-design',
      userRequest: 'Design a simple Account trigger',
      workspaceRoot: tmpDir,
      abortSignal: abortController.signal,
      emitEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'gate_request') {
          handle.resolveGate(ev.gateId, { action: 'cancel' });
        }
      },
      completionDriver: async () => '# Account Trigger Design\n\nSimple design.',
      workerEntryPath: entry,
    });

    await handle.done;
    assert.ok(events.some((e) => e.type === 'markdown'));
    assert.ok(events.some((e) => e.type === 'gate_request'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('FlowProcessBridge proxies real tool execution and streaming deltas from isolated worker', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-tool-proxy-test-'));
  try {
    await fs.writeFile(path.join(tmpDir, 'SampleClass.cls'), 'public class SampleClass {}', 'utf-8');
    const entry = resolveFlowWorkerEntry(process.cwd());
    assert.ok(entry, 'dist/flow-worker.js should be built');

    const abortController = new AbortController();
    const events: UiEvent[] = [];
    let observedToolOutput = '';

    const handle = launchFlowProcessBridge({
      flowId: 'system-design',
      userRequest: 'Inspect workspace files',
      workspaceRoot: tmpDir,
      abortSignal: abortController.signal,
      emitEvent: (ev) => {
        events.push(ev);
        if (ev.type === 'gate_request') {
          handle.resolveGate(ev.gateId, { action: 'cancel' });
        }
      },
      completionDriver: async (_messages, tools, _tier, meta) => {
        const listTool = tools.find((t) => t.name === 'list_project_files');
        assert.ok(listTool, 'list_project_files tool should be proxied');
        observedToolOutput = await listTool.execute({});
        meta?.onTextDelta?.('Streamed design chunk');
        return 'Streamed design chunk';
      },
      workerEntryPath: entry,
    });

    await handle.done;
    assert.ok(observedToolOutput.includes('SampleClass.cls'));
    assert.ok(
      events.some((e) => e.type === 'markdown' && e.chunk.includes('Streamed design chunk'))
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});
