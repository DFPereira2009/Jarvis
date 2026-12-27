import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ANTI_FABRICATION_GROUNDING_RULES,
  buildTemporalRegionalContext,
  generateJarvisReply,
} from '../ai';
import { MemoryDatabase } from '../memory/db';
import { KnowledgeGraphStore } from '../memory/graph';
import {
  classifyResearchNeed,
  extractSearchQuery,
  inferSearchFreshness,
  isHostHardwareTelemetryQuery,
  isMetaCapabilityQuestion,
  isTimeSensitiveForWikipediaExclusion,
  resolveResearchDecisionWithHistory,
} from './decision';
import {
  formatResearchBlockedContext,
  formatResearchContextForPrompt,
  ResearchAgentService,
} from './agent';
import { extractStructuredContent } from './extractor';
import {
  classifyResearchError,
  createDefaultAdapters,
  redactProviderSecrets,
  resolveCountryCode,
  resolveLanguageCode,
  SearchProviderRegistry,
} from './providers';
import { createInitialState } from '../../src/shared/seed';
import type { ResearchReport } from '../../src/shared/types';

function makeTempRegistry(
  secrets: Partial<Record<'braveApiKey' | 'tavilyApiKey' | 'langsearchApiKey' | 'searxngToken', string>> = {}
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-remediation-'));
  const dbPath = path.join(dir, 'memory.sqlite');
  const memDb = new MemoryDatabase({ dbPath });
  const graph = new KnowledgeGraphStore(memDb);
  const registry = new SearchProviderRegistry(memDb, createDefaultAdapters((k) => secrets[k] ?? null));
  const agent = new ResearchAgentService(memDb, graph, registry);
  return {
    dir,
    memDb,
    graph,
    registry,
    agent,
    cleanup: () => {
      try {
        memDb.close();
      } catch {
        // ignore
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ============================================================================
// A. PT & EN Intent Recognition, Weather vs Hardware, Meta Exclusion & Accents
// ============================================================================

test('A1: Portuguese and English weather queries trigger web search with oneDay freshness', () => {
  const ctx = { now: new Date('2026-12-25T15:00:00Z'), timezone: 'Europe/Lisbon', locale: 'pt-PT' };
  const cases = [
    'amanhã vai chover?',
    'amanha vai chover?',
    'vai chover em Braga amanhã?',
    'como está o tempo em Lisboa hoje?',
    'qual a temperatura em Braga amanhã?',
    'qual a temperatura em Cabreiros amanha?',
    'will it rain tomorrow in Braga?',
    'what is the weather forecast today?',
  ];
  for (const q of cases) {
    const decision = classifyResearchNeed(q, ctx);
    assert.equal(decision.needsWeb, true, `Expected needsWeb=true for "${q}"`);
    assert.equal(decision.intentCategory, 'weather', `Expected weather category for "${q}"`);
    assert.equal(isHostHardwareTelemetryQuery(q), false, `Weather must not be hardware telemetry: "${q}"`);
    assert.equal(inferSearchFreshness(q), 'oneDay', `Expected oneDay freshness for "${q}"`);
    assert.equal(isTimeSensitiveForWikipediaExclusion(q, inferSearchFreshness(q), decision.intentCategory), true);
  }

  assert.match(extractSearchQuery('amanhã vai chover?', ctx), /2026-12-26/);
  assert.match(extractSearchQuery('vai chover em Braga amanhã?', ctx), /Braga/i);
  assert.match(extractSearchQuery('vai chover em Braga amanhã?', ctx), /2026-12-26/);
});

test('A2: Hardware temperatura stays local telemetry while weather temperatura searches web', () => {
  const hwCases = [
    'qual a temperatura da GPU?',
    'temperatura do CPU agora',
    'what is my CPU temperature?',
    'estado da RAM e GPU no meu PC',
  ];
  for (const q of hwCases) {
    assert.equal(isHostHardwareTelemetryQuery(q), true, `Expected hardware telemetry for "${q}"`);
    const decision = classifyResearchNeed(q);
    assert.equal(decision.needsWeb, false, `Expected needsWeb=false for hardware "${q}"`);
    assert.equal(decision.intentCategory, 'hardware');
  }
});

test('A3: News, latest versions, elections and explicit search expressions (PT/EN with/without accents)', () => {
  const cases: Array<{ q: string; freshness: 'oneDay' | 'oneWeek' | 'oneMonth' | undefined }> = [
    { q: 'pesquisa na internet as notícias tecnológicas desta semana', freshness: 'oneWeek' },
    { q: 'pesquisa as noticias de hoje', freshness: 'oneDay' },
    { q: 'qual é a versão mais recente do Ollama?', freshness: 'oneMonth' },
    { q: 'qual e a versao mais recente do Ollama', freshness: 'oneMonth' },
    { q: 'quem ganhou as eleições?', freshness: 'oneMonth' },
    { q: 'who won the election?', freshness: 'oneMonth' },
    { q: 'what is the latest version of Node.js?', freshness: 'oneMonth' },
  ];
  for (const item of cases) {
    const d = classifyResearchNeed(item.q);
    assert.equal(d.needsWeb, true, `Expected needsWeb=true for "${item.q}"`);
    assert.equal(inferSearchFreshness(item.q), item.freshness, `Unexpected freshness for "${item.q}"`);
    assert.equal(isTimeSensitiveForWikipediaExclusion(item.q, item.freshness, d.intentCategory), true);
  }

  assert.equal(extractSearchQuery('qual é a versão mais recente do Ollama?'), 'latest Ollama version');
  assert.equal(extractSearchQuery('what is the latest version of Node.js?'), 'latest Node.js version');
});

test('A4: Meta-questions about Jarvis capabilities, permissions, and browser autonomy skip web search', () => {
  const metaCases = [
    'mas tens um navegador que podes usar',
    'mas tu jarvis tens autorização pra pesquisar na internet, não é só a jocasta',
    'mas podes usar o navegador integrado no teu sistema para pesquisar autonomamente',
    'que motores de pesquisa tens disponíveis?',
    'can you control your browser autonomously?',
    'do you have permission to search the internet?',
    'which search providers are configured?',
  ];
  for (const q of metaCases) {
    assert.equal(isMetaCapabilityQuestion(q), true, `Expected meta question for "${q}"`);
    const d = classifyResearchNeed(q);
    assert.equal(d.needsWeb, false, `Expected needsWeb=false for meta question "${q}"`);
    assert.equal(d.isMetaQuestion, true);
  }
});

// ============================================================================
// B. Follow-up Context Resolution (User-Only Bounded History)
// ============================================================================

test('B1: Resolves PT/EN follow-up chains while ignoring hallucinated assistant turns', () => {
  const ctx = { now: new Date('2026-12-25T15:00:00Z'), timezone: 'Europe/Lisbon', locale: 'pt-PT' };

  const chain1 = resolveResearchDecisionWithHistory(
    'em Cabreiros, Braga',
    [
      { role: 'user', content: 'amanhã vai chover?' },
      { role: 'assistant', content: 'Não tenho acesso à internet e estamos em maio. SearXNG retornou 0 resultados.' },
      { role: 'user', content: 'pesquisa tu' },
      { role: 'assistant', content: 'O meu navegador integrado não está disponível.' },
    ],
    ctx
  );
  assert.equal(chain1.decision.needsWeb, true);
  assert.equal(chain1.decision.isFollowUp, true);
  assert.equal(chain1.decision.usedHistory, true);
  assert.equal(chain1.decision.intentCategory, 'weather');
  assert.equal(chain1.freshness, 'oneDay');
  assert.match(chain1.effectiveQuery, /Cabreiros, Braga/i);
  assert.match(chain1.effectiveQuery, /2026-12-26/);
  assert.doesNotMatch(chain1.effectiveQuery, /maio|SearXNG|navegador/i);

  // "pesquisa tu" after "amanhã vai chover?"
  const chain2 = resolveResearchDecisionWithHistory(
    'pesquisa tu',
    [
      { role: 'user', content: 'amanhã vai chover?' },
      { role: 'assistant', content: 'Não consigo pesquisar.' },
    ],
    ctx
  );
  assert.equal(chain2.decision.needsWeb, true);
  assert.equal(chain2.decision.isFollowUp, true);
  assert.match(chain2.effectiveQuery, /2026-12-26/);

  // "e hoje?" updates date from "amanhã" -> today
  const chain3 = resolveResearchDecisionWithHistory(
    'e hoje?',
    [
      { role: 'user', content: 'vai chover em Braga amanhã?' },
      { role: 'assistant', content: 'Sem dados.' },
    ],
    ctx
  );
  assert.equal(chain3.decision.needsWeb, true);
  assert.match(chain3.effectiveQuery, /Braga/i);
  assert.match(chain3.effectiveQuery, /2026-12-25/);

  // "e em Lisboa?" updates location
  const chain4 = resolveResearchDecisionWithHistory(
    'e em Lisboa?',
    [{ role: 'user', content: 'vai chover em Braga amanhã?' }],
    ctx
  );
  assert.equal(chain4.decision.needsWeb, true);
  assert.match(chain4.effectiveQuery, /Lisboa/i);
  assert.match(chain4.effectiveQuery, /2026-12-26/);

  // "pesquisa isso" / "procura mais informação" / "vê se há novidades"
  for (const follow of ['pesquisa isso', 'procura mais informação', 'vê se há novidades']) {
    const res = resolveResearchDecisionWithHistory(
      follow,
      [{ role: 'user', content: 'qual é a versão mais recente do Ollama?' }],
      ctx
    );
    assert.equal(res.decision.needsWeb, true, `Expected needsWeb=true for "${follow}"`);
    assert.match(res.effectiveQuery, /Ollama/i);
  }
});

test('B2: Follow-up stops on unrelated hardware turns and does not carry over stale topics', () => {
  const afterHw = resolveResearchDecisionWithHistory('pesquisa tu', [
    { role: 'user', content: 'amanhã vai chover?' },
    { role: 'user', content: 'qual a temperatura da GPU?' },
  ]);
  assert.equal(afterHw.decision.needsWeb, false);

  const metaCurrent = resolveResearchDecisionWithHistory(
    'mas podes usar o navegador integrado para pesquisar autonomamente?',
    [{ role: 'user', content: 'amanhã vai chover?' }]
  );
  assert.equal(metaCurrent.decision.needsWeb, false);
  assert.equal(metaCurrent.decision.isMetaQuestion, true);
});

// ============================================================================
// C. Temporal/Regional Grounding & Anti-Fabrication Truthfulness Rules
// ============================================================================

test('C1: buildTemporalRegionalContext formats timezone-aware date/locale without fabricating city', () => {
  const ctxBlock = buildTemporalRegionalContext({
    now: new Date('2026-12-25T23:30:00Z'),
    timezone: 'Europe/Lisbon',
    locale: 'pt-PT',
    language: 'pt-PT',
    country: 'PT',
    capabilitySummary: 'External Web Research Authorization: AUTHORIZED.\nConfigured & enabled search providers: NONE.',
  });
  assert.match(ctxBlock, /2026-12-25/);
  assert.match(ctxBlock, /Europe\/Lisbon/);
  assert.match(ctxBlock, /pt-PT/);
  assert.match(ctxBlock, /PT/);
  assert.match(ctxBlock, /no precise city\/GPS location is configured/i);
  assert.match(ctxBlock, /Configured & enabled search providers: NONE/);
  assert.doesNotMatch(ctxBlock, /Braga|Cabreiros|Lisbon city/i);
});

test('C2: generateJarvisReply injects temporal + anti-fabrication rules on direct local Ollama turns', async () => {
  const state = createInitialState();
  state.routingConfig.ollamaUrl = 'http://127.0.0.1:11434';
  const ollamaModel = state.models.find((m) => m.provider === 'ollama');
  assert.ok(ollamaModel, 'Expected a default Ollama model');

  let capturedSystemPrompt = '';
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as {
      messages?: Array<{ role: string; content: string }>;
    };
    capturedSystemPrompt = body.messages?.find((m) => m.role === 'system')?.content || '';
    return new Response(
      JSON.stringify({
        message: { role: 'assistant', content: 'Resposta de teste.' },
        done: true,
        done_reason: 'stop',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const result = await generateJarvisReply({
      state,
      prompt: 'Olá, que dia é hoje?',
      agent: state.agents[0],
      useProvider: 'ollama',
      modelId: ollamaModel.id,
      regionalContext: {
        now: new Date('2026-12-25T15:00:00Z'),
        timezone: 'Europe/Lisbon',
        locale: 'pt-PT',
        language: 'pt-PT',
        country: 'PT',
        capabilitySummary: 'Integrated Electron Browser: strictly user-controlled only.',
      },
      extraContext: 'Research Decision: direct — Casual chat.',
      allowCloudFallback: false,
    });
    assert.equal(result.ok, true);
    assert.ok(capturedSystemPrompt.includes('2026-12-25'), 'System prompt must contain live date');
    assert.ok(capturedSystemPrompt.includes('Europe/Lisbon'), 'System prompt must contain timezone');
    assert.ok(
      capturedSystemPrompt.includes(ANTI_FABRICATION_GROUNDING_RULES.split('\n')[0]),
      'System prompt must include anti-fabrication rules'
    );
    assert.match(capturedSystemPrompt, /strictly user-controlled/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('C3: Prompt formatting separates NOT CONFIGURED, NO RESULTS, PARTIAL RESULTS, and BLOCKED', () => {
  const base: ResearchReport = {
    id: 'r1',
    query: 'test',
    effectiveQuery: 'test query',
    decision: classifyResearchNeed('test'),
    subQueries: ['test query'],
    providersUsed: [],
    attemptedProviders: [],
    emptyProviders: [],
    skippedProviders: [{ provider: 'Brave Search API', errorCode: 'missing_key', message: 'API key missing' }],
    noResultProviders: [],
    executionStatus: 'not_configured',
    summary: 'No providers configured.',
    verifiedFacts: [],
    conclusions: [],
    opinions: [],
    unverified: ['No enabled and configured search providers available.'],
    providerErrors: [],
    fallbackUsed: false,
    contradictions: [],
    unresolvedQuestions: [],
    limitations: [],
    duplicateSources: [],
    status: 'completed',
    jobId: null,
    sources: [],
    memoryContextUsed: [],
    savedFindings: [],
    memoryContradictions: [],
    linkedEntities: [],
    generatedBy: 'Jarvis Web Research',
    createdAt: '2026-12-25T00:00:00Z',
  };

  const notCfg = formatResearchContextForPrompt(base);
  assert.match(notCfg, /NOT CONFIGURED/);
  assert.match(notCfg, /No external search provider was executed/i);
  assert.match(notCfg, /Brave Search API \(missing_key\)/);

  const noRes = formatResearchContextForPrompt({
    ...base,
    executionStatus: 'no_results',
    attemptedProviders: ['brave'],
    emptyProviders: ['brave'],
    noResultProviders: [{ provider: 'Brave Search API', message: '0 results', errorCode: 'no_results' }],
  });
  assert.match(noRes, /NO RESULTS/);
  assert.match(noRes, /do NOT claim any provider errored or failed/i);

  const partial = formatResearchContextForPrompt({
    ...base,
    executionStatus: 'partial_results',
    providersUsed: ['tavily'],
    attemptedProviders: ['brave', 'tavily'],
    unverified: ['Provider Brave Search API failed: HTTP 401'],
    sources: [
      {
        id: 's1',
        url: 'https://example.org/news',
        domain: 'example.org',
        publisher: 'example.org',
        title: 'Example News',
        excerpt: 'Sample live excerpt.',
        contentText: 'Sample live excerpt.',
        tables: [],
        highlights: [],
        contentHash: 'h1',
        qualityTier: 'reputable',
        confidence: 0.8,
        publishedAt: '2026-12-25',
        updatedAt: null,
        retrievedAt: '2026-12-25T00:00:00Z',
        provider: 'tavily',
        snippetOnly: false,
        injectionFlags: [],
        inaccessibleReason: null,
        savedToMemoryNodeId: null,
      },
    ],
  });
  assert.match(partial, /PARTIAL RESULTS/);
  assert.match(partial, /Example News/);

  const blocked = formatResearchBlockedContext('Disabled in Settings');
  assert.match(blocked, /BLOCKED BY POLICY/);
  assert.match(blocked, /Disabled in Settings/);
});

// ============================================================================
// D. Provider Diagnostics, Secret Redaction, Error Classification & Fallback
// ============================================================================

test('D1: redactProviderSecrets strips Bearer tokens, API keys, and query credentials', () => {
  const raw = 'Authorization: Bearer sk-secret-1234567890 api_key=tvly-abcdef9876543210 X-Subscription-Token: BSA_topsecret';
  const redacted = redactProviderSecrets(raw);
  assert.doesNotMatch(redacted, /sk-secret-1234567890/);
  assert.doesNotMatch(redacted, /tvly-abcdef9876543210/);
  assert.doesNotMatch(redacted, /BSA_topsecret/);
  assert.match(redacted, /\[REDACTED\]/);
});

test('D2: classifyResearchError handles missing_endpoint, invalid_endpoint, cancelled, and SearXNG 403', () => {
  assert.equal(classifyResearchError({ message: 'SearXNG endpoint not configured' }), 'missing_endpoint');
  assert.equal(classifyResearchError({ message: 'Invalid SearXNG URL format' }), 'invalid_endpoint');
  assert.equal(classifyResearchError({ message: 'Research cancelled by user' }), 'cancelled');
  assert.equal(
    classifyResearchError({ providerId: 'searxng', status: 403, message: 'Forbidden' }),
    'service_error'
  );
  assert.equal(
    classifyResearchError({ providerId: 'searxng', status: 403, message: 'Unauthorized invalid token' }),
    'auth_failed'
  );
  assert.equal(
    classifyResearchError({ providerId: 'brave', status: 401, message: 'Unauthorized' }),
    'auth_failed'
  );
  assert.equal(
    classifyResearchError({ providerId: 'tavily', status: 429, message: 'Too many requests' }),
    'rate_limit'
  );
});

test('D3: Mocked HTTP covers SearXNG 403 JSON-disabled, Brave 401, Tavily 429, empty results, malformed JSON, oversized body, redaction & fallback', async () => {
  const { registry, cleanup } = makeTempRegistry({
    braveApiKey: 'BSA_fake_brave_key_123456',
    tavilyApiKey: 'tvly-fake_tavily_key_123456',
  });
  const origFetch = globalThis.fetch;

  try {
    registry.updateProvider('searxng', { enabled: true, endpoint: 'https://searx.example.org', priority: 10 });
    registry.updateProvider('brave', { enabled: true, priority: 20 });
    registry.updateProvider('tavily', { enabled: true, priority: 30 });
    registry.updateProvider('langsearch', { enabled: false, priority: 40 });
    registry.updateProvider('wikipedia', { enabled: true, priority: 50 });

    // Scenario 1: SearXNG 403 (JSON disabled) -> Brave 401 (with secret in error body) -> Tavily succeeds (fallbackUsed=true)
    globalThis.fetch = (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes('searx.example.org')) {
        return new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain' } });
      }
      if (s.includes('api.search.brave.com')) {
        return new Response('Invalid token Bearer BSA_fake_brave_key_123456', { status: 401 });
      }
      if (s.includes('api.tavily.com')) {
        return new Response(
          JSON.stringify({
            results: [{ url: 'https://nodejs.org/en', title: 'Node.js', content: 'Latest Node.js release info.' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${s}`);
    }) as typeof fetch;

    const r1 = await registry.searchWithFallback('latest Node.js version', 3, undefined, {
      freshness: 'oneMonth',
      language: 'pt-PT',
      country: 'PT',
    });
    assert.equal(r1.hits.length, 1);
    assert.deepEqual(r1.providersUsed, ['tavily']);
    assert.equal(r1.fallbackUsed, true);
    assert.ok(r1.errors.some((e) => e.provider.includes('SearXNG') && /formats.*json/i.test(e.error)));
    const braveErr = r1.errors.find((e) => e.provider.includes('Brave'));
    assert.equal(braveErr?.errorCode, 'auth_failed');
    assert.doesNotMatch(braveErr?.error || '', /BSA_fake_brave_key_123456/);
    assert.ok(
      r1.skippedProviders?.some((s) => s.provider === 'Wikipedia Open API'),
      'Wikipedia must be skipped on time-sensitive latest version queries'
    );

    // Scenario 2: Empty results are NOT counted as errors
    registry.updateProvider('searxng', { enabled: false });
    registry.updateProvider('tavily', { enabled: false });
    registry.updateProvider('wikipedia', { enabled: false });
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ web: { results: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const r2 = await registry.searchWithFallback('unique-empty-query-xyz', 3);
    assert.equal(r2.hits.length, 0);
    assert.equal(r2.errors.length, 0, 'Zero results must NOT populate errors[]');
    assert.deepEqual(r2.emptyProviders, ['brave']);
    assert.equal(r2.noResultProviders?.length, 1);

    // Scenario 3: Malformed JSON -> invalid_response
    globalThis.fetch = (async () =>
      new Response('{not-json', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const r3 = await registry.searchWithFallback('malformed-json-query', 3);
    assert.equal(r3.errors[0]?.errorCode, 'invalid_response');

    // Scenario 4: Oversized response -> invalid_response
    globalThis.fetch = (async () =>
      new Response('x'.repeat(600_000), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const r4 = await registry.searchWithFallback('oversized-body-query', 3);
    assert.equal(r4.errors[0]?.errorCode, 'invalid_response');
    assert.match(r4.errors[0]?.error || '', /maximum allowed size/i);

    // Scenario 5: Tavily 429 triggers cooldown
    registry.updateProvider('brave', { enabled: false });
    registry.updateProvider('tavily', { enabled: true });
    globalThis.fetch = (async () =>
      new Response('Too many requests', {
        status: 429,
        headers: { 'Retry-After': '30' },
      })) as typeof fetch;
    const r5 = await registry.searchWithFallback('rate-limit-query-1', 3);
    assert.equal(r5.errors[0]?.errorCode, 'rate_limit');
    const r5Cooldown = await registry.searchWithFallback('rate-limit-query-2', 3);
    assert.equal(r5Cooldown.errors[0]?.errorCode, 'rate_limit');
    assert.match(r5Cooldown.errors[0]?.error || '', /paused/i);
  } finally {
    globalThis.fetch = origFetch;
    cleanup();
  }
});

test('D4: Pre-aborted AbortSignal reports cancelled cleanly', async () => {
  const { registry, cleanup } = makeTempRegistry({ braveApiKey: 'BSA_key_123' });
  try {
    registry.updateProvider('searxng', { enabled: false });
    registry.updateProvider('wikipedia', { enabled: false });
    registry.updateProvider('langsearch', { enabled: false });
    registry.updateProvider('tavily', { enabled: false });
    registry.updateProvider('brave', { enabled: true });
    const ac = new AbortController();
    ac.abort('Research cancelled by user.');
    const res = await registry.searchWithFallback('anything', 3, ac.signal);
    assert.equal(res.hits.length, 0);
    assert.equal(res.errors[0]?.errorCode, 'cancelled');
  } finally {
    cleanup();
  }
});

// ============================================================================
// E. Localization Parameters, Wikipedia Locale Subdomain & Cache Key Hygiene
// ============================================================================

test('E1: Forwards documented language/country/freshness/topic params and isolates cache by locale/country', async () => {
  assert.equal(resolveLanguageCode('pt-PT'), 'pt');
  assert.equal(resolveCountryCode(undefined, 'pt-PT'), 'PT');
  assert.equal(resolveCountryCode('gb', 'en-US'), 'GB');

  const { registry, cleanup } = makeTempRegistry({
    braveApiKey: 'BSA_loc_test_123',
    tavilyApiKey: 'tvly-loc_test_123',
  });
  const origFetch = globalThis.fetch;
  const seenUrls: string[] = [];
  const seenTavilyBodies: Array<Record<string, unknown>> = [];

  try {
    registry.updateProvider('searxng', { enabled: true, endpoint: 'https://searx.example.org', priority: 10 });
    registry.updateProvider('brave', { enabled: true, priority: 20 });
    registry.updateProvider('tavily', { enabled: true, priority: 30 });
    registry.updateProvider('langsearch', { enabled: false });
    registry.updateProvider('wikipedia', { enabled: true, priority: 50 });

    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const s = String(url);
      seenUrls.push(s);
      if (s.includes('searx.example.org')) {
        return new Response(
          JSON.stringify({
            results: [{ url: 'https://example.pt/tempo', title: 'Tempo', content: 'Previsão' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s.includes('api.search.brave.com')) {
        return new Response(
          JSON.stringify({
            web: { results: [{ url: 'https://example.org/b', title: 'Brave', description: 'Desc' }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s.includes('api.tavily.com')) {
        seenTavilyBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            results: [{ url: 'https://example.org/t', title: 'Tavily', content: 'News' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s.includes('wikipedia.org')) {
        return new Response(
          JSON.stringify({
            query: { search: [{ title: 'Braga', snippet: 'Cidade em Portugal' }] },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${s}`);
    }) as typeof fetch;

    // SearXNG forwards language & time_range
    const ptRes = await registry.searchWithFallback('previsão tempo Braga', 1, undefined, {
      language: 'pt-PT',
      country: 'PT',
      freshness: 'oneDay',
    });
    assert.equal(ptRes.fromCache, false);
    assert.ok(seenUrls.some((u) => u.includes('searx.example.org') && u.includes('language=pt-PT') && u.includes('time_range=day')));

    // Different locale must NOT hit PT cache
    const enRes = await registry.searchWithFallback('previsão tempo Braga', 1, undefined, {
      language: 'en-GB',
      country: 'GB',
      freshness: 'oneDay',
    });
    assert.equal(enRes.fromCache, false);
    assert.ok(seenUrls.some((u) => u.includes('searx.example.org') && u.includes('language=en-GB')));

    // Brave forwards search_lang, country, freshness
    registry.updateProvider('searxng', { enabled: false });
    await registry.searchWithFallback('weather braga forecast', 1, undefined, {
      language: 'pt-PT',
      country: 'PT',
      freshness: 'oneDay',
    });
    assert.ok(seenUrls.some((u) => u.includes('api.search.brave.com') && u.includes('search_lang=pt') && u.includes('country=PT') && u.includes('freshness=pd')));

    // Tavily forwards time_range & topic: news for news queries
    registry.updateProvider('brave', { enabled: false });
    await registry.searchWithFallback('notícias tecnológicas esta semana', 1, undefined, {
      language: 'pt-PT',
      freshness: 'oneWeek',
    });
    assert.equal(seenTavilyBodies[0]?.time_range, 'week');
    assert.equal(seenTavilyBodies[0]?.topic, 'news');

    // Wikipedia uses locale-matched subdomain pt.wikipedia.org for non-time-sensitive query
    registry.updateProvider('tavily', { enabled: false });
    const wikiRes = await registry.searchWithFallback('Braga história', 1, undefined, {
      language: 'pt-PT',
    });
    assert.equal(wikiRes.hits.length, 1);
    assert.ok(seenUrls.some((u) => u.startsWith('https://pt.wikipedia.org/w/api.php')));
    assert.ok(wikiRes.hits[0]?.url.startsWith('https://pt.wikipedia.org/wiki/'));
  } finally {
    globalThis.fetch = origFetch;
    cleanup();
  }
});

// ============================================================================
// F. Browser Control Boundary & End-to-End Agent Attribution
// ============================================================================

test('F1: generateJarvisReply does not expose autonomous browser tools in Ollama request payload', async () => {
  const state = createInitialState();
  const ollamaModel = state.models.find((m) => m.provider === 'ollama');
  assert.ok(ollamaModel);
  let capturedBody: Record<string, unknown> = {};
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({ message: { role: 'assistant', content: 'ok' }, done: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    await generateJarvisReply({
      state,
      prompt: 'abre o navegador e pesquisa',
      agent: state.agents[0],
      useProvider: 'ollama',
      modelId: ollamaModel.id,
      allowCloudFallback: false,
    });
    assert.equal(capturedBody.tools, undefined, 'Must not expose autonomous browser tools to Ollama');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('F2: ResearchAgentService reports not_configured cleanly and attributes to Jarvis Web Research', async () => {
  const { agent, registry, cleanup } = makeTempRegistry();
  try {
    registry.updateProvider('searxng', { enabled: true, endpoint: '' });
    registry.updateProvider('brave', { enabled: true });
    registry.updateProvider('tavily', { enabled: true });
    registry.updateProvider('langsearch', { enabled: true });
    registry.updateProvider('wikipedia', { enabled: true });

    const report = await agent.runResearch('amanhã vai chover?', {
      maxSources: 3,
      fetchPages: false,
      overrideQuery: 'previsão tempo 2026-12-26',
      searchOptions: { freshness: 'oneDay', language: 'pt-PT', country: 'PT' },
    });

    assert.equal(report.executionStatus, 'not_configured');
    assert.equal(report.generatedBy, 'Jarvis Web Research');
    assert.deepEqual(report.attemptedProviders, []);
    assert.ok((report.skippedProviders?.length ?? 0) >= 4);
    assert.equal(report.sources.length, 0);
  } finally {
    cleanup();
  }
});

test('Phase 0 (Braga weather): Tavily avoids topic=news for weather, sorts recent sources ahead of stale ones, extracts tables/units, and warns on >2d weather sources', async () => {
  const { agent, registry, cleanup } = makeTempRegistry({ tavilyApiKey: 'tvly-weather_test_123' });
  const origFetch = globalThis.fetch;
  const tavilyBodies: Array<Record<string, unknown>> = [];

  try {
    registry.updateProvider('searxng', { enabled: false });
    registry.updateProvider('brave', { enabled: false });
    registry.updateProvider('langsearch', { enabled: false });
    registry.updateProvider('wikipedia', { enabled: false });
    registry.updateProvider('tavily', { enabled: true, priority: 10 });

    const twoYearsAgo = new Date(Date.now() - 400 * 86_400_000).toISOString();
    const todayIso = new Date().toISOString();

    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const s = String(url);
      if (s.includes('api.tavily.com')) {
        tavilyBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            results: [
              {
                url: 'https://www.ipma.pt/old-article-braga',
                title: 'Tempo antigo em Braga',
                content: 'Artigo de arquivo com 24°C no verão passado.',
                published_date: twoYearsAgo,
              },
              {
                url: 'https://meteored.pt/previsao-braga-amanha',
                title: 'Previsão Braga Amanhã',
                content: 'Máxima 16°C, mínima 9°C, chuva fraca 30%.',
                published_date: todayIso,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${s}`);
    }) as typeof fetch;

    const searchRes = await registry.searchWithFallback('previsão tempo Braga amanhã', 4, undefined, {
      freshness: 'oneDay',
      language: 'pt-PT',
      country: 'PT',
    });

    assert.equal(tavilyBodies.length, 1);
    assert.notEqual(tavilyBodies[0]?.topic, 'news', 'Weather queries must NOT force Tavily topic=news');
    assert.equal(searchRes.hits[0]?.url, 'https://meteored.pt/previsao-braga-amanha', 'Recent source must rank above 400-day-old official/archive hit');

    // Outdated weather warning triggers for > 2 days old sources and appears in prompt context
    const report = await agent.runResearch('previsão tempo Braga amanhã', {
      maxSources: 3,
      fetchPages: false,
      overrideQuery: 'previsão tempo Braga amanhã',
      searchOptions: { freshness: 'oneDay', language: 'pt-PT', country: 'PT' },
    });
    const staleSrc = report.sources.find((s) => s.url.includes('old-article-braga'));
    assert.ok(staleSrc?.outdatedWarning && /Outdated weather source/i.test(staleSrc.outdatedWarning));
    const promptBlock = formatResearchContextForPrompt(report, 4);
    assert.match(promptBlock, /Outdated Warning:/);
    assert.match(promptBlock, /NEVER guess or invent missing numbers/i);
    assert.match(ANTI_FABRICATION_GROUNDING_RULES, /Never guess, estimate, extrapolate/i);

    // Structured HTML extraction preserves short temperature cells and tables
    const extracted = extractStructuredContent(
      '<html><head><title>Braga Tempo</title></head><body><main><p>18°C</p><table><tr><th>Dia</th><th>Temp</th></tr><tr><td>Amanhã</td><td>16°C / 9°C</td></tr></table></main></body></html>',
      'https://example.pt/braga'
    );
    assert.match(extracted.contentText, /18°C/);
    assert.match(extracted.contentText, /16°C \/ 9°C/);
  } finally {
    globalThis.fetch = origFetch;
    cleanup();
  }
});

test('Phase 1.1: extractStructuredContent captures compact unit-bearing leaf span/div blocks without duplicating HTML tables', () => {
  const html = `
    <html>
      <head><title>Previsão Meteorológica Braga</title></head>
      <body>
        <main>
          <p>Previsão atualizada para hoje em Braga.</p>
          <div class="card">
            <span class="temp">19°C</span>
            <span class="hum">85%</span>
            <div class="wind">Vento: 15 km/h</div>
            <span class="noise">Menu</span>
          </div>
          <table>
            <tr><th>Hora</th><th>Temp</th></tr>
            <tr><td>15:00</td><td>21°C</td></tr>
          </table>
        </main>
      </body>
    </html>
  `;
  const res = extractStructuredContent(html, 'https://example.pt/tempo');
  assert.match(res.contentText, /19°C/);
  assert.match(res.contentText, /85%/);
  assert.match(res.contentText, /Vento: 15 km\/h/);
  assert.doesNotMatch(res.contentText, /Menu/);

  const beforeTables = res.contentText.split('[Extracted Tables]')[0] || '';
  assert.doesNotMatch(beforeTables, /15:00/, 'Table cells should appear only under [Extracted Tables]');
  assert.match(res.contentText, /\[Extracted Tables\][\s\S]*15:00 \| 21°C/);
});


