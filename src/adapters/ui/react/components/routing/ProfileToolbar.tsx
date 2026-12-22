import React from 'react';
import { Copy, RefreshCw, RotateCcw, Save, Code2 } from 'lucide-react';

interface ProfileToolbarProps {
  profiles: string[];
  activeProfile: string;
  defaultProfile: string;
  isDirty: boolean;
  isValid: boolean;
  isSaving: boolean;
  isRefreshingModels?: boolean;
  onSelectProfile: (profile: string) => void;
  onDuplicateProfile: () => void;
  onRefreshModels?: () => void;
  onReset: () => void;
  onSave: () => void;
  onViewJson: () => void;
}

export const ProfileToolbar: React.FC<ProfileToolbarProps> = ({
  profiles,
  activeProfile,
  defaultProfile,
  isDirty,
  isValid,
  isSaving,
  isRefreshingModels,
  onSelectProfile,
  onDuplicateProfile,
  onRefreshModels,
  onReset,
  onSave,
  onViewJson,
}) => {
  return (
    <div className="routing-toolbar" data-testid="profile-toolbar">
      <div className="routing-toolbar-left">
        <div className="routing-profile-picker">
          <label htmlFor="routingProfileSelect" className="routing-toolbar-label">
            Routing Profile
          </label>
          <select
            id="routingProfileSelect"
            className="form-control routing-profile-select"
            value={activeProfile}
            onChange={(e) => onSelectProfile(e.target.value)}
            aria-label="Routing Profile"
          >
            {profiles.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <span className="pill pill-open" data-testid="active-profile-badge">
          {activeProfile === defaultProfile ? `${activeProfile} (Default)` : activeProfile}
        </span>
        {isDirty && (
          <span className="pill routing-dirty-badge" data-testid="unsaved-changes-badge">
            Unsaved changes
          </span>
        )}
      </div>

      <div className="routing-toolbar-actions">
        {onRefreshModels && (
          <button
            type="button"
            className="btn-secondary btn-sm btn-with-icon"
            onClick={onRefreshModels}
            disabled={isRefreshingModels}
            title="Fetch live available models from configured providers"
          >
            <RefreshCw size={14} strokeWidth={1.8} aria-hidden="true" />
            <span>{isRefreshingModels ? 'Refreshing...' : 'Refresh Models'}</span>
          </button>
        )}
        <button
          type="button"
          className="btn-secondary btn-sm btn-with-icon"
          onClick={onDuplicateProfile}
          title="Duplicate active profile"
        >
          <Copy size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>Duplicate Profile</span>
        </button>
        <button
          type="button"
          className="btn-secondary btn-sm btn-with-icon"
          onClick={onViewJson}
          title="View formatted JSON configuration"
        >
          <Code2 size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>View JSON</span>
        </button>
        <button
          type="button"
          className="btn-secondary btn-sm btn-with-icon"
          onClick={onReset}
          disabled={!isDirty || isSaving}
          title="Discard unsaved changes"
        >
          <RotateCcw size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>Reset</span>
        </button>
        <button
          type="button"
          className="btn-primary btn-sm btn-with-icon"
          data-testid="save-routing-btn"
          onClick={onSave}
          disabled={!isDirty || !isValid || isSaving}
          title={!isValid ? 'Fix validation errors before saving' : 'Save model-routing.config.json'}
        >
          <Save size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>{isSaving ? 'Saving...' : 'Save Changes'}</span>
        </button>
      </div>
    </div>
  );
};
