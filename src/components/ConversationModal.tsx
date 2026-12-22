import React, { useEffect, useRef } from 'react';
import {
  Check,
  ImagePlus,
  Mic,
  MicOff,
  Send,
  ShieldAlert,
  Square,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  ApprovalRequest,
  ChatMessage,
  JarvisState,
  OpenJarvisState,
} from '../shared/types';
import { formatPermissionLabel } from '../shared/core';
import { SafeRichText } from './SafeRichText';

interface ConversationModalProps {
  open: boolean;
  onClose: () => void;
  state: OpenJarvisState;
  sending: boolean;
  voiceState: JarvisState;
  selectedAgentId: string;
  onSelectAgent: (id: string) => void;
  input: string;
  onInputChange: (val: string) => void;
  attachment: { name: string; mimeType: string; base64: string } | null;
  onClearAttachment: () => void;
  onTriggerFile: () => void;
  onSubmit: (e: React.FormEvent) => Promise<void>;
  onCancelSend?: () => void;
  onRetryLast?: () => Promise<unknown>;
  lastChatError?: { message: string; errorCode?: string; retryable: boolean } | null;
  onSendConsent: (text: string) => Promise<void>;
  onDecideApproval: (
    id: string,
    decision: 'approved' | 'rejected',
    decidedBy?: 'desktop' | 'android',
    expectedDigest?: string
  ) => Promise<void>;
  onCancelApproval?: (id: string) => Promise<void>;
  onStartVoice: (mode: 'ptt' | 'continuous') => void;
  onStopVoice: () => void;
  onStopSpeaking: () => void;
  onToggleMicKill: () => void;
  quickCommands: Array<{ label: string; text: string }>;
}

export function ConversationModal({
  open,
  onClose,
  state,
  sending,
  voiceState,
  selectedAgentId,
  onSelectAgent,
  input,
  onInputChange,
  attachment,
  onClearAttachment,
  onTriggerFile,
  onSubmit,
  onCancelSend,
  onRetryLast,
  lastChatError,
  onSendConsent,
  onDecideApproval,
  onCancelApproval,
  onStartVoice,
  onStopVoice,
  onStopSpeaking,
  onToggleMicKill,
  quickCommands,
}: ConversationModalProps) {
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const activeApprovalMap = new Map<string, ApprovalRequest>(
    state.approvals.map((a) => [a.id, a])
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (open) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [open, state.messages.length, state.approvals.length]);

  if (!open) return null;

  const pendingCount = state.approvals.filter((a) => a.status === 'pending').length;

  return (
    <div
      className="jarvis-modal-veil fixed inset-0 z-40 flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Conversation and Approval Feed"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter glass-modal flex h-[84vh] max-h-[760px] w-full max-w-3xl flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-sky-200/10 px-5 py-4">
          <div className="flex flex-wrap items-center gap-3 min-w-0">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Conversation &amp; Approvals
              </h2>
              <p className="text-xs text-slate-400">
                <span>{state.messages.length} messages</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span className={pendingCount > 0 ? 'text-amber-300' : 'text-emerald-300'}>
                  {pendingCount} pending confirmation{pendingCount === 1 ? '' : 's'}
                </span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span className="font-mono text-sky-300/90">
                  {state.routingConfig.selectionMode === 'manual' ? 'Manual' : 'Auto'}
                  {state.routingConfig.selectionMode === 'manual' && state.routingConfig.manualModelId
                    ? `: ${state.routingConfig.manualModelId}`
                    : state.routingConfig.activeLocalModelId
                      ? `: ${state.routingConfig.activeLocalModelId}`
                      : ''}
                </span>
              </p>
            </div>
            <select
              value={selectedAgentId}
              onChange={(e) => onSelectAgent(e.target.value)}
              aria-label="Active agent"
              className="rounded-xl border border-sky-200/15 bg-[#050c19] px-3 py-1.5 text-xs text-slate-200 focus:border-sky-400/50 focus:outline-none"
            >
              {state.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close conversation feed"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-sky-200/15 bg-slate-900/60 text-slate-300 transition-colors hover:border-sky-300/40 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Message & Approval Feed */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {state.messages.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center text-center text-sm text-slate-400">
              <p>Start a voice or text command to talk with Jarvis.</p>
            </div>
          )}

          {state.messages.map((msg: ChatMessage) => {
            const approval = msg.approvalId ? activeApprovalMap.get(msg.approvalId) : undefined;
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div className="mb-1 flex items-center gap-1.5 text-[11px] text-slate-400">
                  <span className="font-medium text-slate-300">
                    {isUser ? 'You' : msg.agentName || 'Jarvis'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {new Date(msg.timestamp).toLocaleTimeString('pt-PT', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>

                <div
                  className={`max-w-[86%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                    isUser
                      ? 'border border-sky-400/30 bg-sky-500/15 text-sky-50'
                      : msg.errorCode
                        ? 'border border-rose-400/35 bg-rose-950/35 text-rose-100'
                        : 'border border-sky-200/10 bg-[#081224]/85 text-slate-200'
                  }`}
                >
                  {msg.errorCode && (
                    <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-rose-300">
                      Error: {msg.errorCode.replace(/_/g, ' ')}
                    </div>
                  )}
                  <SafeRichText text={msg.text} className="whitespace-pre-wrap" />

                  {msg.errorCode && msg.retryable && onRetryLast && (
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => void onRetryLast()}
                      className="mt-2.5 rounded-xl border border-rose-300/40 bg-rose-500/20 px-3 py-1 text-xs font-semibold text-rose-100 transition-colors hover:bg-rose-500/30 disabled:opacity-50"
                    >
                      Retry request
                    </button>
                  )}

                  {msg.routing && state.appearance.showRoutingExplanation && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-sky-200/10 pt-2 font-mono text-[11px] text-slate-400">
                      <span className="rounded border border-sky-400/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-sky-300">
                        {msg.routing.providerId || msg.routing.provider}
                      </span>
                      <span className="font-semibold text-slate-200">
                        {msg.routing.actualModelId || msg.routing.modelName}
                      </span>
                      {msg.routing.requestedModelId &&
                        msg.routing.requestedModelId !== (msg.routing.actualModelId || msg.routing.modelId) && (
                          <span className="text-[10px] text-slate-500">
                            (requested: {msg.routing.requestedModelId})
                          </span>
                        )}
                      <span>· {msg.routing.reason}</span>
                    </div>
                  )}

                  {msg.routing?.requiresConsent && (
                    <button
                      type="button"
                      onClick={() => {
                        const lastPrompt =
                          [...state.messages].reverse().find((m) => m.role === 'user')?.text ??
                          msg.text;
                        void onSendConsent(lastPrompt);
                      }}
                      className="mt-2.5 rounded-xl bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-300"
                    >
                      Authorize Cloud Request
                    </button>
                  )}
                </div>

                {approval && (
                  <div className="glass-surface-amber mt-2.5 w-full max-w-[86%] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-amber-200">
                      <span className="flex items-center gap-2">
                        <ShieldAlert className="h-4 w-4 shrink-0" />
                        {approval.title}
                      </span>
                      <span className="font-mono text-[11px] font-medium text-amber-300">
                        {approval.riskLevel ?? formatPermissionLabel(approval.level)} · L{approval.level}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-amber-100/80">
                      <span>Source: {approval.agentId ?? approval.source}</span>
                      <span>Action: {approval.action}</span>
                      <span>Target: {approval.target}</span>
                      {approval.expiresAt && (
                        <span>Expires: {new Date(approval.expiresAt).toLocaleTimeString()}</span>
                      )}
                    </div>
                    {approval.impact && (
                      <p className="mt-1.5 text-[11px] text-amber-200/90">
                        Impact: {approval.impact}
                      </p>
                    )}
                    <p className="mt-1 text-[11px] text-slate-300">
                      Why required: {approval.riskLevel ?? `Level ${approval.level}`} action requires explicit human authorization bound to this exact payload.
                    </p>
                    <pre className="mt-2.5 overflow-x-auto rounded-xl border border-amber-400/20 bg-[#05080f]/80 p-3 font-mono text-xs text-slate-200 whitespace-pre-wrap">
                      {approval.preview}
                    </pre>
                    {approval.status === 'pending' ? (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void onDecideApproval(
                              approval.id,
                              'approved',
                              'desktop',
                              approval.digest
                            )
                          }
                          className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void onDecideApproval(
                              approval.id,
                              'rejected',
                              'desktop',
                              approval.digest
                            )
                          }
                          className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-950/70 px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-rose-400/50 hover:text-rose-200"
                        >
                          <X className="h-3.5 w-3.5" />
                          Reject
                        </button>
                        {onCancelApproval && (
                          <button
                            type="button"
                            onClick={() => void onCancelApproval(approval.id)}
                            className="rounded-xl border border-slate-700/80 bg-slate-950/60 px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="mt-2 space-y-1 text-xs text-amber-200/90">
                        <div>
                          Decision: <span className="font-semibold capitalize">{approval.status}</span>
                          {approval.decidedBy ? ` via ${approval.decidedBy}` : ''}
                          {approval.executionStatus ? ` · Execution: ${approval.executionStatus}` : ''}
                        </div>
                        {approval.executionResult && (
                          <div className="text-emerald-300">{approval.executionResult}</div>
                        )}
                        {approval.executionError && (
                          <div className="text-rose-300">{approval.executionError}</div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <div ref={messagesEndRef} />
        </div>

        {/* Inline Composer inside Modal */}
        <div className="border-t border-sky-200/10 bg-[#060d1b]/75 px-5 py-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {quickCommands.map((cmd) => (
              <button
                key={cmd.label}
                type="button"
                onClick={() => onInputChange(cmd.text)}
                className="rounded-xl border border-sky-200/12 bg-slate-900/55 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition-colors hover:border-sky-300/35 hover:text-sky-100 whitespace-nowrap"
              >
                {cmd.label}
              </button>
            ))}
          </div>

          {attachment && (
            <div className="flex items-center justify-between rounded-xl border border-sky-400/30 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-100">
              <span className="truncate font-mono">{attachment.name}</span>
              <button
                type="button"
                onClick={onClearAttachment}
                aria-label="Remove attachment"
                className="text-sky-200 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {lastChatError && !sending && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-400/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
              <span className="truncate">
                {lastChatError.errorCode ? `[${lastChatError.errorCode}] ` : ''}
                {lastChatError.message}
              </span>
              {lastChatError.retryable && onRetryLast && (
                <button
                  type="button"
                  onClick={() => void onRetryLast()}
                  className="shrink-0 rounded-lg border border-rose-300/40 px-2.5 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/20"
                >
                  Retry
                </button>
              )}
            </div>
          )}

          <form onSubmit={onSubmit} className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => (voiceState === 'LISTENING' ? onStopVoice() : onStartVoice('ptt'))}
              disabled={state.voiceSettings.micKilled}
              aria-label={voiceState === 'LISTENING' ? 'Stop microphone' : 'Push to talk'}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                voiceState === 'LISTENING'
                  ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                  : 'border-sky-200/15 bg-slate-900/65 text-sky-200 hover:border-sky-300/40'
              }`}
            >
              {voiceState === 'LISTENING' ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => (voiceState === 'SPEAKING' ? onStopSpeaking() : onToggleMicKill())}
              aria-label={voiceState === 'SPEAKING' ? 'Interrupt speech' : 'Mute microphone'}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-200/15 bg-slate-900/65 text-slate-300 transition-colors hover:border-sky-300/40"
            >
              {voiceState === 'SPEAKING' ? (
                <VolumeX className="h-4 w-4 text-amber-300" />
              ) : state.voiceSettings.micKilled ? (
                <MicOff className="h-4 w-4 text-rose-400" />
              ) : (
                <VolumeX className="h-4 w-4 opacity-70" />
              )}
            </button>

            <button
              type="button"
              onClick={onTriggerFile}
              aria-label="Attach screenshot or image"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-200/15 bg-slate-900/65 text-slate-300 transition-colors hover:border-sky-300/40"
            >
              <ImagePlus className="h-4 w-4" />
            </button>

            <input
              type="text"
              value={input}
              onChange={(e) => onInputChange(e.target.value)}
              placeholder='Diga "Olá, Jarvis" ou escreva um comando…'
              aria-label="Modal command input"
              className="min-w-0 flex-1 rounded-xl border border-sky-200/15 bg-[#040a16] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400/50 focus:outline-none"
            />

            {sending ? (
              <button
                type="button"
                onClick={() => onCancelSend?.()}
                aria-label="Cancel request"
                className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-amber-400/45 bg-amber-500/20 px-4 text-xs font-semibold text-amber-100 transition-colors hover:bg-amber-500/30 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" />
                Cancel
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim() && !attachment}
                aria-label="Send message"
                className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-sky-400 px-4 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-300 disabled:bg-slate-800 disabled:text-slate-500 whitespace-nowrap"
              >
                <Send className="h-3.5 w-3.5" />
                Send
              </button>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}
