import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { SfCodeAnalyzerToolConfigSchema, ValidationConfigSchema } from '../src/config/schemas/qualityConfig';
import { createSwarmPlanSchema } from '../src/config/schemas/swarmPlan';
import { buildCodebaseFingerprint } from '../src/core/codebaseFingerprint';
import {
  buildLocalDependencyGraph,
  clearDependencyGraphCache,
  computeBlastRadius,
  formatBlastRadiusForPrompt,
  MetadataDependencyGraph,
} from '../src/core/dependencyGraph';
import { routeFailuresToPackages } from '../src/core/gates/errorRouter';
import { evaluateValidationCoverageFailures } from '../src/core/gates/salesforceValidationGate';
import {
  filterCompanionMetaFiles,
  inferMetadataComponentSpec,
  retrieveExistingFilesFromSharedSandbox,
} from '../src/core/gates/sharedSandboxRetrieveGate';
import {
  createRollbackSnapshot,
  executeRollbackSnapshot,
  getRollbackDir,
} from '../src/core/rollbackSnapshot';
import {
  findCheckpointForTarget,
  getCheckpointsDir,
  restoreStepCheckpoint,
  saveStepCheckpoint,
} from '../src/core/checkpointStore';
import { runLocalMetadataPreflightGate } from '../src/core/gates/localMetadataPreflightGate';
import { formatPrBodyWithinLimit } from '../src/core/prHandoffPack';
import { isStructuralArchitectureBlocker } from '../src/core/stages/blockerResolutionStage';
import { synthesizeTestPackagesFromDeveloperOutput } from '../src/core/stages/coordinatorStage';
import { compactMessagesForTokenBudget } from '../src/core/stages/pipelineHelpers';
import { tryResolveSalesforceXmlMergeConflict } from '../src/tools/gitTools';
import { createScopedTools } from '../src/tools/scopedFileTools';
import { createSfCliTool } from '../src/tools/sfCliTool';
import { compressDeployValidationResult } from '../src/tools/sfOutputFormatter';
import { expandValidationScopeWithApexDependencies } from '../src/tools/validationScope';
import { analyzeApexAst } from '../src/utils/apexAst';
import { buildPackageXmlFromSpecs, resolveSourceDirsOrManifestArgs } from '../src/utils/sfdxProject';

describe('Enterprise Salesforce SDD scalability', () => {
  it('buildCodebaseFingerprint scans past 1,500 files without dropping triggers', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-fp-'));
    try {
      await fs.writeFile(
        path.join(tmp, 'sfdx-project.json'),
        JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
      );
      const fieldsDir = path.join(tmp, 'force-app', 'main', 'default', 'objects', 'Account', 'fields');
      const triggersDir = path.join(tmp, 'force-app', 'main', 'default', 'triggers');
      await fs.mkdir(fieldsDir, { recursive: true });
      await fs.mkdir(triggersDir, { recursive: true });

      // Create 1,600 field metadata files so any 1,500-file cap would miss triggers
      await Promise.all(
        Array.from({ length: 1600 }, (_, i) =>
          fs.writeFile(path.join(fieldsDir, `Field_${i}__c.field-meta.xml`), '<CustomField/>')
        )
      );
      await fs.writeFile(
        path.join(triggersDir, 'ZZ_AccountTrigger.trigger'),
        'trigger ZZ_AccountTrigger on Account (before insert) { new TriggerHandler().run(); }'
      );

      const fp = await buildCodebaseFingerprint(tmp);
      assert.ok(fp.triggersBySObject.Account?.some((t) => t.includes('ZZ_AccountTrigger')));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('synthesizeTestPackagesFromDeveloperOutput handles >500 classes and multi-package dirs', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-coord-'));
    try {
      const salesClasses = path.join(tmp, 'sales-app', 'main', 'default', 'classes');
      await fs.mkdir(salesClasses, { recursive: true });
      await Promise.all(
        Array.from({ length: 550 }, (_, i) =>
          fs.writeFile(path.join(salesClasses, `Class_${String(i).padStart(4, '0')}.cls`), 'public class X {}')
        )
      );
      await fs.writeFile(path.join(salesClasses, 'ZetaService_Test.cls'), '@IsTest private class ZetaService_Test {}');

      const testPkgs = await synthesizeTestPackagesFromDeveloperOutput({
        workspaceRoot: tmp,
        packagePrefixes: ['force-app/', 'sales-app/'],
        plan: {
          complexity: 'medium',
          rationale: 'multi-pkg',
          suggestedBranchName: 'feat/zeta',
          existingFilesToRetrieve: [],
          developerPackages: [
            {
              id: 'wp-1',
              title: 'Zeta Service',
              specialty: 'apex-backend',
              instructions: 'Implement ZetaService',
              allowedFiles: [
                'sales-app/main/default/classes/ZetaService.cls',
                'sales-app/main/default/classes/ZetaService.cls-meta.xml',
              ],
              dependsOn: [],
              complexity: 'low',
            },
          ],
          testPackages: [],
        },
        handovers: [],
        workedFilesByPackage: new Map(),
      });

      assert.equal(testPkgs.length, 1);
      assert.deepEqual(testPkgs[0].testClassNames, ['ZetaService_Test']);
      assert.ok(testPkgs[0].allowedFiles.some((f) => f.startsWith('sales-app/main/default/classes/ZetaService_Test.cls')));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('computeBlastRadius propagates multi-hop callers and tests without SObject explosion', () => {
    const graph: MetadataDependencyGraph = {
      nodes: new Map([
        ['ApexClass:ServiceA', { id: 'ApexClass:ServiceA', name: 'ServiceA', kind: 'ApexClass', filePath: 'force-app/main/default/classes/ServiceA.cls' }],
        ['ApexClass:CallerB', { id: 'ApexClass:CallerB', name: 'CallerB', kind: 'ApexClass', filePath: 'force-app/main/default/classes/CallerB.cls' }],
        ['ApexClass:ControllerC', { id: 'ApexClass:ControllerC', name: 'ControllerC', kind: 'ApexClass', filePath: 'force-app/main/default/classes/ControllerC.cls' }],
        ['ApexClass:ControllerC_Test', { id: 'ApexClass:ControllerC_Test', name: 'ControllerC_Test', kind: 'ApexClass', isTestClass: true, filePath: 'force-app/main/default/classes/ControllerC_Test.cls' }],
      ]),
      edges: [
        { from: 'ApexClass:CallerB', to: 'ApexClass:ServiceA', kind: 'calls' },
        { from: 'ApexClass:ControllerC', to: 'ApexClass:CallerB', kind: 'calls' },
        { from: 'ApexClass:ControllerC_Test', to: 'ApexClass:ControllerC', kind: 'tests' },
      ],
    };

    const blast = computeBlastRadius(graph, ['ServiceA']);
    assert.ok(blast.callers.includes('CallerB'));
    assert.ok(blast.callers.includes('ControllerC'));
    assert.ok(blast.impactedTestClasses.includes('ControllerC_Test'));
  });

  it('buildLocalDependencyGraph caches repeated calls for unchanged workspace', async () => {
    clearDependencyGraphCache();
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-cache-'));
    try {
      await fs.writeFile(
        path.join(tmp, 'sfdx-project.json'),
        JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
      );
      const clsDir = path.join(tmp, 'force-app', 'main', 'default', 'classes');
      await fs.mkdir(clsDir, { recursive: true });
      await fs.writeFile(path.join(clsDir, 'Alpha.cls'), 'public class Alpha {}');

      const g1 = await buildLocalDependencyGraph(tmp);
      const g2 = await buildLocalDependencyGraph(tmp);
      assert.equal(g1.nodes.has('ApexClass:Alpha'), true);
      assert.equal(g2.nodes.has('ApexClass:Alpha'), true);
    } finally {
      clearDependencyGraphCache();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('inferMetadataComponentSpec supports enterprise metadata types', () => {
    assert.equal(inferMetadataComponentSpec('force-app/main/default/profiles/Admin.profile-meta.xml'), 'Profile:Admin');
    assert.equal(inferMetadataComponentSpec('force-app/main/default/objects/Account/recordTypes/Enterprise.recordType-meta.xml'), 'RecordType:Account.Enterprise');
    assert.equal(inferMetadataComponentSpec('force-app/main/default/labels/CustomLabels.labels-meta.xml'), 'CustomLabels:CustomLabels');
    assert.equal(inferMetadataComponentSpec('force-app/main/default/quickActions/Account.NewNote.quickAction-meta.xml'), 'QuickAction:Account.NewNote');
    assert.equal(inferMetadataComponentSpec('force-app/main/default/messageChannels/OrderUpdate.messageChannel-meta.xml'), 'LightningMessageChannel:OrderUpdate');
    assert.equal(inferMetadataComponentSpec('force-app/main/default/sharingRules/Account.sharingRules-meta.xml'), 'SharingRules:Account');
    assert.equal(inferMetadataComponentSpec('force-app/main/default/namedCredentials/ErpApi.namedCredential-meta.xml'), 'NamedCredential:ErpApi');
  });

  it('expandValidationScopeWithApexDependencies includes Flow -> Apex dependencies when allowed', async () => {
    clearDependencyGraphCache();
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-scope-'));
    try {
      await fs.writeFile(
        path.join(tmp, 'sfdx-project.json'),
        JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
      );
      const flowsDir = path.join(tmp, 'force-app', 'main', 'default', 'flows');
      const clsDir = path.join(tmp, 'force-app', 'main', 'default', 'classes');
      await fs.mkdir(flowsDir, { recursive: true });
      await fs.mkdir(clsDir, { recursive: true });
      await fs.writeFile(
        path.join(flowsDir, 'Order_Flow.flow-meta.xml'),
        '<Flow><actionCalls><actionType>apex</actionType><actionName>OrderInvocable</actionName></actionCalls></Flow>'
      );
      await fs.writeFile(path.join(clsDir, 'OrderInvocable.cls'), 'public class OrderInvocable {}');
      await fs.writeFile(path.join(clsDir, 'OrderInvocable.cls-meta.xml'), '<ApexClass><apiVersion>62.0</apiVersion></ApexClass>');

      const scope = await expandValidationScopeWithApexDependencies({
        workspaceRoot: tmp,
        requestedPaths: ['force-app/main/default/flows/Order_Flow.flow-meta.xml'],
        allowedFiles: [
          'force-app/main/default/flows/Order_Flow.flow-meta.xml',
          'force-app/main/default/classes/OrderInvocable.cls',
          'force-app/main/default/classes/OrderInvocable.cls-meta.xml',
        ],
      });
      assert.ok(scope.validationPaths.includes('force-app/main/default/classes/OrderInvocable.cls'));
      assert.ok(scope.validationPaths.includes('force-app/main/default/classes/OrderInvocable.cls-meta.xml'));
    } finally {
      clearDependencyGraphCache();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('routeFailuresToPackages routes impacted downstream Flow failures to Developer instead of unmapped', () => {
    const depGraph: MetadataDependencyGraph = {
      nodes: new Map([
        ['ApexClass:OrderService', { id: 'ApexClass:OrderService', name: 'OrderService', kind: 'ApexClass', filePath: 'force-app/main/default/classes/OrderService.cls' }],
        ['Flow:Order_AfterSave', { id: 'Flow:Order_AfterSave', name: 'Order_AfterSave', kind: 'Flow', filePath: 'force-app/main/default/flows/Order_AfterSave.flow-meta.xml' }],
      ]),
      edges: [{ from: 'Flow:Order_AfterSave', to: 'ApexClass:OrderService', kind: 'invokes-apex' }],
    };

    const repair = routeFailuresToPackages(
      [
        {
          id: 'wp-1',
          title: 'Order Service',
          specialty: 'apex-backend',
          instructions: 'Update OrderService',
          allowedFiles: ['force-app/main/default/classes/OrderService.cls'],
          dependsOn: [],
          complexity: 'low',
        },
      ],
      [],
      {
        success: false,
        componentFailures: [
          {
            filePath: 'force-app/main/default/flows/Order_AfterSave.flow-meta.xml',
            componentType: 'Flow',
            fullName: 'Order_AfterSave',
            problem: 'Apex action parameter mismatch',
          },
        ],
        testFailures: [],
        coverageWarnings: [],
      },
      [],
      undefined,
      depGraph
    );

    assert.equal(repair.unmappedErrors.length, 0);
    assert.equal(repair.developerPackagesToRerun.length, 1);
    assert.ok(repair.brokenDeveloperPackages.get('wp-1')?.[0].includes('Impacted downstream component failure'));
  });

  it('tryResolveSalesforceXmlMergeConflict combines additive XML permission blocks safely', () => {
    const conflicted = `<?xml version="1.0" encoding="UTF-8"?>
<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">
<<<<<<< ours
    <fieldPermissions>
        <editable>true</editable>
        <field>Account.Tier__c</field>
        <readable>true</readable>
    </fieldPermissions>
=======
    <fieldPermissions>
        <editable>false</editable>
        <field>Account.Score__c</field>
        <readable>true</readable>
    </fieldPermissions>
>>>>>>> theirs
    <label>Sales_Access</label>
</PermissionSet>`;

    const merged = tryResolveSalesforceXmlMergeConflict(conflicted);
    assert.ok(merged);
    assert.ok(merged.includes('Account.Tier__c'));
    assert.ok(merged.includes('Account.Score__c'));
    assert.ok(!merged.includes('<<<<<<<'));

    const nonXmlConflict = `<<<<<<< ours\nreturn a;\n=======\nreturn b;\n>>>>>>> theirs`;
    assert.equal(tryResolveSalesforceXmlMergeConflict(nonXmlConflict), undefined);
  });

  it('compactMessagesForTokenBudget preserves referenced file paths and errors in digest', () => {
    const messages = [
      { role: 'system' as const, content: 'sys' },
      { role: 'user' as const, content: 'task' },
      { role: 'assistant' as const, content: 'Reading AccountService.cls and AccountTrigger.trigger' },
      { role: 'user' as const, content: 'Error: Variable does not exist: tierMap in AccountService.cls' },
      { role: 'assistant' as const, content: 'recent 1' },
      { role: 'user' as const, content: 'recent 2' },
    ];

    const compacted = compactMessagesForTokenBudget(messages, 10, 2);
    assert.equal(compacted.length, 5);
    assert.ok(compacted[2].content.includes('AccountService.cls'));
    assert.ok(compacted[2].content.includes('AccountTrigger.trigger'));
    assert.ok(compacted[2].content.includes('Variable does not exist: tierMap'));
  });

  it('ValidationConfigSchema and SfCodeAnalyzerToolConfigSchema parse new enterprise fields', () => {
    const valCfg = ValidationConfigSchema.parse({
      defaultTestLevelByOrg: { 'uat-sandbox': 'RunLocalTests', 'dev-1': 'RunSpecifiedTests' },
    });
    assert.equal(valCfg.defaultTestLevelByOrg?.['uat-sandbox'], 'RunLocalTests');

    const caCfg = SfCodeAnalyzerToolConfigSchema.parse({
      id: 'sf-ca',
      name: 'SF Code Analyzer',
      preset: 'sf-code-analyzer',
      projectWideContext: true,
    });
    assert.equal(caCfg.projectWideContext, true);
  });

  it('resolveSourceDirsOrManifestArgs switches to package.xml manifest above CLI threshold', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-manifest-'));
    try {
      await fs.writeFile(
        path.join(tmp, 'sfdx-project.json'),
        JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
      );
      const manyFiles = Array.from({ length: 30 }, (_, i) => `force-app/main/default/classes/Svc${i}.cls`);
      const resolved = await resolveSourceDirsOrManifestArgs(tmp, manyFiles);
      try {
        assert.equal(resolved.usedManifest, true);
        assert.equal(resolved.args[0], '--manifest');
        const xml = await fs.readFile(resolved.args[1], 'utf-8');
        assert.ok(xml.includes('<members>Svc0</members>'));
        assert.ok(xml.includes('<members>Svc29</members>'));
        assert.ok(xml.includes('<version>62.0</version>'));
      } finally {
        await resolved.cleanup();
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('list_project_files paginates multi-package dirs and search_project_files scans >2,500 files without ripgrep', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-tools-'));
    try {
      await fs.writeFile(
        path.join(tmp, 'sfdx-project.json'),
        JSON.stringify({
          packageDirectories: [{ path: 'core-app', default: true }, { path: 'sales-app' }],
          sourceApiVersion: '62.0',
        })
      );
      const coreFields = path.join(tmp, 'core-app', 'main', 'default', 'objects', 'Account', 'fields');
      const salesCls = path.join(tmp, 'sales-app', 'main', 'default', 'classes');
      await fs.mkdir(coreFields, { recursive: true });
      await fs.mkdir(salesCls, { recursive: true });

      await Promise.all(
        Array.from({ length: 2600 }, (_, i) =>
          fs.writeFile(path.join(coreFields, `F_${String(i).padStart(4, '0')}__c.field-meta.xml`), '<CustomField/>')
        )
      );
      await fs.writeFile(
        path.join(salesCls, 'EnterpriseQuoteService.cls'),
        'public with sharing class EnterpriseQuoteService { public static String marker() { return "FOUND_PAST_2500"; } }'
      );

      const tools = createScopedTools(tmp, [], undefined, { useRipgrep: false });
      const listTool = tools.find((t) => t.name === 'list_project_files')!;
      const searchTool = tools.find((t) => t.name === 'search_project_files')!;

      const page1 = (await listTool.execute({ maxEntries: 5, offset: 0 })) as {
        count: number;
        truncated?: boolean;
        nextOffset?: number;
        directory: string;
      };
      assert.equal(page1.count, 5);
      assert.equal(page1.truncated, true);
      assert.equal(page1.nextOffset, 5);
      assert.ok(page1.directory.includes('core-app') && page1.directory.includes('sales-app'));

      const searchRes = (await searchTool.execute({ query: 'FOUND_PAST_2500' })) as {
        matchCount: number;
        matches: Array<{ filePath: string }>;
      };
      assert.equal(searchRes.matchCount, 1);
      assert.ok(searchRes.matches[0].filePath.endsWith('EnterpriseQuoteService.cls'));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('sf_cli retrieve blocks broad metadata-type directories like classes/', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-retblock-'));
    try {
      await fs.writeFile(
        path.join(tmp, 'sfdx-project.json'),
        JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
      );
      const sfTool = createSfCliTool(tmp, ['retrieve'], { defaultOrg: 'dev-sbx' });
      await assert.rejects(
        () => sfTool.execute({ operation: 'retrieve', sourceDir: 'force-app/main/default/classes' }),
        /RETRIEVE BLOCKED/
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('isStructuralArchitectureBlocker detects multi-package blocking files outside force-app/', () => {
    const isStruct = isStructuralArchitectureBlocker(
      [
        {
          packageId: 'wp-1',
          status: 'blocked',
          summary: 'Need to update shared selector',
          filesWritten: [],
          entryPoints: [],
          mockableCollaborators: [],
          blockers: [
            {
              category: 'other',
              question: 'Need write access to SalesSelector',
              blockingFiles: ['sales-app/main/default/classes/SalesSelector.cls'],
            },
          ],
        },
      ],
      {
        complexity: 'medium',
        rationale: 'multi-pkg',
        suggestedBranchName: 'feat/sales',
        existingFilesToRetrieve: [],
        developerPackages: [
          {
            id: 'wp-1',
            title: 'Sales Service',
            specialty: 'apex-backend',
            instructions: 'Implement SalesService',
            allowedFiles: ['sales-app/main/default/classes/SalesService.cls'],
            dependsOn: [],
            complexity: 'low',
          },
        ],
        testPackages: [],
      }
    );
    assert.equal(isStruct, true);
  });

  it('buildCodebaseFingerprint preserves >20 SObject triggers and formatBlastRadiusForPrompt caps oversized lists', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-triggers-'));
    try {
      await fs.writeFile(
        path.join(tmp, 'sfdx-project.json'),
        JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
      );
      const triggersDir = path.join(tmp, 'force-app', 'main', 'default', 'triggers');
      await fs.mkdir(triggersDir, { recursive: true });
      await Promise.all(
        Array.from({ length: 25 }, (_, i) =>
          fs.writeFile(
            path.join(triggersDir, `Obj${String(i).padStart(2, '0')}Trigger.trigger`),
            `trigger Obj${String(i).padStart(2, '0')}Trigger on CustomObj${String(i).padStart(2, '0')}__c (before insert) {}`
          )
        )
      );
      const fp = await buildCodebaseFingerprint(tmp);
      assert.ok(fp.promptSection.includes('CustomObj24__c: Obj24Trigger'));

      const blastText = formatBlastRadiusForPrompt({
        seedComponents: ['ApexClass:Core'],
        impactedFiles: Array.from({ length: 75 }, (_, i) => `force-app/main/default/classes/C${i}.cls`),
        callers: Array.from({ length: 50 }, (_, i) => `Caller${i}`),
        callees: [],
        impactedTriggers: [],
        impactedFlows: [],
        impactedValidationRules: [],
        impactedPermissionSets: [],
        impactedTestClasses: [],
        toolingEdgesCount: 0,
      });
      assert.ok(blastText.includes('... (+10 more)'));
      assert.ok(blastText.includes('... (+15 more)'));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('executeRollbackSnapshot generates destructiveChangesPost.xml for newly created components', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-rb-new-'));
    const tmpSpecs = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-rb-specs-'));
    const prevSpecs = process.env.BILLES_SPECS_ROOT;
    process.env.BILLES_SPECS_ROOT = tmpSpecs;
    try {
      await fs.writeFile(
        path.join(tmp, 'sfdx-project.json'),
        JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
      );
      // File does NOT exist on disk before snapshot -> existedBefore: false
      await createRollbackSnapshot(tmp, 'run-new-only', 'dev-sbx', [
        'force-app/main/default/triggers/BrandNewTrigger.trigger',
      ]);
      // Will fail sf CLI execution (no real org) after generating manifests, which we verify
      await executeRollbackSnapshot(tmp, 'run-new-only', { dryRun: true }).catch(() => undefined);
      const rbDir = getRollbackDir(tmp, 'run-new-only');
      const destructiveXml = await fs.readFile(path.join(rbDir, 'destructiveChangesPost.xml'), 'utf-8');
      const emptyPkgXml = await fs.readFile(path.join(rbDir, 'package.xml'), 'utf-8');
      assert.ok(destructiveXml.includes('<members>BrandNewTrigger</members>'));
      assert.ok(destructiveXml.includes('<name>ApexTrigger</name>'));
      assert.ok(!destructiveXml.includes('<version>'));
      assert.ok(emptyPkgXml.includes('<version>62.0</version>'));

      const directSpecXml = buildPackageXmlFromSpecs(['ApexClass:TempCls'], '62.0', { omitVersion: true });
      assert.ok(directSpecXml.includes('<members>TempCls</members>'));
      assert.ok(!directSpecXml.includes('<version>'));
    } finally {
      if (prevSpecs === undefined) delete process.env.BILLES_SPECS_ROOT;
      else process.env.BILLES_SPECS_ROOT = prevSpecs;
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(tmpSpecs, { recursive: true, force: true });
    }
  });

  it('compressDeployValidationResult prioritizes scoped worked-on classes in codeCoverage and detects *Tests plural', () => {
    const unrelatedCoverage = Array.from({ length: 30 }, (_, i) => ({
      name: `UnrelatedOrgClass${i}`,
      numLocations: 100,
      numLocationsNotCovered: 90,
    }));
    const payload = {
      status: 1,
      result: {
        success: false,
        details: {
          componentFailures: [],
          runTestResult: {
            numTestsRun: 31,
            numFailures: 1,
            failures: [
              {
                name: 'OrderServiceTests',
                methodName: 'testCalc',
                message: 'Assertion failed',
                stackTrace: 'Class.OrderServiceTests.testCalc: line 12',
              },
            ],
            codeCoverage: [
              ...unrelatedCoverage,
              {
                name: 'OrderService',
                numLocations: 100,
                numLocationsNotCovered: 30,
              },
            ],
          },
        },
      },
    };

    const compressed = compressDeployValidationResult(payload, {
      scopedFiles: [
        'force-app/main/default/classes/OrderService.cls',
        'force-app/main/default/classes/OrderServiceTests.cls',
      ],
    }) as {
      scopedTestErrorCount?: number;
      testSummary?: { codeCoverage?: Array<{ name: string; coveragePct: number }> };
    };
    assert.equal(compressed.scopedTestErrorCount, 1);
    assert.equal(compressed.testSummary?.codeCoverage?.[0]?.name, 'OrderService');
    assert.equal(compressed.testSummary?.codeCoverage?.[0]?.coveragePct, 70);
  });

  it('formatPrBodyWithinLimit safely truncates oversized PR bodies under GitHub limit', () => {
    const hugeMarkdown = 'x'.repeat(70_000);
    const body = formatPrBodyWithinLimit(hugeMarkdown, '.harness/handoffs/spec-1.md');
    assert.ok(body.length <= 58_000);
    assert.ok(body.includes('.harness/handoffs/spec-1.md'));
  });

  it('saveStepCheckpoint deduplicates >4KB files into blobs/ and restoreStepCheckpoint restores them', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-cp-blob-'));
    const tmpSpecs = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-cp-specs-'));
    const prevSpecs = process.env.BILLES_SPECS_ROOT;
    process.env.BILLES_SPECS_ROOT = tmpSpecs;
    try {
      const xmlDir = path.join(tmp, 'force-app', 'main', 'default', 'permissionsets');
      await fs.mkdir(xmlDir, { recursive: true });
      const bigRel = 'force-app/main/default/permissionsets/BigPerm.permissionset-meta.xml';
      const bigContent = `<PermissionSet><label>Big</label><!-- ${'A'.repeat(6000)} --></PermissionSet>`;
      await fs.writeFile(path.join(tmp, bigRel), bigContent, 'utf-8');

      const session = {
        id: 'spec-blob-1',
        featureTitle: 'Big Perm',
        featureRequest: 'Update BigPerm',
        attachedFiles: [],
        status: 'open' as const,
        currentStage: 'development-and-test' as const,
        createdFiles: [bigRel],
        transcript: 'log',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const cp1 = await saveStepCheckpoint(tmp, session, {
        stage: 'development-and-test',
        role: 'developer',
        packageId: 'wp-1',
      });
      assert.ok(cp1.fileBlobHashes?.[bigRel]);
      assert.equal(cp1.fileSnapshots[bigRel], undefined);

      const blobsDir = path.join(getCheckpointsDir(tmp, session.id), 'blobs');
      const blobFiles = await fs.readdir(blobsDir);
      assert.equal(blobFiles.length, 1);

      // Mutate file on disk, then restore via reverse lookup
      await fs.writeFile(path.join(tmp, bigRel), 'CORRUPTED', 'utf-8');
      const found = await findCheckpointForTarget(tmp, session.id, 'wp-1');
      assert.ok(found);
      await restoreStepCheckpoint(tmp, found);
      const restored = await fs.readFile(path.join(tmp, bigRel), 'utf-8');
      assert.equal(restored, bigContent);
    } finally {
      if (prevSpecs === undefined) delete process.env.BILLES_SPECS_ROOT;
      else process.env.BILLES_SPECS_ROOT = prevSpecs;
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(tmpSpecs, { recursive: true, force: true });
    }
  });

  it('runLocalMetadataPreflightGate catches PermissionSet FLS/CRUD mismatches, Active Flow processType, and >40-char Apex names', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-preflight-'));
    try {
      const permRel = 'force-app/main/default/permissionsets/BadPerm.permissionset-meta.xml';
      const flowRel = 'force-app/main/default/flows/MissingProc.flow-meta.xml';
      const longClsRel = 'force-app/main/default/classes/EnterpriseSuperLongAccountCalculationServiceClassName.cls';
      await fs.mkdir(path.dirname(path.join(tmp, permRel)), { recursive: true });
      await fs.mkdir(path.dirname(path.join(tmp, flowRel)), { recursive: true });
      await fs.mkdir(path.dirname(path.join(tmp, longClsRel)), { recursive: true });

      await fs.writeFile(
        path.join(tmp, permRel),
        '<PermissionSet><label>Bad</label><fieldPermissions><field>Account.Tier__c</field><editable>true</editable><readable>false</readable></fieldPermissions></PermissionSet>'
      );
      await fs.writeFile(path.join(tmp, flowRel), '<Flow><status>Active</status><processType>  </processType></Flow>');
      await fs.writeFile(
        path.join(tmp, longClsRel),
        'public with sharing class EnterpriseSuperLongAccountCalculationServiceClassName {}'
      );

      const res = await runLocalMetadataPreflightGate(tmp, [permRel, flowRel, longClsRel]);
      assert.equal(res.success, false);
      assert.ok(res.failures.some((f) => f.problem.includes('without <readable>true</readable>')));
      assert.ok(res.failures.some((f) => f.problem.includes('empty <processType>')));
      assert.ok(res.failures.some((f) => f.problem.includes('40-character Metadata API limit')));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('filterCompanionMetaFiles preserves declarative -meta.xml files like Flows/Fields/PermSets and retrieve attempts them', async () => {
    const flowRel = 'force-app/main/default/flows/Order_Flow.flow-meta.xml';
    const permRel = 'force-app/main/default/permissionsets/Sales_Perm.permissionset-meta.xml';
    const fieldRel = 'force-app/main/default/objects/Account/fields/Tier__c.field-meta.xml';
    const clsMetaRel = 'force-app/main/default/classes/AccountService.cls-meta.xml';
    const filtered = filterCompanionMetaFiles([flowRel, permRel, fieldRel, clsMetaRel]);
    assert.deepEqual(filtered, [flowRel, permRel, fieldRel]);

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-ent-retmeta-'));
    try {
      await fs.mkdir(path.dirname(path.join(tmp, flowRel)), { recursive: true });
      await fs.writeFile(path.join(tmp, flowRel), '<Flow><status>Active</status></Flow>');
      const tracker = new Set<string>();
      // Must attempt retrieve for the declarative .flow-meta.xml rather than dropping it:
      // throws NamedOrgNotFoundError when `sf` CLI is installed, or records warning/skippedNewOrMissing when `sf` is absent (CI).
      let authErrorThrown = false;
      let fallbackResult: Awaited<ReturnType<typeof retrieveExistingFilesFromSharedSandbox>> | undefined;
      try {
        fallbackResult = await retrieveExistingFilesFromSharedSandbox(tmp, 'nonexistent-org', [flowRel], tracker);
      } catch (err: unknown) {
        authErrorThrown = /authentication error/i.test(err instanceof Error ? err.message : String(err));
        if (!authErrorThrown) throw err;
      }
      if (!authErrorThrown) {
        assert.ok(fallbackResult?.skippedNewOrMissing.includes(flowRel));
        assert.ok((fallbackResult?.warnings.length ?? 0) >= 1);
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('evaluateValidationCoverageFailures flags 0% coverage when no tests ran for required Apex/Trigger', () => {
    const failures = evaluateValidationCoverageFailures([], {
      minCoveragePct: 75,
      requiredApexClasses: ['AccountService'],
      requiredTriggerNames: ['AccountTrigger'],
      testsWereRequested: false,
    });
    assert.equal(failures.length, 2);
    assert.equal(failures[0].coveragePct, 0);
    assert.equal(failures[1].coveragePct, 0);
  });

  it('SwarmPlanSchema accepts uppercase Jira branch names & LWC-only TestPackages, and Coordinator avoids fake Apex tests for LWC', async () => {
    const schema = createSwarmPlanSchema(['force-app/']);
    const parsed = schema.parse({
      architectureSummary: 'LWC account summary card.',
      complexity: 'low',
      complexityRationale: 'UI-only LWC component.',
      suggestedBranchName: 'feat/SF-1234-account-card',
      detectedMockingPattern: 'Jest',
      developerPackages: [
        {
          id: 'wp-lwc',
          specialty: 'lwc-frontend',
          title: 'Account Card LWC',
          instructions: 'Create accountCard LWC bundle.',
          allowedFiles: ['force-app/main/default/lwc/accountCard/accountCard.js'],
          dependsOn: [],
        },
      ],
      testPackages: [
        {
          id: 'tp-lwc',
          title: 'Account Card Jest Tests',
          instructions: 'Write Jest tests for accountCard.',
          targetDeveloperPackages: ['wp-lwc'],
          testClassNames: [],
          allowedFiles: ['force-app/main/default/lwc/accountCard/__tests__/accountCard.test.js'],
        },
      ],
    });
    assert.equal(parsed.suggestedBranchName, 'feat/SF-1234-account-card');

    const synthesized = await synthesizeTestPackagesFromDeveloperOutput({
      plan: { ...parsed, testPackages: [] },
      handovers: [],
      workedFilesByPackage: new Map(),
    });
    assert.equal(synthesized.length, 1);
    assert.deepEqual(synthesized[0].testClassNames, []);
    assert.deepEqual(synthesized[0].allowedFiles, [
      'force-app/main/default/lwc/accountCard/__tests__/accountCard.test.js',
    ]);
  });

  it('analyzeApexAst detects nested SOQL-for-loop headers inside outer loops', () => {
    const apex = `
      public with sharing class NestedLoopService {
        public static void run(List<Id> accountIds) {
          for (Id accId : accountIds) {
            for (Contact c : [SELECT Id FROM Contact WHERE AccountId = :accId]) {
              System.debug(c.Id);
            }
          }
        }
      }
    `;
    const ast = analyzeApexAst(apex);
    assert.ok(ast.soqlInLoopLines.includes(5), `Expected line 5 in soqlInLoopLines, got ${ast.soqlInLoopLines}`);
  });
});
