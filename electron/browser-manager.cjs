const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const BROWSER_PARTITION = 'persist:jarvis-browser';
const DEFAULT_HOME_URL = 'https://duckduckgo.com';
const DEFAULT_SEARCH_ENGINE_URL = 'https://duckduckgo.com/?q={query}';
const MAX_TABS = 16;
const MAX_HISTORY_ITEMS = 200;
const MAX_DOWNLOAD_ITEMS = 100;
const MAX_BOOKMARKS = 200;
const MAX_EXTRACTED_TEXT_CHARS = 12_000;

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

function resolveAddressInput(rawInput, searchEngineUrl = DEFAULT_SEARCH_ENGINE_URL) {
  const input = String(rawInput || '').trim();
  if (!input) return validateBrowserNavigationUrl('about:blank');
  if (input === 'about:blank') return { ok: true, url: 'about:blank', isBlank: true };

  // Explicit scheme: validate strictly (never silently fall back to search for blocked schemes like file: or javascript:)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(input)) {
    return validateBrowserNavigationUrl(input);
  }

  // Domain-like input without spaces (e.g., "example.com" or "docs.python.org/3/")
  if (!/\s/.test(input) && input.includes('.') && !input.startsWith('.')) {
    const candidate = `https://${input}`;
    const check = validateBrowserNavigationUrl(candidate);
    if (check.ok) return check;
    // Explicitly block local/private hostnames like 127.0.0.1 or localhost
    return check;
  }

  // Otherwise treat as a search query
  const template =
    typeof searchEngineUrl === 'string' &&
    searchEngineUrl.includes('{query}') &&
    validateBrowserNavigationUrl(searchEngineUrl.replace('{query}', 'test'), { allowBlank: false }).ok
      ? searchEngineUrl
      : DEFAULT_SEARCH_ENGINE_URL;
  const target = template.replace('{query}', encodeURIComponent(input));
  return validateBrowserNavigationUrl(target, { allowBlank: false });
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

function sanitizePageContent(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Page did not return readable content.' };
  }
  const urlCheck = validateBrowserNavigationUrl(String(raw.url || ''), { allowBlank: false });
  if (!urlCheck.ok) {
    return { ok: false, error: urlCheck.error || 'Cannot extract content from non-public URL.' };
  }
  const title = String(raw.title || urlCheck.url).replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 240);
  const cleanedText = String(raw.text || '')
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  const truncated = cleanedText.length > MAX_EXTRACTED_TEXT_CHARS;
  const text = truncated ? cleanedText.slice(0, MAX_EXTRACTED_TEXT_CHARS) : cleanedText;
  return {
    ok: true,
    url: urlCheck.url,
    title,
    text,
    textLength: cleanedText.length,
    truncated,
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
    this.searchEngineUrl = DEFAULT_SEARCH_ENGINE_URL;
    this.persistSession = true;
    this.bookmarks = [];
    this.history = [];
    this.downloads = [];
    this.restoredTabs = [];

    this.loadPersistedState();
  }

  isSupported() {
    return Boolean(this.electron && typeof this.electron.WebContentsView === 'function' && this.electron.session);
  }

  loadPersistedState() {
    const saved = readJsonSafe(this.stateFilePath, null);
    if (!saved || typeof saved !== 'object') return;
    if (typeof saved.homeUrl === 'string') {
      const check = validateBrowserNavigationUrl(saved.homeUrl, { allowBlank: false });
      if (check.ok) this.homeUrl = check.url;
    }
    if (typeof saved.searchEngineUrl === 'string' && saved.searchEngineUrl.includes('{query}')) {
      const check = validateBrowserNavigationUrl(saved.searchEngineUrl.replace('{query}', 'test'), { allowBlank: false });
      if (check.ok) this.searchEngineUrl = saved.searchEngineUrl;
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
      const payload = {
        homeUrl: this.homeUrl,
        searchEngineUrl: this.searchEngineUrl,
        persistSession: this.persistSession,
        bookmarks: this.bookmarks.slice(0, MAX_BOOKMARKS),
        history: this.history.slice(0, MAX_HISTORY_ITEMS),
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
    return {
      supported: this.isSupported(),
      partition: BROWSER_PARTITION,
      activeTabId: this.activeTabId,
      tabs: this.tabOrder.map((id) => this.tabMeta.get(id)).filter(Boolean),
      bookmarks: this.bookmarks,
      history: this.history,
      downloads: this.downloads,
      visible: this.visible,
      homeUrl: this.homeUrl,
      searchEngineUrl: this.searchEngineUrl,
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

  createTab(rawUrl = this.homeUrl, activate = true) {
    if (this.tabOrder.length >= MAX_TABS) {
      return { ok: false, error: `Maximum of ${MAX_TABS} open tabs reached.` };
    }
    const target = resolveAddressInput(rawUrl || this.homeUrl, this.searchEngineUrl);
    if (!target.ok) {
      return { ok: false, error: target.error };
    }

    const tabId = `tab-${crypto.randomUUID().slice(0, 8)}`;
    const meta = {
      id: tabId,
      url: target.url,
      title: target.isBlank ? 'New Tab' : target.url,
      loading: !target.isBlank,
      canGoBack: false,
      canGoForward: false,
      favicon: null,
      error: null,
      lastUpdatedAt: new Date().toISOString(),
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

  navigate(rawInput, tabId = this.activeTabId) {
    const target = resolveAddressInput(rawInput, this.searchEngineUrl);
    if (!target.ok) {
      return { ok: false, error: target.error };
    }
    if (!tabId || !this.tabMeta.has(tabId)) {
      return this.createTab(target.url, true);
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
    return { ok: true, tabId, state: this.getState() };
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

  async clearSessionData() {
    if (this.isSupported()) {
      const browserSession = this.electron.session.fromPartition(BROWSER_PARTITION);
      await browserSession.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'cachestorage', 'serviceworkers'],
      });
      await browserSession.clearCache();
    }
    this.history = [];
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
    if (patch.searchEngineUrl !== undefined) {
      if (typeof patch.searchEngineUrl !== 'string' || !patch.searchEngineUrl.includes('{query}')) {
        return { ok: false, error: 'Search engine URL must contain {query}.' };
      }
      const check = validateBrowserNavigationUrl(patch.searchEngineUrl.replace('{query}', 'test'), { allowBlank: false });
      if (!check.ok) return { ok: false, error: `Invalid search engine URL: ${check.error}` };
      this.searchEngineUrl = patch.searchEngineUrl;
    }
    if (typeof patch.persistSession === 'boolean') {
      this.persistSession = patch.persistSession;
    }
    this.savePersistedState();
    this.emitState();
    return { ok: true, state: this.getState() };
  }

  async extractActivePageContent() {
    if (!this.activeTabId) return { ok: false, error: 'No active browser tab.' };
    const meta = this.tabMeta.get(this.activeTabId);
    const view = this.views.get(this.activeTabId);
    if (!view || !meta) {
      return { ok: false, error: 'Active browser view is unavailable.' };
    }
    const urlCheck = validateBrowserNavigationUrl(view.webContents.getURL() || meta.url, { allowBlank: false });
    if (!urlCheck.ok) {
      return { ok: false, error: urlCheck.error };
    }
    try {
      // Strictly read-only extraction: NEVER reads cookies, storage, passwords, or raw HTML scripts
      const raw = await view.webContents.executeJavaScript(
        `(() => ({
          url: String(window.location.href || ''),
          title: String(document.title || ''),
          text: String((document.body && document.body.innerText) || '')
        }))()`,
        true
      );
      return sanitizePageContent(raw);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Unable to read active page text.' };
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
  DEFAULT_SEARCH_ENGINE_URL,
  MAX_EXTRACTED_TEXT_CHARS,
  isBlockedBrowserHostname,
  validateBrowserNavigationUrl,
  resolveAddressInput,
  sanitizeDownloadFilename,
  sanitizePageContent,
  JarvisBrowserManager,
};
