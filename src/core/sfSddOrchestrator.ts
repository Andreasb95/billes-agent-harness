import * as fs from 'node:fs/promises';
import { z } from 'zod';
import { ROLE_POLICIES, SddRole, isToolAllowed } from '../config/agentPolicies';
import { ArchitectBrief, ArchitectBriefSchema } from '../config/schemas/architectBrief';
import { loadHarnessConfig } from '../config/schemas/qualityConfig';
import { ReviewVerdict, ReviewVerdictSchema } from '../config/schemas/reviewVerdict';
import { SwarmPlan, SwarmPlanSchema, TestPackage, WorkPackage } from '../config/schemas/swarmPlan';
import { TesterDefect, TesterReport } from '../config/schemas/testerReport';
import {
  commitAndPushBranch,
  createFeatureBranch,
  createGitDiffTool,
  createGitInspectTool,
  createOrGetPullRequest,
  getCurrentBranch,
  isGitRepo,
  listGitBranches,
} from '../tools/gitTools';
import { createScopedTools } from '../tools/scopedFileTools';
import { createQualityToolsTool, runConfiguredQualityTool } from '../tools/qualityTools';
import { createSfCliTool, createSfDeployTool, createSfOrgListTool, listAuthenticatedOrgs } from '../tools/sfCliTool';
import { extractJsonString } from '../utils/jsonExtractor';
import { toSchemaJson } from '../utils/processRunner';
import { routeFailuresToPackages } from './gates/errorRouter';
import { runSalesforceValidationGate, ValidationGateResult } from './gates/salesforceValidationGate';
import { retrieveExistingFilesFromSharedSandbox } from './gates/sharedSandboxRetrieveGate';
import { resolveAgentFile } from './agentAssets';
import { ChatMessage, IdeHostAdapter, ReviewGateResult, ToolDefinition } from './hostAdapter';
import { loadRoleReferences } from './referenceLoader';
import { discoverSkills } from './skillLoader';
import {
  AttachedContextFile,
  SpecSession,
  createSpecId,
  loadSpecSession,
  saveSpecSession,
} from './specStore';
import { runDeveloperSwarm, runTesterSwarm } from './swarmScheduler';

export interface RunPipelineOptions {
  attachedFiles?: AttachedContextFile[];
  resumeSpecId?: string;
}

function formatAttachedFilesSection(files: AttachedContextFile[]): string {
  if (files.length === 0) return '';
  const MAX_CHARS_PER_FILE = 50_000;
  const parts = files.map((file) => {
    const content =
      file.content.length > MAX_CHARS_PER_FILE
        ? `${file.content.slice(0, MAX_CHARS_PER_FILE)}\n... [truncated at ${MAX_CHARS_PER_FILE} chars]`
        : file.content;
    return `=== ATTACHED DATA FILE: ${file.name} ===\n${content}`;
  });
  return `ATTACHED REFERENCE DATA FILES (use these exact rules/values in the specification):\n\n${parts.join('\n\n')}`;
}

const SKIP_ORG_CHOICE = 'Skip org validation (offline workspace mode)';

async function readRoleMd(workspaceRoot: string, role: SddRole): Promise<string> {
  const rolePath = await resolveAgentFile(workspaceRoot, 'roles', `${role}.md`);
  return fs.readFile(rolePath, 'utf-8');
}

async function askReviewGate(
  adapter: IdeHostAdapter,
  title: string,
  description: string
): Promise<ReviewGateResult> {
  if (adapter.requestReviewGate) {
    return adapter.requestReviewGate(title, description);
  }
  const approved = await adapter.requestApproval(title, description);
  return { action: approved ? 'approve' : 'cancel' };
}

async function generateValidatedJson<T>(
  adapter: IdeHostAdapter,
  messages: ChatMessage[],
  tools: ToolDefinition[],
  schema: z.ZodType<T>,
  tier: 'fast' | 'standard' | 'reasoning',
  label: string
): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    adapter.reportProgress(`${label} (attempt ${attempt}/3)...`);
    const raw = await adapter.generateCompletion(messages, tools, tier);
    messages.push({ role: 'assistant', content: raw });

    try {
      const parsed = JSON.parse(extractJsonString(raw));
      const res = schema.safeParse(parsed);
      if (res.success) {
        return res.data;
      }
      const errMsg = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
      messages.push({
        role: 'user',
        content: `Fix these JSON validation errors and respond ONLY with valid JSON:\n${errMsg}`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON';
      messages.push({
        role: 'user',
        content: `Invalid JSON (${msg}). Respond ONLY with raw JSON matching the schema.`,
      });
    }
  }

  throw new Error(`${label} failed to produce valid JSON after 3 attempts.`);
}

export async function runSalesforceSddPipeline(
  userFeatureRequest: string,
  adapter: IdeHostAdapter,
  options?: RunPipelineOptions
): Promise<void> {
  const existingSession = options?.resumeSpecId
    ? await loadSpecSession(adapter.workspaceRoot, options.resumeSpecId)
    : undefined;

  const effectiveRequest = (userFeatureRequest || existingSession?.featureRequest || '').trim();
  if (!effectiveRequest) {
    throw new Error('Feature request cannot be empty.');
  }

  const attachedFiles = options?.attachedFiles?.length
    ? options.attachedFiles
    : existingSession?.attachedFiles ?? [];

  const now = new Date().toISOString();
  const session: SpecSession = existingSession
    ? {
        ...existingSession,
        attachedFiles,
        status: 'open',
        lastError: undefined,
        devOrg: adapter.devOrg ?? existingSession.devOrg,
        baseBranch: adapter.baseBranch ?? existingSession.baseBranch,
      }
    : {
        id: createSpecId(effectiveRequest),
        featureTitle: effectiveRequest.slice(0, 80),
        featureRequest: effectiveRequest,
        attachedFiles,
        status: 'open',
        currentStage: 'business-developer',
        devOrg: adapter.devOrg,
        baseBranch: adapter.baseBranch,
        transcript: '',
        createdAt: now,
        updatedAt: now,
      };

  const emitText = (md: string) => {
    session.transcript += md;
    adapter.streamText(md);
  };

  if (existingSession?.transcript) {
    adapter.streamText(`${existingSession.transcript}\n---\n**Resuming spec \`${session.id}\` from stage \`${session.currentStage}\`...**\n\n`);
  }

  await saveSpecSession(adapter.workspaceRoot, session);

  try {
    const [businessDevMd, architectMd, developerMd, testerMd, reviewerMd, deployManagerMd] = await Promise.all([
      readRoleMd(adapter.workspaceRoot, 'business-developer'),
      readRoleMd(adapter.workspaceRoot, 'architect'),
      readRoleMd(adapter.workspaceRoot, 'developer'),
      readRoleMd(adapter.workspaceRoot, 'tester'),
      readRoleMd(adapter.workspaceRoot, 'reviewer'),
      readRoleMd(adapter.workspaceRoot, 'deploy-manager'),
    ]);

    const skills = await discoverSkills(adapter.workspaceRoot);
    const skillIndex = skills.map((s) => `- ${s.name}: ${s.description}`).join('\n');
    const attachedSection = formatAttachedFilesSection(attachedFiles);

    // =========================================================================
    // STAGE 1: BUSINESS DEVELOPER -> ArchitectBrief
    // =========================================================================
    const bdPolicy = ROLE_POLICIES['business-developer'];
    const bdTools = createScopedTools(adapter.workspaceRoot, []).filter((t) =>
      isToolAllowed(t.name, bdPolicy.allowedTools)
    );
    const briefJsonSchema = JSON.stringify(toSchemaJson(ArchitectBriefSchema), null, 2);

    const bdMessages: ChatMessage[] = [
      { role: 'system', content: businessDevMd },
      {
        role: 'user',
        content: [
          'Convert the following stakeholder feature request into a structured ArchitectBrief.',
          `Respond EXCLUSIVELY with valid JSON matching this schema:\n${briefJsonSchema}`,
          `FEATURE REQUEST:\n${effectiveRequest}`,
          attachedSection,
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ];

    let brief: ArchitectBrief;
    if (session.brief && session.briefApproved) {
      brief = session.brief;
    } else {
      if (session.brief) {
        bdMessages.push({ role: 'assistant', content: JSON.stringify(session.brief, null, 2) });
      }
      while (true) {
        if (!session.brief || bdMessages[bdMessages.length - 1].role === 'user') {
          brief = await generateValidatedJson(
            adapter,
            bdMessages,
            bdTools,
            ArchitectBriefSchema,
            bdPolicy.tier,
            'Business Developer translating feature into ArchitectBrief'
          );
          session.brief = brief;
          session.featureTitle = brief.featureTitle;
          await saveSpecSession(adapter.workspaceRoot, session);

          emitText(
            [
              `\n### 1. Business Specification: ${brief.featureTitle}\n`,
              `${brief.businessSummary}\n\n`,
              `**User Story:** ${brief.userStory}\n\n`,
              `**Acceptance Criteria:**\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}\n\n`,
              `**Affected Domains:** ${brief.affectedDomains.join(', ')}\n\n`,
            ].join('')
          );
        } else {
          brief = session.brief;
        }

        const decision = await askReviewGate(
          adapter,
          'Approve Business Specification',
          'Approve this specification to send to the Solution Architect, or provide feedback to revise it:'
        );

        if (decision.action === 'approve') {
          session.briefApproved = true;
          session.currentStage = 'architect';
          await saveSpecSession(adapter.workspaceRoot, session);
          break;
        }
        if (decision.action === 'cancel') {
          session.status = 'aborted';
          await saveSpecSession(adapter.workspaceRoot, session);
          emitText('Aborted by user after Business Developer stage.\n');
          return;
        }

        const feedback = decision.feedback?.trim() ?? '';
        emitText(`\n**Human Feedback for Business Developer:** ${feedback}\n`);
        bdMessages.push({
          role: 'user',
          content: [
            'Revise the ArchitectBrief based on the stakeholder feedback below.',
            `Respond EXCLUSIVELY with valid JSON matching this schema:\n${briefJsonSchema}`,
            `STAKEHOLDER FEEDBACK:\n${feedback}`,
          ].join('\n\n'),
        });
      }
    }

    // =========================================================================
    // STAGE 2: SOLUTION ARCHITECT -> SwarmPlan + HUMAN BRANCH SELECTION
    // =========================================================================
    const archPolicy = ROLE_POLICIES.architect;
    const archReferences = await loadRoleReferences(adapter.workspaceRoot, archPolicy.references);
    const archTools = [
      ...createScopedTools(adapter.workspaceRoot, []),
      ...(adapter.devOrg
        ? [createSfCliTool(adapter.workspaceRoot, archPolicy.allowedSfOperations, { defaultOrg: adapter.devOrg })]
        : []),
      createSfOrgListTool(adapter.workspaceRoot),
      createGitInspectTool(adapter.workspaceRoot),
      ...(adapter.getExternalTools?.() ?? []),
    ].filter((t) => isToolAllowed(t.name, archPolicy.allowedTools));

    const swarmPlanJsonSchema = JSON.stringify(toSchemaJson(SwarmPlanSchema), null, 2);
    const archSystemPrompt = [architectMd, archReferences, `Available skills:\n${skillIndex}`]
      .filter(Boolean)
      .join('\n\n');
    const archMessages: ChatMessage[] = [
      { role: 'system', content: archSystemPrompt },
      {
        role: 'user',
        content: [
          'Decompose this ArchitectBrief into conflict-free developerPackages and testPackages.',
          `Respond EXCLUSIVELY with valid JSON matching this schema:\n${swarmPlanJsonSchema}`,
          `ARCHITECT BRIEF:\n${JSON.stringify(brief, null, 2)}`,
          attachedSection,
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ];

    let plan: SwarmPlan;
    if (session.plan && session.planApproved) {
      plan = session.plan;
    } else {
      if (session.plan) {
        archMessages.push({ role: 'assistant', content: JSON.stringify(session.plan, null, 2) });
      }
      while (true) {
        if (!session.plan || archMessages[archMessages.length - 1].role === 'user') {
          plan = await generateValidatedJson(
            adapter,
            archMessages,
            archTools,
            SwarmPlanSchema,
            archPolicy.tier,
            'Solution Architect designing SwarmPlan'
          );
          session.plan = plan;
          await saveSpecSession(adapter.workspaceRoot, session);

          const devPreview = plan.developerPackages
            .map((p) => `- **${p.title}** (\`${p.id}\`, \`${p.specialty}\`) -> ${p.allowedFiles.join(', ')}`)
            .join('\n');
          const testPreview = plan.testPackages
            .map((p) => `- **${p.title}** (\`${p.id}\`, classes: ${p.testClassNames.join(', ')}) -> ${p.allowedFiles.join(', ')}`)
            .join('\n');

          emitText(
            [
              `\n### 2. Solution Architecture (Complexity: ${plan.complexity.toUpperCase()})\n`,
              `${plan.architectureSummary}\n\n`,
              `**Complexity Rationale:** ${plan.complexityRationale}\n`,
              `**Detected Codebase Mocking Pattern:** \`${plan.detectedMockingPattern}\`\n`,
              `**Suggested Feature Branch:** \`${plan.suggestedBranchName}\`\n\n`,
              `**Developer WorkPackages:**\n${devPreview}\n\n`,
              `**Tester WorkPackages:**\n${testPreview}\n\n`,
            ].join('')
          );
        } else {
          plan = session.plan;
        }

        const decision = await askReviewGate(
          adapter,
          'Approve Architecture & SwarmPlan',
          'Approve this architecture plan to proceed, or provide feedback for the Architect to revise it:'
        );

        if (decision.action === 'approve') {
          session.planApproved = true;
          session.currentStage = 'branch-and-sync';
          await saveSpecSession(adapter.workspaceRoot, session);
          break;
        }
        if (decision.action === 'cancel') {
          session.status = 'aborted';
          await saveSpecSession(adapter.workspaceRoot, session);
          emitText('Aborted by user after Architect stage.\n');
          return;
        }

        const feedback = decision.feedback?.trim() ?? '';
        emitText(`\n**Human Feedback for Solution Architect:** ${feedback}\n`);
        archMessages.push({
          role: 'user',
          content: [
            'Revise the SwarmPlan based on the human feedback below.',
            `Respond EXCLUSIVELY with valid JSON matching this schema:\n${swarmPlanJsonSchema}`,
            `HUMAN FEEDBACK:\n${feedback}`,
          ].join('\n\n'),
        });
      }
    }

  // Ask human which base branch to branch from (when in a Git repo)
  let baseBranch: string | undefined;
  let featureBranch: string | undefined;
  const inGitRepo = await isGitRepo(adapter.workspaceRoot);

  if (inGitRepo) {
    const branches = await listGitBranches(adapter.workspaceRoot);
    const current = await getCurrentBranch(adapter.workspaceRoot);

    baseBranch = adapter.baseBranch;
    if (baseBranch && branches.length > 0 && !branches.includes(baseBranch)) {
      baseBranch = undefined;
    }
    if (!baseBranch) {
      if (branches.length === 0) {
        baseBranch = current ?? 'main';
      } else {
        baseBranch = await adapter.promptInput(
          'Select Base Git Branch',
          'Which existing branch should the Architect create the feature branch from?',
          {
            choices: branches,
            defaultValue: current && branches.includes(current) ? current : branches[0],
            allowCustom: true,
            requireHuman: true,
          }
        );
      }
    }

    featureBranch = await adapter.promptInput(
      'Confirm Feature Branch Name',
      'Enter the name for the new feature branch:',
      {
        defaultValue: plan.suggestedBranchName,
        requireHuman: true,
      }
    );

    adapter.reportProgress(`Creating branch "${featureBranch}" from "${baseBranch}"...`);
    await createFeatureBranch(adapter.workspaceRoot, baseBranch, featureBranch);
    session.baseBranch = baseBranch;
    adapter.streamText(`\nCreated and checked out branch \`${featureBranch}\` from \`${baseBranch}\`.\n`);
  } else {
    adapter.streamText('\nWorkspace is not a Git repository — skipping branch creation.\n');
  }

  // =========================================================================
  // STAGE 3: SHARED DEVELOPMENT SANDBOX ORG SELECTION & RETRIEVE-BEFORE-CODE
  // =========================================================================
  let devOrg = adapter.devOrg;
  if (!devOrg) {
    const orgs = await listAuthenticatedOrgs(adapter.workspaceRoot);
    if (orgs.length > 0) {
      const orgLabels = orgs.map((o) => (o.alias ? `${o.alias} (${o.type}: ${o.username})` : o.username));
      const selection = await adapter.promptInput(
        'Select Development Sandbox Org',
        'Select the shared development sandbox for retrieve/query/validate, or skip for offline mode:',
        {
          choices: [...orgLabels, SKIP_ORG_CHOICE],
          defaultValue: orgLabels[0],
          allowCustom: true,
          requireHuman: true,
        }
      );
      if (selection !== SKIP_ORG_CHOICE) {
        const matched = orgs.find(
          (o) => selection === o.alias || selection === o.username || selection.startsWith(`${o.alias} (`)
        );
        devOrg = matched?.alias ?? matched?.username ?? selection.split(' ')[0];
      }
    }
  }

  const retrievedFiles = new Set<string>();
  const allPlannedFiles = Array.from(
    new Set([
      ...plan.existingFilesToRetrieve,
      ...plan.developerPackages.flatMap((p) => p.allowedFiles),
      ...plan.testPackages.flatMap((p) => p.allowedFiles),
    ])
  );

  if (devOrg) {
    adapter.reportProgress(`Shared Sandbox Sync: retrieving existing files from "${devOrg}" before coding...`);
    const retrieveRes = await retrieveExistingFilesFromSharedSandbox(
      adapter.workspaceRoot,
      devOrg,
      allPlannedFiles,
      retrievedFiles
    );
    adapter.streamText(
      `\n### 3. Shared Sandbox Retrieve (${devOrg})\n- Retrieved existing files: ${retrieveRes.retrieved.length}\n- New/not-yet-in-org files: ${retrieveRes.skippedNewOrMissing.length}\n`
    );
    if (retrieveRes.warnings.length > 0) {
      adapter.streamText(`- Warnings:\n${retrieveRes.warnings.map((w) => `  - ${w}`).join('\n')}\n`);
    }
  } else {
    adapter.streamText('\n### 3. Offline Mode\nNo Salesforce org selected; skipping shared sandbox retrieve and CLI validation.\n');
  }

  // =========================================================================
  // STAGE 4 & 5: DEVELOPER SWARM <-> TESTER HANDOVER & VALIDATION LOOP
  // =========================================================================
  const developerSummaries = new Map<string, string>();
  const createdFiles = new Set<string>();
  let activeDevPackages: WorkPackage[] = plan.developerPackages;
  let activeTestPackages: TestPackage[] = plan.testPackages;
  let devFeedbackByPackage = new Map<string, string[]>();
  let testFeedbackByPackage = new Map<string, string[]>();
  let latestTesterReports: TesterReport[] = [];
  let latestValidationResult: ValidationGateResult | undefined;

  const runDevTestValidationCycle = async (maxCycles: number): Promise<void> => {
    for (let cycle = 1; cycle <= maxCycles; cycle++) {
      adapter.streamText(`\n### 4. Development & Testing Cycle (${cycle}/${maxCycles})\n`);

      if (activeDevPackages.length > 0) {
        const roundSummaries = await runDeveloperSwarm(activeDevPackages, brief, plan, developerMd, adapter, {
          devOrg,
          retrievedFiles,
          createdFiles,
          priorSummaries: developerSummaries,
          feedbackByPackage: devFeedbackByPackage,
        });
        for (const [id, summary] of roundSummaries) {
          developerSummaries.set(id, summary);
        }
      }

      // Quick compile gate for developer files before Tester handover
      if (devOrg && activeDevPackages.length > 0) {
        adapter.reportProgress(`Compiling developer metadata against "${devOrg}"...`);
        const devSourceDirs = Array.from(
          new Set([...plan.developerPackages.flatMap((p) => p.allowedFiles), ...createdFiles])
        );
        const compileGate = await runSalesforceValidationGate(adapter.workspaceRoot, devOrg, {
          sourceDirs: devSourceDirs,
        });

        if (!compileGate.success) {
          const compileRepair = routeFailuresToPackages(plan.developerPackages, [], compileGate, []);
          if (compileRepair.developerPackagesToRerun.length > 0) {
            adapter.streamText(
              `\nCompile validation failed in ${compileRepair.brokenDeveloperPackages.size} developer package(s) — returning to Developer...\n`
            );
            activeDevPackages = compileRepair.developerPackagesToRerun;
            devFeedbackByPackage = compileRepair.brokenDeveloperPackages;
            continue;
          }
          throw new Error(`Salesforce compile gate failed with unmapped errors: ${compileGate.rawErrorSummary}`);
        }
        adapter.streamText('Developer compile check passed.\n');
      }

      // Handover to Tester Swarm
      if (activeTestPackages.length > 0) {
        latestTesterReports = await runTesterSwarm(activeTestPackages, brief, plan, testerMd, adapter, {
          devOrg,
          retrievedFiles,
          createdFiles,
          developerSummaries,
          feedbackByPackage: testFeedbackByPackage,
        });
      }

      // Collect Tester-reported defects for Developers
      const testerDefects: TesterDefect[] = latestTesterReports.flatMap((r) =>
        !r.passed || r.defectsForDeveloper.length > 0
          ? r.defectsForDeveloper.length > 0
            ? r.defectsForDeveloper
            : [{ filePath: r.testClassesCreatedOrUpdated[0] ?? 'force-app', reason: r.testsSummary }]
          : []
      );

      // Deterministic Salesforce Validation Gate with Apex Tests
      if (devOrg) {
        const allTestClasses = Array.from(new Set(plan.testPackages.flatMap((tp) => tp.testClassNames)));
        adapter.reportProgress(
          `Running deterministic Salesforce validation & Apex tests (${allTestClasses.join(', ')}) on "${devOrg}"...`
        );
        latestValidationResult = await runSalesforceValidationGate(adapter.workspaceRoot, devOrg, {
          sourceDirs: Array.from(new Set([...allPlannedFiles, ...createdFiles])),
          testClasses: allTestClasses,
        });
      } else {
        latestValidationResult = undefined;
      }

      const validationFailed = Boolean(latestValidationResult && !latestValidationResult.success);
      if (!validationFailed && testerDefects.length === 0) {
        adapter.streamText('\n**Validation & Apex Tests Passed!**\n');
        return;
      }

      const repair = routeFailuresToPackages(
        plan.developerPackages,
        plan.testPackages,
        latestValidationResult,
        testerDefects
      );

      if (cycle === maxCycles) {
        const summaryMsgs = [
          ...Array.from(repair.brokenDeveloperPackages.values()).flat(),
          ...Array.from(repair.brokenTestPackages.values()).flat(),
          ...repair.unmappedErrors,
          latestValidationResult?.rawErrorSummary ?? '',
        ]
          .filter(Boolean)
          .join('\n- ');
        throw new Error(`Development & Test validation did not pass after ${maxCycles} cycles:\n- ${summaryMsgs}`);
      }

      if (repair.developerPackagesToRerun.length > 0) {
        adapter.streamText(
          `\nFailures detected — returning ${repair.developerPackagesToRerun.length} package(s) to Developer...\n`
        );
        activeDevPackages = repair.developerPackagesToRerun;
        activeTestPackages = repair.testPackagesToRerun.length > 0 ? repair.testPackagesToRerun : plan.testPackages;
        devFeedbackByPackage = repair.brokenDeveloperPackages;
        testFeedbackByPackage = repair.brokenTestPackages;
      } else if (repair.testPackagesToRerun.length > 0) {
        adapter.streamText(
          `\nTest-only failures detected — re-running ${repair.testPackagesToRerun.length} Tester package(s)...\n`
        );
        activeDevPackages = [];
        activeTestPackages = repair.testPackagesToRerun;
        devFeedbackByPackage = new Map();
        testFeedbackByPackage = repair.brokenTestPackages;
      } else {
        throw new Error(
          `Validation failed without package ownership: ${repair.unmappedErrors.join('; ') || latestValidationResult?.rawErrorSummary}`
        );
      }
    }
  };

  await runDevTestValidationCycle(3);

  // =========================================================================
  // STAGE 6: CRITICAL CODE REVIEWER LOOP + GIT PUSH
  // =========================================================================
  const revPolicy = ROLE_POLICIES.reviewer;
  const harnessConfig = await loadHarnessConfig(adapter.workspaceRoot);
  const enabledQualityTools = harnessConfig.reviewer.qualityTools.filter((t) => t.enabled);

  const reviewJsonSchema = JSON.stringify(toSchemaJson(ReviewVerdictSchema), null, 2);
  const allModifiedFiles = Array.from(
    new Set([
      ...plan.developerPackages.flatMap((p) => p.allowedFiles),
      ...plan.testPackages.flatMap((p) => p.allowedFiles),
      ...createdFiles,
    ])
  );

  const revTools = [
    ...createScopedTools(adapter.workspaceRoot, []),
    createGitDiffTool(adapter.workspaceRoot, baseBranch),
    ...(enabledQualityTools.length > 0
      ? [
          createQualityToolsTool(adapter.workspaceRoot, enabledQualityTools, {
            targetFiles: allModifiedFiles,
            branch: featureBranch,
          }),
        ]
      : []),
    ...(adapter.getExternalTools?.() ?? []),
  ].filter((t) => isToolAllowed(t.name, revPolicy.allowedTools));

  let finalVerdict: ReviewVerdict | undefined;

  for (let reviewCycle = 1; reviewCycle <= 2; reviewCycle++) {
    const autoQualityReports: string[] = [];
    const autoTools = enabledQualityTools.filter((t) => t.autoRunBeforeReview);
    if (autoTools.length > 0) {
      adapter.reportProgress(`Running ${autoTools.length} configured code quality tool(s)...`);
      for (const qTool of autoTools) {
        const result = await runConfiguredQualityTool(adapter.workspaceRoot, qTool, {
          targetFiles: allModifiedFiles,
          branch: featureBranch,
        });
        adapter.streamText(`- Quality Tool **${result.name}** (\`${result.preset}\`): ${result.status.toUpperCase()} — ${result.summary}\n`);
        autoQualityReports.push(
          `### ${result.name} (${result.toolId} / ${result.preset}) -> ${result.status.toUpperCase()}\nSummary: ${result.summary}\nDetails:\n${result.details}`
        );
      }
    }

    const qualitySection =
      autoQualityReports.length > 0
        ? `AUTOMATED CODE QUALITY TOOL REPORTS:\n${autoQualityReports.join('\n\n')}`
        : enabledQualityTools.length > 0
          ? `ENABLED QUALITY TOOLS (run via run_quality_tool): ${enabledQualityTools.map((t) => `${t.id} (${t.preset})`).join(', ')}`
          : '';

    finalVerdict = await generateValidatedJson(
      adapter,
      [
        { role: 'system', content: reviewerMd },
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
      revPolicy.tier,
      `Critical Code Reviewer auditing implementation & tests (round ${reviewCycle}/2)`
    );

    adapter.streamText(
      [
        `\n### 5. Critical Code Review (${finalVerdict.approved ? 'APPROVED' : 'CHANGES REQUESTED'})\n`,
        `**Summary:** ${finalVerdict.summary}\n`,
        `**Simplicity:** ${finalVerdict.simplicityAssessment}\n`,
        `**Security & Bulkification:** ${finalVerdict.securityAndBulkificationAssessment}\n`,
        `**Tests & Mocking:** ${finalVerdict.testAndMockingAssessment}\n`,
      ].join('')
    );

    if (finalVerdict.issues.length > 0) {
      adapter.streamText(
        `**Issues:**\n${finalVerdict.issues
          .map((i) => `- [${i.severity.toUpperCase()} / ${i.ownerRole}] \`${i.filePath}\`: ${i.description} (Fix: ${i.recommendation})`)
          .join('\n')}\n`
      );
    }

    if (finalVerdict.approved) {
      break;
    }

    if (reviewCycle === 2) {
      throw new Error('Critical Code Reviewer did not approve changes after 2 review rounds.');
    }

    // Route blocking review issues back to Developer / Tester
    devFeedbackByPackage = new Map();
    testFeedbackByPackage = new Map();
    const devRerunSet = new Set<string>();
    const testRerunSet = new Set<string>();

    for (const issue of finalVerdict.issues) {
      if (issue.severity === 'minor') continue;
      const msg = `[Reviewer ${issue.severity}] ${issue.filePath}: ${issue.description} — ${issue.recommendation}`;

      if (issue.ownerRole === 'developer') {
        const owner =
          (issue.packageId && plan.developerPackages.find((p) => p.id === issue.packageId)) ||
          plan.developerPackages.find((p) => p.allowedFiles.includes(issue.filePath));
        if (owner) {
          devRerunSet.add(owner.id);
          devFeedbackByPackage.set(owner.id, [...(devFeedbackByPackage.get(owner.id) ?? []), msg]);
        }
      } else {
        const owner =
          (issue.packageId && plan.testPackages.find((p) => p.id === issue.packageId)) ||
          plan.testPackages.find((p) => p.allowedFiles.includes(issue.filePath));
        if (owner) {
          testRerunSet.add(owner.id);
          testFeedbackByPackage.set(owner.id, [...(testFeedbackByPackage.get(owner.id) ?? []), msg]);
        }
      }
    }

    activeDevPackages = plan.developerPackages.filter((p) => devRerunSet.has(p.id));
    activeTestPackages = plan.testPackages.filter(
      (tp) => testRerunSet.has(tp.id) || tp.targetDeveloperPackages.some((d) => devRerunSet.has(d))
    );

    if (activeDevPackages.length === 0 && activeTestPackages.length === 0) {
      activeDevPackages = plan.developerPackages;
      activeTestPackages = plan.testPackages;
    }

    await runDevTestValidationCycle(2);
  }

  // Push to feature branch and open Pull Request once Reviewer approves
  let prUrl: string | undefined;
  let prCompareUrl: string | undefined;
  if (inGitRepo && featureBranch) {
    adapter.reportProgress(`Committing and pushing approved changes to branch "${featureBranch}"...`);
    const pushRes = await commitAndPushBranch(
      adapter.workspaceRoot,
      featureBranch,
      `feat: ${brief.featureTitle}`,
      allModifiedFiles
    );
    emitText(`\n### 6. Git Branch Push & Pull Request\n${pushRes.message}\n`);

    if (pushRes.pushed) {
      adapter.reportProgress(`Creating Pull Request for branch "${featureBranch}"...`);
      const prBody = [
        `## ${brief.featureTitle}`,
        '',
        brief.businessSummary,
        '',
        '### Review Summary',
        `- **Reviewer:** Approved`,
        `- **Files:** ${allModifiedFiles.length > 0 ? allModifiedFiles.join(', ') : 'See branch diff'}`,
      ].join('\n');
      const prRes = await createOrGetPullRequest(adapter.workspaceRoot, {
        headBranch: featureBranch,
        baseBranch,
        title: `feat: ${brief.featureTitle}`,
        body: prBody,
      });
      prUrl = prRes.url;
      prCompareUrl = prRes.compareUrl;
      if (prRes.url) {
        emitText(`**Pull Request:** [${prRes.url}](${prRes.url})\n`);
      } else if (prRes.compareUrl) {
        emitText(`${prRes.message}\n**Open PR:** [${prRes.compareUrl}](${prRes.compareUrl})\n`);
      } else {
        emitText(`${prRes.message}\n`);
      }
    }
  }

  // =========================================================================
  // STAGE 7: HUMAN REVIEW HANDOVER -> DEPLOY MANAGER
  // =========================================================================
  const prSummary = prUrl ? `\nPull Request: ${prUrl}` : prCompareUrl ? `\nCreate PR: ${prCompareUrl}` : '';
  const deployApproved = await adapter.requestApproval(
    'Human Review & Deployment Authorization',
    `Reviewer approved the implementation${featureBranch ? ` on branch "${featureBranch}"` : ''}.${prSummary}\n\nApprove deployment to a Salesforce org?`,
    { requireHuman: true }
  );

  if (!deployApproved) {
    session.status = 'completed';
    session.currentStage = 'completed';
    await saveSpecSession(adapter.workspaceRoot, session);
    emitText('\nHandover complete. Deployment was skipped by human reviewer.\n');
    return;
  }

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
  const deployTools = [
    ...createScopedTools(adapter.workspaceRoot, []),
    createSfDeployTool(adapter.workspaceRoot, targetDeployOrg),
  ].filter((t) => isToolAllowed(t.name, deployPolicy.allowedTools));

  const allTestClasses = Array.from(new Set(plan.testPackages.flatMap((tp) => tp.testClassNames)));

  adapter.reportProgress(`Deploy Manager deploying to "${targetDeployOrg}"...`);
  const deployReport = await adapter.generateCompletion(
    [
      {
        role: 'system',
        content: `${deployManagerMd}\n\nLoad skill via load_skill if needed: ${deployPolicy.requiredSkills.join(', ')}`,
      },
      {
        role: 'user',
        content: [
          `Human reviewer has approved deployment of "${brief.featureTitle}" to targetOrg="${targetDeployOrg}".`,
          `Test level: ${testLevelChoice}`,
          testLevelChoice === 'RunSpecifiedTests' ? `Test classes: ${allTestClasses.join(', ')}` : '',
          `Source paths to deploy: ${allModifiedFiles.join(', ')} (or sourceDir="force-app" if deploying full project directory).`,
          'Execute sf_deploy now and report the Deploy ID, status, component count, and test results.',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
    deployTools,
    deployPolicy.tier
  );

  emitText(`\n### 7. Deployment Report (${targetDeployOrg})\n${deployReport}\n`);
  session.status = 'completed';
  session.currentStage = 'completed';
  await saveSpecSession(adapter.workspaceRoot, session);
  } catch (err: unknown) {
    session.status = 'failed';
    session.lastError = err instanceof Error ? err.message : String(err);
    await saveSpecSession(adapter.workspaceRoot, session);
    throw err;
  }
}
