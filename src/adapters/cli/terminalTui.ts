import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { SddRole } from '../../config/agentPolicies';
import { loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { execCommandWithSandbox } from '../../core/dockerSandbox';
import { runHarnessPipeline } from '../../core/harnessOrchestrator';
import { ToolDefinition } from '../../core/hostAdapter';
import { discoverSkills } from '../../core/skillLoader';
import { normalizeAgentRole } from '../../core/specStore';
import { UsageTracker } from '../../core/usageTracker';
import { createUnifiedLlmProvider, resolveProviderName } from '../../providers/providerFactory';
import { createScopedTools } from '../../tools/scopedFileTools';
import { hydrateOnePasswordSecrets } from '../../utils/onePassword';
import { execLocalCommand, toSchemaJson } from '../../utils/processRunner';
import { McpClientManager } from '../mcp/mcpClient';
import { CliHostAdapter } from './cliHostAdapter';
import {
  listChatSessions,
  listWorkspaceFilesForCompletion,
  resolveTerminalChatContextBlocks,
  saveChatSession,
  TerminalChatOptions,
} from './terminalChat';
import { applySuggestionToBuffer, LiveSuggestionItem } from './terminalPrompt';
import { describeToolAction, formatCompactTokens, stripAnsi } from './terminalRenderer';
import { z } from 'zod';

const ShellInputSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
});

// 24-bit TrueColor palette matching Claw TUI
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  bgMain: '\x1b[48;2;11;15;20m',
  bgCard: '\x1b[48;2;17;24;34m',
  bgPill: '\x1b[48;2;24;33;47m',
  bgAdd: '\x1b[48;2;13;43;29m',
  bgDel: '\x1b[48;2;49;20;25m',
  bgBtnCyan: '\x1b[48;2;56;189;248m\x1b[38;2;11;15;20m',
  bgBtnDark: '\x1b[48;2;30;41;59m\x1b[38;2;226;232;240m',
  bgBtnRed: '\x1b[48;2;220;38;38m\x1b[38;2;255;255;255m',
  fgText: '\x1b[38;2;226;232;240m',
  fgMuted: '\x1b[38;2;148;163;184m',
  fgDim: '\x1b[38;2;100;116;139m',
  fgBorder: '\x1b[38;2;36;48;66m',
  fgCyan: '\x1b[38;2;56;189;248m',
  fgGreen: '\x1b[38;2;52;211;153m',
  fgRed: '\x1b[38;2;248;113;113m',
  fgAmber: '\x1b[38;2;251;191;36m',
  fgPurple: '\x1b[38;2;167;139;250m',
};

export interface TuiPlanStep {
  label: string;
  status: 'done' | 'active' | 'pending';
}

export interface TuiPatchFile {
  filePath: string;
  added: number;
  removed: number;
  oldText: string;
  newText: string;
}

export type TuiFeedEntry =
  | { kind: 'user'; text: string; time: string }
  | { kind: 'assistant'; text: string; streaming?: boolean }
  | { kind: 'tool'; name: string; label: string; summary: string; status: 'running' | 'done' | 'error'; durationMs?: number }
  | { kind: 'system'; text: string; tone?: 'info' | 'warn' | 'error' };

export interface TuiPendingApproval {
  title: string;
  detail: string;
  filePath?: string;
  resolve: (choice: 'yes' | 'no' | 'always') => void;
}

export interface TuiState {
  workspaceName: string;
  gitBranch?: string;
  provider: string;
  model?: string;
  mode: 'agent' | 'ask';
  activeAgent?: SddRole;
  sessionId: string;
  mcpCount: number;
  contextTokens: number;
  maxContextTokens: number;
  aiCredits: number;
  calls: number;
  feed: TuiFeedEntry[];
  planSteps: TuiPlanStep[];
  patches: TuiPatchFile[];
  selectedPatchIdx: number;
  pendingApproval?: TuiPendingApproval;
  inputBuffer: string;
  suggestions: LiveSuggestionItem[];
  suggestionIdx: number;
  leftScrollOffset: number;
  rightScrollOffset: number;
  focusPane: 'input' | 'patch';
  isBusy: boolean;
  spinnerFrame: number;
}

function visLen(s: string): number {
  return stripAnsi(s).length;
}

function clipVisible(s: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  let out = '';
  let count = 0;
  let i = 0;
  while (i < s.length) {
    if (s[i] === '\x1b' && s[i + 1] === '[') {
      const end = s.indexOf('m', i);
      if (end !== -1) {
        out += s.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    if (count >= maxWidth) break;
    out += s[i];
    count++;
    i++;
  }
  return out + C.reset;
}

function padRight(s: string, width: number, bg = ''): string {
  const clipped = visLen(s) > width ? clipVisible(s, Math.max(0, width - 1)) + '…' : s;
  const pad = Math.max(0, width - visLen(clipped));
  return `${bg}${clipped}${bg}${' '.repeat(pad)}${C.reset}`;
}

function wrapPlain(text: string, width: number): string[] {
  if (width <= 4) return [text.slice(0, Math.max(1, width))];
  const out: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.length <= width) {
      out.push(rawLine);
      continue;
    }
    let remaining = rawLine;
    while (remaining.length > width) {
      let breakAt = remaining.lastIndexOf(' ', width);
      if (breakAt <= 0) breakAt = width;
      out.push(remaining.slice(0, breakAt));
      remaining = remaining.slice(breakAt).trimStart();
    }
    if (remaining.length > 0 || rawLine.length === 0) {
      out.push(remaining);
    }
  }
  return out;
}

function makeCard(innerLines: string[], width: number, borderColor = C.fgBorder, bg = C.bgCard): string[] {
  const innerW = Math.max(8, width - 4);
  const top = `${bg}${borderColor}╭${'─'.repeat(width - 2)}╮${C.reset}`;
  const bottom = `${bg}${borderColor}╰${'─'.repeat(width - 2)}╯${C.reset}`;
  const body = innerLines.map(
    (line) => `${bg}${borderColor}│${C.reset} ${padRight(line, innerW, bg)} ${bg}${borderColor}│${C.reset}`
  );
  return [top, ...body, bottom];
}

function computeLineDiff(oldText: string, newText: string): {
  added: number;
  removed: number;
  rows: Array<{ type: 'ctx' | 'del' | 'add'; oldNo?: number; newNo?: number; text: string }>;
} {
  const oldLines = oldText ? oldText.split(/\r?\n/) : [];
  const newLines = newText ? newText.split(/\r?\n/) : [];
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
  const rows: Array<{ type: 'ctx' | 'del' | 'add'; oldNo?: number; newNo?: number; text: string }> = [];

  if (prefix > 0) {
    rows.push({ type: 'ctx', oldNo: prefix, newNo: prefix, text: oldLines[prefix - 1] });
  }
  removed.forEach((line, idx) => {
    rows.push({ type: 'del', oldNo: prefix + idx + 1, text: line });
  });
  added.forEach((line, idx) => {
    rows.push({ type: 'add', newNo: prefix + idx + 1, text: line });
  });
  if (suffix > 0) {
    rows.push({
      type: 'ctx',
      oldNo: oldLines.length - suffix + 1,
      newNo: newLines.length - suffix + 1,
      text: oldLines[oldLines.length - suffix],
    });
  }

  return { added: added.length, removed: removed.length, rows };
}

function buildLeftPaneLines(state: TuiState, width: number): string[] {
  const lines: string[] = [];
  const cardInnerW = Math.max(12, width - 4);
  const spinChars = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

  if (state.feed.length === 0) {
    lines.push(
      ...makeCard(
        [
          `${C.fgCyan}${C.bold}Bille's Harness CLI${C.reset}  ${C.fgDim}ready${C.reset}`,
          `${C.fgText}Ask anything about your codebase, run tools, or type ${C.fgCyan}/sdd${C.fgText} for the 6-agent pipeline.${C.reset}`,
        ],
        width,
        C.fgBorder
      )
    );
  }

  for (const entry of state.feed) {
    if (entry.kind === 'user') {
      const header = `${C.fgCyan}${C.bold}USER PROMPT${C.reset}${' '.repeat(Math.max(1, cardInnerW - 11 - entry.time.length))}${C.fgDim}${entry.time}${C.reset}`;
      const wrapped = wrapPlain(entry.text, cardInnerW).map((l) => `${C.fgText}${l}${C.reset}`);
      lines.push(...makeCard([header, ...wrapped], width, C.fgBorder));
      lines.push('');
    } else if (entry.kind === 'assistant') {
      for (const raw of wrapPlain(entry.text, width - 1)) {
        const formatted = raw
          .replace(/`([^`]+)`/g, `${C.bgPill}${C.fgCyan} $1 ${C.reset}${C.fgText}`)
          .replace(/\*\*([^*]+)\*\*/g, `${C.bold}$1${C.reset}`);
        lines.push(`${C.fgText}${formatted}${C.reset}`);
      }
      if (entry.streaming) {
        lines.push(`${C.fgCyan}${spinChars[state.spinnerFrame % spinChars.length]} streaming...${C.reset}`);
      }
      lines.push('');
    } else if (entry.kind === 'tool') {
      const icon =
        entry.status === 'running'
          ? `${C.fgCyan}${spinChars[state.spinnerFrame % spinChars.length]}`
          : entry.status === 'done'
            ? `${C.fgGreen}✓`
            : `${C.fgRed}✗`;
      const dur = entry.durationMs !== undefined ? `${(entry.durationMs / 1000).toFixed(2)}s` : '...';
      const head = `${icon}${C.reset} ${C.fgText}${entry.label}${C.reset}`;
      const gap = Math.max(1, cardInnerW - visLen(head) - dur.length);
      const topRow = `${head}${' '.repeat(gap)}${C.fgGreen}${dur}${C.reset}`;
      const bodyRows = wrapPlain(entry.summary || 'Executing...', cardInnerW)
        .slice(0, 2)
        .map((l) => `${C.fgMuted}${l}${C.reset}`);
      lines.push(...makeCard([topRow, ...bodyRows], width, entry.status === 'error' ? C.fgRed : C.fgBorder));
    } else if (entry.kind === 'system') {
      const color = entry.tone === 'error' ? C.fgRed : entry.tone === 'warn' ? C.fgAmber : C.fgMuted;
      for (const l of wrapPlain(entry.text, width - 2)) {
        lines.push(`  ${color}${l}${C.reset}`);
      }
      lines.push('');
    }
  }

  if (state.pendingApproval) {
    const badge = `${C.bgPill}${C.fgAmber} Awaiting approval ${C.reset}`;
    const title = `${C.fgCyan}✎ ${C.bold}${state.pendingApproval.title}${C.reset}`;
    const gap = Math.max(1, cardInnerW - visLen(title) - visLen(badge));
    const header = `${title}${' '.repeat(gap)}${badge}`;
    const detailLines = wrapPlain(state.pendingApproval.detail, cardInnerW)
      .slice(0, 2)
      .map((l) => `${C.fgMuted}${l}${C.reset}`);
    const buttons =
      `${C.bgBtnCyan}${C.bold} [y] Approve ${C.reset}  ` +
      `${C.bgBtnDark} [a] Always allow ${C.reset}  ` +
      `${C.bgBtnRed}${C.bold} [n] Reject ${C.reset}`;
    lines.push(...makeCard([header, '', ...detailLines, '', buttons], width, C.fgCyan));
  } else if (state.isBusy && !state.feed.some((e) => e.kind === 'assistant' && e.streaming)) {
    lines.push(`${C.fgCyan}${spinChars[state.spinnerFrame % spinChars.length]} Thinking...${C.reset}`);
  }

  return lines;
}

function buildRightPaneLines(state: TuiState, width: number): string[] {
  const lines: string[] = [];

  // 1. Execution plan section
  const doneCount = state.planSteps.filter((s) => s.status === 'done').length;
  const planRight = `${doneCount} of ${state.planSteps.length} done`;
  const planHeader = `${C.bold}${C.fgText}Execution plan${C.reset}${' '.repeat(Math.max(1, width - 14 - planRight.length))}${C.fgDim}${planRight}${C.reset}`;
  lines.push(planHeader);
  lines.push(`${C.fgBorder}${'─'.repeat(width)}${C.reset}`);

  for (const step of state.planSteps) {
    const mark =
      step.status === 'done'
        ? `${C.fgGreen}[x]${C.reset}`
        : step.status === 'active'
          ? `${C.fgCyan}[>]${C.reset}`
          : `${C.fgDim}[ ]${C.reset}`;
    const textColor =
      step.status === 'done' ? C.fgDim : step.status === 'active' ? `${C.bold}${C.fgText}` : C.fgMuted;
    lines.push(padRight(`${mark} ${textColor}${step.label}${C.reset}`, width));
  }

  lines.push('');

  // 2. Patch inspector section
  const totalAdd = state.patches.reduce((a, p) => a + p.added, 0);
  const totalDel = state.patches.reduce((a, p) => a + p.removed, 0);
  const statStr = `${C.fgGreen}+${totalAdd} ${C.fgRed}-${totalDel}${C.reset}`;
  const patchTitle = `${C.bold}${C.fgText}Patch inspector${C.reset}`;
  lines.push(`${patchTitle}${' '.repeat(Math.max(1, width - visLen(patchTitle) - visLen(statStr)))}${statStr}`);
  lines.push(`${C.fgBorder}${'─'.repeat(width)}${C.reset}`);

  if (state.patches.length === 0) {
    lines.push(`${C.fgDim}No file patches in this session yet.${C.reset}`);
    return lines;
  }

  // File tabs
  const tabs = state.patches
    .slice(0, 3)
    .map((p, idx) => {
      const name = path.basename(p.filePath);
      const active = idx === state.selectedPatchIdx;
      const border = active ? C.fgCyan : C.fgBorder;
      return `${border}[${active ? C.fgText + C.bold : C.fgMuted}${name} ${C.fgGreen}+${p.added}${C.fgRed}-${p.removed}${border}]${C.reset}`;
    })
    .join(' ');
  lines.push(padRight(tabs, width));

  const patch = state.patches[state.selectedPatchIdx] ?? state.patches[0];
  const diff = computeLineDiff(patch.oldText, patch.newText);
  const hunkHead = `${C.fgMuted}@@ ${patch.filePath} @@${C.reset}`;
  lines.push(padRight(hunkHead, width, C.bgPill));

  const codeW = Math.max(10, width - 7);
  for (const row of diff.rows) {
    const ln = String(row.newNo ?? row.oldNo ?? '').padStart(3, ' ');
    if (row.type === 'del') {
      lines.push(padRight(`${C.fgRed}${ln} - ${row.text.slice(0, codeW)}${C.reset}`, width, C.bgDel));
    } else if (row.type === 'add') {
      lines.push(padRight(`${C.fgGreen}${ln} + ${row.text.slice(0, codeW)}${C.reset}`, width, C.bgAdd));
    } else {
      lines.push(padRight(`${C.fgDim}${ln}   ${row.text.slice(0, codeW)}${C.reset}`, width, C.bgCard));
    }
  }

  return lines;
}

/**
 * Pure frame renderer for Claw-style split-pane Terminal UI.
 */
export function renderTuiFrame(state: TuiState, cols: number, rows: number): string {
  const w = Math.max(60, cols);
  const h = Math.max(18, rows);
  const out: string[] = [];

  // 1. Top Header Bar
  const branchPill = state.gitBranch ? ` ${C.bgPill}${C.fgMuted} ⎇ ${state.gitBranch} ${C.reset}` : '';
  const leftHdr = `${C.fgGreen}●${C.reset} ${C.bold}${C.fgText}Bille's Harness CLI${C.reset}  ${C.fgMuted}${state.workspaceName}${C.reset}${branchPill}`;
  const modelLabel = state.model || state.provider;
  const ctxStr = `${formatCompactTokens(state.contextTokens)} / ${formatCompactTokens(state.maxContextTokens)}`;
  const modePill =
    state.mode === 'agent'
      ? `${C.bgPill}${C.fgCyan} Agent ${C.reset}`
      : `${C.bgPill}${C.fgAmber} Ask ${C.reset}`;
  const rightHdr =
    `${C.fgDim}Model ${C.fgText}${modelLabel}${C.reset}  ` +
    `${C.fgDim}Context ${C.fgText}${ctxStr}${C.reset}  ` +
    `${C.fgDim}Credits ${C.fgAmber}${state.aiCredits.toFixed(4)}${C.reset}  ` +
    modePill;

  const hdrGap = Math.max(1, w - visLen(leftHdr) - visLen(rightHdr) - 2);
  out.push(padRight(` ${leftHdr}${' '.repeat(hdrGap)}${rightHdr} `, w, C.bgMain));
  out.push(`${C.bgMain}${C.fgBorder}${'─'.repeat(w)}${C.reset}`);

  // 2. Body Area (reserve 2 top + 4 bottom = 6 rows, plus any suggestion rows)
  const suggRows = Math.min(6, state.suggestions.length);
  const bodyHeight = Math.max(6, h - 6 - suggRows);
  const splitMode = w >= 100;

  if (splitMode) {
    const leftW = Math.floor((w - 3) * 0.56);
    const rightW = w - 3 - leftW;
    const allLeft = buildLeftPaneLines(state, leftW);
    const allRight = buildRightPaneLines(state, rightW);

    const maxLeftScroll = Math.max(0, allLeft.length - bodyHeight);
    const leftStart = Math.max(0, maxLeftScroll - state.leftScrollOffset);
    const leftSlice = allLeft.slice(leftStart, leftStart + bodyHeight);

    const maxRightScroll = Math.max(0, allRight.length - bodyHeight);
    const rightStart = Math.min(maxRightScroll, state.rightScrollOffset);
    const rightSlice = allRight.slice(rightStart, rightStart + bodyHeight);

    for (let r = 0; r < bodyHeight; r++) {
      const lLine = padRight(leftSlice[r] ?? '', leftW, C.bgMain);
      const rLine = padRight(rightSlice[r] ?? '', rightW, C.bgMain);
      out.push(`${C.bgMain} ${lLine}${C.fgBorder}│${C.reset}${C.bgMain} ${rLine}${C.reset}`);
    }
  } else {
    const singleW = w - 2;
    const allLeft = buildLeftPaneLines(state, singleW);
    const maxLeftScroll = Math.max(0, allLeft.length - bodyHeight);
    const leftStart = Math.max(0, maxLeftScroll - state.leftScrollOffset);
    const leftSlice = allLeft.slice(leftStart, leftStart + bodyHeight);
    for (let r = 0; r < bodyHeight; r++) {
      out.push(padRight(` ${leftSlice[r] ?? ''}`, w, C.bgMain));
    }
  }

  // 3. Optional Suggestions Drawer above Input
  if (suggRows > 0) {
    for (let i = 0; i < suggRows; i++) {
      const item = state.suggestions[i];
      const active = i === state.suggestionIdx;
      const ptr = active ? `${C.fgCyan}❯` : ' ';
      const lbl = active ? `${C.fgCyan}${C.bold}${item.label}` : `${C.fgText}${item.label}`;
      const hint = item.hint ? ` ${C.fgDim}— ${item.hint}` : '';
      out.push(padRight(`  ${ptr} ${lbl}${hint}${C.reset}`, w, C.bgCard));
    }
  }

  // 4. Bottom Input Box + Keybinding Bar
  out.push(`${C.bgMain}${C.fgBorder}${'─'.repeat(w)}${C.reset}`);
  const pills = `${C.bgPill}${C.fgMuted} /sdd ${C.reset} ${C.bgPill}${C.fgMuted} /test ${C.reset} ${C.bgPill}${C.fgMuted} /clear ${C.reset}`;
  const placeholder = state.pendingApproval
    ? `${C.fgDim}Press [y] approve, [a] always, [n] reject...${C.reset}`
    : `${C.fgDim}Ask Bille's, @file, #git-diff, or / for commands...${C.reset}`;
  const promptText = state.inputBuffer
    ? `${C.fgText}${state.inputBuffer}${C.fgCyan}█${C.reset}`
    : `${C.fgCyan}█${C.reset}${placeholder}`;
  const inputLeft = ` ${C.fgCyan}${C.bold}>${C.reset} ${promptText}`;
  const inputGap = Math.max(1, w - visLen(inputLeft) - visLen(pills) - 2);
  out.push(padRight(`${inputLeft}${' '.repeat(inputGap)}${pills} `, w, C.bgCard));

  const keysHint =
    ` ${C.fgDim}[Tab] Switch patch  [PgUp/PgDn] Scroll  [Ctrl+C] Abort  /exit Quit${C.reset}`;
  const rightFoot = `${C.fgDim}Bille's Harness CLI v0.1.0 · session ${state.sessionId}${C.reset} `;
  const footGap = Math.max(1, w - visLen(keysHint) - visLen(rightFoot));
  out.push(padRight(`${keysHint}${' '.repeat(footGap)}${rightFoot}`, w, C.bgMain));

  return '\x1b[H' + out.slice(0, h).join('\n');
}

export async function runTerminalTui(options: TerminalChatOptions): Promise<void> {
  const { workspaceRoot } = options;
  const harnessConfig = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
  if (harnessConfig?.onePassword?.enabled) {
    await hydrateOnePasswordSecrets(harnessConfig.onePassword, workspaceRoot).catch(() => {});
  }

  const providerName = resolveProviderName(options.providerFlag, harnessConfig?.provider);
  const mcpManager = new McpClientManager(workspaceRoot, {
    sandbox: harnessConfig?.sandbox,
    timeoutMs: 8000,
  });
  const mcpTools = await mcpManager.start().catch(() => []);

  const branchRes = await execLocalCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], workspaceRoot, 2500).catch(
    () => undefined
  );
  const gitBranch = branchRes?.exitCode === 0 ? branchRes.stdout.trim() : undefined;

  const skills = await discoverSkills(workspaceRoot).catch(() => []);
  const sfEnabled = harnessConfig?.features?.salesforce ?? true;
  const coreCommands = [
    '/plan',
    '/explain',
    '/fix',
    '/test',
    '/review',
    '/sdd',
    '/mcp',
    '/compact',
    '/mode',
    '/agent',
    '/model',
    '/clear',
    '/help',
    '/exit',
  ];
  const allSlashCommands = [...coreCommands, ...skills.map((s) => `/skill:${s.name}`)];

  let sessionId = `chat-${Date.now().toString(36)}`;
  let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let alwaysApproveMutations = Boolean(options.autoApprove);
  const maxContextTokens = harnessConfig?.budgets?.maxTokensPerRun ?? 128_000;
  const usageTracker = new UsageTracker({
    maxCreditsPerRun: harnessConfig?.budgets?.maxCreditsPerRun,
    maxTokensPerRun: harnessConfig?.budgets?.maxTokensPerRun,
  });

  if (options.continueLast) {
    const recent = await listChatSessions(workspaceRoot);
    if (recent.length > 0) {
      sessionId = recent[0].id;
      history = [...recent[0].messages];
    }
  }

  const state: TuiState = {
    workspaceName: path.basename(workspaceRoot) || workspaceRoot,
    gitBranch,
    provider: providerName,
    model: options.modelOverride,
    mode: options.initialMode ?? 'agent',
    activeAgent: options.initialAgent,
    sessionId,
    mcpCount: mcpTools.length,
    contextTokens: Math.ceil(history.reduce((a, m) => a + m.content.length, 0) / 4),
    maxContextTokens,
    aiCredits: 0,
    calls: 0,
    feed: history.map((m) =>
      m.role === 'user'
        ? { kind: 'user', text: m.content, time: 'resumed' }
        : { kind: 'assistant', text: m.content }
    ) as TuiFeedEntry[],
    planSteps: [
      { label: 'Inspect workspace & context', status: 'done' },
      { label: 'Interactive coding session', status: 'active' },
    ],
    patches: [],
    selectedPatchIdx: 0,
    inputBuffer: '',
    suggestions: [],
    suggestionIdx: 0,
    leftScrollOffset: 0,
    rightScrollOffset: 0,
    focusPane: 'input',
    isBusy: false,
    spinnerFrame: 0,
  };

  let pendingFiles: Array<{ name: string; content: string }> = [...(options.initialFiles ?? [])];
  const inputHistory: string[] = history.filter((m) => m.role === 'user').map((m) => m.content);
  let historyIdx = inputHistory.length;
  let activeTurnAbort: AbortController | undefined;

  const paint = () => {
    const cols = process.stdout.columns || 120;
    const rows = process.stdout.rows || 36;
    process.stdout.write(renderTuiFrame(state, cols, rows));
  };

  const spinnerTimer = setInterval(() => {
    if (state.isBusy) {
      state.spinnerFrame++;
      paint();
    }
  }, 100);

  const onResize = () => paint();
  process.stdout.on('resize', onResize);

  // Enter alternate screen & hide hardware cursor
  process.stdout.write('\x1b[?1049h\x1b[?25l');
  const wasRaw = process.stdin.isRaw;
  if (typeof process.stdin.setRawMode === 'function') {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();

  const cleanup = () => {
    clearInterval(spinnerTimer);
    process.stdout.off('resize', onResize);
    if (typeof process.stdin.setRawMode === 'function') {
      process.stdin.setRawMode(Boolean(wasRaw));
    }
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  };

  const refreshSuggestions = async () => {
    const buf = state.inputBuffer;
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
      state.suggestions = [
        ...builtins,
        ...files.map((f) => ({ label: `${prefix}${f}`, insertText: `${prefix}${f} `, hint: 'file' })),
      ].slice(0, 6);
      state.suggestionIdx = 0;
    } else if (/^\/[^\s]*$/.test(buf)) {
      state.suggestions = allSlashCommands
        .filter((c) => c.startsWith(buf))
        .slice(0, 6)
        .map((c) => ({
          label: c,
          insertText: c === '/clear' || c === '/help' || c === '/exit' || c === '/compact' ? c : `${c} `,
        }));
      state.suggestionIdx = 0;
    } else {
      state.suggestions = [];
    }
    paint();
  };

  const requestApproval = (title: string, detail: string, filePath?: string): Promise<'yes' | 'no' | 'always'> => {
    if (alwaysApproveMutations) return Promise.resolve('yes');
    return new Promise((resolve) => {
      state.pendingApproval = {
        title,
        detail,
        filePath,
        resolve: (choice) => {
          state.pendingApproval = undefined;
          if (choice === 'always') alwaysApproveMutations = true;
          paint();
          resolve(choice);
        },
      };
      paint();
    });
  };

  const runTurn = async (userText: string) => {
    const now = new Date().toTimeString().slice(0, 8);
    state.feed.push({ kind: 'user', text: userText, time: now });
    state.isBusy = true;
    state.leftScrollOffset = 0;
    paint();

    const contextBlocks = await resolveTerminalChatContextBlocks(
      workspaceRoot,
      userText,
      pendingFiles,
      mcpTools.length,
      mcpTools.map((t) => t.name)
    );
    pendingFiles = [];

    const READ_ONLY_NAMES = new Set(['read_project_file', 'search_project_files', 'list_project_files']);
    const baseTools = createScopedTools(
      workspaceRoot,
      state.mode === 'agent' ? ['**/*'] : [],
      undefined,
      state.mode === 'agent' ? { allowCreateUnderPrefixes: ['.'] } : undefined
    ).filter((t) => state.mode === 'agent' || READ_ONLY_NAMES.has(t.name));

    const shellTool: ToolDefinition = {
      name: 'run_shell_command',
      description: 'Execute a shell command inside the workspace.',
      inputSchema: toSchemaJson(ShellInputSchema),
      execute: async (rawArgs: unknown) => {
        const { command, args } = ShellInputSchema.parse(rawArgs);
        const choice = await requestApproval(`bash ${command}`, `${command} ${args.join(' ')}`);
        if (choice === 'no') throw new Error('User declined shell command.');
        const res = await execCommandWithSandbox(harnessConfig?.sandbox, workspaceRoot, command, args, 60_000);
        return { exitCode: res.exitCode, stdout: res.stdout.slice(0, 8000), stderr: res.stderr.slice(0, 4000) };
      },
    };

    const candidateTools = state.mode === 'agent' ? [...baseTools, shellTool, ...mcpTools] : [...baseTools, ...mcpTools];
    const wrappedTools: ToolDefinition[] = candidateTools.map((tool) => ({
      ...tool,
      execute: async (rawArgs: unknown) => {
        const started = Date.now();
        const rec = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
        const label = describeToolAction(tool.name, rawArgs);
        const toolEntry: TuiFeedEntry = {
          kind: 'tool',
          name: tool.name,
          label,
          summary: 'Running...',
          status: 'running',
        };
        state.feed.push(toolEntry);

        if (tool.name === 'write_project_file' || tool.name === 'edit_project_file') {
          const fp = String(rec.filePath ?? '');
          let oldText = '';
          let newText = '';
          if (tool.name === 'edit_project_file' && typeof rec.oldText === 'string' && typeof rec.newText === 'string') {
            oldText = rec.oldText;
            newText = rec.newText;
          } else if (tool.name === 'write_project_file' && typeof rec.content === 'string') {
            oldText = await fs.readFile(path.resolve(workspaceRoot, fp), 'utf-8').catch(() => '');
            newText = rec.content;
          }
          const diff = computeLineDiff(oldText, newText);
          const existingIdx = state.patches.findIndex((p) => p.filePath === fp);
          const patchItem: TuiPatchFile = { filePath: fp, added: diff.added, removed: diff.removed, oldText, newText };
          if (existingIdx >= 0) {
            state.patches[existingIdx] = patchItem;
            state.selectedPatchIdx = existingIdx;
          } else {
            state.patches.unshift(patchItem);
            state.selectedPatchIdx = 0;
          }

          const choice = await requestApproval(
            `${tool.name === 'edit_project_file' ? 'apply_patch' : 'write_file'} ${fp}`,
            `Proposed changes (+${diff.added} -${diff.removed} lines)`,
            fp
          );
          if (choice === 'no') {
            toolEntry.status = 'error';
            toolEntry.summary = 'Declined by user.';
            toolEntry.durationMs = Date.now() - started;
            paint();
            throw new Error(`User declined ${tool.name} on "${fp}".`);
          }
        }
        paint();

        try {
          const result = await tool.execute(rawArgs);
          toolEntry.status = 'done';
          toolEntry.durationMs = Date.now() - started;
          toolEntry.summary = typeof result === 'string' ? result.slice(0, 120) : 'Completed.';
          paint();
          return result;
        } catch (err: unknown) {
          toolEntry.status = 'error';
          toolEntry.durationMs = Date.now() - started;
          toolEntry.summary = err instanceof Error ? err.message : String(err);
          paint();
          throw err;
        }
      },
    }));

    const systemPrompt = [
      "You are the Bille's Agent Harness Terminal AI Assistant.",
      `Workspace: ${workspaceRoot}`,
      `Mode: ${state.mode}.`,
      sfEnabled ? 'Salesforce features are enabled.' : 'General software/Git repository mode.',
      'Answer concisely in Markdown.',
      contextBlocks.length > 0 ? `\nAttached Context:\n${contextBlocks.join('\n\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    history.push({ role: 'user', content: userText });
    const messages = [{ role: 'system' as const, content: systemPrompt }, ...history.slice(-24)];

    activeTurnAbort = new AbortController();
    const assistantEntry: TuiFeedEntry = { kind: 'assistant', text: '', streaming: true };
    state.feed.push(assistantEntry);

    const provider = createUnifiedLlmProvider({
      provider: providerName,
      modelOverride: state.model,
      tierModels: harnessConfig?.models,
      maxAgentTurns: 12,
      sandbox: harnessConfig?.sandbox,
      workingDirectory: workspaceRoot,
      signal: activeTurnAbort.signal,
      onModelSelected: (info) => {
        state.model = info.model;
      },
      onUsage: (u) => {
        const s = usageTracker.recordUsage({ ...u, provider: providerName });
        state.aiCredits = s.totalAiCredits;
        state.calls = s.totalCalls;
        const turnTotal = (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.outputTokens ?? 0);
        if (turnTotal > 0) state.contextTokens = turnTotal;
      },
      onTextDelta: (delta) => {
        assistantEntry.text += delta;
        paint();
      },
    });

    try {
      const reply = await provider(messages, wrappedTools, 'standard', {
        role: state.activeAgent ?? 'developer',
        workspaceRoot,
        sessionKey: sessionId,
      });
      assistantEntry.text = reply;
      assistantEntry.streaming = false;
      history.push({ role: 'assistant', content: reply });
      await saveChatSession(workspaceRoot, {
        id: sessionId,
        updatedAt: new Date().toISOString(),
        mode: state.mode,
        agent: state.activeAgent,
        messages: history,
      }).catch(() => {});
    } catch (err: unknown) {
      assistantEntry.streaming = false;
      if (activeTurnAbort.signal.aborted) {
        assistantEntry.text = `${assistantEntry.text}\n[Aborted]`.trim();
      } else {
        state.feed.push({ kind: 'system', text: err instanceof Error ? err.message : String(err), tone: 'error' });
      }
    } finally {
      activeTurnAbort = undefined;
      state.isBusy = false;
      await provider.dispose().catch(() => {});
      paint();
    }
  };

  paint();

  try {
    await new Promise<void>((resolveExit) => {
      const onData = (chunk: Buffer) => {
        const s = chunk.toString('utf-8');

        // Pending approval shortcuts
        if (state.pendingApproval) {
          const lower = s.toLowerCase();
          if (lower === 'y' || s === '\r' || s === '\n') {
            state.pendingApproval.resolve('yes');
            return;
          }
          if (lower === 'a') {
            state.pendingApproval.resolve('always');
            return;
          }
          if (lower === 'n' || s === '\x1b') {
            state.pendingApproval.resolve('no');
            return;
          }
        }

        // Ctrl+C: abort active turn or exit if idle
        if (s === '\x03') {
          if (activeTurnAbort) {
            activeTurnAbort.abort();
          } else {
            process.stdin.off('data', onData);
            resolveExit();
          }
          return;
        }
        if (s === '\x04') {
          process.stdin.off('data', onData);
          resolveExit();
          return;
        }
        // Tab: apply suggestion if open, else cycle patch inspector tab
        if (s === '\t') {
          if (state.suggestions.length > 0) {
            const item = state.suggestions[state.suggestionIdx] || state.suggestions[0];
            state.inputBuffer = applySuggestionToBuffer(state.inputBuffer, item.insertText);
            state.suggestions = [];
            paint();
          } else if (state.patches.length > 1) {
            state.selectedPatchIdx = (state.selectedPatchIdx + 1) % Math.min(3, state.patches.length);
            paint();
          }
          return;
        }
        // PgUp / PgDn scrolling
        if (s === '\x1b[5~') {
          state.leftScrollOffset += 6;
          paint();
          return;
        }
        if (s === '\x1b[6~') {
          state.leftScrollOffset = Math.max(0, state.leftScrollOffset - 6);
          paint();
          return;
        }
        // Arrow Up / Down
        if (s === '\x1b[A') {
          if (state.suggestions.length > 0) {
            state.suggestionIdx = (state.suggestionIdx - 1 + state.suggestions.length) % state.suggestions.length;
            paint();
          } else if (inputHistory.length > 0 && historyIdx > 0) {
            historyIdx--;
            state.inputBuffer = inputHistory[historyIdx];
            paint();
          }
          return;
        }
        if (s === '\x1b[B') {
          if (state.suggestions.length > 0) {
            state.suggestionIdx = (state.suggestionIdx + 1) % state.suggestions.length;
            paint();
          } else if (historyIdx < inputHistory.length - 1) {
            historyIdx++;
            state.inputBuffer = inputHistory[historyIdx];
            paint();
          } else {
            historyIdx = inputHistory.length;
            state.inputBuffer = '';
            paint();
          }
          return;
        }
        // Backspace
        if (s === '\x7f' || s === '\b') {
          if (state.inputBuffer.length > 0) {
            state.inputBuffer = state.inputBuffer.slice(0, -1);
            void refreshSuggestions();
          }
          return;
        }
        // Enter
        if (s === '\r' || s === '\n') {
          const text = state.inputBuffer.trim();
          state.inputBuffer = '';
          state.suggestions = [];
          if (!text) {
            paint();
            return;
          }
          inputHistory.push(text);
          historyIdx = inputHistory.length;

          if (text === '/exit' || text === '/quit') {
            process.stdin.off('data', onData);
            resolveExit();
            return;
          }
          if (text === '/clear') {
            history = [];
            state.feed = [];
            state.patches = [];
            state.contextTokens = 0;
            sessionId = `chat-${Date.now().toString(36)}`;
            state.sessionId = sessionId;
            state.feed.push({ kind: 'system', text: `Cleared conversation (session ${sessionId}).` });
            paint();
            return;
          }
          if (text === '/help') {
            state.feed.push({
              kind: 'system',
              text: 'Commands: /plan, /explain, /fix, /test, /review, /sdd <req>, /mode agent|ask, /agent <role>, /model <id>, /clear, /exit',
            });
            paint();
            return;
          }
          if (text.startsWith('/mode ')) {
            const m = text.slice(6).trim().toLowerCase();
            if (m === 'agent' || m === 'ask') {
              state.mode = m;
              state.feed.push({ kind: 'system', text: `Mode switched to ${m}.` });
            }
            paint();
            return;
          }
          if (text.startsWith('/agent ')) {
            const norm = normalizeAgentRole(text.slice(7).trim());
            state.activeAgent = norm;
            state.feed.push({ kind: 'system', text: norm ? `Agent persona: ${norm}` : 'Agent persona cleared.' });
            paint();
            return;
          }
          if (text.startsWith('/model ')) {
            const m = text.slice(7).trim();
            state.model = m === 'default' ? undefined : m;
            state.feed.push({ kind: 'system', text: `Model: ${state.model || providerName}` });
            paint();
            return;
          }
          if (text.startsWith('/sdd ')) {
            const req = text.slice(5).trim();
            if (req) {
              cleanup();
              const sddProvider = createUnifiedLlmProvider({
                provider: providerName,
                modelOverride: state.model,
                tierModels: harnessConfig?.models,
                maxAgentTurns: harnessConfig?.budgets?.maxAgentTurns,
                sandbox: harnessConfig?.sandbox,
                workingDirectory: workspaceRoot,
              });
              const sddAdapter = new CliHostAdapter(workspaceRoot, undefined, undefined, alwaysApproveMutations, sddProvider);
              void runHarnessPipeline(req, sddAdapter).finally(async () => {
                await sddProvider.dispose().catch(() => {});
                process.stdin.off('data', onData);
                resolveExit();
              });
            }
            return;
          }
          if (!state.isBusy) {
            void runTurn(text);
          }
          return;
        }
        if (s.startsWith('\x1b')) {
          state.suggestions = [];
          paint();
          return;
        }
        const clean = s.replace(/[\r\n]/g, '');
        if (clean) {
          state.inputBuffer += clean;
          void refreshSuggestions();
        }
      };

      process.stdin.on('data', onData);
    });
  } finally {
    cleanup();
    await mcpManager.close().catch(() => {});
  }
}
