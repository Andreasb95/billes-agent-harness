import assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import test, { after } from 'node:test';

const TEST_SPECS_ROOT = fsSync.mkdtempSync(path.join(os.tmpdir(), 'billes-routing-api-specs-'));
const PREV_SPECS_ROOT = process.env.BILLES_SPECS_ROOT;
process.env.BILLES_SPECS_ROOT = TEST_SPECS_ROOT;
after(() => {
  if (PREV_SPECS_ROOT === undefined) delete process.env.BILLES_SPECS_ROOT;
  else process.env.BILLES_SPECS_ROOT = PREV_SPECS_ROOT;
  fsSync.rmSync(TEST_SPECS_ROOT, { recursive: true, force: true });
});
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProfileToolbar } from '../src/adapters/ui/react/components/routing/ProfileToolbar';
import { RoleRoutingTable } from '../src/adapters/ui/react/components/routing/RoleRoutingTable';
import { LiveSimulator } from '../src/adapters/ui/react/components/routing/LiveSimulator';
import { startWebUiServer } from '../src/adapters/ui/webUiServer';
import { DEFAULT_MODEL_ROUTING_CONFIG } from '../src/config/schemas/modelRoutingConfig';
import { validateModelRoutingConfigWithIssues } from '../src/config/schemas/modelRoutingSchema';
import { listAllAvailableModelsWithMetadata } from '../src/providers/providerFactory';

test('Routing REST API: GET/PUT /api/routing/config and POST /api/routing/simulate', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-routing-api-'));
  const server = await startWebUiServer(tmpDir, { port: 0, openBrowser: false });
  const authHeaders = { 'X-Billes-Token': server.authToken };

  try {
    // 1. GET /api/routing/config falls back to default config and returns model metadata
    const getRes = await fetch(`${server.url}/api/routing/config`, { headers: authHeaders });
    assert.equal(getRes.status, 200);
    const getData = (await getRes.json()) as {
      config: typeof DEFAULT_MODEL_ROUTING_CONFIG;
      availableModels: ReturnType<typeof listAllAvailableModelsWithMetadata>;
    };
    assert.equal(getData.config.defaultProfile, 'fusion-efficient');
    assert.ok(getData.availableModels.length > 0);
    assert.ok(getData.availableModels.some((m) => m.id === 'claude-sonnet-4.5' && m.contextWindow === 200_000));

    // 2. PUT /api/routing/config rejects invalid config with 400 + structured issues
    const badRes = await fetch(`${server.url}/api/routing/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        config: {
          version: 1,
          defaultProfile: 'missing-profile',
          profiles: {
            balanced: { globalDefault: 'claude-sonnet-4.5' },
          },
        },
      }),
    });
    assert.equal(badRes.status, 400);
    const badData = (await badRes.json()) as { error: string; issues: Array<{ path: string; message: string }> };
    assert.ok(Array.isArray(badData.issues) && badData.issues.length > 0);
    assert.equal(badData.issues[0].path, 'defaultProfile');

    // 3. PUT /api/routing/config atomically persists valid config
    const updated = structuredClone(getData.config);
    updated.profiles.balanced.roleDefaults.developer = 'gpt-4.1';
    const putRes = await fetch(`${server.url}/api/routing/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ config: updated }),
    });
    assert.equal(putRes.status, 200);

    const diskRaw = await fs.readFile(path.join(tmpDir, 'model-routing.config.json'), 'utf-8');
    const diskParsed = JSON.parse(diskRaw);
    assert.equal(diskParsed.profiles.balanced.roleDefaults.developer, 'gpt-4.1');

    // 4. POST /api/routing/simulate evaluates ModelRouter deterministically
    const simRes1 = await fetch(`${server.url}/api/routing/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        profile: 'balanced',
        role: 'developer',
        attemptNumber: 1,
        estimatedTokens: 5000,
      }),
    });
    assert.equal(simRes1.status, 200);
    const sim1 = (await simRes1.json()) as { decision: { selectedModel: string; matchedRule: string } };
    assert.equal(sim1.decision.selectedModel, 'gpt-4.1');
    assert.equal(sim1.decision.matchedRule, 'role_default:developer');

    const simRes2 = await fetch(`${server.url}/api/routing/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        profile: 'balanced',
        role: 'reviewer',
        attemptNumber: 2,
        estimatedTokens: 5000,
      }),
    });
    assert.equal(simRes2.status, 200);
    const sim2 = (await simRes2.json()) as { decision: { selectedModel: string; matchedRule: string } };
    assert.equal(sim2.decision.selectedModel, 'claude-opus-4.5');
    assert.equal(sim2.decision.matchedRule, 'escalation:role:reviewer');

    const simRes3 = await fetch(`${server.url}/api/routing/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        profile: 'balanced',
        role: 'developer',
        attemptNumber: 1,
        estimatedTokens: 75000,
      }),
    });
    assert.equal(simRes3.status, 200);
    const sim3 = (await simRes3.json()) as { decision: { selectedModel: string; matchedRule: string } };
    assert.equal(sim3.decision.selectedModel, 'claude-opus-4.5');
    assert.equal(sim3.decision.matchedRule, 'context_rule:large-context-window');
  } finally {
    await server.close();
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('Frontend routing components: ProfileToolbar dirty/valid save states, RoleRoutingTable badges, and validation', () => {
  const availableModels = listAllAvailableModelsWithMetadata();

  // Save button disabled when not dirty
  const cleanHtml = renderToStaticMarkup(
    React.createElement(ProfileToolbar, {
      profiles: ['balanced', 'max-quality', 'fast-cheap'],
      activeProfile: 'balanced',
      defaultProfile: 'balanced',
      isDirty: false,
      isValid: true,
      isSaving: false,
      onSelectProfile: () => {},
      onDuplicateProfile: () => {},
      onReset: () => {},
      onSave: () => {},
      onViewJson: () => {},
    })
  );
  assert.match(cleanHtml, /data-testid="save-routing-btn"[^>]*disabled=""/);
  assert.doesNotMatch(cleanHtml, /Unsaved changes/);

  // Save button enabled when dirty & valid, and shows Unsaved changes badge
  const dirtyValidHtml = renderToStaticMarkup(
    React.createElement(ProfileToolbar, {
      profiles: ['balanced', 'max-quality', 'fast-cheap'],
      activeProfile: 'max-quality',
      defaultProfile: 'balanced',
      isDirty: true,
      isValid: true,
      isSaving: false,
      onSelectProfile: () => {},
      onDuplicateProfile: () => {},
      onReset: () => {},
      onSave: () => {},
      onViewJson: () => {},
    })
  );
  assert.match(dirtyValidHtml, /Unsaved changes/);
  assert.doesNotMatch(dirtyValidHtml, /data-testid="save-routing-btn"[^>]*disabled=""/);

  // Save button disabled when dirty & invalid
  const dirtyInvalidHtml = renderToStaticMarkup(
    React.createElement(ProfileToolbar, {
      profiles: ['balanced'],
      activeProfile: 'balanced',
      defaultProfile: 'balanced',
      isDirty: true,
      isValid: false,
      isSaving: false,
      onSelectProfile: () => {},
      onDuplicateProfile: () => {},
      onReset: () => {},
      onSave: () => {},
      onViewJson: () => {},
    })
  );
  assert.match(dirtyInvalidHtml, /data-testid="save-routing-btn"[^>]*disabled=""/);

  // RoleRoutingTable renders all 5 roles and capability badges from availableModels
  const tableHtml = renderToStaticMarkup(
    React.createElement(RoleRoutingTable, {
      profile: DEFAULT_MODEL_ROUTING_CONFIG.profiles.balanced,
      availableModels,
      onUpdateProfile: () => {},
    })
  );
  for (const role of ['planner', 'architect', 'developer', 'tester', 'reviewer']) {
    assert.match(tableHtml, new RegExp(`data-testid="role-row-${role}"`));
  }
  assert.match(tableHtml, /200k ctx/);
  assert.match(tableHtml, /Reasoning/);
  assert.match(tableHtml, /Balanced/);
  assert.match(tableHtml, /0\.33x/);
  assert.match(tableHtml, /1x/);
  assert.match(tableHtml, /data-testid="escalation-disabled-developer"/);
  assert.match(tableHtml, /data-testid="escalation-disabled-tester"/);

  // LiveSimulator renders inputs cleanly
  const simHtml = renderToStaticMarkup(
    React.createElement(LiveSimulator, {
      activeProfile: 'balanced',
      draftConfig: DEFAULT_MODEL_ROUTING_CONFIG,
      isValid: true,
      onSimulate: async () => ({
        decision: {
          selectedModel: 'claude-sonnet-4.5',
          profile: 'balanced',
          matchedRule: 'role_default:developer',
          attemptNumber: 1,
          fallbackUsed: false,
          timestamp: new Date().toISOString(),
        },
      }),
    })
  );
  assert.match(simHtml, /Live Routing Simulator/);
  assert.match(simHtml, /Estimated Input Tokens/);

  // Shared client-side Zod validator produces field-level issues
  const invalidDraft = structuredClone(DEFAULT_MODEL_ROUTING_CONFIG);
  invalidDraft.profiles.balanced.fallbackChains['claude-sonnet-4.5'] = ['claude-sonnet-4.5'];
  const validation = validateModelRoutingConfigWithIssues(invalidDraft);
  assert.equal(validation.success, false);
  if (!validation.success) {
    assert.ok(validation.issues.some((i) => i.path.includes('fallbackChains')));
  }
});
