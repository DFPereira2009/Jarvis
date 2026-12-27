import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInitialState } from '../src/shared/seed';
import { ChatView, formatElapsedSeconds } from '../src/components/ChatView';
import { SafeRichText } from '../src/components/SafeRichText';
import {
  DEFAULT_OLLAMA_DIAGNOSTICS_TIMEOUT_MS,
  DEFAULT_OLLAMA_INITIAL_TIMEOUT_MS,
  DEFAULT_OLLAMA_STALL_TIMEOUT_MS,
  DEFAULT_OLLAMA_THINK_MODE,
  classifyOllamaRuntimeError,
  generateJarvisReply,
  generateOllamaCompletion,
  readOllamaChatResponse,
  runModelDiagnostics,
} from './ai';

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
        throw new Error('Failed to bind mock Ollama server.');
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

function makeDelayedStream(chunks: Array<{ delayMs: number; text: string }>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const c of chunks) {
        await new Promise((resolve) => setTimeout(resolve, c.delayMs));
        try {
          controller.enqueue(encoder.encode(c.text));
        } catch {
          return;
        }
      }
      try {
        controller.close();
      } catch {
        // Stream already cancelled
      }
    },
  });
}

test('default Ollama reliability timeouts support large cold loads (> 35s) and default thinkMode is off', () => {
  assert.ok(DEFAULT_OLLAMA_INITIAL_TIMEOUT_MS >= 180_000, 'initial cold-load timeout should be >= 180s');
  assert.ok(DEFAULT_OLLAMA_INITIAL_TIMEOUT_MS > 35_000, 'initial timeout must exceed 35s');
  assert.ok(DEFAULT_OLLAMA_STALL_TIMEOUT_MS >= 30_000, 'stall timeout should be >= 30s');
  assert.ok(DEFAULT_OLLAMA_DIAGNOSTICS_TIMEOUT_MS >= 120_000, 'diagnostics timeout must be >= 120s');
  assert.equal(DEFAULT_OLLAMA_THINK_MODE, 'off');
});

test('readOllamaChatResponse waits for slow first chunk beyond stallTimeoutMs without premature cancel', async () => {
  const body = makeDelayedStream([
    { delayMs: 180, text: `${JSON.stringify({ message: { content: 'Olá ' } })}\n` },
    { delayMs: 25, text: `${JSON.stringify({ message: { content: 'mundo!' }, done: true, done_reason: 'stop' })}\n` },
  ]);

  const parsed = await readOllamaChatResponse(body, {
    initialTimeoutMs: 500,
    stallTimeoutMs: 90,
  });

  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.content, 'Olá mundo!');
    assert.ok((parsed.firstChunkMs ?? 0) >= 150, 'should record real first-chunk latency');
  }
});

test('generateOllamaCompletion returns timeout (never empty_response) on genuine inter-chunk stall', async () => {
  const srv = await withMockHttpServer((req, res) => {
    if (req.url === '/api/chat') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ message: { content: '' } })}\n`);
      // Intentionally stall without sending another chunk or closing
      const hangTimer = setTimeout(() => {
        if (!res.writableEnded) res.end();
      }, 2000);
      res.on('close', () => clearTimeout(hangTimer));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  try {
    const res = await generateOllamaCompletion(srv.url, 'qwen4:latest', 'sys', 'hi', {
      skipProbe: true,
      initialTimeoutMs: 1500,
      stallTimeoutMs: 120,
      timeoutMs: 3000,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.errorCode, 'timeout');
      assert.notEqual(res.errorCode, 'empty_response');
      assert.equal(res.retryable, true);
    }
  } finally {
    await srv.close();
  }
});

test('generateOllamaCompletion keeps user cancellation (aborted) distinct from timeout', async () => {
  const srv = await withMockHttpServer((req, res) => {
    if (req.url === '/api/chat') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      const hangTimer = setTimeout(() => {
        if (!res.writableEnded) res.end();
      }, 3000);
      res.on('close', () => clearTimeout(hangTimer));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  try {
    const userController = new AbortController();
    setTimeout(() => userController.abort('Cancelled by user'), 80);

    const res = await generateOllamaCompletion(srv.url, 'qwen4:latest', 'sys', 'hi', {
      skipProbe: true,
      initialTimeoutMs: 2500,
      stallTimeoutMs: 1000,
      timeoutMs: 5000,
      signal: userController.signal,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.errorCode, 'aborted');
      assert.notEqual(res.errorCode, 'timeout');
    }
  } finally {
    await srv.close();
  }
});

test('generateOllamaCompletion handles thinking-only responses without leaking reasoning, supports thinkMode, and falls back on HTTP 400', async () => {
  const seenThinkFlags: Array<unknown> = [];
  let mode: 'thinking_only_message' | 'thinking_only_top' | 'reject_think_400' | 'ok_after_retry' =
    'thinking_only_message';

  const srv = await withMockHttpServer((req, res, body) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/chat') {
      const payload = JSON.parse(body) as { think?: boolean };
      seenThinkFlags.push(payload.think);

      if (mode === 'thinking_only_message') {
        res.end(
          JSON.stringify({
            message: { role: 'assistant', content: '', thinking: 'SECRET_INTERNAL_REASONING_XYZ' },
            done: true,
            done_reason: 'length',
          })
        );
        return;
      }

      if (mode === 'thinking_only_top') {
        res.end(
          JSON.stringify({
            message: { role: 'assistant', content: '' },
            thinking: 'TOP_LEVEL_REASONING_SECRET',
            done: true,
            done_reason: 'stop',
          })
        );
        return;
      }

      if (mode === 'reject_think_400') {
        if ('think' in payload) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'model does not support think parameter' }));
          return;
        }
        res.end(JSON.stringify({ message: { content: 'COMPAT_OK' }, done: true, done_reason: 'stop' }));
        return;
      }

      if (mode === 'ok_after_retry') {
        if (payload.think === false) {
          res.end(JSON.stringify({ message: { content: 'FINAL_VISIBLE_ANSWER' }, done: true, done_reason: 'stop' }));
          return;
        }
        res.end(
          JSON.stringify({
            message: { content: '', thinking: 'INTERNAL_THOUGHT' },
            done: true,
            done_reason: 'stop',
          })
        );
        return;
      }
    }
    res.statusCode = 404;
    res.end();
  });

  try {
    // 1. message.thinking only + thinkMode 'on' => no retry, never leak reasoning
    seenThinkFlags.length = 0;
    mode = 'thinking_only_message';
    const r1 = await generateOllamaCompletion(srv.url, 'qwen4:latest', 'sys', 'hi', {
      skipProbe: true,
      thinkMode: 'on',
      modelSupportsThinking: true,
    });
    assert.equal(r1.ok, false);
    if (!r1.ok) {
      assert.equal(r1.errorCode, 'empty_response');
      assert.equal(r1.error.includes('SECRET_INTERNAL_REASONING_XYZ'), false);
      assert.match(r1.error, /token limit|internal reasoning/i);
    }
    assert.deepEqual(seenThinkFlags, [true], 'must not retry when thinkMode is explicitly on');

    // 2. top-level thinking only with allowThinkingRetry: false => single request, no leak
    seenThinkFlags.length = 0;
    mode = 'thinking_only_top';
    const r2 = await generateOllamaCompletion(srv.url, 'qwen4:latest', 'sys', 'hi', {
      skipProbe: true,
      thinkMode: 'auto',
      allowThinkingRetry: false,
    });
    assert.equal(r2.ok, false);
    if (!r2.ok) {
      assert.equal(r2.errorCode, 'empty_response');
      assert.equal(r2.error.includes('TOP_LEVEL_REASONING_SECRET'), false);
    }
    assert.equal(seenThinkFlags.length, 1, 'must not blindly double-load when retry disabled');

    // 3. thinkMode 'off' sends think: false and retries without think if server rejects with HTTP 400
    seenThinkFlags.length = 0;
    mode = 'reject_think_400';
    const r3 = await generateOllamaCompletion(srv.url, 'llama3.2:3b', 'sys', 'hi', {
      skipProbe: true,
      thinkMode: 'off',
      modelSupportsThinking: true,
    });
    assert.equal(r3.ok, true);
    if (r3.ok) {
      assert.equal(r3.text, 'COMPAT_OK');
    }
    assert.deepEqual(seenThinkFlags, [false, undefined]);

    // 4. thinkMode 'auto' retries once with think: false when thinking-only response finishes fast
    seenThinkFlags.length = 0;
    mode = 'ok_after_retry';
    const r4 = await generateOllamaCompletion(srv.url, 'qwen4:latest', 'sys', 'hi', {
      skipProbe: true,
      thinkMode: 'auto',
      modelSupportsThinking: true,
    });
    assert.equal(r4.ok, true);
    if (r4.ok) {
      assert.equal(r4.text, 'FINAL_VISIBLE_ANSWER');
    }
    assert.deepEqual(seenThinkFlags, [undefined, false]);
  } finally {
    await srv.close();
  }
});

test('runModelDiagnostics passes adequate cold-load timeout (>= 120s default) instead of hardcoded 15s', async () => {
  const state = createInitialState();
  state.routingConfig.selectionMode = 'manual';
  state.routingConfig.manualModelId = 'qwen4:latest';

  const seenTimeouts: Array<number | undefined> = [];
  await runModelDiagnostics({
    state,
    probeFn: async () => ({
      reachable: true,
      endpoint: state.routingConfig.ollamaUrl,
      models: ['qwen4:latest'],
      latencyMs: 12,
    }),
    completeOllamaFn: async (_url, _modelId, _sys, _prompt, opts) => {
      seenTimeouts.push(opts?.timeoutMs);
      return { ok: true, text: 'OK', latencyMs: 53_600 };
    },
  });

  assert.equal(seenTimeouts.length, 1);
  assert.ok((seenTimeouts[0] ?? 0) >= 120_000, `expected >= 120000ms diagnostic timeout, got ${seenTimeouts[0]}`);
});

test('ChatView renders fallbackWarning, lastChatError, elapsed time, and Retry controls', () => {
  assert.equal(formatElapsedSeconds(0), '0s');
  assert.equal(formatElapsedSeconds(53_600), '53s');
  assert.equal(formatElapsedSeconds(125_000), '2m 05s');

  const state = createInitialState();
  state.messages = [
    {
      id: 'm-fallback',
      role: 'assistant',
      text: 'Hardware snapshot: RTX 3060 12 GB, 32 GB RAM.',
      timestamp: new Date().toISOString(),
      agentId: 'agent-main',
      agentName: 'J.A.R.V.I.S.',
      fallbackWarning: {
        message: 'Ollama timed out waiting for first token.',
        errorCode: 'timeout',
        retryable: true,
        providerId: 'ollama',
        modelId: 'qwen4:latest',
      },
    },
  ];

  const htmlIdleWithError = renderToStaticMarkup(
    React.createElement(ChatView, {
      state,
      sending: false,
      sendStartedAt: null,
      lastChatError: {
        message: 'Ollama timed out waiting for first token.',
        errorCode: 'timeout',
        retryable: true,
      },
      activeAgentId: 'agent-main',
      activeAgentName: 'J.A.R.V.I.S.',
      activeAiInfo: {
        provider: 'ollama',
        providerLabel: 'Ollama (Local)',
        modelName: 'qwen4:latest',
        executionTier: 'exceeds_ram',
        warning: 'Estimated memory exceeds system RAM.',
      },
      browserContext: null,
      onClearBrowserContext: () => {},
      onSend: async () => {},
      onCancel: () => {},
      onRetryLast: async () => {},
      onOpenInBrowser: () => {},
    })
  );

  assert.match(htmlIdleWithError, /Model response unavailable \(fallback shown\)/);
  assert.match(htmlIdleWithError, /Ollama timed out waiting for first token\./);
  assert.match(htmlIdleWithError, /Retry/);
  assert.match(htmlIdleWithError, /Exceeds est\. RAM/);
  assert.match(htmlIdleWithError, /Estimated memory exceeds system RAM\./);

  const htmlSending = renderToStaticMarkup(
    React.createElement(ChatView, {
      state,
      sending: true,
      sendStartedAt: Date.now() - 12_500,
      lastChatError: null,
      activeAgentId: 'agent-main',
      activeAgentName: 'J.A.R.V.I.S.',
      activeAiInfo: {
        provider: 'ollama',
        providerLabel: 'Ollama (Local)',
        modelName: 'qwen4:latest',
        executionTier: 'offload',
      },
      browserContext: null,
      onClearBrowserContext: () => {},
      onSend: async () => {},
      onCancel: () => {},
      onRetryLast: async () => {},
      onOpenInBrowser: () => {},
    })
  );

  assert.match(htmlSending, /Stop/);
  assert.match(htmlSending, /tabular-nums/);
});

test('Phase 0: classifies cudaMalloc OOM and streamed runner termination as insufficient_memory (non-retryable) and blocks pre-flight oversized local models', async () => {
  const cudaOom = classifyOllamaRuntimeError('cudaMalloc failed: out of memory', 'qwen4:latest', 500);
  assert.equal(cudaOom.errorCode, 'insufficient_memory');
  assert.equal(cudaOom.retryable, false);

  const runnerDied = classifyOllamaRuntimeError('llama runner process has terminated: exit status 2', 'qwen4:latest', 500);
  assert.equal(runnerDied.errorCode, 'insufficient_memory');
  assert.equal(runnerDied.retryable, false);

  // Streamed NDJSON OOM error from Ollama must classify as insufficient_memory
  const oomStream = makeDelayedStream([
    { delayMs: 5, text: `${JSON.stringify({ error: 'model requires more system memory (43.0 GiB) than is available (31.8 GiB)' })}\n` },
  ]);
  const parsedOom = await readOllamaChatResponse(oomStream, { modelId: 'qwen4:latest' });
  assert.equal(parsedOom.ok, false);
  if (!parsedOom.ok) {
    assert.equal(parsedOom.errorCode, 'insufficient_memory');
    assert.equal(parsedOom.retryable, false);
  }

  // Pre-flight guard in generateJarvisReply must block ~43 GB model on 31.8 GB RAM BEFORE hitting Ollama HTTP
  const state = createInitialState();
  state.routingConfig.hardwareProfile = {
    os: 'Windows 11',
    gpu: 'NVIDIA GeForce RTX 3060',
    vramGb: 12,
    ramGb: 31.8,
    cpu: 'Intel Core i5',
  };
  state.routingConfig.selectionMode = 'manual';
  state.routingConfig.manualModelId = 'qwen4:latest';
  state.models.unshift({
    id: 'qwen4:latest',
    name: 'qwen4:latest',
    provider: 'ollama',
    providerId: 'ollama',
    family: 'qwen',
    sizeGb: 36,
    vramRequiredGb: 38,
    ramRequiredGb: 43,
    contextLength: 32768,
    strengths: ['reasoning'],
    installed: true,
    loaded: false,
    quantization: 'Q4_K_M',
  });

  let fetchCalled = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('Should not call Ollama HTTP when pre-flight blocks oversized model');
  }) as typeof fetch;

  try {
    const blocked = await generateJarvisReply({
      state,
      prompt: 'Olá Jarvis',
      agent: state.agents[0],
      useProvider: 'ollama',
      modelId: 'qwen4:latest',
      allowCloudFallback: false,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, 'insufficient_memory');
    assert.equal(blocked.retryable, false);
    assert.equal(fetchCalled, false, 'Pre-flight must prevent doomed CUDA/offload launch');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Phase 0: SafeRichText renders Markdown links with parens and bare URLs safely while rejecting unsafe schemes', () => {
  const html = renderToStaticMarkup(
    React.createElement(SafeRichText, {
      text: 'Veja [IPMA](https://www.ipma.pt/pt/otempo/prev.localidade.hora/#Braga) e [Wiki](https://en.wikipedia.org/wiki/Braga_(city)) ou https://open-meteo.com/en/docs. Ignorar [bad](javascript:alert(1)).',
    })
  );
  assert.match(html, /href="https:\/\/www\.ipma\.pt\/pt\/otempo\/prev\.localidade\.hora\/#Braga"/);
  assert.match(html, /href="https:\/\/en\.wikipedia\.org\/wiki\/Braga_\(city\)"/);
  assert.match(html, /href="https:\/\/open-meteo\.com\/en\/docs"/);
  assert.equal(html.includes('href="javascript:'), false);
});

test('Phase 1.1: pre-flight blocks 92%-100% RAM exceeds_ram models, blocks zero-sizeGb models with large ramRequiredGb, and hydrates real /api/tags size without inventing metadata', async () => {
  const hw = {
    os: 'Windows 11',
    gpu: 'NVIDIA GeForce RTX 3060',
    vramGb: 12,
    ramGb: 31.8,
    cpu: 'Intel Core i5',
  };

  // Case 1: 92%-100% RAM gap (25.5 GB weights -> ~30.4 GB est. RAM vs 31.8 GB total RAM; > 92% threshold)
  const stateBoundary = createInitialState();
  stateBoundary.routingConfig.hardwareProfile = hw;
  stateBoundary.routingConfig.selectionMode = 'manual';
  stateBoundary.routingConfig.manualModelId = 'near-limit:latest';
  stateBoundary.models.unshift({
    id: 'near-limit:latest',
    name: 'near-limit:latest',
    provider: 'ollama',
    providerId: 'ollama',
    family: 'qwen',
    sizeGb: 25.5,
    vramRequiredGb: 27,
    ramRequiredGb: 30.4,
    contextLength: 8192,
    strengths: ['reasoning'],
    installed: true,
    loaded: false,
    quantization: 'Q4_K_M',
  });

  // Case 2: sizeGb === 0 but ramRequiredGb === 43 (sizeGb > 0 bypass previously skipped guard)
  const stateZeroSize = createInitialState();
  stateZeroSize.routingConfig.hardwareProfile = hw;
  stateZeroSize.routingConfig.selectionMode = 'manual';
  stateZeroSize.routingConfig.manualModelId = 'zero-size-big-ram:latest';
  stateZeroSize.models.unshift({
    id: 'zero-size-big-ram:latest',
    name: 'zero-size-big-ram:latest',
    provider: 'ollama',
    providerId: 'ollama',
    family: 'qwen',
    sizeGb: 0,
    vramRequiredGb: 0,
    ramRequiredGb: 43,
    contextLength: 8192,
    strengths: ['reasoning'],
    installed: true,
    loaded: false,
    quantization: 'Q4_K_M',
  });

  const origFetch = globalThis.fetch;
  let chatCalled = false;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const s = String(url);
    if (s.endsWith('/api/chat')) {
      chatCalled = true;
    }
    throw new Error(`Unexpected fetch to ${s}`);
  }) as typeof fetch;

  try {
    const blockedBoundary = await generateJarvisReply({
      state: stateBoundary,
      prompt: 'Olá',
      agent: stateBoundary.agents[0],
      useProvider: 'ollama',
      modelId: 'near-limit',
      allowCloudFallback: false,
    });
    assert.equal(blockedBoundary.ok, false);
    assert.equal(blockedBoundary.errorCode, 'insufficient_memory');
    assert.equal(chatCalled, false);

    const blockedZero = await generateJarvisReply({
      state: stateZeroSize,
      prompt: 'Olá',
      agent: stateZeroSize.agents[0],
      useProvider: 'ollama',
      modelId: 'zero-size-big-ram:latest',
      allowCloudFallback: false,
    });
    assert.equal(blockedZero.ok, false);
    assert.equal(blockedZero.errorCode, 'insufficient_memory');
    assert.equal(chatCalled, false);

    // Case 3: Model with zero local metadata hydrates real size from /api/tags and blocks before /api/chat
    const stateHydrate = createInitialState();
    stateHydrate.routingConfig.hardwareProfile = hw;
    stateHydrate.routingConfig.selectionMode = 'manual';
    stateHydrate.routingConfig.manualModelId = 'unprobed-giant:latest';
    stateHydrate.models.unshift({
      id: 'unprobed-giant:latest',
      name: 'unprobed-giant:latest',
      provider: 'ollama',
      providerId: 'ollama',
      family: 'qwen',
      sizeGb: 0,
      vramRequiredGb: 0,
      ramRequiredGb: 0,
      contextLength: 8192,
      strengths: ['reasoning'],
      installed: true,
      loaded: false,
      quantization: 'Q4_K_M',
    });

    globalThis.fetch = (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [{ name: 'unprobed-giant:latest', size: 36 * 1024 ** 3 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s.endsWith('/api/chat')) {
        chatCalled = true;
      }
      throw new Error(`Unexpected fetch to ${s}`);
    }) as typeof fetch;

    const blockedHydrated = await generateJarvisReply({
      state: stateHydrate,
      prompt: 'Olá',
      agent: stateHydrate.agents[0],
      useProvider: 'ollama',
      modelId: 'unprobed-giant',
      allowCloudFallback: false,
    });
    assert.equal(blockedHydrated.ok, false);
    assert.equal(blockedHydrated.errorCode, 'insufficient_memory');
    assert.equal(chatCalled, false);

    // Case 4: Unknown size (size: 0 in /api/tags) does NOT invent size and proceeds to Ollama chat
    globalThis.fetch = (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [{ name: 'unprobed-giant:latest', size: 0 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s.endsWith('/api/chat')) {
        chatCalled = true;
        return new Response(
          `${JSON.stringify({ message: { content: 'OK sem tamanho inventado' }, done: true })}\n`,
          { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } }
        );
      }
      throw new Error(`Unexpected fetch to ${s}`);
    }) as typeof fetch;

    const allowedUnknown = await generateJarvisReply({
      state: stateHydrate,
      prompt: 'Olá',
      agent: stateHydrate.agents[0],
      useProvider: 'ollama',
      modelId: 'unprobed-giant:latest',
      allowCloudFallback: false,
    });
    assert.equal(allowedUnknown.ok, true);
    assert.equal(chatCalled, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});


