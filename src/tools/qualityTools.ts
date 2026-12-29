import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import {
  CopilotSandboxConfig,
  CustomQualityToolConfig,
  EslintToolConfig,
  PmdToolConfig,
  QualityToolConfig,
  SfCodeAnalyzerToolConfig,
  SonarQubeToolConfig,
} from '../config/schemas/qualityConfig';
import { execCommandWithSandbox } from '../core/dockerSandbox';
import { ToolDefinition } from '../core/hostAdapter';
import { CommandResult, execLocalCommand, execSf, toSchemaJson } from '../utils/processRunner';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';

export interface QualityToolContext {
  targetFiles: string[];
  branch?: string;
  sandbox?: CopilotSandboxConfig;
}

export interface QualityToolRunResult {
  toolId: string;
  name: string;
  preset: QualityToolConfig['preset'];
  status: 'passed' | 'findings' | 'unavailable' | 'error';
  exitCode?: number;
  summary: string;
  findingsCount?: number;
  details: string;
}

const RunQualityToolSchema = z.object({
  action: z.enum(['list', 'run']),
  toolId: z.string().min(1).optional(),
  targetFiles: z.array(z.string().min(1)).optional(),
});

function buildResult(
  tool: QualityToolConfig,
  fields: Omit<QualityToolRunResult, 'toolId' | 'name' | 'preset'>
): QualityToolRunResult {
  return {
    toolId: tool.id,
    name: tool.name,
    preset: tool.preset,
    ...fields,
  };
}

function buildFallbackExitResult(
  tool: QualityToolConfig,
  res: CommandResult,
  label: string
): QualityToolRunResult {
  return buildResult(tool, {
    status: res.exitCode === 0 ? 'passed' : 'findings',
    exitCode: res.exitCode,
    summary: `${label} exited with code ${res.exitCode}.`,
    details: [res.stdout, res.stderr].filter(Boolean).join('\n').slice(0, 6000),
  });
}

function isMissingBinaryOutput(stderr: string): boolean {
  return /ENOENT|not recognized as an internal or external command|command not found|not a sf command/i.test(stderr);
}

function sanitizeTargetFiles(workspaceRoot: string, files: string[]): string[] {
  const resolvedRoot = path.resolve(workspaceRoot);
  return files.map((file) => {
    const clean = file.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..') || path.isAbsolute(file)) {
      throw new Error(`Invalid target file path "${file}": path traversal is forbidden.`);
    }
    const full = path.resolve(resolvedRoot, clean);
    if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Target file "${file}" escapes workspace root.`);
    }
    return clean;
  });
}

async function resolveSonarToken(
  workspaceRoot: string,
  tool: SonarQubeToolConfig
): Promise<{ token?: string; unavailableReason?: string }> {
  const envToken = process.env[tool.tokenEnvVar]?.trim();
  if (envToken) {
    return { token: envToken };
  }

  if (!tool.onePasswordRef) {
    return {
      unavailableReason: `Environment variable ${tool.tokenEnvVar} is not set and no onePasswordRef is configured.`,
    };
  }

  const res = await execLocalCommand(
    'op',
    ['read', '--no-newline', tool.onePasswordRef],
    workspaceRoot,
    30_000
  );
  if (res.exitCode === 0 && res.stdout.trim()) {
    return { token: res.stdout.trim() };
  }

  if (isMissingBinaryOutput(res.stderr)) {
    return {
      unavailableReason: `1Password CLI ("op") is not installed on PATH and environment variable ${tool.tokenEnvVar} is not set.`,
    };
  }

  return {
    unavailableReason: `1Password CLI failed to read "${tool.onePasswordRef}" (sign in with "op signin" or enable 1Password desktop app integration): ${res.stderr.trim().slice(0, 300) || `exit code ${res.exitCode}`}`,
  };
}

async function runSonarQubeApi(
  workspaceRoot: string,
  tool: SonarQubeToolConfig,
  branch?: string
): Promise<QualityToolRunResult> {
  const resolved = await resolveSonarToken(workspaceRoot, tool);
  if (!resolved.token) {
    return buildResult(tool, {
      status: 'unavailable',
      summary: resolved.unavailableReason ?? `SonarQube token unavailable; skipped ${tool.name}.`,
      details: `Configure ${tool.tokenEnvVar} or onePasswordRef ("op://vault/item/field") to query ${tool.hostUrl} for project "${tool.projectKey}".`,
    });
  }

  const baseUrl = tool.hostUrl.replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${resolved.token}`,
    Accept: 'application/json',
  };

  const gateParams = new URLSearchParams({ projectKey: tool.projectKey });
  if (branch) gateParams.set('branch', branch);

  const issuesParams = new URLSearchParams({
    componentKeys: tool.projectKey,
    statuses: 'OPEN,CONFIRMED,REOPENED',
    ps: '50',
  });
  if (tool.organization) issuesParams.set('organization', tool.organization);
  if (branch) issuesParams.set('branch', branch);

  try {
    const [gateRes, issuesRes] = await Promise.all([
      fetch(`${baseUrl}/api/qualitygates/project_status?${gateParams.toString()}`, {
        headers,
        signal: AbortSignal.timeout(tool.timeoutMs),
      }),
      fetch(`${baseUrl}/api/issues/search?${issuesParams.toString()}`, {
        headers,
        signal: AbortSignal.timeout(tool.timeoutMs),
      }),
    ]);

    if (!gateRes.ok) {
      const body = await gateRes.text();
      return buildResult(tool, {
        status: 'error',
        summary: `SonarQube quality gate API returned HTTP ${gateRes.status}.`,
        details: body.slice(0, 2000),
      });
    }

    const gateJson = (await gateRes.json()) as {
      projectStatus?: {
        status?: string;
        conditions?: Array<{ metricKey?: string; status?: string; actualValue?: string; errorThreshold?: string }>;
      };
    };

    const gateStatus = gateJson.projectStatus?.status ?? 'UNKNOWN';
    const failedConditions = (gateJson.projectStatus?.conditions ?? []).filter((c) => c.status !== 'OK');

    let totalIssues = 0;
    let issueLines: string[] = [];
    if (issuesRes.ok) {
      const issuesJson = (await issuesRes.json()) as {
        total?: number;
        issues?: Array<{
          severity?: string;
          type?: string;
          rule?: string;
          component?: string;
          line?: number;
          message?: string;
        }>;
      };
      totalIssues = issuesJson.total ?? (issuesJson.issues?.length ?? 0);
      issueLines = (issuesJson.issues ?? []).slice(0, 30).map((issue) => {
        const filePart = issue.component?.split(':').pop() ?? issue.component ?? 'unknown';
        const linePart = issue.line ? `:${issue.line}` : '';
        return `- [${issue.severity ?? 'INFO'} / ${issue.type ?? 'ISSUE'}] ${filePart}${linePart} (${issue.rule ?? 'rule'}): ${issue.message ?? ''}`;
      });
    }

    const hasFindings = gateStatus !== 'OK' || totalIssues > 0;
    const conditionLines = failedConditions.map(
      (c) => `- Condition ${c.metricKey}: ${c.status} (actual=${c.actualValue}, threshold=${c.errorThreshold})`
    );

    return buildResult(tool, {
      status: hasFindings ? 'findings' : 'passed',
      findingsCount: totalIssues + failedConditions.length,
      summary: `SonarQube Quality Gate: ${gateStatus}; Open issues: ${totalIssues}`,
      details: [...conditionLines, ...issueLines].join('\n') || 'Quality Gate OK and zero open issues.',
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return buildResult(tool, {
      status: 'error',
      summary: `Failed to reach SonarQube API at ${tool.hostUrl}: ${msg}`,
      details: msg,
    });
  }
}

async function runSonarQubeScanner(
  workspaceRoot: string,
  tool: SonarQubeToolConfig,
  branch?: string
): Promise<QualityToolRunResult> {
  const resolved = await resolveSonarToken(workspaceRoot, tool);
  if (!resolved.token) {
    return buildResult(tool, {
      status: 'unavailable',
      summary: resolved.unavailableReason ?? 'SonarQube token unavailable; skipped sonar-scanner.',
      details: `Configure ${tool.tokenEnvVar} or onePasswordRef ("op://vault/item/field") to run sonar-scanner against ${tool.hostUrl}.`,
    });
  }

  const args = [
    `-Dsonar.projectKey=${tool.projectKey}`,
    `-Dsonar.host.url=${tool.hostUrl}`,
    `-Dsonar.sources=${tool.sources}`,
  ];
  if (tool.organization) args.push(`-Dsonar.organization=${tool.organization}`);
  if (branch) args.push(`-Dsonar.branch.name=${branch}`);

  const res = await execLocalCommand('sonar-scanner', args, workspaceRoot, tool.timeoutMs, {
    SONAR_TOKEN: resolved.token,
  });

  if (res.exitCode !== 0 && isMissingBinaryOutput(res.stderr)) {
    return buildResult(tool, {
      status: 'unavailable',
      exitCode: res.exitCode,
      summary: 'sonar-scanner CLI is not installed on PATH.',
      details: res.stderr.slice(0, 2000),
    });
  }

  return buildResult(tool, {
    status: res.exitCode === 0 ? 'passed' : 'findings',
    exitCode: res.exitCode,
    summary: res.exitCode === 0 ? 'sonar-scanner completed successfully.' : `sonar-scanner exited with code ${res.exitCode}.`,
    details: [res.stdout, res.stderr].filter(Boolean).join('\n').slice(0, 6000),
  });
}

async function runSfCodeAnalyzer(
  workspaceRoot: string,
  tool: SfCodeAnalyzerToolConfig,
  targetFiles: string[]
): Promise<QualityToolRunResult> {
  if (targetFiles.length === 0) {
    return buildResult(tool, {
      status: 'passed',
      exitCode: 0,
      findingsCount: 0,
      summary: 'No worked-on target files to scan — skipped Salesforce Code Analyzer.',
      details: 'No target files in scope.',
    });
  }
  const tmpFile = path.join(os.tmpdir(), `sf-ca-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  const sfdxInfo = tool.projectWideContext ? await loadSfdxProjectInfo(workspaceRoot).catch(() => undefined) : undefined;
  const targets =
    tool.projectWideContext && sfdxInfo?.packagePrefixes?.length
      ? sfdxInfo.packagePrefixes
      : targetFiles;
  const normalizedTargetSet = new Set(targetFiles.map((f) => f.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()));

  try {
    const cliArgs = ['code-analyzer', 'run', '--rule-selector', tool.ruleSelector, '--output-file', tmpFile];
    for (const target of targets) {
      cliArgs.push('--workspace', target);
    }

    const res = await execSf(cliArgs, workspaceRoot, tool.timeoutMs);
    if (res.exitCode !== 0 && isMissingBinaryOutput(res.stderr + res.stdout)) {
      return buildResult(tool, {
        status: 'unavailable',
        exitCode: res.exitCode,
        summary: 'Salesforce Code Analyzer CLI plugin (`sf code-analyzer`) is not available.',
        details: (res.stderr || res.stdout).slice(0, 2000),
      });
    }

    try {
      const jsonRaw = await fs.readFile(tmpFile, 'utf-8');
      const parsed = JSON.parse(jsonRaw) as {
        violations?: Array<{
          rule?: string;
          engine?: string;
          severity?: number;
          message?: string;
          locations?: Array<{ file?: string; startLine?: number }>;
        }>;
      };

      const violations = (parsed.violations ?? []).filter((v) => {
        if ((v.severity ?? 5) > tool.severityThreshold) return false;
        if (!tool.projectWideContext || normalizedTargetSet.size === 0) return true;
        const locFile = v.locations?.[0]?.file;
        if (!locFile) return true;
        const rel = path.relative(workspaceRoot, locFile).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
        return normalizedTargetSet.has(rel);
      });
      const lines = violations.slice(0, 40).map((v) => {
        const loc = v.locations?.[0];
        const filePart = loc?.file ? path.relative(workspaceRoot, loc.file).replace(/\\/g, '/') : 'unknown';
        const linePart = loc?.startLine ? `:${loc.startLine}` : '';
        return `- [Sev ${v.severity ?? '?'} / ${v.engine ?? 'ca'}] ${filePart}${linePart} (${v.rule ?? 'rule'}): ${v.message ?? ''}`;
      });

      return buildResult(tool, {
        status: violations.length > 0 ? 'findings' : 'passed',
        exitCode: res.exitCode,
        findingsCount: violations.length,
        summary: `Salesforce Code Analyzer found ${violations.length} violation(s) at severity <= ${tool.severityThreshold}.`,
        details: lines.join('\n') || 'No violations at configured threshold.',
      });
    } catch {
      return buildFallbackExitResult(tool, res, 'Salesforce Code Analyzer');
    }
  } finally {
    await fs.rm(tmpFile, { force: true }).catch(() => {});
  }
}

async function runPmdTool(
  workspaceRoot: string,
  tool: PmdToolConfig,
  targetFiles: string[],
  sandbox?: CopilotSandboxConfig
): Promise<QualityToolRunResult> {
  const apexFiles = targetFiles.filter((f) => /\.(cls|trigger)$/i.test(f));
  if (apexFiles.length === 0) {
    return buildResult(tool, {
      status: 'passed',
      exitCode: 0,
      findingsCount: 0,
      summary: 'No worked-on Apex (.cls/.trigger) files to scan — skipped PMD.',
      details: 'No Apex files in scope.',
    });
  }
  const scanTarget = apexFiles.join(',');

  const res = await execCommandWithSandbox(
    sandbox,
    workspaceRoot,
    tool.command,
    ['check', '-d', scanTarget, '-R', tool.ruleset, '-f', 'json', '--no-cache'],
    tool.timeoutMs
  );

  if (res.exitCode !== 0 && isMissingBinaryOutput(res.stderr) && !res.stdout.trim()) {
    return buildResult(tool, {
      status: 'unavailable',
      exitCode: res.exitCode,
      summary: `PMD binary "${tool.command}" was not found on PATH.`,
      details: res.stderr.slice(0, 2000),
    });
  }

  try {
    const parsed = JSON.parse(res.stdout) as {
      files?: Array<{
        filename?: string;
        violations?: Array<{ beginline?: number; priority?: number; rule?: string; description?: string }>;
      }>;
    };
    const findings: string[] = [];
    for (const file of parsed.files ?? []) {
      const rel = file.filename ? path.relative(workspaceRoot, file.filename).replace(/\\/g, '/') : 'unknown';
      for (const v of file.violations ?? []) {
        findings.push(`- [P${v.priority ?? '?'}] ${rel}:${v.beginline ?? '?'} (${v.rule ?? 'rule'}): ${v.description ?? ''}`);
      }
    }

    return buildResult(tool, {
      status: findings.length > 0 ? 'findings' : 'passed',
      exitCode: res.exitCode,
      findingsCount: findings.length,
      summary: `PMD found ${findings.length} violation(s).`,
      details: findings.slice(0, 40).join('\n') || 'No PMD violations found.',
    });
  } catch {
    return buildFallbackExitResult(tool, res, 'PMD');
  }
}

async function runEslintTool(
  workspaceRoot: string,
  tool: EslintToolConfig,
  targetFiles: string[],
  sandbox?: CopilotSandboxConfig
): Promise<QualityToolRunResult> {
  const jsFiles = targetFiles.filter((f) => /\.(js|ts|mjs|cjs)$/i.test(f));
  if (jsFiles.length === 0) {
    return buildResult(tool, {
      status: 'passed',
      findingsCount: 0,
      summary: 'No JS/TS files in modified change set; ESLint skipped cleanly.',
      details: 'No matching JS/TS files.',
    });
  }

  const baseArgs =
    tool.command === 'npx'
      ? ['eslint', '--format', 'json', ...tool.extraArgs, ...jsFiles]
      : ['--format', 'json', ...tool.extraArgs, ...jsFiles];
  const res = await execCommandWithSandbox(sandbox, workspaceRoot, tool.command, baseArgs, tool.timeoutMs);

  if (res.exitCode !== 0 && isMissingBinaryOutput(res.stderr) && !res.stdout.trim()) {
    return buildResult(tool, {
      status: 'unavailable',
      exitCode: res.exitCode,
      summary: `ESLint command "${tool.command}" is not available.`,
      details: res.stderr.slice(0, 2000),
    });
  }

  try {
    const parsed = JSON.parse(res.stdout) as Array<{
      filePath?: string;
      errorCount?: number;
      warningCount?: number;
      messages?: Array<{ line?: number; severity?: number; ruleId?: string; message?: string }>;
    }>;

    let totalErrors = 0;
    let totalWarnings = 0;
    const lines: string[] = [];

    for (const file of parsed) {
      totalErrors += file.errorCount ?? 0;
      totalWarnings += file.warningCount ?? 0;
      const rel = file.filePath ? path.relative(workspaceRoot, file.filePath).replace(/\\/g, '/') : 'unknown';
      for (const m of file.messages ?? []) {
        const sev = m.severity === 2 ? 'ERROR' : 'WARN';
        lines.push(`- [${sev}] ${rel}:${m.line ?? '?'} (${m.ruleId ?? 'eslint'}): ${m.message ?? ''}`);
      }
    }

    const total = totalErrors + totalWarnings;
    return buildResult(tool, {
      status: total > 0 ? 'findings' : 'passed',
      exitCode: res.exitCode,
      findingsCount: total,
      summary: `ESLint reported ${totalErrors} error(s) and ${totalWarnings} warning(s).`,
      details: lines.slice(0, 40).join('\n') || 'No ESLint issues found.',
    });
  } catch {
    return buildFallbackExitResult(tool, res, 'ESLint');
  }
}

async function runCustomQualityTool(
  workspaceRoot: string,
  tool: CustomQualityToolConfig,
  context: QualityToolContext
): Promise<QualityToolRunResult> {
  const cwd = tool.workingDir ? path.resolve(workspaceRoot, tool.workingDir) : workspaceRoot;
  const filesCsv = context.targetFiles.join(',');
  const branch = context.branch ?? '';

  const expandedArgs: string[] = [];
  for (const arg of tool.args) {
    if (arg === '{files}') {
      expandedArgs.push(...context.targetFiles);
    } else {
      expandedArgs.push(
        arg
          .replace(/\{filesCsv\}/g, filesCsv)
          .replace(/\{branch\}/g, branch)
          .replace(/\{workspaceRoot\}/g, workspaceRoot)
      );
    }
  }

  const res = await execCommandWithSandbox(context.sandbox, cwd, tool.command, expandedArgs, tool.timeoutMs);
  if (res.exitCode !== 0 && isMissingBinaryOutput(res.stderr) && !res.stdout.trim()) {
    return buildResult(tool, {
      status: 'unavailable',
      exitCode: res.exitCode,
      summary: `Custom tool command "${tool.command}" was not found.`,
      details: res.stderr.slice(0, 2000),
    });
  }

  const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').slice(0, 8000);
  return buildResult(tool, {
    status: res.exitCode === 0 ? 'passed' : 'findings',
    exitCode: res.exitCode,
    summary:
      res.exitCode === 0
        ? `${tool.name} passed (exit code 0).`
        : `${tool.name} reported findings or non-zero exit (code ${res.exitCode}).`,
    details: combined || '(no output)',
  });
}

export async function runConfiguredQualityTool(
  workspaceRoot: string,
  tool: QualityToolConfig,
  context: QualityToolContext
): Promise<QualityToolRunResult> {
  const safeFiles = sanitizeTargetFiles(workspaceRoot, context.targetFiles);

  switch (tool.preset) {
    case 'sonarqube':
      return tool.mode === 'scanner'
        ? runSonarQubeScanner(workspaceRoot, tool, context.branch)
        : runSonarQubeApi(workspaceRoot, tool, context.branch);
    case 'sf-code-analyzer':
      return runSfCodeAnalyzer(workspaceRoot, tool, safeFiles);
    case 'pmd':
      return runPmdTool(workspaceRoot, tool, safeFiles, context.sandbox);
    case 'eslint':
      return runEslintTool(workspaceRoot, tool, safeFiles, context.sandbox);
    case 'custom':
      return runCustomQualityTool(workspaceRoot, tool, {
        targetFiles: safeFiles,
        branch: context.branch,
        sandbox: context.sandbox,
      });
  }
}

export function createQualityToolsTool(
  workspaceRoot: string,
  enabledTools: QualityToolConfig[],
  defaultContext: QualityToolContext
): ToolDefinition {
  return {
    name: 'run_quality_tool',
    description:
      'List or execute configured external code quality tools (such as SonarQube, Salesforce Code Analyzer, PMD, ESLint, or custom scanners) on changed files.',
    inputSchema: toSchemaJson(RunQualityToolSchema),
    execute: async (rawArgs) => {
      const args = RunQualityToolSchema.parse(rawArgs);

      if (args.action === 'list') {
        return {
          tools: enabledTools.map((t) => ({
            id: t.id,
            name: t.name,
            preset: t.preset,
            autoRunBeforeReview: t.autoRunBeforeReview,
          })),
        };
      }

      if (!args.toolId) {
        throw new Error('toolId is required when action="run".');
      }

      const tool = enabledTools.find((t) => t.id === args.toolId);
      if (!tool) {
        throw new Error(
          `Unknown or disabled quality tool "${args.toolId}". Available: ${enabledTools.map((t) => t.id).join(', ')}`
        );
      }

      const targetFiles = args.targetFiles?.length
        ? sanitizeTargetFiles(workspaceRoot, args.targetFiles)
        : defaultContext.targetFiles;

      return runConfiguredQualityTool(workspaceRoot, tool, {
        targetFiles,
        branch: defaultContext.branch,
        sandbox: defaultContext.sandbox,
      });
    },
  };
}
