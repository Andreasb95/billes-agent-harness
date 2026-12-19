import { ROLE_POLICIES, SddRole, isToolAllowed, resolveEffectiveTier } from '../../config/agentPolicies';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import { createFeatureBranch, isGitRepo } from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool, createSfOrgListTool, isProductionOrg } from '../../tools/sfCliTool';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { runLocalMetadataPreflightGate } from '../gates/localMetadataPreflightGate';
import { ChatMessage, IdeHostAdapter } from '../hostAdapter';
import { loadRoleReferences } from '../referenceLoader';
import type { RunPipelineOptions } from '../harnessOrchestrator';
import {
  askReviewGate,
  filterSkillIndexForRole,
  initPipelineContext,
  persistSession,
} from '../stages/pipelineHelpers';
import { PipelineAbortedError, assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';

/**
 * Executes the Build on the Go (Rapid Prototyping) flow as a natural, interactive
 * coding chat: minimal upfront spec, direct workspace prototyping, and continuous
 * conversational iteration.
 */
export async function runBuildOnTheGoFlow(
  userRequest: string,
  adapter: IdeHostAdapter,
  options?: RunPipelineOptions
): Promise<void> {
  const { ctx, effectiveRequest } = await initPipelineContext(userRequest, adapter, {
    flowMode: 'build-on-the-go',
    initialStage: 'development-and-test',
    agentRole: options?.agentRole,
    attachedFiles: options?.attachedFiles,
    resumeSpecId: options?.resumeSpecId,
  });

  const { session, rolePrompts, harnessConfig, skillIndex, attachedSection, projectFingerprint, emitText } = ctx;
  const sessionKey = `proto-${session.id}`;

  try {
    if (adapter.baseBranch && !session.featureBranch && (await isGitRepo(adapter.workspaceRoot))) {
      const slug =
        effectiveRequest
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 28) || 'experiment';
      const protoBranch = `proto/${slug}`;
      adapter.reportProgress(`Creating prototype branch "${protoBranch}" from "${adapter.baseBranch}"...`);
      await createFeatureBranch(adapter.workspaceRoot, adapter.baseBranch, protoBranch);
      session.baseBranch = adapter.baseBranch;
      session.featureBranch = protoBranch;
      await persistSession(adapter, session);
      emitText(`Created prototype branch \`${protoBranch}\` from \`${adapter.baseBranch}\`.\n\n`);
    }

    if (session.devOrg && isProductionOrg(undefined, session.devOrg)) {
      throw new Error(
        `Target org "${session.devOrg}" appears to be a Production or DevHub org. Build on the Go prototypes must target a sandbox or scratch org.`
      );
    }

    const selectedRole: SddRole | undefined = options?.agentRole ?? session.agentRole;
    const effectiveRole: SddRole = selectedRole ?? 'developer';
    const devPolicy = ROLE_POLICIES.developer;
    const effectivePolicy = ROLE_POLICIES[effectiveRole];
    const devReferences = await loadRoleReferences(
      adapter.workspaceRoot,
      effectivePolicy.references,
      effectivePolicy.inlineReferences
    );
    const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
    const createdFiles = new Set<string>(session.createdFiles ?? []);
    const writtenFiles = new Set<string>(session.createdFiles ?? []);

    const devTools = wrapToolsWithTelemetry(
      adapter,
      effectiveRole,
      wrapToolsWithBudget(
        [
          ...createScopedTools(adapter.workspaceRoot, [], undefined, {
            allowCreateUnderPrefixes: sfdxInfo.packagePrefixes,
            createdFiles,
            writtenFiles,
          }),
          ...(session.devOrg
            ? [
                createSfCliTool(adapter.workspaceRoot, devPolicy.allowedSfOperations, {
                  defaultOrg: session.devOrg,
                  allowedValidateFiles: writtenFiles,
                }),
              ]
            : []),
          createSfOrgListTool(adapter.workspaceRoot),
          ...(adapter.getExternalTools?.() ?? []),
        ].filter((t) => isToolAllowed(t.name, devPolicy.allowedTools)),
        { maxToolCalls: harnessConfig.budgets.maxToolCallsPerAgent }
      )
    );

    const filteredSkillIndex = filterSkillIndexForRole(skillIndex, selectedRole);
    const sfdxDirsLine = `SFDX Package Directories: ${sfdxInfo.packagePrefixes.join(', ')} (sourceApiVersion: ${sfdxInfo.sourceApiVersion})`;

    const systemPrompt = [
      rolePrompts[effectiveRole],
      [
        'MODE: BUILD ON THE GO — INTERACTIVE PROTOTYPING CHAT.',
        selectedRole
          ? `Selected Agent Persona: ${selectedRole}.`
          : 'No specific agent selected — running freely with whatever skills are available (not all skills are required).',
        'You are having a direct, interactive coding chat with the user. Build, explain, or refine Salesforce prototypes directly in the workspace using your file tools.',
        `Create new prototype files under: ${sfdxInfo.packagePrefixes.join(', ')}.`,
        'Respond in clear, concise Markdown (explain what you changed, show Mermaid diagrams or snippets when helpful, and suggest how to test). Do NOT wrap your reply in JSON.',
        session.devOrg && !adapter.skipTests
          ? `A sandbox org ("${session.devOrg}") is connected; you may validate your prototype with sf_cli if helpful.`
          : 'Work fast and keep the prototype focused on the user request.',
      ].join('\n'),
      devReferences,
      projectFingerprint ?? sfdxDirsLine,
      filteredSkillIndex ? `Available skills:\n${filteredSkillIndex}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [effectiveRequest, attachedSection].filter(Boolean).join('\n\n'),
      },
    ];

    if (!options?.resumeSpecId) {
      emitText(`**You:** ${effectiveRequest}\n\n`);
    }

    const tier = resolveEffectiveTier(effectiveRole, { complexity: 'medium' });

    while (true) {
      assertNotAborted(adapter);
      adapter.reportProgress(`${effectiveRole} working on prototype...`);
      const reply = await adapter.generateCompletion(messages, devTools, tier, {
        role: effectiveRole,
        sessionKey,
      });
      messages.push({ role: 'assistant', content: reply });

      const preflight = await runLocalMetadataPreflightGate(adapter.workspaceRoot, writtenFiles);
      const preflightWarning =
        !preflight.success && preflight.failures.length > 0
          ? `\n\n> [!WARNING]\n> **Local XML Preflight:**\n${preflight.failures
              .map((f) => `> - \`${f.filePath}\`${f.lineNumber ? `:${f.lineNumber}` : ''}: ${f.problem}`)
              .join('\n')}`
          : '';

      session.createdFiles = Array.from(writtenFiles);
      await persistSession(adapter, session);
      emitText(`${reply.trim()}${preflightWarning}\n\n`);

      const decision = await askReviewGate(
        adapter,
        'Prototype Iteration Complete',
        'Reply in the chat for the next iteration, or click Finish Prototype when done:',
        { isInteractiveChat: true }
      );

      if (decision.action === 'approve') {
        session.currentStage = 'completed';
        session.status = 'completed';
        await persistSession(adapter, session);
        emitText('\n**Prototype finished and saved.**\n');
        adapter.reportProgress('Prototype completed.');
        return;
      }

      if (decision.action === 'cancel') {
        session.status = 'aborted';
        await persistSession(adapter, session);
        emitText('\nPrototype session stopped by user.\n');
        return;
      }

      const feedback = decision.feedback?.trim() || 'Continue.';
      emitText(`\n**You:** ${feedback}\n\n`);
      messages.push({ role: 'user', content: feedback });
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
