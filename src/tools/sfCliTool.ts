import { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { SfCliOperation } from '../config/agentPolicies';
import { ToolDefinition } from '../core/hostAdapter';
import { execSf, toSchemaJson } from '../utils/processRunner';

const ORG_ALIAS_REGEX = /^[a-zA-Z0-9._@-]+$/;
const TEST_NAME_REGEX = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)?$/;
const SOBJECT_REGEX = /^[A-Za-z][A-Za-z0-9_]*(__c|__mdt|__e|__b)?$/;

export interface SfOrgInfo {
  alias?: string;
  username: string;
  type: string;
  isDefault?: boolean;
}

export interface SfCliToolOptions {
  defaultOrg?: string;
  retrievedFiles?: Set<string>;
  allowedValidateFiles?: Set<string>;
}

export interface SfDeployToolOptions {
  allowedDeployFiles?: Iterable<string>;
}

const SfCliInputSchema = z.object({
  operation: z.enum([
    'retrieve',
    'soql_query',
    'describe_sobject',
    'validate',
    'validate_with_tests',
    'run_apex_tests',
  ]),
  targetOrg: z.string().regex(ORG_ALIAS_REGEX).optional(),
  sourceDir: z.string().optional(),
  sourceDirs: z.array(z.string()).optional(),
  query: z.string().optional(),
  sobject: z.string().optional(),
  testClasses: z.array(z.string().regex(TEST_NAME_REGEX)).optional(),
});

const SfDeployInputSchema = z.object({
  targetOrg: z.string().regex(ORG_ALIAS_REGEX),
  sourceDir: z.string().optional(),
  sourceDirs: z.array(z.string()).optional(),
  testLevel: z.enum(['NoTestRun', 'RunSpecifiedTests', 'RunLocalTests', 'RunAllTestsInOrg']).default('RunSpecifiedTests'),
  testClasses: z.array(z.string().regex(TEST_NAME_REGEX)).optional(),
});

function sanitizeRelativeSourceDir(workspaceRoot: string, sourceDir: string): string {
  const clean = sourceDir.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || path.isAbsolute(sourceDir)) {
    throw new Error(`Invalid sourceDir "${sourceDir}": path traversal is not allowed.`);
  }
  const resolvedRoot = path.resolve(workspaceRoot);
  const full = path.resolve(resolvedRoot, clean);
  if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`sourceDir "${sourceDir}" escapes workspace root.`);
  }
  return clean;
}

async function resolveEntryKind(fullPath: string, entry: Dirent): Promise<'dir' | 'file' | 'other'> {
  if (entry.isDirectory()) return 'dir';
  if (entry.isFile()) return 'file';
  if (entry.isSymbolicLink()) {
    try {
      const stat = await fs.stat(fullPath);
      if (stat.isDirectory()) return 'dir';
      if (stat.isFile()) return 'file';
    } catch {
      return 'other';
    }
  }
  return 'other';
}

async function collectFilesInDir(workspaceRoot: string, relDir: string): Promise<string[]> {
  const fullDir = path.resolve(workspaceRoot, relDir);
  const results: string[] = [];
  const entries = await fs.readdir(fullDir, { withFileTypes: true });
  for (const entry of entries) {
    const childRel = `${relDir}/${entry.name}`.replace(/\/+/g, '/');
    const kind = await resolveEntryKind(path.join(fullDir, entry.name), entry);
    if (kind === 'dir') {
      results.push(...(await collectFilesInDir(workspaceRoot, childRel)));
    } else if (kind === 'file') {
      results.push(childRel);
    }
  }
  return results;
}

export async function resolveScopedSourceDirs(
  workspaceRoot: string,
  requestedPaths: string[] | undefined,
  allowedFiles: Iterable<string>,
  actionLabel: string
): Promise<string[]> {
  const normalizedAllowed = new Set(
    Array.from(allowedFiles)
      .map((f) => f.replace(/\\/g, '/').replace(/^\/+/, ''))
      .filter(Boolean)
  );

  if (normalizedAllowed.size === 0) {
    throw new Error(`${actionLabel} BLOCKED: No worked-on files are scoped for ${actionLabel.toLowerCase()}.`);
  }

  if (!requestedPaths || requestedPaths.length === 0) {
    return Array.from(normalizedAllowed);
  }

  const resolved: string[] = [];
  for (const rawPath of requestedPaths) {
    const clean = sanitizeRelativeSourceDir(workspaceRoot, rawPath);
    if (normalizedAllowed.has(clean)) {
      resolved.push(clean);
      continue;
    }

    const isDirectory = await fs
      .stat(path.resolve(workspaceRoot, clean))
      .then((s) => s.isDirectory())
      .catch(() => false);

    if (!isDirectory) {
      throw new Error(
        `${actionLabel} BLOCKED: "${clean}" is not in the worked-on files scope. Allowed: ${Array.from(normalizedAllowed).join(', ')}`
      );
    }

    const filesInDir = await collectFilesInDir(workspaceRoot, clean);
    if (filesInDir.length === 0) {
      throw new Error(`${actionLabel} BLOCKED: Directory "${clean}" contains no worked-on files.`);
    }
    const unallowed = filesInDir.filter((f) => !normalizedAllowed.has(f));
    if (unallowed.length > 0) {
      throw new Error(
        `${actionLabel} BLOCKED: "${clean}" includes file(s) outside the worked-on scope (${unallowed.slice(0, 5).join(', ')}).`
      );
    }
    resolved.push(clean);
  }

  return Array.from(new Set(resolved));
}

async function buildScopedDeployArgs(params: {
  subcommand: 'validate' | 'start';
  workspaceRoot: string;
  sourceDir?: string;
  sourceDirs?: string[];
  allowedFiles: Iterable<string>;
  actionLabel: string;
  targetOrg: string;
}): Promise<string[]> {
  const requestedPaths = [...(params.sourceDirs ?? []), ...(params.sourceDir ? [params.sourceDir] : [])];
  const scopedDirs = await resolveScopedSourceDirs(
    params.workspaceRoot,
    requestedPaths.length > 0 ? requestedPaths : undefined,
    params.allowedFiles,
    params.actionLabel
  );

  const cliArgs = ['project', 'deploy', params.subcommand];
  for (const dir of scopedDirs) {
    cliArgs.push('--source-dir', dir);
  }
  cliArgs.push('--target-org', params.targetOrg);
  return cliArgs;
}

async function markPathAsRetrieved(
  workspaceRoot: string,
  relPath: string,
  retrievedFiles?: Set<string>
): Promise<void> {
  if (!retrievedFiles) return;
  const clean = relPath.replace(/\\/g, '/');
  retrievedFiles.add(clean);

  // Also record companion -meta.xml or directory contents if present locally
  const full = path.resolve(workspaceRoot, clean);
  try {
    const stat = await fs.stat(full);
    if (stat.isDirectory()) {
      const files = await collectFilesInDir(workspaceRoot, clean);
      for (const file of files) {
        retrievedFiles.add(file);
      }
      return;
    }

    const metaRel = `${clean}-meta.xml`;
    await fs.access(path.resolve(workspaceRoot, metaRel));
    retrievedFiles.add(metaRel);
  } catch {
    // Ignore missing local files or companion metadata
  }
}

function parseJsonOrText(stdout: string, stderr: string, exitCode: number): unknown {
  const trimmed = stdout.trim();
  if (trimmed) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall back to plain output payload below
    }
  }
  return {
    exitCode,
    stdout: stdout.slice(0, 4000),
    stderr: stderr.slice(0, 4000),
  };
}

export async function listAuthenticatedOrgs(workspaceRoot: string): Promise<SfOrgInfo[]> {
  const res = await execSf(['org', 'list', '--json'], workspaceRoot, 60_000);
  if (!res.stdout.trim()) return [];

  try {
    const parsed = JSON.parse(res.stdout) as {
      result?: Record<string, Array<{ alias?: string; username?: string; isDefaultUsername?: boolean }>>;
    };
    const result = parsed.result ?? {};
    const buckets: Array<[string, string]> = [
      ['scratchOrgs', 'Scratch Org'],
      ['sandboxes', 'Sandbox'],
      ['nonScratchOrgs', 'Org'],
      ['devHubs', 'Dev Hub'],
      ['other', 'Other'],
    ];

    const seen = new Set<string>();
    const orgs: SfOrgInfo[] = [];

    for (const [key, label] of buckets) {
      const list = result[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item.username) continue;
        const dedupKey = `${item.alias ?? ''}::${item.username}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        orgs.push({
          alias: item.alias,
          username: item.username,
          type: label,
          isDefault: Boolean(item.isDefaultUsername),
        });
      }
    }
    return orgs;
  } catch {
    return [];
  }
}

export function createSfOrgListTool(workspaceRoot: string): ToolDefinition {
  return {
    name: 'sf_org_list',
    description: 'List authenticated Salesforce org aliases and usernames via sf CLI.',
    inputSchema: { type: 'object', properties: {} },
    execute: async () => {
      const orgs = await listAuthenticatedOrgs(workspaceRoot);
      return { count: orgs.length, orgs };
    },
  };
}

export function createSfCliTool(
  workspaceRoot: string,
  allowedOperations: SfCliOperation[],
  options?: SfCliToolOptions
): ToolDefinition {
  const allowedSet = new Set(allowedOperations);

  return {
    name: 'sf_cli',
    description: `Execute permitted Salesforce CLI operations (${allowedOperations.join(', ')}) without performing actual deployments. Validation operations are strictly scoped to worked-on files (omit sourceDir/sourceDirs to validate all worked-on files).`,
    inputSchema: toSchemaJson(SfCliInputSchema),
    execute: async (rawArgs) => {
      const args = SfCliInputSchema.parse(rawArgs);
      if (!allowedSet.has(args.operation)) {
        throw new Error(
          `OPERATION DENIED: "${args.operation}" is not permitted for this role. Allowed: ${allowedOperations.join(', ')}`
        );
      }

      const targetOrg = args.targetOrg ?? options?.defaultOrg;
      if (!targetOrg || !ORG_ALIAS_REGEX.test(targetOrg)) {
        throw new Error('Missing or invalid targetOrg. Provide a valid org alias or username.');
      }

      switch (args.operation) {
        case 'retrieve': {
          const sourceDir = sanitizeRelativeSourceDir(workspaceRoot, args.sourceDir ?? 'force-app');
          const res = await execSf(
            ['project', 'retrieve', 'start', '--source-dir', sourceDir, '--target-org', targetOrg, '--json'],
            workspaceRoot,
            120_000
          );
          if (res.exitCode === 0) {
            await markPathAsRetrieved(workspaceRoot, sourceDir, options?.retrievedFiles);
          }
          return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
        }

        case 'soql_query': {
          const query = args.query?.trim() ?? '';
          if (!/^SELECT\s+/i.test(query)) {
            throw new Error('soql_query requires a read-only SOQL query starting with SELECT.');
          }
          const res = await execSf(
            ['data', 'query', '--query', query, '--target-org', targetOrg, '--json'],
            workspaceRoot,
            90_000
          );
          return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
        }

        case 'describe_sobject': {
          const sobject = args.sobject?.trim() ?? '';
          if (!SOBJECT_REGEX.test(sobject)) {
            throw new Error(`Invalid SObject API name: "${sobject}".`);
          }
          const res = await execSf(
            ['sobject', 'describe', '--sobject', sobject, '--target-org', targetOrg, '--json'],
            workspaceRoot,
            90_000
          );
          return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
        }

        case 'validate': {
          const cliArgs = await buildScopedDeployArgs({
            subcommand: 'validate',
            workspaceRoot,
            sourceDir: args.sourceDir,
            sourceDirs: args.sourceDirs,
            allowedFiles: options?.allowedValidateFiles ?? [],
            actionLabel: 'VALIDATION',
            targetOrg,
          });
          cliArgs.push('--json');
          const res = await execSf(cliArgs, workspaceRoot, 180_000);
          return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
        }

        case 'validate_with_tests': {
          const cliArgs = await buildScopedDeployArgs({
            subcommand: 'validate',
            workspaceRoot,
            sourceDir: args.sourceDir,
            sourceDirs: args.sourceDirs,
            allowedFiles: options?.allowedValidateFiles ?? [],
            actionLabel: 'VALIDATION',
            targetOrg,
          });
          if (args.testClasses && args.testClasses.length > 0) {
            cliArgs.push('--test-level', 'RunSpecifiedTests', '--tests', ...args.testClasses);
          } else {
            cliArgs.push('--test-level', 'RunLocalTests');
          }
          cliArgs.push('--json');
          const res = await execSf(cliArgs, workspaceRoot, 240_000);
          return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
        }

        case 'run_apex_tests': {
          const tests = args.testClasses ?? [];
          if (tests.length === 0) {
            throw new Error('run_apex_tests requires at least one test class name in testClasses.');
          }
          const res = await execSf(
            [
              'apex',
              'run',
              'test',
              '--tests',
              ...tests,
              '--target-org',
              targetOrg,
              '--code-coverage',
              '--result-format',
              'json',
              '--wait',
              '10',
            ],
            workspaceRoot,
            240_000
          );
          return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
        }
      }
    },
  };
}

export function createSfDeployTool(
  workspaceRoot: string,
  approvedTargetOrg: string,
  options?: SfDeployToolOptions
): ToolDefinition {
  return {
    name: 'sf_deploy',
    description: `Deploy validated Salesforce metadata strictly for worked-on files to the human-approved target org ("${approvedTargetOrg}").`,
    inputSchema: toSchemaJson(SfDeployInputSchema),
    execute: async (rawArgs) => {
      const args = SfDeployInputSchema.parse(rawArgs);
      if (args.targetOrg !== approvedTargetOrg) {
        throw new Error(
          `DEPLOYMENT BLOCKED: Target org "${args.targetOrg}" does not match human-approved org "${approvedTargetOrg}".`
        );
      }

      const cliArgs = await buildScopedDeployArgs({
        subcommand: 'start',
        workspaceRoot,
        sourceDir: args.sourceDir,
        sourceDirs: args.sourceDirs,
        allowedFiles: options?.allowedDeployFiles ?? [],
        actionLabel: 'DEPLOYMENT',
        targetOrg: approvedTargetOrg,
      });

      cliArgs.push('--test-level', args.testLevel);
      if (args.testLevel === 'RunSpecifiedTests') {
        if (!args.testClasses || args.testClasses.length === 0) {
          throw new Error('RunSpecifiedTests requires non-empty testClasses.');
        }
        cliArgs.push('--tests', ...args.testClasses);
      }

      cliArgs.push('--json');
      const res = await execSf(cliArgs, workspaceRoot, 300_000);
      return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
    },
  };
}
