import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as readline from 'node:readline/promises';
import { runHarnessPipeline } from '../../core/harnessOrchestrator';
import { ToolDefinition } from '../../core/hostAdapter';
import { normalizeAgentRole } from '../../core/specStore';
import { createUnifiedLlmProvider } from '../../providers/providerFactory';
import { CliHostAdapter } from './cliHostAdapter';
import {
  promptWithLiveSuggestions,
  selectWithArrows,
} from './terminalPrompt';
import {
  describeToolAction,
  formatCompactTokens,
  formatToolResultLine,
  renderBottomStatusBar,
  renderMarkdownForTerminal,
  renderPromptDivider,
  renderWelcomeBanner,
} from './terminalRenderer';
import {
  buildTerminalSystemPrompt,
  createTerminalCandidateTools,
  createTerminalShellTool,
  getTerminalLiveSuggestions,
  initializeTerminalSession,
  listChatSessions,
  listWorkspaceFilesForCompletion,
  PersistedChatSession,
  resolveTerminalChatContextBlocks,
  saveChatSession,
  TerminalChatOptions,
} from './terminalSessionCore';
import { runTerminalTui } from './terminalTui';

export {
  listChatSessions,
  listWorkspaceFilesForCompletion,
  PersistedChatSession,
  resolveTerminalChatContextBlocks,
  saveChatSession,
  TerminalChatOptions,
};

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

export async function runTerminalChat(options: TerminalChatOptions): Promise<void> {
  const useTui =
    !options.classicMode &&
    !options.oneShotPrompt &&
    Boolean(process.stdin.isTTY && process.stdout.isTTY && typeof process.stdin.setRawMode === 'function');
  if (useTui) {
    await runTerminalTui(options);
    return;
  }

  const { workspaceRoot } = options;
  const session = await initializeTerminalSession(options);
  const {
    harnessConfig,
    providerName,
    mcpManager,
    mcpTools,
    gitBranch,
    sfEnabled,
    allSlashCommands,
    maxContextTokens,
    usageTracker,
  } = session;

  let mode = session.mode;
  let activeAgent = session.activeAgent;
  let modelOverride = options.modelOverride;
  let pendingFiles: Array<{ name: string; content: string }> = [...(options.initialFiles ?? [])];
  let history = session.history;
  let sessionId = session.sessionId;
  let alwaysApproveMutations = Boolean(options.autoApprove);
  let lastContextTokens = 0;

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

    const shellTool = createTerminalShellTool(workspaceRoot, harnessConfig?.sandbox, (command, args) =>
      confirmAction(`Run command: ${command} ${args.join(' ')}`)
    );
    const candidateTools = createTerminalCandidateTools(workspaceRoot, mode, mcpTools, shellTool);
    const wrappedTools: ToolDefinition[] = candidateTools.map((tool) => ({
      ...tool,
      execute: async (rawArgs: unknown) => {
        const started = Date.now();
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
          const header = `${ANSI.cyan}╭─ ${tool.name === 'edit_project_file' ? 'Edit' : 'Write'}: ${fp} ─${ANSI.reset}`;
          const ok = await confirmAction(`${tool.name}: ${fp}`, previewDiff ? `${header}\n${previewDiff}` : header);
          if (!ok) {
            throw new Error(`User declined ${tool.name} on "${fp}".`);
          }
        } else if (tool.name !== 'run_shell_command') {
          clearSpinner();
          process.stdout.write(`${ANSI.dim}  ⠋ ${describeToolAction(tool.name, rawArgs)}...${ANSI.reset}\n`);
        }

        try {
          const result = await tool.execute(rawArgs);
          if (tool.name !== 'run_shell_command') {
            console.log(formatToolResultLine(tool.name, rawArgs, Date.now() - started, true));
          }
          return result;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.log(formatToolResultLine(tool.name, rawArgs, Date.now() - started, false, msg));
          throw err;
        }
      },
    }));

    const systemPrompt = buildTerminalSystemPrompt({
      workspaceRoot,
      mode,
      sfEnabled,
      activeAgent,
      contextBlocks,
    });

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
      onUsage: (u) => {
        usageTracker.recordUsage({ ...u, provider: providerName });
        const turnTotal = (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.outputTokens ?? 0);
        if (turnTotal > 0) {
          lastContextTokens = turnTotal;
        }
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

    const turnStart = Date.now();
    try {
      const reply = await provider(messages, wrappedTools, 'standard', {
        role: activeAgent ?? 'developer',
        workspaceRoot,
        sessionKey: sessionId,
      });
      clearSpinner();
      if (!streamedAny) {
        console.log(`\n${ANSI.cyan}${ANSI.bold}◆ ${usedModel}${ANSI.reset}\n${renderMarkdownForTerminal(reply)}`);
      } else {
        process.stdout.write('\n');
      }
      const elapsedSec = ((Date.now() - turnStart) / 1000).toFixed(1);
      const summary = usageTracker.getSummary();
      const ctxUsed = lastContextTokens || Math.ceil(history.reduce((acc, m) => acc + m.content.length, 0) / 4);
      console.log(
        `${ANSI.dim}  ⏱ ${elapsedSec}s · ${mode} · ${usedModel} · ctx ${formatCompactTokens(ctxUsed)}/${formatCompactTokens(maxContextTokens)} · ${summary.totalAiCredits.toFixed(4)} credits${ANSI.reset}\n`
      );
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

    const projectLabel = path.basename(workspaceRoot) || workspaceRoot;

    console.log(
      renderWelcomeBanner({
        workspaceName: projectLabel,
        gitBranch,
        provider: providerName,
        model: modelOverride,
        mode,
        mcpToolsCount: mcpTools.length,
        resumedSession: history.length > 0 ? { id: sessionId, messagesCount: history.length } : undefined,
      })
    );

    const useTtyRaw = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const rl = useTtyRaw
      ? undefined
      : readline.createInterface({
          input: process.stdin,
          output: process.stdout,
        });

    const getSuggestions = (buf: string) => getTerminalLiveSuggestions(workspaceRoot, buf, allSlashCommands, 7);

    const userHistory: string[] = history.filter((m) => m.role === 'user').map((m) => m.content);

    try {
      while (true) {
        const agentTag = activeAgent ? `${ANSI.magenta}@${activeAgent}${ANSI.reset} ` : '';
        const modeTag = mode === 'agent' ? `${ANSI.green}● agent${ANSI.reset}` : `${ANSI.yellow}○ ask${ANSI.reset}`;
        const branchTag = gitBranch ? `${ANSI.dim}${gitBranch}${ANSI.reset} · ` : '';
        const statusLine = `${branchTag}${agentTag}${modeTag} ${ANSI.dim}· ${modelOverride || providerName}${ANSI.reset}`;
        console.log(renderPromptDivider(statusLine));
        const promptLabel = `${ANSI.cyan}${ANSI.bold}❯${ANSI.reset} `;
        const summary = usageTracker.getSummary();
        const estimatedCtx = Math.ceil(history.reduce((acc, m) => acc + m.content.length, 0) / 4);
        const footerLine = renderBottomStatusBar({
          contextTokens: lastContextTokens || estimatedCtx,
          maxContextTokens,
          inputTokens: summary.totalInputTokens,
          outputTokens: summary.totalOutputTokens,
          cacheReadTokens: summary.totalCacheReadTokens,
          aiCredits: summary.totalAiCredits,
          calls: summary.totalCalls,
        });

        const line = await promptWithLiveSuggestions(promptLabel, getSuggestions, userHistory, rl, footerLine);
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
          lastContextTokens = 0;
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
              '  /sdd <request>      Launch the 6-agent SDD pipeline for a feature request',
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
        if (trimmed === '/sdd' || trimmed.startsWith('/sdd ')) {
          const req = trimmed.slice(4).trim();
          const featureReq =
            req ||
            (await promptWithLiveSuggestions(`${ANSI.cyan}SDD feature request > ${ANSI.reset}`, async () => [], [], rl))?.trim();
          if (!featureReq) {
            console.log(`${ANSI.dim}Cancelled SDD pipeline.${ANSI.reset}`);
            continue;
          }
          const sddProvider = createUnifiedLlmProvider({
            provider: providerName,
            modelOverride,
            tierModels: harnessConfig?.models,
            maxAgentTurns: harnessConfig?.budgets?.maxAgentTurns,
            sandbox: harnessConfig?.sandbox,
            workingDirectory: workspaceRoot,
          });
          const sddAdapter = new CliHostAdapter(
            workspaceRoot,
            undefined,
            undefined,
            alwaysApproveMutations,
            sddProvider,
            false,
            undefined,
            (role) => mcpManager.getTools(role)
          );
          try {
            await runHarnessPipeline(featureReq, sddAdapter);
          } catch (err: unknown) {
            console.error(`${ANSI.red}SDD Error:${ANSI.reset}`, err instanceof Error ? err.message : String(err));
          } finally {
            await sddProvider.dispose().catch(() => {});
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
