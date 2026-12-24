import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryDatabase } from '../memory/db';
import { SearchProviderRegistry, classifyResearchError } from '../research/providers';
import { buildIntegrationCatalog } from './catalog';
import { ConfigManager } from '../config/config-manager';
import { validateConfigPatch } from '../security/validation';
import { createInitialState } from '../../src/shared/seed';

test('classifyResearchError categorizes all key failure modes accurately', () => {
  assert.equal(classifyResearchError({ notConfigured: true }), 'missing_key');
  assert.equal(classifyResearchError({ status: 401, message: 'Unauthorized' }), 'auth_failed');
  assert.equal(classifyResearchError({ status: 403, message: 'Invalid API key' }), 'auth_failed');
  assert.equal(classifyResearchError({ status: 402, message: 'Quota exceeded' }), 'quota_exhausted');
  assert.equal(classifyResearchError({ status: 429, message: 'Too many requests' }), 'rate_limit');
  assert.equal(classifyResearchError({ aborted: true, message: 'AbortError' }), 'timeout');
  assert.equal(classifyResearchError({ message: 'fetch failed ENOTFOUND' }), 'network_error');
  assert.equal(classifyResearchError({ message: 'Provider returned invalid JSON.' }), 'invalid_response');
  assert.equal(classifyResearchError({ status: 503, message: 'Bad gateway' }), 'service_error');
});

test('SearchProviderRegistry never marks key-only paid provider as healthy and reports fallbackUsed + errorCode', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-research-exp-'));
  const memDb = new MemoryDatabase({ dbPath: path.join(tmpDir, 'memory.sqlite') });
  try {
    const registry = new SearchProviderRegistry(
      memDb,
      [
        {
          id: 'langsearch',
          isConfigured: () => true,
          async search() {
            return { ok: false, status: 401, error: 'LangSearch API key rejected.' };
          },
        },
        {
          id: 'wikipedia',
          isConfigured: () => true,
          async search() {
            return {
              ok: true,
              hits: [
                {
                  url: 'https://en.wikipedia.org/wiki/SQLite',
                  title: 'SQLite',
                  snippet: 'Embedded relational database.',
                  provider: 'wikipedia',
                },
              ],
            };
          },
        },
      ],
      () => 'sk-test-only'
    );

    registry.updateProvider('langsearch', { enabled: true, priority: 1 });
    registry.updateProvider('wikipedia', { enabled: true, priority: 2 });

    // Paid provider with configured key MUST NOT be reported healthy without a real check
    const health = await registry.checkProviderHealth('langsearch');
    assert.ok(health);
    assert.equal(health.lastStatus, 'unknown');

    // Fallback succeeds when primary fails with 401 auth_failed
    const res = await registry.searchWithFallback('What is SQLite', 3);
    assert.equal(res.hits.length, 1);
    assert.equal(res.providersUsed[0], 'wikipedia');
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.errors[0].errorCode, 'auth_failed');
  } finally {
    memDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Integration catalog reports unverified (not Connected) for saved-but-untested keys and keeps planned items non-connectable', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-int-cat-'));
  const prevGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const memDb = new MemoryDatabase({ dbPath: path.join(tmpDir, 'memory.sqlite') });
  const configManager = new ConfigManager({ dataRoot: tmpDir });
  const mcpStub = { listServers: () => [] };
  const searchRegistry = new SearchProviderRegistry(memDb, [], (k) => configManager.secrets.getSecret(k));
  try {
    const fakeSecret = 'super-secret-value-1234567890';
    configManager.secrets.setSecret('geminiApiKey', fakeSecret);

    const catalog = buildIntegrationCatalog({
      getState: () => createInitialState(),
      configManager,
      secretStore: configManager.secrets,
      searchRegistry,
      mcpManager: mcpStub as never,
      isExternalAuthorized: () => true,
    });

    const gemini = catalog.items.find((i) => i.id === 'ai-gemini');
    assert.ok(gemini);
    assert.equal(gemini.status, 'unverified');
    assert.notEqual(gemini.status, 'connected');
    // Secret must NEVER appear raw in catalog JSON
    assert.equal(JSON.stringify(catalog).includes(fakeSecret), false);

    const discord = catalog.items.find((i) => i.id === 'planned-discord');
    assert.ok(discord);
    assert.equal(discord.status, 'planned');
    assert.equal(discord.implemented, false);
    assert.equal(discord.connectable, false);
  } finally {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    memDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validateConfigPatch accepts valid browser and research sections and rejects invalid inputs', () => {
  const ok = validateConfigPatch({
    patch: {
      browser: {
        homeUrl: 'https://duckduckgo.com',
        searchEngineUrl: 'https://duckduckgo.com/?q={query}',
        persistSession: true,
      },
      research: {
        autoResearchEnabled: true,
        maxSources: 5,
        fallbackEnabled: true,
        allowBrowserFallback: false,
      },
    },
  });
  assert.equal(ok.ok, true);

  assert.equal(
    validateConfigPatch({ patch: { browser: { homeUrl: 'javascript:alert(1)' } } }).ok,
    false
  );
  assert.equal(
    validateConfigPatch({ patch: { browser: { searchEngineUrl: 'https://duckduckgo.com/' } } }).ok,
    false
  );
  assert.equal(
    validateConfigPatch({ patch: { research: { maxSources: 25 } } }).ok,
    false
  );
});
