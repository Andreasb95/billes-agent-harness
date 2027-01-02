import React, { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, Copy, ExternalLink, Eye, History, Play, Plus, Search, Trash2, X } from 'lucide-react';
import { FLOW_MODES, SpecSummary } from '../types';
import { Select } from './Select';

const STAGE_ORDER: Record<string, number> = {
  'business-developer': 0,
  architect: 1,
  'branch-and-sync': 2,
  'development-and-test': 3,
  review: 4,
  deploy: 5,
  completed: 6,
};

interface HistoryViewProps {
  specs: SpecSummary[];
  flowFilter: 'sdd' | 'system-design' | 'build-on-the-go';
  activeSpecId: string | null;
  isRunning: boolean;
  onNewSpec: () => void;
  onViewSpec: (id: string) => void;
  onResumeSpec: (id: string) => void;
  onDeleteSpec: (id: string) => void;
}

const HISTORY_META: Record<
  'sdd' | 'system-design' | 'build-on-the-go',
  { title: string; newBtn: string; searchPlaceholder: string; emptyTitle: string; emptyDesc: string }
> = {
  sdd: {
    title: 'Spec History',
    newBtn: 'New Spec',
    searchPlaceholder: 'Search specs by title, branch, or stage...',
    emptyTitle: 'No Specs Recorded Yet',
    emptyDesc: 'Start a new SDD Flow to see your specification history here.',
  },
  'system-design': {
    title: 'Architect History',
    newBtn: 'New Design',
    searchPlaceholder: 'Search architecture sessions by title...',
    emptyTitle: 'No Architect Sessions Yet',
    emptyDesc: 'Start a System Design sparring session to see your architecture history here.',
  },
  'build-on-the-go': {
    title: 'Prototype History',
    newBtn: 'New Prototype',
    searchPlaceholder: 'Search prototypes by title...',
    emptyTitle: 'No Prototypes Recorded Yet',
    emptyDesc: 'Start a Build on the Go flow to see your prototyping sessions here.',
  },
};

const HistoryViewInner: React.FC<HistoryViewProps> = ({
  specs,
  flowFilter,
  activeSpecId,
  isRunning,
  onNewSpec,
  onViewSpec,
  onResumeSpec,
  onDeleteSpec,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [orgFilter, setOrgFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'stage'>('newest');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmBulkClear, setConfirmBulkClear] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const meta = HISTORY_META[flowFilter];

  const scopedSpecs = useMemo(
    () => specs.filter((s) => (s.flowMode || 'sdd') === flowFilter),
    [specs, flowFilter]
  );

  const orgOptions = useMemo(() => {
    const unique = new Set<string>();
    for (const s of scopedSpecs) {
      if (s.devOrg && s.devOrg.trim()) {
        unique.add(s.devOrg.trim());
      }
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b));
  }, [scopedSpecs]);

  const effectiveOrgFilter = orgFilter !== 'all' && orgOptions.includes(orgFilter) ? orgFilter : 'all';

  const { completedCount, openCount, failedOrAbortedSpecs } = useMemo(() => {
    let completed = 0;
    let open = 0;
    const failedOrAborted: SpecSummary[] = [];
    for (const s of scopedSpecs) {
      if (s.status === 'completed') completed++;
      else if (s.status === 'open') open++;
      else if (s.status === 'failed' || s.status === 'aborted') failedOrAborted.push(s);
    }
    return {
      completedCount: completed,
      openCount: open,
      failedOrAbortedSpecs: failedOrAborted,
    };
  }, [scopedSpecs]);

  const attentionCount = failedOrAbortedSpecs.length;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = scopedSpecs.filter((s) => {
      const matchesStatus = statusFilter === 'all' || s.status === statusFilter;
      const matchesOrg = effectiveOrgFilter === 'all' || s.devOrg === effectiveOrgFilter;
      const matchesSearch =
        !q ||
        (s.featureTitle || '').toLowerCase().includes(q) ||
        (s.id || '').toLowerCase().includes(q) ||
        (s.featureBranch || '').toLowerCase().includes(q) ||
        (s.devOrg || '').toLowerCase().includes(q) ||
        (s.currentStage || '').toLowerCase().includes(q);
      return matchesStatus && matchesOrg && matchesSearch;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'stage') {
        const sa = STAGE_ORDER[a.currentStage] ?? 99;
        const sb = STAGE_ORDER[b.currentStage] ?? 99;
        if (sa !== sb) return sa - sb;
      }
      const ta = new Date(a.updatedAt).getTime() || 0;
      const tb = new Date(b.updatedAt).getTime() || 0;
      return sortBy === 'oldest' ? ta - tb : tb - ta;
    });
  }, [scopedSpecs, statusFilter, effectiveOrgFilter, search, sortBy]);

  const specToDelete = confirmDeleteId ? specs.find((s) => s.id === confirmDeleteId) || null : null;

  const handleCopyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard?.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  return (
    <section id="view-history" className="view-section active">
      <div className="run-telemetry-strip" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <div className="telemetry-metric">
          <span className="telemetry-label">Total Sessions</span>
          <span className="telemetry-value">{scopedSpecs.length}</span>
        </div>
        <div className="telemetry-metric">
          <span className="telemetry-label">Completed</span>
          <span className="telemetry-value" style={{ color: 'var(--status-success-text)' }}>{completedCount}</span>
        </div>
        <div className="telemetry-metric">
          <span className="telemetry-label">Open / Attention</span>
          <span className="telemetry-value">
            {openCount}
            {attentionCount > 0 ? ` (${attentionCount} failed)` : ''}
          </span>
        </div>
      </div>

      <div className="card" id="historyCard">
        <div className="card-header-row">
          <h2>{meta.title}</h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {attentionCount > 0 && (
              <button
                id="clearFailedSpecsBtn"
                className="btn-danger btn-sm btn-with-icon"
                type="button"
                disabled={isRunning}
                onClick={() => setConfirmBulkClear(true)}
                title={`Delete ${attentionCount} failed or aborted session(s)`}
              >
                <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
                <span>Clear Failed/Aborted ({attentionCount})</span>
              </button>
            )}
            <button id="newSpecBtn" className="btn-primary btn-sm btn-with-icon" type="button" onClick={onNewSpec}>
              <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>{meta.newBtn}</span>
            </button>
          </div>
        </div>
        <div className="history-filters">
          <div className="search-input-wrap">
            <Search size={14} strokeWidth={2} className="search-input-icon" aria-hidden="true" />
            <input
              id="specSearchInput"
              type="search"
              placeholder={meta.searchPlaceholder}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Select
            id="specStatusFilter"
            className="radix-select-compact"
            value={statusFilter}
            onValueChange={setStatusFilter}
            ariaLabel="Filter specs by status"
            options={[
              { value: 'all', label: 'All Statuses' },
              { value: 'open', label: 'Open' },
              { value: 'completed', label: 'Completed' },
              { value: 'failed', label: 'Failed' },
              { value: 'aborted', label: 'Aborted' },
            ]}
          />
          {orgOptions.length > 1 && (
            <Select
              id="specOrgFilter"
              className="radix-select-compact"
              value={effectiveOrgFilter}
              onValueChange={setOrgFilter}
              ariaLabel="Filter specs by org"
              options={[
                { value: 'all', label: 'All Orgs' },
                ...orgOptions.map((org) => ({ value: org, label: org })),
              ]}
            />
          )}
          <Select
            id="specSortSelect"
            className="radix-select-compact"
            value={sortBy}
            onValueChange={(v) => setSortBy(v as 'newest' | 'oldest' | 'stage')}
            ariaLabel="Sort specs"
            options={[
              { value: 'newest', label: 'Sort: Newest' },
              { value: 'oldest', label: 'Sort: Oldest' },
              { value: 'stage', label: 'Sort: Stage' },
            ]}
          />
        </div>
        <div id="specList" className="spec-list">
          {filtered.length === 0 ? (
            <div className="empty-state-box">
              <History size={28} strokeWidth={1.6} className="empty-state-icon" aria-hidden="true" />
              <div className="empty-state-title">
                {scopedSpecs.length === 0 ? meta.emptyTitle : 'No Matching Items Found'}
              </div>
              <div className="empty-state-desc">
                {scopedSpecs.length === 0
                  ? meta.emptyDesc
                  : 'Try clearing or adjusting your search query or status filter.'}
              </div>
            </div>
          ) : (
            filtered.map((s) => {
              const flowLabel = FLOW_MODES[s.flowMode || 'sdd']?.name || 'SDD Flow';
              return (
                <div key={s.id} className={`spec-item${s.id === activeSpecId ? ' active' : ''}`}>
                  <div className="spec-meta">
                    <div className="spec-title" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span>{s.featureTitle}</span>
                      <span className={`pill pill-${s.status}`}>{s.status}</span>
                      <span className="pill">{flowLabel}</span>
                      {s.prUrl && (
                        <a
                          href={s.prUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="pill pill-open"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 3, textDecoration: 'none' }}
                          title={`Open Pull Request: ${s.prUrl}`}
                        >
                          <ExternalLink size={11} strokeWidth={2} aria-hidden="true" />
                          <span>PR</span>
                        </a>
                      )}
                    </div>
                    <div className="spec-sub" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span>Stage: {s.currentStage}</span>
                      <span>·</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <code>{s.id}</code>
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ padding: 2 }}
                          title={`Copy spec ID (${s.id})`}
                          aria-label={`Copy spec ID ${s.id}`}
                          onClick={() => void handleCopyText(`${s.id}:id`, s.id)}
                        >
                          {copiedKey === `${s.id}:id` ? <Check size={11} /> : <Copy size={11} />}
                        </button>
                      </span>
                      {s.featureBranch && (
                        <>
                          <span>·</span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <span>Branch: <code>{s.featureBranch}</code></span>
                            <button
                              type="button"
                              className="icon-btn"
                              style={{ padding: 2 }}
                              title={`Copy branch (${s.featureBranch})`}
                              aria-label={`Copy branch ${s.featureBranch}`}
                              onClick={() => void handleCopyText(`${s.id}:branch`, s.featureBranch!)}
                            >
                              {copiedKey === `${s.id}:branch` ? <Check size={11} /> : <Copy size={11} />}
                            </button>
                          </span>
                        </>
                      )}
                      {s.devOrg && <span>· Org: {s.devOrg}</span>}
                      <span>· Updated: {new Date(s.updatedAt).toLocaleString()}</span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    <button type="button" className="btn-secondary btn-sm btn-with-icon" onClick={() => onViewSpec(s.id)}>
                      <Eye size={13} strokeWidth={2} aria-hidden="true" />
                      <span>View</span>
                    </button>
                    {s.status !== 'completed' && (
                      <button
                        type="button"
                        className="btn-primary btn-sm btn-with-icon"
                        disabled={isRunning}
                        title={`Resume from stage ${s.currentStage}`}
                        onClick={() => onResumeSpec(s.id)}
                      >
                        <Play size={13} strokeWidth={2} aria-hidden="true" />
                        <span>Resume</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-danger btn-sm btn-with-icon"
                      disabled={isRunning}
                      onClick={() => setConfirmDeleteId(s.id)}
                    >
                      <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      <Dialog.Root open={Boolean(specToDelete)} onOpenChange={(open) => { if (!open) setConfirmDeleteId(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="imp-radix-overlay" />
          <Dialog.Content className="app-modal app-modal-sm" aria-describedby={undefined}>
            <div className="app-modal-header">
              <Dialog.Title className="app-modal-title">Delete Spec?</Dialog.Title>
              <Dialog.Close asChild>
                <button className="icon-btn" type="button" aria-label="Close">
                  <X size={16} strokeWidth={2} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <div className="app-modal-body">
              <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: 1.5 }}>
                Are you sure you want to permanently delete{' '}
                <strong>{specToDelete?.featureTitle || specToDelete?.id}</strong>? This action cannot be undone.
              </p>
            </div>
            <div className="app-modal-footer">
              <Dialog.Close asChild>
                <button type="button" className="btn-secondary btn-sm">
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="btn-danger btn-sm btn-with-icon"
                disabled={isRunning}
                onClick={() => {
                  if (specToDelete) {
                    const id = specToDelete.id;
                    setConfirmDeleteId(null);
                    onDeleteSpec(id);
                  }
                }}
              >
                <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
                <span>Confirm Delete</span>
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={confirmBulkClear} onOpenChange={(open) => { if (!open) setConfirmBulkClear(false); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="imp-radix-overlay" />
          <Dialog.Content className="app-modal app-modal-sm" aria-describedby={undefined}>
            <div className="app-modal-header">
              <Dialog.Title className="app-modal-title">Clear Failed &amp; Aborted Specs?</Dialog.Title>
              <Dialog.Close asChild>
                <button className="icon-btn" type="button" aria-label="Close">
                  <X size={16} strokeWidth={2} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <div className="app-modal-body">
              <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: 1.5 }}>
                Permanently delete <strong>{attentionCount}</strong> failed or aborted{' '}
                {attentionCount === 1 ? 'session' : 'sessions'} in {meta.title}? This action cannot be undone.
              </p>
            </div>
            <div className="app-modal-footer">
              <Dialog.Close asChild>
                <button type="button" className="btn-secondary btn-sm">
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="btn-danger btn-sm btn-with-icon"
                disabled={isRunning}
                onClick={() => {
                  const ids = failedOrAbortedSpecs.map((s) => s.id);
                  setConfirmBulkClear(false);
                  for (const id of ids) {
                    onDeleteSpec(id);
                  }
                }}
              >
                <Trash2 size={13} strokeWidth={2} aria-hidden="true" />
                <span>Delete {attentionCount}</span>
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
};

export const HistoryView = React.memo(HistoryViewInner);
HistoryView.displayName = 'HistoryView';
