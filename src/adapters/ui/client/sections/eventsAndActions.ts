export function getEventsAndActionsScript(): string {
  return `  function handleEvent(ev) {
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
          updateActiveProviderBadge(currentConfig.provider);
          renderSandboxPage(currentConfig.sandbox);
        }
        if (Array.isArray(ev.availableModels)) {
          renderQuickModelSelect(ev.availableModels, ev.modelOverride);
        } else {
          void refreshAvailableModels(currentConfig.provider);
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
          activeRunFlowMode = ev.spec.flowMode || 'sdd';
          if (stepperEl) {
            stepperEl.classList.toggle('hidden', activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go');
          }
          if (feedSplitGridEl) {
            feedSplitGridEl.classList.toggle('chat-mode', activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go');
          }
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
            feed.innerHTML = renderChatOrMarkdown(rawFeed);
            renderMermaidDiagrams(feed);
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
          feed.innerHTML = renderChatOrMarkdown(rawFeed);
          renderMermaidDiagrams(feed);
        }
        if (ev.activeSpec) {
          activeSpec = ev.activeSpec;
          activeSpecId = ev.activeSpec.id;
          if (ev.activeSpec.flowMode) activeRunFlowMode = ev.activeSpec.flowMode;
        }
        if (stepperEl) {
          stepperEl.classList.toggle('hidden', activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go');
        }
        if (feedSplitGridEl) {
          feedSplitGridEl.classList.toggle('chat-mode', activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go');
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
          if (activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go') {
            setInteractiveChatState('thinking');
          }
        }
        if (ev.activeGate) showGate(ev.activeGate);
        syncStructuredViews();
        break;
      case 'run_started':
        activeRunFlowMode = ev.flowMode || 'sdd';
        if (stepperEl) {
          stepperEl.classList.toggle('hidden', activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go');
        }
        if (feedSplitGridEl) {
          feedSplitGridEl.classList.toggle('chat-mode', activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go');
        }
        if (FLOW_MODES[activeRunFlowMode] && activeFlowPill) {
          activeFlowPill.textContent = FLOW_MODES[activeRunFlowMode].name;
        }
        if (activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go') {
          setInteractiveChatState('thinking');
        } else {
          setInteractiveChatState('hidden');
        }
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
        if (
          (activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go') &&
          chatStatusHint &&
          !activeChatGateId
        ) {
          chatStatusHint.textContent = ev.status === 'running'
            ? 'Running ' + ev.toolName + (ev.summary ? ': ' + ev.summary : '...')
            : 'Finished ' + ev.toolName + ' — thinking...';
        }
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
        if (activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go') {
          setInteractiveChatState('thinking');
        }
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
        setInteractiveChatState('hidden');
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
    sendToHost('start', {
      featureRequest,
      flowMode: modeCfg.id,
      agentRole: quickAgentSelect && quickAgentSelect.value ? quickAgentSelect.value : undefined,
      attachedFiles,
      modelOverride: quickModelSelect && quickModelSelect.value ? quickModelSelect.value : undefined,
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
`;
}
