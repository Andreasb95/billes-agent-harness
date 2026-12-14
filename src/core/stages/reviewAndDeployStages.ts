import { ROLE_POLICIES, isToolAllowed, resolveEffectiveTier } from '../../config/agentPolicies';
import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { ReviewVerdict, ReviewVerdictSchema } from '../../config/schemas/reviewVerdict';
import { SwarmPlan } from '../../config/schemas/swarmPlan';
import {
  commitAndPushBranch,
  createGitDiffTool,
  createOrGetPullRequest,
  fetchPullRequestFeedback,
} from '../../tools/gitTools';
import { createQualityToolsTool, runConfiguredQualityTool } from '../../tools/qualityTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfDeployTool, listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { toSchemaJson } from '../../utils/processRunner';
import { SpecSession } from '../specStore';
import { assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';
import { BranchAndSyncResult } from './branchAndSyncStage';
import { DevTestCycleState, collectWorkedOnFiles, runDevTestValidationCycle } from './devTestStage';
import { PipelineContext, askReviewGate, generateValidatedJson, persistSession } from './pipelineHelpers';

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

    if (issue.ownerRole === 'developer') {
      const owner =
        (issue.packageId && plan.developerPackages.find((p) => p.id === issue.packageId)) ||
        plan.developerPackages.find((p) => p.allowedFiles.includes(issue.filePath));
      if (owner) {
        devRerunSet.add(owner.id);
        devFeedback.set(owner.id, [...(devFeedback.get(owner.id) ?? []), msg]);
      }
    } else {
      const owner =
        (issue.packageId && plan.testPackages.find((p) => p.id === issue.packageId)) ||
        plan.testPackages.find((p) => p.allowedFiles.includes(issue.filePath));
      if (owner) {
        testRerunSet.add(owner.id);
        testFeedback.set(owner.id, [...(testFeedback.get(owner.id) ?? []), msg]);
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
  const reviewJsonSchema = JSON.stringify(toSchemaJson(ReviewVerdictSchema), null, 2);
  const retryLimits = harnessConfig.retries;

  const revTools = wrapToolsWithTelemetry(
    adapter,
    'reviewer',
    [
      ...createScopedTools(adapter.workspaceRoot, []),
      createGitDiffTool(adapter.workspaceRoot, branchInfo.baseBranch),
      ...(enabledQualityTools.length > 0
        ? [
            createQualityToolsTool(adapter.workspaceRoot, enabledQualityTools, {
              targetFiles: allModifiedFiles,
              branch: branchInfo.featureBranch,
            }),
          ]
        : []),
      ...(adapter.getExternalTools?.() ?? []),
    ].filter((t) => isToolAllowed(t.name, revPolicy.allowedTools))
  );

  for (let reviewCycle = 1; reviewCycle <= retryLimits.reviewRounds; reviewCycle++) {
    assertNotAborted(adapter);
    const autoQualityReports: string[] = [];
    const qualitySummaries: NonNullable<SpecSession['qualityResults']> = [];
    const autoTools = enabledQualityTools.filter((t) => t.autoRunBeforeReview);

    if (autoTools.length > 0) {
      adapter.reportProgress(`Running ${autoTools.length} configured code quality tool(s)...`);
      for (const qTool of autoTools) {
        assertNotAborted(adapter);
        const result = await runConfiguredQualityTool(adapter.workspaceRoot, qTool, {
          targetFiles: allModifiedFiles,
          branch: branchInfo.featureBranch,
        });
        qualitySummaries.push({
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
        autoQualityReports.push(
          `### ${result.name} (${result.toolId} / ${result.preset}) -> ${result.status.toUpperCase()}\nSummary: ${result.summary}\nDetails:\n${result.details}`
        );
      }
      session.qualityResults = qualitySummaries;
      await persistSession(adapter, session);
    }

    const qualitySection =
      autoQualityReports.length > 0
        ? `AUTOMATED CODE QUALITY TOOL REPORTS:\n${autoQualityReports.join('\n\n')}`
        : enabledQualityTools.length > 0
          ? `ENABLED QUALITY TOOLS (run via run_quality_tool): ${enabledQualityTools.map((t) => `${t.id} (${t.preset})`).join(', ')}`
          : '';

    const verdict = await generateValidatedJson(
      adapter,
      [
        { role: 'system', content: rolePrompts.reviewer },
        {
          role: 'user',
          content: [
            `Review BOTH Developer and Tester changes for feature: ${brief.featureTitle}`,
            `ACCEPTANCE CRITERIA:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
            `DETECTED CODEBASE MOCKING PATTERN: ${plan.detectedMockingPattern}`,
            `MODIFIED / CREATED FILES:\n${allModifiedFiles.map((f) => `- ${f}`).join('\n')}`,
            qualitySection,
            'Use read_project_file, git_diff, and run_quality_tool (if configured) to inspect every file thoroughly.',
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
          .map((i) => `- [${i.severity.toUpperCase()} / ${i.ownerRole}] \`${i.filePath}\`: ${i.description} (Fix: ${i.recommendation})`)
          .join('\n')}\n`
      );
    }

    if (verdict.approved) {
      return verdict;
    }

    if (reviewCycle === retryLimits.reviewRounds) {
      throw new Error(`Critical Code Reviewer did not approve changes after ${retryLimits.reviewRounds} review rounds.`);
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
  const prBody = [
    `## ${brief.featureTitle}`,
    '',
    brief.businessSummary,
    '',
    '### Review Summary',
    '- **Reviewer:** Approved',
    `- **Files:** ${allModifiedFiles.length > 0 ? allModifiedFiles.join(', ') : 'See branch diff'}`,
  ].join('\n');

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
  const { adapter, session, rolePrompts, harnessConfig, emitText } = ctx;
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

    const { prUrl, prCompareUrl } = await pushAndOpenPullRequest(ctx, brief, branchInfo, allModifiedFiles);
    const prSummary = prUrl ? `\n\nPull Request: ${prUrl}` : prCompareUrl ? `\n\nCreate PR: ${prCompareUrl}` : '';

    let approvedForDeploy = false;
    while (true) {
      const deployDecision = await askReviewGate(
        adapter,
        'Human Review & Deployment Authorization',
        `Reviewer approved the implementation${branchInfo.featureBranch ? ` on branch "${branchInfo.featureBranch}"` : ''}.${prSummary}\n\nReview the PR on GitHub, then **Approve** to deploy or **Request Changes** to pull your PR comments and revise the code.`,
        { isDeployGate: true, prUrl }
      );

      if (deployDecision.action === 'approve') {
        approvedForDeploy = true;
        break;
      }

      if (deployDecision.action === 'cancel') {
        session.status = 'completed';
        session.currentStage = 'completed';
        await persistSession(adapter, session);
        emitText('\nHandover complete. Deployment was skipped by human reviewer.\n');
        return;
      }

      const prFeedbackItems: string[] = [];
      const feedbackByPkg = new Map<string, string[]>();

      if (branchInfo.inGitRepo && branchInfo.featureBranch) {
        adapter.reportProgress(`Fetching Pull Request comments for branch "${branchInfo.featureBranch}"...`);
        const prCommentsRes = await fetchPullRequestFeedback(adapter.workspaceRoot, branchInfo.featureBranch);
        if (prCommentsRes.error) {
          emitText(`\nWarning fetching PR comments: ${prCommentsRes.error}\n`);
        }
        for (const c of prCommentsRes.comments) {
          if (c.createdAt && session.lastPrFeedbackAt && c.createdAt <= session.lastPrFeedbackAt) {
            continue;
          }
          const loc = c.path ? `${c.path}${c.line ? `:${c.line}` : ''}` : 'PR';
          const formatted = `[PR comment by @${c.author} on ${loc}]: ${c.body}`;
          prFeedbackItems.push(formatted);

          if (c.path) {
            const matchedPkg = plan.developerPackages.find((p) =>
              p.allowedFiles.some((f) => f === c.path || f.endsWith(c.path!) || c.path!.endsWith(f))
            );
            if (matchedPkg) {
              feedbackByPkg.set(matchedPkg.id, [...(feedbackByPkg.get(matchedPkg.id) ?? []), formatted]);
            }
          }
        }
      }

      if (deployDecision.feedback?.trim()) {
        prFeedbackItems.push(`[Human Reviewer Feedback]: ${deployDecision.feedback.trim()}`);
      }

      if (prFeedbackItems.length === 0) {
        emitText('\nNo PR comments or feedback found. Add comments on the GitHub PR or type feedback in the modal.\n');
        continue;
      }

      emitText(
        `\n### Human PR Feedback Received (${prFeedbackItems.length} item(s))\n${prFeedbackItems.map((f) => `- ${f}`).join('\n')}\n`
      );

      const generalFeedback = prFeedbackItems.filter(
        (item) => !Array.from(feedbackByPkg.values()).some((list) => list.includes(item))
      );
      if (generalFeedback.length > 0) {
        for (const pkg of plan.developerPackages) {
          feedbackByPkg.set(pkg.id, [...(feedbackByPkg.get(pkg.id) ?? []), ...generalFeedback]);
        }
      }

      state.activeDevPackages = plan.developerPackages.filter((p) => feedbackByPkg.has(p.id));
      if (state.activeDevPackages.length === 0) {
        state.activeDevPackages = plan.developerPackages;
      }
      state.activeTestPackages = plan.testPackages;
      state.devFeedbackByPackage = feedbackByPkg;
      state.testFeedbackByPackage = new Map();

      session.lastPrFeedbackAt = new Date().toISOString();
      session.currentStage = 'review';
      await persistSession(adapter, session);
      await runDevTestValidationCycle(ctx, brief, plan, state, retryLimits.reviewRepairCycles);
      break;
    }

    if (approvedForDeploy) {
      break;
    }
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
  const orgChoices = orgs.map((o) => (o.alias ? `${o.alias} (${o.type}: ${o.username})` : o.username));

  const orgSelection = await adapter.promptInput(
    'Select Target Deployment Org',
    'Which Salesforce org should the Deploy Manager deploy to?',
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
  const deployTools = wrapToolsWithTelemetry(
    adapter,
    'deploy-manager',
    [
      ...createScopedTools(adapter.workspaceRoot, []),
      createSfDeployTool(adapter.workspaceRoot, targetDeployOrg, {
        allowedDeployFiles: allModifiedFiles,
      }),
    ].filter((t) => isToolAllowed(t.name, deployPolicy.allowedTools))
  );

  const allTestClasses = Array.from(new Set(plan.testPackages.flatMap((tp) => tp.testClassNames)));

  adapter.reportProgress(`Deploy Manager deploying to "${targetDeployOrg}"...`);
  const deployReport = await adapter.generateCompletion(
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
          `Source paths to deploy (strictly limited to worked-on files): ${allModifiedFiles.join(', ')}. Pass these paths in sourceDirs (or omit sourceDirs/sourceDir to deploy all worked-on files).`,
          'Execute sf_deploy now and report the Deploy ID, status, component count, and test results.',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
    deployTools,
    deployPolicy.tier,
    { role: 'deploy-manager' }
  );

  emitText(`\n### 7. Deployment Report (${targetDeployOrg})\n${deployReport}\n`);
  session.status = 'completed';
  session.currentStage = 'completed';
  await persistSession(adapter, session);
}
