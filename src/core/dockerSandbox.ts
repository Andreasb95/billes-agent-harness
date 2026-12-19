import * as path from 'node:path';
import {
  CopilotSandboxConfig,
  DEFAULT_DOCKER_SANDBOX_CONFIG,
  DockerSandboxConfig,
} from '../config/schemas/qualityConfig';
import { CommandResult, execLocalCommand } from '../utils/processRunner';

export interface DockerAvailabilityResult {
  available: boolean;
  version?: string;
  error?: string;
}

/**
 * Builds deterministic `docker run` CLI arguments for running an agent command
 * inside an isolated container with the workspace mounted.
 */
export function buildDockerRunArgs(
  dockerCfg: DockerSandboxConfig,
  workspaceRoot: string,
  command: string,
  args: string[]
): string[] {
  const resolvedRoot = path.resolve(workspaceRoot);
  const workdir = dockerCfg.workdir || '/workspace';
  const mountMode = dockerCfg.mountMode === 'ro' ? 'ro' : 'rw';

  const dockerArgs: string[] = ['run'];
  if (dockerCfg.autoRemove !== false) {
    dockerArgs.push('--rm');
  }
  dockerArgs.push('--network', dockerCfg.networkMode || 'none');
  if (dockerCfg.memoryLimit) {
    dockerArgs.push('--memory', dockerCfg.memoryLimit);
  }
  if (dockerCfg.cpuLimit) {
    dockerArgs.push('--cpus', dockerCfg.cpuLimit);
  }
  dockerArgs.push('-w', workdir);
  dockerArgs.push('-v', `${resolvedRoot}:${workdir}:${mountMode}`);

  if (Array.isArray(dockerCfg.extraArgs)) {
    for (const extra of dockerCfg.extraArgs) {
      if (extra && extra.trim()) {
        dockerArgs.push(extra.trim());
      }
    }
  }

  dockerArgs.push(dockerCfg.image || 'node:20-bookworm-slim', command, ...args);
  return dockerArgs;
}

/**
 * Checks whether the `docker` CLI and daemon are available on the host machine.
 */
export async function checkDockerAvailability(timeoutMs = 5000): Promise<DockerAvailabilityResult> {
  const res = await execLocalCommand('docker', ['info', '--format', '{{.ServerVersion}}'], process.cwd(), timeoutMs);
  if (res.exitCode === 0) {
    const version = res.stdout.trim();
    return { available: true, version: version || 'unknown' };
  }
  const errMsg = (res.stderr || res.stdout || 'Docker daemon not reachable').trim();
  return { available: false, error: errMsg };
}

/**
 * Executes a command inside a Docker container configured by `DockerSandboxConfig`.
 */
export async function execInDockerSandbox(
  dockerCfg: DockerSandboxConfig,
  workspaceRoot: string,
  command: string,
  args: string[],
  timeoutMs = 120_000
): Promise<CommandResult> {
  const dockerArgs = buildDockerRunArgs(dockerCfg, workspaceRoot, command, args);
  return execLocalCommand('docker', dockerArgs, workspaceRoot, timeoutMs);
}

/**
 * Executes a workspace command inside a Docker sandbox when `sandboxCfg.mode === 'docker'`,
 * otherwise runs directly on the host via `execLocalCommand`.
 */
export async function execCommandWithSandbox(
  sandboxCfg: CopilotSandboxConfig | undefined,
  workspaceRoot: string,
  command: string,
  args: string[],
  timeoutMs = 120_000
): Promise<CommandResult> {
  if (sandboxCfg?.mode === 'docker' && sandboxCfg.enabled !== false) {
    return execInDockerSandbox(
      sandboxCfg.docker ?? DEFAULT_DOCKER_SANDBOX_CONFIG,
      workspaceRoot,
      command,
      args,
      timeoutMs
    );
  }
  return execLocalCommand(command, args, workspaceRoot, timeoutMs);
}
