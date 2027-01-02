import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { z } from 'zod';
import { maybeOffloadToolResult } from '../src/core/scratchpad';
import { getGitDiff } from '../src/tools/gitTools';
import { createScopedTools } from '../src/tools/scopedFileTools';
import { buildScopedSfCliSchema, createSfCliTool } from '../src/tools/sfCliTool';
import {
  compressAgentTestResult,
  compressApexTestResult,
  compressDeployValidationResult,
} from '../src/tools/sfOutputFormatter';
import { toSchemaJson } from '../src/utils/processRunner';

const execFileAsync = promisify(execFile);

async function runGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

test('toSchemaJson strips top-level $schema while preserving additionalProperties', () => {
  const SampleSchema = z.object({
    name: z.string(),
    count: z.number().int().optional(),
  });

  const schemaJson = toSchemaJson(SampleSchema);
  assert.equal('$schema' in schemaJson, false, 'Top-level $schema must be stripped');
  assert.equal(schemaJson.type, 'object');
  assert.equal(schemaJson.additionalProperties, false, 'additionalProperties must remain intact for strict structured outputs');
  assert.ok(schemaJson.properties && typeof schemaJson.properties === 'object');
});

test('buildScopedSfCliSchema dynamically scopes operations and parameters (>40% smaller for narrow roles)', () => {
  const fullSchema = toSchemaJson(
    buildScopedSfCliSchema([
      'retrieve',
      'soql_query',
      'describe_sobject',
      'validate',
      'validate_with_tests',
      'run_apex_tests',
      'run_agent_tests',
      'org_limits',
      'apex_logs',
      'apex_run',
      'list_metadata',
      'sobject_list',
    ])
  );
  const narrowSchema = toSchemaJson(buildScopedSfCliSchema(['soql_query', 'org_limits']));

  const fullLen = JSON.stringify(fullSchema).length;
  const narrowLen = JSON.stringify(narrowSchema).length;
  assert.ok(
    narrowLen < fullLen * 0.6,
    `Expected narrow schema (${narrowLen} chars) to be >40% smaller than full schema (${fullLen} chars)`
  );

  const props = narrowSchema.properties as Record<string, unknown>;
  assert.ok('operation' in props);
  assert.ok('targetOrg' in props);
  assert.ok('query' in props);
  assert.equal('apexCode' in props, false);
  assert.equal('testClasses' in props, false);
  assert.equal('metadataSpecs' in props, false);
  assert.equal('sourceDir' in props, false);
  assert.equal('sourceDirs' in props, false);
  assert.equal('agentTestApiName' in props, false);
  assert.equal('sobject' in props, false);
  assert.equal('fieldFilter' in props, false);
  assert.equal('customOnly' in props, false);
  assert.equal('offset' in props, false);

  const opProp = props.operation as { enum?: string[] };
  assert.deepEqual(opProp.enum, ['soql_query', 'org_limits']);

  // Also verify createSfCliTool wires the scoped schema into inputSchema
  const tool = createSfCliTool(process.cwd(), ['soql_query']);
  const toolProps = (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
  assert.equal('apexCode' in toolProps, false);
  assert.equal('testClasses' in toolProps, false);
  assert.equal('metadataSpecs' in toolProps, false);
  assert.equal('$schema' in tool.inputSchema, false);
});

test('compressDeployValidationResult & compressApexTestResult strip SF CLI boilerplate and omit 100%-covered unscoped classes', () => {
  const deployOut = compressDeployValidationResult(
    {
      status: 1,
      message: 'Deploy failed',
      result: {
        id: '0Af000000000001',
        success: false,
        status: 'Failed',
        numberComponentErrors: 1,
        numberTestErrors: 1,
        details: {
          componentFailures: [
            {
              changed: false,
              created: false,
              createdDate: '2027-01-01T00:00:00.000Z',
              deleted: false,
              fileName: 'classes/OrderService.cls',
              fullName: 'OrderService',
              id: '01p000000000001',
              knownPackagingProblem: false,
              lineNumber: 12,
              columnNumber: 5,
              problem: 'Variable does not exist: foo',
              problemType: 'Error',
              success: false,
            },
          ],
          runTestResult: {
            numTestsRun: 3,
            numFailures: 1,
            failures: [
              {
                id: '01p000000000099',
                name: 'OrderServiceTest',
                methodName: 'testCalc',
                message: 'Assertion failed',
                stackTrace: 'Class.OrderServiceTest.testCalc: line 15, column 1',
                namespace: null,
                packageName: 'OrderServiceTest',
                seeAllData: false,
                time: 42,
                type: 'Class',
              },
            ],
            codeCoverage: [
              {
                name: 'UnscopedPerfectClass',
                type: 'ApexClass',
                numLocations: 20,
                numLocationsNotCovered: 0,
                locationsNotCovered: [],
              },
              {
                name: 'OrderService',
                type: 'ApexClass',
                numLocations: 10,
                numLocationsNotCovered: 0,
                locationsNotCovered: [],
              },
              {
                name: 'UnscopedPartialClass',
                type: 'ApexClass',
                numLocations: 10,
                numLocationsNotCovered: 3,
                locationsNotCovered: [{ line: 4 }, { line: 5 }, { line: 9 }],
              },
            ],
          },
        },
      },
    },
    { scopedFiles: ['force-app/main/default/classes/OrderService.cls'] }
  ) as {
    componentFailures: Array<Record<string, unknown>>;
    testSummary: {
      failures: Array<Record<string, unknown>>;
      codeCoverage: Array<{ name: string; coveragePct: number; uncoveredRanges: string }>;
    };
  };

  assert.deepEqual(deployOut.componentFailures[0], {
    fileName: 'classes/OrderService.cls',
    fullName: 'OrderService',
    lineNumber: 12,
    columnNumber: 5,
    problem: 'Variable does not exist: foo',
    problemType: 'Error',
  });
  assert.deepEqual(deployOut.testSummary.failures[0], {
    name: 'OrderServiceTest',
    methodName: 'testCalc',
    message: 'Assertion failed',
    stackTrace: 'Class.OrderServiceTest.testCalc: line 15, column 1',
  });

  // 100%-covered unscoped class omitted, scoped 100%-covered class kept, <100% unscoped class kept
  const covNames = deployOut.testSummary.codeCoverage.map((c) => c.name);
  assert.deepEqual(covNames, ['OrderService', 'UnscopedPartialClass']);

  const apexOut = compressApexTestResult(
    {
      status: 100,
      result: {
        summary: {
          outcome: 'Failed',
          testsRan: 4,
          passing: 3,
          failing: 1,
          passRate: '75%',
          testRunCoverage: '82%',
          orgWideCoverage: '79%',
          hostname: 'https://example.my.salesforce.com',
          orgId: '00D000000000001',
          username: 'dev@example.com',
          testStartTime: '2027-01-01T00:00:00.000Z',
          commandTime: '1234 ms',
        },
        tests: [
          { FullName: 'OrderServiceTest.testOk', Outcome: 'Pass' },
          {
            Id: '707000000000001',
            QueueItemId: '709000000000001',
            AsyncApexJobId: '707000000000002',
            FullName: 'OrderServiceTest.testFail',
            MethodName: 'testFail',
            Outcome: 'Fail',
            Message: 'Boom',
            StackTrace: 'Class.OrderServiceTest.testFail: line 20',
            RunTime: 18,
          },
        ],
        coverage: {
          coverage: [
            { name: 'UnscopedFull', coveredPercent: 100, lines: { '1': 1, '2': 1 } },
            { name: 'OrderService', coveredPercent: 100, lines: { '1': 1 } },
            { name: 'PartialHelper', coveredPercent: 50, lines: { '1': 1, '2': 0 } },
          ],
        },
      },
    },
    ['OrderService']
  ) as {
    summary: Record<string, unknown>;
    failedTests: Array<Record<string, unknown>>;
    codeCoverage: Array<{ name: string; coveragePct: number }>;
  };

  assert.deepEqual(apexOut.summary, {
    outcome: 'Failed',
    testsRan: 4,
    passing: 3,
    failing: 1,
    passRate: '75%',
    testRunCoverage: '82%',
    orgWideCoverage: '79%',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(apexOut.failedTests[0])), {
    fullName: 'OrderServiceTest.testFail',
    methodName: 'testFail',
    message: 'Boom',
    stackTrace: 'Class.OrderServiceTest.testFail: line 20',
  });
  assert.deepEqual(
    apexOut.codeCoverage.map((c) => c.name),
    ['OrderService', 'PartialHelper']
  );
});

test('compressAgentTestResult compacts passed cases and retains failed assertions', () => {
  const compressed = compressAgentTestResult({
    status: 1,
    result: {
      runId: 'run-123',
      subjectName: 'Support_Agent',
      status: 'Completed',
      testCases: [
        {
          testNumber: 1,
          status: 'Pass',
          inputs: { utterance: 'Hello' },
          generatedData: { hugeBlob: 'x'.repeat(2000) },
        },
        {
          testNumber: 2,
          status: 'Fail',
          inputs: { utterance: 'Refund my order' },
          generatedData: { hugeBlob: 'y'.repeat(2000) },
          testResults: [
            { name: 'topic_assertion', result: 'PASS', expectedValue: 'Orders', actualValue: 'Orders' },
            {
              name: 'action_assertion',
              result: 'FAIL',
              expectedValue: 'Issue_Refund',
              actualValue: 'Lookup_Order',
              explanation: 'Wrong action invoked',
            },
          ],
        },
      ],
    },
  }) as {
    runId: string;
    summary: { total: number; passed: number; failed: number };
    failedTestCases: Array<{ testNumber: number; utterance: string; failedAssertions: Array<{ name: string }> }>;
  };

  assert.equal(compressed.runId, 'run-123');
  assert.deepEqual(compressed.summary, { total: 2, passed: 1, failed: 1 });
  assert.equal(compressed.failedTestCases.length, 1);
  assert.equal(compressed.failedTestCases[0].testNumber, 2);
  assert.equal(compressed.failedTestCases[0].utterance, 'Refund my order');
  assert.equal(compressed.failedTestCases[0].failedAssertions.length, 1);
  assert.equal(compressed.failedTestCases[0].failedAssertions[0].name, 'action_assertion');
  assert.equal(JSON.stringify(compressed).includes('hugeBlob'), false);
});

test('read_project_file deduplicates unchanged re-reads, invalidates on edit, caps slices, and search_project_files ignores lockfiles', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-tok2-scoped-'));
  try {
    const clsRel = 'force-app/main/default/classes/SampleSvc.cls';
    const bigRel = 'force-app/main/default/classes/BigSlice.cls';
    await fs.mkdir(path.dirname(path.join(tmpDir, clsRel)), { recursive: true });
    await fs.writeFile(path.join(tmpDir, clsRel), 'public class SampleSvc {\n  // v1\n}\n', 'utf-8');
    await fs.writeFile(
      path.join(tmpDir, bigRel),
      Array.from({ length: 400 }, (_, i) => `line_${i + 1}_${'a'.repeat(50)}`).join('\n'),
      'utf-8'
    );
    await fs.writeFile(path.join(tmpDir, 'package-lock.json'), '{"marker": "LOCKFILE_UNIQUE_TOKEN"}', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'bundle.min.js'), 'var x="LOCKFILE_UNIQUE_TOKEN";', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'app.js'), 'const token = "LOCKFILE_UNIQUE_TOKEN";\n', 'utf-8');

    const tools = createScopedTools(tmpDir, [clsRel], undefined, { useRipgrep: false });
    const readTool = tools.find((t) => t.name === 'read_project_file')!;
    const editTool = tools.find((t) => t.name === 'edit_project_file')!;
    const searchTool = tools.find((t) => t.name === 'search_project_files')!;

    // First read returns full content
    const read1 = (await readTool.execute({ filePath: clsRel })) as string;
    assert.match(read1, /\/\/ v1/);

    // Second read of unchanged file returns compact dedupe pointer
    const read2 = (await readTool.execute({ filePath: clsRel })) as string;
    assert.match(read2, /^\[UNCHANGED: force-app\/main\/default\/classes\/SampleSvc\.cls is unchanged/);

    // Edit invalidates cache so subsequent read returns updated content
    await editTool.execute({
      filePath: clsRel,
      target: '// v1',
      replacement: '// v2',
    });
    const read3 = (await readTool.execute({ filePath: clsRel })) as string;
    assert.match(read3, /\/\/ v2/);

    // Explicit slice read enforces MAX_SLICE_READ_CHARS cap
    const hugeSlice = (await readTool.execute({ filePath: bigRel, startLine: 1, endLine: 400 })) as string;
    assert.match(hugeSlice, /12000 char slice cap/);
    assert.ok(hugeSlice.length < 12_300);

    // Search ignores package-lock.json and *.min.js while still finding app.js
    const searchRes = (await searchTool.execute({ query: 'LOCKFILE_UNIQUE_TOKEN' })) as {
      matchCount: number;
      matches: Array<{ filePath: string }>;
    };
    assert.equal(searchRes.matchCount, 1);
    assert.equal(searchRes.matches[0].filePath, 'app.js');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('getGitDiff excludes lockfiles and omits empty diff sections', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-tok2-gitdiff-'));
  try {
    await runGit(['init'], tmpDir);
    await runGit(['config', 'user.email', 'test@example.com'], tmpDir);
    await runGit(['config', 'user.name', 'Test User'], tmpDir);

    await fs.writeFile(path.join(tmpDir, 'src.txt'), 'line1\n', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'package-lock.json'), '{"v":1}\n', 'utf-8');
    await runGit(['add', '.'], tmpDir);
    await runGit(['commit', '-m', 'init'], tmpDir);

    await fs.writeFile(path.join(tmpDir, 'src.txt'), 'line1\nline2\n', 'utf-8');
    await fs.writeFile(path.join(tmpDir, 'package-lock.json'), '{"v":2,"noise":"LOCK_DIFF_MARKER"}\n', 'utf-8');

    const diff = await getGitDiff(tmpDir);
    assert.match(diff, /=== GIT STATUS ===/);
    assert.match(diff, /=== WORKING TREE DIFF ===/);
    assert.match(diff, /\+line2/);
    assert.doesNotMatch(diff, /LOCK_DIFF_MARKER/, 'package-lock.json diff should be excluded');
    assert.doesNotMatch(diff, /=== STAGED DIFF ===/, 'Empty staged diff section should be omitted');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('maybeOffloadToolResult outputs compact non-pretty JSON summary', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-tok2-scratch-'));
  try {
    const payload = JSON.stringify({
      status: 1,
      message: 'Failed',
      result: {
        success: false,
        records: Array.from({ length: 120 }, (_, i) => ({
          Id: `001000000000${String(i).padStart(3, '0')}`,
          Description: 'padding-'.repeat(20),
        })),
      },
    });

    const offloaded = await maybeOffloadToolResult(payload, {
      workspaceRoot: tmpDir,
      sessionOrPackageId: 'tok2-test',
      toolCallId: 'call-compact-json',
      maxInlineChars: 2_000,
    });

    assert.equal(offloaded.offloaded, true);
    const jsonPart = offloaded.text.split('\n\n').slice(1).join('\n\n');
    assert.equal(jsonPart.includes('\n  "'), false, 'JSON summary must be minified (no pretty-print indentation)');
    const parsed = JSON.parse(jsonPart) as { status: number; result: { recordCount: number } };
    assert.equal(parsed.status, 1);
    assert.equal(parsed.result.recordCount, 120);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});
