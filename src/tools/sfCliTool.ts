import { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { SfCliOperation } from '../config/agentPolicies';
import { ToolDefinition } from '../core/hostAdapter';
import { execSf, execSfDeploy, toSchemaJson } from '../utils/processRunner';

const ORG_ALIAS_REGEX = /^[a-zA-Z0-9._@-]+$/;
const TEST_NAME_REGEX = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)?$/;
const SOBJECT_REGEX = /^[A-Za-z][A-Za-z0-9_]*(__c|__mdt|__e|__b)?$/;

export interface SfOrgInfo {
  alias?: string;
  username: string;
  type: string;
  isDefault?: boolean;
  isSandbox?: boolean;
  isScratch?: boolean;
  instanceUrl?: string;
}

/**
 * Returns true if the org metadata or identifier indicates a Production / Dev Hub org.
 * Production deployments are strictly prohibited by the harness.
 */
export function isProductionOrg(org: SfOrgInfo | undefined, orgIdentifier?: string): boolean {
  if (org) {
    if (org.isScratch || org.type === 'Scratch Org' || org.type === 'Sandbox' || org.isSandbox === true) {
      return false;
    }
    if (org.type === 'Dev Hub' || org.isSandbox === false) {
      return true;
    }
    const url = (org.instanceUrl ?? '').toLowerCase();
    if (url.includes('login.salesforce.com') || (url.includes('.my.salesforce.com') && !url.includes('.sandbox.'))) {
      return true;
    }
    if (org.type === 'Org') {
      return true;
    }
  }
  const id = (orgIdentifier ?? org?.alias ?? org?.username ?? '').trim().toLowerCase();
  if (/^(prod|production|prd)(-org)?$/i.test(id)) {
    return true;
  }
  return false;
}

export async function assertNotProductionOrg(workspaceRoot: string, targetOrg: string): Promise<void> {
  const orgs = await listAuthenticatedOrgs(workspaceRoot);
  const matched = orgs.find((o) => o.alias === targetOrg || o.username === targetOrg);
  if (isProductionOrg(matched, targetOrg)) {
    throw new Error(
      `PRODUCTION DEPLOYMENT BLOCKED: "${targetOrg}" is a Production/Dev Hub org. Deploying to production is disabled in this harness.`
    );
  }
}

export async function createEphemeralScratchOrg(
  workspaceRoot: string,
  options: {
    alias: string;
    definitionFile?: string;
    durationDays?: number;
  }
): Promise<{ alias: string; username?: string }> {
  const defFile = sanitizeRelativeSourceDir(workspaceRoot, options.definitionFile ?? 'config/project-scratch-def.json');
  const duration = Math.max(1, Math.min(30, options.durationDays ?? 7));
  const res = await execSf(
    [
      'org',
      'create',
      'scratch',
      '--definition-file',
      defFile,
      '--duration-days',
      String(duration),
      '--alias',
      options.alias,
      '--json',
    ],
    workspaceRoot,
    240_000
  );
  if (res.exitCode !== 0) {
    throw new Error(`Failed to create scratch org "${options.alias}": ${(res.stderr || res.stdout).slice(0, 600)}`);
  }
  try {
    const parsed = JSON.parse(res.stdout) as { result?: { username?: string } };
    return { alias: options.alias, username: parsed.result?.username };
  } catch {
    return { alias: options.alias };
  }
}

export async function deleteEphemeralScratchOrg(workspaceRoot: string, targetOrg: string): Promise<void> {
  if (!ORG_ALIAS_REGEX.test(targetOrg)) return;
  await execSf(['org', 'delete', 'scratch', '--target-org', targetOrg, '--no-prompt', '--json'], workspaceRoot, 120_000).catch(
    () => {}
  );
}

export interface SfCliToolOptions {
  defaultOrg?: string;
  retrievedFiles?: Set<string>;
  allowedValidateFiles?: Set<string>;
  defaultTestClasses?: string[];
}

export interface SfDeployToolOptions {
  allowedDeployFiles?: Iterable<string>;
  allowDestructiveChanges?: boolean;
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
  fieldFilter: z.string().optional(),
  testClasses: z.array(z.string().regex(TEST_NAME_REGEX)).optional(),
});

const SfDeployInputSchema = z.object({
  targetOrg: z.string().regex(ORG_ALIAS_REGEX),
  sourceDir: z.string().optional(),
  sourceDirs: z.array(z.string()).optional(),
  testLevel: z.enum(['NoTestRun', 'RunSpecifiedTests', 'RunLocalTests', 'RunAllTestsInOrg']).default('RunSpecifiedTests'),
  testClasses: z.array(z.string().regex(TEST_NAME_REGEX)).optional(),
  quickDeployJobId: z.string().regex(/^0Af[a-zA-Z0-9]{12,15}$/).optional(),
  destructiveManifestPath: z.string().optional(),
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

export function compressSoqlResult(parsed: unknown, maxRecords = 50): unknown {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const obj = parsed as {
    status?: number;
    result?: { totalSize?: number; done?: boolean; records?: Array<Record<string, unknown>> };
  };
  if (!obj.result?.records || !Array.isArray(obj.result.records)) return parsed;

  const cleaned = obj.result.records.slice(0, maxRecords).map((rec) => {
    const { attributes: _attr, ...rest } = rec;
    return rest;
  });
  return {
    status: obj.status ?? 0,
    totalSize: obj.result.totalSize ?? obj.result.records.length,
    done: obj.result.done ?? true,
    truncated: obj.result.records.length > maxRecords,
    records: cleaned,
  };
}

export function compressDeployValidationResult(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const obj = parsed as {
    status?: number;
    message?: string;
    result?: {
      success?: boolean;
      status?: string;
      numberComponentErrors?: number;
      numberTestErrors?: number;
      details?: {
        componentFailures?: unknown[];
        runTestResult?: {
          numTestsRun?: number;
          numFailures?: number;
          failures?: unknown[];
          codeCoverageWarnings?: unknown[];
        };
      };
    };
  };
  if (!obj.result) return parsed;
  const r = obj.result;
  return {
    status: obj.status,
    message: obj.message,
    success: r.success,
    deployStatus: r.status,
    numberComponentErrors: r.numberComponentErrors ?? 0,
    numberTestErrors: r.numberTestErrors ?? 0,
    componentFailures: (r.details?.componentFailures ?? []).slice(0, 30),
    testSummary: r.details?.runTestResult
      ? {
          numTestsRun: r.details.runTestResult.numTestsRun,
          numFailures: r.details.runTestResult.numFailures,
          failures: (r.details.runTestResult.failures ?? []).slice(0, 30),
          codeCoverageWarnings: (r.details.runTestResult.codeCoverageWarnings ?? []).slice(0, 20),
        }
      : undefined,
  };
}

export function compressApexTestResult(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const obj = parsed as {
    status?: number;
    message?: string;
    result?: {
      summary?: Record<string, unknown>;
      tests?: Array<{ FullName?: string; Outcome?: string; Message?: string; StackTrace?: string }>;
    };
  };
  if (!obj.result?.tests) return parsed;
  const failures = obj.result.tests
    .filter((t) => t.Outcome && t.Outcome !== 'Pass')
    .slice(0, 30);
  return {
    status: obj.status,
    message: obj.message,
    summary: obj.result.summary,
    failedTests: failures,
  };
}

export async function listAuthenticatedOrgs(workspaceRoot: string): Promise<SfOrgInfo[]> {
  const res = await execSf(['org', 'list', '--json'], workspaceRoot, 60_000);
  if (!res.stdout.trim()) return [];

  try {
    const parsed = JSON.parse(res.stdout) as {
      result?: Record<
        string,
        Array<{
          alias?: string;
          username?: string;
          isDefaultUsername?: boolean;
          isSandbox?: boolean;
          isScratch?: boolean;
          instanceUrl?: string;
        }>
      >;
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
        const isScratch = key === 'scratchOrgs' || Boolean(item.isScratch);
        const isSandbox =
          key === 'sandboxes' || isScratch ? true : typeof item.isSandbox === 'boolean' ? item.isSandbox : undefined;
        orgs.push({
          alias: item.alias,
          username: item.username,
          type: label,
          isDefault: Boolean(item.isDefaultUsername),
          isSandbox,
          isScratch,
          instanceUrl: item.instanceUrl,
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
  const describeCache = new Map<string, unknown>();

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
          const parsed = parseJsonOrText(res.stdout, res.stderr, res.exitCode) as {
            status?: number;
            result?: { files?: Array<{ fullName?: string; type?: string; filePath?: string; state?: string }> };
          };
          if (parsed && typeof parsed === 'object' && parsed.result?.files) {
            const MAX_RETRIEVE_FILES = 100;
            const allFiles = parsed.result.files;
            const truncated = allFiles.length > MAX_RETRIEVE_FILES;
            return {
              status: parsed.status ?? res.exitCode,
              totalFiles: allFiles.length,
              ...(truncated ? { truncated: true } : {}),
              files: allFiles.slice(0, MAX_RETRIEVE_FILES).map((f) => ({
                fullName: f.fullName,
                type: f.type,
                filePath: f.filePath,
                state: f.state,
              })),
            };
          }
          return parsed;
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
          return compressSoqlResult(parseJsonOrText(res.stdout, res.stderr, res.exitCode));
        }

        case 'describe_sobject': {
          const sobject = args.sobject?.trim() ?? '';
          if (!SOBJECT_REGEX.test(sobject)) {
            throw new Error(`Invalid SObject API name: "${sobject}".`);
          }
          const cacheKey = `${targetOrg}::${sobject}::${args.fieldFilter?.trim().toLowerCase() ?? ''}`;
          if (describeCache.has(cacheKey)) {
            return describeCache.get(cacheKey);
          }
          const res = await execSf(
            ['sobject', 'describe', '--sobject', sobject, '--target-org', targetOrg, '--json'],
            workspaceRoot,
            90_000
          );
          const parsed = parseJsonOrText(res.stdout, res.stderr, res.exitCode) as {
            result?: {
              name?: string;
              label?: string;
              custom?: boolean;
              fields?: Array<{
                name?: string;
                label?: string;
                type?: string;
                nillable?: boolean;
                custom?: boolean;
                referenceTo?: string[];
              }>;
            };
          };
          if (parsed?.result?.fields) {
            const MAX_DESCRIBE_FIELDS = 80;
            const filterLower = args.fieldFilter?.trim().toLowerCase();
            const filteredFields = filterLower
              ? parsed.result.fields.filter(
                  (f) =>
                    (f.name ?? '').toLowerCase().includes(filterLower) ||
                    (f.label ?? '').toLowerCase().includes(filterLower)
                )
              : parsed.result.fields;
            const truncated = filteredFields.length > MAX_DESCRIBE_FIELDS;
            const orderedFields = truncated
              ? [
                  ...filteredFields.filter((f) => f.custom || f.nillable === false),
                  ...filteredFields.filter((f) => !f.custom && f.nillable !== false),
                ].slice(0, MAX_DESCRIBE_FIELDS)
              : filteredFields;
            const resultPayload = {
              name: parsed.result.name ?? sobject,
              label: parsed.result.label,
              custom: parsed.result.custom,
              totalFieldCount: parsed.result.fields.length,
              returnedFieldCount: orderedFields.length,
              ...(truncated
                ? { truncated: true, hint: 'Pass fieldFilter to inspect specific fields.' }
                : {}),
              fields: orderedFields.map((f) => ({
                name: f.name,
                label: f.label,
                type: f.type,
                ...(f.referenceTo?.length ? { referenceTo: f.referenceTo } : {}),
                ...(f.nillable === false ? { required: true } : {}),
                ...(f.custom ? { custom: true } : {}),
              })),
            };
            describeCache.set(cacheKey, resultPayload);
            return resultPayload;
          }
          return parsed;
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
          const res = await execSfDeploy(cliArgs, workspaceRoot, { targetOrg, waitMinutes: 30 });
          return compressDeployValidationResult(parseJsonOrText(res.stdout, res.stderr, res.exitCode));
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
          const testsToRun =
            args.testClasses && args.testClasses.length > 0
              ? args.testClasses
              : options?.defaultTestClasses ?? [];
          if (testsToRun.length === 0) {
            throw new Error(
              'validate_with_tests requires testClasses (or package testClassNames) and never falls back to RunLocalTests.'
            );
          }
          cliArgs.push('--test-level', 'RunSpecifiedTests', '--tests', ...testsToRun);
          cliArgs.push('--json');
          const res = await execSfDeploy(cliArgs, workspaceRoot, { targetOrg, waitMinutes: 45 });
          return compressDeployValidationResult(parseJsonOrText(res.stdout, res.stderr, res.exitCode));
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
          return compressApexTestResult(parseJsonOrText(res.stdout, res.stderr, res.exitCode));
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
      await assertNotProductionOrg(workspaceRoot, approvedTargetOrg);

      if (args.quickDeployJobId) {
        const quickArgs = [
          'project',
          'deploy',
          'quick',
          '--job-id',
          args.quickDeployJobId,
          '--target-org',
          approvedTargetOrg,
          '--json',
        ];
        const res = await execSfDeploy(quickArgs, workspaceRoot, { targetOrg: approvedTargetOrg, waitMinutes: 30 });
        return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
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

      if (args.destructiveManifestPath) {
        if (!options?.allowDestructiveChanges) {
          throw new Error(
            'DESTRUCTIVE DEPLOY BLOCKED: destructiveManifestPath requires explicit human approval (allowDestructiveChanges).'
          );
        }
        const safeManifest = sanitizeRelativeSourceDir(workspaceRoot, args.destructiveManifestPath);
        cliArgs.push('--post-destructive-changes', safeManifest);
      }

      cliArgs.push('--json');
      const res = await execSfDeploy(cliArgs, workspaceRoot, { targetOrg: approvedTargetOrg, waitMinutes: 45 });
      return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
    },
  };
}
