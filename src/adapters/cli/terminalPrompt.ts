import * as readline from 'node:readline/promises';

export interface ArrowSelectOption<T extends string = string> {
  value: T;
  label: string;
  shortcut?: string;
}

export interface LiveSuggestionItem {
  label: string;
  insertText: string;
  hint?: string;
}

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
};

/**
 * Interactive arrow-key selector (`↑` / `↓` + `Enter`, plus shortcut keys) for TTY terminals,
 * falling back to numeric/shortcut prompt when stdin is not a TTY.
 */
export async function selectWithArrows<T extends string>(
  question: string,
  options: ArrowSelectOption<T>[],
  fallbackRl?: readline.Interface
): Promise<T | undefined> {
  if (options.length === 0) return undefined;

  if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== 'function') {
    if (!fallbackRl) return options[0].value;
    const summary = options.map((o, i) => `${o.shortcut ? `[${o.shortcut}]` : `[${i + 1}]`} ${o.label}`).join(' / ');
    const ans = (await fallbackRl.question(`${ANSI.yellow}? ${question} (${summary}): ${ANSI.reset}`))
      .trim()
      .toLowerCase();
    if (!ans) return options[0].value;
    const byShortcut = options.find((o) => o.shortcut?.toLowerCase() === ans || o.value.toLowerCase() === ans);
    if (byShortcut) return byShortcut.value;
    const idx = Number(ans) - 1;
    return Number.isInteger(idx) && idx >= 0 && idx < options.length ? options[idx].value : options[0].value;
  }

  let selected = 0;
  let renderedLines = 0;

  const render = () => {
    if (renderedLines > 0) {
      process.stdout.write(`\x1b[${renderedLines}A\r\x1b[0J`);
    }
    const lines = [
      `${ANSI.yellow}? ${ANSI.bold}${question}${ANSI.reset} ${ANSI.dim}(↑/↓ + Enter)${ANSI.reset}`,
      ...options.map((opt, idx) => {
        const active = idx === selected;
        const pointer = active ? `${ANSI.cyan}❯${ANSI.reset}` : ' ';
        const label = active ? `${ANSI.cyan}${ANSI.bold}${opt.label}${ANSI.reset}` : opt.label;
        const sc = opt.shortcut ? ` ${ANSI.dim}[${opt.shortcut}]${ANSI.reset}` : '';
        return `  ${pointer} ${label}${sc}`;
      }),
    ];
    process.stdout.write(lines.join('\n') + '\n');
    renderedLines = lines.length;
  };

  const cleanup = () => {
    if (renderedLines > 0) {
      process.stdout.write(`\x1b[${renderedLines}A\r\x1b[0J`);
      renderedLines = 0;
    }
  };

  render();

  return new Promise<T | undefined>((resolve) => {
    const wasRaw = process.stdin.isRaw;
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const finish = (val: T | undefined) => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode(Boolean(wasRaw));
      cleanup();
      if (val !== undefined) {
        const chosen = options.find((o) => o.value === val);
        console.log(`${ANSI.yellow}?${ANSI.reset} ${question}: ${ANSI.cyan}${chosen?.label ?? val}${ANSI.reset}`);
      }
      resolve(val);
    };

    const onData = (chunk: Buffer) => {
      const s = chunk.toString('utf-8');
      if (s === '\x03' || s === '\x1b') {
        finish(undefined);
        return;
      }
      if (s === '\r' || s === '\n') {
        finish(options[selected].value);
        return;
      }
      if (s === '\x1b[A' || s === 'k') {
        selected = (selected - 1 + options.length) % options.length;
        render();
        return;
      }
      if (s === '\x1b[B' || s === 'j') {
        selected = (selected + 1) % options.length;
        render();
        return;
      }
      const lower = s.toLowerCase();
      const shortcutMatch = options.find((o) => o.shortcut?.toLowerCase() === lower);
      if (shortcutMatch) {
        finish(shortcutMatch.value);
        return;
      }
      const num = Number(s);
      if (Number.isInteger(num) && num >= 1 && num <= options.length) {
        finish(options[num - 1].value);
      }
    };

    process.stdin.on('data', onData);
  });
}

/**
 * Applies a selected `/`, `#`, or `@` suggestion into the current input buffer.
 */
export function applySuggestionToBuffer(buffer: string, insertText: string): string {
  const match = buffer.match(/(?:^|\s)([/#@])([^\s]*)$/);
  if (!match) return insertText;
  const symbol = match[1];
  const idx = buffer.lastIndexOf(symbol);
  return `${buffer.slice(0, idx)}${insertText}`;
}

/**
 * Interactive TTY prompt with live `/` and `#` suggestion dropdown navigable via `↑` / `↓` + `Tab` / `Enter`.
 */
export async function promptWithLiveSuggestions(
  promptLabel: string,
  getSuggestions: (buffer: string) => Promise<LiveSuggestionItem[]>,
  historyList: string[],
  fallbackRl?: readline.Interface,
  footerLine?: string
): Promise<string | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== 'function') {
    if (footerLine) {
      console.log(footerLine);
    }
    if (!fallbackRl) return null;
    try {
      return await fallbackRl.question(promptLabel);
    } catch {
      return null;
    }
  }

  let buffer = '';
  let suggestions: LiveSuggestionItem[] = [];
  let suggestionIdx = 0;
  let dismissed = false;
  let historyIdx = historyList.length;
  let renderedExtraLines = 0;

  const clearMenu = () => {
    if (renderedExtraLines > 0) {
      process.stdout.write(`\n\x1b[0J\x1b[${renderedExtraLines}A`);
      renderedExtraLines = 0;
    }
  };

  const render = () => {
    // Move to start of current input line, clear from cursor down, print prompt + buffer + menu + footer
    process.stdout.write(`\r\x1b[0J${promptLabel}${buffer}`);
    const extraLines: string[] = [];
    if (!dismissed && suggestions.length > 0) {
      const visible = suggestions.slice(0, 7);
      for (let idx = 0; idx < visible.length; idx++) {
        const item = visible[idx];
        const active = idx === suggestionIdx;
        const pointer = active ? `${ANSI.cyan}❯${ANSI.reset}` : ' ';
        const text = active ? `${ANSI.cyan}${ANSI.bold}${item.label}${ANSI.reset}` : item.label;
        const hint = item.hint ? ` ${ANSI.dim}— ${item.hint}${ANSI.reset}` : '';
        extraLines.push(`  ${pointer} ${text}${hint}`);
      }
    }
    if (footerLine) {
      extraLines.push(footerLine);
    }
    if (extraLines.length > 0) {
      process.stdout.write('\n' + extraLines.join('\n'));
      renderedExtraLines = extraLines.length;
      process.stdout.write(`\x1b[${renderedExtraLines}A\r\x1b[${stripAnsi(promptLabel).length + buffer.length}C`);
    } else {
      renderedExtraLines = 0;
    }
  };

  const refreshSuggestions = async () => {
    if (dismissed) {
      suggestions = [];
      render();
      return;
    }
    const next = await getSuggestions(buffer).catch(() => []);
    suggestions = next;
    suggestionIdx = 0;
    render();
  };

  render();

  return new Promise<string | null>((resolve) => {
    const wasRaw = process.stdin.isRaw;
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const finish = (result: string | null) => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode(Boolean(wasRaw));
      clearMenu();
      process.stdout.write('\n');
      resolve(result);
    };

    const onData = (chunk: Buffer) => {
      const s = chunk.toString('utf-8');

      // Ctrl+C / Ctrl+D
      if (s === '\x03' || s === '\x04') {
        finish(null);
        return;
      }
      // Escape dismisses popup
      if (s === '\x1b') {
        dismissed = true;
        suggestions = [];
        render();
        return;
      }
      // Tab applies highlighted suggestion
      if (s === '\t') {
        if (suggestions.length > 0) {
          const item = suggestions[suggestionIdx] || suggestions[0];
          buffer = applySuggestionToBuffer(buffer, item.insertText);
          suggestions = [];
          render();
        }
        return;
      }
      // Enter: complete partial slash command if highlighted & no args yet, else submit
      if (s === '\r' || s === '\n') {
        if (!dismissed && suggestions.length > 0) {
          const item = suggestions[suggestionIdx] || suggestions[0];
          const isPartialSlash = /^\/[^\s]*$/.test(buffer) && buffer !== item.insertText.trim();
          const isPartialMention = /(?:^|\s)[#@][^\s]*$/.test(buffer) && !buffer.endsWith(' ');
          if (isPartialSlash || isPartialMention) {
            buffer = applySuggestionToBuffer(buffer, item.insertText);
            suggestions = [];
            render();
            return;
          }
        }
        finish(buffer);
        return;
      }
      // Arrow Up
      if (s === '\x1b[A') {
        if (!dismissed && suggestions.length > 0) {
          const visibleLen = Math.min(suggestions.length, 7);
          suggestionIdx = (suggestionIdx - 1 + visibleLen) % visibleLen;
          render();
        } else if (historyList.length > 0 && historyIdx > 0) {
          historyIdx--;
          buffer = historyList[historyIdx];
          dismissed = true;
          suggestions = [];
          render();
        }
        return;
      }
      // Arrow Down
      if (s === '\x1b[B') {
        if (!dismissed && suggestions.length > 0) {
          const visibleLen = Math.min(suggestions.length, 7);
          suggestionIdx = (suggestionIdx + 1) % visibleLen;
          render();
        } else if (historyIdx < historyList.length - 1) {
          historyIdx++;
          buffer = historyList[historyIdx];
          dismissed = true;
          suggestions = [];
          render();
        } else {
          historyIdx = historyList.length;
          buffer = '';
          dismissed = false;
          suggestions = [];
          render();
        }
        return;
      }
      // Backspace
      if (s === '\x7f' || s === '\b') {
        if (buffer.length > 0) {
          buffer = buffer.slice(0, -1);
          dismissed = false;
          void refreshSuggestions();
        }
        return;
      }
      // Ignore other ANSI escape sequences (Left/Right/Home/End)
      if (s.startsWith('\x1b[')) {
        return;
      }
      // Printable text
      const clean = s.replace(/[\r\n]/g, '');
      if (clean) {
        buffer += clean;
        dismissed = false;
        void refreshSuggestions();
      }
    };

    process.stdin.on('data', onData);
  });
}

function stripAnsi(str: string): string {
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}
