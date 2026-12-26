import React, { useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wifi,
  X,
} from 'lucide-react';
import type { ClientConfigSnapshot, SupportedLanguage } from '../shared/configTypes';
import { GlassSurface } from './ui/GlassPrimitives';
import { apiFetch } from '../utils/apiClient';

interface OnboardingWizardProps {
  snapshot: ClientConfigSnapshot;
  onCompleted: (next: ClientConfigSnapshot) => void;
  onRefreshDetection: () => Promise<void>;
}

const LANGUAGE_OPTIONS: Array<{ value: SupportedLanguage; label: string }> = [
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'pt-PT', label: 'Português (Portugal)' },
  { value: 'es-ES', label: 'Español (España)' },
  { value: 'fr-FR', label: 'Français (France)' },
];

function formatInstallModeLabel(source?: ClientConfigSnapshot['storage']['source']): string {
  switch (source) {
    case 'portable':
      return 'Portable Mode (stored next to executable)';
    case 'custom':
      return 'Custom Directory';
    case 'workspace-dev':
      return 'Developer Workspace (./data)';
    case 'env':
    case 'os-user-data':
    default:
      return 'Standard Desktop Storage';
  }
}

export function OnboardingWizard({
  snapshot,
  onCompleted,
  onRefreshDetection,
}: OnboardingWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [rescanning, setRescanning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [language, setLanguage] = useState<SupportedLanguage>(snapshot.config.language);
  const [measurementSystem, setMeasurementSystem] = useState<'metric' | 'imperial'>(
    snapshot.config.region.measurementSystem
  );
  const [ollamaUrl, setOllamaUrl] = useState(snapshot.config.ai.ollamaUrl);
  const [preferLocal, setPreferLocal] = useState(snapshot.config.ai.preferLocal);
  const [cloudEnabled, setCloudEnabled] = useState(snapshot.config.ai.cloudEnabled);
  const [hardwareAwareRouting, setHardwareAwareRouting] = useState(
    snapshot.config.ai.hardwareAwareRouting
  );
  const [lanDiscoveryAuthorized, setLanDiscoveryAuthorized] = useState(
    snapshot.config.permissions.lanDiscoveryAuthorized
  );
  const [externalIntegrationsAuthorized, setExternalIntegrationsAuthorized] = useState(
    snapshot.config.permissions.externalIntegrationsAuthorized
  );

  const hw = snapshot.hardware;
  const sw = snapshot.software;

  const handleRescan = async () => {
    setRescanning(true);
    setError(null);
    try {
      await onRefreshDetection();
    } finally {
      setRescanning(false);
    }
  };

  const submitOnboarding = async (skipped: boolean) => {
    setSubmitting(true);
    setError(null);
    try {
      const resp = await apiFetch('/api/config/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skipped,
          language,
          measurementSystem,
          ollamaUrl: ollamaUrl.trim() || snapshot.config.ai.ollamaUrl,
          preferLocal,
          cloudEnabled,
          hardwareAwareRouting,
          lanDiscoveryAuthorized: skipped ? false : lanDiscoveryAuthorized,
          externalIntegrationsAuthorized: skipped ? false : externalIntegrationsAuthorized,
        }),
      });
      const data = (await resp.json()) as ClientConfigSnapshot & { error?: string };
      if (!resp.ok) throw new Error(data.error || 'Failed to save setup configuration.');
      onCompleted(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save setup configuration.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="jarvis-setup-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-md"
    >
      <GlassSurface className="w-full max-w-3xl overflow-hidden border-sky-300/25 p-6 md:p-7">
        {/* Top bar */}
        <div className="flex items-start justify-between gap-4 border-b border-sky-200/10 pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-sky-300">
              <Sparkles className="h-3.5 w-3.5" />
              <span>Welcome to Jarvis · First-Launch Setup (Step {step} of 3)</span>
            </div>
            <h2
              id="jarvis-setup-title"
              className="mt-1 font-display text-xl font-semibold text-slate-50"
            >
              Configure Jarvis for this computer
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Jarvis runs locally without any external database. Your SQLite memory, preferences, and encrypted API keys stay on this machine. Hardware detection is read-only and you can re-run this wizard anytime from Settings.
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void submitOnboarding(true)}
            aria-label="Skip setup for now"
            className="flex items-center gap-1 rounded-xl border border-slate-700/80 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-500 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
            <span>Skip for now</span>
          </button>
        </div>

        {/* Step Indicator */}
        <div className="mt-4 grid grid-cols-3 gap-2">
          {[
            { id: 1 as const, label: '1. Detected System' },
            { id: 2 as const, label: '2. Language & AI' },
            { id: 3 as const, label: '3. Permissions' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setStep(item.id)}
              className={`rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors ${
                step === item.id
                  ? 'border-sky-400/50 bg-sky-500/15 text-sky-100'
                  : 'border-sky-200/10 bg-slate-950/35 text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="mt-4 rounded-xl border border-rose-400/30 bg-rose-950/35 px-4 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}

        {/* Step 1: Hardware & Software Detection */}
        {step === 1 && (
          <div className="mt-5 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-300">
                Detected Host Resources &amp; AI Runtimes
              </span>
              <button
                type="button"
                onClick={() => void handleRescan()}
                disabled={rescanning}
                className="flex items-center gap-1.5 rounded-lg border border-sky-200/15 bg-slate-900/60 px-3 py-1.5 text-xs text-sky-200 hover:border-sky-300/40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${rescanning ? 'animate-spin' : ''}`} />
                <span>{rescanning ? 'Scanning…' : 'Rescan Hardware'}</span>
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl border border-sky-200/10 bg-slate-950/45 p-3.5 text-xs space-y-1">
                <div className="flex items-center gap-1.5 text-slate-400">
                  <Cpu className="h-3.5 w-3.5 text-sky-300" />
                  <span>Operating System &amp; CPU</span>
                </div>
                <div className="font-medium text-slate-100">
                  {hw ? hw.os.label : snapshot.config.system.osLabel}
                </div>
                <div className="font-mono text-[11px] text-slate-400 truncate">
                  {hw ? `${hw.cpu.model} · ${hw.cpu.logicalCores} threads` : 'Scanning CPU…'}
                </div>
              </div>

              <div className="rounded-2xl border border-sky-200/10 bg-slate-950/45 p-3.5 text-xs space-y-1">
                <div className="flex items-center gap-1.5 text-slate-400">
                  <HardDrive className="h-3.5 w-3.5 text-emerald-300" />
                  <span>Memory, GPU &amp; Disk</span>
                </div>
                <div className="font-medium text-slate-100">
                  {hw
                    ? `${hw.memory.totalGb} GB RAM · ${hw.gpu.model}`
                    : 'Scanning memory & GPU…'}
                </div>
                <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {hw
                    ? `${hw.gpu.vramGb > 0 ? `${hw.gpu.vramGb} GB VRAM (${(hw.gpu.backends[0] || 'cpu').toUpperCase()})` : 'CPU-only inference'} · ${
                        hw.disk.available ? `${hw.disk.freeGb} GB free` : 'Disk N/A'
                      }`
                    : '—'}
                </div>
              </div>

              <div className="rounded-2xl border border-sky-200/10 bg-slate-950/45 p-3.5 text-xs space-y-1 sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">Installation &amp; Storage Location</span>
                  <span className="font-mono text-[11px] text-sky-300">
                    {formatInstallModeLabel(snapshot.storage.source)}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-200 truncate" title={snapshot.storage.root}>
                  {snapshot.storage.root}
                </div>
                <p className="text-[11px] text-slate-400">
                  {snapshot.storage.source === 'portable'
                    ? 'Portable mode keeps your settings, SQLite memory, and backups inside Jarvis-Data next to the executable.'
                    : 'Persistent user data survives app updates and remains untouched if you uninstall Jarvis later.'}
                </p>
              </div>

              <div className="rounded-2xl border border-sky-200/10 bg-slate-950/45 p-3.5 text-xs space-y-1.5 sm:col-span-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-400">Local AI Runtime (Ollama) &amp; Voice Readiness</span>
                  <span
                    className={`font-mono text-[11px] ${
                      sw?.ollama.serviceRunning
                        ? 'text-emerald-300'
                        : sw?.ollama.binaryInstalled
                          ? 'text-amber-300'
                          : 'text-slate-400'
                    }`}
                  >
                    {sw
                      ? sw.ollama.status === 'running'
                        ? `Running (${sw.ollama.models.length} model(s))`
                        : sw.ollama.status === 'installed_stopped'
                          ? 'Installed (daemon stopped)'
                          : 'Not installed (optional)'
                      : 'Checking…'}
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-300">
                  {sw?.ollama.guidance || 'Probing configured local Ollama endpoint…'}
                </p>
                {sw && (
                  <p className="text-[11px] text-slate-400">
                    Voice output:{' '}
                    <span className="text-slate-200">
                      {sw.voice.osTtsEngines.filter((e) => e.available).map((e) => e.label).join(', ') ||
                        'Browser/Electron Web Speech fallback'}
                    </span>
                  </p>
                )}
                {hw && (
                  <p className="text-[11px] text-sky-200/90">
                    Recommendation ({hw.aiRecommendation.tier} tier): {hw.aiRecommendation.summary}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Step 2: Language, Region & AI Preferences */}
        {step === 2 && (
          <div className="mt-5 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5 text-xs text-slate-300">
                <span>Preferred Language</span>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as SupportedLanguage)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                >
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5 text-xs text-slate-300">
                <span>Measurement Units</span>
                <select
                  value={measurementSystem}
                  onChange={(e) => setMeasurementSystem(e.target.value as 'metric' | 'imperial')}
                  className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                >
                  <option value="metric">Metric (°C, mm, GB)</option>
                  <option value="imperial">Imperial (°F, in)</option>
                </select>
              </label>

              <label className="block space-y-1.5 text-xs text-slate-300 sm:col-span-2">
                <span>Ollama Endpoint URL (leave default if local)</span>
                <input
                  type="text"
                  value={ollamaUrl}
                  onChange={(e) => setOllamaUrl(e.target.value)}
                  placeholder="http://127.0.0.1:11434"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950/60 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </label>
            </div>

            <div className="space-y-2">
              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-sky-200/10 bg-slate-950/45 px-4 py-2.5 text-xs text-slate-200">
                <span>Prefer local Ollama inference whenever capable models fit hardware</span>
                <input
                  type="checkbox"
                  checked={preferLocal}
                  onChange={(e) => setPreferLocal(e.target.checked)}
                  className="h-4 w-4 accent-sky-400"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-sky-200/10 bg-slate-950/45 px-4 py-2.5 text-xs text-slate-200">
                <span>Adapt model selection strictly to detected RAM and GPU VRAM</span>
                <input
                  type="checkbox"
                  checked={hardwareAwareRouting}
                  onChange={(e) => setHardwareAwareRouting(e.target.checked)}
                  className="h-4 w-4 accent-sky-400"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-sky-200/10 bg-slate-950/45 px-4 py-2.5 text-xs text-slate-200">
                <span>Allow optional cloud fallback (requires API key in Settings)</span>
                <input
                  type="checkbox"
                  checked={cloudEnabled}
                  onChange={(e) => setCloudEnabled(e.target.checked)}
                  className="h-4 w-4 accent-sky-400"
                />
              </label>
            </div>
            {(!sw?.ollama.serviceRunning || sw.ollama.models.length === 0) && (
              <p className="rounded-xl border border-sky-300/15 bg-slate-950/45 px-3.5 py-2.5 text-[11px] text-slate-300">
                No local Ollama model is required to launch Jarvis. You can install Ollama anytime for offline AI, or configure an optional Gemini key under Settings → API Keys &amp; Secrets.
              </p>
            )}
          </div>
        )}

        {/* Step 3: Transparent Permissions & Finish */}
        {step === 3 && (
          <div className="mt-5 space-y-3">
            <div className="rounded-2xl border border-sky-200/12 bg-slate-950/45 p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                <ShieldCheck className="h-4 w-4 text-sky-300" />
                <span>Optional Network &amp; Device Permissions</span>
              </div>
              <p className="text-xs leading-relaxed text-slate-400">
                Jarvis never scans your local network or sends data externally without permission. Choose what to enable now (you can change or revoke these anytime):
              </p>

              <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-sky-200/10 bg-slate-900/50 px-4 py-3 text-xs text-slate-200">
                <div>
                  <div className="flex items-center gap-1.5 font-medium">
                    <Wifi className="h-3.5 w-3.5 text-sky-300" />
                    <span>Authorize LAN 3D printer discovery</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Allows scanning RFC 1918 local subnets for Moonraker, OctoPrint, or Creality LAN devices.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={lanDiscoveryAuthorized}
                  onChange={(e) => setLanDiscoveryAuthorized(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-sky-400"
                />
              </label>

              <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-sky-200/10 bg-slate-900/50 px-4 py-3 text-xs text-slate-200">
                <div>
                  <div className="font-medium">Authorize external web research tools</div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Allows J.A.R.V.I.S. and J.O.C.A.S.T.A. to query public search providers when web lookup is requested.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={externalIntegrationsAuthorized}
                  onChange={(e) => setExternalIntegrationsAuthorized(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-sky-400"
                />
              </label>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="mt-6 flex items-center justify-between gap-3 border-t border-sky-200/10 pt-4">
          <div className="text-[11px] text-slate-400">
            Data root: <span className="font-mono text-slate-300">{snapshot.storage.root}</span>
          </div>
          <div className="flex items-center gap-2">
            {step > 1 && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-200 hover:text-white"
              >
                Back
              </button>
            )}
            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                className="rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                Continue
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitOnboarding(false)}
                className="flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-60"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                <span>Finish &amp; Save Profile</span>
              </button>
            )}
          </div>
        </div>
      </GlassSurface>
    </div>
  );
}
