import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, Play } from 'lucide-react';
import type { ModelRoutingConfig, RoutingFlowMode } from '../../../../../config/schemas/modelRoutingConfig';
import type { RoutingDecision } from '../../../../../core/modelRouter';
import type { SimulateRoutingRequest } from '../../routingApi';
import { ROUTING_ROLES } from './RoleRoutingTable';

interface LiveSimulatorProps {
  activeProfile: string;
  draftConfig: ModelRoutingConfig;
  isValid: boolean;
  onSimulate: (payload: SimulateRoutingRequest) => Promise<{ decision: RoutingDecision }>;
}

export const LiveSimulator: React.FC<LiveSimulatorProps> = ({
  activeProfile,
  draftConfig,
  isValid,
  onSimulate,
}) => {
  const [role, setRole] = useState('developer');
  const [attemptNumber, setAttemptNumber] = useState(1);
  const [estimatedTokens, setEstimatedTokens] = useState(12000);
  const [flowMode, setFlowMode] = useState<RoutingFlowMode>('sdd');
  const [decision, setDecision] = useState<RoutingDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [runCount, setRunCount] = useState(0);
  const [lastRunMeta, setLastRunMeta] = useState<{ at: string; durationMs: number } | null>(null);
  const seqRef = useRef(0);

  const runSimulation = async () => {
    if (!isValid) return;
    const seq = ++seqRef.current;
    const started = performance.now();
    setLoading(true);
    setError(null);
    try {
      const res = await onSimulate({
        profile: activeProfile,
        role,
        attemptNumber,
        estimatedTokens,
        flowMode,
        config: draftConfig,
      });
      if (seq !== seqRef.current) return;
      const durationMs = Math.max(1, Math.round(performance.now() - started));
      setDecision(res.decision);
      setRunCount((c) => c + 1);
      setLastRunMeta({
        at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        durationMs,
      });
    } catch (err: unknown) {
      if (seq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void runSimulation();
  }, [activeProfile, role, attemptNumber, estimatedTokens, flowMode, draftConfig, isValid]);

  return (
    <aside className="card routing-simulator-card" data-testid="live-simulator">
      <div className="routing-section-head">
        <div>
          <h3>Live Routing Simulator</h3>
          <p className="muted-caption">
            Dry-run evaluated by <code>ModelRouter</code> against your current draft config.
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary btn-sm btn-with-icon"
          onClick={() => void runSimulation()}
          disabled={!isValid || loading}
        >
          {loading ? (
            <Loader2 size={13} strokeWidth={2} className="spin" aria-hidden="true" />
          ) : (
            <Play size={13} strokeWidth={2} aria-hidden="true" />
          )}
          <span>{loading ? 'Simulating...' : 'Simulate'}</span>
        </button>
      </div>

      <div className="routing-simulator-form">
        <div className="form-group">
          <label htmlFor="simRoleSelect">Agent Role</label>
          <select
            id="simRoleSelect"
            className="form-control"
            value={role}
            onChange={(e) => setRole(e.target.value)}
          >
            {ROUTING_ROLES.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label} ({r.id})
              </option>
            ))}
          </select>
        </div>

        <div className="form-group">
          <label htmlFor="simAttemptInput">Attempt Number</label>
          <input
            id="simAttemptInput"
            type="number"
            min={1}
            max={10}
            className="form-control"
            value={attemptNumber}
            onChange={(e) => setAttemptNumber(Math.max(1, Number(e.target.value) || 1))}
          />
        </div>

        <div className="form-group">
          <label htmlFor="simTokensInput">Estimated Input Tokens</label>
          <input
            id="simTokensInput"
            type="number"
            min={0}
            step={5000}
            className="form-control"
            value={estimatedTokens}
            onChange={(e) => setEstimatedTokens(Math.max(0, Number(e.target.value) || 0))}
          />
        </div>

        <div className="form-group">
          <label htmlFor="simFlowModeSelect">Flow Mode</label>
          <select
            id="simFlowModeSelect"
            className="form-control"
            value={flowMode}
            onChange={(e) => setFlowMode(e.target.value as RoutingFlowMode)}
          >
            <option value="sdd">SDD</option>
            <option value="system-design">System Design</option>
            <option value="build-on-the-go">Build on the Go</option>
          </select>
        </div>
      </div>

      <div className="routing-sim-status" data-testid="simulator-status" aria-live="polite">
        {loading ? (
          <span className="routing-sim-status-pill running">
            <Loader2 size={12} strokeWidth={2} className="spin" aria-hidden="true" />
            <span>Running dry-run...</span>
          </span>
        ) : lastRunMeta ? (
          <span className="routing-sim-status-pill done">
            <CheckCircle2 size={12} strokeWidth={2} aria-hidden="true" />
            <span>
              Run #{runCount} completed at {lastRunMeta.at} ({lastRunMeta.durationMs} ms)
            </span>
          </span>
        ) : (
          <span className="routing-sim-status-pill">Ready to simulate</span>
        )}
      </div>

      {error && (
        <div className="routing-error-banner" role="alert">
          {error}
        </div>
      )}

      {decision && (
        <div className="routing-decision-output" data-testid="simulator-decision">
          <div className="routing-decision-row">
            <span className="routing-decision-key">Selected Model</span>
            <strong className="routing-decision-val" data-testid="sim-selected-model">
              {decision.selectedModel}
            </strong>
          </div>
          <div className="routing-decision-row">
            <span className="routing-decision-key">Matched Rule</span>
            <code data-testid="sim-matched-rule">{decision.matchedRule}</code>
          </div>
          <div className="routing-decision-row">
            <span className="routing-decision-key">Profile</span>
            <span>{decision.profile}</span>
          </div>
          <div className="routing-decision-row">
            <span className="routing-decision-key">Attempt</span>
            <span>{decision.attemptNumber}</span>
          </div>
          {decision.escalationReason && (
            <div className="routing-decision-row">
              <span className="routing-decision-key">Escalation Reason</span>
              <span>{decision.escalationReason}</span>
            </div>
          )}
          <div className="routing-decision-row">
            <span className="routing-decision-key">Fallback Used</span>
            <span>{decision.fallbackUsed ? `Yes (${decision.fallbackFrom ?? 'primary'})` : 'No'}</span>
          </div>
        </div>
      )}
    </aside>
  );
};
