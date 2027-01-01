import * as esbuild from 'esbuild';
import * as fs from 'node:fs/promises';

const isWatch = process.argv.includes('--watch');
const isProduction = process.argv.includes('--production');

const sharedConfig = {
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'cjs',
  sourcemap: !isProduction,
  minify: isProduction,
  external: ['vscode'],
  logLevel: 'info',
};

const targets = [
  {
    ...sharedConfig,
    entryPoints: ['src/adapters/vscode/extension.ts'],
    outfile: 'dist/extension.js',
  },
  {
    ...sharedConfig,
    entryPoints: ['src/adapters/cli/cli.ts'],
    outfile: 'dist/cli.js',
    banner: { js: '#!/usr/bin/env node' },
  },
  {
    ...sharedConfig,
    entryPoints: ['src/workers/factoryWorkerEntry.ts'],
    outfile: 'dist/factory-worker.js',
  },
  {
    ...sharedConfig,
    entryPoints: ['src/workers/flowWorkerEntry.ts'],
    outfile: 'dist/flow-worker.js',
  },
  {
    bundle: true,
    platform: 'browser',
    target: 'es2024',
    format: 'iife',
    sourcemap: false,
    minify: isProduction,
    entryPoints: ['src/adapters/ui/react/main.tsx'],
    outfile: 'dist/ui-client.js',
    logLevel: 'info',
  },
];

async function build() {
  if (isWatch) {
    const contexts = await Promise.all(targets.map((cfg) => esbuild.context(cfg)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('Watching dist/extension.js and dist/cli.js...');
  } else {
    await Promise.all(targets.map((cfg) => esbuild.build(cfg)));
    try {
      await fs.chmod('dist/cli.js', 0o755);
    } catch {}
    console.log('Build complete: dist/extension.js, dist/cli.js & dist/ui-client.js');
  }
}

build().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
