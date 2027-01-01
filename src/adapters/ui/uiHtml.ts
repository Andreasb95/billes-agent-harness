import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getUiStyles } from './client/styles';

export interface UiHtmlAsset {
  html: string;
  etag: string;
}

let cachedUiClientScript:
  | { filePath: string; mtimeMs: number; size: number; escapedScript: string }
  | undefined;

const cachedHtmlAssets = new Map<string, UiHtmlAsset>();

function resolveUiClientScript(): { filePath: string; mtimeMs: number; size: number; escapedScript: string } {
  if (cachedUiClientScript) {
    try {
      const stat = fs.statSync(cachedUiClientScript.filePath);
      if (stat.mtimeMs === cachedUiClientScript.mtimeMs && stat.size === cachedUiClientScript.size) {
        return cachedUiClientScript;
      }
    } catch {
      cachedUiClientScript = undefined;
    }
    cachedHtmlAssets.clear();
  }

  const candidates = [
    path.join(__dirname, 'ui-client.js'),
    path.join(process.cwd(), 'dist', 'ui-client.js'),
    path.resolve(__dirname, '../../../dist/ui-client.js'),
    path.resolve(__dirname, '../../../../dist/ui-client.js'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const stat = fs.statSync(p);
        const escapedScript = fs.readFileSync(p, 'utf-8').replace(/<\/script>/gi, '<\\/script>');
        cachedUiClientScript = { filePath: p, mtimeMs: stat.mtimeMs, size: stat.size, escapedScript };
        cachedHtmlAssets.clear();
        return cachedUiClientScript;
      }
    } catch {}
  }
  throw new Error('React UI client bundle (dist/ui-client.js) not found. Run "npm run build" first.');
}

export function getUiHtmlAsset(
  transport: 'http' | 'vscode',
  initialTheme?: 'light' | 'dark' | 'cyberpunk',
  authToken?: string
): UiHtmlAsset {
  const bundle = resolveUiClientScript();
  const cacheKey = `${transport}|${initialTheme ?? ''}|${authToken ?? ''}|${bundle.filePath}|${bundle.mtimeMs}|${bundle.size}`;
  const cached = cachedHtmlAssets.get(cacheKey);
  if (cached) {
    return cached;
  }

  const serverThemeLiteral =
    initialTheme === 'light' || initialTheme === 'dark' || initialTheme === 'cyberpunk'
      ? JSON.stringify(initialTheme)
      : 'null';
  const tokenScript =
    transport === 'http' && authToken
      ? `<script>window.__BILLES_HARNESS_TOKEN__ = ${JSON.stringify(authToken)};</script>\n`
      : '';

  const html = `<!DOCTYPE html>
<html lang="en"${initialTheme ? ` data-theme="${initialTheme}"` : ''}>
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Bille's Agent Harness</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' fill='none'%3E%3Crect width='32' height='32' rx='7' fill='%23090D16'/%3E%3Crect x='0.5' y='0.5' width='31' height='31' rx='6.5' stroke='%231E293B'/%3E%3Cpath d='M16 6L26 11L16 16L6 11L16 6Z' fill='%23F8FAFC'/%3E%3Cpath d='M6 16L16 21L26 16' stroke='%2338BDF8' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3Cpath d='M6 21L16 26L26 21' stroke='%23A855F7' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E" />
${transport === 'http' ? '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&family=Red+Hat+Text:wght@600;700&family=Spline+Sans+Mono:wght@400;500;600&display=swap" media="print" onload="this.media=\'all\'" />' : ''}
<script>
(function() {
  try {
    var serverTheme = ${serverThemeLiteral};
    var t = (serverTheme === 'light' || serverTheme === 'dark' || serverTheme === 'cyberpunk') ? serverTheme : localStorage.getItem('billes-harness-theme');
    if (t !== 'light' && t !== 'dark' && t !== 'cyberpunk') {
      t = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    document.documentElement.setAttribute('data-theme', t);
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
</script>
<style>${getUiStyles()}</style>
${transport === 'http' ? '<script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js" async onerror="this.remove()"></script>' : ''}
</head>
<body>
<div id="startupOverlay" class="startup-overlay">
  <div class="startup-card">
    <div class="startup-spinner"></div>
    <div>Initializing Bille's Agent Harness...</div>
  </div>
</div>
<div id="root"></div>
<script>window.__BILLES_HARNESS_TRANSPORT__ = '${transport}';</script>
${tokenScript}<script>${bundle.escapedScript}</script>
</body>
</html>`;

  const hash = crypto.createHash('sha256').update(html).digest('hex').slice(0, 16);
  const asset: UiHtmlAsset = { html, etag: `"${hash}"` };
  if (cachedHtmlAssets.size >= 16) {
    cachedHtmlAssets.clear();
  }
  cachedHtmlAssets.set(cacheKey, asset);
  return asset;
}

export function getUiHtml(
  transport: 'http' | 'vscode',
  initialTheme?: 'light' | 'dark' | 'cyberpunk',
  authToken?: string
): string {
  return getUiHtmlAsset(transport, initialTheme, authToken).html;
}
