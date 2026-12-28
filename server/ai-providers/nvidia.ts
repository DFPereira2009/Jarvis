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

export const NVIDIA_DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';

export interface NvidiaAdapterOptions {
  getApiKey: () => string | null;
  getBaseUrl: () => string;
}

interface NvidiaModelCatalogEntry {
  id: string;
  name?: string;
  object?: string;
  owned_by?: string;
  context_length?: number;
  supported_endpoints?: string[];
  type?: string;
  capabilities?: { chat?: boolean };
  output_modalities?: string[];
}

const NON_CHAT_TYPE_RE =
  /^(embedding|embeddings|rerank|reranker|image|diffusion|audio|tts|asr|speech|ocr|detection|segmentation|moderation|guard|reward|parse)$/i;

const NON_CHAT_ID_FALLBACK_RE =
  /(^|[/\-_.])(embed|embedding|embeddings|nv-embed|nv-embedqa|rerank|reranker|nv-rerankqa|retriever|stable-diffusion|sdxl|sd3|flux|diffusers|dinov2|yolov\d*|yolox|ocrnet|paddleocr|whisper|parakeet|canary|fastpitch|tacotron|tts|asr|stt|reward|nemotron-parse|llama-guard|content-safety|shield|alphafold|esmfold|diffdock|molmim|genmol|rfdiffusion|proteinmpnn|fourcastnet|corrdiff|stormcast|cosmos)($|[/\-_.])/i;

function classifyNvidiaChatModel(item: NvidiaModelCatalogEntry): {
  isChat: boolean;
  reason: string;
} {
  // 1. Prefer explicit endpoint metadata when supplied by the API catalog
  if (Array.isArray(item.supported_endpoints) && item.supported_endpoints.length > 0) {
    const normalized = item.supported_endpoints.map((ep) => String(ep).toLowerCase().trim());
    const supportsChat = normalized.some(
      (ep) => ep === '/v1/chat/completions' || ep === 'chat/completions' || ep.endsWith('/chat/completions')
    );
    return supportsChat
      ? { isChat: true, reason: 'Cloud inference via NVIDIA NIM (verified /v1/chat/completions)' }
      : { isChat: false, reason: 'Endpoint metadata excludes /v1/chat/completions' };
  }

  // 2. Check explicit model type metadata
  if (typeof item.type === 'string' && item.type.trim()) {
    const t = item.type.trim();
    if (NON_CHAT_TYPE_RE.test(t)) {
      return { isChat: false, reason: `Non-chat model type: ${t}` };
    }
    if (/^(chat|llm|text-generation|vlm|multimodal)$/i.test(t)) {
      return { isChat: true, reason: `Cloud inference via NVIDIA NIM (type: ${t})` };
    }
  }

  // 3. Check explicit capabilities flag
  if (item.capabilities && typeof item.capabilities.chat === 'boolean') {
    return item.capabilities.chat
      ? { isChat: true, reason: 'Cloud inference via NVIDIA NIM (capabilities.chat=true)' }
      : { isChat: false, reason: 'capabilities.chat=false' };
  }

  // 4. Check explicit output modalities
  if (Array.isArray(item.output_modalities) && item.output_modalities.length > 0) {
    const hasTextOutput = item.output_modalities.some((m) => String(m).toLowerCase() === 'text');
    if (!hasTextOutput) {
      return { isChat: false, reason: 'Model does not declare text output modality' };
    }
  }

  // 5. Conservative fallback when /v1/models omits metadata: exclude only clearly non-chat families
  if (NON_CHAT_ID_FALLBACK_RE.test(item.id)) {
    return { isChat: false, reason: 'Filtered non-chat model family (no endpoint metadata returned)' };
  }

  return {
    isChat: true,
    reason: 'Cloud inference via NVIDIA NIM (no endpoint metadata returned)',
  };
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
  private lastErrorCode: AiErrorCode | null = null;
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
      id: 'nvidia',
      name: this.name,
      kind: this.kind,
      configured,
      reachable: configured ? this.lastReachable : null,
      status,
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
      this.lastError = 'NVIDIA API key is not configured.';
      this.lastErrorCode = 'missing_key';
      return {
        ok: false,
        providerId: 'nvidia',
        latencyMs: 0,
        modelsCount: 0,
        error: 'NVIDIA API key is not configured.',
        errorCode: 'missing_key',
        structuredError: createStructuredError({
          category: 'authentication',
          errorCode: 'missing_key',
          provider: 'nvidia',
          message: 'NVIDIA API key is not configured.',
          retryable: false,
        }),
      };
    }
    const timeoutMs = options.timeoutMs ?? 10000;
    const { controller, cancelTimer, didTimeout } = createLinkedTimeoutController(timeoutMs);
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
        this.lastErrorCode = classified.errorCode;
        this.lastCheckedAt = new Date().toISOString();
        return {
          ok: false,
          providerId: 'nvidia',
          latencyMs,
          modelsCount: 0,
          error: classified.error,
          errorCode: classified.errorCode,
          structuredError: createStructuredError({
            category: classified.category,
            errorCode: classified.errorCode,
            provider: 'nvidia',
            httpStatus: resp.status,
            message: classified.error,
            retryable: classified.retryable,
          }),
        };
      }
      const data = (await resp.json()) as { data?: NvidiaModelCatalogEntry[] };
      const rawList = Array.isArray(data.data) ? data.data : [];
      const models: ModelInfo[] = [];
      for (const item of rawList) {
        if (!item || typeof item.id !== 'string' || !item.id.trim()) continue;
        const classification = classifyNvidiaChatModel(item);
        if (!classification.isChat) continue;
        models.push({
          id: `nvidia:${item.id}`,
          name: item.name || item.id,
          family: item.owned_by || item.id.split('/')[0] || 'NVIDIA',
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
          compatReasons: [classification.reason],
        });
      }
      this.cachedModels = models;
      this.lastReachable = true;
      this.lastError = null;
      this.lastErrorCode = null;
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
      const timedOut = didTimeout();
      const errorCode: AiErrorCode = timedOut ? 'timeout' : 'connection_failed';
      const category = timedOut ? 'timeout' : 'connectivity';
      const message = timedOut
        ? 'NVIDIA NIM connection test timed out.'
        : err instanceof Error
          ? err.message
          : 'Connection failed';
      this.lastReachable = false;
      this.lastError = message;
      this.lastErrorCode = errorCode;
      this.lastCheckedAt = new Date().toISOString();
      return {
        ok: false,
        providerId: 'nvidia',
        latencyMs,
        modelsCount: 0,
        error: message,
        errorCode,
        structuredError: createStructuredError({
          category,
          errorCode,
          provider: 'nvidia',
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
    const test = await this.testConnection(options);
    if (!test.ok) {
      return {
        ok: false,
        models: [],
        error: test.error,
        errorCode: test.errorCode,
        structuredError: test.structuredError,
      };
    }
    return { ok: true, models: test.models ?? this.cachedModels };
  }

  public async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResult> {
    const startedAt = Date.now();
    const apiKey = this.resolveKey();
    if (!apiKey) {
      this.lastError = 'NVIDIA API key is not configured.';
      this.lastErrorCode = 'missing_key';
      return {
        ok: false,
        providerId: 'nvidia',
        requestedModelId: request.modelId,
        error: 'NVIDIA API key is not configured.',
        errorCode: 'missing_key',
        structuredError: createStructuredError({
          category: 'authentication',
          errorCode: 'missing_key',
          provider: 'nvidia',
          modelId: request.modelId,
          message: 'NVIDIA API key is not configured.',
          retryable: false,
        }),
        retryable: false,
        latencyMs: 0,
      };
    }

    const rawSlug = request.modelId.startsWith('nvidia:') ? request.modelId.slice('nvidia:'.length) : request.modelId;
    const timeoutMs = request.timeoutMs ?? 60000;
    const { controller, cancelTimer, didTimeout } = createLinkedTimeoutController(timeoutMs);

    const onExternalAbort = () => controller.abort('cancelled');
    if (request.signal) {
      if (request.signal.aborted) {
        cancelTimer();
        return {
          ok: false,
          providerId: 'nvidia',
          requestedModelId: request.modelId,
          error: 'Request cancelled.',
          errorCode: 'aborted',
          structuredError: createStructuredError({
            category: 'aborted',
            errorCode: 'aborted',
            provider: 'nvidia',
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
          providerId: 'nvidia',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: classified.error,
          errorCode: classified.errorCode,
          structuredError: createStructuredError({
            category: classified.category,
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
          providerId: 'nvidia',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: streamResult.error,
          errorCode: streamResult.errorCode,
          structuredError: createStructuredError({
            category: streamResult.category,
            errorCode: streamResult.errorCode,
            provider: 'nvidia',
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
      const timedOut = didTimeout();
      if (timedOut) {
        const message = 'NVIDIA NIM request timed out.';
        this.lastReachable = false;
        this.lastError = message;
        this.lastErrorCode = 'timeout';
        this.lastCheckedAt = new Date().toISOString();
        return {
          ok: false,
          providerId: 'nvidia',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: message,
          errorCode: 'timeout',
          structuredError: createStructuredError({
            category: 'timeout',
            errorCode: 'timeout',
            provider: 'nvidia',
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
          providerId: 'nvidia',
          requestedModelId: request.modelId,
          actualModelId: rawSlug,
          error: 'Request cancelled.',
          errorCode: 'aborted',
          structuredError: createStructuredError({
            category: 'aborted',
            errorCode: 'aborted',
            provider: 'nvidia',
            modelId: rawSlug,
            message: 'Request cancelled.',
            retryable: false,
          }),
          retryable: false,
          latencyMs,
        };
      }
      const message = err instanceof Error ? err.message : 'NVIDIA completion failed.';
      this.lastReachable = false;
      this.lastError = message;
      this.lastErrorCode = 'connection_failed';
      this.lastCheckedAt = new Date().toISOString();
      return {
        ok: false,
        providerId: 'nvidia',
        requestedModelId: request.modelId,
        actualModelId: rawSlug,
        error: message,
        errorCode: 'connection_failed',
        structuredError: createStructuredError({
          category: 'connectivity',
          errorCode: 'connection_failed',
          provider: 'nvidia',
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
