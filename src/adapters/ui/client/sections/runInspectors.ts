export function getRunInspectorsScript(): string {
  return `  function renderSpecHistory(specs) {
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
            modelOverride: quickModelSelect && quickModelSelect.value ? quickModelSelect.value : undefined,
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
    if (activeSpec.flowMode === 'system-design') {
      const dp = activeSpec.designProposal;
      let html = '<div class="subcard"><h3>System Design — Architect Sparring <span class="pill pill-' + escapeHtml(activeSpec.status) + '">' + escapeHtml(activeSpec.status) + '</span></h3>';
      if (dp) {
        html += '<p><strong>' + escapeHtml(dp.title) + '</strong></p>';
        html += '<p style="color:var(--muted);font-size:0.84rem;">' + escapeHtml(dp.problemStatement) + '</p>';
        html += '<p style="font-size:0.84rem;"><strong>Recommended Approach:</strong> ' + escapeHtml(dp.recommendedApproach) + '</p>';
        if (dp.tradeOffs && dp.tradeOffs.length > 0) {
          html += '<div style="margin-top:8px;font-size:0.82rem;"><strong>Trade-Offs:</strong><ul>' +
            dp.tradeOffs.map((t) => '<li><strong>' + escapeHtml(t.option) + '</strong>: ' + escapeHtml(t.recommendation) + '</li>').join('') + '</ul></div>';
        }
        if (dp.risksAndGovernorLimits && dp.risksAndGovernorLimits.length > 0) {
          html += '<div style="margin-top:8px;font-size:0.82rem;"><strong>Risks &amp; Governor Limits:</strong><ul>' +
            dp.risksAndGovernorLimits.map((r) => '<li>' + escapeHtml(r) + '</li>').join('') + '</ul></div>';
        }
        html += '<p style="font-size:0.82rem;margin-top:8px;"><strong>Next Step:</strong> ' + escapeHtml(dp.nextStepSuggestion) + '</p>';
      } else {
        html += '<p class="empty-feed">Waiting for Solution Architect...</p>';
      }
      html += '</div>';
      overviewPanel.innerHTML = html;
      return;
    }
    if (activeSpec.flowMode === 'build-on-the-go') {
      const iters = activeSpec.prototypeIterations || [];
      let html = '<div class="subcard"><h3>Build on the Go — Prototype Iterations <span class="pill pill-' + escapeHtml(activeSpec.status) + '">' + escapeHtml(activeSpec.status) + '</span></h3>';
      if (iters.length > 0) {
        html += iters.map((it, idx) =>
          '<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);">' +
          '<p><strong>Iteration ' + (idx + 1) + ': ' + escapeHtml(it.title) + '</strong></p>' +
          '<p style="font-size:0.84rem;">' + escapeHtml(it.summary) + '</p>' +
          '<div class="pkg-files">' + (it.filesChanged || []).map((f) => '<span class="file-tag">' + escapeHtml(f) + '</span>').join('') + '</div>' +
          '<p style="font-size:0.82rem;margin-top:6px;"><strong>How to Test:</strong> ' + escapeHtml(it.howToTest) + '</p>' +
          '</div>'
        ).join('');
      } else {
        html += '<p class="empty-feed">Building initial prototype...</p>';
      }
      html += '</div>';
      overviewPanel.innerHTML = html;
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

    const activeProv = currentConfig.provider || 'copilot';
    let html = '<div class="subcard" style="margin-bottom:14px;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">' +
      '<div><h3 style="margin:0;">Billes Agent Harness Benchmark Suite (100-Point Rubric)</h3>' +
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
      const prov = currentConfig.provider || 'copilot';
      sendToHost('run_eval', {
        scenarioIds: ids,
        provider: prov,
        modelOverride: (quickModelSelect && quickModelSelect.value) || modelOverrideInput?.value?.trim() || undefined,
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
    if (liveStreamDot) liveStreamDot.className = 'dot ' + (state === 'ready' ? '' : state);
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

  let feedKindFilter = 'all';
  let feedSearchQuery = '';
  let expandAllTools = false;
  let userScrolledUp = false;
  let unseenWhilePaused = 0;
  const seenActivityIds = new Set();
  const expandedActivityGroups = new Set();
  const expandedDetailIds = new Set();

  function isStreamNearBottom() {
    if (!liveActivityStream) return true;
    return liveActivityStream.scrollHeight - liveActivityStream.scrollTop - liveActivityStream.clientHeight <= 36;
  }

  function updateJumpLatestBtn() {
    if (!jumpLatestBtn) return;
    if (userScrolledUp && unseenWhilePaused > 0) {
      jumpLatestBtn.classList.remove('hidden');
      if (jumpLatestCount) jumpLatestCount.textContent = '(' + unseenWhilePaused + ' new)';
    } else {
      jumpLatestBtn.classList.add('hidden');
    }
  }

  if (liveActivityStream) {
    liveActivityStream.addEventListener('scroll', () => {
      if (isStreamNearBottom()) {
        userScrolledUp = false;
        unseenWhilePaused = 0;
        updateJumpLatestBtn();
      } else {
        userScrolledUp = true;
      }
    });
  }

  if (jumpLatestBtn) {
    jumpLatestBtn.addEventListener('click', () => {
      userScrolledUp = false;
      unseenWhilePaused = 0;
      if (liveActivityStream) liveActivityStream.scrollTop = liveActivityStream.scrollHeight;
      updateJumpLatestBtn();
    });
  }

  function pushAgentActivity(item) {
    const idx = agentActivities.findIndex((a) => a.id === item.id);
    if (idx !== -1) agentActivities[idx] = item;
    else {
      agentActivities.push(item);
      if (agentActivities.length > 250) agentActivities = agentActivities.slice(-250);
      if (userScrolledUp) {
        unseenWhilePaused++;
        updateJumpLatestBtn();
      }
    }
    renderLiveActivityStream();
  }

  function renderActivityRowHtml(a, isNew) {
    const time = a.timestamp ? new Date(a.timestamp).toLocaleTimeString([], { hour12: false }) : '';
    const statusCls = a.status === 'running' ? 'status-running' : a.status === 'error' ? 'status-error' : a.status === 'done' ? 'status-done' : '';
    const icon = a.status === 'running' ? '&#9203;' : a.status === 'error' ? '&#10005;' : a.status === 'done' ? '&#10003;' : '&bull;';
    const durText = typeof a.durationMs === 'number' ? a.durationMs + 'ms' : '';
    const detailExpanded = expandedDetailIds.has(a.id) ? ' is-expanded' : '';
    const pkgChip = a.packageId
      ? '<button type="button" class="activity-pkg-link" data-pkg="' + escapeHtml(a.packageId) + '" title="Inspect package in Swarm &amp; DAG">' + escapeHtml(a.packageId) + '</button>'
      : '';
    return '<div class="activity-row ' + statusCls + (isNew ? ' is-new' : '') + '" data-activity-id="' + escapeHtml(a.id) + '">' +
      '<span class="activity-status-icon">' + icon + '</span>' +
      '<div class="activity-body">' +
      '<div class="activity-head">' +
      '<span class="role-tag">' + escapeHtml(a.role || 'agent') + '</span>' +
      pkgChip +
      '<span class="activity-title">' + escapeHtml(a.title) + '</span>' +
      '</div>' +
      (a.detail ? '<div class="activity-detail' + detailExpanded + '" data-detail-id="' + escapeHtml(a.id) + '" title="Click to expand/collapse">' + escapeHtml(a.detail) + '</div>' : '') +
      '</div>' +
      '<div class="activity-meta">' +
      '<span class="activity-time">' + escapeHtml(time) + '</span>' +
      (durText ? '<span class="activity-dur">' + escapeHtml(durText) + '</span>' : '') +
      '</div></div>';
  }

  function renderLiveActivityStream() {
    if (!liveActivityStream) return;
    const roleFilter = feedRoleFilter ? feedRoleFilter.value : 'all';
    const q = (feedSearchQuery || '').trim().toLowerCase();

    const errorTotal = agentActivities.filter((a) => a.status === 'error').length;
    if (feedErrorCount) {
      feedErrorCount.textContent = String(errorTotal);
      feedErrorCount.classList.toggle('hidden', errorTotal === 0);
    }

    if (activeNowStrip) {
      const runningItems = agentActivities.filter((a) => a.status === 'running');
      if (runningItems.length > 0) {
        activeNowStrip.classList.remove('hidden');
        activeNowStrip.innerHTML = '<strong>Active now:</strong> ' + runningItems.slice(-4).map((r) =>
          '<span class="role-tag">' + escapeHtml(r.role) + (r.packageId ? ' · ' + escapeHtml(r.packageId) : '') + '</span> ' +
          '<span>' + escapeHtml(r.title) + '</span>'
        ).join(' &nbsp;|&nbsp; ');
      } else {
        activeNowStrip.classList.add('hidden');
        activeNowStrip.innerHTML = '';
      }
    }

    const filtered = agentActivities.filter((a) => {
      if (roleFilter !== 'all' && a.role !== roleFilter) return false;
      if (feedKindFilter === 'milestones' && a.kind !== 'status' && a.kind !== 'package' && a.kind !== 'model') return false;
      if (feedKindFilter === 'tools' && a.kind !== 'tool') return false;
      if (feedKindFilter === 'errors' && a.status !== 'error') return false;
      if (q) {
        const hay = ((a.title || '') + ' ' + (a.detail || '') + ' ' + (a.packageId || '') + ' ' + (a.role || '')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (liveActivityCount) liveActivityCount.textContent = String(filtered.length);

    if (agentActivities.length === 0) {
      liveActivityStream.innerHTML = '<div class="empty-state-box"><div class="empty-state-title">Waiting for Agent Activity</div><div class="empty-state-desc">Stage transitions, Swarm packages, and tool calls will stream here in real time once you start a flow.</div></div>';
      return;
    }

    if (filtered.length === 0) {
      liveActivityStream.innerHTML = '<div class="empty-state-box"><div class="empty-state-title">No matching events</div><div class="empty-state-desc">Current filters hide all ' + agentActivities.length + ' recorded events.</div><button type="button" class="btn-secondary btn-xs" id="resetFeedFiltersBtn">Reset filters</button></div>';
      const resetBtn = document.getElementById('resetFeedFiltersBtn');
      if (resetBtn) {
        resetBtn.onclick = () => {
          feedKindFilter = 'all';
          feedSearchQuery = '';
          if (feedSearchInput) feedSearchInput.value = '';
          if (feedRoleFilter) feedRoleFilter.value = 'all';
          if (feedKindPills) feedKindPills.querySelectorAll('.kind-pill').forEach((p) => p.classList.toggle('active', p.dataset.kind === 'all'));
          renderLiveActivityStream();
        };
      }
      return;
    }

    // Group consecutive non-running/non-error tool calls from the same role + packageId
    const chunks = [];
    let i = 0;
    while (i < filtered.length) {
      const cur = filtered[i];
      if (cur.kind === 'tool' && cur.status !== 'running' && cur.status !== 'error' && !expandAllTools) {
        let j = i + 1;
        while (
          j < filtered.length &&
          filtered[j].kind === 'tool' &&
          filtered[j].status !== 'running' &&
          filtered[j].status !== 'error' &&
          filtered[j].role === cur.role &&
          (filtered[j].packageId || '') === (cur.packageId || '')
        ) {
          j++;
        }
        if (j - i >= 3) {
          chunks.push({ type: 'group', items: filtered.slice(i, j), key: cur.id + ':' + (j - i) });
          i = j;
          continue;
        }
      }
      chunks.push({ type: 'single', item: cur });
      i++;
    }

    liveActivityStream.innerHTML = chunks.map((c) => {
      if (c.type === 'single') {
        const isNew = !seenActivityIds.has(c.item.id);
        seenActivityIds.add(c.item.id);
        return renderActivityRowHtml(c.item, isNew);
      }
      const first = c.items[0];
      const totalDur = c.items.reduce((acc, it) => acc + (it.durationMs || 0), 0);
      const isOpen = expandedActivityGroups.has(c.key);
      const inner = isOpen
        ? '<div class="activity-group-items">' + c.items.map((it) => {
            seenActivityIds.add(it.id);
            return renderActivityRowHtml(it, false);
          }).join('') + '</div>'
        : '';
      return '<div class="activity-group">' +
        '<button type="button" class="activity-group-head" data-group-key="' + escapeHtml(c.key) + '">' +
        '<span>' + (isOpen ? '&#9662;' : '&#9656;') + '</span>' +
        '<span class="role-tag">' + escapeHtml(first.role) + '</span>' +
        (first.packageId ? '<code>' + escapeHtml(first.packageId) + '</code>' : '') +
        '<strong>' + c.items.length + ' tool calls</strong>' +
        (totalDur > 0 ? '<span class="activity-dur" style="margin-left:auto;">' + totalDur + 'ms total</span>' : '') +
        '</button>' + inner + '</div>';
    }).join('');

    liveActivityStream.querySelectorAll('.activity-group-head').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.groupKey;
        if (expandedActivityGroups.has(k)) expandedActivityGroups.delete(k);
        else expandedActivityGroups.add(k);
        renderLiveActivityStream();
      });
    });

    liveActivityStream.querySelectorAll('.activity-detail').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.detailId;
        if (!id) return;
        if (expandedDetailIds.has(id)) expandedDetailIds.delete(id);
        else expandedDetailIds.add(id);
        el.classList.toggle('is-expanded');
      });
    });

    liveActivityStream.querySelectorAll('.activity-pkg-link').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedDagPkgId = btn.dataset.pkg;
        activateRunTab('dag');
        renderDag();
      });
    });

    if ((!feedAutoScroll || feedAutoScroll.checked) && !userScrolledUp) {
      liveActivityStream.scrollTop = liveActivityStream.scrollHeight;
    }
  }

  if (feedRoleFilter) {
    feedRoleFilter.addEventListener('change', () => renderLiveActivityStream());
  }
  if (feedSearchInput) {
    feedSearchInput.addEventListener('input', () => {
      feedSearchQuery = feedSearchInput.value || '';
      renderLiveActivityStream();
    });
  }
  if (feedKindPills) {
    feedKindPills.querySelectorAll('.kind-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        feedKindFilter = pill.dataset.kind || 'all';
        feedKindPills.querySelectorAll('.kind-pill').forEach((p) => p.classList.toggle('active', p === pill));
        renderLiveActivityStream();
      });
    });
  }
  if (toggleExpandToolsBtn) {
    toggleExpandToolsBtn.addEventListener('click', () => {
      expandAllTools = !expandAllTools;
      toggleExpandToolsBtn.textContent = expandAllTools ? 'Collapse tools' : 'Expand tools';
      renderLiveActivityStream();
    });
  }
  if (copyTranscriptBtn) {
    copyTranscriptBtn.addEventListener('click', async () => {
      if (!rawFeed.trim()) {
        showToast('No transcript output to copy yet.', 'info');
        return;
      }
      await navigator.clipboard.writeText(rawFeed).catch(() => {});
      showToast('Transcript Markdown copied.', 'success');
    });
  }
  if (scrollTranscriptBtn) {
    scrollTranscriptBtn.addEventListener('click', () => {
      if (feed) feed.scrollTop = feed.scrollHeight;
    });
  }
  if (toggleSplitLayoutBtn && feedSplitGrid) {
    let layoutMode = 0; // 0: split, 1: stream only, 2: transcript only
    toggleSplitLayoutBtn.addEventListener('click', () => {
      layoutMode = (layoutMode + 1) % 3;
      feedSplitGrid.classList.remove('layout-stream', 'layout-transcript');
      if (layoutMode === 1) {
        feedSplitGrid.classList.add('layout-stream');
        toggleSplitLayoutBtn.textContent = 'Stream Only';
      } else if (layoutMode === 2) {
        feedSplitGrid.classList.add('layout-transcript');
        toggleSplitLayoutBtn.textContent = 'Transcript Only';
      } else {
        toggleSplitLayoutBtn.textContent = 'Focus';
      }
    });
  }

  function renderChatOrMarkdown(md) {
    const isChat = activeRunFlowMode === 'system-design' || activeRunFlowMode === 'build-on-the-go';
    if (!isChat) {
      return renderMarkdown(md);
    }
    const text = String(md || '');
    const parts = text.split(/(?:^|\\n)\\*\\*You:\\*\\*\\s*/);
    if (parts.length <= 1 && !text.startsWith('**You:**')) {
      return '<div class="chat-msg chat-msg-assistant"><div class="chat-msg-role">Agent</div><div class="chat-msg-body">' +
        renderMarkdown(text) + '</div></div>';
    }
    const htmlParts = [];
    if (parts[0] && parts[0].trim()) {
      htmlParts.push('<div class="chat-msg chat-msg-assistant"><div class="chat-msg-role">System</div><div class="chat-msg-body">' +
        renderMarkdown(parts[0].trim()) + '</div></div>');
    }
    for (let i = 1; i < parts.length; i++) {
      const seg = parts[i];
      const splitIdx = seg.indexOf('\\n\\n');
      const userText = splitIdx === -1 ? seg.trim() : seg.slice(0, splitIdx).trim();
      const assistantText = splitIdx === -1 ? '' : seg.slice(splitIdx + 2).trim();
      if (userText) {
        htmlParts.push('<div class="chat-msg chat-msg-user"><div class="chat-msg-role">You</div><div class="chat-msg-body">' +
          renderMarkdown(userText) + '</div></div>');
      }
      if (assistantText) {
        htmlParts.push('<div class="chat-msg chat-msg-assistant"><div class="chat-msg-role">Agent</div><div class="chat-msg-body">' +
          renderMarkdown(assistantText) + '</div></div>');
      }
    }
    return htmlParts.join('');
  }

  function appendFeed(text) {
    if (!feedStarted) {
      rawFeed = '';
      feedStarted = true;
    }
    rawFeed += text;
    feed.innerHTML = renderChatOrMarkdown(rawFeed);
    renderMermaidDiagrams(feed);
    feed.scrollTop = feed.scrollHeight;
  }
`;
}
