import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_VALIDATION_CONFIG, ValidationConfigSchema } from '../src/config/schemas/qualityConfig';
import { createCopilotCliProvider } from '../src/providers/copilotCliProvider';
import { compressApexTestResult, compressDeployValidationResult } from '../src/tools/sfOutputFormatter';
import {
  detectLocalDependencyHints,
  expandValidationScopeWithApexDependencies,
} from '../src/tools/validationScope';

test('validationScope expands only allowed Apex dependencies and hints on unscoped local compiler errors', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-val-scope-'));
  try {
    const classesDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(classesDir, { recursive: true });

    await fs.writeFile(
      path.join(classesDir, 'OrderService.cls'),
      'public with sharing class OrderService { public static void run() { AllowedHelper.help(); UnscopedHelper.assist(); } }'
    );
    await fs.writeFile(path.join(classesDir, 'OrderService.cls-meta.xml'), '<ApexClass/>');

    await fs.writeFile(
      path.join(classesDir, 'AllowedHelper.cls'),
      'public with sharing class AllowedHelper { public static void help() {} }'
    );
    await fs.writeFile(path.join(classesDir, 'AllowedHelper.cls-meta.xml'), '<ApexClass/>');

    await fs.writeFile(
      path.join(classesDir, 'UnscopedHelper.cls'),
      'public with sharing class UnscopedHelper { public static void assist() {} }'
    );
    await fs.writeFile(path.join(classesDir, 'UnscopedHelper.cls-meta.xml'), '<ApexClass/>');

    const allowedFiles = [
      'force-app/main/default/classes/OrderService.cls',
      'force-app/main/default/classes/OrderService.cls-meta.xml',
      'force-app/main/default/classes/AllowedHelper.cls',
      'force-app/main/default/classes/AllowedHelper.cls-meta.xml',
    ];

    const expanded = await expandValidationScopeWithApexDependencies({
      workspaceRoot: tmpDir,
      requestedPaths: ['force-app/main/default/classes/OrderService.cls'],
      allowedFiles,
    });

    assert.ok(
      expanded.validationPaths.includes('force-app/main/default/classes/AllowedHelper.cls'),
      'Allowed Apex dependency must be added to validationPaths'
    );
    assert.ok(
      expanded.addedAllowedDependencies.includes('force-app/main/default/classes/AllowedHelper.cls'),
      'Allowed Apex dependency must be listed in addedAllowedDependencies'
    );
    assert.equal(
      expanded.validationPaths.includes('force-app/main/default/classes/UnscopedHelper.cls'),
      false,
      'Unscoped local dependency must NOT be added automatically'
    );
    assert.ok(
      expanded.unscopedLocalDependencies.includes('force-app/main/default/classes/UnscopedHelper.cls'),
      'Unscoped local dependency must be reported in unscopedLocalDependencies'
    );

    const hints = await detectLocalDependencyHints({
      workspaceRoot: tmpDir,
      failures: [{ problem: 'Invalid type: UnscopedHelper' }],
      allowedFiles,
    });
    assert.equal(hints.length, 1);
    assert.match(hints[0], /UnscopedHelper/);
    assert.match(hints[0], /outside the current task scope/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('sfOutputFormatter never marks failed deploy or test validation as scopedSuccess=true', () => {
  const deployOut = compressDeployValidationResult(
    {
      status: 1,
      result: {
        success: false,
        status: 'Failed',
        numberComponentErrors: 1,
        details: {
          componentFailures: [
            {
              fileName: 'classes/OtherClass.cls',
              fullName: 'OtherClass',
              problem: 'Variable does not exist: foo',
            },
          ],
        },
      },
    },
    { scopedFiles: ['force-app/main/default/classes/MyClass.cls'] }
  ) as Record<string, unknown>;
  assert.equal(deployOut.scopedSuccess, false);
  assert.equal(deployOut.guidance, undefined);

  const testOut = compressApexTestResult(
    {
      status: 100,
      result: {
        summary: { outcome: 'Failed' },
        tests: [
          {
            FullName: 'OtherTest.testSomething',
            Outcome: 'Fail',
            Message: 'Assertion failed',
          },
        ],
      },
    },
    { scopedTestClasses: ['MyClassTest'] }
  ) as Record<string, unknown>;
  assert.equal(testOut.scopedSuccess, false);
  assert.equal(testOut.guidance, undefined);
});

test('copilotCliProvider disables automatic global instruction discovery on sessions', async () => {
  let capturedConfig: Record<string, unknown> | undefined;
  const mockEvents = {
    on: (cb: (e: { type: string; data?: unknown }) => void) => {
      setTimeout(() => cb({ type: 'session.idle' }), 5);
      return () => {};
    },
  };
  const provider = createCopilotCliProvider({
    clientFactory: () => ({
      start: async () => {},
      listModels: async () => [],
      stop: async () => [],
      forceStop: async () => {},
      createSession: async (cfg) => {
        capturedConfig = cfg as unknown as Record<string, unknown>;
        return {
          on: mockEvents.on,
          send: async () => 'msg-1',
          abort: async () => {},
          disconnect: async () => {},
        } as never;
      },
    }),
  });
  await provider([], [], 'high');

  assert.equal(capturedConfig?.enableConfigDiscovery, false);
  assert.equal(capturedConfig?.enableOnDemandInstructionDiscovery, false);
  assert.deepEqual(capturedConfig?.instructionDirectories, []);
});

test('ValidationConfigSchema defaults ignoreUnrelatedValidationErrors to false', () => {
  const parsed = ValidationConfigSchema.parse({});
  assert.equal(parsed.ignoreUnrelatedValidationErrors, false);
  assert.equal(DEFAULT_VALIDATION_CONFIG.ignoreUnrelatedValidationErrors, false);
});

test('validationScope includes Developer-modified metadata fields and worked Apex files when includeAllAllowedWorkedFiles is enabled', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-val-meta-'));
  try {
    const classesDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    const fieldsDir = path.join(tmpDir, 'force-app', 'main', 'default', 'objects', 'Account', 'fields');
    await fs.mkdir(classesDir, { recursive: true });
    await fs.mkdir(fieldsDir, { recursive: true });

    await fs.writeFile(
      path.join(classesDir, 'AccountServiceTest.cls'),
      '@IsTest private class AccountServiceTest {}'
    );
    await fs.writeFile(path.join(classesDir, 'AccountServiceTest.cls-meta.xml'), '<ApexClass/>');
    await fs.writeFile(
      path.join(classesDir, 'AccountService.cls'),
      'public with sharing class AccountService {}'
    );
    await fs.writeFile(path.join(classesDir, 'AccountService.cls-meta.xml'), '<ApexClass/>');
    await fs.writeFile(path.join(fieldsDir, 'Priority__c.field-meta.xml'), '<CustomField/>');
    await fs.writeFile(
      path.join(classesDir, 'UnrelatedOutsideScope.cls'),
      'public class UnrelatedOutsideScope {}'
    );

    const allowedFiles = [
      'force-app/main/default/classes/AccountServiceTest.cls',
      'force-app/main/default/classes/AccountServiceTest.cls-meta.xml',
      'force-app/main/default/classes/AccountService.cls',
      'force-app/main/default/classes/AccountService.cls-meta.xml',
      'force-app/main/default/objects/Account/fields/Priority__c.field-meta.xml',
    ];

    const expanded = await expandValidationScopeWithApexDependencies({
      workspaceRoot: tmpDir,
      requestedPaths: ['force-app/main/default/classes/AccountServiceTest.cls'],
      allowedFiles,
      includeAllowedMetadata: true,
      includeAllAllowedWorkedFiles: true,
    });

    assert.ok(expanded.validationPaths.includes('force-app/main/default/classes/AccountServiceTest.cls-meta.xml'));
    assert.ok(expanded.validationPaths.includes('force-app/main/default/classes/AccountService.cls'));
    assert.ok(expanded.validationPaths.includes('force-app/main/default/classes/AccountService.cls-meta.xml'));
    assert.ok(
      expanded.validationPaths.includes('force-app/main/default/objects/Account/fields/Priority__c.field-meta.xml')
    );
    assert.equal(
      expanded.validationPaths.includes('force-app/main/default/classes/UnrelatedOutsideScope.cls'),
      false
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('sfOutputFormatter preserves per-class codeCoverage percentages and uncovered line numbers', () => {
  const deployOut = compressDeployValidationResult({
    status: 1,
    result: {
      success: false,
      status: 'Failed',
      details: {
        runTestResult: {
          numTestsRun: 3,
          numFailures: 0,
          codeCoverage: [
            {
              name: 'FullyCovered',
              type: 'ApexClass',
              numLocations: 10,
              numLocationsNotCovered: 0,
              locationsNotCovered: [],
            },
            {
              name: 'AccountService',
              type: 'ApexClass',
              numLocations: 20,
              numLocationsNotCovered: 6,
              locationsNotCovered: [{ line: 42 }, { line: 43 }, { line: 58 }],
            },
          ],
          codeCoverageWarnings: [
            { name: 'AccountService', message: 'Test coverage of selected Apex Class AccountService is 70%.' },
          ],
        },
      },
    },
  }) as {
    testSummary?: {
      codeCoverage?: Array<{ name: string; coveragePct: number; uncoveredLines: number[] }>;
    };
  };

  assert.ok(deployOut.testSummary?.codeCoverage);
  assert.equal(deployOut.testSummary?.codeCoverage?.[0].name, 'AccountService');
  assert.equal(deployOut.testSummary?.codeCoverage?.[0].coveragePct, 70);
  assert.deepEqual(deployOut.testSummary?.codeCoverage?.[0].uncoveredLines, [42, 43, 58]);

  const apexOut = compressApexTestResult({
    status: 0,
    result: {
      summary: { outcome: 'Passed' },
      tests: [{ FullName: 'AccountServiceTest.testRun', Outcome: 'Pass' }],
      coverage: {
        coverage: [
          {
            name: 'AccountService',
            coveredPercent: 65,
            lines: { '10': 1, '11': 0, '12': 0 },
          },
        ],
      },
    },
  }) as {
    codeCoverage?: Array<{ name: string; coveragePct: number; uncoveredLines: number[] }>;
  };

  assert.equal(apexOut.codeCoverage?.[0].name, 'AccountService');
  assert.equal(apexOut.codeCoverage?.[0].coveragePct, 65);
  assert.deepEqual(apexOut.codeCoverage?.[0].uncoveredLines, [11, 12]);
});
