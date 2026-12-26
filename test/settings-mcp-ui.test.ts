import assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import test, { after } from 'node:test';

const TEST_SPECS_ROOT = fsSync.mkdtempSync(path.join(os.tmpdir(), 'billes-settings-mcp-specs-'));
const PREV_SPECS_ROOT = process.env.BILLES_SPECS_ROOT;
process.env.BILLES_SPECS_ROOT = TEST_SPECS_ROOT;
after(() => {
  if (PREV_SPECS_ROOT === undefined) delete process.env.BILLES_SPECS_ROOT;
  else process.env.BILLES_SPECS_ROOT = PREV_SPECS_ROOT;
  fsSync.rmSync(TEST_SPECS_ROOT, { recursive: true, force: true });
});
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  deleteMcpServerConfig,
  isMcpToolAllowedForRole,
  loadAllMcpServerConfigs,
  loadMcpServerConfigs,
  testMcpServerConnection,
  upsertMcpServerConfig,
} from '../src/adapters/mcp/mcpClient';
import { formatColoredDiff, resolveTerminalChatContextBlocks } from '../src/adapters/cli/terminalChat';
import { applySuggestionToBuffer } from '../src/adapters/cli/terminalPrompt';
import { createCopilotCliProvider } from '../src/providers/copilotCliProvider';
import { FloatingAiChat } from '../src/adapters/ui/react/components/FloatingAiChat';
import { LauncherView } from '../src/adapters/ui/react/components/LauncherView';
import { McpServersView } from '../src/adapters/ui/react/components/McpServersView';
import { RunView } from '../src/adapters/ui/react/components/RunView';
import { Sidebar } from '../src/adapters/ui/react/components/Sidebar';
import { startWebUiServer } from '../src/adapters/ui/webUiServer';
import {
  getDefaultHarnessConfig,
  loadHarnessConfig,
  saveHarnessConfig,
} from '../src/config/schemas/qualityConfig';

test('HarnessConfig features.salesforce and features.agentforce default true and persist when disabled', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-features-cfg-'));
  try {
    const defaults = getDefaultHarnessConfig();
    assert.equal(defaults.features.salesforce, true);
    assert.equal(defaults.features.agentforce, true);
    assert.equal(defaults.swarm.splitSmallPackages, false);

    const loadedDefault = await loadHarnessConfig(tmpDir);
    assert.equal(loadedDefault.features.salesforce, true);
    assert.equal(loadedDefault.features.agentforce, true);
    assert.equal(loadedDefault.swarm.splitSmallPackages, false);

    await saveHarnessConfig(tmpDir, {
      ...loadedDefault,
      features: { salesforce: false, agentforce: false },
      swarm: { ...loadedDefault.swarm, splitSmallPackages: true },
    });

    const reloaded = await loadHarnessConfig(tmpDir);
    assert.equal(reloaded.features.salesforce, false);
    assert.equal(reloaded.features.agentforce, false);
    assert.equal(reloaded.swarm.splitSmallPackages, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('MCP config CRUD and testMcpServerConnection work against .mcp.json and Streamable HTTP', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-mcp-crud-'));
  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const rpc = JSON.parse(body || '{}') as { id?: number; method?: string };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (rpc.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-06-18' } }));
        return;
      }
      if (rpc.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                { name: 'atlas_search', description: 'Search SF docs' },
                { name: 'atlas_describe', description: 'Describe metadata' },
              ],
            },
          })
        );
        return;
      }
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = mockServer.address() as { port: number };
  const mcpUrl = `http://127.0.0.1:${addr.port}/mcp`;

  try {
    const afterAdd = await upsertMcpServerConfig(tmpDir, {
      name: 'salesforce-ai-atlas',
      transport: 'http',
      url: mcpUrl,
      toolPermissions: 'require-approval',
      agentScope: ['architect', 'developer'],
    });
    assert.equal(afterAdd.length, 1);
    assert.equal(afterAdd[0].name, 'salesforce-ai-atlas');
    assert.equal(afterAdd[0].toolPermissions, 'require-approval');
    assert.deepEqual(afterAdd[0].agentScope, ['architect', 'developer']);

    const connTest = await testMcpServerConnection(tmpDir, 'salesforce-ai-atlas');
    assert.equal(connTest.ok, true);
    assert.equal(connTest.toolCount, 2);
    assert.deepEqual(connTest.tools, ['atlas_search', 'atlas_describe']);

    // Disable server: loadAll returns it, loadMcpServerConfigs filters it out
    await upsertMcpServerConfig(tmpDir, {
      name: 'salesforce-ai-atlas',
      transport: 'http',
      url: mcpUrl,
      disabled: true,
    });
    const all = await loadAllMcpServerConfigs(tmpDir);
    const enabledOnly = await loadMcpServerConfigs(tmpDir);
    assert.equal(all.length, 1);
    assert.equal(all[0].disabled, true);
    assert.equal(enabledOnly.length, 0);

    const delRes = await deleteMcpServerConfig(tmpDir, 'salesforce-ai-atlas');
    assert.equal(delRes.deleted, true);
    assert.equal(delRes.servers.length, 0);
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Web UI REST API supports /api/mcp CRUD and /api/config feature toggles', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-webui-mcp-'));
  const server = await startWebUiServer(tmpDir, { port: 0, openBrowser: false, skipOrgLookup: true });
  const authHeaders = { 'X-Billes-Token': server.authToken };

  try {
    const putMcp = await fetch(`${server.url}/api/mcp`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        name: 'local-tools',
        transport: 'stdio',
        command: 'node',
        args: ['server.js'],
        toolPermissions: 'auto-allow',
        agentScope: ['developer'],
      }),
    });
    assert.equal(putMcp.status, 200);
    const putData = (await putMcp.json()) as { servers: Array<{ name: string }> };
    assert.equal(putData.servers.length, 1);
    assert.equal(putData.servers[0].name, 'local-tools');

    const getMcp = await fetch(`${server.url}/api/mcp`, { headers: authHeaders });
    assert.equal(getMcp.status, 200);
    const getData = (await getMcp.json()) as { servers: Array<{ name: string }> };
    assert.equal(getData.servers.length, 1);

    const delMcp = await fetch(`${server.url}/api/mcp?name=local-tools`, { method: 'DELETE', headers: authHeaders });
    assert.equal(delMcp.status, 200);
    const delData = (await delMcp.json()) as { deleted: boolean; servers: unknown[] };
    assert.equal(delData.deleted, true);
    assert.equal(delData.servers.length, 0);

    // Save features via POST /api/config
    const cfg = await loadHarnessConfig(tmpDir);
    const postCfg = await fetch(`${server.url}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        config: {
          ...cfg,
          features: { salesforce: false, agentforce: false },
        },
      }),
    });
    assert.equal(postCfg.status, 200);
    const postCfgData = (await postCfg.json()) as {
      config: { features: { salesforce: boolean; agentforce: boolean } };
    };
    assert.equal(postCfgData.config.features.salesforce, false);
    assert.equal(postCfgData.config.features.agentforce, false);
  } finally {
    await server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('resolveTerminalChatContextBlocks resolves #config, #mcp, /skill:, and #file references', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-term-chat-'));
  await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
  await fs.writeFile(path.join(tmpDir, 'src', 'app.ts'), 'export const app = 42;\n', 'utf-8');
  try {
    const blocks = await resolveTerminalChatContextBlocks(
      tmpDir,
      'Explain #src/app.ts and #mcp and #config',
      [{ name: 'notes.md', content: 'Some notes' }],
      1,
      ['mcp_test_tool']
    );
    assert.ok(blocks.some((b) => b.includes('[Attached File: notes.md]')));
    assert.ok(blocks.some((b) => b.includes('[#src/app.ts]') && b.includes('export const app = 42')));
    assert.ok(blocks.some((b) => b.includes('[#mcp]') && b.includes('mcp_test_tool')));
    assert.ok(blocks.some((b) => b.includes('[#config]')));

    const diffOut = formatColoredDiff('const a = 1;\nconst b = 2;', 'const a = 1;\nconst b = 3;');
    assert.ok(diffOut.includes('- const b = 2;'));
    assert.ok(diffOut.includes('+ const b = 3;'));

    assert.equal(applySuggestionToBuffer('/pl', '/plan '), '/plan ');
    assert.equal(applySuggestionToBuffer('Explain #src/a', '#src/app.ts '), 'Explain #src/app.ts ');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('copilotCliProvider omits reasoningEffort for auto model and retries without it if unsupported', async () => {
  const createConfigs: Array<Record<string, unknown>> = [];
  const handlers: Array<(ev: { type: string; data?: unknown }) => void> = [];
  const provider = createCopilotCliProvider({
    modelOverride: 'auto',
    timeoutMs: 500,
    clientFactory: () => ({
      start: async () => {},
      stop: async () => [],
      forceStop: async () => {},
      listModels: async () => [],
      createSession: async (cfg) => {
        createConfigs.push(cfg as Record<string, unknown>);
        return {
          on: (fn: (ev: { type: string; data?: unknown }) => void) => {
            handlers.push(fn);
            return () => {};
          },
          send: async () => {
            setTimeout(() => {
              for (const h of handlers) {
                h({ type: 'assistant.message', data: { content: 'ok' } });
                h({ type: 'session.idle' });
              }
            }, 5);
            return 'msg-1';
          },
          abort: async () => {},
          destroy: async () => {},
        } as unknown as Awaited<ReturnType<import('@github/copilot-sdk').CopilotClient['createSession']>>;
      },
    }),
  });

  const out = await provider([{ role: 'user', content: 'hi' }], [], 'reasoning', {
    reasoningEffort: 'high',
    sessionKey: 'test-auto',
  });
  assert.equal(out, 'ok');
  assert.equal(createConfigs.length, 1);
  assert.equal('reasoningEffort' in createConfigs[0], false);
  await provider.dispose().catch(() => {});
});

test('isMcpToolAllowedForRole enforces ROLE_POLICIES for built-in servers and respects agentScope for custom MCPs', () => {
  // Built-in salesforce MCP remains strictly limited to architect
  assert.equal(isMcpToolAllowedForRole('mcp_salesforce_query', 'salesforce', 'architect'), true);
  assert.equal(isMcpToolAllowedForRole('mcp_salesforce_query', 'salesforce', 'developer', ['developer']), false);
  assert.equal(isMcpToolAllowedForRole('mcp_salesforce_query', 'salesforce', 'architect', ['developer']), false);

  // Built-in salesforce-ai-atlas respects both ROLE_POLICIES and agentScope
  assert.equal(isMcpToolAllowedForRole('mcp_salesforce-ai-atlas_search', 'salesforce-ai-atlas', 'developer'), true);
  assert.equal(
    isMcpToolAllowedForRole('mcp_salesforce-ai-atlas_search', 'salesforce-ai-atlas', 'developer', ['reviewer']),
    false
  );
  assert.equal(
    isMcpToolAllowedForRole('mcp_salesforce-ai-atlas_search', 'salesforce-ai-atlas', 'deploy-manager'),
    false
  );

  // Custom MCP server (e.g. github) respects agentScope and keeps deploy-manager isolated
  assert.equal(isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'developer'), true);
  assert.equal(isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'deploy-manager'), false);
  assert.equal(
    isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'deploy-manager', ['deploy-manager']),
    false
  );
  assert.equal(
    isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'developer', ['developer', 'reviewer']),
    true
  );
  assert.equal(
    isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'tester', ['developer', 'reviewer']),
    false
  );
});

test('React SSR renders McpServersView and Sidebar MCP navigation entry', () => {
  const mcpHtml = renderToStaticMarkup(
    React.createElement(McpServersView, {
      onNotify: () => {},
    })
  );
  assert.ok(mcpHtml.includes('MCP Servers'));
  assert.ok(mcpHtml.includes('Add Server'));

  const sidebarHtml = renderToStaticMarkup(
    React.createElement(Sidebar, {
      activeNav: 'mcp',
      theme: 'dark',
      sidebarCollapsed: false,
      sandboxMode: 'auto',
      allowedHostsCount: 0,
      writePathsCount: 0,
      mcpCount: 2,
      activeProvider: 'copilot',
      historyCount: 0,
      designHistoryCount: 0,
      prototypeHistoryCount: 0,
      newImprovementsCount: 0,
      isRunning: false,
      liveStatus: 'Idle',
      onNavigate: () => {},
      onNewFlow: () => {},
      onToggleCollapse: () => {},
      onToggleTheme: () => {},
      onOpenSettings: () => {},
    })
  );
  assert.ok(sidebarHtml.includes('MCP Servers'));
  assert.ok(sidebarHtml.includes('navMcpBadge'));
});

test('React SSR hides Development Sandbox, Sandbox Sync, and Deploy Manager when salesforce is disabled', () => {
  const cfg = getDefaultHarnessConfig();
  cfg.features = { salesforce: false, agentforce: false };

  const launcherHtml = renderToStaticMarkup(
    React.createElement(LauncherView, {
      selectedFlowMode: 'sdd',
      isRunning: false,
      orgs: [],
      branches: ['main'],
      currentBranch: 'main',
      availableModels: [],
      qualityConfig: cfg,
      sandboxMode: 'auto',
      onSelectFlowMode: () => {},
      onStart: () => {},
      onToast: () => {},
      onOpenSettings: () => {},
      onNavigate: () => {},
    })
  );
  assert.equal(launcherHtml.includes('Development Sandbox (optional)'), false);
  assert.equal(launcherHtml.includes('Deploy Manager'), false);
  assert.ok(launcherHtml.includes('Base Git Branch (optional)'));

  const runHtml = renderToStaticMarkup(
    React.createElement(RunView, {
      activeRunTab: 'overview',
      activeRunFlowMode: 'sdd',
      salesforceEnabled: false,
      isRunning: false,
      liveStatus: 'Idle',
      stageIndex: 0,
      cycle: null,
      usageSummary: null,
      rawFeed: '',
      activeSpec: null,
      packageStatuses: [],
      toolActivities: [],
      agentActivities: [],
      modelUsages: [],
      contextWindows: [],
      activeGate: null,
      onSelectTab: () => {},
      onChatReply: () => {},
      onChatApprove: () => {},
      onChatCancel: () => {},
      onStopRun: () => {},
      onResumeSpec: () => {},
      onNavigate: () => {},
      onToast: () => {},
    })
  );
  assert.equal(runHtml.includes('Sandbox Sync'), false);
  assert.equal(runHtml.includes('Deploy Manager'), false);
  assert.ok(runHtml.includes('Business Dev'));
  assert.ok(runHtml.includes('Reviewer'));

  const chatFabHtml = renderToStaticMarkup(
    React.createElement(FloatingAiChat, {
      activeProvider: 'copilot',
      availableModels: [],
      onNotify: () => {},
    })
  );
  assert.ok(chatFabHtml.includes('floatingAiChatFab'));
  assert.ok(chatFabHtml.includes('AI Chat'));

  const contextHtml = renderToStaticMarkup(
    React.createElement(RunView, {
      activeRunTab: 'context',
      activeRunFlowMode: 'sdd',
      salesforceEnabled: true,
      isRunning: false,
      liveStatus: 'Idle',
      stageIndex: 1,
      cycle: null,
      usageSummary: null,
      rawFeed: '',
      activeSpec: null,
      packageStatuses: [],
      toolActivities: [],
      agentActivities: [],
      modelUsages: [],
      contextWindows: [
        {
          role: 'developer',
          packageId: 'pkg-core',
          model: 'claude-sonnet-4-5',
          totalTokens: 12000,
          maxPromptTokens: 200000,
          segments: {
            system: 4000,
            tools: 2500,
            user: 3500,
            assistant: 1200,
            toolResults: 800,
          },
          details: {
            systemParts: [
              { name: 'Role Instructions & Guardrails', tokens: 2200 },
              { name: 'Preloaded Skills', tokens: 1800 },
            ],
            userParts: [
              { name: 'Spec & Work Package', tokens: 2500 },
              { name: 'Blast Radius & Dependencies', tokens: 1000 },
            ],
            toolItems: [
              { name: 'write_project_file', tokens: 1500 },
              { name: 'read_project_file', tokens: 1000 },
            ],
            toolResultItems: [{ name: 'read_project_file', tokens: 800 }],
            messageCounts: { system: 1, user: 1, assistant: 2 },
          },
          calibrated: true,
          timestamp: new Date().toISOString(),
        },
      ],
      activeGate: null,
      onSelectTab: () => {},
      onChatReply: () => {},
      onChatApprove: () => {},
      onChatCancel: () => {},
      onStopRun: () => {},
      onResumeSpec: () => {},
      onNavigate: () => {},
      onToast: () => {},
    })
  );
  assert.ok(contextHtml.includes('System Prompt Breakdown'));
  assert.ok(contextHtml.includes('User / Task Breakdown'));
  assert.ok(contextHtml.includes('Tool Definitions (2)'));
  assert.ok(contextHtml.includes('Preloaded Skills'));
  assert.ok(contextHtml.includes('Blast Radius &amp; Dependencies'));
  assert.ok(contextHtml.includes('write_project_file'));
  assert.ok(contextHtml.includes('Calibrated'));
});

test('Web UI /api/chat/files lists workspace files for # mentions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-chat-files-'));
  await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
  await fs.writeFile(path.join(tmpDir, 'src', 'hello.ts'), 'export const x = 1;\n', 'utf-8');
  const server = await startWebUiServer(tmpDir, { port: 0, openBrowser: false, skipOrgLookup: true });
  const authHeaders = { 'X-Billes-Token': server.authToken };

  try {
    const res = await fetch(`${server.url}/api/chat/files?q=hello`, { headers: authHeaders });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { files: string[] };
    assert.ok(data.files.includes('src/hello.ts'));

    const cmdCopilot = await fetch(`${server.url}/api/chat/commands?provider=copilot`, { headers: authHeaders });
    assert.equal(cmdCopilot.status, 200);
    const copilotData = (await cmdCopilot.json()) as { provider: string; commands: Array<{ command: string }> };
    assert.equal(copilotData.provider, 'copilot');
    assert.ok(copilotData.commands.some((c) => c.command === '/plan'));
    assert.ok(copilotData.commands.some((c) => c.command === '/copilot-sandbox'));

    const cmdAnthropic = await fetch(`${server.url}/api/chat/commands?provider=anthropic`, { headers: authHeaders });
    assert.equal(cmdAnthropic.status, 200);
    const anthropicData = (await cmdAnthropic.json()) as { provider: string; commands: Array<{ command: string }> };
    assert.equal(anthropicData.provider, 'anthropic');
    assert.ok(anthropicData.commands.some((c) => c.command === '/reasoning'));
  } finally {
    await server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('resolveTerminalChatContextBlocks resolves #config, #mcp, /skill:, and #file references', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-term-chat-'));
  await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
  await fs.writeFile(path.join(tmpDir, 'src', 'app.ts'), 'export const app = 42;\n', 'utf-8');
  try {
    const blocks = await resolveTerminalChatContextBlocks(
      tmpDir,
      'Explain #src/app.ts and #mcp and #config',
      [{ name: 'notes.md', content: 'Some notes' }],
      1,
      ['mcp_test_tool']
    );
    assert.ok(blocks.some((b) => b.includes('[Attached File: notes.md]')));
    assert.ok(blocks.some((b) => b.includes('[#src/app.ts]') && b.includes('export const app = 42')));
    assert.ok(blocks.some((b) => b.includes('[#mcp]') && b.includes('mcp_test_tool')));
    assert.ok(blocks.some((b) => b.includes('[#config]')));

    const diffOut = formatColoredDiff('const a = 1;\nconst b = 2;', 'const a = 1;\nconst b = 3;');
    assert.ok(diffOut.includes('- const b = 2;'));
    assert.ok(diffOut.includes('+ const b = 3;'));

    assert.equal(applySuggestionToBuffer('/pl', '/plan '), '/plan ');
    assert.equal(applySuggestionToBuffer('Explain #src/a', '#src/app.ts '), 'Explain #src/app.ts ');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('copilotCliProvider omits reasoningEffort for auto model and retries without it if unsupported', async () => {
  const createConfigs: Array<Record<string, unknown>> = [];
  const handlers: Array<(ev: { type: string; data?: unknown }) => void> = [];
  const provider = createCopilotCliProvider({
    modelOverride: 'auto',
    timeoutMs: 500,
    clientFactory: () => ({
      start: async () => {},
      stop: async () => [],
      forceStop: async () => {},
      listModels: async () => [],
      createSession: async (cfg) => {
        createConfigs.push(cfg as Record<string, unknown>);
        return {
          on: (fn: (ev: { type: string; data?: unknown }) => void) => {
            handlers.push(fn);
            return () => {};
          },
          send: async () => {
            setTimeout(() => {
              for (const h of handlers) {
                h({ type: 'assistant.message', data: { content: 'ok' } });
                h({ type: 'session.idle' });
              }
            }, 5);
            return 'msg-1';
          },
          abort: async () => {},
          destroy: async () => {},
        } as unknown as Awaited<ReturnType<import('@github/copilot-sdk').CopilotClient['createSession']>>;
      },
    }),
  });

  const out = await provider([{ role: 'user', content: 'hi' }], [], 'reasoning', {
    reasoningEffort: 'high',
    sessionKey: 'test-auto',
  });
  assert.equal(out, 'ok');
  assert.equal(createConfigs.length, 1);
  assert.equal('reasoningEffort' in createConfigs[0], false);
  await provider.dispose().catch(() => {});
});

test('isMcpToolAllowedForRole enforces ROLE_POLICIES for built-in servers and respects agentScope for custom MCPs', () => {
  // Built-in salesforce MCP remains strictly limited to architect
  assert.equal(isMcpToolAllowedForRole('mcp_salesforce_query', 'salesforce', 'architect'), true);
  assert.equal(isMcpToolAllowedForRole('mcp_salesforce_query', 'salesforce', 'developer', ['developer']), false);
  assert.equal(isMcpToolAllowedForRole('mcp_salesforce_query', 'salesforce', 'architect', ['developer']), false);

  // Built-in salesforce-ai-atlas respects both ROLE_POLICIES and agentScope
  assert.equal(isMcpToolAllowedForRole('mcp_salesforce-ai-atlas_search', 'salesforce-ai-atlas', 'developer'), true);
  assert.equal(
    isMcpToolAllowedForRole('mcp_salesforce-ai-atlas_search', 'salesforce-ai-atlas', 'developer', ['reviewer']),
    false
  );
  assert.equal(
    isMcpToolAllowedForRole('mcp_salesforce-ai-atlas_search', 'salesforce-ai-atlas', 'deploy-manager'),
    false
  );

  // Custom MCP server (e.g. github) respects agentScope and keeps deploy-manager isolated
  assert.equal(isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'developer'), true);
  assert.equal(isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'deploy-manager'), false);
  assert.equal(
    isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'deploy-manager', ['deploy-manager']),
    false
  );
  assert.equal(
    isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'developer', ['developer', 'reviewer']),
    true
  );
  assert.equal(
    isMcpToolAllowedForRole('mcp_github_get_issue', 'github', 'tester', ['developer', 'reviewer']),
    false
  );
});
