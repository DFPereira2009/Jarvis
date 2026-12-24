const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  BROWSER_PARTITION,
  MAX_EXTRACTED_TEXT_CHARS,
  isBlockedBrowserHostname,
  validateBrowserNavigationUrl,
  resolveAddressInput,
  sanitizeDownloadFilename,
  sanitizePageContent,
  JarvisBrowserManager,
} = require('./browser-manager.cjs');
const { createIpcHandlers } = require('./ipc-handlers.cjs');

test('Browser URL security blocks dangerous schemes, credentials, loopback, and private/metadata IPs', () => {
  assert.equal(validateBrowserNavigationUrl('https://example.com').ok, true);
  assert.equal(validateBrowserNavigationUrl('http://docs.python.org/3/').ok, true);
  assert.equal(validateBrowserNavigationUrl('about:blank').ok, true);

  for (const blocked of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'chrome://settings',
    'https://user:pass@example.com/',
    'http://127.0.0.1:3000/',
    'http://localhost:11434/api/tags',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/',
    'http://192.168.1.10/',
    'http://172.16.5.4/',
    'http://[::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[64:ff9b::169.254.169.254]/',
    'http://metadata.google.internal/',
    'http://2130706433/',
  ]) {
    const res = validateBrowserNavigationUrl(blocked);
    assert.equal(res.ok, false, `Expected URL to be blocked: ${blocked}`);
  }

  assert.equal(isBlockedBrowserHostname('example.com'), false);
  assert.equal(isBlockedBrowserHostname('intranet'), true);
});

test('resolveAddressInput distinguishes search queries, domains, and blocked explicit schemes', () => {
  const search = resolveAddressInput('node sqlite fts5', 'https://duckduckgo.com/?q={query}');
  assert.equal(search.ok, true);
  assert.ok(search.url.includes('node%20sqlite%20fts5'));

  const domain = resolveAddressInput('example.com');
  assert.equal(domain.ok, true);
  assert.equal(domain.url, 'https://example.com/');

  const blockedScheme = resolveAddressInput('javascript:void(0)');
  assert.equal(blockedScheme.ok, false);

  const blockedLocal = resolveAddressInput('127.0.0.1:3000');
  assert.equal(blockedLocal.ok, false);
});

test('sanitizeDownloadFilename and sanitizePageContent enforce safety caps', () => {
  assert.equal(sanitizeDownloadFilename('../../evil:file?.exe'), 'evil_file_.exe');
  assert.equal(sanitizeDownloadFilename(''), 'download.bin');

  const huge = 'a'.repeat(MAX_EXTRACTED_TEXT_CHARS + 500);
  const sanitized = sanitizePageContent({
    url: 'https://example.com/article',
    title: 'Sample\u0000Article',
    text: huge,
  });
  assert.equal(sanitized.ok, true);
  assert.equal(sanitized.truncated, true);
  assert.equal(sanitized.text.length, MAX_EXTRACTED_TEXT_CHARS);
  assert.equal(sanitized.title, 'Sample Article');

  const rejected = sanitizePageContent({
    url: 'http://127.0.0.1:3000/',
    title: 'Local',
    text: 'secret',
  });
  assert.equal(rejected.ok, false);
});

test('JarvisBrowserManager persists tabs, bookmarks, and history inside dataDir without cookies', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-browser-test-'));
  try {
    const manager = new JarvisBrowserManager({ dataDir: tmpDir });
    assert.equal(manager.getState().partition, BROWSER_PARTITION);

    const t1 = manager.createTab('https://example.com', true);
    assert.equal(t1.ok, true);
    assert.equal(manager.getState().tabs.length, 1);

    const blockedNav = manager.navigate('file:///C:/Windows/System32/config/SAM', t1.tabId);
    assert.equal(blockedNav.ok, false);

    manager.toggleBookmark('https://example.com/', 'Example');
    manager.recordHistory('https://example.com/docs', 'Docs');
    assert.equal(manager.getState().bookmarks.length, 1);
    assert.equal(manager.getState().history.length, 1);

    // Reload from disk
    const manager2 = new JarvisBrowserManager({ dataDir: tmpDir });
    assert.equal(manager2.getState().bookmarks.length, 1);
    assert.equal(manager2.getState().history.length, 1);
    manager2.ensureInitialTabs();
    assert.equal(manager2.getState().tabs[0].url, 'https://example.com/');

    // Ensure persisted JSON never contains cookies/passwords keys
    const rawJson = fs.readFileSync(path.join(tmpDir, 'browser-state.json'), 'utf8');
    assert.equal(rawJson.includes('cookie'), false);
    assert.equal(rawJson.includes('password'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Browser IPC handlers enforce trusted sender origin', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ipc-browser-'));
  try {
    const browser = new JarvisBrowserManager({ dataDir: tmpDir });
    const handlers = createIpcHandlers({
      electronDir: __dirname,
      getLocalOrigin: () => 'http://127.0.0.1:3000',
      getMainWindow: () => null,
      getStartupSnapshot: () => ({}),
      getDataDir: () => tmpDir,
      isDevMode: () => true,
      getBrowserManager: () => browser,
    });

    await assert.rejects(
      () => handlers['jarvis:browser-navigate']({ senderFrame: { url: 'https://evil.example/' } }, 'https://example.com'),
      /Unauthorized IPC sender origin/
    );

    const okRes = await handlers['jarvis:browser-create-tab'](
      { senderFrame: { url: 'http://127.0.0.1:3000/' } },
      'https://example.com',
      true
    );
    assert.equal(okRes.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
