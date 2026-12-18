import * as fs from 'node:fs/promises';
import * as path from 'node:path';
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

  while ((match = tagRegex.exec(stripped)) !== null) {
    const full = match[0];
    if (full.startsWith('<?') || full.startsWith('<!')) continue;
    const isClosing = match[1] === '/';
    const tagName = match[2];
    const isSelfClosing = match[4] === '/';
    const lineNumber = stripped.slice(0, match.index).split(/\r?\n/).length;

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
      const lineNumber = stripped.slice(0, apiMatch.index ?? 0).split(/\r?\n/).length;
      return {
        lineNumber,
        problem: `Invalid <apiVersion>${ver}</apiVersion>: expected format like "62.0".`,
      };
    }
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
 * Catches missing `-meta.xml` companions and malformed XML in milliseconds before spawning `sf project deploy validate`.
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

    if (relFile.endsWith('.xml')) {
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
      }
      continue;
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
