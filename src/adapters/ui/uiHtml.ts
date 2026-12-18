import { getAppScript } from './client/appScript';
import { getMarkdownScript } from './client/markdown';
import { getUiStyles } from './client/styles';

export function getUiHtml(transport: 'http' | 'vscode'): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Salesforce SDD Agent Harness</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230176d3'/%3E%3Cpath d='M9 17l4 4 10-10' stroke='white' stroke-width='3' fill='none' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E" />
<style>${getUiStyles()}</style>
</head>
<body>
<div id="startupOverlay" class="startup-overlay">
  <div class="startup-card">
    <div class="startup-spinner"></div>
    <div>Initializing Salesforce SDD Harness...</div>
  </div>
</div>
<div class="app-shell">
  <aside class="sidebar">
    <div class="card" id="historyCard">
      <div class="sidebar-header">
        <h2>Spec History</h2>
        <button id="newSpecBtn" class="btn-secondary btn-sm" type="button">+ New Spec</button>
      </div>
      <div class="sidebar-controls">
        <input id="specSearchInput" type="text" placeholder="Search specs..." />
        <select id="specStatusFilter" style="width:auto;">
          <option value="all">All</option>
          <option value="open">Open</option>
          <option value="completed">Done</option>
          <option value="aborted">Aborted</option>
          <option value="failed">Failed</option>
        </select>
      </div>
      <div id="specList" class="spec-list"><span class="empty-feed">No specs recorded yet.</span></div>
    </div>
  </aside>

  <main class="main-panel">
  <header>
    <div class="brand">
      <h1>Salesforce SDD Agent Harness <span class="brand-tag">6-Agent Swarm</span></h1>
      <p id="workspaceLabel">Loading project context...</p>
    </div>
    <div class="header-actions">
      <button id="settingsBtn" class="btn-secondary btn-sm" type="button">⚙ Settings</button>
      <button id="stopBtn" class="btn-danger btn-sm hidden" type="button">■ Stop Workflow</button>
      <div class="badge">
        <span id="statusDot" class="dot"></span>
        <span id="statusBadge">Ready</span>
      </div>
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
    <div class="actions" style="align-items:center;">
      <button id="startBtn" class="btn-primary">Start SDD Workflow</button>
      <div style="display:inline-flex;align-items:center;gap:6px;">
        <label for="quickProviderSelect" style="margin:0;font-size:0.8rem;">Provider:</label>
        <select id="quickProviderSelect" style="width:auto;padding:6px 10px;font-size:0.82rem;">
          <option value="copilot">GitHub Copilot</option>
          <option value="anthropic">Anthropic (Prompt Cache)</option>
          <option value="openai">OpenAI</option>
          <option value="gemini">Google Gemini</option>
        </select>
      </div>
      <label class="checkbox-inline" style="margin:0;display:flex;align-items:center;gap:6px;cursor:pointer;">
        <input id="skipTestsCheckbox" type="checkbox" style="width:auto;" />
        <span>Skip Tests (<code>--skip-tests</code>)</span>
      </label>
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

  <div class="gate-backdrop hidden" id="settingsBackdrop" role="dialog" aria-modal="true" aria-labelledby="settingsTitle">
    <div class="gate-modal settings-modal">
      <div class="gate-modal-header">
        <h2 id="settingsTitle">Harness &amp; Quality Tools Settings</h2>
        <button id="closeSettingsBtn" class="btn-secondary btn-sm" type="button">Close</button>
      </div>
      <div class="gate-modal-body">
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
        <div style="margin-bottom:16px;">
          <label>Salesforce Validation &amp; Local Pre-Flight Gates (<code>sf-sdd.config.json</code>)</label>
          <div class="row" style="margin-top:6px;">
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
            </div>
          </div>
        </div>
        <div style="margin-bottom:16px;">
          <label>Step Retry &amp; Attempt Limits (<code>sf-sdd.config.json</code>)</label>
          <div class="row" style="margin-top:6px;">
            <div>
              <label for="retryJsonInput">JSON Schema Attempts (Spec / Plan / Test / Review)</label>
              <input id="retryJsonInput" type="number" min="1" max="10" value="3" />
            </div>
            <div>
              <label for="retryDevTestInput">Dev ↔ Test Validation Cycles</label>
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
        <label>Configured Quality Tools (<code>sf-sdd.config.json</code>)</label>
        <div id="settingsToolsList"></div>
      </div>
      <div class="gate-modal-footer">
        <div class="actions" style="margin-top:0;">
          <button id="saveSettingsBtn" class="btn-primary" type="button">Save Settings</button>
          <button id="cancelSettingsBtn" class="btn-secondary" type="button">Cancel</button>
        </div>
      </div>
    </div>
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
      <div class="feed" id="feed"><span class="empty-feed">No output yet.</span></div>
    </div>
    <div id="tab-tools" class="tab-panel"><div id="toolsPanel"><span class="empty-feed">Role cards, loaded Salesforce skills, and tool calls will appear here during execution.</span></div></div>
    <div id="tab-overview" class="tab-panel"><div id="overviewPanel"><span class="empty-feed">No spec active yet.</span></div></div>
    <div id="tab-dag" class="tab-panel"><div id="dagPanel"><span class="empty-feed">No SwarmPlan yet.</span></div></div>
    <div id="tab-tests" class="tab-panel"><div id="testsPanel"><span class="empty-feed">No Tester reports yet.</span></div></div>
    <div id="tab-review" class="tab-panel"><div id="reviewPanel"><span class="empty-feed">No Code Review yet.</span></div></div>
    <div id="tab-context" class="tab-panel"><div id="contextPanel"><span class="empty-feed">No context window metrics yet.</span></div></div>
    <div id="tab-evals" class="tab-panel"><div id="evalsPanel"><span class="empty-feed">Loading Salesforce benchmark scenarios...</span></div></div>
  </div>
  </main>
</div>

<script>
(function() {
  ${getMarkdownScript()}
  ${getAppScript(transport)}
})();
</script>
</body>
</html>`;
}
