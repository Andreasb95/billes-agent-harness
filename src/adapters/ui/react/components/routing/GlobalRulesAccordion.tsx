import React, { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type {
  CircuitBreakerConfig,
  RoutingProfile,
} from '../../../../../config/schemas/modelRoutingConfig';
import type { AvailableModelMetadata } from '../../../../../providers/providerFactory';

interface GlobalRulesAccordionProps {
  profile: RoutingProfile;
  circuitBreaker: CircuitBreakerConfig;
  availableModels: AvailableModelMetadata[];
  onUpdateProfile: (updater: (prev: RoutingProfile) => RoutingProfile) => void;
  onUpdateCircuitBreaker: (updater: (prev: CircuitBreakerConfig) => CircuitBreakerConfig) => void;
}

export const GlobalRulesAccordion: React.FC<GlobalRulesAccordionProps> = ({
  profile,
  circuitBreaker,
  availableModels,
  onUpdateProfile,
  onUpdateCircuitBreaker,
}) => {
  const [open, setOpen] = useState(false);

  const largeCtxRule = profile.contextRules.find((r) => r.id === 'large-context-window');
  const globalFallbacks = profile.fallbackChains[profile.globalDefault] ?? [];

  return (
    <section className="card routing-accordion-card" data-testid="global-rules-accordion">
      <button
        type="button"
        className="routing-accordion-trigger"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <div>
          <h3>Global Rules &amp; Resilience</h3>
          <span className="muted-caption">
            Global fallback chain, token-threshold auto-upgrade, escalation retries, and circuit breaker.
          </span>
        </div>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>

      {open && (
        <div className="routing-accordion-body">
          <div className="routing-rules-grid">
            <div className="form-group">
              <label htmlFor="globalDefaultModelSelect">Global Default Model</label>
              <select
                id="globalDefaultModelSelect"
                className="form-control"
                value={profile.globalDefault}
                onChange={(e) =>
                  onUpdateProfile((prev) => ({
                    ...prev,
                    globalDefault: e.target.value,
                  }))
                }
              >
                {availableModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="globalFallbackInput">Global Fallback Chain (comma-separated)</label>
              <input
                id="globalFallbackInput"
                type="text"
                className="form-control"
                value={globalFallbacks.join(', ')}
                placeholder="e.g. gpt-4.1, claude-haiku-4.5"
                onChange={(e) => {
                  const list = e.target.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                  onUpdateProfile((prev) => {
                    const nextFallbacks = { ...prev.fallbackChains };
                    if (list.length === 0) {
                      delete nextFallbacks[prev.globalDefault];
                    } else {
                      nextFallbacks[prev.globalDefault] = list;
                    }
                    return { ...prev, fallbackChains: nextFallbacks };
                  });
                }}
              />
            </div>

            <div className="form-group">
              <label htmlFor="tokenAutoUpgradeInput">Token-Threshold Auto-Upgrade (minInputTokens)</label>
              <input
                id="tokenAutoUpgradeInput"
                type="number"
                min={0}
                step={5000}
                className="form-control"
                value={largeCtxRule?.when.minInputTokens ?? 60000}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  onUpdateProfile((prev) => {
                    const exists = prev.contextRules.some((r) => r.id === 'large-context-window');
                    const nextRules = exists
                      ? prev.contextRules.map((r) =>
                          r.id === 'large-context-window'
                            ? { ...r, when: { ...r.when, minInputTokens: val } }
                            : r
                        )
                      : [
                          ...prev.contextRules,
                          {
                            id: 'large-context-window',
                            description: 'Escalate when input exceeds token threshold',
                            when: { minInputTokens: val },
                            targetTier: 'reasoning' as const,
                          },
                        ];
                    return { ...prev, contextRules: nextRules };
                  });
                }}
              />
            </div>

            <div className="form-group">
              <label htmlFor="maxRetriesEscalationInput">Max Retries Before Escalation</label>
              <input
                id="maxRetriesEscalationInput"
                type="number"
                min={1}
                max={10}
                className="form-control"
                value={profile.maxRetriesBeforeEscalation ?? 1}
                onChange={(e) => {
                  const val = Math.min(10, Math.max(1, Number(e.target.value) || 1));
                  onUpdateProfile((prev) => ({
                    ...prev,
                    maxRetriesBeforeEscalation: val,
                  }));
                }}
              />
            </div>

            <div className="form-group">
              <label htmlFor="circuitBreakerCooldownInput">Circuit-Breaker Cooldown (ms)</label>
              <input
                id="circuitBreakerCooldownInput"
                type="number"
                min={0}
                step={5000}
                className="form-control"
                value={circuitBreaker.cooldownMs}
                onChange={(e) => {
                  const val = Math.max(0, Number(e.target.value) || 0);
                  onUpdateCircuitBreaker((prev) => ({
                    ...prev,
                    cooldownMs: val,
                  }));
                }}
              />
            </div>

            <div className="form-group">
              <label htmlFor="circuitBreakerThresholdInput">Circuit-Breaker Failure Threshold</label>
              <input
                id="circuitBreakerThresholdInput"
                type="number"
                min={1}
                max={20}
                className="form-control"
                value={circuitBreaker.failureThreshold}
                onChange={(e) => {
                  const val = Math.min(20, Math.max(1, Number(e.target.value) || 1));
                  onUpdateCircuitBreaker((prev) => ({
                    ...prev,
                    failureThreshold: val,
                  }));
                }}
              />
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
