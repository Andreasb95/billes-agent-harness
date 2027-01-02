import { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import { SfCliOperation } from '../config/agentPolicies';
import { ToolDefinition } from '../core/hostAdapter';
import { getSpecsDir } from '../core/specStore';
import { execSf, execSfDeploy, toSchemaJson } from '../utils/processRunner';
import { loadSfdxProjectInfo, resolveSourceDirsOrManifestArgs } from '../utils/sfdxProject';
import { wrapUntrustedExternalContent } from '../utils/untrustedContent';
import {
  ORG_ALIAS_REGEX,
  assertNotProductionOrg,
  fetchOrgLimits,
  isProductionOrg,
} from './sfOrgUtils';
import {
  compressAgentTestResult,
  compressApexTestResult,
  compressDeployValidationResult,
  compressSoqlResult,
  parseJsonOrText,
} from './sfOutputFormatter';
import {
  detectLocalDependencyHints,
  expandValidationScopeWithApexDependencies,
} from './validationScope';

export {
  assertNotProductionOrg,
  createEphemeralScratchOrg,
  createSfOrgListTool,
  deleteEphemeralScratchOrg,
  evaluateOrgHealthLimits,
  fetchOrgLimits,
  isProductionOrg,
  listAuthenticatedOrgs,
  type OrgHealthAssessment,
  type SfOrgInfo,
  type SfOrgLimit,
} from './sfOrgUtils';
export {
  compressAgentTestResult,
  compressApexTestResult,
  compressDeployValidationResult,
  compressSoqlResult,
} from './sfOutputFormatter';

const TEST_NAME_REGEX = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)?$/;
const SOBJECT_REGEX = /^[A-Za-z][A-Za-z0-9_]*(__c|__mdt|__e|__b)?$/;
const APEX_LOG_ID_REGEX = /^07L[a-zA-Z0-9]{12,15}$/;
const METADATA_TYPE_REGEX = /^[A-Za-z][A-Za-z0-9_]{1,63}$/;
const METADATA_SPEC_REGEX = /^[A-Za-z][A-Za-z0-9_]+:[A-Za-z0-9_./$-]+$/;
const MAX_RETRIEVE_METADATA_SPECS = 20;

const IMPORTANT_DEBUG_LOG_EVENT_REGEX =
  /\|(?:FATAL_ERROR|EXCEPTION_THROWN|USER_DEBUG|FLOW_ELEMENT_ERROR|VALIDATION_FAIL|DML_BEGIN|SOQL_EXECUTE_BEGIN|LIMIT_USAGE_FOR_NS)\b/;
const MULTILINE_DEBUG_LOG_EVENT_REGEX =
  /\|(?:FATAL_ERROR|EXCEPTION_THROWN|FLOW_ELEMENT_ERROR|VALIDATION_FAIL|LIMIT_USAGE_FOR_NS)\b/;
const TIMESTAMP_LINE_REGEX = /^\d{2}:\d{2}:\d{2}/;

/**
 * Compresses verbose Salesforce Apex debug logs to token-efficient excerpts
 * preserving critical error, debug, DML/SOQL, and governor limit lines.
 */
export function compressApexDebugLog(rawLog: string, maxLines = 120): string {
  if (!rawLog || !rawLog.trim()) {
    return '';
  }
  const limit = Math.max(1, Math.floor(maxLines));
  const rawLines = rawLog.split(/\r?\n/);
  const kept: string[] = [];
  let inContinuation = false;

  for (const line of rawLines) {
    if (IMPORTANT_DEBUG_LOG_EVENT_REGEX.test(line)) {
      kept.push(line);
      inContinuation = MULTILINE_DEBUG_LOG_EVENT_REGEX.test(line);
      continue;
    }

    if (inContinuation) {
      if (!line.trim() || TIMESTAMP_LINE_REGEX.test(line)) {
        inContinuation = false;
      } else {
        kept.push(line);
      }
    }
  }

  if (kept.length === 0) {
    return `[compressed: 0 matching error/debug/limit lines in ${rawLines.length} log lines]`;
  }

  if (kept.length <= limit) {
    return kept.join('\n');
  }

  if (limit === 1) {
    return kept[0];
  }

  // Keep both head and tail so final FATAL_ERROR / LIMIT_USAGE_FOR_NS lines are preserved
  const available = limit - 1;
  const headCount = Math.max(1, Math.floor(available * 0.6));
  const tailCount = available - headCount;
  const omitted = kept.length - available;
  const head = kept.slice(0, headCount);
  const tail = tailCount > 0 ? kept.slice(-tailCount) : [];
  return [...head, `... (${omitted} matching log lines omitted) ...`, ...tail].join('\n');
}

export function validateMetadataSpecs(specs: string[]): string[] {
  if (specs.length > MAX_RETRIEVE_METADATA_SPECS) {
    throw new Error(
      `RETRIEVE BLOCKED: metadataSpecs supports at most ${MAX_RETRIEVE_METADATA_SPECS} entries (received ${specs.length}).`
    );
  }
  const validated: string[] = [];
  for (const rawSpec of specs) {
    const spec = rawSpec.trim();
    if (!METADATA_SPEC_REGEX.test(spec)) {
      throw new Error(
        `RETRIEVE BLOCKED: Invalid metadataSpec "${rawSpec}". Use explicit "Type:Member" format without wildcards (*).`
      );
    }
    validated.push(spec);
  }
  return Array.from(new Set(validated));
}

export function buildRetrieveMetadataArgs(specs: string[]): string[] {
  const validated = validateMetadataSpecs(specs);
  return validated.flatMap((spec) => ['--metadata', spec]);
}

function extractApexLogStrings(parsed: unknown): string[] {
  if (typeof parsed === 'string') {
    return parsed.trim() ? [parsed] : [];
  }
  if (!parsed || typeof parsed !== 'object') {
    return [];
  }
  const obj = parsed as { result?: unknown };
  const result = obj.result;
  if (typeof result === 'string') {
    return result.trim() ? [result] : [];
  }
  if (Array.isArray(result)) {
    const logs: string[] = [];
    for (const item of result) {
      if (typeof item === 'string' && item.trim()) {
        logs.push(item);
      } else if (item && typeof item === 'object' && typeof (item as { log?: unknown }).log === 'string') {
        logs.push((item as { log: string }).log);
      }
    }
    return logs;
  }
  if (result && typeof result === 'object' && typeof (result as { log?: unknown }).log === 'string') {
    return [(result as { log: string }).log];
  }
  return [];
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

const ALL_SF_CLI_OPERATIONS = [
  'retrieve',
  'soql_query',
  'describe_sobject',
  'validate',
  'validate_with_tests',
  'run_apex_tests',
  'run_agent_tests',
  'org_limits',
  'apex_logs',
  'apex_run',
  'list_metadata',
  'sobject_list',
] as const;

const SfCliInputSchema = z.object({
  operation: z.enum(ALL_SF_CLI_OPERATIONS),
  targetOrg: z.string().regex(ORG_ALIAS_REGEX).optional(),
  sourceDir: z.string().optional(),
  sourceDirs: z.array(z.string()).optional(),
  metadataSpecs: z.array(z.string()).optional(),
  query: z.string().optional(),
  sobject: z.string().optional(),
  fieldFilter: z.string().optional(),
  customOnly: z.boolean().optional(),
  offset: z.number().int().min(0).optional(),
  testClasses: z.array(z.string().regex(TEST_NAME_REGEX)).optional(),
  agentTestApiName: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional(),
  logId: z.string().optional(),
  number: z.number().int().min(1).max(10).optional(),
  apexCode: z.string().optional(),
  metadataType: z.string().optional(),
  nameFilter: z.string().optional(),
});

/**
 * Builds a role-scoped Zod schema for `sf_cli` containing only permitted operations
 * and the optional parameters applicable to those operations, reducing per-turn tool schema tokens.
 */
export function buildScopedSfCliSchema(
  allowedOps: ReadonlyArray<SfCliOperation | 'org_limits'>
): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const uniqueOps = Array.from(new Set(allowedOps));
  if (uniqueOps.length === 0) {
    return SfCliInputSchema as unknown as z.ZodObject<Record<string, z.ZodTypeAny>>;
  }
  const opSet = new Set<string>(uniqueOps);
  const shape: Record<string, z.ZodTypeAny> = {
    operation: z.enum(uniqueOps as [string, ...string[]]),
    targetOrg: z.string().regex(ORG_ALIAS_REGEX).optional(),
  };

  const hasRetrieve = opSet.has('retrieve');
  const hasValidate = opSet.has('validate') || opSet.has('validate_with_tests');
  if (hasRetrieve || hasValidate) {
    shape.sourceDir = z.string().optional();
    shape.sourceDirs = z.array(z.string()).optional();
  }
  if (hasRetrieve) {
    shape.metadataSpecs = z.array(z.string()).optional();
  }
  if (opSet.has('soql_query')) {
    shape.query = z.string().optional();
  }
  if (opSet.has('describe_sobject') || opSet.has('sobject_list')) {
    shape.sobject = z.string().optional();
  }
  if (opSet.has('describe_sobject')) {
    shape.fieldFilter = z.string().optional();
    shape.customOnly = z.boolean().optional();
    shape.offset = z.number().int().min(0).optional();
  }
  if (opSet.has('validate_with_tests') || opSet.has('run_apex_tests')) {
    shape.testClasses = z.array(z.string().regex(TEST_NAME_REGEX)).optional();
  }
  if (opSet.has('run_agent_tests')) {
    shape.agentTestApiName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/).optional();
  }
  if (opSet.has('apex_logs')) {
    shape.logId = z.string().optional();
    shape.number = z.number().int().min(1).max(10).optional();
  }
  if (opSet.has('apex_run')) {
    shape.apexCode = z.string().optional();
  }
  if (opSet.has('list_metadata')) {
    shape.metadataType = z.string().optional();
  }
  if (opSet.has('list_metadata') || opSet.has('sobject_list')) {
    shape.nameFilter = z.string().optional();
  }

  return z.object(shape);
}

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
  if (entry.isDirectory()) {
    return 'dir';
  }
  if (entry.isFile()) {
    return 'file';
  }
  if (entry.isSymbolicLink()) {
    try {
      const stat = await fs.stat(fullPath);
      if (stat.isDirectory()) {
        return 'dir';
      }
      if (stat.isFile()) {
        return 'file';
      }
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
    const allowedList = Array.from(normalizedAllowed);
    const existingAllowed: string[] = [];
    const STAT_BATCH_SIZE = 32;
    for (let i = 0; i < allowedList.length; i += STAT_BATCH_SIZE) {
      const batch = allowedList.slice(i, i + STAT_BATCH_SIZE);
      const existsFlags = await Promise.all(
        batch.map((rel) =>
          fs
            .stat(path.resolve(workspaceRoot, rel))
            .then(() => true)
            .catch(() => false)
        )
      );
      for (let j = 0; j < batch.length; j += 1) {
        if (existsFlags[j]) {
          existingAllowed.push(batch[j]);
        }
      }
    }
    if (existingAllowed.length === 0) {
      return allowedList;
    }
    return existingAllowed;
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

async function attachValidationScopeMetadata(params: {
  formatted: unknown;
  workspaceRoot: string;
  allowedValidateFiles: Iterable<string>;
  validationScope: string[];
  addedDependencies: string[];
}): Promise<unknown> {
  if (!params.formatted || typeof params.formatted !== 'object') {
    return params.formatted;
  }
  const payload = params.formatted as Record<string, unknown>;
  const failures = Array.isArray(payload.componentFailures) ? payload.componentFailures : [];
  const localDependencyHints =
    payload.success === false && failures.length > 0
      ? await detectLocalDependencyHints({
          workspaceRoot: params.workspaceRoot,
          failures,
          allowedFiles: params.allowedValidateFiles,
        })
      : [];
  return {
    ...payload,
    ...(payload.success === true ? {} : { validationScope: params.validationScope }),
    ...(params.addedDependencies.length > 0 ? { addedDependencies: params.addedDependencies } : {}),
    ...(localDependencyHints.length > 0 ? { localDependencyHints } : {}),
  };
}

async function buildScopedDeployArgs(params: {
  subcommand: 'validate' | 'start';
  workspaceRoot: string;
  sourceDir?: string;
  sourceDirs?: string[];
  allowedFiles: Iterable<string>;
  actionLabel: string;
  targetOrg: string;
}): Promise<{
  cliArgs: string[];
  validationScope: string[];
  addedDependencies: string[];
  cleanup: () => Promise<void>;
}> {
  const requestedPaths = [...(params.sourceDirs ?? []), ...(params.sourceDir ? [params.sourceDir] : [])];
  const scopedDirs = await resolveScopedSourceDirs(
    params.workspaceRoot,
    requestedPaths.length > 0 ? requestedPaths : undefined,
    params.allowedFiles,
    params.actionLabel
  );

  let validationScope = scopedDirs;
  let addedDependencies: string[] = [];
  if (params.subcommand === 'validate') {
    const expanded = await expandValidationScopeWithApexDependencies({
      workspaceRoot: params.workspaceRoot,
      requestedPaths: scopedDirs,
      allowedFiles: params.allowedFiles,
      includeAllowedMetadata: true,
      includeAllAllowedWorkedFiles: true,
    });
    validationScope = expanded.validationPaths;
    addedDependencies = expanded.addedAllowedDependencies;
  }

  const resolvedArgs = await resolveSourceDirsOrManifestArgs(params.workspaceRoot, validationScope);
  const cliArgs = ['project', 'deploy', params.subcommand, ...resolvedArgs.args, '--target-org', params.targetOrg];
  return { cliArgs, validationScope, addedDependencies, cleanup: resolvedArgs.cleanup };
}

async function markPathAsRetrieved(
  workspaceRoot: string,
  relPath: string,
  retrievedFiles?: Set<string>
): Promise<void> {
  if (!retrievedFiles) {
    return;
  }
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

export interface RawSObjectDescribeField {
  name?: string;
  label?: string;
  type?: string;
  nillable?: boolean;
  custom?: boolean;
  referenceTo?: string[];
}

export interface RawSObjectDescribePayload {
  result?: {
    name?: string;
    label?: string;
    custom?: boolean;
    fields?: RawSObjectDescribeField[];
  };
}

export interface DescribeSObjectFilterOptions {
  fieldFilter?: string;
  customOnly?: boolean;
  offset?: number;
}

export function formatSObjectDescribeResult(
  parsed: RawSObjectDescribePayload,
  sobject: string,
  opts?: DescribeSObjectFilterOptions
): unknown {
  if (!parsed?.result?.fields) {
    return parsed;
  }
  const MAX_DESCRIBE_FIELDS = 50;
  const filterLower = opts?.fieldFilter?.trim().toLowerCase();
  let filteredFields = opts?.customOnly
    ? parsed.result.fields.filter((f) => Boolean(f.custom))
    : parsed.result.fields;
  if (filterLower) {
    filteredFields = filteredFields.filter(
      (f) =>
        (f.name ?? '').toLowerCase().includes(filterLower) ||
        (f.label ?? '').toLowerCase().includes(filterLower)
    );
  }
  const sortedFields = [
    ...filteredFields.filter((f) => f.custom || f.nillable === false),
    ...filteredFields.filter((f) => !f.custom && f.nillable !== false),
  ];
  const offset = opts?.offset ?? 0;
  const orderedFields = sortedFields.slice(offset, offset + MAX_DESCRIBE_FIELDS);
  const hasMore = offset + orderedFields.length < sortedFields.length;
  return {
    name: parsed.result.name ?? sobject,
    label: parsed.result.label,
    custom: parsed.result.custom,
    totalFieldCount: parsed.result.fields.length,
    matchedFieldCount: sortedFields.length,
    offset,
    returnedFieldCount: orderedFields.length,
    ...(hasMore
      ? {
          truncated: true,
          nextOffset: offset + orderedFields.length,
          hint: `Pass offset=${offset + orderedFields.length}, customOnly=true, or fieldFilter to inspect remaining fields.`,
        }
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
}

export async function describeSObjectWithCache(
  cache: Map<string, RawSObjectDescribePayload>,
  targetOrg: string,
  sobject: string,
  fetcher: () => Promise<RawSObjectDescribePayload>,
  opts?: DescribeSObjectFilterOptions
): Promise<unknown> {
  const cacheKey = `${targetOrg}::${sobject.toLowerCase()}`;
  let parsed = cache.get(cacheKey);
  if (!parsed) {
    parsed = await fetcher();
    if (parsed?.result?.fields) {
      cache.set(cacheKey, parsed);
    }
  }
  return formatSObjectDescribeResult(parsed, sobject, opts);
}

function sanitizeDestructiveManifestPath(workspaceRoot: string, manifestPath: string): string {
  const trimmed = manifestPath.trim();
  if (!trimmed || trimmed.includes('..')) {
    throw new Error(`Invalid destructiveManifestPath "${manifestPath}": path traversal is not allowed.`);
  }
  if (path.isAbsolute(trimmed)) {
    const resolved = path.resolve(trimmed);
    const resolvedRoot = path.resolve(workspaceRoot);
    const resolvedSpecsDir = path.resolve(getSpecsDir(workspaceRoot));
    const inWorkspace = resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep);
    const inSpecsDir = resolved === resolvedSpecsDir || resolved.startsWith(resolvedSpecsDir + path.sep);
    if (!inWorkspace && !inSpecsDir) {
      throw new Error(`destructiveManifestPath "${manifestPath}" escapes workspace and handoff storage.`);
    }
    return resolved;
  }
  return sanitizeRelativeSourceDir(workspaceRoot, trimmed);
}

export function createSfCliTool(
  workspaceRoot: string,
  allowedOperations: Array<SfCliOperation | 'org_limits'>,
  options?: SfCliToolOptions
): ToolDefinition {
  const allowedSet = new Set<string>(allowedOperations);
  const describeCache = new Map<string, RawSObjectDescribePayload>();
  const effectiveOperations: Array<SfCliOperation | 'org_limits'> =
    allowedOperations.length > 0 && !allowedSet.has('org_limits')
      ? [...allowedOperations, 'org_limits']
      : allowedOperations;

  return {
    name: 'sf_cli',
    description: `Execute permitted Salesforce CLI operations (${effectiveOperations.join(', ')}) without performing actual deployments. Retrieve and validation operations are strictly scoped to specific files/components (broad "force-app" root retrieves are blocked; omit sourceDir/sourceDirs to target scoped worked-on files).`,
    inputSchema: toSchemaJson(buildScopedSfCliSchema(effectiveOperations)),
    execute: async (rawArgs) => {
      const args = SfCliInputSchema.parse(rawArgs);
      const isPermitted =
        allowedSet.has(args.operation) || (args.operation === 'org_limits' && allowedOperations.length > 0);
      if (!isPermitted) {
        throw new Error(
          `OPERATION DENIED: "${args.operation}" is not permitted for this role. Allowed: ${effectiveOperations.join(', ')}`
        );
      }

      const targetOrg = args.targetOrg ?? options?.defaultOrg;
      if (!targetOrg || !ORG_ALIAS_REGEX.test(targetOrg)) {
        throw new Error('Missing or invalid targetOrg. Provide a valid org alias or username.');
      }

      switch (args.operation) {
        case 'retrieve': {
          const requestedPaths = [...(args.sourceDirs ?? []), ...(args.sourceDir ? [args.sourceDir] : [])];
          const hasMetadataSpecs = Array.isArray(args.metadataSpecs) && args.metadataSpecs.length > 0;

          if (hasMetadataSpecs && requestedPaths.length > 0) {
            throw new Error(
              'RETRIEVE BLOCKED: Cannot combine metadataSpecs with sourceDir/sourceDirs in a single retrieve call.'
            );
          }

          let res;
          let uniqueRetrieveDirs: string[] = [];

          if (hasMetadataSpecs) {
            const metadataArgs = buildRetrieveMetadataArgs(args.metadataSpecs!);
            const retrieveArgs = ['project', 'retrieve', 'start', ...metadataArgs, '--target-org', targetOrg, '--json'];
            res = await execSf(retrieveArgs, workspaceRoot, 120_000);
          } else {
            let retrieveDirs: string[];
            if (requestedPaths.length > 0) {
              const sfdxInfo = await loadSfdxProjectInfo(workspaceRoot);
              const blockedRoots = new Set<string>(['.']);
              const broadTypeDirs = [
                'classes',
                'triggers',
                'objects',
                'flows',
                'lwc',
                'permissionsets',
                'layouts',
                'profiles',
                'flexipages',
              ];
              for (const pkgDir of sfdxInfo.packageDirs) {
                const cleanPkg = pkgDir.replace(/\/+$/, '');
                blockedRoots.add(cleanPkg);
                blockedRoots.add(`${cleanPkg}/main`);
                blockedRoots.add(`${cleanPkg}/main/default`);
                for (const tDir of broadTypeDirs) {
                  blockedRoots.add(`${cleanPkg}/main/default/${tDir}`);
                }
              }
              retrieveDirs = requestedPaths.map((p) => {
                const clean = sanitizeRelativeSourceDir(workspaceRoot, p).replace(/\/+$/, '');
                if (blockedRoots.has(clean)) {
                  throw new Error(
                    `RETRIEVE BLOCKED: "${clean}" is too broad and causes 120s+ timeouts. Pass specific file or component paths via sourceDir/sourceDirs.`
                  );
                }
                return clean;
              });
            } else if (options?.allowedValidateFiles && options.allowedValidateFiles.size > 0) {
              retrieveDirs = Array.from(options.allowedValidateFiles).map((p) =>
                sanitizeRelativeSourceDir(workspaceRoot, p)
              );
            } else {
              throw new Error(
                'RETRIEVE BLOCKED: Provide specific file or component path(s) via sourceDir, sourceDirs, or metadataSpecs (omitting them is only allowed when package files are pre-scoped).'
              );
            }

            uniqueRetrieveDirs = Array.from(new Set(retrieveDirs));
            const resolvedRetrieve = await resolveSourceDirsOrManifestArgs(workspaceRoot, uniqueRetrieveDirs);
            const retrieveArgs = ['project', 'retrieve', 'start', ...resolvedRetrieve.args, '--target-org', targetOrg, '--json'];

            try {
              res = await execSf(retrieveArgs, workspaceRoot, 120_000);
            } finally {
              await resolvedRetrieve.cleanup();
            }
          }

          if (res.exitCode === 0) {
            for (const dir of uniqueRetrieveDirs) {
              await markPathAsRetrieved(workspaceRoot, dir, options?.retrievedFiles);
            }
          }
          const parsed = parseJsonOrText(res.stdout, res.stderr, res.exitCode) as {
            status?: number;
            result?: { files?: Array<{ fullName?: string; type?: string; filePath?: string; state?: string }> };
          };
          if (res.exitCode === 0 && hasMetadataSpecs && options?.retrievedFiles && parsed?.result?.files) {
            const resolvedRoot = path.resolve(workspaceRoot);
            for (const f of parsed.result.files) {
              if (f.filePath) {
                const rel = path.isAbsolute(f.filePath)
                  ? path.relative(resolvedRoot, f.filePath)
                  : f.filePath;
                const cleanRel = rel.replace(/\\/g, '/').replace(/^\/+/, '');
                if (cleanRel && !cleanRel.startsWith('..')) {
                  options.retrievedFiles.add(cleanRel);
                }
              }
            }
          }
          if (parsed && typeof parsed === 'object' && parsed.result?.files) {
            const MAX_RETRIEVE_FILES = 60;
            const resolvedRoot = path.resolve(workspaceRoot);
            const allFiles = parsed.result.files;
            const truncated = allFiles.length > MAX_RETRIEVE_FILES;
            return {
              status: parsed.status ?? res.exitCode,
              totalFiles: allFiles.length,
              ...(truncated ? { truncated: true } : {}),
              files: allFiles.slice(0, MAX_RETRIEVE_FILES).map((f) => {
                let filePath = f.filePath;
                if (filePath) {
                  const rel = path.isAbsolute(filePath) ? path.relative(resolvedRoot, filePath) : filePath;
                  filePath = rel.replace(/\\/g, '/').replace(/^\/+/, '');
                }
                return {
                  fullName: f.fullName,
                  type: f.type,
                  filePath,
                  state: f.state,
                };
              }),
            };
          }
          return parsed;
        }

        case 'soql_query': {
          const rawQuery = args.query?.trim() ?? '';
          if (!/^SELECT\s+/i.test(rawQuery)) {
            throw new Error('soql_query requires a read-only SOQL query starting with SELECT.');
          }
          const withoutStrings = rawQuery.replace(/'(?:\\.|[^'\\])*'/g, "''");
          if (withoutStrings.includes(';')) {
            throw new Error('soql_query rejects semicolons (only a single read-only SELECT statement is allowed).');
          }
          const hasLimit = /\bLIMIT\s+\d+\b/i.test(withoutStrings);
          const hasAggregate = /\b(?:COUNT|SUM|AVG|MIN|MAX)\s*\(|\bGROUP\s+BY\b/i.test(withoutStrings);
          const guardedQuery = !hasLimit && !hasAggregate ? `${rawQuery} LIMIT 200` : rawQuery;
          const res = await execSf(
            ['data', 'query', '--query', guardedQuery, '--target-org', targetOrg, '--json'],
            workspaceRoot,
            90_000
          );
          const compressed = compressSoqlResult(parseJsonOrText(res.stdout, res.stderr, res.exitCode));
          const serialized = typeof compressed === 'string' ? compressed : JSON.stringify(compressed);
          const guarded = wrapUntrustedExternalContent(serialized, {
            source: 'salesforce_soql_query',
            label: targetOrg,
          });
          return guarded.wrapped;
        }

        case 'describe_sobject': {
          const sobject = args.sobject?.trim() ?? '';
          if (!SOBJECT_REGEX.test(sobject)) {
            throw new Error(`Invalid SObject API name: "${sobject}".`);
          }
          return describeSObjectWithCache(
            describeCache,
            targetOrg,
            sobject,
            async () => {
              const res = await execSf(
                ['sobject', 'describe', '--sobject', sobject, '--target-org', targetOrg, '--json'],
                workspaceRoot,
                90_000
              );
              return parseJsonOrText(res.stdout, res.stderr, res.exitCode) as RawSObjectDescribePayload;
            },
            {
              fieldFilter: args.fieldFilter,
              customOnly: args.customOnly,
              offset: args.offset,
            }
          );
        }

        case 'validate': {
          const allowedValidateFiles = options?.allowedValidateFiles ?? [];
          const { cliArgs, validationScope, addedDependencies, cleanup } = await buildScopedDeployArgs({
            subcommand: 'validate',
            workspaceRoot,
            sourceDir: args.sourceDir,
            sourceDirs: args.sourceDirs,
            allowedFiles: allowedValidateFiles,
            actionLabel: 'VALIDATION',
            targetOrg,
          });
          cliArgs.push('--json');
          let res;
          try {
            res = await execSfDeploy(cliArgs, workspaceRoot, { targetOrg, waitMinutes: 30 });
          } finally {
            await cleanup();
          }
          const formatted = compressDeployValidationResult(parseJsonOrText(res.stdout, res.stderr, res.exitCode), {
            scopedFiles: allowedValidateFiles,
            scopedTestClasses: options?.defaultTestClasses,
          });
          return attachValidationScopeMetadata({
            formatted,
            workspaceRoot,
            allowedValidateFiles,
            validationScope,
            addedDependencies,
          });
        }

        case 'validate_with_tests': {
          const allowedValidateFiles = options?.allowedValidateFiles ?? [];
          const { cliArgs, validationScope, addedDependencies, cleanup } = await buildScopedDeployArgs({
            subcommand: 'validate',
            workspaceRoot,
            sourceDir: args.sourceDir,
            sourceDirs: args.sourceDirs,
            allowedFiles: allowedValidateFiles,
            actionLabel: 'VALIDATION',
            targetOrg,
          });
          const testsToRun =
            args.testClasses && args.testClasses.length > 0
              ? args.testClasses
              : options?.defaultTestClasses ?? [];
          if (testsToRun.length === 0) {
            await cleanup();
            throw new Error(
              'validate_with_tests requires testClasses (or package testClassNames) and never falls back to RunLocalTests.'
            );
          }
          cliArgs.push('--test-level', 'RunSpecifiedTests', '--tests', ...testsToRun);
          cliArgs.push('--json');
          let res;
          try {
            res = await execSfDeploy(cliArgs, workspaceRoot, { targetOrg, waitMinutes: 45 });
          } finally {
            await cleanup();
          }
          const formatted = compressDeployValidationResult(parseJsonOrText(res.stdout, res.stderr, res.exitCode), {
            scopedFiles: allowedValidateFiles,
            scopedTestClasses: testsToRun,
          });
          return attachValidationScopeMetadata({
            formatted,
            workspaceRoot,
            allowedValidateFiles,
            validationScope,
            addedDependencies,
          });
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
          const formatted = compressApexTestResult(parseJsonOrText(res.stdout, res.stderr, res.exitCode), {
            scopedFiles: options?.allowedValidateFiles,
            scopedTestClasses: tests,
          });
          if (formatted && typeof formatted === 'object') {
            return {
              warning:
                'run_apex_tests runs against the target org’s currently deployed code, NOT un-deployed local changes. Use validate_with_tests to validate local changes.',
              ...(formatted as Record<string, unknown>),
            };
          }
          return formatted;
        }

        case 'run_agent_tests': {
          const cliArgs = [
            'agent',
            'test',
            'run',
            ...(args.agentTestApiName ? ['--api-name', args.agentTestApiName] : []),
            '--target-org',
            targetOrg,
            '--result-format',
            'json',
            '--wait',
            '10',
          ];
          const res = await execSf(cliArgs, workspaceRoot, 240_000);
          return compressAgentTestResult(parseJsonOrText(res.stdout, res.stderr, res.exitCode));
        }

        case 'org_limits': {
          const health = await fetchOrgLimits(targetOrg, workspaceRoot);
          const keyLimitNames = new Set([
            'DailyApiRequests',
            'DataStorageMB',
            'FileStorageMB',
            'DailyAsyncApexExecutions',
            'DailyBulkApiRequests',
          ]);
          const keyLimits = health.limits.filter((l) => keyLimitNames.has(l.name));
          const topUsedLimits = [...health.limits]
            .filter((l) => !keyLimitNames.has(l.name) && l.max > 0 && l.usedPct > 0)
            .sort((a, b) => b.usedPct - a.usedPct)
            .slice(0, 10);
          return {
            targetOrg,
            ok: health.ok,
            critical: health.critical,
            warnings: health.warnings,
            keyLimits,
            topUsedLimits,
            totalLimitsChecked: health.limits.length,
          };
        }

        case 'apex_logs': {
          if (args.logId !== undefined) {
            const logId = args.logId.trim();
            if (!APEX_LOG_ID_REGEX.test(logId)) {
              throw new Error(
                `Invalid Apex logId "${args.logId}". Expected a Salesforce ApexLog ID matching ^07L[a-zA-Z0-9]{12,15}$.`
              );
            }
            const res = await execSf(
              ['apex', 'get', 'log', '--log-id', logId, '--target-org', targetOrg, '--json'],
              workspaceRoot,
              90_000
            );
            const parsed = parseJsonOrText(res.stdout, res.stderr, res.exitCode) as { status?: number };
            const rawLogs = extractApexLogStrings(parsed);
            if (rawLogs.length > 0) {
              return {
                status: parsed?.status ?? res.exitCode,
                logId,
                log: compressApexDebugLog(rawLogs[0]),
              };
            }
            return parsed;
          }

          if (args.number !== undefined) {
            const res = await execSf(
              ['apex', 'get', 'log', '--number', String(args.number), '--target-org', targetOrg, '--json'],
              workspaceRoot,
              90_000
            );
            const parsed = parseJsonOrText(res.stdout, res.stderr, res.exitCode) as { status?: number };
            const rawLogs = extractApexLogStrings(parsed);
            if (rawLogs.length > 0) {
              return {
                status: parsed?.status ?? res.exitCode,
                count: rawLogs.length,
                logs: rawLogs.map((raw) => compressApexDebugLog(raw)),
              };
            }
            return parsed;
          }

          const res = await execSf(
            ['apex', 'list', 'log', '--target-org', targetOrg, '--json'],
            workspaceRoot,
            60_000
          );
          const parsed = parseJsonOrText(res.stdout, res.stderr, res.exitCode) as {
            status?: number;
            result?: Array<{
              Id?: string;
              Operation?: string;
              Status?: string;
              StartTime?: string;
              LogLength?: number;
              DurationMilliseconds?: number;
            }>;
          };
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.result)) {
            const MAX_LOG_LIST = 15;
            const sorted = [...parsed.result].sort((a, b) =>
              String(b.StartTime ?? '').localeCompare(String(a.StartTime ?? ''))
            );
            const sliced = sorted.slice(0, MAX_LOG_LIST).map((entry) => ({
              Id: entry.Id,
              Operation: entry.Operation,
              Status: entry.Status,
              StartTime: entry.StartTime,
              LogLength: entry.LogLength,
              DurationMilliseconds: entry.DurationMilliseconds,
            }));
            return {
              status: parsed.status ?? res.exitCode,
              totalLogs: parsed.result.length,
              truncated: parsed.result.length > MAX_LOG_LIST,
              logs: sliced,
            };
          }
          return parsed;
        }

        case 'apex_run': {
          const apexCode = args.apexCode?.trim() ?? '';
          if (!apexCode) {
            throw new Error('apex_run requires non-empty apexCode.');
          }
          await assertNotProductionOrg(workspaceRoot, targetOrg);

          const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-apex-run-'));
          const tmpFile = path.join(tmpDir, 'anonymous.apex');
          try {
            await fs.writeFile(tmpFile, apexCode, 'utf-8');
            const res = await execSf(
              ['apex', 'run', '--file', tmpFile, '--target-org', targetOrg, '--json'],
              workspaceRoot,
              120_000
            );
            const parsed = parseJsonOrText(res.stdout, res.stderr, res.exitCode) as {
              status?: number;
              result?: {
                success?: boolean;
                compiled?: boolean;
                compileProblem?: string;
                exceptionMessage?: string;
                exceptionStackTrace?: string;
                line?: number;
                column?: number;
                logs?: string;
              };
            };
            if (parsed && typeof parsed === 'object' && parsed.result) {
              const r = parsed.result;
              return {
                status: parsed.status ?? res.exitCode,
                success: r.success,
                compiled: r.compiled,
                ...(r.compileProblem ? { compileProblem: r.compileProblem } : {}),
                ...(r.exceptionMessage ? { exceptionMessage: r.exceptionMessage } : {}),
                ...(r.exceptionStackTrace ? { exceptionStackTrace: r.exceptionStackTrace } : {}),
                ...(typeof r.line === 'number' && r.line >= 0 ? { line: r.line } : {}),
                ...(typeof r.column === 'number' && r.column >= 0 ? { column: r.column } : {}),
                ...(typeof r.logs === 'string' ? { logs: compressApexDebugLog(r.logs) } : {}),
              };
            }
            return parsed;
          } finally {
            await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
          }
        }

        case 'list_metadata': {
          const metadataType = args.metadataType?.trim() ?? '';
          if (!METADATA_TYPE_REGEX.test(metadataType)) {
            throw new Error(
              `Invalid metadataType "${args.metadataType ?? ''}". Must match ^[A-Za-z][A-Za-z0-9_]{1,63}$.`
            );
          }
          const res = await execSf(
            ['org', 'list', 'metadata', '--metadata-type', metadataType, '--target-org', targetOrg, '--json'],
            workspaceRoot,
            90_000
          );
          const parsed = parseJsonOrText(res.stdout, res.stderr, res.exitCode) as {
            status?: number;
            result?:
              | Array<{ fullName?: string; fileName?: string; lastModifiedDate?: string }>
              | { fullName?: string; fileName?: string; lastModifiedDate?: string };
          };
          if (parsed && typeof parsed === 'object' && parsed.result !== undefined) {
            const MAX_METADATA_ITEMS = 100;
            const rawItems = Array.isArray(parsed.result)
              ? parsed.result
              : parsed.result && typeof parsed.result === 'object'
                ? [parsed.result]
                : [];
            const filterLower = args.nameFilter?.trim().toLowerCase();
            const filtered = filterLower
              ? rawItems.filter(
                  (item) =>
                    (item.fullName ?? '').toLowerCase().includes(filterLower) ||
                    (item.fileName ?? '').toLowerCase().includes(filterLower)
                )
              : rawItems;
            return {
              status: parsed.status ?? res.exitCode,
              metadataType,
              totalCount: rawItems.length,
              matchedCount: filtered.length,
              truncated: filtered.length > MAX_METADATA_ITEMS,
              items: filtered.slice(0, MAX_METADATA_ITEMS).map((item) => ({
                fullName: item.fullName,
                ...(item.fileName && item.fileName !== item.fullName ? { fileName: item.fileName } : {}),
              })),
            };
          }
          return parsed;
        }

        case 'sobject_list': {
          const category = args.sobject?.trim().toLowerCase() || 'custom';
          if (category !== 'all' && category !== 'custom' && category !== 'standard') {
            throw new Error(
              `Invalid sobject category "${args.sobject}" for sobject_list. Expected "all", "custom", or "standard".`
            );
          }
          const res = await execSf(
            ['sobject', 'list', '--sobject', category, '--target-org', targetOrg, '--json'],
            workspaceRoot,
            60_000
          );
          const parsed = parseJsonOrText(res.stdout, res.stderr, res.exitCode) as {
            status?: number;
            result?: string[];
          };
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.result)) {
            const MAX_SOBJECT_LIST = 150;
            const filterLower = args.nameFilter?.trim().toLowerCase();
            const filtered = filterLower
              ? parsed.result.filter((name) => name.toLowerCase().includes(filterLower))
              : parsed.result;
            return {
              status: parsed.status ?? res.exitCode,
              category,
              totalCount: parsed.result.length,
              matchedCount: filtered.length,
              truncated: filtered.length > MAX_SOBJECT_LIST,
              sobjects: filtered.slice(0, MAX_SOBJECT_LIST),
            };
          }
          return parsed;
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

      const { cliArgs, cleanup } = await buildScopedDeployArgs({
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
          await cleanup();
          throw new Error('RunSpecifiedTests requires non-empty testClasses.');
        }
        cliArgs.push('--tests', ...args.testClasses);
      }

      if (args.destructiveManifestPath) {
        if (!options?.allowDestructiveChanges) {
          await cleanup();
          throw new Error(
            'DESTRUCTIVE DEPLOY BLOCKED: destructiveManifestPath requires explicit human approval (allowDestructiveChanges).'
          );
        }
        const safeManifest = sanitizeDestructiveManifestPath(workspaceRoot, args.destructiveManifestPath);
        cliArgs.push('--post-destructive-changes', safeManifest);
      }

      cliArgs.push('--json');
      try {
        const res = await execSfDeploy(cliArgs, workspaceRoot, { targetOrg: approvedTargetOrg, waitMinutes: 45 });
        return parseJsonOrText(res.stdout, res.stderr, res.exitCode);
      } finally {
        await cleanup();
      }
    },
  };
}
