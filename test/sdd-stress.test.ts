import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadCheckpointFailures } from '../src/core/checkpointStore';
import { clearDependencyGraphCache } from '../src/core/dependencyGraph';
import { runHarnessPipeline } from '../src/core/harnessOrchestrator';
import { IdeHostAdapter } from '../src/core/hostAdapter';
import { loadSpecSession } from '../src/core/specStore';
import { coordinateDeveloperWorktrees } from '../src/core/stages/coordinatorStage';
import { createDevTestCycleState } from '../src/core/stages/devTestStage';
import { commitAndPushBranch, createFeatureBranch, getCurrentBranch } from '../src/tools/gitTools';
import { execGit } from '../src/utils/processRunner';

async function initSfdxGitRepo(
  options?: { multiPackage?: boolean; withBareRemote?: boolean }
): Promise<{ ws: string; remoteDir?: string; cleanup: () => Promise<void> }> {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sdd-stress-'));
  let remoteDir: string | undefined;

  await execGit(['init', '-b', 'main'], ws);
  await execGit(['config', 'user.email', 'stress@example.com'], ws);
  await execGit(['config', 'user.name', 'SDD Stress'], ws);

  const packageDirs = options?.multiPackage
    ? [{ path: 'core-app', default: true }, { path: 'sales-app' }]
    : [{ path: 'force-app', default: true }];

  await fs.writeFile(
    path.join(ws, 'sfdx-project.json'),
    JSON.stringify({ packageDirectories: packageDirs, sourceApiVersion: '62.0' }, null, 2),
    'utf-8'
  );

  const defaultPrefix = options?.multiPackage ? 'core-app' : 'force-app';
  const clsDir = path.join(ws, defaultPrefix, 'main', 'default', 'classes');
  await fs.mkdir(clsDir, { recursive: true });
  await fs.writeFile(
    path.join(clsDir, 'BaseUtility.cls'),
    'public with sharing class BaseUtility { public static Boolean ok() { return true; } }',
    'utf-8'
  );
  await fs.writeFile(
    path.join(clsDir, 'BaseUtility.cls-meta.xml'),
    '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
    'utf-8'
  );

  if (options?.multiPackage) {
    const salesClsDir = path.join(ws, 'sales-app', 'main', 'default', 'classes');
    const permDir = path.join(ws, 'sales-app', 'main', 'default', 'permissionsets');
    await fs.mkdir(salesClsDir, { recursive: true });
    await fs.mkdir(permDir, { recursive: true });
    await fs.writeFile(
      path.join(salesClsDir, 'SalesSelector.cls'),
      'public with sharing class SalesSelector { public static List<Account> getAll() { return new List<Account>(); } }',
      'utf-8'
    );
    await fs.writeFile(
      path.join(salesClsDir, 'SalesSelector.cls-meta.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
      'utf-8'
    );
    await fs.writeFile(
      path.join(permDir, 'Sales_Access.permissionset-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n    <label>Sales Access</label>\n</PermissionSet>\n`,
      'utf-8'
    );
  }

  await fs.writeFile(
    path.join(ws, '.gitignore'),
    '.harness/specs/\n.harness/checkpoints/\n.harness/scratch/\n.harness/worktrees/\n.harness/handoffs/\n',
    'utf-8'
  );

  await execGit(['add', '.'], ws);
  await execGit(['commit', '-m', 'chore: initial enterprise sfdx baseline'], ws);

  if (options?.withBareRemote) {
    remoteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-sdd-remote-'));
    await execGit(['init', '--bare'], remoteDir);
    await execGit(['remote', 'add', 'origin', remoteDir], ws);
    await execGit(['push', '-u', 'origin', 'main'], ws);
  }

  return {
    ws,
    remoteDir,
    cleanup: async () => {
      clearDependencyGraphCache();
      await fs.rm(ws, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      if (remoteDir) {
        await fs.rm(remoteDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      }
    },
  };
}

describe('SDD Flow End-to-End Stress Suite', () => {
  it('Stress 1: Multi-package SFDX DAG + additive XML worktree conflict + Coordinator test synthesis', async () => {
    const tmpSpecs = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-stress-specs1-'));
    const prevSpecs = process.env.BILLES_SPECS_ROOT;
    process.env.BILLES_SPECS_ROOT = tmpSpecs;
    const repo = await initSfdxGitRepo({ multiPackage: true });

    try {
      // 1a. Verify Coordinator resolves additive PermissionSet XML conflicts across two parallel worktrees
      const wtA = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-wtA-'));
      const wtB = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-wtB-'));
      try {
        const permRel = 'sales-app/main/default/permissionsets/Sales_Access.permissionset-meta.xml';
        await fs.mkdir(path.dirname(path.join(wtA, permRel)), { recursive: true });
        await fs.mkdir(path.dirname(path.join(wtB, permRel)), { recursive: true });

        await fs.writeFile(
          path.join(wtA, permRel),
          `<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fieldPermissions>\n        <editable>true</editable>\n        <field>Account.Tier__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n    <label>Sales Access</label>\n</PermissionSet>\n`,
          'utf-8'
        );
        await fs.writeFile(
          path.join(wtB, permRel),
          `<?xml version="1.0" encoding="UTF-8"?>\n<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">\n    <fieldPermissions>\n        <editable>false</editable>\n        <field>Account.Score__c</field>\n        <readable>true</readable>\n    </fieldPermissions>\n    <label>Sales Access</label>\n</PermissionSet>\n`,
          'utf-8'
        );

        const plan = {
          architectureSummary: 'Multi-package account scoring.',
          complexity: 'medium' as const,
          complexityRationale: 'Two packages',
          suggestedBranchName: 'feat/SF-901-multi-pkg',
          detectedMockingPattern: 'StubProvider',
          existingFilesToRetrieve: [],
          openQuestions: [],
          designDecisions: [],
          developerPackages: [
            {
              id: 'wp-core',
              specialty: 'apex-backend' as const,
              title: 'Core Scoring',
              instructions: 'Implement CoreScoringService.',
              requiredSkills: [],
              allowedFiles: ['core-app/main/default/classes/CoreScoringService.cls'],
              dependsOn: [],
            },
            {
              id: 'wp-sales',
              specialty: 'lwc-frontend' as const,
              title: 'Sales Card LWC',
              instructions: 'Implement salesScoreCard LWC.',
              requiredSkills: [],
              allowedFiles: ['sales-app/main/default/lwc/salesScoreCard/salesScoreCard.js'],
              dependsOn: ['wp-core'],
            },
          ],
          testPackages: [],
        };

        const state = createDevTestCycleState(plan, undefined, new Set());
        const coord = await coordinateDeveloperWorktrees({
          primaryWorkspaceRoot: repo.ws,
          plan,
          state,
          worktreeResults: [
            { packageId: 'wp-core', worktreeRoot: wtA, isGitWorktree: false, writtenFiles: [permRel], cleanup: async () => {} },
            { packageId: 'wp-sales', worktreeRoot: wtB, isGitWorktree: false, writtenFiles: [permRel], cleanup: async () => {} },
          ],
          handovers: [],
          packagePrefixes: ['core-app/', 'sales-app/'],
        });

        assert.equal(coord.conflicts.length, 0, `Expected XML merge without conflict, got ${JSON.stringify(coord.conflicts)}`);
        const mergedPerm = await fs.readFile(path.join(repo.ws, permRel), 'utf-8');
        assert.ok(mergedPerm.includes('Account.Tier__c'));
        assert.ok(mergedPerm.includes('Account.Score__c'));
        assert.equal(coord.synthesizedTestPackages, true);
        assert.equal(coord.testPackages.length, 2);
        // Core gets Apex test under core-app/, Sales LWC gets Jest test under sales-app/ with no fake Apex class
        const coreTp = coord.testPackages.find((t) => t.targetDeveloperPackages.includes('wp-core'))!;
        const salesTp = coord.testPackages.find((t) => t.targetDeveloperPackages.includes('wp-sales'))!;
        assert.ok(coreTp.allowedFiles.some((f) => f.startsWith('core-app/main/default/classes/CoreScoringServiceTest.cls')));
        assert.deepEqual(salesTp.testClassNames, []);
        assert.deepEqual(salesTp.allowedFiles, ['sales-app/main/default/lwc/salesScoreCard/__tests__/salesScoreCard.test.js']);
      } finally {
        await fs.rm(wtA, { recursive: true, force: true }).catch(() => {});
        await fs.rm(wtB, { recursive: true, force: true }).catch(() => {});
      }
    } finally {
      if (prevSpecs === undefined) delete process.env.BILLES_SPECS_ROOT;
      else process.env.BILLES_SPECS_ROOT = prevSpecs;
      await repo.cleanup();
      await fs.rm(tmpSpecs, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('Stress 2: Full E2E pipeline survives Preflight fail -> Tester defect -> Reviewer Round 1 reject -> Repair -> Approve & preserves sibling handovers', async () => {
    const tmpSpecs = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-stress-specs2-'));
    const prevSpecs = process.env.BILLES_SPECS_ROOT;
    process.env.BILLES_SPECS_ROOT = tmpSpecs;
    const repo = await initSfdxGitRepo({ multiPackage: false });

    let wp1Calls = 0;
    let wp2Calls = 0;
    let testerCalls = 0;
    let reviewRound = 0;
    let capturedSpecId: string | undefined;

    try {
      await fs.mkdir(path.join(repo.ws, '.harness'), { recursive: true });
      await fs.writeFile(
        path.join(repo.ws, '.harness', 'harness.config.json'),
        JSON.stringify({
          retries: { devTestCycles: 4, reviewRounds: 2, reviewRepairCycles: 2 },
        }),
        'utf-8'
      );

      const adapter: IdeHostAdapter = {
        workspaceRoot: repo.ws,
        baseBranch: 'main',
        streamText: () => {},
        reportProgress: () => {},
        onSpecUpdated: (s) => {
          capturedSpecId = s.id;
        },
        requestApproval: async (title) => !title.toLowerCase().includes('deploy'),
        requestReviewGate: async (title) =>
          title.toLowerCase().includes('deployment') ? { action: 'cancel' } : { action: 'approve' },
        promptInput: async (title, _desc, opts) => {
          if (title.includes('Branch Name')) return opts?.defaultValue ?? 'feat/SF-202-stress-flow';
          return opts?.defaultValue ?? 'main';
        },
        generateCompletion: async (messages, tools, _tier, meta) => {
          const role = meta?.role;
          if (role === 'business-developer') {
            return JSON.stringify({
              featureTitle: 'Account Risk Calculator',
              businessSummary: 'Calculate risk score on Account.',
              userStory: 'As an admin I want risk scores calculated.',
              acceptanceCriteria: ['Computes score in bulk without SOQL in loop'],
              functionalRequirements: ['Create RiskService and RiskHelper'],
              nonFunctionalRequirements: [],
              affectedDomains: ['apex'],
              edgeCases: [],
              assumptions: [],
              openQuestions: [],
              designDecisions: [],
              architectPrompt: 'Design RiskService and RiskHelper.',
            });
          }

          if (role === 'architect') {
            return JSON.stringify({
              architectureSummary: 'Two independent Apex services.',
              complexity: 'medium',
              complexityRationale: 'Two classes with tests.',
              suggestedBranchName: 'feat/SF-202-stress-flow',
              detectedMockingPattern: 'StubProvider',
              existingFilesToRetrieve: [],
              openQuestions: [],
              designDecisions: [],
              developerPackages: [
                {
                  id: 'wp-risk-svc',
                  specialty: 'apex-backend',
                  title: 'Risk Service',
                  instructions: 'Create RiskService.',
                  allowedFiles: [
                    'force-app/main/default/classes/RiskService.cls',
                    'force-app/main/default/classes/RiskService.cls-meta.xml',
                  ],
                  dependsOn: [],
                },
                {
                  id: 'wp-risk-helper',
                  specialty: 'apex-backend',
                  title: 'Risk Helper',
                  instructions: 'Create RiskHelper.',
                  allowedFiles: [
                    'force-app/main/default/classes/RiskHelper.cls',
                    'force-app/main/default/classes/RiskHelper.cls-meta.xml',
                  ],
                  dependsOn: [],
                },
              ],
              testPackages: [],
            });
          }

          if (role === 'developer') {
            const pkgId = meta?.packageId;
            const writeTool = tools.find((t) => t.name === 'write_project_file')!;
            const editTool = tools.find((t) => t.name === 'edit_project_file')!;
            const metaXml =
              '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>';

            if (pkgId === 'wp-risk-helper') {
              wp2Calls++;
              await writeTool.execute({
                filePath: 'force-app/main/default/classes/RiskHelper.cls',
                content: 'public with sharing class RiskHelper { public static Integer base() { return 10; } }',
              });
              await writeTool.execute({
                filePath: 'force-app/main/default/classes/RiskHelper.cls-meta.xml',
                content: metaXml,
              });
              return JSON.stringify({
                packageId: 'wp-risk-helper',
                status: 'completed',
                summary: 'RiskHelper implemented cleanly.',
                filesWritten: [
                  'force-app/main/default/classes/RiskHelper.cls',
                  'force-app/main/default/classes/RiskHelper.cls-meta.xml',
                ],
                entryPoints: ['RiskHelper.base'],
                mockableCollaborators: [],
                fixedClaims: [],
                blockers: [],
              });
            }

            // wp-risk-svc goes through 4 distinct failure -> fix transitions
            wp1Calls++;
            if (wp1Calls === 1) {
              // Intentional preflight defect: write .cls WITHOUT companion .cls-meta.xml!
              await writeTool.execute({
                filePath: 'force-app/main/default/classes/RiskService.cls',
                content: 'public with sharing class RiskService { public static Integer score() { return 0; } }',
              });
              return JSON.stringify({
                packageId: 'wp-risk-svc',
                status: 'completed',
                summary: 'Created RiskService without meta xml.',
                filesWritten: ['force-app/main/default/classes/RiskService.cls'],
                entryPoints: ['RiskService.score'],
                mockableCollaborators: [],
                fixedClaims: [],
                blockers: [],
              });
            }

            if (wp1Calls === 2) {
              // Fix preflight by adding meta.xml, but leave a bug that Tester will reject
              await writeTool.execute({
                filePath: 'force-app/main/default/classes/RiskService.cls-meta.xml',
                content: metaXml,
              });
              return JSON.stringify({
                packageId: 'wp-risk-svc',
                status: 'completed',
                summary: 'Added RiskService meta.xml.',
                filesWritten: ['force-app/main/default/classes/RiskService.cls-meta.xml'],
                entryPoints: ['RiskService.score'],
                mockableCollaborators: [],
                fixedClaims: [],
                blockers: [],
              });
            }

            if (wp1Calls === 3) {
              // Fix Tester defect, but forget null guard which Reviewer Round 1 rejects
              await editTool.execute({
                filePath: 'force-app/main/default/classes/RiskService.cls',
                target: 'return 0;',
                replacement: 'return RiskHelper.base() + 5;',
              });
              return JSON.stringify({
                packageId: 'wp-risk-svc',
                status: 'completed',
                summary: 'Updated RiskService score.',
                filesWritten: ['force-app/main/default/classes/RiskService.cls'],
                entryPoints: ['RiskService.score'],
                mockableCollaborators: ['RiskHelper'],
                fixedClaims: [
                  { filePath: 'force-app/main/default/classes/RiskService.cls', description: 'Fixed return value' },
                ],
                blockers: [],
              });
            }

            // wp1Calls === 4: Repair Reviewer Round 1 major issue
            await editTool.execute({
              filePath: 'force-app/main/default/classes/RiskService.cls',
              target: 'public static Integer score() { return RiskHelper.base() + 5; }',
              replacement: 'public static Integer score(Account acc) { return acc == null ? 0 : RiskHelper.base() + 5; }',
            });
            return JSON.stringify({
              packageId: 'wp-risk-svc',
              status: 'completed',
              summary: 'Added null guard for Account parameter.',
              filesWritten: ['force-app/main/default/classes/RiskService.cls'],
              entryPoints: ['RiskService.score'],
              mockableCollaborators: ['RiskHelper'],
              fixedClaims: [
                { filePath: 'force-app/main/default/classes/RiskService.cls', description: 'Added null guard' },
              ],
              blockers: [],
            });
          }

          if (role === 'tester') {
            testerCalls++;
            const writeTool = tools.find((t) => t.name === 'write_project_file')!;
            const isSvcPkg = messages.some((m) => m.content.includes('tp-risk-svc'));
            const clsName = isSvcPkg ? 'RiskServiceTest' : 'RiskHelperTest';
            const clsPath = `force-app/main/default/classes/${clsName}.cls`;
            const metaPath = `${clsPath}-meta.xml`;

            await writeTool.execute({
              filePath: clsPath,
              overwriteExisting: true,
              content: `@IsTest private class ${clsName} { @IsTest static void testIt() { Assert.isTrue(true); } }`,
            });
            await writeTool.execute({
              filePath: metaPath,
              overwriteExisting: true,
              content:
                '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
            });

            // On first tester visit for wp-risk-svc, report a defect back to Developer
            if (isSvcPkg && wp1Calls === 2) {
              return JSON.stringify({
                packageId: 'tp-risk-svc',
                passed: false,
                mockingPatternUsed: 'StubProvider',
                testClassesCreatedOrUpdated: [clsPath],
                cliValidationExecuted: false,
                testsSummary: 'RiskService.score() returned 0 instead of RiskHelper.base() + 5.',
                acceptanceCriteriaCoverage: [
                  { criterion: 'Computes score in bulk without SOQL in loop', coveredByTests: [clsName], status: 'failed' },
                ],
                defectsForDeveloper: [
                  {
                    targetPackageId: 'wp-risk-svc',
                    filePath: 'force-app/main/default/classes/RiskService.cls',
                    reason: 'score() returns 0 instead of RiskHelper.base() + 5',
                  },
                ],
              });
            }

            return JSON.stringify({
              packageId: isSvcPkg ? 'tp-risk-svc' : 'tp-risk-helper',
              passed: true,
              mockingPatternUsed: 'StubProvider',
              testClassesCreatedOrUpdated: [clsPath],
              cliValidationExecuted: false,
              testsSummary: 'All tests passed.',
              acceptanceCriteriaCoverage: [
                { criterion: 'Computes score in bulk without SOQL in loop', coveredByTests: [clsName], status: 'covered' },
              ],
              defectsForDeveloper: [],
            });
          }

          // Reviewer
          reviewRound++;
          if (reviewRound === 1) {
            return JSON.stringify({
              approved: false,
              simplicityAssessment: 'Simple.',
              securityAndBulkificationAssessment: 'Missing null guard on score().',
              testAndMockingAssessment: 'Adequate.',
              summary: 'Null guard required on RiskService.score.',
              issues: [
                {
                  severity: 'major',
                  ownerRole: 'developer',
                  packageId: 'wp-risk-svc',
                  filePath: 'force-app/main/default/classes/RiskService.cls',
                  description: 'RiskService.score lacks Account null handling.',
                  recommendation: 'Accept Account and return 0 when null.',
                },
              ],
            });
          }
          return JSON.stringify({
            approved: true,
            simplicityAssessment: 'Clean.',
            securityAndBulkificationAssessment: 'Null-safe and bulkified.',
            testAndMockingAssessment: 'Assert.* used cleanly.',
            summary: 'Approved in Round 2.',
            issues: [],
          });
        },
      };

      await runHarnessPipeline('Add Account Risk Calculator', adapter);

      assert.equal(wp1Calls, 4, 'wp-risk-svc should run 4 times (preflight -> tester defect -> review fix -> final)');
      assert.equal(wp2Calls, 1, 'wp-risk-helper should only run once and not be redundantly re-run');
      assert.ok(testerCalls >= 3);
      assert.equal(reviewRound, 2);

      assert.ok(capturedSpecId);
      const saved = await loadSpecSession(repo.ws, capturedSpecId!);
      assert.equal(saved.status, 'completed');
      assert.equal(saved.reviewVerdict?.approved, true);
      // Verify wp-risk-helper handover was NOT wiped out when only wp-risk-svc reran in later cycles!
      assert.equal(saved.developerHandovers?.length, 2);
      assert.ok(saved.developerHandovers?.some((h) => h.packageId === 'wp-risk-helper'));
      assert.ok(saved.developerHandovers?.some((h) => h.packageId === 'wp-risk-svc'));

      const failures = await loadCheckpointFailures(repo.ws, capturedSpecId!);
      assert.ok(failures.some((f) => f.source === 'preflight'));
      assert.ok(failures.some((f) => f.source === 'test_gate'));
      assert.ok(failures.some((f) => f.source === 'review_gate'));
    } finally {
      if (prevSpecs === undefined) delete process.env.BILLES_SPECS_ROOT;
      else process.env.BILLES_SPECS_ROOT = prevSpecs;
      await repo.cleanup();
      await fs.rm(tmpSpecs, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('Stress 3: Enforces spec-to-pr MAX_DEV_RETRIES circuit breaker when preflight fails on final cycle (never silently passes)', async () => {
    const tmpSpecs = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-stress-specs3-'));
    const prevSpecs = process.env.BILLES_SPECS_ROOT;
    process.env.BILLES_SPECS_ROOT = tmpSpecs;
    const repo = await initSfdxGitRepo({ multiPackage: false });
    let capturedSpecId: string | undefined;

    try {
      await fs.mkdir(path.join(repo.ws, '.harness'), { recursive: true });
      await fs.writeFile(
        path.join(repo.ws, '.harness', 'harness.config.json'),
        JSON.stringify({
          autonomy: { mode: 'spec-to-pr', maxDevRetries: 2, autoApproveSpec: true, autoApprovePlan: true },
        }),
        'utf-8'
      );

      const adapter: IdeHostAdapter = {
        workspaceRoot: repo.ws,
        baseBranch: 'main',
        streamText: () => {},
        reportProgress: () => {},
        onSpecUpdated: (s) => {
          capturedSpecId = s.id;
        },
        requestApproval: async () => true,
        promptInput: async (_t, _d, opts) => opts?.defaultValue ?? 'main',
        generateCompletion: async (messages, tools, _tier, meta) => {
          if (meta?.role === 'business-developer') {
            return JSON.stringify({
              featureTitle: 'Broken Flow Feature',
              businessSummary: 'Create an Opportunity record-triggered Flow.',
              userStory: 'As a Salesforce admin I want an automated flow.',
              acceptanceCriteria: ['Flow runs cleanly on Opportunity'],
              functionalRequirements: ['Create Broken_Flow metadata'],
              nonFunctionalRequirements: [],
              affectedDomains: ['flow'],
              edgeCases: [],
              assumptions: [],
              openQuestions: [],
              designDecisions: [],
              architectPrompt: 'Design and create Broken_Flow.flow-meta.xml on Opportunity.',
            });
          }
          if (meta?.role === 'architect') {
            return JSON.stringify({
              architectureSummary: 'Single record-triggered flow on Opportunity.',
              complexity: 'low',
              complexityRationale: 'Simple declarative flow.',
              suggestedBranchName: 'feat/SF-303-broken-flow',
              detectedMockingPattern: 'Declarative',
              existingFilesToRetrieve: [],
              openQuestions: [],
              designDecisions: [],
              developerPackages: [
                {
                  id: 'wp-flow',
                  specialty: 'salesforce-flow',
                  title: 'Broken Flow',
                  instructions: 'Write Broken_Flow.flow-meta.xml.',
                  allowedFiles: ['force-app/main/default/flows/Broken_Flow.flow-meta.xml'],
                  dependsOn: [],
                },
              ],
              testPackages: [],
            });
          }
          if (meta?.role === 'developer') {
            const loadSkill = tools.find((t) => t.name === 'load_skill')!;
            await loadSkill.execute({ skillName: 'flows' });
            const writeTool = tools.find((t) => t.name === 'write_project_file')!;
            // Deliberately keep writing malformed XML missing <status> across all retries
            await writeTool.execute({
              filePath: 'force-app/main/default/flows/Broken_Flow.flow-meta.xml',
              overwriteExisting: true,
              content: '<Flow xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion></Flow>',
            });
            return JSON.stringify({
              packageId: 'wp-flow',
              status: 'completed',
              summary: 'Wrote flow.',
              filesWritten: ['force-app/main/default/flows/Broken_Flow.flow-meta.xml'],
              entryPoints: ['Broken_Flow'],
              mockableCollaborators: [],
              fixedClaims: [],
              blockers: [],
            });
          }
          throw new Error(`Unexpected role ${meta?.role} — pipeline should have stopped before Tester/Reviewer`);
        },
      };

      await assert.rejects(
        () => runHarnessPipeline('Create Broken Flow', adapter, { forceSpecToPr: true }),
        /did not pass after 2 cycles/i
      );

      assert.ok(capturedSpecId);
      const saved = await loadSpecSession(repo.ws, capturedSpecId!);
      assert.equal(saved.status, 'failed');
    } finally {
      if (prevSpecs === undefined) delete process.env.BILLES_SPECS_ROOT;
      else process.env.BILLES_SPECS_ROOT = prevSpecs;
      await repo.cleanup();
      await fs.rm(tmpSpecs, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('Stress 4: Worktree isolation keeps primary branch untouched and supports time-travel resume from reviewer', async () => {
    const tmpSpecs = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-stress-specs4-'));
    const prevSpecs = process.env.BILLES_SPECS_ROOT;
    process.env.BILLES_SPECS_ROOT = tmpSpecs;
    const repo = await initSfdxGitRepo({ multiPackage: false, withBareRemote: true });
    let capturedSpecId: string | undefined;
    let devCalls = 0;

    try {
      const adapter: IdeHostAdapter = {
        workspaceRoot: repo.ws,
        baseBranch: 'main',
        useWorktrees: true,
        streamText: () => {},
        reportProgress: () => {},
        onSpecUpdated: (s) => {
          capturedSpecId = s.id;
        },
        requestApproval: async (title) => !title.toLowerCase().includes('deploy'),
        requestReviewGate: async (title) =>
          title.toLowerCase().includes('deployment') ? { action: 'cancel' } : { action: 'approve' },
        promptInput: async (_t, _d, opts) => opts?.defaultValue ?? 'feat/SF-404-wt',
        generateCompletion: async (messages, tools, _tier, meta) => {
          if (meta?.role === 'business-developer') {
            return JSON.stringify({
              featureTitle: 'Worktree Account Helper',
              businessSummary: 'Helper class.',
              userStory: 'As dev I want a helper.',
              acceptanceCriteria: ['Helper returns 42'],
              functionalRequirements: ['Create AccountAnswerHelper'],
              nonFunctionalRequirements: [],
              affectedDomains: ['apex'],
              edgeCases: [],
              assumptions: [],
              openQuestions: [],
              designDecisions: [],
              architectPrompt: 'Create AccountAnswerHelper',
            });
          }
          if (meta?.role === 'architect') {
            return JSON.stringify({
              architectureSummary: 'Single Apex helper.',
              complexity: 'low',
              complexityRationale: 'One class.',
              suggestedBranchName: 'feat/SF-404-wt',
              detectedMockingPattern: 'Assert',
              existingFilesToRetrieve: [],
              openQuestions: [],
              designDecisions: [],
              developerPackages: [
                {
                  id: 'wp-ans',
                  specialty: 'apex-backend',
                  title: 'Answer Helper',
                  instructions: 'Create AccountAnswerHelper.',
                  allowedFiles: [
                    'force-app/main/default/classes/AccountAnswerHelper.cls',
                    'force-app/main/default/classes/AccountAnswerHelper.cls-meta.xml',
                  ],
                  dependsOn: [],
                },
              ],
              testPackages: [],
            });
          }
          if (meta?.role === 'developer') {
            devCalls++;
            const writeTool = tools.find((t) => t.name === 'write_project_file')!;
            await writeTool.execute({
              filePath: 'force-app/main/default/classes/AccountAnswerHelper.cls',
              content: 'public with sharing class AccountAnswerHelper { public static Integer answer() { return 42; } }',
            });
            await writeTool.execute({
              filePath: 'force-app/main/default/classes/AccountAnswerHelper.cls-meta.xml',
              content:
                '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
            });
            return JSON.stringify({
              packageId: 'wp-ans',
              status: 'completed',
              summary: 'Created AccountAnswerHelper.',
              filesWritten: [
                'force-app/main/default/classes/AccountAnswerHelper.cls',
                'force-app/main/default/classes/AccountAnswerHelper.cls-meta.xml',
              ],
              entryPoints: ['AccountAnswerHelper.answer'],
              mockableCollaborators: [],
              fixedClaims: [],
              blockers: [],
            });
          }
          if (meta?.role === 'tester') {
            const writeTool = tools.find((t) => t.name === 'write_project_file')!;
            await writeTool.execute({
              filePath: 'force-app/main/default/classes/AccountAnswerHelperTest.cls',
              content:
                '@IsTest private class AccountAnswerHelperTest { @IsTest static void testAnswer() { Assert.areEqual(42, AccountAnswerHelper.answer()); } }',
            });
            await writeTool.execute({
              filePath: 'force-app/main/default/classes/AccountAnswerHelperTest.cls-meta.xml',
              content:
                '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
            });
            return JSON.stringify({
              packageId: 'tp-ans',
              passed: true,
              mockingPatternUsed: 'Direct Assert',
              testClassesCreatedOrUpdated: ['force-app/main/default/classes/AccountAnswerHelperTest.cls'],
              cliValidationExecuted: false,
              testsSummary: 'Passed.',
              acceptanceCriteriaCoverage: [
                { criterion: 'Helper returns 42', coveredByTests: ['AccountAnswerHelperTest'], status: 'covered' },
              ],
              defectsForDeveloper: [],
            });
          }
          return JSON.stringify({
            approved: true,
            simplicityAssessment: 'Clean and minimal implementation.',
            securityAndBulkificationAssessment: 'Enforces with sharing.',
            testAndMockingAssessment: 'Uses modern Assert class.',
            summary: 'Approved cleanly after worktree verification.',
            issues: [],
          });
        },
      };

      await runHarnessPipeline('Create AccountAnswerHelper', adapter, { useWorktrees: true });

      // Primary workspace must remain untouched on main
      assert.equal(await getCurrentBranch(repo.ws), 'main');
      assert.ok(capturedSpecId);
      const saved = await loadSpecSession(repo.ws, capturedSpecId!);
      assert.equal(saved.status, 'completed');
      assert.ok(saved.worktreePath);
      assert.equal(devCalls, 1);

      // Now time-travel resume directly from reviewer — developer must NOT re-run
      let resumeReviewCalls = 0;
      const resumeAdapter: IdeHostAdapter = {
        ...adapter,
        workspaceRoot: repo.ws,
        generateCompletion: async (_m, _t, _tier, meta) => {
          assert.equal(meta?.role, 'reviewer', `Expected only reviewer to run on resumeFrom=reviewer, got ${meta?.role}`);
          resumeReviewCalls++;
          return JSON.stringify({
            approved: true,
            simplicityAssessment: 'Clean on resume.',
            securityAndBulkificationAssessment: 'With sharing.',
            testAndMockingAssessment: 'Modern Assert.',
            summary: 'Re-approved cleanly on resume.',
            issues: [],
          });
        },
      };
      await runHarnessPipeline('', resumeAdapter, {
        resumeSpecId: capturedSpecId,
        resumeFrom: 'reviewer',
        useWorktrees: true,
      });
      assert.equal(resumeReviewCalls, 1);
      assert.equal(devCalls, 1);

      if (saved.worktreePath) {
        await execGit(['worktree', 'remove', '--force', saved.worktreePath], repo.ws).catch(() => {});
        await fs.rm(saved.worktreePath, { recursive: true, force: true }).catch(() => {});
      }
    } finally {
      if (prevSpecs === undefined) delete process.env.BILLES_SPECS_ROOT;
      else process.env.BILLES_SPECS_ROOT = prevSpecs;
      await repo.cleanup();
      await fs.rm(tmpSpecs, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('Stress 5: Enforces Salesforce role & sandbox guards (SharedSandbox, forbidTestClasses, writePrerequisites, SeeAllData, System.assert)', async () => {
    const { createScopedTools } = await import('../src/tools/scopedFileTools');
    const repo = await initSfdxGitRepo({ multiPackage: true });
    try {
      const flowRel = 'core-app/main/default/flows/Order_Flow.flow-meta.xml';
      const unretFlowRel = 'core-app/main/default/flows/Unretrieved_Flow.flow-meta.xml';
      await fs.mkdir(path.dirname(path.join(repo.ws, flowRel)), { recursive: true });
      await fs.writeFile(
        path.join(repo.ws, flowRel),
        '<Flow xmlns="http://soap.sforce.com/2006/04/metadata"><status>Draft</status></Flow>',
        'utf-8'
      );
      await fs.writeFile(
        path.join(repo.ws, unretFlowRel),
        '<Flow xmlns="http://soap.sforce.com/2006/04/metadata"><status>Draft</status></Flow>',
        'utf-8'
      );

      const loadedSkills = new Set<string>();
      const retrieved = new Set<string>([flowRel]);
      const devTools = createScopedTools(
        repo.ws,
        [flowRel, unretFlowRel, 'core-app/main/default/classes/BadDevTest.cls'],
        { requireRetrieveBeforeModify: true, retrievedFiles: retrieved },
        {
          forbidTestClasses: true,
          writePrerequisites: {
            extensions: ['.flow-meta.xml'],
            requiredAnySkill: ['flows', 'automation-flow-generate'],
            loadedReferences: new Set(),
            loadedSkills,
          },
        }
      );

      const devWrite = devTools.find((t) => t.name === 'write_project_file')!;
      const devEdit = devTools.find((t) => t.name === 'edit_project_file')!;
      const loadSkill = devTools.find((t) => t.name === 'load_skill')!;

      // 1. Developer cannot write @IsTest class
      await assert.rejects(
        () =>
          devWrite.execute({
            filePath: 'core-app/main/default/classes/BadDevTest.cls',
            content: '@IsTest private class BadDevTest {}',
          }),
        /TEST OWNERSHIP GUARD/
      );

      // 2. SharedSandbox guard blocks unretrieved Flow edit, allows retrieved Flow after skill load
      await assert.rejects(
        () =>
          devEdit.execute({
            filePath: unretFlowRel,
            target: '<status>Draft</status>',
            replacement: '<status>Active</status>',
          }),
        /SHARED SANDBOX GUARD/
      );

      await assert.rejects(
        () =>
          devEdit.execute({
            filePath: flowRel,
            target: '<status>Draft</status>',
            replacement: '<status>Active</status>',
          }),
        /WRITE PREREQUISITE GUARD/
      );

      await loadSkill.execute({ skillName: 'flows' });
      const editOk = (await devEdit.execute({
        filePath: flowRel,
        target: '<status>Draft</status>',
        replacement: '<status>Active</status>',
      })) as { status: string };
      assert.equal(editOk.status, 'edited');

      // 3. Tester cannot use SeeAllData=true or deprecated System.assertEquals
      const testerTools = createScopedTools(
        repo.ws,
        ['core-app/main/default/classes/OrderTest.cls'],
        undefined,
        { forbidDeprecatedTestPatterns: true }
      );
      const testWrite = testerTools.find((t) => t.name === 'write_project_file')!;
      await assert.rejects(
        () =>
          testWrite.execute({
            filePath: 'core-app/main/default/classes/OrderTest.cls',
            content: '@IsTest(SeeAllData=true) private class OrderTest { @IsTest static void t() {} }',
          }),
        /SEEALLDATA GUARD/
      );
      await assert.rejects(
        () =>
          testWrite.execute({
            filePath: 'core-app/main/default/classes/OrderTest.cls',
            content: '@IsTest private class OrderTest { @IsTest static void t() { System.assertEquals(1, 1); } }',
          }),
        /MODERN ASSERT GUARD/
      );
    } finally {
      await repo.cleanup();
    }
  });

  it('Stress 6: Structural blocker in multi-package repo triggers Architect auto-replan and preserves all planned deliverables', async () => {
    const tmpSpecs = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-stress-specs6-'));
    const prevSpecs = process.env.BILLES_SPECS_ROOT;
    process.env.BILLES_SPECS_ROOT = tmpSpecs;
    const repo = await initSfdxGitRepo({ multiPackage: true });
    let capturedSpecId: string | undefined;
    let architectCalls = 0;
    let devCalls = 0;

    try {
      const adapter: IdeHostAdapter = {
        workspaceRoot: repo.ws,
        baseBranch: 'main',
        streamText: () => {},
        reportProgress: () => {},
        onSpecUpdated: (s) => {
          capturedSpecId = s.id;
        },
        requestApproval: async (title) => !title.toLowerCase().includes('deploy'),
        requestReviewGate: async (title) =>
          title.toLowerCase().includes('deployment') ? { action: 'cancel' } : { action: 'approve' },
        promptInput: async (t, _d, opts) => {
          if (t.includes('Development Org')) return 'Skip org validation (offline workspace mode)';
          return opts?.defaultValue ?? 'feat/SF-606-replan';
        },
        generateCompletion: async (messages, tools, _tier, meta) => {
          if (meta?.role === 'business-developer') {
            return JSON.stringify({
              featureTitle: 'Multi-Package Sales Selector Update',
              businessSummary: 'Extend SalesSelector and CoreService across packages.',
              userStory: 'As a sales rep I want account tiers synced.',
              acceptanceCriteria: ['SalesSelector exposes queryByTier', 'CoreService updates accounts'],
              functionalRequirements: ['Update CoreService and SalesSelector'],
              nonFunctionalRequirements: [],
              affectedDomains: ['apex'],
              edgeCases: [],
              assumptions: [],
              openQuestions: [],
              designDecisions: [],
              architectPrompt: 'Design CoreService across core-app and sales-app.',
            });
          }

          if (meta?.role === 'architect') {
            architectCalls++;
            if (architectCalls === 1) {
              return JSON.stringify({
                architectureSummary: 'Initial plan across core-app and sales-app.',
                complexity: 'medium',
                complexityRationale: 'Two packages.',
                suggestedBranchName: 'feat/SF-606-replan',
                detectedMockingPattern: 'Assert',
                existingFilesToRetrieve: [],
                openQuestions: [],
                designDecisions: [],
                developerPackages: [
                  {
                    id: 'wp-core-svc',
                    specialty: 'apex-backend',
                    title: 'Core Service',
                    instructions: 'Implement CoreTierService.',
                    allowedFiles: [
                      'core-app/main/default/classes/CoreTierService.cls',
                      'core-app/main/default/classes/CoreTierService.cls-meta.xml',
                    ],
                    dependsOn: [],
                  },
                  {
                    id: 'wp-extra-util',
                    specialty: 'apex-backend',
                    title: 'Extra Utility',
                    instructions: 'Implement CoreFormatter.',
                    allowedFiles: [
                      'core-app/main/default/classes/CoreFormatter.cls',
                      'core-app/main/default/classes/CoreFormatter.cls-meta.xml',
                    ],
                    dependsOn: [],
                  },
                ],
                testPackages: [],
              });
            }

            // Re-plan: Architect adds SalesSelector to wp-core-svc AND attempts to drop wp-extra-util;
            // preserveSpecDeliverablesOnReplan must restore wp-extra-util!
            return JSON.stringify({
              architectureSummary: 'Replanned with SalesSelector.',
              complexity: 'medium',
              complexityRationale: 'Expanded scope.',
              suggestedBranchName: 'feat/SF-606-replan',
              detectedMockingPattern: 'Assert',
              existingFilesToRetrieve: [],
              openQuestions: [],
              designDecisions: [],
              developerPackages: [
                {
                  id: 'wp-core-svc',
                  specialty: 'apex-backend',
                  title: 'Core Service',
                  instructions: 'Implement CoreTierService and update SalesSelector.',
                  allowedFiles: [
                    'core-app/main/default/classes/CoreTierService.cls',
                    'core-app/main/default/classes/CoreTierService.cls-meta.xml',
                    'sales-app/main/default/classes/SalesSelector.cls',
                  ],
                  dependsOn: [],
                },
              ],
              testPackages: [],
            });
          }

          if (meta?.role === 'developer') {
            devCalls++;
            const writeTool = tools.find((t) => t.name === 'write_project_file')!;
            const editTool = tools.find((t) => t.name === 'edit_project_file')!;
            const metaXml =
              '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>';

            if (meta?.packageId === 'wp-core-svc' && devCalls <= 2) {
              // Report structural file-scope blocker outside force-app/ (in sales-app/)
              return JSON.stringify({
                packageId: 'wp-core-svc',
                status: 'blocked',
                summary: 'Need write scope for sales-app/main/default/classes/SalesSelector.cls.',
                filesWritten: [],
                entryPoints: [],
                mockableCollaborators: [],
                fixedClaims: [],
                blockers: [
                  {
                    id: 'blk-1',
                    category: 'file-scope',
                    question: 'Need write access to SalesSelector.cls in sales-app.',
                    blockingFiles: ['sales-app/main/default/classes/SalesSelector.cls'],
                    suggestedResolution: 'Add SalesSelector.cls to wp-core-svc.allowedFiles.',
                  },
                ],
              });
            }

            if (meta?.packageId === 'wp-extra-util') {
              await writeTool.execute({
                filePath: 'core-app/main/default/classes/CoreFormatter.cls',
                content: 'public with sharing class CoreFormatter { public static String fmt(String s) { return s; } }',
              });
              await writeTool.execute({
                filePath: 'core-app/main/default/classes/CoreFormatter.cls-meta.xml',
                content: metaXml,
              });
              return JSON.stringify({
                packageId: 'wp-extra-util',
                status: 'completed',
                summary: 'Created CoreFormatter.',
                filesWritten: [
                  'core-app/main/default/classes/CoreFormatter.cls',
                  'core-app/main/default/classes/CoreFormatter.cls-meta.xml',
                ],
                entryPoints: ['CoreFormatter.fmt'],
                mockableCollaborators: [],
                fixedClaims: [],
                blockers: [],
              });
            }

            await writeTool.execute({
              filePath: 'core-app/main/default/classes/CoreTierService.cls',
              content: 'public with sharing class CoreTierService { public static Integer run() { return SalesSelector.getAll().size(); } }',
            });
            await writeTool.execute({
              filePath: 'core-app/main/default/classes/CoreTierService.cls-meta.xml',
              content: metaXml,
            });
            await editTool.execute({
              filePath: 'sales-app/main/default/classes/SalesSelector.cls',
              target: 'public static List<Account> getAll() { return new List<Account>(); }',
              replacement: 'public static List<Account> getAll() { return [SELECT Id FROM Account LIMIT 10]; }',
            });
            return JSON.stringify({
              packageId: 'wp-core-svc',
              status: 'completed',
              summary: 'Implemented CoreTierService and updated SalesSelector.',
              filesWritten: [
                'core-app/main/default/classes/CoreTierService.cls',
                'core-app/main/default/classes/CoreTierService.cls-meta.xml',
                'sales-app/main/default/classes/SalesSelector.cls',
              ],
              entryPoints: ['CoreTierService.run'],
              mockableCollaborators: ['SalesSelector'],
              fixedClaims: [],
              blockers: [],
            });
          }

          if (meta?.role === 'tester') {
            const writeTool = tools.find((t) => t.name === 'write_project_file')!;
            const isExtra = messages.some((m) => m.content.includes('tp-extra-util'));
            const clsName = isExtra ? 'CoreFormatterTest' : 'CoreTierServiceTest';
            const clsPath = `core-app/main/default/classes/${clsName}.cls`;
            await writeTool.execute({
              filePath: clsPath,
              overwriteExisting: true,
              content: `@IsTest private class ${clsName} { @IsTest static void t() { Assert.isTrue(true); } }`,
            });
            await writeTool.execute({
              filePath: `${clsPath}-meta.xml`,
              overwriteExisting: true,
              content:
                '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
            });
            return JSON.stringify({
              packageId: isExtra ? 'tp-extra-util' : 'tp-core-svc',
              passed: true,
              mockingPatternUsed: 'Direct Assert',
              testClassesCreatedOrUpdated: [clsPath],
              cliValidationExecuted: false,
              testsSummary: 'Passed.',
              acceptanceCriteriaCoverage: [
                { criterion: 'SalesSelector exposes queryByTier', coveredByTests: [clsName], status: 'covered' },
              ],
              defectsForDeveloper: [],
            });
          }

          return JSON.stringify({
            approved: true,
            simplicityAssessment: 'Clean multi-package implementation.',
            securityAndBulkificationAssessment: 'Enforces with sharing.',
            testAndMockingAssessment: 'Modern Assert used.',
            summary: 'Approved after auto-replan.',
            issues: [],
          });
        },
      };

      await runHarnessPipeline('Update SalesSelector and CoreTierService', adapter);
      assert.equal(architectCalls, 3, 'Architect should run initial plan + blocker analysis + replanAffectedWorkPackages');
      assert.ok(capturedSpecId);
      const saved = await loadSpecSession(repo.ws, capturedSpecId!);
      assert.equal(saved.status, 'completed');
      // Verify both wp-core-svc (with expanded SalesSelector.cls) and restored wp-extra-util survived replan!
      assert.equal(saved.plan?.developerPackages.length, 2);
      const corePkg = saved.plan?.developerPackages.find((p) => p.id === 'wp-core-svc');
      assert.ok(corePkg?.allowedFiles.includes('sales-app/main/default/classes/SalesSelector.cls'));
      assert.ok(saved.plan?.developerPackages.some((p) => p.id === 'wp-extra-util'));
    } finally {
      if (prevSpecs === undefined) delete process.env.BILLES_SPECS_ROOT;
      else process.env.BILLES_SPECS_ROOT = prevSpecs;
      await repo.cleanup();
      await fs.rm(tmpSpecs, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('Stress 7: Auto-fetches stale local main on branch creation and merges new origin/main commits before push', async () => {
    const repo = await initSfdxGitRepo({ multiPackage: false, withBareRemote: true });
    const teammateWs = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-teammate-'));
    try {
      // Teammate clones bare remote (main branch) and pushes a new commit to origin/main
      await execGit(['clone', '-b', 'main', repo.remoteDir!, '.'], teammateWs);
      await execGit(['config', 'user.email', 'teammate@example.com'], teammateWs);
      await execGit(['config', 'user.name', 'Teammate'], teammateWs);
      const teammateCls = path.join(teammateWs, 'force-app', 'main', 'default', 'classes', 'TeammateHelper.cls');
      await fs.writeFile(teammateCls, 'public with sharing class TeammateHelper {}', 'utf-8');
      await execGit(['add', '.'], teammateWs);
      await execGit(['commit', '-m', 'feat: teammate helper on main'], teammateWs);
      await execGit(['push', 'origin', 'main'], teammateWs);

      // Local repo's main is behind origin/main; createFeatureBranch must auto-fetch and include TeammateHelper.cls
      await createFeatureBranch(repo.ws, 'main', 'feat/SF-707-sync-test');
      const teammateFileInFeature = await fs
        .access(path.join(repo.ws, 'force-app', 'main', 'default', 'classes', 'TeammateHelper.cls'))
        .then(() => true)
        .catch(() => false);
      assert.equal(teammateFileInFeature, true, 'New feature branch must include latest origin/main commits');

      // While feature branch works on FeatureHelper.cls, teammate pushes ANOTHER commit to origin/main
      const teammateCls2 = path.join(teammateWs, 'force-app', 'main', 'default', 'classes', 'TeammateHelper2.cls');
      await fs.writeFile(teammateCls2, 'public with sharing class TeammateHelper2 {}', 'utf-8');
      await execGit(['add', '.'], teammateWs);
      await execGit(['commit', '-m', 'feat: teammate helper 2 on main'], teammateWs);
      await execGit(['push', 'origin', 'main'], teammateWs);

      const featureCls = 'force-app/main/default/classes/FeatureHelper.cls';
      await fs.writeFile(path.join(repo.ws, featureCls), 'public with sharing class FeatureHelper {}', 'utf-8');

      const pushRes = await commitAndPushBranch(
        repo.ws,
        'feat/SF-707-sync-test',
        'feat: add FeatureHelper',
        [featureCls],
        { baseBranch: 'main', syncBaseBranch: 'merge' }
      );
      assert.equal(pushRes.pushed, true);
      assert.equal(pushRes.baseSync?.synced, true);
      assert.equal(pushRes.baseSync?.conflict, false);

      // Feature branch now contains both FeatureHelper.cls and TeammateHelper2.cls
      await fs.access(path.join(repo.ws, 'force-app', 'main', 'default', 'classes', 'TeammateHelper2.cls'));
    } finally {
      await fs.rm(teammateWs, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      await repo.cleanup();
    }
  });
});
