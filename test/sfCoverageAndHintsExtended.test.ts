import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeApexCoverageSummary,
  type ApexCoverageSummary,
} from '../src/core/gates/salesforceValidationGate';
import {
  extractSalesforceRemediationHints,
  type SfRemediationHint,
} from '../src/tools/sfErrorHints';

test('computeApexCoverageSummary handles empty input safely', () => {
  const summary: ApexCoverageSummary = computeApexCoverageSummary([]);
  assert.deepEqual(summary, {
    overallPct: 100,
    totalLines: 0,
    coveredLines: 0,
    totalClasses: 0,
    belowThresholdClasses: [],
    zeroCoverageClasses: [],
    highestRiskGaps: [],
  });
});

test('computeApexCoverageSummary computes overall metrics, 0%-coverage classes, below-threshold sorting, and top-5 highestRiskGaps', () => {
  const summary = computeApexCoverageSummary(
    [
      {
        name: 'AccountService',
        numLinesCovered: 90,
        numLinesUncovered: 10,
        uncoveredLines: [12, 13, 14, 40],
      },
      {
        name: 'OrderTriggerHandler',
        numLinesCovered: 0,
        numLinesUncovered: 45,
        uncoveredLines: [5, 6, 7],
      },
      {
        name: 'BillingBatch',
        numLinesCovered: 30,
        numLinesUncovered: 70,
      },
      {
        name: 'InvoiceHelper',
        numLinesCovered: 50,
        numLinesUncovered: 50,
      },
      {
        name: 'QuoteValidator',
        numLinesCovered: 70,
        numLinesUncovered: 30,
      },
      {
        name: 'LeadRouter',
        numLinesCovered: 0,
        numLinesUncovered: 20,
      },
      {
        name: 'PerfectUtil',
        numLinesCovered: 40,
        numLinesUncovered: 0,
      },
      {
        name: 'CaseNotifier',
        numLinesCovered: 80,
        numLinesUncovered: 25,
      },
    ],
    75
  );

  // Total lines: 100 + 45 + 100 + 100 + 100 + 20 + 40 + 105 = 610
  // Covered lines: 90 + 0 + 30 + 50 + 70 + 0 + 40 + 80 = 360
  // Overall pct: Math.round((360 / 610) * 100) = 59
  assert.equal(summary.totalClasses, 8);
  assert.equal(summary.totalLines, 610);
  assert.equal(summary.coveredLines, 360);
  assert.equal(summary.overallPct, 59);

  // Zero-coverage classes
  assert.deepEqual(summary.zeroCoverageClasses, ['OrderTriggerHandler', 'LeadRouter']);

  // Below-threshold (<75%) sorted ascending by coveragePct, tie-broken descending by numLinesUncovered
  // OrderTriggerHandler (0%, 45 uncov), LeadRouter (0%, 20 uncov), BillingBatch (30%), InvoiceHelper (50%), QuoteValidator (70%)
  // CaseNotifier is 80/105 = 76% (>= 75%), AccountService is 90%, PerfectUtil is 100%
  assert.deepEqual(
    summary.belowThresholdClasses.map((c) => ({ name: c.name, pct: c.coveragePct })),
    [
      { name: 'OrderTriggerHandler', pct: 0 },
      { name: 'LeadRouter', pct: 0 },
      { name: 'BillingBatch', pct: 30 },
      { name: 'InvoiceHelper', pct: 50 },
      { name: 'QuoteValidator', pct: 70 },
    ]
  );

  // Highest-risk gaps: top 5 sorted descending by numLinesUncovered
  // BillingBatch (70), InvoiceHelper (50), OrderTriggerHandler (45), QuoteValidator (30), CaseNotifier (25)
  assert.equal(summary.highestRiskGaps.length, 5);
  assert.deepEqual(
    summary.highestRiskGaps.map((g) => ({ name: g.name, uncov: g.numLinesUncovered })),
    [
      { name: 'BillingBatch', uncov: 70 },
      { name: 'InvoiceHelper', uncov: 50 },
      { name: 'OrderTriggerHandler', uncov: 45 },
      { name: 'QuoteValidator', uncov: 30 },
      { name: 'CaseNotifier', uncov: 25 },
    ]
  );

  // Uncovered ranges preserved when uncoveredLines are provided
  const orderGap = summary.highestRiskGaps.find((g) => g.name === 'OrderTriggerHandler');
  assert.equal(orderGap?.uncoveredRanges, '5-7');
});

test('computeApexCoverageSummary respects explicit coveragePct and custom threshold', () => {
  const summary = computeApexCoverageSummary(
    [
      { name: 'Alpha', numLinesCovered: 8, numLinesUncovered: 2, coveragePct: 80 },
      { name: 'Beta', numLinesCovered: 9, numLinesUncovered: 1, coveragePct: 90 },
    ],
    85
  );

  assert.equal(summary.overallPct, 85);
  assert.deepEqual(
    summary.belowThresholdClasses.map((c) => c.name),
    ['Alpha']
  );
  assert.deepEqual(summary.zeroCoverageClasses, []);
  assert.deepEqual(
    summary.highestRiskGaps.map((g) => g.name),
    ['Alpha', 'Beta']
  );
});

test('extractSalesforceRemediationHints covers all 6 extended enterprise error codes case-insensitively and deduplicates', () => {
  const cases: Array<{
    message: string;
    expectedCode: string;
    expectedCategory: SfRemediationHint['category'];
  }> = [
    {
      message: "System.QueryException: No such column 'Custom_Field__c' on entity 'Account' (invalid_field)",
      expectedCode: 'INVALID_FIELD',
      expectedCategory: 'metadata',
    },
    {
      message: 'System.DmlException: Update failed. First exception on row 0; first error: entity_is_deleted, entity is deleted: []',
      expectedCode: 'ENTITY_IS_DELETED',
      expectedCategory: 'dml',
    },
    {
      message: 'System.DmlException: Insert failed. First exception on row 0; first error: string_too_long, Name: data value too large: ...',
      expectedCode: 'STRING_TOO_LONG',
      expectedCategory: 'dml',
    },
    {
      message: 'CANNOT_EXECUTE_FLOW_TRIGGER, We cannot save this record because the "Account_After_Save" process failed.',
      expectedCode: 'CANNOT_EXECUTE_FLOW_TRIGGER',
      expectedCategory: 'apex',
    },
    {
      message: 'System.DmlException: Insert failed: storage_limit_exceeded, storage limit exceeded',
      expectedCode: 'STORAGE_LIMIT_EXCEEDED',
      expectedCategory: 'governor',
    },
    {
      message: "INVALID_TYPE: sObject type 'Missing_Object__c' is not supported.",
      expectedCode: 'INVALID_TYPE',
      expectedCategory: 'metadata',
    },
  ];

  for (const tc of cases) {
    const hints = extractSalesforceRemediationHints([tc.message]);
    assert.equal(hints.length, 1, `Expected 1 hint for: ${tc.message}`);
    assert.equal(hints[0].code, tc.expectedCode);
    assert.equal(hints[0].category, tc.expectedCategory);
    assert.ok(hints[0].rootCause.length > 15);
    assert.ok(hints[0].checklist.length >= 3);
  }

  // Verify alternate phrasing triggers & deduplication across duplicates
  const deduped = extractSalesforceRemediationHints([
    'INVALID_FIELD: No such column on Account',
    "No such column 'Foo__c' on entity 'Contact'",
    'ENTITY_IS_DELETED: record 001000000000001',
    'entity is deleted',
    'STRING_TOO_LONG: field Description__c',
    'data value too large for Name',
    'cannot_execute_flow_trigger on Opportunity',
    'CANNOT_EXECUTE_FLOW_TRIGGER on Case',
    'STORAGE_LIMIT_EXCEEDED',
    'storage limit exceeded for org',
    'INVALID_TYPE: UnknownClass',
    'Invalid type: MissingHelper',
  ]);

  assert.deepEqual(
    deduped.map((h) => h.code),
    [
      'INVALID_FIELD',
      'ENTITY_IS_DELETED',
      'STRING_TOO_LONG',
      'CANNOT_EXECUTE_FLOW_TRIGGER',
      'STORAGE_LIMIT_EXCEEDED',
      'INVALID_TYPE',
    ]
  );
});
