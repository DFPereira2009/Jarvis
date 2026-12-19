import React, { useState } from 'react';
import { Archive, RefreshCw, ShieldCheck } from 'lucide-react';
import { ARCHITECTURE_BLUEPRINT } from '../shared/seed';
import type { OpenJarvisState, PermissionLevel } from '../shared/types';
import { formatPermissionLabel } from '../shared/core';

interface SettingsViewProps {
  state: OpenJarvisState;
  availableVoices: SpeechSynthesisVoice[];
  onRefresh: () => Promise<void>;
}

type SubTab = 'security' | 'voice' | 'integrations' | 'audit' | 'architecture';

export function SettingsView({ state, availableVoices, onRefresh }: SettingsViewProps) {
  const [subTab, setSubTab] = useState<SubTab>('security');
  const [backupMsg, setBackupMsg] = useState<string | null>(null);

  const updateVoice = async (patch: Record<string, unknown>) => {
    await fetch('/api/settings/voice', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    await onRefresh();
  };

  const updatePermission = async (id: string, level: PermissionLevel, autoExecute: boolean) => {
    await fetch(`/api/permissions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level, autoExecute }),
    });
    await onRefresh();
  };

  const checkIntegration = async (id: string) => {
    await fetch(`/api/integrations/${encodeURIComponent(id)}/check`, { method: 'POST' });
    await onRefresh();
  };

  const toggleIntegration = async (id: string, connected: boolean) => {
    await fetch(`/api/integrations/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connected }),
    });
    await onRefresh();
  };

  const createBackup = async () => {
    const resp = await fetch('/api/backup', { method: 'POST' });
    if (resp.ok) {
      const info = (await resp.json()) as { filename: string; sizeBytes: number };
      setBackupMsg(`Saved backup ${info.filename} (${Math.round(info.sizeBytes / 1024)} KB)`);
      await onRefresh();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Settings & Security
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Hybrid permissions, PT-PT voice, MCP integration hub, audit log, and architecture blueprint
          </p>
        </div>
        <button
          type="button"
          onClick={() => void createBackup()}
          className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/50 whitespace-nowrap"
        >
          <Archive className="h-4 w-4 text-cyan-400" />
          Create Local Backup
        </button>
      </div>

      {backupMsg && (
        <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/20 px-4 py-2 text-xs text-emerald-200">
          {backupMsg}
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap gap-1 rounded-lg bg-slate-900 p-1 w-fit">
        {(
          [
            { id: 'security', label: 'Permissions' },
            { id: 'voice', label: 'Voice (PT-PT)' },
            { id: 'integrations', label: 'MCP & Integrations' },
            { id: 'audit', label: 'Audit Log' },
            { id: 'architecture', label: 'Architecture & Audit' },
          ] as Array<{ id: SubTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === tab.id
                ? 'bg-cyan-500 text-slate-950'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Permissions Matrix */}
      {subTab === 'security' && (
        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-3.5">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Central Autonomy Policy (Levels 0–3)
            </h2>
            <ShieldCheck className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800/80 text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">Category</th>
                  <th className="px-4 py-3 font-medium">Description</th>
                  <th className="px-4 py-3 font-medium">Risk Level</th>
                  <th className="px-5 py-3 font-medium text-right">Auto-Execute</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {state.permissionRules.map((rule) => (
                  <tr key={rule.id}>
                    <td className="px-5 py-3 font-mono text-slate-200">{rule.action}</td>
                    <td className="px-4 py-3 text-slate-400">{rule.category}</td>
                    <td className="px-4 py-3 text-slate-300">{rule.description}</td>
                    <td className="px-4 py-3">
                      <select
                        value={rule.level}
                        onChange={(e) => {
                          const nextLvl = Number(e.target.value) as PermissionLevel;
                          void updatePermission(rule.id, nextLvl, nextLvl <= 1 ? rule.autoExecute : false);
                        }}
                        aria-label={`Permission level for ${rule.action}`}
                        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                      >
                        <option value={0}>Level 0 · Read-only</option>
                        <option value={1}>Level 1 · Reversible</option>
                        <option value={2}>Level 2 · Confirmation</option>
                        <option value={3}>Level 3 · Critical</option>
                      </select>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <input
                        type="checkbox"
                        checked={rule.autoExecute}
                        disabled={rule.level >= 2}
                        onChange={(e) => void updatePermission(rule.id, rule.level, e.target.checked)}
                        aria-label={`Auto-execute ${rule.action}`}
                        className="h-4 w-4 accent-cyan-400 disabled:opacity-40"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Voice Settings */}
      {subTab === 'voice' && (
        <section className="max-w-2xl space-y-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
          <h2 className="font-display text-base font-semibold text-slate-100">
            Voice Engine Configuration (Portuguese — Portugal)
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Primary Language</span>
              <select
                value={state.voiceSettings.language}
                onChange={(e) => void updateVoice({ language: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              >
                <option value="pt-PT">Português (Portugal) · pt-PT</option>
                <option value="en-GB">English (UK) · en-GB</option>
              </select>
            </label>
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Wake Word</span>
              <input
                type="text"
                value={state.voiceSettings.wakeWord}
                onChange={(e) => void updateVoice({ wakeWord: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
              />
            </label>
            <label className="block space-y-1 text-xs text-slate-400 sm:col-span-2">
              <span>TTS Voice (Browser preview / Piper fallback)</span>
              <select
                value={state.voiceSettings.voiceName}
                onChange={(e) => void updateVoice({ voiceName: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              >
                <option value="default">Auto-select Portuguese (pt-PT) voice</option>
                {availableVoices.map((v) => (
                  <option key={v.name} value={v.name}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Speech Rate ({state.voiceSettings.rate.toFixed(2)}×)</span>
              <input
                type="range"
                min={0.7}
                max={1.4}
                step={0.05}
                value={state.voiceSettings.rate}
                onChange={(e) => void updateVoice({ rate: Number(e.target.value) })}
                className="w-full accent-cyan-400"
              />
            </label>
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Pitch ({state.voiceSettings.pitch.toFixed(2)})</span>
              <input
                type="range"
                min={0.7}
                max={1.3}
                step={0.05}
                value={state.voiceSettings.pitch}
                onChange={(e) => void updateVoice({ pitch: Number(e.target.value) })}
                className="w-full accent-cyan-400"
              />
            </label>
          </div>
          <div className="space-y-2 border-t border-slate-800/70 pt-3 text-xs text-slate-200">
            <label className="flex items-center justify-between gap-3">
              <span>Continuous listening (instant kill switch always active)</span>
              <input
                type="checkbox"
                checked={state.voiceSettings.continuousListening}
                onChange={(e) => void updateVoice({ continuousListening: e.target.checked })}
                className="h-4 w-4 accent-cyan-400"
              />
            </label>
            <label className="flex items-center justify-between gap-3">
              <span>Spoken confirmations for assistant replies</span>
              <input
                type="checkbox"
                checked={state.voiceSettings.spokenConfirmations}
                onChange={(e) => void updateVoice({ spokenConfirmations: e.target.checked })}
                className="h-4 w-4 accent-cyan-400"
              />
            </label>
            <label className="flex items-center justify-between gap-3">
              <span>Allow remote microphone from paired Android device</span>
              <input
                type="checkbox"
                checked={state.voiceSettings.remoteMicEnabled}
                onChange={(e) => void updateVoice({ remoteMicEnabled: e.target.checked })}
                className="h-4 w-4 accent-cyan-400"
              />
            </label>
          </div>
        </section>
      )}

      {/* MCP & External Integrations Hub */}
      {subTab === 'integrations' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {state.integrations.map((item) => (
            <article
              key={item.id}
              className="flex flex-col justify-between rounded-xl border border-slate-800/80 bg-[#0B111C] p-5"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-semibold text-slate-100">
                      {item.name}
                    </h3>
                    <div className="mt-0.5 text-xs text-slate-400 capitalize">
                      {item.category} · {item.healthStatus}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void toggleIntegration(item.id, !item.connected)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                      item.connected
                        ? 'border border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border border-slate-700 bg-slate-900 text-slate-300'
                    }`}
                  >
                    {item.connected ? 'Connected' : 'Enable'}
                  </button>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-400">{item.description}</p>
                <div className="mt-2 font-mono text-[11px] text-slate-500 truncate">
                  {item.endpoint}
                </div>
                <div className="mt-2 text-xs text-slate-300">
                  Tools: <span className="font-mono text-slate-400">{item.tools.join(', ')}</span>
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-slate-800/70 pt-3 text-xs">
                <span className="text-slate-400">
                  {formatPermissionLabel(item.maxPermissionLevel)}
                </span>
                <button
                  type="button"
                  onClick={() => void checkIntegration(item.id)}
                  className="flex items-center gap-1 text-cyan-300 hover:underline"
                >
                  <RefreshCw className="h-3 w-3" />
                  Health Check
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Audit Log */}
      {subTab === 'audit' && (
        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] overflow-hidden">
          <div className="border-b border-slate-800/80 px-5 py-3.5">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Security & Execution Audit Log
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800/80 text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-medium">Timestamp</th>
                  <th className="px-4 py-3 font-medium">Actor</th>
                  <th className="px-4 py-3 font-medium">Action</th>
                  <th className="px-4 py-3 font-medium">Level</th>
                  <th className="px-4 py-3 font-medium">Outcome</th>
                  <th className="px-5 py-3 font-medium">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {state.auditLog.slice(0, 40).map((entry) => (
                  <tr key={entry.id}>
                    <td className="px-5 py-2.5 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                      {new Date(entry.timestamp).toLocaleString('pt-PT')}
                    </td>
                    <td className="px-4 py-2.5 text-slate-200 whitespace-nowrap">{entry.actor}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-300">{entry.action}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-400">L{entry.level}</td>
                    <td
                      className={`px-4 py-2.5 font-mono ${
                        entry.outcome === 'emergency-stop' || entry.outcome === 'blocked'
                          ? 'text-rose-400'
                          : entry.outcome === 'approved' || entry.outcome === 'allowed'
                            ? 'text-emerald-300'
                            : 'text-amber-300'
                      }`}
                    >
                      {entry.outcome}
                    </td>
                    <td className="px-5 py-2.5 text-slate-400">{entry.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Architecture & System Audit Blueprint */}
      {subTab === 'architecture' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Environment & Repository Audit
            </h2>
            <p className="text-xs leading-relaxed text-slate-300">
              {ARCHITECTURE_BLUEPRINT.environmentAudit.repositoryStatus}
            </p>
            <ul className="space-y-1.5 text-xs text-slate-400 list-disc pl-4">
              {ARCHITECTURE_BLUEPRINT.environmentAudit.reusableFoundation.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </section>

          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-3">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Windows ↔ Android Direct Protocol
            </h2>
            <p className="text-xs text-slate-300">{ARCHITECTURE_BLUEPRINT.androidProtocol.transport}</p>
            <ul className="space-y-1.5 text-xs text-slate-400 list-disc pl-4">
              {ARCHITECTURE_BLUEPRINT.androidProtocol.pairingFlow.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </section>

          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-2.5">
            <h2 className="font-display text-base font-semibold text-slate-100">
              API Contracts
            </h2>
            <ul className="space-y-1.5 font-mono text-[11px] text-slate-300">
              {ARCHITECTURE_BLUEPRINT.apiContracts.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </section>

          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-2.5">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Local Store Schema & Roadmap
            </h2>
            <ul className="space-y-1 font-mono text-[11px] text-slate-400">
              {ARCHITECTURE_BLUEPRINT.databaseSchema.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
            <div className="border-t border-slate-800/70 pt-3">
              <div className="mb-1.5 text-xs font-medium text-slate-200">10-Phase Delivery</div>
              <ul className="space-y-1 text-xs text-slate-400">
                {ARCHITECTURE_BLUEPRINT.phases.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
