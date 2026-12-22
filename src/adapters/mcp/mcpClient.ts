import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { ROLE_POLICIES, SddRole, isToolAllowed } from '../../config/agentPolicies';
import { CopilotSandboxConfig } from '../../config/schemas/qualityConfig';
import { ToolDefinition } from '../../core/hostAdapter';

export interface McpServerConfigEntry {
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
}

interface RawMcpConfigEntry {
  type?: string;
  transport?: string;
  command?: string;
  args?: unknown[];
  env?: Record<string, unknown>;
  cwd?: string;
  url?: string;
  serverUrl?: string;
  headers?: Record<string, unknown>;
  disabled?: boolean;
}

function interpolateConfigString(raw: string, workspaceRoot: string): string {
  return raw
    .replace(/\$\{workspaceFolder\}/g, workspaceRoot)
    .replace(/\$\{cwd\}/g, workspaceRoot)
    .replace(/\$\{env:([A-Za-z0-9_]+)\}/g, (_m, varName: string) => process.env[varName] ?? '');
}

function sanitizeMcpNameSegment(name: string): string {
  return name.trim().replace(/[^A-Za-z0-9_-]/g, '_');
}

/**
 * Loads outbound MCP server configurations from `<workspaceRoot>/.mcp.json`
 * and `<workspaceRoot>/.vscode/mcp.json` (supporting both `mcpServers` and `servers` keys).
 */
export async function loadMcpServerConfigs(workspaceRoot: string): Promise<McpServerConfigEntry[]> {
  const candidateFiles = [
    path.join(workspaceRoot, '.mcp.json'),
    path.join(workspaceRoot, '.vscode', 'mcp.json'),
  ];

  const byName = new Map<string, McpServerConfigEntry>();

  for (const filePath of candidateFiles) {
    let rawText: string;
    try {
      rawText = await fs.readFile(filePath, 'utf-8');
    } catch {
      continue;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      continue;
    }

    const serversObj =
      (parsed.mcpServers && typeof parsed.mcpServers === 'object'
        ? (parsed.mcpServers as Record<string, RawMcpConfigEntry>)
        : undefined) ??
      (parsed.servers && typeof parsed.servers === 'object'
        ? (parsed.servers as Record<string, RawMcpConfigEntry>)
        : undefined);

    if (!serversObj) continue;

    for (const [serverName, raw] of Object.entries(serversObj)) {
      if (!raw || typeof raw !== 'object' || raw.disabled === true) continue;
      if (serverName === 'billes-agent-harness') continue; // avoid self-loop

      const rawUrl = typeof raw.url === 'string' ? raw.url : typeof raw.serverUrl === 'string' ? raw.serverUrl : undefined;
      const isHttp =
        Boolean(rawUrl) ||
        raw.type === 'http' ||
        raw.type === 'streamable-http' ||
        raw.transport === 'http' ||
        raw.transport === 'streamable-http';

      if (isHttp && rawUrl) {
        const headers: Record<string, string> = {};
        if (raw.headers && typeof raw.headers === 'object') {
          for (const [hk, hv] of Object.entries(raw.headers)) {
            if (typeof hv === 'string') {
              headers[hk] = interpolateConfigString(hv, workspaceRoot);
            }
          }
        }
        byName.set(serverName, {
          name: serverName,
          transport: 'http',
          url: interpolateConfigString(rawUrl, workspaceRoot),
          headers,
        });
      } else if (typeof raw.command === 'string' && raw.command.trim()) {
        const env: Record<string, string> = {};
        if (raw.env && typeof raw.env === 'object') {
          for (const [ek, ev] of Object.entries(raw.env)) {
            if (ev !== undefined && ev !== null) {
              env[ek] = interpolateConfigString(String(ev), workspaceRoot);
            }
          }
        }
        byName.set(serverName, {
          name: serverName,
          transport: 'stdio',
          command: interpolateConfigString(raw.command.trim(), workspaceRoot),
          args: Array.isArray(raw.args)
            ? raw.args.map((a) => interpolateConfigString(String(a), workspaceRoot))
            : [],
          env,
          cwd: typeof raw.cwd === 'string' ? interpolateConfigString(raw.cwd, workspaceRoot) : workspaceRoot,
        });
      }
    }
  }

  return Array.from(byName.values());
}

interface McpRemoteToolSchema {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface McpTransportConnection {
  serverName: string;
  listTools(): Promise<McpRemoteToolSchema[]>;
  callTool(name: string, args: unknown): Promise<unknown>;
  close(): Promise<void>;
}

function parseSseJsonRpcResponse(sseBody: string, expectedId: number): Record<string, unknown> {
  const lines = sseBody.split(/\r?\n/);
  let lastParsed: Record<string, unknown> | undefined;
  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice('data:'.length).trim();
    if (!payload) continue;
    try {
      const obj = JSON.parse(payload) as Record<string, unknown>;
      lastParsed = obj;
      if (obj.id === expectedId) {
        return obj;
      }
    } catch {
      // Ignore non-JSON SSE data frames
    }
  }
  if (lastParsed) {
    return lastParsed;
  }
  throw new Error('Invalid Streamable HTTP SSE MCP response: no JSON-RPC payload found.');
}

function extractMcpToolResultValue(result: unknown): unknown {
  if (!result || typeof result !== 'object') {
    return result;
  }
  const obj = result as { isError?: boolean; content?: Array<{ type?: string; text?: string }>; structuredContent?: unknown };
  if (obj.structuredContent !== undefined) {
    return obj.structuredContent;
  }
  if (Array.isArray(obj.content)) {
    const texts = obj.content
      .filter((c) => c && typeof c.text === 'string')
      .map((c) => c.text ?? '');
    if (texts.length > 0) {
      const joined = texts.join('\n');
      if (obj.isError) {
        throw new Error(joined);
      }
      try {
        return JSON.parse(joined);
      } catch {
        return joined;
      }
    }
  }
  return result;
}

class StreamableHttpMcpConnection implements McpTransportConnection {
  private requestId = 0;
  private sessionId?: string;
  private initialized = false;

  constructor(
    public readonly serverName: string,
    private readonly url: string,
    private readonly headers: Record<string, string>,
    private readonly fetchFn: typeof fetch,
    private readonly timeoutMs: number
  ) {}

  private async sendRpc(method: string, params?: Record<string, unknown>, isNotification = false): Promise<unknown> {
    const id = isNotification ? undefined : ++this.requestId;
    const reqHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...this.headers,
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
    };

    const res = await this.fetchFn(this.url, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        ...(id !== undefined ? { id } : {}),
        method,
        ...(params ? { params } : {}),
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const returnedSession = res.headers.get('mcp-session-id');
    if (returnedSession) {
      this.sessionId = returnedSession;
    }

    if (isNotification || res.status === 202 || res.status === 204) {
      return undefined;
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`MCP HTTP ${res.status} from "${this.serverName}": ${errText.slice(0, 400)}`);
    }

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const rawBody = await res.text();
    const rpc = contentType.includes('text/event-stream')
      ? parseSseJsonRpcResponse(rawBody, id!)
      : (JSON.parse(rawBody) as Record<string, unknown>);

    if (rpc.error && typeof rpc.error === 'object') {
      const msg = String((rpc.error as { message?: unknown }).message ?? 'MCP JSON-RPC error');
      throw new Error(`MCP "${this.serverName}" error on ${method}: ${msg}`);
    }
    return rpc.result;
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.sendRpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'billes-agent-harness', version: '0.1.0' },
    });
    await this.sendRpc('notifications/initialized', undefined, true).catch(() => {});
    this.initialized = true;
  }

  async listTools(): Promise<McpRemoteToolSchema[]> {
    await this.ensureInitialized();
    const res = (await this.sendRpc('tools/list')) as { tools?: McpRemoteToolSchema[] } | undefined;
    return Array.isArray(res?.tools) ? res!.tools : [];
  }

  async callTool(name: string, args: unknown): Promise<unknown> {
    await this.ensureInitialized();
    const res = await this.sendRpc('tools/call', {
      name,
      arguments: args && typeof args === 'object' ? args : {},
    });
    return extractMcpToolResultValue(res);
  }

  async close(): Promise<void> {
    if (this.sessionId) {
      await this.fetchFn(this.url, {
        method: 'DELETE',
        headers: { ...this.headers, 'Mcp-Session-Id': this.sessionId },
        signal: AbortSignal.timeout(3_000),
      }).catch(() => {});
      this.sessionId = undefined;
    }
  }
}

class StdioMcpConnection implements McpTransportConnection {
  private proc?: ChildProcessWithoutNullStreams;
  private rl?: readline.Interface;
  private requestId = 0;
  private initialized = false;
  private readonly pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();

  constructor(
    public readonly serverName: string,
    private readonly cfg: McpServerConfigEntry,
    private readonly timeoutMs: number
  ) {}

  private ensureSpawned(): void {
    if (this.proc) return;
    const isWinCmd =
      process.platform === 'win32' && /\.(cmd|bat)$/i.test(this.cfg.command ?? '');
    const child = spawn(this.cfg.command!, this.cfg.args ?? [], {
      cwd: this.cfg.cwd ?? process.cwd(),
      env: { ...process.env, ...(this.cfg.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: isWinCmd,
    });
    this.proc = child;

    this.rl = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });

    this.rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) return;
      try {
        const msg = JSON.parse(trimmed) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const waiter = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(waiter.timer);
          if (msg.error) {
            waiter.reject(new Error(msg.error.message ?? `MCP stdio error from "${this.serverName}"`));
          } else {
            waiter.resolve(msg.result);
          }
        }
      } catch {
        // Ignore non-JSON stdout banner lines
      }
    });

    const rejectAll = (reason: Error) => {
      for (const [id, waiter] of this.pending.entries()) {
        this.pending.delete(id);
        clearTimeout(waiter.timer);
        waiter.reject(reason);
      }
    };

    child.on('error', (err) => rejectAll(err instanceof Error ? err : new Error(String(err))));
    child.on('close', (code) => {
      this.proc = undefined;
      rejectAll(new Error(`MCP stdio server "${this.serverName}" exited with code ${code ?? 'unknown'}.`));
    });
  }

  private sendRpc(method: string, params?: Record<string, unknown>, isNotification = false): Promise<unknown> {
    this.ensureSpawned();
    if (!this.proc || !this.proc.stdin.writable) {
      return Promise.reject(new Error(`MCP stdio server "${this.serverName}" stdin is not writable.`));
    }

    if (isNotification) {
      const payload = JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
      this.proc.stdin.write(`${payload}\n`);
      return Promise.resolve(undefined);
    }

    const id = ++this.requestId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP stdio request "${method}" to "${this.serverName}" timed out after ${this.timeoutMs}ms.`));
      }, this.timeoutMs);
      timer.unref?.();

      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        ...(params ? { params } : {}),
      });
      this.proc!.stdin.write(`${payload}\n`);
    });
  }

  async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.sendRpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'billes-agent-harness', version: '0.1.0' },
    });
    await this.sendRpc('notifications/initialized', undefined, true).catch(() => {});
    this.initialized = true;
  }

  async listTools(): Promise<McpRemoteToolSchema[]> {
    await this.ensureInitialized();
    const res = (await this.sendRpc('tools/list')) as { tools?: McpRemoteToolSchema[] } | undefined;
    return Array.isArray(res?.tools) ? res!.tools : [];
  }

  async callTool(name: string, args: unknown): Promise<unknown> {
    await this.ensureInitialized();
    const res = await this.sendRpc('tools/call', {
      name,
      arguments: args && typeof args === 'object' ? args : {},
    });
    return extractMcpToolResultValue(res);
  }

  async close(): Promise<void> {
    for (const [id, waiter] of this.pending.entries()) {
      this.pending.delete(id);
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`MCP client "${this.serverName}" closed.`));
    }
    this.rl?.close();
    this.rl = undefined;
    if (this.proc) {
      const child = this.proc;
      this.proc = undefined;
      child.stdin.end();
      child.kill();
    }
  }
}

export interface McpClientManagerOptions {
  sandbox?: CopilotSandboxConfig;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  serversOverride?: McpServerConfigEntry[];
}

function isHttpHostPermittedBySandbox(urlStr: string, sandbox?: CopilotSandboxConfig): boolean {
  if (!sandbox || !sandbox.sandboxMcpServers) return true;
  const allowedHosts = sandbox.allowedHosts ?? [];
  if (allowedHosts.length === 0) return true;
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return true;
    }
    return allowedHosts.some((pattern) => {
      const clean = pattern.trim().toLowerCase();
      if (clean.startsWith('*.')) {
        const suffix = clean.slice(1);
        return host.endsWith(suffix);
      }
      return host === clean;
    });
  } catch {
    return false;
  }
}

/**
 * Manages outbound MCP connections (`stdio` and Streamable HTTP) configured via
 * `.mcp.json` and `.vscode/mcp.json`, exposing discovered tools as namespaced `mcp_<server>_<tool>`
 * `ToolDefinition`s filtered by `agentPolicies.ts` and sandbox settings.
 */
export class McpClientManager {
  private readonly connections: McpTransportConnection[] = [];
  private discoveredTools: ToolDefinition[] = [];
  private started = false;

  constructor(
    private readonly workspaceRoot: string,
    private readonly options?: McpClientManagerOptions
  ) {}

  async start(): Promise<ToolDefinition[]> {
    if (this.started) {
      return this.discoveredTools;
    }
    this.started = true;

    const configs = this.options?.serversOverride ?? (await loadMcpServerConfigs(this.workspaceRoot));
    const timeoutMs = this.options?.timeoutMs ?? 15_000;
    const fetchFn = this.options?.fetchImpl ?? fetch;
    const tools: ToolDefinition[] = [];

    for (const cfg of configs) {
      if (cfg.disabled) continue;
      if (cfg.transport === 'http' && cfg.url) {
        if (!isHttpHostPermittedBySandbox(cfg.url, this.options?.sandbox)) {
          continue;
        }
        const conn = new StreamableHttpMcpConnection(
          cfg.name,
          cfg.url,
          cfg.headers ?? {},
          fetchFn,
          timeoutMs
        );
        try {
          const remoteTools = await conn.listTools();
          this.connections.push(conn);
          for (const rt of remoteTools) {
            const namespaced = `mcp_${sanitizeMcpNameSegment(cfg.name)}_${sanitizeMcpNameSegment(rt.name)}`;
            tools.push({
              name: namespaced,
              description: rt.description
                ? `[MCP:${cfg.name}] ${rt.description}`
                : `[MCP:${cfg.name}] Invoke ${rt.name}`,
              inputSchema:
                rt.inputSchema && typeof rt.inputSchema === 'object'
                  ? rt.inputSchema
                  : { type: 'object', properties: {} },
              execute: (args) => conn.callTool(rt.name, args),
            });
          }
        } catch {
          await conn.close().catch(() => {});
        }
      } else if (cfg.transport === 'stdio' && cfg.command) {
        const conn = new StdioMcpConnection(cfg.name, cfg, timeoutMs);
        try {
          const remoteTools = await conn.listTools();
          this.connections.push(conn);
          for (const rt of remoteTools) {
            const namespaced = `mcp_${sanitizeMcpNameSegment(cfg.name)}_${sanitizeMcpNameSegment(rt.name)}`;
            tools.push({
              name: namespaced,
              description: rt.description
                ? `[MCP:${cfg.name}] ${rt.description}`
                : `[MCP:${cfg.name}] Invoke ${rt.name}`,
              inputSchema:
                rt.inputSchema && typeof rt.inputSchema === 'object'
                  ? rt.inputSchema
                  : { type: 'object', properties: {} },
              execute: (args) => conn.callTool(rt.name, args),
            });
          }
        } catch {
          await conn.close().catch(() => {});
        }
      }
    }

    this.discoveredTools = tools;
    return tools;
  }

  getTools(role?: SddRole): ToolDefinition[] {
    if (!role) {
      return [...this.discoveredTools];
    }
    const allowedPatterns = ROLE_POLICIES[role]?.allowedTools ?? [];
    return this.discoveredTools.filter((t) => isToolAllowed(t.name, allowedPatterns));
  }

  async close(): Promise<void> {
    const conns = [...this.connections];
    this.connections.length = 0;
    await Promise.all(conns.map((c) => c.close().catch(() => {})));
  }
}
