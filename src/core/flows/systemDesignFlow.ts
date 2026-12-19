import { ROLE_POLICIES, SddRole, isToolAllowed, resolveEffectiveTier } from '../../config/agentPolicies';
import {
  SystemDesignProposal,
  SystemDesignProposalSchema,
} from '../../config/schemas/systemDesignProposal';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import { createGitInspectTool } from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool, createSfOrgListTool } from '../../tools/sfCliTool';
import { toCompactPromptSchemaJson } from '../../utils/processRunner';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { ChatMessage, IdeHostAdapter } from '../hostAdapter';
import { loadRoleReferences } from '../referenceLoader';
import type { RunPipelineOptions } from '../sfSddOrchestrator';
import {
  filterSkillIndexForRole,
  initPipelineContext,
  persistSession,
  runInteractiveJsonStage,
} from '../stages/pipelineHelpers';
import { resolveUnansweredOpenQuestions } from '../stages/specAndPlanStages';
import { PipelineAbortedError, wrapToolsWithTelemetry } from '../telemetry';

function formatDesignProposalMarkdown(proposal: SystemDesignProposal): string {
  const lines: string[] = [
    `\n### System Design Proposal: ${proposal.title}\n`,
    `**Problem Statement:** ${proposal.problemStatement}\n`,
    `**Recommended Approach:**\n${proposal.recommendedApproach}\n`,
  ];

  if (proposal.dataModelChanges.length > 0) {
    lines.push('**Data Model Changes:**');
    for (const dm of proposal.dataModelChanges) {
      lines.push(`- \`${dm.objectName}\` (${dm.changeType}): ${dm.details}`);
    }
    lines.push('');
  }

  if (proposal.interfacesAndIntegration.length > 0) {
    lines.push('**Interfaces & Integrations:**');
    for (const iface of proposal.interfacesAndIntegration) {
      lines.push(`- **${iface.name}** (${iface.pattern}, ${iface.direction}): ${iface.details}`);
    }
    lines.push('');
  }

  lines.push('**Trade-Off Evaluation:**');
  for (const t of proposal.tradeOffs) {
    lines.push(`- **${t.option}** — *${t.recommendation}*`);
    lines.push(`  - Pros: ${t.pros.join('; ')}`);
    lines.push(`  - Cons: ${t.cons.join('; ')}`);
  }
  lines.push('');

  lines.push('**Risks & Governor Limits:**');
  for (const r of proposal.risksAndGovernorLimits) {
    lines.push(`- ${r}`);
  }
  lines.push('');

  if (proposal.openQuestions.length > 0) {
    lines.push('**Open Questions:**');
    for (const q of proposal.openQuestions) {
      lines.push(`- \`${q.id}\`: ${q.question} *(Recommended: ${q.recommendedAnswer})*`);
    }
    lines.push('');
  }

  lines.push(`**Suggested Next Step:** ${proposal.nextStepSuggestion}\n`);
  return lines.join('\n');
}

/**
 * Executes the interactive System Design (Architect Sparring) flow.
 * Strictly read-only: evaluates architecture, data model, interfaces, and trade-offs
 * without making code changes before design sign-off.
 */
export async function runSystemDesignFlow(
  userRequest: string,
  adapter: IdeHostAdapter,
  options?: RunPipelineOptions
): Promise<void> {
  const { ctx, effectiveRequest } = await initPipelineContext(userRequest, adapter, {
    flowMode: 'system-design',
    initialStage: 'architect',
    agentRole: options?.agentRole,
    attachedFiles: options?.attachedFiles,
    resumeSpecId: options?.resumeSpecId,
  });

  const { session, rolePrompts, harnessConfig, skillIndex, attachedSection, projectFingerprint, emitText } = ctx;

  try {
    const selectedRole: SddRole | undefined = options?.agentRole ?? session.agentRole;
    const effectiveRole: SddRole = selectedRole ?? 'architect';
    const archPolicy = ROLE_POLICIES.architect;
    const effectivePolicy = ROLE_POLICIES[effectiveRole];
    const archReferences = await loadRoleReferences(
      adapter.workspaceRoot,
      effectivePolicy.references,
      effectivePolicy.inlineReferences
    );
    const archTools = wrapToolsWithTelemetry(
      adapter,
      effectiveRole,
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

    const filteredSkillIndex = filterSkillIndexForRole(skillIndex, selectedRole);

    const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
    const schemaJson = toCompactPromptSchemaJson(SystemDesignProposalSchema);
    const sfdxDirsLine = `SFDX Package Directories: ${sfdxInfo.packagePrefixes.join(', ')} (sourceApiVersion: ${sfdxInfo.sourceApiVersion})`;

    const systemPrompt = [
      rolePrompts[effectiveRole],
      [
        'MODE: SYSTEM DESIGN — ARCHITECT SPARRING (READ-ONLY).',
        selectedRole
          ? `Selected Agent Persona: ${selectedRole}.`
          : 'No specific agent selected — running with all available project skills.',
        'You are sparring interactively with the user on Salesforce architecture, data model, interfaces, and trade-offs.',
        'Do NOT propose or perform file edits, branch creation, or deployments. Focus on clear options, pros/cons, governor limits, and concrete recommendations.',
      ].join('\n'),
      archReferences,
      projectFingerprint ?? sfdxDirsLine,
      filteredSkillIndex ? `Available skills:\n${filteredSkillIndex}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          'Analyze the architecture challenge below, inspect the existing codebase as needed, and produce a structured SystemDesignProposal.',
          `Respond EXCLUSIVELY with valid JSON matching this schema:\n${schemaJson}`,
          `ARCHITECTURE CHALLENGE:\n${effectiveRequest}`,
          attachedSection,
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ];

    const complexity = effectiveRequest.length < 400 && attachedSection.length === 0 ? 'medium' : 'high';

    const approvedProposal = await runInteractiveJsonStage({
      ctx,
      role: effectiveRole,
      messages,
      tools: archTools,
      schema: SystemDesignProposalSchema,
      tier: resolveEffectiveTier(effectiveRole, { complexity }),
      generationLabel: 'Solution Architect evaluating system design & trade-offs',
      gateTitle: 'Sign Off System Design',
      gateDescription:
        'Approve to sign off on this architecture design, or provide sparring feedback/questions to revise it (no code changes will be made):',
      existingValue: session.designProposal,
      isAlreadyApproved: session.designApproved,
      onGenerated: async (proposal) => {
        session.designProposal = proposal;
        session.featureTitle = proposal.title;
        await persistSession(adapter, session);
        emitText(formatDesignProposalMarkdown(proposal));
      },
      onApproved: async () => {
        if (session.designProposal?.openQuestions?.length) {
          await resolveUnansweredOpenQuestions(ctx, 'System Design', session.designProposal.openQuestions);
        }
        session.designApproved = true;
        session.currentStage = 'completed';
        session.status = 'completed';
        await persistSession(adapter, session);
        emitText('\n**System Design signed off.** No code changes were made.\n');
      },
      onCancelledMessage: '\nSystem Design sparring cancelled by user. No code changes were made.\n',
      feedbackLogPrefix: 'Architect Sparring Feedback',
      buildRevisionPrompt: (feedback) =>
        [
          'Update the SystemDesignProposal based on the stakeholder sparring feedback/questions below. Respond ONLY with valid JSON matching the same schema.',
          `SPARRING FEEDBACK:\n${feedback}`,
        ].join('\n\n'),
    });

    if (!approvedProposal) return;
    adapter.reportProgress('System Design signed off.');
  } catch (err: unknown) {
    const isAborted = adapter.signal?.aborted || err instanceof PipelineAbortedError;
    session.status = isAborted ? 'aborted' : 'failed';
    session.lastError = err instanceof Error ? err.message : String(err);
    await persistSession(adapter, session);
    throw err;
  }
}
