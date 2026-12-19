import * as fs from 'node:fs';
import * as path from 'node:path';
import { getUiStyles } from './client/styles';

function resolveUiClientScript(): string {
  const candidates = [
    path.join(__dirname, 'ui-client.js'),
    path.join(process.cwd(), 'dist', 'ui-client.js'),
    path.resolve(__dirname, '../../../dist/ui-client.js'),
    path.resolve(__dirname, '../../../../dist/ui-client.js'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return fs.readFileSync(p, 'utf-8');
      }
    } catch {}
  }
  throw new Error('React UI client bundle (dist/ui-client.js) not found. Run "npm run build" first.');
}

export function getUiHtml(transport: 'http' | 'vscode', initialTheme?: 'light' | 'dark' | 'cyberpunk'): string {
  const serverThemeLiteral =
    initialTheme === 'light' || initialTheme === 'dark' || initialTheme === 'cyberpunk'
      ? JSON.stringify(initialTheme)
      : 'null';
  const clientScript = resolveUiClientScript().replace(/<\/script>/gi, '<\\/script>');

  return `<!DOCTYPE html>
<html lang="en"${initialTheme ? ` data-theme="${initialTheme}"` : ''}>
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Billes Agent Harness</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230176d3'/%3E%3Cpath d='M9 17l4 4 10-10' stroke='white' stroke-width='3' fill='none' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E" />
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
${transport === 'http' ? '<script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js" defer></script>' : ''}
</head>
<body>
<div id="startupOverlay" class="startup-overlay">
  <div class="startup-card">
    <div class="startup-spinner"></div>
    <div>Initializing Billes Agent Harness...</div>
  </div>
</div>
<div id="root"></div>
<script>window.__BILLES_HARNESS_TRANSPORT__ = '${transport}';</script>
<script>${clientScript}</script>
</body>
</html>`;
}
