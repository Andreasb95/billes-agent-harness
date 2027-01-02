import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export const DEFAULT_MAX_INLINE_TOOL_RESULT_CHARS = 8_000;
export const DEFAULT_SCRATCHPAD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const HEAD_SLICE_CHARS = 4_000;
const TAIL_SLICE_CHARS = 2_000;
const MAX_JSON_SUMMARY_ITEMS = 5;

export interface OffloadToolResultOptions {
  workspaceRoot?: string;
  sessionOrPackageId?: string;
  toolCallId: string;
  toolName?: string;
  maxInlineChars?: number;
}

export interface OffloadedToolResult {
  text: string;
  offloaded: boolean;
  scratchRelativePath?: string;
  totalChars: number;
  totalLines: number;
}

export interface PruneScratchpadResult {
  removedDirs: number;
  freedBytes: number;
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function truncateString(val: string, maxLen: number): string {
  if (val.length <= maxLen) {
    return val;
  }
  return `${val.slice(0, maxLen)}... [truncated ${val.length - maxLen} chars]`;
}

function compactValue(val: unknown, maxStringLen = 300, depth = 0): unknown {
  if (val === null || val === undefined || typeof val === 'boolean' || typeof val === 'number') {
    return val;
  }
  if (typeof val === 'string') {
    return truncateString(val, maxStringLen);
  }
  if (depth >= 2) {
    if (Array.isArray(val)) return `[Array(${val.length})]`;
    if (typeof val === 'object') return `[Object(${Object.keys(val as Record<string, unknown>).length} keys)]`;
    return String(val);
  }
  if (Array.isArray(val)) {
    return val.slice(0, MAX_JSON_SUMMARY_ITEMS).map((item) => compactValue(item, maxStringLen, depth + 1));
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(val as Record<string, unknown>).slice(0, 15);
    for (const [k, v] of entries) {
      out[k] = compactValue(v, maxStringLen, depth + 1);
    }
    return out;
  }
  return String(val);
}

/**
 * Extracts a compact structural summary from an oversized JSON payload (such as `sf_cli` JSON output)
 * before falling back to raw head/tail slicing.
 */
export function extractJsonStructuralSummary(rawText: string, maxChars: number): string | undefined {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }

  let summaryObj: Record<string, unknown>;
  if (Array.isArray(parsed)) {
    summaryObj = {
      type: 'array',
      length: parsed.length,
      firstItems: parsed.slice(0, 3).map((item) => compactValue(item, 240, 1)),
    };
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const topKeys = Object.keys(obj);
    summaryObj = {
      topLevelKeys: topKeys.slice(0, 30),
      ...(topKeys.length > 30 ? { totalTopLevelKeys: topKeys.length } : {}),
    };

    if (typeof obj.status === 'number' || typeof obj.status === 'string') {
      summaryObj.status = obj.status;
    }
    if (typeof obj.name === 'string') {
      summaryObj.name = truncateString(obj.name, 200);
    }
    if (typeof obj.message === 'string') {
      summaryObj.message = truncateString(obj.message, 500);
    }
    if (Array.isArray(obj.warnings) && obj.warnings.length > 0) {
      summaryObj.warnings = obj.warnings.slice(0, MAX_JSON_SUMMARY_ITEMS).map((w) => compactValue(w, 200, 1));
    }

    if (obj.result && typeof obj.result === 'object' && !Array.isArray(obj.result)) {
      const res = obj.result as Record<string, unknown>;
      const resultSummary: Record<string, unknown> = {
        keys: Object.keys(res).slice(0, 30),
      };

      const scalarFields = [
        'success',
        'status',
        'done',
        'id',
        'numberComponentsTotal',
        'numberComponentsDeployed',
        'numberComponentErrors',
        'numberTestsTotal',
        'numberTestsCompleted',
        'numberTestErrors',
        'totalSize',
      ] as const;
      for (const field of scalarFields) {
        if (res[field] !== undefined) {
          resultSummary[field] = res[field];
        }
      }

      if (res.summary !== undefined) {
        resultSummary.summary = compactValue(res.summary, 300, 0);
      }

      if (res.details && typeof res.details === 'object' && !Array.isArray(res.details)) {
        const details = res.details as Record<string, unknown>;
        const rawFailures = details.componentFailures;
        if (rawFailures !== undefined) {
          const failureList = Array.isArray(rawFailures) ? rawFailures : [rawFailures];
          resultSummary.componentFailureCount = failureList.length;
          resultSummary.componentFailures = failureList
            .slice(0, MAX_JSON_SUMMARY_ITEMS)
            .map((item) => compactValue(item, 300, 1));
        }
        const runTestResult = details.runTestResult as Record<string, unknown> | undefined;
        if (runTestResult && typeof runTestResult === 'object' && runTestResult.failures !== undefined) {
          const testFailures = Array.isArray(runTestResult.failures)
            ? runTestResult.failures
            : [runTestResult.failures];
          resultSummary.testFailureCount = testFailures.length;
          resultSummary.testFailures = testFailures
            .slice(0, MAX_JSON_SUMMARY_ITEMS)
            .map((item) => compactValue(item, 300, 1));
        }
      }

      if (Array.isArray(res.records)) {
        resultSummary.recordCount = res.records.length;
        resultSummary.firstRecords = res.records.slice(0, 3).map((rec) => compactValue(rec, 200, 1));
      }

      summaryObj.result = resultSummary;
    }
  } else {
    return undefined;
  }

  const serialized = JSON.stringify(summaryObj, null, 2);
  return serialized.length <= maxChars ? serialized : truncateString(serialized, maxChars);
}

async function computeDirectoryBytes(dirPath: string): Promise<number> {
  let bytes = 0;
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      try {
        if (entry.isDirectory()) {
          bytes += await computeDirectoryBytes(fullPath);
        } else if (entry.isFile()) {
          const stat = await fs.stat(fullPath);
          bytes += stat.size;
        }
      } catch {
        // Ignore individual entry stat errors
      }
    }
  } catch {
    // Ignore unreadable directories
  }
  return bytes;
}

/**
 * Removes stale session directories under `.harness/scratch/` older than `maxAgeMs`
 * (default 24 hours), safely ignoring filesystem errors.
 */
export async function pruneOldScratchpadSessions(
  workspaceRoot: string,
  maxAgeMs = DEFAULT_SCRATCHPAD_MAX_AGE_MS
): Promise<PruneScratchpadResult> {
  const scratchRoot = path.resolve(workspaceRoot, '.harness', 'scratch');
  const cutoffMs = Date.now() - Math.max(0, maxAgeMs);
  let removedDirs = 0;
  let freedBytes = 0;

  let entries;
  try {
    entries = await fs.readdir(scratchRoot, { withFileTypes: true });
  } catch {
    return { removedDirs: 0, freedBytes: 0 };
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dirPath = path.join(scratchRoot, entry.name);
    try {
      const stat = await fs.stat(dirPath);
      if (stat.mtimeMs < cutoffMs) {
        const bytes = await computeDirectoryBytes(dirPath);
        await fs.rm(dirPath, { recursive: true, force: true });
        removedDirs += 1;
        freedBytes += bytes;
      }
    } catch {
      // Safely ignore errors on individual session directories
    }
  }

  return { removedDirs, freedBytes };
}

/**
 * Deterministically offloads oversized tool outputs to `.harness/scratch/<sessionOrPackageId>/<toolCallId>.txt`
 * while returning a structure-aware JSON summary (for valid JSON payloads) or an append-only head/tail summary
 * with a line-range read pointer to keep the KV-cache clean.
 */
export async function maybeOffloadToolResult(
  rawText: string,
  options: OffloadToolResultOptions
): Promise<OffloadedToolResult> {
  const maxInline = Math.max(1_000, options.maxInlineChars ?? DEFAULT_MAX_INLINE_TOOL_RESULT_CHARS);
  const totalChars = rawText.length;
  const lines = rawText.split(/\r?\n/);
  const totalLines = lines.length;

  if (totalChars <= maxInline) {
    return {
      text: rawText,
      offloaded: false,
      totalChars,
      totalLines,
    };
  }

  const scopeSeg = sanitizeSegment(options.sessionOrPackageId ?? 'default', 'default');
  const callSeg = sanitizeSegment(options.toolCallId, 'call');
  const scratchRel = `.harness/scratch/${scopeSeg}/${callSeg}.txt`;

  let persisted = false;
  if (options.workspaceRoot) {
    try {
      const fullPath = path.resolve(options.workspaceRoot, scratchRel);
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, rawText, 'utf-8');
      persisted = true;
    } catch {
      persisted = false;
    }
  }

  const jsonSummaryBudget = Math.min(HEAD_SLICE_CHARS + TAIL_SLICE_CHARS, Math.floor(maxInline * 0.75));
  const jsonSummary = extractJsonStructuralSummary(rawText, jsonSummaryBudget);
  if (jsonSummary) {
    const pointerNotice = persisted
      ? `[OFF-CONTEXT SCRATCHPAD: Full JSON output (${totalChars} chars, ${totalLines} lines) saved to "${scratchRel}". Structural summary below. Call read_project_file(filePath="${scratchRel}", startLine=..., endLine=...) to inspect full details.]`
      : `[LARGE JSON TOOL OUTPUT SUMMARIZED: ${totalChars} chars (${totalLines} lines). Structural summary below.]`;
    return {
      text: `${pointerNotice}\n\n${jsonSummary}`,
      offloaded: persisted,
      ...(persisted ? { scratchRelativePath: scratchRel } : {}),
      totalChars,
      totalLines,
    };
  }

  const headBudget = Math.min(HEAD_SLICE_CHARS, Math.floor(maxInline * 0.55));
  const tailBudget = Math.min(TAIL_SLICE_CHARS, Math.floor(maxInline * 0.25));
  const head = rawText.slice(0, headBudget);
  const tail = rawText.slice(-tailBudget);

  const omittedChars = Math.max(0, totalChars - head.length - tail.length);
  const pointerNotice = persisted
    ? `[OFF-CONTEXT SCRATCHPAD: Full output (${totalChars} chars, ${totalLines} lines) saved to "${scratchRel}". Omitted ${omittedChars} middle chars. Call read_project_file(filePath="${scratchRel}", startLine=..., endLine=...) to inspect specific lines.]`
    : `[LARGE TOOL OUTPUT TRUNCATED: ${totalChars} chars (${totalLines} lines); omitted ${omittedChars} middle chars.]`;

  return {
    text: `${head}\n\n... ${pointerNotice} ...\n\n${tail}`,
    offloaded: persisted,
    ...(persisted ? { scratchRelativePath: scratchRel } : {}),
    totalChars,
    totalLines,
  };
}
