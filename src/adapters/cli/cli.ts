import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getProjectDataDir } from '../../core/harnessPaths';
import { loadHarnessConfig, saveHarnessConfig } from '../../config/schemas/qualityConfig';
import { normalizeAgentRole } from '../../core/specStore';
import { analyzeFeatureBlastRadius, formatBlastRadiusForPrompt } from '../../core/dependencyGraph';
import { executeRollbackSnapshot, listRollbackSnapshots } from '../../core/rollbackSnapshot';
import { createRunRecorder } from '../../core/runRecorder';
import { runHarnessPipeline } from '../../core/harnessOrchestrator';
import { AttachedContextFile, listSpecSessions } from '../../core/specStore';
import { UsageTracker } from '../../core/usageTracker';
import { EVAL_SCENARIOS } from '../../evals/scenarios';
import { formatEvalScorecardMarkdown, runEvalSuite, runWhatIfEvalReplay } from '../../evals/evalRunner';
import { runSelfHealingPass } from '../../self-healing/index';
import { createUnifiedLlmProvider, resolveProviderName } from '../../providers/providerFactory';
import { loadLastWorkspaceRoot, saveLastWorkspaceRoot } from '../../core/uiStateStore';
import { startWebUiServer } from '../ui/webUiServer';
import {
  McpClientManager,
  deleteMcpServerConfig,
  loadAllMcpServerConfigs,
  testMcpServerConnection,
} from '../mcp/mcpClient';
import { startMcpHttpServer, startMcpServer } from '../mcp/mcpServer';
import { startRustBridge } from '../rust/rustBridge';
import { startRpcServer } from '../rpc/rpcServer';
import { applyGitHubReleaseUpdate, checkForGitHubReleaseUpdate } from '../../core/selfUpdater';
import { setGlobalOtelExporter } from '../../core/telemetry';
import {
  cancelJob,
  enqueueJob,
  ingestInboxSpecs,
  listJobs,
  readJobLog,
  retryJob,
} from '../../core/jobQueue';
import { FactoryWorkerPool } from '../../core/workerPool';
import { getChangedFilesBetweenBranches, getDeletedFilesBetweenBranches } from '../../tools/gitTools';
import { execGit } from '../../utils/processRunner';
import { generateManifestSummary } from '../../utils/sfdxProject';
import { CliHostAdapter } from './cliHostAdapter';
import { runTerminalChat } from './terminalChat';

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('-')) {
    return args[idx + 1];
  }
  return undefined;
}

export function parseCliJsonFlag(args: string[]): boolean {
  return args.includes('--json');
}

export function formatCliSubcommandJson(payload: unknown): string {
  return JSON.stringify(payload, null, 2);
}

export function getConfigValueByPath(
  config: Record<string, unknown>,
  keyPath: string
): { found: boolean; value: unknown } {
  const parts = keyPath.split('.').filter(Boolean);
  if (parts.length === 0) {
    return { found: false, value: undefined };
  }
  let cur: unknown = config;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object' || !(part in (cur as Record<string, unknown>))) {
      return { found: false, value: undefined };
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return { found: true, value: cur };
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
        '  --no-salesforce           Disable Salesforce skills, org prompts, and Deploy Manager for this run',
        '  --no-agentforce           Disable Agentforce DX skills and run_agent_tests for this run',
        '  --provider <name>         LLM provider: copilot (default), anthropic, openai, or gemini',
        '  --model <id>              Override model ID for all agent tiers',
        '  --skip-tests              Skip Tester swarm and Apex test execution',
        '  --record                  Record LLM responses and file writes to .harness/recordings',
        '  --yes, -y                 Auto-approve intermediate spec/plan gates',
        '  --mode=rpc, --json-stream Start NDJSON RPC sidecar mode on stdin/stdout',
        '  --help, -h                Show this help message',
        '',
        'Commands:',
        '  billes-harness                    Start interactive terminal AI CLI (Copilot/Claude-style)',
        '  billes-harness chat [prompt]      Start interactive terminal AI chat (/ commands, @/# mentions, MCP tools)',
        '  billes-harness sdd ["request"]    Run the 6-agent SDD pipeline (or pass a prompt directly)',
        '  billes-harness ui                 Open the visual browser UI widget',
        '  billes-harness config [get|set]   View or update .harness/harness.config.json (e.g. set features.salesforce false)',
        '  billes-harness mcp [list|test]    List/test outbound MCP servers, or start inbound MCP 2025-06-18 server (--http)',
        '  billes-harness specs              List open and completed specs in this project',
        '  billes-harness rollback [runId]   Reverse-deploy a pre-deploy snapshot (supports --dry-run, --org)',
        '  billes-harness manifest [opts]    Generate package.xml & destructiveChangesPost.xml (--base-branch, --out, --json)',
        '  billes-harness blast-radius <q>   Analyze local + Tooling API metadata dependency blast radius',
        "  billes-harness eval [--trials k]  Run the Bille's Agent Harness benchmark evaluation suite (pass@k & pass^k)",
        '  billes-harness eval --replay <p>  Re-run a recorded run against evals with current model/skills',
        '  billes-harness eval --list        List all available Salesforce benchmark scenarios',
        '  billes-harness enqueue <spec>     Enqueue a spec file (.md) or prompt for background factory workers',
        '  billes-harness worker [--once]    Start background factory worker pool (--concurrency <n>)',
        '  billes-harness jobs [ingest|...]  List, ingest inbox, retry, cancel, or inspect factory jobs',
        '  billes-harness heal --recording <path> [--min-occurrences <n>] [--dry-run]  Run evidence-gated self-healing pass',
        '  billes-harness update [--check]   Check for and install the latest GitHub Release',
      ].join('\n')
    );
    return;
  }

  if (args.includes('--mode=rpc') || args.includes('--json-stream') || getFlagValue(args, '--mode') === 'rpc') {
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const workspaceRoot = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const providerFlag = getFlagValue(args, '--provider');
    const modelOverride = getFlagValue(args, '--model');
    const rpc = startRpcServer({
      workspaceRoot,
      providerOverride: providerFlag,
      modelOverride,
    });
    await rpc.done;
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
        console.log(`Bille's Agent Harness is up to date (v${status.currentVersion}).`);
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

  if (args[0] === 'bridge') {
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const workspaceRoot = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const providerFlag = getFlagValue(args, '--provider');
    const modelOverride = getFlagValue(args, '--model');
    const bridge = startRustBridge({
      workspaceRoot,
      providerOverride: providerFlag,
      modelOverride,
    });
    const shutdown = () => bridge.close();
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    await bridge.done;
    return;
  }

  if (args[0] === 'mcp') {
    const jsonMode = parseCliJsonFlag(args);
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const workspaceRoot = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const sub = args[1];

    if (sub === 'list') {
      const servers = await loadAllMcpServerConfigs(workspaceRoot, { interpolate: false });
      if (jsonMode) {
        console.log(formatCliSubcommandJson({ servers }));
        return;
      }
      if (servers.length === 0) {
        console.log('No MCP servers configured in .mcp.json or .vscode/mcp.json.');
        return;
      }
      for (const s of servers) {
        const target = s.transport === 'http' ? s.url : `${s.command} ${(s.args || []).join(' ')}`.trim();
        console.log(`${s.disabled ? '[paused]' : '[active]'} ${s.name} (${s.transport}) -> ${target}`);
      }
      return;
    }

    if (sub === 'test') {
      const name = args[2] && !args[2].startsWith('-') ? args[2] : undefined;
      const cfg = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
      const servers = name ? [{ name }] : await loadAllMcpServerConfigs(workspaceRoot, { interpolate: true });
      if (servers.length === 0) {
        console.log('No MCP servers configured to test.');
        return;
      }
      for (const s of servers) {
        const res = await testMcpServerConnection(workspaceRoot, s.name, { sandbox: cfg?.sandbox });
        console.log(
          res.ok
            ? `✔ ${s.name}: connected (${res.toolCount} tool(s): ${res.tools.join(', ')})`
            : `✖ ${s.name}: ${res.error || 'failed'}`
        );
      }
      return;
    }

    if (sub === 'remove' && args[2]) {
      const res = await deleteMcpServerConfig(workspaceRoot, args[2]);
      console.log(res.deleted ? `Removed "${args[2]}" from .mcp.json.` : `MCP server "${args[2]}" not found in .mcp.json.`);
      return;
    }

    if (args.includes('--http')) {
      const port = Number(getFlagValue(args, '--port') || '3333') || 3333;
      const host = getFlagValue(args, '--host') ?? '127.0.0.1';
      const authToken = getFlagValue(args, '--auth-token') ?? process.env.BILLES_MCP_AUTH_TOKEN;
      const handle = await startMcpHttpServer(workspaceRoot, { port, host, authToken });
      console.log(`Bille's Agent Harness MCP 2025-06-18 Streamable HTTP server listening at ${handle.url}`);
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

  if (args[0] === 'enqueue') {
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const ws = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const baseBranch = getFlagValue(args, '--base-branch');
    const devOrg = getFlagValue(args, '--dev-org') ?? getFlagValue(args, '--org');
    const providerFlag = getFlagValue(args, '--provider');
    const modelOverride = getFlagValue(args, '--model');
    const titleFlag = getFlagValue(args, '--title');
    const priorityRaw = getFlagValue(args, '--priority');
    const priority = priorityRaw ? Number(priorityRaw) || 0 : 0;

    const valueFlags = new Set([
      '--project',
      '--cwd',
      '--base-branch',
      '--dev-org',
      '--org',
      '--provider',
      '--model',
      '--title',
      '--priority',
    ]);
    const positional: string[] = [];
    for (let i = 1; i < args.length; i++) {
      if (valueFlags.has(args[i])) {
        i += 1;
        continue;
      }
      if (!args[i].startsWith('-')) {
        positional.push(args[i]);
      }
    }
    const rawTarget = positional.join(' ').trim();
    if (!rawTarget) {
      console.error('Usage: billes-harness enqueue <spec.md | "feature request">');
      process.exitCode = 1;
      return;
    }

    let featureRequest = rawTarget;
    let specPath: string | undefined;
    if (positional.length === 1) {
      const candidatePath = path.resolve(ws, positional[0]);
      const exists = await fs
        .stat(candidatePath)
        .then((s) => s.isFile())
        .catch(() => false);
      if (exists) {
        featureRequest = await fs.readFile(candidatePath, 'utf-8');
        specPath = path.relative(ws, candidatePath).replace(/\\/g, '/');
      }
    }

    const job = await enqueueJob(ws, {
      title: titleFlag,
      featureRequest,
      specPath,
      baseBranch,
      devOrg,
      provider: providerFlag,
      model: modelOverride,
      autoApproveSpec: true,
      priority,
    });
    console.log(`Enqueued factory job ${job.id}: "${job.title}"`);
    return;
  }

  if (args[0] === 'jobs') {
    const jsonMode = parseCliJsonFlag(args);
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const ws = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const sub = args[1] && !args[1].startsWith('-') ? args[1] : undefined;

    if (sub === 'ingest') {
      const cfg = await loadHarnessConfig(ws).catch(() => undefined);
      const ingested = await ingestInboxSpecs(ws, {
        inboxDir: cfg?.factory?.inboxDir,
        baseBranch: cfg?.autonomy?.defaultBaseBranch,
      });
      console.log(`Ingested ${ingested.length} spec(s) from inbox.`);
      for (const j of ingested) {
        console.log(`  + ${j.id}: ${j.title}`);
      }
      return;
    }

    if (sub === 'retry' && args[2]) {
      const updated = await retryJob(ws, args[2]);
      console.log(updated ? `Re-queued job ${updated.id}` : `Job "${args[2]}" not found.`);
      return;
    }

    if (sub === 'cancel' && args[2]) {
      const updated = await cancelJob(ws, args[2]);
      console.log(updated ? `Cancelled job ${updated.id}` : `Job "${args[2]}" not found.`);
      return;
    }

    if (sub === 'logs' && args[2]) {
      const log = await readJobLog(ws, args[2]);
      console.log(log || `No logs found for job "${args[2]}".`);
      return;
    }

    const jobs = await listJobs(ws);
    if (jsonMode) {
      console.log(formatCliSubcommandJson({ jobs }));
      return;
    }
    if (jobs.length === 0) {
      console.log('No factory jobs in queue.');
      return;
    }
    for (const j of jobs) {
      const prPart = j.prUrl ? ` | PR: ${j.prUrl}` : '';
      const errPart = j.error ? ` | Error: ${j.error}` : '';
      console.log(`[${j.status.toUpperCase()}] ${j.id} — ${j.title}${prPart}${errPart}`);
    }
    return;
  }

  if (args[0] === 'worker') {
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const ws = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const cfg = await loadHarnessConfig(ws).catch(() => undefined);
    const concurrencyRaw = getFlagValue(args, '--concurrency');
    const concurrency = concurrencyRaw
      ? Number(concurrencyRaw) || 2
      : cfg?.factory?.concurrency ?? 2;
    const providerFlag = getFlagValue(args, '--provider');
    const modelOverride = getFlagValue(args, '--model');
    const defaultDevOrg = getFlagValue(args, '--dev-org') ?? getFlagValue(args, '--org');
    const once = args.includes('--once');

    const pool = new FactoryWorkerPool({
      workspaceRoot: ws,
      concurrency,
      pollIntervalMs: cfg?.factory?.pollIntervalMs ?? 5000,
      defaultDevOrg,
      providerOverride: providerFlag,
      modelOverride,
      once,
      onLog: (msg) => process.stdout.write(msg),
    });

    const shutdown = () => {
      void pool.stop();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);

    pool.start();
    await pool.waitForCompletion();
    return;
  }

  if (args[0] === 'specs') {
    const jsonMode = parseCliJsonFlag(args);
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const specs = await listSpecSessions(targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd());
    if (jsonMode) {
      console.log(formatCliSubcommandJson({ specs }));
      return;
    }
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
    const jsonMode = parseCliJsonFlag(args);
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const ws = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const runId = args[1] && !args[1].startsWith('-') ? args[1] : undefined;
    if (!runId) {
      const manifests = await listRollbackSnapshots(ws);
      if (jsonMode) {
        console.log(formatCliSubcommandJson({ snapshots: manifests }));
        return;
      }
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

  if (args[0] === 'manifest') {
    const jsonMode = parseCliJsonFlag(args);
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const ws = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const baseBranch = getFlagValue(args, '--base-branch');
    const outArg = getFlagValue(args, '--out');
    const apiVersion = getFlagValue(args, '--api-version');

    let changedFiles: string[] = [];
    let deletedFiles: string[] = [];

    if (baseBranch) {
      [changedFiles, deletedFiles] = await Promise.all([
        getChangedFilesBetweenBranches(ws, baseBranch, { diffFilter: 'ACMR' }),
        getDeletedFilesBetweenBranches(ws, baseBranch),
      ]);
    } else {
      const parseLines = (stdout: string) =>
        stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
      const [unstagedChanged, stagedChanged, untracked, unstagedDeleted, stagedDeleted] = await Promise.all([
        execGit(['diff', '--name-only', '--diff-filter=ACMR'], ws).catch(() => ({ exitCode: 1, stdout: '', stderr: '' })),
        execGit(['diff', '--cached', '--name-only', '--diff-filter=ACMR'], ws).catch(() => ({ exitCode: 1, stdout: '', stderr: '' })),
        execGit(['ls-files', '--others', '--exclude-standard'], ws).catch(() => ({ exitCode: 1, stdout: '', stderr: '' })),
        execGit(['diff', '--name-only', '--diff-filter=D'], ws).catch(() => ({ exitCode: 1, stdout: '', stderr: '' })),
        execGit(['diff', '--cached', '--name-only', '--diff-filter=D'], ws).catch(() => ({ exitCode: 1, stdout: '', stderr: '' })),
      ]);

      const delSet = new Set<string>([
        ...(unstagedDeleted.exitCode === 0 ? parseLines(unstagedDeleted.stdout) : []),
        ...(stagedDeleted.exitCode === 0 ? parseLines(stagedDeleted.stdout) : []),
      ]);
      const chgSet = new Set<string>([
        ...(unstagedChanged.exitCode === 0 ? parseLines(unstagedChanged.stdout) : []),
        ...(stagedChanged.exitCode === 0 ? parseLines(stagedChanged.stdout) : []),
        ...(untracked.exitCode === 0 ? parseLines(untracked.stdout) : []),
      ]);
      for (const d of delSet) {
        chgSet.delete(d);
      }
      changedFiles = Array.from(chgSet);
      deletedFiles = Array.from(delSet);
    }

    const summary = await generateManifestSummary(ws, { changedFiles, deletedFiles, apiVersion });

    let packageXmlPath: string | undefined;
    let destructiveChangesPostPath: string | undefined;
    if (outArg) {
      const outDir = path.resolve(process.cwd(), outArg);
      await fs.mkdir(outDir, { recursive: true });
      if (summary.packageXml) {
        packageXmlPath = path.join(outDir, 'package.xml');
        await fs.writeFile(packageXmlPath, summary.packageXml, 'utf-8');
      }
      if (summary.destructiveChangesPostXml) {
        destructiveChangesPostPath = path.join(outDir, 'destructiveChangesPost.xml');
        await fs.writeFile(destructiveChangesPostPath, summary.destructiveChangesPostXml, 'utf-8');
      }
    }

    if (jsonMode) {
      console.log(
        formatCliSubcommandJson({
          ...summary,
          ...(packageXmlPath ? { packageXmlPath } : {}),
          ...(destructiveChangesPostPath ? { destructiveChangesPostPath } : {}),
        })
      );
      return;
    }

    const lines: string[] = [
      `Salesforce Manifest Summary (API v${summary.apiVersion}):`,
      `  Included components : ${summary.includedCount}`,
      `  Deleted components  : ${summary.deletedCount}`,
      `  Unmapped files      : ${summary.unmappedFiles.length}`,
    ];
    if (packageXmlPath) {
      lines.push(`  Wrote package.xml   : ${packageXmlPath}`);
    }
    if (destructiveChangesPostPath) {
      lines.push(`  Wrote destructive   : ${destructiveChangesPostPath}`);
    }
    if (summary.unmappedFiles.length > 0) {
      lines.push('  Unmapped file paths :');
      for (const f of summary.unmappedFiles) {
        lines.push(`    - ${f}`);
      }
    }
    console.log(lines.join('\n'));
    return;
  }

  if (args[0] === 'blast-radius') {
    const jsonMode = parseCliJsonFlag(args);
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const ws = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const devOrgArg = getFlagValue(args, '--dev-org') ?? getFlagValue(args, '--org');
    const valueFlags = new Set(['--project', '--cwd', '--dev-org', '--org']);
    const hints: string[] = [];
    for (let i = 1; i < args.length; i++) {
      if (valueFlags.has(args[i])) {
        i += 1;
        continue;
      }
      if (!args[i].startsWith('-')) {
        hints.push(args[i]);
      }
    }
    const blast = await analyzeFeatureBlastRadius(ws, hints, devOrgArg);
    if (jsonMode) {
      console.log(formatCliSubcommandJson(blast));
      return;
    }
    console.log(formatBlastRadiusForPrompt(blast) || 'No matching metadata dependencies found.');
    return;
  }

  if (args[0] === 'eval') {
    const jsonMode = parseCliJsonFlag(args);
    if (args.includes('--list')) {
      if (jsonMode) {
        console.log(
          formatCliSubcommandJson({
            scenarios: EVAL_SCENARIOS.map((s) => ({
              id: s.id,
              domain: s.domain,
              title: s.title,
              featureRequest: s.featureRequest,
            })),
          })
        );
        return;
      }
      console.log("Available Bille's Agent Harness Benchmark Scenarios:\n");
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
    const outputDir = outArg ? path.resolve(process.cwd(), outArg) : getProjectDataDir(process.cwd(), 'evals');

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

  if (args[0] === 'heal') {
    const recordingArg = getFlagValue(args, '--recording');
    if (!recordingArg) {
      console.error('Error: --recording <path> is required for `billes-harness heal`.');
      process.exit(1);
    }
    const minOccArg = getFlagValue(args, '--min-occurrences');
    const minOccurrences = minOccArg ? Math.max(1, Number.parseInt(minOccArg, 10) || 2) : undefined;
    const dryRun = args.includes('--dry-run');
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const repoRoot = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const recordingPath = path.resolve(process.cwd(), recordingArg);

    const summary = await runSelfHealingPass({
      repoRoot,
      recordingPath,
      minOccurrences,
      dryRun,
      onProgress: (msg) => console.log(`\x1b[36m${msg}\x1b[0m`),
    });

    console.log(
      [
        `\nSelf-Healing Pass Complete${dryRun ? ' (DRY RUN)' : ''}:`,
        `  Recurring signatures detected : ${summary.signaturesDetected}`,
        `  Proposals generated           : ${summary.proposalsGenerated}`,
        `  Proposals approved            : ${summary.proposalsApproved}`,
        ...(summary.stagedFiles.length > 0
          ? ['  Staged for human review       :', ...summary.stagedFiles.map((f) => `    - ${f}`)]
          : []),
      ].join('\n')
    );
    return;
  }

  if (args[0] === 'config') {
    const jsonMode = parseCliJsonFlag(args);
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const workspaceRoot = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const cfg = await loadHarnessConfig(workspaceRoot);
    if (args[1] === 'get' && args[2] && !args[2].startsWith('-')) {
      const key = args[2];
      const { found, value } = getConfigValueByPath(cfg as unknown as Record<string, unknown>, key);
      if (jsonMode) {
        console.log(formatCliSubcommandJson({ key, found, value: found ? value : null }));
        return;
      }
      if (!found) {
        console.error(`Config key "${key}" not found.`);
        process.exitCode = 1;
        return;
      }
      console.log(typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : String(value));
      return;
    }
    if (args[1] === 'set' && args[2] && args[3] !== undefined) {
      const key = args[2];
      const rawVal = args[3];
      const parsedVal = rawVal === 'true' ? true : rawVal === 'false' ? false : rawVal;
      const next = structuredClone(cfg) as Record<string, unknown>;
      const parts = key.split('.');
      let cur: Record<string, unknown> = next;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
        cur = cur[parts[i]] as Record<string, unknown>;
      }
      cur[parts[parts.length - 1]] = parsedVal;
      const saved = await saveHarnessConfig(workspaceRoot, next);
      if (jsonMode) {
        console.log(formatCliSubcommandJson({ key, value: parsedVal, features: saved.features, provider: saved.provider }));
        return;
      }
      console.log(`Saved ${key} = ${JSON.stringify(parsedVal)}`);
      console.log(JSON.stringify({ features: saved.features, provider: saved.provider }, null, 2));
      return;
    }
    console.log(formatCliSubcommandJson(cfg));
    return;
  }

  if (args[0] === 'chat') {
    const targetDir = getFlagValue(args, '--project') ?? getFlagValue(args, '--cwd');
    const workspaceRoot = targetDir ? path.resolve(process.cwd(), targetDir) : process.cwd();
    const providerFlag = getFlagValue(args, '--provider');
    const modelOverride = getFlagValue(args, '--model');
    const agentArg = getFlagValue(args, '--agent');
    const initialMode = args.includes('--ask') ? 'ask' : 'agent';
    const continueLast = args.includes('--continue') || args.includes('-c');
    const autoApprove = args.includes('--yes') || args.includes('-y');
    const classicMode = args.includes('--classic');
    const initialFiles: Array<{ name: string; content: string }> = [];
    const consumed = new Set<number>([0]);
    for (let i = 1; i < args.length; i++) {
      if (['--project', '--cwd', '--provider', '--model', '--agent'].includes(args[i])) {
        consumed.add(i);
        if (i + 1 < args.length) consumed.add(i + 1);
      } else if (args[i] === '--file' && i + 1 < args.length) {
        consumed.add(i);
        consumed.add(i + 1);
        const content = await fs.readFile(path.resolve(workspaceRoot, args[i + 1]), 'utf-8');
        initialFiles.push({ name: path.basename(args[i + 1]), content });
      }
    }
    const oneShotPrompt = args
      .filter((a, idx) => !a.startsWith('-') && !consumed.has(idx))
      .join(' ')
      .trim() || undefined;

    await runTerminalChat({
      workspaceRoot,
      providerFlag,
      modelOverride,
      initialMode,
      initialAgent: normalizeAgentRole(agentArg),
      initialFiles,
      oneShotPrompt,
      continueLast,
      autoApprove,
      classicMode,
    });
    return;
  }

  const isExplicitSdd = args[0] === 'sdd' || args[0] === 'run';
  const sddArgs = isExplicitSdd ? args.slice(1) : args;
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
    console.log(`\nBille's Agent Harness Visual UI running at ${url}`);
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
  for (let i = 0; i < sddArgs.length; i++) {
    const arg = sddArgs[i];
    if (
      ['--dev-org', '--org', '--base-branch', '--provider', '--model', '--resume', '--resume-from', '--project', '--cwd', '--agent'].includes(arg)
    ) {
      consumedIndexes.add(i);
      if (i + 1 < sddArgs.length) consumedIndexes.add(i + 1);
    } else if (arg === '--file') {
      consumedIndexes.add(i);
      if (i + 1 < sddArgs.length) {
        const relOrAbs = sddArgs[i + 1];
        consumedIndexes.add(i + 1);
        const fullPath = path.resolve(workspaceRoot, relOrAbs);
        const content = await fs.readFile(fullPath, 'utf-8');
        attachedFiles.push({ name: path.basename(relOrAbs), content });
      }
    }
  }

  let featureRequest = sddArgs
    .filter((arg, idx) => !arg.startsWith('-') && !consumedIndexes.has(idx))
    .join(' ')
    .trim();

  // Default interactive CLI mode (like `claude` / `copilot`) when invoked without a feature request or --resume
  if (!isExplicitSdd && !featureRequest && !resumeSpecId && !resumeFrom) {
    await runTerminalChat({
      workspaceRoot,
      providerFlag,
      modelOverride,
      initialMode: args.includes('--ask') ? 'ask' : 'agent',
      initialAgent: normalizeAgentRole(getFlagValue(args, '--agent')),
      initialFiles: attachedFiles,
      continueLast: args.includes('--continue') || args.includes('-c'),
      autoApprove,
      classicMode: args.includes('--classic'),
    });
    return;
  }

  const harnessConfig = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
  if (harnessConfig) {
    if (args.includes('--no-salesforce')) {
      harnessConfig.features = { ...harnessConfig.features, salesforce: false };
    }
    if (args.includes('--no-agentforce')) {
      harnessConfig.features = { ...harnessConfig.features, agentforce: false };
    }
  }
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
    maxParallelToolCalls: harnessConfig?.budgets?.maxParallelToolCalls,
    maxInlineToolResultChars: harnessConfig?.context?.maxInlineToolResultChars,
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
      "Bille's Agent Harness",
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

const isDirectCliExecution =
  typeof require !== 'undefined' &&
  typeof module !== 'undefined' &&
  require.main === module &&
  !process.argv.some((a) => /\.test\.[cm]?js$/i.test(a));

if (isDirectCliExecution) {
  main().catch((err) => {
    console.error('\x1b[31mError:\x1b[0m', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
