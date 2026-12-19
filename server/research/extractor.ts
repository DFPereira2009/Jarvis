import crypto from 'node:crypto';
import type { ResearchSourceRecord, SearchProviderId } from '../../src/shared/types';
import {
  classifySourceQuality,
  detectPromptInjection,
  validatePublicHttpUrl,
  verifyHostnameResolvesPublic,
  type UrlValidationOptions,
} from './security';

const MAX_RESPONSE_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '));
}

function extractMetaDate(html: string, names: string[]): string | null {
  for (const name of names) {
    const regexA = new RegExp(
      `<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']+)["'][^>]*>`,
      'i'
    );
    const regexB = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${name}["'][^>]*>`,
      'i'
    );
    const match = html.match(regexA) || html.match(regexB);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function extractJsonLdMetadata(html: string): {
  title: string | null;
  publishedAt: string | null;
  updatedAt: string | null;
} {
  const result: { title: string | null; publishedAt: string | null; updatedAt: string | null } = {
    title: null,
    publishedAt: null,
    updatedAt: null,
  };
  const blocks = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  for (const block of blocks.slice(0, 5)) {
    const inner = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
    if (!inner || inner.length > 50_000) continue;
    try {
      const parsed = JSON.parse(inner) as Record<string, unknown> | Array<Record<string, unknown>>;
      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed['@graph'])
          ? (parsed['@graph'] as Array<Record<string, unknown>>)
          : [parsed];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if (!result.title && typeof item.headline === 'string') result.title = item.headline.trim();
        if (!result.publishedAt && typeof item.datePublished === 'string') result.publishedAt = item.datePublished.trim();
        if (!result.updatedAt && typeof item.dateModified === 'string') result.updatedAt = item.dateModified.trim();
      }
    } catch {
      // Ignore invalid JSON-LD blocks
    }
  }
  return result;
}

async function readResponseBodyCapped(resp: Response, maxBytes: number): Promise<string> {
  if (!resp.body) {
    return (await resp.text()).slice(0, maxBytes);
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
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
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

export function extractStructuredContent(html: string, url: string): {
  title: string;
  publishedAt: string | null;
  updatedAt: string | null;
  contentText: string;
  excerpt: string;
  tables: string[][][];
  injectionFlags: string[];
  inaccessibleReason: string | null;
} {
  // Check raw text for hidden prompt injections before stripping
  const rawInjectionFlags = detectPromptInjection(html.slice(0, 60_000));

  // Detect CAPTCHA / auth walls honestly (never attempt to bypass)
  const lower = html.toLowerCase();
  let inaccessibleReason: string | null = null;
  if (
    /captcha|cf-challenge|checking your browser before accessing|just a moment\.\.\./.test(lower) &&
    html.length < 40_000
  ) {
    inaccessibleReason = 'Page presented a bot-check / CAPTCHA challenge. Jarvis does not bypass access controls.';
  } else if (/sign in to continue|log in to read|subscribe to unlock/.test(lower) && html.length < 18_000) {
    inaccessibleReason = 'Page appears to require login or subscription.';
  }

  const jsonLd = extractJsonLdMetadata(html);
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch ? stripTags(titleMatch[1]).slice(0, 180) : jsonLd.title) || url;

  const timeFallback = html.match(/<time[^>]+datetime=["']([^"']+)["'][^>]*>/i)?.[1]?.trim() ?? null;
  const publishedAt =
    extractMetaDate(html, [
      'article:published_time',
      'datePublished',
      'publish-date',
      'pubdate',
      'date',
    ]) ??
    jsonLd.publishedAt ??
    timeFallback;
  const updatedAt =
    extractMetaDate(html, [
      'article:modified_time',
      'dateModified',
      'last-modified',
    ]) ?? jsonLd.updatedAt;

  // Remove non-content & hidden sections safely
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<[^>]+style=["'][^"']*display\s*:\s*none[^"']*["'][^>]*>[\s\S]*?<\/[a-z0-9]+>/gi, ' ');

  // Extract up to 3 simple HTML tables
  const tables: string[][][] = [];
  const tableMatches = cleaned.match(/<table[\s\S]*?<\/table>/gi) ?? [];
  for (const tblHtml of tableMatches.slice(0, 3)) {
    const rows: string[][] = [];
    const trMatches = tblHtml.match(/<tr[\s\S]*?<\/tr>/gi) ?? [];
    for (const tr of trMatches.slice(0, 20)) {
      const cells = [...tr.matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)].map((m) =>
        stripTags(m[1]).slice(0, 140)
      );
      if (cells.length > 0) rows.push(cells);
    }
    if (rows.length > 0) tables.push(rows);
  }

  // Prefer <main> or <article> body if present
  const mainMatch = cleaned.match(/<(?:main|article)[^>]*>([\s\S]*?)<\/(?:main|article)>/i);
  const bodyHtml = mainMatch ? mainMatch[1] : cleaned;

  const textBlocks: string[] = [];
  const blockRegex = /<(?:h1|h2|h3|p|li|pre)[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|p|li|pre)>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(bodyHtml)) !== null && textBlocks.length < 120) {
    const block = stripTags(match[1]);
    if (block.length >= 20) textBlocks.push(block);
  }

  const contentText = (
    textBlocks.length > 0 ? textBlocks.join('\n\n') : stripTags(bodyHtml)
  ).slice(0, 14_000);
  const excerpt = contentText.slice(0, 360).trim();

  const textInjectionFlags = detectPromptInjection(contentText);
  const injectionFlags = [...new Set([...rawInjectionFlags, ...textInjectionFlags])];

  return {
    title: title || url,
    publishedAt,
    updatedAt,
    contentText,
    excerpt,
    tables,
    injectionFlags,
    inaccessibleReason,
  };
}

export async function safeFetchPublicSource(
  rawUrl: string,
  provider: SearchProviderId | 'direct-fetch',
  options: UrlValidationOptions & { timeoutMs?: number } = {}
): Promise<ResearchSourceRecord> {
  const retrievedAt = new Date().toISOString();
  const initialCheck = validatePublicHttpUrl(rawUrl, options);
  if ('error' in initialCheck) {
    return {
      id: `src-${crypto.createHash('sha256').update(rawUrl).digest('hex').slice(0, 10)}`,
      url: rawUrl,
      title: rawUrl,
      domain: 'blocked',
      publisher: 'Blocked',
      publishedAt: null,
      updatedAt: null,
      retrievedAt,
      provider,
      qualityTier: 'unknown',
      confidence: 0,
      excerpt: '',
      contentText: '',
      tables: [],
      injectionFlags: [],
      inaccessibleReason: initialCheck.error,
      savedToMemoryNodeId: null,
    };
  }

  let currentUrl = initialCheck.url;
  const timeoutMs = options.timeoutMs ?? 6500;
  let lastError: string | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const hopCheck = validatePublicHttpUrl(currentUrl.toString(), options);
    if ('error' in hopCheck) {
      lastError = hopCheck.error;
      break;
    }
    const dnsCheck = await verifyHostnameResolvesPublic(hopCheck.url, options);
    if ('error' in dnsCheck) {
      lastError = dnsCheck.error;
      break;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'JarvisResearchBot/1.0 (+local-first personal assistant)',
          Accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5',
        },
      });

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        if (!location) {
          lastError = `HTTP ${resp.status} redirect without location header.`;
          break;
        }
        currentUrl = new URL(location, currentUrl);
        continue;
      }

      if (!resp.ok) {
        lastError = `Source returned HTTP ${resp.status}.`;
        break;
      }

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/pdf')) {
        const quality = classifySourceQuality(currentUrl.toString());
        return {
          id: `src-${crypto.createHash('sha256').update(currentUrl.toString()).digest('hex').slice(0, 10)}`,
          url: currentUrl.toString(),
          title: currentUrl.pathname.split('/').pop() || currentUrl.toString(),
          domain: quality.domain,
          publisher: quality.publisher,
          publishedAt: null,
          updatedAt: resp.headers.get('last-modified'),
          retrievedAt,
          provider,
          qualityTier: quality.tier,
          confidence: quality.confidence * 0.7,
          excerpt: 'PDF document detected (binary PDF parser not enabled on this host).',
          contentText: '',
          tables: [],
          injectionFlags: [],
          inaccessibleReason: 'PDF text extraction requires an optional local PDF parser (e.g. pdftotext). URL metadata recorded.',
          savedToMemoryNodeId: null,
        };
      }

      const rawText = await readResponseBodyCapped(resp, MAX_RESPONSE_BYTES);
      const quality = classifySourceQuality(currentUrl.toString());

      if (contentType.includes('application/json') || contentType.includes('text/plain')) {
        const trimmed = rawText.slice(0, 12_000);
        return {
          id: `src-${crypto.createHash('sha256').update(currentUrl.toString()).digest('hex').slice(0, 10)}`,
          url: currentUrl.toString(),
          title: currentUrl.pathname.split('/').pop() || quality.domain,
          domain: quality.domain,
          publisher: quality.publisher,
          publishedAt: null,
          updatedAt: resp.headers.get('last-modified'),
          retrievedAt,
          provider,
          qualityTier: quality.tier,
          confidence: quality.confidence,
          excerpt: trimmed.slice(0, 360),
          contentText: trimmed,
          tables: [],
          injectionFlags: detectPromptInjection(trimmed),
          inaccessibleReason: null,
          savedToMemoryNodeId: null,
        };
      }

      const extracted = extractStructuredContent(rawText, currentUrl.toString());
      return {
        id: `src-${crypto.createHash('sha256').update(currentUrl.toString()).digest('hex').slice(0, 10)}`,
        url: currentUrl.toString(),
        title: extracted.title,
        domain: quality.domain,
        publisher: quality.publisher,
        publishedAt: extracted.publishedAt,
        updatedAt: extracted.updatedAt ?? resp.headers.get('last-modified'),
        retrievedAt,
        provider,
        qualityTier: quality.tier,
        confidence: extracted.inaccessibleReason ? Math.min(0.35, quality.confidence) : quality.confidence,
        excerpt: extracted.excerpt,
        contentText: extracted.contentText,
        tables: extracted.tables,
        injectionFlags: extracted.injectionFlags,
        inaccessibleReason: extracted.inaccessibleReason,
        savedToMemoryNodeId: null,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Network request failed.';
      break;
    } finally {
      clearTimeout(timer);
    }
  }

  const quality = classifySourceQuality(rawUrl);
  return {
    id: `src-${crypto.createHash('sha256').update(rawUrl).digest('hex').slice(0, 10)}`,
    url: rawUrl,
    title: rawUrl,
    domain: quality.domain,
    publisher: quality.publisher,
    publishedAt: null,
    updatedAt: null,
    retrievedAt,
    provider,
    qualityTier: quality.tier,
    confidence: 0,
    excerpt: '',
    contentText: '',
    tables: [],
    injectionFlags: [],
    inaccessibleReason: lastError ?? 'Unable to retrieve source.',
    savedToMemoryNodeId: null,
  };
}
