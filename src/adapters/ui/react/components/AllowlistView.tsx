import React, { useEffect, useState } from 'react';
import { GitCommitHorizontal, Globe, Plus, Save, Sparkles, X } from 'lucide-react';
import { HarnessConfig } from '../types';

interface AllowlistViewProps {
  qualityConfig?: HarnessConfig;
  onSaveAllowedHosts: (allowedHosts: string[]) => Promise<void>;
}

export const AllowlistView: React.FC<AllowlistViewProps> = ({ qualityConfig, onSaveAllowedHosts }) => {
  const sb = qualityConfig?.sandbox;
  const [allowedHosts, setAllowedHosts] = useState<string[]>(sb?.allowedHosts || []);
  const [newHostInput, setNewHostInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!sb) {
      return;
    }
    setAllowedHosts(sb.allowedHosts || []);
  }, [sb]);

  const parseCsv = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);

  const addItems = (raw: string) => {
    const incoming = parseCsv(raw);
    if (incoming.length === 0) {
      return;
    }
    setAllowedHosts((prev) => {
      const next = [...prev];
      for (const item of incoming) {
        if (!next.includes(item)) next.push(item);
      }
      return next;
    });
    setNewHostInput('');
  };

  const addPreset = (items: string[]) => {
    setAllowedHosts((prev) => {
      const next = [...prev];
      for (const item of items) {
        if (!next.includes(item)) next.push(item);
      }
      return next;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveAllowedHosts(allowedHosts);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section id="view-allowlist" className="view-section active">
      <div className="run-telemetry-strip" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <div className="telemetry-metric">
          <span className="telemetry-label">Allowed Hosts</span>
          <span className="telemetry-value">{allowedHosts.length}</span>
        </div>
        <div className="telemetry-metric">
          <span className="telemetry-label">Sandbox Mode</span>
          <span className="telemetry-value">{sb?.mode === 'docker' ? 'Docker' : sb?.mode === 'copilot' ? 'Copilot' : 'Host'}</span>
        </div>
        <div className="telemetry-metric">
          <span className="telemetry-label">Policy Config</span>
          <span className="telemetry-value mono" style={{ fontSize: '0.86rem' }}>.harness/allowed-hosts.json</span>
        </div>
      </div>

      <div className="card">
        <div className="card-header-row" style={{ marginBottom: 6 }}>
          <div className="launcher-header" style={{ marginBottom: 0 }}>
            <h2>Allowed Hosts</h2>
            <p>
              Manage outbound network domains permitted for Copilot OS Sandbox. (Docker uses its own Container Network setting.)
            </p>
          </div>
          <span className="pill btn-with-icon" title="Saved to .harness/allowed-hosts.json in your project for Git">
            <GitCommitHorizontal size={12} strokeWidth={2} aria-hidden="true" />
            <span>.harness/allowed-hosts.json</span>
          </span>
        </div>

        <div className="sandbox-list-card" style={{ marginTop: 16 }}>
          <div className="sandbox-list-header">
            <div className="btn-with-icon">
              <Globe size={15} strokeWidth={2} aria-hidden="true" />
              <strong>Allowed Hosts ({allowedHosts.length})</strong>
            </div>
            {allowedHosts.length > 0 && (
              <button
                type="button"
                className="btn-secondary btn-xs"
                onClick={() => setAllowedHosts([])}
              >
                Clear all
              </button>
            )}
          </div>
          <p className="sandbox-list-hint">
            Outbound domains sandboxed tools may access. Empty = default sandbox network policy.
          </p>

          <div className="sandbox-add-row">
            <input
              id="sbCopilotNetDomains"
              type="text"
              placeholder="e.g. login.salesforce.com, *.salesforce.com"
              value={newHostInput}
              onChange={(e) => setNewHostInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addItems(newHostInput);
                }
              }}
            />
            <button
              type="button"
              className="btn-secondary btn-sm btn-with-icon"
              disabled={!newHostInput.trim()}
              onClick={() => addItems(newHostInput)}
            >
              <Plus size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>Add</span>
            </button>
          </div>

          <div className="sandbox-preset-bar">
            <span className="sandbox-preset-label btn-with-icon">
              <Sparkles size={12} strokeWidth={2} aria-hidden="true" />
              <span>Presets:</span>
            </span>
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={() =>
                addPreset([
                  'login.salesforce.com',
                  'test.salesforce.com',
                  '*.salesforce.com',
                  '*.my.salesforce.com',
                ])
              }
            >
              + Salesforce Orgs
            </button>
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={() => addPreset(['github.com', 'api.github.com'])}
            >
              + GitHub
            </button>
          </div>

          {allowedHosts.length === 0 ? (
            <div className="sandbox-empty-list">No custom allowed hosts configured.</div>
          ) : (
            <div className="sandbox-chip-list">
              {allowedHosts.map((host) => (
                <span key={host} className="sandbox-chip">
                  <Globe size={12} strokeWidth={2} aria-hidden="true" />
                  <code>{host}</code>
                  <button
                    type="button"
                    className="sandbox-chip-remove"
                    aria-label={`Remove ${host}`}
                    title={`Remove ${host}`}
                    onClick={() => setAllowedHosts((prev) => prev.filter((h) => h !== host))}
                  >
                    <X size={12} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="actions" style={{ marginTop: 18 }}>
          <button
            id="saveAllowlistBtn"
            className="btn-primary btn-with-icon"
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            <Save size={15} strokeWidth={2} aria-hidden="true" />
            <span>{saving ? 'Saving...' : 'Save'}</span>
          </button>
        </div>
      </div>
    </section>
  );
};
