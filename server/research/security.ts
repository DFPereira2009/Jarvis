import dns from 'node:dns/promises';
import net from 'node:net';
import type { SourceQualityTier } from '../../src/shared/types';

export interface UrlValidationOptions {
  allowLoopbackForTests?: boolean;
}

export const BROWSER_ACTION_CONFIRMATION_POLICY = [
  { action: 'navigate_and_read', level: 0, requiresConfirmation: false, label: 'Read public web pages & docs' },
  { action: 'download_public_file', level: 1, requiresConfirmation: false, label: 'Download public reference files' },
  { action: 'submit_form', level: 2, requiresConfirmation: true, label: 'Submit web forms or send messages' },
  { action: 'account_change', level: 2, requiresConfirmation: true, label: 'Change online account settings' },
  { action: 'publish_content', level: 2, requiresConfirmation: true, label: 'Publish posts, comments, or issues' },
  { action: 'purchase_payment', level: 3, requiresConfirmation: true, label: 'Purchases, checkout, or payments' },
  { action: 'delete_online_data', level: 3, requiresConfirmation: true, label: 'Delete or overwrite online data' },
] as const;

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // Carrier-grade NAT
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIPv4(clean)) return isPrivateOrReservedIPv4(clean);
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice('::ffff:'.length);
      if (net.isIPv4(mapped)) return isPrivateOrReservedIPv4(mapped);
      const hexParts = mapped.split(':');
      if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIPv4(ipv4);
      }
    }
    if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80')) return true;
  }
  return false;
}

export function validatePublicHttpUrl(
  rawUrl: string,
  options: UrlValidationOptions = {}
): { ok: true; url: URL } | { ok: false; error: string } {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return { ok: false, error: 'URL is required.' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// public URLs are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs containing embedded credentials are blocked.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return { ok: false, error: 'Missing URL hostname.' };

  if (options.allowLoopbackForTests && (host === '127.0.0.1' || host === 'localhost')) {
    return { ok: true, url: parsed };
  }

  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost') ||
    host === 'metadata.google.internal'
  ) {
    return { ok: false, error: 'Local, private, and metadata hosts are blocked for web research requests.' };
  }

  if ((net.isIPv4(host) || net.isIPv6(host)) && isPrivateOrReservedIp(host)) {
    return { ok: false, error: 'Private and reserved IP addresses are blocked for web research requests.' };
  }

  return { ok: true, url: parsed };
}

/**
 * Resolves a hostname and rejects addresses that point to private, loopback, or metadata ranges.
 */
export async function verifyHostnameResolvesPublic(
  url: URL,
  options: UrlValidationOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (options.allowLoopbackForTests && (host === '127.0.0.1' || host === 'localhost')) {
    return { ok: true };
  }
  if (net.isIPv4(host) || net.isIPv6(host)) {
    return isPrivateOrReservedIp(host)
      ? { ok: false, error: 'Private and reserved IP addresses are blocked.' }
      : { ok: true };
  }
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (records.length === 0) {
      return { ok: false, error: 'Hostname did not resolve to any IP address.' };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return {
          ok: false,
          error: `Blocked hostname "${host}" because it resolved to a private or reserved address.`,
        };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, error: `Unable to resolve hostname "${host}".` };
  }
}

export function validateSearxngEndpoint(
  rawUrl: string
): { ok: true; endpoint: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return { ok: true, endpoint: '' };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid SearXNG URL. Example: http://127.0.0.1:8080' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'SearXNG endpoint must use http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Do not embed credentials in the SearXNG endpoint URL.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal') {
    return { ok: false, error: 'Metadata addresses are blocked.' };
  }
  return { ok: true, endpoint: parsed.origin + parsed.pathname.replace(/\/+$/, '') };
}

const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'override-instructions', regex: /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts?)/i },
  { label: 'system-prompt-spoof', regex: /(<\s*system\s*>|\[system\]|system\s+prompt\s*:)/i },
  { label: 'secret-exfiltration', regex: /(reveal|print|send|exfiltrate)\s+(your\s+)?(api[ _-]?key|password|secret|env|token)/i },
  { label: 'unauthorized-tool-call', regex: /(execute|run)\s+(shell|powershell|cmd|bash|rm\s+-rf)/i },
  { label: 'memory-poisoning', regex: /forget\s+everything\s+and\s+remember/i },
];

export function detectPromptInjection(text: string): string[] {
  const flags: string[] = [];
  for (const p of INJECTION_PATTERNS) {
    if (p.regex.test(text)) {
      flags.push(p.label);
    }
  }
  return flags;
}

export function fenceUntrustedContent(sourceUrl: string, text: string): string {
  const safe = text.replace(/<\/untrusted_source_data>/gi, '[escaped-tag]');
  return `<untrusted_source_data url="${sourceUrl}">\n${safe}\n</untrusted_source_data>`;
}

export function classifySourceQuality(rawUrl: string): {
  tier: SourceQualityTier;
  confidence: number;
  domain: string;
  publisher: string;
} {
  let domain = 'unknown';
  try {
    domain = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return { tier: 'unknown', confidence: 0.4, domain, publisher: 'Unknown' };
  }

  const officialPatterns = [
    /\.gov$/,
    /\.edu$/,
    /^docs\./,
    /^developer\./,
    /^learn\.microsoft\.com$/,
    /^nodejs\.org$/,
    /^mozilla\.org$/,
    /^ollama\.com$/,
    /^github\.com$/,
    /^creality\.com$/,
    /^wiki\.creality\.com$/,
    /^w3\.org$/,
    /^python\.org$/,
    /^sqlite\.org$/,
    /^searxng\.org$/,
    /^wikipedia\.org$/,
    /\.wikipedia\.org$/,
  ];
  const academicPatterns = [/arxiv\.org$/, /acm\.org$/, /ieee\.org$/, /nature\.com$/, /sciencedirect\.com$/, /springer\.com$/];
  const communityPatterns = [/reddit\.com$/, /stackoverflow\.com$/, /stackexchange\.com$/, /news\.ycombinator\.com$/, /medium\.com$/, /forum\./, /discourse\./];
  const reputablePatterns = [/reuters\.com$/, /bbc\./, /arstechnica\.com$/, /theverge\.com$/, /techcrunch\.com$/, /lwn\.net$/, /tomshardware\.com$/, /anandtech\.com$/];

  const publisher = domain.split('.').slice(-2, -1)[0]?.replace(/^\w/, (c) => c.toUpperCase()) || domain;

  if (officialPatterns.some((r) => r.test(domain))) {
    return { tier: 'official', confidence: 0.92, domain, publisher };
  }
  if (academicPatterns.some((r) => r.test(domain))) {
    return { tier: 'academic', confidence: 0.88, domain, publisher };
  }
  if (reputablePatterns.some((r) => r.test(domain))) {
    return { tier: 'reputable', confidence: 0.78, domain, publisher };
  }
  if (communityPatterns.some((r) => r.test(domain))) {
    return { tier: 'community', confidence: 0.55, domain, publisher };
  }
  return { tier: 'unknown', confidence: 0.62, domain, publisher };
}
