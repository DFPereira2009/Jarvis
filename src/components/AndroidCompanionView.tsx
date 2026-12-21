import React, { useState } from 'react';
import {
  ArrowLeft,
  Check,
  Mic,
  Play,
  Send,
  ShieldAlert,
  Wifi,
  X,
} from 'lucide-react';
import type { OpenJarvisState, SystemMetrics } from '../shared/types';
import { GlassSurface, SectionHeader } from './ui/GlassPrimitives';
import { apiFetch } from '../utils/apiClient';

interface AndroidCompanionViewProps {
  state: OpenJarvisState;
  metrics: SystemMetrics | null;
  wsConnected: boolean;
  onBack: () => void;
  onSend: (text: string, opts?: { source: 'android' }) => Promise<void>;
  onDecideApproval: (
    id: string,
    decision: 'approved' | 'rejected',
    decidedBy: 'android',
    expectedDigest?: string
  ) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function AndroidCompanionView({
  state,
  metrics,
  wsConnected,
  onBack,
  onSend,
  onDecideApproval,
  onRefresh,
}: AndroidCompanionViewProps) {
  const [command, setCommand] = useState('');
  const [sending, setSending] = useState(false);
  const pending = state.approvals.filter((a) => a.status === 'pending');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!command.trim()) return;
    setSending(true);
    try {
      await onSend(command.trim(), { source: 'android' });
      setCommand('');
    } finally {
      setSending(false);
    }
  };

  const triggerRoutine = async (id: string) => {
    await apiFetch(`/api/automations/${encodeURIComponent(id)}/run`, { method: 'POST' });
    await onRefresh();
  };

  return (
    <div className="spatial-canvas min-h-screen px-4 py-5 text-slate-100">
      <div className="mx-auto max-w-md space-y-4">
        {/* Compact Spatial Header */}
        <header className="flex items-center justify-between border-b border-sky-200/10 pb-3.5">
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:bg-sky-500/10 hover:text-sky-200"
          >
            <ArrowLeft className="h-4 w-4" />
            Desktop
          </button>
          <span className="font-display text-base font-semibold text-slate-100">
            Jarvis Android
          </span>
          <span
            className={`flex items-center gap-1 text-xs font-medium ${
              wsConnected ? 'text-emerald-300' : 'text-amber-300'
            }`}
          >
            <Wifi className="h-3.5 w-3.5" />
            {wsConnected ? 'LAN Live' : 'Offline'}
          </span>
        </header>

        {/* PC Status Card */}
        <GlassSurface className="p-5">
          <SectionHeader
            title="Windows Workstation"
            meta={<span className="text-sky-300">{state.jarvisState}</span>}
          />
          <div className="mt-4 grid grid-cols-3 gap-3 text-center">
            <div>
              <div className="font-mono text-xl font-semibold tabular-nums text-slate-100">
                {metrics ? `${metrics.cpuUsagePct}%` : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">CPU</div>
            </div>
            <div>
              <div className="font-mono text-xl font-semibold tabular-nums text-slate-100">
                {metrics ? `${metrics.ramUsagePct}%` : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">RAM</div>
            </div>
            <div>
              <div className="font-mono text-xl font-semibold tabular-nums text-slate-100">
                {state.agents.length}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">Agents</div>
            </div>
          </div>
        </GlassSurface>

        {/* Pending Approvals */}
        <GlassSurface className="p-5 space-y-3">
          <SectionHeader
            title="Pending Approvals"
            meta={
              <span className={pending.length > 0 ? 'text-amber-300' : 'text-emerald-300'}>
                {pending.length}
              </span>
            }
          />
          {pending.length === 0 ? (
            <p className="text-xs text-slate-400">No pending requests.</p>
          ) : (
            pending.map((apr) => (
              <div key={apr.id} className="glass-surface-amber p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-1.5 text-xs font-semibold text-amber-200">
                  <span className="flex items-center gap-1.5 truncate">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{apr.title}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-amber-300">
                    {apr.riskLevel ?? `L${apr.level}`}
                  </span>
                </div>
                <div className="text-[10px] text-amber-100/80">
                  {apr.agentId ?? apr.source} · {apr.target}
                  {apr.expiresAt ? ` · exp ${new Date(apr.expiresAt).toLocaleTimeString()}` : ''}
                </div>
                {apr.impact && (
                  <p className="text-[11px] text-amber-200/90">Impact: {apr.impact}</p>
                )}
                <p className="text-[11px] text-slate-200 whitespace-pre-wrap">{apr.preview}</p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void onDecideApproval(apr.id, 'approved', 'android', apr.digest)}
                    className="flex items-center justify-center gap-1 rounded-xl bg-emerald-500 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDecideApproval(apr.id, 'rejected', 'android', apr.digest)}
                    className="flex items-center justify-center gap-1 rounded-xl border border-sky-200/15 bg-slate-950/75 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-rose-400/50"
                  >
                    <X className="h-3.5 w-3.5" />
                    Reject
                  </button>
                </div>
              </div>
            ))
          )}
        </GlassSurface>

        {/* Routine Shortcuts */}
        <GlassSurface className="p-5 space-y-3">
          <SectionHeader title="Quick Routines" />
          <div className="grid grid-cols-2 gap-2.5">
            {state.automations.slice(0, 4).map((wf) => (
              <button
                key={wf.id}
                type="button"
                disabled={state.emergencyStop}
                onClick={() => void triggerRoutine(wf.id)}
                className="flex items-center justify-between gap-2 rounded-xl border border-sky-200/12 bg-sky-500/8 px-3 py-2.5 text-xs font-medium text-slate-100 transition-colors hover:border-sky-300/40 disabled:opacity-40"
              >
                <span className="truncate">{wf.name}</span>
                <Play className="h-3 w-3 shrink-0 text-sky-300" />
              </button>
            ))}
          </div>
        </GlassSurface>

        {/* Remote Command Stream */}
        <GlassSurface className="p-5 space-y-3">
          <SectionHeader title="Conversation" />
          <div className="max-h-52 space-y-2 overflow-y-auto">
            {state.messages.slice(-5).map((m) => (
              <div
                key={m.id}
                className={`rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                  m.role === 'user'
                    ? 'ml-6 border border-sky-400/25 bg-sky-500/15 text-sky-50'
                    : 'mr-4 border border-sky-200/10 bg-[#081224]/80 text-slate-200'
                }`}
              >
                {m.text}
              </div>
            ))}
          </div>
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCommand('Estado do PC e tarefas prioritárias')}
              aria-label="Quick voice command preset"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-200/15 bg-sky-500/10 text-sky-200"
            >
              <Mic className="h-4 w-4" />
            </button>
            <input
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="Comando remoto para Windows…"
              aria-label="Remote Android command"
              className="min-w-0 flex-1 rounded-xl border border-sky-200/15 bg-[#040a16] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
            />
            <button
              type="submit"
              disabled={sending || !command.trim()}
              aria-label="Send remote command"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-400 text-slate-950 transition-colors hover:bg-sky-300 disabled:bg-slate-800 disabled:text-slate-500"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </GlassSurface>
      </div>
    </div>
  );
}
