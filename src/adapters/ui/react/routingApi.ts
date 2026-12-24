import type {
  ModelRoutingConfig,
  RoutingFlowMode,
  RoutingValidationIssue,
} from '../../../config/schemas/modelRoutingConfig';
import type { RoutingDecision } from '../../../core/modelRouter';
import type { AvailableModelMetadata } from '../../../providers/providerFactory';
import { fetchFromHost } from './transport';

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
  const data = await fetchFromHost<RoutingConfigResponse>('/api/routing/config');
  if (!data) {
    throw new Error('Failed to load routing configuration.');
  }
  return data;
}

export async function saveRoutingConfig(
  config: ModelRoutingConfig
): Promise<{ config: ModelRoutingConfig }> {
  try {
    const data = await fetchFromHost<{ config: ModelRoutingConfig }>('/api/routing/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config }),
    });
    if (!data) {
      throw new Error('Failed to save routing configuration.');
    }
    return data;
  } catch (err: unknown) {
    throw err as RoutingApiError;
  }
}

export async function simulateRouting(
  payload: SimulateRoutingRequest
): Promise<{ decision: RoutingDecision }> {
  const data = await fetchFromHost<{ decision: RoutingDecision }>('/api/routing/simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!data) {
    throw new Error('Failed to simulate model routing.');
  }
  return data;
}

export const defaultRoutingApiClient: RoutingApiClient = {
  fetchRoutingConfig,
  saveRoutingConfig,
  simulateRouting,
};
