export function getGatesAndSettingsScript(): string {
  return `  async function sendToHost(action, payload) {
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

  function formatReadableGateDescription(raw) {
    if (!raw) return '';
    // If the description contains a raw JSON object (e.g. from an older or unformatted blocker), format it cleanly
    const jsonStart = raw.indexOf('{');
    const jsonEnd = raw.lastIndexOf('}');
    if (jsonStart !== -1 && jsonEnd > jsonStart + 10) {
      const before = raw.slice(0, jsonStart).trim();
      const after = raw.slice(jsonEnd + 1).trim();
      try {
        const obj = JSON.parse(raw.slice(jsonStart, jsonEnd + 1));
        const parts = [];
        if (before) parts.push(before);
        if (obj.complexity) parts.push('**Complexity:** <code>' + obj.complexity + '</code>' + (obj.complexityRationale ? ' — ' + obj.complexityRationale : ''));
        if (obj.suggestedBranchName) parts.push('**Suggested Branch:** <code>' + obj.suggestedBranchName + '</code>');
        if (Array.isArray(obj.developerPackages) && obj.developerPackages.length) {
          parts.push('#### Developer Packages');
          obj.developerPackages.forEach((p) => parts.push('- **' + (p.packageName || 'package') + '**' + (p.notes ? ' — ' + p.notes : '')));
        }
        if (Array.isArray(obj.businessQuestions) && obj.businessQuestions.length) {
          parts.push('#### Questions Requiring Confirmation');
          obj.businessQuestions.forEach((q) => parts.push('- **' + (q.id || 'Q') + ':** ' + (q.question || '')));
        }
        if (after) parts.push(after);
        if (parts.length > 0) return parts.join('\\n\\n');
      } catch {}
    }
    return raw;
  }

  function setInteractiveChatState(state, gateEv) {
    if (!interactiveChatBar) return;
    if (state === 'hidden') {
      activeChatGateId = null;
      interactiveChatBar.classList.add('hidden');
      interactiveChatBar.classList.remove('waiting-user');
      return;
    }
    interactiveChatBar.classList.remove('hidden');
    if (state === 'waiting' && gateEv) {
      activeChatGateId = gateEv.gateId;
      interactiveChatBar.classList.add('waiting-user');
      if (chatStatusHint) {
        chatStatusHint.textContent = gateEv.description || 'Your turn — reply below to continue chatting.';
      }
      if (chatApproveBtn) {
        chatApproveBtn.textContent = activeRunFlowMode === 'system-design' ? 'Sign Off Design' : 'Finish Prototype';
      }
      [chatInput, chatSendBtn, chatApproveBtn, chatCancelBtn].forEach((el) => {
        if (el) el.disabled = false;
      });
      if (chatInput) chatInput.focus();
      return;
    }
    activeChatGateId = null;
    interactiveChatBar.classList.remove('waiting-user');
    if (chatStatusHint) {
      chatStatusHint.textContent = activeRunFlowMode === 'system-design'
        ? 'Architect is thinking...'
        : 'Building prototype iteration...';
    }
    [chatInput, chatSendBtn, chatApproveBtn, chatCancelBtn].forEach((el) => {
      if (el) el.disabled = true;
    });
  }

  function submitChatReply() {
    if (!activeChatGateId || !chatInput) return;
    const feedback = chatInput.value.trim();
    if (!feedback) {
      chatInput.focus();
      return;
    }
    const gateId = activeChatGateId;
    chatInput.value = '';
    setInteractiveChatState('thinking');
    sendToHost('gate', { gateId, value: { action: 'revise', feedback } });
  }

  if (chatSendBtn) {
    chatSendBtn.addEventListener('click', submitChatReply);
  }
  if (chatInput) {
    chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitChatReply();
      }
    });
  }
  if (chatApproveBtn) {
    chatApproveBtn.addEventListener('click', () => {
      if (!activeChatGateId) return;
      const gateId = activeChatGateId;
      setInteractiveChatState('thinking');
      sendToHost('gate', { gateId, value: { action: 'approve' } });
    });
  }
  if (chatCancelBtn) {
    chatCancelBtn.addEventListener('click', () => {
      if (!activeChatGateId) return;
      const gateId = activeChatGateId;
      setInteractiveChatState('hidden');
      sendToHost('gate', { gateId, value: { action: 'cancel' } });
    });
  }

  function showGate(ev) {
    setBadge('waiting', 'Waiting for your input');
    notifyHumanGate(ev.title);
    if (ev.isInteractiveChat && ev.kind === 'review') {
      gateBackdrop.classList.add('hidden');
      gateMinimizedBar.classList.add('hidden');
      setInteractiveChatState('waiting', ev);
      return;
    }
    gateTitle.textContent = ev.title;
    gateMinimizedTitle.textContent = ev.title;
    gateDescription.innerHTML = renderMarkdown(formatReadableGateDescription(ev.description || ''));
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
      const sysParts = cw.details?.systemParts || [];
      const toolItems = cw.details?.toolItems || [];
      const msgCounts = cw.details?.messageCounts;

      const sysHtml = sysParts.length > 0
        ? sysParts.map((p) =>
            '<div class="cw-detail-row"><span class="cw-detail-name">' + escapeHtml(p.name) + '</span>' +
            '<span class="cw-detail-val">' + (p.tokens || 0).toLocaleString() + ' (' + pct(p.tokens) + ')</span></div>'
          ).join('')
        : '<div class="cw-detail-row"><span class="cw-detail-name">System Prompt</span><span class="cw-detail-val">' + (s.system || 0).toLocaleString() + '</span></div>';

      const toolsHtml = toolItems.length > 0
        ? toolItems.map((t) =>
            '<div class="cw-detail-row"><span class="cw-detail-name"><code>' + escapeHtml(t.name) + '</code></span>' +
            '<span class="cw-detail-val">' + (t.tokens || 0).toLocaleString() + ' (' + pct(t.tokens) + ')</span></div>'
          ).join('')
        : '<div class="cw-detail-row"><span class="cw-detail-name">No tools attached</span><span class="cw-detail-val">0</span></div>';

      const msgsHtml =
        '<div class="cw-detail-row"><span class="cw-detail-name">User messages' + (msgCounts ? ' (' + msgCounts.user + ')' : '') + '</span><span class="cw-detail-val">' + (s.user || 0).toLocaleString() + ' (' + pct(s.user) + ')</span></div>' +
        '<div class="cw-detail-row"><span class="cw-detail-name">Assistant messages' + (msgCounts ? ' (' + msgCounts.assistant + ')' : '') + '</span><span class="cw-detail-val">' + (s.assistant || 0).toLocaleString() + ' (' + pct(s.assistant) + ')</span></div>' +
        '<div class="cw-detail-row"><span class="cw-detail-name">Tool results</span><span class="cw-detail-val">' + (s.toolResults || 0).toLocaleString() + ' (' + pct(s.toolResults) + ')</span></div>';

      return '<div class="cw-card">' +
        '<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;"><strong>' + escapeHtml(cw.role + (cw.packageId ? ':' + cw.packageId : '')) +
        (cw.model ? ' <span class="role-tag">' + escapeHtml(cw.model) + '</span>' : '') +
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
        '<span>&#9632; System: ' + (s.system || 0).toLocaleString() + '</span>' +
        '<span>&#9632; Tools (' + toolItems.length + '): ' + (s.tools || 0).toLocaleString() + '</span>' +
        '<span>&#9632; User: ' + (s.user || 0).toLocaleString() + '</span>' +
        '<span>&#9632; Assistant: ' + (s.assistant || 0).toLocaleString() + '</span>' +
        '<span>&#9632; Tool Results: ' + (s.toolResults || 0).toLocaleString() + '</span>' +
        '</div>' +
        '<details class="cw-details" open><summary>Token Breakdown (System, Tools &amp; Messages)</summary>' +
        '<div class="cw-detail-grid">' +
        '<div class="cw-detail-box"><h4>System (' + (s.system || 0).toLocaleString() + ')</h4>' + sysHtml + '</div>' +
        '<div class="cw-detail-box"><h4>Tools (' + toolItems.length + ' · ' + (s.tools || 0).toLocaleString() + ')</h4>' + toolsHtml + '</div>' +
        '<div class="cw-detail-box"><h4>Messages &amp; Results</h4>' + msgsHtml + '</div>' +
        '</div></details>' +
        '</div>';
    }).join('');
  }

  const PROVIDER_LABELS = {
    copilot: 'GitHub Copilot',
    anthropic: 'Anthropic API',
    openai: 'OpenAI API',
    gemini: 'Google Gemini API',
  };

  function updateActiveProviderBadge(provider) {
    const p = provider || currentConfig.provider || 'copilot';
    if (activeProviderLabel) activeProviderLabel.textContent = PROVIDER_LABELS[p] || p;
  }

  function renderQuickModelSelect(models, selectedModel) {
    if (!quickModelSelect) return;
    const prev = selectedModel !== undefined ? selectedModel : quickModelSelect.value;
    quickModelSelect.innerHTML = '<option value="">Default (Tier Routing)</option>';
    (models || []).forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.label || m.id;
      if (m.id === prev) opt.selected = true;
      quickModelSelect.appendChild(opt);
    });
  }

  async function refreshAvailableModels(provider) {
    if (TRANSPORT !== 'http') return;
    const prov = provider || currentConfig.provider || 'copilot';
    const r = await fetch('/api/models?provider=' + encodeURIComponent(prov) + (prov === 'copilot' ? '&live=true' : '')).catch(() => null);
    if (r && r.ok) {
      const data = await r.json();
      renderQuickModelSelect(data.models || [], quickModelSelect ? quickModelSelect.value : '');
    }
  }

  if (activeProviderPill) {
    activeProviderPill.addEventListener('click', () => {
      if (settingsBtn) settingsBtn.click();
    });
  }

  function renderQualityToolsSettingsList() {
    if (!settingsToolsList) return;
    const tools = currentConfig.reviewer?.qualityTools || [];
    settingsToolsList.innerHTML = '';
    if (tools.length === 0) {
      settingsToolsList.innerHTML = '<p class="empty-feed">No quality tools configured yet. Use "+ Add Tool" above to add SonarQube CLI, Salesforce Code Analyzer, PMD, or ESLint.</p>';
      return;
    }
    tools.forEach((tool, idx) => {
      const card = document.createElement('div');
      card.className = 'subcard';
      card.style.marginBottom = '10px';

      let extraFields = '';
      if (tool.preset === 'sonarqube') {
        extraFields =
          '<div class="tool-config-grid">' +
          '<div><label>Mode</label><select class="cfg-tool-field" data-idx="' + idx + '" data-field="mode">' +
          '<option value="scanner"' + (tool.mode === 'scanner' ? ' selected' : '') + '>SonarQube CLI (sonar-scanner)</option>' +
          '<option value="api"' + (tool.mode !== 'scanner' ? ' selected' : '') + '>SonarQube API</option></select></div>' +
          '<div><label>Host URL</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="hostUrl" value="' + escapeHtml(tool.hostUrl || 'https://sonarcloud.io') + '" /></div>' +
          '<div><label>Project Key</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="projectKey" value="' + escapeHtml(tool.projectKey || '') + '" placeholder="my-org_my-sf-project" /></div>' +
          '<div><label>Organization (optional)</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="organization" value="' + escapeHtml(tool.organization || '') + '" /></div>' +
          '<div><label>Sources</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="sources" value="' + escapeHtml(tool.sources || 'force-app') + '" /></div>' +
          '<div><label>Token Env Var</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="tokenEnvVar" value="' + escapeHtml(tool.tokenEnvVar || 'SONAR_TOKEN') + '" /></div>' +
          '<div><label>1Password Ref (optional)</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="onePasswordRef" value="' + escapeHtml(tool.onePasswordRef || '') + '" placeholder="op://Vault/SonarQube/token" /></div>' +
          '</div>';
      } else if (tool.preset === 'sf-code-analyzer') {
        extraFields =
          '<div class="tool-config-grid">' +
          '<div><label>Rule Selector</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="ruleSelector" value="' + escapeHtml(tool.ruleSelector || 'Recommended') + '" /></div>' +
          '<div><label>Severity Threshold (1-5)</label><input type="number" min="1" max="5" class="cfg-tool-field" data-idx="' + idx + '" data-field="severityThreshold" value="' + escapeHtml(String(tool.severityThreshold ?? 3)) + '" /></div>' +
          '</div>';
      } else if (tool.preset === 'pmd') {
        extraFields =
          '<div class="tool-config-grid">' +
          '<div><label>Command</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="command" value="' + escapeHtml(tool.command || 'pmd') + '" /></div>' +
          '<div><label>Ruleset</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="ruleset" value="' + escapeHtml(tool.ruleset || 'category/apex/bestpractices.xml') + '" /></div>' +
          '</div>';
      } else if (tool.preset === 'custom') {
        extraFields =
          '<div class="tool-config-grid">' +
          '<div><label>Command</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="command" value="' + escapeHtml(tool.command || '') + '" /></div>' +
          '<div><label>Args (comma-separated)</label><input type="text" class="cfg-tool-field" data-idx="' + idx + '" data-field="argsCsv" value="' + escapeHtml(Array.isArray(tool.args) ? tool.args.join(', ') : '') + '" /></div>' +
          '</div>';
      }

      card.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
        '<div><strong>' + escapeHtml(tool.name) + '</strong> <code>(' + escapeHtml(tool.preset) + ')</code></div>' +
        '<div style="display:flex;align-items:center;gap:10px;">' +
        '<label style="display:inline-flex;align-items:center;gap:5px;margin:0;cursor:pointer;font-size:0.8rem;">' +
        '<input type="checkbox" class="cfg-tool-enabled" data-idx="' + idx + '" ' + (tool.enabled ? 'checked' : '') + ' style="width:auto;" /> Enabled</label>' +
        '<label style="display:inline-flex;align-items:center;gap:5px;margin:0;cursor:pointer;font-size:0.8rem;">' +
        '<input type="checkbox" class="cfg-tool-autorun" data-idx="' + idx + '" ' + (tool.autoRunBeforeReview ? 'checked' : '') + ' style="width:auto;" /> Auto-run</label>' +
        '<button type="button" class="btn-danger btn-xs cfg-tool-remove" data-idx="' + idx + '">Remove</button>' +
        '</div></div>' + extraFields;
      settingsToolsList.appendChild(card);
    });

    settingsToolsList.querySelectorAll('.cfg-tool-remove').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        currentConfig.reviewer.qualityTools.splice(idx, 1);
        renderQualityToolsSettingsList();
      });
    });
  }

  function renderOnePasswordSecretsList() {
    if (!opSecretsList) return;
    const secrets = currentConfig.onePassword?.secrets || [];
    if (secrets.length === 0) {
      opSecretsList.innerHTML = '<p class="empty-feed">No 1Password secret mappings yet. Click a preset button above (e.g. "+ Anthropic Key" or "+ SonarQube Token") to add one.</p>';
      return;
    }
    opSecretsList.innerHTML = secrets.map((s, idx) =>
      '<div class="op-secret-row">' +
      '<input type="text" class="op-env-input" data-idx="' + idx + '" value="' + escapeHtml(s.envVar || '') + '" placeholder="ENV_VAR_NAME" />' +
      '<input type="text" class="op-ref-input" data-idx="' + idx + '" value="' + escapeHtml(s.ref || '') + '" placeholder="op://Vault/Item/field" />' +
      '<button type="button" class="btn-secondary btn-xs op-test-btn" data-idx="' + idx + '">Test</button>' +
      '<button type="button" class="btn-danger btn-xs op-remove-btn" data-idx="' + idx + '">Remove</button>' +
      '</div>'
    ).join('');

    opSecretsList.querySelectorAll('.op-remove-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        currentConfig.onePassword.secrets.splice(idx, 1);
        renderOnePasswordSecretsList();
      });
    });

    opSecretsList.querySelectorAll('.op-test-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (TRANSPORT !== 'http') {
          showToast('1Password CLI test is available in the Web UI server.', 'info');
          return;
        }
        const idx = Number(btn.dataset.idx);
        const refInput = opSecretsList.querySelector('.op-ref-input[data-idx="' + idx + '"]');
        const ref = refInput ? refInput.value.trim() : '';
        const account = opAccountInput ? opAccountInput.value.trim() : '';
        btn.disabled = true;
        const r = await fetch('/api/onepassword/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref, account: account || undefined }),
        }).catch(() => null);
        btn.disabled = false;
        if (r && r.ok) {
          showToast('1Password secret resolved successfully!', 'success');
        } else {
          const err = r ? await r.json().catch(() => ({})) : {};
          showToast(err.error || 'Failed to resolve 1Password secret.', 'error');
        }
      });
    });
  }

  if (addQualityToolBtn && addQualityToolPreset) {
    addQualityToolBtn.addEventListener('click', () => {
      if (!currentConfig.reviewer) currentConfig.reviewer = { qualityTools: [] };
      if (!Array.isArray(currentConfig.reviewer.qualityTools)) currentConfig.reviewer.qualityTools = [];
      const existingIds = new Set(currentConfig.reviewer.qualityTools.map((t) => t.id));
      const uniqueId = (base) => {
        let candidate = base;
        let n = 2;
        while (existingIds.has(candidate)) candidate = base + '-' + n++;
        return candidate;
      };
      const kind = addQualityToolPreset.value;
      if (kind === 'sonarqube-scanner') {
        currentConfig.reviewer.qualityTools.push({
          id: uniqueId('sonarqube-cli'),
          name: 'SonarQube CLI (sonar-scanner)',
          preset: 'sonarqube',
          mode: 'scanner',
          hostUrl: 'https://sonarcloud.io',
          projectKey: 'my-project-key',
          tokenEnvVar: 'SONAR_TOKEN',
          sources: 'force-app',
          enabled: true,
          autoRunBeforeReview: true,
          timeoutMs: 180000,
        });
      } else if (kind === 'sonarqube-api') {
        currentConfig.reviewer.qualityTools.push({
          id: uniqueId('sonarqube-api'),
          name: 'SonarQube API',
          preset: 'sonarqube',
          mode: 'api',
          hostUrl: 'https://sonarcloud.io',
          projectKey: 'my-project-key',
          tokenEnvVar: 'SONAR_TOKEN',
          sources: 'force-app',
          enabled: true,
          autoRunBeforeReview: true,
          timeoutMs: 120000,
        });
      } else if (kind === 'sf-code-analyzer') {
        currentConfig.reviewer.qualityTools.push({
          id: uniqueId('sf-code-analyzer'),
          name: 'Salesforce Code Analyzer',
          preset: 'sf-code-analyzer',
          ruleSelector: 'Recommended',
          severityThreshold: 3,
          enabled: true,
          autoRunBeforeReview: true,
          timeoutMs: 180000,
        });
      } else if (kind === 'pmd') {
        currentConfig.reviewer.qualityTools.push({
          id: uniqueId('pmd'),
          name: 'PMD Apex Analyzer',
          preset: 'pmd',
          command: 'pmd',
          ruleset: 'category/apex/bestpractices.xml',
          enabled: true,
          autoRunBeforeReview: true,
          timeoutMs: 120000,
        });
      } else if (kind === 'eslint') {
        currentConfig.reviewer.qualityTools.push({
          id: uniqueId('eslint'),
          name: 'ESLint (LWC)',
          preset: 'eslint',
          command: 'npx',
          extraArgs: [],
          enabled: true,
          autoRunBeforeReview: true,
          timeoutMs: 120000,
        });
      } else {
        currentConfig.reviewer.qualityTools.push({
          id: uniqueId('custom-tool'),
          name: 'Custom Quality Tool',
          preset: 'custom',
          command: 'echo',
          args: ['ok'],
          enabled: true,
          autoRunBeforeReview: true,
          timeoutMs: 120000,
        });
      }
      renderQualityToolsSettingsList();
    });
  }

  document.querySelectorAll('.op-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!currentConfig.onePassword) currentConfig.onePassword = { enabled: true, secrets: [] };
      if (!Array.isArray(currentConfig.onePassword.secrets)) currentConfig.onePassword.secrets = [];
      const envVar = btn.dataset.env || 'CUSTOM_SECRET';
      currentConfig.onePassword.enabled = true;
      if (opEnabledCheckbox) opEnabledCheckbox.checked = true;
      currentConfig.onePassword.secrets.push({
        envVar,
        ref: 'op://Private/' + envVar.toLowerCase() + '/credential',
      });
      renderOnePasswordSecretsList();
    });
  });

  if (checkOpBtn) {
    checkOpBtn.addEventListener('click', async () => {
      if (TRANSPORT !== 'http') return;
      if (opStatusResult) opStatusResult.textContent = 'Checking op CLI...';
      const r = await fetch('/api/onepassword/status').catch(() => null);
      if (r && r.ok) {
        const data = await r.json();
        if (opStatusResult) {
          opStatusResult.textContent = data.message || '';
          opStatusResult.style.color = data.signedIn ? 'var(--status-success-text)' : 'var(--status-warn-text)';
        }
      } else if (opStatusResult) {
        opStatusResult.textContent = 'Failed to check 1Password CLI.';
      }
    });
  }

  function renderSettingsModal(cfg, modelOverride) {
    currentConfig = cfg || { provider: 'copilot', reviewer: { qualityTools: [] } };
    const prov = currentConfig.provider || 'copilot';
    if (providerSelect) providerSelect.value = prov;
    updateActiveProviderBadge(prov);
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

    const op = currentConfig.onePassword || { enabled: false, secrets: [] };
    if (opEnabledCheckbox) opEnabledCheckbox.checked = Boolean(op.enabled);
    if (opAccountInput) opAccountInput.value = op.account || '';
    renderOnePasswordSecretsList();
    renderQualityToolsSettingsList();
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

  saveSettingsBtn.addEventListener('click', async () => {
    if (providerSelect) {
      currentConfig.provider = providerSelect.value || 'copilot';
      updateActiveProviderBadge(currentConfig.provider);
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
    settingsToolsList.querySelectorAll('.cfg-tool-field').forEach((el) => {
      const idx = Number(el.dataset.idx);
      const field = el.dataset.field;
      if (!tools[idx] || !field) return;
      const val = el.value.trim();
      if (field === 'severityThreshold') {
        tools[idx][field] = Math.max(1, Math.min(5, Number(val) || 3));
      } else if (field === 'argsCsv') {
        tools[idx].args = val ? val.split(',').map((s) => s.trim()).filter(Boolean) : [];
      } else if (field === 'organization' || field === 'onePasswordRef') {
        if (val) tools[idx][field] = val;
        else delete tools[idx][field];
      } else {
        tools[idx][field] = val;
      }
    });

    if (opEnabledCheckbox) {
      const opSecrets = [];
      if (opSecretsList) {
        opSecretsList.querySelectorAll('.op-env-input').forEach((envEl) => {
          const idx = Number(envEl.dataset.idx);
          const refEl = opSecretsList.querySelector('.op-ref-input[data-idx="' + idx + '"]');
          const envVar = envEl.value.trim().toUpperCase();
          const ref = refEl ? refEl.value.trim() : '';
          if (envVar && ref) opSecrets.push({ envVar, ref });
        });
      }
      const acct = opAccountInput ? opAccountInput.value.trim() : '';
      if (opEnabledCheckbox.checked || opSecrets.length > 0 || acct) {
        currentConfig.onePassword = {
          enabled: opEnabledCheckbox.checked,
          ...(acct ? { account: acct } : {}),
          secrets: opSecrets,
        };
      } else {
        delete currentConfig.onePassword;
      }
    }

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
        showToast('Settings saved to harness.config.json', 'success');
        void refreshAvailableModels(currentConfig.provider);
        renderEvalsPanel();
      } else {
        const err = await r.json().catch(() => ({}));
        showToast(err.error || 'Failed to save config.', 'error');
      }
    }
  });
`;
}
