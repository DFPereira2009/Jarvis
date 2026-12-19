import React, { useEffect, useState } from 'react';
import {
  Printer,
  QrCode,
  Send,
  Smartphone,
  Trash2,
  Wifi,
} from 'lucide-react';
import type {
  NetworkMode,
  OpenJarvisState,
  PairingSession,
  PrinterRuntimeSnapshot,
} from '../shared/types';

interface DevicesViewProps {
  state: OpenJarvisState;
  printers: PrinterRuntimeSnapshot[];
  onRefresh: () => Promise<void>;
  onOpenCompanion: () => void;
  onOpenPrintersTab: () => void;
}

type DeviceCategoryFilter = 'all' | 'printer' | 'companion';

export function DevicesView({
  state,
  printers,
  onRefresh,
  onOpenCompanion,
  onOpenPrintersTab,
}: DevicesViewProps) {
  const [filter, setFilter] = useState<DeviceCategoryFilter>('all');
  const [networkMode, setNetworkMode] = useState<NetworkMode>('local-wifi');
  const [hostHint, setHostHint] = useState('127.0.0.1:3000');
  const [lanInterfaces, setLanInterfaces] = useState<string[]>([]);
  const [session, setSession] = useState<PairingSession | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [deviceName, setDeviceName] = useState('Mobile Companion');
  const [pairNotice, setPairNotice] = useState<string | null>(null);

  const [pushTitle, setPushTitle] = useState('Jarvis Reminder');
  const [pushBody, setPushBody] = useState('');

  useEffect(() => {
    fetch('/api/system/lan')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { primaryHostHint?: string; interfaces?: Array<{ address: string }> } | null) => {
        if (!data) return;
        if (data.primaryHostHint) setHostHint(data.primaryHostHint);
        if (Array.isArray(data.interfaces)) {
          setLanInterfaces(data.interfaces.map((i) => i.address));
        }
      })
      .catch(() => {
        // Ignore non-fatal LAN interface hint lookup failure
      });
  }, []);

  const generatePairingQr = async () => {
    setPairNotice(null);
    const resp = await fetch('/api/devices/pair/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ networkMode, hostHint }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as PairingSession;
      setSession(data);
      setManualCode(data.code);
    }
  };

  const completePairing = async (e: React.FormEvent) => {
    e.preventDefault();
    setPairNotice(null);
    const resp = await fetch('/api/devices/pair/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: manualCode.trim(),
        token: session?.token,
        name: deviceName.trim() || 'Mobile Companion',
        ipAddress: 'LAN Device',
        networkMode,
      }),
    });
    const data = (await resp.json()) as { error?: string };
    if (!resp.ok) {
      setPairNotice(data.error || 'Pairing failed.');
      return;
    }
    setPairNotice('Companion device authenticated and paired directly via local protocol.');
    setSession(null);
    setManualCode('');
    await onRefresh();
  };

  const togglePermission = async (
    deviceId: string,
    key: keyof OpenJarvisState['devices'][number]['permissions'],
    value: boolean
  ) => {
    await fetch(`/api/devices/${encodeURIComponent(deviceId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissions: { [key]: value } }),
    });
    await onRefresh();
  };

  const toggleConnection = async (deviceId: string, nextStatus: 'connected' | 'disconnected') => {
    await fetch(`/api/devices/${encodeURIComponent(deviceId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus }),
    });
    await onRefresh();
  };

  const revokeDevice = async (deviceId: string) => {
    await fetch(`/api/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
    await onRefresh();
  };

  const togglePrinterEnable = async (printer: PrinterRuntimeSnapshot) => {
    const enabled = printer.profile.enabled === false;
    await fetch(`/api/printers/${encodeURIComponent(printer.profile.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    await onRefresh();
  };

  const togglePrinterConnect = async (printer: PrinterRuntimeSnapshot) => {
    const isActive =
      printer.telemetry.connectionState === 'connected' ||
      printer.telemetry.connectionState === 'connecting';
    await fetch(
      `/api/printers/${encodeURIComponent(printer.profile.id)}/${isActive ? 'disconnect' : 'connect'}`,
      { method: 'POST' }
    );
    await onRefresh();
  };

  const removePrinter = async (id: string) => {
    await fetch(`/api/printers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await onRefresh();
  };

  const sendPushNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pushBody.trim()) return;
    await fetch('/api/devices/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        direction: 'windows-to-android',
        title: pushTitle.trim(),
        body: pushBody.trim(),
        kind: 'notification',
      }),
    });
    setPushBody('');
    await onRefresh();
  };

  const totalDevicesCount = state.devices.length + printers.length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Connected Devices
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Unified device directory for 3D printers, companion phones, capability inspection, and local QR pairing
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenPrintersTab}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-400/50 whitespace-nowrap"
          >
            <Printer className="h-4 w-4 text-sky-300" />
            Manage 3D Printers
          </button>
          <button
            type="button"
            onClick={onOpenCompanion}
            className="flex items-center gap-2 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 whitespace-nowrap"
          >
            <Smartphone className="h-4 w-4" />
            Open Companion View
          </button>
        </div>
      </div>

      {/* Category Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-lg bg-slate-900 p-1">
          {[
            { id: 'all' as const, label: `All Devices (${totalDevicesCount})` },
            { id: 'printer' as const, label: `3D Printers (${printers.length})` },
            { id: 'companion' as const, label: `Companions (${state.devices.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                filter === tab.id
                  ? 'bg-cyan-500 text-slate-950'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {lanInterfaces.length > 0 && (
          <div className="font-mono text-[11px] text-slate-400">
            Host LAN IPs: {lanInterfaces.join(', ')}
          </div>
        )}
      </div>

      {/* Unified Device Inventory */}
      <section className="space-y-3">
        {totalDevicesCount === 0 ? (
          <div className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-6 text-sm text-slate-400">
            No devices configured yet. Pair a mobile companion below or add a 3D printer by IP or authorized LAN scan.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {(filter === 'all' || filter === 'printer') &&
              printers.map((prt) => {
                const capMap = prt.capabilityDetails ?? {};
                const supportedCaps = Object.entries(capMap)
                  .filter(([, status]) => status === 'supported')
                  .map(([cap]) => cap);
                return (
                  <article
                    key={prt.profile.id}
                    className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <Printer className="h-4 w-4 text-sky-300" />
                          <h3 className="font-display text-base font-semibold text-slate-100">
                            {prt.profile.name}
                          </h3>
                        </div>
                        <p className="mt-1 text-xs text-slate-400">
                          <span>3D Printer</span>
                          <span className="mx-1.5">·</span>
                          <span className="font-mono text-slate-200">{prt.profile.provider}</span>
                          <span className="mx-1.5">·</span>
                          <span
                            className={
                              prt.telemetry.connectionState === 'connected'
                                ? 'text-emerald-300'
                                : 'text-slate-400'
                            }
                          >
                            {prt.profile.enabled === false ? 'disabled' : prt.telemetry.connectionState}
                          </span>
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {prt.profile.host}:{prt.profile.httpPort}
                          {prt.telemetry.manufacturer || prt.profile.manufacturer
                            ? ` · ${prt.telemetry.manufacturer || prt.profile.manufacturer}`
                            : ''}
                          {prt.telemetry.model || prt.profile.model
                            ? ` ${prt.telemetry.model || prt.profile.model}`
                            : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void togglePrinterEnable(prt)}
                          className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:border-sky-400/50"
                        >
                          {prt.profile.enabled === false ? 'Enable' : 'Disable'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void togglePrinterConnect(prt)}
                          className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:border-cyan-500/40"
                        >
                          {prt.telemetry.connectionState === 'connected' ? 'Disconnect' : 'Connect'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void removePrinter(prt.profile.id)}
                          aria-label={`Remove ${prt.profile.name}`}
                          className="rounded-lg border border-rose-500/30 p-1.5 text-rose-400 hover:bg-rose-950/30"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="border-t border-slate-800/70 pt-2.5 text-xs text-slate-400 flex flex-wrap justify-between gap-2">
                      <span>
                        Capabilities:{' '}
                        <span className="text-slate-200">
                          {supportedCaps.length > 0 ? supportedCaps.join(', ') : 'None verified'}
                        </span>
                      </span>
                      <span className="font-mono text-[11px] tabular-nums">
                        {prt.profile.lastConnectedAt
                          ? `Last seen ${new Date(prt.profile.lastConnectedAt).toLocaleString()}`
                          : 'Never connected'}
                      </span>
                    </div>
                  </article>
                );
              })}

            {(filter === 'all' || filter === 'companion') &&
              state.devices.map((dev) => (
                <article
                  key={dev.id}
                  className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <Smartphone className="h-4 w-4 text-emerald-300" />
                        <h3 className="font-display text-base font-semibold text-slate-100">
                          {dev.name}
                        </h3>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-400">
                        <span>{dev.status}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className="font-mono">{dev.ipAddress}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>{dev.networkMode}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className="tabular-nums">{dev.batteryPct}% battery</span>
                      </p>
                      <p className="mt-1 font-mono text-[11px] text-slate-500">
                        Key fingerprint: {dev.fingerprint}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void toggleConnection(
                            dev.id,
                            dev.status === 'connected' ? 'disconnected' : 'connected'
                          )
                        }
                        className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-200 hover:border-cyan-500/40"
                      >
                        {dev.status === 'connected' ? 'Disconnect' : 'Reconnect'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void revokeDevice(dev.id)}
                        aria-label={`Revoke device ${dev.name}`}
                        className="rounded-lg border border-rose-500/30 p-1.5 text-rose-400 hover:bg-rose-950/30"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 border-t border-slate-800/70 pt-3 text-xs">
                    {(Object.keys(dev.permissions) as Array<keyof typeof dev.permissions>).map(
                      (permKey) => (
                        <label key={permKey} className="flex items-center gap-2 text-slate-300">
                          <input
                            type="checkbox"
                            checked={dev.permissions[permKey]}
                            onChange={(e) =>
                              void togglePermission(dev.id, permKey, e.target.checked)
                            }
                            className="accent-cyan-400"
                          />
                          <span className="capitalize">
                            {permKey.replace(/([A-Z])/g, ' $1')}
                          </span>
                        </label>
                      )
                    )}
                  </div>
                </article>
              ))}
          </div>
        )}
      </section>

      {/* Companion Pairing & Push Panel */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.1fr_1fr]">
        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Pair Mobile Companion (QR &amp; Local API)
            </h2>
            <Wifi className="h-4 w-4 text-cyan-400" />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Network Mode</span>
              <select
                value={networkMode}
                onChange={(e) => setNetworkMode(e.target.value as NetworkMode)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              >
                <option value="local-wifi">Local Wi-Fi (Default)</option>
                <option value="wireguard-tailscale">WireGuard / Tailscale VPN</option>
                <option value="usb-diagnostic">USB Diagnostic Bridge</option>
              </select>
            </label>
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Host / LAN IP Hint (Auto-detected)</span>
              <input
                type="text"
                value={hostHint}
                onChange={(e) => setHostHint(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 font-mono text-xs text-slate-100"
              />
            </label>
          </div>

          <button
            type="button"
            onClick={() => void generatePairingQr()}
            className="flex items-center gap-2 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-4 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
          >
            <QrCode className="h-4 w-4" />
            Generate Pairing QR
          </button>

          {pairNotice && (
            <p className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-cyan-200">
              {pairNotice}
            </p>
          )}

          {session && (
            <div className="flex flex-col items-start gap-4 rounded-xl border border-slate-800 bg-[#06090F] p-4 sm:flex-row sm:items-center">
              <img
                src={session.qrDataUrl}
                alt="Jarvis companion pairing QR code"
                className="h-40 w-40 rounded-lg border border-slate-700 bg-slate-100 p-1"
              />
              <div className="space-y-2 text-xs text-slate-300">
                <div>
                  One-time pairing code:{' '}
                  <span className="font-mono text-lg font-semibold text-cyan-300 tabular-nums">
                    {session.code}
                  </span>
                </div>
                <div className="text-slate-400">
                  Endpoint:{' '}
                  <span className="font-mono text-slate-200">ws://{session.hostHint}/ws</span>
                </div>
                <div className="text-slate-400">
                  Expires at{' '}
                  <span className="font-mono tabular-nums">
                    {new Date(session.expiresAt).toLocaleTimeString()}
                  </span>
                </div>
                <form
                  onSubmit={completePairing}
                  className="mt-2 space-y-2 border-t border-slate-800 pt-2.5"
                >
                  <label className="block text-[11px] text-slate-400">
                    Device Label
                    <input
                      type="text"
                      value={deviceName}
                      onChange={(e) => setDeviceName(e.target.value)}
                      placeholder="Device label"
                      aria-label="Companion device name"
                      className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                    />
                  </label>
                  <button
                    type="submit"
                    className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                  >
                    Confirm Pair with Code {manualCode}
                  </button>
                </form>
              </div>
            </div>
          )}
        </section>

        {/* Bidirectional Notification Console */}
        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
          <h2 className="font-display text-base font-semibold text-slate-100">
            Bidirectional Notification &amp; File Bridge
          </h2>
          <form onSubmit={sendPushNotification} className="space-y-2.5">
            <input
              type="text"
              value={pushTitle}
              onChange={(e) => setPushTitle(e.target.value)}
              placeholder="Notification title"
              aria-label="Push notification title"
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
            />
            <input
              type="text"
              value={pushBody}
              onChange={(e) => setPushBody(e.target.value)}
              placeholder="Message or link to deliver to paired device…"
              aria-label="Push notification body"
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
            />
            <button
              type="submit"
              disabled={state.devices.length === 0 || !pushBody.trim()}
              className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:bg-slate-800 disabled:text-slate-500"
            >
              <Send className="h-3.5 w-3.5" />
              Push to Paired Device
            </button>
          </form>

          <div className="border-t border-slate-800/70 pt-3">
            <div className="text-xs font-medium text-slate-400">Recent Sync Events</div>
            {state.deviceNotifications.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">
                No device messages yet. Pair a companion device via QR to exchange alerts and approvals.
              </p>
            ) : (
              <ul className="mt-2 max-h-52 space-y-2 overflow-y-auto">
                {state.deviceNotifications.slice(0, 12).map((dn) => (
                  <li
                    key={dn.id}
                    className="rounded-lg border border-slate-800/70 bg-[#06090F] px-3 py-2 text-xs"
                  >
                    <div className="flex items-center justify-between text-slate-200">
                      <span className="font-medium">{dn.title}</span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {dn.direction === 'windows-to-android' ? 'Host → Phone' : 'Phone → Host'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-slate-400">{dn.body}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
