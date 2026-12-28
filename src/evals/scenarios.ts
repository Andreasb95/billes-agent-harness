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
];
