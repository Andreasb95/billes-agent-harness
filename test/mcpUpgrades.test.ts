import assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test, { after } from 'node:test';

const TEST_SPECS_ROOT = fsSync.mkdtempSync(path.join(os.tmpdir(), 'billes-mcp-upgrades-specs-'));
const PREV_SPECS_ROOT = process.env.BILLES_SPECS_ROOT;
process.env.BILLES_SPECS_ROOT = TEST_SPECS_ROOT;
after(() => {
  if (PREV_SPECS_ROOT === undefined) delete process.env.BILLES_SPECS_ROOT;
  else process.env.BILLES_SPECS_ROOT = PREV_SPECS_ROOT;
  fsSync.rmSync(TEST_SPECS_ROOT, { recursive: true, force: true });
});

import { McpClientManager, McpToolApprovalRequest } from '../src/adapters/mcp/mcpClient';
import { handleMcpRequest } from '../src/adapters/mcp/mcpServer';
import { saveStepCheckpoint } from '../src/core/checkpointStore';
import { createRollbackSnapshot } from '../src/core/rollbackSnapshot';
import type { SpecSession } from '../src/core/specStore';

function createMockMcpFetch(handlers: {
  toolsByUrl: Record<string, Array<{ name: string; description?: string }>>;
  failUrls?: Record<string, string>;
  delayMsByUrl?: Record<string, number>;
  onToolCall?: (url: string, name: string, args: unknown) => unknown;
}): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const delayMs = handlers.delayMsByUrl?.[url] ?? 0;
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    if (handlers.failUrls?.[url]) {
      return new Response(handlers.failUrls[url], {
        status: 500,
        headers: { 'Content-Type': 'text/plain' },
      });
    }
    if (init?.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    const rpc = JSON.parse(String(init?.body ?? '{}')) as {
      id?: number;
      method?: string;
      params?: { name?: string; arguments?: unknown };
    };
    if (rpc.method === 'notifications/initialized') {
      return new Response(null, { status: 202 });
    }
    if (rpc.method === 'initialize') {
      return new Response(
        JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-06-18' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (rpc.method === 'tools/list') {
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { tools: handlers.toolsByUrl[url] ?? [] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (rpc.method === 'tools/call') {
      const resultVal = handlers.onToolCall
        ? handlers.onToolCall(url, String(rpc.params?.name ?? ''), rpc.params?.arguments)
        : { ok: true };
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: JSON.stringify(resultVal) }] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

test('McpClientManager starts servers in parallel and records connection diagnostics without throwing on failures', async () => {
  const urlA = 'http://127.0.0.1:4101/mcp';
  const urlB = 'http://127.0.0.1:4102/mcp';
  const urlFail = 'http://127.0.0.1:4103/mcp';
  const urlBlocked = 'https://blocked.example.com/mcp';

  const mockFetch = createMockMcpFetch({
    toolsByUrl: {
      [urlA]: [{ name: 'alpha_tool', description: 'Alpha' }],
      [urlB]: [
        { name: 'beta_one', description: 'Beta 1' },
        { name: 'beta_two', description: 'Beta 2' },
      ],
    },
    failUrls: {
      [urlFail]: 'Internal server error',
    },
    delayMsByUrl: {
      [urlA]: 40,
      [urlB]: 40,
    },
  });

  const manager = new McpClientManager(process.cwd(), {
    fetchImpl: mockFetch,
    sandbox: {
      enabled: true,
      sandboxMcpServers: true,
      allowedHosts: ['allowed.example.com'],
      allowLocalhost: true,
      blockShellEscape: true,
    },
    serversOverride: [
      { name: 'srv-a', transport: 'http', url: urlA },
      { name: 'srv-b', transport: 'http', url: urlB },
      { name: 'srv-fail', transport: 'http', url: urlFail },
      { name: 'srv-blocked', transport: 'http', url: urlBlocked },
      { name: 'srv-disabled', transport: 'http', url: 'http://127.0.0.1:4104/mcp', disabled: true },
    ],
  });

  try {
    const tools = await manager.start();
    assert.equal(tools.length, 3);
    assert.deepEqual(
      tools.map((t) => t.name),
      ['mcp_srv-a_alpha_tool', 'mcp_srv-b_beta_one', 'mcp_srv-b_beta_two']
    );

    const diagnostics = manager.getConnectionDiagnostics();
    assert.equal(diagnostics.length, 4);

    const diagA = diagnostics.find((d) => d.name === 'srv-a');
    assert.ok(diagA);
    assert.equal(diagA.connected, true);
    assert.equal(diagA.transport, 'http');
    assert.equal(diagA.toolCount, 1);
    assert.equal(typeof diagA.durationMs, 'number');
    assert.equal(diagA.error, undefined);

    const diagB = diagnostics.find((d) => d.name === 'srv-b');
    assert.ok(diagB);
    assert.equal(diagB.connected, true);
    assert.equal(diagB.toolCount, 2);

    const diagFail = diagnostics.find((d) => d.name === 'srv-fail');
    assert.ok(diagFail);
    assert.equal(diagFail.connected, false);
    assert.equal(diagFail.toolCount, 0);
    assert.match(diagFail.error ?? '', /500/);

    const diagBlocked = diagnostics.find((d) => d.name === 'srv-blocked');
    assert.ok(diagBlocked);
    assert.equal(diagBlocked.connected, false);
    assert.match(diagBlocked.error ?? '', /allowedHosts/i);
  } finally {
    await manager.close();
  }
});

test('McpClientManager enforces toolPermissions: require-approval with approval callback, denial, and headless guard', async () => {
  const url = 'http://127.0.0.1:4110/mcp';
  let remoteCallCount = 0;

  const mockFetch = createMockMcpFetch({
    toolsByUrl: {
      [url]: [{ name: 'deploy_action', description: 'Sensitive action' }],
    },
    onToolCall: (_u, name, args) => {
      remoteCallCount++;
      return { executed: name, args };
    },
  });

  // 1. Denied by callback
  const approvalRequests: McpToolApprovalRequest[] = [];
  const deniedManager = new McpClientManager(process.cwd(), {
    fetchImpl: mockFetch,
    serversOverride: [
      { name: 'sensitive', transport: 'http', url, toolPermissions: 'require-approval' },
    ],
    onRequireApproval: async (info) => {
      approvalRequests.push(info);
      return false;
    },
  });

  try {
    const tools = await deniedManager.start();
    assert.equal(tools.length, 1);
    await assert.rejects(
      () => tools[0].execute({ target: 'dev-sandbox' }),
      /denied by approval policy/i
    );
    assert.equal(remoteCallCount, 0);
    assert.equal(approvalRequests.length, 1);
    assert.deepEqual(approvalRequests[0], {
      serverName: 'sensitive',
      toolName: 'deploy_action',
      args: { target: 'dev-sandbox' },
    });

    // 2. Approved via getToolsForRole override
    const approvedTools = deniedManager.getToolsForRole('developer', {
      onRequireApproval: async () => true,
    });
    assert.equal(approvedTools.length, 1);
    const res = await approvedTools[0].execute({ target: 'dev-sandbox' });
    assert.equal(remoteCallCount, 1);
    assert.deepEqual(res, { executed: 'deploy_action', args: { target: 'dev-sandbox' } });
  } finally {
    await deniedManager.close();
  }

  // 3. No callback in headless mode -> blocked by default
  const headlessManager = new McpClientManager(process.cwd(), {
    fetchImpl: mockFetch,
    serversOverride: [
      { name: 'sensitive', transport: 'http', url, toolPermissions: 'require-approval' },
    ],
  });

  try {
    const tools = await headlessManager.start();
    await assert.rejects(
      () => tools[0].execute({ target: 'dev-sandbox' }),
      /requires explicit approval/i
    );
    assert.equal(remoteCallCount, 1);
  } finally {
    await headlessManager.close();
  }

  // 4. Explicit allowUnattendedApproval: true -> permitted
  const unattendedManager = new McpClientManager(process.cwd(), {
    fetchImpl: mockFetch,
    allowUnattendedApproval: true,
    serversOverride: [
      { name: 'sensitive', transport: 'http', url, toolPermissions: 'require-approval' },
    ],
  });

  try {
    const tools = await unattendedManager.start();
    const res = await tools[0].execute({ target: 'dev-sandbox' });
    assert.equal(remoteCallCount, 2);
    assert.deepEqual(res, { executed: 'deploy_action', args: { target: 'dev-sandbox' } });
  } finally {
    await unattendedManager.close();
  }
});

test('handleMcpRequest returns dynamic package.json version and exposes the 4 new read-only enterprise tools', async () => {
  const pkgRaw = await fs.readFile(path.resolve(__dirname, '..', '..', 'package.json'), 'utf-8');
  const pkg = JSON.parse(pkgRaw) as { version: string };

  const initResp = await handleMcpRequest(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    process.cwd()
  );
  assert.ok(initResp);
  const initResult = initResp.result as { serverInfo: { name: string; version: string } };
  assert.equal(initResult.serverInfo.name, 'billes-agent-harness');
  assert.equal(initResult.serverInfo.version, pkg.version);

  const listResp = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, process.cwd());
  assert.ok(listResp);
  const tools = (
    listResp.result as {
      tools: Array<{
        name: string;
        annotations: {
          readOnlyHint: boolean;
          destructiveHint: boolean;
          idempotentHint: boolean;
          openWorldHint: boolean;
        };
      }>;
    }
  ).tools;

  const expectedNewTools = [
    'billes_blast_radius',
    'billes_org_limits',
    'billes_list_checkpoints',
    'billes_list_rollback_snapshots',
  ];

  for (const name of expectedNewTools) {
    const found = tools.find((t) => t.name === name);
    assert.ok(found, `Expected tool "${name}" to be registered in tools/list`);
    assert.equal(found.annotations.readOnlyHint, true);
    assert.equal(found.annotations.destructiveHint, false);
    assert.equal(found.annotations.idempotentHint, true);
    assert.equal(found.annotations.openWorldHint, false);
  }
});

test('billes_validate blocks custom multi-package root directories from sfdx-project.json', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-mcp-multipkg-'));
  try {
    await fs.writeFile(
      path.join(tmpDir, 'sfdx-project.json'),
      JSON.stringify(
        {
          packageDirectories: [
            { path: 'force-app', default: true },
            { path: 'sales-app', default: false },
          ],
          sourceApiVersion: '62.0',
        },
        null,
        2
      ),
      'utf-8'
    );

    const resp = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'billes_validate',
          arguments: {
            targetOrg: 'dev-sandbox',
            sourceDirs: ['sales-app'],
          },
        },
      },
      tmpDir
    );
    assert.ok(resp);
    const result = resp.result as { isError?: boolean; content?: Array<{ text: string }> };
    assert.equal(result.isError, true);
    assert.match(result.content?.[0]?.text ?? '', /VALIDATION BLOCKED/i);
    assert.match(result.content?.[0]?.text ?? '', /sales-app/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('billes_blast_radius, billes_list_checkpoints, and billes_list_rollback_snapshots execute cleanly against a temp workspace', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-mcp-ent-tools-'));
  try {
    const classesDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(classesDir, { recursive: true });
    await fs.writeFile(
      path.join(tmpDir, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(classesDir, 'OrderPricingService.cls'),
      'public with sharing class OrderPricingService { public static Decimal calc() { return 1; } }\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(classesDir, 'OrderPricingServiceTest.cls'),
      '@IsTest private class OrderPricingServiceTest { @IsTest static void testCalc() { OrderPricingService.calc(); } }\n',
      'utf-8'
    );

    // 1. billes_blast_radius
    const blastResp = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 21,
        method: 'tools/call',
        params: {
          name: 'billes_blast_radius',
          arguments: { hints: ['OrderPricingService'] },
        },
      },
      tmpDir
    );
    assert.ok(blastResp);
    const blastRes = blastResp.result as {
      isError?: boolean;
      structuredContent?: {
        seedComponents: string[];
        impactedTestClasses: string[];
        formatted: string;
      };
    };
    assert.notEqual(blastRes.isError, true);
    assert.ok(blastRes.structuredContent?.seedComponents.includes('ApexClass:OrderPricingService'));
    assert.ok(blastRes.structuredContent?.impactedTestClasses.includes('OrderPricingServiceTest'));
    assert.match(blastRes.structuredContent?.formatted ?? '', /OrderPricingServiceTest/);

    // 2. billes_list_checkpoints
    const mockSession: SpecSession = {
      id: 'spec-mcp-test-1',
      featureTitle: 'Order Pricing',
      rawRequest: 'Add pricing service',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      currentStage: 'development-and-test',
      status: 'in-progress',
      briefApproved: true,
      planApproved: true,
      deployApproved: false,
      createdFiles: ['force-app/main/default/classes/OrderPricingService.cls'],
    };
    await saveStepCheckpoint(tmpDir, mockSession, {
      stage: 'development-and-test',
      role: 'developer',
      packageId: 'dev-1',
    });

    const cpResp = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: {
          name: 'billes_list_checkpoints',
          arguments: { specId: 'spec-mcp-test-1' },
        },
      },
      tmpDir
    );
    assert.ok(cpResp);
    const cpRes = cpResp.result as {
      isError?: boolean;
      structuredContent?: { specId: string; count: number; checkpoints: Array<{ checkpointId: string }> };
    };
    assert.notEqual(cpRes.isError, true);
    assert.equal(cpRes.structuredContent?.specId, 'spec-mcp-test-1');
    assert.equal(cpRes.structuredContent?.count, 1);
    assert.equal(cpRes.structuredContent?.checkpoints[0]?.checkpointId, '001-dev-1');

    // 3. billes_list_rollback_snapshots
    await createRollbackSnapshot(tmpDir, 'run-mcp-snap-1', 'dev-sandbox', [
      'force-app/main/default/classes/OrderPricingService.cls',
    ]);

    const snapResp = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 23,
        method: 'tools/call',
        params: {
          name: 'billes_list_rollback_snapshots',
          arguments: {},
        },
      },
      tmpDir
    );
    assert.ok(snapResp);
    const snapRes = snapResp.result as {
      isError?: boolean;
      structuredContent?: { count: number; snapshots: Array<{ runId: string; targetOrg: string }> };
    };
    assert.notEqual(snapRes.isError, true);
    assert.equal(snapRes.structuredContent?.count, 1);
    assert.equal(snapRes.structuredContent?.snapshots[0]?.runId, 'run-mcp-snap-1');
    assert.equal(snapRes.structuredContent?.snapshots[0]?.targetOrg, 'dev-sandbox');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
