import crypto from 'node:crypto';
import type {
  ResearchErrorCode,
  SearchProviderConfig,
  SearchProviderId,
  SearchProviderOptions,
} from '../../src/shared/types';
import { MemoryDatabase } from '../memory/db';
import { isCurrentNewsQuery } from './decision';
import {
  sanitizeLangSearchOptions,
  searchLangSearch,
  testLangSearchConnection,
} from './langsearch';
import {
  classifySourceQuality,
  validatePublicHttpUrl,
  validateSearxngEndpoint,
} from './security';

export interface SearchResultHit {
  url: string;
  title: string;
  snippet: string;
  provider: SearchProviderId;
  publishedAt?: string | null;
  fullText?: string;
  highlights?: string[];
  tokenUsage?: { inputTokens?: number; outputTokens?: number } | null;
}

export type ProviderSecretKey =
  | 'braveApiKey'
  | 'tavilyApiKey'
  | 'searxngToken'
  | 'langsearchApiKey';
export type ProviderSecretResolver = (key: ProviderSecretKey) => string | null;

export interface SearchProviderAdapter {
  id: SearchProviderId;
  isConfigured: (provider: SearchProviderConfig) => boolean;
  search: (
    provider: SearchProviderConfig,
    query: string,
    maxResults: number,
    signal: AbortSignal,
    options?: SearchProviderOptions
  ) => Promise<
    | { ok: true; hits: SearchResultHit[] }
    | { ok: false; error: string; status?: number; errorCode?: ResearchErrorCode; retryAfterSeconds?: number }
  >;
}

export function classifyResearchError(params: {
  status?: number;
  message?: string;
  notConfigured?: boolean;
  aborted?: boolean;
}): ResearchErrorCode {
  if (params.notConfigured) return 'missing_key';
  const msg = String(params.message || '').toLowerCase();
  if (params.aborted || msg.includes('timed out') || msg.includes('timeout') || msg.includes('abort')) {
    return 'timeout';
  }
  if (params.status === 401 || params.status === 403 || msg.includes('invalid api key') || msg.includes('unauthorized') || msg.includes('forbidden')) {
    return 'auth_failed';
  }
  if (params.status === 402 || msg.includes('quota') || msg.includes('insufficient') || msg.includes('credit')) {
    return 'quota_exhausted';
  }
  if (params.status === 429 || msg.includes('rate limit') || msg.includes('too many requests')) {
    return 'rate_limit';
  }
  if (msg.includes('not configured') || msg.includes('api key is not configured')) {
    return 'missing_key';
  }
  if (msg.includes('invalid json') || msg.includes('unexpected content-type') || msg.includes('exceeded maximum')) {
    return 'invalid_response';
  }
  if (msg.includes('fetch failed') || msg.includes('enotfound') || msg.includes('econn') || msg.includes('network')) {
    return 'network_error';
  }
  if (typeof params.status === 'number' && params.status >= 500) {
    return 'service_error';
  }
  return 'service_error';
}

const MAX_PROVIDER_RESPONSE_BYTES = 512_000;

function parseRetryAfterSeconds(header: string | null): number {
  if (!header) return 60;
  const asNum = Number(header.trim());
  if (Number.isFinite(asNum) && asNum > 0) {
    return Math.max(10, Math.min(3600, Math.ceil(asNum)));
  }
  const asDate = Date.parse(header);
  if (Number.isFinite(asDate)) {
    const diff = Math.ceil((asDate - Date.now()) / 1000);
    return Math.max(10, Math.min(3600, diff));
  }
  return 60;
}

function filterValidPublicHits(hits: SearchResultHit[]): SearchResultHit[] {
  return hits.filter((h) => validatePublicHttpUrl(h.url).ok);
}

async function readJsonCapped<T>(
  resp: Response,
  maxBytes = MAX_PROVIDER_RESPONSE_BYTES
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const ct = (resp.headers.get('content-type') || '').toLowerCase();
  if (ct && !ct.includes('application/json') && !ct.includes('+json')) {
    return { ok: false, error: `Unexpected content-type from provider: ${ct.split(';')[0]}` };
  }
  if (!resp.body) {
    const txt = await resp.text();
    if (Buffer.byteLength(txt, 'utf8') > maxBytes) {
      return { ok: false, error: 'Provider response exceeded maximum allowed size.' };
    }
    try {
      return { ok: true, data: JSON.parse(txt) as T };
    } catch {
      return { ok: false, error: 'Provider returned invalid JSON.' };
    }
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
        return { ok: false, error: 'Provider response exceeded maximum allowed size.' };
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
  try {
    return { ok: true, data: JSON.parse(new TextDecoder('utf-8').decode(merged)) as T };
  } catch {
    return { ok: false, error: 'Provider returned invalid JSON.' };
  }
}

function resolveKey(
  resolver: ProviderSecretResolver | undefined,
  secretKey: ProviderSecretKey,
  envVar: string
): string | null {
  const stored = resolver ? resolver(secretKey) : null;
  if (stored && stored.trim()) return stored.trim();
  const fromEnv = process.env[envVar];
  return fromEnv && fromEnv.trim() ? fromEnv.trim() : null;
}

export function createDefaultAdapters(secretResolver?: ProviderSecretResolver): SearchProviderAdapter[] {
  return [
    {
      id: 'searxng',
      isConfigured: (p) => Boolean((p.endpoint || process.env.SEARXNG_URL || '').trim()),
      async search(provider, query, maxResults, signal) {
        if (!provider.endpoint) {
          return { ok: false, error: 'SearXNG endpoint not configured (set SEARXNG_URL or configure in UI).' };
        }
        const endpointCheck = validateSearxngEndpoint(provider.endpoint);
        if (!endpointCheck.ok) {
          return { ok: false, error: endpointCheck.error };
        }
        const token = resolveKey(secretResolver, 'searxngToken', 'SEARXNG_TOKEN');
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;

        const url = `${endpointCheck.endpoint}/search?q=${encodeURIComponent(query)}&format=json&safesearch=1`;
        const resp = await fetch(url, { signal, redirect: 'error', headers });
        if (!resp.ok) {
          return {
            ok: false,
            status: resp.status,
            retryAfterSeconds: resp.status === 429 ? parseRetryAfterSeconds(resp.headers.get('retry-after')) : undefined,
            error: `SearXNG returned HTTP ${resp.status}.`,
          };
        }
        const parsed = await readJsonCapped<{
          results?: Array<{ url?: string; title?: string; content?: string; publishedDate?: string }>;
        }>(resp);
        if (!parsed.ok) return parsed;
        const rawHits: SearchResultHit[] = (parsed.data.results ?? [])
          .filter((r) => typeof r.url === 'string')
          .map((r) => ({
            url: String(r.url),
            title: String(r.title || r.url),
            snippet: String(r.content || '').slice(0, 320),
            provider: 'searxng' as const,
            publishedAt: r.publishedDate ?? null,
          }));
        return { ok: true, hits: filterValidPublicHits(rawHits).slice(0, maxResults) };
      },
    },
    {
      id: 'wikipedia',
      isConfigured: () => true,
      async search(_provider, query, maxResults, signal) {
        const api = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${maxResults}&format=json&utf8=1`;
        const resp = await fetch(api, {
          signal,
          redirect: 'error',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'JarvisResearchBot/1.0 (local-first personal assistant)',
          },
        });
        if (!resp.ok) {
          return {
            ok: false,
            status: resp.status,
            retryAfterSeconds: resp.status === 429 ? parseRetryAfterSeconds(resp.headers.get('retry-after')) : undefined,
            error: `Wikipedia API returned HTTP ${resp.status}.`,
          };
        }
        const parsed = await readJsonCapped<{
          query?: { search?: Array<{ title?: string; snippet?: string; timestamp?: string }> };
        }>(resp);
        if (!parsed.ok) return parsed;
        const rawHits: SearchResultHit[] = (parsed.data.query?.search ?? [])
          .filter((r) => r.title)
          .map((r) => ({
            url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, '_'))}`,
            title: String(r.title),
            snippet: String(r.snippet || '').replace(/<[^>]+>/g, '').trim(),
            provider: 'wikipedia' as const,
            publishedAt: r.timestamp ?? null,
          }));
        return { ok: true, hits: filterValidPublicHits(rawHits).slice(0, maxResults) };
      },
    },
    {
      id: 'brave',
      isConfigured: () => Boolean(resolveKey(secretResolver, 'braveApiKey', 'BRAVE_SEARCH_API_KEY')),
      async search(_provider, query, maxResults, signal) {
        const key = resolveKey(secretResolver, 'braveApiKey', 'BRAVE_SEARCH_API_KEY');
        if (!key) return { ok: false, error: 'Brave Search API key is not configured.' };
        const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
        const resp = await fetch(url, {
          signal,
          redirect: 'error',
          headers: { Accept: 'application/json', 'X-Subscription-Token': key },
        });
        if (!resp.ok) {
          return {
            ok: false,
            status: resp.status,
            retryAfterSeconds: resp.status === 429 ? parseRetryAfterSeconds(resp.headers.get('retry-after')) : undefined,
            error: `Brave Search returned HTTP ${resp.status}.`,
          };
        }
        const parsed = await readJsonCapped<{
          web?: { results?: Array<{ url?: string; title?: string; description?: string; age?: string }> };
        }>(resp);
        if (!parsed.ok) return parsed;
        const rawHits: SearchResultHit[] = (parsed.data.web?.results ?? [])
          .filter((r) => typeof r.url === 'string')
          .map((r) => ({
            url: String(r.url),
            title: String(r.title || r.url),
            snippet: String(r.description || '').slice(0, 320),
            provider: 'brave' as const,
            publishedAt: r.age ?? null,
          }));
        return { ok: true, hits: filterValidPublicHits(rawHits).slice(0, maxResults) };
      },
    },
    {
      id: 'tavily',
      isConfigured: () => Boolean(resolveKey(secretResolver, 'tavilyApiKey', 'TAVILY_API_KEY')),
      async search(_provider, query, maxResults, signal) {
        const key = resolveKey(secretResolver, 'tavilyApiKey', 'TAVILY_API_KEY');
        if (!key) return { ok: false, error: 'Tavily API key is not configured.' };
        const resp = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          signal,
          redirect: 'error',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            api_key: key,
            query,
            max_results: maxResults,
            search_depth: 'basic',
          }),
        });
        if (!resp.ok) {
          return {
            ok: false,
            status: resp.status,
            retryAfterSeconds: resp.status === 429 ? parseRetryAfterSeconds(resp.headers.get('retry-after')) : undefined,
            error: `Tavily returned HTTP ${resp.status}.`,
          };
        }
        const parsed = await readJsonCapped<{
          results?: Array<{ url?: string; title?: string; content?: string; published_date?: string }>;
        }>(resp);
        if (!parsed.ok) return parsed;
        const rawHits: SearchResultHit[] = (parsed.data.results ?? [])
          .filter((r) => typeof r.url === 'string')
          .map((r) => ({
            url: String(r.url),
            title: String(r.title || r.url),
            snippet: String(r.content || '').slice(0, 320),
            provider: 'tavily' as const,
            publishedAt: r.published_date ?? null,
          }));
        return { ok: true, hits: filterValidPublicHits(rawHits).slice(0, maxResults) };
      },
    },
    {
      id: 'langsearch',
      isConfigured: () => Boolean(resolveKey(secretResolver, 'langsearchApiKey', 'LANGSEARCH_API_KEY')),
      async search(provider, query, maxResults, signal, overrideOptions) {
        const key = resolveKey(secretResolver, 'langsearchApiKey', 'LANGSEARCH_API_KEY');
        if (!key) {
          return {
            ok: false,
            error: 'LangSearch API key is not configured (set LANGSEARCH_API_KEY or store in Settings > API Keys & Secrets).',
          };
        }
        const mergedOpts = sanitizeLangSearchOptions(overrideOptions, provider.options);
        const result = await searchLangSearch({
          apiKey: key,
          query,
          options: mergedOpts,
          maxResults,
          signal,
        });
        if (!result.ok) {
          return {
            ok: false,
            status: result.status,
            retryAfterSeconds: result.retryAfterSeconds,
            error: result.error,
          };
        }
        const rawHits: SearchResultHit[] = result.hits.map((h) => ({
          url: h.url,
          title: h.title,
          snippet: h.snippet,
          provider: 'langsearch' as const,
          publishedAt: h.publishedAt,
          fullText: h.fullText,
          highlights: h.highlights,
          tokenUsage: h.tokenUsage ?? result.usage ?? null,
        }));
        return { ok: true, hits: filterValidPublicHits(rawHits).slice(0, maxResults) };
      },
    },
  ];
}

export class SearchProviderRegistry {
  private readonly memoryDb: MemoryDatabase;
  private readonly cacheTtlMs = 15 * 60 * 1000;
  private readonly adapters = new Map<SearchProviderId, SearchProviderAdapter>();

  private readonly secretResolver?: ProviderSecretResolver;

  constructor(
    memoryDb: MemoryDatabase,
    adapters?: SearchProviderAdapter[],
    secretResolver?: ProviderSecretResolver
  ) {
    this.memoryDb = memoryDb;
    this.secretResolver = secretResolver;
    const resolvedAdapters = adapters ?? createDefaultAdapters(secretResolver);
    for (const adapter of resolvedAdapters) {
      this.registerAdapter(adapter);
    }
  }

  public registerAdapter(adapter: SearchProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  private get db() {
    return this.memoryDb.db;
  }

  public listProviders(): SearchProviderConfig[] {
    const rows = this.db
      .prepare('SELECT * FROM search_providers ORDER BY priority ASC')
      .all();
    return rows.map((r) => {
      const id = String(r.id) as SearchProviderId;
      const endpoint =
        id === 'searxng'
          ? String(r.endpoint || process.env.SEARXNG_URL || '')
          : String(r.endpoint || '');
      let options: SearchProviderOptions | undefined;
      if (typeof r.options_json === 'string' && r.options_json.trim()) {
        try {
          const parsed = JSON.parse(r.options_json) as SearchProviderOptions;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            options = id === 'langsearch' ? sanitizeLangSearchOptions(parsed) : parsed;
          }
        } catch {
          options = id === 'langsearch' ? sanitizeLangSearchOptions(undefined) : undefined;
        }
      } else if (id === 'langsearch') {
        options = sanitizeLangSearchOptions(undefined);
      }
      const partial: SearchProviderConfig = {
        id,
        name: String(r.name),
        enabled: Boolean(r.enabled),
        priority: Number(r.priority),
        endpoint,
        requiresApiKey: Boolean(r.requires_api_key),
        paidPossible: Boolean(r.paid_possible),
        envVarName: r.env_var_name ? String(r.env_var_name) : null,
        configured: false,
        lastStatus: String(r.last_status ?? 'unknown') as SearchProviderConfig['lastStatus'],
        lastCheckAt: r.last_check_at ? String(r.last_check_at) : null,
        lastError: r.last_error ? String(r.last_error) : null,
        cooldownUntil: r.cooldown_until ? String(r.cooldown_until) : null,
        lastRateLimitAt: r.last_rate_limit_at ? String(r.last_rate_limit_at) : null,
        options,
      };
      const adapter = this.adapters.get(id);
      partial.configured = adapter ? adapter.isConfigured(partial) : false;
      return partial;
    });
  }

  public updateProvider(
    id: SearchProviderId,
    patch: { enabled?: boolean; priority?: number; endpoint?: string; options?: SearchProviderOptions }
  ): { ok: true; provider: SearchProviderConfig } | { ok: false; error: string } {
    const existing = this.listProviders().find((p) => p.id === id);
    if (!existing) return { ok: false, error: 'Search provider not found.' };

    let nextEndpoint = existing.endpoint;
    if (patch.endpoint !== undefined) {
      if (id === 'searxng') {
        const check = validateSearxngEndpoint(patch.endpoint);
        if (!check.ok) return check;
        nextEndpoint = check.endpoint;
      } else {
        // External API endpoints stay locked to official provider URLs
        nextEndpoint = existing.endpoint;
      }
    }

    const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0;
    const nextPriority =
      patch.priority !== undefined && Number.isFinite(Number(patch.priority))
        ? Math.max(1, Math.min(20, Math.trunc(Number(patch.priority))))
        : existing.priority;

    const nextOptions =
      patch.options !== undefined
        ? id === 'langsearch'
          ? sanitizeLangSearchOptions(patch.options, existing.options)
          : { ...(existing.options ?? {}), ...patch.options }
        : existing.options ?? {};

    this.db
      .prepare('UPDATE search_providers SET enabled = ?, priority = ?, endpoint = ?, options_json = ? WHERE id = ?')
      .run(nextEnabled, nextPriority, nextEndpoint, JSON.stringify(nextOptions), id);

    return { ok: true, provider: this.listProviders().find((p) => p.id === id)! };
  }

  private setProviderHealth(
    id: SearchProviderId,
    status: SearchProviderConfig['lastStatus'],
    error: string | null,
    rateLimit?: { retryAfterSeconds: number }
  ): void {
    const now = new Date();
    if (rateLimit) {
      const until = new Date(now.getTime() + rateLimit.retryAfterSeconds * 1000).toISOString();
      this.db
        .prepare(
          `UPDATE search_providers
           SET last_status = ?, last_check_at = ?, last_error = ?,
               cooldown_until = ?, last_rate_limit_at = ?, retry_after_seconds = ?
           WHERE id = ?`
        )
        .run(status, now.toISOString(), error, until, now.toISOString(), rateLimit.retryAfterSeconds, id);
      return;
    }
    this.db
      .prepare(
        `UPDATE search_providers
         SET last_status = ?, last_check_at = ?, last_error = ?, cooldown_until = NULL
         WHERE id = ?`
      )
      .run(status, now.toISOString(), error, id);
  }

  public isCoolingDown(provider: SearchProviderConfig): boolean {
    if (!provider.cooldownUntil) return false;
    return new Date(provider.cooldownUntil).getTime() > Date.now();
  }

  public pruneExpiredCache(): number {
    const res = this.db
      .prepare('DELETE FROM search_cache WHERE expires_at < ?')
      .run(new Date().toISOString());
    return Number(res.changes ?? 0);
  }

  private getCached(cacheKey: string): SearchResultHit[] | null {
    const row = this.db
      .prepare('SELECT payload_json, expires_at FROM search_cache WHERE cache_key = ?')
      .get(cacheKey);
    if (!row) return null;
    if (new Date(String(row.expires_at)).getTime() < Date.now()) {
      this.db.prepare('DELETE FROM search_cache WHERE cache_key = ?').run(cacheKey);
      return null;
    }
    try {
      const parsed = JSON.parse(String(row.payload_json)) as SearchResultHit[];
      return filterValidPublicHits(parsed);
    } catch {
      return null;
    }
  }

  private setCached(cacheKey: string, providerId: SearchProviderId, hits: SearchResultHit[]): void {
    const now = new Date();
    const expires = new Date(now.getTime() + this.cacheTtlMs);
    this.db
      .prepare(
        `INSERT INTO search_cache (cache_key, provider_id, payload_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           payload_json = excluded.payload_json,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`
      )
      .run(cacheKey, providerId, JSON.stringify(hits), now.toISOString(), expires.toISOString());
  }

  public async executeProvider(
    provider: SearchProviderConfig,
    query: string,
    maxResults = 6,
    externalSignal?: AbortSignal,
    options?: SearchProviderOptions
  ): Promise<
    | { ok: true; hits: SearchResultHit[] }
    | { ok: false; error: string; errorCode: ResearchErrorCode; status?: number }
  > {
    const adapter = this.adapters.get(provider.id);
    if (!adapter) {
      return { ok: false, error: `Unsupported provider: ${provider.id}`, errorCode: 'not_configured' };
    }
    if (externalSignal?.aborted) {
      return { ok: false, error: 'Research search cancelled.', errorCode: 'timeout' };
    }
    if (this.isCoolingDown(provider)) {
      return {
        ok: false,
        error: `${provider.name} is paused due to rate limit until ${provider.cooldownUntil}.`,
        errorCode: 'rate_limit',
        status: 429,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), provider.id === 'langsearch' ? 9500 : 5500);
    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      const res = await adapter.search(provider, query, maxResults, controller.signal, options);
      if (!res.ok) {
        const errorCode =
          res.errorCode ??
          classifyResearchError({
            status: res.status,
            message: res.error,
            aborted: controller.signal.aborted && !externalSignal?.aborted,
          });
        if (errorCode === 'rate_limit' || res.status === 429) {
          this.setProviderHealth(
            provider.id,
            'degraded',
            res.error,
            { retryAfterSeconds: res.retryAfterSeconds ?? 60 }
          );
        } else {
          this.setProviderHealth(provider.id, 'unavailable', res.error);
        }
        return { ok: false, error: res.error, errorCode, status: res.status };
      }
      const safeHits = filterValidPublicHits(res.hits).slice(0, maxResults);
      this.setProviderHealth(provider.id, 'healthy', null);
      return { ok: true, hits: safeHits };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Provider request failed.';
      const errorCode = classifyResearchError({
        message: msg,
        aborted: controller.signal.aborted && !externalSignal?.aborted,
      });
      if (!externalSignal?.aborted) {
        this.setProviderHealth(provider.id, 'unavailable', msg);
      }
      return { ok: false, error: msg, errorCode };
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  public async checkProviderHealth(id: SearchProviderId): Promise<SearchProviderConfig | null> {
    const provider = this.listProviders().find((p) => p.id === id);
    if (!provider) return null;
    if (!provider.configured) {
      this.setProviderHealth(
        id,
        'unavailable',
        provider.envVarName
          ? `Not configured (${provider.envVarName} unset or missing in SecretStore).`
          : 'Not configured.'
      );
      return this.listProviders().find((p) => p.id === id) ?? null;
    }
    if (this.isCoolingDown(provider)) {
      return provider;
    }
    // Never mark paid/key-based providers as "healthy" purely because a key string exists.
    // Keep them "unknown" (unverified) until the user triggers a real Test Connection or search.
    if (provider.paidPossible) {
      this.setProviderHealth(
        id,
        'unknown',
        'API key configured — run Test Connection to verify live response.'
      );
      return this.listProviders().find((p) => p.id === id) ?? null;
    }
    const res = await this.executeProvider(provider, 'SQLite', 1);
    if (!res.ok) {
      this.setProviderHealth(id, 'unavailable', res.error);
    }
    return this.listProviders().find((p) => p.id === id) ?? null;
  }

  public async testProviderConnection(
    id: SearchProviderId
  ): Promise<{
    ok: boolean;
    provider: SearchProviderConfig | null;
    message: string;
    resultCount?: number;
    errorCode?: ResearchErrorCode;
  }> {
    const provider = this.listProviders().find((p) => p.id === id);
    if (!provider) {
      return { ok: false, provider: null, message: 'Search provider not found.', errorCode: 'not_configured' };
    }
    if (!provider.configured) {
      this.setProviderHealth(
        id,
        'unavailable',
        provider.envVarName
          ? `Not configured (${provider.envVarName} unset or missing in SecretStore).`
          : 'Not configured.'
      );
      return {
        ok: false,
        provider: this.listProviders().find((p) => p.id === id) ?? null,
        message: 'API key or endpoint is not configured.',
        errorCode: 'missing_key',
      };
    }
    if (this.isCoolingDown(provider)) {
      return {
        ok: false,
        provider,
        message: `Provider is paused due to rate limit until ${provider.cooldownUntil}.`,
        errorCode: 'rate_limit',
      };
    }
    if (id === 'langsearch') {
      const key = resolveKey(this.secretResolver, 'langsearchApiKey', 'LANGSEARCH_API_KEY');
      if (!key) {
        return {
          ok: false,
          provider,
          message: 'LangSearch API key is not configured.',
          errorCode: 'missing_key',
        };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9500);
      try {
        const res = await testLangSearchConnection({
          apiKey: key,
          options: provider.options,
          signal: controller.signal,
        });
        if (!res.ok) {
          const errorCode = classifyResearchError({
            status: res.status,
            message: res.error,
            aborted: controller.signal.aborted,
          });
          if (res.status === 429) {
            this.setProviderHealth(id, 'degraded', res.error, {
              retryAfterSeconds: res.retryAfterSeconds ?? 60,
            });
          } else {
            this.setProviderHealth(id, 'unavailable', res.error);
          }
          return {
            ok: false,
            provider: this.listProviders().find((p) => p.id === id) ?? null,
            message: res.error,
            errorCode,
          };
        }
        const transportLabel = res.transport === 'mcp' ? 'Hosted MCP' : 'REST API';
        this.setProviderHealth(
          id,
          'healthy',
          `Live ${transportLabel} test passed (${res.hits.length} result(s)). Quota may apply.`
        );
        return {
          ok: true,
          provider: this.listProviders().find((p) => p.id === id) ?? null,
          message: `LangSearch ${transportLabel} connection verified (${res.hits.length} result(s)). Note: live tests consume API quota.`,
          resultCount: res.hits.length,
        };
      } finally {
        clearTimeout(timer);
      }
    }
    const res = await this.executeProvider(provider, 'SQLite', 1);
    return {
      ok: res.ok,
      provider: this.listProviders().find((p) => p.id === id) ?? null,
      message: res.ok ? `Connection verified (${res.hits.length} result(s)).` : res.error,
      resultCount: res.ok ? res.hits.length : undefined,
      errorCode: res.ok ? undefined : res.errorCode,
    };
  }

  /**
   * Executes search across enabled configured providers in priority order with fallback,
   * rate-limit cooldown skipping, and SQLite cache.
   */
  public async searchWithFallback(
    query: string,
    maxResults = 6,
    signal?: AbortSignal,
    options?: SearchProviderOptions,
    fallbackEnabled = true
  ): Promise<{
    hits: SearchResultHit[];
    providersUsed: string[];
    errors: Array<{ provider: string; error: string; errorCode?: ResearchErrorCode }>;
    fromCache: boolean;
    fallbackUsed?: boolean;
  }> {
    const cleanQuery = query.trim();
    if (!cleanQuery || signal?.aborted) {
      return { hits: [], providersUsed: [], errors: [], fromCache: false, fallbackUsed: false };
    }

    this.pruneExpiredCache();

    const cacheFingerprint = JSON.stringify({
      q: cleanQuery.toLowerCase(),
      n: maxResults,
      f: options?.freshness ?? 'default',
      inc: options?.includeDomains ?? [],
      exc: options?.excludeDomains ?? [],
      ft: options?.includeFullText ?? null,
      tr: options?.transport ?? null,
    });
    const cacheKey = crypto.createHash('sha256').update(cacheFingerprint).digest('hex');
    const cached = this.getCached(cacheKey);
    if (cached && cached.length > 0) {
      return {
        hits: cached,
        providersUsed: [...new Set(cached.map((h) => `${h.provider} (cache)`))],
        errors: [],
        fromCache: true,
        fallbackUsed: false,
      };
    }

    const allProviders = this.listProviders().filter((p) => p.enabled && p.configured);
    const timeSensitiveNews =
      options?.freshness === 'oneDay' ||
      options?.freshness === 'oneWeek' ||
      isCurrentNewsQuery(cleanQuery);
    const skippedWikipediaForNews =
      timeSensitiveNews && allProviders.some((p) => p.id === 'wikipedia');
    const providers = timeSensitiveNews
      ? allProviders.filter((p) => p.id !== 'wikipedia')
      : allProviders;

    const errors: Array<{ provider: string; error: string; errorCode?: ResearchErrorCode }> = [];
    const seenUrls = new Set<string>();
    const combined: SearchResultHit[] = [];
    const providersUsed: string[] = [];

    let attemptIndex = 0;
    for (const provider of providers) {
      if (signal?.aborted) {
        errors.push({ provider: 'search', error: 'Research search cancelled.', errorCode: 'timeout' });
        break;
      }
      if (this.isCoolingDown(provider)) {
        errors.push({
          provider: provider.name,
          error: `Paused after rate limit until ${provider.cooldownUntil}.`,
          errorCode: 'rate_limit',
        });
        attemptIndex += 1;
        if (!fallbackEnabled) break;
        continue;
      }
      const res = await this.executeProvider(provider, cleanQuery, maxResults, signal, options);
      if (!res.ok) {
        errors.push({ provider: provider.name, error: res.error, errorCode: res.errorCode });
        attemptIndex += 1;
        if (!fallbackEnabled) break;
        continue;
      }
      if (res.hits.length > 0) {
        providersUsed.push(provider.id);
        for (const hit of res.hits) {
          if (!seenUrls.has(hit.url)) {
            seenUrls.add(hit.url);
            combined.push(hit);
          }
        }
        // Return once primary provider yields strong results, unless < 3 results (or fallback disabled)
        if (!fallbackEnabled || combined.length >= Math.min(3, maxResults)) break;
      } else {
        errors.push({
          provider: provider.name,
          error: `${provider.name} returned 0 results for this query.`,
          errorCode: 'no_results',
        });
        if (!fallbackEnabled) break;
      }
      attemptIndex += 1;
    }

    if (skippedWikipediaForNews && combined.length === 0 && errors.length === 0) {
      errors.push({
        provider: 'wikipedia',
        error:
          'Skipped static Wikipedia fallback for current-news query; configure and enable LangSearch, Tavily, Brave, or SearXNG.',
        errorCode: 'not_configured',
      });
    } else if (providers.length === 0 && combined.length === 0 && errors.length === 0) {
      errors.push({
        provider: 'search',
        error:
          'No enabled and configured search providers available. Configure LangSearch, Brave Search API, Tavily, or SearXNG in Integrations.',
        errorCode: 'not_configured',
      });
    }

    // Prioritize official/academic sources before community discussions
    const tierOrder = { official: 0, academic: 1, reputable: 2, unknown: 3, community: 4 };
    combined.sort((a, b) => {
      const qa = classifySourceQuality(a.url).tier;
      const qb = classifySourceQuality(b.url).tier;
      return tierOrder[qa] - tierOrder[qb];
    });

    if (combined.length > 0) {
      this.setCached(cacheKey, providersUsed[0] as SearchProviderId, combined);
    }

    const fallbackUsed = attemptIndex > 0 && providersUsed.length > 0 && (errors.length > 0 || providersUsed.length > 1);

    return {
      hits: combined.slice(0, maxResults),
      providersUsed,
      errors,
      fromCache: false,
      fallbackUsed,
    };
  }
}
