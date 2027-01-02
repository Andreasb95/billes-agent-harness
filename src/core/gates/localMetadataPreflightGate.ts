import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { analyzeApexAst } from '../../utils/apexAst';
import { ComponentFailure } from './salesforceValidationGate';

export interface LocalPreflightOptions {
  /** Check that .cls, .trigger, .page, .component, .resource, and root LWC .js files have companion -meta.xml files on disk. */
  requireCompanionMeta?: boolean;
}

export interface LocalPreflightResult {
  success: boolean;
  failures: ComponentFailure[];
}

const VALID_ENTITY_REGEX = /^&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/;

function countNewlines(text: string, from: number, to: number): number {
  let count = 0;
  for (let i = from; i < to; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

/**
 * Lightweight XML well-formedness & Salesforce `<apiVersion>` checker.
 * Catches unescaped `&`, mismatched/unclosed tags, and malformed `<apiVersion>` in <5ms.
 */
export function validateSalesforceXmlContent(xml: string): { lineNumber?: number; problem: string } | undefined {
  const trimmed = xml.trim();
  if (!trimmed) {
    return { lineNumber: 1, problem: 'XML metadata file is empty.' };
  }

  // Strip comments and CDATA while preserving newlines so line numbers remain accurate
  const stripped = xml
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\r\n]/g, ' '))
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, (m) => m.replace(/[^\r\n]/g, ' '));

  // Check for bare unescaped '&'
  const lines = stripped.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let idx = line.indexOf('&');
    while (idx !== -1) {
      if (!VALID_ENTITY_REGEX.test(line.slice(idx))) {
        return {
          lineNumber: i + 1,
          problem: 'Unescaped "&" in XML metadata. Escape literal ampersands as "&amp;".',
        };
      }
      idx = line.indexOf('&', idx + 1);
    }
  }

  // Stack-based tag balance check
  const stack: Array<{ tag: string; line: number }> = [];
  const tagRegex = /<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)([A-Za-z_][A-Za-z0-9_.:-]*)(\s[^<>]*?)?(\/?)>/g;
  let match: RegExpExecArray | null;
  let currentLine = 1;
  let lastScanIdx = 0;

  while ((match = tagRegex.exec(stripped)) !== null) {
    const full = match[0];
    if (full.startsWith('<?') || full.startsWith('<!')) continue;
    const isClosing = match[1] === '/';
    const tagName = match[2];
    const isSelfClosing = match[4] === '/';
    currentLine += countNewlines(stripped, lastScanIdx, match.index);
    lastScanIdx = match.index;
    const lineNumber = currentLine;

    if (isSelfClosing) continue;

    if (!isClosing) {
      stack.push({ tag: tagName, line: lineNumber });
    } else {
      const top = stack.pop();
      if (!top) {
        return {
          lineNumber,
          problem: `Unexpected closing XML tag </${tagName}> with no matching opening tag.`,
        };
      }
      if (top.tag !== tagName) {
        return {
          lineNumber,
          problem: `Mismatched XML tag: expected </${top.tag}> (opened on line ${top.line}), but found </${tagName}>.`,
        };
      }
    }
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    return {
      lineNumber: unclosed.line,
      problem: `Unclosed XML tag <${unclosed.tag}> opened on line ${unclosed.line}.`,
    };
  }

  const apiMatch = stripped.match(/<apiVersion>\s*([^<]*?)\s*<\/apiVersion>/);
  if (apiMatch) {
    const ver = apiMatch[1];
    if (!/^\d+\.\d+$/.test(ver) || Number(ver) < 20) {
      const lineNumber = 1 + countNewlines(stripped, 0, apiMatch.index ?? 0);
      return {
        lineNumber,
        problem: `Invalid <apiVersion>${ver}</apiVersion>: expected format like "62.0".`,
      };
    }
  }

  return undefined;
}

function extractXmlTagText(xml: string, tagName: string): string | undefined {
  const m = xml.match(new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`));
  return m ? m[1].trim() : undefined;
}

/**
 * Semantic Agentforce DX XML validator for `genAiPlanners`, `genAiPlugins`,
 * `genAiFunctions`, and `genAiPromptTemplates`.
 */
export function validateAgentforceXmlSemantics(
  relFile: string,
  xml: string
): { componentType: string; problem: string } | undefined {
  const norm = relFile.replace(/\\/g, '/');

  if (
    norm.includes('/genAiPlanners/') ||
    norm.includes('/genAiPlannerBundles/') ||
    norm.endsWith('.genAiPlanner-meta.xml') ||
    norm.endsWith('.genAiPlannerBundle')
  ) {
    const compType = norm.endsWith('.genAiPlannerBundle') ? 'GenAiPlannerBundle' : 'GenAiPlanner';
    if (!/<GenAiPlanner(?:Bundle)?[\s>]/i.test(xml)) {
      return { componentType: compType, problem: `Root <${compType}> tag is missing in "${relFile}".` };
    }
    const label = extractXmlTagText(xml, 'masterLabel');
    const desc = extractXmlTagText(xml, 'description');
    if (!label) {
      return { componentType: compType, problem: `${compType} "${relFile}" is missing a non-empty <masterLabel>.` };
    }
    if (!desc || desc.length < 10) {
      return {
        componentType: compType,
        problem: `${compType} "${relFile}" requires a rich <description> (>= 10 chars) for Agentforce planner grounding.`,
      };
    }
    return undefined;
  }

  if (norm.includes('/genAiPlugins/') || norm.endsWith('.genAiPlugin-meta.xml')) {
    if (!/<GenAiPlugin[\s>]/i.test(xml)) {
      return { componentType: 'GenAiPlugin', problem: `Root <GenAiPlugin> tag is missing in "${relFile}".` };
    }
    const label = extractXmlTagText(xml, 'masterLabel');
    const desc = extractXmlTagText(xml, 'description');
    if (!label) {
      return { componentType: 'GenAiPlugin', problem: `GenAiPlugin "${relFile}" is missing <masterLabel>.` };
    }
    if (!desc || desc.length < 10) {
      return {
        componentType: 'GenAiPlugin',
        problem: `GenAiPlugin "${relFile}" requires a descriptive <description> (>= 10 chars) for Agentforce topic classification.`,
      };
    }
    return undefined;
  }

  if (norm.includes('/genAiFunctions/') || norm.endsWith('.genAiFunction-meta.xml')) {
    if (!/<GenAiFunction[\s>]/i.test(xml)) {
      return { componentType: 'GenAiFunction', problem: `Root <GenAiFunction> tag is missing in "${relFile}".` };
    }
    const label = extractXmlTagText(xml, 'masterLabel');
    const desc = extractXmlTagText(xml, 'description');
    const target = extractXmlTagText(xml, 'invocationTarget');
    const targetType = extractXmlTagText(xml, 'invocationTargetType');
    if (!label) {
      return { componentType: 'GenAiFunction', problem: `GenAiFunction "${relFile}" is missing <masterLabel>.` };
    }
    if (!desc || desc.length < 10) {
      return {
        componentType: 'GenAiFunction',
        problem: `GenAiFunction "${relFile}" requires a rich <description> (>= 10 chars) so the Agentforce LLM planner can route to this action.`,
      };
    }
    if (!target || !targetType) {
      return {
        componentType: 'GenAiFunction',
        problem: `GenAiFunction "${relFile}" must specify both <invocationTarget> and <invocationTargetType> (e.g. apex, flow, generatePromptResponse).`,
      };
    }
    return undefined;
  }

  if (norm.includes('/genAiPromptTemplates/') || norm.endsWith('.genAiPromptTemplate-meta.xml')) {
    if (!/<GenAiPromptTemplate[\s>]/i.test(xml)) {
      return {
        componentType: 'GenAiPromptTemplate',
        problem: `Root <GenAiPromptTemplate> tag is missing in "${relFile}".`,
      };
    }
    const label = extractXmlTagText(xml, 'masterLabel');
    const tplType = extractXmlTagText(xml, 'type');
    if (!label) {
      return {
        componentType: 'GenAiPromptTemplate',
        problem: `GenAiPromptTemplate "${relFile}" is missing <masterLabel>.`,
      };
    }
    if (!tplType) {
      return {
        componentType: 'GenAiPromptTemplate',
        problem: `GenAiPromptTemplate "${relFile}" is missing <type> (e.g. einstein_gpt__flex, einstein_gpt__fieldCompletion, einstein_gpt__salesEmail).`,
      };
    }
    if (!/<templateVersions[\s>]/i.test(xml)) {
      return {
        componentType: 'GenAiPromptTemplate',
        problem: `GenAiPromptTemplate "${relFile}" must define at least one <templateVersions> block.`,
      };
    }
    return undefined;
  }

  return undefined;
}

const VALID_TRIGGER_EVENTS = new Set([
  'before insert',
  'after insert',
  'before update',
  'after update',
  'before delete',
  'after delete',
  'after undelete',
]);

const FLOW_DML_SOQL_TAGS = new Set([
  'recordLookups',
  'recordUpdates',
  'recordCreates',
  'recordDeletes',
]);

const FLOW_ELEMENT_TAGS = [
  'loops',
  'recordLookups',
  'recordUpdates',
  'recordCreates',
  'recordDeletes',
  'assignments',
  'decisions',
  'actionCalls',
  'subflows',
  'screens',
  'collectionProcessors',
  'transforms',
  'waits',
  'customErrors',
];

function extractTargetReferences(xmlBlock: string): string[] {
  const withoutFault = xmlBlock.replace(/<faultConnector>[\s\S]*?<\/faultConnector>/g, '');
  const targets: string[] = [];
  for (const m of withoutFault.matchAll(/<targetReference>\s*([^<\s][^<]*?)\s*<\/targetReference>/g)) {
    const ref = m[1].trim();
    if (ref) targets.push(ref);
  }
  return targets;
}

/**
 * Detects DML/SOQL elements (`recordLookups`, `recordUpdates`, `recordCreates`, `recordDeletes`)
 * reachable inside a `<loops>` `<nextValueConnector>` chain before returning to the loop element.
 */
function findFlowLoopDataOperationViolation(
  xml: string
): { loopName: string; elementTag: string; elementName: string } | undefined {
  if (!/<loops[\s>]/i.test(xml)) {
    return undefined;
  }

  interface FlowNode {
    name: string;
    tag: string;
    isDataOp: boolean;
    targets: string[];
    nextValueTargets: string[];
  }

  const nodes = new Map<string, FlowNode>();
  const loops: FlowNode[] = [];

  for (const tag of FLOW_ELEMENT_TAGS) {
    const blockRegex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'g');
    for (const match of xml.matchAll(blockRegex)) {
      const body = match[1];
      const name = extractXmlTagText(body, 'name');
      if (!name) continue;

      const isDataOp = FLOW_DML_SOQL_TAGS.has(tag);
      let nextValueTargets: string[] = [];
      if (tag === 'loops') {
        const nextValMatch = body.match(/<nextValueConnector>([\s\S]*?)<\/nextValueConnector>/);
        if (nextValMatch) {
          nextValueTargets = extractTargetReferences(nextValMatch[1]);
        }
      }

      const node: FlowNode = {
        name,
        tag,
        isDataOp,
        targets: extractTargetReferences(body),
        nextValueTargets,
      };
      nodes.set(name, node);
      if (tag === 'loops') {
        loops.push(node);
      }
    }
  }

  for (const loop of loops) {
    const visited = new Set<string>([loop.name]);
    const queue = [...loop.nextValueTargets];

    while (queue.length > 0) {
      const currentName = queue.shift()!;
      if (visited.has(currentName)) continue;
      visited.add(currentName);

      const node = nodes.get(currentName);
      if (!node) continue;

      if (node.isDataOp) {
        return {
          loopName: loop.name,
          elementTag: node.tag,
          elementName: node.name,
        };
      }

      for (const nextTarget of node.targets) {
        if (!visited.has(nextTarget)) {
          queue.push(nextTarget);
        }
      }
    }
  }

  return undefined;
}

function stripSalesforceNamespaceAndSuffix(apiName: string, suffixRegex: RegExp): string {
  const withoutSuffix = apiName.replace(suffixRegex, '');
  return withoutSuffix.replace(/^[A-Za-z0-9]+__/, '');
}

/**
 * Semantic validator for core Salesforce XML metadata:
 * LWC `.js-meta.xml`, Flows, CustomObjects, CustomMetadata, CustomFields, ValidationRules,
 * PermissionSets, CustomLabels, FlexiPages, NamedCredentials, and ExternalCredentials.
 */
export function validateCoreSalesforceXmlSemantics(
  relFile: string,
  xml: string
): { componentType: string; problem: string } | undefined {
  const norm = relFile.replace(/\\/g, '/');

  // LWC bundle metadata: .../lwc/<name>/<name>.js-meta.xml
  if (/\/lwc\/[A-Za-z0-9_]+\/[A-Za-z0-9_]+\.js-meta\.xml$/i.test(norm)) {
    if (!/<LightningComponentBundle[\s>]/i.test(xml)) {
      return {
        componentType: 'LightningComponentBundle',
        problem: `Root <LightningComponentBundle> tag is missing in "${relFile}".`,
      };
    }
    const hasTargets = /<targets>[\s\S]*?<target>[\s\S]*?<\/target>[\s\S]*?<\/targets>/i.test(xml);
    if (hasTargets) {
      const isExposed = extractXmlTagText(xml, 'isExposed');
      if (isExposed?.toLowerCase() !== 'true') {
        return {
          componentType: 'LightningComponentBundle',
          problem: `LWC "${relFile}" defines <targets> without <isExposed>true</isExposed>.`,
        };
      }
    }
    return undefined;
  }

  // Flow metadata
  if (norm.endsWith('.flow-meta.xml')) {
    if (!/<Flow[\s>]/i.test(xml)) {
      return { componentType: 'Flow', problem: `Root <Flow> tag is missing in "${relFile}".` };
    }
    const status = extractXmlTagText(xml, 'status');
    if (!status) {
      return {
        componentType: 'Flow',
        problem: `Flow "${relFile}" is missing <status> (e.g. Active, Draft, Obsolete, InvalidDraft).`,
      };
    }
    const processTypeMatch = xml.match(/<processType>([\s\S]*?)<\/processType>/);
    if (processTypeMatch && !processTypeMatch[1].trim()) {
      return {
        componentType: 'Flow',
        problem: `Flow "${relFile}" has an empty <processType> tag (e.g. AutoLaunchedFlow, Flow, Workflow).`,
      };
    }
    const processType = processTypeMatch?.[1].trim();
    if (processType === 'AutoLaunchedFlow') {
      const startMatch = xml.match(/<start>([\s\S]*?)<\/start>/);
      if (startMatch) {
        const startBlock = startMatch[1];
        const triggerType = extractXmlTagText(startBlock, 'triggerType');
        if (triggerType && triggerType.toLowerCase() !== 'scheduled' && !extractXmlTagText(startBlock, 'object')) {
          return {
            componentType: 'Flow',
            problem: `Record-Triggered Flow "${relFile}" defines <triggerType>${triggerType}</triggerType> in <start> without an <object>.`,
          };
        }
      }
    }
    const loopViolation = findFlowLoopDataOperationViolation(xml);
    if (loopViolation) {
      return {
        componentType: 'Flow',
        problem: `Flow "${relFile}" executes DML/SOQL (<${loopViolation.elementTag}> "${loopViolation.elementName}") inside loop "${loopViolation.loopName}". Move data operations outside the loop to avoid governor limits.`,
      };
    }
    return undefined;
  }

  // CustomObject metadata
  if (norm.endsWith('.object-meta.xml')) {
    if (!/<CustomObject[\s>]/i.test(xml)) {
      return { componentType: 'CustomObject', problem: `Root <CustomObject> tag is missing in "${relFile}".` };
    }
    const objectName = path.basename(norm, '.object-meta.xml');
    if (/(__c|__mdt|__e)$/i.test(objectName)) {
      const stem = stripSalesforceNamespaceAndSuffix(objectName, /(__c|__mdt|__e)$/i);
      if (stem.length > 40) {
        return {
          componentType: 'CustomObject',
          problem: `CustomObject "${objectName}" developer name stem "${stem}" exceeds Salesforce's 40-character API name limit (${stem.length} chars).`,
        };
      }
    }
    const isCustomObject = /__c$/i.test(objectName);
    const hasLabel = Boolean(extractXmlTagText(xml, 'label'));
    if (isCustomObject && hasLabel) {
      const missing: string[] = [];
      if (!extractXmlTagText(xml, 'deploymentStatus')) missing.push('<deploymentStatus>');
      if (!extractXmlTagText(xml, 'sharingModel')) missing.push('<sharingModel>');
      if (!/<nameField[\s>]/i.test(xml)) missing.push('<nameField>');
      if (missing.length > 0) {
        return {
          componentType: 'CustomObject',
          problem: `CustomObject "${relFile}" is missing required tag(s): ${missing.join(', ')}.`,
        };
      }
    }
    return undefined;
  }

  // CustomMetadata record metadata
  if (norm.endsWith('.md-meta.xml')) {
    if (!/<CustomMetadata[\s>]/i.test(xml)) {
      return { componentType: 'CustomMetadata', problem: `Root <CustomMetadata> tag is missing in "${relFile}".` };
    }
    if (!extractXmlTagText(xml, 'label')) {
      return {
        componentType: 'CustomMetadata',
        problem: `CustomMetadata "${relFile}" is missing a non-empty <label>.`,
      };
    }
    return undefined;
  }

  // CustomField metadata
  if (norm.endsWith('.field-meta.xml')) {
    if (!/<CustomField[\s>]/i.test(xml)) {
      return { componentType: 'CustomField', problem: `Root <CustomField> tag is missing in "${relFile}".` };
    }
    const fieldName = path.basename(norm, '.field-meta.xml');
    if (/__c$/i.test(fieldName)) {
      const stem = stripSalesforceNamespaceAndSuffix(fieldName, /__c$/i);
      if (stem.length > 40) {
        return {
          componentType: 'CustomField',
          problem: `CustomField "${fieldName}" developer name stem "${stem}" exceeds Salesforce's 40-character API name limit (${stem.length} chars).`,
        };
      }
    }
    const fieldType = extractXmlTagText(xml, 'type');
    if (fieldType) {
      const lowerType = fieldType.toLowerCase();
      if (lowerType === 'lookup' || lowerType === 'masterdetail') {
        if (!extractXmlTagText(xml, 'referenceTo') || !extractXmlTagText(xml, 'relationshipName')) {
          return {
            componentType: 'CustomField',
            problem: `${fieldType} field "${relFile}" must define both <referenceTo> and <relationshipName>.`,
          };
        }
      } else if (lowerType === 'picklist' || lowerType === 'multiselectpicklist') {
        if (!/<valueSet[\s>]/i.test(xml) && !extractXmlTagText(xml, 'valueSetName')) {
          return {
            componentType: 'CustomField',
            problem: `${fieldType} field "${relFile}" must define <valueSet> (or <valueSetName>).`,
          };
        }
      } else if (lowerType === 'summary') {
        if (
          !extractXmlTagText(xml, 'summarizedField') ||
          !extractXmlTagText(xml, 'summaryOperation') ||
          !extractXmlTagText(xml, 'summaryForeignKey')
        ) {
          return {
            componentType: 'CustomField',
            problem: `Roll-Up Summary field "${relFile}" must define <summarizedField>, <summaryOperation>, and <summaryForeignKey>.`,
          };
        }
      }
    }
    return undefined;
  }

  // ValidationRule metadata
  if (norm.endsWith('.validationRule-meta.xml')) {
    if (!/<ValidationRule[\s>]/i.test(xml)) {
      return { componentType: 'ValidationRule', problem: `Root <ValidationRule> tag is missing in "${relFile}".` };
    }
    if (!extractXmlTagText(xml, 'errorConditionFormula')) {
      return {
        componentType: 'ValidationRule',
        problem: `ValidationRule "${relFile}" is missing <errorConditionFormula>.`,
      };
    }
    if (!extractXmlTagText(xml, 'errorMessage')) {
      return {
        componentType: 'ValidationRule',
        problem: `ValidationRule "${relFile}" is missing <errorMessage>.`,
      };
    }
    return undefined;
  }

  // PermissionSet & Profile metadata
  if (norm.endsWith('.permissionset-meta.xml') || norm.endsWith('.profile-meta.xml')) {
    const isProfile = norm.endsWith('.profile-meta.xml');
    const compType = isProfile ? 'Profile' : 'PermissionSet';
    const rootTag = isProfile ? 'Profile' : 'PermissionSet';
    if (!new RegExp(`<${rootTag}[\\s>]`, 'i').test(xml)) {
      return { componentType: compType, problem: `Root <${rootTag}> tag is missing in "${relFile}".` };
    }
    if (!isProfile && !extractXmlTagText(xml, 'label')) {
      return { componentType: 'PermissionSet', problem: `PermissionSet "${relFile}" is missing a non-empty <label>.` };
    }
    for (const m of xml.matchAll(/<fieldPermissions>([\s\S]*?)<\/fieldPermissions>/g)) {
      const block = m[1];
      const fieldName = extractXmlTagText(block, 'field') ?? 'unknown';
      const editable = extractXmlTagText(block, 'editable')?.toLowerCase() === 'true';
      const readable = extractXmlTagText(block, 'readable')?.toLowerCase() === 'true';
      if (editable && !readable) {
        return {
          componentType: compType,
          problem: `${compType} "${relFile}" sets <editable>true</editable> without <readable>true</readable> on field "${fieldName}".`,
        };
      }
    }
    for (const m of xml.matchAll(/<objectPermissions>([\s\S]*?)<\/objectPermissions>/g)) {
      const block = m[1];
      const objName = extractXmlTagText(block, 'object') ?? 'unknown';
      const allowRead = extractXmlTagText(block, 'allowRead')?.toLowerCase() === 'true';
      const allowEdit = extractXmlTagText(block, 'allowEdit')?.toLowerCase() === 'true';
      const allowDelete = extractXmlTagText(block, 'allowDelete')?.toLowerCase() === 'true';
      const viewAll = extractXmlTagText(block, 'viewAllRecords')?.toLowerCase() === 'true';
      const modifyAll = extractXmlTagText(block, 'modifyAllRecords')?.toLowerCase() === 'true';
      if ((allowEdit || allowDelete) && !allowRead) {
        return {
          componentType: compType,
          problem: `${compType} "${relFile}" grants edit/delete without <allowRead>true</allowRead> on object "${objName}".`,
        };
      }
      if (modifyAll && !viewAll) {
        return {
          componentType: compType,
          problem: `${compType} "${relFile}" sets <modifyAllRecords>true</modifyAllRecords> without <viewAllRecords>true</viewAllRecords> on object "${objName}".`,
        };
      }
    }
    return undefined;
  }

  // CustomLabels metadata
  if (norm.endsWith('.labels-meta.xml')) {
    if (!/<CustomLabels[\s>]/i.test(xml)) {
      return { componentType: 'CustomLabels', problem: `Root <CustomLabels> tag is missing in "${relFile}".` };
    }
    const requiredLabelTags = ['fullName', 'language', 'protected', 'shortDescription', 'value'] as const;
    let labelIndex = 0;
    for (const m of xml.matchAll(/<labels(?:\s[^>]*)?>([\s\S]*?)<\/labels>/g)) {
      labelIndex++;
      const block = m[1];
      const missing = requiredLabelTags.filter((tag) => !extractXmlTagText(block, tag)).map((t) => `<${t}>`);
      if (missing.length > 0) {
        const labelName = extractXmlTagText(block, 'fullName') ?? `#${labelIndex}`;
        return {
          componentType: 'CustomLabels',
          problem: `CustomLabels "${relFile}" label "${labelName}" is missing required non-empty tag(s): ${missing.join(', ')}.`,
        };
      }
    }
    return undefined;
  }

  // FlexiPage metadata
  if (norm.endsWith('.flexipage-meta.xml')) {
    if (!/<FlexiPage[\s>]/i.test(xml)) {
      return { componentType: 'FlexiPage', problem: `Root <FlexiPage> tag is missing in "${relFile}".` };
    }
    if (!extractXmlTagText(xml, 'masterLabel')) {
      return { componentType: 'FlexiPage', problem: `FlexiPage "${relFile}" is missing a non-empty <masterLabel>.` };
    }
    if (!extractXmlTagText(xml, 'type')) {
      return { componentType: 'FlexiPage', problem: `FlexiPage "${relFile}" is missing a non-empty <type>.` };
    }
    if (!/<flexiPageRegions[\s>]/i.test(xml)) {
      return {
        componentType: 'FlexiPage',
        problem: `FlexiPage "${relFile}" must define at least one <flexiPageRegions> block.`,
      };
    }
    return undefined;
  }

  // NamedCredential metadata
  if (norm.endsWith('.namedCredential-meta.xml')) {
    if (!/<NamedCredential[\s>]/i.test(xml)) {
      return {
        componentType: 'NamedCredential',
        problem: `Root <NamedCredential> tag is missing in "${relFile}".`,
      };
    }
    if (!extractXmlTagText(xml, 'label')) {
      return {
        componentType: 'NamedCredential',
        problem: `NamedCredential "${relFile}" is missing a non-empty <label>.`,
      };
    }
    return undefined;
  }

  // ExternalCredential metadata
  if (norm.endsWith('.externalCredential-meta.xml')) {
    if (!/<ExternalCredential[\s>]/i.test(xml)) {
      return {
        componentType: 'ExternalCredential',
        problem: `Root <ExternalCredential> tag is missing in "${relFile}".`,
      };
    }
    if (!extractXmlTagText(xml, 'label')) {
      return {
        componentType: 'ExternalCredential',
        problem: `ExternalCredential "${relFile}" is missing a non-empty <label>.`,
      };
    }
    if (!extractXmlTagText(xml, 'authenticationProtocol')) {
      return {
        componentType: 'ExternalCredential',
        problem: `ExternalCredential "${relFile}" is missing a non-empty <authenticationProtocol>.`,
      };
    }
    return undefined;
  }

  return undefined;
}

/**
 * Validates LWC `.html` template tag balance:
 * - Strips HTML comments `<!-- ... -->`
 * - Ensures balanced `<template>...</template>` open/close counts (at least one)
 * - Catches unclosed or mismatched `<lightning-*>` and `<c-*>` component tags (ignoring self-closing `/>` tags)
 */
export function validateLwcHtmlTemplate(
  relFile: string,
  html: string
): { lineNumber?: number; problem: string } | undefined {
  const stripped = html.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\r\n]/g, ' '));

  let templateOpens = 0;
  let templateCloses = 0;
  let firstTemplateOpenLine: number | undefined;
  const openComponentLines = new Map<string, number[]>();

  const tagRegex = /<(\/?)([A-Za-z][A-Za-z0-9_-]*)((?:\s(?:"[^"]*"|'[^']*'|[^>])*|\/)?)>/g;
  let match: RegExpExecArray | null;
  let currentLine = 1;
  let lastScanIdx = 0;

  while ((match = tagRegex.exec(stripped)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2].toLowerCase();
    const attrs = match[3] ?? '';
    const isSelfClosing = !isClosing && /\/\s*$/.test(attrs);

    currentLine += countNewlines(stripped, lastScanIdx, match.index);
    lastScanIdx = match.index;
    const lineNumber = currentLine;

    if (tagName === 'template') {
      if (isSelfClosing) continue;
      if (!isClosing) {
        templateOpens++;
        if (firstTemplateOpenLine === undefined) firstTemplateOpenLine = lineNumber;
      } else {
        templateCloses++;
      }
      continue;
    }

    if (tagName.startsWith('lightning-') || tagName.startsWith('c-')) {
      if (isSelfClosing) continue;
      if (!isClosing) {
        const lines = openComponentLines.get(tagName) ?? [];
        lines.push(lineNumber);
        openComponentLines.set(tagName, lines);
      } else {
        const lines = openComponentLines.get(tagName);
        if (!lines || lines.length === 0) {
          return {
            lineNumber,
            problem: `Unexpected closing LWC component tag </${tagName}> on line ${lineNumber} in "${relFile}" with no matching opening tag.`,
          };
        }
        lines.pop();
      }
    }
  }

  if (templateOpens === 0 && templateCloses === 0) {
    return {
      lineNumber: 1,
      problem: `LWC HTML template "${relFile}" is missing a root <template>...</template> wrapper.`,
    };
  }

  if (templateOpens !== templateCloses) {
    return {
      lineNumber: firstTemplateOpenLine ?? 1,
      problem: `Unbalanced <template> tags in LWC HTML "${relFile}": found ${templateOpens} opening <template> and ${templateCloses} closing </template> tag(s).`,
    };
  }

  for (const [tagName, lines] of openComponentLines.entries()) {
    if (lines.length > 0) {
      const openLine = lines[lines.length - 1];
      return {
        lineNumber: openLine,
        problem: `Unclosed LWC component tag <${tagName}> opened on line ${openLine} in "${relFile}".`,
      };
    }
  }

  return undefined;
}

/**
 * Validates Apex trigger header syntax, filename match, and trigger event names.
 */
export function validateApexTriggerSyntax(
  relFile: string,
  source: string
): { lineNumber?: number; problem: string } | undefined {
  const expectedName = path.basename(relFile, '.trigger');
  const ast = analyzeApexAst(source);
  const stripped = ast.strippedSource;
  const headerMatch = stripped.match(/\btrigger\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/i);
  if (!headerMatch) {
    return {
      lineNumber: 1,
      problem: `ApexTrigger "${relFile}" must declare \`trigger ${expectedName} on <SObject> (<events>)\`.`,
    };
  }
  const actualName = headerMatch[1];
  const lineNumber = 1 + countNewlines(stripped, 0, headerMatch.index ?? 0);
  if (actualName.toLowerCase() !== expectedName.toLowerCase()) {
    return {
      lineNumber,
      problem: `ApexTrigger name "${actualName}" does not match filename "${expectedName}.trigger".`,
    };
  }
  const events = headerMatch[3]
    .split(',')
    .map((e) => e.trim().replace(/\s+/g, ' ').toLowerCase())
    .filter(Boolean);
  if (events.length === 0) {
    return {
      lineNumber,
      problem: `ApexTrigger "${expectedName}" must specify at least one trigger event (e.g. before insert, after update).`,
    };
  }
  const invalidEvent = events.find((e) => !VALID_TRIGGER_EVENTS.has(e));
  if (invalidEvent) {
    return {
      lineNumber,
      problem: `Invalid trigger event "${invalidEvent}" in "${expectedName}.trigger".`,
    };
  }
  return undefined;
}

async function fileExistsOnDisk(fullPath: string): Promise<boolean> {
  try {
    const st = await fs.stat(fullPath);
    return st.isFile();
  } catch {
    return false;
  }
}

/**
 * Fast local pre-flight check on worked-on Salesforce source & metadata files.
 * Catches missing `-meta.xml` companions, malformed XML, invalid Agentforce GenAi* metadata,
 * and incomplete `@InvocableMethod(label=... description=...)` annotations in milliseconds.
 */
export async function runLocalMetadataPreflightGate(
  workspaceRoot: string,
  candidateFiles: Iterable<string>,
  options?: LocalPreflightOptions
): Promise<LocalPreflightResult> {
  const requireCompanionMeta = options?.requireCompanionMeta ?? false;
  const failures: ComponentFailure[] = [];
  const normalized = Array.from(
    new Set(Array.from(candidateFiles, (f) => f.replace(/\\/g, '/').replace(/^\/+/, '')).filter(Boolean))
  );

  const BATCH_SIZE = 32;
  const checkSingleFile = async (relFile: string): Promise<ComponentFailure[]> => {
    const localFailures: ComponentFailure[] = [];
    const fullPath = path.resolve(workspaceRoot, relFile);
    if (!(await fileExistsOnDisk(fullPath))) {
      return localFailures;
    }

    if (relFile.endsWith('.xml') || relFile.endsWith('.genAiPlannerBundle')) {
      const xml = await fs.readFile(fullPath, 'utf-8');
      const issue = validateSalesforceXmlContent(xml);
      if (issue) {
        localFailures.push({
          filePath: relFile,
          componentType: 'LocalXmlPreflight',
          fullName: path.basename(relFile),
          lineNumber: issue.lineNumber,
          problem: issue.problem,
        });
        return localFailures;
      }

      const agentforceIssue = validateAgentforceXmlSemantics(relFile, xml);
      if (agentforceIssue) {
        localFailures.push({
          filePath: relFile,
          componentType: agentforceIssue.componentType,
          fullName: path.basename(relFile),
          problem: agentforceIssue.problem,
        });
        return localFailures;
      }

      const coreXmlIssue = validateCoreSalesforceXmlSemantics(relFile, xml);
      if (coreXmlIssue) {
        localFailures.push({
          filePath: relFile,
          componentType: coreXmlIssue.componentType,
          fullName: path.basename(relFile),
          problem: coreXmlIssue.problem,
        });
      }
      return localFailures;
    }

    // Validate LWC .html template balance
    if (/(?:^|\/)lwc\/[A-Za-z0-9_]+\/[A-Za-z0-9_]+\.html$/i.test(relFile)) {
      const htmlSource = await fs.readFile(fullPath, 'utf-8');
      const htmlIssue = validateLwcHtmlTemplate(relFile, htmlSource);
      if (htmlIssue) {
        localFailures.push({
          filePath: relFile,
          componentType: 'LightningComponentBundle',
          fullName: path.basename(relFile),
          lineNumber: htmlIssue.lineNumber,
          problem: htmlIssue.problem,
        });
      }
      return localFailures;
    }

    // Validate Apex class filename match, 40-char API limit, and @InvocableMethod(label='...' description='...')
    if (relFile.endsWith('.cls')) {
      const apexSource = await fs.readFile(fullPath, 'utf-8');
      const ast = analyzeApexAst(apexSource);
      const expectedClassName = path.basename(relFile, '.cls');
      if (expectedClassName.length > 40) {
        localFailures.push({
          filePath: relFile,
          componentType: 'ApexClass',
          fullName: expectedClassName,
          lineNumber: 1,
          problem: `ApexClass name "${expectedClassName}" exceeds Salesforce's 40-character Metadata API limit (${expectedClassName.length} chars).`,
        });
      }
      const topLevelDecls = ast.classes.filter((c) => c.isTopLevel);
      if (
        topLevelDecls.length > 0 &&
        !topLevelDecls.some((c) => c.name.toLowerCase() === expectedClassName.toLowerCase())
      ) {
        localFailures.push({
          filePath: relFile,
          componentType: 'ApexClass',
          fullName: expectedClassName,
          lineNumber: topLevelDecls[0].line,
          problem: `Top-level Apex declaration "${topLevelDecls[0].name}" does not match filename "${expectedClassName}.cls".`,
        });
      }
      for (const inv of ast.invocableMethods) {
        if (!inv.label || !inv.description || inv.description.length < 10) {
          localFailures.push({
            filePath: relFile,
            componentType: 'ApexClass',
            fullName: expectedClassName,
            lineNumber: inv.line,
            problem: `@InvocableMethod on line ${inv.line} must include both non-empty label='...' and rich description='...' (>= 10 chars) for deterministic Agentforce / Flow LLM action routing.`,
          });
        }
      }
    }

    // Validate Apex trigger declaration, filename match, 40-char API limit, and trigger events
    if (relFile.endsWith('.trigger')) {
      const expectedTriggerName = path.basename(relFile, '.trigger');
      if (expectedTriggerName.length > 40) {
        localFailures.push({
          filePath: relFile,
          componentType: 'ApexTrigger',
          fullName: expectedTriggerName,
          lineNumber: 1,
          problem: `ApexTrigger name "${expectedTriggerName}" exceeds Salesforce's 40-character Metadata API limit (${expectedTriggerName.length} chars).`,
        });
      }
      const triggerSource = await fs.readFile(fullPath, 'utf-8');
      const triggerIssue = validateApexTriggerSyntax(relFile, triggerSource);
      if (triggerIssue) {
        localFailures.push({
          filePath: relFile,
          componentType: 'ApexTrigger',
          fullName: expectedTriggerName,
          lineNumber: triggerIssue.lineNumber,
          problem: triggerIssue.problem,
        });
      }
    }

    if (!requireCompanionMeta) return localFailures;

    if (relFile.endsWith('.cls') || relFile.endsWith('.trigger')) {
      const companionRel = `${relFile}-meta.xml`;
      if (!(await fileExistsOnDisk(path.resolve(workspaceRoot, companionRel)))) {
        localFailures.push({
          filePath: relFile,
          componentType: relFile.endsWith('.cls') ? 'ApexClass' : 'ApexTrigger',
          fullName: path.basename(relFile),
          problem: `Missing companion metadata file "${companionRel}". Create it with valid <apiVersion> and <status>Active</status>.`,
        });
      }
      return localFailures;
    }

    if (relFile.endsWith('.page') || relFile.endsWith('.component') || relFile.endsWith('.resource')) {
      const companionRel = `${relFile}-meta.xml`;
      if (!(await fileExistsOnDisk(path.resolve(workspaceRoot, companionRel)))) {
        const componentType = relFile.endsWith('.page')
          ? 'ApexPage'
          : relFile.endsWith('.component')
            ? 'ApexComponent'
            : 'StaticResource';
        localFailures.push({
          filePath: relFile,
          componentType,
          fullName: path.basename(relFile),
          problem: `Missing companion metadata file "${companionRel}".`,
        });
      }
      return localFailures;
    }

    // Root LWC controller: .../lwc/<compName>/<compName>.js
    const lwcMatch = relFile.match(/^(.*\/lwc\/([A-Za-z0-9_]+))\/([A-Za-z0-9_]+)\.js$/);
    if (lwcMatch && lwcMatch[2] === lwcMatch[3]) {
      const companionRel = `${relFile}-meta.xml`;
      if (!(await fileExistsOnDisk(path.resolve(workspaceRoot, companionRel)))) {
        localFailures.push({
          filePath: relFile,
          componentType: 'LightningComponentBundle',
          fullName: lwcMatch[2],
          problem: `Missing LWC bundle metadata file "${companionRel}".`,
        });
      }
    }
    return localFailures;
  };

  for (let i = 0; i < normalized.length; i += BATCH_SIZE) {
    const batch = normalized.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(batch.map(checkSingleFile));
    for (const itemFailures of batchResults) {
      failures.push(...itemFailures);
    }
  }

  return {
    success: failures.length === 0,
    failures,
  };
}
