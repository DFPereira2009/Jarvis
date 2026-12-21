import React, { useEffect, useState } from 'react';
import {
  CheckSquare,
  Pause,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  Smartphone,
  Square,
  Trash2,
  Volume2,
} from 'lucide-react';
import type { OpenJarvisState, SystemMetrics } from '../shared/types';
import { formatDuration } from '../shared/core';
import { apiFetch } from '../utils/apiClient';

interface DashboardViewProps {
  state: OpenJarvisState;
  metrics: SystemMetrics | null;
  onRefresh: () => Promise<void>;
  onNavigate: (tab: 'agents' | 'devices' | 'ai' | 'automation') => void;
  onDecideApproval: (
    id: string,
    decision: 'approved' | 'rejected',
    decidedBy?: 'desktop' | 'android',
    expectedDigest?: string
  ) => Promise<void>;
  onCancelApproval?: (id: string) => Promise<void>;
}

export function DashboardView({
  state,
  metrics,
  onRefresh,
  onNavigate,
  onDecideApproval,
  onCancelApproval,
}: DashboardViewProps) {
  const [clock, setClock] = useState(new Date());
  const [newTask, setNewTask] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<'high' | 'medium' | 'low'>('medium');
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteBody, setNewNoteBody] = useState('');
  const [weatherHint, setWeatherHint] = useState<string>('Browser location not requested yet');

  useEffect(() => {
    const t = window.setInterval(() => setClock(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const addTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTask.trim()) return;
    await apiFetch('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: newTask.trim(), priority: newTaskPriority }),
    });
    setNewTask('');
    await onRefresh();
  };

  const toggleTask = async (id: string, completed: boolean) => {
    await apiFetch(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ completed: !completed }),
    });
    await onRefresh();
  };

  const deleteTask = async (id: string) => {
    await apiFetch(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await onRefresh();
  };

  const addNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNoteTitle.trim() || !newNoteBody.trim()) return;
    await apiFetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: newNoteTitle.trim(), content: newNoteBody.trim() }),
    });
    setNewNoteTitle('');
    setNewNoteBody('');
    await onRefresh();
  };

  const deleteNote = async (id: string) => {
    await apiFetch(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await onRefresh();
  };

  const updateMedia = async (patch: Record<string, unknown>) => {
    await apiFetch('/api/media', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    await onRefresh();
  };

  const requestWeatherLocation = () => {
    if (!navigator.geolocation) {
      setWeatherHint('Geolocation unavailable in this browser.');
      return;
    }
    setWeatherHint('Checking browser coordinates…');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const lat = pos.coords.latitude.toFixed(2);
          const lon = pos.coords.longitude.toFixed(2);
          const resp = await fetch(
            `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true`
          );
          if (!resp.ok) throw new Error('Weather endpoint unavailable');
          const data = (await resp.json()) as {
            current_weather?: { temperature?: number; windspeed?: number };
          };
          const temp = data.current_weather?.temperature;
          const wind = data.current_weather?.windspeed;
          setWeatherHint(
            typeof temp === 'number'
              ? `${temp}°C · Wind ${wind ?? 0} km/h (${lat}, ${lon})`
              : `Coords ${lat}, ${lon}`
          );
        } catch {
          setWeatherHint('Could not reach live weather feed.');
        }
      },
      () => setWeatherHint('Location permission declined.')
    );
  };

  const connectedDevices = state.devices.filter((d) => d.status === 'connected');
  const pendingApprovals = state.approvals.filter((a) => a.status === 'pending');
  const loadedModels = state.models.filter((m) => m.provider === 'ollama' && m.loaded);
  const vramUsed = metrics?.targetHardware.vramAllocatedGb ?? 0;
  const vramTotal = metrics?.targetHardware.vramTotalGb ?? state.routingConfig.hardwareProfile.vramGb ?? 0;
  const gpuLabel = metrics?.targetHardware.gpu || state.routingConfig.hardwareProfile.gpu || 'AI Compute / VRAM';
  const vramPct = vramTotal > 0 ? Math.min(100, (vramUsed / vramTotal) * 100) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            <span>{clock.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-slate-200">
              {clock.toLocaleTimeString()}
            </span>
          </p>
        </div>
        <button
          type="button"
          onClick={requestWeatherLocation}
          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/50 whitespace-nowrap"
        >
          Weather: {weatherHint}
        </button>
      </div>

      {/* Real Telemetry & Detected Hardware Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="glass-surface p-5">
          <div className="text-xs text-slate-400">Host CPU</div>
          <div className="mt-2 font-mono text-3xl font-semibold text-slate-100 tabular-nums">
            {metrics ? `${metrics.cpuUsagePct}%` : '—'}
          </div>
          <div className="glass-bar-track mt-3">
            <div
              className="glass-bar-fill"
              style={{ width: `${Math.min(100, metrics?.cpuUsagePct ?? 0)}%` }}
            />
          </div>
          <div className="mt-2.5 truncate text-xs text-slate-400">
            {metrics ? `${metrics.cpuCores} cores · up ${formatDuration(metrics.uptimeSec)}` : 'Reading OS telemetry…'}
          </div>
        </div>

        <div className="glass-surface p-5">
          <div className="text-xs text-slate-400">Host RAM</div>
          <div className="mt-2 font-mono text-3xl font-semibold text-slate-100 tabular-nums">
            {metrics ? `${metrics.ramUsedGb} GB` : '—'}
          </div>
          <div className="glass-bar-track mt-3">
            <div
              className="glass-bar-fill"
              style={{
                width: `${Math.min(100, metrics?.ramUsagePct ?? 0)}%`,
                background: 'linear-gradient(90deg, #2563eb 0%, #60a5fa 100%)',
              }}
            />
          </div>
          <div className="mt-2.5 text-xs text-slate-400 tabular-nums">
            {metrics ? `${metrics.ramUsagePct}% of ${metrics.ramTotalGb} GB available` : 'Reading host memory…'}
          </div>
        </div>

        <div className="glass-surface p-5">
          <div className="truncate text-xs text-slate-400" title={gpuLabel}>
            {gpuLabel}
          </div>
          <div className="mt-2 font-mono text-3xl font-semibold text-slate-100 tabular-nums">
            {vramTotal > 0 ? `${vramUsed} GB` : 'CPU'}
          </div>
          <div className="glass-bar-track mt-3">
            <div
              className="glass-bar-fill"
              style={{
                width: `${vramPct}%`,
                background: 'linear-gradient(90deg, #059669 0%, #34d399 100%)',
              }}
            />
          </div>
          <div className="mt-2.5 text-xs text-slate-400 tabular-nums">
            {vramTotal > 0
              ? `Allocated ${vramUsed} / ${vramTotal} GB · ${loadedModels.length} active model(s)`
              : `System RAM / CPU mode · ${loadedModels.length} active model(s)`}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('devices')}
          className="glass-surface p-5 text-left transition-colors hover:border-sky-300/35"
        >
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Android Companion</span>
            <Smartphone className="h-4 w-4 text-sky-300" />
          </div>
          <div className="mt-2 font-mono text-3xl font-semibold text-slate-100 tabular-nums">
            {connectedDevices.length}
          </div>
          <div className="mt-2.5 text-xs text-slate-400">
            {connectedDevices.length > 0
              ? `${connectedDevices[0].name} · ${connectedDevices[0].batteryPct}% battery`
              : 'No phone paired yet — open Device Center'}
          </div>
        </button>
      </div>

      {/* Main Split: Tasks & Pending Approvals / Notes & Media */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.3fr_1fr]">
        <div className="space-y-6">
          {/* Tasks */}
          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Tasks & Reminders
              </h2>
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {state.tasks.filter((t) => !t.completed).length} open
              </span>
            </div>

            <form onSubmit={addTask} className="mt-4 flex flex-wrap gap-2">
              <input
                type="text"
                value={newTask}
                onChange={(e) => setNewTask(e.target.value)}
                placeholder="Nova tarefa sincronizada com Android…"
                aria-label="New task title"
                className="min-w-[200px] flex-1 rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
              />
              <select
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(e.target.value as 'high' | 'medium' | 'low')}
                aria-label="Task priority"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-200"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
              <button
                type="submit"
                className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Task
              </button>
            </form>

            <ul className="mt-4 divide-y divide-slate-800/70">
              {state.tasks.length === 0 && (
                <li className="py-6 text-center text-sm text-slate-500">
                  No tasks yet. Add one above to sync with your workspace.
                </li>
              )}
              {state.tasks.map((task) => (
                <li key={task.id} className="flex items-center justify-between gap-3 py-3">
                  <button
                    type="button"
                    onClick={() => void toggleTask(task.id, task.completed)}
                    className="flex flex-1 items-start gap-3 text-left"
                  >
                    {task.completed ? (
                      <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                    ) : (
                      <Square className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                    )}
                    <div>
                      <div
                        className={`text-sm ${
                          task.completed ? 'text-slate-500 line-through' : 'text-slate-100'
                        }`}
                      >
                        {task.title}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-400">
                        <span>{task.category}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className={task.priority === 'high' ? 'text-amber-300' : ''}>
                          {task.priority}
                        </span>
                        {task.dueAt && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span className="tabular-nums">{task.dueAt}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteTask(task.id)}
                    aria-label={`Delete task ${task.title}`}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          </section>

          {/* Pending Approvals */}
          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Pending Authorizations
              </h2>
              <span className="font-mono text-xs text-amber-300 tabular-nums">
                {pendingApprovals.length} pending
              </span>
            </div>
            {pendingApprovals.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">
                All actions are resolved. Level 2 and Level 3 operations will appear here for confirmation.
              </p>
            ) : (
              <div className="mt-4 space-y-3">
                {pendingApprovals.map((apr) => (
                  <div
                    key={apr.id}
                    className="rounded-lg border border-amber-500/35 bg-amber-950/15 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium text-amber-100">{apr.title}</span>
                      <span className="font-mono text-xs text-amber-300">
                        {apr.riskLevel ?? `Level ${apr.level}`} · {apr.agentId ?? apr.source}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                      <span>Target: {apr.target}</span>
                      {apr.expiresAt && (
                        <span>Expires: {new Date(apr.expiresAt).toLocaleTimeString()}</span>
                      )}
                    </div>
                    {apr.impact && (
                      <p className="mt-1 text-[11px] text-amber-200/90">Impact: {apr.impact}</p>
                    )}
                    <p className="mt-1 text-[11px] text-slate-400">
                      Why: {apr.riskLevel ?? `Level ${apr.level}`} action requires explicit approval bound to this payload.
                    </p>
                    <p className="mt-1.5 text-xs text-slate-300 whitespace-pre-wrap">
                      {apr.preview}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void onDecideApproval(apr.id, 'approved', 'desktop', apr.digest)
                        }
                        className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void onDecideApproval(apr.id, 'rejected', 'desktop', apr.digest)
                        }
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-rose-500/50"
                      >
                        Reject
                      </button>
                      {onCancelApproval && (
                        <button
                          type="button"
                          onClick={() => void onCancelApproval(apr.id)}
                          className="rounded-lg border border-slate-700/80 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right Column: Multimedia & Quick Notes */}
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Multimedia & Mixer
              </h2>
              <span className="font-mono text-xs text-slate-400">{state.media.source}</span>
            </div>
            <div className="mt-4 flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-100">{state.media.title}</div>
                <div className="text-xs text-slate-400">{state.media.artist}</div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void updateMedia({ source: state.media.source === 'Spotify' ? 'YouTube' : 'Spotify' })}
                  className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:border-cyan-500/40"
                >
                  Switch
                </button>
                <button
                  type="button"
                  onClick={() => void updateMedia({ playing: false })}
                  aria-label="Previous track"
                  className="rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-300 hover:text-cyan-300"
                >
                  <SkipBack className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void updateMedia({ playing: !state.media.playing })}
                  aria-label={state.media.playing ? 'Pause media' : 'Play media'}
                  className="rounded-lg bg-cyan-500 p-2 text-slate-950 hover:bg-cyan-400"
                >
                  {state.media.playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => void updateMedia({ playing: true })}
                  aria-label="Next track"
                  className="rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-300 hover:text-cyan-300"
                >
                  <SkipForward className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-4 space-y-2.5 border-t border-slate-800/70 pt-3">
              {Object.entries(state.media.appVolumes).map(([appName, vol]) => (
                <label key={appName} className="flex items-center gap-3 text-xs text-slate-300">
                  <Volume2 className="h-3.5 w-3.5 text-slate-500" />
                  <span className="w-16">{appName}</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={vol}
                    onChange={(e) =>
                      void updateMedia({
                        appVolumes: { [appName]: Number(e.target.value) },
                      })
                    }
                    className="h-1.5 flex-1 accent-cyan-400"
                  />
                  <span className="w-9 text-right font-mono tabular-nums text-slate-400">
                    {vol}%
                  </span>
                </label>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <h2 className="font-display text-base font-semibold text-slate-100">Quick Capture Notes</h2>
            <form onSubmit={addNote} className="mt-3 space-y-2">
              <input
                type="text"
                value={newNoteTitle}
                onChange={(e) => setNewNoteTitle(e.target.value)}
                placeholder="Note title"
                aria-label="Note title"
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
              />
              <textarea
                rows={2}
                value={newNoteBody}
                onChange={(e) => setNewNoteBody(e.target.value)}
                placeholder="Capture a thought or command snippet…"
                aria-label="Note content"
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
              />
              <button
                type="submit"
                className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25"
              >
                Save Note
              </button>
            </form>
            <div className="mt-4 divide-y divide-slate-800/70">
              {state.notes.map((n) => (
                <div key={n.id} className="py-3">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-medium text-slate-100">{n.title}</h3>
                    <button
                      type="button"
                      onClick={() => void deleteNote(n.id)}
                      aria-label={`Delete note ${n.title}`}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400 whitespace-pre-wrap">
                    {n.content}
                  </p>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
