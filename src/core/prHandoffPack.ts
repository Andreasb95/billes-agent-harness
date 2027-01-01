import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { ArchitectBrief } from '../config/schemas/architectBrief';
import {
  buildPackageXmlFromFiles,
  buildPackageXmlFromSpecs,
  inferMetadataComponentSpec,
  loadSfdxProjectInfo,
} from '../utils/sfdxProject';
import { getSpecsDir, type SpecSession } from './specStore';

export interface PostDeployChecklistItem {
  category:
    | 'PermissionSet'
    | 'CustomMetadata'
    | 'Flow'
    | 'Destructive'
    | 'ValidationOrTrigger'
    | 'NamedOrExternalCredential'
    | 'CustomField'
    | 'Agentforce'
    | 'ConnectedOrExternalClientApp';
  filePath: string;
  actionRequired: string;
}

export interface HandoffManifestArtifacts {
  packageXmlPath?: string;
  destructiveChangesPostPath?: string;
  deletedComponentCount: number;
}

export interface PrHandoffPack {
  markdown: string;
  postDeployFlags: PostDeployChecklistItem[];
  manifestArtifacts?: HandoffManifestArtifacts;
}

export function getHandoffManifestDir(workspaceRoot: string, specId: string): string {
  const safeId = specId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(getSpecsDir(workspaceRoot), 'handoffs', safeId);
}

/**
 * Auto-generates `package.xml` and `destructiveChangesPost.xml` artifacts for PR handoff and Deploy Manager.
 */
export async function writeHandoffManifestArtifacts(
  workspaceRoot: string,
  specId: string,
  options: {
    changedFiles: string[];
    deletedFiles?: string[];
    apiVersion?: string;
  }
): Promise<HandoffManifestArtifacts> {
  const resolvedApiVersion =
    options.apiVersion ?? (await loadSfdxProjectInfo(workspaceRoot).catch(() => ({ sourceApiVersion: '62.0' }))).sourceApiVersion;

  const sfChangedFiles = options.changedFiles
    .map((f) => f.replace(/\\/g, '/').replace(/^\/+/, '').trim())
    .filter((norm) => {
      if (!norm) return false;
      if (/\.(cls|trigger|resource|page|component)-meta\.xml$/i.test(norm)) {
        return false;
      }
      return Boolean(inferMetadataComponentSpec(norm));
    });

  const packageXml =
    sfChangedFiles.length > 0 ? buildPackageXmlFromFiles(sfChangedFiles, resolvedApiVersion) : undefined;

  const deletedSpecs = new Set<string>();
  for (const raw of options.deletedFiles ?? []) {
    const norm = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!norm || /\.(cls|trigger|resource|page|component)-meta\.xml$/i.test(norm)) {
      continue;
    }
    const spec = inferMetadataComponentSpec(norm);
    if (spec) {
      deletedSpecs.add(spec);
    }
  }

  const destructiveXml =
    deletedSpecs.size > 0
      ? buildPackageXmlFromSpecs(Array.from(deletedSpecs), resolvedApiVersion, { omitVersion: true })
      : undefined;

  if (!packageXml && !destructiveXml) {
    return { deletedComponentCount: 0 };
  }

  const manifestDir = getHandoffManifestDir(workspaceRoot, specId);
  await fs.mkdir(manifestDir, { recursive: true });

  let packageXmlPath: string | undefined;
  if (packageXml) {
    packageXmlPath = path.join(manifestDir, 'package.xml');
    await fs.writeFile(packageXmlPath, packageXml, 'utf-8');
  }

  let destructiveChangesPostPath: string | undefined;
  if (destructiveXml) {
    destructiveChangesPostPath = path.join(manifestDir, 'destructiveChangesPost.xml');
    await fs.writeFile(destructiveChangesPostPath, destructiveXml, 'utf-8');
  }

  return {
    ...(packageXmlPath ? { packageXmlPath } : {}),
    ...(destructiveChangesPostPath ? { destructiveChangesPostPath } : {}),
    deletedComponentCount: deletedSpecs.size,
  };
}

/**
 * Automatically detects metadata changes that require manual pre/post-deploy actions
 * in Salesforce (Permission Set assignments, Custom Metadata records, Flow activation, destructiveChanges.xml).
 */
export function detectPostDeployFlags(modifiedFiles: string[], deletedFiles: string[] = []): PostDeployChecklistItem[] {
  const flags: PostDeployChecklistItem[] = [];

  for (const raw of modifiedFiles) {
    const f = raw.replace(/\\/g, '/');
    if (f.endsWith('.permissionset-meta.xml')) {
      flags.push({
        category: 'PermissionSet',
        filePath: f,
        actionRequired: 'Post-deploy: Assign Permission Set to target users/integration profiles in Salesforce.',
      });
    } else if (f.endsWith('.md-meta.xml')) {
      flags.push({
        category: 'CustomMetadata',
        filePath: f,
        actionRequired: 'Post-deploy: Verify Custom Metadata Type record values in target environment.',
      });
    } else if (f.endsWith('.flow-meta.xml')) {
      flags.push({
        category: 'Flow',
        filePath: f,
        actionRequired: 'Post-deploy: Verify Flow version is Active in target org.',
      });
    } else if (f.endsWith('.trigger') || f.endsWith('.validationRule-meta.xml')) {
      flags.push({
        category: 'ValidationOrTrigger',
        filePath: f,
        actionRequired: 'Pre/Post-deploy: Confirm trigger/validation rule active status and regression tests.',
      });
    } else if (f.endsWith('.namedCredential-meta.xml') || f.endsWith('.externalCredential-meta.xml')) {
      flags.push({
        category: 'NamedOrExternalCredential',
        filePath: f,
        actionRequired: 'Post-deploy: Configure Named/External Credential secrets, auth provider, or OAuth consent in target org.',
      });
    } else if (f.endsWith('.field-meta.xml')) {
      flags.push({
        category: 'CustomField',
        filePath: f,
        actionRequired: 'Post-deploy: Verify Field-Level Security (FLS) / Permission Sets and Page Layouts for field.',
      });
    } else if (
      f.endsWith('.genAiPlanner-meta.xml') ||
      f.endsWith('.genAiPlannerBundle') ||
      f.endsWith('.genAiPlugin-meta.xml') ||
      f.endsWith('.genAiFunction-meta.xml') ||
      f.endsWith('.genAiPromptTemplate-meta.xml')
    ) {
      flags.push({
        category: 'Agentforce',
        filePath: f,
        actionRequired: 'Post-deploy: Activate Agentforce Planner/Topic/Action and publish Prompt Templates in target org.',
      });
    } else if (f.endsWith('.connectedApp-meta.xml') || f.endsWith('.eca-meta.xml')) {
      flags.push({
        category: 'ConnectedOrExternalClientApp',
        filePath: f,
        actionRequired: 'Post-deploy: Verify Connected App / External Client App OAuth policies and permitted users.',
      });
    }
  }

  for (const del of deletedFiles) {
    flags.push({
      category: 'Destructive',
      filePath: del,
      actionRequired: 'Destructive: Add component to destructiveChanges.xml / Copado Destructive Changes.',
    });
  }

  return flags;
}

/**
 * Generates an enterprise PR / Copado-ready Handoff & Review Pack combining:
 * - ArchitectBrief summary & Acceptance Criteria checklist (checked by Tester)
 * - 0Af Validation ID & per-class test coverage
 * - Org Drift SHA-256 report
 * - Reviewer Quality Tool Scorecard (SonarQube, PMD, ESLint, Code Analyzer)
 * - Pre/Post-deploy & Destructive flags
 */
export function buildPrHandoffPack(
  session: SpecSession,
  brief: ArchitectBrief,
  modifiedFiles: string[],
  deletedFiles: string[] = [],
  manifestArtifacts?: HandoffManifestArtifacts
): PrHandoffPack {
  const coverageEntries = (session.testerReports ?? []).flatMap((r) => r.acceptanceCriteriaCoverage ?? []);
  const acChecklist = brief.acceptanceCriteria.map((ac) => {
    const lowerAc = ac.toLowerCase();
    const matched = coverageEntries.find(
      (entry) =>
        entry.status === 'covered' &&
        (lowerAc.includes(entry.criterion.toLowerCase()) ||
          entry.criterion.toLowerCase().includes(lowerAc.slice(0, 24)))
    );
    const mark = matched ? 'x' : ' ';
    const testNote = matched && matched.coveredByTests.length > 0 ? ` *(verified by \`${matched.coveredByTests.join(', ')}\`)*` : '';
    return `- [${mark}] ${ac}${testNote}`;
  });

  const validationSection = session.validatedDeployJob
    ? [
        `- **0Af Validation Job ID:** \`${session.validatedDeployJob.jobId}\``,
        `- **Validated Org:** \`${session.validatedDeployJob.targetOrg}\``,
        `- **Validated At:** ${session.validatedDeployJob.validatedAt}`,
        `- **Content Hash:** \`${session.validatedDeployJob.filesHash}\``,
      ]
    : ['- **0Af Validation Job ID:** *Not yet validated against an org*'];

  const testerSummaryLines = (session.testerReports ?? []).map(
    (r) => `- **${r.packageId}** (${r.passed ? 'PASSED' : 'FAILED'}): ${r.testsSummary}`
  );

  const quarantinedLines = (session.quarantinedFailures ?? []).map(
    (q) =>
      `- **[${q.category ?? 'unit_test'}]** **\`${q.identifier ?? q.testName}\`** (\`${q.reason}\`): ${q.message} — *Evidence: ${q.evidence}*`
  );

  const driftLines =
    session.driftedFiles && session.driftedFiles.length > 0
      ? session.driftedFiles.map((f) => `- \`${f}\` *(SHA-256 differed in shared sandbox vs Git base; synced before coding)*`)
      : ['- No org drift detected before development started.'];

  const qualityLines =
    session.qualityResults && session.qualityResults.length > 0
      ? session.qualityResults.map(
          (q) => `- **${q.name}** (\`${q.preset}\`): \`${q.status.toUpperCase()}\` — ${q.summary}`
        )
      : ['- No external static quality tools configured/run.'];

  const reviewStatusLine = session.reviewOverride
    ? `- **Reviewer:** Overridden by Human — ${session.reviewOverride.reason} (${session.reviewOverride.overriddenIssuesCount} issue(s) at ${session.reviewOverride.overriddenAt})`
    : `- **Reviewer:** ${session.reviewVerdict?.approved ? 'Approved' : 'Pending / Not Approved'}`;

  const postDeployFlags = detectPostDeployFlags(modifiedFiles, deletedFiles);
  const flagLines =
    postDeployFlags.length > 0
      ? postDeployFlags.map((fl) => `- **[${fl.category}]** \`${fl.filePath}\` — ${fl.actionRequired}`)
      : ['- None (standard Apex/LWC/metadata deploy only).'];

  const manifestLines: string[] = [];
  if (manifestArtifacts?.packageXmlPath) {
    manifestLines.push(`- **\`package.xml\`:** \`${manifestArtifacts.packageXmlPath}\``);
  }
  if (manifestArtifacts?.destructiveChangesPostPath) {
    manifestLines.push(
      `- **\`destructiveChangesPost.xml\` (${manifestArtifacts.deletedComponentCount} component(s)):** \`${manifestArtifacts.destructiveChangesPostPath}\``
    );
  }

  const markdown = [
    `## ${brief.featureTitle}`,
    '',
    brief.businessSummary,
    '',
    `**User Story:** ${brief.userStory}`,
    '',
    '### Acceptance Criteria Checklist',
    ...acChecklist,
    '',
    '### Salesforce Validation & Test Coverage',
    ...validationSection,
    ...(testerSummaryLines.length > 0 ? ['', '**Tester Package Reports:**', ...testerSummaryLines] : []),
    ...(quarantinedLines.length > 0
      ? ['', '### Quarantined Pre-Existing / Unrelated Validation Failures', ...quarantinedLines]
      : []),
    '',
    '### Org Drift Report (Pre-Dev SHA-256 Check)',
    ...driftLines,
    '',
    '### Reviewer & Quality Tool Scorecard',
    reviewStatusLine,
    ...qualityLines,
    '',
    '### Destructive / Pre- & Post-Deploy Flags',
    ...flagLines,
    ...(manifestLines.length > 0 ? ['', '### Deployment Manifests', ...manifestLines] : []),
    '',
    '### Changed Files',
    ...(modifiedFiles.length > 0 ? modifiedFiles.map((f) => `- \`${f}\``) : ['- See branch diff']),
  ].join('\n');

  return {
    markdown,
    postDeployFlags,
    ...(manifestArtifacts ? { manifestArtifacts } : {}),
  };
}

/**
 * Ensures PR body fits comfortably inside GitHub/GitLab API limits (65,536 chars on GitHub)
 * while preserving the full detailed report in `.harness/handoffs/<specId>.md`.
 */
export function formatPrBodyWithinLimit(
  markdown: string,
  handoffPath?: string,
  maxChars = 58_000
): string {
  if (markdown.length <= maxChars) {
    return markdown;
  }
  const suffix = `\n\n> *PR description truncated at ${maxChars} chars to satisfy platform limits.${handoffPath ? ` Full handoff pack saved at \`${handoffPath}\`.` : ''}*\n`;
  const budget = Math.max(1000, maxChars - suffix.length);
  return `${markdown.slice(0, budget)}${suffix}`;
}

/**
 * Persists the generated PR / Copado handoff pack to `.harness/handoffs/<specId>.md`.
 */
export async function savePrHandoffPack(
  workspaceRoot: string,
  specId: string,
  pack: PrHandoffPack
): Promise<string> {
  const dir = path.join(getSpecsDir(workspaceRoot), 'handoffs');
  await fs.mkdir(dir, { recursive: true });
  const safeId = specId.replace(/[^a-zA-Z0-9._-]/g, '_');
  const outPath = path.join(dir, `${safeId}.md`);
  await fs.writeFile(outPath, pack.markdown, 'utf-8');
  return outPath;
}
