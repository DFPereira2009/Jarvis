const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  BUILT_IN_SEARCH_ENGINES,
  DEFAULT_SEARCH_ENGINE_ID,
  MAX_CUSTOM_SEARCH_ENGINES,
  MAX_SEARCH_HISTORY_ITEMS,
  MAX_SEARCH_TEMPLATE_LENGTH,
  validateSearchUrlTemplate,
  encodeSearchQuery,
  buildSearchUrl,
  resolveAddressInput,
  JarvisBrowserManager,
} = require('./browser-manager.cjs');
const { createIpcHandlers } = require('./ipc-handlers.cjs');

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-browser-search-'));
}

function createMockElectron() {
  const createdViews = [];
  const sessionEvents = new EventEmitter();
  const mockSession = {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    on: sessionEvents.on.bind(sessionEvents),
    async clearStorageData() {},
    async clearCache() {},
  };

  class MockWebContentsView {
    constructor() {
      const wc = new EventEmitter();
      wc._url = 'about:blank';
      wc._title = 'New Tab';
      wc.canGoBack = () => false;
      wc.canGoForward = () => false;
      wc.getURL = () => wc._url;
      wc.getTitle = () => wc._title;
      wc.setWindowOpenHandler = () => {};
      wc.loadURL = async (url) => {
        wc._url = url;
      };
      wc.goBack = () => {};
      wc.goForward = () => {};
      wc.reload = () => {};
      wc.stop = () => {};
      wc.close = () => {};
      this.webContents = wc;
      this.bounds = null;
      createdViews.push(this);
    }
    setBounds(bounds) {
      this.bounds = bounds;
    }
  }

  return {
    electron: {
      WebContentsView: MockWebContentsView,
      session: { fromPartition: () => mockSession },
    },
    createdViews,
  };
}

// 1 & 2. Built-in engines & Startpage distinct `query` parameter
test('1-2. Generates exact URLs for all five built-in engines including Startpage query param', () => {
  const ids = BUILT_IN_SEARCH_ENGINES.map((e) => e.id);
  assert.deepEqual(ids, ['duckduckgo', 'google', 'bing', 'brave', 'startpage']);

  const expectations = {
    duckduckgo: 'https://duckduckgo.com/?q=jarvis%20assistant',
    google: 'https://www.google.com/search?q=jarvis%20assistant',
    bing: 'https://www.bing.com/search?q=jarvis%20assistant',
    brave: 'https://search.brave.com/search?q=jarvis%20assistant',
    startpage: 'https://www.startpage.com/sp/search?query=jarvis%20assistant',
  };

  for (const engine of BUILT_IN_SEARCH_ENGINES) {
    const resolved = resolveAddressInput('jarvis assistant', engine);
    assert.equal(resolved.ok, true);
    assert.equal(resolved.isSearch, true);
    assert.equal(resolved.engineId, engine.id);
    assert.equal(resolved.engineName, engine.name);
    assert.equal(resolved.url, expectations[engine.id]);
  }
});

// 3, 4, 5, 6. Custom engine CRUD + immutability of built-ins
test('3-6. Adds, edits, deletes custom engines and blocks editing/deleting built-ins', () => {
  const dir = createTempDir();
  try {
    const mgr = new JarvisBrowserManager({ dataDir: dir });

    // Create custom engine (including multiple {query} placeholders)
    const added = mgr.addCustomSearchEngine({
      name: 'Kagi Search',
      urlTemplate: 'https://kagi.com/search?q={query}&raw={query}',
    });
    assert.equal(added.ok, true);
    assert.equal(added.engine.isBuiltIn, false);
    assert.match(added.engine.id, /^custom-/);

    const resolvedMulti = resolveAddressInput('rust async', added.engine);
    assert.equal(resolvedMulti.ok, true);
    assert.equal(resolvedMulti.url, 'https://kagi.com/search?q=rust%20async&raw=rust%20async');

    // Edit custom engine
    const edited = mgr.updateCustomSearchEngine(added.engine.id, {
      name: 'Kagi Web',
      urlTemplate: 'https://kagi.com/search?q={query}',
    });
    assert.equal(edited.ok, true);
    assert.equal(edited.engine.name, 'Kagi Web');
    assert.equal(edited.engine.urlTemplate, 'https://kagi.com/search?q={query}');

    // Cannot edit or delete any built-in engine
    for (const builtIn of BUILT_IN_SEARCH_ENGINES) {
      assert.equal(mgr.updateCustomSearchEngine(builtIn.id, { name: 'Hacked' }).ok, false);
      assert.equal(mgr.deleteCustomSearchEngine(builtIn.id).ok, false);
    }

    // Supports at least 30 custom engines
    assert.ok(MAX_CUSTOM_SEARCH_ENGINES >= 30);

    // Delete custom engine
    const deleted = mgr.deleteCustomSearchEngine(added.engine.id);
    assert.equal(deleted.ok, true);
    assert.equal(mgr.getSearchEngineById(added.engine.id), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 7 & 8. Default engine persistence & fallback after deleting active custom engine
test('7-8. Persists default engine across restarts and falls back to DuckDuckGo when active custom engine is deleted', () => {
  const dir = createTempDir();
  try {
    const mgr = new JarvisBrowserManager({ dataDir: dir });
    assert.equal(mgr.getState().defaultSearchEngineId, DEFAULT_SEARCH_ENGINE_ID);

    assert.equal(mgr.setDefaultSearchEngine('google').ok, true);
    const reloaded = new JarvisBrowserManager({ dataDir: dir });
    assert.equal(reloaded.getState().defaultSearchEngineId, 'google');
    assert.equal(reloaded.getState().searchEngineUrl, 'https://www.google.com/search?q={query}');

    // Set custom engine as default, persist, then delete it -> fallback to duckduckgo
    const custom = reloaded.addCustomSearchEngine({
      name: 'Marginalia',
      urlTemplate: 'https://search.marginalia.nu/search?query={query}',
    });
    assert.equal(reloaded.setDefaultSearchEngine(custom.engine.id).ok, true);

    const reloaded2 = new JarvisBrowserManager({ dataDir: dir });
    assert.equal(reloaded2.getState().defaultSearchEngineId, custom.engine.id);

    // Built-in engines are NOT duplicated in persisted browser-state.json
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'browser-state.json'), 'utf8'));
    assert.equal(disk.customSearchEngines.length, 1);
    assert.equal(disk.customSearchEngines[0].id, custom.engine.id);

    // Restore default without removing custom engines keeps custom list intact
    reloaded2.restoreDefaultSearchEngines({ removeCustom: false });
    assert.equal(reloaded2.getState().defaultSearchEngineId, 'duckduckgo');
    assert.equal(reloaded2.getState().searchEngines.some((e) => e.id === custom.engine.id), true);

    // Deleting active custom engine automatically falls back to duckduckgo
    reloaded2.setDefaultSearchEngine(custom.engine.id);
    assert.equal(reloaded2.deleteCustomSearchEngine(custom.engine.id).ok, true);
    assert.equal(reloaded2.getState().defaultSearchEngineId, 'duckduckgo');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 9. Per-search engine override without modifying default
test('9. Per-search engine override uses requested engine without altering global default', () => {
  const dir = createTempDir();
  try {
    const mgr = new JarvisBrowserManager({ dataDir: dir });
    mgr.createTab('about:blank', true);
    assert.equal(mgr.getState().defaultSearchEngineId, 'duckduckgo');

    const res = mgr.navigate('electron webcontentsview', undefined, { engineId: 'google' });
    assert.equal(res.ok, true);
    assert.equal(res.search.engineId, 'google');
    assert.equal(res.search.engineName, 'Google');
    assert.match(mgr.getState().tabs[0].url, /^https:\/\/www\.google\.com\/search\?q=/);
    // Default remains DuckDuckGo
    assert.equal(mgr.getState().defaultSearchEngineId, 'duckduckgo');

    // Explicit search() works even for dot-containing text
    const dotSearch = mgr.search('node.js', { engineId: 'bing' });
    assert.equal(dotSearch.ok, true);
    assert.match(dotSearch.search.url, /^https:\/\/www\.bing\.com\/search\?q=node\.js$/);
    assert.equal(mgr.getState().defaultSearchEngineId, 'duckduckgo');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 10. Proper RFC 3986 encoding + immune to $&, $1, $$ replacement bugs
test('10. Properly encodes spaces, Unicode, &, ?, #, +, %, $&, and punctuation', () => {
  const query = `C++ & "café"? #1 100% $& $1 $$ !'()*`;
  const encoded = encodeSearchQuery(query);
  assert.ok(!encoded.includes(' '));
  assert.ok(!encoded.includes('&'));
  assert.ok(!encoded.includes('?'));
  assert.ok(!encoded.includes('#'));
  assert.ok(!encoded.includes('+'));
  assert.ok(!encoded.includes('!'));
  assert.ok(!encoded.includes("'"));
  assert.ok(!encoded.includes('('));
  assert.ok(!encoded.includes(')'));
  assert.ok(!encoded.includes('*'));
  assert.equal(decodeURIComponent(encoded), query);

  const built = buildSearchUrl('https://www.google.com/search?q={query}', 'cost $& $1 $$');
  assert.equal(built.ok, true);
  const parsed = new URL(built.url);
  assert.equal(parsed.searchParams.get('q'), 'cost $& $1 $$');
});

// 11 & 12. Security validation: dangerous schemes, private hosts, placeholder position
test('11-12. Rejects dangerous schemes, private hosts, credentials, and placeholders outside path/query', () => {
  const invalidTemplates = [
    '',
    null,
    'https://example.com/search',
    'javascript:alert({query})',
    'file:///{query}',
    'data:text/html,{query}',
    'ftp://example.com/search?q={query}',
    'https://user:pass@example.com/search?q={query}',
    'https://user:{query}@example.com/search',
    'http://localhost:8080/search?q={query}',
    'http://127.0.0.1:8080/search?q={query}',
    'http://192.168.1.5/search?q={query}',
    'http://10.0.0.2/search?q={query}',
    'http://169.254.169.254/search?q={query}',
    'http://metadata.google.internal/search?q={query}',
    'http://[::1]/search?q={query}',
    'https://{query}.evil.com/search',
    '{query}://example.com/search',
    'https://example.com:{query}/search',
    'https://example.com/search#{query}',
    `https://example.com/search?q={query}&pad=${'a'.repeat(MAX_SEARCH_TEMPLATE_LENGTH)}`,
    'https://example.com/search?q={query}\u0000',
  ];

  for (const tpl of invalidTemplates) {
    const res = validateSearchUrlTemplate(tpl);
    assert.equal(res.ok, false, `Expected template to be rejected: ${String(tpl)}`);
  }

  // Valid pathname placeholder is allowed
  assert.equal(validateSearchUrlTemplate('https://en.wikipedia.org/wiki/Special:Search/{query}').ok, true);
  assert.equal(validateSearchUrlTemplate('https://www.startpage.com/sp/search?query={query}').ok, true);
});

// 13. Safe loading of corrupted persisted engine definitions
test('13. Drops corrupted or malicious persisted custom engines and search history entries on load', () => {
  const dir = createTempDir();
  try {
    fs.writeFileSync(
      path.join(dir, 'browser-state.json'),
      JSON.stringify({
        homeUrl: 'https://duckduckgo.com',
        defaultSearchEngineId: 'custom-evil',
        customSearchEngines: [
          { id: 'google', name: 'Hijack Google', urlTemplate: 'https://evil.example/?q={query}' },
          { id: 'custom-evil', name: 'Evil', urlTemplate: 'javascript:alert({query})' },
          { id: 'custom-local', name: 'Local', urlTemplate: 'http://127.0.0.1:9999/?q={query}' },
          { id: 'custom-host', name: 'HostInject', urlTemplate: 'https://{query}.evil.example/' },
          { id: 'custom-good', name: 'Good Engine', urlTemplate: 'https://good.example/search?q={query}' },
        ],
        searchHistory: [
          { id: 'sh-bad-url', query: 'ok', engineId: 'google', engineName: 'Google', url: 'file:///etc/passwd', searchedAt: new Date().toISOString() },
          { id: 'sh-empty', query: '   ', engineId: 'google', engineName: 'Google', url: 'https://www.google.com/search?q=x', searchedAt: new Date().toISOString() },
          { id: 'sh-ok', query: 'sqlite fts5', engineId: 'google', engineName: 'Google', url: 'https://www.google.com/search?q=sqlite%20fts5', searchedAt: new Date().toISOString() },
        ],
      })
    );

    const mgr = new JarvisBrowserManager({ dataDir: dir });
    const state = mgr.getState();
    assert.equal(state.defaultSearchEngineId, 'duckduckgo');
    assert.equal(state.searchEngines.find((e) => e.id === 'google').urlTemplate, 'https://www.google.com/search?q={query}');
    assert.equal(state.searchEngines.some((e) => e.id === 'custom-evil'), false);
    assert.equal(state.searchEngines.some((e) => e.id === 'custom-local'), false);
    assert.equal(state.searchEngines.some((e) => e.id === 'custom-host'), false);
    assert.equal(state.searchEngines.some((e) => e.id === 'custom-good'), true);
    assert.equal(state.searchHistory.length, 1);
    assert.equal(state.searchHistory[0].id, 'sh-ok');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 14, 15, 16, 17, 18, 19. Search history lifecycle, filtering metadata, repeat, delete, clear separation
test('14-19. Records, persists, distinguishes engines, repeats, deletes, and clears search history without touching browsing history', () => {
  const dir = createTempDir();
  try {
    const mgr = new JarvisBrowserManager({ dataDir: dir });
    mgr.createTab('about:blank', true);

    // Same query on two different engines stays distinct
    mgr.search('local llm benchmarks', { engineId: 'duckduckgo' });
    mgr.search('local llm benchmarks', { engineId: 'google' });
    const custom = mgr.addCustomSearchEngine({ name: 'Docs Search', urlTemplate: 'https://docs.example.org/search?q={query}' });
    mgr.search('webcontentsview', { engineId: custom.engine.id });
    mgr.recordHistory('https://example.com/article', 'Example Article');

    const state = mgr.getState();
    assert.equal(state.searchHistory.length, 3);
    assert.equal(state.history.length, 1);
    assert.equal(state.searchHistory[0].engineId, custom.engine.id);
    assert.equal(state.searchHistory[0].engineName, 'Docs Search');
    assert.equal(state.searchHistory[1].engineId, 'google');
    assert.equal(state.searchHistory[2].engineId, 'duckduckgo');

    // Persistence across restart
    const mgr2 = new JarvisBrowserManager({ dataDir: dir });
    assert.equal(mgr2.getState().searchHistory.length, 3);
    assert.equal(mgr2.getState().history.length, 1);

    // Repeat search uses original engine (Google) even though default is DuckDuckGo
    const googleEntry = mgr2.getState().searchHistory.find((e) => e.engineId === 'google');
    const repeated = mgr2.repeatSearch(googleEntry.id);
    assert.equal(repeated.ok, true);
    assert.equal(repeated.search.engineId, 'google');
    assert.equal(mgr2.getState().defaultSearchEngineId, 'duckduckgo');

    // Repeat after custom engine deleted falls back to current default without mutating it
    mgr2.setDefaultSearchEngine('bing');
    const customEntry = mgr2.getState().searchHistory.find((e) => e.engineId === custom.engine.id);
    mgr2.deleteCustomSearchEngine(custom.engine.id);
    const repeatedFallback = mgr2.repeatSearch(customEntry.id);
    assert.equal(repeatedFallback.ok, true);
    assert.equal(repeatedFallback.search.engineId, 'bing');
    assert.equal(mgr2.getState().defaultSearchEngineId, 'bing');

    // Delete individual entry
    const beforeDelete = mgr2.getState().searchHistory.length;
    assert.equal(mgr2.removeSearchHistoryEntry(googleEntry.id).ok, true);
    assert.equal(mgr2.getState().searchHistory.length, beforeDelete - 1);

    // Clear browsing history does NOT clear search history
    mgr2.clearHistory();
    assert.equal(mgr2.getState().history.length, 0);
    assert.ok(mgr2.getState().searchHistory.length > 0);

    // Restore a browsing history item, then clear search history -> browsing history untouched
    mgr2.recordHistory('https://example.org/keep', 'Keep');
    mgr2.toggleBookmark('https://example.org/keep', 'Keep');
    mgr2.clearSearchHistory();
    assert.equal(mgr2.getState().searchHistory.length, 0);
    assert.equal(mgr2.getState().history.length, 1);
    assert.equal(mgr2.getState().bookmarks.length, 1);
    assert.equal(mgr2.getState().defaultSearchEngineId, 'bing');

    // Cap enforcement at MAX_SEARCH_HISTORY_ITEMS (300)
    for (let i = 0; i < MAX_SEARCH_HISTORY_ITEMS + 15; i += 1) {
      mgr2.recordSearchHistory({
        query: `query ${i}`,
        engineId: 'bing',
        engineName: 'Bing',
        url: `https://www.bing.com/search?q=query%20${i}`,
      });
    }
    assert.equal(mgr2.getState().searchHistory.length, MAX_SEARCH_HISTORY_ITEMS);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 20, 21, 22. No search history for ordinary URLs/reloads/redirects/double-submit; existing features work
test('20-22. Ignores ordinary URLs, reloads, redirects, and double-submits; preserves tabs, bookmarks, and downloads', async () => {
  const dir = createTempDir();
  const { electron, createdViews } = createMockElectron();
  try {
    const mgr = new JarvisBrowserManager({ dataDir: dir, electron, getDownloadsDir: () => dir });
    const tab = mgr.createTab('about:blank', true);
    assert.equal(tab.ok, true);

    mgr.navigate('https://example.com/page', tab.tabId);
    mgr.navigate('docs.python.org/3/', tab.tabId);
    mgr.navigate('about:blank', tab.tabId);

    // Simulate reload, redirect, did-stop-loading events
    const wc = createdViews[0].webContents;
    wc._url = 'https://www.google.com/search?q=not+recorded+via+event';
    wc._title = 'Google';
    wc.emit('will-redirect', { preventDefault() {} }, wc._url);
    wc.emit('did-stop-loading');
    mgr.reload(tab.tabId);
    mgr.goBack(tab.tabId);
    mgr.goForward(tab.tabId);

    assert.equal(mgr.getState().searchHistory.length, 0);
    assert.equal(mgr.getState().history.length, 1);

    // Double submit within duplicate window creates only 1 search history entry
    mgr.navigate('typescript narrow types', tab.tabId);
    mgr.navigate('typescript narrow types', tab.tabId);
    assert.equal(mgr.getState().searchHistory.length, 1);

    // Clear session data preserves search history by default
    await mgr.clearSessionData({ clearSearchHistory: false });
    assert.equal(mgr.getState().history.length, 0);
    assert.equal(mgr.getState().searchHistory.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 23. Regression test: BrowserView mount does NOT overwrite persisted settings; SettingsView uses type="text"
test('23. BrowserView does not overwrite saved search engine on mount and SettingsView uses text input for templates', () => {
  const browserViewSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'BrowserView.tsx'), 'utf8');
  assert.ok(!/browserUpdateSettings\s*\(\s*\{\s*homeUrl:\s*defaultHomeUrl/.test(browserViewSrc));
  assert.match(browserViewSrc, /isOverlayOpen\s*=\s*Boolean\(drawerTab \|\| askConsentOpen \|\| engineMenuOpen\)/);

  const settingsSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'SettingsView.tsx'), 'utf8');
  assert.ok(!/type="url"[\s\S]{0,120}searchEngineUrl/.test(settingsSrc));
  assert.match(settingsSrc, /Fallback Search Template/);
});

// 24. IPC sender validation and payload validation
test('24. Enforces trusted IPC sender origin and validates all Stage 4 search engine and history handlers', async () => {
  const dir = createTempDir();
  try {
    const browser = new JarvisBrowserManager({ dataDir: dir });
    const handlers = createIpcHandlers({
      electronDir: __dirname,
      getLocalOrigin: () => 'http://127.0.0.1:43123',
      getMainWindow: () => null,
      getStartupSnapshot: () => ({}),
      getDataDir: () => dir,
      isDevMode: () => false,
      getBrowserManager: () => browser,
    });

    const trusted = { senderFrame: { url: 'http://127.0.0.1:43123/' } };
    const untrusted = { senderFrame: { url: 'https://evil.example/' } };

    for (const ch of [
      'jarvis:browser-search',
      'jarvis:browser-set-default-search-engine',
      'jarvis:browser-add-search-engine',
      'jarvis:browser-update-search-engine',
      'jarvis:browser-delete-search-engine',
      'jarvis:browser-restore-default-search-engines',
      'jarvis:browser-repeat-search',
      'jarvis:browser-remove-search-history',
      'jarvis:browser-clear-search-history',
    ]) {
      await assert.rejects(() => handlers[ch](untrusted, 'x', {}), /Unauthorized IPC sender origin/);
    }

    assert.equal((await handlers['jarvis:browser-add-search-engine'](trusted, { name: 'Bad', urlTemplate: 'javascript:alert({query})' })).ok, false);
    assert.equal((await handlers['jarvis:browser-add-search-engine'](trusted, { name: 'Bad', urlTemplate: 'https://{query}.evil.com/' })).ok, false);
    assert.equal((await handlers['jarvis:browser-update-settings'](trusted, { searchEngineUrl: 'http://127.0.0.1/?q={query}' })).ok, false);

    const added = await handlers['jarvis:browser-add-search-engine'](trusted, {
      name: 'Wikipedia',
      urlTemplate: 'https://en.wikipedia.org/wiki/Special:Search/{query}',
    });
    assert.equal(added.ok, true);
    assert.equal((await handlers['jarvis:browser-set-default-search-engine'](trusted, added.engine.id)).ok, true);

    const searched = await handlers['jarvis:browser-search'](trusted, 'Electron', {});
    assert.equal(searched.ok, true);
    assert.equal(searched.search.url, 'https://en.wikipedia.org/wiki/Special:Search/Electron');

    const cleared = await handlers['jarvis:browser-clear-search-history'](trusted);
    assert.equal(cleared.ok, true);
    assert.equal(cleared.state.searchHistory.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 25. Legacy browser-state.json backward compatibility
test('25. Migrates legacy browser-state.json searchEngineUrl cleanly without losing existing data', () => {
  const dirCustom = createTempDir();
  const dirBuiltIn = createTempDir();
  const dirInvalid = createTempDir();
  try {
    // Legacy custom searchEngineUrl preserved as migrated custom engine
    fs.writeFileSync(
      path.join(dirCustom, 'browser-state.json'),
      JSON.stringify({
        homeUrl: 'https://example.com',
        searchEngineUrl: 'https://search.example.net/find?term={query}',
        bookmarks: [{ id: 'bm-1', url: 'https://example.com/', title: 'Example', createdAt: '2026-01-01T00:00:00Z' }],
        history: [{ id: 'hi-1', url: 'https://example.com/page', title: 'Page', visitedAt: '2026-01-01T00:00:00Z' }],
      })
    );
    const mgrCustom = new JarvisBrowserManager({ dataDir: dirCustom });
    assert.equal(mgrCustom.getState().defaultSearchEngineId, 'custom-migrated');
    assert.equal(mgrCustom.getState().searchEngineUrl, 'https://search.example.net/find?term={query}');
    assert.equal(mgrCustom.getState().bookmarks.length, 1);
    assert.equal(mgrCustom.getState().history.length, 1);
    assert.deepEqual(mgrCustom.getState().searchHistory, []);

    // Legacy built-in URL maps cleanly to built-in ID
    fs.writeFileSync(
      path.join(dirBuiltIn, 'browser-state.json'),
      JSON.stringify({
        homeUrl: 'https://www.startpage.com',
        searchEngineUrl: 'https://www.startpage.com/sp/search?query={query}',
      })
    );
    const mgrBuiltIn = new JarvisBrowserManager({ dataDir: dirBuiltIn });
    assert.equal(mgrBuiltIn.getState().defaultSearchEngineId, 'startpage');

    // Legacy invalid URL falls back safely to DuckDuckGo
    fs.writeFileSync(
      path.join(dirInvalid, 'browser-state.json'),
      JSON.stringify({
        searchEngineUrl: 'javascript:alert({query})',
      })
    );
    const mgrInvalid = new JarvisBrowserManager({ dataDir: dirInvalid });
    assert.equal(mgrInvalid.getState().defaultSearchEngineId, 'duckduckgo');
  } finally {
    fs.rmSync(dirCustom, { recursive: true, force: true });
    fs.rmSync(dirBuiltIn, { recursive: true, force: true });
    fs.rmSync(dirInvalid, { recursive: true, force: true });
  }
});
