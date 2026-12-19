export function getCoreAndNavScript(transport: 'http' | 'vscode'): string {
  return `  const TRANSPORT = '${transport}';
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
  const liveStreamDot = document.getElementById('liveStreamDot');
  const activeNowStrip = document.getElementById('activeNowStrip');
  const jumpLatestBtn = document.getElementById('jumpLatestBtn');
  const jumpLatestCount = document.getElementById('jumpLatestCount');
  const feedRoleFilter = document.getElementById('feedRoleFilter');
  const feedSearchInput = document.getElementById('feedSearchInput');
  const feedKindPills = document.getElementById('feedKindPills');
  const feedErrorCount = document.getElementById('feedErrorCount');
  const toggleExpandToolsBtn = document.getElementById('toggleExpandToolsBtn');
  const feedAutoScroll = document.getElementById('feedAutoScroll');
  const feedSplitGrid = document.getElementById('feedSplitGrid');
  const copyTranscriptBtn = document.getElementById('copyTranscriptBtn');
  const scrollTranscriptBtn = document.getElementById('scrollTranscriptBtn');
  const toggleSplitLayoutBtn = document.getElementById('toggleSplitLayoutBtn');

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
  const addQualityToolPreset = document.getElementById('addQualityToolPreset');
  const addQualityToolBtn = document.getElementById('addQualityToolBtn');
  const opEnabledCheckbox = document.getElementById('opEnabledCheckbox');
  const opAccountInput = document.getElementById('opAccountInput');
  const checkOpBtn = document.getElementById('checkOpBtn');
  const opStatusResult = document.getElementById('opStatusResult');
  const opSecretsList = document.getElementById('opSecretsList');
  const providerSelect = document.getElementById('providerSelect');
  const quickAgentSelect = document.getElementById('quickAgentSelect');
  const quickModelSelect = document.getElementById('quickModelSelect');
  const activeProviderPill = document.getElementById('activeProviderPill');
  const activeProviderLabel = document.getElementById('activeProviderLabel');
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
  let baseTitle = 'Billes Agent Harness';
  let selectedFlowMode = 'sdd';
  let activeRunFlowMode = 'sdd';
  let activeChatGateId = null;

  const interactiveChatBar = document.getElementById('interactiveChatBar');
  const feedSplitGridEl = document.getElementById('feedSplitGrid');
  const stepperEl = document.getElementById('stepper');
  const chatStatusHint = document.getElementById('chatStatusHint');
  const chatInput = document.getElementById('chatInput');
  const chatSendBtn = document.getElementById('chatSendBtn');
  const chatApproveBtn = document.getElementById('chatApproveBtn');
  const chatCancelBtn = document.getElementById('chatCancelBtn');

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
      endpointTag: 'POST /api/start',
      isStub: false,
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
      endpointTag: 'POST /api/start',
      isStub: false,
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
    try { localStorage.setItem('billes-harness-theme', resolved); } catch {}
    if (themeToggleLabel) themeToggleLabel.textContent = resolved === 'light' ? 'Dark Mode' : 'Light Mode';
    if (themeIconSun) themeIconSun.classList.toggle('hidden', resolved !== 'light');
    if (themeIconMoon) themeIconMoon.classList.toggle('hidden', resolved === 'light');
  }

  applyTheme(document.documentElement.getAttribute('data-theme') || 'dark');
  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      const next = current === 'light' ? 'dark' : 'light';
      applyTheme(next);
      sendToHost('theme', { theme: next }).catch(() => {});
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
    const savedCollapsed = localStorage.getItem('billes-harness-sidebar-collapsed') === '1';
    if (savedCollapsed) document.body.classList.add('sidebar-collapsed');
    syncSidebarCollapseUi(savedCollapsed);
  } catch {}
  if (collapseSidebarBtn) {
    collapseSidebarBtn.addEventListener('click', () => {
      const collapsed = document.body.classList.toggle('sidebar-collapsed');
      syncSidebarCollapseUi(collapsed);
      try { localStorage.setItem('billes-harness-sidebar-collapsed', collapsed ? '1' : '0'); } catch {}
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

    if (pageTitle) pageTitle.textContent = NAV_TITLES[navKey] || 'Billes Agent Harness';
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
            sandboxSaveStatus.textContent = 'Saved to harness.config.json';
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
      try { new Notification('Billes Agent Harness: Action Required', { body: title }); } catch {}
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
`;
}
