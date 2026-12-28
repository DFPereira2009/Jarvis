import { classifyMessagePriorityDeterministic } from './inbox-ai';
import { sanitizeTelegramError, telegramBotConnector } from './connectors';
import type { InboxStore } from './inbox-store';

export interface TelegramPollerOptions {
  inboxStore: InboxStore;
  getSecret: (key: string) => string | null;
  onMessageReceived?: (payload: { conversationId: string; messageId: string }) => void;
  fetchImpl?: typeof fetch;
  pollTimeoutSec?: number;
  idleDelayMs?: number;
  errorBackoffMs?: number;
}

export class TelegramPollingService {
  private readonly inboxStore: InboxStore;
  private readonly getSecret: (key: string) => string | null;
  private readonly onMessageReceived?: TelegramPollerOptions['onMessageReceived'];
  private readonly fetchImpl?: typeof fetch;
  private readonly pollTimeoutSec: number;
  private readonly idleDelayMs: number;
  private readonly errorBackoffMs: number;

  private running = false;
  private loopPromise: Promise<void> | null = null;
  private abortController: AbortController | null = null;
  private lastPollAt: string | null = null;
  private lastError: string | null = null;

  constructor(options: TelegramPollerOptions) {
    this.inboxStore = options.inboxStore;
    this.getSecret = options.getSecret;
    this.onMessageReceived = options.onMessageReceived;
    this.fetchImpl = options.fetchImpl;
    this.pollTimeoutSec = Math.max(0, Math.min(30, options.pollTimeoutSec ?? 15));
    this.idleDelayMs = Math.max(100, options.idleDelayMs ?? 1200);
    this.errorBackoffMs = Math.max(500, options.errorBackoffMs ?? 5000);
  }

  public getStatus(): { running: boolean; lastPollAt: string | null; lastError: string | null } {
    return {
      running: this.running,
      lastPollAt: this.lastPollAt,
      lastError: this.lastError,
    };
  }

  public startIfEnabled(): void {
    const ch = this.inboxStore.getChannel('ch-telegram');
    if (!ch || !ch.enabled || !ch.settings.pollingEnabled) {
      this.stop();
      return;
    }
    const token = this.getSecret('TELEGRAM_BOT_TOKEN') || process.env.TELEGRAM_BOT_TOKEN || '';
    if (!token.trim()) {
      return;
    }
    if (this.running) return;
    this.running = true;
    this.abortController = new AbortController();
    this.loopPromise = this.runLoop(this.abortController.signal);
  }

  public stop(): void {
    this.running = false;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.loopPromise = null;
  }

  public async pollOnce(signal?: AbortSignal): Promise<{ ok: boolean; imported: number; error?: string; nextOffset?: number }> {
    const ch = this.inboxStore.getChannel('ch-telegram');
    if (!ch) return { ok: false, imported: 0, error: 'Telegram channel not found.' };
    const token = this.getSecret('TELEGRAM_BOT_TOKEN') || process.env.TELEGRAM_BOT_TOKEN || '';
    if (!token.trim()) {
      return { ok: false, imported: 0, error: 'TELEGRAM_BOT_TOKEN is not configured.' };
    }

    const currentOffset =
      typeof ch.settings.lastUpdateId === 'number' && Number.isFinite(ch.settings.lastUpdateId)
        ? Math.floor(ch.settings.lastUpdateId) + 1
        : undefined;

    const res = await telegramBotConnector.fetchUpdates(ch, this.getSecret, {
      offset: currentOffset,
      timeoutSec: this.pollTimeoutSec,
      signal,
      fetchImpl: this.fetchImpl,
    });
    this.lastPollAt = new Date().toISOString();

    if (!res.ok) {
      const safeErr = sanitizeTelegramError(res.error || 'Telegram polling failed.', token);
      this.lastError = safeErr;
      this.inboxStore.updateChannel(ch.id, { status: 'error', lastError: safeErr });
      return { ok: false, imported: 0, error: safeErr };
    }

    let imported = 0;
    let highestUpdateId =
      typeof ch.settings.lastUpdateId === 'number' && Number.isFinite(ch.settings.lastUpdateId)
        ? Math.floor(ch.settings.lastUpdateId)
        : -1;

    for (const upd of res.updates) {
      if (upd.updateId > highestUpdateId) {
        highestUpdateId = upd.updateId;
      }
      const externalMessageId = `tg:${upd.chatId}:${upd.messageId}`;
      // Deduplicate across restarts and retries
      if (this.inboxStore.hasMessageByExternalId(ch.id, externalMessageId)) {
        continue;
      }
      const contact = this.inboxStore.upsertContact({
        name: upd.senderName,
        handle: upd.chatId,
        channelType: 'telegram_bot',
      });
      const existingConv = this.inboxStore
        .getSnapshot()
        .conversations.find((c) => c.channelId === ch.id && c.contactId === contact.id && c.status !== 'archived');

      if (existingConv) {
        const added = this.inboxStore.addMessage({
          conversationId: existingConv.id,
          direction: 'inbound',
          authorName: upd.senderName,
          body: upd.text,
          isDraft: false,
          sendStatus: 'received',
          externalMessageId,
        });
        if (added.ok) {
          imported += 1;
          this.onMessageReceived?.({ conversationId: existingConv.id, messageId: added.message.id });
        }
      } else {
        const cls = classifyMessagePriorityDeterministic(upd.text);
        const created = this.inboxStore.createConversation({
          channelId: ch.id,
          contactId: contact.id,
          subject: upd.senderUsername ? `Telegram @${upd.senderUsername}` : `Telegram: ${upd.senderName}`,
          priority: cls.priority,
          tags: cls.tags,
          initialMessage: {
            authorName: upd.senderName,
            body: upd.text,
            direction: 'inbound',
            externalMessageId,
          },
        });
        if (created.ok) {
          imported += 1;
          this.onMessageReceived?.({
            conversationId: created.conversation.id,
            messageId: created.message?.id || '',
          });
        }
      }
    }

    if (highestUpdateId >= 0) {
      this.inboxStore.updateChannel(ch.id, {
        status: 'ready',
        configured: true,
        lastError: null,
        settings: { lastUpdateId: highestUpdateId },
      });
    } else if (ch.status === 'error') {
      this.inboxStore.updateChannel(ch.id, { status: 'ready', lastError: null });
    }
    this.lastError = null;
    return { ok: true, imported, nextOffset: highestUpdateId >= 0 ? highestUpdateId + 1 : currentOffset };
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    while (this.running && !signal.aborted) {
      const ch = this.inboxStore.getChannel('ch-telegram');
      if (!ch || !ch.enabled || !ch.settings.pollingEnabled) {
        this.running = false;
        break;
      }
      const res = await this.pollOnce(signal);
      if (signal.aborted || !this.running) break;
      await this.sleep(res.ok ? this.idleDelayMs : this.errorBackoffMs, signal);
    }
  }
}
