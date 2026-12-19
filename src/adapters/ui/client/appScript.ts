export function getAppScript(transport: 'http' | 'vscode'): string {
  return `
  const TRANSPORT = '${transport}';
  const vscodeApi = TRANSPORT === 'vscode' ? acquireVsCodeApi() : null;

  const featureInput = document.getElementById('featureInput');
  const contextFilesInput = document.getElementById('contextFilesInput');
  const dropZone = document.getElementById('dropZone');
  const attachedFilesList = document.getElementById('attachedFilesList');
  const specList = document.getElementById('specList');
  const specSearchInput = document.getElementById('specSearchInput');
  const specStatusFilter = document.getElementById('specStatusFilter');
  const orgSelect = document.getElementById('orgSelect');
  const orgPills = document.getElementById('orgPills');
  const branchSelect = document.getElementById('branchSelect');
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const newSpecBtn = document.getElementById('newSpecBtn');
  const settingsBtn = document.getElementById('settingsBtn');
  const statusDot = document.getElementById('statusDot');
  const statusBadge = document.getElementById('statusBadge');
  const workspaceLabel = document.getElementById('workspaceLabel');
  const projectBar = document.getElementById('projectBar');
  const workspacePathInput = document.getElementById('workspacePathInput');
  const setWorkspaceBtn = document.getElementById('setWorkspaceBtn');
  const browseWorkspaceBtn = document.getElementById('browseWorkspaceBtn');
  const projectWarning = document.getElementById('projectWarning');
  const liveStatus = document.getElementById('liveStatus');
  const cycleBadge = document.getElementById('cycleBadge');
  const toolsPanel = document.getElementById('toolsPanel');
  const feed = document.getElementById('feed');
  const liveActivityStream = document.getElementById('liveActivityStream');
  const liveActivityCount = document.getElementById('liveActivityCount');
  const feedRoleFilter = document.getElementById('feedRoleFilter');
  const feedAutoScroll = document.getElementById('feedAutoScroll');

  const overviewPanel = document.getElementById('overviewPanel');
  const dagPanel = document.getElementById('dagPanel');
  const testsPanel = document.getElementById('testsPanel');
  const reviewPanel = document.getElementById('reviewPanel');

  const gateBackdrop = document.getElementById('gateBackdrop');
  const gateMinimizedBar = document.getElementById('gateMinimizedBar');
  const gateMinimizedTitle = document.getElementById('gateMinimizedTitle');
  const minimizeGateBtn = document.getElementById('minimizeGateBtn');
  const reopenGateBtn = document.getElementById('reopenGateBtn');
  const gateTitle = document.getElementById('gateTitle');
  const gateDescription = document.getElementById('gateDescription');
  const gateExtra = document.getElementById('gateExtra');
  const gateSpecPreview = document.getElementById('gateSpecPreview');
  const gateChoices = document.getElementById('gateChoices');
  const gateCustomWrap = document.getElementById('gateCustomWrap');
  const gateCustomInput = document.getElementById('gateCustomInput');
  const gateFeedbackWrap = document.getElementById('gateFeedbackWrap');
  const gateFeedbackInput = document.getElementById('gateFeedbackInput');
  const gateActions = document.getElementById('gateActions');

  const settingsBackdrop = document.getElementById('settingsBackdrop');
  const closeSettingsBtn = document.getElementById('closeSettingsBtn');
  const cancelSettingsBtn = document.getElementById('cancelSettingsBtn');
  const saveSettingsBtn = document.getElementById('saveSettingsBtn');
  const settingsToolsList = document.getElementById('settingsToolsList');
  const providerSelect = document.getElementById('providerSelect');
  const quickProviderSelect = document.getElementById('quickProviderSelect');
  const modelOverrideInput = document.getElementById('modelOverrideInput');
  const tierFastModelInput = document.getElementById('tierFastModelInput');
  const tierStandardModelInput = document.getElementById('tierStandardModelInput');
  const tierReasoningModelInput = document.getElementById('tierReasoningModelInput');
  const orgStrategySelect = document.getElementById('orgStrategySelect');
  const minCoverageInput = document.getElementById('minCoverageInput');
  const enforcePreflightCheckbox = document.getElementById('enforcePreflightCheckbox');
  const enforceLwcJestCheckbox = document.getElementById('enforceLwcJestCheckbox');
  const runLocalTestsCheckbox = document.getElementById('runLocalTestsCheckbox');
  const retryJsonInput = document.getElementById('retryJsonInput');
  const retryDevTestInput = document.getElementById('retryDevTestInput');
  const retryReviewRoundsInput = document.getElementById('retryReviewRoundsInput');
  const retryReviewRepairInput = document.getElementById('retryReviewRepairInput');
  const budgetToolCallsInput = document.getElementById('budgetToolCallsInput');
  const budgetCreditsInput = document.getElementById('budgetCreditsInput');
  const sandboxEnabledCheckbox = document.getElementById('sandboxEnabledCheckbox');
  const sandboxConfineChildrenCheckbox = document.getElementById('sandboxConfineChildrenCheckbox');
  const sandboxDevToolsCheckbox = document.getElementById('sandboxDevToolsCheckbox');
  const sandboxAllowBypassCheckbox = document.getElementById('sandboxAllowBypassCheckbox');
  const skipTestsCheckbox = document.getElementById('skipTestsCheckbox');
  const startupOverlay = document.getElementById('startupOverlay');
  const usageBar = document.getElementById('usageBar');
  const contextPanel = document.getElementById('contextPanel');
  const evalsPanel = document.getElementById('evalsPanel');

  const pageTitle = document.getElementById('pageTitle');
  const activeFlowPill = document.getElementById('activeFlowPill');
  const refreshContextBtn = document.getElementById('refreshContextBtn');
  const newFlowNavBtn = document.getElementById('newFlowNavBtn');
  const collapseSidebarBtn = document.getElementById('collapseSidebarBtn');
  const mobileMenuBtn = document.getElementById('mobileMenuBtn');
  const sidebarBackdrop = document.getElementById('sidebarBackdrop');
  const themeToggleBtn = document.getElementById('themeToggleBtn');
  const themeToggleLabel = document.getElementById('themeToggleLabel');
  const themeIconSun = document.getElementById('themeIconSun');
  const themeIconMoon = document.getElementById('themeIconMoon');
  const sidebarStatusDot = document.getElementById('sidebarStatusDot');
  const sidebarSystemStatus = document.getElementById('sidebarSystemStatus');
  const navCountSpecs = document.getElementById('navCountSpecs');
  const startCardTitle = document.getElementById('startCardTitle');
  const startCardModeTag = document.getElementById('startCardModeTag');
  const flowStubBanner = document.getElementById('flowStubBanner');
  const flowStubBannerText = document.getElementById('flowStubBannerText');
  const featureInputLabel = document.getElementById('featureInputLabel');
  const flowOrgBranchRow = document.getElementById('flowOrgBranchRow');
  const skipTestsWrap = document.getElementById('skipTestsWrap');

  let currentStep = -1;
  let feedStarted = false;
  let rawFeed = '';
  let attachedFiles = [];
  let activeSpecId = null;
  let activeSpec = null;
  let currentSpecs = [];
  let currentOrgs = [];
  let packageStatuses = new Map();
  let toolActivities = [];
  let agentActivities = [];
  let modelUsages = new Map();
  let usageSummary = null;
  let contextWindows = new Map();
  let currentCycle = null;
  let currentConfig = { provider: 'copilot', reviewer: { qualityTools: [] } };
  let currentReviewFilter = 'all';
  let selectedDagPkgId = null;
  let evalScenarios = [];
  let selectedEvalIds = new Set();
  let latestEvalReport = null;
  let isEvalRunning = false;
  let evalProgressMsg = '';
  let baseTitle = 'Salesforce SDD Agent Harness';
  let selectedFlowMode = 'sdd';

  const FLOW_MODES = {
    'sdd': {
      id: 'sdd',
      name: 'SDD Flow',
      subtitle: 'Spec-Driven Development',
      buttonLabel: 'Start SDD Flow',
      cardTitle: 'SDD Flow — Configuration',
      promptLabel: 'What would you like to build or change in Salesforce?',
      promptPlaceholder: 'Example: When an Account\\'s AnnualRevenue is updated to >= 1,000,000, automatically set Customer_Tier__c to Gold and notify the Account Owner.',
      endpointTag: 'POST /api/start',
      isStub: false,
      showOrgBranch: true,
      showSkipTests: true,
    },
    'system-design': {
      id: 'system-design',
      name: 'System Design',
      subtitle: 'Architect Sparring',
      buttonLabel: 'Start System Design',
      cardTitle: 'System Design — Architect Sparring',
      promptLabel: 'Describe the architecture challenge, data model, or trade-offs you want to discuss',
      promptPlaceholder: 'Example: Design a scalable integration between Salesforce Order and ERP using Platform Events vs. Change Data Capture...',
      endpointTag: 'Coming Soon (UI Stub)',
      isStub: true,
      stubMessage: 'The System Design flow is prepared as a typed frontend configuration. A dedicated interactive architect-sparring backend endpoint is not yet connected.',
      showOrgBranch: false,
      showSkipTests: false,
    },
    'build-on-the-go': {
      id: 'build-on-the-go',
      name: 'Build on the Go',
      subtitle: 'Prototyping',
      buttonLabel: 'Start Build on the Go',
      cardTitle: 'Build on the Go — Rapid Prototype',
      promptLabel: 'Describe what you want to quickly prototype or test',
      promptPlaceholder: 'Example: Build a quick LWC component showing open Cases for an Account with inline status updates...',
      endpointTag: 'Coming Soon (UI Stub)',
      isStub: true,
      stubMessage: 'The Build on the Go flow is prepared as a typed frontend configuration. A dedicated iterative prototyping backend endpoint is not yet connected.',
      showOrgBranch: true,
      showSkipTests: true,
    },
  };

  function showToast(message, variant) {
    const container = document.getElementById('toastContainer');
    if (!container || !message) return;
    const toast = document.createElement('div');
    toast.className = 'toast toast-' + (variant || 'info');
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.18s ease';
      setTimeout(() => toast.remove(), 200);
    }, 3200);
  }

  function applyTheme(theme) {
    const resolved = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', resolved);
    try { localStorage.setItem('sf-sdd-theme', resolved); } catch {}
    if (themeToggleLabel) themeToggleLabel.textContent = resolved === 'light' ? 'Dark Mode' : 'Light Mode';
    if (themeIconSun) themeIconSun.classList.toggle('hidden', resolved !== 'light');
    if (themeIconMoon) themeIconMoon.classList.toggle('hidden', resolved === 'light');
  }

  applyTheme(document.documentElement.getAttribute('data-theme') || 'dark');
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      applyTheme(current === 'light' ? 'dark' : 'light');
    });
  }

  function closeMobileDrawer() {
    document.body.classList.remove('sidebar-mobile-open');
  }
  if (mobileMenuBtn) {
    mobileMenuBtn.addEventListener('click', () => {
      document.body.classList.toggle('sidebar-mobile-open');
    });
  }
  if (sidebarBackdrop) {
    sidebarBackdrop.addEventListener('click', closeMobileDrawer);
  }
  function syncSidebarCollapseUi(collapsed) {
    if (!collapseSidebarBtn) return;
    collapseSidebarBtn.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    collapseSidebarBtn.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
  }
  try {
    const savedCollapsed = localStorage.getItem('sf-sdd-sidebar-collapsed') === '1';
    if (savedCollapsed) document.body.classList.add('sidebar-collapsed');
    syncSidebarCollapseUi(savedCollapsed);
  } catch {}
  if (collapseSidebarBtn) {
    collapseSidebarBtn.addEventListener('click', () => {
      const collapsed = document.body.classList.toggle('sidebar-collapsed');
      syncSidebarCollapseUi(collapsed);
      try { localStorage.setItem('sf-sdd-sidebar-collapsed', collapsed ? '1' : '0'); } catch {}
    });
  }

  const NAV_TITLES = {
    launcher: 'Start Flow',
    run: 'Active Run',
    history: 'Spec History',
    dag: 'Swarm & DAG',
    tests: 'Tests & Coverage',
    review: 'Review & Quality',
    context: 'Context Window',
    evals: 'Evals & Benchmarks',
    improvements: 'Improvements',
    sandboxes: 'Sandboxes & Isolation',
  };

  function activateRunTab(tabKey) {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabKey));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + tabKey));
    if (tabKey === 'dag') requestAnimationFrame(drawSwarmEdges);
  }

  function navigateTo(navKey) {
    document.querySelectorAll('.nav-item').forEach((item) => {
      item.classList.toggle('active', item.dataset.nav === navKey);
    });
    const isLauncher = navKey === 'launcher';
    const isHistory = navKey === 'history';
    const isSandboxes = navKey === 'sandboxes';
    const isImprovements = navKey === 'improvements';
    const viewLauncher = document.getElementById('view-launcher');
    const viewHistory = document.getElementById('view-history');
    const viewSandboxes = document.getElementById('view-sandboxes');
    const viewImprovements = document.getElementById('view-improvements');
    const viewRun = document.getElementById('view-run');
    if (viewLauncher) viewLauncher.classList.toggle('active', isLauncher);
    if (viewHistory) viewHistory.classList.toggle('active', isHistory);
    if (viewSandboxes) viewSandboxes.classList.toggle('active', isSandboxes);
    if (viewImprovements) viewImprovements.classList.toggle('active', isImprovements);
    if (viewRun) {
      viewRun.classList.toggle('active', !isLauncher && !isHistory && !isSandboxes && !isImprovements);
      viewRun.classList.toggle('evals-standalone', navKey === 'evals');
    }

    if (pageTitle) pageTitle.textContent = NAV_TITLES[navKey] || 'Salesforce SDD Harness';
    if (activeFlowPill) activeFlowPill.classList.toggle('hidden', navKey !== 'launcher' && navKey !== 'run');
    if (isSandboxes) {
      renderSandboxPage(currentConfig?.sandbox);
    } else if (isImprovements) {
      renderImprovementsInbox();
    } else if (!isLauncher && !isHistory) {
      if (navKey === 'run') {
        const activeTab = document.querySelector('.tab-btn.active');
        if (!activeTab) activateRunTab('feed');
      } else {
        activateRunTab(navKey);
      }
    }
    closeMobileDrawer();
  }

  let selectedSandboxMode = 'copilot';
  const navSandboxModeBadge = document.getElementById('navSandboxModeBadge');
  const sandboxConfigTitle = document.getElementById('sandboxConfigTitle');
  const sandboxSaveStatus = document.getElementById('sandboxSaveStatus');
  const sandboxCopilotFields = document.getElementById('sandboxCopilotFields');
  const sandboxDockerFields = document.getElementById('sandboxDockerFields');
  const sandboxNoneFields = document.getElementById('sandboxNoneFields');
  const sbPageCwdCheckbox = document.getElementById('sbPageCwdCheckbox');
  const sbPageConfineCheckbox = document.getElementById('sbPageConfineCheckbox');
  const sbPageDevToolsCheckbox = document.getElementById('sbPageDevToolsCheckbox');
  const sbPageBypassCheckbox = document.getElementById('sbPageBypassCheckbox');
  const sbReadonlyPathsInput = document.getElementById('sbReadonlyPathsInput');
  const sbReadwritePathsInput = document.getElementById('sbReadwritePathsInput');
  const sbAllowedHostsInput = document.getElementById('sbAllowedHostsInput');
  const dkImageInput = document.getElementById('dkImageInput');
  const dkNetworkSelect = document.getElementById('dkNetworkSelect');
  const dkMountSelect = document.getElementById('dkMountSelect');
  const dkWorkdirInput = document.getElementById('dkWorkdirInput');
  const dkMemoryInput = document.getElementById('dkMemoryInput');
  const dkCpuInput = document.getElementById('dkCpuInput');
  const dkExtraArgsInput = document.getElementById('dkExtraArgsInput');
  const dkAutoRemoveCheckbox = document.getElementById('dkAutoRemoveCheckbox');
  const testDockerBtn = document.getElementById('testDockerBtn');
  const dockerCheckResult = document.getElementById('dockerCheckResult');
  const saveSandboxBtn = document.getElementById('saveSandboxBtn');
  const resetSandboxBtn = document.getElementById('resetSandboxBtn');

  function parseCsvList(val) {
    return String(val || '').split(',').map((s) => s.trim()).filter(Boolean);
  }

  function updateSandboxModeBadge(mode) {
    if (!navSandboxModeBadge) return;
    navSandboxModeBadge.textContent = mode === 'docker' ? 'Docker' : mode === 'none' ? 'Off' : 'Copilot';
  }

  function selectSandboxMode(mode) {
    selectedSandboxMode = mode === 'docker' || mode === 'none' ? mode : 'copilot';
    document.querySelectorAll('#sandboxModeCards .flow-mode-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.sandboxMode === selectedSandboxMode);
    });
    if (sandboxCopilotFields) sandboxCopilotFields.classList.toggle('hidden', selectedSandboxMode !== 'copilot');
    if (sandboxDockerFields) sandboxDockerFields.classList.toggle('hidden', selectedSandboxMode !== 'docker');
    if (sandboxNoneFields) sandboxNoneFields.classList.toggle('hidden', selectedSandboxMode !== 'none');
    if (sandboxConfigTitle) {
      sandboxConfigTitle.textContent =
        selectedSandboxMode === 'docker'
          ? 'Docker Container — Configuration'
          : selectedSandboxMode === 'none'
            ? 'No Sandbox — File-Scoping Only'
            : 'Copilot SDK Sandbox — Configuration';
    }
  }

  function renderSandboxPage(sb) {
    const s = sb || {};
    const mode = s.mode || (s.enabled === false ? 'none' : 'copilot');
    selectSandboxMode(mode);
    updateSandboxModeBadge(mode);
    if (sbPageCwdCheckbox) sbPageCwdCheckbox.checked = s.addCurrentWorkingDirectory !== false;
    if (sbPageConfineCheckbox) {
      sbPageConfineCheckbox.checked = s.sandboxMcpServers !== false && s.sandboxLspServers !== false && s.sandboxExtensions !== false;
    }
    if (sbPageDevToolsCheckbox) sbPageDevToolsCheckbox.checked = s.allowDevToolAccess !== false;
    if (sbPageBypassCheckbox) sbPageBypassCheckbox.checked = Boolean(s.allowBypass);
    if (sbReadonlyPathsInput) sbReadonlyPathsInput.value = (s.readonlyPaths || []).join(', ');
    if (sbReadwritePathsInput) sbReadwritePathsInput.value = (s.readwritePaths || []).join(', ');
    if (sbAllowedHostsInput) sbAllowedHostsInput.value = (s.allowedHosts || []).join(', ');

    const dk = s.docker || {};
    if (dkImageInput) dkImageInput.value = dk.image || 'node:20-bookworm-slim';
    if (dkNetworkSelect) dkNetworkSelect.value = dk.networkMode || 'none';
    if (dkMountSelect) dkMountSelect.value = dk.mountMode || 'rw';
    if (dkWorkdirInput) dkWorkdirInput.value = dk.workdir || '/workspace';
    if (dkMemoryInput) dkMemoryInput.value = dk.memoryLimit || '2g';
    if (dkCpuInput) dkCpuInput.value = dk.cpuLimit || '2';
    if (dkExtraArgsInput) dkExtraArgsInput.value = (dk.extraArgs || []).join(', ');
    if (dkAutoRemoveCheckbox) dkAutoRemoveCheckbox.checked = dk.autoRemove !== false;
  }

  document.querySelectorAll('#sandboxModeCards .flow-mode-card').forEach((card) => {
    card.addEventListener('click', () => selectSandboxMode(card.dataset.sandboxMode));
  });

  if (testDockerBtn) {
    testDockerBtn.addEventListener('click', async () => {
      if (TRANSPORT === 'vscode') {
        if (dockerCheckResult) dockerCheckResult.textContent = 'Docker check is supported via HTTP WebUI or CLI.';
        return;
      }
      testDockerBtn.disabled = true;
      if (dockerCheckResult) dockerCheckResult.textContent = 'Checking Docker daemon...';
      try {
        const r = await fetch('/api/sandbox/docker-check');
        const res = await r.json();
        if (dockerCheckResult) {
          dockerCheckResult.textContent = res.available
            ? 'Docker available (Server v' + (res.version || 'unknown') + ')'
            : 'Unavailable: ' + (res.error || 'Docker not found');
          dockerCheckResult.style.color = res.available ? 'var(--status-success-text)' : 'var(--status-danger-text)';
        }
      } catch (err) {
        if (dockerCheckResult) {
          dockerCheckResult.textContent = 'Check error: ' + String(err);
          dockerCheckResult.style.color = 'var(--status-danger-text)';
        }
      } finally {
        testDockerBtn.disabled = false;
      }
    });
  }

  if (saveSandboxBtn) {
    saveSandboxBtn.addEventListener('click', async () => {
      const confine = sbPageConfineCheckbox ? sbPageConfineCheckbox.checked : true;
      currentConfig.sandbox = {
        mode: selectedSandboxMode,
        enabled: selectedSandboxMode === 'copilot',
        addCurrentWorkingDirectory: sbPageCwdCheckbox ? sbPageCwdCheckbox.checked : true,
        sandboxMcpServers: confine,
        sandboxLspServers: confine,
        sandboxExtensions: confine,
        allowDevToolAccess: sbPageDevToolsCheckbox ? sbPageDevToolsCheckbox.checked : true,
        allowBypass: sbPageBypassCheckbox ? sbPageBypassCheckbox.checked : false,
        readonlyPaths: parseCsvList(sbReadonlyPathsInput?.value),
        readwritePaths: parseCsvList(sbReadwritePathsInput?.value),
        allowedHosts: parseCsvList(sbAllowedHostsInput?.value),
        docker: {
          image: (dkImageInput?.value || '').trim() || 'node:20-bookworm-slim',
          networkMode: dkNetworkSelect?.value || 'none',
          mountMode: dkMountSelect?.value || 'rw',
          workdir: (dkWorkdirInput?.value || '').trim() || '/workspace',
          memoryLimit: (dkMemoryInput?.value || '').trim() || '2g',
          cpuLimit: (dkCpuInput?.value || '').trim() || '2',
          autoRemove: dkAutoRemoveCheckbox ? dkAutoRemoveCheckbox.checked : true,
          extraArgs: parseCsvList(dkExtraArgsInput?.value),
        },
      };
      updateSandboxModeBadge(selectedSandboxMode);
      const payload = { config: currentConfig };
      if (TRANSPORT === 'vscode') {
        sendToHost('save_config', payload);
        if (sandboxSaveStatus) {
          sandboxSaveStatus.textContent = 'Saved';
          sandboxSaveStatus.className = 'pill pill-completed';
          sandboxSaveStatus.classList.remove('hidden');
        }
        showToast('Sandbox configuration saved', 'success');
      } else {
        saveSandboxBtn.disabled = true;
        try {
          const r = await fetch('/api/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (r.ok && sandboxSaveStatus) {
            sandboxSaveStatus.textContent = 'Saved to sf-sdd.config.json';
            sandboxSaveStatus.className = 'pill pill-completed';
            sandboxSaveStatus.classList.remove('hidden');
            setTimeout(() => sandboxSaveStatus.classList.add('hidden'), 2500);
            showToast('Sandbox configuration saved', 'success');
          } else {
            const err = await r.json().catch(() => ({}));
            showToast(err.error || 'Failed to save sandbox config.', 'error');
          }
        } finally {
          saveSandboxBtn.disabled = false;
        }
      }
    });
  }

  if (resetSandboxBtn) {
    resetSandboxBtn.addEventListener('click', () => {
      renderSandboxPage({ mode: 'copilot', enabled: true, docker: {} });
    });
  }

  document.querySelectorAll('.nav-item').forEach((item) => {
    item.addEventListener('click', () => navigateTo(item.dataset.nav));
  });

  if (newFlowNavBtn) {
    newFlowNavBtn.addEventListener('click', () => {
      navigateTo('launcher');
      if (featureInput) featureInput.focus();
    });
  }

  function selectFlowMode(modeId) {
    const cfg = FLOW_MODES[modeId] || FLOW_MODES['sdd'];
    selectedFlowMode = cfg.id;
    document.querySelectorAll('#flowCardsGrid .flow-mode-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.flowMode === cfg.id);
    });
    if (startCardTitle) startCardTitle.textContent = cfg.cardTitle;
    if (startCardModeTag) {
      startCardModeTag.textContent = cfg.endpointTag;
      startCardModeTag.className = 'pill ' + (cfg.isStub ? 'pill-minor' : 'pill-open');
    }
    if (activeFlowPill) activeFlowPill.textContent = cfg.name;
    if (featureInputLabel) featureInputLabel.textContent = cfg.promptLabel;
    if (featureInput) featureInput.placeholder = cfg.promptPlaceholder;
    if (startBtn) startBtn.textContent = cfg.buttonLabel;
    if (flowStubBanner && flowStubBannerText) {
      flowStubBanner.classList.toggle('hidden', !cfg.isStub);
      flowStubBannerText.textContent = cfg.stubMessage || '';
    }
    if (flowOrgBranchRow) flowOrgBranchRow.classList.toggle('hidden', !cfg.showOrgBranch);
    if (skipTestsWrap) skipTestsWrap.classList.toggle('hidden', !cfg.showSkipTests);
  }

  document.querySelectorAll('#flowCardsGrid .flow-mode-card').forEach((card) => {
    card.addEventListener('click', () => selectFlowMode(card.dataset.flowMode));
  });
  selectFlowMode('sdd');

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.copy-code-btn');
    if (btn && btn.dataset.code) {
      const text = decodeURIComponent(btn.dataset.code);
      navigator.clipboard?.writeText(text).then(() => {
        const orig = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = orig; }, 1200);
      }).catch(() => {});
    }
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      activateRunTab(target);
    });
  });

  async function addFiles(fileList) {
    const files = Array.from(fileList || []);
    for (const f of files) {
      const content = await f.text();
      const idx = attachedFiles.findIndex((item) => item.name === f.name);
      if (idx !== -1) attachedFiles[idx] = { name: f.name, content };
      else attachedFiles.push({ name: f.name, content });
    }
    renderAttachedFiles();
  }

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
      removeBtn.textContent = '×';
      removeBtn.onclick = () => { attachedFiles.splice(idx, 1); renderAttachedFiles(); };
      chip.append(label, removeBtn);
      attachedFilesList.appendChild(chip);
    });
  }

  contextFilesInput.addEventListener('change', async () => {
    await addFiles(contextFilesInput.files);
    contextFilesInput.value = '';
  });

  dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('dragover'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer?.files?.length) await addFiles(e.dataTransfer.files);
  });

  function notifyHumanGate(title) {
    document.title = '[Action Required] ' + title;
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
      try { new Notification('Salesforce SDD: Action Required', { body: title }); } catch {}
    }
  }

  function clearGateNotification() {
    document.title = baseTitle;
  }

  function isLikelyProdOrg(orgLabel) {
    const s = (orgLabel || '').toLowerCase();
    if (!s) return false;
    if (s.includes('sandbox') || s.includes('scratch') || s.includes('dev')) return false;
    return s.includes('prod') || s.includes('production') || s.includes('live');
  }

  function renderOrgPills(orgs) {
    currentOrgs = orgs || [];
    orgPills.innerHTML = '';
    currentOrgs.forEach((o) => {
      const pill = document.createElement('span');
      const t = (o.type || '').toLowerCase();
      const cls = isLikelyProdOrg(o.alias + ' ' + o.type) ? 'prod' : t.includes('scratch') ? 'scratch' : 'sandbox';
      pill.className = 'org-pill ' + cls;
      pill.textContent = (o.alias || o.username) + ' · ' + (o.type || 'org');
      orgPills.appendChild(pill);
    });
  }

  function renderSpecHistory(specs) {
    currentSpecs = specs || [];
    if (navCountSpecs) navCountSpecs.textContent = String(currentSpecs.length);
    const query = (specSearchInput.value || '').trim().toLowerCase();
    const statusFilter = specStatusFilter.value || 'all';
    const filtered = currentSpecs.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (query) {
        const hay = ((s.featureTitle || '') + ' ' + (s.featureRequest || '') + ' ' + (s.featureBranch || '')).toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    specList.innerHTML = '';
    if (filtered.length === 0) {
      if (currentSpecs.length === 0) {
        const box = document.createElement('div');
        box.className = 'empty-state-box';
        const msg = document.createElement('span');
        msg.textContent = 'No specs recorded yet. Launch an SDD flow to generate your first specification.';
        const cta = document.createElement('button');
        cta.type = 'button';
        cta.className = 'btn-primary btn-sm';
        cta.textContent = 'Start New Flow';
        cta.onclick = () => navigateTo('launcher');
        box.append(msg, cta);
        specList.appendChild(box);
      } else {
        specList.innerHTML = '<span class="empty-feed">No specs match your current search or filter.</span>';
      }
      return;
    }
    filtered.forEach((s) => {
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
        const ap = document.createElement('span');
        ap.className = 'pill pill-active';
        ap.textContent = 'Active';
        titleEl.appendChild(ap);
      }
      titleEl.appendChild(document.createTextNode(s.featureTitle || s.id));

      const sub = document.createElement('div');
      sub.className = 'spec-sub';
      sub.textContent = 'Stage: ' + s.currentStage + (s.featureBranch ? ' | ' + s.featureBranch : '') + ' | ' + (s.updatedAt || '').slice(0, 16).replace('T', ' ');
      meta.append(titleEl, sub);

      const btns = document.createElement('div');
      btns.style.display = 'flex';
      btns.style.gap = '6px';
      btns.style.flexWrap = 'wrap';

      const viewBtn = document.createElement('button');
      viewBtn.className = 'btn-secondary btn-xs';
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

      if (s.status !== 'open' && TRANSPORT !== 'vscode') {
        const evalRunBtn = document.createElement('button');
        evalRunBtn.className = 'btn-secondary btn-xs';
        evalRunBtn.textContent = 'Evaluate';
        evalRunBtn.title = 'Run asynchronous evaluation of this run into Improvements';
        evalRunBtn.onclick = async () => {
          evalRunBtn.disabled = true;
          evalRunBtn.textContent = 'Evaluating...';
          await fetch('/api/improvements/evaluate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ runId: s.id }),
          }).catch(() => null);
          setTimeout(() => {
            evalRunBtn.disabled = false;
            evalRunBtn.textContent = 'Evaluate';
          }, 1500);
        };
        btns.appendChild(evalRunBtn);
      }

      if (s.status !== 'completed') {
        const resumeBtn = document.createElement('button');
        resumeBtn.className = 'btn-primary btn-xs';
        resumeBtn.textContent = 'Resume';
        resumeBtn.onclick = async () => {
          activeSpecId = s.id;
          renderSpecHistory(currentSpecs);
          if (activeSpec?.id !== s.id) {
            if (TRANSPORT === 'vscode') {
              sendToHost('view_spec', { specId: s.id });
            } else {
              const r = await fetch('/api/spec?id=' + encodeURIComponent(s.id)).catch(() => null);
              if (r && r.ok) {
                const data = await r.json();
                if (data.spec) handleEvent({ type: 'spec_loaded', spec: data.spec });
              }
            }
          }
          sendToHost('start', {
            resumeSpecId: s.id,
            provider: quickProviderSelect ? quickProviderSelect.value : undefined,
            devOrg: orgSelect.value || undefined,
            baseBranch: branchSelect.value || undefined,
          });
        };
        btns.appendChild(resumeBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.className = 'btn-secondary btn-xs';
      delBtn.textContent = 'Delete';
      let confirmPending = false;
      let confirmTimer = null;
      delBtn.onclick = async () => {
        if (!confirmPending) {
          confirmPending = true;
          delBtn.textContent = 'Confirm?';
          delBtn.className = 'btn-danger btn-xs';
          confirmTimer = setTimeout(() => {
            confirmPending = false;
            delBtn.textContent = 'Delete';
            delBtn.className = 'btn-secondary btn-xs';
          }, 3000);
          return;
        }
        if (confirmTimer) clearTimeout(confirmTimer);
        if (TRANSPORT === 'vscode') {
          sendToHost('delete_spec', { specId: s.id });
          showToast('Spec deleted', 'info');
        } else {
          const r = await fetch('/api/spec?id=' + encodeURIComponent(s.id), { method: 'DELETE' });
          if (r.ok) {
            const data = await r.json();
            if (activeSpecId === s.id) activeSpecId = null;
            renderSpecHistory(data.specs || []);
            showToast('Spec deleted', 'info');
          }
        }
      };
      btns.appendChild(delBtn);

      item.append(meta, btns);
      specList.appendChild(item);
    });
  }

  specSearchInput.addEventListener('input', () => renderSpecHistory(currentSpecs));
  specStatusFilter.addEventListener('change', () => renderSpecHistory(currentSpecs));

  const ROLE_META = [
    { id: 'business-developer', label: 'Business Developer' },
    { id: 'architect', label: 'Solution Architect' },
    { id: 'developer', label: 'Developer Swarm' },
    { id: 'tester', label: 'Tester Swarm' },
    { id: 'reviewer', label: 'Critical Code Reviewer' },
    { id: 'deploy-manager', label: 'Deploy Manager' },
  ];

  function renderToolsPanel() {
    const countEl = document.getElementById('tabCountTools');
    if (countEl) countEl.textContent = String(toolActivities.length);

    let html = '<div class="role-grid">';
    ROLE_META.forEach((roleInfo) => {
      const items = toolActivities.filter((t) => t.role === roleInfo.id);
      const isRunningRole = items.some((t) => t.status === 'running');
      const hasError = items.some((t) => t.status === 'error');
      const statusPill = isRunningRole
        ? '<span class="pill pill-running">running</span>'
        : items.length > 0
          ? '<span class="pill pill-' + (hasError ? 'failed' : 'passed') + '">' + items.length + ' calls</span>'
          : '<span class="pill pill-pending">idle</span>';

      const skillsSet = new Set();
      items.forEach((t) => {
        if (t.toolName === 'load_skill' && t.summary) {
          skillsSet.add(t.summary.split('/')[0]);
        }
      });
      const skills = Array.from(skillsSet);

      const roleModels = Array.from(modelUsages.values()).filter((m) => m.role === roleInfo.id);

      html += '<div class="role-card' + (isRunningRole ? ' is-running' : '') + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
        '<strong>' + escapeHtml(roleInfo.label) + '</strong>' + statusPill + '</div>';

      if (roleModels.length > 0) {
        const uniqueModels = Array.from(new Map(roleModels.map((m) => [m.model + ':' + m.tier, m])).values());
        html += '<div style="display:flex;flex-wrap:wrap;gap:5px;">' +
          uniqueModels.map((m) => '<span class="skill-badge" title="Tier: ' + escapeHtml(m.tier) + '">🤖 ' + escapeHtml(m.model) + ' (' + escapeHtml(m.tier) + ')</span>').join('') +
          '</div>';
      }

      html += '<div><div style="font-size:0.74rem;color:var(--muted);margin-bottom:4px;">Skills Applied (' + skills.length + '):</div>';
      if (skills.length > 0) {
        html += '<div style="display:flex;flex-wrap:wrap;gap:5px;">' +
          skills.map((sk) => '<span class="skill-badge">' + escapeHtml(sk) + '</span>').join('') +
          '</div>';
      } else {
        html += '<span class="empty-feed" style="font-size:0.77rem;">None loaded yet</span>';
      }
      html += '</div>';

      html += '<div><div style="font-size:0.74rem;color:var(--muted);margin-bottom:4px;">Tool Invocations:</div>';
      if (items.length > 0) {
        html += '<div class="tool-log-list">';
        items.slice(-12).reverse().forEach((t) => {
          const icon = t.status === 'running' ? '⏳' : t.status === 'done' ? '✓' : '✕';
          const dur = typeof t.durationMs === 'number' ? t.durationMs + 'ms' : '...';
          const detail = t.summary && t.summary !== t.toolName ? ' · ' + t.summary : '';
          html += '<div class="tool-log-item">' +
            '<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
            icon + ' <code>' + escapeHtml(t.toolName) + '</code>' + escapeHtml(detail) +
            (t.packageId ? ' <span style="color:var(--muted);">(' + escapeHtml(t.packageId) + ')</span>' : '') +
            '</span>' +
            '<span style="color:var(--muted);flex-shrink:0;">' + escapeHtml(dur) + '</span>' +
            '</div>';
        });
        html += '</div>';
      } else {
        html += '<span class="empty-feed" style="font-size:0.77rem;">No tool calls yet</span>';
      }
      html += '</div></div>';
    });
    html += '</div>';
    toolsPanel.innerHTML = html;
  }

  function renderOverview() {
    if (!activeSpec) {
      overviewPanel.innerHTML = '<span class="empty-feed">Start a workflow or select a spec from Spec History to inspect its structured Business Brief and Architecture Plan.</span>';
      return;
    }
    const brief = activeSpec.brief;
    const plan = activeSpec.plan;
    let html = '<div class="grid-2">';
    html += '<div class="subcard"><h3>Business Specification <span class="pill pill-' + escapeHtml(activeSpec.status) + '">' + escapeHtml(activeSpec.status) + '</span></h3>';
    if (brief) {
      html += '<p><strong>' + escapeHtml(brief.featureTitle) + '</strong></p>';
      html += '<p style="color:var(--muted);font-size:0.84rem;">' + escapeHtml(brief.businessSummary) + '</p>';
      html += '<p style="font-size:0.84rem;"><strong>User Story:</strong> ' + escapeHtml(brief.userStory) + '</p>';
      html += '<div style="font-size:0.83rem;"><strong>Acceptance Criteria (' + (brief.acceptanceCriteria || []).length + '):</strong><ul>' +
        (brief.acceptanceCriteria || []).map((c) => '<li>' + escapeHtml(c) + '</li>').join('') + '</ul></div>';
      html += '<div class="pkg-files">' + (brief.affectedDomains || []).map((d) => '<span class="file-tag">' + escapeHtml(d) + '</span>').join('') + '</div>';
      if (brief.openQuestions && brief.openQuestions.length > 0) {
        html += '<div style="margin-top:10px;font-size:0.82rem;"><strong>Open Questions:</strong><ul>' +
          brief.openQuestions.map((q) => '<li><strong>' + escapeHtml(q.question) + '</strong> → ' + escapeHtml(q.selectedAnswer || q.recommendedAnswer) + '</li>').join('') + '</ul></div>';
      }
    } else {
      html += '<p class="empty-feed">Waiting for Business Developer...</p>';
    }
    html += '</div>';

    html += '<div class="subcard"><h3>Solution Architecture</h3>';
    if (plan) {
      html += '<p style="font-size:0.84rem;">' + escapeHtml(plan.architectureSummary) + '</p>';
      html += '<p style="font-size:0.82rem;"><strong>Complexity:</strong> <span class="pill pill-open">' + escapeHtml(plan.complexity) + '</span> ' + escapeHtml(plan.complexityRationale) + '</p>';
      html += '<p style="font-size:0.82rem;"><strong>Mocking Pattern:</strong> <code>' + escapeHtml(plan.detectedMockingPattern) + '</code></p>';
      html += '<p style="font-size:0.82rem;"><strong>Branch:</strong> <code>' + escapeHtml(activeSpec.featureBranch || plan.suggestedBranchName) + '</code></p>';
      if (plan.openQuestions && plan.openQuestions.length > 0) {
        html += '<div style="margin-top:8px;font-size:0.82rem;"><strong>Plan Open Questions:</strong><ul>' +
          plan.openQuestions.map((q) => '<li><strong>' + escapeHtml(q.question) + '</strong> → ' + escapeHtml(q.selectedAnswer || q.recommendedAnswer) + '</li>').join('') + '</ul></div>';
      }
      if (plan.developerPackages && plan.developerPackages.length > 0) {
        html += '<div style="margin-top:8px;font-size:0.82rem;"><strong>Package Instructions:</strong><ul>' +
          plan.developerPackages.map((p) => '<li><code>' + escapeHtml(p.id) + '</code>: ' + escapeHtml(p.instructions) + '</li>').join('') + '</ul></div>';
      }
    } else {
      html += '<p class="empty-feed">Waiting for Solution Architect...</p>';
    }
    html += '</div></div>';
    overviewPanel.innerHTML = html;
  }

  function shortFileName(p) {
    const parts = String(p || '').split('/');
    return parts[parts.length - 1] || p;
  }

  function specialtyIcon(spec) {
    switch (spec) {
      case 'apex-backend': return '⚡';
      case 'apex-trigger': return '🔔';
      case 'lwc-frontend': return '🧩';
      case 'salesforce-flow': return '🔀';
      case 'metadata-config': return '⚙️';
      case 'apex-test': return '🧪';
      default: return '📦';
    }
  }

  function drawSwarmEdges() {
    const wrap = dagPanel.querySelector('.swarm-board-wrap');
    const svg = dagPanel.querySelector('.swarm-svg-overlay');
    if (!wrap || !svg) return;
    const plan = activeSpec?.plan;
    if (!plan) return;

    const wrapRect = wrap.getBoundingClientRect();
    const width = Math.max(wrap.scrollWidth, wrap.clientWidth);
    const height = Math.max(wrap.scrollHeight, wrap.clientHeight);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

    const edges = [];
    (plan.developerPackages || []).forEach((p) => {
      (p.dependsOn || []).forEach((dep) => edges.push({ from: dep, to: p.id }));
    });
    (plan.testPackages || []).forEach((tp) => {
      (tp.targetDeveloperPackages || []).forEach((dep) => edges.push({ from: dep, to: tp.id }));
    });

    let pathsHtml = '';
    edges.forEach((e) => {
      const fromEl = wrap.querySelector('.pkg-card[data-pkg-id="' + e.from + '"]');
      const toEl = wrap.querySelector('.pkg-card[data-pkg-id="' + e.to + '"]');
      if (!fromEl || !toEl) return;
      const r1 = fromEl.getBoundingClientRect();
      const r2 = toEl.getBoundingClientRect();
      const x1 = r1.right - wrapRect.left + wrap.scrollLeft;
      const y1 = r1.top + r1.height / 2 - wrapRect.top + wrap.scrollTop;
      const x2 = r2.left - wrapRect.left + wrap.scrollLeft;
      const y2 = r2.top + r2.height / 2 - wrapRect.top + wrap.scrollTop;
      const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
      const d = 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (x2 - dx) + ' ' + y2 + ', ' + x2 + ' ' + y2;
      pathsHtml += '<path class="swarm-edge" data-from="' + escapeHtml(e.from) + '" data-to="' + escapeHtml(e.to) + '" d="' + d + '" />';
    });
    svg.innerHTML = pathsHtml;
  }

  window.addEventListener('resize', () => {
    if (document.getElementById('tab-dag')?.classList.contains('active')) {
      requestAnimationFrame(drawSwarmEdges);
    }
  });

  function renderDag() {
    const plan = activeSpec?.plan;
    if (!plan) {
      document.getElementById('tabCountDag').textContent = '0';
      dagPanel.innerHTML =
        '<div class="swarm-empty-blueprint">' +
        '<div class="blueprint-nodes">' +
        '<div class="blueprint-node">Wave 1 · Parallel Dev</div>' +
        '<span style="color:var(--muted);">→</span>' +
        '<div class="blueprint-node">Wave 2 · Dependent Dev</div>' +
        '<span style="color:var(--muted);">→</span>' +
        '<div class="blueprint-node">Tester Swarm · Apex Tests</div>' +
        '</div>' +
        '<div class="empty-feed">Waiting for Solution Architect to decompose the spec into a SwarmPlan DAG.</div>' +
        '</div>';
      return;
    }

    const devPkgs = plan.developerPackages || [];
    const testPkgs = plan.testPackages || [];
    const totalPkgs = devPkgs.length + testPkgs.length;
    document.getElementById('tabCountDag').textContent = String(totalPkgs);

    const getPkgStatus = (id) => packageStatuses.get(id) || { status: activeSpec?.status === 'completed' ? 'passed' : 'pending' };
    const allIds = [...devPkgs.map((p) => p.id), ...testPkgs.map((p) => p.id)];
    const passedCount = allIds.filter((id) => getPkgStatus(id).status === 'passed').length;
    const runningCount = allIds.filter((id) => getPkgStatus(id).status === 'running').length;
    const failedCount = allIds.filter((id) => getPkgStatus(id).status === 'failed').length;
    const pct = (n) => (totalPkgs > 0 ? ((n / totalPkgs) * 100).toFixed(1) : '0');

    let html = '<div class="swarm-header">' +
      '<div class="swarm-progress-wrap">' +
      '<div class="swarm-progress-label"><span><strong>Swarm Progress:</strong> ' + passedCount + ' / ' + totalPkgs + ' packages completed</span>' +
      '<span>' + (runningCount > 0 ? runningCount + ' active' : failedCount > 0 ? failedCount + ' failed' : '') + '</span></div>' +
      '<div class="swarm-progress-bar">' +
      '<div class="swarm-seg-passed" style="width:' + pct(passedCount) + '%"></div>' +
      '<div class="swarm-seg-running" style="width:' + pct(runningCount) + '%"></div>' +
      '<div class="swarm-seg-failed" style="width:' + pct(failedCount) + '%"></div>' +
      '</div></div>' +
      '<div class="swarm-meta-pills">' +
      '<span class="pill pill-open">' + escapeHtml(plan.complexity) + ' complexity</span>' +
      '<span class="file-tag">Mocking: ' + escapeHtml(plan.detectedMockingPattern) + '</span>' +
      (currentCycle ? '<span class="pill pill-running">Cycle ' + currentCycle.cycle + '/' + currentCycle.maxCycles + '</span>' : '') +
      '</div></div>';

    const layerMap = new Map();
    const getLayer = (id, visited = new Set()) => {
      if (layerMap.has(id)) return layerMap.get(id);
      if (visited.has(id)) return 0;
      visited.add(id);
      const pkg = devPkgs.find((p) => p.id === id);
      if (!pkg || !pkg.dependsOn || pkg.dependsOn.length === 0) {
        layerMap.set(id, 0);
        return 0;
      }
      const layer = Math.max(...pkg.dependsOn.map((d) => getLayer(d, visited))) + 1;
      layerMap.set(id, layer);
      return layer;
    };
    devPkgs.forEach((p) => getLayer(p.id));
    const maxLayer = devPkgs.length ? Math.max(...devPkgs.map((p) => layerMap.get(p.id) || 0)) : 0;

    const renderFilesCompact = (files) => {
      const list = files || [];
      const shown = list.slice(0, 3).map((f) => '<span class="file-tag" title="' + escapeHtml(f) + '">' + escapeHtml(shortFileName(f)) + '</span>').join('');
      const extra = list.length > 3 ? '<span class="file-tag">+' + (list.length - 3) + ' more</span>' : '';
      return shown + extra;
    };

    const renderPkgModel = (pkgId) => {
      const m = Array.from(modelUsages.values()).find((u) => u.packageId === pkgId);
      if (!m) return '';
      return '<span class="file-tag" title="Tier: ' + escapeHtml(m.tier) + '">🤖 ' + escapeHtml(m.model) + '</span>';
    };

    const renderLatestTool = (pkgId) => {
      const pkgTools = toolActivities.filter((t) => t.packageId === pkgId);
      if (pkgTools.length === 0) return '';
      const last = pkgTools[pkgTools.length - 1];
      const icon = last.status === 'running' ? '⏳' : last.status === 'done' ? '✓' : '✕';
      return '<div class="pkg-live-tool" title="' + escapeHtml(last.toolName + ' ' + last.summary) + '">' +
        icon + ' ' + escapeHtml(last.toolName) + (last.summary && last.summary !== last.toolName ? ' · ' + escapeHtml(shortFileName(last.summary)) : '') +
        '</div>';
    };

    html += '<div class="swarm-board-wrap"><svg class="swarm-svg-overlay"></svg><div class="swarm-columns">';
    for (let l = 0; l <= maxLayer; l++) {
      const layerPkgs = devPkgs.filter((p) => (layerMap.get(p.id) || 0) === l);
      if (layerPkgs.length === 0) continue;
      html += '<div class="swarm-column"><div class="swarm-col-header"><span>Wave ' + (l + 1) + '</span><span>' + layerPkgs.length + ' dev</span></div><div class="swarm-col-cards">';
      layerPkgs.forEach((p) => {
        const st = getPkgStatus(p.id);
        const sel = selectedDagPkgId === p.id ? ' is-selected' : '';
        html += '<div class="pkg-card spec-' + escapeHtml(p.specialty) + ' status-' + escapeHtml(st.status) + sel + '" data-pkg-id="' + escapeHtml(p.id) + '">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">' +
          '<span class="pkg-title">' + specialtyIcon(p.specialty) + ' ' + escapeHtml(p.title) + '</span>' +
          '<span class="pill pill-' + escapeHtml(st.status) + '">' + escapeHtml(st.status) + '</span></div>' +
          '<div class="pkg-meta"><code>' + escapeHtml(p.id) + '</code><span>' + escapeHtml(p.specialty) + '</span>' + renderPkgModel(p.id) + '</div>' +
          '<div class="pkg-files">' + renderFilesCompact(p.allowedFiles) + '</div>' +
          renderLatestTool(p.id) +
          (st.errorSummary ? '<div style="font-size:0.74rem;color:var(--status-danger-text);">' + escapeHtml(st.errorSummary) + '</div>' : '') +
          '</div>';
      });
      html += '</div></div>';
    }

    if (testPkgs.length > 0) {
      html += '<div class="swarm-column"><div class="swarm-col-header"><span>Tester Swarm</span><span>' + testPkgs.length + ' test</span></div><div class="swarm-col-cards">';
      testPkgs.forEach((tp) => {
        const st = getPkgStatus(tp.id);
        const sel = selectedDagPkgId === tp.id ? ' is-selected' : '';
        html += '<div class="pkg-card spec-apex-test status-' + escapeHtml(st.status) + sel + '" data-pkg-id="' + escapeHtml(tp.id) + '">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">' +
          '<span class="pkg-title">' + specialtyIcon('apex-test') + ' ' + escapeHtml(tp.title) + '</span>' +
          '<span class="pill pill-' + escapeHtml(st.status) + '">' + escapeHtml(st.status) + '</span></div>' +
          '<div class="pkg-meta"><code>' + escapeHtml(tp.id) + '</code><span>' + (tp.testClassNames || []).length + ' test class(es)</span>' + renderPkgModel(tp.id) + '</div>' +
          '<div class="pkg-files">' + (tp.testClassNames || []).map((c) => '<span class="file-tag">' + escapeHtml(c) + '</span>').join('') + '</div>' +
          renderLatestTool(tp.id) +
          (st.errorSummary ? '<div style="font-size:0.74rem;color:var(--status-danger-text);">' + escapeHtml(st.errorSummary) + '</div>' : '') +
          '</div>';
      });
      html += '</div></div>';
    }
    html += '</div></div>';

    if (selectedDagPkgId) {
      const devPkg = devPkgs.find((p) => p.id === selectedDagPkgId);
      const testPkg = testPkgs.find((p) => p.id === selectedDagPkgId);
      const pkg = devPkg || testPkg;
      if (pkg) {
        const pkgTools = toolActivities.filter((t) => t.packageId === pkg.id);
        html += '<div class="swarm-drawer">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
          '<strong>' + escapeHtml(pkg.title) + ' (<code>' + escapeHtml(pkg.id) + '</code>)</strong>' +
          '<button type="button" class="btn-secondary btn-xs" id="closeSwarmDrawerBtn">Close</button></div>' +
          '<p style="font-size:0.84rem;margin:0 0 8px;">' + escapeHtml(pkg.instructions) + '</p>' +
          '<div style="font-size:0.8rem;margin-bottom:8px;"><strong>Allowed Files:</strong> ' +
          (pkg.allowedFiles || []).map((f) => '<span class="file-tag">' + escapeHtml(f) + '</span> ').join('') + '</div>' +
          (pkgTools.length > 0
            ? '<div style="font-size:0.8rem;"><strong>Tool Activity (' + pkgTools.length + '):</strong><div class="tool-log-list" style="margin-top:4px;">' +
              pkgTools.slice(-8).reverse().map((t) => '<div class="tool-log-item"><span>' + escapeHtml(t.toolName + ' · ' + t.summary) + '</span><span>' + (typeof t.durationMs === 'number' ? t.durationMs + 'ms' : '...') + '</span></div>').join('') +
              '</div></div>'
            : '') +
          '</div>';
      }
    }

    dagPanel.innerHTML = html;

    const wrap = dagPanel.querySelector('.swarm-board-wrap');
    if (wrap) {
      const getRelated = (id) => {
        const rel = new Set([id]);
        devPkgs.forEach((p) => {
          if (p.id === id) (p.dependsOn || []).forEach((d) => rel.add(d));
          if ((p.dependsOn || []).includes(id)) rel.add(p.id);
        });
        testPkgs.forEach((tp) => {
          if (tp.id === id) (tp.targetDeveloperPackages || []).forEach((d) => rel.add(d));
          if ((tp.targetDeveloperPackages || []).includes(id)) rel.add(tp.id);
        });
        return rel;
      };

      wrap.querySelectorAll('.pkg-card').forEach((card) => {
        const id = card.dataset.pkgId;
        card.addEventListener('mouseenter', () => {
          const rel = getRelated(id);
          wrap.classList.add('has-hover');
          wrap.querySelectorAll('.pkg-card').forEach((c) => c.classList.toggle('is-related', rel.has(c.dataset.pkgId)));
          wrap.querySelectorAll('.swarm-edge').forEach((edge) => {
            const match = (edge.dataset.from === id && rel.has(edge.dataset.to)) || (edge.dataset.to === id && rel.has(edge.dataset.from));
            edge.classList.toggle('is-highlighted', match);
          });
        });
        card.addEventListener('mouseleave', () => {
          wrap.classList.remove('has-hover');
          wrap.querySelectorAll('.pkg-card').forEach((c) => c.classList.remove('is-related'));
          wrap.querySelectorAll('.swarm-edge').forEach((edge) => edge.classList.remove('is-highlighted'));
        });
        card.addEventListener('click', () => {
          selectedDagPkgId = selectedDagPkgId === id ? null : id;
          renderDag();
        });
      });
    }

    const closeDrawerBtn = document.getElementById('closeSwarmDrawerBtn');
    if (closeDrawerBtn) {
      closeDrawerBtn.addEventListener('click', () => {
        selectedDagPkgId = null;
        renderDag();
      });
    }

    requestAnimationFrame(drawSwarmEdges);
  }

  function renderTests() {
    const reports = activeSpec?.testerReports || [];
    document.getElementById('tabCountTests').textContent = String(reports.length);
    if (reports.length === 0) {
      testsPanel.innerHTML = '<span class="empty-feed">Tester reports &amp; Acceptance Criteria Traceability Matrix will appear after the Tester stage.</span>';
      return;
    }

    let html = '';
    const coverageRows = [];
    reports.forEach((r) => {
      html += '<div class="subcard" style="margin-bottom:10px;">' +
        '<h3>' + escapeHtml(r.packageId) + ' <span class="pill pill-' + (r.passed ? 'passed' : 'failed') + '">' + (r.passed ? 'PASSED' : 'FAILED') + '</span></h3>' +
        '<p style="font-size:0.84rem;margin:4px 0;">' + escapeHtml(r.testsSummary) + '</p>' +
        '<div style="font-size:0.78rem;color:var(--muted);">Mocking: <code>' + escapeHtml(r.mockingPatternUsed) + '</code> · CLI Validation: ' + (r.cliValidationExecuted ? 'Yes' : 'Offline') + '</div>' +
        '</div>';
      (r.acceptanceCriteriaCoverage || []).forEach((cov) => coverageRows.push(cov));
    });

    if (coverageRows.length > 0) {
      html += '<h3 style="margin:12px 0 8px;font-size:0.94rem;color:var(--accent-text);">Acceptance Criteria Traceability Matrix</h3>';
      html += '<div class="table-scroll-wrap"><table class="matrix-table"><thead><tr><th>Criterion</th><th>Covered By Tests</th><th>Status</th></tr></thead><tbody>';
      coverageRows.forEach((row) => {
        html += '<tr><td>' + escapeHtml(row.criterion) + '</td><td>' +
          (row.coveredByTests || []).map((t) => '<span class="file-tag">' + escapeHtml(t) + '</span> ').join('') +
          '</td><td><span class="pill pill-' + escapeHtml(row.status) + '">' + escapeHtml(row.status) + '</span></td></tr>';
      });
      html += '</tbody></table></div>';
    }
    testsPanel.innerHTML = html;
  }

  function renderReview() {
    const verdict = activeSpec?.reviewVerdict;
    const qResults = activeSpec?.qualityResults || [];
    const issueCount = verdict?.issues?.length || 0;
    document.getElementById('tabCountReview').textContent = String(issueCount + qResults.length);

    if (!verdict && qResults.length === 0) {
      reviewPanel.innerHTML = '<span class="empty-feed">Critical Code Review &amp; Quality Tool results will appear during the Reviewer stage.</span>';
      return;
    }

    let html = '';
    if (qResults.length > 0) {
      html += '<div class="subcard" style="margin-bottom:12px;"><h3>Automated Quality Tools</h3><div class="dag-grid">';
      qResults.forEach((q) => {
        html += '<div class="pkg-card"><div style="display:flex;justify-content:space-between;align-items:center;">' +
          '<strong>' + escapeHtml(q.name) + '</strong><span class="pill pill-' + escapeHtml(q.status) + '">' + escapeHtml(q.status) + '</span></div>' +
          '<div class="pkg-meta">' + escapeHtml(q.preset) + '</div>' +
          '<div style="font-size:0.82rem;">' + escapeHtml(q.summary) + '</div></div>';
      });
      html += '</div></div>';
    }

    if (verdict) {
      html += '<div class="subcard" style="margin-bottom:12px;">' +
        '<h3>Critical Code Reviewer Verdict <span class="pill pill-' + (verdict.approved ? 'passed' : 'failed') + '">' + (verdict.approved ? 'APPROVED' : 'CHANGES REQUESTED') + '</span></h3>' +
        '<p style="font-size:0.86rem;">' + escapeHtml(verdict.summary) + '</p>' +
        '<div style="font-size:0.82rem;color:var(--muted);">' +
        '<p><strong>Simplicity:</strong> ' + escapeHtml(verdict.simplicityAssessment) + '</p>' +
        '<p><strong>Security &amp; Bulkification:</strong> ' + escapeHtml(verdict.securityAndBulkificationAssessment) + '</p>' +
        '<p><strong>Tests &amp; Mocking:</strong> ' + escapeHtml(verdict.testAndMockingAssessment) + '</p>' +
        '</div></div>';

      const issues = verdict.issues || [];
      const filtered = currentReviewFilter === 'all' ? issues : issues.filter((i) => i.severity === currentReviewFilter);
      html += '<div style="display:flex;gap:6px;margin-bottom:10px;align-items:center;">' +
        '<span style="font-size:0.82rem;color:var(--muted);">Filter issues (' + issues.length + '):</span>';
      ['all', 'critical', 'major', 'minor'].forEach((sev) => {
        html += '<button type="button" class="btn-xs ' + (currentReviewFilter === sev ? 'btn-primary' : 'btn-secondary') + ' rev-filter-btn" data-sev="' + sev + '">' + sev.toUpperCase() + '</button>';
      });
      html += '</div>';

      if (filtered.length === 0) {
        html += '<span class="empty-feed">No issues in this category.</span>';
      } else {
        filtered.forEach((iss) => {
          html += '<div class="issue-card sev-' + escapeHtml(iss.severity) + '">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
            '<span><span class="pill pill-' + escapeHtml(iss.severity) + '">' + escapeHtml(iss.severity) + '</span>' +
            '<span class="file-tag">' + escapeHtml(iss.filePath) + '</span></span>' +
            '<span style="font-size:0.76rem;color:var(--muted);">Owner: ' + escapeHtml(iss.ownerRole) + '</span></div>' +
            '<p style="font-size:0.84rem;margin:6px 0 4px;">' + escapeHtml(iss.description) + '</p>' +
            '<div style="font-size:0.8rem;color:var(--status-success-text);"><strong>Fix:</strong> ' + escapeHtml(iss.recommendation) + '</div>' +
            '</div>';
        });
      }
    }
    reviewPanel.innerHTML = html;
    reviewPanel.querySelectorAll('.rev-filter-btn').forEach((b) => {
      b.addEventListener('click', () => {
        currentReviewFilter = b.dataset.sev;
        renderReview();
      });
    });
  }

  function renderEvalsPanel() {
    if (!evalsPanel) return;
    const countEl = document.getElementById('tabCountEvals');
    if (countEl) countEl.textContent = String(evalScenarios.length || 6);

    const activeProv = (quickProviderSelect && quickProviderSelect.value) || currentConfig.provider || 'copilot';
    let html = '<div class="subcard" style="margin-bottom:14px;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">' +
      '<div><h3 style="margin:0;">Salesforce SDD Benchmark Suite (100-Point Rubric)</h3>' +
      '<div style="font-size:0.8rem;color:var(--muted);margin-top:2px;">Runs isolated SFDX workspaces headlessly and scores Pipeline/Review (30p), Metadata XML Pre-Flight (25p), Best Practices (25p), and Domain Checks (20p).</div></div>' +
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
      '<button type="button" class="btn-primary btn-sm" id="runAllEvalsBtn" ' + (isEvalRunning ? 'disabled' : '') + '>' +
      (isEvalRunning ? '⏳ Running Benchmarks...' : '▶ Run All (' + evalScenarios.length + ')') + '</button>' +
      '<button type="button" class="btn-secondary btn-sm" id="runSelectedEvalsBtn" ' + (isEvalRunning || selectedEvalIds.size === 0 ? 'disabled' : '') + '>▶ Run Selected (' + selectedEvalIds.size + ')</button>' +
      '</div></div>';

    if (isEvalRunning || evalProgressMsg) {
      html += '<div class="status-bar" style="margin-top:10px;margin-bottom:0;">' +
        '<span>' + escapeHtml(evalProgressMsg || 'Initializing benchmark workspace...') + '</span>' +
        '<span class="pill pill-' + (isEvalRunning ? 'running' : 'passed') + '">' + escapeHtml(activeProv) + '</span></div>';
    }
    html += '</div>';

    if (latestEvalReport && Array.isArray(latestEvalReport.scenarios)) {
      const r = latestEvalReport;
      const cachePct = r.totalInputTokens > 0 ? Math.round((r.totalCacheReadTokens / r.totalInputTokens) * 100) : 0;
      html += '<div class="subcard" style="margin-bottom:14px;border-color:rgba(14,165,233,0.45);">' +
        '<h3>Latest Benchmark Scorecard — ' + r.passedScenarios + '/' + r.totalScenarios + ' Passed (Avg: ' + r.averageScore + '/100)' +
        '<span class="pill pill-' + (r.passedScenarios === r.totalScenarios ? 'passed' : 'failed') + '">Provider: ' + escapeHtml(r.provider) + '</span></h3>' +
        '<div style="font-size:0.81rem;color:var(--muted);margin-bottom:10px;">' +
        'Duration: <strong>' + (r.totalDurationMs / 1000).toFixed(1) + 's</strong> · ' +
        'Tokens: <strong>' + (r.totalInputTokens || 0).toLocaleString() + '</strong> in (' + (r.totalCacheReadTokens || 0).toLocaleString() + ' cached / ' + cachePct + '%) · ' +
        '<strong>' + (r.totalOutputTokens || 0).toLocaleString() + '</strong> out · ' +
        'Timestamp: ' + escapeHtml((r.timestamp || '').slice(0, 19).replace('T', ' ')) + '</div>' +
        '<div class="table-scroll-wrap"><table class="matrix-table"><thead><tr><th>Scenario</th><th>Score</th><th>Pipeline (30)</th><th>XML Gate (25)</th><th>Best Practices (25)</th><th>Domain (20)</th><th>Findings &amp; Checks</th></tr></thead><tbody>';

      r.scenarios.forEach((sc) => {
        const checksHtml = (sc.scenarioAssertions || []).map((a) =>
          '<div>' + (a.passed ? '✅ ' : '❌ ') + escapeHtml(a.name) + '</div>'
        ).join('');
        const warnHtml = [...(sc.preflightFailures || []), ...(sc.bestPracticeFindings || []), ...(sc.error ? [sc.error] : [])]
          .map((w) => '<div style="color:var(--status-danger-text);">' + escapeHtml(w) + '</div>').join('');
        html += '<tr>' +
          '<td><code>' + escapeHtml(sc.scenarioId) + '</code><div style="font-size:0.75rem;color:var(--muted);">' + (sc.durationMs / 1000).toFixed(1) + 's</div></td>' +
          '<td><span class="pill pill-' + (sc.passed ? 'passed' : 'failed') + '">' + sc.score + '/100</span></td>' +
          '<td>' + sc.rubric.pipelineAndReviewPoints + '/30</td>' +
          '<td>' + sc.rubric.metadataPreflightPoints + '/25</td>' +
          '<td>' + sc.rubric.bestPracticesPoints + '/25</td>' +
          '<td>' + sc.rubric.scenarioAssertionsPoints + '/20</td>' +
          '<td style="font-size:0.78rem;">' + checksHtml + warnHtml + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div></div>';
    }

    if (evalScenarios.length === 0) {
      html += '<span class="empty-feed">No benchmark scenarios loaded.</span>';
    } else {
      html += '<div class="role-grid">';
      evalScenarios.forEach((sc) => {
        const checked = selectedEvalIds.has(sc.id) ? 'checked' : '';
        const prevRes = latestEvalReport?.scenarios?.find((x) => x.scenarioId === sc.id);
        const scoreBadge = prevRes
          ? '<span class="pill pill-' + (prevRes.passed ? 'passed' : 'failed') + '">' + prevRes.score + '/100</span>'
          : '<span class="file-tag">' + escapeHtml(sc.domain) + '</span>';

        html += '<div class="role-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">' +
          '<label style="margin:0;display:flex;align-items:center;gap:7px;cursor:pointer;color:var(--text);font-weight:600;">' +
          '<input type="checkbox" class="eval-sc-cb" data-id="' + escapeHtml(sc.id) + '" ' + checked + ' style="width:auto;" />' +
          '<span>' + escapeHtml(sc.title) + '</span></label>' + scoreBadge + '</div>' +
          '<div style="font-size:0.75rem;color:var(--muted);"><code>' + escapeHtml(sc.id) + '</code> · Domain: ' + escapeHtml(sc.domain) + '</div>' +
          '<p style="font-size:0.81rem;margin:2px 0 6px;color:var(--text-secondary);">' + escapeHtml(sc.featureRequest) + '</p>' +
          '<div style="display:flex;gap:6px;margin-top:auto;flex-wrap:wrap;">' +
          '<button type="button" class="btn-primary btn-xs eval-run-one-btn" data-id="' + escapeHtml(sc.id) + '" ' + (isEvalRunning ? 'disabled' : '') + '>▶ Run Scenario</button>' +
          '<button type="button" class="btn-secondary btn-xs eval-use-prompt-btn" data-id="' + escapeHtml(sc.id) + '">Use Prompt in Workflow</button>' +
          '</div></div>';
      });
      html += '</div>';
    }

    evalsPanel.innerHTML = html;

    evalsPanel.querySelectorAll('.eval-sc-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.id;
        if (cb.checked) selectedEvalIds.add(id);
        else selectedEvalIds.delete(id);
        renderEvalsPanel();
      });
    });

    const triggerEvalRun = (ids) => {
      const prov = (quickProviderSelect && quickProviderSelect.value) || currentConfig.provider || 'copilot';
      sendToHost('run_eval', {
        scenarioIds: ids,
        provider: prov,
        modelOverride: modelOverrideInput?.value?.trim() || undefined,
      });
    };

    const runAllBtn = document.getElementById('runAllEvalsBtn');
    if (runAllBtn) runAllBtn.onclick = () => triggerEvalRun(evalScenarios.map((s) => s.id));

    const runSelBtn = document.getElementById('runSelectedEvalsBtn');
    if (runSelBtn) runSelBtn.onclick = () => triggerEvalRun(Array.from(selectedEvalIds));

    evalsPanel.querySelectorAll('.eval-run-one-btn').forEach((btn) => {
      btn.addEventListener('click', () => triggerEvalRun([btn.dataset.id]));
    });

    evalsPanel.querySelectorAll('.eval-use-prompt-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sc = evalScenarios.find((s) => s.id === btn.dataset.id);
        if (sc) {
          selectFlowMode('sdd');
          navigateTo('launcher');
          featureInput.value = sc.featureRequest;
          featureInput.focus();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
    });
  }

  function syncStructuredViews() {
    renderOverview();
    renderDag();
    renderTests();
    renderReview();
    renderToolsPanel();
    renderEvalsPanel();
  }

  function setBadge(state, text) {
    statusDot.className = 'dot ' + state;
    statusBadge.textContent = text;
    if (sidebarStatusDot) sidebarStatusDot.className = 'dot ' + state;
    if (sidebarSystemStatus) sidebarSystemStatus.textContent = text;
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

  function pushAgentActivity(item) {
    const idx = agentActivities.findIndex((a) => a.id === item.id);
    if (idx !== -1) agentActivities[idx] = item;
    else {
      agentActivities.push(item);
      if (agentActivities.length > 200) agentActivities = agentActivities.slice(-200);
    }
    renderLiveActivityStream();
  }

  function renderLiveActivityStream() {
    if (!liveActivityStream) return;
    const roleFilter = feedRoleFilter ? feedRoleFilter.value : 'all';
    const filtered = agentActivities.filter((a) => roleFilter === 'all' || a.role === roleFilter);
    if (liveActivityCount) liveActivityCount.textContent = String(filtered.length);
    if (filtered.length === 0) {
      liveActivityStream.innerHTML = '<span class="empty-feed">No agent activity matches this filter yet.</span>';
      return;
    }
    liveActivityStream.innerHTML = filtered.map((a) => {
      const time = a.timestamp ? new Date(a.timestamp).toLocaleTimeString([], { hour12: false }) : '';
      const statusCls = a.status === 'running' ? 'status-running' : a.status === 'error' ? 'status-error' : '';
      const pillCls = a.status === 'running' ? 'pill-running' : a.status === 'error' ? 'pill-failed' : 'pill-minor';
      const durText = typeof a.durationMs === 'number' ? ' · ' + a.durationMs + 'ms' : '';
      return '<div class="activity-row ' + statusCls + '">' +
        '<span class="activity-time">' + escapeHtml(time) + '</span>' +
        '<div class="activity-body">' +
        '<div class="activity-head">' +
        '<span class="pill ' + pillCls + '">' + escapeHtml(a.role || 'agent') + '</span>' +
        (a.packageId ? '<code>' + escapeHtml(a.packageId) + '</code>' : '') +
        '<span class="activity-title">' + escapeHtml(a.title) + '</span>' +
        (durText ? '<span class="activity-time">' + escapeHtml(durText) + '</span>' : '') +
        '</div>' +
        (a.detail ? '<div class="activity-detail">' + escapeHtml(a.detail) + '</div>' : '') +
        '</div></div>';
    }).join('');
    if (!feedAutoScroll || feedAutoScroll.checked) {
      liveActivityStream.scrollTop = liveActivityStream.scrollHeight;
    }
  }

  if (feedRoleFilter) {
    feedRoleFilter.addEventListener('change', () => renderLiveActivityStream());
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
    notifyHumanGate(ev.title);
    gateTitle.textContent = ev.title;
    gateMinimizedTitle.textContent = ev.title;
    gateDescription.innerHTML = renderMarkdown(ev.description || '');
    gateExtra.innerHTML = '';
    gateExtra.classList.add('hidden');
    gateChoices.innerHTML = '';
    gateActions.innerHTML = '';
    gateCustomWrap.classList.add('hidden');
    gateFeedbackWrap.classList.add('hidden');
    gateChoices.classList.add('hidden');

    if (ev.isDeployGate) {
      gateExtra.classList.remove('hidden');
      const testsOk = (activeSpec?.testerReports || []).every((r) => r.passed);
      const revOk = activeSpec?.reviewVerdict?.approved;
      const checklist = '<div class="subcard" style="margin-bottom:10px;"><h3>Pre-Flight Deployment Checklist</h3>' +
        '<div style="font-size:0.83rem;">' +
        '<div>' + (testsOk ? '✅' : '⚠️') + ' Apex Tests &amp; Validation</div>' +
        '<div>' + (revOk ? '✅' : '⚠️') + ' Critical Code Reviewer Approval</div>' +
        '<div>' + (activeSpec?.qualityResults?.some((q) => q.status === 'findings' || q.status === 'error') ? '⚠️' : '✅') + ' Quality Gates</div>' +
        '</div></div>';
      gateExtra.innerHTML = checklist;
    }

    if ((ev.kind === 'review' || ev.kind === 'approval') && !ev.isDeployGate && rawFeed.trim().length > 0) {
      gateSpecPreview.innerHTML = renderMarkdown(rawFeed);
      gateSpecPreview.classList.remove('hidden');
      const headings = gateSpecPreview.querySelectorAll('h3');
      if (headings.length > 0) headings[headings.length - 1].scrollIntoView({ block: 'start' });
      else gateSpecPreview.scrollTop = gateSpecPreview.scrollHeight;
    } else {
      gateSpecPreview.innerHTML = '';
      gateSpecPreview.classList.add('hidden');
    }

    if (ev.kind === 'approval') {
      const approveBtn = document.createElement('button');
      approveBtn.className = 'btn-success';
      approveBtn.textContent = ev.isDeployGate ? 'Approve & Select Target Org' : 'Approve & Continue';
      approveBtn.onclick = () => sendToHost('gate', { gateId: ev.gateId, value: true });

      const rejectBtn = document.createElement('button');
      rejectBtn.className = 'btn-danger';
      rejectBtn.textContent = ev.isDeployGate ? 'Skip Deployment' : 'Cancel';
      rejectBtn.onclick = () => sendToHost('gate', { gateId: ev.gateId, value: false });

      gateActions.append(approveBtn, rejectBtn);
    } else if (ev.kind === 'review') {
      gateFeedbackWrap.classList.remove('hidden');
      gateFeedbackInput.value = '';
      gateFeedbackInput.placeholder = ev.isDeployGate
        ? 'Optional extra instructions (leave blank to automatically read comments from the GitHub PR)...'
        : 'Describe what should be changed, added, or clarified...';

      const approveBtn = document.createElement('button');
      approveBtn.className = 'btn-success';
      approveBtn.textContent = ev.isDeployGate ? 'Approve & Select Target Org' : 'Approve & Continue';
      approveBtn.onclick = () => sendToHost('gate', { gateId: ev.gateId, value: { action: 'approve' } });

      const reviseBtn = document.createElement('button');
      reviseBtn.className = 'btn-primary';
      reviseBtn.textContent = ev.isDeployGate
        ? 'Request Changes (Read PR Comments)'
        : 'Request Changes (Send Feedback)';
      reviseBtn.onclick = () => {
        const feedback = gateFeedbackInput.value.trim();
        if (!feedback && !ev.isDeployGate) {
          gateFeedbackInput.focus();
          showToast('Please enter feedback describing what should be revised.', 'error');
          return;
        }
        sendToHost('gate', { gateId: ev.gateId, value: { action: 'revise', feedback } });
      };

      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'btn-danger';
      cancelBtn.textContent = ev.isDeployGate ? 'Skip Deployment' : 'Cancel';
      cancelBtn.onclick = () => sendToHost('gate', { gateId: ev.gateId, value: { action: 'cancel' } });

      gateActions.append(approveBtn, reviseBtn, cancelBtn);
    } else {
      let selected = ev.defaultValue || '';
      const choices = ev.choices || [];
      const prodWarn = document.createElement('div');
      prodWarn.className = 'prod-banner hidden';
      prodWarn.textContent = 'WARNING: This looks like a Production Salesforce org. Verify your diff and Apex tests before confirming deployment!';
      if (ev.isOrgSelectionGate) {
        gateExtra.classList.remove('hidden');
        gateExtra.appendChild(prodWarn);
        if (isLikelyProdOrg(selected)) prodWarn.classList.remove('hidden');
      }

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
            if (ev.isOrgSelectionGate) {
              prodWarn.classList.toggle('hidden', !isLikelyProdOrg(c));
            }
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

  function renderUsageBar() {
    if (!usageBar) return;
    if (!usageSummary || usageSummary.totalCalls === 0) {
      usageBar.classList.add('hidden');
      return;
    }
    usageBar.classList.remove('hidden');
    const rows = Object.values(usageSummary.byAgent || {}).map((a) =>
      '<tr><td>' + escapeHtml(a.key) + '</td><td>' + escapeHtml(a.model || '-') + '</td><td>' +
      a.inputTokens.toLocaleString() + '</td><td>' + a.cacheReadTokens.toLocaleString() + '</td><td>' +
      a.outputTokens.toLocaleString() + '</td><td>' + a.aiCredits.toFixed(4) + '</td></tr>'
    ).join('');
    usageBar.innerHTML =
      '<div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">' +
      '<span><strong>Usage:</strong> ' + usageSummary.totalInputTokens.toLocaleString() + ' in · ' +
      usageSummary.totalCacheReadTokens.toLocaleString() + ' cached · ' +
      usageSummary.totalOutputTokens.toLocaleString() + ' out · <strong>' +
      usageSummary.totalAiCredits.toFixed(4) + ' credits</strong>' +
      (usageSummary.maxCreditsPerRun !== undefined ? ' / ' + usageSummary.maxCreditsPerRun : '') +
      '</span></div>' +
      (rows ? '<details style="margin-top:6px;"><summary style="cursor:pointer;color:var(--muted);">Per-Agent Usage</summary>' +
        '<table class="usage-table"><thead><tr><th>Agent</th><th>Model</th><th>Input</th><th>Cache</th><th>Output</th><th>Credits</th></tr></thead><tbody>' +
        rows + '</tbody></table></details>' : '');
  }

  function renderContextWindowPanel() {
    if (!contextPanel) return;
    const list = Array.from(contextWindows.values());
    const countEl = document.getElementById('tabCountContext');
    if (countEl) countEl.textContent = String(list.length);
    if (list.length === 0) {
      contextPanel.innerHTML = '<span class="empty-feed">No context window metrics yet.</span>';
      return;
    }
    contextPanel.innerHTML = list.map((cw) => {
      const total = Math.max(1, cw.totalTokens);
      const s = cw.segments || {};
      const pct = (n) => ((n || 0) / total * 100).toFixed(1) + '%';
      return '<div class="cw-card">' +
        '<div style="display:flex;justify-content:space-between;"><strong>' + escapeHtml(cw.role + (cw.packageId ? ':' + cw.packageId : '')) +
        '</strong><span>' + total.toLocaleString() + ' tokens' + (cw.maxPromptTokens ? ' / ' + cw.maxPromptTokens.toLocaleString() : '') +
        (cw.calibrated ? ' (calibrated)' : ' (estimated)') + '</span></div>' +
        '<div class="cw-bar">' +
        '<div class="cw-seg-system" style="width:' + pct(s.system) + '" title="System: ' + (s.system || 0) + '"></div>' +
        '<div class="cw-seg-tools" style="width:' + pct(s.tools) + '" title="Tools: ' + (s.tools || 0) + '"></div>' +
        '<div class="cw-seg-user" style="width:' + pct(s.user) + '" title="User: ' + (s.user || 0) + '"></div>' +
        '<div class="cw-seg-assistant" style="width:' + pct(s.assistant) + '" title="Assistant: ' + (s.assistant || 0) + '"></div>' +
        '<div class="cw-seg-toolResults" style="width:' + pct(s.toolResults) + '" title="Tool Results: ' + (s.toolResults || 0) + '"></div>' +
        '</div>' +
        '<div class="cw-legend">' +
        '<span>■ System: ' + (s.system || 0) + '</span>' +
        '<span>■ Tools: ' + (s.tools || 0) + '</span>' +
        '<span>■ User: ' + (s.user || 0) + '</span>' +
        '<span>■ Assistant: ' + (s.assistant || 0) + '</span>' +
        '<span>■ Tool Results: ' + (s.toolResults || 0) + '</span>' +
        '</div></div>';
    }).join('');
  }

  function renderSettingsModal(cfg, modelOverride) {
    currentConfig = cfg || { provider: 'copilot', reviewer: { qualityTools: [] } };
    const prov = currentConfig.provider || 'copilot';
    if (providerSelect) providerSelect.value = prov;
    if (quickProviderSelect) quickProviderSelect.value = prov;
    const models = currentConfig.models || {};
    if (tierFastModelInput) tierFastModelInput.value = models.fast || '';
    if (tierStandardModelInput) tierStandardModelInput.value = models.standard || '';
    if (tierReasoningModelInput) tierReasoningModelInput.value = models.reasoning || '';
    if (orgStrategySelect) orgStrategySelect.value = currentConfig.orgStrategy || 'shared-sandbox';
    const validation = currentConfig.validation || {};
    if (minCoverageInput) minCoverageInput.value = String(validation.minApexCoveragePct ?? 75);
    if (enforcePreflightCheckbox) enforcePreflightCheckbox.checked = validation.enforceLocalMetadataPreflight !== false;
    if (enforceLwcJestCheckbox) enforceLwcJestCheckbox.checked = validation.enforceLwcJest !== false;
    if (runLocalTestsCheckbox) runLocalTestsCheckbox.checked = Boolean(validation.runLocalTestsOnMetadataChanges);
    const retries = currentConfig.retries || {};
    retryJsonInput.value = String(retries.jsonSchemaAttempts ?? 3);
    retryDevTestInput.value = String(retries.devTestCycles ?? 3);
    retryReviewRoundsInput.value = String(retries.reviewRounds ?? 2);
    retryReviewRepairInput.value = String(retries.reviewRepairCycles ?? 2);
    const budgets = currentConfig.budgets || {};
    if (budgetToolCallsInput) budgetToolCallsInput.value = String(budgets.maxToolCallsPerAgent ?? 40);
    if (budgetCreditsInput) budgetCreditsInput.value = budgets.maxCreditsPerRun !== undefined ? String(budgets.maxCreditsPerRun) : '';
    const sandbox = currentConfig.sandbox || {};
    if (sandboxEnabledCheckbox) sandboxEnabledCheckbox.checked = sandbox.enabled !== false;
    if (sandboxConfineChildrenCheckbox) {
      sandboxConfineChildrenCheckbox.checked = sandbox.sandboxMcpServers !== false && sandbox.sandboxLspServers !== false && sandbox.sandboxExtensions !== false;
    }
    if (sandboxDevToolsCheckbox) sandboxDevToolsCheckbox.checked = sandbox.allowDevToolAccess !== false;
    if (sandboxAllowBypassCheckbox) sandboxAllowBypassCheckbox.checked = Boolean(sandbox.allowBypass);
    modelOverrideInput.value = modelOverride || '';
    const tools = currentConfig.reviewer?.qualityTools || [];
    settingsToolsList.innerHTML = '';
    if (tools.length === 0) {
      settingsToolsList.innerHTML = '<p class="empty-feed">No quality tools configured yet in sf-sdd.config.json.</p>';
    } else {
      tools.forEach((tool, idx) => {
        const card = document.createElement('div');
        card.className = 'subcard';
        card.style.marginBottom = '10px';
        card.innerHTML =
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
          '<strong>' + escapeHtml(tool.name) + ' <code>(' + escapeHtml(tool.preset) + ')</code></strong>' +
          '<label style="display:inline-flex;align-items:center;gap:6px;margin:0;cursor:pointer;">' +
          '<input type="checkbox" class="cfg-tool-enabled" data-idx="' + idx + '" ' + (tool.enabled ? 'checked' : '') + ' style="width:auto;" /> Enabled</label>' +
          '</div>' +
          '<div style="margin-top:6px;font-size:0.8rem;color:var(--muted);">' +
          '<label style="display:inline-flex;align-items:center;gap:6px;margin:0;cursor:pointer;">' +
          '<input type="checkbox" class="cfg-tool-autorun" data-idx="' + idx + '" ' + (tool.autoRunBeforeReview ? 'checked' : '') + ' style="width:auto;" /> Auto-run before Critical Code Review</label>' +
          '</div>';
        settingsToolsList.appendChild(card);
      });
    }
  }

  function activateSettingsTab(tabKey) {
    document.querySelectorAll('.settings-tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.settingsTab === tabKey));
    document.querySelectorAll('.settings-tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'settings-panel-' + tabKey));
  }

  settingsBtn.addEventListener('click', async () => {
    activateSettingsTab('llm');
    if (TRANSPORT === 'vscode') {
      sendToHost('get_config', {});
    } else {
      const r = await fetch('/api/config');
      if (r.ok) {
        const data = await r.json();
        renderSettingsModal(data.config, data.modelOverride);
      }
    }
    settingsBackdrop.classList.remove('hidden');
  });

  [closeSettingsBtn, cancelSettingsBtn].forEach((b) => b.addEventListener('click', () => settingsBackdrop.classList.add('hidden')));
  settingsBackdrop.addEventListener('click', (e) => {
    if (e.target === settingsBackdrop) settingsBackdrop.classList.add('hidden');
  });

  document.querySelectorAll('.settings-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => activateSettingsTab(btn.dataset.settingsTab));
  });

  const openSandboxesFromSettingsBtn = document.getElementById('openSandboxesFromSettingsBtn');
  if (openSandboxesFromSettingsBtn) {
    openSandboxesFromSettingsBtn.addEventListener('click', () => {
      settingsBackdrop.classList.add('hidden');
      navigateTo('sandboxes');
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (settingsBackdrop && !settingsBackdrop.classList.contains('hidden')) {
      settingsBackdrop.classList.add('hidden');
      return;
    }
    if (gateBackdrop && !gateBackdrop.classList.contains('hidden') && minimizeGateBtn) {
      minimizeGateBtn.click();
      return;
    }
    if (projectBar && !projectBar.classList.contains('hidden') && projectWarning && projectWarning.classList.contains('hidden')) {
      projectBar.classList.add('hidden');
    }
  });

  if (quickProviderSelect) {
    quickProviderSelect.addEventListener('change', () => {
      currentConfig.provider = quickProviderSelect.value;
      if (providerSelect) providerSelect.value = quickProviderSelect.value;
      renderEvalsPanel();
    });
  }

  saveSettingsBtn.addEventListener('click', async () => {
    if (providerSelect) {
      currentConfig.provider = providerSelect.value || 'copilot';
      if (quickProviderSelect) quickProviderSelect.value = currentConfig.provider;
    }
    const fastM = tierFastModelInput?.value?.trim();
    const stdM = tierStandardModelInput?.value?.trim();
    const reasM = tierReasoningModelInput?.value?.trim();
    if (fastM || stdM || reasM) {
      currentConfig.models = {
        ...(fastM ? { fast: fastM } : {}),
        ...(stdM ? { standard: stdM } : {}),
        ...(reasM ? { reasoning: reasM } : {}),
      };
    } else {
      delete currentConfig.models;
    }
    if (orgStrategySelect) {
      currentConfig.orgStrategy = orgStrategySelect.value || 'shared-sandbox';
    }
    currentConfig.validation = {
      ...(currentConfig.validation || {}),
      minApexCoveragePct: Math.max(0, Math.min(100, Number(minCoverageInput?.value ?? 75))),
      enforceLocalMetadataPreflight: enforcePreflightCheckbox ? enforcePreflightCheckbox.checked : true,
      enforceLwcJest: enforceLwcJestCheckbox ? enforceLwcJestCheckbox.checked : true,
      runLocalTestsOnMetadataChanges: runLocalTestsCheckbox ? runLocalTestsCheckbox.checked : false,
    };
    currentConfig.retries = {
      jsonSchemaAttempts: Math.max(1, Math.min(10, Number(retryJsonInput.value) || 3)),
      devTestCycles: Math.max(1, Math.min(10, Number(retryDevTestInput.value) || 3)),
      reviewRounds: Math.max(1, Math.min(5, Number(retryReviewRoundsInput.value) || 2)),
      reviewRepairCycles: Math.max(1, Math.min(10, Number(retryReviewRepairInput.value) || 2)),
    };
    const maxCreditsRaw = budgetCreditsInput ? budgetCreditsInput.value.trim() : '';
    currentConfig.budgets = {
      maxToolCallsPerAgent: Math.max(1, Math.min(1000, Number(budgetToolCallsInput?.value) || 40)),
      ...(maxCreditsRaw !== '' ? { maxCreditsPerRun: Math.max(0, Number(maxCreditsRaw) || 0) } : {}),
    };
    const tools = currentConfig.reviewer?.qualityTools || [];
    settingsToolsList.querySelectorAll('.cfg-tool-enabled').forEach((cb) => {
      const idx = Number(cb.dataset.idx);
      if (tools[idx]) tools[idx].enabled = cb.checked;
    });
    settingsToolsList.querySelectorAll('.cfg-tool-autorun').forEach((cb) => {
      const idx = Number(cb.dataset.idx);
      if (tools[idx]) tools[idx].autoRunBeforeReview = cb.checked;
    });
    const payload = { config: currentConfig, modelOverride: modelOverrideInput.value.trim() || undefined };
    if (TRANSPORT === 'vscode') {
      sendToHost('save_config', payload);
      settingsBackdrop.classList.add('hidden');
      showToast('Settings saved', 'success');
    } else {
      const r = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (r.ok) {
        settingsBackdrop.classList.add('hidden');
        showToast('Settings saved to sf-sdd.config.json', 'success');
      } else {
        const err = await r.json().catch(() => ({}));
        showToast(err.error || 'Failed to save config.', 'error');
      }
    }
  });

  function handleEvent(ev) {
    switch (ev.type) {
      case 'context':
        if (startupOverlay) startupOverlay.classList.add('hidden');
        workspaceLabel.textContent = ev.workspaceRoot || 'No folder selected';
        workspacePathInput.value = ev.workspaceRoot || '';
        const missingSfProject = ev.isSalesforceProject === false;
        projectWarning.classList.toggle('hidden', !missingSfProject);
        if (TRANSPORT !== 'vscode') {
          projectBar.classList.toggle('hidden', !missingSfProject);
        }
        orgSelect.innerHTML = '<option value="">Ask during workflow / Offline mode</option>';
        (ev.orgs || []).forEach((o) => {
          const opt = document.createElement('option');
          opt.value = o.alias || o.username;
          opt.textContent = o.alias ? o.alias + ' (' + o.type + ')' : o.username;
          orgSelect.appendChild(opt);
        });
        renderOrgPills(ev.orgs || []);
        branchSelect.innerHTML = '<option value="">Ask during workflow</option>';
        (ev.branches || []).forEach((b) => {
          const opt = document.createElement('option');
          opt.value = b;
          opt.textContent = b;
          if (b === ev.currentBranch) opt.selected = true;
          branchSelect.appendChild(opt);
        });
        if (ev.qualityConfig) {
          currentConfig = ev.qualityConfig;
          if (quickProviderSelect && currentConfig.provider) {
            quickProviderSelect.value = currentConfig.provider;
          }
          renderSandboxPage(currentConfig.sandbox);
        }
        if (Array.isArray(ev.evalScenarios)) {
          evalScenarios = ev.evalScenarios;
          if (selectedEvalIds.size === 0) {
            evalScenarios.forEach((s) => selectedEvalIds.add(s.id));
          }
        }
        if (ev.latestEvalReport) {
          latestEvalReport = ev.latestEvalReport;
        }
        activeSpecId = null;
        activeSpec = null;
        if (Array.isArray(ev.improvements)) {
          setImprovements(ev.improvements);
        }
        renderSpecHistory(ev.specs || []);
        syncStructuredViews();
        break;
      case 'improvements_updated':
        setImprovements(ev.proposals || []);
        break;
      case 'evaluation_started': {
        const badge = document.getElementById('impEvalStatus');
        if (badge) {
          badge.textContent = 'Evaluating run...';
          badge.classList.remove('hidden');
        }
        break;
      }
      case 'evaluation_finished': {
        const badge = document.getElementById('impEvalStatus');
        if (badge) badge.classList.add('hidden');
        if (typeof ev.proposalsAdded === 'number' && ev.proposalsAdded > 0) {
          showToast('Post-run evaluation added ' + ev.proposalsAdded + ' improvement proposal(s)', 'info');
        }
        break;
      }
      case 'config_loaded':
        renderSettingsModal(ev.config, ev.modelOverride);
        break;
      case 'specs_updated':
        renderSpecHistory(ev.specs || []);
        break;
      case 'spec_loaded':
      case 'spec_updated':
        if (ev.spec) {
          activeSpecId = ev.spec.id;
          activeSpec = ev.spec;
          renderSpecHistory(currentSpecs);
          syncStructuredViews();
          const stageToStep = {
            'business-developer': 0,
            'architect': 1,
            'branch-and-sync': 2,
            'development-and-test': 3,
            'review': 5,
            'deploy': 6,
            'completed': 6,
          };
          if (ev.spec.currentStage && ev.spec.currentStage in stageToStep) {
            updateStepper(stageToStep[ev.spec.currentStage]);
          }
          if (ev.type === 'spec_loaded') {
            feedStarted = true;
            rawFeed = ev.spec.transcript || ('### ' + ev.spec.featureTitle + '\\n\\n' + ev.spec.featureRequest);
            feed.innerHTML = renderMarkdown(rawFeed);
            liveStatus.textContent = 'Viewing spec: ' + ev.spec.featureTitle + ' (' + ev.spec.status + ')';
            navigateTo('run');
            activateRunTab('feed');
          }
        }
        break;
      case 'snapshot':
        if (startupOverlay) startupOverlay.classList.add('hidden');
        if (ev.rawFeed) {
          feedStarted = true;
          rawFeed = ev.rawFeed;
          feed.innerHTML = renderMarkdown(rawFeed);
        }
        if (ev.activeSpec) {
          activeSpec = ev.activeSpec;
          activeSpecId = ev.activeSpec.id;
        }
        (ev.packageStatuses || []).forEach((ps) => packageStatuses.set(ps.packageId, ps));
        toolActivities = ev.toolActivities || [];
        agentActivities = ev.agentActivities || [];
        renderLiveActivityStream();
        modelUsages.clear();
        (ev.modelUsages || []).forEach((m) => modelUsages.set(m.role + ':' + (m.packageId || ''), m));
        renderToolsPanel();
        if (ev.cycle) {
          currentCycle = ev.cycle;
          cycleBadge.textContent = 'Cycle ' + ev.cycle.cycle + '/' + ev.cycle.maxCycles;
          cycleBadge.classList.remove('hidden');
        }
        if (ev.isRunning) {
          startBtn.disabled = true;
          stopBtn.classList.remove('hidden');
          setBadge('running', 'Running');
          if (ev.stageIndex >= 0) updateStepper(ev.stageIndex);
          if (ev.liveStatus) liveStatus.textContent = ev.liveStatus;
        }
        if (ev.activeGate) showGate(ev.activeGate);
        syncStructuredViews();
        break;
      case 'run_started':
        if (ev.resumeSpecId) {
          activeSpecId = ev.resumeSpecId;
          renderSpecHistory(currentSpecs);
        } else {
          activeSpecId = null;
          activeSpec = null;
          selectedDagPkgId = null;
          currentStep = -1;
          document.querySelectorAll('.step').forEach((el) => el.classList.remove('active', 'done'));
          syncStructuredViews();
        }
        packageStatuses.clear();
        toolActivities = [];
        agentActivities = [];
        renderLiveActivityStream();
        modelUsages.clear();
        renderToolsPanel();
        cycleBadge.classList.add('hidden');
        startBtn.disabled = true;
        stopBtn.classList.remove('hidden');
        feedStarted = false;
        rawFeed = '';
        feed.innerHTML = '<span class="empty-feed">Starting workflow...</span>';
        setBadge('running', 'Running');
        navigateTo('run');
        activateRunTab('feed');
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          Notification.requestPermission().catch(() => {});
        }
        break;
      case 'status':
        setBadge('running', 'Running');
        liveStatus.textContent = ev.message;
        updateStepper(ev.stageIndex);
        pushAgentActivity({
          id: 'status-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          timestamp: new Date().toISOString(),
          role: 'orchestrator',
          kind: 'status',
          status: 'done',
          title: ev.message,
        });
        break;
      case 'cycle_update':
        currentCycle = { cycle: ev.cycle, maxCycles: ev.maxCycles };
        cycleBadge.textContent = 'Cycle ' + ev.cycle + '/' + ev.maxCycles;
        cycleBadge.classList.remove('hidden');
        break;
      case 'package_status':
        packageStatuses.set(ev.packageId, ev);
        renderDag();
        pushAgentActivity({
          id: 'pkg-' + ev.packageId + '-' + ev.cycle,
          timestamp: new Date().toISOString(),
          role: ev.kind,
          packageId: ev.packageId,
          kind: 'package',
          status: ev.status === 'running' ? 'running' : ev.status === 'failed' ? 'error' : 'done',
          title: ev.title + ' (' + ev.status + ')',
          detail: ev.errorSummary,
        });
        break;
      case 'tool_activity': {
        const idx = toolActivities.findIndex((t) => t.id === ev.id);
        if (idx !== -1) toolActivities[idx] = ev;
        else toolActivities.push(ev);
        renderToolsPanel();
        pushAgentActivity({
          id: 'tool-' + ev.id,
          timestamp: ev.timestamp,
          role: ev.role,
          packageId: ev.packageId,
          kind: 'tool',
          status: ev.status,
          title: ev.toolName,
          detail: ev.summary,
          durationMs: ev.durationMs,
        });
        break;
      }
      case 'model_used':
        modelUsages.set(ev.role + ':' + (ev.packageId || ''), ev);
        renderToolsPanel();
        if (ev.packageId) renderDag();
        pushAgentActivity({
          id: 'model-' + ev.role + '-' + (ev.packageId || '') + '-' + ev.timestamp,
          timestamp: ev.timestamp,
          role: ev.role,
          packageId: ev.packageId,
          kind: 'model',
          status: 'done',
          title: 'Model: ' + ev.model + ' (' + ev.tier + ')',
        });
        break;
      case 'agent_activity':
        if (ev.item) pushAgentActivity(ev.item);
        break;
      case 'workflow_usage':
        usageSummary = ev.usage;
        renderUsageBar();
        break;
      case 'context_window':
        contextWindows.set(ev.breakdown.role + ':' + (ev.breakdown.packageId || ''), ev.breakdown);
        renderContextWindowPanel();
        break;
      case 'markdown':
        appendFeed(ev.chunk);
        break;
      case 'gate_request':
        showGate(ev);
        break;
      case 'gate_resolved':
        clearGateNotification();
        gateBackdrop.classList.add('hidden');
        gateMinimizedBar.classList.add('hidden');
        setBadge('running', 'Running');
        break;
      case 'eval_started':
        isEvalRunning = true;
        evalProgressMsg = 'Running ' + (ev.scenarioIds?.length || 0) + ' benchmark scenario(s) on ' + (ev.provider || 'copilot') + '...';
        startBtn.disabled = true;
        setBadge('running', 'Running Evals');
        renderEvalsPanel();
        break;
      case 'eval_progress':
        evalProgressMsg = ev.message || '';
        liveStatus.textContent = ev.message || 'Running benchmark...';
        renderEvalsPanel();
        break;
      case 'eval_finished':
        isEvalRunning = false;
        startBtn.disabled = false;
        if (ev.report) {
          latestEvalReport = ev.report;
          evalProgressMsg = 'Completed: ' + ev.report.passedScenarios + '/' + ev.report.totalScenarios + ' passed (Avg ' + ev.report.averageScore + '/100)' +
            (ev.markdownPath ? ' · Saved to ' + ev.markdownPath : '');
          setBadge('done', 'Evals Done');
          liveStatus.textContent = evalProgressMsg;
        } else {
          evalProgressMsg = 'Benchmark error: ' + (ev.error || 'Unknown error');
          setBadge('error', 'Eval Failed');
          liveStatus.textContent = evalProgressMsg;
        }
        renderEvalsPanel();
        break;
      case 'run_finished':
        clearGateNotification();
        gateBackdrop.classList.add('hidden');
        gateMinimizedBar.classList.add('hidden');
        startBtn.disabled = false;
        stopBtn.classList.add('hidden');
        if (ev.success) {
          setBadge('done', 'Completed');
          liveStatus.textContent = 'Workflow completed.';
          document.querySelectorAll('.step').forEach((el) => {
            if (el.classList.contains('active')) {
              el.classList.remove('active');
              el.classList.add('done');
            }
          });
        } else if (ev.aborted) {
          setBadge('waiting', 'Aborted');
          liveStatus.textContent = 'Workflow aborted by user.';
          appendFeed('\\n\\n[Aborted] Workflow stopped by user.\\n');
        } else {
          setBadge('error', 'Failed');
          liveStatus.textContent = 'Error: ' + (ev.error || 'Unknown error');
          appendFeed('\\n\\n[Error] ' + (ev.error || 'Unknown error') + '\\n');
        }
        break;
    }
  }

  const workspaceToggleBtn = document.getElementById('workspaceToggleBtn');
  if (TRANSPORT === 'vscode') {
    projectBar.classList.add('hidden');
    if (workspaceToggleBtn) workspaceToggleBtn.style.pointerEvents = 'none';
  } else {
    if (workspaceToggleBtn) {
      workspaceToggleBtn.addEventListener('click', () => {
        projectBar.classList.toggle('hidden');
        if (!projectBar.classList.contains('hidden')) workspacePathInput.focus();
      });
    }
    workspacePathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        setWorkspaceBtn.click();
      }
    });
    setWorkspaceBtn.onclick = async () => {
      const target = workspacePathInput.value.trim();
      if (!target) return;
      const r = await fetch('/api/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceRoot: target }),
      });
      const data = await r.json();
      if (!r.ok) { showToast(data.error || 'Failed to switch project folder.', 'error'); return; }
      handleEvent({ type: 'context', ...data });
      showToast('Workspace switched', 'success');
    };

    browseWorkspaceBtn.onclick = async () => {
      browseWorkspaceBtn.disabled = true;
      browseWorkspaceBtn.textContent = 'Opening...';
      try {
        const r = await fetch('/api/browse-folder', { method: 'POST' });
        const data = await r.json();
        if (!r.ok) { showToast(data.error || 'Failed to browse folder.', 'error'); return; }
        if (!data.cancelled) {
          handleEvent({ type: 'context', ...data });
          showToast('Workspace switched', 'success');
        }
      } finally {
        browseWorkspaceBtn.disabled = false;
        browseWorkspaceBtn.textContent = 'Browse Folder...';
      }
    };
  }

  if (refreshContextBtn) {
    refreshContextBtn.onclick = async () => {
      refreshContextBtn.disabled = true;
      try {
        if (TRANSPORT === 'vscode') {
          sendToHost('ready', {});
        } else {
          const r = await fetch('/api/context');
          if (r.ok) {
            const ctx = await r.json();
            handleEvent({ type: 'context', ...ctx });
          }
        }
      } finally {
        setTimeout(() => { refreshContextBtn.disabled = false; }, 350);
      }
    };
  }

  newSpecBtn.onclick = () => {
    activeSpecId = null;
    activeSpec = null;
    packageStatuses.clear();
    toolActivities = [];
    agentActivities = [];
    renderLiveActivityStream();
    renderToolsPanel();
    cycleBadge.classList.add('hidden');
    renderSpecHistory(currentSpecs);
    syncStructuredViews();
    feedStarted = false;
    rawFeed = '';
    feed.innerHTML = '<span class="empty-feed">No output yet.</span>';
    liveStatus.textContent = 'Ready for a new spec.';
    setBadge('', 'Ready');
    document.querySelectorAll('.step').forEach((el) => el.classList.remove('active', 'done'));
    navigateTo('launcher');
    featureInput.focus();
  };

  startBtn.onclick = () => {
    const modeCfg = FLOW_MODES[selectedFlowMode] || FLOW_MODES['sdd'];
    const featureRequest = featureInput.value.trim();
    if (!featureRequest) {
      showToast('Please describe the task or feature request first.', 'error');
      featureInput.focus();
      return;
    }
    if (modeCfg.isStub) {
      showToast(modeCfg.name + ': ' + (modeCfg.stubMessage || 'Backend endpoint pending.'), 'info');
      return;
    }
    sendToHost('start', {
      featureRequest,
      flowMode: modeCfg.id,
      attachedFiles,
      provider: quickProviderSelect ? quickProviderSelect.value : undefined,
      devOrg: orgSelect.value || undefined,
      baseBranch: branchSelect.value || undefined,
      skipTests: Boolean(skipTestsCheckbox && skipTestsCheckbox.checked),
    });
  };

  stopBtn.onclick = () => {
    stopBtn.disabled = true;
    sendToHost('cancel', {});
    setTimeout(() => { stopBtn.disabled = false; }, 1500);
  };

  // ---- Improvements Inbox ----
  let currentImprovements = [];
  let selectedImprovementId = null;

  const navCountImprovements = document.getElementById('navCountImprovements');
  const improvementsListEl = document.getElementById('improvementsList');
  const improvementDetailEl = document.getElementById('improvementDetail');
  const impSearchInput = document.getElementById('impSearchInput');
  const impStatusFilter = document.getElementById('impStatusFilter');
  const impTypeFilter = document.getElementById('impTypeFilter');
  const impFlowFilter = document.getElementById('impFlowFilter');
  const impRefreshBtn = document.getElementById('impRefreshBtn');

  const IMP_STATUS_LABELS = {
    new: 'New',
    accepted: 'Accepted',
    rejected: 'Rejected',
    implemented: 'Implemented',
  };

  function setImprovements(proposals) {
    currentImprovements = Array.isArray(proposals) ? proposals : [];
    const newCount = currentImprovements.filter((p) => p.status === 'new').length;
    if (navCountImprovements) {
      navCountImprovements.textContent = String(newCount);
      navCountImprovements.classList.toggle('hidden', newCount === 0);
    }
    if (selectedImprovementId && !currentImprovements.some((p) => p.id === selectedImprovementId)) {
      selectedImprovementId = null;
    }
    renderImprovementsInbox();
  }

  async function updateImprovementStatus(id, status, rejectionNote) {
    if (TRANSPORT === 'vscode') return;
    const r = await fetch('/api/improvements', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, status, rejectionNote }),
    });
    if (r.ok) {
      const data = await r.json();
      if (Array.isArray(data.proposals)) {
        setImprovements(data.proposals);
      }
      if (data.appliedSkill && data.appliedSkill.relativePath) {
        const verb = data.appliedSkill.actionApplied === 'updated' ? 'Updated' : 'Created';
        showToast(verb + ' skill: ' + data.appliedSkill.relativePath, 'success');
      } else {
        showToast('Proposal marked as ' + (IMP_STATUS_LABELS[status] || status), 'success');
      }
    } else {
      const err = await r.json().catch(() => ({}));
      showToast(err.error || 'Failed to update proposal', 'error');
    }
  }

  function renderImprovementDetail(p) {
    if (!improvementDetailEl) return;
    improvementDetailEl.innerHTML = '';
    if (!p) {
      const empty = document.createElement('div');
      empty.className = 'empty-feed';
      empty.textContent = 'Select an improvement proposal from the list on the left to inspect details and take action.';
      improvementDetailEl.appendChild(empty);
      return;
    }

    const head = document.createElement('div');
    head.className = 'imp-detail-head';
    const title = document.createElement('h3');
    title.className = 'imp-detail-title';
    title.textContent = p.title;

    const badges = document.createElement('div');
    badges.className = 'imp-detail-badges';
    const statusPill = document.createElement('span');
    statusPill.className = 'pill pill-' + (p.status === 'implemented' ? 'completed' : p.status === 'rejected' ? 'failed' : p.status === 'accepted' ? 'active' : 'open');
    statusPill.textContent = IMP_STATUS_LABELS[p.status] || p.status;

    const prioPill = document.createElement('span');
    prioPill.className = 'pill pill-prio-' + (p.priority || 'medium');
    prioPill.textContent = 'Priority: ' + (p.priority || 'medium');

    const typePill = document.createElement('span');
    typePill.className = 'pill';
    typePill.textContent = p.targetType + (p.targetName ? ' · ' + p.targetName : '');

    const flowPill = document.createElement('span');
    flowPill.className = 'pill';
    flowPill.textContent = p.source?.flowType || 'SDD';

    badges.append(statusPill, prioPill, typePill);
    if (p.skillAction === 'create' || p.skillAction === 'update') {
      const actionPill = document.createElement('span');
      actionPill.className = 'pill ' + (p.skillAction === 'create' ? 'pill-completed' : 'pill-open');
      actionPill.textContent = p.skillAction === 'create' ? 'New Skill' : 'Update Existing Skill';
      badges.appendChild(actionPill);
    }
    badges.appendChild(flowPill);
    head.append(title, badges);

    const sourceWrap = document.createElement('div');
    const sourceLabel = document.createElement('div');
    sourceLabel.className = 'imp-section-label';
    sourceLabel.textContent = 'Source & Run';
    const sourceBar = document.createElement('div');
    sourceBar.className = 'imp-source-bar';
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'imp-link-btn';
    runBtn.textContent = p.source?.runId || 'unknown run';
    runBtn.onclick = async () => {
      if (!p.source?.runId || TRANSPORT === 'vscode') return;
      const r = await fetch('/api/spec?id=' + encodeURIComponent(p.source.runId)).catch(() => null);
      if (r && r.ok) {
        const data = await r.json();
        if (data.spec) handleEvent({ type: 'spec_loaded', spec: data.spec });
      }
    };
    sourceBar.appendChild(document.createTextNode('Run: '));
    sourceBar.appendChild(runBtn);
    if (p.source?.stage) {
      sourceBar.appendChild(document.createTextNode(' · Stage: ' + p.source.stage));
    }
    if (p.source?.featureTitle) {
      sourceBar.appendChild(document.createTextNode(' · ' + p.source.featureTitle));
    }
    sourceWrap.append(sourceLabel, sourceBar);

    const probWrap = document.createElement('div');
    const probLabel = document.createElement('div');
    probLabel.className = 'imp-section-label';
    probLabel.textContent = 'Problem Description';
    const probBody = document.createElement('div');
    probBody.style.fontSize = '0.88rem';
    probBody.style.lineHeight = '1.5';
    probBody.style.color = 'var(--text-secondary)';
    probBody.textContent = p.problemDescription;
    probWrap.append(probLabel, probBody);

    const momentsWrap = document.createElement('div');
    const momentsLabel = document.createElement('div');
    momentsLabel.className = 'imp-section-label';
    momentsLabel.textContent = 'What Happened During the Run (' + (p.frictionMoments?.length || 0) + ')';
    const momentsList = document.createElement('div');
    momentsList.className = 'imp-moments-list';
    (p.frictionMoments || []).forEach((m) => {
      const mEl = document.createElement('div');
      mEl.className = 'imp-moment-item';
      const mHead = document.createElement('div');
      mHead.className = 'imp-moment-head';
      const mSum = document.createElement('span');
      mSum.textContent = m.summary;
      const mTag = document.createElement('span');
      mTag.className = 'pill';
      mTag.textContent = m.kind + (m.role ? ' · ' + m.role : '');
      mHead.append(mSum, mTag);
      const mEv = document.createElement('pre');
      mEv.className = 'imp-moment-evidence';
      mEv.textContent = m.evidence;
      mEl.append(mHead, mEv);
      momentsList.appendChild(mEl);
    });
    momentsWrap.append(momentsLabel, momentsList);

    const patchWrap = document.createElement('div');
    const patchHeader = document.createElement('div');
    patchHeader.className = 'imp-patch-header';
    const patchLabel = document.createElement('div');
    patchLabel.className = 'imp-section-label';
    patchLabel.style.marginBottom = '0';
    patchLabel.textContent = 'Proposed Change';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-secondary btn-xs';
    copyBtn.textContent = 'Copy Proposal';
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(p.proposedChange || '');
        copyBtn.textContent = 'Copied!';
        showToast('Proposal copied to clipboard', 'success');
        setTimeout(() => { copyBtn.textContent = 'Copy Proposal'; }, 1500);
      } catch {}
    };
    patchHeader.append(patchLabel, copyBtn);
    const patchPre = document.createElement('pre');
    patchPre.className = 'imp-patch-block';
    const patchCode = document.createElement('code');
    patchCode.textContent = p.proposedChange || '';
    patchPre.appendChild(patchCode);
    patchWrap.append(patchHeader, patchPre);

    const actionsBar = document.createElement('div');
    actionsBar.className = 'imp-actions-bar';

    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'btn-primary btn-sm';
    acceptBtn.textContent = p.appliedSkillPath
      ? 'Accepted & Applied'
      : p.skillAction === 'update'
        ? 'Accept & Update Skill'
        : p.skillAction === 'create' || p.targetType === 'skill'
          ? 'Accept & Create Skill'
          : 'Accept';
    acceptBtn.disabled = p.status === 'accepted';
    acceptBtn.onclick = () => updateImprovementStatus(p.id, 'accepted');

    const implBtn = document.createElement('button');
    implBtn.type = 'button';
    implBtn.className = 'btn-secondary btn-sm';
    implBtn.textContent = 'Mark Implemented';
    implBtn.disabled = p.status === 'implemented';
    implBtn.onclick = () => updateImprovementStatus(p.id, 'implemented');

    const rejectToggleBtn = document.createElement('button');
    rejectToggleBtn.type = 'button';
    rejectToggleBtn.className = 'btn-danger btn-sm';
    rejectToggleBtn.textContent = 'Reject';

    const rejectRow = document.createElement('div');
    rejectRow.className = 'imp-reject-row hidden';
    const rejectInput = document.createElement('input');
    rejectInput.type = 'text';
    rejectInput.placeholder = 'Optional short note explaining why this proposal is rejected...';
    rejectInput.value = p.rejectionNote || '';
    const rejectConfirmBtn = document.createElement('button');
    rejectConfirmBtn.type = 'button';
    rejectConfirmBtn.className = 'btn-danger btn-sm';
    rejectConfirmBtn.textContent = 'Confirm Reject';
    rejectConfirmBtn.onclick = () => updateImprovementStatus(p.id, 'rejected', rejectInput.value);
    rejectInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        rejectConfirmBtn.click();
      }
    });
    rejectRow.append(rejectInput, rejectConfirmBtn);

    rejectToggleBtn.onclick = () => {
      rejectRow.classList.toggle('hidden');
      if (!rejectRow.classList.contains('hidden')) rejectInput.focus();
    };

    actionsBar.append(acceptBtn, implBtn, rejectToggleBtn);
    if (p.appliedSkillPath) {
      const appliedInfo = document.createElement('div');
      appliedInfo.style.fontSize = '0.8rem';
      appliedInfo.style.color = 'var(--status-success-text)';
      appliedInfo.style.width = '100%';
      appliedInfo.textContent = 'Applied to skill file: ' + p.appliedSkillPath;
      actionsBar.appendChild(appliedInfo);
    }
    if (p.status === 'rejected' && p.rejectionNote) {
      const noteInfo = document.createElement('div');
      noteInfo.style.fontSize = '0.8rem';
      noteInfo.style.color = 'var(--status-danger-text)';
      noteInfo.style.width = '100%';
      noteInfo.textContent = 'Rejection note: ' + p.rejectionNote;
      actionsBar.appendChild(noteInfo);
    }
    actionsBar.appendChild(rejectRow);

    improvementDetailEl.append(head, sourceWrap, probWrap, momentsWrap, patchWrap, actionsBar);
  }

  function renderImprovementsInbox() {
    if (!improvementsListEl) return;
    const statusFilter = impStatusFilter ? impStatusFilter.value : 'new';
    const typeFilter = impTypeFilter ? impTypeFilter.value : 'all';
    const flowFilter = impFlowFilter ? impFlowFilter.value : 'all';
    const query = (impSearchInput ? impSearchInput.value : '').trim().toLowerCase();

    const filtered = currentImprovements.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (typeFilter !== 'all' && p.targetType !== typeFilter) return false;
      if (flowFilter !== 'all' && (p.source?.flowType || 'SDD') !== flowFilter) return false;
      if (query) {
        const hay = ((p.title || '') + ' ' + (p.summary || '') + ' ' + (p.problemDescription || '') + ' ' + (p.source?.runId || '') + ' ' + (p.targetName || '')).toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    improvementsListEl.innerHTML = '';
    if (filtered.length === 0) {
      if (currentImprovements.length === 0) {
        const box = document.createElement('div');
        box.className = 'empty-state-box';
        const msg = document.createElement('span');
        msg.textContent = 'No improvement proposals yet. Proposals appear here automatically after a run finishes with friction or corrections.';
        const cta = document.createElement('button');
        cta.type = 'button';
        cta.className = 'btn-secondary btn-sm';
        cta.textContent = 'Go to Spec History';
        cta.onclick = () => navigateTo('history');
        box.append(msg, cta);
        improvementsListEl.appendChild(box);
      } else {
        const empty = document.createElement('span');
        empty.className = 'empty-feed';
        empty.textContent = 'No improvement proposals match the selected filters.';
        improvementsListEl.appendChild(empty);
      }
      renderImprovementDetail(null);
      return;
    }

    if (!selectedImprovementId || !filtered.some((p) => p.id === selectedImprovementId)) {
      selectedImprovementId = filtered[0].id;
    }

    filtered.forEach((p) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'imp-card' + (p.id === selectedImprovementId ? ' active' : '');
      card.onclick = () => {
        selectedImprovementId = p.id;
        renderImprovementsInbox();
        if (window.innerWidth <= 980 && improvementDetailEl) {
          improvementDetailEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      };

      const top = document.createElement('div');
      top.className = 'imp-card-top';
      const title = document.createElement('div');
      title.className = 'imp-card-title';
      title.textContent = p.title;
      const prio = document.createElement('span');
      prio.className = 'pill pill-prio-' + (p.priority || 'medium');
      prio.textContent = p.priority || 'medium';
      top.append(title, prio);

      const sum = document.createElement('div');
      sum.className = 'imp-card-summary';
      sum.textContent = p.summary;

      const meta = document.createElement('div');
      meta.className = 'imp-card-meta';
      meta.textContent = (IMP_STATUS_LABELS[p.status] || p.status) + ' · ' + p.targetType + ' · ' + (p.source?.flowType || 'SDD') + ' · ' + (p.createdAt || '').slice(0, 10);

      card.append(top, sum, meta);
      improvementsListEl.appendChild(card);
    });

    const selected = filtered.find((p) => p.id === selectedImprovementId) || filtered[0];
    renderImprovementDetail(selected);
  }

  if (impSearchInput) impSearchInput.addEventListener('input', renderImprovementsInbox);
  if (impStatusFilter) impStatusFilter.addEventListener('change', renderImprovementsInbox);
  if (impTypeFilter) impTypeFilter.addEventListener('change', renderImprovementsInbox);
  if (impFlowFilter) impFlowFilter.addEventListener('change', renderImprovementsInbox);
  if (impRefreshBtn) {
    impRefreshBtn.onclick = async () => {
      if (TRANSPORT === 'vscode') return;
      const r = await fetch('/api/improvements').catch(() => null);
      if (r && r.ok) {
        const data = await r.json();
        setImprovements(data.proposals || []);
      }
    };
  }

  if (TRANSPORT === 'vscode') {
    window.addEventListener('message', (msg) => handleEvent(msg.data));
    sendToHost('ready', {});
  } else {
    fetch('/api/context').then((r) => r.json()).then((ctx) => handleEvent({ type: 'context', ...ctx }));
    const es = new EventSource('/api/events');
    es.onmessage = (m) => handleEvent(JSON.parse(m.data));
  }
  `;
}
