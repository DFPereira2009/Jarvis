import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AppUpdatePrefs, AppUpdateState } from '../shared/types';
import { compareBuildParity, getEmbeddedBuildInfo, type BackendHealthInfo } from '../shared/buildInfo';

interface UpdatesPanelProps {
  updateState: AppUpdateState | null;
  onStateChange: (next: AppUpdateState) => void;
  backendHealth?: BackendHealthInfo | null;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

function modeBadge(mode: AppUpdateState['installMode']): { label: string; className: string } {
  switch (mode) {
    case 'installed':
      return {
        label: 'Installed (NSIS)',
        className: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300',
      };
    case 'portable':
      return {
        label: 'Portable (Manual updates)',
        className: 'border-amber-500/35 bg-amber-500/10 text-amber-300',
      };
    case 'development':
    default:
      return {
        label: 'Development mode',
        className: 'border-slate-600/60 bg-slate-800/60 text-slate-300',
      };
  }
}

function statusPresentation(status: AppUpdateState['status'] | undefined): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'up-to-date':
      return { label: 'Up to date', className: 'text-emerald-300' };
    case 'available':
      return { label: 'Update available', className: 'text-cyan-300' };
    case 'portable-update-available':
      return { label: 'Portable update available', className: 'text-amber-300' };
    case 'incompatible':
      return { label: 'Incompatible release', className: 'text-amber-300' };
    case 'error':
      return { label: 'Check / metadata error', className: 'text-rose-300' };
    case 'checking':
      return { label: 'Checking GitHub…', className: 'text-sky-300' };
    case 'downloading':
      return { label: 'Downloading update…', className: 'text-sky-300' };
    case 'downloaded':
      return { label: 'Ready to install', className: 'text-emerald-300' };
    case 'installing':
      return { label: 'Installing…', className: 'text-emerald-300' };
    case 'cancelled':
      return { label: 'Cancelled', className: 'text-slate-300' };
    case 'dev-disabled':
      return { label: 'Dev mode (disabled)', className: 'text-slate-400' };
    case 'idle':
    default:
      return { label: 'Not checked yet', className: 'text-slate-300' };
  }
}

export function UpdatesPanel({ updateState, onStateChange, backendHealth }: UpdatesPanelProps) {
  const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
  const [busy, setBusy] = useState(false);
  const [confirmInstall, setConfirmInstall] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(null);
  const embeddedBuild = getEmbeddedBuildInfo();
  const parity = compareBuildParity(embeddedBuild, backendHealth);

  if (!bridge) {
    return (
      <div className="max-w-3xl space-y-4">
        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-3">
          <h2 className="font-display text-base font-semibold text-slate-100">Runtime &amp; Build Parity</h2>
          <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-xs">
            <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3">
              <dt className="text-slate-400">Backend Build</dt>
              <dd className="mt-1 font-mono text-slate-100">
                v{backendHealth?.version ?? embeddedBuild.version} · {backendHealth?.buildId ?? 'unknown'}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3">
              <dt className="text-slate-400">Frontend Build</dt>
              <dd className="mt-1 font-mono text-slate-100">
                v{embeddedBuild.version} · {embeddedBuild.buildId}
              </dd>
            </div>
          </dl>
          {!parity.matched && parity.reason && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <span>{parity.reason}</span>
            </div>
          )}
        </section>
        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-3">
          <h2 className="font-display text-base font-semibold text-slate-100">Application Updates</h2>
          <p className="text-xs text-slate-400">
            In-app updates from GitHub Releases (<span className="font-mono">DFPereira2009/Jarvis</span>) are only available inside the packaged Windows desktop application.
          </p>
          <a
            href="https://github.com/DFPereira2009/Jarvis/releases"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/20"
          >
            View Releases on GitHub
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </section>
      </div>
    );
  }

  const handleCheck = async () => {
    setBusy(true);
    setFeedback(null);
    setConfirmInstall(false);
    try {
      const res = await bridge.checkForUpdates();
      if (res.state) onStateChange(res.state);
      if (!res.ok && res.error) {
        setFeedback({ text: res.error, tone: 'amber' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await bridge.downloadUpdate();
      if (res.state) onStateChange(res.state);
      if (!res.ok && res.error) {
        setFeedback({ text: res.error, tone: 'rose' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    const res = await bridge.cancelUpdateDownload();
    if (res.state) onStateChange(res.state);
    setFeedback({ text: 'Update download cancelled safely.', tone: 'ok' });
  };

  const handleInstall = async () => {
    const res = await bridge.installUpdate(true);
    if (res.state) onStateChange(res.state);
    setConfirmInstall(false);
    if (!res.ok && res.error) {
      setFeedback({ text: res.error, tone: 'rose' });
    }
  };

  const handleUpdatePrefs = async (patch: Partial<AppUpdatePrefs>) => {
    const res = await bridge.setUpdatePrefs(patch);
    if (res.state) onStateChange(res.state);
    if (!res.ok && res.error) {
      setFeedback({ text: res.error, tone: 'rose' });
    }
  };

  const handleOpenRelease = async (url: string) => {
    const res = await bridge.openReleasePage(url);
    if (!res.ok && res.error) {
      setFeedback({ text: res.error, tone: 'amber' });
    }
  };

  const st = updateState;
  const badge = modeBadge(st?.installMode ?? 'development');
  const statusInfo = statusPresentation(st?.status);
  const installedBuildId = st?.currentBuildId ?? embeddedBuild.buildId;
  const isChecking = st?.status === 'checking' || busy;
  const isDownloading = st?.status === 'downloading';

  return (
    <div className="max-w-3xl space-y-5">
      {st?.justUpdatedFrom && (
        <div className="flex items-center gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-950/25 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
          <span>
            Jarvis updated successfully from <strong className="font-mono">v{st.justUpdatedFrom}</strong> to{' '}
            <strong className="font-mono">v{st.currentVersion}</strong>. Your settings, memory, conversations, and encrypted keys were preserved.
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
            feedback.tone === 'rose'
              ? 'border-rose-500/35 bg-rose-950/25 text-rose-200'
              : feedback.tone === 'amber'
                ? 'border-amber-500/35 bg-amber-950/25 text-amber-200'
                : 'border-emerald-500/35 bg-emerald-950/25 text-emerald-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-slate-300 hover:text-white">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Desktop Application Updates
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Source: <span className="font-mono text-slate-300">github.com/{st?.repository ?? 'DFPereira2009/Jarvis'}</span> (HTTPS · No embedded tokens · User-authorized restarts only)
            </p>
          </div>
          <span className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] ${badge.className}`}>
            {badge.label}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3">
            <div className="text-slate-400">Installed Version</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
              v{st?.currentVersion ?? embeddedBuild.version}
            </div>
            <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400" title={installedBuildId}>
              Build {installedBuildId}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3">
            <div className="text-slate-400">Latest GitHub Release</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-100">
              {st?.latestRelease ? `v${st.latestRelease.version}` : '—'}
            </div>
            <div
              className="mt-0.5 truncate font-mono text-[10px] text-slate-400"
              title={st?.latestRelease?.buildId ?? undefined}
            >
              {st?.latestRelease
                ? st.latestRelease.buildId
                  ? `Build ${st.latestRelease.buildId}`
                  : 'Build ID not published'
                : 'Check for releases'}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3">
            <div className="text-slate-400">Status</div>
            <div className={`mt-1 font-mono text-xs font-semibold ${statusInfo.className}`}>
              {statusInfo.label}
            </div>
            {st?.versionComparison && st.versionComparison !== 'none' && (
              <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                {st.versionComparison === 'newer'
                  ? 'Newer release ready'
                  : st.versionComparison === 'older-remote'
                    ? 'Local newer than tag'
                    : st.buildComparison === 'different'
                      ? 'Same SemVer · build differs'
                      : 'SemVer matched'}
              </div>
            )}
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3">
            <div className="text-slate-400">Last Checked</div>
            <div className="mt-1 font-mono text-xs text-slate-200 tabular-nums">
              {st?.lastCheckedAt ? new Date(st.lastCheckedAt).toLocaleString('pt-PT') : 'Never'}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
          <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3">
            <div className="text-slate-400">Running Backend Build</div>
            <div className="mt-1 font-mono text-xs text-slate-200">
              v{backendHealth?.version ?? '—'} · {backendHealth?.buildId ?? 'unknown'}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-400">
              {backendHealth?.builtAt ? new Date(backendHealth.builtAt).toLocaleString('pt-PT') : '—'}
              {backendHealth?.runtimeMode ? ` · ${backendHealth.runtimeMode}` : ''}
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3">
            <div className="text-slate-400">Frontend Bundle Build</div>
            <div className="mt-1 font-mono text-xs text-slate-200">
              v{embeddedBuild.version} · {embeddedBuild.buildId}
            </div>
            <div className="mt-0.5 font-mono text-[10px] text-slate-400">
              {new Date(embeddedBuild.builtAt).toLocaleString('pt-PT')}
            </div>
          </div>
        </div>

        {!parity.matched && parity.reason && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-2.5 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <span>{parity.reason}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isChecking || isDownloading || st?.status === 'dev-disabled'}
            onClick={() => void handleCheck()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
          >
            {isChecking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Check for Updates
          </button>

          {st?.status === 'available' && st.canAutoInstall && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDownload()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/45 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Download v{st.latestRelease?.version}
            </button>
          )}

          {isDownloading && (
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 px-3.5 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/25"
            >
              Cancel Download
            </button>
          )}

          {st?.status === 'downloaded' && st.integrityVerified && !confirmInstall && (
            <button
              type="button"
              onClick={() => setConfirmInstall(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Install &amp; Restart…
            </button>
          )}
        </div>

        {confirmInstall && (
          <div className="space-y-2.5 rounded-xl border border-amber-500/40 bg-amber-950/25 p-4 text-xs">
            <div className="flex items-start gap-2 text-amber-100">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <div>
                <strong>Authorize restart to install v{st?.latestRelease?.version}?</strong>
                <p className="mt-1 text-amber-200/85">
                  Jarvis will close cleanly, run the verified NSIS installer, preserve your configuration, memory, conversations, and encrypted credentials, and restart.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleInstall()}
                className="rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                Confirm Install &amp; Restart
              </button>
              <button
                type="button"
                onClick={() => setConfirmInstall(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
              >
                Not now
              </button>
            </div>
          </div>
        )}

        {isDownloading && st?.progress && (
          <div className="space-y-1.5 rounded-lg border border-sky-400/25 bg-sky-950/20 p-3 text-xs">
            <div className="flex items-center justify-between font-mono text-[11px] text-sky-200">
              <span>Downloading update… {st.progress.percent}%</span>
              <span>
                {formatBytes(st.progress.transferredBytes)} / {formatBytes(st.progress.totalBytes)}
              </span>
            </div>
            <progress
              max={100}
              value={Math.max(1, Math.min(100, st.progress.percent))}
              aria-label="Update download progress"
              className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800 accent-sky-400"
            />
          </div>
        )}

        {st?.error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-950/20 p-3 text-xs text-rose-200">
            <div>{st.error}</div>
            {st.recoveryHint && <div className="mt-1 text-rose-300/80">{st.recoveryHint}</div>}
          </div>
        )}

        {!st?.error && st?.recoveryHint && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-950/15 p-3 text-xs text-amber-200">
            {st.recoveryHint}
          </div>
        )}

        {st?.latestRelease && (
          <div className="space-y-2 rounded-xl border border-slate-800 bg-[#06090F] p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-100">{st.latestRelease.name}</span>
                <span className="font-mono text-slate-400">({st.latestRelease.tag})</span>
                {st.latestRelease.prerelease && (
                  <span className="rounded border border-amber-400/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                    Pre-release
                  </span>
                )}
                {st.latestRelease.compatible === false && (
                  <span className="rounded border border-rose-400/35 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10px] text-rose-300">
                    Incompatible
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handleOpenRelease(st.latestRelease!.htmlUrl)}
                className="inline-flex items-center gap-1 text-sky-300 hover:underline"
              >
                Open on GitHub
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
            <div className="font-mono text-[11px] text-slate-400">
              {st.latestRelease.publishedAt
                ? `Published ${new Date(st.latestRelease.publishedAt).toLocaleDateString('pt-PT')}`
                : 'Release date unavailable'}
              {st.latestRelease.buildId ? ` · Build ${st.latestRelease.buildId}` : ''}
              {st.latestRelease.installerAssetName &&
                ` · ${st.latestRelease.installerAssetName} (${formatBytes(st.latestRelease.installerAssetSize)})`}
              {st.latestRelease.hasChecksumFile ? ' · SHA-256 verified' : ''}
              {st.latestRelease.hasUpdaterMetadata ? ' · latest.yml present' : ''}
              {st.latestRelease.missingMetadata ? ' · Metadata incomplete' : ''}
            </div>
            {st.latestRelease.compatibilityReason && (
              <div className="rounded border border-amber-500/30 bg-amber-950/20 px-2.5 py-1.5 text-[11px] text-amber-200">
                {st.latestRelease.compatibilityReason}
              </div>
            )}
            {st.latestRelease.releaseNotes && (
              <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-800/80 bg-slate-950/70 p-3 font-sans text-xs leading-relaxed text-slate-300">
                {st.latestRelease.releaseNotes}
              </pre>
            )}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-3 text-xs">
        <h3 className="font-display text-sm font-semibold text-slate-100">
          Background Check Preferences
        </h3>
        <label className="flex items-center gap-2 text-slate-300">
          <input
            type="checkbox"
            checked={Boolean(st?.prefs.autoCheckEnabled)}
            disabled={st?.status === 'dev-disabled'}
            onChange={(e) => void handleUpdatePrefs({ autoCheckEnabled: e.target.checked })}
            className="accent-cyan-400"
          />
          Automatically check GitHub Releases in the background (never downloads or installs without approval)
        </label>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-slate-400">
            Check interval
            <select
              value={st?.prefs.checkIntervalHours ?? 24}
              disabled={st?.status === 'dev-disabled' || !st?.prefs.autoCheckEnabled}
              onChange={(e) => void handleUpdatePrefs({ checkIntervalHours: Number(e.target.value) })}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
            >
              <option value={6}>Every 6 hours</option>
              <option value={12}>Every 12 hours</option>
              <option value={24}>Daily</option>
              <option value={72}>Every 3 days</option>
              <option value={168}>Weekly</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-slate-400">
            <input
              type="checkbox"
              checked={Boolean(st?.prefs.allowPrerelease)}
              disabled={st?.status === 'dev-disabled'}
              onChange={(e) => void handleUpdatePrefs({ allowPrerelease: e.target.checked })}
              className="accent-amber-400"
            />
            Include pre-releases
          </label>
        </div>
      </section>
    </div>
  );
}
