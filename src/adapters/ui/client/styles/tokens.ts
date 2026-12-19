export function getTokenStyles(): string {
  return `  :root,
  :root[data-theme="dark"] {
    --bg-app: #090d16;
    --bg-sidebar: #0d1320;
    --bg-surface: #111827;
    --bg-surface-2: #1a2333;
    --bg-surface-3: #232f44;
    --bg-input: #0c121e;
    --bg-code: #0a0f1a;
    --bg-overlay: rgba(2, 6, 23, 0.78);

    --border-subtle: #1e293b;
    --border-strong: #334155;

    --text-primary: #f1f5f9;
    --text-secondary: #cbd5e1;
    --text-muted: #94a3b8;

    --accent: #0ea5e9;
    --accent-hover: #38bdf8;
    --accent-soft: rgba(14, 165, 233, 0.14);
    --accent-border: rgba(14, 165, 233, 0.4);
    --accent-text: #38bdf8;
    --accent-contrast: #ffffff;

    --status-success: #22c55e;
    --status-success-bg: rgba(34, 197, 94, 0.16);
    --status-success-border: rgba(34, 197, 94, 0.42);
    --status-success-text: #4ade80;

    --status-warn: #f59e0b;
    --status-warn-bg: rgba(245, 158, 11, 0.16);
    --status-warn-border: rgba(245, 158, 11, 0.45);
    --status-warn-text: #fbbf24;

    --status-danger: #ef4444;
    --status-danger-bg: rgba(239, 68, 68, 0.16);
    --status-danger-border: rgba(239, 68, 68, 0.5);
    --status-danger-text: #fca5a5;

    --status-info: #0ea5e9;
    --status-info-bg: rgba(14, 165, 233, 0.16);
    --status-info-border: rgba(14, 165, 233, 0.42);
    --status-info-text: #7dd3fc;

    --status-purple: #a855f7;
    --status-purple-bg: rgba(168, 85, 247, 0.16);
    --status-purple-border: rgba(168, 85, 247, 0.4);
    --status-purple-text: #d8b4fe;

    --tok-kw: #c084fc;
    --tok-str: #86efac;
    --tok-cmt: #64748b;
    --tok-num: #fbbf24;
    --tok-tag: #38bdf8;

    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.35);
    --shadow-lg: 0 20px 44px rgba(0, 0, 0, 0.55);

    /* Legacy aliases for full compatibility */
    --bg: var(--bg-app);
    --surface: var(--bg-surface);
    --surface-2: var(--bg-surface-2);
    --surface-3: var(--bg-surface-3);
    --border: var(--border-subtle);
    --text: var(--text-primary);
    --muted: var(--text-muted);
    --sf-blue: #00a1e0;
    --success: var(--status-success);
    --warn: var(--status-warn);
    --danger: var(--status-danger);
    --purple: var(--status-purple);
    --radius: 10px;
    --sidebar-width: 264px;
    --topbar-height: 56px;
  }

  :root[data-theme="light"] {
    --bg-app: #f8fafc;
    --bg-sidebar: #ffffff;
    --bg-surface: #ffffff;
    --bg-surface-2: #f1f5f9;
    --bg-surface-3: #e2e8f0;
    --bg-input: #ffffff;
    --bg-code: #f8fafc;
    --bg-overlay: rgba(15, 23, 42, 0.45);

    --border-subtle: #e2e8f0;
    --border-strong: #cbd5e1;

    --text-primary: #0f172a;
    --text-secondary: #334155;
    --text-muted: #64748b;

    --accent: #0284c7;
    --accent-hover: #0369a1;
    --accent-soft: rgba(2, 132, 199, 0.10);
    --accent-border: rgba(2, 132, 199, 0.35);
    --accent-text: #0369a1;
    --accent-contrast: #ffffff;

    --status-success: #16a34a;
    --status-success-bg: rgba(22, 163, 74, 0.10);
    --status-success-border: rgba(22, 163, 74, 0.35);
    --status-success-text: #15803d;

    --status-warn: #d97706;
    --status-warn-bg: rgba(217, 119, 6, 0.10);
    --status-warn-border: rgba(217, 119, 6, 0.35);
    --status-warn-text: #b45309;

    --status-danger: #dc2626;
    --status-danger-bg: rgba(220, 38, 38, 0.10);
    --status-danger-border: rgba(220, 38, 38, 0.35);
    --status-danger-text: #b91c1c;

    --status-info: #0284c7;
    --status-info-bg: rgba(2, 132, 199, 0.10);
    --status-info-border: rgba(2, 132, 199, 0.32);
    --status-info-text: #0369a1;

    --status-purple: #9333ea;
    --status-purple-bg: rgba(147, 51, 234, 0.10);
    --status-purple-border: rgba(147, 51, 234, 0.32);
    --status-purple-text: #7e22ce;

    --tok-kw: #7e22ce;
    --tok-str: #15803d;
    --tok-cmt: #64748b;
    --tok-num: #b45309;
    --tok-tag: #0369a1;

    --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.05);
    --shadow-lg: 0 20px 44px rgba(15, 23, 42, 0.16);
  }

  * {
    box-sizing: border-box;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }
  html, body { height: 100%; }
  body {
    margin: 0;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg-app);
    color: var(--text-primary);
    line-height: 1.5;
    font-size: 14px;
    -webkit-font-smoothing: antialiased;
  }
  code, pre, .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
`;
}
