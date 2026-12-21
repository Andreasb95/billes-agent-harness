export function getTokenStyles(): string {
  return `  :root,
  :root[data-theme="dark"] {
    --bg-app: #090d16;
    --bg-sidebar: #0d1321;
    --bg-surface: #111827;
    --bg-surface-2: #1a2333;
    --bg-surface-3: #232f44;
    --bg-input: #111827;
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
    --accent-border: rgba(14, 165, 233, 0.42);
    --accent-text: #38bdf8;
    --accent-contrast: #090d16;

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
    --radius: 8px;
    --sidebar-width: 264px;
    --topbar-height: 56px;
    --font-display: "Red Hat Text", "Instrument Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --font-sans: "Instrument Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --font-mono: "Spline Sans Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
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

  :root[data-theme="cyberpunk"] {
    --bg-app: #070815;
    --bg-sidebar: rgba(11, 13, 30, 0.92);
    --bg-surface: #10132b;
    --bg-surface-2: #171b3a;
    --bg-surface-3: #212752;
    --bg-input: #0a0c1e;
    --bg-code: #080a19;
    --bg-overlay: rgba(5, 6, 18, 0.82);

    --border-subtle: rgba(139, 92, 246, 0.22);
    --border-strong: rgba(56, 189, 248, 0.38);

    --text-primary: #f5f7ff;
    --text-secondary: #cbd5f5;
    --text-muted: #929bc9;

    --accent: #a855f7;
    --accent-hover: #c084fc;
    --accent-soft: rgba(168, 85, 247, 0.16);
    --accent-border: rgba(236, 72, 153, 0.45);
    --accent-text: #e879f9;
    --accent-contrast: #ffffff;

    --status-success: #10b981;
    --status-success-bg: rgba(16, 185, 129, 0.16);
    --status-success-border: rgba(52, 211, 153, 0.45);
    --status-success-text: #34d399;

    --status-warn: #f59e0b;
    --status-warn-bg: rgba(245, 158, 11, 0.16);
    --status-warn-border: rgba(251, 191, 36, 0.45);
    --status-warn-text: #fbbf24;

    --status-danger: #f43f5e;
    --status-danger-bg: rgba(244, 63, 94, 0.16);
    --status-danger-border: rgba(251, 113, 133, 0.5);
    --status-danger-text: #fda4af;

    --status-info: #06b6d4;
    --status-info-bg: rgba(6, 182, 212, 0.16);
    --status-info-border: rgba(34, 211, 238, 0.45);
    --status-info-text: #22d3ee;

    --status-purple: #8b5cf6;
    --status-purple-bg: rgba(139, 92, 246, 0.18);
    --status-purple-border: rgba(167, 139, 250, 0.45);
    --status-purple-text: #c4b5fd;

    --tok-kw: #f472b6;
    --tok-str: #34d399;
    --tok-cmt: #7c85b8;
    --tok-num: #fbbf24;
    --tok-tag: #38bdf8;

    --shadow-sm: 0 2px 8px rgba(4, 6, 20, 0.5);
    --shadow-lg: 0 20px 44px rgba(4, 6, 20, 0.72), 0 0 32px rgba(139, 92, 246, 0.14);
  }

  :root[data-theme="cyberpunk"] body {
    background-color: #070815;
    background-image:
      radial-gradient(ellipse 65% 50% at 12% 8%, rgba(236, 72, 153, 0.18), transparent 60%),
      radial-gradient(ellipse 55% 45% at 88% 14%, rgba(56, 189, 248, 0.16), transparent 58%),
      radial-gradient(ellipse 60% 50% at 75% 88%, rgba(139, 92, 246, 0.18), transparent 62%),
      radial-gradient(ellipse 50% 40% at 20% 85%, rgba(16, 185, 129, 0.10), transparent 55%);
    background-attachment: fixed;
  }
  :root[data-theme="cyberpunk"] .sidebar {
    background: linear-gradient(180deg, rgba(16, 18, 42, 0.94) 0%, rgba(10, 12, 28, 0.96) 100%);
    backdrop-filter: blur(12px);
  }
  :root[data-theme="cyberpunk"] .brand-logo {
    background: linear-gradient(135deg, #ec4899 0%, #8b5cf6 50%, #06b6d4 100%);
    color: #ffffff;
    box-shadow: 0 0 14px rgba(139, 92, 246, 0.45);
  }
  :root[data-theme="cyberpunk"] .btn-primary,
  :root[data-theme="cyberpunk"] .btn-new-flow {
    background: linear-gradient(135deg, #ec4899 0%, #8b5cf6 52%, #0ea5e9 100%);
    border-color: rgba(255, 255, 255, 0.18);
    box-shadow: 0 4px 18px rgba(139, 92, 246, 0.35);
  }
  :root[data-theme="cyberpunk"] .btn-primary:hover,
  :root[data-theme="cyberpunk"] .btn-new-flow:hover {
    filter: brightness(1.08);
    box-shadow: 0 6px 22px rgba(236, 72, 153, 0.42);
  }
  :root[data-theme="cyberpunk"] .card {
    background: linear-gradient(160deg, rgba(22, 26, 58, 0.88) 0%, rgba(14, 17, 39, 0.92) 100%);
    backdrop-filter: blur(10px);
  }
  :root[data-theme="cyberpunk"] .nav-item.active {
    background: linear-gradient(90deg, rgba(236, 72, 153, 0.22) 0%, rgba(139, 92, 246, 0.2) 55%, rgba(6, 182, 212, 0.16) 100%);
    border-color: rgba(168, 85, 247, 0.5);
    color: #f5d0fe;
  }
  :root[data-theme="cyberpunk"] .flow-mode-card:hover {
    border-color: rgba(56, 189, 248, 0.5);
  }
  :root[data-theme="cyberpunk"] .flow-mode-card.active {
    background: linear-gradient(145deg, rgba(236, 72, 153, 0.14) 0%, rgba(139, 92, 246, 0.16) 50%, rgba(6, 182, 212, 0.14) 100%);
    border-color: rgba(56, 189, 248, 0.65);
    box-shadow: 0 8px 26px rgba(139, 92, 246, 0.22);
  }
  :root[data-theme="cyberpunk"] .flow-card-icon {
    background: linear-gradient(135deg, rgba(236, 72, 153, 0.22) 0%, rgba(56, 189, 248, 0.22) 100%);
    color: #7dd3fc;
  }
  :root[data-theme="cyberpunk"] .topbar-title {
    background: linear-gradient(90deg, #f9a8d4 0%, #c4b5fd 48%, #67e8f9 100%);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }

  * {
    box-sizing: border-box;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }
  html, body { height: 100%; }
  body {
    margin: 0;
    font-family: var(--font-sans);
    background: var(--bg-app);
    color: var(--text-primary);
    line-height: 1.5;
    font-size: 14px;
    -webkit-font-smoothing: antialiased;
  }
  h1, h2, h3, .topbar-title, .brand-name {
    font-family: var(--font-display);
  }
  code, pre, .mono, .tabular-nums {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
  }
`;
}
