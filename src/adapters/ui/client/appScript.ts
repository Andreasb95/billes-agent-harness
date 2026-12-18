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
  const modelOverrideInput = document.getElementById('modelOverrideInput');
  const retryJsonInput = document.getElementById('retryJsonInput');
  const retryDevTestInput = document.getElementById('retryDevTestInput');
  const retryReviewRoundsInput = document.getElementById('retryReviewRoundsInput');
  const retryReviewRepairInput = document.getElementById('retryReviewRepairInput');
  const budgetToolCallsInput = document.getElementById('budgetToolCallsInput');
  const budgetCreditsInput = document.getElementById('budgetCreditsInput');
  const skipTestsCheckbox = document.getElementById('skipTestsCheckbox');
  const startupOverlay = document.getElementById('startupOverlay');
  const usageBar = document.getElementById('usageBar');
  const contextPanel = document.getElementById('contextPanel');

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
  let modelUsages = new Map();
  let usageSummary = null;
  let contextWindows = new Map();
  let currentCycle = null;
  let currentConfig = { reviewer: { qualityTools: [] } };
  let currentReviewFilter = 'all';
  let selectedDagPkgId = null;
  let baseTitle = 'Salesforce SDD Agent Harness';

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
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      const panel = document.getElementById('tab-' + target);
      if (panel) panel.classList.add('active');
      if (target === 'dag') requestAnimationFrame(drawSwarmEdges);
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
      specList.innerHTML = '<span class="empty-feed">No matching specs.</span>';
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
            devOrg: orgSelect.value || undefined,
            baseBranch: branchSelect.value || undefined,
          });
        };
        btns.appendChild(resumeBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.className = 'btn-secondary btn-xs';
      delBtn.textContent = 'Delete';
      delBtn.onclick = async () => {
        if (!confirm('Delete spec "' + (s.featureTitle || s.id) + '"?')) return;
        if (TRANSPORT === 'vscode') {
          sendToHost('delete_spec', { specId: s.id });
        } else {
          const r = await fetch('/api/spec?id=' + encodeURIComponent(s.id), { method: 'DELETE' });
          if (r.ok) {
            const data = await r.json();
            if (activeSpecId === s.id) activeSpecId = null;
            renderSpecHistory(data.specs || []);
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
          (st.errorSummary ? '<div style="font-size:0.74rem;color:#fca5a5;">' + escapeHtml(st.errorSummary) + '</div>' : '') +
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
          (st.errorSummary ? '<div style="font-size:0.74rem;color:#fca5a5;">' + escapeHtml(st.errorSummary) + '</div>' : '') +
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
      html += '<h3 style="margin:12px 0 8px;font-size:0.94rem;color:#38bdf8;">Acceptance Criteria Traceability Matrix</h3>';
      html += '<table class="matrix-table"><thead><tr><th>Criterion</th><th>Covered By Tests</th><th>Status</th></tr></thead><tbody>';
      coverageRows.forEach((row) => {
        html += '<tr><td>' + escapeHtml(row.criterion) + '</td><td>' +
          (row.coveredByTests || []).map((t) => '<span class="file-tag">' + escapeHtml(t) + '</span> ').join('') +
          '</td><td><span class="pill pill-' + escapeHtml(row.status) + '">' + escapeHtml(row.status) + '</span></td></tr>';
      });
      html += '</tbody></table>';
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
            '<div style="font-size:0.8rem;color:#86efac;"><strong>Fix:</strong> ' + escapeHtml(iss.recommendation) + '</div>' +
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

  function syncStructuredViews() {
    renderOverview();
    renderDag();
    renderTests();
    renderReview();
    renderToolsPanel();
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
          alert('Please enter feedback describing what should be revised.');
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
    currentConfig = cfg || { reviewer: { qualityTools: [] } };
    const retries = currentConfig.retries || {};
    retryJsonInput.value = String(retries.jsonSchemaAttempts ?? 3);
    retryDevTestInput.value = String(retries.devTestCycles ?? 3);
    retryReviewRoundsInput.value = String(retries.reviewRounds ?? 2);
    retryReviewRepairInput.value = String(retries.reviewRepairCycles ?? 2);
    const budgets = currentConfig.budgets || {};
    if (budgetToolCallsInput) budgetToolCallsInput.value = String(budgets.maxToolCallsPerAgent ?? 80);
    if (budgetCreditsInput) budgetCreditsInput.value = budgets.maxCreditsPerRun !== undefined ? String(budgets.maxCreditsPerRun) : '';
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

  settingsBtn.addEventListener('click', async () => {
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

  saveSettingsBtn.addEventListener('click', async () => {
    currentConfig.retries = {
      jsonSchemaAttempts: Math.max(1, Math.min(10, Number(retryJsonInput.value) || 3)),
      devTestCycles: Math.max(1, Math.min(10, Number(retryDevTestInput.value) || 3)),
      reviewRounds: Math.max(1, Math.min(5, Number(retryReviewRoundsInput.value) || 2)),
      reviewRepairCycles: Math.max(1, Math.min(10, Number(retryReviewRepairInput.value) || 2)),
    };
    const maxCreditsRaw = budgetCreditsInput ? budgetCreditsInput.value.trim() : '';
    currentConfig.budgets = {
      maxToolCallsPerAgent: Math.max(1, Math.min(1000, Number(budgetToolCallsInput?.value) || 80)),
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
    } else {
      const r = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (r.ok) settingsBackdrop.classList.add('hidden');
      else {
        const err = await r.json().catch(() => ({}));
        alert(err.error || 'Failed to save config.');
      }
    }
  });

  function handleEvent(ev) {
    switch (ev.type) {
      case 'context':
        if (startupOverlay) startupOverlay.classList.add('hidden');
        workspaceLabel.textContent = 'Project: ' + (ev.workspaceRoot || 'No folder');
        workspacePathInput.value = ev.workspaceRoot || '';
        projectWarning.classList.toggle('hidden', ev.isSalesforceProject !== false);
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
        if (ev.qualityConfig) currentConfig = ev.qualityConfig;
        activeSpecId = null;
        activeSpec = null;
        renderSpecHistory(ev.specs || []);
        syncStructuredViews();
        break;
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
        modelUsages.clear();
        renderToolsPanel();
        cycleBadge.classList.add('hidden');
        startBtn.disabled = true;
        stopBtn.classList.remove('hidden');
        feedStarted = false;
        rawFeed = '';
        feed.innerHTML = '<span class="empty-feed">Starting workflow...</span>';
        setBadge('running', 'Running');
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          Notification.requestPermission().catch(() => {});
        }
        break;
      case 'status':
        setBadge('running', 'Running');
        liveStatus.textContent = ev.message;
        updateStepper(ev.stageIndex);
        break;
      case 'cycle_update':
        currentCycle = { cycle: ev.cycle, maxCycles: ev.maxCycles };
        cycleBadge.textContent = 'Cycle ' + ev.cycle + '/' + ev.maxCycles;
        cycleBadge.classList.remove('hidden');
        break;
      case 'package_status':
        packageStatuses.set(ev.packageId, ev);
        renderDag();
        break;
      case 'tool_activity': {
        const idx = toolActivities.findIndex((t) => t.id === ev.id);
        if (idx !== -1) toolActivities[idx] = ev;
        else toolActivities.push(ev);
        renderToolsPanel();
        break;
      }
      case 'model_used':
        modelUsages.set(ev.role + ':' + (ev.packageId || ''), ev);
        renderToolsPanel();
        if (ev.packageId) renderDag();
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
      if (!r.ok) { alert(data.error || 'Failed to switch project folder.'); return; }
      handleEvent({ type: 'context', ...data });
    };

    browseWorkspaceBtn.onclick = async () => {
      browseWorkspaceBtn.disabled = true;
      browseWorkspaceBtn.textContent = 'Opening...';
      try {
        const r = await fetch('/api/browse-folder', { method: 'POST' });
        const data = await r.json();
        if (!r.ok) { alert(data.error || 'Failed to browse folder.'); return; }
        if (!data.cancelled) handleEvent({ type: 'context', ...data });
      } finally {
        browseWorkspaceBtn.disabled = false;
        browseWorkspaceBtn.textContent = 'Browse Folder...';
      }
    };
  }

  newSpecBtn.onclick = () => {
    activeSpecId = null;
    activeSpec = null;
    packageStatuses.clear();
    toolActivities = [];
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
      skipTests: Boolean(skipTestsCheckbox && skipTestsCheckbox.checked),
    });
  };

  stopBtn.onclick = () => {
    stopBtn.disabled = true;
    sendToHost('cancel', {});
    setTimeout(() => { stopBtn.disabled = false; }, 1500);
  };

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
