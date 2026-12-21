#!/usr/bin/env node
/**
 * Desktop launcher for Jarvis (Electron + Vite HMR dev server or local production bundle).
 *
 * Usage:
 *   node scripts/dev-electron.mjs          # Starts backend + Vite HMR and opens Electron window
 *   node scripts/dev-electron.mjs --prod   # Launches Electron against built dist/ and dist-server/
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { findFreePort, probeHealth } = require('../electron/backend-manager.cjs');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const ELECTRON_DIR = path.join(ROOT_DIR, 'electron');

const args = new Set(process.argv.slice(2));
const prodPreview = args.has('--prod');

function resolveElectronBinary() {
  const electronPkgPath = path.join(ELECTRON_DIR, 'node_modules', 'electron');
  if (!fs.existsSync(electronPkgPath)) {
    throw new Error(
      'Electron binary not installed in electron/node_modules. Run "npm --prefix electron install" first.'
    );
  }
  const binaryPath = require(electronPkgPath);
  if (typeof binaryPath !== 'string' || !fs.existsSync(binaryPath)) {
    throw new Error('Could not locate Electron executable in electron/node_modules/electron.');
  }
  return binaryPath;
}

function prefixStream(stream, prefix, isError = false) {
  let buffer = '';
  stream.setEncoding('utf-8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      if (isError) console.error(`${prefix} ${line}`);
      else console.log(`${prefix} ${line}`);
    }
  });
  stream.on('end', () => {
    if (buffer.trim()) {
      if (isError) console.error(`${prefix} ${buffer}`);
      else console.log(`${prefix} ${buffer}`);
    }
  });
}

async function stopChild(child, timeoutMs = 2500) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    child.once('exit', finish);
    try {
      child.kill('SIGTERM');
    } catch {
      finish();
      return;
    }
    const timer = setTimeout(() => {
      if (child.exitCode !== null) {
        finish();
        return;
      }
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.once('exit', finish);
        killer.once('error', finish);
        return;
      }
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      finish();
    }, timeoutMs);
  });
}

async function waitForHealthOrExit(baseUrl, child, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Jarvis dev server exited prematurely (code ${child.exitCode}).`);
    }
    const res = await probeHealth(baseUrl, 1000);
    if (res.ok) return res.payload;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Jarvis dev server health check at ${baseUrl}/api/health.`);
}

async function main() {
  const electronBin = resolveElectronBinary();

  if (prodPreview) {
    console.log('[Jarvis Desktop] Launching Electron in local production mode...');
    const electronProc = spawn(electronBin, [ELECTRON_DIR], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        JARVIS_DESKTOP_DEV: '0',
      },
      stdio: 'inherit',
    });

    const handleSignal = () => {
      void stopChild(electronProc).then(() => process.exit(0));
    };
    process.once('SIGINT', handleSignal);
    process.once('SIGTERM', handleSignal);

    electronProc.once('exit', (code) => {
      process.exit(code ?? 0);
    });
    return;
  }

  const tsxCli = path.join(ROOT_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (!fs.existsSync(tsxCli)) {
    throw new Error('tsx not found in node_modules. Run "npm install" at project root first.');
  }

  const preferredPort = Number(process.env.JARVIS_DEV_PORT || 5173);
  const port = await findFreePort(preferredPort, '127.0.0.1');
  const devUrl = `http://127.0.0.1:${port}`;
  const desktopToken = crypto.randomBytes(32).toString('base64url');

  console.log(`[Jarvis Desktop] Starting backend + Vite HMR server on ${devUrl}...`);
  const backendProc = spawn(process.execPath, [tsxCli, path.join(ROOT_DIR, 'server.ts')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      JARVIS_HOST: '127.0.0.1',
      JARVIS_DESKTOP_BOOTSTRAP_TOKEN: desktopToken,
      NODE_ENV: 'development',
      JARVIS_DESKTOP_DEV: '1',
      DISABLE_HMR: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  prefixStream(backendProc.stdout, '[Backend/Vite]');
  prefixStream(backendProc.stderr, '[Backend/Vite]', true);

  let electronProc = null;
  let shuttingDown = false;

  const shutdownAll = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    await Promise.all([stopChild(electronProc), stopChild(backendProc)]);
    process.exit(exitCode);
  };

  process.once('SIGINT', () => void shutdownAll(0));
  process.once('SIGTERM', () => void shutdownAll(0));

  try {
    await waitForHealthOrExit(devUrl, backendProc, 30000);
    console.log(`[Jarvis Desktop] Backend & Vite HMR ready. Opening Jarvis window...`);

    electronProc = spawn(electronBin, [ELECTRON_DIR], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        JARVIS_DESKTOP_DEV: '1',
        JARVIS_DEV_URL: devUrl,
        JARVIS_DESKTOP_BOOTSTRAP_TOKEN: desktopToken,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    prefixStream(electronProc.stdout, '[Electron]');
    prefixStream(electronProc.stderr, '[Electron]', true);

    electronProc.once('exit', (code) => {
      if (!shuttingDown) {
        console.log('[Jarvis Desktop] Window closed. Shutting down local server...');
        void shutdownAll(code ?? 0);
      }
    });

    backendProc.once('exit', (code) => {
      if (!shuttingDown) {
        console.error(`[Jarvis Desktop] Backend/Vite exited unexpectedly (code ${code ?? 'null'}).`);
      }
    });
  } catch (err) {
    console.error(`[Jarvis Desktop] Startup failed: ${err instanceof Error ? err.message : String(err)}`);
    await shutdownAll(1);
  }
}

main().catch((err) => {
  console.error(`[Jarvis Desktop] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
