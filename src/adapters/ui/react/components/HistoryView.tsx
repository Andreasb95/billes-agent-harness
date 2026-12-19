import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Eye, History, Play, Plus, Search, Trash2, X } from 'lucide-react';
import { FLOW_MODES, SpecSummary } from '../types';
import { Select } from './Select';

interface HistoryViewProps {
  specs: SpecSummary[];
  activeSpecId: string | null;
  isRunning: boolean;
  onNewSpec: () => void;
  onViewSpec: (id: string) => void;
  onResumeSpec: (id: string) => void;
  onDeleteSpec: (id: string) => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  specs,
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

  const filtered = specs.filter((s) => {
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

  return (
    <section id="view-history" className="view-section active">
      <div className="card" id="historyCard">
        <div className="card-header-row">
          <h2>Spec History</h2>
          <button id="newSpecBtn" className="btn-primary btn-sm btn-with-icon" type="button" onClick={onNewSpec}>
            <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
            <span>New Spec</span>
          </button>
        </div>
        <div className="history-filters">
          <div className="search-input-wrap">
            <Search size={14} strokeWidth={2} className="search-input-icon" aria-hidden="true" />
            <input
              id="specSearchInput"
              type="search"
              placeholder="Search specs by title, branch, or stage..."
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
                {specs.length === 0 ? 'No Specs Recorded Yet' : 'No Matching Specs Found'}
              </div>
              <div className="empty-state-desc">
                {specs.length === 0
                  ? 'Start a new SDD, System Design, or Prototyping flow to see your spec history here.'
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
