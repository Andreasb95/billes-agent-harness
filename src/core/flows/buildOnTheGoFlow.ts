import {
  BUILD_ON_THE_GO_POLICY,
  ROLE_POLICIES,
  SddRole,
  isToolAllowed,
  resolveEffectiveTier,
  resolveRolePolicy,
} from '../../config/agentPolicies';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import {
  createFeatureBranch,
  createGitDiffTool,
  createGitInspectTool,
  isGitRepo,
} from '../../tools/gitTools';
import { createLwcBrowserVerifyTool } from '../../tools/lwcBrowserVerifyTool';
import { createLwcJestTool } from '../../tools/lwcJestTool';
import { createQualityToolsTool } from '../../tools/qualityTools';
import { createFastApplyHandler, createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool, createSfOrgListTool, isProductionOrg } from '../../tools/sfCliTool';
import { createWorkspaceCommandTool } from '../../tools/workspaceCommandTool';
import { formatChangedFiles } from '../../utils/codeFormatter';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { runLocalMetadataPreflightGate } from '../gates/localMetadataPreflightGate';
import { getRoleScopedFingerprint } from '../codebaseFingerprint';
import { ChatMessage, IdeHostAdapter } from '../hostAdapter';
import { loadRoleReferences } from '../referenceLoader';
import {
  buildSalesforceScopePromptInstruction,
  classifySalesforceScope,
} from '../salesforceScope';
import type { FlowDefinition, FlowRunOptions } from './flowRegistry';
import {
  PipelineContext,
  askReviewGate,
  buildResumedChatMessages,
  filterSkillIndexForRole,
  initPipelineContext,
  persistSession,
  syncSessionChatMessages,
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
  options?: FlowRunOptions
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

    await runInteractiveCodingLoop(ctx, effectiveRequest, {
      selectedRole: options?.agentRole ?? session.agentRole,
      isResume: Boolean(options?.resumeSpecId),
      modeBanner: 'MODE: BUILD ON THE GO — INTERACTIVE PROTOTYPING CHAT.',
      gateTitle: 'Prototype Iteration Complete',
      gateDescription: 'Reply in the chat for the next iteration, or click Finish Prototype when done:',
      completedMessage: '\n**Prototype finished and saved.**\n',
      completedProgress: 'Prototype completed.',
      cancelledMessage: '\nPrototype session stopped by user.\n',
    });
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

/**
 * Continues a completed SDD spec in an interactive coding chat with full spec context loaded.
 */
export async function runCompletedSpecContinuationChat(
  ctx: PipelineContext,
  effectiveRequest: string
): Promise<void> {
  const { adapter, session } = ctx;
  const sessionKey = `continue-${session.id}`;
  const contextParts: string[] = [];
  if (session.brief) contextParts.push(`Architect Brief:\n${JSON.stringify(session.brief)}`);
  if (session.plan) contextParts.push(`Swarm Plan:\n${JSON.stringify(session.plan)}`);
  if (session.createdFiles?.length) contextParts.push(`Created/Modified Files:\n${session.createdFiles.join('\n')}`);
  if (session.reviewVerdict) contextParts.push(`Review Verdict:\n${JSON.stringify(session.reviewVerdict)}`);

  try {
    await runInteractiveCodingLoop(ctx, effectiveRequest, {
      selectedRole: session.agentRole,
      isResume: true,
      modeBanner: 'MODE: CONTINUE COMPLETED SPEC — INTERACTIVE FOLLOW-UP CHAT.',
      extraContextSection: contextParts.join('\n\n'),
      gateTitle: 'Spec Follow-Up Complete',
      gateDescription: 'Reply in the chat to continue working on this spec, or click Finish when done:',
      completedMessage: '\n**Spec continuation finished and saved.**\n',
      completedProgress: 'Spec continuation completed.',
      cancelledMessage: '\nSpec continuation stopped by user.\n',
    });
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

interface InteractiveCodingLoopOptions {
  selectedRole?: SddRole;
  isResume: boolean;
  modeBanner: string;
  extraContextSection?: string;
  gateTitle: string;
  gateDescription: string;
  completedMessage: string;
  completedProgress: string;
  cancelledMessage: string;
}

async function runInteractiveCodingLoop(
  ctx: PipelineContext,
  effectiveRequest: string,
  opts: InteractiveCodingLoopOptions
): Promise<void> {
  const { adapter, session, rolePrompts, harnessConfig, skillIndex, attachedSection, projectFingerprint, emitText } = ctx;
  const sessionKey = session.flowMode === 'sdd' ? `continue-${session.id}` : `proto-${session.id}`;
  const selectedRole = opts.selectedRole;
  const effectiveRole: SddRole = selectedRole ?? 'developer';
  const effectivePolicy = resolveRolePolicy(
    effectiveRole,
    harnessConfig,
    'build-on-the-go',
    selectedRole ? ROLE_POLICIES[selectedRole] : BUILD_ON_THE_GO_POLICY
  );
  const sfEnabled = harnessConfig.features?.salesforce ?? true;
  const agentforceEnabled = sfEnabled && (harnessConfig.features?.agentforce ?? true);
  const shouldInlineSharedSandbox =
    Boolean(session.devOrg) && (harnessConfig.orgStrategy ?? 'shared-sandbox') === 'shared-sandbox' && sfEnabled;
  const devInlineRefs = shouldInlineSharedSandbox
    ? effectivePolicy.inlineReferences
    : (effectivePolicy.inlineReferences ?? []).filter((r) => r !== 'shared-sandbox');
  const devReferences = await loadRoleReferences(
    adapter.workspaceRoot,
    effectivePolicy.references,
    devInlineRefs
  );
  const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
  const createdFiles = new Set<string>(session.createdFiles ?? []);
  const writtenFiles = new Set<string>(session.createdFiles ?? []);
  const salesforceScope =
    ctx.salesforceScope ??
    session.salesforceScope ??
    classifySalesforceScope({
      requestText: effectiveRequest,
      brief: session.brief,
      plan: session.plan,
    });
  session.salesforceScope = salesforceScope;
  ctx.salesforceScope = salesforceScope;
  const scopeInstruction = buildSalesforceScopePromptInstruction(salesforceScope);

  const enabledQualityTools = (harnessConfig.reviewer?.qualityTools ?? []).filter((t) => t.enabled);
  const allowedSfOps = agentforceEnabled
    ? effectivePolicy.allowedSfOperations
    : effectivePolicy.allowedSfOperations.filter((op) => op !== 'run_agent_tests');

  const devTools = wrapToolsWithTelemetry(
    adapter,
    effectiveRole,
    wrapToolsWithBudget(
      [
        ...createScopedTools(adapter.workspaceRoot, [], undefined, {
          allowCreateUnderPrefixes: sfdxInfo.packagePrefixes,
          allowUnrestrictedWorkspaceWrites: true,
          createdFiles,
          writtenFiles,
          salesforceScope,
          fastApplyFn:
            Boolean(harnessConfig.budgets?.fastApplyEnabled)
              ? createFastApplyHandler(adapter)
              : undefined,
        }),
        createGitInspectTool(adapter.workspaceRoot),
        createGitDiffTool(adapter.workspaceRoot, session.baseBranch ?? adapter.baseBranch),
        ...(sfEnabled
          ? [
              createLwcJestTool(adapter.workspaceRoot, harnessConfig.sandbox),
              createLwcBrowserVerifyTool(adapter.workspaceRoot, {
                targetOrg: session.devOrg,
                sandbox: harnessConfig.sandbox,
              }),
              createSfOrgListTool(adapter.workspaceRoot),
            ]
          : []),
        ...(session.devOrg && sfEnabled && allowedSfOps.length > 0
          ? [
              createSfCliTool(adapter.workspaceRoot, allowedSfOps, {
                defaultOrg: session.devOrg,
                allowedValidateFiles: writtenFiles,
              }),
            ]
          : []),
        ...(enabledQualityTools.length > 0
          ? [
              createQualityToolsTool(adapter.workspaceRoot, enabledQualityTools, {
                targetFiles: Array.from(writtenFiles),
                branch: session.featureBranch,
                sandbox: harnessConfig.sandbox,
              }),
            ]
          : []),
        ...(!sfEnabled || harnessConfig.workspaceCommands?.enabled
          ? [
              createWorkspaceCommandTool(
                adapter.workspaceRoot,
                harnessConfig.sandbox,
                harnessConfig.workspaceCommands
              ),
            ]
          : []),
        ...(adapter.getExternalTools?.() ?? []),
      ].filter((t) => isToolAllowed(t.name, effectivePolicy.allowedTools)),
      { maxToolCalls: harnessConfig.budgets.maxToolCallsPerAgent }
    )
  );

  const filteredSkillIndex = filterSkillIndexForRole(skillIndex, selectedRole, {
    salesforceEnabled: sfEnabled,
    agentforceEnabled,
    salesforceScope,
    disabledSkills: harnessConfig.agents?.disabledSkills,
  });
  const sfdxDirsLine = `SFDX Package Directories: ${sfdxInfo.packagePrefixes.join(', ')} (sourceApiVersion: ${sfdxInfo.sourceApiVersion})`;
  const fingerprintRole = effectiveRole === 'deploy-manager' ? 'developer' : effectiveRole;
  const roleFingerprint = await getRoleScopedFingerprint(
    adapter.workspaceRoot,
    fingerprintRole,
    projectFingerprint,
    [effectiveRequest]
  );

  const standaloneBuildOnTheGoRolePrompt = [
    '# Role: Autonomous Full-Stack & Salesforce Engineer (Build on the Go)',
    'You are operating in **Build on the Go** mode, completely independent of the SDD multi-agent swarm.',
    '- **No Coordinator / No `allowedFiles` Restrictions:** You do NOT need permission from a Coordinator or Architect to read, edit, or create any project file in the workspace (existing or new).',
    '- **End-to-End Task Ownership:** Complete the user\'s task from start to finish — inspect the codebase, implement production code and metadata, write or update `@IsTest` unit tests / LWC Jest tests when needed, and run `sf_cli`, `run_lwc_jest`, or quality checks directly.',
    '- **Skills & Best Practices:** Load relevant skills on demand via `load_skill` (not all skills are required). Always use modern `Assert.*` methods in Apex tests and pair new Apex/LWC files with `-meta.xml` when Salesforce is enabled.',
  ].join('\n');

  const systemPrompt = [
    selectedRole ? rolePrompts[effectiveRole] : standaloneBuildOnTheGoRolePrompt,
    [
      opts.modeBanner,
      selectedRole
        ? `Selected Agent Persona: ${selectedRole} (Note: SDD allowedFiles/Coordinator write restrictions are DISABLED in this interactive session — you have full permission to read, edit, and create any workspace file directly).`
        : 'Running independently of the SDD flow with full workspace read/write/test capabilities.',
      'You are having a direct, interactive coding chat with the user. Build, explain, or refine code directly in the workspace using your file tools from start to finish.',
      Boolean(harnessConfig.budgets?.fastApplyEnabled)
        ? 'For existing files, ALWAYS prefer `edit_project_file` first (targeted search/replace diffs with zero extra LLM cost); use `fast_apply_file` (with `// ... existing code ...`) only as a fallback when >50% of a large file changes, instead of rewriting full files with `write_project_file`.'
        : 'For existing files, ALWAYS use `edit_project_file` (targeted search/replace diffs) instead of rewriting full files with `write_project_file`.',
      'Format method signatures, constructors, and method calls on one line when they fit within ~120 characters (avoid putting every parameter on its own line).',
      `You may modify any existing workspace file or create new files (e.g. under ${sfdxInfo.packagePrefixes.join(', ')}).`,
      'Respond in clear, concise Markdown (explain what you changed, show Mermaid diagrams or snippets when helpful, and suggest how to test). Do NOT wrap your reply in JSON.',
      session.devOrg && !adapter.skipTests
        ? `A sandbox org ("${session.devOrg}") is connected; you may validate your changes with sf_cli if helpful.`
        : 'Work fast and keep changes focused on the user request.',
    ].join('\n'),
    devReferences,
    roleFingerprint ?? sfdxDirsLine,
    scopeInstruction,
    effectivePolicy.extraInstructions ? `## Flow-Specific Policy Instructions\n${effectivePolicy.extraInstructions}` : '',
    opts.extraContextSection ?? '',
    filteredSkillIndex ? `Available skills:\n${filteredSkillIndex}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { messages, hasPriorAssistantReply } = buildResumedChatMessages(
    systemPrompt,
    effectiveRequest,
    attachedSection,
    session,
    opts.isResume
  );

  if (!opts.isResume) {
    emitText(`**You:** ${effectiveRequest}\n\n`);
  }

  const tier = resolveEffectiveTier(effectiveRole, { complexity: 'medium' });
  let skipInitialGeneration = hasPriorAssistantReply;

  while (true) {
    assertNotAborted(adapter);
    if (!skipInitialGeneration) {
      adapter.reportProgress(`${effectiveRole} working...`);
      let streamedAnyDelta = false;
      const reply = await adapter.generateCompletion(messages, devTools, tier, {
        role: effectiveRole,
        sessionKey,
        onTextDelta: (delta) => {
          streamedAnyDelta = true;
          adapter.streamText(delta);
        },
      });
      messages.push({ role: 'assistant', content: reply });
      syncSessionChatMessages(session, messages);

      await formatChangedFiles(adapter.workspaceRoot, Array.from(writtenFiles), {
        autoFormat: harnessConfig.formatting?.autoFormat ?? true,
        maxLineLength: harnessConfig.formatting?.maxLineLength ?? 120,
      });
      const preflight = await runLocalMetadataPreflightGate(adapter.workspaceRoot, writtenFiles);
      const preflightWarning =
        !preflight.success && preflight.failures.length > 0
          ? `\n\n> [!WARNING]\n> **Local XML Preflight:**\n${preflight.failures
              .map((f) => `> - \`${f.filePath}\`${f.lineNumber ? `:${f.lineNumber}` : ''}: ${f.problem}`)
              .join('\n')}`
          : '';

      session.createdFiles = Array.from(writtenFiles);
      await persistSession(adapter, session);
      if (streamedAnyDelta) {
        session.transcript = `${session.transcript ?? ''}${reply.trim()}${preflightWarning}\n\n`;
        adapter.streamText(`${preflightWarning}\n\n`);
      } else {
        emitText(`${reply.trim()}${preflightWarning}\n\n`);
      }
    } else {
      skipInitialGeneration = false;
      syncSessionChatMessages(session, messages);
      await persistSession(adapter, session);
      adapter.reportProgress('Loaded previous context. Ready to continue.');
    }

    const decision = await askReviewGate(adapter, opts.gateTitle, opts.gateDescription, {
      isInteractiveChat: true,
    });

    if (decision.action === 'approve') {
      session.currentStage = 'completed';
      session.status = 'completed';
      await persistSession(adapter, session);
      emitText(opts.completedMessage);
      adapter.reportProgress(opts.completedProgress);
      return;
    }

    if (decision.action === 'cancel') {
      session.status = 'aborted';
      await persistSession(adapter, session);
      emitText(opts.cancelledMessage);
      return;
    }

    const feedback = decision.feedback?.trim() || 'Continue.';
    emitText(`\n**You:** ${feedback}\n\n`);
    messages.push({ role: 'user', content: feedback });
    syncSessionChatMessages(session, messages);
    await persistSession(adapter, session);
  }
}

export const buildOnTheGoFlow: FlowDefinition = {
  metadata: {
    id: 'build-on-the-go',
    name: 'Build on the Go',
    description: 'Rapid interactive prototyping chat with direct workspace edits and minimal upfront spec.',
    kind: 'interactive',
    supportsWorktrees: false,
    supportsResume: true,
    supportsSpecToPr: false,
    uiHints: {
      launcherTitle: 'Build on the Go',
      thinkingLabel: 'Building prototype iteration...',
      bannerLabel: 'Build on the Go — Prototype',
    },
  },
  run: (userRequest, adapter, options) => runBuildOnTheGoFlow(userRequest, adapter, options),
};
