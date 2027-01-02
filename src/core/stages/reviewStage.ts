import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isToolAllowed, resolveEffectiveTier, resolveRolePolicy } from '../../config/agentPolicies';
import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { formatDesignDecisionsSection } from '../../config/schemas/designDecisions';
import { QualityToolConfig } from '../../config/schemas/qualityConfig';
import { ReviewVerdict, ReviewVerdictSchema } from '../../config/schemas/reviewVerdict';
import { SwarmPlan, TestPackage, WorkPackage } from '../../config/schemas/swarmPlan';
import { wrapToolsWithBudget } from '../../providers/llmDecorators';
import { createGitDiffTool, getChangedFilesBetweenBranches } from '../../tools/gitTools';
import { createLwcBrowserVerifyTool } from '../../tools/lwcBrowserVerifyTool';
import { createQualityToolsTool, runConfiguredQualityTool } from '../../tools/qualityTools';
import { createScopedTools } from '../../tools/scopedFileTools';
import { createSfCliTool } from '../../tools/sfCliTool';
import { analyzeApexAst } from '../../utils/apexAst';
import { toCompactPromptSchemaJson } from '../../utils/processRunner';
import { recordCheckpointFailures } from '../checkpointStore';
import { getRoleScopedFingerprint } from '../codebaseFingerprint';
import { buildLocalDependencyGraph } from '../dependencyGraph';
import {
  evaluateValidationQuarantine,
  parseQualityToolFindings,
  verifyFailuresOnBaseBranch,
} from '../gates/testImpactQuarantine';
import { SpecSession } from '../specStore';
import {
  buildSalesforceScopePromptInstruction,
  requiresUnitTests,
} from '../salesforceScope';
import { assertNotAborted, wrapToolsWithTelemetry } from '../telemetry';
import { BranchAndSyncResult } from './branchAndSyncStage';
import { DevTestCycleState, collectWorkedOnFiles, computeFilesContentHash, runDevTestValidationCycle } from './devTestStage';
import { PipelineContext, generateValidatedJson, persistSession } from './pipelineHelpers';

export interface OwningPackagesResult {
  developerPackages: WorkPackage[];
  testPackages: TestPackage[];
}

/**
 * Finds the developer and/or test packages that own a given file path.
 */
export function findOwningPackages(filePath: string, plan: SwarmPlan): OwningPackagesResult {
  const norm = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const matches = (allowed: string[]) =>
    allowed.some((f) => f === norm || f.endsWith(`/${norm}`) || norm.endsWith(`/${f}`));

  return {
    developerPackages: plan.developerPackages.filter((p) => matches(p.allowedFiles)),
    testPackages: plan.testPackages.filter((tp) => matches(tp.allowedFiles)),
  };
}

export function routeReviewIssuesToState(
  verdict: ReviewVerdict,
  plan: SwarmPlan,
  state: DevTestCycleState
): void {
  const devFeedback = new Map<string, string[]>();
  const testFeedback = new Map<string, string[]>();
  const devRerunSet = new Set<string>();
  const testRerunSet = new Set<string>();

  for (const issue of verdict.issues) {
    if (issue.severity === 'minor') continue;
    const msg = `[Reviewer ${issue.severity}] ${issue.filePath}: ${issue.description} — ${issue.recommendation}`;

    const owners = findOwningPackages(issue.filePath, plan);
    if (issue.ownerRole === 'developer') {
      const explicit = issue.packageId ? plan.developerPackages.find((p) => p.id === issue.packageId) : undefined;
      const viaTestTarget =
        owners.testPackages.length > 0
          ? plan.developerPackages.find((p) => owners.testPackages[0].targetDeveloperPackages.includes(p.id))
          : undefined;
      const target = explicit ?? owners.developerPackages[0] ?? viaTestTarget ?? plan.developerPackages[0];
      if (target) {
        devRerunSet.add(target.id);
        devFeedback.set(target.id, [...(devFeedback.get(target.id) ?? []), msg]);
      }
    } else {
      const explicit = issue.packageId ? plan.testPackages.find((p) => p.id === issue.packageId) : undefined;
      const viaDevTarget =
        owners.developerPackages.length > 0
          ? plan.testPackages.find((tp) =>
              owners.developerPackages.some((dp) => tp.targetDeveloperPackages.includes(dp.id))
            )
          : undefined;
      const target = explicit ?? owners.testPackages[0] ?? viaDevTarget ?? plan.testPackages[0];
      if (target) {
        const scopedNote =
          owners.developerPackages.length > 0 && owners.testPackages.length === 0
            ? `${msg} (Note: only edit your assigned test files; if production code must change, report it in defectsForDeveloper.)`
            : msg;
        testRerunSet.add(target.id);
        testFeedback.set(target.id, [...(testFeedback.get(target.id) ?? []), scopedNote]);
      }
    }
  }

  state.activeDevPackages = plan.developerPackages.filter((p) => devRerunSet.has(p.id));
  state.activeTestPackages = plan.testPackages.filter(
    (tp) => testRerunSet.has(tp.id) || tp.targetDeveloperPackages.some((d) => devRerunSet.has(d))
  );

  if (state.activeDevPackages.length === 0 && state.activeTestPackages.length === 0) {
    state.activeDevPackages = plan.developerPackages;
    state.activeTestPackages = plan.testPackages;
    const summaryMsg = `[Reviewer changes requested] ${verdict.summary}`;
    for (const dp of plan.developerPackages) {
      devFeedback.set(dp.id, [...(devFeedback.get(dp.id) ?? []), summaryMsg]);
    }
    for (const tp of plan.testPackages) {
      testFeedback.set(tp.id, [...(testFeedback.get(tp.id) ?? []), summaryMsg]);
    }
  }

  state.devFeedbackByPackage = devFeedback;
  state.testFeedbackByPackage = testFeedback;
}

async function runAutoQualityTools(
  ctx: PipelineContext,
  enabledQualityTools: QualityToolConfig[],
  allModifiedFiles: string[],
  featureBranch: string | undefined
): Promise<string> {
  const { adapter, session } = ctx;
  const autoTools = enabledQualityTools.filter((t) => t.autoRunBeforeReview);

  if (autoTools.length === 0) {
    return enabledQualityTools.length > 0
      ? `ENABLED QUALITY TOOLS (run via run_quality_tool): ${enabledQualityTools.map((t) => `${t.id} (${t.preset})`).join(', ')}`
      : '';
  }

  const reports: string[] = [];
  const summaries: NonNullable<SpecSession['qualityResults']> = [];
  adapter.reportProgress(`Running ${autoTools.length} configured code quality tool(s) in parallel...`);
  assertNotAborted(adapter);

  const results = await Promise.all(
    autoTools.map((qTool) =>
      runConfiguredQualityTool(adapter.workspaceRoot, qTool, {
        targetFiles: allModifiedFiles,
        branch: featureBranch,
        sandbox: ctx.harnessConfig.sandbox,
      })
    )
  );

  const quarantineCfg = ctx.harnessConfig.validation.quarantine;
  const canQuarantineQuality =
    quarantineCfg?.enabled && quarantineCfg.appliesTo.includes('quality_gate');
  let depGraph: Awaited<ReturnType<typeof buildLocalDependencyGraph>> | undefined;
  let diffFiles = allModifiedFiles;
  if (canQuarantineQuality && results.some((r) => r.status === 'findings')) {
    depGraph = await buildLocalDependencyGraph(adapter.workspaceRoot).catch(() => undefined);
    const gitChanged = session.baseBranch
      ? await getChangedFilesBetweenBranches(adapter.workspaceRoot, session.baseBranch).catch(() => [])
      : [];
    if (gitChanged.length > 0) {
      diffFiles = gitChanged;
    }
  }

  for (let i = 0; i < results.length; i++) {
    let result = results[i];
    const qTool = autoTools[i];

    if (canQuarantineQuality && result.status === 'findings') {
      const candidates = parseQualityToolFindings(result);
      const qRes = await evaluateValidationQuarantine({
        failures: candidates,
        changedFiles: diffFiles,
        depGraph,
        config: quarantineCfg,
        defaultCategory: 'quality_gate',
        verifyBaseBranch:
          quarantineCfg.verifyOnBaseBranch && session.baseBranch
            ? (candidatePaths) =>
                verifyFailuresOnBaseBranch({
                  repoRoot: adapter.workspaceRoot,
                  baseBranch: session.baseBranch!,
                  testClasses: candidatePaths,
                  runBaseTests: async (wtPath, paths) => {
                    const baseRun = await runConfiguredQualityTool(wtPath, qTool, {
                      targetFiles: paths,
                      branch: session.baseBranch,
                      sandbox: ctx.harnessConfig.sandbox,
                    });
                    return parseQualityToolFindings(baseRun)
                      .flatMap((f) => [
                        f.filePath,
                        f.ruleOrCode && f.filePath ? `${f.ruleOrCode}@${f.filePath}` : undefined,
                      ])
                      .filter((s): s is string => Boolean(s));
                  },
                })
            : undefined,
      });

      if (qRes.quarantined.length > 0) {
        const existingMap = new Map(
          (session.quarantinedFailures ?? []).map((q) => [q.identifier ?? q.testName, q])
        );
        for (const q of qRes.quarantined) {
          existingMap.set(q.identifier, q);
        }
        session.quarantinedFailures = Array.from(existingMap.values());
        adapter.streamText(
          `  - Quarantined ${qRes.quarantined.length} pre-existing \`${result.toolId}\` finding(s).\n`
        );
        if (qRes.blocking.length === 0) {
          result = {
            ...result,
            status: 'passed',
            summary: `${result.summary} (${qRes.quarantined.length} pre-existing finding(s) quarantined)`,
          };
        }
      }
    }

    summaries.push({
      id: result.toolId,
      name: result.name,
      preset: result.preset,
      status: result.status,
      summary: result.summary,
      details: result.details,
    });
    adapter.streamText(
      `- Quality Tool **${result.name}** (\`${result.preset}\`): ${result.status.toUpperCase()} — ${result.summary}\n`
    );
    const MAX_REPORT_DETAILS_CHARS = 2_000;
    const compactDetails =
      result.details.length > MAX_REPORT_DETAILS_CHARS
        ? `${result.details.slice(0, MAX_REPORT_DETAILS_CHARS)}\n... [truncated; call run_quality_tool for full details]`
        : result.details;
    reports.push(
      `### ${result.name} (${result.toolId} / ${result.preset}) -> ${result.status.toUpperCase()}\nSummary: ${result.summary}\nDetails:\n${compactDetails}`
    );
  }

  session.qualityResults = summaries;
  await persistSession(adapter, session);
  return `AUTOMATED CODE QUALITY TOOL REPORTS:\n${reports.join('\n\n')}`;
}

function normalizeReviewPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\/+/, '');
}

const FILE_IO_CONCURRENCY = 16;

async function mapInBatches<T, R>(
  items: readonly T[],
  batchSize: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    const batchResults = await Promise.all(batch.map(fn));
    results.push(...batchResults);
  }
  return results;
}

/**
 * Fast (<5ms) built-in Apex AST static scan for Reviewer:
 * surfaces SOQL/DML in loops, dynamic SOQL injection, missing CRUD/FLS on entry-point classes,
 * assertion-less @IsTest classes, hardcoded 15/18-char Salesforce IDs, and missing sharing declarations
 * even when external PMD/SonarQube/Code Analyzer tools are not configured.
 */
export async function runBuiltInSalesforceStaticScan(
  workspaceRoot: string,
  modifiedFiles: string[]
): Promise<string[]> {
  const apexFiles = modifiedFiles
    .map(normalizeReviewPath)
    .filter((norm) => /\.(cls|trigger)$/i.test(norm));

  const perFileFindings = await mapInBatches(apexFiles, FILE_IO_CONCURRENCY, async (norm) => {
    let source: string;
    try {
      source = await fs.readFile(path.resolve(workspaceRoot, norm), 'utf-8');
    } catch {
      return [] as string[];
    }
    const fileFindings: string[] = [];
    const ast = analyzeApexAst(source);
    if (ast.soqlInLoopLines.length > 0) {
      fileFindings.push(`- [GOVERNOR RISK] ${norm}: SOQL query inside loop on line(s) ${ast.soqlInLoopLines.join(', ')}.`);
    }
    if (ast.dmlInLoopLines.length > 0) {
      fileFindings.push(`- [GOVERNOR RISK] ${norm}: DML statement inside loop on line(s) ${ast.dmlInLoopLines.join(', ')}.`);
    }
    if (ast.dynamicSoqlInjectionLines.length > 0) {
      fileFindings.push(
        `- [SECURITY] ${norm}: Potential SOQL injection in dynamic Database.query/getQueryLocator concatenation on line(s) ${ast.dynamicSoqlInjectionLines.join(', ')} (use bind variables, Database.queryWithBinds, or String.escapeSingleQuotes).`
      );
    }
    if (norm.endsWith('.cls') && ast.missingCrudFlsOnEntryPoint) {
      fileFindings.push(
        `- [SECURITY] ${norm}: @AuraEnabled/@RestResource entry-point class executes SOQL/DML without CRUD/FLS enforcement (add WITH USER_MODE, WITH SECURITY_ENFORCED, Security.stripInaccessible, or AccessLevel.USER_MODE).`
      );
    }
    if (norm.endsWith('.cls') && ast.isAssertionLessTestClass) {
      fileFindings.push(
        `- [TEST QUALITY] ${norm}: @IsTest class contains test method(s) with zero Assert.* or System.assert* calls (add meaningful assertions instead of coverage-only execution).`
      );
    }
    if (!ast.isTestClass && ast.hardcodedIdLines.length > 0) {
      fileFindings.push(`- [PORTABILITY] ${norm}: Hardcoded Salesforce ID literal on line(s) ${ast.hardcodedIdLines.join(', ')} (use Custom Metadata, Custom Labels, or DeveloperName queries).`);
    }
    if (norm.endsWith('.cls') && !ast.isTestClass) {
      for (const cls of ast.classes.filter((c) => c.isTopLevel && c.kind === 'class' && c.sharing === 'none')) {
        fileFindings.push(`- [SECURITY] ${norm}:${cls.line}: Top-level class "${cls.name}" omits sharing declaration (add with sharing, without sharing, or inherited sharing).`);
      }
    }
    return fileFindings;
  });

  return perFileFindings.flat();
}

export async function computePerFileHashes(
  workspaceRoot: string,
  relFiles: string[]
): Promise<Map<string, string>> {
  const entries = await mapInBatches(relFiles, FILE_IO_CONCURRENCY, async (rel) => {
    const norm = normalizeReviewPath(rel);
    try {
      const buf = await fs.readFile(path.resolve(workspaceRoot, norm));
      return [norm, crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)] as const;
    } catch {
      return [norm, '<missing>'] as const;
    }
  });
  return new Map(entries);
}

/**
 * Anti-goalpost-moving guard for Reviewer Round 2+:
 * Prevents the Reviewer from blocking on brand-new critical/major issues in files
 * that were already reviewed in the prior round and have not been modified since.
 */
export function enforceNoGoalpostMoving(
  verdict: ReviewVerdict,
  options: {
    reviewCycle: number;
    previousVerdict?: ReviewVerdict;
    changedSinceLastRound: Set<string>;
    qualityFindingFiles?: Set<string>;
  }
): { verdict: ReviewVerdict; downgradedCount: number } {
  if (options.reviewCycle <= 1 || !options.previousVerdict) {
    return { verdict, downgradedCount: 0 };
  }

  const priorBlockingFiles = new Set(
    options.previousVerdict.issues
      .filter((i) => i.severity !== 'minor')
      .map((i) => normalizeReviewPath(i.filePath))
  );
  const changedNorm = new Set(Array.from(options.changedSinceLastRound).map(normalizeReviewPath));
  const qualityNorm = new Set(Array.from(options.qualityFindingFiles ?? []).map(normalizeReviewPath));

  let downgradedCount = 0;
  const updatedIssues = verdict.issues.map((issue) => {
    if (issue.severity === 'minor') {
      return issue;
    }
    const normPath = normalizeReviewPath(issue.filePath);
    const isModifiedOrPriorOrQuality =
      changedNorm.has(normPath) || priorBlockingFiles.has(normPath) || qualityNorm.has(normPath);
    if (isModifiedOrPriorOrQuality) {
      return issue;
    }
    downgradedCount++;
    return {
      ...issue,
      severity: 'minor' as const,
      description: `${issue.description} [Downgraded: file unchanged since prior review round]`,
    };
  });

  if (downgradedCount === 0) {
    return { verdict, downgradedCount: 0 };
  }

  const hasRemainingBlocking = updatedIssues.some((i) => i.severity === 'critical' || i.severity === 'major');
  return {
    downgradedCount,
    verdict: {
      ...verdict,
      issues: updatedIssues,
      approved: hasRemainingBlocking ? false : true,
    },
  };
}

/**
 * Executes the Critical Code Review round loop, including automated quality tools,
 * repair routing back to Developer/Tester, and the human override gate.
 */
export async function runReviewerRoundLoop(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  plan: SwarmPlan,
  state: DevTestCycleState,
  branchInfo: BranchAndSyncResult,
  allModifiedFiles: string[]
): Promise<ReviewVerdict> {
  const { adapter, session, rolePrompts, harnessConfig } = ctx;
  const effectiveFlowId =
    session.flowMode === 'sdd' && harnessConfig.autonomy?.mode === 'spec-to-pr'
      ? 'factory-sdd'
      : (session.flowMode ?? 'sdd');
  const revPolicy = resolveRolePolicy('reviewer', harnessConfig, effectiveFlowId);
  const sfEnabled = harnessConfig.features?.salesforce ?? true;
  const devOrg = branchInfo.devOrg ?? adapter.devOrg ?? session.devOrg;
  const enabledQualityTools = harnessConfig.reviewer.qualityTools.filter((t) => t.enabled);
  const reviewJsonSchema = toCompactPromptSchemaJson(ReviewVerdictSchema);
  const retryLimits = harnessConfig.retries;

  const qualityTargetFiles = [...allModifiedFiles];
  const revTools = wrapToolsWithTelemetry(
    adapter,
    'reviewer',
    wrapToolsWithBudget(
      [
        ...createScopedTools(adapter.workspaceRoot, []),
        createGitDiffTool(adapter.workspaceRoot, branchInfo.baseBranch),
        createLwcBrowserVerifyTool(adapter.workspaceRoot, {
          targetOrg: branchInfo.devOrg,
          sandbox: ctx.harnessConfig.sandbox,
        }),
        ...(enabledQualityTools.length > 0
          ? [
              createQualityToolsTool(adapter.workspaceRoot, enabledQualityTools, {
                targetFiles: qualityTargetFiles,
                branch: branchInfo.featureBranch,
                sandbox: ctx.harnessConfig.sandbox,
              }),
            ]
          : []),
        ...(isToolAllowed('sf_cli', revPolicy.allowedTools) &&
        devOrg &&
        sfEnabled &&
        revPolicy.allowedSfOperations.length > 0
          ? [createSfCliTool(adapter.workspaceRoot, revPolicy.allowedSfOperations, { defaultOrg: devOrg })]
          : []),
        ...(adapter.getExternalTools?.() ?? []),
      ].filter((t) => isToolAllowed(t.name, revPolicy.allowedTools)),
      { maxToolCalls: harnessConfig.budgets.maxToolCallsPerAgent }
    )
  );

  let cachedQualityKey: string | undefined;
  let cachedQualitySection: string | undefined;
  let previousVerdict: ReviewVerdict | undefined;
  let previousFileHashes: Map<string, string> | undefined;
  let currentModifiedFiles = allModifiedFiles;

  // Keep reviewerSystemPrompt static across review rounds to preserve KV-cache prefix stability.
  const initialScopeMode = session.salesforceScope ?? (requiresUnitTests(allModifiedFiles) ? 'apex' : 'declarative');
  const reviewerFingerprint = getRoleScopedFingerprint(
    adapter.workspaceRoot,
    'reviewer',
    ctx.projectFingerprint,
    [brief.featureTitle, ...brief.affectedDomains, ...allModifiedFiles]
  );
  const reviewerSystemPrompt = [
    rolePrompts.reviewer,
    reviewerFingerprint,
    buildSalesforceScopePromptInstruction(initialScopeMode),
    revPolicy.extraInstructions ? `## Flow-Specific Policy Instructions\n${revPolicy.extraInstructions}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  for (let reviewCycle = 1; reviewCycle <= retryLimits.reviewRounds; reviewCycle++) {
    assertNotAborted(adapter);
    const currentFileHashes = await computePerFileHashes(adapter.workspaceRoot, currentModifiedFiles);
    const filesChangedSinceLastRound = new Set<string>();
    if (previousFileHashes) {
      for (const [file, hash] of currentFileHashes.entries()) {
        if (previousFileHashes.get(file) !== hash) {
          filesChangedSinceLastRound.add(file);
        }
      }
    }

    const contentHash = await computeFilesContentHash(adapter.workspaceRoot, currentModifiedFiles);
    const qualityKey = `${branchInfo.featureBranch ?? ''}::${contentHash}::${currentModifiedFiles.slice().sort().join('|')}`;
    const qualitySection =
      cachedQualityKey === qualityKey && cachedQualitySection !== undefined
        ? cachedQualitySection
        : await runAutoQualityTools(ctx, enabledQualityTools, currentModifiedFiles, branchInfo.featureBranch);
    cachedQualityKey = qualityKey;
    cachedQualitySection = qualitySection;

    const builtInScanFindings =
      (ctx.harnessConfig.features?.salesforce ?? true)
        ? await runBuiltInSalesforceStaticScan(adapter.workspaceRoot, currentModifiedFiles)
        : [];
    const builtInScanSection =
      builtInScanFindings.length > 0
        ? `BUILT-IN APEX AST STATIC FINDINGS:\n${builtInScanFindings.slice(0, 30).join('\n')}`
        : '';

    const designSection = formatDesignDecisionsSection(
      brief.designDecisions,
      plan.designDecisions,
      [...(brief.openQuestions ?? []), ...(plan.openQuestions ?? [])]
    );
    const handoverWarningSection =
      state.handoverWarnings.length > 0
        ? `HANDOVER VERIFICATION WARNINGS:\n${state.handoverWarnings.map((w) => `- ${w}`).join('\n')}`
        : '';
    const priorIssuesSection =
      previousVerdict && previousVerdict.issues.length > 0
        ? [
            `PRIOR REVIEW ROUND (${reviewCycle - 1}) FINDINGS — VERIFICATION ONLY (ANTI-GOALPOST-MOVING RULE):`,
            ...previousVerdict.issues
              .filter((i) => i.severity !== 'minor')
              .map((i) => `- [${i.severity.toUpperCase()}] ${i.filePath}: ${i.description}`),
            filesChangedSinceLastRound.size > 0
              ? `FILES MODIFIED SINCE ROUND ${reviewCycle - 1}: ${Array.from(filesChangedSinceLastRound).join(', ')}`
              : `FILES MODIFIED SINCE ROUND ${reviewCycle - 1}: (none)`,
            'STRICT RULE: In Round 2+, ONLY verify that the findings above are resolved and check for regressions in the files modified since the last round. Do NOT raise new critical/major issues on unchanged code that you already reviewed in Round 1.',
          ].join('\n')
        : '';

    const testsRequiredForReview = requiresUnitTests(currentModifiedFiles);
    const testStepStatusNote = !testsRequiredForReview
      ? `DECLARATIVE-ONLY CHANGE (testStepStatus=${session.testStepStatus ?? 'skipped'}): No Apex classes or triggers were modified. Do NOT request Apex unit tests or code coverage; focus strictly on metadata validity, security/FLS, and acceptance criteria.`
      : '';

    const rawVerdict = await generateValidatedJson(
      adapter,
      [
        { role: 'system', content: reviewerSystemPrompt },
        {
          role: 'user',
          content: [
            `Review BOTH Developer and Tester changes for feature: ${brief.featureTitle}`,
            `ACCEPTANCE CRITERIA:\n${brief.acceptanceCriteria.map((c) => `- ${c}`).join('\n')}`,
            designSection,
            `DETECTED CODEBASE MOCKING PATTERN: ${plan.detectedMockingPattern}`,
            `MODIFIED / CREATED FILES:\n${currentModifiedFiles.map((f) => `- ${f}`).join('\n')}`,
            'Use git_diff (or read_project_file with startLine/endLine for specific sections) and run_quality_tool (if configured) to inspect changes without duplicating full-file reads.',
            `Respond EXCLUSIVELY with valid JSON matching ReviewVerdict:\n${reviewJsonSchema}`,
            testStepStatusNote,
            qualitySection,
            handoverWarningSection,
            builtInScanSection,
            priorIssuesSection,
            reviewCycle === 1 && ctx.resumeFailureContext
              ? `PREVIOUS RUN FAILURE CONTEXT (address this root cause on resume):\n${ctx.resumeFailureContext}`
              : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
      ],
      revTools,
      ReviewVerdictSchema,
      resolveEffectiveTier('reviewer', { complexity: plan.complexity, cycle: reviewCycle }),
      `Critical Code Reviewer auditing implementation & tests (round ${reviewCycle}/${retryLimits.reviewRounds})`,
      retryLimits.jsonSchemaAttempts,
      {
        role: 'reviewer',
        attemptNumber: reviewCycle,
        complexity: plan.complexity,
        fileCount: currentModifiedFiles.length,
        flowMode: 'sdd',
        ...(reviewCycle > 1
          ? { escalationReason: 'review_round_retry', previousAttemptFailed: true }
          : {}),
      }
    );

    const { verdict, downgradedCount } = enforceNoGoalpostMoving(rawVerdict, {
      reviewCycle,
      previousVerdict,
      changedSinceLastRound: filesChangedSinceLastRound,
    });
    if (downgradedCount > 0) {
      adapter.streamText(
        `\n> **Anti-Goalpost Guard:** Downgraded ${downgradedCount} new blocking issue(s) on unchanged files from Round ${reviewCycle - 1} to \`minor\` to prevent a review loop.\n`
      );
    }

    session.reviewVerdict = verdict;
    await persistSession(adapter, session);

    adapter.streamText(
      [
        `\n### 5. Critical Code Review (${verdict.approved ? 'APPROVED' : 'CHANGES REQUESTED'})\n`,
        `**Summary:** ${verdict.summary}\n`,
        `**Simplicity:** ${verdict.simplicityAssessment}\n`,
        `**Security & Bulkification:** ${verdict.securityAndBulkificationAssessment}\n`,
        `**Tests & Mocking:** ${verdict.testAndMockingAssessment}\n`,
      ].join('')
    );

    if (verdict.issues.length > 0) {
      adapter.streamText(
        `**Issues:**\n${verdict.issues
          .map(
            (i) =>
              `- [${i.severity.toUpperCase()} / ${i.ownerRole}] \`${i.filePath}\`: ${i.description} (Fix: ${i.recommendation})`
          )
          .join('\n')}\n`
      );
    }

    if (verdict.approved) {
      return verdict;
    }
    await recordCheckpointFailures(
      adapter.workspaceRoot,
      session.id,
      verdict.issues.length > 0
        ? verdict.issues.map((issue) => ({
            source: 'review_gate' as const,
            code: `REVIEW_${issue.severity.toUpperCase()}_${issue.ownerRole.toUpperCase()}`,
            message: `${issue.description} (Fix: ${issue.recommendation})`,
            files: [issue.filePath],
          }))
        : [
            {
              source: 'review_gate' as const,
              code: 'REVIEW_CHANGES_REQUESTED',
              message: verdict.summary,
              files: allModifiedFiles,
            },
          ]
    ).catch(() => {});
    previousVerdict = verdict;
    previousFileHashes = currentFileHashes;

    if (reviewCycle === retryLimits.reviewRounds) {
      const gateChoice = await adapter.promptInput(
        'Reviewer Did Not Approve — Override Gate',
        `Critical Code Reviewer requested changes after ${reviewCycle} round(s):\n${verdict.summary}\n\nChoose: "revise" (send back to Developer/Tester), "override" (override with justification), or "stop" (abort pipeline).`,
        {
          defaultValue: 'revise',
          choices: ['revise', 'override', 'stop'],
          allowCustom: true,
          requireHuman: true,
        }
      );
      const normalized = gateChoice.trim().toLowerCase();
      if (normalized === 'override') {
        const reason = await adapter.promptInput(
          'Override Justification',
          'Provide a justification for overriding the Reviewer findings (saved in spec and PR):',
          { requireHuman: true, defaultValue: 'Human override without additional details' }
        );
        session.reviewOverride = {
          reason: reason.trim() || 'Human override without additional details',
          overriddenAt: new Date().toISOString(),
          overriddenIssuesCount: verdict.issues.length,
        };
        await persistSession(adapter, session);
        adapter.streamText(`\n**Reviewer Override Applied:** ${session.reviewOverride.reason}\n`);
        return { ...verdict, approved: true };
      }
      if (normalized === 'stop' || normalized === 'cancel') {
        throw new Error(`Critical Code Reviewer did not approve changes after ${retryLimits.reviewRounds} review rounds.`);
      }
    }

    routeReviewIssuesToState(verdict, plan, state);
    await runDevTestValidationCycle(ctx, brief, plan, state, retryLimits.reviewRepairCycles);
    currentModifiedFiles = collectWorkedOnFiles(plan, state.createdFiles, state.developerWorkedFilesByPackage);
    qualityTargetFiles.splice(0, qualityTargetFiles.length, ...currentModifiedFiles);
  }

  throw new Error('Critical Code Reviewer loop exited without a verdict.');
}
