import * as vscode from 'vscode';
import { ChatMessage, IdeHostAdapter, ToolDefinition } from '../../core/hostAdapter';
import { runSalesforceSddPipeline } from '../../core/sfSddOrchestrator';

export function activate(context: vscode.ExtensionContext) {
  const participant = vscode.chat.createChatParticipant(
    'sdd-agent-harness.sf-sdd',
    async (request, _ctx, stream, token) => {
      const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!workspaceRoot) {
        stream.markdown('Please open a Salesforce DX project folder first.');
        return;
      }

      const adapter: IdeHostAdapter = {
        workspaceRoot,
        streamText: (md) => stream.markdown(md),
        reportProgress: (status) => stream.progress(status),
        requestApproval: async (title, description) => {
          const choice = await vscode.window.showInformationMessage(
            `${title}: ${description}`,
            { modal: true },
            'Approve'
          );
          return choice === 'Approve';
        },
        promptInput: async (title, prompt, options) => {
          if (options?.choices && options.choices.length > 0) {
            const customLabel = 'Enter custom value...';
            const items = options.allowCustom ? [...options.choices, customLabel] : options.choices;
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
            value: options?.defaultValue,
            ignoreFocusOut: true,
          });
          if (!value || !value.trim()) {
            throw new Error(`No value provided for "${title}".`);
          }
          return value.trim();
        },
        getExternalTools: () =>
          vscode.lm.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: (t.inputSchema as Record<string, unknown>) ?? {},
            execute: async (args) => {
              const res = await vscode.lm.invokeTool(
                t.name,
                { input: args as object, toolInvocationToken: undefined },
                token
              );
              return res.content;
            },
          })),
        generateCompletion: async (messages: ChatMessage[], tools: ToolDefinition[], tier) => {
          const family = tier === 'fast' ? 'gpt-4o-mini' : 'claude-sonnet-4';
          const [model] = await vscode.lm.selectChatModels({ vendor: 'copilot', family });
          const activeModel = model ?? (await vscode.lm.selectChatModels({ vendor: 'copilot' }))[0];
          if (!activeModel) {
            throw new Error('No Copilot language model available.');
          }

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

          while (true) {
            const response = await activeModel.sendRequest(lmMessages, { tools: lmTools }, token);
            let text = '';
            const calls: vscode.LanguageModelToolCallPart[] = [];

            for await (const part of response.stream) {
              if (part instanceof vscode.LanguageModelTextPart) text += part.value;
              else if (part instanceof vscode.LanguageModelToolCallPart) calls.push(part);
            }

            if (calls.length === 0) return text;

            lmMessages.push(vscode.LanguageModelChatMessage.Assistant(calls));
            const results: vscode.LanguageModelToolResultPart[] = [];

            for (const call of calls) {
              const tool = tools.find((t) => t.name === call.name);
              const out = tool ? await tool.execute(call.input) : { error: `Unknown tool: ${call.name}` };
              results.push(
                new vscode.LanguageModelToolResultPart(call.callId, [
                  new vscode.LanguageModelTextPart(typeof out === 'string' ? out : JSON.stringify(out)),
                ])
              );
            }
            lmMessages.push(vscode.LanguageModelChatMessage.User(results));
          }
        },
      };

      await runSalesforceSddPipeline(request.prompt, adapter);
    }
  );

  context.subscriptions.push(participant);
}

export function deactivate() {}
