import { z } from 'zod';

export const DeveloperBlockerSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(5),
  category: z
    .enum(['technical', 'file-scope', 'business-rule', 'dependency', 'architecture'])
    .default('technical'),
  blockingFiles: z.array(z.string()).default([]),
  suggestedResolution: z.string().optional(),
});

export const FixedClaimSchema = z.object({
  filePath: z.string().min(1),
  description: z.string().min(3),
});

export const DeveloperHandoverSchema = z.object({
  packageId: z.string().min(1),
  status: z.enum(['completed', 'blocked', 'partial']).default('completed'),
  summary: z.string().min(5),
  filesWritten: z.array(z.string()).default([]),
  entryPoints: z.array(z.string()).default([]),
  mockableCollaborators: z.array(z.string()).default([]),
  fixedClaims: z.array(FixedClaimSchema).default([]),
  blockers: z.array(DeveloperBlockerSchema).default([]),
  notesForTester: z.string().optional(),
});

export type DeveloperBlocker = z.infer<typeof DeveloperBlockerSchema>;
export type FixedClaim = z.infer<typeof FixedClaimSchema>;
export type DeveloperHandover = z.infer<typeof DeveloperHandoverSchema>;

export interface HandoverVerificationResult {
  handover: DeveloperHandover;
  verifiedFixedClaims: FixedClaim[];
  unverifiedFixedClaims: FixedClaim[];
  warnings: string[];
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * Verifies a Developer handover's `fixedClaims` against the files that were
 * actually written on disk by `write_project_file` during the invocation.
 */
export function verifyDeveloperHandover(
  handover: DeveloperHandover,
  actualWrittenFiles: Iterable<string>
): HandoverVerificationResult {
  const writtenSet = new Set(Array.from(actualWrittenFiles, normalizePath));
  const verifiedFixedClaims: FixedClaim[] = [];
  const unverifiedFixedClaims: FixedClaim[] = [];
  const warnings: string[] = [];

  for (const claim of handover.fixedClaims) {
    const norm = normalizePath(claim.filePath);
    if (writtenSet.has(norm)) {
      verifiedFixedClaims.push(claim);
    } else {
      unverifiedFixedClaims.push(claim);
      warnings.push(
        `Developer (${handover.packageId}) claimed "${claim.filePath}" was fixed ("${claim.description}"), but that file was NOT written during this run.`
      );
    }
  }

  return {
    handover,
    verifiedFixedClaims,
    unverifiedFixedClaims,
    warnings,
  };
}
