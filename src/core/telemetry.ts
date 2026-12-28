import * as crypto from 'node:crypto';
import { IdeHostAdapter, ToolDefinition } from './hostAdapter';

export class PipelineAbortedError extends Error {
  constructor(message = 'Pipeline aborted by user.') {
    super(message);
    this.name = 'PipelineAbortedError';
  }
}

export function assertNotAborted(adapter: IdeHostAdapter): void {
  if (adapter.signal?.aborted) {
    throw new PipelineAbortedError();
  }
}

export interface OtlpAttributeValue {
  stringValue?: string;
  intValue?: string;
  doubleValue?: number;
  boolValue?: boolean;
}

export interface OtlpKeyValue {
  key: string;
  value: OtlpAttributeValue;
}

export interface OtlpSpanPayload {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpKeyValue[];
  status: {
    code: 1 | 2;
    message?: string;
  };
}

export interface OtelExporterOptions {
  otlpEndpoint?: string;
  otlpHeaders?: Record<string, string>;
  serviceName?: string;
  traceId?: string;
  fetchImpl?: typeof fetch;
}

export interface GenAiCompletionSpanInput {
  system?: string;
  model?: string;
  role: string;
  packageId?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  durationMs?: number;
}

export interface GenAiToolSpanInput {
  toolName: string;
  role: string;
  packageId?: string;
  summary?: string;
  startMs: number;
  endMs: number;
  isError?: boolean;
  errorMessage?: string;
}

function toNanoString(epochMs: number): string {
  return (BigInt(Math.round(epochMs)) * 1_000_000n).toString();
}

function strAttr(key: string, val: string): OtlpKeyValue {
  return { key, value: { stringValue: val } };
}

function intAttr(key: string, val: number): OtlpKeyValue {
  return { key, value: { intValue: String(Math.round(val)) } };
}

function inferGenAiSystemFromModel(model?: string, explicitSystem?: string): string {
  if (explicitSystem) return explicitSystem;
  const m = (model ?? '').toLowerCase();
  if (m.startsWith('claude')) return 'anthropic';
  if (m.startsWith('gpt') || m.startsWith('o1') || m.startsWith('o3') || m.startsWith('o4')) return 'openai';
  if (m.startsWith('gemini')) return 'gemini';
  return 'github.copilot';
}

function normalizeOtlpTracesUrl(rawEndpoint: string): string {
  const trimmed = rawEndpoint.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/v1/traces')) {
    return trimmed;
  }
  return `${trimmed}/v1/traces`;
}

/**
 * Dependency-free OpenTelemetry GenAI OTLP/HTTP JSON span exporter (`v1/traces`).
 * Emits standard `gen_ai.*` semantic attributes whenever `OTEL_EXPORTER_OTLP_ENDPOINT`
 * or `telemetry.otlpEndpoint` is configured.
 */
export class OtelGenAiExporter {
  public readonly traceId: string;
  public readonly rootSpanId: string;
  private readonly endpointUrl?: string;
  private readonly headers: Record<string, string>;
  private readonly serviceName: string;
  private readonly fetchFn: typeof fetch;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly exportedSpans: OtlpSpanPayload[] = [];

  constructor(options?: OtelExporterOptions) {
    const rawEndpoint = options?.otlpEndpoint?.trim() || process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
    this.endpointUrl = rawEndpoint ? normalizeOtlpTracesUrl(rawEndpoint) : undefined;
    this.headers = options?.otlpHeaders ?? {};
    this.serviceName =
      options?.serviceName?.trim() ||
      process.env.OTEL_SERVICE_NAME?.trim() ||
      'billes-agent-harness';
    this.traceId = options?.traceId ?? crypto.randomBytes(16).toString('hex');
    this.rootSpanId = crypto.randomBytes(8).toString('hex');
    this.fetchFn = options?.fetchImpl ?? fetch;
  }

  isEnabled(): boolean {
    return Boolean(this.endpointUrl);
  }

  getEndpointUrl(): string | undefined {
    return this.endpointUrl;
  }

  getRecordedSpans(): OtlpSpanPayload[] {
    return [...this.exportedSpans];
  }

  private enqueueExport(span: OtlpSpanPayload): void {
    if (!this.endpointUrl) return;
    this.exportedSpans.push(span);

    const body = JSON.stringify({
      resourceSpans: [
        {
          resource: {
            attributes: [strAttr('service.name', this.serviceName)],
          },
          scopeSpans: [
            {
              scope: {
                name: 'billes-agent-harness.genai',
                version: '0.1.0',
              },
              spans: [span],
            },
          ],
        },
      ],
    });

    const task = this.fetchFn(this.endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.headers,
      },
      body,
      signal: AbortSignal.timeout(5_000),
    })
      .then(() => {})
      .catch(() => {})
      .finally(() => {
        this.inFlight.delete(task);
      });

    this.inFlight.add(task);
  }

  recordCompletionSpan(input: GenAiCompletionSpanInput): void {
    if (!this.endpointUrl) return;
    const now = Date.now();
    const startMs = now - Math.max(1, input.durationMs ?? 10);
    const system = inferGenAiSystemFromModel(input.model, input.system);
    const model = input.model ?? 'unknown';

    const attributes: OtlpKeyValue[] = [
      strAttr('gen_ai.system', system),
      strAttr('gen_ai.operation.name', 'chat'),
      strAttr('gen_ai.request.model', model),
      strAttr('gen_ai.agent.role', input.role),
      intAttr('gen_ai.usage.input_tokens', input.inputTokens ?? 0),
      intAttr('gen_ai.usage.output_tokens', input.outputTokens ?? 0),
    ];
    if (input.cacheReadTokens !== undefined) {
      attributes.push(intAttr('gen_ai.usage.cache_read_input_tokens', input.cacheReadTokens));
    }
    if (input.cacheWriteTokens !== undefined) {
      attributes.push(intAttr('gen_ai.usage.cache_creation_input_tokens', input.cacheWriteTokens));
    }
    if (input.packageId) {
      attributes.push(strAttr('billes.package_id', input.packageId));
    }

    this.enqueueExport({
      traceId: this.traceId,
      spanId: crypto.randomBytes(8).toString('hex'),
      parentSpanId: this.rootSpanId,
      name: `chat ${model}`,
      kind: 3, // SPAN_KIND_CLIENT
      startTimeUnixNano: toNanoString(startMs),
      endTimeUnixNano: toNanoString(now),
      attributes,
      status: { code: 1 },
    });
  }

  recordToolSpan(input: GenAiToolSpanInput): void {
    if (!this.endpointUrl) return;
    const attributes: OtlpKeyValue[] = [
      strAttr('gen_ai.operation.name', 'execute_tool'),
      strAttr('gen_ai.tool.name', input.toolName),
      strAttr('gen_ai.agent.role', input.role),
    ];
    if (input.packageId) {
      attributes.push(strAttr('billes.package_id', input.packageId));
    }
    if (input.summary) {
      attributes.push(strAttr('billes.tool.summary', input.summary));
    }

    this.enqueueExport({
      traceId: this.traceId,
      spanId: crypto.randomBytes(8).toString('hex'),
      parentSpanId: this.rootSpanId,
      name: `execute_tool ${input.toolName}`,
      kind: 1, // SPAN_KIND_INTERNAL
      startTimeUnixNano: toNanoString(input.startMs),
      endTimeUnixNano: toNanoString(Math.max(input.startMs + 1, input.endMs)),
      attributes,
      status: input.isError
        ? { code: 2, ...(input.errorMessage ? { message: input.errorMessage } : {}) }
        : { code: 1 },
    });
  }

  async flush(): Promise<void> {
    if (this.inFlight.size === 0) return;
    await Promise.all(Array.from(this.inFlight));
  }
}

let activeGlobalOtelExporter: OtelGenAiExporter | undefined;

export function setGlobalOtelExporter(exporter: OtelGenAiExporter | undefined): void {
  activeGlobalOtelExporter = exporter;
}

export function getActiveOtelExporter(): OtelGenAiExporter | undefined {
  if (activeGlobalOtelExporter) {
    return activeGlobalOtelExporter;
  }
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()) {
    return new OtelGenAiExporter();
  }
  return undefined;
}

let toolCallCounter = 0;

function summarizeToolArgs(toolName: string, args: unknown): string {
  if (!args || typeof args !== 'object') {
    return toolName;
  }
  const obj = args as Record<string, unknown>;
  if (typeof obj.path === 'string') {
    if (toolName === 'read_project_file' && (typeof obj.startLine === 'number' || typeof obj.endLine === 'number')) {
      return `${obj.path} (L${obj.startLine ?? 1}-${obj.endLine ?? 'end'})`;
    }
    if (toolName === 'edit_project_file' && Array.isArray(obj.hunks)) {
      return `${obj.path} (${obj.hunks.length} edit${obj.hunks.length === 1 ? '' : 's'})`;
    }
    if (toolName === 'fast_apply_file' && typeof obj.instruction === 'string' && obj.instruction.trim()) {
      return `${obj.path} — ${obj.instruction.trim().slice(0, 60)}`;
    }
    return obj.path;
  }
  if (typeof obj.filePath === 'string') {
    return obj.filePath;
  }
  if (typeof obj.pattern === 'string') {
    const dir = typeof obj.directory === 'string' && obj.directory ? ` in ${obj.directory}` : '';
    return `"${obj.pattern.slice(0, 50)}"${dir}`;
  }
  if (typeof obj.directory === 'string') {
    return obj.directory || '.';
  }
  if (typeof obj.skillName === 'string') {
    return typeof obj.subPath === 'string' && obj.subPath ? `${obj.skillName}/${obj.subPath}` : obj.skillName;
  }
  if (typeof obj.operation === 'string') {
    const extra =
      typeof obj.sobject === 'string'
        ? ` ${obj.sobject}`
        : typeof obj.sourceDir === 'string'
          ? ` ${obj.sourceDir}`
          : '';
    return `${obj.operation}${extra}`;
  }
  if (typeof obj.toolId === 'string') {
    return obj.toolId;
  }
  if (typeof obj.query === 'string') {
    return obj.query.slice(0, 60);
  }
  return toolName;
}

export function wrapToolsWithTelemetry(
  adapter: IdeHostAdapter,
  role: string,
  tools: ToolDefinition[],
  packageId?: string,
  otelExporter?: OtelGenAiExporter
): ToolDefinition[] {
  const effectiveOtel = otelExporter ?? getActiveOtelExporter();
  if (!adapter.onToolActivity && !adapter.signal && !effectiveOtel?.isEnabled()) {
    return tools;
  }

  return tools.map((tool) => ({
    ...tool,
    execute: async (args: unknown) => {
      assertNotAborted(adapter);
      const id = `tool-${++toolCallCounter}`;
      const summary = summarizeToolArgs(tool.name, args);
      const start = Date.now();
      adapter.onToolActivity?.({
        id,
        role,
        packageId,
        toolName: tool.name,
        summary,
        status: 'running',
        timestamp: new Date().toISOString(),
      });

      try {
        const result = await tool.execute(args);
        const end = Date.now();
        adapter.onToolActivity?.({
          id,
          role,
          packageId,
          toolName: tool.name,
          summary,
          status: 'done',
          durationMs: end - start,
          timestamp: new Date().toISOString(),
        });
        effectiveOtel?.recordToolSpan({
          toolName: tool.name,
          role,
          packageId,
          summary,
          startMs: start,
          endMs: end,
          isError: false,
        });
        return result;
      } catch (err: unknown) {
        const end = Date.now();
        adapter.onToolActivity?.({
          id,
          role,
          packageId,
          toolName: tool.name,
          summary,
          status: 'error',
          durationMs: end - start,
          timestamp: new Date().toISOString(),
        });
        effectiveOtel?.recordToolSpan({
          toolName: tool.name,
          role,
          packageId,
          summary,
          startMs: start,
          endMs: end,
          isError: true,
          errorMessage: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    },
  }));
}
