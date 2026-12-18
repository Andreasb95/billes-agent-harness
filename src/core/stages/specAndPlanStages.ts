import { ROLE_POLICIES, isToolAllowed, resolveEffectiveTier } from '../../config/agentPolicies';
import { ArchitectBrief, ArchitectBriefSchema } from '../../config/schemas/architectBrief';
import { SwarmPlan, SwarmPlanSchema } from '../../config/schemas/swarmPlan';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import { createGitInspectTool } from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool, createSfOrgListTool } from '../../tools/sfCliTool';
import { toCompactPromptSchemaJson } from '../../utils/processRunner';
import { ChatMessage } from '../hostAdapter';
import { loadRoleReferences } from '../referenceLoader';
import { wrapToolsWithTelemetry } from '../telemetry';
import { PipelineContext, persistSession, runInteractiveJsonStage } from './pipelineHelpers';

/**
 * Stage 1: Converts the stakeholder feature request into a human-approved ArchitectBrief.
 */
export async function runBusinessDeveloperStage(
  ctx: PipelineContext,
  effectiveRequest: string
): Promise<ArchitectBrief | undefined> {
  const { adapter, session, rolePrompts, attachedSection, emitText } = ctx;
  const bdPolicy = ROLE_POLICIES['business-developer'];
  const bdTools = wrapToolsWithTelemetry(
    adapter,
    'business-developer',
    createScopedTools(adapter.workspaceRoot, []).filter((t) => isToolAllowed(t.name, bdPolicy.allowedTools))
  );
  const briefJsonSchema = toCompactPromptSchemaJson(ArchitectBriefSchema);
  const bdComplexity =
    effectiveRequest.length < 400 && ctx.attachedSection.length === 0 ? 'low' : 'medium';

  const bdMessages: ChatMessage[] = [
    { role: 'system', content: rolePrompts['business-developer'] },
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
    onGenerated: async (brief) => {
      session.brief = brief;
      session.featureTitle = brief.featureTitle;
      await persistSession(adapter, session);

      emitText(
        [
          `\n### 1. Business Specification: ${brief.featureTitle}\n`,
          `${brief.businessSummary}\n\n`,
          `**User Story:** ${brief.userStory}\n\n`,
          `**Acceptance Criteria:**\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}\n\n`,
          `**Affected Domains:** ${brief.affectedDomains.join(', ')}\n\n`,
        ].join('')
      );
    },
    onApproved: async () => {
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
  const { adapter, session, rolePrompts, harnessConfig, skillIndex, emitText } = ctx;
  const archPolicy = ROLE_POLICIES.architect;
  const archReferences = await loadRoleReferences(
    adapter.workspaceRoot,
    archPolicy.references,
    archPolicy.inlineReferences
  );
  const archTools = wrapToolsWithTelemetry(
    adapter,
    'architect',
    wrapToolsWithBudget(
      [
        ...createScopedTools(adapter.workspaceRoot, []),
        ...(adapter.devOrg
          ? [createSfCliTool(adapter.workspaceRoot, archPolicy.allowedSfOperations, { defaultOrg: adapter.devOrg })]
          : []),
        createSfOrgListTool(adapter.workspaceRoot),
        createGitInspectTool(adapter.workspaceRoot),
        ...(adapter.getExternalTools?.() ?? []),
      ].filter((t) => isToolAllowed(t.name, archPolicy.allowedTools)),
      { maxToolCalls: harnessConfig.budgets.maxToolCallsPerAgent }
    )
  );

  const allowedSkillSet = new Set(archPolicy.allowedOptionalSkills);
  const filteredSkillIndex = skillIndex
    .split('\n')
    .filter((line) => {
      const m = line.match(/^- ([a-z0-9-]+):/);
      return !m || allowedSkillSet.has(m[1]);
    })
    .join('\n');

  const swarmPlanJsonSchema = toCompactPromptSchemaJson(SwarmPlanSchema);
  const archComplexity =
    brief.affectedDomains.length <= 1 && brief.functionalRequirements.length <= 4 ? 'low' : 'medium';
  const archSystemPrompt = [rolePrompts.architect, archReferences, `Available skills:\n${filteredSkillIndex}`]
    .filter(Boolean)
    .join('\n\n');
  const archMessages: ChatMessage[] = [
    { role: 'system', content: archSystemPrompt },
    {
      role: 'user',
      content: [
        'Decompose this ArchitectBrief into conflict-free developerPackages and testPackages.',
        `Respond EXCLUSIVELY with valid JSON matching this schema:\n${swarmPlanJsonSchema}`,
        `ARCHITECT BRIEF:\n${JSON.stringify(brief)}`,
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
    schema: SwarmPlanSchema,
    tier: resolveEffectiveTier('architect', { complexity: archComplexity }),
    generationLabel: 'Solution Architect designing SwarmPlan',
    gateTitle: 'Approve Architecture & SwarmPlan',
    gateDescription: 'Approve this architecture plan to proceed, or provide feedback for the Architect to revise it:',
    existingValue: session.plan,
    isAlreadyApproved: session.planApproved,
    onGenerated: async (plan) => {
      session.plan = plan;
      await persistSession(adapter, session);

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
    },
    onApproved: async () => {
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
