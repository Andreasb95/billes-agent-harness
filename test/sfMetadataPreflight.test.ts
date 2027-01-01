import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SwarmPlan } from '../src/config/schemas/swarmPlan';
import {
  buildPackageXmlFromFiles,
  inferMetadataComponentSpec,
} from '../src/utils/sfdxProject';
import {
  classifySalesforceScope,
  isDeclarativeMetadataPath,
} from '../src/core/salesforceScope';
import {
  runLocalMetadataPreflightGate,
  validateCoreSalesforceXmlSemantics,
} from '../src/core/gates/localMetadataPreflightGate';

test('inferMetadataComponentSpec maps all extended SFDX metadata types accurately', () => {
  const cases: Array<[string, string]> = [
    [
      'force-app/main/default/externalCredentials/ERP_OAuth.externalCredential-meta.xml',
      'ExternalCredential:ERP_OAuth',
    ],
    [
      'force-app/main/default/permissionsetgroups/Sales_Leadership.permissionsetgroup-meta.xml',
      'PermissionSetGroup:Sales_Leadership',
    ],
    [
      'force-app/main/default/globalValueSets/Regions.globalValueSet-meta.xml',
      'GlobalValueSet:Regions',
    ],
    [
      'force-app/main/default/standardValueSets/AccountType.standardValueSet-meta.xml',
      'StandardValueSet:AccountType',
    ],
    [
      'force-app/main/default/customPermissions/Bypass_Validation.customPermission-meta.xml',
      'CustomPermission:Bypass_Validation',
    ],
    [
      'force-app/main/default/connectedApps/Partner_Portal.connectedApp-meta.xml',
      'ConnectedApp:Partner_Portal',
    ],
    [
      'force-app/main/default/externalClientApps/Mobile_ECA.eca-meta.xml',
      'ExternalClientApplication:Mobile_ECA',
    ],
    [
      'force-app/main/default/extlClntAppOauthSettings/Mobile_ECA_oauth.ecaOauth-meta.xml',
      'ExtlClntAppOauthSettings:Mobile_ECA_oauth',
    ],
    [
      'force-app/main/default/extlClntAppGlobalOauthSets/Mobile_ECA_glbloauth.ecaGlblOauth-meta.xml',
      'ExtlClntAppGlobalOauthSettings:Mobile_ECA_glbloauth',
    ],
    [
      'force-app/main/default/extlClntAppPolicies/Mobile_ECA_plcy.ecaPlcy-meta.xml',
      'ExtlClntAppConfigurablePolicies:Mobile_ECA_plcy',
    ],
    [
      'force-app/main/default/extlClntAppOauthPolicies/Mobile_ECA_oauthPlcy.ecaOauthPlcy-meta.xml',
      'ExtlClntAppOauthConfigurablePolicies:Mobile_ECA_oauthPlcy',
    ],
    [
      'force-app/main/default/experiences/Customer_Portal1/views/home.json',
      'ExperienceBundle:Customer_Portal1',
    ],
    [
      'force-app/main/default/experiences/Customer_Portal1.site-meta.xml',
      'ExperienceBundle:Customer_Portal1',
    ],
    [
      'force-app/main/default/pages/InvoicePdf.page',
      'ApexPage:InvoicePdf',
    ],
    [
      'force-app/main/default/pages/InvoicePdf.page-meta.xml',
      'ApexPage:InvoicePdf',
    ],
    [
      'force-app/main/default/components/InvoiceHeader.component',
      'ApexComponent:InvoiceHeader',
    ],
    [
      'force-app/main/default/components/InvoiceHeader.component-meta.xml',
      'ApexComponent:InvoiceHeader',
    ],
    [
      'force-app/main/default/objects/Account/listViews/All_Enterprise.listView-meta.xml',
      'ListView:Account.All_Enterprise',
    ],
    [
      'force-app/main/default/objects/Opportunity/fieldSets/Pipeline_Columns.fieldSet-meta.xml',
      'FieldSet:Opportunity.Pipeline_Columns',
    ],
    [
      'force-app/main/default/objects/Account/webLinks/Open_ERP.webLink-meta.xml',
      'WebLink:Account.Open_ERP',
    ],
    [
      'force-app/main/default/notificationtypes/Deal_Won_Alert.notiftype-meta.xml',
      'CustomNotificationType:Deal_Won_Alert',
    ],
    [
      'force-app/main/default/email/unfiled$public/Welcome_Email.email',
      'EmailTemplate:unfiled$public/Welcome_Email',
    ],
    [
      'force-app/main/default/email/Sales_Templates/Follow_Up.email-meta.xml',
      'EmailTemplate:Sales_Templates/Follow_Up',
    ],
  ];

  for (const [relFile, expected] of cases) {
    assert.equal(inferMetadataComponentSpec(relFile), expected, `Failed for ${relFile}`);
  }
});

test('buildPackageXmlFromFiles builds valid package.xml for extended SFDX metadata types', () => {
  const xml = buildPackageXmlFromFiles(
    [
      'force-app/main/default/externalCredentials/ERP_OAuth.externalCredential-meta.xml',
      'force-app/main/default/permissionsetgroups/Sales_Ops_Group.permissionsetgroup-meta.xml',
      'force-app/main/default/globalValueSets/Regions.globalValueSet-meta.xml',
      'force-app/main/default/objects/Account/listViews/All_Accounts.listView-meta.xml',
      'force-app/main/default/objects/Account/fieldSets/Summary_Fields.fieldSet-meta.xml',
      'force-app/main/default/objects/Account/webLinks/Open_ERP.webLink-meta.xml',
      'force-app/main/default/pages/InvoicePdf.page',
      'force-app/main/default/pages/InvoicePdf.page-meta.xml',
      'force-app/main/default/components/InvoiceHeader.component',
      'force-app/main/default/components/InvoiceHeader.component-meta.xml',
      'force-app/main/default/experiences/PartnerSite1/routes/home.json',
      'force-app/main/default/email/unfiled$public/Welcome.email',
      'force-app/main/default/email/unfiled$public/Welcome.email-meta.xml',
      'force-app/main/default/externalClientApps/Mobile_ECA.eca-meta.xml',
    ],
    '62.0'
  );

  assert.ok(xml, 'Expected package.xml to be generated');
  assert.match(xml, /<name>ExternalCredential<\/name>/);
  assert.match(xml, /<members>ERP_OAuth<\/members>/);
  assert.match(xml, /<name>PermissionSetGroup<\/name>/);
  assert.match(xml, /<name>GlobalValueSet<\/name>/);
  assert.match(xml, /<members>Account\.All_Accounts<\/members>/);
  assert.match(xml, /<name>ListView<\/name>/);
  assert.match(xml, /<members>Account\.Summary_Fields<\/members>/);
  assert.match(xml, /<name>FieldSet<\/name>/);
  assert.match(xml, /<members>Account\.Open_ERP<\/members>/);
  assert.match(xml, /<name>WebLink<\/name>/);
  assert.match(xml, /<name>ApexPage<\/name>/);
  assert.match(xml, /<members>InvoicePdf<\/members>/);
  assert.match(xml, /<name>ApexComponent<\/name>/);
  assert.match(xml, /<members>InvoiceHeader<\/members>/);
  assert.match(xml, /<name>ExperienceBundle<\/name>/);
  assert.match(xml, /<members>PartnerSite1<\/members>/);
  assert.match(xml, /<name>EmailTemplate<\/name>/);
  assert.match(xml, /<members>unfiled\$public\/Welcome<\/members>/);
  assert.match(xml, /<name>ExternalClientApplication<\/name>/);
  assert.match(xml, /<version>62\.0<\/version>/);
});

test('isDeclarativeMetadataPath and classifySalesforceScope classify new declarative paths and exclude code files', () => {
  const declarativePaths = [
    'force-app/main/default/permissionsetgroups/Sales_Group.permissionsetgroup-meta.xml',
    'force-app/main/default/globalValueSets/Regions.globalValueSet-meta.xml',
    'force-app/main/default/standardValueSets/AccountType.standardValueSet-meta.xml',
    'force-app/main/default/customPermissions/Can_Approve.customPermission-meta.xml',
    'force-app/main/default/namedCredentials/ERP_API.namedCredential-meta.xml',
    'force-app/main/default/externalCredentials/ERP_Auth.externalCredential-meta.xml',
    'force-app/main/default/objects/Account/listViews/All_Enterprise.listView-meta.xml',
    'force-app/main/default/objects/Account/fieldSets/Card_Fields.fieldSet-meta.xml',
    'force-app/main/default/objects/Account/webLinks/Open_Portal.webLink-meta.xml',
    'force-app/main/default/notificationtypes/Deal_Alert.notiftype-meta.xml',
    'force-app/main/default/connectedApps/Portal.connectedApp-meta.xml',
    'force-app/main/default/extlClntApps/Mobile_ECA.eca-meta.xml',
    'force-app/main/default/externalClientApps/Mobile_ECA.eca-meta.xml',
  ];

  for (const p of declarativePaths) {
    assert.equal(isDeclarativeMetadataPath(p), true, `Expected declarative: ${p}`);
  }

  const nonDeclarativePaths = [
    'force-app/main/default/pages/InvoicePdf.page',
    'force-app/main/default/pages/InvoicePdf.page-meta.xml',
    'force-app/main/default/components/InvoiceHeader.component',
    'force-app/main/default/components/InvoiceHeader.component-meta.xml',
    'force-app/main/default/classes/AccountService.cls',
    'force-app/main/default/triggers/AccountTrigger.trigger',
  ];

  for (const p of nonDeclarativePaths) {
    assert.equal(isDeclarativeMetadataPath(p), false, `Expected NOT declarative: ${p}`);
  }

  const declarativePlan: SwarmPlan = {
    architectureSummary: 'Add ExternalCredential, PermissionSetGroup, and ListView.',
    complexity: 'low',
    complexityRationale: 'Declarative config only.',
    suggestedBranchName: 'feat/config-update',
    detectedMockingPattern: 'None',
    existingFilesToRetrieve: [],
    openQuestions: [],
    designDecisions: [],
    developerPackages: [
      {
        id: 'wp-1',
        specialty: 'metadata-config',
        title: 'Config Metadata',
        instructions: 'Create declarative metadata files.',
        requiredSkills: [],
        allowedFiles: declarativePaths,
        dependsOn: [],
      },
    ],
    testPackages: [],
  };
  assert.equal(classifySalesforceScope({ plan: declarativePlan }), 'declarative');
});

test('validateCoreSalesforceXmlSemantics validates .object-meta.xml and .md-meta.xml semantics', () => {
  // Missing <CustomObject> root
  const badRoot = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/objects/Invoice__c/Invoice__c.object-meta.xml',
    '<InvalidRoot><label>Invoice</label></InvalidRoot>'
  );
  assert.ok(badRoot);
  assert.equal(badRoot.componentType, 'CustomObject');
  assert.match(badRoot.problem, /Root <CustomObject>/);

  // Full custom object (__c) missing deploymentStatus, sharingModel, nameField
  const badCustomObj = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/objects/Invoice__c/Invoice__c.object-meta.xml',
    '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata"><label>Invoice</label><pluralLabel>Invoices</pluralLabel></CustomObject>'
  );
  assert.ok(badCustomObj);
  assert.equal(badCustomObj.componentType, 'CustomObject');
  assert.match(badCustomObj.problem, /<deploymentStatus>/);
  assert.match(badCustomObj.problem, /<sharingModel>/);
  assert.match(badCustomObj.problem, /<nameField>/);

  // Valid custom object (__c)
  const validCustomObj = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/objects/Invoice__c/Invoice__c.object-meta.xml',
    `<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">
      <label>Invoice</label>
      <pluralLabel>Invoices</pluralLabel>
      <deploymentStatus>Deployed</deploymentStatus>
      <sharingModel>ReadWrite</sharingModel>
      <nameField><label>Invoice Name</label><type>Text</type></nameField>
    </CustomObject>`
  );
  assert.equal(validCustomObj, undefined);

  // Standard object without deploymentStatus/nameField must NOT false-positive
  const validStdObj = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/objects/Account/Account.object-meta.xml',
    '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata"><enableHistory>true</enableHistory></CustomObject>'
  );
  assert.equal(validStdObj, undefined);

  // Partial/delta custom object without <label> must NOT false-positive
  const partialCustomObj = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/objects/Invoice__c/Invoice__c.object-meta.xml',
    '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata"><enableHistory>true</enableHistory></CustomObject>'
  );
  assert.equal(partialCustomObj, undefined);

  // Custom Metadata Type object (__mdt) must NOT false-positive
  const validCmdtObj = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/objects/Feature_Flag__mdt/Feature_Flag__mdt.object-meta.xml',
    '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata"><label>Feature Flag</label><visibility>Public</visibility></CustomObject>'
  );
  assert.equal(validCmdtObj, undefined);

  // .md-meta.xml missing root
  const badMdRoot = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/customMetadata/Feature_Flag.Enable_V2.md-meta.xml',
    '<CustomObject><label>Enable V2</label></CustomObject>'
  );
  assert.ok(badMdRoot);
  assert.equal(badMdRoot.componentType, 'CustomMetadata');
  assert.match(badMdRoot.problem, /Root <CustomMetadata>/);

  // .md-meta.xml missing <label>
  const badMdLabel = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/customMetadata/Feature_Flag.Enable_V2.md-meta.xml',
    '<CustomMetadata xmlns="http://soap.sforce.com/2006/04/metadata"><protected>false</protected></CustomMetadata>'
  );
  assert.ok(badMdLabel);
  assert.equal(badMdLabel.componentType, 'CustomMetadata');
  assert.match(badMdLabel.problem, /<label>/);

  // Valid .md-meta.xml
  const validMd = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/customMetadata/Feature_Flag.Enable_V2.md-meta.xml',
    '<CustomMetadata xmlns="http://soap.sforce.com/2006/04/metadata"><label>Enable V2</label><protected>false</protected></CustomMetadata>'
  );
  assert.equal(validMd, undefined);
});

test('validateCoreSalesforceXmlSemantics validates Record-Triggered Flow <object> and Flow loop DML/SOQL anti-pattern', () => {
  // Record-Triggered Flow missing <object>
  const rtfMissingObj = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/flows/Account_After_Save.flow-meta.xml',
    `<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
      <apiVersion>62.0</apiVersion>
      <processType>AutoLaunchedFlow</processType>
      <status>Active</status>
      <start>
        <triggerType>RecordAfterSave</triggerType>
        <recordTriggerType>CreateAndUpdate</recordTriggerType>
      </start>
    </Flow>`
  );
  assert.ok(rtfMissingObj);
  assert.equal(rtfMissingObj.componentType, 'Flow');
  assert.match(rtfMissingObj.problem, /without an <object>/);

  // Record-Triggered Flow WITH <object> passes
  const rtfValid = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/flows/Account_After_Save.flow-meta.xml',
    `<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
      <apiVersion>62.0</apiVersion>
      <processType>AutoLaunchedFlow</processType>
      <status>Active</status>
      <start>
        <object>Account</object>
        <triggerType>RecordAfterSave</triggerType>
        <recordTriggerType>CreateAndUpdate</recordTriggerType>
      </start>
    </Flow>`
  );
  assert.equal(rtfValid, undefined);

  // Scheduled Flow without <object> passes (no false positive)
  const scheduledValid = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/flows/Nightly_Job.flow-meta.xml',
    `<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
      <apiVersion>62.0</apiVersion>
      <processType>AutoLaunchedFlow</processType>
      <status>Active</status>
      <start>
        <triggerType>Scheduled</triggerType>
      </start>
    </Flow>`
  );
  assert.equal(scheduledValid, undefined);

  // Direct DML (<recordUpdates>) inside <loops> -> caught
  const dmlInLoop = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/flows/Bad_Loop_Update.flow-meta.xml',
    `<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
      <apiVersion>62.0</apiVersion>
      <processType>AutoLaunchedFlow</processType>
      <status>Active</status>
      <loops>
        <name>Loop_Accounts</name>
        <nextValueConnector><targetReference>Update_Single_Account</targetReference></nextValueConnector>
      </loops>
      <recordUpdates>
        <name>Update_Single_Account</name>
        <connector><targetReference>Loop_Accounts</targetReference></connector>
      </recordUpdates>
    </Flow>`
  );
  assert.ok(dmlInLoop);
  assert.equal(dmlInLoop.componentType, 'Flow');
  assert.match(dmlInLoop.problem, /<recordUpdates> "Update_Single_Account"/);
  assert.match(dmlInLoop.problem, /loop "Loop_Accounts"/);

  // Indirect SOQL (<recordLookups>) via <decisions> inside <loops> -> caught
  const soqlViaDecisionInLoop = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/flows/Bad_Loop_Query.flow-meta.xml',
    `<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
      <apiVersion>62.0</apiVersion>
      <processType>AutoLaunchedFlow</processType>
      <status>Active</status>
      <loops>
        <name>Loop_Opps</name>
        <nextValueConnector><targetReference>Check_Stage</targetReference></nextValueConnector>
        <noMoreValuesConnector><targetReference>Final_Update</targetReference></noMoreValuesConnector>
      </loops>
      <decisions>
        <name>Check_Stage</name>
        <rules>
          <name>Is_Won</name>
          <connector><targetReference>Get_Line_Items</targetReference></connector>
        </rules>
        <defaultConnector><targetReference>Loop_Opps</targetReference></defaultConnector>
      </decisions>
      <recordLookups>
        <name>Get_Line_Items</name>
        <connector><targetReference>Loop_Opps</targetReference></connector>
      </recordLookups>
      <recordUpdates>
        <name>Final_Update</name>
      </recordUpdates>
    </Flow>`
  );
  assert.ok(soqlViaDecisionInLoop);
  assert.match(soqlViaDecisionInLoop.problem, /<recordLookups> "Get_Line_Items"/);

  // Bulkified Flow: SOQL before loop, Assignment inside loop, DML after noMoreValuesConnector -> PASSES
  const bulkifiedFlow = validateCoreSalesforceXmlSemantics(
    'force-app/main/default/flows/Good_Bulkified_Flow.flow-meta.xml',
    `<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
      <apiVersion>62.0</apiVersion>
      <processType>AutoLaunchedFlow</processType>
      <status>Active</status>
      <recordLookups>
        <name>Get_Accounts</name>
        <connector><targetReference>Loop_Accounts</targetReference></connector>
      </recordLookups>
      <loops>
        <name>Loop_Accounts</name>
        <nextValueConnector><targetReference>Assign_Collection</targetReference></nextValueConnector>
        <noMoreValuesConnector><targetReference>Bulk_Update_Accounts</targetReference></noMoreValuesConnector>
      </loops>
      <assignments>
        <name>Assign_Collection</name>
        <connector><targetReference>Loop_Accounts</targetReference></connector>
      </assignments>
      <recordUpdates>
        <name>Bulk_Update_Accounts</name>
      </recordUpdates>
    </Flow>`
  );
  assert.equal(bulkifiedFlow, undefined);
});

test('runLocalMetadataPreflightGate enforces companion -meta.xml for .page, .component, and .resource files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-companion-preflight-'));
  try {
    const pagesDir = path.join(tmpDir, 'force-app', 'main', 'default', 'pages');
    const compsDir = path.join(tmpDir, 'force-app', 'main', 'default', 'components');
    const resDir = path.join(tmpDir, 'force-app', 'main', 'default', 'staticresources');
    await fs.mkdir(pagesDir, { recursive: true });
    await fs.mkdir(compsDir, { recursive: true });
    await fs.mkdir(resDir, { recursive: true });

    await fs.writeFile(path.join(pagesDir, 'InvoicePdf.page'), '<apex:page>Hi</apex:page>', 'utf-8');
    await fs.writeFile(path.join(compsDir, 'InvoiceHeader.component'), '<apex:component>Hdr</apex:component>', 'utf-8');
    await fs.writeFile(path.join(resDir, 'BrandLogo.resource'), 'binary-placeholder', 'utf-8');

    const candidateFiles = [
      'force-app/main/default/pages/InvoicePdf.page',
      'force-app/main/default/components/InvoiceHeader.component',
      'force-app/main/default/staticresources/BrandLogo.resource',
    ];

    // Without companion files -> 3 failures
    const missingRes = await runLocalMetadataPreflightGate(tmpDir, candidateFiles, {
      requireCompanionMeta: true,
    });
    assert.equal(missingRes.success, false);
    assert.equal(missingRes.failures.length, 3);
    assert.deepEqual(
      missingRes.failures.map((f) => f.componentType).sort(),
      ['ApexComponent', 'ApexPage', 'StaticResource']
    );

    // Create valid companion -meta.xml files -> passes
    await fs.writeFile(
      path.join(pagesDir, 'InvoicePdf.page-meta.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><ApexPage xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><label>InvoicePdf</label></ApexPage>',
      'utf-8'
    );
    await fs.writeFile(
      path.join(compsDir, 'InvoiceHeader.component-meta.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><ApexComponent xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><label>InvoiceHeader</label></ApexComponent>',
      'utf-8'
    );
    await fs.writeFile(
      path.join(resDir, 'BrandLogo.resource-meta.xml'),
      '<?xml version="1.0" encoding="UTF-8"?><StaticResource xmlns="http://soap.sforce.com/2006/04/metadata"><cacheControl>Public</cacheControl><contentType>image/png</contentType></StaticResource>',
      'utf-8'
    );

    const okRes = await runLocalMetadataPreflightGate(tmpDir, candidateFiles, {
      requireCompanionMeta: true,
    });
    assert.equal(okRes.success, true);
    assert.equal(okRes.failures.length, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
