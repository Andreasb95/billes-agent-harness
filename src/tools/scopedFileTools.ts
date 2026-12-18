import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { ToolDefinition } from '../core/hostAdapter';
import { loadSkillContent } from '../core/skillLoader';
import { toSchemaJson } from '../utils/processRunner';

export interface SharedSandboxWriteGuard {
  requireRetrieveBeforeModify: boolean;
  retrievedFiles: Set<string>;
}

export interface WritePrerequisites {
  extensions: string[];
  requiredReferences?: string[];
  requiredSkills?: string[];
  loadedReferences: Set<string>;
  loadedSkills: Set<string>;
}

export interface ScopedFileToolOptions {
  allowCreateUnderPrefixes?: string[];
  reservedFiles?: string[];
  createdFiles?: Set<string>;
  writtenFiles?: Set<string>;
  forbidTestClasses?: boolean;
  writePrerequisites?: WritePrerequisites;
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

const ReadInputSchema = z.object({
  filePath: z.string().min(1),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
});

const WriteInputSchema = z.object({
  filePath: z.string().min(1),
  content: z.string(),
});

const MAX_FULL_READ_LINES = 300;
const MAX_FULL_READ_CHARS = 12_000;

function resolveSafeWorkspacePath(workspaceRoot: string, relPath: string): { cleanRel: string; fullPath: string } {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || path.isAbsolute(relPath)) {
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
  if (results.length >= maxEntries) return;
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (results.length >= maxEntries) break;
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist') continue;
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
  const writePrerequisites = options?.writePrerequisites;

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
      name: 'read_project_file',
      description:
        'Read an existing file inside the Salesforce project workspace. Optionally pass startLine/endLine (1-based) to read a slice and save context tokens.',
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
      name: 'write_project_file',
      description:
        allowCreatePrefixes.length > 0
          ? `Create new files under ${allowCreatePrefixes.join(', ')} or update files within your assigned allowedFiles.`
          : 'Create or update a file strictly within your assigned allowedFiles.',
      inputSchema: toSchemaJson(WriteInputSchema),
      execute: async (rawArgs) => {
        const { filePath, content } = WriteInputSchema.parse(rawArgs);
        const { cleanRel, fullPath } = resolveSafeWorkspacePath(workspaceRoot, filePath);

        let fileExists = false;
        try {
          await fs.access(fullPath);
          fileExists = true;
        } catch {
          fileExists = false;
        }

        const isExplicitlyAllowed = normalizedAllowed.has(cleanRel);
        if (isExplicitlyAllowed) {
          if (sharedSandboxGuard?.requireRetrieveBeforeModify && fileExists && !sharedSandboxGuard.retrievedFiles.has(cleanRel)) {
            throw new Error(
              `SHARED SANDBOX GUARD: "${cleanRel}" already exists and has not been retrieved from the shared sandbox in this session. Call sf_cli with operation="retrieve" for "${cleanRel}" and read it before modifying.`
            );
          }
        } else {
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

        if (forbidTestClasses && (/@isTest\b/i.test(content) || /\btestMethod\b/i.test(content))) {
          throw new Error(
            `TEST OWNERSHIP GUARD: Developer agents must not write @IsTest classes ("${cleanRel}"). Apex test classes are owned exclusively by Tester.`
          );
        }

        if (writePrerequisites) {
          const matchesExt = writePrerequisites.extensions.some((ext) => cleanRel.toLowerCase().endsWith(ext.toLowerCase()));
          if (matchesExt) {
            const missingRefs = (writePrerequisites.requiredReferences ?? []).filter(
              (r) => !writePrerequisites.loadedReferences.has(r)
            );
            const missingSkills = (writePrerequisites.requiredSkills ?? []).filter(
              (s) => !writePrerequisites.loadedSkills.has(s)
            );
            if (missingRefs.length > 0 || missingSkills.length > 0) {
              const parts: string[] = [];
              if (missingRefs.length > 0) parts.push(`load_reference(${missingRefs.join(', ')})`);
              if (missingSkills.length > 0) parts.push(`load_skill(${missingSkills.join(', ')})`);
              throw new Error(
                `WRITE PREREQUISITE GUARD: Before writing "${cleanRel}", you must load: ${parts.join(' and ')}.`
              );
            }
          }
        }

        await fs.mkdir(path.dirname(fullPath), { recursive: true });
        await fs.writeFile(fullPath, content, 'utf-8');
        if (!fileExists) {
          createdFiles.add(cleanRel);
        }
        writtenFiles?.add(cleanRel);
        // Record newly created/written file so iterative edits in the same session do not self-block
        sharedSandboxGuard?.retrievedFiles.add(cleanRel);

        return { status: fileExists ? 'written' : 'created', filePath: cleanRel };
      },
    },
  ];
}
