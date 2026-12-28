const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const BROWSER_PARTITION = 'persist:jarvis-browser';
const DEFAULT_HOME_URL = 'https://duckduckgo.com';
const DEFAULT_SEARCH_ENGINE_ID = 'duckduckgo';
const DEFAULT_SEARCH_ENGINE_URL = 'https://duckduckgo.com/?q={query}';
const BUILT_IN_SEARCH_ENGINES = Object.freeze([
  Object.freeze({
    id: 'duckduckgo',
    name: 'DuckDuckGo',
    urlTemplate: 'https://duckduckgo.com/?q={query}',
    isBuiltIn: true,
  }),
  Object.freeze({
    id: 'google',
    name: 'Google',
    urlTemplate: 'https://www.google.com/search?q={query}',
    isBuiltIn: true,
  }),
  Object.freeze({
    id: 'bing',
    name: 'Bing',
    urlTemplate: 'https://www.bing.com/search?q={query}',
    isBuiltIn: true,
  }),
  Object.freeze({
    id: 'brave',
    name: 'Brave Search',
    urlTemplate: 'https://search.brave.com/search?q={query}',
    isBuiltIn: true,
  }),
  Object.freeze({
    id: 'startpage',
    name: 'Startpage',
    urlTemplate: 'https://www.startpage.com/sp/search?query={query}',
    isBuiltIn: true,
  }),
]);
const BUILT_IN_SEARCH_ENGINE_MAP = new Map(BUILT_IN_SEARCH_ENGINES.map((engine) => [engine.id, engine]));
const MAX_TABS = 16;
const MAX_HISTORY_ITEMS = 200;
const MAX_SEARCH_HISTORY_ITEMS = 300;
const MAX_SEARCH_QUERY_LENGTH = 500;
const MAX_SEARCH_ENGINE_NAME_LENGTH = 60;
const MAX_SEARCH_TEMPLATE_LENGTH = 500;
const MAX_CUSTOM_SEARCH_ENGINES = 50;
const DUPLICATE_SEARCH_WINDOW_MS = 2000;
const MAX_DOWNLOAD_ITEMS = 100;
const MAX_BOOKMARKS = 200;
const MAX_EXTRACTED_TEXT_CHARS = 12_000;
const QUERY_SENTINEL = 'JARVISQUERYTOKEN';

const ALLOWED_SCHEMES = new Set(['http:', 'https:']);
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.aws.internal',
  'metadata',
  'ip6-localhost',
  'ip6-loopback',
]);

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 192 && b === 0 && parts[2] === 2) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && parts[2] === 100) return true;
  if (a === 203 && b === 0 && parts[2] === 113) return true;
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function isPrivateIpv6(rawIp) {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
    const hexParts = mapped.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateIpv4(ipv4);
      }
    }
    return true;
  }
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // Unique local fc00::/7
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // Link-local fe80::/10
  if (ip.startsWith('ff')) return true; // Multicast
  if (ip.startsWith('64:ff9b:')) return true; // NAT64
  if (ip.startsWith('2002:')) return true; // 6to4
  if (ip.startsWith('2001:db8:') || ip.startsWith('2001:0db8:')) return true; // Documentation
  return false;
}

function isBlockedBrowserHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  const ipVersion = net.isIP(host);
  if (ipVersion === 4) return isPrivateIpv4(host);
  if (ipVersion === 6) return isPrivateIpv6(host);
  // Reject bare integer / hex / octal IPv4 obfuscations (e.g., 2130706433, 0x7f000001)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  // Require a dot for public web hostnames
  if (!host.includes('.')) return true;
  return false;
}

function validateBrowserNavigationUrl(rawUrl, options = {}) {
  const allowBlank = options.allowBlank !== false;
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'URL must be a string.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return allowBlank
      ? { ok: true, url: 'about:blank', isBlank: true }
      : { ok: false, error: 'URL cannot be empty.' };
  }
  if (allowBlank && trimmed === 'about:blank') {
    return { ok: true, url: 'about:blank', isBlank: true };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }
  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    return {
      ok: false,
      error: `Blocked protocol "${parsed.protocol}". Only http:// and https:// URLs are allowed in Jarvis Browser.`,
    };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs containing embedded credentials are blocked.' };
  }
  if (isBlockedBrowserHostname(parsed.hostname)) {
    return {
      ok: false,
      error: `Blocked navigation to local or private network address "${parsed.hostname}".`,
    };
  }
  return { ok: true, url: parsed.href, isBlank: false };
}

function sanitizeControlChars(raw, maxLength) {
  return String(raw || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

function sanitizeSearchQuery(rawQuery) {
  return sanitizeControlChars(rawQuery, MAX_SEARCH_QUERY_LENGTH);
}

function sanitizeSearchEngineName(rawName) {
  return sanitizeControlChars(rawName, MAX_SEARCH_ENGINE_NAME_LENGTH);
}

function encodeSearchQuery(rawQuery) {
  const clean = sanitizeSearchQuery(rawQuery);
  return encodeURIComponent(clean).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function validateSearchUrlTemplate(rawTemplate) {
  if (typeof rawTemplate !== 'string') {
    return { ok: false, error: 'Search URL template must be a string.' };
  }
  if (/[\u0000-\u001F\u007F]/.test(rawTemplate)) {
    return { ok: false, error: 'Search URL template must not contain control characters.' };
  }
  const trimmed = rawTemplate.trim();
  if (!trimmed) {
    return { ok: false, error: 'Search URL template cannot be empty.' };
  }
  if (trimmed.length > MAX_SEARCH_TEMPLATE_LENGTH) {
    return { ok: false, error: `Search URL template must be ${MAX_SEARCH_TEMPLATE_LENGTH} characters or fewer.` };
  }
  if (!trimmed.includes('{query}')) {
    return { ok: false, error: 'Search URL template must include the {query} placeholder.' };
  }

  // Reject placeholders placed in the protocol, credentials, hostname, or port before URL parsing
  const schemeSep = trimmed.indexOf('://');
  if (schemeSep === -1) {
    const schemeOnly = trimmed.slice(0, trimmed.indexOf(':') + 1);
    if (schemeOnly && !/^https?:$/i.test(schemeOnly)) {
      return {
        ok: false,
        error: `Blocked protocol "${schemeOnly}". Only http:// and https:// search URL templates are allowed.`,
      };
    }
    return { ok: false, error: 'Search URL template must start with http:// or https://.' };
  }

  const rawScheme = trimmed.slice(0, schemeSep + 1).toLowerCase();
  if (rawScheme.includes('{query}')) {
    return { ok: false, error: 'The {query} placeholder is not allowed in the URL protocol.' };
  }
  if (!ALLOWED_SCHEMES.has(rawScheme)) {
    return {
      ok: false,
      error: `Blocked protocol "${rawScheme}". Only http:// and https:// search URL templates are allowed.`,
    };
  }

  const afterScheme = trimmed.slice(schemeSep + 3);
  const authorityEndIdx = afterScheme.search(/[/?#]/);
  const rawAuthority = authorityEndIdx === -1 ? afterScheme : afterScheme.slice(0, authorityEndIdx);
  if (rawAuthority.includes('@')) {
    return { ok: false, error: 'Search URL templates containing embedded credentials are blocked.' };
  }
  if (rawAuthority.includes('{query}')) {
    return { ok: false, error: 'The {query} placeholder is only allowed in the URL path or query string, not the host or port.' };
  }

  const substituted = trimmed.replace(/\{query\}/g, () => QUERY_SENTINEL);
  let parsed;
  try {
    parsed = new URL(substituted);
  } catch {
    return { ok: false, error: 'Invalid search URL template format.' };
  }

  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    return {
      ok: false,
      error: `Blocked protocol "${parsed.protocol}". Only http:// and https:// search URL templates are allowed.`,
    };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Search URL templates containing embedded credentials are blocked.' };
  }
  if (
    parsed.protocol.includes(QUERY_SENTINEL.toLowerCase()) ||
    parsed.hostname.toLowerCase().includes(QUERY_SENTINEL.toLowerCase()) ||
    parsed.port.includes(QUERY_SENTINEL)
  ) {
    return { ok: false, error: 'The {query} placeholder is not allowed in the URL protocol, hostname, or port.' };
  }
  if (parsed.hash.includes(QUERY_SENTINEL)) {
    return { ok: false, error: 'The {query} placeholder is only allowed in the URL path or query string, not the fragment.' };
  }
  if (!parsed.pathname.includes(QUERY_SENTINEL) && !parsed.search.includes(QUERY_SENTINEL)) {
    return { ok: false, error: 'The {query} placeholder must appear in the URL path or query string.' };
  }

  const finalCheck = validateBrowserNavigationUrl(substituted, { allowBlank: false });
  if (!finalCheck.ok) {
    return { ok: false, error: finalCheck.error };
  }
  return { ok: true, urlTemplate: trimmed };
}

function buildSearchUrl(template, rawQuery) {
  const cleanQuery = sanitizeSearchQuery(rawQuery);
  if (!cleanQuery) {
    return { ok: false, error: 'Search query cannot be empty.' };
  }
  const tplCheck = validateSearchUrlTemplate(template);
  if (!tplCheck.ok) {
    return { ok: false, error: tplCheck.error };
  }
  const encoded = encodeSearchQuery(cleanQuery);
  // Use a replacer function so "$&", "$1", "$$" in user queries are never interpreted as patterns
  const target = tplCheck.urlTemplate.replace(/\{query\}/g, () => encoded);
  const urlCheck = validateBrowserNavigationUrl(target, { allowBlank: false });
  if (!urlCheck.ok) {
    return { ok: false, error: urlCheck.error };
  }
  return { ok: true, url: urlCheck.url, query: cleanQuery };
}

function resolveAddressInput(rawInput, searchEngineOrUrl = DEFAULT_SEARCH_ENGINE_URL) {
  const input = String(rawInput || '').trim();
  if (!input) {
    return { ...validateBrowserNavigationUrl('about:blank'), isSearch: false };
  }
  if (input === 'about:blank') {
    return { ok: true, url: 'about:blank', isBlank: true, isSearch: false };
  }

  // Explicit scheme: validate strictly (never silently fall back to search for blocked schemes like file: or javascript:)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input)) {
    return { ...validateBrowserNavigationUrl(input), isSearch: false };
  }

  // Domain-like input without spaces (e.g., "example.com" or "docs.python.org/3/")
  if (!/\s/.test(input) && input.includes('.') && !input.startsWith('.')) {
    const candidate = `https://${input}`;
    const check = validateBrowserNavigationUrl(candidate);
    // Explicitly return validation result (blocks local/private hostnames like 127.0.0.1 or localhost)
    return { ...check, isSearch: false };
  }

  // Otherwise treat as a search query
  const engineObj =
    searchEngineOrUrl && typeof searchEngineOrUrl === 'object'
      ? searchEngineOrUrl
      : null;
  const candidateTemplate = engineObj ? engineObj.urlTemplate : searchEngineOrUrl;
  const tplCheck = validateSearchUrlTemplate(candidateTemplate);
  const template = tplCheck.ok ? tplCheck.urlTemplate : DEFAULT_SEARCH_ENGINE_URL;
  const usedFallback = !tplCheck.ok;
  const resolvedEngineId = usedFallback
    ? DEFAULT_SEARCH_ENGINE_ID
    : (engineObj?.id || BUILT_IN_SEARCH_ENGINES.find((e) => e.urlTemplate === template)?.id || 'custom');
  const resolvedEngineName = usedFallback
    ? 'DuckDuckGo'
    : (engineObj?.name || BUILT_IN_SEARCH_ENGINES.find((e) => e.urlTemplate === template)?.name || 'Custom Search');

  const built = buildSearchUrl(template, input);
  if (!built.ok) return { ...built, isSearch: true };
  return {
    ok: true,
    url: built.url,
    isBlank: false,
    isSearch: true,
    query: built.query,
    engineId: resolvedEngineId,
    engineName: resolvedEngineName,
  };
}

function sanitizeDownloadFilename(rawName) {
  const base = path.basename(String(rawName || 'download.bin').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\u0000-\u001F\u007F<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 140);
  return cleaned || 'download.bin';
}

const ISOLATED_EXTRACTION_WORLD_ID = 9417;
const MIN_EXTRACTED_TEXT_CHARS = 200;
const MAX_ALLOWED_EXTRACTED_TEXT_CHARS = 48_000;

const SENSITIVE_PAGE_TEXT_PATTERNS = [
  { regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, replacement: 'Bearer [REDACTED]' },
  { regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9._-]{8,}\b/g, replacement: '[REDACTED_JWT]' },
  { regex: /\bsk-(?:proj-|or-v1-|ant-)?[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { regex: /\btvly-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { regex: /\bBSA_[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: '[REDACTED_TOKEN]' },
  { regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g, replacement: '[REDACTED_TOKEN]' },
  { regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, replacement: '[REDACTED_TOKEN]' },
  { regex: /\bnvapi-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { regex: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[REDACTED_AWS_KEY]' },
  {
    regex: /([?&](?:api[_-]?key|apikey|token|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|secret|password|passwd|pwd|auth|key|signature|sig)=)[^&#\s"'<>]{4,}/gi,
    replacement: '$1[REDACTED]',
  },
  {
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
];

function redactSensitiveText(text) {
  let result = String(text || '');
  let redactedCount = 0;
  for (const { regex, replacement } of SENSITIVE_PAGE_TEXT_PATTERNS) {
    regex.lastIndex = 0;
    result = result.replace(regex, (_match, group1) => {
      redactedCount += 1;
      if (replacement.includes('$1')) {
        return `${group1 || ''}[REDACTED]`;
      }
      return replacement;
    });
  }
  return { text: result, redactedCount };
}

function normalizeExtractScope(scope) {
  if (scope === 'selection' || scope === 'metadata') return scope;
  return 'page';
}

function clampExtractMaxChars(rawMax) {
  const num = Number(rawMax);
  if (!Number.isFinite(num) || num <= 0) return MAX_EXTRACTED_TEXT_CHARS;
  return Math.max(MIN_EXTRACTED_TEXT_CHARS, Math.min(MAX_ALLOWED_EXTRACTED_TEXT_CHARS, Math.floor(num)));
}

function buildReadOnlyExtractionScript(scope, maxChars) {
  const safeScope = normalizeExtractScope(scope);
  const safeLimit = clampExtractMaxChars(maxChars);
  if (safeScope === 'selection') {
    return `(() => {
      const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
      let text = '';
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
        const anchorEl = sel.anchorNode && sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode && sel.anchorNode.parentElement;
        const focusEl = sel.focusNode && sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode && sel.focusNode.parentElement;
        const isPrivateNode = (el) => {
          if (!el || typeof el.closest !== 'function') return false;
          return Boolean(el.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"],[type="password"],[autocomplete^="cc-"],[autocomplete="one-time-code"],script,style,noscript,template'));
        };
        if (!isPrivateNode(anchorEl) && !isPrivateNode(focusEl)) {
          text = String(sel.toString() || '');
        }
      }
      const trimmed = text.trim();
      return {
        title: String(document.title || ''),
        text: trimmed.slice(0, ${safeLimit + 200}),
        selectionEmpty: trimmed.length === 0,
        originalChars: trimmed.length
      };
    })()`;
  }
  return `(() => {
    const EXCLUDED_TAGS = new Set([
      'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON', 'SCRIPT', 'STYLE',
      'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD'
    ]);
    const BLOCK_TAGS = new Set([
      'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT',
      'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3',
      'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE',
      'SECTION', 'TABLE', 'TD', 'TH', 'TR', 'UL'
    ]);
    const isHiddenElement = (el) => {
      if (!el || el.nodeType !== 1) return false;
      if (EXCLUDED_TAGS.has(el.tagName)) return true;
      if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
      const ce = el.getAttribute('contenteditable');
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
      const typeAttr = (el.getAttribute('type') || '').toLowerCase();
      if (typeAttr === 'password' || typeAttr === 'hidden') return true;
      const acAttr = (el.getAttribute('autocomplete') || '').toLowerCase();
      if (acAttr.startsWith('cc-') || acAttr === 'current-password' || acAttr === 'new-password' || acAttr === 'one-time-code') return true;
      try {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
      } catch (_e) {}
      return false;
    };
    const parts = [];
    let totalLen = 0;
    const hardScanLimit = ${safeLimit + 4000};
    const walk = (node) => {
      if (!node || totalLen >= hardScanLimit) return;
      if (node.nodeType === 3) {
        const value = String(node.nodeValue || '').replace(/\\s+/g, ' ').trim();
        if (value) {
          parts.push(value);
          totalLen += value.length + 1;
        }
        return;
      }
      if (node.nodeType !== 1) return;
      if (isHiddenElement(node)) return;
      const isBlock = BLOCK_TAGS.has(node.tagName);
      if (isBlock && parts.length > 0 && parts[parts.length - 1] !== '\\n') {
        parts.push('\\n');
      }
      const children = node.childNodes;
      for (let i = 0; i < children.length; i += 1) {
        walk(children[i]);
        if (totalLen >= hardScanLimit) break;
      }
      if (isBlock && parts.length > 0 && parts[parts.length - 1] !== '\\n') {
        parts.push('\\n');
      }
    };
    const root = document.body || document.documentElement;
    if (root) walk(root);
    const joined = parts
      .join(' ')
      .replace(/[ \\t]*\\n[ \\t]*/g, '\\n')
      .replace(/\\n{3,}/g, '\\n\\n')
      .trim();
    return {
      title: String(document.title || ''),
      text: joined.slice(0, ${safeLimit + 200}),
      originalChars: joined.length
    };
  })()`;
}

function sanitizePageContent(raw, options = {}) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Page did not return readable content.' };
  }
  const scope = normalizeExtractScope(options.scope ?? raw.scope);
  const maxChars = clampExtractMaxChars(options.maxChars);
  const verifiedUrl = options.verifiedUrl || raw.url || '';
  const urlCheck = validateBrowserNavigationUrl(String(verifiedUrl), { allowBlank: false });
  if (!urlCheck.ok) {
    return { ok: false, error: urlCheck.error || 'Cannot extract content from non-public URL.' };
  }
  const urlRedacted = redactSensitiveText(urlCheck.url);
  const title = String(raw.title || urlCheck.url).replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 240);
  const capturedAt = typeof options.capturedAt === 'string' ? options.capturedAt : new Date().toISOString();
  const tabId = typeof options.tabId === 'string' ? options.tabId : undefined;
  const navigationRevision =
    typeof options.navigationRevision === 'number' && Number.isFinite(options.navigationRevision)
      ? Math.max(0, Math.floor(options.navigationRevision))
      : undefined;

  if (scope === 'metadata') {
    return {
      ok: true,
      url: urlRedacted.text,
      title,
      text: '',
      textLength: 0,
      originalChars: 0,
      truncated: false,
      scope: 'metadata',
      tabId,
      capturedAt,
      navigationRevision,
      redactedCount: urlRedacted.redactedCount,
    };
  }

  const normalizedText = String(raw.text || '')
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  const textRedacted = redactSensitiveText(normalizedText);
  const originalChars = Math.max(
    textRedacted.text.length,
    Number.isFinite(Number(raw.originalChars)) ? Math.floor(Number(raw.originalChars)) : textRedacted.text.length
  );
  const truncated = originalChars > maxChars || textRedacted.text.length > maxChars;
  const text = truncated ? textRedacted.text.slice(0, maxChars) : textRedacted.text;
  const selectionEmpty =
    scope === 'selection' ? Boolean(raw.selectionEmpty || text.length === 0) : undefined;

  return {
    ok: true,
    url: urlRedacted.text,
    title,
    text,
    textLength: text.length,
    originalChars,
    truncated,
    scope,
    tabId,
    capturedAt,
    navigationRevision,
    ...(scope === 'selection' ? { selectionEmpty } : {}),
    redactedCount: urlRedacted.redactedCount + textRedacted.redactedCount,
  };
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

class JarvisBrowserManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.electron = options.electron || null;
    this.getMainWindow = options.getMainWindow || (() => null);
    this.getDownloadsDir = options.getDownloadsDir || (() => process.cwd());
    this.dataDir = options.dataDir || process.cwd();
    this.stateFilePath = path.join(this.dataDir, 'browser-state.json');

    this.visible = false;
    this.bounds = { x: 0, y: 0, width: 0, height: 0 };
    this.sessionConfigured = false;
    this.views = new Map(); // tabId -> WebContentsView
    this.tabMeta = new Map(); // tabId -> tab state
    this.tabOrder = [];
    this.activeTabId = null;

    this.homeUrl = DEFAULT_HOME_URL;
    this.defaultSearchEngineId = DEFAULT_SEARCH_ENGINE_ID;
    this.searchEngineUrl = DEFAULT_SEARCH_ENGINE_URL;
    this.customSearchEngines = [];
    this.persistSession = true;
    this.bookmarks = [];
    this.history = [];
    this.searchHistory = [];
    this.downloads = [];
    this.restoredTabs = [];

    this.loadPersistedState();
  }

  isSupported() {
    return Boolean(this.electron && typeof this.electron.WebContentsView === 'function' && this.electron.session);
  }

  getSearchEngines() {
    return [
      ...BUILT_IN_SEARCH_ENGINES.map((engine) => ({ ...engine })),
      ...this.customSearchEngines.map((engine) => ({ ...engine })),
    ];
  }

  getSearchEngineById(engineId) {
    if (typeof engineId !== 'string' || !engineId.trim()) return null;
    const id = engineId.trim();
    const builtIn = BUILT_IN_SEARCH_ENGINE_MAP.get(id);
    if (builtIn) return { ...builtIn };
    const custom = this.customSearchEngines.find((engine) => engine.id === id);
    return custom ? { ...custom } : null;
  }

  getActiveSearchEngine(engineIdOverride) {
    if (engineIdOverride) {
      const overridden = this.getSearchEngineById(engineIdOverride);
      if (overridden) return overridden;
    }
    const activeDefault = this.getSearchEngineById(this.defaultSearchEngineId);
    if (activeDefault) return activeDefault;
    return { ...BUILT_IN_SEARCH_ENGINE_MAP.get(DEFAULT_SEARCH_ENGINE_ID) };
  }

  loadPersistedState() {
    const saved = readJsonSafe(this.stateFilePath, null);
    if (!saved || typeof saved !== 'object') return;
    if (typeof saved.homeUrl === 'string') {
      const check = validateBrowserNavigationUrl(saved.homeUrl, { allowBlank: false });
      if (check.ok) this.homeUrl = check.url;
    }

    // Load & strictly re-validate custom search engines (built-ins are always derived from constants)
    if (Array.isArray(saved.customSearchEngines)) {
      const seenIds = new Set(BUILT_IN_SEARCH_ENGINE_MAP.keys());
      const validCustom = [];
      for (const rawEngine of saved.customSearchEngines) {
        if (validCustom.length >= MAX_CUSTOM_SEARCH_ENGINES) break;
        if (!rawEngine || typeof rawEngine !== 'object') continue;
        const id = typeof rawEngine.id === 'string' ? rawEngine.id.trim() : '';
        if (!id || seenIds.has(id) || id.length > 80 || /[\u0000-\u001F\u007F]/.test(id)) continue;
        const name = sanitizeSearchEngineName(rawEngine.name);
        if (!name) continue;
        const tplCheck = validateSearchUrlTemplate(rawEngine.urlTemplate);
        if (!tplCheck.ok) continue;
        seenIds.add(id);
        validCustom.push({
          id,
          name,
          urlTemplate: tplCheck.urlTemplate,
          isBuiltIn: false,
          createdAt: typeof rawEngine.createdAt === 'string' ? rawEngine.createdAt : new Date().toISOString(),
          updatedAt: typeof rawEngine.updatedAt === 'string' ? rawEngine.updatedAt : new Date().toISOString(),
        });
      }
      this.customSearchEngines = validCustom;
    }

    // Resolve defaultSearchEngineId with backward-compatible migration from legacy searchEngineUrl
    if (typeof saved.defaultSearchEngineId === 'string' && this.getSearchEngineById(saved.defaultSearchEngineId)) {
      const engine = this.getSearchEngineById(saved.defaultSearchEngineId);
      this.defaultSearchEngineId = engine.id;
      this.searchEngineUrl = engine.urlTemplate;
    } else if (typeof saved.searchEngineUrl === 'string' && saved.searchEngineUrl.trim()) {
      const legacyUrl = saved.searchEngineUrl.trim();
      const matchedBuiltIn = BUILT_IN_SEARCH_ENGINES.find((e) => e.urlTemplate === legacyUrl);
      const matchedCustom = this.customSearchEngines.find((e) => e.urlTemplate === legacyUrl);
      if (matchedBuiltIn) {
        this.defaultSearchEngineId = matchedBuiltIn.id;
        this.searchEngineUrl = matchedBuiltIn.urlTemplate;
      } else if (matchedCustom) {
        this.defaultSearchEngineId = matchedCustom.id;
        this.searchEngineUrl = matchedCustom.urlTemplate;
      } else {
        const tplCheck = validateSearchUrlTemplate(legacyUrl);
        if (tplCheck.ok && this.customSearchEngines.length < MAX_CUSTOM_SEARCH_ENGINES) {
          let hostLabel = 'Custom Search';
          try {
            hostLabel = new URL(tplCheck.urlTemplate.replace(/\{query\}/g, () => QUERY_SENTINEL)).hostname.replace(/^www\./i, '');
          } catch {
            // keep default label
          }
          const migratedId = this.customSearchEngines.some((e) => e.id === 'custom-migrated')
            ? `custom-${crypto.randomUUID().slice(0, 8)}`
            : 'custom-migrated';
          const now = new Date().toISOString();
          const migratedEngine = {
            id: migratedId,
            name: sanitizeSearchEngineName(`Custom (${hostLabel})`) || 'Custom Search',
            urlTemplate: tplCheck.urlTemplate,
            isBuiltIn: false,
            createdAt: now,
            updatedAt: now,
          };
          this.customSearchEngines.push(migratedEngine);
          this.defaultSearchEngineId = migratedEngine.id;
          this.searchEngineUrl = migratedEngine.urlTemplate;
        } else {
          this.defaultSearchEngineId = DEFAULT_SEARCH_ENGINE_ID;
          this.searchEngineUrl = DEFAULT_SEARCH_ENGINE_URL;
        }
      }
    } else {
      this.defaultSearchEngineId = DEFAULT_SEARCH_ENGINE_ID;
      this.searchEngineUrl = DEFAULT_SEARCH_ENGINE_URL;
    }

    if (typeof saved.persistSession === 'boolean') {
      this.persistSession = saved.persistSession;
    }
    if (Array.isArray(saved.bookmarks)) {
      this.bookmarks = saved.bookmarks
        .filter((b) => b && typeof b.url === 'string' && validateBrowserNavigationUrl(b.url, { allowBlank: false }).ok)
        .slice(0, MAX_BOOKMARKS)
        .map((b) => ({
          id: String(b.id || `bm-${crypto.randomUUID().slice(0, 8)}`),
          url: String(b.url),
          title: String(b.title || b.url).slice(0, 200),
          createdAt: String(b.createdAt || new Date().toISOString()),
        }));
    }
    if (Array.isArray(saved.history)) {
      this.history = saved.history
        .filter((h) => h && typeof h.url === 'string' && validateBrowserNavigationUrl(h.url, { allowBlank: false }).ok)
        .slice(0, MAX_HISTORY_ITEMS)
        .map((h) => ({
          id: String(h.id || `hi-${crypto.randomUUID().slice(0, 8)}`),
          url: String(h.url),
          title: String(h.title || h.url).slice(0, 200),
          visitedAt: String(h.visitedAt || new Date().toISOString()),
        }));
    }
    if (Array.isArray(saved.searchHistory)) {
      this.searchHistory = saved.searchHistory
        .filter((s) => {
          if (!s || typeof s !== 'object') return false;
          if (typeof s.query !== 'string' || !sanitizeSearchQuery(s.query)) return false;
          if (typeof s.url !== 'string' || !validateBrowserNavigationUrl(s.url, { allowBlank: false }).ok) return false;
          return true;
        })
        .slice(0, MAX_SEARCH_HISTORY_ITEMS)
        .map((s) => ({
          id: String(s.id || `sh-${crypto.randomUUID().slice(0, 8)}`),
          query: sanitizeSearchQuery(s.query),
          engineId: sanitizeControlChars(s.engineId || DEFAULT_SEARCH_ENGINE_ID, 80) || DEFAULT_SEARCH_ENGINE_ID,
          engineName: sanitizeSearchEngineName(s.engineName || 'Search') || 'Search',
          url: String(s.url),
          searchedAt: String(s.searchedAt || new Date().toISOString()),
        }));
    }
    if (Array.isArray(saved.downloads)) {
      this.downloads = saved.downloads.slice(0, MAX_DOWNLOAD_ITEMS).map((d) => ({
        id: String(d.id || `dl-${crypto.randomUUID().slice(0, 8)}`),
        url: String(d.url || ''),
        filename: sanitizeDownloadFilename(d.filename || 'download.bin'),
        savePath: typeof d.savePath === 'string' ? d.savePath : null,
        receivedBytes: Number(d.receivedBytes || 0),
        totalBytes: Number(d.totalBytes || 0),
        state: d.state === 'progressing' ? 'interrupted' : String(d.state || 'completed'),
        startedAt: String(d.startedAt || new Date().toISOString()),
        completedAt: d.completedAt ? String(d.completedAt) : null,
        error: d.error ? String(d.error) : null,
      }));
    }
    if (Array.isArray(saved.tabs) && this.persistSession) {
      this.restoredTabs = saved.tabs
        .filter((t) => t && typeof t.url === 'string' && validateBrowserNavigationUrl(t.url, { allowBlank: true }).ok)
        .slice(0, MAX_TABS)
        .map((t) => ({ url: t.url, title: String(t.title || 'New Tab').slice(0, 200) }));
    }
  }

  savePersistedState() {
    try {
      const activeEngine = this.getActiveSearchEngine();
      const payload = {
        homeUrl: this.homeUrl,
        defaultSearchEngineId: activeEngine.id,
        searchEngineUrl: activeEngine.urlTemplate,
        customSearchEngines: this.customSearchEngines.slice(0, MAX_CUSTOM_SEARCH_ENGINES),
        persistSession: this.persistSession,
        bookmarks: this.bookmarks.slice(0, MAX_BOOKMARKS),
        history: this.history.slice(0, MAX_HISTORY_ITEMS),
        searchHistory: this.searchHistory.slice(0, MAX_SEARCH_HISTORY_ITEMS),
        downloads: this.downloads.slice(0, MAX_DOWNLOAD_ITEMS),
        tabs: this.persistSession
          ? this.tabOrder
              .map((id) => this.tabMeta.get(id))
              .filter(Boolean)
              .map((t) => ({ url: t.url, title: t.title }))
          : [],
      };
      writeJsonAtomic(this.stateFilePath, payload);
    } catch {
      // Keep UI responsive even if disk write fails transiently
    }
  }

  getState() {
    const activeEngine = this.getActiveSearchEngine();
    return {
      supported: this.isSupported(),
      partition: BROWSER_PARTITION,
      activeTabId: this.activeTabId,
      tabs: this.tabOrder.map((id) => this.tabMeta.get(id)).filter(Boolean),
      bookmarks: this.bookmarks,
      history: this.history,
      searchHistory: this.searchHistory,
      downloads: this.downloads,
      visible: this.visible,
      homeUrl: this.homeUrl,
      defaultSearchEngineId: activeEngine.id,
      searchEngineUrl: activeEngine.urlTemplate,
      searchEngines: this.getSearchEngines(),
    };
  }

  emitState() {
    const state = this.getState();
    this.emit('state-changed', state);
  }

  configureIsolatedSession() {
    if (this.sessionConfigured || !this.isSupported()) return;
    const browserSession = this.electron.session.fromPartition(BROWSER_PARTITION);
    browserSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      // Deny camera, mic, geolocation, notifications, USB/HID/serial, etc. by default
      callback(false);
    });
    if (typeof browserSession.setPermissionCheckHandler === 'function') {
      browserSession.setPermissionCheckHandler(() => false);
    }
    browserSession.on('will-download', (_event, item) => {
      const downloadUrl = item.getURL();
      const safeName = sanitizeDownloadFilename(item.getFilename());
      const id = `dl-${crypto.randomUUID().slice(0, 8)}`;
      const downloadsDir = this.getDownloadsDir();
      fs.mkdirSync(downloadsDir, { recursive: true });
      let targetPath = path.join(downloadsDir, safeName);
      if (fs.existsSync(targetPath)) {
        const ext = path.extname(safeName);
        const stem = path.basename(safeName, ext);
        targetPath = path.join(downloadsDir, `${stem}-${Date.now().toString(36)}${ext}`);
      }
      if (!validateBrowserNavigationUrl(downloadUrl, { allowBlank: false }).ok && !downloadUrl.startsWith('blob:')) {
        item.cancel();
        this.downloads.unshift({
          id,
          url: downloadUrl,
          filename: safeName,
          savePath: null,
          receivedBytes: 0,
          totalBytes: 0,
          state: 'blocked',
          startedAt: new Date().toISOString(),
          error: 'Download source blocked by security policy.',
        });
        this.downloads = this.downloads.slice(0, MAX_DOWNLOAD_ITEMS);
        this.savePersistedState();
        this.emitState();
        return;
      }

      item.setSavePath(targetPath);
      const record = {
        id,
        url: downloadUrl,
        filename: path.basename(targetPath),
        savePath: targetPath,
        receivedBytes: 0,
        totalBytes: item.getTotalBytes(),
        state: 'progressing',
        startedAt: new Date().toISOString(),
        completedAt: null,
        error: null,
      };
      this.downloads.unshift(record);
      this.downloads = this.downloads.slice(0, MAX_DOWNLOAD_ITEMS);
      this.emitState();

      item.on('updated', (_e, state) => {
        record.receivedBytes = item.getReceivedBytes();
        record.totalBytes = item.getTotalBytes();
        record.state = state === 'interrupted' ? 'interrupted' : 'progressing';
        this.emitState();
      });
      item.once('done', (_e, state) => {
        record.receivedBytes = item.getReceivedBytes();
        record.totalBytes = item.getTotalBytes();
        record.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted';
        record.completedAt = new Date().toISOString();
        this.savePersistedState();
        this.emitState();
      });
    });
    this.sessionConfigured = true;
  }

  ensureInitialTabs() {
    if (this.tabOrder.length > 0) return;
    if (this.restoredTabs.length > 0) {
      for (const tab of this.restoredTabs) {
        this.createTab(tab.url, false);
      }
      this.restoredTabs = [];
      if (this.tabOrder.length > 0) {
        this.selectTab(this.tabOrder[0]);
      }
      return;
    }
    this.createTab(this.homeUrl, true);
  }

  attachActiveView() {
    if (!this.isSupported()) return;
    const win = this.getMainWindow();
    if (!win || win.isDestroyed() || !win.contentView) return;

    // Detach all managed views first to avoid duplicate overlays
    for (const view of this.views.values()) {
      try {
        win.contentView.removeChildView(view);
      } catch {
        // view not currently attached
      }
    }

    if (!this.visible || !this.activeTabId) return;
    const activeView = this.views.get(this.activeTabId);
    if (!activeView) return;
    if (this.bounds.width < 10 || this.bounds.height < 10) return;

    win.contentView.addChildView(activeView);
    activeView.setBounds({
      x: Math.max(0, Math.round(this.bounds.x)),
      y: Math.max(0, Math.round(this.bounds.y)),
      width: Math.max(0, Math.round(this.bounds.width)),
      height: Math.max(0, Math.round(this.bounds.height)),
    });
  }

  setVisible(visible) {
    this.visible = Boolean(visible);
    if (this.visible) {
      this.ensureInitialTabs();
    }
    this.attachActiveView();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  setBounds(bounds) {
    if (!bounds || typeof bounds !== 'object') {
      return { ok: false, error: 'Invalid browser bounds.' };
    }
    this.bounds = {
      x: Math.max(0, Math.round(Number(bounds.x) || 0)),
      y: Math.max(0, Math.round(Number(bounds.y) || 0)),
      width: Math.max(0, Math.round(Number(bounds.width) || 0)),
      height: Math.max(0, Math.round(Number(bounds.height) || 0)),
    };
    this.attachActiveView();
    return { ok: true, state: this.getState() };
  }

  recordHistory(url, title) {
    const check = validateBrowserNavigationUrl(url, { allowBlank: false });
    if (!check.ok) return;
    const cleanTitle = String(title || check.url).trim().slice(0, 200);
    if (this.history[0] && this.history[0].url === check.url) {
      this.history[0].title = cleanTitle || this.history[0].title;
      this.history[0].visitedAt = new Date().toISOString();
    } else {
      this.history.unshift({
        id: `hi-${crypto.randomUUID().slice(0, 8)}`,
        url: check.url,
        title: cleanTitle,
        visitedAt: new Date().toISOString(),
      });
      this.history = this.history.slice(0, MAX_HISTORY_ITEMS);
    }
    this.savePersistedState();
  }

  recordSearchHistory({ query, engineId, engineName, url }) {
    const cleanQuery = sanitizeSearchQuery(query);
    if (!cleanQuery) return null;
    const urlCheck = validateBrowserNavigationUrl(url, { allowBlank: false });
    if (!urlCheck.ok) return null;
    const cleanEngineId = sanitizeControlChars(engineId || DEFAULT_SEARCH_ENGINE_ID, 80) || DEFAULT_SEARCH_ENGINE_ID;
    const cleanEngineName = sanitizeSearchEngineName(engineName || 'Search') || 'Search';
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();

    const head = this.searchHistory[0];
    if (head && head.query === cleanQuery && head.engineId === cleanEngineId) {
      const headMs = Date.parse(head.searchedAt);
      if (Number.isFinite(headMs) && nowMs - headMs <= DUPLICATE_SEARCH_WINDOW_MS) {
        head.searchedAt = nowIso;
        head.url = urlCheck.url;
        head.engineName = cleanEngineName;
        this.savePersistedState();
        return head;
      }
    }

    const entry = {
      id: `sh-${crypto.randomUUID().slice(0, 8)}`,
      query: cleanQuery,
      engineId: cleanEngineId,
      engineName: cleanEngineName,
      url: urlCheck.url,
      searchedAt: nowIso,
    };
    this.searchHistory.unshift(entry);
    this.searchHistory = this.searchHistory.slice(0, MAX_SEARCH_HISTORY_ITEMS);
    this.savePersistedState();
    return entry;
  }

  removeSearchHistoryEntry(entryId) {
    if (typeof entryId !== 'string' || !entryId.trim()) {
      return { ok: false, error: 'Invalid search history entry ID.' };
    }
    const before = this.searchHistory.length;
    this.searchHistory = this.searchHistory.filter((entry) => entry.id !== entryId.trim());
    if (this.searchHistory.length === before) {
      return { ok: false, error: 'Search history entry not found.' };
    }
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  clearSearchHistory() {
    this.searchHistory = [];
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  setDefaultSearchEngine(engineId) {
    const engine = this.getSearchEngineById(engineId);
    if (!engine) {
      return { ok: false, error: 'Search engine not found.' };
    }
    this.defaultSearchEngineId = engine.id;
    this.searchEngineUrl = engine.urlTemplate;
    this.savePersistedState();
    this.emitState();
    return { ok: true, engine, state: this.getState() };
  }

  addCustomSearchEngine(payload = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, error: 'Custom search engine payload must be an object.' };
    }
    if (this.customSearchEngines.length >= MAX_CUSTOM_SEARCH_ENGINES) {
      return { ok: false, error: `Maximum of ${MAX_CUSTOM_SEARCH_ENGINES} custom search engines reached.` };
    }
    const name = sanitizeSearchEngineName(payload.name);
    if (!name) {
      return { ok: false, error: 'Search engine display name is required.' };
    }
    const tplCheck = validateSearchUrlTemplate(payload.urlTemplate);
    if (!tplCheck.ok) {
      return { ok: false, error: tplCheck.error };
    }
    const now = new Date().toISOString();
    const engine = {
      id: `custom-${crypto.randomUUID().slice(0, 8)}`,
      name,
      urlTemplate: tplCheck.urlTemplate,
      isBuiltIn: false,
      createdAt: now,
      updatedAt: now,
    };
    this.customSearchEngines.push(engine);
    this.savePersistedState();
    this.emitState();
    return { ok: true, engine, state: this.getState() };
  }

  updateCustomSearchEngine(engineId, payload = {}) {
    if (typeof engineId !== 'string' || !engineId.trim()) {
      return { ok: false, error: 'Invalid search engine ID.' };
    }
    const id = engineId.trim();
    if (BUILT_IN_SEARCH_ENGINE_MAP.has(id)) {
      return { ok: false, error: 'Built-in search engines cannot be edited.' };
    }
    const idx = this.customSearchEngines.findIndex((e) => e.id === id);
    if (idx === -1) {
      return { ok: false, error: 'Custom search engine not found.' };
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, error: 'Custom search engine payload must be an object.' };
    }
    const nextName = payload.name !== undefined ? sanitizeSearchEngineName(payload.name) : this.customSearchEngines[idx].name;
    if (!nextName) {
      return { ok: false, error: 'Search engine display name is required.' };
    }
    let nextTemplate = this.customSearchEngines[idx].urlTemplate;
    if (payload.urlTemplate !== undefined) {
      const tplCheck = validateSearchUrlTemplate(payload.urlTemplate);
      if (!tplCheck.ok) {
        return { ok: false, error: tplCheck.error };
      }
      nextTemplate = tplCheck.urlTemplate;
    }
    const updated = {
      ...this.customSearchEngines[idx],
      name: nextName,
      urlTemplate: nextTemplate,
      isBuiltIn: false,
      updatedAt: new Date().toISOString(),
    };
    this.customSearchEngines[idx] = updated;
    if (this.defaultSearchEngineId === id) {
      this.searchEngineUrl = updated.urlTemplate;
    }
    this.savePersistedState();
    this.emitState();
    return { ok: true, engine: updated, state: this.getState() };
  }

  deleteCustomSearchEngine(engineId) {
    if (typeof engineId !== 'string' || !engineId.trim()) {
      return { ok: false, error: 'Invalid search engine ID.' };
    }
    const id = engineId.trim();
    if (BUILT_IN_SEARCH_ENGINE_MAP.has(id)) {
      return { ok: false, error: 'Built-in search engines cannot be deleted.' };
    }
    const idx = this.customSearchEngines.findIndex((e) => e.id === id);
    if (idx === -1) {
      return { ok: false, error: 'Custom search engine not found.' };
    }
    this.customSearchEngines.splice(idx, 1);
    if (this.defaultSearchEngineId === id) {
      this.defaultSearchEngineId = DEFAULT_SEARCH_ENGINE_ID;
      this.searchEngineUrl = DEFAULT_SEARCH_ENGINE_URL;
    }
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  restoreDefaultSearchEngines(options = {}) {
    this.defaultSearchEngineId = DEFAULT_SEARCH_ENGINE_ID;
    this.searchEngineUrl = DEFAULT_SEARCH_ENGINE_URL;
    if (options && options.removeCustom === true && options.confirmed === true) {
      this.customSearchEngines = [];
    }
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  createTab(rawUrl = this.homeUrl, activate = true) {
    if (this.tabOrder.length >= MAX_TABS) {
      return { ok: false, error: `Maximum of ${MAX_TABS} open tabs reached.` };
    }
    const target = resolveAddressInput(rawUrl || this.homeUrl, this.getActiveSearchEngine());
    if (!target.ok) {
      return { ok: false, error: target.error };
    }

    const tabId = `tab-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const meta = {
      id: tabId,
      url: target.url,
      title: target.isBlank ? 'New Tab' : target.url,
      loading: !target.isBlank,
      canGoBack: false,
      canGoForward: false,
      favicon: null,
      error: null,
      lastUpdatedAt: nowIso,
      navigationRevision: 0,
      lastNavigatedAt: nowIso,
    };

    this.tabMeta.set(tabId, meta);
    this.tabOrder.push(tabId);

    if (this.isSupported()) {
      this.configureIsolatedSession();
      const view = new this.electron.WebContentsView({
        webPreferences: {
          partition: BROWSER_PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          allowRunningInsecureContent: false,
          experimentalFeatures: false,
        },
      });
      this.views.set(tabId, view);
      this.wireTabEvents(tabId, view);
      if (!target.isBlank) {
        view.webContents.loadURL(target.url).catch((err) => {
          meta.loading = false;
          meta.error = err instanceof Error ? err.message : 'Failed to load page.';
          this.emitState();
        });
      }
    }

    if (activate || !this.activeTabId) {
      this.activeTabId = tabId;
    }
    this.attachActiveView();
    this.savePersistedState();
    this.emitState();
    return { ok: true, tabId, state: this.getState() };
  }

  wireTabEvents(tabId, view) {
    const wc = view.webContents;
    const syncNavFlags = () => {
      const meta = this.tabMeta.get(tabId);
      if (!meta) return;
      meta.canGoBack = wc.canGoBack();
      meta.canGoForward = wc.canGoForward();
      meta.lastUpdatedAt = new Date().toISOString();
    };

    wc.setWindowOpenHandler(({ url }) => {
      const check = validateBrowserNavigationUrl(url, { allowBlank: false });
      if (check.ok && this.tabOrder.length < MAX_TABS) {
        this.createTab(check.url, true);
      }
      return { action: 'deny' };
    });

    wc.on('will-navigate', (event, url) => {
      const check = validateBrowserNavigationUrl(url, { allowBlank: true });
      if (!check.ok) {
        event.preventDefault();
        const meta = this.tabMeta.get(tabId);
        if (meta) {
          meta.error = check.error;
          meta.loading = false;
          this.emitState();
        }
      }
    });

    wc.on('will-redirect', (event, url) => {
      const check = validateBrowserNavigationUrl(url, { allowBlank: true });
      if (!check.ok) {
        event.preventDefault();
        const meta = this.tabMeta.get(tabId);
        if (meta) {
          meta.error = check.error;
          meta.loading = false;
          this.emitState();
        }
      }
    });

    wc.on('did-start-loading', () => {
      const meta = this.tabMeta.get(tabId);
      if (!meta) return;
      meta.loading = true;
      meta.error = null;
      syncNavFlags();
      this.emitState();
    });

    wc.on('did-stop-loading', () => {
      const meta = this.tabMeta.get(tabId);
      if (!meta) return;
      meta.loading = false;
      meta.url = wc.getURL() || meta.url;
      meta.title = wc.getTitle() || meta.title;
      syncNavFlags();
      this.recordHistory(meta.url, meta.title);
      this.emitState();
    });

    // Never auto-extract on navigation — only bump revision metadata so chat UI can mark context stale.
    wc.on('did-finish-load', () => {
      const meta = this.tabMeta.get(tabId);
      if (!meta) return;
      const nowIso = new Date().toISOString();
      meta.loading = false;
      meta.url = wc.getURL() || meta.url;
      meta.title = wc.getTitle() || meta.title;
      meta.navigationRevision = (meta.navigationRevision || 0) + 1;
      meta.lastNavigatedAt = nowIso;
      syncNavFlags();
      this.emitState();
    });

    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame === false) return;
      const meta = this.tabMeta.get(tabId);
      if (!meta) return;
      const nowIso = new Date().toISOString();
      if (typeof url === 'string' && url.trim()) {
        meta.url = url;
      } else {
        meta.url = wc.getURL() || meta.url;
      }
      meta.title = wc.getTitle() || meta.title;
      meta.navigationRevision = (meta.navigationRevision || 0) + 1;
      meta.lastNavigatedAt = nowIso;
      syncNavFlags();
      this.emitState();
    });

    wc.on('page-title-updated', (_e, title) => {
      const meta = this.tabMeta.get(tabId);
      if (!meta) return;
      meta.title = String(title || meta.url).slice(0, 200);
      syncNavFlags();
      this.savePersistedState();
      this.emitState();
    });

    wc.on('page-favicon-updated', (_e, favicons) => {
      const meta = this.tabMeta.get(tabId);
      if (!meta) return;
      const first = Array.isArray(favicons) ? favicons[0] : null;
      if (first && validateBrowserNavigationUrl(first, { allowBlank: false }).ok) {
        meta.favicon = first;
        this.emitState();
      }
    });

    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED
      const meta = this.tabMeta.get(tabId);
      if (!meta) return;
      meta.loading = false;
      meta.url = validatedUrl || meta.url;
      meta.error = errorDescription || `Failed to load page (${errorCode}).`;
      syncNavFlags();
      this.emitState();
    });
  }

  closeTab(tabId) {
    const idx = this.tabOrder.indexOf(tabId);
    if (idx === -1) return { ok: false, error: 'Tab not found.' };

    const view = this.views.get(tabId);
    if (view) {
      const win = this.getMainWindow();
      try {
        win?.contentView?.removeChildView(view);
      } catch {
        // ignore
      }
      try {
        view.webContents.close?.();
      } catch {
        // ignore
      }
      this.views.delete(tabId);
    }

    this.tabOrder.splice(idx, 1);
    this.tabMeta.delete(tabId);

    if (this.tabOrder.length === 0) {
      this.activeTabId = null;
      this.createTab(this.homeUrl, true);
      return { ok: true, state: this.getState() };
    }

    if (this.activeTabId === tabId) {
      this.activeTabId = this.tabOrder[Math.max(0, idx - 1)];
    }
    this.attachActiveView();
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  selectTab(tabId) {
    if (!this.tabMeta.has(tabId)) {
      return { ok: false, error: 'Tab not found.' };
    }
    this.activeTabId = tabId;
    this.attachActiveView();
    this.emitState();
    return { ok: true, tabId, state: this.getState() };
  }

  _applyResolvedNavigation(target, tabId) {
    if (!tabId || !this.tabMeta.has(tabId)) {
      const created = this.createTab(target.url, true);
      if (!created.ok) return created;
      return {
        ...created,
        search: target.isSearch
          ? { query: target.query, engineId: target.engineId, engineName: target.engineName, url: target.url }
          : undefined,
      };
    }
    const meta = this.tabMeta.get(tabId);
    meta.url = target.url;
    meta.error = null;
    meta.loading = !target.isBlank;
    meta.lastUpdatedAt = new Date().toISOString();

    const view = this.views.get(tabId);
    if (view && !target.isBlank) {
      view.webContents.loadURL(target.url).catch((err) => {
        meta.loading = false;
        meta.error = err instanceof Error ? err.message : 'Navigation failed.';
        this.emitState();
      });
    } else if (target.isBlank) {
      meta.title = 'New Tab';
    }
    this.savePersistedState();
    this.emitState();
    return {
      ok: true,
      tabId,
      state: this.getState(),
      search: target.isSearch
        ? { query: target.query, engineId: target.engineId, engineName: target.engineName, url: target.url }
        : undefined,
    };
  }

  search(rawQuery, options = {}) {
    const cleanQuery = sanitizeSearchQuery(rawQuery);
    if (!cleanQuery) {
      return { ok: false, error: 'Search query cannot be empty.' };
    }
    const engineIdOverride =
      options && typeof options.engineId === 'string' && options.engineId.trim()
        ? options.engineId.trim()
        : undefined;
    if (engineIdOverride && !this.getSearchEngineById(engineIdOverride)) {
      return { ok: false, error: 'Selected search engine was not found.' };
    }
    const engine = this.getActiveSearchEngine(engineIdOverride);
    const built = buildSearchUrl(engine.urlTemplate, cleanQuery);
    if (!built.ok) {
      return { ok: false, error: built.error };
    }
    const target = {
      ok: true,
      url: built.url,
      isBlank: false,
      isSearch: true,
      query: built.query,
      engineId: engine.id,
      engineName: engine.name,
    };
    this.recordSearchHistory({
      query: target.query,
      engineId: target.engineId,
      engineName: target.engineName,
      url: target.url,
    });
    const tabId = options && typeof options.tabId === 'string' ? options.tabId : this.activeTabId;
    return this._applyResolvedNavigation(target, tabId);
  }

  repeatSearch(entryId, tabId = this.activeTabId) {
    if (typeof entryId !== 'string' || !entryId.trim()) {
      return { ok: false, error: 'Invalid search history entry ID.' };
    }
    const entry = this.searchHistory.find((item) => item.id === entryId.trim());
    if (!entry) {
      return { ok: false, error: 'Search history entry not found.' };
    }
    // Use original engine if it still exists; otherwise fall back to current default without mutating it
    const engineIdToUse = this.getSearchEngineById(entry.engineId)
      ? entry.engineId
      : this.defaultSearchEngineId;
    return this.search(entry.query, { engineId: engineIdToUse, tabId });
  }

  navigate(rawInput, tabId = this.activeTabId, options = {}) {
    const engineIdOverride =
      options && typeof options.engineId === 'string' && options.engineId.trim()
        ? options.engineId.trim()
        : undefined;
    if (engineIdOverride && !this.getSearchEngineById(engineIdOverride)) {
      return { ok: false, error: 'Selected search engine was not found.' };
    }
    const activeEngine = this.getActiveSearchEngine(engineIdOverride);
    const target = resolveAddressInput(rawInput, activeEngine);
    if (!target.ok) {
      return { ok: false, error: target.error };
    }
    if (target.isSearch) {
      this.recordSearchHistory({
        query: target.query,
        engineId: target.engineId,
        engineName: target.engineName,
        url: target.url,
      });
    }
    return this._applyResolvedNavigation(target, tabId);
  }

  goBack(tabId = this.activeTabId) {
    const view = tabId ? this.views.get(tabId) : null;
    if (view?.webContents.canGoBack()) view.webContents.goBack();
    return { ok: true, state: this.getState() };
  }

  goForward(tabId = this.activeTabId) {
    const view = tabId ? this.views.get(tabId) : null;
    if (view?.webContents.canGoForward()) view.webContents.goForward();
    return { ok: true, state: this.getState() };
  }

  reload(tabId = this.activeTabId) {
    const view = tabId ? this.views.get(tabId) : null;
    view?.webContents.reload();
    return { ok: true, state: this.getState() };
  }

  stop(tabId = this.activeTabId) {
    const view = tabId ? this.views.get(tabId) : null;
    view?.webContents.stop();
    return { ok: true, state: this.getState() };
  }

  toggleBookmark(rawUrl, title) {
    const check = validateBrowserNavigationUrl(rawUrl, { allowBlank: false });
    if (!check.ok) return { ok: false, error: check.error };
    const existingIdx = this.bookmarks.findIndex((b) => b.url === check.url);
    if (existingIdx !== -1) {
      this.bookmarks.splice(existingIdx, 1);
    } else {
      this.bookmarks.unshift({
        id: `bm-${crypto.randomUUID().slice(0, 8)}`,
        url: check.url,
        title: String(title || check.url).trim().slice(0, 200),
        createdAt: new Date().toISOString(),
      });
      this.bookmarks = this.bookmarks.slice(0, MAX_BOOKMARKS);
    }
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  removeBookmark(bookmarkId) {
    this.bookmarks = this.bookmarks.filter((b) => b.id !== bookmarkId);
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  clearHistory() {
    this.history = [];
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  async clearSessionData(options = {}) {
    if (this.isSupported()) {
      const browserSession = this.electron.session.fromPartition(BROWSER_PARTITION);
      await browserSession.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers'],
      });
      await browserSession.clearCache();
    }
    // Always clears visited-page history; dedicated search history is cleared only when explicitly requested
    this.history = [];
    if (options && options.clearSearchHistory === true) {
      this.searchHistory = [];
    }
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  updateSettings(patch = {}) {
    if (patch.homeUrl !== undefined) {
      const check = validateBrowserNavigationUrl(patch.homeUrl, { allowBlank: false });
      if (!check.ok) return { ok: false, error: `Invalid home URL: ${check.error}` };
      this.homeUrl = check.url;
    }
    if (patch.defaultSearchEngineId !== undefined) {
      const engine = this.getSearchEngineById(patch.defaultSearchEngineId);
      if (!engine) return { ok: false, error: 'Search engine not found.' };
      this.defaultSearchEngineId = engine.id;
      this.searchEngineUrl = engine.urlTemplate;
    } else if (patch.searchEngineUrl !== undefined) {
      const tplCheck = validateSearchUrlTemplate(patch.searchEngineUrl);
      if (!tplCheck.ok) return { ok: false, error: `Invalid search engine URL: ${tplCheck.error}` };
      const matchedBuiltIn = BUILT_IN_SEARCH_ENGINES.find((e) => e.urlTemplate === tplCheck.urlTemplate);
      const matchedCustom = this.customSearchEngines.find((e) => e.urlTemplate === tplCheck.urlTemplate);
      if (matchedBuiltIn) {
        this.defaultSearchEngineId = matchedBuiltIn.id;
        this.searchEngineUrl = matchedBuiltIn.urlTemplate;
      } else if (matchedCustom) {
        this.defaultSearchEngineId = matchedCustom.id;
        this.searchEngineUrl = matchedCustom.urlTemplate;
      } else {
        if (this.customSearchEngines.length >= MAX_CUSTOM_SEARCH_ENGINES) {
          return { ok: false, error: `Maximum of ${MAX_CUSTOM_SEARCH_ENGINES} custom search engines reached.` };
        }
        let hostLabel = 'Custom Search';
        try {
          hostLabel = new URL(tplCheck.urlTemplate.replace(/\{query\}/g, () => QUERY_SENTINEL)).hostname.replace(/^www\./i, '');
        } catch {
          // keep default
        }
        const now = new Date().toISOString();
        const created = {
          id: `custom-${crypto.randomUUID().slice(0, 8)}`,
          name: sanitizeSearchEngineName(`Custom (${hostLabel})`) || 'Custom Search',
          urlTemplate: tplCheck.urlTemplate,
          isBuiltIn: false,
          createdAt: now,
          updatedAt: now,
        };
        this.customSearchEngines.push(created);
        this.defaultSearchEngineId = created.id;
        this.searchEngineUrl = created.urlTemplate;
      }
    }
    if (typeof patch.persistSession === 'boolean') {
      this.persistSession = patch.persistSession;
    }
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  async extractActivePageContent(options = {}) {
    const safeOpts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const scope = normalizeExtractScope(safeOpts.scope);
    const maxChars = clampExtractMaxChars(safeOpts.maxChars);
    const targetTabId =
      typeof safeOpts.tabId === 'string' && safeOpts.tabId.trim()
        ? safeOpts.tabId.trim()
        : this.activeTabId;
    if (!targetTabId) return { ok: false, error: 'No active browser tab.' };
    const meta = this.tabMeta.get(targetTabId);
    const view = this.views.get(targetTabId);
    if (!view || !meta) {
      return { ok: false, error: 'Requested browser tab is unavailable.' };
    }
    const wc = view.webContents;
    const verifiedUrl = (typeof wc.getURL === 'function' ? wc.getURL() : '') || meta.url;
    const urlCheck = validateBrowserNavigationUrl(verifiedUrl, { allowBlank: false });
    if (!urlCheck.ok) {
      return { ok: false, error: urlCheck.error };
    }

    const capturedAt = new Date().toISOString();
    const navigationRevision = typeof meta.navigationRevision === 'number' ? meta.navigationRevision : 0;

    // Scope "metadata": return verified tab metadata immediately without executing any JS in the page.
    if (scope === 'metadata') {
      const verifiedTitle = (typeof wc.getTitle === 'function' ? wc.getTitle() : '') || meta.title || urlCheck.url;
      return sanitizePageContent(
        { url: urlCheck.url, title: verifiedTitle, text: '' },
        { scope: 'metadata', maxChars, verifiedUrl: urlCheck.url, tabId: targetTabId, capturedAt, navigationRevision }
      );
    }

    try {
      // Strictly read-only extraction in an isolated world (Electron 35) — NEVER reads cookies, storage, passwords, or form values
      const code = buildReadOnlyExtractionScript(scope, maxChars);
      let raw;
      if (typeof wc.executeJavaScriptInIsolatedWorld === 'function') {
        raw = await wc.executeJavaScriptInIsolatedWorld(
          ISOLATED_EXTRACTION_WORLD_ID,
          [{ code }],
          true
        );
      } else {
        raw = await wc.executeJavaScript(code, true);
      }
      // Always override returned URL with verified webContents.getURL()
      const postUrl = (typeof wc.getURL === 'function' ? wc.getURL() : '') || urlCheck.url;
      const postUrlCheck = validateBrowserNavigationUrl(postUrl, { allowBlank: false });
      if (!postUrlCheck.ok) {
        return { ok: false, error: postUrlCheck.error };
      }
      const fallbackTitle = (typeof wc.getTitle === 'function' ? wc.getTitle() : '') || meta.title || postUrlCheck.url;
      const mergedRaw =
        raw && typeof raw === 'object'
          ? { ...raw, url: postUrlCheck.url, title: raw.title || fallbackTitle }
          : null;
      return sanitizePageContent(mergedRaw, {
        scope,
        maxChars,
        verifiedUrl: postUrlCheck.url,
        tabId: targetTabId,
        capturedAt,
        navigationRevision,
      });
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Unable to read active page text.' };
    }
  }

  getViewportMetrics(tabId = this.activeTabId) {
    const targetTabId = typeof tabId === 'string' && tabId.trim() ? tabId.trim() : this.activeTabId;
    if (!targetTabId) return { ok: false, error: 'No active browser tab.' };
    const meta = this.tabMeta.get(targetTabId);
    const view = this.views.get(targetTabId);
    if (!view || !meta) return { ok: false, error: 'Requested browser tab is unavailable.' };
    const wc = view.webContents;
    const verifiedUrl = (typeof wc.getURL === 'function' ? wc.getURL() : '') || meta.url || '';
    let origin = '';
    try {
      origin = new URL(verifiedUrl).origin;
    } catch {
      origin = '';
    }
    const bounds =
      typeof view.getBounds === 'function'
        ? view.getBounds()
        : { x: 0, y: 0, width: this.lastBounds?.width || 1280, height: this.lastBounds?.height || 720 };
    return {
      ok: true,
      tabId: targetTabId,
      url: verifiedUrl,
      origin,
      title: (typeof wc.getTitle === 'function' ? wc.getTitle() : '') || meta.title || '',
      navigationRevision: typeof meta.navigationRevision === 'number' ? meta.navigationRevision : 0,
      viewportBounds: {
        x: Math.round(bounds.x || 0),
        y: Math.round(bounds.y || 0),
        width: Math.max(1, Math.round(bounds.width || 1280)),
        height: Math.max(1, Math.round(bounds.height || 720)),
      },
      tabs: this.getState().tabs,
    };
  }

  async detectSensitiveInputState(tabId = this.activeTabId) {
    const targetTabId = typeof tabId === 'string' && tabId.trim() ? tabId.trim() : this.activeTabId;
    const view = targetTabId ? this.views.get(targetTabId) : null;
    if (!view?.webContents) return { sensitiveInputFocused: false, hasPasswordField: false };
    const code = `(() => {
      try {
        const el = document.activeElement;
        const isSensitiveType = (node) => {
          if (!node || !node.tagName) return false;
          const tag = String(node.tagName).toLowerCase();
          if (tag !== 'input') return false;
          const t = String(node.getAttribute('type') || '').toLowerCase();
          const ac = String(node.getAttribute('autocomplete') || '').toLowerCase();
          return t === 'password' || ac.includes('current-password') || ac.includes('new-password') || ac.includes('cc-number') || ac.includes('cc-csc');
        };
        const hasPasswordField = Boolean(document.querySelector('input[type="password"]'));
        return { sensitiveInputFocused: isSensitiveType(el), hasPasswordField };
      } catch {
        return { sensitiveInputFocused: false, hasPasswordField: false };
      }
    })()`;
    try {
      const wc = view.webContents;
      const result =
        typeof wc.executeJavaScriptInIsolatedWorld === 'function'
          ? await wc.executeJavaScriptInIsolatedWorld(ISOLATED_EXTRACTION_WORLD_ID, [{ code }], true)
          : await wc.executeJavaScript(code, true);
      if (result && typeof result === 'object') {
        return {
          sensitiveInputFocused: Boolean(result.sensitiveInputFocused),
          hasPasswordField: Boolean(result.hasPasswordField),
        };
      }
    } catch {
      // fail open only to false for metadata probe; type action performs its own strict guard
    }
    return { sensitiveInputFocused: false, hasPasswordField: false };
  }

  async captureViewport(options = {}) {
    const safeOpts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const maxWidth = Math.max(320, Math.min(1920, Number.isFinite(safeOpts.maxWidth) ? Math.floor(safeOpts.maxWidth) : 1280));
    const format = safeOpts.format === 'png' ? 'png' : 'jpeg';
    const quality = Math.max(40, Math.min(95, Number.isFinite(safeOpts.quality) ? Math.floor(safeOpts.quality) : 82));
    const metrics = this.getViewportMetrics(safeOpts.tabId);
    if (!metrics.ok) return metrics;

    const urlCheck = validateBrowserNavigationUrl(metrics.url, { allowBlank: false });
    if (!urlCheck.ok) {
      return { ok: false, error: urlCheck.error };
    }
    const view = this.views.get(metrics.tabId);
    const wc = view?.webContents;
    if (!wc || typeof wc.capturePage !== 'function') {
      return { ok: false, error: 'Viewport capture is unavailable in this Electron runtime.' };
    }

    try {
      const sensitive = await this.detectSensitiveInputState(metrics.tabId);
      const rawImage = await wc.capturePage();
      if (!rawImage || (typeof rawImage.isEmpty === 'function' && rawImage.isEmpty())) {
        return { ok: false, error: 'Captured frame was empty (ensure the browser window is visible and loaded).' };
      }
      const rawSize = rawImage.getSize();
      const targetImage =
        rawSize.width > maxWidth && typeof rawImage.resize === 'function'
          ? rawImage.resize({ width: maxWidth, quality: 'good' })
          : rawImage;
      const finalSize = targetImage.getSize();
      const buffer = format === 'png' ? targetImage.toPNG() : targetImage.toJPEG(quality);
      const base64 = buffer.toString('base64');
      const mimeType = format === 'png' ? 'image/png' : 'image/jpeg';
      const sha256Hash = require('node:crypto').createHash('sha256').update(buffer).digest('hex');
      const deviceScaleFactor =
        metrics.viewportBounds.width > 0 ? Number((rawSize.width / metrics.viewportBounds.width).toFixed(3)) : 1;

      return {
        ok: true,
        tabId: metrics.tabId,
        url: urlCheck.url,
        origin: metrics.origin,
        title: metrics.title,
        navigationRevision: metrics.navigationRevision,
        dataUrl: `data:${mimeType};base64,${base64}`,
        base64,
        mimeType,
        width: finalSize.width,
        height: finalSize.height,
        viewportBounds: metrics.viewportBounds,
        deviceScaleFactor,
        sensitiveInputFocused: sensitive.sensitiveInputFocused,
        hasPasswordField: sensitive.hasPasswordField,
        sha256Hash,
        capturedAt: new Date().toISOString(),
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Unable to capture browser viewport.' };
    }
  }

  dispose() {
    const win = this.getMainWindow();
    for (const view of this.views.values()) {
      try {
        win?.contentView?.removeChildView(view);
      } catch {
        // ignore
      }
      try {
        view.webContents.close?.();
      } catch {
        // ignore
      }
    }
    this.views.clear();
  }
}

module.exports = {
  BROWSER_PARTITION,
  DEFAULT_HOME_URL,
  DEFAULT_SEARCH_ENGINE_ID,
  DEFAULT_SEARCH_ENGINE_URL,
  BUILT_IN_SEARCH_ENGINES,
  MAX_CUSTOM_SEARCH_ENGINES,
  MAX_SEARCH_HISTORY_ITEMS,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_ENGINE_NAME_LENGTH,
  MAX_SEARCH_TEMPLATE_LENGTH,
  MAX_EXTRACTED_TEXT_CHARS,
  isBlockedBrowserHostname,
  validateBrowserNavigationUrl,
  validateSearchUrlTemplate,
  encodeSearchQuery,
  buildSearchUrl,
  sanitizeSearchQuery,
  sanitizeSearchEngineName,
  resolveAddressInput,
  sanitizeDownloadFilename,
  redactSensitiveText,
  normalizeExtractScope,
  clampExtractMaxChars,
  buildReadOnlyExtractionScript,
  sanitizePageContent,
  JarvisBrowserManager,
};
