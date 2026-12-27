const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_OLLAMA_ENDPOINT,
  OllamaRuntimeManager,
  normalizeOllamaEndpoint,
  resolveDefaultModelsDir,
  buildWindowsCandidatePaths,
  buildSafeChildEnv,
  discoverOllamaExecutable,
  defaultProbeOllamaApi,
  sanitizeLogLine,
} = require('./ollama-runtime.cjs');
const { createIpcHandlers } = require('./ipc-handlers.cjs');

function createFakeChild({ pid = 43210, autoExitOnSigterm = true } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killedSignals = [];
  child.kill = (signal = 'SIGTERM') => {
    child.killedSignals.push(signal);
    if (autoExitOnSigterm || signal === 'SIGKILL') {
      child.exitCode = 0;
      process.nextTick(() => child.emit('exit', 0, signal));
    }
    return true;
  };
  child.simulateExit = (code = 1, signal = null) => {
    child.exitCode = code;
    child.emit('exit', code, signal);
  };
  return child;
}

function createFakeFs(existingFiles = []) {
  const set = new Set(existingFiles);
  return {
    statSync(filePath) {
      if (!set.has(filePath)) {
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        throw err;
      }
      return { isFile: () => true };
    },
  };
}

function createModelFixture() {
  return [
    {
      id: 'qwen3.5:9b',
      name: 'qwen3.5:9b',
      sizeGb: 6.2,
      family: 'qwen35',
      parameterSize: '9B',
      quantization: 'Q4_K_M',
      modifiedAt: '2026-04-01T12:00:00Z',
    },
    {
      id: 'llama3.2:latest',
      name: 'llama3.2:latest',
      sizeGb: 2.0,
      family: 'llama',
      parameterSize: '3B',
      quantization: 'Q4_K_M',
      modifiedAt: '2026-03-15T09:00:00Z',
    },
  ];
}

// 1. Ollama installed and server already running
test('1. Reuses already running Ollama server without spawning a duplicate', async () => {
  let spawnCalls = 0;
  const models = createModelFixture();
  const manager = new OllamaRuntimeManager({
    binaryPath: '/fake/ollama',
    fsImpl: createFakeFs(['/fake/ollama']),
    probeImpl: async () => ({
      ok: true,
      responding: true,
      statusCode: 200,
      error: null,
      version: '0.6.8',
      models,
    }),
    spawnImpl: () => {
      spawnCalls += 1;
      throw new Error('Should not spawn when already running');
    },
  });

  const result = await manager.ensureRunning();
  assert.equal(result.ok, true);
  assert.equal(result.reused, true);
  assert.equal(result.ownership, 'external');
  assert.equal(spawnCalls, 0);
  const state = manager.getState();
  assert.equal(state.status, 'ready');
  assert.equal(state.ownership, 'external');
  assert.equal(state.managedPid, null);
  assert.equal(state.version, '0.6.8');
  assert.equal(state.modelsCount, 2);
});

// 2. Ollama installed and server stopped
test('2. Reports installed_stopped when binary exists and server is stopped', async () => {
  const manager = new OllamaRuntimeManager({
    binaryPath: 'C:\\Users\\Test\\AppData\\Local\\Programs\\Ollama\\ollama.exe',
    fsImpl: createFakeFs(['C:\\Users\\Test\\AppData\\Local\\Programs\\Ollama\\ollama.exe']),
    probeImpl: async () => ({
      ok: false,
      responding: false,
      statusCode: null,
      error: 'ECONNREFUSED',
      version: null,
      models: [],
    }),
  });

  const res = await manager.refreshModels();
  assert.equal(res.ok, false);
  const state = manager.getState();
  assert.equal(state.status, 'installed_stopped');
  assert.equal(state.binaryInstalled, true);
  assert.equal(state.binaryPath, 'C:\\Users\\Test\\AppData\\Local\\Programs\\Ollama\\ollama.exe');
  assert.equal(state.ownership, 'none');
  assert.match(state.guidance, /Start Ollama/i);
});

// 3. Successful background startup
test('3. Starts Ollama silently in the background with safe spawn options', async () => {
  const child = createFakeChild({ pid: 22334 });
  const spawnCalls = [];
  const emittedStatuses = [];
  let probeCount = 0;

  const manager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    pollIntervalMs: 5,
    startupTimeoutMs: 500,
    probeImpl: async () => {
      probeCount += 1;
      if (probeCount >= 3) {
        return {
          ok: true,
          responding: true,
          statusCode: 200,
          error: null,
          version: '0.6.8',
          models: createModelFixture(),
        };
      }
      return { ok: false, responding: false, statusCode: null, error: 'ECONNREFUSED', version: null, models: [] };
    },
    spawnImpl: (cmd, args, opts) => {
      spawnCalls.push({ cmd, args, opts });
      return child;
    },
  });
  manager.on('state-changed', (s) => emittedStatuses.push(s.status));

  const res = await manager.ensureRunning();
  assert.equal(res.ok, true);
  assert.equal(res.reused, false);
  assert.equal(res.ownership, 'jarvis');
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].cmd, '/opt/ollama/ollama');
  assert.deepEqual(spawnCalls[0].args, ['serve']);
  assert.equal(spawnCalls[0].opts.shell, false);
  assert.equal(spawnCalls[0].opts.windowsHide, true);
  assert.equal(spawnCalls[0].opts.detached, false);
  assert.deepEqual(spawnCalls[0].opts.stdio, ['ignore', 'pipe', 'pipe']);
  assert.ok(emittedStatuses.includes('starting'));
  assert.equal(emittedStatuses[emittedStatuses.length - 1], 'ready');
  assert.equal(manager.getState().managedPid, 22334);
});

// 4. Startup timeout
test('4. Times out cleanly and terminates only its own spawned child', async () => {
  const child = createFakeChild({ pid: 55112 });
  const manager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    pollIntervalMs: 10,
    startupTimeoutMs: 45,
    shutdownTimeoutMs: 100,
    probeImpl: async () => ({
      ok: false,
      responding: false,
      statusCode: null,
      error: 'ECONNREFUSED',
      version: null,
      models: [],
    }),
    spawnImpl: () => child,
  });

  const res = await manager.ensureRunning();
  assert.equal(res.ok, false);
  assert.match(res.error, /did not become ready/i);
  assert.deepEqual(child.killedSignals, ['SIGTERM']);
  const state = manager.getState();
  assert.equal(state.status, 'startup_failed');
  assert.equal(state.ownership, 'none');
  assert.equal(state.managedPid, null);
});

// 5. Missing Ollama installation + skip GUI wrapper
test('5. Reports not_installed when Ollama is missing and never launches ollama app.exe', async () => {
  let spawnCalls = 0;
  const manager = new OllamaRuntimeManager({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\Missing\\AppData\\Local' },
    fsImpl: createFakeFs([]),
    execFileImpl: (_cmd, _args, _opts, cb) => cb(null, 'C:\\Users\\Missing\\AppData\\Local\\Programs\\Ollama\\ollama app.exe\r\n'),
    probeImpl: async () => ({
      ok: false,
      responding: false,
      statusCode: null,
      error: 'ECONNREFUSED',
      version: null,
      models: [],
    }),
    spawnImpl: () => {
      spawnCalls += 1;
      return createFakeChild();
    },
  });

  const res = await manager.ensureRunning();
  assert.equal(res.ok, false);
  assert.equal(spawnCalls, 0);
  const state = manager.getState();
  assert.equal(state.status, 'not_installed');
  assert.equal(state.binaryInstalled, false);
  assert.equal(state.binaryPath, null);
  assert.equal(state.ownership, 'none');

  // Direct discovery test: ignores ollama app.exe when only GUI wrapper is on PATH
  const discovered = await discoverOllamaExecutable({
    platform: 'win32',
    env: {},
    fsImpl: createFakeFs(['C:\\Ollama\\ollama app.exe']),
    execFileImpl: (_cmd, _args, _opts, cb) => cb(null, 'C:\\Ollama\\ollama app.exe\r\n'),
  });
  assert.equal(discovered, null);
});

// 6. Existing external server reuse, race adoption, unhealthy port & remote endpoint guard
test('6. Adopts concurrent external server on startup race and never spawns over occupied or remote endpoints', async () => {
  // Case A: spawned child exits because another Ollama bound the port right as we started
  const racingChild = createFakeChild({ pid: 77001 });
  let raceProbe = 0;
  const raceManager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    pollIntervalMs: 5,
    startupTimeoutMs: 500,
    probeImpl: async () => {
      raceProbe += 1;
      if (raceProbe === 1) {
        return { ok: false, responding: false, statusCode: null, error: 'ECONNREFUSED', version: null, models: [] };
      }
      if (raceProbe === 2) {
        racingChild.simulateExit(1, null);
        return { ok: false, responding: false, statusCode: null, error: 'ECONNREFUSED', version: null, models: [] };
      }
      return { ok: true, responding: true, statusCode: 200, error: null, version: '0.6.8', models: createModelFixture() };
    },
    spawnImpl: () => racingChild,
  });

  const raceRes = await raceManager.ensureRunning();
  assert.equal(raceRes.ok, true);
  assert.equal(raceRes.reused, true);
  assert.equal(raceRes.ownership, 'external');
  assert.equal(raceManager.getState().managedPid, null);

  // Case B: port responds with HTTP error / non-Ollama JSON -> running_unavailable, no spawn
  let occupiedSpawn = 0;
  const occupiedManager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    probeImpl: async () => ({
      ok: false,
      responding: true,
      statusCode: 502,
      error: 'Endpoint responded on /api/tags without a valid Ollama models list.',
      version: null,
      models: [],
    }),
    spawnImpl: () => {
      occupiedSpawn += 1;
      return createFakeChild();
    },
  });
  const occupiedRes = await occupiedManager.ensureRunning();
  assert.equal(occupiedRes.ok, false);
  assert.equal(occupiedSpawn, 0);
  assert.equal(occupiedManager.getState().status, 'running_unavailable');

  // Case C: unreachable remote endpoint -> never attempts local spawn
  let remoteSpawn = 0;
  const remoteManager = new OllamaRuntimeManager({
    endpoint: 'http://192.168.1.50:11434',
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    probeImpl: async () => ({
      ok: false,
      responding: false,
      statusCode: null,
      error: 'ETIMEDOUT',
      version: null,
      models: [],
    }),
    spawnImpl: () => {
      remoteSpawn += 1;
      return createFakeChild();
    },
  });
  const remoteRes = await remoteManager.ensureRunning();
  assert.equal(remoteRes.ok, false);
  assert.equal(remoteSpawn, 0);
  assert.equal(remoteManager.getState().status, 'running_unavailable');
  assert.equal(remoteManager.getState().isLoopback, false);
});

// 7. Prevention of duplicate startup
test('7. Deduplicates concurrent ensureRunning() calls via single-flight mutex', async () => {
  const child = createFakeChild({ pid: 33445 });
  let spawnCalls = 0;
  let probeCount = 0;

  const manager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    pollIntervalMs: 10,
    startupTimeoutMs: 500,
    probeImpl: async () => {
      probeCount += 1;
      await new Promise((r) => setTimeout(r, 10));
      if (probeCount >= 3) {
        return { ok: true, responding: true, statusCode: 200, error: null, version: '0.6.8', models: createModelFixture() };
      }
      return { ok: false, responding: false, statusCode: null, error: 'ECONNREFUSED', version: null, models: [] };
    },
    spawnImpl: () => {
      spawnCalls += 1;
      return child;
    },
  });

  const [r1, r2, r3] = await Promise.all([
    manager.ensureRunning(),
    manager.ensureRunning(),
    manager.ensureRunning(),
  ]);
  assert.equal(spawnCalls, 1);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, true);
  assert.equal(r1.ownership, 'jarvis');
  assert.equal(r2.ownership, 'jarvis');
  assert.equal(r3.ownership, 'jarvis');
});

// 8. Correct process ownership tracking
test('8. Tracks ownership strictly across none, jarvis, and external states', async () => {
  const child = createFakeChild({ pid: 61234 });
  let ready = false;
  const manager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    pollIntervalMs: 5,
    startupTimeoutMs: 500,
    probeImpl: async () => {
      if (ready) {
        return { ok: true, responding: true, statusCode: 200, error: null, version: '0.6.8', models: [] };
      }
      return { ok: false, responding: false, statusCode: null, error: 'ECONNREFUSED', version: null, models: [] };
    },
    spawnImpl: () => {
      setTimeout(() => {
        ready = true;
      }, 10);
      return child;
    },
  });

  assert.equal(manager.getState().ownership, 'none');
  assert.equal(manager.getState().managedPid, null);

  await manager.ensureRunning();
  assert.equal(manager.getState().ownership, 'jarvis');
  assert.equal(manager.getState().managedPid, 61234);

  await manager.stop();
  assert.equal(manager.getState().ownership, 'none');
  assert.equal(manager.getState().managedPid, null);
});

// 9. Jarvis shutdown with a Jarvis-owned process (graceful + Windows PID-only taskkill fallback)
test('9. Shutdown terminates Jarvis-owned process gracefully and falls back to PID-only taskkill on win32', async () => {
  // Graceful POSIX shutdown
  const child = createFakeChild({ pid: 88101, autoExitOnSigterm: true });
  let probeCount = 0;
  const manager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    pollIntervalMs: 5,
    startupTimeoutMs: 500,
    probeImpl: async () => {
      probeCount += 1;
      return probeCount >= 2
        ? { ok: true, responding: true, statusCode: 200, error: null, version: '0.6.8', models: [] }
        : { ok: false, responding: false, statusCode: null, error: 'ECONNREFUSED', version: null, models: [] };
    },
    spawnImpl: () => child,
  });

  await manager.ensureRunning();
  const stopRes = await manager.dispose();
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.stopped, true);
  assert.equal(stopRes.forced, false);
  assert.deepEqual(child.killedSignals, ['SIGTERM']);
  assert.equal(manager.getState().status, 'installed_stopped');

  // Windows forced shutdown when SIGTERM is ignored -> uses taskkill /PID <pid> /T /F (never /IM)
  const stubChild = createFakeChild({ pid: 99202, autoExitOnSigterm: false });
  const taskkillCalls = [];
  let winProbe = 0;
  const winManager = new OllamaRuntimeManager({
    platform: 'win32',
    binaryPath: 'C:\\Ollama\\ollama.exe',
    fsImpl: createFakeFs(['C:\\Ollama\\ollama.exe']),
    pollIntervalMs: 5,
    startupTimeoutMs: 500,
    shutdownTimeoutMs: 25,
    probeImpl: async () => {
      winProbe += 1;
      return winProbe >= 2
        ? { ok: true, responding: true, statusCode: 200, error: null, version: '0.6.8', models: [] }
        : { ok: false, responding: false, statusCode: null, error: 'ECONNREFUSED', version: null, models: [] };
    },
    spawnImpl: (cmd, args, opts) => {
      if (cmd === 'taskkill') {
        taskkillCalls.push({ cmd, args, opts });
        const killer = createFakeChild({ pid: 1 });
        process.nextTick(() => killer.emit('exit', 0, null));
        return killer;
      }
      return stubChild;
    },
  });

  await winManager.ensureRunning();
  const winStop = await winManager.dispose();
  assert.equal(winStop.stopped, true);
  assert.equal(winStop.forced, true);
  assert.equal(taskkillCalls.length, 1);
  assert.deepEqual(taskkillCalls[0].args, ['/PID', '99202', '/T', '/F']);
  assert.equal(taskkillCalls[0].opts.shell, false);
  assert.equal(taskkillCalls[0].opts.windowsHide, true);
});

// 10. Jarvis shutdown with an externally owned process
test('10. Shutdown never terminates an externally owned Ollama server', async () => {
  let spawnCalls = 0;
  const manager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    probeImpl: async () => ({
      ok: true,
      responding: true,
      statusCode: 200,
      error: null,
      version: '0.6.8',
      models: createModelFixture(),
    }),
    spawnImpl: () => {
      spawnCalls += 1;
      return createFakeChild();
    },
  });

  await manager.ensureRunning();
  const stopRes = await manager.dispose();
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.stopped, false);
  assert.equal(stopRes.reason, 'external_or_unowned');
  assert.equal(spawnCalls, 0);
});

// 11. Unexpected Ollama process termination
test('11. Transitions to stopped_unexpectedly when Jarvis-managed Ollama exits after becoming ready', async () => {
  const child = createFakeChild({ pid: 44556 });
  let probeCount = 0;
  const manager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    pollIntervalMs: 5,
    startupTimeoutMs: 500,
    probeImpl: async () => {
      probeCount += 1;
      return probeCount >= 2
        ? { ok: true, responding: true, statusCode: 200, error: null, version: '0.6.8', models: createModelFixture() }
        : { ok: false, responding: false, statusCode: null, error: 'ECONNREFUSED', version: null, models: [] };
    },
    spawnImpl: () => child,
  });

  await manager.ensureRunning();
  assert.equal(manager.getState().status, 'ready');

  const unexpectedPromise = new Promise((resolve) => {
    manager.on('state-changed', (state) => {
      if (state.status === 'stopped_unexpectedly') resolve(state);
    });
  });

  child.simulateExit(137, 'SIGKILL');
  const crashedState = await unexpectedPromise;
  assert.equal(crashedState.status, 'stopped_unexpectedly');
  assert.equal(crashedState.ownership, 'none');
  assert.equal(crashedState.managedPid, null);
  assert.match(crashedState.error, /stopped unexpectedly/i);
});

// 12. Model discovery after startup (real HTTP probe against mock Ollama server)
test('12. Discovers exact model names, tags, metadata, and version via /api/tags and /api/version', async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/tags') {
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'qwen3.5:9b',
              size: 6_442_450_944,
              modified_at: '2026-04-10T08:00:00Z',
              details: { family: 'qwen35', parameter_size: '9B', quantization_level: 'Q4_K_M' },
            },
            {
              model: 'deepseek-r1:14b',
              size: 9_663_676_416,
              details: { family: 'qwen2', parameter_size: '14B', quantization_level: 'Q4_K_M' },
            },
          ],
        })
      );
      return;
    }
    if (req.url === '/api/version') {
      res.end(JSON.stringify({ version: '0.6.10' }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const endpoint = `http://127.0.0.1:${addr.port}`;

  try {
    const probed = await defaultProbeOllamaApi(endpoint, 2000);
    assert.equal(probed.ok, true);
    assert.equal(probed.version, '0.6.10');
    assert.deepEqual(
      probed.models.map((m) => m.name),
      ['qwen3.5:9b', 'deepseek-r1:14b']
    );
    assert.equal(probed.models[0].sizeGb, 6);
    assert.equal(probed.models[0].quantization, 'Q4_K_M');
    assert.equal(probed.models[1].parameterSize, '14B');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// 13. Preservation of existing model configuration & secret stripping
test('13. Preserves OLLAMA_MODELS, discovers Windows paths, strips cloud secrets, and redacts logs', () => {
  const customModelsDir = 'D:\\AI\\OllamaModels';
  assert.equal(resolveDefaultModelsDir({ OLLAMA_MODELS: customModelsDir }, 'C:\\Users\\Alice'), customModelsDir);
  assert.equal(
    resolveDefaultModelsDir({}, path.join(os.homedir())),
    path.join(os.homedir(), '.ollama', 'models')
  );

  const winPaths = buildWindowsCandidatePaths({
    LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    USERPROFILE: 'C:\\Users\\Alice',
  });
  assert.ok(winPaths.includes('C:\\Users\\Alice\\AppData\\Local\\Programs\\Ollama\\ollama.exe'));
  assert.ok(winPaths.includes('C:\\Program Files\\Ollama\\ollama.exe'));
  assert.ok(winPaths.includes('C:\\Program Files (x86)\\Ollama\\ollama.exe'));

  const childEnv = buildSafeChildEnv(
    {
      PATH: '/usr/bin',
      OLLAMA_MODELS: customModelsDir,
      OPENAI_API_KEY: 'sk-secret-openai-value',
      GEMINI_API_KEY: 'gemini-secret',
      NVIDIA_API_KEY: 'nvapi-secret-nvidia-value',
      OPENROUTER_API_KEY: 'sk-or-secret-openrouter',
      LANGSEARCH_API_KEY: 'ls-secret',
      JARVIS_DESKTOP_BOOTSTRAP_TOKEN: 'bootstrap-secret',
    },
    new URL('http://127.0.0.1:11435')
  );
  assert.equal(childEnv.OLLAMA_MODELS, customModelsDir);
  assert.equal(childEnv.OLLAMA_HOST, '127.0.0.1:11435');
  assert.equal(childEnv.OPENAI_API_KEY, undefined);
  assert.equal(childEnv.GEMINI_API_KEY, undefined);
  assert.equal(childEnv.NVIDIA_API_KEY, undefined);
  assert.equal(childEnv.OPENROUTER_API_KEY, undefined);
  assert.equal(childEnv.LANGSEARCH_API_KEY, undefined);
  assert.equal(childEnv.JARVIS_DESKTOP_BOOTSTRAP_TOKEN, undefined);

  const remoteEnv = buildSafeChildEnv(
    { OLLAMA_MODELS: customModelsDir, OLLAMA_HOST: '0.0.0.0:11434' },
    new URL('http://192.168.1.99:11434')
  );
  assert.equal(remoteEnv.OLLAMA_HOST, '0.0.0.0:11434');

  const redacted = sanitizeLogLine('error nvapi-1234567890abcdef and Bearer abcdef1234567890');
  assert.ok(!redacted.includes('nvapi-1234567890abcdef'));
  assert.ok(!redacted.includes('abcdef1234567890'));
  assert.match(redacted, /\[REDACTED_KEY\]/);
  assert.match(redacted, /Bearer \[REDACTED\]/);
});

// 14. No cloud fallback when local Ollama is unavailable
test('14. Enforces strict no-cloud-fallback contract when local Ollama is unavailable', async () => {
  const manager = new OllamaRuntimeManager({
    endpoint: DEFAULT_OLLAMA_ENDPOINT,
    binaryPath: '/missing/ollama',
    fsImpl: createFakeFs([]),
    probeImpl: async () => ({
      ok: false,
      responding: false,
      statusCode: null,
      error: 'ECONNREFUSED',
      version: null,
      models: [],
    }),
  });

  const res = await manager.ensureRunning();
  assert.equal(res.ok, false);
  assert.equal(manager.getState().endpoint, DEFAULT_OLLAMA_ENDPOINT);
  assert.equal(manager.getState().status, 'not_installed');

  const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.ts'), 'utf8');
  assert.match(serverSrc, /allowCloudFallback:\s*false/);

  const aiSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'ai.ts'), 'utf8');
  assert.match(aiSrc, /if \(allowCloudFallback && routing\.cloudEnabled && routing\.selectionMode !== 'manual'\)/);
  assert.match(aiSrc, /executedBy:\s*'ollama:failed'/);

  const hookSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useOpenJarvis.ts'), 'utf8');
  assert.match(hookSrc, /Never silently fall back to cloud/);
});

// 15. IPC validation & error handling + preload surface restriction
test('15. Validates IPC sender origins, endpoints, missing runtime, and preload exposure', async () => {
  const manager = new OllamaRuntimeManager({
    binaryPath: '/opt/ollama/ollama',
    fsImpl: createFakeFs(['/opt/ollama/ollama']),
    probeImpl: async () => ({
      ok: true,
      responding: true,
      statusCode: 200,
      error: null,
      version: '0.6.8',
      models: createModelFixture(),
    }),
  });

  const handlers = createIpcHandlers({
    electronDir: __dirname,
    getLocalOrigin: () => 'http://127.0.0.1:43123',
    getMainWindow: () => null,
    getStartupSnapshot: () => ({}),
    getDataDir: () => os.tmpdir(),
    getInstallMode: () => 'installed',
    isDevMode: () => false,
    retryStartup: async () => ({}),
    restartBackend: async () => ({}),
    openPath: async () => '',
    showNotification: async () => false,
    quitApp: async () => {},
    getOllamaRuntime: () => manager,
  });

  const trustedEvent = { senderFrame: { url: 'http://127.0.0.1:43123/' } };
  const untrustedEvent = { senderFrame: { url: 'https://evil.example.com/' } };

  for (const ch of [
    'jarvis:ollama-get-state',
    'jarvis:ollama-ensure-running',
    'jarvis:ollama-refresh-models',
    'jarvis:ollama-stop-owned',
    'jarvis:ollama-set-endpoint',
  ]) {
    await assert.rejects(() => handlers[ch](untrustedEvent, 'http://127.0.0.1:11434'), /Unauthorized IPC sender origin/);
  }

  // Reject invalid endpoints and credentials
  for (const bad of ['', null, 'file:///etc/passwd', 'ftp://127.0.0.1:11434', 'javascript:alert(1)', 'http://user:pass@127.0.0.1:11434']) {
    const res = await handlers['jarvis:ollama-set-endpoint'](trustedEvent, bad);
    assert.equal(res.ok, false);
    assert.equal(normalizeOllamaEndpoint(bad).ok, false);
  }

  // Accept valid endpoint
  const updated = await handlers['jarvis:ollama-set-endpoint'](trustedEvent, 'http://127.0.0.1:11435/');
  assert.equal(updated.ok, true);
  assert.equal(updated.endpoint, 'http://127.0.0.1:11435');

  // Ensure running & stop owned succeed on trusted origin
  const ensured = await handlers['jarvis:ollama-ensure-running'](trustedEvent);
  assert.equal(ensured.ok, true);
  const stopped = await handlers['jarvis:ollama-stop-owned'](trustedEvent);
  assert.equal(stopped.ok, true);
  assert.equal(stopped.stopped, false);

  // Missing runtime manager returns safe fallback instead of throwing
  const missingHandlers = createIpcHandlers({
    electronDir: __dirname,
    getLocalOrigin: () => 'http://127.0.0.1:43123',
    getMainWindow: () => null,
    getStartupSnapshot: () => ({}),
    getDataDir: () => os.tmpdir(),
    getInstallMode: () => 'installed',
    isDevMode: () => false,
    retryStartup: async () => ({}),
    restartBackend: async () => ({}),
    openPath: async () => '',
    showNotification: async () => false,
    quitApp: async () => {},
    getOllamaRuntime: () => null,
  });

  const fallbackState = await missingHandlers['jarvis:ollama-get-state'](trustedEvent);
  assert.equal(fallbackState.status, 'not_installed');
  assert.equal(fallbackState.ownership, 'none');
  assert.equal((await missingHandlers['jarvis:ollama-ensure-running'](trustedEvent)).ok, false);
  assert.equal((await missingHandlers['jarvis:ollama-refresh-models'](trustedEvent)).ok, false);
  assert.equal((await missingHandlers['jarvis:ollama-stop-owned'](trustedEvent)).ok, false);
  assert.equal((await missingHandlers['jarvis:ollama-set-endpoint'](trustedEvent, 'http://127.0.0.1:11434')).ok, false);

  // Verify preload exposes no arbitrary shell/exec/path/args IPC for Ollama
  const preloadSrc = fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8');
  assert.match(preloadSrc, /ollamaGetState/);
  assert.match(preloadSrc, /ollamaEnsureRunning/);
  assert.match(preloadSrc, /ollamaRefreshModels/);
  assert.match(preloadSrc, /ollamaStopOwned/);
  assert.match(preloadSrc, /ollamaSetEndpoint/);
  assert.match(preloadSrc, /onOllamaStateChange/);
  assert.ok(!/child_process|execFile|spawn\(|ollamaExec|ollamaRunCommand/i.test(preloadSrc));
});

test('Phase 0: handles Windows TerminateProcess Access is denied cleanly without hanging or leaking child handle', async () => {
  const child = createFakeChild({ pid: 99123, autoExitOnSigterm: false });
  child.kill = () => {
    const err = new Error('TerminateProcess failed: Access is denied');
    err.code = 'EPERM';
    throw err;
  };

  const spawnedCalls = [];
  const manager = new OllamaRuntimeManager({
    platform: 'win32',
    binaryPath: 'C:\\Ollama\\ollama.exe',
    fsImpl: createFakeFs(['C:\\Ollama\\ollama.exe']),
    shutdownTimeoutMs: 25,
    probeImpl: async () => ({
      ok: true,
      responding: true,
      statusCode: 200,
      error: null,
      version: '0.6.8',
      models: [],
    }),
    spawnImpl: (cmd, args) => {
      spawnedCalls.push({ cmd, args });
      const killer = new EventEmitter();
      killer.stdout = new EventEmitter();
      killer.stderr = new EventEmitter();
      process.nextTick(() => {
        if (args.includes('/T')) {
          killer.stderr.emit('data', Buffer.from('ERROR: The process "99123" could not be terminated. Reason: Access is denied.'));
          killer.emit('exit', 1);
        } else {
          // Direct fallback succeeds after /T failed on protected child handle
          child.exitCode = 1;
          killer.emit('exit', 0);
        }
      });
      return killer;
    },
  });

  manager.ownedChild = child;
  manager.ownedPid = 99123;
  manager.ownership = 'jarvis';
  manager.status = 'ready';

  const stopRes = await manager.stop();
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.stopped, true);
  assert.equal(stopRes.forced, true);
  assert.equal(stopRes.exited, true);
  assert.equal(manager.ownedChild, null);
  assert.equal(manager.ownedPid, null);
  assert.equal(manager.ownership, 'none');
  assert.equal(spawnedCalls.length, 2);
  assert.deepEqual(spawnedCalls[0].args, ['/PID', '99123', '/T', '/F']);
  assert.deepEqual(spawnedCalls[1].args, ['/PID', '99123', '/F']);
});

