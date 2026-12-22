import type {
  LangSearchFreshness,
  LangSearchTransport,
  SearchProviderOptions,
} from '../../src/shared/types';
import { validatePublicHttpUrl } from './security';

export const LANGSEARCH_API_ENDPOINT = 'https://api.langsearch.com/v1/web-search';
export const LANGSEARCH_MCP_ENDPOINT = 'https://mcp.langsearch.com/mcp';

const MAX_LANGSEARCH_RESPONSE_BYTES = 1_048_576;
const MAX_DOMAIN_ENTRIES = 20;
const VALID_FRESHNESS = new Set<LangSearchFreshness>([
  'noLimit',
  'oneDay',
  'oneWeek',
  'oneMonth',
  'oneYear',
]);
const VALID_TRANSPORTS = new Set<LangSearchTransport>(['api', 'mcp']);

export interface LangSearchHit {
  url: string;
  title: string;
  snippet: string;
  fullText?: string;
  highlights?: string[];
  publishedAt: string | null;
  provider: 'langsearch';
  tokenUsage?: { inputTokens?: number; outputTokens?: number } | null;
}

export type LangSearchResult =
  | {
      ok: true;
      transport: LangSearchTransport;
      hits: LangSearchHit[];
      usage?: { inputTokens?: number; outputTokens?: number } | null;
    }
  | {
      ok: false;
      error: string;
      status?: number;
      errorCode?: 'auth_failed' | 'quota_exhausted' | 'rate_limit' | 'timeout' | 'invalid_response' | 'network_error';
      retryAfterSeconds?: number;
    };

export interface LangSearchRequestParams {
  apiKey: string;
  query: string;
  options?: SearchProviderOptions;
  maxResults?: number;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
}

export function sanitizeDomainList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    let cleaned = item.trim().toLowerCase();
    if (!cleaned) continue;
    cleaned = cleaned.replace(/^https?:\/\//, '').split('/')[0]?.split('?')[0]?.split('#')[0] ?? '';
    cleaned = cleaned.replace(/^www\./, '').replace(/\.$/, '');
    if (!cleaned || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(cleaned)) {
      continue;
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
    if (out.length >= MAX_DOMAIN_ENTRIES) break;
  }
  return out;
}

export function sanitizeLangSearchOptions(
  raw: Partial<SearchProviderOptions> | undefined | null,
  base: SearchProviderOptions = {}
): SearchProviderOptions {
  const merged: SearchProviderOptions = {
    transport: base.transport && VALID_TRANSPORTS.has(base.transport) ? base.transport : 'api',
    maxResults: typeof base.maxResults === 'number' ? Math.max(1, Math.min(50, Math.trunc(base.maxResults))) : 6,
    freshness: base.freshness && VALID_FRESHNESS.has(base.freshness) ? base.freshness : 'noLimit',
    includeDomains: sanitizeDomainList(base.includeDomains),
    excludeDomains: sanitizeDomainList(base.excludeDomains),
    includeFullText: base.includeFullText !== undefined ? Boolean(base.includeFullText) : true,
    maxCharacters:
      typeof base.maxCharacters === 'number'
        ? Math.max(500, Math.min(20000, Math.trunc(base.maxCharacters)))
        : 5000,
  };
  if (!raw || typeof raw !== 'object') return merged;

  if (typeof raw.transport === 'string' && VALID_TRANSPORTS.has(raw.transport as LangSearchTransport)) {
    merged.transport = raw.transport as LangSearchTransport;
  }
  if (typeof raw.maxResults === 'number' && Number.isFinite(raw.maxResults)) {
    merged.maxResults = Math.max(1, Math.min(50, Math.trunc(raw.maxResults)));
  }
  if (typeof raw.freshness === 'string' && VALID_FRESHNESS.has(raw.freshness as LangSearchFreshness)) {
    merged.freshness = raw.freshness as LangSearchFreshness;
  }
  if (raw.includeDomains !== undefined) {
    merged.includeDomains = sanitizeDomainList(raw.includeDomains);
  }
  if (raw.excludeDomains !== undefined) {
    merged.excludeDomains = sanitizeDomainList(raw.excludeDomains);
  }
  if (raw.includeFullText !== undefined) {
    merged.includeFullText = Boolean(raw.includeFullText);
  }
  if (typeof raw.maxCharacters === 'number' && Number.isFinite(raw.maxCharacters)) {
    merged.maxCharacters = Math.max(500, Math.min(20000, Math.trunc(raw.maxCharacters)));
  }
  return merged;
}

function parseRetryAfter(header: string | null): number {
  if (!header) return 60;
  const num = Number(header.trim());
  if (Number.isFinite(num) && num > 0) return Math.max(10, Math.min(3600, Math.ceil(num)));
  const ts = Date.parse(header);
  if (Number.isFinite(ts)) {
    return Math.max(10, Math.min(3600, Math.ceil((ts - Date.now()) / 1000)));
  }
  return 60;
}

async function readTextCapped(
  resp: Response,
  maxBytes = MAX_LANGSEARCH_RESPONSE_BYTES
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (!resp.body) {
    const text = await resp.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      return { ok: false, error: 'LangSearch response exceeded maximum allowed size.' };
    }
    return { ok: true, text };
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, error: 'LangSearch response exceeded maximum allowed size.' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder('utf-8').decode(merged) };
}

function classifyHttpError(resp: Response): LangSearchResult {
  const status = resp.status;
  if (status === 401 || status === 403) {
    return {
      ok: false,
      status,
      errorCode: 'auth_failed',
      error: `LangSearch rejected the API key (HTTP ${status}). Verify your key in Settings > API Keys & Secrets.`,
    };
  }
  if (status === 402) {
    return {
      ok: false,
      status,
      errorCode: 'quota_exhausted',
      error: 'LangSearch quota or credits exhausted (HTTP 402). Check your LangSearch plan and usage.',
    };
  }
  if (status === 429) {
    const retryAfterSeconds = parseRetryAfter(resp.headers.get('retry-after'));
    return {
      ok: false,
      status,
      errorCode: 'rate_limit',
      retryAfterSeconds,
      error: `LangSearch rate limit or daily quota reached (HTTP 429). Retry after ~${retryAfterSeconds}s.`,
    };
  }
  return {
    ok: false,
    status,
    errorCode: 'network_error',
    error: `LangSearch returned HTTP ${status}.`,
  };
}

interface RawLangSearchPage {
  url?: unknown;
  name?: unknown;
  title?: unknown;
  snippet?: unknown;
  summary?: unknown;
  text?: unknown;
  highlights?: unknown;
  datePublished?: unknown;
  dateLastCrawled?: unknown;
}

interface RawLangSearchPayload {
  data?: {
    webPages?: { value?: RawLangSearchPage[] };
  };
  webPages?: { value?: RawLangSearchPage[] };
  results?: RawLangSearchPage[];
  usage?: { input_tokens?: unknown; output_tokens?: unknown };
  error?: { message?: unknown } | string;
}

function extractHitsFromPayload(
  payload: RawLangSearchPayload,
  maxResults: number,
  includeFullText: boolean
): { hits: LangSearchHit[]; usage: { inputTokens?: number; outputTokens?: number } | null } {
  const usage =
    payload.usage && (typeof payload.usage.input_tokens === 'number' || typeof payload.usage.output_tokens === 'number')
      ? {
          inputTokens: typeof payload.usage.input_tokens === 'number' ? payload.usage.input_tokens : undefined,
          outputTokens: typeof payload.usage.output_tokens === 'number' ? payload.usage.output_tokens : undefined,
        }
      : null;

  const rawPages =
    payload.data?.webPages?.value ??
    payload.webPages?.value ??
    payload.results ??
    [];

  const hits: LangSearchHit[] = [];
  for (const item of rawPages) {
    if (!item || typeof item !== 'object') continue;
    const rawUrl = typeof item.url === 'string' ? item.url.trim() : '';
    if (!rawUrl || !validatePublicHttpUrl(rawUrl).ok) continue;

    const title = String(item.name || item.title || rawUrl).trim().slice(0, 300);
    const snippetSource =
      typeof item.snippet === 'string'
        ? item.snippet
        : typeof item.summary === 'string'
          ? item.summary
          : '';
    const highlights = Array.isArray(item.highlights)
      ? item.highlights.filter((h): h is string => typeof h === 'string' && h.trim().length > 0).slice(0, 6)
      : undefined;
    const rawText = includeFullText && typeof item.text === 'string' ? item.text.trim() : '';
    const snippet = (snippetSource || highlights?.[0] || rawText.slice(0, 320) || '').trim().slice(0, 600);
    const publishedAt =
      typeof item.datePublished === 'string' && item.datePublished.trim()
        ? item.datePublished.trim()
        : typeof item.dateLastCrawled === 'string' && item.dateLastCrawled.trim()
          ? item.dateLastCrawled.trim()
          : null;

    hits.push({
      url: rawUrl,
      title,
      snippet,
      fullText: rawText || undefined,
      highlights: highlights && highlights.length > 0 ? highlights : undefined,
      publishedAt,
      provider: 'langsearch',
      tokenUsage: usage,
    });
    if (hits.length >= maxResults) break;
  }

  return { hits, usage };
}

function buildApiRequestBody(query: string, opts: SearchProviderOptions, maxResults: number): Record<string, unknown> {
  const body: Record<string, unknown> = {
    query,
    count: Math.max(1, Math.min(50, maxResults)),
    freshness: opts.freshness ?? 'noLimit',
    contents: {
      text: opts.includeFullText !== false,
      maxCharacters: opts.maxCharacters ?? 5000,
      highlights: true,
    },
  };
  if (opts.includeDomains && opts.includeDomains.length > 0) {
    body.includeDomains = opts.includeDomains;
  }
  if (opts.excludeDomains && opts.excludeDomains.length > 0) {
    body.excludeDomains = opts.excludeDomains;
  }
  return body;
}

export async function searchLangSearchApi(params: LangSearchRequestParams): Promise<LangSearchResult> {
  const opts = sanitizeLangSearchOptions(params.options);
  const count = Math.max(1, Math.min(50, Math.trunc(params.maxResults ?? opts.maxResults ?? 6)));
  const fetchFn = params.fetchImpl ?? fetch;

  try {
    const resp = await fetchFn(LANGSEARCH_API_ENDPOINT, {
      method: 'POST',
      signal: params.signal,
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(buildApiRequestBody(params.query, opts, count)),
    });

    if (!resp.ok) {
      return classifyHttpError(resp);
    }

    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('application/json') && !ct.includes('+json')) {
      return {
        ok: false,
        errorCode: 'invalid_response',
        error: `Unexpected content-type from LangSearch API: ${ct.split(';')[0]}`,
      };
    }

    const rawText = await readTextCapped(resp);
    if (!rawText.ok) {
      return { ok: false, errorCode: 'invalid_response', error: rawText.error };
    }

    let parsed: RawLangSearchPayload;
    try {
      parsed = JSON.parse(rawText.text) as RawLangSearchPayload;
    } catch {
      return { ok: false, errorCode: 'invalid_response', error: 'LangSearch API returned invalid JSON.' };
    }

    const { hits, usage } = extractHitsFromPayload(parsed, count, opts.includeFullText !== false);
    return { ok: true, transport: 'api', hits, usage };
  } catch (err) {
    if (params.signal.aborted) {
      return { ok: false, errorCode: 'timeout', error: 'LangSearch API request timed out or was cancelled.' };
    }
    return {
      ok: false,
      errorCode: 'network_error',
      error: err instanceof Error ? err.message : 'LangSearch API request failed.',
    };
  }
}

interface McpJsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  error?: { code?: number; message?: string };
  result?: {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
    structuredContent?: RawLangSearchPayload;
  };
}

function parseSseJsonRpcMessages(rawBody: string): McpJsonRpcResponse[] {
  const messages: McpJsonRpcResponse[] = [];
  const blocks = rawBody.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    if (dataLines.length === 0) continue;
    const joined = dataLines.join('\n');
    try {
      const parsed = JSON.parse(joined) as McpJsonRpcResponse;
      if (parsed && typeof parsed === 'object') messages.push(parsed);
    } catch {
      // Skip non-JSON SSE heartbeat/comments
    }
  }
  return messages;
}

export async function searchLangSearchMcp(params: LangSearchRequestParams): Promise<LangSearchResult> {
  const opts = sanitizeLangSearchOptions(params.options);
  const count = Math.max(1, Math.min(50, Math.trunc(params.maxResults ?? opts.maxResults ?? 6)));
  const fetchFn = params.fetchImpl ?? fetch;

  const toolArgs: Record<string, unknown> = {
    query: params.query,
    count,
    freshness: opts.freshness ?? 'noLimit',
    summary: true,
  };
  if (opts.includeFullText !== false) {
    toolArgs.contents = {
      text: true,
      maxCharacters: opts.maxCharacters ?? 5000,
      highlights: true,
    };
  }
  if (opts.includeDomains && opts.includeDomains.length > 0) {
    toolArgs.includeDomains = opts.includeDomains;
  }
  if (opts.excludeDomains && opts.excludeDomains.length > 0) {
    toolArgs.excludeDomains = opts.excludeDomains;
  }

  try {
    const resp = await fetchFn(LANGSEARCH_MCP_ENDPOINT, {
      method: 'POST',
      signal: params.signal,
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'jarvis-web-search',
        method: 'tools/call',
        params: {
          name: 'web_search',
          arguments: toolArgs,
        },
      }),
    });

    if (!resp.ok) {
      return classifyHttpError(resp);
    }

    const rawText = await readTextCapped(resp);
    if (!rawText.ok) {
      return { ok: false, errorCode: 'invalid_response', error: rawText.error };
    }

    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    let rpc: McpJsonRpcResponse | null = null;
    if (ct.includes('text/event-stream')) {
      const msgs = parseSseJsonRpcMessages(rawText.text);
      rpc = msgs.find((m) => m.id === 'jarvis-web-search') ?? msgs[msgs.length - 1] ?? null;
    } else {
      try {
        rpc = JSON.parse(rawText.text) as McpJsonRpcResponse;
      } catch {
        return { ok: false, errorCode: 'invalid_response', error: 'LangSearch MCP returned invalid JSON.' };
      }
    }

    if (!rpc) {
      return { ok: false, errorCode: 'invalid_response', error: 'LangSearch MCP returned an empty response.' };
    }
    if (rpc.error) {
      return {
        ok: false,
        errorCode: 'network_error',
        error: `LangSearch MCP error: ${rpc.error.message || 'Unknown JSON-RPC error.'}`,
      };
    }
    if (rpc.result?.isError) {
      const errText = rpc.result.content?.map((c) => c.text).filter(Boolean).join(' ') || 'MCP tool returned an error.';
      return {
        ok: false,
        errorCode: /rate|quota|429/i.test(errText) ? 'rate_limit' : 'network_error',
        error: errText.slice(0, 300),
      };
    }

    let payload: RawLangSearchPayload | null = rpc.result?.structuredContent ?? null;
    if (!payload) {
      const textBlock = rpc.result?.content?.find((c) => typeof c.text === 'string' && c.text.trim())?.text;
      if (textBlock) {
        try {
          payload = JSON.parse(textBlock) as RawLangSearchPayload;
        } catch {
          return {
            ok: false,
            errorCode: 'invalid_response',
            error: 'LangSearch MCP tool text content was not valid JSON.',
          };
        }
      }
    }
    if (!payload) {
      return { ok: true, transport: 'mcp', hits: [], usage: null };
    }

    const { hits, usage } = extractHitsFromPayload(payload, count, opts.includeFullText !== false);
    return { ok: true, transport: 'mcp', hits, usage };
  } catch (err) {
    if (params.signal.aborted) {
      return { ok: false, errorCode: 'timeout', error: 'LangSearch MCP request timed out or was cancelled.' };
    }
    return {
      ok: false,
      errorCode: 'network_error',
      error: err instanceof Error ? err.message : 'LangSearch MCP request failed.',
    };
  }
}

export async function searchLangSearch(params: LangSearchRequestParams): Promise<LangSearchResult> {
  const opts = sanitizeLangSearchOptions(params.options);
  if (opts.transport === 'mcp') {
    return searchLangSearchMcp({ ...params, options: opts });
  }
  return searchLangSearchApi({ ...params, options: opts });
}

export async function testLangSearchConnection(params: {
  apiKey: string;
  options?: SearchProviderOptions;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<LangSearchResult> {
  const opts = sanitizeLangSearchOptions(params.options);
  return searchLangSearch({
    apiKey: params.apiKey,
    query: 'LangSearch API status',
    options: { ...opts, maxResults: 1, includeFullText: false },
    maxResults: 1,
    signal: params.signal,
    fetchImpl: params.fetchImpl,
  });
}
