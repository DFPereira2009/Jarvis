import type { AiErrorCode } from '../../src/shared/types';
import { validateLocalLoopbackUrl } from '../../src/shared/voiceCatalog';
import {
  buildOpenAiCompatibleUserContent,
  createLinkedTimeoutController,
  createStructuredError,
  readOpenAiCompatibleChatResponse,
  type ProviderCompletionRequest,
  type ProviderCompletionResult,
  type ProviderTestResult,
} from './types';

/**
 * Default local loopback base URL exposed by Magnitude (`magnitudedev/magnitude`, Apache-2.0)
 * when running via Magnitude Desktop or `magnitude serve`.
 *
 * Endpoints:
 *   GET  {baseUrl}/models
 *   POST {baseUrl}/chat/completions
 *
 * Magnitude is strictly OPTIONAL and external — Jarvis does NOT bundle, install,
 * or auto-download Magnitude binaries or models.
 */
export const MAGNITUDE_DEFAULT_BASE_URL = 'http://127.0.0.1:10100/inference/v1';

export interface MagnitudeAdapterOptions {
  getBaseUrl?: () => string;
  fetchImpl?: typeof fetch;
}

export interface MagnitudeSummary {
  id: 'magnitude';
  name: string;
  kind: 'local';
  installedExternally: boolean;
  configured: boolean;
  reachable: boolean | null;
  status: 'ready' | 'offline' | 'unconfigured' | 'temporarily_unavailable';
  endpoint: string;
  modelsCount: number;
  lastError: string | null;
  lastCheckedAt: string | null;
  capabilities: {
    chat: boolean;
    streaming: boolean;
    vision: boolean;
    tools: boolean;
    modelDiscovery: boolean;
    customEndpoint: boolean;
    tieredMemoryHint: boolean;
  };
  license: 'Apache-2.0 (external optional runtime)';
  notes: string[];
}

export interface MagnitudeDiscoveredModel {
  id: string;
  name: string;
  providerId: 'magnitude';
  family: string;
  contextLength: number;
  installed: boolean;
  loaded: boolean;
  status: 'ready';
  capabilities: string[];
  strengths: string[];
  source: 'discovered';
  notes: string[];
}

interface MagnitudeModelItem {
  id?: string;
  object?: string;
  owned_by?: string;
  context_length?: number;
}

/**
 * Validates that a Magnitude endpoint strictly targets local loopback HTTP(S)
 * with no embedded credentials, preventing unintended cloud egress or SSRF.
 */
export function validateMagnitudeEndpoint(rawUrl: string | null | undefined): {
  ok: true;
  baseUrl: string;
} | {
  ok: false;
  error: string;
} {
  const candidate = (rawUrl ?? '').trim() || MAGNITUDE_DEFAULT_BASE_URL;
  const check = validateLocalLoopbackUrl(candidate, { allowEmpty: false });
  if (!check.ok) {
    return {
      ok: false,
      error: `Magnitude endpoint must be a local loopback URL (127.0.0.1 / localhost / ::1): ${check.error}`,
    };
  }
  const normalized = check.endpoint.replace(/\/+$/, '');
  return { ok: true, baseUrl: normalized };
}

export class MagnitudeProviderAdapter {
  public readonly id = 'magnitude' as const;
  public readonly name = 'Magnitude (Local Tiered Inference)';
  public readonly kind = 'local' as const;
  public readonly capabilities = {
    chat: true,
    streaming: true,
    vision: false,
    tools: false,
    modelDiscovery: true,
    customEndpoint: true,
    tieredMemoryHint: true,
  };

  private readonly getBaseUrlFn: () => string;
  private readonly fetchImpl: typeof fetch;
  private lastCheckedAt: string | null = null;
  private lastError: string | null = null;
  private lastErrorCode: AiErrorCode | null = null;
  private lastReachable: boolean | null = null;
  private cachedModels: MagnitudeDiscoveredModel[] = [];

  constructor(options: MagnitudeAdapterOptions = {}) {
    this.getBaseUrlFn =
      options.getBaseUrl ?? (() => process.env.MAGNITUDE_BASE_URL || MAGNITUDE_DEFAULT_BASE_URL);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public getBaseUrl(): string {
    return (this.getBaseUrlFn() || MAGNITUDE_DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  }

  public resetState(): void {
    this.lastCheckedAt = null;
    this.lastError = null;
    this.lastErrorCode = null;
    this.lastReachable = null;
    this.cachedModels = [];
  }

  public getLastReachable(): boolean | null {
    return this.lastReachable;
  }

  public getLastError(): string | null {
    return this.lastError;
  }

  public getSummary(): MagnitudeSummary {
    const validated = validateMagnitudeEndpoint(this.getBaseUrl());
    const status: MagnitudeSummary['status'] = !validated.ok
      ? 'unconfigured'
      : this.lastReachable === true
        ? 'ready'
        : this.lastReachable === false
          ? 'offline'
          : 'unconfigured';
    return {
      id: 'magnitude',
      name: this.name,
      kind: 'local',
      installedExternally: this.lastReachable === true,
      configured: validated.ok,
      reachable: this.lastReachable,
      status,
      endpoint: validated.ok ? validated.baseUrl : this.getBaseUrl(),
      modelsCount: this.cachedModels.length,
      lastError: this.lastError,
      lastCheckedAt: this.lastCheckedAt,
      capabilities: { ...this.capabilities },
      license: 'Apache-2.0 (external optional runtime)',
      notes: [
        'Optional external runtime — start Magnitude Desktop or `magnitude serve` separately on loopback port 10100.',
        'Jarvis never bundles, auto-installs, or downloads Magnitude binaries or model weights.',
        'Strictly restricted to local loopback addresses (no silent cloud fallback).',
      ],
    };
  }

  public async testConnection(options?: { timeoutMs?: number }): Promise<
    Omit<ProviderTestResult, 'providerId' | 'models'> & {
      providerId: 'magnitude';
      models?: MagnitudeDiscoveredModel[];
    }
  > {
    const started = Date.now();
    this.lastCheckedAt = new Date().toISOString();
    const validated = validateMagnitudeEndpoint(this.getBaseUrl());
    if (!validated.ok) {
      this.lastReachable = false;
      this.lastError = validated.error;
      this.lastErrorCode = 'policy_blocked';
      return {
        ok: false,
        providerId: 'magnitude',
        latencyMs: Date.now() - started,
        modelsCount: 0,
        endpoint: this.getBaseUrl(),
        error: validated.error,
        errorCode: 'policy_blocked',
      };
    }

    const discovered = await this.discoverModels({ timeoutMs: options?.timeoutMs ?? 4_000 });
    return {
      ok: discovered.ok,
      providerId: 'magnitude',
      latencyMs: Date.now() - started,
      modelsCount: discovered.models.length,
      endpoint: validated.baseUrl,
      error: discovered.error,
      errorCode: discovered.errorCode,
      models: discovered.models,
    };
  }

  public async discoverModels(options?: { timeoutMs?: number }): Promise<{
    ok: boolean;
    models: MagnitudeDiscoveredModel[];
    error?: string;
    errorCode?: AiErrorCode;
  }> {
    this.lastCheckedAt = new Date().toISOString();
    const validated = validateMagnitudeEndpoint(this.getBaseUrl());
    if (!validated.ok) {
      this.lastReachable = false;
      this.lastError = validated.error;
      this.lastErrorCode = 'policy_blocked';
      return { ok: false, models: [], error: validated.error, errorCode: 'policy_blocked' };
    }

    const { controller, cancelTimer, didTimeout } = createLinkedTimeoutController(
      Math.max(500, Math.min(15_000, options?.timeoutMs ?? 4_000))
    );
    try {
      const resp = await this.fetchImpl(`${validated.baseUrl}/models`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
        redirect: 'error',
      });
      if (resp.url) {
        const redirCheck = validateMagnitudeEndpoint(resp.url);
        if (!redirCheck.ok) {
          throw new Error('redirect_outside_loopback');
        }
      }
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        const msg = `Magnitude /models returned HTTP ${resp.status}${body ? `: ${body.slice(0, 120)}` : ''}.`;
        this.lastReachable = false;
        this.lastError = msg;
        this.lastErrorCode = 'provider_error';
        return { ok: false, models: [], error: msg, errorCode: 'provider_error' };
      }
      const payload = (await resp.json().catch(() => ({}))) as { data?: MagnitudeModelItem[] };
      const rawItems = Array.isArray(payload.data) ? payload.data : [];
      const models: MagnitudeDiscoveredModel[] = rawItems
        .filter((item): item is MagnitudeModelItem & { id: string } => typeof item?.id === 'string' && Boolean(item.id.trim()))
        .map((item) => {
          const cleanId = item.id.trim();
          const ctxWindow =
            typeof item.context_length === 'number' && Number.isFinite(item.context_length) && item.context_length > 0
              ? Math.floor(item.context_length)
              : 8192;
          return {
            id: `magnitude:${cleanId}`,
            name: cleanId,
            providerId: 'magnitude',
            family: 'magnitude',
            source: 'discovered',
            capabilities: ['chat', 'local'],
            strengths: ['tiered-local-inference'],
            contextLength: ctxWindow,
            installed: true,
            loaded: false,
            status: 'ready',
            notes: ['External local model served by Magnitude (/inference/v1).'],
          };
        });
      this.cachedModels = models;
      this.lastReachable = true;
      this.lastError = null;
      this.lastErrorCode = null;
      return { ok: true, models };
    } catch (err) {
      const msg = didTimeout()
        ? `Timed out reaching Magnitude at ${validated.baseUrl}.`
        : err instanceof Error && err.message === 'redirect_outside_loopback'
          ? 'Blocked redirect outside local loopback from Magnitude endpoint.'
          : `Magnitude is not reachable at ${validated.baseUrl}. Start Magnitude Desktop or \`magnitude serve\` to enable it.`;
      this.lastReachable = false;
      this.lastError = msg;
      this.lastErrorCode = didTimeout() ? 'timeout' : 'connection_failed';
      return { ok: false, models: [], error: msg, errorCode: this.lastErrorCode };
    } finally {
      cancelTimer();
    }
  }

  public async complete(request: ProviderCompletionRequest): Promise<
    | (Omit<Extract<ProviderCompletionResult, { ok: true }>, 'providerId'> & { providerId: 'magnitude' })
    | (Omit<Extract<ProviderCompletionResult, { ok: false }>, 'providerId' | 'structuredError'> & {
        providerId: 'magnitude';
        structuredError: Omit<ReturnType<typeof createStructuredError>, 'provider'> & { provider: 'magnitude' };
      })
  > {
    const started = Date.now();
    const rawModelId = request.modelId.replace(/^magnitude:/, '').trim();
    const validated = validateMagnitudeEndpoint(this.getBaseUrl());
    if (!validated.ok) {
      return {
        ok: false,
        providerId: 'magnitude',
        requestedModelId: request.modelId,
        error: validated.error,
        errorCode: 'policy_blocked',
        structuredError: {
          ...createStructuredError({
            category: 'policy',
            errorCode: 'policy_blocked',
            provider: 'unknown',
            modelId: request.modelId,
            message: validated.error,
            retryable: false,
          }),
          provider: 'magnitude',
        },
        retryable: false,
        latencyMs: Date.now() - started,
      };
    }

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }> = [];
    if (request.systemPrompt?.trim()) {
      messages.push({ role: 'system', content: request.systemPrompt.trim() });
    }
    if (Array.isArray(request.history)) {
      for (const h of request.history) {
        messages.push({ role: h.role, content: h.content });
      }
    }
    messages.push({
      role: 'user',
      content: buildOpenAiCompatibleUserContent(request.userPrompt, request.images),
    });

    const isStream = Boolean(request.stream && request.onToken);
    const { controller, cancelTimer, didTimeout } = createLinkedTimeoutController(
      Math.max(2_000, request.timeoutMs ?? 60_000)
    );
    const onExternalAbort = () => controller.abort(request.signal?.reason);
    if (request.signal) {
      if (request.signal.aborted) {
        cancelTimer();
        return {
          ok: false,
          providerId: 'magnitude',
          requestedModelId: request.modelId,
          error: 'Request cancelled.',
          errorCode: 'aborted',
          structuredError: {
            ...createStructuredError({
              category: 'aborted',
              errorCode: 'aborted',
              provider: 'unknown',
              modelId: request.modelId,
              message: 'Request cancelled.',
              retryable: false,
            }),
            provider: 'magnitude',
          },
          retryable: false,
          latencyMs: Date.now() - started,
        };
      }
      request.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const resp = await this.fetchImpl(`${validated.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: isStream ? 'text/event-stream, application/json' : 'application/json',
        },
        body: JSON.stringify({
          model: rawModelId,
          messages,
          stream: isStream,
          ...(typeof request.temperature === 'number' ? { temperature: request.temperature } : {}),
          ...(typeof request.maxTokens === 'number' ? { max_tokens: request.maxTokens } : {}),
        }),
        signal: controller.signal,
        redirect: 'error',
      });
      if (!resp.ok) {
        const bodyText = await resp.text().catch(() => '');
        const msg = `Magnitude /chat/completions returned HTTP ${resp.status}${bodyText ? `: ${bodyText.slice(0, 140)}` : ''}.`;
        const retryable = resp.status >= 500 || resp.status === 429;
        const errorCode: AiErrorCode = resp.status === 429 ? 'rate_limit' : resp.status === 404 ? 'model_not_found' : 'provider_error';
        this.lastError = msg;
        this.lastErrorCode = errorCode;
        return {
          ok: false,
          providerId: 'magnitude',
          requestedModelId: request.modelId,
          error: msg,
          errorCode,
          structuredError: {
            ...createStructuredError({
              category: resp.status === 429 ? 'rate_limit' : 'provider',
              errorCode,
              provider: 'unknown',
              modelId: request.modelId,
              httpStatus: resp.status,
              message: msg,
              retryable,
            }),
            provider: 'magnitude',
          },
          retryable,
          latencyMs: Date.now() - started,
        };
      }
      const parsed = await readOpenAiCompatibleChatResponse({
        body: resp.body,
        contentType: resp.headers.get('content-type'),
        isStream,
        onToken: request.onToken,
        signal: controller.signal,
        externalSignal: request.signal,
        didTimeout,
      });
      if (!parsed.ok) {
        return {
          ok: false,
          providerId: 'magnitude',
          requestedModelId: request.modelId,
          error: parsed.error,
          errorCode: parsed.errorCode,
          structuredError: {
            ...createStructuredError({
              category: parsed.category,
              errorCode: parsed.errorCode,
              provider: 'unknown',
              modelId: request.modelId,
              message: parsed.error,
              retryable: parsed.retryable,
            }),
            provider: 'magnitude',
          },
          retryable: parsed.retryable,
          latencyMs: Date.now() - started,
        };
      }
      this.lastReachable = true;
      this.lastError = null;
      this.lastErrorCode = null;
      return {
        ok: true,
        providerId: 'magnitude',
        text: parsed.text,
        requestedModelId: request.modelId,
        actualModelId: `magnitude:${parsed.model || rawModelId}`,
        latencyMs: Date.now() - started,
        finishReason: parsed.finishReason,
      };
    } catch (err) {
      const isAbort = Boolean(request.signal?.aborted);
      const code: AiErrorCode = didTimeout() ? 'timeout' : isAbort ? 'aborted' : 'connection_failed';
      const msg = didTimeout()
        ? 'Magnitude inference request timed out.'
        : isAbort
          ? 'Request cancelled.'
          : err instanceof Error
            ? `Failed to reach Magnitude: ${err.message}`
            : 'Failed to reach local Magnitude endpoint.';
      if (!isAbort) {
        this.lastReachable = false;
        this.lastError = msg;
        this.lastErrorCode = code;
      }
      return {
        ok: false,
        providerId: 'magnitude',
        requestedModelId: request.modelId,
        error: msg,
        errorCode: code,
        structuredError: {
          ...createStructuredError({
            category: didTimeout() ? 'timeout' : isAbort ? 'aborted' : 'connectivity',
            errorCode: code,
            provider: 'unknown',
            modelId: request.modelId,
            message: msg,
            retryable: !isAbort,
          }),
          provider: 'magnitude',
        },
        retryable: !isAbort,
        latencyMs: Date.now() - started,
      };
    } finally {
      if (request.signal) request.signal.removeEventListener('abort', onExternalAbort);
      cancelTimer();
    }
  }
}
