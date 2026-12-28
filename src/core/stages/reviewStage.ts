import { ROLE_POLICIES, isToolAllowed, resolveEffectiveTier } from '../../config/agentPolicies';
import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { formatDesignDecisionsSection } from '../../config/schemas/designDecisions';
import { QualityToolConfig } from '../../config/schemas/qualityConfig';
import { ReviewVerdict, ReviewVerdictSchema } from '../../config/schemas/reviewVerdict';
import { SwarmPlan, TestPackage, WorkPackage } from '../../config/schemas/swarmPlan';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import { createGitDiffTool, getChangedFilesBetweenBranches } from '../../tools/gitTools';
import { createLwcBrowserVerifyTool } from '../../tools/lwcBrowserVerifyTool';
import { createQualityToolsTool, runConfiguredQualityTool } from '../../tools/qualityTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { toCompactPromptSchemaJson } from '../../utils/processRunner';
import { recordCheckpointFailures } from '../checkpointStore';
import { buildLocalDependencyGraph } from '../dependencyGraph';
import {
  evaluateValidationQuarantine,
  parseQualityToolFindings,
  verifyFailuresOnBaseBranch,
} from '../gates/testImpactQuarantine';
import { SpecSession } from '../specStore';
import { assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';
import { BranchAndSyncResult } from './branchAndSyncStage';
import { DevTestCycleState, runDevTestValidationCycle } from './devTestStage';
import { PipelineContext, generateValidatedJson, persistSession } from './pipelineHelpers';

export interface OwningPackagesResult {
  developerPackages: WorkPackage[];
  testPackages: TestPackage[];
}

/**
 * Finds the developer and/or test packages that own a given file path.
 */
export function findOwningPackages(filePath: string, plan: SwarmPlan): OwningPackagesResult {
  const norm = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const matches = (allowed: string[]) =>
    allowed.some((f) => f === norm || f.endsWith(`/${norm}`) || norm.endsWith(`/${f}`));

  return {
    developerPackages: plan.developerPackages.filter((p) => matches(p.allowedFiles)),
    testPackages: plan.testPackages.filter((tp) => matches(tp.allowedFiles)),
  };
}

function routeReviewIssuesToState(
  verdict: ReviewVerdict,
  plan: SwarmPlan,
  state: DevTestCycleState
): void {
  const devFeedback = new Map<string, string[]>();
  const testFeedback = new Map<string, string[]>();
  const devRerunSet = new Set<string>();
  const testRerunSet = new Set<string>();

  for (const issue of verdict.issues) {
    if (issue.severity === 'minor') continue;
    const msg = `[Reviewer ${issue.severity}] ${issue.filePath}: ${issue.description} — ${issue.recommendation}`;

    const owners = findOwningPackages(issue.filePath, plan);
    if (issue.ownerRole === 'developer') {
      const explicit = issue.packageId ? plan.developerPackages.find((p) => p.id === issue.packageId) : undefined;
      const target = explicit ?? owners.developerPackages[0];
      if (target) {
        devRerunSet.add(target.id);
        devFeedback.set(target.id, [...(devFeedback.get(target.id) ?? []), msg]);
      }
    } else {
      const explicit = issue.packageId ? plan.testPackages.find((p) => p.id === issue.packageId) : undefined;
      const target = explicit ?? owners.testPackages[0];
      if (target) {
        testRerunSet.add(target.id);
        testFeedback.set(target.id, [...(testFeedback.get(target.id) ?? []), msg]);
      }
    }
  }

  state.activeDevPackages = plan.developerPackages.filter((p) => devRerunSet.has(p.id));
  state.activeTestPackages = plan.testPackages.filter(
    (tp) => testRerunSet.has(tp.id) || tp.targetDeveloperPackages.some((d) => devRerunSet.has(d))
  );

  if (state.activeDevPackages.length === 0 && state.activeTestPackages.length === 0) {
    state.activeDevPackages = plan.developerPackages;
    state.activeTestPackages = plan.testPackages;
  }

  state.devFeedbackByPackage = devFeedback;
  state.testFeedbackByPackage = testFeedback;
}

async function runAutoQualityTools(
  ctx: PipelineContext,
  enabledQualityTools: QualityToolConfig[],
  allModifiedFiles: string[],
  featureBranch: string | undefined
): Promise<string> {
  const { adapter, session } = ctx;
  const autoTools = enabledQualityTools.filter((t) => t.autoRunBeforeReview);

  if (autoTools.length === 0) {
    return enabledQualityTools.length > 0
      ? `ENABLED QUALITY TOOLS (run via run_quality_tool): ${enabledQualityTools.map((t) => `${t.id} (${t.preset})`).join(', ')}`
      : '';
  }

  const reports: string[] = [];
  const summaries: NonNullable<SpecSession['qualityResults']> = [];
  adapter.reportProgress(`Running ${autoTools.length} configured code quality tool(s) in parallel...`);
  assertNotAborted(adapter);

  const results = await Promise.all(
    autoTools.map((qTool) =>
      runConfiguredQualityTool(adapter.workspaceRoot, qTool, {
        targetFiles: allModifiedFiles,
        branch: featureBranch,
        sandbox: ctx.harnessConfig.sandbox,
      })
    )
  );

  const quarantineCfg = ctx.harnessConfig.validation.quarantine;
  const canQuarantineQuality =
    quarantineCfg?.enabled && quarantineCfg.appliesTo.includes('quality_gate');
  let depGraph: Awaited<ReturnType<typeof buildLocalDependencyGraph>> | undefined;
  let diffFiles = allModifiedFiles;
  if (canQuarantineQuality && results.some((r) => r.status === 'findings')) {
    depGraph = await buildLocalDependencyGraph(adapter.workspaceRoot).catch(() => undefined);
    const gitChanged = session.baseBranch
      ? await getChangedFilesBetweenBranches(adapter.workspaceRoot, session.baseBranch).catch(() => [])
      : [];
    if (gitChanged.length > 0) {
      diffFiles = gitChanged;
    }
  }

  for (let i = 0; i < results.length; i++) {
    let result = results[i];
    const qTool = autoTools[i];

    if (canQuarantineQuality && result.status === 'findings') {
      const candidates = parseQualityToolFindings(result);
      const qRes = await evaluateValidationQuarantine({
        failures: candidates,
        changedFiles: diffFiles,
        depGraph,
        config: quarantineCfg,
        defaultCategory: 'quality_gate',
        verifyBaseBranch:
          quarantineCfg.verifyOnBaseBranch && session.baseBranch
            ? (candidatePaths) =>
                verifyFailuresOnBaseBranch({
                  repoRoot: adapter.workspaceRoot,
                  baseBranch: session.baseBranch!,
                  testClasses: candidatePaths,
                  runBaseTests: async (wtPath, paths) => {
                    const baseRun = await runConfiguredQualityTool(wtPath, qTool, {
                      targetFiles: paths,
                      branch: session.baseBranch,
                      sandbox: ctx.harnessConfig.sandbox,
                    });
                    return parseQualityToolFindings(baseRun)
                      .flatMap((f) => [
                        f.filePath,
                        f.ruleOrCode && f.filePath ? `${f.ruleOrCode}@${f.filePath}` : undefined,
                      ])
                      .filter((s): s is string => Boolean(s));
                  },
                })
            : undefined,
      });

      if (qRes.quarantined.length > 0) {
        const existingMap = new Map(
          (session.quarantinedFailures ?? []).map((q) => [q.identifier ?? q.testName, q])
        );
        for (const q of qRes.quarantined) {
          existingMap.set(q.identifier, q);
        }
        session.quarantinedFailures = Array.from(existingMap.values());
        adapter.streamText(
          `  - Quarantined ${qRes.quarantined.length} pre-existing \`${result.toolId}\` finding(s).\n`
        );
        if (qRes.blocking.length === 0) {
          result = {
            ...result,
            status: 'passed',
            summary: `${result.summary} (${qRes.quarantined.length} pre-existing finding(s) quarantined)`,
          };
        }
      }
    }

    summaries.push({
      id: result.toolId,
      name: result.name,
      preset: result.preset,
      status: result.status,
      summary: result.summary,
      details: result.details,
    });
    adapter.streamText(
      `- Quality Tool **${result.name}** (\`${result.preset}\`): ${result.status.toUpperCase()} — ${result.summary}\n`
    );
    const MAX_REPORT_DETAILS_CHARS = 2_000;
    const compactDetails =
      result.details.length > MAX_REPORT_DETAILS_CHARS
        ? `${result.details.slice(0, MAX_REPORT_DETAILS_CHARS)}\n... [truncated; call run_quality_tool for full details]`
        : result.details;
    reports.push(
      `### ${result.name} (${result.toolId} / ${result.preset}) -> ${result.status.toUpperCase()}\nSummary: ${result.summary}\nDetails:\n${compactDetails}`
    );
  }

  session.qualityResults = summaries;
  await persistSession(adapter, session);
  return `AUTOMATED CODE QUALITY TOOL REPORTS:\n${reports.join('\n\n')}`;
}

/**
 * Executes the Critical Code Review round loop, including automated quality tools,
 * repair routing back to Developer/Tester, and the human override gate.
 */
export async function runReviewerRoundLoop(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  plan: SwarmPlan,
  state: DevTestCycleState,
  branchInfo: BranchAndSyncResult,
  allModifiedFiles: string[]
): Promise<ReviewVerdict> {
  const { adapter, session, rolePrompts, harnessConfig } = ctx;
  const revPolicy = ROLE_POLICIES.reviewer;
  const enabledQualityTools = harnessConfig.reviewer.qualityTools.filter((t) => t.enabled);
  const reviewJsonSchema = toCompactPromptSchemaJson(ReviewVerdictSchema);
  const retryLimits = harnessConfig.retries;

  const revTools = wrapToolsWithTelemetry(
    adapter,
    'reviewer',
    wrapToolsWithBudget(
      [
        ...createScopedTools(adapter.workspaceRoot, []),
        createGitDiffTool(adapter.workspaceRoot, branchInfo.baseBranch),
        createLwcBrowserVerifyTool(adapter.workspaceRoot, {
          targetOrg: branchInfo.devOrg,
          sandbox: ctx.harnessConfig.sandbox,
        }),
        ...(enabledQualityTools.length > 0
          ? [
              createQualityToolsTool(adapter.workspaceRoot, enabledQualityTools, {
                targetFiles: allModifiedFiles,
                branch: branchInfo.featureBranch,
                sandbox: ctx.harnessConfig.sandbox,
              }),
            ]
          : []),
        ...(adapter.getExternalTools?.() ?? []),
      ].filter((t) => isToolAllowed(t.name, revPolicy.allowedTools)),
      { maxToolCalls: harnessConfig.budgets.maxToolCallsPerAgent }
    )
  );

  let cachedQualityKey: string | undefined;
  let cachedQualitySection: string | undefined;
  let previousVerdict: ReviewVerdict | undefined;

  for (let reviewCycle = 1; reviewCycle <= retryLimits.reviewRounds; reviewCycle++) {
    assertNotAborted(adapter);
    const qualityKey = `${branchInfo.featureBranch ?? ''}::${allModifiedFiles.slice().sort().join('|')}`;
    const qualitySection =
      cachedQualityKey === qualityKey && cachedQualitySection !== undefined
        ? cachedQualitySection
        : await runAutoQualityTools(ctx, enabledQualityTools, allModifiedFiles, branchInfo.featureBranch);
    cachedQualityKey = qualityKey;
    cachedQualitySection = qualitySection;

    const designSection = formatDesignDecisionsSection(
      brief.designDecisions,
      plan.designDecisions,
      [...(brief.openQuestions ?? []), ...(plan.openQuestions ?? [])]
    );
    const handoverWarningSection =
      state.handoverWarnings.length > 0
        ? `HANDOVER VERIFICATION WARNINGS:\n${state.handoverWarnings.map((w) => `- ${w}`).join('\n')}`
        : '';
    const priorIssuesSection =
      previousVerdict && previousVerdict.issues.length > 0
        ? `PRIOR REVIEW ROUND FINDINGS (focus on verifying these fixes and their changed files first):\n${previousVerdict.issues
            .filter((i) => i.severity !== 'minor')
            .map((i) => `- [${i.severity.toUpperCase()}] ${i.filePath}: ${i.description}`)
            .join('\n')}`
        : '';

    const reviewerSystemPrompt = [rolePrompts.reviewer, ctx.projectFingerprint].filter(Boolean).join('\n\n');
    const verdict = await generateValidatedJson(
      adapter,
      [
        { role: 'system', content: reviewerSystemPrompt },
        {
          role: 'user',
          content: [
            `Review BOTH Developer and Tester changes for feature: ${brief.featureTitle}`,
            `ACCEPTANCE CRITERIA:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
            designSection,
            handoverWarningSection,
            priorIssuesSection,
            `DETECTED CODEBASE MOCKING PATTERN: ${plan.detectedMockingPattern}`,
            `MODIFIED / CREATED FILES:\n${allModifiedFiles.map((f) => `- ${f}`).join('\n')}`,
            qualitySection,
            'Use git_diff (or read_project_file with startLine/endLine for specific sections) and run_quality_tool (if configured) to inspect changes without duplicating full-file reads.',
            `Respond EXCLUSIVELY with valid JSON matching ReviewVerdict:\n${reviewJsonSchema}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      revTools,
      ReviewVerdictSchema,
      resolveEffectiveTier('reviewer', { complexity: plan.complexity, cycle: reviewCycle }),
      `Critical Code Reviewer auditing implementation & tests (round ${reviewCycle}/${retryLimits.reviewRounds})`,
      retryLimits.jsonSchemaAttempts,
      {
        role: 'reviewer',
        attemptNumber: reviewCycle,
        complexity: plan.complexity,
        fileCount: allModifiedFiles.length,
        flowMode: 'sdd',
        ...(reviewCycle > 1
          ? { escalationReason: 'review_round_retry', previousAttemptFailed: true }
          : {}),
      }
    );

    session.reviewVerdict = verdict;
    await persistSession(adapter, session);

    adapter.streamText(
      [
        `\n### 5. Critical Code Review (${verdict.approved ? 'APPROVED' : 'CHANGES REQUESTED'})\n`,
        `**Summary:** ${verdict.summary}\n`,
        `**Simplicity:** ${verdict.simplicityAssessment}\n`,
        `**Security & Bulkification:** ${verdict.securityAndBulkificationAssessment}\n`,
        `**Tests & Mocking:** ${verdict.testAndMockingAssessment}\n`,
      ].join('')
    );

    if (verdict.issues.length > 0) {
      adapter.streamText(
        `**Issues:**\n${verdict.issues
          .map(
            (i) =>
              `- [${i.severity.toUpperCase()} / ${i.ownerRole}] \`${i.filePath}\`: ${i.description} (Fix: ${i.recommendation})`
          )
          .join('\n')}\n`
      );
    }

    if (verdict.approved) {
      return verdict;
    }
    await recordCheckpointFailures(
      adapter.workspaceRoot,
      session.id,
      verdict.issues.length > 0
        ? verdict.issues.map((issue) => ({
            source: 'review_gate' as const,
            code: `REVIEW_${issue.severity.toUpperCase()}_${issue.ownerRole.toUpperCase()}`,
            message: `${issue.description} (Fix: ${issue.recommendation})`,
            files: [issue.filePath],
          }))
        : [
            {
              source: 'review_gate' as const,
              code: 'REVIEW_CHANGES_REQUESTED',
              message: verdict.summary,
              files: allModifiedFiles,
            },
          ]
    ).catch(() => {});
    previousVerdict = verdict;

    if (reviewCycle === retryLimits.reviewRounds) {
      const gateChoice = await adapter.promptInput(
        'Reviewer Did Not Approve — Override Gate',
        `Critical Code Reviewer requested changes after ${reviewCycle} round(s):\n${verdict.summary}\n\nChoose: "revise" (send back to Developer/Tester), "override" (override with justification), or "stop" (abort pipeline).`,
        {
          defaultValue: 'revise',
          choices: ['revise', 'override', 'stop'],
          allowCustom: true,
          requireHuman: true,
        }
      );
      const normalized = gateChoice.trim().toLowerCase();
      if (normalized === 'override') {
        const reason = await adapter.promptInput(
          'Override Justification',
          'Provide a justification for overriding the Reviewer findings (saved in spec and PR):',
          { requireHuman: true, defaultValue: 'Human override without additional details' }
        );
        session.reviewOverride = {
          reason: reason.trim() || 'Human override without additional details',
          overriddenAt: new Date().toISOString(),
          overriddenIssuesCount: verdict.issues.length,
        };
        await persistSession(adapter, session);
        adapter.streamText(`\n**Reviewer Override Applied:** ${session.reviewOverride.reason}\n`);
        return { ...verdict, approved: true };
      }
      if (normalized === 'stop' || normalized === 'cancel') {
        throw new Error(`Critical Code Reviewer did not approve changes after ${retryLimits.reviewRounds} review rounds.`);
      }
    }

    routeReviewIssuesToState(verdict, plan, state);
    await runDevTestValidationCycle(ctx, brief, plan, state, retryLimits.reviewRepairCycles);
  }

  throw new Error('Critical Code Reviewer loop exited without a verdict.');
}
