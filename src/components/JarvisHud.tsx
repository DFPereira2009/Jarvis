import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ImagePlus,
  MessageSquare,
  Mic,
  MicOff,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  Smartphone,
  Sliders,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  AgentProfile,
  AiRoutingConfig,
  JarvisState,
  OpenJarvisState,
  SystemMetrics,
  WorkspaceTab,
} from '../shared/types';
import {
  resolveActiveAgent,
  resolveAgentTheme,
  type AgentQuickAction,
} from '../shared/agentThemes';
import {
  AdaptiveVoiceController,
  DEFAULT_VOICE_IDLE_RETURN_MS,
  deriveVoiceUiState,
  formatVoiceStateLabel,
  type AdaptiveVoiceSnapshot,
} from '../shared/voiceInterface';
import { AgentEmblem } from './AgentEmblem';
import { JarvisOrb } from './JarvisOrb';
import { ConversationModal } from './ConversationModal';
import { ModelQuickSelectorModal } from './ModelQuickSelectorModal';
import { SafeRichText } from './SafeRichText';
import {
  buildPendingConsentChallenge,
  resolveConsentResendArgs,
  type ChatDispatchSource,
  type PendingConsentChallenge,
} from '../utils/chatConsentHelper';
import type { ChatConsentChallengeState } from './ChatView';
import {
  CircularGauge,
  GlassSurface,
  ProgressRail,
  SectionHeader,
} from './ui/GlassPrimitives';

interface JarvisHudProps {
  state: OpenJarvisState;
  metrics: SystemMetrics | null;
  wsConnected: boolean;
  sending: boolean;
  voiceState: JarvisState;
  transcript: string;
  voiceNotice: string | null;
  audioLevel: number;
  selectedAgentId: string;
  onSelectAgent: (agentId: string) => void;
  colorScheme: 'dark' | 'light';
  onStartVoice: (mode: 'ptt' | 'continuous') => void;
  onStopVoice: () => void;
  onStopSpeaking: () => void;
  onSend: (
    text: string,
    opts?: {
      agentId?: string;
      consentToken?: string;
      consentDenied?: boolean;
      imageBase64?: string;
      imageMimeType?: string;
      attachmentName?: string;
      source?: ChatDispatchSource;
    }
  ) => Promise<{
    consentChallenge?: {
      consentToken: string;
      expiresAt: string;
      sensitiveCategories: string[];
      reason: string;
    };
  } | void>;
  activeConsentChallenge?: ChatConsentChallengeState | null;
  onCancelSend?: () => void;
  onRetryLast?: () => Promise<unknown>;
  lastChatError?: { message: string; errorCode?: string; retryable: boolean } | null;
  onDecideApproval: (
    id: string,
    decision: 'approved' | 'rejected',
    decidedBy?: 'desktop' | 'android',
    expectedDigest?: string
  ) => Promise<void>;
  onCancelApproval?: (id: string) => Promise<void>;
  onToggleMode: (mode: 'standard' | 'compact' | 'fullscreen') => void;
  onToggleMicKill: () => void;
  onNavigate: (tab: WorkspaceTab) => void;
  onRunRoutine: (id: string) => Promise<void>;
  onUpdateRoutingConfig?: (updates: Partial<AiRoutingConfig>) => Promise<{ ok: boolean; error?: string }>;
  onRefreshModels?: (providerId?: string) => Promise<{ ok: boolean; error?: string }>;
  onToggleModelLoad?: (modelId: string) => Promise<{ ok: boolean; error?: string }>;
}

const QUICK_COMMANDS = [
  { label: 'Host Telemetry', text: 'Summarize current CPU, RAM, and GPU status.' },
  { label: 'Create Task', text: 'Create a task to review Level 2 approvals in Jarvis.' },
  { label: 'Send Email (L2)', text: 'Send an email confirming tomorrow’s project review.' },
  { label: 'Payment (L3)', text: 'Transfer 120 EUR to settle the monthly invoice.' },
];

function formatUptimeClock(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function usePrefersReducedMotion(): boolean {
  const [prefers, setPrefers] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setPrefers(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return prefers;
}

export function JarvisHud({
  state,
  metrics,
  wsConnected,
  sending,
  voiceState,
  transcript,
  voiceNotice,
  audioLevel,
  selectedAgentId,
  onSelectAgent,
  colorScheme,
  onStartVoice,
  onStopVoice,
  onStopSpeaking,
  onSend,
  activeConsentChallenge,
  onCancelSend,
  onRetryLast,
  lastChatError,
  onDecideApproval,
  onCancelApproval,
  onToggleMicKill,
  onNavigate,
  onRunRoutine,
  onUpdateRoutingConfig,
  onRefreshModels,
  onToggleModelLoad,
}: JarvisHudProps) {
  const [input, setInput] = useState('');
  const [isFeedOpen, setIsFeedOpen] = useState(false);
  const [isModelSelectorOpen, setIsModelSelectorOpen] = useState(false);
  const [attachment, setAttachment] = useState<{
    name: string;
    mimeType: string;
    base64: string;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const inlineFeedEndRef = useRef<HTMLDivElement | null>(null);
  const lastCommandSourceRef = useRef<'voice' | 'text'>('text');

  const prefersReducedMotion = usePrefersReducedMotion();
  const effectiveReducedMotion = Boolean(state.appearance.reducedMotion || prefersReducedMotion);

  const activeAgent = useMemo(
    () => resolveActiveAgent(state.agents, selectedAgentId),
    [state.agents, selectedAgentId]
  );
  const theme = useMemo(
    () => resolveAgentTheme(activeAgent.id, activeAgent),
    [activeAgent]
  );
  const tone = theme.tokens[colorScheme];

  const voiceControllerRef = useRef<AdaptiveVoiceController | null>(null);
  if (!voiceControllerRef.current) {
    voiceControllerRef.current = new AdaptiveVoiceController(DEFAULT_VOICE_IDLE_RETURN_MS);
  }
  const [voiceSnap, setVoiceSnap] = useState<AdaptiveVoiceSnapshot>(() =>
    voiceControllerRef.current!.getSnapshot()
  );

  useEffect(() => {
    const controller = voiceControllerRef.current!;
    const unsubscribe = controller.subscribe(setVoiceSnap);
    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, []);

  const derivedUiState = deriveVoiceUiState({
    voiceState,
    sending,
    emergencyStop: state.emergencyStop,
  });

  useEffect(() => {
    if (voiceState === 'LISTENING' || voiceState === 'SPEAKING') {
      lastCommandSourceRef.current = 'voice';
    }
    voiceControllerRef.current?.update(derivedUiState, lastCommandSourceRef.current);
  }, [derivedUiState, voiceState]);

  useEffect(() => {
    if (voiceSnap.expanded) {
      inlineFeedEndRef.current?.scrollIntoView({
        behavior: effectiveReducedMotion ? 'auto' : 'smooth',
      });
    }
  }, [effectiveReducedMotion, state.messages.length, voiceSnap.expanded]);

  const effectiveState: JarvisState = state.emergencyStop
    ? 'ERROR'
    : sending
      ? 'THINKING'
      : voiceState !== 'IDLE'
        ? voiceState
        : state.jarvisState;

  const pendingApprovals = state.approvals.filter((a) => a.status === 'pending');

  const pendingConsentRef = useRef<PendingConsentChallenge | null>(null);

  const dispatchPrompt = async (
    text: string,
    opts?: {
      source?: ChatDispatchSource;
      imageBase64?: string;
      imageMimeType?: string;
      attachmentName?: string;
    }
  ) => {
    const source: ChatDispatchSource = opts?.source ?? 'desktop';
    lastCommandSourceRef.current = source === 'voice' ? 'voice' : 'text';
    const res = await onSend(text, {
      agentId: activeAgent.id,
      source,
      imageBase64: opts?.imageBase64,
      imageMimeType: opts?.imageMimeType,
      attachmentName: opts?.attachmentName,
    });
    if (res && res.consentChallenge?.consentToken) {
      pendingConsentRef.current = buildPendingConsentChallenge({
        text,
        token: res.consentChallenge.consentToken,
        agentId: activeAgent.id,
        source,
        imageBase64: opts?.imageBase64,
        imageMimeType: opts?.imageMimeType,
        attachmentName: opts?.attachmentName,
      });
    } else {
      pendingConsentRef.current = null;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() && !attachment) return;
    const text = input.trim() || `Analyze this image (${attachment?.name})`;
    setInput('');
    const currentAttachment = attachment;
    setAttachment(null);
    await dispatchPrompt(text, {
      source: 'desktop',
      imageBase64: currentAttachment?.base64,
      imageMimeType: currentAttachment?.mimeType,
      attachmentName: currentAttachment?.name,
    });
  };

  const handleSendConsent = async (text: string) => {
    const pending = pendingConsentRef.current;
    pendingConsentRef.current = null;
    const resolved = resolveConsentResendArgs({
      pending,
      fallbackChallenge: activeConsentChallenge,
      text,
      activeAgentId: activeAgent.id,
      messages: state.messages,
    });
    if (resolved.options.source === 'voice') {
      lastCommandSourceRef.current = 'voice';
    }
    await onSend(resolved.text, resolved.options);
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setAttachment({ name: file.name, mimeType: file.type || 'image/png', base64 });
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleQuickAction = (action: AgentQuickAction) => {
    if (action.kind === 'navigate' && action.tab) {
      onNavigate(action.tab);
      return;
    }
    if (action.kind === 'routine' && action.routineId) {
      void onRunRoutine(action.routineId);
      return;
    }
    if (action.kind === 'prompt' && action.prompt) {
      void dispatchPrompt(action.prompt, { source: 'desktop' });
    }
  };

  const cpuPct = metrics?.cpuUsagePct ?? 0;
  const ramPct = metrics?.ramUsagePct ?? 0;
  const ramUsed = metrics?.ramUsedGb ?? 0;
  const ramTotal = metrics?.ramTotalGb ?? 32;
  const vramUsed = metrics?.targetHardware?.vramAllocatedGb ?? 0;
  const vramTotal = metrics?.targetHardware?.vramTotalGb ?? 0;
  const vramPct = vramTotal > 0 ? Math.round((vramUsed / vramTotal) * 100) : 0;
  const healthPct = state.emergencyStop ? 32 : wsConnected ? 100 : 78;
  const connectedDevices = state.devices.filter((d) => d.status === 'connected');
  const activeSelectedModelId =
    state.routingConfig.selectionMode === 'manual' && state.routingConfig.manualModelId
      ? state.routingConfig.manualModelId
      : state.routingConfig.activeLocalModelId || activeAgent.modelId;
  const activeAgentModel =
    state.models.find((m) => m.id === activeSelectedModelId) ??
    state.models.find((m) => m.id === activeAgent.modelId);

  const statusHeadline = state.emergencyStop
    ? 'Emergency Stop Active'
    : voiceSnap.uiState === 'listening'
      ? `Listening · ${state.voiceSettings.language}`
      : voiceSnap.uiState === 'processing'
        ? `${activeAgent.name} processing request…`
        : voiceSnap.uiState === 'speaking'
          ? `${activeAgent.name} speaking…`
          : `${activeAgent.role} · Systems nominal`;

  const statusTone = state.emergencyStop
    ? 'text-rose-600 dark:text-rose-300'
    : voiceSnap.uiState === 'listening' || voiceSnap.uiState === 'speaking'
      ? 'text-emerald-700 dark:text-emerald-300'
      : voiceSnap.uiState === 'processing'
        ? tone.accentText
        : tone.titleText;

  const latestMsg = state.messages[state.messages.length - 1];
  const recentInlineMessages = state.messages.slice(-14);
  const transitionClass = effectiveReducedMotion
    ? 'transition-none'
    : 'transition-all duration-500 ease-out';

  return (
    <div className="mx-auto flex w-full max-w-[1420px] flex-col gap-5 pb-4">
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        onChange={handleFile}
        className="hidden"
      />

      {/* Spacious 3-Column Fluid Spatial Layout */}
      <div className="grid w-full min-w-0 grid-cols-1 gap-5 xl:grid-cols-[276px_minmax(0,1fr)_288px] xl:items-center">
        {/* LEFT FLOATING PERIPHERY */}
        <div className="order-2 flex flex-col gap-3.5 xl:order-1">
          {/* System Vitality Circular Gauges */}
          <GlassSurface className="p-4">
            <SectionHeader
              title="System Vitality"
              meta={
                <span
                  className={
                    state.emergencyStop
                      ? 'text-rose-600 dark:text-rose-300'
                      : wsConnected
                        ? 'text-emerald-600 dark:text-emerald-300'
                        : 'text-amber-600 dark:text-amber-300'
                  }
                >
                  {state.emergencyStop ? 'Paused' : wsConnected ? 'Nominal' : 'Syncing'}
                </span>
              }
            />
            <div className="mt-3.5 grid grid-cols-2 gap-y-3.5 gap-x-2">
              <CircularGauge
                value={healthPct}
                label="Health"
                sublabel={wsConnected ? 'Live sync' : 'Waiting'}
                color={state.emergencyStop ? '#f87171' : '#34d399'}
              />
              <CircularGauge
                value={cpuPct}
                label="CPU"
                sublabel={`${metrics?.cpuCores ?? 4} cores`}
                color={theme.primaryAccent}
              />
              <CircularGauge
                value={ramPct}
                label="RAM"
                sublabel={`${ramUsed}/${ramTotal} GB`}
                color="#60a5fa"
              />
              <CircularGauge
                value={vramPct}
                label="VRAM"
                sublabel={vramTotal > 0 ? `${vramUsed}/${vramTotal} GB` : 'Shared'}
                color={theme.secondaryAccent}
              />
            </div>
          </GlassSurface>

          {/* Active Workspace Capability & AI Engine Summary */}
          <GlassSurface className="p-4">
            <SectionHeader
              title="Workspace Core"
              meta={
                <span className={`font-mono text-[11px] ${tone.accentText}`}>
                  {theme.emblem.code}
                </span>
              }
            />
            <div className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-400">Active model</span>
                <button
                  type="button"
                  onClick={() => setIsModelSelectorOpen(true)}
                  className="flex items-center gap-1 max-w-[145px] truncate font-mono text-slate-900 transition-colors hover:text-sky-500 dark:text-slate-100 dark:hover:text-sky-300"
                  title="Click to open AI Model & Provider Selector"
                >
                  <span className="truncate">
                    {activeAgentModel?.name.replace(' Instruct (Q4)', '').replace(' (Q4)', '') ??
                      activeSelectedModelId}
                  </span>
                  <span className="text-[10px] text-sky-400 underline shrink-0">Change</span>
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-400">Permission ceiling</span>
                <span className={`font-mono font-medium ${tone.accentText}`}>
                  Level {activeAgent.maxPermissionLevel}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-400">Allowed tools</span>
                <span className="font-mono text-slate-900 dark:text-slate-100 tabular-nums">
                  {activeAgent.tools.length}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-600 dark:text-slate-400">Routing</span>
                <span
                  className={`font-medium ${
                    state.routingConfig.cloudEnabled
                      ? tone.accentText
                      : 'text-emerald-600 dark:text-emerald-300'
                  }`}
                >
                  {state.routingConfig.cloudEnabled ? 'Hybrid cloud' : 'Private local'}
                </span>
              </div>
            </div>

            <svg viewBox="0 0 240 48" className="mt-4 h-11 w-full" aria-hidden="true">
              <defs>
                <linearGradient id="spatialWaveFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={theme.primaryAccent} stopOpacity="0.28" />
                  <stop offset="100%" stopColor={theme.primaryAccent} stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d="M0,36 C24,34 36,18 62,24 C86,29 102,12 128,18 C154,24 170,10 198,20 C216,26 228,16 240,14 L240,48 L0,48 Z"
                fill="url(#spatialWaveFill)"
              />
              <path
                d="M0,36 C24,34 36,18 62,24 C86,29 102,12 128,18 C154,24 170,10 198,20 C216,26 228,16 240,14"
                fill="none"
                stroke={theme.primaryAccent}
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>

            <div className="glass-divider my-3" />

            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
              <span>Voice · {state.voiceSettings.language}</span>
              <span className="truncate font-mono text-slate-800 dark:text-slate-300">
                &ldquo;{state.voiceSettings.wakeWord}&rdquo;
              </span>
            </div>
          </GlassSurface>
        </div>

        {/* CENTER AGENT WORKSPACE & ADAPTIVE VOICE STAGE */}
        <div
          data-testid="agent-workspace-stage"
          data-agent-id={activeAgent.id}
          data-voice-state={voiceSnap.uiState}
          data-voice-expanded={voiceSnap.expanded ? 'true' : 'false'}
          className="order-1 flex min-w-0 flex-col items-center justify-center gap-4 xl:order-2"
        >
          {/* Agent Identity Header + Quick Agent Strip */}
          <div className="flex w-full flex-col items-center gap-2 text-center">
            <div className="inline-flex items-center gap-2.5">
              <span
                className={`flex h-9 w-9 items-center justify-center rounded-xl border ${tone.activeBg} ${tone.activeBorder}`}
              >
                <AgentEmblem
                  variant={theme.emblem.variant}
                  accentColor={theme.primaryAccent}
                  size={22}
                />
              </span>
              <h1
                data-testid="workspace-agent-title"
                className={`font-display text-2xl font-semibold tracking-[0.18em] sm:text-3xl glass-glow-text ${tone.titleText}`}
              >
                {activeAgent.name}
              </h1>
            </div>
            <p className="max-w-lg text-xs text-slate-600 dark:text-slate-400">
              <span className={`font-medium ${tone.accentText}`}>{activeAgent.role}</span>
              {' · '}
              {activeAgent.description}
            </p>

            {/* Immediate Reload-Free Agent Switcher */}
            <div
              role="group"
              aria-label="Switch active agent workspace"
              className="mt-1 flex max-w-full flex-wrap items-center justify-center gap-1.5"
            >
              {state.agents.slice(0, 5).map((agent) => {
                const agTheme = resolveAgentTheme(agent.id, agent);
                const isSelected = agent.id === activeAgent.id;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectAgent(agent.id)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      isSelected
                        ? `${tone.activeBg} ${tone.activeBorder} ${tone.titleText}`
                        : 'border-slate-300/70 bg-white/60 text-slate-700 hover:border-slate-400 dark:border-slate-700/70 dark:bg-slate-900/50 dark:text-slate-300 dark:hover:text-white'
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: agTheme.primaryAccent }}
                      aria-hidden="true"
                    />
                    <span>{agent.name}</span>
                  </button>
                );
              })}
            </div>

            {/* Quick Model Selector Trigger Badge in Center Stage */}
            <div className="mt-1.5 flex items-center justify-center">
              <button
                type="button"
                onClick={() => setIsModelSelectorOpen(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-sky-400/30 bg-sky-500/10 px-3 py-1 text-xs text-sky-200 transition-colors hover:border-sky-400/60 hover:bg-sky-500/20"
                title="Select active model or change routing mode"
              >
                <Sliders className="h-3.5 w-3.5 text-sky-300" />
                <span>
                  AI Engine:{' '}
                  <strong>
                    {activeAgentModel?.name.replace(' Instruct (Q4)', '').replace(' (Q4)', '') ??
                      activeSelectedModelId}
                  </strong>
                </span>
                <span className="rounded bg-sky-500/25 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-sky-200">
                  {state.routingConfig.selectionMode === 'manual' ? 'Manual Lock' : 'Auto Routing'}
                </span>
              </button>
            </div>
          </div>

          {/* Unboxed Floating KPIs + Central 3D Reactor (scales down smoothly when voice expanded) */}
          <div
            className={`relative flex w-full flex-col items-center justify-center gap-4 ${transitionClass} ${
              voiceSnap.expanded
                ? 'md:justify-center'
                : 'md:flex-row md:items-center md:justify-between'
            }`}
          >
            {!voiceSnap.expanded && (
              <div className="hidden w-[112px] shrink-0 flex-col gap-5 text-left md:flex">
                <div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">VRAM budget</div>
                  <div className="mt-0.5 font-mono text-xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    {vramTotal > 0 ? `${vramPct}%` : 'Shared'}
                  </div>
                  <div className="font-mono text-[10px] text-slate-600 dark:text-slate-400 tabular-nums">
                    {vramTotal > 0 ? `${vramUsed}/${vramTotal} GB` : 'Host managed'}
                  </div>
                </div>
                <div className="h-px w-10 bg-slate-300/70 dark:bg-sky-200/15" aria-hidden="true" />
                <div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Guardrail</div>
                  <div className={`mt-0.5 text-sm font-semibold ${tone.titleText}`}>
                    Max L{activeAgent.maxPermissionLevel}
                  </div>
                  <div className="text-[10px] text-emerald-700 dark:text-emerald-300">
                    Policy enforced
                  </div>
                </div>
              </div>
            )}

            {/* Central Reactive Core with soft atmospheric aura */}
            <div className="relative flex flex-col items-center justify-center">
              <div
                className="jarvis-aura pointer-events-none absolute inset-4 rounded-full"
                aria-hidden="true"
              />
              <JarvisOrb
                state={effectiveState}
                audioLevel={audioLevel}
                compact={voiceSnap.orbCompact}
                reducedMotion={effectiveReducedMotion}
                agentPalette={theme.orbPalette}
                agentLabel={activeAgent.name}
              />
            </div>

            {!voiceSnap.expanded && (
              <div className="hidden w-[112px] shrink-0 flex-col gap-5 text-right md:flex">
                <div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Uptime</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    {metrics ? formatUptimeClock(metrics.uptimeSec) : '00:00:00'}
                  </div>
                </div>
                <div className="ml-auto h-px w-10 bg-slate-300/70 dark:bg-sky-200/15" aria-hidden="true" />
                <div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Agents</div>
                  <div className="mt-0.5 font-mono text-xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                    {state.agents.length}
                  </div>
                </div>
                <div className="ml-auto h-px w-10 bg-slate-300/70 dark:bg-sky-200/15" aria-hidden="true" />
                <div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">Approvals</div>
                  <div
                    className={`mt-0.5 font-mono text-xl font-semibold tabular-nums ${
                      pendingApprovals.length > 0
                        ? 'text-amber-600 dark:text-amber-300'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {pendingApprovals.length}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Core Status Line & Live Voice State Indicator */}
          <div className="flex w-full max-w-md flex-col items-center gap-1.5 text-center">
            <div className="flex items-center justify-center gap-2">
              <span
                data-testid="voice-state-badge"
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 font-mono text-[11px] font-medium ${
                  voiceSnap.uiState === 'listening'
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-200'
                    : voiceSnap.uiState === 'speaking'
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-200'
                      : voiceSnap.uiState === 'processing'
                        ? `${tone.activeBorder} ${tone.activeBg} ${tone.accentText}`
                        : 'border-slate-300/80 bg-white/70 text-slate-600 dark:border-slate-700/70 dark:bg-slate-900/60 dark:text-slate-300'
                }`}
              >
                {voiceSnap.uiState === 'speaking' && <Volume2 className="h-3 w-3" />}
                {voiceSnap.uiState === 'listening' && <Mic className="h-3 w-3" />}
                <span>{formatVoiceStateLabel(voiceSnap.uiState)}</span>
              </span>
              <span className={`text-sm font-medium ${statusTone}`}>{statusHeadline}</span>
            </div>
            <ProgressRail
              value={
                state.emergencyStop
                  ? 22
                  : effectiveState === 'THINKING'
                    ? 68
                    : wsConnected
                      ? 96
                      : 55
              }
              tone={
                state.emergencyStop
                  ? 'rose'
                  : effectiveState === 'LISTENING' || effectiveState === 'SPEAKING'
                    ? 'emerald'
                    : 'cyan'
              }
              className="w-48 !h-1"
            />
            {transcript && (
              <p className={`mt-1 max-w-sm text-xs ${tone.accentText}`}>&ldquo;{transcript}&rdquo;</p>
            )}
            {voiceNotice && (
              <p className="mt-1 max-w-sm text-xs text-amber-700 dark:text-amber-300">{voiceNotice}</p>
            )}
          </div>

          {/* ADAPTIVE INLINE VOICE CONVERSATION PANEL (replaces modal popup during voice) */}
          {voiceSnap.expanded && (
            <section
              aria-label="Active voice conversation"
              data-testid="inline-voice-conversation"
              className={`glass-surface w-full max-w-xl overflow-hidden ${transitionClass}`}
            >
              <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 px-4 py-2.5 dark:border-sky-200/12">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-100">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      voiceSnap.uiState === 'listening' || voiceSnap.uiState === 'speaking'
                        ? 'bg-emerald-400'
                        : voiceSnap.uiState === 'processing'
                          ? 'bg-sky-400'
                          : 'bg-slate-400'
                    }`}
                  />
                  <span>
                    {activeAgent.name} · {formatVoiceStateLabel(voiceSnap.uiState)}
                  </span>
                  {voiceSnap.returningToIdle && (
                    <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                      (returning to idle in ~5s)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {voiceState === 'SPEAKING' && (
                    <button
                      type="button"
                      onClick={onStopSpeaking}
                      className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-200"
                    >
                      Stop Speech
                    </button>
                  )}
                  {voiceSnap.uiState === 'idle' && (
                    <button
                      type="button"
                      onClick={() => voiceControllerRef.current?.collapseNow()}
                      aria-label="Minimize voice conversation"
                      className="rounded-lg border border-slate-300/80 px-2 py-1 text-[11px] text-slate-600 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:text-white"
                    >
                      Collapse
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-60 space-y-2.5 overflow-y-auto px-4 py-3 text-xs">
                {recentInlineMessages.length === 0 ? (
                  <p className="text-center text-slate-500 dark:text-slate-400">
                    Speak naturally or type below to continue with {activeAgent.name}.
                  </p>
                ) : (
                  recentInlineMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`rounded-xl px-3 py-2 ${
                        msg.role === 'user'
                          ? `ml-auto max-w-[85%] border ${tone.activeBorder} ${tone.activeBg} text-slate-900 dark:text-slate-100`
                          : 'mr-auto max-w-[90%] border border-slate-200 bg-slate-50/90 text-slate-800 dark:border-slate-800 dark:bg-slate-900/75 dark:text-slate-100'
                      }`}
                    >
                      <div className="mb-0.5 flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                        <span className="font-semibold">
                          {msg.role === 'user' ? 'You' : msg.agentName || activeAgent.name}
                        </span>
                        <span className="font-mono">
                          {new Date(msg.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <SafeRichText text={msg.text} className="whitespace-pre-wrap leading-relaxed" />
                      {msg.routing?.requiresConsent && (
                        <button
                          type="button"
                          onClick={() => {
                            const lastPrompt =
                              [...state.messages].reverse().find((m) => m.role === 'user')?.text ??
                              msg.text;
                            void handleSendConsent(lastPrompt);
                          }}
                          className="mt-2 rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                        >
                          Authorize &amp; Send
                        </button>
                      )}
                    </div>
                  ))
                )}

                {sending && (
                  <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-slate-600 dark:border-sky-400/20 dark:bg-sky-950/30 dark:text-sky-200">
                    <span>{activeAgent.name} is synthesizing a response…</span>
                    {onCancelSend && (
                      <button
                        type="button"
                        onClick={onCancelSend}
                        className="rounded-md border border-slate-300 px-2 py-0.5 text-[11px] dark:border-slate-700"
                      >
                        Stop
                      </button>
                    )}
                  </div>
                )}

                {lastChatError && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-rose-700 dark:text-rose-200">
                    <span className="truncate">{lastChatError.message}</span>
                    {lastChatError.retryable && onRetryLast && (
                      <button
                        type="button"
                        onClick={() => void onRetryLast()}
                        className="inline-flex items-center gap-1 rounded-md bg-rose-500/20 px-2 py-1 text-[11px] font-medium"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Retry
                      </button>
                    )}
                  </div>
                )}
                <div ref={inlineFeedEndRef} />
              </div>
            </section>
          )}

          {/* Voice-First Floating Command Bar (Keyboard + Voice Always Active) */}
          <div className="glass-command-bar w-full max-w-xl min-w-0 space-y-2 p-2.5 sm:p-3">
            {attachment && (
              <div className="flex items-center justify-between rounded-xl border border-sky-400/30 bg-sky-500/10 px-3 py-1.5 text-xs text-slate-900 dark:text-sky-100">
                <span className="truncate font-mono">{attachment.name}</span>
                <button
                  type="button"
                  onClick={() => setAttachment(null)}
                  aria-label="Remove attachment"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <form onSubmit={handleSubmit} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  voiceState === 'LISTENING' ? onStopVoice() : onStartVoice('ptt')
                }
                disabled={state.voiceSettings.micKilled}
                aria-label={voiceState === 'LISTENING' ? 'Stop microphone' : 'Push to talk'}
                title={`Push to Talk (${state.voiceSettings.language})`}
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition-all ${
                  voiceState === 'LISTENING'
                    ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-700 dark:text-emerald-200'
                    : `${tone.activeBorder} ${tone.activeBg} ${tone.accentText} hover:opacity-90`
                }`}
              >
                {voiceState === 'LISTENING' ? (
                  <Square className="h-4 w-4" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>

              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={`Ask ${activeAgent.name} or say "${state.voiceSettings.wakeWord}"…`}
                aria-label={`${activeAgent.name} command input`}
                className="min-w-0 flex-1 bg-transparent px-2 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-400/80"
              />

              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                aria-label="Attach screenshot or image"
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-sky-500/10 dark:hover:text-sky-200 sm:flex"
              >
                <ImagePlus className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() =>
                  voiceState === 'SPEAKING' ? onStopSpeaking() : onToggleMicKill()
                }
                aria-label={voiceState === 'SPEAKING' ? 'Interrupt speech' : 'Mute microphone'}
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-sky-500/10 dark:hover:text-sky-200 sm:flex"
              >
                {voiceState === 'SPEAKING' ? (
                  <VolumeX className="h-4 w-4 text-amber-500 dark:text-amber-300" />
                ) : state.voiceSettings.micKilled ? (
                  <MicOff className="h-4 w-4 text-rose-500 dark:text-rose-400" />
                ) : (
                  <VolumeX className="h-4 w-4 opacity-70" />
                )}
              </button>

              <button
                type="submit"
                disabled={sending || (!input.trim() && !attachment)}
                aria-label="Send command"
                className={`flex h-10 shrink-0 items-center gap-1.5 rounded-2xl px-4 text-xs font-semibold transition-colors whitespace-nowrap disabled:bg-slate-300 disabled:text-slate-500 dark:disabled:bg-slate-800/80 dark:disabled:text-slate-500 ${tone.buttonBg} ${tone.buttonHoverBg} ${tone.buttonText}`}
              >
                <Send className="h-3.5 w-3.5" />
                {sending ? 'Thinking…' : 'Send'}
              </button>
            </form>

            {/* Latest Response Preview + Optional Full History Modal Trigger */}
            <div className="flex items-center justify-between gap-3 border-t border-slate-200/80 px-1.5 pt-2 dark:border-sky-200/10">
              <div className="min-w-0 flex-1 truncate text-xs text-slate-600 dark:text-slate-400">
                {latestMsg ? (
                  <>
                    <span className={`font-medium ${tone.accentText}`}>
                      {latestMsg.role === 'user' ? 'You' : latestMsg.agentName || activeAgent.name}:
                    </span>{' '}
                    {latestMsg.text}
                  </>
                ) : (
                  `Ready for voice or text commands (${activeAgent.name}).`
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsFeedOpen(true)}
                className={`flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${tone.activeBorder} ${tone.activeBg} ${tone.accentText}`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                Feed ({state.messages.length})
                {pendingApprovals.length > 0 && (
                  <span className="ml-0.5 font-mono text-amber-600 dark:text-amber-300 tabular-nums">
                    · {pendingApprovals.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Agent-Specific Quick Actions */}
          <div className="flex flex-wrap items-center justify-center gap-2 text-[11px]">
            {theme.quickActions.map((action) => (
              <button
                key={action.id}
                type="button"
                onClick={() => handleQuickAction(action)}
                className="rounded-lg border border-slate-300/70 bg-white/70 px-2.5 py-1 text-slate-700 transition-colors hover:border-slate-400 hover:text-slate-950 dark:border-slate-700/70 dark:bg-slate-900/50 dark:text-slate-300 dark:hover:text-white whitespace-nowrap"
              >
                {action.label}
              </button>
            ))}
          </div>
        </div>

        {/* RIGHT FLOATING PERIPHERY */}
        <div className="order-3 flex flex-col gap-3.5">
          {/* Connected Agent Ecosystem (Live Switcher) */}
          <GlassSurface className="p-4">
            <SectionHeader
              title="Agents"
              action={
                <button
                  type="button"
                  onClick={() => onNavigate('agents')}
                  className={`flex items-center gap-0.5 text-[11px] font-medium transition-colors whitespace-nowrap ${tone.accentText}`}
                >
                  View all
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              }
            />
            <div className="mt-2.5 space-y-1.5">
              {state.agents.slice(0, 5).map((agent: AgentProfile) => {
                const isSelected = activeAgent.id === agent.id;
                const agTheme = resolveAgentTheme(agent.id, agent);
                const agTone = agTheme.tokens[colorScheme];
                const progress =
                  agent.status === 'running' ? 96 : agent.status === 'completed' ? 82 : 58;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    onClick={() => onSelectAgent(agent.id)}
                    className={`group flex w-full items-center gap-2.5 rounded-2xl border px-2.5 py-1.5 text-left transition-colors ${
                      isSelected
                        ? `${agTone.activeBg} ${agTone.activeBorder} ${agTone.titleText}`
                        : 'border-transparent text-slate-700 hover:bg-slate-200/50 dark:text-slate-200 dark:hover:bg-sky-500/8'
                    }`}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-slate-300/70 bg-white dark:border-sky-200/15 dark:bg-[#081529]">
                      <AgentEmblem
                        variant={agTheme.emblem.variant}
                        accentColor={agTheme.primaryAccent}
                        size={16}
                      />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2 text-xs font-medium">
                        <span className="truncate">{agent.name}</span>
                        <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                          L{agent.maxPermissionLevel}
                        </span>
                      </div>
                      <ProgressRail
                        value={progress}
                        tone={agent.status === 'running' ? 'emerald' : 'cyan'}
                        className="mt-1 !h-1"
                      />
                    </div>
                  </button>
                );
              })}
            </div>
            {state.orchestratorTasks && state.orchestratorTasks.length > 0 && (
              <div className="mt-2.5 flex items-center justify-between border-t border-slate-200/80 pt-2 text-[11px] text-slate-600 dark:border-sky-200/10 dark:text-slate-400">
                <span className="truncate">
                  Orchestrator: {state.orchestratorTasks[0].mode}
                </span>
                <span className={`font-mono tabular-nums ${tone.accentText}`}>
                  {state.orchestratorTasks[0].status}
                </span>
              </div>
            )}
          </GlassSurface>

          {/* Android Companion & Quick Routines */}
          <GlassSurface className="p-4">
            <SectionHeader
              title="Android & Routines"
              action={
                <button
                  type="button"
                  onClick={() => onNavigate('devices')}
                  className={`text-[11px] font-medium transition-colors whitespace-nowrap ${tone.accentText}`}
                >
                  Pair QR
                </button>
              }
            />
            <div className="mt-2.5 flex items-center gap-3">
              <div className="flex h-14 w-13 shrink-0 flex-col items-center justify-center rounded-2xl border border-slate-300/70 bg-white dark:border-sky-200/15 dark:bg-[#081529]/85">
                <Smartphone className="h-5 w-5" style={{ color: theme.primaryAccent }} />
                <span className="mt-0.5 font-mono text-[10px] text-slate-600 dark:text-slate-400 tabular-nums">
                  {connectedDevices.length > 0
                    ? `${connectedDevices[0].batteryPct}%`
                    : 'Idle'}
                </span>
              </div>
              <div className="min-w-0 flex-1 space-y-1 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">Link</span>
                  <span className="font-medium text-slate-900 dark:text-slate-100">
                    {connectedDevices.length > 0 ? 'Connected' : 'Ready to pair'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">Transport</span>
                  <span className="text-slate-800 dark:text-slate-200">Local LAN</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-600 dark:text-slate-400">Routines</span>
                  <span className="font-mono text-slate-900 dark:text-slate-100 tabular-nums">
                    {state.automations.filter((a) => a.enabled).length} active
                  </span>
                </div>
              </div>
            </div>
            <div className="mt-3 flex gap-2">
              {state.automations.slice(1, 3).map((wf) => (
                <button
                  key={wf.id}
                  type="button"
                  disabled={state.emergencyStop}
                  onClick={() => void onRunRoutine(wf.id)}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300/70 bg-white/75 px-2.5 py-1.5 text-[11px] font-medium text-slate-800 transition-colors hover:border-slate-400 disabled:opacity-40 dark:border-sky-200/15 dark:bg-sky-500/8 dark:text-sky-100 dark:hover:border-sky-300/40 whitespace-nowrap"
                >
                  <Play className="h-3 w-3" style={{ color: theme.primaryAccent }} />
                  {wf.name.split(' ')[0]}
                </button>
              ))}
            </div>
          </GlassSurface>

          {/* Security Radar & Pending Approval */}
          <GlassSurface className="p-4">
            <SectionHeader
              title="Security & Approvals"
              meta={
                <span
                  className={
                    pendingApprovals.length > 0
                      ? 'text-amber-600 dark:text-amber-300'
                      : 'text-emerald-600 dark:text-emerald-300'
                  }
                >
                  {pendingApprovals.length} pending
                </span>
              }
            />
            <div className="mt-2.5 flex items-center gap-3">
              <svg viewBox="0 0 80 80" className="h-16 w-16 shrink-0" aria-hidden="true">
                <circle
                  cx="40"
                  cy="40"
                  r="34"
                  fill={colorScheme === 'light' ? 'rgba(241, 245, 249, 0.9)' : 'rgba(8, 22, 42, 0.55)'}
                  stroke={theme.primaryAccent}
                  strokeOpacity="0.28"
                  strokeWidth="1"
                />
                <circle
                  cx="40"
                  cy="40"
                  r="22"
                  fill="none"
                  stroke={theme.primaryAccent}
                  strokeOpacity="0.18"
                  strokeWidth="1"
                />
                <circle
                  cx="40"
                  cy="40"
                  r="10"
                  fill="none"
                  stroke={theme.primaryAccent}
                  strokeOpacity="0.24"
                  strokeWidth="1"
                />
                <g className="animate-radar-sweep">
                  <path
                    d="M40,40 L40,6 A34,34 0 0,1 69,23 Z"
                    fill={theme.primaryAccent}
                    fillOpacity="0.2"
                  />
                </g>
                {pendingApprovals.length > 0 && (
                  <circle cx="54" cy="27" r="3.5" fill="#fbbf24" />
                )}
              </svg>
              <div className="flex-1 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-400">Memories</span>
                  <span className="font-mono text-slate-900 dark:text-slate-100 tabular-nums">
                    {state.memories.length}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-400">Open tasks</span>
                  <span className="font-mono text-slate-900 dark:text-slate-100 tabular-nums">
                    {state.tasks.filter((t) => !t.completed).length}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600 dark:text-slate-400">Guard</span>
                  <span
                    className={
                      state.emergencyStop
                        ? 'text-rose-600 dark:text-rose-300'
                        : 'text-emerald-600 dark:text-emerald-300'
                    }
                  >
                    {state.emergencyStop ? 'Locked' : 'Active'}
                  </span>
                </div>
              </div>
            </div>

            {pendingApprovals[0] && (
              <div className="glass-surface-amber mt-3 p-2.5">
                <div className="flex items-center justify-between gap-1.5 text-xs font-medium text-amber-900 dark:text-amber-200">
                  <span className="flex items-center gap-1.5 truncate">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{pendingApprovals[0].title}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-amber-700 dark:text-amber-300">
                    {pendingApprovals[0].riskLevel ?? `L${pendingApprovals[0].level}`}
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-amber-800 dark:text-amber-100/80">
                  <span>{pendingApprovals[0].agentId ?? pendingApprovals[0].source}</span>
                  {pendingApprovals[0].target ? ` · ${pendingApprovals[0].target}` : ''}
                  {pendingApprovals[0].expiresAt
                    ? ` · exp ${new Date(pendingApprovals[0].expiresAt).toLocaleTimeString()}`
                    : ''}
                </div>
                <div className="mt-2 flex gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void onDecideApproval(
                        pendingApprovals[0].id,
                        'approved',
                        'desktop',
                        pendingApprovals[0].digest
                      )
                    }
                    className="flex-1 rounded-xl bg-emerald-500 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void onDecideApproval(
                        pendingApprovals[0].id,
                        'rejected',
                        'desktop',
                        pendingApprovals[0].digest
                      )
                    }
                    className="flex-1 rounded-xl border border-slate-300 bg-white py-1.5 text-xs font-medium text-slate-800 transition-colors hover:border-rose-400/50 dark:border-sky-200/15 dark:bg-slate-950/75 dark:text-slate-200"
                  >
                    Reject
                  </button>
                  {onCancelApproval && (
                    <button
                      type="button"
                      onClick={() => void onCancelApproval(pendingApprovals[0].id)}
                      className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:text-slate-950 dark:border-slate-700/80 dark:bg-slate-950/60 dark:text-slate-300 dark:hover:text-white"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            )}
          </GlassSurface>
        </div>
      </div>

      {/* Explicit Full Conversation & Approval Feed Modal (opened only by manual button) */}
      <ConversationModal
        open={isFeedOpen}
        onClose={() => setIsFeedOpen(false)}
        state={state}
        sending={sending}
        voiceState={voiceState}
        selectedAgentId={activeAgent.id}
        onSelectAgent={onSelectAgent}
        input={input}
        onInputChange={setInput}
        attachment={attachment}
        onClearAttachment={() => setAttachment(null)}
        onTriggerFile={() => fileRef.current?.click()}
        onSubmit={handleSubmit}
        onCancelSend={onCancelSend}
        onRetryLast={onRetryLast}
        lastChatError={lastChatError}
        onSendConsent={handleSendConsent}
        onDecideApproval={onDecideApproval}
        onCancelApproval={onCancelApproval}
        onStartVoice={onStartVoice}
        onStopVoice={onStopVoice}
        onStopSpeaking={onStopSpeaking}
        onToggleMicKill={onToggleMicKill}
        quickCommands={QUICK_COMMANDS}
      />

      {/* Direct HUD Quick Model & Provider Selector Modal */}
      <ModelQuickSelectorModal
        open={isModelSelectorOpen}
        onClose={() => setIsModelSelectorOpen(false)}
        state={state}
        sending={sending}
        onUpdateRoutingConfig={onUpdateRoutingConfig}
        onRefreshModels={onRefreshModels}
        onToggleModelLoad={onToggleModelLoad}
      />
    </div>
  );
}
