const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');

function tryListenPort(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const tester = net.createServer();
    tester.once('error', (err) => {
      try {
        tester.close();
      } catch {
        // Ignore close errors after listen failure
      }
      reject(err);
    });
    tester.once('listening', () => {
      const addr = tester.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      tester.close(() => resolve(boundPort));
    });
    tester.listen(port, host);
  });
}

async function findFreePort(startPort = 3000, host = '127.0.0.1', maxAttempts = 50) {
  const initialPort = Number.isInteger(startPort) && startPort > 0 && startPort <= 65535 ? startPort : 3000;
  const attempts = Number.isInteger(maxAttempts) && maxAttempts > 0 ? maxAttempts : 50;
  let lastError = null;

  for (let offset = 0; offset < attempts; offset += 1) {
    const candidate = initialPort + offset;
    if (candidate > 65535) break;
    try {
      return await tryListenPort(candidate, host);
    } catch (err) {
      lastError = err;
      const code = err && typeof err === 'object' ? err.code : '';
      if (code === 'EADDRINUSE' || code === 'EACCES') {
        continue;
      }
      break;
    }
  }

  try {
    return await tryListenPort(0, host);
  } catch (err) {
    const detail = err?.message || lastError?.message || 'unknown socket error';
    throw new Error(
      `Unable to bind local loopback port on ${host} (${detail}). Check Windows Firewall, antivirus, or Hyper-V excluded port ranges.`
    );
  }
}

function probeHealth(baseUrl, timeoutMs = 1200) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL('/api/health', baseUrl);
    } catch {
      resolve({ ok: false, error: 'Invalid backend URL' });
      return;
    }

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.get(parsed, (res) => {
      let body = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => {
        if (body.length < 4096) body += chunk;
      });
      res.on('end', () => {
        if (!res.statusCode || res.statusCode >= 500) {
          resolve({ ok: false, statusCode: res.statusCode, error: `HTTP ${res.statusCode}` });
          return;
        }
        try {
          const json = JSON.parse(body);
          if (json && json.ok === true && json.status === 'ready') {
            resolve({ ok: true, statusCode: res.statusCode, payload: json });
            return;
          }
          resolve({ ok: false, statusCode: res.statusCode, error: 'Unexpected health payload' });
        } catch {
          resolve({ ok: false, statusCode: res.statusCode, error: 'Invalid JSON from /api/health' });
        }
      });
    });

    req.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve({ ok: false, error: 'Health check timeout' });
    });
  });
}

function resolveProductionPaths(options = {}) {
  const isPackaged = Boolean(options.isPackaged);
  const resourcesPath = options.resourcesPath || process.resourcesPath || '';
  const rootDir = options.rootDir || path.resolve(__dirname, '..');

  const serverEntry =
    options.serverEntry ||
    (isPackaged
      ? path.join(resourcesPath, 'app-server', 'server.mjs')
      : path.join(rootDir, 'dist-server', 'server.mjs'));

  const distDir =
    options.distDir ||
    (isPackaged
      ? path.join(resourcesPath, 'app-dist')
      : path.join(rootDir, 'dist'));

  const runtimeNodeModules = isPackaged
    ? path.join(path.dirname(serverEntry), 'node_modules')
    : path.join(rootDir, 'node_modules');

  return {
    serverEntry,
    distDir,
    runtimeNodeModules,
    serverCwd: path.dirname(serverEntry),
  };
}

function assertProductionResources(paths) {
  if (!fs.existsSync(paths.serverEntry)) {
    throw new Error(
      `Jarvis backend bundle is missing at:\n${paths.serverEntry}\n\nRebuild the desktop bundle with "npm run build" before launching.`
    );
  }
  const indexHtml = path.join(paths.distDir, 'index.html');
  if (!fs.existsSync(indexHtml)) {
    throw new Error(
      `Jarvis frontend assets are missing at:\n${indexHtml}\n\nRebuild the desktop bundle with "npm run build" before launching.`
    );
  }
  if (!fs.existsSync(paths.runtimeNodeModules)) {
    throw new Error(
      `Jarvis server runtime dependencies are missing at:\n${paths.runtimeNodeModules}`
    );
  }
}

function canWriteDirectory(targetDir) {
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const probe = path.join(targetDir, `.jarvis-write-test-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, 'ok', 'utf-8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveDesktopStorage(options = {}) {
  const isPackaged = Boolean(options.isPackaged);
  const devMode = Boolean(options.devMode);
  const portableExecutableDir =
    typeof options.portableExecutableDir === 'string' && options.portableExecutableDir.trim()
      ? path.resolve(options.portableExecutableDir.trim())
      : null;
  const userDataDir = options.userDataDir
    ? path.resolve(options.userDataDir)
    : path.resolve(process.cwd(), 'data');
  const appDataDir = options.appDataDir
    ? path.resolve(options.appDataDir)
    : path.dirname(userDataDir);
  const writeCheck = typeof options.canWriteDir === 'function' ? options.canWriteDir : canWriteDirectory;

  if (portableExecutableDir) {
    const portableRoot = path.join(portableExecutableDir, 'Jarvis-Data');
    if (writeCheck(portableRoot)) {
      return {
        installMode: 'portable',
        dataDir: portableRoot,
        windowStatePath: path.join(portableRoot, 'window-state.json'),
        portableFallback: false,
      };
    }
    return {
      installMode: 'portable',
      dataDir: path.join(userDataDir, 'data'),
      windowStatePath: path.join(userDataDir, 'window-state.json'),
      portableFallback: true,
    };
  }

  const newDir = path.join(userDataDir, 'data');
  const legacyDir = path.join(appDataDir, 'OpenJarvis', 'data');
  const dataDir = !fs.existsSync(newDir) && fs.existsSync(legacyDir) ? legacyDir : newDir;

  return {
    installMode: devMode && !isPackaged ? 'development' : 'installed',
    dataDir,
    windowStatePath: path.join(userDataDir, 'window-state.json'),
    portableFallback: false,
  };
}

class BackendManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.process = null;
    this.stopping = false;
    this.activePort = null;
    this.activeUrl = null;
    this.desktopAuthToken = null;
    this.browserAuthSecret = null;
    this.externalMode = false;
    this.status = 'idle';
    this.lastError = null;
    this.lastHealth = null;
    this.buildMismatchWarning = null;
    this.logs = [];
    this.maxLogs = options.maxLogs || 120;
    this.logFilePath = options.dataDir
      ? path.join(options.dataDir, 'logs', 'jarvis-desktop.log')
      : null;
  }

  evaluateHealthParity(health) {
    this.lastHealth = health || null;
    this.buildMismatchWarning = null;
    if (!health || typeof health !== 'object') return null;

    const ver = health.version || 'unknown';
    const bId = health.buildId || 'unknown';
    const builtAt = health.builtAt || 'unknown';
    const mode = health.runtimeMode || (this.options.devMode ? 'development' : 'production');
    this.appendLog('BUILD', `Backend online: v${ver} (buildId=${bId}, builtAt=${builtAt}, mode=${mode})`);

    if (
      this.options.expectedVersion &&
      health.version &&
      String(health.version) !== String(this.options.expectedVersion)
    ) {
      const warning = `Packaged app version (v${this.options.expectedVersion}) differs from running backend (v${health.version}, build ${bId}).`;
      this.buildMismatchWarning = warning;
      this.appendLog('BUILD_WARN', warning);
    } else if (
      this.options.expectedBuildId &&
      health.buildId &&
      String(health.buildId) !== String(this.options.expectedBuildId)
    ) {
      const warning = `Packaged app buildId (${this.options.expectedBuildId}) differs from running backend (${health.buildId}). Rebuild or reinstall Jarvis.`;
      this.buildMismatchWarning = warning;
      this.appendLog('BUILD_WARN', warning);
    }
    return this.buildMismatchWarning;
  }

  appendLog(level, message) {
    const clean = String(message || '').trim();
    if (!clean) return;
    const entry = `[${new Date().toISOString()}] [${level}] ${clean}`;
    this.logs.push(entry);
    if (this.logs.length > this.maxLogs) {
      this.logs.shift();
    }
    if (this.logFilePath) {
      try {
        fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true });
        if (fs.existsSync(this.logFilePath) && fs.statSync(this.logFilePath).size > 2 * 1024 * 1024) {
          fs.renameSync(this.logFilePath, `${this.logFilePath}.1`);
        }
        fs.appendFileSync(this.logFilePath, `${entry}\n`, 'utf-8');
      } catch {
        // Ignore file log write failures
      }
    }
  }

  getLogsTail(limit = 20) {
    return this.logs.slice(-limit);
  }

  setStatus(status, detail = null) {
    this.status = status;
    this.emit('status', { status, detail, url: this.activeUrl, port: this.activePort });
  }

  async waitForReady(baseUrl, timeoutMs = 25000, pollIntervalMs = 200) {
    const deadline = Date.now() + timeoutMs;
    let lastProbeError = 'Waiting for local server';

    while (Date.now() < deadline) {
      if (this.process && this.process.exitCode !== null) {
        const tail = this.getLogsTail(10).join('\n') || 'Server exited unexpectedly during startup.';
        throw new Error(
          `Jarvis backend exited unexpectedly during startup (exit code ${this.process.exitCode}).\n\n${tail}`
        );
      }

      const result = await probeHealth(baseUrl, 1000);
      if (result.ok) {
        return result.payload;
      }
      lastProbeError = result.error || lastProbeError;
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }

    const tail = this.getLogsTail(12).join('\n');
    throw new Error(
      `Jarvis backend did not become ready within ${Math.round(timeoutMs / 1000)}s (${lastProbeError}).${
        tail ? `\n\nRecent logs:\n${tail}` : ''
      }`
    );
  }

  async start() {
    if (this.process || this.externalMode) {
      await this.stop();
    }

    this.stopping = false;
    this.lastError = null;
    this.setStatus('starting', 'Initializing Jarvis local runtime...');

    try {
      // Case 1: Dev launcher already started backend + Vite HMR and passed JARVIS_DEV_URL
      if (this.options.devUrl) {
        this.externalMode = true;
        const parsed = new URL(this.options.devUrl);
        this.activeUrl = parsed.origin;
        this.activePort = Number(parsed.port || 3000);
        this.desktopAuthToken =
          typeof this.options.desktopAuthToken === 'string' && this.options.desktopAuthToken.trim()
            ? this.options.desktopAuthToken.trim()
            : null;
        this.browserAuthSecret =
          typeof this.options.browserAuthSecret === 'string' && this.options.browserAuthSecret.trim()
            ? this.options.browserAuthSecret.trim()
            : null;
        this.setStatus('probing', `Connecting to development server at ${this.activeUrl}...`);
        const health = await this.waitForReady(
          this.activeUrl,
          this.options.startupTimeoutMs || 30000
        );
        this.evaluateHealthParity(health);
        this.setStatus('ready', 'Jarvis development runtime connected.');
        return { url: this.activeUrl, port: this.activePort, health, mode: 'development-external' };
      }

      this.externalMode = false;
      const dataDir = this.options.dataDir || path.resolve(process.cwd(), 'data');
      fs.mkdirSync(dataDir, { recursive: true });

      const port = await findFreePort(this.options.preferredPort || 3000, '127.0.0.1');
      this.activePort = port;
      this.activeUrl = `http://127.0.0.1:${port}`;
      this.desktopAuthToken = crypto.randomBytes(32).toString('base64url');
      this.browserAuthSecret = crypto.randomBytes(32).toString('base64url');

      let command;
      let args;
      let cwd;
      const env = {
        ...process.env,
        PORT: String(port),
        JARVIS_DATA_DIR: dataDir,
        OPENJARVIS_DATA_DIR: dataDir,
        JARVIS_INSTALL_MODE: this.options.installMode || 'installed',
        JARVIS_DESKTOP_BOOTSTRAP_TOKEN: this.desktopAuthToken,
        JARVIS_BROWSER_AUTH_SECRET: this.browserAuthSecret,
      };
      if (this.options.portableFallback) {
        env.JARVIS_PORTABLE_FALLBACK = '1';
      }

      if (this.options.devMode) {
        const rootDir = this.options.rootDir || path.resolve(__dirname, '..');
        const tsxCli = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
        const serverTs = path.join(rootDir, 'server.ts');
        if (!fs.existsSync(tsxCli) || !fs.existsSync(serverTs)) {
          throw new Error(`Development runtime files not found in ${rootDir}.`);
        }
        command = this.options.nodeExecutable || process.execPath;
        args = [tsxCli, serverTs];
        cwd = rootDir;
        env.ELECTRON_RUN_AS_NODE = '1';
        env.NODE_ENV = 'development';
        env.JARVIS_DESKTOP_DEV = '1';
      } else {
        const paths = resolveProductionPaths(this.options);
        assertProductionResources(paths);
        command = this.options.nodeExecutable || process.execPath;
        args = [paths.serverEntry];
        cwd = paths.serverCwd;
        env.ELECTRON_RUN_AS_NODE = '1';
        env.NODE_ENV = 'production';
        env.JARVIS_DIST_DIR = paths.distDir;
        env.OPENJARVIS_DIST_DIR = paths.distDir;
      }

      this.setStatus('starting', `Launching local backend on port ${port}...`);
      const child = spawn(command, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      this.process = child;
      child.stdout.on('data', (chunk) => {
        for (const line of String(chunk).split(/\r?\n/)) {
          if (line.trim()) this.appendLog('SERVER', line);
        }
      });
      child.stderr.on('data', (chunk) => {
        for (const line of String(chunk).split(/\r?\n/)) {
          if (line.trim()) this.appendLog('SERVER_ERR', line);
        }
      });

      child.on('error', (err) => {
        this.appendLog('SPAWN_ERR', err.message);
        if (!this.stopping) {
          this.lastError = err.message;
          this.setStatus('error', err.message);
          this.emit('crashed', { code: -1, signal: null, error: err.message });
        }
      });

      child.on('exit', (code, signal) => {
        const wasReady = this.status === 'ready';
        if (this.process === child) {
          this.process = null;
        }
        if (!this.stopping) {
          const msg = `Jarvis backend stopped unexpectedly (code ${code ?? 'null'}, signal ${signal ?? 'none'}).`;
          this.appendLog('EXIT', msg);
          if (wasReady) {
            this.lastError = msg;
            this.setStatus('crashed', msg);
            this.emit('crashed', { code, signal, error: msg, logs: this.getLogsTail(12) });
          }
        }
      });

      this.setStatus('probing', 'Verifying Jarvis memory engine and API health...');
      const health = await this.waitForReady(
        this.activeUrl,
        this.options.startupTimeoutMs || 25000
      );
      this.evaluateHealthParity(health);
      this.setStatus('ready', 'Jarvis systems online.');
      return {
        url: this.activeUrl,
        port: this.activePort,
        health,
        mode: this.options.devMode ? 'development' : 'production',
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastError = message;
      this.setStatus('error', message);
      await this.stop().catch(() => {});
      throw err;
    }
  }

  async stop(timeoutMs = 2500) {
    this.stopping = true;
    const child = this.process;
    this.process = null;
    this.externalMode = false;
    this.desktopAuthToken = null;
    this.browserAuthSecret = null;

    if (!child || child.exitCode !== null) {
      this.setStatus('stopped', 'Backend stopped.');
      return { exited: true, forced: false };
    }

    const runWinTaskkill = (args) =>
      new Promise((resolve) => {
        let settled = false;
        let stderr = '';
        const finish = (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(t);
          resolve({ code, stderr });
        };
        const t = setTimeout(() => finish(null), 3500);
        try {
          const killer = spawn('taskkill', args, {
            windowsHide: true,
            stdio: ['ignore', 'ignore', 'pipe'],
            shell: false,
          });
          if (killer.stderr) {
            killer.stderr.on('data', (c) => {
              if (stderr.length < 512) stderr += String(c);
            });
          }
          killer.once('exit', (code) => finish(code));
          killer.once('error', () => finish(-1));
        } catch {
          finish(-1);
        }
      });

    const exited = await new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      child.once('exit', () => done({ exited: true, forced: false }));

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
          done({ exited: true, forced: false });
          return;
        }
        if (process.platform === 'win32' && child.pid) {
          const treeRes = await runWinTaskkill(['/PID', String(child.pid), '/T', '/F']);
          if (treeRes.code === 0) {
            done({ exited: true, forced: true });
            return;
          }
          if (treeRes.code !== null && treeRes.code !== 0) {
            const directRes = await runWinTaskkill(['/PID', String(child.pid), '/F']);
            if (directRes.code === 0) {
              done({ exited: true, forced: true });
              return;
            }
          }
        }
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore force kill race / EPERM
        }
        done({ exited: child.exitCode !== null, forced: true });
      };

      const timer = setTimeout(() => {
        void forceTerminate();
      }, killError ? 0 : timeoutMs);
    });

    this.setStatus('stopped', 'Backend stopped.');
    return exited;
  }
}

module.exports = {
  BackendManager,
  findFreePort,
  probeHealth,
  resolveProductionPaths,
  assertProductionResources,
  canWriteDirectory,
  resolveDesktopStorage,
};
