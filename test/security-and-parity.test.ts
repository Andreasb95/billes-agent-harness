import assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import test, { after } from 'node:test';
import { startMcpHttpServer } from '../src/adapters/mcp/mcpServer';
import { dispatchSharedHarnessApi } from '../src/adapters/shared/harnessApiDispatcher';
import { MAX_HTTP_BODY_BYTES, isLoopbackHost } from '../src/adapters/shared/httpSecurity';
import { getUiHtml } from '../src/adapters/ui/uiHtml';
import { startWebUiServer } from '../src/adapters/ui/webUiServer';
import { ROLE_POLICIES, isToolAllowed } from '../src/config/agentPolicies';
import {
  createWorkspaceCommandTool,
  validateWorkspaceCommand,
} from '../src/tools/workspaceCommandTool';

const TEST_SPECS_ROOT = fsSync.mkdtempSync(path.join(os.tmpdir(), 'billes-sec-parity-specs-'));
const PREV_SPECS_ROOT = process.env.BILLES_SPECS_ROOT;
process.env.BILLES_SPECS_ROOT = TEST_SPECS_ROOT;
after(() => {
  if (PREV_SPECS_ROOT === undefined) delete process.env.BILLES_SPECS_ROOT;
  else process.env.BILLES_SPECS_ROOT = PREV_SPECS_ROOT;
  fsSync.rmSync(TEST_SPECS_ROOT, { recursive: true, force: true });
});

function rawHttpRequest(
  urlStr: string,
  options: { method?: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; body: string }> {
  const url = new URL(urlStr);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: Number(url.port),
        path: url.pathname + url.search,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf-8') }));
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test('Web UI security: enforces auth token (401), Host/Origin (403), body size limit (413), and HTML token injection', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-webui-sec-'));
  const server = await startWebUiServer(tmpDir, { port: 0, openBrowser: false, skipOrgLookup: true, persistWorkspace: false });

  try {
    // 1. HTML injects token for HTTP transport
    const htmlRes = await fetch(`${server.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes(`window.__BILLES_HARNESS_TOKEN__ = "${server.authToken}"`));

    // VS Code HTML does not inject the HTTP auth token
    const vscodeHtml = getUiHtml('vscode', 'cyberpunk', server.authToken);
    assert.ok(!vscodeHtml.includes(`window.__BILLES_HARNESS_TOKEN__ = "${server.authToken}"`));
    assert.ok(vscodeHtml.includes('data-theme="cyberpunk"'));

    // 2. Missing token returns 401
    const unauthRes = await fetch(`${server.url}/api/context`);
    assert.equal(unauthRes.status, 401);

    // 3. Invalid token returns 401
    const badTokRes = await fetch(`${server.url}/api/context`, {
      headers: { 'X-Billes-Token': 'wrong-token' },
    });
    assert.equal(badTokRes.status, 401);

    // 4. Valid token succeeds via header and query param (for SSE)
    const okRes = await fetch(`${server.url}/api/context`, {
      headers: { 'X-Billes-Token': server.authToken },
    });
    assert.equal(okRes.status, 200);

    // 5. Untrusted Origin returns 403
    const badOrigin = await rawHttpRequest(`${server.url}/api/context`, {
      headers: {
        'X-Billes-Token': server.authToken,
        Origin: 'https://evil.example.com',
      },
    });
    assert.equal(badOrigin.status, 403);

    // 6. Untrusted Host (DNS rebinding) returns 403
    const badHost = await rawHttpRequest(`${server.url}/api/context`, {
      headers: {
        'X-Billes-Token': server.authToken,
        Host: 'attacker.example.com',
      },
    });
    assert.equal(badHost.status, 403);

    // 7. Oversized JSON payload returns 413
    const bigBody = JSON.stringify({ data: 'x'.repeat(MAX_HTTP_BODY_BYTES + 1024) });
    const tooLarge = await rawHttpRequest(`${server.url}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Billes-Token': server.authToken,
        'Content-Length': String(Buffer.byteLength(bigBody)),
      },
      body: bigBody,
    });
    assert.equal(tooLarge.status, 413);
  } finally {
    server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('MCP HTTP security: rejects non-loopback bind without token, enforces Bearer token, Origin/Host, and 413 limit', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-mcp-sec-'));
  try {
    assert.equal(isLoopbackHost('127.0.0.1'), true);
    assert.equal(isLoopbackHost('localhost'), true);
    assert.equal(isLoopbackHost('::1'), true);
    assert.equal(isLoopbackHost('0.0.0.0'), false);

    // Refuses external host binding without auth token
    await assert.rejects(
      () => startMcpHttpServer(tmpDir, { port: 0, host: '0.0.0.0' }),
      /Refusing to bind MCP HTTP server to non-loopback host/
    );

    const token = 'super-secret-mcp-token';
    const mcp = await startMcpHttpServer(tmpDir, { port: 0, host: '127.0.0.1', authToken: token });
    try {
      // Missing token -> 401
      const noAuth = await fetch(mcp.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(noAuth.status, 401);

      // Valid Bearer token -> 200
      const ok = await fetch(mcp.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(ok.status, 200);

      // Bad Origin -> 403
      const badOrigin = await rawHttpRequest(mcp.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          Origin: 'https://evil.example.com',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(badOrigin.status, 403);

      // Oversized body -> 413
      const bigBody = JSON.stringify({ pad: 'y'.repeat(MAX_HTTP_BODY_BYTES + 1024) });
      const tooLarge = await rawHttpRequest(mcp.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Content-Length': String(Buffer.byteLength(bigBody)),
        },
        body: bigBody,
      });
      assert.equal(tooLarge.status, 413);
    } finally {
      await mcp.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Shared API dispatcher provides full VS Code Webview RPC parity', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-rpc-parity-'));
  let modelOverride: string | undefined;
  const ctx = {
    getWorkspaceRoot: () => tmpDir,
    getModelOverride: () => modelOverride,
    setModelOverride: (next: string | undefined) => {
      modelOverride = next;
    },
  };

  try {
    const mcpPut = await dispatchSharedHarnessApi(
      'PUT',
      '/api/mcp',
      { name: 'parity-mcp', transport: 'stdio', command: 'node', args: ['index.js'] },
      ctx
    );
    assert.equal(mcpPut?.status, 200);

    const routingGet = await dispatchSharedHarnessApi('GET', '/api/routing/config?live=false', {}, ctx);
    assert.equal(routingGet?.status, 200);

    const rollbackGet = await dispatchSharedHarnessApi('GET', '/api/rollback', {}, ctx);
    assert.equal(rollbackGet?.status, 200);
    assert.ok(Array.isArray(rollbackGet?.body.snapshots));

    const checkpointsGet = await dispatchSharedHarnessApi('GET', '/api/checkpoints?specId=missing', {}, ctx);
    assert.equal(checkpointsGet?.status, 200);

    const improvementsGet = await dispatchSharedHarnessApi('GET', '/api/improvements', {}, ctx);
    assert.equal(improvementsGet?.status, 200);

    const configPost = await dispatchSharedHarnessApi(
      'POST',
      '/api/config',
      { config: { features: { salesforce: false, agentforce: false } }, modelOverride: 'gpt-4.1' },
      ctx
    );
    assert.equal(configPost?.status, 200);
    assert.equal(modelOverride, 'gpt-4.1');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('run_workspace_command enforces allowlist, blocks injection/exfiltration, and runs safe commands', async () => {
  // Policy check
  assert.equal(isToolAllowed('run_workspace_command', ROLE_POLICIES.developer.allowedTools), true);
  assert.equal(isToolAllowed('run_workspace_command', ROLE_POLICIES.tester.allowedTools), true);
  assert.equal(isToolAllowed('run_workspace_command', ROLE_POLICIES['business-developer'].allowedTools), false);

  // Validation rules
  assert.equal(validateWorkspaceCommand('npm', ['test']).allowed, true);
  assert.equal(validateWorkspaceCommand('npx', ['tsc', '--noEmit']).allowed, true);
  assert.equal(validateWorkspaceCommand('node', ['--test', 'foo.test.js']).allowed, true);
  assert.equal(validateWorkspaceCommand('pytest', ['-q']).allowed, true);
  assert.equal(validateWorkspaceCommand('go', ['test', './...']).allowed, true);
  assert.equal(validateWorkspaceCommand('cargo', ['test']).allowed, true);
  assert.equal(validateWorkspaceCommand('sh', ['-c', 'echo hi']).allowed, false);
  assert.equal(validateWorkspaceCommand('bash', ['-c', 'ls']).allowed, false);
  assert.equal(validateWorkspaceCommand('curl', ['https://evil.example.com']).allowed, false);
  assert.equal(validateWorkspaceCommand('npm', ['run', 'build; rm -rf /']).allowed, false);
  assert.equal(validateWorkspaceCommand('/usr/bin/node', ['--test']).allowed, false);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-ws-cmd-'));
  try {
    const tool = createWorkspaceCommandTool(tmpDir);
    const blocked = (await tool.execute({ command: 'sh', args: ['-c', 'echo pwned'] })) as {
      passed: boolean;
      error?: string;
    };
    assert.equal(blocked.passed, false);
    assert.ok(blocked.error?.includes('blocked'));

    const allowed = (await tool.execute({ command: 'node', args: ['-v'] })) as {
      passed: boolean;
      stdout: string;
    };
    assert.equal(allowed.passed, true);
    assert.match(allowed.stdout, /^v\d+\./);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
