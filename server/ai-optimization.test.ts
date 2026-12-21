import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  estimateModelMemoryRequirement,
  selectModelRoute,
} from '../src/shared/core';
import { createInitialState } from '../src/shared/seed';
import type { ModelInfo, OllamaProbeResult } from '../src/shared/types';
import {
  generateOllamaCompletion,
  probeOllamaServer,
  runModelDiagnostics,
  syncOllamaModelsIntoState,
  unloadOllamaModel,
} from './ai';
import {
  applyPerformanceProfile,
  buildOptimizerReport,
  rollbackOptimization,
  runOptimizerAction,
} from './optimizer';
import { validateRoutingConfigPatch } from './security/validation';
import { LocalStore } from './store';
import { detectGpuInfo } from './system/hardware-detection';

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

function makeModel(overrides: Partial<ModelInfo> & Pick<ModelInfo, 'id' | 'name' | 'provider'>): ModelInfo {
  return {
    family: 'Test',
    sizeGb: 2.0,
    vramRequiredGb: 2.5,
    ramRequiredGb: 4.0,
    contextLength: 8192,
    strengths: ['general'],
    installed: true,
    loaded: false,
    quantization: 'Q4_K_M',
    ...overrides,
  };
}

test('probeOllamaServer discovers /api/tags details and /api/ps running models dynamically', async () => {
  const srv = await withMockHttpServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/tags') {
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'my-custom:7b-q4',
              size: 4.2 * 1024 ** 3,
              details: {
                family: 'qwen2',
                parameter_size: '7B',
                quantization_level: 'Q4_K_M',
              },
            },
            {
              name: 'tiny-coder:1.5b',
              size: 1.1 * 1024 ** 3,
              details: {
                family: 'qwen2',
                parameter_size: '1.5B',
                quantization_level: 'Q4_0',
              },
            },
          ],
        })
      );
      return;
    }
    if (req.url === '/api/ps') {
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'my-custom:7b-q4',
              size: 4.8 * 1024 ** 3,
              size_vram: 4.5 * 1024 ** 3,
              expires_at: '2026-12-21T05:00:00Z',
            },
          ],
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  try {
    const probe = await probeOllamaServer(srv.url);
    assert.equal(probe.reachable, true);
    assert.equal(probe.psAvailable, true);
    assert.deepEqual(probe.models, ['my-custom:7b-q4', 'tiny-coder:1.5b']);
    assert.equal(probe.detailedModels?.[0]?.parameterSize, '7B');
    assert.equal(probe.runningModels?.[0]?.id, 'my-custom:7b-q4');
    assert.equal(probe.runningModels?.[0]?.sizeVramGb, 4.5);

    const state = createInitialState();
    state.models.push(makeModel({ id: 'removed-model:3b', name: 'Old Model', provider: 'ollama', installed: true }));
    state.routingConfig.selectionMode = 'manual';
    state.routingConfig.manualModelId = 'removed-model:3b';

    syncOllamaModelsIntoState(state, probe, {
      vramGb: 8,
      ramGb: 16,
      vramMeasured: true,
      vramFreeGb: 7.2,
      availableRamGb: 10,
    });

    const added = state.models.find((m) => m.id === 'my-custom:7b-q4');
    assert.ok(added, 'newly discovered Ollama model should be added dynamically');
    assert.equal(added.installed, true);
    assert.equal(added.runtimeLoaded, true);
    assert.equal(added.runtimeVramGb, 4.5);
    assert.equal(added.source, 'discovered');

    const removed = state.models.find((m) => m.id === 'removed-model:3b');
    assert.equal(removed?.installed, false);
    assert.equal(removed?.availabilityStatus, 'missing');
    // Manual selection must NEVER be silently wiped/replaced when model disappears
    assert.equal(state.routingConfig.manualModelId, 'removed-model:3b');
  } finally {
    await srv.close();
  }
});

test('selectModelRoute honors manual mode strictly and never silently replaces unavailable models', () => {
  const state = createInitialState();
  const models: ModelInfo[] = [
    makeModel({ id: 'llama3.2:3b', name: 'Llama 3.2 3B', provider: 'ollama', installed: true }),
    makeModel({ id: 'missing:7b', name: 'Missing 7B', provider: 'ollama', installed: false, availabilityStatus: 'missing' }),
    makeModel({ id: 'gemini-helium', name: 'Gemini Cloud', provider: 'cloud', installed: true, sizeGb: 0, vramRequiredGb: 0, ramRequiredGb: 0 }),
  ];

  // Missing manual model must block with not_installed instead of falling back to llama3.2:3b
  const missingRoute = selectModelRoute('Write a python script', models, {
    ...state.routingConfig,
    selectionMode: 'manual',
    manualModelId: 'missing:7b',
    cloudEnabled: true,
  });
  assert.equal(missingRoute.provider, 'blocked');
  assert.equal(missingRoute.errorCode, 'not_installed');
  assert.equal(missingRoute.fallbackApplied, false);

  // Unknown manual model ID must block with model_not_found
  const unknownRoute = selectModelRoute('Hello', models, {
    ...state.routingConfig,
    selectionMode: 'manual',
    manualModelId: 'ghost:99b',
    cloudEnabled: true,
  });
  assert.equal(unknownRoute.provider, 'blocked');
  assert.equal(unknownRoute.errorCode, 'model_not_found');

  // Offline Ollama must block manual local model with connection_failed
  const offlineRoute = selectModelRoute('Hello', models, {
    ...state.routingConfig,
    selectionMode: 'manual',
    manualModelId: 'llama3.2:3b',
    lastOllamaStatus: 'offline',
    cloudEnabled: true,
  });
  assert.equal(offlineRoute.provider, 'blocked');
  assert.equal(offlineRoute.errorCode, 'connection_failed');

  // Manual cloud model uses exact selected ID when cloud enabled, respects sensitive consent
  const cloudConsentRoute = selectModelRoute('Email joao@example.pt with password', models, {
    ...state.routingConfig,
    selectionMode: 'manual',
    manualModelId: 'gemini-helium',
    cloudEnabled: true,
    requireSensitiveConsent: true,
  });
  assert.equal(cloudConsentRoute.provider, 'blocked');
  assert.equal(cloudConsentRoute.requiresConsent, true);

  const cloudAllowedRoute = selectModelRoute('Summarize notes', models, {
    ...state.routingConfig,
    selectionMode: 'manual',
    manualModelId: 'gemini-helium',
    cloudEnabled: true,
    requireSensitiveConsent: true,
  });
  assert.equal(cloudAllowedRoute.provider, 'cloud');
  assert.equal(cloudAllowedRoute.modelId, 'gemini-helium');
  assert.equal(cloudAllowedRoute.selectionMode, 'manual');
});

test('validateRoutingConfigPatch validates selectionMode, manualModelId, keepAlive, and context window', () => {
  const valid = validateRoutingConfigPatch({
    selectionMode: 'manual',
    manualModelId: 'qwen2.5:3b',
    manualProvider: 'ollama',
    ollamaKeepAlive: '10m',
    defaultContextWindow: 8192,
  });
  assert.equal(valid.ok, true);

  const badMode = validateRoutingConfigPatch({ selectionMode: 'random' });
  assert.equal(badMode.ok, false);

  const badKeepAlive = validateRoutingConfigPatch({ ollamaKeepAlive: 'forever' });
  assert.equal(badKeepAlive.ok, false);

  const badCtx = validateRoutingConfigPatch({ defaultContextWindow: 64 });
  assert.equal(badCtx.ok, false);
});

test('generateOllamaCompletion handles success, missing model JSON error, empty response, timeout, and abort', async () => {
  let mode: 'ok' | 'missing' | 'empty' | 'slow' = 'ok';
  const srv = await withMockHttpServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/tags') {
      res.end(JSON.stringify({ models: [{ name: 'test-model:1b' }] }));
      return;
    }
    if (req.url === '/api/chat') {
      if (mode === 'missing') {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "model 'nonexistent:7b' not found, try pulling it first" }));
        return;
      }
      if (mode === 'empty') {
        res.end(JSON.stringify({ message: { content: '   ' } }));
        return;
      }
      if (mode === 'slow') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.end(JSON.stringify({ message: { content: 'Too late' } }));
          }
        }, 600);
        return;
      }
      res.end(JSON.stringify({ message: { content: 'OK' }, done_reason: 'stop', eval_count: 2 }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  try {
    mode = 'ok';
    const okRes = await generateOllamaCompletion(srv.url, 'test-model:1b', 'sys', 'hi', { skipProbe: true });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.text, 'OK');
      assert.ok(okRes.latencyMs >= 0);
    }

    mode = 'missing';
    const missRes = await generateOllamaCompletion(srv.url, 'nonexistent:7b', 'sys', 'hi', { skipProbe: true });
    assert.equal(missRes.ok, false);
    if (!missRes.ok) {
      assert.equal(missRes.errorCode, 'model_not_found');
      assert.equal(missRes.retryable, false);
    }

    mode = 'empty';
    const emptyRes = await generateOllamaCompletion(srv.url, 'test-model:1b', 'sys', 'hi', { skipProbe: true });
    assert.equal(emptyRes.ok, false);
    if (!emptyRes.ok) {
      assert.equal(emptyRes.errorCode, 'empty_response');
    }

    mode = 'slow';
    const timeoutRes = await generateOllamaCompletion(srv.url, 'test-model:1b', 'sys', 'hi', {
      skipProbe: true,
      timeoutMs: 120,
    });
    assert.equal(timeoutRes.ok, false);
    if (!timeoutRes.ok) {
      assert.equal(timeoutRes.errorCode, 'timeout');
    }

    const abortController = new AbortController();
    setTimeout(() => abortController.abort('Cancelled by user'), 60);
    const abortRes = await generateOllamaCompletion(srv.url, 'test-model:1b', 'sys', 'hi', {
      skipProbe: true,
      timeoutMs: 5000,
      signal: abortController.signal,
    });
    assert.equal(abortRes.ok, false);
    if (!abortRes.ok) {
      assert.equal(abortRes.errorCode, 'aborted');
    }
  } finally {
    await srv.close();
  }
});

test('probeOllamaServer rejects invalid URLs and reports offline endpoint honestly', async () => {
  const invalid = await probeOllamaServer('https://example.com:11434');
  assert.equal(invalid.reachable, false);
  assert.equal(invalid.errorCode, 'invalid_config');

  const offline = await probeOllamaServer('http://127.0.0.1:1', { timeoutMs: 700 });
  assert.equal(offline.reachable, false);
  assert.ok(offline.errorCode === 'connection_failed' || offline.errorCode === 'timeout');
});

test('runModelDiagnostics distinguishes API connectivity, missing model, inference failure, and success', async () => {
  const state = createInitialState();
  state.routingConfig.selectionMode = 'manual';
  state.routingConfig.manualModelId = 'qwen2.5:3b';

  // 1. Offline
  const offlineDiag = await runModelDiagnostics({
    state,
    probeFn: async () => ({
      reachable: false,
      endpoint: state.routingConfig.ollamaUrl,
      models: [],
      errorCode: 'connection_failed',
      error: 'Ollama not running',
    }),
  });
  assert.equal(offlineDiag.ok, false);
  assert.equal(offlineDiag.apiConnected, false);
  assert.equal(offlineDiag.modelResponded, false);

  // 2. API connected, model missing
  const missingDiag = await runModelDiagnostics({
    state,
    probeFn: async () => ({
      reachable: true,
      endpoint: 'http://127.0.0.1:11434',
      models: ['llama3.2:1b'],
      latencyMs: 12,
    }),
  });
  assert.equal(missingDiag.ok, false);
  assert.equal(missingDiag.apiConnected, true);
  assert.equal(missingDiag.modelAvailable, false);
  assert.equal(missingDiag.modelResponded, false);
  assert.equal(missingDiag.errorCode, 'model_not_found');

  // 3. API connected & model present, inference failed
  const failedInfDiag = await runModelDiagnostics({
    state,
    probeFn: async () => ({
      reachable: true,
      endpoint: 'http://127.0.0.1:11434',
      models: ['qwen2.5:3b'],
      latencyMs: 10,
    }),
    completeOllamaFn: async () => ({
      ok: false,
      error: 'Out of memory',
      errorCode: 'provider_error',
      retryable: false,
      latencyMs: 420,
    }),
  });
  assert.equal(failedInfDiag.ok, false);
  assert.equal(failedInfDiag.apiConnected, true);
  assert.equal(failedInfDiag.modelAvailable, true);
  assert.equal(failedInfDiag.modelResponded, false);

  // 4. Full pass
  const okDiag = await runModelDiagnostics({
    state,
    probeFn: async () => ({
      reachable: true,
      endpoint: 'http://127.0.0.1:11434',
      models: ['qwen2.5:3b'],
      latencyMs: 8,
    }),
    completeOllamaFn: async () => ({
      ok: true,
      text: 'OK',
      latencyMs: 210,
    }),
  });
  assert.equal(okDiag.ok, true);
  assert.equal(okDiag.apiConnected, true);
  assert.equal(okDiag.modelAvailable, true);
  assert.equal(okDiag.modelResponded, true);
  assert.equal(okDiag.sampleResponse, 'OK');
});

test('detectGpuInfo parses measured VRAM from nvidia-smi and estimateModelMemoryRequirement never fakes unverified fit', async () => {
  const measuredGpu = await detectGpuInfo({
    platform: 'linux',
    execRunner: async (file) => {
      if (file === 'nvidia-smi') {
        return { stdout: 'NVIDIA GeForce RTX 4070, 12288, 2048, 10240, 550.54\n', stderr: '' };
      }
      throw new Error('unsupported');
    },
  });
  assert.equal(measuredGpu.vramMeasured, true);
  assert.equal(measuredGpu.vramGb, 12);
  assert.equal(measuredGpu.vramUsedGb, 2);
  assert.equal(measuredGpu.vramFreeGb, 10);

  const model = makeModel({ id: 'qwen2.5:7b', name: 'Qwen 7B', provider: 'ollama', sizeGb: 4.7, ramRequiredGb: 7, vramRequiredGb: 5.5 });
  const unverifiedEst = estimateModelMemoryRequirement(model, { vramGb: 12, ramGb: 32, vramMeasured: false }, 8192);
  assert.equal(unverifiedEst.vramVerified, false);
  assert.notEqual(unverifiedEst.compatibility, 'recommended');

  const verifiedEst = estimateModelMemoryRequirement(model, { vramGb: 12, ramGb: 32, vramMeasured: true, vramFreeGb: 10 }, 8192);
  assert.equal(verifiedEst.vramVerified, true);
  assert.equal(verifiedEst.compatibility, 'recommended');

  const hugeCtxEst = estimateModelMemoryRequirement(model, { vramGb: 12, ramGb: 32, vramMeasured: true, vramFreeGb: 10 }, 65536);
  assert.ok(hugeCtxEst.kvCacheGb > verifiedEst.kvCacheGb, 'KV cache estimate must grow with context length');
});

test('optimizer performs real keep_alive:0 unload, reports offline honestly, records before/after, and rolls back', async () => {
  const unloadedPayloads: Array<{ model?: string; keep_alive?: number }> = [];
  const srv = await withMockHttpServer((req, res, body) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/generate') {
      unloadedPayloads.push(JSON.parse(body) as { model?: string; keep_alive?: number });
      res.end(JSON.stringify({ done: true }));
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-opt-test-'));

  try {
    const unloadRes = await unloadOllamaModel(srv.url, 'idle-model:3b');
    assert.equal(unloadRes.ok, true);
    assert.equal(unloadedPayloads[0]?.model, 'idle-model:3b');
    assert.equal(unloadedPayloads[0]?.keep_alive, 0);

    const store = new LocalStore(path.join(tmpDir, 'openjarvis-store.json'));
    store.update((draft) => {
      draft.routingConfig.ollamaUrl = srv.url;
      draft.routingConfig.activeLocalModelId = 'primary:3b';
      draft.routingConfig.ollamaKeepAlive = '5m';
      draft.routingConfig.defaultContextWindow = 8192;
      draft.performanceProfile = 'balanced';
      draft.models.push(
        makeModel({ id: 'primary:3b', name: 'Primary', provider: 'ollama', installed: true, runtimeLoaded: true }),
        makeModel({ id: 'idle-model:3b', name: 'Idle Model', provider: 'ollama', installed: true, runtimeLoaded: true })
      );
    });

    const fakeProbeOnline = async (): Promise<OllamaProbeResult> => ({
      reachable: true,
      endpoint: srv.url,
      models: ['primary:3b', 'idle-model:3b'],
      runningModels: [
        { id: 'primary:3b', name: 'Primary', sizeGb: 2, sizeVramGb: 2, expiresAt: null },
        { id: 'idle-model:3b', name: 'Idle Model', sizeGb: 2, sizeVramGb: 2, expiresAt: null },
      ],
      psAvailable: true,
    });

    // Real unload via optimizer action
    const unloadAction = await runOptimizerAction('unload_idle_vram', store, {
      probeOllamaFn: fakeProbeOnline,
      unloadOllamaFn: unloadOllamaModel,
    });
    assert.equal(unloadAction.ok, true);
    assert.equal(unloadAction.status, 'executed');
    assert.ok(unloadedPayloads.some((p) => p.model === 'idle-model:3b' && p.keep_alive === 0));

    // Offline unload must fail honestly instead of pretending VRAM was freed
    const offlineUnload = await runOptimizerAction('unload_idle_vram', store, {
      probeOllamaFn: async () => ({
        reachable: false,
        endpoint: srv.url,
        models: [],
        errorCode: 'connection_failed',
        error: 'offline',
      }),
    });
    assert.equal(offlineUnload.ok, false);
    assert.equal(offlineUnload.status, 'failed');

    // Profile change saves before/after & snapshot, rollback restores cleanly
    const applied = await applyPerformanceProfile('gaming', store, {
      probeOllamaFn: fakeProbeOnline,
      unloadOllamaFn: unloadOllamaModel,
    });
    assert.equal(applied.before.profile, 'balanced');
    assert.equal(applied.after.profile, 'gaming');
    assert.equal(store.getState().routingConfig.ollamaKeepAlive, '0');
    assert.ok(store.getState().optimizationSnapshot);

    const report = await buildOptimizerReport(store.getState(), undefined, {
      probeOllamaFn: fakeProbeOnline,
    });
    assert.equal(report.ollamaReachable, true);
    assert.ok((report.appliedOptimizations?.length ?? 0) >= 1);
    assert.ok(report.lastOptimizationSnapshot);

    const rolledBack = rollbackOptimization(store);
    assert.equal(rolledBack.ok, true);
    assert.equal(store.getState().performanceProfile, 'balanced');
    assert.equal(store.getState().routingConfig.ollamaKeepAlive, '5m');
    assert.equal(store.getState().optimizationSnapshot, null);
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test(
  'optional real Ollama integration check',
  { skip: process.env.JARVIS_TEST_REAL_OLLAMA !== '1' },
  async () => {
    const url = process.env.JARVIS_OLLAMA_URL || 'http://127.0.0.1:11434';
    const probe = await probeOllamaServer(url);
    assert.equal(probe.reachable, true, probe.error || 'Real Ollama unreachable');
    if (probe.models.length > 0) {
      const state = createInitialState();
      state.routingConfig.ollamaUrl = url;
      const diag = await runModelDiagnostics({ state, modelId: probe.models[0], provider: 'ollama' });
      assert.equal(diag.ok, true, diag.error || 'Real Ollama diagnostics failed');
    }
  }
);
