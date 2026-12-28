import { ROLE_POLICIES, isToolAllowed } from '../../config/agentPolicies';
import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { DeveloperBlocker, DeveloperHandover } from '../../config/schemas/developerHandover';
import { SwarmPlan, createSwarmPlanSchema } from '../../config/schemas/swarmPlan';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool } from '../../tools/sfCliTool';
import { toCompactPromptSchemaJson } from '../../utils/processRunner';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';
import { PipelineContext, generateValidatedJson } from './pipelineHelpers';

export interface BlockerResolutionOutcome {
  action: 'apply-architect' | 'replan' | 'guidance' | 'continue' | 'stop';
  guidanceByPackage: Map<string, string[]>;
  architectResponse?: string;
  autoResolved?: boolean;
  updatedPlan?: SwarmPlan;
}

/**
 * Returns true if any blocked package reported a structural architecture, file-scope,
 * or package-dependency blocker (or requires touching files outside its `allowedFiles`),
 * warranting a targeted Solution Architect `SwarmPlan` re-plan rather than a blind retry.
 */
export function isStructuralArchitectureBlocker(
  blocked: DeveloperHandover[],
  plan?: SwarmPlan
): boolean {
  for (const h of blocked) {
    const pkg = plan?.developerPackages.find((p) => p.id === h.packageId);
    const allowedSet = new Set((pkg?.allowedFiles ?? []).map((f) => f.replace(/\\/g, '/')));
    for (const b of h.blockers ?? []) {
      if (
        b.category === 'architecture' ||
        b.category === 'file-scope' ||
        b.category === 'dependency'
      ) {
        return true;
      }
      if (
        pkg &&
        b.blockingFiles.some((bf) => {
          const norm = bf.replace(/\\/g, '/').replace(/^\/+/, '');
          return norm.startsWith('force-app/') && !allowedSet.has(norm);
        })
      ) {
        return true;
      }
    }
  }
  return false;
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
      lines.push(
        `**Complexity:** \`${data.complexity}\`${typeof data.complexityRationale === 'string' ? ` — ${data.complexityRationale}` : ''}`
      );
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
        const type = pkg.type ? ` (\`${String(pkg.type)}\`)` : pkg.specialty ? ` (\`${String(pkg.specialty)}\`)` : '';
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

function buildArchitectBlockerTools(ctx: PipelineContext) {
  const { adapter, session, harnessConfig } = ctx;
  const archPolicy = ROLE_POLICIES.architect;
  const sfEnabled = harnessConfig?.features?.salesforce ?? true;
  const rawTools = [
    ...createScopedTools(adapter.workspaceRoot, []),
    ...(session?.devOrg && sfEnabled
      ? [
          createSfCliTool(adapter.workspaceRoot, archPolicy.allowedSfOperations, {
            defaultOrg: session.devOrg,
          }),
        ]
      : []),
  ].filter((t) => isToolAllowed(t.name, archPolicy.allowedTools));
  return wrapToolsWithTelemetry(adapter, 'architect', rawTools);
}

/**
 * Invokes the Solution Architect to produce an updated, conflict-free `SwarmPlan`
 * resolving structural architecture / file-scope / dependency blockers for affected WorkPackages
 * while preserving unaffected completed packages.
 */
export async function replanAffectedWorkPackages(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  currentPlan: SwarmPlan,
  blocked: DeveloperHandover[],
  architectAnalysis?: string
): Promise<SwarmPlan | undefined> {
  const { adapter, rolePrompts, harnessConfig } = ctx;
  const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot).catch(() => ({
    packagePrefixes: ['force-app/'],
  }));
  const planSchema = createSwarmPlanSchema(sfdxInfo.packagePrefixes);
  const planSchemaJson = toCompactPromptSchemaJson(planSchema);

  const archTools = buildArchitectBlockerTools(ctx);

  const blockedIds = new Set(blocked.map((b) => b.packageId));
  const blockerSummary = blocked
    .map((h) => {
      const details = h.blockers
        .map(
          (b) =>
            `  - [${b.id}] (${b.category}) ${b.question}${b.blockingFiles.length ? ` | Blocking files: ${b.blockingFiles.join(', ')}` : ''}${b.suggestedResolution ? ` | Suggested: ${b.suggestedResolution}` : ''}`
        )
        .join('\n');
      return `Package ${h.packageId}: ${h.summary}\n${details}`;
    })
    .join('\n\n');

  try {
    const replanned = await generateValidatedJson(
      adapter,
      [
        { role: 'system', content: rolePrompts.architect },
        {
          role: 'user',
          content: [
            'DYNAMIC ARCHITECTURE RE-PLAN REQUIRED:',
            'One or more Developer packages hit structural architecture, file-scope, or dependency blockers.',
            `Update the SwarmPlan JSON so affected packages (${Array.from(blockedIds).join(', ')}) have accurate allowedFiles, dependsOn, and instructions without any file ownership conflicts or dependency cycles.`,
            'Preserve unaffected already-completed packages unless their allowedFiles must be adjusted to eliminate file conflicts.',
            `Respond EXCLUSIVELY with valid JSON matching SwarmPlan:\n${planSchemaJson}`,
            `APPROVED ARCHITECT BRIEF:\n${JSON.stringify(brief)}`,
            `CURRENT SWARM PLAN:\n${JSON.stringify(currentPlan)}`,
            `STRUCTURAL BLOCKERS TO RESOLVE:\n${blockerSummary}`,
            architectAnalysis ? `ARCHITECT ANALYSIS:\n${architectAnalysis}` : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      archTools,
      planSchema,
      'reasoning',
      'Solution Architect dynamically re-planning affected WorkPackages',
      Math.max(1, harnessConfig.retries.jsonSchemaAttempts ?? 2),
      {
        role: 'architect',
        escalationReason: 'structural_blocker_replan',
      }
    );
    return replanned;
  } catch {
    return undefined;
  }
}

/**
 * Routes Developer blockers first to the Solution Architect (for technical, architectural, and file-scope questions,
 * escalating business-rule questions and dynamically re-planning affected WorkPackages on structural blockers),
 * then asks the human to apply Architect answers/re-plan, provide custom guidance, continue, or stop.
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

  const archTools = buildArchitectBlockerTools(ctx);

  const rawArchitectResponse = await adapter.generateCompletion(
    [
      { role: 'system', content: rolePrompts.architect },
      {
        role: 'user',
        content: [
          'Developer packages reported blockers during implementation.',
          'Respond ONLY in concise, human-readable Markdown with bullet points (do NOT output raw JSON or a SwarmPlan JSON object).',
          'Answer all technical, dependency, architecture, file-scope, and implementation questions autonomously within the boundaries of the approved ArchitectBrief, Acceptance Criteria, and Design Decisions below.',
          'Do NOT escalate or ask the human user — make a concrete, spec-compliant architectural decision so the Developer can proceed immediately.',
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
  const structuralBlocker = isStructuralArchitectureBlocker(blocked, plan);
  // Auto-resolve only once per package for non-business-rule structured blockers; escalate to human if it repeats.
  const canAutoResolve = shouldAutoResolveBlockers(blocked, previousGuidance);

  if (canAutoResolve) {
    let updatedPlan: SwarmPlan | undefined;
    if (structuralBlocker) {
      adapter.reportProgress('Structural blocker detected — Solution Architect dynamically re-planning affected WorkPackages...');
      updatedPlan = await replanAffectedWorkPackages(ctx, brief, plan, blocked, architectResponse);
    }

    adapter.streamText(
      `\n#### Blocker Resolution (${updatedPlan ? 'Architect Dynamic Re-Plan Applied' : 'Auto-Resolved by Architect'})\n${architectResponse}\n`
    );
    const guidanceByPackage = new Map<string, string[]>();
    const effectiveGuidance = `Architect Blocker Resolution:\n${architectResponse}`;
    const targetPackageIds = updatedPlan
      ? updatedPlan.developerPackages
          .filter((np) => {
            const old = plan.developerPackages.find((op) => op.id === np.id);
            return (
              !old ||
              blocked.some((b) => b.packageId === np.id) ||
              JSON.stringify(old.allowedFiles) !== JSON.stringify(np.allowedFiles) ||
              old.instructions !== np.instructions
            );
          })
          .map((p) => p.id)
      : blocked.map((b) => b.packageId);

    for (const pkgId of targetPackageIds) {
      const prior = previousGuidance?.get(pkgId) ?? [];
      guidanceByPackage.set(pkgId, [...prior, effectiveGuidance]);
    }
    return {
      action: updatedPlan ? 'replan' : 'apply-architect',
      guidanceByPackage,
      architectResponse,
      autoResolved: true,
      ...(updatedPlan ? { updatedPlan } : {}),
    };
  }

  adapter.streamText(`\n#### Blocker Resolution (Architect Analysis)\n${architectResponse}\n`);

  const choices = structuralBlocker
    ? ['replan', 'apply', 'guidance', 'continue', 'stop']
    : ['apply', 'guidance', 'continue', 'stop'];
  const defaultChoice = structuralBlocker ? 'replan' : 'apply';
  const promptDesc = [
    architectResponse,
    '',
    '---',
    '**Choose how to proceed:**',
    ...(structuralBlocker ? ['- **replan** — Dynamically re-plan affected WorkPackages via Solution Architect'] : []),
    '- **apply** — Apply Architect answers',
    '- **guidance** — Provide custom guidance',
    '- **continue** — Proceed without changes',
    '- **stop** — Abort workflow',
  ].join('\n');

  const choice = await adapter.promptInput('Developer Blockers Detected', promptDesc, {
    defaultValue: defaultChoice,
    choices,
    allowCustom: true,
    requireHuman: true,
  });

  const normalized = choice.trim().toLowerCase();
  const guidanceByPackage = new Map<string, string[]>();

  if (normalized === 'stop' || normalized === 'cancel') {
    return { action: 'stop', guidanceByPackage, architectResponse };
  }

  if (normalized === 'continue') {
    return { action: 'continue', guidanceByPackage, architectResponse };
  }

  if (normalized === 'replan') {
    const updatedPlan = await replanAffectedWorkPackages(ctx, brief, plan, blocked, architectResponse);
    const effectiveGuidance = `Architect Blocker Resolution & Re-Plan:\n${architectResponse}`;
    const targetIds = updatedPlan
      ? updatedPlan.developerPackages.map((p) => p.id)
      : blocked.map((b) => b.packageId);
    for (const id of targetIds) {
      guidanceByPackage.set(id, [effectiveGuidance]);
    }
    return {
      action: updatedPlan ? 'replan' : 'apply-architect',
      guidanceByPackage,
      architectResponse,
      ...(updatedPlan ? { updatedPlan } : {}),
    };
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
