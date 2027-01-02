import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  Check,
  ExternalLink,
  Loader2,
  MessageSquare,
  Minimize2,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  ConfiguredProviderOption,
  GateRequestEvent,
  HarnessConfig,
  ProviderModelOption,
  SettingsTabKey,
  SpecSession,
} from '../types';
import { fetchFromHost } from '../transport';
import { MarkdownView } from './MarkdownView';
import { Select } from './Select';
import { ToggleSwitch } from './ToggleSwitch';

interface GateModalProps {
  gate: GateRequestEvent | null;
  activeSpec?: SpecSession | null;
  minimized: boolean;
  onMinimize: () => void;
  onResolve: (gateId: string, value: unknown) => void;
}

interface GateConflictResult {
  hasConflicts: boolean;
  conflictedFiles: string[];
  checkedFiles: string[];
  warnings?: string[];
}

export const GateModal: React.FC<GateModalProps> = ({ gate, activeSpec, minimized, onMinimize, onResolve }) => {
  const [feedback, setFeedback] = useState('');
  const [customInput, setCustomInput] = useState('');
  const [selectedChoice, setSelectedChoice] = useState('');
  const [conflictChecking, setConflictChecking] = useState(false);
  const [conflictResult, setConflictResult] = useState<GateConflictResult | null>(null);
  const [conflictError, setConflictError] = useState<string | null>(null);

  useEffect(() => {
    if (!gate) {
      return;
    }
    setFeedback('');
    const def = gate.defaultValue || gate.choices?.[0] || '';
    setSelectedChoice(def);
    setCustomInput(def);
    setConflictResult(null);
    setConflictError(null);
  }, [gate?.gateId]);

  const isOpen = Boolean(gate && !gate.isInteractiveChat && !minimized);
  if (!gate || gate.isInteractiveChat) {
    return null;
  }

  const deployTargetOrg =
    (gate.kind === 'input' ? customInput.trim() || selectedChoice : '') ||
    activeSpec?.validatedDeployJob?.targetOrg ||
    activeSpec?.devOrg ||
    '';

  const deployFiles = Array.from(
    new Set([
      ...(activeSpec?.retrievedFiles || []),
      ...(activeSpec?.driftedFiles || []),
      ...(activeSpec?.createdFiles || []),
      ...(activeSpec?.plan?.developerPackages?.flatMap((wp) => wp.allowedFiles || []) || []),
    ])
  );

  const handlePreDeployConflictCheck = async () => {
    if (!deployTargetOrg) {
      setConflictError('No target org selected or configured for this spec.');
      return;
    }
    setConflictChecking(true);
    setConflictError(null);
    try {
      const res = await fetchFromHost<GateConflictResult>('/api/sandbox/conflicts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          specId: activeSpec?.id,
          targetOrg: deployTargetOrg,
          files: deployFiles,
        }),
      });
      if (res) {
        setConflictResult(res);
      }
    } catch (err: unknown) {
      setConflictError(err instanceof Error ? err.message : 'Failed to check sandbox conflicts');
    } finally {
      setConflictChecking(false);
    }
  };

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
          className="app-modal"
          id="gateCard"
          aria-describedby={undefined}
        >
          <div className="app-modal-header">
            <div>
              <span className="gate-kicker">
                Human-in-the-Loop Gate &middot;{' '}
                {gate.kind === 'review' ? 'Review' : gate.kind === 'input' ? 'Input' : 'Approval'}
              </span>
              <Dialog.Title id="gateTitle" className="app-modal-title">{gate.title}</Dialog.Title>
            </div>
            <button id="minimizeGateBtn" className="btn-secondary btn-sm btn-with-icon" type="button" onClick={onMinimize}>
              <Minimize2 size={14} strokeWidth={2} aria-hidden="true" />
              <span>Minimize to Inspect</span>
            </button>
          </div>
          <div className="app-modal-body">
            <MarkdownView content={gate.description || ''} className="gate-description" />

            {activeSpec && (() => {
              const titleLower = (gate.title || '').toLowerCase();
              const showBrief = Boolean(activeSpec.brief && (titleLower.includes('business') || titleLower.includes('spec') || !activeSpec.briefApproved));
              const showPlan = Boolean(activeSpec.plan && !showBrief && (titleLower.includes('plan') || titleLower.includes('swarm') || titleLower.includes('architect') || !activeSpec.planApproved));
              const showReview = Boolean(activeSpec.reviewVerdict && !showBrief && !showPlan);

              if (showBrief && activeSpec.brief) {
                const b = activeSpec.brief;
                return (
                  <div className="gate-artifact-preview">
                    <div className="gate-artifact-head">
                      <strong>{b.featureTitle}</strong>
                      <div className="gate-domain-pills">
                        {b.affectedDomains.map((d) => (
                          <span key={d} className="pill pill-open">{d}</span>
                        ))}
                      </div>
                    </div>
                    <p className="gate-artifact-text">{b.businessSummary}</p>
                    {b.userStory && (
                      <div className="gate-artifact-section">
                        <span className="gate-artifact-label">User Story</span>
                        <p className="gate-artifact-text">{b.userStory}</p>
                      </div>
                    )}
                    {b.acceptanceCriteria.length > 0 && (
                      <div className="gate-artifact-section">
                        <span className="gate-artifact-label">Acceptance Criteria ({b.acceptanceCriteria.length})</span>
                        <ul className="gate-artifact-list">
                          {b.acceptanceCriteria.map((ac, i) => <li key={i}>{ac}</li>)}
                        </ul>
                      </div>
                    )}
                    {b.functionalRequirements.length > 0 && (
                      <div className="gate-artifact-section">
                        <span className="gate-artifact-label">Functional Requirements ({b.functionalRequirements.length})</span>
                        <ul className="gate-artifact-list">
                          {b.functionalRequirements.map((fr, i) => <li key={i}>{fr}</li>)}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              }

              if (showPlan && activeSpec.plan) {
                const p = activeSpec.plan;
                return (
                  <div className="gate-artifact-preview">
                    <div className="gate-artifact-head">
                      <strong>Swarm Architecture Plan</strong>
                      <div className="gate-domain-pills">
                        <span className="pill pill-open">{p.complexity.toUpperCase()}</span>
                        <span className="pill pill-open">
                          {p.developerPackages.length} Dev &middot; {p.testPackages.length} Test
                        </span>
                      </div>
                    </div>
                    {p.architectureSummary && (
                      <div className="gate-artifact-section">
                        <span className="gate-artifact-label">Architecture Summary</span>
                        <p className="gate-artifact-text">{p.architectureSummary}</p>
                      </div>
                    )}
                    <div className="gate-artifact-section">
                      <span className="gate-artifact-label">Plan Details</span>
                      <p className="gate-artifact-text">
                        <strong>Branch:</strong> <code>{p.suggestedBranchName}</code> &middot;{' '}
                        <strong>Mocking:</strong> <code>{p.detectedMockingPattern}</code>
                      </p>
                      {p.complexityRationale && (
                        <p className="gate-artifact-text">
                          <strong>Complexity Rationale:</strong> {p.complexityRationale}
                        </p>
                      )}
                    </div>
                    {p.designDecisions && p.designDecisions.length > 0 && (
                      <div className="gate-artifact-section">
                        <span className="gate-artifact-label">Design Decisions ({p.designDecisions.length})</span>
                        <ul className="gate-artifact-list">
                          {p.designDecisions.map((dd) => (
                            <li key={dd.id}>
                              <strong>{dd.topic}:</strong> {dd.decision}
                              {dd.rationale ? ` (${dd.rationale})` : ''}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {p.openQuestions && p.openQuestions.length > 0 && (
                      <div className="gate-artifact-section">
                        <span className="gate-artifact-label">Open Questions ({p.openQuestions.length})</span>
                        <ul className="gate-artifact-list">
                          {p.openQuestions.map((oq) => (
                            <li key={oq.id}>
                              {oq.question} &rarr; <strong>{oq.selectedAnswer || oq.recommendedAnswer}</strong>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className="gate-artifact-section">
                      <span className="gate-artifact-label">Developer WorkPackages ({p.developerPackages.length})</span>
                      <div className="gate-wp-list">
                        {p.developerPackages.map((wp) => (
                          <div key={wp.id} className="gate-wp-card">
                            <div className="gate-wp-head">
                              <span>
                                <code>{wp.id}</code> &mdash; <strong>{wp.title}</strong>
                              </span>
                              <span className="pill pill-open">{wp.specialty}</span>
                            </div>
                            {wp.instructions && (
                              <p className="gate-wp-instructions">{wp.instructions}</p>
                            )}
                            {wp.allowedFiles && wp.allowedFiles.length > 0 && (
                              <div className="gate-wp-files">
                                {wp.allowedFiles.map((f) => (
                                  <span key={f} className="file-tag">{f}</span>
                                ))}
                              </div>
                            )}
                            {((wp.dependsOn && wp.dependsOn.length > 0) || (wp.requiredSkills && wp.requiredSkills.length > 0)) && (
                              <div className="gate-wp-meta">
                                {wp.dependsOn && wp.dependsOn.length > 0 && (
                                  <span>Depends on: {wp.dependsOn.map((d) => <code key={d}>{d}</code>)}</span>
                                )}
                                {wp.requiredSkills && wp.requiredSkills.length > 0 && (
                                  <span>Skills: {wp.requiredSkills.join(', ')}</span>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                    {p.testPackages.length > 0 && (
                      <div className="gate-artifact-section">
                        <span className="gate-artifact-label">Test Packages ({p.testPackages.length})</span>
                        <div className="gate-wp-list">
                          {p.testPackages.map((tp) => (
                            <div key={tp.id} className="gate-wp-card">
                              <div className="gate-wp-head">
                                <span>
                                  <code>{tp.id}</code> &mdash; <strong>{tp.title}</strong>
                                </span>
                                <span className="pill pill-open">
                                  {tp.testClassNames.length} test class{tp.testClassNames.length === 1 ? '' : 'es'}
                                </span>
                              </div>
                              {tp.instructions && (
                                <p className="gate-wp-instructions">{tp.instructions}</p>
                              )}
                              {tp.allowedFiles && tp.allowedFiles.length > 0 && (
                                <div className="gate-wp-files">
                                  {tp.allowedFiles.map((f) => (
                                    <span key={f} className="file-tag">{f}</span>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              }

              if (showReview && activeSpec.reviewVerdict) {
                const rv = activeSpec.reviewVerdict;
                return (
                  <div className="gate-artifact-preview">
                    <div className="gate-artifact-head">
                      <strong>Critical Review Verdict</strong>
                      <span className={`pill ${rv.approved ? 'pill-completed' : 'pill-failed'}`}>
                        {rv.approved ? 'APPROVED' : 'CHANGES REQUESTED'}
                      </span>
                    </div>
                    <p className="gate-artifact-text">{rv.summary}</p>
                  </div>
                );
              }
              return null;
            })()}

            {gate.isDeployGate && (
              <div
                className="gate-artifact-preview"
                style={{ marginTop: 10 }}
                data-testid="gate-predeploy-conflict-check"
              >
                <div className="gate-artifact-head" style={{ alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong>Pre-Deploy Sandbox Conflict Check</strong>
                    {deployTargetOrg && (
                      <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                        Org: <code>{deployTargetOrg}</code>
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn-secondary btn-xs btn-with-icon"
                    disabled={conflictChecking || !deployTargetOrg}
                    onClick={handlePreDeployConflictCheck}
                  >
                    {conflictChecking ? (
                      <Loader2 size={12} className="spin-icon" aria-hidden="true" />
                    ) : (
                      <ShieldAlert size={12} strokeWidth={2} aria-hidden="true" />
                    )}
                    <span>{conflictChecking ? 'Checking...' : 'Check Sandbox Conflicts'}</span>
                  </button>
                </div>

                {conflictError && (
                  <div style={{ marginTop: 6, fontSize: '0.8rem', color: 'var(--danger, #ef4444)' }}>
                    {conflictError}
                  </div>
                )}

                {conflictResult && (
                  <div
                    style={{
                      marginTop: 8,
                      padding: '8px 10px',
                      borderRadius: 6,
                      border: `1px solid ${conflictResult.hasConflicts ? 'var(--danger, #ef4444)' : 'var(--success, #22c55e)'}`,
                      background: conflictResult.hasConflicts
                        ? 'rgba(239, 68, 68, 0.08)'
                        : 'rgba(34, 197, 94, 0.08)',
                      fontSize: '0.8rem',
                    }}
                  >
                    {conflictResult.hasConflicts ? (
                      <>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 4 }}>
                          <AlertTriangle size={13} aria-hidden="true" />
                          <span>
                            {conflictResult.conflictedFiles.length} Conflict
                            {conflictResult.conflictedFiles.length === 1 ? '' : 's'} Detected — Verify Before Deploying
                          </span>
                        </div>
                        <div className="gate-wp-files">
                          {conflictResult.conflictedFiles.map((f) => (
                            <span key={f} className="file-tag">{f}</span>
                          ))}
                        </div>
                      </>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                        <ShieldCheck size={14} aria-hidden="true" />
                        <span>
                          No conflicts detected ({conflictResult.checkedFiles.length} file
                          {conflictResult.checkedFiles.length === 1 ? '' : 's'} checked)
                        </span>
                      </div>
                    )}
                    {conflictResult.warnings && conflictResult.warnings.length > 0 && (
                      <ul style={{ margin: '6px 0 0 18px', padding: 0, color: 'var(--muted)' }}>
                        {conflictResult.warnings.map((w, idx) => (
                          <li key={idx}>{w}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}

            {gate.kind === 'review' && (
              <div id="gateFeedbackWrap">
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
                  <div id="gateCustomWrap">
                    <label htmlFor="gateCustomInput">Custom / Value</label>
                    <input id="gateCustomInput" type="text" value={customInput} onChange={(e) => setCustomInput(e.target.value)} />
                  </div>
                )}
              </>
            )}
          </div>

          <div className="app-modal-footer" id="gateActions">
            {(gate.prUrl || activeSpec?.prUrl) && (
              <a
                href={String(gate.prUrl || activeSpec?.prUrl)}
                target="_blank"
                rel="noreferrer"
                className="btn-secondary btn-sm btn-with-icon"
                style={{ marginRight: 'auto', textDecoration: 'none' }}
              >
                <ExternalLink size={13} strokeWidth={2} aria-hidden="true" />
                <span>Open Pull Request</span>
              </a>
            )}
            {gate.kind === 'approval' && (
              <>
                <button type="button" className="btn-danger btn-with-icon" onClick={() => onResolve(gate.gateId, false)}>
                  <XCircle size={15} strokeWidth={2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Skip Deployment' : 'Cancel'}</span>
                </button>
                <button type="button" className="btn-success btn-with-icon" onClick={() => onResolve(gate.gateId, true)}>
                  <Check size={15} strokeWidth={2.2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Approve & Select Target Org' : 'Approve & Continue'}</span>
                </button>
              </>
            )}
            {gate.kind === 'review' && (
              <>
                <button type="button" className="btn-danger btn-with-icon" onClick={() => onResolve(gate.gateId, { action: 'cancel' })}>
                  <XCircle size={15} strokeWidth={2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Skip Deployment' : 'Cancel'}</span>
                </button>
                <button
                  type="button"
                  className="btn-primary btn-with-icon"
                  onClick={() => onResolve(gate.gateId, { action: 'revise', feedback: feedback.trim() })}
                >
                  <MessageSquare size={15} strokeWidth={2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Request Changes (Read PR Comments)' : 'Request Changes'}</span>
                </button>
                <button type="button" className="btn-success btn-with-icon" onClick={() => onResolve(gate.gateId, { action: 'approve' })}>
                  <Check size={15} strokeWidth={2.2} aria-hidden="true" />
                  <span>{gate.isDeployGate ? 'Approve & Select Target Org' : 'Approve & Continue'}</span>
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
  availableProviders: ConfiguredProviderOption[];
  availableModels: ProviderModelOption[];
  onePasswordStatus: { available: boolean; signedIn?: boolean; detail?: string } | null;
  onClose: () => void;
  onSaveConfig: (config: HarnessConfig, modelOverride?: string) => Promise<void>;
  onRefreshModels?: (provider: string) => Promise<void>;
}

const AGENT_MODEL_ROLES: { id: string; label: string; defaultTier: string }[] = [
  { id: 'business-developer', label: 'Business Developer', defaultTier: 'Standard' },
  { id: 'architect', label: 'Solution Architect', defaultTier: 'Reasoning' },
  { id: 'developer', label: 'Developer Swarm', defaultTier: 'Standard' },
  { id: 'tester', label: 'Tester Swarm', defaultTier: 'Standard' },
  { id: 'reviewer', label: 'Critical Reviewer', defaultTier: 'Reasoning' },
  { id: 'deploy-manager', label: 'Deploy Manager', defaultTier: 'Fast' },
];

export const SettingsModal: React.FC<SettingsModalProps> = (props) => {
  if (!props.open) {
    return null;
  }
  return <SettingsModalContent {...props} />;
};

const SettingsModalContent: React.FC<SettingsModalProps> = ({
  open,
  qualityConfig,
  modelOverride,
  availableProviders,
  availableModels,
  onePasswordStatus,
  onClose,
  onSaveConfig,
  onRefreshModels,
}) => {
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [tab, setTab] = useState<SettingsTabKey>('capabilities');
  const [salesforceEnabled, setSalesforceEnabled] = useState<boolean>(
    qualityConfig?.features?.salesforce ?? true
  );
  const [agentforceEnabled, setAgentforceEnabled] = useState<boolean>(
    qualityConfig?.features?.agentforce ?? true
  );
  const [enforceLocalPreflight, setEnforceLocalPreflight] = useState<boolean>(
    qualityConfig?.validation?.enforceLocalMetadataPreflight ?? true
  );
  const [enforceLwcBrowserQa, setEnforceLwcBrowserQa] = useState<boolean>(
    qualityConfig?.validation?.enforceLwcBrowserQa ?? false
  );
  const [ignoreUnrelatedValidationErrors, setIgnoreUnrelatedValidationErrors] = useState<boolean>(
    qualityConfig?.validation?.ignoreUnrelatedValidationErrors ?? true
  );
  const [useWorktrees, setUseWorktrees] = useState<boolean>(
    qualityConfig?.git?.useWorktrees ?? false
  );
  const [splitSmallPackages, setSplitSmallPackages] = useState<boolean>(
    qualityConfig?.swarm?.splitSmallPackages ?? false
  );
  const [autoFormat, setAutoFormat] = useState<boolean>(
    qualityConfig?.formatting?.autoFormat ?? true
  );
  const [fastApplyEnabled, setFastApplyEnabled] = useState<boolean>(
    qualityConfig?.budgets?.fastApplyEnabled ?? false
  );
  const [autonomousMode, setAutonomousMode] = useState<boolean>(
    (qualityConfig?.autonomy?.mode ?? 'interactive') === 'spec-to-pr'
  );
  const [autoApprovePlan, setAutoApprovePlan] = useState<boolean>(
    qualityConfig?.autonomy?.autoApprovePlan ?? true
  );
  const [autoCreatePr, setAutoCreatePr] = useState<boolean>(
    qualityConfig?.autonomy?.autoCreatePr ?? true
  );
  const [skipDeployGate, setSkipDeployGate] = useState<boolean>(
    qualityConfig?.autonomy?.skipDeployGate ?? true
  );
  const [maxRunCostUsd, setMaxRunCostUsd] = useState<string>(
    qualityConfig?.autonomy?.maxRunCostUsd !== undefined
      ? String(qualityConfig.autonomy.maxRunCostUsd)
      : '5'
  );
  const [provider, setProvider] = useState<string>(qualityConfig?.provider || 'copilot');
  const [model, setModel] = useState<string>(modelOverride || '');
  const [tierFast, setTierFast] = useState<string>(qualityConfig?.models?.fast || '');
  const [tierStandard, setTierStandard] = useState<string>(qualityConfig?.models?.standard || '');
  const [tierReasoning, setTierReasoning] = useState<string>(qualityConfig?.models?.reasoning || '');
  const [roleModels, setRoleModels] = useState<Record<string, string>>(qualityConfig?.models?.roles || {});
  const [maxToolCalls, setMaxToolCalls] = useState(qualityConfig?.budgets?.maxToolCallsPerAgent ?? 45);
  const [maxAgentTurns, setMaxAgentTurns] = useState(qualityConfig?.budgets?.maxAgentTurns ?? 18);
  const [maxCredits, setMaxCredits] = useState<string>(
    qualityConfig?.budgets?.maxCreditsPerRun !== undefined && qualityConfig.budgets.maxCreditsPerRun > 0
      ? String(qualityConfig.budgets.maxCreditsPerRun)
      : ''
  );
  const [devTestCycles, setDevTestCycles] = useState<number>(qualityConfig?.retries?.devTestCycles ?? 3);
  const [reviewRounds, setReviewRounds] = useState<number>(qualityConfig?.retries?.reviewRounds ?? 2);
  const [reviewRepairCycles, setReviewRepairCycles] = useState<number>(
    qualityConfig?.retries?.reviewRepairCycles ?? 2
  );
  const [factoryConcurrency, setFactoryConcurrency] = useState<number>(
    qualityConfig?.factory?.concurrency ?? 8
  );
  const [factoryMaxRunCostUsd, setFactoryMaxRunCostUsd] = useState<string>(
    qualityConfig?.factory?.maxRunCostUsd !== undefined
      ? String(qualityConfig.factory.maxRunCostUsd)
      : ''
  );
  const [factoryMaxCredits, setFactoryMaxCredits] = useState<string>(
    qualityConfig?.factory?.maxCreditsPerRun !== undefined
      ? String(qualityConfig.factory.maxCreditsPerRun)
      : ''
  );
  const [factoryMaxTokens, setFactoryMaxTokens] = useState<string>(
    qualityConfig?.factory?.maxTokensPerRun !== undefined
      ? String(qualityConfig.factory.maxTokensPerRun)
      : ''
  );
  const [factoryMaxToolCalls, setFactoryMaxToolCalls] = useState<string>(
    qualityConfig?.factory?.maxToolCallsPerAgent !== undefined
      ? String(qualityConfig.factory.maxToolCallsPerAgent)
      : ''
  );
  const [factoryMaxParallelToolCalls, setFactoryMaxParallelToolCalls] = useState<string>(
    qualityConfig?.factory?.maxParallelToolCalls !== undefined
      ? String(qualityConfig.factory.maxParallelToolCalls)
      : ''
  );
  const [factoryMaxAgentTurns, setFactoryMaxAgentTurns] = useState<string>(
    qualityConfig?.factory?.maxAgentTurns !== undefined
      ? String(qualityConfig.factory.maxAgentTurns)
      : ''
  );
  const [factoryDevTestCycles, setFactoryDevTestCycles] = useState<string>(
    qualityConfig?.factory?.devTestCycles !== undefined
      ? String(qualityConfig.factory.devTestCycles)
      : ''
  );
  const [factoryReviewRounds, setFactoryReviewRounds] = useState<string>(
    qualityConfig?.factory?.reviewRounds !== undefined
      ? String(qualityConfig.factory.reviewRounds)
      : ''
  );
  const [factoryReviewRepairCycles, setFactoryReviewRepairCycles] = useState<string>(
    qualityConfig?.factory?.reviewRepairCycles !== undefined
      ? String(qualityConfig.factory.reviewRepairCycles)
      : ''
  );
  const [qualityTools, setQualityTools] = useState(qualityConfig?.reviewer?.qualityTools || []);
  const [opEnabled, setOpEnabled] = useState(Boolean(qualityConfig?.onePassword?.enabled));
  const [opAccount, setOpAccount] = useState(qualityConfig?.onePassword?.account || '');
  const [opVault, setOpVault] = useState(qualityConfig?.onePassword?.vault || '');
  const [opSecrets, setOpSecrets] = useState(qualityConfig?.onePassword?.secrets || []);
  const [newOpEnvVar, setNewOpEnvVar] = useState('');
  const [newOpRef, setNewOpRef] = useState('');
  const [saving, setSaving] = useState(false);

  const isDirty = Boolean(
    qualityConfig &&
      (salesforceEnabled !== (qualityConfig.features?.salesforce ?? true) ||
        agentforceEnabled !== (qualityConfig.features?.agentforce ?? true) ||
        enforceLocalPreflight !== (qualityConfig.validation?.enforceLocalMetadataPreflight ?? true) ||
        enforceLwcBrowserQa !== (qualityConfig.validation?.enforceLwcBrowserQa ?? false) ||
        ignoreUnrelatedValidationErrors !== (qualityConfig.validation?.ignoreUnrelatedValidationErrors ?? true) ||
        useWorktrees !== (qualityConfig.git?.useWorktrees ?? false) ||
        splitSmallPackages !== (qualityConfig.swarm?.splitSmallPackages ?? false) ||
        autoFormat !== (qualityConfig.formatting?.autoFormat ?? true) ||
        fastApplyEnabled !== (qualityConfig.budgets?.fastApplyEnabled ?? false) ||
        autonomousMode !== ((qualityConfig.autonomy?.mode ?? 'interactive') === 'spec-to-pr') ||
        autoApprovePlan !== (qualityConfig.autonomy?.autoApprovePlan ?? true) ||
        autoCreatePr !== (qualityConfig.autonomy?.autoCreatePr ?? true) ||
        skipDeployGate !== (qualityConfig.autonomy?.skipDeployGate ?? true) ||
        (Number(maxRunCostUsd) || 5) !== (qualityConfig.autonomy?.maxRunCostUsd ?? 5) ||
        provider !== (qualityConfig.provider || 'copilot') ||
        model !== (modelOverride || '') ||
        tierFast !== (qualityConfig.models?.fast || '') ||
        tierStandard !== (qualityConfig.models?.standard || '') ||
        tierReasoning !== (qualityConfig.models?.reasoning || '') ||
        JSON.stringify(roleModels) !== JSON.stringify(qualityConfig.models?.roles || {}) ||
        Number(maxToolCalls) !== (qualityConfig.budgets?.maxToolCallsPerAgent ?? 45) ||
        Number(maxAgentTurns) !== (qualityConfig.budgets?.maxAgentTurns ?? 18) ||
        (maxCredits.trim() ? Number(maxCredits) : undefined) !==
          (qualityConfig.budgets?.maxCreditsPerRun && qualityConfig.budgets.maxCreditsPerRun > 0
            ? qualityConfig.budgets.maxCreditsPerRun
            : undefined) ||
        Number(devTestCycles) !== (qualityConfig.retries?.devTestCycles ?? 3) ||
        Number(reviewRounds) !== (qualityConfig.retries?.reviewRounds ?? 2) ||
        Number(reviewRepairCycles) !== (qualityConfig.retries?.reviewRepairCycles ?? 2) ||
        Number(factoryConcurrency) !== (qualityConfig.factory?.concurrency ?? 8) ||
        (factoryMaxRunCostUsd.trim() ? Number(factoryMaxRunCostUsd) : undefined) !==
          qualityConfig.factory?.maxRunCostUsd ||
        (factoryMaxCredits.trim() ? Number(factoryMaxCredits) : undefined) !==
          qualityConfig.factory?.maxCreditsPerRun ||
        (factoryMaxTokens.trim() ? Number(factoryMaxTokens) : undefined) !==
          qualityConfig.factory?.maxTokensPerRun ||
        (factoryMaxToolCalls.trim() ? Number(factoryMaxToolCalls) : undefined) !==
          qualityConfig.factory?.maxToolCallsPerAgent ||
        (factoryMaxParallelToolCalls.trim() ? Number(factoryMaxParallelToolCalls) : undefined) !==
          qualityConfig.factory?.maxParallelToolCalls ||
        (factoryMaxAgentTurns.trim() ? Number(factoryMaxAgentTurns) : undefined) !==
          qualityConfig.factory?.maxAgentTurns ||
        (factoryDevTestCycles.trim() ? Number(factoryDevTestCycles) : undefined) !==
          qualityConfig.factory?.devTestCycles ||
        (factoryReviewRounds.trim() ? Number(factoryReviewRounds) : undefined) !==
          qualityConfig.factory?.reviewRounds ||
        (factoryReviewRepairCycles.trim() ? Number(factoryReviewRepairCycles) : undefined) !==
          qualityConfig.factory?.reviewRepairCycles ||
        JSON.stringify(qualityTools) !== JSON.stringify(qualityConfig.reviewer?.qualityTools || []) ||
        opEnabled !== Boolean(qualityConfig.onePassword?.enabled) ||
        opAccount !== (qualityConfig.onePassword?.account || '') ||
        opVault !== (qualityConfig.onePassword?.vault || '') ||
        JSON.stringify(opSecrets) !== JSON.stringify(qualityConfig.onePassword?.secrets || []))
  );

  useEffect(() => {
    if (!qualityConfig) {
      return;
    }
    setSalesforceEnabled(qualityConfig.features?.salesforce ?? true);
    setAgentforceEnabled(qualityConfig.features?.agentforce ?? true);
    setEnforceLocalPreflight(qualityConfig.validation?.enforceLocalMetadataPreflight ?? true);
    setEnforceLwcBrowserQa(qualityConfig.validation?.enforceLwcBrowserQa ?? false);
    setIgnoreUnrelatedValidationErrors(qualityConfig.validation?.ignoreUnrelatedValidationErrors ?? true);
    setUseWorktrees(qualityConfig.git?.useWorktrees ?? false);
    setSplitSmallPackages(qualityConfig.swarm?.splitSmallPackages ?? false);
    setAutoFormat(qualityConfig.formatting?.autoFormat ?? true);
    setFastApplyEnabled(qualityConfig.budgets?.fastApplyEnabled ?? false);
    setAutonomousMode((qualityConfig.autonomy?.mode ?? 'interactive') === 'spec-to-pr');
    setAutoApprovePlan(qualityConfig.autonomy?.autoApprovePlan ?? true);
    setAutoCreatePr(qualityConfig.autonomy?.autoCreatePr ?? true);
    setSkipDeployGate(qualityConfig.autonomy?.skipDeployGate ?? true);
    setMaxRunCostUsd(
      qualityConfig.autonomy?.maxRunCostUsd !== undefined
        ? String(qualityConfig.autonomy.maxRunCostUsd)
        : '5'
    );
    setProvider(qualityConfig.provider || 'copilot');
    setModel(modelOverride || '');
    setTierFast(qualityConfig.models?.fast || '');
    setTierStandard(qualityConfig.models?.standard || '');
    setTierReasoning(qualityConfig.models?.reasoning || '');
    setRoleModels(qualityConfig.models?.roles || {});
    setMaxToolCalls(qualityConfig.budgets?.maxToolCallsPerAgent ?? 45);
    setMaxAgentTurns(qualityConfig.budgets?.maxAgentTurns ?? 18);
    setMaxCredits(
      qualityConfig.budgets?.maxCreditsPerRun !== undefined && qualityConfig.budgets.maxCreditsPerRun > 0
        ? String(qualityConfig.budgets.maxCreditsPerRun)
        : ''
    );
    setDevTestCycles(qualityConfig.retries?.devTestCycles ?? 3);
    setReviewRounds(qualityConfig.retries?.reviewRounds ?? 2);
    setReviewRepairCycles(qualityConfig.retries?.reviewRepairCycles ?? 2);
    setFactoryConcurrency(qualityConfig.factory?.concurrency ?? 8);
    setFactoryMaxRunCostUsd(
      qualityConfig.factory?.maxRunCostUsd !== undefined ? String(qualityConfig.factory.maxRunCostUsd) : ''
    );
    setFactoryMaxCredits(
      qualityConfig.factory?.maxCreditsPerRun !== undefined ? String(qualityConfig.factory.maxCreditsPerRun) : ''
    );
    setFactoryMaxTokens(
      qualityConfig.factory?.maxTokensPerRun !== undefined ? String(qualityConfig.factory.maxTokensPerRun) : ''
    );
    setFactoryMaxToolCalls(
      qualityConfig.factory?.maxToolCallsPerAgent !== undefined ? String(qualityConfig.factory.maxToolCallsPerAgent) : ''
    );
    setFactoryMaxParallelToolCalls(
      qualityConfig.factory?.maxParallelToolCalls !== undefined ? String(qualityConfig.factory.maxParallelToolCalls) : ''
    );
    setFactoryMaxAgentTurns(
      qualityConfig.factory?.maxAgentTurns !== undefined ? String(qualityConfig.factory.maxAgentTurns) : ''
    );
    setFactoryDevTestCycles(
      qualityConfig.factory?.devTestCycles !== undefined ? String(qualityConfig.factory.devTestCycles) : ''
    );
    setFactoryReviewRounds(
      qualityConfig.factory?.reviewRounds !== undefined ? String(qualityConfig.factory.reviewRounds) : ''
    );
    setFactoryReviewRepairCycles(
      qualityConfig.factory?.reviewRepairCycles !== undefined ? String(qualityConfig.factory.reviewRepairCycles) : ''
    );
    setQualityTools(qualityConfig.reviewer?.qualityTools || []);
    setOpEnabled(Boolean(qualityConfig.onePassword?.enabled));
    setOpAccount(qualityConfig.onePassword?.account || '');
    setOpVault(qualityConfig.onePassword?.vault || '');
    setOpSecrets(qualityConfig.onePassword?.secrets || []);
  }, [qualityConfig, modelOverride]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const cleanedRoles: Record<string, string> = {};
      for (const [k, v] of Object.entries(roleModels)) {
        if (v && v.trim()) cleanedRoles[k] = v.trim();
      }
      const nextModels =
        tierFast.trim() || tierStandard.trim() || tierReasoning.trim() || Object.keys(cleanedRoles).length > 0
          ? {
              ...(tierFast.trim() ? { fast: tierFast.trim() } : {}),
              ...(tierStandard.trim() ? { standard: tierStandard.trim() } : {}),
              ...(tierReasoning.trim() ? { reasoning: tierReasoning.trim() } : {}),
              ...(Object.keys(cleanedRoles).length > 0 ? { roles: cleanedRoles } : {}),
            }
          : undefined;

      const nextConfig: HarnessConfig = {
        ...(qualityConfig || ({} as HarnessConfig)),
        features: {
          salesforce: salesforceEnabled,
          agentforce: agentforceEnabled,
        },
        git: {
          ...(qualityConfig?.git || { worktreesDir: '.harness/worktrees', cleanupWorktreeOnComplete: true }),
          useWorktrees,
        },
        swarm: {
          ...(qualityConfig?.swarm || { bestOfN: 1, splitSmallPackages: false }),
          splitSmallPackages,
        },
        validation: {
          ...(qualityConfig?.validation || {
            minApexCoveragePct: 75,
            enforceLwcJest: true,
            enforceLwcBrowserQa: false,
            enforceLocalMetadataPreflight: true,
            requireTriggerCoverage: true,
            runLocalTestsOnMetadataChanges: false,
            ignoreUnrelatedValidationErrors: true,
            scopeToChangedAndBlastRadius: true,
            quarantine: {
              enabled: true,
              appliesTo: ['unit_test', 'class_validation', 'quality_gate'],
              verifyOnBaseBranch: true,
              maxQuarantinedFailures: 5,
              failClosedOnAmbiguity: true,
            },
          }),
          enforceLocalMetadataPreflight: enforceLocalPreflight,
          enforceLwcBrowserQa,
          ignoreUnrelatedValidationErrors,
        },
        provider: provider as HarnessConfig['provider'],
        models: nextModels,
        budgets: {
          ...(qualityConfig?.budgets || {
            maxToolCallsPerAgent: 45,
            maxParallelToolCalls: 8,
            maxAgentTurns: 18,
            maxTokensPerRun: 250000,
          }),
          maxToolCallsPerAgent: Number(maxToolCalls) || 45,
          maxAgentTurns: Number(maxAgentTurns) || 18,
          maxCreditsPerRun:
            maxCredits.trim() && Number(maxCredits) > 0 ? Number(maxCredits) : undefined,
          fastApplyEnabled,
        },
        formatting: {
          autoFormat,
          maxLineLength: qualityConfig?.formatting?.maxLineLength ?? 120,
        },
        autonomy: {
          ...(qualityConfig?.autonomy || {
            mode: 'interactive' as const,
            defaultBaseBranch: 'main',
            autoApproveSpec: false,
            autoApprovePlan: true,
            planGuardrails: {
              maxPackages: 6,
              maxFilesChanged: 25,
              protectedPaths: ['src/self-healing/', '.harness/', '.github/workflows/'],
              blockDestructiveChanges: true,
            },
            maxDevRetries: 3,
            maxRunCostUsd: 5.0,
            onFailure: 'open_draft_pr' as const,
            autoCreatePr: true,
            skipDeployGate: true,
          }),
          mode: autonomousMode ? 'spec-to-pr' : 'interactive',
          autoApprovePlan,
          autoCreatePr,
          skipDeployGate,
          maxRunCostUsd: Math.min(1000, Math.max(0, Number(maxRunCostUsd) || 5)),
        },
        retries: {
          ...(qualityConfig?.retries || {
            jsonSchemaAttempts: 3,
            devTestCycles: 3,
            reviewRounds: 2,
            reviewRepairCycles: 2,
          }),
          devTestCycles: Math.min(10, Math.max(1, Math.round(Number(devTestCycles) || 3))),
          reviewRounds: Math.min(5, Math.max(1, Math.round(Number(reviewRounds) || 2))),
          reviewRepairCycles: Math.min(10, Math.max(1, Math.round(Number(reviewRepairCycles) || 2))),
        },
        factory: {
          ...(qualityConfig?.factory || {
            concurrency: 8,
            pollIntervalMs: 5000,
            inboxDir: '.harness/inbox',
            webhookType: 'generic' as const,
            desktopNotifications: true,
            autoStartWorker: false,
            orgMode: 'sandbox' as const,
            conflictScheduling: { enabled: true },
          }),
          concurrency: Math.min(64, Math.max(1, Math.round(Number(factoryConcurrency) || 8))),
          maxRunCostUsd: factoryMaxRunCostUsd.trim() ? Math.min(1000, Math.max(0, Number(factoryMaxRunCostUsd))) : undefined,
          maxCreditsPerRun: factoryMaxCredits.trim() ? Math.min(10_000, Math.max(0, Number(factoryMaxCredits))) : undefined,
          maxTokensPerRun: factoryMaxTokens.trim() ? Math.min(10_000_000, Math.max(1000, Math.round(Number(factoryMaxTokens)))) : undefined,
          maxToolCallsPerAgent: factoryMaxToolCalls.trim() ? Math.min(200, Math.max(1, Math.round(Number(factoryMaxToolCalls)))) : undefined,
          maxParallelToolCalls: factoryMaxParallelToolCalls.trim() ? Math.min(32, Math.max(1, Math.round(Number(factoryMaxParallelToolCalls)))) : undefined,
          maxAgentTurns: factoryMaxAgentTurns.trim() ? Math.min(100, Math.max(1, Math.round(Number(factoryMaxAgentTurns)))) : undefined,
          devTestCycles: factoryDevTestCycles.trim() ? Math.min(10, Math.max(1, Math.round(Number(factoryDevTestCycles)))) : undefined,
          reviewRounds: factoryReviewRounds.trim() ? Math.min(5, Math.max(1, Math.round(Number(factoryReviewRounds)))) : undefined,
          reviewRepairCycles: factoryReviewRepairCycles.trim() ? Math.min(10, Math.max(1, Math.round(Number(factoryReviewRepairCycles)))) : undefined,
        },
        reviewer: {
          qualityTools,
        },
        onePassword: {
          enabled: opEnabled,
          account: opAccount.trim() || undefined,
          vault: opVault.trim() || undefined,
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
          className="app-modal app-modal-md"
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            if (saving) e.preventDefault();
          }}
          onPointerDownOutside={(e) => {
            if (saving) e.preventDefault();
          }}
        >
          <div className="app-modal-header">
            <div>
              <span className="gate-kicker">Harness Configuration</span>
              <Dialog.Title className="app-modal-title">Harness Settings</Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button id="closeSettingsBtn" className="icon-btn" type="button" disabled={saving} aria-label="Close">
                <X size={16} strokeWidth={2} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <div className="app-modal-tabs">
            <div className="settings-tabs-bar" role="tablist" aria-label="Settings sections">
              {(['capabilities', 'provider', 'budgets', 'factory', 'quality', 'onepassword'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  className={`settings-tab-btn${tab === t ? ' active' : ''}`}
                  onClick={() => setTab(t)}
                >
                  {t === 'capabilities'
                    ? 'Capabilities'
                    : t === 'provider'
                      ? 'Provider & Models'
                      : t === 'budgets'
                        ? 'Budgets & Cycles'
                        : t === 'factory'
                          ? 'Factory'
                          : t === 'quality'
                            ? 'Quality Tools'
                            : '1Password'}
                </button>
              ))}
            </div>
          </div>

          <div className="app-modal-body">
          {tab === 'capabilities' && (
            <div className="settings-tab-panel active" role="tabpanel">
              <div className="cap-section-label">Capabilities &amp; Integrations</div>

              <div className="subcard" style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong>Salesforce Development</strong>
                      <span className={`pill ${salesforceEnabled ? 'pill-done' : 'pill-open'}`} style={{ fontSize: '0.7rem' }}>
                        {salesforceEnabled ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      Enable SFDX metadata gates, org connections, Apex/LWC/Flow skills, and Deploy Manager.
                    </p>
                  </div>
                  <ToggleSwitch
                    id="sfFeatureToggle"
                    checked={salesforceEnabled}
                    onCheckedChange={setSalesforceEnabled}
                    label=""
                  />
                </div>

                {salesforceEnabled ? (
                  <div className="cap-details-grid">
                    <div className="cap-detail-item">
                      <span className="cap-detail-label">Org Strategy</span>
                      <code>{qualityConfig?.orgStrategy || 'shared-sandbox'}</code>
                    </div>
                    <div className="cap-detail-item">
                      <span className="cap-detail-label">Loaded Domain Skills</span>
                      <code>apex, lwc, flows, triggers</code>
                    </div>
                    <div className="cap-detail-item">
                      <span className="cap-detail-label">Deploy Manager</span>
                      <span>Non-prod Sandbox / Scratch Org</span>
                    </div>
                  </div>
                ) : (
                  <div className="cap-disabled-note">
                    Salesforce skills, org connection, and Deploy Manager gates are paused. Start Flow runs as a general Git repository harness.
                  </div>
                )}
              </div>

              <div className="subcard" style={{ marginBottom: 16, opacity: salesforceEnabled ? 1 : 0.65 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <strong>Agentforce AI</strong>
                      <span
                        className={`pill ${salesforceEnabled && agentforceEnabled ? 'pill-done' : 'pill-open'}`}
                        style={{ fontSize: '0.7rem' }}
                      >
                        {!salesforceEnabled ? 'Paused (SF off)' : agentforceEnabled ? 'Active' : 'Disabled'}
                      </span>
                    </div>
                    <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      GenAiPlannerBundle, GenAiPlugin, GenAiFunction, GenAiPromptTemplate, @InvocableMethod actions, and <code>run_agent_tests</code>.
                    </p>
                  </div>
                  <ToggleSwitch
                    id="agentforceFeatureToggle"
                    checked={agentforceEnabled}
                    disabled={!salesforceEnabled}
                    onCheckedChange={setAgentforceEnabled}
                    label=""
                  />
                </div>
              </div>

              <div className="cap-section-label">Harness &amp; Safety</div>
              <div className="subcard">
                <div className="cap-toggle-row">
                  <div>
                    <strong>Local Metadata Pre-flight Gate</strong>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      Fast local XML, companion -meta.xml, and Agentforce annotation validation before org compile.
                    </div>
                  </div>
                  <ToggleSwitch
                    id="preflightFeatureToggle"
                    checked={enforceLocalPreflight}
                    disabled={!salesforceEnabled}
                    onCheckedChange={setEnforceLocalPreflight}
                    label=""
                  />
                </div>
                <div className="cap-toggle-row">
                  <div>
                    <strong>Ignore Unrelated Org Validation Errors</strong>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      Continue the SDD pipeline with all planned packages intact when org validation fails solely on unrelated pre-existing classes outside your spec.
                    </div>
                  </div>
                  <ToggleSwitch
                    id="ignoreUnrelatedValidationToggle"
                    checked={ignoreUnrelatedValidationErrors}
                    disabled={!salesforceEnabled}
                    onCheckedChange={setIgnoreUnrelatedValidationErrors}
                    label=""
                  />
                </div>
                <div className="cap-toggle-row">
                  <div>
                    <strong>LWC Browser QA Gate</strong>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      Verify LWC DOM rendering, SLDS classes, and ARIA checks after Jest tests.
                    </div>
                  </div>
                  <ToggleSwitch
                    id="lwcBrowserQaToggle"
                    checked={enforceLwcBrowserQa}
                    disabled={!salesforceEnabled}
                    onCheckedChange={setEnforceLwcBrowserQa}
                    label=""
                  />
                </div>
                <div className="cap-toggle-row">
                  <div>
                    <strong>Git Worktree Isolation</strong>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      Run pipeline branches in isolated <code>.harness/worktrees/</code> without switching your workspace branch.
                    </div>
                  </div>
                  <ToggleSwitch
                    id="gitWorktreesToggle"
                    checked={useWorktrees}
                    onCheckedChange={setUseWorktrees}
                    label=""
                  />
                </div>
                <div className="cap-toggle-row">
                  <div>
                    <strong>Auto-Format Developer &amp; Tester Code</strong>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      Automatically format modified files (using local Prettier if installed, or collapsing short multiline Apex parameter lists onto one line).
                    </div>
                  </div>
                  <ToggleSwitch
                    id="autoFormatToggle"
                    checked={autoFormat}
                    onCheckedChange={setAutoFormat}
                    label=""
                  />
                </div>
                <div className="cap-toggle-row">
                  <div>
                    <strong>Fast Apply Tool (<code>fast_apply_file</code>)</strong>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      Let coding agents send compact partial edits (<code>// ... existing code ...</code>) merged by the fast model tier to save output tokens.
                    </div>
                  </div>
                  <ToggleSwitch
                    id="fastApplyToggle"
                    checked={fastApplyEnabled}
                    onCheckedChange={setFastApplyEnabled}
                    label=""
                  />
                </div>
                <div className="cap-toggle-row">
                  <div style={{ flex: 1, paddingRight: 12 }}>
                    <strong>Autonomous Mode (<code>spec-to-pr</code>)</strong>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      Run end-to-end without manual approval gates within plan guardrails and cost limits.
                    </div>
                    {autonomousMode && (
                      <div style={{ marginTop: 8, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, fontSize: '0.78rem' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
                          <input
                            id="autonomyAutoApprovePlan"
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={autoApprovePlan}
                            onChange={(e) => setAutoApprovePlan(e.target.checked)}
                          />
                          <span>Auto-approve plan</span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
                          <input
                            id="autonomyAutoCreatePr"
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={autoCreatePr}
                            onChange={(e) => setAutoCreatePr(e.target.checked)}
                          />
                          <span>Auto-create PR</span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
                          <input
                            id="autonomySkipDeployGate"
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={skipDeployGate}
                            onChange={(e) => setSkipDeployGate(e.target.checked)}
                          />
                          <span>Skip deploy gate</span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
                          <span>Max cost ($):</span>
                          <input
                            id="autonomyMaxCostUsd"
                            type="number"
                            min={0}
                            max={1000}
                            step={0.5}
                            value={maxRunCostUsd}
                            onChange={(e) => setMaxRunCostUsd(e.target.value)}
                            style={{ width: 64, padding: '2px 6px' }}
                          />
                        </label>
                      </div>
                    )}
                  </div>
                  <ToggleSwitch
                    id="autonomousModeToggle"
                    checked={autonomousMode}
                    onCheckedChange={setAutonomousMode}
                    label=""
                  />
                </div>
                <div className="cap-toggle-row" style={{ borderBottom: 'none', paddingBottom: 0 }}>
                  <div>
                    <strong>Split Into Smaller Packages</strong>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                      Off by default (consolidated packages minimize turns). Enable to split classes/triggers into granular packages — note: this spawns more agent sessions and can significantly increase token usage and AI credits.
                    </div>
                    {splitSmallPackages && (
                      <div style={{ marginTop: 6, fontSize: '0.75rem', color: 'var(--status-warning-text, #f59e0b)' }}>
                        ⚠ Granular mode active: Expect higher token consumption, more LLM turns, and increased AI credit usage.
                      </div>
                    )}
                  </div>
                  <ToggleSwitch
                    id="splitSmallPackagesToggle"
                    checked={splitSmallPackages}
                    onCheckedChange={setSplitSmallPackages}
                    label=""
                  />
                </div>
              </div>
            </div>
          )}

          {tab === 'provider' && (
            <div className="settings-tab-panel active" role="tabpanel">
            <div className="row">
              <div>
                <label htmlFor="providerSelect">LLM Provider</label>
                <Select
                  id="providerSelect"
                  value={provider}
                  onValueChange={(nextProv) => {
                    setProvider(nextProv);
                    if (onRefreshModels) {
                      void onRefreshModels(nextProv);
                    }
                  }}
                  options={
                    availableProviders.length > 0
                      ? availableProviders.map((p) => ({ value: p.id, label: p.label }))
                      : [{ value: 'copilot', label: 'GitHub Copilot CLI' }]
                  }
                />
                {availableProviders.length < 4 && (
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: 4 }}>
                    Showing configured providers. Add <code>ANTHROPIC_API_KEY</code>, <code>OPENAI_API_KEY</code>, or{' '}
                    <code>GEMINI_API_KEY</code> to enable more.
                  </div>
                )}
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <label htmlFor="modelOverrideSelect">Global Model Override (optional)</label>
                  {onRefreshModels && (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={refreshingModels}
                      onClick={() => {
                        setRefreshingModels(true);
                        void onRefreshModels(provider).finally(() => setRefreshingModels(false));
                      }}
                    >
                      {refreshingModels ? 'Refreshing...' : provider === 'copilot' ? 'Refresh from Copilot' : 'Refresh models'}
                    </button>
                  )}
                </div>
                <Select
                  id="modelOverrideSelect"
                  value={model}
                  onValueChange={setModel}
                  options={[
                    { value: '', label: 'Default (Use Routing Below)' },
                    ...availableModels.map((m) => ({ value: m.id, label: m.label || m.id })),
                  ]}
                />
              </div>
            </div>

            <div className="subcard" style={{ marginTop: 14 }}>
              <div style={{ marginBottom: 8 }}>
                <strong>Tier Routing</strong>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Choose default models per complexity tier (saved in <code>.harness/harness.config.json</code>).
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                <div>
                  <label htmlFor="tierFastSelect">Fast Tier</label>
                  <Select
                    id="tierFastSelect"
                    value={tierFast}
                    onValueChange={setTierFast}
                    options={[
                      { value: '', label: 'Provider Default' },
                      ...availableModels.map((m) => ({ value: m.id, label: m.label || m.id })),
                    ]}
                  />
                </div>
                <div>
                  <label htmlFor="tierStandardSelect">Standard Tier</label>
                  <Select
                    id="tierStandardSelect"
                    value={tierStandard}
                    onValueChange={setTierStandard}
                    options={[
                      { value: '', label: 'Provider Default' },
                      ...availableModels.map((m) => ({ value: m.id, label: m.label || m.id })),
                    ]}
                  />
                </div>
                <div>
                  <label htmlFor="tierReasoningSelect">Reasoning Tier</label>
                  <Select
                    id="tierReasoningSelect"
                    value={tierReasoning}
                    onValueChange={setTierReasoning}
                    options={[
                      { value: '', label: 'Provider Default' },
                      ...availableModels.map((m) => ({ value: m.id, label: m.label || m.id })),
                    ]}
                  />
                </div>
              </div>
            </div>

            <div className="subcard" style={{ marginTop: 12 }}>
              <div style={{ marginBottom: 8 }}>
                <strong>Per-Agent Model Routing</strong>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Override the model for specific agent roles (overrides Tier Routing).
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                {AGENT_MODEL_ROLES.map((r) => (
                  <div key={r.id}>
                    <label htmlFor={`roleModel-${r.id}`}>
                      {r.label} <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>({r.defaultTier})</span>
                    </label>
                    <Select
                      id={`roleModel-${r.id}`}
                      value={roleModels[r.id] || ''}
                      onValueChange={(val) => {
                        setRoleModels((prev) => ({ ...prev, [r.id]: val }));
                      }}
                      options={[
                        { value: '', label: `Use Tier Default (${r.defaultTier})` },
                        ...availableModels.map((m) => ({ value: m.id, label: m.label || m.id })),
                      ]}
                    />
                  </div>
                ))}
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
              <input
                id="budgetCreditsInput"
                type="number"
                step="0.5"
                min="0"
                placeholder="Unlimited (no cap)"
                value={maxCredits}
                onChange={(e) => setMaxCredits(e.target.value)}
              />
            </div>

            <div className="subcard" style={{ marginTop: 14 }}>
              <div style={{ marginBottom: 8 }}>
                <strong>Pipeline Cycles</strong>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Configure how many self-healing Dev/Test and Review cycles the harness runs before escalating.
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                <div>
                  <label htmlFor="devTestCyclesInput">Dev &amp; Test Cycles (1–10)</label>
                  <input
                    id="devTestCyclesInput"
                    type="number"
                    min={1}
                    max={10}
                    value={devTestCycles}
                    onChange={(e) => setDevTestCycles(Number(e.target.value))}
                  />
                </div>
                <div>
                  <label htmlFor="reviewRoundsInput">Review Rounds (1–5)</label>
                  <input
                    id="reviewRoundsInput"
                    type="number"
                    min={1}
                    max={5}
                    value={reviewRounds}
                    onChange={(e) => setReviewRounds(Number(e.target.value))}
                  />
                </div>
                <div>
                  <label htmlFor="reviewRepairCyclesInput">Review Repair Cycles (1–10)</label>
                  <input
                    id="reviewRepairCyclesInput"
                    type="number"
                    min={1}
                    max={10}
                    value={reviewRepairCycles}
                    onChange={(e) => setReviewRepairCycles(Number(e.target.value))}
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'factory' && (
          <div className="settings-tab-panel active">
            <div className="subcard" style={{ marginBottom: 14 }}>
              <div style={{ marginBottom: 8 }}>
                <strong>Factory Workers &amp; Budget</strong>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Dedicated guardrails for autonomous Software Factory jobs. Leave optional overrides blank to inherit SDD defaults.
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                <div>
                  <label htmlFor="factoryConcurrencyInput">Max Parallel Workers (1–64)</label>
                  <input
                    id="factoryConcurrencyInput"
                    type="number"
                    min={1}
                    max={64}
                    value={factoryConcurrency}
                    onChange={(e) => setFactoryConcurrency(Number(e.target.value))}
                  />
                </div>
                <div>
                  <label htmlFor="factoryMaxCostInput">Max Run Cost (USD)</label>
                  <input
                    id="factoryMaxCostInput"
                    type="number"
                    step="0.5"
                    min="0"
                    placeholder={`Inherit ($${maxRunCostUsd || '5'})`}
                    value={factoryMaxRunCostUsd}
                    onChange={(e) => setFactoryMaxRunCostUsd(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="factoryMaxCreditsInput">Max Credits per Run</label>
                  <input
                    id="factoryMaxCreditsInput"
                    type="number"
                    step="0.5"
                    min="0"
                    placeholder={maxCredits ? `Inherit (${maxCredits})` : 'Unlimited'}
                    value={factoryMaxCredits}
                    onChange={(e) => setFactoryMaxCredits(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="factoryMaxTokensInput">Max Tokens per Run</label>
                  <input
                    id="factoryMaxTokensInput"
                    type="number"
                    step="10000"
                    min="1000"
                    placeholder={`Inherit (${qualityConfig?.budgets?.maxTokensPerRun ?? 250000})`}
                    value={factoryMaxTokens}
                    onChange={(e) => setFactoryMaxTokens(e.target.value)}
                  />
                </div>
              </div>
            </div>

            <div className="subcard" style={{ marginBottom: 14 }}>
              <div style={{ marginBottom: 8 }}>
                <strong>Factory Tool Calls &amp; Turns</strong>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Control how many tool invocations and reasoning turns each Factory agent can use.
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                <div>
                  <label htmlFor="factoryToolCallsInput">Max Tool Calls / Agent</label>
                  <input
                    id="factoryToolCallsInput"
                    type="number"
                    min={1}
                    max={200}
                    placeholder={`Inherit (${maxToolCalls})`}
                    value={factoryMaxToolCalls}
                    onChange={(e) => setFactoryMaxToolCalls(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="factoryParallelToolsInput">Max Parallel Tool Calls</label>
                  <input
                    id="factoryParallelToolsInput"
                    type="number"
                    min={1}
                    max={32}
                    placeholder={`Inherit (${qualityConfig?.budgets?.maxParallelToolCalls ?? 8})`}
                    value={factoryMaxParallelToolCalls}
                    onChange={(e) => setFactoryMaxParallelToolCalls(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="factoryTurnsInput">Max Agent Turns</label>
                  <input
                    id="factoryTurnsInput"
                    type="number"
                    min={1}
                    max={100}
                    placeholder={`Inherit (${maxAgentTurns})`}
                    value={factoryMaxAgentTurns}
                    onChange={(e) => setFactoryMaxAgentTurns(e.target.value)}
                  />
                </div>
              </div>
            </div>

            <div className="subcard">
              <div style={{ marginBottom: 8 }}>
                <strong>Factory Pipeline Cycles</strong>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Configure self-healing Dev/Test and Review retry cycles for Factory runs.
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                <div>
                  <label htmlFor="factoryDevTestCyclesInput">Dev &amp; Test Cycles (1–10)</label>
                  <input
                    id="factoryDevTestCyclesInput"
                    type="number"
                    min={1}
                    max={10}
                    placeholder={`Inherit (${devTestCycles})`}
                    value={factoryDevTestCycles}
                    onChange={(e) => setFactoryDevTestCycles(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="factoryReviewRoundsInput">Review Rounds (1–5)</label>
                  <input
                    id="factoryReviewRoundsInput"
                    type="number"
                    min={1}
                    max={5}
                    placeholder={`Inherit (${reviewRounds})`}
                    value={factoryReviewRounds}
                    onChange={(e) => setFactoryReviewRounds(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="factoryReviewRepairCyclesInput">Review Repair Cycles (1–10)</label>
                  <input
                    id="factoryReviewRepairCyclesInput"
                    type="number"
                    min={1}
                    max={10}
                    placeholder={`Inherit (${reviewRepairCycles})`}
                    value={factoryReviewRepairCycles}
                    onChange={(e) => setFactoryReviewRepairCycles(e.target.value)}
                  />
                </div>
              </div>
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
            <div style={{ marginBottom: 10 }}>
              <ToggleSwitch
                id="opEnabledSwitch"
                checked={opEnabled}
                onCheckedChange={setOpEnabled}
                label={<span>Enable 1Password CLI secret hydration (<code>op://Vault/Item/field</code>)</span>}
              />
            </div>
            {onePasswordStatus && (
              <div style={{ fontSize: '0.82rem', marginBottom: 8 }}>
                Status: {onePasswordStatus.available ? 'CLI available' : onePasswordStatus.detail || 'Not detected'}
              </div>
            )}
            <div className="row">
              <div>
                <label htmlFor="opAccountInput">1Password Account (optional)</label>
                <input
                  id="opAccountInput"
                  type="text"
                  placeholder="e.g. my.1password.com"
                  value={opAccount}
                  onChange={(e) => setOpAccount(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="opVaultInput">Default Vault (optional)</label>
                <input
                  id="opVaultInput"
                  type="text"
                  placeholder="e.g. Engineering or Salesforce-Dev"
                  value={opVault}
                  onChange={(e) => setOpVault(e.target.value)}
                />
              </div>
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: 6 }}>
              When a Default Vault is set, you can use shorthand <code>Item/field</code> instead of <code>op://Vault/Item/field</code>.
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                id="opNewEnvVarInput"
                type="text"
                placeholder="ENV_VAR (e.g. ANTHROPIC_API_KEY)"
                style={{ flex: '1 1 160px' }}
                value={newOpEnvVar}
                onChange={(e) => setNewOpEnvVar(e.target.value.toUpperCase())}
              />
              <input
                id="opNewRefInput"
                type="text"
                placeholder={opVault.trim() ? 'Item/field or op://Vault/Item/field' : 'op://Vault/Item/field'}
                style={{ flex: '2 1 220px' }}
                value={newOpRef}
                onChange={(e) => setNewOpRef(e.target.value)}
              />
              <button
                type="button"
                className="btn-secondary btn-sm btn-with-icon"
                disabled={!newOpEnvVar.trim() || !newOpRef.trim()}
                onClick={() => {
                  const envVar = newOpEnvVar.trim();
                  const ref = newOpRef.trim();
                  if (!envVar || !ref) {
                    return;
                  }
                  setOpSecrets((prev) => [...prev.filter((s) => s.envVar !== envVar), { envVar, ref }]);
                  setNewOpEnvVar('');
                  setNewOpRef('');
                }}
              >
                <Plus size={14} strokeWidth={2} aria-hidden="true" />
                <span>Add</span>
              </button>
            </div>
            <div id="opSecretsList" style={{ marginTop: 10 }}>
              {opSecrets.map((s, idx) => (
                <div key={s.envVar} className="subcard" style={{ marginBottom: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div>
                    <code>{s.envVar}</code> &larr; <code>{s.ref}</code>
                  </div>
                  <button
                    type="button"
                    className="btn-danger btn-xs btn-with-icon"
                    onClick={() => setOpSecrets((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={12} strokeWidth={2} aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

            </div>

          <div className="app-modal-footer">
            {isDirty && (
              <span className="pill pill-open" style={{ marginRight: 'auto', fontSize: '0.72rem' }}>
                Unsaved changes
              </span>
            )}
            <Dialog.Close asChild>
              <button type="button" className="btn-secondary btn-sm" disabled={saving}>
                Cancel
              </button>
            </Dialog.Close>
            <button
              id="saveSettingsBtn"
              className="btn-primary btn-sm btn-with-icon"
              type="button"
              disabled={saving || !isDirty}
              onClick={() => void handleSave()}
            >
              <Check size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save Settings'}</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
