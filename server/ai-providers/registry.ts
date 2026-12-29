import type { AiProviderId, AiProviderSummary, ModelInfo, OpenJarvisState } from '../../src/shared/types';
import { MAGNITUDE_DEFAULT_BASE_URL, MagnitudeProviderAdapter } from './magnitude';
import { NVIDIA_DEFAULT_BASE_URL, NvidiaProviderAdapter } from './nvidia';
import { OpenRouterProviderAdapter } from './openrouter';
import type { AiProviderAdapter } from './types';

let openRouterKeyResolver: (() => string | null) | null = null;
let nvidiaKeyResolver: (() => string | null) | null = null;
let nvidiaBaseUrlResolver: (() => string) | null = null;
let magnitudeBaseUrlResolver: (() => string) | null = null;

export function setOpenRouterSecretResolver(resolver: () => string | null): void {
  openRouterKeyResolver = resolver;
  openRouterAdapter = new OpenRouterProviderAdapter({
    getApiKey: () => (openRouterKeyResolver ? openRouterKeyResolver() : null),
  });
}

export function setNvidiaSecretResolver(resolver: () => string | null): void {
  nvidiaKeyResolver = resolver;
  rebuildNvidiaAdapter();
}

export function setNvidiaBaseUrlResolver(resolver: () => string): void {
  nvidiaBaseUrlResolver = resolver;
  rebuildNvidiaAdapter();
}

export function setMagnitudeBaseUrlResolver(resolver: () => string): void {
  magnitudeBaseUrlResolver = resolver;
  magnitudeAdapter = new MagnitudeProviderAdapter({
    getBaseUrl: () =>
      magnitudeBaseUrlResolver ? magnitudeBaseUrlResolver() : process.env.MAGNITUDE_BASE_URL || MAGNITUDE_DEFAULT_BASE_URL,
  });
}

function rebuildNvidiaAdapter(): void {
  nvidiaAdapter = new NvidiaProviderAdapter({
    getApiKey: () => (nvidiaKeyResolver ? nvidiaKeyResolver() : null),
    getBaseUrl: () => (nvidiaBaseUrlResolver ? nvidiaBaseUrlResolver() : NVIDIA_DEFAULT_BASE_URL),
  });
}

let openRouterAdapter = new OpenRouterProviderAdapter({
  getApiKey: () => (openRouterKeyResolver ? openRouterKeyResolver() : null),
});

let nvidiaAdapter = new NvidiaProviderAdapter({
  getApiKey: () => (nvidiaKeyResolver ? nvidiaKeyResolver() : null),
  getBaseUrl: () => (nvidiaBaseUrlResolver ? nvidiaBaseUrlResolver() : NVIDIA_DEFAULT_BASE_URL),
});

let magnitudeAdapter = new MagnitudeProviderAdapter({
  getBaseUrl: () =>
    magnitudeBaseUrlResolver ? magnitudeBaseUrlResolver() : process.env.MAGNITUDE_BASE_URL || MAGNITUDE_DEFAULT_BASE_URL,
});

export function getOpenRouterAdapter(): OpenRouterProviderAdapter {
  return openRouterAdapter;
}

export function getNvidiaAdapter(): NvidiaProviderAdapter {
  return nvidiaAdapter;
}

export function getMagnitudeAdapter(): MagnitudeProviderAdapter {
  return magnitudeAdapter;
}

export function getCloudProviderAdapter(providerId: 'openrouter' | 'nvidia'): AiProviderAdapter {
  return providerId === 'openrouter' ? openRouterAdapter : nvidiaAdapter;
}

export function createCustomOpenRouterAdapter(options: {
  apiKey: string | null;
  baseUrl?: string;
}): OpenRouterProviderAdapter {
  return new OpenRouterProviderAdapter({
    getApiKey: () => options.apiKey,
    baseUrl: options.baseUrl,
  });
}

export function createCustomNvidiaAdapter(options: {
  apiKey: string | null;
  baseUrl?: string;
}): NvidiaProviderAdapter {
  return new NvidiaProviderAdapter({
    getApiKey: () => options.apiKey,
    getBaseUrl: () => options.baseUrl || NVIDIA_DEFAULT_BASE_URL,
  });
}

export function createCustomMagnitudeAdapter(options: {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): MagnitudeProviderAdapter {
  return new MagnitudeProviderAdapter({
    getBaseUrl: () => options.baseUrl || MAGNITUDE_DEFAULT_BASE_URL,
    fetchImpl: options.fetchImpl,
  });
}

export function syncCloudProviderModelsIntoState(
  draft: OpenJarvisState,
  providerId: 'openrouter' | 'nvidia',
  discoveredModels: ModelInfo[]
): void {
  const checkedAt = new Date().toISOString();
  draft.models = draft.models.filter(
    (m) => !(m.provider === 'cloud' && m.providerId === providerId)
  );
  const decorated = discoveredModels.map((m) => ({
    ...m,
    provider: 'cloud' as const,
    providerId,
    source: 'cloud' as const,
    lastCheckedAt: checkedAt,
  }));
  draft.models.push(...decorated);
}

export function listProviderSummaries(params: {
  state: OpenJarvisState;
  geminiConfigured: boolean;
  geminiKeyHint?: string | null;
}): AiProviderSummary[] {
  const { state, geminiConfigured, geminiKeyHint } = params;
  const ollamaModels = state.models.filter((m) => m.provider === 'ollama' && m.installed);
  const ollamaStatus = state.routingConfig.lastOllamaStatus ?? 'unprobed';

  const ollamaSummary: AiProviderSummary = {
    id: 'ollama',
    name: 'Ollama (Local)',
    kind: 'local',
    configured: true,
    reachable:
      ollamaStatus === 'running' ? true : ollamaStatus === 'offline' ? false : null,
    status:
      ollamaStatus === 'running'
        ? 'ready'
        : ollamaStatus === 'offline'
          ? 'offline'
          : 'unconfigured',
    endpoint: state.routingConfig.ollamaUrl,
    modelsCount: ollamaModels.length,
    capabilities: {
      chat: true,
      streaming: true,
      vision: true,
      tools: true,
      modelDiscovery: true,
      customEndpoint: true,
    },
  };

  const openRouterModels = state.models.filter((m) => m.provider === 'cloud' && m.providerId === 'openrouter');
  const openRouterBase = openRouterAdapter.getSummary();
  const openRouterSummary: AiProviderSummary = {
    ...openRouterBase,
    name: 'OpenRouter (Cloud)',
    modelsCount: openRouterModels.length || openRouterBase.modelsCount,
  };

  const nvidiaModels = state.models.filter((m) => m.provider === 'cloud' && m.providerId === 'nvidia');
  const nvidiaBase = nvidiaAdapter.getSummary();
  const nvidiaSummary: AiProviderSummary = {
    ...nvidiaBase,
    name: 'NVIDIA NIM (Cloud/LAN)',
    modelsCount: nvidiaModels.length || nvidiaBase.modelsCount,
  };

  const geminiModels = state.models.filter((m) => m.provider === 'cloud' && m.id.startsWith('gemini-'));
  const geminiSummary: AiProviderSummary = {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'cloud',
    configured: geminiConfigured,
    reachable: null,
    status: geminiConfigured ? 'configured_untested' : 'unconfigured',
    endpoint: 'https://generativelanguage.googleapis.com',
    modelsCount: geminiModels.length,
    keyHint: geminiKeyHint,
    capabilities: {
      chat: true,
      streaming: true,
      vision: true,
      tools: true,
      modelDiscovery: true,
      customEndpoint: false,
    },
  };

  return [ollamaSummary, openRouterSummary, nvidiaSummary, geminiSummary];
}

export interface LocalRuntimeCoexistenceAssessment {
  status: 'ok' | 'caution' | 'high_pressure';
  ollamaRunning: boolean;
  magnitudeRunning: boolean;
  totalRamGb: number;
  availableRamGb: number;
  vramGb: number;
  recommendation: string;
  warnings: string[];
}

/**
 * Pure resource-coordination guard for running Ollama and Magnitude simultaneously.
 * Never fabricates RAM/VRAM measurements — evaluates strictly the caller-supplied snapshot.
 */
export function evaluateLocalRuntimeCoexistence(params: {
  ollamaRunning: boolean;
  magnitudeRunning: boolean;
  totalRamGb: number;
  availableRamGb: number;
  vramGb: number;
}): LocalRuntimeCoexistenceAssessment {
  const warnings: string[] = [];
  const totalRamGb = Math.max(0, Number(params.totalRamGb) || 0);
  const availableRamGb = Math.max(0, Number(params.availableRamGb) || 0);
  const vramGb = Math.max(0, Number(params.vramGb) || 0);

  if (params.ollamaRunning && params.magnitudeRunning) {
    warnings.push(
      'Ollama and Magnitude are both reachable locally. Running large models concurrently can exhaust VRAM and system RAM.'
    );
    if (availableRamGb > 0 && availableRamGb < 6) {
      warnings.push(
        `Low available system RAM (${availableRamGb.toFixed(1)} GB). Unload idle Ollama models or pause one runtime before starting heavy inference.`
      );
      return {
        status: 'high_pressure',
        ollamaRunning: true,
        magnitudeRunning: true,
        totalRamGb,
        availableRamGb,
        vramGb,
        recommendation: 'Run only one local inference runtime at a time on this memory budget.',
        warnings,
      };
    }
    if (vramGb > 0 && vramGb <= 12) {
      warnings.push(
        `Detected ${vramGb.toFixed(1)} GB GPU VRAM. Prefer one active GPU-backed model at a time (or let Magnitude offload experts to RAM/SSD).`
      );
    }
    return {
      status: 'caution',
      ollamaRunning: true,
      magnitudeRunning: true,
      totalRamGb,
      availableRamGb,
      vramGb,
      recommendation: 'Use Ollama for quick daily models and unload idle models before switching to large Magnitude MoE sessions.',
      warnings,
    };
  }

  if (params.magnitudeRunning && availableRamGb > 0 && availableRamGb < 4) {
    warnings.push(
      `Only ${availableRamGb.toFixed(1)} GB RAM currently free. Tiered RAM/SSD offloading may page heavily.`
    );
    return {
      status: 'caution',
      ollamaRunning: params.ollamaRunning,
      magnitudeRunning: true,
      totalRamGb,
      availableRamGb,
      vramGb,
      recommendation: 'Close unused heavy apps before loading a large sparse MoE model in Magnitude.',
      warnings,
    };
  }

  return {
    status: 'ok',
    ollamaRunning: params.ollamaRunning,
    magnitudeRunning: params.magnitudeRunning,
    totalRamGb,
    availableRamGb,
    vramGb,
    recommendation: params.magnitudeRunning
      ? 'Magnitude is reachable locally without runtime contention with Ollama.'
      : params.ollamaRunning
        ? 'Ollama is active. Magnitude is optional and can remain stopped until needed.'
        : 'Neither local inference runtime is currently running.',
    warnings,
  };
}
