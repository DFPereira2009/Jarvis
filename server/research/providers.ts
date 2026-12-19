import crypto from 'node:crypto';
import type { SearchProviderConfig, SearchProviderId } from '../../src/shared/types';
import { MemoryDatabase } from '../memory/db';
import { classifySourceQuality, validateSearxngEndpoint } from './security';

export interface SearchResultHit {
  url: string;
  title: string;
  snippet: string;
  provider: SearchProviderId;
  publishedAt?: string | null;
}

export class SearchProviderRegistry {
  private readonly memoryDb: MemoryDatabase;
  private readonly cacheTtlMs = 15 * 60 * 1000;

  constructor(memoryDb: MemoryDatabase) {
    this.memoryDb = memoryDb;
  }

  private get db() {
    return this.memoryDb.db;
  }

  private isEnvConfigured(id: SearchProviderId, endpoint: string): boolean {
    switch (id) {
      case 'searxng':
        return Boolean((endpoint || process.env.SEARXNG_URL || '').trim());
      case 'wikipedia':
        return true;
      case 'brave':
        return Boolean(process.env.BRAVE_SEARCH_API_KEY?.trim());
      case 'tavily':
        return Boolean(process.env.TAVILY_API_KEY?.trim());
    }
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
      return {
        id,
        name: String(r.name),
        enabled: Boolean(r.enabled),
        priority: Number(r.priority),
        endpoint,
        requiresApiKey: Boolean(r.requires_api_key),
        paidPossible: Boolean(r.paid_possible),
        envVarName: r.env_var_name ? String(r.env_var_name) : null,
        configured: this.isEnvConfigured(id, endpoint),
        lastStatus: String(r.last_status ?? 'unknown') as SearchProviderConfig['lastStatus'],
        lastCheckAt: r.last_check_at ? String(r.last_check_at) : null,
        lastError: r.last_error ? String(r.last_error) : null,
      };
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
        if (!check.ok) return check;
        nextEndpoint = check.endpoint;
      } else {
        // External API endpoints stay locked to official provider URLs
        nextEndpoint = existing.endpoint;
      }
    }

    const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0;
    const nextPriority =
      patch.priority !== undefined ? Math.max(1, Math.min(20, Math.trunc(patch.priority))) : existing.priority;

    this.db
      .prepare('UPDATE search_providers SET enabled = ?, priority = ?, endpoint = ? WHERE id = ?')
      .run(nextEnabled, nextPriority, nextEndpoint, id);

    return { ok: true, provider: this.listProviders().find((p) => p.id === id)! };
  }

  private setProviderHealth(
    id: SearchProviderId,
    status: SearchProviderConfig['lastStatus'],
    error: string | null
  ): void {
    this.db
      .prepare('UPDATE search_providers SET last_status = ?, last_check_at = ?, last_error = ? WHERE id = ?')
      .run(status, new Date().toISOString(), error, id);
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
      return JSON.parse(String(row.payload_json)) as SearchResultHit[];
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);

    try {
      if (provider.id === 'searxng') {
        if (!provider.endpoint) {
          return { ok: false, error: 'SearXNG endpoint not configured (set SEARXNG_URL or configure in UI).' };
        }
        const url = `${provider.endpoint}/search?q=${encodeURIComponent(query)}&format=json&safesearch=1`;
        const resp = await fetch(url, { signal: controller.signal, redirect: 'error' });
        if (!resp.ok) return { ok: false, error: `SearXNG returned HTTP ${resp.status}.` };
        const data = (await resp.json()) as {
          results?: Array<{ url?: string; title?: string; content?: string; publishedDate?: string }>;
        };
        const hits: SearchResultHit[] = (data.results ?? [])
          .filter((r) => typeof r.url === 'string' && r.url.startsWith('http'))
          .slice(0, maxResults)
          .map((r) => ({
            url: String(r.url),
            title: String(r.title || r.url),
            snippet: String(r.content || '').slice(0, 320),
            provider: 'searxng',
            publishedAt: r.publishedDate ?? null,
          }));
        this.setProviderHealth('searxng', 'healthy', null);
        return { ok: true, hits };
      }

      if (provider.id === 'wikipedia') {
        const api = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${maxResults}&format=json&utf8=1`;
        const resp = await fetch(api, {
          signal: controller.signal,
          headers: { 'User-Agent': 'JarvisResearchBot/1.0 (local-first personal assistant)' },
        });
        if (!resp.ok) return { ok: false, error: `Wikipedia API returned HTTP ${resp.status}.` };
        const data = (await resp.json()) as {
          query?: { search?: Array<{ title?: string; snippet?: string; timestamp?: string }> };
        };
        const hits: SearchResultHit[] = (data.query?.search ?? [])
          .filter((r) => r.title)
          .slice(0, maxResults)
          .map((r) => ({
            url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, '_'))}`,
            title: String(r.title),
            snippet: String(r.snippet || '').replace(/<[^>]+>/g, '').trim(),
            provider: 'wikipedia',
            publishedAt: r.timestamp ?? null,
          }));
        this.setProviderHealth('wikipedia', 'healthy', null);
        return { ok: true, hits };
      }

      if (provider.id === 'brave') {
        const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
        if (!key) return { ok: false, error: 'BRAVE_SEARCH_API_KEY is not configured on the server.' };
        const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
        const resp = await fetch(url, {
          signal: controller.signal,
          headers: { Accept: 'application/json', 'X-Subscription-Token': key },
        });
        if (!resp.ok) return { ok: false, error: `Brave Search returned HTTP ${resp.status}.` };
        const data = (await resp.json()) as {
          web?: { results?: Array<{ url?: string; title?: string; description?: string; age?: string }> };
        };
        const hits: SearchResultHit[] = (data.web?.results ?? [])
          .filter((r) => typeof r.url === 'string' && r.url.startsWith('http'))
          .slice(0, maxResults)
          .map((r) => ({
            url: String(r.url),
            title: String(r.title || r.url),
            snippet: String(r.description || '').slice(0, 320),
            provider: 'brave',
            publishedAt: r.age ?? null,
          }));
        this.setProviderHealth('brave', 'healthy', null);
        return { ok: true, hits };
      }

      if (provider.id === 'tavily') {
        const key = process.env.TAVILY_API_KEY?.trim();
        if (!key) return { ok: false, error: 'TAVILY_API_KEY is not configured on the server.' };
        const resp = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: key,
            query,
            max_results: maxResults,
            search_depth: 'basic',
          }),
        });
        if (!resp.ok) return { ok: false, error: `Tavily returned HTTP ${resp.status}.` };
        const data = (await resp.json()) as {
          results?: Array<{ url?: string; title?: string; content?: string; published_date?: string }>;
        };
        const hits: SearchResultHit[] = (data.results ?? [])
          .filter((r) => typeof r.url === 'string' && r.url.startsWith('http'))
          .slice(0, maxResults)
          .map((r) => ({
            url: String(r.url),
            title: String(r.title || r.url),
            snippet: String(r.content || '').slice(0, 320),
            provider: 'tavily',
            publishedAt: r.published_date ?? null,
          }));
        this.setProviderHealth('tavily', 'healthy', null);
        return { ok: true, hits };
      }

      return { ok: false, error: `Unsupported provider: ${provider.id}` };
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
    const res = await this.executeProvider(provider, 'SQLite', 1);
    if (!res.ok) {
      this.setProviderHealth(id, 'unavailable', res.error);
    }
    return this.listProviders().find((p) => p.id === id) ?? null;
  }

  /**
   * Executes search across enabled configured providers in priority order with fallback & SQLite cache.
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
      const res = await this.executeProvider(provider, cleanQuery, maxResults);
      if (!res.ok) {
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
