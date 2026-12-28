import type { AiErrorCode, AiErrorCategory, AiProviderId, AiProviderSummary, AiStructuredError, ModelInfo } from '../../src/shared/types';

export interface ProviderCapabilities {
  chat: boolean;
  streaming: boolean;
  vision: boolean;
  tools: boolean;
  modelDiscovery: boolean;
  customEndpoint: boolean;
}

export interface ProviderImageInput {
  base64: string;
  mimeType: string;
}

export interface ProviderCompletionRequest {
  modelId: string;
  systemPrompt?: string;
  userPrompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  images?: ProviderImageInput[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  stream?: boolean;
  onToken?: (chunk: string) => void;
}

export function buildOpenAiCompatibleUserContent(
  text: string,
  images?: ProviderImageInput[]
): string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> {
  const validImages = (images ?? []).filter(
    (img) => img && typeof img.base64 === 'string' && img.base64.trim().length > 0
  );
  if (validImages.length === 0) return text;
  const parts: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = [
    { type: 'text', text },
  ];
  for (const img of validImages) {
    const cleanBase64 = img.base64.replace(/^data:[^;]+;base64,/i, '').trim();
    const safeMime = img.mimeType === 'image/png' ? 'image/png' : img.mimeType === 'image/webp' ? 'image/webp' : 'image/jpeg';
    parts.push({
      type: 'image_url',
      image_url: { url: `data:${safeMime};base64,${cleanBase64}` },
    });
  }
  return parts;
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

function sanitizeProviderErrorDetail(raw: string): string {
  return raw
    .replace(/\b(nvapi|sk-or|sk)-[A-Za-z0-9._-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);
}

export function classifyProviderStatusFromErrorCode(
  errorCode: AiErrorCode | null | undefined
): AiProviderSummary['status'] {
  if (errorCode === 'missing_key') return 'unconfigured';
  if (errorCode === 'auth_failed') return 'auth_failed';
  return 'temporarily_unavailable';
}

export function classifyOpenAiCompatibleHttpError(
  status: number,
  bodyText: string,
  provider: AiProviderId
): {
  error: string;
  errorCode: AiErrorCode;
  category: AiErrorCategory;
  retryable: boolean;
} {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: string | { message?: string; code?: string | number; type?: string };
      message?: string;
      detail?: string;
      title?: string;
    };
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      detail = parsed.error.trim();
    } else if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
      detail = parsed.error.message.trim();
    } else if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
      detail = parsed.title ? `${parsed.title}: ${parsed.detail.trim()}` : parsed.detail.trim();
    } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
      detail = parsed.message.trim();
    }
  } catch {
    detail = bodyText.trim();
  }
  detail = sanitizeProviderErrorDetail(detail);

  const combined = detail.toLowerCase();
  if (
    status === 401 ||
    status === 403 ||
    /\b(unauthorized|invalid api key|authentication failed|token expired|invalid token|incorrect api key)\b/i.test(combined)
  ) {
    return {
      error: detail || `${provider} API key is invalid or unauthorized.`,
      errorCode: 'auth_failed',
      category: 'authentication',
      retryable: false,
    };
  }
  if (
    status === 402 ||
    /\b(insufficient credits?|payment required|billing|out of credits|credit balance)\b/i.test(combined)
  ) {
    return {
      error: detail || `${provider} account has insufficient credits or requires billing (HTTP 402).`,
      errorCode: 'billing_required',
      category: 'billing',
      retryable: false,
    };
  }
  if (
    status === 429 ||
    /\b(rate limit|too many requests|quota exceeded)\b/i.test(combined)
  ) {
    return {
      error: detail || `${provider} rate limit exceeded. Please wait before retrying.`,
      errorCode: 'rate_limit',
      category: 'rate_limit',
      retryable: true,
    };
  }
  if (
    status === 404 ||
    /\b(model not found|does not exist|unknown model|invalid model)\b/i.test(combined)
  ) {
    return {
      error: detail || `Requested model was not found on ${provider}.`,
      errorCode: 'model_not_found',
      category: 'provider',
      retryable: false,
    };
  }
  if (/\b(context length|context window|token limit|maximum context|prompt is too long)\b/i.test(combined)) {
    return {
      error: detail || `Prompt exceeds ${provider} context window.`,
      errorCode: 'context_overflow',
      category: 'configuration',
      retryable: false,
    };
  }
  if (status === 408 || status === 504) {
    return {
      error: detail || `${provider} request timed out (HTTP ${status}).`,
      errorCode: 'timeout',
      category: 'timeout',
      retryable: true,
    };
  }
  if (status === 400 || status === 422) {
    return {
      error: detail || `${provider} rejected the request (HTTP ${status}).`,
      errorCode: 'invalid_request',
      category: 'configuration',
      retryable: false,
    };
  }
  return {
    error: detail || `${provider} API returned HTTP ${status}.`,
    errorCode: 'provider_error',
    category: 'provider',
    retryable: status >= 500,
  };
}

export function createLinkedTimeoutController(timeoutMs: number): {
  controller: AbortController;
  cancelTimer: () => void;
  didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort('timeout');
  }, timeoutMs);
  return {
    controller,
    cancelTimer: () => clearTimeout(timer),
    didTimeout: () => timedOut,
  };
}

interface OpenAiChatPayload {
  model?: string;
  choices?: Array<{
    delta?: {
      content?: string | Array<{ type?: string; text?: string }> | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: unknown[];
      function_call?: unknown;
    };
    message?: {
      content?: string | Array<{ type?: string; text?: string }> | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: unknown[];
      function_call?: unknown;
    };
    finish_reason?: string | null;
  }>;
  error?: string | { message?: string };
}

function extractAssistantText(
  content: string | Array<{ type?: string; text?: string }> | null | undefined
): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

export async function readOpenAiCompatibleChatResponse(options: {
  body: ReadableStream<Uint8Array> | null;
  contentType?: string | null;
  isStream: boolean;
  onToken?: (token: string) => void;
  signal?: AbortSignal;
  externalSignal?: AbortSignal;
  didTimeout?: () => boolean;
}): Promise<
  | { ok: true; text: string; finishReason?: string; model?: string }
  | {
      ok: false;
      error: string;
      errorCode: AiErrorCode;
      category: AiErrorCategory;
      retryable: boolean;
      model?: string;
      finishReason?: string;
    }
> {
  const { body, contentType, isStream, onToken, signal, externalSignal, didTimeout } = options;
  if (!body) {
    return {
      ok: false,
      error: 'Provider returned an empty response stream.',
      errorCode: 'empty_response',
      category: 'provider',
      retryable: true,
    };
  }

  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const expectSse = isStream || Boolean(contentType?.toLowerCase().includes('text/event-stream'));

  let accumulatedText = '';
  let finishReason: string | undefined;
  let servedModel: string | undefined;
  let sawReasoningContent = false;
  let sawToolCalls = false;
  let parsedFrameCount = 0;
  let malformedFrameCount = 0;

  const processPayload = (
    parsed: OpenAiChatPayload
  ):
    | { ok: true }
    | {
        ok: false;
        error: string;
        errorCode: AiErrorCode;
        category: AiErrorCategory;
        retryable: boolean;
      } => {
    const errMsg =
      typeof parsed.error === 'string'
        ? parsed.error.trim()
        : typeof parsed.error?.message === 'string'
          ? parsed.error.message.trim()
          : '';
    if (errMsg) {
      return {
        ok: false,
        error: sanitizeProviderErrorDetail(errMsg),
        errorCode: 'provider_error',
        category: 'provider',
        retryable: false,
      };
    }

    parsedFrameCount += 1;
    if (typeof parsed.model === 'string' && parsed.model.trim()) {
      servedModel = parsed.model.trim();
    }

    const choice = parsed.choices?.[0];
    if (!choice) return { ok: true };

    const container = choice.delta ?? choice.message;
    if (container) {
      const token = extractAssistantText(container.content);
      if (token) {
        accumulatedText += token;
        if (isStream && onToken) onToken(token);
      }
      if (
        (typeof container.reasoning_content === 'string' && container.reasoning_content.trim().length > 0) ||
        (typeof container.reasoning === 'string' && container.reasoning.trim().length > 0)
      ) {
        sawReasoningContent = true;
      }
      if (
        (Array.isArray(container.tool_calls) && container.tool_calls.length > 0) ||
        Boolean(container.function_call)
      ) {
        sawToolCalls = true;
      }
    }

    if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
      finishReason = choice.finish_reason;
    }
    return { ok: true };
  };

  const processSseLine = (
    rawLine: string
  ):
    | { ok: true }
    | {
        ok: false;
        error: string;
        errorCode: AiErrorCode;
        category: AiErrorCategory;
        retryable: boolean;
      } => {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith(':')) return { ok: true };
    if (trimmed === 'data: [DONE]' || trimmed === '[DONE]') return { ok: true };

    const jsonStr = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
    if (!jsonStr) return { ok: true };

    try {
      const parsed = JSON.parse(jsonStr) as OpenAiChatPayload;
      return processPayload(parsed);
    } catch {
      malformedFrameCount += 1;
      return { ok: true };
    }
  };

  try {
    if (!expectSse) {
      let fullBody = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        fullBody += decoder.decode(value, { stream: true });
      }
      fullBody += decoder.decode();
      const trimmedBody = fullBody.trim();
      if (!trimmedBody) {
        return {
          ok: false,
          error: 'Provider returned an empty response body.',
          errorCode: 'empty_response',
          category: 'provider',
          retryable: true,
        };
      }
      let parsed: OpenAiChatPayload;
      try {
        parsed = JSON.parse(trimmedBody) as OpenAiChatPayload;
      } catch {
        return {
          ok: false,
          error: 'Provider returned malformed JSON response.',
          errorCode: 'provider_error',
          category: 'provider',
          retryable: false,
        };
      }
      const res = processPayload(parsed);
      if (!res.ok) return res;
    } else {
      let buffer = '';
      let rawBody = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const decoded = decoder.decode(value, { stream: true });
        buffer += decoded;
        if (parsedFrameCount === 0 && rawBody.length < 262_144) {
          rawBody += decoded;
        }

        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const res = processSseLine(line);
          if (!res.ok) return res;
        }
      }

      // Flush decoder and process any trailing buffer line without a newline at EOF
      const trailing = decoder.decode();
      buffer += trailing;
      if (parsedFrameCount === 0 && rawBody.length < 262_144) {
        rawBody += trailing;
      }

      if (buffer.trim()) {
        const res = processSseLine(buffer);
        if (!res.ok) return res;
      }

      // Fallback: upstream unexpectedly returned a pretty-printed/non-SSE JSON object
      if (parsedFrameCount === 0 && rawBody.trim()) {
        try {
          const parsed = JSON.parse(rawBody.trim()) as OpenAiChatPayload;
          const res = processPayload(parsed);
          if (!res.ok) return res;
        } catch {
          if (malformedFrameCount > 0) {
            return {
              ok: false,
              error: 'Provider returned malformed stream data.',
              errorCode: 'provider_error',
              category: 'provider',
              retryable: false,
            };
          }
        }
      }
    }

    if (parsedFrameCount === 0) {
      return {
        ok: false,
        error:
          malformedFrameCount > 0
            ? 'Provider returned malformed response data.'
            : 'Provider returned an empty response.',
        errorCode: malformedFrameCount > 0 ? 'provider_error' : 'empty_response',
        category: 'provider',
        retryable: malformedFrameCount === 0,
      };
    }

    if (!accumulatedText.trim()) {
      if (sawToolCalls || finishReason === 'tool_calls') {
        return {
          ok: false,
          error: 'Model returned tool calls without assistant text content.',
          errorCode: 'empty_response',
          category: 'provider',
          retryable: false,
          model: servedModel,
          finishReason,
        };
      }
      if (sawReasoningContent) {
        return {
          ok: false,
          error:
            'Model returned internal reasoning without a final assistant answer. Increase max_tokens or choose a non-reasoning model.',
          errorCode: 'empty_response',
          category: 'provider',
          retryable: false,
          model: servedModel,
          finishReason,
        };
      }
      return {
        ok: false,
        error: 'Provider returned an empty assistant message.',
        errorCode: 'empty_response',
        category: 'provider',
        retryable: true,
        model: servedModel,
        finishReason,
      };
    }

    return { ok: true, text: accumulatedText, finishReason, model: servedModel };
  } catch (err) {
    const timedOut = Boolean(didTimeout?.());
    if (timedOut) {
      return {
        ok: false,
        error: 'Request timed out while waiting for provider response.',
        errorCode: 'timeout',
        category: 'timeout',
        retryable: true,
      };
    }
    const isAbort =
      Boolean(externalSignal?.aborted) ||
      Boolean(signal?.aborted) ||
      (err instanceof Error && err.name === 'AbortError');
    if (isAbort) {
      return {
        ok: false,
        error: 'Request cancelled.',
        errorCode: 'aborted',
        category: 'aborted',
        retryable: false,
      };
    }
    return {
      ok: false,
      error: err instanceof Error ? sanitizeProviderErrorDetail(err.message) : 'Failed to read response stream.',
      errorCode: 'connection_failed',
      category: 'connectivity',
      retryable: true,
    };
  }
}

export function maskKeyHint(apiKey: string | null): string | null {
  if (!apiKey || apiKey.length < 8) return null;
  return `${apiKey.slice(0, 4)}...${apiKey.slice(-4)}`;
}
