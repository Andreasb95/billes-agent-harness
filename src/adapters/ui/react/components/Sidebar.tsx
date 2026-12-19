import React from 'react';
import { NavKey } from '../types';

interface SidebarProps {
  activeNav: NavKey;
  theme: 'light' | 'dark';
  sidebarCollapsed: boolean;
  sandboxMode: 'copilot' | 'docker' | 'none';
  activeProvider: string;
  historyCount: number;
  newImprovementsCount: number;
  isRunning: boolean;
  liveStatus: string;
  onNavigate: (nav: NavKey) => void;
  onNewFlow: () => void;
  onToggleCollapse: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  activeNav,
  theme,
  sidebarCollapsed,
  sandboxMode,
  historyCount,
  newImprovementsCount,
  isRunning,
  liveStatus,
  onNavigate,
  onNewFlow,
  onToggleCollapse,
  onToggleTheme,
  onOpenSettings,
}) => {
  const sandboxLabel = sandboxMode === 'docker' ? 'Docker' : sandboxMode === 'none' ? 'Host' : 'Copilot';

  return (
    <aside className="sidebar" id="appSidebar" aria-label="Primary Navigation">
      <div className="sidebar-top">
        <div className="sidebar-brand-row">
          <div className="sidebar-brand">
            <div className="brand-logo" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2L2 7l10 5 10-5-10-5z" />
                <path d="M2 17l10 5 10-5" />
                <path d="M2 12l10 5 10-5" />
              </svg>
            </div>
            <div className="brand-text">
              <span className="brand-name">Billes Agent Harness</span>
              <span className="brand-sub">Multi-Agent Salesforce</span>
            </div>
          </div>
          <button
            id="collapseSidebarBtn"
            className="icon-btn sidebar-collapse-btn"
            type="button"
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={onToggleCollapse}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect width="18" height="18" x="3" y="3" rx="2" />
              <path d="M9 3v18" />
            </svg>
          </button>
        </div>

        <button id="newFlowNavBtn" className="btn-new-flow" type="button" title="Start a new flow" onClick={onNewFlow}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 5v14" />
            <path d="M5 12h14" />
          </svg>
          <span className="btn-new-flow-label">New Flow</span>
        </button>
      </div>

      <nav className="sidebar-nav">
        <div className="nav-group">
          <div className="nav-group-label">Workflow</div>
          <button type="button" className={`nav-item${activeNav === 'launcher' ? ' active' : ''}`} data-nav="launcher" title="Start Flow" onClick={() => onNavigate('launcher')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" /></svg>
            <span className="nav-label">Start Flow</span>
          </button>
          <button type="button" className={`nav-item${activeNav === 'run' ? ' active' : ''}`} data-nav="run" title="Active Run" onClick={() => onNavigate('run')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><polyline points="4 17 10 11 4 5" /><line x1="12" x2="20" y1="19" y2="19" /></svg>
            <span className="nav-label">Active Run</span>
          </button>
          <button type="button" className={`nav-item${activeNav === 'history' ? ' active' : ''}`} data-nav="history" title="Spec History" onClick={() => onNavigate('history')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l4 2" /></svg>
            <span className="nav-label">Spec History</span>
            <span id="navCountSpecs" className="nav-badge">{historyCount}</span>
          </button>
        </div>

        <div className="nav-group">
          <div className="nav-group-label">Quality &amp; Learning</div>
          <button type="button" className={`nav-item${activeNav === 'improvements' ? ' active' : ''}`} data-nav="improvements" title="Improvements" onClick={() => onNavigate('improvements')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a7 7 0 0 0-7 7c0 2.38 1.19 4.47 3 5.74V17a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-2.26c1.81-1.27 3-3.36 3-5.74a7 7 0 0 0-7-7z" /><line x1="9" x2="15" y1="21" y2="21" /></svg>
            <span className="nav-label">Improvements</span>
            <span id="navCountImprovements" className={`nav-badge${newImprovementsCount === 0 ? ' hidden' : ''}`}>
              {newImprovementsCount}
            </span>
          </button>
          <button type="button" className={`nav-item${activeNav === 'evals' ? ' active' : ''}`} data-nav="evals" title="Evals &amp; Benchmarks" onClick={() => onNavigate('evals')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><line x1="18" x2="18" y1="20" y2="10" /><line x1="12" x2="12" y1="20" y2="4" /><line x1="6" x2="6" y1="20" y2="14" /></svg>
            <span className="nav-label">Evals &amp; Benchmarks</span>
          </button>
        </div>

        <div className="nav-group">
          <div className="nav-group-label">Configuration</div>
          <button type="button" className={`nav-item${activeNav === 'sandbox' ? ' active' : ''}`} data-nav="sandbox" title="Sandboxes" onClick={() => onNavigate('sandbox')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" x2="12" y1="22.08" y2="12" /></svg>
            <span className="nav-label">Sandboxes</span>
            <span id="navSandboxModeBadge" className="nav-badge">{sandboxLabel}</span>
          </button>
        </div>
      </nav>

      <div className="sidebar-footer">
        <div className="sidebar-status-row" title="System status">
          <span id="sidebarStatusDot" className={`dot${isRunning ? ' active' : ''}`}></span>
          <span className="sidebar-footer-text" id="sidebarSystemStatus">
            {isRunning ? liveStatus || 'Running...' : 'System Ready'}
          </span>
        </div>
        <button id="settingsBtn" className="sidebar-footer-btn" type="button" title="Settings" onClick={onOpenSettings}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
          <span className="sidebar-footer-text">Settings</span>
        </button>
        <button
          id="themeToggleBtn"
          className="sidebar-footer-btn"
          type="button"
          title="Toggle Light/Dark theme"
          aria-label="Toggle Light/Dark theme"
          onClick={onToggleTheme}
        >
          {theme === 'light' ? (
            <svg id="themeIconMoon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></svg>
          ) : (
            <svg id="themeIconSun" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" /></svg>
          )}
          <span className="sidebar-footer-text" id="themeToggleLabel">{theme === 'light' ? 'Dark Mode' : 'Light Mode'}</span>
        </button>
      </div>
    </aside>
  );
});
