export function getLayoutStyles(): string {
  return `  /* =========================================================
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
  body.sidebar-collapsed .nav-submenu {
    margin-left: 0;
    padding-left: 0;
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
  .nav-submenu-wrap {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    transition: grid-template-rows 0.22s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.18s ease;
  }
  .nav-submenu-wrap.open {
    grid-template-rows: 1fr;
    opacity: 1;
  }
  .nav-submenu-inner {
    overflow: hidden;
  }
  .nav-chevron {
    transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  }
  .nav-chevron.open {
    transform: rotate(90deg);
  }
  .nav-submenu {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-top: 2px;
    margin-left: 16px;
    padding-left: 10px;
  }
  .nav-subitem {
    padding: 6px 9px;
    font-size: 0.82rem;
  }
  .nav-subitem svg {
    width: 15px;
    height: 15px;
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
  button.flow-mode-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    padding: 16px;
    cursor: pointer;
    text-align: left;
    display: flex;
    flex-direction: column;
    align-items: stretch;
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
     STITCH UPGRADE: SIDEBAR CONTEXT, THEME PILL, SPLIT LAUNCHER & TELEMETRY
     ========================================================= */
  .sidebar-context-card {
    margin: 0 12px 10px;
    padding: 8px 10px;
    border-radius: var(--radius);
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  body.sidebar-collapsed .sidebar-context-card {
    display: none;
  }
  .sidebar-context-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    font-size: 0.74rem;
    font-family: var(--font-mono);
    color: var(--text-primary);
  }
  .sidebar-context-row.muted {
    color: var(--text-muted);
  }
  .sidebar-context-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sidebar-dot-ok {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: var(--status-success);
    flex-shrink: 0;
  }
  .sidebar-dot-idle {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: var(--text-muted);
    flex-shrink: 0;
  }

  .theme-pill-group {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 2px;
    padding: 3px;
    border-radius: var(--radius);
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    margin-bottom: 4px;
  }
  body.sidebar-collapsed .theme-pill-group {
    display: none;
  }
  .theme-pill-collapsed-btn {
    display: none;
  }
  body.sidebar-collapsed .theme-pill-collapsed-btn {
    display: flex;
  }
  .theme-pill-btn {
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    font-size: 0.73rem;
    font-weight: 500;
    padding: 5px 4px;
    border-radius: 5px;
    cursor: pointer;
    text-align: center;
    transition: background 0.1s ease-out, color 0.1s ease-out, border-color 0.1s ease-out;
  }
  .theme-pill-btn:hover {
    color: var(--text-primary);
  }
  .theme-pill-btn.active {
    background: var(--bg-surface-2);
    color: var(--accent-text);
    border-color: var(--accent-border);
    font-weight: 600;
  }
  :root[data-theme="cyberpunk"] .theme-pill-btn.active {
    background: linear-gradient(90deg, rgba(168, 85, 247, 0.28), rgba(6, 182, 212, 0.26), rgba(236, 72, 153, 0.24));
    color: #f8fafc;
    border-color: rgba(6, 182, 212, 0.5);
  }

  .sidebar-footer-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .kbd-chip {
    font-family: var(--font-mono);
    font-size: 0.68rem;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--bg-surface-2);
    color: var(--text-muted);
    border: 1px solid var(--border-subtle);
    flex-shrink: 0;
  }
  body.sidebar-collapsed .kbd-chip {
    display: none;
  }

  /* Split Workspace Launcher */
  .launcher-split-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.45fr) minmax(290px, 0.95fr);
    gap: 20px;
    align-items: start;
    padding-bottom: 84px;
  }
  @media (max-width: 1060px) {
    .launcher-split-grid {
      grid-template-columns: 1fr;
    }
  }
  .launcher-main {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .launcher-aside {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .flow-mode-tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
    padding: 4px;
    border-radius: var(--radius);
    background: var(--bg-app);
    border: 1px solid var(--border-subtle);
    margin-bottom: 14px;
  }
  @media (max-width: 640px) {
    .flow-mode-tabs {
      grid-template-columns: 1fr;
    }
  }
  button.flow-mode-tab {
    display: inline-flex;
    flex-direction: row;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 9px 12px;
    border-radius: 6px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    font-size: 0.83rem;
    font-weight: 500;
    cursor: pointer;
    box-shadow: none;
    transform: none;
    transition: background 0.1s ease-out, color 0.1s ease-out, border-color 0.1s ease-out;
  }
  button.flow-mode-tab:hover {
    color: var(--text-primary);
    border-color: transparent;
    transform: none;
  }
  button.flow-mode-tab.active {
    background: var(--bg-surface-2);
    color: var(--accent-text);
    border-color: var(--accent-border);
    box-shadow: none;
    font-weight: 600;
  }
  :root[data-theme="cyberpunk"] button.flow-mode-tab.active {
    background: linear-gradient(135deg, rgba(168, 85, 247, 0.22), rgba(6, 182, 212, 0.2));
    color: #22d3ee;
    border-color: rgba(6, 182, 212, 0.5);
    box-shadow: none;
  }

  .preflight-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .preflight-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .preflight-head h3 {
    margin: 0;
    font-size: 0.92rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .preflight-rows {
    display: flex;
    flex-direction: column;
  }
  .preflight-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 0;
    border-bottom: 1px solid var(--border-subtle);
    font-size: 0.8rem;
  }
  .preflight-row:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }
  .preflight-key {
    color: var(--text-muted);
  }
  .preflight-val {
    font-family: var(--font-mono);
    font-size: 0.76rem;
    color: var(--text-primary);
    text-align: right;
  }
  .preflight-val.ok {
    color: var(--status-success-text);
  }
  .pipeline-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .pipeline-step-row {
    padding: 8px 10px;
    border-radius: 6px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 0.8rem;
  }
  .pipeline-step-name {
    color: var(--text-primary);
    font-weight: 500;
  }
  .pipeline-step-tag {
    font-family: var(--font-mono);
    font-size: 0.72rem;
    color: var(--text-muted);
  }
  .gate-pill-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .gate-pill {
    font-family: var(--font-mono);
    font-size: 0.73rem;
    padding: 4px 9px;
    border-radius: 4px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
  }

  /* RunView Telemetry Strip */
  .run-telemetry-strip {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 14px;
  }
  @media (max-width: 860px) {
    .run-telemetry-strip {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .telemetry-metric {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .telemetry-label {
    font-size: 0.71rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
  }
  .telemetry-value {
    font-family: var(--font-display);
    font-size: 1.08rem;
    font-weight: 600;
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
  }
  .context-progress-track {
    width: 100%;
    height: 6px;
    border-radius: 999px;
    background: var(--bg-surface-3);
    overflow: hidden;
    margin-top: 4px;
  }
  .context-progress-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--accent);
    transition: width 0.2s ease-out;
  }
`;
}
