import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { analyzeFeatureBlastRadius, formatBlastRadiusForPrompt } from '../../core/dependencyGraph';
import { executeRollbackSnapshot, listRollbackSnapshots } from '../../core/rollbackSnapshot';
import { createRunRecorder } from '../../core/runRecorder';
import { runHarnessPipeline } from '../../core/harnessOrchestrator';
import { AttachedContextFile, listSpecSessions } from '../../core/specStore';
import { UsageTracker } from '../../core/usageTracker';
import { EVAL_SCENARIOS } from '../../evals/scenarios';
import { formatEvalScorecardMarkdown, runEvalSuite, runWhatIfEvalReplay } from '../../evals/evalRunner';
import { createUnifiedLlmProvider, resolveProviderName } from '../../providers/providerFactory';
import { loadLastWorkspaceRoot, saveLastWorkspaceRoot } from '../../core/uiStateStore';
import { startWebUiServer } from '../ui/webUiServer';
import { McpClientManager } from '../mcp/mcpClient';
import { startMcpHttpServer, startMcpServer } from '../mcp/mcpServer';
import { applyGitHubReleaseUpdate, checkForGitHubReleaseUpdate } from '../../core/selfUpdater';
import { setGlobalOtelExporter } from '../../core/telemetry';
import { CliHostAdapter } from './cliHostAdapter';

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('-')) {
    return args[idx + 1];
  }
  return undefined;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      [
        'Usage: billes-harness ["Describe your Salesforce feature request"] [options]',
        '',
        'Options:',
        '  --ui                      Launch the visual Web UI widget in your browser',
        '  --project <path>          Path to the target Salesforce DX project folder',
        '  --file <path>             Attach a CSV/JSON/MD/TXT context file for Business Developer (repeatable)',
        '  --resume <specId>         Resume an existing open/aborted/failed spec by ID',
        '  --resume-from <target>    Time-travel resume from a specific stage, role, or WorkPackage ID (e.g. dev-1, tester)',
        '  --dev-org, --org <alias>  Shared development sandbox org alias or username',
        '  --base-branch <branch>    Base Git branch to create the feature branch from',
        '  --worktree                Run pipeline inside an isolated Git worktree (.harness/worktrees/<specId>/)' ,
        '  --provider <name>         LLM provider: copilot (default), anthropic, openai, or gemini',
        '  --model <id>              Override model ID for all agent tiers',
        '  --skip-tests              Skip Tester swarm and Apex test execution',
        '  --record                  Record LLM responses and file writes to .harness/recordings',
        '  --yes, -y                 Auto-approve intermediate spec/plan gates',
        '  --help, -h                Show this help message',
        '',
        'Commands:',
        '  billes-harness ui                 Open the visual browser UI widget',
        '  billes-harness mcp [--http]       Start MCP 2025-06-18 server (stdio default, or Streamable HTTP with --http --port <port>)',
        '  billes-harness specs              List open and completed specs in this project',
        '  billes-harness rollback [runId]   Reverse-deploy a pre-deploy snapshot (supports --dry-run, --org)',
        '  billes-harness blast-radius <q>   Analyze local + Tooling API metadata dependency blast radius',
        '  billes-harness eval [--trials k]  Run the Billes Agent Harness benchmark evaluation suite (pass@k & pass^k)',
        '  billes-harness eval --replay <p>  Re-run a recorded run against evals with current model/skills',
        '  billes-harness eval --list        List all available Salesforce benchmark scenarios',
        '  billes-harness update [--check]   Check for and install the latest GitHub Release',
        '  billes-harness                    Start in interactive terminal mode',
      ].join('\n')
    );
    return;
  }

  if (args[0] === 'update') {
    const checkOnly = args.includes('--check');
    if (checkOnly) {
      const status = await checkForGitHubReleaseUpdate();
      if (status.updateAvailable) {
        console.log(
          `Update available: v${status.currentVersion} -> v${status.latestVersion} (${status.releaseUrl})`
        );
        console.log('Run "billes-harness update" to install.');
      } else {
        console.log(`Billes Agent Harness is up to date (v${status.currentVersion}).`);
      }
      return;
    }

    console.log('Checking GitHub Releases for updates...');
    const result = await applyGitHubReleaseUpdate();
    console.log(result.message);
    if (result.dependenciesUpdated) {
      console.log('Updated production dependencies via npm install --omit=dev.');
    }
    return;
  }

  if (args[0] === 'mcp') {
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const workspaceRoot = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    if (args.includes('--http')) {
      const port = Number(getFlagValue(args, '--port') || '3333') || 3333;
      const host = getFlagValue(args, '--host') ?? '127.0.0.1';
      const handle = await startMcpHttpServer(workspaceRoot, { port, host });
      console.log(`Billes Agent Harness MCP 2025-06-18 Streamable HTTP server listening at ${handle.url}`);
      await new Promise<void>((resolve) => {
        const shutdown = () => {
          void handle.close().then(resolve);
        };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
      });
      return;
    }
    await startMcpServer(workspaceRoot);
    return;
  }

  if (args[0] === 'specs') {
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const specs = await listSpecSessions(targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd());
    if (specs.length === 0) {
      console.log('No saved specs found in this workspace.');
      return;
    }
    for (const s of specs) {
      console.log(`[${s.status.toUpperCase()}] ${s.id} (${s.currentStage}) — ${s.featureTitle}`);
    }
    return;
  }

  if (args[0] === 'rollback') {
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const ws = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const runId = args[1] && !args[1].startsWith('-') ? args[1] : undefined;
    if (!runId) {
      const manifests = await listRollbackSnapshots(ws);
      if (manifests.length === 0) {
        console.log('No rollback snapshots found in .harness/rollback/.');
        return;
      }
      for (const m of manifests) {
        console.log(`- ${m.runId} (org: ${m.targetOrg}, files: ${m.files.length}, created: ${m.createdAt})`);
      }
      return;
    }
    const targetOrg = getFlagValue(args, '--org') ?? getFlagValue(args, '--dev-org');
    const dryRun = args.includes('--dry-run');
    const res = await executeRollbackSnapshot(ws, runId, { targetOrg, dryRun });
    console.log(res.message);
    if (!res.success) process.exitCode = 1;
    return;
  }

  if (args[0] === 'blast-radius') {
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const ws = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const devOrgArg = getFlagValue(args, '--dev-org') ?? getFlagValue(args, '--org');
    const hints = args.slice(1).filter((a) => !a.startsWith('-'));
    const blast = await analyzeFeatureBlastRadius(ws, hints, devOrgArg);
    console.log(formatBlastRadiusForPrompt(blast) || 'No matching metadata dependencies found.');
    return;
  }

  if (args[0] === 'eval') {
    if (args.includes('--list')) {
      console.log('Available Billes Agent Harness Benchmark Scenarios:\n');
      for (const s of EVAL_SCENARIOS) {
        console.log(`  - ${s.id} [${s.domain}]: ${s.title}`);
        console.log(`      ${s.featureRequest}\n`);
      }
      return;
    }

    const replayArg = getFlagValue(args, '--replay');
    if (replayArg) {
      const providerFlag = getFlagValue(args, '--provider');
      const evalModel = getFlagValue(args, '--model');
      const offlineReplay = args.includes('--offline');
      const cfg = await loadHarnessConfig(process.cwd()).catch(() => undefined);
      const provider = resolveProviderName(providerFlag, cfg?.provider);
      const replayRes = await runWhatIfEvalReplay({
        recordingPath: path.resolve(process.cwd(), replayArg),
        provider,
        modelOverride: evalModel,
        offlineReplay,
        onProgress: (msg) => console.log(`\x1b[36m${msg}\x1b[0m`),
      });
      console.log('\n' + formatEvalScorecardMarkdown(replayRes.report));
      return;
    }

    const providerFlag = getFlagValue(args, '--provider');
    const evalModel = getFlagValue(args, '--model');
    const evalOrg = getFlagValue(args, '--dev-org') ?? getFlagValue(args, '--org');
    const scenarioArg = getFlagValue(args, '--scenario');
    const outArg = getFlagValue(args, '--out');
    const trialsArg = Number(getFlagValue(args, '--trials') || '1');
    const trials = Number.isFinite(trialsArg) && trialsArg >= 1 ? Math.floor(trialsArg) : 1;
    const strict = args.includes('--strict');
    const cfg = await loadHarnessConfig(process.cwd()).catch(() => undefined);
    const provider = resolveProviderName(providerFlag, cfg?.provider);
    const scenarioIds = scenarioArg
      ? scenarioArg
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const outputDir = outArg ? path.resolve(process.cwd(), outArg) : path.join(process.cwd(), '.harness', 'evals');

    const { report, jsonPath, markdownPath } = await runEvalSuite({
      scenarioIds,
      provider,
      modelOverride: evalModel,
      devOrg: evalOrg,
      outputDir,
      trials,
      onProgress: (msg) => console.log(`\x1b[36m${msg}\x1b[0m`),
    });

    console.log('\n' + formatEvalScorecardMarkdown(report));
    if (markdownPath && jsonPath) {
      console.log(`Scorecard saved to:\n  - ${markdownPath}\n  - ${jsonPath}`);
    }
    if (strict && report.passedScenarios < report.totalScenarios) {
      process.exitCode = 1;
    }
    return;
  }

  const providerFlag = getFlagValue(args, '--provider');
  const modelOverride = getFlagValue(args, '--model');
  const projectDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
  const workspaceRoot = projectDir ? path.resolve(process.cwd(), projectDir) : process.cwd();
  const isUiMode = args[0] === 'ui' || args.includes('--ui');
  if (isUiMode) {
    let uiWorkspaceRoot = workspaceRoot;
    if (projectDir) {
      await saveLastWorkspaceRoot(uiWorkspaceRoot).catch(() => {});
    } else {
      const hasSfdxProject = await fs
        .access(path.join(workspaceRoot, 'sfdx-project.json'))
        .then(() => true)
        .catch(() => false);
      if (hasSfdxProject) {
        await saveLastWorkspaceRoot(uiWorkspaceRoot).catch(() => {});
      } else {
        const lastSaved = await loadLastWorkspaceRoot();
        if (lastSaved) {
          uiWorkspaceRoot = lastSaved;
        }
      }
    }

    const portFlag = Number(getFlagValue(args, '--port') || '0') || undefined;
    const noOpen = args.includes('--no-open');
    const { url, close } = await startWebUiServer(uiWorkspaceRoot, {
      port: portFlag,
      providerOverride: providerFlag,
      modelOverride,
      openBrowser: !noOpen,
    });
    console.log(`\nBilles Agent Harness Visual UI running at ${url}`);
    console.log('Press Ctrl+C to stop the server.\n');
    await new Promise<void>((resolve) => {
      const shutdown = () => {
        close();
        resolve();
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });
    return;
  }

  const autoApprove = args.includes('--yes') || args.includes('-y');
  const skipTests = args.includes('--skip-tests');
  const recordRun = args.includes('--record');
  const useWorktrees = args.includes('--worktree');
  const devOrg = getFlagValue(args, '--dev-org') ?? getFlagValue(args, '--org');
  const baseBranch = getFlagValue(args, '--base-branch');
  const resumeSpecId = getFlagValue(args, '--resume');
  const resumeFrom = getFlagValue(args, '--resume-from');

  const attachedFiles: AttachedContextFile[] = [];
  const consumedIndexes = new Set<number>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (
      ['--dev-org', '--org', '--base-branch', '--provider', '--model', '--resume', '--resume-from', '--project', '--cwd'].includes(arg)
    ) {
      consumedIndexes.add(i);
      if (i + 1 < args.length) consumedIndexes.add(i + 1);
    } else if (arg === '--file') {
      consumedIndexes.add(i);
      if (i + 1 < args.length) {
        const relOrAbs = args[i + 1];
        consumedIndexes.add(i + 1);
        const fullPath = path.resolve(workspaceRoot, relOrAbs);
        const content = await fs.readFile(fullPath, 'utf-8');
        attachedFiles.push({ name: path.basename(relOrAbs), content });
      }
    }
  }

  let featureRequest = args
    .filter((arg, idx) => !arg.startsWith('-') && !consumedIndexes.has(idx))
    .join(' ')
    .trim();

  const harnessConfig = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
  const usageTracker = new UsageTracker({
    maxCreditsPerRun: harnessConfig?.budgets?.maxCreditsPerRun,
    maxTokensPerRun: harnessConfig?.budgets?.maxTokensPerRun,
    otlpEndpoint: harnessConfig?.telemetry?.otlpEndpoint,
    otlpHeaders: harnessConfig?.telemetry?.otlpHeaders,
    serviceName: harnessConfig?.telemetry?.serviceName,
  });
  setGlobalOtelExporter(usageTracker.getOtelExporter());

  const mcpManager = new McpClientManager(workspaceRoot, {
    sandbox: harnessConfig?.sandbox,
  });
  await mcpManager.start().catch(() => {});

  const activeProviderName = resolveProviderName(providerFlag, harnessConfig?.provider);
  let adapter: CliHostAdapter;
  const provider = createUnifiedLlmProvider({
    provider: activeProviderName,
    modelOverride,
    tierModels: harnessConfig?.models,
    maxAgentTurns: harnessConfig?.budgets?.maxAgentTurns,
    sandbox: harnessConfig?.sandbox,
    workingDirectory: workspaceRoot,
    onModelSelected: ({ tier, model, meta }) => {
      adapter?.onModelUsed({
        role: meta?.role ?? 'unknown',
        packageId: meta?.packageId,
        tier,
        model,
        timestamp: new Date().toISOString(),
      });
    },
    onUsage: (u) => {
      usageTracker.recordUsage({ ...u, provider: activeProviderName });
    },
  });
  adapter = new CliHostAdapter(
    workspaceRoot,
    devOrg,
    baseBranch,
    autoApprove,
    provider,
    skipTests,
    (ev) => {
      if (ev.status === 'running') {
        usageTracker.recordToolCall(ev.role, ev.packageId);
      }
    },
    (role) => mcpManager.getTools(role)
  );
  adapter.useWorktrees = useWorktrees;

  if (!featureRequest && !resumeSpecId) {
    featureRequest = await adapter.promptInput(
      'Billes Agent Harness',
      'Describe the Salesforce feature or change you want to build:',
      { requireHuman: true }
    );
  }

  const recorder = recordRun ? createRunRecorder(adapter, featureRequest) : undefined;
  const effectiveAdapter = recorder ? recorder.adapter : adapter;

  try {
    await runHarnessPipeline(featureRequest, effectiveAdapter, {
      attachedFiles: attachedFiles.length > 0 ? attachedFiles : undefined,
      resumeSpecId,
      resumeFrom,
      useWorktrees,
    });
  } finally {
    await usageTracker.flushTelemetry().catch(() => {});
    setGlobalOtelExporter(undefined);
    await mcpManager.close().catch(() => {});
    if (recorder) {
      const savedPath = await recorder.save().catch(() => undefined);
      if (savedPath) {
        console.log(`\nRun recording saved to: ${savedPath}`);
      }
    }
    const summary = usageTracker.getSummary();
    if (summary.totalCalls > 0) {
      console.log(
        `\nUsage Summary: ${summary.totalInputTokens} input (${summary.totalCacheReadTokens} cached) / ${summary.totalOutputTokens} output tokens, ${summary.totalAiCredits.toFixed(4)} AI credits across ${summary.totalCalls} LLM call(s).`
      );
    }
    await provider.dispose();
  }
}

main().catch((err) => {
  console.error('\x1b[31mError:\x1b[0m', err instanceof Error ? err.message : err);
  process.exit(1);
});
