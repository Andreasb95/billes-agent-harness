import * as path from 'node:path';
import type { CopilotSandboxConfig, WorkspaceCommandsConfig } from '../config/schemas/qualityConfig';
import { execCommandWithSandbox } from '../core/dockerSandbox';
import type { ToolDefinition } from '../core/hostAdapter';

export const DEFAULT_ALLOWED_WORKSPACE_COMMANDS: Record<string, string[] | '*'> = {
  npm: ['test', 'run', 'exec', 'ci', 'ls'],
  npx: ['vitest', 'jest', 'tsc', 'eslint', 'prettier', 'tsx'],
  node: ['--test', '--check', '-v', '--version'],
  pytest: '*',
  python: ['-m'],
  python3: ['-m'],
  go: ['test', 'build', 'vet'],
  cargo: ['test', 'check', 'build', 'clippy'],
  mvn: ['test', 'compile', 'verify'],
  dotnet: ['test', 'build'],
  git: ['status', 'diff', 'log'],
};

const ALLOWED_PYTHON_MODULES = new Set(['pytest', 'unittest', 'mypy', 'ruff']);

const FORBIDDEN_COMMANDS = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'csh',
  'tcsh',
  'cmd',
  'cmd.exe',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
  'curl',
  'wget',
  'nc',
  'netcat',
  'ncat',
  'socat',
  'ssh',
  'scp',
  'sftp',
  'ftp',
  'rm',
  'rmdir',
  'del',
  'erase',
  'format',
  'mkfs',
  'dd',
  'chmod',
  'chown',
  'sudo',
  'su',
  'eval',
  'exec',
]);

const DANGEROUS_ARG_PATTERN = /(?:`|\$\(|;|&&|\|\||\|>|>\s*\/|\bcurl\b|\bwget\b|\bnc\b|\bnetcat\b|\bsocat\b|\brm\s+-rf\b|\bdel\s+\/[sq])/i;

const MAX_OUTPUT_CHARS = 16_000;

export interface WorkspaceCommandValidationResult {
  allowed: boolean;
  reason?: string;
}

export function validateWorkspaceCommand(
  command: string,
  args: string[],
  config?: Partial<WorkspaceCommandsConfig>
): WorkspaceCommandValidationResult {
  const baseCommand = path.basename(command.trim()).toLowerCase();
  if (!baseCommand) {
    return { allowed: false, reason: 'Command must be a non-empty string.' };
  }
  if (command.includes('/') || command.includes('\\')) {
    return { allowed: false, reason: `Absolute or path-qualified command "${command}" is not allowed.` };
  }
  if (DANGEROUS_ARG_PATTERN.test(command)) {
    return { allowed: false, reason: `Command "${command}" contains forbidden shell metacharacters.` };
  }
  if (FORBIDDEN_COMMANDS.has(baseCommand)) {
    return { allowed: false, reason: `Command "${baseCommand}" is blocked for security reasons.` };
  }

  for (const arg of args) {
    if (typeof arg !== 'string') {
      return { allowed: false, reason: 'All command arguments must be strings.' };
    }
    if (arg.includes('\0')) {
      return { allowed: false, reason: 'Null bytes are not allowed in command arguments.' };
    }
    if (DANGEROUS_ARG_PATTERN.test(arg)) {
      return { allowed: false, reason: `Argument "${arg}" contains forbidden shell or network-exfiltration pattern.` };
    }
  }

  // Merge built-in allowlist with optional user overrides from HarnessConfig.
  const customAllowlist = config?.allowedCommands;
  if (Array.isArray(customAllowlist) && customAllowlist.length > 0) {
    const normalizedCustom = new Set(customAllowlist.map((c) => c.trim().toLowerCase()));
    if (!normalizedCustom.has(baseCommand)) {
      return {
        allowed: false,
        reason: `Command "${baseCommand}" is not in configured workspaceCommands.allowedCommands.`,
      };
    }
    return { allowed: true };
  }

  const rule = DEFAULT_ALLOWED_WORKSPACE_COMMANDS[baseCommand];
  if (!rule) {
    return {
      allowed: false,
      reason: `Command "${baseCommand}" is not in the safe dev/test allowlist (${Object.keys(DEFAULT_ALLOWED_WORKSPACE_COMMANDS).join(', ')}).`,
    };
  }

  if (rule === '*') {
    return { allowed: true };
  }

  const firstArg = (args[0] ?? '').trim();
  if (!firstArg || !rule.includes(firstArg)) {
    return {
      allowed: false,
      reason: `Subcommand "${firstArg || '(none)'}" is not allowed for "${baseCommand}". Allowed: ${rule.join(', ')}.`,
    };
  }

  if ((baseCommand === 'python' || baseCommand === 'python3') && firstArg === '-m') {
    const mod = (args[1] ?? '').trim().toLowerCase();
    if (!ALLOWED_PYTHON_MODULES.has(mod)) {
      return {
        allowed: false,
        reason: `Python module "${mod || '(none)'}" is not allowed. Allowed: ${Array.from(ALLOWED_PYTHON_MODULES).join(', ')}.`,
      };
    }
  }

  return { allowed: true };
}

function resolveSafeCwd(workspaceRoot: string, relCwd?: string): string {
  const root = path.resolve(workspaceRoot);
  if (!relCwd || !relCwd.trim()) {
    return root;
  }
  if (path.isAbsolute(relCwd) || relCwd.includes('..')) {
    throw new Error(`cwd must be a workspace-relative path without "..": "${relCwd}"`);
  }
  const resolved = path.resolve(root, relCwd);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`cwd escapes workspace root: "${relCwd}"`);
  }
  return resolved;
}

function truncateOutput(text: string, maxChars: number = MAX_OUTPUT_CHARS): string {
  if (text.length <= maxChars) {
    return text;
  }
  const half = Math.floor(maxChars / 2) - 40;
  return `${text.slice(0, half)}\n\n... [truncated ${text.length - maxChars} chars] ...\n\n${text.slice(-half)}`;
}

/** IDE-provided execution: permission prompt and terminal run (Host API). */
export interface CommandHost {
  requestPermission?(action: string, detail: string): Promise<boolean>;
  run(cwd: string, command: string, args: string[], timeoutMs: number): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export function createWorkspaceCommandTool(
  workspaceRoot: string,
  sandbox?: CopilotSandboxConfig,
  config?: Partial<WorkspaceCommandsConfig>,
  commandHost?: CommandHost
): ToolDefinition {
  const defaultTimeoutMs = config?.timeoutMs ?? 120_000;
  const maxOutputChars = config?.maxOutputChars ?? MAX_OUTPUT_CHARS;

  return {
    name: 'run_workspace_command',
    description:
      'Execute an allowlisted dev/build/test command (e.g. npm test, npm run ..., npx vitest/jest/tsc, node --test, pytest, go test, cargo test, mvn test, dotnet test) inside the configured sandbox. Arbitrary shell commands and network exfiltration tools are blocked.',
    inputSchema: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'Executable name (e.g. npm, npx, node, pytest, go, cargo, mvn, dotnet, git).',
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of command arguments (no shell injection strings).',
        },
        cwd: {
          type: 'string',
          description: 'Optional workspace-relative subdirectory.',
        },
        timeoutMs: {
          type: 'number',
          description: `Optional timeout in milliseconds (default ${defaultTimeoutMs}).`,
        },
      },
      required: ['command'],
    },
    execute: async (rawArgs: unknown) => {
      if (config?.enabled === false) {
        return {
          passed: false,
          exitCode: 1,
          error: 'run_workspace_command is disabled by harness config (workspaceCommands.enabled = false).',
        };
      }
      const input = (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as {
        command?: unknown;
        args?: unknown;
        cwd?: unknown;
        timeoutMs?: unknown;
      };
      const command = typeof input.command === 'string' ? input.command.trim() : '';
      const args = Array.isArray(input.args) ? input.args.map(String) : [];

      const validation = validateWorkspaceCommand(command, args, config);
      if (!validation.allowed) {
        return {
          passed: false,
          exitCode: 1,
          command,
          args,
          error: validation.reason,
        };
      }

      const effectiveCwd = resolveSafeCwd(
        workspaceRoot,
        typeof input.cwd === 'string' ? input.cwd : undefined
      );
      const requestedTimeout =
        typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
          ? Math.max(1000, Math.min(defaultTimeoutMs, Math.floor(input.timeoutMs)))
          : defaultTimeoutMs;

      if (commandHost?.requestPermission) {
        const granted = await commandHost.requestPermission('run_command', [command, ...args].join(' '));
        if (!granted) {
          return { passed: false, exitCode: 1, command, args, error: 'The IDE user denied permission to run this command.' };
        }
      }
      const res = commandHost
        ? await commandHost.run(effectiveCwd, command, args, requestedTimeout)
        : await execCommandWithSandbox(sandbox, effectiveCwd, command, args, requestedTimeout);
      return {
        passed: res.exitCode === 0,
        exitCode: res.exitCode,
        command,
        args,
        stdout: truncateOutput(res.stdout ?? '', maxOutputChars),
        stderr: truncateOutput(res.stderr ?? '', maxOutputChars),
      };
    },
  };
}
