import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEFAULT_AUTONOMY_PLAN_GUARDRAILS,
  DEFAULT_SELF_HEALING_CONFIG,
  HarnessConfigSchema,
} from '../../src/config/schemas/qualityConfig';
import type { SwarmPlan } from '../../src/config/schemas/swarmPlan';
import {
  CircuitBreakerError,
  assertRunCostWithinBudget,
  estimateRunCostUsd,
  evaluatePlanGuardrails,
  isSpecToPrMode,
} from '../../src/core/autonomy';
import type { WorkflowUsageSummary } from '../../src/core/usageTracker';
import { deliverHealingProposalPr } from '../../src/self-healing/delivery';

function makePlan(overrides: Partial<SwarmPlan> = {}): SwarmPlan {
  return {
    architectureSummary: 'Implement Account trigger handler and service.',
    complexity: 'low',
    complexityRationale: 'Single object domain.',
    detectedMockingPattern: 'StubProvider',
    suggestedBranchName: 'feat/account-handler',
    openQuestions: [],
    developerPackages: [
      {
        id: 'dev-1',
        title: 'Account Service',
        specialty: 'apex-backend',
        instructions: 'Implement AccountService.cls',
        allowedFiles: [
          'force-app/main/default/classes/AccountService.cls',
          'force-app/main/default/classes/AccountService.cls-meta.xml',
        ],
        dependsOn: [],
        requiredSkills: [],
      },
    ],
    testPackages: [],
    ...overrides,
  };
}

function makeUsage(overrides: Partial<WorkflowUsageSummary> = {}): WorkflowUsageSummary {
  return {
    totalInputTokens: 1000,
    totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0,
    totalOutputTokens: 500,
    totalAiCredits: 0,
    totalCalls: 1,
    totalToolCalls: 0,
    byAgent: {},
    ...overrides,
  };
}

describe('spec-to-pr autonomous mode', () => {
  it('parses autonomy and selfHealing.delivery config with safe defaults', () => {
    const defaultCfg = HarnessConfigSchema.parse({});
    assert.equal(defaultCfg.autonomy.mode, 'interactive');
    assert.equal(defaultCfg.autonomy.defaultBaseBranch, 'main');
    assert.equal(defaultCfg.autonomy.autoApprovePlan, true);
    assert.equal(defaultCfg.autonomy.maxDevRetries, 3);
    assert.equal(defaultCfg.autonomy.maxRunCostUsd, 5.0);
    assert.equal(defaultCfg.autonomy.onFailure, 'open_draft_pr');
    assert.equal(defaultCfg.autonomy.autoCreatePr, true);
    assert.equal(defaultCfg.autonomy.skipDeployGate, true);
    assert.equal(defaultCfg.selfHealing.delivery, 'proposal_file');
    assert.equal(isSpecToPrMode(defaultCfg), false);

    const autoCfg = HarnessConfigSchema.parse({
      autonomy: {
        mode: 'spec-to-pr',
        maxDevRetries: 4,
        maxRunCostUsd: 8.5,
      },
      selfHealing: {
        delivery: 'pull_request',
      },
    });
    assert.equal(isSpecToPrMode(autoCfg), true);
    assert.equal(autoCfg.autonomy.maxDevRetries, 4);
    assert.equal(autoCfg.autonomy.maxRunCostUsd, 8.5);
    assert.equal(autoCfg.selfHealing.delivery, 'pull_request');
  });

  it('approves valid plans within guardrails', () => {
    const res = evaluatePlanGuardrails(makePlan(), DEFAULT_AUTONOMY_PLAN_GUARDRAILS);
    assert.equal(res.passed, true);
    assert.deepEqual(res.violations, []);
    assert.equal(res.packageCount, 1);
    assert.equal(res.uniqueFilesCount, 2);
  });

  it('rejects plans exceeding maxPackages or maxFilesChanged', () => {
    const manyPkgs = Array.from({ length: 7 }, (_, i) => ({
      id: `dev-${i + 1}`,
      title: `Pkg ${i + 1}`,
      specialty: 'apex-backend' as const,
      instructions: 'Apex class',
      allowedFiles: [`force-app/main/default/classes/Cls${i + 1}.cls`],
      dependsOn: [],
      requiredSkills: [],
    }));
    const pkgRes = evaluatePlanGuardrails(
      makePlan({ developerPackages: manyPkgs }),
      { ...DEFAULT_AUTONOMY_PLAN_GUARDRAILS, maxPackages: 6 }
    );
    assert.equal(pkgRes.passed, false);
    assert.ok(pkgRes.violations.some((v) => v.includes('maxPackages=6')));

    const manyFiles = Array.from({ length: 5 }, (_, i) => `force-app/main/default/classes/F${i}.cls`);
    const fileRes = evaluatePlanGuardrails(
      makePlan({
        developerPackages: [
          {
            id: 'dev-1',
            title: 'Many files',
            specialty: 'apex-backend',
            instructions: 'Files',
            allowedFiles: manyFiles,
            dependsOn: [],
            requiredSkills: [],
          },
        ],
      }),
      { ...DEFAULT_AUTONOMY_PLAN_GUARDRAILS, maxFilesChanged: 3 }
    );
    assert.equal(fileRes.passed, false);
    assert.ok(fileRes.violations.some((v) => v.includes('maxFilesChanged=3')));
  });

  it('rejects plans targeting protectedPaths or destructive changes', () => {
    const protectedRes = evaluatePlanGuardrails(
      makePlan({
        developerPackages: [
          {
            id: 'dev-1',
            title: 'Touch workflow',
            specialty: 'apex-backend',
            instructions: 'Edit CI',
            allowedFiles: ['.github/workflows/ci.yml', 'src/self-healing/validator.ts'],
            dependsOn: [],
            requiredSkills: [],
          },
        ],
      }),
      DEFAULT_AUTONOMY_PLAN_GUARDRAILS
    );
    assert.equal(protectedRes.passed, false);
    assert.equal(protectedRes.violations.length, 2);

    const destructiveRes = evaluatePlanGuardrails(
      makePlan({
        developerPackages: [
          {
            id: 'dev-1',
            title: 'Cleanup',
            specialty: 'metadata-config',
            instructions: 'Remove fields',
            allowedFiles: ['manifest/destructiveChangesPost.xml'],
            dependsOn: [],
            requiredSkills: [],
          },
        ],
      }),
      DEFAULT_AUTONOMY_PLAN_GUARDRAILS
    );
    assert.equal(destructiveRes.passed, false);
    assert.ok(destructiveRes.violations.some((v) => v.includes('destructiveChangesPost.xml')));
  });

  it('enforces maxRunCostUsd circuit breaker', () => {
    // AI credits alone do not equate 1:1 to USD ($0.04/credit fallback when tokens=0, or token-based when tokens>0)
    assert.doesNotThrow(() => {
      assertRunCostWithinBudget(makeUsage({ totalAiCredits: 10, totalInputTokens: 50_000, totalOutputTokens: 5_000 }), 5.0);
    });
    assert.doesNotThrow(() => {
      assertRunCostWithinBudget(makeUsage({ totalAiCredits: 50, totalInputTokens: 0, totalOutputTokens: 0 }), 5.0);
    });

    assert.throws(
      () => {
        assertRunCostWithinBudget(makeUsage({ totalAiCredits: 130, totalInputTokens: 0, totalOutputTokens: 0 }), 5.0);
      },
      (err: unknown) => err instanceof CircuitBreakerError && err.breaker === 'MAX_RUN_COST'
    );

    const fallbackCost = estimateRunCostUsd(
      makeUsage({ totalInputTokens: 1_000_000, totalOutputTokens: 200_000, totalAiCredits: 0 })
    );
    assert.equal(fallbackCost, 6);
    assert.throws(
      () => {
        assertRunCostWithinBudget(
          makeUsage({ totalInputTokens: 1_000_000, totalOutputTokens: 200_000, totalAiCredits: 0 }),
          5.0
        );
      },
      (err: unknown) => err instanceof CircuitBreakerError && err.breaker === 'MAX_RUN_COST'
    );
  });

  it('blocks self-healing PR delivery when proposal targets immutable path', async () => {
    await assert.rejects(
      async () => {
        await deliverHealingProposalPr({
          repoRoot: path.join(os.tmpdir(), 'nonexistent-repo'),
          proposal: {
            proposalId: 'prop-1',
            signatureHash: 'abc',
            targetFile: 'src/core/harnessOrchestrator.ts',
            rationale: 'illegal',
            unifiedDiff: '--- a/src/core/harnessOrchestrator.ts\n+++ b/src/core/harnessOrchestrator.ts\n',
            createdAt: new Date().toISOString(),
          },
          verdict: {
            approved: true,
            reason: 'ok',
            baseline: { passed: 1, failed: 1, total: 2, averageScore: 0.5, scenarioResults: [] },
            candidate: { passed: 2, failed: 0, total: 2, averageScore: 1.0, scenarioResults: [] },
            regressions: [],
            improvements: ['s1'],
            validatedAt: new Date().toISOString(),
          },
          signature: {
            signatureHash: 'abc',
            source: 'preflight',
            code: 'TEST',
            occurrences: 2,
            specIds: ['s1', 's2'],
            sampleMessages: ['err'],
            affectedFiles: ['a.cls'],
          },
          baseBranch: 'main',
          config: {
            ...DEFAULT_SELF_HEALING_CONFIG,
            delivery: 'pull_request',
          },
        });
      },
      /immutable|allowlist/i
    );
  });
});
