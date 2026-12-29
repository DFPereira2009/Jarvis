import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  MAGNITUDE_DEFAULT_BASE_URL,
  MagnitudeProviderAdapter,
  validateMagnitudeEndpoint,
} from '../ai-providers/magnitude';
import { evaluateLocalRuntimeCoexistence } from '../ai-providers/registry';
import { analyzeKeywordUsage, compareSeoReports } from '../content/seo-auditor';
import { InboxStore } from '../inbox/inbox-store';
import { ProductivityStore, findAvailableSlots } from '../productivity/productivity-store';
import { buildIntegrationCatalog, testCatalogIntegration } from './catalog';
import { ConfigManager } from '../config/config-manager';
import { MemoryDatabase } from '../memory/db';
import { SearchProviderRegistry } from '../research/providers';
import { TOOL_REGISTRY } from '../security/permissions';
import { registerCanonicalToolHandlers } from '../orchestrator/local-tools';
import { createInitialState } from '../../src/shared/seed';
import type { CalendarEvent } from '../../src/shared/productivityTypes';
import type { ToolHandlerResult } from '../orchestrator/tool-runner';

function startMockMagnitudeServer() {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/inference/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { id: 'qwen3-coder-30b-a3b', object: 'model', context_length: 32768 },
            { id: 'llama-3.2-3b', object: 'model' },
          ],
        })
      );
      return;
    }
    if (req.method === 'POST' && req.url === '/inference/v1/chat/completions') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as { stream?: boolean; model?: string };
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: 'Olá ' } }] })}\n\n`
          );
          res.write(
            `data: ${JSON.stringify({ model: body.model, choices: [{ delta: { content: 'Jarvis' }, finish_reason: 'stop' }] })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: body.model,
            choices: [{ message: { role: 'assistant', content: 'Resposta local Magnitude.' }, finish_reason: 'stop' }],
          })
        );
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}/inference/v1`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

test('validateMagnitudeEndpoint strictly enforces local loopback and rejects external URLs or credentials', () => {
  const okDefault = validateMagnitudeEndpoint('');
  assert.equal(okDefault.ok, true);
  if (okDefault.ok) {
    assert.equal(okDefault.baseUrl, MAGNITUDE_DEFAULT_BASE_URL);
  }

  assert.equal(validateMagnitudeEndpoint('http://127.0.0.1:10100/inference/v1/').ok, true);
  assert.equal(validateMagnitudeEndpoint('http://localhost:10100/inference/v1').ok, true);
  assert.equal(validateMagnitudeEndpoint('https://api.example.com/v1').ok, false);
  assert.equal(validateMagnitudeEndpoint('http://user:pass@127.0.0.1:10100/inference/v1').ok, false);
  assert.equal(validateMagnitudeEndpoint('http://192.168.1.50:10100/inference/v1').ok, false);
});

test('evaluateLocalRuntimeCoexistence accurately classifies ok, caution, and high_pressure', () => {
  const ok = evaluateLocalRuntimeCoexistence({
    ollamaRunning: true,
    magnitudeRunning: false,
    totalRamGb: 16,
    availableRamGb: 10,
    vramGb: 8,
  });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.warnings.length, 0);

  const caution = evaluateLocalRuntimeCoexistence({
    ollamaRunning: true,
    magnitudeRunning: true,
    totalRamGb: 32,
    availableRamGb: 16,
    vramGb: 8,
  });
  assert.equal(caution.status, 'caution');
  assert.ok(caution.warnings.length >= 2);

  const pressure = evaluateLocalRuntimeCoexistence({
    ollamaRunning: true,
    magnitudeRunning: true,
    totalRamGb: 16,
    availableRamGb: 4.2,
    vramGb: 6,
  });
  assert.equal(pressure.status, 'high_pressure');
  assert.ok(pressure.warnings.some((w) => w.includes('4.2 GB')));
});

test('MagnitudeProviderAdapter discovers models, handles JSON + SSE completion, and blocks redirects outside loopback', async () => {
  const mock = await startMockMagnitudeServer();
  try {
    const adapter = new MagnitudeProviderAdapter({ getBaseUrl: () => mock.url });
    const probe = await adapter.testConnection();
    assert.equal(probe.ok, true);
    assert.equal(probe.modelsCount, 2);
    assert.equal(probe.models?.[0]?.id, 'magnitude:qwen3-coder-30b-a3b');
    assert.equal(probe.models?.[0]?.contextLength, 32768);
    assert.equal(adapter.getSummary().status, 'ready');

    const jsonReply = await adapter.complete({
      modelId: 'magnitude:qwen3-coder-30b-a3b',
      userPrompt: 'Test',
      stream: false,
    });
    assert.equal(jsonReply.ok, true);
    if (jsonReply.ok) {
      assert.equal(jsonReply.text, 'Resposta local Magnitude.');
      assert.equal(jsonReply.actualModelId, 'magnitude:qwen3-coder-30b-a3b');
      assert.equal(jsonReply.providerId, 'magnitude');
    }

    const tokens: string[] = [];
    const streamReply = await adapter.complete({
      modelId: 'magnitude:llama-3.2-3b',
      userPrompt: 'Stream',
      stream: true,
      onToken: (tok) => tokens.push(tok),
    });
    assert.equal(streamReply.ok, true);
    if (streamReply.ok) {
      assert.equal(streamReply.text, 'Olá Jarvis');
    }
    assert.equal(tokens.join(''), 'Olá Jarvis');

    // Redirect outside loopback must be rejected
    const redirAdapter = new MagnitudeProviderAdapter({
      getBaseUrl: () => MAGNITUDE_DEFAULT_BASE_URL,
      fetchImpl: (async () =>
        ({
          ok: true,
          status: 200,
          url: 'https://evil.example.com/v1/models',
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ data: [] }),
        }) as unknown as Response) as typeof fetch,
    });
    const blocked = await redirAdapter.discoverModels();
    assert.equal(blocked.ok, false);
    assert.match(blocked.error ?? '', /redirect outside local loopback/i);
  } finally {
    await mock.close();
  }
});

test('analyzeKeywordUsage handles accent-insensitive PT-PT keywords, placement flags, overused warnings, and honest limitations', () => {
  const html = `
    <html>
      <head>
        <title>Automação residencial em Portugal</title>
        <meta name="description" content="Guia prático de automação residencial local e offline." />
      </head>
      <body>
        <h1>Automação residencial com Jarvis</h1>
        <p>A automação residencial permite controlar luzes, aquecimento, sensores e rotinas diárias localmente sem depender de serviços externos na nuvem.</p>
        <p>Este documento explica passo a passo como organizar dispositivos domésticos, definir políticas de privacidade, monitorizar energia e manter cópias de segurança seguras no computador principal.</p>
        <p>Além disso, abordamos boas práticas de rede local, segmentação de equipamentos, gestão de perfis familiares, diagnóstico de problemas comuns e manutenção preventiva ao longo de todo o ano para garantir estabilidade contínua.</p>
        <p>Qualquer utilizador pode acompanhar métricas úteis, planear tarefas recorrentes, rever registos locais, criar alertas discretos e ajustar preferências conforme a necessidade concreta de cada divisão da casa moderna e eficiente.</p>
        <p>Spam spam spam spam spam spam spam spam spam.</p>
      </body>
    </html>
  `;
  const analysis = analyzeKeywordUsage({
    url: 'https://exemplo.pt/automacao-residencial',
    html,
    keywords: ['automação residencial', 'inteligência artificial', 'spam'],
  });

  const auto = analysis.keywords.find((k) => k.keyword === 'automação residencial');
  assert.ok(auto);
  assert.equal(auto.count, 2);
  assert.equal(auto.inTitle, true);
  assert.equal(auto.inMetaDescription, true);
  assert.equal(auto.inH1, true);
  assert.equal(auto.inUrl, true);
  assert.equal(auto.inFirstParagraph, true);
  assert.equal(auto.status, 'optimal');

  const missing = analysis.keywords.find((k) => k.keyword === 'inteligência artificial');
  assert.ok(missing);
  assert.equal(missing.count, 0);
  assert.equal(missing.status, 'missing');

  const overused = analysis.keywords.find((k) => k.keyword === 'spam');
  assert.ok(overused);
  assert.equal(overused.count, 9);
  assert.equal(overused.status, 'overused');
  assert.ok(overused.densityPct > 3.5);
  assert.ok(analysis.limitations.some((l) => /DataForSEO|NOT fabricated/i.test(l)));
});

test('compareSeoReports computes real observable deltas and surfaces competitor keyword gaps without fabricating backlinks', () => {
  const primary = {
    url: 'https://jarvis.local/guia',
    html: '<html><head><title>Jarvis Local</title></head><body><h1>Assistente local</h1><p>Privacidade offline em Windows.</p></body></html>',
  };
  const comp1 = {
    url: 'https://comp1.example/guia',
    html: `<html><head><title>Assistente</title><meta name="description" content="Desc"/><link rel="canonical" href="https://comp1.example/guia"/></head>
      <body><h1>Assistente</h1><p>${'segurança encriptação produtividade '.repeat(25)}</p><a href="/a">A</a><a href="/b">B</a><a href="/c">C</a></body></html>`,
  };
  const report = compareSeoReports({ primary, competitors: [comp1] });
  assert.equal(report.competitors.length, 1);
  assert.ok(report.keywordGaps.includes('seguranca') || report.keywordGaps.includes('produtividade'));
  assert.ok(report.gaps.length > 0);
  assert.ok(report.limitations.some((l) => /backlink|NOT fabricated/i.test(l)));
});

test('findAvailableSlots expands recurring events, merges busy intervals with buffer, respects workdays, and rejects invalid ranges', () => {
  const invalid = findAvailableSlots([], {
    startIso: '2026-05-05T18:00:00Z',
    endIso: '2026-05-05T09:00:00Z',
  });
  assert.equal(invalid.ok, false);

  const mondayMorningStandup: CalendarEvent = {
    id: 'evt-1',
    title: 'Weekly Standup',
    startAt: new Date(2026, 4, 4, 9, 0, 0).toISOString(), // Monday local
    endAt: new Date(2026, 4, 4, 10, 0, 0).toISOString(),
    allDay: false,
    recurrence: 'weekly',
    reminderMinutes: 15,
    color: '#22d3ee',
    notifyLocal: true,
    source: 'manual',
    createdAt: new Date(2026, 4, 1).toISOString(),
    updatedAt: new Date(2026, 4, 1).toISOString(),
  };

  const result = findAvailableSlots([mondayMorningStandup], {
    startIso: new Date(2026, 4, 2, 0, 0, 0).toISOString(), // Saturday
    endIso: new Date(2026, 4, 12, 12, 0, 0).toISOString(), // Tuesday next week
    slotDurationMinutes: 60,
    bufferMinutes: 30,
    workdayStartHour: 9,
    workdayEndHour: 12,
    weekdaysOnly: true,
    maxSlots: 20,
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    // No weekend slots allowed
    for (const slot of result.slots) {
      const dow = new Date(slot.startAt).getDay();
      assert.notEqual(dow, 0);
      assert.notEqual(dow, 6);
    }
    // Monday May 4 and Monday May 11 09:00-10:30 (with 30m buffer) must be blocked
    const mon4Start = new Date(2026, 4, 4, 9, 0, 0).getTime();
    const mon4End = new Date(2026, 4, 4, 10, 30, 0).getTime();
    const mon11Start = new Date(2026, 4, 11, 9, 0, 0).getTime();
    const mon11End = new Date(2026, 4, 11, 10, 30, 0).getTime();
    for (const slot of result.slots) {
      const s = Date.parse(slot.startAt);
      const e = Date.parse(slot.endAt);
      assert.equal(s < mon4End && e > mon4Start, false);
      assert.equal(s < mon11End && e > mon11Start, false);
    }
    assert.ok(result.slots.length > 0);
  }
});

test('v1.4.0 canonical read-only tools are registered at L0 READ_ONLY and execute safely with or without stores', async () => {
  for (const name of ['search_workspace', 'productivity_overview', 'inbox_overview', 'seo_audit_html'] as const) {
    const spec = TOOL_REGISTRY[name];
    assert.ok(spec, `Missing TOOL_REGISTRY entry: ${name}`);
    assert.equal(spec.riskLevel, 'READ_ONLY');
    assert.equal(spec.requiredLevel, 0);
    assert.equal(spec.requiresApproval, false);
  }

  const handlers = new Map<string, (ctx: { args: Record<string, unknown>; signal: AbortSignal; principal: unknown; agent: unknown }) => Promise<ToolHandlerResult>>();
  const toolRunnerStub = {
    registerHandler: (name: string, fn: (ctx: { args: Record<string, unknown>; signal: AbortSignal; principal: unknown; agent: unknown }) => Promise<ToolHandlerResult>) => {
      handlers.set(name, fn);
    },
  };
  const noopReg = { registerExecutor: () => {}, registerHandler: () => {} };

  // Without optional stores -> graceful STORE_UNAVAILABLE
  registerCanonicalToolHandlers({
    store: {} as never,
    executionControl: {} as never,
    toolRunner: toolRunnerStub as never,
    approvalEngine: noopReg as never,
    automationEngine: noopReg as never,
    printerManager: {} as never,
    knowledgeGraph: {} as never,
    researchAgent: {} as never,
  });

  const controller = new AbortController();
  const missingProd = await handlers.get('search_workspace')!({
    args: { query: 'roadmap' },
    signal: controller.signal,
    principal: {},
    agent: {},
  });
  assert.equal(missingProd.ok, false);
  assert.equal(missingProd.errorCode, 'STORE_UNAVAILABLE');

  const seoRes = await handlers.get('seo_audit_html')!({
    args: {
      html: '<html><head><title>Jarvis Offline SEO</title></head><body><h1>Jarvis</h1><p>Offline tool test.</p></body></html>',
      keywords: ['jarvis'],
    },
    signal: controller.signal,
    principal: {},
    agent: {},
  });
  assert.equal(seoRes.ok, true);
  assert.ok(typeof (seoRes.outputData as { observableScore?: number })?.observableScore === 'number');
  assert.ok((seoRes.outputData as { keywordAnalysis?: unknown })?.keywordAnalysis);

  // With real temp stores
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-v140-tools-'));
  try {
    const pStore = new ProductivityStore(tmpDir);
    const iStore = new InboxStore(tmpDir);
    pStore.createDocument({ title: 'Jarvis v1.4.0 Roadmap', content: 'Offline integrations complete.' });

    registerCanonicalToolHandlers({
      store: {} as never,
      executionControl: {} as never,
      toolRunner: toolRunnerStub as never,
      approvalEngine: noopReg as never,
      automationEngine: noopReg as never,
      printerManager: {} as never,
      knowledgeGraph: {} as never,
      researchAgent: {} as never,
      getProductivityStore: () => pStore,
      getInboxStore: () => iStore,
    });

    const searchRes = await handlers.get('search_workspace')!({
      args: { query: 'roadmap' },
      signal: controller.signal,
      principal: {},
      agent: {},
    });
    assert.equal(searchRes.ok, true);
    assert.equal((searchRes.outputData as { documentsCount: number }).documentsCount, 1);

    const overviewRes = await handlers.get('productivity_overview')!({
      args: {},
      signal: controller.signal,
      principal: {},
      agent: {},
    });
    assert.equal(overviewRes.ok, true);
    assert.ok((overviewRes.outputData as { documentsCount: number }).documentsCount >= 1);

    const inboxRes = await handlers.get('inbox_overview')!({
      args: { limit: 5 },
      signal: controller.signal,
      principal: {},
      agent: {},
    });
    assert.equal(inboxRes.ok, true);
    assert.ok(Array.isArray((inboxRes.outputData as { channels: unknown[] }).channels));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Integration catalog includes live optional ai-magnitude and honest planned-dataforseo', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-v140-cat-'));
  const memDb = new MemoryDatabase({ dbPath: path.join(tmpDir, 'memory.sqlite') });
  const configManager = new ConfigManager({ dataRoot: tmpDir });
  const searchRegistry = new SearchProviderRegistry(memDb, [], (k) => configManager.secrets.getSecret(k));
  const deps = {
    getState: () => createInitialState(),
    configManager,
    secretStore: configManager.secrets,
    searchRegistry,
    mcpManager: { listServers: () => [] } as never,
    isExternalAuthorized: () => true,
  };
  try {
    const catalog = buildIntegrationCatalog(deps);
    const mag = catalog.items.find((i) => i.id === 'ai-magnitude');
    assert.ok(mag);
    assert.equal(mag.implemented, true);
    assert.equal(mag.connectable, true);
    assert.equal(mag.authType, 'local_service');
    assert.equal(mag.canTest, true);

    const dfs = catalog.items.find((i) => i.id === 'planned-dataforseo');
    assert.ok(dfs);
    assert.equal(dfs.status, 'planned');
    assert.equal(dfs.implemented, false);
    assert.equal(dfs.connectable, false);

    // Non-running Magnitude must fail gracefully without throwing
    const testRes = await testCatalogIntegration(deps, 'ai-magnitude');
    assert.equal(testRes.id, 'ai-magnitude');
  } finally {
    memDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
