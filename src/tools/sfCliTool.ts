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
  query: z.string().optional(),
  sobject: z.string().optional(),
  testClasses: z.array(z.string().regex(TEST_NAME_REGEX)).optional(),
});

const SfDeployInputSchema = z.object({
  targetOrg: z.string().regex(ORG_ALIAS_REGEX),
  sourceDir: z.string().default('force-app'),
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
      const entries = await fs.readdir(full, { withFileTypes: true });
      for (const entry of entries) {
        const childRel = `${clean}/${entry.name}`.replace(/\/+/g, '/');
        let isDir = entry.isDirectory();
        if (!isDir && entry.isSymbolicLink()) {
          try {
            isDir = (await fs.stat(path.join(full, entry.name))).isDirectory();
          } catch {}
        }
        if (isDir) {
          await markPathAsRetrieved(workspaceRoot, childRel, retrievedFiles);
        } else {
          retrievedFiles.add(childRel);
        }
      }
    } else {
      const metaRel = `${clean}-meta.xml`;
      try {
        await fs.access(path.resolve(workspaceRoot, metaRel));
        retrievedFiles.add(metaRel);
      } catch {}
    }
  } catch {}
}

function parseJsonOrText(stdout: string, stderr: string, exitCode: number): unknown {
  const trimmed = stdout.trim();
  if (trimmed) {
    try {
      return JSON.parse(trimmed);
    } catch {}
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
    description: `Execute permitted Salesforce CLI operations (${allowedOperations.join(', ')}) without performing actual deployments.`,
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
          const sourceDir = sanitizeRelativeSourceDir(workspaceRoot, args.sourceDir ?? 'force-app');
          const res = await execSf(
            ['project', 'deploy', 'validate', '--source-dir', sourceDir, '--target-org', targetOrg, '--json'],
            workspaceRoot,
            180_000
          );
          return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
        }

        case 'validate_with_tests': {
          const sourceDir = sanitizeRelativeSourceDir(workspaceRoot, args.sourceDir ?? 'force-app');
          const cliArgs = ['project', 'deploy', 'validate', '--source-dir', sourceDir, '--target-org', targetOrg];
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

export function createSfDeployTool(workspaceRoot: string, approvedTargetOrg: string): ToolDefinition {
  return {
    name: 'sf_deploy',
    description: `Deploy validated Salesforce metadata strictly to the human-approved target org ("${approvedTargetOrg}").`,
    inputSchema: toSchemaJson(SfDeployInputSchema),
    execute: async (rawArgs) => {
      const args = SfDeployInputSchema.parse(rawArgs);
      if (args.targetOrg !== approvedTargetOrg) {
        throw new Error(
          `DEPLOYMENT BLOCKED: Target org "${args.targetOrg}" does not match human-approved org "${approvedTargetOrg}".`
        );
      }

      const sourceDir = sanitizeRelativeSourceDir(workspaceRoot, args.sourceDir);
      const cliArgs = [
        'project',
        'deploy',
        'start',
        '--source-dir',
        sourceDir,
        '--target-org',
        approvedTargetOrg,
        '--test-level',
        args.testLevel,
      ];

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
