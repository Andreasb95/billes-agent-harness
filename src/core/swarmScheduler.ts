import { ROLE_POLICIES, isToolAllowed, resolveEffectiveTier } from '../config/agentPolicies';
import { ArchitectBrief } from '../config/schemas/architectBrief';
import { formatDesignDecisionsSection } from '../config/schemas/designDecisions';
import {
  DeveloperHandover,
  DeveloperHandoverSchema,
  verifyDeveloperHandover,
} from '../config/schemas/developerHandover';
import { CopilotSandboxConfig, OrgEnvironmentMode } from '../config/schemas/qualityConfig';
import { SwarmPlan, TestPackage, WorkPackage } from '../config/schemas/swarmPlan';
import { TesterReport, TesterReportSchema } from '../config/schemas/testerReport';
import { wrapToolsWithBudget } from '../providers/llmDecorators';
import { createLwcJestTool } from '../tools/lwcJestTool';
import { createScopedTools, SharedSandboxWriteGuard } from '../tools/scopedFileTools';
import { createSfCliTool } from '../tools/sfCliTool';
import { toCompactPromptSchemaJson } from '../utils/processRunner';
import { loadSfdxProjectInfo } from '../utils/sfdxProject';
import { IdeHostAdapter, ToolDefinition } from './hostAdapter';
import { createLoadReferenceTool, loadRoleReferences } from './referenceLoader';
import { discoverSkills, indexRoleSkills } from './skillLoader';
import { generateValidatedJson } from './stages/pipelineHelpers';
import { assertNotAborted, wrapToolsWithTelemetry } from './telemetry';

export interface DeveloperSwarmOptions {
  devOrg?: string;
  retrievedFiles: Set<string>;
  createdFiles?: Set<string>;
  workedFilesByPackage?: Map<string, Set<string>>;
  priorSummaries?: Map<string, string>;
  feedbackByPackage?: Map<string, string[]>;
  handovers?: DeveloperHandover[];
  handoverWarnings?: string[];
  maxToolCallsPerAgent?: number;
  maxConcurrency?: number;
  cycle?: number;
  maxJsonAttempts?: number;
  projectFingerprint?: string;
  sandbox?: CopilotSandboxConfig;
  orgStrategy?: OrgEnvironmentMode;
}

export interface TesterSwarmOptions {
  devOrg?: string;
  retrievedFiles: Set<string>;
  createdFiles?: Set<string>;
  developerWorkedFilesByPackage?: Map<string, Set<string>>;
  developerSummaries: Map<string, string>;
  feedbackByPackage?: Map<string, string[]>;
  maxToolCallsPerAgent?: number;
  maxConcurrency?: number;
  cycle?: number;
  maxJsonAttempts?: number;
  projectFingerprint?: string;
  sandbox?: CopilotSandboxConfig;
  orgStrategy?: OrgEnvironmentMode;
}

const SPECIALTY_DEFAULT_SKILLS: Record<WorkPackage['specialty'], string[]> = {
  'apex-backend': ['platform-apex-generate'],
  'apex-trigger': ['triggers', 'platform-apex-generate'],
  'salesforce-flow': ['flows'],
  'lwc-frontend': ['experience-lwc-generate'],
  'metadata-config': [
    'platform-permission-set-generate',
    'platform-custom-field-generate',
    'platform-validation-rule-generate',
  ],
};

function emitInitialPackageStatuses(
  adapter: IdeHostAdapter,
  kind: 'developer' | 'tester',
  packages: Array<{ id: string; title: string; specialty?: string }>,
  cycle: number
): void {
  for (const pkg of packages) {
    adapter.onPackageStatus?.({
      packageId: pkg.id,
      kind,
      title: pkg.title,
      specialty: pkg.specialty ?? 'apex-test',
      status: 'pending',
      cycle,
    });
  }
}

async function buildPackageTools(params: {
  adapter: IdeHostAdapter;
  role: 'developer' | 'tester';
  packageId: string;
  allowedFiles: string[];
  reservedFiles: string[];
  writtenFiles: Set<string>;
  extraValidateFiles?: string[];
  defaultTestClasses?: string[];
  createdFiles?: Set<string>;
  devOrg?: string;
  retrievedFiles: Set<string>;
  packagePrefixes?: string[];
  maxToolCallsPerAgent?: number;
  sandbox?: CopilotSandboxConfig;
  orgStrategy?: OrgEnvironmentMode;
}): Promise<ToolDefinition[]> {
  const {
    adapter,
    role,
    packageId,
    allowedFiles,
    reservedFiles,
    writtenFiles,
    extraValidateFiles,
    createdFiles,
    devOrg,
    retrievedFiles,
    packagePrefixes,
    maxToolCallsPerAgent,
  } = params;
  const policy = ROLE_POLICIES[role];
  const sandboxGuard: SharedSandboxWriteGuard = {
    requireRetrieveBeforeModify: Boolean(devOrg) && (params.orgStrategy ?? 'shared-sandbox') === 'shared-sandbox',
    retrievedFiles,
  };

  const validateFiles = new Set<string>(writtenFiles);
  for (const f of extraValidateFiles ?? []) {
    validateFiles.add(f);
  }

  const loadedReferences = new Set<string>(policy.inlineReferences ?? []);
  const loadedSkills = new Set<string>();
  const availableFlowSkills =
    role === 'developer'
      ? (await discoverSkills(adapter.workspaceRoot).catch(() => []))
          .map((s) => s.name)
          .filter((name) => name === 'flows' || name === 'automation-flow-generate')
      : [];
  const flowWritePrerequisites =
    role === 'developer' && availableFlowSkills.length > 0
      ? {
          extensions: ['.flow-meta.xml'],
          requiredAnySkill: availableFlowSkills,
          loadedReferences,
          loadedSkills,
        }
      : undefined;

  const tools: ToolDefinition[] = [
    ...createScopedTools(adapter.workspaceRoot, allowedFiles, sandboxGuard, {
      allowCreateUnderPrefixes: packagePrefixes && packagePrefixes.length > 0 ? packagePrefixes : ['force-app/'],
      reservedFiles,
      createdFiles,
      writtenFiles,
      forbidTestClasses: role === 'developer',
      forbidDeprecatedTestPatterns: role === 'tester',
      writePrerequisites: flowWritePrerequisites,
    }),
    createLoadReferenceTool(adapter.workspaceRoot, policy.references, (refName) => loadedReferences.add(refName)),
  ];

  if (role === 'tester') {
    tools.push(createLwcJestTool(adapter.workspaceRoot, params.sandbox));
  }

  if (devOrg) {
    tools.push(
      createSfCliTool(adapter.workspaceRoot, policy.allowedSfOperations, {
        defaultOrg: devOrg,
        retrievedFiles,
        allowedValidateFiles: validateFiles,
        defaultTestClasses: params.defaultTestClasses,
      })
    );
  }

  tools.push(...(adapter.getExternalTools?.() ?? []));

  const permitted = tools.filter((t) => isToolAllowed(t.name, policy.allowedTools));
  const budgeted = wrapToolsWithBudget(permitted, { maxToolCalls: maxToolCallsPerAgent });
  return wrapToolsWithTelemetry(adapter, role, budgeted, packageId);
}

async function runSingleDeveloperPackage(params: {
  pkg: WorkPackage;
  brief: ArchitectBrief;
  plan: SwarmPlan;
  systemPrompt: string;
  adapter: IdeHostAdapter;
  options: DeveloperSwarmOptions;
  completedSummaries: Map<string, string>;
  packagePrefixes: string[];
  cycle: number;
}): Promise<void> {
  const { pkg, plan, systemPrompt, adapter, options, completedSummaries, packagePrefixes, cycle } = params;
  const policy = ROLE_POLICIES.developer;

  assertNotAborted(adapter);
  adapter.reportProgress(`[${pkg.specialty}] Developer starting: ${pkg.title} (${pkg.id})...`);
  adapter.onPackageStatus?.({
    packageId: pkg.id,
    kind: 'developer',
    title: pkg.title,
    specialty: pkg.specialty,
    status: 'running',
    cycle,
  });

  const devWorkedFiles = options.workedFilesByPackage?.get(pkg.id) ?? new Set<string>();
  for (const file of pkg.allowedFiles) {
    devWorkedFiles.add(file);
  }
  options.workedFilesByPackage?.set(pkg.id, devWorkedFiles);

  const otherPackageFiles = [
    ...plan.developerPackages.filter((p) => p.id !== pkg.id).flatMap((p) => p.allowedFiles),
    ...plan.testPackages.flatMap((tp) => tp.allowedFiles),
  ];

  const testerFilesForValidation = plan.testPackages.flatMap((tp) => tp.allowedFiles);
  const actualWrittenInInvocation = new Set<string>();
  const rawTools = await buildPackageTools({
    adapter,
    role: 'developer',
    packageId: pkg.id,
    allowedFiles: pkg.allowedFiles,
    reservedFiles: otherPackageFiles,
    writtenFiles: devWorkedFiles,
    extraValidateFiles: testerFilesForValidation,
    defaultTestClasses: plan.testPackages.flatMap((tp) => tp.testClassNames),
    createdFiles: options.createdFiles,
    devOrg: options.devOrg,
    retrievedFiles: options.retrievedFiles,
    packagePrefixes,
    maxToolCallsPerAgent: options.maxToolCallsPerAgent,
    sandbox: options.sandbox,
    orgStrategy: options.orgStrategy,
  });
  const trackedTools = rawTools.map((t) =>
    t.name === 'write_project_file' || t.name === 'edit_project_file'
      ? {
          ...t,
          execute: async (args: unknown) => {
            const res = await t.execute(args);
            if (res && typeof res === 'object' && 'filePath' in res) {
              actualWrittenInInvocation.add(String((res as { filePath: unknown }).filePath));
            }
            return res;
          },
        }
      : t
  );

  const suggestedSkills = Array.from(
    new Set([...policy.requiredSkills, ...SPECIALTY_DEFAULT_SKILLS[pkg.specialty], ...pkg.requiredSkills])
  );
  const feedbackList = options.feedbackByPackage?.get(pkg.id) ?? [];

  const upstreamSection =
    pkg.dependsOn.length > 0
      ? `### Completed Upstream Dependencies\n${pkg.dependsOn
          .map((id) => `- ${id}: ${completedSummaries.get(id) ?? '(completed in earlier phase)'}`)
          .join('\n')}`
      : '';

  const feedbackSection =
    feedbackList.length > 0
      ? `### FAILURES / REVIEW FEEDBACK TO FIX\n${feedbackList.map((f) => `- ${f}`).join('\n')}`
      : '';

  const hasSiblingMetadata = plan.developerPackages.some(
    (p) => p.id !== pkg.id && p.specialty === 'metadata-config'
  );
  const orgContext = options.devOrg
    ? `${options.orgStrategy === 'scratch-org' ? 'Scratch Org' : options.orgStrategy === 'individual-sandbox' ? 'Individual Sandbox' : 'Shared Development Sandbox Org'}: ${options.devOrg} (${options.orgStrategy === 'shared-sandbox' || !options.orgStrategy ? 'retrieve existing org files via sf_cli if not already present locally; ' : ''}always check local workspace files first — local metadata/Apex files not yet deployed to the org are valid targets, so do NOT block just because a field/class is local-only${hasSiblingMetadata ? '; note: sibling metadata-config packages may not be in the org yet until the combined validation gate runs' : ''}).`
    : 'Offline Workspace Mode (no org connected; skip sf_cli org calls).';

  const skillIndexSection = await indexRoleSkills(adapter.workspaceRoot, suggestedSkills, { role: 'developer' });
  const isRetry = feedbackList.length > 0 || cycle > 1;

  const userPrompt = (
    isRetry
      ? [
          `RETRY / FIX FOR WORK PACKAGE (${pkg.id} / ${pkg.specialty}): ${pkg.title}`,
          orgContext,
          feedbackSection,
          upstreamSection,
          `ORIGINAL PACKAGE INSTRUCTIONS (preserve all existing requirements while fixing the reported issues):\n${pkg.instructions}`,
          `ALLOWED FILES:\n${pkg.allowedFiles.map((f) => `- ${f}`).join('\n')}`,
          `TURN EFFICIENCY: Batch independent read_project_file / write_project_file calls in the SAME turn (parallel tool calls). Skip redundant load_skill calls when requirements are straightforward${pkg.specialty === 'metadata-config' ? ' (complete metadata-config packages in 2-4 turns max)' : ''}, and return your DeveloperHandover JSON immediately after writing.`,
          skillIndexSection,
          `Read the existing files on disk, apply the targeted fix, and respond EXCLUSIVELY with valid JSON matching DeveloperHandover (packageId="${pkg.id}").`,
        ]
      : [
          orgContext,
          upstreamSection,
          feedbackSection,
          skillIndexSection,
          `WORK PACKAGE (${pkg.id} / ${pkg.specialty}): ${pkg.title}`,
          `INSTRUCTIONS:\n${pkg.instructions}`,
          `ALLOWED FILES:\n${pkg.allowedFiles.map((f) => `- ${f}`).join('\n')}`,
          `TURN EFFICIENCY: Batch independent read_project_file / write_project_file calls in the SAME turn (parallel tool calls). Skip redundant load_skill calls when requirements are straightforward${pkg.specialty === 'metadata-config' ? ' (complete metadata-config packages in 2-4 turns max)' : ''}, and return your DeveloperHandover JSON immediately after writing.`,
          plan.existingFilesToRetrieve.length > 0
            ? `PRE-EXISTING FILES FLAGGED FOR SHARED SANDBOX RETRIEVAL:\n${plan.existingFilesToRetrieve.join(', ')}`
            : '',
          `When finished (or if blocked), respond EXCLUSIVELY with valid JSON matching DeveloperHandover (packageId="${pkg.id}").`,
        ]
  )
    .filter(Boolean)
    .join('\n\n');

  const effectiveTier = resolveEffectiveTier('developer', {
    complexity: plan.complexity,
    specialty: pkg.specialty,
    hasRetryFeedback: feedbackList.length > 0,
    cycle,
  });

  try {
    const handover = await generateValidatedJson(
      adapter,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      trackedTools,
      DeveloperHandoverSchema,
      effectiveTier,
      `Developer implementing ${pkg.title} (${pkg.id})`,
      Math.max(1, options.maxJsonAttempts ?? 3),
      { role: 'developer', packageId: pkg.id }
    );

    const verification = verifyDeveloperHandover(handover, actualWrittenInInvocation);
    options.handovers?.push(verification.handover);
    if (verification.warnings.length > 0) {
      options.handoverWarnings?.push(...verification.warnings);
      adapter.streamText(`\n> **Handover Warning (${pkg.id}):** ${verification.warnings.join(' ')}\n`);
    }

    const summaryLines = [verification.handover.summary];
    if (verification.handover.entryPoints.length > 0) {
      summaryLines.push(`Entry Points: ${verification.handover.entryPoints.join(', ')}`);
    }
    if (verification.handover.mockableCollaborators.length > 0) {
      summaryLines.push(`Mockable Collaborators: ${verification.handover.mockableCollaborators.join(', ')}`);
    }
    if (verification.handover.notesForTester) {
      summaryLines.push(`Notes for Tester: ${verification.handover.notesForTester}`);
    }
    completedSummaries.set(pkg.id, summaryLines.join('\n'));
    adapter.onPackageStatus?.({
      packageId: pkg.id,
      kind: 'developer',
      title: pkg.title,
      specialty: pkg.specialty,
      status: 'passed',
      cycle,
    });
    adapter.streamText(`- **Developer** finished **${pkg.title}** (\`${pkg.id}\`)\n`);
  } catch (err: unknown) {
    adapter.onPackageStatus?.({
      packageId: pkg.id,
      kind: 'developer',
      title: pkg.title,
      specialty: pkg.specialty,
      status: 'failed',
      cycle,
      errorSummary: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export async function runDeveloperSwarm(
  activePackages: WorkPackage[],
  brief: ArchitectBrief,
  plan: SwarmPlan,
  developerRoleMd: string,
  adapter: IdeHostAdapter,
  options: DeveloperSwarmOptions
): Promise<Map<string, string>> {
  const maxConcurrency = options.maxConcurrency ?? 3;
  const remaining = new Map(activePackages.map((p) => [p.id, p]));
  const completedSummaries = new Map<string, string>(options.priorSummaries ?? []);
  const running = new Set<Promise<void>>();
  const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
  const roleReferences = await loadRoleReferences(
    adapter.workspaceRoot,
    ROLE_POLICIES.developer.references,
    ROLE_POLICIES.developer.inlineReferences
  );
  const designSection = formatDesignDecisionsSection(
    brief.designDecisions,
    plan.designDecisions,
    [...(brief.openQuestions ?? []), ...(plan.openQuestions ?? [])]
  );
  const handoverSchemaJson = toCompactPromptSchemaJson(DeveloperHandoverSchema);
  const sharedDeveloperSystemPrompt = [
    developerRoleMd,
    roleReferences,
    options.projectFingerprint,
    `FEATURE: ${brief.featureTitle}`,
    `ACCEPTANCE CRITERIA:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
    `ARCHITECTURE SUMMARY: ${plan.architectureSummary}`,
    `CODEBASE MOCKING PATTERN (keep code testable for this): ${plan.detectedMockingPattern}`,
    designSection,
    `OUTPUT SCHEMA (DeveloperHandover):\n${handoverSchemaJson}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const cycle = options.cycle ?? 1;

  emitInitialPackageStatuses(adapter, 'developer', activePackages, cycle);

  while (remaining.size > 0 || running.size > 0) {
    assertNotAborted(adapter);
    const ready = Array.from(remaining.values()).filter((pkg) =>
      pkg.dependsOn.every((depId) => completedSummaries.has(depId) || !remaining.has(depId))
    );

    if (ready.length === 0 && running.size === 0) {
      const stuck = Array.from(remaining.keys()).join(', ');
      throw new Error(`Developer swarm deadlock: packages [${stuck}] have unresolved dependencies.`);
    }

    while (ready.length > 0 && running.size < maxConcurrency) {
      const pkg = ready.shift()!;
      remaining.delete(pkg.id);

      const task = runSingleDeveloperPackage({
        pkg,
        brief,
        plan,
        systemPrompt: sharedDeveloperSystemPrompt,
        adapter,
        options,
        completedSummaries,
        packagePrefixes: sfdxInfo.packagePrefixes,
        cycle,
      }).finally(() => running.delete(task));

      running.add(task);
    }

    if (running.size > 0) {
      await Promise.race(running);
    }
  }

  return completedSummaries;
}

async function runSingleTesterPackage(params: {
  testPkg: TestPackage;
  plan: SwarmPlan;
  systemPrompt: string;
  adapter: IdeHostAdapter;
  options: TesterSwarmOptions;
  packagePrefixes: string[];
  cycle: number;
}): Promise<TesterReport> {
  const { testPkg, plan, systemPrompt, adapter, options, packagePrefixes, cycle } = params;
  const policy = ROLE_POLICIES.tester;

  assertNotAborted(adapter);
  adapter.reportProgress(`[apex-test] Tester starting: ${testPkg.title} (${testPkg.id})...`);
  adapter.onPackageStatus?.({
    packageId: testPkg.id,
    kind: 'tester',
    title: testPkg.title,
    specialty: 'apex-test',
    status: 'running',
    cycle,
  });

  const targetDevFiles = testPkg.targetDeveloperPackages.flatMap((devId) => {
    const tracked = options.developerWorkedFilesByPackage?.get(devId);
    if (tracked && tracked.size > 0) {
      return Array.from(tracked);
    }
    const devPkg = plan.developerPackages.find((p) => p.id === devId);
    return devPkg ? devPkg.allowedFiles : [];
  });
  const testerWorkedFiles = new Set<string>([...testPkg.allowedFiles, ...targetDevFiles]);

  const otherPackageFiles = [
    ...plan.developerPackages.flatMap((p) => p.allowedFiles),
    ...plan.testPackages.filter((tp) => tp.id !== testPkg.id).flatMap((tp) => tp.allowedFiles),
  ];

  const trackedTools = await buildPackageTools({
    adapter,
    role: 'tester',
    packageId: testPkg.id,
    allowedFiles: testPkg.allowedFiles,
    reservedFiles: otherPackageFiles,
    writtenFiles: testerWorkedFiles,
    defaultTestClasses: testPkg.testClassNames,
    createdFiles: options.createdFiles,
    devOrg: options.devOrg,
    retrievedFiles: options.retrievedFiles,
    packagePrefixes,
    maxToolCallsPerAgent: options.maxToolCallsPerAgent,
    sandbox: options.sandbox,
    orgStrategy: options.orgStrategy,
  });

  const handoverSections = testPkg.targetDeveloperPackages.map((devId) => {
    const devPkg = plan.developerPackages.find((p) => p.id === devId);
    const summary = options.developerSummaries.get(devId) ?? '(No summary provided)';
    const files = devPkg ? devPkg.allowedFiles.join(', ') : 'unknown';
    return `### Developer Package: ${devId}\nFiles: ${files}\nHandover:\n${summary}`;
  });

  const feedbackList = options.feedbackByPackage?.get(testPkg.id) ?? [];
  const feedbackSection =
    feedbackList.length > 0
      ? `### PRIOR TEST / REVIEW FAILURES TO ADDRESS\n${feedbackList.map((f) => `- ${f}`).join('\n')}`
      : '';

  const orgContext = options.devOrg
    ? `Connected Sandbox Org: ${options.devOrg} (Always inspect local workspace files first. Local Apex/metadata files not yet on the org are valid test targets — write complete unit tests against them and use sf_cli validate_with_tests / run_apex_tests when applicable).`
    : 'Offline Workspace Mode (no org connected; set cliValidationExecuted=false and write complete Apex tests).';

  const testerSkills = Array.from(new Set([...policy.requiredSkills, ...policy.allowedOptionalSkills]));
  const skillIndexSection = await indexRoleSkills(adapter.workspaceRoot, testerSkills, { role: 'tester' });

  const isRetry = feedbackList.length > 0 || cycle > 1;
  const userPrompt = (
    isRetry
      ? [
          `RETRY / FIX FOR TEST PACKAGE (${testPkg.id}): ${testPkg.title}`,
          orgContext,
          feedbackSection,
          '=== TECHNICAL IMPLEMENTATION HANDOVER (FROM DEVELOPER — ORIENTATION ONLY, NOT REQUIREMENTS) ===',
          handoverSections.join('\n\n'),
          `TEST CLASSES: ${testPkg.testClassNames.join(', ')}`,
          `ORIGINAL TEST PACKAGE INSTRUCTIONS (preserve full AC coverage while fixing the issues):\n${testPkg.instructions}`,
          `ALLOWED FILES:\n${testPkg.allowedFiles.map((f) => `- ${f}`).join('\n')}`,
          `TURN EFFICIENCY: Batch independent read_project_file / write_project_file calls in the SAME turn (parallel tool calls). Avoid redundant load_skill calls when patterns are clear, and return your TesterReport JSON immediately once tests are written/verified.`,
          skillIndexSection,
          `Read existing test/production files, fix the issues, and respond EXCLUSIVELY with valid JSON matching TesterReport (packageId="${testPkg.id}").`,
        ]
      : [
          orgContext,
          '=== TECHNICAL IMPLEMENTATION HANDOVER (FROM DEVELOPER — ORIENTATION ONLY, NOT REQUIREMENTS) ===',
          handoverSections.join('\n\n'),
          feedbackSection,
          skillIndexSection,
          `TEST PACKAGE (${testPkg.id}): ${testPkg.title}`,
          `TEST CLASSES: ${testPkg.testClassNames.join(', ')}`,
          `INSTRUCTIONS:\n${testPkg.instructions}`,
          `ALLOWED FILES:\n${testPkg.allowedFiles.map((f) => `- ${f}`).join('\n')}`,
          `TURN EFFICIENCY: Batch independent read_project_file / write_project_file calls in the SAME turn (parallel tool calls). Avoid redundant load_skill calls when patterns are clear, and return your TesterReport JSON immediately once tests are written/verified.`,
          `Respond EXCLUSIVELY with valid JSON matching TesterReport (with packageId="${testPkg.id}").`,
        ]
  )
    .filter(Boolean)
    .join('\n\n');

  const effectiveTier = resolveEffectiveTier('tester', {
    complexity: plan.complexity,
    hasRetryFeedback: feedbackList.length > 0,
    cycle,
  });

  let parsedReport: TesterReport;
  try {
    parsedReport = await generateValidatedJson(
      adapter,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      trackedTools,
      TesterReportSchema,
      effectiveTier,
      `Tester verifying ${testPkg.title} (${testPkg.id})`,
      Math.max(1, options.maxJsonAttempts ?? 3),
      { role: 'tester', packageId: testPkg.id }
    );
  } catch {
    adapter.onPackageStatus?.({
      packageId: testPkg.id,
      kind: 'tester',
      title: testPkg.title,
      specialty: 'apex-test',
      status: 'failed',
      cycle,
      errorSummary: `Tester failed to produce valid TesterReport for "${testPkg.id}".`,
    });
    throw new Error(`Tester failed to produce a valid TesterReport for package "${testPkg.id}".`);
  }

  adapter.onPackageStatus?.({
    packageId: testPkg.id,
    kind: 'tester',
    title: testPkg.title,
    specialty: 'apex-test',
    status: parsedReport.passed ? 'passed' : 'failed',
    cycle,
    errorSummary: parsedReport.passed ? undefined : parsedReport.testsSummary,
  });
  const icon = parsedReport.passed ? 'PASSED' : 'FAILED';
  adapter.streamText(
    `- **Tester** [${icon}] **${testPkg.title}** (\`${testPkg.id}\`) — mocking: ${parsedReport.mockingPatternUsed}\n`
  );

  return parsedReport;
}

export async function runTesterSwarm(
  testPackages: TestPackage[],
  brief: ArchitectBrief,
  plan: SwarmPlan,
  testerRoleMd: string,
  adapter: IdeHostAdapter,
  options: TesterSwarmOptions
): Promise<TesterReport[]> {
  const maxConcurrency = options.maxConcurrency ?? 2;
  const queue = [...testPackages];
  const reports: TesterReport[] = [];
  const running = new Set<Promise<void>>();
  const sfdxInfo = await loadSfdxProjectInfo(adapter.workspaceRoot);
  const roleReferences = await loadRoleReferences(adapter.workspaceRoot, ROLE_POLICIES.tester.references);
  const testerReportJsonSchema = toCompactPromptSchemaJson(TesterReportSchema);
  const designSection = formatDesignDecisionsSection(
    brief.designDecisions,
    plan.designDecisions,
    [...(brief.openQuestions ?? []), ...(plan.openQuestions ?? [])]
  );
  const sharedTesterSystemPrompt = [
    testerRoleMd,
    roleReferences,
    options.projectFingerprint,
    '=== AUTHORITATIVE SPECIFICATION (FROM BUSINESS DEVELOPER — SOLE SOURCE OF TRUTH) ===',
    `FEATURE: ${brief.featureTitle}`,
    `ACCEPTANCE CRITERIA:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
    `FUNCTIONAL REQUIREMENTS:\n${brief.functionalRequirements.map((r) => `- ${r}`).join('\n')}`,
    brief.edgeCases.length > 0 ? `EDGE CASES:\n${brief.edgeCases.map((e) => `- ${e}`).join('\n')}` : '',
    `ARCHITECTURE SUMMARY: ${plan.architectureSummary}`,
    `DETECTED CODEBASE MOCKING PATTERN (MUST FOLLOW): ${plan.detectedMockingPattern}`,
    designSection,
    `OUTPUT SCHEMA (TesterReport):\n${testerReportJsonSchema}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const cycle = options.cycle ?? 1;

  emitInitialPackageStatuses(adapter, 'tester', testPackages, cycle);

  while (queue.length > 0 || running.size > 0) {
    assertNotAborted(adapter);
    while (queue.length > 0 && running.size < maxConcurrency) {
      const testPkg = queue.shift()!;
      const task = runSingleTesterPackage({
        testPkg,
        plan,
        systemPrompt: sharedTesterSystemPrompt,
        adapter,
        options,
        packagePrefixes: sfdxInfo.packagePrefixes,
        cycle,
      })
        .then((report) => {
          reports.push(report);
        })
        .finally(() => running.delete(task));

      running.add(task);
    }

    if (running.size > 0) {
      await Promise.race(running);
    }
  }

  return reports;
}
