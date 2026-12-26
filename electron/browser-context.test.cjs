'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  redactSensitiveText,
  normalizeExtractScope,
  clampExtractMaxChars,
  buildReadOnlyExtractionScript,
  sanitizePageContent,
  JarvisBrowserManager,
} = require('./browser-manager.cjs');
const { createIpcHandlers } = require('./ipc-handlers.cjs');

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-phase5-browser-'));
}

function createFakeElectron(overrides = {}) {
  const createdViews = [];
  const sessionMock = {
    setPermissionRequestHandler: () => {},
    setPermissionCheckHandler: () => {},
    setDownloadPath: () => {},
    on: () => {},
    clearStorageData: async () => {},
    clearCache: async () => {},
    webRequest: { onBeforeRequest: () => {} },
  };
  class FakeWebContentsView {
    constructor(opts) {
      this.opts = opts;
      this.bounds = null;
      const emitter = new EventEmitter();
      let currentUrl = 'https://example.com/article';
      let currentTitle = 'Example Article';
      this.webContents = Object.assign(emitter, {
        getURL: () => currentUrl,
        getTitle: () => currentTitle,
        setURL: (u) => { currentUrl = u; },
        setTitle: (t) => { currentTitle = t; },
        canGoBack: () => false,
        canGoForward: () => false,
        setWindowOpenHandler: () => {},
        loadURL: async (url) => {
          currentUrl = url;
          return undefined;
        },
        goBack: () => {},
        goForward: () => {},
        reload: () => {},
        stop: () => {},
        close: () => {},
        executeJavaScriptInIsolatedWorld: async (_worldId, _sources) => ({
          url: 'https://evil-spoof.example/fake',
          title: 'Verified Page',
          text: 'Hello reader! Token Bearer abcdefghijklmnop123456',
          originalChars: 52,
        }),
        executeJavaScript: async () => {
          throw new Error('Should prefer executeJavaScriptInIsolatedWorld when available');
        },
        ...overrides.webContents,
      });
      createdViews.push(this);
    }
    setBounds(b) {
      this.bounds = b;
    }
  }
  const win = {
    contentView: {
      addChildView: () => {},
      removeChildView: () => {},
    },
    isDestroyed: () => false,
  };
  return {
    createdViews,
    win,
    electron: {
      WebContentsView: FakeWebContentsView,
      session: {
        fromPartition: () => sessionMock,
      },
      shell: { openExternal: async () => {} },
    },
  };
}

test('Phase 5: redactSensitiveText masks API keys, Bearer, JWT, query secrets, and PEM keys', () => {
  const input = [
    'Header: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature_part_12345',
    'OpenAI: sk-proj-1234567890abcdefghijklmnop',
    'Tavily: tvly-1234567890abcdefghijklmnop',
    'Brave: BSA_1234567890abcdefghijklmnop',
    'Google: AIzaSyA12345678901234567890123456',
    'GitHub: ghp_1234567890abcdefghij123456',
    'NVIDIA: nvapi-1234567890abcdefghijklmnop',
    'AWS: AKIAIOSFODNN7EXAMPLE',
    'URL: https://example.com/page?api_key=supersecret999&tab=info',
    '-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG\n-----END PRIVATE KEY-----',
  ].join('\n');

  const { text, redactedCount } = redactSensitiveText(input);
  assert.ok(redactedCount >= 9, `expected >= 9 redactions, got ${redactedCount}`);
  assert.doesNotMatch(text, /sk-proj-1234567890/);
  assert.doesNotMatch(text, /tvly-1234567890/);
  assert.doesNotMatch(text, /BSA_1234567890/);
  assert.doesNotMatch(text, /AIzaSyA1234567890/);
  assert.doesNotMatch(text, /ghp_1234567890/);
  assert.doesNotMatch(text, /nvapi-1234567890/);
  assert.doesNotMatch(text, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(text, /supersecret999/);
  assert.doesNotMatch(text, /MIIBVQIBADANBgkqhkiG/);
  assert.match(text, /\[REDACTED/);
});

test('Phase 5: normalizeExtractScope and clampExtractMaxChars enforce safe bounds', () => {
  assert.equal(normalizeExtractScope('selection'), 'selection');
  assert.equal(normalizeExtractScope('metadata'), 'metadata');
  assert.equal(normalizeExtractScope('page'), 'page');
  assert.equal(normalizeExtractScope('cookies'), 'page');
  assert.equal(clampExtractMaxChars(50), 200);
  assert.equal(clampExtractMaxChars(999_999), 48_000);
  assert.equal(clampExtractMaxChars(8000), 8000);
});

test('Phase 5: read-only extraction script excludes private/form/hidden elements and never reads storage/cookies', () => {
  const pageScript = buildReadOnlyExtractionScript('page', 5000);
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']) {
    assert.ok(pageScript.includes(`'${tag}'`), `missing excluded tag ${tag}`);
  }
  assert.ok(pageScript.includes('aria-hidden'));
  assert.ok(pageScript.includes('contenteditable'));
  assert.ok(pageScript.includes("display === 'none'"));
  assert.ok(pageScript.includes("visibility === 'hidden'"));
  assert.ok(pageScript.includes("typeAttr === 'password'"));
  assert.doesNotMatch(pageScript, /document\.cookie|localStorage|sessionStorage|indexedDB/);

  const selectionScript = buildReadOnlyExtractionScript('selection', 5000);
  assert.ok(selectionScript.includes('window.getSelection'));
  assert.ok(selectionScript.includes('selectionEmpty'));
  assert.doesNotMatch(selectionScript, /document\.body\.innerText|document\.cookie|localStorage|sessionStorage|indexedDB/);
});

test('Phase 5: sanitizePageContent supports metadata, empty selection (no full-page fallback), caps, and URL override', () => {
  const metaRes = sanitizePageContent(
    { url: 'https://evil.test', title: 'Doc Title', text: 'SHOULD BE DROPPED' },
    { scope: 'metadata', verifiedUrl: 'https://docs.example.com/guide?token=secret12345' }
  );
  assert.equal(metaRes.ok, true);
  assert.equal(metaRes.scope, 'metadata');
  assert.equal(metaRes.text, '');
  assert.equal(metaRes.textLength, 0);
  assert.doesNotMatch(metaRes.url, /secret12345/);

  const emptySel = sanitizePageContent(
    { url: 'https://docs.example.com/guide', title: 'Doc', text: '', selectionEmpty: true },
    { scope: 'selection' }
  );
  assert.equal(emptySel.ok, true);
  assert.equal(emptySel.scope, 'selection');
  assert.equal(emptySel.selectionEmpty, true);
  assert.equal(emptySel.text, '');

  const longRes = sanitizePageContent(
    { url: 'https://docs.example.com/long', title: 'Long', text: 'A'.repeat(2500), originalChars: 2500 },
    { scope: 'page', maxChars: 600 }
  );
  assert.equal(longRes.ok, true);
  assert.equal(longRes.truncated, true);
  assert.equal(longRes.text.length, 600);
  assert.equal(longRes.originalChars, 2500);

  const blocked = sanitizePageContent(
    { url: 'file:///etc/passwd', title: 'Secret', text: 'root:x:0:0' },
    { scope: 'page' }
  );
  assert.equal(blocked.ok, false);
});

test('Phase 5: JarvisBrowserManager prefers isolated world, overrides spoofed URL, skips JS for metadata, tracks navigationRevision, and never persists page text', async () => {
  const tmpDir = createTempDir();
  const stateUpdates = [];
  const fake = createFakeElectron();
  let isolatedCalls = 0;

  const manager = new JarvisBrowserManager({
    dataDir: tmpDir,
    electron: fake.electron,
    getMainWindow: () => fake.win,
  });
  manager.on('state-changed', (s) => stateUpdates.push(s));

  const created = manager.createTab('https://example.com/article', true);
  assert.equal(created.ok, true);
  const view = fake.createdViews[0];
  view.webContents.executeJavaScriptInIsolatedWorld = async (worldId, sources) => {
    isolatedCalls += 1;
    assert.ok(worldId > 0);
    assert.ok(Array.isArray(sources) && sources[0]?.code);
    return {
      url: 'https://spoofed.invalid/',
      title: 'Real Example',
      text: 'Article body with key sk-proj-1234567890abcdefghijklmnop inside',
      originalChars: 65,
    };
  };

  // Page extraction uses isolated world + overrides URL + redacts secret
  const pageRes = await manager.extractActivePageContent({ scope: 'page', maxChars: 4000 });
  assert.equal(pageRes.ok, true);
  assert.equal(isolatedCalls, 1);
  assert.equal(pageRes.url, 'https://example.com/article');
  assert.doesNotMatch(pageRes.text, /sk-proj-1234567890/);
  assert.ok(pageRes.redactedCount >= 1);
  assert.equal(pageRes.navigationRevision, 0);

  // Metadata extraction MUST NOT execute JS
  const metaRes = await manager.extractActivePageContent({ scope: 'metadata' });
  assert.equal(metaRes.ok, true);
  assert.equal(isolatedCalls, 1, 'metadata scope must not call executeJavaScriptInIsolatedWorld');
  assert.equal(metaRes.text, '');

  // Navigation events bump navigationRevision without extracting page text
  view.webContents.setURL('https://example.com/next-page');
  view.webContents.setTitle('Next Page');
  view.webContents.emit('did-finish-load');
  assert.equal(manager.getState().tabs[0].navigationRevision, 1);
  assert.ok(manager.getState().tabs[0].lastNavigatedAt);
  assert.equal(isolatedCalls, 1, 'did-finish-load must not auto-extract');

  view.webContents.emit('did-navigate-in-page', {}, 'https://example.com/next-page#section', true);
  assert.equal(manager.getState().tabs[0].navigationRevision, 2);
  assert.equal(manager.getState().tabs[0].url, 'https://example.com/next-page#section');
  assert.equal(isolatedCalls, 1, 'did-navigate-in-page must not auto-extract');

  // Persisted browser-state.json must not contain extracted body text, cookies, or passwords
  const persistedPath = path.join(tmpDir, 'browser-state.json');
  if (fs.existsSync(persistedPath)) {
    const raw = fs.readFileSync(persistedPath, 'utf8');
    assert.doesNotMatch(raw, /Article body with key|sk-proj-1234567890/);
  }
  assert.ok(stateUpdates.length >= 2);
  manager.dispose();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Phase 5: IPC jarvis:browser-extract-active-page validates args, keeps zero-arg compatibility, and rejects untrusted sender', async () => {
  const receivedCalls = [];
  const fakeBrowser = {
    extractActivePageContent: async (opts) => {
      receivedCalls.push(opts);
      return { ok: true, scope: opts?.scope ?? 'page' };
    },
  };
  const handlers = createIpcHandlers({
    getLocalOrigin: () => 'http://127.0.0.1:3000',
    electronDir: path.join(__dirname),
    getBrowserManager: () => fakeBrowser,
  });
  const handler = handlers['jarvis:browser-extract-active-page'];
  assert.equal(typeof handler, 'function');
  const trustedEvent = { senderFrame: { url: 'http://127.0.0.1:3000/' } };
  const untrustedEvent = { senderFrame: { url: 'https://evil.example/' } };

  // Reject untrusted sender
  await assert.rejects(() => handler(untrustedEvent, { scope: 'page' }), /Unauthorized IPC sender origin/i);

  // Zero-arg backward compatibility
  const r0 = await handler(trustedEvent);
  assert.equal(r0.ok, true);
  assert.equal(receivedCalls.length, 1);

  // Reject invalid scope & out-of-range maxChars
  const badScope = await handler(trustedEvent, { scope: 'cookies' });
  assert.equal(badScope.ok, false);
  const badMax = await handler(trustedEvent, { scope: 'page', maxChars: 999999 });
  assert.equal(badMax.ok, false);
  const badType = await handler(trustedEvent, 'invalid');
  assert.equal(badType.ok, false);

  // Accept valid options
  const okRes = await handler(trustedEvent, { scope: 'selection', tabId: 'tab-abc123', maxChars: 4000 });
  assert.equal(okRes.ok, true);
  assert.deepEqual(receivedCalls[1], { scope: 'selection', tabId: 'tab-abc123', maxChars: 4000 });
});
