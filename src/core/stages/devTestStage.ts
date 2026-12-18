import { ArchitectBrief } from '../../config/schemas/architectBrief';
import { DeveloperHandover } from '../../config/schemas/developerHandover';
import { SwarmPlan, TestPackage, WorkPackage } from '../../config/schemas/swarmPlan';
import { TesterDefect, TesterReport } from '../../config/schemas/testerReport';
import { commitBranchChanges } from '../../tools/gitTools';
import { routeFailuresToPackages } from '../gates/errorRouter';
import { runSalesforceValidationGate, ValidationGateResult } from '../gates/salesforceValidationGate';
import { runDeveloperSwarm, runTesterSwarm } from '../swarmScheduler';
import { assertNotAborted } from '../telemetry';
import { resolveDeveloperBlockers } from './blockerResolutionStage';
import { PipelineContext, persistSession } from './pipelineHelpers';

export interface DevTestCycleState {
  devOrg?: string;
  retrievedFiles: Set<string>;
  developerSummaries: Map<string, string>;
  developerHandovers: DeveloperHandover[];
  handoverWarnings: string[];
  createdFiles: Set<string>;
  developerWorkedFilesByPackage: Map<string, Set<string>>;
  activeDevPackages: WorkPackage[];
  activeTestPackages: TestPackage[];
  devFeedbackByPackage: Map<string, string[]>;
  testFeedbackByPackage: Map<string, string[]>;
  latestTesterReports: TesterReport[];
  latestValidationResult?: ValidationGateResult;
}

/**
 * Creates the initial mutable state shared across development, test, and review-repair cycles.
 */
export function createDevTestCycleState(
  plan: SwarmPlan,
  devOrg: string | undefined,
  retrievedFiles: Set<string>
): DevTestCycleState {
  return {
    devOrg,
    retrievedFiles,
    developerSummaries: new Map<string, string>(),
    developerHandovers: [],
    handoverWarnings: [],
    createdFiles: new Set<string>(),
    developerWorkedFilesByPackage: new Map<string, Set<string>>(),
    activeDevPackages: plan.developerPackages,
    activeTestPackages: plan.testPackages,
    devFeedbackByPackage: new Map<string, string[]>(),
    testFeedbackByPackage: new Map<string, string[]>(),
    latestTesterReports: [],
    latestValidationResult: undefined,
  };
}

/**
 * Returns the deduplicated list of files worked on by developer and tester packages.
 */
export function collectWorkedOnFiles(plan: SwarmPlan, createdFiles: Set<string>): string[] {
  return Array.from(
    new Set([
      ...plan.developerPackages.flatMap((p) => p.allowedFiles),
      ...plan.testPackages.flatMap((p) => p.allowedFiles),
      ...createdFiles,
    ])
  );
}

/**
 * Stage 4 & 5: Runs iterative Developer -> Compile Gate -> Tester -> Salesforce Validation cycles.
 */
export async function runDevTestValidationCycle(
  ctx: PipelineContext,
  brief: ArchitectBrief,
  plan: SwarmPlan,
  state: DevTestCycleState,
  maxCycles: number
): Promise<void> {
  const { adapter, session, rolePrompts, harnessConfig } = ctx;

  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    assertNotAborted(adapter);
    adapter.onCycleUpdate?.(cycle, maxCycles);
    adapter.streamText(`\n### 4. Development & Testing Cycle (${cycle}/${maxCycles})\n`);

    if (state.activeDevPackages.length > 0) {
      const roundHandovers: DeveloperHandover[] = [];
      const roundSummaries = await runDeveloperSwarm(
        state.activeDevPackages,
        brief,
        plan,
        rolePrompts.developer,
        adapter,
        {
          devOrg: state.devOrg,
          retrievedFiles: state.retrievedFiles,
          createdFiles: state.createdFiles,
          workedFilesByPackage: state.developerWorkedFilesByPackage,
          priorSummaries: state.developerSummaries,
          feedbackByPackage: state.devFeedbackByPackage,
          handovers: roundHandovers,
          handoverWarnings: state.handoverWarnings,
          maxToolCallsPerAgent: harnessConfig.budgets.maxToolCallsPerAgent,
          cycle,
        }
      );
      for (const [id, summary] of roundSummaries) {
        state.developerSummaries.set(id, summary);
      }
      if (roundHandovers.length > 0) {
        state.developerHandovers = roundHandovers;
        session.developerHandovers = roundHandovers;
        await persistSession(adapter, session);

        const blockerOutcome = await resolveDeveloperBlockers(ctx, brief, plan, roundHandovers);
        if (blockerOutcome.action === 'stop') {
          throw new Error('Pipeline stopped at Developer blocker resolution gate.');
        }
        if (blockerOutcome.guidanceByPackage.size > 0 && cycle < maxCycles) {
          state.activeDevPackages = plan.developerPackages.filter((p) =>
            blockerOutcome.guidanceByPackage.has(p.id)
          );
          state.devFeedbackByPackage = blockerOutcome.guidanceByPackage;
          continue;
        }
      }

      const devFiles = Array.from(
        new Set([...plan.developerPackages.flatMap((p) => p.allowedFiles), ...state.createdFiles])
      );
      const checkpoint = await commitBranchChanges(
        adapter.workspaceRoot,
        `chore(sf-sdd): developer checkpoint cycle ${cycle}`,
        devFiles
      );
      if (checkpoint.committed) {
        adapter.streamText(`- ${checkpoint.message}\n`);
      }
    }

    // Quick compile gate for developer files before Tester handover
    if (state.devOrg && state.activeDevPackages.length > 0) {
      adapter.reportProgress(`Compiling developer metadata against "${state.devOrg}"...`);
      const devSourceDirs = Array.from(
        new Set([...plan.developerPackages.flatMap((p) => p.allowedFiles), ...state.createdFiles])
      );
      const compileGate = await runSalesforceValidationGate(adapter.workspaceRoot, state.devOrg, {
        sourceDirs: devSourceDirs,
      });

      if (!compileGate.success) {
        const compileRepair = routeFailuresToPackages(
          plan.developerPackages,
          plan.testPackages,
          compileGate,
          [],
          state.developerWorkedFilesByPackage
        );
        if (compileRepair.developerPackagesToRerun.length > 0) {
          adapter.streamText(
            `\nCompile validation failed in ${compileRepair.brokenDeveloperPackages.size} developer package(s) — returning to Developer...\n`
          );
          state.activeDevPackages = compileRepair.developerPackagesToRerun;
          state.devFeedbackByPackage = compileRepair.brokenDeveloperPackages;
          continue;
        }
        if (
          !(adapter.skipTests || session.skipTests) &&
          plan.testPackages.length > 0 &&
          cycle < maxCycles
        ) {
          adapter.streamText(
            '\nUnmapped compile errors detected — routing to Tester for diagnosis before stopping...\n'
          );
          const diagMsg = `Unmapped compile error(s) — diagnose root cause and report defects:\n${compileGate.rawErrorSummary}`;
          const diagMap = new Map<string, string[]>();
          for (const tp of plan.testPackages) {
            diagMap.set(tp.id, [diagMsg]);
          }
          state.testFeedbackByPackage = diagMap;
          state.activeTestPackages = plan.testPackages;
        } else {
          throw new Error(`Salesforce compile gate failed with unmapped errors: ${compileGate.rawErrorSummary}`);
        }
      } else {
        adapter.streamText('Developer compile check passed.\n');
      }
    }

    const skipTests = Boolean(adapter.skipTests || session.skipTests);
    if (skipTests) {
      adapter.streamText('\n**skipTests enabled** — skipping Tester swarm and Apex test execution.\n');
      return;
    }

    // Handover to Tester Swarm
    if (state.activeTestPackages.length > 0) {
      state.latestTesterReports = await runTesterSwarm(
        state.activeTestPackages,
        brief,
        plan,
        rolePrompts.tester,
        adapter,
        {
          devOrg: state.devOrg,
          retrievedFiles: state.retrievedFiles,
          createdFiles: state.createdFiles,
          developerWorkedFilesByPackage: state.developerWorkedFilesByPackage,
          developerSummaries: state.developerSummaries,
          feedbackByPackage: state.testFeedbackByPackage,
          maxToolCallsPerAgent: harnessConfig.budgets.maxToolCallsPerAgent,
          cycle,
          maxJsonAttempts: harnessConfig.retries.jsonSchemaAttempts,
        }
      );
      session.testerReports = state.latestTesterReports;
      await persistSession(adapter, session);
    }

    // Collect Tester-reported defects for Developers
    const testerDefects: TesterDefect[] = state.latestTesterReports.flatMap((r) =>
      !r.passed || r.defectsForDeveloper.length > 0
        ? r.defectsForDeveloper.length > 0
          ? r.defectsForDeveloper
          : [{ filePath: r.testClassesCreatedOrUpdated[0] ?? 'force-app', reason: r.testsSummary }]
        : []
    );

    // Deterministic Salesforce Validation Gate with Apex Tests (scoped strictly to worked-on files)
    if (state.devOrg) {
      const allTestClasses = Array.from(new Set(plan.testPackages.flatMap((tp) => tp.testClassNames)));
      adapter.reportProgress(
        `Running deterministic Salesforce validation & Apex tests (${allTestClasses.join(', ')}) on "${state.devOrg}"...`
      );
      state.latestValidationResult = await runSalesforceValidationGate(adapter.workspaceRoot, state.devOrg, {
        sourceDirs: collectWorkedOnFiles(plan, state.createdFiles),
        testClasses: allTestClasses,
      });
    } else {
      state.latestValidationResult = undefined;
    }

    const validationFailed = Boolean(state.latestValidationResult && !state.latestValidationResult.success);
    if (!validationFailed && testerDefects.length === 0) {
      adapter.streamText('\n**Validation & Apex Tests Passed!**\n');
      return;
    }

    const repair = routeFailuresToPackages(
      plan.developerPackages,
      plan.testPackages,
      state.latestValidationResult,
      testerDefects,
      state.developerWorkedFilesByPackage
    );

    if (cycle === maxCycles) {
      const summaryMsgs = [
        ...Array.from(repair.brokenDeveloperPackages.values()).flat(),
        ...Array.from(repair.brokenTestPackages.values()).flat(),
        ...repair.unmappedErrors,
        state.latestValidationResult?.rawErrorSummary ?? '',
      ]
        .filter(Boolean)
        .join('\n- ');
      throw new Error(`Development & Test validation did not pass after ${maxCycles} cycles:\n- ${summaryMsgs}`);
    }

    if (repair.developerPackagesToRerun.length > 0) {
      adapter.streamText(
        `\nFailures detected — returning ${repair.developerPackagesToRerun.length} package(s) to Developer...\n`
      );
      state.activeDevPackages = repair.developerPackagesToRerun;
      state.activeTestPackages =
        repair.testPackagesToRerun.length > 0 ? repair.testPackagesToRerun : plan.testPackages;
      state.devFeedbackByPackage = repair.brokenDeveloperPackages;
      state.testFeedbackByPackage = repair.brokenTestPackages;
    } else if (repair.testPackagesToRerun.length > 0) {
      adapter.streamText(
        `\nTest-only failures detected — re-running ${repair.testPackagesToRerun.length} Tester package(s)...\n`
      );
      state.activeDevPackages = [];
      state.activeTestPackages = repair.testPackagesToRerun;
      state.devFeedbackByPackage = new Map();
      state.testFeedbackByPackage = repair.brokenTestPackages;
    } else {
      throw new Error(
        `Validation failed without package ownership: ${repair.unmappedErrors.join('; ') || state.latestValidationResult?.rawErrorSummary}`
      );
    }
  }
}
