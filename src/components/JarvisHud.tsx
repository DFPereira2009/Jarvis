import React, { useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bot,
  ImagePlus,
  MessageSquare,
  Mic,
  MicOff,
  Play,
  Send,
  ShieldAlert,
  Smartphone,
  Square,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  AgentProfile,
  JarvisState,
  OpenJarvisState,
  SystemMetrics,
  WorkspaceTab,
} from '../shared/types';
import { JarvisOrb } from './JarvisOrb';
import { ConversationModal } from './ConversationModal';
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
      source?: 'desktop' | 'voice';
    }
  ) => Promise<{
    consentChallenge?: { consentToken: string; expiresAt: string; sensitiveCategories: string[]; reason: string };
  } | void>;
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
}

const QUICK_COMMANDS = [
  { label: 'Estado do PC', text: 'Qual é o estado atual de CPU, RAM e GPU?' },
  { label: 'Criar tarefa', text: 'Criar tarefa: rever permissões de Nível 2 no Jarvis' },
  { label: 'Enviar email (L2)', text: 'Enviar email para o João a confirmar a reunião de amanhã' },
  { label: 'Pagamento (L3)', text: 'Transferir 120 euros por MBWay para pagar a fatura' },
];

function formatUptimeClock(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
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
  onStartVoice,
  onStopVoice,
  onStopSpeaking,
  onSend,
  onDecideApproval,
  onCancelApproval,
  onToggleMicKill,
  onNavigate,
  onRunRoutine,
}: JarvisHudProps) {
  const [input, setInput] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState('agent-main');
  const [isFeedOpen, setIsFeedOpen] = useState(false);
  const [attachment, setAttachment] = useState<{
    name: string;
    mimeType: string;
    base64: string;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const effectiveState: JarvisState = state.emergencyStop
    ? 'ERROR'
    : sending
      ? 'THINKING'
      : voiceState !== 'IDLE'
        ? voiceState
        : state.jarvisState;

  const pendingApprovals = state.approvals.filter((a) => a.status === 'pending');

  const pendingConsentRef = useRef<{
    text: string;
    token: string;
    agentId: string;
    imageBase64?: string;
    imageMimeType?: string;
    attachmentName?: string;
  } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() && !attachment) return;
    const text = input.trim() || `Analisa esta imagem (${attachment?.name})`;
    setInput('');
    const currentAttachment = attachment;
    setAttachment(null);
    setIsFeedOpen(true);
    const res = await onSend(text, {
      agentId: selectedAgentId,
      source: 'desktop',
      imageBase64: currentAttachment?.base64,
      imageMimeType: currentAttachment?.mimeType,
      attachmentName: currentAttachment?.name,
    });
    if (res && res.consentChallenge?.consentToken) {
      pendingConsentRef.current = {
        text,
        token: res.consentChallenge.consentToken,
        agentId: selectedAgentId,
        imageBase64: currentAttachment?.base64,
        imageMimeType: currentAttachment?.mimeType,
        attachmentName: currentAttachment?.name,
      };
    } else {
      pendingConsentRef.current = null;
    }
  };

  const handleSendConsent = async (text: string) => {
    const pending = pendingConsentRef.current;
    if (!pending || pending.text !== text) {
      await onSend(text, { agentId: selectedAgentId });
      return;
    }
    pendingConsentRef.current = null;
    await onSend(pending.text, {
      consentToken: pending.token,
      agentId: pending.agentId,
      imageBase64: pending.imageBase64,
      imageMimeType: pending.imageMimeType,
      attachmentName: pending.attachmentName,
    });
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setAttachment({ name: file.name, mimeType: file.type || 'image/png', base64 });
      setIsFeedOpen(true);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const cpuPct = metrics?.cpuUsagePct ?? 0;
  const ramPct = metrics?.ramUsagePct ?? 0;
  const ramUsed = metrics?.ramUsedGb ?? 0;
  const ramTotal = metrics?.ramTotalGb ?? 32;
  const vramUsed = metrics?.targetHardware.vramAllocatedGb ?? 5.4;
  const vramTotal = metrics?.targetHardware.vramTotalGb ?? 12;
  const vramPct = Math.round((vramUsed / Math.max(1, vramTotal)) * 100);
  const healthPct = state.emergencyStop ? 32 : wsConnected ? 100 : 78;
  const connectedDevices = state.devices.filter((d) => d.status === 'connected');
  const activeLocalModel = state.models.find(
    (m) => m.id === state.routingConfig.activeLocalModelId
  );

  const statusHeadline = state.emergencyStop
    ? 'Emergency Stop Active'
    : effectiveState === 'THINKING'
      ? 'Processing neural request…'
      : effectiveState === 'LISTENING'
        ? 'Listening · Portuguese (PT-PT)'
        : effectiveState === 'SPEAKING'
          ? 'Speaking response…'
          : 'All systems operational';

  const statusTone = state.emergencyStop
    ? 'text-rose-300'
    : effectiveState === 'LISTENING' || effectiveState === 'SPEAKING'
      ? 'text-emerald-300'
      : effectiveState === 'THINKING' || effectiveState === 'PROCESSING'
        ? 'text-sky-300'
        : 'text-sky-100';

  const latestMsg = state.messages[state.messages.length - 1];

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
                <span className={state.emergencyStop ? 'text-rose-300' : wsConnected ? 'text-emerald-300' : 'text-amber-300'}>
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
                color="#38bdf8"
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
                sublabel={`${vramUsed}/${vramTotal} GB`}
                color="#22d3ee"
              />
            </div>
          </GlassSurface>

          {/* Quiet AI Engine Link Module */}
          <GlassSurface className="p-4">
            <SectionHeader
              title="AI Engine"
              meta={state.routingConfig.preferLocal ? 'Local first' : 'Cloud'}
            />
            <div className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Primary model</span>
                <span className="truncate font-mono text-slate-100 max-w-[140px]">
                  {activeLocalModel?.name.replace(' Instruct (Q4)', '').replace(' (Q4)', '') ?? 'Qwen 2.5 7B'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Cloud fallback</span>
                <span
                  className={`font-medium ${
                    state.routingConfig.cloudEnabled ? 'text-sky-200' : 'text-emerald-300'
                  }`}
                >
                  {state.routingConfig.cloudEnabled ? 'Authorized' : 'Private local'}
                </span>
              </div>
            </div>

            {/* Smooth bezier ambient activity curve */}
            <svg viewBox="0 0 240 48" className="mt-4 h-11 w-full" aria-hidden="true">
              <defs>
                <linearGradient id="spatialWaveFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="rgba(56, 189, 248, 0.28)" />
                  <stop offset="100%" stopColor="rgba(56, 189, 248, 0)" />
                </linearGradient>
              </defs>
              <path
                d="M0,36 C24,34 36,18 62,24 C86,29 102,12 128,18 C154,24 170,10 198,20 C216,26 228,16 240,14 L240,48 L0,48 Z"
                fill="url(#spatialWaveFill)"
              />
              <path
                d="M0,36 C24,34 36,18 62,24 C86,29 102,12 128,18 C154,24 170,10 198,20 C216,26 228,16 240,14"
                fill="none"
                stroke="#38bdf8"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>

            <div className="glass-divider my-3" />

            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>Voice · {state.voiceSettings.language}</span>
              <span className="truncate font-mono text-slate-300">
                &ldquo;{state.voiceSettings.wakeWord}&rdquo;
              </span>
            </div>
          </GlassSurface>
        </div>

        {/* CENTER LIVING ARC REACTOR STAGE */}
        <div className="order-1 flex min-w-0 flex-col items-center justify-center gap-4 xl:order-2">
          {/* Calm Wordmark */}
          <div className="text-center">
            <h1 className="font-display text-3xl font-semibold tracking-[0.22em] text-sky-100 sm:text-4xl glass-glow-text">
              JARVIS
            </h1>
            <p className="mt-1 text-xs text-slate-400">
              Personal AI Operating System
            </p>
          </div>

          {/* Unboxed Floating KPIs + Central 3D Arc Reactor */}
          <div className="relative flex w-full flex-col items-center justify-center gap-4 md:flex-row md:items-center md:justify-between">
            {/* Left Unboxed Floating Readouts */}
            <div className="hidden w-[112px] shrink-0 flex-col gap-5 text-left md:flex">
              <div>
                <div className="text-[11px] text-slate-400">VRAM budget</div>
                <div className="mt-0.5 font-mono text-xl font-semibold text-slate-100 tabular-nums">
                  {vramPct}%
                </div>
                <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                  {vramUsed}/{vramTotal} GB
                </div>
              </div>
              <div className="h-px w-10 bg-sky-200/15" aria-hidden="true" />
              <div>
                <div className="text-[11px] text-slate-400">Autonomy</div>
                <div className="mt-0.5 text-sm font-semibold text-sky-100">Hybrid</div>
                <div className="text-[10px] text-emerald-300">L0–L3 guard</div>
              </div>
            </div>

            {/* Central Reactive Arc Reactor with soft atmospheric aura */}
            <div className="relative flex flex-1 flex-col items-center justify-center">
              <div
                className="jarvis-aura pointer-events-none absolute inset-4 rounded-full"
                aria-hidden="true"
              />
              <JarvisOrb
                state={effectiveState}
                audioLevel={audioLevel}
                reducedMotion={state.appearance.reducedMotion}
              />
            </div>

            {/* Right Unboxed Floating Readouts */}
            <div className="hidden w-[112px] shrink-0 flex-col gap-5 text-right md:flex">
              <div>
                <div className="text-[11px] text-slate-400">Uptime</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-slate-100 tabular-nums">
                  {metrics ? formatUptimeClock(metrics.uptimeSec) : '00:00:00'}
                </div>
              </div>
              <div className="ml-auto h-px w-10 bg-sky-200/15" aria-hidden="true" />
              <div>
                <div className="text-[11px] text-slate-400">Agents</div>
                <div className="mt-0.5 font-mono text-xl font-semibold text-slate-100 tabular-nums">
                  {state.agents.length}
                </div>
              </div>
              <div className="ml-auto h-px w-10 bg-sky-200/15" aria-hidden="true" />
              <div>
                <div className="text-[11px] text-slate-400">Approvals</div>
                <div
                  className={`mt-0.5 font-mono text-xl font-semibold tabular-nums ${
                    pendingApprovals.length > 0 ? 'text-amber-300' : 'text-slate-100'
                  }`}
                >
                  {pendingApprovals.length}
                </div>
              </div>
            </div>
          </div>

          {/* Mobile compact unboxed KPI strip */}
          <div className="flex w-full items-center justify-around text-center md:hidden">
            <div>
              <div className="text-[11px] text-slate-400">Autonomy</div>
              <div className="text-xs font-semibold text-emerald-300">Hybrid L0–L3</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">Agents</div>
              <div className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                {state.agents.length}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">Approvals</div>
              <div
                className={`font-mono text-sm font-semibold tabular-nums ${
                  pendingApprovals.length > 0 ? 'text-amber-300' : 'text-slate-100'
                }`}
              >
                {pendingApprovals.length}
              </div>
            </div>
          </div>

          {/* Calm Core Status Line */}
          <div className="flex w-full max-w-md flex-col items-center gap-1.5 text-center">
            <div className={`text-sm font-medium ${statusTone}`}>{statusHeadline}</div>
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
              <p className="mt-1 max-w-sm text-xs text-sky-200">&ldquo;{transcript}&rdquo;</p>
            )}
            {voiceNotice && (
              <p className="mt-1 max-w-sm text-xs text-amber-300">{voiceNotice}</p>
            )}
          </div>

          {/* Compact Voice-First Floating Command Bar (Opens Full Modal Feed) */}
          <div className="glass-command-bar w-full max-w-xl min-w-0 p-2.5 sm:p-3 space-y-2">
            {attachment && (
              <div className="flex items-center justify-between rounded-xl border border-sky-400/30 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-100">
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
                title="Push to Talk (PT-PT)"
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition-all ${
                  voiceState === 'LISTENING'
                    ? 'border-emerald-400/60 bg-emerald-500/25 text-emerald-200 shadow-[0_0_18px_rgba(52,211,153,0.3)]'
                    : 'border-sky-300/30 bg-sky-500/15 text-sky-200 hover:border-sky-300/60 hover:bg-sky-500/25'
                }`}
              >
                {voiceState === 'LISTENING' ? (
                  <Square className="h-4 w-4" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>

              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder='Ask or say "Olá, Jarvis"…'
                aria-label="Jarvis command input"
                className="min-w-0 flex-1 bg-transparent px-2 py-2 text-sm text-slate-100 placeholder:text-slate-400/80 focus:outline-none"
              />

              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                aria-label="Attach screenshot or image"
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-sky-500/10 hover:text-sky-200 sm:flex"
              >
                <ImagePlus className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() =>
                  voiceState === 'SPEAKING' ? onStopSpeaking() : onToggleMicKill()
                }
                aria-label={voiceState === 'SPEAKING' ? 'Interrupt speech' : 'Mute microphone'}
                className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-sky-500/10 hover:text-sky-200 sm:flex"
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
                type="submit"
                disabled={sending || (!input.trim() && !attachment)}
                aria-label="Send command"
                className="flex h-10 shrink-0 items-center gap-1.5 rounded-2xl bg-sky-400 px-4 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-300 disabled:bg-slate-800/80 disabled:text-slate-500 whitespace-nowrap"
              >
                <Send className="h-3.5 w-3.5" />
                {sending ? 'Thinking…' : 'Send'}
              </button>
            </form>

            {/* Quiet Feed Launcher + Latest Response Preview */}
            <div className="flex items-center justify-between gap-3 border-t border-sky-200/10 px-1.5 pt-2">
              <div className="min-w-0 flex-1 truncate text-xs text-slate-400">
                {latestMsg ? (
                  <>
                    <span className="font-medium text-sky-200/90">
                      {latestMsg.role === 'user' ? 'You' : latestMsg.agentName || 'Jarvis'}:
                    </span>{' '}
                    {latestMsg.text}
                  </>
                ) : (
                  'Ready for voice or text commands.'
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsFeedOpen(true)}
                className="flex shrink-0 items-center gap-1.5 rounded-xl border border-sky-200/15 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition-colors hover:border-sky-300/40 hover:bg-sky-500/20 whitespace-nowrap"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                Feed ({state.messages.length})
                {pendingApprovals.length > 0 && (
                  <span className="ml-0.5 font-mono text-amber-300 tabular-nums">
                    · {pendingApprovals.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Subtle quick prompt suggestions floating unboxed */}
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-[11px]">
            {QUICK_COMMANDS.map((cmd) => (
              <button
                key={cmd.label}
                type="button"
                onClick={() => {
                  setInput(cmd.text);
                  setIsFeedOpen(true);
                }}
                className="text-slate-400 transition-colors hover:text-sky-200 whitespace-nowrap"
              >
                {cmd.label}
              </button>
            ))}
          </div>
        </div>

        {/* RIGHT FLOATING PERIPHERY */}
        <div className="order-3 flex flex-col gap-3.5">
          {/* Connected Agent Ecosystem */}
          <GlassSurface className="p-4">
            <SectionHeader
              title="Agents"
              action={
                <button
                  type="button"
                  onClick={() => onNavigate('agents')}
                  className="flex items-center gap-0.5 text-[11px] font-medium text-sky-300 transition-colors hover:text-sky-100 whitespace-nowrap"
                >
                  View all
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              }
            />
            <div className="mt-2.5 space-y-1.5">
              {state.agents.slice(0, 4).map((agent: AgentProfile) => {
                const isSelected = selectedAgentId === agent.id;
                const progress =
                  agent.status === 'running' ? 96 : agent.status === 'completed' ? 82 : 58;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    onClick={() => {
                      setSelectedAgentId(agent.id);
                      setIsFeedOpen(true);
                    }}
                    className={`group flex w-full items-center gap-2.5 rounded-2xl px-2 py-1.5 text-left transition-colors ${
                      isSelected
                        ? 'bg-sky-500/12 text-white'
                        : 'text-slate-200 hover:bg-sky-500/8'
                    }`}
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-sky-200/15 bg-[#081529] text-sky-300 transition-colors group-hover:border-sky-300/40">
                      <Bot className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2 text-xs font-medium">
                        <span className="truncate">{agent.name}</span>
                        <span className="font-mono text-[10px] text-slate-400">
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
              <div className="mt-2.5 flex items-center justify-between border-t border-sky-200/10 pt-2 text-[11px] text-slate-400">
                <span className="truncate">
                  Orchestrator: {state.orchestratorTasks[0].mode}
                </span>
                <span className="font-mono text-sky-300 tabular-nums">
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
                  className="text-[11px] font-medium text-sky-300 transition-colors hover:text-sky-100 whitespace-nowrap"
                >
                  Pair QR
                </button>
              }
            />
            <div className="mt-2.5 flex items-center gap-3">
              <div className="flex h-14 w-13 shrink-0 flex-col items-center justify-center rounded-2xl border border-sky-200/15 bg-[#081529]/85">
                <Smartphone className="h-5 w-5 text-sky-300" />
                <span className="mt-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                  {connectedDevices.length > 0
                    ? `${connectedDevices[0].batteryPct}%`
                    : 'Idle'}
                </span>
              </div>
              <div className="min-w-0 flex-1 space-y-1 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Link</span>
                  <span className="font-medium text-slate-100">
                    {connectedDevices.length > 0 ? 'Connected' : 'Ready to pair'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Transport</span>
                  <span className="text-slate-200">Local LAN</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-400">Routines</span>
                  <span className="font-mono text-slate-100 tabular-nums">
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
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-200/15 bg-sky-500/8 px-2.5 py-1.5 text-[11px] font-medium text-sky-100 transition-colors hover:border-sky-300/40 hover:bg-sky-500/16 disabled:opacity-40 whitespace-nowrap"
                >
                  <Play className="h-3 w-3 text-sky-300" />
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
                <span className={pendingApprovals.length > 0 ? 'text-amber-300' : 'text-emerald-300'}>
                  {pendingApprovals.length} pending
                </span>
              }
            />
            <div className="mt-2.5 flex items-center gap-3">
              {/* Soft calm circular radar */}
              <svg viewBox="0 0 80 80" className="h-16 w-16 shrink-0" aria-hidden="true">
                <circle
                  cx="40"
                  cy="40"
                  r="34"
                  fill="rgba(8, 22, 42, 0.55)"
                  stroke="rgba(125, 211, 252, 0.22)"
                  strokeWidth="1"
                />
                <circle
                  cx="40"
                  cy="40"
                  r="22"
                  fill="none"
                  stroke="rgba(125, 211, 252, 0.14)"
                  strokeWidth="1"
                />
                <circle
                  cx="40"
                  cy="40"
                  r="10"
                  fill="none"
                  stroke="rgba(125, 211, 252, 0.2)"
                  strokeWidth="1"
                />
                <g className="animate-radar-sweep">
                  <path
                    d="M40,40 L40,6 A34,34 0 0,1 69,23 Z"
                    fill="rgba(56, 189, 248, 0.18)"
                  />
                </g>
                {pendingApprovals.length > 0 && (
                  <circle cx="54" cy="27" r="3.5" fill="#fbbf24" />
                )}
              </svg>
              <div className="flex-1 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-400">Memories</span>
                  <span className="font-mono text-slate-100 tabular-nums">
                    {state.memories.length}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Open tasks</span>
                  <span className="font-mono text-slate-100 tabular-nums">
                    {state.tasks.filter((t) => !t.completed).length}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Guard</span>
                  <span className={state.emergencyStop ? 'text-rose-300' : 'text-emerald-300'}>
                    {state.emergencyStop ? 'Locked' : 'Active'}
                  </span>
                </div>
              </div>
            </div>

            {pendingApprovals[0] && (
              <div className="glass-surface-amber mt-3 p-2.5">
                <div className="flex items-center justify-between gap-1.5 text-xs font-medium text-amber-200">
                  <span className="flex items-center gap-1.5 truncate">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{pendingApprovals[0].title}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-amber-300">
                    {pendingApprovals[0].riskLevel ?? `L${pendingApprovals[0].level}`}
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-amber-100/80">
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
                    className="flex-1 rounded-xl border border-sky-200/15 bg-slate-950/75 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-rose-400/50"
                  >
                    Reject
                  </button>
                  {onCancelApproval && (
                    <button
                      type="button"
                      onClick={() => void onCancelApproval(pendingApprovals[0].id)}
                      className="rounded-xl border border-slate-700/80 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-300 hover:text-white"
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

      {/* Full Modal Conversation & Approval Feed */}
      <ConversationModal
        open={isFeedOpen}
        onClose={() => setIsFeedOpen(false)}
        state={state}
        sending={sending}
        voiceState={voiceState}
        selectedAgentId={selectedAgentId}
        onSelectAgent={setSelectedAgentId}
        input={input}
        onInputChange={setInput}
        attachment={attachment}
        onClearAttachment={() => setAttachment(null)}
        onTriggerFile={() => fileRef.current?.click()}
        onSubmit={handleSubmit}
        onSendConsent={handleSendConsent}
        onDecideApproval={onDecideApproval}
        onCancelApproval={onCancelApproval}
        onStartVoice={onStartVoice}
        onStopVoice={onStopVoice}
        onStopSpeaking={onStopSpeaking}
        onToggleMicKill={onToggleMicKill}
        quickCommands={QUICK_COMMANDS}
      />
    </div>
  );
}
