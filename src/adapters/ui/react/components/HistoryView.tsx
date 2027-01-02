import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Eye, History, Play, Plus, Search, Trash2, X } from 'lucide-react';
import { FLOW_MODES, SpecSummary } from '../types';
import { Select } from './Select';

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
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const meta = HISTORY_META[flowFilter];

  const scopedSpecs = specs.filter((s) => (s.flowMode || 'sdd') === flowFilter);

  const filtered = scopedSpecs.filter((s) => {
    const matchesStatus = statusFilter === 'all' || s.status === statusFilter;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      (s.featureTitle || '').toLowerCase().includes(q) ||
      (s.id || '').toLowerCase().includes(q) ||
      (s.currentStage || '').toLowerCase().includes(q);
    return matchesStatus && matchesSearch;
  });

  const specToDelete = confirmDeleteId ? specs.find((s) => s.id === confirmDeleteId) || null : null;
  const completedCount = scopedSpecs.filter((s) => s.status === 'completed').length;
  const openCount = scopedSpecs.filter((s) => s.status === 'open').length;
  const attentionCount = scopedSpecs.filter((s) => s.status === 'failed' || s.status === 'aborted').length;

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
          <button id="newSpecBtn" className="btn-primary btn-sm btn-with-icon" type="button" onClick={onNewSpec}>
            <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
            <span>{meta.newBtn}</span>
          </button>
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
                    <div className="spec-title">
                      {s.featureTitle}{' '}
                      <span className={`pill pill-${s.status}`}>{s.status}</span>{' '}
                      <span className="pill">{flowLabel}</span>
                    </div>
                    <div className="spec-sub">
                      Stage: {s.currentStage}
                      {s.featureBranch ? ` · Branch: ${s.featureBranch}` : ''}
                      {s.devOrg ? ` · Org: ${s.devOrg}` : ''}
                      {` · Updated: ${new Date(s.updatedAt).toLocaleString()}`}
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
    </section>
  );
};

export const HistoryView = React.memo(HistoryViewInner);
HistoryView.displayName = 'HistoryView';
