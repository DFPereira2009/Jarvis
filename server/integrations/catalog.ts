import type {
  IntegrationCatalogCategory,
  IntegrationCatalogEntry,
  IntegrationCatalogResponse,
  IntegrationCatalogStatus,
  IntegrationTestResult,
  OpenJarvisState,
  SearchProviderConfig,
  SearchProviderId,
} from '../../src/shared/types';
import { getMagnitudeAdapter, getNvidiaAdapter, getOpenRouterAdapter } from '../ai-providers/registry';
import { maskKeyHint } from '../ai-providers/types';
import { probeOllamaServer } from '../ai';
import type { ConfigManager } from '../config/config-manager';
import type { SecretStore } from '../config/secret-store';
import type { McpManager } from '../mcp/manager';
import type { SearchProviderRegistry } from '../research/providers';

interface PlannedIntegrationDef {
  id: string;
  name: string;
  category: IntegrationCatalogCategory;
  description: string;
  capabilities: string[];
  docsNote: string;
}

export const PLANNED_INTEGRATIONS: ReadonlyArray<PlannedIntegrationDef> = [
  {
    id: 'planned-discord',
    name: 'Discord',
    category: 'messaging',
    description: 'Bot notifications, channel summaries, and approval-gated replies.',
    capabilities: ['Read channels', 'Send alerts', 'Slash commands'],
    docsNote: 'Not yet implemented. Requires a Discord bot token and OAuth invite flow.',
  },
  {
    id: 'planned-telegram',
    name: 'Telegram',
    category: 'messaging',
    description: 'Mobile alerts and remote command forwarding with user verification.',
    capabilities: ['Push alerts', 'Two-way chat'],
    docsNote: 'Not yet implemented. Requires Telegram Bot API integration.',
  },
  {
    id: 'planned-whatsapp',
    name: 'WhatsApp',
    category: 'messaging',
    description: 'Incoming message alerts and confirmation-gated outbound replies.',
    capabilities: ['Message summaries', 'Draft replies'],
    docsNote: 'Not yet implemented. Requires WhatsApp Business Cloud API credentials.',
  },
  {
    id: 'planned-gmail',
    name: 'Gmail',
    category: 'productivity',
    description: 'Search threads, summarize unread mail, and draft replies.',
    capabilities: ['Search mail', 'Summarize threads', 'Draft replies'],
    docsNote: 'Not yet implemented. Requires Google OAuth 2.0 setup.',
  },
  {
    id: 'planned-google-calendar',
    name: 'Google Calendar',
    category: 'productivity',
    description: 'Read daily schedule and propose time blocks or reminders.',
    capabilities: ['List events', 'Check availability'],
    docsNote: 'Not yet implemented. Requires Google OAuth 2.0 setup.',
  },
  {
    id: 'planned-google-drive',
    name: 'Google Drive',
    category: 'productivity',
    description: 'Search and summarize documents with read-only scopes.',
    capabilities: ['Search files', 'Read docs'],
    docsNote: 'Not yet implemented. Requires Google OAuth 2.0 setup.',
  },
  {
    id: 'planned-github',
    name: 'GitHub',
    category: 'development',
    description: 'Inspect repositories, pull requests, workflows, and issues.',
    capabilities: ['Read repos', 'PR review', 'Issue tracking'],
    docsNote: 'Not yet implemented. Requires GitHub OAuth or fine-grained token integration.',
  },
  {
    id: 'planned-gitlab',
    name: 'GitLab',
    category: 'development',
    description: 'Browse merge requests, pipelines, and project issues.',
    capabilities: ['Read MRs', 'Pipeline status'],
    docsNote: 'Not yet implemented. Requires GitLab OAuth integration.',
  },
  {
    id: 'planned-spotify',
    name: 'Spotify',
    category: 'media',
    description: 'Playback control and now-playing context for voice commands.',
    capabilities: ['Now playing', 'Playback controls'],
    docsNote: 'Not yet implemented. Requires Spotify OAuth 2.0 PKCE setup.',
  },
  {
    id: 'planned-youtube',
    name: 'YouTube',
    category: 'media',
    description: 'Search videos, inspect metadata, and summarize captions.',
    capabilities: ['Search videos', 'Read metadata'],
    docsNote: 'Not yet implemented. Requires YouTube Data API adapter.',
  },
  {
    id: 'planned-home-assistant',
    name: 'Home Assistant',
    category: 'automation',
    description: 'Monitor sensors and run approval-gated smart-home actions.',
    capabilities: ['Read sensors', 'Trigger scenes'],
    docsNote: 'Not yet implemented. Requires Home Assistant long-lived token & LAN endpoint.',
  },
  {
    id: 'planned-n8n',
    name: 'n8n',
    category: 'automation',
    description: 'Trigger external workflow webhooks with payload inspection.',
    capabilities: ['List workflows', 'Trigger webhooks'],
    docsNote: 'Not yet implemented. Requires n8n instance URL and webhook signing.',
  },
  {
    id: 'planned-dataforseo',
    name: 'DataForSEO (OpenSEO optional)',
    category: 'web_research',
    description: 'Optional BYO API integration for live SERP rank tracking, search volume, backlinks, and AI visibility.',
    capabilities: ['Keyword volume', 'Backlink profiles', 'Rank tracking'],
    docsNote: 'Requires paid BYO DataForSEO API key. Jarvis local HTML SEO auditor, keyword density, and competitor comparison work free without it.',
  },
];

const STATUS_LABELS: Record<IntegrationCatalogStatus, string> = {
  connected: 'Connected',
  needs_setup: 'Needs Setup',
  available: 'Available',
  unverified: 'Unverified',
  error: 'Error',
  planned: 'Planned',
};

const RESEARCH_SECRET_KEYS: Partial<Record<SearchProviderId, string>> = {
  langsearch: 'langsearchApiKey',
  brave: 'braveApiKey',
  tavily: 'tavilyApiKey',
  searxng: 'searxngToken',
};

const RESEARCH_ENV_VARS: Partial<Record<SearchProviderId, string>> = {
  langsearch: 'LANGSEARCH_API_KEY',
  brave: 'BRAVE_SEARCH_API_KEY',
  tavily: 'TAVILY_API_KEY',
  searxng: 'SEARXNG_TOKEN',
};

const RESEARCH_DESCRIPTIONS: Record<SearchProviderId, string> = {
  langsearch: 'Neural web search and semantic reranking via REST API or hosted MCP.',
  brave: 'Independent web search index with freshness filters and low latency.',
  tavily: 'AI-oriented web search returning clean snippets and source relevance.',
  searxng: 'Self-hosted privacy-respecting metasearch engine over your configured URL.',
  wikipedia: 'Public encyclopedia lookup for evergreen topics (no API key required).',
};

const RESEARCH_CAPS: Record<SearchProviderId, string[]> = {
  langsearch: ['Web search', 'Freshness filter', 'Full text / highlights', 'REST & MCP'],
  brave: ['Web search', 'Freshness filter', 'Low latency'],
  tavily: ['Web search', 'Clean snippets', 'Source scoring'],
  searxng: ['Self-hosted', 'Private search', 'Custom endpoint'],
  wikipedia: ['Free lookup', 'Evergreen reference', 'No API key'],
};

export interface IntegrationCatalogDeps {
  getState: () => OpenJarvisState;
  configManager: ConfigManager;
  secretStore: SecretStore;
  searchRegistry: SearchProviderRegistry;
  mcpManager: McpManager;
  isExternalAuthorized: () => boolean;
}

/**
 * Runtime-verified status cache for Gemini so we never claim "Connected"
 * merely because an API key string exists in SecretStore or process.env.
 */
const geminiVerifyCache: {
  status: 'unknown' | 'ok' | 'error';
  lastCheckedAt: string | null;
  lastError: string | null;
} = {
  status: 'unknown',
  lastCheckedAt: null,
  lastError: null,
};

function getSecretStatus(secretStore: SecretStore, secretKey: string, envVar?: string): {
  configured: boolean;
  hint: string | null;
  updatedAt: string | null;
} {
  const stored = secretStore.getSecret(secretKey);
  if (stored && stored.trim()) {
    const meta = secretStore.listMetadata().find((k) => k.key === secretKey);
    return {
      configured: true,
      hint: maskKeyHint(stored),
      updatedAt: meta?.updatedAt ?? null,
    };
  }
  const fromEnv = envVar ? process.env[envVar] : undefined;
  if (fromEnv && fromEnv.trim()) {
    return {
      configured: true,
      hint: `${maskKeyHint(fromEnv)} (env)`,
      updatedAt: null,
    };
  }
  return { configured: false, hint: null, updatedAt: null };
}

function mapSearchProviderStatus(
  provider: SearchProviderConfig,
  externalAuthorized: boolean
): { status: IntegrationCatalogStatus; detail: string } {
  if (!provider.configured) {
    return {
      status: 'needs_setup',
      detail:
        provider.id === 'searxng'
          ? 'Enter a valid SearXNG URL and save to enable.'
          : `Add ${provider.envVarName ?? 'API key'} to enable this provider.`,
    };
  }
  if (!externalAuthorized) {
    return {
      status: 'available',
      detail: 'Configured, but external web research is currently disabled in Settings > Security.',
    };
  }
  if (!provider.enabled) {
    return {
      status: 'available',
      detail: 'Configured and disabled. Enable it in Research to include it in fallback search.',
    };
  }
  if (provider.lastStatus === 'healthy') {
    return {
      status: 'connected',
      detail: provider.lastError || 'Live connection check passed.',
    };
  }
  if (provider.lastStatus === 'degraded') {
    return {
      status: 'error',
      detail: provider.lastError || 'Rate limited or temporarily degraded.',
    };
  }
  if (provider.lastStatus === 'unavailable') {
    return {
      status: 'error',
      detail: provider.lastError || 'Last check failed. Verify credentials or endpoint.',
    };
  }
  return {
    status: 'unverified',
    detail: 'Credentials configured. Run Test Connection to verify live access.',
  };
}

export function buildIntegrationCatalog(deps: IntegrationCatalogDeps): IntegrationCatalogResponse {
  const state = deps.getState();
  const cfg = deps.configManager.getConfig();
  const externalAuthorized = deps.isExternalAuthorized();
  const items: IntegrationCatalogEntry[] = [];

  // --- AI Providers (reusing existing adapters, ConfigManager, and SecretStore) ---
  const ollamaModels = state.models.filter((m) => m.provider === 'ollama' && m.installed);
  const ollamaLast = state.routingConfig.lastOllamaStatus;
  let ollamaStatus: IntegrationCatalogStatus = 'unverified';
  let ollamaDetail = 'Run Test Connection to probe local Ollama service.';
  if (ollamaLast === 'running') {
    ollamaStatus = 'connected';
    ollamaDetail = `Local runtime reachable with ${ollamaModels.length} model(s) discovered.`;
  } else if (ollamaLast === 'offline' || ollamaLast === 'error') {
    ollamaStatus = 'error';
    ollamaDetail = state.routingConfig.lastOllamaError || 'Local Ollama service unreachable.';
  }
  items.push({
    id: 'ai-ollama',
    name: 'Ollama (Local AI)',
    category: 'ai_provider',
    description: 'Private on-device inference runtime for local models with zero cloud data transfer.',
    implemented: true,
    connectable: true,
    status: ollamaStatus,
    statusLabel: STATUS_LABELS[ollamaStatus],
    statusDetail: ollamaDetail,
    authType: 'local_service',
    endpoint: cfg.ai.ollamaUrl || state.routingConfig.ollamaUrl,
    endpointConfigKey: 'ollamaUrl',
    endpointEditable: true,
    capabilities: ['Local chat', 'Model discovery', 'Streaming', 'Privacy-first'],
    lastCheckedAt: state.routingConfig.lastOllamaProbeAt ?? null,
    lastError: state.routingConfig.lastOllamaError ?? null,
    canDisconnect: false,
    canTest: true,
    settingsRoute: 'ai',
  });

  // Magnitude (optional external local tiered GPU/RAM/SSD inference runtime)
  const magnitudeAdapter = getMagnitudeAdapter();
  const magnitudeSummary = magnitudeAdapter.getSummary();
  let magnitudeStatus: IntegrationCatalogStatus = 'unverified';
  let magnitudeDetail =
    'Optional external runtime (Apache-2.0). Start Magnitude Desktop or `magnitude serve` on loopback port 10100, then click Test Connection.';
  if (!magnitudeSummary.configured) {
    magnitudeStatus = 'needs_setup';
    magnitudeDetail = magnitudeSummary.lastError || 'Configure a local loopback URL for Magnitude.';
  } else if (magnitudeSummary.reachable === true) {
    magnitudeStatus = 'connected';
    magnitudeDetail = `Magnitude loopback reachable with ${magnitudeSummary.modelsCount} model(s).`;
  } else if (magnitudeSummary.reachable === false) {
    magnitudeStatus = 'available';
    magnitudeDetail = magnitudeSummary.lastError || 'Magnitude is not currently running on loopback port 10100.';
  }
  items.push({
    id: 'ai-magnitude',
    name: 'Magnitude (Local Tiered AI)',
    category: 'ai_provider',
    description: 'Optional external local inference engine (Apache-2.0) supporting GPU/RAM/NVMe-SSD tiered MoE models via /inference/v1.',
    implemented: true,
    connectable: true,
    status: magnitudeStatus,
    statusLabel: STATUS_LABELS[magnitudeStatus],
    statusDetail: magnitudeDetail,
    authType: 'local_service',
    endpoint: magnitudeSummary.endpoint,
    capabilities: ['Local loopback HTTP', 'Streaming', 'Model discovery', 'RAM/VRAM guard'],
    lastCheckedAt: magnitudeSummary.lastCheckedAt,
    lastError: magnitudeSummary.lastError,
    docsNote: 'External optional install — Jarvis never bundles or auto-downloads Magnitude or model weights.',
    canDisconnect: false,
    canTest: true,
    settingsRoute: 'ai',
  });

  // NVIDIA NIM
  const nvidiaSecret = getSecretStatus(deps.secretStore, 'nvidiaApiKey', 'NVIDIA_API_KEY');
  const nvidiaAdapter = getNvidiaAdapter();
  const nvidiaReachable = nvidiaAdapter.getLastReachable();
  let nvidiaStatus: IntegrationCatalogStatus = 'needs_setup';
  let nvidiaDetail = 'Add your NVIDIA API key to unlock NVIDIA NIM cloud models.';
  if (nvidiaSecret.configured) {
    if (nvidiaReachable === true) {
      nvidiaStatus = 'connected';
      nvidiaDetail = 'API connection verified.';
    } else if (nvidiaReachable === false) {
      nvidiaStatus = 'error';
      nvidiaDetail = nvidiaAdapter.getLastError() || 'Last NVIDIA connection check failed.';
    } else {
      nvidiaStatus = 'unverified';
      nvidiaDetail = 'API key saved. Run Test Connection to verify live access.';
    }
  }
  items.push({
    id: 'ai-nvidia',
    name: 'NVIDIA NIM',
    category: 'ai_provider',
    description: 'OpenAI-compatible inference endpoints hosted on NVIDIA Build or custom LAN NIM servers.',
    implemented: true,
    connectable: true,
    status: nvidiaStatus,
    statusLabel: STATUS_LABELS[nvidiaStatus],
    statusDetail: nvidiaDetail,
    authType: 'api_key',
    secretKeyName: 'nvidiaApiKey',
    secretConfigured: nvidiaSecret.configured,
    secretHint: nvidiaSecret.hint,
    endpoint: nvidiaAdapter.getBaseUrl(),
    endpointConfigKey: 'nvidiaBaseUrl',
    endpointEditable: true,
    capabilities: ['Cloud chat', 'Streaming', 'Tool calling', 'Model discovery'],
    lastCheckedAt: nvidiaSecret.updatedAt,
    lastError: nvidiaAdapter.getLastError(),
    canDisconnect: nvidiaSecret.configured,
    canTest: nvidiaSecret.configured,
    settingsRoute: 'ai',
  });

  // OpenRouter
  const openRouterSecret = getSecretStatus(deps.secretStore, 'openrouterApiKey', 'OPENROUTER_API_KEY');
  const openRouterAdapter = getOpenRouterAdapter();
  const openRouterReachable = openRouterAdapter.getLastReachable();
  let openRouterStatus: IntegrationCatalogStatus = 'needs_setup';
  let openRouterDetail = 'Add your OpenRouter API key to route across hosted cloud models.';
  if (openRouterSecret.configured) {
    if (openRouterReachable === true) {
      openRouterStatus = 'connected';
      openRouterDetail = 'API connection verified.';
    } else if (openRouterReachable === false) {
      openRouterStatus = 'error';
      openRouterDetail = openRouterAdapter.getLastError() || 'Last OpenRouter connection check failed.';
    } else {
      openRouterStatus = 'unverified';
      openRouterDetail = 'API key saved. Run Test Connection to verify live access.';
    }
  }
  items.push({
    id: 'ai-openrouter',
    name: 'OpenRouter',
    category: 'ai_provider',
    description: 'Unified gateway for multiple cloud LLMs with dynamic catalog discovery.',
    implemented: true,
    connectable: true,
    status: openRouterStatus,
    statusLabel: STATUS_LABELS[openRouterStatus],
    statusDetail: openRouterDetail,
    authType: 'api_key',
    secretKeyName: 'openrouterApiKey',
    secretConfigured: openRouterSecret.configured,
    secretHint: openRouterSecret.hint,
    endpoint: 'https://openrouter.ai/api/v1',
    capabilities: ['Multi-model routing', 'Streaming', 'Tool calling', 'Model discovery'],
    lastCheckedAt: openRouterSecret.updatedAt,
    lastError: openRouterAdapter.getLastError(),
    canDisconnect: openRouterSecret.configured,
    canTest: openRouterSecret.configured,
    settingsRoute: 'ai',
  });

  // Google Gemini
  const geminiSecret = getSecretStatus(deps.secretStore, 'geminiApiKey', 'GEMINI_API_KEY');
  let geminiStatus: IntegrationCatalogStatus = 'needs_setup';
  let geminiDetail = 'Add your Gemini API key to enable Google Gemini models.';
  if (geminiSecret.configured) {
    if (geminiVerifyCache.status === 'ok') {
      geminiStatus = 'connected';
      geminiDetail = 'API connection verified.';
    } else if (geminiVerifyCache.status === 'error') {
      geminiStatus = 'error';
      geminiDetail = geminiVerifyCache.lastError || 'Last Gemini verification failed.';
    } else {
      geminiStatus = 'unverified';
      geminiDetail = 'API key saved. Run Test Connection to verify live access.';
    }
  }
  items.push({
    id: 'ai-gemini',
    name: 'Google Gemini',
    category: 'ai_provider',
    description: 'Multimodal cloud models with reasoning, vision, and structured output support.',
    implemented: true,
    connectable: true,
    status: geminiStatus,
    statusLabel: STATUS_LABELS[geminiStatus],
    statusDetail: geminiDetail,
    authType: 'api_key',
    secretKeyName: 'geminiApiKey',
    secretConfigured: geminiSecret.configured,
    secretHint: geminiSecret.hint,
    endpoint: 'https://generativelanguage.googleapis.com',
    capabilities: ['Cloud chat', 'Vision', 'Tool calling', 'Large context'],
    lastCheckedAt: geminiVerifyCache.lastCheckedAt ?? geminiSecret.updatedAt,
    lastError: geminiVerifyCache.lastError,
    canDisconnect: geminiSecret.configured,
    canTest: geminiSecret.configured,
    settingsRoute: 'ai',
  });

  // --- Web Research Providers (reusing SearchProviderRegistry) ---
  for (const provider of deps.searchRegistry.listProviders()) {
    const mapped = mapSearchProviderStatus(provider, externalAuthorized);
    const secretKeyName = RESEARCH_SECRET_KEYS[provider.id];
    const secretMeta = secretKeyName
      ? getSecretStatus(deps.secretStore, secretKeyName, RESEARCH_ENV_VARS[provider.id])
      : { configured: true, hint: null, updatedAt: null };
    const isSearxng = provider.id === 'searxng';
    const authType = isSearxng
      ? 'url_endpoint'
      : provider.requiresApiKey
        ? 'api_key'
        : 'none';
    items.push({
      id: `research-${provider.id}`,
      name: provider.name,
      category: 'web_research',
      description: RESEARCH_DESCRIPTIONS[provider.id] ?? 'Web search provider.',
      implemented: true,
      connectable: true,
      status: mapped.status,
      statusLabel: STATUS_LABELS[mapped.status],
      statusDetail: mapped.detail,
      authType,
      secretKeyName,
      secretConfigured: provider.requiresApiKey ? secretMeta.configured : isSearxng ? Boolean(provider.endpoint) : true,
      secretHint: secretMeta.hint,
      endpoint: provider.endpoint || null,
      endpointConfigKey: isSearxng ? 'searxngUrl' : undefined,
      endpointEditable: isSearxng,
      capabilities: RESEARCH_CAPS[provider.id] ?? ['Web search'],
      lastCheckedAt: provider.lastCheckAt,
      lastError: provider.lastStatus === 'unavailable' || provider.lastStatus === 'degraded' ? provider.lastError : null,
      docsNote: provider.paidPossible ? 'Live test executes a real query and may consume API quota.' : undefined,
      canDisconnect: Boolean((secretKeyName && secretMeta.configured) || (isSearxng && provider.endpoint)),
      canTest: provider.configured,
      priority: provider.priority,
      settingsRoute: 'research',
    });
  }

  // --- Custom MCP Servers (reusing McpManager) ---
  const mcpServers = deps.mcpManager.listServers();
  for (const srv of mcpServers) {
    let status: IntegrationCatalogStatus = 'available';
    let detail = srv.revoked
      ? 'Server revoked.'
      : 'Server registered and disabled.';
    if (srv.enabled && !srv.revoked) {
      if (srv.healthStatus === 'healthy') {
        status = 'connected';
        detail = `${srv.discoveredTools.length} tool(s) discovered.`;
      } else if (
        srv.healthStatus === 'disconnected' ||
        srv.healthStatus === 'degraded' ||
        srv.healthStatus === 'revoked'
      ) {
        status = 'error';
        detail = srv.lastError || 'MCP server connection failed.';
      } else {
        status = 'unverified';
        detail = 'Enabled — run discovery to verify tools.';
      }
    }
    items.push({
      id: `mcp-${srv.id}`,
      name: srv.name,
      category: 'mcp',
      description: `Custom MCP server (${srv.transport.toUpperCase()}). Managed under Agents > MCP.`,
      implemented: true,
      connectable: !srv.revoked,
      status,
      statusLabel: STATUS_LABELS[status],
      statusDetail: detail,
      authType: 'mcp',
      endpoint: srv.endpoint || srv.command || null,
      capabilities: ['Sandboxed tools', `${srv.discoveredTools.length} tool(s)`],
      lastCheckedAt: srv.lastCheckedAt ?? null,
      lastError: srv.lastError ?? null,
      canDisconnect: srv.enabled && !srv.revoked,
      canTest: !srv.revoked,
      settingsRoute: 'agents',
    });
  }

  // --- Planned Integrations (honest non-connectable roadmap entries) ---
  for (const planned of PLANNED_INTEGRATIONS) {
    items.push({
      id: planned.id,
      name: planned.name,
      category: planned.category,
      description: planned.description,
      implemented: false,
      connectable: false,
      status: 'planned',
      statusLabel: STATUS_LABELS.planned,
      statusDetail: planned.docsNote,
      authType: 'oauth_planned',
      capabilities: planned.capabilities,
      docsNote: planned.docsNote,
      canDisconnect: false,
      canTest: false,
    });
  }

  const summary = {
    total: items.length,
    connected: items.filter((i) => i.status === 'connected').length,
    needsSetup: items.filter((i) => i.status === 'needs_setup').length,
    unverified: items.filter((i) => i.status === 'unverified').length,
    available: items.filter((i) => i.status === 'available').length,
    error: items.filter((i) => i.status === 'error').length,
    planned: items.filter((i) => i.status === 'planned').length,
  };

  return {
    checkedAt: new Date().toISOString(),
    externalIntegrationsAuthorized: externalAuthorized,
    items,
    summary,
  };
}

export async function testCatalogIntegration(
  deps: IntegrationCatalogDeps,
  id: string
): Promise<IntegrationTestResult> {
  const checkedAt = new Date().toISOString();
  const started = Date.now();

  if (id === 'ai-ollama') {
    const endpoint = deps.configManager.getConfig().ai.ollamaUrl || deps.getState().routingConfig.ollamaUrl;
    const probe = await probeOllamaServer(endpoint);
    return {
      ok: probe.reachable,
      id,
      status: probe.reachable ? 'connected' : 'error',
      statusLabel: probe.reachable ? 'Connected' : 'Error',
      message: probe.reachable
        ? `Ollama reachable at ${probe.endpoint} (${probe.models.length} model(s)).`
        : probe.error || 'Could not reach Ollama.',
      errorCode: probe.errorCode,
      latencyMs: probe.latencyMs ?? Date.now() - started,
      checkedAt,
    };
  }

  if (id === 'ai-magnitude') {
    const adapter = getMagnitudeAdapter();
    const probe = await adapter.testConnection();
    return {
      ok: probe.ok,
      id,
      status: probe.ok ? 'connected' : 'available',
      statusLabel: probe.ok ? 'Connected' : 'Available',
      message: probe.ok
        ? `Magnitude reachable at ${probe.endpoint} (${probe.modelsCount} model(s)).`
        : probe.error || 'Magnitude local runtime is not running.',
      errorCode: probe.errorCode,
      latencyMs: probe.latencyMs,
      checkedAt,
    };
  }

  if (id === 'ai-nvidia') {
    const adapter = getNvidiaAdapter();
    if (!adapter.isConfigured()) {
      return {
        ok: false,
        id,
        status: 'needs_setup',
        statusLabel: 'Needs Setup',
        message: 'NVIDIA API key is not configured.',
        errorCode: 'missing_key',
        checkedAt,
      };
    }
    const probe = await adapter.testConnection();
    return {
      ok: probe.ok,
      id,
      status: probe.ok ? 'connected' : 'error',
      statusLabel: probe.ok ? 'Connected' : 'Error',
      message: probe.ok
        ? `NVIDIA NIM verified (${probe.modelsCount ?? 0} model(s) visible).`
        : probe.error || 'NVIDIA connection check failed.',
      errorCode: probe.errorCode,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  }

  if (id === 'ai-openrouter') {
    const adapter = getOpenRouterAdapter();
    if (!adapter.isConfigured()) {
      return {
        ok: false,
        id,
        status: 'needs_setup',
        statusLabel: 'Needs Setup',
        message: 'OpenRouter API key is not configured.',
        errorCode: 'missing_key',
        checkedAt,
      };
    }
    const probe = await adapter.testConnection();
    return {
      ok: probe.ok,
      id,
      status: probe.ok ? 'connected' : 'error',
      statusLabel: probe.ok ? 'Connected' : 'Error',
      message: probe.ok
        ? `OpenRouter verified (${probe.modelsCount ?? 0} model(s) visible).`
        : probe.error || 'OpenRouter connection check failed.',
      errorCode: probe.errorCode,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  }

  if (id === 'ai-gemini') {
    const key = deps.secretStore.getSecret('geminiApiKey') || process.env.GEMINI_API_KEY || '';
    if (!key.trim()) {
      geminiVerifyCache.status = 'unknown';
      geminiVerifyCache.lastError = null;
      return {
        ok: false,
        id,
        status: 'needs_setup',
        statusLabel: 'Needs Setup',
        message: 'Gemini API key is not configured.',
        errorCode: 'missing_key',
        checkedAt,
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
        method: 'GET',
        signal: controller.signal,
        headers: { 'x-goog-api-key': key.trim() },
      });
      geminiVerifyCache.lastCheckedAt = checkedAt;
      if (!resp.ok) {
        const msg =
          resp.status === 401 || resp.status === 403
            ? `Gemini rejected the API key (HTTP ${resp.status}).`
            : `Gemini returned HTTP ${resp.status}.`;
        geminiVerifyCache.status = 'error';
        geminiVerifyCache.lastError = msg;
        return {
          ok: false,
          id,
          status: 'error',
          statusLabel: 'Error',
          message: msg,
          errorCode: resp.status === 401 || resp.status === 403 ? 'auth_failed' : 'service_error',
          latencyMs: Date.now() - started,
          checkedAt,
        };
      }
      geminiVerifyCache.status = 'ok';
      geminiVerifyCache.lastError = null;
      return {
        ok: true,
        id,
        status: 'connected',
        statusLabel: 'Connected',
        message: 'Gemini API key verified via models endpoint.',
        latencyMs: Date.now() - started,
        checkedAt,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error verifying Gemini API key.';
      geminiVerifyCache.status = 'error';
      geminiVerifyCache.lastCheckedAt = checkedAt;
      geminiVerifyCache.lastError = msg;
      return {
        ok: false,
        id,
        status: 'error',
        statusLabel: 'Error',
        message: msg,
        errorCode: 'network_error',
        latencyMs: Date.now() - started,
        checkedAt,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  if (id.startsWith('research-')) {
    const providerId = id.slice('research-'.length) as SearchProviderId;
    if (!deps.isExternalAuthorized()) {
      return {
        ok: false,
        id,
        status: 'available',
        statusLabel: 'Available',
        message: 'External web research is disabled. Enable it in Settings > Security first.',
        errorCode: 'blocked_policy',
        checkedAt,
      };
    }
    const result = await deps.searchRegistry.testProviderConnection(providerId);
    const nextStatus: IntegrationCatalogStatus = result.ok
      ? 'connected'
      : result.provider && !result.provider.configured
        ? 'needs_setup'
        : 'error';
    return {
      ok: result.ok,
      id,
      status: nextStatus,
      statusLabel: STATUS_LABELS[nextStatus],
      message: result.message,
      errorCode: result.errorCode,
      latencyMs: Date.now() - started,
      checkedAt,
    };
  }

  if (id.startsWith('mcp-')) {
    const serverId = id.slice('mcp-'.length);
    const discovered = await deps.mcpManager.discoverServerTools(serverId);
    const toolCount = discovered.ok ? discovered.server.discoveredTools.length : 0;
    return {
      ok: discovered.ok,
      id,
      status: discovered.ok ? 'connected' : 'error',
      statusLabel: discovered.ok ? 'Connected' : 'Error',
      message: discovered.ok
        ? `MCP server verified (${toolCount} tool(s)).`
        : discovered.error || 'MCP discovery failed.',
      latencyMs: Date.now() - started,
      checkedAt,
    };
  }

  return {
    ok: false,
    id,
    status: 'planned',
    statusLabel: 'Planned',
    message: 'This integration is planned and not yet implemented.',
    errorCode: 'not_implemented',
    checkedAt,
  };
}

export async function disconnectCatalogIntegration(
  deps: IntegrationCatalogDeps,
  id: string
): Promise<{ ok: boolean; message: string }> {
  if (id === 'ai-nvidia') {
    deps.secretStore.deleteSecret('nvidiaApiKey');
    return { ok: true, message: 'Removed saved NVIDIA API key.' };
  }
  if (id === 'ai-openrouter') {
    deps.secretStore.deleteSecret('openrouterApiKey');
    return { ok: true, message: 'Removed saved OpenRouter API key.' };
  }
  if (id === 'ai-gemini') {
    deps.secretStore.deleteSecret('geminiApiKey');
    geminiVerifyCache.status = 'unknown';
    geminiVerifyCache.lastError = null;
    geminiVerifyCache.lastCheckedAt = null;
    return { ok: true, message: 'Removed saved Gemini API key.' };
  }
  if (id.startsWith('research-')) {
    const providerId = id.slice('research-'.length) as SearchProviderId;
    const secretKey = RESEARCH_SECRET_KEYS[providerId];
    if (secretKey) {
      deps.secretStore.deleteSecret(secretKey);
    }
    if (providerId === 'searxng') {
      const currentIntegrations = deps.configManager.getConfig().integrations;
      deps.configManager.updateUserPreferences(
        { integrations: { ...currentIntegrations, searxngUrl: '' } },
        ['integrations.searxngUrl']
      );
      deps.searchRegistry.updateProvider('searxng', { enabled: false, endpoint: '' });
      return { ok: true, message: 'Cleared SearXNG endpoint and disabled provider.' };
    }
    deps.searchRegistry.updateProvider(providerId, { enabled: false });
    return { ok: true, message: `Cleared credentials and disabled ${providerId}.` };
  }
  if (id.startsWith('mcp-')) {
    const serverId = id.slice('mcp-'.length);
    deps.mcpManager.toggleServer(serverId, false);
    return { ok: true, message: 'MCP server disabled.' };
  }
  return { ok: false, message: 'This integration cannot be disconnected.' };
}
