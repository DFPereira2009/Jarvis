import type { AiErrorCode, AiErrorCategory, AiProviderId, AiProviderSummary, AiStructuredError, ModelInfo } from '../../src/shared/types';

export interface ProviderCapabilities {
  chat: boolean;
  streaming: boolean;
  vision: boolean;
  tools: boolean;
  modelDiscovery: boolean;
  customEndpoint: boolean;
}

export interface ProviderCompletionRequest {
  modelId: string;
  systemPrompt?: string;
  userPrompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  stream?: boolean;
  onToken?: (chunk: string) => void;
}

export type ProviderCompletionResult =
  | {
      ok: true;
      providerId: AiProviderId;
      text: string;
      thinking?: string;
      requestedModelId: string;
      actualModelId: string;
      latencyMs: number;
      doneReason?: string;
      evalCount?: number;
      finishReason?: string;
    }
  | {
      ok: false;
      providerId: AiProviderId;
      requestedModelId: string;
      actualModelId?: string;
      error: string;
      errorCode: AiErrorCode;
      structuredError: AiStructuredError;
      retryable: boolean;
      latencyMs: number;
    };

export interface ProviderTestResult {
  ok: boolean;
  providerId: AiProviderId;
  latencyMs: number;
  modelsCount: number;
  endpoint?: string;
  error?: string;
  errorCode?: AiErrorCode;
  structuredError?: AiStructuredError;
  models?: ModelInfo[];
}

export interface AiProviderAdapter {
  readonly id: AiProviderId;
  readonly name: string;
  readonly kind: 'local' | 'cloud';
  readonly capabilities: ProviderCapabilities;
  getSummary(): AiProviderSummary;
  resetState?(): void;
  testConnection(options?: { timeoutMs?: number }): Promise<ProviderTestResult>;
  discoverModels(options?: { timeoutMs?: number }): Promise<{
    ok: boolean;
    models: ModelInfo[];
    error?: string;
    errorCode?: AiErrorCode;
    structuredError?: AiStructuredError;
  }>;
  complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResult>;
}

export function createStructuredError(params: {
  category: AiErrorCategory;
  errorCode: AiErrorCode;
  provider: AiProviderId | 'cloud' | 'unknown';
  modelId?: string;
  httpStatus?: number;
  message: string;
  cause?: string;
  retryable: boolean;
  recoveryHint?: string;
}): AiStructuredError {
  return {
    category: params.category,
    errorCode: params.errorCode,
    provider: params.provider,
    modelId: params.modelId,
    httpStatus: params.httpStatus,
    message: params.message,
    cause: params.cause,
    retryable: params.retryable,
    recoveryHint: params.recoveryHint,
  };
}

export function classifyOpenAiCompatibleHttpError(
  status: number,
  bodyText: string,
  provider: AiProviderId
): { error: string; errorCode: AiErrorCode; retryable: boolean } {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string; code?: string } };
    if (typeof parsed.error?.message === 'string' && parsed.error.message.trim()) {
      detail = parsed.error.message.trim();
    }
  } catch {
    detail = bodyText.trim().slice(0, 240);
  }

  const combined = detail.toLowerCase();
  if (status === 401 || status === 403 || /unauthorized|invalid api key|token expired|auth/i.test(combined)) {
    return {
      error: detail || `${provider} API key is invalid or unauthorized.`,
      errorCode: 'auth_failed',
      retryable: false,
    };
  }
  if (status === 402 || /insufficient credits?|payment required|billing|out of credits/i.test(combined)) {
    return {
      error: detail || `${provider} account has insufficient credits or requires billing (HTTP 402).`,
      errorCode: 'rate_limit',
      retryable: false,
    };
  }
  if (status === 429 || /rate limit|quota|exceeded/i.test(combined)) {
    return {
      error: detail || `${provider} rate limit exceeded. Please wait before retrying.`,
      errorCode: 'rate_limit',
      retryable: true,
    };
  }
  if (status === 404 || /model not found|does not exist/i.test(combined)) {
    return {
      error: detail || `Requested model was not found on ${provider}.`,
      errorCode: 'model_not_found',
      retryable: false,
    };
  }
  if (/context|token limit|maximum length/i.test(combined)) {
    return {
      error: detail || `Prompt exceeds ${provider} context window.`,
      errorCode: 'context_overflow',
      retryable: false,
    };
  }
  return {
    error: detail || `${provider} API returned HTTP ${status}.`,
    errorCode: 'provider_error',
    retryable: status >= 500,
  };
}

export function createLinkedTimeoutController(timeoutMs: number): {
  controller: AbortController;
  cancelTimer: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    controller,
    cancelTimer: () => clearTimeout(timer),
  };
}

export async function readOpenAiCompatibleChatResponse(options: {
  body: ReadableStream<Uint8Array> | null;
  isStream: boolean;
  onToken?: (token: string) => void;
  signal?: AbortSignal;
}): Promise<
  | { ok: true; text: string; finishReason?: string; model?: string }
  | { ok: false; error: string; errorCode: AiErrorCode }
> {
  const { body, isStream, onToken, signal } = options;
  if (!body) {
    return { ok: false, error: 'Empty response stream.', errorCode: 'provider_error' };
  }

  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let accumulatedText = '';
  let finishReason: string | undefined;
  let servedModel: string | undefined;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(':')) continue;
        if (trimmed === 'data: [DONE]') continue;

        const jsonStr = trimmed.startsWith('data: ') ? trimmed.slice(6).trim() : trimmed;
        if (!jsonStr) continue;

        try {
          const parsed = JSON.parse(jsonStr) as {
            model?: string;
            choices?: Array<{
              delta?: { content?: string };
              message?: { content?: string };
              finish_reason?: string;
            }>;
            error?: { message?: string };
          };

          if (parsed.error?.message) {
            return { ok: false, error: parsed.error.message, errorCode: 'provider_error' };
          }
          if (typeof parsed.model === 'string' && parsed.model.trim()) {
            servedModel = parsed.model.trim();
          }

          const choice = parsed.choices?.[0];
          const token = choice?.delta?.content ?? choice?.message?.content ?? '';
          if (token) {
            accumulatedText += token;
            if (isStream && onToken) onToken(token);
          }
          if (choice?.finish_reason) {
            finishReason = choice.finish_reason;
          }
        } catch {
          // ignore malformed SSE frames
        }
      }
    }

    return { ok: true, text: accumulatedText, finishReason, model: servedModel };
  } catch (err) {
    const isAbort = Boolean(signal?.aborted) || (err instanceof Error && err.name === 'AbortError');
    return {
      ok: false,
      error: isAbort ? 'Request cancelled.' : err instanceof Error ? err.message : 'Failed to read response stream.',
      errorCode: isAbort ? 'aborted' : 'connection_failed',
    };
  }
}

export function maskKeyHint(apiKey: string | null): string | null {
  if (!apiKey || apiKey.length < 8) return null;
  return `${apiKey.slice(0, 4)}...${apiKey.slice(-4)}`;
}
