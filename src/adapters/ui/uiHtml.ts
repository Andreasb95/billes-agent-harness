import { getAppScript } from './client/appScript';
import { getMarkdownScript } from './client/markdown';
import { getUiStyles } from './client/styles';

export function getUiHtml(transport: 'http' | 'vscode', initialTheme?: 'light' | 'dark'): string {
  const serverThemeLiteral = initialTheme === 'light' || initialTheme === 'dark' ? JSON.stringify(initialTheme) : 'null';
  return `<!DOCTYPE html>
<html lang="en"${initialTheme ? ` data-theme="${initialTheme}"` : ''}>
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Billes Agent Harness</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230176d3'/%3E%3Cpath d='M9 17l4 4 10-10' stroke='white' stroke-width='3' fill='none' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E" />
<div id="toastContainer" class="toast-container" aria-live="polite"></div>

<script>
(function() {
  try {
    var serverTheme = ${serverThemeLiteral};
    var t = (serverTheme === 'light' || serverTheme === 'dark') ? serverTheme : localStorage.getItem('sf-sdd-theme');
    if (t !== 'light' && t !== 'dark') {
      t = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
</script>
<style>${getUiStyles()}</style>
</head>
<body>
<div id="startupOverlay" class="startup-overlay">
  <div class="startup-card">
    <div class="startup-spinner"></div>
    <div>Initializing Salesforce SDD Harness...</div>
  </div>
</div>

<div id="sidebarBackdrop" class="sidebar-backdrop"></div>

<div class="app-shell">
  <aside class="sidebar" id="appSidebar" aria-label="Primary Navigation">
    <div class="sidebar-top">
      <div class="sidebar-brand-row">
        <div class="sidebar-brand">
          <div class="brand-logo" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>
          </div>
          <div class="brand-text">
            <span class="brand-name">Billes Agent Harness</span>
            <span class="brand-sub">Multi-Agent Salesforce</span>
          </div>
        </div>
        <button id="collapseSidebarBtn" class="icon-btn sidebar-collapse-btn" type="button" title="Collapse sidebar" aria-label="Collapse sidebar">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>
        </button>
      </div>

      <button id="newFlowNavBtn" class="btn-new-flow" type="button" title="Start a new flow">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
        <span class="btn-new-flow-label">New Flow</span>
      </button>
    </div>

    <nav class="sidebar-nav">
      <div class="nav-group">
        <div class="nav-group-label">Workflow</div>
        <button type="button" class="nav-item active" data-nav="launcher" title="Start Flow">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
          <span class="nav-label">Start Flow</span>
        </button>
        <button type="button" class="nav-item" data-nav="run" title="Active Run">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg>
          <span class="nav-label">Active Run</span>
        </button>
        <button type="button" class="nav-item" data-nav="history" title="Spec History">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>
          <span class="nav-label">Spec History</span>
          <span id="navCountSpecs" class="nav-badge">0</span>
        </button>
      </div>

      <div class="nav-group">
        <div class="nav-group-label">Quality &amp; Learning</div>
        <button type="button" class="nav-item" data-nav="improvements" title="Improvements">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a7 7 0 0 0-7 7c0 2.38 1.19 4.47 3 5.74V17a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.26c1.81-1.27 3-3.36 3-5.74a7 7 0 0 0-7-7z"/><line x1="9" x2="15" y1="21" y2="21"/></svg>
          <span class="nav-label">Improvements</span>
          <span id="navCountImprovements" class="nav-badge hidden">0</span>
        </button>
        <button type="button" class="nav-item" data-nav="evals" title="Evals &amp; Benchmarks">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="18" x2="18" y1="20" y2="10"/><line x1="12" x2="12" y1="20" y2="4"/><line x1="6" x2="6" y1="20" y2="14"/></svg>
          <span class="nav-label">Evals &amp; Benchmarks</span>
        </button>
      </div>

      <div class="nav-group">
        <div class="nav-group-label">Configuration</div>
        <button type="button" class="nav-item" data-nav="sandboxes" title="Sandboxes">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" x2="12" y1="22.08" y2="12"/></svg>
          <span class="nav-label">Sandboxes</span>
          <span id="navSandboxModeBadge" class="nav-badge">Copilot</span>
        </button>
      </div>
    </nav>

    <div class="sidebar-footer">
      <div class="sidebar-status-row" title="System status">
        <span id="sidebarStatusDot" class="dot"></span>
        <span class="sidebar-footer-text" id="sidebarSystemStatus">System Ready</span>
      </div>
      <button id="settingsBtn" class="sidebar-footer-btn" type="button" title="Settings">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span class="sidebar-footer-text">Settings</span>
      </button>
      <button id="themeToggleBtn" class="sidebar-footer-btn" type="button" title="Toggle Light/Dark theme" aria-label="Toggle Light/Dark theme">
        <svg id="themeIconSun" class="hidden" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>
        <svg id="themeIconMoon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
        <span class="sidebar-footer-text" id="themeToggleLabel">Light Mode</span>
      </button>
    </div>
  </aside>

  <div class="main-wrapper">
    <header class="topbar">
      <div class="topbar-left">
        <button id="mobileMenuBtn" class="icon-btn mobile-menu-btn" type="button" aria-label="Open menu">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" x2="21" y1="6" y2="6"/><line x1="3" x2="21" y1="12" y2="12"/><line x1="3" x2="21" y1="18" y2="18"/></svg>
        </button>
        <div class="topbar-breadcrumb">
          <div class="topbar-title-row">
            <h1 class="topbar-title" id="pageTitle">Start Flow</h1>
            <span id="activeFlowPill" class="pill pill-open">SDD Flow</span>
          </div>
          <button type="button" id="workspaceToggleBtn" class="workspace-switcher-btn" title="Switch Salesforce DX workspace folder">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
            <span class="topbar-sub" id="workspaceLabel">Loading project context...</span>
            <span class="workspace-switch-hint">Switch</span>
          </button>
        </div>
      </div>

      <div class="header-actions">
        <button id="refreshContextBtn" class="btn-secondary btn-sm" type="button" title="Refresh workspace context">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
          <span>Refresh</span>
        </button>
        <button id="stopBtn" class="btn-danger btn-sm hidden" type="button">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>
          <span>Stop Workflow</span>
        </button>
        <div class="badge">
          <span id="statusDot" class="dot"></span>
          <span id="statusBadge">Ready</span>
        </div>
      </div>
    </header>

    <main class="main-content">
      <div class="project-bar hidden" id="projectBar">
        <input id="workspacePathInput" type="text" placeholder="Path to your Salesforce DX project folder (containing sfdx-project.json)" />
        <button id="setWorkspaceBtn" class="btn-secondary btn-sm" type="button">Set Project</button>
        <button id="browseWorkspaceBtn" class="btn-primary btn-sm" type="button">Browse Folder...</button>
        <div id="projectWarning" class="project-warn hidden">No sfdx-project.json found in this folder. Select your Salesforce DX project folder above.</div>
      </div>

      <div class="card gate-card hidden" id="gateMinimizedBar">
        <div class="gate-minimized-bar">
          <div>
            <strong id="gateMinimizedTitle">Action Required</strong>
            <span style="color:var(--text-muted);font-size:0.86rem;margin-left:8px;">Waiting for your review</span>
          </div>
          <button id="reopenGateBtn" class="btn-primary btn-sm" type="button">Open Review Window</button>
        </div>
      </div>

      <!-- VIEW 1: START FLOW LAUNCHER -->
      <section id="view-launcher" class="view-section active">
        <div class="launcher-header">
          <h2>Start a New Flow</h2>
          <p>Choose the workflow that best fits your task, configure options, and launch directly.</p>
        </div>

        <div class="flow-cards-grid" id="flowCardsGrid">
          <button type="button" class="flow-mode-card active" data-flow-mode="sdd">
            <div class="flow-card-top">
              <div class="flow-card-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/></svg>
              </div>
              <span class="pill pill-completed">Live</span>
            </div>
            <div>
              <h3 class="flow-card-title">SDD Flow</h3>
              <p class="flow-card-sub">Spec-Driven Development</p>
            </div>
            <ul class="flow-card-points">
              <li>Structured spec, architecture plan &amp; branch</li>
              <li>Parallel Developer &amp; Tester Swarm</li>
              <li>Critical Review &amp; approved deploy</li>
            </ul>
          </button>

          <button type="button" class="flow-mode-card" data-flow-mode="system-design">
            <div class="flow-card-top">
              <div class="flow-card-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></svg>
              </div>
              <span class="pill pill-completed">Live</span>
            </div>
            <div>
              <h3 class="flow-card-title">System Design</h3>
              <p class="flow-card-sub">Architect Sparring</p>
            </div>
            <ul class="flow-card-points">
              <li>Interactive architecture &amp; data model review</li>
              <li>Interface &amp; trade-off evaluation</li>
              <li>No code changes before design sign-off</li>
            </ul>
          </button>

          <button type="button" class="flow-mode-card" data-flow-mode="build-on-the-go">
            <div class="flow-card-top">
              <div class="flow-card-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
              </div>
              <span class="pill pill-completed">Live</span>
            </div>
            <div>
              <h3 class="flow-card-title">Build on the Go</h3>
              <p class="flow-card-sub">Prototyping</p>
            </div>
            <ul class="flow-card-points">
              <li>Fast, iterative exploration &amp; prototypes</li>
              <li>Minimal upfront specification</li>
              <li>Ideal for experiments &amp; PoCs</li>
            </ul>
          </button>
        </div>

        <div class="card" id="startCard">
          <div class="card-header-row">
            <h2 id="startCardTitle">SDD Flow — Configuration</h2>
            <span id="startCardModeTag" class="pill pill-open">POST /api/start</span>
          </div>

          <div id="flowStubBanner" class="flow-stub-banner hidden">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:1px;"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>
            <div id="flowStubBannerText"></div>
          </div>

          <label for="featureInput" id="featureInputLabel">What would you like to build or change in Salesforce?</label>
          <textarea id="featureInput" placeholder="Example: When an Account's AnnualRevenue is updated to >= 1,000,000, automatically set Customer_Tier__c to Gold and notify the Account Owner."></textarea>

          <div class="row" id="flowOrgBranchRow">
            <div>
              <label for="orgSelect">Development Sandbox (optional)</label>
              <select id="orgSelect">
                <option value="">Ask during workflow / Offline mode</option>
              </select>
              <div id="orgPills" class="org-pills"></div>
            </div>
            <div>
              <label for="branchSelect">Base Git Branch (optional)</label>
              <select id="branchSelect">
                <option value="">Ask during workflow</option>
              </select>
            </div>
          </div>

          <div style="margin-top:12px;">
            <label for="contextFilesInput">Attach Reference Files (drag &amp; drop or browse — CSV, JSON, MD, TXT, XML)</label>
            <div id="dropZone" class="drop-zone">
              <input id="contextFilesInput" type="file" multiple accept=".csv,.json,.txt,.md,.xml,.tsv" />
              <div id="attachedFilesList" class="file-chips"></div>
            </div>
          </div>

          <div class="actions">
            <button id="startBtn" class="btn-primary" type="button">Start SDD Flow</button>
            <div style="display:inline-flex;align-items:center;gap:6px;">
              <label for="quickAgentSelect" style="margin:0;font-size:0.8rem;">Agent:</label>
              <select id="quickAgentSelect" style="width:auto;padding:6px 10px;font-size:0.82rem;">
                <option value="">Auto (Optional)</option>
                <option value="business-developer">Business Developer</option>
                <option value="architect">Solution Architect</option>
                <option value="developer">Developer</option>
                <option value="tester">Tester</option>
                <option value="reviewer">Critical Reviewer</option>
                <option value="deploy-manager">Deploy Manager</option>
              </select>
            </div>
            <div style="display:inline-flex;align-items:center;gap:6px;">
              <label for="quickModelSelect" style="margin:0;font-size:0.8rem;">Model:</label>
              <select id="quickModelSelect" style="width:auto;padding:6px 10px;font-size:0.82rem;">
                <option value="">Default (Tier Routing)</option>
              </select>
            </div>
            <button id="activeProviderPill" type="button" class="btn-secondary btn-sm" title="Provider is configured in Settings">
              Provider: <strong id="activeProviderLabel">GitHub Copilot</strong>
            </button>
            <label id="skipTestsWrap" class="checkbox-inline" style="margin:0;display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input id="skipTestsCheckbox" type="checkbox" style="width:auto;" />
              <span>Skip Tests (<code>--skip-tests</code>)</span>
            </label>
          </div>
        </div>
      </section>

      <!-- VIEW 2: SPEC HISTORY -->
      <section id="view-history" class="view-section">
        <div class="card" id="historyCard">
          <div class="card-header-row">
            <h2>Spec History</h2>
            <button id="newSpecBtn" class="btn-primary btn-sm" type="button">+ New Spec</button>
          </div>
          <div class="spec-controls-row">
            <input id="specSearchInput" type="text" placeholder="Search specs by title or ID..." />
            <select id="specStatusFilter">
              <option value="all">All statuses</option>
              <option value="open">Open</option>
              <option value="completed">Done</option>
              <option value="aborted">Aborted</option>
              <option value="failed">Failed</option>
            </select>
          </div>
          <div id="specList" class="spec-list"><span class="empty-feed">No specs recorded yet.</span></div>
        </div>
      </section>

      <!-- VIEW 3: ACTIVE RUN & INSPECTION -->
      <section id="view-run" class="view-section">
        <div class="stepper" id="stepper">
          <div class="step" data-idx="0"><div class="num">1</div><div>Business Dev</div></div>
          <div class="step" data-idx="1"><div class="num">2</div><div>Architect</div></div>
          <div class="step" data-idx="2"><div class="num">3</div><div>Sandbox Sync</div></div>
          <div class="step" data-idx="3"><div class="num">4</div><div>Developer</div></div>
          <div class="step" data-idx="4"><div class="num">5</div><div>Tester</div></div>
          <div class="step" data-idx="5"><div class="num">6</div><div>Reviewer</div></div>
          <div class="step" data-idx="6"><div class="num">7</div><div>Deploy</div></div>
        </div>

        <div class="card">
          <div class="status-bar">
            <span id="liveStatus">Waiting to start...</span>
            <span id="cycleBadge" class="pill pill-open hidden">Cycle 1/3</span>
          </div>
          <div id="usageBar" class="usage-bar hidden"></div>

          <div class="tabs-bar">
            <button type="button" class="tab-btn active" data-tab="feed">Live Feed</button>
            <button type="button" class="tab-btn" data-tab="tools">Tools &amp; Skills <span id="tabCountTools" class="tab-count">0</span></button>
            <button type="button" class="tab-btn" data-tab="overview">Overview &amp; Spec</button>
            <button type="button" class="tab-btn" data-tab="dag">Swarm &amp; DAG <span id="tabCountDag" class="tab-count">0</span></button>
            <button type="button" class="tab-btn" data-tab="tests">Tests &amp; Coverage <span id="tabCountTests" class="tab-count">0</span></button>
            <button type="button" class="tab-btn" data-tab="review">Review &amp; Quality <span id="tabCountReview" class="tab-count">0</span></button>
            <button type="button" class="tab-btn" data-tab="context">Context Window <span id="tabCountContext" class="tab-count">0</span></button>
            <button type="button" class="tab-btn" data-tab="evals">Evals &amp; Benchmarks <span id="tabCountEvals" class="tab-count">6</span></button>
          </div>

          <div id="tab-feed" class="tab-panel active">
            <div class="feed-split-grid" id="feedSplitGrid">
              <div class="feed-split-col">
                <div class="live-feed-toolbar">
                  <div class="live-feed-toolbar-left">
                    <span class="live-pulse-label"><span id="liveStreamDot" class="dot"></span> Live Agent Stream</span>
                    <span id="liveActivityCount" class="tab-count">0</span>
                    <div class="feed-kind-pills" id="feedKindPills" role="group" aria-label="Filter by event kind">
                      <button type="button" class="kind-pill active" data-kind="all">All</button>
                      <button type="button" class="kind-pill" data-kind="milestones">Milestones</button>
                      <button type="button" class="kind-pill" data-kind="tools">Tools</button>
                      <button type="button" class="kind-pill" data-kind="errors">Errors <span id="feedErrorCount" class="kind-err-badge hidden">0</span></button>
                    </div>
                  </div>
                  <div class="live-feed-toolbar-right">
                    <input id="feedSearchInput" class="feed-search-input" type="search" placeholder="Filter file, tool, pkg..." />
                    <select id="feedRoleFilter" class="feed-role-select">
                      <option value="all">All agents</option>
                      <option value="orchestrator">Orchestrator</option>
                      <option value="business-developer">Business Dev</option>
                      <option value="architect">Architect</option>
                      <option value="developer">Developer</option>
                      <option value="tester">Tester</option>
                      <option value="reviewer">Reviewer</option>
                      <option value="deploy-manager">Deploy Manager</option>
                    </select>
                    <button id="toggleExpandToolsBtn" class="btn-secondary btn-xs" type="button" title="Expand or collapse grouped tool bursts">Expand tools</button>
                    <label class="feed-autoscroll-label">
                      <input id="feedAutoScroll" type="checkbox" checked />
                      <span>Auto-scroll</span>
                    </label>
                  </div>
                </div>
                <div id="activeNowStrip" class="active-now-strip hidden"></div>
                <div class="activity-stream-wrap">
                  <div id="liveActivityStream" class="activity-stream">
                    <div class="empty-state-box">
                      <div class="empty-state-title">Waiting for Agent Activity</div>
                      <div class="empty-state-desc">Stage transitions, Swarm packages, and tool calls will stream here in real time once you start a flow.</div>
                    </div>
                  </div>
                  <button id="jumpLatestBtn" class="jump-latest-btn hidden" type="button">&#8595; Jump to latest <span id="jumpLatestCount"></span></button>
                </div>
              </div>
              <div class="feed-split-col">
                <div class="live-transcript-header">
                  <span>Output &amp; Transcript (Markdown)</span>
                  <div class="live-transcript-actions">
                    <button id="copyTranscriptBtn" class="btn-secondary btn-xs" type="button" title="Copy transcript Markdown">Copy</button>
                    <button id="scrollTranscriptBtn" class="btn-secondary btn-xs" type="button" title="Scroll to bottom">&#8595; Latest</button>
                    <button id="toggleSplitLayoutBtn" class="btn-secondary btn-xs" type="button" title="Toggle stream/transcript layout">Focus</button>
                  </div>
                </div>
                <div class="feed" id="feed"><span class="empty-feed">No output yet.</span></div>
              </div>
            </div>
          </div>
          <div id="tab-tools" class="tab-panel"><div id="toolsPanel"><span class="empty-feed">Role cards, loaded Salesforce skills, and tool calls will appear here during execution.</span></div></div>
          <div id="tab-overview" class="tab-panel"><div id="overviewPanel"><span class="empty-feed">No spec active yet.</span></div></div>
          <div id="tab-dag" class="tab-panel"><div id="dagPanel"><span class="empty-feed">No SwarmPlan yet.</span></div></div>
          <div id="tab-tests" class="tab-panel"><div id="testsPanel"><span class="empty-feed">No Tester reports yet.</span></div></div>
          <div id="tab-review" class="tab-panel"><div id="reviewPanel"><span class="empty-feed">No Code Review yet.</span></div></div>
          <div id="tab-context" class="tab-panel"><div id="contextPanel"><span class="empty-feed">No context window metrics yet.</span></div></div>
          <div id="tab-evals" class="tab-panel"><div id="evalsPanel"><span class="empty-feed">Loading Salesforce benchmark scenarios...</span></div></div>
        </div>
      </section>

      <!-- VIEW 4: SANDBOX SETTINGS -->
      <section id="view-sandboxes" class="view-section">
        <div class="launcher-header">
          <h2>Agent Sandbox Settings</h2>
          <p>Choose how agents are isolated during execution — via Copilot SDK's built-in OS sandbox or an isolated Docker container.</p>
        </div>

        <div class="flow-cards-grid" id="sandboxModeCards">
          <button type="button" class="flow-mode-card active" data-sandbox-mode="copilot">
            <div class="flow-card-top">
              <div class="flow-card-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              </div>
              <span class="pill pill-completed">Default</span>
            </div>
            <div>
              <h3 class="flow-card-title">Copilot SDK Sandbox</h3>
              <p class="flow-card-sub">Built-in OS isolation</p>
            </div>
            <ul class="flow-card-points">
              <li>Built into <code>@github/copilot-sdk</code></li>
              <li>Controls filesystem paths &amp; network hosts</li>
              <li>Confines MCP, LSP &amp; extension processes</li>
            </ul>
          </button>

          <button type="button" class="flow-mode-card" data-sandbox-mode="docker">
            <div class="flow-card-top">
              <div class="flow-card-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" x2="12" y1="22.08" y2="12"/></svg>
              </div>
              <span class="pill pill-open">Container</span>
            </div>
            <div>
              <h3 class="flow-card-title">Docker Container</h3>
              <p class="flow-card-sub">Full container isolation</p>
            </div>
            <ul class="flow-card-points">
              <li>Runs inside an isolated Docker image</li>
              <li>Configure network, CPU &amp; RAM limits</li>
              <li>Mount workspace as <code>rw</code> or <code>ro</code></li>
            </ul>
          </button>

          <button type="button" class="flow-mode-card" data-sandbox-mode="none">
            <div class="flow-card-top">
              <div class="flow-card-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="4.93" x2="19.07" y1="4.93" y2="19.07"/></svg>
              </div>
              <span class="pill pill-minor">Disabled</span>
            </div>
            <div>
              <h3 class="flow-card-title">No OS/Container Sandbox</h3>
              <p class="flow-card-sub">Harness file-scoping only</p>
            </div>
            <ul class="flow-card-points">
              <li>Uses <code>allowedFiles</code> guards only</li>
              <li>No additional OS or container isolation</li>
              <li>For trusted local environments only</li>
            </ul>
          </button>
        </div>

        <div class="card" id="sandboxConfigCard">
          <div class="card-header-row">
            <h2 id="sandboxConfigTitle">Copilot SDK Sandbox — Configuration</h2>
            <span id="sandboxSaveStatus" class="pill pill-minor hidden"></span>
          </div>

          <div id="sandboxCopilotFields">
            <div class="row" style="margin-top:0;">
              <div style="display:flex;flex-direction:column;gap:8px;">
                <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                  <input id="sbPageCwdCheckbox" type="checkbox" checked style="width:auto;" />
                  <span>Grant read/write access to project folder (<code>addCurrentWorkingDirectory</code>)</span>
                </label>
                <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                  <input id="sbPageConfineCheckbox" type="checkbox" checked style="width:auto;" />
                  <span>Confine MCP, LSP &amp; extension servers in sandbox</span>
                </label>
              </div>
              <div style="display:flex;flex-direction:column;gap:8px;">
                <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                  <input id="sbPageDevToolsCheckbox" type="checkbox" checked style="width:auto;" />
                  <span>Allow dev tools from PATH (<code>sf</code>, <code>git</code>, <code>node</code>)</span>
                </label>
                <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                  <input id="sbPageBypassCheckbox" type="checkbox" style="width:auto;" />
                  <span>Allow per-command bypass prompt (<code>allowBypass</code>)</span>
                </label>
              </div>
            </div>
            <div class="row">
              <div>
                <label for="sbReadonlyPathsInput">Extra Read-Only Paths (comma-separated)</label>
                <input id="sbReadonlyPathsInput" type="text" placeholder="e.g. /etc/ssl, C:\certs" />
              </div>
              <div>
                <label for="sbReadwritePathsInput">Extra Read-Write Paths (comma-separated)</label>
                <input id="sbReadwritePathsInput" type="text" placeholder="e.g. ./force-app, ./.sf-sdd" />
              </div>
            </div>
            <div style="margin-top:12px;">
              <label for="sbAllowedHostsInput">Allowed Network Hosts (comma-separated, blank = default)</label>
              <input id="sbAllowedHostsInput" type="text" placeholder="e.g. login.salesforce.com, test.salesforce.com, api.github.com" />
            </div>
          </div>

          <div id="sandboxDockerFields" class="hidden">
            <div class="row" style="margin-top:0;">
              <div>
                <label for="dkImageInput">Docker Image</label>
                <input id="dkImageInput" type="text" value="node:20-bookworm-slim" placeholder="e.g. node:20-bookworm-slim or salesforce/cli:latest-slim" />
              </div>
              <div>
                <label for="dkNetworkSelect">Network Mode (<code>--network</code>)</label>
                <select id="dkNetworkSelect">
                  <option value="none">none (No network access — most secure)</option>
                  <option value="bridge">bridge (Standard Docker bridge — required for Salesforce CLI)</option>
                  <option value="host">host (Shares host network)</option>
                </select>
              </div>
            </div>
            <div class="row">
              <div>
                <label for="dkMountSelect">Workspace Mount Mode</label>
                <select id="dkMountSelect">
                  <option value="rw">rw (Read-Write — agents can write code)</option>
                  <option value="ro">ro (Read-Only — inspection/analysis only)</option>
                </select>
              </div>
              <div>
                <label for="dkWorkdirInput">Container Working Directory</label>
                <input id="dkWorkdirInput" type="text" value="/workspace" placeholder="/workspace" />
              </div>
            </div>
            <div class="row">
              <div>
                <label for="dkMemoryInput">Memory Limit (<code>--memory</code>)</label>
                <input id="dkMemoryInput" type="text" value="2g" placeholder="e.g. 2g, 4g, 512m" />
              </div>
              <div>
                <label for="dkCpuInput">CPU Limit (<code>--cpus</code>)</label>
                <input id="dkCpuInput" type="text" value="2" placeholder="e.g. 1, 2, 4" />
              </div>
            </div>
            <div class="row">
              <div>
                <label for="dkExtraArgsInput">Extra <code>docker run</code> arguments (comma-separated)</label>
                <input id="dkExtraArgsInput" type="text" placeholder="e.g. --read-only, --pids-limit=256" />
              </div>
              <div style="display:flex;align-items:flex-end;padding-bottom:6px;">
                <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                  <input id="dkAutoRemoveCheckbox" type="checkbox" checked style="width:auto;" />
                  <span>Auto-remove container after run (<code>--rm</code>)</span>
                </label>
              </div>
            </div>
            <div class="actions" style="margin-top:12px;">
              <button id="testDockerBtn" class="btn-secondary btn-sm" type="button">Test Docker Connection</button>
              <span id="dockerCheckResult" style="font-size:0.82rem;color:var(--text-muted);"></span>
            </div>
          </div>

          <div id="sandboxNoneFields" class="hidden">
            <div class="flow-stub-banner" style="margin-bottom:0;">
              <div>OS and container sandboxing are disabled. Agents are constrained only by the harness file-scoping guards (<code>allowedFiles</code>).</div>
            </div>
          </div>

          <div class="actions" style="margin-top:16px;border-top:1px solid var(--border-subtle);padding-top:14px;">
            <button id="saveSandboxBtn" class="btn-primary" type="button">Save Sandbox Config</button>
            <button id="resetSandboxBtn" class="btn-secondary" type="button">Reset to Default</button>
          </div>
        </div>
      </section>

      <!-- VIEW 5: IMPROVEMENTS INBOX -->
      <section id="view-improvements" class="view-section">
        <div class="card">
          <div class="card-header-row">
            <div>
              <h2>Improvements</h2>
              <p class="imp-subtitle">Asynchronous post-run evaluations of friction, retries, and clarifications. Agents only propose — nothing is modified automatically.</p>
            </div>
            <div class="imp-header-actions">
              <span id="impEvalStatus" class="pill pill-open hidden">Evaluating run...</span>
              <button id="impRefreshBtn" class="btn-secondary btn-sm" type="button">Refresh</button>
            </div>
          </div>

          <div class="imp-filters-row">
            <input id="impSearchInput" type="text" placeholder="Search title, problem, or runId..." />
            <select id="impStatusFilter">
              <option value="new">New</option>
              <option value="accepted">Accepted</option>
              <option value="implemented">Implemented</option>
              <option value="rejected">Rejected</option>
              <option value="all">All statuses</option>
            </select>
            <select id="impTypeFilter">
              <option value="all">All types</option>
              <option value="skill">Skill</option>
              <option value="agent-prompt">Agent Prompt</option>
              <option value="guardrail">Guardrail</option>
              <option value="workflow">Workflow</option>
            </select>
            <select id="impFlowFilter">
              <option value="all">All flows</option>
              <option value="SDD">SDD</option>
              <option value="System Design">System Design</option>
              <option value="Build on the Go">Build on the Go</option>
            </select>
          </div>

          <div class="imp-layout">
            <div id="improvementsList" class="imp-list">
              <span class="empty-feed">No improvement proposals yet. When a flow finishes with friction or corrections, proposals will appear here.</span>
            </div>
            <div id="improvementDetail" class="imp-detail">
              <div class="empty-feed">Select an improvement proposal from the list on the left to inspect details and take action.</div>
            </div>
          </div>
        </div>
      </section>
    </main>
  </div>
</div>

<!-- HUMAN REVIEW GATE MODAL -->
<div class="gate-backdrop hidden" id="gateBackdrop" role="dialog" aria-modal="true" aria-labelledby="gateTitle">
  <div class="gate-modal">
    <div class="gate-modal-header">
      <h2 id="gateTitle">Action Required</h2>
      <button id="minimizeGateBtn" class="btn-secondary btn-sm" type="button">Minimize</button>
    </div>
    <div class="gate-modal-body">
      <p id="gateDescription"></p>
      <div id="gateExtra" class="hidden"></div>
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

<!-- SETTINGS MODAL -->
<div class="gate-backdrop hidden" id="settingsBackdrop" role="dialog" aria-modal="true" aria-labelledby="settingsTitle">
  <div class="gate-modal settings-modal">
    <div class="gate-modal-header">
      <h2 id="settingsTitle">Harness &amp; Quality Tools Settings</h2>
      <button id="closeSettingsBtn" class="btn-secondary btn-sm" type="button">Close</button>
    </div>
    <div class="gate-modal-body">
      <div class="settings-tabs-bar" role="tablist">
        <button type="button" class="settings-tab-btn active" data-settings-tab="llm">LLM &amp; Models</button>
        <button type="button" class="settings-tab-btn" data-settings-tab="validation">Validation &amp; Retries</button>
        <button type="button" class="settings-tab-btn" data-settings-tab="budgets">Budgets &amp; Quality Tools</button>
        <button type="button" class="settings-tab-btn" data-settings-tab="secrets">Secrets &amp; 1Password</button>
      </div>

      <div id="settings-panel-llm" class="settings-tab-panel active">
        <div style="margin-bottom:16px;">
          <label>LLM Provider &amp; Tier Model Routing (<code>sf-sdd.config.json</code>)</label>
          <div class="row" style="margin-top:6px;">
            <div>
              <label for="providerSelect">Active LLM Provider</label>
              <select id="providerSelect">
                <option value="copilot">GitHub Copilot (SDK / VS Code LM)</option>
                <option value="anthropic">Anthropic API (ANTHROPIC_API_KEY + Ephemeral Cache)</option>
                <option value="openai">OpenAI API (OPENAI_API_KEY)</option>
                <option value="gemini">Google Gemini API (GEMINI_API_KEY)</option>
              </select>
            </div>
            <div>
              <label for="modelOverrideInput">Global Model Override (optional, all tiers)</label>
              <input id="modelOverrideInput" type="text" placeholder="Leave blank for per-tier routing" />
            </div>
          </div>
          <div class="row" style="margin-top:8px;grid-template-columns:repeat(3,1fr);">
            <div>
              <label for="tierFastModelInput">Fast Tier Model (optional)</label>
              <input id="tierFastModelInput" type="text" placeholder="e.g. claude-haiku-4-5" />
            </div>
            <div>
              <label for="tierStandardModelInput">Standard Tier Model (optional)</label>
              <input id="tierStandardModelInput" type="text" placeholder="e.g. claude-sonnet-4-5" />
            </div>
            <div>
              <label for="tierReasoningModelInput">Reasoning Tier Model (optional)</label>
              <input id="tierReasoningModelInput" type="text" placeholder="e.g. claude-opus-4-5" />
            </div>
          </div>
        </div>
        <div class="subcard" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div>
            <strong style="font-size:0.86rem;">Agent Sandbox &amp; Isolation</strong>
            <div style="font-size:0.78rem;color:var(--text-muted);">Configure Copilot OS sandbox or Docker container isolation in the dedicated Sandboxes view.</div>
          </div>
          <button id="openSandboxesFromSettingsBtn" class="btn-secondary btn-sm" type="button">Open Sandboxes &rarr;</button>
        </div>
      </div>

      <div id="settings-panel-validation" class="settings-tab-panel">
        <div style="margin-bottom:16px;">
          <label>Salesforce Validation &amp; Local Pre-Flight Gates (<code>sf-sdd.config.json</code>)</label>
          <div class="row" style="margin-top:6px;">
            <div>
              <label for="orgStrategySelect">Salesforce Org Strategy</label>
              <select id="orgStrategySelect">
                <option value="shared-sandbox">Shared Sandbox (retrieve-before-edit &amp; drift sync)</option>
                <option value="scratch-org">Scratch Org (isolated / ephemeral)</option>
                <option value="individual-sandbox">Individual Sandboxes (per developer)</option>
              </select>
            </div>
            <div>
              <label for="minCoverageInput">Minimum Apex Code Coverage (%)</label>
              <input id="minCoverageInput" type="number" min="0" max="100" value="75" />
            </div>
            <div style="display:flex;flex-direction:column;justify-content:center;gap:8px;padding-top:14px;">
              <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                <input id="enforcePreflightCheckbox" type="checkbox" checked style="width:auto;" />
                <span>Millisecond XML &amp; <code>-meta.xml</code> Pre-Flight Gate</span>
              </label>
              <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                <input id="enforceLwcJestCheckbox" type="checkbox" checked style="width:auto;" />
                <span>Deterministic LWC Jest Gate (<code>sfdx-lwc-jest</code>)</span>
              </label>
              <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                <input id="runLocalTestsCheckbox" type="checkbox" style="width:auto;" />
                <span>RunLocalTests on Trigger/Flow/Rule changes</span>
              </label>
            </div>
          </div>
        </div>
        <div>
          <label>Step Retry &amp; Attempt Limits (<code>sf-sdd.config.json</code>)</label>
          <div class="row" style="margin-top:6px;">
            <div>
              <label for="retryJsonInput">JSON Schema Attempts (Spec / Plan / Test / Review)</label>
              <input id="retryJsonInput" type="number" min="1" max="10" value="3" />
            </div>
            <div>
              <label for="retryDevTestInput">Dev &harr; Test Validation Cycles</label>
              <input id="retryDevTestInput" type="number" min="1" max="10" value="3" />
            </div>
            <div>
              <label for="retryReviewRoundsInput">Code Review Rounds</label>
              <input id="retryReviewRoundsInput" type="number" min="1" max="5" value="2" />
            </div>
            <div>
              <label for="retryReviewRepairInput">Post-Review Repair Cycles</label>
              <input id="retryReviewRepairInput" type="number" min="1" max="10" value="2" />
            </div>
          </div>
        </div>
      </div>

      <div id="settings-panel-budgets" class="settings-tab-panel">
        <div style="margin-bottom:16px;">
          <label>Token &amp; Cost Budgets (<code>sf-sdd.config.json</code>)</label>
          <div class="row" style="margin-top:6px;">
            <div>
              <label for="budgetToolCallsInput">Max Tool Calls per Agent</label>
              <input id="budgetToolCallsInput" type="number" min="1" max="1000" value="80" />
            </div>
            <div>
              <label for="budgetCreditsInput">Max AI Credits per Run (optional)</label>
              <input id="budgetCreditsInput" type="number" min="0" step="0.1" placeholder="Unlimited" />
            </div>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <label style="margin:0;">Code Quality Tools (<code>sf-sdd.config.json</code>)</label>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <select id="addQualityToolPreset" style="width:auto;padding:5px 10px;font-size:0.8rem;">
              <option value="sonarqube-scanner">SonarQube CLI (sonar-scanner)</option>
              <option value="sonarqube-api">SonarQube API</option>
              <option value="sf-code-analyzer">Salesforce Code Analyzer</option>
              <option value="pmd">PMD CLI</option>
              <option value="eslint">ESLint</option>
              <option value="custom">Custom CLI Tool</option>
            </select>
            <button id="addQualityToolBtn" class="btn-secondary btn-sm" type="button">+ Add Tool</button>
          </div>
        </div>
        <div id="settingsToolsList"></div>
      </div>

      <div id="settings-panel-secrets" class="settings-tab-panel">
        <div class="subcard" style="margin-bottom:14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div>
              <strong style="font-size:0.88rem;">1Password CLI Secret Injection</strong>
              <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
                Automatically resolve <code>op://Vault/Item/field</code> references before each run so agents, LLM providers, and SonarQube CLI can use secrets without storing plaintext keys.
              </div>
            </div>
            <label style="margin:0;display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
              <input id="opEnabledCheckbox" type="checkbox" style="width:auto;" />
              <span>Enable 1Password</span>
            </label>
          </div>
          <div class="row" style="margin-top:10px;align-items:end;">
            <div>
              <label for="opAccountInput">1Password Account (optional, e.g. my.1password.com)</label>
              <input id="opAccountInput" type="text" placeholder="Leave blank for default signed-in account" />
            </div>
            <div style="display:flex;align-items:center;gap:8px;padding-bottom:2px;">
              <button id="checkOpBtn" class="btn-secondary btn-sm" type="button">Check 1Password CLI</button>
              <span id="opStatusResult" style="font-size:0.79rem;color:var(--text-muted);"></span>
            </div>
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <label style="margin:0;">Configured Secret Mappings (<code>ENV_VAR</code> &larr; <code>op://...</code>)</label>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn-secondary btn-xs op-preset-btn" data-env="ANTHROPIC_API_KEY">+ Anthropic Key</button>
            <button type="button" class="btn-secondary btn-xs op-preset-btn" data-env="OPENAI_API_KEY">+ OpenAI Key</button>
            <button type="button" class="btn-secondary btn-xs op-preset-btn" data-env="GEMINI_API_KEY">+ Gemini Key</button>
            <button type="button" class="btn-secondary btn-xs op-preset-btn" data-env="SONAR_TOKEN">+ SonarQube Token</button>
            <button type="button" class="btn-secondary btn-xs op-preset-btn" data-env="">+ Custom</button>
          </div>
        </div>
        <div id="opSecretsList"></div>
      </div>
    </div>
    <div class="gate-modal-footer">
      <div class="actions" style="margin-top:0;">
        <button id="saveSettingsBtn" class="btn-primary" type="button">Save Settings</button>
        <button id="cancelSettingsBtn" class="btn-secondary" type="button">Cancel</button>
      </div>
    </div>
  </div>
</div>

<div id="toastContainer" class="toast-container" aria-live="polite"></div>

<script>
(function() {
  ${getMarkdownScript()}
  ${getAppScript(transport)}
})();
</script>
</body>
</html>`;
}
