import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  LogOut,
  Menu,
  Mic,
  MicOff,
  Moon,
  OctagonAlert,
  Sun,
} from 'lucide-react';
import { useOpenJarvis } from './hooks/useOpenJarvis';
import { useVoiceEngine } from './hooks/useVoiceEngine';
import { useDesktopBridge } from './hooks/useDesktopBridge';
import { apiFetch } from './utils/apiClient';
import {
  getAgentThemeCssVars,
  resolveActiveAgent,
  resolveAgentTheme,
} from './shared/agentThemes';
import { selectModelRoute } from './shared/core';
import {
  persistActiveTab,
  persistSidebarCollapsed,
  readPersistedActiveTab,
  readSidebarCollapsed,
} from './shared/navigation';
import { AuthGate } from './components/AuthGate';
import { AgentEmblem } from './components/AgentEmblem';
import { AppSidebar } from './components/AppSidebar';
import { BrowserView, type ActiveAiContextSummary } from './components/BrowserView';
import { ChatView } from './components/ChatView';
import { IntegrationsView } from './components/IntegrationsView';
import { JarvisHud } from './components/JarvisHud';
import { DashboardView } from './components/DashboardView';
import { AgentsView } from './components/AgentsView';
import { AutomationView } from './components/AutomationView';
import { MemoryView } from './components/MemoryView';
import { AiControlView } from './components/AiControlView';
import { OptimizerView } from './components/OptimizerView';
import { PrintStudioView } from './components/print-studio/PrintStudioView';
import { ResearchView } from './components/ResearchView';
import { WorkspaceView } from './components/WorkspaceView';
import { ProjectsView } from './components/ProjectsView';
import { CalendarView } from './components/CalendarView';
import { ContentSeoView } from './components/ContentSeoView';
import { InboxView } from './components/InboxView';
import { ScreenRecorderView } from './components/ScreenRecorderView';
import { DevicesView } from './components/DevicesView';
import { SettingsView } from './components/SettingsView';
import { OnboardingWizard } from './components/OnboardingWizard';
import { AndroidCompanionView } from './components/AndroidCompanionView';
import { PWAInstallButton } from './components/PWAInstallButton';
import type {
  AppUpdateState,
  BrowserContextMode,
  BrowserContextScope,
  JarvisBrowserState,
  WorkspaceTab,
} from './shared/types';
import {
  evaluateBrowserContextFreshness,
  type PendingBrowserPageContext,
} from './utils/browserContext';
import type { ChatConsentChallengeState } from './components/ChatView';

export default function App() {
  const {
    authStatus,
    authLoading,
    authNotice,
    setupOwner,
    login,
    completeDevicePair,
    logout,
    state,
    configSnapshot,
    setConfigSnapshot,
    refreshConfig,
    backendHealth,
    printerProtocols,
    metrics,
    printers,
    setPrinters,
    wsConnected,
    error,
    setError,
    sending,
    sendStartedAt,
    lastChatError,
    sendCommand,
    cancelCommand,
    retryLastCommand,
    decideApproval,
    cancelApproval,
    cancelAutomation,
    runOrchestration,
    cancelOrchestration,
    resumeOrchestration,
    resolveUncertainStep,
    refreshToolCatalog,
    createMcpServer,
    discoverMcpServer,
    toggleMcpServer,
    revokeMcpServer,
    toggleEmergencyStop,
    refreshState,
    updateRoutingConfig,
    refreshAiProviderModels,
    toggleModelLoad,
  } = useOpenJarvis();

  const { isDesktop, restartBackend } = useDesktopBridge(state);

  const [activeTab, setActiveTabState] = useState<WorkspaceTab>(() =>
    typeof window !== 'undefined' ? readPersistedActiveTab(window.localStorage) : 'hud'
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined' ? readSidebarCollapsed(window.localStorage) : false
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<string | null>(null);
  const [browserState, setBrowserState] = useState<JarvisBrowserState | null>(null);
  const [pendingBrowserContext, setPendingBrowserContext] =
    useState<PendingBrowserPageContext | null>(null);
  const [browserContextNotice, setBrowserContextNotice] = useState<string | null>(null);
  const [autoRefreshLocal, setAutoRefreshLocal] = useState<boolean>(false);
  const [chatConsentChallenge, setChatConsentChallenge] =
    useState<ChatConsentChallengeState | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<'system' | 'security' | 'browser' | 'updates' | undefined>(undefined);
  const [updateState, setUpdateState] = useState<AppUpdateState | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [recordingActive, setRecordingActive] = useState(false);
  const mainRef = useRef<HTMLElement | null>(null);
  const [clock, setClock] = useState(new Date());
  const autoRefreshInFlightRef = useRef(false);

  const handleRecordingActiveChange = useCallback((active: boolean) => {
    setRecordingActive(active);
  }, []);

  const setActiveTab = useCallback((tab: WorkspaceTab) => {
    setActiveTabState(tab);
    if (typeof window !== 'undefined') persistActiveTab(tab, window.localStorage);
  }, []);

  const handleToggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') persistSidebarCollapsed(next, window.localStorage);
      return next;
    });
  }, []);

  const handleOpenInBrowser = useCallback(
    (url: string) => {
      setPendingBrowserUrl(url);
      setActiveTab('browser');
    },
    [setActiveTab]
  );

  const handleAskJarvisWithPage = useCallback(
    (payload: PendingBrowserPageContext) => {
      setPendingBrowserContext(payload);
      setActiveTab('chat');
    },
    [setActiveTab]
  );

  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
    if (!bridge || typeof bridge.getUpdateState !== 'function') return;
    let active = true;
    bridge
      .getUpdateState()
      .then((next) => {
        if (active && next) setUpdateState(next);
      })
      .catch(() => {});
    const unsubscribe =
      typeof bridge.onUpdateStateChange === 'function'
        ? bridge.onUpdateStateChange((next) => {
            if (active && next) setUpdateState(next);
          })
        : () => {};
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (typeof configSnapshot?.config.browser?.autoRefreshLocal === 'boolean') {
      setAutoRefreshLocal(configSnapshot.config.browser.autoRefreshLocal);
    }
  }, [configSnapshot?.config.browser?.autoRefreshLocal]);

  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
    if (!bridge || typeof bridge.browserGetState !== 'function') return;
    let active = true;
    bridge
      .browserGetState()
      .then((next) => {
        if (active && next) setBrowserState(next);
      })
      .catch(() => {});
    const unsubscribe =
      typeof bridge.onBrowserStateChange === 'function'
        ? bridge.onBrowserStateChange((next) => {
            if (active && next) setBrowserState(next);
          })
        : () => {};
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      return window.localStorage.getItem('jarvis.selectedAgentId') || 'agent-main';
    }
    return 'agent-main';
  });

  const [colorScheme, setColorScheme] = useState<'dark' | 'light'>(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('jarvis.colorScheme');
      if (saved === 'light' || saved === 'dark') return saved;
    }
    return 'dark';
  });

  const selectedAgentIdRef = useRef(selectedAgentId);
  useEffect(() => {
    selectedAgentIdRef.current = selectedAgentId;
  }, [selectedAgentId]);

  useEffect(() => {
    const serverAgentId = state?.appearance?.selectedAgentId;
    if (serverAgentId && typeof serverAgentId === 'string') {
      setSelectedAgentId(serverAgentId);
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('jarvis.selectedAgentId', serverAgentId);
      }
    }
  }, [state?.appearance?.selectedAgentId]);

  useEffect(() => {
    const serverScheme = state?.appearance?.colorScheme;
    if (serverScheme === 'dark' || serverScheme === 'light') {
      setColorScheme(serverScheme);
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('jarvis.colorScheme', serverScheme);
      }
    }
  }, [state?.appearance?.colorScheme]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', colorScheme === 'dark');
      document.documentElement.classList.toggle('light', colorScheme === 'light');
      document.documentElement.dataset.theme = colorScheme;
    }
  }, [colorScheme]);

  const activeAgent = useMemo(
    () => resolveActiveAgent(state?.agents ?? [], selectedAgentId),
    [selectedAgentId, state?.agents]
  );
  const activeTheme = useMemo(
    () => resolveAgentTheme(activeAgent.id, activeAgent),
    [activeAgent]
  );
  const activeThemeVars = useMemo(
    () => getAgentThemeCssVars(activeTheme, colorScheme),
    [activeTheme, colorScheme]
  );

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = `${activeAgent.name} — Personal AI Operating System`;
    }
  }, [activeAgent.name]);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [activeTab]);

  const [androidMode, setAndroidMode] = useState(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('view') === 'android'
  );

  useEffect(() => {
    const t = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const handleVoiceCommand = useCallback(
    async (text: string) => {
      const agentId = selectedAgentIdRef.current;
      const res = await sendCommand(text, {
        agentId,
        source: 'voice',
      });
      if ('consentChallenge' in res && res.consentChallenge?.consentToken) {
        setChatConsentChallenge({
          text,
          consentToken: res.consentChallenge.consentToken,
          expiresAt: res.consentChallenge.expiresAt,
          sensitiveCategories: res.consentChallenge.sensitiveCategories,
          reason: res.consentChallenge.reason,
          source: 'voice',
          agentId,
        });
      }
      const replyText = res.message?.text;
      if (replyText && state?.voiceSettings.spokenConfirmations) {
        voice.speak(replyText);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sendCommand, state?.voiceSettings.spokenConfirmations]
  );

  const voice = useVoiceEngine(state?.voiceSettings, (cmd) => {
    void handleVoiceCommand(cmd);
  });

  const extractContextFromActiveTab = useCallback(
    async (
      scope: BrowserContextScope = 'page',
      mode: BrowserContextMode = pendingBrowserContext?.mode ?? 'one_shot',
      explicitTabId?: string
    ) => {
      const policy = configSnapshot?.config.browser?.contextSharingDefault ?? 'ask';
      if (policy === 'off') {
        setBrowserContextNotice('A partilha de contexto do navegador está desativada nas Definições.');
        return;
      }
      const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
      if (!bridge?.browserExtractActivePage) {
        setBrowserContextNotice(
          'A extração direta do separador está disponível apenas na aplicação Desktop Electron. Abra o separador Browser para partilhar em modo web preview.'
        );
        return;
      }
      const maxChars = Math.max(
        1000,
        Math.min(48_000, Number(configSnapshot?.config.browser?.maxContextChars ?? 12_000))
      );
      const res = await bridge.browserExtractActivePage({
        scope,
        tabId: explicitTabId ?? browserState?.activeTabId ?? undefined,
        maxChars,
      });
      if (!res.ok) {
        setBrowserContextNotice(res.error || 'Não foi possível extrair o conteúdo da página.');
        return;
      }
      if (scope === 'selection' && (res.selectionEmpty || !res.text?.trim())) {
        setBrowserContextNotice(
          'Nenhum texto selecionado na página aberta. Selecione texto no navegador ou mude o âmbito para "Página inteira".'
        );
        return;
      }
      setBrowserContextNotice(
        res.truncated
          ? `Conteúdo truncado ao limite configurado (${maxChars.toLocaleString()} carateres).`
          : null
      );
      setPendingBrowserContext({
        url: res.url!,
        title: res.title || res.url!,
        text: res.text || '',
        truncated: Boolean(res.truncated),
        originalChars: res.originalChars,
        scope: res.scope ?? scope,
        mode,
        tabId: res.tabId ?? explicitTabId ?? browserState?.activeTabId ?? undefined,
        capturedAt: res.capturedAt ?? new Date().toISOString(),
        navigationRevision: res.navigationRevision,
        redactedCount: res.redactedCount,
        stale: false,
      });
    },
    [
      browserState?.activeTabId,
      configSnapshot?.config.browser?.contextSharingDefault,
      configSnapshot?.config.browser?.maxContextChars,
      pendingBrowserContext?.mode,
    ]
  );

  // Detect tab switch, URL change, reload, SPA navigation, or title update.
  // Never auto-refresh for cloud providers; local auto-refresh only when user explicitly opted in AND mode is linked.
  useEffect(() => {
    if (!pendingBrowserContext || !browserState || !state) return;
    const rc = state.routingConfig;
    const routed = selectModelRoute('status', state.models, rc, {
      hasImage: false,
      consentGranted: rc.cloudEnabled,
    });
    const currentProvider: 'ollama' | 'cloud' = routed.provider === 'cloud' ? 'cloud' : 'ollama';
    const evaluation = evaluateBrowserContextFreshness({
      attached: pendingBrowserContext,
      browserState,
      provider: currentProvider,
      autoRefreshLocal,
    });
    if (evaluation.changed) {
      setPendingBrowserContext(evaluation.nextContext);
    }
    if (evaluation.shouldAutoRefreshLocal && !autoRefreshInFlightRef.current) {
      autoRefreshInFlightRef.current = true;
      void extractContextFromActiveTab(
        pendingBrowserContext.scope ?? 'page',
        'linked',
        browserState.activeTabId ?? undefined
      ).finally(() => {
        autoRefreshInFlightRef.current = false;
      });
    }
  }, [
    autoRefreshLocal,
    browserState,
    extractContextFromActiveTab,
    pendingBrowserContext,
    state,
  ]);

  const handleSend = useCallback(
    async (
      text: string,
      opts?: {
        agentId?: string;
        consentToken?: string;
        consentDenied?: boolean;
        imageBase64?: string;
        imageMimeType?: string;
        attachmentName?: string;
        source?: 'desktop' | 'voice' | 'android';
        browserContext?: PendingBrowserPageContext;
      }
    ) => {
      const res = await sendCommand(text, {
        ...opts,
        agentId: opts?.agentId ?? selectedAgentIdRef.current,
      });
      if ('browserContextNotice' in res && res.browserContextNotice) {
        setBrowserContextNotice(res.browserContextNotice);
      }
      if ('consentChallenge' in res && res.consentChallenge) {
        setChatConsentChallenge({
          text,
          consentToken: res.consentChallenge.consentToken,
          expiresAt: res.consentChallenge.expiresAt,
          sensitiveCategories: res.consentChallenge.sensitiveCategories,
          reason: res.consentChallenge.reason,
          source: opts?.source ?? 'desktop',
          agentId: opts?.agentId ?? selectedAgentIdRef.current,
          browserContext: opts?.browserContext,
        });
      } else if (!('consentChallenge' in res && res.consentChallenge) && (opts?.consentToken || opts?.consentDenied)) {
        setChatConsentChallenge(null);
      }
      if (
        opts?.source === 'voice' &&
        res.message?.text &&
        state?.voiceSettings.spokenConfirmations
      ) {
        voice.speak(res.message.text);
      }
      return res;
    },
    [sendCommand, state?.voiceSettings.spokenConfirmations, voice]
  );

  const handleSelectAgent = useCallback(
    (agentId: string) => {
      setSelectedAgentId(agentId);
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('jarvis.selectedAgentId', agentId);
      }
      void apiFetch('/api/settings/appearance', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectedAgentId: agentId }),
      })
        .then(() => refreshState())
        .catch(() => {});
    },
    [refreshState]
  );

  const handleToggleColorScheme = useCallback(() => {
    const next: 'dark' | 'light' = colorScheme === 'dark' ? 'light' : 'dark';
    setColorScheme(next);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('jarvis.colorScheme', next);
    }
    void apiFetch('/api/settings/appearance', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colorScheme: next }),
    })
      .then(() => refreshState())
      .catch(() => {});
  }, [colorScheme, refreshState]);

  const handleToggleMode = async (mode: 'standard' | 'compact' | 'fullscreen') => {
    await apiFetch('/api/settings/appearance', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    await refreshState();
  };

  const handleToggleMicKill = async () => {
    if (!state) return;
    await apiFetch('/api/settings/voice', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ micKilled: !state.voiceSettings.micKilled }),
    });
    await refreshState();
  };

  const handleRunRoutine = async (id: string) => {
    await apiFetch(`/api/automations/${encodeURIComponent(id)}/run`, { method: 'POST' });
    await refreshState();
  };

  useEffect(() => {
    document.body.dataset.state = state?.emergencyStop
      ? 'emergency-stop'
      : state?.jarvisState ?? 'loading';
  }, [state?.emergencyStop, state?.jarvisState]);

  if (authLoading) {
    return (
      <div className="spatial-canvas flex min-h-screen items-center justify-center px-6 text-slate-200">
        <div className="text-center space-y-3">
          <div className="font-display text-2xl font-semibold tracking-[0.2em] text-sky-100 glass-glow-text">
            JARVIS
          </div>
          <p className="text-xs text-slate-400">Verifying local security session…</p>
        </div>
      </div>
    );
  }

  if (authStatus && !authStatus.authenticated) {
    return (
      <AuthGate
        authStatus={authStatus}
        notice={authNotice}
        onSetupOwner={setupOwner}
        onLogin={login}
        onPairDevice={completeDevicePair}
      />
    );
  }

  if (!state) {
    return (
      <div className="spatial-canvas flex min-h-screen items-center justify-center px-6 text-slate-200">
        <div className="text-center space-y-3">
          <div className="font-display text-2xl font-semibold tracking-[0.2em] text-sky-100 glass-glow-text">
            JARVIS
          </div>
          <p className="text-xs text-slate-400">
            {error ? `Connection error: ${error}` : 'Initializing local runtime…'}
          </p>
          {isDesktop && error && (
            <button
              type="button"
              onClick={() => void restartBackend()}
              className="rounded-xl border border-sky-400/40 bg-sky-500/20 px-4 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/30"
            >
              Restart Local Runtime
            </button>
          )}
        </div>
      </div>
    );
  }

  if (androidMode) {
    return (
      <AndroidCompanionView
        state={state}
        metrics={metrics}
        wsConnected={wsConnected}
        onBack={() => setAndroidMode(false)}
        onSend={async (text, opts) => {
          await handleSend(text, opts);
        }}
        onDecideApproval={decideApproval}
        onRefresh={refreshState}
      />
    );
  }

  const pendingCount = state.approvals.filter((a) => a.status === 'pending').length;
  const activeTone = activeTheme.tokens[colorScheme];

  const activeAiInfo: ActiveAiContextSummary = (() => {
    const rc = state.routingConfig;
    const routed = selectModelRoute('status', state.models, rc, {
      hasImage: false,
      consentGranted: rc.cloudEnabled,
    });
    const model = state.models.find((m) => m.id === routed.modelId);
    const provider: 'ollama' | 'cloud' = routed.provider === 'cloud' ? 'cloud' : 'ollama';
    const providerId =
      routed.providerId ??
      model?.providerId ??
      (provider === 'ollama' ? 'ollama' : 'cloud');
    const providerLabel =
      providerId === 'nvidia'
        ? 'NVIDIA NIM'
        : providerId === 'openrouter'
          ? 'OpenRouter'
          : providerId === 'gemini'
            ? 'Google Gemini'
            : providerId === 'ollama'
              ? 'Ollama (Local)'
              : 'Cloud AI';
    const isBlocked = routed.provider === 'blocked';
    return {
      provider,
      providerLabel,
      modelName: routed.modelName || model?.name || routed.modelId || 'Auto',
      executionTier: routed.executionTier,
      warning: isBlocked ? routed.reason : routed.warning,
      blocked: isBlocked,
    };
  })();

  return (
    <div
      style={activeThemeVars as React.CSSProperties}
      data-agent-workspace={activeAgent.id}
      className="spatial-canvas flex h-screen overflow-hidden text-slate-900 dark:text-slate-100"
    >
      <AppSidebar
        activeTab={activeTab}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileNavOpen}
        pendingApprovals={pendingCount}
        recordingActive={recordingActive}
        agentName={activeAgent.name}
        emblemVariant={activeTheme.emblem.variant}
        accentColor={activeTheme.primaryAccent}
        activeTitleClass={activeTone.titleText}
        activeBgClass={activeTone.activeBg}
        activeBorderClass={activeTone.activeBorder}
        activeAccentTextClass={activeTone.accentText}
        onSelectTab={setActiveTab}
        onToggleCollapse={handleToggleSidebar}
        onCloseMobile={() => setMobileNavOpen(false)}
        onOpenAndroid={() => setAndroidMode(true)}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      {/* Slim Atmospheric Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-300/60 px-4 dark:border-sky-200/8 md:px-6">
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open navigation menu"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300/80 bg-white/70 text-slate-700 md:hidden dark:border-sky-200/15 dark:bg-slate-900/50 dark:text-slate-200"
          >
            <Menu className="h-4 w-4" />
          </button>
          <AgentEmblem
            variant={activeTheme.emblem.variant}
            accentColor={activeTheme.primaryAccent}
            size={18}
          />
          <span
            data-testid="topbar-agent-name"
            className={`font-display text-sm font-semibold tracking-[0.06em] whitespace-nowrap ${activeTone.titleText}`}
          >
            {activeAgent.name}
          </span>
          <span className="hidden text-slate-400 dark:text-slate-600 sm:inline" aria-hidden="true">
            ·
          </span>
          <span
            className={`hidden text-xs font-medium whitespace-nowrap sm:inline ${
              state.emergencyStop
                ? 'text-rose-600 dark:text-rose-300'
                : wsConnected
                  ? 'text-emerald-600 dark:text-emerald-300'
                  : 'text-amber-600 dark:text-amber-300'
            }`}
          >
            {state.emergencyStop ? 'Stopped' : wsConnected ? 'Online' : 'Syncing'}
          </span>
          {authStatus && (
            <>
              <span className="hidden text-slate-400 dark:text-slate-700 lg:inline" aria-hidden="true">
                ·
              </span>
              <span
                className={`hidden font-mono text-[11px] whitespace-nowrap lg:inline ${
                  authStatus.bindScope === 'lan'
                    ? 'text-amber-600 dark:text-amber-300'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {authStatus.effectiveHost}:{authStatus.effectivePort}
              </span>
            </>
          )}
        </div>

        <div className="hidden items-center gap-3 font-mono text-xs text-slate-600 dark:text-slate-400 md:flex tabular-nums">
          <span>{clock.toLocaleDateString('pt-PT')}</span>
          <span className="text-slate-400 dark:text-slate-600" aria-hidden="true">
            ·
          </span>
          <span className="text-slate-900 dark:text-slate-200">{clock.toLocaleTimeString('pt-PT')}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {updateState &&
            (updateState.status === 'available' ||
              updateState.status === 'portable-update-available' ||
              updateState.status === 'downloading' ||
              updateState.status === 'downloaded') && (
              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab('updates');
                  setActiveTab('settings');
                }}
                title="Open update status in Settings"
                className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  updateState.status === 'downloaded'
                    ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                    : 'border-sky-400/45 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
                }`}
              >
                <Download className="h-3.5 w-3.5" />
                <span>
                  {updateState.status === 'downloaded'
                    ? 'Restart to update'
                    : updateState.status === 'downloading'
                      ? `Updating ${updateState.progress?.percent ?? 0}%`
                      : `v${updateState.latestRelease?.version ?? 'new'}`}
                </span>
              </button>
            )}
          <PWAInstallButton />
          <button
            type="button"
            onClick={handleToggleColorScheme}
            aria-label={colorScheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={colorScheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="flex items-center justify-center rounded-xl border border-slate-300/80 bg-white/70 p-1.5 text-slate-700 transition-colors hover:text-slate-950 dark:border-sky-200/15 dark:bg-slate-900/50 dark:text-slate-300 dark:hover:text-white"
          >
            {colorScheme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => void handleToggleMicKill()}
            aria-label={state.voiceSettings.micKilled ? 'Enable microphone' : 'Disable microphone'}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              state.voiceSettings.micKilled
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:bg-amber-950/35 dark:text-amber-200'
                : 'border-slate-300/80 bg-white/70 text-slate-800 hover:border-slate-400 dark:border-sky-200/15 dark:bg-slate-900/50 dark:text-slate-200 dark:hover:border-sky-300/40 dark:hover:text-white'
            }`}
          >
            {state.voiceSettings.micKilled ? (
              <MicOff className="h-3.5 w-3.5" />
            ) : (
              <Mic className="h-3.5 w-3.5" style={{ color: activeTheme.primaryAccent }} />
            )}
            <span>{state.voiceSettings.micKilled ? 'Mic off' : 'Mic'}</span>
          </button>

          <button
            type="button"
            onClick={() => void toggleEmergencyStop(!state.emergencyStop, state.emergencyStop)}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              state.emergencyStop
                ? 'border-emerald-400/60 bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                : 'border-rose-400/45 bg-rose-500/85 text-white hover:bg-rose-500'
            }`}
          >
            <OctagonAlert className="h-3.5 w-3.5" />
            <span>{state.emergencyStop ? 'Confirm Recovery' : 'Emergency Stop'}</span>
          </button>

          {authStatus?.principal?.kind !== 'desktop' && (
            <button
              type="button"
              onClick={() => void logout()}
              aria-label="Lock session"
              title="Lock session"
              className="flex items-center justify-center rounded-xl border border-slate-300/80 bg-white/70 p-1.5 text-slate-700 hover:text-slate-950 dark:border-sky-200/15 dark:bg-slate-900/50 dark:text-slate-300 dark:hover:border-sky-300/40 dark:hover:text-white"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* Emergency Stop Banner */}
      {state.emergencyStop && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-500/35 bg-rose-950/85 px-6 py-2.5 text-xs text-rose-100"
        >
          <span>
            Software Emergency Stop active: active ops were signalled to cancel, automations and normal tool/printer jobs are locked. Authorized hardware printer E-Stop remains available on capable printers. Software lock does not guarantee physical safety.
          </span>
          <button
            type="button"
            onClick={() => void toggleEmergencyStop(false, true)}
            className="rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
          >
            Confirm Recovery &amp; Release
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-950/35 px-6 py-2 text-xs text-amber-200">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Viewport */}
      <main
        ref={mainRef}
        className={`flex-1 overflow-y-auto px-4 py-4 md:px-6 md:py-5 ${
          activeTab !== 'hud' && activeTab !== 'browser' && activeTab !== 'chat'
            ? 'glass-subview mx-auto w-full max-w-[1460px]'
            : activeTab === 'hud'
              ? 'flex items-center'
              : 'w-full'
        }`}
      >
        {activeTab === 'hud' && (
          <JarvisHud
            state={state}
            metrics={metrics}
            wsConnected={wsConnected}
            sending={sending}
            voiceState={voice.voiceState}
            transcript={voice.transcript}
            voiceNotice={voice.voiceNotice}
            audioLevel={voice.audioLevel}
            selectedAgentId={activeAgent.id}
            onSelectAgent={handleSelectAgent}
            colorScheme={colorScheme}
            onStartVoice={voice.startListening}
            onStopVoice={voice.stopListening}
            onStopSpeaking={voice.stopSpeaking}
            onSend={handleSend}
            activeConsentChallenge={chatConsentChallenge}
            onCancelSend={cancelCommand}
            onRetryLast={retryLastCommand}
            lastChatError={lastChatError}
            onDecideApproval={decideApproval}
            onCancelApproval={cancelApproval}
            onToggleMode={handleToggleMode}
            onToggleMicKill={handleToggleMicKill}
            onNavigate={setActiveTab}
            onRunRoutine={handleRunRoutine}
            onUpdateRoutingConfig={updateRoutingConfig}
            onRefreshModels={refreshAiProviderModels}
            onToggleModelLoad={toggleModelLoad}
          />
        )}
        {activeTab === 'browser' && (
          <BrowserView
            pendingUrl={pendingBrowserUrl}
            onConsumePendingUrl={() => setPendingBrowserUrl(null)}
            defaultHomeUrl={configSnapshot?.config.browser?.homeUrl}
            defaultSearchEngineUrl={configSnapshot?.config.browser?.searchEngineUrl}
            contextSharingDefault={configSnapshot?.config.browser?.contextSharingDefault ?? 'ask'}
            maxContextChars={configSnapshot?.config.browser?.maxContextChars ?? 12_000}
            externalIntegrationsAuthorized={Boolean(configSnapshot?.config.permissions.externalIntegrationsAuthorized)}
            activeAiInfo={activeAiInfo}
            onAskJarvisWithPage={(payload) => {
              setBrowserContextNotice(null);
              handleAskJarvisWithPage(payload);
            }}
            onOpenSecuritySettings={() => {
              setSettingsInitialTab('security');
              setActiveTab('settings');
            }}
            onOpenBrowserSettings={() => {
              setSettingsInitialTab('browser');
              setActiveTab('settings');
            }}
          />
        )}
        {activeTab === 'chat' && (
          <ChatView
            state={state}
            sending={sending}
            sendStartedAt={sendStartedAt}
            lastChatError={lastChatError}
            activeAgentId={activeAgent.id}
            activeAgentName={activeAgent.name}
            activeAiInfo={activeAiInfo}
            browserState={browserState}
            browserContext={pendingBrowserContext}
            browserContextNotice={browserContextNotice}
            contextSharingDefault={configSnapshot?.config.browser?.contextSharingDefault ?? 'ask'}
            autoRefreshLocal={autoRefreshLocal}
            consentChallenge={chatConsentChallenge}
            onAttachActivePage={(scope) => extractContextFromActiveTab(scope ?? 'page', pendingBrowserContext?.mode ?? 'one_shot')}
            onRefreshBrowserContext={(scope) => extractContextFromActiveTab(scope ?? pendingBrowserContext?.scope ?? 'page', pendingBrowserContext?.mode ?? 'one_shot')}
            onChangeBrowserContextScope={(scope) => extractContextFromActiveTab(scope, pendingBrowserContext?.mode ?? 'one_shot')}
            onChangeBrowserContextMode={(mode) => {
              setPendingBrowserContext((prev) => (prev ? { ...prev, mode } : null));
            }}
            onToggleAutoRefreshLocal={(enabled) => {
              setAutoRefreshLocal(enabled);
              void apiFetch('/api/config', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  patch: {
                    browser: {
                      homeUrl: configSnapshot?.config.browser?.homeUrl ?? 'https://duckduckgo.com',
                      searchEngineUrl:
                        configSnapshot?.config.browser?.searchEngineUrl ?? 'https://duckduckgo.com/?q={query}',
                      persistSession: configSnapshot?.config.browser?.persistSession ?? true,
                      contextSharingDefault: configSnapshot?.config.browser?.contextSharingDefault ?? 'ask',
                      maxContextChars: configSnapshot?.config.browser?.maxContextChars ?? 12_000,
                      autoRefreshLocal: enabled,
                    },
                  },
                  overrideKeys: ['browser.autoRefreshLocal'],
                }),
              })
                .then(() => refreshConfig())
                .catch(() => {});
            }}
            onClearBrowserContext={() => {
              setPendingBrowserContext(null);
              setBrowserContextNotice(null);
            }}
            onAuthorizeConsent={async () => {
              if (!chatConsentChallenge) return;
              const pending = chatConsentChallenge;
              setChatConsentChallenge(null);
              await handleSend(pending.text, {
                source: pending.source ?? 'desktop',
                agentId: pending.agentId,
                consentToken: pending.consentToken,
                browserContext: pending.browserContext,
              });
            }}
            onDenyConsent={async () => {
              if (!chatConsentChallenge) return;
              const pending = chatConsentChallenge;
              setChatConsentChallenge(null);
              await handleSend(pending.text, {
                source: pending.source ?? 'desktop',
                agentId: pending.agentId,
                consentDenied: true,
                browserContext: pending.browserContext,
              });
            }}
            onSend={async (text, opts) => {
              await handleSend(text, { source: 'desktop', browserContext: opts?.browserContext });
            }}
            onCancel={cancelCommand}
            onRetryLast={async () => {
              await retryLastCommand();
            }}
            onOpenInBrowser={handleOpenInBrowser}
            voiceState={voice.voiceState}
            voiceNotice={voice.voiceNotice}
            onStartVoice={voice.startListening}
            onStopVoice={voice.stopListening}
            onStopSpeaking={voice.stopSpeaking}
          />
        )}
        {activeTab === 'dashboard' && (
          <DashboardView
            state={state}
            metrics={metrics}
            onRefresh={refreshState}
            onNavigate={(tab) => setActiveTab(tab)}
            onDecideApproval={decideApproval}
            onCancelApproval={cancelApproval}
          />
        )}
        {activeTab === 'agents' && (
          <AgentsView
            state={state}
            activeWorkspaceAgentId={activeAgent.id}
            onSelectWorkspaceAgent={(id) => {
              handleSelectAgent(id);
              setActiveTab('hud');
            }}
            onRefresh={refreshState}
            onRunOrchestration={runOrchestration}
            onCancelOrchestration={cancelOrchestration}
            onResumeOrchestration={resumeOrchestration}
            onDecideApproval={decideApproval}
            onResolveUncertainStep={resolveUncertainStep}
            onRefreshToolCatalog={refreshToolCatalog}
            onCreateMcpServer={createMcpServer}
            onDiscoverMcpServer={discoverMcpServer}
            onToggleMcpServer={toggleMcpServer}
            onRevokeMcpServer={revokeMcpServer}
          />
        )}
        {activeTab === 'automation' && (
          <AutomationView
            state={state}
            onRefresh={refreshState}
            onCancelAutomation={cancelAutomation}
            onEmergencyStop={() => void toggleEmergencyStop(true, state.emergencyStop)}
            onNavigate={setActiveTab}
          />
        )}
        {activeTab === 'workspace' && <WorkspaceView />}
        {activeTab === 'projects' && <ProjectsView />}
        {activeTab === 'calendar' && <CalendarView />}
        {activeTab === 'content' && (
          <ContentSeoView onOpenWorkspaceTab={() => setActiveTab('workspace')} />
        )}
        {activeTab === 'inbox' && (
          <InboxView onOpenProjectsTab={() => setActiveTab('projects')} />
        )}
        {activeTab === 'memory' && <MemoryView state={state} onRefresh={refreshState} />}
        {activeTab === 'ai' && (
          <AiControlView
            state={state}
            configSnapshot={configSnapshot}
            onRefresh={refreshState}
          />
        )}
        {activeTab === 'optimizer' && (
          <OptimizerView state={state} metrics={metrics} onRefresh={refreshState} />
        )}
        {activeTab === 'printers' && (
          <PrintStudioView
            printers={printers}
            protocols={printerProtocols}
            lanAuthorized={Boolean(configSnapshot?.config.permissions.lanDiscoveryAuthorized)}
            onPrintersChange={setPrinters}
            onConfigRefresh={refreshConfig}
          />
        )}
        {activeTab === 'research' && (
          <ResearchView
            externalIntegrationsAuthorized={Boolean(configSnapshot?.config.permissions.externalIntegrationsAuthorized)}
            onOpenSettings={() => {
              setSettingsInitialTab('security');
              setActiveTab('settings');
            }}
            onOpenInBrowser={handleOpenInBrowser}
          />
        )}
        {(activeTab === 'recorder' || recordingActive) && (
          <ScreenRecorderView
            visible={activeTab === 'recorder'}
            onRecordingActiveChange={handleRecordingActiveChange}
          />
        )}
        {activeTab === 'integrations' && (
          <IntegrationsView
            externalIntegrationsAuthorized={Boolean(configSnapshot?.config.permissions.externalIntegrationsAuthorized)}
            onNavigate={setActiveTab}
            onOpenSecuritySettings={() => {
              setSettingsInitialTab('security');
              setActiveTab('settings');
            }}
            onRefreshState={refreshState}
            onRefreshConfig={refreshConfig}
          />
        )}
        {activeTab === 'devices' && (
          <DevicesView
            state={state}
            printers={printers}
            onRefresh={refreshState}
            onOpenCompanion={() => setAndroidMode(true)}
            onOpenPrintersTab={() => setActiveTab('printers')}
          />
        )}
        {activeTab === 'settings' && (
          <SettingsView
            state={state}
            configSnapshot={configSnapshot}
            availableVoices={voice.availableVoices}
            audioDevices={voice.audioDevices}
            onRefreshAudioDevices={voice.refreshAudioDevices}
            onTestSpeak={voice.speak}
            onStopSpeaking={voice.stopSpeaking}
            onTranscribeFile={voice.transcribeAudioFile}
            onCancelTranscription={voice.cancelTranscription}
            isSpeaking={voice.voiceState === 'SPEAKING'}
            onRefresh={refreshState}
            onRefreshConfig={refreshConfig}
            onOpenWizard={() => setWizardOpen(true)}
            updateState={updateState}
            onUpdateStateChange={setUpdateState}
            initialSubTab={settingsInitialTab}
            backendHealth={backendHealth}
          />
        )}
      </main>

      {(wizardOpen || (configSnapshot && !configSnapshot.config.onboardingCompleted)) &&
        configSnapshot && (
          <OnboardingWizard
            snapshot={configSnapshot}
            onCompleted={(next) => {
              setConfigSnapshot(next);
              setWizardOpen(false);
              void refreshState();
            }}
            onRefreshDetection={async () => {
              const resp = await apiFetch('/api/system/detect', { method: 'POST' });
              if (resp.ok) {
                const next = await resp.json();
                setConfigSnapshot(next);
                await refreshState();
              }
            }}
          />
        )}

      </div>
    </div>
  );
}
