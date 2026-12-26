import React, { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Cpu,
  Download,
  FolderOpen,
  Globe,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { ARCHITECTURE_BLUEPRINT } from '../shared/seed';
import { compareBuildParity, getEmbeddedBuildInfo, type BackendHealthInfo } from '../shared/buildInfo';
import type { ClientConfigSnapshot, SettingSourceStatus, SupportedLanguage } from '../shared/configTypes';
import type { AppUpdateState, JarvisBrowserState, JarvisSearchEngine, OpenJarvisState, PermissionLevel } from '../shared/types';
import { formatPermissionLabel } from '../shared/core';
import { apiFetch } from '../utils/apiClient';
import { UpdatesPanel } from './UpdatesPanel';

interface SettingsViewProps {
  state: OpenJarvisState;
  configSnapshot: ClientConfigSnapshot | null;
  availableVoices: SpeechSynthesisVoice[];
  onRefresh: () => Promise<void>;
  onRefreshConfig: () => Promise<void>;
  onOpenWizard: () => void;
  updateState?: AppUpdateState | null;
  onUpdateStateChange?: (next: AppUpdateState) => void;
  initialSubTab?: SubTab;
  backendHealth?: BackendHealthInfo | null;
}

type SubTab =
  | 'system'
  | 'security'
  | 'voice'
  | 'browser'
  | 'storage'
  | 'secrets'
  | 'integrations'
  | 'updates'
  | 'audit'
  | 'architecture';

function sourceLabel(source?: SettingSourceStatus): { text: string; className: string } {
  switch (source) {
    case 'detected':
      return { text: 'Detected', className: 'text-emerald-300' };
    case 'user':
      return { text: 'User configured', className: 'text-sky-300' };
    case 'unavailable':
      return { text: 'Unavailable', className: 'text-amber-300' };
    default:
      return { text: 'Default', className: 'text-slate-400' };
  }
}

function storageSourceLabel(source?: ClientConfigSnapshot['storage']['source']): string {
  switch (source) {
    case 'portable':
      return 'Portable Mode (Jarvis-Data next to executable)';
    case 'custom':
      return 'Custom Directory';
    case 'workspace-dev':
      return 'Developer Workspace (./data)';
    case 'env':
      return 'Configured Environment Path';
    case 'os-user-data':
    default:
      return 'Standard Desktop AppData';
  }
}

export function SettingsView({
  state,
  configSnapshot,
  availableVoices,
  onRefresh,
  onRefreshConfig,
  onOpenWizard,
  updateState = null,
  onUpdateStateChange,
  initialSubTab,
  backendHealth = null,
}: SettingsViewProps) {
  const [subTab, setSubTab] = useState<SubTab>(initialSubTab ?? 'system');
  React.useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'rose' } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [importJson, setImportJson] = useState('');

  // Live Electron desktop browser state for immediate search engine management
  const desktopBridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
  const hasDesktopBrowser = Boolean(
    desktopBridge &&
      typeof desktopBridge.browserGetState === 'function' &&
      typeof desktopBridge.browserSetDefaultSearchEngine === 'function'
  );
  const [desktopBrowserState, setDesktopBrowserState] = useState<JarvisBrowserState | null>(null);
  const [newEngineName, setNewEngineName] = useState('');
  const [newEngineTemplate, setNewEngineTemplate] = useState('');
  const [engineFormError, setEngineFormError] = useState<string | null>(null);
  const [editingEngineId, setEditingEngineId] = useState<string | null>(null);
  const [editEngineName, setEditEngineName] = useState('');
  const [editEngineTemplate, setEditEngineTemplate] = useState('');
  const [editEngineError, setEditEngineError] = useState<string | null>(null);
  const [confirmRemoveCustom, setConfirmRemoveCustom] = useState(false);

  React.useEffect(() => {
    if (!hasDesktopBrowser || !desktopBridge?.browserGetState) return;
    let active = true;
    void desktopBridge
      .browserGetState()
      .then((next) => {
        if (active && next) setDesktopBrowserState(next);
      })
      .catch(() => {});
    const unsubscribe =
      typeof desktopBridge.onBrowserStateChange === 'function'
        ? desktopBridge.onBrowserStateChange((next) => {
            if (active && next) setDesktopBrowserState(next);
          })
        : () => {};
    return () => {
      active = false;
      unsubscribe();
    };
  }, [desktopBridge, hasDesktopBrowser]);

  const cfg = configSnapshot?.config;
  const hw = configSnapshot?.hardware;
  const sw = configSnapshot?.software;
  const sources = configSnapshot?.sources ?? {};
  const embeddedBuild = getEmbeddedBuildInfo();
  const buildParity = compareBuildParity(embeddedBuild, backendHealth);

  const updateConfigPatch = async (patch: Record<string, unknown>, overrideKeys: string[] = []) => {
    const resp = await apiFetch('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ patch, overrideKeys }),
    });
    if (resp.ok) {
      await onRefresh();
      await onRefreshConfig();
      setNotice({ text: 'Configuration saved.', tone: 'ok' });
    }
  };

  const handleRescanEnvironment = async () => {
    setScanning(true);
    setNotice(null);
    try {
      const resp = await apiFetch('/api/system/detect', { method: 'POST' });
      if (!resp.ok) throw new Error('Environment detection failed.');
      await onRefresh();
      await onRefreshConfig();
      setNotice({ text: 'System hardware, software, and Ollama environment refreshed.', tone: 'ok' });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : 'Scan failed.', tone: 'rose' });
    } finally {
      setScanning(false);
    }
  };

  const updateVoice = async (patch: Record<string, unknown>) => {
    await apiFetch('/api/settings/voice', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (cfg) {
      await apiFetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patch: { voice: { ...cfg.voice, ...patch } },
          overrideKeys: Object.keys(patch).map((k) => `voice.${k}`),
        }),
      });
    }
    await onRefresh();
    await onRefreshConfig();
  };

  const updateAppearance = async (patch: Record<string, unknown>) => {
    const resp = await apiFetch('/api/settings/appearance', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (resp.ok) {
      if (typeof window !== 'undefined') {
        if (typeof patch.selectedAgentId === 'string') {
          window.localStorage.setItem('jarvis.selectedAgentId', patch.selectedAgentId);
        }
        if (patch.colorScheme === 'dark' || patch.colorScheme === 'light') {
          window.localStorage.setItem('jarvis.colorScheme', patch.colorScheme);
        }
      }
      await onRefresh();
      setNotice({ text: 'Workspace appearance updated.', tone: 'ok' });
    }
  };

  const updatePermission = async (id: string, level: PermissionLevel, autoExecute: boolean) => {
    await apiFetch(`/api/permissions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level, autoExecute }),
    });
    await onRefresh();
  };

  const checkIntegration = async (id: string) => {
    await apiFetch(`/api/integrations/${encodeURIComponent(id)}/check`, { method: 'POST' });
    await onRefresh();
  };

  const toggleIntegration = async (id: string, connected: boolean) => {
    await apiFetch(`/api/integrations/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connected }),
    });
    await onRefresh();
  };

  const createBackup = async () => {
    const resp = await apiFetch('/api/backup', { method: 'POST' });
    if (resp.ok) {
      const info = (await resp.json()) as { filename: string; sizeBytes: number };
      setNotice({
        text: `Saved backup ${info.filename} (${Math.round(info.sizeBytes / 1024)} KB)`,
        tone: 'ok',
      });
      await onRefresh();
    }
  };

  const handleExportConfig = async () => {
    const resp = await apiFetch('/api/config/export');
    if (!resp.ok) return;
    const bundle = await resp.json();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `jarvis-config-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice({ text: 'Exported sanitized configuration (secrets excluded).', tone: 'ok' });
  };

  const handleImportConfig = async () => {
    try {
      const parsed = JSON.parse(importJson);
      const resp = await apiFetch('/api/config/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = (await resp.json()) as { error?: string; importWarnings?: string[] };
      if (!resp.ok) throw new Error(data.error || 'Import failed.');
      setImportJson('');
      await onRefresh();
      await onRefreshConfig();
      setNotice({
        text: `Imported configuration profile${
          data.importWarnings?.length ? ` (${data.importWarnings.length} migration note(s))` : ''
        }.`,
        tone: 'ok',
      });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : 'Invalid JSON.', tone: 'rose' });
    }
  };

  const handleResetConfig = async (scope: 'all' | 'ai' | 'voice' | 'network' | 'permissions') => {
    const resp = await apiFetch('/api/config/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope }),
    });
    if (resp.ok) {
      await onRefresh();
      await onRefreshConfig();
      setNotice({ text: `Reset "${scope}" settings to hardware/platform defaults.`, tone: 'ok' });
    }
  };

  const handleSaveSecret = async (key: string, value: string | null) => {
    const resp = await apiFetch('/api/config/secrets', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value }),
    });
    if (resp.ok) {
      setSecretInputs((prev) => ({ ...prev, [key]: '' }));
      await onRefreshConfig();
      setNotice({
        text: value ? `Saved encrypted secret "${key}".` : `Cleared secret "${key}".`,
        tone: 'ok',
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Settings &amp; Environment
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Portable hardware configuration, multi-layer overrides, storage locations, encrypted secrets, and autonomy rules
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenWizard}
            className="flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-3.5 py-2 text-xs font-medium text-sky-100 hover:bg-sky-500/25 whitespace-nowrap"
          >
            <Sparkles className="h-4 w-4 text-sky-300" />
            Setup Wizard
          </button>
          <button
            type="button"
            onClick={() => void createBackup()}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/50 whitespace-nowrap"
          >
            <Archive className="h-4 w-4 text-cyan-400" />
            Create Local Backup
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`rounded-lg border px-4 py-2 text-xs ${
            notice.tone === 'rose'
              ? 'border-rose-500/35 bg-rose-950/20 text-rose-200'
              : 'border-emerald-500/35 bg-emerald-950/20 text-emerald-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {configSnapshot?.recoveryEvent && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/25 px-4 py-2.5 text-xs text-amber-200">
          Recovered from corrupted configuration ({configSnapshot.recoveryEvent.reason}). Clean defaults applied.
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap gap-1 rounded-lg bg-slate-900 p-1 w-fit">
        {(
          [
            { id: 'system', label: 'System & Region' },
            { id: 'security', label: 'Permissions' },
            { id: 'voice', label: 'Voice Engine' },
            { id: 'browser', label: 'Browser & Research' },
            { id: 'storage', label: 'Storage & Backup' },
            { id: 'secrets', label: 'API Keys & Secrets' },
            { id: 'integrations', label: 'MCP & Integrations' },
            { id: 'updates', label: 'Updates' },
            { id: 'audit', label: 'Audit Log' },
            { id: 'architecture', label: 'Architecture' },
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

      {/* System, Detected Hardware & Regional Settings */}
      {subTab === 'system' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-sky-300" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Detected System Profile
                </h2>
              </div>
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handleRescanEnvironment()}
                className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-400/50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
                {scanning ? 'Scanning…' : 'Rescan Host'}
              </button>
            </div>

            <dl className="divide-y divide-slate-800/70 text-xs">
              {[
                {
                  label: 'Operating System',
                  value: hw?.os.label || state.routingConfig.hardwareProfile.os,
                  status: sources['system.osLabel']?.source,
                },
                {
                  label: 'Processor',
                  value: hw
                    ? `${hw.cpu.model} (${hw.cpu.logicalCores} logical cores · ${hw.cpu.architecture})`
                    : state.routingConfig.hardwareProfile.cpu,
                  status: hw ? ('detected' as const) : ('unavailable' as const),
                },
                {
                  label: 'System Memory',
                  value: hw
                    ? `${hw.memory.totalGb} GB total (${hw.memory.availableGb} GB free)`
                    : `${state.routingConfig.hardwareProfile.ramGb} GB`,
                  status: sources['system.ramGb']?.source,
                },
                {
                  label: 'GPU & Acceleration',
                  value: hw
                    ? `${hw.gpu.model} · ${
                        hw.gpu.vramGb > 0 ? `${hw.gpu.vramGb} GB VRAM` : 'No dedicated VRAM'
                      } (${(hw.gpu.backends[0] || 'cpu').toUpperCase()})`
                    : state.routingConfig.hardwareProfile.gpu,
                  status: sources['system.gpu']?.source,
                },
                {
                  label: 'Ollama Runtime',
                  value: sw
                    ? `${sw.ollama.status} · ${sw.ollama.models.length} model(s) at ${sw.ollama.endpoint}`
                    : 'Pending scan',
                  status: sources['ai.ollamaStatus']?.source,
                },
                {
                  label: 'Active Local Model',
                  value: cfg?.ai.activeLocalModelId || 'None selected',
                  status: sources['ai.activeLocalModelId']?.source,
                },
                {
                  label: 'Running Backend Build',
                  value: backendHealth?.buildId
                    ? `v${backendHealth.version ?? embeddedBuild.version} · ${backendHealth.buildId} (${backendHealth.runtimeMode ?? 'unknown'})`
                    : `v${embeddedBuild.version} · ${embeddedBuild.buildId}`,
                  status: backendHealth ? ('detected' as const) : ('default' as const),
                },
              ].map((row) => {
                const badge = sourceLabel(row.status);
                return (
                  <div key={row.label} className="flex items-center justify-between gap-4 py-2.5">
                    <dt className="text-slate-400">{row.label}</dt>
                    <dd className="text-right">
                      <div className="font-mono text-slate-100">{row.value}</div>
                      <div className={`text-[10px] font-medium ${badge.className}`}>{badge.text}</div>
                    </dd>
                  </div>
                );
              })}
            </dl>
            {!buildParity.matched && buildParity.reason && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                <span>{buildParity.reason}</span>
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Language, Region &amp; Network Defaults
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block space-y-1 text-xs text-slate-400">
                <span>Interface Language</span>
                <select
                  value={cfg?.language ?? 'en-GB'}
                  onChange={(e) => {
                    const lang = e.target.value as SupportedLanguage;
                    void updateConfigPatch(
                      {
                        language: lang,
                        region: { ...(cfg?.region ?? {}), locale: lang },
                        voice: {
                          ...(cfg?.voice ?? {}),
                          language: lang === 'pt-PT' ? 'pt-PT' : 'en-GB',
                        },
                      },
                      ['language', 'voice.language']
                    );
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                >
                  <option value="en-GB">English (UK)</option>
                  <option value="en-US">English (US)</option>
                  <option value="pt-PT">Português (Portugal)</option>
                  <option value="es-ES">Español (España)</option>
                  <option value="fr-FR">Français (France)</option>
                </select>
              </label>

              <label className="block space-y-1 text-xs text-slate-400">
                <span>Measurement System</span>
                <select
                  value={cfg?.region.measurementSystem ?? 'metric'}
                  onChange={(e) =>
                    void updateConfigPatch(
                      { region: { ...(cfg?.region ?? {}), measurementSystem: e.target.value } },
                      ['region.measurementSystem']
                    )
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                >
                  <option value="metric">Metric (°C, mm)</option>
                  <option value="imperial">Imperial (°F, in)</option>
                </select>
              </label>

              <label className="block space-y-1 text-xs text-slate-400">
                <span>LAN Discovery Authorization</span>
                <select
                  value={cfg?.permissions.lanDiscoveryAuthorized ? 'authorized' : 'ask'}
                  onChange={(e) =>
                    void updateConfigPatch(
                      {
                        permissions: {
                          ...(cfg?.permissions ?? {}),
                          lanDiscoveryAuthorized: e.target.value === 'authorized',
                        },
                      },
                      ['permissions.lanDiscoveryAuthorized']
                    )
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                >
                  <option value="ask">Ask before every LAN scan</option>
                  <option value="authorized">Authorized for private LAN</option>
                </select>
              </label>

              <label className="block space-y-1 text-xs text-slate-400">
                <span>Timezone</span>
                <input
                  type="text"
                  value={cfg?.region.timezone ?? 'UTC'}
                  onChange={(e) =>
                    void updateConfigPatch(
                      { region: { ...(cfg?.region ?? {}), timezone: e.target.value } },
                      ['region.timezone']
                    )
                  }
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 font-mono text-xs text-slate-100"
                />
              </label>
            </div>

            <div className="space-y-3 rounded-xl border border-slate-800 bg-[#06090F] p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-200">Effective Backend Binding</span>
                <span
                  className={`font-mono text-[11px] font-semibold ${
                    configSnapshot?.networkRuntime?.scope === 'lan'
                      ? 'text-amber-300'
                      : 'text-emerald-300'
                  }`}
                >
                  {configSnapshot?.networkRuntime
                    ? `${configSnapshot.networkRuntime.effectiveHost}:${configSnapshot.networkRuntime.effectivePort} (${configSnapshot.networkRuntime.scope === 'lan' ? 'LAN' : 'Loopback Only'})`
                    : '127.0.0.1 (Loopback Only)'}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs text-slate-400">
                  <span>Configured Bind Host (restart required)</span>
                  <input
                    type="text"
                    value={cfg?.network.bindHost ?? '127.0.0.1'}
                    onChange={(e) =>
                      void updateConfigPatch(
                        { network: { ...(cfg?.network ?? {}), bindHost: e.target.value } },
                        ['network.bindHost']
                      )
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2 text-xs text-slate-300 self-end">
                  <span>Allow LAN Companion</span>
                  <input
                    type="checkbox"
                    checked={Boolean(cfg?.network.allowLanCompanion)}
                    onChange={(e) =>
                      void updateConfigPatch(
                        {
                          network: {
                            ...(cfg?.network ?? {}),
                            allowLanCompanion: e.target.checked,
                          },
                        },
                        ['network.allowLanCompanion']
                      )
                    }
                    className="h-4 w-4 accent-amber-400"
                  />
                </label>
              </div>

              <p className="text-[11px] text-slate-400">
                Non-loopback binding stays disabled until Allow LAN Companion is enabled and the backend restarts. Authentication is required on all protected endpoints, WebSockets, and camera routes in every mode.
              </p>

              {configSnapshot?.networkRuntime?.warning && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200">
                  {configSnapshot.networkRuntime.warning}
                </div>
              )}
            </div>

            {hw && (
              <div className="rounded-xl border border-sky-400/20 bg-sky-950/20 p-3.5 text-xs text-sky-100 space-y-1">
                <div className="font-medium">
                  Hardware-Aware Tier: {hw.aiRecommendation.tier.toUpperCase()} (max ~{hw.aiRecommendation.maxLocalModelSizeB}B params)
                </div>
                <p className="text-slate-300">{hw.aiRecommendation.summary}</p>
              </div>
            )}

            <div className="space-y-3 rounded-xl border border-slate-800 bg-[#06090F] p-3.5 text-xs">
              <div className="font-medium text-slate-200">Workspace Appearance &amp; Motion</div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-slate-400">
                  <span>Color Theme</span>
                  <select
                    aria-label="Color Theme"
                    value={state.appearance.colorScheme ?? 'dark'}
                    onChange={(e) =>
                      void updateAppearance({
                        colorScheme: e.target.value === 'light' ? 'light' : 'dark',
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                  >
                    <option value="dark">Dark Spatial</option>
                    <option value="light">Light Spatial</option>
                  </select>
                </label>

                <label className="block space-y-1 text-slate-400">
                  <span>Default Agent Workspace</span>
                  <select
                    aria-label="Default Agent Workspace"
                    value={state.appearance.selectedAgentId ?? 'agent-main'}
                    onChange={(e) => void updateAppearance({ selectedAgentId: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                  >
                    {state.agents.map((ag) => (
                      <option key={ag.id} value={ag.id}>
                        {ag.name} ({ag.role})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="flex items-center justify-between gap-3 pt-1 text-slate-200">
                <span>Reduced motion (disables orb &amp; layout transitions)</span>
                <input
                  type="checkbox"
                  checked={Boolean(state.appearance.reducedMotion)}
                  onChange={(e) => void updateAppearance({ reducedMotion: e.target.checked })}
                  className="h-4 w-4 accent-cyan-400"
                />
              </label>
            </div>
          </section>
        </div>
      )}

      {/* Permissions Matrix */}
      {subTab === 'security' && (
        <div className="space-y-4">
          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <Globe className="h-4 w-4 text-cyan-400" />
                  <h2 className="font-display text-base font-semibold text-slate-100">
                    External Web Research &amp; Integration Authorization
                  </h2>
                </div>
                <p className="text-xs leading-relaxed text-slate-400">
                  Disabled by default to preserve local-first privacy. Enabling allows Jarvis to send search queries and connection tests to explicitly configured external research providers (LangSearch, Tavily, Brave, SearXNG). Encrypted API keys remain local.
                </p>
              </div>
              <label className="flex items-center gap-2.5 rounded-lg border border-slate-700/80 bg-slate-900/70 px-3.5 py-2 text-xs font-medium text-slate-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(cfg?.permissions.externalIntegrationsAuthorized)}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    void updateConfigPatch(
                      {
                        permissions: {
                          ...(cfg?.permissions ?? {}),
                          externalIntegrationsAuthorized: checked,
                        },
                      },
                      ['permissions.externalIntegrationsAuthorized']
                    );
                  }}
                  aria-label="Authorize external web research and integrations"
                  className="h-4 w-4 accent-cyan-400"
                />
                <span>
                  {cfg?.permissions.externalIntegrationsAuthorized ? 'Authorized' : 'Blocked (Default)'}
                </span>
              </label>
            </div>
          </section>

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
        </div>
      )}

      {/* Voice Settings */}
      {subTab === 'voice' && (
        <section className="max-w-2xl space-y-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
          <h2 className="font-display text-base font-semibold text-slate-100">
            Voice Engine Configuration
          </h2>
          {sw && (
            <p className="text-xs text-slate-400">
              {sw.voice.speechRecognitionNote}
            </p>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Voice Language</span>
              <select
                value={state.voiceSettings.language}
                onChange={(e) => void updateVoice({ language: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              >
                <option value="en-GB">English (UK) · en-GB</option>
                <option value="pt-PT">Português (Portugal) · pt-PT</option>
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
              <span>TTS Voice</span>
              <select
                value={state.voiceSettings.voiceName}
                onChange={(e) => void updateVoice({ voiceName: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              >
                <option value="default">Auto-select system voice matching language</option>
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
              <span>Allow remote microphone from paired companion device</span>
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

      {/* Storage Paths, Export / Import & Reset */}
      {subTab === 'storage' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-3">
            <div className="flex items-center gap-2">
              <FolderOpen className="h-4 w-4 text-sky-300" />
              <h2 className="font-display text-base font-semibold text-slate-100">
                Platform Storage Directories
              </h2>
            </div>
            <p className="text-xs text-slate-400">
              Jarvis keeps configuration, SQLite knowledge memory, device configs, backups, and caches in clean, OS-appropriate paths.
            </p>
            {configSnapshot && (
              <dl className="divide-y divide-slate-800/70 text-xs">
                {[
                  ['Install Mode', storageSourceLabel(configSnapshot.storage.source)],
                  ['Data Root', configSnapshot.storage.root],
                  ['Config', configSnapshot.storage.configDir],
                  ['Database', configSnapshot.storage.databaseDir],
                  ['Memory', configSnapshot.storage.memoryDir],
                  ['Backups', configSnapshot.storage.backupsDir],
                  ['Devices', configSnapshot.storage.devicesDir],
                  ['Logs & Cache', `${configSnapshot.storage.logsDir} · ${configSnapshot.storage.cacheDir}`],
                ].map(([label, val]) => (
                  <div key={label} className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-slate-400 shrink-0">{label}</dt>
                    <dd className="font-mono text-[11px] text-slate-200 truncate">{val}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Portable Export, Import &amp; Reset
            </h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleExportConfig()}
                className="flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-3.5 py-2 text-xs font-medium text-sky-100 hover:bg-sky-500/25"
              >
                <Download className="h-3.5 w-3.5" />
                Export Sanitized Config JSON
              </button>
              <button
                type="button"
                onClick={() => void handleResetConfig('all')}
                className="flex items-center gap-1.5 rounded-lg border border-rose-400/35 bg-rose-950/25 px-3.5 py-2 text-xs font-medium text-rose-200 hover:bg-rose-950/40"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset All Settings
              </button>
            </div>
            <div className="space-y-2 border-t border-slate-800/70 pt-3">
              <label className="block text-xs text-slate-400">
                Import Sanitized Configuration JSON
              </label>
              <textarea
                rows={4}
                value={importJson}
                onChange={(e) => setImportJson(e.target.value)}
                placeholder="Paste exported jarvis-config-*.json content…"
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] p-2.5 font-mono text-[11px] text-slate-100"
              />
              <button
                type="button"
                disabled={!importJson.trim()}
                onClick={() => void handleImportConfig()}
                className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                Import &amp; Apply
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Encrypted Local Secret Vault */}
      {subTab === 'secrets' && (
        <section className="max-w-3xl rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-sky-300" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Encrypted Local Credentials Vault
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            Keys are encrypted at rest inside your local configuration folder and are never sent back to the browser or included in config exports.
          </p>
          <div className="space-y-3">
            {[
              { key: 'geminiApiKey', label: 'Optional Cloud AI API Key (Google Gemini)' },
              { key: 'openrouterApiKey', label: 'OpenRouter AI API Key (Multi-Model Cloud Router)' },
              { key: 'nvidiaApiKey', label: 'NVIDIA NIM API Key (NVIDIA Hosted Inference API)' },
              { key: 'langsearchApiKey', label: 'LangSearch Web Intelligence API Key' },
              { key: 'tavilyApiKey', label: 'Tavily Web Search API Key' },
              { key: 'braveApiKey', label: 'Brave Search API Key' },
            ].map((item) => {
              const meta = configSnapshot?.secrets.find((s) => s.key === item.key);
              const draftVal = secretInputs[item.key] ?? '';
              return (
                <div
                  key={item.key}
                  className="flex flex-col gap-2 rounded-xl border border-slate-800 bg-[#06090F] p-3.5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-slate-200">{item.label}</div>
                    <div className="font-mono text-[11px] text-slate-400">
                      {meta?.configured
                        ? `Configured (${meta.hint || 'masked'})`
                        : 'Not configured'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      value={draftVal}
                      onChange={(e) =>
                        setSecretInputs((prev) => ({ ...prev, [item.key]: e.target.value }))
                      }
                      placeholder={meta?.configured ? 'Enter new key to replace…' : 'Paste API key…'}
                      className="w-52 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100"
                    />
                    <button
                      type="button"
                      disabled={!draftVal.trim()}
                      onClick={() => void handleSaveSecret(item.key, draftVal.trim())}
                      className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                    >
                      Save
                    </button>
                    {meta?.configured && (
                      <button
                        type="button"
                        onClick={() => void handleSaveSecret(item.key, null)}
                        className="rounded-lg border border-rose-500/35 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-950/30"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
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

      {/* Browser & Universal Web Research Settings */}
      {subTab === 'browser' && cfg && (
        <div className="grid max-w-3xl gap-5">
          <section className="space-y-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Integrated Desktop Browser
            </h2>
            <p className="text-xs text-slate-400">
              Controls the isolated Electron WebContentsView browser session (cookies and storage remain separated from the main Jarvis app).
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block space-y-1 text-xs text-slate-400">
                <span>Home Page URL</span>
                <input
                  type="url"
                  defaultValue={desktopBrowserState?.homeUrl ?? cfg.browser?.homeUrl ?? 'https://duckduckgo.com'}
                  onBlur={(e) => {
                    const value = e.target.value.trim();
                    if (!value) return;
                    if (hasDesktopBrowser && desktopBridge?.browserUpdateSettings) {
                      void desktopBridge.browserUpdateSettings({ homeUrl: value }).then((res) => {
                        if (!res.ok && res.error) setNotice({ text: res.error, tone: 'rose' });
                      });
                    }
                    void updateConfigPatch(
                      { browser: { ...(cfg.browser ?? { homeUrl: value, searchEngineUrl: 'https://duckduckgo.com/?q={query}', persistSession: true }), homeUrl: value } },
                      ['browser.homeUrl']
                    );
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </label>
              <label className="block space-y-1 text-xs text-slate-400">
                <span>Fallback Search Template (use {'{query}'})</span>
                <input
                  type="text"
                  defaultValue={cfg.browser?.searchEngineUrl ?? 'https://duckduckgo.com/?q={query}'}
                  onBlur={(e) => {
                    const value = e.target.value.trim();
                    if (!value) return;
                    if (!value.includes('{query}')) {
                      setNotice({ text: 'Search template must include the {query} placeholder.', tone: 'rose' });
                      return;
                    }
                    void updateConfigPatch(
                      { browser: { ...(cfg.browser ?? { homeUrl: 'https://duckduckgo.com', searchEngineUrl: value, persistSession: true }), searchEngineUrl: value } },
                      ['browser.searchEngineUrl']
                    );
                  }}
                  placeholder="https://duckduckgo.com/?q={query}"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </label>
            </div>
            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={cfg.browser?.persistSession ?? true}
                onChange={(e) => {
                  const persistSession = e.target.checked;
                  if (hasDesktopBrowser && desktopBridge?.browserUpdateSettings) {
                    void desktopBridge.browserUpdateSettings({ persistSession });
                  }
                  void updateConfigPatch(
                    {
                      browser: {
                        homeUrl: cfg.browser?.homeUrl ?? 'https://duckduckgo.com',
                        searchEngineUrl: cfg.browser?.searchEngineUrl ?? 'https://duckduckgo.com/?q={query}',
                        persistSession,
                        contextSharingDefault: cfg.browser?.contextSharingDefault ?? 'ask',
                        maxContextChars: cfg.browser?.maxContextChars ?? 12000,
                        autoRefreshLocal: cfg.browser?.autoRefreshLocal ?? false,
                      },
                    },
                    ['browser.persistSession']
                  );
                }}
                className="h-4 w-4 accent-cyan-400"
              />
              <span>Restore open tabs across restarts (URLs and titles only)</span>
            </label>

            <div className="border-t border-slate-800/80 pt-4 space-y-3">
              <div className="text-xs font-semibold text-slate-200">
                Page Context Sharing with AI (Phase 5)
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1 text-xs text-slate-400">
                  <span>Default sharing policy</span>
                  <select
                    aria-label="Default page context sharing policy"
                    value={cfg.browser?.contextSharingDefault ?? 'ask'}
                    onChange={(e) => {
                      const contextSharingDefault = e.target.value as 'ask' | 'off' | 'session_local';
                      void updateConfigPatch(
                        {
                          browser: {
                            homeUrl: cfg.browser?.homeUrl ?? 'https://duckduckgo.com',
                            searchEngineUrl: cfg.browser?.searchEngineUrl ?? 'https://duckduckgo.com/?q={query}',
                            persistSession: cfg.browser?.persistSession ?? true,
                            contextSharingDefault,
                            maxContextChars: cfg.browser?.maxContextChars ?? 12000,
                            autoRefreshLocal: cfg.browser?.autoRefreshLocal ?? false,
                          },
                        },
                        ['browser.contextSharingDefault']
                      );
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                  >
                    <option value="ask">Ask every time (Recommended)</option>
                    <option value="session_local">Allow for local Ollama session (Cloud still requires consent)</option>
                    <option value="off">Disabled (never share page context)</option>
                  </select>
                </label>

                <label className="block space-y-1 text-xs text-slate-400">
                  <span>Max extracted characters (1000 – 48000)</span>
                  <input
                    type="number"
                    min={1000}
                    max={48000}
                    step={500}
                    defaultValue={cfg.browser?.maxContextChars ?? 12000}
                    onBlur={(e) => {
                      const raw = Math.round(Number(e.target.value));
                      if (!Number.isFinite(raw) || raw < 1000 || raw > 48000) {
                        setNotice({ text: 'Max context chars must be between 1000 and 48000.', tone: 'rose' });
                        return;
                      }
                      void updateConfigPatch(
                        {
                          browser: {
                            homeUrl: cfg.browser?.homeUrl ?? 'https://duckduckgo.com',
                            searchEngineUrl: cfg.browser?.searchEngineUrl ?? 'https://duckduckgo.com/?q={query}',
                            persistSession: cfg.browser?.persistSession ?? true,
                            contextSharingDefault: cfg.browser?.contextSharingDefault ?? 'ask',
                            maxContextChars: raw,
                            autoRefreshLocal: cfg.browser?.autoRefreshLocal ?? false,
                          },
                        },
                        ['browser.maxContextChars']
                      );
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100"
                  />
                </label>
              </div>
              <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfg.browser?.autoRefreshLocal ?? false}
                  onChange={(e) => {
                    const autoRefreshLocal = e.target.checked;
                    void updateConfigPatch(
                      {
                        browser: {
                          homeUrl: cfg.browser?.homeUrl ?? 'https://duckduckgo.com',
                          searchEngineUrl: cfg.browser?.searchEngineUrl ?? 'https://duckduckgo.com/?q={query}',
                          persistSession: cfg.browser?.persistSession ?? true,
                          contextSharingDefault: cfg.browser?.contextSharingDefault ?? 'ask',
                          maxContextChars: cfg.browser?.maxContextChars ?? 12000,
                          autoRefreshLocal,
                        },
                      },
                      ['browser.autoRefreshLocal']
                    );
                  }}
                  className="h-4 w-4 accent-cyan-400"
                />
                <span>Allow automatic refresh for linked tabs when using local Ollama only (never Cloud)</span>
              </label>
            </div>
          </section>

          <section className="space-y-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Search className="h-4 w-4 text-cyan-400" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Search Engines
                </h2>
              </div>
              {hasDesktopBrowser && (
                <button
                  type="button"
                  onClick={() => {
                    void desktopBridge?.browserRestoreDefaultSearchEngines?.({ removeCustom: false }).then((res) => {
                      if (res.ok) {
                        setNotice({
                          text: 'Restored DuckDuckGo as the default search engine. Custom engines were kept.',
                          tone: 'ok',
                        });
                      } else if (res.error) {
                        setNotice({ text: res.error, tone: 'rose' });
                      }
                    });
                  }}
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  Restore built-in defaults
                </button>
              )}
            </div>

            {!hasDesktopBrowser ? (
              <p className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-400">
                Full multi-engine management (Google, Bing, DuckDuckGo, Brave Search, Startpage, and custom engines) runs inside the <strong>Jarvis Desktop app</strong>. Use the Fallback Search Template field above in web preview mode.
              </p>
            ) : (
              (() => {
                const engines: JarvisSearchEngine[] = desktopBrowserState?.searchEngines ?? [];
                const defaultId = desktopBrowserState?.defaultSearchEngineId ?? 'duckduckgo';
                const builtIns = engines.filter((e) => e.isBuiltIn);
                const customs = engines.filter((e) => !e.isBuiltIn);

                return (
                  <div className="space-y-4">
                    <label className="block max-w-sm space-y-1 text-xs text-slate-400">
                      <span>Default Search Engine</span>
                      <select
                        value={defaultId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          void desktopBridge?.browserSetDefaultSearchEngine?.(nextId).then((res) => {
                            if (res.ok) {
                              setNotice({ text: 'Default search engine updated immediately.', tone: 'ok' });
                            } else if (res.error) {
                              setNotice({ text: res.error, tone: 'rose' });
                            }
                          });
                        }}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                      >
                        {engines.map((engine) => (
                          <option key={engine.id} value={engine.id}>
                            {engine.name}{engine.isBuiltIn ? '' : ' (Custom)'}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">
                        Built-in Engines
                      </h3>
                      <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800">
                        {builtIns.map((engine) => {
                          const isDefault = engine.id === defaultId;
                          return (
                            <div key={engine.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className="font-medium text-slate-100">{engine.name}</span>
                                  {isDefault && (
                                    <span className="rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-200">
                                      Default
                                    </span>
                                  )}
                                  <span className="text-[10px] text-slate-500">Built-in</span>
                                </div>
                                <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                                  {engine.urlTemplate}
                                </div>
                              </div>
                              {!isDefault && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void desktopBridge?.browserSetDefaultSearchEngine?.(engine.id);
                                  }}
                                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
                                >
                                  Set default
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-400">
                          Custom Engines ({customs.length})
                        </h3>
                        {customs.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveCustom((prev) => !prev)}
                            className="text-[11px] text-rose-300 hover:underline"
                          >
                            {confirmRemoveCustom ? 'Cancel reset custom' : 'Restore & remove all custom…'}
                          </button>
                        )}
                      </div>

                      {confirmRemoveCustom && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                          <span>Confirm removing all {customs.length} custom search engine(s) and resetting default to DuckDuckGo?</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveCustom(false)}
                              className="rounded border border-slate-600 px-2 py-1 text-[11px] text-slate-200"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                void desktopBridge
                                  ?.browserRestoreDefaultSearchEngines?.({ removeCustom: true, confirmed: true })
                                  .then((res) => {
                                    setConfirmRemoveCustom(false);
                                    if (res.ok) {
                                      setNotice({ text: 'Removed custom engines and restored DuckDuckGo default.', tone: 'ok' });
                                    } else if (res.error) {
                                      setNotice({ text: res.error, tone: 'rose' });
                                    }
                                  });
                              }}
                              className="rounded bg-rose-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-400"
                            >
                              Confirm remove all
                            </button>
                          </div>
                        </div>
                      )}

                      {customs.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-slate-800 px-3 py-4 text-center text-xs text-slate-500">
                          No custom search engines added yet.
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800">
                          {customs.map((engine) => {
                            const isDefault = engine.id === defaultId;
                            const isEditing = editingEngineId === engine.id;
                            return (
                              <div key={engine.id} className="space-y-2 px-3 py-2.5 text-xs">
                                {isEditing ? (
                                  <div className="space-y-2">
                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                      <input
                                        type="text"
                                        value={editEngineName}
                                        onChange={(e) => setEditEngineName(e.target.value)}
                                        placeholder="Display name"
                                        aria-label="Edit custom engine name"
                                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                                      />
                                      <input
                                        type="text"
                                        value={editEngineTemplate}
                                        onChange={(e) => setEditEngineTemplate(e.target.value)}
                                        placeholder="https://example.com/search?q={query}"
                                        aria-label="Edit custom engine URL template"
                                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                                      />
                                    </div>
                                    {editEngineError && (
                                      <div className="text-[11px] text-rose-300">{editEngineError}</div>
                                    )}
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditEngineError(null);
                                          void desktopBridge
                                            ?.browserUpdateSearchEngine?.(engine.id, {
                                              name: editEngineName,
                                              urlTemplate: editEngineTemplate,
                                            })
                                            .then((res) => {
                                              if (res.ok) {
                                                setEditingEngineId(null);
                                                setNotice({ text: 'Custom search engine updated.', tone: 'ok' });
                                              } else {
                                                setEditEngineError(res.error || 'Could not update search engine.');
                                              }
                                            });
                                        }}
                                        className="rounded-lg bg-cyan-500 px-3 py-1 text-[11px] font-semibold text-slate-950 hover:bg-cyan-400"
                                      >
                                        Save
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingEngineId(null);
                                          setEditEngineError(null);
                                        }}
                                        className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-2">
                                        <span className="font-medium text-slate-100">{engine.name}</span>
                                        {isDefault && (
                                          <span className="rounded border border-cyan-500/40 bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-200">
                                            Default
                                          </span>
                                        )}
                                      </div>
                                      <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                                        {engine.urlTemplate}
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                      {!isDefault && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            void desktopBridge?.browserSetDefaultSearchEngine?.(engine.id);
                                          }}
                                          className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                                        >
                                          Set default
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingEngineId(engine.id);
                                          setEditEngineName(engine.name);
                                          setEditEngineTemplate(engine.urlTemplate);
                                          setEditEngineError(null);
                                        }}
                                        aria-label={`Edit ${engine.name}`}
                                        className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                                      >
                                        <Pencil className="h-3.5 w-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          void desktopBridge?.browserDeleteSearchEngine?.(engine.id).then((res) => {
                                            if (res.ok) {
                                              setNotice({ text: `Deleted custom search engine "${engine.name}".`, tone: 'ok' });
                                            } else if (res.error) {
                                              setNotice({ text: res.error, tone: 'rose' });
                                            }
                                          });
                                        }}
                                        aria-label={`Delete ${engine.name}`}
                                        className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        setEngineFormError(null);
                        void desktopBridge
                          ?.browserAddSearchEngine?.({
                            name: newEngineName,
                            urlTemplate: newEngineTemplate,
                          })
                          .then((res) => {
                            if (res.ok) {
                              setNewEngineName('');
                              setNewEngineTemplate('');
                              setNotice({ text: `Added custom search engine "${res.engine?.name ?? ''}".`, tone: 'ok' });
                            } else {
                              setEngineFormError(res.error || 'Invalid custom search engine.');
                            }
                          });
                      }}
                      className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-900/50 p-3.5"
                    >
                      <div className="text-xs font-medium text-slate-200">Add Custom Search Engine</div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <input
                          type="text"
                          value={newEngineName}
                          onChange={(e) => setNewEngineName(e.target.value)}
                          placeholder="Display name (e.g. Kagi, Marginalia)"
                          aria-label="New custom search engine name"
                          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                        />
                        <input
                          type="text"
                          value={newEngineTemplate}
                          onChange={(e) => setNewEngineTemplate(e.target.value)}
                          placeholder="https://example.com/search?q={query}"
                          aria-label="New custom search engine URL template"
                          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                        />
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Use <code className="font-mono text-slate-300">{'{query}'}</code> in the URL path or query string. Only public <code className="font-mono text-slate-300">http://</code> or <code className="font-mono text-slate-300">https://</code> URLs without credentials are allowed.
                      </p>
                      {engineFormError && (
                        <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                          {engineFormError}
                        </div>
                      )}
                      <button
                        type="submit"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add engine</span>
                      </button>
                    </form>
                  </div>
                );
              })()
            )}
          </section>

          <section className="space-y-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Universal Web Research
            </h2>
            <p className="text-xs text-slate-400">
              Applies equally to local Ollama and cloud models. Local models never silently switch to cloud providers if web research fails.
            </p>
            <div className="space-y-3">
              <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfg.research?.autoResearchEnabled ?? true}
                  onChange={(e) =>
                    void updateConfigPatch(
                      {
                        research: {
                          autoResearchEnabled: e.target.checked,
                          maxSources: cfg.research?.maxSources ?? 4,
                          fallbackEnabled: cfg.research?.fallbackEnabled ?? true,
                          allowBrowserFallback: cfg.research?.allowBrowserFallback ?? false,
                        },
                      },
                      ['research.autoResearchEnabled']
                    )
                  }
                  className="h-4 w-4 accent-cyan-400"
                />
                <span>Automatically run web research when a chat question needs live or external facts</span>
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfg.research?.fallbackEnabled ?? true}
                  onChange={(e) =>
                    void updateConfigPatch(
                      {
                        research: {
                          autoResearchEnabled: cfg.research?.autoResearchEnabled ?? true,
                          maxSources: cfg.research?.maxSources ?? 4,
                          fallbackEnabled: e.target.checked,
                          allowBrowserFallback: cfg.research?.allowBrowserFallback ?? false,
                        },
                      },
                      ['research.fallbackEnabled']
                    )
                  }
                  className="h-4 w-4 accent-cyan-400"
                />
                <span>Fall back to the next configured search provider on error or rate limit</span>
              </label>

              <label className="block max-w-xs space-y-1 text-xs text-slate-400">
                <span>Maximum sources retrieved per chat query (1–8)</span>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={cfg.research?.maxSources ?? 4}
                  onChange={(e) => {
                    const next = Math.max(1, Math.min(8, Math.trunc(Number(e.target.value) || 4)));
                    void updateConfigPatch(
                      {
                        research: {
                          autoResearchEnabled: cfg.research?.autoResearchEnabled ?? true,
                          maxSources: next,
                          fallbackEnabled: cfg.research?.fallbackEnabled ?? true,
                          allowBrowserFallback: cfg.research?.allowBrowserFallback ?? false,
                        },
                      },
                      ['research.maxSources']
                    );
                  }}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 tabular-nums"
                />
              </label>
            </div>
          </section>
        </div>
      )}

      {/* Desktop Application Updates */}
      {subTab === 'updates' && (
        <UpdatesPanel
          updateState={updateState}
          onStateChange={(next) => onUpdateStateChange?.(next)}
          backendHealth={backendHealth}
        />
      )}

      {/* Audit Log */}
      {subTab === 'audit' && (
        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] overflow-hidden">
          <div className="border-b border-slate-800/80 px-5 py-3.5">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Security &amp; Execution Audit Log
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
                      {new Date(entry.timestamp).toLocaleString()}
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
              Environment &amp; Repository Audit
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
              Desktop ↔ Companion Direct Protocol
            </h2>
            <p className="text-xs text-slate-300">{ARCHITECTURE_BLUEPRINT.androidProtocol.transport}</p>
            <ul className="space-y-1.5 text-xs text-slate-400 list-disc pl-4">
              {ARCHITECTURE_BLUEPRINT.androidProtocol.pairingFlow.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
