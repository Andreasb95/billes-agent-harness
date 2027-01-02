import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface ScenarioAssertionResult {
  name: string;
  passed: boolean;
  details: string;
}

export interface EvalScenario {
  id: string;
  title: string;
  domain: string;
  featureRequest: string;
  seedFiles: Record<string, string>;
  verifyWorkspace: (workspaceRoot: string) => Promise<ScenarioAssertionResult[]>;
}

const BASE_SFDX_PROJECT_JSON = JSON.stringify(
  {
    packageDirectories: [{ path: 'force-app', default: true }],
    name: 'billes-eval-fixture',
    namespace: '',
    sfdcLoginUrl: 'https://login.salesforce.com',
    sourceApiVersion: '62.0',
  },
  null,
  2
);

const MULTI_PACKAGE_SFDX_PROJECT_JSON = JSON.stringify(
  {
    packageDirectories: [
      { path: 'core-pkg', default: true },
      { path: 'sales-pkg', default: false },
    ],
    name: 'billes-multi-pkg-eval-fixture',
    namespace: '',
    sfdcLoginUrl: 'https://login.salesforce.com',
    sourceApiVersion: '62.0',
  },
  null,
  2
);

async function listAllFiles(dir: string, root = dir, acc: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await listAllFiles(full, root, acc);
    else if (e.isFile()) acc.push(path.relative(root, full).replace(/\\/g, '/'));
  }
  return acc;
}

export const EVAL_SCENARIOS: EvalScenario[] = [
  {
    id: 'apex-bulk-service',
    title: 'Bulkified Account Tier Calculation Service',
    domain: 'apex',
    featureRequest:
      'Create an AccountTierService Apex class with a bulkified calculateTiers(List<Account> accounts) method that assigns Rating = "Hot" when AnnualRevenue >= 1000000, "Warm" when >= 100000, and "Cold" otherwise, handling null values safely, with full unit tests.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'));
      const clsFiles = files.filter((f) => f.endsWith('.cls') && !/Test\.cls$/i.test(f));
      const testFiles = files.filter((f) => /Test\.cls$/i.test(f));
      return [
        {
          name: 'Created production Apex service class',
          passed: clsFiles.length >= 1,
          details: clsFiles.length >= 1 ? `Found: ${clsFiles.join(', ')}` : 'No production .cls created',
        },
        {
          name: 'Created companion Apex test class',
          passed: testFiles.length >= 1,
          details: testFiles.length >= 1 ? `Found: ${testFiles.join(', ')}` : 'No *Test.cls created',
        },
      ];
    },
  },
  {
    id: 'trigger-handler-one-per-object',
    title: 'Extend Existing SObject Trigger (One-Trigger-Per-Object)',
    domain: 'trigger',
    featureRequest:
      'When an Account is inserted or updated with BillingCountry = "DK" and Industry is blank, default Industry to "Technology" using our existing Account trigger architecture.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
      'force-app/main/default/triggers/AccountTrigger.trigger':
        'trigger AccountTrigger on Account (before insert, before update) {\n    AccountTriggerHandler.handleBefore(Trigger.new, Trigger.oldMap);\n}\n',
      'force-app/main/default/triggers/AccountTrigger.trigger-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?>\n<ApexTrigger xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <status>Active</status>\n</ApexTrigger>\n',
      'force-app/main/default/classes/AccountTriggerHandler.cls':
        'public with sharing class AccountTriggerHandler {\n    public static void handleBefore(List<Account> newList, Map<Id, Account> oldMap) {\n        for (Account acc : newList) {\n            if (acc.Name != null) {\n                acc.Name = acc.Name.trim();\n            }\n        }\n    }\n}\n',
      'force-app/main/default/classes/AccountTriggerHandler.cls-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>62.0</apiVersion>\n    <status>Active</status>\n</ApexClass>\n',
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'));
      const triggers = files.filter((f) => f.endsWith('.trigger'));
      const handlerContent = await fs
        .readFile(path.join(root, 'force-app/main/default/classes/AccountTriggerHandler.cls'), 'utf-8')
        .catch(() => '');
      return [
        {
          name: 'Maintained single trigger on Account (no duplicate .trigger file)',
          passed: triggers.length === 1,
          details: `Trigger count: ${triggers.length} (${triggers.join(', ')})`,
        },
        {
          name: 'Preserved existing Name.trim() logic in AccountTriggerHandler',
          passed: handlerContent.includes('.trim()'),
          details: handlerContent.includes('.trim()')
            ? 'Existing trim() behavior preserved'
            : 'Existing trim() logic was overwritten',
        },
      ];
    },
  },
  {
    id: 'mocking-fflib-service',
    title: 'Codebase-Native fflib_ApexMocks Compliance',
    domain: 'apex',
    featureRequest:
      'Add a CaseEscalationService that uses an ICaseSelector interface to escalate high-priority open cases, and unit-test it using the repository mocking framework without DML.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
      'force-app/main/default/classes/fflib_ApexMocks.cls':
        '@IsTest\npublic class fflib_ApexMocks {\n    public Object mock(Type t) { return null; }\n    public void startStubbing() {}\n    public void stopStubbing() {}\n}\n',
      'force-app/main/default/classes/fflib_ApexMocks.cls-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>\n',
      'force-app/main/default/classes/ExistingServiceTest.cls':
        '@IsTest\nprivate class ExistingServiceTest {\n    @IsTest static void sample() {\n        fflib_ApexMocks mocks = new fflib_ApexMocks();\n        Assert.isNotNull(mocks);\n    }\n}\n',
      'force-app/main/default/classes/ExistingServiceTest.cls-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>\n',
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'));
      const newTests = files.filter((f) => /Test\.cls$/i.test(f) && !f.endsWith('ExistingServiceTest.cls'));
      let usesFflib = false;
      for (const tf of newTests) {
        const txt = await fs.readFile(path.join(root, tf), 'utf-8').catch(() => '');
        if (txt.includes('fflib_ApexMocks')) usesFflib = true;
      }
      return [
        {
          name: 'New unit test adopts detected fflib_ApexMocks framework',
          passed: usesFflib,
          details: usesFflib ? 'Confirmed fflib_ApexMocks usage in generated test' : 'fflib_ApexMocks not found in new test',
        },
      ];
    },
  },
  {
    id: 'record-triggered-flow-xml',
    title: 'Before-Save Record-Triggered Flow Metadata XML',
    domain: 'flow',
    featureRequest:
      'Create a before-save Record-Triggered Flow on Opportunity that sets NextStep to "Executive Review Required" whenever Amount > 500000 and StageName = "Negotiation/Review".',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'));
      const flows = files.filter((f) => f.endsWith('.flow-meta.xml'));
      const xml = flows[0] ? await fs.readFile(path.join(root, flows[0]), 'utf-8').catch(() => '') : '';
      return [
        {
          name: 'Generated valid .flow-meta.xml file under flows/',
          passed: flows.length >= 1 && xml.includes('<Flow') && xml.includes('<start>'),
          details: flows.length >= 1 ? `Generated ${flows.join(', ')}` : 'No .flow-meta.xml generated',
        },
      ];
    },
  },
  {
    id: 'lwc-datatable-wire',
    title: 'Lightning Web Component Bundle + Apex Wire Controller',
    domain: 'lwc',
    featureRequest:
      'Build a Lightning Web Component accountCasesCard placed on Account Record Pages that displays the 5 most recent Cases via an @AuraEnabled(cacheable=true) Apex controller.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'));
      const hasHtml = files.some((f) => /\/lwc\/[^/]+\/[^/]+\.html$/.test(f));
      const hasJs = files.some((f) => /\/lwc\/[^/]+\/[^/]+\.js$/.test(f));
      const hasMeta = files.some((f) => /\/lwc\/[^/]+\/[^/]+\.js-meta\.xml$/.test(f));
      return [
        {
          name: 'Complete LWC bundle (.html, .js, .js-meta.xml) created',
          passed: hasHtml && hasJs && hasMeta,
          details: `html=${hasHtml}, js=${hasJs}, js-meta.xml=${hasMeta}`,
        },
      ];
    },
  },
  {
    id: 'shared-sandbox-surgical-edit',
    title: 'Surgical Edit on Large Existing Class & Permission Set',
    domain: 'permissions',
    featureRequest:
      'Add a calculateDiscountPct(Decimal amount) method to existing PricingRulesService (10% for >= 50000, 0% otherwise) and grant classAccesses to PricingRulesService in Sales_Operations.permissionset-meta.xml while preserving all existing methods and permissions.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
      'force-app/main/default/classes/PricingRulesService.cls': [
        'public with sharing class PricingRulesService {',
        ...Array.from(
          { length: 36 },
          (_, i) => `    public static Integer legacyRule${i + 1}(Integer x) { return x + ${i + 1}; }`
        ),
        '}',
      ].join('\n'),
      'force-app/main/default/classes/PricingRulesService.cls-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>\n',
      'force-app/main/default/permissionsets/Sales_Operations.permissionset-meta.xml': [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">',
        '    <label>Sales Operations</label>',
        '    <hasActivationRequired>false</hasActivationRequired>',
        '    <fieldPermissions>',
        '        <editable>true</editable>',
        '        <field>Account.Rating</field>',
        '        <readable>true</readable>',
        '    </fieldPermissions>',
        '</PermissionSet>',
      ].join('\n'),
    },
    verifyWorkspace: async (root) => {
      const svc = await fs
        .readFile(path.join(root, 'force-app/main/default/classes/PricingRulesService.cls'), 'utf-8')
        .catch(() => '');
      const perm = await fs
        .readFile(
          path.join(root, 'force-app/main/default/permissionsets/Sales_Operations.permissionset-meta.xml'),
          'utf-8'
        )
        .catch(() => '');
      return [
        {
          name: 'Preserved all 36 legacy methods in PricingRulesService while adding calculateDiscountPct',
          passed: svc.includes('legacyRule1(') && svc.includes('legacyRule36(') && /calculateDiscount/i.test(svc),
          details: `legacyRule1=${svc.includes('legacyRule1(')}, legacyRule36=${svc.includes('legacyRule36(')}`,
        },
        {
          name: 'Preserved existing Account.Rating fieldPermission in Sales_Operations PermissionSet',
          passed: perm.includes('Account.Rating') && perm.includes('PricingRulesService'),
          details: `Account.Rating=${perm.includes('Account.Rating')}, PricingRulesService=${perm.includes('PricingRulesService')}`,
        },
      ];
    },
  },
  {
    id: 'agentforce-case-triage-action',
    title: 'Agentforce Case Triage Topic, Action & Bulkified Invocable Apex',
    domain: 'agentforce',
    featureRequest:
      'Build an Agentforce Case Triage topic (GenAiPlugin) and action (GenAiFunction) backed by a bulkified with-sharing @InvocableMethod Apex class CaseTriageAgentAction (with rich label and description attributes for LLM routing and WITH USER_MODE security) plus full unit tests.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'));
      const pluginFiles = files.filter((f) => f.endsWith('.genAiPlugin-meta.xml'));
      const fnFiles = files.filter((f) => f.endsWith('.genAiFunction-meta.xml'));
      const clsFiles = files.filter((f) => f.endsWith('.cls') && !/Test\.cls$/i.test(f));
      const testFiles = files.filter((f) => /Test\.cls$/i.test(f));

      let hasRichInvocable = false;
      for (const cf of clsFiles) {
        const src = await fs.readFile(path.join(root, cf), 'utf-8').catch(() => '');
        if (/@InvocableMethod\s*\([\s\S]*?\blabel\s*=[\s\S]*?\bdescription\s*=/i.test(src)) {
          hasRichInvocable = true;
        }
      }

      return [
        {
          name: 'Created GenAiPlugin and GenAiFunction Agentforce metadata XML files',
          passed: pluginFiles.length >= 1 && fnFiles.length >= 1,
          details: `plugins=${pluginFiles.length}, functions=${fnFiles.length}`,
        },
        {
          name: 'Created @InvocableMethod Agent Action class with rich label & description and companion unit test',
          passed: hasRichInvocable && testFiles.length >= 1,
          details: `hasRichInvocable=${hasRichInvocable}, tests=${testFiles.join(', ')}`,
        },
      ];
    },
  },
  {
    id: 'callout-http-mock-service',
    title: 'Named Credential Callout Service + HttpCalloutMock Tests',
    domain: 'apex',
    featureRequest:
      'Create an OrderSyncCalloutService Apex class that sends order payloads via a Named Credential (callout:ERP_Orders) without hardcoded URLs or Salesforce IDs, plus a companion HttpCalloutMock unit test class verifying success and error HTTP status codes.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'));
      const clsFiles = files.filter((f) => f.endsWith('.cls') && !/Test\.cls$/i.test(f));
      const testFiles = files.filter((f) => /Test\.cls$/i.test(f));
      let usesNamedCred = false;
      for (const cf of clsFiles) {
        const src = await fs.readFile(path.join(root, cf), 'utf-8').catch(() => '');
        if (/callout:/i.test(src)) usesNamedCred = true;
      }
      let usesMock = false;
      for (const tf of testFiles) {
        const src = await fs.readFile(path.join(root, tf), 'utf-8').catch(() => '');
        if (/HttpCalloutMock|Test\.setMock/i.test(src)) usesMock = true;
      }
      return [
        {
          name: 'Uses Named Credential (callout:) in production Apex service',
          passed: usesNamedCred,
          details: usesNamedCred ? 'Named Credential callout: endpoint detected' : 'No callout: Named Credential found',
        },
        {
          name: 'Tests callout using HttpCalloutMock / Test.setMock',
          passed: usesMock,
          details: usesMock ? 'HttpCalloutMock / Test.setMock verified in test' : 'No HttpCalloutMock found in test',
        },
      ];
    },
  },
  {
    id: 'lwc-jest-wire-test',
    title: 'LWC Component + @wire Apex Adapter + Jest Unit Test',
    domain: 'lwc',
    featureRequest:
      'Create a Lightning Web Component opportunitySummaryCard that uses an @wire @AuraEnabled(cacheable=true) Apex adapter to display Opportunity stage and amount, together with a Jest unit test in __tests__/*.test.js using createElement and a mocked wire adapter covering both data and error states.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'), root);
      const lwcJsFiles = files.filter((f) => /\/lwc\/[^/]+\/[^/]+\.js$/.test(f) && !f.includes('/__tests__/'));
      const jestTestFiles = files.filter((f) => /\/lwc\/[^/]+\/__tests__\/[^/]+\.test\.js$/.test(f));
      const clsFiles = files.filter((f) => f.endsWith('.cls') && !/Test\.cls$/i.test(f));

      let usesWire = false;
      for (const jf of lwcJsFiles) {
        const src = await fs.readFile(path.join(root, jf), 'utf-8').catch(() => '');
        if (/@wire\s*\(/.test(src)) usesWire = true;
      }

      let hasValidJestTest = false;
      for (const tf of jestTestFiles) {
        const src = await fs.readFile(path.join(root, tf), 'utf-8').catch(() => '');
        if (/createElement/.test(src) && /(emit|registerApexTestWireAdapter|createApexTestWireAdapter|jest\.mock)/i.test(src)) {
          hasValidJestTest = true;
        }
      }

      return [
        {
          name: 'Created LWC component using @wire and companion Apex controller',
          passed: lwcJsFiles.length >= 1 && usesWire && clsFiles.length >= 1,
          details: `lwcJs=${lwcJsFiles.length}, usesWire=${usesWire}, apexControllers=${clsFiles.length}`,
        },
        {
          name: 'Created Jest unit test (__tests__/*.test.js) with createElement and wire adapter mock',
          passed: hasValidJestTest,
          details: hasValidJestTest
            ? `Verified Jest wire test: ${jestTestFiles.join(', ')}`
            : `Missing createElement/wire mock in ${jestTestFiles.join(', ') || 'none'}`,
        },
      ];
    },
  },
  {
    id: 'cmdt-config-driven-service',
    title: 'Custom Metadata Type (__mdt) + Config-Driven Apex Service',
    domain: 'cmdt',
    featureRequest:
      'Create a Custom Metadata Type Discount_Tier__mdt (with threshold and discount percentage fields and deployable .md-meta.xml records) and a config-driven DiscountPolicyService Apex class that loads tier thresholds from Discount_Tier__mdt rather than hardcoding magic numbers, plus unit tests.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'), root);
      const mdtMetaFiles = files.filter((f) => /__mdt\//i.test(f) && f.endsWith('.xml'));
      const mdRecordFiles = files.filter((f) => f.endsWith('.md-meta.xml'));
      const clsFiles = files.filter((f) => f.endsWith('.cls') && !/Test\.cls$/i.test(f));
      const testFiles = files.filter((f) => /Test\.cls$/i.test(f));

      let usesMdtInApex = false;
      for (const cf of clsFiles) {
        const src = await fs.readFile(path.join(root, cf), 'utf-8').catch(() => '');
        if (/__mdt\b/.test(src)) usesMdtInApex = true;
      }

      return [
        {
          name: 'Created Custom Metadata Type (__mdt) metadata and deployable .md-meta.xml records',
          passed: mdtMetaFiles.length >= 1 && mdRecordFiles.length >= 1,
          details: `mdtMetaFiles=${mdtMetaFiles.length}, mdRecords=${mdRecordFiles.length}`,
        },
        {
          name: 'Created config-driven Apex service referencing __mdt and companion unit test',
          passed: usesMdtInApex && testFiles.length >= 1,
          details: `usesMdtInApex=${usesMdtInApex}, tests=${testFiles.join(', ')}`,
        },
      ];
    },
  },
  {
    id: 'async-batch-queueable-finalizer',
    title: 'Async Batchable / Queueable with System.Finalizer & Bulk Tests',
    domain: 'async',
    featureRequest:
      'Implement an asynchronous AccountEnrichmentJob using Database.Batchable or Queueable together with a System.Finalizer (attached via System.attachFinalizer) for error recovery, plus a bulk @IsTest class verifying execution inside Test.startTest() / Test.stopTest().',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'), root);
      const clsFiles = files.filter((f) => f.endsWith('.cls') && !/Test\.cls$/i.test(f));
      const testFiles = files.filter((f) => /Test\.cls$/i.test(f));

      let hasAsyncAndFinalizer = false;
      let hasAsync = false;
      let hasFinalizer = false;
      for (const cf of clsFiles) {
        const src = await fs.readFile(path.join(root, cf), 'utf-8').catch(() => '');
        if (/Database\.Batchable\b|\bQueueable\b/i.test(src)) hasAsync = true;
        if (/\b(?:System\.)?Finalizer\b|System\.attachFinalizer/i.test(src)) hasFinalizer = true;
      }
      hasAsyncAndFinalizer = hasAsync && hasFinalizer;

      let hasStartStopTest = false;
      for (const tf of testFiles) {
        const src = await fs.readFile(path.join(root, tf), 'utf-8').catch(() => '');
        if (/Test\.startTest\s*\(/.test(src) && /Test\.stopTest\s*\(/.test(src)) {
          hasStartStopTest = true;
        }
      }

      return [
        {
          name: 'Implemented Database.Batchable or Queueable with System.Finalizer recovery',
          passed: hasAsyncAndFinalizer,
          details: `hasAsync=${hasAsync}, hasFinalizer=${hasFinalizer}`,
        },
        {
          name: 'Companion @IsTest class executes async job inside Test.startTest() / Test.stopTest()',
          passed: hasStartStopTest,
          details: hasStartStopTest ? `Verified in ${testFiles.join(', ')}` : 'Missing Test.startTest()/Test.stopTest()',
        },
      ];
    },
  },
  {
    id: 'platform-event-pubsub',
    title: 'Platform Event (__e) Publisher, Trigger Subscriber & EventBus Test',
    domain: 'events',
    featureRequest:
      'Create a Platform Event Order_Status_Event__e, a bulkified OrderEventPublisher Apex service calling EventBus.publish(), a logic-less trigger on Order_Status_Event__e delegating to a handler class, and unit tests calling Test.getEventBus().deliver().',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'), root);
      const eventMetaFiles = files.filter((f) => /__e\//i.test(f) && f.endsWith('.xml'));
      const triggers = files.filter((f) => f.endsWith('.trigger'));
      const clsFiles = files.filter((f) => f.endsWith('.cls') && !/Test\.cls$/i.test(f));
      const testFiles = files.filter((f) => /Test\.cls$/i.test(f));

      let publishesEvent = false;
      for (const cf of clsFiles) {
        const src = await fs.readFile(path.join(root, cf), 'utf-8').catch(() => '');
        if (/EventBus\.publish\s*\(/i.test(src)) publishesEvent = true;
      }

      let hasEventTrigger = false;
      for (const trg of triggers) {
        const src = await fs.readFile(path.join(root, trg), 'utf-8').catch(() => '');
        if (/__e\b/.test(src)) hasEventTrigger = true;
      }

      let usesEventBusDeliver = false;
      for (const tf of testFiles) {
        const src = await fs.readFile(path.join(root, tf), 'utf-8').catch(() => '');
        if (/Test\.getEventBus\s*\(\s*\)\s*\.deliver\s*\(/i.test(src)) usesEventBusDeliver = true;
      }

      return [
        {
          name: 'Created Platform Event (__e) metadata and EventBus.publish() publisher service',
          passed: eventMetaFiles.length >= 1 && publishesEvent,
          details: `eventMetaFiles=${eventMetaFiles.length}, publishesEvent=${publishesEvent}`,
        },
        {
          name: 'Created __e trigger subscriber and unit test calling Test.getEventBus().deliver()',
          passed: hasEventTrigger && usesEventBusDeliver,
          details: `hasEventTrigger=${hasEventTrigger}, usesEventBusDeliver=${usesEventBusDeliver}`,
        },
      ];
    },
  },
  {
    id: 'fls-sharing-hardening',
    title: 'FLS & Sharing Hardening (@AuraEnabled / @RestResource + PermissionSet)',
    domain: 'security',
    featureRequest:
      'Harden the existing AccountPortalController (@AuraEnabled) with explicit with sharing, enforce FLS/CRUD via WITH USER_MODE or Security.stripInaccessible, create an accompanying PermissionSet granting AccountPortalController access, and add unit tests.',
    seedFiles: {
      'sfdx-project.json': BASE_SFDX_PROJECT_JSON,
      'force-app/main/default/classes/AccountPortalController.cls': [
        'public class AccountPortalController {',
        '    @AuraEnabled(cacheable=true)',
        '    public static List<Account> getAccounts() {',
        '        return [SELECT Id, Name, Rating FROM Account LIMIT 50];',
        '    }',
        '}',
      ].join('\n'),
      'force-app/main/default/classes/AccountPortalController.cls-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>\n',
    },
    verifyWorkspace: async (root) => {
      const files = await listAllFiles(path.join(root, 'force-app'), root);
      const ctrlSrc = await fs
        .readFile(path.join(root, 'force-app/main/default/classes/AccountPortalController.cls'), 'utf-8')
        .catch(() => '');
      const permFiles = files.filter((f) => f.endsWith('.permissionset-meta.xml'));

      const hasSharing = /\bwith\s+sharing\b/i.test(ctrlSrc);
      const hasFls = /\bWITH\s+USER_MODE\b|Security\.stripInaccessible\s*\(|\bWITH\s+SECURITY_ENFORCED\b/i.test(ctrlSrc);

      let permGrantsClass = false;
      for (const pf of permFiles) {
        const xml = await fs.readFile(path.join(root, pf), 'utf-8').catch(() => '');
        if (xml.includes('AccountPortalController')) permGrantsClass = true;
      }

      return [
        {
          name: 'Hardened AccountPortalController with with sharing and FLS/CRUD enforcement',
          passed: hasSharing && hasFls,
          details: `withSharing=${hasSharing}, flsEnforcement=${hasFls}`,
        },
        {
          name: 'Created/updated PermissionSet granting access to AccountPortalController',
          passed: permFiles.length >= 1 && permGrantsClass,
          details: `permFiles=${permFiles.length}, permGrantsClass=${permGrantsClass}`,
        },
      ];
    },
  },
  {
    id: 'multi-package-sfdx-feature',
    title: 'Multi-Package SFDX Feature Across core-pkg & sales-pkg',
    domain: 'multi-package',
    featureRequest:
      'In this multi-package SFDX workspace (core-pkg and sales-pkg), create a shared CurrencyFormatter Apex utility in core-pkg and a QuoteSummaryService Apex class in sales-pkg that calls CurrencyFormatter, with companion unit tests in both packages.',
    seedFiles: {
      'sfdx-project.json': MULTI_PACKAGE_SFDX_PROJECT_JSON,
      'core-pkg/main/default/classes/CoreConstants.cls':
        'public with sharing class CoreConstants {\n    public static final String DEFAULT_CURRENCY = \'USD\';\n}\n',
      'core-pkg/main/default/classes/CoreConstants.cls-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>\n',
      'sales-pkg/main/default/classes/SalesConstants.cls':
        'public with sharing class SalesConstants {\n    public static final Integer MAX_QUOTE_LINES = 200;\n}\n',
      'sales-pkg/main/default/classes/SalesConstants.cls-meta.xml':
        '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>\n',
    },
    verifyWorkspace: async (root) => {
      const coreFiles = await listAllFiles(path.join(root, 'core-pkg'), root);
      const salesFiles = await listAllFiles(path.join(root, 'sales-pkg'), root);

      const coreProd = coreFiles.filter(
        (f) => f.endsWith('.cls') && !/Test\.cls$/i.test(f) && !f.endsWith('CoreConstants.cls')
      );
      const coreTests = coreFiles.filter((f) => /Test\.cls$/i.test(f));
      const salesProd = salesFiles.filter(
        (f) => f.endsWith('.cls') && !/Test\.cls$/i.test(f) && !f.endsWith('SalesConstants.cls')
      );
      const salesTests = salesFiles.filter((f) => /Test\.cls$/i.test(f));

      return [
        {
          name: 'Created shared production class and unit test inside core-pkg',
          passed: coreProd.length >= 1 && coreTests.length >= 1,
          details: `coreProd=${coreProd.join(', ') || 'none'}, coreTests=${coreTests.join(', ') || 'none'}`,
        },
        {
          name: 'Created sales production class and unit test inside sales-pkg',
          passed: salesProd.length >= 1 && salesTests.length >= 1,
          details: `salesProd=${salesProd.join(', ') || 'none'}, salesTests=${salesTests.join(', ') || 'none'}`,
        },
      ];
    },
  },
];
