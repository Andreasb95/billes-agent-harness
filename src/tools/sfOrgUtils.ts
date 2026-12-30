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
