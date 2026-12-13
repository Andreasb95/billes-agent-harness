import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { runSalesforceSddPipeline } from '../../core/sfSddOrchestrator';
import { AttachedContextFile, listSpecSessions, loadSpecSession } from '../../core/specStore';
import { createCopilotCliProvider } from '../../providers/copilotCliProvider';
import { getCurrentBranch, isGitRepo, listGitBranches } from '../../tools/gitTools';
import { listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { getUiHtml } from './uiHtml';
import { UiEvent, WebUiHostAdapter } from './webUiHostAdapter';

const execFileAsync = promisify(execFile);

export function getDefaultUiStatePath(): string {
  return path.join(os.homedir(), '.sf-sdd-harness', 'ui-state.json');
}

export async function loadLastWorkspaceRoot(stateFilePath = getDefaultUiStatePath()): Promise<string | undefined> {
  try {
    const raw = await fs.readFile(stateFilePath, 'utf-8');
    const parsed = JSON.parse(raw) as { lastWorkspaceRoot?: unknown };
    if (typeof parsed.lastWorkspaceRoot !== 'string' || !parsed.lastWorkspaceRoot.trim()) {
      return undefined;
    }
    const resolved = path.resolve(parsed.lastWorkspaceRoot);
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
  await fs.mkdir(path.dirname(stateFilePath), { recursive: true });
  await fs.writeFile(stateFilePath, JSON.stringify({ lastWorkspaceRoot: resolved }, null, 2), 'utf-8');
}

function openBrowserUrl(url: string): void {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/d', '/c', 'start', '', url], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

async function pickFolderNative(initialDir: string): Promise<string | undefined> {
  if (process.platform === 'win32') {
    const safeInit = initialDir.replace(/'/g, "''");
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      "$d.Description = 'Select your Salesforce DX project folder'",
      `$d.SelectedPath = '${safeInit}'`,
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }',
    ].join('; ');
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', psScript],
      { timeout: 120_000 }
    );
    return stdout.trim() || undefined;
  }

  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync(
      'osascript',
      ['-e', 'POSIX path of (choose folder with prompt "Select your Salesforce DX project folder")'],
      { timeout: 120_000 }
    );
    return stdout.trim() || undefined;
  }

  const { stdout } = await execFileAsync(
    'zenity',
    ['--file-selection', '--directory', '--title=Select Salesforce DX project folder'],
    { timeout: 120_000 }
  );
  return stdout.trim() || undefined;
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

async function buildWorkspaceContext(workspaceRoot: string) {
  const [orgs, gitRepo, specs, hasSfdxProject] = await Promise.all([
    listAuthenticatedOrgs(workspaceRoot).catch(() => []),
    isGitRepo(workspaceRoot).catch(() => false),
    listSpecSessions(workspaceRoot).catch(() => []),
    fs
      .access(path.join(workspaceRoot, 'sfdx-project.json'))
      .then(() => true)
      .catch(() => false),
  ]);

  const [branches, currentBranch] = gitRepo
    ? await Promise.all([
        listGitBranches(workspaceRoot).catch(() => []),
        getCurrentBranch(workspaceRoot).catch(() => undefined),
      ])
    : [[], undefined];

  return {
    workspaceRoot,
    isSalesforceProject: hasSfdxProject,
    orgs,
    branches,
    currentBranch,
    specs,
  };
}

export async function startWebUiServer(
  initialWorkspaceRoot: string,
  options?: {
    modelOverride?: string;
    openBrowser?: boolean;
    persistWorkspace?: boolean;
    stateFilePath?: string;
  }
): Promise<{ url: string; close: () => void }> {
  let currentWorkspaceRoot = path.resolve(initialWorkspaceRoot);
  const persistWorkspace = options?.persistWorkspace !== false;
  const stateFilePath = options?.stateFilePath ?? getDefaultUiStatePath();
  const sseClients = new Set<http.ServerResponse>();
  let activeAdapter: WebUiHostAdapter | undefined;
  let isRunning = false;

  const broadcast = (event: UiEvent | Record<string, unknown>) => {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of sseClients) {
      res.write(payload);
    }
  };

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;

    try {
      if (req.method === 'GET' && urlPath === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(getUiHtml('http'));
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/context') {
        const ctx = await buildWorkspaceContext(currentWorkspaceRoot);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(ctx));
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/workspace') {
        if (isRunning) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Cannot switch project while a pipeline is running.' }));
          return;
        }
        const body = await readJsonBody(req);
        const requestedPath = String(body.workspaceRoot ?? '').trim();
        if (!requestedPath) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'workspaceRoot is required.' }));
          return;
        }
        const resolved = path.resolve(requestedPath);
        const stat = await fs.stat(resolved).catch(() => undefined);
        if (!stat || !stat.isDirectory()) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Directory not found: "${resolved}"` }));
          return;
        }

        currentWorkspaceRoot = resolved;
        if (persistWorkspace) {
          await saveLastWorkspaceRoot(currentWorkspaceRoot, stateFilePath).catch(() => {});
        }
        const ctx = await buildWorkspaceContext(currentWorkspaceRoot);
        broadcast({ type: 'context', ...ctx });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(ctx));
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/browse-folder') {
        if (isRunning) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Cannot switch project while a pipeline is running.' }));
          return;
        }
        const picked = await pickFolderNative(currentWorkspaceRoot).catch(() => undefined);
        if (!picked) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ cancelled: true }));
          return;
        }
        currentWorkspaceRoot = path.resolve(picked);
        if (persistWorkspace) {
          await saveLastWorkspaceRoot(currentWorkspaceRoot, stateFilePath).catch(() => {});
        }
        const ctx = await buildWorkspaceContext(currentWorkspaceRoot);
        broadcast({ type: 'context', ...ctx });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ cancelled: false, ...ctx }));
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/specs') {
        const specs = await listSpecSessions(currentWorkspaceRoot).catch(() => []);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ specs }));
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/spec') {
        const specId = parsedUrl.searchParams.get('id') ?? '';
        const spec = await loadSpecSession(currentWorkspaceRoot, specId);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ spec }));
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write('\n');
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/start') {
        if (isRunning) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Pipeline is already running.' }));
          return;
        }

        const body = await readJsonBody(req);
        const resumeSpecId =
          typeof body.resumeSpecId === 'string' && body.resumeSpecId.trim() ? body.resumeSpecId.trim() : undefined;
        const featureRequest = String(body.featureRequest ?? '').trim();
        if (!featureRequest && !resumeSpecId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'featureRequest or resumeSpecId is required.' }));
          return;
        }

        const attachedFiles: AttachedContextFile[] = Array.isArray(body.attachedFiles)
          ? body.attachedFiles
              .filter(
                (f): f is { name: string; content: string } =>
                  Boolean(f && typeof f === 'object' && typeof (f as any).name === 'string' && typeof (f as any).content === 'string')
              )
              .map((f) => ({ name: f.name, content: f.content }))
          : [];

        const devOrg = typeof body.devOrg === 'string' && body.devOrg.trim() ? body.devOrg.trim() : undefined;
        const baseBranch =
          typeof body.baseBranch === 'string' && body.baseBranch.trim() ? body.baseBranch.trim() : undefined;

        isRunning = true;
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ started: true }));

        const provider = createCopilotCliProvider({ modelOverride: options?.modelOverride });
        activeAdapter = new WebUiHostAdapter(currentWorkspaceRoot, devOrg, baseBranch, broadcast, provider);

        broadcast({ type: 'run_started', featureRequest: featureRequest || `Resuming ${resumeSpecId}`, resumeSpecId });
        runSalesforceSddPipeline(featureRequest, activeAdapter, {
          attachedFiles: attachedFiles.length > 0 ? attachedFiles : undefined,
          resumeSpecId,
        })
          .then(() => broadcast({ type: 'run_finished', success: true }))
          .catch((err: unknown) =>
            broadcast({
              type: 'run_finished',
              success: false,
              error: err instanceof Error ? err.message : String(err),
            })
          )
          .finally(async () => {
            isRunning = false;
            activeAdapter = undefined;
            await provider.dispose();
            const specs = await listSpecSessions(currentWorkspaceRoot).catch(() => []);
            broadcast({ type: 'specs_updated', specs });
          });
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/gate') {
        const body = await readJsonBody(req);
        const gateId = String(body.gateId ?? '');
        const resolved = activeAdapter?.resolveGate(gateId, body.value) ?? false;
        res.writeHead(resolved ? 200 : 404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ resolved }));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    } catch (err: unknown) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 3000;
  const url = `http://127.0.0.1:${port}`;

  if (options?.openBrowser !== false) {
    openBrowserUrl(url);
  }

  return {
    url,
    close: () => {
      activeAdapter?.cancelAllGates();
      for (const client of sseClients) client.end();
      sseClients.clear();
      server.close();
    },
  };
}
