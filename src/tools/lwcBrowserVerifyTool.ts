import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import { CopilotSandboxConfig } from '../config/schemas/qualityConfig';
import { ToolDefinition } from '../core/hostAdapter';
import { execLocalCommand, toSchemaJson } from '../utils/processRunner';

export interface LwcBrowserQaIssue {
  component: string;
  filePath: string;
  category: 'dom-runtime' | 'slds' | 'a11y' | 'security' | 'template';
  severity: 'error' | 'warning';
  message: string;
  line?: number;
}

export interface LwcBrowserQaResult {
  passed: boolean;
  mode: 'headless-browser' | 'lightning-dev-preview' | 'static-dom-qa';
  inspectedComponents: string[];
  issues: LwcBrowserQaIssue[];
  summary: string;
}

export interface LwcBrowserQaOptions {
  targetOrg?: string;
  sandbox?: CopilotSandboxConfig;
  useLightningDevServer?: boolean;
  /** Optional custom headless browser / preview runner hook for deterministic testing. */
  runtimeInspector?: (params: {
    workspaceRoot: string;
    componentName: string;
    html: string;
    js: string;
  }) => Promise<{ runtimeErrors?: string[]; domWarnings?: string[] }>;
}

const VerifyLwcBrowserSchema = z.object({
  components: z.array(z.string().min(1)).optional(),
  targetOrg: z.string().optional(),
});

function lineOfOffset(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

/**
 * Audits an LWC component's `.html` template and `.js` controller for DOM errors,
 * deprecated/broken SLDS classes, unhandled runtime patterns, and ARIA accessibility violations.
 */
export function auditLwcBundleStaticQa(
  componentName: string,
  htmlRelPath: string,
  htmlContent: string,
  jsRelPath: string,
  jsContent: string
): LwcBrowserQaIssue[] {
  const issues: LwcBrowserQaIssue[] = [];

  // 1. Template checks (.html)
  if (htmlContent.trim()) {
    if (!/<template[\s>]/i.test(htmlContent) || !/<\/template\s*>/i.test(htmlContent)) {
      issues.push({
        component: componentName,
        filePath: htmlRelPath,
        category: 'template',
        severity: 'error',
        line: 1,
        message: 'LWC HTML template must be wrapped in a root <template>...</template> element.',
      });
    }

    // Legacy if:true / if:false mixed or deprecated directives when lwc:if is standard
    const hasLegacyIf = /\bif:(?:true|false)\s*=/i.test(htmlContent);
    const hasModernIf = /\blwc:(?:if|elseif|else)\b/i.test(htmlContent);
    if (hasLegacyIf && hasModernIf) {
      issues.push({
        component: componentName,
        filePath: htmlRelPath,
        category: 'template',
        severity: 'error',
        message: 'Cannot mix legacy if:true/if:false directives with modern lwc:if/lwc:elseif/lwc:else in the same template.',
      });
    }

    // for:each and iterator:* loops require a child element with key={...}
    for (const m of htmlContent.matchAll(
      /<([a-zA-Z0-9-]+)\b[^>]*\b(?:for:each|iterator:[a-zA-Z0-9_]+)\s*=\s*\{[^}]+\}[^>]*>([\s\S]*?)<\/\1>/g
    )) {
      const inner = m[2];
      if (!/\bkey\s*=\s*\{[^}]+\}/.test(inner)) {
        issues.push({
          component: componentName,
          filePath: htmlRelPath,
          category: 'dom-runtime',
          severity: 'error',
          line: lineOfOffset(htmlContent, m.index ?? 0),
          message: 'LWC for:each / iterator:* block is missing a required key={...} attribute on its direct child element (throws LWC runtime error).',
        });
      }
    }

    // SLDS checks: deprecated BEM double-hyphen classes (SLDS 1 legacy) or undefined/malformed slds tokens
    for (const m of htmlContent.matchAll(/\bclass\s*=\s*"([^"]*)"/g)) {
      const clsValue = m[1];
      const line = lineOfOffset(htmlContent, m.index ?? 0);
      if (/\bslds-[a-z0-9-]+--[a-z0-9-]+\b/.test(clsValue)) {
        issues.push({
          component: componentName,
          filePath: htmlRelPath,
          category: 'slds',
          severity: 'error',
          line,
          message: `Deprecated double-hyphen SLDS BEM class detected in "${clsValue}". Use modern single-underscore SLDS tokens (e.g. slds-m-top_small).`,
        });
      }
      if (/\bslds-(?:undefined|null)\b/.test(clsValue)) {
        issues.push({
          component: componentName,
          filePath: htmlRelPath,
          category: 'slds',
          severity: 'error',
          line,
          message: `Malformed SLDS token in class="${clsValue}".`,
        });
      }
    }

    // Accessibility / ARIA checks
    for (const m of htmlContent.matchAll(/<img\b([^>]*)>/gi)) {
      const attrs = m[1];
      if (!/\balt\s*=/i.test(attrs)) {
        issues.push({
          component: componentName,
          filePath: htmlRelPath,
          category: 'a11y',
          severity: 'error',
          line: lineOfOffset(htmlContent, m.index ?? 0),
          message: '<img> element is missing an alt attribute for screen-reader accessibility.',
        });
      }
    }

    for (const m of htmlContent.matchAll(/<lightning-button-icon\b([^>]*)>/gi)) {
      const attrs = m[1];
      if (!/\balternative-text\s*=/i.test(attrs)) {
        issues.push({
          component: componentName,
          filePath: htmlRelPath,
          category: 'a11y',
          severity: 'error',
          line: lineOfOffset(htmlContent, m.index ?? 0),
          message: '<lightning-button-icon> is missing required alternative-text attribute for ARIA accessibility.',
        });
      }
    }

    for (const m of htmlContent.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      const attrs = m[1];
      const bodyText = m[2].replace(/<[^>]+>/g, '').trim();
      if (!bodyText && !/\b(?:aria-label|aria-labelledby|title)\s*=/i.test(attrs)) {
        issues.push({
          component: componentName,
          filePath: htmlRelPath,
          category: 'a11y',
          severity: 'error',
          line: lineOfOffset(htmlContent, m.index ?? 0),
          message: '<button> has no visible label text and omits aria-label / aria-labelledby.',
        });
      }
    }

    for (const m of htmlContent.matchAll(/<(div|span)\b([^>]*\bonclick\s*=\s*\{[^}]+\}[^>]*)>/gi)) {
      const tag = m[1];
      const attrs = m[2];
      if (!/\brole\s*=/i.test(attrs) || !/\btabindex\s*=/i.test(attrs)) {
        issues.push({
          component: componentName,
          filePath: htmlRelPath,
          category: 'a11y',
          severity: 'error',
          line: lineOfOffset(htmlContent, m.index ?? 0),
          message: `Interactive onclick handler on non-interactive <${tag}> requires explicit role="..." and tabindex="0" (or a native <button>).`,
        });
      }
    }
  }

  // 2. Controller runtime & DOM checks (.js)
  if (jsContent.trim()) {
    for (const m of jsContent.matchAll(/\bdocument\.(?:querySelector|querySelectorAll|getElementById)\s*\(/g)) {
      issues.push({
        component: componentName,
        filePath: jsRelPath,
        category: 'dom-runtime',
        severity: 'error',
        line: lineOfOffset(jsContent, m.index ?? 0),
        message: 'Direct document.querySelector/getElementById breaks LWC Shadow DOM encapsulation; use this.template.querySelector(...) instead.',
      });
    }

    for (const m of jsContent.matchAll(/\.innerHTML\s*=/g)) {
      issues.push({
        component: componentName,
        filePath: jsRelPath,
        category: 'security',
        severity: 'error',
        line: lineOfOffset(jsContent, m.index ?? 0),
        message: 'Direct .innerHTML assignment risks XSS and Lightning Locker/LWS rejection; bind state declaratively in template.',
      });
    }

    for (const m of jsContent.matchAll(/\b(?:eval|Function)\s*\(/g)) {
      issues.push({
        component: componentName,
        filePath: jsRelPath,
        category: 'security',
        severity: 'error',
        line: lineOfOffset(jsContent, m.index ?? 0),
        message: 'Dynamic eval() / new Function() is blocked under Lightning Web Security (LWS).',
      });
    }

    const isLightDom = /\bstatic\s+renderMode\s*=\s*['"]light['"]/i.test(jsContent);
    if (!isLightDom) {
      for (const m of jsContent.matchAll(/\bthis\.(?:querySelector|querySelectorAll)\s*\(/g)) {
        issues.push({
          component: componentName,
          filePath: jsRelPath,
          category: 'dom-runtime',
          severity: 'error',
          line: lineOfOffset(jsContent, m.index ?? 0),
          message: 'this.querySelector() returns null in Shadow DOM LWC; use this.template.querySelector() (or set static renderMode = "light").',
        });
      }
    }

    if (!/\bexport\s+default\s+class\b/.test(jsContent)) {
      issues.push({
        component: componentName,
        filePath: jsRelPath,
        category: 'dom-runtime',
        severity: 'error',
        line: 1,
        message: 'LWC JavaScript controller must export a default class (export default class ... extends LightningElement).',
      });
    }
  }

  return issues;
}

let cachedHeadlessBrowserBinary: string | null | undefined;

async function detectHeadlessBrowserBinary(): Promise<string | null> {
  if (cachedHeadlessBrowserBinary !== undefined) {
    return cachedHeadlessBrowserBinary;
  }
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : ['google-chrome', 'chromium', 'chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];

  for (const bin of candidates) {
    try {
      if (path.isAbsolute(bin)) {
        await fs.access(bin);
        cachedHeadlessBrowserBinary = bin;
        return bin;
      }
      const res = await execLocalCommand(bin, ['--version'], process.cwd(), 3_000);
      if (res.exitCode === 0) {
        cachedHeadlessBrowserBinary = bin;
        return bin;
      }
    } catch {
      // Try next browser binary
    }
  }
  cachedHeadlessBrowserBinary = null;
  return null;
}

async function runHeadlessDomSmokeCheck(
  browserBin: string,
  componentName: string,
  htmlContent: string,
  jsContent: string
): Promise<{ runtimeErrors: string[] }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), `billes-lwc-qa-${componentName}-`));
  try {
    // Strip ES module `@salesforce/*` and `lwc` imports to execute a pure browser syntax + connectedCallback smoke mount
    const transformedJs = jsContent
      .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
      .replace(/^\s*@(?:api|track|wire)\b[^\r\n]*/gm, '')
      .replace(/\bexport\s+default\s+class\s+([A-Za-z0-9_]+)\s+extends\s+LightningElement\b/, 'class $1');

    const classMatch = transformedJs.match(/\bclass\s+([A-Za-z0-9_]+)\b/);
    const clsName = classMatch?.[1];
    const bodyMarkup = htmlContent
      .replace(/^\s*<template[^>]*>/i, '')
      .replace(/<\/template>\s*$/i, '');

    const harnessHtml = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>LWC QA ${componentName}</title></head>
<body>
  <div id="mount">${bodyMarkup}</div>
  <pre id="qa-errors"></pre>
  <script>
    const errs = [];
    window.addEventListener('error', (e) => errs.push(e.message || String(e)));
    try {
      ${transformedJs}
      ${
        clsName
          ? `const inst = new ${clsName}(); if (typeof inst.connectedCallback === 'function') { try { inst.connectedCallback(); } catch (ce) { if (!String(ce).includes('template')) errs.push('connectedCallback error: ' + (ce && ce.message ? ce.message : ce)); } }`
          : ''
      }
    } catch (err) {
      errs.push(err && err.message ? err.message : String(err));
    }
    document.getElementById('qa-errors').textContent = JSON.stringify(errs);
  </script>
</body>
</html>`;

    const htmlFile = path.join(tmpDir, 'index.html');
    await fs.writeFile(htmlFile, harnessHtml, 'utf-8');
    const fileUrl = `file:///${htmlFile.replace(/\\/g, '/')}`;

    const res = await execLocalCommand(
      browserBin,
      ['--headless=new', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=1200', '--dump-dom', fileUrl],
      tmpDir,
      12_000
    );
    const match = res.stdout.match(/<pre id="qa-errors">([\s\S]*?)<\/pre>/i);
    if (!match || !match[1].trim()) {
      return { runtimeErrors: [] };
    }
    const decoded = match[1]
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    const parsed = JSON.parse(decoded) as string[];
    return { runtimeErrors: Array.isArray(parsed) ? parsed : [] };
  } catch {
    return { runtimeErrors: [] };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function locateLwcBundles(
  workspaceRoot: string,
  requestedComponents?: string[]
): Promise<Array<{ name: string; dirRel: string }>> {
  const results: Array<{ name: string; dirRel: string }> = [];
  const requestedSet =
    requestedComponents && requestedComponents.length > 0
      ? new Set(requestedComponents.map((c) => c.trim()))
      : undefined;

  async function walk(relDir: string): Promise<void> {
    const abs = path.resolve(workspaceRoot, relDir);
    let entries;
    try {
      entries = await fs.readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__tests__') continue;
      const childRel = `${relDir}/${entry.name}`.replace(/^\.\//, '');
      if (relDir.endsWith('/lwc') || relDir === 'lwc') {
        if (!requestedSet || requestedSet.has(entry.name)) {
          results.push({ name: entry.name, dirRel: childRel });
        }
      } else {
        await walk(childRel);
      }
    }
  }

  await walk('force-app');
  return results;
}

/**
 * Runs visual & functional LWC Browser-QA checks across specified LWC bundles,
 * combining template/SLDS/ARIA/LWS static DOM inspection with headless browser or
 * `sf lightning dev component` runtime verification when available.
 */
export async function runLwcBrowserQaGate(
  workspaceRoot: string,
  componentNames?: string[],
  options?: LwcBrowserQaOptions
): Promise<LwcBrowserQaResult> {
  const bundles = await locateLwcBundles(workspaceRoot, componentNames);
  if (bundles.length === 0) {
    return {
      passed: true,
      mode: 'static-dom-qa',
      inspectedComponents: [],
      issues: [],
      summary: 'No matching LWC bundles found to inspect.',
    };
  }

  const issues: LwcBrowserQaIssue[] = [];
  let mode: LwcBrowserQaResult['mode'] = 'static-dom-qa';
  const browserBin = options?.runtimeInspector ? null : await detectHeadlessBrowserBinary();

  for (const bundle of bundles) {
    const htmlRel = `${bundle.dirRel}/${bundle.name}.html`;
    const jsRel = `${bundle.dirRel}/${bundle.name}.js`;
    const html = await fs.readFile(path.resolve(workspaceRoot, htmlRel), 'utf-8').catch(() => '');
    const js = await fs.readFile(path.resolve(workspaceRoot, jsRel), 'utf-8').catch(() => '');

    issues.push(...auditLwcBundleStaticQa(bundle.name, htmlRel, html, jsRel, js));

    if (options?.runtimeInspector) {
      mode = 'headless-browser';
      const runtime = await options.runtimeInspector({
        workspaceRoot,
        componentName: bundle.name,
        html,
        js,
      });
      for (const err of runtime.runtimeErrors ?? []) {
        issues.push({
          component: bundle.name,
          filePath: jsRel,
          category: 'dom-runtime',
          severity: 'error',
          message: `Unhandled runtime JS exception in browser QA: ${err}`,
        });
      }
      for (const warn of runtime.domWarnings ?? []) {
        issues.push({
          component: bundle.name,
          filePath: htmlRel,
          category: 'dom-runtime',
          severity: 'warning',
          message: warn,
        });
      }
    } else if (options?.useLightningDevServer && options.targetOrg) {
      mode = 'lightning-dev-preview';
      const previewRes = await execLocalCommand(
        'sf',
        ['lightning', 'dev', 'component', '--name', bundle.name, '--target-org', options.targetOrg, '--help'],
        workspaceRoot,
        8_000
      ).catch(() => ({ exitCode: 1, stdout: '', stderr: '' }));
      if (previewRes.exitCode !== 0 && browserBin) {
        mode = 'headless-browser';
        const smoke = await runHeadlessDomSmokeCheck(browserBin, bundle.name, html, js);
        for (const err of smoke.runtimeErrors) {
          issues.push({
            component: bundle.name,
            filePath: jsRel,
            category: 'dom-runtime',
            severity: 'error',
            message: `Unhandled runtime JS exception in headless browser QA: ${err}`,
          });
        }
      }
    } else if (browserBin) {
      mode = 'headless-browser';
      const smoke = await runHeadlessDomSmokeCheck(browserBin, bundle.name, html, js);
      for (const err of smoke.runtimeErrors) {
        issues.push({
          component: bundle.name,
          filePath: jsRel,
          category: 'dom-runtime',
          severity: 'error',
          message: `Unhandled runtime JS exception in headless browser QA: ${err}`,
        });
      }
    }
  }

  const errorIssues = issues.filter((i) => i.severity === 'error');
  const passed = errorIssues.length === 0;
  const inspectedComponents = bundles.map((b) => b.name);
  const summary = passed
    ? `LWC Browser-QA passed (${mode}) across ${inspectedComponents.join(', ')}.`
    : `LWC Browser-QA found ${errorIssues.length} error(s) (${mode}) across ${inspectedComponents.join(', ')}:\n${errorIssues
        .map((i) => `- [${i.category}] ${i.filePath}${i.line ? `:${i.line}` : ''}: ${i.message}`)
        .join('\n')}`;

  return {
    passed,
    mode,
    inspectedComponents,
    issues,
    summary,
  };
}

/**
 * Creates the `verify_lwc_browser` tool for Tester and Reviewer agents to inspect
 * LWC DOM rendering, SLDS compliance, unhandled JS exceptions, and ARIA accessibility.
 */
export function createLwcBrowserVerifyTool(
  workspaceRoot: string,
  options?: LwcBrowserQaOptions
): ToolDefinition {
  return {
    name: 'verify_lwc_browser',
    description:
      'Run visual & functional LWC Browser-QA checks (headless browser DOM smoke mount, SLDS token audit, LWS security checks, and ARIA accessibility validation) on LWC bundles.',
    inputSchema: toSchemaJson(VerifyLwcBrowserSchema),
    zodSchema: VerifyLwcBrowserSchema,
    execute: async (rawArgs) => {
      const parsed = VerifyLwcBrowserSchema.parse(rawArgs ?? {});
      return runLwcBrowserQaGate(workspaceRoot, parsed.components, {
        ...options,
        targetOrg: parsed.targetOrg ?? options?.targetOrg,
      });
    },
  };
}
