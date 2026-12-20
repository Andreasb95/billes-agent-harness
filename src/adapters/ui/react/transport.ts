import type { UiEvent } from '../uiEvents';

declare global {
  interface Window {
    __BILLES_HARNESS_TRANSPORT__?: 'http' | 'vscode';
    acquireVsCodeApi?: () => { postMessage: (msg: unknown) => void };
    mermaid?: {
      initialize: (cfg: Record<string, unknown>) => void;
      run: (opts: { nodes: NodeListOf<Element> | Element[] }) => Promise<void> | void;
    };
  }
}

let cachedVscodeApi: { postMessage: (msg: unknown) => void } | null = null;

export function getTransport(): 'http' | 'vscode' {
  return typeof window !== 'undefined' && window.__BILLES_HARNESS_TRANSPORT__ === 'vscode' ? 'vscode' : 'http';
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

export async function sendToHost(action: string, payload: Record<string, unknown> = {}): Promise<unknown> {
  if (getTransport() === 'vscode') {
    getVscodeApi()?.postMessage({ action, ...payload });
    return undefined;
  }
  const res = await fetch(`/api/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json().catch(() => undefined);
}

export async function fetchFromHost<T = unknown>(
  endpoint: string,
  init?: RequestInit
): Promise<T | undefined> {
  if (getTransport() === 'vscode') {
    return undefined;
  }
  const res = await fetch(endpoint, init);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error(err?.error || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export function subscribeHostEvents(onEvent: (ev: UiEvent | Record<string, unknown>) => void): () => void {
  if (getTransport() === 'vscode') {
    const handler = (event: MessageEvent) => {
      if (event.data) onEvent(event.data as UiEvent);
    };
    window.addEventListener('message', handler);
    getVscodeApi()?.postMessage({ action: 'ready' });
    return () => window.removeEventListener('message', handler);
  }

  let closed = false;
  fetch('/api/context')
    .then((r) => r.json())
    .then((ctx) => {
      if (!closed) onEvent({ type: 'context', ...ctx });
    })
    .catch(() => {});

  const es = new EventSource('/api/events');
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
