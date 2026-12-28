import type { ChatMessage } from '../shared/types';
import type { PendingBrowserPageContext } from './browserContext';

export type ChatDispatchSource = 'desktop' | 'voice' | 'android';

export interface PendingConsentChallenge {
  text: string;
  token: string;
  agentId: string;
  source: ChatDispatchSource;
  imageBase64?: string;
  imageMimeType?: string;
  attachmentName?: string;
  browserContext?: PendingBrowserPageContext;
}

export interface ChatSendOptionsPayload {
  consentToken?: string;
  agentId?: string;
  source: ChatDispatchSource;
  imageBase64?: string;
  imageMimeType?: string;
  attachmentName?: string;
  browserContext?: PendingBrowserPageContext;
}

export function normalizeChatSource(source?: string | null): ChatDispatchSource {
  if (source === 'voice' || source === 'android') return source;
  return 'desktop';
}

export function buildPendingConsentChallenge(input: {
  text: string;
  token: string;
  agentId: string;
  source?: string | null;
  imageBase64?: string;
  imageMimeType?: string;
  attachmentName?: string;
  browserContext?: PendingBrowserPageContext;
}): PendingConsentChallenge {
  return {
    text: input.text,
    token: input.token,
    agentId: input.agentId,
    source: normalizeChatSource(input.source),
    imageBase64: input.imageBase64,
    imageMimeType: input.imageMimeType,
    attachmentName: input.attachmentName,
    browserContext: input.browserContext,
  };
}

export function inferSourceFromMessages(
  text: string,
  messages?: Pick<ChatMessage, 'role' | 'text' | 'source'>[]
): ChatDispatchSource {
  if (!Array.isArray(messages) || messages.length === 0) return 'desktop';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role === 'user' && m.text === text) {
      return normalizeChatSource(m.source);
    }
  }
  return 'desktop';
}

export function resolveConsentResendArgs(params: {
  pending: PendingConsentChallenge | null | undefined;
  fallbackChallenge?: {
    text: string;
    consentToken: string;
    source?: string | null;
    agentId?: string;
    browserContext?: PendingBrowserPageContext;
  } | null;
  text: string;
  activeAgentId: string;
  messages?: Pick<ChatMessage, 'role' | 'text' | 'source'>[];
}): {
  text: string;
  options: ChatSendOptionsPayload;
  matchedPending: boolean;
} {
  const { pending, fallbackChallenge, text, activeAgentId, messages } = params;
  if (pending && pending.text === text) {
    return {
      text: pending.text,
      matchedPending: true,
      options: {
        consentToken: pending.token,
        agentId: pending.agentId,
        source: normalizeChatSource(pending.source),
        imageBase64: pending.imageBase64,
        imageMimeType: pending.imageMimeType,
        attachmentName: pending.attachmentName,
        ...(pending.browserContext ? { browserContext: pending.browserContext } : {}),
      },
    };
  }

  if (fallbackChallenge && fallbackChallenge.text === text && fallbackChallenge.consentToken) {
    return {
      text: fallbackChallenge.text,
      matchedPending: true,
      options: {
        consentToken: fallbackChallenge.consentToken,
        agentId: fallbackChallenge.agentId || activeAgentId,
        source: normalizeChatSource(fallbackChallenge.source ?? inferSourceFromMessages(text, messages)),
        ...(fallbackChallenge.browserContext
          ? { browserContext: fallbackChallenge.browserContext }
          : {}),
      },
    };
  }

  return {
    text,
    matchedPending: false,
    options: {
      agentId: activeAgentId,
      source: inferSourceFromMessages(text, messages),
    },
  };
}
