import * as readline from 'node:readline';
import { loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { buildCodebaseFingerprint } from '../../core/codebaseFingerprint';
import { runLocalMetadataPreflightGate } from '../../core/gates/localMetadataPreflightGate';
import { runSalesforceValidationGate } from '../../core/gates/salesforceValidationGate';
import { listSpecSessions } from '../../core/specStore';
import { assertNotProductionOrg, isProductionOrg, listAuthenticatedOrgs } from '../../tools/sfCliTool';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, defaultWorkspace: string) => Promise<unknown>;
}

const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'billes_get_config',
    description: 'Read the active harness.config.json (orgStrategy, provider, validation, sandbox, budgets).',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string', description: 'Optional workspace root path' },
      },
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      return loadHarnessConfig(root);
    },
  },
  {
    name: 'billes_fingerprint',
    description: 'Inspect the Salesforce codebase fingerprint (mocking framework, triggers, SObjects, conventions).',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string', description: 'Optional workspace root path' },
      },
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      return buildCodebaseFingerprint(root);
    },
  },
  {
    name: 'billes_preflight',
    description: 'Run fast local XML & companion -meta.xml pre-flight checks on Salesforce files.',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Workspace-relative file paths to validate',
        },
        requireCompanionMeta: { type: 'boolean', default: true },
        workspaceRoot: { type: 'string' },
      },
      required: ['files'],
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      const files = Array.isArray(args.files) ? args.files.map(String) : [];
      return runLocalMetadataPreflightGate(root, files, {
        requireCompanionMeta: args.requireCompanionMeta !== false,
      });
    },
  },
  {
    name: 'billes_list_orgs',
    description: 'List authenticated Salesforce orgs and mark which ones are blocked Production/Dev Hub orgs.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
      },
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      const orgs = await listAuthenticatedOrgs(root);
      return {
        orgs: orgs.map((o) => ({
          ...o,
          isProduction: isProductionOrg(o),
          deployAllowed: !isProductionOrg(o),
        })),
      };
    },
  },
  {
    name: 'billes_validate',
    description:
      'Run scoped Salesforce CLI dry-run validation (sf project deploy validate) against a non-production org.',
    inputSchema: {
      type: 'object',
      properties: {
        targetOrg: { type: 'string', description: 'Non-production Salesforce org alias or username' },
        sourceDirs: { type: 'array', items: { type: 'string' } },
        testClasses: { type: 'array', items: { type: 'string' } },
        testLevel: { type: 'string', enum: ['RunSpecifiedTests', 'RunLocalTests'] },
        minCoveragePct: { type: 'number' },
        requiredApexClasses: { type: 'array', items: { type: 'string' } },
        requiredTriggerNames: { type: 'array', items: { type: 'string' } },
        workspaceRoot: { type: 'string' },
      },
      required: ['targetOrg'],
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      const targetOrg = String(args.targetOrg ?? '');
      await assertNotProductionOrg(root, targetOrg);
      return runSalesforceValidationGate(root, targetOrg, {
        sourceDirs: Array.isArray(args.sourceDirs) ? args.sourceDirs.map(String) : undefined,
        testClasses: Array.isArray(args.testClasses) ? args.testClasses.map(String) : undefined,
        testLevel: args.testLevel === 'RunLocalTests' ? 'RunLocalTests' : 'RunSpecifiedTests',
        minCoveragePct: typeof args.minCoveragePct === 'number' ? args.minCoveragePct : 75,
        requiredApexClasses: Array.isArray(args.requiredApexClasses) ? args.requiredApexClasses.map(String) : undefined,
        requiredTriggerNames: Array.isArray(args.requiredTriggerNames) ? args.requiredTriggerNames.map(String) : undefined,
      });
    },
  },
  {
    name: 'billes_list_specs',
    description: 'List saved SDD specification sessions and their current stage/status.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
      },
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      return listSpecSessions(root);
    },
  },
];

/**
 * Handles a single MCP JSON-RPC 2.0 request and returns a response object (or null for notifications).
 */
export async function handleMcpRequest(
  req: JsonRpcRequest,
  defaultWorkspace: string
): Promise<Record<string, unknown> | null> {
  if (req.id === undefined || req.id === null) {
    return null;
  }

  try {
    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'billes-agent-harness', version: '0.1.0' },
        },
      };
    }

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id: req.id, result: {} };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          tools: MCP_TOOLS.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          })),
        },
      };
    }

    if (req.method === 'tools/call') {
      const params = req.params ?? {};
      const toolName = String(params.name ?? '');
      const toolArgs = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<
        string,
        unknown
      >;
      const tool = MCP_TOOLS.find((t) => t.name === toolName);
      if (!tool) {
        return {
          jsonrpc: '2.0',
          id: req.id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` },
        };
      }
      const out = await tool.handler(toolArgs, defaultWorkspace);
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      jsonrpc: '2.0',
      id: req.id,
      result: {
        isError: true,
        content: [{ type: 'text', text: message }],
      },
    };
  }
}

/**
 * Starts the stdio MCP server so Antigravity or other MCP clients can invoke harness gates & tools directly.
 */
export async function startMcpServer(defaultWorkspace: string): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      const resp = await handleMcpRequest(req, defaultWorkspace);
      if (resp) {
        process.stdout.write(JSON.stringify(resp) + '\n');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Parse error';
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: msg } }) + '\n'
      );
    }
  }
}
