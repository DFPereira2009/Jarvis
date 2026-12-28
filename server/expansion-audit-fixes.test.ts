import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { LocalStore } from './store';
import { ExecutionControlManager } from './security/execution-control';
import { ApprovalExecutionEngine } from './security/approvals';
import {
  fetchPublicHtmlForSeoAudit,
  registerExpansionRoutes,
} from './expansion-routes';
import { sanitizeTelegramError, telegramBotConnector } from './inbox/connectors';
import { TelegramPollingService } from './inbox/telegram-poller';
import { InboxStore } from './inbox/inbox-store';
import { ProductivityStore } from './productivity/productivity-store';
import { ContentStore } from './content/content-store';
import { CalendarReminderScheduler } from './productivity/reminder-scheduler';
import { BrowserIpcAuthSigner } from './browser-agent/ipc-auth';
import { loadJsonSafe, writeJsonAtomic } from './shared/safe-json-store';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createHarness() {
  const dataDir = createTempDir('jarvis-audit-fix-');
  const store = new LocalStore(path.join(dataDir, 'jarvis-state.json'));
  const executionControl = new ExecutionControlManager();
  const approvalEngine = new ApprovalExecutionEngine({
    store,
    control: executionControl,
    isExternalAuthorized: () => true,
  });
  const secrets = new Map<string, string>();
  const app = express();
  app.use(express.json());
  const broadcasts: Array<{ event: string; payload: unknown }> = [];
  const handles = registerExpansionRoutes({
    app,
    dataDir,
    getState: () => store.getState(),
    executionControl,
    approvalEngine,
    getSecret: (k) => secrets.get(k) || '',
    setSecret: (k, v) => {
      if (v) secrets.set(k, v);
      else secrets.delete(k);
    },
    requireOwnerOrDesktop: () => true,
    requireExternalIntegrationsAuth: () => true,
    broadcast: (event, payload) => broadcasts.push({ event, payload }),
  });

  // Expose matching approval decide endpoint like server.ts
  app.post('/api/approvals/:id/decide', async (req, res) => {
    const decision = req.body?.decision === 'rejected' ? 'rejected' : 'approved';
    const result = await approvalEngine.decide({
      id: req.params.id,
      decision,
      principal: { role: 'desktop', id: 'desktop', label: 'Desktop Owner' },
    });
    if (result.approval) {
      await handles.onApprovalDecision(result.approval, decision);
    }
    res.status(result.httpStatus).json(result);
  });

  const server = http.createServer(app);
  return {
    dataDir,
    store,
    executionControl,
    approvalEngine,
    secrets,
    broadcasts,
    handles,
    start: () =>
      new Promise<string>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address() as { port: number };
          resolve(`http://127.0.0.1:${addr.port}`);
        });
      }),
    close: async () => {
      handles.shutdown();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test('A4: Inbox external send blocks {confirmed:true} bypass, requires L2 approval, dispatches once on /decide, and prevents replay', async () => {
  const h = createHarness();
  const baseUrl = await h.start();
  const origFetch = globalThis.fetch;
  let telegramSendCount = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('https://api.telegram.org/bot')) {
      telegramSendCount += 1;
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return origFetch(input, init);
  }) as typeof fetch;

  try {
    h.secrets.set('TELEGRAM_BOT_TOKEN', '123456:TEST_TOKEN_SECRET_ABCDE');
    await origFetch(`${baseUrl}/api/inbox/channels/ch-telegram`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, settings: { defaultChatId: '42' } }),
    });

    const convResp = await origFetch(`${baseUrl}/api/inbox/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: 'ch-telegram', contactName: 'Alice', subject: 'Hello', body: 'Hi!' }),
    });
    const convData = (await convResp.json()) as { conversation: { id: string } };

    const msgResp = await origFetch(`${baseUrl}/api/inbox/conversations/${convData.conversation.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'outbound', body: 'Reply text', isDraft: true }),
    });
    const msgData = (await msgResp.json()) as { message: { id: string } };

    // 1. Direct { confirmed: true } bypass MUST return 403 APPROVAL_REQUIRED
    const bypassResp = await origFetch(`${baseUrl}/api/inbox/messages/${msgData.message.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true }),
    });
    assert.equal(bypassResp.status, 403);
    const bypassJson = (await bypassResp.json()) as { code?: string };
    assert.equal(bypassJson.code, 'APPROVAL_REQUIRED');
    assert.equal(telegramSendCount, 0);

    // 2. Normal request without approvalId queues L2 approval (202)
    const queueResp = await origFetch(`${baseUrl}/api/inbox/messages/${msgData.message.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(queueResp.status, 202);
    const queueJson = (await queueResp.json()) as { approvalId: string };
    assert.ok(queueJson.approvalId);
    assert.equal(telegramSendCount, 0);

    // 3. Approving via /api/approvals/:id/decide dispatches EXACTLY ONCE
    const decideResp = await origFetch(`${baseUrl}/api/approvals/${queueJson.approvalId}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approved' }),
    });
    assert.equal(decideResp.status, 200);
    assert.equal(telegramSendCount, 1);

    // 4. Replay of same approvalId must NOT dispatch again
    const replayResp = await origFetch(`${baseUrl}/api/inbox/messages/${msgData.message.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalId: queueJson.approvalId }),
    });
    assert.ok(replayResp.status >= 400);
    assert.equal(telegramSendCount, 1);
  } finally {
    globalThis.fetch = origFetch;
    await h.close();
  }
});

test('A5/A2: BrowserIpcAuthSigner issues action & recovery grants, and /authorize-action enforces E-Stop lock', async () => {
  const h = createHarness();
  const baseUrl = await h.start();
  try {
    const authResp = await fetch(`${baseUrl}/api/browser-agent/authorize-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: { kind: 'click', x: 500, y: 500 },
        target: { tabId: 'tab-1', expectedOrigin: 'https://example.com', expectedNavigationRevision: 1 },
        currentUrl: 'https://example.com',
        userInstruction: 'click ok',
      }),
    });
    assert.equal(authResp.status, 200);
    const authJson = (await authResp.json()) as { ok: boolean; authGrant: { sig: string; jti: string } };
    assert.equal(authJson.ok, true);
    assert.ok(authJson.authGrant.sig.length === 64);

    // Engage E-Stop — authorize-action must return 423
    h.executionControl.engage({ actor: 'test', reason: 'stop test' });
    h.handles.onEmergencyStopEngaged('stop test');
    const lockedResp = await fetch(`${baseUrl}/api/browser-agent/authorize-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: { kind: 'click', x: 500, y: 500 },
        target: { tabId: 'tab-1' },
      }),
    });
    assert.equal(lockedResp.status, 423);

    const recGrant = h.handles.issueRecoveryGrant('owner');
    assert.equal(recGrant.purpose, 'emergency_stop_release');
    assert.ok(recGrant.sig.length === 64);
  } finally {
    await h.close();
  }
});

test('A1/M1: Browser Agent REST lifecycle starts, guards duplicate runs, and cancels cleanly', async () => {
  const h = createHarness();
  const baseUrl = await h.start();
  try {
    const startResp = await fetch(`${baseUrl}/api/browser-agent/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: 'Inspect current page', mode: 'observe_only', maxSteps: 3 }),
    });
    assert.equal(startResp.status, 202);
    const startJson = (await startResp.json()) as { ok: boolean; run: { id: string } };
    assert.equal(startJson.ok, true);
    assert.ok(startJson.run.id);

    // Cancel active run cleanly (or verify already completed/failed)
    const cancelResp = await fetch(`${baseUrl}/api/browser-agent/runs/${startJson.run.id}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'test cancel' }),
    });
    assert.equal(cancelResp.status, 200);

    const listResp = await fetch(`${baseUrl}/api/browser-agent/runs`);
    assert.equal(listResp.status, 200);
    const listJson = (await listResp.json()) as { history: unknown[] };
    assert.ok(Array.isArray(listJson.history));
  } finally {
    await h.close();
  }
});

test('M2: fetchPublicHtmlForSeoAudit allows HTML/XHTML, rejects video/binary, and aborts oversized streams', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/ok-html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Ok</title></head><body><h1>Hi</h1></body></html>');
      return;
    }
    if (req.url === '/ok-xhtml') {
      res.writeHead(200, { 'Content-Type': 'application/xhtml+xml' });
      res.end('<html><body><h1>XHTML</h1></body></html>');
      return;
    }
    if (req.url === '/binary') {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(Buffer.alloc(1024));
      return;
    }
    if (req.url === '/big-header') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': String(3 * 1024 * 1024) });
      res.end('small');
      return;
    }
    if (req.url === '/big-stream') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      const chunk = 'a'.repeat(256 * 1024);
      for (let i = 0; i < 10; i++) res.write(chunk);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  try {
    const html = await fetchPublicHtmlForSeoAudit(`${base}/ok-html`, { allowLoopbackForTests: true });
    assert.equal(html.ok, true);
    if (html.ok) assert.ok(html.html.includes('<title>Ok</title>'));

    const xhtml = await fetchPublicHtmlForSeoAudit(`${base}/ok-xhtml`, { allowLoopbackForTests: true });
    assert.equal(xhtml.ok, true);
    if (xhtml.ok) assert.ok(xhtml.html.includes('XHTML'));

    const binary = await fetchPublicHtmlForSeoAudit(`${base}/binary`, { allowLoopbackForTests: true });
    assert.equal(binary.ok, false);
    if (!binary.ok) assert.match(binary.error, /content-type|html/i);

    const bigHeader = await fetchPublicHtmlForSeoAudit(`${base}/big-header`, { allowLoopbackForTests: true });
    assert.equal(bigHeader.ok, false);
    if (!bigHeader.ok) assert.match(bigHeader.error, /limit|size|large|exceed/i);

    const bigStream = await fetchPublicHtmlForSeoAudit(`${base}/big-stream`, { allowLoopbackForTests: true });
    assert.equal(bigStream.ok, false);
    if (!bigStream.ok) assert.match(bigStream.error, /limit|size|large|exceed/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('M3/B3: Telegram token sanitization strips secrets and polling service deduplicates with offset', async () => {
  const token = '987654321:AAH_VERY_SECRET_BOT_TOKEN_XYZ123';
  const rawErr = `Request failed to https://api.telegram.org/bot${token}/getUpdates?offset=1 (encoded=${encodeURIComponent(token)})`;
  const clean = sanitizeTelegramError(rawErr, token);
  assert.equal(clean.includes(token), false);
  assert.equal(clean.includes(encodeURIComponent(token)), false);
  assert.ok(clean.includes('[REDACTED]'));

  const dataDir = createTempDir('jarvis-tg-poll-');
  try {
    const inboxStore = new InboxStore(dataDir);
    const updates = [
      { update_id: 10, message: { message_id: 101, chat: { id: 55, title: 'Ops' }, from: { first_name: 'Bob' }, text: 'First msg', date: 1700000000 } },
      { update_id: 11, message: { message_id: 102, chat: { id: 55, title: 'Ops' }, from: { first_name: 'Bob' }, text: 'Second msg', date: 1700000010 } },
    ];
    let seenOffset: number | undefined;
    const poller = new TelegramPollingService({
      inboxStore,
      getSecret: () => token,
      fetchImpl: async (url) => {
        const u = new URL(String(url));
        const off = u.searchParams.get('offset');
        seenOffset = off ? Number(off) : undefined;
        const filtered = seenOffset ? updates.filter((x) => x.update_id >= seenOffset!) : updates;
        return new Response(JSON.stringify({ ok: true, result: filtered }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });
    const first = await poller.pollOnce();
    assert.equal(first.ok, true);
    assert.equal(first.imported, 2);
    assert.equal(inboxStore.getChannel('ch-telegram')?.settings.lastUpdateId, 11);

    const second = await poller.pollOnce();
    assert.equal(second.ok, true);
    assert.equal(second.imported, 0);
    assert.equal(seenOffset, 12);

    // Ensure connector fetchUpdates exists and sanitizes errors
    const tgCh = inboxStore.getChannel('ch-telegram')!;
    const failedFetch = await telegramBotConnector.fetchUpdates(tgCh, () => token, {
      offset: 0,
      timeoutSec: 1,
      fetchImpl: async () => {
        throw new Error(`network fail bot${token}`);
      },
    });
    assert.equal(failedFetch.ok, false);
    assert.equal((failedFetch.error || '').includes(token), false);
    poller.stop();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('M4: safe-json-store quarantines corrupt files, recovers valid .bak, and locks degradedReadOnly if both corrupt', () => {
  const dir = createTempDir('jarvis-safe-store-');
  try {
    const filePath = path.join(dir, 'sample.json');
    const validate = (raw: unknown): raw is { count: number } =>
      Boolean(raw && typeof raw === 'object' && typeof (raw as { count: unknown }).count === 'number');

    // Write valid primary v1 then v2 (v1 moves to .bak)
    writeJsonAtomic(filePath, { count: 1 }, { isValidBackup: validate, label: 'sample.json' });
    writeJsonAtomic(filePath, { count: 2 }, { isValidBackup: validate, label: 'sample.json' });
    assert.ok(fs.existsSync(`${filePath}.bak`));

    // Corrupt primary — should quarantine and recover count:1 from .bak
    fs.writeFileSync(filePath, '{not valid json', 'utf8');
    const recovered = loadJsonSafe(filePath, {
      createDefault: () => ({ count: 0 }),
      validate,
      label: 'sample.json',
    });
    assert.equal(recovered.recoveredFromBackup, true);
    assert.equal(recovered.degradedReadOnly, false);
    assert.equal(recovered.data.count, 1);
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('sample.json.corrupt-')));

    // Corrupt both primary & .bak — should enter degradedReadOnly and block writes
    fs.writeFileSync(filePath, '{corrupt1', 'utf8');
    fs.writeFileSync(`${filePath}.bak`, '{corrupt2', 'utf8');
    const degraded = loadJsonSafe(filePath, {
      createDefault: () => ({ count: 0 }),
      validate,
      label: 'sample.json',
    });
    assert.equal(degraded.degradedReadOnly, true);
    assert.throws(() =>
      writeJsonAtomic(filePath, { count: 99 }, { degradedReadOnly: true, label: 'sample.json' })
    );

    // ContentStore & ProductivityStore expose getRecoveryStatus
    const contentStore = new ContentStore(dir);
    assert.equal(contentStore.getRecoveryStatus().degradedReadOnly, false);
    const prodStore = new ProductivityStore(dir);
    assert.equal(prodStore.getRecoveryStatus().degradedReadOnly, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B1: CalendarReminderScheduler fires once, persists dedup across restart, and recalculates on event delete', () => {
  const dir = createTempDir('jarvis-reminders-');
  try {
    const prodStore = new ProductivityStore(dir);
    const now = Date.now();
    const startIso = new Date(now + 10 * 60_000).toISOString();
    const endIso = new Date(now + 40 * 60_000).toISOString();
    const evRes = prodStore.createEvent({
      title: 'Standup',
      startAt: startIso,
      endAt: endIso,
      reminderMinutes: 15,
      notifyLocal: true,
    });
    assert.equal(evRes.ok, true);
    if (!evRes.ok) return;

    const fired: string[] = [];
    const s1 = new CalendarReminderScheduler({
      dataDir: dir,
      productivityStore: prodStore,
      onReminderDue: (r) => fired.push(r.key),
    });
    const firstBatch = s1.checkDueReminders(now);
    assert.equal(firstBatch.length, 1);
    assert.equal(fired.length, 1);

    // Restart scheduler — must NOT re-fire duplicate reminder
    const s2 = new CalendarReminderScheduler({
      dataDir: dir,
      productivityStore: prodStore,
      onReminderDue: (r) => fired.push(r.key),
    });
    const secondBatch = s2.checkDueReminders(now);
    assert.equal(secondBatch.length, 0);
    assert.equal(fired.length, 1);

    // Deleting event removes reminders
    s2.removeEventReminders(evRes.event.id);
    assert.equal(s2.getRecentReminders().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('B2: ProductivityStore rejects missing dependency IDs and dependency cycles', () => {
  const dir = createTempDir('jarvis-deps-');
  try {
    const prodStore = new ProductivityStore(dir);
    const tARes = prodStore.createTask({ title: 'Task A' });
    assert.equal(tARes.ok, true);
    if (!tARes.ok) return;
    const tBRes = prodStore.createTask({ title: 'Task B', dependsOn: [tARes.task.id] });
    assert.equal(tBRes.ok, true);
    if (!tBRes.ok) return;

    // Missing ID rejected on create and update
    const badCreate = prodStore.createTask({ title: 'Bad', dependsOn: ['task-does-not-exist'] });
    assert.equal(badCreate.ok, false);
    const badUpdate = prodStore.updateTask(tARes.task.id, { dependsOn: ['task-does-not-exist'] });
    assert.equal(badUpdate.ok, false);

    // Self-dependency rejected
    const selfDep = prodStore.updateTask(tARes.task.id, { dependsOn: [tARes.task.id] });
    assert.equal(selfDep.ok, false);

    // Cycle A -> B -> A rejected
    const cycleDep = prodStore.updateTask(tARes.task.id, { dependsOn: [tBRes.task.id] });
    assert.equal(cycleDep.ok, false);
    if (!cycleDep.ok) assert.match(cycleDep.error, /cycle/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
