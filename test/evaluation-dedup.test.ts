import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { evaluateRunFriction } from '../src/core/evaluationAgent';
import {
  RunFrictionReport,
  addImprovementProposals,
  listImprovementProposals,
  updateImprovementProposalStatus,
  upsertImprovementProposals,
} from '../src/core/improvementStore';

test('evaluateRunFriction includes open proposals in prompt and updates matching proposal via updateExistingProposalId', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-eval-dedup-'));
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = path.join(tmpDir, 'specs-root');

  try {
    const initialList = await addImprovementProposals(tmpDir, [
      {
        title: 'Include modified metadata in Tester validation scope',
        summary: 'Ensure Tester validates modified fields alongside test classes.',
        targetType: 'agent-prompt',
        targetName: 'tester',
        source: { runId: 'run-1', flowType: 'SDD', stage: 'development-and-test' },
        problemDescription: 'Tester ran validate_with_tests with only test class path.',
        proposedChange: '## Learned Rule\nAlways validate all modified metadata together.',
        frictionMoments: [
          {
            id: 'fm-1',
            stage: 'development-and-test',
            role: 'tester',
            kind: 'retry',
            summary: 'Missing variable during test validation',
            evidence: 'Variable does not exist: NewField__c',
            timestamp: new Date().toISOString(),
          },
        ],
        priority: 'medium',
      },
    ]);

    const openProposal = initialList[0];
    let capturedUserPrompt = '';

    const report: RunFrictionReport = {
      runId: 'run-2',
      flowType: 'SDD',
      runStatus: 'completed',
      collectedAt: new Date().toISOString(),
      moments: [
        {
          id: 'fm-2',
          stage: 'development-and-test',
          role: 'tester',
          kind: 'retry',
          summary: 'Tester missed modified Apex helper during validation',
          evidence: 'Method does not exist: Helper.run()',
          timestamp: new Date().toISOString(),
        },
      ],
    };

    const result = await evaluateRunFriction(tmpDir, report, async (messages) => {
      capturedUserPrompt = messages.find((m) => m.role === 'user')?.content ?? '';
      return JSON.stringify({
        proposals: [
          {
            title: 'Include all modified Apex & metadata in Tester validation scope',
            summary: 'Updated rule covering both fields and helper classes.',
            targetType: 'agent-prompt',
            targetName: 'tester',
            stage: 'development-and-test',
            problemDescription: 'Tester validated without Developer fields and helper classes.',
            proposedChange: '## Learned Rule\nAlways bundle all Developer-modified files in validate_with_tests.',
            priority: 'high',
            relatedMomentIndices: [0],
            updateExistingProposalId: openProposal.id,
          },
        ],
      });
    });

    assert.match(capturedUserPrompt, new RegExp(openProposal.id));
    assert.equal(result.createdProposals.length, 0);
    assert.equal(result.updatedProposals?.length, 1);

    const all = await listImprovementProposals(tmpDir);
    assert.equal(all.length, 1);
    assert.equal(all[0].id, openProposal.id);
    assert.equal(all[0].priority, 'high');
    assert.equal(all[0].frictionMoments.length, 2);
    assert.match(all[0].summary, /helper/i);
    assert.match(all[0].proposedChange, /validate_with_tests/);
  } finally {
    if (prevSpecsRoot === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('upsertImprovementProposals deterministically merges similar open proposals and ignores rejected/implemented ones', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-store-dedup-'));
  const prevSpecsRoot = process.env.BILLES_SPECS_ROOT;
  process.env.BILLES_SPECS_ROOT = path.join(tmpDir, 'specs-root');

  try {
    const first = await upsertImprovementProposals(tmpDir, [
      {
        title: 'Enforce companion meta xml check before deploy',
        summary: 'Always verify companion -meta.xml files exist for Apex classes.',
        targetType: 'skill',
        targetName: 'platform-apex-generate',
        skillAction: 'update',
        source: { runId: 'run-a', flowType: 'SDD' },
        problemDescription: 'Missing .cls-meta.xml caused deploy validation failure.',
        proposedChange: '## Rule 1\nCreate companion -meta.xml for every Apex class.',
        frictionMoments: [],
        priority: 'low',
      },
    ]);
    const openId = first.created[0].id;

    // Similar open proposal without updateExistingProposalId -> should update in-place
    const second = await upsertImprovementProposals(tmpDir, [
      {
        title: 'Enforce companion meta xml check before deploy validation',
        summary: 'Verify companion -meta.xml files exist for Apex classes and triggers.',
        targetType: 'skill',
        targetName: 'platform-apex-generate',
        skillAction: 'update',
        source: { runId: 'run-b', flowType: 'SDD' },
        problemDescription: 'Missing .trigger-meta.xml also failed validation.',
        proposedChange: '## Rule 2\nAlso verify .trigger-meta.xml.',
        frictionMoments: [],
        priority: 'high',
      },
    ]);

    assert.equal(second.created.length, 0);
    assert.equal(second.updated.length, 1);
    assert.equal(second.updated[0].id, openId);
    assert.equal(second.updated[0].priority, 'high');
    assert.match(second.updated[0].proposedChange, /Rule 1/);
    assert.match(second.updated[0].proposedChange, /Rule 2/);

    // Mark as rejected -> subsequent similar proposal should create a new one, not overwrite rejected
    await updateImprovementProposalStatus(tmpDir, openId, 'rejected', 'Not needed');
    const third = await upsertImprovementProposals(tmpDir, [
      {
        title: 'Enforce companion meta xml check before deploy',
        summary: 'Always verify companion -meta.xml files exist for Apex classes.',
        targetType: 'skill',
        targetName: 'platform-apex-generate',
        skillAction: 'update',
        source: { runId: 'run-c', flowType: 'SDD' },
        problemDescription: 'Missing .cls-meta.xml caused deploy validation failure.',
        proposedChange: '## Rule 3\nNew attempt.',
        frictionMoments: [],
        priority: 'medium',
      },
    ]);

    assert.equal(third.created.length, 1);
    assert.notEqual(third.created[0].id, openId);
    assert.equal(third.allProposals.length, 2);
  } finally {
    if (prevSpecsRoot === undefined) delete process.env.BILLES_SPECS_ROOT;
    else process.env.BILLES_SPECS_ROOT = prevSpecsRoot;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
