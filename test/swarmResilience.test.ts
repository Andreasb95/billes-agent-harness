import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ArchitectBrief } from '../src/config/schemas/architectBrief';
import type { SwarmPlan } from '../src/config/schemas/swarmPlan';
import type { IdeHostAdapter } from '../src/core/hostAdapter';
import {
  DeveloperWorktreeResult,
  SwarmPartialFailureError,
  runDeveloperSwarm,
  runTesterSwarm,
} from '../src/core/swarmScheduler';
import { PipelineAbortedError } from '../src/core/telemetry';

function makeBrief(): ArchitectBrief {
  return {
    featureTitle: 'Swarm Resilience Feature',
    businessSummary: 'Ensure partial progress and worktree cleanup on swarm failure.',
    userStory: 'As a developer I want resilient swarm execution.',
    acceptanceCriteria: ['Partial progress is preserved on failure'],
    functionalRequirements: ['Implement AlphaService and BetaService'],
    nonFunctionalRequirements: [],
    affectedDomains: ['apex'],
    edgeCases: [],
    assumptions: [],
    openQuestions: [],
    designDecisions: [],
    architectPrompt: 'Design AlphaService and BetaService',
  };
}

function makePlan(): SwarmPlan {
  return {
    featureName: 'SwarmResilience',
    branchName: 'feature/swarm-resilience',
    complexity: 'medium',
    architectureSummary: 'Two independent Apex services and two test packages.',
    detectedMockingPattern: 'StubProvider',
    existingFilesToRetrieve: [],
    openQuestions: [],
    designDecisions: [],
    developerPackages: [
      {
        id: 'wp-a',
        title: 'Alpha Service',
        specialty: 'apex-backend',
        instructions: 'Create AlphaService.',
        allowedFiles: [
          'force-app/main/default/classes/AlphaService.cls',
          'force-app/main/default/classes/AlphaService.cls-meta.xml',
        ],
        dependsOn: [],
        requiredSkills: [],
      },
      {
        id: 'wp-b',
        title: 'Beta Service',
        specialty: 'apex-backend',
        instructions: 'Create BetaService.',
        allowedFiles: [
          'force-app/main/default/classes/BetaService.cls',
          'force-app/main/default/classes/BetaService.cls-meta.xml',
        ],
        dependsOn: [],
        requiredSkills: [],
      },
    ],
    testPackages: [
      {
        id: 'tp-a',
        title: 'Test Alpha Service',
        instructions: 'Unit test AlphaService.',
        targetDeveloperPackages: ['wp-a'],
        testClassNames: ['AlphaServiceTest'],
        allowedFiles: ['force-app/main/default/classes/AlphaServiceTest.cls'],
      },
      {
        id: 'tp-b',
        title: 'Test Beta Service',
        instructions: 'Unit test BetaService.',
        targetDeveloperPackages: ['wp-b'],
        testClassNames: ['BetaServiceTest'],
        allowedFiles: ['force-app/main/default/classes/BetaServiceTest.cls'],
      },
    ],
  };
}

async function createTempSfdxWorkspace(): Promise<string> {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-swarm-resilience-'));
  await fs.writeFile(
    path.join(ws, 'sfdx-project.json'),
    JSON.stringify({
      packageDirectories: [{ path: 'force-app', default: true }],
      sourceApiVersion: '62.0',
    }),
    'utf-8'
  );
  await fs.mkdir(path.join(ws, 'force-app/main/default/classes'), { recursive: true });
  return ws;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('runDeveloperSwarm settles in-flight siblings, preserves partial progress on SwarmPartialFailureError, and cleans up worktrees', async () => {
  const ws = await createTempSfdxWorkspace();
  const observedWorktrees = new Set<string>();
  let pkgAFinished = false;
  const unhandledRejections: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandledRejections.push(reason);
  process.on('unhandledRejection', onUnhandled);

  try {
    const plan = makePlan();
    const brief = makeBrief();
    const worktreeResults: DeveloperWorktreeResult[] = [];

    const adapter: IdeHostAdapter = {
      workspaceRoot: ws,
      streamText: () => {},
      reportProgress: () => {},
      requestApproval: async () => true,
      promptInput: async () => '',
      generateCompletion: async (_msgs, tools, _tier, meta) => {
        const pkgId = String(meta?.packageId ?? '');
        if (meta?.workspaceRoot && meta.workspaceRoot !== ws) {
          observedWorktrees.add(meta.workspaceRoot);
        }
        // Also discover the isolated workspace via write tool execution if meta.workspaceRoot isn't set
        if (pkgId === 'wp-b') {
          await delay(20);
          throw new Error('Simulated LLM failure in wp-b');
        }

        // wp-a takes longer than wp-b and succeeds
        await delay(120);
        const writeTool = tools.find((t) => t.name === 'write_project_file')!;
        await writeTool.execute({
          filePath: 'force-app/main/default/classes/AlphaService.cls',
          content: 'public with sharing class AlphaService {}',
        });
        pkgAFinished = true;
        return JSON.stringify({
          packageId: 'wp-a',
          status: 'completed',
          summary: 'AlphaService implemented successfully',
          filesWritten: ['force-app/main/default/classes/AlphaService.cls'],
          entryPoints: ['AlphaService'],
          mockableCollaborators: [],
          fixedClaims: [],
          blockers: [],
        });
      },
    };

    // Intercept worktree root via workspaceRoot on the cloned adapter passed into generateCompletion
    const originalGenerate = adapter.generateCompletion;
    adapter.generateCompletion = async function (this: IdeHostAdapter, msgs, tools, tier, meta) {
      if (this?.workspaceRoot && this.workspaceRoot !== ws) {
        observedWorktrees.add(this.workspaceRoot);
      }
      return originalGenerate(msgs, tools, tier, meta);
    };

    let caughtError: unknown;
    try {
      await runDeveloperSwarm(plan.developerPackages, brief, plan, 'Developer role', adapter, {
        retrievedFiles: new Set(),
        createdFiles: new Set(),
        maxConcurrency: 2,
        maxJsonAttempts: 1,
        usePackageWorktrees: true,
        worktreeResults,
      });
    } catch (err) {
      caughtError = err;
    }

    assert.ok(pkgAFinished, 'In-flight sibling wp-a must finish via Promise.allSettled before swarm rejects');
    assert.ok(caughtError instanceof SwarmPartialFailureError, 'Must throw SwarmPartialFailureError');
    assert.equal(caughtError.failedPackageId, 'wp-b');
    assert.ok(
      caughtError.cause instanceof Error && caughtError.cause.message.includes('Simulated LLM failure in wp-b'),
      'cause must preserve original error'
    );
    assert.ok(caughtError.message.includes('Simulated LLM failure in wp-b'), 'error message must include cause');

    assert.equal(caughtError.completedHandovers?.length, 1, 'Completed sibling handover must be preserved');
    assert.equal(caughtError.completedHandovers?.[0].packageId, 'wp-a');

    const workedA = caughtError.completedWorkedFiles?.get('wp-a');
    assert.ok(
      workedA?.has('force-app/main/default/classes/AlphaService.cls'),
      'Completed sibling workedFiles must be preserved'
    );

    assert.equal(worktreeResults.length, 0, 'Cleaned worktrees must not remain in worktreeResults after failure');
    assert.ok(observedWorktrees.size >= 1, 'Expected isolated worktrees to be created for packages');
    for (const wtDir of observedWorktrees) {
      const stillExists = await fs
        .access(wtDir)
        .then(() => true)
        .catch(() => false);
      assert.equal(stillExists, false, `Isolated worktree ${wtDir} must be cleaned up after swarm failure`);
    }

    assert.equal(unhandledRejections.length, 0, 'Must not produce unhandled promise rejections');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  }
});

test('runDeveloperSwarm settles in-flight siblings, cleans up worktrees, and rethrows PipelineAbortedError directly', async () => {
  const ws = await createTempSfdxWorkspace();
  const observedWorktrees = new Set<string>();
  let pkgASettled = false;

  try {
    const plan = makePlan();
    const brief = makeBrief();

    const adapter: IdeHostAdapter = {
      workspaceRoot: ws,
      streamText: () => {},
      reportProgress: () => {},
      requestApproval: async () => true,
      promptInput: async () => '',
      generateCompletion: async function (this: IdeHostAdapter, _msgs, _tools, _tier, meta) {
        if (this?.workspaceRoot && this.workspaceRoot !== ws) {
          observedWorktrees.add(this.workspaceRoot);
        }
        const pkgId = String(meta?.packageId ?? '');
        if (pkgId === 'wp-b') {
          await delay(20);
          throw new PipelineAbortedError('User cancelled developer swarm');
        }
        await delay(100);
        pkgASettled = true;
        return JSON.stringify({
          packageId: 'wp-a',
          status: 'completed',
          summary: 'AlphaService completed before abort exit',
          filesWritten: [],
          entryPoints: [],
          mockableCollaborators: [],
          fixedClaims: [],
          blockers: [],
        });
      },
    };

    await assert.rejects(
      () =>
        runDeveloperSwarm(plan.developerPackages, brief, plan, 'Developer role', adapter, {
          retrievedFiles: new Set(),
          maxConcurrency: 2,
          maxJsonAttempts: 1,
          usePackageWorktrees: true,
        }),
      (err: unknown) => err instanceof PipelineAbortedError && err.message.includes('User cancelled developer swarm')
    );

    assert.ok(pkgASettled, 'In-flight sibling wp-a must settle before PipelineAbortedError is rethrown');
    for (const wtDir of observedWorktrees) {
      const stillExists = await fs
        .access(wtDir)
        .then(() => true)
        .catch(() => false);
      assert.equal(stillExists, false, `Isolated worktree ${wtDir} must be cleaned up on abort`);
    }
  } finally {
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  }
});

test('runTesterSwarm settles in-flight siblings and preserves completed TesterReports on SwarmPartialFailureError', async () => {
  const ws = await createTempSfdxWorkspace();
  let testPkgAFinished = false;

  try {
    const plan = makePlan();
    const brief = makeBrief();

    const adapter: IdeHostAdapter = {
      workspaceRoot: ws,
      streamText: () => {},
      reportProgress: () => {},
      requestApproval: async () => true,
      promptInput: async () => '',
      generateCompletion: async (_msgs, _tools, _tier, meta) => {
        const pkgId = String(meta?.packageId ?? '');
        if (pkgId === 'tp-b') {
          await delay(20);
          throw new Error('Simulated tester failure in tp-b');
        }

        await delay(100);
        testPkgAFinished = true;
        return JSON.stringify({
          packageId: 'tp-a',
          passed: true,
          mockingPatternUsed: 'StubProvider',
          testClassesCreatedOrUpdated: ['AlphaServiceTest'],
          cliValidationExecuted: false,
          testsSummary: 'All AlphaService unit tests passed.',
          acceptanceCriteriaCoverage: [],
          defectsForDeveloper: [],
        });
      },
    };

    let caughtError: unknown;
    try {
      await runTesterSwarm(plan.testPackages, brief, plan, 'Tester role', adapter, {
        retrievedFiles: new Set(),
        developerSummaries: new Map([
          ['wp-a', 'AlphaService ready'],
          ['wp-b', 'BetaService ready'],
        ]),
        maxConcurrency: 2,
        maxJsonAttempts: 1,
      });
    } catch (err) {
      caughtError = err;
    }

    assert.ok(testPkgAFinished, 'In-flight tester sibling tp-a must finish via Promise.allSettled');
    assert.ok(caughtError instanceof SwarmPartialFailureError, 'Must throw SwarmPartialFailureError');
    assert.equal(caughtError.failedPackageId, 'tp-b');
    assert.ok(
      caughtError.cause instanceof Error && caughtError.cause.message.includes('Simulated tester failure in tp-b')
    );
    assert.equal(caughtError.completedReports?.length, 1, 'Completed sibling TesterReport must be preserved');
    assert.equal(caughtError.completedReports?.[0].packageId, 'tp-a');
    assert.equal(caughtError.completedReports?.[0].passed, true);
  } finally {
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  }
});

test('runTesterSwarm settles in-flight siblings and rethrows PipelineAbortedError directly', async () => {
  const ws = await createTempSfdxWorkspace();
  let testPkgASettled = false;

  try {
    const plan = makePlan();
    const brief = makeBrief();

    const adapter: IdeHostAdapter = {
      workspaceRoot: ws,
      streamText: () => {},
      reportProgress: () => {},
      requestApproval: async () => true,
      promptInput: async () => '',
      generateCompletion: async (_msgs, _tools, _tier, meta) => {
        const pkgId = String(meta?.packageId ?? '');
        if (pkgId === 'tp-b') {
          await delay(20);
          throw new PipelineAbortedError('User cancelled tester swarm');
        }
        await delay(100);
        testPkgASettled = true;
        return JSON.stringify({
          packageId: 'tp-a',
          passed: true,
          mockingPatternUsed: 'StubProvider',
          testClassesCreatedOrUpdated: ['AlphaServiceTest'],
          cliValidationExecuted: false,
          testsSummary: 'AlphaService tests finished during abort settle.',
          acceptanceCriteriaCoverage: [],
          defectsForDeveloper: [],
        });
      },
    };

    await assert.rejects(
      () =>
        runTesterSwarm(plan.testPackages, brief, plan, 'Tester role', adapter, {
          retrievedFiles: new Set(),
          developerSummaries: new Map([
            ['wp-a', 'AlphaService ready'],
            ['wp-b', 'BetaService ready'],
          ]),
          maxConcurrency: 2,
          maxJsonAttempts: 1,
        }),
      (err: unknown) => err instanceof PipelineAbortedError && err.message.includes('User cancelled tester swarm')
    );

    assert.ok(testPkgASettled, 'In-flight tester sibling tp-a must settle before PipelineAbortedError is rethrown');
  } finally {
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  }
});

test('runDeveloperSwarm preserves worktrees for caller merge on success when worktreeResults is provided', async () => {
  const ws = await createTempSfdxWorkspace();
  const worktreeResults: DeveloperWorktreeResult[] = [];

  try {
    const plan = makePlan();
    const brief = makeBrief();

    const adapter: IdeHostAdapter = {
      workspaceRoot: ws,
      streamText: () => {},
      reportProgress: () => {},
      requestApproval: async () => true,
      promptInput: async () => '',
      generateCompletion: async (_msgs, tools, _tier, meta) => {
        const pkgId = String(meta?.packageId ?? '');
        const clsName = pkgId === 'wp-a' ? 'AlphaService' : 'BetaService';
        const filePath = `force-app/main/default/classes/${clsName}.cls`;
        const writeTool = tools.find((t) => t.name === 'write_project_file')!;
        await writeTool.execute({
          filePath,
          content: `public with sharing class ${clsName} {}`,
        });
        return JSON.stringify({
          packageId: pkgId,
          status: 'completed',
          summary: `${clsName} implemented`,
          filesWritten: [filePath],
          entryPoints: [clsName],
          mockableCollaborators: [],
          fixedClaims: [],
          blockers: [],
        });
      },
    };

    const summaries = await runDeveloperSwarm(plan.developerPackages, brief, plan, 'Developer role', adapter, {
      retrievedFiles: new Set(),
      maxConcurrency: 2,
      maxJsonAttempts: 1,
      usePackageWorktrees: true,
      worktreeResults,
    });

    assert.equal(summaries.size, 2);
    assert.equal(worktreeResults.length, 2, 'Successful swarm must keep worktrees in worktreeResults for merge');
    for (const wt of worktreeResults) {
      const exists = await fs
        .access(wt.worktreeRoot)
        .then(() => true)
        .catch(() => false);
      assert.equal(exists, true, `Worktree ${wt.worktreeRoot} should remain available for caller merge`);
      await wt.cleanup();
      const afterCleanup = await fs
        .access(wt.worktreeRoot)
        .then(() => true)
        .catch(() => false);
      assert.equal(afterCleanup, false, `Worktree ${wt.worktreeRoot} should be removed after cleanup()`);
    }
  } finally {
    await Promise.all(worktreeResults.map((w) => w.cleanup().catch(() => {})));
    await fs.rm(ws, { recursive: true, force: true }).catch(() => {});
  }
});
