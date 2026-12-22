import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { OpenRouterProviderAdapter } from './openrouter';
import { NvidiaProviderAdapter } from './nvidia';
import {
  getOpenRouterAdapter,
  getNvidiaAdapter,
  getCloudProviderAdapter,
  syncCloudProviderModelsIntoState,
  listProviderSummaries,
} from './registry';
import { isHostHardwareTelemetryQuery, classifyResearchNeed } from '../research/decision';
import { generateOllamaCompletion } from '../ai';
import { detectGpuInfo } from '../system/hardware-detection';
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
    // Configured before probing should report ready (not falsely degraded)
    assert.equal(adapter.getSummary().status, 'ready');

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

