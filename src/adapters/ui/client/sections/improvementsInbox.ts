export function getImprovementsInboxScript(): string {
  return `  // ---- Improvements Inbox ----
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
    if (p.skillAction === 'create' || p.skillAction === 'update' || p.targetType === 'skill') {
      const isUpdate = p.skillAction === 'update';
      const actionPill = document.createElement('span');
      actionPill.className = 'pill ' + (isUpdate ? 'pill-open' : 'pill-completed');
      actionPill.textContent = isUpdate ? '+ Add to Existing Skill' : 'New Skill';
      badges.appendChild(actionPill);
    }
    badges.appendChild(flowPill);
    head.append(title, badges);

    let skillIntentBanner = null;
    if (p.targetType === 'skill' || p.skillAction === 'create' || p.skillAction === 'update') {
      const isUpdate = p.skillAction === 'update';
      const slug = (p.targetName || p.title || 'learned-skill')
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'learned-skill';
      const skillPath = p.appliedSkillPath || ('.agent/skills/' + slug + '/SKILL.md');
      skillIntentBanner = document.createElement('div');
      skillIntentBanner.className = 'subcard';
      skillIntentBanner.style.borderLeft = isUpdate ? '3px solid var(--status-info)' : '3px solid var(--status-success)';
      skillIntentBanner.innerHTML =
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
        '<span class="pill ' + (isUpdate ? 'pill-open' : 'pill-completed') + '">' +
        (isUpdate ? '+ Add to Existing Skill' : 'Create New Skill') + '</span>' +
        '<span style="font-size:0.84rem;color:var(--text-primary);">' +
        (isUpdate
          ? 'Appends this guidance to existing skill <strong>' + escapeHtml(p.targetName || slug) + '</strong>'
          : 'Creates a brand-new skill <strong>' + escapeHtml(p.targetName || slug) + '</strong>') +
        '</span></div>' +
        '<div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px;">Target file: <code>' + escapeHtml(skillPath) + '</code></div>';
    }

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
    patchLabel.textContent =
      p.skillAction === 'update'
        ? 'Section to Append to Existing Skill'
        : p.skillAction === 'create' || p.targetType === 'skill'
          ? 'New Skill Content (SKILL.md)'
          : 'Proposed Change';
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
        ? 'Accept & Append to Existing Skill'
        : p.skillAction === 'create' || p.targetType === 'skill'
          ? 'Accept & Create New Skill'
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

    if (skillIntentBanner) {
      improvementDetailEl.append(head, skillIntentBanner, sourceWrap, probWrap, momentsWrap, patchWrap, actionsBar);
    } else {
      improvementDetailEl.append(head, sourceWrap, probWrap, momentsWrap, patchWrap, actionsBar);
    }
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
      const skillActionBadge = (p.targetType === 'skill' || p.skillAction === 'create' || p.skillAction === 'update')
        ? (p.skillAction === 'update'
            ? '<span class="pill pill-open">+ Add to Existing Skill</span>'
            : '<span class="pill pill-completed">New Skill</span>') +
          (p.targetName ? ' <code>' + escapeHtml(p.targetName) + '</code>' : '') + ' · '
        : '';
      meta.innerHTML = skillActionBadge + escapeHtml((IMP_STATUS_LABELS[p.status] || p.status) + ' · ' + p.targetType + ' · ' + (p.source?.flowType || 'SDD') + ' · ' + (p.createdAt || '').slice(0, 10));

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
