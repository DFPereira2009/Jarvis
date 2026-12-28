import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInitialState } from '../../src/shared/seed';
import {
  emailImapSmtpConnector,
  localWebChatConnector,
  telegramBotConnector,
} from './connectors';
import { analyzeConversationWithAi, classifyMessagePriorityDeterministic } from './inbox-ai';
import { InboxStore } from './inbox-store';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-inbox-test-'));
}

test('InboxStore isolates channels and never persists secret tokens in inbox.json', () => {
  const dir = makeTempDir();
  try {
    const store = new InboxStore(dir);
    const channels = store.getSnapshot().channels;
    assert.equal(channels.length, 3);
    const localCh = channels.find((c) => c.type === 'local_webchat');
    const tgCh = channels.find((c) => c.type === 'telegram_bot');
    const emailCh = channels.find((c) => c.type === 'email_imap_smtp');
    assert.equal(localCh?.status, 'ready');
    assert.equal(tgCh?.status, 'needs_credentials');
    assert.equal(emailCh?.status, 'needs_credentials');

    // Attempt to smuggle secret-like keys into settings — must NEVER be stored
    store.updateChannel('ch-telegram', {
      settings: {
        botUsername: 'jarvis_bot',
        token: 'SHOULD_NOT_PERSIST_123',
        password: 'SECRET_PASSWORD',
      } as never,
    });
    const rawDisk = fs.readFileSync(path.join(dir, 'inbox.json'), 'utf-8');
    assert.equal(rawDisk.includes('SHOULD_NOT_PERSIST_123'), false);
    assert.equal(rawDisk.includes('SECRET_PASSWORD'), false);

    // Channel separation across conversations
    const c1 = store.upsertContact({ name: 'Alice', channelType: 'local_webchat' });
    const c2 = store.upsertContact({ name: 'Bob', channelType: 'telegram_bot' });
    const conv1 = store.createConversation({
      channelId: 'ch-local-webchat',
      contactId: c1.id,
      subject: 'Local Chat',
      initialMessage: { authorName: 'Alice', body: 'Hello locally', direction: 'inbound' },
    });
    const conv2 = store.createConversation({
      channelId: 'ch-telegram',
      contactId: c2.id,
      subject: 'Telegram Chat',
      initialMessage: { authorName: 'Bob', body: 'Hello Telegram', direction: 'inbound' },
    });
    assert.equal(conv1.ok && conv2.ok, true);
    if (!conv1.ok || !conv2.ok) return;
    assert.equal(conv1.conversation.channelType, 'local_webchat');
    assert.equal(conv2.conversation.channelType, 'telegram_bot');
    assert.notEqual(conv1.conversation.channelId, conv2.conversation.channelId);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('classifyMessagePriorityDeterministic extracts priority and tags accurately', () => {
  const urgent = classifyMessagePriorityDeterministic('URGENTE: pagamento falhado e erro crítico!');
  assert.equal(urgent.priority, 'urgent');
  assert.equal(urgent.needsAttention, true);
  assert.ok(urgent.tags.includes('billing'));
  assert.ok(urgent.tags.includes('support'));

  const normal = classifyMessagePriorityDeterministic('Just sharing a quick status update.');
  assert.equal(normal.priority, 'normal');
  assert.equal(normal.needsAttention, false);
});

test('Connectors behave honestly without fabricating external sends', async () => {
  const localTest = await localWebChatConnector.testConnection({} as never, () => null);
  assert.equal(localTest.ok, true);
  assert.equal(localTest.status, 'ready');

  const tgTest = await telegramBotConnector.testConnection(
    { id: 'ch-telegram', name: 'Telegram', settings: {} } as never,
    () => null
  );
  assert.equal(tgTest.ok, false);
  assert.equal(tgTest.status, 'needs_credentials');

  const emailSend = await emailImapSmtpConnector.sendMessage(
    { id: 'ch-email', name: 'Email', settings: {} } as never,
    'test@example.com',
    'Hello',
    () => 'dummy-pass'
  );
  assert.equal(emailSend.ok, false);
});

test('analyzeConversationWithAi keeps local-first default and never allows silent cloud fallback', async () => {
  const state = createInitialState();
  state.routingConfig.cloudEnabled = true;

  let observedCloudEnabled: boolean | undefined;
  let observedFallback: boolean | undefined;
  const res = await analyzeConversationWithAi({
    state,
    mode: 'draft_reply',
    allowCloud: false,
    messages: [
      {
        id: 'm-1',
        conversationId: 'c-1',
        channelId: 'ch-local-webchat',
        direction: 'inbound',
        authorName: 'Alice',
        body: 'Can we schedule a call tomorrow?',
        isDraft: false,
        sendStatus: 'received',
        createdAt: new Date().toISOString(),
      },
    ],
    modelCaller: async (req) => {
      observedCloudEnabled = req.state.routingConfig.cloudEnabled;
      observedFallback = req.allowCloudFallback;
      return {
        ok: true,
        text: 'Sure, let me know what time works best.',
        providerId: 'ollama',
        requestedModelId: 'llama3.2:3b',
        actualModelId: 'llama3.2:3b',
        executedBy: 'ollama-local',
        latencyMs: 12,
      };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(observedCloudEnabled, false);
  assert.equal(observedFallback, false);
});
