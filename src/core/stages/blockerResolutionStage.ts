import { ROLE_POLICIES, isToolAllowed } from '../../config/agentPolicies';
import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { DeveloperBlocker, DeveloperHandover } from '../../config/schemas/developerHandover';
import { SwarmPlan } from '../../config/schemas/swarmPlan';
import { createScopedTools } from '../../tools/scopedFileTools';
import { assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';
import { PipelineContext } from './pipelineHelpers';

export interface BlockerResolutionOutcome {
  action: 'apply-architect' | 'guidance' | 'continue' | 'stop';
  guidanceByPackage: Map<string, string[]>;
  architectResponse?: string;
}

/**
 * Routes Developer blockers first to the Solution Architect (for technical and file-scope questions,
 * escalating business-rule questions), then asks the human to apply Architect answers,
 * provide custom guidance, continue, or stop.
 */
export async function resolveDeveloperBlockers(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  plan: SwarmPlan,
  handovers: DeveloperHandover[]
): Promise<BlockerResolutionOutcome> {
  const { adapter, rolePrompts } = ctx;
  const blocked = handovers.filter((h) => h.status === 'blocked' || h.blockers.length > 0);
  if (blocked.length === 0) {
    return { action: 'continue', guidanceByPackage: new Map() };
  }

  assertNotAborted(adapter);
  adapter.reportProgress('Routing Developer blockers to Solution Architect...');

  const blockerListText = blocked
    .map((h) => {
      const items = h.blockers
        .map(
          (b: DeveloperBlocker) =>
            `  - [${b.id}] (${b.category}) ${b.question}${b.blockingFiles.length ? ` | Files: ${b.blockingFiles.join(', ')}` : ''}`
        )
        .join('\n');
      return `Package ${h.packageId} (${h.summary}):\n${items || '  - (Blocked without structured blocker items)'}`;
    })
    .join('\n\n');

  const archPolicy = ROLE_POLICIES.architect;
  const archTools = wrapToolsWithTelemetry(
    adapter,
    'architect',
    createScopedTools(adapter.workspaceRoot, []).filter((t) => isToolAllowed(t.name, archPolicy.allowedTools))
  );

  const architectResponse = await adapter.generateCompletion(
    [
      { role: 'system', content: rolePrompts.architect },
      {
        role: 'user',
        content: [
          'Developer packages reported blockers during implementation.',
          'Answer all technical, dependency, and file-scope questions concisely.',
          'ONLY escalate pure business-rule questions that require stakeholder confirmation.',
          '',
          `Feature: ${brief.featureTitle}`,
          `Architecture Summary: ${plan.architectureSummary}`,
          '',
          'BLOCKERS:',
          blockerListText,
        ].join('\n'),
      },
    ],
    archTools,
    'reasoning',
    { role: 'architect' }
  );

  adapter.streamText(`\n#### Blocker Resolution (Architect Analysis)\n${architectResponse}\n`);

  const choice = await adapter.promptInput(
    'Developer Blockers Detected',
    `Architect reviewed the Developer blockers:\n\n${architectResponse}\n\nChoose how to proceed: "apply" (apply Architect answers), "guidance" (provide custom guidance), "continue" (proceed without changes), or "stop" (abort).`,
    {
      defaultValue: 'apply',
      choices: ['apply', 'guidance', 'continue', 'stop'],
      allowCustom: true,
      requireHuman: true,
    }
  );

  const normalized = choice.trim().toLowerCase();
  const guidanceByPackage = new Map<string, string[]>();

  if (normalized === 'stop' || normalized === 'cancel') {
    return { action: 'stop', guidanceByPackage, architectResponse };
  }

  if (normalized === 'continue') {
    return { action: 'continue', guidanceByPackage, architectResponse };
  }

  let effectiveGuidance = `Architect Blocker Resolution:\n${architectResponse}`;
  let action: BlockerResolutionOutcome['action'] = 'apply-architect';

  if (normalized === 'guidance' || !['apply', 'apply-architect'].includes(normalized)) {
    const customText =
      normalized === 'guidance'
        ? await adapter.promptInput('Custom Guidance for Developer', 'Enter guidance to unblock the Developer(s):', {
            requireHuman: true,
          })
        : choice;
    effectiveGuidance = `Human Guidance:\n${customText}\n\nArchitect Context:\n${architectResponse}`;
    action = 'guidance';
  }

  for (const h of blocked) {
    guidanceByPackage.set(h.packageId, [effectiveGuidance]);
  }

  return { action, guidanceByPackage, architectResponse };
}
