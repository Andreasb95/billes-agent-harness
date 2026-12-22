import type {
  ModelRoutingConfig,
  RoutingFlowMode,
  RoutingValidationIssue,
} from '../../../config/schemas/modelRoutingConfig';
import type { RoutingDecision } from '../../../core/modelRouter';
import type { AvailableModelMetadata } from '../../../providers/providerFactory';

export interface RoutingConfigResponse {
  config: ModelRoutingConfig;
  availableModels: AvailableModelMetadata[];
}

export interface SimulateRoutingRequest {
  profile: string;
  role: string;
  attemptNumber: number;
  estimatedTokens: number;
  flowMode?: RoutingFlowMode;
  config?: ModelRoutingConfig;
}

export interface RoutingApiError extends Error {
  issues?: RoutingValidationIssue[];
  status?: number;
}

export interface RoutingApiClient {
  fetchRoutingConfig: () => Promise<RoutingConfigResponse>;
  saveRoutingConfig: (config: ModelRoutingConfig) => Promise<{ config: ModelRoutingConfig }>;
  simulateRouting: (payload: SimulateRoutingRequest) => Promise<{ decision: RoutingDecision }>;
}

export async function fetchRoutingConfig(): Promise<RoutingConfigResponse> {
  const res = await fetch('/api/routing/config');
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error(errBody?.error || `HTTP ${res.status}`);
  }
  return (await res.json()) as RoutingConfigResponse;
}

export async function saveRoutingConfig(
  config: ModelRoutingConfig
): Promise<{ config: ModelRoutingConfig }> {
  const res = await fetch('/api/routing/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.error || `HTTP ${res.status}`) as RoutingApiError;
    err.status = res.status;
    if (Array.isArray(body?.issues)) {
      err.issues = body.issues as RoutingValidationIssue[];
    }
    throw err;
  }
  return body as { config: ModelRoutingConfig };
}

export async function simulateRouting(
  payload: SimulateRoutingRequest
): Promise<{ decision: RoutingDecision }> {
  const res = await fetch('/api/routing/simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error || `HTTP ${res.status}`);
  }
  return body as { decision: RoutingDecision };
}

export const defaultRoutingApiClient: RoutingApiClient = {
  fetchRoutingConfig,
  saveRoutingConfig,
  simulateRouting,
};
