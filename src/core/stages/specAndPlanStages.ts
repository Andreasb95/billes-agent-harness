import { isToolAllowed, resolveEffectiveTier, resolveRolePolicy } from '../../config/agentPolicies';
import { CircuitBreakerError, evaluatePlanGuardrails, isSpecToPrMode } from '../autonomy';
import { ArchitectBrief, ArchitectBriefSchema } from '../../config/schemas/architectBrief';
import { OpenQuestion } from '../../config/schemas/designDecisions';
import { SwarmPlan, createSwarmPlanSchema } from '../../config/schemas/swarmPlan';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import { createGitInspectTool } from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool, createSfOrgListTool } from '../../tools/sfCliTool';
import { toCompactPromptSchemaJson } from '../../utils/processRunner';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { getRoleScopedFingerprint } from '../codebaseFingerprint';
import { analyzeFeatureBlastRadius, formatBlastRadiusForPrompt } from '../dependencyGraph';
import { ChatMessage } from '../hostAdapter';
import { loadRoleReferences } from '../referenceLoader';
import {
  buildSalesforceScopePromptInstruction,
  classifySalesforceScope,
} from '../salesforceScope';
import { PipelineAbortedError, wrapToolsWithTelemetry } from '../telemetry';
import { PipelineContext, persistSession, runInteractiveJsonStage } from './pipelineHelpers';

export async function resolveUnansweredOpenQuestions(
  ctx: PipelineContext,
  stageLabel: string,
  questions: OpenQuestion[]
): Promise<boolean> {
  const unanswered = questions.filter((q) => !q.selectedAnswer);
  if (unanswered.length === 0) {
    return false;
  }

  let changed = false;
  for (const q of unanswered) {
    const contextHint = q.context ? `\nContext: ${q.context}` : '';
    try {
      const answer = await ctx.adapter.promptInput(
        `${stageLabel} — Open Question (${q.id})`,
        `${q.question}${contextHint}`,
        {
          choices: [q.recommendedAnswer],
          defaultValue: q.recommendedAnswer,
          allowCustom: true,
          requireHuman: false,
        }
      );
      q.selectedAnswer = answer?.trim() || q.recommendedAnswer;
    } catch (err: unknown) {
      if (err instanceof PipelineAbortedError || ctx.adapter.signal?.aborted) {
        throw err;
      }
      q.selectedAnswer = q.recommendedAnswer;
    }
    changed = true;
    ctx.emitText(`- **Resolved Question (\`${q.id}\`):** ${q.question} -> **${q.selectedAnswer}**\n`);
  }
  return changed;
}

/**
 * Stage 1: Converts the stakeholder feature request into a human-approved ArchitectBrief.
 */
export async function runBusinessDeveloperStage(
  ctx: PipelineContext,
  effectiveRequest: string,
  autoApproveSpecOverride?: boolean
): Promise<ArchitectBrief | undefined> {
  const { adapter, session, rolePrompts, harnessConfig, attachedSection, projectFingerprint, emitText } = ctx;
  const effectiveFlowId =
    session.flowMode === 'sdd' && harnessConfig.autonomy?.mode === 'spec-to-pr'
      ? 'factory-sdd'
      : (session.flowMode ?? 'sdd');
  const bdPolicy = resolveRolePolicy('business-developer', harnessConfig, effectiveFlowId);
  const bdTools = wrapToolsWithTelemetry(
    adapter,
    'business-developer',
    createScopedTools(adapter.workspaceRoot, []).filter((t) => isToolAllowed(t.name, bdPolicy.allowedTools))
  );
  const briefJsonSchema = toCompactPromptSchemaJson(ArchitectBriefSchema);
  const bdComplexity =
    effectiveRequest.length < 400 && ctx.attachedSection.length === 0 ? 'low' : 'medium';

  const bdFingerprint = getRoleScopedFingerprint(
    adapter.workspaceRoot,
    'business-developer',
    projectFingerprint
  );
  const bdSystemPrompt = [
    rolePrompts['business-developer'],
    bdFingerprint,
    bdPolicy.extraInstructions ? `## Flow-Specific Policy Instructions\n${bdPolicy.extraInstructions}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const bdMessages: ChatMessage[] = [
    { role: 'system', content: bdSystemPrompt },
    {
      role: 'user',
      content: [
        'Convert the following stakeholder feature request into a structured ArchitectBrief.',
        'TURN EFFICIENCY: If you need to inspect existing files, batch all search_project_files / read_project_file calls in ONE single parallel turn, then return your ArchitectBrief JSON immediately on the next turn.',
        `Respond EXCLUSIVELY with valid JSON matching this schema:\n${briefJsonSchema}`,
        `FEATURE REQUEST:\n${effectiveRequest}`,
        attachedSection,
        ctx.resumeFailureContext
          ? `PREVIOUS RUN FAILURE CONTEXT (address this root cause on resume):\n${ctx.resumeFailureContext}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];

  return runInteractiveJsonStage({
    ctx,
    role: 'business-developer',
    messages: bdMessages,
    tools: bdTools,
    schema: ArchitectBriefSchema,
    tier: resolveEffectiveTier('business-developer', { complexity: bdComplexity }),
    generationLabel: 'Business Developer translating feature into ArchitectBrief',
    gateTitle: 'Approve Business Specification',
    gateDescription: 'Approve this specification to send to the Solution Architect, or provide feedback to revise it:',
    existingValue: session.brief,
    isAlreadyApproved: session.briefApproved,
    autoApprove:
      isSpecToPrMode(ctx.harnessConfig) &&
      (ctx.harnessConfig.autonomy.autoApproveSpec || Boolean(autoApproveSpecOverride)),
    onGenerated: async (brief) => {
      session.brief = brief;
      session.featureTitle = brief.featureTitle;
      const scope = classifySalesforceScope({ requestText: effectiveRequest, brief });
      session.salesforceScope = scope;
      ctx.salesforceScope = scope;
      await persistSession(adapter, session);

      emitText(
        [
          `\n### 1. Business Specification: ${brief.featureTitle}\n`,
          `${brief.businessSummary}\n\n`,
          `**User Story:** ${brief.userStory}\n\n`,
          `**Acceptance Criteria:**\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}\n\n`,
          `**Affected Domains:** ${brief.affectedDomains.join(', ')}\n`,
          `**Salesforce Scope (Pre-Gate):** \`${scope}\`\n\n`,
        ].join('')
      );
    },
    onApproved: async () => {
      if (session.brief?.openQuestions?.length) {
        await resolveUnansweredOpenQuestions(ctx, 'Business Specification', session.brief.openQuestions);
      }
      session.briefApproved = true;
      session.currentStage = 'architect';
      await persistSession(adapter, session);
    },
    onCancelledMessage: 'Aborted by user after Business Developer stage.\n',
    feedbackLogPrefix: 'Human Feedback for Business Developer',
    buildRevisionPrompt: (feedback) =>
      [
        'Revise the ArchitectBrief based on the stakeholder feedback below. Respond ONLY with valid JSON matching the same schema.',
        `STAKEHOLDER FEEDBACK:\n${feedback}`,
      ].join('\n\n'),
  });
}

/**
 * Stage 2: Decomposes the approved ArchitectBrief into a conflict-free SwarmPlan.
 */
export async function runArchitectStage(
  ctx: PipelineContext,
  brief: ArchitectBrief
): Promise<SwarmPlan | undefined> {
  const { adapter, session, rolePrompts, harnessConfig, skillIndex, projectFingerprint, emitText } = ctx;
  const effectiveFlowId =
    session.flowMode === 'sdd' && harnessConfig.autonomy?.mode === 'spec-to-pr'
      ? 'factory-sdd'
      : (session.flowMode ?? 'sdd');
  const archPolicy = resolveRolePolicy('architect', harnessConfig, effectiveFlowId);
  const sfEnabled = harnessConfig.features?.salesforce ?? true;
  const agentforceEnabled = sfEnabled && (harnessConfig.features?.agentforce ?? true);
  const shouldInlineSharedSandbox =
    Boolean(adapter.devOrg) && (harnessConfig.orgStrategy ?? 'shared-sandbox') === 'shared-sandbox' && sfEnabled;
  const archInlineRefs = shouldInlineSharedSandbox
    ? archPolicy.inlineReferences
    : (archPolicy.inlineReferences ?? []).filter((r) => r !== 'shared-sandbox');
  const archReferences = await loadRoleReferences(
    adapter.workspaceRoot,
    archPolicy.references,
    archInlineRefs
  );
  const archTools = wrapToolsWithTelemetry(
    adapter,
    'architect',
    wrapToolsWithBudget(
      [
        ...createScopedTools(adapter.workspaceRoot, []),
        ...(adapter.devOrg && sfEnabled && archPolicy.allowedSfOperations.length > 0
          ? [createSfCliTool(adapter.workspaceRoot, archPolicy.allowedSfOperations, { defaultOrg: adapter.devOrg })]
          : []),
        createSfOrgListTool(adapter.workspaceRoot),
        createGitInspectTool(adapter.workspaceRoot),
        ...(adapter.getExternalTools?.() ?? []),
      ].filter((t) => isToolAllowed(t.name, archPolicy.allowedTools)),
      { maxToolCalls: harnessConfig.budgets.maxToolCallsPerAgent }
    )
  );

  const activeScope = ctx.salesforceScope ?? session.salesforceScope ?? 'apex';
  const SALESFORCE_ONLY_SKILLS = new Set([
    'agentforce-dx',
    'automation-flow-generate',
    'dx-code-analyzer-run',
    'experience-lwc-generate',
    'flows',
    'triggers',
  ]);
  const APEX_CODE_ONLY_SKILLS = new Set([
    'platform-apex-generate',
    'platform-apex-test-generate',
    'platform-apex-test-run',
    'platform-soql-query',
    'triggers',
    'trigger-handler-one-per-object',
    'experience-lwc-generate',
  ]);
  const isSkillEnabled = (s: string): boolean => {
    if (!sfEnabled && (SALESFORCE_ONLY_SKILLS.has(s) || s.startsWith('platform-'))) return false;
    if (!agentforceEnabled && s === 'agentforce-dx') return false;
    if (activeScope === 'declarative' && APEX_CODE_ONLY_SKILLS.has(s)) return false;
    return true;
  };

  const defaultArchSkills = [...archPolicy.requiredSkills, ...archPolicy.allowedOptionalSkills];
  const configuredArchSkills = harnessConfig.agents?.roleSkills?.architect;
  const disabledSet = new Set(harnessConfig.agents?.disabledSkills ?? []);
  const allowedSkillSet = new Set(
    (configuredArchSkills !== undefined
      ? [...archPolicy.requiredSkills, ...configuredArchSkills]
      : defaultArchSkills
    ).filter((s) => isSkillEnabled(s) && (archPolicy.requiredSkills.includes(s) || !disabledSet.has(s)))
  );
  const filteredSkillIndex = skillIndex
    .split('\n')
    .filter((line) => {
      const m = line.match(/^- ([a-z0-9-]+):/);
      return !m || allowedSkillSet.has(m[1]);
    })
    .join('\n');

  const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
  const dynamicSwarmPlanSchema = createSwarmPlanSchema(sfdxInfo.packagePrefixes);
  const swarmPlanJsonSchema = toCompactPromptSchemaJson(dynamicSwarmPlanSchema);
  const archComplexity =
    brief.affectedDomains.length <= 1 && brief.functionalRequirements.length <= 4 ? 'low' : 'medium';
  const blastRadius = await analyzeFeatureBlastRadius(
    adapter.workspaceRoot,
    [
      brief.featureTitle,
      brief.businessSummary,
      ...brief.affectedDomains,
      ...brief.functionalRequirements,
      ...brief.nonFunctionalRequirements,
    ],
    adapter.devOrg
  ).catch(() => undefined);
  const blastRadiusSection = blastRadius
    ? formatBlastRadiusForPrompt(blastRadius, { maxPerCategory: 20, maxImpactedFiles: 25 })
    : '';
  const sfdxDirsLine = sfEnabled
    ? `SFDX Package Directories: ${sfdxInfo.packagePrefixes.join(', ')} (sourceApiVersion: ${sfdxInfo.sourceApiVersion})`
    : 'Repository Mode: General Git repository (Salesforce features disabled in settings).';
  const featureConstraints = [
    !sfEnabled
      ? 'FEATURE CONSTRAINT: Salesforce development features are DISABLED in settings. Treat this as a general software/Git repository; do NOT require SFDX metadata, Salesforce orgs, Apex, LWC, Flows, or Agentforce.'
      : !agentforceEnabled
        ? 'FEATURE CONSTRAINT: Agentforce AI is DISABLED in settings. Do NOT create `agentforce-ai` developerPackages or GenAiPlanner/GenAiPlugin/GenAiFunction/GenAiPromptTemplate metadata.'
        : '',
  ]
    .filter(Boolean)
    .join('\n');
  const scopeInstruction = buildSalesforceScopePromptInstruction(activeScope);
  const archFingerprint = getRoleScopedFingerprint(adapter.workspaceRoot, 'architect', projectFingerprint);
  const archSystemPrompt = [
    rolePrompts.architect,
    archReferences,
    archFingerprint ?? sfdxDirsLine,
    featureConstraints,
    scopeInstruction,
    archPolicy.extraInstructions ? `## Flow-Specific Policy Instructions\n${archPolicy.extraInstructions}` : '',
    `Available skills:\n${filteredSkillIndex}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const splitSmallPackages = Boolean(harnessConfig.swarm?.splitSmallPackages);
  const archPackagingGuidance = splitSmallPackages
    ? 'GRANULAR PACKAGE SPLITTING & TURN EFFICIENCY: Split independent components, classes, triggers, and flows into smaller, focused developerPackages (parallelizable by specialty/layer) so failures isolate cleanly and each package can run in its own isolated worktree. Leave testPackages as [] (the Coordinator will generate testPackages from the merged developer worktrees and handovers). Batch all file reads/searches in ONE single parallel turn, then return your SwarmPlan JSON immediately.'
    : 'PACKAGE CONSOLIDATION & TURN EFFICIENCY: Group tightly coupled files (e.g., Trigger + Handler + Batch) into 1-2 consolidated developerPackages rather than splitting each class into its own package. Only split into multiple packages when domains are genuinely independent (e.g., Apex backend vs LWC frontend vs declarative metadata). Leave testPackages as [] (the Coordinator will generate testPackages from the merged developer worktrees and handovers). Batch all file reads/searches in ONE single parallel turn, then return your SwarmPlan JSON immediately.';
  const archMessages: ChatMessage[] = [
    { role: 'system', content: archSystemPrompt },
    {
      role: 'user',
      content: [
        'Decompose this ArchitectBrief into conflict-free developerPackages (leave testPackages as [] so the Coordinator derives them from the merged developer output).',
        archPackagingGuidance,
        `Respond EXCLUSIVELY with valid JSON matching this schema:\n${swarmPlanJsonSchema}`,
        `ARCHITECT BRIEF:\n${JSON.stringify(brief)}`,
        blastRadiusSection,
        ctx.resumeFailureContext
          ? `PREVIOUS RUN FAILURE CONTEXT (address this root cause on resume):\n${ctx.resumeFailureContext}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ];

  return runInteractiveJsonStage({
    ctx,
    role: 'architect',
    messages: archMessages,
    tools: archTools,
    schema: dynamicSwarmPlanSchema,
    tier: resolveEffectiveTier('architect', { complexity: archComplexity }),
    generationLabel: 'Solution Architect designing SwarmPlan',
    gateTitle: 'Approve Architecture & SwarmPlan',
    gateDescription: 'Approve this architecture plan to proceed, or provide feedback for the Architect to revise it:',
    existingValue: session.plan,
    isAlreadyApproved: session.planApproved,
    autoApprove: isSpecToPrMode(harnessConfig) && harnessConfig.autonomy.autoApprovePlan,
    beforeAutoApprove: (generatedPlan) => {
      const guardrailRes = evaluatePlanGuardrails(generatedPlan, harnessConfig.autonomy.planGuardrails);
      if (!guardrailRes.passed) {
        throw new CircuitBreakerError(
          'PLAN_GUARDRAIL',
          `Solution Architect plan violated autonomous plan guardrails (${guardrailRes.violations.length} violation(s)).`,
          guardrailRes.violations
        );
      }
      emitText(
        `\n> **Autonomous Mode (\`spec-to-pr\`):** Plan passed guardrails (${guardrailRes.packageCount} package(s), ${guardrailRes.uniqueFilesCount} file(s)) and was auto-approved.\n`
      );
    },
    onGenerated: async (plan) => {
      session.plan = plan;
      const scope = classifySalesforceScope({
        requestText: session.featureRequest,
        brief,
        plan,
      });
      session.salesforceScope = scope;
      ctx.salesforceScope = scope;
      await persistSession(adapter, session);

      const devPreview = plan.developerPackages
        .map((p) => `- **${p.title}** (\`${p.id}\`, \`${p.specialty}\`) -> ${p.allowedFiles.join(', ')}`)
        .join('\n');
      const testPreview =
        plan.testPackages.length > 0
          ? plan.testPackages
              .map((p) => `- **${p.title}** (\`${p.id}\`, classes: ${p.testClassNames.join(', ')}) -> ${p.allowedFiles.join(', ')}`)
              .join('\n')
          : '- *(Deferred to Coordinator after Developer worktrees are merged)*';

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
    },
    onApproved: async () => {
      if (session.plan?.openQuestions?.length) {
        if (isSpecToPrMode(harnessConfig)) {
          for (const q of session.plan.openQuestions) {
            if (!q.selectedAnswer) {
              q.selectedAnswer = q.recommendedAnswer;
              emitText(`- **Auto-Resolved Question (\`${q.id}\`):** ${q.question} -> **${q.selectedAnswer}**\n`);
            }
          }
        } else {
          await resolveUnansweredOpenQuestions(ctx, 'Solution Architecture', session.plan.openQuestions);
        }
      }
      session.planApproved = true;
      session.currentStage = 'branch-and-sync';
      await persistSession(adapter, session);
    },
    onCancelledMessage: 'Aborted by user after Architect stage.\n',
    feedbackLogPrefix: 'Human Feedback for Solution Architect',
    buildRevisionPrompt: (feedback) =>
      [
        'Revise the SwarmPlan based on the human feedback below. Respond ONLY with valid JSON matching the same schema.',
        `HUMAN FEEDBACK:\n${feedback}`,
      ].join('\n\n'),
  });
}
