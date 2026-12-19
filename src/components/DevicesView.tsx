import React, { useState } from 'react';
import { QrCode, Send, Smartphone, Trash2, Wifi } from 'lucide-react';
import type { NetworkMode, OpenJarvisState, PairingSession } from '../shared/types';

interface DevicesViewProps {
  state: OpenJarvisState;
  onRefresh: () => Promise<void>;
  onOpenCompanion: () => void;
}

export function DevicesView({ state, onRefresh, onOpenCompanion }: DevicesViewProps) {
  const [networkMode, setNetworkMode] = useState<NetworkMode>('local-wifi');
  const [hostHint, setHostHint] = useState('192.168.1.42:3000');
  const [session, setSession] = useState<PairingSession | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [deviceName, setDeviceName] = useState('Samsung Galaxy / Android');
  const [pairNotice, setPairNotice] = useState<string | null>(null);

  const [pushTitle, setPushTitle] = useState('Jarvis Reminder');
  const [pushBody, setPushBody] = useState('Build concluído na estação Windows.');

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
        name: deviceName.trim(),
        ipAddress: hostHint.split(':')[0] || '192.168.1.105',
        networkMode,
      }),
    });
    const data = (await resp.json()) as { error?: string };
    if (!resp.ok) {
      setPairNotice(data.error || 'Pairing failed.');
      return;
    }
    setPairNotice('Android device authenticated and paired directly via local protocol.');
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Device Center
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Direct Windows-to-Android QR pairing, local WebSocket transport, and zero mandatory cloud relay
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenCompanion}
          className="flex items-center gap-2 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 whitespace-nowrap"
        >
          <Smartphone className="h-4 w-4" />
          Open Android Companion View
        </button>
      </div>

      {/* Pairing Panel */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.1fr_1fr]">
        <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-slate-100">
              Pair Android Device (QR & Local API)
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
                <option value="local-wifi">Mode 1: Local Wi-Fi (Default)</option>
                <option value="wireguard-tailscale">Mode 2: WireGuard / Tailscale VPN</option>
                <option value="usb-diagnostic">Mode 3: USB Diagnostic Bridge</option>
              </select>
            </label>
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Desktop Host / IP Hint</span>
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
                alt="Jarvis Android pairing QR code"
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
                  <span className="font-mono text-slate-200">
                    ws://{session.hostHint}/ws
                  </span>
                </div>
                <div className="text-slate-400">
                  Expires at{' '}
                  <span className="font-mono tabular-nums">
                    {new Date(session.expiresAt).toLocaleTimeString('pt-PT')}
                  </span>
                </div>
                <form onSubmit={completePairing} className="mt-2 space-y-2 border-t border-slate-800 pt-2.5">
                  <label className="block text-[11px] text-slate-400">
                    Device Label
                    <input
                      type="text"
                      value={deviceName}
                      onChange={(e) => setDeviceName(e.target.value)}
                      placeholder="Device label"
                      aria-label="Android device name"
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
            Bidirectional Notification & File Bridge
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
              placeholder="Message or link to deliver to Android…"
              aria-label="Push notification body"
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
            />
            <button
              type="submit"
              disabled={state.devices.length === 0 || !pushBody.trim()}
              className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:bg-slate-800 disabled:text-slate-500"
            >
              <Send className="h-3.5 w-3.5" />
              Push to Paired Android
            </button>
          </form>

          <div className="border-t border-slate-800/70 pt-3">
            <div className="text-xs font-medium text-slate-400">Recent Sync Events</div>
            {state.deviceNotifications.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">
                No device messages yet. Pair a device via QR to exchange alerts, commands, and approvals.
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
                        {dn.direction === 'windows-to-android' ? 'PC → Phone' : 'Phone → PC'}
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

      {/* Paired Devices */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-slate-100">
          Paired Android Devices ({state.devices.length})
        </h2>
        {state.devices.length === 0 ? (
          <div className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-6 text-sm text-slate-400">
            No Android companion paired yet. Generate a QR code above to link your phone over local Wi-Fi, WireGuard/Tailscale, or USB.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {state.devices.map((dev) => (
              <article
                key={dev.id}
                className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-semibold text-slate-100">
                      {dev.name}
                    </h3>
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
    </div>
  );
}
