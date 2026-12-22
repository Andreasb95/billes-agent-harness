import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { ToolDefinition } from '../core/hostAdapter';
import { loadSkillContent } from '../core/skillLoader';
import { analyzeApexAst } from '../utils/apexAst';
import { execLocalCommand, toSchemaJson } from '../utils/processRunner';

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

export interface ScopedFileToolOptions {
  allowCreateUnderPrefixes?: string[];
  reservedFiles?: string[];
  createdFiles?: Set<string>;
  writtenFiles?: Set<string>;
  forbidTestClasses?: boolean;
  forbidDeprecatedTestPatterns?: boolean;
  writePrerequisites?: WritePrerequisites;
  /** Optional override for ripgrep availability in deterministic unit tests. */
  useRipgrep?: boolean;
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
  directory: z.string().default('force-app'),
  maxEntries: z.number().int().min(1).max(500).default(200),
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
});

const SingleEditHunkSchema = z.object({
  target: z.string().min(1),
  replacement: z.string(),
});

const EditInputSchema = z.object({
  filePath: z.string().min(1),
  target: z.string().min(1).optional(),
  replacement: z.string().optional(),
  edits: z.array(SingleEditHunkSchema).min(1).optional(),
});

const MAX_FULL_READ_LINES = 300;
const MAX_FULL_READ_CHARS = 8_000;
const MAX_SEARCH_FILE_BYTES = 1_500_000;
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist', '.harness', '.sfdx', 'coverage']);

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
  const normalizedAllowed = new Set(allowedWriteFiles.map((f) => f.replace(/\\/g, '/')));
  const allowCreatePrefixes = (options?.allowCreateUnderPrefixes ?? []).map((p) => p.replace(/\\/g, '/'));
  const reservedSet = new Set((options?.reservedFiles ?? []).map((f) => f.replace(/\\/g, '/')));
  const createdFiles = options?.createdFiles ?? new Set<string>();
  const writtenFiles = options?.writtenFiles;
  const forbidTestClasses = options?.forbidTestClasses ?? false;
  const forbidDeprecatedTestPatterns = options?.forbidDeprecatedTestPatterns ?? false;
  const writePrerequisites = options?.writePrerequisites;

  function validateContentGuards(cleanRel: string, content: string): void {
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
      description: 'List existing files under a relative project directory (defaults to force-app).',
      inputSchema: toSchemaJson(ListFilesSchema),
      execute: async (rawArgs) => {
        const { directory, maxEntries } = ListFilesSchema.parse(rawArgs ?? {});
        const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, directory);
        const files: string[] = [];
        await collectFilesRecursively(fullPath, path.resolve(workspaceRoot), files, maxEntries);
        return { directory: cleanRel, count: files.length, files };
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
        const { fullPath } = resolveSafeWorkspacePath(workspaceRoot, directory);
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

        const candidateFiles: string[] = [];
        await collectFilesRecursively(fullPath, resolvedRoot, candidateFiles, 2500);

        const patternLower = filePattern?.trim().toLowerCase();
        const filteredFiles = patternLower
          ? candidateFiles.filter((f) => f.toLowerCase().includes(patternLower))
          : candidateFiles;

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
        const { fullPath } = resolveSafeWorkspacePath(workspaceRoot, filePath);
        const content = await fs.readFile(fullPath, 'utf-8');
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
        return lines.slice(startIdx, endIdx).join('\n');
      },
    },
    {
      name: 'edit_project_file',
      description:
        'Apply surgical target/replacement edits to an existing file within your allowedFiles (preferred over write_project_file when modifying existing classes, triggers, flows, or metadata so untouched lines are preserved).',
      inputSchema: toSchemaJson(EditInputSchema),
      execute: async (rawArgs) => {
        const parsed = EditInputSchema.parse(rawArgs);
        const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, parsed.filePath);

        const hunks =
          parsed.edits && parsed.edits.length > 0
            ? parsed.edits
            : parsed.target !== undefined && parsed.replacement !== undefined
              ? [{ target: parsed.target, replacement: parsed.replacement }]
              : [];

        if (hunks.length === 0) {
          throw new Error('edit_project_file requires either { target, replacement } or non-empty { edits }.');
        }

        return withFileWriteLock(fullPath, async () => {
          let existingContent: string;
          try {
            existingContent = await fs.readFile(fullPath, 'utf-8');
          } catch {
            throw new Error(
              `Cannot edit "${cleanRel}" because it does not exist on disk yet. Use write_project_file to create new files.`
            );
          }

          validateWritePermissions(cleanRel, true);

          let updated = existingContent;
          const normalizedLf = existingContent.includes('\r\n');
          for (const hunk of hunks) {
            let effectiveTarget = hunk.target;
            if (!updated.includes(effectiveTarget) && normalizedLf) {
              const crlfTarget = hunk.target.replace(/\r?\n/g, '\r\n');
              if (updated.includes(crlfTarget)) {
                effectiveTarget = crlfTarget;
              }
            }
            if (!updated.includes(effectiveTarget)) {
              throw new Error(
                `EDIT TARGET NOT FOUND in "${cleanRel}": Could not locate exact target snippet (${hunk.target.slice(0, 80).replace(/\r?\n/g, '\\n')}). Read the target section with read_project_file first.`
              );
            }
            const replacementText = normalizedLf
              ? hunk.replacement.replace(/\r?\n/g, '\r\n')
              : hunk.replacement;
            updated = updated.replace(effectiveTarget, () => replacementText);
          }

          validateContentGuards(cleanRel, updated);

          await fs.writeFile(fullPath, updated, 'utf-8');
          writtenFiles?.add(cleanRel);
          sharedSandboxGuard?.retrievedFiles.add(cleanRel);

          return { status: 'edited', filePath: cleanRel, editsApplied: hunks.length };
        });
      },
    },
    {
      name: 'write_project_file',
      description:
        allowCreatePrefixes.length > 0
          ? `Create new files under ${allowCreatePrefixes.join(', ')} or update files within your assigned allowedFiles. For modifying large existing files, prefer edit_project_file.`
          : 'Create or update a file strictly within your assigned allowedFiles.',
      inputSchema: toSchemaJson(WriteInputSchema),
      execute: async (rawArgs) => {
        const { filePath, content, allowShrink } = WriteInputSchema.parse(rawArgs);
        const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, filePath);

        return withFileWriteLock(fullPath, async () => {
          let existingContent: string | undefined;
          try {
            existingContent = await fs.readFile(fullPath, 'utf-8');
          } catch {
            existingContent = undefined;
          }
          const fileExists = existingContent !== undefined;

          validateWritePermissions(cleanRel, fileExists);

          if (fileExists && existingContent && !allowShrink) {
            const oldLines = existingContent.split(/\r?\n/).length;
            const newLines = content.split(/\r?\n/).length;
            if (oldLines >= 30 && newLines < Math.floor(oldLines * 0.65)) {
              throw new Error(
                `LINE SHRINKAGE GUARD: Overwriting "${cleanRel}" would shrink it from ${oldLines} to ${newLines} lines (>35% reduction), risking accidental loss of existing code/metadata. Use edit_project_file for targeted changes, or pass allowShrink=true if intentionally deleting large sections.`
              );
            }
          }

          validateContentGuards(cleanRel, content);

          await fs.mkdir(path.dirname(fullPath), { recursive: true });
          await fs.writeFile(fullPath, content, 'utf-8');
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
