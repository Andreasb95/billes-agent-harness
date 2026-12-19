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
    grid-template-columns: minmax(320px, 44%) minmax(0, 1fr);
    gap: 14px;
    align-items: start;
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
    font-size: 0.76rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    margin-bottom: 8px;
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

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
    }
  }
`;
}
