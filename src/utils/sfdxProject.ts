import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

export interface SfdxPackageDependency {
  package: string;
  versionNumber?: string;
}

export interface SfdxPackageDirectoryInfo {
  path: string;
  package?: string;
  versionName?: string;
  versionNumber?: string;
  default?: boolean;
  dependencies?: SfdxPackageDependency[];
}

export interface SfdxProjectInfo {
  hasSfdxProjectJson: boolean;
  /** Normalized package directory prefixes always ending with `/`, e.g. `['force-app/', 'core-crm/']`. */
  packagePrefixes: string[];
  /** Raw package directory names without trailing slash, e.g. `['force-app', 'core-crm']`. */
  packageDirs: string[];
  /** Configured `sourceApiVersion` from `sfdx-project.json` (defaults to `'62.0'`). */
  sourceApiVersion: string;
  /** Optional 2GP package directory metadata parsed from `sfdx-project.json`. */
  packages?: SfdxPackageDirectoryInfo[];
}

export interface ManifestSummary {
  apiVersion: string;
  packageXml?: string;
  destructiveChangesPostXml?: string;
  includedCount: number;
  deletedCount: number;
  unmappedFiles: string[];
}

const DEFAULT_SFDX_INFO: SfdxProjectInfo = {
  hasSfdxProjectJson: false,
  packagePrefixes: ['force-app/'],
  packageDirs: ['force-app'],
  sourceApiVersion: '62.0',
};

/**
 * Reads `sfdx-project.json` in `workspaceRoot` to dynamically discover all SFDX
 * `packageDirectories` and `sourceApiVersion`, falling back cleanly to `force-app/`.
 */
export async function loadSfdxProjectInfo(workspaceRoot: string): Promise<SfdxProjectInfo> {
  const filePath = path.join(workspaceRoot, 'sfdx-project.json');
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf-8');
  } catch {
    return DEFAULT_SFDX_INFO;
  }

  try {
    const parsed = JSON.parse(raw) as {
      packageDirectories?: Array<{
        path?: string;
        package?: string;
        versionName?: string;
        versionNumber?: string;
        default?: boolean;
        dependencies?: Array<{ package?: string; versionNumber?: string }>;
      }>;
      sourceApiVersion?: string | number;
    };

    const dirs: string[] = [];
    const packages: SfdxPackageDirectoryInfo[] = [];
    for (const entry of parsed.packageDirectories ?? []) {
      if (typeof entry?.path !== 'string') continue;
      const clean = entry.path
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^\/+|\/+$/g, '');
      if (clean && !clean.includes('..') && !dirs.includes(clean)) {
        dirs.push(clean);
        const pkgInfo: SfdxPackageDirectoryInfo = { path: clean };
        if (typeof entry.package === 'string' && entry.package.trim()) {
          pkgInfo.package = entry.package.trim();
        }
        if (typeof entry.versionName === 'string' && entry.versionName.trim()) {
          pkgInfo.versionName = entry.versionName.trim();
        }
        if (typeof entry.versionNumber === 'string' && entry.versionNumber.trim()) {
          pkgInfo.versionNumber = entry.versionNumber.trim();
        }
        if (typeof entry.default === 'boolean') {
          pkgInfo.default = entry.default;
        }
        if (Array.isArray(entry.dependencies)) {
          const deps: SfdxPackageDependency[] = [];
          for (const dep of entry.dependencies) {
            if (typeof dep?.package !== 'string' || !dep.package.trim()) continue;
            const depEntry: SfdxPackageDependency = { package: dep.package.trim() };
            if (typeof dep.versionNumber === 'string' && dep.versionNumber.trim()) {
              depEntry.versionNumber = dep.versionNumber.trim();
            }
            deps.push(depEntry);
          }
          if (deps.length > 0) {
            pkgInfo.dependencies = deps;
          }
        }
        packages.push(pkgInfo);
      }
    }

    const packageDirs = dirs.length > 0 ? dirs : ['force-app'];
    const packagePrefixes = packageDirs.map((d) => `${d}/`);
    const apiRaw = parsed.sourceApiVersion !== undefined ? String(parsed.sourceApiVersion).trim() : '';
    const sourceApiVersion = /^\d+(\.\d+)?$/.test(apiRaw)
      ? apiRaw.includes('.')
        ? apiRaw
        : `${apiRaw}.0`
      : '62.0';

    return {
      hasSfdxProjectJson: true,
      packagePrefixes,
      packageDirs,
      sourceApiVersion,
      ...(packages.length > 0 ? { packages } : {}),
    };
  } catch {
    return DEFAULT_SFDX_INFO;
  }
}

/**
 * Maps an SFDX relative file path to a Salesforce `--metadata` / `package.xml` specifier (`Type:Member`).
 */
export function inferMetadataComponentSpec(relFile: string): string | undefined {
  const norm = relFile.replace(/\\/g, '/');
  const cls = norm.match(/\/classes\/([A-Za-z0-9_]+)\.cls$/);
  if (cls) return `ApexClass:${cls[1]}`;
  const trg = norm.match(/\/triggers\/([A-Za-z0-9_]+)\.trigger$/);
  if (trg) return `ApexTrigger:${trg[1]}`;
  const flow = norm.match(/\/flows\/([A-Za-z0-9_-]+)\.flow-meta\.xml$/);
  if (flow) return `Flow:${flow[1]}`;
  const perm = norm.match(/\/permissionsets\/([A-Za-z0-9_]+)\.permissionset-meta\.xml$/);
  if (perm) return `PermissionSet:${perm[1]}`;
  const lwc = norm.match(/\/lwc\/([A-Za-z0-9_]+)\//);
  if (lwc) return `LightningComponentBundle:${lwc[1]}`;
  const plannerBundle = norm.match(/\/genAiPlannerBundles\/([A-Za-z0-9_]+)\//);
  if (plannerBundle) return `GenAiPlannerBundle:${plannerBundle[1]}`;
  const planner = norm.match(/\/genAiPlanners\/([A-Za-z0-9_]+)\.genAiPlanner-meta\.xml$/);
  if (planner) return `GenAiPlanner:${planner[1]}`;
  const plugin = norm.match(/\/genAiPlugins\/([A-Za-z0-9_]+)\.genAiPlugin-meta\.xml$/);
  if (plugin) return `GenAiPlugin:${plugin[1]}`;
  const fn = norm.match(/\/genAiFunctions\/([A-Za-z0-9_]+)\//);
  if (fn) return `GenAiFunction:${fn[1]}`;
  const promptTpl = norm.match(/\/genAiPromptTemplates\/([A-Za-z0-9_]+)\.genAiPromptTemplate-meta\.xml$/);
  if (promptTpl) return `GenAiPromptTemplate:${promptTpl[1]}`;
  const field = norm.match(/\/objects\/([A-Za-z0-9_]+)\/fields\/([A-Za-z0-9_]+)\.field-meta\.xml$/);
  if (field) return `CustomField:${field[1]}.${field[2]}`;
  const valRule = norm.match(/\/objects\/([A-Za-z0-9_]+)\/validationRules\/([A-Za-z0-9_]+)\.validationRule-meta\.xml$/);
  if (valRule) return `ValidationRule:${valRule[1]}.${valRule[2]}`;
  const customObj = norm.match(/\/objects\/([A-Za-z0-9_]+)\/([A-Za-z0-9_]+)\.object-meta\.xml$/);
  if (customObj) return `CustomObject:${customObj[1]}`;
  const cmdt = norm.match(/\/customMetadata\/([A-Za-z0-9_.]+)\.md-meta\.xml$/);
  if (cmdt) return `CustomMetadata:${cmdt[1]}`;
  const aura = norm.match(/\/aura\/([A-Za-z0-9_]+)\//);
  if (aura) return `AuraDefinitionBundle:${aura[1]}`;
  const staticRes = norm.match(/\/staticresources\/([A-Za-z0-9_]+)\.(?:resource|resource-meta\.xml)$/);
  if (staticRes) return `StaticResource:${staticRes[1]}`;
  const layout = norm.match(/\/layouts\/([^/]+)\.layout-meta\.xml$/);
  if (layout) return `Layout:${layout[1]}`;
  const flexiPage = norm.match(/\/flexipages\/([A-Za-z0-9_]+)\.flexipage-meta\.xml$/);
  if (flexiPage) return `FlexiPage:${flexiPage[1]}`;
  const profile = norm.match(/\/profiles\/([^/]+)\.profile-meta\.xml$/);
  if (profile) return `Profile:${profile[1]}`;
  const recordType = norm.match(/\/objects\/([A-Za-z0-9_]+)\/recordTypes\/([A-Za-z0-9_]+)\.recordType-meta\.xml$/);
  if (recordType) return `RecordType:${recordType[1]}.${recordType[2]}`;
  const businessProc = norm.match(/\/objects\/([A-Za-z0-9_]+)\/businessProcesses\/([A-Za-z0-9_]+)\.businessProcess-meta\.xml$/);
  if (businessProc) return `BusinessProcess:${businessProc[1]}.${businessProc[2]}`;
  const compactLayout = norm.match(/\/objects\/([A-Za-z0-9_]+)\/compactLayouts\/([A-Za-z0-9_]+)\.compactLayout-meta\.xml$/);
  if (compactLayout) return `CompactLayout:${compactLayout[1]}.${compactLayout[2]}`;
  const quickAction = norm.match(/\/quickActions\/([A-Za-z0-9_.]+)\.quickAction-meta\.xml$/);
  if (quickAction) return `QuickAction:${quickAction[1]}`;
  const customLabels = norm.match(/\/labels\/CustomLabels\.labels-meta\.xml$/);
  if (customLabels) return 'CustomLabels:CustomLabels';
  const customTab = norm.match(/\/tabs\/([A-Za-z0-9_]+)\.tab-meta\.xml$/);
  if (customTab) return `CustomTab:${customTab[1]}`;
  const customApp = norm.match(/\/applications\/([A-Za-z0-9_]+)\.app-meta\.xml$/);
  if (customApp) return `CustomApplication:${customApp[1]}`;
  const lmc = norm.match(/\/messageChannels\/([A-Za-z0-9_]+)\.messageChannel-meta\.xml$/);
  if (lmc) return `LightningMessageChannel:${lmc[1]}`;
  const sharingRules = norm.match(/\/sharingRules\/([A-Za-z0-9_]+)\.sharingRules-meta\.xml$/);
  if (sharingRules) return `SharingRules:${sharingRules[1]}`;
  const namedCred = norm.match(/\/namedCredentials\/([A-Za-z0-9_]+)\.namedCredential-meta\.xml$/);
  if (namedCred) return `NamedCredential:${namedCred[1]}`;
  const extCred = norm.match(/\/externalCredentials\/([A-Za-z0-9_]+)\.externalCredential-meta\.xml$/);
  if (extCred) return `ExternalCredential:${extCred[1]}`;
  const permSetGroup = norm.match(/\/permissionsetgroups\/([A-Za-z0-9_]+)\.permissionsetgroup-meta\.xml$/);
  if (permSetGroup) return `PermissionSetGroup:${permSetGroup[1]}`;
  const globalValSet = norm.match(/\/globalValueSets\/([A-Za-z0-9_]+)\.globalValueSet-meta\.xml$/);
  if (globalValSet) return `GlobalValueSet:${globalValSet[1]}`;
  const stdValSet = norm.match(/\/standardValueSets\/([A-Za-z0-9_]+)\.standardValueSet-meta\.xml$/);
  if (stdValSet) return `StandardValueSet:${stdValSet[1]}`;
  const customPerm = norm.match(/\/customPermissions\/([A-Za-z0-9_]+)\.customPermission-meta\.xml$/);
  if (customPerm) return `CustomPermission:${customPerm[1]}`;
  const connectedApp = norm.match(/\/connectedApps\/([A-Za-z0-9_]+)\.connectedApp-meta\.xml$/);
  if (connectedApp) return `ConnectedApp:${connectedApp[1]}`;
  const eca = norm.match(/\/([A-Za-z0-9_]+)\.eca-meta\.xml$/);
  if (eca) return `ExternalClientApplication:${eca[1]}`;
  const ecaOauth = norm.match(/\/([A-Za-z0-9_]+)\.ecaOauth-meta\.xml$/);
  if (ecaOauth) return `ExtlClntAppOauthSettings:${ecaOauth[1]}`;
  const ecaGlblOauth = norm.match(/\/([A-Za-z0-9_]+)\.ecaGlblOauth-meta\.xml$/);
  if (ecaGlblOauth) return `ExtlClntAppGlobalOauthSettings:${ecaGlblOauth[1]}`;
  const ecaPlcy = norm.match(/\/([A-Za-z0-9_]+)\.ecaPlcy-meta\.xml$/);
  if (ecaPlcy) return `ExtlClntAppConfigurablePolicies:${ecaPlcy[1]}`;
  const ecaOauthPlcy = norm.match(/\/([A-Za-z0-9_]+)\.ecaOauthPlcy-meta\.xml$/);
  if (ecaOauthPlcy) return `ExtlClntAppOauthConfigurablePolicies:${ecaOauthPlcy[1]}`;
  const expBundle = norm.match(/\/experiences\/([A-Za-z0-9_]+)(?:\/|\.site-meta\.xml$)/);
  if (expBundle) return `ExperienceBundle:${expBundle[1]}`;
  const apexPage = norm.match(/\/pages\/([A-Za-z0-9_]+)\.(?:page|page-meta\.xml)$/);
  if (apexPage) return `ApexPage:${apexPage[1]}`;
  const apexComponent = norm.match(/\/components\/([A-Za-z0-9_]+)\.(?:component|component-meta\.xml)$/);
  if (apexComponent) return `ApexComponent:${apexComponent[1]}`;
  const listView = norm.match(/\/objects\/([A-Za-z0-9_]+)\/listViews\/([A-Za-z0-9_]+)\.listView-meta\.xml$/);
  if (listView) return `ListView:${listView[1]}.${listView[2]}`;
  const fieldSet = norm.match(/\/objects\/([A-Za-z0-9_]+)\/fieldSets\/([A-Za-z0-9_]+)\.fieldSet-meta\.xml$/);
  if (fieldSet) return `FieldSet:${fieldSet[1]}.${fieldSet[2]}`;
  const webLink = norm.match(/\/objects\/([A-Za-z0-9_]+)\/webLinks\/([A-Za-z0-9_]+)\.webLink-meta\.xml$/);
  if (webLink) return `WebLink:${webLink[1]}.${webLink[2]}`;
  const notifType = norm.match(/\/notificationtypes\/([A-Za-z0-9_]+)\.notiftype-meta\.xml$/);
  if (notifType) return `CustomNotificationType:${notifType[1]}`;
  const emailTpl = norm.match(/\/email\/([^/]+)\/([A-Za-z0-9_]+)\.(?:email|email-meta\.xml)$/);
  if (emailTpl) return `EmailTemplate:${emailTpl[1]}/${emailTpl[2]}`;
  return undefined;
}

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Builds a Salesforce `package.xml` (or `destructiveChangesPost.xml`) from `Type:Member` specs.
 */
export function buildPackageXmlFromSpecs(
  specs: string[],
  apiVersion = '62.0',
  options?: { omitVersion?: boolean }
): string {
  const byType = new Map<string, Set<string>>();
  for (const spec of specs) {
    const colon = spec.indexOf(':');
    if (colon <= 0) continue;
    const typeName = spec.slice(0, colon).trim();
    const member = spec.slice(colon + 1).trim();
    if (!typeName || !member) continue;
    const set = byType.get(typeName) ?? new Set<string>();
    set.add(member);
    byType.set(typeName, set);
  }

  const typesXml = Array.from(byType.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([typeName, members]) => {
      const memberLines = Array.from(members)
        .sort()
        .map((m) => `        <members>${escapeXmlText(m)}</members>`)
        .join('\n');
      return `    <types>\n${memberLines}\n        <name>${escapeXmlText(typeName)}</name>\n    </types>`;
    })
    .join('\n');

  const versionLine = options?.omitVersion ? '' : `\n    <version>${escapeXmlText(apiVersion)}</version>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n${typesXml}${versionLine}\n</Package>\n`;
}

/**
 * Attempts to convert a list of relative file paths into a `package.xml` string.
 * Returns `undefined` if any non-companion file cannot be mapped to a metadata component spec.
 */
export function buildPackageXmlFromFiles(relFiles: string[], apiVersion = '62.0'): string | undefined {
  const specs: string[] = [];
  for (const raw of relFiles) {
    const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!norm) continue;
    if (/\.(cls|trigger|resource|page|component)-meta\.xml$/i.test(norm)) {
      continue;
    }
    const spec = inferMetadataComponentSpec(norm);
    if (!spec) {
      return undefined;
    }
    specs.push(spec);
  }
  if (specs.length === 0) {
    return undefined;
  }
  return buildPackageXmlFromSpecs(specs, apiVersion);
}

/**
 * Generates `package.xml` and `destructiveChangesPost.xml` manifest content along with
 * component counts and any unmapped non-companion file paths.
 */
export async function generateManifestSummary(
  workspaceRoot: string,
  options: {
    changedFiles: string[];
    deletedFiles?: string[];
    apiVersion?: string;
  }
): Promise<ManifestSummary> {
  const explicitApi = typeof options.apiVersion === 'string' ? options.apiVersion.trim() : '';
  const apiVersion =
    explicitApi ||
    (await loadSfdxProjectInfo(workspaceRoot).catch(() => DEFAULT_SFDX_INFO)).sourceApiVersion;

  const includedSpecs = new Set<string>();
  const deletedSpecs = new Set<string>();
  const unmappedSet = new Set<string>();

  const isCompanionMeta = (norm: string): boolean =>
    /\.(cls|trigger|resource|page|component)-meta\.xml$/i.test(norm);

  for (const raw of options.changedFiles ?? []) {
    const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!norm || isCompanionMeta(norm)) continue;
    const spec = inferMetadataComponentSpec(norm);
    if (spec) {
      includedSpecs.add(spec);
    } else {
      unmappedSet.add(norm);
    }
  }

  for (const raw of options.deletedFiles ?? []) {
    const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!norm || isCompanionMeta(norm)) continue;
    const spec = inferMetadataComponentSpec(norm);
    if (spec) {
      deletedSpecs.add(spec);
    } else {
      unmappedSet.add(norm);
    }
  }

  const packageXml =
    includedSpecs.size > 0 ? buildPackageXmlFromSpecs(Array.from(includedSpecs), apiVersion) : undefined;
  const destructiveChangesPostXml =
    deletedSpecs.size > 0
      ? buildPackageXmlFromSpecs(Array.from(deletedSpecs), apiVersion, { omitVersion: true })
      : undefined;

  return {
    apiVersion,
    ...(packageXml ? { packageXml } : {}),
    ...(destructiveChangesPostXml ? { destructiveChangesPostXml } : {}),
    includedCount: includedSpecs.size,
    deletedCount: deletedSpecs.size,
    unmappedFiles: Array.from(unmappedSet),
  };
}

const CLI_SOURCE_DIR_THRESHOLD = 25;
const CLI_ARGS_CHAR_THRESHOLD = 3500;

/**
 * Returns `--manifest <tmpPackageXml>` arguments when `--source-dir` paths exceed safe Windows/OS
 * CLI command-line limits and all paths map cleanly to metadata specs; otherwise returns `--source-dir ...`.
 */
export async function resolveSourceDirsOrManifestArgs(
  workspaceRoot: string,
  paths: string[],
  options?: { forceManifest?: boolean }
): Promise<{ args: string[]; usedManifest: boolean; cleanup: () => Promise<void> }> {
  const unique = Array.from(new Set(paths.map((p) => p.replace(/\\/g, '/').trim()).filter(Boolean)));
  const totalSourceDirChars = unique.reduce((sum, p) => sum + '--source-dir '.length + p.length + 1, 0);
  const shouldUseManifest =
    Boolean(options?.forceManifest) ||
    unique.length > CLI_SOURCE_DIR_THRESHOLD ||
    totalSourceDirChars > CLI_ARGS_CHAR_THRESHOLD;

  if (shouldUseManifest) {
    const sfdxInfo = await loadSfdxProjectInfo(workspaceRoot).catch(() => DEFAULT_SFDX_INFO);
    const xml = buildPackageXmlFromFiles(unique, sfdxInfo.sourceApiVersion);
    if (xml) {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-manifest-'));
      const manifestPath = path.join(tmpDir, 'package.xml');
      await fs.writeFile(manifestPath, xml, 'utf-8');
      return {
        args: ['--manifest', manifestPath],
        usedManifest: true,
        cleanup: () => fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {}),
      };
    }
  }

  const args: string[] = [];
  for (const p of unique) {
    args.push('--source-dir', p);
  }
  return {
    args,
    usedManifest: false,
    cleanup: async () => {},
  };
}
