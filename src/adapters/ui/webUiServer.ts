import { execFile } from 'node:child_process';
import * as http from 'node:http';
import { runSalesforceSddPipeline } from '../../core/sfSddOrchestrator';
import { AttachedContextFile, listSpecSessions, loadSpecSession } from '../../core/specStore';
import { createCopilotCliProvider } from '../../providers/copilotCliProvider';
import { getCurrentBranch, isGitRepo, listGitBranches } from '../../tools/gitTools';
import { listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { getUiHtml } from './uiHtml';
import { UiEvent, WebUiHostAdapter } from './webUiHostAdapter';

function openBrowserUrl(url: string): void {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/d', '/c', 'start', '', url], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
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

export async function startWebUiServer(
  workspaceRoot: string,
  options?: { modelOverride?: string; openBrowser?: boolean }
): Promise<{ url: string; close: () => void }> {
  const sseClients = new Set<http.ServerResponse>();
  let activeAdapter: WebUiHostAdapter | undefined;
  let isRunning = false;

  const broadcast = (event: UiEvent) => {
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
        const [orgs, gitRepo, specs] = await Promise.all([
          listAuthenticatedOrgs(workspaceRoot).catch(() => []),
          isGitRepo(workspaceRoot).catch(() => false),
          listSpecSessions(workspaceRoot).catch(() => []),
        ]);
        const [branches, currentBranch] = gitRepo
          ? await Promise.all([
              listGitBranches(workspaceRoot).catch(() => []),
              getCurrentBranch(workspaceRoot).catch(() => undefined),
            ])
          : [[], undefined];

        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ workspaceRoot, orgs, branches, currentBranch, specs }));
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/specs') {
        const specs = await listSpecSessions(workspaceRoot).catch(() => []);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ specs }));
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/spec') {
        const specId = parsedUrl.searchParams.get('id') ?? '';
        const spec = await loadSpecSession(workspaceRoot, specId);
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
        activeAdapter = new WebUiHostAdapter(workspaceRoot, devOrg, baseBranch, broadcast, provider);

        broadcast({ type: 'run_started', featureRequest: featureRequest || `Resuming ${resumeSpecId}` });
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
            const specs = await listSpecSessions(workspaceRoot).catch(() => []);
            broadcast({ type: 'specs_updated', specs } as unknown as UiEvent);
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
