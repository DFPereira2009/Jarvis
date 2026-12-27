import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT_DIR = process.cwd();

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to obtain free port'));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

function stopChild(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

function extractSessionCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') || '';
  const match = /jarvis_session=([^;]+)/.exec(raw);
  assert.ok(match && match[1], `Expected jarvis_session cookie in Set-Cookie header: ${raw}`);
  return `jarvis_session=${match[1]}`;
}

async function spawnLiveServer() {
  const port = await getFreePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ollama-http-'));
  const child = spawn(
    process.execPath,
    [path.join(ROOT_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(ROOT_DIR, 'server.ts')],
    {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        JARVIS_DATA_DIR: dataDir,
        JARVIS_HOST: '127.0.0.1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  const logs: string[] = [];
  child.stdout?.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr?.on('data', (chunk) => logs.push(String(chunk)));

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHealth(baseUrl);

  return {
    baseUrl,
    logs,
    cleanup: async () => {
      await stopChild(child);
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function startMockOllamaServer() {
  const installedModels = new Set<string>([
    'llama3.2:latest',
    'hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M',
    'qwen2.5:1.5b',
  ]);
  let chatDelayMs = 0;
  let releasePull: (() => void) | null = null;
  let pullRequestsCount = 0;
  const deletedModels: string[] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/api/tags' && req.method === 'GET') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            models: [...installedModels].map((name) => ({
              name,
              size: 1.5 * 1024 ** 3,
              details: {
                family: 'qwen2',
                parameter_size: '1.5B',
                quantization_level: 'Q4_K_M',
              },
            })),
          })
        );
        return;
      }

      if (req.url === '/api/ps' && req.method === 'GET') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ models: [] }));
        return;
      }

      if (req.url === '/api/show' && req.method === 'POST') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ capabilities: ['completion'], model_info: { 'llama.context_length': 8192 } }));
        return;
      }

      if (req.url === '/api/pull' && req.method === 'POST') {
        pullRequestsCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(`${JSON.stringify({ status: 'downloading', total: 1000, completed: 250 })}\n`);
        let closed = false;
        req.on('close', () => {
          closed = true;
        });
        await new Promise<void>((resolve) => {
          releasePull = resolve;
          setTimeout(resolve, 4000);
        });
        if (!closed && !res.writableEnded) {
          res.write(`${JSON.stringify({ status: 'success' })}\n`);
          res.end();
        }
        return;
      }

      if (req.url === '/api/delete' && req.method === 'DELETE') {
        const parsed = JSON.parse(bodyStr || '{}') as { model?: string; name?: string };
        const target = parsed.model || parsed.name || '';
        deletedModels.push(target);
        if (!installedModels.has(target)) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: `model '${target}' not found` }));
          return;
        }
        installedModels.delete(target);
        res.statusCode = 200;
        res.end('');
        return;
      }

      if (req.url === '/api/chat' && req.method === 'POST') {
        const parsed = JSON.parse(bodyStr || '{}') as { messages?: Array<{ role: string; content: string }> };
        const lastUser = parsed.messages?.filter((m) => m.role === 'user').pop()?.content ?? '';
        let responseClosed = false;
        res.on('close', () => {
          responseClosed = true;
        });
        if (chatDelayMs > 0) {
          await new Promise((r) => setTimeout(r, chatDelayMs));
        }
        if (responseClosed || res.writableEnded) return;
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.end(
          `${JSON.stringify({
            message: { role: 'assistant', content: `Reply to: ${lastUser}` },
            done: true,
          })}\n`
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return {
    url: `http://127.0.0.1:${addr.port}`,
    getPullCount: () => pullRequestsCount,
    getDeletedModels: () => [...deletedModels],
    hasInstalled: (id: string) => installedModels.has(id),
    setChatDelayMs: (ms: number) => {
      chatDelayMs = ms;
    },
    triggerPullFinish: () => releasePull?.(),
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

test('Phase 1.1 HTTP integration: Ollama manager auth/CSRF, offline pull 503, tag normalization, slash-tag delete, and chat abort recovery', async () => {
  const srv = await spawnLiveServer();
  const mockOllama = await startMockOllamaServer();
  const deadPort = await getFreePort();

  try {
    // 1. Setup owner + pair companion device
    const setupRes = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Jarvis-Token-Response': 'bearer',
      },
      body: JSON.stringify({ passphrase: 'Phase11HttpTestPass#2026' }),
    });
    assert.equal(setupRes.status, 201);
    const ownerCookie = extractSessionCookie(setupRes);
    const setupBody = (await setupRes.json()) as { sessionToken: string };
    const ownerHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${setupBody.sessionToken}`,
    };

    const pairInit = await fetch(`${srv.baseUrl}/api/devices/pair/init`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ networkMode: 'local-wifi' }),
    });
    assert.equal(pairInit.status, 200);
    const pairSession = (await pairInit.json()) as { code: string };

    const pairComplete = await fetch(`${srv.baseUrl}/api/devices/pair/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairSession.code, name: 'TestCompanion', model: 'Phone' }),
    });
    assert.equal(pairComplete.status, 201);
    const companionBody = (await pairComplete.json()) as { sessionToken: string };
    const companionHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${companionBody.sessionToken}`,
    };

    // 2. Auth, companion role & CSRF checks on Ollama endpoints
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/ollama/probe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: mockOllama.url }),
        })
      ).status,
      401
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/ollama/probe`, {
          method: 'POST',
          headers: companionHeaders,
          body: JSON.stringify({ url: mockOllama.url }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/ollama/probe`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({ url: mockOllama.url }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/ollama/probe`, {
          method: 'POST',
          headers: ownerHeaders,
          body: JSON.stringify({ url: 'http://169.254.169.254/latest' }),
        })
      ).status,
      400
    );

    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/ollama/pull`, {
          method: 'POST',
          headers: companionHeaders,
          body: JSON.stringify({ modelId: 'qwen2.5:1.5b' }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/ollama/pull`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
          body: JSON.stringify({ modelId: 'qwen2.5:1.5b' }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/ollama/pull`, {
          method: 'POST',
          headers: ownerHeaders,
          body: JSON.stringify({ modelId: '../escape' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/ollama/delete`, {
          method: 'POST',
          headers: companionHeaders,
          body: JSON.stringify({ modelId: 'qwen2.5:1.5b' }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/ollama/qwen2.5%3A1.5b`, {
          method: 'DELETE',
          headers: companionHeaders,
        })
      ).status,
      403
    );

    // 3. Offline Ollama MUST reject POST /api/models/ollama/pull with 503 (never 202)
    const setOfflineCfg = await fetch(`${srv.baseUrl}/api/models/config`, {
      method: 'PUT',
      headers: ownerHeaders,
      body: JSON.stringify({ ollamaUrl: `http://127.0.0.1:${deadPort}` }),
    });
    assert.equal(setOfflineCfg.status, 200);

    const offlinePullRes = await fetch(`${srv.baseUrl}/api/models/ollama/pull`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ modelId: 'llama3.2' }),
    });
    assert.equal(offlinePullRes.status, 503);
    const offlinePullJson = (await offlinePullRes.json()) as { ok: boolean; error?: string };
    assert.equal(offlinePullJson.ok, false);
    assert.match(offlinePullJson.error || '', /unreachable/i);

    const jobsAfterOffline = (await (
      await fetch(`${srv.baseUrl}/api/models/ollama/jobs`, { headers: ownerHeaders })
    ).json()) as { jobs: unknown[] };
    assert.equal(jobsAfterOffline.jobs.length, 0);

    // 4. Configure live mock Ollama, test :latest duplicate pull deduplication & cancel
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/config`, {
          method: 'PUT',
          headers: ownerHeaders,
          body: JSON.stringify({ ollamaUrl: mockOllama.url }),
        })
      ).status,
      200
    );

    const pull1 = await fetch(`${srv.baseUrl}/api/models/ollama/pull`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ modelId: 'llama3.2' }),
    });
    assert.equal(pull1.status, 202);
    const pull1Json = (await pull1.json()) as { job: { modelId: string } };
    assert.equal(pull1Json.job.modelId, 'llama3.2:latest');

    const pullDup = await fetch(`${srv.baseUrl}/api/models/ollama/pull`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ modelId: 'llama3.2:latest' }),
    });
    assert.equal(pullDup.status, 200);
    const pullDupJson = (await pullDup.json()) as { alreadyRunning?: boolean; job: { modelId: string } };
    assert.equal(pullDupJson.alreadyRunning, true);
    assert.equal(pullDupJson.job.modelId, 'llama3.2:latest');
    assert.equal(mockOllama.getPullCount(), 1);

    // Cannot delete while active pull is running (even via untagged alias)
    const delDuringPull = await fetch(`${srv.baseUrl}/api/models/ollama/delete`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ modelId: 'llama3.2' }),
    });
    assert.equal(delDuringPull.status, 409);

    // Cancel via untagged alias cancels canonical job
    const cancelRes = await fetch(`${srv.baseUrl}/api/models/ollama/pull/cancel`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ modelId: 'llama3.2' }),
    });
    assert.equal(cancelRes.status, 200);
    const cancelJson = (await cancelRes.json()) as { cancelled: boolean; job?: { modelId: string } };
    assert.equal(cancelJson.cancelled, true);
    assert.equal(cancelJson.job?.modelId, 'llama3.2:latest');

    // 5. Probe + select slash-containing custom model + DELETE via wildcard path clears manualModelId
    const probeRes = await fetch(`${srv.baseUrl}/api/models/ollama/probe`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ url: mockOllama.url }),
    });
    assert.equal(probeRes.status, 200);

    const catalogRes = await fetch(`${srv.baseUrl}/api/models/ollama/catalog`, { headers: ownerHeaders });
    assert.equal(catalogRes.status, 200);

    const slashModel = 'hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M';
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/config`, {
          method: 'PUT',
          headers: ownerHeaders,
          body: JSON.stringify({
            selectionMode: 'manual',
            manualModelId: slashModel,
            manualProvider: 'ollama',
            activeLocalModelId: slashModel,
          }),
        })
      ).status,
      200
    );

    const delSlashRes = await fetch(`${srv.baseUrl}/api/models/ollama/${slashModel}`, {
      method: 'DELETE',
      headers: ownerHeaders,
    });
    assert.equal(delSlashRes.status, 200);
    const delSlashJson = (await delSlashRes.json()) as {
      ok: boolean;
      modelId: string;
      state: {
        routingConfig: { manualModelId: string | null; activeLocalModelId: string };
        models: Array<{ id: string; installed: boolean }>;
      };
    };
    assert.equal(delSlashJson.ok, true);
    assert.equal(delSlashJson.modelId, slashModel);
    assert.equal(delSlashJson.state.routingConfig.manualModelId, null);
    assert.notEqual(delSlashJson.state.routingConfig.activeLocalModelId, slashModel);
    const deletedEntry = delSlashJson.state.models.find((m) => m.id === slashModel);
    assert.equal(deletedEntry?.installed, false);
    assert.equal(mockOllama.hasInstalled(slashModel), false);

    // 6. POST /api/chat abort resets jarvisState to IDLE without saving error message, and race guard prevents clobbering newer requests
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/models/config`, {
          method: 'PUT',
          headers: ownerHeaders,
          body: JSON.stringify({
            selectionMode: 'manual',
            manualModelId: 'qwen2.5:1.5b',
            manualProvider: 'ollama',
            activeLocalModelId: 'qwen2.5:1.5b',
          }),
        })
      ).status,
      200
    );

    mockOllama.setChatDelayMs(450);
    const chatAbort = new AbortController();
    const abortedReq = fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: ownerHeaders,
      signal: chatAbort.signal,
      body: JSON.stringify({ text: 'First aborted chat message' }),
    }).catch((err) => err);

    await new Promise((r) => setTimeout(r, 80));
    chatAbort.abort('Client aborted');
    await abortedReq;
    await new Promise((r) => setTimeout(r, 120));

    const afterAbortState = (await (
      await fetch(`${srv.baseUrl}/api/state`, { headers: ownerHeaders })
    ).json()) as {
      jarvisState: string;
      messages: Array<{ role: string; text: string; errorCode?: string }>;
    };
    assert.equal(afterAbortState.jarvisState, 'IDLE');
    assert.equal(
      afterAbortState.messages.some((m) => m.errorCode === 'aborted'),
      false,
      'Aborted request must not pollute chat history with an error message'
    );

    // Send a second fast chat request immediately while overlapping aborted request settles
    mockOllama.setChatDelayMs(180);
    const overlapAbort = new AbortController();
    const overlapFirst = fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: ownerHeaders,
      signal: overlapAbort.signal,
      body: JSON.stringify({ text: 'Overlapping first request' }),
    }).catch((err) => err);
    await new Promise((r) => setTimeout(r, 40));
    const secondPromise = fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ text: 'Hello after abort' }),
    });
    await new Promise((r) => setTimeout(r, 30));
    overlapAbort.abort('Abort first while second is active');
    await overlapFirst;

    const secondChat = await secondPromise;
    assert.equal(secondChat.status, 200);
    const secondJson = (await secondChat.json()) as {
      message: { text: string };
      state: { jarvisState: string };
    };
    assert.match(secondJson.message.text, /Hello after abort/);
    assert.equal(secondJson.state.jarvisState, 'IDLE');
  } finally {
    await mockOllama.close();
    await srv.cleanup();
  }
});
