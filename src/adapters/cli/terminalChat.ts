import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as readline from 'node:readline/promises';
import { z } from 'zod';
import { SddRole } from '../../config/agentPolicies';
import { loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { execCommandWithSandbox } from '../../core/dockerSandbox';
import { ToolDefinition } from '../../core/hostAdapter';
import { discoverSkills, loadSkillContent } from '../../core/skillLoader';
import { normalizeAgentRole } from '../../core/specStore';
import { createUnifiedLlmProvider, resolveProviderName } from '../../providers/providerFactory';
import { createScopedTools } from '../../tools/scopedFileTools';
import { hydrateOnePasswordSecrets } from '../../utils/onePassword';
import { execLocalCommand, toSchemaJson } from '../../utils/processRunner';
import { McpClientManager } from '../mcp/mcpClient';
import {
  LiveSuggestionItem,
  promptWithLiveSuggestions,
  selectWithArrows,
} from './terminalPrompt';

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
}

export interface PersistedChatSession {
  id: string;
  updatedAt: string;
  mode: 'agent' | 'ask';
  agent?: SddRole;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
}

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
};

const CORE_SLASH_COMMANDS = [
  '/plan',
  '/explain',
  '/fix',
  '/test',
  '/review',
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
];

const CHAT_SESSIONS_REL = path.join('.harness', 'chat-sessions');

export function formatColoredDiff(oldText: string, newText: string, maxLines = 40): string {
  const oldLines = oldText ? oldText.split(/\r?\n/) : [];
  const newLines = newText ? newText.split(/\r?\n/) : [];
  const out: string[] = [];

  if (oldLines.length === 0) {
    for (const line of newLines.slice(0, maxLines)) {
      out.push(`${ANSI.green}+ ${line}${ANSI.reset}`);
    }
    if (newLines.length > maxLines) {
      out.push(`${ANSI.dim}... (${newLines.length - maxLines} more added lines)${ANSI.reset}`);
    }
    return out.join('\n');
  }

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const removed = oldLines.slice(prefix, oldLines.length - suffix);
  const added = newLines.slice(prefix, newLines.length - suffix);

  if (prefix > 0) {
    out.push(`${ANSI.dim}  @@ line ${prefix + 1} @@${ANSI.reset}`);
    out.push(`${ANSI.dim}  ${oldLines[prefix - 1]}${ANSI.reset}`);
  }
  for (const l of removed.slice(0, Math.floor(maxLines / 2))) {
    out.push(`${ANSI.red}- ${l}${ANSI.reset}`);
  }
  for (const l of added.slice(0, Math.floor(maxLines / 2))) {
    out.push(`${ANSI.green}+ ${l}${ANSI.reset}`);
  }
  if (removed.length + added.length > maxLines) {
    out.push(`${ANSI.dim}... (diff truncated)${ANSI.reset}`);
  }
  return out.join('\n');
}

async function saveChatSession(workspaceRoot: string, session: PersistedChatSession): Promise<void> {
  const dir = path.join(workspaceRoot, CHAT_SESSIONS_REL);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${session.id}.json`), JSON.stringify(session, null, 2), 'utf-8');
}

async function listChatSessions(workspaceRoot: string): Promise<PersistedChatSession[]> {
  const dir = path.join(workspaceRoot, CHAT_SESSIONS_REL);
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

async function listWorkspaceFilesForCompletion(workspaceRoot: string, query: string): Promise<string[]> {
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

  const hashTags = Array.from(new Set(Array.from(text.matchAll(/#([A-Za-z0-9_./-]+)/g)).map((m) => m[1])));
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

const ShellInputSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
});

export async function runTerminalChat(options: TerminalChatOptions): Promise<void> {
  const { workspaceRoot } = options;
  const harnessConfig = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
  if (harnessConfig?.onePassword?.enabled) {
    await hydrateOnePasswordSecrets(harnessConfig.onePassword, workspaceRoot).catch(() => {});
  }

  const providerName = resolveProviderName(options.providerFlag, harnessConfig?.provider);
  let mode: 'agent' | 'ask' = options.initialMode ?? 'agent';
  let activeAgent: SddRole | undefined = options.initialAgent;
  let modelOverride = options.modelOverride;
  let pendingFiles: Array<{ name: string; content: string }> = [...(options.initialFiles ?? [])];
  let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let sessionId = `chat-${Date.now().toString(36)}`;
  let alwaysApproveMutations = Boolean(options.autoApprove);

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
  const mcpTools = await mcpManager.start().catch(() => []);

  const skills = await discoverSkills(workspaceRoot).catch(() => []);
  const sfEnabled = harnessConfig?.features?.salesforce ?? true;
  const agentforceEnabled = sfEnabled && (harnessConfig?.features?.agentforce ?? true);
  const disabledSkills = new Set(harnessConfig?.agents?.disabledSkills ?? []);
  const SF_ONLY_SKILLS = new Set([
    'agentforce-dx',
    'automation-flow-generate',
    'dx-code-analyzer-run',
    'experience-lwc-generate',
    'flows',
    'triggers',
  ]);
  const skillCommands = skills
    .filter((s) => {
      if (disabledSkills.has(s.name)) return false;
      if (!sfEnabled && (SF_ONLY_SKILLS.has(s.name) || s.name.startsWith('platform-'))) return false;
      if (!agentforceEnabled && s.name === 'agentforce-dx') return false;
      return true;
    })
    .map((s) => `/skill:${s.name}`);

  const allSlashCommands = [...CORE_SLASH_COMMANDS, ...skillCommands];

  const sendTurn = async (
    userText: string,
    rl?: readline.Interface
  ): Promise<void> => {
    const contextBlocks = await resolveTerminalChatContextBlocks(
      workspaceRoot,
      userText,
      pendingFiles,
      mcpTools.length,
      mcpTools.map((t) => t.name)
    );
    pendingFiles = [];

    const confirmAction = async (label: string, detail?: string): Promise<boolean> => {
      if (alwaysApproveMutations || (!process.stdin.isTTY && !rl)) {
        return true;
      }
      clearSpinner();
      if (detail) {
        console.log(`\n${detail}`);
      }
      const choice = await selectWithArrows<'yes' | 'no' | 'always'>(
        label,
        [
          { value: 'yes', label: 'Yes (approve)', shortcut: 'y' },
          { value: 'always', label: 'Always allow in this session', shortcut: 'a' },
          { value: 'no', label: 'No (decline)', shortcut: 'n' },
        ],
        rl
      );
      if (choice === 'always') {
        alwaysApproveMutations = true;
        return true;
      }
      return choice === 'yes';
    };

    const READ_ONLY_NAMES = new Set(['read_project_file', 'search_project_files', 'list_project_files']);
    const baseTools = createScopedTools(
      workspaceRoot,
      mode === 'agent' ? ['**/*'] : [],
      undefined,
      mode === 'agent' ? { allowCreateUnderPrefixes: ['.'] } : undefined
    ).filter((t) => mode === 'agent' || READ_ONLY_NAMES.has(t.name));

    const shellTool: ToolDefinition = {
      name: 'run_shell_command',
      description: 'Execute a shell command (e.g. npm test, git status, sf cli) inside the workspace.',
      inputSchema: toSchemaJson(ShellInputSchema),
      execute: async (rawArgs: unknown) => {
        const { command, args } = ShellInputSchema.parse(rawArgs);
        const approved = await confirmAction(`Run command: ${command} ${args.join(' ')}`);
        if (!approved) {
          throw new Error('User declined shell command execution.');
        }
        const res = await execCommandWithSandbox(harnessConfig?.sandbox, workspaceRoot, command, args, 60_000);
        return {
          exitCode: res.exitCode,
          stdout: res.stdout.slice(0, 8000),
          stderr: res.stderr.slice(0, 4000),
        };
      },
    };

    const candidateTools = mode === 'agent' ? [...baseTools, shellTool, ...mcpTools] : [...baseTools, ...mcpTools];
    const wrappedTools: ToolDefinition[] = candidateTools.map((tool) => ({
      ...tool,
      execute: async (rawArgs: unknown) => {
        if (tool.name === 'write_project_file' || tool.name === 'edit_project_file') {
          const rec = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
          const fp = String(rec.filePath ?? '');
          let previewDiff = '';
          if (tool.name === 'edit_project_file' && typeof rec.oldText === 'string' && typeof rec.newText === 'string') {
            previewDiff = formatColoredDiff(rec.oldText, rec.newText);
          } else if (tool.name === 'write_project_file' && typeof rec.content === 'string') {
            const existing = await fs.readFile(path.resolve(workspaceRoot, fp), 'utf-8').catch(() => '');
            previewDiff = formatColoredDiff(existing, rec.content);
          }
          const ok = await confirmAction(`${tool.name}: ${fp}`, previewDiff);
          if (!ok) {
            throw new Error(`User declined ${tool.name} on "${fp}".`);
          }
        } else if (tool.name !== 'run_shell_command') {
          process.stdout.write(`${ANSI.dim}  ⚙ ${tool.name}...${ANSI.reset}\n`);
        }
        return tool.execute(rawArgs);
      },
    }));

    const agentSection = activeAgent
      ? `Active Agent Persona: ${activeAgent} (respond and operate from this SDD role's perspective).`
      : '';
    const systemPrompt = [
      'You are the Billes Agent Harness Terminal AI Assistant.',
      `Workspace: ${workspaceRoot}`,
      `Mode: ${mode === 'agent' ? 'Agent (read, search, edit files, run_shell_command, MCP tools)' : 'Ask (read-only inspection + MCP tools)'}.`,
      agentSection,
      sfEnabled
        ? 'Salesforce features are enabled in this workspace.'
        : 'Salesforce features are disabled; treat this as a general software/Git repository.',
      'Answer concisely in terminal-friendly Markdown. Support /plan, /explain, /fix, /test, /review, /mcp, and #context.',
      contextBlocks.length > 0 ? `\nAttached Context:\n${contextBlocks.join('\n\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    history.push({ role: 'user', content: userText });
    const messages = [{ role: 'system' as const, content: systemPrompt }, ...history.slice(-24)];

    const turnAbort = new AbortController();
    const onSigint = () => turnAbort.abort();
    process.on('SIGINT', onSigint);

    let usedModel = modelOverride || providerName;
    let streamedAny = false;
    const spinnerFrames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
    let spinIdx = 0;
    const spinnerTimer = process.stdout.isTTY
      ? setInterval(() => {
          if (!streamedAny) {
            process.stdout.write(`\r${ANSI.cyan}${spinnerFrames[spinIdx++ % spinnerFrames.length]} Thinking...${ANSI.reset}`);
          }
        }, 90)
      : undefined;

    const clearSpinner = () => {
      if (spinnerTimer) clearInterval(spinnerTimer);
      if (process.stdout.isTTY && !streamedAny) {
        process.stdout.write('\r\x1b[2K');
      }
    };

    const provider = createUnifiedLlmProvider({
      provider: providerName,
      modelOverride,
      tierModels: harnessConfig?.models,
      maxAgentTurns: 12,
      sandbox: harnessConfig?.sandbox,
      workingDirectory: workspaceRoot,
      signal: turnAbort.signal,
      onModelSelected: (info) => {
        usedModel = info.model;
      },
      onTextDelta: (delta) => {
        if (!streamedAny) {
          clearSpinner();
          process.stdout.write(`\n${ANSI.cyan}${ANSI.bold}[${usedModel}]${ANSI.reset}\n`);
          streamedAny = true;
        }
        process.stdout.write(delta);
      },
    });

    try {
      const reply = await provider(messages, wrappedTools, 'standard', {
        role: activeAgent ?? 'developer',
        workspaceRoot,
        sessionKey: sessionId,
      });
      clearSpinner();
      if (!streamedAny) {
        console.log(`\n${ANSI.cyan}${ANSI.bold}[${usedModel}]${ANSI.reset}\n${reply}`);
      } else {
        process.stdout.write('\n');
      }
      console.log('');
      history.push({ role: 'assistant', content: reply });
      await saveChatSession(workspaceRoot, {
        id: sessionId,
        updatedAt: new Date().toISOString(),
        mode,
        agent: activeAgent,
        messages: history,
      }).catch(() => {});
    } catch (err: unknown) {
      clearSpinner();
      if (turnAbort.signal.aborted) {
        console.log(`\n${ANSI.yellow}Turn aborted (Ctrl+C).${ANSI.reset}\n`);
        history.pop();
        return;
      }
      throw err;
    } finally {
      process.off('SIGINT', onSigint);
      await provider.dispose().catch(() => {});
    }
  };

  try {
    if (options.oneShotPrompt) {
      await sendTurn(options.oneShotPrompt);
      return;
    }

    console.log(
      `${ANSI.bold}${ANSI.cyan}Billes Agent Harness — Terminal AI Chat${ANSI.reset} ` +
        `${ANSI.dim}(provider: ${providerName}, mode: ${mode}, session: ${sessionId}, mcp tools: ${mcpTools.length})${ANSI.reset}`
    );
    if (history.length > 0) {
      console.log(`${ANSI.dim}Resumed session "${sessionId}" (${history.length} messages).${ANSI.reset}`);
    }
    console.log(
      `${ANSI.dim}Type / for commands, # for files/context (#git-diff, #mcp, #config), ↑/↓ + Enter/Tab to pick suggestions, Ctrl+C to abort, /exit to quit.${ANSI.reset}\n`
    );

    const useTtyRaw = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const rl = useTtyRaw
      ? undefined
      : readline.createInterface({
          input: process.stdin,
          output: process.stdout,
        });

    const getSuggestions = async (buf: string): Promise<LiveSuggestionItem[]> => {
      const hashMatch = buf.match(/(?:^|\s)#([A-Za-z0-9_./-]*)$/);
      if (hashMatch) {
        const q = hashMatch[1] || '';
        const builtins: LiveSuggestionItem[] = [
          { label: '#git-diff', insertText: '#git-diff ', hint: 'git status & diff' },
          { label: '#mcp', insertText: '#mcp ', hint: 'MCP tools' },
          { label: '#config', insertText: '#config ', hint: 'harness config' },
        ].filter((b) => b.label.slice(1).startsWith(q));
        const files = await listWorkspaceFilesForCompletion(workspaceRoot, q);
        return [
          ...builtins,
          ...files.map((f) => ({ label: `#${f}`, insertText: `#${f} `, hint: 'file' })),
        ].slice(0, 7);
      }
      if (/^\/[^\s]*$/.test(buf)) {
        return allSlashCommands
          .filter((c) => c.startsWith(buf))
          .slice(0, 7)
          .map((c) => ({
            label: c,
            insertText: c === '/clear' || c === '/help' || c === '/exit' || c === '/compact' || c === '/sessions' ? c : `${c} `,
          }));
      }
      return [];
    };

    const userHistory: string[] = history.filter((m) => m.role === 'user').map((m) => m.content);

    try {
      while (true) {
        const agentTag = activeAgent ? `${ANSI.magenta}@${activeAgent}${ANSI.reset} ` : '';
        const modeTag = mode === 'agent' ? `${ANSI.green}agent${ANSI.reset}` : `${ANSI.yellow}ask${ANSI.reset}`;
        const promptLabel = `${agentTag}[${modeTag}] > `;

        const line = await promptWithLiveSuggestions(promptLabel, getSuggestions, userHistory, rl);
        if (line === null) {
          break;
        }
        const trimmed = line.trim();
        if (!trimmed) continue;
        userHistory.push(trimmed);

        if (trimmed === '/exit' || trimmed === '/quit') break;
        if (trimmed === '/clear') {
          history = [];
          pendingFiles = [];
          sessionId = `chat-${Date.now().toString(36)}`;
          console.log(`${ANSI.dim}Conversation cleared (new session: ${sessionId}).${ANSI.reset}`);
          continue;
        }
        if (trimmed === '/sessions') {
          const list = await listChatSessions(workspaceRoot);
          if (list.length === 0) {
            console.log(`${ANSI.dim}No saved chat sessions yet.${ANSI.reset}`);
          } else {
            for (const s of list.slice(0, 10)) {
              const firstUser = s.messages.find((m) => m.role === 'user')?.content.slice(0, 60) || '(empty)';
              console.log(`- ${ANSI.cyan}${s.id}${ANSI.reset} (${s.messages.length} msgs, ${s.updatedAt.slice(0, 16)}): ${firstUser}`);
            }
          }
          continue;
        }
        if (trimmed.startsWith('/resume')) {
          const targetId = trimmed.slice(7).trim();
          const list = await listChatSessions(workspaceRoot);
          const match = targetId ? list.find((s) => s.id === targetId || s.id.startsWith(targetId)) : list[0];
          if (!match) {
            console.log(`${ANSI.red}No matching chat session found.${ANSI.reset}`);
          } else {
            sessionId = match.id;
            mode = match.mode;
            activeAgent = match.agent;
            history = [...match.messages];
            console.log(`${ANSI.green}Resumed "${sessionId}" (${history.length} messages).${ANSI.reset}`);
          }
          continue;
        }
        if (trimmed === '/help') {
          console.log(
            [
              `${ANSI.bold}Slash Commands:${ANSI.reset}`,
              '  /plan, /explain, /fix, /test, /review, /mcp',
              '  /skill:<name>       Load a workspace skill into context',
              '  /compact            Summarize conversation history to save tokens',
              '  /mode <agent|ask>   Switch between Agent (edit + shell) and Ask (read-only)',
              '  /agent <role|none>  Set SDD agent persona (default: none)',
              '  /model <id|default> Override model ID',
              '  /file <path>        Attach a file to your next message',
              '  /sessions           List saved terminal chat sessions',
              '  /resume [id]        Resume latest or specified chat session',
              '  /clear, /exit       Clear history or exit',
              `${ANSI.bold}Context Mentions:${ANSI.reset}`,
              '  #git-diff, #mcp, #config, #<filePath> (Tab autocompletes!)',
            ].join('\n')
          );
          continue;
        }
        if (trimmed.startsWith('/mode ')) {
          const next = trimmed.slice(6).trim().toLowerCase();
          if (next === 'ask' || next === 'agent') {
            mode = next;
            console.log(`${ANSI.dim}Mode switched to ${mode}.${ANSI.reset}`);
          } else {
            console.log(`${ANSI.red}Expected "agent" or "ask".${ANSI.reset}`);
          }
          continue;
        }
        if (trimmed.startsWith('/agent ')) {
          const raw = trimmed.slice(7).trim();
          if (raw === 'none' || raw === 'clear' || raw === '') {
            activeAgent = undefined;
            console.log(`${ANSI.dim}Agent persona cleared.${ANSI.reset}`);
          } else {
            const norm = normalizeAgentRole(raw);
            if (norm) {
              activeAgent = norm;
              console.log(`${ANSI.dim}Active agent persona: ${norm}${ANSI.reset}`);
            } else {
              console.log(`${ANSI.red}Unknown agent role "${raw}".${ANSI.reset}`);
            }
          }
          continue;
        }
        if (trimmed.startsWith('/model ')) {
          const m = trimmed.slice(7).trim();
          modelOverride = m === 'default' || !m ? undefined : m;
          console.log(`${ANSI.dim}Model: ${modelOverride || `default (${providerName})`}${ANSI.reset}`);
          continue;
        }
        if (trimmed.startsWith('/file ')) {
          const fileArg = trimmed.slice(6).trim();
          const full = path.resolve(workspaceRoot, fileArg);
          try {
            const content = await fs.readFile(full, 'utf-8');
            pendingFiles.push({ name: path.relative(workspaceRoot, full) || fileArg, content });
            console.log(`${ANSI.dim}Attached "${fileArg}" for next message.${ANSI.reset}`);
          } catch (err: unknown) {
            console.log(`${ANSI.red}Failed to read "${fileArg}": ${err instanceof Error ? err.message : String(err)}${ANSI.reset}`);
          }
          continue;
        }
        if (trimmed === '/compact') {
          if (history.length < 2) {
            console.log(`${ANSI.dim}Nothing to compact yet.${ANSI.reset}`);
            continue;
          }
          const provider = createUnifiedLlmProvider({
            provider: providerName,
            modelOverride,
            tierModels: harnessConfig?.models,
            maxAgentTurns: 1,
            sandbox: harnessConfig?.sandbox,
            workingDirectory: workspaceRoot,
          });
          try {
            const transcript = history.map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 4000)}`).join('\n\n');
            const summary = await provider(
              [
                {
                  role: 'system',
                  content: 'Summarize the conversation concisely, preserving key decisions, file paths, and open tasks.',
                },
                { role: 'user', content: transcript },
              ],
              [],
              'fast',
              { role: activeAgent ?? 'developer', workspaceRoot, sessionKey: 'terminal-chat-compact' }
            );
            history = [{ role: 'assistant', content: `**Compacted Summary:**\n${summary}` }];
            console.log(`\n${ANSI.green}Conversation compacted.${ANSI.reset}\n${summary}\n`);
          } finally {
            await provider.dispose().catch(() => {});
          }
          continue;
        }

        await sendTurn(trimmed, rl).catch((err: unknown) => {
          console.error(`${ANSI.red}Error:${ANSI.reset}`, err instanceof Error ? err.message : String(err));
        });
      }
    } finally {
      rl?.close();
    }
  } finally {
    await mcpManager.close().catch(() => {});
  }
}
