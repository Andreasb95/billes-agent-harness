import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  enqueueJob,
  listJobs,
  type FactoryJob,
  type FactoryJobOrgMode,
} from './jobQueue';

const execFileAsync = promisify(execFile);

export interface ExternalTicket {
  externalId: string;
  source: 'github' | 'jira';
  title: string;
  body: string;
  url?: string;
  labels?: string[];
  priority?: number;
}

export interface GithubIntakeConfig {
  enabled?: boolean;
  label?: string;
  repo?: string;
  limit?: number;
}

export interface JiraIntakeConfig {
  enabled?: boolean;
  baseUrl?: string;
  jql?: string;
  projectKey?: string;
  email?: string;
  apiTokenEnvVar?: string;
  limit?: number;
}

export interface ExternalIntakeConfig {
  enabled?: boolean;
  github?: GithubIntakeConfig;
  jira?: JiraIntakeConfig;
  defaultPriority?: number;
  defaultOrgMode?: FactoryJobOrgMode;
  defaultBaseBranch?: string;
  defaultDevOrg?: string;
}

export interface ExternalIntakeDeps {
  fetchGithubIssues?: (
    config: GithubIntakeConfig,
    workspaceRoot: string
  ) => Promise<ExternalTicket[]>;
  fetchJiraIssues?: (
    config: JiraIntakeConfig,
    workspaceRoot: string
  ) => Promise<ExternalTicket[]>;
}

export interface ExternalIntakeResult {
  fetchedCount: number;
  enqueuedJobs: FactoryJob[];
  skippedDuplicateIds: string[];
}

interface GhIssueItem {
  number: number;
  title: string;
  body?: string;
  url?: string;
  labels?: Array<{ name?: string }>;
}

async function defaultFetchGithubIssues(
  config: GithubIntakeConfig,
  workspaceRoot: string
): Promise<ExternalTicket[]> {
  const args = [
    'issue',
    'list',
    '--state',
    'open',
    '--json',
    'number,title,body,url,labels',
    '--limit',
    String(Math.max(1, config.limit ?? 20)),
  ];
  if (config.label?.trim()) {
    args.push('--label', config.label.trim());
  }
  if (config.repo?.trim()) {
    args.push('--repo', config.repo.trim());
  }

  const { stdout } = await execFileAsync('gh', args, {
    cwd: workspaceRoot,
    timeout: 30_000,
    maxBuffer: 5 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout) as GhIssueItem[];
  return parsed.map((issue) => ({
    externalId: `github#${issue.number}`,
    source: 'github' as const,
    title: issue.title,
    body: issue.body ?? '',
    url: issue.url,
    labels: (issue.labels ?? []).map((l) => l.name ?? '').filter(Boolean),
  }));
}

interface JiraSearchResponse {
  issues?: Array<{
    key?: string;
    fields?: {
      summary?: string;
      description?: unknown;
      labels?: string[];
    };
  }>;
}

function extractJiraDescriptionText(description: unknown): string {
  if (typeof description === 'string') return description;
  if (!description || typeof description !== 'object') return '';
  // Minimal ADF (Atlassian Document Format) text extraction
  const texts: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const rec = node as Record<string, unknown>;
    if (typeof rec.text === 'string') texts.push(rec.text);
    if (Array.isArray(rec.content)) {
      for (const child of rec.content) walk(child);
    }
  };
  walk(description);
  return texts.join(' ').trim();
}

async function defaultFetchJiraIssues(
  config: JiraIntakeConfig
): Promise<ExternalTicket[]> {
  const baseUrl = config.baseUrl?.trim().replace(/\/+$/, '');
  const jql =
    config.jql?.trim() ||
    (config.projectKey?.trim() ? `project = ${config.projectKey.trim()} AND statusCategory != Done` : '');
  const tokenEnv = config.apiTokenEnvVar?.trim() || 'JIRA_API_TOKEN';
  const token = process.env[tokenEnv];
  if (!baseUrl || !jql || !token) {
    return [];
  }

  const url = `${baseUrl}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=${Math.max(1, config.limit ?? 20)}&fields=summary,description,labels`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (config.email?.trim()) {
    const basic = Buffer.from(`${config.email.trim()}:${token}`, 'utf-8').toString('base64');
    headers.Authorization = `Basic ${basic}`;
  } else {
    headers.Authorization = `Bearer ${token}`;
  }

  const resp = await fetch(url, { headers });
  if (!resp.ok) {
    throw new Error(`Jira search failed with HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as JiraSearchResponse;
  const tickets: ExternalTicket[] = [];
  for (const issue of data.issues ?? []) {
    if (!issue.key) continue;
    tickets.push({
      externalId: `jira#${issue.key}`,
      source: 'jira',
      title: issue.fields?.summary?.trim() || issue.key,
      body: extractJiraDescriptionText(issue.fields?.description),
      url: `${baseUrl}/browse/${issue.key}`,
      labels: issue.fields?.labels ?? [],
    });
  }
  return tickets;
}

function buildTicketFeatureRequest(ticket: ExternalTicket): string {
  const lines: string[] = [
    `# ${ticket.title}`,
    '',
    `Source: \`${ticket.externalId}\`${ticket.url ? ` (${ticket.url})` : ''}`,
    '',
  ];
  if (ticket.body.trim()) {
    lines.push(ticket.body.trim());
  } else {
    lines.push(ticket.title);
  }
  return lines.join('\n').trim();
}

/**
 * Ingests open tickets from configured external issue trackers (GitHub Issues, Jira)
 * into the factory job queue, deduplicating by `externalId` (`github#<n>`, `jira#<key>`).
 */
export async function ingestExternalIssues(
  workspaceRoot: string,
  config?: ExternalIntakeConfig,
  deps?: ExternalIntakeDeps
): Promise<ExternalIntakeResult> {
  if (!config || config.enabled === false) {
    return { fetchedCount: 0, enqueuedJobs: [], skippedDuplicateIds: [] };
  }

  const existingJobs = await listJobs(workspaceRoot);
  const existingExternalIds = new Set<string>(
    existingJobs
      .map((j) => j.externalId?.trim())
      .filter((id): id is string => Boolean(id))
  );

  const tickets: ExternalTicket[] = [];

  if (config.github?.enabled) {
    const fetchGithub = deps?.fetchGithubIssues ?? defaultFetchGithubIssues;
    const ghTickets = await fetchGithub(config.github, workspaceRoot);
    tickets.push(...ghTickets);
  }

  if (config.jira?.enabled) {
    const fetchJira = deps?.fetchJiraIssues ?? defaultFetchJiraIssues;
    const jiraTickets = await fetchJira(config.jira, workspaceRoot);
    tickets.push(...jiraTickets);
  }

  const enqueuedJobs: FactoryJob[] = [];
  const skippedDuplicateIds: string[] = [];

  for (const ticket of tickets) {
    const externalId = ticket.externalId.trim();
    if (!externalId) continue;

    if (existingExternalIds.has(externalId)) {
      skippedDuplicateIds.push(externalId);
      continue;
    }
    existingExternalIds.add(externalId);

    const job = await enqueueJob(workspaceRoot, {
      title: ticket.title,
      featureRequest: buildTicketFeatureRequest(ticket),
      externalId,
      priority: ticket.priority ?? config.defaultPriority ?? 0,
      orgMode: config.defaultOrgMode,
      baseBranch: config.defaultBaseBranch,
      devOrg: config.defaultDevOrg,
      autoApproveSpec: true,
    });
    enqueuedJobs.push(job);
  }

  return {
    fetchedCount: tickets.length,
    enqueuedJobs,
    skippedDuplicateIds,
  };
}
