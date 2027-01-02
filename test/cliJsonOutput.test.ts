import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  buildTerminalSlashCommands,
  buildTerminalSystemPrompt,
  CORE_SLASH_COMMANDS,
  filterTerminalSkills,
  getTerminalLiveSuggestions,
  SF_ONLY_SKILLS,
} from '../src/adapters/cli/terminalSessionCore';
import {
  formatCliSubcommandJson,
  getConfigValueByPath,
  parseCliJsonFlag,
} from '../src/adapters/cli/cli';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve(process.cwd(), 'dist', 'cli.js');

async function runCli(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(process.execPath, [CLI_BIN, ...args], {
    cwd: process.cwd(),
    timeout: 15_000,
  });
}

test('filterTerminalSkills filters Salesforce, platform-*, Agentforce, and disabled skills', () => {
  const skills = [
    { name: 'agentforce-dx' },
    { name: 'flows' },
    { name: 'triggers' },
    { name: 'platform-apex-generate' },
    { name: 'platform-soql-query' },
    { name: 'custom-general-skill' },
    { name: 'muted-skill' },
  ];

  // Salesforce + Agentforce enabled, one disabled skill
  const sfAll = filterTerminalSkills(skills, {
    sfEnabled: true,
    agentforceEnabled: true,
    disabledSkills: ['muted-skill'],
  }).map((s) => s.name);
  assert.deepEqual(sfAll, [
    'agentforce-dx',
    'flows',
    'triggers',
    'platform-apex-generate',
    'platform-soql-query',
    'custom-general-skill',
  ]);

  // Salesforce enabled, Agentforce disabled
  const noAf = filterTerminalSkills(skills, {
    sfEnabled: true,
    agentforceEnabled: false,
  }).map((s) => s.name);
  assert.ok(!noAf.includes('agentforce-dx'));
  assert.ok(noAf.includes('flows'));
  assert.ok(noAf.includes('platform-apex-generate'));

  // General (non-Salesforce) mode
  const generalOnly = filterTerminalSkills(skills, {
    sfEnabled: false,
    agentforceEnabled: true,
  }).map((s) => s.name);
  assert.deepEqual(generalOnly, ['custom-general-skill', 'muted-skill']);

  assert.ok(SF_ONLY_SKILLS.has('experience-lwc-generate'));
  assert.ok(SF_ONLY_SKILLS.has('dx-code-analyzer-run'));
});

test('buildTerminalSlashCommands & buildTerminalSystemPrompt reflect mode and skills', () => {
  const { skillCommands, allSlashCommands } = buildTerminalSlashCommands(
    [{ name: 'flows' }, { name: 'my-skill' }],
    { sfEnabled: false }
  );
  assert.deepEqual(skillCommands, ['/skill:my-skill']);
  assert.equal(allSlashCommands.length, CORE_SLASH_COMMANDS.length + 1);
  assert.ok(allSlashCommands.includes('/skill:my-skill'));
  assert.ok(!allSlashCommands.includes('/skill:flows'));

  const prompt = buildTerminalSystemPrompt({
    workspaceRoot: '/tmp/demo',
    mode: 'ask',
    sfEnabled: false,
    activeAgent: 'architect',
    contextBlocks: ['[#config]\n{}'],
  });
  assert.match(prompt, /Active Agent Persona: architect/);
  assert.match(prompt, /Salesforce features are disabled/);
  assert.match(prompt, /Attached Context:/);
});

test('getTerminalLiveSuggestions returns slash commands and file/builtin mentions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-term-core-'));
  try {
    await fs.writeFile(path.join(tmpDir, 'README.md'), '# hello', 'utf-8');
    const slash = await getTerminalLiveSuggestions(tmpDir, '/pl', ['/plan', '/review', '/clear']);
    assert.deepEqual(slash, [{ label: '/plan', insertText: '/plan ' }]);

    const clear = await getTerminalLiveSuggestions(tmpDir, '/cl', ['/clear']);
    assert.deepEqual(clear, [{ label: '/clear', insertText: '/clear' }]);

    const mentions = await getTerminalLiveSuggestions(tmpDir, 'check #R', ['/plan']);
    assert.ok(mentions.some((m) => m.label === '#README.md'));

    const builtins = await getTerminalLiveSuggestions(tmpDir, '#mcp', ['/plan']);
    assert.ok(builtins.some((m) => m.label === '#mcp'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('CLI JSON helper functions parse flags, format JSON, and resolve nested config keys', () => {
  assert.equal(parseCliJsonFlag(['specs', '--json']), true);
  assert.equal(parseCliJsonFlag(['specs']), false);
  assert.equal(formatCliSubcommandJson({ ok: true }), '{\n  "ok": true\n}');

  const cfg = { provider: 'copilot', features: { salesforce: true, agentforce: false } };
  assert.deepEqual(getConfigValueByPath(cfg, 'features.salesforce'), { found: true, value: true });
  assert.deepEqual(getConfigValueByPath(cfg, 'provider'), { found: true, value: 'copilot' });
  assert.deepEqual(getConfigValueByPath(cfg, 'features.nonexistent'), { found: false, value: undefined });
});

test('CLI subcommands emit valid machine-readable JSON with --json and preserve default output', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-cli-json-'));
  try {
    // 1. eval --list --json
    const evalJsonRes = await runCli(['eval', '--list', '--json']);
    const evalData = JSON.parse(evalJsonRes.stdout);
    assert.ok(Array.isArray(evalData.scenarios));
    assert.ok(evalData.scenarios.length > 0);
    assert.ok(typeof evalData.scenarios[0].id === 'string');

    // Default human-readable eval --list unchanged
    const evalHumanRes = await runCli(['eval', '--list']);
    assert.match(evalHumanRes.stdout, /Available Bille's Agent Harness Benchmark Scenarios:/);

    // 2. specs --json (empty workspace)
    const specsJsonRes = await runCli(['specs', '--project', tmpDir, '--json']);
    const specsData = JSON.parse(specsJsonRes.stdout);
    assert.deepEqual(specsData, { specs: [] });

    const specsHumanRes = await runCli(['specs', '--project', tmpDir]);
    assert.match(specsHumanRes.stdout, /No saved specs found in this workspace\./);

    // 3. mcp list --json (empty workspace)
    const mcpJsonRes = await runCli(['mcp', 'list', '--project', tmpDir, '--json']);
    const mcpData = JSON.parse(mcpJsonRes.stdout);
    assert.deepEqual(mcpData, { servers: [] });

    // 4. jobs --json & jobs list --json
    const jobsJsonRes = await runCli(['jobs', '--project', tmpDir, '--json']);
    assert.deepEqual(JSON.parse(jobsJsonRes.stdout), { jobs: [] });

    const jobsListJsonRes = await runCli(['jobs', 'list', '--project', tmpDir, '--json']);
    assert.deepEqual(JSON.parse(jobsListJsonRes.stdout), { jobs: [] });

    // 5. rollback --json
    const rollbackJsonRes = await runCli(['rollback', '--project', tmpDir, '--json']);
    assert.deepEqual(JSON.parse(rollbackJsonRes.stdout), { snapshots: [] });

    // 6. blast-radius <query> --json
    const blastJsonRes = await runCli(['blast-radius', 'Account', '--project', tmpDir, '--json']);
    const blastData = JSON.parse(blastJsonRes.stdout);
    assert.ok(blastData && typeof blastData === 'object');
    assert.ok(Array.isArray(blastData.seedComponents));
    assert.ok(Array.isArray(blastData.impactedFiles));

    // 7. config get <key> --json & config --json
    const cfgGetRes = await runCli(['config', 'get', 'features.salesforce', '--project', tmpDir, '--json']);
    const cfgGetData = JSON.parse(cfgGetRes.stdout);
    assert.equal(cfgGetData.key, 'features.salesforce');
    assert.equal(cfgGetData.found, true);
    assert.equal(typeof cfgGetData.value, 'boolean');

    const cfgAllRes = await runCli(['config', '--project', tmpDir, '--json']);
    const cfgAllData = JSON.parse(cfgAllRes.stdout);
    assert.ok(cfgAllData && typeof cfgAllData === 'object' && 'features' in cfgAllData);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
