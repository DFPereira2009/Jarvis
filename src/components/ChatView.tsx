import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Globe,
  Link2,
  Mic,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Unlink,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  BrowserContextDefaultPolicy,
  BrowserContextMode,
  BrowserContextScope,
  ChatMessage,
  JarvisBrowserState,
  OpenJarvisState,
} from '../shared/types';
import { SafeRichText } from './SafeRichText';
import type { ActiveAiContextSummary } from './BrowserView';
import {
  normalizeDomain,
  shouldClearContextAfterSend,
  type PendingBrowserPageContext,
} from '../utils/browserContext';

export type { PendingBrowserPageContext };

export interface ChatErrorBanner {
  message: string;
  errorCode?: string;
  retryable: boolean;
}

export interface ChatConsentChallengeState {
  text: string;
  consentToken: string;
  expiresAt: string;
  sensitiveCategories: string[];
  reason: string;
  source?: 'desktop' | 'voice' | 'android';
  agentId?: string;
  browserContext?: PendingBrowserPageContext;
}

interface ChatViewProps {
  state: OpenJarvisState;
  sending: boolean;
  sendStartedAt?: number | null;
  lastChatError?: ChatErrorBanner | null;
  activeAgentId: string;
  activeAgentName: string;
  activeAiInfo: ActiveAiContextSummary;
  browserState?: JarvisBrowserState | null;
  browserContext: PendingBrowserPageContext | null;
  browserContextNotice?: string | null;
  contextSharingDefault?: BrowserContextDefaultPolicy;
  autoRefreshLocal?: boolean;
  consentChallenge?: ChatConsentChallengeState | null;
  onAttachActivePage?: (scope?: BrowserContextScope) => Promise<void>;
  onRefreshBrowserContext?: (scope?: BrowserContextScope) => Promise<void>;
  onChangeBrowserContextScope?: (scope: BrowserContextScope) => Promise<void>;
  onChangeBrowserContextMode?: (mode: BrowserContextMode) => void;
  onToggleAutoRefreshLocal?: (enabled: boolean) => void;
  onClearBrowserContext: () => void;
  onAuthorizeConsent?: () => Promise<void>;
  onDenyConsent?: () => Promise<void>;
  onSend: (
    text: string,
    opts?: { browserContext?: PendingBrowserPageContext }
  ) => Promise<void>;
  onCancel: () => void;
  onRetryLast: () => Promise<void>;
  onOpenInBrowser: (url: string) => void;
  voiceState?: string;
  voiceNotice?: string | null;
  onStartVoice?: (mode: 'ptt' | 'continuous') => void;
  onStopVoice?: () => void;
  onStopSpeaking?: () => void;
}

export function formatElapsedSeconds(elapsedMs: number): string {
  const safeSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (safeSeconds < 60) return `${safeSeconds}s`;
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function ChatView({
  state,
  sending,
  sendStartedAt = null,
  lastChatError = null,
  activeAgentName,
  activeAiInfo,
  browserState = null,
  browserContext,
  browserContextNotice = null,
  contextSharingDefault = 'ask',
  autoRefreshLocal = false,
  consentChallenge = null,
  onAttachActivePage,
  onRefreshBrowserContext,
  onChangeBrowserContextScope,
  onChangeBrowserContextMode,
  onToggleAutoRefreshLocal,
  onClearBrowserContext,
  onAuthorizeConsent,
  onDenyConsent,
  onSend,
  onCancel,
  onRetryLast,
  onOpenInBrowser,
  voiceState = 'IDLE',
  voiceNotice = null,
  onStartVoice,
  onStopVoice,
  onStopSpeaking,
}: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [refreshingPage, setRefreshingPage] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [state.messages.length, sending, consentChallenge]);

  useEffect(() => {
    if (!sending || !sendStartedAt) {
      setElapsedMs(0);
      return;
    }
    const update = () => setElapsedMs(Math.max(0, Date.now() - sendStartedAt));
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [sending, sendStartedAt]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    const ctxToSend = browserContext ?? undefined;
    setDraft('');
    if (shouldClearContextAfterSend(ctxToSend)) {
      onClearBrowserContext();
    }
    await onSend(trimmed, ctxToSend ? { browserContext: ctxToSend } : undefined);
  };

  const activeBrowserTab =
    browserState?.tabs?.find((t) => t.id === browserState.activeTabId) ??
    browserState?.tabs?.[0] ??
    null;
  const attachedTabLabel = (() => {
    if (!browserContext?.tabId || !browserState?.tabs?.length) return null;
    const idx = browserState.tabs.findIndex((t) => t.id === browserContext.tabId);
    if (idx === -1) return 'Separador fechado';
    return `Separador ${idx + 1}`;
  })();
  const isLocalProvider = activeAiInfo.provider === 'ollama';
  const scopeLabel = (scope?: BrowserContextScope) =>
    scope === 'selection'
      ? 'Seleção'
      : scope === 'metadata'
        ? 'Metadados'
        : 'Página';

  const renderResearchMeta = (msg: ChatMessage) => {
    const meta = msg.researchMeta;
    if (!meta || !meta.needed) return null;
    const exec = meta.executionStatus;
    if (exec === 'not_needed' || exec === 'skipped_intent') return null;

    const isOk = exec ? exec === 'executed' : meta.status === 'ok';
    const isPartial = exec ? exec === 'partial_results' : meta.status === 'partial';
    const isWarning =
      isPartial ||
      exec === 'no_results' ||
      exec === 'not_configured' ||
      exec === 'rate_limited' ||
      exec === 'cancelled' ||
      meta.status === 'blocked' ||
      exec === 'blocked_policy';

    const label = (() => {
      switch (exec) {
        case 'executed':
          return `${meta.sources.length} source(s) via ${meta.providersUsed.join(', ') || 'search'}`;
        case 'partial_results':
          return `${meta.sources.length} source(s) (partial results)`;
        case 'blocked_policy':
          return 'Blocked by security policy';
        case 'not_configured':
          return 'No live search provider configured';
        case 'no_results':
          return `0 results from ${meta.attemptedProviders?.join(', ') || 'attempted provider(s)'}`;
        case 'authentication_error':
          return 'Provider authentication error';
        case 'rate_limited':
          return 'Provider rate limited (cooldown active)';
        case 'timeout':
          return 'Search timed out';
        case 'network_error':
          return 'Search network error';
        case 'cancelled':
          return 'Search cancelled';
        case 'provider_error':
          return 'Search provider error';
        default:
          return isOk
            ? `${meta.sources.length} source(s) via ${meta.providersUsed.join(', ') || 'search'}`
            : meta.status === 'blocked'
              ? 'Blocked by security policy'
              : isPartial
                ? `${meta.sources.length} source(s) (fallback used)`
                : 'Search unavailable';
      }
    })();

    return (
      <div
        className={`mt-2.5 rounded-lg border px-3 py-2 text-[11px] ${
          isOk
            ? 'border-sky-500/25 bg-sky-500/8 text-slate-700 dark:text-slate-300'
            : isWarning
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-900 dark:text-rose-200'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-medium">
            {isOk ? (
              <Globe className="h-3.5 w-3.5 text-sky-500" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5" />
            )}
            <span>Web Research · {label}</span>
            {meta.fallbackUsed && <span className="text-amber-600 dark:text-amber-300">· Fallback</span>}
          </div>
          {typeof meta.durationMs === 'number' && (
            <span className="font-mono text-[10px] opacity-75 tabular-nums">{meta.durationMs} ms</span>
          )}
        </div>

        {meta.query && (
          <div className="mt-1 truncate font-mono text-[10px] opacity-75">
            Query: {meta.query}
            {meta.freshness ? ` · freshness: ${meta.freshness}` : ''}
          </div>
        )}

        {meta.emptyProviders && meta.emptyProviders.length > 0 && (
          <div className="mt-1 text-[10px] opacity-85">
            Returned 0 results: {meta.emptyProviders.join(', ')}
          </div>
        )}

        {meta.skippedProviders && meta.skippedProviders.length > 0 && !isOk && (
          <div className="mt-1 text-[10px] opacity-80">
            Skipped (not run): {meta.skippedProviders.map((s) => `${s.provider} [${s.code}]`).join(', ')}
          </div>
        )}

        {meta.errors.length > 0 && (
          <div className="mt-1.5 space-y-0.5 opacity-90">
            {meta.errors.slice(0, 3).map((err, i) => (
              <div key={`${err.provider}-${i}`}>
                {err.provider} [{err.code}]: {err.message}
              </div>
            ))}
          </div>
        )}

        {meta.sources.length > 0 && (
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {meta.sources.map((src, i) => (
              <button
                key={`${src.url}-${i}`}
                type="button"
                onClick={() => onOpenInBrowser(src.url)}
                className="flex items-start justify-between gap-2 rounded-lg border border-slate-300/60 bg-white/75 px-2.5 py-2 text-left transition-colors hover:border-sky-400/60 dark:border-sky-200/12 dark:bg-slate-950/60 dark:hover:border-sky-300/40"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-slate-900 dark:text-slate-100">
                    {src.title}
                  </div>
                  <div className="truncate font-mono text-[10px] text-slate-500">{src.domain}</div>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-sky-600 dark:text-sky-300">
                  Open
                  <ExternalLink className="h-3 w-3" />
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const executionTierLabel =
    activeAiInfo.executionTier === 'vram'
      ? 'Fits in VRAM'
      : activeAiInfo.executionTier === 'offload'
        ? 'VRAM + RAM offload'
        : activeAiInfo.executionTier === 'exceeds_ram'
          ? 'Exceeds est. RAM'
          : activeAiInfo.executionTier === 'unknown'
            ? 'Unknown fit'
            : activeAiInfo.executionTier === 'unavailable'
              ? 'Unavailable'
              : null;

  const isColdLoadWait = sending && activeAiInfo.provider === 'ollama' && elapsedMs >= 10_000;

  return (
    <div className="flex h-[calc(100vh-5.5rem)] min-h-[520px] flex-col rounded-xl border border-slate-300/60 bg-white/70 overflow-hidden dark:border-sky-200/12 dark:bg-slate-950/75">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-300/60 px-5 py-3 dark:border-sky-200/10">
        <div className="min-w-0">
          <h1 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            AI Chat · {activeAgentName}
          </h1>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>
              {activeAiInfo.provider === 'ollama' ? 'Local processing' : 'Cloud processing'} ·{' '}
              {activeAiInfo.providerLabel} ({activeAiInfo.modelName})
            </span>
            {executionTierLabel && (
              <span
                className={`font-medium ${
                  activeAiInfo.executionTier === 'unavailable'
                    ? 'text-rose-600 dark:text-rose-300'
                    : activeAiInfo.executionTier === 'exceeds_ram'
                      ? 'text-amber-600 dark:text-amber-300'
                      : activeAiInfo.executionTier === 'offload'
                        ? 'text-amber-700 dark:text-amber-200'
                        : activeAiInfo.executionTier === 'unknown'
                          ? 'text-slate-600 dark:text-slate-400'
                          : 'text-emerald-700 dark:text-emerald-300'
                }`}
              >
                · {executionTierLabel}
              </span>
            )}
          </div>
          {activeAiInfo.warning && (
            <div
              className={`mt-1 flex items-center gap-1.5 text-[11px] ${
                activeAiInfo.blocked
                  ? 'text-rose-600 dark:text-rose-300'
                  : 'text-amber-700 dark:text-amber-300'
              }`}
            >
              <AlertTriangle className="h-3 w-3 shrink-0" />
              <span className="truncate">{activeAiInfo.warning}</span>
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onAttachActivePage && contextSharingDefault !== 'off' && (
            <button
              type="button"
              disabled={refreshingPage || !activeBrowserTab?.url || activeBrowserTab.url === 'about:blank'}
              onClick={async () => {
                setRefreshingPage(true);
                try {
                  await onAttachActivePage('page');
                } finally {
                  setRefreshingPage(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/45 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-500/20 disabled:opacity-45 dark:text-sky-200"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>Usar página aberta</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenInBrowser(activeBrowserTab?.url || 'https://duckduckgo.com')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/80 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-sky-200/15 dark:text-slate-300 dark:hover:bg-slate-900"
          >
            <Globe className="h-3.5 w-3.5" />
            <span>Open Browser</span>
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {state.messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center text-center py-12 text-slate-500">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Ask {activeAgentName} anything
            </p>
            <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
              Web research runs automatically when needed for both local Ollama and cloud models. Sources appear inline and open right inside Jarvis Browser.
            </p>
          </div>
        )}

        {state.messages.map((msg) => {
          const isUser = msg.role === 'user';
          const isError = Boolean(msg.errorCode);
          return (
            <div key={msg.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[85%] rounded-2xl border px-4 py-3 text-sm leading-relaxed ${
                  isUser
                    ? 'border-sky-500/30 bg-sky-500/12 text-slate-900 dark:text-slate-100'
                    : isError
                      ? 'border-rose-500/35 bg-rose-500/10 text-rose-900 dark:text-rose-200'
                      : 'border-slate-300/60 bg-white/85 text-slate-900 dark:border-sky-200/10 dark:bg-slate-900/70 dark:text-slate-100'
                }`}
              >
                <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    {isUser ? 'You' : msg.agentName || activeAgentName}
                  </span>
                  {msg.routing && (
                    <span>
                      · {msg.routing.provider === 'ollama' ? 'Local' : 'Cloud'} ·{' '}
                      {msg.routing.actualModelId || msg.routing.modelName}
                    </span>
                  )}
                  <span className="font-mono text-[10px] tabular-nums">
                    {new Date(msg.timestamp).toLocaleTimeString('pt-PT')}
                  </span>
                </div>

                {msg.fallbackWarning && (
                  <div
                    role="alert"
                    className="mb-2 flex flex-wrap items-start justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/12 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200"
                  >
                    <div className="flex min-w-0 items-start gap-1.5">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        <strong>Model response unavailable (fallback shown):</strong>{' '}
                        {msg.fallbackWarning.message}
                        {msg.fallbackWarning.errorCode ? ` [${msg.fallbackWarning.errorCode}]` : ''}
                      </span>
                    </div>
                    {msg.fallbackWarning.retryable !== false && (
                      <button
                        type="button"
                        onClick={() => void onRetryLast()}
                        className="inline-flex shrink-0 items-center gap-1 font-medium underline"
                      >
                        <RefreshCw className="h-3 w-3" />
                        Retry
                      </button>
                    )}
                  </div>
                )}

                {msg.browserContext && (
                  <div className="mb-2 space-y-1 rounded-lg border border-slate-300/60 bg-slate-100/70 px-2.5 py-1.5 text-[11px] text-slate-700 dark:border-sky-200/10 dark:bg-slate-950/60 dark:text-slate-300">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Globe className="h-3 w-3 shrink-0 text-sky-500" />
                      <span className="truncate font-medium">
                        {scopeLabel(msg.browserContext.scope)}: {msg.browserContext.title}
                      </span>
                      <span className="font-mono text-[10px] opacity-75">
                        ({normalizeDomain(msg.browserContext.url)})
                      </span>
                      <span className="text-[10px] opacity-80">
                        ·{' '}
                        {msg.browserContext.scope === 'metadata'
                          ? 'só metadados'
                          : `${msg.browserContext.textLength.toLocaleString()} chars`}
                        {msg.browserContext.processingMode
                          ? ` · ${msg.browserContext.processingMode === 'cloud' ? 'Cloud' : 'Local'}`
                          : ''}
                        {msg.browserContext.stale ? ' · desatualizado' : ''}
                      </span>
                    </div>
                    {msg.browserContext.truncated && (
                      <div className="text-[10px] text-amber-700 dark:text-amber-300">
                        {msg.browserContext.truncatedReason ||
                          'Conteúdo truncado para respeitar o limite de contexto.'}
                      </div>
                    )}
                    {msg.browserContext.redactedCount && msg.browserContext.redactedCount > 0 ? (
                      <div className="text-[10px] text-emerald-700 dark:text-emerald-300">
                        {msg.browserContext.redactedCount} padrão(ões) sensível(is) mascarado(s) antes do envio.
                      </div>
                    ) : null}
                    {msg.browserContext.injectionFlags && msg.browserContext.injectionFlags.length > 0 && (
                      <div className="flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        <span>
                          Padrões suspeitos isolados como dados não confiáveis ({msg.browserContext.injectionFlags.join(', ')}).
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <SafeRichText
                  text={msg.text}
                  className="whitespace-pre-wrap text-[13.5px]"
                  onOpenUrl={onOpenInBrowser}
                />

                {renderResearchMeta(msg)}

                {isError && msg.retryable && (
                  <button
                    type="button"
                    onClick={() => void onRetryLast()}
                    className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-rose-700 underline dark:text-rose-200"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Retry
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {sending && (
          <div className="flex justify-start">
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-300/60 bg-white/80 px-4 py-2.5 text-xs text-slate-600 dark:border-sky-200/10 dark:bg-slate-900/60 dark:text-slate-300">
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-500" />
              <span>
                {isColdLoadWait
                  ? 'Loading large local model into memory & generating...'
                  : 'Thinking & verifying sources...'}
              </span>
              {sendStartedAt && (
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {formatElapsedSeconds(elapsedMs)}
                </span>
              )}
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Browser context chip + error banner + composer */}
      <div className="border-t border-slate-300/60 bg-white/85 px-4 py-3 dark:border-sky-200/10 dark:bg-slate-950/85">
        {lastChatError && !sending && (
          <div
            role="alert"
            className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-900 dark:text-rose-200"
          >
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words">
                {lastChatError.message}
                {lastChatError.errorCode ? ` [${lastChatError.errorCode}]` : ''}
              </span>
            </div>
            {lastChatError.retryable && (
              <button
                type="button"
                onClick={() => void onRetryLast()}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-500/35 px-2 py-1 text-[11px] font-medium hover:bg-rose-500/15"
              >
                <RefreshCw className="h-3 w-3" />
                Retry
              </button>
            )}
          </div>
        )}

        {consentChallenge && (
          <div
            role="alertdialog"
            aria-label="Autorização de envio para Cloud"
            className="mb-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-950 dark:text-amber-100"
          >
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-semibold">Autorização necessária para envio Cloud</div>
                <p className="text-[11px] opacity-90">{consentChallenge.reason}</p>
                {consentChallenge.sensitiveCategories.length > 0 && (
                  <div className="text-[11px] font-medium">
                    Categorias detetadas: {consentChallenge.sensitiveCategories.join(', ')}
                  </div>
                )}
                {consentChallenge.browserContext && (
                  <div className="truncate font-mono text-[10px] opacity-80">
                    Página: {consentChallenge.browserContext.title} ({normalizeDomain(consentChallenge.browserContext.url)}) · {scopeLabel(consentChallenge.browserContext.scope)}
                  </div>
                )}
                <div className="flex flex-wrap gap-2 pt-1.5">
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => void onAuthorizeConsent?.()}
                    className="rounded-lg bg-amber-400 px-3 py-1.5 text-[11px] font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                  >
                    Autorizar envio Cloud
                  </button>
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => void onDenyConsent?.()}
                    className="rounded-lg border border-amber-500/40 px-3 py-1.5 text-[11px] font-medium hover:bg-amber-500/15 disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {browserContextNotice && !sending && (
          <div className="mb-2 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{browserContextNotice}</span>
          </div>
        )}

        {browserContext && (
          <div
            className={`mb-2 space-y-2 rounded-lg border px-3 py-2 text-xs ${
              browserContext.stale
                ? 'border-amber-500/45 bg-amber-500/10 text-amber-950 dark:text-amber-100'
                : 'border-sky-400/40 bg-sky-500/10 text-sky-900 dark:text-sky-200'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Globe className="h-3.5 w-3.5 shrink-0" />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 truncate">
                    <strong className="truncate">{browserContext.title}</strong>
                    {attachedTabLabel && (
                      <span className="font-mono text-[10px] opacity-75">[{attachedTabLabel}]</span>
                    )}
                    <span className="font-medium text-[10px] uppercase tracking-wide opacity-85">
                      · {browserContext.stale ? 'Desatualizado' : 'Ativo'}
                    </span>
                    <span className="text-[10px] opacity-80">
                      · {isLocalProvider ? 'Local' : 'Cloud'}
                    </span>
                  </div>
                  <div className="truncate font-mono text-[10px] opacity-75">
                    {browserContext.url} ·{' '}
                    {browserContext.scope === 'metadata'
                      ? 'apenas metadados'
                      : `${browserContext.text.length.toLocaleString()} chars`}
                    {browserContext.truncated ? ' (truncado)' : ''}
                    {browserContext.staleReason ? ` · ${browserContext.staleReason}` : ''}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {onRefreshBrowserContext && (
                  <button
                    type="button"
                    disabled={refreshingPage}
                    onClick={async () => {
                      setRefreshingPage(true);
                      try {
                        await onRefreshBrowserContext(browserContext.scope ?? 'page');
                      } finally {
                        setRefreshingPage(false);
                      }
                    }}
                    aria-label="Atualizar contexto do navegador"
                    className="inline-flex items-center gap-1 rounded-md border border-current/25 px-2 py-1 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${refreshingPage ? 'animate-spin' : ''}`} />
                    <span>Atualizar</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClearBrowserContext}
                  aria-label="Desvincular página do chat"
                  className="inline-flex items-center gap-1 rounded-md border border-current/25 px-2 py-1 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <Unlink className="h-3 w-3" />
                  <span>Desvincular</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-current/15 pt-1.5 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5">
                  <span className="opacity-80">Âmbito:</span>
                  <select
                    aria-label="Âmbito do contexto do navegador"
                    value={browserContext.scope ?? 'page'}
                    onChange={(e) => {
                      const nextScope = e.target.value as BrowserContextScope;
                      void onChangeBrowserContextScope?.(nextScope);
                    }}
                    className="rounded border border-current/25 bg-white/80 px-1.5 py-0.5 text-[11px] text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="page">Página inteira</option>
                    <option value="selection">Apenas seleção</option>
                    <option value="metadata">Só metadados</option>
                  </select>
                </label>

                <label className="inline-flex items-center gap-1.5">
                  <span className="opacity-80">Modo:</span>
                  <select
                    aria-label="Modo de vinculação do navegador"
                    value={browserContext.mode ?? 'one_shot'}
                    onChange={(e) => {
                      onChangeBrowserContextMode?.(e.target.value as BrowserContextMode);
                    }}
                    className="rounded border border-current/25 bg-white/80 px-1.5 py-0.5 text-[11px] text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="one_shot">Só próxima mensagem</option>
                    <option value="linked">Vinculado à conversa</option>
                  </select>
                </label>
              </div>

              {isLocalProvider && (browserContext.mode ?? 'one_shot') === 'linked' && onToggleAutoRefreshLocal ? (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[10px]">
                  <input
                    type="checkbox"
                    checked={autoRefreshLocal}
                    onChange={(e) => onToggleAutoRefreshLocal(e.target.checked)}
                    className="h-3.5 w-3.5 accent-sky-500"
                  />
                  <span>Auto-atualizar (apenas Local)</span>
                </label>
              ) : !isLocalProvider && browserContext.stale ? (
                <span className="text-[10px] font-medium">
                  Cloud: não envia novo conteúdo sem atualização e autorização manual.
                </span>
              ) : null}
            </div>
          </div>
        )}

        {voiceNotice && (
          <div className="mb-2 rounded-lg border border-amber-400/35 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
            {voiceNotice}
          </div>
        )}
        <form onSubmit={(e) => void handleSubmit(e)} className="flex items-end gap-2">
          {onStartVoice && onStopVoice && (
            <button
              type="button"
              disabled={state.voiceSettings.micKilled}
              onClick={() => (voiceState === 'LISTENING' ? onStopVoice() : onStartVoice('ptt'))}
              aria-label={voiceState === 'LISTENING' ? 'Parar microfone' : 'Falar com o Jarvis'}
              className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                voiceState === 'LISTENING'
                  ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-300'
                  : 'border-slate-300/80 bg-white text-slate-700 hover:border-sky-400 dark:border-sky-200/15 dark:bg-slate-900 dark:text-sky-200'
              } disabled:opacity-40`}
            >
              {voiceState === 'LISTENING' ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
          )}
          {voiceState === 'SPEAKING' && onStopSpeaking && (
            <button
              type="button"
              onClick={onStopSpeaking}
              aria-label="Interromper fala do Jarvis"
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-400/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
            >
              <VolumeX className="h-4 w-4" />
            </button>
          )}
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            rows={2}
            placeholder={
              voiceState === 'LISTENING'
                ? 'A ouvir... clique novamente para terminar e transcrever.'
                : voiceState === 'PROCESSING'
                  ? 'A transcrever áudio offline...'
                  : browserContext
                    ? 'Ask a question about the attached webpage...'
                    : `Message ${activeAgentName}... (Shift+Enter for new line)`
            }
            className="flex-1 resize-none rounded-xl border border-slate-300/80 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-400 focus:outline-none dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
          />
          {sending ? (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Cancel response"
              className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-rose-500 px-4 text-xs font-semibold text-white hover:bg-rose-400"
            >
              <Square className="h-3.5 w-3.5" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!draft.trim()}
              aria-label="Send message"
              className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Send</span>
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
