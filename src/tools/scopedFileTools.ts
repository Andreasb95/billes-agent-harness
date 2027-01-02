import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { ToolDefinition } from '../core/hostAdapter';
import type { IdeHostAdapter } from '../core/hostAdapter';
import { diskFileBackend, type FileBackend } from '../core/fileBackend';
import { loadSkillContent } from '../core/skillLoader';
import type { HarnessLifecycleSink } from '../core/lifecycleEvents';
import type { QuarantineStore } from '../core/quarantineStore';
import {
  DECLARATIVE_BLOCK_ERROR_MESSAGE,
  isApexTestFilePath,
  isNonTestApexPath,
  type SalesforceScope,
} from '../core/salesforceScope';
import { analyzeApexAst } from '../utils/apexAst';
import { execGit, execLocalCommand, toSchemaJson } from '../utils/processRunner';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';

export interface SharedSandboxWriteGuard {
  requireRetrieveBeforeModify: boolean;
  retrievedFiles: Set<string>;
}

export interface WritePrerequisites {
  extensions: string[];
  requiredReferences?: string[];
  requiredSkills?: string[];
  /** Satisfied when at least one of these skills has been loaded via `load_skill`. */
  requiredAnySkill?: string[];
  loadedReferences: Set<string>;
  loadedSkills: Set<string>;
}

export interface FastApplyRequest {
  filePath: string;
  existingContent: string;
  instructions: string;
  codeEdit: string;
}

/**
 * Builds a Fast Apply callback backed by the adapter's `fast` model tier.
 */
export function createFastApplyHandler(
  adapter: IdeHostAdapter,
  timeoutMs = 45_000
): (req: FastApplyRequest) => Promise<string> {
  return async ({ filePath, existingContent, instructions, codeEdit }) => {
    const systemPrompt = [
      'You are a deterministic fast-apply code merge engine.',
      'Merge the requested partial `codeEdit` (which uses `// ... existing code ...` or similar elision markers) into the existing file.',
      'Preserve ALL untouched lines, comments, formatting, and indentation verbatim.',
      'Output ONLY the complete updated file content with NO markdown code fences and NO commentary.',
    ].join('\n');

    const userPrompt = [
      `FILE: ${filePath}`,
      `INSTRUCTIONS: ${instructions}`,
      `<existing_file>\n${existingContent}\n</existing_file>`,
      `<code_edit>\n${codeEdit}\n</code_edit>`,
    ].join('\n\n');

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = adapter.signal ? AbortSignal.any([adapter.signal, timeoutSignal]) : timeoutSignal;

    return adapter.generateCompletion(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      [],
      'fast',
      { role: 'fast-apply', complexity: 'low', signal }
    );
  };
}

export interface ScopedFileToolOptions {
  allowCreateUnderPrefixes?: string[];
  /** Allow reading, creating, and modifying any workspace file (outside .git/) without SDD allowedFiles restrictions. */
  allowUnrestrictedWorkspaceWrites?: boolean;
  reservedFiles?: string[];
  createdFiles?: Set<string>;
  writtenFiles?: Set<string>;
  forbidTestClasses?: boolean;
  forbidDeprecatedTestPatterns?: boolean;
  writePrerequisites?: WritePrerequisites;
  /** Optional override for ripgrep availability in deterministic unit tests. */
  useRipgrep?: boolean;
  /** Optional Fast Apply callback backed by a fast-tier model. */
  fastApplyFn?: (req: FastApplyRequest) => Promise<string>;
  /** Line threshold above which overwriting an existing file requires overwriteExisting=true (default 60). */
  overwriteExistingLineThreshold?: number;
  /** Optional QuarantineStore hook to preserve blocked writes and emit `quarantine_triggered`. */
  quarantine?: {
    store: QuarantineStore;
    runId?: string;
    lifecycle?: HarnessLifecycleSink;
  };
  /** Pre-gate Salesforce scope classification used to block Apex test classes on declarative-only tasks. */
  salesforceScope?: SalesforceScope;
  /** File IO backend (defaults to local disk; IDE hosts route through the Host API). */
  fileBackend?: FileBackend;
  /** Disable per-session unchanged-file re-read deduplication when raw re-reads are required. */
  disableReadDedupe?: boolean;
}

const fileWriteLockQueues = new Map<string, Promise<void>>();

function normalizeLockKey(fullPath: string): string {
  const resolved = path.resolve(fullPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Lightweight per-file async write mutex.
 * Allows concurrent reads/searches and concurrent writes to *different* files in parallel,
 * while strictly serializing concurrent writes/edits targeting the *same* file in FIFO order.
 */
export async function withFileWriteLock<T>(fullPath: string, fn: () => Promise<T>): Promise<T> {
  const key = normalizeLockKey(fullPath);
  const previous = fileWriteLockQueues.get(key) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const currentGate = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const chained = previous.then(() => currentGate);
  fileWriteLockQueues.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    releaseCurrent();
    if (fileWriteLockQueues.get(key) === chained) {
      fileWriteLockQueues.delete(key);
    }
  }
}

let cachedRipgrepAvailable: boolean | undefined;

export async function isRipgrepAvailable(): Promise<boolean> {
  if (cachedRipgrepAvailable !== undefined) {
    return cachedRipgrepAvailable;
  }
  try {
    const res = await execLocalCommand('rg', ['--version'], process.cwd(), 5_000);
    cachedRipgrepAvailable = res.exitCode === 0 && /ripgrep/i.test(res.stdout);
  } catch {
    cachedRipgrepAvailable = false;
  }
  return cachedRipgrepAvailable;
}

async function searchWithRipgrep(params: {
  workspaceRoot: string;
  searchPath: string;
  query: string;
  filePattern?: string;
  isRegex: boolean;
  caseSensitive: boolean;
  maxMatches: number;
}): Promise<{ matches: Array<{ filePath: string; line: number; preview: string }>; truncated: boolean } | undefined> {
  const args: string[] = [
    '--json',
    '--max-filesize',
    '1500K',
    '-g',
    '!.git',
    '-g',
    '!node_modules',
    '-g',
    '!dist',
    '-g',
    '!.harness',
    '-g',
    '!.sfdx',
    '-g',
    '!coverage',
    '-g',
    '!package-lock.json',
    '-g',
    '!yarn.lock',
    '-g',
    '!pnpm-lock.yaml',
    '-g',
    '!*.min.js',
    '-g',
    '!*.min.css',
    '-g',
    '!*.map',
  ];
  if (!params.isRegex) {
    args.push('-F');
  }
  if (!params.caseSensitive) {
    args.push('-i');
  }
  args.push('--', params.query, params.searchPath);

  const res = await execLocalCommand('rg', args, params.workspaceRoot, 20_000);
  // ripgrep exit codes: 0 = matches found, 1 = no matches found, 2+ = error
  if (res.exitCode !== 0 && res.exitCode !== 1) {
    return undefined;
  }

  const resolvedRoot = path.resolve(params.workspaceRoot);
  const patternLower = params.filePattern?.trim().toLowerCase();
  const matches: Array<{ filePath: string; line: number; preview: string }> = [];
  let truncated = false;

  if (!res.stdout.trim()) {
    return { matches, truncated: false };
  }

  for (const rawLine of res.stdout.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    let parsed: {
      type?: string;
      data?: {
        path?: { text?: string };
        line_number?: number;
        lines?: { text?: string };
      };
    };
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (parsed.type !== 'match' || !parsed.data?.path?.text) continue;

    const absOrRel = parsed.data.path.text;
    const abs = path.isAbsolute(absOrRel) ? absOrRel : path.resolve(params.workspaceRoot, absOrRel);
    const relFile = path.relative(resolvedRoot, abs).replace(/\\/g, '/');
    if (relFile.startsWith('..')) continue;
    if (isIgnoredSearchFile(relFile)) continue;
    if (patternLower && !relFile.toLowerCase().includes(patternLower)) continue;

    if (matches.length >= params.maxMatches) {
      truncated = true;
      break;
    }

    matches.push({
      filePath: relFile,
      line: parsed.data.line_number ?? 1,
      preview: (parsed.data.lines?.text ?? '').trim().slice(0, 220),
    });
  }

  return { matches, truncated };
}

const LoadSkillSchema = z.object({
  skillName: z.string().min(1),
  subPath: z.string().min(1).optional(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});

const ListFilesSchema = z.object({
  directory: z.string().optional(),
  maxEntries: z.number().int().min(1).max(500).default(200),
  offset: z.number().int().min(0).default(0),
});

const SearchFilesSchema = z.object({
  query: z.string().min(1),
  directory: z.string().default('.'),
  filePattern: z.string().optional(),
  isRegex: z.boolean().default(false),
  caseSensitive: z.boolean().default(false),
  maxMatches: z.number().int().min(1).max(100).default(40),
});

const ReadInputSchema = z.object({
  filePath: z.string().min(1),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});

const WriteInputSchema = z.object({
  filePath: z.string().min(1),
  content: z.string(),
  allowShrink: z.boolean().optional(),
  overwriteExisting: z.boolean().optional(),
});

const SingleEditHunkSchema = z.object({
  target: z.string().min(1),
  replacement: z.string(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});

const EditInputSchema = z.object({
  filePath: z.string().min(1),
  target: z.string().min(1).optional(),
  replacement: z.string().optional(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
  edits: z.array(SingleEditHunkSchema).min(1).optional(),
});

const FastApplyInputSchema = z.object({
  filePath: z.string().min(1),
  instructions: z.string().min(1),
  codeEdit: z.string().min(1),
});

const MAX_FULL_READ_LINES = 300;
const MAX_FULL_READ_CHARS = 8_000;
const MAX_SLICE_READ_CHARS = 12_000;
const MAX_SEARCH_FILE_BYTES = 1_500_000;
const DEFAULT_OVERWRITE_LINE_THRESHOLD = 60;
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', '.harness', '.sfdx', 'coverage']);
const IGNORED_SEARCH_FILENAMES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']);
const IGNORED_SEARCH_SUFFIXES = ['.min.js', '.min.css', '.map'];

function isIgnoredSearchFile(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').toLowerCase();
  const base = normalized.split('/').pop() ?? normalized;
  if (IGNORED_SEARCH_FILENAMES.has(base)) {
    return true;
  }
  return IGNORED_SEARCH_SUFFIXES.some((suffix) => base.endsWith(suffix));
}

function stripMarkdownCodeFences(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
  return match ? match[1] : text;
}

function getLeadingIndent(line: string): string {
  const m = line.match(/^[ \t]*/);
  return m ? m[0] : '';
}

function reindentReplacementLines(
  targetLines: string[],
  matchedFileLines: string[],
  replacementText: string
): string[] {
  const firstNonEmptyTargetIdx = targetLines.findIndex((l) => l.trim().length > 0);
  const targetBaseIndent =
    firstNonEmptyTargetIdx >= 0 ? getLeadingIndent(targetLines[firstNonEmptyTargetIdx]) : '';
  const fileBaseIndent =
    firstNonEmptyTargetIdx >= 0 && matchedFileLines[firstNonEmptyTargetIdx] !== undefined
      ? getLeadingIndent(matchedFileLines[firstNonEmptyTargetIdx])
      : '';

  const repLines = replacementText.split('\n');
  if (targetBaseIndent === fileBaseIndent) {
    return repLines;
  }

  return repLines.map((line) => {
    if (line.trim().length === 0) return line;
    if (targetBaseIndent && line.startsWith(targetBaseIndent)) {
      return fileBaseIndent + line.slice(targetBaseIndent.length);
    }
    if (!targetBaseIndent) {
      return fileBaseIndent + line;
    }
    return line;
  });
}

function applySingleEditHunk(
  existingContent: string,
  hunk: { target: string; replacement: string; startLine?: number; endLine?: number },
  cleanRel: string
): string {
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const normalizedContent = eol === '\r\n' ? existingContent.replace(/\r\n/g, '\n') : existingContent;
  const normalizedTarget = hunk.target.replace(/\r\n/g, '\n');
  const normalizedReplacement = hunk.replacement.replace(/\r\n/g, '\n');

  const allLines = normalizedContent.split('\n');
  const startIdx = hunk.startLine !== undefined ? Math.max(0, hunk.startLine - 1) : 0;
  const endIdx = hunk.endLine !== undefined ? Math.min(allLines.length, hunk.endLine) : allLines.length;
  if (startIdx >= endIdx) {
    throw new Error(
      `INVALID LINE RANGE in "${cleanRel}": startLine=${hunk.startLine}, endLine=${hunk.endLine} (file has ${allLines.length} lines).`
    );
  }

  const windowLines = allLines.slice(startIdx, endIdx);
  const windowText = windowLines.join('\n');

  // Fast path: exact match inside the target window
  const firstExactIdx = windowText.indexOf(normalizedTarget);
  if (firstExactIdx !== -1) {
    const secondExactIdx = windowText.indexOf(normalizedTarget, firstExactIdx + 1);
    if (secondExactIdx === -1 || hunk.startLine !== undefined || hunk.endLine !== undefined) {
      const updatedWindow =
        windowText.slice(0, firstExactIdx) +
        normalizedReplacement +
        windowText.slice(firstExactIdx + normalizedTarget.length);
      const resultLines = [...allLines.slice(0, startIdx), ...updatedWindow.split('\n'), ...allLines.slice(endIdx)];
      const joined = resultLines.join('\n');
      return eol === '\r\n' ? joined.replace(/\n/g, '\r\n') : joined;
    }
    throw new Error(
      `AMBIGUOUS EDIT TARGET in "${cleanRel}": matched multiple locations. Pass startLine/endLine or include more surrounding context.`
    );
  }

  // Fallback path: line-by-line whitespace/indentation-tolerant match
  const targetLines = normalizedTarget.split('\n');
  const trimmedTargetLines = targetLines.map((l) => l.trim());
  const matchIndices: number[] = [];

  for (let i = 0; i <= windowLines.length - trimmedTargetLines.length; i++) {
    let matches = true;
    for (let j = 0; j < trimmedTargetLines.length; j++) {
      if (windowLines[i + j].trim() !== trimmedTargetLines[j]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      matchIndices.push(i);
    }
  }

  if (matchIndices.length === 0) {
    throw new Error(
      `EDIT TARGET NOT FOUND in "${cleanRel}": Could not locate target snippet (${hunk.target.slice(0, 80).replace(/\r?\n/g, '\\n')}). Read the target section with read_project_file first.`
    );
  }

  if (matchIndices.length > 1) {
    const lineNums = matchIndices.map((idx) => startIdx + idx + 1).join(', ');
    throw new Error(
      `AMBIGUOUS EDIT TARGET in "${cleanRel}": matched ${matchIndices.length} locations (lines ${lineNums}). Pass startLine/endLine or include more surrounding lines.`
    );
  }

  const matchStart = matchIndices[0];
  const matchedFileLines = windowLines.slice(matchStart, matchStart + targetLines.length);
  const replacementLines = reindentReplacementLines(targetLines, matchedFileLines, normalizedReplacement);
  const updatedWindowLines = [
    ...windowLines.slice(0, matchStart),
    ...replacementLines,
    ...windowLines.slice(matchStart + targetLines.length),
  ];
  const resultLines = [...allLines.slice(0, startIdx), ...updatedWindowLines, ...allLines.slice(endIdx)];
  const joined = resultLines.join('\n');
  return eol === '\r\n' ? joined.replace(/\n/g, '\r\n') : joined;
}

function resolveSafeWorkspacePath(workspaceRoot: string, relPath: string): { cleanRel: string; fullPath: string } {
  const trimmed = relPath.trim();
  if (trimmed === '.' || trimmed === './') {
    return { cleanRel: '.', fullPath: path.resolve(workspaceRoot) };
  }
  const cleanRel = trimmed.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || path.isAbsolute(trimmed)) {
    throw new Error(`Invalid workspace-relative path: "${relPath}". Path traversal is forbidden.`);
  }
  const resolvedRoot = path.resolve(workspaceRoot);
  const fullPath = path.resolve(resolvedRoot, cleanRel);
  if (fullPath !== resolvedRoot && !fullPath.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path "${relPath}" escapes workspace root.`);
  }
  return { cleanRel, fullPath };
}

async function collectFilesRecursively(
  dirPath: string,
  workspaceRoot: string,
  results: string[],
  maxEntries: number
): Promise<void> {
  if (results.length >= maxEntries) {
    return;
  }
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (results.length >= maxEntries) break;
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dirPath, entry.name);
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (!isDir && !isFile && entry.isSymbolicLink()) {
      try {
        const st = await fs.stat(full);
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) {
      await collectFilesRecursively(full, workspaceRoot, results, maxEntries);
    } else if (isFile) {
      results.push(path.relative(workspaceRoot, full).replace(/\\/g, '/'));
    }
  }
}

export function createScopedTools(
  workspaceRoot: string,
  allowedWriteFiles: string[],
  sharedSandboxGuard?: SharedSandboxWriteGuard,
  options?: ScopedFileToolOptions
): ToolDefinition[] {
  const fileBackend = options?.fileBackend ?? diskFileBackend;
  const normalizedAllowed = new Set(allowedWriteFiles.map((f) => f.replace(/\\/g, '/')));
  const allowCreatePrefixes = (options?.allowCreateUnderPrefixes ?? []).map((p) => p.replace(/\\/g, '/'));
  const allowUnrestrictedWorkspaceWrites = options?.allowUnrestrictedWorkspaceWrites ?? false;
  const reservedSet = new Set((options?.reservedFiles ?? []).map((f) => f.replace(/\\/g, '/')));
  const createdFiles = options?.createdFiles ?? new Set<string>();
  const writtenFiles = options?.writtenFiles;
  const forbidTestClasses = options?.forbidTestClasses ?? false;
  const forbidDeprecatedTestPatterns = options?.forbidDeprecatedTestPatterns ?? false;
  const salesforceScope = options?.salesforceScope;
  const writePrerequisites = options?.writePrerequisites;
  const quarantineHook = options?.quarantine;
  const disableReadDedupe = options?.disableReadDedupe ?? false;
  const readDedupeCache = new Map<string, { mtimeMs: number; size: number }>();

  function invalidateReadCacheForPath(cleanRel: string): void {
    const prefix = `${cleanRel}:`;
    for (const key of Array.from(readDedupeCache.keys())) {
      if (key.startsWith(prefix)) {
        readDedupeCache.delete(key);
      }
    }
  }

  async function runWithQuarantine(cleanRel: string, proposedContent: string, guardCheck: () => void): Promise<void> {
    try {
      guardCheck();
    } catch (err) {
      if (quarantineHook) {
        const reason = err instanceof Error ? err.message : String(err);
        const ruleMatch = reason.match(/^([A-Z0-9 _-]+):/);
        const guardRule = ruleMatch ? ruleMatch[1].trim() : 'FILE_WRITE_GUARD';
        await quarantineHook.store.quarantineWrite({
          workspaceRoot,
          filePath: cleanRel,
          proposedContent,
          guardRule,
          reason,
          runId: quarantineHook.runId,
          lifecycle: quarantineHook.lifecycle,
        });
      }
      throw err;
    }
  }

  function validateContentGuards(cleanRel: string, content: string): void {
    if (salesforceScope === 'declarative' && isApexTestFilePath(cleanRel)) {
      const tracked = new Set<string>([...createdFiles, ...(writtenFiles ?? [])]);
      const hasNonTestApex = Array.from(tracked).some((f) => isNonTestApexPath(f));
      if (!hasNonTestApex) {
        throw new Error(DECLARATIVE_BLOCK_ERROR_MESSAGE);
      }
    }

    const isApex = /\.(cls|trigger)$/i.test(cleanRel);
    const ast = isApex || forbidTestClasses ? analyzeApexAst(content) : undefined;

    if (forbidTestClasses && ast?.isTestClass) {
      throw new Error(
        `TEST OWNERSHIP GUARD: Developer agents must not write @IsTest classes ("${cleanRel}"). Apex test classes are owned exclusively by Tester.`
      );
    }

    if (forbidDeprecatedTestPatterns && isApex && ast) {
      if (ast.hasSeeAllDataTrue) {
        throw new Error(
          `SEEALLDATA GUARD: Never use @IsTest(SeeAllData=true) in "${cleanRel}". Use isolated test data or the codebase mocking pattern.`
        );
      }
      if (ast.hasDeprecatedSystemAssert) {
        throw new Error(
          `MODERN ASSERT GUARD: Deprecated System.assert / System.assertEquals / System.assertNotEquals is forbidden in "${cleanRel}". Use the modern Assert class (Assert.areEqual, Assert.areNotEqual, Assert.isTrue, Assert.isFalse, Assert.isNull, Assert.isNotNull, Assert.fail).`
        );
      }
    }

    if (writePrerequisites) {
      const matchesExt = writePrerequisites.extensions.some((ext) =>
        cleanRel.toLowerCase().endsWith(ext.toLowerCase())
      );
      if (matchesExt) {
        const missingRefs = (writePrerequisites.requiredReferences ?? []).filter(
          (r) => !writePrerequisites.loadedReferences.has(r)
        );
        const missingSkills = (writePrerequisites.requiredSkills ?? []).filter(
          (s) => !writePrerequisites.loadedSkills.has(s)
        );
        const anyGroup = writePrerequisites.requiredAnySkill ?? [];
        const missingAnyGroup =
          anyGroup.length > 0 && !anyGroup.some((s) => writePrerequisites.loadedSkills.has(s));

        if (missingRefs.length > 0 || missingSkills.length > 0 || missingAnyGroup) {
          const parts: string[] = [];
          if (missingRefs.length > 0) parts.push(`load_reference(${missingRefs.join(', ')})`);
          if (missingSkills.length > 0) parts.push(`load_skill(${missingSkills.join(', ')})`);
          if (missingAnyGroup) parts.push(`load_skill(${anyGroup.join(' or ')})`);
          throw new Error(
            `WRITE PREREQUISITE GUARD: Before writing "${cleanRel}", you must load: ${parts.join(' and ')}.`
          );
        }
      }
    }
  }

  function validateWritePermissions(cleanRel: string, fileExists: boolean): void {
    if (allowUnrestrictedWorkspaceWrites) {
      if (cleanRel === '.git' || cleanRel.startsWith('.git/')) {
        throw new Error(`ACCESS DENIED: Writing inside ".git/" ("${cleanRel}") is not permitted.`);
      }
      if (
        sharedSandboxGuard?.requireRetrieveBeforeModify &&
        fileExists &&
        !sharedSandboxGuard.retrievedFiles.has(cleanRel)
      ) {
        throw new Error(
          `SHARED SANDBOX GUARD: "${cleanRel}" already exists and has not been retrieved from the shared sandbox in this session. Call sf_cli with operation="retrieve" for "${cleanRel}" and read it before modifying.`
        );
      }
      return;
    }

    const isExplicitlyAllowed = normalizedAllowed.has(cleanRel);
    if (isExplicitlyAllowed) {
      if (
        sharedSandboxGuard?.requireRetrieveBeforeModify &&
        fileExists &&
        !sharedSandboxGuard.retrievedFiles.has(cleanRel)
      ) {
        throw new Error(
          `SHARED SANDBOX GUARD: "${cleanRel}" already exists and has not been retrieved from the shared sandbox in this session. Call sf_cli with operation="retrieve" for "${cleanRel}" and read it before modifying.`
        );
      }
      return;
    }

    const canCreateByPrefix = allowCreatePrefixes.some((prefix) => cleanRel.startsWith(prefix));
    if (!canCreateByPrefix) {
      throw new Error(
        `ACCESS DENIED: You are not allowed to write "${cleanRel}". Allowed files: ${Array.from(normalizedAllowed).join(', ')}`
      );
    }
    if (reservedSet.has(cleanRel)) {
      throw new Error(`FILE CONFLICT: "${cleanRel}" is assigned to another package.`);
    }
    if (fileExists && !createdFiles.has(cleanRel)) {
      throw new Error(
        `ACCESS DENIED: "${cleanRel}" already exists and is outside your assigned allowedFiles. You may create NEW files under ${allowCreatePrefixes.join(', ')} or modify your assigned allowedFiles.`
      );
    }
  }

  return [
    {
      name: 'load_skill',
      description:
        'Load a SKILL.md (or a bundled sub-file via subPath, e.g. references/mocking-patterns.md) from .agent/skills/. Optionally pass startLine/endLine to read a slice and save context tokens.',
      inputSchema: toSchemaJson(LoadSkillSchema),
      execute: async (rawArgs) => {
        const { skillName, subPath, startLine, endLine } = LoadSkillSchema.parse(rawArgs);
        const content = await loadSkillContent(workspaceRoot, skillName, subPath, { startLine, endLine });
        writePrerequisites?.loadedSkills.add(skillName);
        return content;
      },
    },
    {
      name: 'list_project_files',
      description:
        'List existing files under a relative project directory (defaults to configured SFDX packageDirectories or workspace root). Supports offset/maxEntries pagination.',
      inputSchema: toSchemaJson(ListFilesSchema),
      execute: async (rawArgs) => {
        const { directory, maxEntries, offset } = ListFilesSchema.parse(rawArgs ?? {});
        const resolvedRoot = path.resolve(workspaceRoot);
        const allFiles: string[] = [];
        let dirLabel = directory ?? '';

        if (directory) {
          const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, directory);
          dirLabel = cleanRel;
          await collectFilesRecursively(fullPath, resolvedRoot, allFiles, offset + maxEntries + 1);
        } else {
          const sfdx = await loadSfdxProjectInfo(workspaceRoot).catch(() => undefined);
          const candidateDirs = sfdx?.hasSfdxProjectJson ? sfdx.packageDirs : ['.'];
          dirLabel = candidateDirs.join(', ');
          for (const d of candidateDirs) {
            if (allFiles.length >= offset + maxEntries + 1) break;
            const { fullPath } = resolveSafeWorkspacePath(workspaceRoot, d);
            await collectFilesRecursively(fullPath, resolvedRoot, allFiles, offset + maxEntries + 1);
          }
        }

        const page = allFiles.slice(offset, offset + maxEntries);
        const truncated = allFiles.length > offset + maxEntries;
        return {
          directory: dirLabel,
          count: page.length,
          offset,
          ...(truncated ? { truncated: true, nextOffset: offset + page.length } : {}),
          files: page,
        };
      },
    },
    {
      name: 'search_project_files',
      description:
        'Search text or regex across workspace files (classes, triggers, flows, LWCs, metadata) to quickly locate symbols, SObject references, or mocking utilities without reading full files.',
      inputSchema: toSchemaJson(SearchFilesSchema),
      execute: async (rawArgs) => {
        const { query, directory, filePattern, isRegex, caseSensitive, maxMatches } = SearchFilesSchema.parse(
          rawArgs ?? {}
        );
        const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, directory);
        const resolvedRoot = path.resolve(workspaceRoot);

        const rgAllowed = options?.useRipgrep ?? (await isRipgrepAvailable());
        if (rgAllowed) {
          const rgRes = await searchWithRipgrep({
            workspaceRoot: resolvedRoot,
            searchPath: fullPath,
            query,
            filePattern,
            isRegex,
            caseSensitive,
            maxMatches,
          }).catch(() => undefined);
          if (rgRes) {
            return {
              query,
              engine: 'ripgrep',
              matchCount: rgRes.matches.length,
              ...(rgRes.truncated ? { truncated: true } : {}),
              matches: rgRes.matches,
            };
          }
        }

        // Fast Git-native fallback when ripgrep is absent in enterprise repos
        if (options?.useRipgrep === undefined) {
          const grepArgs = ['grep', '-n', '-I', isRegex ? '-E' : '-F'];
          if (!caseSensitive) grepArgs.push('-i');
          grepArgs.push('--', query);
          if (cleanRel && cleanRel !== '.') {
            grepArgs.push(cleanRel);
          }
          const gitGrep = await execGit(grepArgs, resolvedRoot).catch(() => ({ exitCode: 2, stdout: '', stderr: '' }));
          if (gitGrep.exitCode === 0 || gitGrep.exitCode === 1) {
            const patternLower = filePattern?.trim().toLowerCase();
            const matches: Array<{ filePath: string; line: number; preview: string }> = [];
            let truncated = false;
            for (const rawLine of gitGrep.stdout.split(/\r?\n/)) {
              if (!rawLine) continue;
              const firstColon = rawLine.indexOf(':');
              const secondColon = firstColon !== -1 ? rawLine.indexOf(':', firstColon + 1) : -1;
              if (firstColon <= 0 || secondColon <= firstColon) continue;
              const relFile = rawLine.slice(0, firstColon).replace(/\\/g, '/');
              if (isIgnoredSearchFile(relFile)) continue;
              if (patternLower && !relFile.toLowerCase().includes(patternLower)) continue;
              const lineNum = Number(rawLine.slice(firstColon + 1, secondColon)) || 1;
              const preview = rawLine.slice(secondColon + 1).trim().slice(0, 220);
              if (matches.length >= maxMatches) {
                truncated = true;
                break;
              }
              matches.push({ filePath: relFile, line: lineNum, preview });
            }
            return {
              query,
              engine: 'git-grep',
              matchCount: matches.length,
              ...(truncated ? { truncated: true } : {}),
              matches,
            };
          }
        }

        const candidateFiles: string[] = [];
        await collectFilesRecursively(fullPath, resolvedRoot, candidateFiles, 25_000);

        const patternLower = filePattern?.trim().toLowerCase();
        const filteredFiles = candidateFiles.filter((f) => {
          if (isIgnoredSearchFile(f)) return false;
          return patternLower ? f.toLowerCase().includes(patternLower) : true;
        });

        const flags = caseSensitive ? '' : 'i';
        const matcher = isRegex
          ? new RegExp(query, flags)
          : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);

        const matches: Array<{ filePath: string; line: number; preview: string }> = [];
        let truncated = false;

        for (const relFile of filteredFiles) {
          if (matches.length >= maxMatches) {
            truncated = true;
            break;
          }
          const abs = path.resolve(resolvedRoot, relFile);
          let st;
          try {
            st = await fs.stat(abs);
          } catch {
            continue;
          }
          if (!st.isFile() || st.size > MAX_SEARCH_FILE_BYTES) continue;

          let text: string;
          try {
            text = await fs.readFile(abs, 'utf-8');
          } catch {
            continue;
          }
          if (text.includes('\0')) continue;

          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (matcher.test(lines[i])) {
              matches.push({
                filePath: relFile,
                line: i + 1,
                preview: lines[i].trim().slice(0, 220),
              });
              if (matches.length >= maxMatches) {
                truncated = true;
                break;
              }
            }
          }
        }

        return {
          query,
          engine: 'node-scanner',
          matchCount: matches.length,
          ...(truncated ? { truncated: true } : {}),
          matches,
        };
      },
    },
    {
      name: 'read_project_file',
      description:
        'Read an existing file inside the Salesforce project workspace (including offloaded .harness/scratch/<session>/<callId>.txt outputs). Optionally pass startLine/endLine (1-based) to read a slice and save context tokens.',
      inputSchema: toSchemaJson(ReadInputSchema),
      execute: async (rawArgs) => {
        const { filePath, startLine, endLine } = ReadInputSchema.parse(rawArgs);
        const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, filePath);
        const dedupeKey = `${cleanRel}:${startLine ?? 0}:${endLine ?? 0}`;

        let fileStat: { mtimeMs: number; size: number } | undefined;
        if (!disableReadDedupe) {
          fileStat = await fs
            .stat(fullPath)
            .then((s) => ({ mtimeMs: s.mtimeMs, size: s.size }))
            .catch(() => undefined);
          if (fileStat) {
            const prev = readDedupeCache.get(dedupeKey);
            if (prev && prev.mtimeMs === fileStat.mtimeMs && prev.size === fileStat.size) {
              const rangeLabel =
                startLine !== undefined || endLine !== undefined
                  ? ` (lines ${startLine ?? 1}-${endLine ?? 'end'})`
                  : '';
              return `[UNCHANGED: ${cleanRel}${rangeLabel} is unchanged since your earlier read in this session.]`;
            }
          }
        }

        const content = await fileBackend.readFile(fullPath);
        if (!disableReadDedupe && fileStat) {
          readDedupeCache.set(dedupeKey, fileStat);
        }

        if (startLine === undefined && endLine === undefined) {
          const lines = content.split(/\r?\n/);
          if (lines.length <= MAX_FULL_READ_LINES && content.length <= MAX_FULL_READ_CHARS) {
            return content;
          }
          let sliced = lines.slice(0, MAX_FULL_READ_LINES).join('\n');
          let shownLines = Math.min(lines.length, MAX_FULL_READ_LINES);
          if (sliced.length > MAX_FULL_READ_CHARS) {
            sliced = sliced.slice(0, MAX_FULL_READ_CHARS);
            shownLines = sliced.split(/\r?\n/).length;
          }
          return `${sliced}\n... [truncated: showing lines 1-${shownLines} of ${lines.length} (${content.length} chars). Pass startLine/endLine to read specific sections.]`;
        }
        const lines = content.split(/\r?\n/);
        const startIdx = Math.max(0, (startLine ?? 1) - 1);
        const endIdx = endLine !== undefined ? Math.min(lines.length, endLine) : lines.length;
        const sliceText = lines.slice(startIdx, endIdx).join('\n');
        if (sliceText.length <= MAX_SLICE_READ_CHARS) {
          return sliceText;
        }
        const capped = sliceText.slice(0, MAX_SLICE_READ_CHARS);
        const shownSliceLines = capped.split(/\r?\n/).length;
        const actualStart = startIdx + 1;
        const actualEnd = actualStart + shownSliceLines - 1;
        return `${capped}\n... [truncated: showing lines ${actualStart}-${actualEnd} of requested ${actualStart}-${endIdx} (${MAX_SLICE_READ_CHARS} char slice cap). Pass a narrower startLine/endLine range to read further.]`;
      },
    },
    {
      name: 'edit_project_file',
      description:
        'Apply surgical search/replace diffs to an existing file within your allowedFiles (preferred over write_project_file so untouched lines are preserved and output tokens are minimized). Supports optional startLine/endLine anchors and whitespace-tolerant matching.',
      inputSchema: toSchemaJson(EditInputSchema),
      execute: async (rawArgs) => {
        const parsed = EditInputSchema.parse(rawArgs);
        const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, parsed.filePath);

        const hunks =
          parsed.edits && parsed.edits.length > 0
            ? parsed.edits
            : parsed.target !== undefined && parsed.replacement !== undefined
              ? [
                  {
                    target: parsed.target,
                    replacement: parsed.replacement,
                    startLine: parsed.startLine,
                    endLine: parsed.endLine,
                  },
                ]
              : [];

        if (hunks.length === 0) {
          throw new Error('edit_project_file requires either { target, replacement } or non-empty { edits }.');
        }

        return withFileWriteLock(fullPath, async () => {
          let existingContent: string;
          try {
            existingContent = await fileBackend.readFile(fullPath);
          } catch {
            throw new Error(
              `Cannot edit "${cleanRel}" because it does not exist on disk yet. Use write_project_file to create new files.`
            );
          }

          let updated = existingContent;
          for (const hunk of hunks) {
            updated = applySingleEditHunk(updated, hunk, cleanRel);
          }

          await runWithQuarantine(cleanRel, updated, () => {
            validateWritePermissions(cleanRel, true);
            validateContentGuards(cleanRel, updated);
          });

          await fileBackend.writeFile(fullPath, updated);
          invalidateReadCacheForPath(cleanRel);
          writtenFiles?.add(cleanRel);
          sharedSandboxGuard?.retrievedFiles.add(cleanRel);

          return { status: 'edited', filePath: cleanRel, editsApplied: hunks.length };
        });
      },
    },
    ...(options?.fastApplyFn
      ? [
          {
            name: 'fast_apply_file',
            description:
              'Apply broader or multi-location edits to an existing file by providing ONLY the changed lines plus "// ... existing code ..." markers (merged via a fast apply model). Saves output tokens compared to rewriting the full file.',
            inputSchema: toSchemaJson(FastApplyInputSchema),
            execute: async (rawArgs: unknown) => {
              const { filePath, instructions, codeEdit } = FastApplyInputSchema.parse(rawArgs);
              const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, filePath);

              return withFileWriteLock(fullPath, async () => {
                let existingContent: string;
                try {
                  existingContent = await fileBackend.readFile(fullPath);
                } catch {
                  throw new Error(
                    `Cannot fast_apply_file "${cleanRel}" because it does not exist on disk yet. Use write_project_file to create new files.`
                  );
                }

                validateWritePermissions(cleanRel, true);

                const rawMerged = await options.fastApplyFn!({
                  filePath: cleanRel,
                  existingContent,
                  instructions,
                  codeEdit,
                });
                const mergedContent = stripMarkdownCodeFences(rawMerged);

                const oldLines = existingContent.split(/\r?\n/).length;
                const newLines = mergedContent.split(/\r?\n/).length;
                await runWithQuarantine(cleanRel, mergedContent, () => {
                  if (oldLines >= 30 && newLines < Math.floor(oldLines * 0.65)) {
                    throw new Error(
                      `FAST APPLY SHRINKAGE GUARD: Merging "${cleanRel}" would shrink it from ${oldLines} to ${newLines} lines (>35% reduction), risking accidental loss of existing code. Use edit_project_file for targeted changes.`
                    );
                  }
                  validateContentGuards(cleanRel, mergedContent);
                });

                await fileBackend.writeFile(fullPath, mergedContent);
                invalidateReadCacheForPath(cleanRel);
                writtenFiles?.add(cleanRel);
                sharedSandboxGuard?.retrievedFiles.add(cleanRel);

                return {
                  status: 'fast_applied',
                  filePath: cleanRel,
                  linesBefore: oldLines,
                  linesAfter: newLines,
                };
              });
            },
          } satisfies ToolDefinition,
        ]
      : []),
    {
      name: 'write_project_file',
      description:
        allowCreatePrefixes.length > 0
          ? `Create new files under ${allowCreatePrefixes.join(', ')} or write small files (<60 lines) within your assigned allowedFiles. For modifying existing files >=60 lines, use edit_project_file or fast_apply_file.`
          : 'Create new files or write small files (<60 lines) within your assigned allowedFiles. For larger existing files, prefer edit_project_file.',
      inputSchema: toSchemaJson(WriteInputSchema),
      execute: async (rawArgs) => {
        const { filePath, content, allowShrink, overwriteExisting } = WriteInputSchema.parse(rawArgs);
        const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, filePath);
        const overwriteThreshold = options?.overwriteExistingLineThreshold ?? DEFAULT_OVERWRITE_LINE_THRESHOLD;

        return withFileWriteLock(fullPath, async () => {
          let existingContent: string | undefined;
          try {
            existingContent = await fileBackend.readFile(fullPath);
          } catch {
            existingContent = undefined;
          }
          const fileExists = existingContent !== undefined;

          await runWithQuarantine(cleanRel, content, () => {
            validateWritePermissions(cleanRel, fileExists);

            if (fileExists && existingContent) {
              const oldLines = existingContent.split(/\r?\n/).length;
              const newLines = content.split(/\r?\n/).length;
              if (oldLines >= overwriteThreshold && !overwriteExisting && !allowShrink) {
                throw new Error(
                  `OVERWRITE GUARD: "${cleanRel}" already exists (${oldLines} lines). Use edit_project_file for targeted diffs${options?.fastApplyFn ? ' or fast_apply_file for broader changes' : ''} to save output tokens, or pass overwriteExisting=true if replacing the entire file.`
                );
              }
              if (!allowShrink && oldLines >= 30 && newLines < Math.floor(oldLines * 0.65)) {
                throw new Error(
                  `LINE SHRINKAGE GUARD: Overwriting "${cleanRel}" would shrink it from ${oldLines} to ${newLines} lines (>35% reduction), risking accidental loss of existing code/metadata. Use edit_project_file for targeted changes, or pass allowShrink=true if intentionally deleting large sections.`
                );
              }
            }

            validateContentGuards(cleanRel, content);
          });

          await fs.mkdir(path.dirname(fullPath), { recursive: true });
          await fileBackend.writeFile(fullPath, content);
          invalidateReadCacheForPath(cleanRel);
          if (!fileExists) {
            createdFiles.add(cleanRel);
          }
          writtenFiles?.add(cleanRel);
          // Record newly created/written file so iterative edits in the same session do not self-block
          sharedSandboxGuard?.retrievedFiles.add(cleanRel);

          return { status: fileExists ? 'written' : 'created', filePath: cleanRel };
        });
      },
    },
  ];
}
