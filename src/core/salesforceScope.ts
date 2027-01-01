import type { ArchitectBrief } from '../config/schemas/architectBrief';
import type { SwarmPlan } from '../config/schemas/swarmPlan';

export type SalesforceScope = 'declarative' | 'apex' | 'mixed';

export type TestStepStatus = 'passed' | 'skipped' | 'failed';

export const DECLARATIVE_BLOCK_ERROR_MESSAGE =
  'Blokeret: Opgaven er klassificeret som deklarativ og må ikke indeholde Apex testklasser.';

const DECLARATIVE_PATH_PATTERNS: RegExp[] = [
  /(?:^|\/)objects\/[^/]+\/fields\//i,
  /\.object-meta\.xml$/i,
  /(?:^|\/)flows\//i,
  /(?:^|\/)permissionsets\//i,
  /(?:^|\/)permissionsetgroups\//i,
  /(?:^|\/)layouts\//i,
  /(?:^|\/)tabs\//i,
  /(?:^|\/)objects\/[^/]+\/validationRules\//i,
  /(?:^|\/)objects\/[^/]+\/recordTypes\//i,
  /(?:^|\/)objects\/[^/]+\/listViews\//i,
  /(?:^|\/)objects\/[^/]+\/fieldSets\//i,
  /(?:^|\/)objects\/[^/]+\/webLinks\//i,
  /(?:^|\/)customMetadata\//i,
  /(?:^|\/)flexipages\//i,
  /(?:^|\/)quickActions\//i,
  /(?:^|\/)labels\//i,
  /(?:^|\/)globalValueSets\//i,
  /(?:^|\/)standardValueSets\//i,
  /(?:^|\/)customPermissions\//i,
  /(?:^|\/)namedCredentials\//i,
  /(?:^|\/)externalCredentials\//i,
  /(?:^|\/)notificationtypes\//i,
  /(?:^|\/)connectedApps\//i,
  /(?:^|\/)(?:externalClientApps|extlClntApps|extlClntAppOauthSettings|extlClntAppGlobalOauthSets|extlClntAppPolicies|extlClntAppOauthPolicies)\//i,
];

const APEX_CLASS_OR_TRIGGER_PATTERN = /(?:^|\/)(?:classes|triggers)\/(?:[^/]+\/)*[^/]+\.(?:cls|trigger)$/i;
const GENERIC_APEX_EXT_PATTERN = /\.(?:cls|trigger)$/i;
const APEX_TEST_FILE_PATTERN = /(?:^|\/)(?:classes\/(?:[^/]+\/)*)?([A-Za-z0-9_]*(?:Test|Tests|_Test)|Test_[A-Za-z0-9_]+)\.cls$/i;
const STRICT_TEST_CLS_SUFFIX_PATTERN = /Test\.cls$/i;

const APEX_TEXT_HINT_PATTERN =
  /\b(\.cls|\.trigger|@isTest|apex\s*(?:class|klasse|trigger|service|handler|batch|controller)|batchable|queueable|schedulable|invocablemethod|restresource|@auraenabled)\b|(?:^|\s)(?:create|add|write|implement|modify|update|refactor|fix|opret|lav|skriv|ret|ændr)\s+(?:an?\s+|en\s+|et\s+)?apex\b/i;
const DECLARATIVE_TEXT_HINT_PATTERN =
  /\b(field|fields|felt|felter|custom\s*object|objekt|flow|flows|permission\s*set|permissionset|layout|layouts|tab|tabs|validation\s*rule|valideringsregel|record\s*type|picklist)\b/i;

export function normalizeSalesforcePath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
}

export function isApexCodePath(filePath: string): boolean {
  const norm = normalizeSalesforcePath(filePath);
  if (!norm || norm.toLowerCase().endsWith('-meta.xml')) {
    return false;
  }
  return APEX_CLASS_OR_TRIGGER_PATTERN.test(norm) || GENERIC_APEX_EXT_PATTERN.test(norm);
}

export function isApexTestFilePath(filePath: string): boolean {
  const norm = normalizeSalesforcePath(filePath);
  if (!norm || norm.toLowerCase().endsWith('-meta.xml')) {
    return false;
  }
  return STRICT_TEST_CLS_SUFFIX_PATTERN.test(norm) || APEX_TEST_FILE_PATTERN.test(norm);
}

export function isNonTestApexPath(filePath: string): boolean {
  return isApexCodePath(filePath) && !isApexTestFilePath(filePath);
}

export function isDeclarativeMetadataPath(filePath: string): boolean {
  const norm = normalizeSalesforcePath(filePath);
  if (!norm || isApexCodePath(norm) || /\.(?:page|component)(?:-meta\.xml)?$/i.test(norm)) {
    return false;
  }
  return DECLARATIVE_PATH_PATTERNS.some((p) => p.test(norm));
}

/**
 * Truth-source check on actual changed/created files:
 * returns true if at least one Apex class (.cls) or trigger (.trigger) was modified/created,
 * and false if only declarative metadata was touched.
 */
export function requiresUnitTests(changedFiles: string[]): boolean {
  return changedFiles.some((f) => isApexCodePath(f));
}

/**
 * Extracts Apex test class names (e.g. `AccountServiceTest`) from changed file paths.
 */
export function extractApexTestClassNames(changedFiles: string[]): string[] {
  const names = new Set<string>();
  for (const raw of changedFiles) {
    const norm = normalizeSalesforcePath(raw);
    if (!norm || norm.toLowerCase().endsWith('-meta.xml')) continue;
    if (!isApexTestFilePath(norm)) continue;
    const match = norm.match(/([^/]+)\.cls$/i);
    if (match?.[1]) {
      names.add(match[1]);
    }
  }
  return Array.from(names);
}

export interface DeployTestPlan {
  requiresTests: boolean;
  testLevel: 'NoTestRun' | 'RunSpecifiedTests' | 'RunLocalTests';
  testClasses: string[];
}

/**
 * Determines the deterministic deployment test level and test list from `changedFiles`.
 */
export function resolveEffectiveDeployTestPlan(params: {
  changedFiles: string[];
  additionalTestClasses?: string[];
}): DeployTestPlan {
  if (!requiresUnitTests(params.changedFiles)) {
    return {
      requiresTests: false,
      testLevel: 'NoTestRun',
      testClasses: [],
    };
  }

  const fromChanged = extractApexTestClassNames(params.changedFiles);
  const combined = Array.from(
    new Set([...fromChanged, ...(params.additionalTestClasses ?? []).map((t) => t.trim()).filter(Boolean)])
  );

  if (combined.length > 0) {
    return {
      requiresTests: true,
      testLevel: 'RunSpecifiedTests',
      testClasses: combined,
    };
  }

  return {
    requiresTests: true,
    testLevel: 'RunLocalTests',
    testClasses: [],
  };
}

/**
 * Pre-gate spec classifier: classifies a task as `declarative`, `apex`, or `mixed`
 * from SwarmPlan, ArchitectBrief, and/or raw feature request text.
 */
export function classifySalesforceScope(input: {
  requestText?: string;
  brief?: ArchitectBrief;
  plan?: SwarmPlan;
}): SalesforceScope {
  if (input.plan) {
    let hasApex = false;
    let hasDeclarative = false;

    for (const pkg of input.plan.developerPackages) {
      if (pkg.specialty === 'apex-backend' || pkg.specialty === 'apex-trigger') {
        hasApex = true;
      }
      if (pkg.specialty === 'salesforce-flow' || pkg.specialty === 'metadata-config') {
        hasDeclarative = true;
      }
      for (const file of pkg.allowedFiles) {
        if (isApexCodePath(file)) {
          hasApex = true;
        } else if (isDeclarativeMetadataPath(file)) {
          hasDeclarative = true;
        }
      }
    }

    if (hasApex && hasDeclarative) return 'mixed';
    if (hasApex) return 'apex';
    if (hasDeclarative) return 'declarative';
  }

  if (input.brief) {
    const domains = new Set(input.brief.affectedDomains);
    const briefText = [
      input.brief.featureTitle,
      input.brief.businessSummary,
      ...input.brief.functionalRequirements,
      input.brief.architectPrompt,
    ].join('\n');

    const hasApex =
      domains.has('apex') ||
      domains.has('trigger') ||
      (!(domains.has('permissions') || domains.has('flow') || domains.has('data-model')) &&
        APEX_TEXT_HINT_PATTERN.test(briefText));
    const hasDeclarative =
      domains.has('flow') ||
      domains.has('permissions') ||
      domains.has('data-model') ||
      DECLARATIVE_TEXT_HINT_PATTERN.test(briefText);

    if (hasApex && hasDeclarative) return 'mixed';
    if (hasApex) return 'apex';
    if (hasDeclarative) return 'declarative';
  }

  if (input.requestText) {
    const hasApex = APEX_TEXT_HINT_PATTERN.test(input.requestText);
    const hasDeclarative = DECLARATIVE_TEXT_HINT_PATTERN.test(input.requestText);

    if (hasApex && hasDeclarative) return 'mixed';
    if (hasApex) return 'apex';
    if (hasDeclarative) return 'declarative';
  }

  return 'apex';
}

/**
 * Returns the internal prompt instruction fragment for the given `SalesforceScope`.
 */
export function buildSalesforceScopePromptInstruction(scope: SalesforceScope): string {
  switch (scope) {
    case 'declarative':
      return 'Opgaven er rent deklarativ. Opret IKKE Apex testklasser og kør IKKE unit tests. Fokusér udelukkende på valid metadata og ren deployment.';
    case 'mixed':
      return 'Opgaven indeholder både deklarativ metadata og Apex. Skriv KUN unit tests for Apex-koden (klasser/triggers) — ikke for felter, flows eller permission sets.';
    case 'apex':
      return '';
  }
}
