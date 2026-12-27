import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CURATED_OLLAMA_CATALOG,
  assessCatalogForHardware,
  validateOllamaModelTag,
} from '../src/shared/localModelCatalog';
import { createInitialState } from '../src/shared/seed';
import { OllamaModelManager } from './ollama-models';

test('validateOllamaModelTag accepts valid registry tags and rejects unsafe/malformed inputs', () => {
  assert.deepEqual(validateOllamaModelTag('qwen2.5:3b'), { ok: true, modelId: 'qwen2.5:3b' });
  assert.deepEqual(validateOllamaModelTag('hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M'), {
    ok: true,
    modelId: 'hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M',
  });
  assert.equal(validateOllamaModelTag('').ok, false);
  assert.equal(validateOllamaModelTag('qwen2.5:3b && rm -rf /').ok, false);
  assert.equal(validateOllamaModelTag('http://evil.example/model').ok, false);
  assert.equal(validateOllamaModelTag('../escape:latest').ok, false);
});

test('assessCatalogForHardware reflects installed status, RTX 3060 12GB VRAM / 32GB RAM fit, and merges custom installed models', () => {
  const state = createInitialState();
  state.models = state.models.map((m) =>
    m.id === 'qwen2.5:1.5b' ? { ...m, installed: true, runtimeLoaded: true, runtimeVramGb: 1.5 } : m
  );
  state.models.push({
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

  const assessed = assessCatalogForHardware(
    CURATED_OLLAMA_CATALOG,
    state.models,
    {
      vramGb: 12,
      ramGb: 31.8,
      vramMeasured: true,
      vramFreeGb: 10.8,
      availableRamGb: 22.0,
    },
    8192
  );

  const compact = assessed.find((m) => m.id === 'qwen2.5:1.5b');
  assert.equal(compact?.installed, true);
  assert.equal(compact?.runtimeLoaded, true);
  assert.equal(compact?.executionTier, 'vram');

  const gemma27 = assessed.find((m) => m.id === 'gemma2:27b-q4_K_M');
  assert.equal(gemma27?.executionTier, 'offload');

  const customGiant = assessed.find((m) => m.id === 'qwen4:latest');
  assert.equal(customGiant?.installed, true);
  assert.equal(customGiant?.inCuratedCatalog, false);
  assert.equal(customGiant?.executionTier, 'exceeds_ram');
});

test('OllamaModelManager never pulls without explicit action, tracks streaming NDJSON pull progress, and refreshes state', async () => {
  let fetchCalls = 0;
  let syncCalls = 0;
  const encoder = new TextEncoder();

  const manager = new OllamaModelManager({
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      fetchCalls += 1;
      assert.equal(String(url), 'http://127.0.0.1:11434/api/pull');
      assert.equal(init?.method, 'POST');
      const body = JSON.parse(String(init?.body || '{}')) as { model?: string; stream?: boolean };
      assert.equal(body.model, 'qwen2.5:1.5b');
      assert.equal(body.stream, true);

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`${JSON.stringify({ status: 'pulling manifest' })}\n`));
          controller.enqueue(
            encoder.encode(
              `${JSON.stringify({
                status: 'downloading',
                digest: 'sha256:abcdef123456',
                total: 1000,
                completed: 500,
              })}\n`
            )
          );
          controller.enqueue(encoder.encode(`${JSON.stringify({ status: 'verifying sha256 digest' })}\n`));
          controller.enqueue(encoder.encode(`${JSON.stringify({ status: 'success' })}\n`));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson' },
      });
    }) as typeof fetch,
    onSyncNeeded: () => {
      syncCalls += 1;
    },
  });

  // Constructor must trigger 0 network calls
  assert.equal(fetchCalls, 0);
  assert.deepEqual(manager.listJobs(), []);

  const started = manager.startPull('qwen2.5:1.5b', 'http://127.0.0.1:11434');
  assert.equal(started.ok, true);
  if (started.ok) {
    const done = await started.donePromise;
    assert.equal(done.status, 'completed');
    assert.equal(done.progressPct, 100);
    assert.equal(done.completedBytes, 500);
    assert.equal(done.totalBytes, 1000);
    assert.equal(syncCalls, 1);
  }
});

test('OllamaModelManager cancels active pulls cleanly and handles pull stream errors & model deletion', async () => {
  const encoder = new TextEncoder();
  let mode: 'hang' | 'error' | 'delete_ok' | 'delete_missing' = 'hang';
  let syncCalls = 0;

  const manager = new OllamaModelManager({
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      if (mode === 'hang') {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(`${JSON.stringify({ status: 'downloading', total: 1000, completed: 100 })}\n`));
              init?.signal?.addEventListener('abort', () => {
                try {
                  controller.error(new DOMException('Aborted', 'AbortError'));
                } catch {
                  // ignore
                }
              });
            },
          }),
          { status: 200 }
        );
      }
      if (mode === 'error') {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(`${JSON.stringify({ error: 'cudaMalloc failed: out of memory' })}\n`)
              );
              controller.close();
            },
          }),
          { status: 200 }
        );
      }
      if (mode === 'delete_missing') {
        return new Response(JSON.stringify({ error: "model 'ghost:1b' not found" }), { status: 404 });
      }
      return new Response('', { status: 200 });
    }) as typeof fetch,
    onSyncNeeded: () => {
      syncCalls += 1;
    },
  });

  // 1. Cancel active pull
  const pullRes = manager.startPull('llama3.2:3b', 'http://127.0.0.1:11434');
  assert.equal(pullRes.ok, true);
  if (pullRes.ok) {
    await new Promise((r) => setTimeout(r, 20));
    const cancelRes = manager.cancelPull('llama3.2:3b');
    assert.equal(cancelRes.ok, true);
    assert.equal(cancelRes.cancelled, true);
    const done = await pullRes.donePromise;
    assert.equal(done.status, 'cancelled');
  }

  // 2. Pull stream error classification
  mode = 'error';
  const errPull = manager.startPull('qwen3:8b', 'http://127.0.0.1:11434');
  assert.equal(errPull.ok, true);
  if (errPull.ok) {
    const done = await errPull.donePromise;
    assert.equal(done.status, 'failed');
    assert.match(done.error || '', /Memória insuficiente/i);
  }

  // 3. Delete model missing vs success
  mode = 'delete_missing';
  const delMiss = await manager.deleteModel('ghost:1b', 'http://127.0.0.1:11434');
  assert.equal(delMiss.ok, false);
  if (!delMiss.ok) assert.equal(delMiss.statusCode, 404);

  mode = 'delete_ok';
  const delOk = await manager.deleteModel('llama3.2:3b', 'http://127.0.0.1:11434');
  assert.equal(delOk.ok, true);
  assert.equal(syncCalls, 1);
});

test('Phase 1.1: OllamaModelManager normalizes :latest tags, shares live duplicate pull promise, classifies network errors, prunes terminal jobs, and cleans up on shutdown', async () => {
  const encoder = new TextEncoder();
  let pullFetchCount = 0;
  let releaseStream!: () => void;

  const manager = new OllamaModelManager({
    maxJobHistory: 2,
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const s = String(url);
      if (s.endsWith('/api/pull')) {
        pullFetchCount += 1;
        const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
        assert.equal(body.model, 'llama3.2:latest');
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(`${JSON.stringify({ status: 'downloading', total: 100, completed: 50 })}\n`)
              );
              releaseStream = () => {
                controller.enqueue(encoder.encode(`${JSON.stringify({ status: 'success' })}\n`));
                controller.close();
              };
              init?.signal?.addEventListener('abort', () => {
                try {
                  controller.error(new DOMException('Aborted', 'AbortError'));
                } catch {
                  // ignore
                }
              });
            },
          }),
          { status: 200 }
        );
      }
      throw new TypeError('fetch failed');
    }) as typeof fetch,
  });

  // 1. Concurrent pull for 'llama3.2' vs 'llama3.2:latest' triggers only 1 fetch and shares live donePromise
  const first = manager.startPull('llama3.2', 'http://127.0.0.1:11434');
  assert.equal(first.ok, true);
  assert.equal(first.ok && first.job.modelId, 'llama3.2:latest');

  await new Promise((r) => setTimeout(r, 15));
  const duplicate = manager.startPull('llama3.2:latest', 'http://127.0.0.1:11434');
  assert.equal(duplicate.ok, true);
  if (first.ok && duplicate.ok) {
    assert.equal(duplicate.alreadyRunning, true);
    assert.equal(pullFetchCount, 1);
    assert.strictEqual(duplicate.donePromise, first.donePromise);
    releaseStream();
    const [r1, r2] = await Promise.all([first.donePromise, duplicate.donePromise]);
    assert.equal(r1.status, 'completed');
    assert.equal(r2.status, 'completed');
  }

  // 2. Network error ('fetch failed') classifies cleanly
  const offlineManager = new OllamaModelManager({
    fetchImpl: (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch,
  });
  const offlinePull = offlineManager.startPull('qwen2.5:3b', 'http://127.0.0.1:11434');
  assert.equal(offlinePull.ok, true);
  if (offlinePull.ok) {
    const failedJob = await offlinePull.donePromise;
    assert.equal(failedJob.status, 'failed');
    assert.match(failedJob.error || '', /unreachable/i);
    assert.doesNotMatch(failedJob.error || '', /^fetch failed$/i);
  }

  // 3. shutdown() aborts active pulls and clears activeControllers
  const activeManager = new OllamaModelManager({
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`${JSON.stringify({ status: 'downloading', total: 100, completed: 10 })}\n`));
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.error(new DOMException('Aborted', 'AbortError'));
              } catch {
                // ignore
              }
            });
          },
        }),
        { status: 200 }
      );
    }) as typeof fetch,
  });
  const slowPull = activeManager.startPull('mistral', 'http://127.0.0.1:11434');
  assert.equal(slowPull.ok, true);
  assert.ok(activeManager.getActivePull('mistral:latest'));
  const abortedCount = await activeManager.shutdown();
  assert.equal(abortedCount, 1);
  assert.equal(activeManager.getActivePull('mistral:latest'), null);
  if (slowPull.ok) {
    const done = await slowPull.donePromise;
    assert.equal(done.status, 'cancelled');
  }

  // 4. Terminal job pruning retains active pulls while capping history
  let holdResolve!: () => void;
  const pruneManager = new OllamaModelManager({
    maxJobHistory: 2,
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
      if (body.model?.startsWith('active')) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(`${JSON.stringify({ status: 'downloading', total: 100, completed: 10 })}\n`));
              holdResolve = () => {
                controller.enqueue(encoder.encode(`${JSON.stringify({ status: 'success' })}\n`));
                controller.close();
              };
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`${JSON.stringify({ status: 'success' })}\n`));
            controller.close();
          },
        }),
        { status: 200 }
      );
    }) as typeof fetch,
  });

  const activeJob = pruneManager.startPull('active-keep:latest', 'http://127.0.0.1:11434');
  const t1 = pruneManager.startPull('done-one:latest', 'http://127.0.0.1:11434');
  if (t1.ok) await t1.donePromise;
  await new Promise((r) => setTimeout(r, 5));
  const t2 = pruneManager.startPull('done-two:latest', 'http://127.0.0.1:11434');
  if (t2.ok) await t2.donePromise;
  await new Promise((r) => setTimeout(r, 5));
  const t3 = pruneManager.startPull('done-three:latest', 'http://127.0.0.1:11434');
  if (t3.ok) await t3.donePromise;

  assert.ok(pruneManager.getActivePull('active-keep:latest'), 'Active pull must never be pruned');
  assert.ok(pruneManager.getJob('active-keep:latest'), 'Active job must remain in jobs map');
  holdResolve();
  if (activeJob.ok) await activeJob.donePromise;

  // 5. deleteModel preserves syncWarning when onSyncNeeded throws
  const warnManager = new OllamaModelManager({
    fetchImpl: (async () => new Response('', { status: 200 })) as typeof fetch,
    onSyncNeeded: () => {
      throw new Error('Transient sync error');
    },
  });
  const delWarn = await warnManager.deleteModel('qwen2.5:1.5b', 'http://127.0.0.1:11434');
  assert.equal(delWarn.ok, true);
  if (delWarn.ok) {
    assert.match(delWarn.syncWarning || '', /Transient sync error/);
  }
});

