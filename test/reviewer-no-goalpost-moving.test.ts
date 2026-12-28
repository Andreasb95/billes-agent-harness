import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ReviewVerdict } from '../src/config/schemas/reviewVerdict';
import { computePerFileHashes, enforceNoGoalpostMoving } from '../src/core/stages/reviewStage';

function makeVerdict(overrides: Partial<ReviewVerdict> = {}): ReviewVerdict {
  return {
    approved: false,
    simplicityAssessment: 'Looks clean.',
    securityAndBulkificationAssessment: 'With sharing present.',
    testAndMockingAssessment: 'Uses Assert.*.',
    summary: 'Review summary for testing.',
    issues: [],
    ...overrides,
  };
}

test('enforceNoGoalpostMoving leaves Round 1 blocking issues untouched', () => {
  const verdict = makeVerdict({
    approved: false,
    issues: [
      {
        severity: 'major',
        ownerRole: 'developer',
        filePath: 'force-app/main/default/classes/AccountService.cls',
        description: 'Missing null check on accountIds',
        recommendation: 'Add early return when empty',
      },
    ],
  });

  const res = enforceNoGoalpostMoving(verdict, {
    reviewCycle: 1,
    changedSinceLastRound: new Set(),
  });

  assert.equal(res.downgradedCount, 0);
  assert.equal(res.verdict.approved, false);
  assert.equal(res.verdict.issues[0].severity, 'major');
});

test('enforceNoGoalpostMoving downgrades brand-new blocking issues on unchanged files in Round 2+ and approves', () => {
  const round1 = makeVerdict({
    approved: false,
    issues: [
      {
        severity: 'major',
        ownerRole: 'developer',
        filePath: 'force-app/main/default/classes/AccountService.cls',
        description: 'Missing null check',
        recommendation: 'Add early return',
      },
    ],
  });

  const round2 = makeVerdict({
    approved: false,
    issues: [
      {
        severity: 'major',
        ownerRole: 'tester',
        filePath: 'force-app/main/default/classes/AccountServiceTest.cls',
        description: 'Could also add a comment above helper method',
        recommendation: 'Add ApexDoc comment',
      },
    ],
  });

  const res = enforceNoGoalpostMoving(round2, {
    reviewCycle: 2,
    previousVerdict: round1,
    changedSinceLastRound: new Set(['force-app/main/default/classes/AccountService.cls']),
  });

  assert.equal(res.downgradedCount, 1);
  assert.equal(res.verdict.approved, true);
  assert.equal(res.verdict.issues[0].severity, 'minor');
  assert.match(res.verdict.issues[0].description, /unchanged since prior review round/i);
});

test('enforceNoGoalpostMoving keeps blocking issues on files modified since Round 1 or flagged in Round 1', () => {
  const round1 = makeVerdict({
    approved: false,
    issues: [
      {
        severity: 'major',
        ownerRole: 'developer',
        filePath: 'force-app/main/default/classes/AccountService.cls',
        description: 'Missing null check',
        recommendation: 'Add early return',
      },
    ],
  });

  const round2 = makeVerdict({
    approved: false,
    issues: [
      {
        severity: 'critical',
        ownerRole: 'developer',
        filePath: 'force-app/main/default/classes/AccountService.cls',
        description: 'Regression introduced in repair diff: SOQL inside loop',
        recommendation: 'Move SOQL outside loop',
      },
      {
        severity: 'major',
        ownerRole: 'tester',
        filePath: 'force-app/main/default/classes/AccountServiceTest.cls',
        description: 'Late nitpick on unchanged test file',
        recommendation: 'Rename local variable',
      },
    ],
  });

  const res = enforceNoGoalpostMoving(round2, {
    reviewCycle: 2,
    previousVerdict: round1,
    changedSinceLastRound: new Set(['force-app/main/default/classes/AccountService.cls']),
  });

  assert.equal(res.downgradedCount, 1);
  assert.equal(res.verdict.approved, false);
  assert.equal(res.verdict.issues[0].severity, 'critical');
  assert.equal(res.verdict.issues[1].severity, 'minor');
});

test('computePerFileHashes detects content changes across rounds', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rev-hash-test-'));
  try {
    const fileA = 'a.cls';
    const fileB = 'b.cls';
    await fs.writeFile(path.join(tmpDir, fileA), 'public class A { Integer x = 1; }', 'utf8');
    await fs.writeFile(path.join(tmpDir, fileB), 'public class B { Integer y = 1; }', 'utf8');

    const round1Hashes = await computePerFileHashes(tmpDir, [fileA, fileB]);
    await fs.writeFile(path.join(tmpDir, fileA), 'public class A { Integer x = 2; }', 'utf8');
    const round2Hashes = await computePerFileHashes(tmpDir, [fileA, fileB]);

    assert.notEqual(round1Hashes.get(fileA), round2Hashes.get(fileA));
    assert.equal(round1Hashes.get(fileB), round2Hashes.get(fileB));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
