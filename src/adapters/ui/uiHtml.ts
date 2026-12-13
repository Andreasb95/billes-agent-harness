export function getUiHtml(transport: 'http' | 'vscode'): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Salesforce SDD Agent Harness</title>
<style>
  :root {
    --bg: #0f172a;
    --surface: #1e293b;
    --surface-2: #273449;
    --border: #334155;
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #0ea5e9;
    --accent-hover: #0284c7;
    --success: #22c55e;
    --warn: #f59e0b;
    --danger: #ef4444;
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
    max-width: 1360px;
    margin: 0 auto;
    padding: 20px 20px 60px;
    display: grid;
    grid-template-columns: 310px minmax(0, 1fr);
    gap: 20px;
    align-items: start;
  }
  .sidebar {
    position: sticky;
    top: 20px;
    max-height: calc(100vh - 40px);
    overflow-y: auto;
  }
  .sidebar-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 12px;
  }
  .sidebar-header h2 { margin: 0; }
  .btn-sm { padding: 5px 10px; font-size: 0.78rem; }
  .project-bar {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
    margin-bottom: 16px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px 14px;
  }
  .project-bar input { flex: 1; min-width: 240px; padding: 7px 10px; font-size: 0.86rem; }
  .project-warn {
    width: 100%;
    font-size: 0.82rem;
    color: #fbbf24;
    margin-top: 2px;
  }
  .main-panel { min-width: 0; }
  @media (max-width: 960px) {
    .app-shell { grid-template-columns: 1fr; }
    .sidebar { position: static; max-height: none; }
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 20px;
  }
  .brand h1 {
    margin: 0;
    font-size: 1.45rem;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .brand p {
    margin: 4px 0 0;
    color: var(--muted);
    font-size: 0.9rem;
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
  .dot.running { background: var(--accent); box-shadow: 0 0 8px var(--accent); }
  .dot.waiting { background: var(--warn); box-shadow: 0 0 8px var(--warn); }
  .dot.done { background: var(--success); }
  .dot.error { background: var(--danger); }

  .stepper {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 8px;
    margin-bottom: 20px;
  }
  @media (max-width: 760px) {
    .stepper { grid-template-columns: repeat(2, 1fr); }
  }
  .step {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 8px;
    text-align: center;
    font-size: 0.78rem;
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
    padding: 20px;
    margin-bottom: 18px;
  }
  .card h2 {
    margin: 0 0 12px;
    font-size: 1.05rem;
  }
  label {
    display: block;
    font-size: 0.85rem;
    color: var(--muted);
    margin-bottom: 6px;
  }
  textarea, input[type="text"], select {
    width: 100%;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 0.95rem;
    font-family: inherit;
  }
  textarea { min-height: 92px; resize: vertical; }
  .row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-top: 12px;
  }
  @media (max-width: 640px) {
    .row { grid-template-columns: 1fr; }
  }
  .actions {
    display: flex;
    gap: 10px;
    margin-top: 16px;
    flex-wrap: wrap;
  }
  button {
    cursor: pointer;
    border: none;
    border-radius: 8px;
    padding: 10px 18px;
    font-size: 0.92rem;
    font-weight: 600;
    transition: background 0.15s ease, opacity 0.15s ease;
  }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-primary { background: var(--accent); color: #fff; }
  .btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
  .btn-success { background: var(--success); color: #052e16; }
  .btn-danger { background: var(--danger); color: #fff; }
  .btn-secondary { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); }

  .gate-card {
    border-color: var(--warn);
    background: rgba(245, 158, 11, 0.08);
  }
  .gate-minimized-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .gate-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(2, 6, 23, 0.78);
    backdrop-filter: blur(4px);
    z-index: 1000;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }
  .gate-modal {
    width: min(900px, 100%);
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    background: var(--surface);
    border: 1px solid var(--warn);
    border-radius: 12px;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
    overflow: hidden;
  }
  .gate-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 20px;
    background: rgba(245, 158, 11, 0.12);
    border-bottom: 1px solid var(--border);
  }
  .gate-modal-header h2 {
    margin: 0;
    color: #fde68a;
  }
  .gate-modal-body {
    padding: 16px 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    flex: 1;
    min-height: 0;
  }
  .gate-modal-body > p {
    margin: 0;
    color: var(--text);
    font-size: 0.94rem;
  }
  .gate-spec-preview {
    max-height: 44vh;
    min-height: 150px;
    flex-shrink: 0;
  }
  .gate-modal-footer {
    padding: 14px 20px;
    background: var(--bg);
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .gate-modal-footer .actions {
    margin-top: 0;
  }
  .choices {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 12px 0;
  }
  .choice-btn {
    text-align: left;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    padding: 10px 14px;
    font-weight: 500;
  }
  .choice-btn:hover { border-color: var(--accent); background: var(--surface-2); }
  .choice-btn.selected { border-color: var(--accent); background: rgba(14, 165, 233, 0.18); }

  .status-bar {
    font-size: 0.9rem;
    color: var(--accent);
    margin-bottom: 10px;
    min-height: 22px;
  }
  .feed {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 18px 20px;
    max-height: 480px;
    overflow-y: auto;
    font-size: 0.92rem;
    line-height: 1.6;
  }
  .feed h1, .feed h2, .feed h3 {
    margin: 16px 0 8px;
    color: #e0f2fe;
    line-height: 1.3;
  }
  .feed h1:first-child, .feed h2:first-child, .feed h3:first-child { margin-top: 0; }
  .feed h3 {
    font-size: 1.05rem;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--border);
  }
  .feed p { margin: 8px 0; }
  .feed ul { margin: 8px 0 12px; padding-left: 22px; }
  .feed li { margin: 4px 0; }
  .feed strong { color: #ffffff; font-weight: 600; }
  .feed code {
    background: var(--surface-2);
    color: #7dd3fc;
    padding: 2px 6px;
    border-radius: 5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.85em;
  }
  .feed pre {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 12px;
    overflow-x: auto;
    margin: 10px 0;
  }
  .feed pre code {
    background: transparent;
    padding: 0;
    color: var(--text);
  }
  .feed .empty-feed { color: var(--muted); font-style: italic; }
  .file-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .file-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 3px 10px;
    font-size: 0.78rem;
    color: #bae6fd;
  }
  .chip-remove {
    background: transparent;
    color: var(--muted);
    padding: 0 3px;
    font-size: 0.95rem;
    line-height: 1;
    border-radius: 50%;
  }
  .chip-remove:hover { color: #fca5a5; background: rgba(239, 68, 68, 0.2); }
  .spec-list { display: flex; flex-direction: column; gap: 10px; }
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
  .spec-item:hover { border-color: var(--accent); }
  .spec-item.active {
    border-color: var(--accent);
    background: rgba(14, 165, 233, 0.12);
    box-shadow: inset 3px 0 0 var(--accent);
  }
  .pill-active { background: var(--accent); color: #ffffff; }
  .spec-meta { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .spec-title { font-weight: 600; font-size: 0.88rem; word-break: break-word; }
  .spec-sub { font-size: 0.75rem; color: var(--muted); }
  .pill {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 0.72rem;
    font-weight: 700;
    text-transform: uppercase;
    margin-right: 6px;
  }
  .pill-open { background: rgba(14, 165, 233, 0.2); color: #38bdf8; }
  .pill-completed { background: rgba(34, 197, 94, 0.2); color: #4ade80; }
  .pill-aborted, .pill-failed { background: rgba(245, 158, 11, 0.2); color: #fbbf24; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="app-shell">
  <aside class="sidebar">
    <div class="card" id="historyCard">
      <div class="sidebar-header">
        <h2>Spec History</h2>
        <button id="newSpecBtn" class="btn-secondary btn-sm" type="button">+ New Spec</button>
      </div>
      <div id="specList" class="spec-list"><span class="empty-feed">No specs recorded yet.</span></div>
    </div>
  </aside>

  <main class="main-panel">
  <header>
    <div class="brand">
      <h1>Salesforce SDD Agent Harness</h1>
      <p id="workspaceLabel">Loading project context...</p>
    </div>
    <div class="badge">
      <span id="statusDot" class="dot"></span>
      <span id="statusBadge">Ready</span>
    </div>
  </header>

  <div class="project-bar" id="projectBar">
    <input id="workspacePathInput" type="text" placeholder="Path to your Salesforce DX project folder (containing sfdx-project.json)" />
    <button id="setWorkspaceBtn" class="btn-secondary btn-sm" type="button">Set Project</button>
    <button id="browseWorkspaceBtn" class="btn-primary btn-sm" type="button">Browse Folder...</button>
    <div id="projectWarning" class="project-warn hidden">No sfdx-project.json found in this folder. Select your Salesforce DX project folder above.</div>
  </div>

  <div class="stepper" id="stepper">
    <div class="step" data-idx="0"><div class="num">1</div><div>Business Dev</div></div>
    <div class="step" data-idx="1"><div class="num">2</div><div>Architect</div></div>
    <div class="step" data-idx="2"><div class="num">3</div><div>Sandbox Sync</div></div>
    <div class="step" data-idx="3"><div class="num">4</div><div>Developer</div></div>
    <div class="step" data-idx="4"><div class="num">5</div><div>Tester</div></div>
    <div class="step" data-idx="5"><div class="num">6</div><div>Reviewer</div></div>
    <div class="step" data-idx="6"><div class="num">7</div><div>Deploy</div></div>
  </div>

  <div class="card" id="startCard">
    <h2>1. Describe Your Feature</h2>
    <label for="featureInput">What do you want to build or change in Salesforce?</label>
    <textarea id="featureInput" placeholder="Example: When an Account's AnnualRevenue is updated to >= 1,000,000, automatically set Customer_Tier__c to Gold and notify the Account Owner."></textarea>
    <div class="row">
      <div>
        <label for="orgSelect">Development Sandbox (optional)</label>
        <select id="orgSelect">
          <option value="">Ask during pipeline / Offline mode</option>
        </select>
      </div>
      <div>
        <label for="branchSelect">Base Git Branch (optional)</label>
        <select id="branchSelect">
          <option value="">Ask during pipeline</option>
        </select>
      </div>
    </div>
    <div style="margin-top:12px;">
      <label for="contextFilesInput">Attach Reference Files (optional — e.g. CSV data, JSON, Markdown, TXT)</label>
      <input id="contextFilesInput" type="file" multiple accept=".csv,.json,.txt,.md,.xml,.tsv" />
      <div id="attachedFilesList" class="file-chips"></div>
    </div>
    <div class="actions">
      <button id="startBtn" class="btn-primary">Start SDD Pipeline</button>
    </div>
  </div>

  <div class="card gate-card hidden" id="gateMinimizedBar">
    <div class="gate-minimized-bar">
      <div>
        <strong id="gateMinimizedTitle">Action Required</strong>
        <span style="color:var(--muted);font-size:0.86rem;margin-left:8px;">Waiting for your review</span>
      </div>
      <button id="reopenGateBtn" class="btn-primary btn-sm" type="button">Open Review Window</button>
    </div>
  </div>

  <div class="gate-backdrop hidden" id="gateBackdrop" role="dialog" aria-modal="true" aria-labelledby="gateTitle">
    <div class="gate-modal">
      <div class="gate-modal-header">
        <h2 id="gateTitle">Action Required</h2>
        <button id="minimizeGateBtn" class="btn-secondary btn-sm" type="button">Minimize</button>
      </div>
      <div class="gate-modal-body">
        <p id="gateDescription"></p>
        <div id="gateSpecPreview" class="feed gate-spec-preview hidden"></div>
        <div id="gateChoices" class="choices hidden"></div>
        <div id="gateCustomWrap" class="hidden">
          <label for="gateCustomInput">Value</label>
          <input id="gateCustomInput" type="text" />
        </div>
      </div>
      <div class="gate-modal-footer">
        <div id="gateFeedbackWrap" class="hidden">
          <label for="gateFeedbackInput">Feedback (required only if requesting changes)</label>
          <textarea id="gateFeedbackInput" placeholder="Describe what should be changed, added, or clarified..."></textarea>
        </div>
        <div class="actions" id="gateActions"></div>
      </div>
    </div>
  </div>

  <div class="card">
    <h2>Live Progress &amp; Specification Feed</h2>
    <div class="status-bar" id="liveStatus">Waiting to start...</div>
    <div class="feed" id="feed"><span class="empty-feed">No output yet.</span></div>
  </div>
  </main>
</div>

<script>
(function() {
  const TRANSPORT = '${transport}';
  const vscodeApi = TRANSPORT === 'vscode' ? acquireVsCodeApi() : null;

  const featureInput = document.getElementById('featureInput');
  const contextFilesInput = document.getElementById('contextFilesInput');
  const attachedFilesList = document.getElementById('attachedFilesList');
  const specList = document.getElementById('specList');
  const orgSelect = document.getElementById('orgSelect');
  const branchSelect = document.getElementById('branchSelect');
  const startBtn = document.getElementById('startBtn');
  const newSpecBtn = document.getElementById('newSpecBtn');
  const statusDot = document.getElementById('statusDot');
  const statusBadge = document.getElementById('statusBadge');
  const workspaceLabel = document.getElementById('workspaceLabel');
  const projectBar = document.getElementById('projectBar');
  const workspacePathInput = document.getElementById('workspacePathInput');
  const setWorkspaceBtn = document.getElementById('setWorkspaceBtn');
  const browseWorkspaceBtn = document.getElementById('browseWorkspaceBtn');
  const projectWarning = document.getElementById('projectWarning');
  const liveStatus = document.getElementById('liveStatus');
  const feed = document.getElementById('feed');

  const gateBackdrop = document.getElementById('gateBackdrop');
  const gateMinimizedBar = document.getElementById('gateMinimizedBar');
  const gateMinimizedTitle = document.getElementById('gateMinimizedTitle');
  const minimizeGateBtn = document.getElementById('minimizeGateBtn');
  const reopenGateBtn = document.getElementById('reopenGateBtn');
  const gateTitle = document.getElementById('gateTitle');
  const gateDescription = document.getElementById('gateDescription');
  const gateSpecPreview = document.getElementById('gateSpecPreview');
  const gateChoices = document.getElementById('gateChoices');
  const gateCustomWrap = document.getElementById('gateCustomWrap');
  const gateCustomInput = document.getElementById('gateCustomInput');
  const gateFeedbackWrap = document.getElementById('gateFeedbackWrap');
  const gateFeedbackInput = document.getElementById('gateFeedbackInput');
  const gateActions = document.getElementById('gateActions');

  let currentStep = -1;
  let feedStarted = false;
  let rawFeed = '';
  let attachedFiles = [];
  let activeSpecId = null;
  let currentSpecs = [];

  function renderAttachedFiles() {
    attachedFilesList.innerHTML = '';
    attachedFiles.forEach((f, idx) => {
      const chip = document.createElement('span');
      chip.className = 'file-chip';

      const label = document.createElement('span');
      label.textContent = f.name + ' (' + f.content.length + ' chars)';

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'chip-remove';
      removeBtn.title = 'Remove ' + f.name;
      removeBtn.textContent = '×';
      removeBtn.onclick = () => {
        attachedFiles.splice(idx, 1);
        renderAttachedFiles();
      };

      chip.append(label, removeBtn);
      attachedFilesList.appendChild(chip);
    });
  }

  contextFilesInput.addEventListener('change', async () => {
    const files = Array.from(contextFilesInput.files || []);
    for (const f of files) {
      const content = await f.text();
      const existingIdx = attachedFiles.findIndex((item) => item.name === f.name);
      if (existingIdx !== -1) {
        attachedFiles[existingIdx] = { name: f.name, content };
      } else {
        attachedFiles.push({ name: f.name, content });
      }
    }
    contextFilesInput.value = '';
    renderAttachedFiles();
  });

  function renderSpecHistory(specs) {
    currentSpecs = specs || [];
    specList.innerHTML = '';
    if (currentSpecs.length === 0) {
      specList.innerHTML = '<span class="empty-feed">No specs recorded yet.</span>';
      return;
    }
    currentSpecs.forEach((s) => {
      const item = document.createElement('div');
      item.className = 'spec-item' + (s.id === activeSpecId ? ' active' : '');

      const meta = document.createElement('div');
      meta.className = 'spec-meta';

      const titleEl = document.createElement('div');
      titleEl.className = 'spec-title';
      const pill = document.createElement('span');
      pill.className = 'pill pill-' + s.status;
      pill.textContent = s.status;
      titleEl.appendChild(pill);
      if (s.id === activeSpecId) {
        const activePill = document.createElement('span');
        activePill.className = 'pill pill-active';
        activePill.textContent = 'Active';
        titleEl.appendChild(activePill);
      }
      titleEl.appendChild(document.createTextNode(s.featureTitle || s.id));

      const sub = document.createElement('div');
      sub.className = 'spec-sub';
      sub.textContent = 'Stage: ' + s.currentStage + (s.featureBranch ? ' | Branch: ' + s.featureBranch : '') + ' | Updated: ' + s.updatedAt.slice(0, 16).replace('T', ' ');

      meta.append(titleEl, sub);

      const btns = document.createElement('div');
      btns.style.display = 'flex';
      btns.style.gap = '6px';

      const viewBtn = document.createElement('button');
      viewBtn.className = 'btn-secondary';
      viewBtn.textContent = 'View';
      viewBtn.onclick = async () => {
        if (TRANSPORT === 'vscode') {
          sendToHost('view_spec', { specId: s.id });
        } else {
          const r = await fetch('/api/spec?id=' + encodeURIComponent(s.id));
          const data = await r.json();
          if (data.spec) handleEvent({ type: 'spec_loaded', spec: data.spec });
        }
      };
      btns.appendChild(viewBtn);

      if (s.status !== 'completed') {
        const resumeBtn = document.createElement('button');
        resumeBtn.className = 'btn-primary';
        resumeBtn.textContent = 'Resume';
        resumeBtn.onclick = () => {
          activeSpecId = s.id;
          renderSpecHistory(currentSpecs);
          sendToHost('start', {
            resumeSpecId: s.id,
            devOrg: orgSelect.value || undefined,
            baseBranch: branchSelect.value || undefined,
          });
        };
        btns.appendChild(resumeBtn);
      }

      item.append(meta, btns);
      specList.appendChild(item);
    });
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatInlineMarkdown(escapedLine) {
    return escapedLine
      .replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:var(--accent);text-decoration:underline;">$1</a>')
      .replace(/\\x60([^\\x60]+)\\x60/g, '<code>$1</code>')
      .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
  }

  function renderMarkdown(md) {
    const safe = escapeHtml(md);
    const lines = safe.split(/\\r?\\n/);
    const out = [];
    let inList = false;
    let inCode = false;
    let codeLines = [];

    const closeList = () => {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
    };

    for (const line of lines) {
      if (line.startsWith('\\x60\\x60\\x60')) {
        closeList();
        if (!inCode) {
          inCode = true;
          codeLines = [];
        } else {
          out.push('<pre><code>' + codeLines.join('\\n') + '</code></pre>');
          inCode = false;
        }
        continue;
      }

      if (inCode) {
        codeLines.push(line);
        continue;
      }

      const h3 = line.match(/^###\\s+(.*)$/);
      const h2 = line.match(/^##\\s+(.*)$/);
      const h1 = line.match(/^#\\s+(.*)$/);
      const li = line.match(/^\\s*[-*]\\s+(.*)$/);

      if (h3) {
        closeList();
        out.push('<h3>' + formatInlineMarkdown(h3[1]) + '</h3>');
      } else if (h2) {
        closeList();
        out.push('<h2>' + formatInlineMarkdown(h2[1]) + '</h2>');
      } else if (h1) {
        closeList();
        out.push('<h1>' + formatInlineMarkdown(h1[1]) + '</h1>');
      } else if (li) {
        if (!inList) {
          out.push('<ul>');
          inList = true;
        }
        out.push('<li>' + formatInlineMarkdown(li[1]) + '</li>');
      } else if (line.trim() === '') {
        closeList();
      } else {
        closeList();
        out.push('<p>' + formatInlineMarkdown(line) + '</p>');
      }
    }

    closeList();
    if (inCode) {
      out.push('<pre><code>' + codeLines.join('\\n') + '</code></pre>');
    }
    return out.join('');
  }

  function setBadge(state, text) {
    statusDot.className = 'dot ' + state;
    statusBadge.textContent = text;
  }

  function updateStepper(idx) {
    if (idx < 0) return;
    currentStep = Math.max(currentStep, idx);
    document.querySelectorAll('.step').forEach((el) => {
      const i = Number(el.dataset.idx);
      el.classList.remove('active', 'done');
      if (i < idx) el.classList.add('done');
      else if (i === idx) el.classList.add('active');
    });
  }

  function appendFeed(text) {
    if (!feedStarted) {
      rawFeed = '';
      feedStarted = true;
    }
    rawFeed += text;
    feed.innerHTML = renderMarkdown(rawFeed);
    feed.scrollTop = feed.scrollHeight;
  }

  async function sendToHost(action, payload) {
    if (TRANSPORT === 'vscode') {
      vscodeApi.postMessage({ action, ...payload });
      return;
    }
    await fetch('/api/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  function showGate(ev) {
    setBadge('waiting', 'Waiting for your input');
    gateTitle.textContent = ev.title;
    gateMinimizedTitle.textContent = ev.title;
    gateDescription.textContent = ev.description;
    gateChoices.innerHTML = '';
    gateActions.innerHTML = '';
    gateCustomWrap.classList.add('hidden');
    gateFeedbackWrap.classList.add('hidden');
    gateChoices.classList.add('hidden');

    if ((ev.kind === 'review' || ev.kind === 'approval') && rawFeed.trim().length > 0) {
      gateSpecPreview.innerHTML = renderMarkdown(rawFeed);
      gateSpecPreview.classList.remove('hidden');
      const headings = gateSpecPreview.querySelectorAll('h3');
      if (headings.length > 0) {
        headings[headings.length - 1].scrollIntoView({ block: 'start' });
      } else {
        gateSpecPreview.scrollTop = gateSpecPreview.scrollHeight;
      }
    } else {
      gateSpecPreview.innerHTML = '';
      gateSpecPreview.classList.add('hidden');
    }

    if (ev.kind === 'approval') {
      const approveBtn = document.createElement('button');
      approveBtn.className = 'btn-success';
      approveBtn.textContent = 'Approve & Continue';
      approveBtn.onclick = () => sendToHost('gate', { gateId: ev.gateId, value: true });

      const rejectBtn = document.createElement('button');
      rejectBtn.className = 'btn-danger';
      rejectBtn.textContent = 'Cancel';
      rejectBtn.onclick = () => sendToHost('gate', { gateId: ev.gateId, value: false });

      gateActions.append(approveBtn, rejectBtn);
    } else if (ev.kind === 'review') {
      gateFeedbackWrap.classList.remove('hidden');
      gateFeedbackInput.value = '';

      const approveBtn = document.createElement('button');
      approveBtn.className = 'btn-success';
      approveBtn.textContent = 'Approve & Continue';
      approveBtn.onclick = () => sendToHost('gate', { gateId: ev.gateId, value: { action: 'approve' } });

      const reviseBtn = document.createElement('button');
      reviseBtn.className = 'btn-primary';
      reviseBtn.textContent = 'Request Changes (Send Feedback)';
      reviseBtn.onclick = () => {
        const feedback = gateFeedbackInput.value.trim();
        if (!feedback) {
          gateFeedbackInput.focus();
          alert('Please enter feedback describing what should be revised.');
          return;
        }
        sendToHost('gate', { gateId: ev.gateId, value: { action: 'revise', feedback } });
      };

      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'btn-danger';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.onclick = () => sendToHost('gate', { gateId: ev.gateId, value: { action: 'cancel' } });

      gateActions.append(approveBtn, reviseBtn, cancelBtn);
    } else {
      let selected = ev.defaultValue || '';
      const choices = ev.choices || [];
      if (choices.length > 0) {
        gateChoices.classList.remove('hidden');
        choices.forEach((c) => {
          const btn = document.createElement('button');
          btn.className = 'choice-btn' + (c === selected ? ' selected' : '');
          btn.textContent = c;
          btn.onclick = () => {
            selected = c;
            gateCustomInput.value = c;
            gateChoices.querySelectorAll('.choice-btn').forEach((b) => b.classList.remove('selected'));
            btn.classList.add('selected');
          };
          gateChoices.appendChild(btn);
        });
      }

      if (choices.length === 0 || ev.allowCustom) {
        gateCustomWrap.classList.remove('hidden');
        gateCustomInput.value = selected;
      }

      const submitBtn = document.createElement('button');
      submitBtn.className = 'btn-primary';
      submitBtn.textContent = 'Confirm Selection';
      submitBtn.onclick = () => {
        const val = !gateCustomWrap.classList.contains('hidden') && gateCustomInput.value.trim()
          ? gateCustomInput.value.trim()
          : selected;
        sendToHost('gate', { gateId: ev.gateId, value: val });
      };
      gateActions.appendChild(submitBtn);
    }

    gateMinimizedBar.classList.add('hidden');
    gateBackdrop.classList.remove('hidden');
  }

  minimizeGateBtn.addEventListener('click', () => {
    gateBackdrop.classList.add('hidden');
    gateMinimizedBar.classList.remove('hidden');
  });

  reopenGateBtn.addEventListener('click', () => {
    gateMinimizedBar.classList.add('hidden');
    gateBackdrop.classList.remove('hidden');
  });

  function handleEvent(ev) {
    switch (ev.type) {
      case 'context':
        workspaceLabel.textContent = 'Project: ' + (ev.workspaceRoot || 'No folder');
        workspacePathInput.value = ev.workspaceRoot || '';
        if (ev.isSalesforceProject === false) {
          projectWarning.classList.remove('hidden');
        } else {
          projectWarning.classList.add('hidden');
        }
        orgSelect.innerHTML = '<option value="">Ask during pipeline / Offline mode</option>';
        (ev.orgs || []).forEach((o) => {
          const opt = document.createElement('option');
          opt.value = o.alias || o.username;
          opt.textContent = o.alias ? o.alias + ' (' + o.type + ')' : o.username;
          orgSelect.appendChild(opt);
        });
        branchSelect.innerHTML = '<option value="">Ask during pipeline</option>';
        (ev.branches || []).forEach((b) => {
          const opt = document.createElement('option');
          opt.value = b;
          opt.textContent = b;
          if (b === ev.currentBranch) opt.selected = true;
          branchSelect.appendChild(opt);
        });
        activeSpecId = null;
        renderSpecHistory(ev.specs || []);
        break;
      case 'specs_updated':
        renderSpecHistory(ev.specs || []);
        break;
      case 'spec_loaded':
        if (ev.spec) {
          activeSpecId = ev.spec.id;
          renderSpecHistory(currentSpecs);
          feedStarted = true;
          rawFeed = ev.spec.transcript || ('### ' + ev.spec.featureTitle + '\\n\\n' + ev.spec.featureRequest);
          feed.innerHTML = renderMarkdown(rawFeed);
          liveStatus.textContent = 'Viewing spec: ' + ev.spec.featureTitle + ' (' + ev.spec.status + ')';
        }
        break;
      case 'run_started':
        if (ev.resumeSpecId) {
          activeSpecId = ev.resumeSpecId;
          renderSpecHistory(currentSpecs);
        }
        startBtn.disabled = true;
        feedStarted = false;
        rawFeed = '';
        feed.innerHTML = '<span class="empty-feed">Starting pipeline...</span>';
        setBadge('running', 'Running');
        break;
      case 'status':
        setBadge('running', 'Running');
        liveStatus.textContent = ev.message;
        updateStepper(ev.stageIndex);
        break;
      case 'markdown':
        appendFeed(ev.chunk);
        break;
      case 'gate_request':
        showGate(ev);
        break;
      case 'gate_resolved':
        gateBackdrop.classList.add('hidden');
        gateMinimizedBar.classList.add('hidden');
        setBadge('running', 'Running');
        break;
      case 'run_finished':
        gateBackdrop.classList.add('hidden');
        gateMinimizedBar.classList.add('hidden');
        startBtn.disabled = false;
        if (ev.success) {
          setBadge('done', 'Completed');
          liveStatus.textContent = 'Pipeline completed.';
          document.querySelectorAll('.step').forEach((el) => {
            if (el.classList.contains('active')) {
              el.classList.remove('active');
              el.classList.add('done');
            }
          });
        } else {
          setBadge('error', 'Failed');
          liveStatus.textContent = 'Error: ' + (ev.error || 'Unknown error');
          appendFeed('\\n\\n[Error] ' + (ev.error || 'Unknown error') + '\\n');
        }
        break;
    }
  }

  if (TRANSPORT === 'vscode') {
    projectBar.classList.add('hidden');
  } else {
    setWorkspaceBtn.onclick = async () => {
      const target = workspacePathInput.value.trim();
      if (!target) return;
      const r = await fetch('/api/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceRoot: target }),
      });
      const data = await r.json();
      if (!r.ok) {
        alert(data.error || 'Failed to switch project folder.');
        return;
      }
      handleEvent({ type: 'context', ...data });
    };

    browseWorkspaceBtn.onclick = async () => {
      browseWorkspaceBtn.disabled = true;
      browseWorkspaceBtn.textContent = 'Opening...';
      try {
        const r = await fetch('/api/browse-folder', { method: 'POST' });
        const data = await r.json();
        if (!r.ok) {
          alert(data.error || 'Failed to browse folder.');
          return;
        }
        if (!data.cancelled) {
          handleEvent({ type: 'context', ...data });
        }
      } finally {
        browseWorkspaceBtn.disabled = false;
        browseWorkspaceBtn.textContent = 'Browse Folder...';
      }
    };
  }

  newSpecBtn.onclick = () => {
    activeSpecId = null;
    renderSpecHistory(currentSpecs);
    feedStarted = false;
    rawFeed = '';
    feed.innerHTML = '<span class="empty-feed">No output yet.</span>';
    liveStatus.textContent = 'Ready for a new spec.';
    setBadge('', 'Ready');
    document.querySelectorAll('.step').forEach((el) => el.classList.remove('active', 'done'));
    featureInput.focus();
  };

  startBtn.onclick = () => {
    const featureRequest = featureInput.value.trim();
    if (!featureRequest) {
      alert('Please describe the Salesforce feature first.');
      return;
    }
    sendToHost('start', {
      featureRequest,
      attachedFiles,
      devOrg: orgSelect.value || undefined,
      baseBranch: branchSelect.value || undefined,
    });
  };

  if (TRANSPORT === 'vscode') {
    window.addEventListener('message', (msg) => handleEvent(msg.data));
    sendToHost('ready', {});
  } else {
    fetch('/api/context').then((r) => r.json()).then((ctx) => handleEvent({ type: 'context', ...ctx }));
    const es = new EventSource('/api/events');
    es.onmessage = (m) => handleEvent(JSON.parse(m.data));
  }
})();
</script>
</body>
</html>`;
}
