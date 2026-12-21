import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Gauge,
  HardDrive,
  Leaf,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wifi,
  Zap,
} from 'lucide-react';
import { formatBytes } from '../shared/core';
import type {
  OpenJarvisState,
  OptimizerActionId,
  OptimizerReport,
  PerformanceProfile,
  SystemMetrics,
} from '../shared/types';
import {
  CircularGauge,
  GlassSurface,
  ProgressRail,
  SectionHeader,
} from './ui/GlassPrimitives';
import { apiFetch } from '../utils/apiClient';

interface OptimizerViewProps {
  state: OpenJarvisState;
  metrics: SystemMetrics | null;
  onRefresh: () => Promise<void>;
}

const PROFILES: Array<{
  id: PerformanceProfile;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
}> = [
  {
    id: 'balanced',
    label: 'Balanced',
    subtitle: 'Primary local LLM ready + scheduled routines active.',
    icon: Gauge,
    accent: 'text-sky-300',
  },
  {
    id: 'focus',
    label: 'Focus',
    subtitle: 'Keeps coding/assistant model warm and prioritizes deep work.',
    icon: ShieldCheck,
    accent: 'text-indigo-300',
  },
  {
    id: 'gaming',
    label: 'Gaming',
    subtitle: 'Unloads local VRAM models and pauses background routines.',
    icon: Zap,
    accent: 'text-amber-300',
  },
  {
    id: 'eco',
    label: 'Eco',
    subtitle: 'Unloads secondary models to reduce heat and background draw.',
    icon: Leaf,
    accent: 'text-emerald-300',
  },
];

function categoryIcon(category: string) {
  switch (category) {
    case 'vram':
      return Cpu;
    case 'storage':
      return Trash2;
    case 'network':
      return Wifi;
    case 'routines':
      return Play;
    default:
      return Sparkles;
  }
}

export function OptimizerView({ state, metrics, onRefresh }: OptimizerViewProps) {
  const [report, setReport] = useState<OptimizerReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(
    null
  );

  const loadReport = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/system/optimizer');
      if (!resp.ok) throw new Error('Unable to scan system metrics.');
      const data = (await resp.json()) as OptimizerReport;
      setReport(data);
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Failed to run optimizer scan.',
        tone: 'rose',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReport();
  }, [loadReport, state.models, state.automations, state.performanceProfile]);

  const handleProfileChange = async (profile: PerformanceProfile) => {
    if (busyKey) return;
    setBusyKey(`profile:${profile}`);
    setFeedback(null);
    try {
      const resp = await apiFetch('/api/system/optimizer/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile }),
      });
      const data = (await resp.json()) as {
        summary?: string;
        error?: string;
        report?: OptimizerReport;
      };
      if (!resp.ok) throw new Error(data.error || 'Could not change performance profile.');
      if (data.report) setReport(data.report);
      setFeedback({ text: data.summary || `Switched to ${profile}.`, tone: 'ok' });
      await onRefresh();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Failed to switch profile.',
        tone: 'rose',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRunAction = async (actionId: OptimizerActionId) => {
    if (busyKey) return;
    setBusyKey(`action:${actionId}`);
    setFeedback(null);
    try {
      const resp = await apiFetch('/api/system/optimizer/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actions: [actionId] }),
      });
      const data = (await resp.json()) as {
        results?: Array<{ status: string; summary: string }>;
        error?: string;
        report?: OptimizerReport;
      };
      if (!resp.ok) throw new Error(data.error || 'Optimization action failed.');
      if (data.report) setReport(data.report);
      const first = data.results?.[0];
      setFeedback({
        text: first?.summary || 'Optimization completed.',
        tone: first?.status === 'queued-approval' ? 'amber' : 'ok',
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Failed to run optimization.',
        tone: 'rose',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleQuickOptimize = async () => {
    if (busyKey || !report) return;
    const safeActions = report.recommendations
      .filter((r) => r.level <= 1 && r.available)
      .map((r) => r.id);
    if (safeActions.length === 0) {
      setFeedback({ text: 'All safe optimizations are already applied.', tone: 'ok' });
      return;
    }
    setBusyKey('quick');
    setFeedback(null);
    try {
      const resp = await apiFetch('/api/system/optimizer/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actions: safeActions }),
      });
      const data = (await resp.json()) as {
        results?: Array<{ summary: string }>;
        error?: string;
        report?: OptimizerReport;
      };
      if (!resp.ok) throw new Error(data.error || 'Quick optimize failed.');
      if (data.report) setReport(data.report);
      const summary = data.results?.map((r) => r.summary).join(' · ') || 'System optimized.';
      setFeedback({ text: summary, tone: 'ok' });
      await onRefresh();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Quick optimize failed.',
        tone: 'rose',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnloadModel = async (modelId: string) => {
    setBusyKey(`model:${modelId}`);
    setFeedback(null);
    try {
      const resp = await apiFetch('/api/models/ollama/unload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || data.ok === false) {
        setFeedback({
          text: data.error || `Could not unload ${modelId} from Ollama.`,
          tone: 'rose',
        });
      } else {
        setFeedback({ text: `Sent keep_alive: 0 to unload ${modelId} from Ollama.`, tone: 'ok' });
      }
      await onRefresh();
      await loadReport();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Failed to unload model.',
        tone: 'rose',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRollback = async () => {
    if (busyKey) return;
    setBusyKey('rollback');
    setFeedback(null);
    try {
      const resp = await apiFetch('/api/system/optimizer/rollback', { method: 'POST' });
      const data = (await resp.json()) as { summary?: string; error?: string; report?: OptimizerReport };
      if (!resp.ok) throw new Error(data.error || 'Could not restore previous settings.');
      if (data.report) setReport(data.report);
      setFeedback({ text: data.summary || 'Restored previous settings.', tone: 'ok' });
      await onRefresh();
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Rollback failed.',
        tone: 'rose',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const score = report?.score ?? 0;
  const scoreColor =
    report?.status === 'optimal'
      ? '#34d399'
      : report?.status === 'attention'
        ? '#f59e0b'
        : '#38bdf8';
  const statusLabel =
    report?.status === 'optimal'
      ? 'Optimal'
      : report?.status === 'attention'
        ? 'Needs tuning'
        : 'Healthy';

  const cpuPct = metrics?.cpuUsagePct ?? 0;
  const ramPct = metrics?.ramUsagePct ?? 0;
  const vramPct = report?.vram.usagePct ?? 0;
  const diskPct = report?.disk.usagePct ?? 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-[-0.02em] text-slate-100">
            PC Optimization
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Governed by <span className="font-medium text-sky-300">F.R.I.D.A.Y.</span> · Real resource tuning, VRAM management, and safe L0–L2 maintenance
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {report?.lastOptimizationSnapshot && (
            <button
              type="button"
              onClick={() => void handleRollback()}
              disabled={busyKey !== null || state.emergencyStop}
              className="flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-950/30 px-3.5 py-2 text-xs font-medium text-amber-200 transition-colors hover:border-amber-300/60 disabled:opacity-50"
            >
              {busyKey === 'rollback' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" />
              )}
              <span>Restore Previous</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadReport()}
            disabled={busyKey !== null}
            className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-900/50 px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-sky-300/40 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Rescan</span>
          </button>

          <button
            type="button"
            onClick={() => void handleQuickOptimize()}
            disabled={busyKey !== null || state.emergencyStop}
            className="flex items-center gap-1.5 rounded-xl bg-sky-400 px-4 py-2 text-xs font-semibold text-slate-950 transition-all hover:bg-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyKey === 'quick' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span>Quick Optimize</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 text-xs ${
            feedback.tone === 'rose'
              ? 'border-rose-400/35 bg-rose-950/35 text-rose-200'
              : feedback.tone === 'amber'
                ? 'border-amber-400/35 bg-amber-950/35 text-amber-200'
                : 'border-emerald-400/30 bg-emerald-950/25 text-emerald-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] opacity-80 hover:opacity-100 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Hero Health & Live Gauges */}
      <GlassSurface className="p-5 md:p-6">
        <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-[minmax(0,320px)_1fr]">
          <div className="flex items-center gap-5 lg:border-r lg:border-sky-200/10 lg:pr-6">
            <div className="shrink-0">
              <CircularGauge
                value={score}
                label={statusLabel}
                sublabel={report ? report.profile : 'scanning'}
                size={104}
                strokeWidth={7}
                color={scoreColor}
              />
            </div>
            <div className="space-y-1.5 min-w-0">
              <div className="text-[11px] font-medium text-slate-400">System Score</div>
              <div className="font-display text-base font-semibold text-slate-100 leading-snug">
                {report?.platform || 'Local Host'}
              </div>
              <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                Load {report ? report.loadAvg.join(' / ') : '—'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <CircularGauge
              value={cpuPct}
              label="CPU"
              sublabel={metrics ? `${metrics.cpuCores} cores` : '—'}
              size={78}
              strokeWidth={6}
              color={cpuPct > 80 ? '#f59e0b' : '#38bdf8'}
            />
            <CircularGauge
              value={ramPct}
              label="RAM"
              sublabel={metrics ? `${metrics.ramUsedGb}/${metrics.ramTotalGb} GB` : '—'}
              size={78}
              strokeWidth={6}
              color={ramPct > 82 ? '#f59e0b' : '#34d399'}
            />
            <CircularGauge
              value={vramPct}
              label="VRAM"
              sublabel={
                report ? `${report.vram.allocatedGb}/${report.vram.totalGb} GB` : '—'
              }
              size={78}
              strokeWidth={6}
              color={vramPct > 85 ? '#f43f5e' : '#60a5fa'}
            />
            <CircularGauge
              value={diskPct}
              label="Disk"
              sublabel={
                report?.disk.available
                  ? `${report.disk.freeGb} GB free`
                  : 'N/A'
              }
              size={78}
              strokeWidth={6}
              color={diskPct > 85 ? '#f59e0b' : '#22d3ee'}
            />
          </div>
        </div>
      </GlassSurface>

      {/* Performance Profiles */}
      <div className="space-y-2.5">
        <SectionHeader title="Performance Profile" meta="Persistent mode" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {PROFILES.map((profile) => {
            const Icon = profile.icon;
            const active = (report?.profile ?? state.performanceProfile ?? 'balanced') === profile.id;
            const pending = busyKey === `profile:${profile.id}`;
            return (
              <button
                key={profile.id}
                type="button"
                onClick={() => void handleProfileChange(profile.id)}
                disabled={busyKey !== null || state.emergencyStop}
                className={`group rounded-[20px] border p-4 text-left transition-all disabled:opacity-50 ${
                  active
                    ? 'border-sky-300/45 bg-sky-400/12 shadow-[inset_0_1px_0_rgba(186,230,253,0.2),0_0_24px_rgba(56,189,248,0.12)]'
                    : 'border-sky-200/10 bg-slate-900/35 hover:border-sky-300/28 hover:bg-slate-900/55'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon className={`h-4 w-4 ${profile.accent}`} />
                    <span className="text-sm font-semibold text-slate-100">{profile.label}</span>
                  </div>
                  {pending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
                  ) : active ? (
                    <CheckCircle2 className="h-4 w-4 text-sky-300" />
                  ) : null}
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-slate-400">{profile.subtitle}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Recommendations */}
      <GlassSurface className="p-5">
        <SectionHeader
          title="Recommended Actions"
          meta={
            report
              ? `${report.recommendations.filter((r) => r.available && r.level <= 1).length} safe ready`
              : 'Scanning…'
          }
        />
        <div className="mt-4 divide-y divide-sky-200/8">
          {(report?.recommendations ?? []).map((rec) => {
            const Icon = categoryIcon(rec.category);
            const isBusy = busyKey === `action:${rec.id}`;
            return (
              <div
                key={rec.id}
                className="flex flex-col gap-3 py-3.5 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-sky-200/12 bg-sky-500/8">
                    <Icon className="h-4 w-4 text-sky-300" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-slate-100">{rec.title}</span>
                      <span
                        className={`font-mono text-[10px] font-semibold ${
                          rec.level >= 2 ? 'text-amber-300' : 'text-emerald-300'
                        }`}
                      >
                        L{rec.level}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-400">{rec.description}</p>
                    {rec.platformNote && (
                      <p className="mt-0.5 text-[11px] text-slate-500">{rec.platformNote}</p>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 sm:shrink-0 sm:justify-end">
                  <span className="font-mono text-[11px] text-sky-200/90 tabular-nums whitespace-nowrap">
                    {rec.impactLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRunAction(rec.id)}
                    disabled={!rec.available || busyKey !== null || state.emergencyStop}
                    className={`rounded-xl px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-45 ${
                      rec.needsApproval
                        ? 'border border-amber-400/35 bg-amber-950/35 text-amber-200 hover:border-amber-300/60'
                        : 'border border-sky-300/25 bg-sky-400/12 text-sky-100 hover:bg-sky-400/22'
                    }`}
                  >
                    {isBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : rec.needsApproval ? (
                      'Queue L2'
                    ) : rec.available ? (
                      'Apply'
                    ) : (
                      'Done'
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </GlassSurface>

      {/* Lower Band: Processes + Storage/VRAM/Log */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Processes */}
        <GlassSurface className="p-5">
          <SectionHeader
            title="Top Processes"
            meta={report ? `RSS ${report.runtime.rssMb} MB` : 'Live'}
          />
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-200/10 text-[11px] text-slate-400">
                  <th className="py-2 font-medium">Process</th>
                  <th className="py-2 font-medium text-right">PID</th>
                  <th className="py-2 font-medium text-right">CPU</th>
                  <th className="py-2 font-medium text-right">Memory</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sky-200/6">
                {(report?.processes ?? []).map((proc) => (
                  <tr key={proc.pid} className="hover:bg-sky-400/5 transition-colors">
                    <td className="py-2.5 pr-2 font-medium text-slate-100">
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <span className="truncate">{proc.name}</span>
                        {proc.isCurrent && (
                          <span className="font-mono text-[10px] text-sky-300 shrink-0">
                            (self)
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="py-2.5 text-right font-mono text-[11px] text-slate-400 tabular-nums">
                      {proc.pid}
                    </td>
                    <td className="py-2.5 text-right font-mono text-[11px] text-slate-300 tabular-nums">
                      {proc.cpuPct.toFixed(1)}%
                    </td>
                    <td className="py-2.5 text-right font-mono text-[11px] text-sky-200 tabular-nums">
                      {proc.memoryMb} MB
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassSurface>

        {/* Storage, VRAM & Log */}
        <GlassSurface className="p-5 space-y-5">
          <div className="space-y-2.5">
            <SectionHeader
              title="Storage & VRAM"
              meta={
                report?.disk.available
                  ? `${report.disk.usedGb}/${report.disk.totalGb} GB`
                  : 'Local disk'
              }
            />
            {report?.disk.available && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span className="flex items-center gap-1.5">
                    <HardDrive className="h-3.5 w-3.5 text-sky-300" />
                    Workspace Drive
                  </span>
                  <span className="font-mono tabular-nums text-slate-200">
                    {report.disk.freeGb} GB free
                  </span>
                </div>
                <ProgressRail value={report.disk.usagePct} tone={report.disk.usagePct > 85 ? 'amber' : 'cyan'} />
              </div>
            )}

            <div className="grid grid-cols-3 gap-2 pt-1 text-center">
              <div className="rounded-xl border border-sky-200/8 bg-slate-950/35 px-2.5 py-2">
                <div className="font-mono text-xs font-semibold text-slate-100 tabular-nums">
                  {report?.storage.backupCount ?? 0}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">
                  Backups ({formatBytes(report?.storage.backupBytes ?? 0)})
                </div>
              </div>
              <div className="rounded-xl border border-sky-200/8 bg-slate-950/35 px-2.5 py-2">
                <div className="font-mono text-xs font-semibold text-slate-100 tabular-nums">
                  {report?.storage.staleTmpCount ?? 0}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">Stale .tmp</div>
              </div>
              <div className="rounded-xl border border-sky-200/8 bg-slate-950/35 px-2.5 py-2">
                <div className="font-mono text-xs font-semibold text-slate-100 tabular-nums">
                  {report?.storage.osTmpEntries ?? 0}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">OS tmp items</div>
              </div>
            </div>
          </div>

          <div className="space-y-2 border-t border-sky-200/8 pt-4">
            <SectionHeader
              title="Running Ollama Models (/api/ps)"
              meta={
                report?.ollamaReachable
                  ? report.vram.measured
                    ? `${report.vram.freeGb ?? '?'} / ${report.vram.totalGb} GB free`
                    : `${report.runningOllamaModels?.length ?? 0} resident`
                  : 'Offline'
              }
            />
            {report?.ollamaStatusMessage && (
              <p className="text-[11px] text-slate-400">{report.ollamaStatusMessage}</p>
            )}
            {(report?.vram.loadedModels.length ?? 0) === 0 ? (
              <p className="text-xs text-slate-400">
                {report?.ollamaReachable
                  ? 'No models currently resident in Ollama memory.'
                  : 'Start Ollama to inspect live loaded models and unload VRAM.'}
              </p>
            ) : (
              <div className="space-y-1.5">
                {report?.vram.loadedModels.map((model) => (
                  <div
                    key={model.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-sky-200/8 bg-slate-950/30 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-medium text-slate-100 truncate">{model.name}</span>
                      {model.isActive && (
                        <span className="font-mono text-[10px] text-emerald-300 shrink-0">
                          primary
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {model.vramGb} GB{model.verified ? '' : ' est.'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleUnloadModel(model.id)}
                        disabled={busyKey !== null}
                        className="rounded-lg border border-sky-200/15 px-2 py-1 text-[10px] text-slate-200 hover:border-sky-300/40 hover:text-white"
                      >
                        Unload
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {report?.hardware && (
              <p className="text-[10px] text-slate-500">
                GPU: {report.hardware.gpuModel} · VRAM{' '}
                {report.hardware.vramMeasured
                  ? `${report.hardware.vramUsedGb ?? '?'} used / ${report.hardware.vramFreeGb ?? '?'} free / ${report.hardware.vramTotalGb} GB`
                  : `${report.hardware.vramTotalGb > 0 ? `${report.hardware.vramTotalGb} GB total (free VRAM unverified)` : 'not detected — CPU/RAM mode'}`}
              </p>
            )}
          </div>

          {(report?.appliedOptimizations?.length ?? 0) > 0 && (
            <div className="space-y-2 border-t border-sky-200/8 pt-4">
              <SectionHeader title="Applied Optimizations (Before / After)" meta="Real changes" />
              <div className="space-y-2">
                {report?.appliedOptimizations?.slice(0, 3).map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-sky-200/10 bg-slate-950/30 px-3 py-2 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2 text-slate-200">
                      <span className="font-medium truncate">{item.label}</span>
                      <span className="font-mono text-[10px] text-slate-500 shrink-0">
                        {new Date(item.appliedAt).toLocaleTimeString('pt-PT')}
                      </span>
                    </div>
                    <div className="mt-1 grid grid-cols-2 gap-2 font-mono text-[10px] text-slate-400">
                      <div className="truncate">
                        Before: {Object.entries(item.before).map(([k, v]) => `${k}=${String(v)}`).join(', ')}
                      </div>
                      <div className="truncate text-sky-300">
                        After: {Object.entries(item.after).map(([k, v]) => `${k}=${String(v)}`).join(', ')}
                      </div>
                    </div>
                    {item.note && <div className="mt-1 text-[10px] text-amber-200/90">{item.note}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2 border-t border-sky-200/8 pt-4">
            <SectionHeader title="Recent Optimization Log" meta="F.R.I.D.A.Y." />
            {(report?.recentActions.length ?? 0) === 0 ? (
              <p className="text-xs text-slate-400">No optimization runs recorded yet.</p>
            ) : (
              <div className="space-y-1.5">
                {report?.recentActions.slice(0, 4).map((entry) => (
                  <div key={entry.id} className="text-[11px] text-slate-300 leading-snug">
                    <span className="font-mono text-[10px] text-slate-500 mr-2 tabular-nums">
                      {new Date(entry.timestamp).toLocaleTimeString('pt-PT')}
                    </span>
                    {entry.detail}
                  </div>
                ))}
              </div>
            )}
          </div>
        </GlassSurface>
      </div>
    </div>
  );
}
