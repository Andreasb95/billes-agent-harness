import React, { useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Award,
  Box,
  Factory,
  Folder,
  Globe,
  History,
  Lightbulb,
  Moon,
  PanelLeft,
  Plug,
  Plus,
  Route,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Zap,
} from 'lucide-react';
import { NavKey, SpecSummary } from '../types';

export interface CommandItem {
  id: string;
  group: 'Navigation' | 'Actions' | 'Recent Specs';
  label: string;
  hint?: string;
  icon: React.ReactNode;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: 'light' | 'dark' | 'cyberpunk';
  specs: SpecSummary[];
  onNavigate: (nav: NavKey | 'evals') => void;
  onNewFlow: () => void;
  onOpenSettings: () => void;
  onToggleTheme: () => void;
  onToggleSidebar: () => void;
  onToggleAiChat?: () => void;
  onViewSpec: (id: string) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onOpenChange,
  theme,
  specs,
  onNavigate,
  onNewFlow,
  onOpenSettings,
  onToggleTheme,
  onToggleSidebar,
  onToggleAiChat,
  onViewSpec,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  const allItems = useMemo<CommandItem[]>(() => {
    const navItems: CommandItem[] = [
      { id: 'nav-launcher', group: 'Navigation', label: 'Start Flow', hint: 'Launcher', icon: <Zap size={15} />, onSelect: () => onNavigate('launcher') },
      { id: 'nav-factory', group: 'Navigation', label: 'Factory Queue', hint: 'Autonomous queue', icon: <Factory size={15} />, onSelect: () => onNavigate('factory') },
      { id: 'nav-run', group: 'Navigation', label: 'Active Run', hint: 'Live monitor', icon: <Terminal size={15} />, onSelect: () => onNavigate('run') },
      { id: 'nav-history', group: 'Navigation', label: 'Spec History', hint: `${specs.filter((s) => (s.flowMode || 'sdd') === 'sdd').length} specs`, icon: <History size={15} />, onSelect: () => onNavigate('history') },
      { id: 'nav-history-design', group: 'Navigation', label: 'Architect History', hint: `${specs.filter((s) => s.flowMode === 'system-design').length} sessions`, icon: <History size={15} />, onSelect: () => onNavigate('history-design') },
      { id: 'nav-history-proto', group: 'Navigation', label: 'Prototype History', hint: `${specs.filter((s) => s.flowMode === 'build-on-the-go').length} prototypes`, icon: <History size={15} />, onSelect: () => onNavigate('history-prototype') },
      { id: 'nav-improvements', group: 'Navigation', label: 'Improvements', icon: <Lightbulb size={15} />, onSelect: () => onNavigate('improvements') },
      { id: 'nav-evals', group: 'Navigation', label: 'Evals', hint: 'Benchmarks', icon: <Award size={15} />, onSelect: () => onNavigate('evals') },
      { id: 'nav-routing', group: 'Navigation', label: 'Model Routing', hint: 'Tier & role models', icon: <Route size={15} />, onSelect: () => onNavigate('routing') },
      { id: 'nav-mcp', group: 'Navigation', label: 'MCP Servers', hint: 'Tool servers', icon: <Plug size={15} />, onSelect: () => onNavigate('mcp') },
      { id: 'nav-sandbox', group: 'Navigation', label: 'Sandboxes', icon: <Box size={15} />, onSelect: () => onNavigate('sandbox') },
      { id: 'nav-allowlist', group: 'Navigation', label: 'Allowed Hosts', hint: '.harness/allowed-hosts.json', icon: <Globe size={15} />, onSelect: () => onNavigate('allowlist') },
      { id: 'nav-writepaths', group: 'Navigation', label: 'Allowed Paths', hint: '.harness/allowed-paths.json', icon: <Folder size={15} />, onSelect: () => onNavigate('writepaths') },
    ];

    const themeIcon = theme === 'dark' ? <Moon size={15} /> : theme === 'cyberpunk' ? <Zap size={15} /> : <Sun size={15} />;
    const nextThemeLabel = theme === 'dark' ? 'Aurora' : theme === 'cyberpunk' ? 'Light' : 'Dark';

    const actionItems: CommandItem[] = [
      { id: 'act-new', group: 'Actions', label: 'Start New Flow', icon: <Plus size={15} />, onSelect: onNewFlow },
      { id: 'act-settings', group: 'Actions', label: 'Open Harness Settings', icon: <Settings size={15} />, onSelect: onOpenSettings },
      { id: 'act-theme', group: 'Actions', label: `Switch Theme to ${nextThemeLabel}`, icon: themeIcon, onSelect: onToggleTheme },
      ...(onToggleAiChat
        ? [{ id: 'act-aichat', group: 'Actions' as const, label: 'Toggle AI Chat', hint: 'Ctrl+/', icon: <Sparkles size={15} />, onSelect: onToggleAiChat }]
        : []),
      { id: 'act-sidebar', group: 'Actions', label: 'Toggle Sidebar', hint: 'Ctrl+B', icon: <PanelLeft size={15} />, onSelect: onToggleSidebar },
    ];

    const specItems: CommandItem[] = specs.slice(0, 8).map((s) => ({
      id: `spec-${s.id}`,
      group: 'Recent Specs',
      label: s.featureTitle || s.id,
      hint: s.status,
      icon: <History size={15} />,
      onSelect: () => onViewSpec(s.id),
    }));

    return [...navItems, ...actionItems, ...specItems];
  }, [specs, theme, onNavigate, onNewFlow, onOpenSettings, onToggleTheme, onToggleAiChat, onToggleSidebar, onViewSpec]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return allItems;
    }
    return allItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.hint || '').toLowerCase().includes(q)
    );
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const runItem = (item: CommandItem | undefined) => {
    if (!item) {
      return;
    }
    onOpenChange(false);
    item.onSelect();
  };

  const groups = useMemo(() => {
    const map = new Map<CommandItem['group'], CommandItem[]>();
    for (const item of filtered) {
      const list = map.get(item.group) || [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="imp-radix-overlay" />
        <Dialog.Content className="cmdk-dialog" aria-describedby={undefined}>
          <Dialog.Title className="sr-only">Command Palette</Dialog.Title>
          <div className="cmdk-input-row">
            <Search size={16} strokeWidth={2} className="cmdk-search-icon" aria-hidden="true" />
            <input
              autoFocus
              type="text"
              className="cmdk-input"
              placeholder="Jump to view, action, or spec..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveIndex((i) => (filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  runItem(filtered[activeIndex]);
                }
              }}
            />
            <kbd className="cmdk-kbd">Esc</kbd>
          </div>

          <div className="cmdk-list">
            {filtered.length === 0 ? (
              <div className="cmdk-empty">No matching commands or specs.</div>
            ) : (
              groups.map(([groupName, items]) => (
                <div key={groupName} className="cmdk-group">
                  <div className="cmdk-group-label">{groupName}</div>
                  {items.map((item) => {
                    const idx = filtered.indexOf(item);
                    const isActive = idx === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`cmdk-item${isActive ? ' active' : ''}`}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => runItem(item)}
                      >
                        <span className="cmdk-item-left">
                          <span className="cmdk-item-icon">{item.icon}</span>
                          <span>{item.label}</span>
                        </span>
                        {item.hint && <span className="cmdk-item-hint">{item.hint}</span>}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
