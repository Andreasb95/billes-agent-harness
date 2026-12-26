import * as path from 'node:path';
import * as vscode from 'vscode';
import { loadHarnessConfig, saveHarnessConfig } from '../../config/schemas/qualityConfig';
import { ContextWindowBreakdown, computeContextWindowBreakdown, estimateTokens } from '../../core/contextWindow';
import { ChatMessage, CompletionMeta, IdeHostAdapter, ModelUsageUpdate, ToolDefinition } from '../../core/hostAdapter';
import { runHarnessPipeline } from '../../core/harnessOrchestrator';
import { createRunTelemetryWiring, launchCoordinatedRun } from '../shared/runSessionCoordinator';
import { dispatchSharedHarnessApi } from '../shared/harnessApiDispatcher';
import {
  AttachedContextFile,
  deleteSpecSession,
  listSpecSessions,
  loadSpecSession,
  normalizeAgentRole,
  normalizeFlowMode,
} from '../../core/specStore';
import { PipelineAbortedError } from '../../core/telemetry';
import { UsageEventInput, UsageTracker } from '../../core/usageTracker';
import { loadSavedTheme, saveSavedTheme } from '../../core/uiStateStore';
import { EvalSuiteReport, getEvalScenariosMeta, loadLatestEvalReport, runEvalSuite } from '../../evals/evalRunner';
import { createUnifiedLlmProvider, resolveProviderName } from '../../providers/providerFactory';
import { getCurrentBranch, isGitRepo, listGitBranches } from '../../tools/gitTools';
import { listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { getUiHtml } from '../ui/uiHtml';
import { WebUiHostAdapter } from '../ui/webUiHostAdapter';

const PIPELINE_TOOL_NAME = 'billes-agent-harness_runPipeline';
const PIPELINE_COMMAND_ID = 'billes-agent-harness.runPipeline';
const OPEN_UI_COMMAND_ID = 'billes-agent-harness.openUi';

export interface RunPipelineToolInput {
  featureRequest: string;
  devOrg?: string;
  baseBranch?: string;
}

interface VsCodeAdapterOptions {
  devOrg?: string;
  baseBranch?: string;
  skipTests?: boolean;
  maxToolCallsPerAgent?: number;
  maxAgentTurns?: number;
  toolInvocationToken?: vscode.ChatParticipantToolToken;
  progressReporter?: vscode.Progress<{ message?: string }>;
  onModelSelected?: (event: ModelUsageUpdate) => void;
  onUsage?: (event: UsageEventInput) => void;
  onContextWindow?: (breakdown: ContextWindowBreakdown) => void;
}

function createVsCodeHostAdapter(
  workspaceRoot: string,
  outputChannel: vscode.OutputChannel,
  options: VsCodeAdapterOptions,
  token: vscode.CancellationToken
): IdeHostAdapter & { getTranscript(): string } {
  const transcriptChunks: string[] = [];

  return {
    workspaceRoot,
    devOrg: options.devOrg,
    baseBranch: options.baseBranch,
    skipTests: options.skipTests,
    getTranscript: () => transcriptChunks.join(''),
    streamText: (md: string) => {
      transcriptChunks.push(md);
      outputChannel.append(md);
    },
    reportProgress: (status: string) => {
      outputChannel.appendLine(`\n[Status] ${status}`);
      options.progressReporter?.report({ message: status });
    },
    requestApproval: async (title, description) => {
      const choice = await vscode.window.showInformationMessage(
        `${title}: ${description}`,
        { modal: true },
        'Approve'
      );
      return choice === 'Approve';
    },
    requestReviewGate: async (title, description) => {
      const choice = await vscode.window.showInformationMessage(
        `${title}: ${description}`,
        { modal: true },
        'Approve',
        'Request Changes'
      );
      if (choice === 'Approve') {
        return { action: 'approve' };
      }
      if (choice === 'Request Changes') {
        const feedback = await vscode.window.showInputBox({
          title: `${title} — Feedback`,
          prompt: 'Describe what should be revised or added:',
          ignoreFocusOut: true,
        });
        if (feedback && feedback.trim()) {
          return { action: 'revise', feedback: feedback.trim() };
        }
      }
      return { action: 'cancel' };
    },
    promptInput: async (title, prompt, promptOptions) => {
      if (promptOptions?.choices && promptOptions.choices.length > 0) {
        const customLabel = 'Enter custom value...';
        const items = promptOptions.allowCustom ? [...promptOptions.choices, customLabel] : promptOptions.choices;
        const picked = await vscode.window.showQuickPick(items, {
          title,
          placeHolder: prompt,
          ignoreFocusOut: true,
        });
        if (!picked) {
          throw new Error(`Input cancelled for "${title}".`);
        }
        if (picked !== customLabel) {
          return picked;
        }
      }

      const value = await vscode.window.showInputBox({
        title,
        prompt,
        value: promptOptions?.defaultValue,
        ignoreFocusOut: true,
      });
      if (!value || !value.trim()) {
        throw new Error(`No value provided for "${title}".`);
      }
      return value.trim();
    },
    getExternalTools: () =>
      vscode.lm.tools
        .filter((t) => t.name !== PIPELINE_TOOL_NAME)
        .map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: (t.inputSchema as Record<string, unknown>) ?? {},
          execute: async (args) => {
            const res = await vscode.lm.invokeTool(
              t.name,
              { input: args as object, toolInvocationToken: options.toolInvocationToken },
              token
            );
            return res.content;
          },
        })),
    generateCompletion: async (messages: ChatMessage[], tools: ToolDefinition[], tier, meta?: CompletionMeta) => {
      const preferredFamilies =
        tier === 'fast'
          ? ['gpt-4o-mini', 'gpt-4.1-mini']
          : tier === 'reasoning'
            ? ['claude-opus-4', 'o3', 'claude-sonnet-4']
            : ['claude-sonnet-4', 'gpt-4.1', 'gpt-4o'];

      let activeModel: vscode.LanguageModelChat | undefined;
      for (const family of preferredFamilies) {
        const [candidate] = await vscode.lm.selectChatModels({ vendor: 'copilot', family });
        if (candidate) {
          activeModel = candidate;
          break;
        }
      }
      if (!activeModel) {
        activeModel = (await vscode.lm.selectChatModels({ vendor: 'copilot' }))[0];
      }
      if (!activeModel) {
        throw new Error('No Copilot language model available.');
      }

      const modelId = activeModel.id || activeModel.family || 'vscode-copilot';
      options.onModelSelected?.({
        role: meta?.role ?? 'unknown',
        packageId: meta?.packageId,
        tier,
        model: modelId,
        timestamp: new Date().toISOString(),
      });

      const lmMessages = messages.map((m) =>
        m.role === 'assistant'
          ? vscode.LanguageModelChatMessage.Assistant(m.content)
          : vscode.LanguageModelChatMessage.User(m.content)
      );

      const lmTools: vscode.LanguageModelChatTool[] = tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));

      const maxTurns = options.maxAgentTurns ?? 30;
      const toolResultMessageIndices: Array<{ index: number; summary: string }> = [];
      let turnCount = 0;
      let toolResultsTokens = 0;

      while (true) {
        turnCount += 1;
        if (turnCount > maxTurns) {
          throw new Error(`Agent turn budget exceeded (${turnCount} > ${maxTurns} turns).`);
        }

        // Prune large tool outputs older than the most recent 3 tool-result turns to prevent quadratic token growth.
        if (toolResultMessageIndices.length > 3) {
          const toPrune = toolResultMessageIndices.splice(0, toolResultMessageIndices.length - 3);
          for (const item of toPrune) {
            const msg = lmMessages[item.index];
            if (!msg) continue;
            msg.content = msg.content.map((part) => {
              if (part instanceof vscode.LanguageModelToolResultPart) {
                return new vscode.LanguageModelToolResultPart(part.callId, [
                  new vscode.LanguageModelTextPart(item.summary),
                ]);
              }
              return part;
            });
          }
        }

        const response = await activeModel.sendRequest(lmMessages, { tools: lmTools }, token);
        let text = '';
        const calls: vscode.LanguageModelToolCallPart[] = [];

        for await (const part of response.stream) {
          if (part instanceof vscode.LanguageModelTextPart) text += part.value;
          else if (part instanceof vscode.LanguageModelToolCallPart) calls.push(part);
        }

        const breakdown = computeContextWindowBreakdown({
          role: meta?.role ?? 'unknown',
          packageId: meta?.packageId,
          model: modelId,
          messages,
          tools,
          toolResultsTokens,
          maxPromptTokens: activeModel.maxInputTokens,
        });
        options.onContextWindow?.(breakdown);
        options.onUsage?.({
          role: meta?.role ?? 'unknown',
          packageId: meta?.packageId,
          model: modelId,
          inputTokens: breakdown.totalTokens,
          outputTokens: estimateTokens(text),
        });

        if (calls.length === 0) {
          return text;
        }

        lmMessages.push(vscode.LanguageModelChatMessage.Assistant(calls));
        const results: vscode.LanguageModelToolResultPart[] = [];
        let totalResultChars = 0;

        for (const call of calls) {
          const tool = tools.find((t) => t.name === call.name);
          const out = tool ? await tool.execute(call.input) : { error: `Unknown tool: ${call.name}` };
          const outText = typeof out === 'string' ? out : JSON.stringify(out);
          totalResultChars += outText.length;
          toolResultsTokens += estimateTokens(outText);
          results.push(
            new vscode.LanguageModelToolResultPart(call.callId, [
              new vscode.LanguageModelTextPart(outText),
            ])
          );
        }
        const msgIndex = lmMessages.push(vscode.LanguageModelChatMessage.User(results)) - 1;
        if (totalResultChars > 1_500) {
          const callNames = calls.map((c) => c.name).join(', ');
          toolResultMessageIndices.push({
            index: msgIndex,
            summary: `[pruned earlier tool output (${totalResultChars} chars) for: ${callNames}]`,
          });
        }
      }
    },
  };
}

export function activate(context: vscode.ExtensionContext) {
  const outputChannel = vscode.window.createOutputChannel("Bille's Agent Harness");

  const lmTool = vscode.lm.registerTool<RunPipelineToolInput>(PIPELINE_TOOL_NAME, {
    prepareInvocation: async (options) => ({
      invocationMessage: `Running Bille's Agent Harness pipeline: ${options.input.featureRequest.slice(0, 80)}`,
    }),
    invoke: async (options, token) => {
      const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!workspaceRoot) {
        throw new Error('Please open a Salesforce DX project folder first.');
      }

      outputChannel.show(true);
      outputChannel.appendLine(`\n=== Bille's Agent Harness Pipeline Started ===`);
      outputChannel.appendLine(`Feature: ${options.input.featureRequest}`);

      const cfg = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
      const adapter = createVsCodeHostAdapter(
        workspaceRoot,
        outputChannel,
        {
          devOrg: options.input.devOrg,
          baseBranch: options.input.baseBranch,
          maxToolCallsPerAgent: cfg?.budgets?.maxToolCallsPerAgent,
          maxAgentTurns: cfg?.budgets?.maxAgentTurns,
          toolInvocationToken: options.toolInvocationToken,
        },
        token
      );

      await runHarnessPipeline(options.input.featureRequest, adapter);
      return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(adapter.getTranscript() || "Bille's Agent Harness pipeline completed."),
      ]);
    },
  });

  const runCommand = vscode.commands.registerCommand(PIPELINE_COMMAND_ID, async () => {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      vscode.window.showErrorMessage('Please open a Salesforce DX project folder first.');
      return;
    }

    const featureRequest = await vscode.window.showInputBox({
      title: "Bille's Agent Harness: Run Feature Pipeline",
      prompt: 'Describe the Salesforce feature or change you want to build:',
      ignoreFocusOut: true,
    });
    if (!featureRequest || !featureRequest.trim()) {
      return;
    }

    const testPhaseChoice = await vscode.window.showQuickPick(
      ['Run tests (Developer + Tester)', 'Skip tests (--skip-tests)'],
      { title: 'Test Phase Mode', placeHolder: 'Choose whether to run Tester swarm & Apex tests', ignoreFocusOut: true }
    );
    if (!testPhaseChoice) {
      return;
    }
    const skipTests = testPhaseChoice.startsWith('Skip');

    outputChannel.show(true);
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Bille's Agent Harness",
        cancellable: true,
      },
      async (progress, token) => {
        const cfg = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
        const adapter = createVsCodeHostAdapter(
          workspaceRoot,
          outputChannel,
          {
            progressReporter: progress,
            skipTests,
            maxToolCallsPerAgent: cfg?.budgets?.maxToolCallsPerAgent,
            maxAgentTurns: cfg?.budgets?.maxAgentTurns,
          },
          token
        );
        await runHarnessPipeline(featureRequest.trim(), adapter);
      }
    );
  });

  const openUiCommand = vscode.commands.registerCommand(OPEN_UI_COMMAND_ID, async () => {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
      vscode.window.showErrorMessage('Please open a Salesforce DX project folder first.');
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'billesVisualUi',
      "Bille's Agent Harness",
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    const savedTheme = await loadSavedTheme().catch(() => undefined);
    panel.webview.html = getUiHtml('vscode', savedTheme);

    let activeAdapter: WebUiHostAdapter | undefined;
    let activeAbortController: AbortController | undefined;
    let activeModelOverride: string | undefined;
    let isRunning = false;
    const cts = new vscode.CancellationTokenSource();

    const respondRpc = (requestId: unknown, status: number, body: Record<string, unknown>) => {
      if (typeof requestId === 'string' && requestId) {
        void panel.webview.postMessage({ type: 'rpc_response', requestId, status, body });
      }
    };

    const sharedApiCtx = {
      getWorkspaceRoot: () => workspaceRoot,
      getModelOverride: () => activeModelOverride,
      setModelOverride: (next: string | undefined) => {
        activeModelOverride = next;
      },
      broadcast: (event: Record<string, unknown>) => {
        void panel.webview.postMessage(event);
      },
    };

    panel.onDidDispose(() => {
      activeAbortController?.abort();
      activeAdapter?.cancelAllGates();
      cts.cancel();
      cts.dispose();
    });

    panel.webview.onDidReceiveMessage(async (msg: Record<string, unknown>) => {
      if (msg.action === 'ready') {
        const [orgs, gitRepo, specs, qualityConfig, latestEvalReport] = await Promise.all([
          listAuthenticatedOrgs(workspaceRoot).catch(() => []),
          isGitRepo(workspaceRoot).catch(() => false),
          listSpecSessions(workspaceRoot).catch(() => []),
          loadHarnessConfig(workspaceRoot).catch(() => ({ reviewer: { qualityTools: [] } })),
          loadLatestEvalReport(workspaceRoot),
        ]);
        const [branches, currentBranch] = gitRepo
          ? await Promise.all([
              listGitBranches(workspaceRoot).catch(() => []),
              getCurrentBranch(workspaceRoot).catch(() => undefined),
            ])
          : [[], undefined];
        void panel.webview.postMessage({
          type: 'context',
          workspaceRoot,
          orgs,
          branches,
          currentBranch,
          specs,
          qualityConfig,
          evalScenarios: getEvalScenariosMeta(),
          latestEvalReport,
        });
        return;
      }

      if (msg.action === 'rpc') {
        const method = typeof msg.method === 'string' ? msg.method : 'GET';
        const endpoint = typeof msg.endpoint === 'string' ? msg.endpoint : '';
        const body =
          msg.body && typeof msg.body === 'object' && !Array.isArray(msg.body)
            ? (msg.body as Record<string, unknown>)
            : {};
        try {
          const result = await dispatchSharedHarnessApi(method, endpoint, body, sharedApiCtx);
          if (result) {
            respondRpc(msg.requestId, result.status, result.body);
          } else {
            respondRpc(msg.requestId, 404, { error: `Unsupported RPC route: ${method} ${endpoint}` });
          }
        } catch (err: unknown) {
          respondRpc(msg.requestId, 500, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (msg.action === 'view_spec' || msg.action === 'loadSpec') {
        const specId = String(msg.specId ?? msg.id ?? '');
        const spec = await loadSpecSession(workspaceRoot, specId).catch(() => undefined);
        if (spec) {
          void panel.webview.postMessage({ type: 'spec_loaded', spec });
        }
        respondRpc(msg.requestId, spec ? 200 : 404, { spec });
        return;
      }

      if (msg.action === 'delete_spec' || msg.action === 'deleteSpec') {
        const specId = String(msg.specId ?? msg.id ?? '');
        const deleted = await deleteSpecSession(workspaceRoot, specId).catch(() => false);
        const specs = await listSpecSessions(workspaceRoot).catch(() => []);
        void panel.webview.postMessage({ type: 'specs_updated', specs });
        respondRpc(msg.requestId, deleted ? 200 : 404, { deleted, specs });
        return;
      }

      if (msg.action === 'get_config') {
        const config = await loadHarnessConfig(workspaceRoot).catch(() => ({ reviewer: { qualityTools: [] } }));
        void panel.webview.postMessage({ type: 'config_loaded', config });
        respondRpc(msg.requestId, 200, { config, modelOverride: activeModelOverride });
        return;
      }

      if (msg.action === 'save_config' || msg.action === 'saveConfig') {
        try {
          const config = await saveHarnessConfig(workspaceRoot, msg.config);
          if ('modelOverride' in msg) {
            activeModelOverride =
              typeof msg.modelOverride === 'string' && msg.modelOverride.trim()
                ? msg.modelOverride.trim()
                : undefined;
          }
          void panel.webview.postMessage({ type: 'config_loaded', config });
          respondRpc(msg.requestId, 200, { config, modelOverride: activeModelOverride });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(message);
          respondRpc(msg.requestId, 400, { error: message });
        }
        return;
      }

      if (msg.action === 'updateImprovement') {
        try {
          const result = await dispatchSharedHarnessApi(
            'PATCH',
            '/api/improvements',
            {
              id: msg.id,
              status: msg.status,
              rejectionNote: msg.rejectionNote,
            },
            sharedApiCtx
          );
          if (result) {
            respondRpc(msg.requestId, result.status, result.body);
          }
        } catch (err: unknown) {
          respondRpc(msg.requestId, 500, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (msg.action === 'cancel') {
        activeAbortController?.abort();
        activeAdapter?.cancelAllGates();
        return;
      }

      if (msg.action === 'gate') {
        activeAdapter?.resolveGate(String(msg.gateId ?? ''), msg.value);
        return;
      }

      if (msg.action === 'run_eval' && !isRunning) {
        const scenarioIds = Array.isArray(msg.scenarioIds)
          ? msg.scenarioIds.map((x) => String(x).trim()).filter(Boolean)
          : undefined;
        const reqProvider = typeof msg.provider === 'string' && msg.provider.trim() ? msg.provider.trim() : undefined;
        const reqModel =
          typeof msg.modelOverride === 'string' && msg.modelOverride.trim() ? msg.modelOverride.trim() : undefined;
        const cfg = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
        const resolvedProvider = resolveProviderName(reqProvider, cfg?.provider);

        isRunning = true;
        void panel.webview.postMessage({
          type: 'eval_started',
          scenarioIds: scenarioIds ?? getEvalScenariosMeta().map((s) => s.id),
          provider: resolvedProvider,
        });

        const baseVsCodeAdapter = createVsCodeHostAdapter(
          workspaceRoot,
          outputChannel,
          {
            maxToolCallsPerAgent: cfg?.budgets?.maxToolCallsPerAgent,
            maxAgentTurns: cfg?.budgets?.maxAgentTurns,
          },
          cts.token
        );

        runEvalSuite({
          scenarioIds,
          provider: resolvedProvider,
          modelOverride: reqModel,
          outputDir: path.join(workspaceRoot, '.harness', 'evals'),
          ...(resolvedProvider === 'copilot'
            ? {
                completionDriverFactory: () => (messages, tools, tier, meta) =>
                  baseVsCodeAdapter.generateCompletion(messages, tools, tier, meta),
              }
            : {}),
          onProgress: (message) => void panel.webview.postMessage({ type: 'eval_progress', message }),
        })
          .then(({ report, markdownPath, jsonPath }) => {
            void panel.webview.postMessage({
              type: 'eval_finished',
              success: true,
              report,
              markdownPath,
              jsonPath,
            });
          })
          .catch((err: unknown) => {
            void panel.webview.postMessage({
              type: 'eval_finished',
              success: false,
              error: err instanceof Error ? err.message : String(err),
            });
          })
          .finally(() => {
            isRunning = false;
          });
        return;
      }

      if (msg.action === 'theme') {
        const theme =
          msg.theme === 'light' || msg.theme === 'dark' || msg.theme === 'cyberpunk' ? msg.theme : undefined;
        if (theme) {
          await saveSavedTheme(theme).catch(() => {});
        }
        return;
      }

      if (msg.action === 'start' && !isRunning) {
        const resumeSpecId =
          typeof msg.resumeSpecId === 'string' && msg.resumeSpecId.trim() ? msg.resumeSpecId.trim() : undefined;
        const featureRequest = String(msg.featureRequest ?? '').trim();
        if (!featureRequest && !resumeSpecId) {
          return;
        }

        const attachedFiles: AttachedContextFile[] = Array.isArray(msg.attachedFiles)
          ? msg.attachedFiles
              .filter(
                (f): f is { name: string; content: string } =>
                  Boolean(f && typeof f === 'object' && typeof (f as any).name === 'string' && typeof (f as any).content === 'string')
              )
              .map((f) => ({ name: f.name, content: f.content }))
          : [];

        const flowMode = msg.flowMode !== undefined ? normalizeFlowMode(msg.flowMode) : undefined;
        const agentRole = normalizeAgentRole(msg.agentRole);
        const devOrg = typeof msg.devOrg === 'string' && msg.devOrg.trim() ? msg.devOrg.trim() : undefined;
        const baseBranch =
          typeof msg.baseBranch === 'string' && msg.baseBranch.trim() ? msg.baseBranch.trim() : undefined;
        const skipTests = Boolean(msg.skipTests);
        const reqProvider = typeof msg.provider === 'string' && msg.provider.trim() ? msg.provider.trim() : undefined;

        isRunning = true;
        activeAbortController = new AbortController();
        const cfg = await loadHarnessConfig(workspaceRoot).catch(() => undefined);
        const resolvedProvider = resolveProviderName(reqProvider, cfg?.provider);
        const postEvent = (ev: unknown) => void panel.webview.postMessage(ev);
        const { usageTracker, providerCallbacks } = createRunTelemetryWiring(cfg, postEvent);
        const baseVsCodeAdapter = createVsCodeHostAdapter(
          workspaceRoot,
          outputChannel,
          {
            maxToolCallsPerAgent: cfg?.budgets?.maxToolCallsPerAgent,
            maxAgentTurns: cfg?.budgets?.maxAgentTurns,
            skipTests,
            onModelSelected: (m) => postEvent({ type: 'model_used', ...m }),
            onUsage: (u) => {
              const summary = usageTracker.recordUsage(u);
              postEvent({ type: 'workflow_usage', usage: summary });
            },
            onContextWindow: (breakdown) => postEvent({ type: 'context_window', breakdown }),
          },
          cts.token
        );

        const directProvider =
          resolvedProvider !== 'copilot'
            ? createUnifiedLlmProvider({
                provider: resolvedProvider,
                tierModels: cfg?.models,
                maxAgentTurns: cfg?.budgets?.maxAgentTurns,
                ...providerCallbacks,
              })
            : undefined;

        const completionDriver = directProvider
          ? directProvider
          : (messages: ChatMessage[], tools: ToolDefinition[], tier: 'fast' | 'standard' | 'reasoning', meta?: CompletionMeta) =>
              baseVsCodeAdapter.generateCompletion(messages, tools, tier, meta);

        const coordinated = launchCoordinatedRun(
          {
            workspaceRoot,
            featureRequest,
            flowMode,
            agentRole,
            resumeSpecId,
            attachedFiles,
            devOrg,
            baseBranch,
            skipTests,
            harnessConfig: cfg,
            abortSignal: activeAbortController.signal,
            emitEvent: postEvent,
            completionDriver,
            externalToolsProvider: () => baseVsCodeAdapter.getExternalTools?.() ?? [],
            onFinished: async () => {
              isRunning = false;
              activeAdapter = undefined;
              activeAbortController = undefined;
              await directProvider?.dispose().catch(() => {});
            },
          },
          usageTracker
        );
        activeAdapter = coordinated.adapter;
      }
    });
  });

  context.subscriptions.push(outputChannel, lmTool, runCommand, openUiCommand);
}

export function deactivate() {}
