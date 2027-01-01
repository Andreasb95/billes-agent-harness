import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SwarmPlan } from '../src/config/schemas/swarmPlan';
import {
  buildLocalDependencyGraph,
  clearDependencyGraphCache,
  computeBlastRadius,
  getAdjacencyMaps,
  type MetadataDependencyGraph,
} from '../src/core/dependencyGraph';
import { synthesizeTestPackagesFromDeveloperOutput } from '../src/core/stages/coordinatorStage';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-depgraph-perf-'));
  try {
    await fn(dir);
  } finally {
    clearDependencyGraphCache();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function writeFixture(root: string, relPath: string, content: string): Promise<void> {
  const full = path.join(root, relPath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, 'utf-8');
}

function hasEdge(
  graph: MetadataDependencyGraph,
  from: string,
  to: string,
  kind?: string
): boolean {
  return graph.edges.some(
    (e) => e.from === from && e.to === to && (kind === undefined || e.kind === kind)
  );
}

test('buildLocalDependencyGraph indexes ValidationRule formulas, LWC HTML/helpers, Agentforce chains, Profiles, and __mdt', async () => {
  await withTempDir(async (root) => {
    clearDependencyGraphCache();

    await writeFixture(
      root,
      'sfdx-project.json',
      JSON.stringify({
        packageDirectories: [{ path: 'force-app', default: true }],
        sourceApiVersion: '62.0',
      })
    );

    // 1. Custom field + ValidationRule referencing local custom fields, cross-object field, and __mdt
    await writeFixture(
      root,
      'force-app/main/default/objects/Account/fields/Credit_Limit__c.field-meta.xml',
      `<CustomField xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>Credit_Limit__c</fullName><type>Currency</type></CustomField>`
    );
    await writeFixture(
      root,
      'force-app/main/default/objects/Account/validationRules/Require_Credit_Approval.validationRule-meta.xml',
      `<ValidationRule xmlns="http://soap.sforce.com/2006/04/metadata">
        <fullName>Require_Credit_Approval</fullName>
        <active>true</active>
        <errorConditionFormula>
          AND(
            Credit_Limit__c &gt; 10000,
            ISBLANK(Approval_Code__c),
            Parent_Tier__r.Tier_Level__c = 'Gold',
            NOT($CustomMetadata.Credit_Policy__mdt.Default.Bypass_Check__c)
          )
        </errorConditionFormula>
        <errorMessage>Credit approval required.</errorMessage>
      </ValidationRule>`
    );

    // 2. LWC with HTML child components (<c-credit-badge>, <c-approval-summary>) and helper JS
    await writeFixture(
      root,
      'force-app/main/default/lwc/creditDashboard/creditDashboard.js',
      `import { LightningElement } from 'lwc';
       export default class CreditDashboard extends LightningElement {}`
    );
    await writeFixture(
      root,
      'force-app/main/default/lwc/creditDashboard/creditDashboard.html',
      `<template>
         <c-credit-badge record-id={recordId}></c-credit-badge>
         <c-approval-summary-panel></c-approval-summary-panel>
       </template>`
    );
    await writeFixture(
      root,
      'force-app/main/default/lwc/creditDashboard/creditHelper.js',
      `import getCreditScore from '@salesforce/apex/CreditScoreService.getCreditScore';
       import CREDIT_LIMIT_FIELD from '@salesforce/schema/Account.Credit_Limit__c';
       export { getCreditScore, CREDIT_LIMIT_FIELD };`
    );
    await writeFixture(
      root,
      'force-app/main/default/lwc/creditBadge/creditBadge.js',
      `import { LightningElement } from 'lwc';
       export default class CreditBadge extends LightningElement {}`
    );

    // 3. Agentforce chain: GenAiPlanner -> GenAiPlugin -> GenAiFunction -> ApexClass + GenAiPromptTemplate
    await writeFixture(
      root,
      'force-app/main/default/genAiPlanners/Credit_Agent.genAiPlanner-meta.xml',
      `<GenAiPlanner xmlns="http://soap.sforce.com/2006/04/metadata">
        <genAiPlugins>
          <genAiPluginName>Credit_Review_Topic</genAiPluginName>
        </genAiPlugins>
      </GenAiPlanner>`
    );
    await writeFixture(
      root,
      'force-app/main/default/genAiPlugins/Credit_Review_Topic.genAiPlugin-meta.xml',
      `<GenAiPlugin xmlns="http://soap.sforce.com/2006/04/metadata">
        <genAiFunctions>
          <functionName>Evaluate_Credit_Action</functionName>
        </genAiFunctions>
      </GenAiPlugin>`
    );
    await writeFixture(
      root,
      'force-app/main/default/genAiFunctions/Evaluate_Credit_Action.genAiFunction-meta.xml',
      `<GenAiFunction xmlns="http://soap.sforce.com/2006/04/metadata">
        <invocationTarget>CreditScoreService</invocationTarget>
        <invocationTargetType>apex</invocationTargetType>
      </GenAiFunction>`
    );
    await writeFixture(
      root,
      'force-app/main/default/genAiPromptTemplates/Credit_Summary_Prompt.genAiPromptTemplate-meta.xml',
      `<GenAiPromptTemplate xmlns="http://soap.sforce.com/2006/04/metadata">
        <relatedEntity>Account</relatedEntity>
        <templateVersions>
          <content>Summarize {!$Input:Account.Credit_Limit__c} using {!$Apex:CreditScoreService.Prompt}.</content>
        </templateVersions>
      </GenAiPromptTemplate>`
    );

    // 4. Apex class referencing __mdt + Flow referencing __mdt + Profile referencing class, object, field
    await writeFixture(
      root,
      'force-app/main/default/classes/CreditScoreService.cls',
      `public with sharing class CreditScoreService {
        public static Decimal getCreditScore(Id accountId) {
          Credit_Policy__mdt cfg = Credit_Policy__mdt.getInstance('Default');
          return cfg != null ? 100 : 0;
        }
      }`
    );
    await writeFixture(
      root,
      'force-app/main/default/flows/Credit_Check_Flow.flow-meta.xml',
      `<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
        <formulas>
          <name>PolicyBypass</name>
          <expression>{!$CustomMetadata.Credit_Policy__mdt.Default.Bypass_Check__c}</expression>
        </formulas>
        <recordLookups>
          <object>Account</object>
        </recordLookups>
      </Flow>`
    );
    await writeFixture(
      root,
      'force-app/main/default/profiles/Sales_Manager.profile-meta.xml',
      `<Profile xmlns="http://soap.sforce.com/2006/04/metadata">
        <classAccesses>
          <apexClass>CreditScoreService</apexClass>
          <enabled>true</enabled>
        </classAccesses>
        <classAccesses>
          <apexClass>DisabledLegacyClass</apexClass>
          <enabled>false</enabled>
        </classAccesses>
        <objectPermissions>
          <object>Account</object>
          <allowRead>true</allowRead>
        </objectPermissions>
        <fieldPermissions>
          <field>Account.Credit_Limit__c</field>
          <readable>true</readable>
          <editable>false</editable>
        </fieldPermissions>
      </Profile>`
    );

    const graph = await buildLocalDependencyGraph(root);

    // Assertions: ValidationRule formula edges
    assert.ok(
      hasEdge(
        graph,
        'ValidationRule:Account.Require_Credit_Approval',
        'CustomField:Account.Credit_Limit__c',
        'references-object'
      ),
      'ValidationRule should link to local custom field Credit_Limit__c'
    );
    assert.ok(
      hasEdge(
        graph,
        'ValidationRule:Account.Require_Credit_Approval',
        'CustomField:Account.Approval_Code__c',
        'references-object'
      ),
      'ValidationRule should link to local custom field Approval_Code__c'
    );
    assert.ok(
      hasEdge(
        graph,
        'ValidationRule:Account.Require_Credit_Approval',
        'SObject:Parent_Tier__c',
        'references-object'
      ),
      'ValidationRule should link to cross-object custom relationship Parent_Tier__c'
    );
    assert.ok(
      hasEdge(
        graph,
        'ValidationRule:Account.Require_Credit_Approval',
        'SObject:Credit_Policy__mdt',
        'references-object'
      ),
      'ValidationRule should link to __mdt referenced in formula'
    );

    // Blast radius from custom field should hit ValidationRule and Profile
    const fieldBlast = computeBlastRadius(graph, [
      'force-app/main/default/objects/Account/fields/Credit_Limit__c.field-meta.xml',
    ]);
    assert.ok(
      fieldBlast.impactedValidationRules.includes('Account.Require_Credit_Approval'),
      'Field blast radius should include ValidationRule referencing the field'
    );
    assert.ok(
      fieldBlast.callers.includes('Sales_Manager'),
      'Field blast radius should include Profile referencing the field'
    );

    // Assertions: LWC HTML child components & helper JS
    assert.ok(
      hasEdge(graph, 'LightningComponentBundle:creditDashboard', 'LightningComponentBundle:creditBadge', 'calls'),
      'LWC HTML <c-credit-badge> should map to camelCase creditBadge'
    );
    assert.ok(
      hasEdge(
        graph,
        'LightningComponentBundle:creditDashboard',
        'LightningComponentBundle:approvalSummaryPanel',
        'calls'
      ),
      'LWC HTML <c-approval-summary-panel> should map to camelCase approvalSummaryPanel'
    );
    assert.ok(
      hasEdge(graph, 'LightningComponentBundle:creditDashboard', 'ApexClass:CreditScoreService', 'imports-apex'),
      'LWC helper JS should link @salesforce/apex import to bundle'
    );
    assert.ok(
      hasEdge(graph, 'LightningComponentBundle:creditDashboard', 'CustomField:Account.Credit_Limit__c', 'references-object'),
      'LWC helper JS should link @salesforce/schema custom field import to bundle'
    );

    // Assertions: Agentforce Planner -> Plugin -> Function -> Apex + PromptTemplate
    assert.ok(
      hasEdge(graph, 'GenAiPlanner:Credit_Agent', 'GenAiPlugin:Credit_Review_Topic', 'calls'),
      'GenAiPlanner should link to GenAiPlugin'
    );
    assert.ok(
      hasEdge(graph, 'GenAiPlugin:Credit_Review_Topic', 'GenAiFunction:Evaluate_Credit_Action', 'calls'),
      'GenAiPlugin should link to GenAiFunction'
    );
    assert.ok(
      hasEdge(graph, 'GenAiFunction:Evaluate_Credit_Action', 'ApexClass:CreditScoreService', 'invokes-apex'),
      'GenAiFunction should link to ApexClass'
    );
    assert.ok(
      hasEdge(graph, 'GenAiPromptTemplate:Credit_Summary_Prompt', 'SObject:Account', 'references-object'),
      'GenAiPromptTemplate should link to relatedEntity SObject'
    );
    assert.ok(
      hasEdge(graph, 'GenAiPromptTemplate:Credit_Summary_Prompt', 'CustomField:Account.Credit_Limit__c', 'references-object'),
      'GenAiPromptTemplate should link to merge-field CustomField'
    );
    assert.ok(
      hasEdge(graph, 'GenAiPromptTemplate:Credit_Summary_Prompt', 'ApexClass:CreditScoreService', 'invokes-apex'),
      'GenAiPromptTemplate should link to $Apex class'
    );

    // Transitive blast radius from CreditScoreService should include Agentforce chain files
    const apexBlast = computeBlastRadius(graph, ['CreditScoreService']);
    assert.ok(apexBlast.callers.includes('Evaluate_Credit_Action'));
    assert.ok(apexBlast.callers.includes('Credit_Review_Topic'));
    assert.ok(
      apexBlast.impactedFiles.includes('force-app/main/default/genAiPlanners/Credit_Agent.genAiPlanner-meta.xml'),
      '3-hop blast radius should reach GenAiPlanner file'
    );

    // Assertions: Profile edges (enabled only for classAccesses) & __mdt in Apex/Flows
    assert.ok(hasEdge(graph, 'Profile:Sales_Manager', 'ApexClass:CreditScoreService', 'calls'));
    assert.ok(!hasEdge(graph, 'Profile:Sales_Manager', 'ApexClass:DisabledLegacyClass', 'calls'));
    assert.ok(hasEdge(graph, 'Profile:Sales_Manager', 'SObject:Account', 'references-object'));
    assert.ok(hasEdge(graph, 'Profile:Sales_Manager', 'CustomField:Account.Credit_Limit__c', 'references-object'));
    assert.ok(hasEdge(graph, 'ApexClass:CreditScoreService', 'SObject:Credit_Policy__mdt', 'references-object'));
    assert.ok(hasEdge(graph, 'Flow:Credit_Check_Flow', 'SObject:Credit_Policy__mdt', 'references-object'));
  });
});

test('computeBlastRadius uses adjacency maps for fast and accurate multi-hop traversal on large graphs', () => {
  const graph: MetadataDependencyGraph = { nodes: new Map(), edges: [] };

  // Create 2,000 synthetic Apex classes and ~6,000 edges
  const totalNodes = 2000;
  for (let i = 0; i < totalNodes; i++) {
    const isTest = i % 10 === 0;
    const name = isTest ? `SynthService${i}Test` : `SynthService${i}`;
    graph.nodes.set(`ApexClass:${name}`, {
      id: `ApexClass:${name}`,
      name,
      kind: 'ApexClass',
      filePath: `force-app/main/default/classes/${name}.cls`,
      isTestClass: isTest,
    });
  }

  // Deterministic multi-hop chain ending at SynthService1:
  // SynthService10Test (hop 3) -> SynthService3 (hop 2) -> SynthService2 (hop 1) -> SynthService1 (seed) -> SynthService4 (callee)
  graph.edges.push(
    { from: 'ApexClass:SynthService2', to: 'ApexClass:SynthService1', kind: 'calls' },
    { from: 'ApexClass:SynthService3', to: 'ApexClass:SynthService2', kind: 'calls' },
    { from: 'ApexClass:SynthService10Test', to: 'ApexClass:SynthService3', kind: 'tests' },
    { from: 'ApexClass:SynthService1', to: 'ApexClass:SynthService4', kind: 'calls' }
  );

  // Add background noise edges across the rest of the graph
  for (let i = 20; i < totalNodes - 3; i++) {
    const fromName = i % 10 === 0 ? `SynthService${i}Test` : `SynthService${i}`;
    const to1 = (i + 1) % 10 === 0 ? `SynthService${i + 1}Test` : `SynthService${i + 1}`;
    const to2 = (i + 2) % 10 === 0 ? `SynthService${i + 2}Test` : `SynthService${i + 2}`;
    const to3 = (i + 3) % 10 === 0 ? `SynthService${i + 3}Test` : `SynthService${i + 3}`;
    graph.edges.push(
      { from: `ApexClass:${fromName}`, to: `ApexClass:${to1}`, kind: 'calls' },
      { from: `ApexClass:${fromName}`, to: `ApexClass:${to2}`, kind: 'calls' },
      { from: `ApexClass:${fromName}`, to: `ApexClass:${to3}`, kind: 'calls' }
    );
  }

  // Warm adjacency map cache and verify reuse
  const adj1 = getAdjacencyMaps(graph);
  const adj2 = getAdjacencyMaps(graph);
  assert.strictEqual(adj1.incoming, adj2.incoming);
  assert.strictEqual(adj1.outgoing, adj2.outgoing);

  const start = performance.now();
  let result = computeBlastRadius(graph, ['SynthService1']);
  for (let iter = 0; iter < 50; iter++) {
    result = computeBlastRadius(graph, ['SynthService1']);
  }
  const elapsedMs = performance.now() - start;

  assert.deepEqual(result.seedComponents, ['ApexClass:SynthService1']);
  assert.ok(result.callers.includes('SynthService2'), 'hop-1 caller should be included');
  assert.ok(result.callers.includes('SynthService3'), 'hop-2 caller should be included');
  assert.ok(result.callees.includes('SynthService4'), 'direct callee should be included');
  assert.ok(result.impactedTestClasses.includes('SynthService10Test'), 'hop-3 test class should be included');
  assert.ok(
    elapsedMs < 2000,
    `Expected 51 blast radius queries on 2k-node/6k-edge graph to finish quickly, took ${elapsedMs.toFixed(1)}ms`
  );
});

test('async synthesizeTestPackagesFromDeveloperOutput resolves existing test classes in subfolders using cached scan', async () => {
  await withTempDir(async (root) => {
    // Subfolder exact name match
    await writeFixture(
      root,
      'force-app/main/default/classes/services/OrderService.cls',
      `public with sharing class OrderService {}`
    );
    await writeFixture(
      root,
      'force-app/main/default/classes/tests/unit/OrderService_Test.cls',
      `@IsTest private class OrderService_Test {}`
    );

    // Subfolder content-fallback match (unrelated filename, @IsTest referencing target class)
    await writeFixture(
      root,
      'force-app/main/default/classes/services/BillingEngine.cls',
      `public with sharing class BillingEngine {}`
    );
    await writeFixture(
      root,
      'force-app/main/default/classes/tests/integration/RevenueSuite.cls',
      `@IsTest
       private class RevenueSuite {
         @IsTest static void verifyEngine() {
           BillingEngine eng = new BillingEngine();
         }
       }`
    );

    // Unmatched class that should inherit dominant `_Test` suffix convention
    await writeFixture(
      root,
      'force-app/main/default/classes/services/InvoiceHelper.cls',
      `public with sharing class InvoiceHelper {}`
    );
    await writeFixture(
      root,
      'force-app/main/default/classes/tests/unit/Legacy_Test.cls',
      `@IsTest private class Legacy_Test {}`
    );

    const plan: SwarmPlan = {
      architectureSummary: 'Test synthesis with nested subfolders',
      complexity: 'medium',
      complexityRationale: 'Multiple Apex services with nested test folders',
      suggestedBranchName: 'feat/test-synthesis',
      detectedMockingPattern: 'StubProvider',
      existingFilesToRetrieve: [],
      openQuestions: [],
      designDecisions: [],
      developerPackages: [
        {
          id: 'wp-orders',
          specialty: 'apex-backend',
          title: 'Order & Billing Services',
          instructions: 'Implement order and billing services',
          requiredSkills: [],
          allowedFiles: [
            'force-app/main/default/classes/services/OrderService.cls',
            'force-app/main/default/classes/services/BillingEngine.cls',
          ],
          dependsOn: [],
        },
        {
          id: 'wp-invoice',
          specialty: 'apex-backend',
          title: 'Invoice Helper',
          instructions: 'Implement invoice helper service',
          requiredSkills: [],
          allowedFiles: ['force-app/main/default/classes/services/InvoiceHelper.cls'],
          dependsOn: [],
        },
      ],
      testPackages: [],
    };

    const testPackages = await synthesizeTestPackagesFromDeveloperOutput({
      plan,
      handovers: [],
      workedFilesByPackage: new Map(),
      packagePrefixes: ['force-app/'],
      workspaceRoot: root,
    });

    assert.equal(testPackages.length, 2);

    const ordersTp = testPackages.find((tp) => tp.id === 'tp-orders');
    assert.ok(ordersTp);
    assert.deepEqual(ordersTp.testClassNames, ['OrderService_Test', 'RevenueSuite']);
    assert.ok(
      ordersTp.allowedFiles.includes('force-app/main/default/classes/tests/unit/OrderService_Test.cls'),
      'Should preserve subfolder path for exact match'
    );
    assert.ok(
      ordersTp.allowedFiles.includes('force-app/main/default/classes/tests/integration/RevenueSuite.cls'),
      'Should resolve @IsTest content-fallback class in subfolder'
    );

    const invoiceTp = testPackages.find((tp) => tp.id === 'tp-invoice');
    assert.ok(invoiceTp);
    assert.deepEqual(invoiceTp.testClassNames, ['InvoiceHelper_Test']);
    assert.ok(
      invoiceTp.allowedFiles.includes('force-app/main/default/classes/InvoiceHelper_Test.cls'),
      'Should respect dominant _Test suffix convention when no existing test matches'
    );
  });
});
