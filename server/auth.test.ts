import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import {
  AuthManager,
  PAIRING_TTL_MS,
  RateLimiter,
  SESSION_COOKIE_NAME,
  buildSessionCookieHeader,
  buildWindowsIcaclsArgs,
  generateSecureToken,
  hashPassphrase,
  isCookieCsrfAllowed,
  isLoopbackHost,
  normalizeIpAddress,
  resolveNetworkBinding,
  type DpapiProvider,
} from './auth';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not allocate free port')));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

function waitForHealth(baseUrl: string, timeoutMs = 15000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        if (res.ok) {
          resolve((await res.json()) as Record<string, unknown>);
          return;
        }
      } catch {
        // Server still starting
      }
      if (Date.now() >= deadline) {
        reject(new Error(`Timed out waiting for ${baseUrl}/api/health`));
        return;
      }
      setTimeout(() => void attempt(), 150);
    };
    void attempt();
  });
}

async function stopChild(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

interface SpawnedServer {
  child: ChildProcess;
  baseUrl: string;
  wsUrl: string;
  port: number;
  dataDir: string;
  logs: string[];
  cleanup: () => Promise<void>;
}

async function spawnTestServer(extraEnv: Record<string, string> = {}): Promise<SpawnedServer> {
  const port = await getFreePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-auth-test-'));
  const logs: string[] = [];
  const serverEntry = path.join(ROOT_DIR, 'dist-server', 'server.mjs');
  const useCompiled = fs.existsSync(serverEntry);
  const cmd = process.execPath;
  const args = useCompiled
    ? [serverEntry]
    : [path.join(ROOT_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(ROOT_DIR, 'server.ts')];

  const child = spawn(cmd, args, {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      JARVIS_DATA_DIR: dataDir,
      JARVIS_HOST: '127.0.0.1',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout?.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr?.on('data', (chunk) => logs.push(String(chunk)));

  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  await waitForHealth(baseUrl);

  return {
    child,
    baseUrl,
    wsUrl,
    port,
    dataDir,
    logs,
    cleanup: async () => {
      await stopChild(child);
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function attemptWsUpgrade(
  url: string,
  headers: Record<string, string> = {}
): Promise<{
  connected: boolean;
  statusCode?: number;
  firstMessage?: string;
  closeCode?: number;
  socket?: WebSocket;
}> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        ws.terminate();
        resolve({ connected: false });
      }
    }, 3000);

    ws.once('unexpected-response', (_req, res) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        res.resume();
        resolve({ connected: false, statusCode: res.statusCode });
      }
    });

    ws.once('open', () => {
      ws.once('message', (data) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({
            connected: true,
            firstMessage: String(data),
            socket: ws,
          });
        }
      });
    });

    ws.once('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ connected: false, closeCode: code });
      }
    });

    ws.once('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ connected: false });
      }
    });
  });
}

function extractSessionCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') || '';
  const match = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(raw);
  assert.ok(match && match[1], `Expected ${SESSION_COOKIE_NAME} cookie in Set-Cookie header: ${raw}`);
  return `${SESSION_COOKIE_NAME}=${match[1]}`;
}

test('network binding: defaults to 127.0.0.1 and requires explicit allowLanCompanion for LAN', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('::1'), true);
  assert.equal(isLoopbackHost('0.0.0.0'), false);
  assert.equal(isLoopbackHost('192.168.1.10'), false);

  const def = resolveNetworkBinding({
    configBindHost: '',
    allowLanCompanion: false,
    port: 3000,
  });
  assert.equal(def.host, '127.0.0.1');
  assert.equal(def.scope, 'loopback');
  assert.equal(def.lanEnabled, false);

  const blockedLan = resolveNetworkBinding({
    configBindHost: '0.0.0.0',
    allowLanCompanion: false,
    port: 3000,
  });
  assert.equal(blockedLan.host, '127.0.0.1');
  assert.equal(blockedLan.scope, 'loopback');
  assert.equal(blockedLan.source, 'fallback');
  assert.ok(blockedLan.warning && blockedLan.warning.includes('Allow LAN Companion'));

  const explicitLan = resolveNetworkBinding({
    configBindHost: '0.0.0.0',
    allowLanCompanion: true,
    port: 3000,
  });
  assert.equal(explicitLan.host, '0.0.0.0');
  assert.equal(explicitLan.scope, 'lan');
  assert.equal(explicitLan.lanEnabled, true);
  assert.ok(explicitLan.warning && explicitLan.warning.includes('0.0.0.0:3000'));

  const envOverride = resolveNetworkBinding({
    envHost: '192.168.1.25',
    configBindHost: '127.0.0.1',
    allowLanCompanion: false,
    port: 3000,
  });
  assert.equal(envOverride.host, '192.168.1.25');
  assert.equal(envOverride.scope, 'lan');
  assert.equal(envOverride.source, 'env');

  const invalidEnv = resolveNetworkBinding({
    envHost: 'not-a-valid-host!!',
    configBindHost: '0.0.0.0',
    allowLanCompanion: true,
    port: 3000,
  });
  assert.equal(invalidEnv.host, '127.0.0.1');
  assert.equal(invalidEnv.source, 'fallback');
});

test('auth unit: token hashing, expiry, revocation, pairing TTL pruning, lockout, and CSRF rules', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-auth-unit-'));
  let clock = Date.parse('2026-12-01T12:00:00.000Z');

  try {
    const auth = new AuthManager({
      configDir: tmpDir,
      ownerSessionTtlMs: 60_000,
      deviceSessionTtlMs: 120_000,
      pairingTtlMs: PAIRING_TTL_MS,
      now: () => clock,
    });

    assert.equal(auth.isSetupRequired(), true);
    const setup = auth.setupOwnerPassphrase('StrongPass!2026', '127.0.0.1');
    assert.equal(setup.ok, true);
    assert.equal(setup.statusCode, 201);
    assert.ok(setup.token);

    // Persisted store must never contain plaintext passphrase or session token
    const rawStore = fs.readFileSync(auth.storePath, 'utf-8');
    assert.equal(rawStore.includes('StrongPass!2026'), false);
    assert.equal(rawStore.includes(setup.token), false);

    // Setup locks once configured
    const secondSetup = auth.setupOwnerPassphrase('AnotherPass!2026', '127.0.0.1');
    assert.equal(secondSetup.ok, false);
    assert.equal(secondSetup.statusCode, 409);

    // Valid token before expiry
    const valid = auth.verifyToken(setup.token);
    assert.equal(valid.ok, true);

    // Expired token rejected after TTL
    clock += 61_000;
    const expired = auth.verifyToken(setup.token);
    assert.equal(expired.ok, false);
    assert.equal(expired.code, 'SESSION_EXPIRED');

    // Pairing session expires and prunes automatically after 2 minutes
    const pair = auth.createPairingSession({
      hostHint: 'http://127.0.0.1:3000',
      networkMode: 'local-wifi',
    });
    assert.equal(auth.getActivePairingCount(), 1);
    clock += PAIRING_TTL_MS + 1000;
    const pruned = auth.pruneExpired();
    assert.equal(pruned.removedPairing, 1);
    assert.equal(auth.getActivePairingCount(), 0);

    const lateComplete = auth.completePairingSession({
      code: pair.code,
      clientIp: '127.0.0.1',
      deviceKey: 'pixel',
      deviceId: 'dev-late',
      deviceLabel: 'Pixel',
    });
    assert.equal(lateComplete.ok, false);
    assert.equal(lateComplete.statusCode, 401);

    // Pairing session locks & deletes after 5 wrong attempts for the same token
    const activePair = auth.createPairingSession({
      hostHint: 'http://127.0.0.1:3000',
      networkMode: 'local-wifi',
    });
    for (let i = 0; i < 4; i++) {
      const bad = auth.completePairingSession({
        token: activePair.token,
        code: '000000',
        clientIp: '10.0.0.50',
        deviceKey: 'attacker',
        deviceId: `dev-bad-${i}`,
        deviceLabel: 'Attacker',
      });
      assert.equal(bad.ok, false);
      assert.equal(bad.statusCode, 401);
    }
    const fifth = auth.completePairingSession({
      token: activePair.token,
      code: '000000',
      clientIp: '10.0.0.50',
      deviceKey: 'attacker',
      deviceId: 'dev-bad-5',
      deviceLabel: 'Attacker',
    });
    assert.equal(fifth.ok, false);
    assert.equal(fifth.statusCode, 429);
    assert.ok((fifth.retryAfterSeconds ?? 0) > 0);
    assert.equal(auth.getActivePairingCount(), 0);

    // RateLimiter exponential backoff check
    const limiter = new RateLimiter({ maxAttempts: 2, baseLockoutMs: 10_000, maxLockoutMs: 60_000 });
    limiter.recordFailure('ip:1', clock);
    const wave1 = limiter.recordFailure('ip:1', clock);
    assert.equal(wave1.allowed, false);
    assert.equal(wave1.retryAfterSeconds, 10);
    clock += 11_000;
    limiter.recordFailure('ip:1', clock);
    const wave2 = limiter.recordFailure('ip:1', clock);
    assert.equal(wave2.allowed, false);
    assert.equal(wave2.retryAfterSeconds, 20);

    // Cookie CSRF checks
    const makeReq = (method: string, headers: Record<string, string>) =>
      ({ method, headers, socket: {} }) as unknown as http.IncomingMessage;
    assert.equal(isCookieCsrfAllowed(makeReq('GET', { host: '127.0.0.1:3000' }), false), true);
    assert.equal(isCookieCsrfAllowed(makeReq('POST', { host: '127.0.0.1:3000' }), false), false);
    assert.equal(
      isCookieCsrfAllowed(
        makeReq('POST', { host: '127.0.0.1:3000', origin: 'https://evil.example' }),
        false
      ),
      false
    );
    assert.equal(
      isCookieCsrfAllowed(
        makeReq('POST', { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }),
        false
      ),
      true
    );
    assert.equal(
      isCookieCsrfAllowed(
        makeReq('POST', { host: '127.0.0.1:3000', 'x-requested-with': 'JarvisClient' }),
        false
      ),
      true
    );
    assert.equal(
      isCookieCsrfAllowed(
        makeReq('GET', { host: '127.0.0.1:3000', origin: 'https://evil.example' }),
        true
      ),
      false
    );
    assert.equal(
      isCookieCsrfAllowed(
        makeReq('GET', { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }),
        true
      ),
      true
    );

    const cookieHttp = buildSessionCookieHeader('abc', 60, false);
    assert.match(cookieHttp, /HttpOnly/);
    assert.match(cookieHttp, /SameSite=Strict/);
    const cookieHttps = buildSessionCookieHeader('abc', 60, true);
    assert.match(cookieHttps, /Secure/);
    assert.match(cookieHttps, /SameSite=None/);
    assert.match(cookieHttps, /Partitioned/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('http & ws integration: enforces authentication, CSRF, pairing, camera proxy, revocation, and lockout', async () => {
  const desktopToken = generateSecureToken(32);
  const srv = await spawnTestServer({
    JARVIS_DESKTOP_BOOTSTRAP_TOKEN: desktopToken,
  });

  try {
    // 1. Verify server bound to 127.0.0.1 loopback by default
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(health.ok, true);
    assert.equal(health.authRequired, true);
    assert.equal(health.bindScope, 'loopback');

    const statusUnauthRes = await fetch(`${srv.baseUrl}/api/auth/status`);
    assert.equal(statusUnauthRes.status, 200);
    const statusUnauth = (await statusUnauthRes.json()) as Record<string, unknown>;
    assert.equal(statusUnauth.authenticated, false);
    assert.equal(statusUnauth.setupRequired, true);
    assert.equal(statusUnauth.bindScope, 'loopback');

    // 2. Protected HTTP endpoints return 401 without credentials
    for (const protectedPath of [
      '/api/state',
      '/api/config',
      '/api/config/secrets',
      '/api/printers',
      '/api/printers/any-id/camera',
      '/api/memory/overview',
    ]) {
      const res = await fetch(`${srv.baseUrl}${protectedPath}`);
      assert.equal(res.status, 401, `Expected 401 for unauthenticated GET ${protectedPath}`);
    }
    const unauthPairInit = await fetch(`${srv.baseUrl}/api/devices/pair/init`, { method: 'POST' });
    assert.equal(unauthPairInit.status, 401);

    // 3. Invalid tokens and query-param tokens return 401
    const badBearer = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Authorization: 'Bearer totally-invalid-token-value' },
    });
    assert.equal(badBearer.status, 401);

    const queryToken = await fetch(
      `${srv.baseUrl}/api/state?token=${encodeURIComponent(desktopToken)}`
    );
    assert.equal(queryToken.status, 401);

    // 4. Desktop bootstrap token authenticates HTTP and WS, and is NOT written plaintext to disk
    const desktopStateRes = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${desktopToken}` },
    });
    assert.equal(desktopStateRes.status, 200);

    const desktopConfigRes = await fetch(`${srv.baseUrl}/api/config`, {
      headers: { Authorization: `Bearer ${desktopToken}` },
    });
    assert.equal(desktopConfigRes.status, 200);
    const configSnap = (await desktopConfigRes.json()) as {
      networkRuntime?: { effectiveHost: string; scope: string; lanEnabled: boolean };
    };
    assert.equal(configSnap.networkRuntime?.effectiveHost, '127.0.0.1');
    assert.equal(configSnap.networkRuntime?.scope, 'loopback');
    assert.equal(configSnap.networkRuntime?.lanEnabled, false);

    // 5. Unauthorized WebSocket upgrade rejected with 401 (including ?token= query param)
    const wsNoAuth = await attemptWsUpgrade(srv.wsUrl);
    assert.equal(wsNoAuth.connected, false);
    assert.equal(wsNoAuth.statusCode, 401);

    const wsQueryAuth = await attemptWsUpgrade(`${srv.wsUrl}?token=${encodeURIComponent(desktopToken)}`);
    assert.equal(wsQueryAuth.connected, false);
    assert.equal(wsQueryAuth.statusCode, 401);

    const wsCrossOrigin = await attemptWsUpgrade(srv.wsUrl, {
      Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(desktopToken)}`,
      Origin: 'https://evil.example',
    });
    assert.equal(wsCrossOrigin.connected, false);
    assert.equal(wsCrossOrigin.statusCode, 403);

    // 6. Owner setup sets HttpOnly cookie, locks second setup with 409
    const setupRes = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Jarvis-Token-Response': 'bearer',
      },
      body: JSON.stringify({ passphrase: 'UnitTestOwnerPassword#99' }),
    });
    assert.equal(setupRes.status, 201);
    const ownerCookie = extractSessionCookie(setupRes);
    const setupSetCookie = setupRes.headers.get('set-cookie') || '';
    assert.match(setupSetCookie, /HttpOnly/i);
    const setupBody = (await setupRes.json()) as { ok: boolean; sessionToken?: string };
    assert.equal(setupBody.ok, true);
    assert.ok(setupBody.sessionToken);

    const dupSetupRes = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: 'SecondPassword#99' }),
    });
    assert.equal(dupSetupRes.status, 409);

    // Verify cookie auth works on protected routes and camera proxy route reaches handler (404 vs 401)
    const camUnauth = await fetch(`${srv.baseUrl}/api/printers/missing-printer/camera`);
    assert.equal(camUnauth.status, 401);
    const camQueryTok = await fetch(
      `${srv.baseUrl}/api/printers/missing-printer/camera?token=${encodeURIComponent(setupBody.sessionToken)}`
    );
    assert.equal(camQueryTok.status, 401);
    const camAuth = await fetch(`${srv.baseUrl}/api/printers/missing-printer/camera`, {
      headers: { Cookie: ownerCookie },
    });
    assert.equal(camAuth.status, 404);

    // Cookie mutation without CSRF header/Origin is rejected with 403
    const csrfReject = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ title: 'Should fail CSRF' }),
    });
    assert.equal(csrfReject.status, 403);

    const csrfAllow = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        'X-Requested-With': 'JarvisClient',
      },
      body: JSON.stringify({ title: 'CSRF protected task' }),
    });
    assert.equal(csrfAllow.status, 201);

    // 7. Device pairing flow (2-min TTL, no plaintext code in audit log, single-use, revocation disconnects WS)
    const initRes = await fetch(`${srv.baseUrl}/api/devices/pair/init`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${setupBody.sessionToken}`,
      },
      body: JSON.stringify({ networkMode: 'local-wifi' }),
    });
    assert.equal(initRes.status, 200);
    const pairSession = (await initRes.json()) as {
      pairingId: string;
      token: string;
      code: string;
      expiresAt: string;
    };
    const ttlRemainingMs = Date.parse(pairSession.expiresAt) - Date.now();
    assert.ok(ttlRemainingMs > 0 && ttlRemainingMs <= PAIRING_TTL_MS + 5000);

    const completeRes = await fetch(`${srv.baseUrl}/api/devices/pair/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: pairSession.code,
        name: 'Test Android',
        model: 'Pixel 9',
      }),
    });
    assert.equal(completeRes.status, 201);
    const completeBody = (await completeRes.json()) as {
      device: { id: string; ipAddress: string };
      sessionToken: string;
    };
    assert.ok(completeBody.sessionToken);
    assert.ok(completeBody.device.ipAddress.includes('127.0.0.1'));

    // Reusing pairing code fails
    const reuseRes = await fetch(`${srv.baseUrl}/api/devices/pair/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairSession.code, name: 'Replay Device' }),
    });
    assert.equal(reuseRes.status, 401);

    // Device token cannot mint new pairing sessions (403)
    const deviceMint = await fetch(`${srv.baseUrl}/api/devices/pair/init`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${completeBody.sessionToken}` },
    });
    assert.equal(deviceMint.status, 403);

    // Device token authenticates WS upgrade and receives state:sync
    const deviceWs = await attemptWsUpgrade(srv.wsUrl, {
      Authorization: `Bearer ${completeBody.sessionToken}`,
    });
    assert.equal(deviceWs.connected, true);
    assert.ok(deviceWs.firstMessage && deviceWs.firstMessage.includes('state:sync'));

    // Revoking device immediately invalidates token (401) and closes active WS with 4401
    const closedPromise = new Promise<number>((resolve) => {
      deviceWs.socket?.once('close', (code) => resolve(code));
    });
    const delRes = await fetch(`${srv.baseUrl}/api/devices/${completeBody.device.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${setupBody.sessionToken}` },
    });
    assert.equal(delRes.status, 200);
    const closedCode = await closedPromise;
    assert.equal(closedCode, 4401);

    const revokedHttp = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${completeBody.sessionToken}` },
    });
    assert.equal(revokedHttp.status, 401);

    // 8. Check no plaintext tokens, passphrase, or pairing code leaked to disk or logs
    const authStorePath = path.join(srv.dataDir, 'config', 'auth-store.json');
    const authStoreRaw = fs.readFileSync(authStorePath, 'utf-8');
    assert.equal(authStoreRaw.includes('UnitTestOwnerPassword#99'), false);
    assert.equal(authStoreRaw.includes(setupBody.sessionToken), false);
    assert.equal(authStoreRaw.includes(completeBody.sessionToken), false);
    assert.equal(authStoreRaw.includes(desktopToken), false);

    const jarvisStorePath = path.join(srv.dataDir, 'openjarvis-store.json');
    if (fs.existsSync(jarvisStorePath)) {
      const storeRaw = fs.readFileSync(jarvisStorePath, 'utf-8');
      assert.equal(storeRaw.includes(pairSession.code), false);
      assert.equal(storeRaw.includes(completeBody.sessionToken), false);
    }
    const allLogs = srv.logs.join('\n');
    assert.equal(allLogs.includes(desktopToken), false);
    assert.equal(allLogs.includes(pairSession.code), false);
    assert.equal(allLogs.includes('UnitTestOwnerPassword#99'), false);

    // 9. Repeated invalid pairing attempts trigger 429 lockout with Retry-After
    let lastStatus = 0;
    let retryAfter = '';
    for (let i = 0; i < 6; i++) {
      const res = await fetch(`${srv.baseUrl}/api/devices/pair/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: '999999', name: 'BruteForce', model: 'Bot' }),
      });
      lastStatus = res.status;
      retryAfter = res.headers.get('retry-after') || '';
      if (lastStatus === 429) break;
    }
    assert.equal(lastStatus, 429);
    assert.ok(Number(retryAfter) > 0, `Expected Retry-After header > 0, got "${retryAfter}"`);

    // 10. Repeated invalid logins trigger 429 lockout with Retry-After
    let loginStatus = 0;
    let loginRetryAfter = '';
    for (let i = 0; i < 6; i++) {
      const res = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'wrong-password' }),
      });
      loginStatus = res.status;
      loginRetryAfter = res.headers.get('retry-after') || '';
      if (loginStatus === 429) break;
    }
    assert.equal(loginStatus, 429);
    assert.ok(Number(loginRetryAfter) > 0, `Expected Retry-After header > 0, got "${loginRetryAfter}"`);
  } finally {
    await srv.cleanup();
  }
});

test('env-password mode: LAN-flagged config enforces auth with JARVIS_ADMIN_PASSWORD', async () => {
  const srv = await spawnTestServer({
    JARVIS_ADMIN_PASSWORD: 'EnvAdminPassword!2026',
  });
  try {
    // Write a config requesting allowLanCompanion + 0.0.0.0 without JARVIS_HOST override in a separate unit check;
    // here verify env-password mode never requires setup and rejects unauthenticated requests.
    const statusRes = await fetch(`${srv.baseUrl}/api/auth/status`);
    const status = (await statusRes.json()) as { setupRequired: boolean; authMode: string };
    assert.equal(status.setupRequired, false);
    assert.equal(status.authMode, 'env-password');

    const unauth = await fetch(`${srv.baseUrl}/api/state`);
    assert.equal(unauth.status, 401);

    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: 'EnvAdminPassword!2026' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractSessionCookie(loginRes);

    const authState = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Cookie: cookie },
    });
    assert.equal(authState.status, 200);

    // Same-origin WS upgrade via cookie succeeds
    const wsRes = await attemptWsUpgrade(srv.wsUrl, {
      Cookie: cookie,
      Origin: srv.baseUrl,
    });
    assert.equal(wsRes.connected, true);
    wsRes.socket?.close();

    // Logout revokes cookie session
    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Requested-With': 'JarvisClient' },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Cookie: cookie },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await srv.cleanup();
  }
});

test('first-run setup security: restricts to direct loopback or desktop bootstrap, blocks LAN/proxy, prevents concurrent setup', async () => {
  // Unit checks for canPerformFirstRunSetup across loopback, LAN, proxy headers, and desktop bootstrap
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-setup-unit-'));
  const desktopToken = generateSecureToken(32);
  try {
    const auth = new AuthManager({
      configDir: tmpDir,
      desktopBootstrapToken: desktopToken,
    });
    const makeMockReq = (remoteAddress: string, headers: Record<string, string> = {}) =>
      ({
        method: 'POST',
        headers,
        socket: { remoteAddress },
      }) as unknown as http.IncomingMessage;

    assert.deepEqual(auth.canPerformFirstRunSetup(makeMockReq('127.0.0.1')), {
      allowed: true,
      via: 'loopback',
    });
    assert.deepEqual(auth.canPerformFirstRunSetup(makeMockReq('::ffff:127.0.0.1')), {
      allowed: true,
      via: 'loopback',
    });
    assert.equal(auth.canPerformFirstRunSetup(makeMockReq('192.168.1.42')).allowed, false);
    assert.equal(
      auth.canPerformFirstRunSetup(makeMockReq('127.0.0.1', { 'x-forwarded-for': '192.168.1.42' })).allowed,
      false
    );
    assert.equal(
      auth.canPerformFirstRunSetup(makeMockReq('127.0.0.1', { forwarded: 'for=192.168.1.42' })).allowed,
      false
    );
    assert.equal(
      auth.canPerformFirstRunSetup(makeMockReq('127.0.0.1', { 'x-real-ip': '10.0.0.5' })).allowed,
      false
    );
    assert.deepEqual(
      auth.canPerformFirstRunSetup(
        makeMockReq('192.168.1.42', {
          'x-forwarded-for': '192.168.1.42',
          authorization: `Bearer ${desktopToken}`,
        })
      ),
      { allowed: true, via: 'desktop' }
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Live HTTP checks: proxied rejection, audit log, and concurrent setup race
  const srv = await spawnTestServer({ JARVIS_DESKTOP_BOOTSTRAP_TOKEN: desktopToken });
  try {
    const directStatus = (await (await fetch(`${srv.baseUrl}/api/auth/status`)).json()) as {
      setupRequired: boolean;
      setupAllowed: boolean;
    };
    assert.equal(directStatus.setupRequired, true);
    assert.equal(directStatus.setupAllowed, true);

    const proxyHeaders: Array<Record<string, string>> = [
      { 'X-Forwarded-For': '192.168.1.42' },
      { Forwarded: 'for=192.168.1.42' },
      { 'X-Real-IP': '10.0.0.9' },
    ];
    for (const proxyHeader of proxyHeaders) {
      const pStatus = (await (
        await fetch(`${srv.baseUrl}/api/auth/status`, { headers: proxyHeader })
      ).json()) as { setupAllowed: boolean };
      assert.equal(pStatus.setupAllowed, false);

      const blockedSetup = await fetch(`${srv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...proxyHeader },
        body: JSON.stringify({ passphrase: 'RemoteAttackerPass#1' }),
      });
      assert.equal(blockedSetup.status, 403);
    }

    // Still unconfigured after blocked proxied setup attempts
    const stillUnconfigured = (await (await fetch(`${srv.baseUrl}/api/auth/status`)).json()) as {
      setupRequired: boolean;
    };
    assert.equal(stillUnconfigured.setupRequired, true);

    // Concurrent local setup attempts: exactly 1 succeeds (201) and 4 conflict (409)
    const concurrentResults = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        fetch(`${srv.baseUrl}/api/auth/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase: `ConcurrentPass#${idx}234` }),
        })
      )
    );
    const statuses = concurrentResults.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409, 409, 409, 409]);

    // Repeated setup stays locked with 409
    const repeatRes = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: 'RepeatAttempt#999' }),
    });
    assert.equal(repeatRes.status, 409);

    // Verify blocked setup audit entries were recorded
    const stateRes = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${desktopToken}` },
    });
    assert.equal(stateRes.status, 200);
    const stateJson = (await stateRes.json()) as {
      auditLog?: Array<{ action: string; outcome: string; detail: string }>;
    };
    assert.ok(
      (stateJson.auditLog || []).some(
        (entry) => entry.action === 'auth_owner_setup_blocked' && entry.outcome === 'blocked'
      )
    );
  } finally {
    await srv.cleanup();
  }

  // Live desktop bootstrap setup succeeds even when forwarding headers are present
  const srvDesktop = await spawnTestServer({ JARVIS_DESKTOP_BOOTSTRAP_TOKEN: desktopToken });
  try {
    const res = await fetch(`${srvDesktop.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${desktopToken}`,
        'X-Forwarded-For': '192.168.1.50',
      },
      body: JSON.stringify({ passphrase: 'DesktopBootstrapPass#2026' }),
    });
    assert.equal(res.status, 201);
    const stateRes = await fetch(`${srvDesktop.baseUrl}/api/state`, {
      headers: { Authorization: `Bearer ${desktopToken}` },
    });
    const stateJson = (await stateRes.json()) as {
      auditLog?: Array<{ action: string; detail: string }>;
    };
    assert.ok(
      (stateJson.auditLog || []).some(
        (entry) => entry.action === 'auth_owner_setup' && entry.detail.includes('via desktop')
      )
    );
  } finally {
    await srvDesktop.cleanup();
  }
});

test('websocket origin validation: strict same-origin for cookies, Bearer path preserved, revoked/expired rejected', async () => {
  const srv = await spawnTestServer();
  try {
    const setupRes = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Jarvis-Token-Response': 'bearer',
      },
      body: JSON.stringify({ passphrase: 'WsOriginTestPass#2026' }),
    });
    assert.equal(setupRes.status, 201);
    const cookie = extractSessionCookie(setupRes);
    const { sessionToken } = (await setupRes.json()) as { sessionToken: string };
    assert.ok(sessionToken);

    // Cookie WS upgrades without Origin, with null, malformed, wrong scheme, or cross-origin MUST fail with 403
    const invalidOriginCases: Array<{ label: string; headers: Record<string, string> }> = [
      { label: 'missing Origin', headers: { Cookie: cookie } },
      { label: 'null Origin', headers: { Cookie: cookie, Origin: 'null' } },
      { label: 'malformed Origin', headers: { Cookie: cookie, Origin: 'not-a-valid-url' } },
      {
        label: 'wrong scheme Origin',
        headers: { Cookie: cookie, Origin: `https://127.0.0.1:${srv.port}` },
      },
      {
        label: 'cross-origin Origin',
        headers: { Cookie: cookie, Origin: 'https://evil.example' },
      },
    ];
    for (const testCase of invalidOriginCases) {
      const attempt = await attemptWsUpgrade(srv.wsUrl, testCase.headers);
      assert.equal(attempt.connected, false, `Expected WS reject for ${testCase.label}`);
      assert.equal(attempt.statusCode, 403, `Expected 403 for ${testCase.label}`);
    }

    // Valid same-origin cookie WS upgrade succeeds
    const validCookieWs = await attemptWsUpgrade(srv.wsUrl, {
      Cookie: cookie,
      Origin: srv.baseUrl,
    });
    assert.equal(validCookieWs.connected, true);
    assert.ok(validCookieWs.firstMessage && validCookieWs.firstMessage.includes('state:sync'));
    validCookieWs.socket?.close();

    // Native Bearer-token WS upgrade succeeds without an Origin header
    const bearerWs = await attemptWsUpgrade(srv.wsUrl, {
      Authorization: `Bearer ${sessionToken}`,
    });
    assert.equal(bearerWs.connected, true);
    assert.ok(bearerWs.firstMessage && bearerWs.firstMessage.includes('state:sync'));
    bearerWs.socket?.close();

    // Revoked session (after logout) cannot reconnect via cookie or Bearer
    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: srv.baseUrl },
    });
    assert.equal(logoutRes.status, 200);

    const revokedCookieWs = await attemptWsUpgrade(srv.wsUrl, {
      Cookie: cookie,
      Origin: srv.baseUrl,
    });
    assert.equal(revokedCookieWs.connected, false);
    assert.equal(revokedCookieWs.statusCode, 401);

    const revokedBearerWs = await attemptWsUpgrade(srv.wsUrl, {
      Authorization: `Bearer ${sessionToken}`,
    });
    assert.equal(revokedBearerWs.connected, false);
    assert.equal(revokedBearerWs.statusCode, 401);
  } finally {
    await srv.cleanup();
  }

  // Expired session persisted in auth-store.json cannot connect over WS
  const expiredDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-expired-ws-'));
  const expiredToken = generateSecureToken(32);
  try {
    const configDir = path.join(expiredDataDir, 'config');
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const cred = hashPassphrase('ExpiredOwnerPass#2026');
    const nowIso = new Date().toISOString();
    const expiredIso = new Date(Date.now() - 60_000).toISOString();
    const tokenHash = (await import('node:crypto'))
      .createHash('sha256')
      .update(expiredToken, 'utf8')
      .digest('hex');
    fs.writeFileSync(
      path.join(configDir, 'auth-store.json'),
      JSON.stringify(
        {
          version: 1,
          ownerCredential: { ...cred, createdAt: nowIso },
          sessions: [
            {
              id: 'sess-expired-test',
              kind: 'owner',
              deviceId: null,
              label: 'Expired Owner',
              tokenHash,
              fingerprint: tokenHash.slice(0, 16),
              createdAt: expiredIso,
              expiresAt: expiredIso,
              lastUsedAt: expiredIso,
              revokedAt: null,
            },
          ],
        },
        null,
        2
      ),
      { mode: 0o600 }
    );
    const srvExpired = await spawnTestServer({ JARVIS_DATA_DIR: expiredDataDir });
    try {
      const wsExpired = await attemptWsUpgrade(srvExpired.wsUrl, {
        Authorization: `Bearer ${expiredToken}`,
      });
      assert.equal(wsExpired.connected, false);
      assert.equal(wsExpired.statusCode, 401);
    } finally {
      await srvExpired.cleanup();
    }
  } finally {
    fs.rmSync(expiredDataDir, { recursive: true, force: true });
  }
});

test('storage protection: POSIX permissions, Windows icacls args, DPAPI v2 envelope, v1 compat, fail-closed corruption & rollback', async () => {
  // 1. Windows icacls argument construction & strict SID validation
  const sid = 'S-1-5-21-3623811015-3361044348-30300820-1013';
  const fileArgs = buildWindowsIcaclsArgs('/tmp/auth-store.json', sid, false);
  assert.equal(fileArgs[1], '/inheritance:r');
  assert.equal(fileArgs[2], '/grant:r');
  assert.equal(fileArgs[3], `*${sid}:(F)`);
  const dirArgs = buildWindowsIcaclsArgs('/tmp/config', sid, true);
  assert.equal(dirArgs[3], `*${sid}:(OI)(CI)(F)`);
  assert.throws(() => buildWindowsIcaclsArgs('/tmp/auth-store.json', 'not-a-sid', false));
  assert.throws(() => buildWindowsIcaclsArgs('/tmp/auth-store.json', `foo ${sid} bar`, false));
  assert.throws(() => buildWindowsIcaclsArgs('/tmp/auth-store.json', `${sid};whoami`, false));

  // 2. POSIX 0o600 file permissions after setup
  const posixDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-posix-acl-'));
  try {
    const auth = new AuthManager({ configDir: posixDir });
    const res = auth.setupOwnerPassphrase('PosixPermPass#2026', '127.0.0.1');
    assert.equal(res.ok, true);
    if (process.platform !== 'win32') {
      const mode = fs.statSync(auth.storePath).mode & 0o777;
      assert.equal(mode, 0o600);
    }
  } finally {
    fs.rmSync(posixDir, { recursive: true, force: true });
  }

  // 3. Mock DPAPI v2 envelope round-trip + fail-closed when unavailable or unprotect fails
  const dpapiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-dpapi-unit-'));
  const makeMockDpapi = (mode: 'ok' | 'unavailable' | 'throw'): DpapiProvider => ({
    available: () => mode !== 'unavailable',
    protect: (b64: string) => {
      if (mode === 'throw') throw new Error('DPAPI protect failure');
      return `DPAPI:${Buffer.from(b64, 'utf8').reverse().toString('base64')}`;
    },
    unprotect: (wrapped: string) => {
      if (mode === 'throw') throw new Error('DPAPI unprotect failure');
      if (!wrapped.startsWith('DPAPI:')) throw new Error('Invalid DPAPI payload');
      const rev = Buffer.from(wrapped.slice('DPAPI:'.length), 'base64');
      return Buffer.from(rev).reverse().toString('utf8');
    },
  });
  try {
    const auth1 = new AuthManager({ configDir: dpapiDir, dpapi: makeMockDpapi('ok') });
    const setup = auth1.setupOwnerPassphrase('DpapiSecret#2026', '127.0.0.1');
    assert.equal(setup.ok, true);
    const envelopeRaw = fs.readFileSync(auth1.storePath, 'utf-8');
    const envelope = JSON.parse(envelopeRaw) as { version: number; protection: string; payload: string };
    assert.equal(envelope.version, 2);
    assert.equal(envelope.protection, 'dpapi-current-user');
    assert.equal(envelopeRaw.includes('ownerCredential'), false);

    // Reload with working DPAPI succeeds
    const auth2 = new AuthManager({ configDir: dpapiDir, dpapi: makeMockDpapi('ok') });
    assert.equal(auth2.getStoreStatus(), 'ok');
    assert.equal(auth2.verifyToken(setup.token!).ok, true);

    // Reload with unavailable DPAPI fails closed and preserves file bytes
    const authUnavail = new AuthManager({ configDir: dpapiDir, dpapi: makeMockDpapi('unavailable') });
    assert.equal(authUnavail.getStoreStatus(), 'dpapi_unavailable');
    assert.equal(authUnavail.isSetupRequired(), false);
    assert.equal(authUnavail.getAuthMode(), 'store-error');
    assert.equal(authUnavail.setupOwnerPassphrase('ResetPass#2026', '127.0.0.1').statusCode, 503);
    assert.equal(authUnavail.loginWithPassphrase('DpapiSecret#2026', '127.0.0.1').statusCode, 503);
    assert.equal(fs.readFileSync(auth1.storePath, 'utf-8'), envelopeRaw);

    // Reload when DPAPI unprotect throws fails closed and preserves file bytes
    const authThrow = new AuthManager({ configDir: dpapiDir, dpapi: makeMockDpapi('throw') });
    assert.equal(authThrow.getStoreStatus(), 'dpapi_unavailable');
    assert.equal(authThrow.isSetupRequired(), false);
    assert.equal(fs.readFileSync(auth1.storePath, 'utf-8'), envelopeRaw);
  } finally {
    fs.rmSync(dpapiDir, { recursive: true, force: true });
  }

  // 4. Backward compatibility: v1 store loads cleanly and upgrades to v2 on write when DPAPI is available
  const compatDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-v1-compat-'));
  try {
    const cred = hashPassphrase('LegacyV1Pass#2026');
    fs.writeFileSync(
      path.join(compatDir, 'auth-store.json'),
      JSON.stringify({ version: 1, ownerCredential: { ...cred, createdAt: new Date().toISOString() }, sessions: [] }),
      { mode: 0o600 }
    );
    const upgraded = new AuthManager({ configDir: compatDir, dpapi: makeMockDpapi('ok') });
    assert.equal(upgraded.getStoreStatus(), 'ok');
    const login = upgraded.loginWithPassphrase('LegacyV1Pass#2026', '127.0.0.1');
    assert.equal(login.ok, true);
    const onDisk = JSON.parse(fs.readFileSync(upgraded.storePath, 'utf-8')) as { version: number; protection?: string };
    assert.equal(onDisk.version, 2);
    assert.equal(onDisk.protection, 'dpapi-current-user');
  } finally {
    fs.rmSync(compatDir, { recursive: true, force: true });
  }

  // 5. Corruption matrix: never resets auth and never overwrites damaged store
  const corruptCases: Array<{ label: string; content: string }> = [
    { label: 'invalid JSON', content: '{not-valid-json' },
    { label: 'wrong version', content: JSON.stringify({ version: 99, ownerCredential: null, sessions: [] }) },
    {
      label: 'malformed ownerCredential',
      content: JSON.stringify({ version: 1, ownerCredential: { salt: 'short', hash: 'bad' }, sessions: [] }),
    },
    {
      label: 'malformed session record',
      content: JSON.stringify({ version: 1, ownerCredential: null, sessions: [{ id: 's1', kind: 'admin' }] }),
    },
  ];
  for (const c of corruptCases) {
    const cDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-corrupt-'));
    try {
      const storeFile = path.join(cDir, 'auth-store.json');
      fs.writeFileSync(storeFile, c.content, { mode: 0o600 });
      const auth = new AuthManager({ configDir: cDir });
      assert.equal(auth.getStoreStatus(), 'corrupt', `Expected corrupt for ${c.label}`);
      assert.equal(auth.isSetupRequired(), false, `Must not reset auth for ${c.label}`);
      assert.equal(auth.getAuthMode(), 'store-error', `Expected store-error for ${c.label}`);
      assert.equal(auth.setupOwnerPassphrase('ResetAttempt#2026', '127.0.0.1').statusCode, 503);
      assert.equal(auth.loginWithPassphrase('AnyPass#2026', '127.0.0.1').statusCode, 503);
      assert.equal(fs.readFileSync(storeFile, 'utf-8'), c.content, `Damaged file overwritten for ${c.label}`);
    } finally {
      fs.rmSync(cDir, { recursive: true, force: true });
    }
  }

  // 6. Rollback safety: failed persist() during setup/createSession leaves no phantom state in memory
  const rollbackDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rollback-'));
  try {
    let failWrites = true;
    const auth = new AuthManager({
      configDir: rollbackDir,
      aclApplier: (_target, isDir) => {
        if (!isDir && failWrites) {
          throw new Error('Simulated ACL failure');
        }
        return { ok: true, applied: true };
      },
    });
    const failedSetup = auth.setupOwnerPassphrase('RollbackPass#2026', '127.0.0.1');
    assert.equal(failedSetup.ok, false);
    assert.equal(failedSetup.statusCode, 503);
    assert.equal(auth.isSetupRequired(), true);
    assert.equal(fs.existsSync(auth.storePath), false);

    failWrites = false;
    const okSetup = auth.setupOwnerPassphrase('RollbackPass#2026', '127.0.0.1');
    assert.equal(okSetup.ok, true);
    failWrites = true;
    assert.throws(() => auth.createSession({ kind: 'owner', label: 'Should rollback' }));
    assert.equal(auth.loginWithPassphrase('RollbackPass#2026', '127.0.0.1').statusCode, 503);
  } finally {
    fs.rmSync(rollbackDir, { recursive: true, force: true });
  }

  // 7. Live HTTP server with pre-seeded corrupt auth-store.json fails closed
  const corruptDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-live-corrupt-'));
  try {
    const configDir = path.join(corruptDataDir, 'config');
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const corruptFile = path.join(configDir, 'auth-store.json');
    const corruptContent = '{"version":1,"corrupt":true';
    fs.writeFileSync(corruptFile, corruptContent, { mode: 0o600 });

    const srv = await spawnTestServer({ JARVIS_DATA_DIR: corruptDataDir });
    try {
      const status = (await (await fetch(`${srv.baseUrl}/api/auth/status`)).json()) as {
        authMode: string;
        storeHealthy: boolean;
        setupRequired: boolean;
      };
      assert.equal(status.authMode, 'store-error');
      assert.equal(status.storeHealthy, false);
      assert.equal(status.setupRequired, false);

      const setupRes = await fetch(`${srv.baseUrl}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'OverwriteAttempt#2026' }),
      });
      assert.equal(setupRes.status, 503);
      assert.equal(fs.readFileSync(corruptFile, 'utf-8'), corruptContent);
    } finally {
      await srv.cleanup();
    }
  } finally {
    fs.rmSync(corruptDataDir, { recursive: true, force: true });
  }
});

test('general hardening regressions: device RBAC, CSRF origin override, logout cookie safety, IPv4-mapped IPv6 normalization', async () => {
  // IPv4-mapped IPv6 normalization keeps login lockout in one bucket
  assert.equal(normalizeIpAddress('::ffff:127.0.0.1'), '127.0.0.1');
  const normDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-norm-ip-'));
  try {
    const auth = new AuthManager({ configDir: normDir });
    assert.equal(auth.setupOwnerPassphrase('NormIpOwner#2026', '127.0.0.1').ok, true);
    const ips = ['::ffff:10.0.0.9', '10.0.0.9', '::ffff:10.0.0.9', '10.0.0.9', '::ffff:10.0.0.9'];
    const statuses = ips.map((ip) => auth.loginWithPassphrase('wrong-pass', ip).statusCode);
    assert.deepEqual(statuses, [401, 401, 401, 401, 429]);
  } finally {
    fs.rmSync(normDir, { recursive: true, force: true });
  }

  const srv = await spawnTestServer();
  try {
    const setupRes = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Jarvis-Token-Response': 'bearer',
      },
      body: JSON.stringify({ passphrase: 'RbacOwnerPass#2026' }),
    });
    assert.equal(setupRes.status, 201);
    const ownerCookie = extractSessionCookie(setupRes);
    const { sessionToken: ownerToken } = (await setupRes.json()) as { sessionToken: string };

    // Cross-origin HTTP mutation with Origin + X-Requested-With: JarvisClient MUST still be rejected (403)
    const spoofedMutation = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
        Origin: 'https://evil.example',
        'X-Requested-With': 'JarvisClient',
      },
      body: JSON.stringify({ title: 'Should fail cross-origin' }),
    });
    assert.equal(spoofedMutation.status, 403);

    // Cross-origin logout returns 403, emits NO Set-Cookie, and keeps session active
    const csrfLogout = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: ownerCookie,
        Origin: 'https://evil.example',
      },
    });
    assert.equal(csrfLogout.status, 403);
    assert.equal(csrfLogout.headers.get('set-cookie'), null);
    const stillActive = await fetch(`${srv.baseUrl}/api/state`, {
      headers: { Cookie: ownerCookie },
    });
    assert.equal(stillActive.status, 200);

    // Pair a companion device and verify it receives 403 on all owner/desktop admin routes
    const pairInit = await fetch(`${srv.baseUrl}/api/devices/pair/init`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ networkMode: 'local-wifi' }),
    });
    assert.equal(pairInit.status, 200);
    const { code } = (await pairInit.json()) as { code: string };
    const pairDone = await fetch(`${srv.baseUrl}/api/devices/pair/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name: 'Phone', model: 'Pixel' }),
    });
    assert.equal(pairDone.status, 201);
    const { sessionToken: deviceToken, device } = (await pairDone.json()) as {
      sessionToken: string;
      device: { id: string };
    };

    const restrictedCalls: Array<{ method: string; urlPath: string; body?: string }> = [
      { method: 'PUT', urlPath: '/api/config', body: JSON.stringify({}) },
      { method: 'POST', urlPath: '/api/config/reset' },
      { method: 'POST', urlPath: '/api/config/import', body: JSON.stringify({}) },
      { method: 'PUT', urlPath: '/api/config/secrets', body: JSON.stringify({}) },
      {
        method: 'PUT',
        urlPath: `/api/devices/${device.id}`,
        body: JSON.stringify({ name: 'Hijacked' }),
      },
      { method: 'DELETE', urlPath: `/api/devices/${device.id}` },
    ];
    for (const call of restrictedCalls) {
      const res = await fetch(`${srv.baseUrl}${call.urlPath}`, {
        method: call.method,
        headers: {
          Authorization: `Bearer ${deviceToken}`,
          ...(call.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: call.body,
      });
      assert.equal(
        res.status,
        403,
        `Expected 403 for device token on ${call.method} ${call.urlPath}, got ${res.status}`
      );
    }
  } finally {
    await srv.cleanup();
  }
});

