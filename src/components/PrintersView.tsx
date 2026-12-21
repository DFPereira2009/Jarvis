import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  FileCode2,
  Loader2,
  Lock,
  OctagonAlert,
  Pause,
  Play,
  Plug,
  PlugZap,
  Plus,
  Printer,
  Radar,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Square,
  Terminal,
  Trash2,
  Unplug,
  WifiOff,
} from 'lucide-react';
import type { PrinterProtocolInfo } from '../shared/configTypes';
import type {
  CapabilitySupportStatus,
  DiscoveredPrinter,
  PrinterCapabilityDescriptor,
  PrinterConnectionState,
  PrinterDeviceLogEntry,
  PrinterFileEntry,
  PrinterProviderId,
  PrinterRuntimeSnapshot,
  PrinterWriteCommand,
} from '../shared/types';
import { PrinterTempChart } from './PrinterTempChart';
import { GlassSurface, ProgressRail, SectionHeader } from './ui/GlassPrimitives';
import { apiFetch } from '../utils/apiClient';

interface PrintersViewProps {
  printers: PrinterRuntimeSnapshot[];
  protocols: PrinterProtocolInfo[];
  lanAuthorized: boolean;
  onPrintersChange: (next: PrinterRuntimeSnapshot[]) => void;
  onConfigRefresh?: () => Promise<void>;
}

const CAPABILITY_LABELS: Record<keyof PrinterCapabilityDescriptor, string> = {
  statusMonitoring: 'Live Status',
  temperatureMonitoring: 'Nozzle & Bed Temps',
  printProgress: 'Print Progress',
  fileManagement: 'G-code File List',
  printControl: 'Job Start / Pause / Cancel',
  motionControl: 'Axis Homing',
  heaterControl: 'Heater Targets',
  fanControl: 'Cooling Fan',
  cameraSupport: 'Camera Stream',
  firmwareInfo: 'Firmware Info',
};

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

function capStatusStyle(status: CapabilitySupportStatus): string {
  switch (status) {
    case 'supported':
      return 'text-emerald-300';
    case 'unavailable':
      return 'text-amber-300';
    case 'not_verified':
      return 'text-slate-400';
    default:
      return 'text-slate-500';
  }
}

function capStatusLabel(status: CapabilitySupportStatus): string {
  switch (status) {
    case 'supported':
      return 'Supported';
    case 'unavailable':
      return 'Unavailable';
    case 'not_verified':
      return 'Not Verified';
    default:
      return 'Unsupported';
  }
}

export function PrintersView({
  printers,
  protocols,
  lanAuthorized,
  onPrintersChange,
  onConfigRefresh,
}: PrintersViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(printers[0]?.profile.id ?? null);
  const [scanning, setScanning] = useState(false);
  const [awaitingScanConsent, setAwaitingScanConsent] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredPrinter[]>([]);
  const [scannedSubnets, setScannedSubnets] = useState<string[] | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showEditPanel, setShowEditPanel] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(
    null
  );

  // Add form state
  const [provider, setProvider] = useState<PrinterProviderId>('moonraker');
  const [host, setHost] = useState('');
  const [name, setName] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [model, setModel] = useState('');
  const [httpPort, setHttpPort] = useState('7125');
  const [wsPort, setWsPort] = useState('7125');
  const [apiKey, setApiKey] = useState('');
  const [readOnlyMode, setReadOnlyMode] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [cameraUrl, setCameraUrl] = useState('');
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  // Edit state
  const [editName, setEditName] = useState('');
  const [editManufacturer, setEditManufacturer] = useState('');
  const [editModel, setEditModel] = useState('');
  const [editApiKey, setEditApiKey] = useState('');
  const [editReadOnly, setEditReadOnly] = useState(true);

  // Files, logs & pending write command confirmation
  const [files, setFiles] = useState<PrinterFileEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [logs, setLogs] = useState<PrinterDeviceLogEntry[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [pendingCmd, setPendingCmd] = useState<{
    label: string;
    command: PrinterWriteCommand;
  } | null>(null);

  // Camera stream state
  const [cameraNonce, setCameraNonce] = useState(0);
  const [cameraError, setCameraError] = useState(false);

  const selectedProto = protocols.find((p) => p.id === provider);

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
    setFiles([]);
    setLogs([]);
    setPendingCmd(null);
    setShowEditPanel(false);
  }, [selectedId, cameraNonce]);

  const active = printers.find((p) => p.profile.id === selectedId) ?? null;

  useEffect(() => {
    if (!active) return;
    setEditName(active.profile.name);
    setEditManufacturer(active.profile.manufacturer ?? '');
    setEditModel(active.profile.model ?? '');
    setEditApiKey('');
    setEditReadOnly(active.profile.readOnlyMode !== false);
  }, [active]);

  const refreshPrinters = async () => {
    try {
      const resp = await apiFetch('/api/printers');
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

  const handleSelectProvider = (next: PrinterProviderId) => {
    setProvider(next);
    const meta = protocols.find((p) => p.id === next);
    if (meta) {
      setHttpPort(String(meta.defaultHttpPort));
      setWsPort(String(meta.defaultWsPort));
    }
    setTestResult(null);
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    setTestResult(null);
    try {
      const resp = await apiFetch('/api/printers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          host: host.trim(),
          httpPort: Number(httpPort) || undefined,
          wsPort: Number(wsPort) || undefined,
          apiKey: apiKey.trim() || undefined,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        latencyMs?: number;
        detectedModel?: string;
        detectedFirmware?: string;
        error?: string;
      };
      if (resp.ok && data.ok) {
        const details = [data.detectedModel, data.detectedFirmware].filter(Boolean).join(' · ');
        setTestResult({
          ok: true,
          message: `Connection verified in ${data.latencyMs ?? 0} ms${details ? ` (${details})` : ''}.`,
        });
      } else {
        setTestResult({
          ok: false,
          message: data.error || 'Connection test failed.',
        });
      }
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to run connection test.',
      });
    } finally {
      setTestingConn(false);
    }
  };

  const runLanScan = async (explicitAuthorized = false) => {
    if (scanning) return;
    setAwaitingScanConsent(false);
    setScanning(true);
    setFeedback(null);
    try {
      const resp = await apiFetch('/api/printers/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ authorized: explicitAuthorized || lanAuthorized }),
      });
      const data = (await resp.json()) as {
        subnetsScanned?: string[];
        printers?: DiscoveredPrinter[];
        error?: string;
      };
      if (!resp.ok) throw new Error(data.error || 'LAN scan failed.');
      if (onConfigRefresh) void onConfigRefresh();
      const found = data.printers ?? [];
      setDiscovered(found);
      setScannedSubnets(data.subnetsScanned ?? []);
      setFeedback({
        text:
          found.length > 0
            ? `Found ${found.length} printer${found.length === 1 ? '' : 's'} on your local network.`
            : (data.subnetsScanned ?? []).length === 0
              ? 'No private LAN IPv4 interface detected on this host. Use manual IP entry instead.'
              : `Scanned ${(data.subnetsScanned ?? []).join(', ')}.* — no supported Moonraker, OctoPrint, or Creality LAN endpoints answered.`,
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

  const handleScanButtonClick = () => {
    if (!lanAuthorized) {
      setAwaitingScanConsent(true);
      return;
    }
    void runLanScan(true);
  };

  const handleAddPrinter = async (payload: {
    name?: string;
    provider: PrinterProviderId;
    host: string;
    httpPort: number;
    wsPort: number;
    manufacturer?: string;
    model?: string;
    readOnlyMode?: boolean;
    cameraEnabled: boolean;
    cameraUrl?: string;
    apiKey?: string;
  }) => {
    setBusyId('add');
    setFeedback(null);
    try {
      const resp = await apiFetch('/api/printers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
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
      setName('');
      setManufacturer('');
      setModel('');
      setApiKey('');
      setCameraUrl('');
      setTestResult(null);
      setFeedback({
        text: `Added ${data.printer?.profile.name ?? payload.host} (${payload.provider}).`,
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
      name: name.trim() || undefined,
      provider,
      host: host.trim(),
      httpPort: Number(httpPort) || selectedProto?.defaultHttpPort || 80,
      wsPort: Number(wsPort) || selectedProto?.defaultWsPort || 80,
      manufacturer: manufacturer.trim() || undefined,
      model: model.trim() || undefined,
      readOnlyMode,
      cameraEnabled,
      cameraUrl: cameraEnabled && cameraUrl.trim() ? cameraUrl.trim() : undefined,
      apiKey: apiKey.trim() || undefined,
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active) return;
    setBusyId(`edit:${active.profile.id}`);
    try {
      const resp = await apiFetch(`/api/printers/${encodeURIComponent(active.profile.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName.trim() || active.profile.name,
          manufacturer: editManufacturer.trim(),
          model: editModel.trim(),
          readOnlyMode: editReadOnly,
          ...(editApiKey.trim() ? { apiKey: editApiKey.trim() } : {}),
        }),
      });
      const data = (await resp.json()) as {
        printers?: PrinterRuntimeSnapshot[];
        error?: string;
      };
      if (!resp.ok) throw new Error(data.error || 'Failed to save changes.');
      if (data.printers) onPrintersChange(data.printers);
      setShowEditPanel(false);
      setFeedback({ text: 'Printer configuration updated.', tone: 'ok' });
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Unable to save printer settings.',
        tone: 'rose',
      });
    } finally {
      setBusyId(null);
    }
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
      const resp = await apiFetch(
        `/api/printers/${encodeURIComponent(id)}/${isActive ? 'disconnect' : 'connect'}`,
        { method: 'POST' }
      );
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
      const resp = await apiFetch(`/api/printers/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cameraEnabled: nextEnabled,
          cameraUrl: nextEnabled ? snapshot.profile.cameraUrl || undefined : undefined,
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
      const resp = await apiFetch(`/api/printers/${encodeURIComponent(id)}`, { method: 'DELETE' });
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

  const handleFetchFiles = async (id: string) => {
    setLoadingFiles(true);
    try {
      const resp = await apiFetch(`/api/printers/${encodeURIComponent(id)}/files`);
      if (resp.ok) {
        const data = (await resp.json()) as { files?: PrinterFileEntry[] };
        setFiles(data.files ?? []);
      }
    } finally {
      setLoadingFiles(false);
    }
  };

  const handleFetchLogs = async (id: string) => {
    const resp = await apiFetch(`/api/printers/${encodeURIComponent(id)}/logs`);
    if (resp.ok) {
      const data = (await resp.json()) as { logs?: PrinterDeviceLogEntry[] };
      setLogs(data.logs ?? []);
      setShowLogs(true);
    }
  };

  const executeEmergencyStop = async (printerId: string) => {
    setBusyId(`estop:${printerId}`);
    try {
      const resp = await apiFetch(`/api/printers/${encodeURIComponent(printerId)}/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: { type: 'emergency_stop' }, confirmed: true }),
      });
      const data = (await resp.json()) as { allowed?: boolean; reason?: string; error?: string };
      setFeedback({
        text:
          data.reason ||
          data.error ||
          (resp.ok ? 'Hardware E-Stop command dispatched.' : 'Hardware E-Stop blocked.'),
        tone: resp.ok && data.allowed ? 'ok' : 'rose',
      });
      await refreshPrinters();
    } finally {
      setBusyId(null);
    }
  };

  const executeConfirmedCommand = async () => {
    if (!active || !pendingCmd) return;
    const id = active.profile.id;
    setBusyId(`cmd:${id}`);
    try {
      const resp = await apiFetch(`/api/printers/${encodeURIComponent(id)}/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: pendingCmd.command, confirmed: true }),
      });
      const data = (await resp.json()) as { allowed?: boolean; reason?: string };
      setFeedback({
        text: data.reason || (resp.ok ? 'Command sent.' : 'Command blocked.'),
        tone: resp.ok && data.allowed ? 'ok' : 'rose',
      });
      await refreshPrinters();
    } finally {
      setBusyId(null);
      setPendingCmd(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-medium text-sky-300">
            <Lock className="h-3.5 w-3.5" />
            <span>Capability &amp; Protocol-Driven Integration · L2 Write Guard</span>
          </div>
          <h1 className="font-display text-2xl font-semibold text-slate-50">3D Printers</h1>
          <p className="text-sm text-slate-400">
            Universal adapter support for Klipper / Moonraker, OctoPrint, and Creality LAN firmware over private local networks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleScanButtonClick}
            disabled={scanning}
            className="flex items-center gap-1.5 rounded-xl border border-sky-200/18 bg-slate-900/55 px-3.5 py-2 text-xs font-medium text-slate-100 transition-colors hover:border-sky-300/45 hover:text-white disabled:opacity-60"
          >
            {scanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" />
            ) : (
              <Radar className="h-3.5 w-3.5 text-sky-300" />
            )}
            <span>{scanning ? 'Scanning LAN…' : 'Scan Local Network'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Printer</span>
          </button>
        </div>
      </div>

      {/* Explicit LAN Scan Consent Gate */}
      {awaitingScanConsent && (
        <GlassSurface tone="amber" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="text-xs text-amber-100">
            <strong>Permission required:</strong> Scan RFC 1918 local network subnets for Moonraker (:7125), OctoPrint (:5000), and Creality LAN (:9999) endpoints?
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAwaitingScanConsent(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void runLanScan(true)}
              className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300"
            >
              Authorize &amp; Scan LAN
            </button>
          </div>
        </GlassSurface>
      )}

      {/* Security Notice */}
      <GlassSurface as="div" tone="amber" className="flex items-start gap-3 px-4 py-3">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
        <div className="text-xs leading-relaxed text-amber-100/90">
          <strong className="font-semibold text-amber-100">Private local networks only:</strong>{' '}
          Jarvis restricts printer connections strictly to private LAN IPv4 addresses, never forwards ports externally, stores optional API keys encrypted in the server vault, and blocks arbitrary raw G-code execution.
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

      {/* Add Printer Protocol-Aware Form */}
      {showAddForm && (
        <GlassSurface className="p-5 space-y-4">
          <SectionHeader
            title="Configure 3D Printer"
            meta="Protocol-driven · RFC 1918 LAN IPv4"
          />
          <form onSubmit={(e) => void handleSubmitManual(e)} className="grid gap-4 md:grid-cols-6">
            <label className="space-y-1.5 md:col-span-2">
              <span className="text-xs text-slate-300">Protocol / Firmware</span>
              <select
                value={provider}
                onChange={(e) => handleSelectProvider(e.target.value as PrinterProviderId)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              >
                {protocols.map((proto) => (
                  <option
                    key={proto.id}
                    value={proto.id}
                    disabled={proto.status === 'unsupported'}
                  >
                    {proto.label}
                    {proto.status === 'unsupported' ? ' (Unsupported)' : ''}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1.5 md:col-span-2">
              <span className="text-xs text-slate-300">Local IPv4 address</span>
              <input
                type="text"
                required
                value={host}
                onChange={(e) => {
                  setHost(e.target.value);
                  setTestResult(null);
                }}
                placeholder="e.g. 192.168.1.50"
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 font-mono text-sm text-slate-100"
              />
            </label>

            <label className="space-y-1.5">
              <span className="text-xs text-slate-300">HTTP port</span>
              <input
                type="number"
                value={httpPort}
                onChange={(e) => setHttpPort(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 font-mono text-sm text-slate-100 tabular-nums"
              />
            </label>

            <label className="space-y-1.5">
              <span className="text-xs text-slate-300">WS port</span>
              <input
                type="number"
                value={wsPort}
                onChange={(e) => setWsPort(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 font-mono text-sm text-slate-100 tabular-nums"
              />
            </label>

            <label className="space-y-1.5 md:col-span-2">
              <span className="text-xs text-slate-300">Printer Label (optional)</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Workshop Klipper"
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
              />
            </label>

            <label className="space-y-1.5 md:col-span-2">
              <span className="text-xs text-slate-300">Manufacturer / Model (optional)</span>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={manufacturer}
                  onChange={(e) => setManufacturer(e.target.value)}
                  placeholder="Manufacturer"
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-2 text-xs text-slate-100"
                />
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="Model"
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-2 text-xs text-slate-100"
                />
              </div>
            </label>

            {selectedProto?.supportsApiKey && (
              <label className="space-y-1.5 md:col-span-2">
                <span className="text-xs text-slate-300">API Key (optional, encrypted at rest)</span>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Optional Moonraker / OctoPrint API key"
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 font-mono text-xs text-slate-100"
                />
              </label>
            )}

            <div className="flex flex-wrap items-center gap-5 md:col-span-6">
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={readOnlyMode}
                  disabled={provider === 'creality-stock'}
                  onChange={(e) => setReadOnlyMode(e.target.checked)}
                  className="h-4 w-4 rounded accent-sky-400"
                />
                <span>
                  Read-only safety lock{provider === 'creality-stock' ? ' (required for Creality stock LAN)' : ''}
                </span>
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={cameraEnabled}
                  onChange={(e) => setCameraEnabled(e.target.checked)}
                  className="h-4 w-4 rounded accent-sky-400"
                />
                <span>Enable optional local camera stream</span>
              </label>

              {cameraEnabled && (
                <input
                  type="text"
                  value={cameraUrl}
                  onChange={(e) => setCameraUrl(e.target.value)}
                  placeholder={`Optional stream URL on ${host.trim() || 'printer host'}`}
                  className="min-w-[260px] flex-1 rounded-lg border border-slate-700 bg-[#06090F] px-3 py-1.5 font-mono text-xs text-slate-100"
                />
              )}
            </div>

            {selectedProto && (
              <div className="md:col-span-6 text-[11px] text-slate-400">
                {selectedProto.description} · {selectedProto.documentationNote}
              </div>
            )}

            {testResult && (
              <div
                className={`md:col-span-6 rounded-xl border px-3.5 py-2 text-xs ${
                  testResult.ok
                    ? 'border-emerald-400/30 bg-emerald-950/30 text-emerald-200'
                    : 'border-rose-400/30 bg-rose-950/30 text-rose-200'
                }`}
              >
                {testResult.message}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 md:col-span-6">
              <button
                type="button"
                disabled={testingConn || !host.trim()}
                onClick={() => void handleTestConnection()}
                className="flex items-center gap-1.5 rounded-xl border border-sky-300/30 bg-sky-500/10 px-3.5 py-2 text-xs font-medium text-sky-100 hover:bg-sky-500/20 disabled:opacity-50"
              >
                {testingConn ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
                <span>Test Connection</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="rounded-xl border border-slate-700/80 px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyId === 'add' || selectedProto?.status === 'unsupported'}
                  className="flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60"
                >
                  {busyId === 'add' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plug className="h-3.5 w-3.5" />}
                  <span>Add &amp; Connect</span>
                </button>
              </div>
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
                (p) => p.profile.host === item.host && p.profile.httpPort === item.httpPort
              );
              return (
                <div
                  key={`${item.host}:${item.provider}:${item.httpPort}`}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-sky-200/12 bg-slate-950/40 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-slate-100">
                      {item.model || `3D Printer (${item.host})`}
                    </div>
                    <div className="mt-0.5 font-mono text-xs text-slate-400 tabular-nums">
                      {item.provider} · {item.host}:{item.httpPort}
                      {item.firmwareVersion ? ` · FW ${item.firmwareVersion}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={alreadyAdded || busyId === 'add'}
                    onClick={() =>
                      void handleAddPrinter({
                        name: item.model ? `${item.model} (${item.host})` : `3D Printer (${item.host})`,
                        provider: item.provider,
                        host: item.host,
                        httpPort: item.httpPort,
                        wsPort: item.wsPort,
                        model: item.model ?? undefined,
                        readOnlyMode: true,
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

      {/* Empty State */}
      {printers.length === 0 ? (
        <GlassSurface className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-300/20 bg-sky-500/10 text-sky-300">
            <Printer className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-lg font-semibold text-slate-100">
            No 3D printer configured
          </h2>
          <p className="mt-1.5 max-w-md text-sm text-slate-400">
            Connect any Moonraker/Klipper, OctoPrint, or Creality LAN printer by entering its local IPv4 address or running an authorized LAN discovery scan. No telemetry is simulated.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={handleScanButtonClick}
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
              <span>Add Printer Manually</span>
            </button>
          </div>
        </GlassSurface>
      ) : (
        <>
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

          {active && (() => {
            const { profile, telemetry, capabilities } = active;
            const meta = connectionMeta(telemetry.connectionState);
            const StatusIcon = meta.icon;
            const isLiveOrTrying =
              telemetry.connectionState === 'connected' ||
              telemetry.connectionState === 'connecting' ||
              telemetry.connectionState === 'reconnecting';
            const caps = active.capabilityDetails;
            const writesAllowed =
              profile.readOnlyMode === false &&
              (capabilities.pauseResume ||
                capabilities.cancelPrint ||
                capabilities.emergencyStop ||
                capabilities.motionControl);

            return (
              <div className="grid gap-5 lg:grid-cols-12">
                {/* Left: Telemetry, Job, Controls & Files */}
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
                          {profile.provider} · {profile.host}:{profile.httpPort}
                          {telemetry.lastUpdatedAt
                            ? ` · Sample ${new Date(telemetry.lastUpdatedAt).toLocaleTimeString()}`
                            : ' · Waiting for live telemetry'}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowEditPanel((prev) => !prev)}
                          className="flex items-center gap-1.5 rounded-xl border border-sky-200/18 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-300/45"
                        >
                          <Settings2 className="h-3.5 w-3.5" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleFetchLogs(profile.id)}
                          className="flex items-center gap-1.5 rounded-xl border border-sky-200/18 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-300/45"
                        >
                          <Terminal className="h-3.5 w-3.5" />
                          <span>Logs</span>
                        </button>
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

                    {showEditPanel && (
                      <form
                        onSubmit={(e) => void handleSaveEdit(e)}
                        className="grid gap-3 rounded-2xl border border-sky-300/20 bg-slate-950/50 p-4 sm:grid-cols-2"
                      >
                        <label className="space-y-1 text-xs text-slate-300">
                          <span>Printer Name</span>
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                          />
                        </label>
                        <label className="space-y-1 text-xs text-slate-300">
                          <span>API Key ({profile.hasApiKey ? `stored ${profile.apiKeyHint}` : 'none stored'})</span>
                          <input
                            type="password"
                            value={editApiKey}
                            onChange={(e) => setEditApiKey(e.target.value)}
                            placeholder="Leave blank to keep existing key"
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100"
                          />
                        </label>
                        <label className="space-y-1 text-xs text-slate-300">
                          <span>Manufacturer</span>
                          <input
                            type="text"
                            value={editManufacturer}
                            onChange={(e) => setEditManufacturer(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                          />
                        </label>
                        <label className="space-y-1 text-xs text-slate-300">
                          <span>Model</span>
                          <input
                            type="text"
                            value={editModel}
                            onChange={(e) => setEditModel(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                          />
                        </label>
                        <label className="flex items-center gap-2 text-xs text-slate-300 sm:col-span-2">
                          <input
                            type="checkbox"
                            checked={editReadOnly}
                            disabled={profile.provider === 'creality-stock'}
                            onChange={(e) => setEditReadOnly(e.target.checked)}
                            className="h-4 w-4 accent-sky-400"
                          />
                          <span>
                            Keep printer in Read-Only mode (uncheck to enable Level 2 confirmed job controls on Moonraker / OctoPrint)
                          </span>
                        </label>
                        <div className="flex justify-end gap-2 sm:col-span-2">
                          <button
                            type="button"
                            onClick={() => setShowEditPanel(false)}
                            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
                          >
                            Cancel
                          </button>
                          <button
                            type="submit"
                            className="rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950"
                          >
                            Save Changes
                          </button>
                        </div>
                      </form>
                    )}

                    {telemetry.errorMessage && (
                      <div className="rounded-xl border border-rose-400/25 bg-rose-950/30 px-3.5 py-2 text-xs text-rose-200">
                        {telemetry.errorMessage}
                      </div>
                    )}

                    {/* Thermal Readouts */}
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
                          Fan: {telemetry.fanSpeedPct !== null ? `${telemetry.fanSpeedPct}%` : 'Unavailable'}
                        </div>
                      </div>
                    </div>

                    <PrinterTempChart samples={telemetry.samples} />
                  </GlassSurface>

                  {/* Active Print Job */}
                  <GlassSurface className="space-y-4 p-5">
                    <SectionHeader
                      title="Active Print Job"
                      meta={telemetry.progressPct !== null ? `${telemetry.progressPct}%` : 'No active job'}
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

                    {/* Conditional Write Controls (only when unlocked + supported) */}
                    {writesAllowed && (
                      <div className="border-t border-sky-200/10 pt-3 flex flex-wrap items-center gap-2">
                        {capabilities.pauseResume && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                setPendingCmd({
                                  label: `Pause active print on ${profile.name}`,
                                  command: { type: 'pause_print' },
                                })
                              }
                              className="flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-950/30 px-3 py-1.5 text-xs text-amber-200 hover:border-amber-300/60"
                            >
                              <Pause className="h-3.5 w-3.5" />
                              Pause
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setPendingCmd({
                                  label: `Resume paused print on ${profile.name}`,
                                  command: { type: 'resume_print' },
                                })
                              }
                              className="flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-950/30 px-3 py-1.5 text-xs text-emerald-200"
                            >
                              <Play className="h-3.5 w-3.5" />
                              Resume
                            </button>
                          </>
                        )}
                        {capabilities.cancelPrint && (
                          <button
                            type="button"
                            onClick={() =>
                              setPendingCmd({
                                label: `Cancel active print on ${profile.name}`,
                                command: { type: 'cancel_print' },
                              })
                            }
                            className="flex items-center gap-1.5 rounded-xl border border-rose-400/35 bg-rose-950/30 px-3 py-1.5 text-xs text-rose-200"
                          >
                            <Square className="h-3.5 w-3.5" />
                            Cancel Job
                          </button>
                        )}
                        {capabilities.emergencyStop && (
                          <button
                            type="button"
                            disabled={busyId === `estop:${profile.id}`}
                            onClick={() => void executeEmergencyStop(profile.id)}
                            title="Dispatches firmware E-Stop immediately even during software Emergency Stop lock. Does not guarantee physical safety."
                            className="ml-auto flex items-center gap-1.5 rounded-xl border border-rose-500/50 bg-rose-600/25 px-3 py-1.5 text-xs font-semibold text-rose-100 hover:bg-rose-600/40 disabled:opacity-50"
                          >
                            <OctagonAlert className="h-3.5 w-3.5" />
                            {busyId === `estop:${profile.id}` ? 'Sending E-Stop…' : 'Hardware E-Stop'}
                          </button>
                        )}
                      </div>
                    )}

                    <p className="font-mono text-[11px] text-slate-400">
                      E-Stop semantics:{' '}
                      {capabilities.emergencyStopSemantics === 'hardware-estop-endpoint'
                        ? 'Firmware emergency-stop endpoint supported (available even during software lock; software cannot guarantee physical safety).'
                        : capabilities.emergencyStopSemantics === 'unsupported'
                          ? 'Unsupported by this protocol adapter.'
                          : 'Read-only integration phase (no control commands emitted).'}
                    </p>

                    {pendingCmd && (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-950/35 px-4 py-2.5 text-xs text-amber-100">
                        <div className="flex items-center gap-2">
                          <AlertTriangle className="h-4 w-4 text-amber-300" />
                          <span>Confirm Level 2 physical printer action: <strong>{pendingCmd.label}</strong></span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setPendingCmd(null)}
                            className="rounded-lg border border-slate-700 px-3 py-1 text-slate-200"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => void executeConfirmedCommand()}
                            className="rounded-lg bg-amber-400 px-3 py-1 font-semibold text-slate-950"
                          >
                            Confirm Execute
                          </button>
                        </div>
                      </div>
                    )}
                  </GlassSurface>

                  {/* Printable Files Panel (when protocol supports file listing) */}
                  {caps?.fileManagement === 'supported' && (
                    <GlassSurface className="space-y-3 p-5">
                      <SectionHeader
                        title="Printer G-code Files"
                        action={
                          <button
                            type="button"
                            disabled={loadingFiles}
                            onClick={() => void handleFetchFiles(profile.id)}
                            className="flex items-center gap-1.5 text-xs font-medium text-sky-300 hover:text-sky-200"
                          >
                            <RefreshCw className={`h-3 w-3 ${loadingFiles ? 'animate-spin' : ''}`} />
                            <span>Refresh Files</span>
                          </button>
                        }
                      />
                      {files.length === 0 ? (
                        <p className="text-xs text-slate-400">
                          Click &ldquo;Refresh Files&rdquo; to query printable files from {profile.name}.
                        </p>
                      ) : (
                        <div className="divide-y divide-sky-200/8 text-xs max-h-48 overflow-y-auto">
                          {files.slice(0, 20).map((file) => (
                            <div key={file.name} className="flex items-center justify-between gap-3 py-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <FileCode2 className="h-3.5 w-3.5 text-sky-300 shrink-0" />
                                <span className="font-mono text-slate-200 truncate">{file.name}</span>
                              </div>
                              <div className="flex items-center gap-3 shrink-0">
                                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                                  {typeof file.sizeBytes === 'number'
                                    ? `${(file.sizeBytes / 1024 / 1024).toFixed(2)} MB`
                                    : '—'}
                                </span>
                                {!profile.readOnlyMode && capabilities.printControl && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setPendingCmd({
                                        label: `Start printing "${file.name}"`,
                                        command: { type: 'start_print', filename: file.name },
                                      })
                                    }
                                    className="rounded-lg border border-sky-400/35 px-2.5 py-1 text-[11px] text-sky-200 hover:bg-sky-500/15"
                                  >
                                    Start
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </GlassSurface>
                  )}
                </div>

                {/* Right: Camera, Device Details, Capability Matrix & Logs */}
                <div className="space-y-5 lg:col-span-4">
                  <GlassSurface className="space-y-3 p-5">
                    <SectionHeader
                      title="Camera Stream"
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
                        <p className="mt-2 text-xs text-slate-300">Camera stream unavailable</p>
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
                          alt={`${profile.name} camera live view`}
                          referrerPolicy="no-referrer"
                          onError={() => setCameraError(true)}
                          className="aspect-video w-full object-cover"
                        />
                      </div>
                    )}
                  </GlassSurface>

                  <GlassSurface className="space-y-3 p-5">
                    <SectionHeader title="Device Details" meta={profile.provider} />
                    <dl className="divide-y divide-sky-200/8 text-xs">
                      <div className="flex justify-between gap-2 py-2">
                        <dt className="text-slate-400">Model</dt>
                        <dd className="font-mono text-slate-100">
                          {telemetry.model || profile.model || 'Unavailable'}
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
                          {profile.host}:{profile.httpPort}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2 py-2">
                        <dt className="text-slate-400">Control Mode</dt>
                        <dd className={profile.readOnlyMode === false ? 'text-amber-300 font-medium' : 'text-emerald-300 font-medium'}>
                          {profile.readOnlyMode === false ? 'Unlocked (L2 Confirmed)' : 'Read-Only Safe'}
                        </dd>
                      </div>
                    </dl>
                  </GlassSurface>

                  {/* Capability Matrix */}
                  <GlassSurface className="space-y-3 p-5">
                    <SectionHeader title="Adapter Capabilities" meta="Verified status" />
                    <dl className="divide-y divide-sky-200/8 text-xs">
                      {caps &&
                        (Object.keys(CAPABILITY_LABELS) as Array<keyof PrinterCapabilityDescriptor>).map((key) => {
                          const status = caps[key];
                          if (!status) return null;
                          return (
                            <div key={key} className="flex items-center justify-between gap-2 py-1.5">
                              <dt className="text-slate-300">{CAPABILITY_LABELS[key]}</dt>
                              <dd className={`font-mono text-[11px] ${capStatusStyle(status)}`}>
                                {capStatusLabel(status)}
                              </dd>
                            </div>
                          );
                        })}
                    </dl>
                  </GlassSurface>

                  {showLogs && (
                    <GlassSurface className="space-y-2 p-5">
                      <SectionHeader
                        title="Device Logs"
                        action={
                          <button
                            type="button"
                            onClick={() => setShowLogs(false)}
                            className="text-xs text-slate-400 hover:text-white"
                          >
                            Close
                          </button>
                        }
                      />
                      {logs.length === 0 ? (
                        <p className="text-xs text-slate-400">No connection events logged yet.</p>
                      ) : (
                        <ul className="max-h-44 space-y-1.5 overflow-y-auto text-[11px]">
                          {logs.slice(0, 20).map((entry, idx) => (
                            <li key={`${entry.ts}-${idx}`} className="text-slate-300">
                              <span className="font-mono text-[10px] text-slate-500 mr-1.5">
                                {new Date(entry.ts).toLocaleTimeString()}
                              </span>
                              <span
                                className={
                                  entry.level === 'error'
                                    ? 'text-rose-300'
                                    : entry.level === 'warn'
                                      ? 'text-amber-300'
                                      : 'text-slate-200'
                                }
                              >
                                {entry.message}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </GlassSurface>
                  )}
                </div>
              </div>
            );
          })()}
        </>
      )}
    </div>
  );
}
