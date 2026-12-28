import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  DEFAULT_VALIDATION_QUARANTINE_CONFIG,
  HarnessConfigSchema,
} from '../../src/config/schemas/qualityConfig';
import type { MetadataDependencyGraph } from '../../src/core/dependencyGraph';
import {
  checkFailureDiffImpact,
  classifyDiffImpactedTests,
  evaluateValidationQuarantine,
  parseQualityToolFindings,
} from '../../src/core/gates/testImpactQuarantine';
import { buildPrHandoffPack } from '../../src/core/prHandoffPack';
import type { SpecSession } from '../../src/core/specStore';

function makeGraph(): MetadataDependencyGraph {
  return {
    nodes: new Map([
      [
        'ApexClass:AccountService',
        {
          id: 'ApexClass:AccountService',
          kind: 'ApexClass',
          name: 'AccountService',
          filePath: 'force-app/main/default/classes/AccountService.cls',
          isTestClass: false,
        },
      ],
      [
        'ApexClass:AccountServiceTest',
        {
          id: 'ApexClass:AccountServiceTest',
          kind: 'ApexClass',
          name: 'AccountServiceTest',
          filePath: 'force-app/main/default/classes/AccountServiceTest.cls',
          isTestClass: true,
        },
      ],
      [
        'ApexClass:LegacyBrokenTest',
        {
          id: 'ApexClass:LegacyBrokenTest',
          kind: 'ApexClass',
          name: 'LegacyBrokenTest',
          filePath: 'force-app/main/default/classes/LegacyBrokenTest.cls',
          isTestClass: true,
        },
      ],
      [
        'ApexClass:LegacyBrokenHelper',
        {
          id: 'ApexClass:LegacyBrokenHelper',
          kind: 'ApexClass',
          name: 'LegacyBrokenHelper',
          filePath: 'force-app/main/default/classes/LegacyBrokenHelper.cls',
          isTestClass: false,
        },
      ],
    ]),
    edges: [
      {
        from: 'ApexClass:AccountServiceTest',
        to: 'ApexClass:AccountService',
        kind: 'tests',
      },
    ],
  };
}

describe('unified diff-aware validation impact analysis & pre-existing failure quarantine', () => {
  it('parses validation.quarantine and scopeToChangedAndBlastRadius with safe defaults', () => {
    const cfg = HarnessConfigSchema.parse({});
    assert.equal(cfg.validation.scopeToChangedAndBlastRadius, true);
    assert.equal(cfg.validation.quarantine.enabled, true);
    assert.deepEqual(cfg.validation.quarantine.appliesTo, [
      'unit_test',
      'class_validation',
      'quality_gate',
    ]);
    assert.equal(cfg.validation.quarantine.verifyOnBaseBranch, true);
    assert.equal(cfg.validation.quarantine.maxQuarantinedFailures, 5);
    assert.equal(cfg.validation.quarantine.failClosedOnAmbiguity, true);
  });

  it('never quarantines failures impacted by the diff or referencing modified stems', async () => {
    const graph = makeGraph();
    const changedFiles = ['force-app/main/default/classes/AccountService.cls'];

    const res = await evaluateValidationQuarantine({
      failures: [
        {
          category: 'unit_test',
          className: 'AccountServiceTest',
          methodName: 'testUpdate',
          message: 'Assertion failed',
          stackTrace: 'Class.AccountServiceTest.testUpdate: line 12',
        },
        {
          category: 'class_validation',
          filePath: 'force-app/main/default/classes/AccountService.cls',
          className: 'AccountService',
          ruleOrCode: 'ApexClass',
          message: 'Variable does not exist',
        },
        {
          category: 'quality_gate',
          filePath: 'force-app/main/default/classes/AccountService.cls',
          ruleOrCode: 'pmd-apex',
          message: 'AvoidSoqlInLoops',
        },
      ],
      changedFiles,
      depGraph: graph,
      config: { ...DEFAULT_VALIDATION_QUARANTINE_CONFIG, verifyOnBaseBranch: false },
    });

    assert.equal(res.quarantined.length, 0);
    assert.equal(res.blocking.length, 3);
  });

  it('respects appliesTo category allowlist and keeps excluded categories blocking', async () => {
    const res = await evaluateValidationQuarantine({
      failures: [
        {
          category: 'class_validation',
          filePath: 'force-app/main/default/classes/LegacyBrokenHelper.cls',
          className: 'LegacyBrokenHelper',
          ruleOrCode: 'ApexClass',
          message: 'Pre-existing compile error',
        },
      ],
      changedFiles: ['force-app/main/default/classes/AccountService.cls'],
      depGraph: makeGraph(),
      config: {
        ...DEFAULT_VALIDATION_QUARANTINE_CONFIG,
        appliesTo: ['unit_test'],
        verifyOnBaseBranch: false,
      },
    });

    assert.equal(res.quarantined.length, 0);
    assert.equal(res.blocking.length, 1);
  });

  it('fails closed on ambiguous failures or missing base-branch verification', async () => {
    const impact = classifyDiffImpactedTests(['force-app/main/default/classes/AccountService.cls']);
    const ambig = checkFailureDiffImpact({ message: 'Unknown error' }, impact, true);
    assert.equal(ambig.impacted, true);
    assert.equal(ambig.ambiguous, true);

    const res = await evaluateValidationQuarantine({
      failures: [
        {
          category: 'unit_test',
          className: 'LegacyBrokenTest',
          methodName: 'testOld',
          message: 'System.AssertException',
          stackTrace: 'Class.LegacyBrokenTest.testOld: line 8',
        },
      ],
      changedFiles: ['force-app/main/default/classes/AccountService.cls'],
      depGraph: makeGraph(),
      config: { ...DEFAULT_VALIDATION_QUARANTINE_CONFIG, verifyOnBaseBranch: true, failClosedOnAmbiguity: true },
      verifyBaseBranch: undefined,
    });

    assert.equal(res.quarantined.length, 0);
    assert.equal(res.blocking.length, 1);
    assert.match(res.skippedReason ?? '', /fail-closed/i);
  });

  it('quarantines unit_test, class_validation, and quality_gate failures confirmed on base branch', async () => {
    const res = await evaluateValidationQuarantine({
      failures: [
        {
          category: 'unit_test',
          className: 'LegacyBrokenTest',
          methodName: 'testPreExisting',
          message: 'Already broken on main',
          stackTrace: 'Class.LegacyBrokenTest.testPreExisting: line 15',
        },
        {
          category: 'class_validation',
          filePath: 'force-app/main/default/classes/LegacyBrokenHelper.cls',
          className: 'LegacyBrokenHelper',
          ruleOrCode: 'ApexClass',
          message: 'Missing semicolon on main',
        },
        {
          category: 'quality_gate',
          filePath: 'force-app/main/default/classes/LegacyBrokenHelper.cls',
          ruleOrCode: 'pmd-apex',
          message: 'ApexDoc missing',
        },
        {
          category: 'unit_test',
          className: 'UnrelatedPassingOnMainTest',
          methodName: 'testNewRegression',
          message: 'Fails only on feature branch',
          stackTrace: 'Class.UnrelatedPassingOnMainTest.testNewRegression: line 22',
        },
      ],
      changedFiles: ['force-app/main/default/classes/AccountService.cls'],
      depGraph: makeGraph(),
      config: DEFAULT_VALIDATION_QUARANTINE_CONFIG,
      verifyBaseBranch: async () => ({
        verified: true,
        failingOnBase: new Set([
          'legacybrokentest.testpreexisting',
          'force-app/main/default/classes/legacybrokenhelper.cls',
        ]),
      }),
    });

    assert.equal(res.quarantined.length, 3);
    assert.deepEqual(
      res.quarantined.map((q) => q.category),
      ['unit_test', 'class_validation', 'quality_gate']
    );
    assert.equal(res.blocking.length, 1);
    assert.equal(res.blocking[0].className, 'UnrelatedPassingOnMainTest');
  });

  it('parses file-scoped quality tool findings and falls back to ambiguous when unparseable', () => {
    const parsed = parseQualityToolFindings({
      toolId: 'pmd-apex',
      name: 'PMD',
      preset: 'pmd',
      status: 'findings',
      summary: '1 violation',
      details: 'force-app/main/default/classes/OldCls.cls:14: AvoidSoqlInLoops',
    });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].filePath, 'force-app/main/default/classes/OldCls.cls');
    assert.equal(parsed[0].category, 'quality_gate');

    const unparsed = parseQualityToolFindings({
      toolId: 'sonarqube-cloud',
      name: 'SonarQube',
      preset: 'sonarqube',
      status: 'findings',
      summary: 'Quality gate failed',
      details: 'Coverage below threshold overall',
    });
    assert.equal(unparsed.length, 1);
    assert.equal(unparsed[0].filePath, undefined);
  });

  it('enforces maxQuarantinedFailures cap', async () => {
    const failures = [1, 2, 3].map((n) => ({
      category: 'unit_test' as const,
      className: `LegacyTest${n}`,
      methodName: 'testFail',
      message: 'Pre-existing',
      stackTrace: `Class.LegacyTest${n}.testFail: line 5`,
    }));

    const res = await evaluateValidationQuarantine({
      failures,
      changedFiles: ['force-app/main/default/classes/AccountService.cls'],
      depGraph: makeGraph(),
      config: {
        ...DEFAULT_VALIDATION_QUARANTINE_CONFIG,
        verifyOnBaseBranch: false,
        maxQuarantinedFailures: 2,
      },
    });

    assert.equal(res.quarantined.length, 2);
    assert.equal(res.blocking.length, 1);
    assert.match(res.skippedReason ?? '', /maxQuarantinedFailures=2/);
  });

  it('surfaces quarantined failures transparently in PR handoff pack', () => {
    const session: SpecSession = {
      id: 'spec-q1',
      featureTitle: 'Account Sync',
      featureRequest: 'Sync accounts',
      attachedFiles: [],
      status: 'completed',
      currentStage: 'completed',
      transcript: '',
      createdAt: '2026-12-28T00:00:00Z',
      updatedAt: '2026-12-28T00:00:00Z',
      quarantinedFailures: [
        {
          category: 'quality_gate',
          identifier: 'pmd-apex@force-app/main/default/classes/LegacyBrokenHelper.cls',
          testName: 'pmd-apex@force-app/main/default/classes/LegacyBrokenHelper.cls',
          filePath: 'force-app/main/default/classes/LegacyBrokenHelper.cls',
          ruleOrCode: 'pmd-apex',
          message: 'ApexDoc missing',
          reason: 'pre_existing_on_base_branch',
          evidence: 'Confirmed failing on base branch',
          quarantinedAt: '2026-12-28T00:00:00Z',
        },
      ],
    };

    const pack = buildPrHandoffPack(
      session,
      {
        featureTitle: 'Account Sync',
        businessSummary: 'Sync accounts',
        userStory: 'As a user...',
        acceptanceCriteria: ['Accounts sync'],
        affectedDomains: ['Account'],
        functionalRequirements: ['Sync'],
        nonFunctionalRequirements: [],
        openQuestions: [],
      },
      ['force-app/main/default/classes/AccountService.cls']
    );

    assert.match(pack.markdown, /### Quarantined Pre-Existing \/ Unrelated Validation Failures/);
    assert.match(pack.markdown, /\[quality_gate\]/);
    assert.match(pack.markdown, /LegacyBrokenHelper\.cls/);
    assert.match(pack.markdown, /pre_existing_on_base_branch/);
  });
});
