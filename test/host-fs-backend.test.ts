import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHostFileBackend } from '../src/core/fileBackend';
import { createScopedTools } from '../src/tools/scopedFileTools';
import type { HostApi } from '../src/adapters/rust/hostApi';

function fakeHost(files: Record<string, string>) {
  const calls: string[] = [];
  const api = {
    readFile: async (p: string) => {
      calls.push(`read:${p}`);
      if (!(p in files)) throw new Error('not found');
      return { content: files[p], dirty: true };
    },
    writeFile: async (p: string, c: string) => {
      calls.push(`write:${p}`);
      files[p] = c;
      return { ok: true };
    },
  } as unknown as HostApi;
  return { api, calls, files };
}

test('host file backend routes workspace files through the IDE and keeps .harness on disk', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hostfs-'));
  const host = fakeHost({ 'src/a.txt': 'unsaved buffer' });
  const backend = createHostFileBackend(host.api, root);

  assert.equal(await backend.readFile(path.join(root, 'src', 'a.txt')), 'unsaved buffer');
  await backend.writeFile(path.join(root, 'src', 'b.txt'), 'new');
  assert.equal(host.files['src/b.txt'], 'new');

  await fs.mkdir(path.join(root, '.harness'), { recursive: true });
  await backend.writeFile(path.join(root, '.harness', 'x.txt'), 'local');
  assert.equal(await fs.readFile(path.join(root, '.harness', 'x.txt'), 'utf-8'), 'local');
  assert.deepEqual(host.calls, ['read:src/a.txt', 'write:src/b.txt']);
});

test('write_project_file tool uses the injected file backend', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hostfs-tool-'));
  const host = fakeHost({});
  const tools = createScopedTools(root, ['src/new.txt'], undefined, {
    fileBackend: createHostFileBackend(host.api, root),
  });
  const write = tools.find((t) => t.name === 'write_project_file')!;
  await write.execute({ filePath: 'src/new.txt', content: 'hello' });
  assert.equal(host.files['src/new.txt'], 'hello');
});

test('run_workspace_command asks permission and runs through the command host', async () => {
  const { createWorkspaceCommandTool } = await import('../src/tools/workspaceCommandTool');
  const seen: string[] = [];
  let grant = true;
  const tool = createWorkspaceCommandTool('/ws', undefined, undefined, {
    requestPermission: async (a, d) => { seen.push('perm:' + a + ':' + d); return grant; },
    run: async (_cwd, c, a) => { seen.push('run:' + c + ' ' + a.join(' ')); return { exitCode: 0, stdout: 'ok', stderr: '' }; },
  });
  const ok = (await tool.execute({ command: 'npm', args: ['test'] })) as any;
  assert.equal(ok.passed, true);
  assert.deepEqual(seen, ['perm:run_command:npm test', 'run:npm test']);
  grant = false;
  const denied = (await tool.execute({ command: 'npm', args: ['test'] })) as any;
  assert.equal(denied.passed, false);
  assert.equal(seen.length, 3);
  const blocked = (await tool.execute({ command: 'curl', args: ['x'] })) as any;
  assert.equal(blocked.passed, false);
  assert.equal(seen.length, 3, 'allowlist still applies before the IDE is asked');
});
