import { ROLE_POLICIES, SddRole, isToolAllowed, resolveEffectiveTier } from '../../config/agentPolicies';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import { createGitInspectTool } from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool, createSfOrgListTool } from '../../tools/sfCliTool';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { ChatMessage, IdeHostAdapter } from '../hostAdapter';
import { loadRoleReferences } from '../referenceLoader';
import type { RunPipelineOptions } from '../harnessOrchestrator';
import {
  askReviewGate,
  buildResumedChatMessages,
  filterSkillIndexForRole,
  initPipelineContext,
  persistSession,
  syncSessionChatMessages,
} from '../stages/pipelineHelpers';
import { PipelineAbortedError, assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';

/**
 * Executes the interactive System Design (Architect Sparring) flow as a natural
 * conversational chat in Markdown. Strictly read-only: no code changes, branch
 * mutations, or deployments are performed.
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
  const sessionKey = `sysdesign-${session.id}`;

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
    const sfdxDirsLine = `SFDX Package Directories: ${sfdxInfo.packagePrefixes.join(', ')} (sourceApiVersion: ${sfdxInfo.sourceApiVersion})`;

    const systemPrompt = [
      rolePrompts[effectiveRole],
      [
        'MODE: SYSTEM DESIGN — INTERACTIVE ARCHITECT SPARRING (READ-ONLY CHAT).',
        selectedRole
          ? `Selected Agent Persona: ${selectedRole}.`
          : 'No specific agent selected — running with all available project skills.',
        'You are having a direct, natural, interactive chat conversation with the user about their Salesforce codebase and architecture.',
        'Respond in clear, well-structured Markdown directly addressing what the user asked.',
        'Do NOT wrap your reply in JSON or force a fixed template on every turn. If the user asks a specific question, wants a Mermaid diagram, wants a trade-off comparison, or asks about existing code, answer that directly and concisely.',
        'NEVER modify files, create branches, or deploy anything.',
      ].join('\n'),
      archReferences,
      projectFingerprint ?? sfdxDirsLine,
      filteredSkillIndex ? `Available skills:\n${filteredSkillIndex}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const { messages, hasPriorAssistantReply } = buildResumedChatMessages(
      systemPrompt,
      effectiveRequest,
      attachedSection,
      session,
      Boolean(options?.resumeSpecId)
    );

    if (!options?.resumeSpecId) {
      emitText(`**You:** ${effectiveRequest}\n\n`);
    }

    const complexity = effectiveRequest.length < 400 && attachedSection.length === 0 ? 'medium' : 'high';
    const tier = resolveEffectiveTier(effectiveRole, { complexity });
    let skipInitialGeneration = hasPriorAssistantReply;

    while (true) {
      assertNotAborted(adapter);
      if (!skipInitialGeneration) {
        adapter.reportProgress('Solution Architect thinking...');
        let streamedAnyDelta = false;
        const reply = await adapter.generateCompletion(messages, archTools, tier, {
          role: effectiveRole,
          sessionKey,
          onTextDelta: (delta) => {
            streamedAnyDelta = true;
            adapter.streamText(delta);
          },
        });
        messages.push({ role: 'assistant', content: reply });
        syncSessionChatMessages(session, messages);

        if (streamedAnyDelta) {
          session.transcript = `${session.transcript ?? ''}${reply.trim()}\n\n`;
          adapter.streamText('\n\n');
        } else {
          emitText(`${reply.trim()}\n\n`);
        }
        await persistSession(adapter, session);
      } else {
        skipInitialGeneration = false;
        syncSessionChatMessages(session, messages);
        await persistSession(adapter, session);
        adapter.reportProgress('Loaded previous Architect context. Ready to continue.');
      }

      const decision = await askReviewGate(
        adapter,
        'Sign Off System Design',
        'Reply in the chat to continue sparring with the Architect, or click Sign Off Design when ready (no code changes will be made):',
        { isInteractiveChat: true }
      );

      if (decision.action === 'approve') {
        session.designApproved = true;
        session.currentStage = 'completed';
        session.status = 'completed';
        await persistSession(adapter, session);
        emitText('\n**System Design signed off.** No code changes were made.\n');
        adapter.reportProgress('System Design signed off.');
        return;
      }

      if (decision.action === 'cancel') {
        session.status = 'aborted';
        await persistSession(adapter, session);
        emitText('\nSystem Design sparring cancelled by user. No code changes were made.\n');
        return;
      }

      const feedback = decision.feedback?.trim() || 'Continue.';
      emitText(`\n**You:** ${feedback}\n\n`);
      messages.push({ role: 'user', content: feedback });
      syncSessionChatMessages(session, messages);
      await persistSession(adapter, session);
    }
  } catch (err: unknown) {
    const isAborted = adapter.signal?.aborted || err instanceof PipelineAbortedError;
    session.status = isAborted ? 'aborted' : 'failed';
    session.lastError = err instanceof Error ? err.message : String(err);
    await persistSession(adapter, session);
    throw err;
  } finally {
    await adapter.closeSession?.(sessionKey).catch(() => {});
  }
}
