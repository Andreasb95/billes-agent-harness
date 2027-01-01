import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getLegacyRepoHarnessDir, getProjectDataDir } from '../../core/harnessPaths';
import { HarnessLifecycleSink } from '../../core/lifecycleEvents';
import type { StagedProposalRecord } from '../../self-healing/types';

export interface ApplyRuleProposalResult {
  proposal_id: string;
  target_file: string;
  applied: boolean;
  message: string;
}

/**
 * Applies a unified diff to `originalContent` deterministically.
 * Supports standard unified diff hunks (`@@ -oldStart,oldCount +newStart,newCount @@`).
 */
export function applyUnifiedDiffToContent(originalContent: string, unifiedDiff: string): string {
  const eol = originalContent.includes('\r\n') ? '\r\n' : '\n';
  const normalizedOriginal = originalContent.replace(/\r\n/g, '\n');
  const origLines = normalizedOriginal === '' ? [] : normalizedOriginal.split('\n');
  const diffLines = unifiedDiff.replace(/\r\n/g, '\n').split('\n');

  const hunks: Array<{ oldStart: number; lines: string[] }> = [];
  let currentHunk: { oldStart: number; lines: string[] } | null = null;

  for (const line of diffLines) {
    const hunkMatch = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunkMatch) {
      currentHunk = { oldStart: Number.parseInt(hunkMatch[1], 10), lines: [] };
      hunks.push(currentHunk);
      continue;
    }
    if (!currentHunk) {
      continue;
    }
    if (line.startsWith(' ') || line.startsWith('+') || line.startsWith('-')) {
      currentHunk.lines.push(line);
    }
  }

  if (hunks.length === 0) {
    throw new Error('Proposal unifiedDiff contains no valid @@ hunks.');
  }

  const result: string[] = [];
  let cursor = 0; // 0-indexed into origLines

  for (const hunk of hunks) {
    const targetStart = Math.max(0, hunk.oldStart - 1);
    while (cursor < targetStart && cursor < origLines.length) {
      result.push(origLines[cursor]);
      cursor += 1;
    }

    for (const dLine of hunk.lines) {
      const prefix = dLine[0];
      const text = dLine.slice(1);
      if (prefix === ' ') {
        if (cursor < origLines.length && origLines[cursor] !== text) {
          throw new Error(
            `Context mismatch applying diff at line ${cursor + 1}: expected "${origLines[cursor]}", got "${text}".`
          );
        }
        result.push(text);
        cursor += 1;
      } else if (prefix === '-') {
        if (cursor < origLines.length && origLines[cursor] !== text) {
          throw new Error(
            `Deletion mismatch applying diff at line ${cursor + 1}: expected "${origLines[cursor]}", got "${text}".`
          );
        }
        cursor += 1;
      } else if (prefix === '+') {
        result.push(text);
      }
    }
  }

  while (cursor < origLines.length) {
    result.push(origLines[cursor]);
    cursor += 1;
  }

  const joined = result.join('\n');
  return eol === '\r\n' ? joined.replace(/\n/g, '\r\n') : joined;
}

/**
 * Deterministically applies a staged self-healing proposal (`.harness/proposals/<proposalId>.json`)
 * to its target rule/config file in the workspace and emits a confirmation `log` event.
 */
export async function applyRuleProposal(
  workspaceRoot: string,
  proposalId: string,
  lifecycle?: HarnessLifecycleSink
): Promise<ApplyRuleProposalResult> {
  const userPath = getProjectDataDir(workspaceRoot, 'proposals', `${proposalId}.json`);
  const legacyPath = getLegacyRepoHarnessDir(workspaceRoot, 'proposals', `${proposalId}.json`);
  let recordPath = userPath;
  let raw: string;
  try {
    raw = await fs.readFile(userPath, 'utf-8');
  } catch {
    recordPath = legacyPath;
    raw = await fs.readFile(legacyPath, 'utf-8').catch(() => {
      throw new Error(`Self-healing proposal "${proposalId}" not found at ${userPath}.`);
    });
  }

  const record = JSON.parse(raw) as Omit<StagedProposalRecord, 'status'> & {
    status: string;
    appliedAt?: string;
  };
  const targetRel = record.proposal.targetFile.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!targetRel || targetRel.includes('..') || path.isAbsolute(record.proposal.targetFile)) {
    throw new Error(`Invalid targetFile in proposal "${proposalId}": ${record.proposal.targetFile}`);
  }

  const resolvedRoot = path.resolve(workspaceRoot);
  const fullTargetPath = path.resolve(resolvedRoot, targetRel);
  if (fullTargetPath !== resolvedRoot && !fullTargetPath.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Proposal targetFile "${targetRel}" escapes workspace root.`);
  }

  const existingContent = await fs.readFile(fullTargetPath, 'utf-8').catch(() => '');
  const updatedContent = applyUnifiedDiffToContent(existingContent, record.proposal.unifiedDiff);

  await fs.mkdir(path.dirname(fullTargetPath), { recursive: true });
  await fs.writeFile(fullTargetPath, updatedContent, 'utf-8');

  record.status = 'applied';
  record.appliedAt = new Date().toISOString();
  await fs.writeFile(recordPath, JSON.stringify(record, null, 2), 'utf-8');

  const message = `Applied self-healing rule proposal "${proposalId}" to ${targetRel}.`;
  lifecycle?.emitLog({
    level: 'info',
    message,
    source: 'self_healing',
  });

  return {
    proposal_id: proposalId,
    target_file: targetRel,
    applied: true,
    message,
  };
}
