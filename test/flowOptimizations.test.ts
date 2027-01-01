import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { TestPackage, WorkPackage } from '../src/config/schemas/swarmPlan';
import { MetadataDependencyGraph } from '../src/core/dependencyGraph';
import { routeFailuresToPackages } from '../src/core/gates/errorRouter';
import { ValidationGateResult } from '../src/core/gates/salesforceValidationGate';
import {
  canReuseDeclarativeCompileGate,
  normalizeSourceFileSet,
  parseApexRunTestFailures,
  resolveApexClassPathsInWorkspace,
} from '../src/core/stages/devTestStage';

const sampleDevPackages: WorkPackage[] = [
  {
    id: 'dev-1',
    title: 'Account Service',
    specialty: 'apex-backend',
    instructions: 'Implement AccountService',
    allowedFiles: ['force-app/main/default/classes/AccountService.cls'],
    dependsOn: [],
  },
];

const sampleTestPackages: TestPackage[] = [
  {
    id: 'test-1',
    title: 'Account Service Tests',
    targetDeveloperPackages: ['dev-1'],
    testClassNames: ['AccountServiceTest'],
    instructions: 'Test AccountService',
    allowedFiles: ['force-app/main/default/classes/AccountServiceTest.cls'],
  },
];

test('FLOW-3: routeFailuresToPackages matches Apex test class names case-insensitively', () => {
  const repair = routeFailuresToPackages(sampleDevPackages, sampleTestPackages, {
    success: false,
    componentFailures: [],
    testFailures: [
      {
        className: 'accountservicetest',
        methodName: 'testInsert',
        message: 'System.AssertException: Assertion Failed',
      },
    ],
    coverageWarnings: [],
  });

  assert.deepEqual(
    repair.testPackagesToRerun.map((p) => p.id),
    ['test-1']
  );
  assert.equal(repair.unmappedErrors.length, 0);
  assert.ok(repair.brokenTestPackages.get('test-1')?.some((m) => m.includes('accountservicetest.testInsert')));
});

test('FLOW-3: routeFailuresToPackages safely handles regex metacharacters in coverage failures and warnings', () => {
  const devPkgsWithMeta: WorkPackage[] = [
    {
      id: 'dev-meta',
      title: 'Special Name',
      specialty: 'apex-backend',
      instructions: 'Handle special name',
      allowedFiles: ['force-app/main/default/classes/Foo[1]+Bar(Test).cls'],
      dependsOn: [],
    },
  ];
  const testPkgsWithMeta: TestPackage[] = [
    {
      id: 'test-meta',
      title: 'Special Name Tests',
      targetDeveloperPackages: ['dev-meta'],
      testClassNames: ['SpecialNameTest'],
      instructions: 'Test special name',
      allowedFiles: ['force-app/main/default/classes/SpecialNameTest.cls'],
    },
  ];

  // Must not throw SyntaxError from unescaped regex metacharacters
  const repair = routeFailuresToPackages(devPkgsWithMeta, testPkgsWithMeta, {
    success: false,
    componentFailures: [],
    testFailures: [],
    coverageFailures: [
      {
        className: 'Foo[1]+Bar(Test)',
        coveragePct: 40,
        requiredPct: 75,
        uncoveredLines: [12, 13],
      },
    ],
    coverageWarnings: [
      'Average test coverage across all Apex Classes and Triggers is 60%, at least 75% test coverage is required.',
      'Class Foo[1]+Bar(Test) has 40% coverage.',
    ],
  });

  assert.deepEqual(
    repair.testPackagesToRerun.map((p) => p.id),
    ['test-meta']
  );
  assert.equal(repair.unmappedErrors.length, 0);
});

test('FLOW-3: routeFailuresToPackages routes multiple downstream blast-radius component failures', () => {
  const depGraph: MetadataDependencyGraph = {
    nodes: new Map([
      [
        'ApexClass:AccountService',
        {
          id: 'ApexClass:AccountService',
          name: 'AccountService',
          kind: 'ApexClass',
          filePath: 'force-app/main/default/classes/AccountService.cls',
        },
      ],
      [
        'ApexClass:AccountController',
        {
          id: 'ApexClass:AccountController',
          name: 'AccountController',
          kind: 'ApexClass',
          filePath: 'force-app/main/default/classes/AccountController.cls',
        },
      ],
      [
        'Flow:Account_After_Save',
        {
          id: 'Flow:Account_After_Save',
          name: 'Account_After_Save',
          kind: 'Flow',
          filePath: 'force-app/main/default/flows/Account_After_Save.flow-meta.xml',
        },
      ],
    ]),
    edges: [
      { from: 'ApexClass:AccountController', to: 'ApexClass:AccountService', kind: 'calls' },
      { from: 'Flow:Account_After_Save', to: 'ApexClass:AccountService', kind: 'invokes-apex' },
    ],
  };

  const repair = routeFailuresToPackages(
    sampleDevPackages,
    sampleTestPackages,
    {
      success: false,
      componentFailures: [
        {
          filePath: 'force-app/main/default/classes/AccountController.cls',
          componentType: 'ApexClass',
          fullName: 'AccountController',
          lineNumber: 22,
          problem: 'Method does not exist or incorrect signature',
        },
        {
          filePath: 'force-app/main/default/flows/Account_After_Save.flow-meta.xml',
          componentType: 'Flow',
          fullName: 'Account_After_Save',
          problem: 'Action input parameter mismatch',
        },
        {
          filePath: 'force-app/main/default/classes/CompletelyUnrelated.cls',
          componentType: 'ApexClass',
          fullName: 'CompletelyUnrelated',
          problem: 'Unrelated org error',
        },
      ],
      testFailures: [],
      coverageWarnings: [],
    },
    [],
    undefined,
    depGraph
  );

  assert.deepEqual(
    repair.developerPackagesToRerun.map((p) => p.id),
    ['dev-1']
  );
  const devErrors = repair.brokenDeveloperPackages.get('dev-1') ?? [];
  assert.equal(devErrors.length, 2);
  assert.ok(devErrors.some((e) => e.includes('AccountController')));
  assert.ok(devErrors.some((e) => e.includes('Account_After_Save')));
  assert.equal(repair.unmappedErrors.length, 1);
  assert.ok(repair.unmappedErrors[0].includes('CompletelyUnrelated'));
});

test('FLOW-2: canReuseDeclarativeCompileGate reuses passing compile gate only for unchanged declarative sets', () => {
  const passingResult: ValidationGateResult = {
    success: true,
    jobId: '0Af000000000123AAA',
    componentFailures: [],
    testFailures: [],
    coverageWarnings: [],
  };

  const compileGate = {
    result: passingResult,
    sourceDirs: [
      'force-app\\main\\default\\flows\\Lead_Notify.flow-meta.xml',
      './force-app/main/default/objects/Lead/fields/Priority__c.field-meta.xml',
    ],
    filesHash: 'abc123def4567890',
  };

  // Matching normalized file set & hash, declarative-only, tester skipped -> reuse
  assert.equal(
    canReuseDeclarativeCompileGate({
      compileGate,
      validationRequiresTests: false,
      testerRan: false,
      targetSourceDirs: [
        'force-app/main/default/objects/Lead/fields/Priority__c.field-meta.xml',
        'force-app/main/default/flows/Lead_Notify.flow-meta.xml',
      ],
      targetFilesHash: 'abc123def4567890',
    }),
    true
  );

  // Requires tests -> do NOT reuse
  assert.equal(
    canReuseDeclarativeCompileGate({
      compileGate,
      validationRequiresTests: true,
      testerRan: false,
      targetSourceDirs: compileGate.sourceDirs,
      targetFilesHash: compileGate.filesHash,
    }),
    false
  );

  // Tester ran -> do NOT reuse
  assert.equal(
    canReuseDeclarativeCompileGate({
      compileGate,
      validationRequiresTests: false,
      testerRan: true,
      targetSourceDirs: compileGate.sourceDirs,
      targetFilesHash: compileGate.filesHash,
    }),
    false
  );

  // File contents changed -> do NOT reuse
  assert.equal(
    canReuseDeclarativeCompileGate({
      compileGate,
      validationRequiresTests: false,
      testerRan: false,
      targetSourceDirs: compileGate.sourceDirs,
      targetFilesHash: 'differenthash0000',
    }),
    false
  );

  // Different file set -> do NOT reuse
  assert.equal(
    canReuseDeclarativeCompileGate({
      compileGate,
      validationRequiresTests: false,
      testerRan: false,
      targetSourceDirs: ['force-app/main/default/flows/Lead_Notify.flow-meta.xml'],
      targetFilesHash: compileGate.filesHash,
    }),
    false
  );

  // Failed compile gate -> do NOT reuse
  assert.equal(
    canReuseDeclarativeCompileGate({
      compileGate: { ...compileGate, result: { ...passingResult, success: false } },
      validationRequiresTests: false,
      testerRan: false,
      targetSourceDirs: compileGate.sourceDirs,
      targetFilesHash: compileGate.filesHash,
    }),
    false
  );

  assert.deepEqual(normalizeSourceFileSet(['b\\c.xml', './a/b.xml', 'b/c.xml']), ['a/b.xml', 'b/c.xml']);
});

test('FLOW-1: resolveApexClassPathsInWorkspace resolves base-branch .cls paths case-insensitively', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-flow1-'));
  try {
    const classesDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(classesDir, { recursive: true });
    await fs.writeFile(path.join(classesDir, 'LegacyBrokenTest.cls'), '@IsTest class LegacyBrokenTest {}', 'utf-8');

    const res = await resolveApexClassPathsInWorkspace(tmpDir, [
      'legacybrokentest.testOldBehavior',
      'MissingOrgOnlyTest',
    ]);

    assert.deepEqual(res.sourceDirs, ['force-app/main/default/classes/LegacyBrokenTest.cls']);
    assert.deepEqual(res.resolvedClasses, ['LegacyBrokenTest']);
    assert.deepEqual(res.missingClasses, ['MissingOrgOnlyTest']);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('FLOW-1: parseApexRunTestFailures parses sf apex run test JSON failures', () => {
  const json = JSON.stringify({
    status: 100,
    result: {
      tests: [
        { ApexClass: { Name: 'PassingTest' }, MethodName: 'testOk', Outcome: 'Pass' },
        { ApexClass: { Name: 'SkippedTest' }, MethodName: 'testSkip', Outcome: 'Skip' },
        { ApexClass: { Name: 'LegacyTest' }, MethodName: 'testFail', Outcome: 'Fail' },
        { FullName: 'BrokenCompileTest.testCompile', Outcome: 'CompileFail' },
      ],
    },
  });

  const failures = parseApexRunTestFailures(json);
  assert.deepEqual(failures, [
    'LegacyTest',
    'LegacyTest.testFail',
    'BrokenCompileTest',
    'BrokenCompileTest.testCompile',
  ]);
  assert.equal(parseApexRunTestFailures('not json'), undefined);
  assert.equal(parseApexRunTestFailures(''), undefined);
});
