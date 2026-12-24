import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { NvidiaProviderAdapter } from './nvidia';
import { OpenRouterProviderAdapter } from './openrouter';
import { readOpenAiCompatibleChatResponse } from './types';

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

function makeStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

// =============================================================================
// 1. Shared Response Parser Regression Tests
// =============================================================================

test('readOpenAiCompatibleChatResponse parses complete JSON without trailing newline', async () => {
  const payload = JSON.stringify({
    id: 'chatcmpl-1',
    model: 'meta/llama-3.3-70b-instruct',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: 'Hello from non-streaming JSON.' },
        finish_reason: 'stop',
      },
    ],
  });
  const res = await readOpenAiCompatibleChatResponse({
    body: makeStream([payload]),
    isStream: false,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'Hello from non-streaming JSON.');
    assert.equal(res.model, 'meta/llama-3.3-70b-instruct');
    assert.equal(res.finishReason, 'stop');
  }
});

test('readOpenAiCompatibleChatResponse parses complete JSON with trailing newline', async () => {
  const payload =
    JSON.stringify({
      id: 'chatcmpl-2',
      model: 'meta/llama-3.3-70b-instruct',
      choices: [
        {
          message: { role: 'assistant', content: 'Reply with newline.' },
          finish_reason: 'stop',
        },
      ],
    }) + '\n';
  const res = await readOpenAiCompatibleChatResponse({
    body: makeStream([payload]),
    isStream: false,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'Reply with newline.');
  }
});

test('readOpenAiCompatibleChatResponse parses JSON response split across multiple chunks', async () => {
  const payload = JSON.stringify({
    id: 'chatcmpl-3',
    model: 'qwen/qwen2.5-72b-instruct',
    choices: [
      {
        message: { role: 'assistant', content: 'Chunked JSON works.' },
        finish_reason: 'stop',
      },
    ],
  });
  const mid1 = Math.floor(payload.length / 3);
  const mid2 = Math.floor((payload.length * 2) / 3);
  const res = await readOpenAiCompatibleChatResponse({
    body: makeStream([payload.slice(0, mid1), payload.slice(mid1, mid2), payload.slice(mid2)]),
    isStream: false,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'Chunked JSON works.');
    assert.equal(res.model, 'qwen/qwen2.5-72b-instruct');
  }
});

test('readOpenAiCompatibleChatResponse parses SSE streaming response and emits tokens', async () => {
  const tokens: string[] = [];
  const res = await readOpenAiCompatibleChatResponse({
    body: makeStream([
      'data: {"model":"meta/llama-3.3-70b-instruct","choices":[{"delta":{"role":"assistant","content":"Hello "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"stream."},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ]),
    isStream: true,
    onToken: (t) => tokens.push(t),
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'Hello stream.');
    assert.equal(tokens.join(''), 'Hello stream.');
    assert.equal(res.finishReason, 'stop');
  }
});

test('readOpenAiCompatibleChatResponse flushes SSE response with final incomplete buffer (no trailing newline)', async () => {
  const tokens: string[] = [];
  const res = await readOpenAiCompatibleChatResponse({
    body: makeStream([
      'data: {"choices":[{"delta":{"content":"First "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"final token."},"finish_reason":"stop"}]}',
    ]),
    isStream: true,
    onToken: (t) => tokens.push(t),
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.text, 'First final token.');
    assert.equal(tokens.join(''), 'First final token.');
    assert.equal(res.finishReason, 'stop');
  }
});

test('readOpenAiCompatibleChatResponse rejects empty body, empty content, malformed JSON, reasoning-only, and tool-call-only responses', async () => {
  const emptyBody = await readOpenAiCompatibleChatResponse({
    body: makeStream(['']),
    isStream: false,
  });
  assert.equal(emptyBody.ok, false);
  if (!emptyBody.ok) {
    assert.equal(emptyBody.errorCode, 'empty_response');
  }

  const malformed = await readOpenAiCompatibleChatResponse({
    body: makeStream(['{not valid json']),
    isStream: false,
  });
  assert.equal(malformed.ok, false);

  const emptyAssistant = await readOpenAiCompatibleChatResponse({
    body: makeStream([
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }],
      }),
    ]),
    isStream: false,
  });
  assert.equal(emptyAssistant.ok, false);
  if (!emptyAssistant.ok) {
    assert.equal(emptyAssistant.errorCode, 'empty_response');
  }

  const reasoningOnly = await readOpenAiCompatibleChatResponse({
    body: makeStream([
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              reasoning_content: 'Internal chain of thought must NOT leak as reply.',
            },
            finish_reason: 'length',
          },
        ],
      }),
    ]),
    isStream: false,
  });
  assert.equal(reasoningOnly.ok, false);
  if (!reasoningOnly.ok) {
    assert.equal(reasoningOnly.errorCode, 'empty_response');
    assert.equal(reasoningOnly.error.includes('Internal chain of thought'), false);
  }

  const reasoningWithAnswer = await readOpenAiCompatibleChatResponse({
    body: makeStream([
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'Final visible answer.',
              reasoning_content: 'Secret internal thinking.',
            },
            finish_reason: 'stop',
          },
        ],
      }),
    ]),
    isStream: false,
  });
  assert.equal(reasoningWithAnswer.ok, true);
  if (reasoningWithAnswer.ok) {
    assert.equal(reasoningWithAnswer.text, 'Final visible answer.');
  }

  const toolCallOnly = await readOpenAiCompatibleChatResponse({
    body: makeStream([
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search', arguments: '{}' } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
      }),
    ]),
    isStream: false,
  });
  assert.equal(toolCallOnly.ok, false);
  if (!toolCallOnly.ok) {
    assert.equal(toolCallOnly.errorCode, 'empty_response');
  }
});

// =============================================================================
// 2. End-to-End NVIDIA & OpenRouter Non-Streaming + Error Classification
// =============================================================================

test('NVIDIA & OpenRouter return non-streaming JSON replies without trailing newline', async () => {
  const srv = await withMockHttpServer((req, res) => {
    if (req.url === '/chat/completions' || req.url === '/api/v1/chat/completions') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          model: req.url.includes('api/v1') ? 'openai/gpt-4o-mini' : 'meta/llama-3.3-70b-instruct',
          choices: [
            {
              message: { role: 'assistant', content: 'Non-streaming OK.' },
              finish_reason: 'stop',
            },
          ],
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  try {
    const nvidia = new NvidiaProviderAdapter({
      getBaseUrl: () => srv.url,
      getApiKey: () => 'nvapi-mock-test-key',
    });
    const nvRes = await nvidia.complete({
      modelId: 'nvidia:meta/llama-3.3-70b-instruct',
      userPrompt: 'Ping',
      stream: false,
    });
    assert.equal(nvRes.ok, true);
    if (nvRes.ok) {
      assert.equal(nvRes.text, 'Non-streaming OK.');
      assert.equal(nvRes.actualModelId, 'meta/llama-3.3-70b-instruct');
    }

    const openrouter = new OpenRouterProviderAdapter({
      baseUrl: `${srv.url}/api/v1`,
      getApiKey: () => 'sk-or-mock-test-key',
    });
    const orRes = await openrouter.complete({
      modelId: 'openrouter:openai/gpt-4o-mini',
      userPrompt: 'Ping',
      stream: false,
    });
    assert.equal(orRes.ok, true);
    if (orRes.ok) {
      assert.equal(orRes.text, 'Non-streaming OK.');
      assert.equal(orRes.actualModelId, 'openai/gpt-4o-mini');
    }
  } finally {
    await srv.close();
  }
});

test('HTTP error classification distinguishes missing_key, auth_failed, billing_required (402), rate_limit (429), model_not_found (404), invalid_request (400), timeout, and aborted', async () => {
  const srv = await withMockHttpServer((req, res, body) => {
    const parsed = body ? (JSON.parse(body) as { model?: string; messages?: Array<{ content: string }> }) : {};
    const prompt = parsed.messages?.at(-1)?.content || '';

    if (prompt === 'hang') {
      return; // Intentionally hang to trigger timeout or abort
    }
    if (prompt === '401') {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
      return;
    }
    if (prompt === '402') {
      res.statusCode = 402;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: { message: 'Insufficient credits' } }));
      return;
    }
    if (prompt === '429') {
      res.statusCode = 429;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
      return;
    }
    if (prompt === '404') {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: { message: 'Model not found' } }));
      return;
    }
    if (prompt === '400') {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: { message: 'Unsupported parameter: top_k' } }));
      return;
    }
    res.statusCode = 503;
    res.end(JSON.stringify({ error: { message: 'Service temporarily unavailable' } }));
  });

  const hadNvEnv = Object.prototype.hasOwnProperty.call(process.env, 'NVIDIA_API_KEY');
  const origNvEnv = process.env.NVIDIA_API_KEY;
  delete process.env.NVIDIA_API_KEY;

  try {
    const missing = new NvidiaProviderAdapter({
      getBaseUrl: () => srv.url,
      getApiKey: () => null,
    });
    const missingRes = await missing.complete({ modelId: 'nvidia:meta/llama-3.3-70b-instruct', userPrompt: 'hi' });
    assert.equal(missingRes.ok, false);
    if (!missingRes.ok) {
      assert.equal(missingRes.errorCode, 'missing_key');
      assert.equal(missingRes.retryable, false);
    }

    const nvidia = new NvidiaProviderAdapter({
      getBaseUrl: () => srv.url,
      getApiKey: () => 'nvapi-mock-test-key',
    });

    const authErr = await nvidia.complete({ modelId: 'nvidia:meta/llama-3.3-70b-instruct', userPrompt: '401' });
    assert.equal(authErr.ok, false);
    if (!authErr.ok) {
      assert.equal(authErr.errorCode, 'auth_failed');
      assert.equal(authErr.retryable, false);
    }

    const billingErr = await nvidia.complete({ modelId: 'nvidia:meta/llama-3.3-70b-instruct', userPrompt: '402' });
    assert.equal(billingErr.ok, false);
    if (!billingErr.ok) {
      assert.equal(billingErr.errorCode, 'billing_required');
      assert.equal(billingErr.retryable, false);
    }

    const rateErr = await nvidia.complete({ modelId: 'nvidia:meta/llama-3.3-70b-instruct', userPrompt: '429' });
    assert.equal(rateErr.ok, false);
    if (!rateErr.ok) {
      assert.equal(rateErr.errorCode, 'rate_limit');
      assert.equal(rateErr.retryable, true);
    }

    const notFoundErr = await nvidia.complete({ modelId: 'nvidia:bad/model', userPrompt: '404' });
    assert.equal(notFoundErr.ok, false);
    if (!notFoundErr.ok) {
      assert.equal(notFoundErr.errorCode, 'model_not_found');
      assert.equal(notFoundErr.retryable, false);
    }

    const badReqErr = await nvidia.complete({ modelId: 'nvidia:meta/llama-3.3-70b-instruct', userPrompt: '400' });
    assert.equal(badReqErr.ok, false);
    if (!badReqErr.ok) {
      assert.equal(badReqErr.errorCode, 'invalid_request');
      assert.equal(badReqErr.retryable, false);
    }

    const timeoutErr = await nvidia.complete({
      modelId: 'nvidia:meta/llama-3.3-70b-instruct',
      userPrompt: 'hang',
      timeoutMs: 60,
    });
    assert.equal(timeoutErr.ok, false);
    if (!timeoutErr.ok) {
      assert.equal(timeoutErr.errorCode, 'timeout');
      assert.equal(timeoutErr.retryable, true);
    }

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    const abortErr = await nvidia.complete({
      modelId: 'nvidia:meta/llama-3.3-70b-instruct',
      userPrompt: 'hang',
      timeoutMs: 5000,
      signal: ac.signal,
    });
    assert.equal(abortErr.ok, false);
    if (!abortErr.ok) {
      assert.equal(abortErr.errorCode, 'aborted');
      assert.equal(abortErr.retryable, false);
    }
  } finally {
    if (hadNvEnv) process.env.NVIDIA_API_KEY = origNvEnv;
    await srv.close();
  }
});

// =============================================================================
// 3. NVIDIA Model Discovery Filtering & Provider Readiness
// =============================================================================

test('NvidiaProviderAdapter filters non-chat models conservatively using API metadata and fallback heuristics while preserving exact IDs', async () => {
  const srv = await withMockHttpServer((req, res) => {
    if (req.url === '/models') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          data: [
            { id: 'meta/llama-3.3-70b-instruct', supported_endpoints: ['/v1/chat/completions', '/v1/completions'] },
            { id: 'deepseek-ai/deepseek-r1', supported_endpoints: ['/v1/chat/completions'] },
            { id: 'nvidia/nv-embedqa-e5-v5', supported_endpoints: ['/v1/embeddings'] },
            { id: 'nvidia/nv-rerankqa-mistral-4b-v3', supported_endpoints: ['/v1/rerank'] },
            { id: 'black-forest-labs/flux.1-dev', supported_endpoints: ['/v1/images/generations'] },
            { id: 'nvidia/llama-3.1-nemotron-70b-instruct' },
            { id: 'nvidia/nv-embed-v1' },
            { id: 'stabilityai/stable-diffusion-3-medium' },
            { id: 'qwen/qwq-32b' },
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
      getApiKey: () => 'nvapi-mock-test-key',
    });
    const res = await adapter.discoverModels();
    assert.equal(res.ok, true);
    const ids = res.models.map((m) => m.id);
    assert.ok(ids.includes('nvidia:meta/llama-3.3-70b-instruct'));
    assert.ok(ids.includes('nvidia:deepseek-ai/deepseek-r1'));
    assert.ok(ids.includes('nvidia:nvidia/llama-3.1-nemotron-70b-instruct'));
    assert.ok(ids.includes('nvidia:qwen/qwq-32b'));
    assert.equal(ids.includes('nvidia:nvidia/nv-embedqa-e5-v5'), false);
    assert.equal(ids.includes('nvidia:nvidia/nv-rerankqa-mistral-4b-v3'), false);
    assert.equal(ids.includes('nvidia:black-forest-labs/flux.1-dev'), false);
    assert.equal(ids.includes('nvidia:nvidia/nv-embed-v1'), false);
    assert.equal(ids.includes('nvidia:stabilityai/stable-diffusion-3-medium'), false);
  } finally {
    await srv.close();
  }
});

test('Provider readiness distinguishes unconfigured, configured_untested, ready, auth_failed, and temporarily_unavailable', async () => {
  let mode: 'ok' | '401' | '503' = 'ok';
  const srv = await withMockHttpServer((req, res) => {
    if (req.url === '/models') {
      if (mode === '401') {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: { message: 'Invalid key' } }));
        return;
      }
      if (mode === '503') {
        res.statusCode = 503;
        res.end(JSON.stringify({ error: { message: 'Overloaded' } }));
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'meta/llama-3.3-70b-instruct' }] }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  const hadNvEnv = Object.prototype.hasOwnProperty.call(process.env, 'NVIDIA_API_KEY');
  const origNvEnv = process.env.NVIDIA_API_KEY;
  delete process.env.NVIDIA_API_KEY;

  try {
    const unconfigured = new NvidiaProviderAdapter({ getBaseUrl: () => srv.url, getApiKey: () => null });
    assert.equal(unconfigured.getSummary().status, 'unconfigured');

    const adapter = new NvidiaProviderAdapter({ getBaseUrl: () => srv.url, getApiKey: () => 'nvapi-mock-test-key' });
    assert.equal(adapter.getSummary().status, 'configured_untested');
    assert.equal(adapter.getSummary().reachable, null);

    await adapter.testConnection();
    assert.equal(adapter.getSummary().status, 'ready');
    assert.equal(adapter.getSummary().reachable, true);

    mode = '401';
    await adapter.testConnection();
    assert.equal(adapter.getSummary().status, 'auth_failed');
    assert.equal(adapter.getSummary().reachable, false);

    mode = '503';
    await adapter.testConnection();
    assert.equal(adapter.getSummary().status, 'temporarily_unavailable');
    assert.equal(adapter.getSummary().reachable, false);
  } finally {
    if (hadNvEnv) process.env.NVIDIA_API_KEY = origNvEnv;
    await srv.close();
  }
});

test('readOpenAiCompatibleChatResponse handles array content parts and OpenRouter redacts leaked API keys in error details', async () => {
  const arrayContentRes = await readOpenAiCompatibleChatResponse({
    body: makeStream([
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: [
                { type: 'text', text: 'Part one ' },
                { type: 'text', text: 'part two.' },
              ],
            },
            finish_reason: 'stop',
          },
        ],
      }),
    ]),
    isStream: false,
  });
  assert.equal(arrayContentRes.ok, true);
  if (arrayContentRes.ok) {
    assert.equal(arrayContentRes.text, 'Part one part two.');
  }

  const srv = await withMockHttpServer((req, res) => {
    if (req.url === '/api/v1/chat/completions') {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: { message: 'Rejected Bearer sk-or-v1-secretvalue123456789 and nvapi-secretvalue123456789' },
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  try {
    const adapter = new OpenRouterProviderAdapter({
      baseUrl: `${srv.url}/api/v1`,
      getApiKey: () => 'sk-or-v1-secretvalue123456789',
    });
    const res = await adapter.complete({
      modelId: 'openrouter:openai/gpt-4o-mini',
      userPrompt: 'test redaction',
      stream: false,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.errorCode, 'auth_failed');
      assert.equal(res.error.includes('secretvalue123456789'), false);
      assert.match(res.error, /\[REDACTED/);
      assert.equal(adapter.getSummary().status, 'auth_failed');
    }
  } finally {
    await srv.close();
  }
});

test('OpenRouter distinguishes timeout from user cancellation and marks user cancellation non-retryable', async () => {
  const srv = await withMockHttpServer(() => {
    // Hang intentionally
  });

  try {
    const adapter = new OpenRouterProviderAdapter({
      baseUrl: `${srv.url}/api/v1`,
      getApiKey: () => 'sk-or-mock-key-12345',
    });

    const timeoutRes = await adapter.complete({
      modelId: 'openrouter:openai/gpt-4o-mini',
      userPrompt: 'slow',
      timeoutMs: 60,
    });
    assert.equal(timeoutRes.ok, false);
    if (!timeoutRes.ok) {
      assert.equal(timeoutRes.errorCode, 'timeout');
      assert.equal(timeoutRes.retryable, true);
    }

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    const abortRes = await adapter.complete({
      modelId: 'openrouter:openai/gpt-4o-mini',
      userPrompt: 'slow',
      timeoutMs: 5000,
      signal: ac.signal,
    });
    assert.equal(abortRes.ok, false);
    if (!abortRes.ok) {
      assert.equal(abortRes.errorCode, 'aborted');
      assert.equal(abortRes.retryable, false);
    }
  } finally {
    await srv.close();
  }
});

test('NvidiaProviderAdapter handles SSE stream with reasoning_content without leaking reasoning text and flushes final chunk', async () => {
  const srv = await withMockHttpServer((req, res) => {
    if (req.url === '/chat/completions') {
      res.setHeader('Content-Type', 'text/event-stream');
      res.write('data: {"choices":[{"delta":{"reasoning_content":"Thinking privately..."}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"Actual answer."},"finish_reason":"stop"}]}');
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  try {
    const adapter = new NvidiaProviderAdapter({
      getBaseUrl: () => srv.url,
      getApiKey: () => 'nvapi-mock-test-key',
    });
    const tokens: string[] = [];
    const res = await adapter.complete({
      modelId: 'nvidia:deepseek-ai/deepseek-r1',
      userPrompt: 'Explain briefly',
      stream: true,
      onToken: (t) => tokens.push(t),
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.text, 'Actual answer.');
      assert.equal(tokens.join(''), 'Actual answer.');
      assert.equal(res.text.includes('Thinking privately'), false);
    }
  } finally {
    await srv.close();
  }
});

