import React from 'react';
import { X } from 'lucide-react';
import type { AvailableModelMetadata } from '../../../../../providers/providerFactory';

interface RoleAdvancedPopoverProps {
  role: string;
  primaryModel: string;
  customFallbackChain: string[];
  tokenThreshold?: number;
  tokenTargetModel?: string;
  availableModels: AvailableModelMetadata[];
  onChangeFallbackChain: (chain: string[]) => void;
  onChangeTokenRule: (minInputTokens?: number, targetModel?: string) => void;
  onClose: () => void;
}

export const RoleAdvancedPopover: React.FC<RoleAdvancedPopoverProps> = ({
  role,
  primaryModel,
  customFallbackChain,
  tokenThreshold,
  tokenTargetModel,
  availableModels,
  onChangeFallbackChain,
  onChangeTokenRule,
  onClose,
}) => {
  const toggleFallbackModel = (modelId: string) => {
    if (modelId === primaryModel) return;
    const exists = customFallbackChain.includes(modelId);
    const next = exists
      ? customFallbackChain.filter((m) => m !== modelId)
      : [...customFallbackChain, modelId];
    onChangeFallbackChain(next);
  };

  return (
    <div className="routing-advanced-popover" role="dialog" aria-label={`Advanced settings for ${role}`}>
      <div className="routing-advanced-head">
        <strong>Advanced Overrides &middot; {role}</strong>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close advanced settings">
          <X size={14} strokeWidth={2} />
        </button>
      </div>

      <div className="routing-advanced-section">
        <span className="routing-field-label">Custom Fallback Chain for {primaryModel}</span>
        <div className="routing-chip-grid">
          {availableModels
            .filter((m) => m.id !== primaryModel)
            .map((m) => {
              const selected = customFallbackChain.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`routing-chip${selected ? ' active' : ''}`}
                  onClick={() => toggleFallbackModel(m.id)}
                >
                  {m.id}
                </button>
              );
            })}
        </div>
      </div>

      <div className="routing-advanced-section">
        <span className="routing-field-label">Token-Threshold Escalation (Role-Specific)</span>
        <div className="routing-advanced-inline">
          <input
            type="number"
            min={0}
            step={5000}
            className="form-control"
            placeholder="Min tokens (e.g. 50000)"
            value={tokenThreshold ?? ''}
            onChange={(e) => {
              const val = e.target.value.trim();
              const num = val ? Number(val) : undefined;
              onChangeTokenRule(
                num !== undefined && Number.isFinite(num) ? num : undefined,
                tokenTargetModel || availableModels[0]?.id
              );
            }}
          />
          <select
            className="form-control"
            value={tokenTargetModel ?? ''}
            onChange={(e) => onChangeTokenRule(tokenThreshold, e.target.value || undefined)}
            aria-label={`Token escalation model for ${role}`}
          >
            <option value="">None</option>
            {availableModels.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
};
