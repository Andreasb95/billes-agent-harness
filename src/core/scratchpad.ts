import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export const DEFAULT_MAX_INLINE_TOOL_RESULT_CHARS = 12_000;
const HEAD_SLICE_CHARS = 4_000;
const TAIL_SLICE_CHARS = 2_000;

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

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

/**
 * Deterministically offloads oversized tool outputs to `.harness/scratch/<sessionOrPackageId>/<toolCallId>.txt`
 * while returning an append-only head/tail summary with a line-range read pointer to keep the KV-cache clean.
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

  const headBudget = Math.min(HEAD_SLICE_CHARS, Math.floor(maxInline * 0.55));
  const tailBudget = Math.min(TAIL_SLICE_CHARS, Math.floor(maxInline * 0.25));
  const head = rawText.slice(0, headBudget);
  const tail = rawText.slice(-tailBudget);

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
