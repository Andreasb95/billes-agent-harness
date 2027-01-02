import { z } from 'zod';
import { ROLE_POLICIES, isToolAllowed, resolveEffectiveTier } from '../../config/agentPolicies';
import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { DeveloperBlocker, DeveloperHandover } from '../../config/schemas/developerHandover';
import { SwarmPlan, WorkPackageSchema, createSwarmPlanSchema } from '../../config/schemas/swarmPlan';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool } from '../../tools/sfCliTool';
import { extractJsonString } from '../../utils/jsonExtractor';
import { toCompactPromptSchemaJson } from '../../utils/processRunner';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';
import { assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';
import { PipelineContext, generateValidatedJson } from './pipelineHelpers';

const CombinedBlockerDecisionSchema = z.object({
  resolutionMarkdown: z.string().min(1),
  updatedDeveloperPackages: z.array(WorkPackageSchema).optional(),
});

export interface BlockerResolutionOutcome {
  action: 'apply-architect' | 'replan' | 'guidance' | 'continue' | 'stop';
  guidanceByPackage: Map<string, string[]>;
  architectResponse?: string;
  autoResolved?: boolean;
  updatedPlan?: SwarmPlan;
}

const VALIDATION_ERROR_BLOCKER_REGEX =
  /\b(validat(?:e|ion|ing)|compil(?:e|ation|ing)|deploy\s+validate|sf_cli|dependent\s+class\s+is\s+invalid|does\s+not\s+compile|failed\s+to\s+compile|unrelated\s+(?:class|test|org|component|error)|pre-existing\s+(?:broken|error|failure|class)|org\s+(?:compile|validation))\b/i;

function collectPlanSpecMatchers(plan: SwarmPlan): { normFiles: Set<string>; stems: Set<string> } {
  const normFiles = new Set<string>();
  const stems = new Set<string>();
  const allPlanFiles = [
    ...plan.developerPackages.flatMap((p) => p.allowedFiles),
    ...plan.testPackages.flatMap((tp) => tp.allowedFiles),
  ];
  for (const raw of allPlanFiles) {
    const clean = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!clean) continue;
    normFiles.add(clean.toLowerCase());
    const noMeta = clean.replace(/-meta\.xml$/i, '');
    const base = noMeta.split('/').pop() ?? '';
    const stem = base.replace(/\.[a-z0-9]+$/i, '');
    if (stem) stems.add(stem.toLowerCase());
  }
  return { normFiles, stems };
}

function isFileInsidePlanScope(
  rawPath: string,
  matchers: { normFiles: Set<string>; stems: Set<string> }
): boolean {
  const clean = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim().toLowerCase();
  if (!clean) return false;
  if (matchers.normFiles.has(clean)) return true;
  for (const owned of matchers.normFiles) {
    if (owned.endsWith(`/${clean}`) || clean.endsWith(`/${owned}`)) {
      return true;
    }
  }
  const noMeta = clean.replace(/-meta\.xml$/i, '');
  const base = noMeta.split('/').pop() ?? '';
  const stem = base.replace(/\.[a-z0-9]+$/i, '');
  return Boolean(stem && matchers.stems.has(stem));
}

/**
 * Returns true when a DeveloperBlocker is complaining solely about org validation/compilation
 * failures in pre-existing classes/files OUTSIDE the current `SwarmPlan` spec scope.
 */
export function isUnrelatedValidationBlocker(blocker: DeveloperBlocker, plan: SwarmPlan): boolean {
  if (blocker.category === 'business-rule') {
    return false;
  }
  const text = `${blocker.question} ${blocker.suggestedResolution ?? ''}`;
  if (!VALIDATION_ERROR_BLOCKER_REGEX.test(text)) {
    return false;
  }
  const matchers = collectPlanSpecMatchers(plan);
  if (blocker.blockingFiles.length > 0) {
    return blocker.blockingFiles.every((bf) => !isFileInsidePlanScope(bf, matchers));
  }
  return /\b(unrelated|pre-existing|outside\s+(?:allowedFiles|scope|package|spec))\b/i.test(text);
}

/**
 * Deterministically ensures a dynamic Solution Architect re-plan never drops or descopes
 * planned production deliverables/WorkPackages from `currentPlan` (preventing e.g. 8 planned
 * classes from being cut down to 2 because of unrelated org validation errors).
 */
export function preserveSpecDeliverablesOnReplan(
  currentPlan: SwarmPlan,
  replanned: SwarmPlan
): { plan: SwarmPlan; restoredPackages: string[]; restoredFiles: string[] } {
  const nextPlan: SwarmPlan = structuredClone(replanned);
  const claimedFiles = new Set<string>(
    [
      ...nextPlan.developerPackages.flatMap((p) => p.allowedFiles),
      ...nextPlan.testPackages.flatMap((tp) => tp.allowedFiles),
    ].map((f) => f.replace(/\\/g, '/').toLowerCase())
  );

  const restoredPackages: string[] = [];
  const restoredFiles: string[] = [];

  for (const origPkg of currentPlan.developerPackages) {
    const matchingNewPkg = nextPlan.developerPackages.find((np) => np.id === origPkg.id);
    const unclaimedOrigFiles = origPkg.allowedFiles.filter(
      (f) => !claimedFiles.has(f.replace(/\\/g, '/').toLowerCase())
    );
    if (unclaimedOrigFiles.length === 0) {
      continue;
    }

    if (!matchingNewPkg) {
      const validDeps = origPkg.dependsOn.filter(
        (depId) =>
          nextPlan.developerPackages.some((np) => np.id === depId) ||
          currentPlan.developerPackages.some((cp) => cp.id === depId)
      );
      nextPlan.developerPackages.push({
        ...structuredClone(origPkg),
        allowedFiles: unclaimedOrigFiles,
        dependsOn: validDeps,
      });
      restoredPackages.push(origPkg.id);
      for (const f of unclaimedOrigFiles) {
        claimedFiles.add(f.replace(/\\/g, '/').toLowerCase());
        restoredFiles.push(f);
      }
    } else {
      for (const f of unclaimedOrigFiles) {
        matchingNewPkg.allowedFiles.push(f);
        claimedFiles.add(f.replace(/\\/g, '/').toLowerCase());
        restoredFiles.push(f);
      }
    }
  }

  return { plan: nextPlan, restoredPackages, restoredFiles };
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
      if (plan && isUnrelatedValidationBlocker(b, plan)) {
        continue;
      }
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
          const isCodeOrMeta =
            /\.(cls|trigger|js|html|css|xml)$/i.test(norm) || norm.includes('/main/default/');
          return isCodeOrMeta && !allowedSet.has(norm);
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

  const compactBrief = {
    featureTitle: brief.featureTitle,
    businessSummary: brief.businessSummary,
    affectedDomains: brief.affectedDomains,
    functionalRequirements: brief.functionalRequirements,
    acceptanceCriteria: brief.acceptanceCriteria,
    ...(brief.designDecisions?.length ? { designDecisions: brief.designDecisions } : {}),
  };
  const compactPlan = {
    complexity: currentPlan.complexity,
    architectureSummary: currentPlan.architectureSummary,
    suggestedBranchName: currentPlan.suggestedBranchName,
    detectedMockingPattern: currentPlan.detectedMockingPattern,
    developerPackages: currentPlan.developerPackages,
    testPackages: currentPlan.testPackages,
  };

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
            'CRITICAL SCOPE INVARIANT: NEVER drop, remove, defer, or descope ANY planned deliverables, classes, triggers, flows, LWCs, or metadata files from the SwarmPlan (for example, NEVER reduce 8 planned classes down to 2) to work around org validation errors or external dependencies. Keep 100% of the approved ArchitectBrief scope in developerPackages.',
            'Preserve unaffected already-completed packages unless their allowedFiles must be adjusted to eliminate file conflicts.',
            `Respond EXCLUSIVELY with valid JSON matching SwarmPlan:\n${planSchemaJson}`,
            `APPROVED ARCHITECT BRIEF:\n${JSON.stringify(compactBrief)}`,
            `CURRENT SWARM PLAN:\n${JSON.stringify(compactPlan)}`,
            `STRUCTURAL BLOCKERS TO RESOLVE:\n${blockerSummary}`,
            architectAnalysis ? `ARCHITECT ANALYSIS:\n${architectAnalysis}` : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      archTools,
      planSchema,
      resolveEffectiveTier('architect', { complexity: currentPlan.complexity }),
      'Solution Architect dynamically re-planning affected WorkPackages',
      Math.max(1, harnessConfig.retries.jsonSchemaAttempts ?? 2),
      {
        role: 'architect',
        escalationReason: 'structural_blocker_replan',
      }
    );
    const preserved = preserveSpecDeliverablesOnReplan(currentPlan, replanned);
    if (preserved.restoredFiles.length > 0) {
      adapter.streamText(
        `\n> **Scope Preservation Guardrail:** Restored ${preserved.restoredFiles.length} planned deliverable file(s) (${preserved.restoredPackages.length} package(s)) that Architect attempted to drop during dynamic re-plan.\n`
      );
    }
    return preserved.plan;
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
  const { adapter, rolePrompts, harnessConfig } = ctx;
  const ignoreUnrelated = harnessConfig?.validation?.ignoreUnrelatedValidationErrors ?? true;
  const rawBlocked = handovers.filter((h) => h.status === 'blocked' || h.blockers.length > 0);
  if (rawBlocked.length === 0) {
    return { action: 'continue', guidanceByPackage: new Map() };
  }

  const autoUnblockGuidance = new Map<string, string[]>();
  const blocked: DeveloperHandover[] = [];

  if (ignoreUnrelated) {
    for (const h of rawBlocked) {
      const remainingBlockers = (h.blockers ?? []).filter((b) => !isUnrelatedValidationBlocker(b, plan));
      const hadUnrelatedBlockers = (h.blockers?.length ?? 0) > 0 && remainingBlockers.length < h.blockers.length;

      if (hadUnrelatedBlockers && remainingBlockers.length === 0) {
        if (h.filesWritten.length > 0 || h.status === 'completed') {
          adapter.streamText(
            `\n> **Unrelated Org Validation Blocker Ignored (\`${h.packageId}\`):** Continuing with all planned packages intact despite validation error(s) outside the spec.\n`
          );
        } else if ((previousGuidance?.get(h.packageId)?.length ?? 0) === 0) {
          adapter.streamText(
            `\n> **Unrelated Org Validation Blocker Intercepted (\`${h.packageId}\`):** Instructing Developer to complete all assigned files without dropping scope.\n`
          );
          autoUnblockGuidance.set(h.packageId, [
            'UNRELATED ORG VALIDATION ERROR IGNORED: Compilation/validation failures in pre-existing org classes outside your WorkPackage allowedFiles must NEVER block implementation or reduce scope. Implement ALL assigned files in your WorkPackage completely, skip sf_cli validate if unrelated org classes fail, and return status="completed".',
          ]);
        } else {
          blocked.push(h);
        }
        continue;
      }

      if (hadUnrelatedBlockers) {
        blocked.push({ ...h, blockers: remainingBlockers });
      } else {
        blocked.push(h);
      }
    }

    if (blocked.length === 0) {
      return {
        action: autoUnblockGuidance.size > 0 ? 'guidance' : 'continue',
        guidanceByPackage: autoUnblockGuidance,
        autoResolved: true,
      };
    }
  } else {
    blocked.push(...rawBlocked);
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
  const structuralBlocker = isStructuralArchitectureBlocker(blocked, plan);
  const archTier = resolveEffectiveTier('architect', { complexity: plan.complexity });

  const combinedGuidanceInstruction = structuralBlocker
    ? [
        'One or more blockers are STRUCTURAL (architecture, file-scope, or dependency).',
        'To resolve this in a SINGLE step without a second Architect call, you MAY respond with a compact JSON object:',
        '{ "resolutionMarkdown": "<concise markdown guidance>", "updatedDeveloperPackages": [ /* ONLY modified or newly added WorkPackage objects */ ] }',
        'Alternatively, if no WorkPackage fields/files need changing, respond concisely in Markdown.',
      ].join('\n')
    : 'Respond ONLY in concise, human-readable Markdown with bullet points (do NOT output raw JSON or a SwarmPlan JSON object).';

  const rawArchitectResponse = await adapter.generateCompletion(
    [
      { role: 'system', content: rolePrompts.architect },
      {
        role: 'user',
        content: [
          'Developer packages reported blockers during implementation.',
          combinedGuidanceInstruction,
          'Answer all technical, dependency, architecture, file-scope, and implementation questions autonomously within the boundaries of the approved ArchitectBrief, Acceptance Criteria, and Design Decisions below.',
          'CRITICAL RULE: NEVER reduce, defer, or drop planned classes, packages, or deliverables (e.g., NEVER proceed with only a subset of classes) because of unrelated org validation/compile errors outside the spec. Unrelated org validation errors are bypassed automatically by the harness — instruct Developers to implement 100% of their planned files.',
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
    archTier,
    { role: 'architect', complexity: plan.complexity }
  );

  let inlineCombinedPlan: SwarmPlan | undefined;
  let architectResponse: string;
  try {
    const parsedCandidate = CombinedBlockerDecisionSchema.safeParse(
      JSON.parse(extractJsonString(rawArchitectResponse))
    );
    if (parsedCandidate.success) {
      architectResponse = parsedCandidate.data.resolutionMarkdown;
      if (parsedCandidate.data.updatedDeveloperPackages?.length) {
        const mergedPlan = structuredClone(plan);
        for (const updatedPkg of parsedCandidate.data.updatedDeveloperPackages) {
          const idx = mergedPlan.developerPackages.findIndex((p) => p.id === updatedPkg.id);
          if (idx >= 0) {
            mergedPlan.developerPackages[idx] = updatedPkg;
          } else {
            mergedPlan.developerPackages.push(updatedPkg);
          }
        }
        const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot).catch(() => ({
          packagePrefixes: ['force-app/'],
        }));
        const validated = createSwarmPlanSchema(sfdxInfo.packagePrefixes).safeParse(mergedPlan);
        if (validated.success) {
          const preserved = preserveSpecDeliverablesOnReplan(plan, validated.data);
          inlineCombinedPlan = preserved.plan;
        }
      }
    } else {
      architectResponse = formatArchitectBlockerResponse(rawArchitectResponse);
    }
  } catch {
    architectResponse = formatArchitectBlockerResponse(rawArchitectResponse);
  }

  // Auto-resolve only once per package for non-business-rule structured blockers; escalate to human if it repeats.
  const canAutoResolve = shouldAutoResolveBlockers(blocked, previousGuidance);

  if (canAutoResolve) {
    let updatedPlan: SwarmPlan | undefined = inlineCombinedPlan;
    if (structuralBlocker && !updatedPlan) {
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
    for (const [pkgId, msgs] of autoUnblockGuidance.entries()) {
      guidanceByPackage.set(pkgId, [...(guidanceByPackage.get(pkgId) ?? []), ...msgs]);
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

  const architectDeclinedReplan =
    /\bno\s+workpackage\s+changes\s+(?:are\s+)?needed\b|\bkeep\s+all\s+planned\s+files\b/i.test(
      architectResponse
    );
  const choices = structuralBlocker
    ? ['replan', 'apply', 'guidance', 'continue', 'stop']
    : ['apply', 'guidance', 'continue', 'stop'];
  const defaultChoice = structuralBlocker && !architectDeclinedReplan ? 'replan' : 'apply';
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

  const isFactoryHeadless = Boolean(adapter.isHeadless);
  const choice = await adapter.promptInput('Developer Blockers Detected', promptDesc, {
    defaultValue: defaultChoice,
    choices,
    allowCustom: true,
    requireHuman: !isFactoryHeadless,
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
