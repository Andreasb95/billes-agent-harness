export function getViewStyles(): string {
  return `  /* =========================================================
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
    grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
    gap: 12px;
    align-items: start;
  }
  .role-card {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    overflow: hidden;
  }
  .role-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .role-card-head h4 {
    margin: 0;
    font-size: 0.92rem;
    color: var(--text-primary);
  }
  .role-model-meta {
    font-size: 0.75rem;
    color: var(--text-muted);
  }
  .role-tool-list {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-surface);
    overflow: hidden;
  }
  .tool-item-modern {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-subtle);
    min-width: 0;
  }
  .tool-item-modern:last-child {
    border-bottom: none;
  }
  .tool-item-icon {
    margin-top: 2px;
    flex-shrink: 0;
    display: inline-flex;
  }
  .tool-item-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tool-item-name {
    font-size: 0.76rem;
    font-weight: 600;
    color: var(--text-primary);
    align-self: flex-start;
  }
  .tool-item-summary {
    font-size: 0.76rem;
    color: var(--text-muted);
    overflow-wrap: anywhere;
    word-break: break-word;
    line-height: 1.4;
  }
  .tool-item-dur {
    font-size: 0.72rem;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
    margin-left: 6px;
  }
  .role-idle-strip {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
  }
  .role-idle-label {
    font-size: 0.75rem;
    color: var(--text-muted);
    font-weight: 500;
  }
  .role-idle-chip {
    font-size: 0.73rem;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--text-muted);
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
  .gate-modal.confirm-modal {
    border-color: var(--status-danger-border);
    max-width: 460px;
  }
  .radix-modal-centered {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 1001;
    width: min(820px, 94vw);
    animation: radixContentIn 0.16s ease-out;
  }
  .radix-modal-centered:focus {
    outline: none;
  }
  .gate-modal.settings-modal.radix-modal-centered {
    width: min(760px, 94vw);
  }
  .gate-modal.confirm-modal.radix-modal-centered {
    width: min(460px, 92vw);
  }
  .btn-with-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .history-filters {
    display: flex;
    gap: 10px;
    align-items: center;
    margin-bottom: 12px;
    flex-wrap: wrap;
  }
  .search-input-wrap {
    position: relative;
    flex: 1;
    min-width: 200px;
  }
  .search-input-icon {
    position: absolute;
    left: 11px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--text-muted);
    pointer-events: none;
  }
  .search-input-wrap input {
    padding-left: 32px;
  }
  .empty-state-icon {
    color: var(--text-muted);
    margin-bottom: 2px;
  }

  /* Unified App Modal Shell (shared across Gate, Settings, Confirm, etc.) */
  .app-modal {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 1001;
    width: min(820px, 94vw);
    max-height: 88vh;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    box-shadow: var(--shadow-lg);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding: 0;
    animation: radixContentIn 0.16s ease-out;
  }
  :root[data-theme="cyberpunk"] .app-modal,
  :root[data-theme="cyberpunk"] .cmdk-dialog {
    background: linear-gradient(160deg, rgba(22, 26, 58, 0.94) 0%, rgba(12, 15, 36, 0.96) 100%);
    backdrop-filter: blur(14px);
    border-color: rgba(168, 85, 247, 0.38);
  }
  .gate-kicker {
    display: block;
    font-family: var(--font-mono);
    font-size: 0.68rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--accent-text);
    margin-bottom: 2px;
  }
  .app-modal:focus {
    outline: none;
  }
  .app-modal.app-modal-md {
    width: min(760px, 94vw);
  }
  .app-modal.app-modal-sm {
    width: min(460px, 92vw);
  }
  .app-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 15px 20px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    flex-shrink: 0;
  }
  .app-modal-header h2,
  .app-modal-title {
    margin: 0;
    font-size: 1.06rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--text-primary);
  }
  .app-modal-tabs {
    padding: 10px 20px 0;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    flex-shrink: 0;
  }
  .app-modal-tabs .settings-tabs-bar {
    margin-bottom: 0;
    border-bottom: none;
  }
  .app-modal-body {
    padding: 18px 20px;
    overflow-y: auto;
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .app-modal-footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    flex-wrap: wrap;
    padding: 13px 20px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    flex-shrink: 0;
  }

  /* Softer 2026 surface hierarchy */
  .card .subcard,
  .app-modal .subcard {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    padding: 14px;
  }
  input:focus,
  textarea:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-soft);
  }

  /* Modern Toggle Switch */
  .ui-switch-row {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    cursor: pointer;
    font-weight: 500;
    font-size: 0.86rem;
    color: var(--text-primary);
    user-select: none;
  }
  .ui-switch-row.disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .ui-switch {
    position: relative;
    width: 38px;
    height: 22px;
    border-radius: 999px;
    border: 1px solid var(--border-strong);
    background: var(--bg-surface-3);
    padding: 0;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.18s ease, border-color 0.18s ease;
  }
  .ui-switch.checked {
    background: var(--accent);
    border-color: var(--accent);
  }
  .ui-switch-thumb {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 999px;
    background: #ffffff;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
    transition: transform 0.18s cubic-bezier(0.16, 1, 0.3, 1);
  }
  .ui-switch.checked .ui-switch-thumb {
    transform: translateX(16px);
  }

  /* Ctrl+K Command Palette */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    border: 0;
  }
  .cmdk-trigger-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 5px 10px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    color: var(--text-muted);
    font-size: 0.8rem;
    cursor: pointer;
    transition: border-color 0.15s ease, color 0.15s ease;
  }
  .cmdk-trigger-btn:hover {
    border-color: var(--border-strong);
    color: var(--text-primary);
  }
  .cmdk-kbd {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.7rem;
    padding: 1px 5px;
    border-radius: 5px;
    border: 1px solid var(--border-strong);
    background: var(--bg-surface);
    color: var(--text-muted);
  }
  .cmdk-dialog {
    position: fixed;
    top: 18%;
    left: 50%;
    transform: translateX(-50%);
    z-index: 1100;
    width: min(560px, 92vw);
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    box-shadow: var(--shadow-lg);
    overflow: hidden;
    animation: selectPopIn 0.14s cubic-bezier(0.16, 1, 0.3, 1);
  }
  .cmdk-dialog:focus {
    outline: none;
  }
  .cmdk-input-row {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .cmdk-search-icon {
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .cmdk-input {
    flex: 1;
    border: none !important;
    background: transparent !important;
    box-shadow: none !important;
    padding: 2px 0 !important;
    font-size: 0.94rem;
    color: var(--text-primary);
  }
  .cmdk-list {
    max-height: 360px;
    overflow-y: auto;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .cmdk-group-label {
    font-size: 0.71rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    padding: 4px 8px;
  }
  .cmdk-item {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    border: none;
    background: transparent;
    color: var(--text-secondary);
    font-size: 0.85rem;
    cursor: pointer;
    text-align: left;
  }
  .cmdk-item.active {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .cmdk-item-left {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  .cmdk-item-icon {
    display: inline-flex;
    color: var(--text-muted);
  }
  .cmdk-item.active .cmdk-item-icon {
    color: var(--accent-text);
  }
  .cmdk-item-hint {
    font-size: 0.75rem;
    color: var(--text-muted);
  }
  .cmdk-empty {
    padding: 20px;
    text-align: center;
    color: var(--text-muted);
    font-size: 0.85rem;
  }

  /* 2026 File Dropzone */
  .drop-zone-modern {
    border: 1.5px dashed var(--border-strong);
    border-radius: 12px;
    padding: 14px 16px;
    background: var(--bg-surface-2);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 12px;
    transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
  }
  .drop-zone-modern:hover,
  .drop-zone-modern:focus-visible {
    outline: none;
    border-color: var(--accent);
    background: var(--bg-surface-3);
  }
  .drop-zone-modern.drag-over {
    border-color: var(--accent);
    background: var(--accent-soft);
    box-shadow: 0 0 0 3px var(--accent-soft);
  }
  .drop-zone-empty {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .drop-zone-icon-badge {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    background: var(--accent-soft);
    border: 1px solid var(--accent-border);
    color: var(--accent-text);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .drop-zone-text {
    font-size: 0.85rem;
    color: var(--text-secondary);
    line-height: 1.35;
  }
  .drop-zone-link {
    color: var(--accent-text);
    font-weight: 600;
  }
  .drop-zone-sub {
    font-size: 0.75rem;
    color: var(--text-muted);
    margin-top: 2px;
  }
  .drop-zone-files {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
    cursor: default;
  }
  .attached-file-pill {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 5px 8px 5px 10px;
    border-radius: 9px;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    font-size: 0.79rem;
    color: var(--text-primary);
  }
  .attached-file-icon {
    display: inline-flex;
    color: var(--accent-text);
  }
  .attached-file-name {
    font-weight: 500;
    max-width: 200px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .attached-file-size {
    font-size: 0.72rem;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .chat-composer-box.drag-over {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .chat-files-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chat-attach-btn {
    flex-shrink: 0;
    align-self: flex-end;
    margin-bottom: 2px;
  }

  /* Radix Select */
  @keyframes selectPopIn {
    from { opacity: 0; transform: translateY(-4px) scale(0.98); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .radix-select-trigger {
    width: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 11px;
    border-radius: 8px;
    border: 1px solid var(--border-strong);
    background: var(--bg-input);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 0.86rem;
    line-height: 1.35;
    cursor: pointer;
    text-align: left;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  .radix-select-trigger.radix-select-compact {
    width: auto;
    padding: 6px 10px;
    font-size: 0.82rem;
  }
  .radix-select-trigger:hover:not(:disabled) {
    border-color: var(--accent);
  }
  .radix-select-trigger:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-soft);
  }
  .radix-select-trigger[data-disabled] {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .radix-select-trigger span:first-child {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .radix-select-icon {
    color: var(--text-muted);
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }
  .radix-select-content {
    z-index: 1200;
    min-width: var(--radix-select-trigger-width);
    max-width: min(440px, 92vw);
    max-height: min(300px, var(--radix-select-content-available-height, 300px));
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    box-shadow: var(--shadow-lg);
    overflow: hidden;
    animation: selectPopIn 0.14s cubic-bezier(0.16, 1, 0.3, 1);
  }
  .radix-select-viewport {
    padding: 5px;
    max-height: min(290px, var(--radix-select-content-available-height, 290px));
    overflow-y: auto;
  }
  .radix-select-item {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 28px 7px 10px;
    border-radius: 7px;
    font-size: 0.84rem;
    color: var(--text-primary);
    cursor: pointer;
    user-select: none;
    outline: none;
  }
  .radix-select-item[data-highlighted] {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .radix-select-item[data-state="checked"] {
    font-weight: 600;
  }
  .radix-select-item[data-disabled] {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .radix-select-indicator {
    position: absolute;
    right: 8px;
    display: inline-flex;
    align-items: center;
    color: var(--accent-text);
  }
  .radix-select-scroll-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 22px;
    background: var(--bg-surface);
    color: var(--text-muted);
    cursor: default;
  }
  .sandbox-lists-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 14px;
  }
  .sandbox-list-card {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sandbox-list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .sandbox-list-hint {
    margin: 0;
    font-size: 0.78rem;
    color: var(--text-muted);
    line-height: 1.4;
  }
  .sandbox-add-row {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .sandbox-add-row input {
    flex: 1;
  }
  .sandbox-preset-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
  .sandbox-preset-label {
    font-size: 0.75rem;
    color: var(--text-muted);
  }
  .sandbox-empty-list {
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px dashed var(--border-strong);
    color: var(--text-muted);
    font-size: 0.8rem;
  }
  .sandbox-chip-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .sandbox-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px 4px 10px;
    border-radius: 999px;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    font-size: 0.78rem;
    color: var(--text-primary);
  }
  .sandbox-chip code {
    font-size: 0.77rem;
    background: transparent;
    padding: 0;
  }
  .sandbox-chip-remove {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 999px;
    border: none;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    padding: 0;
  }
  .sandbox-chip-remove:hover {
    background: var(--status-danger-bg, rgba(239, 68, 68, 0.14));
    color: var(--status-danger-text);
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
  .cw-details { margin-top: 10px; border-top: 1px solid var(--border-subtle); padding-top: 8px; }
  .cw-details > summary { cursor: pointer; font-size: 0.78rem; font-weight: 600; color: var(--text-secondary); user-select: none; }
  .cw-detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-top: 8px; }
  .cw-detail-box { background: var(--bg-surface); border: 1px solid var(--border-subtle); border-radius: 6px; padding: 8px 10px; }
  .cw-detail-box h4 { margin: 0 0 6px; font-size: 0.74rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); }
  .cw-detail-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.76rem; padding: 3px 0; }
  .cw-detail-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-primary); }
  .cw-detail-val { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.72rem; color: var(--text-muted); flex-shrink: 0; }

  /* =========================================================
     LIVE AGENT ACTIVITY STREAM (UX-UPGRADED)
     ========================================================= */
  .feed-split-grid {
    display: grid;
    grid-template-columns: minmax(340px, 44%) minmax(0, 1fr);
    gap: 14px;
    align-items: stretch;
  }
  .feed-split-grid.layout-stream { grid-template-columns: 1fr; }
  .feed-split-grid.layout-stream .feed-split-col:last-child { display: none; }
  .feed-split-grid.layout-transcript { grid-template-columns: 1fr; }
  .feed-split-grid.layout-transcript .feed-split-col:first-child { display: none; }
  @media (max-width: 1060px) {
    .feed-split-grid { grid-template-columns: 1fr; }
  }
  .feed-split-col {
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    padding: 12px;
  }
  .feed-split-col .activity-stream-wrap {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .feed-split-col .activity-stream {
    margin-bottom: 0;
    flex: 1;
    min-height: 360px;
    max-height: 62vh;
  }
  .feed-split-col .feed {
    margin: 0;
    flex: 1;
    min-height: 360px;
    max-height: 62vh;
  }
  .live-feed-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    min-height: 34px;
    margin-bottom: 8px;
  }
  .live-feed-toolbar-left,
  .live-feed-toolbar-right {
    display: flex;
    align-items: center;
    gap: 6px;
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
  .feed-kind-pills { display: inline-flex; align-items: center; gap: 3px; background: var(--bg-surface-2); padding: 2px; border-radius: 6px; border: 1px solid var(--border-subtle); }
  .kind-pill { border: none; background: transparent; color: var(--text-muted); font-size: 0.72rem; font-weight: 600; padding: 3px 7px; border-radius: 4px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
  .kind-pill.active { background: var(--bg-surface); color: var(--text-primary); box-shadow: 0 1px 2px rgba(0,0,0,0.12); }
  .kind-err-badge { background: var(--status-danger-bg); color: var(--status-danger-text); border: 1px solid var(--status-danger-border); border-radius: 999px; padding: 0 5px; font-size: 0.68rem; }
  .feed-search-input { width: 145px !important; padding: 4px 8px !important; font-size: 0.76rem !important; }
  .feed-role-select { width: auto !important; padding: 4px 8px !important; font-size: 0.76rem !important; }
  .feed-autoscroll-label { margin: 0 !important; display: inline-flex; align-items: center; gap: 4px; font-size: 0.75rem; cursor: pointer; color: var(--text-muted); }
  .feed-autoscroll-label input { width: auto !important; }

  .active-now-strip {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 6px 10px;
    margin-bottom: 8px;
    border-radius: 6px;
    background: var(--accent-soft);
    border: 1px solid var(--accent-border);
    font-size: 0.76rem;
    color: var(--text-primary);
  }
  .activity-stream-wrap { position: relative; }
  .jump-latest-btn {
    position: absolute;
    right: 14px;
    bottom: 12px;
    z-index: 4;
    border: none;
    border-radius: 999px;
    padding: 5px 11px;
    font-size: 0.74rem;
    font-weight: 600;
    background: var(--accent);
    color: var(--accent-contrast);
    cursor: pointer;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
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
    gap: 8px;
    padding: 7px 10px;
    border-radius: 6px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--border-strong);
    font-size: 0.8rem;
  }
  .activity-row.is-new { animation: rowSlideIn 0.16s ease-out; }
  @keyframes rowSlideIn {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }
  .activity-row.status-running {
    border-color: var(--accent-border);
    border-left-color: var(--accent);
    background: var(--accent-soft);
  }
  .activity-row.status-done { border-left-color: var(--status-success); }
  .activity-row.status-error {
    border-color: var(--status-danger-border);
    border-left-color: var(--status-danger);
    background: var(--status-danger-bg);
  }
  .activity-status-icon { flex-shrink: 0; width: 16px; text-align: center; font-size: 0.78rem; padding-top: 1px; color: var(--text-muted); }
  .activity-row.status-running .activity-status-icon { color: var(--accent); }
  .activity-row.status-done .activity-status-icon { color: var(--status-success); }
  .activity-row.status-error .activity-status-icon { color: var(--status-danger); }
  .role-tag {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    border-radius: 4px;
    font-size: 0.7rem;
    font-weight: 600;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
  }
  .activity-pkg-link {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    padding: 1px 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.71rem;
    color: var(--accent);
    cursor: pointer;
  }
  .activity-pkg-link:hover { text-decoration: underline; }
  .activity-meta {
    margin-left: auto;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    flex-shrink: 0;
    gap: 2px;
  }
  .activity-time {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.7rem;
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .activity-dur {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.68rem;
    color: var(--text-muted);
  }
  .activity-body { flex: 1; min-width: 0; }
  .activity-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .activity-title { font-weight: 600; color: var(--text-primary); }
  .activity-detail {
    margin-top: 3px;
    font-size: 0.76rem;
    color: var(--text-secondary);
    word-break: break-word;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    cursor: pointer;
  }
  .activity-detail.is-expanded { display: block; -webkit-line-clamp: unset; }
  .activity-group {
    border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--border-strong);
    border-radius: 6px;
    background: var(--bg-surface);
    overflow: hidden;
  }
  .activity-group-head {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    background: transparent;
    border: none;
    color: var(--text-secondary);
    font-size: 0.78rem;
    cursor: pointer;
    text-align: left;
  }
  .activity-group-head:hover { background: var(--bg-surface-2); }
  .activity-group-items { padding: 4px 8px 8px; display: flex; flex-direction: column; gap: 4px; border-top: 1px solid var(--border-subtle); background: var(--bg-code); }
  .live-transcript-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 34px;
    font-size: 0.78rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-primary);
    padding-bottom: 8px;
    margin-bottom: 10px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .live-transcript-actions { display: flex; align-items: center; gap: 6px; text-transform: none; letter-spacing: normal; }

  .tool-config-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; margin-top: 8px; }
  .tool-config-grid label { font-size: 0.74rem; margin-bottom: 2px; }
  .tool-config-grid input, .tool-config-grid select { padding: 5px 8px; font-size: 0.78rem; }
  .op-secret-row { display: grid; grid-template-columns: 160px 1fr auto auto; gap: 8px; align-items: center; margin-bottom: 8px; }
  @media (max-width: 720px) { .op-secret-row { grid-template-columns: 1fr; } }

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

  .feed-split-grid.chat-mode {
    grid-template-columns: 1fr;
  }
  .feed-split-grid.chat-mode .feed {
    min-height: 420px;
    max-height: 62vh;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    overflow-y: auto;
    overflow-x: hidden;
  }
  .chat-msg {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-width: 92%;
  }
  .chat-msg-user {
    align-self: flex-end;
    background: color-mix(in srgb, var(--accent, #0176d3) 14%, var(--bg-surface-2, var(--bg-card)));
    border: 1px solid color-mix(in srgb, var(--accent, #0176d3) 35%, var(--border));
    border-radius: 12px 12px 2px 12px;
    padding: 10px 14px;
  }
  .chat-msg-assistant {
    align-self: flex-start;
    width: 100%;
    max-width: 100%;
    background: var(--bg-surface-2, var(--bg-card));
    border: 1px solid var(--border);
    border-radius: 2px 12px 12px 12px;
    padding: 12px 16px;
  }
  .chat-msg-role {
    font-size: 0.72rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
    margin-bottom: 2px;
  }
  .chat-msg-user .chat-msg-role {
    color: var(--accent, #0176d3);
  }
  .chat-msg-body > :first-child { margin-top: 0; }
  .chat-msg-body > :last-child { margin-bottom: 0; }

  .chat-tools-collapse {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 8px 12px;
    background: var(--bg-surface-2, var(--bg-card));
    font-size: 0.8rem;
  }
  .chat-tools-collapse summary {
    cursor: pointer;
    font-weight: 600;
    color: var(--text-muted);
  }
  .chat-tools-list {
    margin-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .chat-tool-item {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .chat-tool-summary {
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .interactive-chat-bar {
    margin-top: 10px;
    padding: 12px;
    border: 1px solid var(--border-strong, var(--border));
    border-radius: 10px;
    background: var(--bg-surface-2, var(--bg-card));
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .interactive-chat-bar.hidden { display: none; }
  .interactive-chat-status {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.79rem;
    color: var(--text-muted);
    font-weight: 500;
  }
  .interactive-chat-bar.waiting-user {
    border-color: var(--accent, #0176d3);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent, #0176d3) 25%, transparent);
  }
  .interactive-chat-bar.waiting-user #chatStatusDot {
    background: #22c55e;
  }
  .interactive-chat-input-row {
    display: flex;
    gap: 8px;
    align-items: flex-end;
  }
  .interactive-chat-input-row textarea {
    flex: 1;
    min-height: 44px;
    max-height: 160px;
    resize: vertical;
    margin: 0;
  }
  .interactive-chat-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    flex-shrink: 0;
  }

  .step-btn {
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    text-align: left;
  }
  .step-btn:hover {
    opacity: 0.9;
  }
  .drop-zone-hint {
    font-size: 0.8rem;
    color: var(--text-muted);
    padding: 4px 0;
  }
  .empty-state-actions {
    display: flex;
    gap: 8px;
    justify-content: center;
    margin-top: 12px;
  }
  .pkg-node {
    text-align: left;
    font: inherit;
    color: inherit;
  }
  .dag-detail-panel {
    margin-top: 12px;
  }
  .dag-detail-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  .dag-detail-meta {
    font-size: 0.81rem;
    color: var(--text-muted);
    margin: 4px 0;
  }
  .dag-detail-desc {
    font-size: 0.84rem;
    margin: 6px 0 0;
    line-height: 1.45;
  }
  .context-card-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  .context-pct-label {
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--text-secondary);
  }
  .context-progress-track {
    width: 100%;
    height: 8px;
    border-radius: 999px;
    background: var(--bg-surface-3);
    overflow: hidden;
  }
  .context-progress-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--accent);
    transition: width 0.2s ease;
  }
  .context-progress-fill.level-warn {
    background: var(--status-warn);
  }
  .context-progress-fill.level-danger {
    background: var(--status-danger);
  }
  .context-card-title-group {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .context-card-right {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .context-cal-badge {
    font-size: 0.7rem;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
  }
  .context-cal-badge.calibrated {
    color: var(--status-ok, #22c55e);
    background: rgba(34, 197, 94, 0.1);
    border-color: rgba(34, 197, 94, 0.25);
  }
  .context-cal-badge.estimated {
    color: var(--text-muted);
    background: var(--bg-surface-2);
  }
  .context-stacked-track {
    position: relative;
    display: flex;
    width: 100%;
    height: 10px;
    border-radius: 999px;
    background: var(--bg-surface-3);
    overflow: hidden;
    gap: 1px;
  }
  .context-stacked-seg {
    height: 100%;
    transition: width 0.2s ease;
  }
  .context-stacked-seg.seg-system,
  .context-seg-dot.seg-system,
  .context-mini-fill.seg-system {
    background: #6366f1;
  }
  .context-stacked-seg.seg-tools,
  .context-seg-dot.seg-tools,
  .context-mini-fill.seg-tools {
    background: #f59e0b;
  }
  .context-stacked-seg.seg-user,
  .context-seg-dot.seg-user,
  .context-mini-fill.seg-user {
    background: #06b6d4;
  }
  .context-stacked-seg.seg-assistant,
  .context-seg-dot.seg-assistant {
    background: #10b981;
  }
  .context-stacked-seg.seg-tool-results,
  .context-seg-dot.seg-tool-results,
  .context-mini-fill.seg-tool-results {
    background: #ec4899;
  }
  .context-segment-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 14px;
    margin-top: 8px;
    font-size: 0.78rem;
  }
  .context-seg-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-secondary);
  }
  .context-seg-pill.is-zero {
    opacity: 0.55;
  }
  .context-seg-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .context-seg-name {
    color: var(--text-muted);
  }
  .context-seg-pct {
    color: var(--text-muted);
    font-size: 0.72rem;
  }
  .context-details-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    align-items: start;
    gap: 10px;
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
  }
  .context-detail-box {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .context-detail-box-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 0.76rem;
    font-weight: 600;
    color: var(--text-secondary);
    padding-bottom: 4px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .context-detail-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .context-detail-row {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .context-detail-row-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    font-size: 0.75rem;
  }
  .context-detail-name {
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .context-detail-code {
    font-size: 0.72rem;
    color: var(--text-primary);
    white-space: normal;
    word-break: break-word;
    overflow-wrap: anywhere;
    line-height: 1.3;
  }
  .context-detail-val {
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .context-detail-val small {
    color: var(--text-muted);
    font-size: 0.7rem;
  }
  .context-mini-track {
    width: 100%;
    height: 4px;
    border-radius: 999px;
    background: var(--bg-surface-3);
    overflow: hidden;
  }
  .context-mini-fill {
    height: 100%;
    border-radius: 999px;
  }
  .context-detail-empty {
    font-size: 0.75rem;
    color: var(--text-muted);
  }
  .context-msg-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    font-size: 0.76rem;
    color: var(--text-muted);
  }
  .context-msg-stats strong {
    color: var(--text-primary);
  }
  .evals-header-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
  .evals-subtitle {
    margin: 4px 0 0;
    font-size: 0.82rem;
    color: var(--text-muted);
  }
  .evals-header-actions {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .evals-progress-banner {
    margin-top: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--accent-soft);
    border: 1px solid var(--accent-border);
    font-size: 0.82rem;
  }
  .evals-list {
    margin-top: 12px;
    display: grid;
    gap: 6px;
  }
  .evals-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    font-size: 0.83rem;
    cursor: pointer;
    margin: 0;
  }
  .evals-item.selected {
    border-color: var(--accent-border);
  }
  .evals-item-title {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .evals-report-summary {
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
    font-size: 0.83rem;
  }
  .evals-kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
    margin-top: 14px;
  }
  .evals-kpi-card {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .evals-kpi-label {
    font-size: 0.74rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
  }
  .evals-kpi-value {
    font-size: 1.28rem;
    font-weight: 700;
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
    display: flex;
    align-items: baseline;
    gap: 4px;
  }
  .evals-kpi-unit {
    font-size: 0.82rem;
    font-weight: 500;
    color: var(--text-muted);
  }
  .evals-kpi-sub {
    font-size: 0.76rem;
    color: var(--text-muted);
  }
  .evals-progress-track {
    width: 100%;
    height: 6px;
    border-radius: 999px;
    background: var(--border-subtle);
    overflow: hidden;
  }
  .evals-progress-fill {
    height: 100%;
    border-radius: 999px;
    transition: width 0.25s ease;
  }
  .evals-progress-fill.tone-good { background: var(--status-success-text); }
  .evals-progress-fill.tone-warn { background: var(--status-warn); }
  .evals-progress-fill.tone-bad { background: var(--status-danger-text); }
  .evals-filter-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 14px;
  }
  .evals-filter-pill {
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    color: var(--text-secondary);
    font-size: 0.76rem;
    font-weight: 500;
    cursor: pointer;
    text-transform: capitalize;
  }
  .evals-filter-pill:hover {
    border-color: var(--border-strong);
    color: var(--text-primary);
  }
  .evals-filter-pill.active {
    background: var(--accent-soft);
    border-color: var(--accent-border);
    color: var(--accent-text);
    font-weight: 600;
  }
  .evals-item-rich {
    justify-content: space-between;
    padding: 10px 12px;
    border-radius: 9px;
    flex-wrap: wrap;
  }
  .evals-item-check {
    display: flex;
    align-items: center;
    gap: 10px;
    cursor: pointer;
    min-width: 0;
    flex: 1;
  }
  .evals-domain-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 7px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    color: var(--accent-text);
    flex-shrink: 0;
  }
  .evals-item-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .evals-item-duration,
  .evals-not-run {
    font-size: 0.76rem;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .evals-score-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 0.76rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    border: 1px solid transparent;
  }
  .evals-score-badge.tone-good {
    background: var(--status-success-bg, rgba(34, 197, 94, 0.14));
    color: var(--status-success-text);
    border-color: var(--status-success-border);
  }
  .evals-score-badge.tone-warn {
    background: rgba(245, 158, 11, 0.14);
    color: var(--status-warn);
    border-color: rgba(245, 158, 11, 0.35);
  }
  .evals-score-badge.tone-bad {
    background: var(--status-danger-bg, rgba(239, 68, 68, 0.14));
    color: var(--status-danger-text);
    border-color: var(--status-danger-border);
  }
  .evals-modal-body {
    overflow-y: auto;
    padding: 14px 18px 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .evals-rubric-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 10px;
  }
  .evals-rubric-card {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: 9px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .evals-rubric-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    font-size: 0.78rem;
    color: var(--text-secondary);
  }
  .evals-section h4 {
    margin: 0 0 8px;
    font-size: 0.85rem;
    color: var(--text-primary);
  }
  .evals-assertions-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .evals-assertion-row {
    display: flex;
    align-items: flex-start;
    gap: 9px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
  }
  .evals-findings-box {
    padding: 10px 12px;
    border-radius: 9px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
  }
  .evals-findings-box.tone-bad {
    border-color: var(--status-danger-border);
    color: var(--status-danger-text);
  }
  .evals-findings-box.tone-warn {
    border-color: rgba(245, 158, 11, 0.35);
    color: var(--status-warn);
  }
  .evals-findings-box ul {
    margin: 6px 0 0;
    padding-left: 18px;
    font-size: 0.81rem;
    color: var(--text-secondary);
  }

  .imp-shell {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .imp-page-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 14px;
  }
  .imp-page-head-left {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .imp-page-icon {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    background: var(--accent-soft);
    border: 1px solid var(--accent-border);
    color: var(--accent-text);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .imp-page-title {
    margin: 0;
    font-size: 1.12rem;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--text-primary);
  }
  .imp-page-sub {
    margin: 2px 0 0;
    font-size: 0.81rem;
    color: var(--text-muted);
  }
  .imp-topbar-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .imp-ghost-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: 0.79rem;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  }
  .imp-ghost-btn:hover,
  .imp-ghost-btn.active {
    background: var(--bg-surface-2);
    border-color: var(--border-strong);
    color: var(--text-primary);
  }
  .imp-icon-action {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .imp-search-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }
  .imp-search-icon {
    position: absolute;
    left: 10px;
    color: var(--text-muted);
    pointer-events: none;
  }
  .imp-search-compact {
    width: 210px;
    padding: 6px 10px 6px 30px;
    font-size: 0.81rem;
    border-radius: 8px;
    background: var(--bg-surface);
  }
  .imp-segmented-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .imp-segmented-group {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 2px;
    padding: 3px;
    border-radius: 10px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
  }
  .imp-seg-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 7px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-muted);
    font-size: 0.8rem;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
  }
  .imp-seg-tab:hover {
    color: var(--text-primary);
  }
  .imp-seg-tab.active {
    background: var(--bg-surface);
    border-color: var(--border-subtle);
    color: var(--text-primary);
    font-weight: 600;
    box-shadow: var(--shadow-sm);
  }
  .imp-seg-count {
    font-size: 0.71rem;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--bg-surface-2);
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .imp-seg-tab.active .imp-seg-count {
    background: var(--bg-surface-3);
    color: var(--text-secondary);
  }
  .imp-result-hint {
    font-size: 0.78rem;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .imp-filters-compact {
    padding: 10px 12px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
  }
  .imp-status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--text-muted);
  }
  .imp-status-dot.status-new { background: var(--accent); }
  .imp-status-dot.status-accepted { background: var(--status-success); }
  .imp-status-dot.status-implemented { background: var(--status-purple); }
  .imp-status-dot.status-rejected { background: var(--status-danger); }

  /* Unified 2026 Hairline List */
  .imp-surface-list {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    background: var(--bg-surface);
    overflow: hidden;
    box-shadow: var(--shadow-sm);
  }
  .imp-row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 13px 16px;
    border: none;
    border-bottom: 1px solid var(--border-subtle);
    background: transparent;
    color: var(--text-primary);
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background 0.12s ease;
  }
  .imp-row:last-child {
    border-bottom: none;
  }
  .imp-row:hover {
    background: var(--bg-surface-2);
  }
  .imp-row:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .imp-row-glyph {
    width: 34px;
    height: 34px;
    border-radius: 9px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    background: var(--bg-surface-2);
    color: var(--text-secondary);
  }
  .imp-row-glyph.kind-create {
    background: var(--status-success-bg);
    color: var(--status-success-text);
  }
  .imp-row-glyph.kind-update {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .imp-row-glyph.kind-guardrail {
    background: var(--status-warn-bg);
    color: var(--status-warn-text);
  }
  .imp-row-glyph.kind-prompt,
  .imp-row-glyph.kind-workflow {
    background: var(--status-purple-bg);
    color: var(--status-purple-text);
  }
  .imp-row-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .imp-row-top {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .imp-row-title {
    font-size: 0.91rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .imp-row-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 7px;
    font-size: 0.77rem;
    color: var(--text-muted);
  }
  .imp-kind-label {
    font-weight: 600;
  }
  .imp-kind-label.kind-create { color: var(--status-success-text); }
  .imp-kind-label.kind-update { color: var(--accent-text); }
  .imp-kind-label.kind-guardrail { color: var(--status-warn-text); }
  .imp-kind-label.kind-prompt,
  .imp-kind-label.kind-workflow { color: var(--status-purple-text); }
  .imp-target-mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.74rem;
    color: var(--text-secondary);
  }
  .imp-meta-dot {
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: var(--border-strong);
  }
  .imp-prio-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 0.7rem;
    font-weight: 600;
    color: var(--status-danger-text);
    background: var(--status-danger-bg);
    flex-shrink: 0;
  }
  .imp-prio-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--status-danger);
  }
  .imp-row-end {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }
  .imp-status-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 0.72rem;
    font-weight: 500;
    text-transform: capitalize;
    color: var(--text-secondary);
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
  }
  .imp-row-chevron {
    color: var(--text-muted);
    transition: transform 0.14s ease, color 0.14s ease;
  }
  .imp-row:hover .imp-row-chevron {
    transform: translateX(2px);
    color: var(--text-primary);
  }

  .imp-change-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 9px;
    border-radius: 999px;
    font-size: 0.73rem;
    font-weight: 600;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    color: var(--text-secondary);
  }
  .imp-change-badge.kind-create {
    background: var(--status-success-bg);
    border-color: var(--status-success-border);
    color: var(--status-success-text);
  }
  .imp-change-badge.kind-update {
    background: var(--accent-soft);
    border-color: var(--accent-border);
    color: var(--accent-text);
  }
  .imp-change-badge.kind-guardrail {
    background: var(--status-warn-bg);
    border-color: var(--status-warn-border);
    color: var(--status-warn-text);
  }
  .imp-change-badge.kind-prompt,
  .imp-change-badge.kind-workflow {
    background: var(--status-purple-bg);
    border-color: var(--status-purple-border);
    color: var(--status-purple-text);
  }
  .imp-target-chip {
    font-size: 0.73rem;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
  }

  .imp-empty-minimal {
    padding: 46px 20px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 6px;
  }
  .imp-empty-icon {
    width: 46px;
    height: 46px;
    border-radius: 12px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--accent-text);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 4px;
  }
  .imp-empty-title {
    font-size: 0.96rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .imp-empty-desc {
    max-width: 440px;
    font-size: 0.82rem;
    color: var(--text-muted);
    line-height: 1.45;
  }

  /* Radix Dialog Overlay & Solid Elevated Surface */
  @keyframes radixOverlayIn {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @keyframes radixContentIn {
    from { opacity: 0; transform: translate(-50%, -48%) scale(0.975); }
    to { opacity: 1; transform: translate(-50%, -50%) scale(1); }
  }
  .imp-radix-overlay {
    position: fixed;
    inset: 0;
    z-index: 1000;
    background: var(--bg-overlay);
    backdrop-filter: blur(6px);
    animation: radixOverlayIn 0.15s ease-out;
  }
  .imp-radix-content {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 1001;
    width: min(820px, 94vw);
    max-height: 88vh;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    border-radius: 14px;
    box-shadow: var(--shadow-lg);
    padding: 22px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    overflow: hidden;
    animation: radixContentIn 0.16s ease-out;
  }
  .imp-radix-content:focus {
    outline: none;
  }
  .imp-modal-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 14px;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .imp-modal-head-left {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    min-width: 0;
  }
  .imp-modal-glyph {
    width: 40px;
    height: 40px;
    margin-top: 2px;
  }
  .imp-modal-title-wrap {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .imp-modal-badges {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .imp-modal-title {
    margin: 0;
    font-size: 1.12rem;
    line-height: 1.3;
    letter-spacing: -0.015em;
    color: var(--text-primary);
  }
  .imp-detail-submeta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 7px;
    font-size: 0.79rem;
    color: var(--text-muted);
  }
  .imp-submeta-item {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .imp-modal-nav {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
  .imp-modal-pager {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: 8px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
  }
  .imp-pager-count {
    font-size: 0.75rem;
    color: var(--text-muted);
    padding: 0 6px;
    font-variant-numeric: tabular-nums;
  }
  .imp-close-btn {
    padding: 6px;
  }
  .imp-modal-body {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding-right: 4px;
  }
  .imp-modal-section {
    padding: 14px 16px;
    border-radius: 10px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
  }
  .imp-section-head {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 0.74rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-secondary);
    margin-bottom: 8px;
  }
  .imp-problem-text {
    margin: 0;
    font-size: 0.88rem;
    line-height: 1.55;
    color: var(--text-primary);
  }
  .imp-evidence-card {
    padding: 12px 16px;
    border-radius: 10px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
  }
  .imp-evidence-card summary {
    cursor: pointer;
    user-select: none;
    margin-bottom: 0;
    list-style: none;
  }
  .imp-evidence-card summary::-webkit-details-marker {
    display: none;
  }
  .imp-modal-footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    padding-top: 14px;
    border-top: 1px solid var(--border-subtle);
  }
  .imp-footer-primary {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .imp-footer-reject {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1;
    justify-content: flex-end;
    min-width: 240px;
  }
  .imp-reject-input {
    max-width: 260px;
    padding: 6px 10px;
    font-size: 0.81rem;
    margin: 0;
  }
  .imp-run-link {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    background: transparent;
    border: none;
    padding: 0;
    color: var(--accent-text);
    cursor: pointer;
    text-decoration: underline;
    font: inherit;
  }
  .imp-rejection-note {
    padding: 10px 14px;
    border-radius: 8px;
    background: var(--status-danger-bg);
    border: 1px solid var(--status-danger-border);
    color: var(--status-danger-text);
    font-size: 0.83rem;
  }

  /* Modern Antigravity-style Interactive Chat */
  @keyframes spinIcon {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
  .spin-icon {
    animation: spinIcon 1s linear infinite;
    flex-shrink: 0;
  }
  .text-accent { color: var(--accent-text); }
  .text-success { color: var(--status-success-text); }
  .text-danger { color: var(--status-danger-text); }

  .chat-feed-modern {
    background: var(--bg-surface);
    padding: 18px 20px;
  }
  .chat-empty-thinking {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--text-muted);
    font-size: 0.85rem;
  }
  .chat-thread {
    display: flex;
    flex-direction: column;
    gap: 18px;
    width: 100%;
    min-width: 0;
  }
  .chat-turn {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    max-width: 100%;
  }
  .chat-turn-user {
    align-self: flex-end;
    max-width: min(78%, 620px);
    min-width: 0;
    overflow-wrap: anywhere;
    word-break: break-word;
    background: var(--accent-soft);
    border: 1px solid var(--accent-border);
    border-radius: 14px 14px 4px 14px;
    padding: 10px 14px;
  }
  .chat-turn-user .chat-turn-header {
    justify-content: flex-end;
  }
  .chat-turn-user .chat-turn-author {
    flex-direction: row-reverse;
  }
  .chat-turn-user .chat-turn-body {
    padding-left: 0;
  }
  .chat-turn-assistant {
    align-self: flex-start;
    max-width: min(90%, 720px);
    width: 100%;
    min-width: 0;
    padding: 4px 2px;
  }
  .chat-turn-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .chat-turn-author {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
  .chat-avatar {
    width: 22px;
    height: 22px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-surface-3);
    color: var(--text-secondary);
  }
  .chat-avatar.role-user {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .chat-avatar.role-assistant {
    background: var(--status-purple-bg);
    color: var(--status-purple-text);
  }
  .chat-author-name {
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--text-secondary);
  }
  .chat-copy-msg-btn {
    opacity: 0;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    padding: 4px;
    color: var(--text-muted);
    cursor: pointer;
    display: inline-flex;
    transition: opacity 0.14s ease, background 0.14s ease, color 0.14s ease;
  }
  .chat-turn-assistant:hover .chat-copy-msg-btn,
  .chat-copy-msg-btn:focus-visible {
    opacity: 1;
  }
  .chat-copy-msg-btn:hover {
    background: var(--bg-surface-2);
    color: var(--text-primary);
  }
  .chat-turn-body {
    padding-left: 29px;
    font-size: 0.9rem;
    line-height: 1.6;
    min-width: 0;
    overflow-wrap: anywhere;
    word-break: break-word;
    overflow-x: auto;
  }
  .chat-turn-body pre {
    max-width: 100%;
    overflow-x: auto;
  }
  .chat-turn-body > :first-child { margin-top: 0; }
  .chat-turn-body > :last-child { margin-bottom: 0; }

  .chat-tools-accordion {
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    background: var(--bg-surface-2);
    padding: 8px 12px;
    font-size: 0.8rem;
  }
  .chat-tools-summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    cursor: pointer;
    user-select: none;
    list-style: none;
    color: var(--text-secondary);
    font-weight: 500;
  }
  .chat-tools-summary::-webkit-details-marker {
    display: none;
  }
  .chat-tools-summary-left {
    display: inline-flex;
    align-items: center;
    gap: 7px;
  }
  .chat-tools-accordion[open] .chat-tools-chevron {
    transform: rotate(180deg);
  }
  .chat-tools-chevron {
    transition: transform 0.15s ease;
    color: var(--text-muted);
  }
  .chat-tool-name {
    font-size: 0.74rem;
    padding: 1px 6px;
    border-radius: 5px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
  }
  .chat-tool-dur {
    margin-left: auto;
    font-size: 0.72rem;
    color: var(--text-muted);
    font-variant-numeric: tabular-nums;
  }
  .chat-thinking-row {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 4px;
    font-size: 0.82rem;
    color: var(--text-muted);
  }

  .chat-composer {
    margin-top: 12px;
    padding: 10px 12px 12px;
    border-radius: 14px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    display: flex;
    flex-direction: column;
    gap: 8px;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  .chat-composer.waiting-user {
    border-color: var(--accent-border);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .chat-composer-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  .chat-composer-pills {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .chat-composer-pills button {
    display: inline-flex;
    align-items: center;
  }
  .chat-composer-box {
    display: flex;
    align-items: flex-end;
    gap: 8px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 11px;
    padding: 8px 8px 8px 12px;
  }
  .chat-composer-box:focus-within {
    border-color: var(--accent);
  }
  .chat-composer-box textarea {
    flex: 1;
    border: none;
    background: transparent;
    padding: 2px 0;
    margin: 0;
    min-height: 24px;
    max-height: 160px;
    resize: none;
    font-size: 0.9rem;
    line-height: 1.45;
    outline: none;
    box-shadow: none;
  }
  .chat-send-circle {
    width: 32px;
    height: 32px;
    border-radius: 999px;
    border: none;
    background: var(--accent);
    color: var(--accent-contrast);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.14s ease, opacity 0.14s ease, transform 0.1s ease;
  }
  .chat-send-circle:hover:not(:disabled) {
    background: var(--accent-hover);
  }
  .chat-send-circle:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
    }
  }

  /* =========================================================
     GATE ARTIFACT PREVIEW & INTERACTIVE SWARM DAG
     ========================================================= */
  .gate-artifact-preview {
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    padding: 12px 14px;
    max-height: 400px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .gate-artifact-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 0.9rem;
    color: var(--text-primary);
  }
  .gate-domain-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .gate-artifact-text {
    margin: 0;
    font-size: 0.83rem;
    line-height: 1.48;
    color: var(--text-secondary);
  }
  .gate-artifact-section {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .gate-artifact-label {
    font-family: var(--font-mono);
    font-size: 0.7rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
  }
  .gate-artifact-list {
    margin: 0;
    padding-left: 18px;
    font-size: 0.81rem;
    line-height: 1.45;
    color: var(--text-secondary);
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .gate-wp-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 2px;
  }
  .gate-wp-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .gate-wp-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 0.82rem;
    color: var(--text-primary);
  }
  .gate-wp-instructions {
    margin: 0;
    font-size: 0.8rem;
    line-height: 1.45;
    color: var(--text-secondary);
    white-space: pre-wrap;
  }
  .gate-wp-files {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .gate-wp-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    font-size: 0.75rem;
    color: var(--text-muted);
  }

  .swarm-dag-root {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  /* HiveWatch-inspired Interactive Swarm Topology using App Design Tokens */
  .hive-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .hive-filter-group {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .hive-filter-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 12px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-muted);
    font-size: 0.76rem;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.1s ease-out, color 0.1s ease-out, border-color 0.1s ease-out;
  }
  .hive-filter-chip:hover {
    color: var(--text-primary);
    border-color: var(--border-strong);
  }
  .hive-filter-chip.active {
    background: var(--accent);
    color: var(--accent-contrast);
    border-color: var(--accent);
    font-weight: 600;
  }
  .hive-dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    display: inline-block;
  }
  .hive-dot.running { background: var(--accent); }
  .hive-dot.pending { background: var(--text-muted); }
  .hive-dot.passed { background: var(--status-success); }
  .hive-dot.failed { background: var(--status-danger); }
  .hive-filter-chip.active .hive-dot { background: currentColor; }

  .hive-legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 14px;
    font-size: 0.75rem;
    color: var(--text-muted);
  }
  .hive-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .hive-legend-line {
    width: 16px;
    height: 2px;
    border-radius: 999px;
    display: inline-block;
  }
  .hive-legend-line.active { background: var(--accent); }
  .hive-legend-line.queued {
    border-top: 2px dashed var(--border-strong);
    height: 0;
  }

  .hive-canvas-shell {
    position: relative;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    background-color: var(--bg-app);
    background-image: radial-gradient(circle, var(--border-subtle) 1.25px, transparent 1.25px);
    background-size: 24px 24px;
    overflow: hidden;
    display: flex;
    min-height: 440px;
  }
  @media (max-width: 980px) {
    .hive-canvas-shell {
      flex-direction: column;
    }
  }
  .hive-stage-scroll {
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    padding: 20px;
  }
  .hive-stage {
    position: relative;
    min-width: min(100%, 600px);
  }
  .hive-edges-svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    overflow: visible;
    z-index: 1;
  }
  .hive-edge-path {
    fill: none;
    stroke: var(--border-strong);
    stroke-width: 1.75;
    opacity: 0.55;
    transition: stroke 0.12s ease-out, opacity 0.12s ease-out, stroke-width 0.12s ease-out;
  }
  .hive-edge-path.queued {
    stroke-dasharray: 5 5;
  }
  .hive-edge-path.active {
    stroke: var(--accent);
    opacity: 0.72;
  }
  .hive-edge-path.highlighted {
    stroke: var(--accent);
    stroke-width: 2.5;
    opacity: 1;
  }
  .hive-edge-path.dimmed {
    opacity: 0.15;
  }

  .hive-columns {
    position: relative;
    z-index: 2;
    display: flex;
    align-items: flex-start;
    gap: 48px;
  }
  .hive-column {
    min-width: 230px;
    max-width: 270px;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .hive-column-label {
    font-family: var(--font-mono);
    font-size: 0.7rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
    opacity: 0.85;
  }
  .hive-column-nodes {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  button.hive-node {
    width: 100%;
    text-align: left;
    background: var(--bg-surface);
    color: var(--text-primary);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    padding: 12px 13px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    cursor: pointer;
    box-shadow: var(--shadow-sm);
    transition: border-color 0.12s ease-out, transform 0.12s ease-out, opacity 0.12s ease-out, box-shadow 0.12s ease-out;
  }
  :root[data-theme="cyberpunk"] button.hive-node {
    background: linear-gradient(160deg, rgba(22, 26, 58, 0.92) 0%, rgba(14, 17, 39, 0.95) 100%);
    backdrop-filter: blur(8px);
  }
  button.hive-node:hover {
    border-color: var(--accent);
    transform: translateY(-1px);
  }
  button.hive-node.selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent-border), var(--shadow-sm);
  }
  button.hive-node.is-running {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent-border), var(--shadow-sm);
  }
  button.hive-node.is-passed { border-color: var(--status-success-border); }
  button.hive-node.is-failed { border-color: var(--status-danger-border); }
  button.hive-node.dimmed { opacity: 0.3; }

  .hive-node-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .hive-node-icon {
    width: 26px;
    height: 26px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--accent-text);
  }
  .hive-node-icon.test {
    color: var(--status-purple-text);
  }

  .hive-status-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px;
    border-radius: 999px;
    font-family: var(--font-mono);
    font-size: 0.69rem;
    font-weight: 600;
    text-transform: capitalize;
    background: var(--bg-surface-2);
    color: var(--text-muted);
    border: 1px solid var(--border-subtle);
  }
  .hive-status-pill.running {
    background: var(--accent-soft);
    color: var(--accent-text);
    border-color: var(--accent-border);
  }
  .hive-status-pill.passed {
    background: var(--status-success-bg);
    color: var(--status-success-text);
    border-color: var(--status-success-border);
  }
  .hive-status-pill.failed {
    background: var(--status-danger-bg);
    color: var(--status-danger-text);
    border-color: var(--status-danger-border);
  }
  .hive-status-dot-wrap {
    position: relative;
    width: 7px;
    height: 7px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .hive-status-dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: currentColor;
  }
  @keyframes hivePulseRing {
    0% { transform: scale(0.95); opacity: 0.75; }
    70% { transform: scale(2.1); opacity: 0; }
    100% { transform: scale(2.1); opacity: 0; }
  }
  .hive-pulse-ring {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    background: currentColor;
    animation: hivePulseRing 2s cubic-bezier(0.2, 0, 0, 1) infinite;
  }

  .hive-node-title {
    font-size: 0.87rem;
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.32;
  }
  .hive-node-sub {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    font-size: 0.72rem;
    color: var(--text-muted);
  }
  .hive-node-foot {
    display: flex;
    align-items: center;
    gap: 10px;
    padding-top: 6px;
    border-top: 1px solid var(--border-subtle);
    font-size: 0.71rem;
    color: var(--text-muted);
  }
  .hive-foot-stat {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--font-mono);
  }

  /* Docked Right Inspector Drawer */
  .hive-inspector-drawer {
    width: 340px;
    flex-shrink: 0;
    background: var(--bg-surface);
    border-left: 1px solid var(--border-subtle);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-height: 640px;
    overflow-y: auto;
  }
  @media (max-width: 980px) {
    .hive-inspector-drawer {
      width: 100%;
      border-left: none;
      border-top: 1px solid var(--border-subtle);
      max-height: none;
    }
  }
  .hive-insp-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
  }
  .hive-insp-identity {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .hive-insp-avatar {
    width: 36px;
    height: 36px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent-text);
    border: 1px solid var(--accent-border);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .hive-insp-avatar.test {
    background: var(--status-purple-bg);
    color: var(--status-purple-text);
    border-color: var(--status-purple-border);
  }
  .hive-insp-title {
    margin: 0;
    font-size: 0.94rem;
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.3;
  }
  .hive-insp-subtitle {
    margin: 2px 0 0;
    font-size: 0.73rem;
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hive-close-btn {
    width: 30px;
    height: 30px;
    padding: 0;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    color: var(--text-primary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }
  .hive-close-btn svg {
    flex-shrink: 0;
  }
  .hive-close-btn:hover {
    color: var(--text-primary);
    border-color: var(--border-strong);
  }
  .hive-insp-telemetry {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 9px 11px;
    border-radius: var(--radius);
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
  }
  .hive-insp-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .hive-task-well {
    padding: 10px 12px;
    border-radius: var(--radius);
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
  }
  .hive-handoffs-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .hive-handoff-row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 9px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    color: var(--text-primary);
    font-size: 0.76rem;
    cursor: pointer;
    text-align: left;
  }
  .hive-handoff-row:hover {
    border-color: var(--accent);
  }
  .hive-handoff-dir {
    margin-left: auto;
    font-family: var(--font-mono);
    font-size: 0.68rem;
    color: var(--text-muted);
    text-transform: uppercase;
  }
  .hive-insp-footer {
    margin-top: auto;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
  }

  .hive-stream-footer {
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    background: var(--bg-surface);
    padding: 10px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
  }
  .hive-stream-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .hive-stream-progress {
    flex: 1;
    min-width: 220px;
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .dag-detail-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
    gap: 16px;
    margin-top: 10px;
  }
  @media (max-width: 820px) {
    .dag-detail-grid {
      grid-template-columns: 1fr;
    }
  }
  .dag-detail-col {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .dag-detail-section-label {
    font-family: var(--font-mono);
    font-size: 0.7rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
  }
  .dag-deps-row {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 4px;
  }
  .dag-dep-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
  }
  .dag-dep-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: 0.73rem;
    padding: 4px 8px;
    border-radius: 5px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--accent-text);
    cursor: pointer;
    transition: border-color 0.1s ease-out, background 0.1s ease-out;
  }
  .dag-dep-chip:hover {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .dag-file-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .dag-file-item {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 6px 9px;
    border-radius: 6px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    font-size: 0.75rem;
    color: var(--text-primary);
    overflow-wrap: anywhere;
    word-break: normal;
  }
  .dag-error-box {
    padding: 8px 10px;
    border-radius: 6px;
    background: var(--status-danger-bg);
    border: 1px solid var(--status-danger-border);
    color: var(--status-danger-text);
    font-size: 0.8rem;
  }
  .dag-tool-mini-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: 4px;
  }
  .dag-tool-mini-row {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 5px 8px;
    border-radius: 5px;
    background: var(--bg-surface-2);
    font-size: 0.74rem;
    color: var(--text-primary);
  }
  .spin-inline {
    animation: spin 1s linear infinite;
  }

  /* =========================================================
     IMPROVEMENTS — MINIMALIST (LINEAR-STYLE QUEUE)
     ========================================================= */
  .imp-min-container {
    max-width: 860px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 4px 0 24px;
  }
  .imp-min-header {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .imp-min-top-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--border-subtle);
    padding-bottom: 6px;
  }
  .imp-min-tabs {
    display: flex;
    align-items: center;
    gap: 16px;
    flex-wrap: wrap;
  }
  .imp-min-tab {
    background: transparent;
    border: none;
    border-bottom: 2px solid transparent;
    padding: 6px 2px 8px;
    margin-bottom: -7px;
    color: var(--text-muted);
    font-size: 0.84rem;
    font-weight: 500;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    transition: color 0.1s ease-out, border-color 0.1s ease-out;
  }
  .imp-min-tab:hover {
    color: var(--text-primary);
  }
  .imp-min-tab.active {
    color: var(--text-primary);
    border-bottom-color: var(--accent);
    font-weight: 600;
  }
  .imp-min-tab-count {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--text-muted);
  }
  .imp-min-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .imp-min-search-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }
  .imp-min-search-icon {
    position: absolute;
    left: 9px;
    color: var(--text-muted);
    pointer-events: none;
  }
  input.imp-min-search {
    width: 175px;
    padding: 5px 10px 5px 28px;
    font-size: 0.79rem;
    border-radius: 6px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    color: var(--text-primary);
  }
  .imp-min-ghost-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 9px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-muted);
    font-size: 0.78rem;
    cursor: pointer;
    transition: color 0.1s ease-out, border-color 0.1s ease-out;
  }
  .imp-min-ghost-btn:hover,
  .imp-min-ghost-btn.active {
    color: var(--text-primary);
    border-color: var(--border-strong);
  }
  .imp-min-refresh-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 8px;
    border: none;
    background: transparent;
    color: var(--accent-text);
    font-size: 0.8rem;
    font-weight: 500;
    cursor: pointer;
  }
  .imp-min-refresh-btn:hover {
    text-decoration: underline;
  }
  .imp-min-quiet-line {
    margin: 0;
    font-size: 0.75rem;
    color: var(--text-muted);
  }

  .imp-min-queue {
    border-top: 1px solid var(--border-subtle);
    border-bottom: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
  }
  .imp-min-row {
    border-bottom: 1px solid var(--border-subtle);
    padding: 13px 4px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    transition: background 0.1s ease-out;
  }
  .imp-min-row:last-child {
    border-bottom: none;
  }
  .imp-min-row-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .imp-min-toggle {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    background: transparent;
    border: none;
    padding: 0;
    text-align: left;
    cursor: pointer;
    color: inherit;
  }
  .imp-min-priority-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 54px;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 0.66rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    border: 1px solid var(--border-subtle);
    flex-shrink: 0;
  }
  .imp-min-priority-pill.high {
    background: var(--status-danger-bg);
    color: var(--status-danger-text);
    border-color: var(--status-danger-border);
  }
  .imp-min-priority-pill.medium {
    background: rgba(245, 158, 11, 0.14);
    color: var(--status-warn);
    border-color: rgba(245, 158, 11, 0.35);
  }
  .imp-min-priority-pill.low {
    background: var(--bg-surface-2);
    color: var(--text-muted);
    border-color: var(--border-subtle);
  }

  .imp-min-row-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .imp-min-title-line {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .imp-min-id {
    font-size: 0.74rem;
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .imp-min-title {
    font-size: 0.92rem;
    font-weight: 600;
    color: var(--text-primary);
    transition: color 0.1s ease-out;
  }
  .imp-min-toggle:hover .imp-min-title {
    color: var(--accent-text);
  }
  .imp-min-kind-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 7px;
    border-radius: 4px;
    font-size: 0.7rem;
    font-weight: 500;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--text-secondary);
  }
  .imp-min-meta {
    font-size: 0.74rem;
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .imp-min-row-controls {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .imp-min-quick-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    opacity: 1;
  }
  .imp-min-icon-btn {
    height: 28px;
    padding: 0 10px;
    border-radius: 6px;
    border: 1px solid transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    font-size: 0.74rem;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    flex-shrink: 0;
    cursor: pointer;
    transition: background 0.1s ease-out, color 0.1s ease-out, border-color 0.1s ease-out;
  }
  .imp-min-icon-btn.reject {
    background: var(--bg-surface-2);
    border-color: var(--border-subtle);
    color: var(--text-secondary);
  }
  .imp-min-icon-btn.reject:hover {
    background: var(--status-danger-bg);
    color: var(--status-danger-text);
    border-color: var(--status-danger-border);
  }
  .imp-min-icon-btn.approve {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-contrast, #ffffff);
  }
  .imp-min-icon-btn.approve:hover {
    background: var(--accent-hover);
    border-color: var(--accent-hover);
  }
  .imp-min-chevron-btn {
    padding: 4px;
    border: none;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
  }
  .imp-min-chevron {
    transition: transform 0.14s ease-out;
  }
  .imp-min-chevron.open {
    transform: rotate(180deg);
  }

  .imp-min-details {
    margin-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .imp-min-rationale {
    border-left: 2px solid var(--accent-border);
    padding-left: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .imp-min-rationale.medium { border-left-color: var(--status-warn-border); }
  .imp-min-rationale.low { border-left-color: var(--border-strong); }
  .imp-min-rationale-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .imp-min-kicker {
    font-family: var(--font-mono);
    font-size: 0.69rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--accent-text);
  }
  .imp-min-confidence {
    font-size: 0.72rem;
    color: var(--text-muted);
  }
  .imp-min-summary {
    margin: 0;
    font-size: 0.84rem;
    line-height: 1.5;
    color: var(--text-secondary);
  }
  .imp-min-evidence-summary {
    font-size: 0.76rem;
    color: var(--text-muted);
    cursor: pointer;
    user-select: none;
  }
  .imp-min-evidence-summary:hover {
    color: var(--text-primary);
  }
  .imp-min-evidence-box {
    margin-top: 8px;
    padding: 10px 12px;
    border-radius: 6px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    font-size: 0.8rem;
  }
  .imp-min-source-link {
    margin-top: 8px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: none;
    background: transparent;
    padding: 0;
    color: var(--accent-text);
    font-size: 0.76rem;
    cursor: pointer;
  }
  .imp-min-source-link:hover {
    text-decoration: underline;
  }

  .imp-min-diff-wrap {
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    background: var(--bg-code);
    overflow: hidden;
  }
  .imp-min-diff-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    font-size: 0.72rem;
    color: var(--text-muted);
  }
  .imp-min-copy-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: none;
    background: transparent;
    color: var(--text-muted);
    font-size: 0.72rem;
    cursor: pointer;
  }
  .imp-min-copy-btn:hover {
    color: var(--text-primary);
  }
  .imp-min-diff-pre {
    margin: 0;
    padding: 10px 12px;
    font-size: 0.77rem;
    line-height: 1.5;
    color: var(--text-primary);
    overflow-x: auto;
    white-space: pre-wrap;
  }
  .imp-min-applied-note {
    font-size: 0.74rem;
    color: var(--status-success-text);
  }
  .imp-min-reject-bar {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .imp-min-reject-bar input {
    flex: 1;
    padding: 6px 10px;
    font-size: 0.8rem;
  }

  /* =========================================================
     MODEL ROUTING SETTINGS
     ========================================================= */
  .routing-toolbar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    margin-bottom: 16px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
  }
  .routing-toolbar-left,
  .routing-toolbar-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .routing-profile-picker {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .routing-toolbar-label {
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--text-secondary);
  }
  .routing-profile-select {
    min-width: 160px;
  }
  .routing-dirty-badge {
    background: var(--status-warn-bg, rgba(245, 158, 11, 0.14));
    color: var(--status-warn-text, #f59e0b);
    border-color: var(--status-warn-border, rgba(245, 158, 11, 0.35));
  }
  .routing-confirm-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    margin-bottom: 14px;
    border-radius: 8px;
    background: var(--status-warn-bg, rgba(245, 158, 11, 0.12));
    border: 1px solid var(--status-warn-border, rgba(245, 158, 11, 0.35));
    color: var(--text-primary);
    font-size: 0.84rem;
  }
  .routing-confirm-actions {
    display: flex;
    gap: 8px;
  }
  .routing-error-banner {
    padding: 10px 14px;
    margin-bottom: 14px;
    border-radius: 8px;
    background: var(--status-danger-bg, rgba(239, 68, 68, 0.12));
    border: 1px solid var(--status-danger-border, rgba(239, 68, 68, 0.35));
    color: var(--status-danger-text, #ef4444);
    font-size: 0.82rem;
  }
  .routing-error-banner ul {
    margin: 6px 0 0 18px;
    padding: 0;
  }
  .routing-layout-grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 320px;
    gap: 16px;
    align-items: start;
  }
  @media (max-width: 1100px) {
    .routing-layout-grid {
      grid-template-columns: 1fr;
    }
  }
  .routing-main-col {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  .routing-section-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
  }
  .routing-section-head h3 {
    margin: 0 0 4px 0;
    font-size: 0.96rem;
  }
  .routing-table-wrap {
    overflow-x: auto;
  }
  .routing-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.82rem;
  }
  .routing-table th {
    text-align: left;
    font-weight: 600;
    color: var(--text-muted);
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-subtle);
    white-space: nowrap;
  }
  .routing-table td {
    padding: 10px;
    border-bottom: 1px solid var(--border-subtle);
    vertical-align: top;
  }
  .routing-role-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 160px;
  }
  .routing-role-desc {
    font-size: 0.75rem;
    color: var(--text-muted);
    line-height: 1.35;
  }
  .routing-model-cell {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 185px;
  }
  .routing-cap-badges {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .routing-tier-badge,
  .routing-ctx-badge,
  .routing-multiplier-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 0.68rem;
    font-weight: 600;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    color: var(--text-secondary);
  }
  .routing-multiplier-badge.free {
    color: var(--status-success-text);
    border-color: var(--status-success-border);
  }
  .routing-multiplier-badge.low {
    color: var(--status-info-text, var(--accent));
    border-color: var(--status-info-border, var(--accent));
  }
  .routing-multiplier-badge.high {
    color: var(--status-warning-text, #f59e0b);
    border-color: var(--status-warning-border, rgba(245, 158, 11, 0.45));
  }
  .routing-tier-badge.tier-fast {
    color: var(--status-success-text);
    border-color: var(--status-success-border);
  }
  .routing-tier-badge.tier-reasoning {
    color: var(--accent);
    border-color: var(--accent);
  }
  .routing-path-indicator {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    font-size: 0.74rem;
  }
  .routing-path-node {
    padding: 2px 6px;
    border-radius: 6px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    font-family: var(--font-mono, monospace);
    font-size: 0.72rem;
  }
  .routing-path-node.muted {
    color: var(--text-muted);
  }
  .routing-advanced-anchor {
    position: relative;
  }
  .routing-advanced-popover {
    position: absolute;
    right: 0;
    top: calc(100% + 6px);
    z-index: 30;
    width: 310px;
    padding: 12px;
    border-radius: 10px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.28);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .routing-advanced-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 0.82rem;
  }
  .routing-advanced-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .routing-field-label {
    font-size: 0.74rem;
    font-weight: 600;
    color: var(--text-secondary);
  }
  .routing-chip-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .routing-chip {
    padding: 3px 8px;
    font-size: 0.72rem;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    color: var(--text-secondary);
    cursor: pointer;
  }
  .routing-chip.active {
    background: var(--accent);
    color: #fff;
    border-color: var(--accent);
  }
  .routing-advanced-inline {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  .routing-accordion-trigger {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: transparent;
    border: none;
    padding: 0;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }
  .routing-accordion-trigger h3 {
    margin: 0 0 3px 0;
    font-size: 0.94rem;
  }
  .routing-accordion-body {
    margin-top: 14px;
    padding-top: 14px;
    border-top: 1px solid var(--border-subtle);
  }
  .routing-rules-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 12px;
  }
  .routing-simulator-form {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-bottom: 14px;
  }
  .routing-sim-status {
    margin-bottom: 10px;
  }
  .routing-sim-status-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 0.74rem;
    font-weight: 500;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    color: var(--text-muted);
  }
  .routing-sim-status-pill.running {
    color: var(--status-info-text, var(--accent));
    border-color: var(--accent);
  }
  .routing-sim-status-pill.done {
    color: var(--status-success-text);
    border-color: var(--status-success-border);
  }
  .routing-decision-output {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    font-size: 0.8rem;
  }
  .routing-decision-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .routing-decision-key {
    color: var(--text-muted);
  }
  .routing-json-modal {
    max-width: 720px;
    width: 92vw;
  }
  .routing-json-modal-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .routing-json-pre {
    margin: 0;
    padding: 12px;
    border-radius: 8px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
    font-size: 0.76rem;
    max-height: 60vh;
    overflow: auto;
  }

  /* Capabilities & MCP Settings */
  .cap-section-label {
    font-size: 0.72rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-muted);
    margin: 2px 0 8px;
  }
  .cap-details-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 8px;
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
  }
  .cap-detail-item {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 0.78rem;
  }
  .cap-detail-label {
    font-size: 0.71rem;
    color: var(--text-muted);
  }
  .cap-disabled-note {
    margin-top: 10px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--bg-surface);
    border: 1px dashed var(--border-strong);
    font-size: 0.78rem;
    color: var(--text-muted);
  }
  .cap-toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 0;
    border-bottom: 1px solid var(--border-subtle);
  }
  .mcp-add-form {
    margin-bottom: 14px;
  }
  .mcp-add-title {
    font-weight: 600;
    font-size: 0.88rem;
    margin-bottom: 10px;
    color: var(--text-primary);
  }
  .mcp-add-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
  }
  .mcp-accordion-list {
    display: flex;
    flex-direction: column;
    border: 1px solid var(--border-subtle);
    border-radius: 10px;
    overflow: hidden;
    background: var(--bg-surface);
  }
  .mcp-server-row {
    border-bottom: 1px solid var(--border-subtle);
  }
  .mcp-server-row:last-child {
    border-bottom: none;
  }
  .mcp-server-row.is-paused {
    opacity: 0.75;
  }
  .mcp-server-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 11px 14px;
  }
  .mcp-server-expand-btn {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 0;
    background: transparent;
    border: none;
    padding: 0;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }
  .mcp-status-dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    flex-shrink: 0;
    background: var(--status-success, #22c55e);
  }
  .mcp-status-dot.paused {
    background: var(--text-muted);
  }
  .mcp-status-dot.error {
    background: var(--status-danger, #ef4444);
  }
  .mcp-server-title {
    font-weight: 600;
    font-size: 0.88rem;
    color: var(--text-primary);
  }
  .mcp-server-meta {
    font-size: 0.78rem;
    color: var(--text-muted);
  }
  .mcp-source-tag {
    font-size: 0.7rem;
    color: var(--text-muted);
  }
  .mcp-server-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }
  .mcp-server-body {
    padding: 12px 14px 14px;
    background: var(--bg-surface-2);
    border-top: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .mcp-detail-block {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .mcp-detail-label {
    font-size: 0.73rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--text-muted);
  }
  .mcp-detail-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 12px;
  }
  .mcp-connection-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .mcp-connection-cmd {
    font-size: 0.78rem;
    padding: 5px 9px;
    border-radius: 6px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    word-break: break-all;
  }
  .mcp-test-feedback {
    font-size: 0.78rem;
    padding: 6px 9px;
    border-radius: 6px;
  }
  .mcp-test-feedback.ok {
    background: var(--status-success-bg);
    color: var(--status-success-text);
  }
  .mcp-test-feedback.err {
    background: var(--status-danger-bg);
    color: var(--status-danger-text);
  }
  .mcp-pill-group {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .mcp-seg-pill {
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--border-strong);
    background: var(--bg-surface);
    color: var(--text-secondary);
    font-size: 0.76rem;
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
  }
  .mcp-seg-pill.active {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--accent-text);
    font-weight: 600;
  }
  .mcp-add-divider {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border-subtle);
  }
  .mcp-add-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle);
  }
  .mcp-secrets-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .mcp-secrets-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .mcp-secrets-heading {
    font-size: 0.73rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--accent-text);
  }
  .mcp-bearer-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 6px;
    border: 1px solid var(--border-strong);
    background: var(--bg-surface);
    color: var(--text-muted);
    font-size: 0.73rem;
    font-family: var(--font-mono);
    cursor: pointer;
  }
  .mcp-bearer-toggle.active {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--accent-text);
  }
  .mcp-secrets-list {
    border: 1px solid var(--border-subtle);
    border-radius: 8px;
    background: var(--bg-surface);
    overflow: hidden;
  }
  .mcp-secret-entry {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 10px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .mcp-secret-entry:last-child {
    border-bottom: none;
  }
  .mcp-secret-entry-left,
  .mcp-secret-entry-right {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .mcp-secret-key {
    font-weight: 600;
    font-size: 0.78rem;
  }
  .mcp-secret-val {
    font-size: 0.76rem;
    color: var(--text-muted);
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mcp-source-badge {
    font-family: var(--font-mono);
    font-size: 0.68rem;
    padding: 1px 6px;
    border-radius: 4px;
    border: 1px solid var(--border-strong);
    background: var(--bg-surface-2);
    color: var(--text-secondary);
  }
  .mcp-source-badge.is-1p {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--accent-text);
  }
  .mcp-source-badge.is-env {
    background: var(--status-success-bg);
    color: var(--status-success-text);
  }
  .mcp-secret-builder-grid {
    display: grid;
    grid-template-columns: repeat(12, minmax(0, 1fr));
    gap: 8px;
    align-items: end;
  }
  .mcp-field-col {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .mcp-col-target { grid-column: span 3; }
  .mcp-col-source { grid-column: span 3; }
  .mcp-col-value { grid-column: span 4; }
  .mcp-col-action { grid-column: span 2; }
  @media (max-width: 760px) {
    .mcp-col-target,
    .mcp-col-source,
    .mcp-col-value,
    .mcp-col-action {
      grid-column: span 12;
    }
  }
  .mcp-field-label {
    font-size: 0.72rem;
    font-weight: 500;
    color: var(--text-muted);
  }
  .mcp-add-secret-btn {
    width: 100%;
    justify-content: center;
    height: 36px;
  }
  .mcp-secret-hint {
    font-size: 0.74rem;
    color: var(--text-muted);
  }

  /* Floating Bottom-Right General AI Chat */
  .floating-chat-fab {
    position: fixed;
    right: 22px;
    bottom: 22px;
    z-index: 950;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 10px 16px;
    border-radius: 999px;
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--accent-contrast, #090d16);
    font-weight: 600;
    font-size: 0.86rem;
    box-shadow: var(--shadow-lg);
    cursor: pointer;
    transition: transform 0.14s ease, box-shadow 0.14s ease;
  }
  .floating-chat-fab:hover {
    transform: translateY(-2px);
  }
  .floating-chat-panel {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 960;
    width: min(440px, calc(100vw - 24px));
    height: min(580px, calc(100vh - 40px));
    display: flex;
    flex-direction: column;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    border-radius: 12px;
    box-shadow: var(--shadow-lg);
    overflow: hidden;
  }
  .floating-chat-panel.expanded {
    width: min(680px, calc(100vw - 24px));
    height: min(740px, calc(100vh - 32px));
  }
  .floating-chat-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    background: var(--bg-surface-2);
    border-bottom: 1px solid var(--border-subtle);
  }
  .floating-chat-title-wrap {
    display: flex;
    align-items: center;
    gap: 7px;
    color: var(--text-primary);
    font-weight: 600;
    font-size: 0.88rem;
  }
  .floating-chat-header-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .floating-mode-pill {
    padding: 3px 8px;
    border-radius: 6px;
    border: 1px solid var(--border-strong);
    background: var(--bg-surface);
    color: var(--text-muted);
    font-size: 0.72rem;
    cursor: pointer;
  }
  .floating-mode-pill.active {
    background: var(--accent-soft);
    border-color: var(--accent);
    color: var(--accent-text);
    font-weight: 600;
  }
  .floating-chat-messages {
    flex: 1;
    overflow-y: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .floating-chat-empty {
    margin: auto 0;
    text-align: center;
    padding: 12px;
  }
  .floating-chat-starters {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
  }
  .floating-chat-msg {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 9px 11px;
    border-radius: 10px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    font-size: 0.83rem;
  }
  .floating-chat-msg.is-user {
    background: var(--accent-soft);
    border-color: var(--accent);
  }
  .floating-chat-msg-meta {
    font-size: 0.7rem;
    font-weight: 600;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .floating-chat-tools {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .floating-tool-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    font-family: var(--font-mono);
    font-size: 0.69rem;
    color: var(--text-muted);
  }
  .floating-chat-msg-body {
    line-height: 1.45;
    word-break: break-word;
  }
  .floating-chat-composer-wrap {
    position: relative;
    padding: 8px 10px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-surface-2);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .floating-chat-composer-wrap.drag-over {
    background: var(--accent-soft);
    border-top-color: var(--accent);
  }
  .floating-ctx-chip.is-file {
    border-color: var(--accent);
    color: var(--accent-text);
  }
  .floating-chat-autocomplete {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 100%;
    margin-bottom: 6px;
    max-height: 220px;
    overflow-y: auto;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    border-radius: 9px;
    box-shadow: var(--shadow-lg);
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .floating-ac-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--text-primary);
    text-align: left;
    font-size: 0.78rem;
    cursor: pointer;
  }
  .floating-ac-item.active,
  .floating-ac-item:hover {
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .floating-ac-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .floating-ac-hint {
    font-size: 0.71rem;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .floating-chat-context-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .floating-ctx-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 6px;
    border-radius: 5px;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    font-size: 0.72rem;
  }
  .floating-ctx-chip button {
    border: none;
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
    padding: 0;
    display: inline-flex;
  }
  .floating-chat-input-row {
    display: flex;
    gap: 6px;
    align-items: flex-end;
  }
  .floating-chat-input-row textarea {
    flex: 1;
    min-width: 0;
    max-height: 140px;
    overflow-y: auto;
    overflow-wrap: anywhere;
    resize: none;
    font-size: 0.83rem;
    padding: 7px 9px;
  }
  .floating-chat-send-btn {
    height: 36px;
    padding: 0 11px;
  }
  .floating-chat-footer-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .floating-usage-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }
  .floating-usage-popover {
    display: none;
    position: absolute;
    right: 0;
    bottom: calc(100% + 6px);
    min-width: 195px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    box-shadow: var(--shadow-lg);
    font-size: 0.72rem;
    color: var(--text-primary);
    z-index: 30;
    flex-direction: column;
    gap: 4px;
    pointer-events: none;
  }
  .floating-usage-wrap:hover .floating-usage-popover,
  .floating-usage-wrap:focus-within .floating-usage-popover {
    display: flex;
  }
  .floating-usage-title {
    font-weight: 600;
    color: var(--text-primary);
    padding-bottom: 3px;
    border-bottom: 1px solid var(--border-subtle);
  }
  .floating-usage-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    color: var(--text-secondary);
  }
  .floating-chat-model-select {
    font-size: 0.72rem;
    padding: 2px 6px;
    border-radius: 5px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-surface);
    color: var(--text-secondary);
    max-width: 180px;
  }
  .floating-agent-icon-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 26px;
    padding: 0;
    border-radius: 6px;
    border: 1px solid var(--border-strong);
    background: var(--bg-surface);
    color: var(--text-primary);
    cursor: pointer;
    flex-shrink: 0;
  }
  .floating-agent-icon-btn svg {
    flex-shrink: 0;
  }
  .floating-agent-icon-btn:hover,
  .floating-agent-icon-btn.active {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .floating-agent-dot {
    position: absolute;
    top: 3px;
    right: 3px;
    width: 5px;
    height: 5px;
    border-radius: 999px;
    background: var(--accent);
  }
  .floating-agent-popover {
    position: absolute;
    left: 0;
    bottom: calc(100% + 6px);
    min-width: 180px;
    background: var(--bg-surface);
    border: 1px solid var(--border-strong);
    border-radius: 8px;
    box-shadow: var(--shadow-lg);
    padding: 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
    z-index: 20;
  }
  .run-agent-models-strip {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding: 8px 12px;
    margin-bottom: 10px;
    border-radius: 8px;
    background: var(--bg-surface-2);
    border: 1px solid var(--border-subtle);
  }
  .run-agent-models-label {
    font-size: 0.72rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    flex-shrink: 0;
  }
  .run-agent-models-pills {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .run-agent-model-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border-radius: 6px;
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    font-size: 0.75rem;
  }
  .run-agent-model-role {
    color: var(--text-muted);
    font-weight: 500;
  }
`;
}
