import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net, { type LookupFunction } from 'node:net';
import type { ResearchSourceRecord, SearchProviderId } from '../../src/shared/types';
import {
  classifySourceQuality,
  detectPromptInjection,
  resolveAndValidatePublicHost,
  validatePublicHttpUrl,
  type ResolvedPublicAddress,
  type UrlValidationOptions,
} from './security';

const MAX_RESPONSE_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;

const ALLOWED_CONTENT_TYPES = [
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'application/json',
  'application/pdf',
];

function isAllowedContentType(rawHeader: string): boolean {
  const mime = rawHeader.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!mime) return false;
  return ALLOWED_CONTENT_TYPES.includes(mime);
}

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

interface PinnedHttpResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/**
 * Performs an HTTP(S) GET pinned to previously validated DNS address(es) via a custom
 * socket `lookup` function, preserving the Host header and TLS SNI while eliminating
 * DNS-rebinding TOCTOU windows between validation and connection.
 */
export function fetchWithPinnedLookup(
  url: URL,
  addresses: ResolvedPublicAddress[],
  timeoutMs: number,
  maxBytes = MAX_RESPONSE_BYTES,
  signal?: AbortSignal
): Promise<PinnedHttpResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Research fetch cancelled.'));
      return;
    }
    const isHttps = url.protocol === 'https:';
    const pinned = addresses[0];
    if (!pinned) {
      reject(new Error('No validated IP address available for request.'));
      return;
    }

    const customLookup: LookupFunction = (_hostname, options, callback) => {
      if (typeof options === 'object' && options?.all) {
        callback(
          null,
          addresses.map((a) => ({ address: a.address, family: a.family }))
        );
        return;
      }
      callback(null, pinned.address, pinned.family);
    };

    const transport = isHttps ? https : http;
    const cleanHost = url.hostname.replace(/^\[|\]$/g, '');
    const reqOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname: cleanHost,
      port: url.port ? Number(url.port) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      timeout: timeoutMs,
      lookup: customLookup,
      headers: {
        Host: url.host,
        'User-Agent': 'JarvisResearchBot/1.0 (+local-first personal assistant)',
        Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9',
      },
      ...(isHttps && !net.isIP(cleanHost) ? { servername: cleanHost } : {}),
    };

    let settled = false;
    let onAbort: (() => void) | null = null;
    const cleanupAbort = () => {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
        onAbort = null;
      }
    };
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanupAbort();
      reject(err);
    };

    const req = transport.request(reqOptions, (res) => {
      const statusCode = res.statusCode ?? 0;

      // Redirects do not need body reading
      if (statusCode >= 300 && statusCode < 400) {
        res.resume();
        if (!settled) {
          settled = true;
          cleanupAbort();
          resolve({ statusCode, headers: res.headers, body: '' });
        }
        return;
      }

      const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
      // Skip reading body for PDFs or disallowed content types
      if (
        statusCode >= 200 &&
        statusCode < 300 &&
        (contentType.includes('application/pdf') || !isAllowedContentType(contentType))
      ) {
        res.destroy();
        if (!settled) {
          settled = true;
          resolve({ statusCode, headers: res.headers, body: '' });
        }
        return;
      }

      const chunks: Buffer[] = [];
      let total = 0;

      res.on('data', (chunk: Buffer) => {
        if (settled) return;
        const remaining = maxBytes - total;
        if (remaining <= 0) {
          res.destroy();
          settled = true;
          resolve({
            statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
          return;
        }
        if (chunk.byteLength > remaining) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
          res.destroy();
          settled = true;
          resolve({
            statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
          return;
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      });

      res.on('end', () => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        resolve({
          statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });

      res.on('error', (err) => {
        finishErr(err instanceof Error ? err : new Error('Response stream error.'));
      });
    });

    if (signal) {
      onAbort = () => {
        req.destroy(new Error('Research fetch cancelled.'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('timeout', () => {
      req.destroy(new Error('Request timed out.'));
    });

    req.on('error', (err) => {
      finishErr(err instanceof Error ? err : new Error('Network request failed.'));
    });

    req.end();
  });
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

  // Prefer <main> or <article> body if present, and strip tables before block extraction
  // so table data is not duplicated outside [Extracted Tables].
  const mainMatch = cleaned.match(/<(?:main|article)[^>]*>([\s\S]*?)<\/(?:main|article)>/i);
  const bodyHtml = mainMatch ? mainMatch[1] : cleaned;
  const bodyHtmlWithoutTables = bodyHtml.replace(/<table[\s\S]*?<\/table>/gi, ' ');

  const UNIT_VALUE_RE =
    /\d+(?:[.,]\d+)?\s*(?:°\s*[cf]?|º\s*[cf]?|%|km\/h|mph|m\/s|mm|cm|hpa|mb|gb|tb|kb|w|kw|v|hz|ghz|mhz)(?=$|[\s,.;:)/])/i;

  const textBlocks: string[] = [];
  const seenBlocks = new Set<string>();
  const pushUniqueBlock = (raw: string): void => {
    const normalized = raw.replace(/\s+/g, ' ').trim();
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seenBlocks.has(key)) return;
    seenBlocks.add(key);
    textBlocks.push(normalized);
  };

  const blockRegex = /<(?:h1|h2|h3|p|li|pre)[^>]*>([\s\S]*?)<\/(?:h1|h2|h3|p|li|pre)>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(bodyHtmlWithoutTables)) !== null && textBlocks.length < 120) {
    const block = stripTags(match[1]);
    if (block.length >= 20 || (block.length >= 3 && UNIT_VALUE_RE.test(block))) {
      pushUniqueBlock(block);
    }
  }

  // Second pass: capture compact unit-bearing leaf elements (weather/spec badges, spans, dd/dt, and innermost divs)
  const NESTED_BLOCK_RE = /<(?:table|tr|td|th|ul|ol|p|h1|h2|h3|div|section|article)\b/i;
  const pushLeafCandidate = (innerHtml: string): void => {
    if (NESTED_BLOCK_RE.test(innerHtml)) return;
    const leafText = stripTags(innerHtml);
    if (leafText.length >= 3 && leafText.length <= 140 && UNIT_VALUE_RE.test(leafText)) {
      const normalizedKey = leafText.replace(/\s+/g, ' ').trim().toLowerCase();
      const alreadyIncluded = [...seenBlocks].some(
        (existing) => existing === normalizedKey || existing.includes(normalizedKey)
      );
      if (!alreadyIncluded) {
        pushUniqueBlock(leafText);
      }
    }
  };

  // Pass A: inline leaf elements (never blocked by outer container <div>s)
  const inlineLeafRegex =
    /<(span|strong|dd|dt|small|b)(?:\s[^>]*)?>((?:(?!<\1\b)[\s\S]){1,350}?)<\/\1>/gi;
  let inlineMatch: RegExpExecArray | null;
  while ((inlineMatch = inlineLeafRegex.exec(bodyHtmlWithoutTables)) !== null && textBlocks.length < 140) {
    pushLeafCandidate(inlineMatch[2]);
  }

  // Pass B: innermost <div> elements without nested block elements
  const innerDivRegex = /<div(?:\s[^>]*)?>((?:(?!<div\b)[\s\S]){1,350}?)<\/div>/gi;
  let divMatch: RegExpExecArray | null;
  while ((divMatch = innerDivRegex.exec(bodyHtmlWithoutTables)) !== null && textBlocks.length < 140) {
    pushLeafCandidate(divMatch[1]);
  }

  const tableLines: string[] = [];
  for (const tbl of tables.slice(0, 2)) {
    const formattedRows = tbl
      .slice(0, 10)
      .map((row) => row.map((cell) => cell.trim()).filter(Boolean).join(' | '))
      .filter(Boolean);
    if (formattedRows.length > 0) {
      tableLines.push(formattedRows.join('\n'));
    }
  }
  const baseText =
    textBlocks.length > 0 ? textBlocks.join('\n\n') : stripTags(bodyHtmlWithoutTables);
  const combinedText =
    tableLines.length > 0 ? `${baseText}\n\n[Extracted Tables]\n${tableLines.join('\n---\n')}` : baseText;

  const contentText = combinedText.slice(0, 14_000);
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
  options: UrlValidationOptions & {
    timeoutMs?: number;
    signal?: AbortSignal;
    dnsResolver?: (
      url: URL,
      opts: UrlValidationOptions
    ) => Promise<{ ok: true; addresses: ResolvedPublicAddress[] } | { ok: false; error: string }>;
  } = {}
): Promise<ResearchSourceRecord> {
  const retrievedAt = new Date().toISOString();
  const initialCheck = validatePublicHttpUrl(rawUrl, options);
  if (!initialCheck.ok) {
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
  const resolver = options.dnsResolver ?? resolveAndValidatePublicHost;
  let lastError: string | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const hopCheck = validatePublicHttpUrl(currentUrl.toString(), options);
    if (!hopCheck.ok) {
      lastError = hopCheck.error;
      break;
    }
    const dnsCheck = await resolver(hopCheck.url, options);
    if (!dnsCheck.ok) {
      lastError = dnsCheck.error;
      break;
    }

    if (options.signal?.aborted) {
      lastError = 'Research fetch cancelled.';
      break;
    }

    try {
      const resp = await fetchWithPinnedLookup(
        hopCheck.url,
        dnsCheck.addresses,
        timeoutMs,
        MAX_RESPONSE_BYTES,
        options.signal
      );

      if (resp.statusCode >= 300 && resp.statusCode < 400) {
        const locationHeader = resp.headers.location;
        const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;
        if (!location) {
          lastError = `HTTP ${resp.statusCode} redirect without location header.`;
          break;
        }
        if (hop === MAX_REDIRECTS) {
          lastError = 'Exceeded maximum allowed redirects.';
          break;
        }
        currentUrl = new URL(location, currentUrl);
        continue;
      }

      if (resp.statusCode < 200 || resp.statusCode >= 300) {
        lastError = `Source returned HTTP ${resp.statusCode}.`;
        break;
      }

      const contentTypeHeader = resp.headers['content-type'];
      const contentType = String(Array.isArray(contentTypeHeader) ? contentTypeHeader[0] : contentTypeHeader ?? '').toLowerCase();
      const lastModifiedHeader = resp.headers['last-modified'];
      const lastModified = typeof lastModifiedHeader === 'string' ? lastModifiedHeader : null;

      if (!isAllowedContentType(contentType)) {
        lastError = `Blocked unsupported content-type: ${contentType.split(';')[0] || 'missing'}.`;
        break;
      }

      if (contentType.includes('application/pdf')) {
        const quality = classifySourceQuality(currentUrl.toString());
        return {
          id: `src-${crypto.createHash('sha256').update(currentUrl.toString()).digest('hex').slice(0, 10)}`,
          url: currentUrl.toString(),
          title: currentUrl.pathname.split('/').pop() || currentUrl.toString(),
          domain: quality.domain,
          publisher: quality.publisher,
          publishedAt: null,
          updatedAt: lastModified,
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

      const rawText = resp.body;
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
          updatedAt: lastModified,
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
        updatedAt: extracted.updatedAt ?? lastModified,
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
