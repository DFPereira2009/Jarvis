import type { AiErrorCode, AiProviderSummary, ModelInfo } from '../../src/shared/types';
import {
  buildOpenAiCompatibleUserContent,
  classifyOpenAiCompatibleHttpError,
  classifyProviderStatusFromErrorCode,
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
  private lastErrorCode: AiErrorCode | null = null;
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

  public getLastErrorCode(): AiErrorCode | null {
    return this.lastErrorCode;
  }

  public getKeyHint(): string | null {
    return maskKeyHint(this.resolveKey());
  }

  public resetState(): void {
    this.lastCheckedAt = null;
    this.lastError = null;
    this.lastErrorCode = null;
    this.lastReachable = null;
    this.cachedModels = [];
  }

  public getSummary(): AiProviderSummary {
    const configured = this.isConfigured();
    let status: AiProviderSummary['status'];
    if (!configured) {
      status = 'unconfigured';
    } else if (this.lastReachable === true) {
      status = 'ready';
    } else if (this.lastReachable === false) {
      status = classifyProviderStatusFromErrorCode(this.lastErrorCode);
    } else {
      status = 'configured_untested';
    }
    return {
      id: 'openrouter',
      name: this.name,
      kind: this.kind,
      configured,
      reachable: configured ? this.lastReachable : null,
      status,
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
      this.lastError = 'OpenRouter API key is not configured.';
      this.lastErrorCode = 'missing_key';
      return {
        ok: false,
        providerId: 'openrouter',
        latencyMs: 0,
        modelsCount: 0,
        error: 'OpenRouter API key is not configured.',
        errorCode: 'missing_key',
        structuredError: createStructuredError({
          category: 'authentication',
          errorCode: 'missing_key',
          provider: 'openrouter',
          message: 'OpenRouter API key is not configured.',
          retryable: false,
        }),
      };
    }
    const timeoutMs = options.timeoutMs ?? 10000;
    const { controller, cancelTimer, didTimeout } = createLinkedTimeoutController(timeoutMs);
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
        this.lastErrorCode = classified.errorCode;
        this.lastCheckedAt = new Date().toISOString();
        return {
          ok: false,
          providerId: 'openrouter',
          latencyMs,
          modelsCount: 0,
          error: classified.error,
          errorCode: classified.errorCode,
          structuredError: createStructuredError({
            category: classified.category,
            errorCode: classified.errorCode,
            provider: 'openrouter',
            httpStatus: resp.status,
            message: classified.error,
            retryable: classified.retryable,
          }),
        };
      }
      this.lastReachable = true;
      this.lastError = null;
      this.lastErrorCode = null;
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
      const timedOut = didTimeout();
      const errorCode: AiErrorCode = timedOut ? 'timeout' : 'connection_failed';
      const category = timedOut ? 'timeout' : 'connectivity';
      const message = timedOut
        ? 'OpenRouter connection test timed out.'
        : err instanceof Error
          ? err.message
          : 'Connection failed';
      this.lastReachable = false;
      this.lastError = message;
      this.lastErrorCode = errorCode;
      this.lastCheckedAt = new Date().toISOString();
      return {
        ok: false,
        providerId: 'openrouter',
        latencyMs,
        modelsCount: 0,
        error: message,
        errorCode,
        structuredError: createStructuredError({
          category,
          errorCode,
          provider: 'openrouter',
          message,
          retryable: true,
        }),
      };
    }
  }

  public async discoverModels(options: { timeoutMs?: number } = {}): Promise<{
    ok: boolean;
    models: ModelInfo[];
    error?: string;
    errorCode?: AiErrorCode;
    structuredError?: ReturnType<typeof createStructuredError>;
  }> {
    const timeoutMs = options.timeoutMs ?? 12000;
    const { controller, cancelTimer, didTimeout } = createLinkedTimeoutController(timeoutMs);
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
        const bodyText = await resp.text().catch(() => '');
        const classified = classifyOpenAiCompatibleHttpError(resp.status, bodyText, 'openrouter');
        return {
          ok: false,
          models: [],
          error: classified.error,
          errorCode: classified.errorCode,
          structuredError: createStructuredError({
            category: classified.category,
            errorCode: classified.errorCode,
            provider: 'openrouter',
            httpStatus: resp.status,
            message: classified.error,
            retryable: classified.retryable,
          }),
        };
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
      const models: ModelInfo[] = rawList
        .filter((item) => item && typeof item.id === 'string' && item.id.trim().length > 0)
        .map((item) => {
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
      const timedOut = didTimeout();
      const errorCode: AiErrorCode = timedOut ? 'timeout' : 'connection_failed';
      const category = timedOut ? 'timeout' : 'connectivity';
      const message = timedOut
        ? 'OpenRouter model discovery timed out.'
        : err instanceof Error
          ? err.message
          : 'Model discovery failed';
      return {
        ok: false,
        models: this.cachedModels,
        error: message,
        errorCode,
        structuredError: createStructuredError({
          category,
          errorCode,
          provider: 'openrouter',
          message,
          retryable: true,
        }),
      };
    }
  }

  public async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResult> {
    const startedAt = Date.now();
    const apiKey = this.resolveKey();
    if (!apiKey) {
      this.lastError = 'OpenRouter API key is not configured.';
      this.lastErrorCode = 'missing_key';
      return {
        ok: false,
        providerId: 'openrouter',
        requestedModelId: request.modelId,
        error: 'OpenRouter API key is not configured.',
        errorCode: 'missing_key',
        structuredError: createStructuredError({
          category: 'authentication',
          errorCode: 'missing_key',
          provider: 'openrouter',
          modelId: request.modelId,
          message: 'OpenRouter API key is not configured.',
          retryable: false,
        }),
        retryable: false,
        latencyMs: 0,
      };
    }

    const rawSlug = request.modelId.startsWith('openrouter:') ? request.modelId.slice('openrouter:'.length) : request.modelId;
    const timeoutMs = request.timeoutMs ?? 60000;
    const { controller, cancelTimer, didTimeout } = createLinkedTimeoutController(timeoutMs);

    const onExternalAbort = () => controller.abort('cancelled');
    if (request.signal) {
      if (request.signal.aborted) {
        cancelTimer();
        return {
          ok: false,
          providerId: 'openrouter',
          requestedModelId: request.modelId,
          error: 'Request cancelled.',
          errorCode: 'aborted',
          structuredError: createStructuredError({
            category: 'aborted',
            errorCode: 'aborted',
            provider: 'openrouter',
            modelId: request.modelId,
            message: 'Request cancelled.',
            retryable: false,
          }),
          retryable: false,
          latencyMs: 0,
        };
      }
      request.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const messages: Array<{ role: string; content: ReturnType<typeof buildOpenAiCompatibleUserContent> }> = [];
      if (request.systemPrompt) {
        messages.push({ role: 'system', content: request.systemPrompt });
      }
      if (request.history && request.history.length > 0) {
        for (const h of request.history) {
          messages.push({ role: h.role, content: h.content });
        }
      }
      messages.push({
        role: 'user',
        content: buildOpenAiCompatibleUserContent(request.userPrompt, request.images),
      });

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
        if (
          classified.errorCode === 'auth_failed' ||
          classified.errorCode === 'rate_limit' ||
          classified.errorCode === 'timeout' ||
          resp.status >= 500
        ) {
          this.lastReachable = false;
          this.lastError = classified.error;
          this.lastErrorCode = classified.errorCode;
          this.lastCheckedAt = new Date().toISOString();
        }
        return {
          ok: false,
          providerId: 'openrouter',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: classified.error,
          errorCode: classified.errorCode,
          structuredError: createStructuredError({
            category: classified.category,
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
        contentType: resp.headers.get('content-type'),
        isStream: Boolean(request.stream),
        onToken: request.onToken,
        signal: controller.signal,
        externalSignal: request.signal,
        didTimeout,
      });
      cancelTimer();
      const latencyMs = Date.now() - startedAt;

      if (!streamResult.ok) {
        if (streamResult.errorCode === 'timeout' || streamResult.errorCode === 'connection_failed') {
          this.lastReachable = false;
          this.lastError = streamResult.error;
          this.lastErrorCode = streamResult.errorCode;
          this.lastCheckedAt = new Date().toISOString();
        }
        return {
          ok: false,
          providerId: 'openrouter',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: streamResult.error,
          errorCode: streamResult.errorCode,
          structuredError: createStructuredError({
            category: streamResult.category,
            errorCode: streamResult.errorCode,
            provider: 'openrouter',
            modelId: rawSlug,
            message: streamResult.error,
            retryable: streamResult.retryable,
          }),
          retryable: streamResult.retryable,
          latencyMs,
        };
      }

      this.lastReachable = true;
      this.lastError = null;
      this.lastErrorCode = null;
      this.lastCheckedAt = new Date().toISOString();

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
      const timedOut = didTimeout();
      if (timedOut) {
        const message = 'OpenRouter request timed out.';
        this.lastReachable = false;
        this.lastError = message;
        this.lastErrorCode = 'timeout';
        this.lastCheckedAt = new Date().toISOString();
        return {
          ok: false,
          providerId: 'openrouter',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: message,
          errorCode: 'timeout',
          structuredError: createStructuredError({
            category: 'timeout',
            errorCode: 'timeout',
            provider: 'openrouter',
            modelId: rawSlug,
            message,
            retryable: true,
          }),
          retryable: true,
          latencyMs,
        };
      }
      const isAbort =
        Boolean(request.signal?.aborted) ||
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError');
      if (isAbort) {
        return {
          ok: false,
          providerId: 'openrouter',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: 'Request cancelled.',
          errorCode: 'aborted',
          structuredError: createStructuredError({
            category: 'aborted',
            errorCode: 'aborted',
            provider: 'openrouter',
            modelId: rawSlug,
            message: 'Request cancelled.',
            retryable: false,
          }),
          retryable: false,
          latencyMs,
        };
      }
      const message = err instanceof Error ? err.message : 'OpenRouter completion failed.';
      this.lastReachable = false;
      this.lastError = message;
      this.lastErrorCode = 'connection_failed';
      this.lastCheckedAt = new Date().toISOString();
      return {
        ok: false,
        providerId: 'openrouter',
        requestedModelId: request.modelId,
        actualModelId: rawSlug,
        error: message,
        errorCode: 'connection_failed',
        structuredError: createStructuredError({
          category: 'connectivity',
          errorCode: 'connection_failed',
          provider: 'openrouter',
          modelId: rawSlug,
          message,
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
