import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_MODEL_ROUTING_CONFIG,
  loadModelRoutingConfig,
  saveModelRoutingConfig,
} from '../src/config/schemas/modelRoutingConfig';
import {
  getDefaultHarnessConfig,
  loadHarnessConfig,
  saveAllowedHostsConfig,
  saveHarnessConfig,
  saveWritePathsConfig,
} from '../src/config/schemas/qualityConfig';
import { getHarnessUserHomeDir, getProjectDataDir } from '../src/core/harnessPaths';
import { enqueueJob, getJobsDir, listJobs } from '../src/core/jobQueue';
import { createSpecId, listSpecSessions, saveSpecSession } from '../src/core/specStore';

test('configs, specs, routing, and factory jobs are stored in user-local home without creating files in the repo', async () => {
  const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-user-home-'));
  const fakeRepo = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-clean-repo-'));
  const prevHome = process.env.BILLES_HARNESS_HOME;
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_HARNESS_HOME = fakeHome;
  delete process.env.BILLES_SPECS_ROOT;

  try {
    assert.equal(getHarnessUserHomeDir(), path.resolve(fakeHome));

    // 1. Save harness config, allowed-hosts, allowed-paths, and model-routing
    await saveHarnessConfig(fakeRepo, { ...getDefaultHarnessConfig(), provider: 'openai' });
    await saveAllowedHostsConfig(fakeRepo, ['api.openai.com']);
    await saveWritePathsConfig(fakeRepo, ['force-app/**']);
    await saveModelRoutingConfig(fakeRepo, DEFAULT_MODEL_ROUTING_CONFIG);

    const loadedCfg = await loadHarnessConfig(fakeRepo);
    assert.equal(loadedCfg.provider, 'openai');
    assert.deepEqual(loadedCfg.sandbox.allowedHosts, ['api.openai.com']);
    assert.deepEqual(loadedCfg.sandbox.readwritePaths, ['force-app/**']);

    const loadedRouting = await loadModelRoutingConfig(fakeRepo);
    assert.equal(loadedRouting.defaultProfile, DEFAULT_MODEL_ROUTING_CONFIG.defaultProfile);

    // 2. Save a spec session
    const specId = createSpecId('Clean Repo Feature');
    await saveSpecSession(fakeRepo, {
      id: specId,
      flowMode: 'sdd',
      featureTitle: 'Clean Repo Feature',
      featureRequest: 'Test zero repo pollution',
      attachedFiles: [],
      status: 'open',
      currentStage: 'business-developer',
      transcript: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const specs = await listSpecSessions(fakeRepo);
    assert.equal(specs.some((s) => s.id === specId), true);

    // 3. Enqueue a Factory job
    const job = await enqueueJob(fakeRepo, {
      title: 'Clean Repo Factory Job',
      featureRequest: 'Build clean feature',
    });
    const jobs = await listJobs(fakeRepo);
    assert.equal(jobs.some((j) => j.id === job.id), true);
    assert.ok(getJobsDir(fakeRepo).startsWith(path.resolve(fakeHome)));

    // 4. Verify the target repository itself is 100% untouched (zero files created inside fakeRepo!)
    const repoEntries = await fs.readdir(fakeRepo);
    assert.deepEqual(repoEntries, []);

    // 5. Verify user-local project directory contains the generated files
    const projectDir = getProjectDataDir(fakeRepo);
    const storedEntries = await fs.readdir(projectDir);
    assert.ok(storedEntries.includes('harness.config.json'));
    assert.ok(storedEntries.includes('allowed-hosts.json'));
    assert.ok(storedEntries.includes('allowed-paths.json'));
    assert.ok(storedEntries.includes('model-routing.config.json'));
    assert.ok(storedEntries.includes('jobs'));
  } finally {
    if (prevHome === undefined) {
      delete process.env.BILLES_HARNESS_HOME;
    } else {
      process.env.BILLES_HARNESS_HOME = prevHome;
    }
    if (prevSpecsRoot === undefined) {
      delete process.env.BILLES_SPECS_ROOT;
    } else {
      process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    }
    await fs.rm(fakeHome, { recursive: true, force: true }).catch(() => {});
    await fs.rm(fakeRepo, { recursive: true, force: true }).catch(() => {});
  }
});
