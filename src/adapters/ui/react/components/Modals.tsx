import React, { useEffect, useState } from 'react';
import {
  GateRequestEvent,
  HarnessConfig,
  ProviderModelOption,
  SettingsTabKey,
} from '../types';
import { MarkdownView } from './MarkdownView';

interface GateModalProps {
  gate: GateRequestEvent | null;
  minimized: boolean;
  onMinimize: () => void;
  onResolve: (gateId: string, value: unknown) => void;
}

export const GateModal: React.FC<GateModalProps> = ({ gate, minimized, onMinimize, onResolve }) => {
  const [feedback, setFeedback] = useState('');
  const [customInput, setCustomInput] = useState('');
  const [selectedChoice, setSelectedChoice] = useState('');

  useEffect(() => {
    if (!gate) return;
    setFeedback('');
    const def = gate.defaultValue || gate.choices?.[0] || '';
    setSelectedChoice(def);
    setCustomInput(def);
  }, [gate?.gateId]);

  useEffect(() => {
    if (!gate || gate.isInteractiveChat || minimized) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onMinimize();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [gate, minimized, onMinimize]);

  if (!gate || gate.isInteractiveChat) return null;

  if (minimized) return null;

  return (
    <div className="gate-backdrop" id="gateBackdrop" role="dialog" aria-modal="true" aria-labelledby="gateTitle">
      <div className="card gate-card gate-modal" id="gateCard">
        <div className="gate-modal-header">
          <h2 id="gateTitle">{gate.title}</h2>
          <button id="minimizeGateBtn" className="btn-secondary btn-sm" type="button" onClick={onMinimize}>
            Minimize to Inspect
          </button>
        </div>
        <MarkdownView content={gate.description || ''} className="gate-description" />

        {gate.kind === 'review' && (
          <div id="gateFeedbackWrap" style={{ marginTop: 10 }}>
            <label htmlFor="gateFeedbackInput">Revision Feedback</label>
            <textarea
              id="gateFeedbackInput"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              placeholder={
                gate.isDeployGate
                  ? 'Optional extra instructions (leave blank to read PR comments)...'
                  : 'Describe what should be changed, added, or clarified...'
              }
            />
          </div>
        )}

        {gate.kind === 'input' && (
          <>
            {gate.choices && gate.choices.length > 0 && (
              <div id="gateChoices" className="choice-list">
                {gate.choices.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`choice-btn${selectedChoice === c ? ' selected' : ''}`}
                    onClick={() => {
                      setSelectedChoice(c);
                      setCustomInput(c);
                    }}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}
            {(!gate.choices || gate.choices.length === 0 || gate.allowCustom) && (
              <div id="gateCustomWrap" style={{ marginTop: 8 }}>
                <label htmlFor="gateCustomInput">Custom / Value</label>
                <input id="gateCustomInput" type="text" value={customInput} onChange={(e) => setCustomInput(e.target.value)} />
              </div>
            )}
          </>
        )}

        <div className="actions" id="gateActions" style={{ marginTop: 14 }}>
          {gate.kind === 'approval' && (
            <>
              <button type="button" className="btn-success" onClick={() => onResolve(gate.gateId, true)}>
                {gate.isDeployGate ? 'Approve & Select Target Org' : 'Approve & Continue'}
              </button>
              <button type="button" className="btn-danger" onClick={() => onResolve(gate.gateId, false)}>
                {gate.isDeployGate ? 'Skip Deployment' : 'Cancel'}
              </button>
            </>
          )}
          {gate.kind === 'review' && (
            <>
              <button type="button" className="btn-success" onClick={() => onResolve(gate.gateId, { action: 'approve' })}>
                {gate.isDeployGate ? 'Approve & Select Target Org' : 'Approve & Continue'}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => onResolve(gate.gateId, { action: 'revise', feedback: feedback.trim() })}
              >
                {gate.isDeployGate ? 'Request Changes (Read PR Comments)' : 'Request Changes'}
              </button>
              <button type="button" className="btn-danger" onClick={() => onResolve(gate.gateId, { action: 'cancel' })}>
                {gate.isDeployGate ? 'Skip Deployment' : 'Cancel'}
              </button>
            </>
          )}
          {gate.kind === 'input' && (
            <button
              type="button"
              className="btn-primary"
              onClick={() => onResolve(gate.gateId, customInput.trim() || selectedChoice)}
            >
              Confirm Selection
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

interface SettingsModalProps {
  open: boolean;
  qualityConfig?: HarnessConfig;
  modelOverride?: string;
  availableModels: ProviderModelOption[];
  onePasswordStatus: { available: boolean; signedIn?: boolean; detail?: string } | null;
  onClose: () => void;
  onSaveConfig: (config: HarnessConfig, modelOverride?: string) => Promise<void>;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  qualityConfig,
  modelOverride,
  availableModels,
  onePasswordStatus,
  onClose,
  onSaveConfig,
}) => {
  const [tab, setTab] = useState<SettingsTabKey>('provider');
  const [provider, setProvider] = useState<string>(qualityConfig?.provider || 'copilot');
  const [model, setModel] = useState<string>(modelOverride || '');
  const [maxToolCalls, setMaxToolCalls] = useState(qualityConfig?.budgets?.maxToolCallsPerAgent ?? 30);
  const [maxAgentTurns, setMaxAgentTurns] = useState(qualityConfig?.budgets?.maxAgentTurns ?? 25);
  const [maxCredits, setMaxCredits] = useState(qualityConfig?.budgets?.maxCreditsPerRun ?? 10);
  const [qualityTools, setQualityTools] = useState(qualityConfig?.reviewer?.qualityTools || []);
  const [opEnabled, setOpEnabled] = useState(Boolean(qualityConfig?.onePassword?.enabled));
  const [opAccount, setOpAccount] = useState(qualityConfig?.onePassword?.account || '');
  const [opSecrets, setOpSecrets] = useState(qualityConfig?.onePassword?.secrets || []);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, saving, onClose]);

  useEffect(() => {
    if (!qualityConfig) return;
    setProvider(qualityConfig.provider || 'copilot');
    setModel(modelOverride || '');
    setMaxToolCalls(qualityConfig.budgets?.maxToolCallsPerAgent ?? 30);
    setMaxAgentTurns(qualityConfig.budgets?.maxAgentTurns ?? 25);
    setMaxCredits(qualityConfig.budgets?.maxCreditsPerRun ?? 10);
    setQualityTools(qualityConfig.reviewer?.qualityTools || []);
    setOpEnabled(Boolean(qualityConfig.onePassword?.enabled));
    setOpAccount(qualityConfig.onePassword?.account || '');
    setOpSecrets(qualityConfig.onePassword?.secrets || []);
  }, [qualityConfig, modelOverride]);

  if (!open) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      const nextConfig: HarnessConfig = {
        ...(qualityConfig || ({} as HarnessConfig)),
        provider: provider as HarnessConfig['provider'],
        budgets: {
          ...(qualityConfig?.budgets || {
            maxToolCallsPerAgent: 30,
            maxAgentTurns: 25,
            maxCreditsPerRun: 10,
            maxTokensPerRun: 250000,
          }),
          maxToolCallsPerAgent: Number(maxToolCalls) || 30,
          maxAgentTurns: Number(maxAgentTurns) || 25,
          maxCreditsPerRun: Number(maxCredits) || 10,
        },
        reviewer: {
          qualityTools,
        },
        onePassword: {
          enabled: opEnabled,
          account: opAccount.trim() || undefined,
          secrets: opSecrets,
        },
      };
      await onSaveConfig(nextConfig, model.trim() || undefined);
      onClose();
    } catch {
      // Error toast is shown by App
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="gate-backdrop"
      id="settingsBackdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="card gate-card gate-modal settings-modal">
        <div className="gate-modal-header">
          <h2>Harness Settings</h2>
          <button id="closeSettingsBtn" className="btn-secondary btn-sm" type="button" onClick={onClose}>Close</button>
        </div>

        <div className="settings-tabs-bar" role="tablist">
          {(['provider', 'budgets', 'quality', 'onepassword'] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={`settings-tab-btn${tab === t ? ' active' : ''}`}
              onClick={() => setTab(t)}
            >
              {t === 'provider' ? 'Provider & Models' : t === 'budgets' ? 'Budgets' : t === 'quality' ? 'Quality Tools' : '1Password'}
            </button>
          ))}
        </div>

        {tab === 'provider' && (
          <div className="settings-tab-panel active">
            <div className="row">
              <div>
                <label htmlFor="providerSelect">LLM Provider</label>
                <select id="providerSelect" value={provider} onChange={(e) => setProvider(e.target.value)}>
                  <option value="copilot">GitHub Copilot CLI</option>
                  <option value="anthropic">Anthropic Direct API</option>
                  <option value="openai">OpenAI Direct API</option>
                  <option value="gemini">Google Gemini Direct API</option>
                </select>
              </div>
              <div>
                <label htmlFor="modelOverrideSelect">Model Override (optional)</label>
                <select id="modelOverrideSelect" value={model} onChange={(e) => setModel(e.target.value)}>
                  <option value="">Default (Tier Routing)</option>
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>{m.label || m.id}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}

        {tab === 'budgets' && (
          <div className="settings-tab-panel active">
            <div className="row">
              <div>
                <label htmlFor="budgetToolCallsInput">Max Tool Calls per Agent</label>
                <input id="budgetToolCallsInput" type="number" value={maxToolCalls} onChange={(e) => setMaxToolCalls(Number(e.target.value))} />
              </div>
              <div>
                <label htmlFor="budgetTurnsInput">Max Agent Turns</label>
                <input id="budgetTurnsInput" type="number" value={maxAgentTurns} onChange={(e) => setMaxAgentTurns(Number(e.target.value))} />
              </div>
            </div>
            <div style={{ marginTop: 10 }}>
              <label htmlFor="budgetCreditsInput">Max Credits per Run</label>
              <input id="budgetCreditsInput" type="number" step="0.5" value={maxCredits} onChange={(e) => setMaxCredits(Number(e.target.value))} />
            </div>
          </div>
        )}

        {tab === 'quality' && (
          <div className="settings-tab-panel active">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <strong>Configured Reviewer Quality Tools ({qualityTools.length})</strong>
              <button
                id="addQualityToolBtn"
                type="button"
                className="btn-secondary btn-sm"
                onClick={() =>
                  setQualityTools((prev) => [
                    ...prev,
                    {
                      id: `tool-${prev.length + 1}`,
                      name: 'PMD / Code Analyzer',
                      preset: 'sf-code-analyzer',
                      ruleSelector: 'sf:Recommended',
                      severityThreshold: 3,
                      enabled: true,
                      autoRunBeforeReview: true,
                      timeoutMs: 120000,
                    },
                  ])
                }
              >
                + Add Quality Tool
              </button>
            </div>
            {qualityTools.map((qt, idx) => (
              <div key={qt.id} className="subcard" style={{ marginBottom: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>{qt.name} ({qt.preset})</strong>
                  <button
                    type="button"
                    className="btn-danger btn-xs"
                    onClick={() => setQualityTools((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'onepassword' && (
          <div className="settings-tab-panel active">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 10 }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={opEnabled} onChange={(e) => setOpEnabled(e.target.checked)} />
              <span>Enable 1Password CLI secret hydration (<code>op://Vault/Item/field</code>)</span>
            </label>
            {onePasswordStatus && (
              <div style={{ fontSize: '0.82rem', marginBottom: 8 }}>
                Status: {onePasswordStatus.available ? 'CLI available' : onePasswordStatus.detail || 'Not detected'}
              </div>
            )}
            <label htmlFor="opAccountInput">1Password Account (optional)</label>
            <input id="opAccountInput" type="text" value={opAccount} onChange={(e) => setOpAccount(e.target.value)} />
            <div id="opSecretsList" style={{ marginTop: 10 }}>
              {opSecrets.map((s, idx) => (
                <div key={idx} className="subcard" style={{ marginBottom: 6 }}>
                  <code>{s.envVar}</code> &larr; <code>{s.ref}</code>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="actions" style={{ marginTop: 16 }}>
          <button id="saveSettingsBtn" className="btn-primary" type="button" disabled={saving} onClick={() => void handleSave()}>
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </div>
    </div>
  );
};
