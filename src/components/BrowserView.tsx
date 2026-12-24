import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  Clock,
  Download,
  ExternalLink,
  Globe,
  Home,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  JarvisBrowserBookmark,
  JarvisBrowserHistoryEntry,
  JarvisBrowserPageContent,
  JarvisBrowserState,
} from '../shared/types';
import { apiFetch } from '../utils/apiClient';

const WEB_BOOKMARKS_KEY = 'jarvis.browser.web.bookmarks';
const WEB_HISTORY_KEY = 'jarvis.browser.web.history';

export interface ActiveAiContextSummary {
  provider: 'ollama' | 'cloud';
  providerLabel: string;
  modelName: string;
}

interface BrowserViewProps {
  pendingUrl?: string | null;
  onConsumePendingUrl?: () => void;
  defaultHomeUrl?: string;
  defaultSearchEngineUrl?: string;
  externalIntegrationsAuthorized: boolean;
  activeAiInfo: ActiveAiContextSummary;
  onAskJarvisWithPage: (payload: { url: string; title: string; text: string; truncated: boolean }) => void;
  onOpenSecuritySettings: () => void;
}

type DrawerTab = 'bookmarks' | 'history' | 'downloads';

function loadWebList<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function saveWebList<T>(key: string, items: T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(items.slice(0, 100)));
  } catch {
    // ignore storage errors
  }
}

export function BrowserView({
  pendingUrl = null,
  onConsumePendingUrl,
  defaultHomeUrl = 'https://duckduckgo.com',
  defaultSearchEngineUrl = 'https://duckduckgo.com/?q={query}',
  externalIntegrationsAuthorized,
  activeAiInfo,
  onAskJarvisWithPage,
  onOpenSecuritySettings,
}: BrowserViewProps) {
  const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
  const isNativeBrowser = Boolean(
    bridge &&
      typeof bridge.browserGetState === 'function' &&
      typeof bridge.browserSetBounds === 'function' &&
      typeof bridge.browserSetVisible === 'function'
  );

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [nativeState, setNativeState] = useState<JarvisBrowserState | null>(null);
  const [addressDraft, setAddressDraft] = useState('');
  const [drawerTab, setDrawerTab] = useState<DrawerTab | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Ask Jarvis page-context consent state
  const [askConsentOpen, setAskConsentOpen] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractedPage, setExtractedPage] = useState<JarvisBrowserPageContent | null>(null);

  // Non-Electron safe public-URL reader fallback state
  const [webUrl, setWebUrl] = useState('');
  const [webLoading, setWebLoading] = useState(false);
  const [webPage, setWebPage] = useState<{
    url: string;
    title: string;
    text: string;
    domain: string;
    fetchedAt: string;
  } | null>(null);
  const [webBookmarks, setWebBookmarks] = useState<JarvisBrowserBookmark[]>(() =>
    loadWebList<JarvisBrowserBookmark>(WEB_BOOKMARKS_KEY)
  );
  const [webHistory, setWebHistory] = useState<JarvisBrowserHistoryEntry[]>(() =>
    loadWebList<JarvisBrowserHistoryEntry>(WEB_HISTORY_KEY)
  );

  const activeTab = useMemo(() => {
    if (!nativeState) return null;
    return nativeState.tabs.find((t) => t.id === nativeState.activeTabId) ?? nativeState.tabs[0] ?? null;
  }, [nativeState]);

  const isOverlayOpen = Boolean(drawerTab || askConsentOpen);

  const syncBounds = useCallback(() => {
    if (!isNativeBrowser || !bridge?.browserSetBounds || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    void bridge.browserSetBounds({
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    });
  }, [bridge, isNativeBrowser]);

  // Mount & sync native WebContentsView lifecycle
  useEffect(() => {
    if (!isNativeBrowser || !bridge?.browserGetState || !bridge.browserSetVisible) return;
    let active = true;

    bridge
      .browserGetState()
      .then((next) => {
        if (!active || !next) return;
        setNativeState(next);
      })
      .catch(() => {});

    const unsubscribe =
      typeof bridge.onBrowserStateChange === 'function'
        ? bridge.onBrowserStateChange((next) => {
            if (active && next) setNativeState(next);
          })
        : () => {};

    if (bridge.browserUpdateSettings) {
      void bridge.browserUpdateSettings({
        homeUrl: defaultHomeUrl,
        searchEngineUrl: defaultSearchEngineUrl,
      });
    }

    return () => {
      active = false;
      unsubscribe();
      void bridge.browserSetVisible?.(false);
    };
  }, [bridge, defaultHomeUrl, defaultSearchEngineUrl, isNativeBrowser]);

  // Hide native WebContentsView whenever an in-app drawer or consent modal is open so it cannot cover React overlays
  useEffect(() => {
    if (!isNativeBrowser || !bridge?.browserSetVisible) return;
    void bridge.browserSetVisible(!isOverlayOpen);
    if (!isOverlayOpen) {
      const raf = requestAnimationFrame(syncBounds);
      return () => cancelAnimationFrame(raf);
    }
  }, [bridge, isNativeBrowser, isOverlayOpen, syncBounds]);

  // Track viewport size/position
  useEffect(() => {
    if (!isNativeBrowser || !viewportRef.current) return;
    const el = viewportRef.current;
    const observer = new ResizeObserver(() => syncBounds());
    observer.observe(el);
    window.addEventListener('resize', syncBounds);
    syncBounds();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncBounds);
    };
  }, [isNativeBrowser, syncBounds]);

  // Keep address bar in sync with active tab
  useEffect(() => {
    if (isNativeBrowser && activeTab) {
      setAddressDraft(activeTab.url === 'about:blank' ? '' : activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url, isNativeBrowser]);

  const handleWebRead = useCallback(
    async (rawInput: string) => {
      const target = rawInput.trim();
      if (!target) return;
      if (!externalIntegrationsAuthorized) {
        setErrorMsg('External web access is disabled in Security Settings.');
        return;
      }
      const normalized = /^https?:\/\//i.test(target) ? target : `https://${target}`;
      setWebLoading(true);
      setErrorMsg(null);
      setNoticeMsg(null);
      try {
        const resp = await apiFetch('/api/research/fetch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: normalized }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.error) {
          throw new Error(data.error || `Failed to read page (HTTP ${resp.status}).`);
        }
        const page = data.page ?? data;
        const entry = {
          url: String(page.url || normalized),
          title: String(page.title || normalized),
          text: String(page.text || page.excerpt || ''),
          domain: (() => {
            try {
              return new URL(String(page.url || normalized)).hostname;
            } catch {
              return normalized;
            }
          })(),
          fetchedAt: new Date().toISOString(),
        };
        setWebPage(entry);
        setWebUrl(entry.url);
        setAddressDraft(entry.url);
        const nextHistory = [
          { id: `wh-${Date.now()}`, url: entry.url, title: entry.title, visitedAt: entry.fetchedAt },
          ...webHistory.filter((h) => h.url !== entry.url),
        ].slice(0, 100);
        setWebHistory(nextHistory);
        saveWebList(WEB_HISTORY_KEY, nextHistory);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to fetch public page.');
      } finally {
        setWebLoading(false);
      }
    },
    [externalIntegrationsAuthorized, webHistory]
  );

  // Handle incoming "Open in Browser" URL from ResearchView / AI Chat
  useEffect(() => {
    if (!pendingUrl) return;
    if (isNativeBrowser && bridge?.browserCreateTab) {
      void bridge.browserCreateTab(pendingUrl, true).then((res) => {
        if (!res.ok && res.error) setErrorMsg(res.error);
      });
    } else {
      setAddressDraft(pendingUrl);
      void handleWebRead(pendingUrl);
    }
    onConsumePendingUrl?.();
  }, [bridge, handleWebRead, isNativeBrowser, onConsumePendingUrl, pendingUrl]);

  const handleSubmitAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = addressDraft.trim();
    if (!input) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    if (isNativeBrowser && bridge?.browserNavigate) {
      const res = await bridge.browserNavigate(input, activeTab?.id);
      if (!res.ok) setErrorMsg(res.error || 'Navigation blocked.');
    } else {
      await handleWebRead(input);
    }
  };

  const handleOpenAskJarvis = async () => {
    setErrorMsg(null);
    setExtracting(true);
    setAskConsentOpen(true);
    setExtractedPage(null);
    try {
      if (isNativeBrowser && bridge?.browserExtractActivePage) {
        const result = await bridge.browserExtractActivePage();
        setExtractedPage(result);
        if (!result.ok) setErrorMsg(result.error || 'Unable to extract page text.');
      } else if (webPage) {
        setExtractedPage({
          ok: true,
          url: webPage.url,
          title: webPage.title,
          text: webPage.text.slice(0, 12_000),
          textLength: webPage.text.length,
          truncated: webPage.text.length > 12_000,
        });
      } else {
        setExtractedPage({ ok: false, error: 'Open a public webpage first before asking Jarvis.' });
      }
    } catch (err) {
      setExtractedPage({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to extract page content.',
      });
    } finally {
      setExtracting(false);
    }
  };

  const isCurrentBookmarked = useMemo(() => {
    const url = isNativeBrowser ? activeTab?.url : webPage?.url;
    if (!url) return false;
    const list = isNativeBrowser ? nativeState?.bookmarks ?? [] : webBookmarks;
    return list.some((b) => b.url === url);
  }, [activeTab?.url, isNativeBrowser, nativeState?.bookmarks, webBookmarks, webPage?.url]);

  const handleToggleBookmark = async () => {
    const url = isNativeBrowser ? activeTab?.url : webPage?.url;
    const title = isNativeBrowser ? activeTab?.title : webPage?.title;
    if (!url || url === 'about:blank') return;
    if (isNativeBrowser && bridge?.browserToggleBookmark) {
      const res = await bridge.browserToggleBookmark(url, title);
      if (!res.ok && res.error) setErrorMsg(res.error);
    } else {
      const exists = webBookmarks.some((b) => b.url === url);
      const next = exists
        ? webBookmarks.filter((b) => b.url !== url)
        : [{ id: `wb-${Date.now()}`, url, title: title || url, createdAt: new Date().toISOString() }, ...webBookmarks];
      setWebBookmarks(next);
      saveWebList(WEB_BOOKMARKS_KEY, next);
    }
  };

  const bookmarksList = isNativeBrowser ? nativeState?.bookmarks ?? [] : webBookmarks;
  const historyList = isNativeBrowser ? nativeState?.history ?? [] : webHistory;
  const downloadsList = isNativeBrowser ? nativeState?.downloads ?? [] : [];

  return (
    <div className="flex h-[calc(100vh-5.5rem)] min-h-[520px] flex-col rounded-xl border border-slate-300/60 bg-white/70 overflow-hidden dark:border-sky-200/12 dark:bg-slate-950/75">
      {/* Native Browser Tabs Bar */}
      {isNativeBrowser && (
        <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-300/60 bg-slate-100/80 px-2 pt-1.5 dark:border-sky-200/10 dark:bg-slate-900/70">
          {(nativeState?.tabs ?? []).map((tab) => {
            const isActive = tab.id === activeTab?.id;
            return (
              <div
                key={tab.id}
                className={`group flex max-w-[220px] min-w-[120px] shrink-0 items-center gap-2 rounded-t-lg border border-b-0 px-2.5 py-1.5 text-xs transition-colors ${
                  isActive
                    ? 'border-slate-300/80 bg-white text-slate-900 dark:border-sky-200/15 dark:bg-slate-950 dark:text-slate-100'
                    : 'border-transparent text-slate-600 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-slate-800/60'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void bridge?.browserSelectTab?.(tab.id)}
                  className="flex flex-1 items-center gap-1.5 min-w-0 text-left"
                >
                  {tab.loading ? (
                    <RefreshCw className="h-3 w-3 shrink-0 animate-spin text-sky-500" />
                  ) : (
                    <Globe className="h-3 w-3 shrink-0 text-slate-400" />
                  )}
                  <span className="truncate">{tab.title || 'New Tab'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void bridge?.browserCloseTab?.(tab.id)}
                  aria-label={`Close ${tab.title || 'tab'}`}
                  className="rounded p-0.5 text-slate-400 opacity-70 hover:bg-slate-200 hover:text-slate-900 hover:opacity-100 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => void bridge?.browserCreateTab?.(defaultHomeUrl, true)}
            aria-label="New tab"
            title="New tab"
            className="mb-1 ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/80 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Navigation Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-300/60 bg-white/90 px-3 py-2 dark:border-sky-200/10 dark:bg-slate-950/90">
        {isNativeBrowser && (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => void bridge?.browserGoBack?.(activeTab?.id)}
              disabled={!activeTab?.canGoBack}
              aria-label="Go back"
              className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-200/70 disabled:opacity-35 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void bridge?.browserGoForward?.(activeTab?.id)}
              disabled={!activeTab?.canGoForward}
              aria-label="Go forward"
              className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-200/70 disabled:opacity-35 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() =>
                activeTab?.loading
                  ? void bridge?.browserStop?.(activeTab.id)
                  : void bridge?.browserReload?.(activeTab?.id)
              }
              aria-label={activeTab?.loading ? 'Stop loading' : 'Reload page'}
              className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {activeTab?.loading ? <X className="h-4 w-4" /> : <RotateCcw className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => void bridge?.browserNavigate?.(defaultHomeUrl, activeTab?.id)}
              aria-label="Home"
              className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Home className="h-4 w-4" />
            </button>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmitAddress(e)} className="relative flex min-w-[200px] flex-1 items-center">
          <Lock className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={addressDraft}
            onChange={(e) => setAddressDraft(e.target.value)}
            placeholder={isNativeBrowser ? 'Search or enter https:// URL...' : 'Enter public https:// URL to read safely...'}
            aria-label="Address bar"
            className="w-full rounded-lg border border-slate-300/80 bg-slate-50 py-1.5 pl-8 pr-3 font-mono text-xs text-slate-900 focus:border-sky-400 focus:bg-white focus:outline-none dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
          />
        </form>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void handleToggleBookmark()}
            aria-label={isCurrentBookmarked ? 'Remove bookmark' : 'Add bookmark'}
            title={isCurrentBookmarked ? 'Remove bookmark' : 'Bookmark page'}
            className="rounded-lg p-1.5 text-slate-700 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {isCurrentBookmarked ? (
              <BookmarkCheck className="h-4 w-4 text-sky-500" />
            ) : (
              <Bookmark className="h-4 w-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setDrawerTab(drawerTab === 'bookmarks' ? null : 'bookmarks')}
            aria-label="Bookmarks"
            title="Bookmarks"
            className={`rounded-lg px-2 py-1.5 text-xs font-medium transition-colors ${
              drawerTab === 'bookmarks'
                ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            Bookmarks
          </button>
          <button
            type="button"
            onClick={() => setDrawerTab(drawerTab === 'history' ? null : 'history')}
            aria-label="History"
            title="History"
            className={`rounded-lg p-1.5 transition-colors ${
              drawerTab === 'history'
                ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            <Clock className="h-4 w-4" />
          </button>
          {isNativeBrowser && (
            <button
              type="button"
              onClick={() => setDrawerTab(drawerTab === 'downloads' ? null : 'downloads')}
              aria-label="Downloads"
              title="Downloads"
              className={`rounded-lg p-1.5 transition-colors ${
                drawerTab === 'downloads'
                  ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800'
              }`}
            >
              <Download className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleOpenAskJarvis()}
            className="ml-1 inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Ask Jarvis</span>
          </button>
        </div>
      </div>

      {/* Inline error / notice banner */}
      {(errorMsg || activeTab?.error) && (
        <div className="flex items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorMsg || activeTab?.error}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}
      {noticeMsg && (
        <div className="flex items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200">
          <span>{noticeMsg}</span>
          <button type="button" onClick={() => setNoticeMsg(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Content Area */}
      <div className="relative flex-1 overflow-hidden">
        {isNativeBrowser ? (
          <div
            ref={viewportRef}
            data-testid="native-browser-viewport"
            className="h-full w-full bg-slate-950/20 flex items-center justify-center text-xs text-slate-500"
          >
            {isOverlayOpen ? (
              <span>Browser surface paused while panel is open</span>
            ) : (
              <span>Isolated desktop browser active ({nativeState?.partition ?? 'persist:jarvis-browser'})</span>
            )}
          </div>
        ) : (
          <div className="flex h-full flex-col overflow-y-auto p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-300/60 bg-slate-100/70 px-4 py-3 text-xs text-slate-700 dark:border-sky-200/10 dark:bg-slate-900/60 dark:text-slate-300">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-4 w-4 shrink-0 text-sky-500" />
                <span>
                  Full multi-tab desktop browsing runs in the <strong>Jarvis Windows Desktop app</strong> via isolated WebContentsView. This web preview provides a safe public-URL text reader without unguarded iframes.
                </span>
              </div>
              {!externalIntegrationsAuthorized && (
                <button
                  type="button"
                  onClick={onOpenSecuritySettings}
                  className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1 font-medium text-amber-800 dark:text-amber-200"
                >
                  Enable Web Access
                </button>
              )}
            </div>

            {webLoading && (
              <div className="flex items-center gap-2 py-8 text-sm text-slate-500">
                <RefreshCw className="h-4 w-4 animate-spin" />
                <span>Fetching sanitized public page content...</span>
              </div>
            )}

            {!webLoading && webPage && (
              <article className="mx-auto w-full max-w-3xl space-y-3">
                <div className="flex items-start justify-between gap-3 border-b border-slate-300/60 pb-3 dark:border-sky-200/10">
                  <div>
                    <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">{webPage.title}</h2>
                    <div className="mt-1 flex items-center gap-2 font-mono text-xs text-slate-500">
                      <span>{webPage.domain}</span>
                      <span>·</span>
                      <span>{webPage.text.length.toLocaleString()} chars</span>
                    </div>
                  </div>
                  <a
                    href={webPage.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300/80 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-sky-200/15 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <span>Open externally</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                  {webPage.text || 'No readable text extracted from this page.'}
                </div>
              </article>
            )}

            {!webLoading && !webPage && (
              <div className="flex flex-1 flex-col items-center justify-center text-center py-12">
                <Globe className="h-10 w-10 text-slate-400/70" />
                <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-slate-100">
                  Jarvis Safe Page Reader
                </h3>
                <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
                  Enter any public HTTP/HTTPS URL above to inspect its readable text safely and send it to AI Chat with explicit local-or-cloud consent.
                </p>
                {webUrl && (
                  <button
                    type="button"
                    onClick={() => void handleWebRead(webUrl)}
                    className="mt-4 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950"
                  >
                    Retry {webUrl}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Drawer: Bookmarks / History / Downloads */}
        {drawerTab && (
          <div className="absolute inset-0 z-20 flex justify-end bg-slate-950/35">
            <div className="flex h-full w-full max-w-md flex-col border-l border-slate-300/70 bg-white shadow-xl dark:border-sky-200/15 dark:bg-slate-950">
              <div className="flex items-center justify-between border-b border-slate-300/60 px-4 py-3 dark:border-sky-200/10">
                <div className="flex items-center gap-3 text-xs font-semibold uppercase tracking-[0.08em] text-slate-700 dark:text-slate-200">
                  <span>{drawerTab}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setDrawerTab(null)}
                  aria-label="Close panel"
                  className="rounded-lg p-1 text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {drawerTab === 'bookmarks' &&
                  (bookmarksList.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500">No bookmarks saved yet.</div>
                  ) : (
                    bookmarksList.map((bm) => (
                      <div
                        key={bm.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-300/60 px-3 py-2 text-xs dark:border-sky-200/10"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setDrawerTab(null);
                            if (isNativeBrowser && bridge?.browserNavigate) {
                              void bridge.browserNavigate(bm.url, activeTab?.id);
                            } else {
                              void handleWebRead(bm.url);
                            }
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate font-medium text-slate-900 dark:text-slate-100">{bm.title}</div>
                          <div className="truncate font-mono text-[10px] text-slate-500">{bm.url}</div>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (isNativeBrowser && bridge?.browserRemoveBookmark) {
                              void bridge.browserRemoveBookmark(bm.id);
                            } else {
                              const next = webBookmarks.filter((b) => b.id !== bm.id);
                              setWebBookmarks(next);
                              saveWebList(WEB_BOOKMARKS_KEY, next);
                            }
                          }}
                          aria-label="Remove bookmark"
                          className="p-1 text-slate-400 hover:text-rose-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))
                  ))}

                {drawerTab === 'history' && (
                  <>
                    {historyList.length > 0 && (
                      <div className="flex justify-end pb-1">
                        <button
                          type="button"
                          onClick={() => {
                            if (isNativeBrowser && bridge?.browserClearHistory) {
                              void bridge.browserClearHistory();
                            } else {
                              setWebHistory([]);
                              saveWebList(WEB_HISTORY_KEY, []);
                            }
                          }}
                          className="text-xs font-medium text-rose-600 hover:underline dark:text-rose-300"
                        >
                          Clear history
                        </button>
                      </div>
                    )}
                    {historyList.length === 0 ? (
                      <div className="py-8 text-center text-xs text-slate-500">Browsing history is empty.</div>
                    ) : (
                      historyList.map((hi) => (
                        <button
                          key={hi.id}
                          type="button"
                          onClick={() => {
                            setDrawerTab(null);
                            if (isNativeBrowser && bridge?.browserNavigate) {
                              void bridge.browserNavigate(hi.url, activeTab?.id);
                            } else {
                              void handleWebRead(hi.url);
                            }
                          }}
                          className="block w-full rounded-lg border border-slate-300/60 px-3 py-2 text-left text-xs hover:bg-slate-100/70 dark:border-sky-200/10 dark:hover:bg-slate-900"
                        >
                          <div className="truncate font-medium text-slate-900 dark:text-slate-100">{hi.title}</div>
                          <div className="truncate font-mono text-[10px] text-slate-500">{hi.url}</div>
                        </button>
                      ))
                    )}
                  </>
                )}

                {drawerTab === 'downloads' &&
                  (downloadsList.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500">No downloads recorded yet.</div>
                  ) : (
                    downloadsList.map((dl) => (
                      <div
                        key={dl.id}
                        className="rounded-lg border border-slate-300/60 px-3 py-2 text-xs dark:border-sky-200/10"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-slate-900 dark:text-slate-100">{dl.filename}</span>
                          <span className="font-mono text-[10px] text-slate-500">{dl.state}</span>
                        </div>
                        {dl.error && <div className="mt-1 text-[11px] text-rose-500">{dl.error}</div>}
                        <div className="mt-1 font-mono text-[10px] text-slate-500 tabular-nums">
                          {Math.round(dl.receivedBytes / 1024)} KB
                          {dl.totalBytes > 0 ? ` / ${Math.round(dl.totalBytes / 1024)} KB` : ''}
                        </div>
                      </div>
                    ))
                  ))}
              </div>

              {isNativeBrowser && (
                <div className="border-t border-slate-300/60 p-3 dark:border-sky-200/10">
                  <button
                    type="button"
                    onClick={() => {
                      void bridge?.browserClearSessionData?.().then(() => {
                        setNoticeMsg('Cleared isolated browser cookies, cache, storage, and history.');
                      });
                    }}
                    className="w-full rounded-lg border border-rose-500/35 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                  >
                    Clear Browser Cookies &amp; Session Data
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Ask Jarvis Controlled Page Extraction Consent Dialog */}
        {askConsentOpen && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/60 p-4">
            <div className="w-full max-w-lg rounded-xl border border-slate-300/80 bg-white p-5 shadow-2xl dark:border-sky-200/15 dark:bg-slate-950">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Share Active Page with Jarvis
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Only the visible page text, title, and URL are shared. Cookies, passwords, storage, and scripts are never extracted.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAskConsentOpen(false)}
                  aria-label="Cancel"
                  className="rounded-lg p-1 text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {extracting && (
                <div className="mt-5 flex items-center gap-2 text-xs text-slate-500">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  <span>Extracting visible text from page...</span>
                </div>
              )}

              {!extracting && extractedPage && extractedPage.ok && (
                <div className="mt-4 space-y-3">
                  <div className="rounded-lg border border-slate-300/70 bg-slate-50 p-3 text-xs dark:border-sky-200/10 dark:bg-slate-900/70">
                    <div className="font-medium text-slate-900 dark:text-slate-100">{extractedPage.title}</div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500">{extractedPage.url}</div>
                    <div className="mt-2 text-[11px] text-slate-600 dark:text-slate-400">
                      Extracted {(extractedPage.text?.length ?? 0).toLocaleString()} characters
                      {extractedPage.truncated ? ' (truncated to safety cap)' : ''}
                    </div>
                  </div>

                  <div
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      activeAiInfo.provider === 'ollama'
                        ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
                        : 'border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-200'
                    }`}
                  >
                    <strong>
                      {activeAiInfo.provider === 'ollama' ? 'Local processing:' : 'Cloud processing:'}
                    </strong>{' '}
                    Page text will be sent to {activeAiInfo.providerLabel} ({activeAiInfo.modelName}).
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setAskConsentOpen(false)}
                      className="rounded-lg border border-slate-300/80 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-sky-200/15 dark:text-slate-300"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAskConsentOpen(false);
                        onAskJarvisWithPage({
                          url: extractedPage.url!,
                          title: extractedPage.title || extractedPage.url!,
                          text: extractedPage.text || '',
                          truncated: Boolean(extractedPage.truncated),
                        });
                      }}
                      className="rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                    >
                      Attach to AI Chat
                    </button>
                  </div>
                </div>
              )}

              {!extracting && extractedPage && !extractedPage.ok && (
                <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-800 dark:text-rose-200">
                  {extractedPage.error || 'Could not extract readable page content.'}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
