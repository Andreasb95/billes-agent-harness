export function getUiStyles(): string {
  return `
  :root,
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

  /* =========================================================
     APP SHELL (Fixed Sidebar + Compact Topbar + Main Content)
     ========================================================= */
  .app-shell {
    min-height: 100vh;
    display: flex;
    background: var(--bg-app);
  }

  .sidebar {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    width: var(--sidebar-width);
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    z-index: 200;
    transition: width 0.18s ease, transform 0.2s ease;
  }
  body.sidebar-collapsed .sidebar {
    width: 68px;
  }

  .sidebar-top {
    padding: 14px 14px 12px;
    border-bottom: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .sidebar-brand-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .sidebar-brand {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .brand-logo {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    background: var(--accent);
    color: var(--accent-contrast);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .brand-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .brand-name {
    font-weight: 700;
    font-size: 0.92rem;
    letter-spacing: -0.01em;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .brand-sub {
    font-size: 0.7rem;
    color: var(--text-muted);
    white-space: nowrap;
  }
  body.sidebar-collapsed .brand-text,
  body.sidebar-collapsed .nav-label,
  body.sidebar-collapsed .nav-group-label,
  body.sidebar-collapsed .nav-badge,
  body.sidebar-collapsed .sidebar-footer-text,
  body.sidebar-collapsed .btn-new-flow-label {
    display: none;
  }
  body.sidebar-collapsed .sidebar-top {
    padding: 14px 10px 12px;
    align-items: center;
  }
  body.sidebar-collapsed .sidebar-brand-row {
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }
  body.sidebar-collapsed .sidebar-collapse-btn svg {
    transform: rotate(180deg);
  }
  body.sidebar-collapsed .btn-new-flow {
    padding: 9px;
    justify-content: center;
  }
  body.sidebar-collapsed .nav-item {
    justify-content: center;
    padding: 9px;
  }
  body.sidebar-collapsed .sidebar-footer-btn {
    justify-content: center;
    padding: 8px;
  }

  .icon-btn {
    background: transparent;
    border: 1px solid transparent;
    color: var(--text-muted);
    border-radius: 7px;
    padding: 5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  .icon-btn:hover {
    background: var(--bg-surface-2);
    color: var(--text-primary);
    border-color: var(--border-subtle);
  }

  .btn-new-flow {
    width: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 9px 12px;
    border-radius: 8px;
    border: none;
    background: var(--accent);
    color: var(--accent-contrast);
    font-weight: 600;
    font-size: 0.85rem;
    cursor: pointer;
    transition: background 0.14s ease, transform 0.1s ease;
  }
  .btn-new-flow:hover {
    background: var(--accent-hover);
  }

  .sidebar-nav {
    flex: 1;
    overflow-y: auto;
    padding: 12px 10px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .nav-group {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .nav-group-label {
    font-size: 0.68rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
    padding: 0 10px 6px;
  }
  .nav-item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 7px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.84rem;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
  }
  .nav-item:hover {
    background: var(--bg-surface-2);
    color: var(--text-primary);
  }
  .nav-item.active {
    background: var(--accent-soft);
    color: var(--accent-text);
    border-color: var(--accent-border);
    font-weight: 600;
  }
  .nav-item svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }
  .nav-label {
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .nav-badge {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums;
    font-size: 0.7rem;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--bg-surface-2);
    color: var(--text-muted);
    border: 1px solid var(--border-subtle);
  }
  .nav-item.active .nav-badge {
    background: var(--accent-soft);
    color: var(--accent-text);
    border-color: var(--accent-border);
  }

  .sidebar-footer {
    padding: 10px;
    border-top: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .sidebar-status-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    font-size: 0.75rem;
    color: var(--text-muted);
  }
  .sidebar-footer-btn {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 7px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.82rem;
    font-weight: 500;
    cursor: pointer;
    text-align: left;
    transition: background 0.14s ease, color 0.14s ease;
  }
  .sidebar-footer-btn:hover {
    background: var(--bg-surface-2);
    color: var(--text-primary);
  }
  .sidebar-footer-btn svg {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
  }

  .sidebar-backdrop {
    display: none;
    position: fixed;
    inset: 0;
    background: var(--bg-overlay);
    z-index: 190;
  }

  .main-wrapper {
    flex: 1;
    margin-left: var(--sidebar-width);
    min-width: 0;
    display: flex;
    flex-direction: column;
    transition: margin-left 0.18s ease;
  }
  body.sidebar-collapsed .main-wrapper {
    margin-left: 68px;
  }

  .topbar {
    position: sticky;
    top: 0;
    z-index: 100;
    height: var(--topbar-height);
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-subtle);
    padding: 0 24px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .topbar-left {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .mobile-menu-btn {
    display: none;
  }
  .topbar-breadcrumb {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .topbar-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .topbar-title {
    margin: 0;
    font-size: 0.96rem;
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
  }
  .topbar-sub {
    margin: 0;
    font-size: 0.75rem;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 440px;
  }
  .workspace-switcher-btn {
    background: transparent;
    border: 1px solid transparent;
    padding: 2px 7px 2px 4px;
    margin: 1px 0 0 -4px;
    border-radius: 6px;
    color: var(--text-muted);
    font-weight: 400;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 520px;
    cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  .workspace-switcher-btn:hover {
    background: var(--bg-surface-2);
    border-color: var(--border-subtle);
    color: var(--text-primary);
  }
  .workspace-switch-hint {
    font-size: 0.68rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--accent-text);
    opacity: 0.85;
    flex-shrink: 0;
  }
  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .main-content {
    flex: 1;
    width: 100%;
    max-width: 1320px;
    margin: 0 auto;
    padding: 20px 24px 48px;
  }

  @media (max-width: 960px) {
    .sidebar {
      transform: translateX(-100%);
      width: var(--sidebar-width) !important;
    }
    body.sidebar-mobile-open .sidebar {
      transform: translateX(0);
    }
    body.sidebar-mobile-open .sidebar-backdrop {
      display: block;
    }
    .main-wrapper {
      margin-left: 0 !important;
    }
    .mobile-menu-btn {
      display: inline-flex;
    }
    .topbar {
      padding: 0 14px;
    }
    .main-content {
      padding: 16px 14px 40px;
    }
  }

  /* =========================================================
     VIEW SECTIONS & BADGES
     ========================================================= */
  .view-section {
    display: none;
  }
  .view-section.active {
    display: block;
    animation: viewFadeSlideIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  }
  @keyframes viewFadeSlideIn {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: 999px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    font-size: 0.78rem;
    font-weight: 500;
    color: var(--text-secondary);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--text-muted);
    flex-shrink: 0;
  }
  .dot.running { background: var(--accent); box-shadow: 0 0 8px var(--accent); animation: pulse 1.4s infinite; }
  .dot.waiting { background: var(--status-warn); box-shadow: 0 0 8px var(--status-warn); animation: pulse 1.4s infinite; }
  .dot.done { background: var(--status-success); }
  .dot.error { background: var(--status-danger); }
  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.4; }
  }

  /* =========================================================
     PROJECT BAR
     ========================================================= */
  .project-bar {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-bottom: 16px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    padding: 10px 14px;
    box-shadow: var(--shadow-sm);
  }
  .project-bar input {
    flex: 1;
    min-width: 220px;
    padding: 7px 10px;
    font-size: 0.83rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  .project-warn {
    width: 100%;
    font-size: 0.8rem;
    color: var(--status-warn-text);
    background: var(--status-warn-bg);
    border: 1px solid var(--status-warn-border);
    padding: 6px 10px;
    border-radius: 6px;
    margin-top: 2px;
  }

  /* =========================================================
     START FLOW LAUNCHER (3 Mode Cards + Config)
     ========================================================= */
  .launcher-header {
    margin-bottom: 16px;
  }
  .launcher-header h2 {
    margin: 0 0 4px;
    font-size: 1.15rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .launcher-header p {
    margin: 0;
    font-size: 0.86rem;
    color: var(--text-muted);
  }
  .flow-cards-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
    margin-bottom: 18px;
  }
  @media (max-width: 860px) {
    .flow-cards-grid {
      grid-template-columns: 1fr;
    }
  }
  .flow-mode-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    padding: 16px;
    cursor: pointer;
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-shadow: var(--shadow-sm);
    transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.12s ease;
  }
  .flow-mode-card:hover {
    border-color: var(--border-strong);
    transform: translateY(-1px);
  }
  .flow-mode-card:active {
    transform: scale(0.99);
  }
  .flow-mode-card.active {
    border-color: var(--accent);
    background: linear-gradient(180deg, var(--accent-soft) 0%, var(--bg-surface) 100%);
    box-shadow: 0 0 0 2px var(--accent-border), var(--shadow-sm);
  }
  .flow-mode-card.is-stub {
    opacity: 0.76;
  }
  .flow-mode-card.is-stub:hover {
    opacity: 0.96;
  }
  .flow-card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .flow-card-icon {
    width: 34px;
    height: 34px;
    border-radius: 8px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--accent-text);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background 0.18s ease, color 0.18s ease, border-color 0.18s ease, transform 0.18s ease;
  }
  .flow-mode-card.active .flow-card-icon {
    background: var(--accent);
    color: var(--accent-contrast);
    border-color: var(--accent);
    transform: scale(1.04);
  }
  .flow-card-title {
    font-size: 0.96rem;
    font-weight: 600;
    color: var(--text-primary);
    margin: 0;
  }
  .flow-card-sub {
    font-size: 0.78rem;
    color: var(--text-muted);
    margin: 2px 0 0;
  }
  .flow-card-points {
    margin: 2px 0 0;
    padding-left: 16px;
    font-size: 0.79rem;
    color: var(--text-secondary);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .flow-stub-banner {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--status-warn-bg);
    border: 1px solid var(--status-warn-border);
    color: var(--status-warn-text);
    font-size: 0.82rem;
    margin-bottom: 14px;
  }

  /* =========================================================
     STEPPER & CARDS
     ========================================================= */
  .stepper {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 8px;
    margin-bottom: 16px;
  }
  @media (max-width: 780px) {
    .stepper { grid-template-columns: repeat(2, 1fr); }
  }
  .step {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 8px 10px;
    font-size: 0.77rem;
    color: var(--text-muted);
    display: flex;
    align-items: center;
    gap: 8px;
    transition: all 0.2s ease;
  }
  .step .num {
    width: 21px;
    height: 21px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-surface-2);
    color: var(--text-secondary);
    font-weight: 700;
    font-size: 0.72rem;
    flex-shrink: 0;
  }
  .step.active {
    border-color: var(--accent);
    color: var(--text-primary);
    background: var(--accent-soft);
  }
  .step.active .num {
    background: var(--accent);
    color: var(--accent-contrast);
    animation: stepPulseRing 1.8s ease-out infinite;
  }
  @keyframes stepPulseRing {
    0% { box-shadow: 0 0 0 0 var(--accent-border); }
    70% { box-shadow: 0 0 0 6px transparent; }
    100% { box-shadow: 0 0 0 0 transparent; }
  }
  .step.done {
    border-color: var(--status-success-border);
    color: var(--status-success-text);
    background: var(--status-success-bg);
  }
  .step.done .num { background: var(--status-success); color: var(--accent-contrast); }

  .card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    padding: 18px;
    margin-bottom: 16px;
    box-shadow: var(--shadow-sm);
  }
  .card h2 {
    margin: 0 0 12px;
    font-size: 1rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .card-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }
  .card-header-row h2 { margin: 0; }

  label {
    display: block;
    font-size: 0.8rem;
    font-weight: 500;
    color: var(--text-secondary);
    margin-bottom: 5px;
  }
  textarea, input, select {
    width: 100%;
    background: var(--bg-input);
    border: 1px solid var(--border-strong);
    color: var(--text-primary);
    border-radius: 7px;
    padding: 8px 11px;
    font-family: inherit;
    font-size: 0.86rem;
    transition: border-color 0.14s ease, box-shadow 0.14s ease;
  }
  textarea:focus, input:focus, select:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  textarea { min-height: 92px; resize: vertical; }
  .row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-top: 12px;
  }
  @media (max-width: 720px) { .row { grid-template-columns: 1fr; } }

  .drop-zone {
    border: 1.5px dashed var(--border-strong);
    border-radius: 8px;
    padding: 12px;
    background: var(--bg-input);
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .drop-zone.dragover {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .actions {
    display: flex;
    gap: 10px;
    margin-top: 14px;
    flex-wrap: wrap;
    align-items: center;
  }
  button {
    border: none;
    border-radius: 7px;
    padding: 8px 14px;
    font-weight: 600;
    font-size: 0.84rem;
    font-family: inherit;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: all 0.14s ease;
  }
  button:active:not(:disabled) { transform: scale(0.98); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button:focus-visible,
  [tabindex]:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .btn-sm { padding: 5px 10px; font-size: 0.77rem; }
  .btn-xs { padding: 3px 8px; font-size: 0.72rem; }
  .btn-primary { background: var(--accent); color: var(--accent-contrast); }
  .btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
  .btn-secondary {
    background: var(--bg-surface-2);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
  }
  .btn-secondary:hover:not(:disabled) { border-color: var(--accent); }
  .btn-success { background: var(--status-success); color: var(--accent-contrast); }
  .btn-danger { background: var(--status-danger); color: var(--accent-contrast); }
  .btn-warn { background: var(--status-warn); color: var(--accent-contrast); }

  .org-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 7px;
  }
  .org-pill {
    font-size: 0.73rem;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    color: var(--text-secondary);
  }
  .org-pill.prod { border-color: var(--status-danger-border); color: var(--status-danger-text); background: var(--status-danger-bg); }
  .org-pill.sandbox { border-color: var(--status-info-border); color: var(--status-info-text); background: var(--status-info-bg); }
  .org-pill.scratch { border-color: var(--status-success-border); color: var(--status-success-text); background: var(--status-success-bg); }

  /* =========================================================
     TABS BAR
     ========================================================= */
  .tabs-bar {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--border-subtle);
    padding-bottom: 10px;
    margin-bottom: 14px;
  }
  .tab-btn {
    background: transparent;
    color: var(--text-muted);
    border: 1px solid transparent;
    padding: 6px 11px;
    border-radius: 7px;
    font-size: 0.81rem;
    font-weight: 500;
  }
  .tab-btn:hover { color: var(--text-primary); background: var(--bg-surface-2); }
  .tab-btn.active {
    background: var(--accent-soft);
    color: var(--accent-text);
    border-color: var(--accent-border);
    font-weight: 600;
  }
  .tab-count {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.7rem;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--bg-surface-2);
    color: var(--text-muted);
  }
  .tab-btn.active .tab-count {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .tab-panel { display: none; }
  .tab-panel.active {
    display: block;
    animation: viewFadeSlideIn 0.18s cubic-bezier(0.16, 1, 0.3, 1);
  }

  .status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 0.83rem;
    color: var(--text-secondary);
    padding: 8px 12px;
    border-radius: 8px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    margin-bottom: 12px;
  }

  /* =========================================================
     FEED & MARKDOWN / CODE BLOCKS
     ========================================================= */
  .feed {
    background: var(--bg-code);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 14px 16px;
    min-height: 280px;
    max-height: 62vh;
    overflow-y: auto;
    font-size: 0.88rem;
    word-break: break-word;
  }
  .feed h1, .feed h2, .feed h3 {
    margin: 14px 0 8px;
    font-size: 1.02rem;
    color: var(--accent-text);
    border-bottom: 1px solid var(--border-subtle);
    padding-bottom: 4px;
  }
  .feed h1:first-child, .feed h2:first-child, .feed h3:first-child { margin-top: 0; }
  .feed p { margin: 6px 0; }
  .feed ul, .feed ol { margin: 6px 0 10px; padding-left: 22px; }
  .feed li { margin: 3px 0; }
  .feed blockquote {
    margin: 8px 0;
    padding: 6px 12px;
    border-left: 3px solid var(--accent);
    background: var(--accent-soft);
    color: var(--text-secondary);
    border-radius: 0 6px 6px 0;
  }
  .feed table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0;
    font-size: 0.82rem;
  }
  .feed th, .feed td {
    border: 1px solid var(--border-subtle);
    padding: 6px 10px;
    text-align: left;
  }
  .feed th { background: var(--bg-surface-2); color: var(--accent-text); }
  .feed code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    background: var(--bg-surface-2);
    padding: 2px 5px;
    border-radius: 4px;
    font-size: 0.82em;
    color: var(--text-primary);
  }
  .code-block-wrap {
    margin: 10px 0;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    overflow: hidden;
    background: var(--bg-code);
  }
  .code-block-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 5px 10px;
    background: var(--bg-surface-2);
    border-bottom: 1px solid var(--border-subtle);
    font-size: 0.72rem;
    color: var(--text-muted);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  .code-block-wrap pre {
    margin: 0;
    padding: 10px 12px;
    overflow-x: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.81rem;
    line-height: 1.45;
  }
  .code-block-wrap pre code { background: none; padding: 0; }
  .tok-kw { color: var(--tok-kw); font-weight: 600; }
  .tok-str { color: var(--tok-str); }
  .tok-cmt { color: var(--tok-cmt); font-style: italic; }
  .tok-num { color: var(--tok-num); }
  .tok-tag { color: var(--tok-tag); }
  .empty-feed { color: var(--text-muted); font-style: italic; }

  /* =========================================================
     TOOL ACTIVITY & ROLE CARDS
     ========================================================= */
  .tool-stream {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }
  .tool-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 9px;
    border-radius: 999px;
    font-size: 0.75rem;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
  }
  .tool-chip.running { border-color: var(--accent); color: var(--status-info-text); }
  .tool-chip.done { border-color: var(--status-success-border); }
  .tool-chip.error { border-color: var(--status-danger-border); color: var(--status-danger-text); }

  .role-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    gap: 12px;
  }
  .role-card {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    padding: 13px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .role-card.is-running {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  .skill-badge {
    display: inline-block;
    font-size: 0.72rem;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--status-purple-bg);
    color: var(--status-purple-text);
    border: 1px solid var(--status-purple-border);
  }
  .tool-log-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 170px;
    overflow-y: auto;
    font-size: 0.77rem;
  }
  .tool-log-item {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 7px;
    border-radius: 6px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
  }

  /* =========================================================
     STRUCTURED CARDS, SWARM & DAG
     ========================================================= */
  .grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  @media (max-width: 760px) { .grid-2 { grid-template-columns: 1fr; } }
  .subcard {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    padding: 13px;
  }
  .subcard h3 {
    margin: 0 0 8px;
    font-size: 0.92rem;
    color: var(--accent-text);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .dag-layer { margin-bottom: 14px; }
  .dag-layer-title {
    font-size: 0.76rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    margin-bottom: 8px;
  }
  .dag-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
    gap: 10px;
  }
  .swarm-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    margin-bottom: 14px;
  }
  .swarm-progress-wrap { flex: 1; min-width: 220px; }
  .swarm-progress-label {
    display: flex;
    justify-content: space-between;
    font-size: 0.8rem;
    margin-bottom: 5px;
    color: var(--text-primary);
  }
  .swarm-progress-bar {
    height: 7px;
    border-radius: 999px;
    background: var(--bg-surface-3);
    overflow: hidden;
    display: flex;
  }
  .swarm-seg-passed { background: var(--status-success); transition: width 0.25s ease; }
  .swarm-seg-running { background: var(--accent); transition: width 0.25s ease; }
  .swarm-seg-failed { background: var(--status-danger); transition: width 0.25s ease; }
  .swarm-meta-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .swarm-board-wrap {
    position: relative;
    overflow-x: auto;
    padding: 6px 4px 12px;
  }
  .swarm-svg-overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 1;
  }
  .swarm-edge {
    fill: none;
    stroke: var(--border-strong);
    stroke-width: 2;
    transition: stroke 0.15s ease, opacity 0.15s ease, stroke-width 0.15s ease;
  }
  .swarm-edge.is-highlighted {
    stroke: var(--accent);
    stroke-width: 2.6;
    opacity: 1 !important;
  }
  .swarm-board-wrap.has-hover .swarm-edge:not(.is-highlighted) { opacity: 0.15; }
  .swarm-columns {
    position: relative;
    z-index: 2;
    display: flex;
    gap: 34px;
    align-items: flex-start;
    min-width: max-content;
  }
  .swarm-column {
    width: 270px;
    flex-shrink: 0;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    padding: 10px;
  }
  .swarm-col-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 0.75rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    margin-bottom: 10px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .swarm-col-cards { display: flex; flex-direction: column; gap: 10px; }
  .pkg-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-left: 4px solid var(--border-strong);
    border-radius: 8px;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    cursor: pointer;
    transition: transform 0.15s ease, border-color 0.15s ease, opacity 0.15s ease, box-shadow 0.15s ease;
  }
  .pkg-card:hover { transform: translateY(-1px); border-color: var(--accent); }
  .pkg-card.is-selected {
    box-shadow: 0 0 0 2px var(--accent-soft);
    border-color: var(--accent);
  }
  .swarm-board-wrap.has-hover .pkg-card:not(.is-related) { opacity: 0.32; }
  .pkg-card.spec-apex-backend { border-left-color: var(--status-purple); }
  .pkg-card.spec-apex-trigger { border-left-color: var(--status-warn); }
  .pkg-card.spec-lwc-frontend { border-left-color: var(--accent); }
  .pkg-card.spec-salesforce-flow { border-left-color: var(--status-info); }
  .pkg-card.spec-metadata-config { border-left-color: var(--text-muted); }
  .pkg-card.spec-apex-test { border-left-color: var(--status-success); }
  .pkg-card.status-running { box-shadow: 0 0 0 2px var(--accent-soft); }
  .pkg-card.status-passed { border-color: var(--status-success-border); }
  .pkg-card.status-failed { border-color: var(--status-danger-border); }
  .pkg-title { font-weight: 600; font-size: 0.85rem; line-height: 1.3; color: var(--text-primary); }
  .pkg-meta { font-size: 0.74rem; color: var(--text-muted); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .pkg-files { display: flex; flex-wrap: wrap; gap: 4px; }
  .pkg-live-tool {
    font-size: 0.73rem;
    padding: 4px 7px;
    border-radius: 6px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--status-info-text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .swarm-drawer {
    margin-top: 14px;
    background: var(--bg-surface-2);
    border: 1px solid var(--accent);
    border-radius: 10px;
    padding: 14px;
  }
  .swarm-empty-blueprint {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 28px 16px;
    border: 1px dashed var(--border-strong);
    border-radius: 10px;
    background: var(--bg-surface-2);
    text-align: center;
    gap: 14px;
  }
  .blueprint-nodes {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .blueprint-node {
    padding: 8px 14px;
    border-radius: 8px;
    border: 1px dashed var(--border-strong);
    background: var(--bg-surface);
    color: var(--text-muted);
    font-size: 0.78rem;
  }
  .file-tag {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.71rem;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--bg-surface-3);
    color: var(--text-secondary);
    word-break: break-all;
  }

  /* =========================================================
     TRACEABILITY & REVIEW ISSUES
     ========================================================= */
  .matrix-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.83rem;
  }
  .matrix-table th, .matrix-table td {
    border: 1px solid var(--border-subtle);
    padding: 8px 10px;
    text-align: left;
    vertical-align: top;
  }
  .matrix-table th { background: var(--bg-surface-2); color: var(--accent-text); }
  .issue-card {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-left-width: 4px;
    border-radius: 8px;
    padding: 10px 12px;
    margin-bottom: 8px;
  }
  .issue-card.sev-critical { border-left-color: var(--status-danger); }
  .issue-card.sev-major { border-left-color: var(--status-warn); }
  .issue-card.sev-minor { border-left-color: var(--accent); }

  /* =========================================================
     MODALS (Gate & Settings)
     ========================================================= */
  .gate-backdrop {
    position: fixed;
    inset: 0;
    z-index: 1000;
    background: var(--bg-overlay);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    animation: backdropFadeIn 0.16s ease-out;
  }
  @keyframes backdropFadeIn {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  .gate-modal {
    width: 100%;
    max-width: 820px;
    max-height: 90vh;
    background: var(--bg-surface);
    border: 2px solid var(--status-warn);
    border-radius: var(--radius);
    box-shadow: var(--shadow-lg);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: modalPopIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  }
  @keyframes modalPopIn {
    from { opacity: 0; transform: scale(0.97) translateY(8px); }
    to { opacity: 1; transform: scale(1) translateY(0); }
  }
  .gate-modal.settings-modal {
    border-color: var(--accent);
    max-width: 760px;
  }
  .gate-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 15px 18px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
  }
  .gate-modal-header h2 { margin: 0; font-size: 1.05rem; color: var(--text-primary); }
  .gate-modal-body {
    padding: 16px 18px;
    overflow-y: auto;
    flex: 1;
  }
  .gate-modal-footer {
    padding: 14px 18px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
  }
  .gate-spec-preview {
    max-height: 260px;
    margin-bottom: 12px;
  }
  .gate-minimized-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .gate-card { border-color: var(--status-warn); }
  .prod-banner {
    background: var(--status-danger-bg);
    border: 1px solid var(--status-danger-border);
    color: var(--status-danger-text);
    padding: 10px 12px;
    border-radius: 8px;
    font-size: 0.85rem;
    margin-bottom: 12px;
  }
  .editable-list-item {
    display: flex;
    gap: 6px;
    margin-bottom: 6px;
  }
  .choices {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 10px 0;
  }
  .choice-btn {
    text-align: left;
    background: var(--bg-surface-2);
    color: var(--text-primary);
    border: 1px solid var(--border-subtle);
    padding: 10px 12px;
    border-radius: 8px;
    font-weight: 500;
  }
  .choice-btn.selected {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  /* =========================================================
     FILE CHIPS & SPEC HISTORY
     ========================================================= */
  .file-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }
  .file-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 999px;
    padding: 4px 10px;
    font-size: 0.8rem;
  }
  .chip-remove {
    background: transparent;
    color: var(--text-muted);
    padding: 0 4px;
    font-size: 0.9rem;
    line-height: 1;
  }
  .chip-remove:hover { color: var(--status-danger); }

  .spec-controls-row {
    display: flex;
    gap: 8px;
    margin-bottom: 12px;
    flex-wrap: wrap;
  }
  .spec-controls-row input { flex: 1; min-width: 180px; }
  .spec-controls-row select { width: auto; min-width: 130px; }

  .spec-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .spec-item {
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 12px 14px;
  }
  @media (max-width: 680px) {
    .spec-item { flex-direction: column; align-items: stretch; }
  }
  .spec-item.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .spec-meta { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
  .spec-title { font-weight: 600; font-size: 0.88rem; color: var(--text-primary); word-break: break-word; }
  .spec-sub { font-size: 0.75rem; color: var(--text-muted); }

  /* =========================================================
     STATUS PILLS
     ========================================================= */
  .pill {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 0.69rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.02em;
    margin-right: 5px;
  }
  .pill-active { background: var(--accent); color: var(--accent-contrast); }
  .pill-open { background: var(--status-info-bg); color: var(--status-info-text); }
  .pill-completed, .pill-passed, .pill-covered { background: var(--status-success-bg); color: var(--status-success-text); }
  .pill-aborted, .pill-major, .pill-skipped, .pill-findings { background: var(--status-warn-bg); color: var(--status-warn-text); }
  .pill-failed, .pill-critical, .pill-error { background: var(--status-danger-bg); color: var(--status-danger-text); }
  .pill-minor, .pill-pending, .pill-not-applicable, .pill-unavailable { background: var(--bg-surface-3); color: var(--text-secondary); }
  .pill-running { background: var(--status-info-bg); color: var(--status-info-text); }
  .hidden { display: none !important; }

  /* =========================================================
     STARTUP OVERLAY, USAGE BAR & CONTEXT WINDOW
     ========================================================= */
  .startup-overlay {
    position: fixed;
    inset: 0;
    background: var(--bg-overlay);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 9999;
  }
  .startup-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    padding: 20px 28px;
    display: flex;
    align-items: center;
    gap: 14px;
    font-size: 0.95rem;
    color: var(--text-primary);
    box-shadow: var(--shadow-lg);
  }
  .startup-spinner {
    width: 20px;
    height: 20px;
    border: 2.5px solid var(--border-subtle);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: sfSpin 0.8s linear infinite;
  }
  @keyframes sfSpin { to { transform: rotate(360deg); } }

  .usage-bar {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 10px 14px;
    margin-bottom: 12px;
    font-size: 0.82rem;
  }
  .usage-table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 0.78rem; }
  .usage-table th, .usage-table td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--border-subtle); }
  .cw-card { background: var(--bg-surface-2); border: 1px solid var(--border-subtle); border-radius: 8px; padding: 12px; margin-bottom: 10px; }
  .cw-bar { display: flex; height: 14px; border-radius: 6px; overflow: hidden; background: var(--bg-surface-3); margin: 8px 0; }
  .cw-seg-system { background: var(--status-info); }
  .cw-seg-tools { background: var(--status-purple); }
  .cw-seg-user { background: var(--status-success); }
  .cw-seg-assistant { background: var(--status-warn); }
  .cw-seg-toolResults { background: #ec4899; }
  .cw-legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 0.76rem; color: var(--text-muted); }

  /* =========================================================
     LIVE AGENT ACTIVITY STREAM
     ========================================================= */
  .feed-split-grid {
    display: grid;
    grid-template-columns: minmax(280px, 38%) minmax(0, 1fr);
    gap: 14px;
    align-items: start;
  }
  @media (max-width: 1060px) {
    .feed-split-grid {
      grid-template-columns: 1fr;
    }
  }
  .feed-split-col {
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .feed-split-col .activity-stream {
    margin-bottom: 0;
    min-height: 280px;
    max-height: 62vh;
  }
  .live-feed-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }
  .live-feed-toolbar-left,
  .live-feed-toolbar-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .live-pulse-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.82rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .activity-stream {
    background: var(--bg-code);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 10px 12px;
    min-height: 150px;
    max-height: 290px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-bottom: 14px;
  }
  .activity-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 6px 9px;
    border-radius: 6px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    font-size: 0.8rem;
    animation: rowSlideIn 0.16s ease-out;
  }
  @keyframes rowSlideIn {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }
  .activity-row.status-running {
    border-color: var(--accent-border);
    background: var(--accent-soft);
  }
  .activity-row.status-error {
    border-color: var(--status-danger-border);
    background: var(--status-danger-bg);
  }
  .activity-time {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.72rem;
    color: var(--text-muted);
    flex-shrink: 0;
    padding-top: 2px;
  }
  .activity-body {
    flex: 1;
    min-width: 0;
  }
  .activity-head {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .activity-title {
    font-weight: 600;
    color: var(--text-primary);
  }
  .activity-detail {
    margin-top: 2px;
    font-size: 0.76rem;
    color: var(--text-secondary);
    word-break: break-word;
  }
  .live-transcript-header {
    font-size: 0.76rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    margin-bottom: 6px;
  }

  /* ---- Improvements Inbox View ---- */
  .imp-subtitle {
    margin: 4px 0 0;
    font-size: 0.84rem;
    color: var(--text-muted);
  }
  .imp-header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .imp-filters-row {
    display: grid;
    grid-template-columns: 1fr repeat(3, minmax(140px, 180px));
    gap: 10px;
    margin: 14px 0 16px;
  }
  @media (max-width: 900px) {
    .imp-filters-row {
      grid-template-columns: 1fr 1fr;
    }
  }
  .imp-layout {
    display: grid;
    grid-template-columns: minmax(280px, 380px) 1fr;
    gap: 16px;
    min-height: 460px;
  }
  @media (max-width: 980px) {
    .imp-layout {
      grid-template-columns: 1fr;
    }
  }
  .imp-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 68vh;
    overflow-y: auto;
    padding-right: 4px;
  }
  .imp-card {
    text-align: left;
    width: 100%;
    padding: 12px 14px;
    border-radius: var(--radius);
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    color: var(--text-primary);
    cursor: pointer;
    transition: border-color 0.15s ease, background 0.15s ease;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .imp-card:hover {
    border-color: var(--border-strong);
  }
  .imp-card.active {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .imp-card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .imp-card-title {
    font-weight: 600;
    font-size: 0.9rem;
    color: var(--text-primary);
    line-height: 1.3;
  }
  .imp-card-summary {
    font-size: 0.8rem;
    color: var(--text-secondary);
    line-height: 1.4;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .imp-card-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
    font-size: 0.74rem;
    color: var(--text-muted);
  }
  .imp-detail {
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    background: var(--bg-surface-2);
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    max-height: 68vh;
    overflow-y: auto;
  }
  .imp-detail-head {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-bottom: 1px solid var(--border-subtle);
    padding-bottom: 12px;
  }
  .imp-detail-title {
    margin: 0;
    font-size: 1.1rem;
    color: var(--text-primary);
  }
  .imp-detail-badges {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .imp-section-label {
    font-size: 0.75rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    margin-bottom: 6px;
  }
  .imp-source-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border-radius: 8px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    font-size: 0.8rem;
    color: var(--text-secondary);
  }
  .imp-link-btn {
    background: none;
    border: none;
    padding: 0;
    color: var(--accent-text);
    cursor: pointer;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.8rem;
    text-decoration: underline;
  }
  .imp-moments-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .imp-moment-item {
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    font-size: 0.82rem;
  }
  .imp-moment-head {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 4px;
  }
  .imp-moment-evidence {
    margin: 4px 0 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.75rem;
    color: var(--text-secondary);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .imp-patch-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }
  .imp-patch-block {
    margin: 0;
    padding: 12px 14px;
    border-radius: 8px;
    background: var(--bg-code);
    border: 1px solid var(--border-subtle);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.8rem;
    line-height: 1.5;
    color: var(--text-primary);
    white-space: pre-wrap;
    word-break: break-word;
    overflow-x: auto;
  }
  .imp-actions-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding-top: 12px;
    border-top: 1px solid var(--border-subtle);
  }
  .imp-reject-row {
    display: flex;
    gap: 8px;
    align-items: center;
    width: 100%;
    margin-top: 6px;
  }
  .imp-reject-row input {
    flex: 1;
  }
  .pill-prio-high {
    background: var(--status-danger-bg);
    color: var(--status-danger-text);
    border: 1px solid var(--status-danger-border);
  }
  .pill-prio-medium {
    background: var(--status-warn-bg);
    color: var(--status-warn-text);
    border: 1px solid var(--status-warn-border);
  }
  .pill-prio-low {
    background: var(--status-info-bg);
    color: var(--status-info-text);
    border: 1px solid var(--status-info-border);
  }

  /* =========================================================
     SETTINGS TABS & TOASTS
     ========================================================= */
  .settings-tabs-bar {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--border-subtle);
    padding-bottom: 10px;
    margin-bottom: 16px;
  }
  .settings-tab-btn {
    background: transparent;
    color: var(--text-muted);
    border: 1px solid transparent;
    padding: 6px 12px;
    border-radius: 7px;
    font-size: 0.82rem;
    font-weight: 500;
  }
  .settings-tab-btn:hover {
    color: var(--text-primary);
    background: var(--bg-surface-2);
  }
  .settings-tab-btn.active {
    background: var(--accent-soft);
    color: var(--accent-text);
    border-color: var(--accent-border);
    font-weight: 600;
  }
  .settings-tab-panel {
    display: none;
  }
  .settings-tab-panel.active {
    display: block;
    animation: viewFadeSlideIn 0.16s ease-out;
  }

  .toast-container {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 900;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: 360px;
    pointer-events: none;
  }
  .toast {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 9px;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    color: var(--text-primary);
    font-size: 0.82rem;
    font-weight: 500;
    box-shadow: var(--shadow-lg);
    animation: toastIn 0.18s ease-out;
  }
  .toast-success { border-color: var(--status-success-border); }
  .toast-error { border-color: var(--status-danger-border); color: var(--status-danger-text); }
  .toast-info { border-color: var(--accent-border); }
  @keyframes toastIn {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
  }
  .tab-count, .activity-time, .usage-bar {
    font-variant-numeric: tabular-nums;
  }

  .evals-standalone .stepper,
  .evals-standalone .status-bar,
  .evals-standalone .usage-bar,
  .evals-standalone .tabs-bar {
    display: none !important;
  }

  .table-scroll-wrap {
    width: 100%;
    overflow-x: auto;
  }

  .empty-state-box {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
    padding: 16px;
    border-radius: 8px;
    background: var(--bg-surface-2);
    border: 1px dashed var(--border-strong);
    color: var(--text-secondary);
    font-size: 0.84rem;
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
    }
  }
  `;
}
