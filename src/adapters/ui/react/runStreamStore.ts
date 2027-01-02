/**
 * Lightweight, SSR-safe streaming delta coalescer for high-frequency SSE events
 * (`markdown` text chunks and `reasoning_activity` updates).
 *
 * In browser environments, deltas are buffered and flushed once per animation
 * frame via `requestAnimationFrame`. In Node SSR / non-DOM environments where
 * `requestAnimationFrame` is unavailable, deltas flush immediately so output
 * remains deterministic with no dangling timers.
 */

export interface ReasoningDeltaEntry {
  id: string;
  role: string;
  packageId?: string;
  text: string;
  status: 'running' | 'done';
  timestamp: string;
}

export interface StreamingDeltaBatch {
  markdownChunk: string;
  reasoningEntries: ReasoningDeltaEntry[];
}

export interface RunStreamCoalescer {
  pushMarkdown: (chunk: string) => void;
  pushReasoning: (entry: ReasoningDeltaEntry) => void;
  /** Synchronously flush all buffered deltas in deterministic order. */
  flushNow: () => void;
  /** Discard any buffered deltas and cancel pending frame callbacks. */
  clear: () => void;
  /** Cancel any pending RAF callback and mark the coalescer disposed. */
  dispose: () => void;
  /** Returns true if there are buffered deltas awaiting a flush. */
  hasPending: () => boolean;
}

export function createStreamingDeltaBuffer(
  onFlush: (batch: StreamingDeltaBatch) => void
): RunStreamCoalescer {
  let markdownChunks: string[] = [];
  const reasoningById = new Map<string, ReasoningDeltaEntry>();
  let rafId: number | null = null;
  let disposed = false;

  const cancelPendingFrame = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  };

  const flushNow = () => {
    cancelPendingFrame();
    if (disposed) {
      markdownChunks = [];
      reasoningById.clear();
      return;
    }
    if (markdownChunks.length === 0 && reasoningById.size === 0) {
      return;
    }
    const markdownChunk = markdownChunks.length > 0 ? markdownChunks.join('') : '';
    const reasoningEntries = reasoningById.size > 0 ? Array.from(reasoningById.values()) : [];
    markdownChunks = [];
    reasoningById.clear();
    onFlush({ markdownChunk, reasoningEntries });
  };

  const scheduleFlush = () => {
    if (disposed) {
      return;
    }
    if (typeof requestAnimationFrame !== 'function') {
      flushNow();
      return;
    }
    if (rafId !== null) {
      return;
    }
    rafId = requestAnimationFrame(() => {
      rafId = null;
      flushNow();
    });
  };

  return {
    pushMarkdown(chunk: string) {
      if (disposed || !chunk) {
        return;
      }
      markdownChunks.push(chunk);
      scheduleFlush();
    },

    pushReasoning(entry: ReasoningDeltaEntry) {
      if (disposed) {
        return;
      }
      reasoningById.set(entry.id, entry);
      scheduleFlush();
    },

    flushNow,

    clear() {
      cancelPendingFrame();
      markdownChunks = [];
      reasoningById.clear();
    },

    dispose() {
      disposed = true;
      cancelPendingFrame();
      markdownChunks = [];
      reasoningById.clear();
    },

    hasPending() {
      return markdownChunks.length > 0 || reasoningById.size > 0;
    },
  };
}
