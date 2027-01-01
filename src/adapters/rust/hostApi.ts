/**
 * Host API: harness -> IDE requests over the Bridge (protocol >= 1.2).
 * The harness emits `host_request`; the IDE answers with a `host_response` command.
 * See PROTOCOL.md.
 */

export type HostMethod =
  | 'fs/read' // { path } -> { content, dirty } (buffer-aware: returns unsaved editor content)
  | 'fs/write' // { path, content } -> { ok }
  | 'diagnostics/get' // { path? } -> { diagnostics: [...] }
  | 'terminal/run' // { command, cwd?, timeoutMs? } -> { exitCode, stdout, stderr }
  | 'permission/request' // { action, detail } -> { granted }
  | 'change/propose'; // { changeId, path, hunks: DiffHunk[] } -> { accepted: string[], rejected: string[] }

export interface DiffHunk {
  id: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Unified-diff body of this hunk. */
  patch: string;
}

export interface HostRequestFrame {
  type: 'host_request';
  requestId: string;
  method: HostMethod;
  params: Record<string, unknown>;
}

export interface HostResponseCommand {
  type: 'host_response';
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export class HostApiError extends Error {}

export class HostApi {
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private seq = 0;

  constructor(
    private readonly emit: (frame: HostRequestFrame) => void,
    private readonly defaultTimeoutMs = 60_000
  ) {}

  request<T = unknown>(method: HostMethod, params: Record<string, unknown> = {}, timeoutMs = this.defaultTimeoutMs): Promise<T> {
    const requestId = `host-${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new HostApiError(`Host request ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.emit({ type: 'host_request', requestId, method, params });
    });
  }

  /** Returns true if the response matched a pending request. */
  handleResponse(res: HostResponseCommand): boolean {
    const entry = this.pending.get(res.requestId);
    if (!entry) {
      return false;
    }
    clearTimeout(entry.timer);
    this.pending.delete(res.requestId);
    if (res.ok) {
      entry.resolve(res.result);
    } else {
      entry.reject(new HostApiError(res.error ?? 'Host request failed'));
    }
    return true;
  }

  /** Rejects everything in flight (bridge closed, run cancelled). */
  cancelAll(reason = 'Host API closed'): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new HostApiError(reason));
      this.pending.delete(id);
    }
  }

  // Typed helpers
  readFile(path: string) {
    return this.request<{ content: string; dirty?: boolean }>('fs/read', { path });
  }
  writeFile(path: string, content: string) {
    return this.request<{ ok: boolean }>('fs/write', { path, content });
  }
  getDiagnostics(path?: string) {
    return this.request<{ diagnostics: unknown[] }>('diagnostics/get', path ? { path } : {});
  }
  runTerminal(command: string, cwd?: string, timeoutMs?: number) {
    return this.request<{ exitCode: number; stdout: string; stderr: string }>('terminal/run', { command, cwd, timeoutMs }, (timeoutMs ?? 60_000) + 5_000);
  }
  requestPermission(action: string, detail: string) {
    return this.request<{ granted: boolean }>('permission/request', { action, detail });
  }
  proposeChange(changeId: string, path: string, hunks: DiffHunk[]) {
    return this.request<{ accepted: string[]; rejected: string[] }>('change/propose', { changeId, path, hunks }, 10 * 60_000);
  }
}
