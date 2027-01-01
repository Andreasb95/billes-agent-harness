import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  runLocalMetadataPreflightGate,
  validateApexTriggerSyntax,
  validateCoreSalesforceXmlSemantics,
} from '../src/core/gates/localMetadataPreflightGate';
import { inferMetadataComponentSpec } from '../src/core/gates/sharedSandboxRetrieveGate';
import { createSfCliTool } from '../src/tools/sfCliTool';
import { compressDeployValidationResult } from '../src/tools/sfOutputFormatter';
import { formatLwcJestResult } from '../src/tools/lwcJestTool';
import { buildCodebaseFingerprint } from '../src/core/codebaseFingerprint';
import { detectPostDeployFlags } from '../src/core/prHandoffPack';
import { auditLwcBundleStaticQa } from '../src/tools/lwcBrowserVerifyTool';
import { buildLocalDependencyGraph } from '../src/core/dependencyGraph';
import { analyzeApexAst } from '../src/utils/apexAst';
import { runBuiltInSalesforceStaticScan } from '../src/core/stages/reviewStage';
import { EVAL_SCENARIOS } from '../src/evals/scenarios';
import { createRollbackSnapshot, executeRollbackSnapshot } from '../src/core/rollbackSnapshot';
import { synthesizeTestPackagesFromDeveloperOutput } from '../src/core/stages/coordinatorStage';
import { commitAndPushBranch } from '../src/tools/gitTools';
import { execGit } from '../src/utils/processRunner';

test('localMetadataPreflightGate catches Apex class filename mismatch and trigger syntax issues', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-preflight-test-'));
  try {
    const clsDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    const trgDir = path.join(tmpDir, 'force-app', 'main', 'default', 'triggers');
    await fs.mkdir(clsDir, { recursive: true });
    await fs.mkdir(trgDir, { recursive: true });

    await fs.writeFile(
      path.join(clsDir, 'AccountService.cls'),
      'public with sharing class WrongNameService {\n  public static void run() {}\n}\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(clsDir, 'AccountService.cls-meta.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
      'utf-8'
    );

    await fs.writeFile(
      path.join(trgDir, 'AccountTrigger.trigger'),
      'trigger OtherTrigger on Account (before insert, invalid event) {\n}\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(trgDir, 'AccountTrigger.trigger-meta.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><ApexTrigger xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexTrigger>',
      'utf-8'
    );

    const res = await runLocalMetadataPreflightGate(
      tmpDir,
      [
        'force-app/main/default/classes/AccountService.cls',
        'force-app/main/default/triggers/AccountTrigger.trigger',
      ],
      { requireCompanionMeta: true }
    );

    assert.equal(res.success, false);
    assert.equal(res.failures.length, 2);
    assert.match(res.failures[0].problem, /does not match filename "AccountService\.cls"/);
    assert.match(res.failures[1].problem, /does not match filename "AccountTrigger\.trigger"/);

    const badEvent = validateApexTriggerSyntax(
      'force-app/main/default/triggers/AccountTrigger.trigger',
      'trigger AccountTrigger on Account (before insert, bogus event) {}'
    );
    assert.ok(badEvent);
    assert.match(badEvent.problem, /Invalid trigger event "bogus event"/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('validateCoreSalesforceXmlSemantics validates LWC, Flow, CustomField, ValidationRule, and PermissionSet', () => {
  const lwcBad = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/lwc/myCard/myCard.js-meta.xml',
    '<LightningComponentBundle><apiVersion>62.0</apiVersion><isExposed>false</isExposed><targets><target>lightning__RecordPage</target></targets></LightningComponentBundle>'
  );
  assert.ok(lwcBad);
  assert.match(lwcBad.problem, /isExposed>true<\/isExposed/);

  const lwcGood = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/lwc/myCard/myCard.js-meta.xml',
    '<LightningComponentBundle><apiVersion>62.0</apiVersion><isExposed>true</isExposed><targets><target>lightning__RecordPage</target></targets></LightningComponentBundle>'
  );
  assert.equal(lwcGood, undefined);

  const flowBad = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/flows/My_Flow.flow-meta.xml',
    '<Flow><apiVersion>62.0</apiVersion><label>My Flow</label></Flow>'
  );
  assert.ok(flowBad);
  assert.match(flowBad.problem, /status/);

  const lookupBad = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/objects/Account/fields/Parent_Ref__c.field-meta.xml',
    '<CustomField><fullName>Parent_Ref__c</fullName><label>Parent Ref</label><type>Lookup</type></CustomField>'
  );
  assert.ok(lookupBad);
  assert.match(lookupBad.problem, /referenceTo.*relationshipName/);

  const picklistBad = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/objects/Account/fields/Stage__c.field-meta.xml',
    '<CustomField><fullName>Stage__c</fullName><label>Stage</label><type>Picklist</type></CustomField>'
  );
  assert.ok(picklistBad);
  assert.match(picklistBad.problem, /valueSet/);

  const vrBad = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/objects/Account/validationRules/Require_Phone.validationRule-meta.xml',
    '<ValidationRule><fullName>Require_Phone</fullName><active>true</active><errorConditionFormula>ISBLANK(Phone)</errorConditionFormula></ValidationRule>'
  );
  assert.ok(vrBad);
  assert.match(vrBad.problem, /errorMessage/);

  const psBad = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/permissionsets/Sales_Ops.permissionset-meta.xml',
    '<PermissionSet><hasActivationRequired>false</hasActivationRequired></PermissionSet>'
  );
  assert.ok(psBad);
  assert.match(psBad.problem, /label/);
});

test('sf_cli retrieve blocks custom sfdx-project.json packageDirectories and soql_query rejects semicolons', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-cli-sfdx-test-'));
  try {
    await fs.writeFile(
      path.join(tmpDir, 'sfdx-project.json'),
      JSON.stringify({
        packageDirectories: [{ path: 'core-crm', default: true }],
        sourceApiVersion: '62.0',
      }),
      'utf-8'
    );

    const sfTool = createSfCliTool(tmpDir, ['retrieve', 'soql_query'], { defaultOrg: 'dev-sandbox' });

    await assert.rejects(
      () => sfTool.execute({ operation: 'retrieve', sourceDir: 'core-crm/main/default' }),
      /RETRIEVE BLOCKED/
    );

    await assert.rejects(
      () => sfTool.execute({ operation: 'soql_query', query: 'SELECT Id FROM Account; DELETE Account' }),
      /rejects semicolons/
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('compressDeployValidationResult preserves jobId and inferMetadataComponentSpec supports extended metadata types', () => {
  const compressed = compressDeployValidationResult({
    status: 0,
    result: {
      id: '0Af000000000123AAA',
      success: true,
      status: 'Succeeded',
      numberComponentErrors: 0,
      numberTestErrors: 0,
    },
  }) as Record<string, unknown>;

  assert.equal(compressed.jobId, '0Af000000000123AAA');
  assert.equal(compressed.success, true);

  assert.equal(
    inferMetadataComponentSpec('force-app/main/default/objects/Account/fields/Tier__c.field-meta.xml'),
    'CustomField:Account.Tier__c'
  );
  assert.equal(
    inferMetadataComponentSpec('force-app/main/default/objects/Account/validationRules/Check_Name.validationRule-meta.xml'),
    'ValidationRule:Account.Check_Name'
  );
  assert.equal(
    inferMetadataComponentSpec('force-app/main/default/objects/Invoice__c/Invoice__c.object-meta.xml'),
    'CustomObject:Invoice__c'
  );
  assert.equal(
    inferMetadataComponentSpec('force-app/main/default/customMetadata/Feature_Flag.Enable_V2.md-meta.xml'),
    'CustomMetadata:Feature_Flag.Enable_V2'
  );
  assert.equal(
    inferMetadataComponentSpec('force-app/main/default/flexipages/Account_Record_Page.flexipage-meta.xml'),
    'FlexiPage:Account_Record_Page'
  );
  assert.equal(
    inferMetadataComponentSpec('force-app/main/default/layouts/Account-Account Layout.layout-meta.xml'),
    'Layout:Account-Account Layout'
  );
  assert.equal(
    inferMetadataComponentSpec('force-app/main/default/staticresources/Logo.resource-meta.xml'),
    'StaticResource:Logo'
  );
  assert.equal(
    inferMetadataComponentSpec('force-app/main/default/aura/LegacyCmp/LegacyCmp.cmp'),
    'AuraDefinitionBundle:LegacyCmp'
  );
});

test('formatLwcJestResult parses Jest JSON into compact summary and failed assertions', () => {
  const sampleJestJson = JSON.stringify({
    numTotalTests: 3,
    numPassedTests: 2,
    numFailedTests: 1,
    testResults: [
      {
        name: 'force-app/main/default/lwc/myCard/__tests__/myCard.test.js',
        status: 'failed',
        assertionResults: [
          { status: 'passed', fullName: 'c-my-card renders title', failureMessages: [] },
          {
            status: 'failed',
            fullName: 'c-my-card handles click event',
            failureMessages: ['Expected: "Clicked" Received: "Idle"'],
          },
        ],
      },
    ],
  });

  const formatted = formatLwcJestResult(`> sfdx-lwc-jest\n${sampleJestJson}`, '', 1);
  assert.equal(formatted.passed, false);
  assert.deepEqual(formatted.summary, {
    numTotalTests: 3,
    numPassedTests: 2,
    numFailedTests: 1,
  });
  assert.equal(formatted.failedTests?.length, 1);
  assert.equal(formatted.failedTests?.[0].fullName, 'c-my-card handles click event');
  assert.match(formatted.output, /2\/3 passed \(1 failed\)/);
  assert.match(formatted.output, /Expected: "Clicked"/);
});

test('buildCodebaseFingerprint detects logging frameworks, architecture layers, and Agentforce assets', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-fingerprint-test-'));
  try {
    const clsDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    const fnDir = path.join(tmpDir, 'force-app', 'main', 'default', 'genAiFunctions', 'CheckOrder');
    await fs.mkdir(clsDir, { recursive: true });
    await fs.mkdir(fnDir, { recursive: true });

    await fs.writeFile(path.join(clsDir, 'Logger.cls'), 'public class Logger {}', 'utf-8');
    await fs.writeFile(path.join(clsDir, 'AccountSelector.cls'), 'public with sharing class AccountSelector {}', 'utf-8');
    await fs.writeFile(path.join(clsDir, 'AccountService.cls'), 'public with sharing class AccountService {}', 'utf-8');
    await fs.writeFile(path.join(fnDir, 'CheckOrder.genAiFunction-meta.xml'), '<GenAiFunction/>', 'utf-8');

    const fp = await buildCodebaseFingerprint(tmpDir);
    assert.ok(fp.detectedLoggingFrameworks.some((l) => l.includes('Logger')));
    assert.ok(fp.detectedArchitectureLayers.includes('Selector layer (*Selector)'));
    assert.ok(fp.detectedArchitectureLayers.includes('Service layer (*Service)'));
    assert.equal(fp.agentforceAssets.functions, 1);
    assert.match(fp.promptSection, /Detected Logging Framework/);
    assert.match(fp.promptSection, /Agentforce DX Assets/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('detectPostDeployFlags flags NamedCredential, CustomField, Agentforce, and ConnectedApp changes', () => {
  const flags = detectPostDeployFlags([
    'force-app/main/default/namedCredentials/ERP_Api.namedCredential-meta.xml',
    'force-app/main/default/objects/Account/fields/Tier__c.field-meta.xml',
    'force-app/main/default/genAiPlugins/OrderSupport.genAiPlugin-meta.xml',
    'force-app/main/default/connectedApps/PortalApp.connectedApp-meta.xml',
  ]);

  const categories = flags.map((f) => f.category);
  assert.deepEqual(categories, [
    'NamedOrExternalCredential',
    'CustomField',
    'Agentforce',
    'ConnectedOrExternalClientApp',
  ]);
});

test('auditLwcBundleStaticQa catches iterator:* missing key, this.querySelector in shadow DOM, and missing default export', () => {
  const issues = auditLwcBundleStaticQa(
    'orderList',
    'force-app/main/default/lwc/orderList/orderList.html',
    '<template><template iterator:it={items}><div>{it.value.Name}</div></template></template>',
    'force-app/main/default/lwc/orderList/orderList.js',
    'import { LightningElement } from "lwc";\nclass OrderList extends LightningElement {\n  renderedCallback() { this.querySelector("div"); }\n}\n'
  );

  const messages = issues.map((i) => i.message);
  assert.ok(messages.some((m) => m.includes('iterator:*')));
  assert.ok(messages.some((m) => m.includes('this.querySelector()')));
  assert.ok(messages.some((m) => m.includes('export a default class')));
});

test('buildLocalDependencyGraph distinguishes Apex actionCalls from standard actions and links subflows', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-depgraph-test-'));
  try {
    const flowDir = path.join(tmpDir, 'force-app', 'main', 'default', 'flows');
    await fs.mkdir(flowDir, { recursive: true });
    await fs.writeFile(
      path.join(flowDir, 'Main_Flow.flow-meta.xml'),
      `<Flow>
        <status>Active</status>
        <actionCalls><actionName>emailSimple</actionName><actionType>emailSimple</actionType></actionCalls>
        <actionCalls><actionName>OrderNotifier</actionName><actionType>apex</actionType></actionCalls>
        <subflows><flowName>Sub_Helper_Flow</flowName></subflows>
      </Flow>`,
      'utf-8'
    );

    const graph = await buildLocalDependencyGraph(tmpDir);
    assert.equal(graph.nodes.has('ApexClass:emailSimple'), false);
    assert.equal(graph.nodes.has('ApexClass:OrderNotifier'), true);
    assert.equal(graph.nodes.has('Flow:Sub_Helper_Flow'), true);
    assert.ok(
      graph.edges.some(
        (e) => e.from === 'Flow:Main_Flow' && e.to === 'ApexClass:OrderNotifier' && e.kind === 'invokes-apex'
      )
    );
    assert.ok(
      graph.edges.some(
        (e) => e.from === 'Flow:Main_Flow' && e.to === 'Flow:Sub_Helper_Flow' && e.kind === 'calls'
      )
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('analyzeApexAst detects hardcoded Salesforce 15/18-char IDs outside comments', () => {
  const apex = [
    'public with sharing class IdCheck {',
    "  // '0015g00000ABCDEFGH' in a comment should be ignored",
    "  private static final Id RT_ID = '0125g0000012345AAA';",
    "  private static final String ACCT_15 = '0015g00000AbCdE';",
    '}',
  ].join('\n');

  const ast = analyzeApexAst(apex);
  assert.deepEqual(ast.hardcodedIdLines, [3, 4]);
});

test('runBuiltInSalesforceStaticScan flags SOQL-in-loop, hardcoded IDs, and missing sharing', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-review-scan-test-'));
  try {
    const clsDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(clsDir, { recursive: true });
    await fs.writeFile(
      path.join(clsDir, 'BadService.cls'),
      [
        'public class BadService {',
        "  private static final Id RT_ID = '0125g0000012345AAA';",
        '  public static void run(List<Account> accs) {',
        '    for (Account a : accs) {',
        '      List<Contact> cs = [SELECT Id FROM Contact WHERE AccountId = :a.Id];',
        '      update cs;',
        '    }',
        '  }',
        '}',
      ].join('\n'),
      'utf-8'
    );

    const findings = await runBuiltInSalesforceStaticScan(tmpDir, [
      'force-app/main/default/classes/BadService.cls',
    ]);
    assert.ok(findings.some((f) => f.includes('SOQL query inside loop')));
    assert.ok(findings.some((f) => f.includes('DML statement inside loop')));
    assert.ok(findings.some((f) => f.includes('Hardcoded Salesforce ID')));
    assert.ok(findings.some((f) => f.includes('omits sharing declaration')));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('EVAL_SCENARIOS includes callout-http-mock-service scenario', () => {
  const scenario = EVAL_SCENARIOS.find((s) => s.id === 'callout-http-mock-service');
  assert.ok(scenario);
  assert.equal(scenario.domain, 'apex');
});

test('createRollbackSnapshot includes LWC .js-meta.xml and executeRollbackSnapshot blocks production orgs', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-rollback-test-'));
  const tmpSpecsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-rollback-specs-'));
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = tmpSpecsRoot;
  try {
    const lwcDir = path.join(tmpDir, 'force-app', 'main', 'default', 'lwc', 'card');
    await fs.mkdir(lwcDir, { recursive: true });
    await fs.writeFile(path.join(lwcDir, 'card.js'), 'export default class Card {}', 'utf-8');
    await fs.writeFile(
      path.join(lwcDir, 'card.js-meta.xml'),
      '<LightningComponentBundle><apiVersion>62.0</apiVersion></LightningComponentBundle>',
      'utf-8'
    );

    const manifest = await createRollbackSnapshot(tmpDir, 'run-1', 'dev-sandbox', [
      'force-app/main/default/lwc/card/card.js',
    ]);
    const relPaths = manifest.files.map((f) => f.relPath);
    assert.ok(relPaths.includes('force-app/main/default/lwc/card/card.js'));
    assert.ok(relPaths.includes('force-app/main/default/lwc/card/card.js-meta.xml'));

    await assert.rejects(
      () => executeRollbackSnapshot(tmpDir, 'run-1', { targetOrg: 'production' }),
      /PRODUCTION DEPLOYMENT BLOCKED/
    );
  } finally {
    if (prevSpecsRoot === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    await fs.rm(tmpDir, { recursive: true, force: true });
    await fs.rm(tmpSpecsRoot, { recursive: true, force: true });
  }
});

test('synthesizeTestPackagesFromDeveloperOutput resolves existing test classes inside classes/ subfolders', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-coord-sub-test-'));
  try {
    const testSubDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes', 'tests');
    await fs.mkdir(testSubDir, { recursive: true });
    await fs.writeFile(
      path.join(testSubDir, 'AccountServiceTest.cls'),
      '@IsTest private class AccountServiceTest {}',
      'utf-8'
    );

    const tps = await synthesizeTestPackagesFromDeveloperOutput({
      workspaceRoot: tmpDir,
      plan: {
        architectureSummary: 'Sync account service',
        complexity: 'low',
        complexityRationale: 'Single class',
        suggestedBranchName: 'feat/acc-sync',
        detectedMockingPattern: 'StubProvider',
        existingFilesToRetrieve: [],
        openQuestions: [],
        designDecisions: [],
        developerPackages: [
          {
            id: 'wp-1',
            specialty: 'salesforce-apex',
            title: 'AccountService',
            instructions: 'Update AccountService',
            requiredSkills: ['platform-apex-generate'],
            allowedFiles: ['force-app/main/default/classes/AccountService.cls'],
            dependsOn: [],
          },
        ],
        testPackages: [],
      },
      handovers: [],
      workedFilesByPackage: new Map([['wp-1', new Set(['force-app/main/default/classes/AccountService.cls'])]]),
    });

    assert.equal(tps.length, 1);
    assert.deepEqual(tps[0].testClassNames, ['AccountServiceTest']);
    assert.ok(tps[0].allowedFiles.includes('force-app/main/default/classes/tests/AccountServiceTest.cls'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('commitAndPushBranch automatically stages companion -meta.xml files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-git-meta-test-'));
  try {
    await execGit(['init'], tmpDir);
    await execGit(['config', 'user.email', 'test@example.com'], tmpDir);
    await execGit(['config', 'user.name', 'Test User'], tmpDir);
    await fs.writeFile(path.join(tmpDir, 'README.md'), '# init\n', 'utf-8');
    await execGit(['add', 'README.md'], tmpDir);
    await execGit(['commit', '-m', 'init'], tmpDir);

    const clsDir = path.join(tmpDir, 'force-app', 'main', 'default', 'classes');
    await fs.mkdir(clsDir, { recursive: true });
    await fs.writeFile(path.join(clsDir, 'Demo.cls'), 'public with sharing class Demo {}', 'utf-8');
    await fs.writeFile(
      path.join(clsDir, 'Demo.cls-meta.xml'),
      '<ApexClass><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>',
      'utf-8'
    );

    const res = await commitAndPushBranch(tmpDir, 'main', 'feat: add Demo', [
      'force-app/main/default/classes/Demo.cls',
    ]);
    assert.equal(res.committed, true);
    const show = await execGit(['show', '--name-only', '--format='], tmpDir);
    assert.match(show.stdout, /Demo\.cls/);
    assert.match(show.stdout, /Demo\.cls-meta\.xml/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
