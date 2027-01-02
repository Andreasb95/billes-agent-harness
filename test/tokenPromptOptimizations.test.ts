import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { handleMcpRequest } from '../src/adapters/mcp/mcpServer';
import { filterSkillIndexForRole } from '../src/core/stages/pipelineHelpers';
import {
  CodebaseFingerprint,
  formatCodebaseFingerprintForPrompt,
  formatCodebaseFingerprintForRole,
} from '../src/core/codebaseFingerprint';
import {
  analyzeFeatureBlastRadius,
  clearDependencyGraphCache,
  formatBlastRadiusForPrompt,
} from '../src/core/dependencyGraph';
import { compactSkillDescription } from '../src/core/skillLoader';
import { saveSpecSession, SpecSession } from '../src/core/specStore';
import {
  buildDeveloperPackageUserPrompt,
  buildTesterPackageUserPrompt,
} from '../src/core/swarmScheduler';

function makeEnterpriseFingerprint(): Omit<CodebaseFingerprint, 'promptSection'> {
  const triggersBySObject: Record<string, string[]> = {};
  const recordTriggeredFlowsBySObject: Record<string, string[]> = {};
  for (let i = 0; i < 45; i++) {
    const obj = i === 0 ? 'Account' : `CustomObj${String(i).padStart(2, '0')}__c`;
    triggersBySObject[obj] = [`${obj.replace(/__c$/, '')}Trigger (force-app/main/default/triggers/${obj}.trigger)`];
    recordTriggeredFlowsBySObject[obj] = [`${obj.replace(/__c$/, '')}_AfterSave (RecordAfterSave)`];
  }
  return {
    packageDirs: ['force-app', 'sales-app'],
    sourceApiVersion: '62.0',
    detectedMockingPatterns: ['fflib_ApexMocks', 'HttpCalloutMock'],
    detectedTriggerFrameworks: ['fflib_SObjectDomain'],
    detectedLoggingFrameworks: ['NebulaLogger (structured Apex logging)'],
    detectedArchitectureLayers: ['Selector layer (*Selector)', 'Service layer (*Service)'],
    agentforceAssets: { planners: 1, plugins: 2, functions: 3, promptTemplates: 1 },
    triggersBySObject,
    recordTriggeredFlowsBySObject,
    lwcComponentsCount: 24,
    lwcWithJestCount: 18,
    messageChannels: Array.from({ length: 20 }, (_, i) => `Channel_${i}`),
    customMetadataTypes: Array.from({ length: 20 }, (_, i) => `Config_${i}__mdt`),
    platformEvents: Array.from({ length: 20 }, (_, i) => `Event_${i}__e`),
    namedCredentials: Array.from({ length: 20 }, (_, i) => `ErpCred_${i}`),
    permissionSets: Array.from({ length: 20 }, (_, i) => `PermSet_${i}`),
    testUtilityClasses: Array.from({ length: 25 }, (_, i) => `TestDataFactory_${i}`),
    atlasIndexed: true,
    atlasSymbolCount: 420,
    projectConventions: 'CONVENTION_RULE '.repeat(180), // ~2,880 chars
  };
}

test('formatCodebaseFingerprintForRole dramatically reduces prompt size for business-developer, tester, and developer', () => {
  const fp = makeEnterpriseFingerprint();
  const full = formatCodebaseFingerprintForPrompt(fp);
  const bd = formatCodebaseFingerprintForRole(fp, 'business-developer');
  const tester = formatCodebaseFingerprintForRole(fp, 'tester');
  const devScoped = formatCodebaseFingerprintForRole(fp, 'developer', [
    'Account',
    'force-app/main/default/classes/AccountService.cls',
  ]);
  const architect = formatCodebaseFingerprintForRole(fp, 'architect');

  // Significant size reductions vs full enterprise fingerprint
  assert.ok(bd.length < full.length * 0.35, `Expected BD (${bd.length}) << full (${full.length})`);
  assert.ok(tester.length < full.length * 0.25, `Expected Tester (${tester.length}) << full (${full.length})`);
  assert.ok(devScoped.length < full.length * 0.45, `Expected scoped Dev (${devScoped.length}) << full (${full.length})`);
  assert.ok(architect.length < full.length, `Expected Architect (${architect.length}) < full (${full.length})`);

  // Business Developer includes essentials and caps conventions at 600 chars
  assert.ok(bd.includes('force-app, sales-app'));
  assert.ok(bd.includes('LWC Components'));
  assert.ok(bd.includes('Agentforce DX Assets'));
  assert.ok(bd.includes('... [truncated]'));
  assert.ok(!bd.includes('CustomObj20__c'));

  // Tester includes mocking, capped test utilities (15), and LWC Jest count — no triggers/flows/creds
  assert.ok(tester.includes('fflib_ApexMocks'));
  assert.ok(tester.includes('TestDataFactory_14'));
  assert.ok(!tester.includes('TestDataFactory_15'));
  assert.ok(tester.includes('(+10 more)'));
  assert.ok(tester.includes('18 of 24'));
  assert.ok(!tester.includes('CustomObj01__c'));

  // Developer with Account scope filters triggers/flows to Account and omits unrelated creds/channels/permSets
  assert.ok(devScoped.includes('Account: AccountTrigger'));
  assert.ok(!devScoped.includes('CustomObj05__c'));
  assert.ok(!devScoped.includes('ErpCred_0'));
  assert.ok(!devScoped.includes('PermSet_0'));
  assert.ok(!devScoped.includes('Channel_0'));

  // Architect caps at 35 triggers, 25 flows, 15 secondary
  assert.ok(architect.includes('(+10 more)')); // 45 - 35 triggers
  assert.ok(architect.includes('(+20 more)')); // 45 - 25 flows
  assert.ok(architect.includes('(+5 more)')); // 20 - 15 secondary
});

test('KV-cache prefix stability: initial and retry developer & tester prompts share identical static prefixes', () => {
  const pkg = {
    id: 'wp-1',
    title: 'Account Tier Service',
    specialty: 'apex-backend' as const,
    instructions: 'Implement AccountTierService with bulkified SOQL.',
    allowedFiles: ['force-app/main/default/classes/AccountTierService.cls'],
    dependsOn: [],
    requiredSkills: ['platform-apex-generate'],
  };

  const devInitial = buildDeveloperPackageUserPrompt({
    pkg,
    orgContext: 'Connected Sandbox Org: dev-sbx',
    skillIndexSection: '## Available Skills\n- platform-apex-generate: Apex authoring',
    upstreamSection: '',
    feedbackSection: '',
    existingFilesToRetrieve: [],
    isRetry: false,
  });
  const devRetry = buildDeveloperPackageUserPrompt({
    pkg,
    orgContext: 'Connected Sandbox Org: dev-sbx',
    skillIndexSection: '## Available Skills\n- platform-apex-generate: Apex authoring',
    upstreamSection: '',
    feedbackSection: '### FAILURES / REVIEW FEEDBACK TO FIX\n- NullPointerException on line 42',
    existingFilesToRetrieve: [],
    isRetry: true,
  });

  const devStaticAnchor = `ALLOWED FILES:\n- ${pkg.allowedFiles[0]}`;
  const devInitialPrefix = devInitial.slice(0, devInitial.indexOf(devStaticAnchor) + devStaticAnchor.length);
  assert.ok(devRetry.startsWith(devInitialPrefix), 'Developer retry prompt must share exact static prefix with initial prompt');
  assert.ok(devRetry.indexOf('RETRY / FIX') > devRetry.indexOf(devStaticAnchor));
  assert.ok(devRetry.indexOf('NullPointerException') > devRetry.indexOf('RETRY / FIX'));

  const testPkg = {
    id: 'tp-1',
    title: 'Account Tier Tests',
    instructions: 'Write unit tests with Assert.*',
    targetDeveloperPackages: ['wp-1'],
    testClassNames: ['AccountTierServiceTest'],
    allowedFiles: ['force-app/main/default/classes/AccountTierServiceTest.cls'],
  };

  const testerInitial = buildTesterPackageUserPrompt({
    testPkg,
    orgContext: 'Connected Sandbox Org: dev-sbx',
    skillIndexSection: '## Available Skills\n- platform-apex-test-generate: Apex tests',
    handoverSections: ['### Developer Package: wp-1\nFiles: AccountTierService.cls\nHandover:\nImplemented service.'],
    modifiedWorkspaceSection: '',
    feedbackSection: '',
    isRetry: false,
  });
  const testerRetry = buildTesterPackageUserPrompt({
    testPkg,
    orgContext: 'Connected Sandbox Org: dev-sbx',
    skillIndexSection: '## Available Skills\n- platform-apex-test-generate: Apex tests',
    handoverSections: ['### Developer Package: wp-1\nFiles: AccountTierService.cls\nHandover:\nImplemented service.'],
    modifiedWorkspaceSection: '',
    feedbackSection: '### PRIOR TEST / REVIEW FAILURES TO ADDRESS\n- Coverage is 68%, need >= 75%',
    isRetry: true,
  });

  const testerStaticAnchor = 'Implemented service.';
  const testerInitialPrefix = testerInitial.slice(
    0,
    testerInitial.indexOf(testerStaticAnchor) + testerStaticAnchor.length
  );
  assert.ok(
    testerRetry.startsWith(testerInitialPrefix),
    'Tester retry prompt must share exact static prefix with initial prompt'
  );
  assert.ok(testerRetry.indexOf('RETRY / FIX') > testerRetry.indexOf(testerStaticAnchor));
  assert.ok(testerRetry.indexOf('Coverage is 68%') > testerRetry.indexOf('RETRY / FIX'));
});

test('compactSkillDescription defaults to 80-char cap', () => {
  const verbose =
    'Primary Apex authoring skill for class generation, refactoring, bulkified selectors, domain services, and code review across enterprise orgs.';
  const compacted = compactSkillDescription(verbose);
  assert.ok(compacted.length <= 80, `Expected <= 80 chars, got ${compacted.length}: "${compacted}"`);
  assert.ok(compacted.endsWith('…'));
});

test('formatBlastRadiusForPrompt deduplicates already-shown components from impactedFiles and respects tight caps', () => {
  const formatted = formatBlastRadiusForPrompt(
    {
      seedComponents: ['ApexClass:AccountService'],
      callers: ['AccountController', ...Array.from({ length: 24 }, (_, i) => `Caller_${i}`)],
      callees: [],
      impactedTriggers: ['AccountTrigger'],
      impactedFlows: ['Account_AfterSave'],
      impactedValidationRules: ['Account.Require_Name'],
      impactedPermissionSets: ['Sales_Access'],
      impactedTestClasses: ['AccountServiceTest'],
      impactedFiles: [
        'force-app/main/default/classes/AccountService.cls',
        'force-app/main/default/classes/AccountController.cls',
        'force-app/main/default/triggers/AccountTrigger.trigger',
        'force-app/main/default/flows/Account_AfterSave.flow-meta.xml',
        'force-app/main/default/objects/Account/validationRules/Require_Name.validationRule-meta.xml',
        'force-app/main/default/permissionsets/Sales_Access.permissionset-meta.xml',
        'force-app/main/default/classes/AccountServiceTest.cls',
        'force-app/main/default/classes/UnlistedHelper.cls',
      ],
      toolingEdgesCount: 0,
    },
    { maxPerCategory: 20, maxImpactedFiles: 25 }
  );

  // Tight cap applied to callers (25 -> 20 + 5 more)
  assert.ok(formatted.includes('(+5 more)'));
  // Already-shown components are omitted from Existing Impacted Files
  const filesLine = formatted
    .split('\n')
    .find((l) => l.startsWith('- Existing Impacted Files'));
  assert.ok(filesLine, 'Expected Existing Impacted Files line for UnlistedHelper.cls');
  assert.ok(filesLine.includes('UnlistedHelper.cls'));
  assert.ok(!filesLine.includes('AccountService.cls'));
  assert.ok(!filesLine.includes('AccountController.cls'));
  assert.ok(!filesLine.includes('AccountTrigger.trigger'));
  assert.ok(!filesLine.includes('Account_AfterSave.flow-meta.xml'));
  assert.ok(!filesLine.includes('Require_Name.validationRule-meta.xml'));
  assert.ok(!filesLine.includes('Sales_Access.permissionset-meta.xml'));
  assert.ok(!filesLine.includes('AccountServiceTest.cls'));
});

test('analyzeFeatureBlastRadius ignores ambiguous English SObject words in plain prose unless explicitly scoped', async () => {
  clearDependencyGraphCache();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-tok-blast-'));
  try {
    await fs.writeFile(
      path.join(tmp, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' })
    );
    const triggersDir = path.join(tmp, 'force-app', 'main', 'default', 'triggers');
    await fs.mkdir(triggersDir, { recursive: true });
    await fs.writeFile(path.join(triggersDir, 'CaseTrigger.trigger'), 'trigger CaseTrigger on Case (before insert) {}');
    await fs.writeFile(path.join(triggersDir, 'OrderTrigger.trigger'), 'trigger OrderTrigger on Order (before insert) {}');

    // Plain prose with capitalized "Case" / "Order" / "User" should NOT match SObject triggers
    const proseResult = await analyzeFeatureBlastRadius(tmp, [
      'Case of invalid input should show a message. Order of items must stay alphabetical. User can click cancel.',
    ]);
    assert.deepEqual(proseResult.impactedTriggers, []);

    // Explicit domain hint or backticked SObject SHOULD match
    const domainResult = await analyzeFeatureBlastRadius(tmp, ['Case', 'Update `Order` sync status']);
    assert.ok(domainResult.impactedTriggers.includes('CaseTrigger'));
    assert.ok(domainResult.impactedTriggers.includes('OrderTrigger'));
  } finally {
    clearDependencyGraphCache();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('MCP resources/read strips transcript and routingDecisions from SpecSession and returns compact JSON', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-tok-mcp-'));
  const tmpSpecs = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-tok-mcp-specs-'));
  const prevSpecs = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = tmpSpecs;
  try {
    const now = new Date().toISOString();
    const session: SpecSession = {
      id: 'spec-tok-1',
      featureTitle: 'Lean MCP Session',
      featureRequest: 'Test compact MCP output',
      attachedFiles: [],
      status: 'open',
      currentStage: 'architect',
      transcript: 'VERY_LONG_TRANSCRIPT '.repeat(200),
      routingDecisions: [
        {
          role: 'architect',
          tier: 'standard',
          selectedModel: 'test-model',
          provider: 'openai',
          reason: 'default',
          timestamp: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    await saveSpecSession(tmp, session);

    const resp = (await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'billes://specs/spec-tok-1' } },
      tmp
    )) as { result?: { contents?: Array<{ text: string }> } };

    const text = resp.result?.contents?.[0]?.text ?? '';
    assert.ok(text.length > 0);
    assert.ok(!text.includes('\n  '), 'Expected compact JSON without pretty-print indentation');
    const parsed = JSON.parse(text) as Record<string, unknown>;
    assert.equal(parsed.id, 'spec-tok-1');
    assert.equal(parsed.transcript, undefined);
    assert.equal(parsed.routingDecisions, undefined);
  } finally {
    if (prevSpecs === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevSpecs;
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(tmpSpecs, { recursive: true, force: true });
  }
});

test('filterSkillIndexForRole filters SF, Agentforce, declarative-only, and disabled skills across all flows', () => {
  const index = [
    '- platform-apex-generate: Apex authoring',
    '- platform-permission-set-generate: PermissionSet XML',
    '- agentforce-dx: Agentforce DX metadata',
    '- flows: Flow XML standards',
    '- custom-local-skill: Local project skill',
  ].join('\n');

  const noSf = filterSkillIndexForRole(index, undefined, { salesforceEnabled: false });
  assert.ok(!noSf.includes('platform-apex-generate'));
  assert.ok(!noSf.includes('agentforce-dx'));
  assert.ok(!noSf.includes('flows'));
  assert.ok(noSf.includes('custom-local-skill'));

  const noAgentforce = filterSkillIndexForRole(index, undefined, {
    salesforceEnabled: true,
    agentforceEnabled: false,
  });
  assert.ok(noAgentforce.includes('platform-apex-generate'));
  assert.ok(!noAgentforce.includes('agentforce-dx'));

  const declarativeOnly = filterSkillIndexForRole(index, undefined, {
    salesforceEnabled: true,
    agentforceEnabled: true,
    salesforceScope: 'declarative',
    disabledSkills: ['custom-local-skill'],
  });
  assert.ok(!declarativeOnly.includes('platform-apex-generate'));
  assert.ok(declarativeOnly.includes('platform-permission-set-generate'));
  assert.ok(declarativeOnly.includes('flows'));
  assert.ok(!declarativeOnly.includes('custom-local-skill'));
});
