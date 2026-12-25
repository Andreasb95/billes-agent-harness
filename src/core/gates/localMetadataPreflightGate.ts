import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { analyzeApexAst } from '../../utils/apexAst';
import { ComponentFailure } from './salesforceValidationGate';

export interface LocalPreflightOptions {
  /** Check that .cls, .trigger, and root LWC .js files have companion -meta.xml files on disk. */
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

  for (const relFile of normalized) {
    const fullPath = path.resolve(workspaceRoot, relFile);
    if (!(await fileExistsOnDisk(fullPath))) {
      continue;
    }

    if (relFile.endsWith('.xml') || relFile.endsWith('.genAiPlannerBundle')) {
      const xml = await fs.readFile(fullPath, 'utf-8');
      const issue = validateSalesforceXmlContent(xml);
      if (issue) {
        failures.push({
          filePath: relFile,
          componentType: 'LocalXmlPreflight',
          fullName: path.basename(relFile),
          lineNumber: issue.lineNumber,
          problem: issue.problem,
        });
        continue;
      }

      const agentforceIssue = validateAgentforceXmlSemantics(relFile, xml);
      if (agentforceIssue) {
        failures.push({
          filePath: relFile,
          componentType: agentforceIssue.componentType,
          fullName: path.basename(relFile),
          problem: agentforceIssue.problem,
        });
      }
      continue;
    }

    // Validate @InvocableMethod(label='...' description='...') in Apex classes for Agentforce routing quality
    if (relFile.endsWith('.cls')) {
      const apexSource = await fs.readFile(fullPath, 'utf-8');
      const ast = analyzeApexAst(apexSource);
      for (const inv of ast.invocableMethods) {
        if (!inv.label || !inv.description || inv.description.length < 10) {
          failures.push({
            filePath: relFile,
            componentType: 'ApexClass',
            fullName: path.basename(relFile, '.cls'),
            lineNumber: inv.line,
            problem: `@InvocableMethod on line ${inv.line} must include both non-empty label='...' and rich description='...' (>= 10 chars) for deterministic Agentforce / Flow LLM action routing.`,
          });
        }
      }
    }

    if (!requireCompanionMeta) continue;

    if (relFile.endsWith('.cls') || relFile.endsWith('.trigger')) {
      const companionRel = `${relFile}-meta.xml`;
      if (!(await fileExistsOnDisk(path.resolve(workspaceRoot, companionRel)))) {
        failures.push({
          filePath: relFile,
          componentType: relFile.endsWith('.cls') ? 'ApexClass' : 'ApexTrigger',
          fullName: path.basename(relFile),
          problem: `Missing companion metadata file "${companionRel}". Create it with valid <apiVersion> and <status>Active</status>.`,
        });
      }
      continue;
    }

    // Root LWC controller: .../lwc/<compName>/<compName>.js
    const lwcMatch = relFile.match(/^(.*\/lwc\/([A-Za-z0-9_]+))\/([A-Za-z0-9_]+)\.js$/);
    if (lwcMatch && lwcMatch[2] === lwcMatch[3]) {
      const companionRel = `${relFile}-meta.xml`;
      if (!(await fileExistsOnDisk(path.resolve(workspaceRoot, companionRel)))) {
        failures.push({
          filePath: relFile,
          componentType: 'LightningComponentBundle',
          fullName: lwcMatch[2],
          problem: `Missing LWC bundle metadata file "${companionRel}".`,
        });
      }
    }
  }

  return {
    success: failures.length === 0,
    failures,
  };
}
