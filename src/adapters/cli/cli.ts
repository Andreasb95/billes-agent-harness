import { runSalesforceSddPipeline } from '../../core/sfSddOrchestrator';
import { createCopilotCliProvider } from '../../providers/copilotCliProvider';
import { CliHostAdapter } from './cliHostAdapter';

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith('-')) {
    return args[idx + 1];
  }
  return undefined;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      [
        'Usage: sf-sdd ["Describe your Salesforce feature request"] [options]',
        '',
        'Options:',
        '  --dev-org, --org <alias>  Shared development sandbox org alias or username',
        '  --base-branch <branch>    Base Git branch to create the feature branch from',
        '  --model <id>              Override Copilot model ID for all agent tiers',
        '  --yes, -y                 Auto-approve intermediate spec/plan gates',
        '  --help, -h                Show this help message',
        '',
        'Run without a feature argument inside a Salesforce DX project for interactive mode.',
      ].join('\n')
    );
    return;
  }

  const autoApprove = args.includes('--yes') || args.includes('-y');
  const devOrg = getFlagValue(args, '--dev-org') ?? getFlagValue(args, '--org');
  const baseBranch = getFlagValue(args, '--base-branch');
  const modelOverride = getFlagValue(args, '--model');

  const consumedIndexes = new Set<number>();
  for (const flag of ['--dev-org', '--org', '--base-branch', '--model']) {
    const idx = args.indexOf(flag);
    if (idx !== -1) {
      consumedIndexes.add(idx);
      if (idx + 1 < args.length) consumedIndexes.add(idx + 1);
    }
  }

  let featureRequest = args
    .filter((arg, idx) => !arg.startsWith('-') && !consumedIndexes.has(idx))
    .join(' ')
    .trim();

  const provider = createCopilotCliProvider({ modelOverride });
  const adapter = new CliHostAdapter(
    process.cwd(),
    devOrg,
    baseBranch,
    autoApprove,
    provider
  );

  if (!featureRequest) {
    featureRequest = await adapter.promptInput(
      'Salesforce SDD Agent Harness',
      'Describe the Salesforce feature or change you want to build:',
      { requireHuman: true }
    );
  }

  try {
    await runSalesforceSddPipeline(featureRequest, adapter);
  } finally {
    await provider.dispose();
  }
}

main().catch((err) => {
  console.error('\x1b[31mError:\x1b[0m', err instanceof Error ? err.message : err);
  process.exit(1);
});
