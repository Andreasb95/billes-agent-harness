import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  Award,
  BarChart3,
  CheckCircle2,
  CheckSquare,
  Clock,
  Code2,
  Coins,
  Eye,
  GitBranch,
  LayoutGrid,
  Loader2,
  Play,
  ShieldCheck,
  Square,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { EvalScenarioMeta, EvalSuiteReport } from '../types';

type EvalScenarioReport = EvalSuiteReport['scenarios'][number];

interface EvalsViewProps {
  evalScenarios: EvalScenarioMeta[];
  latestEvalReport?: EvalSuiteReport;
  isEvalRunning: boolean;
  isRunning: boolean;
  evalProgressMsg: string;
  onRunEval: (scenarioIds: string[]) => void;
  embedded?: boolean;
}

function getDomainIcon(domain: string) {
  switch (domain.toLowerCase()) {
    case 'apex':
      return <Code2 size={15} strokeWidth={1.9} aria-hidden="true" />;
    case 'trigger':
      return <Zap size={15} strokeWidth={1.9} aria-hidden="true" />;
    case 'flow':
      return <GitBranch size={15} strokeWidth={1.9} aria-hidden="true" />;
    case 'lwc':
      return <LayoutGrid size={15} strokeWidth={1.9} aria-hidden="true" />;
    case 'permissions':
      return <ShieldCheck size={15} strokeWidth={1.9} aria-hidden="true" />;
    default:
      return <BarChart3 size={15} strokeWidth={1.9} aria-hidden="true" />;
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  const sec = ms / 1000;
  if (sec < 60) {
    return `${sec.toFixed(1)}s`;
  }
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${min}m ${rem}s`;
}

function getScoreTone(score: number): 'good' | 'warn' | 'bad' {
  if (score >= 80) {
    return 'good';
  }
  if (score >= 50) {
    return 'warn';
  }
  return 'bad';
}

const EvalsViewInner: React.FC<EvalsViewProps> = ({
  evalScenarios,
  latestEvalReport,
  isEvalRunning,
  isRunning,
  evalProgressMsg,
  onRunEval,
  embedded = false,
}) => {
  const [selectedEvalIds, setSelectedEvalIds] = useState<string[]>([]);
  const [domainFilter, setDomainFilter] = useState<string>('all');
  const [activeScorecard, setActiveScorecard] = useState<EvalScenarioReport | null>(null);

  const domains = useMemo(() => {
    const set = new Set<string>();
    for (const s of evalScenarios) {
      if (s.domain) set.add(s.domain);
    }
    return ['all', ...Array.from(set)];
  }, [evalScenarios]);

  const visibleScenarios = useMemo(() => {
    if (domainFilter === 'all') {
      return evalScenarios;
    }
    return evalScenarios.filter((s) => s.domain === domainFilter);
  }, [evalScenarios, domainFilter]);

  const reportByScenarioId = useMemo(() => {
    const map = new Map<string, EvalScenarioReport>();
    if (latestEvalReport?.scenarios) {
      for (const r of latestEvalReport.scenarios) {
        map.set(r.scenarioId, r);
      }
    }
    return map;
  }, [latestEvalReport]);

  const allVisibleSelected =
    visibleScenarios.length > 0 && visibleScenarios.every((s) => selectedEvalIds.includes(s.id));

  const toggleAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleScenarios.map((s) => s.id));
      setSelectedEvalIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedEvalIds((prev) => {
        const next = new Set(prev);
        for (const s of visibleScenarios) next.add(s.id);
        return Array.from(next);
      });
    }
  };

  const content = (
    <div id="evalsPanel">
      <div className={embedded ? 'subcard' : 'card'}>
        <div className="evals-header-row">
          <div>
            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Award size={18} strokeWidth={2} className="text-accent" aria-hidden="true" />
              <span>Bille's Agent Harness Benchmark Suite</span>
              <span className="pill">100-Point Rubric</span>
            </h3>
            <p className="evals-subtitle">
              Deterministic end-to-end Salesforce scenarios grading pipeline completion, metadata pre-flight, and best practices.
            </p>
          </div>
          <div className="evals-header-actions">
            {visibleScenarios.length > 1 && (
              <button
                type="button"
                className="btn-secondary btn-sm btn-with-icon"
                onClick={toggleAllVisible}
              >
                {allVisibleSelected ? (
                  <Square size={13} strokeWidth={2} aria-hidden="true" />
                ) : (
                  <CheckSquare size={13} strokeWidth={2} aria-hidden="true" />
                )}
                <span>{allVisibleSelected ? 'Deselect All' : 'Select All'}</span>
              </button>
            )}
            <button
              type="button"
              className="btn-primary btn-sm btn-with-icon"
              disabled={isEvalRunning || isRunning || selectedEvalIds.length === 0}
              onClick={() => onRunEval(selectedEvalIds)}
            >
              {isEvalRunning ? (
                <Loader2 size={13} strokeWidth={2.2} className="spin-icon" aria-hidden="true" />
              ) : (
                <Play size={13} strokeWidth={2.2} aria-hidden="true" />
              )}
              <span>{isEvalRunning ? 'Running Evals...' : `Run Selected (${selectedEvalIds.length})`}</span>
            </button>
          </div>
        </div>

        {evalProgressMsg && (
          <div className="evals-progress-banner btn-with-icon">
            {isEvalRunning && <Loader2 size={14} strokeWidth={2} className="spin-icon" aria-hidden="true" />}
            <span>{evalProgressMsg}</span>
          </div>
        )}

        {latestEvalReport && (
          <div className="evals-kpi-grid">
            <div className="evals-kpi-card">
              <div className="evals-kpi-label">Average Score</div>
              <div className="evals-kpi-value">
                <span>{latestEvalReport.averageScore}</span>
                <span className="evals-kpi-unit">/ 100</span>
              </div>
              <div className="evals-progress-track">
                <div
                  className={`evals-progress-fill tone-${getScoreTone(latestEvalReport.averageScore)}`}
                  style={{ width: `${Math.min(100, Math.max(0, latestEvalReport.averageScore))}%` }}
                />
              </div>
            </div>

            <div className="evals-kpi-card">
              <div className="evals-kpi-label">Scenarios Passed</div>
              <div className="evals-kpi-value">
                <span>{latestEvalReport.passedScenarios}</span>
                <span className="evals-kpi-unit">/ {latestEvalReport.totalScenarios}</span>
              </div>
              <div className="evals-kpi-sub">
                {latestEvalReport.passedScenarios === latestEvalReport.totalScenarios
                  ? 'All scenarios passed'
                  : `${latestEvalReport.totalScenarios - latestEvalReport.passedScenarios} scenario(s) need attention`}
              </div>
            </div>

            <div className="evals-kpi-card">
              <div className="evals-kpi-label">Duration &amp; Model</div>
              <div className="evals-kpi-value btn-with-icon" style={{ justifyContent: 'flex-start' }}>
                <Clock size={16} strokeWidth={2} className="text-accent" aria-hidden="true" />
                <span>{formatDuration(latestEvalReport.totalDurationMs)}</span>
              </div>
              <div className="evals-kpi-sub">
                {latestEvalReport.provider}
                {latestEvalReport.modelOverride ? ` · ${latestEvalReport.modelOverride}` : ''}
              </div>
            </div>

            <div className="evals-kpi-card">
              <div className="evals-kpi-label">Tokens &amp; Credits</div>
              <div className="evals-kpi-value btn-with-icon" style={{ justifyContent: 'flex-start' }}>
                <Coins size={16} strokeWidth={2} className="text-accent" aria-hidden="true" />
                <span>{latestEvalReport.totalAiCredits.toFixed(2)}</span>
                <span className="evals-kpi-unit">cr</span>
              </div>
              <div className="evals-kpi-sub">
                {(latestEvalReport.totalInputTokens + latestEvalReport.totalOutputTokens).toLocaleString()} total tokens
              </div>
            </div>
          </div>
        )}

        {domains.length > 2 && (
          <div className="evals-filter-pills" role="group" aria-label="Filter scenarios by domain">
            {domains.map((d) => (
              <button
                key={d}
                type="button"
                className={`evals-filter-pill${domainFilter === d ? ' active' : ''}`}
                onClick={() => setDomainFilter(d)}
              >
                {d === 'all' ? `All (${evalScenarios.length})` : d}
              </button>
            ))}
          </div>
        )}

        {evalScenarios.length === 0 ? (
          <div className="empty-state-box" style={{ marginTop: 12 }}>
            <BarChart3 size={26} strokeWidth={1.6} className="empty-state-icon" aria-hidden="true" />
            <div className="empty-state-title">No Benchmark Scenarios Loaded</div>
            <div className="empty-state-desc">
              Benchmark scenarios will appear here once the workspace context finishes loading.
            </div>
          </div>
        ) : (
          <div className="evals-list">
            {visibleScenarios.map((sc) => {
              const checked = selectedEvalIds.includes(sc.id);
              const report = reportByScenarioId.get(sc.id);
              const tone = report ? getScoreTone(report.score) : undefined;
              return (
                <div key={sc.id} className={`evals-item evals-item-rich${checked ? ' selected' : ''}`}>
                  <label className="evals-item-check">
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedEvalIds((prev) => [...prev, sc.id]);
                        else setSelectedEvalIds((prev) => prev.filter((id) => id !== sc.id));
                      }}
                    />
                    <span className="evals-domain-icon">{getDomainIcon(sc.domain)}</span>
                    <span className="evals-item-title">
                      <strong>{sc.title}</strong>
                      <span className="pill">{sc.domain}</span>
                    </span>
                  </label>

                  <div className="evals-item-right">
                    {report ? (
                      <>
                        <span className="evals-item-duration">{formatDuration(report.durationMs)}</span>
                        <span className={`evals-score-badge tone-${tone}`}>
                          {report.passed ? (
                            <CheckCircle2 size={13} strokeWidth={2.2} aria-hidden="true" />
                          ) : (
                            <XCircle size={13} strokeWidth={2.2} aria-hidden="true" />
                          )}
                          <span>{report.score}/100</span>
                        </span>
                        <button
                          type="button"
                          className="btn-secondary btn-xs btn-with-icon"
                          onClick={() => setActiveScorecard(report)}
                        >
                          <Eye size={12} strokeWidth={2} aria-hidden="true" />
                          <span>Scorecard</span>
                        </button>
                      </>
                    ) : (
                      <span className="evals-not-run">Not run yet</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <Dialog.Root open={Boolean(activeScorecard)} onOpenChange={(open) => { if (!open) setActiveScorecard(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="imp-radix-overlay" />
          <Dialog.Content className="card gate-card gate-modal radix-modal-centered" aria-describedby={undefined}>
            {activeScorecard && (
              <>
                <div className="gate-modal-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    {getDomainIcon(activeScorecard.domain)}
                    <Dialog.Title style={{ margin: 0 }}>{activeScorecard.title}</Dialog.Title>
                    <span className={`evals-score-badge tone-${getScoreTone(activeScorecard.score)}`}>
                      {activeScorecard.score}/100
                    </span>
                  </div>
                  <Dialog.Close asChild>
                    <button className="btn-secondary btn-sm btn-with-icon" type="button" aria-label="Close">
                      <X size={14} strokeWidth={2} aria-hidden="true" />
                      <span>Close</span>
                    </button>
                  </Dialog.Close>
                </div>

                <div className="evals-modal-body">
                  <div className="evals-rubric-grid">
                    {[
                      {
                        label: 'Pipeline & Review',
                        points: activeScorecard.rubric.pipelineAndReviewPoints,
                        max: 30,
                      },
                      {
                        label: 'Metadata Pre-flight',
                        points: activeScorecard.rubric.metadataPreflightPoints,
                        max: 25,
                      },
                      {
                        label: 'Salesforce Best Practices',
                        points: activeScorecard.rubric.bestPracticesPoints,
                        max: 25,
                      },
                      {
                        label: 'Scenario Assertions',
                        points: activeScorecard.rubric.scenarioAssertionsPoints,
                        max: 20,
                      },
                    ].map((row) => {
                      const pct = Math.round((row.points / row.max) * 100);
                      return (
                        <div key={row.label} className="evals-rubric-card">
                          <div className="evals-rubric-head">
                            <span>{row.label}</span>
                            <strong>
                              {row.points} / {row.max}
                            </strong>
                          </div>
                          <div className="evals-progress-track">
                            <div
                              className={`evals-progress-fill tone-${getScoreTone(pct)}`}
                              style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {activeScorecard.error && (
                    <div className="evals-findings-box tone-bad">
                      <strong className="btn-with-icon">
                        <XCircle size={14} strokeWidth={2} aria-hidden="true" />
                        <span>Execution Error</span>
                      </strong>
                      <p style={{ margin: '6px 0 0', fontSize: '0.84rem' }}>{activeScorecard.error}</p>
                    </div>
                  )}

                  {activeScorecard.scenarioAssertions.length > 0 && (
                    <div className="evals-section">
                      <h4>Scenario Assertions</h4>
                      <div className="evals-assertions-list">
                        {activeScorecard.scenarioAssertions.map((a, i) => (
                          <div key={i} className={`evals-assertion-row ${a.passed ? 'pass' : 'fail'}`}>
                            {a.passed ? (
                              <CheckCircle2 size={14} strokeWidth={2.2} className="text-success" aria-hidden="true" />
                            ) : (
                              <XCircle size={14} strokeWidth={2.2} className="text-danger" aria-hidden="true" />
                            )}
                            <div>
                              <div style={{ fontWeight: 600, fontSize: '0.84rem' }}>{a.name}</div>
                              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{a.details}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {activeScorecard.preflightFailures.length > 0 && (
                    <div className="evals-findings-box tone-bad">
                      <strong className="btn-with-icon">
                        <AlertTriangle size={14} strokeWidth={2} aria-hidden="true" />
                        <span>Metadata Pre-flight Failures ({activeScorecard.preflightFailures.length})</span>
                      </strong>
                      <ul>
                        {activeScorecard.preflightFailures.map((f, i) => (
                          <li key={i}>{f}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activeScorecard.bestPracticeFindings.length > 0 && (
                    <div className="evals-findings-box tone-warn">
                      <strong className="btn-with-icon">
                        <AlertTriangle size={14} strokeWidth={2} aria-hidden="true" />
                        <span>Best Practice Findings ({activeScorecard.bestPracticeFindings.length})</span>
                      </strong>
                      <ul>
                        {activeScorecard.bestPracticeFindings.map((f, i) => (
                          <li key={i}>{f}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <section id="view-evals" className="view-section active">
      {content}
    </section>
  );
};

export const EvalsView = React.memo(EvalsViewInner);
EvalsView.displayName = 'EvalsView';
