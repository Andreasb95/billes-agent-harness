import * as path from 'node:path';
import { ToolDefinition } from '../core/hostAdapter';
import { execSf } from '../utils/processRunner';

export const ORG_ALIAS_REGEX = /^[a-zA-Z0-9._@-]+$/;

export interface SfOrgInfo {
  alias?: string;
  username: string;
  type: string;
  isDefault?: boolean;
  isSandbox?: boolean;
  isScratch?: boolean;
  instanceUrl?: string;
}

export interface SfOrgLimit {
  name: string;
  max: number;
  remaining: number;
  usedPct: number;
}

export interface OrgHealthAssessment {
  ok: boolean;
  warnings: string[];
  critical: string[];
  limits: SfOrgLimit[];
}

const KEY_ORG_LIMIT_NAMES = new Set<string>([
  'DailyApiRequests',
  'DataStorageMB',
  'FileStorageMB',
  'DailyAsyncApexExecutions',
  'DailyBulkApiRequests',
]);

/**
 * Pure, testable evaluator for Salesforce org governor & storage limits.
 * Flags key limits at >=85% used (warning) and >=95% used or remaining === 0 when max > 0 (critical).
 */
export function evaluateOrgHealthLimits(
  rawLimits: Array<{ name: string; max: number; remaining: number }>
): OrgHealthAssessment {
  const warnings: string[] = [];
  const critical: string[] = [];
  const limits: SfOrgLimit[] = [];

  for (const item of rawLimits) {
    if (!item || typeof item.name !== 'string' || !item.name.trim()) continue;
    const max = typeof item.max === 'number' && Number.isFinite(item.max) ? item.max : 0;
    const remaining = typeof item.remaining === 'number' && Number.isFinite(item.remaining) ? item.remaining : 0;

    let usedPct = 0;
    if (max > 0) {
      const clampedRemaining = Math.max(0, Math.min(max, remaining));
      usedPct = Number((((max - clampedRemaining) / max) * 100).toFixed(1));
    }

    const normalized: SfOrgLimit = {
      name: item.name,
      max,
      remaining,
      usedPct,
    };
    limits.push(normalized);

    if (max > 0 && KEY_ORG_LIMIT_NAMES.has(item.name)) {
      const summary = `${item.name}: ${usedPct.toFixed(1)}% used (${remaining} / ${max} remaining)`;
      if (remaining <= 0 || usedPct >= 95) {
        critical.push(summary);
      } else if (usedPct >= 85) {
        warnings.push(summary);
      }
    }
  }

  return {
    ok: critical.length === 0,
    warnings,
    critical,
    limits,
  };
}

/**
 * Fetches org limits via `sf org list limits --target-org <targetOrg> --json` with a 15s timeout.
 * Gracefully degrades to an empty healthy assessment if the org is unreachable or offline.
 */
export async function fetchOrgLimits(targetOrg: string, workspaceRoot?: string): Promise<OrgHealthAssessment> {
  if (!targetOrg || !ORG_ALIAS_REGEX.test(targetOrg)) {
    return { ok: true, warnings: [], critical: [], limits: [] };
  }
  try {
    const res = await execSf(
      ['org', 'list', 'limits', '--target-org', targetOrg, '--json'],
      workspaceRoot ?? process.cwd(),
      15_000
    );
    if (res.exitCode !== 0 || !res.stdout.trim()) {
      return { ok: true, warnings: [], critical: [], limits: [] };
    }
    const parsed = JSON.parse(res.stdout) as {
      result?: Array<{ name?: string; max?: number; remaining?: number }>;
    };
    if (!Array.isArray(parsed.result)) {
      return { ok: true, warnings: [], critical: [], limits: [] };
    }
    const rawLimits = parsed.result
      .filter(
        (entry): entry is { name: string; max: number; remaining: number } =>
          typeof entry?.name === 'string' && typeof entry?.max === 'number' && typeof entry?.remaining === 'number'
      );
    return evaluateOrgHealthLimits(rawLimits);
  } catch {
    return { ok: true, warnings: [], critical: [], limits: [] };
  }
}

/**
 * Returns true if the org metadata or identifier indicates a Production / Dev Hub org.
 * Production deployments are strictly prohibited by the harness.
 */
export function isProductionOrg(org: SfOrgInfo | undefined, orgIdentifier?: string): boolean {
  if (org) {
    if (
      org.isScratch ||
      org.type === 'Scratch Org' ||
      org.type === 'Sandbox' ||
      org.type === 'Developer Edition' ||
      org.isSandbox === true ||
      (org.instanceUrl ?? '').toLowerCase().includes('.develop.')
    ) {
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

function sanitizeScratchDefPath(workspaceRoot: string, rawPath: string): string {
  const clean = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || path.isAbsolute(rawPath)) {
    throw new Error(`Invalid scratch definition path: "${rawPath}".`);
  }
  const resolved = path.resolve(workspaceRoot, clean);
  if (!resolved.startsWith(path.resolve(workspaceRoot))) {
    throw new Error(`Path escapes workspace root: "${rawPath}".`);
  }
  return clean;
}

export async function createEphemeralScratchOrg(
  workspaceRoot: string,
  options: {
    alias: string;
    definitionFile?: string;
    durationDays?: number;
  }
): Promise<{ alias: string; username?: string }> {
  const defFile = sanitizeScratchDefPath(workspaceRoot, options.definitionFile ?? 'config/project-scratch-def.json');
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
  if (!ORG_ALIAS_REGEX.test(targetOrg)) {
    return;
  }
  await execSf(['org', 'delete', 'scratch', '--target-org', targetOrg, '--no-prompt', '--json'], workspaceRoot, 120_000).catch(
    () => {}
  );
}

export async function listAuthenticatedOrgs(workspaceRoot: string): Promise<SfOrgInfo[]> {
  const res = await execSf(['org', 'list', '--json'], workspaceRoot, 60_000);
  if (!res.stdout.trim()) {
    return [];
  }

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
          orgEdition?: string;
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
        const isDeveloperEdition =
          (item.orgEdition ?? '').toLowerCase() === 'developer edition' ||
          (item.instanceUrl ?? '').toLowerCase().includes('.develop.');
        const effectiveType =
          !isScratch && !isSandbox && key !== 'devHubs' && isDeveloperEdition
            ? 'Developer Edition'
            : label;
        orgs.push({
          alias: item.alias,
          username: item.username,
          type: effectiveType,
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
