import React, { useEffect, useState } from 'react';
import { EvalScenarioMeta, EvalSuiteReport } from '../types';

interface EvalsViewProps {
  evalScenarios: EvalScenarioMeta[];
  latestEvalReport?: EvalSuiteReport;
  isEvalRunning: boolean;
  isRunning: boolean;
  evalProgressMsg: string;
  onRunEval: (scenarioIds: string[]) => void;
  embedded?: boolean;
}

export const EvalsView: React.FC<EvalsViewProps> = ({
  evalScenarios,
  latestEvalReport,
  isEvalRunning,
  isRunning,
  evalProgressMsg,
  onRunEval,
  embedded = false,
}) => {
  const [selectedEvalIds, setSelectedEvalIds] = useState<string[]>(() => evalScenarios.map((s) => s.id));

  useEffect(() => {
    if (selectedEvalIds.length === 0 && evalScenarios.length > 0) {
      setSelectedEvalIds(evalScenarios.map((s) => s.id));
    }
  }, [evalScenarios, selectedEvalIds.length]);

  const allSelected = evalScenarios.length > 0 && selectedEvalIds.length === evalScenarios.length;

  const content = (
    <div id="evalsPanel">
      <div className={embedded ? 'subcard' : 'card'}>
        <div className="evals-header-row">
          <div>
            <h3 style={{ margin: 0 }}>Billes Agent Harness Benchmark Suite (100-Point Rubric)</h3>
            <p className="evals-subtitle">
              Deterministic end-to-end Salesforce scenarios grading pipeline completion, metadata pre-flight, and best practices.
            </p>
          </div>
          <div className="evals-header-actions">
            {evalScenarios.length > 1 && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => setSelectedEvalIds(allSelected ? [] : evalScenarios.map((s) => s.id))}
              >
                {allSelected ? 'Deselect All' : 'Select All'}
              </button>
            )}
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={isEvalRunning || isRunning || selectedEvalIds.length === 0}
              onClick={() => onRunEval(selectedEvalIds)}
            >
              {isEvalRunning ? 'Running Evals...' : `Run Selected (${selectedEvalIds.length})`}
            </button>
          </div>
        </div>

        {evalProgressMsg && <div className="evals-progress-banner">{evalProgressMsg}</div>}

        {evalScenarios.length === 0 ? (
          <div className="empty-state-box" style={{ marginTop: 12 }}>
            <div className="empty-state-title">No Benchmark Scenarios Loaded</div>
            <div className="empty-state-desc">
              Benchmark scenarios will appear here once the workspace context finishes loading.
            </div>
          </div>
        ) : (
          <div className="evals-list">
            {evalScenarios.map((sc) => {
              const checked = selectedEvalIds.includes(sc.id);
              return (
                <label key={sc.id} className={`evals-item${checked ? ' selected' : ''}`}>
                  <input
                    type="checkbox"
                    style={{ width: 'auto' }}
                    checked={checked}
                    onChange={(e) => {
                      if (e.target.checked) setSelectedEvalIds((prev) => [...prev, sc.id]);
                      else setSelectedEvalIds((prev) => prev.filter((id) => id !== sc.id));
                    }}
                  />
                  <span className="evals-item-title">
                    <strong>{sc.title}</strong>
                    <span className="pill">{sc.domain}</span>
                  </span>
                </label>
              );
            })}
          </div>
        )}

        {latestEvalReport && (
          <div className="evals-report-summary">
            <strong>Latest Report:</strong> {latestEvalReport.passedScenarios}/{latestEvalReport.totalScenarios} passed &mdash; Average Score:{' '}
            <strong>{latestEvalReport.averageScore}/100</strong>
          </div>
        )}
      </div>
    </div>
  );

  if (embedded) return content;

  return (
    <section id="view-evals" className="view-section active">
      {content}
    </section>
  );
};
