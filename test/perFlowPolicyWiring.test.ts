import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BUILD_ON_THE_GO_POLICY,
  ROLE_POLICIES,
  isToolAllowed,
  resolveRolePolicy,
} from '../src/config/agentPolicies';
import {
  getDefaultHarnessConfig,
  saveHarnessConfig,
  type HarnessConfig,
} from '../src/config/schemas/qualityConfig';
import type { ArchitectBrief } from '../src/config/schemas/architectBrief';
import type { SwarmPlan } from '../src/config/schemas/swarmPlan';
import type { ChatMessage, IdeHostAdapter, ToolDefinition } from '../src/core/hostAdapter';
import { ModelRouter } from '../src/core/modelRouter';
import type { SpecSession } from '../src/core/specStore';
import { runBusinessDeveloperStage, runArchitectStage } from '../src/core/stages/specAndPlanStages';
import { runReviewerRoundLoop } from '../src/core/stages/reviewStage';
import type { PipelineContext } from '../src/core/stages/pipelineHelpers';
import { runDeveloperSwarm, runTesterSwarm } from '../src/core/swarmScheduler';
import { runSystemDesignFlow } from '../src/core/flows/systemDesignFlow';
import { runBuildOnTheGoFlow } from '../src/core/flows/buildOnTheGoFlow';

async function withTempWorkspace(fn: (root: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'billes-perflow-policy-'));
  try {
    await fs.writeFile(
      path.join(dir, 'sfdx-project.json'),
      JSON.stringify({
        packageDirectories: [{ path: 'force-app', default: true }],
        sourceApiVersion: '62.0',
      }),
      'utf-8'
    );
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function createBaseConfig(overrides?: Partial<HarnessConfig>): HarnessConfig {
  const base = getDefaultHarnessConfig();
  return {
    ...base,
    ...overrides,
    reviewer: overrides?.reviewer ?? { qualityTools: [] },
  };
}

function createMockBrief(): ArchitectBrief {
  return {
    featureTitle: 'Account Health Score',
    businessSummary: 'Calculate account health score automatically.',
    userStory: 'As a sales rep, I want an account health score on every account.',
    acceptanceCriteria: ['Account health score updates on change.'],
    functionalRequirements: ['Update Account.Health_Score__c'],
    nonFunctionalRequirements: [],
    affectedDomains: ['apex'],
    edgeCases: [],
    assumptions: [],
    designDecisions: [],
    openQuestions: [],
    architectPrompt: 'Design a clean Apex service to calculate Account health scores.',
  };
}

function createMockPlan(): SwarmPlan {
  return {
    architectureSummary: 'Single service class for account health score calculation.',
    complexity: 'low',
    complexityRationale: 'Single Apex service class with no cross-object side effects.',
    detectedMockingPattern: 'StubProvider',
    suggestedBranchName: 'feat/account-health-score',
    existingFilesToRetrieve: [],
    developerPackages: [
      {
        id: 'wp-health-service',
        specialty: 'apex-backend',
        title: 'Health Service',
        instructions: 'Create AccountHealthService class with bulkified calculation.',
        allowedFiles: ['force-app/main/default/classes/AccountHealthService.cls'],
        requiredSkills: [],
        dependsOn: [],
      },
    ],
    testPackages: [
      {
        id: 'tp-health-service',
        title: 'Health Service Tests',
        instructions: 'Write comprehensive unit tests for AccountHealthService.',
        allowedFiles: ['force-app/main/default/classes/AccountHealthServiceTest.cls'],
        testClassNames: ['AccountHealthServiceTest'],
        targetDeveloperPackages: ['wp-health-service'],
      },
    ],
    designDecisions: [],
    openQuestions: [],
  };
}

function createMockSession(flowMode: SpecSession['flowMode'] = 'sdd'): SpecSession {
  const now = new Date().toISOString();
  return {
    id: `spec-${Date.now().toString(36)}`,
    createdAt: now,
    updatedAt: now,
    status: 'in_progress',
    flowMode,
    currentStage: 'business-developer',
    featureRequest: 'Add Account health score calculation',
    briefApproved: false,
    planApproved: false,
    designApproved: false,
    deployApproved: false,
  };
}

function createCapturingAdapter(
  workspaceRoot: string,
  responder: (messages: ChatMessage[], tools: ToolDefinition[]) => string,
  extra?: Partial<IdeHostAdapter>
): {
  adapter: IdeHostAdapter;
  calls: Array<{ messages: ChatMessage[]; toolNames: string[]; tools: ToolDefinition[] }>;
} {
  const calls: Array<{ messages: ChatMessage[]; toolNames: string[]; tools: ToolDefinition[] }> = [];
  const adapter: IdeHostAdapter = {
    workspaceRoot,
    streamText: () => {},
    reportProgress: () => {},
    requestApproval: async () => true,
    requestReviewGate: async () => ({ action: 'approve' }),
    promptInput: async () => '',
    generateCompletion: async (messages, tools) => {
      calls.push({ messages, toolNames: tools.map((t) => t.name), tools });
      return responder(messages, tools);
    },
    ...extra,
  };
  return { adapter, calls };
}

test('resolveRolePolicy resolves per-flow overrides across sdd, factory-sdd, system-design, and build-on-the-go', () => {
  const config = createBaseConfig({
    flows: {
      sdd: {
        agentPolicies: {
          'business-developer': {
            removeTools: ['search_project_files'],
            extraInstructions: 'Keep SDD specs concise.',
          },
          reviewer: {
            addTools: ['sf_cli', 'sf_deploy'],
            addSfOperations: ['soql_query'],
            extraInstructions: 'Verify SOQL selectivity.',
          },
        },
      },
      'factory-sdd': {
        agentPolicies: {
          developer: {
            removeTools: ['run_workspace_command'],
            removeSfOperations: ['validate'],
            extraInstructions: 'Factory developer autonomous mode.',
          },
        },
      },
      'system-design': {
        agentPolicies: {
          architect: {
            removeTools: ['git_inspect'],
            extraInstructions: 'Produce factory-ready markdown specs.',
          },
        },
      },
      'build-on-the-go': {
        agentPolicies: {
          developer: {
            addTools: ['sf_deploy', 'sf_*'],
            removeTools: ['run_lwc_jest'],
            addSfOperations: ['apex_run'],
            extraInstructions: 'Prototype quickly and explain trade-offs.',
          },
        },
      },
    },
  });

  // sdd
  const sddBd = resolveRolePolicy('business-developer', config, 'sdd');
  assert.equal(sddBd.appliedFlowId, 'sdd');
  assert.equal(isToolAllowed('search_project_files', sddBd.allowedTools), false);
  assert.equal(sddBd.extraInstructions, 'Keep SDD specs concise.');

  const sddRev = resolveRolePolicy('reviewer', config, 'sdd');
  assert.equal(isToolAllowed('sf_cli', sddRev.allowedTools), true);
  assert.equal(isToolAllowed('sf_deploy', sddRev.allowedTools), false, 'sf_deploy must stay locked');
  assert.ok(sddRev.allowedSfOperations.includes('soql_query'));
  assert.equal(sddRev.extraInstructions, 'Verify SOQL selectivity.');

  // factory-sdd
  const factoryDev = resolveRolePolicy('developer', config, 'factory-sdd');
  assert.equal(factoryDev.appliedFlowId, 'factory-sdd');
  assert.equal(isToolAllowed('run_workspace_command', factoryDev.allowedTools), false);
  assert.equal(factoryDev.allowedSfOperations.includes('validate'), false);
  assert.equal(factoryDev.extraInstructions, 'Factory developer autonomous mode.');

  // system-design
  const sysDesignArch = resolveRolePolicy('architect', config, 'system-design');
  assert.equal(sysDesignArch.appliedFlowId, 'system-design');
  assert.equal(isToolAllowed('git_inspect', sysDesignArch.allowedTools), false);
  assert.equal(sysDesignArch.extraInstructions, 'Produce factory-ready markdown specs.');

  // build-on-the-go with BUILD_ON_THE_GO_POLICY base override
  const botgDev = resolveRolePolicy('developer', config, 'build-on-the-go', BUILD_ON_THE_GO_POLICY);
  assert.equal(botgDev.appliedFlowId, 'build-on-the-go');
  assert.equal(isToolAllowed('run_lwc_jest', botgDev.allowedTools), false);
  assert.equal(isToolAllowed('write_project_file', botgDev.allowedTools), true);
  assert.equal(isToolAllowed('sf_deploy', botgDev.allowedTools), false, 'sf_deploy and sf_* must be stripped');
  assert.ok(botgDev.allowedSfOperations.includes('apex_run'));
  assert.equal(botgDev.extraInstructions, 'Prototype quickly and explain trade-offs.');

  // deploy-manager retains sf_deploy
  const deployPolicy = resolveRolePolicy('deploy-manager', config, 'sdd');
  assert.equal(isToolAllowed('sf_deploy', deployPolicy.allowedTools), true);
});

test('specAndPlanStages wires per-flow policy for business-developer and architect (sdd vs factory-sdd)', async () => {
  await withTempWorkspace(async (root) => {
    const config = createBaseConfig({
      autonomy: {
        ...getDefaultHarnessConfig().autonomy,
        mode: 'spec-to-pr',
        autoApproveSpec: true,
        autoApprovePlan: true,
      },
      flows: {
        'factory-sdd': {
          agentPolicies: {
            'business-developer': {
              removeTools: ['search_project_files'],
              extraInstructions: 'FACTORY_BD_RULE_42',
            },
            architect: {
              removeTools: ['git_inspect'],
              removeSfOperations: ['org_limits'],
              extraInstructions: 'FACTORY_ARCH_RULE_99',
            },
          },
        },
      },
    });

    const mockBrief = createMockBrief();
    const mockPlan = createMockPlan();
    let callIdx = 0;
    const { adapter, calls } = createCapturingAdapter(
      root,
      () => {
        callIdx += 1;
        return callIdx === 1 ? JSON.stringify(mockBrief) : JSON.stringify(mockPlan);
      },
      { devOrg: 'dev-sandbox' }
    );

    const ctx: PipelineContext = {
      adapter,
      session: createMockSession('sdd'),
      rolePrompts: {
        'business-developer': 'BD prompt',
        architect: 'Arch prompt',
        developer: 'Dev prompt',
        tester: 'Tester prompt',
        reviewer: 'Reviewer prompt',
        'deploy-manager': 'Deploy prompt',
      },
      harnessConfig: config,
      modelRouter: new ModelRouter(),
      skillIndex: '- platform-apex-generate: Apex guide',
      attachedSection: '',
      emitText: () => {},
    };

    const brief = await runBusinessDeveloperStage(ctx, 'Add Account health score');
    assert.ok(brief);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].messages[0].content.includes('FACTORY_BD_RULE_42'));
    assert.equal(calls[0].toolNames.includes('search_project_files'), false);
    assert.equal(calls[0].toolNames.includes('read_project_file'), true);

    const plan = await runArchitectStage(ctx, brief);
    assert.ok(plan);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].messages[0].content.includes('FACTORY_ARCH_RULE_99'));
    assert.equal(calls[1].toolNames.includes('git_inspect'), false);
    assert.equal(calls[1].toolNames.includes('sf_cli'), true);
  });
});

test('swarmScheduler wires per-flow policy for developer and tester including run_workspace_command gating', async () => {
  await withTempWorkspace(async (root) => {
    const config = createBaseConfig({
      autonomy: {
        ...getDefaultHarnessConfig().autonomy,
        mode: 'spec-to-pr',
      },
      workspaceCommands: {
        enabled: true,
        timeoutMs: 30_000,
        maxOutputChars: 8_000,
      },
      flows: {
        'factory-sdd': {
          agentPolicies: {
            developer: {
              removeTools: ['run_workspace_command'],
              extraInstructions: 'FACTORY_DEV_INSTRUCTION',
            },
            tester: {
              extraInstructions: 'FACTORY_TESTER_INSTRUCTION',
            },
          },
        },
      },
    });

    const brief = createMockBrief();
    const plan = createMockPlan();

    const devCapture = createCapturingAdapter(root, () =>
      JSON.stringify({
        packageId: 'wp-health-service',
        status: 'completed',
        summary: 'Implemented AccountHealthService.',
        filesCreatedOrModified: ['force-app/main/default/classes/AccountHealthService.cls'],
        entryPoints: ['AccountHealthService.calculate'],
        mockableCollaborators: [],
        blockers: [],
      })
    );

    await runDeveloperSwarm(plan.developerPackages, brief, plan, 'Dev role md', devCapture.adapter, {
      retrievedFiles: new Set(),
      harnessConfig: config,
      workspaceCommands: config.workspaceCommands,
    });

    assert.equal(devCapture.calls.length, 1);
    assert.ok(devCapture.calls[0].messages[0].content.includes('FACTORY_DEV_INSTRUCTION'));
    assert.equal(
      devCapture.calls[0].toolNames.includes('run_workspace_command'),
      false,
      'run_workspace_command should be omitted when removed by flow policy'
    );

    const testerCapture = createCapturingAdapter(root, () =>
      JSON.stringify({
        packageId: 'tp-health-service',
        passed: true,
        testsSummary: 'All tests passed.',
        testClassesCreatedOrUpdated: ['AccountHealthServiceTest'],
        mockingPatternUsed: 'StubProvider',
        cliValidationExecuted: false,
        defectsForDeveloper: [],
      })
    );

    await runTesterSwarm(plan.testPackages, brief, plan, 'Tester role md', testerCapture.adapter, {
      retrievedFiles: new Set(),
      developerSummaries: new Map([['wp-health-service', 'Implemented AccountHealthService']]),
      harnessConfig: config,
      workspaceCommands: config.workspaceCommands,
    });

    assert.equal(testerCapture.calls.length, 1);
    assert.ok(testerCapture.calls[0].messages[0].content.includes('FACTORY_TESTER_INSTRUCTION'));
    assert.equal(
      testerCapture.calls[0].toolNames.includes('run_workspace_command'),
      true,
      'run_workspace_command should be attached when allowed by policy and workspaceCommands.enabled !== false'
    );
  });
});

test('reviewStage wires per-flow policy including sf_cli attachment and extraInstructions', async () => {
  await withTempWorkspace(async (root) => {
    const config = createBaseConfig({
      flows: {
        sdd: {
          agentPolicies: {
            reviewer: {
              addTools: ['sf_cli', 'sf_deploy'],
              addSfOperations: ['soql_query'],
              extraInstructions: 'REVIEWER_FLOW_CHECKLIST',
            },
          },
        },
      },
    });

    const brief = createMockBrief();
    const plan = createMockPlan();
    const { adapter, calls } = createCapturingAdapter(
      root,
      () =>
        JSON.stringify({
          approved: true,
          summary: 'Looks good and meets all acceptance criteria.',
          simplicityAssessment: 'Clean and minimal',
          securityAndBulkificationAssessment: 'Bulkified with user mode',
          testAndMockingAssessment: 'Complete coverage',
          issues: [],
        }),
      { devOrg: 'dev-sandbox' }
    );

    const ctx: PipelineContext = {
      adapter,
      session: createMockSession('sdd'),
      rolePrompts: {
        'business-developer': 'BD',
        architect: 'Arch',
        developer: 'Dev',
        tester: 'Tester',
        reviewer: 'Reviewer base prompt',
        'deploy-manager': 'Deploy',
      },
      harnessConfig: config,
      modelRouter: new ModelRouter(),
      skillIndex: '',
      attachedSection: '',
      emitText: () => {},
    };

    const verdict = await runReviewerRoundLoop(
      ctx,
      brief,
      plan,
      {
        devOrg: 'dev-sandbox',
        retrievedFiles: new Set(),
        developerSummaries: new Map(),
        developerHandovers: [],
        handoverWarnings: [],
        createdFiles: new Set(),
        developerWorkedFilesByPackage: new Map(),
        activeDevPackages: [],
        activeTestPackages: [],
        devFeedbackByPackage: new Map(),
        testFeedbackByPackage: new Map(),
        latestTesterReports: [],
      },
      { baseBranch: 'main', featureBranch: 'feat/test', devOrg: 'dev-sandbox', retrievedFiles: new Set() },
      ['force-app/main/default/classes/AccountHealthService.cls']
    );

    assert.equal(verdict.approved, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].messages[0].content.includes('REVIEWER_FLOW_CHECKLIST'));
    assert.equal(calls[0].toolNames.includes('sf_cli'), true);
    assert.equal(calls[0].toolNames.includes('sf_deploy'), false);
  });
});

test('systemDesignFlow and buildOnTheGoFlow wire per-flow policies end-to-end', async () => {
  await withTempWorkspace(async (root) => {
    const config = createBaseConfig({
      flows: {
        'system-design': {
          agentPolicies: {
            architect: {
              removeTools: ['git_inspect'],
              extraInstructions: 'SYS_DESIGN_CUSTOM_GUIDANCE',
            },
          },
        },
        'build-on-the-go': {
          agentPolicies: {
            developer: {
              addTools: ['sf_deploy'],
              removeTools: ['run_lwc_jest'],
              extraInstructions: 'BOTG_CUSTOM_GUIDANCE',
            },
          },
        },
      },
    });
    await saveHarnessConfig(root, config);

    // 1. systemDesignFlow
    const sysCapture = createCapturingAdapter(
      root,
      () => '# Account Health Design\n\nDetailed spec.',
      {
        requestReviewGate: async () => ({ action: 'cancel' }),
      }
    );
    await runSystemDesignFlow('Design an Account Health feature', sysCapture.adapter);
    assert.equal(sysCapture.calls.length, 1);
    assert.ok(sysCapture.calls[0].messages[0].content.includes('SYS_DESIGN_CUSTOM_GUIDANCE'));
    assert.equal(sysCapture.calls[0].toolNames.includes('git_inspect'), false);
    assert.equal(sysCapture.calls[0].toolNames.includes('read_project_file'), true);

    // 2. buildOnTheGoFlow (no agentRole -> uses BUILD_ON_THE_GO_POLICY as baseOverride)
    const botgCapture = createCapturingAdapter(
      root,
      () => 'Implemented quick prototype.',
      {
        requestReviewGate: async () => ({ action: 'approve' }),
      }
    );
    await runBuildOnTheGoFlow('Prototype a quick helper class', botgCapture.adapter);
    assert.equal(botgCapture.calls.length, 1);
    assert.ok(botgCapture.calls[0].messages[0].content.includes('BOTG_CUSTOM_GUIDANCE'));
    assert.equal(botgCapture.calls[0].toolNames.includes('run_lwc_jest'), false);
    assert.equal(botgCapture.calls[0].toolNames.includes('write_project_file'), true);
    assert.equal(botgCapture.calls[0].toolNames.includes('sf_deploy'), false);
  });
});
