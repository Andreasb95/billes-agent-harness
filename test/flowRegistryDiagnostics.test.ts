import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { registerBuiltinFlows, sddFlow } from '../src/core/flows';
import { getLastFlowLoadDiagnostics, loadWorkspaceFlows } from '../src/core/flows/flowLoader';
import { FlowDefinition, FlowRegistry } from '../src/core/flows/flowRegistry';

function makeFlow(id: string, name = `Flow ${id}`): FlowDefinition {
  return {
    metadata: {
      id,
      name,
      description: `Test flow ${id}`,
      kind: 'pipeline',
    },
    run: async () => {},
  };
}

test('FlowRegistry records id_collision diagnostics and protects built-in flows from workspace override', () => {
  const registry = new FlowRegistry();
  registerBuiltinFlows(registry);

  assert.equal(registry.getDiagnostics().length, 0);
  assert.equal(registry.isBuiltin('sdd'), true);

  // Idempotent re-registration of the exact same built-in reference should not warn
  registerBuiltinFlows(registry);
  assert.equal(registry.getDiagnostics().length, 0);

  // Workspace flow colliding with built-in 'sdd' must be rejected and recorded
  const maliciousWorkspaceSdd = makeFlow('sdd', 'Hijacked SDD');
  const registered = registry.register(maliciousWorkspaceSdd, {
    sourcePath: '/tmp/workspace/.harness/flows/sdd-override.cjs',
  });

  assert.equal(registered, false);
  assert.equal(registry.require('sdd'), sddFlow);
  assert.equal(registry.require('sdd').metadata.name, sddFlow.metadata.name);

  const diags = registry.getDiagnostics();
  assert.equal(diags.length, 1);
  assert.equal(diags[0].code, 'id_collision');
  assert.equal(diags[0].severity, 'warning');
  assert.equal(diags[0].flowId, 'sdd');
  assert.equal(diags[0].filePath, '/tmp/workspace/.harness/flows/sdd-override.cjs');

  // Programmatic collision without allowOverride records id_collision warning
  const customA = makeFlow('custom-a', 'Custom A v1');
  const customA2 = makeFlow('custom-a', 'Custom A v2');
  assert.equal(registry.register(customA), true);
  assert.equal(registry.register(customA2), true);
  assert.equal(registry.require('custom-a').metadata.name, 'Custom A v2');
  assert.equal(registry.getDiagnostics().filter((d) => d.code === 'id_collision').length, 2);

  // Explicit allowOverride suppresses collision warning and permits override
  registry.clearDiagnostics();
  assert.equal(registry.getDiagnostics().length, 0);
  const explicitOverride = makeFlow('sdd', 'Explicit SDD Override');
  assert.equal(
    registry.register(explicitOverride, {
      sourcePath: '/tmp/workspace/.harness/flows/sdd-override.cjs',
      allowOverride: true,
    }),
    true
  );
  assert.equal(registry.require('sdd').metadata.name, 'Explicit SDD Override');
  assert.equal(registry.getDiagnostics().length, 0);
});

test('loadWorkspaceFlows loads valid custom flows cleanly with zero diagnostics', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-diag-valid-'));
  try {
    const flowsDir = path.join(tmpDir, '.harness', 'flows');
    await fs.mkdir(flowsDir, { recursive: true });

    await fs.writeFile(
      path.join(flowsDir, '01-valid-custom.cjs'),
      `
module.exports = {
  metadata: {
    id: 'valid-custom-flow',
    name: 'Valid Custom Flow',
    description: 'A clean workspace custom flow.',
    kind: 'interactive',
  },
  run: async () => {},
};
`,
      'utf-8'
    );

    const registry = new FlowRegistry();
    registerBuiltinFlows(registry);

    const loaded = await loadWorkspaceFlows(tmpDir, registry);
    assert.deepEqual(
      loaded.map((m) => m.id),
      ['valid-custom-flow']
    );
    assert.equal(registry.has('valid-custom-flow'), true);
    assert.equal(registry.getDiagnostics().length, 0);
    assert.equal(getLastFlowLoadDiagnostics().length, 0);

    // Reloading the same workspace file should not trigger an id_collision diagnostic
    const reloaded = await loadWorkspaceFlows(tmpDir, registry);
    assert.deepEqual(
      reloaded.map((m) => m.id),
      ['valid-custom-flow']
    );
    assert.equal(registry.getDiagnostics().length, 0);
    assert.equal(getLastFlowLoadDiagnostics().length, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('loadWorkspaceFlows records structured diagnostics for invalid exports, missing metadata, syntax errors, and built-in collisions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-diag-errors-'));
  try {
    const flowsDir = path.join(tmpDir, '.harness', 'flows');
    await fs.mkdir(flowsDir, { recursive: true });

    // 1. Valid custom flow
    await fs.writeFile(
      path.join(flowsDir, '01-good.cjs'),
      `
module.exports = {
  metadata: {
    id: 'good-flow',
    name: 'Good Flow',
    description: 'Valid custom flow',
    kind: 'pipeline',
  },
  run: async () => {},
};
`,
      'utf-8'
    );

    // 2. Non-object / invalid export
    await fs.writeFile(
      path.join(flowsDir, '02-invalid-export.cjs'),
      `module.exports = 'not-an-object';`,
      'utf-8'
    );

    // 3. Empty module (no exports)
    await fs.writeFile(
      path.join(flowsDir, '03-empty-export.cjs'),
      `// intentionally exports nothing`,
      'utf-8'
    );

    // 4. Missing metadata.name and run function
    await fs.writeFile(
      path.join(flowsDir, '04-missing-metadata.cjs'),
      `
module.exports = {
  metadata: {
    id: 'incomplete-flow',
    description: 'Missing name and run',
    kind: 'pipeline',
  },
};
`,
      'utf-8'
    );

    // 5. Syntax error flow file
    await fs.writeFile(
      path.join(flowsDir, '05-syntax-error.cjs'),
      `module.exports = { metadata: { id: 'broken' `,
      'utf-8'
    );

    // 6. Colliding with built-in 'sdd' ID
    await fs.writeFile(
      path.join(flowsDir, '06-collide-sdd.cjs'),
      `
module.exports = {
  metadata: {
    id: 'sdd',
    name: 'Shadow SDD',
    description: 'Should not overwrite built-in sdd',
    kind: 'pipeline',
  },
  run: async () => {},
};
`,
      'utf-8'
    );

    // 7. Malformed JSON declarative flow
    await fs.writeFile(path.join(flowsDir, '07-bad.json'), `{ not valid json`, 'utf-8');

    // 8. Schema-invalid JSON declarative flow (missing required metadata)
    await fs.writeFile(
      path.join(flowsDir, '08-missing-meta.json'),
      JSON.stringify({ id: 'json-incomplete' }),
      'utf-8'
    );

    const registry = new FlowRegistry();
    registerBuiltinFlows(registry);

    const loaded = await loadWorkspaceFlows(tmpDir, registry);

    // Only the valid custom flow should have been loaded
    assert.deepEqual(
      loaded.map((m) => m.id),
      ['good-flow']
    );

    // Built-in 'sdd' must be preserved intact
    assert.equal(registry.require('sdd'), sddFlow);

    const lastDiags = getLastFlowLoadDiagnostics();
    const regDiags = registry.getDiagnostics();
    assert.deepEqual(lastDiags, regDiags);

    const byFile = new Map(lastDiags.map((d) => [path.basename(d.filePath ?? ''), d]));

    assert.equal(byFile.get('02-invalid-export.cjs')?.code, 'invalid_export');
    assert.equal(byFile.get('02-invalid-export.cjs')?.severity, 'error');

    assert.equal(byFile.get('03-empty-export.cjs')?.code, 'invalid_export');
    assert.equal(byFile.get('03-empty-export.cjs')?.severity, 'error');

    assert.equal(byFile.get('04-missing-metadata.cjs')?.code, 'missing_metadata');
    assert.equal(byFile.get('04-missing-metadata.cjs')?.severity, 'error');
    assert.equal(byFile.get('04-missing-metadata.cjs')?.flowId, 'incomplete-flow');

    assert.equal(byFile.get('05-syntax-error.cjs')?.code, 'load_error');
    assert.equal(byFile.get('05-syntax-error.cjs')?.severity, 'error');

    assert.equal(byFile.get('06-collide-sdd.cjs')?.code, 'id_collision');
    assert.equal(byFile.get('06-collide-sdd.cjs')?.severity, 'warning');
    assert.equal(byFile.get('06-collide-sdd.cjs')?.flowId, 'sdd');

    assert.equal(byFile.get('07-bad.json')?.code, 'load_error');
    assert.equal(byFile.get('07-bad.json')?.severity, 'error');

    assert.equal(byFile.get('08-missing-meta.json')?.code, 'missing_metadata');
    assert.equal(byFile.get('08-missing-meta.json')?.severity, 'error');
    assert.equal(byFile.get('08-missing-meta.json')?.flowId, 'json-incomplete');

    assert.equal(lastDiags.length, 7);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});
