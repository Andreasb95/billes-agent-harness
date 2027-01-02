import { AsyncLocalStorage } from 'node:async_hooks';
import { ChildProcess, execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';

const processAbortStorage = new AsyncLocalStorage<AbortSignal>();

/**
 * Runs an async operation with an active AbortSignal that automatically terminates
 * any child processes spawned via `execLocalCommand` / `execSf` / `execGit`.
 */
export function runWithProcessAbortSignal<T>(signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
  if (!signal) {
    return fn();
  }
  return processAbortStorage.run(signal, fn);
}

export function getActiveProcessAbortSignal(): AbortSignal | undefined {
  return processAbortStorage.getStore();
}

function createAbortError(message = 'Workflow aborted by user.'): Error {
  const err = new Error(message);
  err.name = 'PipelineAbortedError';
  return err;
}

function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill('SIGKILL');
    } catch {}
    return;
  }
  if (process.platform === 'win32') {
    try {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch {}
  }
  try {
    child.kill('SIGKILL');
  } catch {}
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Converts a Zod v4 schema into a plain JSON Schema object safely,
 * even when refinements (.superRefine) are attached.
 */
export function toSchemaJson(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { unrepresentable: 'any' }) as Record<string, unknown>;
  if ('$schema' in json) {
    const { $schema: _ignored, ...rest } = json;
    return rest;
  }
  return json;
}

function stripPromptSchemaNoise(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(stripPromptSchemaNoise);
  }
  if (!node || typeof node !== 'object') {
    return node;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === '$schema' || k === 'additionalProperties') continue;
    out[k] = stripPromptSchemaNoise(v);
  }
  return out;
}

/**
 * Produces a compact JSON schema string for LLM prompts by stripping `$schema`
 * and `additionalProperties` metadata recursively.
 */
export function toCompactPromptSchemaJson(schema: z.ZodType): string {
  return JSON.stringify(stripPromptSchemaNoise(toSchemaJson(schema)));
}

/**
 * Escapes a single argument for safe invocation under Windows cmd.exe when launching .cmd/.bat shims.
 */
function escapeWindowsCmdArg(arg: string): string {
  if (/[\r\n\0]/.test(arg)) {
    throw new Error('Command argument contains forbidden control characters.');
  }
  const escaped = arg
    .replace(/"/g, '\\"')
    .replace(/%/g, '%%')
    .replace(/!/g, '^!');
  return `"${escaped}"`;
}

let cachedPathEnv: string | undefined;
const windowsCmdCache = new Map<string, { kind: 'direct' | 'cmd'; path: string }>();

async function resolveWindowsCommand(command: string): Promise<{ kind: 'direct' | 'cmd'; path: string }> {
  if (path.isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    const lower = command.toLowerCase();
    return { kind: lower.endsWith('.cmd') || lower.endsWith('.bat') ? 'cmd' : 'direct', path: command };
  }

  const lower = command.toLowerCase();
  if (lower.endsWith('.exe')) {
    return { kind: 'direct', path: command };
  }
  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
    return { kind: 'cmd', path: command };
  }

  const currentPathEnv = process.env.PATH;
  if (currentPathEnv !== cachedPathEnv) {
    windowsCmdCache.clear();
    cachedPathEnv = currentPathEnv;
  }

  const cached = windowsCmdCache.get(lower);
  if (cached) {
    return cached;
  }

  const pathEntries = (currentPathEnv ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    const exeCandidate = path.join(dir, `${command}.exe`);
    try {
      await fs.access(exeCandidate);
      const resolved = { kind: 'direct' as const, path: exeCandidate };
      windowsCmdCache.set(lower, resolved);
      return resolved;
    } catch {}

    for (const ext of ['.cmd', '.bat']) {
      const shimCandidate = path.join(dir, `${command}${ext}`);
      try {
        await fs.access(shimCandidate);
        const resolved = { kind: 'cmd' as const, path: shimCandidate };
        windowsCmdCache.set(lower, resolved);
        return resolved;
      } catch {}
    }
  }

  return { kind: 'direct', path: command };
}

export interface ExecLocalOptions {
  signal?: AbortSignal;
  ignoreActiveAbortSignal?: boolean;
}

function execFileWithAbort(
  file: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeout: number;
    maxBuffer: number;
    windowsVerbatimArguments?: boolean;
  },
  signal?: AbortSignal
): Promise<{ stdout: string; stderr: string }> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const child = execFile(file, args, options, (err, stdout, stderr) => {
      if (settled) return;
      settled = true;
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
      if (signal?.aborted) {
        reject(createAbortError());
        return;
      }
      if (err) {
        const execErr = err as Error & { stdout?: string; stderr?: string };
        execErr.stdout = stdout ?? execErr.stdout ?? '';
        execErr.stderr = stderr ?? execErr.stderr ?? '';
        reject(execErr);
        return;
      }
      resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
    });

    const onAbort = () => {
      if (settled) return;
      settled = true;
      killProcessTree(child);
      reject(createAbortError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export async function execLocalCommand(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs = 120_000,
  extraEnv?: Record<string, string | undefined>,
  execOptions?: ExecLocalOptions
): Promise<CommandResult> {
  const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;
  const signal = execOptions?.ignoreActiveAbortSignal
    ? execOptions.signal
    : execOptions?.signal ?? getActiveProcessAbortSignal();

  if (signal?.aborted) {
    throw createAbortError();
  }

  try {
    if (process.platform === 'win32') {
      const resolved = await resolveWindowsCommand(command);
      if (resolved.kind === 'cmd') {
        const comSpec = process.env.ComSpec || 'cmd.exe';
        const cmdLine = [escapeWindowsCmdArg(resolved.path), ...args.map(escapeWindowsCmdArg)].join(' ');
        const { stdout, stderr } = await execFileWithAbort(
          comSpec,
          ['/d', '/s', '/c', `"${cmdLine}"`],
          {
            cwd,
            env,
            timeout: timeoutMs,
            maxBuffer: 10 * 1024 * 1024,
            windowsVerbatimArguments: true,
          },
          signal
        );
        return { stdout, stderr, exitCode: 0 };
      }

      const { stdout, stderr } = await execFileWithAbort(
        resolved.path,
        args,
        {
          cwd,
          env,
          timeout: timeoutMs,
          maxBuffer: 10 * 1024 * 1024,
        },
        signal
      );
      return { stdout, stderr, exitCode: 0 };
    }

    const { stdout, stderr } = await execFileWithAbort(
      command,
      args,
      {
        cwd,
        env,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      },
      signal
    );
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    if (signal?.aborted || (err instanceof Error && err.name === 'PipelineAbortedError')) {
      throw err instanceof Error && err.name === 'PipelineAbortedError' ? err : createAbortError();
    }
    const execErr = err as {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      message?: string;
    };
    return {
      stdout: execErr.stdout ?? '',
      stderr: execErr.stderr ?? execErr.message ?? 'Command execution failed',
      exitCode: typeof execErr.code === 'number' ? execErr.code : 1,
    };
  }
}

export async function execGit(args: string[], cwd: string, timeoutMs = 60_000): Promise<CommandResult> {
  return execLocalCommand('git', args, cwd, timeoutMs);
}

const SF_FAST_ENV: Record<string, string> = {
  SF_DISABLE_AUTOUPDATE: 'true',
  SFDX_DISABLE_AUTOUPDATE: 'true',
  SF_SKIP_NEW_VERSION_CHECK: 'true',
  SF_DISABLE_TELEMETRY: 'true',
  SFDX_DISABLE_TELEMETRY: 'true',
  SF_NO_COLOR: 'true',
};

export async function execSf(args: string[], cwd: string, timeoutMs = 180_000): Promise<CommandResult> {
  return execLocalCommand('sf', args, cwd, timeoutMs, SF_FAST_ENV);
}

export interface ExecSfDeployOptions {
  waitMinutes?: number;
  timeoutMs?: number;
  targetOrg?: string;
}

/**
 * Executes an `sf project deploy` command with `--wait` and cancels the remote
 * deploy job if the local process times out or fails with a timeout.
 */
export async function execSfDeploy(
  args: string[],
  cwd: string,
  options?: ExecSfDeployOptions
): Promise<CommandResult> {
  const waitMinutes = options?.waitMinutes ?? 30;
  const timeoutMs = options?.timeoutMs ?? waitMinutes * 60_000 + 60_000;
  const fullArgs = args.includes('--wait') ? [...args] : [...args, '--wait', String(waitMinutes)];

  let res: CommandResult;
  try {
    res = await execSf(fullArgs, cwd, timeoutMs);
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'PipelineAbortedError' && options?.targetOrg) {
      void execLocalCommand(
        'sf',
        ['project', 'deploy', 'cancel', '--use-most-recent', '--target-org', options.targetOrg, '--json'],
        cwd,
        10_000,
        SF_FAST_ENV,
        { ignoreActiveAbortSignal: true }
      ).catch(() => {});
    }
    throw err;
  }
  const combined = `${res.stdout}\n${res.stderr}`;
  const timedOut =
    res.exitCode !== 0 &&
    (/timed?\s*out/i.test(combined) || /ETIMEDOUT/i.test(combined) || /SIGTERM/i.test(combined));

  if (timedOut && options?.targetOrg) {
    const idMatch = combined.match(/\b(0Af[a-zA-Z0-9]{12,15})\b/);
    const cancelArgs = idMatch
      ? ['project', 'deploy', 'cancel', '--job-id', idMatch[1], '--target-org', options.targetOrg, '--json']
      : ['project', 'deploy', 'cancel', '--use-most-recent', '--target-org', options.targetOrg, '--json'];
    await execSf(cancelArgs, cwd, 30_000).catch(() => {});
  }

  return res;
}

export async function execGh(args: string[], cwd: string, timeoutMs = 60_000): Promise<CommandResult> {
  return execLocalCommand('gh', args, cwd, timeoutMs);
}
