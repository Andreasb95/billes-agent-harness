import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getProjectDataDir } from '../harnessPaths';
import { SddRole, isToolAllowed, resolveEffectiveTier, resolveRolePolicy } from '../../config/agentPolicies';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import { createGitInspectTool } from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool, createSfOrgListTool } from '../../tools/sfCliTool';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { ChatMessage, IdeHostAdapter } from '../hostAdapter';
import { getRoleScopedFingerprint } from '../codebaseFingerprint';
import { enqueueJob } from '../jobQueue';
import { loadRoleReferences } from '../referenceLoader';
import type { FlowDefinition, FlowRunOptions } from './flowRegistry';
import {
  askReviewGate,
  buildResumedChatMessages,
  filterSkillIndexForRole,
  initPipelineContext,
  persistSession,
  syncSessionChatMessages,
} from '../stages/pipelineHelpers';
import { PipelineAbortedError, assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';

function buildFactorySpecDocument(
  initialRequest: string,
  messages: ChatMessage[]
): { title: string; slug: string; markdown: string } {
  const userFollowUps = messages
    .filter((m) => m.role === 'user')
    .slice(1)
    .map((m) => m.content.trim())
    .filter(Boolean);
  const assistantReplies = messages
    .filter((m) => m.role === 'assistant')
    .map((m) => m.content.trim())
    .filter(Boolean);
  const finalReply = assistantReplies[assistantReplies.length - 1] ?? '';

  let title = '';
  const headingMatch = finalReply.match(/^#\s+(.+)$/m);
  if (headingMatch) {
    title = headingMatch[1].trim();
  } else {
    try {
      const parsed = JSON.parse(finalReply) as { title?: string };
      if (typeof parsed.title === 'string' && parsed.title.trim()) {
        title = parsed.title.trim();
      }
    } catch {
      // Not JSON
    }
  }
  if (!title) {
    const firstLine = initialRequest.split(/\r?\n/).find((l) => l.trim()) ?? 'Factory Spec';
    title = firstLine.replace(/^#+\s*/, '').trim();
  }
  title = title.slice(0, 100);

  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'factory-spec';

  const sections: string[] = [
    `# ${title}`,
    `## Original Request\n${initialRequest.trim()}`,
  ];
  if (userFollowUps.length > 0) {
    sections.push(`## Refinements & Decisions\n${userFollowUps.map((u) => `- ${u}`).join('\n')}`);
  }
  if (finalReply) {
    sections.push(`## Architecture & Specification\n${finalReply}`);
  }

  return {
    title,
    slug,
    markdown: sections.join('\n\n') + '\n',
  };
}

/**
 * Executes the interactive Factory Spec (Architect & Spec Sparring) flow as a natural
 * conversational chat in Markdown. Strictly read-only on source code; on sign-off it
 * saves a Factory-ready spec markdown file and enqueues it in the Factory Worker Queue.
 */
export async function runSystemDesignFlow(
  userRequest: string,
  adapter: IdeHostAdapter,
  options?: FlowRunOptions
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
    const archPolicy = resolveRolePolicy(effectiveRole, harnessConfig, 'system-design');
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
      effectiveRole,
      wrapToolsWithBudget(
        [
          ...createScopedTools(adapter.workspaceRoot, []),
          ...(adapter.devOrg && sfEnabled && archPolicy.allowedSfOperations.length > 0
            ? [createSfCliTool(adapter.workspaceRoot, archPolicy.allowedSfOperations, { defaultOrg: adapter.devOrg })]
            : []),
          ...(sfEnabled ? [createSfOrgListTool(adapter.workspaceRoot)] : []),
          createGitInspectTool(adapter.workspaceRoot),
          ...(adapter.getExternalTools?.() ?? []),
        ].filter((t) => isToolAllowed(t.name, archPolicy.allowedTools)),
        { maxToolCalls: harnessConfig.budgets.maxToolCallsPerAgent }
      )
    );

    const filteredSkillIndex = filterSkillIndexForRole(skillIndex, selectedRole, {
      salesforceEnabled: sfEnabled,
      agentforceEnabled,
      disabledSkills: harnessConfig.agents?.disabledSkills,
    });
    const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
    const sfdxDirsLine = `SFDX Package Directories: ${sfdxInfo.packagePrefixes.join(', ')} (sourceApiVersion: ${sfdxInfo.sourceApiVersion})`;
    const fingerprintRole = effectiveRole === 'deploy-manager' ? 'architect' : effectiveRole;
    const roleFingerprint = await getRoleScopedFingerprint(
      adapter.workspaceRoot,
      fingerprintRole,
      projectFingerprint,
      [effectiveRequest]
    );

    const systemPrompt = [
      rolePrompts[effectiveRole],
      [
        'MODE: FACTORY SPEC BUILDER — INTERACTIVE SPEC & ARCHITECT SPARRING (READ-ONLY CHAT).',
        selectedRole
          ? `Selected Agent Persona: ${selectedRole}.`
          : 'No specific agent selected — running with all available project skills.',
        'You are collaborating with the user in a read-only chat to craft a crisp, unambiguous **Factory Spec** that autonomous Factory Workers (`spec-to-pr`) can execute end-to-end.',
        'Inspect the codebase with your read/search tools as needed, help clarify requirements, affected files/objects, edge cases, and acceptance criteria, and present a clear Markdown spec (e.g. Summary, Acceptance Criteria, Technical Scope, Edge Cases).',
        'Respond in clear, well-structured Markdown directly addressing what the user asked. Do NOT wrap your reply in JSON.',
        'NEVER modify source files, create branches, or deploy anything. When the user signs off, the spec will be saved and queued for the Factory Workers.',
      ].join('\n'),
      archReferences,
      roleFingerprint ?? sfdxDirsLine,
      archPolicy.extraInstructions ? `## Flow-Specific Policy Instructions\n${archPolicy.extraInstructions}` : '',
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
        'Create Factory Spec & Queue',
        'Reply in the chat to refine the spec further, or click Approve to save it as a Factory Spec and enqueue it for Factory Workers (no code changes will be made):',
        { isInteractiveChat: true }
      );

      if (decision.action === 'approve') {
        const specDoc = buildFactorySpecDocument(effectiveRequest, messages);
        const absSpecPath = getProjectDataDir(
          adapter.workspaceRoot,
          'factory-specs',
          `${specDoc.slug}-${session.id}.md`
        );
        await fs.mkdir(path.dirname(absSpecPath), { recursive: true });
        await fs.writeFile(absSpecPath, specDoc.markdown, 'utf-8');

        const queuedJob = await enqueueJob(adapter.workspaceRoot, {
          title: specDoc.title,
          featureRequest: specDoc.markdown,
          specPath: absSpecPath,
          baseBranch: adapter.baseBranch ?? session.baseBranch,
          devOrg: adapter.devOrg ?? session.devOrg,
          autoApproveSpec: true,
        });

        session.designApproved = true;
        session.currentStage = 'completed';
        session.status = 'completed';
        await persistSession(adapter, session);
        emitText(
          `\n**Factory Spec saved and queued!**\n- Spec file: \`${absSpecPath}\`\n- Factory Job: \`${queuedJob.id}\` (\`${queuedJob.status}\`)\n- Open the **Factory Queue** tab (or run \`billes-harness worker\`) to execute it.\n`
        );
        adapter.reportProgress(`Factory Spec queued (${queuedJob.id}).`);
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

export const systemDesignFlow: FlowDefinition = {
  metadata: {
    id: 'system-design',
    name: 'Factory Spec',
    description: 'Interactive read-only Architect sparring that produces and queues a Factory Spec.',
    kind: 'interactive',
    supportsWorktrees: false,
    supportsResume: true,
    supportsSpecToPr: false,
    uiHints: {
      launcherTitle: 'Factory Spec',
      thinkingLabel: 'Architect is thinking...',
      bannerLabel: 'Factory Spec — Interactive Spec Builder',
    },
  },
  run: (userRequest, adapter, options) => runSystemDesignFlow(userRequest, adapter, options),
};
