import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CheckpointFailureEntry } from '../core/checkpointStore';
import type { FailureSignature, FailureSource } from './types';

const VALID_SOURCES = new Set<FailureSource>(['preflight', 'test_gate', 'review_gate']);

export function normalizeSignatureKey(source: FailureSource, code: string): string {
  const normCode = code.trim().toLowerCase().replace(/\s+/g, '_');
  return `${source}:${normCode}`;
}

export function hashFailureSignature(source: FailureSource, code: string): string {
  return crypto.createHash('sha256').update(normalizeSignatureKey(source, code)).digest('hex');
}

/**
 * Deterministically scans `.harness/checkpoints/<specId>/failures.json` (0 LLM calls),
 * groups failures by normalized `source:code` hash, and returns signatures meeting `minOccurrences`
 * sorted by frequency descending.
 */
export async function detectRecurringFailures(
  checkpointsDir: string,
  minOccurrences = 2
): Promise<FailureSignature[]> {
  const threshold = Math.max(1, Math.floor(minOccurrences));

  let entries;
  try {
    entries = await fs.readdir(checkpointsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  interface Accumulator {
    signatureHash: string;
    source: FailureSource;
    code: string;
    occurrences: number;
    specIds: Set<string>;
    sampleMessages: string[];
    seenMessages: Set<string>;
    affectedFiles: Set<string>;
    firstSeenAt?: string;
    lastSeenAt?: string;
  }

  const groups = new Map<string, Accumulator>();

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const specId = entry.name;
    const failuresPath = path.join(checkpointsDir, specId, 'failures.json');

    let parsed: unknown;
    try {
      const raw = await fs.readFile(failuresPath, 'utf-8');
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    if (!Array.isArray(parsed)) continue;

    for (const item of parsed as Partial<CheckpointFailureEntry>[]) {
      if (!item || typeof item !== 'object') continue;
      if (!item.source || !VALID_SOURCES.has(item.source)) continue;
      if (typeof item.code !== 'string' || !item.code.trim()) continue;

      const source = item.source;
      const code = item.code.trim();
      const signatureHash = hashFailureSignature(source, code);

      let acc = groups.get(signatureHash);
      if (!acc) {
        acc = {
          signatureHash,
          source,
          code,
          occurrences: 0,
          specIds: new Set<string>(),
          sampleMessages: [],
          seenMessages: new Set<string>(),
          affectedFiles: new Set<string>(),
        };
        groups.set(signatureHash, acc);
      }

      acc.occurrences += 1;
      acc.specIds.add(specId);

      if (typeof item.message === 'string' && item.message.trim()) {
        const msg = item.message.trim();
        if (!acc.seenMessages.has(msg) && acc.sampleMessages.length < 5) {
          acc.seenMessages.add(msg);
          acc.sampleMessages.push(msg);
        }
      }

      if (Array.isArray(item.files)) {
        for (const f of item.files) {
          if (typeof f === 'string' && f.trim()) {
            acc.affectedFiles.add(f.replace(/\\/g, '/').trim());
          }
        }
      }

      if (typeof item.recordedAt === 'string' && item.recordedAt) {
        if (!acc.firstSeenAt || item.recordedAt < acc.firstSeenAt) {
          acc.firstSeenAt = item.recordedAt;
        }
        if (!acc.lastSeenAt || item.recordedAt > acc.lastSeenAt) {
          acc.lastSeenAt = item.recordedAt;
        }
      }
    }
  }

  return Array.from(groups.values())
    .filter((g) => g.occurrences >= threshold)
    .map((g) => ({
      signatureHash: g.signatureHash,
      source: g.source,
      code: g.code,
      occurrences: g.occurrences,
      specIds: Array.from(g.specIds).sort(),
      sampleMessages: g.sampleMessages,
      affectedFiles: Array.from(g.affectedFiles).sort(),
      ...(g.firstSeenAt ? { firstSeenAt: g.firstSeenAt } : {}),
      ...(g.lastSeenAt ? { lastSeenAt: g.lastSeenAt } : {}),
    }))
    .sort((a, b) => {
      if (b.occurrences !== a.occurrences) {
        return b.occurrences - a.occurrences;
      }
      return a.signatureHash.localeCompare(b.signatureHash);
    });
}
