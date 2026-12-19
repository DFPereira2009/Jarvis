import React, { useEffect, useState } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  Loader2,
  Lock,
  Plug,
  PlugZap,
  Plus,
  Printer,
  Radar,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Unplug,
  WifiOff,
} from 'lucide-react';
import type {
  DiscoveredPrinter,
  PrinterConnectionState,
  PrinterRuntimeSnapshot,
} from '../shared/types';
import { PrinterTempChart } from './PrinterTempChart';
import { GlassSurface, ProgressRail, SectionHeader } from './ui/GlassPrimitives';

interface PrintersViewProps {
  printers: PrinterRuntimeSnapshot[];
  onPrintersChange: (next: PrinterRuntimeSnapshot[]) => void;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return 'Unavailable';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

function connectionMeta(state: PrinterConnectionState): {
  label: string;
  className: string;
  icon: React.ComponentType<{ className?: string }>;
} {
  switch (state) {
    case 'connected':
      return { label: 'Connected', className: 'text-emerald-300', icon: CheckCircle2 };
    case 'connecting':
      return { label: 'Connecting', className: 'text-sky-300', icon: Loader2 };
    case 'reconnecting':
      return { label: 'Reconnecting', className: 'text-amber-300', icon: RefreshCw };
    case 'error':
      return { label: 'Error', className: 'text-rose-300', icon: WifiOff };
    default:
      return { label: 'Disconnected', className: 'text-slate-400', icon: Unplug };
  }
}

export function PrintersView({ printers, onPrintersChange }: PrintersViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(printers[0]?.profile.id ?? null);
  const [scanning, setScanning] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredPrinter[]>([]);
  const [scannedSubnets, setScannedSubnets] = useState<string[] | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(
    null
  );

  // Manual IP form fields
  const [host, setHost] = useState('');
  const [name, setName] = useState('Ender 3 V3 KE');
  const [httpPort, setHttpPort] = useState('80');
  const [wsPort, setWsPort] = useState('9999');
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [cameraUrl, setCameraUrl] = useState('');

  // Camera stream state
  const [cameraNonce, setCameraNonce] = useState(0);
  const [cameraError, setCameraError] = useState(false);

  useEffect(() => {
    if (printers.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !printers.some((p) => p.profile.id === selectedId)) {
      setSelectedId(printers[0].profile.id);
    }
  }, [printers, selectedId]);

  useEffect(() => {
    setCameraError(false);
  }, [selectedId, cameraNonce]);

  const active = printers.find((p) => p.profile.id === selectedId) ?? null;

  const refreshPrinters = async () => {
    try {
      const resp = await fetch('/api/printers');
      if (resp.ok) {
        const data = (await resp.json()) as { printers: PrinterRuntimeSnapshot[] };
        onPrintersChange(data.printers);
      }
    } catch {
      // Transient fetch error
    }
  };

  useEffect(() => {
    void refreshPrinters();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleScanLan = async () => {
    if (scanning) return;
    setScanning(true);
    setFeedback(null);
    try {
      const resp = await fetch('/api/printers/discover', { method: 'POST' });
      const data = (await resp.json()) as {
        subnetsScanned?: string[];
        printers?: DiscoveredPrinter[];
        error?: string;
      };
      if (!resp.ok) throw new Error(data.error || 'LAN scan failed.');
      const found = data.printers ?? [];
      setDiscovered(found);
      setScannedSubnets(data.subnetsScanned ?? []);
      setFeedback({
        text:
          found.length > 0
            ? `Found ${found.length} printer${found.length === 1 ? '' : 's'} on your local network.`
            : (data.subnetsScanned ?? []).length === 0
              ? 'No private LAN IPv4 interface detected on this host. Use manual IP entry on your Windows host.'
              : `Scanned ${(data.subnetsScanned ?? []).join(', ')}.* — no Creality stock printer answered on port 9999.`,
        tone: found.length > 0 ? 'ok' : 'amber',
      });
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Unable to scan local network.',
        tone: 'rose',
      });
    } finally {
      setScanning(false);
    }
  };

  const handleAddPrinter = async (payload: {
    name?: string;
    host: string;
    httpPort: number;
    wsPort: number;
    cameraEnabled: boolean;
    cameraUrl?: string;
  }) => {
    setBusyId('add');
    setFeedback(null);
    try {
      const resp = await fetch('/api/printers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'creality-stock', ...payload }),
      });
      const data = (await resp.json()) as {
        printer?: PrinterRuntimeSnapshot;
        printers?: PrinterRuntimeSnapshot[];
        error?: string;
      };
      if (!resp.ok) throw new Error(data.error || 'Unable to add printer.');
      if (data.printers) onPrintersChange(data.printers);
      if (data.printer) setSelectedId(data.printer.profile.id);
      setShowAddForm(false);
      setHost('');
      setCameraUrl('');
      setFeedback({
        text: `Added ${data.printer?.profile.name ?? payload.host} in read-only Phase 1 mode.`,
        tone: 'ok',
      });
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Could not add printer.',
        tone: 'rose',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitManual = async (event: React.FormEvent) => {
    event.preventDefault();
    await handleAddPrinter({
      name: name.trim() || 'Ender 3 V3 KE',
      host: host.trim(),
      httpPort: Number(httpPort) || 80,
      wsPort: Number(wsPort) || 9999,
      cameraEnabled,
      cameraUrl: cameraEnabled && cameraUrl.trim() ? cameraUrl.trim() : undefined,
    });
  };

  const handleToggleConnection = async (snapshot: PrinterRuntimeSnapshot) => {
    const id = snapshot.profile.id;
    const isActive =
      snapshot.telemetry.connectionState === 'connected' ||
      snapshot.telemetry.connectionState === 'connecting' ||
      snapshot.telemetry.connectionState === 'reconnecting';
    setBusyId(id);
    setFeedback(null);
    try {
      const resp = await fetch(`/api/printers/${encodeURIComponent(id)}/${isActive ? 'disconnect' : 'connect'}`, {
        method: 'POST',
      });
      const data = (await resp.json()) as {
        printers?: PrinterRuntimeSnapshot[];
        error?: string;
      };
      if (!resp.ok) throw new Error(data.error || 'Connection action failed.');
      if (data.printers) onPrintersChange(data.printers);
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Failed to toggle connection.',
        tone: 'rose',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleCamera = async (snapshot: PrinterRuntimeSnapshot) => {
    const id = snapshot.profile.id;
    setBusyId(`cam:${id}`);
    setFeedback(null);
    try {
      const nextEnabled = !snapshot.profile.cameraEnabled;
      const resp = await fetch(`/api/printers/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cameraEnabled: nextEnabled,
          cameraUrl: nextEnabled
            ? snapshot.profile.cameraUrl || `http://${snapshot.profile.host}:8080/?action=stream`
            : undefined,
        }),
      });
      const data = (await resp.json()) as {
        printers?: PrinterRuntimeSnapshot[];
        error?: string;
      };
      if (!resp.ok) throw new Error(data.error || 'Failed to update camera setting.');
      if (data.printers) onPrintersChange(data.printers);
      setCameraError(false);
      setCameraNonce((n) => n + 1);
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Could not update camera setting.',
        tone: 'rose',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemovePrinter = async (id: string) => {
    setBusyId(`del:${id}`);
    setFeedback(null);
    try {
      const resp = await fetch(`/api/printers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = (await resp.json()) as { printers?: PrinterRuntimeSnapshot[]; error?: string };
      if (!resp.ok) throw new Error(data.error || 'Failed to remove printer.');
      if (data.printers) onPrintersChange(data.printers);
      setFeedback({ text: 'Printer removed.', tone: 'ok' });
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Could not remove printer.',
        tone: 'rose',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-medium text-sky-300">
            <Lock className="h-3.5 w-3.5" />
            <span>Phase 1 · Read-only telemetry</span>
          </div>
          <h1 className="font-display text-2xl font-semibold text-slate-50">3D Printers</h1>
          <p className="text-sm text-slate-400">
            Creality Ender 3 V3 KE stock firmware over local network — no root required.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleScanLan()}
            disabled={scanning}
            className="flex items-center gap-1.5 rounded-xl border border-sky-200/18 bg-slate-900/55 px-3.5 py-2 text-xs font-medium text-slate-100 transition-colors hover:border-sky-300/45 hover:text-white disabled:opacity-60"
          >
            {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" /> : <Radar className="h-3.5 w-3.5 text-sky-300" />}
            <span>{scanning ? 'Scanning LAN…' : 'Scan Local Network'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Connect by IP</span>
          </button>
        </div>
      </div>

      {/* Unauthenticated LAN Security Notice */}
      <GlassSurface as="div" tone="amber" className="flex items-start gap-3 px-4 py-3">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
        <div className="text-xs leading-relaxed text-amber-100/90">
          <strong className="font-semibold text-amber-100">Trusted local network only:</strong>{' '}
          Creality stock firmware (HTTP port 80 and WebSocket port 9999) does not provide authentication or encryption. Do not forward printer ports to the internet. Jarvis stores no credentials and restricts connections strictly to private IPv4 LAN addresses.
        </div>
      </GlassSurface>

      {feedback && (
        <div
          className={`rounded-2xl border px-4 py-2.5 text-xs ${
            feedback.tone === 'ok'
              ? 'border-emerald-400/25 bg-emerald-950/35 text-emerald-200'
              : feedback.tone === 'amber'
                ? 'border-amber-400/30 bg-amber-950/35 text-amber-200'
                : 'border-rose-400/30 bg-rose-950/35 text-rose-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Manual IP Configuration Form */}
      {showAddForm && (
        <GlassSurface className="p-5">
          <SectionHeader
            title="Add Creality Ender 3 V3 KE by LAN IP"
            meta="RFC 1918 private IPv4 only"
          />
          <form onSubmit={(e) => void handleSubmitManual(e)} className="mt-4 grid gap-4 md:grid-cols-6">
            <label className="space-y-1.5 md:col-span-2">
              <span className="text-xs text-slate-300">Printer name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ender 3 V3 KE"
                className="w-full border px-3 py-2 text-sm text-slate-100"
              />
            </label>
            <label className="space-y-1.5 md:col-span-2">
              <span className="text-xs text-slate-300">Local IPv4 address</span>
              <input
                type="text"
                required
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="192.168.1.120"
                className="w-full border px-3 py-2 font-mono text-sm text-slate-100"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-xs text-slate-300">HTTP port</span>
              <input
                type="number"
                value={httpPort}
                onChange={(e) => setHttpPort(e.target.value)}
                className="w-full border px-3 py-2 font-mono text-sm text-slate-100 tabular-nums"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-xs text-slate-300">WS port</span>
              <input
                type="number"
                value={wsPort}
                onChange={(e) => setWsPort(e.target.value)}
                className="w-full border px-3 py-2 font-mono text-sm text-slate-100 tabular-nums"
              />
            </label>

            <div className="flex flex-wrap items-center gap-4 md:col-span-6">
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={cameraEnabled}
                  onChange={(e) => setCameraEnabled(e.target.checked)}
                  className="h-4 w-4 rounded accent-sky-400"
                />
                <span>Enable optional Nebula camera stream (port 8080)</span>
              </label>

              {cameraEnabled && (
                <input
                  type="text"
                  value={cameraUrl}
                  onChange={(e) => setCameraUrl(e.target.value)}
                  placeholder={`http://${host.trim() || '192.168.1.120'}:8080/?action=stream`}
                  className="min-w-[260px] flex-1 border px-3 py-1.5 font-mono text-xs text-slate-100"
                />
              )}
            </div>

            <div className="flex items-center justify-end gap-2 md:col-span-6">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="rounded-xl border border-slate-700/80 px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyId === 'add'}
                className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60"
              >
                {busyId === 'add' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plug className="h-3.5 w-3.5" />}
                <span>Add &amp; Connect</span>
              </button>
            </div>
          </form>
        </GlassSurface>
      )}

      {/* Discovered Printers */}
      {discovered.length > 0 && (
        <GlassSurface className="space-y-3 p-5">
          <SectionHeader
            title="Discovered on local network"
            meta={scannedSubnets ? `${scannedSubnets.join(', ')}.*` : undefined}
          />
          <div className="grid gap-3 md:grid-cols-2">
            {discovered.map((item) => {
              const alreadyAdded = printers.some(
                (p) => p.profile.host === item.host && p.profile.wsPort === item.wsPort
              );
              return (
                <div
                  key={`${item.host}:${item.wsPort}`}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-sky-200/12 bg-slate-950/40 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-slate-100">
                      {item.model || 'Creality Printer'}
                    </div>
                    <div className="mt-0.5 font-mono text-xs text-slate-400 tabular-nums">
                      {item.host}:{item.wsPort}
                      {item.firmwareVersion ? ` · FW ${item.firmwareVersion}` : ''}
                      {item.cameraLikelyAvailable ? ' · Camera port 8080 open' : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={alreadyAdded || busyId === 'add'}
                    onClick={() =>
                      void handleAddPrinter({
                        name: item.model || `Ender 3 V3 KE (${item.host})`,
                        host: item.host,
                        httpPort: item.httpPort,
                        wsPort: item.wsPort,
                        cameraEnabled: item.cameraLikelyAvailable,
                      })
                    }
                    className="shrink-0 rounded-xl bg-sky-500/90 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                  >
                    {alreadyAdded ? 'Added' : 'Add & Connect'}
                  </button>
                </div>
              );
            })}
          </div>
        </GlassSurface>
      )}

      {/* Empty State — Zero Fake Printer Data */}
      {printers.length === 0 ? (
        <GlassSurface className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-300/20 bg-sky-500/10 text-sky-300">
            <Printer className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-100">
            No printer connected
          </h2>
          <p className="mt-1.5 max-w-md text-sm text-slate-400">
            Scan your local Wi-Fi network or enter your Ender 3 V3 KE&apos;s private IPv4 address to stream real temperatures, job progress, and optional Nebula camera video. No data is simulated.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleScanLan()}
              disabled={scanning}
              className="flex items-center gap-1.5 rounded-xl border border-sky-200/18 bg-slate-900/60 px-4 py-2 text-xs font-medium text-slate-100 hover:border-sky-300/45"
            >
              <Radar className="h-3.5 w-3.5 text-sky-300" />
              <span>Scan Local Network</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Enter Printer IP</span>
            </button>
          </div>
        </GlassSurface>
      ) : (
        <>
          {/* Configured Printer Selector (only when >1 printer) */}
          {printers.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {printers.map((item) => {
                const isSelected = item.profile.id === active?.profile.id;
                const meta = connectionMeta(item.telemetry.connectionState);
                const StatusIcon = meta.icon;
                return (
                  <button
                    key={item.profile.id}
                    type="button"
                    onClick={() => setSelectedId(item.profile.id)}
                    className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors ${
                      isSelected
                        ? 'border-sky-400/45 bg-sky-500/15 text-sky-100'
                        : 'border-sky-200/12 bg-slate-900/45 text-slate-300 hover:text-white'
                    }`}
                  >
                    <StatusIcon className={`h-3.5 w-3.5 ${meta.className}`} />
                    <span>{item.profile.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Active Printer Split Telemetry Console */}
          {active && (() => {
            const { profile, telemetry } = active;
            const meta = connectionMeta(telemetry.connectionState);
            const StatusIcon = meta.icon;
            const isLiveOrTrying =
              telemetry.connectionState === 'connected' ||
              telemetry.connectionState === 'connecting' ||
              telemetry.connectionState === 'reconnecting';

            return (
              <div className="grid gap-5 lg:grid-cols-12">
                {/* Left: Temperatures, Live Curve, Active Job */}
                <div className="space-y-5 lg:col-span-8">
                  <GlassSurface className="space-y-5 p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h2 className="font-display text-lg font-semibold text-slate-50">
                            {profile.name}
                          </h2>
                          <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${meta.className}`}>
                            <StatusIcon
                              className={`h-3.5 w-3.5 ${
                                telemetry.connectionState === 'connecting' ||
                                telemetry.connectionState === 'reconnecting'
                                  ? 'animate-spin'
                                  : ''
                              }`}
                            />
                            <span>{meta.label}</span>
                          </span>
                        </div>
                        <p className="font-mono text-xs text-slate-400 tabular-nums">
                          {profile.host}:{profile.wsPort} · HTTP :{profile.httpPort}
                          {telemetry.lastUpdatedAt
                            ? ` · Last sample ${new Date(telemetry.lastUpdatedAt).toLocaleTimeString('pt-PT')}`
                            : ' · Waiting for live telemetry'}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busyId === profile.id}
                          onClick={() => void handleToggleConnection(active)}
                          className="flex items-center gap-1.5 rounded-xl border border-sky-200/18 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-sky-300/45 disabled:opacity-60"
                        >
                          {isLiveOrTrying ? (
                            <Unplug className="h-3.5 w-3.5 text-amber-300" />
                          ) : (
                            <PlugZap className="h-3.5 w-3.5 text-emerald-300" />
                          )}
                          <span>{isLiveOrTrying ? 'Disconnect' : 'Reconnect'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyId === `del:${profile.id}`}
                          onClick={() => void handleRemovePrinter(profile.id)}
                          aria-label={`Remove ${profile.name}`}
                          className="flex items-center justify-center rounded-xl border border-rose-400/20 bg-rose-950/25 p-1.5 text-rose-300 hover:border-rose-400/45 hover:text-rose-200"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {telemetry.errorMessage && (
                      <div className="rounded-xl border border-rose-400/25 bg-rose-950/30 px-3.5 py-2 text-xs text-rose-200">
                        {telemetry.errorMessage}
                      </div>
                    )}

                    {/* Primary Thermal Readouts */}
                    <div className="grid gap-4 border-y border-sky-200/10 py-4 sm:grid-cols-3">
                      <div>
                        <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-slate-400">
                          Nozzle
                        </div>
                        <div className="mt-1 flex items-baseline gap-1 font-mono tabular-nums">
                          <span className="text-3xl font-semibold text-sky-300">
                            {telemetry.nozzleTempC !== null ? telemetry.nozzleTempC.toFixed(1) : '—'}
                          </span>
                          <span className="text-sm text-slate-400">°C</span>
                        </div>
                        <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                          Target:{' '}
                          {telemetry.nozzleTargetC !== null ? `${telemetry.nozzleTargetC.toFixed(0)} °C` : 'Unavailable'}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-slate-400">
                          Heated Bed
                        </div>
                        <div className="mt-1 flex items-baseline gap-1 font-mono tabular-nums">
                          <span className="text-3xl font-semibold text-amber-300">
                            {telemetry.bedTempC !== null ? telemetry.bedTempC.toFixed(1) : '—'}
                          </span>
                          <span className="text-sm text-slate-400">°C</span>
                        </div>
                        <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                          Target:{' '}
                          {telemetry.bedTargetC !== null ? `${telemetry.bedTargetC.toFixed(0)} °C` : 'Unavailable'}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-slate-400">
                          Print State
                        </div>
                        <div className="mt-1 font-display text-2xl font-semibold capitalize text-slate-100">
                          {telemetry.jobState}
                        </div>
                        <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                          Fan:{' '}
                          {telemetry.fanSpeedPct !== null ? `${telemetry.fanSpeedPct}%` : 'Unavailable'}
                        </div>
                      </div>
                    </div>

                    {/* Dual-Channel Live Temperature Chart */}
                    <PrinterTempChart samples={telemetry.samples} />
                  </GlassSurface>

                  {/* Active Print Job Telemetry */}
                  <GlassSurface className="space-y-4 p-5">
                    <SectionHeader
                      title="Active Print Job"
                      meta={
                        telemetry.progressPct !== null ? `${telemetry.progressPct}%` : 'No active job'
                      }
                    />
                    <ProgressRail value={telemetry.progressPct ?? 0} tone="cyan" />
                    <div className="grid gap-4 text-xs sm:grid-cols-4">
                      <div>
                        <div className="text-slate-400">File</div>
                        <div className="mt-1 truncate font-mono text-slate-100">
                          {telemetry.fileName || 'Unavailable'}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Remaining ETA</div>
                        <div className="mt-1 font-mono text-slate-100 tabular-nums">
                          {formatDuration(telemetry.remainingSec)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Elapsed</div>
                        <div className="mt-1 font-mono text-slate-100 tabular-nums">
                          {formatDuration(telemetry.elapsedSec)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-400">Layer</div>
                        <div className="mt-1 font-mono text-slate-100 tabular-nums">
                          {telemetry.currentLayer !== null
                            ? `${telemetry.currentLayer}${telemetry.totalLayers !== null ? ` / ${telemetry.totalLayers}` : ''}`
                            : 'Unavailable'}
                        </div>
                      </div>
                    </div>
                  </GlassSurface>
                </div>

                {/* Right: Optional Nebula Camera + Device Details + Phase 2 Notice */}
                <div className="space-y-5 lg:col-span-4">
                  <GlassSurface className="space-y-3 p-5">
                    <SectionHeader
                      title="Nebula Camera"
                      action={
                        <button
                          type="button"
                          disabled={busyId === `cam:${profile.id}`}
                          onClick={() => void handleToggleCamera(active)}
                          className="text-xs font-medium text-sky-300 hover:text-sky-200 disabled:opacity-50"
                        >
                          {profile.cameraEnabled ? 'Disable' : 'Enable'}
                        </button>
                      }
                    />

                    {!profile.cameraEnabled ? (
                      <div className="flex aspect-video flex-col items-center justify-center rounded-2xl border border-sky-200/10 bg-slate-950/45 px-4 text-center">
                        <CameraOff className="h-6 w-6 text-slate-500" />
                        <p className="mt-2 text-xs text-slate-400">
                          Optional camera stream is disabled for this printer.
                        </p>
                      </div>
                    ) : cameraError ? (
                      <div className="flex aspect-video flex-col items-center justify-center rounded-2xl border border-amber-400/20 bg-slate-950/50 px-4 text-center">
                        <Camera className="h-6 w-6 text-amber-300/80" />
                        <p className="mt-2 text-xs text-slate-300">
                          Nebula camera stream unavailable
                        </p>
                        <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                          {profile.cameraUrl}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setCameraError(false);
                            setCameraNonce((n) => n + 1);
                          }}
                          className="mt-3 flex items-center gap-1.5 rounded-xl border border-sky-200/18 px-3 py-1.5 text-xs text-sky-200 hover:border-sky-300/45"
                        >
                          <RefreshCw className="h-3 w-3" />
                          <span>Retry stream</span>
                        </button>
                      </div>
                    ) : (
                      <div className="overflow-hidden rounded-2xl border border-sky-200/15 bg-black">
                        <img
                          key={`${profile.id}-${cameraNonce}`}
                          src={`/api/printers/${encodeURIComponent(profile.id)}/camera?t=${cameraNonce}`}
                          alt={`${profile.name} Nebula camera live view`}
                          referrerPolicy="no-referrer"
                          onError={() => setCameraError(true)}
                          className="aspect-video w-full object-cover"
                        />
                      </div>
                    )}
                  </GlassSurface>

                  <GlassSurface className="space-y-3 p-5">
                    <SectionHeader title="Device Details" meta="creality-stock" />
                    <dl className="divide-y divide-sky-200/8 text-xs">
                      <div className="flex justify-between gap-2 py-2">
                        <dt className="text-slate-400">Model</dt>
                        <dd className="font-mono text-slate-100">
                          {telemetry.model || 'Unavailable'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2 py-2">
                        <dt className="text-slate-400">Firmware</dt>
                        <dd className="font-mono text-slate-100">
                          {telemetry.firmwareVersion || 'Unavailable'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2 py-2">
                        <dt className="text-slate-400">Endpoint</dt>
                        <dd className="font-mono text-slate-100 tabular-nums">
                          {profile.host}:{profile.wsPort}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2 py-2">
                        <dt className="text-slate-400">Control mode</dt>
                        <dd className="font-medium text-emerald-300">Read-only (Phase 1)</dd>
                      </div>
                    </dl>
                  </GlassSurface>

                  <GlassSurface tone="subtle" className="space-y-2 p-5">
                    <SectionHeader title="Phase 2 Print Management" meta="Locked" />
                    <p className="text-xs leading-relaxed text-slate-400">
                      Job start, pause, resume, cancel, OrcaSlicer G-code upload, print history, and filament inventory are reserved behind the provider-independent adapter with Level 2 confirmation gates. Arbitrary G-code execution is permanently disabled.
                    </p>
                  </GlassSurface>
                </div>
              </div>
            );
          })()}
        </>
      )}
    </div>
  );
}
