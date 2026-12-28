import crypto from 'node:crypto';
import path from 'node:path';
import type {
  InboxChannelConfig,
  InboxChannelType,
  InboxContact,
  InboxConversation,
  InboxConversationStatus,
  InboxMessage,
  InboxPriority,
  InboxStoreData,
} from '../../src/shared/inboxTypes';
import { loadJsonSafe, writeJsonAtomic } from '../shared/safe-json-store';
import { sanitizeTelegramError } from './connectors';

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export function createDefaultInboxData(): InboxStoreData {
  const now = nowIso();
  return {
    schemaVersion: 1,
    channels: [
      {
        id: 'ch-local-webchat',
        type: 'local_webchat',
        name: 'Local Web Chat',
        enabled: true,
        configured: true,
        requiresExternalCredentials: false,
        status: 'ready',
        lastError: null,
        setupRequirements: ['No external account required — works 100% locally.'],
        settings: {},
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'ch-telegram',
        type: 'telegram_bot',
        name: 'Telegram Bot (Official API)',
        enabled: false,
        configured: false,
        requiresExternalCredentials: true,
        status: 'needs_credentials',
        lastError: null,
        credentialEnvHint: 'TELEGRAM_BOT_TOKEN',
        setupRequirements: [
          'Create a bot via @BotFather and obtain an official Bot API token.',
          'Store TELEGRAM_BOT_TOKEN in Secrets Vault / environment (never stored in inbox.json).',
          'Outbound messages always require explicit Level 2 user confirmation.',
        ],
        settings: {},
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'ch-email',
        type: 'email_imap_smtp',
        name: 'Email (IMAP / SMTP)',
        enabled: false,
        configured: false,
        requiresExternalCredentials: true,
        status: 'needs_credentials',
        lastError: null,
        credentialEnvHint: 'EMAIL_SMTP_PASSWORD / App Password',
        setupRequirements: [
          'Provide IMAP/SMTP host, port, TLS settings, and an app-specific password stored securely.',
          'Full IMAP background polling is optional and disabled until credentials are configured and verified.',
          'Outbound emails always require explicit Level 2 user confirmation.',
        ],
        settings: { imapPort: 993, smtpPort: 587 },
        createdAt: now,
        updatedAt: now,
      },
    ],
    contacts: [],
    conversations: [],
    messages: [],
    updatedAt: now,
  };
}

function sanitizeLoadedChannel(ch: InboxChannelConfig): InboxChannelConfig {
  const safeSettings: InboxChannelConfig['settings'] = {};
  if (ch.settings && typeof ch.settings === 'object') {
    const {
      botUsername,
      defaultChatId,
      pollingEnabled,
      lastUpdateId,
      imapHost,
      imapPort,
      smtpHost,
      smtpPort,
      senderAddress,
    } = ch.settings;
    if (botUsername !== undefined) safeSettings.botUsername = String(botUsername).slice(0, 100);
    if (defaultChatId !== undefined) safeSettings.defaultChatId = String(defaultChatId).slice(0, 80);
    if (typeof pollingEnabled === 'boolean') safeSettings.pollingEnabled = pollingEnabled;
    if (typeof lastUpdateId === 'number' && Number.isFinite(lastUpdateId)) {
      safeSettings.lastUpdateId = Math.floor(lastUpdateId);
    }
    if (imapHost !== undefined) safeSettings.imapHost = String(imapHost).slice(0, 120);
    if (Number.isFinite(imapPort)) safeSettings.imapPort = Math.floor(Number(imapPort));
    if (smtpHost !== undefined) safeSettings.smtpHost = String(smtpHost).slice(0, 120);
    if (Number.isFinite(smtpPort)) safeSettings.smtpPort = Math.floor(Number(smtpPort));
    if (senderAddress !== undefined) safeSettings.senderAddress = String(senderAddress).slice(0, 160);
  }
  return {
    ...ch,
    lastError: ch.lastError ? sanitizeTelegramError(ch.lastError) : null,
    settings: safeSettings,
  };
}

function isValidInboxData(raw: unknown): raw is InboxStoreData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Partial<InboxStoreData>;
  return Array.isArray(obj.channels) && Array.isArray(obj.contacts) && Array.isArray(obj.conversations) && Array.isArray(obj.messages);
}

export class InboxStore {
  private readonly filePath: string;
  private data: InboxStoreData;
  private degradedReadOnly = false;
  private recoveryWarning: string | null = null;
  private quarantinedFile?: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'inbox.json');
    const loaded = this.load();
    this.data = loaded.data;
    this.degradedReadOnly = loaded.degradedReadOnly;
    this.quarantinedFile = loaded.quarantinedFile;
    this.recoveryWarning = loaded.error ?? null;
  }

  private migrate(raw: unknown): InboxStoreData {
    const base = createDefaultInboxData();
    const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<InboxStoreData>;
    const rawChannels = Array.isArray(obj.channels) && obj.channels.length > 0 ? obj.channels : base.channels;
    return {
      schemaVersion: 1,
      channels: rawChannels.map((ch) => sanitizeLoadedChannel(ch)),
      contacts: Array.isArray(obj.contacts) ? obj.contacts : [],
      conversations: Array.isArray(obj.conversations) ? obj.conversations : [],
      messages: Array.isArray(obj.messages) ? obj.messages : [],
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : nowIso(),
    };
  }

  private load() {
    return loadJsonSafe<InboxStoreData>(this.filePath, {
      createDefault: createDefaultInboxData,
      validate: isValidInboxData,
      migrate: (raw) => this.migrate(raw),
      label: 'inbox.json',
    });
  }

  private save(next: InboxStoreData = this.data): void {
    next.updatedAt = nowIso();
    writeJsonAtomic(this.filePath, next, {
      isValidBackup: isValidInboxData,
      degradedReadOnly: this.degradedReadOnly,
      label: 'inbox.json',
    });
    this.data = next;
  }

  public getRecoveryStatus(): { degradedReadOnly: boolean; warning: string | null; quarantinedFile?: string } {
    return {
      degradedReadOnly: this.degradedReadOnly,
      warning: this.recoveryWarning,
      quarantinedFile: this.quarantinedFile,
    };
  }

  public getSnapshot(): InboxStoreData {
    return JSON.parse(JSON.stringify(this.data)) as InboxStoreData;
  }

  public getChannel(id: string): InboxChannelConfig | null {
    return this.data.channels.find((c) => c.id === id) ?? null;
  }

  public updateChannel(
    id: string,
    patch: Partial<Pick<InboxChannelConfig, 'name' | 'enabled' | 'configured' | 'status' | 'lastError' | 'settings'>>
  ): InboxChannelConfig | null {
    const ch = this.data.channels.find((c) => c.id === id);
    if (!ch) return null;
    if (patch.name !== undefined) ch.name = String(patch.name).trim().slice(0, 120) || ch.name;
    if (typeof patch.enabled === 'boolean') ch.enabled = patch.enabled;
    if (typeof patch.configured === 'boolean') ch.configured = patch.configured;
    if (patch.status) ch.status = patch.status;
    if (patch.lastError !== undefined) ch.lastError = patch.lastError ? sanitizeTelegramError(patch.lastError) : null;
    if (patch.settings && typeof patch.settings === 'object') {
      // Strictly disallow storing raw tokens/passwords inside inbox.json
      const {
        botUsername,
        defaultChatId,
        pollingEnabled,
        lastUpdateId,
        imapHost,
        imapPort,
        smtpHost,
        smtpPort,
        senderAddress,
      } = patch.settings;
      ch.settings = {
        ...ch.settings,
        ...(botUsername !== undefined ? { botUsername: String(botUsername).slice(0, 100) } : {}),
        ...(defaultChatId !== undefined ? { defaultChatId: String(defaultChatId).slice(0, 80) } : {}),
        ...(typeof pollingEnabled === 'boolean' ? { pollingEnabled } : {}),
        ...(typeof lastUpdateId === 'number' && Number.isFinite(lastUpdateId)
          ? { lastUpdateId: Math.floor(lastUpdateId) }
          : {}),
        ...(imapHost !== undefined ? { imapHost: String(imapHost).slice(0, 120) } : {}),
        ...(Number.isFinite(imapPort) ? { imapPort: Math.floor(Number(imapPort)) } : {}),
        ...(smtpHost !== undefined ? { smtpHost: String(smtpHost).slice(0, 120) } : {}),
        ...(Number.isFinite(smtpPort) ? { smtpPort: Math.floor(Number(smtpPort)) } : {}),
        ...(senderAddress !== undefined ? { senderAddress: String(senderAddress).slice(0, 160) } : {}),
      };
    }
    ch.updatedAt = nowIso();
    this.save();
    return ch;
  }

  public upsertContact(input: {
    name: string;
    email?: string;
    handle?: string;
    channelType: InboxChannelType;
    tags?: string[];
    notes?: string;
  }): InboxContact {
    const cleanEmail = input.email?.trim().toLowerCase();
    const cleanHandle = input.handle?.trim().toLowerCase();
    // Strict channel separation: only match contacts within the SAME channelType
    const existing = this.data.contacts.find(
      (c) =>
        c.channelType === input.channelType &&
        ((cleanEmail && c.email?.toLowerCase() === cleanEmail) ||
          (cleanHandle && c.handle?.toLowerCase() === cleanHandle))
    );
    if (existing) {
      existing.name = String(input.name || existing.name).trim().slice(0, 120);
      if (input.notes !== undefined) existing.notes = String(input.notes).slice(0, 2000);
      if (Array.isArray(input.tags)) existing.tags = [...new Set([...existing.tags, ...input.tags])].slice(0, 20);
      existing.updatedAt = nowIso();
      this.save();
      return existing;
    }
    const now = nowIso();
    const contact: InboxContact = {
      id: makeId('cnt'),
      name: String(input.name || 'Unknown Contact').trim().slice(0, 120),
      email: cleanEmail || undefined,
      handle: cleanHandle || undefined,
      channelType: input.channelType,
      tags: Array.isArray(input.tags) ? [...new Set(input.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 20) : [],
      notes: String(input.notes || '').slice(0, 2000),
      createdAt: now,
      updatedAt: now,
    };
    this.data.contacts.unshift(contact);
    this.save();
    return contact;
  }

  public createConversation(input: {
    channelId: string;
    contactId: string;
    subject: string;
    priority?: InboxPriority;
    tags?: string[];
    initialMessage?: {
      authorName: string;
      body: string;
      direction: InboxMessage['direction'];
      externalMessageId?: string;
    };
  }): { ok: true; conversation: InboxConversation; message?: InboxMessage } | { ok: false; error: string } {
    const channel = this.data.channels.find((c) => c.id === input.channelId);
    if (!channel) return { ok: false, error: 'Channel not found.' };
    const contact = this.data.contacts.find((c) => c.id === input.contactId);
    if (!contact) return { ok: false, error: 'Contact not found.' };
    if (contact.channelType !== channel.type) {
      return { ok: false, error: 'Channel separation violated: contact belongs to a different channel type.' };
    }
    const now = nowIso();
    const conv: InboxConversation = {
      id: makeId('conv'),
      channelId: channel.id,
      channelType: channel.type,
      contactId: contact.id,
      subject: String(input.subject || 'New Conversation').trim().slice(0, 200),
      status: 'open',
      priority: input.priority || 'normal',
      tags: Array.isArray(input.tags) ? [...new Set(input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))].slice(0, 20) : [],
      unreadCount: input.initialMessage?.direction === 'inbound' ? 1 : 0,
      needsAttention: input.initialMessage?.direction === 'inbound',
      lastMessageAt: now,
      lastMessagePreview: input.initialMessage ? input.initialMessage.body.slice(0, 140) : '',
      createdAt: now,
      updatedAt: now,
    };
    this.data.conversations.unshift(conv);
    let message: InboxMessage | undefined;
    if (input.initialMessage) {
      message = {
        id: makeId('msg'),
        conversationId: conv.id,
        channelId: channel.id,
        direction: input.initialMessage.direction,
        authorName: String(input.initialMessage.authorName || contact.name).slice(0, 100),
        body: String(input.initialMessage.body).slice(0, 12000),
        isDraft: false,
        sendStatus: input.initialMessage.direction === 'inbound' ? 'received' : 'sent',
        externalMessageId: input.initialMessage.externalMessageId,
        createdAt: now,
      };
      this.data.messages.push(message);
    }
    this.save();
    return { ok: true, conversation: conv, message };
  }

  public addMessage(input: {
    conversationId: string;
    direction: InboxMessage['direction'];
    authorName: string;
    body: string;
    isDraft?: boolean;
    sendStatus?: InboxMessage['sendStatus'];
    externalMessageId?: string;
    approvalId?: string;
  }): { ok: true; message: InboxMessage } | { ok: false; error: string } {
    const conv = this.data.conversations.find((c) => c.id === input.conversationId);
    if (!conv) return { ok: false, error: 'Conversation not found.' };
    const now = nowIso();
    const msg: InboxMessage = {
      id: makeId('msg'),
      conversationId: conv.id,
      channelId: conv.channelId,
      direction: input.direction,
      authorName: String(input.authorName || 'Jarvis').slice(0, 100),
      body: String(input.body || '').slice(0, 12000),
      isDraft: Boolean(input.isDraft),
      sendStatus:
        input.sendStatus ||
        (input.isDraft ? 'draft' : input.direction === 'inbound' ? 'received' : input.direction === 'internal' ? 'received' : 'awaiting_approval'),
      externalMessageId: input.externalMessageId,
      approvalId: input.approvalId,
      createdAt: now,
    };
    this.data.messages.push(msg);
    if (input.direction !== 'internal' && !msg.isDraft) {
      conv.lastMessageAt = now;
      conv.lastMessagePreview = msg.body.slice(0, 140);
      if (input.direction === 'inbound') {
        conv.unreadCount += 1;
        conv.needsAttention = true;
      } else if (msg.sendStatus === 'sent') {
        conv.unreadCount = 0;
        conv.needsAttention = false;
      }
    }
    conv.updatedAt = now;
    this.save();
    return { ok: true, message: msg };
  }

  public updateConversation(
    id: string,
    patch: Partial<Pick<InboxConversation, 'status' | 'priority' | 'tags' | 'unreadCount' | 'needsAttention' | 'aiSummary' | 'subject'>>
  ): InboxConversation | null {
    const conv = this.data.conversations.find((c) => c.id === id);
    if (!conv) return null;
    if (patch.status) conv.status = patch.status as InboxConversationStatus;
    if (patch.priority) conv.priority = patch.priority;
    if (Array.isArray(patch.tags)) conv.tags = [...new Set(patch.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 20);
    if (typeof patch.unreadCount === 'number') conv.unreadCount = Math.max(0, Math.floor(patch.unreadCount));
    if (typeof patch.needsAttention === 'boolean') conv.needsAttention = patch.needsAttention;
    if (patch.aiSummary !== undefined) conv.aiSummary = String(patch.aiSummary).slice(0, 2000);
    if (patch.subject !== undefined) conv.subject = String(patch.subject).trim().slice(0, 200) || conv.subject;
    conv.updatedAt = nowIso();
    this.save();
    return conv;
  }

  public getMessageById(messageId: string): InboxMessage | null {
    return this.data.messages.find((m) => m.id === messageId) ?? null;
  }

  public hasMessageByExternalId(channelId: string, externalMessageId: string): boolean {
    return this.data.messages.some((m) => m.channelId === channelId && m.externalMessageId === externalMessageId);
  }

  public updateMessageStatus(
    messageId: string,
    patch: Partial<
      Pick<
        InboxMessage,
        'isDraft' | 'sendStatus' | 'externalMessageId' | 'approvalId' | 'consumedApprovalIds' | 'lastSendError' | 'sentAt' | 'body'
      >
    >
  ): InboxMessage | null {
    const msg = this.data.messages.find((m) => m.id === messageId);
    if (!msg) return null;
    if (patch.isDraft !== undefined) msg.isDraft = patch.isDraft;
    if (patch.sendStatus) msg.sendStatus = patch.sendStatus;
    if (patch.externalMessageId !== undefined) msg.externalMessageId = patch.externalMessageId;
    if (patch.approvalId !== undefined) msg.approvalId = patch.approvalId;
    if (patch.consumedApprovalIds !== undefined) msg.consumedApprovalIds = patch.consumedApprovalIds;
    if (patch.lastSendError !== undefined) {
      msg.lastSendError = patch.lastSendError ? sanitizeTelegramError(patch.lastSendError) : null;
    }
    if (patch.sentAt !== undefined) msg.sentAt = patch.sentAt;
    if (patch.body !== undefined) msg.body = String(patch.body).slice(0, 12000);
    this.save();
    return msg;
  }

  public markApprovalConsumedForMessage(messageId: string, approvalId: string): void {
    const msg = this.data.messages.find((m) => m.id === messageId);
    if (!msg) return;
    const set = new Set(msg.consumedApprovalIds ?? []);
    set.add(approvalId);
    msg.consumedApprovalIds = [...set];
    this.save();
  }

  public getConversationMessages(conversationId: string): InboxMessage[] {
    return this.data.messages.filter((m) => m.conversationId === conversationId);
  }

  public search(params: {
    query?: string;
    channelId?: string;
    status?: InboxConversationStatus;
    tag?: string;
  }): InboxConversation[] {
    const q = String(params.query || '').trim().toLowerCase();
    return this.data.conversations.filter((conv) => {
      if (params.channelId && conv.channelId !== params.channelId) return false;
      if (params.status && conv.status !== params.status) return false;
      if (params.tag && !conv.tags.includes(params.tag.toLowerCase())) return false;
      if (!q) return true;
      const contact = this.data.contacts.find((c) => c.id === conv.contactId);
      const msgs = this.data.messages.filter((m) => m.conversationId === conv.id);
      return (
        conv.subject.toLowerCase().includes(q) ||
        conv.lastMessagePreview.toLowerCase().includes(q) ||
        (contact?.name.toLowerCase().includes(q) ?? false) ||
        msgs.some((m) => m.body.toLowerCase().includes(q))
      );
    });
  }
}
