const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  cyan: '\x1b[36m',
  brightCyan: '\x1b[96m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
  gray: '\x1b[90m',
  white: '\x1b[97m',
  bgDark: '\x1b[48;5;236m',
};

export function getTerminalWidth(fallback = 88): number {
  const cols = process.stdout.columns;
  if (typeof cols === 'number' && cols >= 48) {
    return Math.min(cols, 112);
  }
  return fallback;
}

export function stripAnsi(str: string): string {
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

function padVisible(text: string, width: number): string {
  const vis = stripAnsi(text).length;
  if (vis >= width) return text;
  return text + ' '.repeat(width - vis);
}

export interface WelcomeBannerInfo {
  version?: string;
  workspaceName: string;
  gitBranch?: string;
  provider: string;
  model?: string;
  mode: 'agent' | 'ask';
  mcpToolsCount: number;
  resumedSession?: { id: string; messagesCount: number };
}

/**
 * Renders a Claude Code / Copilot CLI-inspired welcome card.
 */
export function renderWelcomeBanner(info: WelcomeBannerInfo): string {
  const width = getTerminalWidth(88);
  const innerWidth = Math.max(44, width - 4);
  const border = ANSI.gray;
  const hLine = '─'.repeat(innerWidth + 2);

  const title = `${ANSI.bold}${ANSI.brightCyan}⚡ Bille's Harness CLI${ANSI.reset} ${ANSI.dim}v${info.version ?? '0.1.0'}${ANSI.reset}`;
  const modelText = info.model ? `${info.provider} · ${info.model}` : info.provider;
  const branchText = info.gitBranch ? ` ${ANSI.magenta}(${info.gitBranch})${ANSI.reset}` : '';
  const modeBadge =
    info.mode === 'agent'
      ? `${ANSI.green}● agent${ANSI.reset}`
      : `${ANSI.yellow}○ ask${ANSI.reset}`;

  const lines: string[] = [
    '',
    `${border}╭${hLine}╮${ANSI.reset}`,
    `${border}│${ANSI.reset} ${padVisible(title, innerWidth)} ${border}│${ANSI.reset}`,
    `${border}│${ANSI.reset} ${padVisible(
      `${ANSI.dim}Workspace:${ANSI.reset} ${ANSI.white}${info.workspaceName}${ANSI.reset}${branchText}`,
      innerWidth
    )} ${border}│${ANSI.reset}`,
    `${border}│${ANSI.reset} ${padVisible(
      `${ANSI.dim}Model:${ANSI.reset} ${modelText}   ${ANSI.dim}Mode:${ANSI.reset} ${modeBadge}   ${ANSI.dim}MCP:${ANSI.reset} ${info.mcpToolsCount} tools`,
      innerWidth
    )} ${border}│${ANSI.reset}`,
  ];

  if (info.resumedSession) {
    lines.push(
      `${border}│${ANSI.reset} ${padVisible(
        `${ANSI.dim}Resumed:${ANSI.reset} ${ANSI.cyan}${info.resumedSession.id}${ANSI.reset} ${ANSI.dim}(${info.resumedSession.messagesCount} msgs)${ANSI.reset}`,
        innerWidth
      )} ${border}│${ANSI.reset}`
    );
  }

  lines.push(`${border}├${hLine}┤${ANSI.reset}`);
  lines.push(
    `${border}│${ANSI.reset} ${padVisible(
      `${ANSI.cyan}/help${ANSI.reset} ${ANSI.dim}commands${ANSI.reset}   ${ANSI.cyan}/sdd${ANSI.reset} ${ANSI.dim}6-agent pipeline${ANSI.reset}   ${ANSI.cyan}@ / #${ANSI.reset} ${ANSI.dim}files & #git-diff${ANSI.reset}`,
      innerWidth
    )} ${border}│${ANSI.reset}`
  );
  lines.push(`${border}╰${hLine}╯${ANSI.reset}`);
  lines.push('');

  return lines.join('\n');
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export interface BottomStatusInfo {
  contextTokens: number;
  maxContextTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  aiCredits: number;
  calls: number;
}

export function renderBottomStatusBar(info: BottomStatusInfo): string {
  const maxCtx = Math.max(1, info.maxContextTokens);
  const pct = Math.min(100, Math.round((info.contextTokens / maxCtx) * 100));
  const ctxColor = pct >= 85 ? ANSI.red : pct >= 60 ? ANSI.yellow : ANSI.cyan;

  const parts: string[] = [
    `${ANSI.dim}ctx${ANSI.reset} ${ctxColor}${formatCompactTokens(info.contextTokens)}/${formatCompactTokens(maxCtx)} (${pct}%)${ANSI.reset}`,
    `${ANSI.dim}in${ANSI.reset} ${formatCompactTokens(info.inputTokens)} ${ANSI.dim}· out${ANSI.reset} ${formatCompactTokens(info.outputTokens)}`,
  ];

  if (info.cacheReadTokens > 0) {
    parts.push(`${ANSI.dim}cached${ANSI.reset} ${ANSI.green}${formatCompactTokens(info.cacheReadTokens)}${ANSI.reset}`);
  }

  parts.push(`${ANSI.dim}credits${ANSI.reset} ${ANSI.yellow}${info.aiCredits.toFixed(4)}${ANSI.reset}`);

  if (info.calls > 0) {
    parts.push(`${ANSI.dim}${info.calls} call${info.calls === 1 ? '' : 's'}${ANSI.reset}`);
  }

  return `  ${parts.join(` ${ANSI.gray}│${ANSI.reset} `)}`;
}

export function renderPromptDivider(statusText: string): string {
  const width = getTerminalWidth(88);
  const visStatus = stripAnsi(statusText).length;
  const dashCount = Math.max(4, width - visStatus - 3);
  return `${ANSI.gray}${'─'.repeat(dashCount)} ${ANSI.reset}${statusText}`;
}

export function describeToolAction(toolName: string, rawArgs: unknown): string {
  const rec = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>;
  switch (toolName) {
    case 'read_project_file':
      return `Read ${String(rec.filePath ?? '')}`;
    case 'edit_project_file':
      return `Edit ${String(rec.filePath ?? '')}`;
    case 'fast_apply_file':
      return `FastApply ${String(rec.filePath ?? '')}`;
    case 'write_project_file':
      return `Write ${String(rec.filePath ?? '')}`;
    case 'search_project_files':
      return `Search "${String(rec.query ?? rec.pattern ?? '')}"`;
    case 'list_project_files':
      return `List ${String(rec.dirPath ?? '.')}`;
    case 'run_shell_command': {
      const cmd = String(rec.command ?? '');
      const args = Array.isArray(rec.args) ? rec.args.map(String).join(' ') : '';
      return `Bash ${cmd}${args ? ` ${args}` : ''}`.trim();
    }
    default:
      return toolName;
  }
}

export function formatToolResultLine(
  toolName: string,
  rawArgs: unknown,
  durationMs: number,
  ok: boolean,
  errorMsg?: string
): string {
  const label = describeToolAction(toolName, rawArgs);
  const timeStr = `${ANSI.dim}(${durationMs}ms)${ANSI.reset}`;
  if (ok) {
    return `  ${ANSI.green}✓${ANSI.reset} ${label} ${timeStr}`;
  }
  const errHint = errorMsg ? ` ${ANSI.red}— ${errorMsg.slice(0, 80)}${ANSI.reset}` : '';
  return `  ${ANSI.red}✗${ANSI.reset} ${label} ${timeStr}${errHint}`;
}

function formatInlineMarkdown(line: string): string {
  // Preserve inline code spans first
  const segments = line.split(/(`[^`]+`)/g);
  return segments
    .map((seg) => {
      if (seg.startsWith('`') && seg.endsWith('`') && seg.length >= 2) {
        return `${ANSI.yellow}${seg.slice(1, -1)}${ANSI.reset}`;
      }
      return seg
        .replace(/\*\*([^*]+)\*\*/g, `${ANSI.bold}$1${ANSI.reset}`)
        .replace(/\*([^*]+)\*/g, `${ANSI.italic}$1${ANSI.reset}`);
    })
    .join('');
}

/**
 * Renders Markdown cleanly for terminal display (headings, bullets, inline code, fenced code blocks).
 */
export function renderMarkdownForTerminal(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let inCodeBlock = false;
  let codeLang = '';
  const width = Math.min(getTerminalWidth(88), 80);

  for (const rawLine of lines) {
    const fenceMatch = rawLine.match(/^```(\S*)\s*$/);
    if (fenceMatch) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLang = fenceMatch[1] || 'code';
        const label = ` ${codeLang} `;
        const dashes = '─'.repeat(Math.max(4, width - label.length - 3));
        out.push(`  ${ANSI.gray}╭─${ANSI.cyan}${label}${ANSI.gray}${dashes}${ANSI.reset}`);
      } else {
        inCodeBlock = false;
        out.push(`  ${ANSI.gray}╰${'─'.repeat(Math.max(8, width - 2))}${ANSI.reset}`);
      }
      continue;
    }

    if (inCodeBlock) {
      out.push(`  ${ANSI.gray}│${ANSI.reset} ${ANSI.white}${rawLine}${ANSI.reset}`);
      continue;
    }

    if (/^\s*---+\s*$/.test(rawLine)) {
      out.push(`  ${ANSI.gray}${'─'.repeat(Math.max(12, width - 4))}${ANSI.reset}`);
      continue;
    }

    const headingMatch = rawLine.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      out.push(`${ANSI.bold}${ANSI.brightCyan}${formatInlineMarkdown(headingMatch[2])}${ANSI.reset}`);
      continue;
    }

    const bulletMatch = rawLine.match(/^(\s*)[-*]\s+(.+)$/);
    if (bulletMatch) {
      out.push(`${bulletMatch[1]}  ${ANSI.cyan}•${ANSI.reset} ${formatInlineMarkdown(bulletMatch[2])}`);
      continue;
    }

    out.push(formatInlineMarkdown(rawLine));
  }

  if (inCodeBlock) {
    out.push(`  ${ANSI.gray}╰${'─'.repeat(Math.max(8, width - 2))}${ANSI.reset}`);
  }

  return out.join('\n');
}
