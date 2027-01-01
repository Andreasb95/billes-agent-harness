import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getHarnessUserHomeDir, getProjectStorageKey } from './harnessPaths';
import type { SddRole } from '../config/agentPolicies';
import { ArchitectBrief } from '../config/schemas/architectBrief';
import { DeveloperHandover } from '../config/schemas/developerHandover';
import { PrototypeIterationResult } from '../config/schemas/prototypeResult';
import { ReviewVerdict } from '../config/schemas/reviewVerdict';
import { SwarmPlan } from '../config/schemas/swarmPlan';
import { SystemDesignProposal } from '../config/schemas/systemDesignProposal';
import { TesterReport } from '../config/schemas/testerReport';
import type { FlowType } from './improvementStore';
import type { QuarantinedTestFailure } from './gates/testImpactQuarantine';
import type { RoutingDecision } from './modelRouter';
import type { SalesforceScope, TestStepStatus } from './salesforceScope';
import { WorkflowUsageSummary } from './usageTracker';

export interface ReviewOverrideRecord {
  reason: string;
  overriddenAt: string;
  overriddenIssuesCount: number;
}

export interface QualityToolResultSummary {
  id: string;
  name: string;
  preset: string;
  status: 'passed' | 'findings' | 'error' | 'unavailable';
  summary: string;
  details?: string;
}

export interface AttachedContextFile {
  name: string;
  content: string;
}

export interface PersistedChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export type FlowMode = 'sdd' | 'system-design' | 'build-on-the-go';

export function normalizeFlowMode(raw?: unknown): FlowMode {
  if (raw === 'system-design' || raw === 'build-on-the-go') {
    return raw;
  }
  return 'sdd';
}

export function flowModeToFlowType(mode?: FlowMode): FlowType {
  if (mode === 'system-design') {
    return 'System Design';
  }
  if (mode === 'build-on-the-go') {
    return 'Build on the Go';
  }
  return 'SDD';
}

const VALID_SDD_ROLES = new Set<SddRole>([
  'business-developer',
  'architect',
  'developer',
  'tester',
  'reviewer',
  'deploy-manager',
]);

export function normalizeAgentRole(raw?: unknown): SddRole | undefined {
  if (typeof raw === 'string' && VALID_SDD_ROLES.has(raw as SddRole)) {
    return raw as SddRole;
  }
  return undefined;
}

export type SpecStage =
  | 'business-developer'
  | 'architect'
  | 'branch-and-sync'
  | 'development-and-test'
  | 'review'
  | 'deploy'
  | 'completed';

export type SpecStatus = 'open' | 'completed' | 'aborted' | 'failed';

export interface ValidatedDeployJobRecord {
  jobId: string;
  targetOrg: string;
  filesHash: string;
  validatedAt: string;
}

export interface SpecSession {
  id: string;
  flowMode?: FlowMode;
  agentRole?: SddRole;
  featureTitle: string;
  featureRequest: string;
  attachedFiles: AttachedContextFile[];
  status: SpecStatus;
  currentStage: SpecStage;
  devOrg?: string;
  ephemeralScratchOrg?: string;
  baseBranch?: string;
  featureBranch?: string;
  worktreePath?: string;
  prUrl?: string;
  brief?: ArchitectBrief;
  briefApproved?: boolean;
  plan?: SwarmPlan;
  planApproved?: boolean;
  designProposal?: SystemDesignProposal;
  designApproved?: boolean;
  prototypeIterations?: PrototypeIterationResult[];
  salesforceScope?: SalesforceScope;
  testStepStatus?: TestStepStatus;
  skipTests?: boolean;
  retrievedFiles?: string[];
  driftedFiles?: string[];
  baselineFileHashes?: Record<string, string>;
  createdFiles?: string[];
  workedFilesByPackage?: Record<string, string[]>;
  developerSummaries?: Record<string, string>;
  validatedDeployJob?: ValidatedDeployJobRecord;
  developerHandovers?: DeveloperHandover[];
  testerReports?: TesterReport[];
  quarantinedFailures?: QuarantinedTestFailure[];
  qualityResults?: QualityToolResultSummary[];
  reviewVerdict?: ReviewVerdict;
  reviewOverride?: ReviewOverrideRecord;
  usageSummary?: WorkflowUsageSummary;
  routingProfile?: string;
  routingDecisions?: RoutingDecision[];
  lastPrFeedbackAt?: string;
  chatMessages?: PersistedChatMessage[];
  transcript: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export type SpecSummary = Omit<
  SpecSession,
  | 'attachedFiles'
  | 'brief'
  | 'plan'
  | 'designProposal'
  | 'prototypeIterations'
  | 'retrievedFiles'
  | 'createdFiles'
  | 'workedFilesByPackage'
  | 'developerSummaries'
  | 'validatedDeployJob'
  | 'developerHandovers'
  | 'testerReports'
  | 'qualityResults'
  | 'reviewVerdict'
  | 'reviewOverride'
  | 'usageSummary'
  | 'lastPrFeedbackAt'
  | 'transcript'
>;

const LEGACY_SPECS_DIR_NAME = path.join('.harness', 'specs');

let cachedHarnessRoot: string | undefined;

function resolveHarnessRoot(): string {
  if (cachedHarnessRoot !== undefined) {
    return cachedHarnessRoot;
  }
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    const pkgPath = path.join(dir, 'package.json');
    if (fsSync.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fsSync.readFileSync(pkgPath, 'utf-8')) as { name?: string };
        if (pkg.name === 'billes-agent-harness' || pkg.name === 'billes-agent-harness') {
          cachedHarnessRoot = dir;
          return dir;
        }
      } catch {}
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  cachedHarnessRoot = process.cwd();
  return cachedHarnessRoot;
}

export function getSpecsRoot(): string {
  const envRoot = process.env.BILLES_SPECS_ROOT?.trim();
  if (envRoot) {
    return path.resolve(envRoot);
  }
  return path.join(getHarnessUserHomeDir(), 'projects');
}

export function getProjectKey(workspaceRoot: string): string {
  return getProjectStorageKey(workspaceRoot);
}

export function getSpecsDir(workspaceRoot: string): string {
  return path.join(getSpecsRoot(), getProjectKey(workspaceRoot), 'specs');
}

async function migrateLegacySpecsIfNeeded(workspaceRoot: string): Promise<void> {
  const legacyDir = path.join(workspaceRoot, LEGACY_SPECS_DIR_NAME);
  let entries: string[];
  try {
    entries = await fs.readdir(legacyDir);
  } catch {
    return;
  }
  const jsonFiles = entries.filter((f) => f.endsWith('.json'));
  if (jsonFiles.length === 0) {
    return;
  }

  const targetDir = getSpecsDir(workspaceRoot);
  await fs.mkdir(targetDir, { recursive: true });
  for (const file of jsonFiles) {
    const targetPath = path.join(targetDir, file);
    try {
      await fs.access(targetPath);
    } catch {
      try {
        await fs.copyFile(path.join(legacyDir, file), targetPath);
      } catch {}
    }
  }
}

function sanitizeSpecId(specId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(specId)) {
    throw new Error(`Invalid spec ID: "${specId}".`);
  }
  return specId;
}

export function createSpecId(featureRequest: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const slug = featureRequest
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'feature';
  return `spec-${stamp}-${slug}`;
}

export async function saveSpecSession(workspaceRoot: string, session: SpecSession): Promise<void> {
  const dir = getSpecsDir(workspaceRoot);
  await fs.mkdir(dir, { recursive: true });
  session.updatedAt = new Date().toISOString();
  const filePath = path.join(dir, `${sanitizeSpecId(session.id)}.json`);
  await fs.writeFile(filePath, JSON.stringify(session, null, 2), 'utf-8');
}

export async function loadSpecSession(workspaceRoot: string, specId: string): Promise<SpecSession> {
  await migrateLegacySpecsIfNeeded(workspaceRoot);
  const filePath = path.join(getSpecsDir(workspaceRoot), `${sanitizeSpecId(specId)}.json`);
  const raw = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(raw) as SpecSession;
}

export async function deleteSpecSession(workspaceRoot: string, specId: string): Promise<boolean> {
  const filePath = path.join(getSpecsDir(workspaceRoot), `${sanitizeSpecId(specId)}.json`);
  try {
    await fs.unlink(filePath);
    return true;
  } catch (err: unknown) {
    const nodeErr = err as { code?: string };
    if (nodeErr.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

export async function listSpecSessions(workspaceRoot: string): Promise<SpecSummary[]> {
  await migrateLegacySpecsIfNeeded(workspaceRoot);
  const dir = getSpecsDir(workspaceRoot);
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }

  const jsonFiles = entries.filter((file) => file.endsWith('.json'));
  const loaded = await Promise.all(
    jsonFiles.map(async (file): Promise<SpecSummary | undefined> => {
      try {
        const raw = await fs.readFile(path.join(dir, file), 'utf-8');
        const parsed = JSON.parse(raw) as Partial<SpecSession>;
        if (!parsed.id || !parsed.updatedAt || !parsed.createdAt) {
          return undefined;
        }
        return {
          id: parsed.id,
          flowMode: parsed.flowMode,
          agentRole: parsed.agentRole,
          featureTitle: parsed.featureTitle ?? '',
          featureRequest: parsed.featureRequest ?? '',
          status: parsed.status ?? 'open',
          currentStage: parsed.currentStage ?? 'business-developer',
          devOrg: parsed.devOrg,
          baseBranch: parsed.baseBranch,
          featureBranch: parsed.featureBranch,
          briefApproved: parsed.briefApproved,
          planApproved: parsed.planApproved,
          lastError: parsed.lastError,
          createdAt: parsed.createdAt,
          updatedAt: parsed.updatedAt,
        };
      } catch {
        // Ignore malformed spec files
        return undefined;
      }
    })
  );

  return loaded
    .filter((s): s is SpecSummary => s !== undefined)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
