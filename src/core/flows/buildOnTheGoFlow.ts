import { ROLE_POLICIES, SddRole, isToolAllowed, resolveEffectiveTier } from '../../config/agentPolicies';
import {
  PrototypeIterationResult,
  PrototypeIterationResultSchema,
} from '../../config/schemas/prototypeResult';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import { createFeatureBranch, isGitRepo } from '../../tools/gitTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool, createSfOrgListTool, isProductionOrg } from '../../tools/sfCliTool';
import { toCompactPromptSchemaJson } from '../../utils/processRunner';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { runLocalMetadataPreflightGate } from '../gates/localMetadataPreflightGate';
import { ChatMessage, IdeHostAdapter } from '../hostAdapter';
import { loadRoleReferences } from '../referenceLoader';
import type { RunPipelineOptions } from '../sfSddOrchestrator';
import {
  askReviewGate,
  filterSkillIndexForRole,
  generateValidatedJson,
  initPipelineContext,
  persistSession,
} from '../stages/pipelineHelpers';
import { PipelineAbortedError, wrapToolsWithTelemetry } from '../telemetry';

function formatPrototypeIterationMarkdown(iter: PrototypeIterationResult, index: number): string {
  const lines: string[] = [
    `\n### Prototype Iteration ${index}: ${iter.title}\n`,
    `${iter.summary}\n`,
  ];
  if (iter.filesChanged.length > 0) {
    lines.push('**Files Changed:**');
    for (const f of iter.filesChanged) {
      lines.push(`- \`${f}\``);
    }
    lines.push('');
  }
  lines.push(`**How to Test:** ${iter.howToTest}\n`);
  if (iter.validationNotes.trim()) {
    lines.push(`**Validation Notes:** ${iter.validationNotes}\n`);
  }
  if (iter.nextIdeas.length > 0) {
    lines.push('**Ideas for Next Iteration:**');
    for (const idea of iter.nextIdeas) {
      lines.push(`- ${idea}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * Executes the Build on the Go (Rapid Prototyping) flow:
 * Minimal upfront specification with fast, iterative code exploration and user feedback loops.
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

  try {
    // Optional fast branch creation only when baseBranch is explicitly provided
    if (adapter.baseBranch && !session.featureBranch && (await isGitRepo(adapter.workspaceRoot))) {
      const slug = effectiveRequest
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
      emitText(`Created prototype branch \`${protoBranch}\` from \`${adapter.baseBranch}\`.\n`);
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

    const schemaJson = toCompactPromptSchemaJson(PrototypeIterationResultSchema);
    const sfdxDirsLine = `SFDX Package Directories: ${sfdxInfo.packagePrefixes.join(', ')} (sourceApiVersion: ${sfdxInfo.sourceApiVersion})`;

    const systemPrompt = [
      rolePrompts[effectiveRole],
      [
        'MODE: BUILD ON THE GO — RAPID PROTOTYPING.',
        selectedRole
          ? `Selected Agent Persona: ${selectedRole}.`
          : 'No specific agent selected — running freely with whatever skills are available (not all skills are required).',
        'Build a working, minimal, clean Salesforce prototype directly in the workspace without waiting for a formal spec.',
        `Create new prototype files under: ${sfdxInfo.packagePrefixes.join(', ')}.`,
        session.devOrg && !adapter.skipTests
          ? `A sandbox org ("${session.devOrg}") is connected; you may validate your prototype with sf_cli if helpful.`
          : 'Work fast and keep the prototype focused on the core PoC.',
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
        content: [
          'Implement a rapid working prototype for the request below using the file tools, then summarize what you built.',
          `Respond EXCLUSIVELY with valid JSON matching this schema:\n${schemaJson}`,
          `PROTOTYPE REQUEST:\n${effectiveRequest}`,
          attachedSection,
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ];

    if (session.prototypeIterations?.length) {
      const last = session.prototypeIterations[session.prototypeIterations.length - 1];
      messages.push({ role: 'assistant', content: JSON.stringify(last) });
    }

    const iterations = session.prototypeIterations ? [...session.prototypeIterations] : [];
    const tier = resolveEffectiveTier(effectiveRole, { complexity: 'medium' });

    while (true) {
      if (iterations.length === 0 || messages[messages.length - 1].role === 'user') {
        const iterationNum = iterations.length + 1;
        const result = await generateValidatedJson(
          adapter,
          messages,
          devTools,
          PrototypeIterationResultSchema,
          tier,
          `${effectiveRole} building prototype (iteration ${iterationNum})`,
          harnessConfig.retries.jsonSchemaAttempts,
          { role: effectiveRole, sessionKey: `proto-${session.id}` }
        );

        const preflight = await runLocalMetadataPreflightGate(adapter.workspaceRoot, writtenFiles);
        if (!preflight.success && preflight.failures.length > 0) {
          const issueText = preflight.failures
            .map((f) => `- ${f.filePath}${f.lineNumber ? `:${f.lineNumber}` : ''}: ${f.problem}`)
            .join('\n');
          result.validationNotes = [result.validationNotes, `Local XML Preflight warnings:\n${issueText}`]
            .filter(Boolean)
            .join('\n\n');
        }

        iterations.push(result);
        session.prototypeIterations = iterations;
        session.createdFiles = Array.from(writtenFiles);
        session.featureTitle = result.title;
        await persistSession(adapter, session);
        emitText(formatPrototypeIterationMarkdown(result, iterationNum));
      }

      const decision = await askReviewGate(
        adapter,
        'Prototype Iteration Complete',
        'Approve to finish this prototype, or provide feedback for the next quick iteration:'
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

      const feedback = decision.feedback?.trim() || 'Refine the prototype and address any remaining gaps.';
      emitText(`\n**Next Prototype Iteration Request:** ${feedback}\n`);
      messages.push({
        role: 'user',
        content: [
          'Iterate on the prototype based on the user feedback below. Use the file tools to update or add files, then respond ONLY with valid JSON matching the same schema.',
          `ITERATION FEEDBACK:\n${feedback}`,
        ].join('\n\n'),
      });
    }
  } catch (err: unknown) {
    const isAborted = adapter.signal?.aborted || err instanceof PipelineAbortedError;
    session.status = isAborted ? 'aborted' : 'failed';
    session.lastError = err instanceof Error ? err.message : String(err);
    await persistSession(adapter, session);
    throw err;
  }
}
