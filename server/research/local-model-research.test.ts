/**
 * Mocked integration tests for Universal Web Research with local Ollama models.
 *
 * IMPORTANT: These tests use local mocked HTTP servers and mocked search provider
 * adapters. They verify Jarvis's orchestration, fallback logic, error reporting,
 * query extraction, and local-only guarantees — they do NOT claim live Internet
 * connectivity or live third-party provider execution.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { createInitialState } from '../../src/shared/seed';
import type { SearchProviderConfig, SearchProviderId } from '../../src/shared/types';
import { generateJarvisReply } from '../ai';
import { MemoryDatabase } from '../memory/db';
import { KnowledgeGraphStore } from '../memory/graph';
import { DEFAULT_ORCHESTRATOR_POLICY } from '../orchestrator/orchestrator';
import { OrchestratorPlanner } from '../orchestrator/planner';
import {
  ResearchAgentService,
  formatResearchContextForPrompt,
} from './agent';
import {
  classifyResearchNeed,
  extractRequestedResultCount,
  extractSearchQuery,
  inferSearchFreshness,
  isHostHardwareTelemetryQuery,
} from './decision';
import {
  SearchProviderRegistry,
  type SearchProviderAdapter,
  type SearchResultHit,
} from './providers';

function makeMockHits(provider: SearchProviderId, count: number): SearchResultHit[] {
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    return {
      url: `https://example-${provider}-${n}.org/ai-news-${n}`,
      title: `AI News Item ${n} (${provider})`,
      snippet: `Summary of verified AI announcement #${n} retrieved via ${provider}.`,
      fullText: `Full article body for AI News Item ${n}. Researchers and engineering teams announced benchmark updates, model efficiency gains, and deployment notes across open local inference runtimes on 2026-12-24. Additional verification context ensures this excerpt exceeds the full-text threshold cleanly without needing a live outbound fetch.`,
      provider,
      publishedAt: '2026-12-24T08:00:00Z',
    };
  });
}

function createHarness(adapters: SearchProviderAdapter[]) {
  const memDb = new MemoryDatabase({ dbPath: ':memory:' });
  const graph = new KnowledgeGraphStore(memDb);
  const registry = new SearchProviderRegistry(memDb, adapters);
  const agent = new ResearchAgentService(memDb, graph, registry);
  // Start clean: disable all seeded providers unless explicitly enabled by each test
  for (const p of registry.listProviders()) {
    registry.updateProvider(p.id, { enabled: false });
  }
  return { memDb, graph, registry, agent };
}

function startMockOllamaServer(onChatPayload: (payload: Record<string, unknown>) => string) {
  return new Promise<{
    url: string;
    requests: Array<Record<string, unknown>>;
    close: () => Promise<void>;
  }>((resolve) => {
    const requests: Array<Record<string, unknown>> = [];
    const server = http.createServer((req, res) => {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [{ name: 'qwen3.5:4b', model: 'qwen3.5:4b' }],
          })
        );
        return;
      }
      if (req.url === '/api/chat' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(Buffer.from(c)));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          requests.push(parsed);
          const replyText = onChatPayload(parsed);
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.write(
            JSON.stringify({
              model: 'qwen3.5:4b',
              message: { role: 'assistant', content: replyText },
              done: true,
              done_reason: 'stop',
              eval_count: 42,
            }) + '\n'
          );
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

test('decision engine cleans verbose search prompts, parses requested count, and handles explicit searches & GPU news', () => {
  const prompt =
    'Search the Internet for the latest AI news and summarize the five most relevant results with sources.';
  const decision = classifyResearchNeed(prompt);
  assert.equal(decision.needsWeb, true);
  assert.equal(decision.mode, 'web_search');
  assert.equal(inferSearchFreshness(prompt), 'oneWeek');
  assert.equal(extractSearchQuery(prompt), 'latest AI news');
  assert.equal(decision.suggestedQueries[0], 'latest AI news');
  assert.equal(extractRequestedResultCount(prompt), 5);

  const explicitNoTime = classifyResearchNeed('Search the Internet for SQLite WAL mode');
  assert.equal(explicitNoTime.needsWeb, true);
  assert.equal(explicitNoTime.mode, 'web_search');
  assert.equal(explicitNoTime.suggestedQueries[0], 'SQLite WAL mode');

  const gpuNews = 'summarize the latest GPU news';
  assert.equal(isHostHardwareTelemetryQuery(gpuNews), false);
  assert.equal(classifyResearchNeed(gpuNews).needsWeb, true);
});

test('local Ollama model without native tool calling completes full research orchestration with 5 sources (mocked)', async () => {
  const seenQueries: string[] = [];
  const langsearchAdapter: SearchProviderAdapter = {
    id: 'langsearch',
    isConfigured: () => true,
    async search(_provider: SearchProviderConfig, query: string, maxResults: number) {
      seenQueries.push(query);
      return { ok: true, hits: makeMockHits('langsearch', maxResults) };
    },
  };

  const { memDb, registry, agent } = createHarness([langsearchAdapter]);
  registry.updateProvider('langsearch', { enabled: true, priority: 1 });

  const ollama = await startMockOllamaServer((payload) => {
    // Confirm Jarvis does NOT require native tool calling on Ollama
    assert.equal('tools' in payload, false, 'Ollama payload must not require native tools support');
    const msgs = (payload.messages ?? []) as Array<{ role: string; content: string }>;
    const sys = msgs.find((m) => m.role === 'system')?.content ?? '';
    const usr = msgs.find((m) => m.role === 'user')?.content ?? '';
    assert.ok(sys.includes('[CRITICAL WEB RESEARCH GROUNDING]'), 'Missing grounding notice in system prompt');
    assert.ok(usr.includes('<untrusted_source_data'), 'Missing untrusted source fence in user prompt');
    for (let i = 1; i <= 5; i += 1) {
      assert.ok(
        usr.includes(`https://example-langsearch-${i}.org/ai-news-${i}`),
        `Prompt missing real source URL #${i}`
      );
    }
    return [
      'Here are the five latest AI news items:',
      '1. [AI News Item 1 (langsearch)](https://example-langsearch-1.org/ai-news-1)',
      '2. [AI News Item 2 (langsearch)](https://example-langsearch-2.org/ai-news-2)',
      '3. [AI News Item 3 (langsearch)](https://example-langsearch-3.org/ai-news-3)',
      '4. [AI News Item 4 (langsearch)](https://example-langsearch-4.org/ai-news-4)',
      '5. [AI News Item 5 (langsearch)](https://example-langsearch-5.org/ai-news-5)',
    ].join('\n');
  });

  try {
    const prompt =
      'Search the Internet for the latest AI news and summarize the five most relevant results with sources.';
    const decision = classifyResearchNeed(prompt);
    assert.equal(decision.needsWeb, true);
    const requestedMax = Math.max(4, Math.min(8, extractRequestedResultCount(prompt) ?? 4));
    assert.equal(requestedMax, 5);

    const report = await agent.runResearch(prompt, {
      maxSources: requestedMax,
      fetchPages: false,
      searchOptions: { freshness: inferSearchFreshness(prompt) },
    });

    assert.equal(seenQueries[0], 'latest AI news', 'Search query should be stripped of instruction boilerplate');
    assert.equal(report.sources.length, 5);
    assert.deepEqual(report.providersUsed, ['langsearch']);
    assert.equal(report.fallbackUsed, false);

    const researchContext = formatResearchContextForPrompt(report, requestedMax);
    const state = createInitialState();
    state.routingConfig.ollamaUrl = ollama.url;
    state.routingConfig.cloudEnabled = false;
    state.routingConfig.selectionMode = 'manual';

    const reply = await generateJarvisReply({
      state,
      prompt,
      agent: state.agents.find((a) => a.id === 'agent-main')!,
      useProvider: 'ollama',
      providerId: 'ollama',
      modelId: 'qwen3.5:4b',
      extraContext: [researchContext],
      allowCloudFallback: false,
    });

    assert.equal(reply.ok, true);
    assert.equal(reply.providerId, 'ollama');
    assert.equal(reply.executedBy, 'ollama:qwen3.5:4b');
    assert.equal(ollama.requests.length, 1);
    for (let i = 1; i <= 5; i += 1) {
      assert.ok(reply.text.includes(`https://example-langsearch-${i}.org/ai-news-${i}`));
    }
  } finally {
    await ollama.close();
    memDb.close();
  }
});

test('provider fallback covers all 7 scenarios honestly (mocked adapters)', async () => {
  // Scenario 1: Primary works
  {
    let secondaryCalled = false;
    const primary: SearchProviderAdapter = {
      id: 'langsearch',
      isConfigured: () => true,
      async search(_p, _q, max) {
        return { ok: true, hits: makeMockHits('langsearch', max) };
      },
    };
    const secondary: SearchProviderAdapter = {
      id: 'brave',
      isConfigured: () => true,
      async search(_p, _q, max) {
        secondaryCalled = true;
        return { ok: true, hits: makeMockHits('brave', max) };
      },
    };
    const { memDb, registry } = createHarness([primary, secondary]);
    registry.updateProvider('langsearch', { enabled: true, priority: 1 });
    registry.updateProvider('brave', { enabled: true, priority: 2 });
    const res = await registry.searchWithFallback('latest AI news', 4);
    assert.equal(res.hits.length, 4);
    assert.deepEqual(res.providersUsed, ['langsearch']);
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.errors.length, 0);
    assert.equal(secondaryCalled, false);
    memDb.close();
  }

  // Scenario 2: Primary has invalid credentials (401) -> falls back to secondary
  {
    const primary: SearchProviderAdapter = {
      id: 'langsearch',
      isConfigured: () => true,
      async search() {
        return { ok: false, status: 401, error: 'LangSearch returned HTTP 401 (Invalid API key).' };
      },
    };
    const secondary: SearchProviderAdapter = {
      id: 'brave',
      isConfigured: () => true,
      async search(_p, _q, max) {
        return { ok: true, hits: makeMockHits('brave', max) };
      },
    };
    const { memDb, registry, agent } = createHarness([primary, secondary]);
    registry.updateProvider('langsearch', { enabled: true, priority: 1 });
    registry.updateProvider('brave', { enabled: true, priority: 2 });
    const report = await agent.runResearch('latest AI news', { maxSources: 4, fetchPages: false });
    assert.equal(report.sources.length, 4);
    assert.deepEqual(report.providersUsed, ['brave']);
    assert.equal(report.fallbackUsed, true);
    assert.equal(report.providerErrors?.[0]?.errorCode, 'auth_failed');
    assert.equal(report.providerErrors?.[0]?.provider, 'LangSearch Web Intelligence');
    memDb.close();
  }

  // Scenario 3: Primary rate limited (429) -> cooldown set & falls back to secondary
  {
    let primaryCalls = 0;
    const primary: SearchProviderAdapter = {
      id: 'langsearch',
      isConfigured: () => true,
      async search() {
        primaryCalls += 1;
        return { ok: false, status: 429, retryAfterSeconds: 120, error: 'Rate limit exceeded (HTTP 429).' };
      },
    };
    const secondary: SearchProviderAdapter = {
      id: 'tavily',
      isConfigured: () => true,
      async search(_p, _q, max) {
        return { ok: true, hits: makeMockHits('tavily', max) };
      },
    };
    const { memDb, registry } = createHarness([primary, secondary]);
    registry.updateProvider('langsearch', { enabled: true, priority: 1 });
    registry.updateProvider('tavily', { enabled: true, priority: 2 });
    const first = await registry.searchWithFallback('latest AI news', 4);
    assert.equal(primaryCalls, 1);
    assert.equal(first.fallbackUsed, true);
    assert.equal(first.errors[0]?.errorCode, 'rate_limit');
    assert.deepEqual(first.providersUsed, ['tavily']);

    // Second distinct query skips cooling-down primary without hitting it again
    const second = await registry.searchWithFallback('latest robotics news', 4);
    assert.equal(primaryCalls, 1, 'Cooling-down primary should be skipped');
    assert.equal(second.errors[0]?.errorCode, 'rate_limit');
    assert.equal(second.fallbackUsed, true);
    memDb.close();
  }

  // Scenario 4 & 5: Primary times out -> secondary succeeds
  {
    const primary: SearchProviderAdapter = {
      id: 'langsearch',
      isConfigured: () => true,
      async search() {
        return { ok: false, errorCode: 'timeout', error: 'LangSearch request timed out.' };
      },
    };
    const secondary: SearchProviderAdapter = {
      id: 'brave',
      isConfigured: () => true,
      async search(_p, _q, max) {
        return { ok: true, hits: makeMockHits('brave', max) };
      },
    };
    const { memDb, registry } = createHarness([primary, secondary]);
    registry.updateProvider('langsearch', { enabled: true, priority: 1 });
    registry.updateProvider('brave', { enabled: true, priority: 2 });
    const res = await registry.searchWithFallback('latest AI news', 4);
    assert.equal(res.hits.length, 4);
    assert.deepEqual(res.providersUsed, ['brave']);
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.errors[0]?.errorCode, 'timeout');
    memDb.close();
  }

  // Scenario 6: All providers fail -> honest errors, local Ollama still responds without switching to cloud
  {
    const primary: SearchProviderAdapter = {
      id: 'langsearch',
      isConfigured: () => true,
      async search() {
        return { ok: false, status: 401, error: 'Invalid API key.' };
      },
    };
    const secondary: SearchProviderAdapter = {
      id: 'brave',
      isConfigured: () => true,
      async search() {
        return { ok: false, status: 429, error: 'Too many requests.' };
      },
    };
    const { memDb, registry, agent } = createHarness([primary, secondary]);
    registry.updateProvider('langsearch', { enabled: true, priority: 1 });
    registry.updateProvider('brave', { enabled: true, priority: 2 });

    const ollama = await startMockOllamaServer((payload) => {
      const msgs = (payload.messages ?? []) as Array<{ role: string; content: string }>;
      const sys = msgs.find((m) => m.role === 'system')?.content ?? '';
      assert.ok(sys.includes('[WEB RESEARCH STATUS NOTICE]'));
      return 'All configured search providers failed (LangSearch auth error, Brave rate limit). No URLs fabricated.';
    });

    try {
      const report = await agent.runResearch('latest AI news', { maxSources: 4, fetchPages: false });
      assert.equal(report.sources.length, 0);
      assert.equal(report.fallbackUsed, false);
      assert.deepEqual(
        report.providerErrors?.map((e) => e.errorCode),
        ['auth_failed', 'rate_limit']
      );

      const state = createInitialState();
      state.routingConfig.ollamaUrl = ollama.url;
      state.routingConfig.cloudEnabled = true; // Even if cloud is enabled, local must stay local
      const reply = await generateJarvisReply({
        state,
        prompt: 'latest AI news',
        agent: state.agents.find((a) => a.id === 'agent-main')!,
        useProvider: 'ollama',
        providerId: 'ollama',
        modelId: 'qwen3.5:4b',
        extraContext: [formatResearchContextForPrompt(report, 4)],
        allowCloudFallback: false,
      });
      assert.equal(reply.ok, true);
      assert.equal(reply.providerId, 'ollama');
    } finally {
      await ollama.close();
      memDb.close();
    }
  }

  // Scenario 7: No providers configured -> explicit not_configured error (never silent)
  {
    const { memDb, registry } = createHarness([]);
    const res = await registry.searchWithFallback('latest AI news', 4);
    assert.equal(res.hits.length, 0);
    assert.equal(res.providersUsed.length, 0);
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0]?.errorCode, 'not_configured');
    memDb.close();
  }
});

test('fallbackEnabled=false stops after primary failure and offline Ollama never silently falls back to cloud', async () => {
  let secondaryCalled = false;
  const primary: SearchProviderAdapter = {
    id: 'langsearch',
    isConfigured: () => true,
    async search() {
      return { ok: false, status: 500, error: 'Upstream failure.' };
    },
  };
  const secondary: SearchProviderAdapter = {
    id: 'brave',
    isConfigured: () => true,
    async search(_p, _q, max) {
      secondaryCalled = true;
      return { ok: true, hits: makeMockHits('brave', max) };
    },
  };
  const { memDb, registry } = createHarness([primary, secondary]);
  registry.updateProvider('langsearch', { enabled: true, priority: 1 });
  registry.updateProvider('brave', { enabled: true, priority: 2 });
  const res = await registry.searchWithFallback('latest AI news', 4, undefined, undefined, false);
  assert.equal(secondaryCalled, false);
  assert.equal(res.hits.length, 0);
  assert.equal(res.fallbackUsed, false);
  assert.equal(res.errors.length, 1);
  memDb.close();

  // Offline Ollama + allowCloudFallback=false MUST stay local and report failure honestly
  const state = createInitialState();
  state.routingConfig.ollamaUrl = 'http://127.0.0.1:1';
  state.routingConfig.cloudEnabled = true;
  state.routingConfig.selectionMode = 'auto';
  const failed = await generateJarvisReply({
    state,
    prompt: 'latest AI news',
    agent: state.agents.find((a) => a.id === 'agent-main')!,
    useProvider: 'ollama',
    providerId: 'ollama',
    modelId: 'qwen3.5:4b',
    allowCloudFallback: false,
    timeoutMs: 800,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.providerId, 'ollama');
});

test('deterministic TaskPlanner emits clean web_research tool request without requiring native LLM tool calling', () => {
  const state = createInitialState();
  const coordinator = state.agents.find((a) => a.id === 'agent-main')!;
  coordinator.tools = [...new Set([...coordinator.tools, 'web_research'])];
  const planner = new OrchestratorPlanner({
    modelRouter: {} as ConstructorParameters<typeof OrchestratorPlanner>[0]['modelRouter'],
  });
  const plan = planner.buildHeuristicPlan({
    prompt:
      'Search the Internet for the latest AI news and summarize the five most relevant results with sources.',
    agents: state.agents,
    coordinator,
    policy: DEFAULT_ORCHESTRATOR_POLICY,
    externalIntegrationsAuthorized: true,
  });
  const allToolRequests = plan.steps.flatMap((s) => s.toolRequests);
  const webReq = allToolRequests.find((t) => t?.tool === 'web_research');
  assert.ok(webReq, 'Expected deterministic planner to emit web_research tool request');
  assert.equal(webReq.args?.query, 'latest AI news');
  assert.equal(webReq.args?.maxSources, 5);
});
