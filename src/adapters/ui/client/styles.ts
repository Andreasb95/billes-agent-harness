export function getUiStyles(): string {
  return `
  :root {
    --bg: #0b1120;
    --surface: #131c31;
    --surface-2: #1c2842;
    --surface-3: #243352;
    --border: #2a3a5c;
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #0ea5e9;
    --accent-hover: #0284c7;
    --sf-blue: #00a1e0;
    --success: #22c55e;
    --warn: #f59e0b;
    --danger: #ef4444;
    --purple: #a855f7;
    --radius: 12px;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.5;
  }
  .app-shell {
    max-width: 1480px;
    margin: 0 auto;
    padding: 18px 20px 64px;
    display: grid;
    grid-template-columns: 315px minmax(0, 1fr);
    gap: 20px;
    align-items: start;
  }
  .sidebar {
    position: sticky;
    top: 18px;
    max-height: calc(100vh - 36px);
    overflow-y: auto;
  }
  .sidebar-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
  }
  .sidebar-header h2 { margin: 0; }
  .sidebar-controls {
    display: flex;
    gap: 6px;
    margin-bottom: 10px;
  }
  .sidebar-controls input, .sidebar-controls select {
    padding: 6px 9px;
    font-size: 0.8rem;
  }
  .main-panel { min-width: 0; }
  @media (max-width: 980px) {
    .app-shell { grid-template-columns: 1fr; }
    .sidebar { position: static; max-height: none; }
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 16px;
  }
  .brand h1 {
    margin: 0;
    font-size: 1.45rem;
    font-weight: 700;
    letter-spacing: -0.01em;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .brand-tag {
    font-size: 0.7rem;
    font-weight: 700;
    text-transform: uppercase;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(0, 161, 224, 0.18);
    color: #38bdf8;
    border: 1px solid rgba(0, 161, 224, 0.35);
  }
  .brand p {
    margin: 4px 0 0;
    color: var(--muted);
    font-size: 0.86rem;
  }
  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: 999px;
    background: var(--surface);
    border: 1px solid var(--border);
    font-size: 0.82rem;
    color: var(--muted);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--muted);
  }
  .dot.running { background: var(--accent); box-shadow: 0 0 8px var(--accent); animation: pulse 1.4s infinite; }
  .dot.waiting { background: var(--warn); box-shadow: 0 0 8px var(--warn); animation: pulse 1.4s infinite; }
  .dot.done { background: var(--success); }
  .dot.error { background: var(--danger); }
  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.4; }
  }

  .project-bar {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-bottom: 14px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px 14px;
  }
  .project-bar input { flex: 1; min-width: 220px; padding: 7px 10px; font-size: 0.85rem; }
  .project-warn {
    width: 100%;
    font-size: 0.82rem;
    color: #fbbf24;
    margin-top: 2px;
  }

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
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 9px 6px;
    text-align: center;
    font-size: 0.76rem;
    color: var(--muted);
    transition: all 0.2s ease;
  }
  .step .num {
    display: inline-block;
    width: 20px;
    height: 20px;
    line-height: 20px;
    border-radius: 50%;
    background: var(--surface-2);
    margin-bottom: 4px;
    font-weight: 600;
  }
  .step.active {
    border-color: var(--accent);
    color: var(--text);
    background: rgba(14, 165, 233, 0.12);
    box-shadow: 0 0 0 1px rgba(14, 165, 233, 0.25);
  }
  .step.active .num { background: var(--accent); color: #fff; }
  .step.done {
    border-color: rgba(34, 197, 94, 0.5);
    color: #bbf7d0;
  }
  .step.done .num { background: var(--success); color: #052e16; }

  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 18px;
    margin-bottom: 16px;
  }
  .card h2 {
    margin: 0 0 12px;
    font-size: 1.02rem;
    font-weight: 600;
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
    font-size: 0.83rem;
    color: var(--muted);
    margin-bottom: 6px;
  }
  textarea, input[type="text"], input[type="number"], select {
    width: 100%;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 9px 11px;
    font-family: inherit;
    font-size: 0.9rem;
  }
  textarea:focus, input:focus, select:focus {
    outline: none;
    border-color: var(--accent);
  }
  textarea { min-height: 92px; resize: vertical; }
  .row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-top: 12px;
  }
  @media (max-width: 640px) { .row { grid-template-columns: 1fr; } }

  .drop-zone {
    border: 1.5px dashed var(--border);
    border-radius: 10px;
    padding: 12px;
    background: rgba(11, 17, 32, 0.55);
    transition: border-color 0.15s ease, background 0.15s ease;
  }
  .drop-zone.dragover {
    border-color: var(--accent);
    background: rgba(14, 165, 233, 0.1);
  }

  .actions {
    display: flex;
    gap: 10px;
    margin-top: 14px;
    flex-wrap: wrap;
    align-items: center;
  }
  button {
    cursor: pointer;
    border: none;
    border-radius: 8px;
    padding: 9px 15px;
    font-size: 0.88rem;
    font-weight: 600;
    transition: background 0.15s ease, opacity 0.15s ease, border-color 0.15s ease;
  }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-sm { padding: 5px 10px; font-size: 0.77rem; }
  .btn-xs { padding: 3px 8px; font-size: 0.72rem; }
  .btn-primary { background: var(--accent); color: #fff; }
  .btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
  .btn-secondary { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); }
  .btn-secondary:hover:not(:disabled) { border-color: var(--accent); }
  .btn-success { background: var(--success); color: #052e16; }
  .btn-danger { background: var(--danger); color: #fff; }
  .btn-warn { background: var(--warn); color: #1c1917; }

  .org-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;
  }
  .org-pill {
    font-size: 0.74rem;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--muted);
  }
  .org-pill.prod { border-color: rgba(239, 68, 68, 0.6); color: #fca5a5; background: rgba(239, 68, 68, 0.12); }
  .org-pill.sandbox { border-color: rgba(14, 165, 233, 0.5); color: #7dd3fc; }
  .org-pill.scratch { border-color: rgba(34, 197, 94, 0.5); color: #86efac; }

  /* Tabs */
  .tabs-bar {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--border);
    padding-bottom: 10px;
    margin-bottom: 14px;
  }
  .tab-btn {
    background: transparent;
    color: var(--muted);
    border: 1px solid transparent;
    padding: 6px 12px;
    font-size: 0.83rem;
    border-radius: 8px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .tab-btn:hover { color: var(--text); background: var(--surface-2); }
  .tab-btn.active {
    background: rgba(14, 165, 233, 0.16);
    color: #38bdf8;
    border-color: rgba(14, 165, 233, 0.45);
  }
  .tab-count {
    font-size: 0.7rem;
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--surface-3);
    color: var(--text);
  }
  .tab-panel { display: none; }
  .tab-panel.active { display: block; }

  .status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    font-size: 0.85rem;
    color: #7dd3fc;
    margin-bottom: 12px;
    padding: 8px 12px;
    border-radius: 8px;
    background: rgba(14, 165, 233, 0.08);
    border: 1px solid rgba(14, 165, 233, 0.25);
  }

  /* Rich Markdown Feed */
  .feed {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 16px;
    max-height: 540px;
    overflow-y: auto;
    font-size: 0.9rem;
    line-height: 1.6;
  }
  .feed h1, .feed h2, .feed h3 {
    color: #38bdf8;
    margin: 14px 0 6px;
    font-size: 1.02rem;
  }
  .feed h1:first-child, .feed h2:first-child, .feed h3:first-child { margin-top: 0; }
  .feed p { margin: 6px 0; }
  .feed ul, .feed ol { margin: 6px 0 10px; padding-left: 22px; }
  .feed li { margin: 3px 0; }
  .feed blockquote {
    margin: 8px 0;
    padding: 6px 12px;
    border-left: 3px solid var(--accent);
    background: rgba(14, 165, 233, 0.08);
    color: #cbd5e1;
    border-radius: 0 6px 6px 0;
  }
  .feed table {
    width: 100%;
    border-collapse: collapse;
    margin: 10px 0;
    font-size: 0.84rem;
  }
  .feed th, .feed td {
    border: 1px solid var(--border);
    padding: 6px 10px;
    text-align: left;
  }
  .feed th { background: var(--surface-2); color: #7dd3fc; }
  .feed code {
    background: var(--surface-2);
    padding: 2px 5px;
    border-radius: 4px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.84em;
  }
  .code-block-wrap {
    position: relative;
    margin: 10px 0;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: #070c17;
    overflow: hidden;
  }
  .code-block-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 4px 10px;
    background: var(--surface-2);
    border-bottom: 1px solid var(--border);
    font-size: 0.74rem;
    color: var(--muted);
  }
  .code-block-wrap pre {
    margin: 0;
    padding: 10px 12px;
    overflow-x: auto;
    font-size: 0.82rem;
    line-height: 1.45;
  }
  .code-block-wrap pre code { background: none; padding: 0; }
  .tok-kw { color: #c084fc; font-weight: 600; }
  .tok-str { color: #86efac; }
  .tok-cmt { color: #64748b; font-style: italic; }
  .tok-num { color: #fbbf24; }
  .tok-tag { color: #38bdf8; }
  .empty-feed { color: var(--muted); font-style: italic; }

  /* Tool Activity Chips */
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
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--text);
  }
  .tool-chip.running { border-color: var(--accent); color: #7dd3fc; }
  .tool-chip.done { border-color: rgba(34, 197, 94, 0.45); }
  .tool-chip.error { border-color: rgba(239, 68, 68, 0.6); color: #fca5a5; }

  .role-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    gap: 12px;
  }
  .role-card {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 13px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .role-card.is-running {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px rgba(14, 165, 233, 0.25);
  }
  .skill-badge {
    display: inline-block;
    font-size: 0.72rem;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(168, 85, 247, 0.18);
    color: #d8b4fe;
    border: 1px solid rgba(168, 85, 247, 0.4);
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
    background: var(--surface);
    border: 1px solid var(--border);
  }

  /* Structured Cards (Overview, DAG, Tests, Review, Diff) */
  .grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  @media (max-width: 760px) { .grid-2 { grid-template-columns: 1fr; } }
  .subcard {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 13px;
  }
  .subcard h3 {
    margin: 0 0 8px;
    font-size: 0.92rem;
    color: #38bdf8;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .dag-layer {
    margin-bottom: 14px;
  }
  .dag-layer-title {
    font-size: 0.76rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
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
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    margin-bottom: 14px;
  }
  .swarm-progress-wrap {
    flex: 1;
    min-width: 220px;
  }
  .swarm-progress-label {
    display: flex;
    justify-content: space-between;
    font-size: 0.8rem;
    margin-bottom: 5px;
    color: var(--text);
  }
  .swarm-progress-bar {
    height: 7px;
    border-radius: 999px;
    background: var(--surface-2);
    overflow: hidden;
    display: flex;
  }
  .swarm-seg-passed { background: var(--success); transition: width 0.25s ease; }
  .swarm-seg-running { background: var(--accent); transition: width 0.25s ease; }
  .swarm-seg-failed { background: var(--danger); transition: width 0.25s ease; }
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
    stroke: #334155;
    stroke-width: 2;
    transition: stroke 0.15s ease, opacity 0.15s ease, stroke-width 0.15s ease;
  }
  .swarm-edge.is-highlighted {
    stroke: var(--accent);
    stroke-width: 2.6;
    opacity: 1 !important;
  }
  .swarm-board-wrap.has-hover .swarm-edge:not(.is-highlighted) {
    opacity: 0.15;
  }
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
    background: rgba(11, 17, 32, 0.55);
    border: 1px solid var(--border);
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
    color: var(--muted);
    margin-bottom: 10px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--border);
  }
  .swarm-col-cards {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .pkg-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-left: 4px solid var(--border);
    border-radius: 10px;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    cursor: pointer;
    transition: transform 0.15s ease, border-color 0.15s ease, opacity 0.15s ease, box-shadow 0.15s ease;
  }
  .pkg-card:hover {
    transform: translateY(-1px);
    border-color: var(--accent);
  }
  .pkg-card.is-selected {
    box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.45);
    border-color: var(--accent);
  }
  .swarm-board-wrap.has-hover .pkg-card:not(.is-related) {
    opacity: 0.32;
  }
  .pkg-card.spec-apex-backend { border-left-color: #a855f7; }
  .pkg-card.spec-apex-trigger { border-left-color: #f59e0b; }
  .pkg-card.spec-lwc-frontend { border-left-color: #0ea5e9; }
  .pkg-card.spec-salesforce-flow { border-left-color: #06b6d4; }
  .pkg-card.spec-metadata-config { border-left-color: #64748b; }
  .pkg-card.spec-apex-test { border-left-color: #22c55e; }
  .pkg-card.status-running { box-shadow: 0 0 0 1px rgba(14,165,233,0.35), 0 0 14px rgba(14,165,233,0.14); }
  .pkg-card.status-passed { border-color: rgba(34,197,94,0.45); }
  .pkg-card.status-failed { border-color: rgba(239,68,68,0.65); }
  .pkg-title { font-weight: 600; font-size: 0.85rem; line-height: 1.3; }
  .pkg-meta { font-size: 0.74rem; color: var(--muted); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .pkg-files {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .pkg-live-tool {
    font-size: 0.73rem;
    padding: 4px 7px;
    border-radius: 6px;
    background: var(--bg);
    border: 1px solid var(--border);
    color: #7dd3fc;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .swarm-drawer {
    margin-top: 14px;
    background: var(--bg);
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
    border: 1px dashed var(--border);
    border-radius: 10px;
    background: rgba(11, 17, 32, 0.45);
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
    border: 1px dashed var(--border);
    background: var(--surface);
    color: var(--muted);
    font-size: 0.78rem;
  }
  .file-tag {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.71rem;
    padding: 2px 6px;
    border-radius: 4px;
    background: var(--surface-2);
    color: #cbd5e1;
    word-break: break-all;
  }

  /* Traceability & Review Issues */
  .matrix-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.83rem;
  }
  .matrix-table th, .matrix-table td {
    border: 1px solid var(--border);
    padding: 8px 10px;
    text-align: left;
    vertical-align: top;
  }
  .matrix-table th { background: var(--surface-2); color: #7dd3fc; }
  .issue-card {
    background: var(--bg);
    border: 1px solid var(--border);
    border-left-width: 4px;
    border-radius: 8px;
    padding: 10px 12px;
    margin-bottom: 8px;
  }
  .issue-card.sev-critical { border-left-color: var(--danger); }
  .issue-card.sev-major { border-left-color: var(--warn); }
  .issue-card.sev-minor { border-left-color: var(--accent); }

  /* Modals */
  .gate-backdrop {
    position: fixed;
    inset: 0;
    z-index: 1000;
    background: rgba(2, 6, 23, 0.8);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }
  .gate-modal {
    width: 100%;
    max-width: 820px;
    max-height: 90vh;
    background: var(--surface);
    border: 2px solid var(--warn);
    border-radius: var(--radius);
    box-shadow: 0 24px 48px rgba(0, 0, 0, 0.65);
    display: flex;
    flex-direction: column;
    overflow: hidden;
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
    border-bottom: 1px solid var(--border);
    background: var(--surface-2);
  }
  .gate-modal-header h2 { margin: 0; font-size: 1.08rem; }
  .gate-modal-body {
    padding: 16px 18px;
    overflow-y: auto;
    flex: 1;
  }
  .gate-modal-footer {
    padding: 14px 18px;
    border-top: 1px solid var(--border);
    background: var(--surface-2);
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
  .gate-card { border-color: var(--warn); }
  .prod-banner {
    background: rgba(239, 68, 68, 0.16);
    border: 1px solid var(--danger);
    color: #fecaca;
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
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    padding: 10px 12px;
    border-radius: 8px;
    font-weight: 500;
  }
  .choice-btn.selected {
    border-color: var(--accent);
    background: rgba(14, 165, 233, 0.15);
  }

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
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 4px 10px;
    font-size: 0.8rem;
  }
  .chip-remove {
    background: transparent;
    color: var(--muted);
    padding: 0 4px;
    font-size: 0.9rem;
    line-height: 1;
  }
  .chip-remove:hover { color: var(--danger); }

  .spec-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .spec-item {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
  }
  .spec-item.active {
    border-color: var(--accent);
    background: rgba(14, 165, 233, 0.12);
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .spec-meta { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .spec-title { font-weight: 600; font-size: 0.86rem; word-break: break-word; }
  .spec-sub { font-size: 0.74rem; color: var(--muted); }
  .pill {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 0.69rem;
    font-weight: 700;
    text-transform: uppercase;
    margin-right: 5px;
  }
  .pill-active { background: var(--accent); color: #ffffff; }
  .pill-open { background: rgba(14, 165, 233, 0.2); color: #38bdf8; }
  .pill-completed, .pill-passed, .pill-covered { background: rgba(34, 197, 94, 0.2); color: #4ade80; }
  .pill-aborted, .pill-major, .pill-skipped, .pill-findings { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }
  .pill-failed, .pill-critical, .pill-error { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
  .pill-minor, .pill-pending, .pill-not-applicable, .pill-unavailable { background: rgba(148, 163, 184, 0.2); color: #cbd5e1; }
  .pill-running { background: rgba(14, 165, 233, 0.25); color: #7dd3fc; }
  .hidden { display: none !important; }
  .startup-overlay {
    position: fixed;
    inset: 0;
    background: rgba(15, 23, 42, 0.86);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 9999;
  }
  .startup-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 20px 28px;
    display: flex;
    align-items: center;
    gap: 14px;
    font-size: 0.95rem;
    color: var(--text);
  }
  .startup-spinner {
    width: 20px;
    height: 20px;
    border: 2.5px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: sfSpin 0.8s linear infinite;
  }
  @keyframes sfSpin { to { transform: rotate(360deg); } }
  .usage-bar {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 14px;
    margin-bottom: 12px;
    font-size: 0.82rem;
  }
  .usage-table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 0.78rem; }
  .usage-table th, .usage-table td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--border); }
  .cw-card { background: var(--surface-2); border: 1px solid var(--border); border-radius: 8px; padding: 12px; margin-bottom: 10px; }
  .cw-bar { display: flex; height: 14px; border-radius: 6px; overflow: hidden; background: var(--bg); margin: 8px 0; }
  .cw-seg-system { background: #38bdf8; }
  .cw-seg-tools { background: #a855f7; }
  .cw-seg-user { background: #22c55e; }
  .cw-seg-assistant { background: #f59e0b; }
  .cw-seg-toolResults { background: #ec4899; }
  .cw-legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 0.76rem; color: var(--muted); }
  `;
}
