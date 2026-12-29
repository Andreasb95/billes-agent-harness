import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SELF_HEALING_CONFIG } from '../../src/config/schemas/qualityConfig.ts';
import { getCheckpointsDir, listStepCheckpoints, recordCheckpointFailures } from '../../src/core/checkpointStore.ts';
import { detectRecurringFailures, hashFailureSignature } from '../../src/self-healing/detector.ts';
import type { EvalReplaySummary, HealingProposal } from '../../src/self-healing/types.ts';
import {
  assertDiffPathsAllowed,
  assertPathAllowed,
  validateProposalInWorktree,
} from '../../src/self-healing/validator.ts';

test('recordCheckpointFailures writes failures.json and listStepCheckpoints skips it', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sh-cp-'));
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = path.join(tmpDir, 'specs');
  try {
    await recordCheckpointFailures(tmpDir, 'spec-1', [
      {
        source: 'preflight',
        code: 'MISSING_COMPANION_META',
        message: 'Missing -meta.xml for Foo.cls',
        files: ['force-app/main/default/classes/Foo.cls'],
      },
    ]);
    await recordCheckpointFailures(tmpDir, 'spec-1', [
      {
        source: 'review_gate',
        code: 'REVIEW_MAJOR_DEVELOPER',
        message: 'Missing with sharing',
        files: ['force-app/main/default/classes/Foo.cls'],
      },
    ]);

    const raw = await fs.readFile(path.join(getCheckpointsDir(tmpDir, 'spec-1'), 'failures.json'), 'utf-8');
    const entries = JSON.parse(raw) as Array<{ source: string; code: string }>;
    assert.equal(entries.length, 2);
    assert.equal(entries[0].source, 'preflight');
    assert.equal(entries[1].source, 'review_gate');

    const checkpoints = await listStepCheckpoints(tmpDir, 'spec-1');
    assert.equal(checkpoints.length, 0);
  } finally {
    if (prevSpecsRoot === undefined) {
      delete process.env.BILLES_SPECS_ROOT;
    } else {
      process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    }
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('detectRecurringFailures groups by normalized source:code hash, filters by minOccurrences, and sorts by frequency', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sh-detect-'));
  try {
    const cpDir = path.join(tmpDir, '.harness', 'checkpoints');
    await fs.mkdir(path.join(cpDir, 'spec-a'), { recursive: true });
    await fs.mkdir(path.join(cpDir, 'spec-b'), { recursive: true });
    await fs.mkdir(path.join(cpDir, 'spec-c'), { recursive: true });

    await fs.writeFile(
      path.join(cpDir, 'spec-a', 'failures.json'),
      JSON.stringify([
        {
          source: 'preflight',
          code: 'MISSING_COMPANION_META',
          message: 'Missing meta for A.cls',
          files: ['A.cls'],
          recordedAt: '2026-12-01T10:00:00.000Z',
        },
        {
          source: 'test_gate',
          code: 'APEX_TEST_FAILURE',
          message: 'Assertion failed',
          files: ['A_Test.cls'],
          recordedAt: '2026-12-01T10:05:00.000Z',
        },
      ]),
      'utf-8'
    );

    await fs.writeFile(
      path.join(cpDir, 'spec-b', 'failures.json'),
      JSON.stringify([
        {
          source: 'preflight',
          code: '  missing_companion_meta  ',
          message: 'Missing meta for B.cls',
          files: ['B.cls'],
          recordedAt: '2026-12-02T10:00:00.000Z',
        },
        {
          source: 'review_gate',
          code: 'SOQL_IN_LOOP',
          message: 'SOQL inside for loop',
          files: ['B.cls'],
          recordedAt: '2026-12-02T11:00:00.000Z',
        },
      ]),
      'utf-8'
    );

    await fs.writeFile(
      path.join(cpDir, 'spec-c', 'failures.json'),
      JSON.stringify([
        {
          source: 'review_gate',
          code: 'SOQL_IN_LOOP',
          message: 'SOQL inside for loop',
          files: ['C.cls'],
        },
        {
          source: 'review_gate',
          code: 'SOQL_IN_LOOP',
          message: 'SOQL inside for loop again',
          files: ['C2.cls'],
        },
      ]),
      'utf-8'
    );

    const results = await detectRecurringFailures(cpDir, 2);
    assert.equal(results.length, 2);

    // Highest frequency first: review_gate:SOQL_IN_LOOP (3) then preflight:MISSING_COMPANION_META (2)
    assert.equal(results[0].source, 'review_gate');
    assert.equal(results[0].code, 'SOQL_IN_LOOP');
    assert.equal(results[0].occurrences, 3);
    assert.equal(results[0].signatureHash, hashFailureSignature('review_gate', 'SOQL_IN_LOOP'));
    assert.deepEqual(results[0].specIds, ['spec-b', 'spec-c']);

    assert.equal(results[1].source, 'preflight');
    assert.equal(results[1].occurrences, 2);
    assert.equal(results[1].signatureHash, hashFailureSignature('preflight', 'MISSING_COMPANION_META'));
    assert.deepEqual(results[1].specIds, ['spec-a', 'spec-b']);

    const strictResults = await detectRecurringFailures(cpDir, 3);
    assert.equal(strictResults.length, 1);
    assert.equal(strictResults[0].code, 'SOQL_IN_LOOP');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('assertPathAllowed & assertDiffPathsAllowed enforce immutable control-plane boundary', () => {
  const cfg = { ...DEFAULT_SELF_HEALING_CONFIG };

  // Valid allowlisted paths
  assert.equal(assertPathAllowed('.agent/skills/platform-apex-generate/SKILL.md', cfg), '.agent/skills/platform-apex-generate/SKILL.md');
  assert.equal(assertPathAllowed('.agent/rules/apex-rules.md', cfg), '.agent/rules/apex-rules.md');

  // Blocked traversal and immutable paths
  assert.throws(() => assertPathAllowed('../.agent/skills/foo.md', cfg), /traversal/i);
  assert.throws(() => assertPathAllowed('.agent/skills/../../src/core/harnessOrchestrator.ts', cfg), /traversal/i);
  assert.throws(() => assertPathAllowed('src/core/harnessOrchestrator.ts', cfg), /immutable/i);
  assert.throws(() => assertPathAllowed('test/core.test.ts', cfg), /immutable/i);
  assert.throws(() => assertPathAllowed('.harness/proposals/prop-1.json', cfg), /immutable/i);
  assert.throws(() => assertPathAllowed('harness.config.json', cfg), /immutable/i);
  assert.throws(() => assertPathAllowed('README.md', cfg), /outside mutable allowlist/i);

  // Multi-file diff sneaking in an immutable file must be rejected
  const sneakyDiff = [
    '--- a/.agent/skills/platform-apex-generate/SKILL.md',
    '+++ b/.agent/skills/platform-apex-generate/SKILL.md',
    '@@ -1,1 +1,2 @@',
    ' # Apex',
    '+Always use with sharing.',
    '--- a/src/core/harnessOrchestrator.ts',
    '+++ b/src/core/harnessOrchestrator.ts',
    '@@ -1,1 +1,2 @@',
    ' // orchestrator',
    '+// sneaky edit',
  ].join('\n');

  assert.throws(() => assertDiffPathsAllowed(sneakyDiff, cfg), /immutable/i);

  const cleanDiff = [
    '--- a/.agent/skills/platform-apex-generate/SKILL.md',
    '+++ b/.agent/skills/platform-apex-generate/SKILL.md',
    '@@ -1,1 +1,2 @@',
    ' # Apex',
    '+Always use with sharing.',
  ].join('\n');

  assert.deepEqual(assertDiffPathsAllowed(cleanDiff, cfg), ['.agent/skills/platform-apex-generate/SKILL.md']);
});

test('validateProposalInWorktree approves only on 0 regressions + strict improvement and always cleans up worktree', async () => {
  const cfg = { ...DEFAULT_SELF_HEALING_CONFIG };
  const proposal: HealingProposal = {
    proposalId: 'prop-test123',
    signatureHash: 'abc123',
    targetFile: '.agent/skills/platform-apex-generate/SKILL.md',
    rationale: 'Remind developer to include companion -meta.xml',
    unifiedDiff: [
      '--- a/.agent/skills/platform-apex-generate/SKILL.md',
      '+++ b/.agent/skills/platform-apex-generate/SKILL.md',
      '@@ -1,1 +1,2 @@',
      ' # Apex',
      '+Always generate companion -meta.xml.',
    ].join('\n'),
    createdAt: new Date().toISOString(),
  };

  let removedCount = 0;
  const makeSummary = (results: Array<{ scenarioId: string; passed: boolean; score: number }>): EvalReplaySummary => {
    const passed = results.filter((r) => r.passed).length;
    return {
      passed,
      failed: results.length - passed,
      total: results.length,
      averageScore: Math.round(results.reduce((s, r) => s + r.score, 0) / results.length),
      scenarioResults: results,
    };
  };

  // Case 1: 0 regressions + improvement -> APPROVED
  let evalCall = 0;
  const approvedVerdict = await validateProposalInWorktree('/repo', '/rec.json', proposal, cfg, {
    createWorktree: async () => {},
    applyPatch: async () => {},
    removeWorktree: async () => {
      removedCount += 1;
    },
    runOfflineEval: async () => {
      evalCall += 1;
      if (evalCall === 1) {
        return makeSummary([
          { scenarioId: 's1', passed: true, score: 85 },
          { scenarioId: 's2', passed: false, score: 40 },
        ]);
      }
      return makeSummary([
        { scenarioId: 's1', passed: true, score: 88 },
        { scenarioId: 's2', passed: true, score: 90 },
      ]);
    },
  });
  assert.equal(approvedVerdict.approved, true);
  assert.deepEqual(approvedVerdict.regressions, []);
  assert.deepEqual(approvedVerdict.improvements, ['s2']);
  assert.equal(removedCount, 1);

  // Case 2: Regression detected (even if total passed increased) -> REJECTED
  evalCall = 0;
  const regressedVerdict = await validateProposalInWorktree('/repo', '/rec.json', proposal, cfg, {
    createWorktree: async () => {},
    applyPatch: async () => {},
    removeWorktree: async () => {
      removedCount += 1;
    },
    runOfflineEval: async () => {
      evalCall += 1;
      if (evalCall === 1) {
        return makeSummary([
          { scenarioId: 's1', passed: true, score: 85 },
          { scenarioId: 's2', passed: false, score: 40 },
          { scenarioId: 's3', passed: false, score: 45 },
        ]);
      }
      return makeSummary([
        { scenarioId: 's1', passed: false, score: 50 },
        { scenarioId: 's2', passed: true, score: 90 },
        { scenarioId: 's3', passed: true, score: 92 },
      ]);
    },
  });
  assert.equal(regressedVerdict.approved, false);
  assert.deepEqual(regressedVerdict.regressions, ['s1']);
  assert.equal(removedCount, 2);

  // Case 3: No improvement -> REJECTED
  evalCall = 0;
  const noImproveVerdict = await validateProposalInWorktree('/repo', '/rec.json', proposal, cfg, {
    createWorktree: async () => {},
    applyPatch: async () => {},
    removeWorktree: async () => {
      removedCount += 1;
    },
    runOfflineEval: async () => {
      evalCall += 1;
      return makeSummary([
        { scenarioId: 's1', passed: true, score: 85 },
        { scenarioId: 's2', passed: false, score: 40 },
      ]);
    },
  });
  assert.equal(noImproveVerdict.approved, false);
  assert.deepEqual(noImproveVerdict.regressions, []);
  assert.equal(removedCount, 3);
});
