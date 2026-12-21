import React from 'react';
import {
  AlertCircle,
  Mic,
  RefreshCw,
  Sliders,
  Speaker,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useDesktopAudio } from '../hooks/useDesktopAudio';

function formatBackendLabel(backend: string): string {
  switch (backend) {
    case 'windows-core-audio':
      return 'Windows Core Audio';
    case 'linux-pulse':
      return 'PulseAudio / PipeWire';
    case 'browser-unavailable':
      return 'Desktop Required';
    default:
      return 'Unavailable';
  }
}

export function SystemAudioMixer() {
  const {
    snapshot,
    loading,
    error,
    refresh,
    setMasterVolume,
    setMasterMute,
    setDefaultDevice,
    setSessionVolume,
    setSessionMute,
  } = useDesktopAudio();

  const defaultPlayback =
    snapshot.playbackDevices.find((d) => d.isDefault) || snapshot.playbackDevices[0] || null;
  const defaultRecording =
    snapshot.recordingDevices.find((d) => d.isDefault) || snapshot.recordingDevices[0] || null;

  return (
    <section
      aria-label="System Audio Mixer"
      className="rounded-xl border border-slate-300/70 bg-white/85 p-5 dark:border-slate-800/80 dark:bg-[#0B111C]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4 text-sky-600 dark:text-cyan-400" />
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            System Audio Mixer
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
            {formatBackendLabel(snapshot.backend)}
          </span>
          <button
            type="button"
            onClick={() => void refresh()}
            aria-label="Refresh audio devices"
            className="rounded-lg border border-slate-300 bg-slate-100 p-1.5 text-slate-600 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!snapshot.supported ? (
        <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50/80 p-3.5 text-xs text-slate-600 dark:border-slate-800/80 dark:bg-slate-950/60 dark:text-slate-400">
          <p className="font-medium text-slate-800 dark:text-slate-200">
            Native OS audio hardware unavailable in this session
          </p>
          <p className="mt-1 leading-relaxed">
            {snapshot.reason ||
              'Connect from the Jarvis Desktop application on Windows to view and control real audio devices and application streams.'}
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {/* System-wide Output & Master Volume */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/75 p-3.5 dark:border-slate-800/80 dark:bg-[#06090F]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200">
                <Speaker className="h-3.5 w-3.5 text-sky-600 dark:text-cyan-400" />
                <span>System Output (Master)</span>
              </div>
              {snapshot.capabilities.masterMute && snapshot.master?.muted !== null && (
                <button
                  type="button"
                  onClick={() => void setMasterMute(!snapshot.master?.muted)}
                  aria-label={snapshot.master?.muted ? 'Unmute master output' : 'Mute master output'}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                    snapshot.master?.muted
                      ? 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-200'
                      : 'border-slate-300 bg-white text-slate-700 hover:border-sky-500/40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
                  }`}
                >
                  {snapshot.master?.muted ? (
                    <VolumeX className="h-3.5 w-3.5" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5" />
                  )}
                  <span>{snapshot.master?.muted ? 'Muted' : 'Active'}</span>
                </button>
              )}
            </div>

            <div className="mt-2.5">
              {snapshot.playbackDevices.length === 0 ? (
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  No active playback devices detected.
                </div>
              ) : snapshot.capabilities.setDefaultPlayback ? (
                <label className="block">
                  <span className="sr-only">Default playback device</span>
                  <select
                    aria-label="Default playback device"
                    value={defaultPlayback?.id || ''}
                    onChange={(e) => void setDefaultDevice('render', e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {snapshot.playbackDevices.map((dev) => (
                      <option key={dev.id} value={dev.id}>
                        {dev.name} {dev.isDefault ? '(Default)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className="text-xs text-slate-700 dark:text-slate-300">
                  {snapshot.master?.deviceName || defaultPlayback?.name || 'Default Playback Device'}
                </div>
              )}
            </div>

            {snapshot.master && snapshot.master.volumePct !== null && (
              <label className="mt-3 flex items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
                <span className="w-14 shrink-0 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Master
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  disabled={!snapshot.capabilities.masterVolume}
                  aria-label="Master output volume"
                  value={snapshot.master.volumePct}
                  onChange={(e) => void setMasterVolume(Number(e.target.value))}
                  className="h-1.5 flex-1 accent-sky-600 dark:accent-cyan-400"
                />
                <span className="w-10 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {snapshot.master.volumePct}%
                </span>
              </label>
            )}
          </div>

          {/* System Recording / Input Devices */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/75 p-3.5 dark:border-slate-800/80 dark:bg-[#06090F]">
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-800 dark:text-slate-200">
              <div className="flex items-center gap-2">
                <Mic className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Recording / Input</span>
              </div>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                {snapshot.recordingDevices.length} device{snapshot.recordingDevices.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="mt-2.5">
              {snapshot.recordingDevices.length === 0 ? (
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  No active recording devices detected.
                </div>
              ) : snapshot.capabilities.setDefaultRecording ? (
                <label className="block">
                  <span className="sr-only">Default recording device</span>
                  <select
                    aria-label="Default recording device"
                    value={defaultRecording?.id || ''}
                    onChange={(e) => void setDefaultDevice('capture', e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {snapshot.recordingDevices.map((dev) => (
                      <option key={dev.id} value={dev.id}>
                        {dev.name} {dev.isDefault ? '(Default)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300">
                  {snapshot.recordingDevices.map((dev) => (
                    <li key={dev.id} className="flex items-center justify-between gap-2">
                      <span className="truncate">{dev.name}</span>
                      {dev.isDefault && (
                        <span className="font-mono text-[10px] uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                          Default
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Per-Application Audio Sessions (distinct from System Master) */}
          <div className="border-t border-slate-200 pt-3 dark:border-slate-800/70">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Application Audio Sessions
              </h3>
              <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                {snapshot.sessions.length} active
              </span>
            </div>

            {!snapshot.capabilities.perAppSessions ? (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                Per-application volume sessions are not exposed by this audio backend.
              </p>
            ) : snapshot.sessions.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                No applications are currently outputting audio.
              </p>
            ) : (
              <div className="mt-2.5 space-y-2.5">
                {snapshot.sessions.map((session) => (
                  <div
                    key={session.id}
                    className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 dark:border-slate-800/70 dark:bg-[#06090F]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">
                          {session.displayName}
                        </div>
                        {session.pid > 0 && (
                          <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                            PID {session.pid} · {session.state}
                          </div>
                        )}
                      </div>
                      {session.muted !== null && (
                        <button
                          type="button"
                          onClick={() => void setSessionMute(session.id, !session.muted)}
                          aria-label={
                            session.muted
                              ? `Unmute ${session.displayName}`
                              : `Mute ${session.displayName}`
                          }
                          className={`rounded-md border p-1.5 text-xs ${
                            session.muted
                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-600 dark:text-rose-300'
                              : 'border-slate-300 bg-white text-slate-600 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-white'
                          }`}
                        >
                          {session.muted ? (
                            <VolumeX className="h-3.5 w-3.5" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                    </div>

                    {session.volumePct !== null && (
                      <label className="mt-2 flex items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
                        <input
                          type="range"
                          min={0}
                          max={100}
                          aria-label={`${session.displayName} volume`}
                          value={session.volumePct}
                          onChange={(e) => void setSessionVolume(session.id, Number(e.target.value))}
                          className="h-1.5 flex-1 accent-sky-600 dark:accent-cyan-400"
                        />
                        <span className="w-10 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          {session.volumePct}%
                        </span>
                      </label>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
