import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execLocalCommand } from './processRunner';

export interface FormatChangedFilesOptions {
  autoFormat?: boolean;
  maxLineLength?: number;
}

export interface FormatChangedFilesResult {
  formattedFiles: string[];
  method: 'prettier' | 'builtin' | 'skipped';
}

const PRETTIER_EXTENSIONS = new Set(['.cls', '.trigger', '.js', '.ts', '.html', '.css']);
const APEX_EXTENSIONS = new Set(['.cls', '.trigger']);

/**
 * Collapses multiline method parameter and argument lists `( ... )` in Apex code onto
 * a single line whenever the resulting line fits within `maxLineLength` and contains
 * no comments, braces, semicolons, or SOQL/SOSL queries.
 */
export function collapseMultilineApexParameterLists(content: string, maxLineLength = 120): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const normalized = eol === '\r\n' ? content.replace(/\r\n/g, '\n') : content;
  const n = normalized.length;

  const out: string[] = [];
  let i = 0;

  while (i < n) {
    const ch = normalized[i];

    // Skip single-quoted Apex string literals verbatim
    if (ch === "'") {
      const start = i;
      i++;
      while (i < n) {
        if (normalized[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (normalized[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      out.push(normalized.slice(start, i));
      continue;
    }

    // Skip line comments verbatim
    if (ch === '/' && normalized[i + 1] === '/') {
      const start = i;
      const nl = normalized.indexOf('\n', i);
      i = nl === -1 ? n : nl + 1;
      out.push(normalized.slice(start, i));
      continue;
    }

    // Skip block comments verbatim
    if (ch === '/' && normalized[i + 1] === '*') {
      const start = i;
      const close = normalized.indexOf('*/', i + 2);
      i = close === -1 ? n : close + 2;
      out.push(normalized.slice(start, i));
      continue;
    }

    if (ch === '(') {
      const matchEnd = findMatchingParen(normalized, i);
      if (matchEnd !== -1) {
        const inner = normalized.slice(i + 1, matchEnd);
        if (inner.includes('\n') && isSafeToCollapseParenContent(inner)) {
          const collapsedInner = collapseParenInner(inner);
          // Determine the current output line length before '(' and trailing text on the closing line
          const currentOut = out.join('');
          const lastNl = currentOut.lastIndexOf('\n');
          const prefixLen = lastNl === -1 ? currentOut.length : currentOut.length - lastNl - 1;
          const nextNl = normalized.indexOf('\n', matchEnd + 1);
          const suffixLen = (nextNl === -1 ? n : nextNl) - (matchEnd + 1);
          const candidateLineLen = prefixLen + 1 + collapsedInner.length + 1 + suffixLen;

          if (candidateLineLen <= maxLineLength) {
            out.push('(', collapsedInner, ')');
            i = matchEnd + 1;
            continue;
          }
        }
      }
    }

    out.push(ch);
    i++;
  }

  const result = out.join('');
  return eol === '\r\n' ? result.replace(/\n/g, '\r\n') : result;
}

function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  let i = openIdx;
  const n = text.length;

  while (i < n) {
    const ch = text[i];
    if (ch === "'") {
      i++;
      while (i < n) {
        if (text[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (text[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      i = close === -1 ? n : close + 2;
      continue;
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }

  return -1;
}

function isSafeToCollapseParenContent(inner: string): boolean {
  let i = 0;
  const n = inner.length;
  while (i < n) {
    const ch = inner[i];
    if (ch === "'") {
      i++;
      while (i < n) {
        if (inner[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (inner[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '/' && (inner[i + 1] === '/' || inner[i + 1] === '*')) {
      return false;
    }
    if (ch === '{' || ch === '}' || ch === ';') {
      return false;
    }
    if (ch === '[') {
      const rest = inner.slice(i + 1);
      if (/^\s*(?:SELECT|FIND)\b/i.test(rest)) {
        return false;
      }
    }
    i++;
  }
  return true;
}

function collapseParenInner(inner: string): string {
  // Collapse whitespace around newlines while preserving string literals verbatim
  const parts: string[] = [];
  let i = 0;
  const n = inner.length;

  while (i < n) {
    const ch = inner[i];
    if (ch === "'") {
      const start = i;
      i++;
      while (i < n) {
        if (inner[i] === '\\' && i + 1 < n) {
          i += 2;
          continue;
        }
        if (inner[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      parts.push(inner.slice(start, i));
      continue;
    }
    if (ch === '\n' || ch === '\r' || ch === ' ' || ch === '\t') {
      while (i < n && (inner[i] === '\n' || inner[i] === '\r' || inner[i] === ' ' || inner[i] === '\t')) {
        i++;
      }
      parts.push(' ');
      continue;
    }
    parts.push(ch);
    i++;
  }

  return parts.join('').trim();
}

async function resolveLocalPrettierBin(workspaceRoot: string): Promise<string | undefined> {
  const binName = process.platform === 'win32' ? 'prettier.cmd' : 'prettier';
  const candidate = path.join(workspaceRoot, 'node_modules', '.bin', binName);
  try {
    const st = await fs.stat(candidate);
    if (st.isFile()) {
      return candidate;
    }
  } catch {
    // Not present locally
  }
  return undefined;
}

/**
 * Formats changed files in the workspace using local Prettier (if installed in the target repo)
 * or falls back to the built-in safe Apex parameter-list formatter.
 */
export async function formatChangedFiles(
  workspaceRoot: string,
  filePaths: string[],
  options?: FormatChangedFilesOptions
): Promise<FormatChangedFilesResult> {
  if (options?.autoFormat === false || filePaths.length === 0) {
    return { formattedFiles: [], method: 'skipped' };
  }

  const maxLineLength = options?.maxLineLength ?? 120;
  const resolvedRoot = path.resolve(workspaceRoot);
  const existingTargets: Array<{ rel: string; full: string; ext: string }> = [];
  const seen = new Set<string>();

  for (const rawPath of filePaths) {
    const cleanRel = rawPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.includes('..') || path.isAbsolute(rawPath) || seen.has(cleanRel)) {
      continue;
    }
    seen.add(cleanRel);
    const ext = path.extname(cleanRel).toLowerCase();
    if (!PRETTIER_EXTENSIONS.has(ext)) {
      continue;
    }
    const full = path.resolve(resolvedRoot, cleanRel);
    if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) {
      continue;
    }
    try {
      const st = await fs.stat(full);
      if (st.isFile()) {
        existingTargets.push({ rel: cleanRel, full, ext });
      }
    } catch {
      // Ignore deleted or non-existent files
    }
  }

  if (existingTargets.length === 0) {
    return { formattedFiles: [], method: 'skipped' };
  }

  const prettierBin = await resolveLocalPrettierBin(resolvedRoot);
  if (prettierBin) {
    const res = await execLocalCommand(
      prettierBin,
      ['--write', '--ignore-unknown', ...existingTargets.map((t) => t.rel)],
      resolvedRoot,
      30_000
    ).catch(() => undefined);

    if (res && res.exitCode === 0) {
      return {
        formattedFiles: existingTargets.map((t) => t.rel),
        method: 'prettier',
      };
    }
  }

  const formattedFiles: string[] = [];
  for (const target of existingTargets) {
    if (!APEX_EXTENSIONS.has(target.ext)) {
      continue;
    }
    try {
      const original = await fs.readFile(target.full, 'utf-8');
      const updated = collapseMultilineApexParameterLists(original, maxLineLength);
      if (updated !== original) {
        await fs.writeFile(target.full, updated, 'utf-8');
        formattedFiles.push(target.rel);
      }
    } catch {
      // Non-fatal: formatting must never break the pipeline
    }
  }

  return {
    formattedFiles,
    method: 'builtin',
  };
}
