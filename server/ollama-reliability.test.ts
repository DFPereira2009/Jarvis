import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createInitialState } from '../src/shared/seed';
import { ChatView, formatElapsedSeconds } from '../src/components/ChatView';
import {
  DEFAULT_OLLAMA_DIAGNOSTICS_TIMEOUT_MS,
  DEFAULT_OLLAMA_INITIAL_TIMEOUT_MS,
  DEFAULT_OLLAMA_STALL_TIMEOUT_MS,
  DEFAULT_OLLAMA_THINK_MODE,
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
