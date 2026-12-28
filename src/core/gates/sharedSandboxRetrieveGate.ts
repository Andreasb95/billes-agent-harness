import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execSf } from '../../utils/processRunner';

export interface SharedSandboxRetrieveResult {
  retrieved: string[];
  driftedFiles: string[];
  skippedNewOrMissing: string[];
  warnings: string[];
}

async function hashFileIfPresent(fullPath: string): Promise<string | undefined> {
  try {
    const buf = await fs.readFile(fullPath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch {
    return undefined;
  }
}

/**
 * Maps a planned SFDX relative path (that does not yet exist locally) to a Salesforce `--metadata` specifier
 * so we can check in a single batch call if a teammate already created it in the shared sandbox.
 */
export function inferMetadataComponentSpec(relFile: string): string | undefined {
  const norm = relFile.replace(/\\/g, '/');
  const cls = norm.match(/\/classes\/([A-Za-z0-9_]+)\.cls$/);
  if (cls) {
    return `ApexClass:${cls[1]}`;
  }
  const trg = norm.match(/\/triggers\/([A-Za-z0-9_]+)\.trigger$/);
  if (trg) {
    return `ApexTrigger:${trg[1]}`;
  }
  const flow = norm.match(/\/flows\/([A-Za-z0-9_-]+)\.flow-meta\.xml$/);
  if (flow) {
    return `Flow:${flow[1]}`;
  }
  const perm = norm.match(/\/permissionsets\/([A-Za-z0-9_]+)\.permissionset-meta\.xml$/);
  if (perm) {
    return `PermissionSet:${perm[1]}`;
  }
  const lwc = norm.match(/\/lwc\/([A-Za-z0-9_]+)\//);
  if (lwc) {
    return `LightningComponentBundle:${lwc[1]}`;
  }
  const plannerBundle = norm.match(/\/genAiPlannerBundles\/([A-Za-z0-9_]+)\//);
  if (plannerBundle) {
    return `GenAiPlannerBundle:${plannerBundle[1]}`;
  }
  const planner = norm.match(/\/genAiPlanners\/([A-Za-z0-9_]+)\.genAiPlanner-meta\.xml$/);
  if (planner) {
    return `GenAiPlanner:${planner[1]}`;
  }
  const plugin = norm.match(/\/genAiPlugins\/([A-Za-z0-9_]+)\.genAiPlugin-meta\.xml$/);
  if (plugin) {
    return `GenAiPlugin:${plugin[1]}`;
  }
  const fn = norm.match(/\/genAiFunctions\/([A-Za-z0-9_]+)\//);
  if (fn) {
    return `GenAiFunction:${fn[1]}`;
  }
  const promptTpl = norm.match(/\/genAiPromptTemplates\/([A-Za-z0-9_]+)\.genAiPromptTemplate-meta\.xml$/);
  if (promptTpl) {
    return `GenAiPromptTemplate:${promptTpl[1]}`;
  }
  const field = norm.match(/\/objects\/([A-Za-z0-9_]+)\/fields\/([A-Za-z0-9_]+)\.field-meta\.xml$/);
  if (field) {
    return `CustomField:${field[1]}.${field[2]}`;
  }
  const valRule = norm.match(/\/objects\/([A-Za-z0-9_]+)\/validationRules\/([A-Za-z0-9_]+)\.validationRule-meta\.xml$/);
  if (valRule) {
    return `ValidationRule:${valRule[1]}.${valRule[2]}`;
  }
  const customObj = norm.match(/\/objects\/([A-Za-z0-9_]+)\/([A-Za-z0-9_]+)\.object-meta\.xml$/);
  if (customObj) {
    return `CustomObject:${customObj[1]}`;
  }
  const cmdt = norm.match(/\/customMetadata\/([A-Za-z0-9_.]+)\.md-meta\.xml$/);
  if (cmdt) {
    return `CustomMetadata:${cmdt[1]}`;
  }
  const aura = norm.match(/\/aura\/([A-Za-z0-9_]+)\//);
  if (aura) {
    return `AuraDefinitionBundle:${aura[1]}`;
  }
  const staticRes = norm.match(/\/staticresources\/([A-Za-z0-9_]+)\.(?:resource|resource-meta\.xml)$/);
  if (staticRes) {
    return `StaticResource:${staticRes[1]}`;
  }
  const layout = norm.match(/\/layouts\/([^/]+)\.layout-meta\.xml$/);
  if (layout) {
    return `Layout:${layout[1]}`;
  }
  const flexiPage = norm.match(/\/flexipages\/([A-Za-z0-9_]+)\.flexipage-meta\.xml$/);
  if (flexiPage) {
    return `FlexiPage:${flexiPage[1]}`;
  }
  return undefined;
}

function isFatalOrgAuthError(output: string): boolean {
  return /NamedOrgNotFound|NoAuthInfoFound|RefreshTokenAuthError|INVALID_SESSION_ID|Expired access\/refresh token/i.test(
    output
  );
}

function markRetrievedWithCompanion(relFile: string, tracker: Set<string>): void {
  tracker.add(relFile);
  if (!relFile.endsWith('-meta.xml')) {
    tracker.add(`${relFile}-meta.xml`);
  }
}

/**
 * Retrieves pre-existing metadata files from a shared development sandbox before any developer modifies them.
 * Batches existing files into a single `sf project retrieve start` invocation (with per-file fallback)
 * and detects org drift by comparing pre/post file hashes.
 */
export async function retrieveExistingFilesFromSharedSandbox(
  workspaceRoot: string,
  targetOrg: string,
  candidateFiles: string[],
  retrievedFilesTracker: Set<string>
): Promise<SharedSandboxRetrieveResult> {
  const uniqueFiles = Array.from(new Set(candidateFiles.map((f) => f.replace(/\\/g, '/')))).filter(
    (f) => !f.endsWith('-meta.xml')
  );

  const retrieved: string[] = [];
  const driftedFiles: string[] = [];
  const skippedNewOrMissing: string[] = [];
  const warnings: string[] = [];

  const existingLocalFiles: string[] = [];
  const missingLocalFiles: string[] = [];
  const beforeHashes = new Map<string, string>();

  for (const relFile of uniqueFiles) {
    const fullPath = path.resolve(workspaceRoot, relFile);
    const hash = await hashFileIfPresent(fullPath);
    if (hash !== undefined) {
      existingLocalFiles.push(relFile);
      beforeHashes.set(relFile, hash);
    } else {
      missingLocalFiles.push(relFile);
    }
  }

  // 1. Batch-retrieve all locally existing planned files in a single Salesforce CLI call
  if (existingLocalFiles.length > 0) {
    const batchArgs = ['project', 'retrieve', 'start'];
    for (const rel of existingLocalFiles) {
      batchArgs.push('--source-dir', rel);
    }
    batchArgs.push('--target-org', targetOrg, '--json');

    const batchRes = await execSf(batchArgs, workspaceRoot, 180_000);
    const combinedOut = `${batchRes.stdout}\n${batchRes.stderr}`;
    if (batchRes.exitCode !== 0 && isFatalOrgAuthError(combinedOut)) {
      throw new Error(
        `Shared sandbox retrieve failed due to Salesforce org authentication error on "${targetOrg}": ${batchRes.stderr || batchRes.stdout.slice(0, 400)}`
      );
    }

    if (batchRes.exitCode === 0) {
      for (const rel of existingLocalFiles) {
        retrieved.push(rel);
        markRetrievedWithCompanion(rel, retrievedFilesTracker);
      }
    } else {
      // Fallback per file if one of the local files does not exist in the target sandbox yet
      for (const rel of existingLocalFiles) {
        const res = await execSf(
          ['project', 'retrieve', 'start', '--source-dir', rel, '--target-org', targetOrg, '--json'],
          workspaceRoot,
          120_000
        );
        if (res.exitCode === 0) {
          retrieved.push(rel);
          markRetrievedWithCompanion(rel, retrievedFilesTracker);
        } else {
          warnings.push(
            `Could not retrieve "${rel}" from "${targetOrg}": ${(res.stderr || res.stdout).slice(0, 260)}`
          );
          skippedNewOrMissing.push(rel);
        }
      }
    }
  }

  // 2. Single batch metadata probe for files not yet on local disk (in case a teammate already created them in the sandbox)
  if (missingLocalFiles.length > 0) {
    const specs = new Map<string, string[]>();
    for (const rel of missingLocalFiles) {
      const spec = inferMetadataComponentSpec(rel);
      if (spec) {
        specs.set(spec, [...(specs.get(spec) ?? []), rel]);
      } else {
        skippedNewOrMissing.push(rel);
      }
    }

    if (specs.size > 0) {
      const metaArgs = ['project', 'retrieve', 'start'];
      for (const spec of specs.keys()) {
        metaArgs.push('--metadata', spec);
      }
      metaArgs.push('--target-org', targetOrg, '--json');
      await execSf(metaArgs, workspaceRoot, 120_000);

      for (const rel of Array.from(specs.values()).flat()) {
        const afterHash = await hashFileIfPresent(path.resolve(workspaceRoot, rel));
        if (afterHash !== undefined) {
          retrieved.push(rel);
          driftedFiles.push(rel);
          markRetrievedWithCompanion(rel, retrievedFilesTracker);
        } else {
          skippedNewOrMissing.push(rel);
        }
      }
    }
  }

  // 3. Detect org drift on locally existing files
  for (const rel of existingLocalFiles) {
    const prev = beforeHashes.get(rel);
    const next = await hashFileIfPresent(path.resolve(workspaceRoot, rel));
    if (prev && next && prev !== next) {
      driftedFiles.push(rel);
    }
  }

  return { retrieved, driftedFiles, skippedNewOrMissing, warnings };
}
