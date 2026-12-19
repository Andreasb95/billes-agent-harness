import { OnePasswordConfig } from '../config/schemas/qualityConfig';
import { execLocalCommand } from './processRunner';

export interface OnePasswordStatus {
  installed: boolean;
  signedIn: boolean;
  account?: string;
  message: string;
}

const OP_REF_REGEX = /^op:\/\/[a-zA-Z0-9._ -]+\/[a-zA-Z0-9._ -]+(\/[a-zA-Z0-9._ -]+)+$/;
const SHORT_REF_REGEX = /^[a-zA-Z0-9._ -]+(\/[a-zA-Z0-9._ -]+)+$/;

export function isValidOnePasswordRef(ref: string): boolean {
  const trimmed = ref.trim();
  return OP_REF_REGEX.test(trimmed) || SHORT_REF_REGEX.test(trimmed);
}

export function normalizeOnePasswordRef(ref: string, defaultVault?: string): { opRef?: string; error?: string } {
  const clean = ref.trim();
  if (OP_REF_REGEX.test(clean)) {
    return { opRef: clean };
  }
  if (SHORT_REF_REGEX.test(clean)) {
    const vault = defaultVault?.trim();
    if (!vault) {
      return {
        error: `Secret reference "${ref}" omits the vault, and no default 1Password vault is configured. Set onePassword.vault or use op://Vault/Item/field.`,
      };
    }
    return { opRef: `op://${vault}/${clean}` };
  }
  return { error: `Invalid 1Password reference "${ref}". Expected op://Vault/Item/field or Item/field.` };
}

/**
 * Checks whether the 1Password CLI (`op`) is installed and signed in.
 */
export async function checkOnePasswordStatus(workspaceRoot: string): Promise<OnePasswordStatus> {
  const versionRes = await execLocalCommand('op', ['--version'], workspaceRoot, 10_000);
  if (versionRes.exitCode !== 0) {
    return {
      installed: false,
      signedIn: false,
      message:
        '1Password CLI ("op") was not found on PATH. Install it (e.g. winget install AgileBits.1Password.CLI or brew install 1password-cli) and enable CLI integration in 1Password Desktop.',
    };
  }

  const whoamiRes = await execLocalCommand('op', ['whoami', '--format', 'json'], workspaceRoot, 10_000);
  if (whoamiRes.exitCode === 0 && whoamiRes.stdout.trim()) {
    try {
      const parsed = JSON.parse(whoamiRes.stdout) as { email?: string; url?: string };
      const account = parsed.email || parsed.url || 'signed-in';
      return {
        installed: true,
        signedIn: true,
        account,
        message: `1Password CLI v${versionRes.stdout.trim()} ready (${account}).`,
      };
    } catch {
      return {
        installed: true,
        signedIn: true,
        message: `1Password CLI v${versionRes.stdout.trim()} ready.`,
      };
    }
  }

  return {
    installed: true,
    signedIn: false,
    message:
      `1Password CLI v${versionRes.stdout.trim()} is installed, but not signed in. Enable "Integrate with 1Password CLI" in 1Password Desktop Settings → Developer, or run "op signin".`,
  };
}

/**
 * Resolves a single `op://vault/item/field` (or `item/field` when `defaultVault` is set)
 * secret reference using the 1Password CLI.
 */
export async function resolveOnePasswordRef(
  ref: string,
  workspaceRoot: string,
  account?: string,
  defaultVault?: string
): Promise<{ value?: string; error?: string }> {
  const normalized = normalizeOnePasswordRef(ref, defaultVault);
  if (!normalized.opRef) {
    return { error: normalized.error };
  }
  const cleanRef = normalized.opRef;

  const args = ['read', '--no-newline', cleanRef];
  if (account?.trim()) {
    args.push('--account', account.trim());
  }

  const res = await execLocalCommand('op', args, workspaceRoot, 30_000);
  if (res.exitCode === 0 && res.stdout.trim()) {
    return { value: res.stdout.trim() };
  }

  const errText = res.stderr.trim().slice(0, 300) || `exit code ${res.exitCode}`;
  return { error: `1Password CLI failed to read "${cleanRef}": ${errText}` };
}

/**
 * Loads configured 1Password secrets into `process.env` (without overwriting already-set env vars)
 * so LLM providers, quality tools, and agents can consume them seamlessly.
 */
export async function hydrateOnePasswordSecrets(
  config: OnePasswordConfig | undefined,
  workspaceRoot: string
): Promise<{ loaded: string[]; errors: string[] }> {
  const loaded: string[] = [];
  const errors: string[] = [];
  if (!config?.enabled || !config.secrets?.length) {
    return { loaded, errors };
  }

  for (const item of config.secrets) {
    if (process.env[item.envVar]?.trim()) {
      continue;
    }
    const res = await resolveOnePasswordRef(item.ref, workspaceRoot, config.account, config.vault);
    if (res.value) {
      process.env[item.envVar] = res.value;
      loaded.push(item.envVar);
    } else if (res.error) {
      errors.push(`${item.envVar}: ${res.error}`);
    }
  }
  return { loaded, errors };
}
