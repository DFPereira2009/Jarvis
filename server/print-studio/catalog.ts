import net from 'node:net';
import type {
  CatalogModelFile,
  CatalogModelItem,
  CatalogProviderId,
  CatalogProviderSearchError,
  CatalogProviderStatus,
  CatalogSearchQuery,
  StudioModelFormat,
} from '../../src/shared/printStudioTypes';
import type { SecretStore } from '../config/secret-store';

export interface CatalogFetchResponse {
  ok: boolean;
  status: number;
  headers: { get: (name: string) => string | null };
  json: () => Promise<unknown>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

export type CatalogFetchFn = (url: string, init?: RequestInit) => Promise<CatalogFetchResponse>;

const ALLOWED_CATALOG_HOSTS = new Set([
  'api.printables.com',
  'printables.com',
  'www.printables.com',
  'media.printables.com',
  'files.printables.com',
  'api.thingiverse.com',
  'www.thingiverse.com',
  'cdn.thingiverse.com',
  'www.myminifactory.com',
  'myminifactory.com',
  'dl.myminifactory.com',
  'cdn.myminifactory.com',
  'media.myminifactory.com',
]);

function isBlockedPrivateIp(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (net.isIPv4(host)) {
    const [a, b] = host.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  if (net.isIPv6(host)) {
    const lower = host.toLowerCase();
    if (lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

export function validateCatalogUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Catalog URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Malformed catalog URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS catalog URLs are permitted.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Credentials are not allowed inside catalog URLs.' };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (isBlockedPrivateIp(hostname)) {
    return { ok: false, error: 'Private or loopback catalog hosts are blocked.' };
  }
  if (!ALLOWED_CATALOG_HOSTS.has(hostname)) {
    return {
      ok: false,
      error: `Host "${hostname}" is not in the authorized 3D model catalog allowlist.`,
    };
  }
  return { ok: true, url: parsed.toString() };
}

function normalizeFormatFromName(name: string): StudioModelFormat | 'other' {
  const lower = String(name ?? '').toLowerCase();
  if (lower.endsWith('.stl')) return 'stl';
  if (lower.endsWith('.3mf')) return '3mf';
  if (lower.endsWith('.obj')) return 'obj';
  if (lower.endsWith('.gcode') || lower.endsWith('.gco')) return 'gcode';
  return 'other';
}

function filterCatalogItems(items: CatalogModelItem[], query: CatalogSearchQuery): CatalogModelItem[] {
  return items.filter((item) => {
    if (query.format && query.format !== 'all') {
      if (!item.formats.includes(query.format)) return false;
    }
    if (query.category && query.category.trim()) {
      const cat = query.category.trim().toLowerCase();
      const haystack = `${item.categories.join(' ')} ${item.title} ${item.description}`.toLowerCase();
      if (!haystack.includes(cat)) return false;
    }
    if (query.license && query.license.trim()) {
      const lic = query.license.trim().toLowerCase();
      if (!item.license.toLowerCase().includes(lic)) return false;
    }
    if (query.printableOnly && !item.printable) {
      return false;
    }
    return true;
  });
}

export interface ModelCatalogProvider {
  readonly id: CatalogProviderId;
  readonly name: string;
  readonly website: string;
  readonly requiresApiKey: boolean;
  getStatus(secrets?: SecretStore): CatalogProviderStatus;
  search(query: CatalogSearchQuery, secrets?: SecretStore): Promise<CatalogModelItem[]>;
}

const PRINTABLES_GRAPHQL_QUERY = `
query SearchModels($query: String!, $limit: Int!, $ordering: SearchChoicesOrderingEnum) {
  result: searchPrints2(query: $query, limit: $limit, ordering: $ordering) {
    items {
      id
      name
      slug
      likesCount
      downloadCount
      datePublished
      category { name }
      user { publicUsername }
      license { name abbreviation }
      image { filePath }
      gcodes { id name fileSize filePath }
      stls { id name fileSize filePath }
    }
  }
}
`;

export class PrintablesCatalogProvider implements ModelCatalogProvider {
  public readonly id: CatalogProviderId = 'printables';
  public readonly name = 'Printables';
  public readonly website = 'https://www.printables.com';
  public readonly requiresApiKey = false;
  private readonly fetchFn: CatalogFetchFn;

  constructor(fetchFn: CatalogFetchFn = defaultCatalogFetch) {
    this.fetchFn = fetchFn;
  }

  public getStatus(): CatalogProviderStatus {
    return {
      id: this.id,
      name: this.name,
      website: this.website,
      requiresApiKey: false,
      apiKeyConfigured: true,
      apiKeyHint: null,
      available: true,
      note: 'Uses Printables public GraphQL search API (authorized read-only catalog queries, zero HTML scraping).',
    };
  }

  public async search(query: CatalogSearchQuery): Promise<CatalogModelItem[]> {
    const ordering =
      query.sort === 'newest'
        ? 'newest'
        : query.sort === 'rating'
          ? 'rating'
          : 'popular';

    const resp = await this.fetchFn('https://api.printables.com/graphql/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Jarvis-3D-Print-Studio/1.0',
      },
      body: JSON.stringify({
        query: PRINTABLES_GRAPHQL_QUERY,
        variables: {
          query: query.query,
          limit: Math.min(24, Math.max(1, query.limit ?? 16)),
          ordering,
        },
      }),
    });

    if (!resp.ok) {
      throw new Error(`Printables API returned HTTP ${resp.status}.`);
    }

    const json = (await resp.json()) as {
      data?: {
        result?: {
          items?: Array<{
            id?: string;
            name?: string;
            slug?: string;
            likesCount?: number;
            downloadCount?: number;
            datePublished?: string;
            category?: { name?: string };
            user?: { publicUsername?: string };
            license?: { name?: string; abbreviation?: string };
            image?: { filePath?: string };
            stls?: Array<{ id?: string; name?: string; fileSize?: number; filePath?: string }>;
            gcodes?: Array<{ id?: string; name?: string; fileSize?: number; filePath?: string }>;
          }>;
        };
      };
      errors?: Array<{ message?: string }>;
    };

    if (Array.isArray(json.errors) && json.errors.length > 0 && !json.data?.result?.items) {
      throw new Error(json.errors[0]?.message || 'Printables GraphQL query failed.');
    }

    const rawItems = json.data?.result?.items ?? [];
    const mapped: CatalogModelItem[] = rawItems
      .filter((entry) => entry && entry.id && entry.name)
      .map((entry) => {
        const files: CatalogModelFile[] = [];
        const formatSet = new Set<StudioModelFormat>();

        for (const f of entry.stls ?? []) {
          if (!f?.name) continue;
          const fmt = normalizeFormatFromName(f.name);
          if (fmt !== 'other') formatSet.add(fmt);
          const urlCandidate =
            typeof f.filePath === 'string' && f.filePath.trim()
              ? f.filePath.startsWith('http')
                ? f.filePath
                : `https://files.printables.com/${f.filePath.replace(/^\/+/, '')}`
              : null;
          files.push({
            id: String(f.id ?? f.name),
            name: f.name,
            format: fmt,
            sizeBytes: typeof f.fileSize === 'number' ? f.fileSize : undefined,
            downloadUrl: urlCandidate && validateCatalogUrl(urlCandidate).ok ? urlCandidate : null,
          });
        }

        if (formatSet.size === 0) {
          formatSet.add('stl');
        }

        const imgPath = entry.image?.filePath;
        const previewImageUrl =
          typeof imgPath === 'string' && imgPath.trim()
            ? imgPath.startsWith('http')
              ? imgPath
              : `https://media.printables.com/${imgPath.replace(/^\/+/, '')}`
            : null;

        const safePreview =
          previewImageUrl && validateCatalogUrl(previewImageUrl).ok ? previewImageUrl : null;

        return {
          id: `printables:${entry.id}`,
          provider: 'printables',
          providerName: 'Printables',
          title: String(entry.name),
          description: entry.category?.name
            ? `Printables ${entry.category.name} design`
            : 'Printables community 3D model',
          creator: entry.user?.publicUsername?.trim() || 'Printables Creator',
          sourceUrl: `https://www.printables.com/model/${entry.id}${entry.slug ? `-${entry.slug}` : ''}`,
          previewImageUrl: safePreview,
          license: entry.license?.abbreviation || entry.license?.name || 'Check Source License',
          formats: [...formatSet],
          categories: entry.category?.name ? [entry.category.name] : [],
          printable: true,
          likesCount: typeof entry.likesCount === 'number' ? entry.likesCount : undefined,
          downloadsCount: typeof entry.downloadCount === 'number' ? entry.downloadCount : undefined,
          publishedAt: entry.datePublished ?? undefined,
          downloadAvailable: files.some((f) => Boolean(f.downloadUrl)),
          files,
        };
      });

    return filterCatalogItems(mapped, query);
  }
}

export class ThingiverseCatalogProvider implements ModelCatalogProvider {
  public readonly id: CatalogProviderId = 'thingiverse';
  public readonly name = 'Thingiverse';
  public readonly website = 'https://www.thingiverse.com';
  public readonly requiresApiKey = true;
  private readonly fetchFn: CatalogFetchFn;

  constructor(fetchFn: CatalogFetchFn = defaultCatalogFetch) {
    this.fetchFn = fetchFn;
  }

  public getStatus(secrets?: SecretStore): CatalogProviderStatus {
    const meta = secrets?.getMetadata('printStudio:thingiverse:apiKey');
    const configured = Boolean(meta?.configured);
    return {
      id: this.id,
      name: this.name,
      website: this.website,
      requiresApiKey: true,
      apiKeyConfigured: configured,
      apiKeyHint: meta?.hint ?? null,
      available: configured,
      note: configured
        ? 'Connected via authorized Thingiverse REST API token.'
        : 'Requires a Thingiverse App Token (stored encrypted in Jarvis SecretStore).',
    };
  }

  public async search(query: CatalogSearchQuery, secrets?: SecretStore): Promise<CatalogModelItem[]> {
    const token = secrets?.getSecret('printStudio:thingiverse:apiKey')?.trim();
    if (!token) {
      throw new Error('Thingiverse API token is not configured.');
    }

    const sortParam = query.sort === 'newest' ? 'newest' : 'popular';
    const url = `https://api.thingiverse.com/search/${encodeURIComponent(query.query)}?type=things&sort=${sortParam}&per_page=${Math.min(20, Math.max(1, query.limit ?? 12))}`;

    const resp = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    if (resp.status === 401 || resp.status === 403) {
      throw new Error('Thingiverse rejected the configured API token.');
    }
    if (!resp.ok) {
      throw new Error(`Thingiverse API returned HTTP ${resp.status}.`);
    }

    const data = (await resp.json()) as {
      hits?: Array<{
        id?: number;
        name?: string;
        public_url?: string;
        thumbnail?: string;
        preview_image?: string;
        like_count?: number;
        created_at?: string;
        creator?: { name?: string; public_url?: string };
      }>;
    };

    const hits = Array.isArray(data.hits) ? data.hits : [];
    const mapped: CatalogModelItem[] = hits
      .filter((h) => h && h.id && h.name)
      .map((h) => {
        const previewCandidate = h.preview_image || h.thumbnail || null;
        const safePreview =
          previewCandidate && validateCatalogUrl(previewCandidate).ok ? previewCandidate : null;
        return {
          id: `thingiverse:${h.id}`,
          provider: 'thingiverse',
          providerName: 'Thingiverse',
          title: String(h.name),
          description: 'Thingiverse REST API model entry',
          creator: h.creator?.name?.trim() || 'Thingiverse Creator',
          sourceUrl: h.public_url || `https://www.thingiverse.com/thing:${h.id}`,
          previewImageUrl: safePreview,
          license: 'CC / Source Specified',
          formats: ['stl'],
          categories: [],
          printable: true,
          likesCount: typeof h.like_count === 'number' ? h.like_count : undefined,
          publishedAt: h.created_at,
          downloadAvailable: false,
          files: [],
        };
      });

    // Resolve downloadable files for top results if token works cleanly (capped at 6 requests)
    await Promise.all(
      mapped.slice(0, 6).map(async (item) => {
        const thingId = item.id.replace('thingiverse:', '');
        try {
          const filesRes = await this.fetchFn(`https://api.thingiverse.com/things/${thingId}/files`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          });
          if (!filesRes.ok) return;
          const fileRows = (await filesRes.json()) as Array<{
            id?: number;
            name?: string;
            size?: number;
            public_url?: string;
            download_url?: string;
          }>;
          if (!Array.isArray(fileRows)) return;
          const fmts = new Set<StudioModelFormat>();
          item.files = fileRows
            .filter((f) => f && f.name)
            .map((f) => {
              const fmt = normalizeFormatFromName(String(f.name));
              if (fmt !== 'other') fmts.add(fmt);
              const candidateUrl = f.public_url || f.download_url || null;
              return {
                id: String(f.id ?? f.name),
                name: String(f.name),
                format: fmt,
                sizeBytes: typeof f.size === 'number' ? f.size : undefined,
                downloadUrl: candidateUrl && validateCatalogUrl(candidateUrl).ok ? candidateUrl : null,
              };
            });
          if (fmts.size > 0) item.formats = [...fmts];
          item.downloadAvailable = item.files.some((f) => Boolean(f.downloadUrl));
        } catch {
          // Non-fatal file listing failure
        }
      })
    );

    return filterCatalogItems(mapped, query);
  }
}

export class MyMiniFactoryCatalogProvider implements ModelCatalogProvider {
  public readonly id: CatalogProviderId = 'myminifactory';
  public readonly name = 'MyMiniFactory';
  public readonly website = 'https://www.myminifactory.com';
  public readonly requiresApiKey = true;
  private readonly fetchFn: CatalogFetchFn;

  constructor(fetchFn: CatalogFetchFn = defaultCatalogFetch) {
    this.fetchFn = fetchFn;
  }

  public getStatus(secrets?: SecretStore): CatalogProviderStatus {
    const meta = secrets?.getMetadata('printStudio:myminifactory:apiKey');
    const configured = Boolean(meta?.configured);
    return {
      id: this.id,
      name: this.name,
      website: this.website,
      requiresApiKey: true,
      apiKeyConfigured: configured,
      apiKeyHint: meta?.hint ?? null,
      available: configured,
      note: configured
        ? 'Connected via authorized MyMiniFactory API v2 key.'
        : 'Requires a MyMiniFactory API Key (stored encrypted in Jarvis SecretStore).',
    };
  }

  public async search(query: CatalogSearchQuery, secrets?: SecretStore): Promise<CatalogModelItem[]> {
    const key = secrets?.getSecret('printStudio:myminifactory:apiKey')?.trim();
    if (!key) {
      throw new Error('MyMiniFactory API key is not configured.');
    }

    const sortParam = query.sort === 'newest' ? 'date' : 'popularity';
    const url = `https://www.myminifactory.com/api/v2/search?q=${encodeURIComponent(query.query)}&sort=${sortParam}&per_page=${Math.min(20, Math.max(1, query.limit ?? 12))}`;

    const resp = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
      },
    });
    if (resp.status === 401 || resp.status === 403) {
      throw new Error('MyMiniFactory rejected the configured API key.');
    }
    if (!resp.ok) {
      throw new Error(`MyMiniFactory API returned HTTP ${resp.status}.`);
    }

    const data = (await resp.json()) as {
      items?: Array<{
        id?: number;
        name?: string;
        description?: string;
        url?: string;
        licenses?: Array<{ name?: string }>;
        designer?: { username?: string; name?: string };
        images?: Array<{ standard?: { url?: string } }>;
        files?: {
          items?: Array<{
            id?: number;
            filename?: string;
            size?: number;
            download_url?: string;
          }>;
        };
        categories?: { items?: Array<{ name?: string }> };
      }>;
    };

    const rawItems = Array.isArray(data.items) ? data.items : [];
    const mapped: CatalogModelItem[] = rawItems
      .filter((entry) => entry && entry.id && entry.name)
      .map((entry) => {
        const files: CatalogModelFile[] = [];
        const fmts = new Set<StudioModelFormat>();
        for (const f of entry.files?.items ?? []) {
          if (!f?.filename) continue;
          const fmt = normalizeFormatFromName(f.filename);
          if (fmt !== 'other') fmts.add(fmt);
          const candidateUrl = f.download_url || null;
          files.push({
            id: String(f.id ?? f.filename),
            name: f.filename,
            format: fmt,
            sizeBytes: typeof f.size === 'number' ? f.size : undefined,
            downloadUrl: candidateUrl && validateCatalogUrl(candidateUrl).ok ? candidateUrl : null,
          });
        }
        if (fmts.size === 0) fmts.add('stl');
        const imgUrl = entry.images?.[0]?.standard?.url ?? null;
        return {
          id: `myminifactory:${entry.id}`,
          provider: 'myminifactory',
          providerName: 'MyMiniFactory',
          title: String(entry.name),
          description: entry.description?.slice(0, 180) || 'MyMiniFactory 3D printable object',
          creator: entry.designer?.username || entry.designer?.name || 'MyMiniFactory Designer',
          sourceUrl: entry.url || `https://www.myminifactory.com/object/${entry.id}`,
          previewImageUrl: imgUrl && validateCatalogUrl(imgUrl).ok ? imgUrl : null,
          license: entry.licenses?.[0]?.name || 'MyMiniFactory License',
          formats: [...fmts],
          categories: (entry.categories?.items ?? [])
            .map((c) => c.name)
            .filter((n): n is string => Boolean(n)),
          printable: true,
          downloadAvailable: files.some((f) => Boolean(f.downloadUrl)),
          files,
        };
      });

    return filterCatalogItems(mapped, query);
  }
}

async function defaultCatalogFetch(url: string, init: RequestInit = {}): Promise<CatalogFetchResponse> {
  const check = validateCatalogUrl(url);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const resp = await fetch(check.url, {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
    });
    return {
      ok: resp.ok,
      status: resp.status,
      headers: resp.headers,
      json: () => resp.json(),
      arrayBuffer: () => resp.arrayBuffer(),
    };
  } finally {
    clearTimeout(timer);
  }
}

export class CatalogProviderRegistry {
  private readonly providers = new Map<CatalogProviderId, ModelCatalogProvider>();
  private readonly fetchFn: CatalogFetchFn;
  private readonly secrets?: SecretStore;

  constructor(options: { secrets?: SecretStore; fetchFn?: CatalogFetchFn; providers?: ModelCatalogProvider[] } = {}) {
    this.secrets = options.secrets;
    this.fetchFn = options.fetchFn ?? defaultCatalogFetch;
    const list = options.providers ?? [
      new PrintablesCatalogProvider(this.fetchFn),
      new ThingiverseCatalogProvider(this.fetchFn),
      new MyMiniFactoryCatalogProvider(this.fetchFn),
    ];
    for (const p of list) {
      this.providers.set(p.id, p);
    }
  }

  public getStatuses(): CatalogProviderStatus[] {
    return [...this.providers.values()].map((p) => p.getStatus(this.secrets));
  }

  public async search(query: CatalogSearchQuery): Promise<{
    results: CatalogModelItem[];
    errors: CatalogProviderSearchError[];
  }> {
    const targetIds: CatalogProviderId[] =
      query.providers && query.providers.length > 0
        ? query.providers
        : [...this.providers.keys()];

    const settled = await Promise.all(
      targetIds.map(async (id) => {
        const provider = this.providers.get(id);
        if (!provider) {
          return {
            ok: false as const,
            error: { provider: id, error: `Unknown catalog provider "${id}".` },
          };
        }
        const status = provider.getStatus(this.secrets);
        if (provider.requiresApiKey && !status.apiKeyConfigured) {
          return {
            ok: false as const,
            error: {
              provider: id,
              error: `${provider.name} API key is not configured.`,
              needsAuth: true,
            },
          };
        }
        try {
          const items = await provider.search(query, this.secrets);
          return { ok: true as const, items };
        } catch (err) {
          return {
            ok: false as const,
            error: {
              provider: id,
              error: err instanceof Error ? err.message : `${provider.name} search failed.`,
            },
          };
        }
      })
    );

    const results: CatalogModelItem[] = [];
    const errors: CatalogProviderSearchError[] = [];
    for (const entry of settled) {
      if (entry.ok) results.push(...entry.items);
      else errors.push(entry.error);
    }

    return { results, errors };
  }

  public async downloadValidatedFile(
    rawUrl: string,
    providerId?: CatalogProviderId
  ): Promise<Buffer> {
    let currentUrl = rawUrl;
    for (let hop = 0; hop < 3; hop++) {
      const check = validateCatalogUrl(currentUrl);
      if (!check.ok) {
        throw new Error(check.error);
      }

      const headers: Record<string, string> = {
        'User-Agent': 'Jarvis-3D-Print-Studio/1.0',
      };
      if (providerId === 'thingiverse') {
        const tok = this.secrets?.getSecret('printStudio:thingiverse:apiKey')?.trim();
        if (tok) headers.Authorization = `Bearer ${tok}`;
      } else if (providerId === 'myminifactory') {
        const tok = this.secrets?.getSecret('printStudio:myminifactory:apiKey')?.trim();
        if (tok) headers.Authorization = `Bearer ${tok}`;
      }

      const resp = await this.fetchFn(check.url, { method: 'GET', headers });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) {
          throw new Error('Catalog redirect missing target URL.');
        }
        currentUrl = new URL(loc, check.url).toString();
        continue;
      }
      if (!resp.ok) {
        throw new Error(`Catalog file download failed with HTTP ${resp.status}.`);
      }
      const arr = await resp.arrayBuffer();
      return Buffer.from(arr);
    }
    throw new Error('Too many redirects downloading catalog model file.');
  }
}
