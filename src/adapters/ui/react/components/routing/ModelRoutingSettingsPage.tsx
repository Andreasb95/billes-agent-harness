import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CircuitBreakerConfig,
  ModelRoutingConfig,
  RoutingProfile,
  RoutingValidationIssue,
} from '../../../../../config/schemas/modelRoutingSchema';
import { validateRoutingDraft } from './validateRoutingDraft';
import type { AvailableModelMetadata } from '../../../../../providers/providerFactory';
import {
  RoutingApiClient,
  RoutingApiError,
  defaultRoutingApiClient,
} from '../../routingApi';
import { GlobalRulesAccordion } from './GlobalRulesAccordion';
import { JsonConfigModal } from './JsonConfigModal';
import { LiveSimulator } from './LiveSimulator';
import { ProfileToolbar } from './ProfileToolbar';
import { RoleRoutingTable } from './RoleRoutingTable';

interface ModelRoutingSettingsPageProps {
  apiClient?: RoutingApiClient;
  onNotify?: (message: string, variant?: 'info' | 'success' | 'error') => void;
  onDirtyChange?: (isDirty: boolean) => void;
}

export const ModelRoutingSettingsPage: React.FC<ModelRoutingSettingsPageProps> = ({
  apiClient = defaultRoutingApiClient,
  onNotify,
  onDirtyChange,
}) => {
  const [savedConfig, setSavedConfig] = useState<ModelRoutingConfig | null>(null);
  const [draftConfig, setDraftConfig] = useState<ModelRoutingConfig | null>(null);
  const [availableModels, setAvailableModels] = useState<AvailableModelMetadata[]>([]);
  const [activeProfile, setActiveProfile] = useState<string>('balanced');
  const [pendingProfileSwitch, setPendingProfileSwitch] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<RoutingValidationIssue[]>([]);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isRefreshingModels, setIsRefreshingModels] = useState<boolean>(false);
  const [jsonModalOpen, setJsonModalOpen] = useState<boolean>(false);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiClient.fetchRoutingConfig();
      setSavedConfig(data.config);
      setDraftConfig(structuredClone(data.config));
      setAvailableModels(data.availableModels);
      setActiveProfile(data.config.defaultProfile);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const isDirty = useMemo(() => {
    if (!savedConfig || !draftConfig) return false;
    return JSON.stringify(savedConfig) !== JSON.stringify(draftConfig);
  }, [savedConfig, draftConfig]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const validation = useMemo(() => {
    if (!draftConfig) return { success: true as const, issues: [] as RoutingValidationIssue[] };
    const res = validateRoutingDraft(draftConfig);
    return res.success
      ? { success: true as const, issues: [] as RoutingValidationIssue[] }
      : { success: false as const, issues: res.issues };
  }, [draftConfig]);

  const allIssues = serverErrors.length > 0 ? serverErrors : validation.issues;
  const isValid = validation.success;

  const updateActiveProfile = useCallback(
    (updater: (prev: RoutingProfile) => RoutingProfile) => {
      setServerErrors([]);
      setDraftConfig((prev) => {
        if (!prev || !prev.profiles[activeProfile]) return prev;
        return {
          ...prev,
          profiles: {
            ...prev.profiles,
            [activeProfile]: updater(prev.profiles[activeProfile]),
          },
        };
      });
    },
    [activeProfile]
  );

  const updateCircuitBreaker = useCallback((updater: (prev: CircuitBreakerConfig) => CircuitBreakerConfig) => {
    setServerErrors([]);
    setDraftConfig((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        circuitBreaker: updater(prev.circuitBreaker),
      };
    });
  }, []);

  const handleSave = async (): Promise<boolean> => {
    if (!draftConfig || !isValid) return false;
    setIsSaving(true);
    setServerErrors([]);
    try {
      const saved = await apiClient.saveRoutingConfig(draftConfig);
      setSavedConfig(saved.config);
      setDraftConfig(structuredClone(saved.config));
      onNotify?.('Model routing configuration saved.', 'success');
      return true;
    } catch (err: unknown) {
      const apiErr = err as RoutingApiError;
      if (apiErr.issues && apiErr.issues.length > 0) {
        setServerErrors(apiErr.issues);
      } else {
        setServerErrors([{ path: '<server>', message: apiErr.message || 'Failed to save configuration.' }]);
      }
      onNotify?.(apiErr.message || 'Failed to save model routing configuration.', 'error');
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = () => {
    if (!savedConfig) return;
    setDraftConfig(structuredClone(savedConfig));
    setServerErrors([]);
    setPendingProfileSwitch(null);
    if (!savedConfig.profiles[activeProfile]) {
      setActiveProfile(savedConfig.defaultProfile);
    }
  };

  const handleSelectProfile = (nextProfile: string) => {
    if (nextProfile === activeProfile) return;
    if (isDirty) {
      setPendingProfileSwitch(nextProfile);
      return;
    }
    setActiveProfile(nextProfile);
  };

  const handleDuplicateProfile = () => {
    if (!draftConfig) return;
    const source = draftConfig.profiles[activeProfile];
    if (!source) return;
    let suffix = 1;
    let candidate = `${activeProfile}-copy`;
    while (draftConfig.profiles[candidate]) {
      suffix += 1;
      candidate = `${activeProfile}-copy-${suffix}`;
    }
    setDraftConfig({
      ...draftConfig,
      profiles: {
        ...draftConfig.profiles,
        [candidate]: structuredClone(source),
      },
    });
    setActiveProfile(candidate);
  };

  const handleRefreshModels = async () => {
    setIsRefreshingModels(true);
    try {
      const data = await apiClient.fetchRoutingConfig();
      setAvailableModels(data.availableModels);
      onNotify?.(`Loaded ${data.availableModels.length} available models.`, 'info');
    } catch (err: unknown) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to refresh models.', 'error');
    } finally {
      setIsRefreshingModels(false);
    }
  };

  if (loading) {
    return (
      <section className="view active" aria-label="Model Routing Settings">
        <div className="view-header">
          <div>
            <h2>Model Routing</h2>
            <p className="view-subtitle">Loading routing configuration and model catalog...</p>
          </div>
        </div>
      </section>
    );
  }

  if (loadError || !draftConfig) {
    return (
      <section className="view active" aria-label="Model Routing Settings">
        <div className="view-header">
          <div>
            <h2>Model Routing</h2>
            <p className="view-subtitle">Unable to load routing configuration.</p>
          </div>
        </div>
        <div className="routing-error-banner" role="alert">
          {loadError || 'Unknown error loading model routing configuration.'}
        </div>
        <button type="button" className="btn-secondary btn-sm" onClick={() => void loadInitial()}>
          Retry
        </button>
      </section>
    );
  }

  const profileObj = draftConfig.profiles[activeProfile] ?? draftConfig.profiles[draftConfig.defaultProfile];

  return (
    <section id="view-routing" className="view active" aria-label="Model Routing Settings">
      <div className="view-header">
        <div>
          <h2>Model Routing</h2>
          <p className="view-subtitle">
            Configure deterministic routing profiles, role model assignments, escalation chains, and resilience rules.
          </p>
        </div>
      </div>

      <ProfileToolbar
        profiles={Object.keys(draftConfig.profiles)}
        activeProfile={activeProfile}
        defaultProfile={draftConfig.defaultProfile}
        isDirty={isDirty}
        isValid={isValid}
        isSaving={isSaving}
        isRefreshingModels={isRefreshingModels}
        onSelectProfile={handleSelectProfile}
        onDuplicateProfile={handleDuplicateProfile}
        onRefreshModels={() => void handleRefreshModels()}
        onReset={handleReset}
        onSave={() => void handleSave()}
        onViewJson={() => setJsonModalOpen(true)}
      />

      {pendingProfileSwitch && (
        <div className="routing-confirm-bar" role="alertdialog" aria-label="Unsaved changes">
          <span>
            You have unsaved changes in <strong>{activeProfile}</strong>. Save or discard before switching to{' '}
            <strong>{pendingProfileSwitch}</strong>?
          </span>
          <div className="routing-confirm-actions">
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={!isValid || isSaving}
              onClick={async () => {
                const ok = await handleSave();
                if (ok) {
                  setActiveProfile(pendingProfileSwitch);
                  setPendingProfileSwitch(null);
                }
              }}
            >
              Save &amp; Switch
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => {
                handleReset();
                setActiveProfile(pendingProfileSwitch);
                setPendingProfileSwitch(null);
              }}
            >
              Discard &amp; Switch
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => setPendingProfileSwitch(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {allIssues.length > 0 && (
        <div className="routing-error-banner" role="alert" data-testid="validation-errors">
          <strong>Configuration Validation Errors</strong>
          <ul>
            {allIssues.map((issue, idx) => (
              <li key={`${issue.path}-${idx}`}>
                <code>{issue.path}</code>: {issue.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="routing-layout-grid">
        <div className="routing-main-col">
          <RoleRoutingTable
            profile={profileObj}
            availableModels={availableModels}
            onUpdateProfile={updateActiveProfile}
          />
          <GlobalRulesAccordion
            profile={profileObj}
            circuitBreaker={draftConfig.circuitBreaker}
            availableModels={availableModels}
            onUpdateProfile={updateActiveProfile}
            onUpdateCircuitBreaker={updateCircuitBreaker}
          />
        </div>

        <LiveSimulator
          activeProfile={activeProfile}
          draftConfig={draftConfig}
          isValid={isValid}
          onSimulate={apiClient.simulateRouting}
        />
      </div>

      <JsonConfigModal
        open={jsonModalOpen}
        config={draftConfig}
        onClose={() => setJsonModalOpen(false)}
      />
    </section>
  );
};
