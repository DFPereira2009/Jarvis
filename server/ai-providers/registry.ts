import type { AiProviderId, AiProviderSummary, ModelInfo, OpenJarvisState } from '../../src/shared/types';
import { NVIDIA_DEFAULT_BASE_URL, NvidiaProviderAdapter } from './nvidia';
import { OpenRouterProviderAdapter } from './openrouter';
import type { AiProviderAdapter } from './types';

let openRouterKeyResolver: (() => string | null) | null = null;
let nvidiaKeyResolver: (() => string | null) | null = null;
let nvidiaBaseUrlResolver: (() => string) | null = null;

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

export function getOpenRouterAdapter(): OpenRouterProviderAdapter {
  return openRouterAdapter;
}

export function getNvidiaAdapter(): NvidiaProviderAdapter {
  return nvidiaAdapter;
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
  const openRouterSummary: AiProviderSummary = {
    id: 'openrouter',
    name: 'OpenRouter (Cloud)',
    kind: 'cloud',
    configured: openRouterAdapter.isConfigured(),
    reachable: openRouterAdapter.getLastReachable(),
    status: openRouterAdapter.isConfigured() ? (openRouterAdapter.getLastReachable() === false ? 'degraded' : 'ready') : 'unconfigured',
    endpoint: 'https://openrouter.ai/api/v1',
    modelsCount: openRouterModels.length,
    keyHint: openRouterAdapter.getKeyHint(),
    capabilities: openRouterAdapter.capabilities,
    lastError: openRouterAdapter.getLastError(),
  };

  const nvidiaModels = state.models.filter((m) => m.provider === 'cloud' && m.providerId === 'nvidia');
  const nvidiaSummary: AiProviderSummary = {
    id: 'nvidia',
    name: 'NVIDIA NIM (Cloud/LAN)',
    kind: 'cloud',
    configured: nvidiaAdapter.isConfigured(),
    reachable: nvidiaAdapter.getLastReachable(),
    status: nvidiaAdapter.isConfigured() ? (nvidiaAdapter.getLastReachable() === false ? 'degraded' : 'ready') : 'unconfigured',
    endpoint: nvidiaAdapter.getBaseUrl(),
    modelsCount: nvidiaModels.length,
    keyHint: nvidiaAdapter.getKeyHint(),
    capabilities: nvidiaAdapter.capabilities,
    lastError: nvidiaAdapter.getLastError(),
  };

  const geminiModels = state.models.filter((m) => m.provider === 'cloud' && m.id.startsWith('gemini-'));
  const geminiSummary: AiProviderSummary = {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'cloud',
    configured: geminiConfigured,
    reachable: geminiConfigured ? true : null,
    status: geminiConfigured ? 'ready' : 'unconfigured',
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
