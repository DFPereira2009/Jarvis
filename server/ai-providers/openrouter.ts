import type { AiErrorCode, AiProviderId, AiProviderSummary, AiStructuredError, ModelInfo } from '../../src/shared/types';
import {
  classifyOpenAiCompatibleHttpError,
  createLinkedTimeoutController,
  createStructuredError,
  maskKeyHint,
  readOpenAiCompatibleChatResponse,
  type AiProviderAdapter,
  type ProviderCompletionRequest,
  type ProviderCompletionResult,
  type ProviderTestResult,
} from './types';

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';

export interface OpenRouterAdapterOptions {
  getApiKey: () => string | null;
  baseUrl?: string;
  referer?: string;
  appTitle?: string;
}

export class OpenRouterProviderAdapter implements AiProviderAdapter {
  public readonly id = 'openrouter' as const;
  public readonly name = 'OpenRouter';
  public readonly kind = 'cloud' as const;
  public readonly capabilities = {
    chat: true,
    streaming: true,
    vision: true,
    tools: true,
    modelDiscovery: true,
    customEndpoint: false,
  };

  private readonly getApiKeyFn: () => string | null;
  private readonly baseUrl: string;
  private readonly referer: string;
  private readonly appTitle: string;
  private lastCheckedAt: string | null = null;
  private lastError: string | null = null;
  private lastReachable: boolean | null = null;
  private cachedModels: ModelInfo[] = [];

  constructor(options: OpenRouterAdapterOptions) {
    this.getApiKeyFn = options.getApiKey;
    this.baseUrl = (options.baseUrl || OPENROUTER_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.referer = options.referer || 'https://github.com/DFPereira2009/Jarvis';
    this.appTitle = options.appTitle || 'Jarvis AI Operating System';
  }

  private resolveKey(): string | null {
    const k = this.getApiKeyFn()?.trim() || process.env.OPENROUTER_API_KEY?.trim() || '';
    return k || null;
  }

  public isConfigured(): boolean {
    return Boolean(this.resolveKey());
  }

  public getLastReachable(): boolean | null {
    return this.lastReachable;
  }

  public getLastError(): string | null {
    return this.lastError;
  }

  public getKeyHint(): string | null {
    return maskKeyHint(this.resolveKey());
  }

  public resetState(): void {
    this.lastCheckedAt = null;
    this.lastError = null;
    this.lastReachable = null;
    this.cachedModels = [];
  }

  public getSummary(): AiProviderSummary {
    return {
      id: 'openrouter',
      name: this.name,
      kind: this.kind,
      configured: this.isConfigured(),
      reachable: this.lastReachable,
      status: this.isConfigured() ? (this.lastReachable === false ? 'degraded' : 'ready') : 'unconfigured',
      endpoint: this.baseUrl,
      modelsCount: this.cachedModels.length,
      keyHint: this.getKeyHint(),
      capabilities: this.capabilities,
      lastError: this.lastError,
      lastCheckedAt: this.lastCheckedAt,
    };
  }

  public async testConnection(options: { timeoutMs?: number } = {}): Promise<ProviderTestResult> {
    const startedAt = Date.now();
    const apiKey = this.resolveKey();
    if (!apiKey) {
      return {
        ok: false,
        providerId: 'openrouter',
        latencyMs: 0,
        modelsCount: 0,
        error: 'OpenRouter API key not configured.',
        errorCode: 'auth_failed',
      };
    }
    const timeoutMs = options.timeoutMs ?? 10000;
    const { controller, cancelTimer } = createLinkedTimeoutController(timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/auth/key`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': this.referer,
          'X-Title': this.appTitle,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
      });
      cancelTimer();
      const latencyMs = Date.now() - startedAt;
      if (!resp.ok) {
        const bodyText = await resp.text().catch(() => '');
        const classified = classifyOpenAiCompatibleHttpError(resp.status, bodyText, 'openrouter');
        this.lastReachable = false;
        this.lastError = classified.error;
        this.lastCheckedAt = new Date().toISOString();
        return {
          ok: false,
          providerId: 'openrouter',
          latencyMs,
          modelsCount: 0,
          error: classified.error,
          errorCode: classified.errorCode,
        };
      }
      this.lastReachable = true;
      this.lastError = null;
      this.lastCheckedAt = new Date().toISOString();
      const discovery = await this.discoverModels({ timeoutMs: Math.max(3000, timeoutMs - latencyMs) });
      return {
        ok: true,
        providerId: 'openrouter',
        latencyMs,
        modelsCount: discovery.models.length,
        endpoint: this.baseUrl,
        models: discovery.models,
      };
    } catch (err) {
      cancelTimer();
      const latencyMs = Date.now() - startedAt;
      this.lastReachable = false;
      this.lastError = err instanceof Error ? err.message : 'Connection failed';
      this.lastCheckedAt = new Date().toISOString();
      return {
        ok: false,
        providerId: 'openrouter',
        latencyMs,
        modelsCount: 0,
        error: this.lastError,
        errorCode: 'connection_failed',
      };
    }
  }

  public async discoverModels(options: { timeoutMs?: number } = {}): Promise<{
    ok: boolean;
    models: ModelInfo[];
    error?: string;
    errorCode?: AiErrorCode;
  }> {
    const startedAt = Date.now();
    const timeoutMs = options.timeoutMs ?? 12000;
    const { controller, cancelTimer } = createLinkedTimeoutController(timeoutMs);
    try {
      const resp = await fetch(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: {
          'HTTP-Referer': this.referer,
          'X-Title': this.appTitle,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
      });
      cancelTimer();
      if (!resp.ok) {
        return { ok: false, models: [], error: `Failed to fetch models: HTTP ${resp.status}`, errorCode: 'provider_error' };
      }
      const data = (await resp.json()) as {
        data?: Array<{
          id: string;
          name?: string;
          context_length?: number;
          pricing?: { prompt?: string; completion?: string };
        }>;
      };
      const rawList = Array.isArray(data.data) ? data.data : [];
      const models: ModelInfo[] = rawList.map((item) => {
        const promptCostPerM = item.pricing?.prompt ? Number(item.pricing.prompt) * 1_000_000 : NaN;
        const pricingLabel = !isNaN(promptCostPerM) ? `$${promptCostPerM.toFixed(2)} / M tok` : undefined;
        return {
          id: `openrouter:${item.id}`,
          name: item.name || item.id,
          family: item.id.split('/')[0] || 'OpenRouter',
          provider: 'cloud',
          providerId: 'openrouter',
          source: 'cloud',
          installed: true,
          loaded: true,
          status: 'ready',
          contextLength: item.context_length || 65536,
          sizeGb: 0,
          vramRequiredGb: 0,
          ramRequiredGb: 0,
          strengths: ['cloud', 'chat'],
          quantization: 'API',
          pricingLabel,
          compatReasons: ['OpenRouter Cloud Router'],
        };
      });
      this.cachedModels = models;
      return { ok: true, models };
    } catch (err) {
      cancelTimer();
      return {
        ok: false,
        models: this.cachedModels,
        error: err instanceof Error ? err.message : 'Model discovery failed',
        errorCode: 'connection_failed',
      };
    }
  }

  public async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResult> {
    const startedAt = Date.now();
    const apiKey = this.resolveKey();
    if (!apiKey) {
      return {
        ok: false,
        providerId: 'openrouter',
        requestedModelId: request.modelId,
        error: 'OpenRouter API key not configured.',
        errorCode: 'auth_failed',
        structuredError: createStructuredError({
          category: 'authentication',
          errorCode: 'auth_failed',
          provider: 'openrouter',
          modelId: request.modelId,
          message: 'OpenRouter API key not configured.',
          retryable: false,
        }),
        retryable: false,
        latencyMs: 0,
      };
    }

    const rawSlug = request.modelId.startsWith('openrouter:') ? request.modelId.slice('openrouter:'.length) : request.modelId;
    const timeoutMs = request.timeoutMs ?? 60000;
    const { controller, cancelTimer } = createLinkedTimeoutController(timeoutMs);

    const onExternalAbort = () => controller.abort();
    if (request.signal) {
      if (request.signal.aborted) {
        cancelTimer();
        return {
          ok: false,
          providerId: 'openrouter',
          requestedModelId: request.modelId,
          error: 'Request aborted.',
          errorCode: 'aborted',
          structuredError: createStructuredError({
            category: 'aborted',
            errorCode: 'aborted',
            provider: 'openrouter',
            modelId: request.modelId,
            message: 'Request aborted.',
            retryable: true,
          }),
          retryable: true,
          latencyMs: 0,
        };
      }
      request.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const messages: Array<{ role: string; content: string }> = [];
      if (request.systemPrompt) {
        messages.push({ role: 'system', content: request.systemPrompt });
      }
      if (request.history && request.history.length > 0) {
        for (const h of request.history) {
          messages.push({ role: h.role, content: h.content });
        }
      }
      messages.push({ role: 'user', content: request.userPrompt });

      const resp = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': this.referer,
          'X-Title': this.appTitle,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: rawSlug,
          messages,
          temperature: request.temperature ?? 0.7,
          max_tokens: request.maxTokens ?? 2048,
          stream: Boolean(request.stream),
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        cancelTimer();
        const bodyText = await resp.text().catch(() => '');
        const classified = classifyOpenAiCompatibleHttpError(resp.status, bodyText, 'openrouter');
        return {
          ok: false,
          providerId: 'openrouter',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: classified.error,
          errorCode: classified.errorCode,
          structuredError: createStructuredError({
            category: classified.errorCode === 'auth_failed' ? 'authentication' : 'provider',
            errorCode: classified.errorCode,
            provider: 'openrouter',
            modelId: rawSlug,
            httpStatus: resp.status,
            message: classified.error,
            retryable: classified.retryable,
          }),
          retryable: classified.retryable,
          latencyMs: Date.now() - startedAt,
        };
      }

      const streamResult = await readOpenAiCompatibleChatResponse({
        body: resp.body,
        isStream: Boolean(request.stream),
        onToken: request.onToken,
        signal: controller.signal,
      });
      cancelTimer();
      const latencyMs = Date.now() - startedAt;

      if (!streamResult.ok) {
        return {
          ok: false,
          providerId: 'openrouter',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: streamResult.error,
          errorCode: streamResult.errorCode,
          structuredError: createStructuredError({
            category: 'provider',
            errorCode: streamResult.errorCode,
            provider: 'openrouter',
            modelId: rawSlug,
            message: streamResult.error,
            retryable: true,
          }),
          retryable: true,
          latencyMs,
        };
      }

      return {
        ok: true,
        providerId: 'openrouter',
        requestedModelId: request.modelId,
        actualModelId: streamResult.model || rawSlug,
        text: streamResult.text,
        finishReason: streamResult.finishReason,
        latencyMs,
      };
    } catch (err) {
      cancelTimer();
      const latencyMs = Date.now() - startedAt;
      const isAbort =
        controller.signal.aborted ||
        Boolean(request.signal?.aborted) ||
        (err instanceof Error && err.name === 'AbortError');
      return {
        ok: false,
        providerId: 'openrouter',
        requestedModelId: request.modelId,
        actualModelId: rawSlug,
        error: isAbort ? 'Request cancelled.' : err instanceof Error ? err.message : 'OpenRouter completion failed.',
        errorCode: isAbort ? 'aborted' : 'connection_failed',
        structuredError: createStructuredError({
          category: isAbort ? 'aborted' : 'connectivity',
          errorCode: isAbort ? 'aborted' : 'connection_failed',
          provider: 'openrouter',
          modelId: rawSlug,
          message: err instanceof Error ? err.message : 'Completion failed',
          retryable: true,
        }),
        retryable: true,
        latencyMs,
      };
    } finally {
      if (request.signal) {
        request.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
}
