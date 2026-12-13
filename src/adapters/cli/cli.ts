import { runSalesforceSddPipeline } from '../../core/sfSddOrchestrator';
import { createCopilotCliProvider } from '../../providers/copilotCliProvider';
import { startWebUiServer } from '../ui/webUiServer';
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
        '  --ui                      Launch the visual Web UI widget in your browser',
        '  --dev-org, --org <alias>  Shared development sandbox org alias or username',
        '  --base-branch <branch>    Base Git branch to create the feature branch from',
        '  --model <id>              Override Copilot model ID for all agent tiers',
        '  --yes, -y                 Auto-approve intermediate spec/plan gates',
        '  --help, -h                Show this help message',
        '',
        'Run `sf-sdd ui` to open the visual UI widget, or `sf-sdd` for interactive terminal mode.',
      ].join('\n')
    );
    return;
  }

  const modelOverride = getFlagValue(args, '--model');
  const isUiMode = args[0] === 'ui' || args.includes('--ui');
  if (isUiMode) {
    const { url, close } = await startWebUiServer(process.cwd(), { modelOverride, openBrowser: true });
    console.log(`\nSalesforce SDD Visual UI running at ${url}`);
    console.log('Press Ctrl+C to stop the server.\n');
    await new Promise<void>((resolve) => {
      const shutdown = () => {
        close();
        resolve();
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });
    return;
  }

  const autoApprove = args.includes('--yes') || args.includes('-y');
  const devOrg = getFlagValue(args, '--dev-org') ?? getFlagValue(args, '--org');
  const baseBranch = getFlagValue(args, '--base-branch');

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
