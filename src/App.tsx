import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  Brain,
  Cpu,
  Gauge,
  Globe,
  LayoutDashboard,
  LogOut,
  Mic,
  MicOff,
  OctagonAlert,
  Printer,
  Settings,
  Smartphone,
  Workflow,
} from 'lucide-react';
import { useOpenJarvis } from './hooks/useOpenJarvis';
import { useVoiceEngine } from './hooks/useVoiceEngine';
import { useDesktopBridge } from './hooks/useDesktopBridge';
import { apiFetch } from './utils/apiClient';
import { AuthGate } from './components/AuthGate';
import { JarvisHud } from './components/JarvisHud';
import { DashboardView } from './components/DashboardView';
import { AgentsView } from './components/AgentsView';
import { AutomationView } from './components/AutomationView';
import { MemoryView } from './components/MemoryView';
import { AiControlView } from './components/AiControlView';
import { OptimizerView } from './components/OptimizerView';
import { PrintersView } from './components/PrintersView';
import { ResearchView } from './components/ResearchView';
import { DevicesView } from './components/DevicesView';
import { SettingsView } from './components/SettingsView';
import { OnboardingWizard } from './components/OnboardingWizard';
import { AndroidCompanionView } from './components/AndroidCompanionView';
import { PWAInstallButton } from './components/PWAInstallButton';
import type { WorkspaceTab } from './shared/types';

const NAV_ITEMS: Array<{
  id: WorkspaceTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'hud', label: 'HUD', icon: Activity },
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'automation', label: 'Automation', icon: Workflow },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'ai', label: 'AI Control', icon: Cpu },
  { id: 'optimizer', label: 'Optimize', icon: Gauge },
  { id: 'printers', label: 'Printers', icon: Printer },
  { id: 'research', label: 'Research', icon: Globe },
  { id: 'devices', label: 'Devices', icon: Smartphone },
  { id: 'settings', label: 'Settings', icon: Settings },
];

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
    printerProtocols,
    metrics,
    printers,
    setPrinters,
    wsConnected,
    error,
    setError,
    sending,
    sendCommand,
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
  } = useOpenJarvis();

  const { isDesktop, restartBackend } = useDesktopBridge(state);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('hud');
  const [wizardOpen, setWizardOpen] = useState(false);
  const mainRef = useRef<HTMLElement | null>(null);
  const [clock, setClock] = useState(new Date());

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
      const res = await sendCommand(text, { source: 'voice' });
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
      }
    ) => {
      const res = await sendCommand(text, opts);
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

  return (
    <div className="spatial-canvas flex min-h-screen flex-col text-slate-100">
      {/* Slim Atmospheric Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-sky-200/8 px-4 md:px-7">
        <div className="flex items-center gap-3 shrink-0">
          <span className="font-display text-sm font-semibold tracking-[0.06em] text-slate-100 whitespace-nowrap">
            Jarvis
          </span>
          <span className="hidden text-slate-600 sm:inline" aria-hidden="true">
            ·
          </span>
          <span
            className={`hidden text-xs font-medium whitespace-nowrap sm:inline ${
              state.emergencyStop
                ? 'text-rose-300'
                : wsConnected
                  ? 'text-emerald-300'
                  : 'text-amber-300'
            }`}
          >
            {state.emergencyStop ? 'Stopped' : wsConnected ? 'Online' : 'Syncing'}
          </span>
          {authStatus && (
            <>
              <span className="hidden text-slate-700 lg:inline" aria-hidden="true">
                ·
              </span>
              <span
                className={`hidden font-mono text-[11px] whitespace-nowrap lg:inline ${
                  authStatus.bindScope === 'lan' ? 'text-amber-300' : 'text-slate-400'
                }`}
              >
                {authStatus.effectiveHost}:{authStatus.effectivePort}
              </span>
            </>
          )}
        </div>

        <div className="hidden items-center gap-3 font-mono text-xs text-slate-400 md:flex tabular-nums">
          <span>{clock.toLocaleDateString('pt-PT')}</span>
          <span className="text-slate-600" aria-hidden="true">
            ·
          </span>
          <span className="text-slate-200">{clock.toLocaleTimeString('pt-PT')}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton />
          <button
            type="button"
            onClick={() => void handleToggleMicKill()}
            aria-label={state.voiceSettings.micKilled ? 'Enable microphone' : 'Disable microphone'}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              state.voiceSettings.micKilled
                ? 'border-amber-400/40 bg-amber-950/35 text-amber-200'
                : 'border-sky-200/15 bg-slate-900/50 text-slate-200 hover:border-sky-300/40 hover:text-white'
            }`}
          >
            {state.voiceSettings.micKilled ? (
              <MicOff className="h-3.5 w-3.5" />
            ) : (
              <Mic className="h-3.5 w-3.5 text-sky-300" />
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
              className="flex items-center justify-center rounded-xl border border-sky-200/15 bg-slate-900/50 p-1.5 text-slate-300 hover:border-sky-300/40 hover:text-white"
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
          className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-500/35 bg-rose-950/55 px-6 py-2.5 text-xs text-rose-100"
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
        className={`flex-1 overflow-y-auto px-4 pt-4 pb-24 md:px-7 md:pt-5 md:pb-24 ${
          activeTab !== 'hud' ? 'glass-subview mx-auto w-full max-w-[1420px]' : 'flex items-center'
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
            onStartVoice={voice.startListening}
            onStopVoice={voice.stopListening}
            onStopSpeaking={voice.stopSpeaking}
            onSend={handleSend}
            onDecideApproval={decideApproval}
            onCancelApproval={cancelApproval}
            onToggleMode={handleToggleMode}
            onToggleMicKill={handleToggleMicKill}
            onNavigate={setActiveTab}
            onRunRoutine={handleRunRoutine}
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
          />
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
          <PrintersView
            printers={printers}
            protocols={printerProtocols}
            lanAuthorized={Boolean(configSnapshot?.config.permissions.lanDiscoveryAuthorized)}
            onPrintersChange={setPrinters}
            onConfigRefresh={refreshConfig}
          />
        )}
        {activeTab === 'research' && <ResearchView />}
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
            onRefresh={refreshState}
            onRefreshConfig={refreshConfig}
            onOpenWizard={() => setWizardOpen(true)}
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

      {/* Floating Rounded Glass Bottom Navigation Dock */}
      <div className="pointer-events-none fixed inset-x-0 bottom-3 z-30 flex justify-center px-3">
        <nav
          aria-label="Primary workspaces"
          className="glass-dock pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto px-2 py-2"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative flex items-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-medium transition-all whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-sky-400/18 text-sky-100 shadow-[inset_0_0_0_1px_rgba(125,211,252,0.34),0_0_16px_rgba(56,189,248,0.18)]'
                    : 'text-slate-400 hover:bg-sky-500/8 hover:text-slate-100'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-sky-300' : ''}`} />
                <span>{item.label}</span>
                {item.id === 'dashboard' && pendingCount > 0 && (
                  <span className="ml-0.5 font-mono text-[10px] font-semibold text-amber-300 tabular-nums">
                    {pendingCount}
                  </span>
                )}
              </button>
            );
          })}
          <span className="mx-1 h-5 w-px shrink-0 bg-sky-200/12" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setAndroidMode(true)}
            className="flex items-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/12 hover:text-white whitespace-nowrap shrink-0"
          >
            <Smartphone className="h-3.5 w-3.5 text-sky-300" />
            <span>Android</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
