import { ROLE_POLICIES, isToolAllowed, resolveEffectiveTier } from '../config/agentPolicies';
import { ArchitectBrief } from '../config/schemas/architectBrief';
import { SwarmPlan, TestPackage, WorkPackage } from '../config/schemas/swarmPlan';
import { TesterReport, TesterReportSchema } from '../config/schemas/testerReport';
import { createScopedTools, SharedSandboxWriteGuard } from '../tools/scopedFileTools';
import { createSfCliTool } from '../tools/sfCliTool';
import { extractJsonString } from '../utils/jsonExtractor';
import { toSchemaJson } from '../utils/processRunner';
import { ChatMessage, IdeHostAdapter } from './hostAdapter';
import { loadRoleReferences } from './referenceLoader';
import { assertNotAborted, wrapToolsWithTelemetry } from './telemetry';

export interface DeveloperSwarmOptions {
  devOrg?: string;
  retrievedFiles: Set<string>;
  createdFiles?: Set<string>;
  workedFilesByPackage?: Map<string, Set<string>>;
  priorSummaries?: Map<string, string>;
  feedbackByPackage?: Map<string, string[]>;
  maxConcurrency?: number;
  cycle?: number;
  maxJsonAttempts?: number;
}

export interface TesterSwarmOptions {
  devOrg?: string;
  retrievedFiles: Set<string>;
  createdFiles?: Set<string>;
  developerWorkedFilesByPackage?: Map<string, Set<string>>;
  developerSummaries: Map<string, string>;
  feedbackByPackage?: Map<string, string[]>;
  maxConcurrency?: number;
  cycle?: number;
  maxJsonAttempts?: number;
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
  const policy = ROLE_POLICIES.developer;
  const roleReferences = await loadRoleReferences(adapter.workspaceRoot, policy.references);

  const sandboxGuard: SharedSandboxWriteGuard = {
    requireRetrieveBeforeModify: Boolean(options.devOrg),
    retrievedFiles: options.retrievedFiles,
  };

  const cycle = options.cycle ?? 1;
  for (const pkg of activePackages) {
    adapter.onPackageStatus?.({
      packageId: pkg.id,
      kind: 'developer',
      title: pkg.title,
      specialty: pkg.specialty,
      status: 'pending',
      cycle,
    });
  }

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

      const task = (async () => {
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

        const upstream =
          pkg.dependsOn.length > 0
            ? '\n### Completed Upstream Dependencies\n' +
              pkg.dependsOn
                .map((id) => `- ${id}: ${completedSummaries.get(id) ?? '(completed in earlier phase)'}`)
                .join('\n')
            : '';

        const feedbackList = options.feedbackByPackage?.get(pkg.id);
        const feedbackSection =
          feedbackList && feedbackList.length > 0
            ? '\n### FAILURES / REVIEW FEEDBACK TO FIX\n' + feedbackList.map((f) => `- ${f}`).join('\n')
            : '';

        const suggestedSkills = Array.from(
          new Set([
            ...policy.requiredSkills,
            ...SPECIALTY_DEFAULT_SKILLS[pkg.specialty],
            ...pkg.requiredSkills,
          ])
        );

        const orgContext = options.devOrg
          ? `Shared Development Sandbox Org: ${options.devOrg} (MANDATORY: retrieve existing files via sf_cli before modifying them; use validate for dry-run checks).`
          : 'Offline Workspace Mode (no org connected; skip sf_cli org calls).';

        const otherPackageFiles = [
          ...plan.developerPackages.filter((p) => p.id !== pkg.id).flatMap((p) => p.allowedFiles),
          ...plan.testPackages.flatMap((tp) => tp.allowedFiles),
        ];

        const devWorkedFiles = options.workedFilesByPackage?.get(pkg.id) ?? new Set<string>();
        for (const f of pkg.allowedFiles) {
          devWorkedFiles.add(f);
        }
        options.workedFilesByPackage?.set(pkg.id, devWorkedFiles);

        const allTools = [
          ...createScopedTools(adapter.workspaceRoot, pkg.allowedFiles, sandboxGuard, {
            allowCreateUnderPrefixes: ['force-app/'],
            reservedFiles: otherPackageFiles,
            createdFiles: options.createdFiles,
            writtenFiles: devWorkedFiles,
          }),
          ...(options.devOrg
            ? [
                createSfCliTool(adapter.workspaceRoot, policy.allowedSfOperations, {
                  defaultOrg: options.devOrg,
                  retrievedFiles: options.retrievedFiles,
                  allowedValidateFiles: devWorkedFiles,
                }),
              ]
            : []),
          ...(adapter.getExternalTools?.() ?? []),
        ].filter((t) => isToolAllowed(t.name, policy.allowedTools));

        const devSystemPrompt = [
          developerRoleMd,
          roleReferences,
          `Load these skills first via load_skill: ${suggestedSkills.join(', ')}`,
        ]
          .filter(Boolean)
          .join('\n\n');

        const messages: ChatMessage[] = [
          {
            role: 'system',
            content: devSystemPrompt,
          },
          {
            role: 'user',
            content: [
              `FEATURE: ${brief.featureTitle}`,
              `ACCEPTANCE CRITERIA:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
              `ARCHITECTURE SUMMARY: ${plan.architectureSummary}`,
              `CODEBASE MOCKING PATTERN (keep code testable for this): ${plan.detectedMockingPattern}`,
              orgContext,
              upstream,
              feedbackSection,
              `\nWORK PACKAGE (${pkg.id} / ${pkg.specialty}): ${pkg.title}`,
              `INSTRUCTIONS:\n${pkg.instructions}`,
              `ALLOWED FILES:\n${pkg.allowedFiles.map((f) => `- ${f}`).join('\n')}`,
              plan.existingFilesToRetrieve.length > 0
                ? `PRE-EXISTING FILES FLAGGED FOR SHARED SANDBOX RETRIEVAL:\n${plan.existingFilesToRetrieve.join(', ')}`
                : '',
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
        ];

        const trackedTools = wrapToolsWithTelemetry(adapter, 'developer', allTools, pkg.id);
        const effectiveTier = resolveEffectiveTier('developer', {
          complexity: plan.complexity,
          specialty: pkg.specialty,
          hasRetryFeedback: Boolean(feedbackList && feedbackList.length > 0),
          cycle,
        });
        try {
          const summary = await adapter.generateCompletion(messages, trackedTools, effectiveTier, {
            role: 'developer',
            packageId: pkg.id,
          });
          completedSummaries.set(pkg.id, summary);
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
      })().finally(() => running.delete(task));

      running.add(task);
    }

    if (running.size > 0) {
      await Promise.race(running);
    }
  }

  return completedSummaries;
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
  const policy = ROLE_POLICIES.tester;
  const roleReferences = await loadRoleReferences(adapter.workspaceRoot, policy.references);
  const testerReportJsonSchema = JSON.stringify(toSchemaJson(TesterReportSchema), null, 2);

  const sandboxGuard: SharedSandboxWriteGuard = {
    requireRetrieveBeforeModify: Boolean(options.devOrg),
    retrievedFiles: options.retrievedFiles,
  };

  const cycle = options.cycle ?? 1;
  for (const testPkg of testPackages) {
    adapter.onPackageStatus?.({
      packageId: testPkg.id,
      kind: 'tester',
      title: testPkg.title,
      specialty: 'apex-test',
      status: 'pending',
      cycle,
    });
  }

  while (queue.length > 0 || running.size > 0) {
    assertNotAborted(adapter);
    while (queue.length > 0 && running.size < maxConcurrency) {
      const testPkg = queue.shift()!;

      const task = (async () => {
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

        const handoverSections = testPkg.targetDeveloperPackages.map((devId) => {
          const devPkg = plan.developerPackages.find((p) => p.id === devId);
          const summary = options.developerSummaries.get(devId) ?? '(No summary provided)';
          const files = devPkg ? devPkg.allowedFiles.join(', ') : 'unknown';
          return `### Developer Package: ${devId}\nFiles: ${files}\nHandover:\n${summary}`;
        });

        const feedbackList = options.feedbackByPackage?.get(testPkg.id);
        const feedbackSection =
          feedbackList && feedbackList.length > 0
            ? '\n### PRIOR TEST / REVIEW FAILURES TO ADDRESS\n' + feedbackList.map((f) => `- ${f}`).join('\n')
            : '';

        const orgContext = options.devOrg
          ? `Connected Sandbox Org: ${options.devOrg} (Use sf_cli validate_with_tests / run_apex_tests to verify implementation & tests).`
          : 'Offline Workspace Mode (no org connected; set cliValidationExecuted=false and write complete Apex tests).';

        const otherPackageFiles = [
          ...plan.developerPackages.flatMap((p) => p.allowedFiles),
          ...plan.testPackages.filter((tp) => tp.id !== testPkg.id).flatMap((tp) => tp.allowedFiles),
        ];

        const targetDevFiles = testPkg.targetDeveloperPackages.flatMap((devId) => {
          const tracked = options.developerWorkedFilesByPackage?.get(devId);
          if (tracked && tracked.size > 0) return Array.from(tracked);
          const devPkg = plan.developerPackages.find((p) => p.id === devId);
          return devPkg ? devPkg.allowedFiles : [];
        });
        const testerWorkedFiles = new Set<string>([...testPkg.allowedFiles, ...targetDevFiles]);

        const allTools = [
          ...createScopedTools(adapter.workspaceRoot, testPkg.allowedFiles, sandboxGuard, {
            allowCreateUnderPrefixes: ['force-app/'],
            reservedFiles: otherPackageFiles,
            createdFiles: options.createdFiles,
            writtenFiles: testerWorkedFiles,
          }),
          ...(options.devOrg
            ? [
                createSfCliTool(adapter.workspaceRoot, policy.allowedSfOperations, {
                  defaultOrg: options.devOrg,
                  retrievedFiles: options.retrievedFiles,
                  allowedValidateFiles: testerWorkedFiles,
                }),
              ]
            : []),
          ...(adapter.getExternalTools?.() ?? []),
        ].filter((t) => isToolAllowed(t.name, policy.allowedTools));

        const testerSystemPrompt = [
          testerRoleMd,
          roleReferences,
          `Load required skills first via load_skill: ${policy.requiredSkills.join(', ')}`,
        ]
          .filter(Boolean)
          .join('\n\n');

        const messages: ChatMessage[] = [
          {
            role: 'system',
            content: testerSystemPrompt,
          },
          {
            role: 'user',
            content: [
              '=== AUTHORITATIVE SPECIFICATION (FROM BUSINESS DEVELOPER — SOLE SOURCE OF TRUTH) ===',
              `FEATURE: ${brief.featureTitle}`,
              `ACCEPTANCE CRITERIA:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
              `FUNCTIONAL REQUIREMENTS:\n${brief.functionalRequirements.map((r) => `- ${r}`).join('\n')}`,
              brief.edgeCases.length > 0
                ? `EDGE CASES:\n${brief.edgeCases.map((e) => `- ${e}`).join('\n')}`
                : '',
              `ARCHITECTURE SUMMARY: ${plan.architectureSummary}`,
              `DETECTED CODEBASE MOCKING PATTERN (MUST FOLLOW): ${plan.detectedMockingPattern}`,
              orgContext,
              '=== TECHNICAL IMPLEMENTATION HANDOVER (FROM DEVELOPER — ORIENTATION ONLY, NOT REQUIREMENTS) ===',
              handoverSections.join('\n\n'),
              feedbackSection,
              `\nTEST PACKAGE (${testPkg.id}): ${testPkg.title}`,
              `TEST CLASSES: ${testPkg.testClassNames.join(', ')}`,
              `INSTRUCTIONS:\n${testPkg.instructions}`,
              `ALLOWED FILES:\n${testPkg.allowedFiles.map((f) => `- ${f}`).join('\n')}`,
              `Respond EXCLUSIVELY with valid JSON matching this TesterReport schema (with packageId="${testPkg.id}"):\n${testerReportJsonSchema}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
          },
        ];

        const trackedTools = wrapToolsWithTelemetry(adapter, 'tester', allTools, testPkg.id);
        const effectiveTier = resolveEffectiveTier('tester', {
          complexity: plan.complexity,
          hasRetryFeedback: Boolean(feedbackList && feedbackList.length > 0),
          cycle,
        });
        const maxJsonAttempts = Math.max(1, options.maxJsonAttempts ?? 3);
        let parsedReport: TesterReport | null = null;
        for (let attempt = 1; attempt <= maxJsonAttempts; attempt++) {
          assertNotAborted(adapter);
          const raw = await adapter.generateCompletion(messages, trackedTools, effectiveTier, {
            role: 'tester',
            packageId: testPkg.id,
          });
          messages.push({ role: 'assistant', content: raw });
          try {
            const candidate = JSON.parse(extractJsonString(raw));
            const res = TesterReportSchema.safeParse(candidate);
            if (res.success) {
              parsedReport = res.data;
              break;
            }
            const errMsg = res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
            messages.push({
              role: 'user',
              content: `Fix these JSON schema errors and respond ONLY with valid JSON:\n${errMsg}`,
            });
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Invalid JSON';
            messages.push({
              role: 'user',
              content: `Invalid JSON (${msg}). Return ONLY raw JSON matching TesterReport.`,
            });
          }
        }

        if (!parsedReport) {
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

        reports.push(parsedReport);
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
      })().finally(() => running.delete(task));

      running.add(task);
    }

    if (running.size > 0) {
      await Promise.race(running);
    }
  }

  return reports;
}
