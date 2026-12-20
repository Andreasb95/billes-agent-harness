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
  autoResolved?: boolean;
}

/**
 * Determines whether Developer blockers can be auto-resolved by the Solution Architect
 * without interrupting the human:
 * - Every blocked package must have structured blockers, none of which are `business-rule`.
 * - None of the blocked packages may have already received prior blocker guidance (prevents loops).
 */
export function shouldAutoResolveBlockers(
  blocked: DeveloperHandover[],
  previousGuidance?: Map<string, string[]>
): boolean {
  if (blocked.length === 0) {
    return false;
  }
  for (const h of blocked) {
    if (!h.blockers || h.blockers.length === 0) {
      return false;
    }
    if (h.blockers.some((b) => b.category === 'business-rule')) {
      return false;
    }
    if ((previousGuidance?.get(h.packageId)?.length ?? 0) > 0) {
      return false;
    }
  }
  return true;
}

/**
 * Converts a raw JSON blocker/plan response from the Architect into clean, scannable Markdown
 * so the human review modal never dumps raw JSON.
 */
export function formatArchitectBlockerResponse(raw: string): string {
  const trimmed = raw.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  if (!candidate.startsWith('{') || !candidate.endsWith('}')) {
    return raw;
  }

  try {
    const data = JSON.parse(candidate) as Record<string, unknown>;
    const lines: string[] = [];

    if (typeof data.complexity === 'string') {
      lines.push(`**Complexity:** \`${data.complexity}\`${typeof data.complexityRationale === 'string' ? ` — ${data.complexityRationale}` : ''}`);
    }
    if (typeof data.suggestedBranchName === 'string') {
      lines.push(`**Suggested Branch:** \`${data.suggestedBranchName}\``);
    }
    if (typeof data.detectedMockingPattern === 'string') {
      lines.push(`**Testing / Mocking:** ${data.detectedMockingPattern}`);
    }

    const renderPackages = (title: string, pkgs: unknown) => {
      if (!Array.isArray(pkgs) || pkgs.length === 0) {
        return;
      }
      lines.push('', `#### ${title}`);
      for (const p of pkgs) {
        if (!p || typeof p !== 'object') continue;
        const pkg = p as Record<string, unknown>;
        const name = String(pkg.packageName ?? pkg.id ?? 'package');
        const type = pkg.type ? ` (\`${String(pkg.type)}\`)` : '';
        const notes = typeof pkg.notes === 'string' ? ` — ${pkg.notes}` : '';
        lines.push(`- **${name}**${type}${notes}`);
        if (Array.isArray(pkg.allowedFiles) && pkg.allowedFiles.length > 0) {
          lines.push(`  - Files: ${pkg.allowedFiles.map((f) => `\`${String(f)}\``).join(', ')}`);
        }
      }
    };

    renderPackages('Developer Packages', data.developerPackages);
    renderPackages('Test Packages', data.testPackages);

    if (Array.isArray(data.businessQuestions) && data.businessQuestions.length > 0) {
      lines.push('', '#### Questions Requiring Confirmation');
      for (const q of data.businessQuestions) {
        if (!q || typeof q !== 'object') continue;
        const item = q as Record<string, unknown>;
        const id = item.id ? `**${String(item.id)}**: ` : '';
        lines.push(`- ${id}${String(item.question ?? '')}`);
      }
    }

    if (Array.isArray(data.answers) && data.answers.length > 0) {
      lines.push('', '#### Architect Answers');
      for (const a of data.answers) {
        lines.push(`- ${typeof a === 'string' ? a : JSON.stringify(a)}`);
      }
    }

    return lines.length > 0 ? lines.join('\n') : raw;
  } catch {
    return raw;
  }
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
  handovers: DeveloperHandover[],
  previousGuidance?: Map<string, string[]>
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

  const rawArchitectResponse = await adapter.generateCompletion(
    [
      { role: 'system', content: rolePrompts.architect },
      {
        role: 'user',
        content: [
          'Developer packages reported blockers during implementation.',
          'Respond ONLY in concise, human-readable Markdown with bullet points (do NOT output raw JSON or a SwarmPlan JSON object).',
          'Answer all technical, dependency, and file-scope questions using the approved brief and architecture below.',
          'ONLY escalate pure business-rule questions that are genuinely missing from the approved brief (prefix any such line with "ESCALATE_TO_HUMAN:").',
          '',
          `Feature: ${brief.featureTitle}`,
          `Business Summary: ${brief.businessSummary}`,
          `Functional Requirements:\n${brief.functionalRequirements.map((r) => `- ${r}`).join('\n')}`,
          `Acceptance Criteria:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
          brief.edgeCases.length > 0 ? `Edge Cases:\n${brief.edgeCases.map((e) => `- ${e}`).join('\n')}` : '',
          `Architecture Summary: ${plan.architectureSummary}`,
          plan.designDecisions && plan.designDecisions.length > 0
            ? `Design Decisions:\n${plan.designDecisions.map((d) => `- ${d.decision}: ${d.rationale}`).join('\n')}`
            : '',
          previousGuidance && previousGuidance.size > 0
            ? `Previous Guidance Already Provided (do NOT re-ask these):\n${Array.from(previousGuidance.entries())
                .map(([pkgId, msgs]) => `- ${pkgId}: ${msgs.join(' | ')}`)
                .join('\n')}`
            : '',
          '',
          'BLOCKERS:',
          blockerListText,
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ],
    archTools,
    'reasoning',
    { role: 'architect' }
  );

  const architectResponse = formatArchitectBlockerResponse(rawArchitectResponse);
  const canAutoResolve =
    shouldAutoResolveBlockers(blocked, previousGuidance) &&
    !/ESCALATE_TO_HUMAN:/i.test(rawArchitectResponse);

  if (canAutoResolve) {
    adapter.streamText(`\n#### Blocker Resolution (Auto-Resolved by Architect)\n${architectResponse}\n`);
    adapter.reportProgress('Architect auto-resolved technical blockers; applying guidance to Developer...');
    const guidanceByPackage = new Map<string, string[]>();
    const effectiveGuidance = `Architect Blocker Resolution:\n${architectResponse}`;
    for (const h of blocked) {
      guidanceByPackage.set(h.packageId, [effectiveGuidance]);
    }
    return { action: 'apply-architect', guidanceByPackage, architectResponse, autoResolved: true };
  }

  adapter.streamText(`\n#### Blocker Resolution (Architect Analysis)\n${architectResponse}\n`);

  const choice = await adapter.promptInput(
    'Developer Blockers Detected',
    `${architectResponse}\n\n---\n**Choose how to proceed:**\n- **apply** — Apply Architect answers\n- **guidance** — Provide custom guidance\n- **continue** — Proceed without changes\n- **stop** — Abort workflow`,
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
