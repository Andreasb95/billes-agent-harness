import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { HostApi } from '../adapters/rust/hostApi';

/**
 * Abstraction over file IO for agent tools. Default = local disk.
 * When an IDE host is connected (Bridge + `useHostFs`), reads/writes go through the Host API so
 * the agent sees unsaved editor buffers and the IDE controls the write (undo, dirty state).
 */
export interface FileBackend {
  readFile(fullPath: string): Promise<string>;
  writeFile(fullPath: string, content: string): Promise<void>;
}

export const diskFileBackend: FileBackend = {
  readFile: (fullPath) => fs.readFile(fullPath, 'utf-8'),
  writeFile: (fullPath, content) => fs.writeFile(fullPath, content, 'utf-8'),
};

/**
 * Routes files inside `hostWorkspaceRoot` through the IDE. Files outside it, and anything under
 * `.harness/` (worktrees, scratch, specs), stay on local disk: the IDE does not own those.
 */
export function createHostFileBackend(hostApi: HostApi, hostWorkspaceRoot: string): FileBackend {
  const root = path.resolve(hostWorkspaceRoot);
  const hostRel = (fullPath: string): string | null => {
    const rel = path.relative(root, path.resolve(fullPath));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return null;
    }
    const norm = rel.split(path.sep).join('/');
    if (norm === '.harness' || norm.startsWith('.harness/') || norm === '.git' || norm.startsWith('.git/')) {
      return null;
    }
    return norm;
  };
  return {
    async readFile(fullPath) {
      const rel = hostRel(fullPath);
      if (rel === null) {
        return diskFileBackend.readFile(fullPath);
      }
      try {
        const res = await hostApi.readFile(rel);
        if (typeof res?.content !== 'string') {
          throw new Error('host returned no content');
        }
        return res.content;
      } catch (err) {
        // Preserve ENOENT semantics callers rely on (existence checks).
        const local = await diskFileBackend.readFile(fullPath).catch(() => undefined);
        if (local !== undefined) {
          return local;
        }
        throw err;
      }
    },
    async writeFile(fullPath, content) {
      const rel = hostRel(fullPath);
      if (rel === null) {
        return diskFileBackend.writeFile(fullPath, content);
      }
      const res = await hostApi.writeFile(rel, content);
      if (res && res.ok === false) {
        throw new Error(`IDE host refused to write ${rel}`);
      }
    },
  };
}

/** Command execution through the IDE terminal, with a permission prompt per command. */
export function createHostCommandHost(hostApi: HostApi, hostWorkspaceRoot: string): import('../tools/workspaceCommandTool').CommandHost {
  const root = path.resolve(hostWorkspaceRoot);
  return {
    requestPermission: async (action, detail) => (await hostApi.requestPermission(action, detail)).granted === true,
    run: async (cwd, command, args, timeoutMs) => {
      const rel = path.relative(root, cwd).split(path.sep).join('/');
      const line = [command, ...args].join(' ');
      return hostApi.runTerminal(line, rel && !rel.startsWith('..') ? rel : undefined, timeoutMs);
    },
  };
}
