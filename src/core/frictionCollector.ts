import * as crypto from 'node:crypto';
import {
  ApprovalOptions,
  IdeHostAdapter,
  PromptInputOptions,
  ReviewGateResult,
  ToolActivityUpdate,
} from './hostAdapter';
import {
  FlowType,
  FrictionMoment,
  FrictionMomentKind,
  RunFrictionReport,
} from './improvementStore';
import { SpecSession } from './specStore';

function makeMomentId(): string {
  return `fm-${crypto.randomBytes(4).toString('hex')}`;
}

function truncate(text: string, maxLen = 600): string {
  const clean = text.trim();
  if (clean.length <= maxLen) {
    return clean;
  }
  return `${clean.slice(0, maxLen - 3)}...`;
}

export interface LiveFrictionTracker {
  wrapAdapter(adapter: IdeHostAdapter): IdeHostAdapter;
  recordToolActivity(activity: ToolActivityUpdate): void;
  getMoments(): FrictionMoment[];
}

/**
 * Tracks friction signals in real time during a pipeline run without altering
 * any control flow or blocking the run.
 */
export function createLiveFrictionTracker(): LiveFrictionTracker {
  const moments: FrictionMoment[] = [];
  let currentStage = 'unknown';

  const pushMoment = (
    kind: FrictionMomentKind,
    summary: string,
    evidence: string,
    role?: string,
    stageOverride?: string
  ) => {
    moments.push({
      id: makeMomentId(),
      stage: stageOverride ?? currentStage,
      ...(role ? { role } : {}),
      kind,
      summary: truncate(summary, 200),
      evidence: truncate(evidence, 800),
      timestamp: new Date().toISOString(),
    });
  };

  const recordToolActivity = (activity: ToolActivityUpdate) => {
    if (activity.status === 'error') {
      pushMoment(
        'tool-error',
        `Tool "${activity.toolName}" fejl under ${activity.role}`,
        activity.summary || `${activity.toolName} failed`,
        activity.role
      );
    }
  };

  const wrapAdapter = (adapter: IdeHostAdapter): IdeHostAdapter => {
    const overrides: Partial<IdeHostAdapter> = {
      reportProgress: (status: string) => {
        adapter.reportProgress(status);
        if (
          /retry|attempt\s+[2-9]|oscillation|blocker|failed to produce valid json/i.test(status)
        ) {
          pushMoment('retry', status, status);
        }
      },
      onSpecUpdated: (spec: unknown) => {
        adapter.onSpecUpdated?.(spec);
        const s = spec as { currentStage?: string } | undefined;
        if (s?.currentStage) {
          currentStage = s.currentStage;
        }
      },
      onToolActivity: (activity: ToolActivityUpdate) => {
        adapter.onToolActivity?.(activity);
        recordToolActivity(activity);
      },
      promptInput: async (title: string, prompt: string, options?: PromptInputOptions): Promise<string> => {
        const answer = await adapter.promptInput(title, prompt, options);
        if (answer && answer.trim()) {
          pushMoment(
            'user-clarification',
            `User clarification at "${title}"`,
            `Question: ${prompt}\nAnswer: ${answer}`
          );
        }
        return answer;
      },
      requestApproval: async (
        title: string,
        description: string,
        options?: ApprovalOptions
      ): Promise<boolean> => {
        const approved = await adapter.requestApproval(title, description, options);
        if (!approved) {
          pushMoment(
            'review-feedback',
            `User rejected approval: "${title}"`,
            description
          );
        }
        return approved;
      },
      requestReviewGate: adapter.requestReviewGate
        ? async (
            title: string,
            description: string,
            options?: ApprovalOptions
          ): Promise<ReviewGateResult> => {
            const result = await adapter.requestReviewGate!(title, description, options);
            if (result.action === 'revise') {
              pushMoment(
                'review-feedback',
                `User requested revision at "${title}"`,
                result.feedback ? `Feedback: ${result.feedback}` : description
              );
            } else if (result.action === 'cancel') {
              pushMoment('review-feedback', `User cancelled at "${title}"`, description);
            }
            return result;
          }
        : undefined,
    };

    return new Proxy(adapter, {
      get(target, prop) {
        if (prop in overrides) {
          return overrides[prop as keyof IdeHostAdapter];
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };

  return {
    wrapAdapter,
    recordToolActivity,
    getMoments: () => [...moments],
  };
}

/**
 * Extracts structured friction moments from a persisted SpecSession and merges
 * them with any live moments captured during execution.
 */
export function collectFrictionFromSession(
  session: SpecSession,
  liveMoments: FrictionMoment[] = [],
  flowType: FlowType = 'SDD'
): RunFrictionReport {
  const moments: FrictionMoment[] = [...liveMoments];
  const now = new Date().toISOString();

  const add = (
    kind: FrictionMomentKind,
    stage: string,
    summary: string,
    evidence: string,
    role?: string
  ) => {
    // Avoid obvious duplicates when live moments already captured the exact summary
    const normSummary = summary.trim().toLowerCase();
    if (moments.some((m) => m.summary.trim().toLowerCase() === normSummary)) {
      return;
    }
    moments.push({
      id: makeMomentId(),
      stage,
      ...(role ? { role } : {}),
      kind,
      summary: truncate(summary, 200),
      evidence: truncate(evidence, 800),
      timestamp: session.updatedAt || now,
    });
  };

  if (session.lastError) {
    add(
      'run-failure',
      session.currentStage,
      `Run fejlede i stage "${session.currentStage}"`,
      session.lastError
    );
  }

  if (session.reviewOverride) {
    add(
      'override',
      'review',
      `Review-fund tilsidesat manuelt (${session.reviewOverride.overriddenIssuesCount} issues)`,
      session.reviewOverride.reason,
      'reviewer'
    );
  }

  if (session.reviewVerdict) {
    const blocking = session.reviewVerdict.issues.filter(
      (i) => i.severity === 'critical' || i.severity === 'major'
    );
    if (!session.reviewVerdict.approved || blocking.length > 0) {
      const details = blocking
        .slice(0, 5)
        .map((i) => `[${i.severity}] ${i.filePath}: ${i.description} -> ${i.recommendation}`)
        .join('\n');
      add(
        'review-feedback',
        'review',
        `Critical Reviewer fandt ${blocking.length} blokerende issue(s)`,
        details || session.reviewVerdict.summary,
        'reviewer'
      );
    }
  }

  if (session.developerHandovers) {
    for (const handover of session.developerHandovers) {
      if (handover.status !== 'completed' || handover.blockers.length > 0) {
        const blockerText = handover.blockers
          .map((b) => `[${b.category}] ${b.question}`)
          .join('\n');
        add(
          'blocker',
          'development-and-test',
          `Developer (${handover.packageId}) rapporterede ${handover.blockers.length} blocker(s) / status=${handover.status}`,
          blockerText || handover.summary,
          'developer'
        );
      }
    }
  }

  if (session.testerReports) {
    for (const report of session.testerReports) {
      if (!report.passed || report.defectsForDeveloper.length > 0) {
        const defects = report.defectsForDeveloper
          .slice(0, 5)
          .map((d) => `${d.filePath}${d.testName ? `#${d.testName}` : ''}: ${d.reason}`)
          .join('\n');
        add(
          'retry',
          'development-and-test',
          `Tester (${report.packageId}) fandt ${report.defectsForDeveloper.length} defekt(er)`,
          defects || report.testsSummary,
          'tester'
        );
      }
    }
  }

  if (session.qualityResults) {
    for (const q of session.qualityResults) {
      if (q.status === 'findings' || q.status === 'error') {
        add(
          'tool-error',
          'review',
          `Quality tool "${q.name}" rapporterede ${q.status}`,
          q.details ? `${q.summary}\n${q.details}` : q.summary,
          'reviewer'
        );
      }
    }
  }

  // Fallback scan of transcript for oscillation-breaker or clarification signals
  if (session.transcript) {
    const lines = session.transcript.split('\n');
    for (const line of lines) {
      if (/Repeated Failure Detected|oscillation-breaker/i.test(line)) {
        add(
          'retry',
          'development-and-test',
          'Gentagen fejl detekteret (oscillation-breaker aktiveret)',
          line
        );
      } else if (/PR Feedback|Review Override|Blocker/i.test(line) && line.startsWith('>')) {
        add('review-feedback', session.currentStage, 'Transcript-signal om feedback/blocker', line);
      }
    }
  }

  return {
    runId: session.id,
    flowType,
    runStatus: session.status,
    featureTitle: session.featureTitle,
    collectedAt: now,
    moments,
  };
}
