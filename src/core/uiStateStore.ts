import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getHarnessUserHomeDir } from './harnessPaths';

export type UiTheme = 'light' | 'dark' | 'cyberpunk';

export interface UiState {
  lastWorkspaceRoot?: string;
  theme?: UiTheme;
}

export function getDefaultUiStatePath(): string {
  return path.join(getHarnessUserHomeDir(), 'ui-state.json');
}

export async function loadUiState(stateFilePath = getDefaultUiStatePath()): Promise<UiState> {
  try {
    const raw = await fs.readFile(stateFilePath, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const state: UiState = {};
    if (typeof parsed.lastWorkspaceRoot === 'string' && parsed.lastWorkspaceRoot.trim()) {
      state.lastWorkspaceRoot = parsed.lastWorkspaceRoot;
    }
    if (parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'cyberpunk') {
      state.theme = parsed.theme;
    }
    return state;
  } catch {
    return {};
  }
}

export async function saveUiState(
  patch: Partial<UiState>,
  stateFilePath = getDefaultUiStatePath()
): Promise<UiState> {
  const existing = await loadUiState(stateFilePath);
  const next: UiState = { ...existing, ...patch };
  await fs.mkdir(path.dirname(stateFilePath), { recursive: true });
  await fs.writeFile(stateFilePath, JSON.stringify(next, null, 2), 'utf-8');
  return next;
}

export async function loadLastWorkspaceRoot(stateFilePath = getDefaultUiStatePath()): Promise<string | undefined> {
  try {
    const state = await loadUiState(stateFilePath);
    if (!state.lastWorkspaceRoot) {
      return undefined;
    }
    const resolved = path.resolve(state.lastWorkspaceRoot);
    const stat = await fs.stat(resolved).catch(() => undefined);
    return stat?.isDirectory() ? resolved : undefined;
  } catch {
    return undefined;
  }
}

export async function saveLastWorkspaceRoot(
  workspaceRoot: string,
  stateFilePath = getDefaultUiStatePath()
): Promise<void> {
  const resolved = path.resolve(workspaceRoot);
  await saveUiState({ lastWorkspaceRoot: resolved }, stateFilePath);
}

export async function loadSavedTheme(stateFilePath = getDefaultUiStatePath()): Promise<UiTheme | undefined> {
  const state = await loadUiState(stateFilePath);
  return state.theme;
}

export async function saveSavedTheme(
  theme: UiTheme,
  stateFilePath = getDefaultUiStatePath()
): Promise<void> {
  await saveUiState({ theme }, stateFilePath);
}
