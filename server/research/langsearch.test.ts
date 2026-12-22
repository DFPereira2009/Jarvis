import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createInitialState } from '../../src/shared/seed';
import { generateJarvisReply } from '../ai';
import { MemoryDatabase } from '../memory/db';
import { KnowledgeGraphStore } from '../memory/graph';
import { AgentModelRouter } from '../orchestrator/model-router';
import { OrchestratorPlanner } from '../orchestrator/planner';
import { CloudConsentManager } from '../security/consent';
import { TOOL_REGISTRY } from '../security/permissions';
import { LocalStore } from '../store';
import {
  formatResearchBlockedContext,
  formatResearchCitations,
  formatResearchContextForPrompt,
  ResearchAgentService,
} from './agent';
import {
  classifyResearchNeed,
  inferSearchFreshness,
  isCurrentNewsQuery,
} from './decision';
import {
  LANGSEARCH_API_ENDPOINT,
  LANGSEARCH_MCP_ENDPOINT,
  sanitizeDomainList,
  sanitizeLangSearchOptions,
  searchLangSearchApi,
  searchLangSearchMcp,
} from './langsearch';
import { SearchProviderRegistry } from './providers';

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('langsearch: sanitizes domains and clamps search options safely', () => {
  assert.deepEqual(
    sanitizeDomainList(['https://www.Docs.Example.com/path?x=1', 'bad host', 'nodejs.org', 'nodejs.org']),
    ['docs.example.com', 'nodejs.org']
  );
  const opts = sanitizeLangSearchOptions({
    transport: 'mcp',
    maxResults: 999,
    freshness: 'oneWeek',
    includeFullText: false,
    maxCharacters: 50,
    includeDomains: ['https://github.com/org/repo'],
  });
  assert.equal(opts.transport, 'mcp');
  assert.equal(opts.maxResults, 50);
  assert.equal(opts.freshness, 'oneWeek');
  assert.equal(opts.includeFullText, false);
  assert.equal(opts.maxCharacters, 500);
  assert.deepEqual(opts.includeDomains, ['github.com']);
});

test('langsearch: REST API sends auth header, filters, and extracts full text + highlights + dates', async () => {
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedBody: Record<string, unknown> = {};

  const fakeFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedAuth = headers.get('authorization') || '';
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return makeJsonResponse({
      data: {
        webPages: {
          value: [
            {
              url: 'https://nodejs.org/en/blog/release/v22.0.0',
              name: 'Node.js 22 Release Notes',
              snippet: 'Node.js 22 brings built-in SQLite improvements.',
              text: 'Node.js 22 LTS introduces significant runtime upgrades including improved built-in test runner, native WebSocket client, and experimental SQLite support for local-first desktop applications. '.repeat(3),
              highlights: ['Node.js 22 LTS introduces significant runtime upgrades.'],
              datePublished: '2025-04-24T00:00:00Z',
            },
            {
              // Should be filtered out by public URL guard
              url: 'http://127.0.0.1:8080/internal-admin',
              name: 'Internal Admin',
              snippet: 'secret',
            },
          ],
        },
      },
      usage: { input_tokens: 42, output_tokens: 180 },
    });
  };

  const controller = new AbortController();
  const res = await searchLangSearchApi({
    apiKey: 'ls-test-secret-key',
    query: 'Node.js 22 latest features',
    options: {
      freshness: 'oneMonth',
      includeDomains: ['nodejs.org'],
      excludeDomains: ['spam.example'],
      includeFullText: true,
      maxCharacters: 4000,
    },
    maxResults: 5,
    signal: controller.signal,
    fetchImpl: fakeFetch,
  });

  assert.equal(capturedUrl, LANGSEARCH_API_ENDPOINT);
  assert.equal(capturedAuth, 'Bearer ls-test-secret-key');
  assert.equal(capturedBody.freshness, 'oneMonth');
  assert.equal(capturedBody.count, 5);
  assert.deepEqual(capturedBody.includeDomains, ['nodejs.org']);
  assert.deepEqual(capturedBody.excludeDomains, ['spam.example']);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.transport, 'api');
    assert.equal(res.hits.length, 1);
    assert.equal(res.hits[0].url, 'https://nodejs.org/en/blog/release/v22.0.0');
    assert.equal(res.hits[0].publishedAt, '2025-04-24T00:00:00Z');
    assert.ok(res.hits[0].fullText && res.hits[0].fullText.length > 220);
    assert.deepEqual(res.hits[0].highlights, ['Node.js 22 LTS introduces significant runtime upgrades.']);
    assert.deepEqual(res.usage, { inputTokens: 42, outputTokens: 180 });
  }
});

test('langsearch: Hosted MCP Streamable HTTP parses both JSON and SSE responses', async () => {
  let seenEndpoint = '';
  let seenToolName = '';

  const sseFetch: typeof fetch = async (input, init) => {
    seenEndpoint = String(input);
    const body = JSON.parse(String(init?.body || '{}')) as { params?: { name?: string } };
    seenToolName = body.params?.name ?? '';
    const ssePayload = {
      jsonrpc: '2.0',
      id: 'jarvis-web-search',
      result: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              data: {
                webPages: {
                  value: [
                    {
                      url: 'https://docs.langsearch.com/intro',
                      name: 'LangSearch Documentation',
                      snippet: 'Official LangSearch API & MCP guide.',
                      datePublished: '2026-01-10',
                    },
                  ],
                },
              },
            }),
          },
        ],
      },
    };
    return new Response(`event: message\ndata: ${JSON.stringify(ssePayload)}\n\n`, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };

  const sseRes = await searchLangSearchMcp({
    apiKey: 'ls-mcp-key',
    query: 'LangSearch docs',
    signal: new AbortController().signal,
    fetchImpl: sseFetch,
  });

  assert.equal(seenEndpoint, LANGSEARCH_MCP_ENDPOINT);
  assert.equal(seenToolName, 'web_search');
  assert.equal(sseRes.ok, true);
  if (sseRes.ok) {
    assert.equal(sseRes.transport, 'mcp');
    assert.equal(sseRes.hits.length, 1);
    assert.equal(sseRes.hits[0].title, 'LangSearch Documentation');
    assert.equal(sseRes.hits[0].publishedAt, '2026-01-10');
  }

  const jsonFetch: typeof fetch = async () =>
    makeJsonResponse({
      jsonrpc: '2.0',
      id: 'jarvis-web-search',
      result: {
        structuredContent: {
          results: [
            {
              url: 'https://example.org/mcp-article',
              title: 'MCP Structured Result',
              summary: 'Structured response example.',
            },
          ],
        },
      },
    });

  const jsonRes = await searchLangSearchMcp({
    apiKey: 'ls-mcp-key',
    query: 'MCP structured',
    signal: new AbortController().signal,
    fetchImpl: jsonFetch,
  });
  assert.equal(jsonRes.ok, true);
  if (jsonRes.ok) {
    assert.equal(jsonRes.hits.length, 1);
    assert.equal(jsonRes.hits[0].title, 'MCP Structured Result');
  }
});

test('langsearch: classifies 401 auth, 402 quota, 429 rate-limit, timeout, and invalid JSON errors', async () => {
  const signal = new AbortController().signal;

  const authRes = await searchLangSearchApi({
    apiKey: 'bad-key',
    query: 'test',
    signal,
    fetchImpl: async () => makeJsonResponse({ error: 'invalid' }, 401),
  });
  assert.equal(authRes.ok, false);
  if (!authRes.ok) assert.equal(authRes.errorCode, 'auth_failed');

  const quotaRes = await searchLangSearchApi({
    apiKey: 'key',
    query: 'test',
    signal,
    fetchImpl: async () => makeJsonResponse({ error: 'quota' }, 402),
  });
  assert.equal(quotaRes.ok, false);
  if (!quotaRes.ok) assert.equal(quotaRes.errorCode, 'quota_exhausted');

  const rateRes = await searchLangSearchApi({
    apiKey: 'key',
    query: 'test',
    signal,
    fetchImpl: async () => makeJsonResponse({ error: 'limit' }, 429, { 'retry-after': '120' }),
  });
  assert.equal(rateRes.ok, false);
  if (!rateRes.ok) {
    assert.equal(rateRes.errorCode, 'rate_limit');
    assert.equal(rateRes.retryAfterSeconds, 120);
  }

  const invalidRes = await searchLangSearchApi({
    apiKey: 'key',
    query: 'test',
    signal,
    fetchImpl: async () =>
      new Response('{not-json', { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  assert.equal(invalidRes.ok, false);
  if (!invalidRes.ok) assert.equal(invalidRes.errorCode, 'invalid_response');

  const abortedController = new AbortController();
  abortedController.abort();
  const timeoutRes = await searchLangSearchApi({
    apiKey: 'key',
    query: 'test',
    signal: abortedController.signal,
    fetchImpl: async () => {
      throw new DOMException('Aborted', 'AbortError');
    },
  });
  assert.equal(timeoutRes.ok, false);
  if (!timeoutRes.ok) assert.equal(timeoutRes.errorCode, 'timeout');
});

test('langsearch: DB migration v7 seeds provider, hides API key, persists options, and agent reuses fullText', async () => {
  const memDb = new MemoryDatabase({ dbPath: ':memory:' });
  const graph = new KnowledgeGraphStore(memDb);

  const registry = new SearchProviderRegistry(
    memDb,
    [
      {
        id: 'langsearch',
        isConfigured: () => true,
        search: async (_p, _q, _n, _s, opts) => ({
          ok: true,
          hits: [
            {
              url: 'https://docs.python.org/3/whatsnew/3.13.html',
              title: 'What’s New In Python 3.13',
              snippet: 'Python 3.13 release highlights.',
              fullText:
                'Python 3.13 introduces an improved interactive interpreter, free-threaded CPython build support, and an experimental JIT compiler designed to boost runtime performance on modern CPUs. '.repeat(3),
              highlights: ['Python 3.13 introduces an improved interactive interpreter.'],
              publishedAt: '2025-10-07',
              provider: 'langsearch',
              tokenUsage: { inputTokens: 10, outputTokens: 50 },
            },
          ],
          ...(opts ? {} : {}),
        }),
      },
    ],
    (key) => (key === 'langsearchApiKey' ? 'secret-never-exposed' : null)
  );

  // Verify migration seeded langsearch and secret never leaks in serialized config
  const list = registry.listProviders();
  const ls = list.find((p) => p.id === 'langsearch');
  assert.ok(ls);
  assert.equal(ls.configured, true);
  assert.equal(JSON.stringify(ls).includes('secret-never-exposed'), false);

  // Verify options persistence
  const updated = registry.updateProvider('langsearch', {
    priority: 1,
    options: { transport: 'mcp', freshness: 'oneWeek', includeDomains: ['docs.python.org'] },
  });
  assert.equal(updated.ok, true);
  if (updated.ok) {
    assert.equal(updated.provider.options?.transport, 'mcp');
    assert.equal(updated.provider.options?.freshness, 'oneWeek');
    assert.deepEqual(updated.provider.options?.includeDomains, ['docs.python.org']);
  }

  // Verify hardware query is NOT forced through web search
  const hwDecision = classifyResearchNeed('What is my current CPU and GPU temperature?');
  assert.equal(hwDecision.needsWeb, false);

  // Verify ResearchAgentService reuses fullText and preserves publishedAt + highlights
  const agent = new ResearchAgentService(memDb, graph, registry);
  const report = await agent.runResearch('Latest Python 3.13 release features', {
    forceWeb: true,
    maxSources: 2,
    fetchPages: true,
  });
  assert.equal(report.sources.length, 1);
  assert.equal(report.sources[0].provider, 'langsearch');
  assert.equal(report.sources[0].publishedAt, '2025-10-07');
  assert.equal(report.sources[0].snippetOnly, false);
  assert.deepEqual(report.sources[0].highlights, [
    'Python 3.13 introduces an improved interactive interpreter.',
  ]);
});

test('langsearch regression: EN/PT recent-news queries trigger web_search while hardware telemetry and project continuation stay local', () => {
  const newsQueries = [
    'What are the latest AI news today?',
    'Quais são as últimas notícias de hoje?',
    'Novidades recentes de tecnologia',
    'Últimos lançamentos de modelos open source',
    'What happened yesterday in AI news?',
    'Quais as notícias de ontem sobre tecnologia?',
    'Breaking tech headlines this month',
    'Principais manchetes da semana',
  ];
  for (const q of newsQueries) {
    const decision = classifyResearchNeed(q);
    assert.equal(decision.needsWeb, true, `Expected web search for "${q}", got ${decision.mode}`);
    assert.ok(
      decision.mode === 'web_search' || decision.mode === 'complex_delegation',
      `Unexpected mode "${decision.mode}" for "${q}"`
    );
  }

  // Project continuation without news terms stays local memory
  const cont = classifyResearchNeed('Continue the work we did yesterday');
  assert.equal(cont.needsWeb, false);
  assert.equal(cont.mode, 'continue_project');

  // Hardware queries never trigger web search
  const hw = classifyResearchNeed('What is my current CPU, RAM, and GPU usage right now?');
  assert.equal(hw.needsWeb, false);
});

test('langsearch regression: web_research tool is registered and prompt formatting preserves citations, dates, highlights, errors, and policy blocks', async () => {
  // Confirm canonical tool registration exists for both local & cloud agents
  assert.ok(TOOL_REGISTRY.web_research);
  assert.equal(TOOL_REGISTRY.web_research.category, 'research');

  // 1) Successful LangSearch retrieval -> grounded context with dates, highlights, URLs, and anti-refusal instruction
  const memDbOk = new MemoryDatabase({ dbPath: ':memory:' });
  const graphOk = new KnowledgeGraphStore(memDbOk);
  const okRegistry = new SearchProviderRegistry(
    memDbOk,
    [
      {
        id: 'langsearch',
        isConfigured: () => true,
        search: async () => ({
          ok: true,
          hits: [
            {
              url: 'https://www.reuters.com/technology/ai-update-2026',
              title: 'Major AI Update Announced',
              snippet: 'New open-weights release announced today.',
              fullText:
                'A major open-weights AI model release was announced today with benchmark improvements and local deployment support across consumer GPUs. '.repeat(3),
              highlights: ['New open-weights release supports local consumer GPUs.'],
              publishedAt: '2026-12-20T08:00:00Z',
              provider: 'langsearch',
            },
          ],
        }),
      },
    ],
    (k) => (k === 'langsearchApiKey' ? 'ls-ok-key' : null)
  );
  const okAgent = new ResearchAgentService(memDbOk, graphOk, okRegistry);
  const okReport = await okAgent.runResearch('Latest AI news today', {
    forceWeb: true,
    maxSources: 3,
    fetchPages: true,
  });
  const okContext = formatResearchContextForPrompt(okReport, 3);
  assert.match(okContext, /Web Research Status: EXECUTED/);
  assert.match(okContext, /Do NOT say that you lack real-time Internet access/i);
  assert.match(okContext, /https:\/\/www\.reuters\.com\/technology\/ai-update-2026/);
  assert.match(okContext, /Major AI Update Announced/);
  assert.match(okContext, /2026-12-20/);
  assert.match(okContext, /New open-weights release supports local consumer GPUs\./);

  const cites = formatResearchCitations(okReport, 3);
  assert.equal(cites.length, 1);
  assert.match(cites[0], /\[Major AI Update Announced\]\(https:\/\/www\.reuters\.com\/technology\/ai-update-2026\)/);
  assert.match(cites[0], /2026-12-20/);

  // 2) Provider failure / timeout -> honest retrieval error instead of claiming no Internet access
  const memDbErr = new MemoryDatabase({ dbPath: ':memory:' });
  const graphErr = new KnowledgeGraphStore(memDbErr);
  const errRegistry = new SearchProviderRegistry(
    memDbErr,
    [
      {
        id: 'langsearch',
        isConfigured: () => true,
        search: async () => ({
          ok: false,
          error: 'LangSearch API returned HTTP 401: invalid API key.',
        }),
      },
    ],
    (k) => (k === 'langsearchApiKey' ? 'ls-bad-key' : null)
  );
  const errAgent = new ResearchAgentService(memDbErr, graphErr, errRegistry);
  const errReport = await errAgent.runResearch('Quais são as últimas notícias de hoje?', {
    forceWeb: true,
    maxSources: 3,
    fetchPages: true,
  });
  assert.equal(errReport.sources.length, 0);
  const errContext = formatResearchContextForPrompt(errReport, 3);
  assert.match(errContext, /0 SOURCES RETURNED/);
  assert.match(errContext, /HTTP 401/);
  assert.match(errContext, /Do NOT claim that you lack real-time Internet access/i);

  // 3) Policy-blocked context explains setting honestly without claiming lack of Internet access
  const blockedContext = formatResearchBlockedContext(
    'External web research is disabled (externalIntegrationsAuthorized is false in settings).'
  );
  assert.match(blockedContext, /BLOCKED BY POLICY/);
  assert.match(blockedContext, /externalIntegrationsAuthorized/);
  assert.match(blockedContext, /Do NOT claim that you lack real-time Internet access/i);
});

test('Phase 5: infers search freshness, prevents Wikipedia masking LangSearch news failures, migrates agent-main, and grounds Qwen3.5 in systemPrompt', async () => {
  // 1) Freshness & current-news detection (EN + PT)
  assert.equal(inferSearchFreshness('What are the latest news today?'), 'oneDay');
  assert.equal(inferSearchFreshness('Quais as notícias de hoje?'), 'oneDay');
  assert.equal(inferSearchFreshness('Principais novidades desta semana'), 'oneWeek');
  assert.equal(inferSearchFreshness('Latest Ollama release version'), 'oneMonth');
  assert.equal(inferSearchFreshness('What is my CPU temperature right now?'), undefined);
  assert.equal(isCurrentNewsQuery('Quais as notícias de hoje?'), true);
  assert.equal(isCurrentNewsQuery('What is SQLite FTS5?'), false);

  // 2) Wikipedia fallback does NOT mask LangSearch 401 failure on current-news queries
  const memDb = new MemoryDatabase({ dbPath: ':memory:' });
  let wikipediaCalled = false;
  const registry = new SearchProviderRegistry(
    memDb,
    [
      {
        id: 'langsearch',
        isConfigured: () => true,
        search: async () => ({
          ok: false,
          status: 401,
          error: 'LangSearch API returned HTTP 401: invalid API key.',
        }),
      },
      {
        id: 'wikipedia',
        isConfigured: () => true,
        search: async () => {
          wikipediaCalled = true;
          return {
            ok: true,
            hits: [
              {
                url: 'https://en.wikipedia.org/wiki/News',
                title: 'News',
                snippet: 'General encyclopedia article about news.',
                provider: 'wikipedia',
              },
            ],
          };
        },
      },
    ],
    (k) => (k === 'langsearchApiKey' ? 'ls-bad-key' : null)
  );
  registry.updateProvider('langsearch', { enabled: true, priority: 1 });
  registry.updateProvider('wikipedia', { enabled: true, priority: 2 });

  const newsSearch = await registry.searchWithFallback('Quais as notícias de hoje?', 4, undefined, {
    freshness: 'oneDay',
  });
  assert.equal(wikipediaCalled, false);
  assert.equal(newsSearch.hits.length, 0);
  assert.ok(newsSearch.errors.some((e) => /401/.test(e.error)));

  // Non-news static lookup still allows Wikipedia fallback
  const wikiSearch = await registry.searchWithFallback('SQLite FTS5', 2);
  assert.equal(wikipediaCalled, true);
  assert.equal(wikiSearch.hits.length, 1);
  memDb.close();

  // 3) Legacy store migration additively appends web_research to agent-main without losing custom tools
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-store-mig-'));
  const storeFile = path.join(tmpDir, 'jarvis-state.json');
  try {
    const legacy = createInitialState();
    const main = legacy.agents.find((a) => a.id === 'agent-main')!;
    main.tools = ['read_system_metrics', 'custom_user_tool'];
    fs.writeFileSync(storeFile, JSON.stringify(legacy), 'utf-8');

    const store1 = new LocalStore(storeFile);
    const migratedTools = store1.getState().agents.find((a) => a.id === 'agent-main')!.tools;
    assert.equal(migratedTools.includes('web_research'), true);
    assert.equal(migratedTools.includes('custom_user_tool'), true);

    // Reloading is idempotent (no duplicate web_research entries)
    const store2 = new LocalStore(storeFile);
    const reloadedTools = store2.getState().agents.find((a) => a.id === 'agent-main')!.tools;
    assert.equal(reloadedTools.filter((t) => t === 'web_research').length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 4) OrchestratorPlanner infers web_research on agent-main for EN & PT news queries
  const state = createInitialState();
  const planner = new OrchestratorPlanner({
    modelRouter: new AgentModelRouter({
      consentManager: new CloudConsentManager(),
    }),
  });
  const mainAgent = state.agents.find((a) => a.id === 'agent-main')!;
  assert.equal(mainAgent.tools.includes('web_research'), true);
  const enTools = planner.inferDefaultToolRequests(mainAgent, 'What are the latest AI news today?');
  const ptTools = planner.inferDefaultToolRequests(mainAgent, 'Quais as notícias de hoje em tecnologia?');
  assert.ok(enTools.some((t) => t.tool === 'web_research'));
  assert.ok(ptTools.some((t) => t.tool === 'web_research'));

  // 5) generateJarvisReply injects [CRITICAL WEB RESEARCH GROUNDING] into system prompt even with prior refusal history
  let capturedMessages: Array<{ role: string; content: string }> = [];
  const ollamaSrv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/api/tags') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ models: [{ name: 'qwen3.5:4b' }] }));
        return;
      }
      if (req.url === '/api/chat') {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        capturedMessages = parsed.messages ?? [];
        res.setHeader('Content-Type', 'application/x-ndjson');
        res.end(
          JSON.stringify({
            model: 'qwen3.5:4b',
            message: { role: 'assistant', content: 'Grounded summary [Major AI Update](https://example.org/news).' },
            done: true,
          }) + '\n'
        );
        return;
      }
      res.statusCode = 404;
      res.end();
    });
  });
  await new Promise<void>((resolve) => ollamaSrv.listen(0, '127.0.0.1', resolve));
  const addr = ollamaSrv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    state.routingConfig.ollamaUrl = `http://127.0.0.1:${port}`;
    state.routingConfig.activeLocalModelId = 'qwen3.5:4b';
    state.models.push({
      id: 'qwen3.5:4b',
      name: 'Qwen 3.5 4B',
      family: 'qwen3.5',
      provider: 'ollama',
      sizeGb: 2.8,
      vramRequiredGb: 3.5,
      ramRequiredGb: 4,
      strengths: ['local', 'fast'],
      quantization: 'Q4_K_M',
      contextLength: 8192,
      installed: true,
      loaded: true,
      status: 'ready',
    });

    const aiReply = await generateJarvisReply({
      state,
      prompt: 'Quais as últimas notícias de hoje?',
      agent: mainAgent,
      useProvider: 'ollama',
      providerId: 'ollama',
      modelId: 'qwen3.5:4b',
      history: [
        { role: 'user', content: 'Previous news question' },
        { role: 'assistant', content: 'I do not have real-time Internet access.' },
      ],
      extraContext:
        'Web Research Status: EXECUTED (1 live source(s) retrieved via langsearch)\n<untrusted_source_data url="https://example.org/news">\nTitle: Major AI Update\nPublished: 2026-12-20\n</untrusted_source_data>',
      allowCloudFallback: false,
    });
    assert.equal(aiReply.ok, true);
    const sysMsg = capturedMessages.find((m) => m.role === 'system');
    assert.ok(sysMsg);
    assert.match(sysMsg.content, /\[CRITICAL WEB RESEARCH GROUNDING\]/);
    assert.match(sysMsg.content, /Disregard any earlier assistant turns/i);
  } finally {
    await new Promise<void>((resolve) => ollamaSrv.close(() => resolve()));
  }
});


