import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { ROLE_POLICIES, SddRole, isToolAllowed } from '../../config/agentPolicies';
import { CopilotSandboxConfig } from '../../config/schemas/qualityConfig';
import { ToolDefinition } from '../../core/hostAdapter';

export type McpToolPermissionMode = 'auto-allow' | 'require-approval';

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
  toolPermissions?: McpToolPermissionMode;
  agentScope?: SddRole[];
  sourceFile?: '.mcp.json' | '.vscode/mcp.json';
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
  toolPermissions?: string;
  agentScope?: unknown[];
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
 * Loads all outbound MCP server configurations (including disabled entries)
 * from `<workspaceRoot>/.mcp.json` and `<workspaceRoot>/.vscode/mcp.json`.
 */
export async function loadAllMcpServerConfigs(
  workspaceRoot: string,
  options?: { interpolate?: boolean }
): Promise<McpServerConfigEntry[]> {
  const shouldInterpolate = options?.interpolate ?? true;
  const maybeInterp = (val: string) =>
    shouldInterpolate ? interpolateConfigString(val, workspaceRoot) : val;
  const candidateFiles: Array<{ filePath: string; sourceFile: '.mcp.json' | '.vscode/mcp.json' }> = [
    { filePath: path.join(workspaceRoot, '.mcp.json'), sourceFile: '.mcp.json' },
    { filePath: path.join(workspaceRoot, '.vscode', 'mcp.json'), sourceFile: '.vscode/mcp.json' },
  ];

  const byName = new Map<string, McpServerConfigEntry>();

  for (const { filePath, sourceFile } of candidateFiles) {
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
      if (!raw || typeof raw !== 'object') continue;
      if (serverName === 'billes-agent-harness') continue; // avoid self-loop

      const toolPermissions: McpToolPermissionMode =
        raw.toolPermissions === 'require-approval' ? 'require-approval' : 'auto-allow';
      const agentScope = Array.isArray(raw.agentScope)
        ? raw.agentScope.filter((r): r is SddRole => typeof r === 'string' && r in ROLE_POLICIES)
        : undefined;
      const disabled = raw.disabled === true;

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
              headers[hk] = maybeInterp(hv);
            }
          }
        }
        byName.set(serverName, {
          name: serverName,
          transport: 'http',
          url: maybeInterp(rawUrl),
          headers,
          disabled,
          toolPermissions,
          agentScope,
          sourceFile,
        });
      } else if (typeof raw.command === 'string' && raw.command.trim()) {
        const env: Record<string, string> = {};
        if (raw.env && typeof raw.env === 'object') {
          for (const [ek, ev] of Object.entries(raw.env)) {
            if (ev !== undefined && ev !== null) {
              env[ek] = maybeInterp(String(ev));
            }
          }
        }
        byName.set(serverName, {
          name: serverName,
          transport: 'stdio',
          command: maybeInterp(raw.command.trim()),
          args: Array.isArray(raw.args)
            ? raw.args.map((a) => maybeInterp(String(a)))
            : [],
          env,
          cwd: typeof raw.cwd === 'string' ? maybeInterp(raw.cwd) : workspaceRoot,
          disabled,
          toolPermissions,
          agentScope,
          sourceFile,
        });
      }
    }
  }

  return Array.from(byName.values());
}

/**
 * Loads enabled outbound MCP server configurations from `<workspaceRoot>/.mcp.json`
 * and `<workspaceRoot>/.vscode/mcp.json` (supporting both `mcpServers` and `servers` keys).
 */
export async function loadMcpServerConfigs(workspaceRoot: string): Promise<McpServerConfigEntry[]> {
  const all = await loadAllMcpServerConfigs(workspaceRoot);
  return all.filter((entry) => entry.disabled !== true);
}

export async function upsertMcpServerConfig(
  workspaceRoot: string,
  entry: Omit<McpServerConfigEntry, 'sourceFile'>
): Promise<McpServerConfigEntry[]> {
  const name = entry.name.trim();
  if (!name) {
    throw new Error('MCP server name is required.');
  }
  const mcpJsonPath = path.join(workspaceRoot, '.mcp.json');
  let doc: Record<string, unknown> = {};
  try {
    const raw = await fs.readFile(mcpJsonPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      doc = parsed as Record<string, unknown>;
    }
  } catch {
    doc = {};
  }

  const servers =
    doc.mcpServers && typeof doc.mcpServers === 'object' && !Array.isArray(doc.mcpServers)
      ? ({ ...(doc.mcpServers as Record<string, unknown>) })
      : {};

  const serialized: Record<string, unknown> =
    entry.transport === 'http'
      ? {
          type: 'http',
          url: (entry.url ?? '').trim(),
          ...(entry.headers && Object.keys(entry.headers).length > 0 ? { headers: entry.headers } : {}),
        }
      : {
          type: 'stdio',
          command: (entry.command ?? '').trim(),
          args: Array.isArray(entry.args) ? entry.args : [],
          ...(entry.env && Object.keys(entry.env).length > 0 ? { env: entry.env } : {}),
          ...(entry.cwd && entry.cwd !== workspaceRoot ? { cwd: entry.cwd } : {}),
        };

  if (entry.disabled) {
    serialized.disabled = true;
  }
  if (entry.toolPermissions && entry.toolPermissions !== 'auto-allow') {
    serialized.toolPermissions = entry.toolPermissions;
  }
  if (entry.agentScope && entry.agentScope.length > 0) {
    serialized.agentScope = entry.agentScope;
  }

  servers[name] = serialized;
  doc.mcpServers = servers;

  await fs.writeFile(mcpJsonPath, JSON.stringify(doc, null, 2) + '\n', 'utf-8');
  return loadAllMcpServerConfigs(workspaceRoot, { interpolate: false });
}

export async function deleteMcpServerConfig(
  workspaceRoot: string,
  serverName: string
): Promise<{ deleted: boolean; servers: McpServerConfigEntry[] }> {
  const name = serverName.trim();
  const mcpJsonPath = path.join(workspaceRoot, '.mcp.json');
  let deleted = false;
  try {
    const raw = await fs.readFile(mcpJsonPath, 'utf-8');
    const doc = JSON.parse(raw) as Record<string, unknown>;
    if (doc.mcpServers && typeof doc.mcpServers === 'object' && !Array.isArray(doc.mcpServers)) {
      const servers = doc.mcpServers as Record<string, unknown>;
      if (name in servers) {
        delete servers[name];
        deleted = true;
        await fs.writeFile(mcpJsonPath, JSON.stringify(doc, null, 2) + '\n', 'utf-8');
      }
    }
  } catch {
    // ignore if .mcp.json does not exist
  }
  const servers = await loadAllMcpServerConfigs(workspaceRoot, { interpolate: false });
  return { deleted, servers };
}

export async function testMcpServerConnection(
  workspaceRoot: string,
  target: string | McpServerConfigEntry,
  options?: { sandbox?: CopilotSandboxConfig; fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<{ ok: boolean; toolCount: number; tools: string[]; error?: string }> {
  let entry: McpServerConfigEntry | undefined;
  if (typeof target === 'string') {
    const all = await loadAllMcpServerConfigs(workspaceRoot, { interpolate: true });
    entry = all.find((s) => s.name === target);
    if (!entry) {
      return { ok: false, toolCount: 0, tools: [], error: `MCP server "${target}" not found.` };
    }
  } else {
    const interpRecord = (rec?: Record<string, string>) => {
      if (!rec) return undefined;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(rec)) {
        out[k] = interpolateConfigString(v, workspaceRoot);
      }
      return out;
    };
    entry = {
      ...target,
      url: target.url ? interpolateConfigString(target.url, workspaceRoot) : undefined,
      headers: interpRecord(target.headers),
      command: target.command ? interpolateConfigString(target.command, workspaceRoot) : undefined,
      args: target.args?.map((a) => interpolateConfigString(a, workspaceRoot)),
      env: interpRecord(target.env),
      cwd: target.cwd ? interpolateConfigString(target.cwd, workspaceRoot) : undefined,
    };
  }

  const timeoutMs = options?.timeoutMs ?? 8000;
  const fetchFn = options?.fetchImpl ?? fetch;

  if (entry.transport === 'http') {
    if (!entry.url) {
      return { ok: false, toolCount: 0, tools: [], error: 'Missing HTTP URL.' };
    }
    if (!isHttpHostPermittedBySandbox(entry.url, options?.sandbox)) {
      return {
        ok: false,
        toolCount: 0,
        tools: [],
        error: `Host blocked by sandbox allowedHosts policy: ${entry.url}`,
      };
    }
    const conn = new StreamableHttpMcpConnection(
      entry.name,
      entry.url,
      entry.headers ?? {},
      fetchFn,
      timeoutMs
    );
    try {
      const remoteTools = await conn.listTools();
      return {
        ok: true,
        toolCount: remoteTools.length,
        tools: remoteTools.map((t) => t.name),
      };
    } catch (err: unknown) {
      return {
        ok: false,
        toolCount: 0,
        tools: [],
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      await conn.close().catch(() => {});
    }
  }

  if (!entry.command) {
    return { ok: false, toolCount: 0, tools: [], error: 'Missing stdio command.' };
  }
  const conn = new StdioMcpConnection(entry.name, entry, timeoutMs);
  try {
    const remoteTools = await conn.listTools();
    return {
      ok: true,
      toolCount: remoteTools.length,
      tools: remoteTools.map((t) => t.name),
    };
  } catch (err: unknown) {
    return {
      ok: false,
      toolCount: 0,
      tools: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await conn.close().catch(() => {});
  }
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

export interface McpToolApprovalRequest {
  serverName: string;
  toolName: string;
  args: Record<string, unknown>;
}

export type McpToolApprovalCallback = (info: McpToolApprovalRequest) => Promise<boolean>;

export interface McpServerConnectionDiagnostic {
  name: string;
  transport: 'stdio' | 'http';
  connected: boolean;
  toolCount: number;
  durationMs: number;
  error?: string;
}

export interface McpClientManagerOptions {
  sandbox?: CopilotSandboxConfig;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  serversOverride?: McpServerConfigEntry[];
  onRequireApproval?: McpToolApprovalCallback;
  allowUnattendedApproval?: boolean;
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

const BUILTIN_RESTRICTED_MCP_SERVERS = new Set(['salesforce', 'salesforce-ai-atlas']);

/**
 * Determines whether a discovered MCP tool is permitted for a given SDD role.
 * Built-in Salesforce MCP servers remain strictly bounded by `ROLE_POLICIES`,
 * while user-configured custom MCP servers respect `agentScope` (with
 * `deploy-manager` isolated by default).
 */
export function isMcpToolAllowedForRole(
  toolName: string,
  serverName: string,
  role: SddRole,
  agentScope?: SddRole[]
): boolean {
  if (agentScope && agentScope.length > 0 && !agentScope.includes(role)) {
    return false;
  }
  const allowedPatterns = ROLE_POLICIES[role]?.allowedTools ?? [];
  if (isToolAllowed(toolName, allowedPatterns)) {
    return true;
  }
  const normalizedServer = sanitizeMcpNameSegment(serverName);
  if (BUILTIN_RESTRICTED_MCP_SERVERS.has(normalizedServer)) {
    return false;
  }
  return role !== 'deploy-manager';
}

/**
 * Manages outbound MCP connections (`stdio` and Streamable HTTP) configured via
 * `.mcp.json` and `.vscode/mcp.json`, exposing discovered tools as namespaced `mcp_<server>_<tool>`
 * `ToolDefinition`s filtered by `agentPolicies.ts`, `agentScope`, and sandbox settings.
 */
export class McpClientManager {
  private readonly connections: McpTransportConnection[] = [];
  private readonly diagnostics = new Map<string, McpServerConnectionDiagnostic>();
  private discoveredTools: ToolDefinition[] = [];
  private discoveredToolEntries: Array<{
    tool: ToolDefinition;
    serverName: string;
    remoteToolName: string;
    toolPermissions: McpToolPermissionMode;
    conn: McpTransportConnection;
    agentScope?: SddRole[];
  }> = [];
  private started = false;

  constructor(
    private readonly workspaceRoot: string,
    private readonly options?: McpClientManagerOptions
  ) {}

  private buildToolExecutor(
    serverName: string,
    remoteToolName: string,
    toolPermissions: McpToolPermissionMode,
    conn: McpTransportConnection,
    overrideOptions?: { onRequireApproval?: McpToolApprovalCallback; allowUnattendedApproval?: boolean }
  ): (args: unknown) => Promise<unknown> {
    const approvalCallback = overrideOptions?.onRequireApproval ?? this.options?.onRequireApproval;
    const allowUnattended =
      overrideOptions?.allowUnattendedApproval ?? this.options?.allowUnattendedApproval ?? false;

    return async (args: unknown) => {
      if (toolPermissions === 'require-approval') {
        const normalizedArgs =
          args && typeof args === 'object' && !Array.isArray(args)
            ? (args as Record<string, unknown>)
            : {};
        if (approvalCallback) {
          const approved = await approvalCallback({
            serverName,
            toolName: remoteToolName,
            args: normalizedArgs,
          });
          if (!approved) {
            throw new Error(
              `MCP tool "${remoteToolName}" on server "${serverName}" was denied by approval policy.`
            );
          }
        } else if (!allowUnattended) {
          throw new Error(
            `MCP tool "${remoteToolName}" on server "${serverName}" requires explicit approval (toolPermissions: "require-approval"), but no approval callback is configured.`
          );
        }
      }
      return conn.callTool(remoteToolName, args);
    };
  }

  private async connectSingleServer(
    cfg: McpServerConfigEntry,
    timeoutMs: number,
    fetchFn: typeof fetch
  ): Promise<{
    diagnostic: McpServerConnectionDiagnostic;
    conn?: McpTransportConnection;
    entries: Array<{
      tool: ToolDefinition;
      serverName: string;
      remoteToolName: string;
      toolPermissions: McpToolPermissionMode;
      conn: McpTransportConnection;
      agentScope?: SddRole[];
    }>;
  }> {
    const startedAt = Date.now();
    const toolPermissions: McpToolPermissionMode = cfg.toolPermissions ?? 'auto-allow';

    if (cfg.transport === 'http') {
      if (!cfg.url) {
        return {
          diagnostic: {
            name: cfg.name,
            transport: 'http',
            connected: false,
            toolCount: 0,
            durationMs: Date.now() - startedAt,
            error: 'Missing HTTP URL.',
          },
          entries: [],
        };
      }
      if (!isHttpHostPermittedBySandbox(cfg.url, this.options?.sandbox)) {
        return {
          diagnostic: {
            name: cfg.name,
            transport: 'http',
            connected: false,
            toolCount: 0,
            durationMs: Date.now() - startedAt,
            error: `Host blocked by sandbox allowedHosts policy: ${cfg.url}`,
          },
          entries: [],
        };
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
        const entries = remoteTools.map((rt) => {
          const namespaced = `mcp_${sanitizeMcpNameSegment(cfg.name)}_${sanitizeMcpNameSegment(rt.name)}`;
          const tool: ToolDefinition = {
            name: namespaced,
            description: rt.description
              ? `[MCP:${cfg.name}] ${rt.description}`
              : `[MCP:${cfg.name}] Invoke ${rt.name}`,
            inputSchema:
              rt.inputSchema && typeof rt.inputSchema === 'object'
                ? rt.inputSchema
                : { type: 'object', properties: {} },
            execute: this.buildToolExecutor(cfg.name, rt.name, toolPermissions, conn),
          };
          return {
            tool,
            serverName: cfg.name,
            remoteToolName: rt.name,
            toolPermissions,
            conn,
            agentScope: cfg.agentScope,
          };
        });
        return {
          diagnostic: {
            name: cfg.name,
            transport: 'http',
            connected: true,
            toolCount: remoteTools.length,
            durationMs: Date.now() - startedAt,
          },
          conn,
          entries,
        };
      } catch (err: unknown) {
        await conn.close().catch(() => {});
        return {
          diagnostic: {
            name: cfg.name,
            transport: 'http',
            connected: false,
            toolCount: 0,
            durationMs: Date.now() - startedAt,
            error: err instanceof Error ? err.message : String(err),
          },
          entries: [],
        };
      }
    }

    if (!cfg.command) {
      return {
        diagnostic: {
          name: cfg.name,
          transport: 'stdio',
          connected: false,
          toolCount: 0,
          durationMs: Date.now() - startedAt,
          error: 'Missing stdio command.',
        },
        entries: [],
      };
    }

    const conn = new StdioMcpConnection(cfg.name, cfg, timeoutMs);
    try {
      const remoteTools = await conn.listTools();
      const entries = remoteTools.map((rt) => {
        const namespaced = `mcp_${sanitizeMcpNameSegment(cfg.name)}_${sanitizeMcpNameSegment(rt.name)}`;
        const tool: ToolDefinition = {
          name: namespaced,
          description: rt.description
            ? `[MCP:${cfg.name}] ${rt.description}`
            : `[MCP:${cfg.name}] Invoke ${rt.name}`,
          inputSchema:
            rt.inputSchema && typeof rt.inputSchema === 'object'
              ? rt.inputSchema
              : { type: 'object', properties: {} },
          execute: this.buildToolExecutor(cfg.name, rt.name, toolPermissions, conn),
        };
        return {
          tool,
          serverName: cfg.name,
          remoteToolName: rt.name,
          toolPermissions,
          conn,
          agentScope: cfg.agentScope,
        };
      });
      return {
        diagnostic: {
          name: cfg.name,
          transport: 'stdio',
          connected: true,
          toolCount: remoteTools.length,
          durationMs: Date.now() - startedAt,
        },
        conn,
        entries,
      };
    } catch (err: unknown) {
      await conn.close().catch(() => {});
      return {
        diagnostic: {
          name: cfg.name,
          transport: 'stdio',
          connected: false,
          toolCount: 0,
          durationMs: Date.now() - startedAt,
          error: err instanceof Error ? err.message : String(err),
        },
        entries: [],
      };
    }
  }

  async start(): Promise<ToolDefinition[]> {
    if (this.started) {
      return this.discoveredTools;
    }
    this.started = true;

    const configs = this.options?.serversOverride ?? (await loadMcpServerConfigs(this.workspaceRoot));
    const enabledConfigs = configs.filter((cfg) => !cfg.disabled);
    const timeoutMs = this.options?.timeoutMs ?? 15_000;
    const fetchFn = this.options?.fetchImpl ?? fetch;

    const settled = await Promise.allSettled(
      enabledConfigs.map((cfg) => this.connectSingleServer(cfg, timeoutMs, fetchFn))
    );

    const tools: ToolDefinition[] = [];
    const entries: typeof this.discoveredToolEntries = [];

    for (let i = 0; i < settled.length; i++) {
      const cfg = enabledConfigs[i];
      const outcome = settled[i];
      if (outcome.status === 'fulfilled') {
        const { diagnostic, conn, entries: serverEntries } = outcome.value;
        this.diagnostics.set(cfg.name, diagnostic);
        if (conn) {
          this.connections.push(conn);
        }
        for (const entry of serverEntries) {
          tools.push(entry.tool);
          entries.push(entry);
        }
      } else {
        this.diagnostics.set(cfg.name, {
          name: cfg.name,
          transport: cfg.transport,
          connected: false,
          toolCount: 0,
          durationMs: 0,
          error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
        });
      }
    }

    this.discoveredTools = tools;
    this.discoveredToolEntries = entries;
    return tools;
  }

  getConnectionDiagnostics(): McpServerConnectionDiagnostic[] {
    return Array.from(this.diagnostics.values());
  }

  getTools(role?: SddRole): ToolDefinition[] {
    if (!role) {
      return [...this.discoveredTools];
    }
    return this.discoveredToolEntries
      .filter((entry) =>
        isMcpToolAllowedForRole(entry.tool.name, entry.serverName, role, entry.agentScope)
      )
      .map((entry) => entry.tool);
  }

  getToolsForRole(
    role: SddRole,
    options?: { onRequireApproval?: McpToolApprovalCallback; allowUnattendedApproval?: boolean }
  ): ToolDefinition[] {
    return this.discoveredToolEntries
      .filter((entry) =>
        isMcpToolAllowedForRole(entry.tool.name, entry.serverName, role, entry.agentScope)
      )
      .map((entry) => {
        if (!options?.onRequireApproval && options?.allowUnattendedApproval === undefined) {
          return entry.tool;
        }
        return {
          ...entry.tool,
          execute: this.buildToolExecutor(
            entry.serverName,
            entry.remoteToolName,
            entry.toolPermissions,
            entry.conn,
            options
          ),
        };
      });
  }

  async close(): Promise<void> {
    const conns = [...this.connections];
    this.connections.length = 0;
    await Promise.all(conns.map((c) => c.close().catch(() => {})));
  }
}
