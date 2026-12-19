import React, { useState } from 'react';
import { FLOW_MODES, SpecSummary } from '../types';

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

  return (
    <section id="view-history" className="view-section active">
      <div className="card" id="historyCard">
        <div className="card-header-row">
          <h2>Spec History</h2>
          <button id="newSpecBtn" className="btn-primary btn-sm" type="button" onClick={onNewSpec}>
            + New Spec
          </button>
        </div>
        <div className="history-filters">
          <input
            id="specSearchInput"
            type="search"
            placeholder="Search specs by title, branch, or stage..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select id="specStatusFilter" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All Statuses</option>
            <option value="open">Open</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="aborted">Aborted</option>
          </select>
        </div>
        <div id="specList" className="spec-list">
          {filtered.length === 0 ? (
            <span className="empty-feed">
              {specs.length === 0 ? 'No specs recorded yet.' : 'No matching specs found.'}
            </span>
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
                    <button type="button" className="btn-secondary btn-sm" onClick={() => onViewSpec(s.id)}>
                      View
                    </button>
                    {s.status !== 'completed' && (
                      <button
                        type="button"
                        className="btn-primary btn-sm"
                        disabled={isRunning}
                        onClick={() => onResumeSpec(s.id)}
                      >
                        Resume
                      </button>
                    )}
                    {confirmDeleteId === s.id ? (
                      <>
                        <button
                          type="button"
                          className="btn-danger btn-sm"
                          disabled={isRunning}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            onDeleteSpec(s.id);
                          }}
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn-danger btn-sm"
                        disabled={isRunning}
                        onClick={() => setConfirmDeleteId(s.id)}
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
};
