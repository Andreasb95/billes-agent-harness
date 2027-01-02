import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { SddRole } from '../../config/agentPolicies';
import { loadHarnessConfig } from '../../config/schemas/qualityConfig';
import { listStepCheckpoints } from '../../core/checkpointStore';
import { buildCodebaseFingerprint } from '../../core/codebaseFingerprint';
import { analyzeFeatureBlastRadius, formatBlastRadiusForPrompt } from '../../core/dependencyGraph';
import { runLocalMetadataPreflightGate } from '../../core/gates/localMetadataPreflightGate';
import { runSalesforceValidationGate } from '../../core/gates/salesforceValidationGate';
import { listRollbackSnapshots } from '../../core/rollbackSnapshot';
import { listSpecSessions, loadSpecSession } from '../../core/specStore';
import { readRoleMd } from '../../core/stages/pipelineHelpers';
import { getLegacyRepoHarnessDir, getProjectDataDir } from '../../core/harnessPaths';
import { loadLatestEvalReport } from '../../evals/evalRunner';
import {
  MAX_HTTP_BODY_BYTES,
  PayloadTooLargeError,
  extractAuthToken,
  isLoopbackHost,
  readBoundedBody,
  timingSafeEqualToken,
  validateLocalRequestOriginAndHost,
} from '../shared/httpSecurity';
import { assertNotProductionOrg, isProductionOrg, listAuthenticatedOrgs } from '../../tools/sfCliTool';
import { fetchOrgLimits } from '../../tools/sfOrgUtils';
import { loadSfdxProjectInfo } from '../../utils/sfdxProject';

export const MCP_LATEST_PROTOCOL_VERSION = '2025-06-18';
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

let cachedServerVersion: string | undefined;

function getMcpServerVersion(): string {
  if (cachedServerVersion !== undefined) {
    return cachedServerVersion;
  }
  const candidateDirs: string[] = [];
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    candidateDirs.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  candidateDirs.push(process.cwd());

  for (const candidate of candidateDirs) {
    const pkgPath = path.join(candidate, 'package.json');
    if (!fsSync.existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(fsSync.readFileSync(pkgPath, 'utf-8')) as {
        name?: string;
        version?: string;
      };
      if (pkg.name === 'billes-agent-harness' && typeof pkg.version === 'string' && pkg.version.trim()) {
        cachedServerVersion = pkg.version.trim();
        return cachedServerVersion;
      }
    } catch {
      // ignore malformed package.json
    }
  }

  cachedServerVersion = '0.1.0';
  return cachedServerVersion;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

interface McpToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
  handler: (args: Record<string, unknown>, defaultWorkspace: string) => Promise<unknown>;
}

const SDD_PROMPT_ROLES: Array<{ role: SddRole; title: string; description: string }> = [
  {
    role: 'business-developer',
    title: 'SDD Stage 1: Business Developer',
    description: 'Translates a stakeholder Salesforce request into an authoritative ArchitectBrief JSON specification.',
  },
  {
    role: 'architect',
    title: 'SDD Stage 2: Solution Architect',
    description: 'Designs a conflict-free parallel SwarmPlan respecting mocking patterns, triggers, and blast radius.',
  },
  {
    role: 'developer',
    title: 'SDD Stage 3: Salesforce Developer',
    description: 'Implements scoped production Salesforce metadata/Apex/Flows/LWC/Agentforce without @IsTest classes.',
  },
  {
    role: 'tester',
    title: 'SDD Stage 4: Salesforce Tester',
    description: 'Authors unit tests using modern Assert.* and codebase mocking, verifying Acceptance Criteria.',
  },
  {
    role: 'reviewer',
    title: 'SDD Stage 5: Critical Code Reviewer',
    description: 'Audits diffs, security/FLS/sharing, bulkification, and static analysis findings.',
  },
  {
    role: 'deploy-manager',
    title: 'SDD Stage 6: Deploy Manager',
    description: 'Executes scoped Salesforce deployment exclusively to a human-approved non-production org.',
  },
];

const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'billes_get_config',
    title: 'Get Harness Configuration',
    description: 'Read the active harness.config.json (orgStrategy, provider, validation, sandbox, budgets).',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string', description: 'Optional workspace root path' },
      },
    },
    annotations: {
      title: 'Get Harness Configuration',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      return loadHarnessConfig(root);
    },
  },
  {
    name: 'billes_fingerprint',
    title: 'Inspect Salesforce Codebase Fingerprint',
    description: 'Inspect the Salesforce codebase fingerprint (mocking framework, triggers, SObjects, Atlas index, conventions).',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string', description: 'Optional workspace root path' },
      },
    },
    annotations: {
      title: 'Inspect Salesforce Codebase Fingerprint',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      return buildCodebaseFingerprint(root);
    },
  },
  {
    name: 'billes_preflight',
    title: 'Run Local Metadata & Agentforce Pre-Flight',
    description: 'Run fast local XML, Agentforce GenAi*, and companion -meta.xml pre-flight checks on Salesforce files.',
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
    annotations: {
      title: 'Run Local Metadata & Agentforce Pre-Flight',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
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
    title: 'List Authenticated Salesforce Orgs',
    description: 'List authenticated Salesforce orgs and mark which ones are blocked Production/Dev Hub orgs.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
      },
    },
    annotations: {
      title: 'List Authenticated Salesforce Orgs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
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
    title: 'Run Dry-Run Salesforce Validation Gate',
    description:
      'Run scoped Salesforce CLI dry-run validation (sf project deploy validate) against a non-production org. Requires explicit worked-on sourceDirs (never falls back to force-app).',
    inputSchema: {
      type: 'object',
      properties: {
        targetOrg: { type: 'string', description: 'Non-production Salesforce org alias or username' },
        sourceDirs: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Required list of worked-on file or component paths to validate (never bare force-app).',
        },
        testClasses: { type: 'array', items: { type: 'string' } },
        testLevel: { type: 'string', enum: ['RunSpecifiedTests', 'RunLocalTests'] },
        minCoveragePct: { type: 'number' },
        requiredApexClasses: { type: 'array', items: { type: 'string' } },
        requiredTriggerNames: { type: 'array', items: { type: 'string' } },
        workspaceRoot: { type: 'string' },
      },
      required: ['targetOrg', 'sourceDirs'],
    },
    annotations: {
      title: 'Run Dry-Run Salesforce Validation Gate',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      const targetOrg = String(args.targetOrg ?? '');
      const sourceDirs = Array.isArray(args.sourceDirs)
        ? args.sourceDirs.map((s) => String(s).trim()).filter(Boolean)
        : [];
      if (sourceDirs.length === 0) {
        throw new Error(
          'VALIDATION BLOCKED: sourceDirs is required and must contain at least one worked-on file (refusing to fall back to a package root directory).'
        );
      }
      const sfdxInfo = await loadSfdxProjectInfo(root);
      const blockedRoots = new Set<string>([
        'force-app',
        ...sfdxInfo.packageDirs.map((d) =>
          d.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+|\/+$/g, '')
        ),
      ]);
      const matchedRoot = sourceDirs
        .map((s) => s.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+|\/+$/g, ''))
        .find((norm) => norm === '' || norm === '.' || blockedRoots.has(norm));
      if (matchedRoot !== undefined) {
        throw new Error(
          `VALIDATION BLOCKED: Refusing to validate the entire "${matchedRoot || '.'}" package directory. Pass only the specific worked-on files in sourceDirs.`
        );
      }
      await assertNotProductionOrg(root, targetOrg);
      return runSalesforceValidationGate(root, targetOrg, {
        sourceDirs,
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
    title: 'List Saved SDD Spec Sessions',
    description: 'List saved SDD specification sessions and their current stage/status.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
      },
    },
    annotations: {
      title: 'List Saved SDD Spec Sessions',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      return listSpecSessions(root);
    },
  },
  {
    name: 'billes_blast_radius',
    title: 'Analyze Metadata Blast Radius',
    description:
      'Analyze local Salesforce metadata dependency graph and blast radius (callers, triggers, flows, validation rules, permission sets, impacted test classes) for feature hints.',
    inputSchema: {
      type: 'object',
      properties: {
        hints: {
          type: 'array',
          items: { type: 'string' },
          description: 'Component names, SObjects, or feature text hints to analyze blast radius for.',
        },
        devOrg: {
          type: 'string',
          description: 'Optional non-production Salesforce org alias or username for Tooling API enrichment.',
        },
        workspaceRoot: { type: 'string' },
      },
      required: ['hints'],
    },
    annotations: {
      title: 'Analyze Metadata Blast Radius',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      const hints = Array.isArray(args.hints) ? args.hints.map((h) => String(h).trim()).filter(Boolean) : [];
      const devOrg = typeof args.devOrg === 'string' && args.devOrg.trim() ? args.devOrg.trim() : undefined;
      const blast = await analyzeFeatureBlastRadius(root, hints, devOrg);
      const formatted = formatBlastRadiusForPrompt(blast);
      return {
        ...blast,
        formatted,
      };
    },
  },
  {
    name: 'billes_org_limits',
    title: 'Inspect Salesforce Org Limits',
    description:
      'Fetch Salesforce org governor and storage limits via sf CLI and evaluate health warnings and critical thresholds.',
    inputSchema: {
      type: 'object',
      properties: {
        targetOrg: {
          type: 'string',
          description: 'Salesforce org alias or username to inspect limits for.',
        },
        workspaceRoot: { type: 'string' },
      },
      required: ['targetOrg'],
    },
    annotations: {
      title: 'Inspect Salesforce Org Limits',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      const targetOrg = typeof args.targetOrg === 'string' ? args.targetOrg.trim() : '';
      if (!targetOrg) {
        throw new Error('targetOrg is required.');
      }
      return fetchOrgLimits(targetOrg, root);
    },
  },
  {
    name: 'billes_list_checkpoints',
    title: 'List SDD Step Checkpoints',
    description: 'List saved deterministic step checkpoints for a given SDD SpecSession ID.',
    inputSchema: {
      type: 'object',
      properties: {
        specId: {
          type: 'string',
          description: 'SpecSession ID to list step checkpoints for.',
        },
        workspaceRoot: { type: 'string' },
      },
      required: ['specId'],
    },
    annotations: {
      title: 'List SDD Step Checkpoints',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      const specId = typeof args.specId === 'string' ? args.specId.trim() : '';
      if (!specId) {
        throw new Error('specId is required.');
      }
      const checkpoints = await listStepCheckpoints(root, specId);
      return {
        specId,
        count: checkpoints.length,
        checkpoints,
      };
    },
  },
  {
    name: 'billes_list_rollback_snapshots',
    title: 'List Rollback Snapshots',
    description: 'List saved pre-deploy rollback snapshot manifests for the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceRoot: { type: 'string' },
      },
    },
    annotations: {
      title: 'List Rollback Snapshots',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    handler: async (args, defaultWorkspace) => {
      const root = typeof args.workspaceRoot === 'string' && args.workspaceRoot ? args.workspaceRoot : defaultWorkspace;
      const snapshots = await listRollbackSnapshots(root);
      return {
        count: snapshots.length,
        snapshots,
      };
    },
  },
];

function negotiateProtocolVersion(requested?: unknown): string {
  if (typeof requested === 'string' && (MCP_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return MCP_LATEST_PROTOCOL_VERSION;
}

async function listMcpResources(defaultWorkspace: string): Promise<
  Array<{ uri: string; name: string; description: string; mimeType: string }>
> {
  const resources: Array<{ uri: string; name: string; description: string; mimeType: string }> = [];

  const specs = await listSpecSessions(defaultWorkspace).catch(() => []);
  for (const s of specs) {
    resources.push({
      uri: `billes://specs/${s.id}`,
      name: `SpecSession: ${s.featureTitle}`,
      description: `SDD SpecSession ${s.id} (${s.status} / ${s.currentStage})`,
      mimeType: 'application/json',
    });
    if (s.briefApproved) {
      resources.push({
        uri: `billes://specs/${s.id}/brief`,
        name: `ArchitectBrief: ${s.featureTitle}`,
        description: `Approved Business Developer ArchitectBrief for ${s.id}`,
        mimeType: 'application/json',
      });
    }
  }

  const handoffsDir = getProjectDataDir(defaultWorkspace, 'handoffs');
  const legacyHandoffsDir = getLegacyRepoHarnessDir(defaultWorkspace, 'handoffs');
  const seenHandoffs = new Set<string>();
  for (const dir of [handoffsDir, legacyHandoffsDir]) {
    const handoffFiles = await fs.readdir(dir).catch(() => [] as string[]);
    for (const file of handoffFiles) {
      if (!file.endsWith('.md') || seenHandoffs.has(file)) continue;
      seenHandoffs.add(file);
      const specId = file.slice(0, -'.md'.length);
      resources.push({
        uri: `billes://handoffs/${specId}`,
        name: `PR / Copado Handoff Pack (${specId})`,
        description: `Markdown PR & Copado deployment handoff pack (${file})`,
        mimeType: 'text/markdown',
      });
    }
  }

  const latestEval = await loadLatestEvalReport(defaultWorkspace);
  if (latestEval) {
    resources.push({
      uri: 'billes://evals/latest',
      name: 'Latest Evaluation Scorecard',
      description: `Latest Bille's Agent Harness benchmark evaluation report (${latestEval.timestamp})`,
      mimeType: 'application/json',
    });
  }

  return resources;
}

async function readMcpResource(
  uri: string,
  defaultWorkspace: string
): Promise<{ uri: string; mimeType: string; text: string }> {
  const briefMatch = uri.match(/^billes:\/\/specs\/([a-zA-Z0-9_-]+)\/brief$/);
  if (briefMatch) {
    const session = await loadSpecSession(defaultWorkspace, briefMatch[1]);
    if (!session.brief) {
      throw new Error(`No ArchitectBrief stored on SpecSession "${briefMatch[1]}".`);
    }
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(session.brief),
    };
  }

  const specMatch = uri.match(/^billes:\/\/specs\/([a-zA-Z0-9_-]+)$/);
  if (specMatch) {
    const session = await loadSpecSession(defaultWorkspace, specMatch[1]);
    const { transcript: _transcript, routingDecisions: _routingDecisions, ...leanSession } = session;
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(leanSession),
    };
  }

  const handoffMatch = uri.match(/^billes:\/\/handoffs\/([a-zA-Z0-9_-]+)$/);
  if (handoffMatch) {
    const userFilePath = getProjectDataDir(defaultWorkspace, 'handoffs', `${handoffMatch[1]}.md`);
    const legacyFilePath = getLegacyRepoHarnessDir(defaultWorkspace, 'handoffs', `${handoffMatch[1]}.md`);
    const md = await fs.readFile(userFilePath, 'utf-8').catch(() => fs.readFile(legacyFilePath, 'utf-8'));
    return {
      uri,
      mimeType: 'text/markdown',
      text: md,
    };
  }

  if (uri === 'billes://evals/latest') {
    const latestEval = await loadLatestEvalReport(defaultWorkspace);
    if (!latestEval) {
      throw new Error('No evaluation scorecard found in .harness/evals/.');
    }
    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(latestEval),
    };
  }

  throw new Error(`Resource not found: ${uri}`);
}

/**
 * Handles a single MCP JSON-RPC 2.0 request and returns a response object (or null for notifications).
 */
export async function handleMcpRequest(
  req: JsonRpcRequest,
  defaultWorkspace: string
): Promise<Record<string, unknown> | null> {
  if (req.id === undefined || req.id === null || req.method?.startsWith('notifications/')) {
    return null;
  }

  try {
    if (req.method === 'initialize') {
      const protocolVersion = negotiateProtocolVersion(req.params?.protocolVersion);
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: { name: 'billes-agent-harness', version: getMcpServerVersion() },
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
          tools: MCP_TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
            name,
            title,
            description,
            inputSchema,
            annotations,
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
          content: [{ type: 'text', text: JSON.stringify(out) }],
          structuredContent: out && typeof out === 'object' && !Array.isArray(out) ? out : { result: out },
        },
      };
    }

    if (req.method === 'resources/list') {
      const resources = await listMcpResources(defaultWorkspace);
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: { resources },
      };
    }

    if (req.method === 'resources/templates/list') {
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          resourceTemplates: [
            {
              uriTemplate: 'billes://specs/{specId}',
              name: 'SDD SpecSession JSON',
              mimeType: 'application/json',
            },
            {
              uriTemplate: 'billes://specs/{specId}/brief',
              name: 'Approved ArchitectBrief JSON',
              mimeType: 'application/json',
            },
            {
              uriTemplate: 'billes://handoffs/{specId}',
              name: 'PR / Copado Handoff Markdown',
              mimeType: 'text/markdown',
            },
          ],
        },
      };
    }

    if (req.method === 'resources/read') {
      const uri = String(req.params?.uri ?? '');
      if (!uri) {
        return {
          jsonrpc: '2.0',
          id: req.id,
          error: { code: -32602, message: 'Missing required parameter: uri' },
        };
      }
      try {
        const content = await readMcpResource(uri, defaultWorkspace);
        return {
          jsonrpc: '2.0',
          id: req.id,
          result: { contents: [content] },
        };
      } catch (resErr: unknown) {
        const msg = resErr instanceof Error ? resErr.message : String(resErr);
        return {
          jsonrpc: '2.0',
          id: req.id,
          error: { code: -32002, message: msg },
        };
      }
    }

    if (req.method === 'prompts/list') {
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          prompts: SDD_PROMPT_ROLES.map((r) => ({
            name: r.role,
            title: r.title,
            description: r.description,
            arguments: [
              {
                name: 'featureRequest',
                description: 'Optional Salesforce feature request or WorkPackage context',
                required: false,
              },
            ],
          })),
        },
      };
    }

    if (req.method === 'prompts/get') {
      const name = String(req.params?.name ?? '') as SddRole;
      const roleEntry = SDD_PROMPT_ROLES.find((r) => r.role === name);
      if (!roleEntry) {
        return {
          jsonrpc: '2.0',
          id: req.id,
          error: { code: -32602, message: `Unknown SDD role prompt: "${name}"` },
        };
      }
      const promptMd = await readRoleMd(defaultWorkspace, roleEntry.role);
      const argsObj =
        req.params?.arguments && typeof req.params.arguments === 'object'
          ? (req.params.arguments as Record<string, unknown>)
          : {};
      const featureRequest =
        typeof argsObj.featureRequest === 'string' && argsObj.featureRequest.trim()
          ? `\n\n---\nFEATURE / TASK CONTEXT:\n${argsObj.featureRequest.trim()}`
          : '';
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          description: roleEntry.description,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `${promptMd}${featureRequest}`,
              },
            },
          ],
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

export interface McpHttpServerHandle {
  url: string;
  port: number;
  close: () => Promise<void>;
}

/**
 * Starts the MCP 2025-06-18 Streamable HTTP transport server (`POST /mcp`, `GET /mcp`, `DELETE /mcp`).
 */
export async function startMcpHttpServer(
  defaultWorkspace: string,
  options?: { port?: number; host?: string; authToken?: string }
): Promise<McpHttpServerHandle> {
  const host = options?.host ?? '127.0.0.1';
  const requestedPort = options?.port ?? 3333;
  const authToken = options?.authToken?.trim() || process.env.BILLES_MCP_AUTH_TOKEN?.trim() || undefined;
  if (!isLoopbackHost(host) && !authToken) {
    throw new Error(
      `Refusing to bind MCP HTTP server to non-loopback host "${host}" without an auth token. Pass --auth-token or set BILLES_MCP_AUTH_TOKEN.`
    );
  }
  const activeSessions = new Set<string>();
  let actualPort = requestedPort;

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? '/', `http://${host}:${actualPort || 80}`);
    const urlPath = parsedUrl.pathname;

    const originCheck = validateLocalRequestOriginAndHost(req, host, actualPort);
    if (!originCheck.ok) {
      res.writeHead(originCheck.status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: originCheck.error }));
      return;
    }

    if (req.method === 'GET' && urlPath === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status: 'ok', protocolVersion: MCP_LATEST_PROTOCOL_VERSION }));
      return;
    }

    if (authToken) {
      const provided = extractAuthToken(req, parsedUrl);
      if (!provided || !timingSafeEqualToken(provided, authToken)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Unauthorized: missing or invalid Bearer token.' }));
        return;
      }
    }

    if (urlPath !== '/mcp' && urlPath !== '/') {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (typeof sid === 'string') {
        activeSessions.delete(sid);
      }
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET') {
      // Streamable HTTP optional server-initiated notification stream
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(': mcp streamable http ready\n\n');
      req.on('close', () => res.end());
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    let rawBody: string;
    try {
      rawBody = (await readBoundedBody(req, MAX_HTTP_BODY_BYTES)).trim();
    } catch (err: unknown) {
      if (err instanceof PayloadTooLargeError) {
        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: err.message } }));
        return;
      }
      throw err;
    }
    if (!rawBody) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Empty body' } }));
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Parse error';
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: msg } }));
      return;
    }

    let sessionId = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : undefined;
    const requests = Array.isArray(parsed) ? (parsed as JsonRpcRequest[]) : [parsed as JsonRpcRequest];
    if (requests.some((r) => r.method === 'initialize') && !sessionId) {
      sessionId = crypto.randomUUID();
      activeSessions.add(sessionId);
    }

    const responses: Array<Record<string, unknown>> = [];
    for (const item of requests) {
      const out = await handleMcpRequest(item, defaultWorkspace);
      if (out) {
        responses.push(out);
      }
    }

    const baseHeaders: Record<string, string> = {
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
      'MCP-Protocol-Version': MCP_LATEST_PROTOCOL_VERSION,
    };

    if (responses.length === 0) {
      res.writeHead(202, baseHeaders);
      res.end();
      return;
    }

    const accept = String(req.headers.accept ?? '');
    const wantsSseOnly = accept.includes('text/event-stream') && !accept.includes('application/json');
    if (wantsSseOnly) {
      res.writeHead(200, {
        ...baseHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      for (const resp of responses) {
        res.write(`event: message\ndata: ${JSON.stringify(resp)}\n\n`);
      }
      res.end();
      return;
    }

    const payload = Array.isArray(parsed) ? responses : responses[0];
    res.writeHead(200, {
      ...baseHeaders,
      'Content-Type': 'application/json; charset=utf-8',
    });
    res.end(JSON.stringify(payload));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => resolve());
  });

  const addr = server.address();
  actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;

  return {
    url: `http://${host}:${actualPort}/mcp`,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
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
