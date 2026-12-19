import { ROLE_POLICIES, isToolAllowed, resolveEffectiveTier } from '../../config/agentPolicies';
import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { formatDesignDecisionsSection } from '../../config/schemas/designDecisions';
import { QualityToolConfig } from '../../config/schemas/qualityConfig';
import { ReviewVerdict, ReviewVerdictSchema } from '../../config/schemas/reviewVerdict';
import { SwarmPlan, TestPackage, WorkPackage } from '../../config/schemas/swarmPlan';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import {
  commitAndPushBranch,
  createGitDiffTool,
  createOrGetPullRequest,
  fetchPullRequestFeedback,
} from '../../tools/gitTools';
import { createQualityToolsTool, runConfiguredQualityTool } from '../../tools/qualityTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfDeployTool, isProductionOrg, listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { toCompactPromptSchemaJson } from '../../utils/processRunner';
import { runSalesforceValidationGate } from '../gates/salesforceValidationGate';
import { SpecSession } from '../specStore';
import { assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';
import { BranchAndSyncResult } from './branchAndSyncStage';
import {
  DevTestCycleState,
  collectWorkedOnFiles,
  computeFilesContentHash,
  runDevTestValidationCycle,
} from './devTestStage';
import { PipelineContext, askReviewGate, generateValidatedJson, persistSession } from './pipelineHelpers';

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

  for (const result of results) {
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

async function runReviewerRoundLoop(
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
      { role: 'reviewer' }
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
          { requireHuman: true }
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

async function pushAndOpenPullRequest(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  branchInfo: BranchAndSyncResult,
  allModifiedFiles: string[]
): Promise<{ prUrl?: string; prCompareUrl?: string }> {
  const { adapter, emitText } = ctx;
  if (!branchInfo.inGitRepo || !branchInfo.featureBranch) {
    return {};
  }

  adapter.reportProgress(`Committing and pushing approved changes to branch "${branchInfo.featureBranch}"...`);
  const pushRes = await commitAndPushBranch(
    adapter.workspaceRoot,
    branchInfo.featureBranch,
    `feat: ${brief.featureTitle}`,
    allModifiedFiles
  );
  emitText(`\n### 6. Git Branch Push & Pull Request\n${pushRes.message}\n`);

  if (!pushRes.pushed) {
    return {};
  }

  adapter.reportProgress(`Creating Pull Request for branch "${branchInfo.featureBranch}"...`);
  const overrideLine = ctx.session.reviewOverride
    ? `- **Reviewer Override:** ${ctx.session.reviewOverride.reason} (${ctx.session.reviewOverride.overriddenIssuesCount} issue(s) overridden at ${ctx.session.reviewOverride.overriddenAt})`
    : '';
  const prBody = [
    `## ${brief.featureTitle}`,
    '',
    brief.businessSummary,
    '',
    '### Review Summary',
    `- **Reviewer:** ${ctx.session.reviewOverride ? 'Overridden by Human' : 'Approved'}`,
    overrideLine,
    `- **Files:** ${allModifiedFiles.length > 0 ? allModifiedFiles.join(', ') : 'See branch diff'}`,
  ]
    .filter(Boolean)
    .join('\n');

  const prRes = await createOrGetPullRequest(adapter.workspaceRoot, {
    headBranch: branchInfo.featureBranch,
    baseBranch: branchInfo.baseBranch,
    title: `feat: ${brief.featureTitle}`,
    body: prBody,
  });

  if (prRes.url) {
    emitText(`**Pull Request:** [${prRes.url}](${prRes.url})\n`);
  } else if (prRes.compareUrl) {
    emitText(`${prRes.message}\n**Open PR:** [${prRes.compareUrl}](${prRes.compareUrl})\n`);
  } else {
    emitText(`${prRes.message}\n`);
  }

  return { prUrl: prRes.url, prCompareUrl: prRes.compareUrl };
}

async function collectPrFeedback(
  ctx: PipelineContext,
  plan: SwarmPlan,
  branchInfo: BranchAndSyncResult,
  modalFeedback?: string
): Promise<{ items: string[]; byPackage: Map<string, string[]> }> {
  const { adapter, session, emitText } = ctx;
  const items: string[] = [];
  const byPackage = new Map<string, string[]>();

  if (branchInfo.inGitRepo && branchInfo.featureBranch) {
    adapter.reportProgress(`Fetching Pull Request comments for branch "${branchInfo.featureBranch}"...`);
    const prCommentsRes = await fetchPullRequestFeedback(adapter.workspaceRoot, branchInfo.featureBranch);
    if (prCommentsRes.error) {
      emitText(`\nWarning fetching PR comments: ${prCommentsRes.error}\n`);
    }

    for (const comment of prCommentsRes.comments) {
      if (comment.createdAt && session.lastPrFeedbackAt && comment.createdAt <= session.lastPrFeedbackAt) {
        continue;
      }
      const loc = comment.path ? `${comment.path}${comment.line ? `:${comment.line}` : ''}` : 'PR';
      const formatted = `[PR comment by @${comment.author} on ${loc}]: ${comment.body}`;
      items.push(formatted);

      if (comment.path) {
        const matchedPkg = plan.developerPackages.find((p) =>
          p.allowedFiles.some((f) => f === comment.path || f.endsWith(comment.path!) || comment.path!.endsWith(f))
        );
        if (matchedPkg) {
          byPackage.set(matchedPkg.id, [...(byPackage.get(matchedPkg.id) ?? []), formatted]);
        }
      }
    }
  }

  if (modalFeedback?.trim()) {
    items.push(`[Human Reviewer Feedback]: ${modalFeedback.trim()}`);
  }

  const mappedItems = new Set(Array.from(byPackage.values()).flat());
  const generalFeedback = items.filter((item) => !mappedItems.has(item));
  if (generalFeedback.length > 0) {
    for (const pkg of plan.developerPackages) {
      byPackage.set(pkg.id, [...(byPackage.get(pkg.id) ?? []), ...generalFeedback]);
    }
  }

  return { items, byPackage };
}

async function waitForDeployGateOrRevision(
  ctx: PipelineContext,
  plan: SwarmPlan,
  state: DevTestCycleState,
  branchInfo: BranchAndSyncResult,
  prUrl?: string,
  prCompareUrl?: string
): Promise<'approve' | 'cancel' | 'revise'> {
  const { adapter, session, emitText } = ctx;
  const prSummary = prUrl ? `\n\nPull Request: ${prUrl}` : prCompareUrl ? `\n\nCreate PR: ${prCompareUrl}` : '';

  while (true) {
    const decision = await askReviewGate(
      adapter,
      'Human Review & Deployment Authorization',
      `Reviewer approved the implementation${branchInfo.featureBranch ? ` on branch "${branchInfo.featureBranch}"` : ''}.${prSummary}\n\nReview the PR on GitHub, then **Approve** to deploy or **Request Changes** to pull your PR comments and revise the code.`,
      { isDeployGate: true, prUrl }
    );

    if (decision.action === 'approve' || decision.action === 'cancel') {
      return decision.action;
    }

    const feedback = await collectPrFeedback(ctx, plan, branchInfo, decision.feedback);
    if (feedback.items.length === 0) {
      emitText('\nNo PR comments or feedback found. Add comments on the GitHub PR or type feedback in the modal.\n');
      continue;
    }

    emitText(
      `\n### Human PR Feedback Received (${feedback.items.length} item(s))\n${feedback.items.map((f) => `- ${f}`).join('\n')}\n`
    );

    state.activeDevPackages = plan.developerPackages.filter((p) => feedback.byPackage.has(p.id));
    if (state.activeDevPackages.length === 0) {
      state.activeDevPackages = plan.developerPackages;
    }
    state.activeTestPackages = plan.testPackages;
    state.devFeedbackByPackage = feedback.byPackage;
    state.testFeedbackByPackage = new Map();

    session.lastPrFeedbackAt = new Date().toISOString();
    session.currentStage = 'review';
    await persistSession(adapter, session);
    return 'revise';
  }
}

/**
 * Stage 6 & 7: Runs the Critical Code Review loop, pushes the branch / PR, handles human PR revision
 * cycles, and executes the scoped Deploy Manager upon approval.
 */
export async function runReviewAndDeployStages(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  plan: SwarmPlan,
  state: DevTestCycleState,
  branchInfo: BranchAndSyncResult
): Promise<void> {
  const { adapter, session, harnessConfig, emitText } = ctx;
  const allModifiedFiles = collectWorkedOnFiles(plan, state.createdFiles);
  const retryLimits = harnessConfig.retries;

  while (true) {
    if (session.currentStage === 'deploy' && session.reviewVerdict?.approved) {
      adapter.streamText('\nResuming at Human Review & Deployment stage (Code Review already approved).\n');
    } else {
      await runReviewerRoundLoop(ctx, brief, plan, state, branchInfo, allModifiedFiles);
      session.currentStage = 'deploy';
      await persistSession(adapter, session);
    }

    const hasHighRiskMetadata = allModifiedFiles.some((f) =>
      /\.(trigger|validationRule-meta\.xml|flow-meta\.xml)$/i.test(f)
    );
    if (
      harnessConfig.validation.runLocalTestsOnMetadataChanges &&
      branchInfo.devOrg &&
      hasHighRiskMetadata &&
      !(adapter.skipTests || session.skipTests)
    ) {
      adapter.reportProgress(`Running risk-based RunLocalTests regression check on "${branchInfo.devOrg}"...`);
      const localTestsRes = await runSalesforceValidationGate(adapter.workspaceRoot, branchInfo.devOrg, {
        sourceDirs: allModifiedFiles,
        testLevel: 'RunLocalTests',
      });
      if (!localTestsRes.success) {
        emitText(
          `\n> [!WARNING]\n> **RunLocalTests regression check failed on \`${branchInfo.devOrg}\`:** ${localTestsRes.rawErrorSummary ?? `${localTestsRes.testFailures.length} test failure(s)`}\n`
        );
      } else {
        emitText(`\n- **RunLocalTests Regression Check (\`${branchInfo.devOrg}\`):** Passed\n`);
      }
    }

    const { prUrl, prCompareUrl } = await pushAndOpenPullRequest(ctx, brief, branchInfo, allModifiedFiles);
    const gateOutcome = await waitForDeployGateOrRevision(ctx, plan, state, branchInfo, prUrl, prCompareUrl);

    if (gateOutcome === 'approve') {
      break;
    }
    if (gateOutcome === 'cancel') {
      session.status = 'completed';
      session.currentStage = 'completed';
      await persistSession(adapter, session);
      emitText('\nHandover complete. Deployment was skipped by human reviewer.\n');
      return;
    }

    await runDevTestValidationCycle(ctx, brief, plan, state, retryLimits.reviewRepairCycles);
  }

  await executeDeployManagerStage(ctx, brief, plan, branchInfo.devOrg, allModifiedFiles);
}

async function executeDeployManagerStage(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  plan: SwarmPlan,
  devOrg: string | undefined,
  allModifiedFiles: string[]
): Promise<void> {
  const { adapter, session, rolePrompts, emitText } = ctx;
  const orgs = await listAuthenticatedOrgs(adapter.workspaceRoot);
  const nonProdOrgs = orgs.filter((o) => !isProductionOrg(o));
  const orgChoices = nonProdOrgs.map((o) => (o.alias ? `${o.alias} (${o.type}: ${o.username})` : o.username));

  const orgSelection = await adapter.promptInput(
    'Select Target Deployment Org (Production Blocked)',
    'Which non-production Salesforce org should the Deploy Manager deploy to?',
    {
      choices: orgChoices.length > 0 ? orgChoices : devOrg ? [devOrg] : undefined,
      defaultValue: devOrg,
      allowCustom: true,
      requireHuman: true,
      gateMeta: { isOrgSelectionGate: true },
    }
  );

  const matchedDeployOrg = orgs.find(
    (o) => orgSelection === o.alias || orgSelection === o.username || orgSelection.startsWith(`${o.alias} (`)
  );
  const targetDeployOrg = matchedDeployOrg?.alias ?? matchedDeployOrg?.username ?? orgSelection.trim().split(' ')[0];

  if (!targetDeployOrg) {
    throw new Error('No target org provided for deployment.');
  }
  if (isProductionOrg(matchedDeployOrg, targetDeployOrg)) {
    throw new Error(
      `PRODUCTION DEPLOYMENT BLOCKED: "${targetDeployOrg}" is a Production/Dev Hub org. Deploying to production is disabled in this harness.`
    );
  }

  const testLevelChoice = await adapter.promptInput(
    'Select Deployment Test Level',
    'Choose the Apex test level for deployment:',
    {
      choices: ['RunSpecifiedTests', 'RunLocalTests', 'NoTestRun'],
      defaultValue: 'RunSpecifiedTests',
      requireHuman: true,
    }
  );

  const deployPolicy = ROLE_POLICIES['deploy-manager'];
  const sfDeployTool = createSfDeployTool(adapter.workspaceRoot, targetDeployOrg, {
    allowedDeployFiles: allModifiedFiles,
  });
  const allTestClasses = Array.from(new Set(plan.testPackages.flatMap((tp) => tp.testClassNames)));

  adapter.reportProgress(`Deploy Manager deploying to "${targetDeployOrg}"...`);
  let deployReport: string;
  try {
    type RawDeployPayload = {
      status?: number;
      result?: {
        id?: string;
        status?: string;
        success?: boolean;
        numberComponentsDeployed?: number;
        numberComponentsTotal?: number;
        numberTestsCompleted?: number;
        numberTestsTotal?: number;
      };
    };

    let rawDeployRes: RawDeployPayload | undefined;
    let usedQuickDeploy = false;

    if (
      session.validatedDeployJob &&
      session.validatedDeployJob.targetOrg === targetDeployOrg &&
      testLevelChoice === 'RunSpecifiedTests'
    ) {
      const currentHash = await computeFilesContentHash(adapter.workspaceRoot, allModifiedFiles);
      if (currentHash === session.validatedDeployJob.filesHash) {
        adapter.reportProgress(
          `Attempting Salesforce Quick-Deploy (validated job ${session.validatedDeployJob.jobId}) on "${targetDeployOrg}"...`
        );
        try {
          const quickRes = (await sfDeployTool.execute({
            targetOrg: targetDeployOrg,
            quickDeployJobId: session.validatedDeployJob.jobId,
          })) as RawDeployPayload;
          if (quickRes?.result?.success || quickRes?.status === 0) {
            rawDeployRes = quickRes;
            usedQuickDeploy = true;
          } else {
            adapter.reportProgress('Quick-Deploy did not succeed — falling back to full deployment...');
          }
        } catch {
          adapter.reportProgress('Quick-Deploy failed or expired — falling back to full deployment...');
        }
      }
    }

    if (!rawDeployRes) {
      rawDeployRes = (await sfDeployTool.execute({
        targetOrg: targetDeployOrg,
        sourceDirs: allModifiedFiles,
        testLevel: testLevelChoice,
        ...(testLevelChoice === 'RunSpecifiedTests' ? { testClasses: allTestClasses } : {}),
      })) as RawDeployPayload;
    }

    const r = rawDeployRes?.result;
    if (r?.success || rawDeployRes?.status === 0) {
      deployReport = [
        `- **Status:** ${r?.status ?? 'Succeeded'}${usedQuickDeploy ? ' (Quick-Deploy)' : ''}`,
        r?.id ? `- **Deploy ID:** \`${r.id}\`` : '',
        r?.numberComponentsDeployed !== undefined
          ? `- **Components:** ${r.numberComponentsDeployed}/${r.numberComponentsTotal ?? r.numberComponentsDeployed}`
          : '',
        r?.numberTestsTotal !== undefined
          ? `- **Tests:** ${r.numberTestsCompleted ?? 0}/${r.numberTestsTotal}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');
    } else {
      throw new Error(`Deployment did not succeed: ${JSON.stringify(rawDeployRes).slice(0, 2000)}`);
    }
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const deployTools = wrapToolsWithTelemetry(
      adapter,
      'deploy-manager',
      [...createScopedTools(adapter.workspaceRoot, []), sfDeployTool].filter((t) =>
        isToolAllowed(t.name, deployPolicy.allowedTools)
      )
    );
    deployReport = await adapter.generateCompletion(
      [
        {
          role: 'system',
          content: `${rolePrompts['deploy-manager']}\n\nLoad skill via load_skill if needed: ${deployPolicy.requiredSkills.join(', ')}`,
        },
        {
          role: 'user',
          content: [
            `Human reviewer has approved deployment of "${brief.featureTitle}" to targetOrg="${targetDeployOrg}".`,
            `Test level: ${testLevelChoice}`,
            testLevelChoice === 'RunSpecifiedTests' ? `Test classes: ${allTestClasses.join(', ')}` : '',
            `Source paths to deploy: ${allModifiedFiles.join(', ')}.`,
            `Direct deterministic sf_deploy failed with:\n${errMsg}`,
            'Diagnose the failure, retry sf_deploy if appropriate, or report the Deploy ID, status, and errors.',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      deployTools,
      deployPolicy.tier,
      { role: 'deploy-manager' }
    );
  }

  emitText(`\n### 7. Deployment Report (${targetDeployOrg})\n${deployReport}\n`);
  session.status = 'completed';
  session.currentStage = 'completed';
  await persistSession(adapter, session);
}
