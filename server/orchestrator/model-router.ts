import type {
  AgentProfile,
  AiRoutingConfig,
  ModelInfo,
  RoutingDecision,
} from '../../src/shared/types';
import { selectModelRoute } from '../../src/shared/core';
import { probeOllamaServer } from '../ai';
import { CloudConsentManager, type CloudConsentDecision } from '../security/consent';

export interface OllamaHealthSnapshot {
  checkedAtMs: number;
  reachable: boolean;
  endpoint: string;
  installedModelIds: string[];
  error?: string;
}

export interface AgentRouteResolution {
  route: RoutingDecision;
  consentDecision: CloudConsentDecision;
  contextWindow: number;
  maxTokens: number;
  estimatedPromptTokens: number;
  ollamaHealth?: OllamaHealthSnapshot;
}

export type OllamaProber = (url: string) => Promise<{
  reachable: boolean;
  endpoint: string;
  models: string[];
  error?: string;
}>;

export function estimateTokenCount(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  return Math.max(1, Math.ceil(clean.length / 4));
}

/**
 * Hardware-, context-window-, and consent-aware model routing for orchestrator agents.
 * - Caches local Ollama /api/tags health briefly to avoid excessive probing across multi-step plans.
 * - Picks an eligible model matching the agent's specialization, hardware profile, and prompt length.
 * - Strictly preserves Phase 2 cloud consent rules: blocked cloud is never converted to allowed cloud.
 */
export class AgentModelRouter {
  private readonly consentManager: CloudConsentManager;
  private readonly prober: OllamaProber;
  private readonly healthCacheTtlMs: number;
  private readonly now: () => number;
  private cachedHealth: OllamaHealthSnapshot | null = null;

  constructor(options: {
    consentManager: CloudConsentManager;
    prober?: OllamaProber;
    healthCacheTtlMs?: number;
    now?: () => number;
  }) {
    this.consentManager = options.consentManager;
    this.prober = options.prober ?? probeOllamaServer;
    this.healthCacheTtlMs = options.healthCacheTtlMs ?? 10_000;
    this.now = options.now ?? (() => Date.now());
  }

  public clearCache(): void {
    this.cachedHealth = null;
  }

  public async checkOllamaHealth(ollamaUrl: string, force = false): Promise<OllamaHealthSnapshot> {
    const nowMs = this.now();
    if (
      !force &&
      this.cachedHealth &&
      this.cachedHealth.endpoint === ollamaUrl.replace(/\/+$/, '') &&
      nowMs - this.cachedHealth.checkedAtMs < this.healthCacheTtlMs
    ) {
      return this.cachedHealth;
    }

    const res = await this.prober(ollamaUrl);
    const snapshot: OllamaHealthSnapshot = {
      checkedAtMs: nowMs,
      reachable: res.reachable,
      endpoint: res.endpoint,
      installedModelIds: res.models,
      error: res.error,
    };
    this.cachedHealth = snapshot;
    return snapshot;
  }

  public async resolveAgentRoute(params: {
    agent: AgentProfile;
    prompt: string;
    extraContext?: string;
    models: ModelInfo[];
    routingConfig: AiRoutingConfig;
    consentToken?: string;
    consentDenied?: boolean;
    probeLiveOllama?: boolean;
  }): Promise<AgentRouteResolution> {
    const {
      agent,
      prompt,
      extraContext,
      models,
      routingConfig,
      consentToken,
      consentDenied,
      probeLiveOllama = false,
    } = params;

    const estimatedPromptTokens = estimateTokenCount(`${agent.systemPrompt ?? ''}\n${prompt}\n${extraContext ?? ''}`);
    let effectiveModels = models;
    let ollamaHealth: OllamaHealthSnapshot | undefined;

    if (probeLiveOllama) {
      ollamaHealth = await this.checkOllamaHealth(routingConfig.ollamaUrl);
      if (ollamaHealth.reachable) {
        const liveSet = new Set(ollamaHealth.installedModelIds);
        effectiveModels = models.map((m) =>
          m.provider === 'ollama' ? { ...m, installed: liveSet.has(m.id) || m.installed } : m
        );
      }
    }

    // In manual mode, strictly honor the user-selected model lock
    const isManualMode = routingConfig.selectionMode === 'manual';
    let preferredModelId =
      isManualMode && routingConfig.manualModelId ? routingConfig.manualModelId : agent.modelId;

    if (!isManualMode) {
      const requiredContext = Math.max(2048, estimatedPromptTokens + (agent.maxTokens ?? 1024));
      const preferredModel = effectiveModels.find((m) => m.id === agent.modelId);
      if (
        preferredModel &&
        preferredModel.provider === 'ollama' &&
        preferredModel.contextLength < requiredContext
      ) {
        const largerFit = effectiveModels.find(
          (m) =>
            m.provider === 'ollama' &&
            m.installed &&
            m.contextLength >= requiredContext &&
            (!routingConfig.hardwareAwareRouting ||
              (m.vramRequiredGb <= routingConfig.hardwareProfile.vramGb &&
                m.ramRequiredGb <= routingConfig.hardwareProfile.ramGb))
        );
        if (largerFit) {
          preferredModelId = largerFit.id;
        }
      }
    }

    const route = selectModelRoute(prompt, effectiveModels, routingConfig, {
      extraContext,
      consentGranted: false,
      preferredModelId,
    });

    const consentDecision = this.consentManager.evaluateCloudRequest({
      routingConfig,
      models: effectiveModels,
      payload: {
        operation: 'agent_run',
        prompt,
        agentId: agent.id,
        extraContext,
      },
      consentToken,
      consentDenied,
      preferredModelId,
    });

    const chosenModel = effectiveModels.find((m) => m.id === route.modelId);
    const contextWindow = Math.min(
      agent.contextWindow ?? 16384,
      chosenModel?.contextLength ?? 32768
    );
    const maxTokens = Math.max(256, Math.min(agent.maxTokens ?? 1400, Math.floor(contextWindow * 0.5)));

    return {
      route,
      consentDecision,
      contextWindow,
      maxTokens,
      estimatedPromptTokens,
      ollamaHealth,
    };
  }
}
export const agentModelRouter = new AgentModelRouter({
  consentManager: new CloudConsentManager(),
  prober: async (url) => {
    const res = await probeOllamaServer(url, { includeRunning: false });
    return {
      reachable: res.reachable,
      endpoint: res.endpoint,
      models: res.models,
      error: res.error,
    };
  },
});
