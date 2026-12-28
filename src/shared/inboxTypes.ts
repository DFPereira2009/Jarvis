export type InboxChannelType = 'local_webchat' | 'telegram_bot' | 'email_imap_smtp';

export interface InboxChannelConfig {
  id: string;
  type: InboxChannelType;
  name: string;
  enabled: boolean;
  configured: boolean;
  requiresExternalCredentials: boolean;
  status: 'ready' | 'needs_credentials' | 'disabled' | 'error';
  lastError?: string | null;
  credentialEnvHint?: string;
  setupRequirements: string[];
  settings: {
    botUsername?: string;
    defaultChatId?: string;
    pollingEnabled?: boolean;
    lastUpdateId?: number;
    imapHost?: string;
    imapPort?: number;
    smtpHost?: string;
    smtpPort?: number;
    senderAddress?: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface InboxContact {
  id: string;
  name: string;
  email?: string;
  handle?: string;
  channelType: InboxChannelType;
  tags: string[];
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export type InboxConversationStatus = 'open' | 'pending' | 'resolved' | 'archived';
export type InboxPriority = 'urgent' | 'high' | 'normal' | 'low';

export interface InboxMessage {
  id: string;
  conversationId: string;
  channelId: string;
  direction: 'inbound' | 'outbound' | 'internal';
  authorName: string;
  body: string;
  isDraft: boolean;
  sendStatus: 'received' | 'draft' | 'awaiting_approval' | 'sending' | 'sent' | 'failed';
  externalMessageId?: string;
  approvalId?: string;
  consumedApprovalIds?: string[];
  lastSendError?: string | null;
  sentAt?: string;
  createdAt: string;
}

export interface InboxConversation {
  id: string;
  channelId: string;
  channelType: InboxChannelType;
  contactId: string;
  subject: string;
  status: InboxConversationStatus;
  priority: InboxPriority;
  tags: string[];
  unreadCount: number;
  needsAttention: boolean;
  aiSummary?: string;
  lastMessageAt: string;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface InboxStoreData {
  schemaVersion: 1;
  channels: InboxChannelConfig[];
  contacts: InboxContact[];
  conversations: InboxConversation[];
  messages: InboxMessage[];
  updatedAt: string;
}
