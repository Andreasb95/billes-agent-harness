import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  runLocalMetadataPreflightGate,
  validateCoreSalesforceXmlSemantics,
  validateLwcHtmlTemplate,
} from '../src/core/gates/localMetadataPreflightGate';

test('validateCoreSalesforceXmlSemantics validates CustomLabels (.labels-meta.xml)', () => {
  const file = 'force-app/main/default/labels/CustomLabels.labels-meta.xml';

  const valid = validateCoreSalesforceXmlSemantics(
    file,
    `<?xml version="1.0" encoding="UTF-8"?>
    <CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">
      <labels>
        <fullName>Welcome_Header</fullName>
        <language>en_US</language>
        <protected>false</protected>
        <shortDescription>Welcome Header</shortDescription>
        <value>Welcome to the Portal</value>
      </labels>
      <labels>
        <fullName>Save_Button</fullName>
        <language>en_US</language>
        <protected>true</protected>
        <shortDescription>Save Button</shortDescription>
        <value>Save</value>
      </labels>
    </CustomLabels>`
  );
  assert.equal(valid, undefined);

  const missingRoot = validateCoreSalesforceXmlSemantics(
    file,
    '<InvalidRoot><labels><fullName>A</fullName></labels></InvalidRoot>'
  );
  assert.ok(missingRoot);
  assert.equal(missingRoot.componentType, 'CustomLabels');
  assert.match(missingRoot.problem, /Root <CustomLabels>/);

  const missingFields = validateCoreSalesforceXmlSemantics(
    file,
    `<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">
      <labels>
        <fullName>Broken_Label</fullName>
        <language>en_US</language>
        <protected></protected>
        <value>Text</value>
      </labels>
    </CustomLabels>`
  );
  assert.ok(missingFields);
  assert.equal(missingFields.componentType, 'CustomLabels');
  assert.match(missingFields.problem, /<protected>/);
  assert.match(missingFields.problem, /<shortDescription>/);
});

test('validateCoreSalesforceXmlSemantics validates FlexiPage (.flexipage-meta.xml)', () => {
  const file = 'force-app/main/default/flexipages/Account_Record_Page.flexipage-meta.xml';

  const valid = validateCoreSalesforceXmlSemantics(
    file,
    `<?xml version="1.0" encoding="UTF-8"?>
    <FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">
      <masterLabel>Account Record Page</masterLabel>
      <type>RecordPage</type>
      <flexiPageRegions>
        <name>header</name>
        <type>Region</type>
      </flexiPageRegions>
    </FlexiPage>`
  );
  assert.equal(valid, undefined);

  const badRoot = validateCoreSalesforceXmlSemantics(
    file,
    '<Page><masterLabel>Test</masterLabel><type>RecordPage</type><flexiPageRegions /></Page>'
  );
  assert.ok(badRoot);
  assert.equal(badRoot.componentType, 'FlexiPage');
  assert.match(badRoot.problem, /Root <FlexiPage>/);

  const missingLabel = validateCoreSalesforceXmlSemantics(
    file,
    `<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">
      <type>AppPage</type>
      <flexiPageRegions><name>main</name></flexiPageRegions>
    </FlexiPage>`
  );
  assert.ok(missingLabel);
  assert.equal(missingLabel.componentType, 'FlexiPage');
  assert.match(missingLabel.problem, /<masterLabel>/);

  const missingType = validateCoreSalesforceXmlSemantics(
    file,
    `<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">
      <masterLabel>My Page</masterLabel>
      <flexiPageRegions><name>main</name></flexiPageRegions>
    </FlexiPage>`
  );
  assert.ok(missingType);
  assert.equal(missingType.componentType, 'FlexiPage');
  assert.match(missingType.problem, /<type>/);

  const missingRegions = validateCoreSalesforceXmlSemantics(
    file,
    `<FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata">
      <masterLabel>My Page</masterLabel>
      <type>AppPage</type>
    </FlexiPage>`
  );
  assert.ok(missingRegions);
  assert.equal(missingRegions.componentType, 'FlexiPage');
  assert.match(missingRegions.problem, /<flexiPageRegions>/);
});

test('validateCoreSalesforceXmlSemantics validates NamedCredential and ExternalCredential', () => {
  const ncFile = 'force-app/main/default/namedCredentials/ERP_API.namedCredential-meta.xml';
  const ecFile = 'force-app/main/default/externalCredentials/ERP_OAuth.externalCredential-meta.xml';

  // Valid NamedCredential
  assert.equal(
    validateCoreSalesforceXmlSemantics(
      ncFile,
      `<NamedCredential xmlns="http://soap.sforce.com/2006/04/metadata">
        <label>ERP API</label>
        <endpoint>https://api.example.com</endpoint>
      </NamedCredential>`
    ),
    undefined
  );

  // Invalid NamedCredential: missing root
  const ncBadRoot = validateCoreSalesforceXmlSemantics(ncFile, '<Other><label>ERP</label></Other>');
  assert.ok(ncBadRoot);
  assert.equal(ncBadRoot.componentType, 'NamedCredential');
  assert.match(ncBadRoot.problem, /Root <NamedCredential>/);

  // Invalid NamedCredential: missing <label>
  const ncNoLabel = validateCoreSalesforceXmlSemantics(
    ncFile,
    '<NamedCredential xmlns="http://soap.sforce.com/2006/04/metadata"><endpoint>https://api.example.com</endpoint></NamedCredential>'
  );
  assert.ok(ncNoLabel);
  assert.equal(ncNoLabel.componentType, 'NamedCredential');
  assert.match(ncNoLabel.problem, /<label>/);

  // Valid ExternalCredential
  assert.equal(
    validateCoreSalesforceXmlSemantics(
      ecFile,
      `<ExternalCredential xmlns="http://soap.sforce.com/2006/04/metadata">
        <label>ERP OAuth</label>
        <authenticationProtocol>Oauth</authenticationProtocol>
      </ExternalCredential>`
    ),
    undefined
  );

  // Invalid ExternalCredential: missing root
  const ecBadRoot = validateCoreSalesforceXmlSemantics(
    ecFile,
    '<NamedCredential><label>ERP</label><authenticationProtocol>Oauth</authenticationProtocol></NamedCredential>'
  );
  assert.ok(ecBadRoot);
  assert.equal(ecBadRoot.componentType, 'ExternalCredential');
  assert.match(ecBadRoot.problem, /Root <ExternalCredential>/);

  // Invalid ExternalCredential: missing <label>
  const ecNoLabel = validateCoreSalesforceXmlSemantics(
    ecFile,
    '<ExternalCredential xmlns="http://soap.sforce.com/2006/04/metadata"><authenticationProtocol>Custom</authenticationProtocol></ExternalCredential>'
  );
  assert.ok(ecNoLabel);
  assert.equal(ecNoLabel.componentType, 'ExternalCredential');
  assert.match(ecNoLabel.problem, /<label>/);

  // Invalid ExternalCredential: missing <authenticationProtocol>
  const ecNoProto = validateCoreSalesforceXmlSemantics(
    ecFile,
    '<ExternalCredential xmlns="http://soap.sforce.com/2006/04/metadata"><label>ERP OAuth</label></ExternalCredential>'
  );
  assert.ok(ecNoProto);
  assert.equal(ecNoProto.componentType, 'ExternalCredential');
  assert.match(ecNoProto.problem, /<authenticationProtocol>/);
});

test('validateCoreSalesforceXmlSemantics enforces 40-char API name limit for CustomObjects and CustomFields', () => {
  const stem40 = 'A'.repeat(40);
  const stem41 = 'A'.repeat(41);

  const minimalObjXml = '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata"><enableHistory>true</enableHistory></CustomObject>';
  const minimalFieldXml = '<CustomField xmlns="http://soap.sforce.com/2006/04/metadata"><type>Text</type><length>80</length></CustomField>';

  // CustomObject: 40-char stem passes (__c, __mdt, __e, and namespaced ns__...)
  assert.equal(
    validateCoreSalesforceXmlSemantics(`force-app/main/default/objects/${stem40}__c/${stem40}__c.object-meta.xml`, minimalObjXml),
    undefined
  );
  assert.equal(
    validateCoreSalesforceXmlSemantics(`force-app/main/default/objects/ns__ValidName__c/ns__ValidName__c.object-meta.xml`, minimalObjXml),
    undefined
  );
  assert.equal(
    validateCoreSalesforceXmlSemantics(`force-app/main/default/objects/ns__${stem40}__c/ns__${stem40}__c.object-meta.xml`, minimalObjXml),
    undefined
  );
  assert.equal(
    validateCoreSalesforceXmlSemantics(`force-app/main/default/objects/${stem40}__mdt/${stem40}__mdt.object-meta.xml`, minimalObjXml),
    undefined
  );
  assert.equal(
    validateCoreSalesforceXmlSemantics(`force-app/main/default/objects/${stem40}__e/${stem40}__e.object-meta.xml`, minimalObjXml),
    undefined
  );

  // CustomObject: 41-char stem fails (__c, __mdt, __e, and namespaced)
  for (const objApi of [`${stem41}__c`, `ns__${stem41}__c`, `${stem41}__mdt`, `${stem41}__e`]) {
    const res = validateCoreSalesforceXmlSemantics(
      `force-app/main/default/objects/${objApi}/${objApi}.object-meta.xml`,
      minimalObjXml
    );
    assert.ok(res, `Expected failure for ${objApi}`);
    assert.equal(res.componentType, 'CustomObject');
    assert.match(res.problem, /40-character/);
  }

  // CustomField: 40-char stem and namespaced 40-char stem pass
  assert.equal(
    validateCoreSalesforceXmlSemantics(`force-app/main/default/objects/Account/fields/${stem40}__c.field-meta.xml`, minimalFieldXml),
    undefined
  );
  assert.equal(
    validateCoreSalesforceXmlSemantics(`force-app/main/default/objects/Account/fields/ns__ValidField__c.field-meta.xml`, minimalFieldXml),
    undefined
  );
  assert.equal(
    validateCoreSalesforceXmlSemantics(`force-app/main/default/objects/Account/fields/ns__${stem40}__c.field-meta.xml`, minimalFieldXml),
    undefined
  );

  // CustomField: 41-char stem fails (plain and namespaced)
  for (const fieldApi of [`${stem41}__c`, `ns__${stem41}__c`]) {
    const res = validateCoreSalesforceXmlSemantics(
      `force-app/main/default/objects/Account/fields/${fieldApi}.field-meta.xml`,
      minimalFieldXml
    );
    assert.ok(res, `Expected failure for ${fieldApi}`);
    assert.equal(res.componentType, 'CustomField');
    assert.match(res.problem, /40-character/);
  }
});

test('validateLwcHtmlTemplate validates <template> balance and <lightning-*> / <c-*> tags', () => {
  const file = 'force-app/main/default/lwc/accountCard/accountCard.html';

  // Balanced template, lightning-card, c-child-badge, self-closing lightning-icon, void HTML tags, and comments
  const validHtml = `
    <!-- <lightning-button> unclosed inside comment must be ignored -->
    <template>
      <lightning-card title="Account > Summary">
        <lightning-icon icon-name="standard:account" size="small" />
        <lightning-icon icon-name="utility:check"/>
        <c-status-badge status="active" />
        <br>
        <template lwc:if={showDetails}>
          <c-detail-panel record-id={recordId}>
            <lightning-button
              label="Save"
              variant="brand"
              onclick={handleSave}>
            </lightning-button>
          </c-detail-panel>
        </template>
      </lightning-card>
    </template>
  `;
  assert.equal(validateLwcHtmlTemplate(file, validHtml), undefined);

  // Missing <template> wrapper
  const noTemplate = validateLwcHtmlTemplate(file, '<div>Hello</div>');
  assert.ok(noTemplate);
  assert.match(noTemplate.problem, /missing a root <template>/);

  // Unbalanced <template>
  const unclosedTemplate = validateLwcHtmlTemplate(
    file,
    `<template>
      <template lwc:if={isReady}>
        <p>Body</p>
    </template>`
  );
  assert.ok(unclosedTemplate);
  assert.match(unclosedTemplate.problem, /Unbalanced <template>/);

  // Unclosed <lightning-button>
  const unclosedLightning = validateLwcHtmlTemplate(
    file,
    `<template>
      <lightning-card title="Test">
        <lightning-button label="Save" onclick={handleSave}>
      </lightning-card>
    </template>`
  );
  assert.ok(unclosedLightning);
  assert.match(unclosedLightning.problem, /Unclosed LWC component tag <lightning-button>/);

  // Unclosed <c-*> custom child component
  const unclosedCustom = validateLwcHtmlTemplate(
    file,
    `<template>
      <c-modal-dialog header="Confirm">
        <p>Are you sure?</p>
    </template>`
  );
  assert.ok(unclosedCustom);
  assert.match(unclosedCustom.problem, /Unclosed LWC component tag <c-modal-dialog>/);

  // Unexpected closing </lightning-card>
  const extraClosing = validateLwcHtmlTemplate(
    file,
    `<template>
      </lightning-card>
    </template>`
  );
  assert.ok(extraClosing);
  assert.match(extraClosing.problem, /Unexpected closing LWC component tag <\/lightning-card>/);
});

test('runLocalMetadataPreflightGate executes expanded SF-12 validators end-to-end on disk', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-extended-preflight-'));
  try {
    const lwcDir = path.join(tmpDir, 'force-app', 'main', 'default', 'lwc', 'demoWidget');
    const labelsDir = path.join(tmpDir, 'force-app', 'main', 'default', 'labels');
    const flexiDir = path.join(tmpDir, 'force-app', 'main', 'default', 'flexipages');
    const ncDir = path.join(tmpDir, 'force-app', 'main', 'default', 'namedCredentials');
    const ecDir = path.join(tmpDir, 'force-app', 'main', 'default', 'externalCredentials');
    await Promise.all([
      fs.mkdir(lwcDir, { recursive: true }),
      fs.mkdir(labelsDir, { recursive: true }),
      fs.mkdir(flexiDir, { recursive: true }),
      fs.mkdir(ncDir, { recursive: true }),
      fs.mkdir(ecDir, { recursive: true }),
    ]);

    await fs.writeFile(
      path.join(lwcDir, 'demoWidget.html'),
      `<template><lightning-card title="Demo"><lightning-icon icon-name="utility:info" /></lightning-card></template>`,
      'utf-8'
    );
    await fs.writeFile(
      path.join(labelsDir, 'CustomLabels.labels-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?><CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata"><labels><fullName>Greeting</fullName><language>en_US</language><protected>false</protected><shortDescription>Greeting</shortDescription><value>Hello</value></labels></CustomLabels>`,
      'utf-8'
    );
    await fs.writeFile(
      path.join(flexiDir, 'Home.flexipage-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?><FlexiPage xmlns="http://soap.sforce.com/2006/04/metadata"><masterLabel>Home</masterLabel><type>HomePage</type><flexiPageRegions><name>top</name></flexiPageRegions></FlexiPage>`,
      'utf-8'
    );
    await fs.writeFile(
      path.join(ncDir, 'Billing.namedCredential-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?><NamedCredential xmlns="http://soap.sforce.com/2006/04/metadata"><label>Billing</label></NamedCredential>`,
      'utf-8'
    );
    await fs.writeFile(
      path.join(ecDir, 'BillingAuth.externalCredential-meta.xml'),
      `<?xml version="1.0" encoding="UTF-8"?><ExternalCredential xmlns="http://soap.sforce.com/2006/04/metadata"><label>BillingAuth</label><authenticationProtocol>Oauth</authenticationProtocol></ExternalCredential>`,
      'utf-8'
    );

    const files = [
      'force-app/main/default/lwc/demoWidget/demoWidget.html',
      'force-app/main/default/labels/CustomLabels.labels-meta.xml',
      'force-app/main/default/flexipages/Home.flexipage-meta.xml',
      'force-app/main/default/namedCredentials/Billing.namedCredential-meta.xml',
      'force-app/main/default/externalCredentials/BillingAuth.externalCredential-meta.xml',
    ];

    const passRes = await runLocalMetadataPreflightGate(tmpDir, files);
    assert.equal(passRes.success, true);
    assert.equal(passRes.failures.length, 0);

    // Break the LWC HTML template with an unclosed <lightning-button>
    await fs.writeFile(
      path.join(lwcDir, 'demoWidget.html'),
      `<template><lightning-button label="Go"></template>`,
      'utf-8'
    );

    const failRes = await runLocalMetadataPreflightGate(tmpDir, files);
    assert.equal(failRes.success, false);
    assert.equal(failRes.failures.length, 1);
    assert.equal(failRes.failures[0].componentType, 'LightningComponentBundle');
    assert.match(failRes.failures[0].problem, /<lightning-button>/);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
