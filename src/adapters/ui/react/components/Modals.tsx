import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, MessageSquare, Minimize2, Plus, Trash2, X, XCircle } from 'lucide-react';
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

  const isOpen = Boolean(gate && !gate.isInteractiveChat && !minimized);
  if (!gate || gate.isInteractiveChat) return null;

  return (
    <Dialog.Root
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onMinimize();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="imp-radix-overlay" id="gateBackdrop" />
        <Dialog.Content
          className="card gate-card gate-modal radix-modal-centered"
          id="gateCard"
          aria-describedby={undefined}
        >
          <div className="gate-modal-header">
            <Dialog.Title id="gateTitle">{gate.title}</Dialog.Title>
            <button id="minimizeGateBtn" className="btn-secondary btn-sm btn-with-icon" type="button" onClick={onMinimize}>
              <Minimize2 size={14} strokeWidth={2} aria-hidden="true" />
              <span>Minimize to Inspect</span>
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
                <button type="button" className="btn-success btn-with-icon" onClick={() => onResolve(gate.gateId, true)}>
                  <Check size={15} strokeWidth={2.2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Approve & Select Target Org' : 'Approve & Continue'}</span>
                </button>
                <button type="button" className="btn-danger btn-with-icon" onClick={() => onResolve(gate.gateId, false)}>
                  <XCircle size={15} strokeWidth={2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Skip Deployment' : 'Cancel'}</span>
                </button>
              </>
            )}
            {gate.kind === 'review' && (
              <>
                <button type="button" className="btn-success btn-with-icon" onClick={() => onResolve(gate.gateId, { action: 'approve' })}>
                  <Check size={15} strokeWidth={2.2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Approve & Select Target Org' : 'Approve & Continue'}</span>
                </button>
                <button
                  type="button"
                  className="btn-primary btn-with-icon"
                  onClick={() => onResolve(gate.gateId, { action: 'revise', feedback: feedback.trim() })}
                >
                  <MessageSquare size={15} strokeWidth={2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Request Changes (Read PR Comments)' : 'Request Changes'}</span>
                </button>
                <button type="button" className="btn-danger btn-with-icon" onClick={() => onResolve(gate.gateId, { action: 'cancel' })}>
                  <XCircle size={15} strokeWidth={2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Skip Deployment' : 'Cancel'}</span>
                </button>
              </>
            )}
            {gate.kind === 'input' && (
              <button
                type="button"
                className="btn-primary btn-with-icon"
                onClick={() => onResolve(gate.gateId, customInput.trim() || selectedChoice)}
              >
                <Check size={15} strokeWidth={2.2} aria-hidden="true" />
                <span>Confirm Selection</span>
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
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
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !saving) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="imp-radix-overlay" id="settingsBackdrop" />
        <Dialog.Content
          className="card gate-card gate-modal settings-modal radix-modal-centered"
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            if (saving) e.preventDefault();
          }}
          onPointerDownOutside={(e) => {
            if (saving) e.preventDefault();
          }}
        >
          <div className="gate-modal-header">
            <Dialog.Title>Harness Settings</Dialog.Title>
            <Dialog.Close asChild>
              <button id="closeSettingsBtn" className="btn-secondary btn-sm btn-with-icon" type="button" disabled={saving}>
                <X size={14} strokeWidth={2} aria-hidden="true" />
                <span>Close</span>
              </button>
            </Dialog.Close>
          </div>

          <div className="settings-tabs-bar" role="tablist" aria-label="Settings sections">
            {(['provider', 'budgets', 'quality', 'onepassword'] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className={`settings-tab-btn${tab === t ? ' active' : ''}`}
                onClick={() => setTab(t)}
              >
                {t === 'provider' ? 'Provider & Models' : t === 'budgets' ? 'Budgets' : t === 'quality' ? 'Quality Tools' : '1Password'}
              </button>
            ))}
          </div>

          {tab === 'provider' && (
            <div className="settings-tab-panel active" role="tabpanel">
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
                className="btn-secondary btn-sm btn-with-icon"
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
                <Plus size={14} strokeWidth={2} aria-hidden="true" />
                <span>Add Quality Tool</span>
              </button>
            </div>
            {qualityTools.map((qt, idx) => (
              <div key={qt.id} className="subcard" style={{ marginBottom: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>{qt.name} ({qt.preset})</strong>
                  <button
                    type="button"
                    className="btn-danger btn-xs btn-with-icon"
                    onClick={() => setQualityTools((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={12} strokeWidth={2} aria-hidden="true" />
                    <span>Remove</span>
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
            <button id="saveSettingsBtn" className="btn-primary btn-with-icon" type="button" disabled={saving} onClick={() => void handleSave()}>
              <Check size={15} strokeWidth={2.2} aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save Settings'}</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
