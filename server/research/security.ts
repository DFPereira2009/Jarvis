import dns from 'node:dns/promises';
import net from 'node:net';
import type { SourceQualityTier } from '../../src/shared/types';

export interface UrlValidationOptions {
  allowLoopbackForTests?: boolean;
}

export interface ResolvedPublicAddress {
  address: string;
  family: 4 | 6;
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
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // "this network", RFC1918, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // Carrier-grade NAT (RFC 6598)
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments (192.0.0.0/24)
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1 (192.0.2.0/24)
  if (a === 192 && b === 88 && c === 99) return true; // Deprecated 6to4 relay (192.88.99.0/24)
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking (198.18.0.0/15)
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2 (198.51.100.0/24)
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3 (203.0.113.0/24)
  if (a >= 224) return true; // Multicast, reserved, broadcast (224.0.0.0/4, 240.0.0.0/4, 255.255.255.255)
  return false;
}

function expandIPv6ToGroups(ip: string): number[] | null {
  const withoutZone = ip.split('%')[0];
  let normalized = withoutZone;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1 or 64:ff9b::169.254.169.254)
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const v4Part = normalized.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const [a, b, c, d] = v4Part.split('.').map(Number);
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = normalized.split('::');
  if (sides.length > 2) return null;

  const parseSide = (s: string): number[] | null => {
    if (!s) return [];
    const parts = s.split(':');
    const out: number[] = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/i.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };

  if (sides.length === 1) {
    const groups = parseSide(sides[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(sides[0]);
  const right = parseSide(sides[1]);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function groupsToIPv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (net.isIPv4(clean)) return isPrivateOrReservedIPv4(clean);
  if (net.isIPv6(clean)) {
    const groups = expandIPv6ToGroups(clean);
    if (!groups) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

    // Unspecified (::) and loopback (::1)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) {
      return true;
    }
    // Deprecated IPv4-compatible IPv6 (::/96)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return true;
    }
    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
      return isPrivateOrReservedIPv4(groupsToIPv4(g6, g7));
    }
    // NAT64 well-known & local-use (64:ff9b::/96 and 64:ff9b:1::/48)
    if (g0 === 0x0064 && g1 === 0xff9b) {
      if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
        return isPrivateOrReservedIPv4(groupsToIPv4(g6, g7));
      }
      if (g2 === 1) return true;
    }
    // Discard-only prefix (100::/64)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
    // Teredo (2001::/32)
    if (g0 === 0x2001 && g1 === 0x0000) return true;
    // Documentation (2001:db8::/32)
    if (g0 === 0x2001 && g1 === 0x0db8) return true;
    // 6to4 (2002::/16) — embeds IPv4 in g1:g2; block conservatively if embedded v4 is reserved or all 6to4
    if (g0 === 0x2002) {
      return isPrivateOrReservedIPv4(groupsToIPv4(g1, g2)) || true;
    }
    // Unique local addresses (fc00::/7)
    if ((g0 & 0xfe00) === 0xfc00) return true;
    // Link-local unicast (fe80::/10)
    if ((g0 & 0xffc0) === 0xfe80) return true;
    // Deprecated site-local (fec0::/10)
    if ((g0 & 0xffc0) === 0xfec0) return true;
    // Multicast (ff00::/8)
    if ((g0 & 0xff00) === 0xff00) return true;

    return false;
  }
  return true;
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
 * Resolves a hostname once, validates every returned IP against private/reserved/metadata
 * ranges, and returns the pinned addresses so outbound requests cannot suffer DNS rebinding.
 */
export async function resolveAndValidatePublicHost(
  url: URL,
  options: UrlValidationOptions = {}
): Promise<{ ok: true; addresses: ResolvedPublicAddress[] } | { ok: false; error: string }> {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (options.allowLoopbackForTests && (host === '127.0.0.1' || host === 'localhost')) {
    return { ok: true, addresses: [{ address: '127.0.0.1', family: 4 }] };
  }
  if (net.isIPv4(host)) {
    return isPrivateOrReservedIp(host)
      ? { ok: false, error: 'Private and reserved IP addresses are blocked.' }
      : { ok: true, addresses: [{ address: host, family: 4 }] };
  }
  if (net.isIPv6(host)) {
    return isPrivateOrReservedIp(host)
      ? { ok: false, error: 'Private and reserved IP addresses are blocked.' }
      : { ok: true, addresses: [{ address: host, family: 6 }] };
  }
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (records.length === 0) {
      return { ok: false, error: 'Hostname did not resolve to any IP address.' };
    }
    const validated: ResolvedPublicAddress[] = [];
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return {
          ok: false,
          error: `Blocked hostname "${host}" because it resolved to a private or reserved address.`,
        };
      }
      validated.push({
        address: rec.address,
        family: rec.family === 6 ? 6 : 4,
      });
    }
    return { ok: true, addresses: validated };
  } catch {
    return { ok: false, error: `Unable to resolve hostname "${host}".` };
  }
}

/**
 * Backward-compatible wrapper around resolveAndValidatePublicHost.
 */
export async function verifyHostnameResolvesPublic(
  url: URL,
  options: UrlValidationOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await resolveAndValidatePublicHost(url, options);
  return res.ok ? { ok: true } : res;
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
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host === '0.0.0.0'
  ) {
    return { ok: false, error: 'Metadata addresses are blocked.' };
  }
  // Allow loopback/private SearXNG instances (self-hosted), but reject link-local metadata
  // including IPv4-mapped (::ffff:169.254.*), IPv4-compatible (::169.254.*), NAT64 (64:ff9b::169.254.*),
  // unspecified (::), and IPv6 link-local (fe80::/10).
  if (net.isIPv4(host)) {
    if (host.startsWith('169.254.') || host.startsWith('0.')) {
      return { ok: false, error: 'Link-local metadata addresses are blocked.' };
    }
  } else if (net.isIPv6(host)) {
    const groups = expandIPv6ToGroups(host);
    if (!groups) {
      return { ok: false, error: 'Invalid IPv6 address in SearXNG endpoint.' };
    }
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
    // Unspecified (::)
    if (groups.every((g) => g === 0)) {
      return { ok: false, error: 'Unspecified addresses are blocked.' };
    }
    // IPv6 link-local (fe80::/10)
    if ((g0 & 0xffc0) === 0xfe80) {
      return { ok: false, error: 'Link-local metadata addresses are blocked.' };
    }
    // Embedded IPv4 in ::/96 (except ::1 loopback), ::ffff:0:0/96, or NAT64 64:ff9b::/96
    const isLoopback = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1;
    const isV4Compat = !isLoopback && g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
    const isV4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
    const isNat64 = g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
    if (isV4Compat || isV4Mapped || isNat64) {
      const embeddedV4 = groupsToIPv4(g6, g7);
      if (embeddedV4.startsWith('169.254.') || embeddedV4.startsWith('0.')) {
        return { ok: false, error: 'Wrapped link-local metadata addresses are blocked.' };
      }
    }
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

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\r\n\t]/g, ' ');
}

export function fenceUntrustedContent(sourceUrl: string, text: string): string {
  const safeUrl = escapeXmlAttribute(String(sourceUrl ?? '').slice(0, 2000));
  const safeText = String(text ?? '')
    .replace(/<\s*\/?\s*untrusted_source_data\b[^>]*>/gi, '[escaped-boundary-tag]')
    .replace(/<\s*\/?\s*system\b[^>]*>/gi, '[escaped-system-tag]');
  return `<untrusted_source_data url="${safeUrl}">\n${safeText}\n</untrusted_source_data>`;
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

  // Only explicitly verified official domains and .gov/.edu TLDs receive "official".
  // Blanket ^docs. / ^developer. prefixes and user-editable platforms (github.com, wikipedia.org)
  // are NOT treated as official to avoid spoofing or arbitrary user-generated trust elevation.
  const officialPatterns = [
    /\.gov$/,
    /\.edu$/,
    /^learn\.microsoft\.com$/,
    /^docs\.python\.org$/,
    /^developer\.mozilla\.org$/,
    /^nodejs\.org$/,
    /^mozilla\.org$/,
    /^ollama\.com$/,
    /^creality\.com$/,
    /^wiki\.creality\.com$/,
    /^w3\.org$/,
    /^python\.org$/,
    /^sqlite\.org$/,
    /^searxng\.org$/,
  ];
  const academicPatterns = [/arxiv\.org$/, /acm\.org$/, /ieee\.org$/, /nature\.com$/, /sciencedirect\.com$/, /springer\.com$/];
  const communityPatterns = [/reddit\.com$/, /stackoverflow\.com$/, /stackexchange\.com$/, /news\.ycombinator\.com$/, /medium\.com$/, /forum\./, /discourse\./];
  const reputablePatterns = [
    /^github\.com$/,
    /^wikipedia\.org$/,
    /\.wikipedia\.org$/,
    /reuters\.com$/,
    /bbc\./,
    /arstechnica\.com$/,
    /theverge\.com$/,
    /techcrunch\.com$/,
    /lwn\.net$/,
    /tomshardware\.com$/,
    /anandtech\.com$/,
  ];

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
