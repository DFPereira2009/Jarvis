const { EventEmitter } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';
const VALID_STATUSES = new Set([
  'not_installed',
  'installed_stopped',
  'starting',
  'ready',
  'running_unavailable',
  'startup_failed',
  'stopped_unexpectedly',
]);

function normalizeOllamaEndpoint(raw) {
  if (typeof raw !== 'string') return { ok: false, error: 'Ollama endpoint must be a string.' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Ollama endpoint cannot be empty.' };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Ollama endpoint must be a valid http:// or https:// URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Ollama endpoint must use http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Credentials are not allowed in the Ollama endpoint URL.' };
  }
  return {
    ok: true,
    endpoint: parsed.origin,
    url: parsed,
    isLoopback: isLoopbackHostname(parsed.hostname),
  };
}

function isLoopbackHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function resolveDefaultModelsDir(env = process.env, homeDir = os.homedir()) {
  const configured = typeof env?.OLLAMA_MODELS === 'string' ? env.OLLAMA_MODELS.trim() : '';
  if (configured) return configured;
  return path.join(homeDir, '.ollama', 'models');
}

function sanitizeLogLine(line) {
  return String(line || '')
    .replace(/\b(nvapi|sk-or|sk)-[A-Za-z0-9._-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 400);
}

function isSafeExecutableFile(candidate, fsImpl = fs) {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return false;
  try {
    const stat = fsImpl.statSync(trimmed);
    return stat.isFile();
  } catch {
    return false;
  }
}

function buildWindowsCandidatePaths(env = process.env) {
  const candidates = [];
  const localAppData = typeof env.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
  const programFiles = typeof env.ProgramFiles === 'string' ? env.ProgramFiles.trim() : '';
  const programFilesX86 = typeof env['ProgramFiles(x86)'] === 'string' ? env['ProgramFiles(x86)'].trim() : '';
  const userProfile = typeof env.USERPROFILE === 'string' ? env.USERPROFILE.trim() : '';

  if (localAppData) {
    candidates.push(path.win32.join(localAppData, 'Programs', 'Ollama', 'ollama.exe'));
  }
  if (programFiles) {
    candidates.push(path.win32.join(programFiles, 'Ollama', 'ollama.exe'));
  }
  if (programFilesX86) {
    candidates.push(path.win32.join(programFilesX86, 'Ollama', 'ollama.exe'));
  }
  if (userProfile) {
    candidates.push(path.win32.join(userProfile, 'AppData', 'Local', 'Programs', 'Ollama', 'ollama.exe'));
  }
  return Array.from(new Set(candidates));
}

function findViaSystemPath(platform, execFileImpl = execFile) {
  return new Promise((resolve) => {
    const finder = platform === 'win32' ? 'where' : 'which';
    try {
      execFileImpl(
        finder,
        ['ollama'],
        { timeout: 2500, windowsHide: true, shell: false, encoding: 'utf8' },
        (err, stdout) => {
          if (err || !stdout) {
            resolve(null);
            return;
          }
          const lines = String(stdout)
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          // Prefer ollama.exe (CLI) and never return the GUI wrapper "ollama app.exe"
          const preferred =
            lines.find((l) => path.basename(l).toLowerCase() === 'ollama.exe') ||
            lines.find((l) => path.basename(l).toLowerCase() === 'ollama') ||
            lines.find((l) => !path.basename(l).toLowerCase().includes('app.exe')) ||
            null;
          resolve(preferred);
        }
      );
    } catch {
      resolve(null);
    }
  });
}

async function discoverOllamaExecutable(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const fsImpl = options.fsImpl || fs;
  const execFileImpl = options.execFileImpl || execFile;

  // Allow explicit non-empty override (e.g., tests)
  if (typeof options.binaryPath === 'string' && options.binaryPath.trim()) {
    return isSafeExecutableFile(options.binaryPath, fsImpl) ? options.binaryPath.trim() : null;
  }

  // 1. Check standard installation locations first on Windows / macOS / Linux
  const standardCandidates =
    platform === 'win32'
      ? buildWindowsCandidatePaths(env)
      : platform === 'darwin'
        ? [
            '/Applications/Ollama.app/Contents/Resources/ollama',
            '/opt/homebrew/bin/ollama',
            '/usr/local/bin/ollama',
          ]
        : ['/usr/local/bin/ollama', '/usr/bin/ollama'];

  // 2. Also query PATH via where/which (shell: false)
  const pathHit = await findViaSystemPath(platform, execFileImpl);
  if (pathHit && isSafeExecutableFile(pathHit, fsImpl)) {
    return pathHit;
  }

  for (const candidate of standardCandidates) {
    if (isSafeExecutableFile(candidate, fsImpl)) {
      return candidate;
    }
  }

  return null;
}

function httpGetJson(urlString, timeoutMs = 2500) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      resolve({ ok: false, unreachable: true, error: 'Invalid URL.' });
      return;
    }

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(parsed, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (body.length < 2 * 1024 * 1024) {
          body += chunk;
        }
      });
      res.on('end', () => {
        const statusCode = res.statusCode || 0;
        if (statusCode < 200 || statusCode >= 300) {
          resolve({
            ok: false,
            unreachable: false,
            statusCode,
            error: `Ollama API responded with HTTP ${statusCode}.`,
          });
          return;
        }
        try {
          const json = JSON.parse(body);
          resolve({ ok: true, statusCode, json });
        } catch {
          resolve({
            ok: false,
            unreachable: false,
            statusCode,
            error: 'Endpoint responded with invalid JSON (not a healthy Ollama API).',
          });
        }
      });
    });

    req.on('error', (err) => {
      resolve({
        ok: false,
        unreachable: true,
        error: err && err.message ? err.message : 'Connection failed.',
      });
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve({ ok: false, unreachable: true, error: 'Request timed out.' });
    });
  });
}

async function defaultProbeOllamaApi(endpoint, timeoutMs = 2000) {
  const clean = String(endpoint || DEFAULT_OLLAMA_ENDPOINT).replace(/\/+$/, '');
  const tags = await httpGetJson(`${clean}/api/tags`, timeoutMs);
  if (!tags.ok) {
    return {
      ok: false,
      responding: !tags.unreachable,
      statusCode: tags.statusCode || null,
      error: tags.error || 'Ollama API unavailable.',
      version: null,
      models: [],
    };
  }

  const rawModels = Array.isArray(tags.json?.models) ? tags.json.models : null;
  if (!rawModels) {
    return {
      ok: false,
      responding: true,
      statusCode: tags.statusCode,
      error: 'Endpoint responded on /api/tags without a valid Ollama models list.',
      version: null,
      models: [],
    };
  }

  const models = rawModels
    .filter((m) => m && (m.name || m.model))
    .map((m) => {
      const id = String(m.name || m.model);
      const bytes = Number(m.size || 0);
      return {
        id,
        name: id,
        sizeGb: bytes > 0 ? Number((bytes / 1024 ** 3).toFixed(1)) : 0,
        family: m.details?.family || null,
        parameterSize: m.details?.parameter_size || null,
        quantization: m.details?.quantization_level || null,
        modifiedAt: m.modified_at || null,
      };
    });

  let version = null;
  const ver = await httpGetJson(`${clean}/api/version`, Math.min(timeoutMs, 1500));
  if (ver.ok && typeof ver.json?.version === 'string') {
    version = ver.json.version;
  }

  return {
    ok: true,
    responding: true,
    statusCode: tags.statusCode,
    error: null,
    version,
    models,
  };
}

function buildOllamaHostEnv(parsedUrl) {
  if (!parsedUrl) return null;
  const host = parsedUrl.hostname.includes(':') ? `[${parsedUrl.hostname}]` : parsedUrl.hostname;
  const port = parsedUrl.port || (parsedUrl.protocol === 'https:' ? '443' : '80');
  return `${host}:${port}`;
}

function buildSafeChildEnv(baseEnv, parsedEndpoint) {
  // Pass through system runtime vars required by Ollama and preserve OLLAMA_MODELS untouched
  const env = { ...baseEnv };
  // Never pass Jarvis cloud secrets into the local Ollama subprocess
  delete env.OPENAI_API_KEY;
  delete env.GEMINI_API_KEY;
  delete env.NVIDIA_API_KEY;
  delete env.OPENROUTER_API_KEY;
  delete env.LANGSEARCH_API_KEY;
  delete env.JARVIS_DESKTOP_BOOTSTRAP_TOKEN;

  const ollamaHost = buildOllamaHostEnv(parsedEndpoint);
  if (ollamaHost && isLoopbackHostname(parsedEndpoint.hostname)) {
    env.OLLAMA_HOST = ollamaHost;
  }
  return env;
}

class OllamaRuntimeManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.platform = options.platform || process.platform;
    this.env = options.env || process.env;
    this.fsImpl = options.fsImpl || fs;
    this.execFileImpl = options.execFileImpl || execFile;
    this.spawnImpl = options.spawnImpl || spawn;
    this.probeImpl = options.probeImpl || defaultProbeOllamaApi;
    this.findExecutableImpl =
      options.findExecutableImpl ||
      (() =>
        discoverOllamaExecutable({
          platform: this.platform,
          env: this.env,
          fsImpl: this.fsImpl,
          execFileImpl: this.execFileImpl,
          binaryPath: options.binaryPath,
        }));
    this.startupTimeoutMs =
      typeof options.startupTimeoutMs === 'number' && options.startupTimeoutMs > 0
        ? options.startupTimeoutMs
        : 25000;
    this.pollIntervalMs =
      typeof options.pollIntervalMs === 'number' && options.pollIntervalMs > 0
        ? options.pollIntervalMs
        : 350;
    this.probeTimeoutMs =
      typeof options.probeTimeoutMs === 'number' && options.probeTimeoutMs > 0
        ? options.probeTimeoutMs
        : 2000;
    this.shutdownTimeoutMs =
      typeof options.shutdownTimeoutMs === 'number' && options.shutdownTimeoutMs > 0
        ? options.shutdownTimeoutMs
        : 3000;
    this.maxLogs = options.maxLogs || 80;
    this.modelsDir = resolveDefaultModelsDir(this.env, options.homeDir);

    const normalized = normalizeOllamaEndpoint(options.endpoint || DEFAULT_OLLAMA_ENDPOINT);
    this.endpoint = normalized.ok ? normalized.endpoint : DEFAULT_OLLAMA_ENDPOINT;
    this.parsedEndpoint = normalized.ok ? normalized.url : new URL(DEFAULT_OLLAMA_ENDPOINT);
    this.isLoopback = normalized.ok ? normalized.isLoopback : true;

    this.status = 'installed_stopped';
    this.ownership = 'none'; // 'none' | 'external' | 'jarvis'
    this.binaryInstalled = false;
    this.binaryPath = null;
    this.version = null;
    this.models = [];
    this.error = null;
    this.guidance = 'Checking Ollama runtime…';
    this.lastCheckedAt = null;
    this.lastStartedAt = null;
    this.logs = [];

    this.ownedChild = null;
    this.ownedPid = null;
    this.stopping = false;
    this.startPromise = null;
    this.disposed = false;
  }

  appendLog(level, message) {
    const clean = sanitizeLogLine(message);
    if (!clean) return;
    const entry = `[${new Date().toISOString()}] [${level}] ${clean}`;
    this.logs.push(entry);
    if (this.logs.length > this.maxLogs) {
      this.logs.shift();
    }
  }

  getState() {
    return {
      status: VALID_STATUSES.has(this.status) ? this.status : 'running_unavailable',
      endpoint: this.endpoint,
      isLoopback: this.isLoopback,
      binaryInstalled: this.binaryInstalled,
      binaryPath: this.binaryPath,
      modelsDir: this.modelsDir,
      ownership: this.ownership,
      managedPid: this.ownership === 'jarvis' ? this.ownedPid : null,
      version: this.version,
      models: this.models.map((m) => ({ ...m })),
      modelsCount: this.models.length,
      error: this.error,
      guidance: this.guidance,
      lastCheckedAt: this.lastCheckedAt,
      lastStartedAt: this.lastStartedAt,
      logs: this.logs.slice(-15),
    };
  }

  emitState() {
    this.emit('state-changed', this.getState());
  }

  setEndpoint(rawEndpoint) {
    const normalized = normalizeOllamaEndpoint(rawEndpoint);
    if (!normalized.ok) {
      return { ok: false, error: normalized.error };
    }
    const changed = normalized.endpoint !== this.endpoint;
    this.endpoint = normalized.endpoint;
    this.parsedEndpoint = normalized.url;
    this.isLoopback = normalized.isLoopback;
    if (changed) {
      this.lastCheckedAt = null;
      this.appendLog('CONFIG', `Ollama endpoint updated to ${this.endpoint}.`);
      this.emitState();
    }
    return { ok: true, endpoint: this.endpoint, state: this.getState() };
  }

  async detectInstallation() {
    const found = await this.findExecutableImpl();
    this.binaryPath = found && isSafeExecutableFile(found, this.fsImpl) ? found : null;
    this.binaryInstalled = Boolean(this.binaryPath);
    return {
      installed: this.binaryInstalled,
      binaryPath: this.binaryPath,
    };
  }

  async refreshModels() {
    const probe = await this.probeImpl(this.endpoint, this.probeTimeoutMs);
    this.lastCheckedAt = new Date().toISOString();

    if (probe.ok) {
      const wasRunning = this.status === 'ready';
      this.status = 'ready';
      this.ownership = this.ownedChild ? 'jarvis' : 'external';
      this.version = probe.version || this.version;
      this.models = Array.isArray(probe.models) ? probe.models : [];
      this.error = null;
      this.guidance =
        this.models.length > 0
          ? `Ollama is ready (${this.models.length} local model(s) available, ${this.ownership === 'jarvis' ? 'managed by Jarvis' : 'external server'}).`
          : 'Ollama is ready, but no local models were found in the configured model directory.';
      if (!wasRunning) {
        this.appendLog('READY', this.guidance);
      }
      this.emitState();
      return { ok: true, state: this.getState(), models: this.models };
    }

    if (probe.responding) {
      this.status = 'running_unavailable';
      this.error = probe.error || 'Ollama API is responding with errors.';
      this.guidance = `Ollama responded at ${this.endpoint}, but its API is unavailable. Check port conflicts or restart Ollama.`;
      this.emitState();
      return { ok: false, error: this.error, state: this.getState(), models: [] };
    }

    if (!this.ownedChild) {
      await this.detectInstallation();
      if (!this.isLoopback) {
        this.status = 'running_unavailable';
        this.ownership = 'none';
        this.error = probe.error || `Remote Ollama endpoint ${this.endpoint} is unreachable.`;
        this.guidance = `Remote Ollama server ${this.endpoint} did not respond. Verify network connectivity or switch to a local loopback endpoint.`;
      } else if (!this.binaryInstalled) {
        this.status = 'not_installed';
        this.ownership = 'none';
        this.error = null;
        this.guidance =
          'Ollama is not installed on this computer. Install Ollama to run local models offline, or configure a cloud provider.';
      } else if (this.status !== 'stopped_unexpectedly' && this.status !== 'startup_failed') {
        this.status = 'installed_stopped';
        this.ownership = 'none';
        this.error = null;
        this.guidance =
          'Ollama is installed but its background server is stopped. Click Start Ollama to launch it silently.';
      }
    }
    this.emitState();
    return { ok: false, error: probe.error || this.guidance, state: this.getState(), models: [] };
  }

  async ensureRunning() {
    if (this.disposed) {
      return { ok: false, error: 'Ollama runtime manager is shutting down.', state: this.getState() };
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = this._ensureRunningInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async _ensureRunningInternal() {
    this.stopping = false;

    // 1. Probe existing server FIRST — never spawn a duplicate if one is already running
    const initialProbe = await this.probeImpl(this.endpoint, this.probeTimeoutMs);
    this.lastCheckedAt = new Date().toISOString();

    if (initialProbe.ok) {
      this.status = 'ready';
      this.ownership = this.ownedChild ? 'jarvis' : 'external';
      this.version = initialProbe.version || this.version;
      this.models = Array.isArray(initialProbe.models) ? initialProbe.models : [];
      this.error = null;
      this.guidance =
        this.models.length > 0
          ? `Connected to ${this.ownership === 'jarvis' ? 'Jarvis-managed' : 'existing external'} Ollama server (${this.models.length} local model(s)).`
          : `Connected to ${this.ownership === 'jarvis' ? 'Jarvis-managed' : 'existing external'} Ollama server (0 models installed).`;
      this.appendLog('REUSE', this.guidance);
      this.emitState();
      return { ok: true, reused: true, ownership: this.ownership, state: this.getState() };
    }

    // 2. Port responds with HTTP error or non-Ollama response: do NOT spawn a second server
    if (initialProbe.responding) {
      this.status = 'running_unavailable';
      this.ownership = this.ownedChild ? 'jarvis' : 'external';
      this.error = initialProbe.error || `Endpoint ${this.endpoint} is occupied or unhealthy.`;
      this.guidance = `Another process or unhealthy Ollama instance is responding at ${this.endpoint}. Resolve the port issue and click Retry.`;
      this.appendLog('WARN', this.error);
      this.emitState();
      return { ok: false, error: this.error, state: this.getState() };
    }

    // 3. Do not attempt to spawn a local process for remote endpoints
    if (!this.isLoopback) {
      this.status = 'running_unavailable';
      this.ownership = 'none';
      this.error = initialProbe.error || `Remote Ollama endpoint ${this.endpoint} is unreachable.`;
      this.guidance = `Verify that the remote Ollama server at ${this.endpoint} is running and reachable from this device.`;
      this.emitState();
      return { ok: false, error: this.error, state: this.getState() };
    }

    // 4. Locate Ollama CLI executable (never launch GUI app)
    await this.detectInstallation();
    if (!this.binaryInstalled || !this.binaryPath) {
      this.status = 'not_installed';
      this.ownership = 'none';
      this.error = 'Ollama executable was not found.';
      this.guidance =
        'Install Ollama for Windows (no admin required) or add it to PATH, then click Retry. Existing models will be reused automatically.';
      this.appendLog('INFO', this.error);
      this.emitState();
      return { ok: false, error: this.error, state: this.getState() };
    }

    // 5. Spawn "ollama serve" silently without GUI or console window
    this.status = 'starting';
    this.error = null;
    this.guidance = 'Starting Ollama background server silently…';
    this.emitState();

    const childEnv = buildSafeChildEnv(this.env, this.parsedEndpoint);
    let child;
    let spawnError = null;
    let exitedEarly = false;
    let exitCode = null;
    let exitSignal = null;

    try {
      child = this.spawnImpl(this.binaryPath, ['serve'], {
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
        detached: false,
      });
    } catch (err) {
      const message = sanitizeLogLine(err instanceof Error ? err.message : String(err));
      this.status = 'startup_failed';
      this.ownership = 'none';
      this.error = `Failed to start Ollama: ${message}`;
      this.guidance = 'Verify that Ollama is installed properly and not blocked by security software, then click Retry.';
      this.appendLog('SPAWN_ERR', this.error);
      this.emitState();
      return { ok: false, error: this.error, state: this.getState() };
    }

    this.ownedChild = child;
    this.ownedPid = typeof child.pid === 'number' ? child.pid : null;
    this.ownership = 'jarvis';
    this.appendLog('START', `Spawned "${path.basename(this.binaryPath)} serve" (pid=${this.ownedPid ?? 'unknown'}).`);

    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('data', (chunk) => {
        for (const line of String(chunk).split(/\r?\n/)) {
          if (line.trim()) this.appendLog('OLLAMA', line);
        }
      });
    }
    if (child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('data', (chunk) => {
        for (const line of String(chunk).split(/\r?\n/)) {
          if (line.trim()) this.appendLog('OLLAMA_ERR', line);
        }
      });
    }

    child.on('error', (err) => {
      spawnError = err instanceof Error ? err.message : String(err);
      this.appendLog('PROC_ERR', spawnError);
    });

    child.on('exit', (code, signal) => {
      const wasReady = this.status === 'ready';
      const isCurrent = this.ownedChild === child;
      exitCode = code;
      exitSignal = signal;
      exitedEarly = true;

      if (isCurrent) {
        this.ownedChild = null;
        this.ownedPid = null;
      }

      if (this.stopping || !isCurrent) {
        return;
      }

      if (wasReady) {
        this.ownership = 'none';
        this.status = 'stopped_unexpectedly';
        this.error = `Ollama stopped unexpectedly (code ${code ?? 'null'}, signal ${signal ?? 'none'}).`;
        this.guidance = 'Click Retry / Start Ollama to restart the local background runtime.';
        this.appendLog('EXIT', this.error);
        this.emitState();
      }
    });

    // 6. Poll until API is healthy or startup timeout / early exit
    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      if (this.stopping || this.disposed) {
        await this.stop();
        return { ok: false, error: 'Ollama startup cancelled.', state: this.getState() };
      }

      const probe = await this.probeImpl(this.endpoint, this.probeTimeoutMs);
      this.lastCheckedAt = new Date().toISOString();
      if (probe.ok) {
        // If our child exited early (e.g., port conflict because another process won the race),
        // treat the healthy API as externally owned and never kill it on shutdown.
        this.ownership = this.ownedChild ? 'jarvis' : 'external';
        this.status = 'ready';
        this.lastStartedAt = new Date().toISOString();
        this.version = probe.version || this.version;
        this.models = Array.isArray(probe.models) ? probe.models : [];
        this.error = null;
        this.guidance =
          this.models.length > 0
            ? `Ollama is ready (${this.models.length} local model(s) available, ${this.ownership === 'jarvis' ? 'managed by Jarvis' : 'external server'}).`
            : `Ollama is ready (${this.ownership === 'jarvis' ? 'managed by Jarvis' : 'external server'}, 0 models installed).`;
        this.appendLog('READY', this.guidance);
        this.emitState();
        return {
          ok: true,
          reused: this.ownership === 'external',
          ownership: this.ownership,
          state: this.getState(),
        };
      }

      if (spawnError || exitedEarly) {
        // Final probe in case an external server just finished binding the port
        const raceProbe = await this.probeImpl(this.endpoint, this.probeTimeoutMs);
        if (raceProbe.ok) {
          this.ownedChild = null;
          this.ownedPid = null;
          this.ownership = 'external';
          this.status = 'ready';
          this.version = raceProbe.version || this.version;
          this.models = Array.isArray(raceProbe.models) ? raceProbe.models : [];
          this.error = null;
          this.guidance = `Reused concurrent external Ollama server (${this.models.length} local model(s)).`;
          this.appendLog('RACE_REUSE', this.guidance);
          this.emitState();
          return { ok: true, reused: true, ownership: 'external', state: this.getState() };
        }

        this.ownedChild = null;
        this.ownedPid = null;
        this.ownership = 'none';
        this.status = 'startup_failed';
        this.error =
          spawnError ||
          `Ollama exited before becoming ready (code ${exitCode ?? 'null'}, signal ${exitSignal ?? 'none'}).`;
        this.guidance =
          'Check that port 11434 is free and your Ollama installation works normally, then click Retry.';
        this.appendLog('START_FAIL', this.error);
        this.emitState();
        return { ok: false, error: this.error, state: this.getState() };
      }

      await new Promise((r) => setTimeout(r, this.pollIntervalMs));
    }

    // Timeout: terminate ONLY our own spawned child process
    await this._terminateOwnedChild();
    this.status = 'startup_failed';
    this.ownership = 'none';
    this.error = `Ollama did not become ready within ${Math.round(this.startupTimeoutMs / 1000)}s.`;
    this.guidance =
      'Ollama took too long to start. Ensure no antivirus or GPU driver stall is blocking it, then click Retry.';
    this.appendLog('TIMEOUT', this.error);
    this.emitState();
    return { ok: false, error: this.error, state: this.getState() };
  }

  async _terminateOwnedChild() {
    const child = this.ownedChild;
    const pid = this.ownedPid;

    if (!child || child.exitCode !== null) {
      this.ownedChild = null;
      this.ownedPid = null;
      return { exited: true, forced: false, accessDenied: false };
    }

    const runWinTaskkill = (args) =>
      new Promise((resolve) => {
        let settled = false;
        let killer;
        let stderr = '';
        let stdout = '';
        const finish = (outcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(killTimer);
          resolve(outcome);
        };
        const killTimer = setTimeout(() => {
          finish({ exitCode: null, timedOut: true, stderr, stdout });
        }, 4000);
        try {
          killer = this.spawnImpl('taskkill', args, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            shell: false,
          });
          if (killer.stdout && typeof killer.stdout.on === 'function') {
            killer.stdout.on('data', (chunk) => {
              if (stdout.length < 1024) stdout += String(chunk);
            });
          }
          if (killer.stderr && typeof killer.stderr.on === 'function') {
            killer.stderr.on('data', (chunk) => {
              if (stderr.length < 1024) stderr += String(chunk);
            });
          }
          killer.once('exit', (code) => finish({ exitCode: code, timedOut: false, stderr, stdout }));
          killer.once('error', (err) =>
            finish({ exitCode: -1, timedOut: false, stderr: stderr || err.message, stdout })
          );
        } catch (err) {
          finish({
            exitCode: -1,
            timedOut: false,
            stderr: err instanceof Error ? err.message : String(err),
            stdout,
          });
        }
      });

    const result = await new Promise((resolve) => {
      let settled = false;
      const done = (outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      };

      child.once('exit', () => done({ exited: true, forced: false, accessDenied: false }));

      let killError = null;
      try {
        child.kill('SIGTERM');
      } catch (err) {
        killError = err;
        try {
          child.kill();
          killError = null;
        } catch (err2) {
          killError = err2;
        }
      }

      const forceTerminate = async () => {
        if (child.exitCode !== null) {
          done({ exited: true, forced: false, accessDenied: false });
          return;
        }

        let accessDenied = Boolean(
          killError && /eperm|access is denied|denied/i.test(String(killError.code || killError.message || ''))
        );

        if (this.platform === 'win32' && typeof pid === 'number' && pid > 0) {
          const treeRes = await runWinTaskkill(['/PID', String(pid), '/T', '/F']);
          const treeMsg = `${treeRes.stderr || ''} ${treeRes.stdout || ''}`.trim();
          const treeDenied = /access is denied|acesso negado|eperm/i.test(treeMsg);
          if (treeDenied) accessDenied = true;

          if (treeRes.exitCode === 0 && !treeRes.timedOut) {
            done({ exited: true, forced: true, accessDenied: false });
            return;
          }

          if (treeRes.exitCode !== 0 && !treeRes.timedOut) {
            this.appendLog(
              'TERM_WARN',
              `taskkill /T /F (pid=${pid}) exited ${treeRes.exitCode}: ${sanitizeLogLine(treeMsg || 'unknown error')}`
            );
            // Retry targeting just the root PID without /T in case a protected runner child caused Access Denied
            const directRes = await runWinTaskkill(['/PID', String(pid), '/F']);
            const directMsg = `${directRes.stderr || ''} ${directRes.stdout || ''}`.trim();
            if (/access is denied|acesso negado|eperm/i.test(directMsg)) accessDenied = true;
            if (directRes.exitCode === 0) {
              done({ exited: true, forced: true, accessDenied });
              return;
            }
            if (directRes.exitCode !== 0) {
              this.appendLog(
                'TERM_WARN',
                `taskkill /F (pid=${pid}) exited ${directRes.exitCode}: ${sanitizeLogLine(directMsg || 'unknown error')}`
              );
            }
          }
        }

        try {
          child.kill('SIGKILL');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/eperm|access is denied|denied/i.test(msg)) accessDenied = true;
        }

        done({
          exited: child.exitCode !== null,
          forced: true,
          accessDenied,
        });
      };

      const timer = setTimeout(() => {
        void forceTerminate();
      }, killError ? 0 : this.shutdownTimeoutMs);
    });

    this.ownedChild = null;
    this.ownedPid = null;
    return result;
  }

  async stop() {
    // STRICT OWNERSHIP GUARD: Never terminate an externally started Ollama server
    if (this.ownership !== 'jarvis' || !this.ownedChild) {
      return { ok: true, stopped: false, reason: 'external_or_unowned', state: this.getState() };
    }

    this.stopping = true;
    const pid = this.ownedPid;
    const result = await this._terminateOwnedChild();
    this.ownership = 'none';
    this.status = this.binaryInstalled ? 'installed_stopped' : 'not_installed';
    this.error = result.accessDenied && !result.exited
      ? `Windows denied permission to terminate a child process (pid=${pid ?? 'unknown'}).`
      : null;
    this.guidance = result.accessDenied && !result.exited
      ? 'Ollama runner process closed or remains protected by OS permissions. Check Task Manager if Ollama stays resident.'
      : 'Jarvis-managed Ollama server stopped.';
    this.appendLog(
      'STOP',
      `Stopped Jarvis-managed Ollama process (pid=${pid ?? 'unknown'}, exited=${result.exited}, forced=${result.forced}${result.accessDenied ? ', accessDenied=true' : ''}).`
    );
    this.emitState();
    return { ok: true, stopped: true, forced: result.forced, exited: result.exited, accessDenied: Boolean(result.accessDenied), state: this.getState() };
  }

  async dispose() {
    this.disposed = true;
    return this.stop();
  }
}

module.exports = {
  DEFAULT_OLLAMA_ENDPOINT,
  OllamaRuntimeManager,
  normalizeOllamaEndpoint,
  isLoopbackHostname,
  resolveDefaultModelsDir,
  buildWindowsCandidatePaths,
  buildSafeChildEnv,
  discoverOllamaExecutable,
  defaultProbeOllamaApi,
  sanitizeLogLine,
};
