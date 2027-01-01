import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getProjectDataDir } from './harnessPaths';
import { HarnessLifecycleSink } from './lifecycleEvents';

export type QuarantineStatus = 'pending' | 'discarded' | 'patched' | 'forced';

export interface QuarantineRecord {
  quarantine_id: string;
  run_id?: string;
  file_path: string;
  guard_rule: string;
  reason: string;
  proposed_content: string;
  unified_diff: string;
  status: QuarantineStatus;
  created_at: string;
  resolved_at?: string;
}

export interface QuarantineWriteInput {
  workspaceRoot: string;
  filePath: string;
  proposedContent: string;
  guardRule: string;
  reason: string;
  runId?: string;
  lifecycle?: HarnessLifecycleSink;
}

export interface ReleaseQuarantineInput {
  workspaceRoot: string;
  quarantineId: string;
  action: 'discard' | 'patch' | 'force';
  patchedContent?: string;
  validator?: (filePath: string, content: string) => Promise<void> | void;
  lifecycle?: HarnessLifecycleSink;
}

export interface ReleaseQuarantineResult {
  ok: boolean;
  status: QuarantineStatus;
  file_path: string;
  message: string;
}

/**
 * Generates a deterministic unified diff between `before` and `after` strings.
 */
export function buildUnifiedDiff(filePath: string, before: string, after: string): string {
  const normPath = filePath.replace(/\\/g, '/');
  const oldLines = before === '' ? [] : before.replace(/\r\n/g, '\n').split('\n');
  const newLines = after === '' ? [] : after.replace(/\r\n/g, '\n').split('\n');

  const lines: string[] = [`--- a/${normPath}`, `+++ b/${normPath}`];
  const maxLen = Math.max(oldLines.length, newLines.length);

  if (maxLen === 0) {
    return lines.join('\n');
  }

  lines.push(`@@ -1,${oldLines.length} +1,${newLines.length} @@`);
  for (let i = 0; i < maxLen; i += 1) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) {
      if (o !== undefined) {
        lines.push(` ${o}`);
      }
    } else {
      if (o !== undefined) {
        lines.push(`-${o}`);
      }
      if (n !== undefined) {
        lines.push(`+${n}`);
      }
    }
  }
  return lines.join('\n');
}

function resolveWorkspaceFile(workspaceRoot: string, relPath: string): { cleanRel: string; fullPath: string } {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || path.isAbsolute(relPath)) {
    throw new Error(`Invalid workspace-relative path in quarantine: "${relPath}"`);
  }
  const root = path.resolve(workspaceRoot);
  const fullPath = path.resolve(root, cleanRel);
  if (fullPath !== root && !fullPath.startsWith(root + path.sep)) {
    throw new Error(`Quarantine path "${relPath}" escapes workspace root.`);
  }
  return { cleanRel, fullPath };
}

export class QuarantineStore {
  private readonly records = new Map<string, QuarantineRecord>();

  private getQuarantineDir(workspaceRoot: string): string {
    return getProjectDataDir(workspaceRoot, 'quarantine');
  }

  private getRecordPath(workspaceRoot: string, quarantineId: string): string {
    return path.join(this.getQuarantineDir(workspaceRoot), `${quarantineId}.json`);
  }

  /**
   * Quarantines a blocked file write/edit, persists its proposed content, guard rule,
   * and unified diff against the current workspace file, and emits `quarantine_triggered`.
   */
  async quarantineWrite(input: QuarantineWriteInput): Promise<QuarantineRecord> {
    const { cleanRel, fullPath } = resolveWorkspaceFile(input.workspaceRoot, input.filePath);
    const existingContent = await fs.readFile(fullPath, 'utf-8').catch(() => '');
    const unifiedDiff = buildUnifiedDiff(cleanRel, existingContent, input.proposedContent);
    const quarantineId = `quar_${crypto.randomUUID()}`;

    const record: QuarantineRecord = {
      quarantine_id: quarantineId,
      ...(input.runId ? { run_id: input.runId } : {}),
      file_path: cleanRel,
      guard_rule: input.guardRule,
      reason: input.reason,
      proposed_content: input.proposedContent,
      unified_diff: unifiedDiff,
      status: 'pending',
      created_at: new Date().toISOString(),
    };

    this.records.set(quarantineId, record);
    const dir = this.getQuarantineDir(input.workspaceRoot);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(this.getRecordPath(input.workspaceRoot, quarantineId), JSON.stringify(record, null, 2), 'utf-8');

    input.lifecycle?.emitQuarantineTriggered({
      ...(input.runId ? { run_id: input.runId } : {}),
      quarantine_id: record.quarantine_id,
      file_path: record.file_path,
      guard_rule: record.guard_rule,
      reason: record.reason,
      unified_diff: record.unified_diff,
      proposed_content: record.proposed_content,
    });

    return record;
  }

  async getRecord(workspaceRoot: string, quarantineId: string): Promise<QuarantineRecord | undefined> {
    const cached = this.records.get(quarantineId);
    if (cached) {
      return cached;
    }
    try {
      const raw = await fs.readFile(this.getRecordPath(workspaceRoot, quarantineId), 'utf-8');
      const parsed = JSON.parse(raw) as QuarantineRecord;
      this.records.set(quarantineId, parsed);
      return parsed;
    } catch {
      return undefined;
    }
  }

  /**
   * Resolves a quarantined write via `discard`, `patch`, or `force`.
   */
  async releaseQuarantine(input: ReleaseQuarantineInput): Promise<ReleaseQuarantineResult> {
    const record = await this.getRecord(input.workspaceRoot, input.quarantineId);
    if (!record) {
      throw new Error(`Quarantine record "${input.quarantineId}" not found.`);
    }

    const { cleanRel, fullPath } = resolveWorkspaceFile(input.workspaceRoot, record.file_path);
    const recordPath = this.getRecordPath(input.workspaceRoot, input.quarantineId);

    if (input.action === 'discard') {
      record.status = 'discarded';
      record.resolved_at = new Date().toISOString();
      this.records.delete(input.quarantineId);
      await fs.rm(recordPath, { force: true });
      input.lifecycle?.emitLog({
        level: 'info',
        message: `Quarantine ${input.quarantineId} (${cleanRel}) discarded.`,
        source: 'quarantine_store',
      });
      return {
        ok: true,
        status: 'discarded',
        file_path: cleanRel,
        message: `Discarded quarantined write for ${cleanRel}.`,
      };
    }

    if (input.action === 'patch') {
      if (typeof input.patchedContent !== 'string') {
        throw new Error('patched_content is required when action is "patch".');
      }
      if (input.validator) {
        await input.validator(cleanRel, input.patchedContent);
      }
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, input.patchedContent, 'utf-8');
      record.status = 'patched';
      record.resolved_at = new Date().toISOString();
      await fs.writeFile(recordPath, JSON.stringify(record, null, 2), 'utf-8');
      input.lifecycle?.emitLog({
        level: 'info',
        message: `Quarantine ${input.quarantineId} (${cleanRel}) patched and written to workspace.`,
        source: 'quarantine_store',
      });
      return {
        ok: true,
        status: 'patched',
        file_path: cleanRel,
        message: `Patched content written to ${cleanRel}.`,
      };
    }

    // action === 'force'
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, record.proposed_content, 'utf-8');
    record.status = 'forced';
    record.resolved_at = new Date().toISOString();
    await fs.writeFile(recordPath, JSON.stringify(record, null, 2), 'utf-8');

    const overrideEntry = {
      quarantine_id: record.quarantine_id,
      run_id: record.run_id,
      file_path: cleanRel,
      guard_rule: record.guard_rule,
      overridden_at: record.resolved_at,
    };
    const overridesLogPath = path.join(this.getQuarantineDir(input.workspaceRoot), 'overrides.jsonl');
    await fs.appendFile(overridesLogPath, `${JSON.stringify(overrideEntry)}\n`, 'utf-8');

    input.lifecycle?.emitLog({
      level: 'warn',
      message: `Quarantine ${input.quarantineId} (${cleanRel}) force-written (guard "${record.guard_rule}" overridden).`,
      source: 'quarantine_store',
    });

    return {
      ok: true,
      status: 'forced',
      file_path: cleanRel,
      message: `Forced quarantined write to ${cleanRel} (override logged).`,
    };
  }
}
