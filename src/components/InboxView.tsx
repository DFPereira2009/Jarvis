import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  FolderPlus,
  Inbox as InboxIcon,
  MessageSquarePlus,
  Send,
  Settings2,
  ShieldAlert,
  Sparkles,
  User,
} from 'lucide-react';
import type {
  InboxChannelConfig,
  InboxChannelType,
  InboxContact,
  InboxConversation,
  InboxConversationStatus,
  InboxMessage,
  InboxPriority,
} from '../shared/inboxTypes';
import { apiFetch } from '../utils/apiClient';

interface InboxViewProps {
  onOpenProjectsTab?: () => void;
}

export function InboxView({ onOpenProjectsTab }: InboxViewProps) {
  const [channels, setChannels] = useState<InboxChannelConfig[]>([]);
  const [contacts, setContacts] = useState<InboxContact[]>([]);
  const [conversations, setConversations] = useState<InboxConversation[]>([]);
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [channelFilter, setChannelFilter] = useState<'all' | InboxChannelType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | InboxConversationStatus>('all');
  const [search, setSearch] = useState('');
  const [showChannelsPanel, setShowChannelsPanel] = useState(false);
  const [showNewConv, setShowNewConv] = useState(false);

  const [composerBody, setComposerBody] = useState('');
  const [composerMode, setComposerMode] = useState<'outbound' | 'internal'>('outbound');
  const [pendingConfirmMsgId, setPendingConfirmMsgId] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [extractedTasks, setExtractedTasks] = useState<string | null>(null);
  const [allowCloud, setAllowCloud] = useState(false);

  const [newConvSubject, setNewConvSubject] = useState('');
  const [newConvContact, setNewConvContact] = useState('');
  const [newConvChannel, setNewConvChannel] = useState('ch-local-webchat');
  const [newConvBody, setNewConvBody] = useState('');

  // Transient credential input — cleared immediately on submit, never stored in JSON
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [settingsDrafts, setSettingsDrafts] = useState<Record<string, Record<string, string>>>({});
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [pollingBusy, setPollingBusy] = useState(false);
  const selectedConvIdRef = useRef<string | null>(null);
  useEffect(() => {
    selectedConvIdRef.current = selectedConvId;
  }, [selectedConvId]);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await apiFetch('/api/inbox/snapshot');
      if (!resp.ok) throw new Error('Failed to load omnichannel inbox.');
      const data = await resp.json();
      setChannels(Array.isArray(data.channels) ? data.channels : []);
      setContacts(Array.isArray(data.contacts) ? data.contacts : []);
      const convs = Array.isArray(data.conversations) ? (data.conversations as InboxConversation[]) : [];
      setConversations(convs);
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      if (!selectedConvIdRef.current && convs.length > 0) {
        setSelectedConvId(convs[0].id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load inbox.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const filteredConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((conv) => {
      if (channelFilter !== 'all' && conv.channelType !== channelFilter) return false;
      if (statusFilter !== 'all' && conv.status !== statusFilter) return false;
      if (q) {
        const contact = contacts.find((c) => c.id === conv.contactId);
        const hay = `${conv.subject} ${conv.lastMessagePreview} ${contact?.name || ''} ${conv.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [channelFilter, contacts, conversations, search, statusFilter]);

  const activeConv = conversations.find((c) => c.id === selectedConvId) || null;
  const activeContact = activeConv ? contacts.find((c) => c.id === activeConv.contactId) || null : null;
  const activeChannel = activeConv ? channels.find((c) => c.id === activeConv.channelId) || null : null;
  const activeMessages = useMemo(
    () => messages.filter((m) => m.conversationId === selectedConvId),
    [messages, selectedConvId]
  );

  const handleCreateConversation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newConvSubject.trim()) return;
    setErrorMsg(null);
    const resp = await apiFetch('/api/inbox/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channelId: newConvChannel,
        contactName: newConvContact.trim() || 'Local Contact',
        subject: newConvSubject.trim(),
        body: newConvBody.trim() || undefined,
        direction: 'inbound',
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setErrorMsg(data.error || 'Could not create conversation.');
      return;
    }
    setNewConvSubject('');
    setNewConvContact('');
    setNewConvBody('');
    setShowNewConv(false);
    setSelectedConvId(data.conversation?.id || null);
    setNoticeMsg('Conversation created.');
    await loadSnapshot();
  };

  const handleAddMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConv || !composerBody.trim()) return;
    setErrorMsg(null);
    const resp = await apiFetch(`/api/inbox/conversations/${encodeURIComponent(activeConv.id)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        direction: composerMode,
        body: composerBody.trim(),
        isDraft: composerMode === 'outbound',
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setErrorMsg(data.error || 'Failed to save message.');
      return;
    }
    setComposerBody('');
    setNoticeMsg(
      composerMode === 'outbound'
        ? 'Draft reply saved (never auto-sent).'
        : 'Internal note added.'
    );
    await loadSnapshot();
  };

  const handleSendDraft = async (msgId: string) => {
    setErrorMsg(null);
    const resp = await apiFetch(`/api/inbox/messages/${encodeURIComponent(msgId)}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await resp.json().catch(() => ({}));
    setPendingConfirmMsgId(null);
    if (resp.status === 202 && data.requiresApproval) {
      setNoticeMsg(`Queued for Level 2 approval (${data.approvalId}). Confirm below to approve & dispatch.`);
      await loadSnapshot();
      return;
    }
    if (!resp.ok) {
      setErrorMsg(data.error || 'Failed to send message.');
      await loadSnapshot();
      return;
    }
    setNoticeMsg('Message dispatched through channel.');
    await loadSnapshot();
  };

  const handleDecideApproval = async (approvalId: string, decision: 'approved' | 'rejected') => {
    setErrorMsg(null);
    const resp = await apiFetch(`/api/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) {
      setErrorMsg(data.error || `Failed to ${decision === 'approved' ? 'approve' : 'reject'} message send.`);
      await loadSnapshot();
      return;
    }
    setNoticeMsg(
      decision === 'approved'
        ? 'Approval verified and message dispatched via channel.'
        : 'Message send rejected and kept as draft.'
    );
    await loadSnapshot();
  };

  const handleToggleTelegramPolling = async (ch: InboxChannelConfig, nextEnabled: boolean) => {
    setErrorMsg(null);
    const resp = await apiFetch(`/api/inbox/channels/${encodeURIComponent(ch.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { pollingEnabled: nextEnabled } }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setErrorMsg(data.error || 'Failed to update polling setting.');
      return;
    }
    setNoticeMsg(nextEnabled ? 'Telegram background polling enabled.' : 'Telegram background polling disabled.');
    await loadSnapshot();
  };

  const handlePollTelegramNow = async () => {
    setPollingBusy(true);
    setErrorMsg(null);
    try {
      const resp = await apiFetch('/api/inbox/channels/ch-telegram/poll', { method: 'POST' });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setErrorMsg(data.error || 'Telegram poll failed.');
        return;
      }
      setNoticeMsg(`Telegram poll complete: ${data.imported ?? 0} new message(s).`);
      await loadSnapshot();
    } finally {
      setPollingBusy(false);
    }
  };

  const handleAiAssist = async (mode: 'summarize' | 'draft_reply' | 'extract_tasks') => {
    if (!activeConv) return;
    setAiBusy(true);
    setErrorMsg(null);
    try {
      const resp = await apiFetch(`/api/inbox/conversations/${encodeURIComponent(activeConv.id)}/ai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, allowCloud }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setErrorMsg(data.error || 'AI assist failed.');
        return;
      }
      if (mode === 'extract_tasks') {
        setExtractedTasks(data.text || '');
      } else if (mode === 'draft_reply') {
        setNoticeMsg('AI draft reply saved unsent for your review.');
      } else {
        setNoticeMsg('Conversation summary updated.');
      }
      await loadSnapshot();
    } finally {
      setAiBusy(false);
    }
  };

  const handleCreateTaskFromConv = async () => {
    if (!activeConv) return;
    const resp = await apiFetch(`/api/inbox/conversations/${encodeURIComponent(activeConv.id)}/create-task`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setErrorMsg(data.error || 'Failed to create project task.');
      return;
    }
    setNoticeMsg(`Task created in Projects: ${data.task?.title || ''}`);
    if (onOpenProjectsTab) onOpenProjectsTab();
  };

  const handleUpdateConv = async (patch: { status?: InboxConversationStatus; priority?: InboxPriority }) => {
    if (!activeConv) return;
    await apiFetch(`/api/inbox/conversations/${encodeURIComponent(activeConv.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    await loadSnapshot();
  };

  const handleSaveChannel = async (ch: InboxChannelConfig, testConnection: boolean) => {
    setErrorMsg(null);
    const token = secretDrafts[ch.id] || '';
    const extraSettings = settingsDrafts[ch.id] || {};
    const resp = await apiFetch(`/api/inbox/channels/${encodeURIComponent(ch.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        secretToken: token.trim() || undefined,
        settings: extraSettings,
        testConnection,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    // Clear secret input immediately regardless of outcome
    setSecretDrafts((prev) => ({ ...prev, [ch.id]: '' }));
    if (!resp.ok) {
      setErrorMsg(data.error || 'Failed to update channel.');
      return;
    }
    if (data.testResult) {
      setNoticeMsg(`${ch.name}: ${data.testResult.detail}`);
    } else {
      setNoticeMsg(`${ch.name} updated (credentials stored in encrypted vault only).`);
    }
    await loadSnapshot();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Omnichannel Inbox
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Local WebChat, Telegram Bot API, and IMAP/SMTP config with strict draft-only AI replies
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowChannelsPanel((p) => !p)}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-200 hover:border-slate-500"
          >
            <Settings2 className="h-3.5 w-3.5" />
            Channels &amp; Setup
          </button>
          <button
            type="button"
            onClick={() => setShowNewConv((p) => !p)}
            className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            <MessageSquarePlus className="h-4 w-4" />
            New Conversation
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}
      {noticeMsg && (
        <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 px-4 py-2.5 text-xs text-cyan-200">
          {noticeMsg}
        </div>
      )}

      {showChannelsPanel && (
        <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 lg:grid-cols-3">
          {channels.map((ch) => (
            <div key={ch.id} className="space-y-3 rounded-lg border border-slate-800 bg-[#06090F] p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-100">{ch.name}</h2>
                <span
                  className={`font-mono text-[10px] uppercase px-2 py-0.5 rounded ${
                    ch.status === 'ready'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : ch.status === 'needs_credentials'
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {ch.status}
                </span>
              </div>
              <ul className="space-y-1 text-[11px] text-slate-400 list-disc pl-4">
                {ch.setupRequirements.map((req, idx) => (
                  <li key={idx}>{req}</li>
                ))}
              </ul>
              {ch.type === 'telegram_bot' && (
                <div className="space-y-2">
                  <input
                    type="password"
                    value={secretDrafts[ch.id] || ''}
                    onChange={(e) => setSecretDrafts((prev) => ({ ...prev, [ch.id]: e.target.value }))}
                    placeholder="TELEGRAM_BOT_TOKEN (saved to Secrets Vault)"
                    aria-label="Telegram bot token"
                    className="w-full rounded border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    type="text"
                    value={settingsDrafts[ch.id]?.defaultChatId ?? ch.settings.defaultChatId ?? ''}
                    onChange={(e) =>
                      setSettingsDrafts((prev) => ({
                        ...prev,
                        [ch.id]: { ...(prev[ch.id] || {}), defaultChatId: e.target.value },
                      }))
                    }
                    placeholder="Default Chat ID"
                    className="w-full rounded border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-300">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={Boolean(ch.settings.pollingEnabled)}
                        onChange={(e) => void handleToggleTelegramPolling(ch, e.target.checked)}
                      />
                      Auto-poll (getUpdates)
                    </label>
                    <button
                      type="button"
                      disabled={pollingBusy || ch.status !== 'ready'}
                      onClick={() => void handlePollTelegramNow()}
                      className="rounded border border-cyan-500/40 px-2 py-0.5 text-[11px] text-cyan-200 hover:bg-cyan-500/15 disabled:opacity-40"
                    >
                      {pollingBusy ? 'Polling…' : 'Poll Now'}
                    </button>
                  </div>
                </div>
              )}
              {ch.type === 'email_imap_smtp' && (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={settingsDrafts[ch.id]?.imapHost ?? ch.settings.imapHost ?? ''}
                    onChange={(e) =>
                      setSettingsDrafts((prev) => ({
                        ...prev,
                        [ch.id]: { ...(prev[ch.id] || {}), imapHost: e.target.value },
                      }))
                    }
                    placeholder="IMAP host (descriptor only)"
                    className="w-full rounded border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    type="text"
                    value={settingsDrafts[ch.id]?.smtpHost ?? ch.settings.smtpHost ?? ''}
                    onChange={(e) =>
                      setSettingsDrafts((prev) => ({
                        ...prev,
                        [ch.id]: { ...(prev[ch.id] || {}), smtpHost: e.target.value },
                      }))
                    }
                    placeholder="SMTP host (descriptor only)"
                    className="w-full rounded border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    type="password"
                    value={secretDrafts[ch.id] || ''}
                    onChange={(e) => setSecretDrafts((prev) => ({ ...prev, [ch.id]: e.target.value }))}
                    placeholder="EMAIL_SMTP_PASSWORD (Secrets Vault)"
                    aria-label="Email SMTP password"
                    className="w-full rounded border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </div>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveChannel(ch, false)}
                  className="rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:border-slate-500"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveChannel(ch, true)}
                  className="rounded bg-cyan-500/20 px-2.5 py-1 text-xs text-cyan-200 ring-1 ring-cyan-500/35 hover:bg-cyan-500/30"
                >
                  Test Connection
                </button>
              </div>
              {ch.lastError && <p className="text-[11px] text-amber-300">{ch.lastError}</p>}
            </div>
          ))}
        </div>
      )}

      {showNewConv && (
        <form onSubmit={handleCreateConversation} className="grid grid-cols-1 gap-3 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 md:grid-cols-3">
          <input
            type="text"
            required
            placeholder="Subject"
            value={newConvSubject}
            onChange={(e) => setNewConvSubject(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
          />
          <input
            type="text"
            placeholder="Contact name"
            value={newConvContact}
            onChange={(e) => setNewConvContact(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
          />
          <select
            aria-label="Conversation channel"
            value={newConvChannel}
            onChange={(e) => setNewConvChannel(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
          >
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
          </select>
          <textarea
            rows={2}
            placeholder="Initial message (optional)"
            value={newConvBody}
            onChange={(e) => setNewConvBody(e.target.value)}
            className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100 md:col-span-3"
          />
          <div className="md:col-span-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewConv(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-cyan-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
            >
              Create
            </button>
          </div>
        </form>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#06090F] p-1">
          {([
            ['all', 'All Channels'],
            ['local_webchat', 'Local WebChat'],
            ['telegram_bot', 'Telegram'],
            ['email_imap_smtp', 'Email'],
          ] as Array<['all' | InboxChannelType, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setChannelFilter(id)}
              className={`rounded px-2.5 py-1 text-xs ${
                channelFilter === id ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | InboxConversationStatus)}
          className="rounded-lg border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-200"
        >
          <option value="all">All statuses</option>
          <option value="open">Open</option>
          <option value="pending">Pending</option>
          <option value="resolved">Resolved</option>
          <option value="archived">Archived</option>
        </select>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search conversations..."
          aria-label="Search conversations"
          className="min-w-[200px] flex-1 rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-1.5 text-xs text-slate-100"
        />
      </div>

      {loading ? (
        <div className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-8 text-center text-sm text-slate-400">
          Loading inbox…
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Conversation List */}
          <aside className="space-y-1.5 rounded-xl border border-slate-800/80 bg-[#0B111C] p-3 lg:col-span-3 max-h-[600px] overflow-y-auto">
            {filteredConversations.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500">
                <InboxIcon className="mx-auto mb-2 h-6 w-6 opacity-50" />
                No conversations match the current filter.
              </div>
            ) : (
              filteredConversations.map((conv) => (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => {
                    setSelectedConvId(conv.id);
                    setExtractedTasks(null);
                  }}
                  className={`w-full rounded-lg border p-2.5 text-left text-xs ${
                    conv.id === selectedConvId
                      ? 'border-cyan-500/50 bg-cyan-950/25'
                      : 'border-slate-800 bg-[#06090F] hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-medium text-slate-100">{conv.subject}</span>
                    <span className="font-mono text-[10px] uppercase text-slate-400">{conv.priority}</span>
                  </div>
                  <p className="mt-1 truncate text-[11px] text-slate-400">{conv.lastMessagePreview || 'No messages yet'}</p>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
                    <span className="font-mono">{conv.channelType.replace('_', ' ')}</span>
                    <span>{conv.status}</span>
                  </div>
                </button>
              ))
            )}
          </aside>

          {/* Message Thread */}
          <section className="flex flex-col rounded-xl border border-slate-800/80 bg-[#0B111C] lg:col-span-6">
            {!activeConv ? (
              <div className="p-10 text-center text-sm text-slate-500">
                Select or create a conversation to view messages.
              </div>
            ) : (
              <>
                <div className="border-b border-slate-800 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-base font-semibold text-slate-100">{activeConv.subject}</h2>
                      <p className="font-mono text-[11px] text-slate-400">
                        {activeChannel?.name || activeConv.channelType} · {activeConv.status}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCreateTaskFromConv()}
                      className="flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-200 hover:bg-emerald-500/20"
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                      Create Task
                    </button>
                  </div>
                  {activeConv.aiSummary && (
                    <div className="mt-2 rounded border border-cyan-500/25 bg-cyan-950/20 p-2.5 text-xs text-cyan-100">
                      <strong className="text-cyan-300">AI Summary:</strong> {activeConv.aiSummary}
                    </div>
                  )}
                </div>

                <div className="flex-1 space-y-2.5 p-4 max-h-[360px] overflow-y-auto">
                  {activeMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`rounded-lg border p-3 text-xs ${
                        msg.direction === 'internal'
                          ? 'border-amber-500/35 bg-amber-950/20'
                          : msg.direction === 'outbound'
                            ? 'border-cyan-500/30 bg-cyan-950/20 ml-6'
                            : 'border-slate-800 bg-[#06090F] mr-6'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                        <span className="font-medium text-slate-200">{msg.authorName}</span>
                        <span className="font-mono uppercase">{msg.direction} · {msg.sendStatus}</span>
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap text-slate-100">{msg.body}</p>
                      {msg.lastSendError && (
                        <div className="mt-1.5 rounded border border-rose-500/40 bg-rose-950/30 px-2 py-1 text-[11px] text-rose-200">
                          Send error: {msg.lastSendError}
                        </div>
                      )}
                      {msg.direction === 'outbound' && msg.sendStatus === 'awaiting_approval' && msg.approvalId && (
                        <div className="mt-2 flex flex-wrap items-center gap-2 rounded border border-amber-500/40 bg-amber-950/20 p-2">
                          <span className="flex items-center gap-1 text-[11px] text-amber-200">
                            <ShieldAlert className="h-3.5 w-3.5" />
                            L2 Approval Pending ({msg.approvalId})
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDecideApproval(msg.approvalId!, 'approved')}
                            className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                          >
                            Approve &amp; Send
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDecideApproval(msg.approvalId!, 'rejected')}
                            className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:border-rose-500/50"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                      {msg.direction === 'outbound' && (msg.isDraft || msg.sendStatus === 'draft' || msg.sendStatus === 'failed') && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {pendingConfirmMsgId === msg.id ? (
                            <>
                              <span className="flex items-center gap-1 text-[11px] text-amber-300">
                                <ShieldAlert className="h-3.5 w-3.5" />
                                Queue external send via {activeChannel?.name} for L2 approval?
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleSendDraft(msg.id)}
                                className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                              >
                                Request L2 Approval
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingConfirmMsgId(null)}
                                className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                if (activeChannel?.requiresExternalCredentials) {
                                  setPendingConfirmMsgId(msg.id);
                                } else {
                                  void handleSendDraft(msg.id);
                                }
                              }}
                              className="flex items-center gap-1 rounded bg-cyan-500/20 px-2.5 py-1 text-[11px] text-cyan-200 ring-1 ring-cyan-500/35 hover:bg-cyan-500/30"
                            >
                              <Send className="h-3 w-3" />
                              {activeChannel?.requiresExternalCredentials ? 'Request L2 Send Approval' : 'Send Locally'}
                            </button>
                          )}
                        </div>
                      )}
                      {msg.sendStatus === 'sending' && (
                        <div className="mt-1.5 text-[10px] text-cyan-300">Dispatching…</div>
                      )}
                      {msg.sendStatus === 'sent' && (
                        <div className="mt-1.5 flex items-center gap-1 text-[10px] text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" /> Sent
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <form onSubmit={handleAddMessage} className="space-y-2 border-t border-slate-800 p-3">
                  <div className="flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setComposerMode('outbound')}
                      className={`rounded px-2.5 py-1 ${composerMode === 'outbound' ? 'bg-cyan-500/20 text-cyan-200' : 'text-slate-400'}`}
                    >
                      Outbound Draft
                    </button>
                    <button
                      type="button"
                      onClick={() => setComposerMode('internal')}
                      className={`rounded px-2.5 py-1 ${composerMode === 'internal' ? 'bg-amber-500/20 text-amber-200' : 'text-slate-400'}`}
                    >
                      Internal Note
                    </button>
                  </div>
                  <div className="flex gap-2">
                    <textarea
                      rows={2}
                      value={composerBody}
                      onChange={(e) => setComposerBody(e.target.value)}
                      placeholder={
                        composerMode === 'outbound'
                          ? 'Write a draft reply (never auto-sent)...'
                          : 'Add an internal note (never visible externally)...'
                      }
                      className="flex-1 rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
                    />
                    <button
                      type="submit"
                      disabled={!composerBody.trim()}
                      className="self-end rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40"
                    >
                      Save
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>

          {/* Contact & AI Assist Sidebar */}
          <aside className="space-y-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-4 lg:col-span-3">
            {activeConv && (
              <>
                <div className="space-y-2 border-b border-slate-800 pb-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                    <User className="h-4 w-4 text-cyan-400" />
                    Contact
                  </div>
                  <p className="text-sm font-medium text-slate-100">{activeContact?.name || 'Unknown'}</p>
                  {activeContact?.email && <p className="text-xs text-slate-400">{activeContact.email}</p>}
                  {activeContact?.handle && <p className="font-mono text-xs text-slate-400">{activeContact.handle}</p>}
                </div>

                <div className="space-y-2 border-b border-slate-800 pb-3">
                  <label className="block space-y-1 text-[11px] text-slate-400">
                    <span>Status</span>
                    <select
                      value={activeConv.status}
                      onChange={(e) => void handleUpdateConv({ status: e.target.value as InboxConversationStatus })}
                      className="w-full rounded border border-slate-700 bg-[#06090F] px-2 py-1.5 text-xs text-slate-100"
                    >
                      <option value="open">Open</option>
                      <option value="pending">Pending</option>
                      <option value="resolved">Resolved</option>
                      <option value="archived">Archived</option>
                    </select>
                  </label>
                  <label className="block space-y-1 text-[11px] text-slate-400">
                    <span>Priority</span>
                    <select
                      value={activeConv.priority}
                      onChange={(e) => void handleUpdateConv({ priority: e.target.value as InboxPriority })}
                      className="w-full rounded border border-slate-700 bg-[#06090F] px-2 py-1.5 text-xs text-slate-100"
                    >
                      <option value="urgent">Urgent</option>
                      <option value="high">High</option>
                      <option value="normal">Normal</option>
                      <option value="low">Low</option>
                    </select>
                  </label>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-cyan-200">
                    <Sparkles className="h-3.5 w-3.5" />
                    AI Assist (Draft-Only)
                  </div>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      checked={allowCloud}
                      onChange={(e) => setAllowCloud(e.target.checked)}
                    />
                    Allow cloud if enabled
                  </label>
                  <div className="grid grid-cols-1 gap-1.5">
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={() => void handleAiAssist('summarize')}
                      className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-1.5 text-xs text-slate-200 hover:border-cyan-500/40 disabled:opacity-40"
                    >
                      Summarize Thread
                    </button>
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={() => void handleAiAssist('draft_reply')}
                      className="rounded-lg border border-cyan-500/35 bg-cyan-500/15 px-3 py-1.5 text-xs text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-40"
                    >
                      Draft Reply (Unsent)
                    </button>
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={() => void handleAiAssist('extract_tasks')}
                      className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-1.5 text-xs text-slate-200 hover:border-cyan-500/40 disabled:opacity-40"
                    >
                      Extract Tasks
                    </button>
                  </div>
                  {extractedTasks && (
                    <pre className="whitespace-pre-wrap rounded border border-slate-800 bg-[#06090F] p-2.5 font-mono text-[11px] text-slate-300">
                      {extractedTasks}
                    </pre>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
