import test from 'node:test';
import assert from 'node:assert/strict';
import { BudgetsConfigSchema, DEFAULT_BUDGETS } from '../src/config/schemas/qualityConfig';
import { ToolDefinition } from '../src/core/hostAdapter';
import { buildSdkTools } from '../src/providers/copilotCliProvider';
import { executeToolBatch } from '../src/providers/llmDecorators';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('executeToolBatch caps concurrent executions at maxParallelToolCalls and preserves order', async () => {
  let active = 0;
  let peak = 0;
  let batchSummary: { batchSize: number; durationMs: number } | undefined;

  const items = [
    { name: 'read_project_file', delayMs: 25, value: 'first' },
    { name: 'read_project_file', delayMs: 5, value: 'second' },
    { name: 'search_project_files', delayMs: 15, value: 'third' },
    { name: 'read_project_file', delayMs: 10, value: 'fourth' },
    { name: 'read_project_file', delayMs: 20, value: 'fifth' },
  ];

  const results = await executeToolBatch(items, {
    getToolName: (item) => item.name,
    maxParallelToolCalls: 2,
    onBatchComplete: (info) => {
      batchSummary = info;
    },
    worker: async (item) => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(item.delayMs);
      active -= 1;
      return item.value;
    },
  });

  assert.equal(peak, 2, 'Peak concurrency must be capped at 2');
  assert.deepEqual(results, ['first', 'second', 'third', 'fourth', 'fifth']);
  assert.equal(batchSummary?.batchSize, 5);
});

test('executeToolBatch serializes heavy CLI tools while running light tools in parallel', async () => {
  let activeCli = 0;
  let peakCli = 0;
  let activeLight = 0;
  let peakLight = 0;

  const items = [
    { name: 'sf_cli', id: 'cli-1' },
    { name: 'sf_deploy', id: 'cli-2' },
    { name: 'lwc_jest', id: 'cli-3' },
    { name: 'read_project_file', id: 'read-1' },
    { name: 'read_project_file', id: 'read-2' },
    { name: 'search_project_files', id: 'search-1' },
  ];

  const results = await executeToolBatch(items, {
    getToolName: (item) => item.name,
    maxParallelToolCalls: 4,
    worker: async (item) => {
      if (item.name === 'sf_cli' || item.name === 'sf_deploy' || item.name === 'lwc_jest') {
        activeCli += 1;
        peakCli = Math.max(peakCli, activeCli);
        await sleep(15);
        activeCli -= 1;
      } else {
        activeLight += 1;
        peakLight = Math.max(peakLight, activeLight);
        await sleep(15);
        activeLight -= 1;
      }
      return item.id;
    },
  });

  assert.equal(peakCli, 1, 'Heavy CLI tools must be serialized (max 1 concurrent)');
  assert.ok(peakLight >= 2, 'Lightweight read/search tools must still run in parallel');
  assert.deepEqual(results, ['cli-1', 'cli-2', 'cli-3', 'read-1', 'read-2', 'search-1']);
});

test('copilotCliProvider buildSdkTools enforces maxParallelToolCalls and serializes sf_cli', async () => {
  let activeReads = 0;
  let peakReads = 0;
  let activeSf = 0;
  let peakSf = 0;

  const tools: ToolDefinition[] = [
    {
      name: 'read_project_file',
      description: 'Read file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      execute: async (args) => {
        activeReads += 1;
        peakReads = Math.max(peakReads, activeReads);
        await sleep(15);
        activeReads -= 1;
        return `read:${(args as { path?: string }).path ?? ''}`;
      },
    },
    {
      name: 'sf_cli',
      description: 'Run sf',
      inputSchema: { type: 'object', properties: { op: { type: 'string' } } },
      execute: async (args) => {
        activeSf += 1;
        peakSf = Math.max(peakSf, activeSf);
        await sleep(15);
        activeSf -= 1;
        return `sf:${(args as { op?: string }).op ?? ''}`;
      },
    },
  ];

  const sdkTools = buildSdkTools(tools, () => {}, { maxParallelToolCalls: 2 });
  const readTool = sdkTools.find((t) => t.name === 'read_project_file')!;
  const sfTool = sdkTools.find((t) => t.name === 'sf_cli')!;

  const invoke = async (tool: typeof readTool, args: unknown) =>
    tool.handler(args, {
      sessionId: 's1',
      toolCallId: 'tc1',
      toolName: tool.name,
      arguments: args,
    });

  const [r1, r2, r3, s1, s2] = await Promise.all([
    invoke(readTool, { path: 'a.cls' }),
    invoke(readTool, { path: 'b.cls' }),
    invoke(readTool, { path: 'c.cls' }),
    invoke(sfTool, { op: 'validate' }),
    invoke(sfTool, { op: 'retrieve' }),
  ]);

  assert.equal(peakReads <= 2, true, 'Copilot SDK reads must respect maxParallelToolCalls=2');
  assert.equal(peakSf, 1, 'Copilot SDK sf_cli calls must be serialized');
  assert.equal(r1, 'read:a.cls');
  assert.equal(r2, 'read:b.cls');
  assert.equal(r3, 'read:c.cls');
  assert.equal(s1, 'sf:validate');
  assert.equal(s2, 'sf:retrieve');
});

test('BudgetsConfigSchema defaults maxParallelToolCalls to 8', () => {
  const parsed = BudgetsConfigSchema.parse({});
  assert.equal(parsed.maxParallelToolCalls, 8);
  assert.equal(DEFAULT_BUDGETS.maxParallelToolCalls, 8);
});
