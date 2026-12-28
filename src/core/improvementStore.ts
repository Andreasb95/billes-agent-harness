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

export type ProposalUpsertInput = Omit<
  ImprovementProposal,
  'id' | 'createdAt' | 'updatedAt' | 'status'
> & {
  updateExistingProposalId?: string;
};

export interface UpsertProposalsResult {
  allProposals: ImprovementProposal[];
  created: ImprovementProposal[];
  updated: ImprovementProposal[];
}

function isOpenProposal(p: ImprovementProposal): boolean {
  return p.status === 'new' || p.status === 'accepted';
}

function normalizeTarget(val?: string): string {
  return (val ?? '').trim().toLowerCase();
}

function tokenizeSignificant(text: string): Set<string> {
  const stop = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'must', 'should', 'are', 'was']);
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !stop.has(t));
  return new Set(tokens);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function findMatchingOpenProposalIndex(
  proposals: ImprovementProposal[],
  incoming: ProposalUpsertInput
): { index: number; explicit: boolean } {
  if (incoming.updateExistingProposalId) {
    const explicitIdx = proposals.findIndex(
      (p) => p.id === incoming.updateExistingProposalId && isOpenProposal(p)
    );
    if (explicitIdx !== -1) {
      return { index: explicitIdx, explicit: true };
    }
  }

  const incomingTarget = normalizeTarget(incoming.targetName);
  const incomingTitleNorm = incoming.title.trim().toLowerCase();
  const incomingTitleTokens = tokenizeSignificant(incoming.title);
  const incomingDescTokens = tokenizeSignificant(`${incoming.summary} ${incoming.problemDescription}`);

  for (let i = 0; i < proposals.length; i++) {
    const cand = proposals[i];
    if (!isOpenProposal(cand)) continue;
    if (cand.targetType !== incoming.targetType) continue;
    if (normalizeTarget(cand.targetName) !== incomingTarget) continue;

    if (cand.title.trim().toLowerCase() === incomingTitleNorm) {
      return { index: i, explicit: false };
    }
    const titleSim = jaccardSimilarity(incomingTitleTokens, tokenizeSignificant(cand.title));
    if (titleSim >= 0.6) {
      return { index: i, explicit: false };
    }
    const descSim = jaccardSimilarity(
      incomingDescTokens,
      tokenizeSignificant(`${cand.summary} ${cand.problemDescription}`)
    );
    if (descSim >= 0.55) {
      return { index: i, explicit: false };
    }
  }

  return { index: -1, explicit: false };
}

function mergeFrictionMoments(
  existing: FrictionMoment[],
  incoming: FrictionMoment[]
): FrictionMoment[] {
  const seen = new Set<string>(existing.map((m) => m.id || `${m.stage}:${m.kind}:${m.summary}`));
  const merged = [...existing];
  for (const m of incoming) {
    const key = m.id || `${m.stage}:${m.kind}:${m.summary}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(m);
    }
  }
  return merged;
}

export async function upsertImprovementProposals(
  workspaceRoot: string,
  newProposals: ProposalUpsertInput[]
): Promise<UpsertProposalsResult> {
  if (newProposals.length === 0) {
    return {
      allProposals: await listImprovementProposals(workspaceRoot),
      created: [],
      updated: [],
    };
  }

  const proposals = await listImprovementProposals(workspaceRoot);
  const now = new Date().toISOString();
  const created: ImprovementProposal[] = [];
  const updated: ImprovementProposal[] = [];

  for (const rawInput of newProposals) {
    const { updateExistingProposalId: _ignoreId, ...cleanInput } = rawInput;
    const match = findMatchingOpenProposalIndex(proposals, rawInput);
    if (match.index !== -1) {
      const existing = proposals[match.index];
      const mergedPriority: ProposalPriority =
        (PRIORITY_RANK[cleanInput.priority] ?? 0) >= (PRIORITY_RANK[existing.priority] ?? 0)
          ? cleanInput.priority
          : existing.priority;

      const nextProposedChange = match.explicit
        ? cleanInput.proposedChange
        : existing.proposedChange.includes(cleanInput.proposedChange.trim())
          ? existing.proposedChange
          : `${existing.proposedChange.trim()}\n\n${cleanInput.proposedChange.trim()}`;

      const nextProposal: ImprovementProposal = {
        ...existing,
        title: match.explicit ? cleanInput.title : existing.title,
        summary: match.explicit ? cleanInput.summary : cleanInput.summary || existing.summary,
        targetName: cleanInput.targetName ?? existing.targetName,
        skillAction: cleanInput.skillAction ?? existing.skillAction,
        source: cleanInput.source,
        problemDescription: match.explicit
          ? cleanInput.problemDescription
          : existing.problemDescription.includes(cleanInput.problemDescription.trim())
            ? existing.problemDescription
            : `${existing.problemDescription.trim()}\n\n${cleanInput.problemDescription.trim()}`,
        proposedChange: nextProposedChange,
        frictionMoments: mergeFrictionMoments(existing.frictionMoments, cleanInput.frictionMoments),
        priority: mergedPriority,
        updatedAt: now,
      };
      proposals[match.index] = nextProposal;
      if (!updated.some((u) => u.id === nextProposal.id)) {
        updated.push(nextProposal);
      }
    } else {
      const item: ImprovementProposal = {
        ...cleanInput,
        id: createProposalId(),
        status: 'new',
        createdAt: now,
        updatedAt: now,
      };
      proposals.unshift(item);
      created.push(item);
    }
  }

  await writeProposals(workspaceRoot, proposals);
  return {
    allProposals: sortProposals(proposals),
    created,
    updated,
  };
}

export async function addImprovementProposals(
  workspaceRoot: string,
  newProposals: ProposalUpsertInput[]
): Promise<ImprovementProposal[]> {
  const { allProposals } = await upsertImprovementProposals(workspaceRoot, newProposals);
  return allProposals;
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
