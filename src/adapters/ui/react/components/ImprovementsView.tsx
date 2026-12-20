import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Activity,
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  FilePlus2,
  GitBranch,
  Lightbulb,
  PenLine,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  RefreshCw,
  X,
  Zap,
  CheckCircle2,
  ArrowUpRight,
} from 'lucide-react';
import { ImprovementProposal, SpecSummary } from '../types';
import { MarkdownView } from './MarkdownView';

interface ImprovementsViewProps {
  proposals: ImprovementProposal[];
  specs?: SpecSummary[];
  onRefresh: () => void;
  onUpdateStatus: (id: string, status: 'new' | 'accepted' | 'rejected' | 'implemented', rejectionNote?: string) => Promise<void>;
  onViewSpec?: (id: string) => void;
  onToast?: (msg: string, variant?: 'info' | 'success' | 'error') => void;
}

const PRIORITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

type ChangeKind = 'create' | 'update' | 'prompt' | 'guardrail' | 'workflow';

function getChangeMeta(p: ImprovementProposal): {
  kind: ChangeKind;
  badgeText: string;
  targetName?: string;
} {
  if (p.skillAction === 'create') {
    return { kind: 'create', badgeText: 'New Skill', targetName: p.targetName };
  }
  if (p.skillAction === 'update' || p.targetType === 'skill') {
    return { kind: 'update', badgeText: 'Update Existing Skill', targetName: p.targetName };
  }
  if (p.targetType === 'guardrail') {
    return { kind: 'guardrail', badgeText: 'Guardrail', targetName: p.targetName };
  }
  if (p.targetType === 'workflow') {
    return { kind: 'workflow', badgeText: 'Workflow', targetName: p.targetName };
  }
  return { kind: 'prompt', badgeText: 'Agent Prompt', targetName: p.targetName };
}

function ChangeKindIcon({ kind, size = 16 }: { kind: ChangeKind; size?: number }) {
  switch (kind) {
    case 'create':
      return <FilePlus2 size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'update':
      return <PenLine size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'guardrail':
      return <ShieldCheck size={size} strokeWidth={1.9} aria-hidden="true" />;
    case 'workflow':
      return <GitBranch size={size} strokeWidth={1.9} aria-hidden="true" />;
    default:
      return <Sparkles size={size} strokeWidth={1.9} aria-hidden="true" />;
  }
}

function formatShortDate(iso?: string): string {
  if (!iso) {
    return '';
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const ImprovementsView: React.FC<ImprovementsViewProps> = ({
  proposals,
  specs = [],
  onRefresh,
  onUpdateStatus,
  onViewSpec,
  onToast,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'new' | 'accepted' | 'implemented' | 'rejected'>('new');
  const [typeFilter, setTypeFilter] = useState('all');
  const [flowFilter, setFlowFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'priority' | 'newest'>('priority');
  const [showFilters, setShowFilters] = useState(false);
  const [modalProposalId, setModalProposalId] = useState<string | null>(null);
  const [rejectionNote, setRejectionNote] = useState('');
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [testingEvalId, setTestingEvalId] = useState<string | null>(null);

  const statusCounts = useMemo(() => {
    const counts = { all: proposals.length, new: 0, accepted: 0, implemented: 0, rejected: 0 };
    for (const p of proposals) {
      if (p.status in counts) counts[p.status as keyof typeof counts]++;
    }
    return counts;
  }, [proposals]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = proposals.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) {
        return false;
      }
      if (typeFilter !== 'all' && p.targetType !== typeFilter) {
        return false;
      }
      if (flowFilter !== 'all' && p.source.flowType !== flowFilter) {
        return false;
      }
      if (q) {
        const hay = `${p.title} ${p.summary} ${p.problemDescription} ${p.proposedChange} ${p.targetName || ''}`.toLowerCase();
        if (!hay.includes(q)) {
          return false;
        }
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'priority') {
        const pa = PRIORITY_RANK[a.priority] ?? 9;
        const pb = PRIORITY_RANK[b.priority] ?? 9;
        if (pa !== pb) {
          return pa - pb;
        }
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [proposals, search, statusFilter, typeFilter, flowFilter, sortBy]);

  const selected = useMemo(
    () => (modalProposalId ? proposals.find((p) => p.id === modalProposalId) || null : null),
    [modalProposalId, proposals]
  );
  const selectedIndex = selected ? filtered.findIndex((p) => p.id === selected.id) : -1;
  const matchingSpec = selected ? specs.find((s) => s.id === selected.source.runId) : undefined;

  useEffect(() => {
    if (!selected) {
      return;
    }
    const handleKey = (e: KeyboardEvent) => {
      if (document.activeElement?.tagName === 'INPUT') {
        return;
      }
      if (e.key === 'ArrowRight' && selectedIndex >= 0 && selectedIndex < filtered.length - 1) {
        setRejectionNote('');
        setModalProposalId(filtered[selectedIndex + 1].id);
      } else if (e.key === 'ArrowLeft' && selectedIndex > 0) {
        setRejectionNote('');
        setModalProposalId(filtered[selectedIndex - 1].id);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [selected, selectedIndex, filtered]);

  const openModal = (p: ImprovementProposal) => {
    setRejectionNote('');
    setModalProposalId(p.id);
  };

  const handleTestEvalGate = async (id: string) => {
    setTestingEvalId(id);
    try {
      const res = await fetch('/api/improvements/eval-gate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json();
      if (!res.ok) {
        onToast?.(data?.error || 'Eval-gating failed', 'error');
      } else {
        onToast?.(
          data.evalGateResult?.delta?.improved
            ? `Eval-Gate PASSED (${data.evalGateResult.baseline.score} -> ${data.evalGateResult.candidate.score})`
            : `Eval-Gate completed (${data.evalGateResult?.baseline?.score ?? 0} -> ${data.evalGateResult?.candidate?.score ?? 0})`,
          data.evalGateResult?.delta?.improved ? 'success' : 'info'
        );
        onRefresh();
      }
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Eval-gating failed', 'error');
    } finally {
      setTestingEvalId(null);
    }
  };

  const handleStatusChange = async (
    id: string,
    status: 'new' | 'accepted' | 'rejected' | 'implemented',
    note?: string
  ) => {
    setUpdatingId(id);
    try {
      await onUpdateStatus(id, status, note);
      if (status === 'rejected') {
        setRejectionNote('');
        setModalProposalId(null);
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const hasActiveFilter = statusFilter !== 'all' || typeFilter !== 'all' || flowFilter !== 'all' || search.trim() !== '';

  return (
    <section id="view-improvements" className="view-section active">
      <div className="imp-shell">
        {/* Top Header */}
        <div className="imp-page-head">
          <div className="imp-page-head-left">
            <div className="imp-page-icon" aria-hidden="true">
              <Sparkles size={18} strokeWidth={2} />
            </div>
            <div>
              <h2 className="imp-page-title">Identified Improvements</h2>
              <p className="imp-page-sub">Review post-run skill updates, new skills, and friction insights.</p>
            </div>
          </div>

          <div className="imp-topbar-controls">
            <div className="imp-search-wrap">
              <Search className="imp-search-icon" size={14} strokeWidth={2} aria-hidden="true" />
              <input
                id="impSearchInput"
                className="imp-search-compact"
                type="search"
                placeholder="Search changes..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <button
              type="button"
              className={`imp-ghost-btn${showFilters ? ' active' : ''}`}
              onClick={() => setShowFilters((v) => !v)}
              title="Toggle filters and sorting"
            >
              <SlidersHorizontal size={13} strokeWidth={2} aria-hidden="true" />
              <span>Filter</span>
            </button>

            <button id="impRefreshBtn" className="imp-ghost-btn" type="button" onClick={onRefresh} title="Refresh proposals">
              <RefreshCw size={13} strokeWidth={2} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Segmented Control */}
        <div className="imp-segmented-bar">
          <div className="imp-segmented-group" role="tablist" aria-label="Filter proposals by status">
            {([
              { id: 'new', label: 'New', dot: 'status-new' },
              { id: 'accepted', label: 'Accepted', dot: 'status-accepted' },
              { id: 'implemented', label: 'Implemented', dot: 'status-implemented' },
              { id: 'rejected', label: 'Rejected', dot: 'status-rejected' },
              { id: 'all', label: 'All', dot: '' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={statusFilter === tab.id}
                className={`imp-seg-tab${statusFilter === tab.id ? ' active' : ''}`}
                onClick={() => setStatusFilter(tab.id)}
              >
                {tab.dot && <span className={`imp-status-dot ${tab.dot}`} />}
                <span>{tab.label}</span>
                <span className="imp-seg-count">{statusCounts[tab.id]}</span>
              </button>
            ))}
          </div>

          <span className="imp-result-hint">
            {filtered.length} {filtered.length === 1 ? 'item' : 'items'}
          </span>
        </div>

        {/* Collapsible Extra Filters */}
        {showFilters && (
          <div className="imp-filters-row imp-filters-compact">
            <select id="impTypeFilter" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="all">All Targets</option>
              <option value="skill">Skill</option>
              <option value="agent-prompt">Agent Prompt</option>
              <option value="guardrail">Guardrail</option>
              <option value="workflow">Workflow</option>
            </select>
            <select id="impFlowFilter" value={flowFilter} onChange={(e) => setFlowFilter(e.target.value)}>
              <option value="all">All Flows</option>
              <option value="SDD">SDD</option>
              <option value="System Design">System Design</option>
              <option value="Build on the Go">Build on the Go</option>
            </select>
            <select id="impSortSelect" aria-label="Sort proposals" value={sortBy} onChange={(e) => setSortBy(e.target.value as 'priority' | 'newest')}>
              <option value="priority">Sort: Priority</option>
              <option value="newest">Sort: Newest</option>
            </select>
          </div>
        )}

        {/* Unified 2026 Hairline List */}
        <div id="improvementsList" className="imp-surface-list">
          {filtered.length === 0 ? (
            <div className="imp-empty-minimal">
              <div className="imp-empty-icon" aria-hidden="true">
                <Lightbulb size={22} strokeWidth={1.7} />
              </div>
              <div className="imp-empty-title">
                {proposals.length === 0 ? 'No Identified Changes Yet' : 'No Matching Changes'}
              </div>
              <div className="imp-empty-desc">
                {proposals.length === 0
                  ? 'After a workflow completes, the evaluation agent automatically detects friction and suggests new skills or updates here.'
                  : `Nothing matches your current filter (${statusCounts.all} total in inbox).`}
              </div>
              {proposals.length > 0 && hasActiveFilter && (
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  style={{ marginTop: 10 }}
                  onClick={() => {
                    setStatusFilter('all');
                    setTypeFilter('all');
                    setFlowFilter('all');
                    setSearch('');
                  }}
                >
                  View All ({proposals.length})
                </button>
              )}
            </div>
          ) : (
            filtered.map((p) => {
              const meta = getChangeMeta(p);
              const dateLabel = formatShortDate(p.createdAt);
              return (
                <button
                  key={p.id}
                  type="button"
                  className="imp-row"
                  onClick={() => openModal(p)}
                >
                  <div className={`imp-row-glyph kind-${meta.kind}`}>
                    <ChangeKindIcon kind={meta.kind} size={16} />
                  </div>

                  <div className="imp-row-body">
                    <div className="imp-row-top">
                      <span className="imp-row-title">{p.title}</span>
                      {p.priority === 'high' && (
                        <span className="imp-prio-pill" title="High priority">
                          <span className="imp-prio-dot" />
                          High
                        </span>
                      )}
                    </div>

                    <div className="imp-row-meta">
                      <span className={`imp-kind-label kind-${meta.kind}`}>{meta.badgeText}</span>
                      {meta.targetName && (
                        <>
                          <span className="imp-meta-dot" />
                          <span className="imp-target-mono">{meta.targetName}</span>
                        </>
                      )}
                      <span className="imp-meta-dot" />
                      <span>{p.source.flowType}</span>
                      {dateLabel && (
                        <>
                          <span className="imp-meta-dot" />
                          <span>{dateLabel}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="imp-row-end">
                    <span className={`imp-status-chip status-${p.status}`}>
                      <span className={`imp-status-dot status-${p.status}`} />
                      {p.status}
                    </span>
                    <ChevronRight className="imp-row-chevron" size={16} strokeWidth={2} aria-hidden="true" />
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Radix UI Accessible Modal */}
      <Dialog.Root
        open={Boolean(selected)}
        onOpenChange={(isOpen) => {
          if (!isOpen) setModalProposalId(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="imp-radix-overlay" />
          {selected && (() => {
            const meta = getChangeMeta(selected);
            return (
              <Dialog.Content className="imp-radix-content" aria-describedby={undefined}>
                <div className="imp-modal-header">
                  <div className="imp-modal-head-left">
                    <div className={`imp-row-glyph imp-modal-glyph kind-${meta.kind}`}>
                      <ChangeKindIcon kind={meta.kind} size={20} />
                    </div>
                    <div className="imp-modal-title-wrap">
                      <div className="imp-modal-badges">
                        <span className={`imp-change-badge kind-${meta.kind}`}>
                          <ChangeKindIcon kind={meta.kind} size={12} />
                          <span>{meta.badgeText}</span>
                        </span>
                        {meta.targetName && <code className="imp-target-chip">{meta.targetName}</code>}
                        <span className={`imp-status-chip status-${selected.status}`}>
                          <span className={`imp-status-dot status-${selected.status}`} />
                          {selected.status}
                        </span>
                        {selected.priority === 'high' && (
                          <span className="imp-prio-pill">
                            <span className="imp-prio-dot" />
                            High Priority
                          </span>
                        )}
                      </div>
                      <Dialog.Title className="imp-modal-title">{selected.title}</Dialog.Title>
                      <div className="imp-detail-submeta">
                        <span className="imp-submeta-item">
                          <Zap size={12} strokeWidth={2} aria-hidden="true" />
                          {selected.source.flowType}
                        </span>
                        {selected.source.stage && (
                          <>
                            <span>&middot;</span>
                            <span>Stage: {selected.source.stage}</span>
                          </>
                        )}
                        <span>&middot;</span>
                        <span>
                          Run:{' '}
                          {matchingSpec && onViewSpec ? (
                            <button
                              type="button"
                              className="imp-run-link"
                              onClick={() => {
                                setModalProposalId(null);
                                onViewSpec(matchingSpec.id);
                              }}
                            >
                              <span>{selected.source.runId}</span>
                              <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
                            </button>
                          ) : (
                            <code>{selected.source.runId}</code>
                          )}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="imp-modal-nav">
                    {filtered.length > 1 && selectedIndex >= 0 && (
                      <div className="imp-modal-pager" title="Use Left/Right arrow keys to navigate">
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={selectedIndex <= 0}
                          onClick={() => openModal(filtered[selectedIndex - 1])}
                          aria-label="Previous proposal"
                        >
                          <ChevronLeft size={15} strokeWidth={2} />
                        </button>
                        <span className="imp-pager-count">{selectedIndex + 1} / {filtered.length}</span>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={selectedIndex >= filtered.length - 1}
                          onClick={() => openModal(filtered[selectedIndex + 1])}
                          aria-label="Next proposal"
                        >
                          <ChevronRight size={15} strokeWidth={2} />
                        </button>
                      </div>
                    )}
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        className="icon-btn imp-close-btn"
                        aria-label="Close modal (Esc)"
                        title="Close (Esc)"
                      >
                        <X size={18} strokeWidth={2} />
                      </button>
                    </Dialog.Close>
                  </div>
                </div>

                <div className="imp-modal-body">
                  {selected.status === 'rejected' && selected.rejectionNote && (
                    <div className="imp-rejection-note">
                      <strong>Rejection note:</strong> {selected.rejectionNote}
                    </div>
                  )}

                  <div className="imp-modal-section">
                    <div className="imp-section-head">
                      <AlertCircle size={14} strokeWidth={2} aria-hidden="true" />
                      <span>Why This Change Was Identified</span>
                    </div>
                    <p className="imp-problem-text">{selected.problemDescription}</p>
                  </div>

                  {selected.frictionMoments.length > 0 && (
                    <details className="imp-evidence-card" open={selected.frictionMoments.length <= 2}>
                      <summary className="imp-section-head">
                        <Activity size={14} strokeWidth={2} aria-hidden="true" />
                        <span>Captured Friction Evidence</span>
                        <span className="imp-seg-count">{selected.frictionMoments.length}</span>
                      </summary>
                      <div className="imp-moments-list" style={{ marginTop: 10 }}>
                        {selected.frictionMoments.map((m) => (
                          <div key={m.id} className="imp-moment-item">
                            <div className="imp-moment-head">
                              <span>{m.kind}{m.role ? ` · ${m.role}` : ''} ({m.stage})</span>
                              <span>{new Date(m.timestamp).toLocaleTimeString()}</span>
                            </div>
                            <div style={{ fontSize: '0.83rem', fontWeight: 500 }}>{m.summary}</div>
                            {m.evidence && <pre className="imp-moment-evidence">{m.evidence}</pre>}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}

                  <div className="imp-modal-section">
                    <div className="imp-patch-header">
                      <div className="imp-section-head" style={{ margin: 0 }}>
                        <Code2 size={14} strokeWidth={2} aria-hidden="true" />
                        <span>Proposed Change</span>
                      </div>
                      <button
                        type="button"
                        className="imp-ghost-btn"
                        onClick={() => {
                          navigator.clipboard
                            ?.writeText(selected.proposedChange || '')
                            .then(() => {
                              setCopiedId(selected.id);
                              setTimeout(() => setCopiedId((cur) => (cur === selected.id ? null : cur)), 1500);
                              onToast?.('Proposed change copied.', 'success');
                            })
                            .catch(() => {});
                        }}
                      >
                        {copiedId === selected.id ? (
                          <>
                            <Check size={12} strokeWidth={2.4} />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy size={12} strokeWidth={2} />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                    <div className="imp-patch-block" style={{ marginTop: 8 }}>
                      <MarkdownView content={selected.proposedChange} />
                    </div>
                  </div>

                  {selected.evalGateResult && (
                    <div className="imp-modal-section" style={{ marginTop: 14 }}>
                      <div className="imp-section-head">
                        <Activity size={14} strokeWidth={2} aria-hidden="true" />
                        <span>Eval-Gating Scorecard Diff ({selected.evalGateResult.scenarioId})</span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 8 }}>
                        <div style={{ padding: 10, borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                          <div style={{ fontWeight: 600, fontSize: '0.82rem', marginBottom: 4 }}>Baseline (Before)</div>
                          <div style={{ fontSize: '0.8rem' }}>Status: {selected.evalGateResult.baseline.passed ? 'PASS' : 'FAIL'}</div>
                          <div style={{ fontSize: '0.8rem' }}>Score: {selected.evalGateResult.baseline.score}/100</div>
                          <div style={{ fontSize: '0.8rem' }}>LLM Calls: {selected.evalGateResult.baseline.llmCalls}</div>
                          <div style={{ fontSize: '0.8rem' }}>Tokens: {selected.evalGateResult.baseline.totalTokens}</div>
                          <div style={{ fontSize: '0.8rem' }}>Time: {(selected.evalGateResult.baseline.durationMs / 1000).toFixed(1)}s</div>
                        </div>
                        <div style={{ padding: 10, borderRadius: 8, border: '1px solid var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                          <div style={{ fontWeight: 600, fontSize: '0.82rem', marginBottom: 4 }}>
                            Candidate (With Skill) {selected.evalGateResult.delta.improved ? '· IMPROVED' : ''}
                          </div>
                          <div style={{ fontSize: '0.8rem' }}>Status: {selected.evalGateResult.candidate.passed ? 'PASS' : 'FAIL'}</div>
                          <div style={{ fontSize: '0.8rem' }}>
                            Score: {selected.evalGateResult.candidate.score}/100 (
                            {selected.evalGateResult.delta.scoreDelta >= 0 ? '+' : ''}
                            {selected.evalGateResult.delta.scoreDelta})
                          </div>
                          <div style={{ fontSize: '0.8rem' }}>LLM Calls: {selected.evalGateResult.candidate.llmCalls}</div>
                          <div style={{ fontSize: '0.8rem' }}>Tokens: {selected.evalGateResult.candidate.totalTokens}</div>
                          <div style={{ fontSize: '0.8rem' }}>Time: {(selected.evalGateResult.candidate.durationMs / 1000).toFixed(1)}s</div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="imp-modal-footer">
                  <div className="imp-footer-primary">
                    <button
                      type="button"
                      className="btn-secondary btn-sm imp-icon-action"
                      disabled={testingEvalId === selected.id}
                      onClick={() => void handleTestEvalGate(selected.id)}
                    >
                      <Zap size={14} strokeWidth={2} aria-hidden="true" />
                      <span>{testingEvalId === selected.id ? 'Testing Eval...' : 'Test mod Eval Suite'}</span>
                    </button>
                    {selected.status !== 'implemented' && (
                      <button
                        type="button"
                        className="btn-success btn-sm imp-icon-action"
                        disabled={updatingId === selected.id || selected.status === 'accepted'}
                        onClick={() => void handleStatusChange(selected.id, 'accepted')}
                      >
                        <Check size={14} strokeWidth={2.3} aria-hidden="true" />
                        <span>
                          {updatingId === selected.id
                            ? 'Applying...'
                            : selected.skillAction === 'create'
                              ? 'Create New Skill'
                              : selected.skillAction === 'update'
                                ? '+ Add to Existing Skill'
                                : 'Accept Change'}
                        </span>
                      </button>
                    )}

                    {selected.status === 'accepted' && (
                      <button
                        type="button"
                        className="btn-primary btn-sm imp-icon-action"
                        disabled={updatingId === selected.id}
                        onClick={() => void handleStatusChange(selected.id, 'implemented')}
                      >
                        <CheckCircle2 size={14} strokeWidth={2.2} aria-hidden="true" />
                        <span>Mark Implemented</span>
                      </button>
                    )}

                    {(selected.status === 'rejected' || selected.status === 'accepted') && (
                      <button
                        type="button"
                        className="btn-secondary btn-sm imp-icon-action"
                        disabled={updatingId === selected.id}
                        onClick={() => void handleStatusChange(selected.id, 'new')}
                      >
                        <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                        <span>Reopen</span>
                      </button>
                    )}
                  </div>

                  <div className="imp-footer-reject">
                    <input
                      type="text"
                      className="imp-reject-input"
                      placeholder="Reason for rejecting (optional)..."
                      value={rejectionNote}
                      onChange={(e) => setRejectionNote(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn-danger btn-sm imp-icon-action"
                      disabled={updatingId === selected.id || selected.status === 'rejected'}
                      onClick={() => void handleStatusChange(selected.id, 'rejected', rejectionNote.trim() || undefined)}
                    >
                      <X size={14} strokeWidth={2.2} aria-hidden="true" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
              </Dialog.Content>
            );
          })()}
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
};
