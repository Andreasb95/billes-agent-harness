import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { SkillEvalGateDiff } from './skillEvalGate';
import { getSpecsDir } from './specStore';

export type ProposalTargetType = 'skill' | 'agent-prompt' | 'guardrail' | 'workflow';
export type SkillAction = 'create' | 'update';
export type ProposalStatus = 'new' | 'accepted' | 'rejected' | 'implemented';
export type ProposalPriority = 'low' | 'medium' | 'high';
export type FlowType = 'SDD' | 'System Design' | 'Build on the Go';

export type FrictionMomentKind =
  | 'user-clarification'
  | 'review-feedback'
  | 'retry'
  | 'blocker'
  | 'tool-error'
  | 'override'
  | 'run-failure';

export interface FrictionMoment {
  id: string;
  stage: string;
  role?: string;
  kind: FrictionMomentKind;
  summary: string;
  evidence: string;
  timestamp: string;
}

export interface RunFrictionReport {
  runId: string;
  flowType: FlowType;
  runStatus: string;
  featureTitle?: string;
  collectedAt: string;
  moments: FrictionMoment[];
}

export interface ImprovementProposalSource {
  runId: string;
  flowType: FlowType;
  stage?: string;
  featureTitle?: string;
}

export interface ImprovementProposal {
  id: string;
  title: string;
  summary: string;
  targetType: ProposalTargetType;
  targetName?: string;
  skillAction?: SkillAction;
  appliedSkillPath?: string;
  appliedAt?: string;
  source: ImprovementProposalSource;
  problemDescription: string;
  proposedChange: string;
  frictionMoments: FrictionMoment[];
  status: ProposalStatus;
  priority: ProposalPriority;
  rejectionNote?: string;
  evalGateResult?: SkillEvalGateDiff;
  createdAt: string;
  updatedAt: string;
}

export function getImprovementsDir(workspaceRoot: string): string {
  return path.join(getSpecsDir(workspaceRoot), 'improvements');
}

function getProposalsFilePath(workspaceRoot: string): string {
  return path.join(getImprovementsDir(workspaceRoot), 'proposals.json');
}

function getFrictionReportPath(workspaceRoot: string, runId: string): string {
  const safeId = runId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(getImprovementsDir(workspaceRoot), `friction-${safeId}.json`);
}

export async function saveFrictionReport(
  workspaceRoot: string,
  report: RunFrictionReport
): Promise<string> {
  const dir = getImprovementsDir(workspaceRoot);
  await fs.mkdir(dir, { recursive: true });
  const filePath = getFrictionReportPath(workspaceRoot, report.runId);
  await fs.writeFile(filePath, JSON.stringify(report, null, 2), 'utf-8');
  return filePath;
}

export async function loadFrictionReport(
  workspaceRoot: string,
  runId: string
): Promise<RunFrictionReport | undefined> {
  try {
    const raw = await fs.readFile(getFrictionReportPath(workspaceRoot, runId), 'utf-8');
    return JSON.parse(raw) as RunFrictionReport;
  } catch {
    return undefined;
  }
}

const PRIORITY_RANK: Record<ProposalPriority, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

export function sortProposals(proposals: ImprovementProposal[]): ImprovementProposal[] {
  return [...proposals].sort((a, b) => {
    const prioDiff = (PRIORITY_RANK[b.priority] ?? 0) - (PRIORITY_RANK[a.priority] ?? 0);
    if (prioDiff !== 0) {
      return prioDiff;
    }
    return b.createdAt.localeCompare(a.createdAt);
  });
}

export async function listImprovementProposals(
  workspaceRoot: string
): Promise<ImprovementProposal[]> {
  try {
    const raw = await fs.readFile(getProposalsFilePath(workspaceRoot), 'utf-8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return sortProposals(parsed as ImprovementProposal[]);
  } catch {
    return [];
  }
}

async function writeProposals(
  workspaceRoot: string,
  proposals: ImprovementProposal[]
): Promise<void> {
  const dir = getImprovementsDir(workspaceRoot);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    getProposalsFilePath(workspaceRoot),
    JSON.stringify(sortProposals(proposals), null, 2),
    'utf-8'
  );
}

export function createProposalId(): string {
  return `imp-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export async function addImprovementProposals(
  workspaceRoot: string,
  newProposals: Array<Omit<ImprovementProposal, 'id' | 'createdAt' | 'updatedAt' | 'status'>>
): Promise<ImprovementProposal[]> {
  if (newProposals.length === 0) {
    return listImprovementProposals(workspaceRoot);
  }
  const existing = await listImprovementProposals(workspaceRoot);
  const now = new Date().toISOString();
  const created: ImprovementProposal[] = newProposals.map((p) => ({
    ...p,
    id: createProposalId(),
    status: 'new',
    createdAt: now,
    updatedAt: now,
  }));
  const merged = [...created, ...existing];
  await writeProposals(workspaceRoot, merged);
  return sortProposals(merged);
}

export async function updateImprovementProposalStatus(
  workspaceRoot: string,
  proposalId: string,
  status: ProposalStatus,
  rejectionNote?: string,
  appliedInfo?: { appliedSkillPath?: string; appliedAt?: string }
): Promise<ImprovementProposal | undefined> {
  const proposals = await listImprovementProposals(workspaceRoot);
  const idx = proposals.findIndex((p) => p.id === proposalId);
  if (idx === -1) {
    return undefined;
  }

  const updated: ImprovementProposal = {
    ...proposals[idx],
    status,
    updatedAt: new Date().toISOString(),
    ...(appliedInfo?.appliedSkillPath
      ? {
          appliedSkillPath: appliedInfo.appliedSkillPath,
          appliedAt: appliedInfo.appliedAt || new Date().toISOString(),
        }
      : {}),
    ...(status === 'rejected'
      ? { rejectionNote: rejectionNote?.trim() || undefined }
      : { rejectionNote: undefined }),
  };
  proposals[idx] = updated;
  await writeProposals(workspaceRoot, proposals);
  return updated;
}

export async function updateImprovementProposalEvalGate(
  workspaceRoot: string,
  proposalId: string,
  evalGateResult: SkillEvalGateDiff
): Promise<ImprovementProposal | undefined> {
  const proposals = await listImprovementProposals(workspaceRoot);
  const idx = proposals.findIndex((p) => p.id === proposalId);
  if (idx === -1) {
    return undefined;
  }

  const updated: ImprovementProposal = {
    ...proposals[idx],
    evalGateResult,
    updatedAt: new Date().toISOString(),
  };
  proposals[idx] = updated;
  await writeProposals(workspaceRoot, proposals);
  return updated;
}
