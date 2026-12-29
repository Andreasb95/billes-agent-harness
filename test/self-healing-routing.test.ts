import test from 'node:test';
import assert from 'node:assert/strict';
import { SwarmPlan } from '../src/config/schemas/swarmPlan';
import { routeFailuresToPackages } from '../src/core/gates/errorRouter';
import { collectWorkedOnFiles, createDevTestCycleState } from '../src/core/stages/devTestStage';
import { routeReviewIssuesToState } from '../src/core/stages/reviewStage';
import { SpecSession } from '../src/core/specStore';

const basePlan: SwarmPlan = {
  summary: 'Test plan',
  complexity: 'medium',
  developerPackages: [
    {
      id: 'dev-1',
      title: 'Account Service',
      specialty: 'apex-backend',
      instructions: 'Implement AccountService',
      allowedFiles: ['force-app/main/default/classes/AccountService.cls'],
      dependsOn: [],
    },
  ],
  testPackages: [
    {
      id: 'test-1',
      title: 'Account Service Tests',
      targetDeveloperPackages: ['dev-1'],
      testClassNames: ['AccountServiceTest'],
      instructions: 'Test AccountService',
      allowedFiles: ['force-app/main/default/classes/AccountServiceTest.cls'],
    },
  ],
};

test('collectWorkedOnFiles includes developerWorkedFilesByPackage entries', () => {
  const workedMap = new Map<string, Set<string>>([
    ['dev-1', new Set(['force-app/main/default/objects/Account/fields/CustomFlag__c.field-meta.xml'])],
  ]);
  const files = collectWorkedOnFiles(basePlan, new Set(['force-app/main/default/classes/Helper.cls']), workedMap);

  assert.ok(files.includes('force-app/main/default/classes/AccountService.cls'));
  assert.ok(files.includes('force-app/main/default/classes/AccountServiceTest.cls'));
  assert.ok(files.includes('force-app/main/default/classes/Helper.cls'));
  assert.ok(files.includes('force-app/main/default/objects/Account/fields/CustomFlag__c.field-meta.xml'));
});

test('routeFailuresToPackages routes missing variable/symbol compile errors in test class to target Developer package too', () => {
  const repair = routeFailuresToPackages(basePlan.developerPackages, basePlan.testPackages, {
    success: false,
    componentFailures: [
      {
        filePath: 'force-app/main/default/classes/AccountServiceTest.cls',
        componentType: 'ApexClass',
        fullName: 'AccountServiceTest',
        lineNumber: 12,
        problem: 'Variable does not exist: AccountService.statusFlag',
      },
    ],
    testFailures: [],
    coverageWarnings: [],
  });

  assert.equal(repair.testPackagesToRerun.map((p) => p.id).join(','), 'test-1');
  assert.equal(repair.developerPackagesToRerun.map((p) => p.id).join(','), 'dev-1');
  assert.ok(repair.brokenDeveloperPackages.get('dev-1')?.some((m) => m.includes('Variable does not exist')));
});

test('routeFailuresToPackages matches Apex test stacktraces case-insensitively', () => {
  const repair = routeFailuresToPackages(basePlan.developerPackages, basePlan.testPackages, {
    success: false,
    componentFailures: [],
    testFailures: [
      {
        className: 'AccountServiceTest',
        methodName: 'testRun',
        message: 'System.NullPointerException',
        stackTrace: 'class.accountservice.run: line 15, column 1',
      },
    ],
    coverageWarnings: [],
  });

  assert.equal(repair.developerPackagesToRerun.map((p) => p.id).join(','), 'dev-1');
  assert.equal(repair.testPackagesToRerun.map((p) => p.id).join(','), 'test-1');
});

test('routeFailuresToPackages routes class-specific and aggregate coverageWarnings to Tester packages', () => {
  const specificRepair = routeFailuresToPackages(basePlan.developerPackages, basePlan.testPackages, {
    success: false,
    componentFailures: [],
    testFailures: [],
    coverageWarnings: ['Test coverage of selected Apex Class AccountService is 60%, at least 75% test coverage is required'],
  });

  assert.equal(specificRepair.developerPackagesToRerun.length, 0);
  assert.equal(specificRepair.testPackagesToRerun.map((p) => p.id).join(','), 'test-1');
  assert.equal(specificRepair.unmappedErrors.length, 0);
  assert.ok(specificRepair.brokenTestPackages.get('test-1')?.some((m) => m.includes('AccountService')));

  const aggregateRepair = routeFailuresToPackages(basePlan.developerPackages, basePlan.testPackages, {
    success: false,
    componentFailures: [],
    testFailures: [],
    coverageWarnings: ['Average test coverage across all Apex Classes and Triggers is 72%, at least 75% test coverage is required.'],
  });

  assert.equal(aggregateRepair.testPackagesToRerun.map((p) => p.id).join(','), 'test-1');
  assert.equal(aggregateRepair.unmappedErrors.length, 0);
});

test('createDevTestCycleState resumes directly at Tester when Developers completed without blockers and Tester failed without defectsForDeveloper', () => {
  const session: SpecSession = {
    id: 'spec-resume-tester',
    title: 'Resume Tester',
    featureRequest: 'Test resume',
    createdAt: '2026-12-29T00:00:00Z',
    updatedAt: '2026-12-29T00:00:00Z',
    currentStage: 'development-and-test',
    briefApproved: true,
    planApproved: true,
    retrievedFiles: [],
    createdFiles: [],
    developerHandovers: [
      {
        packageId: 'dev-1',
        status: 'completed',
        summary: 'Implemented AccountService',
        filesModified: ['force-app/main/default/classes/AccountService.cls'],
        entryPoints: [],
        mockableCollaborators: [],
        blockers: [],
      },
    ],
    testerReports: [
      {
        packageId: 'test-1',
        passed: false,
        testsSummary: 'Apex coverage for AccountService is 68% (required >= 75%)',
        testClassesCreatedOrUpdated: ['force-app/main/default/classes/AccountServiceTest.cls'],
        mockingPatternUsed: 'StubProvider',
        cliValidationExecuted: true,
        acceptanceCriteriaCoverage: [],
        defectsForDeveloper: [],
      },
    ],
  };

  const state = createDevTestCycleState(
    basePlan,
    'dev-org',
    new Set(),
    session,
    'Previous Run Error: coverage below 75%'
  );
  assert.equal(state.activeDevPackages.length, 0);
  assert.equal(state.activeTestPackages.map((p) => p.id).join(','), 'test-1');

  // If explicit resumeFrom="developer", Developer must still run
  const explicitDevState = createDevTestCycleState(
    basePlan,
    'dev-org',
    new Set(),
    session,
    'Previous Run Error: coverage below 75%',
    'developer'
  );
  assert.equal(explicitDevState.activeDevPackages.map((p) => p.id).join(','), 'dev-1');
});

test('routeReviewIssuesToState routes Tester issues referencing a production file to the targeting TestPackage with feedback', () => {
  const state = createDevTestCycleState(basePlan, 'dev-org', new Set());
  routeReviewIssuesToState(
    {
      approved: false,
      summary: 'Missing negative path coverage',
      simplicityAssessment: 'OK',
      securityAndBulkificationAssessment: 'OK',
      testAndMockingAssessment: 'Needs negative test',
      issues: [
        {
          severity: 'major',
          ownerRole: 'tester',
          filePath: 'force-app/main/default/classes/AccountService.cls',
          description: 'No negative test for null input',
          recommendation: 'Add null-input test in AccountServiceTest',
        },
      ],
    },
    basePlan,
    state
  );

  assert.equal(state.activeDevPackages.length, 0);
  assert.equal(state.activeTestPackages.map((p) => p.id).join(','), 'test-1');
  const fb = state.testFeedbackByPackage.get('test-1') ?? [];
  assert.equal(fb.length, 1);
  assert.ok(fb[0].includes('No negative test for null input'));
  assert.ok(fb[0].includes('defectsForDeveloper'));
});
