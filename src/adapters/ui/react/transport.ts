import type { UiEvent } from '../uiEvents';

declare global {
  interface Window {
    __BILLES_HARNESS_TRANSPORT__?: 'http' | 'vscode';
    __BILLES_HARNESS_TOKEN__?: string;
    acquireVsCodeApi?: () => { postMessage: (msg: unknown) => void };
    mermaid?: {
      initialize: (cfg: Record<string, unknown>) => void;
      run: (opts: { nodes: NodeListOf<Element> | Element[] }) => Promise<void> | void;
    };
  }
}

export interface HostHttpError extends Error {
  status?: number;
  issues?: unknown[];
  body?: unknown;
}

interface PendingRpcEntry {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let cachedVscodeApi: { postMessage: (msg: unknown) => void } | null = null;
let rpcSeq = 0;
let rpcListenerInstalled = false;
const pendingRpc = new Map<string, PendingRpcEntry>();

export function getTransport(): 'http' | 'vscode' {
  return typeof window !== 'undefined' && window.__BILLES_HARNESS_TRANSPORT__ === 'vscode' ? 'vscode' : 'http';
}

export function getAuthToken(): string | undefined {
  if (typeof window !== 'undefined' && typeof window.__BILLES_HARNESS_TOKEN__ === 'string' && window.__BILLES_HARNESS_TOKEN__) {
    return window.__BILLES_HARNESS_TOKEN__;
  }
  return undefined;
}

export function buildAuthHeaders(extra?: HeadersInit): Record<string, string> {
  const headers: Record<string, string> = {};
  if (extra) {
    if (extra instanceof Headers) {
      extra.forEach((v, k) => {
        headers[k] = v;
      });
    } else if (Array.isArray(extra)) {
      for (const [k, v] of extra) {
        headers[k] = v;
      }
    } else {
      Object.assign(headers, extra);
    }
  }
  const token = getAuthToken();
  if (token && !headers['X-Billes-Token'] && !headers['x-billes-token']) {
    headers['X-Billes-Token'] = token;
  }
  return headers;
}

function getVscodeApi() {
  if (cachedVscodeApi) {
    return cachedVscodeApi;
  }
  if (typeof window !== 'undefined' && typeof window.acquireVsCodeApi === 'function') {
    cachedVscodeApi = window.acquireVsCodeApi();
  }
  return cachedVscodeApi;
}

function makeRpcError(message: string, status?: number, body?: unknown): HostHttpError {
  const err = new Error(message) as HostHttpError;
  if (status !== undefined) err.status = status;
  if (body && typeof body === 'object') {
    err.body = body;
    const issues = (body as { issues?: unknown }).issues;
    if (Array.isArray(issues)) {
      err.issues = issues;
    }
  }
  return err;
}

function ensureRpcListener(): void {
  if (rpcListenerInstalled || typeof window === 'undefined') {
    return;
  }
  rpcListenerInstalled = true;
  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as
      | { type?: string; requestId?: string; status?: number; body?: unknown; error?: string }
      | undefined;
    if (!data || data.type !== 'rpc_response' || typeof data.requestId !== 'string') {
      return;
    }
    const entry = pendingRpc.get(data.requestId);
    if (!entry) {
      return;
    }
    pendingRpc.delete(data.requestId);
    clearTimeout(entry.timer);
    const status = typeof data.status === 'number' ? data.status : data.error ? 500 : 200;
    if (status >= 400 || data.error) {
      const bodyObj = data.body && typeof data.body === 'object' ? (data.body as { error?: string }) : undefined;
      entry.reject(makeRpcError(data.error || bodyObj?.error || `HTTP ${status}`, status, data.body));
      return;
    }
    entry.resolve(data.body);
  });
}

function callVscodeRpc<T = unknown>(
  message: Record<string, unknown>,
  timeoutMs: number = 120_000
): Promise<T> {
  const api = getVscodeApi();
  if (!api) {
    return Promise.reject(new Error('VS Code Webview API is unavailable.'));
  }
  ensureRpcListener();
  const requestId = `rpc-${++rpcSeq}-${Date.now()}`;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRpc.delete(requestId);
      reject(new Error(`VS Code host RPC timed out (${timeoutMs}ms).`));
    }, timeoutMs);
    pendingRpc.set(requestId, {
      resolve: (v) => resolve(v as T),
      reject,
      timer,
    });
    api.postMessage({ ...message, requestId });
  });
}

export async function sendToHost(action: string, payload: Record<string, unknown> = {}): Promise<unknown> {
  if (getTransport() === 'vscode') {
    const api = getVscodeApi();
    if (!api) return undefined;
    // Request/response style actions wait for rpc_response from extension host;
    // streaming/fire-and-forget actions post directly.
    const fireAndForget = new Set(['ready', 'start', 'cancel', 'gate', 'run_eval', 'theme']);
    if (fireAndForget.has(action)) {
      api.postMessage({ action, ...payload });
      return undefined;
    }
    return callVscodeRpc({ action, ...payload });
  }
  const res = await fetch(`/api/${action}`, {
    method: 'POST',
    headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  return res.json().catch(() => undefined);
}

export async function fetchFromHost<T = unknown>(
  endpoint: string,
  init?: RequestInit
): Promise<T | undefined> {
  if (getTransport() === 'vscode') {
    let parsedBody: unknown = undefined;
    if (typeof init?.body === 'string' && init.body.trim()) {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    } else if (init?.body !== undefined) {
      parsedBody = init.body;
    }
    return callVscodeRpc<T>({
      action: 'rpc',
      method: (init?.method ?? 'GET').toUpperCase(),
      endpoint,
      ...(parsedBody !== undefined ? { body: parsedBody } : {}),
    });
  }
  const res = await fetch(endpoint, {
    ...init,
    headers: buildAuthHeaders(init?.headers),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw makeRpcError(errBody?.error || `HTTP ${res.status}`, res.status, errBody);
  }
  return (await res.json()) as T;
}

export function subscribeHostEvents(onEvent: (ev: UiEvent | Record<string, unknown>) => void): () => void {
  if (getTransport() === 'vscode') {
    const handler = (event: MessageEvent) => {
      if (event.data && event.data.type !== 'rpc_response') {
        onEvent(event.data as UiEvent);
      }
    };
    window.addEventListener('message', handler);
    getVscodeApi()?.postMessage({ action: 'ready' });
    return () => window.removeEventListener('message', handler);
  }

  let closed = false;
  fetch('/api/context', { headers: buildAuthHeaders() })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((ctx) => {
      if (!closed) onEvent({ type: 'context', ...ctx });
    })
    .catch(() => {});

  const token = getAuthToken();
  const sseUrl = token ? `/api/events?token=${encodeURIComponent(token)}` : '/api/events';
  const es = new EventSource(sseUrl);
  es.onmessage = (m) => {
    try {
      onEvent(JSON.parse(m.data) as UiEvent);
    } catch {}
  };
  return () => {
    closed = true;
    es.close();
  };
}
