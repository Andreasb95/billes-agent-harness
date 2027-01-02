import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { SddRole } from '../../config/agentPolicies';
import { HarnessConfig, loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { execCommandWithSandbox } from '../../core/dockerSandbox';
import { getProjectDataDir } from '../../core/harnessPaths';
import { ToolDefinition } from '../../core/hostAdapter';
import { discoverSkills, loadSkillContent } from '../../core/skillLoader';
import { UsageTracker } from '../../core/usageTracker';
import { resolveProviderName } from '../../providers/providerFactory';
import { createScopedTools } from '../../tools/scopedFileTools';
import { hydrateOnePasswordSecrets } from '../../utils/onePassword';
import { execLocalCommand, toSchemaJson } from '../../utils/processRunner';
import { McpClientManager } from '../mcp/mcpClient';
import { LiveSuggestionItem } from './terminalPrompt';

export interface TerminalChatOptions {
  workspaceRoot: string;
  providerFlag?: string;
  modelOverride?: string;
  initialMode?: 'agent' | 'ask';
  initialAgent?: SddRole;
  initialFiles?: Array<{ name: string; content: string }>;
  oneShotPrompt?: string;
  continueLast?: boolean;
  autoApprove?: boolean;
  classicMode?: boolean;
}

export interface PersistedChatSession {
  id: string;
  updatedAt: string;
  mode: 'agent' | 'ask';
  agent?: SddRole;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface SkillFilterOptions {
  sfEnabled?: boolean;
  agentforceEnabled?: boolean;
  disabledSkills?: Iterable<string>;
}

export interface TerminalSessionBootstrap {
  harnessConfig?: HarnessConfig;
  providerName: ReturnType<typeof resolveProviderName>;
  mcpManager: McpClientManager;
  mcpTools: ToolDefinition[];
  gitBranch?: string;
  sfEnabled: boolean;
  agentforceEnabled: boolean;
  skillCommands: string[];
  allSlashCommands: string[];
  maxContextTokens: number;
  usageTracker: UsageTracker;
  sessionId: string;
  mode: 'agent' | 'ask';
  activeAgent?: SddRole;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export const CORE_SLASH_COMMANDS = [
  '/plan',
  '/explain',
  '/fix',
  '/test',
  '/review',
  '/sdd',
  '/mcp',
  '/compact',
  '/agent',
  '/mode',
  '/model',
  '/file',
  '/sessions',
  '/resume',
  '/clear',
  '/help',
  '/exit',
] as const;

export const SF_ONLY_SKILLS = new Set<string>([
  'agentforce-dx',
  'automation-flow-generate',
  'dx-code-analyzer-run',
  'experience-lwc-generate',
  'flows',
  'triggers',
]);

export const READ_ONLY_TOOL_NAMES = new Set<string>([
  'read_project_file',
  'search_project_files',
  'list_project_files',
]);

export const ShellInputSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
});

const NO_SPACE_SLASH_COMMANDS = new Set(['/clear', '/help', '/exit', '/compact', '/sessions']);

/**
 * Filter discovered workspace skills according to Salesforce / Agentforce feature flags
 * and per-workspace disabledSkills configuration.
 */
export function filterTerminalSkills<T extends { name: string }>(
  skills: T[],
  options: SkillFilterOptions = {}
): T[] {
  const sfEnabled = options.sfEnabled ?? true;
  const agentforceEnabled = sfEnabled && (options.agentforceEnabled ?? true);
  const disabledSkills = new Set(options.disabledSkills ?? []);

  return skills.filter((s) => {
    if (disabledSkills.has(s.name)) return false;
    if (!sfEnabled && (SF_ONLY_SKILLS.has(s.name) || s.name.startsWith('platform-'))) return false;
    if (!agentforceEnabled && s.name === 'agentforce-dx') return false;
    return true;
  });
}

export function buildTerminalSlashCommands(
  skills: Array<{ name: string }>,
  options: SkillFilterOptions = {},
  coreCommands: readonly string[] = CORE_SLASH_COMMANDS
): { skillCommands: string[]; allSlashCommands: string[] } {
  const skillCommands = filterTerminalSkills(skills, options).map((s) => `/skill:${s.name}`);
  return {
    skillCommands,
    allSlashCommands: [...coreCommands, ...skillCommands],
  };
}

export async function saveChatSession(workspaceRoot: string, session: PersistedChatSession): Promise<void> {
  const dir = getProjectDataDir(workspaceRoot, 'chat-sessions');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${session.id}.json`), JSON.stringify(session, null, 2), 'utf-8');
}

export async function listChatSessions(workspaceRoot: string): Promise<PersistedChatSession[]> {
  const dir = getProjectDataDir(workspaceRoot, 'chat-sessions');
  const files = await fs.readdir(dir).catch(() => [] as string[]);
  const sessions: PersistedChatSession[] = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const raw = await fs.readFile(path.join(dir, f), 'utf-8');
      const parsed = JSON.parse(raw) as PersistedChatSession;
      if (parsed && Array.isArray(parsed.messages)) {
        sessions.push(parsed);
      }
    } catch {
      // skip invalid session file
    }
  }
  return sessions.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function listWorkspaceFilesForCompletion(workspaceRoot: string, query: string): Promise<string[]> {
  const q = query.toLowerCase();
  const results: string[] = [];
  const SKIP = new Set(['node_modules', '.git', 'dist', '.harness', '.vscode']);

  async function walk(dir: string, relBase: string): Promise<void> {
    if (results.length >= 40) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (results.length >= 40) return;
      if (SKIP.has(ent.name)) continue;
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        await walk(path.join(dir, ent.name), rel);
      } else if (!q || rel.toLowerCase().includes(q)) {
        results.push(rel);
      }
    }
  }

  await walk(workspaceRoot, '');
  return results;
}

export async function resolveTerminalChatContextBlocks(
  workspaceRoot: string,
  text: string,
  attachedFiles: Array<{ name: string; content: string }>,
  mcpToolsCount: number,
  mcpToolNames: string[]
): Promise<string[]> {
  const blocks: string[] = [];

  for (const f of attachedFiles) {
    blocks.push(`[Attached File: ${f.name}]\n\`\`\`\n${f.content.slice(0, 14_000)}\n\`\`\``);
  }

  const skillMatches = Array.from(text.matchAll(/\/skill:([a-z0-9-]+)/gi)).map((m) => m[1]);
  for (const skillName of skillMatches.slice(0, 2)) {
    const content = await loadSkillContent(workspaceRoot, skillName).catch(() => undefined);
    if (content) {
      blocks.push(`[/skill:${skillName}]\n${content.slice(0, 12_000)}`);
    }
  }

  const hashTags = Array.from(
    new Set([
      ...Array.from(text.matchAll(/#([A-Za-z0-9_./-]+)/g)).map((m) => m[1]),
      ...Array.from(text.matchAll(/(?:^|\s)@([A-Za-z0-9_./-]+)/g)).map((m) => m[1]),
    ])
  );
  for (const tag of hashTags.slice(0, 8)) {
    if (tag === 'git-diff') {
      const diffRes = await execLocalCommand('git', ['diff', '--stat'], workspaceRoot, 5000).catch(() => undefined);
      const statusRes = await execLocalCommand('git', ['status', '--short'], workspaceRoot, 5000).catch(() => undefined);
      blocks.push(
        `[#git-diff]\nStatus:\n${statusRes?.stdout?.trim() || '(clean)'}\nDiff:\n${diffRes?.stdout?.trim() || '(none)'}`
      );
    } else if (tag === 'mcp') {
      blocks.push(`[#mcp]\nConnected MCP tools (${mcpToolsCount}): ${mcpToolNames.join(', ') || '(none)'}`);
    } else if (tag === 'config') {
      const cfg = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
      blocks.push(
        `[#config]\n${JSON.stringify({
          provider: cfg?.provider,
          features: cfg?.features,
          orgStrategy: cfg?.orgStrategy,
          sandbox: cfg?.sandbox?.mode,
        })}`
      );
    } else {
      const full = path.resolve(workspaceRoot, tag);
      if (full.startsWith(path.resolve(workspaceRoot))) {
        const content = await fs.readFile(full, 'utf-8').catch(() => undefined);
        if (content !== undefined) {
          blocks.push(`[#${tag}]\n\`\`\`\n${content.slice(0, 14_000)}\n\`\`\``);
        }
      }
    }
  }

  return blocks;
}

export async function getTerminalLiveSuggestions(
  workspaceRoot: string,
  buf: string,
  allSlashCommands: readonly string[],
  maxItems = 7
): Promise<LiveSuggestionItem[]> {
  const mentionMatch = buf.match(/(?:^|\s)([#@])([A-Za-z0-9_./-]*)$/);
  if (mentionMatch) {
    const prefix = mentionMatch[1];
    const q = mentionMatch[2] || '';
    const builtins: LiveSuggestionItem[] = [
      { label: `${prefix}git-diff`, insertText: `${prefix}git-diff `, hint: 'git status & diff' },
      { label: `${prefix}mcp`, insertText: `${prefix}mcp `, hint: 'MCP tools' },
      { label: `${prefix}config`, insertText: `${prefix}config `, hint: 'harness config' },
    ].filter((b) => b.label.slice(1).startsWith(q));
    const files = await listWorkspaceFilesForCompletion(workspaceRoot, q);
    return [
      ...builtins,
      ...files.map((f) => ({ label: `${prefix}${f}`, insertText: `${prefix}${f} `, hint: 'file' })),
    ].slice(0, maxItems);
  }
  if (/^\/[^\s]*$/.test(buf)) {
    return allSlashCommands
      .filter((c) => c.startsWith(buf))
      .slice(0, maxItems)
      .map((c) => ({
        label: c,
        insertText: NO_SPACE_SLASH_COMMANDS.has(c) ? c : `${c} `,
      }));
  }
  return [];
}

export async function detectGitBranch(workspaceRoot: string): Promise<string | undefined> {
  const branchRes = await execLocalCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], workspaceRoot, 2500).catch(
    () => undefined
  );
  return branchRes?.exitCode === 0 ? branchRes.stdout.trim() : undefined;
}

export async function initializeTerminalSession(
  options: TerminalChatOptions,
  coreCommands: readonly string[] = CORE_SLASH_COMMANDS
): Promise<TerminalSessionBootstrap> {
  const { workspaceRoot } = options;
  const harnessConfig = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
  if (harnessConfig?.onePassword?.enabled) {
    await hydrateOnePasswordSecrets(harnessConfig.onePassword, workspaceRoot).catch(() => {});
  }

  const providerName = resolveProviderName(options.providerFlag, harnessConfig?.provider);
  let mode: 'agent' | 'ask' = options.initialMode ?? 'agent';
  let activeAgent: SddRole | undefined = options.initialAgent;
  let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let sessionId = `chat-${Date.now().toString(36)}`;
  const maxContextTokens = harnessConfig?.budgets?.maxTokensPerRun ?? 128_000;
  const usageTracker = new UsageTracker({
    maxCreditsPerRun: harnessConfig?.budgets?.maxCreditsPerRun,
    maxTokensPerRun: harnessConfig?.budgets?.maxTokensPerRun,
  });

  if (options.continueLast) {
    const recent = await listChatSessions(workspaceRoot);
    if (recent.length > 0) {
      sessionId = recent[0].id;
      mode = recent[0].mode;
      activeAgent = recent[0].agent;
      history = [...recent[0].messages];
    }
  }

  const mcpManager = new McpClientManager(workspaceRoot, {
    sandbox: harnessConfig?.sandbox,
    timeoutMs: 8000,
  });
  const [mcpTools, skills, gitBranch] = await Promise.all([
    mcpManager.start().catch(() => [] as ToolDefinition[]),
    discoverSkills(workspaceRoot).catch(() => []),
    detectGitBranch(workspaceRoot),
  ]);

  const sfEnabled = harnessConfig?.features?.salesforce ?? true;
  const agentforceEnabled = sfEnabled && (harnessConfig?.features?.agentforce ?? true);
  const { skillCommands, allSlashCommands } = buildTerminalSlashCommands(
    skills,
    {
      sfEnabled,
      agentforceEnabled,
      disabledSkills: harnessConfig?.agents?.disabledSkills,
    },
    coreCommands
  );

  return {
    harnessConfig,
    providerName,
    mcpManager,
    mcpTools,
    gitBranch,
    sfEnabled,
    agentforceEnabled,
    skillCommands,
    allSlashCommands,
    maxContextTokens,
    usageTracker,
    sessionId,
    mode,
    activeAgent,
    history,
  };
}

export function createTerminalShellTool(
  workspaceRoot: string,
  sandbox: HarnessConfig['sandbox'] | undefined,
  confirmCommand: (command: string, args: string[]) => Promise<boolean>
): ToolDefinition {
  return {
    name: 'run_shell_command',
    description: 'Execute a shell command (e.g. npm test, git status, sf cli) inside the workspace.',
    inputSchema: toSchemaJson(ShellInputSchema),
    execute: async (rawArgs: unknown) => {
      const { command, args } = ShellInputSchema.parse(rawArgs);
      const approved = await confirmCommand(command, args);
      if (!approved) {
        throw new Error('User declined shell command execution.');
      }
      const res = await execCommandWithSandbox(sandbox, workspaceRoot, command, args, 60_000);
      return {
        exitCode: res.exitCode,
        stdout: res.stdout.slice(0, 8000),
        stderr: res.stderr.slice(0, 4000),
      };
    },
  };
}

export function createTerminalCandidateTools(
  workspaceRoot: string,
  mode: 'agent' | 'ask',
  mcpTools: ToolDefinition[],
  shellTool: ToolDefinition
): ToolDefinition[] {
  const baseTools = createScopedTools(
    workspaceRoot,
    mode === 'agent' ? ['**/*'] : [],
    undefined,
    mode === 'agent' ? { allowCreateUnderPrefixes: ['.'] } : undefined
  ).filter((t) => mode === 'agent' || READ_ONLY_TOOL_NAMES.has(t.name));

  return mode === 'agent' ? [...baseTools, shellTool, ...mcpTools] : [...baseTools, ...mcpTools];
}

export function buildTerminalSystemPrompt(params: {
  workspaceRoot: string;
  mode: 'agent' | 'ask';
  sfEnabled: boolean;
  activeAgent?: SddRole;
  contextBlocks: string[];
  compact?: boolean;
}): string {
  const { workspaceRoot, mode, sfEnabled, activeAgent, contextBlocks, compact } = params;
  const agentSection = activeAgent
    ? `Active Agent Persona: ${activeAgent} (respond and operate from this SDD role's perspective).`
    : '';

  return [
    "You are the Bille's Agent Harness Terminal AI Assistant.",
    `Workspace: ${workspaceRoot}`,
    compact
      ? `Mode: ${mode}.`
      : `Mode: ${mode === 'agent' ? 'Agent (read, search, edit files, run_shell_command, MCP tools)' : 'Ask (read-only inspection + MCP tools)'}.`,
    agentSection,
    sfEnabled
      ? 'Salesforce features are enabled in this workspace.'
      : 'Salesforce features are disabled; treat this as a general software/Git repository.',
    compact
      ? 'Answer concisely in Markdown.'
      : 'Answer concisely in terminal-friendly Markdown. Support /plan, /explain, /fix, /test, /review, /mcp, and #context.',
    contextBlocks.length > 0 ? `\nAttached Context:\n${contextBlocks.join('\n\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
