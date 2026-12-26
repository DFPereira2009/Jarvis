import type {
  BrowserContextDefaultPolicy,
  BrowserContextMode,
  BrowserContextScope,
  JarvisBrowserState,
  JarvisBrowserTab,
} from '../shared/types';

export interface PendingBrowserPageContext {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
  originalChars?: number;
  scope?: BrowserContextScope;
  mode?: BrowserContextMode;
  tabId?: string;
  capturedAt?: string;
  navigationRevision?: number;
  stale?: boolean;
  staleReason?: string;
  selectionEmpty?: boolean;
  redactedCount?: number;
}

export interface BrowserContextSyncResult {
  nextContext: PendingBrowserPageContext;
  shouldAutoRefreshLocal: boolean;
  changed: boolean;
}

export function normalizeDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

export function shouldClearContextAfterSend(
  context: PendingBrowserPageContext | null | undefined
): boolean {
  if (!context) return false;
  return (context.mode ?? 'one_shot') !== 'linked';
}

export function canAttachContextUnderPolicy(
  policy: BrowserContextDefaultPolicy | undefined,
  provider: 'ollama' | 'cloud'
): { allowed: boolean; requiresExplicitShare: boolean; reason?: string } {
  const effective = policy ?? 'ask';
  if (effective === 'off') {
    return {
      allowed: false,
      requiresExplicitShare: true,
      reason: 'A partilha de contexto do navegador está desativada nas Definições.',
    };
  }
  if (effective === 'session_local') {
    if (provider === 'ollama') {
      return { allowed: true, requiresExplicitShare: false };
    }
    return {
      allowed: true,
      requiresExplicitShare: true,
      reason: 'O destino atual é Cloud — requer autorização explícita antes de enviar conteúdo.',
    };
  }
  return { allowed: true, requiresExplicitShare: true };
}

/**
 * Evaluates live browser state against the attached browser context.
 * Detects tab switch, URL change, SPA navigation revision bump, and title change.
 * Never allows automatic content refresh for cloud providers.
 */
export function evaluateBrowserContextFreshness(params: {
  attached: PendingBrowserPageContext;
  browserState: JarvisBrowserState | null;
  provider: 'ollama' | 'cloud';
  autoRefreshLocal: boolean;
}): BrowserContextSyncResult {
  const { attached, browserState, provider, autoRefreshLocal } = params;
  if (!browserState || !browserState.tabs || browserState.tabs.length === 0) {
    return { nextContext: attached, shouldAutoRefreshLocal: false, changed: false };
  }

  const activeTab: JarvisBrowserTab | undefined =
    browserState.tabs.find((t) => t.id === browserState.activeTabId) ?? browserState.tabs[0];
  const sameTab: JarvisBrowserTab | undefined = attached.tabId
    ? browserState.tabs.find((t) => t.id === attached.tabId)
    : undefined;

  let staleReason: string | null = null;
  let targetTab = sameTab ?? activeTab;

  if (attached.tabId && !sameTab) {
    staleReason = 'O separador anexado foi fechado.';
    targetTab = activeTab;
  } else if (attached.tabId && activeTab && activeTab.id !== attached.tabId) {
    staleReason = 'Mudou para outro separador do navegador.';
    targetTab = activeTab;
  } else if (targetTab) {
    if (targetTab.url && targetTab.url !== attached.url) {
      staleReason = 'O URL da página mudou.';
    } else if (
      typeof attached.navigationRevision === 'number' &&
      typeof targetTab.navigationRevision === 'number' &&
      targetTab.navigationRevision !== attached.navigationRevision
    ) {
      staleReason = 'A página foi recarregada ou navegada.';
    } else if (
      targetTab.title &&
      attached.title &&
      targetTab.title !== attached.title &&
      targetTab.url === attached.url
    ) {
      staleReason = 'O título da página foi atualizado.';
    }
  }

  if (!staleReason) {
    if (!attached.stale) {
      return { nextContext: attached, shouldAutoRefreshLocal: false, changed: false };
    }
    return { nextContext: attached, shouldAutoRefreshLocal: false, changed: false };
  }

  const alreadySameStale =
    attached.stale === true && attached.staleReason === staleReason;
  const nextContext: PendingBrowserPageContext = alreadySameStale
    ? attached
    : {
        ...attached,
        stale: true,
        staleReason,
      };

  const isLocal = provider === 'ollama';
  const isLinked = (attached.mode ?? 'one_shot') === 'linked';
  const hasPublicTarget =
    Boolean(targetTab?.url) && /^https?:\/\//i.test(targetTab!.url);
  // Cloud NEVER auto-refreshes or auto-sends updated content.
  // Local auto-refreshes ONLY when user explicitly enabled autoRefreshLocal AND mode is linked.
  const shouldAutoRefreshLocal =
    Boolean(isLocal && isLinked && autoRefreshLocal && hasPublicTarget && !targetTab?.loading);

  return {
    nextContext,
    shouldAutoRefreshLocal,
    changed: !alreadySameStale,
  };
}
