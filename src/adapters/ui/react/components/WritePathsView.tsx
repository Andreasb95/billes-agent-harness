import React, { useEffect, useState } from 'react';
import { Folder, GitCommitHorizontal, Plus, Save, Sparkles, X } from 'lucide-react';
import { HarnessConfig } from '../types';

interface WritePathsViewProps {
  qualityConfig?: HarnessConfig;
  onSaveWritePaths: (readwritePaths: string[]) => Promise<void>;
}

export const WritePathsView: React.FC<WritePathsViewProps> = ({ qualityConfig, onSaveWritePaths }) => {
  const sb = qualityConfig?.sandbox;
  const [readwritePaths, setReadwritePaths] = useState<string[]>(sb?.readwritePaths || []);
  const [newPathInput, setNewPathInput] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!sb) {
      return;
    }
    setReadwritePaths(sb.readwritePaths || []);
  }, [sb]);

  const parseCsv = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);

  const addItems = (raw: string) => {
    const incoming = parseCsv(raw);
    if (incoming.length === 0) {
      return;
    }
    setReadwritePaths((prev) => {
      const next = [...prev];
      for (const item of incoming) {
        if (!next.includes(item)) next.push(item);
      }
      return next;
    });
    setNewPathInput('');
  };

  const addPreset = (items: string[]) => {
    setReadwritePaths((prev) => {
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
      await onSaveWritePaths(readwritePaths);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section id="view-writepaths" className="view-section active">
      <div className="run-telemetry-strip" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <div className="telemetry-metric">
          <span className="telemetry-label">Allowed Paths</span>
          <span className="telemetry-value">{readwritePaths.length}</span>
        </div>
        <div className="telemetry-metric">
          <span className="telemetry-label">Sandbox Mode</span>
          <span className="telemetry-value">{sb?.mode === 'docker' ? 'Docker' : sb?.mode === 'copilot' ? 'Copilot' : 'Host'}</span>
        </div>
        <div className="telemetry-metric">
          <span className="telemetry-label">Policy Config</span>
          <span className="telemetry-value mono" style={{ fontSize: '0.86rem' }}>.harness/allowed-paths.json</span>
        </div>
      </div>

      <div className="card">
        <div className="card-header-row" style={{ marginBottom: 6 }}>
          <div className="launcher-header" style={{ marginBottom: 0 }}>
            <h2>Allowed Paths</h2>
            <p>
              Manage extra filesystem paths beyond the working directory for Copilot OS Sandbox and extra <code>:rw</code> mounts in Docker Container mode.
            </p>
          </div>
          <span className="pill btn-with-icon" title="Saved to .harness/allowed-paths.json in your project for Git">
            <GitCommitHorizontal size={12} strokeWidth={2} aria-hidden="true" />
            <span>.harness/allowed-paths.json</span>
          </span>
        </div>

        <div className="sandbox-list-card" style={{ marginTop: 16 }}>
          <div className="sandbox-list-header">
            <div className="btn-with-icon">
              <Folder size={15} strokeWidth={2} aria-hidden="true" />
              <strong>Allowed Paths ({readwritePaths.length})</strong>
            </div>
            {readwritePaths.length > 0 && (
              <button
                type="button"
                className="btn-secondary btn-xs"
                onClick={() => setReadwritePaths([])}
              >
                Clear all
              </button>
            )}
          </div>
          <p className="sandbox-list-hint">
            Add relative or absolute paths (comma-separated supported). Press Enter or click Add.
          </p>

          <div className="sandbox-add-row">
            <input
              id="sbCopilotWritePaths"
              type="text"
              placeholder="e.g. ./force-app, ./specs, ./manifest"
              value={newPathInput}
              onChange={(e) => setNewPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addItems(newPathInput);
                }
              }}
            />
            <button
              type="button"
              className="btn-secondary btn-sm btn-with-icon"
              disabled={!newPathInput.trim()}
              onClick={() => addItems(newPathInput)}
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
              onClick={() => addPreset(['./force-app', './manifest'])}
            >
              + SFDX Source
            </button>
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={() => addPreset(['./specs'])}
            >
              + Specs
            </button>
          </div>

          {readwritePaths.length === 0 ? (
            <div className="sandbox-empty-list">No extra allowed paths configured.</div>
          ) : (
            <div className="sandbox-chip-list">
              {readwritePaths.map((p) => (
                <span key={p} className="sandbox-chip">
                  <Folder size={12} strokeWidth={2} aria-hidden="true" />
                  <code>{p}</code>
                  <button
                    type="button"
                    className="sandbox-chip-remove"
                    aria-label={`Remove ${p}`}
                    title={`Remove ${p}`}
                    onClick={() => setReadwritePaths((prev) => prev.filter((item) => item !== p))}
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
            id="saveWritePathsBtn"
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
