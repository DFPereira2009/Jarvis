import crypto from 'node:crypto';
import type { SearchProviderConfig, SearchProviderId } from '../../src/shared/types';
import { MemoryDatabase } from '../memory/db';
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
}

export interface SearchProviderAdapter {
  id: SearchProviderId;
  isConfigured: (provider: SearchProviderConfig) => boolean;
  search: (
    provider: SearchProviderConfig,
    query: string,
    maxResults: number,
    signal: AbortSignal
  ) => Promise<
    | { ok: true; hits: SearchResultHit[] }
    | { ok: false; error: string; status?: number; retryAfterSeconds?: number }
  >;
}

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

const DEFAULT_ADAPTERS: SearchProviderAdapter[] = [
  {
    id: 'searxng',
    isConfigured: (p) => Boolean((p.endpoint || process.env.SEARXNG_URL || '').trim()),
    async search(provider, query, maxResults, signal) {
      if (!provider.endpoint) {
        return { ok: false, error: 'SearXNG endpoint not configured (set SEARXNG_URL or configure in UI).' };
      }
      const url = `${provider.endpoint}/search?q=${encodeURIComponent(query)}&format=json&safesearch=1`;
      const resp = await fetch(url, { signal, redirect: 'error' });
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          retryAfterSeconds: resp.status === 429 ? parseRetryAfterSeconds(resp.headers.get('retry-after')) : undefined,
          error: `SearXNG returned HTTP ${resp.status}.`,
        };
      }
      const data = (await resp.json()) as {
        results?: Array<{ url?: string; title?: string; content?: string; publishedDate?: string }>;
      };
      const rawHits: SearchResultHit[] = (data.results ?? [])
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
        headers: { 'User-Agent': 'JarvisResearchBot/1.0 (local-first personal assistant)' },
      });
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          retryAfterSeconds: resp.status === 429 ? parseRetryAfterSeconds(resp.headers.get('retry-after')) : undefined,
          error: `Wikipedia API returned HTTP ${resp.status}.`,
        };
      }
      const data = (await resp.json()) as {
        query?: { search?: Array<{ title?: string; snippet?: string; timestamp?: string }> };
      };
      const rawHits: SearchResultHit[] = (data.query?.search ?? [])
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
    isConfigured: () => Boolean(process.env.BRAVE_SEARCH_API_KEY?.trim()),
    async search(_provider, query, maxResults, signal) {
      const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
      if (!key) return { ok: false, error: 'BRAVE_SEARCH_API_KEY is not configured on the server.' };
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
      const resp = await fetch(url, {
        signal,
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
      const data = (await resp.json()) as {
        web?: { results?: Array<{ url?: string; title?: string; description?: string; age?: string }> };
      };
      const rawHits: SearchResultHit[] = (data.web?.results ?? [])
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
    isConfigured: () => Boolean(process.env.TAVILY_API_KEY?.trim()),
    async search(_provider, query, maxResults, signal) {
      const key = process.env.TAVILY_API_KEY?.trim();
      if (!key) return { ok: false, error: 'TAVILY_API_KEY is not configured on the server.' };
      const resp = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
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
      const data = (await resp.json()) as {
        results?: Array<{ url?: string; title?: string; content?: string; published_date?: string }>;
      };
      const rawHits: SearchResultHit[] = (data.results ?? [])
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
];

export class SearchProviderRegistry {
  private readonly memoryDb: MemoryDatabase;
  private readonly cacheTtlMs = 15 * 60 * 1000;
  private readonly adapters = new Map<SearchProviderId, SearchProviderAdapter>();

  constructor(memoryDb: MemoryDatabase, adapters: SearchProviderAdapter[] = DEFAULT_ADAPTERS) {
    this.memoryDb = memoryDb;
    for (const adapter of adapters) {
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
      };
      const adapter = this.adapters.get(id);
      partial.configured = adapter ? adapter.isConfigured(partial) : false;
      return partial;
    });
  }

  public updateProvider(
    id: SearchProviderId,
    patch: { enabled?: boolean; priority?: number; endpoint?: string }
  ): { ok: true; provider: SearchProviderConfig } | { ok: false; error: string } {
    const existing = this.listProviders().find((p) => p.id === id);
    if (!existing) return { ok: false, error: 'Search provider not found.' };

    let nextEndpoint = existing.endpoint;
    if (patch.endpoint !== undefined) {
      if (id === 'searxng') {
        const check = validateSearxngEndpoint(patch.endpoint);
        if ('error' in check) return { ok: false, error: check.error };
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

    this.db
      .prepare('UPDATE search_providers SET enabled = ?, priority = ?, endpoint = ? WHERE id = ?')
      .run(nextEnabled, nextPriority, nextEndpoint, id);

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
    maxResults = 6
  ): Promise<{ ok: true; hits: SearchResultHit[] } | { ok: false; error: string }> {
    const adapter = this.adapters.get(provider.id);
    if (!adapter) {
      return { ok: false, error: `Unsupported provider: ${provider.id}` };
    }
    if (this.isCoolingDown(provider)) {
      return {
        ok: false,
        error: `${provider.name} is paused due to rate limit until ${provider.cooldownUntil}.`,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const res = await adapter.search(provider, query, maxResults, controller.signal);
      if ('error' in res) {
        if (res.status === 429) {
          this.setProviderHealth(
            provider.id,
            'degraded',
            res.error,
            { retryAfterSeconds: res.retryAfterSeconds ?? 60 }
          );
        } else {
          this.setProviderHealth(provider.id, 'unavailable', res.error);
        }
        return { ok: false, error: res.error };
      }
      const safeHits = filterValidPublicHits(res.hits).slice(0, maxResults);
      this.setProviderHealth(provider.id, 'healthy', null);
      return { ok: true, hits: safeHits };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Provider request failed.';
      this.setProviderHealth(provider.id, 'unavailable', msg);
      return { ok: false, error: msg };
    } finally {
      clearTimeout(timer);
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
          ? `Not configured (${provider.envVarName} unset).`
          : 'Not configured.'
      );
      return this.listProviders().find((p) => p.id === id) ?? null;
    }
    if (this.isCoolingDown(provider)) {
      return provider;
    }
    // Avoid spending paid API quota on routine health checks
    if (provider.paidPossible) {
      this.setProviderHealth(id, 'healthy', 'API key configured (quota-free check; run a search to test live response).');
      return this.listProviders().find((p) => p.id === id) ?? null;
    }
    const res = await this.executeProvider(provider, 'SQLite', 1);
    if ('error' in res) {
      this.setProviderHealth(id, 'unavailable', res.error);
    }
    return this.listProviders().find((p) => p.id === id) ?? null;
  }

  /**
   * Executes search across enabled configured providers in priority order with fallback,
   * rate-limit cooldown skipping, and SQLite cache.
   */
  public async searchWithFallback(
    query: string,
    maxResults = 6
  ): Promise<{
    hits: SearchResultHit[];
    providersUsed: string[];
    errors: Array<{ provider: string; error: string }>;
    fromCache: boolean;
  }> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return { hits: [], providersUsed: [], errors: [], fromCache: false };

    this.pruneExpiredCache();

    const cacheKey = crypto.createHash('sha256').update(`${cleanQuery.toLowerCase()}|${maxResults}`).digest('hex');
    const cached = this.getCached(cacheKey);
    if (cached && cached.length > 0) {
      return {
        hits: cached,
        providersUsed: [...new Set(cached.map((h) => `${h.provider} (cache)`))],
        errors: [],
        fromCache: true,
      };
    }

    const providers = this.listProviders().filter((p) => p.enabled && p.configured);
    const errors: Array<{ provider: string; error: string }> = [];
    const seenUrls = new Set<string>();
    const combined: SearchResultHit[] = [];
    const providersUsed: string[] = [];

    for (const provider of providers) {
      if (this.isCoolingDown(provider)) {
        errors.push({
          provider: provider.name,
          error: `Paused after rate limit until ${provider.cooldownUntil}.`,
        });
        continue;
      }
      const res = await this.executeProvider(provider, cleanQuery, maxResults);
      if ('error' in res) {
        errors.push({ provider: provider.name, error: res.error });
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
        // Return once primary provider yields strong results, unless < 2 results
        if (combined.length >= Math.min(3, maxResults)) break;
      }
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

    return {
      hits: combined.slice(0, maxResults),
      providersUsed,
      errors,
      fromCache: false,
    };
  }
}
