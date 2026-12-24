import React, { useState } from 'react';
import { ArrowRight, SlidersHorizontal } from 'lucide-react';
import type { AvailableModelMetadata } from '../../../../../providers/providerFactory';
import { RoleAdvancedPopover } from './RoleAdvancedPopover';

export interface RoleDefinitionMeta {
  id: string;
  label: string;
  description: string;
  supportsEscalation?: boolean;
}

interface RoleRoutingRowProps {
  roleMeta: RoleDefinitionMeta;
  primaryModel: string;
  escalationModel: string;
  globalFallback: string;
  customFallbackChain: string[];
  tokenThreshold?: number;
  tokenTargetModel?: string;
  availableModels: AvailableModelMetadata[];
  onChangePrimary: (modelId: string) => void;
  onChangeEscalation: (modelId: string) => void;
  onChangeFallbackChain: (chain: string[]) => void;
  onChangeTokenRule: (minInputTokens?: number, targetModel?: string) => void;
}

function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 1_000_000)}M ctx`;
  return `${Math.round(tokens / 1000)}k ctx`;
}

function formatMultiplier(multiplier?: number): string | null {
  if (typeof multiplier !== 'number' || Number.isNaN(multiplier)) return null;
  return `${Number(multiplier.toFixed(2))}x`;
}

function formatModelOptionLabel(model: AvailableModelMetadata): string {
  const mult = formatMultiplier(model.billingMultiplier);
  return mult ? `${model.label} · ${mult}` : model.label;
}

function ModelCapabilityBadges({ model }: { model?: AvailableModelMetadata }) {
  if (!model) return null;
  const tierLabel =
    model.tier === 'fast' ? 'Fast' : model.tier === 'reasoning' ? 'Reasoning' : 'Balanced';
  const mult = formatMultiplier(model.billingMultiplier);
  const multTone =
    model.billingMultiplier === 0
      ? ' free'
      : typeof model.billingMultiplier === 'number' && model.billingMultiplier <= 0.33
        ? ' low'
        : typeof model.billingMultiplier === 'number' && model.billingMultiplier > 1
          ? ' high'
          : '';
  return (
    <div className="routing-cap-badges">
      <span className={`routing-tier-badge tier-${model.tier}`}>{tierLabel}</span>
      <span className="routing-ctx-badge">{formatContextWindow(model.contextWindow)}</span>
      {mult && (
        <span
          className={`routing-multiplier-badge${multTone}`}
          title="Copilot premium request billing multiplier"
        >
          {mult}
        </span>
      )}
    </div>
  );
}

export const RoleRoutingRow: React.FC<RoleRoutingRowProps> = ({
  roleMeta,
  primaryModel,
  escalationModel,
  globalFallback,
  customFallbackChain,
  tokenThreshold,
  tokenTargetModel,
  availableModels,
  onChangePrimary,
  onChangeEscalation,
  onChangeFallbackChain,
  onChangeTokenRule,
}) => {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const primaryMeta = availableModels.find((m) => m.id === primaryModel);
  const escalationMeta = availableModels.find((m) => m.id === escalationModel);

  return (
    <tr className="routing-role-row" data-testid={`role-row-${roleMeta.id}`}>
      <td>
        <div className="routing-role-info">
          <strong className="routing-role-name">{roleMeta.label}</strong>
          <span className="routing-role-desc">{roleMeta.description}</span>
        </div>
      </td>

      <td>
        <div className="routing-model-cell">
          <select
            className="form-control"
            value={primaryModel}
            onChange={(e) => onChangePrimary(e.target.value)}
            aria-label={`Primary model for ${roleMeta.id}`}
          >
            {!availableModels.some((m) => m.id === primaryModel) && (
              <option value={primaryModel}>{primaryModel} (Configured)</option>
            )}
            {availableModels.map((m) => (
              <option key={m.id} value={m.id}>
                {formatModelOptionLabel(m)}
              </option>
            ))}
          </select>
          <ModelCapabilityBadges model={primaryMeta} />
        </div>
      </td>

      <td>
        {roleMeta.supportsEscalation === false ? (
          <span className="muted-caption" data-testid={`escalation-disabled-${roleMeta.id}`}>
            Disabled (uses primary)
          </span>
        ) : (
          <div className="routing-model-cell">
            <select
              className="form-control"
              value={escalationModel}
              onChange={(e) => onChangeEscalation(e.target.value)}
              aria-label={`Escalation model for ${roleMeta.id}`}
            >
              {!availableModels.some((m) => m.id === escalationModel) && (
                <option value={escalationModel}>{escalationModel} (Configured)</option>
              )}
              {availableModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {formatModelOptionLabel(m)}
                </option>
              ))}
            </select>
            <ModelCapabilityBadges model={escalationMeta} />
          </div>
        )}
      </td>

      <td>
        <div className="routing-path-indicator" title="Resolution path on retry and fallback">
          <span className="routing-path-node">{primaryModel}</span>
          {roleMeta.supportsEscalation !== false && (
            <>
              <ArrowRight size={12} strokeWidth={2} aria-hidden="true" />
              <span className="routing-path-node">{escalationModel}</span>
            </>
          )}
          <ArrowRight size={12} strokeWidth={2} aria-hidden="true" />
          <span className="routing-path-node muted">{globalFallback}</span>
        </div>
      </td>

      <td className="routing-actions-cell">
        <div className="routing-advanced-anchor">
          <button
            type="button"
            className={`btn-secondary btn-sm btn-with-icon${advancedOpen ? ' active' : ''}`}
            onClick={() => setAdvancedOpen((v) => !v)}
            aria-expanded={advancedOpen}
          >
            <SlidersHorizontal size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>Advanced</span>
          </button>
          {advancedOpen && (
            <RoleAdvancedPopover
              role={roleMeta.id}
              primaryModel={primaryModel}
              customFallbackChain={customFallbackChain}
              tokenThreshold={tokenThreshold}
              tokenTargetModel={tokenTargetModel}
              availableModels={availableModels}
              onChangeFallbackChain={onChangeFallbackChain}
              onChangeTokenRule={onChangeTokenRule}
              onClose={() => setAdvancedOpen(false)}
            />
          )}
        </div>
      </td>
    </tr>
  );
};
