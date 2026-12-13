import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ArchitectBrief } from '../config/schemas/architectBrief';
import { ReviewVerdict } from '../config/schemas/reviewVerdict';
import { SwarmPlan } from '../config/schemas/swarmPlan';
import { TesterReport } from '../config/schemas/testerReport';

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

export type SpecStage =
  | 'business-developer'
  | 'architect'
  | 'branch-and-sync'
  | 'development-and-test'
  | 'review'
  | 'deploy'
  | 'completed';

export type SpecStatus = 'open' | 'completed' | 'aborted' | 'failed';

export interface SpecSession {
  id: string;
  featureTitle: string;
  featureRequest: string;
  attachedFiles: AttachedContextFile[];
  status: SpecStatus;
  currentStage: SpecStage;
  devOrg?: string;
  baseBranch?: string;
  featureBranch?: string;
  brief?: ArchitectBrief;
  briefApproved?: boolean;
  plan?: SwarmPlan;
  planApproved?: boolean;
  testerReports?: TesterReport[];
  qualityResults?: QualityToolResultSummary[];
  reviewVerdict?: ReviewVerdict;
  lastPrFeedbackAt?: string;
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
  | 'testerReports'
  | 'qualityResults'
  | 'reviewVerdict'
  | 'lastPrFeedbackAt'
  | 'transcript'
>;

const SPECS_DIR_NAME = path.join('.sf-sdd', 'specs');

function getSpecsDir(workspaceRoot: string): string {
  return path.join(workspaceRoot, SPECS_DIR_NAME);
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
    if (nodeErr.code === 'ENOENT') return false;
    throw err;
  }
}

export async function listSpecSessions(workspaceRoot: string): Promise<SpecSummary[]> {
  const dir = getSpecsDir(workspaceRoot);
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }

  const sessions: SpecSummary[] = [];
  for (const file of entries) {
    if (!file.endsWith('.json')) continue;
    try {
      const raw = await fs.readFile(path.join(dir, file), 'utf-8');
      const parsed = JSON.parse(raw) as SpecSession;
      sessions.push({
        id: parsed.id,
        featureTitle: parsed.featureTitle,
        featureRequest: parsed.featureRequest,
        status: parsed.status,
        currentStage: parsed.currentStage,
        devOrg: parsed.devOrg,
        baseBranch: parsed.baseBranch,
        featureBranch: parsed.featureBranch,
        briefApproved: parsed.briefApproved,
        planApproved: parsed.planApproved,
        lastError: parsed.lastError,
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
      });
    } catch {
      // Ignore malformed spec files
    }
  }

  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
