import type { InboxChannelConfig } from '../../src/shared/inboxTypes';

export interface ChannelTestResult {
  ok: boolean;
  status: InboxChannelConfig['status'];
  detail: string;
  botUsername?: string;
}

export interface ChannelSendResult {
  ok: boolean;
  externalMessageId?: string;
  error?: string;
}

export interface TelegramInboundUpdate {
  updateId: number;
  chatId: string;
  messageId: number;
  senderName: string;
  senderUsername?: string;
  text: string;
  sentAtIso: string;
}

export interface TelegramFetchUpdatesResult {
  ok: boolean;
  updates: TelegramInboundUpdate[];
  error?: string;
}

export interface ChannelConnector {
  readonly type: InboxChannelConfig['type'];
  testConnection(
    channel: InboxChannelConfig,
    getSecret: (key: string) => string | null,
    options?: { fetchImpl?: typeof fetch }
  ): Promise<ChannelTestResult>;
  sendMessage(
    channel: InboxChannelConfig,
    recipient: string,
    body: string,
    getSecret: (key: string) => string | null,
    options?: { fetchImpl?: typeof fetch; signal?: AbortSignal }
  ): Promise<ChannelSendResult>;
}

/**
 * Centralized sanitizer guaranteeing Telegram bot tokens and token-bearing URLs
 * never leak into logs, API responses, UI banners, or persisted inbox.json files (M3).
 */
export function sanitizeTelegramError(raw: unknown, token?: string): string {
  let msg = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : 'Telegram API error.';
  if (token && token.trim().length > 0) {
    const clean = token.trim();
    const encoded = encodeURIComponent(clean);
    msg = msg.split(clean).join('[REDACTED]');
    if (encoded !== clean) {
      msg = msg.split(encoded).join('[REDACTED]');
    }
  }
  msg = msg.replace(/\/bot[^/\s?#]+/gi, '/bot[REDACTED]');
  msg = msg.replace(/\bbot\d+:[A-Za-z0-9_-]{10,}\b/g, 'bot[REDACTED]');
  msg = msg.replace(/\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_TOKEN]');
  return msg.slice(0, 300);
}

/**
 * 100% local-first built-in Web Chat connector (no external accounts or servers required).
 */
export const localWebChatConnector: ChannelConnector = {
  type: 'local_webchat',
  async testConnection() {
    return { ok: true, status: 'ready', detail: 'Local Web Chat is active and offline-ready.' };
  },
  async sendMessage(_channel, _recipient, _body) {
    return { ok: true, externalMessageId: `local-${Date.now()}` };
  },
};

/**
 * Official Telegram Bot API connector (requires user-configured TELEGRAM_BOT_TOKEN in Secrets Vault).
 * Never uses private APIs, scraping, or unofficial automation.
 */
export const telegramBotConnector: ChannelConnector & {
  fetchUpdates(
    channel: InboxChannelConfig,
    getSecret: (key: string) => string | null,
    options?: { offset?: number; timeoutSec?: number; signal?: AbortSignal; fetchImpl?: typeof fetch }
  ): Promise<TelegramFetchUpdatesResult>;
} = {
  type: 'telegram_bot',
  async testConnection(channel, getSecret, options) {
    const token = getSecret('TELEGRAM_BOT_TOKEN') || process.env.TELEGRAM_BOT_TOKEN || '';
    if (!token.trim()) {
      return {
        ok: false,
        status: 'needs_credentials',
        detail: 'TELEGRAM_BOT_TOKEN is not configured. Add it via Secrets Vault or environment to connect.',
      };
    }
    const doFetch = options?.fetchImpl ?? fetch;
    try {
      const resp = await doFetch(`https://api.telegram.org/bot${encodeURIComponent(token.trim())}/getMe`, {
        method: 'GET',
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        result?: { username?: string };
        description?: string;
      };
      if (!resp.ok || !data.ok) {
        return {
          ok: false,
          status: 'error',
          detail: sanitizeTelegramError(data.description || `Telegram API returned HTTP ${resp.status}.`, token),
        };
      }
      return {
        ok: true,
        status: 'ready',
        botUsername: data.result?.username,
        detail: `Connected to Telegram Bot @${data.result?.username || channel.name}.`,
      };
    } catch (err) {
      return {
        ok: false,
        status: 'error',
        detail: sanitizeTelegramError(err, token),
      };
    }
  },
  async sendMessage(channel, recipient, body, getSecret, options) {
    const token = getSecret('TELEGRAM_BOT_TOKEN') || process.env.TELEGRAM_BOT_TOKEN || '';
    const chatId = recipient.trim() || channel.settings.defaultChatId || '';
    if (!token.trim()) {
      return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured.' };
    }
    if (!chatId) {
      return { ok: false, error: 'Telegram chat_id is required to send outbound message.' };
    }
    const doFetch = options?.fetchImpl ?? fetch;
    try {
      const resp = await doFetch(`https://api.telegram.org/bot${encodeURIComponent(token.trim())}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: body.slice(0, 4096) }),
        signal: options?.signal,
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        result?: { message_id?: number };
        description?: string;
      };
      if (!resp.ok || !data.ok) {
        return {
          ok: false,
          error: sanitizeTelegramError(data.description || `Telegram sendMessage failed (HTTP ${resp.status}).`, token),
        };
      }
      return { ok: true, externalMessageId: String(data.result?.message_id ?? Date.now()) };
    } catch (err) {
      return { ok: false, error: sanitizeTelegramError(err, token) };
    }
  },
  async fetchUpdates(_channel, getSecret, options) {
    const token = getSecret('TELEGRAM_BOT_TOKEN') || process.env.TELEGRAM_BOT_TOKEN || '';
    if (!token.trim()) {
      return { ok: false, updates: [], error: 'TELEGRAM_BOT_TOKEN is not configured.' };
    }
    const doFetch = options?.fetchImpl ?? fetch;
    const params = new URLSearchParams();
    if (typeof options?.offset === 'number' && Number.isFinite(options.offset)) {
      params.set('offset', String(Math.floor(options.offset)));
    }
    params.set('timeout', String(Math.max(0, Math.min(30, Math.floor(options?.timeoutSec ?? 10)))));
    params.set('allowed_updates', JSON.stringify(['message']));
    try {
      const resp = await doFetch(
        `https://api.telegram.org/bot${encodeURIComponent(token.trim())}/getUpdates?${params.toString()}`,
        {
          method: 'GET',
          signal: options?.signal,
        }
      );
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        result?: Array<{
          update_id?: number;
          message?: {
            message_id?: number;
            date?: number;
            text?: string;
            caption?: string;
            chat?: { id?: number | string };
            from?: { first_name?: string; last_name?: string; username?: string };
          };
        }>;
      };
      if (!resp.ok || !data.ok) {
        return {
          ok: false,
          updates: [],
          error: sanitizeTelegramError(data.description || `Telegram getUpdates failed (HTTP ${resp.status}).`, token),
        };
      }
      const updates: TelegramInboundUpdate[] = [];
      for (const item of Array.isArray(data.result) ? data.result : []) {
        const msg = item.message;
        if (!msg || typeof item.update_id !== 'number' || typeof msg.message_id !== 'number' || !msg.chat?.id) {
          continue;
        }
        const text = typeof msg.text === 'string' ? msg.text : typeof msg.caption === 'string' ? msg.caption : '';
        if (!text.trim()) continue;
        const first = msg.from?.first_name?.trim() || '';
        const last = msg.from?.last_name?.trim() || '';
        const username = msg.from?.username?.trim() || undefined;
        const senderName = `${first} ${last}`.trim() || (username ? `@${username}` : `Telegram ${msg.chat.id}`);
        updates.push({
          updateId: item.update_id,
          chatId: String(msg.chat.id),
          messageId: msg.message_id,
          senderName,
          senderUsername: username,
          text: text.slice(0, 12000),
          sentAtIso: typeof msg.date === 'number' ? new Date(msg.date * 1000).toISOString() : new Date().toISOString(),
        });
      }
      return { ok: true, updates };
    } catch (err) {
      return { ok: false, updates: [], error: sanitizeTelegramError(err, token) };
    }
  },
};

/**
 * Email IMAP/SMTP connector descriptor — honest fail-closed adapter.
 * Does NOT pretend to sync/send email without verified external credentials & SMTP library.
 */
export const emailImapSmtpConnector: ChannelConnector = {
  type: 'email_imap_smtp',
  async testConnection(channel, getSecret) {
    const pass = getSecret('EMAIL_SMTP_PASSWORD') || process.env.EMAIL_SMTP_PASSWORD || '';
    if (!channel.settings.imapHost || !channel.settings.smtpHost || !pass.trim()) {
      return {
        ok: false,
        status: 'needs_credentials',
        detail:
          'Configure IMAP/SMTP host, sender address, and store EMAIL_SMTP_PASSWORD (app password) to enable email sync. Outbound email delivery requires a verified SMTP transport.',
      };
    }
    return {
      ok: false,
      status: 'needs_credentials',
      detail:
        'Settings saved locally. Live IMAP/SMTP socket transport is disabled in v1.4.0 local-first core without external mail relay credentials/OAuth.',
    };
  },
  async sendMessage() {
    return {
      ok: false,
      error:
        'Direct SMTP sending is not enabled in this offline-first build. Save the reply as a draft or use an authorized Gmail integration.',
    };
  },
};

const CONNECTORS: Record<InboxChannelConfig['type'], ChannelConnector> = {
  local_webchat: localWebChatConnector,
  telegram_bot: telegramBotConnector,
  email_imap_smtp: emailImapSmtpConnector,
};

export function getChannelConnector(type: InboxChannelConfig['type']): ChannelConnector {
  return CONNECTORS[type];
}
