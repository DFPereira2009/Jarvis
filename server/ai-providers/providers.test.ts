import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { OpenRouterProviderAdapter } from './openrouter';
import { NvidiaProviderAdapter } from './nvidia';
import {
  getOpenRouterAdapter,
  getNvidiaAdapter,
  getCloudProviderAdapter,
  setNvidiaBaseUrlResolver,
  setNvidiaSecretResolver,
  syncCloudProviderModelsIntoState,
  listProviderSummaries,
} from './registry';
import { isHostHardwareTelemetryQuery, classifyResearchNeed } from '../research/decision';
import { generateJarvisReply, generateOllamaCompletion } from '../ai';
import { detectGpuInfo } from '../system/hardware-detection';
import { ConfigManager } from '../config/config-manager';
import { AgentModelRouter } from '../orchestrator/model-router';
import { OrchestratorPlanner } from '../orchestrator/planner';
import { CloudConsentManager } from '../security/consent';
import { validateConfigPatch, validateRoutingConfigPatch } from '../security/validation';
import { compareBuildParity, getEmbeddedBuildInfo } from '../../src/shared/buildInfo';
import { resolveModelProviderId, selectModelRoute } from '../../src/shared/core';
import { createInitialState } from '../../src/shared/seed';

function withMockHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        handler(req, res, Buffer.concat(chunks).toString('utf8'));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind mock test server.');
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}

test('isHostHardwareTelemetryQuery detects CPU, RAM, and GPU queries and suppresses web search', () => {
  // Portuguese queries
  assert.equal(isHostHardwareTelemetryQuery('Qual é o estado atual de CPU, RAM e GPU?'), true);
  assert.equal(isHostHardwareTelemetryQuery('como está a cpu e a ram do pc?'), true);
  assert.equal(isHostHardwareTelemetryQuery('Mostra o uso da gpu e vram'), true);

  // English queries
  assert.equal(isHostHardwareTelemetryQuery('Summarize current CPU, RAM, and GPU status.'), true);
  assert.equal(isHostHardwareTelemetryQuery('What is the current cpu temperature and ram usage?'), true);
  assert.equal(isHostHardwareTelemetryQuery('check vram allocated and hardware metrics'), true);

  // Non-hardware queries
  assert.equal(isHostHardwareTelemetryQuery('Quem foi Alan Turing?'), false);
  assert.equal(isHostHardwareTelemetryQuery('What is the weather today?'), false);

  // classifyResearchNeed suppresses web search on telemetry query
  const decision = classifyResearchNeed('Qual é o estado atual de CPU, RAM e GPU?');
  assert.equal(decision.needsWeb, false);
  assert.ok(decision.reason.includes('Host hardware telemetry query'));
});

test('detectGpuInfo handles both 5-column and 7-column nvidia-smi outputs reliably', async () => {
  // 5-column format (standard legacy: name, total, used, free, driver)
  const legacyInfo = await detectGpuInfo({
    platform: 'linux',
    execRunner: async () => ({
      stdout: 'NVIDIA GeForce RTX 4070, 12288, 2048, 10240, 550.54.14\n',
      stderr: '',
    }),
  });
  assert.equal(legacyInfo.detectionStatus, 'detected');
  assert.equal(legacyInfo.model, 'NVIDIA GeForce RTX 4070');
  assert.equal(legacyInfo.vramGb, 12);
  assert.equal(legacyInfo.vramMeasured, true);
  assert.equal(legacyInfo.vramUsedGb, 2);
  assert.equal(legacyInfo.vramFreeGb, 10);

  // 7-column format (enhanced: name, total, used, free, driver, utilization, temperature)
  const enhancedInfo = await detectGpuInfo({
    platform: 'linux',
    execRunner: async () => ({
      stdout: 'NVIDIA GeForce RTX 4090, 24576, 4096, 20480, 560.35.03, 42, 58\n',
      stderr: '',
    }),
  });
  assert.equal(enhancedInfo.detectionStatus, 'detected');
  assert.equal(enhancedInfo.model, 'NVIDIA GeForce RTX 4090');
  assert.equal(enhancedInfo.vramGb, 24);
  assert.equal(enhancedInfo.vramMeasured, true);
  assert.equal(enhancedInfo.vramFreeGb, 20);
  assert.equal(enhancedInfo.utilizationPct, 42);
  assert.equal(enhancedInfo.temperatureC, 58);

  // Failure output falls back safely
  const failedInfo = await detectGpuInfo({
    platform: 'linux',
    execRunner: async () => {
      throw new Error('nvidia-smi not found');
    },
  });
  assert.equal(failedInfo.detectionStatus, 'unavailable');
  assert.equal(failedInfo.vramMeasured, false);
});

test('Qwen thinking model recovery: retries with think:false when message.thinking exhausts tokens and content is empty', async () => {
  let callCount = 0;
  const srv = await withMockHttpServer((req, res, body) => {
    if (req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ models: [{ name: 'qwen3.5:9b' }] }));
      return;
    }
    callCount += 1;
    res.setHeader('Content-Type', 'application/x-ndjson');
    const parsedBody: { think?: boolean; model?: string } = body
      ? (JSON.parse(body) as { think?: boolean; model?: string })
      : {};

    if (callCount === 1) {
      // First call: thinking model exhausts tokens in thinking, content is empty string
      assert.notEqual(parsedBody.think, false);
      res.write(JSON.stringify({ message: { role: 'assistant', content: '', thinking: 'Let me think about this step by step...' } }) + '\n');
      res.write(JSON.stringify({ done: true, done_reason: 'stop', model: 'qwen3.5:9b' }) + '\n');
      res.end();
    } else {
      // Second call: think was forced to false by retry mechanism
      assert.equal(parsedBody.think, false);
      res.write(JSON.stringify({ message: { role: 'assistant', content: 'Here is the recovered answer.' } }) + '\n');
      res.write(JSON.stringify({ done: true, done_reason: 'stop', model: 'qwen3.5:9b' }) + '\n');
      res.end();
    }
  });

  try {
    const result = await generateOllamaCompletion(
      srv.url,
      'qwen3.5:9b',
      'You are Jarvis.',
      'Hello',
      { timeoutMs: 5000, skipProbe: true }
    );

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(callCount, 2, 'Expected retry with think: false');
      assert.equal(result.text, 'Here is the recovered answer.');
      assert.equal(result.actualModelId, 'qwen3.5:9b');
    }
  } finally {
    await srv.close();
  }
});

test('OpenRouterProviderAdapter verifies API key, discovers models with pricing, and classifies 401 error', async () => {
  let requestAuthHeader = '';
  const srv = await withMockHttpServer((req, res) => {
    if (req.url === '/api/v1/models') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data: [
            {
              id: 'meta-llama/llama-3.3-70b-instruct',
              name: 'Meta: Llama 3.3 70B Instruct',
              context_length: 131072,
              pricing: { prompt: '0.00000014', completion: '0.0000004' },
            },
            {
              id: 'qwen/qwen-2.5-72b-instruct',
              name: 'Qwen: Qwen 2.5 72B Instruct',
              context_length: 32768,
              pricing: { prompt: '0.00000035', completion: '0.0000004' },
            },
          ],
        })
      );
      return;
    }

    if (req.url === '/api/v1/auth/key') {
      requestAuthHeader = req.headers.authorization || '';
      if (requestAuthHeader === 'Bearer valid-key') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { label: 'My Test Key', limit: null, usage: 0.1 } }));
      } else {
        res.statusCode = 401;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { message: 'Invalid API key provided.', code: 401 } }));
      }
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  try {
    const adapter = new OpenRouterProviderAdapter({
      baseUrl: srv.url + '/api/v1',
      getApiKey: () => 'valid-key',
    });

    // Test valid key
    const checkValid = await adapter.testConnection();
    assert.equal(checkValid.ok, true);
    assert.ok(requestAuthHeader.includes('Bearer valid-key'));

    // Discover models
    const discovery = await adapter.discoverModels();
    assert.equal(discovery.ok, true);
    assert.equal(discovery.models.length, 2);
    assert.equal(discovery.models[0].providerId, 'openrouter');
    assert.ok(discovery.models[0].id.startsWith('openrouter:meta-llama/llama-3.3-70b-instruct'));
    assert.ok(discovery.models[0].pricingLabel?.includes('$0.14'));

    // Test invalid key
    const badAdapter = new OpenRouterProviderAdapter({
      baseUrl: srv.url + '/api/v1',
      getApiKey: () => 'invalid-key',
    });
    const checkBad = await badAdapter.testConnection();
    assert.equal(checkBad.ok, false);
    assert.equal(checkBad.errorCode, 'auth_failed');
  } finally {
    await srv.close();
  }
});

test('NvidiaProviderAdapter supports SSE chat streaming and custom local/LAN baseURL', async () => {
  let capturedModel = '';
  let capturedBaseUrl = '';
  const srv = await withMockHttpServer((req, res, body) => {
    capturedBaseUrl = req.headers.host || '';
    if (req.url === '/chat/completions') {
      const parsed = JSON.parse(body) as { model: string; stream: boolean };
      capturedModel = parsed.model;
      assert.equal(parsed.stream, true);

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');

      res.write('data: {"choices":[{"delta":{"role":"assistant","content":"Streaming from "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"NVIDIA NIM adapter."}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    if (req.url === '/models') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data: [
            { id: 'meta/llama-3.1-70b-instruct' },
            { id: 'deepseek-ai/deepseek-r1' },
          ],
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  try {
    const adapter = new NvidiaProviderAdapter({
      getBaseUrl: () => srv.url,
      getApiKey: () => 'nvapi-test-key',
    });

    const streamChunks: string[] = [];
    const reply = await adapter.complete({
      modelId: 'nvidia:meta/llama-3.1-70b-instruct',
      userPrompt: 'Hi',
      stream: true,
      onToken: (tok) => streamChunks.push(tok),
    });

    assert.equal(reply.ok, true);
    if (reply.ok) {
      assert.equal(capturedModel, 'meta/llama-3.1-70b-instruct');
      assert.equal(reply.text, 'Streaming from NVIDIA NIM adapter.');
      assert.equal(streamChunks.join(''), 'Streaming from NVIDIA NIM adapter.');
      assert.equal(reply.providerId, 'nvidia');
    }
  } finally {
    await srv.close();
  }
});

test('AI provider registry manages adapters, state model sync, and summaries', () => {
  const openRouter = getOpenRouterAdapter();
  assert.equal(openRouter.id, 'openrouter');
  assert.equal(openRouter.capabilities.streaming, true);

  const nvidia = getNvidiaAdapter();
  assert.equal(nvidia.id, 'nvidia');
  assert.equal(nvidia.capabilities.customEndpoint, true);

  const cloudAdapter = getCloudProviderAdapter('openrouter');
  assert.equal(cloudAdapter.id, 'openrouter');

  // Test syncCloudProviderModelsIntoState
  const state = createInitialState();
  syncCloudProviderModelsIntoState(state, 'openrouter', [
    {
      id: 'openrouter:meta-llama/llama-3.3-70b-instruct',
      name: 'Llama 3.3 70B Instruct',
      family: 'meta-llama',
      provider: 'cloud',
      sizeGb: 0,
      vramRequiredGb: 0,
      ramRequiredGb: 0,
      strengths: ['cloud', 'chat'],
      quantization: 'API',
      contextLength: 131072,
      installed: true,
      loaded: false,
      status: 'ready',
      pricingLabel: '$0.14 / M tok',
    },
  ]);
  const found = state.models.find((m) => m.id === 'openrouter:meta-llama/llama-3.3-70b-instruct');
  assert.ok(found);
  assert.equal(found.providerId, 'openrouter');
  assert.equal(found.pricingLabel, '$0.14 / M tok');

  // Test listProviderSummaries
  const summaries = listProviderSummaries({
    state,
    geminiConfigured: true,
    geminiKeyHint: 'AIza...test',
  });
  assert.equal(summaries.length, 4);
  assert.deepEqual(
    summaries.map((s) => s.id),
    ['ollama', 'openrouter', 'nvidia', 'gemini']
  );
  const geminiSummary = summaries.find((s) => s.id === 'gemini');
  assert.ok(geminiSummary);
  assert.equal(geminiSummary.configured, true);
  assert.equal(geminiSummary.keyHint, 'AIza...test');
});

test('OpenRouter & NVIDIA report served model identity, zero local VRAM, ready unprobed status, and HTTP 402 credits error', async () => {
  const srv = await withMockHttpServer((req, res) => {
    if (req.url === '/api/v1/models') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data: [{ id: 'anthropic/claude-sonnet', name: 'Claude Sonnet', context_length: 200000 }],
        })
      );
      return;
    }
    if (req.url === '/api/v1/chat/completions') {
      if (req.headers.authorization === 'Bearer no-credits') {
        res.statusCode = 402;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { message: 'Insufficient credits' } }));
        return;
      }
      res.setHeader('Content-Type', 'text/event-stream');
      res.write('data: {"model":"anthropic/claude-sonnet-2026","choices":[{"delta":{"content":"Hi"}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  try {
    const adapter = new OpenRouterProviderAdapter({
      baseUrl: srv.url + '/api/v1',
      getApiKey: () => 'valid-key',
    });
    // Configured before probing must report configured_untested (neither falsely ready nor degraded)
    assert.equal(adapter.getSummary().status, 'configured_untested');
    assert.equal(adapter.getSummary().reachable, null);

    const disc = await adapter.discoverModels();
    assert.equal(disc.ok, true);
    assert.equal(disc.models[0].sizeGb, 0);
    assert.equal(disc.models[0].vramRequiredGb, 0);

    const completion = await adapter.complete({
      modelId: 'openrouter:anthropic/claude-sonnet',
      userPrompt: 'Hello',
      stream: true,
    });
    assert.equal(completion.ok, true);
    if (completion.ok) {
      assert.equal(completion.actualModelId, 'anthropic/claude-sonnet-2026');
    }

    const poorAdapter = new OpenRouterProviderAdapter({
      baseUrl: srv.url + '/api/v1',
      getApiKey: () => 'no-credits',
    });
    const failed = await poorAdapter.complete({
      modelId: 'openrouter:anthropic/claude-sonnet',
      userPrompt: 'Hello',
    });
    assert.equal(failed.ok, false);
    if (!failed.ok) {
      assert.equal(failed.retryable, false);
      assert.equal(failed.structuredError.httpStatus, 402);
      assert.match(failed.error, /credits/i);
    }
  } finally {
    await srv.close();
  }
});

test('NVIDIA routing validation accepts real provider IDs, rejects invalid ones, and preserves providerId vs cloud classification', () => {
  // Validation accepts all supported provider IDs plus legacy 'cloud' and null
  for (const allowed of ['ollama', 'cloud', 'openrouter', 'nvidia', 'gemini', null] as const) {
    const res = validateRoutingConfigPatch({ manualProvider: allowed });
    assert.equal(res.ok, true, `Expected manualProvider=${String(allowed)} to be accepted`);
    if (res.ok) {
      assert.equal(res.value.manualProvider, allowed);
    }
  }
  const bad = validateRoutingConfigPatch({ manualProvider: 'invalid-vendor' });
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.match(bad.error, /manualProvider must be/);
  }

  // resolveModelProviderId preserves explicit providerId and infers legacy IDs
  assert.equal(
    resolveModelProviderId({ id: 'nvidia:meta/llama-3.1-70b-instruct', provider: 'cloud', providerId: 'nvidia' }),
    'nvidia'
  );
  assert.equal(
    resolveModelProviderId({ id: 'nvidia:deepseek-ai/deepseek-r1', provider: 'cloud' }),
    'nvidia'
  );
  assert.equal(
    resolveModelProviderId({ id: 'openrouter:openai/gpt-4o', provider: 'cloud' }),
    'openrouter'
  );
  assert.equal(
    resolveModelProviderId({ id: 'gemini-2.5-flash', provider: 'cloud' }),
    'gemini'
  );
  assert.equal(
    resolveModelProviderId({ id: 'qwen3.5:4b', provider: 'ollama' }),
    'ollama'
  );

  // selectModelRoute keeps provider: 'cloud' (routing classification) AND providerId: 'nvidia' (identity)
  const state = createInitialState();
  syncCloudProviderModelsIntoState(state, 'nvidia', [
    {
      id: 'nvidia:meta/llama-3.1-70b-instruct',
      name: 'Llama 3.1 70B Instruct',
      family: 'meta',
      provider: 'cloud',
      providerId: 'nvidia',
      sizeGb: 0,
      vramRequiredGb: 0,
      ramRequiredGb: 0,
      strengths: ['cloud', 'chat'],
      quantization: 'API',
      contextLength: 131072,
      installed: true,
      loaded: false,
      status: 'ready',
    },
  ]);

  const routingConfig = {
    ...state.routingConfig,
    selectionMode: 'manual' as const,
    cloudEnabled: true,
    manualProvider: 'nvidia' as const,
    manualModelId: 'nvidia:meta/llama-3.1-70b-instruct',
    activeCloudModelId: 'nvidia:meta/llama-3.1-70b-instruct',
  };
  const route = selectModelRoute('Explain transformers briefly', state.models, routingConfig, {
    consentGranted: true,
  });
  assert.equal(route.provider, 'cloud');
  assert.equal(route.providerId, 'nvidia');
  assert.equal(route.modelId, 'nvidia:meta/llama-3.1-70b-instruct');

  // When manualProvider is 'nvidia' and manualModelId is null, falls back to activeCloudModelId (not local Ollama)
  const fallbackRoute = selectModelRoute('Explain transformers briefly', state.models, {
    ...routingConfig,
    manualModelId: null,
  }, { consentGranted: true });
  assert.equal(fallbackRoute.provider, 'cloud');
  assert.equal(fallbackRoute.providerId, 'nvidia');
  assert.equal(fallbackRoute.modelId, 'nvidia:meta/llama-3.1-70b-instruct');

  // Config persistence & restoration preserves manualProvider: 'nvidia'
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-nvidia-cfg-'));
  try {
    const cm1 = new ConfigManager({ dataRoot: tmpDir });
    cm1.updateUserPreferences({
      ai: {
        ...cm1.getConfig().ai,
        selectionMode: 'manual',
        manualProvider: 'nvidia',
        manualModelId: 'nvidia:meta/llama-3.1-70b-instruct',
        activeCloudModelId: 'nvidia:meta/llama-3.1-70b-instruct',
      },
    });
    const cm2 = new ConfigManager({ dataRoot: tmpDir });
    assert.equal(cm2.getConfig().ai.manualProvider, 'nvidia');
    assert.equal(cm2.getConfig().ai.manualModelId, 'nvidia:meta/llama-3.1-70b-instruct');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('NVIDIA end-to-end generateJarvisReply supports key lookup, streaming, abort, invalid config, and tool-enabled agent routing', async () => {
  let receivedAuth = '';
  let receivedModel = '';
  const srv = await withMockHttpServer((req, res, body) => {
    if (req.url === '/chat/completions') {
      receivedAuth = String(req.headers.authorization || '');
      const parsed = JSON.parse(body) as { model: string; stream?: boolean; messages?: Array<{ content: string }> };
      receivedModel = parsed.model;
      if (parsed.messages?.some((m) => m.content.includes('__SLOW__'))) {
        // Hold stream open so AbortController cancels it cleanly
        res.setHeader('Content-Type', 'text/event-stream');
        res.flushHeaders();
        res.write('data: {"choices":[{"delta":{"content":"Partial..."}}]}\n\n');
        return;
      }
      res.setHeader('Content-Type', 'text/event-stream');
      res.write('data: {"model":"meta/llama-3.1-70b-instruct","choices":[{"delta":{"content":"Verified "}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"NVIDIA reply."}}]}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  // Restore resolvers cleanly after test
  const prevSecret = () => null;
  setNvidiaBaseUrlResolver(() => srv.url);
  setNvidiaSecretResolver(() => 'nvapi-regression-secret');

  try {
    const state = createInitialState();
    state.routingConfig.cloudEnabled = true;
    state.routingConfig.selectionMode = 'manual';
    state.routingConfig.manualProvider = 'nvidia';
    state.routingConfig.manualModelId = 'nvidia:meta/llama-3.1-70b-instruct';
    state.routingConfig.activeCloudModelId = 'nvidia:meta/llama-3.1-70b-instruct';
    syncCloudProviderModelsIntoState(state, 'nvidia', [
      {
        id: 'nvidia:meta/llama-3.1-70b-instruct',
        name: 'Llama 3.1 70B Instruct',
        family: 'meta',
        provider: 'cloud',
        providerId: 'nvidia',
        sizeGb: 0,
        vramRequiredGb: 0,
        ramRequiredGb: 0,
        strengths: ['cloud', 'chat'],
        quantization: 'API',
        contextLength: 131072,
        installed: true,
        loaded: false,
        status: 'ready',
      },
    ]);

    // Tool-enabled agent routing preserves providerId: 'nvidia' and provider: 'cloud'
    const agent = state.agents.find((a) => a.tools.includes('web_research')) ?? state.agents[0];
    const router = new AgentModelRouter({
      consentManager: new CloudConsentManager(),
      prober: async () => ({ reachable: false, endpoint: 'http://127.0.0.1:11434', models: [] }),
    });
    const resolved = await router.resolveAgentRoute({
      prompt: 'Check recent updates',
      agent,
      models: state.models,
      routingConfig: state.routingConfig,
    });
    assert.equal(resolved.route.provider, 'cloud');
    assert.equal(resolved.route.providerId, 'nvidia');
    assert.equal(resolved.route.modelId, 'nvidia:meta/llama-3.1-70b-instruct');

    // Successful streamed inference via generateJarvisReply
    const tokens: string[] = [];
    const reply = await generateJarvisReply({
      state,
      prompt: 'Hello NVIDIA',
      agent,
      useProvider: 'cloud',
      providerId: resolved.route.providerId,
      modelId: resolved.route.modelId,
      allowCloudFallback: false,
      onToken: (t) => tokens.push(t),
    });
    assert.equal(reply.ok, true);
    if (reply.ok) {
      assert.equal(reply.providerId, 'nvidia');
      assert.equal(reply.actualModelId, 'meta/llama-3.1-70b-instruct');
      assert.equal(reply.text, 'Verified NVIDIA reply.');
      assert.equal(tokens.join(''), 'Verified NVIDIA reply.');
      assert.equal(receivedAuth, 'Bearer nvapi-regression-secret');
      assert.equal(receivedModel, 'meta/llama-3.1-70b-instruct');
    }

    // Stream cancellation via AbortController
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('user_cancelled'), 60);
    const cancelled = await generateJarvisReply({
      state,
      prompt: '__SLOW__',
      agent,
      useProvider: 'cloud',
      providerId: 'nvidia',
      modelId: 'nvidia:meta/llama-3.1-70b-instruct',
      allowCloudFallback: false,
      signal: controller.signal,
    });
    clearTimeout(timer);
    assert.equal(cancelled.ok, false);
    if (!cancelled.ok) {
      assert.equal(cancelled.providerId, 'nvidia');
      assert.equal(cancelled.errorCode, 'aborted');
    }

    // Invalid configuration (missing NVIDIA key) fails honestly without switching provider
    const hadOriginalNvidiaKey = Object.prototype.hasOwnProperty.call(process.env, 'NVIDIA_API_KEY');
    const originalNvidiaKey = process.env.NVIDIA_API_KEY;
    try {
      delete process.env.NVIDIA_API_KEY;
      setNvidiaSecretResolver(() => null);
      const unconfigured = await generateJarvisReply({
        state,
        prompt: 'Should fail cleanly',
        agent,
        useProvider: 'cloud',
        providerId: 'nvidia',
        modelId: 'nvidia:meta/llama-3.1-70b-instruct',
        allowCloudFallback: false,
      });
      assert.equal(unconfigured.ok, false);
      if (!unconfigured.ok) {
        assert.equal(unconfigured.providerId, 'nvidia');
        assert.match(unconfigured.error, /not configured|api key/i);
      }
    } finally {
      if (hadOriginalNvidiaKey) {
        process.env.NVIDIA_API_KEY = originalNvidiaKey;
      } else {
        delete process.env.NVIDIA_API_KEY;
      }
    }
  } finally {
    setNvidiaSecretResolver(prevSecret);
    setNvidiaBaseUrlResolver(() => 'https://integrate.api.nvidia.com/v1');
    await srv.close();
  }
});

test('Phase 5: validateConfigPatch & validateRoutingConfigPatch stay synchronized, preserve blocked NVIDIA providerId, reset adapter state, and check build parity', async () => {
  const validPatch = validateConfigPatch({
    patch: {
      ai: {
        selectionMode: 'manual',
        manualProvider: 'nvidia',
        manualModelId: 'nvidia:meta/llama-3.1-70b-instruct',
        nvidiaBaseUrl: 'https://integrate.api.nvidia.com/v1/',
        ollamaKeepAlive: '10m',
        defaultContextWindow: 16384,
      },
    },
    overrideKeys: ['ai.selectionMode', 'ai.manualProvider', 'ai.nvidiaBaseUrl'],
  });
  assert.equal(validPatch.ok, true);
  if (validPatch.ok) {
    assert.equal(validPatch.value.patch.ai?.manualProvider, 'nvidia');
    assert.equal(validPatch.value.patch.ai?.nvidiaBaseUrl, 'https://integrate.api.nvidia.com/v1');
  }

  const clearNvidiaUrl = validateRoutingConfigPatch({ nvidiaBaseUrl: '' });
  assert.equal(clearNvidiaUrl.ok, true);
  if (clearNvidiaUrl.ok) {
    assert.equal(clearNvidiaUrl.value.nvidiaBaseUrl, '');
  }

  assert.equal(
    validateConfigPatch({ patch: { ai: { manualProvider: 'unknown-vendor' } } }).ok,
    false
  );
  assert.equal(
    validateConfigPatch({ patch: { ai: { unexpectedKey: 1 } } }).ok,
    false
  );
  assert.equal(
    validateRoutingConfigPatch({ unexpectedKey: 1 }).ok,
    false
  );

  // Blocked NVIDIA routes must preserve providerId: 'nvidia' rather than collapsing to generic 'cloud'
  const state = createInitialState();
  syncCloudProviderModelsIntoState(state, 'nvidia', [
    {
      id: 'nvidia:meta/llama-3.1-70b-instruct',
      name: 'Llama 3.1 70B Instruct',
      family: 'meta',
      provider: 'cloud',
      providerId: 'nvidia',
      sizeGb: 0,
      vramRequiredGb: 0,
      ramRequiredGb: 0,
      strengths: ['cloud', 'chat'],
      quantization: 'API',
      contextLength: 131072,
      installed: true,
      loaded: false,
      status: 'ready',
    },
  ]);

  const blockedPolicy = selectModelRoute(
    'Analyze NVIDIA NIM response',
    state.models,
    {
      ...state.routingConfig,
      selectionMode: 'manual',
      cloudEnabled: false,
      manualProvider: 'nvidia',
      manualModelId: 'nvidia:meta/llama-3.1-70b-instruct',
    },
    { consentGranted: false }
  );
  assert.equal(blockedPolicy.provider, 'blocked');
  assert.equal(blockedPolicy.providerId, 'nvidia');

  const missingManualModel = selectModelRoute(
    'Missing model check',
    state.models,
    {
      ...state.routingConfig,
      selectionMode: 'manual',
      cloudEnabled: true,
      manualProvider: 'nvidia',
      manualModelId: 'nvidia:does-not-exist/model',
    },
    { consentGranted: true }
  );
  assert.equal(missingManualModel.provider, 'blocked');
  assert.equal(missingManualModel.providerId, 'nvidia');

  // OrchestratorPlanner forwards providerId: 'nvidia' to modelExecutor
  let capturedPlannerProviderId: string | undefined;
  let capturedPlannerModelId: string | undefined;
  const planner = new OrchestratorPlanner({
    modelRouter: new AgentModelRouter({
      consentManager: new CloudConsentManager(),
      prober: async () => ({ reachable: false, endpoint: 'http://127.0.0.1:11434', models: [] }),
    }),
    modelExecutor: async (params) => {
      capturedPlannerProviderId = params.providerId;
      capturedPlannerModelId = params.modelId;
      return {
        ok: true,
        executedBy: `${params.providerId}:${params.modelId}`,
        text: JSON.stringify({
          mode: 'single-agent',
          complexity: 'moderate',
          planReason: 'Use NVIDIA cloud route.',
          steps: [
            {
              id: 'step-1',
              agentId: 'agent-main',
              title: 'Answer question',
              objective: params.prompt,
              expectedOutput: 'Verified reply',
              dependsOn: [],
              depth: 1,
              toolRequests: [],
            },
          ],
        }),
      };
    },
  });

  state.routingConfig.selectionMode = 'manual';
  state.routingConfig.cloudEnabled = true;
  state.routingConfig.requireSensitiveConsent = false;
  state.routingConfig.manualProvider = 'nvidia';
  state.routingConfig.manualModelId = 'nvidia:meta/llama-3.1-70b-instruct';
  state.routingConfig.activeCloudModelId = 'nvidia:meta/llama-3.1-70b-instruct';

  const planRes = await planner.planTask({
    prompt: 'Design a reliable backup plan and test checklist for Jarvis.',
    state,
    coordinator: state.agents[0],
    policy: {
      maxDelegationDepth: 2,
      maxConcurrentSubtasks: 3,
      maxStepsPerTask: 6,
      defaultStepTimeoutMs: 25000,
      defaultMaxIterations: 4,
      defaultMaxTokens: 1200,
      allowRetryOnce: true,
    },
    principal: { role: 'owner', id: 'owner-1', label: 'Owner' },
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
    useLlmPlanner: true,
    forceLlmPlanner: true,
  });
  assert.equal(planRes.ok, true);
  assert.equal(capturedPlannerProviderId, 'nvidia');
  assert.equal(capturedPlannerModelId, 'nvidia:meta/llama-3.1-70b-instruct');

  // NvidiaProviderAdapter.resetState clears cached errors & reachability
  const errSrv = await withMockHttpServer((_req, res) => {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: { message: 'Invalid NVIDIA key' } }));
  });
  try {
    const adapter = new NvidiaProviderAdapter({
      getBaseUrl: () => errSrv.url,
      getApiKey: () => 'nvapi-bad-key',
    });
    await adapter.discoverModels();
    assert.ok(adapter.getLastError());
    assert.equal(adapter.getLastReachable(), false);
    adapter.resetState();
    assert.equal(adapter.getLastError(), null);
    assert.equal(adapter.getLastReachable(), null);
  } finally {
    await errSrv.close();
  }

  // Build parity comparison detects version & buildId drift cleanly
  const embedded = getEmbeddedBuildInfo();
  assert.equal(
    compareBuildParity(embedded, { version: embedded.version, buildId: embedded.buildId }).matched,
    true
  );
  const mismatch = compareBuildParity(embedded, {
    version: embedded.version,
    buildId: 'stale-other-build',
  });
  assert.equal(mismatch.matched, false);
  assert.match(mismatch.reason || '', /mismatch/i);
});



