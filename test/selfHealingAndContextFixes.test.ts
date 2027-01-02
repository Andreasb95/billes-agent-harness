import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_SELF_HEALING_CONFIG } from '../src/config/schemas/qualityConfig.ts';
import { runEvalSuite } from '../src/evals/evalRunner.ts';
import { EVAL_SCENARIOS } from '../src/evals/scenarios.ts';
import {
  MAX_PROMPT_TOKENS_BY_PROVIDER,
  resolveDiscreteCompactionThreshold,
} from '../src/providers/httpRetry.ts';
import { getModelContextWindow } from '../src/providers/providerFactory.ts';
import { normalizeUnifiedDiffTrailingNewline } from '../src/self-healing/delivery.ts';
import { hashFailureSignature } from '../src/self-healing/detector.ts';
import { mergeFailureSignatures } from '../src/self-healing/index.ts';
import type { EvalReplaySummary, FailureSignature, HealingProposal } from '../src/self-healing/types.ts';
import { validateProposalInWorktree } from '../src/self-healing/validator.ts';

test('PROV-1: getModelContextWindow resolves exact, pattern-matched, and fallback windows', () => {
  // OpenAI GPT-4.1 family (1M)
  assert.equal(getModelContextWindow('gpt-4.1'), 1_000_000);
  assert.equal(getModelContextWindow('gpt-4.1-mini'), 1_000_000);
  assert.equal(getModelContextWindow('gpt-4.1-nano'), 1_000_000);
  assert.equal(getModelContextWindow('gpt-4.1-2025-04-14'), 1_000_000);

  // OpenAI GPT-5 family (400k)
  assert.equal(getModelContextWindow('gpt-5'), 400_000);
  assert.equal(getModelContextWindow('gpt-5.1'), 400_000);
  assert.equal(getModelContextWindow('gpt-5.2-codex'), 400_000);

  // OpenAI reasoning o1/o3/o4-mini family (200k)
  assert.equal(getModelContextWindow('o3'), 200_000);
  assert.equal(getModelContextWindow('o3-pro'), 200_000);
  assert.equal(getModelContextWindow('o4-mini'), 200_000);
  assert.equal(getModelContextWindow('o1'), 200_000);

  // Anthropic Claude 3.5 / 3.7 / 4.x family (200k)
  assert.equal(getModelContextWindow('claude-sonnet-4.6'), 200_000);
  assert.equal(getModelContextWindow('claude-opus-4-1'), 200_000);
  assert.equal(getModelContextWindow('claude-3-7-sonnet'), 200_000);
  assert.equal(getModelContextWindow('claude-3-5-sonnet-20241022'), 200_000);

  // Google Gemini 2.0 / 2.5 / 3.x family (1M)
  assert.equal(getModelContextWindow('gemini-3-pro'), 1_000_000);
  assert.equal(getModelContextWindow('gemini-2.5-pro'), 1_000_000);
  assert.equal(getModelContextWindow('gemini-2.0-flash'), 1_000_000);

  // Existing exact mappings & safe 128k fallback
  assert.equal(getModelContextWindow('gpt-4o'), 128_000);
  assert.equal(getModelContextWindow('fusion'), 200_000);
  assert.equal(getModelContextWindow('unknown-future-model'), 128_000);
  assert.equal(getModelContextWindow(undefined), 128_000);
});

test('PROV-1: resolveDiscreteCompactionThreshold respects 1M OpenAI cap and model windows', () => {
  assert.equal(MAX_PROMPT_TOKENS_BY_PROVIDER.openai, 1_000_000);

  // Default compaction ratio = 0.65
  assert.equal(resolveDiscreteCompactionThreshold('openai', 'gpt-4.1'), 650_000);
  assert.equal(resolveDiscreteCompactionThreshold('openai', 'o3'), 130_000);
  assert.equal(resolveDiscreteCompactionThreshold('openai', 'gpt-5'), 260_000);
  assert.equal(resolveDiscreteCompactionThreshold('anthropic', 'claude-sonnet-4.6'), 130_000);
  assert.equal(resolveDiscreteCompactionThreshold('gemini', 'gemini-3-pro'), 650_000);
  assert.equal(resolveDiscreteCompactionThreshold('openai', 'unknown-custom-model'), 83_200);
});

test('HEAL-1: normalizeUnifiedDiffTrailingNewline ensures trailing LF without doubling', () => {
  const withoutLf = '--- a/.agent/rules/apex.md\n+++ b/.agent/rules/apex.md\n@@ -1 +1,2 @@\n # Apex\n+Rule';
  const withLf = `${withoutLf}\n`;

  assert.equal(normalizeUnifiedDiffTrailingNewline(withoutLf), withLf);
  assert.equal(normalizeUnifiedDiffTrailingNewline(withLf), withLf);
});

test('HEAL-1: runEvalSuite copies overlayRulesDir into eval workspace .agent/rules', async () => {
  const tmpRulesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-overlay-rules-'));
  try {
    await fs.writeFile(
      path.join(tmpRulesDir, 'custom-apex-rule.md'),
      '# Custom Rule\nAlways enforce with sharing.\n',
      'utf-8'
    );

    let observedRuleContent: string | undefined;
    const scenarioId = EVAL_SCENARIOS[0].id;

    await runEvalSuite({
      scenarioIds: [scenarioId],
      overlayRulesDir: tmpRulesDir,
      completionDriverFactory: (_scenario, workspaceRoot) => {
        return async () => {
          if (observedRuleContent === undefined) {
            const copiedPath = path.join(workspaceRoot, '.agent', 'rules', 'custom-apex-rule.md');
            observedRuleContent = await fs.readFile(copiedPath, 'utf-8');
          }
          // Abort pipeline immediately after verifying overlay copy
          throw new Error('STOP_AFTER_OVERLAY_CHECK');
        };
      },
    });

    assert.equal(observedRuleContent, '# Custom Rule\nAlways enforce with sharing.\n');
  } finally {
    await fs.rm(tmpRulesDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('HEAL-1: validateProposalInWorktree passes overlayRulesDir alongside overlaySkillsDir', async () => {
  const cfg = { ...DEFAULT_SELF_HEALING_CONFIG };
  const proposal: HealingProposal = {
    proposalId: 'prop-rules-overlay',
    signatureHash: 'hash-rules',
    targetFile: '.agent/rules/apex.md',
    rationale: 'Add sharing rule',
    unifiedDiff: [
      '--- a/.agent/rules/apex.md',
      '+++ b/.agent/rules/apex.md',
      '@@ -1,1 +1,2 @@',
      ' # Rules',
      '+Always declare sharing.',
    ].join('\n'),
    createdAt: new Date().toISOString(),
  };

  const evalCalls: Array<{ overlaySkillsDir?: string; overlayRulesDir?: string }> = [];
  const makeSummary = (passed: boolean): EvalReplaySummary => ({
    passed: passed ? 1 : 0,
    failed: passed ? 0 : 1,
    total: 1,
    averageScore: passed ? 92 : 40,
    scenarioResults: [{ scenarioId: 's1', passed, score: passed ? 92 : 40 }],
  });

  const verdict = await validateProposalInWorktree('/repo', '/rec.json', proposal, cfg, {
    createWorktree: async (_repo, wtPath) => {
      await fs.mkdir(path.join(wtPath, '.agent', 'skills'), { recursive: true });
      await fs.mkdir(path.join(wtPath, '.agent', 'rules'), { recursive: true });
    },
    applyPatch: async () => {},
    removeWorktree: async (_repo, wtPath) => {
      await fs.rm(wtPath, { recursive: true, force: true });
    },
    runOfflineEval: async (opts) => {
      evalCalls.push({
        overlaySkillsDir: opts.overlaySkillsDir,
        overlayRulesDir: opts.overlayRulesDir,
      });
      return makeSummary(evalCalls.length === 2);
    },
  });

  assert.equal(verdict.approved, true);
  assert.equal(evalCalls.length, 2);
  assert.equal(evalCalls[0].overlaySkillsDir, undefined);
  assert.equal(evalCalls[0].overlayRulesDir, undefined);
  assert.ok(evalCalls[1].overlaySkillsDir?.endsWith(path.join('.agent', 'skills')));
  assert.ok(evalCalls[1].overlayRulesDir?.endsWith(path.join('.agent', 'rules')));
});

test('HEAL-1: mergeFailureSignatures merges user and legacy checkpoint signatures cleanly without double-counting', () => {
  const hashShared = hashFailureSignature('preflight', 'MISSING_META');
  const hashDup = hashFailureSignature('review_gate', 'SOQL_IN_LOOP');
  const hashLegacyOnly = hashFailureSignature('test_gate', 'ASSERT_FAIL');

  const userSigs: FailureSignature[] = [
    {
      signatureHash: hashShared,
      source: 'preflight',
      code: 'MISSING_META',
      occurrences: 1,
      specIds: ['spec-user-1'],
      sampleMessages: ['Missing meta in user dir'],
      affectedFiles: ['Foo.cls'],
      firstSeenAt: '2026-12-02T10:00:00.000Z',
      lastSeenAt: '2026-12-02T10:00:00.000Z',
    },
    {
      signatureHash: hashDup,
      source: 'review_gate',
      code: 'SOQL_IN_LOOP',
      occurrences: 2,
      specIds: ['spec-same-1'],
      sampleMessages: ['SOQL in loop'],
      affectedFiles: ['Bar.cls'],
    },
  ];

  const legacySigs: FailureSignature[] = [
    {
      signatureHash: hashShared,
      source: 'preflight',
      code: 'MISSING_META',
      occurrences: 1,
      specIds: ['spec-legacy-1'],
      sampleMessages: ['Missing meta in legacy dir'],
      affectedFiles: ['Baz.cls'],
      firstSeenAt: '2026-12-01T10:00:00.000Z',
      lastSeenAt: '2026-12-01T10:00:00.000Z',
    },
    {
      signatureHash: hashDup,
      source: 'review_gate',
      code: 'SOQL_IN_LOOP',
      occurrences: 2,
      specIds: ['spec-same-1'],
      sampleMessages: ['SOQL in loop'],
      affectedFiles: ['Bar.cls'],
    },
    {
      signatureHash: hashLegacyOnly,
      source: 'test_gate',
      code: 'ASSERT_FAIL',
      occurrences: 3,
      specIds: ['spec-legacy-2', 'spec-legacy-3'],
      sampleMessages: ['Assert failed'],
      affectedFiles: ['QuxTest.cls'],
    },
  ];

  const merged = mergeFailureSignatures(userSigs, legacySigs, 2);
  assert.equal(merged.length, 3);

  // Sorted by occurrences descending: ASSERT_FAIL (3), then the two with 2 occurrences
  assert.equal(merged[0].code, 'ASSERT_FAIL');
  assert.equal(merged[0].occurrences, 3);

  const shared = merged.find((s) => s.signatureHash === hashShared)!;
  assert.equal(shared.occurrences, 2);
  assert.deepEqual(shared.specIds, ['spec-legacy-1', 'spec-user-1']);
  assert.deepEqual(shared.affectedFiles, ['Baz.cls', 'Foo.cls']);
  assert.equal(shared.firstSeenAt, '2026-12-01T10:00:00.000Z');
  assert.equal(shared.lastSeenAt, '2026-12-02T10:00:00.000Z');

  // Same specId in both dirs must not double-count
  const dup = merged.find((s) => s.signatureHash === hashDup)!;
  assert.equal(dup.occurrences, 2);
  assert.deepEqual(dup.specIds, ['spec-same-1']);
});
