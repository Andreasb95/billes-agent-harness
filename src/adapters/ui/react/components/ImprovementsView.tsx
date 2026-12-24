import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  FilePlus2,
  GitBranch,
  Lightbulb,
  PenLine,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { ImprovementProposal, SpecSummary } from '../types';
import { MarkdownView } from './MarkdownView';

interface ImprovementsViewProps {
  proposals: ImprovementProposal[];
  specs?: SpecSummary[];
  onRefresh: () => void;
  onUpdateStatus: (
    id: string,
    status: 'new' | 'accepted' | 'rejected' | 'implemented',
    rejectionNote?: string
  ) => Promise<void>;
  onViewSpec?: (id: string) => void;
  onToast?: (msg: string, variant?: 'info' | 'success' | 'error') => void;
}

const PRIORITY_RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

type ChangeKind = 'create' | 'update' | 'prompt' | 'guardrail' | 'workflow';

function getChangeMeta(p: ImprovementProposal): {
  kind: ChangeKind;
  badgeText: string;
  targetKindLabel: 'Skill' | 'Role' | 'Guardrail' | 'Workflow';
  targetName?: string;
} {
  if (p.skillAction === 'create') {
    return { kind: 'create', badgeText: 'New Skill', targetKindLabel: 'Skill', targetName: p.targetName };
  }
  if (p.skillAction === 'update' || p.targetType === 'skill') {
    return { kind: 'update', badgeText: 'Update Skill', targetKindLabel: 'Skill', targetName: p.targetName };
  }
  if (p.targetType === 'guardrail') {
    return { kind: 'guardrail', badgeText: 'Guardrail', targetKindLabel: 'Guardrail', targetName: p.targetName };
  }
  if (p.targetType === 'workflow') {
    return { kind: 'workflow', badgeText: 'Workflow', targetKindLabel: 'Workflow', targetName: p.targetName };
  }
  return { kind: 'prompt', badgeText: 'Role Prompt', targetKindLabel: 'Role', targetName: p.targetName };
}

function ChangeKindIcon({ kind, size = 14 }: { kind: ChangeKind; size?: number }) {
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
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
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
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionNotes, setRejectionNotes] = useState<Record<string, string>>({});
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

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
      if (statusFilter === 'implemented') {
        if (p.status !== 'implemented' && p.status !== 'accepted') return false;
      } else if (statusFilter !== 'all' && p.status !== statusFilter) {
        return false;
      }
      if (typeFilter !== 'all' && p.targetType !== typeFilter) return false;
      if (flowFilter !== 'all' && p.source.flowType !== flowFilter) return false;
      if (q) {
        const hay = `${p.title} ${p.summary} ${p.problemDescription} ${p.proposedChange} ${p.targetName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'priority') {
        const pa = PRIORITY_RANK[a.priority] ?? 9;
        const pb = PRIORITY_RANK[b.priority] ?? 9;
        if (pa !== pb) return pa - pb;
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [proposals, search, statusFilter, typeFilter, flowFilter, sortBy]);

  // Auto-expand first item if nothing explicitly toggled and there are items
  const activeExpandedId = useMemo(() => {
    if (expandedId !== null) return expandedId;
    return filtered.length > 0 ? filtered[0].id : null;
  }, [expandedId, filtered]);

  const handleStatusChange = async (
    id: string,
    status: 'new' | 'accepted' | 'rejected' | 'implemented',
    note?: string
  ) => {
    setUpdatingId(id);
    try {
      await onUpdateStatus(id, status, note);
      if (status === 'rejected') {
        setRejectingId(null);
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onToast?.('Copied proposed change', 'success');
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      onToast?.('Could not copy to clipboard', 'error');
    }
  };

  const hasActiveFilter = statusFilter !== 'all' || typeFilter !== 'all' || flowFilter !== 'all' || search.trim() !== '';
  const implementedTotal = statusCounts.implemented + statusCounts.accepted;

  return (
    <section id="view-improvements" className="view-section active">
      <div className="imp-min-container">
        {/* Minimal Top Bar: Underline Queue Tabs + Quiet Controls */}
        <div className="imp-min-header">
          <div className="imp-min-top-row">
            <div className="imp-min-tabs" role="tablist" aria-label="Improvement queues">
              {([
                { id: 'new', label: 'Pending', count: statusCounts.new },
                { id: 'implemented', label: 'Applied', count: implementedTotal },
                { id: 'rejected', label: 'Dismissed', count: statusCounts.rejected },
                { id: 'all', label: 'All', count: statusCounts.all },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === tab.id}
                  className={`imp-min-tab${statusFilter === tab.id ? ' active' : ''}`}
                  onClick={() => {
                    setStatusFilter(tab.id);
                    setExpandedId(null);
                  }}
                >
                  <span>{tab.label}</span>
                  <span className="imp-min-tab-count">({tab.count})</span>
                </button>
              ))}
            </div>

            <div className="imp-min-actions">
              <div className="imp-min-search-wrap">
                <Search className="imp-min-search-icon" size={13} strokeWidth={2} aria-hidden="true" />
                <input
                  id="impSearchInput"
                  className="imp-min-search"
                  type="search"
                  placeholder="Filter queue..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <button
                type="button"
                className={`imp-min-ghost-btn${showFilters ? ' active' : ''}`}
                onClick={() => setShowFilters((v) => !v)}
                title="Toggle filters and sorting"
              >
                <SlidersHorizontal size={13} strokeWidth={2} aria-hidden="true" />
                <span>Filter</span>
              </button>
              <button
                id="impRefreshBtn"
                className="imp-min-refresh-btn"
                type="button"
                onClick={onRefresh}
                title="Refresh proposals"
              >
                <RefreshCw size={13} strokeWidth={2} aria-hidden="true" />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {statusFilter === 'all' && (
            <p className="imp-min-quiet-line mono">
              {statusCounts.new} pending &middot; {implementedTotal} applied &middot; {statusCounts.rejected} dismissed &middot; showing {filtered.length} {filtered.length === 1 ? 'item' : 'items'}
            </p>
          )}
        </div>

        {/* Collapsible Extra Filters */}
        {showFilters && (
          <div className="imp-filters-row imp-filters-compact" style={{ marginBottom: 12 }}>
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
            <select
              id="impSortSelect"
              aria-label="Sort proposals"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'priority' | 'newest')}
            >
              <option value="priority">Sort: Priority</option>
              <option value="newest">Sort: Newest</option>
            </select>
          </div>
        )}

        {/* Hairline Accordion List */}
        <div id="improvementsList" className="imp-min-queue">
          {filtered.length === 0 ? (
            <div className="imp-empty-minimal">
              <div className="imp-empty-icon" aria-hidden="true">
                <Lightbulb size={22} strokeWidth={1.7} />
              </div>
              <div className="imp-empty-title">
                {proposals.length === 0 ? 'No improvement proposals yet' : 'No proposals match these filters'}
              </div>
              <div className="imp-empty-desc">
                {proposals.length === 0
                  ? 'After a workflow completes, the evaluation agent automatically detects friction and suggests new skills or updates here.'
                  : 'Try clearing your search or switching to another status tab.'}
              </div>
              {hasActiveFilter && (
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  onClick={() => {
                    setStatusFilter('all');
                    setTypeFilter('all');
                    setFlowFilter('all');
                    setSearch('');
                  }}
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            filtered.map((p, idx) => {
              const meta = getChangeMeta(p);
              const isExpanded = activeExpandedId === p.id;
              const isBusy = updatingId === p.id;
              const matchingSpec = specs.find((s) => s.id === p.source.runId);
              const shortCode = `IMP-${String(proposals.length - idx).padStart(3, '0')}`;
              const dotClass =
                p.priority === 'high'
                  ? 'high'
                  : p.priority === 'medium'
                    ? 'medium'
                    : 'low';

              return (
                <article
                  key={p.id}
                  className={`imp-min-row${isExpanded ? ' expanded' : ''}`}
                  data-expanded={isExpanded ? 'true' : 'false'}
                >
                  <div className="imp-min-row-head">
                    <button
                      type="button"
                      className="imp-min-toggle"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedId(isExpanded ? '' : p.id)}
                    >
                      <span
                        className={`imp-min-priority-pill ${dotClass}`}
                        title={`Priority: ${p.priority}`}
                      >
                        {p.priority.toUpperCase()}
                      </span>
                      <div className="imp-min-row-text">
                        <div className="imp-min-title-line">
                          <span className="imp-min-id mono">{shortCode}</span>
                          <span className="imp-min-title">{p.title}</span>
                          <span className="imp-min-kind-pill">
                            <ChangeKindIcon kind={meta.kind} size={12} />
                            <span>{meta.badgeText}</span>
                          </span>
                        </div>
                        <span className="imp-min-meta mono">
                          {meta.targetName ? `${meta.targetKindLabel}: ${meta.targetName} · ` : `${meta.targetKindLabel} · `}
                          {p.source.flowType}
                          {p.source.featureTitle ? ` · ${p.source.featureTitle}` : ''}
                          {p.createdAt ? ` · ${formatShortDate(p.createdAt)}` : ''}
                        </span>
                      </div>
                    </button>

                    <div className="imp-min-row-controls">
                      {p.status !== 'implemented' && p.status !== 'rejected' && (
                        <div className="imp-min-quick-actions">
                          <button
                            type="button"
                            className="imp-min-icon-btn reject"
                            title="Dismiss"
                            aria-label={`Dismiss ${p.title}`}
                            disabled={isBusy}
                            onClick={() => {
                              setExpandedId(p.id);
                              setRejectingId(rejectingId === p.id ? null : p.id);
                            }}
                          >
                            <X size={13} strokeWidth={2.2} aria-hidden="true" />
                            <span>Dismiss</span>
                          </button>
                          <button
                            type="button"
                            className="imp-min-icon-btn approve"
                            title={
                              p.skillAction === 'create'
                                ? 'Create New Skill'
                                : p.skillAction === 'update'
                                  ? '+ Add to Existing Skill'
                                  : 'Apply'
                            }
                            aria-label={`Approve ${p.title}`}
                            disabled={isBusy}
                            onClick={() => void handleStatusChange(p.id, 'accepted')}
                          >
                            <Check size={13} strokeWidth={2.4} aria-hidden="true" />
                            <span>
                              {p.skillAction === 'create'
                                ? 'Create Skill'
                                : p.skillAction === 'update'
                                  ? 'Update Skill'
                                  : 'Apply'}
                            </span>
                          </button>
                        </div>
                      )}
                      {p.status === 'rejected' && (
                        <button
                          type="button"
                          className="imp-min-ghost-btn"
                          disabled={isBusy}
                          onClick={() => void handleStatusChange(p.id, 'new')}
                        >
                          <RotateCcw size={12} />
                          <span>Reopen</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="imp-min-chevron-btn"
                        aria-label={`Toggle details for ${p.title}`}
                        onClick={() => setExpandedId(isExpanded ? '' : p.id)}
                      >
                        <ChevronDown
                          size={15}
                          className={`imp-min-chevron${isExpanded ? ' open' : ''}`}
                          aria-hidden="true"
                        />
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="imp-min-details">
                      {/* Quiet Left-Border Rationale */}
                      <div className={`imp-min-rationale ${dotClass}`}>
                        <div className="imp-min-rationale-head">
                          <span className="imp-min-kicker">Why proposed</span>
                          <span className="imp-min-confidence mono">
                            Priority: {p.priority} &middot; Status: {p.status}
                          </span>
                        </div>
                        <p className="imp-min-summary">{p.summary}</p>
                        {p.problemDescription && (
                          <details className="imp-min-evidence-details">
                            <summary className="imp-min-evidence-summary">
                              View problem description &amp; run context
                            </summary>
                            <div className="imp-min-evidence-box">
                              <MarkdownView content={p.problemDescription} />
                              {matchingSpec && onViewSpec && (
                                <button
                                  type="button"
                                  className="imp-min-source-link"
                                  onClick={() => onViewSpec(matchingSpec.id)}
                                >
                                  <span>Open source run ({matchingSpec.featureTitle || matchingSpec.id})</span>
                                  <ArrowUpRight size={12} />
                                </button>
                              )}
                            </div>
                          </details>
                        )}
                      </div>

                      {/* Quiet Inline Diff / Proposed Change */}
                      {p.proposedChange && (
                        <div className="imp-min-diff-wrap">
                          <div className="imp-min-diff-head">
                            <span className="mono">
                              Proposed {meta.targetKindLabel}
                              {meta.targetName ? ` → ${meta.targetName}` : ''}
                            </span>
                            <button
                              type="button"
                              className="imp-min-copy-btn"
                              onClick={() => void handleCopy(p.id, p.proposedChange)}
                            >
                              {copiedId === p.id ? <Check size={12} /> : <Copy size={12} />}
                              <span>{copiedId === p.id ? 'Copied' : 'Copy'}</span>
                            </button>
                          </div>
                          <pre className="imp-min-diff-pre mono">{p.proposedChange}</pre>
                        </div>
                      )}

                      {p.appliedSkillPath && (
                        <div className="imp-min-applied-note mono">
                          Applied to: {p.appliedSkillPath}
                        </div>
                      )}

                      {rejectingId === p.id && (
                        <div className="imp-min-reject-bar">
                          <input
                            type="text"
                            placeholder="Optional dismissal note..."
                            value={rejectionNotes[p.id] || ''}
                            onChange={(e) =>
                              setRejectionNotes((prev) => ({ ...prev, [p.id]: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                void handleStatusChange(p.id, 'rejected', rejectionNotes[p.id]);
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn-danger btn-sm"
                            disabled={isBusy}
                            onClick={() => void handleStatusChange(p.id, 'rejected', rejectionNotes[p.id])}
                          >
                            Confirm Dismiss
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
};
