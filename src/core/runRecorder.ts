import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ChatMessage, CompletionMeta, IdeHostAdapter, ToolDefinition } from './hostAdapter';
import type { RoutingDecision } from './modelRouter';
import { getSpecsDir } from './specStore';

export interface RecordedFileWrite {
  filePath: string;
  content: string;
}

export interface RecordedFileEdit {
  filePath: string;
  target?: string;
  replacement?: string;
  edits?: Array<{ target: string; replacement: string }>;
}

export interface RecordedCompletion {
  index: number;
  role: string;
  packageId?: string;
  tier: 'fast' | 'standard' | 'reasoning';
  response: string;
  routingDecision?: RoutingDecision;
  writes: RecordedFileWrite[];
  edits?: RecordedFileEdit[];
}

export interface RunRecording {
  version: 1;
  recordedAt: string;
  featureRequest: string;
  completions: RecordedCompletion[];
}

/**
 * Wraps an IdeHostAdapter so every `generateCompletion` response and any
 * `write_project_file` calls executed during it are recorded to `.harness/recordings/`.
 */
export function createRunRecorder(
  adapter: IdeHostAdapter,
  featureRequest: string,
  recordingsDir = path.join(getSpecsDir(adapter.workspaceRoot), 'recordings')
): { adapter: IdeHostAdapter; save: () => Promise<string>; getRecording: () => RunRecording } {
  const completions: RecordedCompletion[] = [];
  const startedAt = new Date().toISOString();

  const wrappedAdapter: IdeHostAdapter = Object.assign(
    Object.create(Object.getPrototypeOf(adapter)),
    adapter,
    {
      generateCompletion: async (
      messages: ChatMessage[],
      tools: ToolDefinition[],
      tier: 'fast' | 'standard' | 'reasoning',
      meta?: CompletionMeta
    ): Promise<string> => {
      const writes: RecordedFileWrite[] = [];
      const edits: RecordedFileEdit[] = [];
      const instrumentedTools = tools.map((t) => {
        if (t.name === 'write_project_file') {
          return {
            ...t,
            execute: async (args: unknown) => {
              const res = await t.execute(args);
              const parsed = args as { filePath?: string; content?: string } | undefined;
              if (parsed?.filePath && typeof parsed.content === 'string') {
                writes.push({ filePath: parsed.filePath, content: parsed.content });
              }
              return res;
            },
          };
        }
        if (t.name === 'edit_project_file' || t.name === 'fast_apply_file') {
          return {
            ...t,
            execute: async (args: unknown) => {
              const res = await t.execute(args);
              const parsed = args as RecordedFileEdit | undefined;
              if (parsed?.filePath) {
                edits.push(parsed);
              }
              return res;
            },
          };
        }
        return t;
      });

      const response = await adapter.generateCompletion(messages, instrumentedTools, tier, meta);
      completions.push({
        index: completions.length,
        role: meta?.role ?? 'unknown',
        ...(meta?.packageId ? { packageId: meta.packageId } : {}),
        tier,
        response,
        ...(meta?.routingDecision ? { routingDecision: meta.routingDecision } : {}),
        writes,
        ...(edits.length > 0 ? { edits } : {}),
      });
      return response;
    },
  });

  const getRecording = (): RunRecording => ({
    version: 1,
    recordedAt: startedAt,
    featureRequest,
    completions: [...completions],
  });

  const save = async (): Promise<string> => {
    await fs.mkdir(recordingsDir, { recursive: true });
    const stamp = startedAt.replace(/[:.]/g, '-').slice(0, 19);
    const outPath = path.join(recordingsDir, `run-${stamp}.json`);
    await fs.writeFile(outPath, JSON.stringify(getRecording(), null, 2), 'utf-8');
    return outPath;
  };

  return { adapter: wrappedAdapter, save, getRecording };
}

/**
 * Wraps a base IdeHostAdapter to deterministically replay a previously recorded
 * `RunRecording`, executing its recorded `write_project_file` calls in order.
 */
export function createReplayAdapter(baseAdapter: IdeHostAdapter, recording: RunRecording): IdeHostAdapter {
  let cursor = 0;

  return {
    ...baseAdapter,
    generateCompletion: async (
      _messages: ChatMessage[],
      tools: ToolDefinition[],
      _tier: 'fast' | 'standard' | 'reasoning',
      meta?: CompletionMeta
    ): Promise<string> => {
      if (cursor >= recording.completions.length) {
        throw new Error(
          `Replay exhausted after ${recording.completions.length} completion(s) (requested role=${meta?.role ?? 'unknown'}).`
        );
      }

      const entry = recording.completions[cursor++];
      const writeTool = tools.find((t) => t.name === 'write_project_file');
      if (writeTool && entry.writes.length > 0) {
        for (const w of entry.writes) {
          await writeTool.execute({ filePath: w.filePath, content: w.content });
        }
      }
      const editTool = tools.find((t) => t.name === 'edit_project_file');
      if (editTool && entry.edits && entry.edits.length > 0) {
        for (const ed of entry.edits) {
          await editTool.execute(ed);
        }
      }

      return entry.response;
    },
  };
}
