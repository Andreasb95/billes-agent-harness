import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  extractSalesforceRemediationHints,
  type SfRemediationHint,
} from '../src/tools/sfErrorHints';
import {
  compressApexTestResult,
  compressDeployValidationResult,
  formatUncoveredLineRanges,
} from '../src/tools/sfOutputFormatter';
import {
  enrichCoverageFailuresWithSourceSnippets,
  evaluateValidationCoverageFailures,
  formatCoverageFailuresFeedback,
  type CoverageFailure,
} from '../src/core/gates/salesforceValidationGate';

test('extractSalesforceRemediationHints maps all major Salesforce errors case-insensitively and deduplicates by code', () => {
  const cases: Array<{ message: string; expectedCode: string; expectedCategory: SfRemediationHint['category'] }> = [
    {
      message: 'Insert failed. First exception on row 0; first error: field_integrity_exception, Pricebook Entry ID: id value of incorrect type',
      expectedCode: 'FIELD_INTEGRITY_EXCEPTION',
      expectedCategory: 'metadata',
    },
    {
      message: 'System.DmlException: Update failed: INSUFFICIENT_ACCESS_OR_READONLY, insufficient access rights on object id',
      expectedCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
      expectedCategory: 'security',
    },
    {
      message: 'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY: insufficient access rights on cross-reference id',
      expectedCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
      expectedCategory: 'security',
    },
    {
      message: 'DUPLICATE_VALUE, duplicate value found: External_Id__c duplicates value on record with id: 001xx000003DGbY',
      expectedCode: 'DUPLICATE_VALUE',
      expectedCategory: 'dml',
    },
    {
      message: 'INVALID_CROSS_REFERENCE_KEY, invalid cross reference id',
      expectedCode: 'INVALID_CROSS_REFERENCE_KEY',
      expectedCategory: 'dml',
    },
    {
      message: 'Dependent class is invalid and needs recompilation: Class OrderService',
      expectedCode: 'DEPENDENT_CLASS_INVALID',
      expectedCategory: 'apex',
    },
    {
      message: 'System.DmlException: MIXED_DML_OPERATION, DML operation on setup object is not permitted',
      expectedCode: 'MIXED_DML_OPERATION',
      expectedCategory: 'dml',
    },
    {
      message: 'UNABLE_TO_LOCK_ROW, unable to obtain exclusive access to this record',
      expectedCode: 'UNABLE_TO_LOCK_ROW',
      expectedCategory: 'dml',
    },
    {
      message: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY, AccountTrigger: execution of AfterInsert',
      expectedCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
      expectedCategory: 'apex',
    },
    {
      message: 'REQUIRED_FIELD_MISSING, Required fields are missing: [LastName]',
      expectedCode: 'REQUIRED_FIELD_MISSING',
      expectedCategory: 'dml',
    },
    {
      message: 'System.LimitException: Too many SOQL queries: 101',
      expectedCode: 'LIMIT_SOQL_101',
      expectedCategory: 'governor',
    },
    {
      message: 'System.LimitException: Too many DML statements: 151',
      expectedCode: 'LIMIT_DML_151',
      expectedCategory: 'governor',
    },
    {
      message: 'System.LimitException: Apex CPU time limit exceeded',
      expectedCode: 'LIMIT_CPU_TIME',
      expectedCategory: 'governor',
    },
    {
      message: 'System.LimitException: Apex heap size too large: 6500000',
      expectedCode: 'LIMIT_HEAP_SIZE',
      expectedCategory: 'governor',
    },
    {
      message: 'System.LimitException: Too many future calls: 51',
      expectedCode: 'SYSTEM_LIMIT_EXCEPTION',
      expectedCategory: 'governor',
    },
    {
      message: 'Average test coverage across all Apex Classes and Triggers is 68%, at least 75% test coverage is required.',
      expectedCode: 'INSUFFICIENT_CODE_COVERAGE',
      expectedCategory: 'coverage',
    },
    {
      message: 'Code coverage warning: OrderService has 50% coverage',
      expectedCode: 'INSUFFICIENT_CODE_COVERAGE',
      expectedCategory: 'coverage',
    },
  ];

  for (const tc of cases) {
    const hints = extractSalesforceRemediationHints([tc.message]);
    assert.equal(hints.length, 1, `Expected 1 hint for: ${tc.message}`);
    assert.equal(hints[0].code, tc.expectedCode);
    assert.equal(hints[0].category, tc.expectedCategory);
    assert.ok(hints[0].rootCause.length > 10);
    assert.ok(hints[0].checklist.length >= 2);
  }

  // Deduplication across repeated/overlapping error messages
  const combined = extractSalesforceRemediationHints([
    'MIXED_DML_OPERATION on User',
    'mixed_dml_operation on Group',
    'INSUFFICIENT_ACCESS_OR_READONLY on Account',
    'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY on Parent__c',
    'Unrecognized random error',
    '',
  ]);
  assert.deepEqual(
    combined.map((h) => h.code),
    ['MIXED_DML_OPERATION', 'INSUFFICIENT_ACCESS_OR_READONLY']
  );

  // Unknown/empty messages return empty array
  assert.deepEqual(extractSalesforceRemediationHints([]), []);
  assert.deepEqual(extractSalesforceRemediationHints(['All tests passed successfully']), []);
});

test('formatUncoveredLineRanges sorts, deduplicates, and collapses consecutive lines', () => {
  assert.equal(formatUncoveredLineRanges([42, 43, 44, 87, 88, 100]), '42-44, 87-88, 100');
  assert.equal(formatUncoveredLineRanges([100, 44, 42, 43, 43, 88, 87, 0, -5, Number.NaN]), '42-44, 87-88, 100');
  assert.equal(formatUncoveredLineRanges([12]), '12');
  assert.equal(formatUncoveredLineRanges([]), '');
});

test('compressDeployValidationResult attaches remediationHints and uncoveredRanges', () => {
  const failedDeploy = compressDeployValidationResult({
    status: 1,
    message: 'Deploy failed.',
    result: {
      id: '0Af000000000001',
      success: false,
      status: 'Failed',
      numberComponentErrors: 1,
      numberTestErrors: 1,
      details: {
        componentFailures: [
          {
            fileName: 'classes/OrderService.cls',
            fullName: 'OrderService',
            problem: 'Dependent class is invalid and needs recompilation: OrderHelper',
          },
        ],
        runTestResult: {
          numTestsRun: 2,
          numFailures: 1,
          failures: [
            {
              name: 'OrderServiceTest',
              methodName: 'testBulk',
              message: 'System.LimitException: Too many SOQL queries: 101',
              stackTrace: 'Class.OrderService.process: line 42, column 1',
            },
          ],
          codeCoverage: [
            {
              name: 'OrderService',
              type: 'ApexClass',
              numLocations: 20,
              numLocationsNotCovered: 6,
              locationsNotCovered: [
                { line: 42 },
                { line: 43 },
                { line: 44 },
                { line: 87 },
                { line: 88 },
                { line: 100 },
              ],
            },
          ],
          codeCoverageWarnings: [
            {
              name: 'OrderService',
              message: 'Average test coverage across all Apex Classes and Triggers is 70%',
            },
          ],
        },
      },
    },
  }) as {
    remediationHints?: SfRemediationHint[];
    testSummary?: {
      codeCoverage?: Array<{ name: string; uncoveredLines: number[]; uncoveredRanges: string }>;
    };
  };

  assert.ok(Array.isArray(failedDeploy.remediationHints));
  assert.deepEqual(
    failedDeploy.remediationHints?.map((h) => h.code),
    ['DEPENDENT_CLASS_INVALID', 'LIMIT_SOQL_101', 'INSUFFICIENT_CODE_COVERAGE']
  );

  const cov = failedDeploy.testSummary?.codeCoverage?.[0];
  assert.ok(cov);
  assert.equal(cov.name, 'OrderService');
  assert.deepEqual(cov.uncoveredLines, [42, 43, 44, 87, 88, 100]);
  assert.equal(cov.uncoveredRanges, '42-44, 87-88, 100');

  // Clean passing deploy omits remediationHints
  const passingDeploy = compressDeployValidationResult({
    status: 0,
    result: {
      id: '0Af000000000002',
      success: true,
      status: 'Succeeded',
      numberComponentErrors: 0,
      numberTestErrors: 0,
      details: {
        componentFailures: [],
        runTestResult: {
          numTestsRun: 1,
          numFailures: 0,
          failures: [],
          codeCoverage: [],
          codeCoverageWarnings: [],
        },
      },
    },
  }) as Record<string, unknown>;
  assert.equal('remediationHints' in passingDeploy, false);
});

test('compressApexTestResult attaches remediationHints and uncoveredRanges', () => {
  const testOut = compressApexTestResult({
    status: 100,
    result: {
      summary: { outcome: 'Failed' },
      tests: [
        {
          FullName: 'AccountServiceTest.testCreate',
          Outcome: 'Fail',
          Message: 'System.DmlException: Insert failed. First exception on row 0; first error: REQUIRED_FIELD_MISSING, Required fields are missing: [Name]',
          StackTrace: 'Class.AccountService.create: line 10, column 1',
        },
      ],
      coverage: {
        coverage: [
          {
            name: 'AccountService',
            coveredPercent: 60,
            lines: { '5': 1, '6': 0, '7': 0, '8': 1, '12': 0 },
          },
        ],
      },
    },
  }) as {
    remediationHints?: SfRemediationHint[];
    codeCoverage?: Array<{ name: string; uncoveredLines: number[]; uncoveredRanges: string }>;
  };

  assert.deepEqual(
    testOut.remediationHints?.map((h) => h.code),
    ['REQUIRED_FIELD_MISSING']
  );
  assert.equal(testOut.codeCoverage?.[0]?.uncoveredRanges, '6-7, 12');

  // Passing test omits remediationHints
  const passingOut = compressApexTestResult({
    status: 0,
    result: {
      summary: { outcome: 'Passed' },
      tests: [{ FullName: 'AccountServiceTest.testCreate', Outcome: 'Pass' }],
    },
  }) as Record<string, unknown>;
  assert.equal('remediationHints' in passingOut, false);
});

test('enrichCoverageFailuresWithSourceSnippets attaches +-1 line snippets from temp .cls file and handles missing files gracefully', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-cov-snippets-'));
  try {
    const classesDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(classesDir, { recursive: true });

    const apexSource = [
      'public with sharing class DemoService {', // 1
      '  public static Integer compute(Integer x) {', // 2
      '    if (x == null) {', // 3
      '      return 0;', // 4
      '    }', // 5
      '    if (x < 0) {', // 6
      '      Integer negated = -x;', // 7
      '      return negated;', // 8
      '    }', // 9
      '    if (x > 100) {', // 10
      '      return 100;', // 11
      '    }', // 12
      '    if (x == 42) {', // 13
      '      return 420;', // 14
      '    }', // 15
      '    return x;', // 16
      '  }', // 17
      '}', // 18
    ].join('\n');

    await fs.writeFile(path.join(classesDir, 'DemoService.cls'), apexSource, 'utf8');

    const rawFailures = evaluateValidationCoverageFailures(
      [
        {
          name: 'DemoService',
          numLocations: 10,
          numLocationsNotCovered: 5,
          locationsNotCovered: [
            { line: 4 },
            { line: 7 },
            { line: 8 },
            { line: 11 },
            { line: 14 },
          ],
        },
      ],
      { minCoveragePct: 75, requiredApexClasses: ['DemoService'] }
    );

    assert.equal(rawFailures.length, 1);
    assert.equal(rawFailures[0].uncoveredRanges, '4, 7-8, 11, 14');

    const failures: CoverageFailure[] = [
      ...rawFailures,
      {
        className: 'MissingClass',
        coveragePct: 40,
        requiredPct: 75,
        uncoveredLines: [10, 11],
      },
    ];

    const enriched = await enrichCoverageFailuresWithSourceSnippets(tmpDir, failures, 3);
    assert.equal(enriched.length, 2);

    const demo = enriched[0];
    assert.equal(demo.uncoveredRanges, '4, 7-8, 11, 14');
    assert.equal(demo.sourceSnippets?.length, 3, 'Should respect maxSnippetsPerClass=3');

    // First range: line 4 with +-1 context (lines 3..5)
    assert.equal(demo.sourceSnippets?.[0].range, '4');
    assert.equal(demo.sourceSnippets?.[0].startLine, 3);
    assert.equal(demo.sourceSnippets?.[0].endLine, 5);
    assert.match(demo.sourceSnippets?.[0].snippet ?? '', /3 \|     if \(x == null\) \{/);
    assert.match(demo.sourceSnippets?.[0].snippet ?? '', /> 4 \|       return 0;/);
    assert.match(demo.sourceSnippets?.[0].snippet ?? '', /5 \|     \}/);

    // Second range: lines 7-8 with +-1 context (lines 6..9)
    assert.equal(demo.sourceSnippets?.[1].range, '7-8');
    assert.equal(demo.sourceSnippets?.[1].startLine, 6);
    assert.equal(demo.sourceSnippets?.[1].endLine, 9);
    assert.match(demo.sourceSnippets?.[1].snippet ?? '', /> 7 \|       Integer negated = -x;/);
    assert.match(demo.sourceSnippets?.[1].snippet ?? '', /> 8 \|       return negated;/);

    // Third range: line 11 with +-1 context (lines 10..12)
    assert.equal(demo.sourceSnippets?.[2].range, '11');

    // Missing class does not throw and keeps uncoveredRanges without sourceSnippets
    const missing = enriched[1];
    assert.equal(missing.className, 'MissingClass');
    assert.equal(missing.uncoveredRanges, '10-11');
    assert.equal(missing.sourceSnippets, undefined);

    // Formatted feedback surfaces uncovered ranges and source snippets
    const feedback = formatCoverageFailuresFeedback(enriched, 75);
    assert.match(feedback, /DemoService \(50%\)/);
    assert.match(feedback, /DemoService uncovered lines: 4, 7-8, 11, 14/);
    assert.match(feedback, /\[DemoService lines 7-8\]/);
    assert.match(feedback, /Integer negated = -x;/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
