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

export const NVIDIA_DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';

export interface NvidiaAdapterOptions {
  getApiKey: () => string | null;
  getBaseUrl: () => string;
}

export class NvidiaProviderAdapter implements AiProviderAdapter {
  public readonly id = 'nvidia' as const;
  public readonly name = 'NVIDIA NIM';
  public readonly kind = 'cloud' as const;
  public readonly capabilities = {
    chat: true,
    streaming: true,
    vision: true,
    tools: true,
    modelDiscovery: true,
    customEndpoint: true,
  };

  private readonly getApiKeyFn: () => string | null;
  private readonly getBaseUrlFn: () => string;
  private lastCheckedAt: string | null = null;
  private lastError: string | null = null;
  private lastReachable: boolean | null = null;
  private cachedModels: ModelInfo[] = [];

  constructor(options: NvidiaAdapterOptions) {
    this.getApiKeyFn = options.getApiKey;
    this.getBaseUrlFn = options.getBaseUrl;
  }

  private resolveKey(): string | null {
    const k = this.getApiKeyFn()?.trim() || process.env.NVIDIA_API_KEY?.trim() || '';
    return k || null;
  }

  public getBaseUrl(): string {
    const raw = this.getBaseUrlFn()?.trim();
    return raw || NVIDIA_DEFAULT_BASE_URL;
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
      id: 'nvidia',
      name: this.name,
      kind: this.kind,
      configured: this.isConfigured(),
      reachable: this.lastReachable,
      status: this.isConfigured() ? (this.lastReachable === false ? 'degraded' : 'ready') : 'unconfigured',
      endpoint: this.getBaseUrl(),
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
        providerId: 'nvidia',
        latencyMs: 0,
        modelsCount: 0,
        error: 'NVIDIA API key not configured.',
        errorCode: 'auth_failed',
      };
    }
    const timeoutMs = options.timeoutMs ?? 10000;
    const { controller, cancelTimer } = createLinkedTimeoutController(timeoutMs);
    try {
      const resp = await fetch(`${this.getBaseUrl().replace(/\/+$/, '')}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
      });
      cancelTimer();
      const latencyMs = Date.now() - startedAt;
      if (!resp.ok) {
        const bodyText = await resp.text().catch(() => '');
        const classified = classifyOpenAiCompatibleHttpError(resp.status, bodyText, 'nvidia');
        this.lastReachable = false;
        this.lastError = classified.error;
        this.lastCheckedAt = new Date().toISOString();
        return {
          ok: false,
          providerId: 'nvidia',
          latencyMs,
          modelsCount: 0,
          error: classified.error,
          errorCode: classified.errorCode,
        };
      }
      const data = (await resp.json()) as { data?: Array<{ id: string; name?: string; context_length?: number }> };
      const rawList = Array.isArray(data.data) ? data.data : [];
      const models: ModelInfo[] = rawList.map((item) => ({
        id: `nvidia:${item.id}`,
        name: item.name || item.id,
        family: item.id.split('/')[0] || 'NVIDIA',
        provider: 'cloud',
        providerId: 'nvidia',
        source: 'cloud',
        installed: true,
        loaded: true,
        status: 'ready',
        contextLength: item.context_length || 131072,
        sizeGb: 0,
        vramRequiredGb: 0,
        ramRequiredGb: 0,
        strengths: ['cloud', 'chat'],
        quantization: 'API',
        compatReasons: ['Cloud inference via NVIDIA NIM'],
      }));
      this.cachedModels = models;
      this.lastReachable = true;
      this.lastError = null;
      this.lastCheckedAt = new Date().toISOString();
      return {
        ok: true,
        providerId: 'nvidia',
        latencyMs,
        modelsCount: models.length,
        endpoint: this.getBaseUrl(),
        models,
      };
    } catch (err) {
      cancelTimer();
      const latencyMs = Date.now() - startedAt;
      this.lastReachable = false;
      this.lastError = err instanceof Error ? err.message : 'Connection failed';
      this.lastCheckedAt = new Date().toISOString();
      return {
        ok: false,
        providerId: 'nvidia',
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
    const test = await this.testConnection(options);
    if (!test.ok) {
      return { ok: false, models: [], error: test.error, errorCode: test.errorCode };
    }
    return { ok: true, models: test.models ?? this.cachedModels };
  }

  public async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResult> {
    const startedAt = Date.now();
    const apiKey = this.resolveKey();
    if (!apiKey) {
      return {
        ok: false,
        providerId: 'nvidia',
        requestedModelId: request.modelId,
        error: 'NVIDIA API key not configured.',
        errorCode: 'auth_failed',
        structuredError: createStructuredError({
          category: 'authentication',
          errorCode: 'auth_failed',
          provider: 'nvidia',
          modelId: request.modelId,
          message: 'NVIDIA API key not configured.',
          retryable: false,
        }),
        retryable: false,
        latencyMs: 0,
      };
    }

    const rawSlug = request.modelId.startsWith('nvidia:') ? request.modelId.slice('nvidia:'.length) : request.modelId;
    const timeoutMs = request.timeoutMs ?? 60000;
    const { controller, cancelTimer } = createLinkedTimeoutController(timeoutMs);

    const onExternalAbort = () => controller.abort();
    if (request.signal) {
      if (request.signal.aborted) {
        cancelTimer();
        return {
          ok: false,
          providerId: 'nvidia',
          requestedModelId: request.modelId,
          error: 'Request aborted.',
          errorCode: 'aborted',
          structuredError: createStructuredError({
            category: 'aborted',
            errorCode: 'aborted',
            provider: 'nvidia',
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

      const resp = await fetch(`${this.getBaseUrl().replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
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
        const classified = classifyOpenAiCompatibleHttpError(resp.status, bodyText, 'nvidia');
        return {
          ok: false,
          providerId: 'nvidia',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: classified.error,
          errorCode: classified.errorCode,
          structuredError: createStructuredError({
            category: classified.errorCode === 'auth_failed' ? 'authentication' : 'provider',
            errorCode: classified.errorCode,
            provider: 'nvidia',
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
          providerId: 'nvidia',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: streamResult.error,
          errorCode: streamResult.errorCode,
          structuredError: createStructuredError({
            category: 'provider',
            errorCode: streamResult.errorCode,
            provider: 'nvidia',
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
        providerId: 'nvidia',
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
        providerId: 'nvidia',
        requestedModelId: request.modelId,
        actualModelId: rawSlug,
        error: isAbort ? 'Request cancelled.' : err instanceof Error ? err.message : 'NVIDIA completion failed.',
        errorCode: isAbort ? 'aborted' : 'connection_failed',
        structuredError: createStructuredError({
          category: isAbort ? 'aborted' : 'connectivity',
          errorCode: isAbort ? 'aborted' : 'connection_failed',
          provider: 'nvidia',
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
