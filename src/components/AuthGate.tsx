import React, { useState } from 'react';
import { KeyRound, Lock, ShieldCheck, Smartphone } from 'lucide-react';
import type { AuthStatusInfo } from '../shared/configTypes';
import { GlassSurface } from './ui/GlassPrimitives';

interface AuthGateProps {
  authStatus: AuthStatusInfo;
  notice?: string | null;
  onSetupOwner: (passphrase: string) => Promise<{ ok: boolean; error?: string }>;
  onLogin: (passphrase: string) => Promise<{ ok: boolean; error?: string }>;
  onPairDevice: (payload: {
    code: string;
    name: string;
    model?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
}

type AuthModeTab = 'owner' | 'pair';

export function AuthGate({
  authStatus,
  notice,
  onSetupOwner,
  onLogin,
  onPairDevice,
}: AuthGateProps) {
  const [tab, setTab] = useState<AuthModeTab>(
    typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('view') === 'android' &&
      !authStatus.setupRequired
      ? 'pair'
      : 'owner'
  );
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [deviceName, setDeviceName] = useState('Mobile Companion');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (passphrase.trim().length < 8) {
      setError('Passphrase must be at least 8 characters long.');
      return;
    }
    if (passphrase !== confirmPassphrase) {
      setError('Passphrases do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await onSetupOwner(passphrase);
      if (!res.ok) setError(res.error || 'Could not configure authentication.');
      else {
        setPassphrase('');
        setConfirmPassphrase('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!passphrase) {
      setError('Enter your Jarvis passphrase.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await onLogin(passphrase);
      if (!res.ok) setError(res.error || 'Authentication failed.');
      else setPassphrase('');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\d{6}$/.test(pairCode.trim())) {
      setError('Enter the 6-digit pairing code shown on the desktop.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await onPairDevice({
        code: pairCode.trim(),
        name: deviceName.trim() || 'Mobile Companion',
      });
      if (!res.ok) setError(res.error || 'Pairing failed.');
      else setPairCode('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="spatial-canvas flex min-h-screen items-center justify-center px-4 py-10 text-slate-100">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center space-y-2">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-300/30 bg-sky-500/15 text-sky-200">
            {authStatus.setupRequired ? (
              <ShieldCheck className="h-6 w-6" />
            ) : (
              <Lock className="h-6 w-6" />
            )}
          </div>
          <h1 className="font-display text-2xl font-semibold tracking-[0.14em] text-sky-100 glass-glow-text">
            JARVIS
          </h1>
          <p className="text-xs text-slate-400">
            {authStatus.bindScope === 'loopback'
              ? 'Bound locally to 127.0.0.1 (Loopback Only)'
              : 'LAN companion access active · Authentication required'}
          </p>
        </div>

        <GlassSurface className="p-6 space-y-5">
          {!authStatus.setupRequired && (
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-950/70 p-1">
              <button
                type="button"
                onClick={() => {
                  setTab('owner');
                  setError(null);
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                  tab === 'owner'
                    ? 'bg-sky-400 text-slate-950'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <KeyRound className="h-3.5 w-3.5" />
                Owner Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('pair');
                  setError(null);
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                  tab === 'pair'
                    ? 'bg-sky-400 text-slate-950'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
                Pair Device
              </button>
            </div>
          )}

          {notice && (
            <div className="rounded-xl border border-amber-400/35 bg-amber-950/35 px-3.5 py-2.5 text-xs text-amber-100">
              {notice}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-400/35 bg-rose-950/35 px-3.5 py-2.5 text-xs text-rose-100"
            >
              {error}
            </div>
          )}

          {authStatus.authMode === 'store-error' ? (
            <div className="space-y-2 rounded-xl border border-rose-400/35 bg-rose-950/35 p-4 text-xs text-rose-100">
              <div className="font-semibold">Authentication Store Unavailable</div>
              <p className="leading-relaxed text-rose-100/90">
                Jarvis cannot read or verify the local authentication store and has refused to reset authentication automatically. Restore the backup or inspect the configuration directory locally on the host computer.
              </p>
            </div>
          ) : tab === 'owner' && authStatus.setupRequired && authStatus.setupAllowed === false ? (
            <div className="space-y-2 rounded-xl border border-amber-400/35 bg-amber-950/35 p-4 text-xs text-amber-100">
              <div className="font-semibold">Local Setup Required</div>
              <p className="leading-relaxed text-amber-100/90">
                Initial owner passphrase setup cannot be completed from a remote or proxied network connection. Open Jarvis directly on the host computer (localhost or the desktop app) to finish setup first.
              </p>
            </div>
          ) : tab === 'owner' && authStatus.setupRequired ? (
            <form onSubmit={handleSetupSubmit} className="space-y-4">
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  First-Run Security Setup
                </h2>
                <p className="text-xs leading-relaxed text-slate-400">
                  Set an owner passphrase to protect Jarvis APIs, WebSocket telemetry, memory, and 3D printer controls. Stored securely as a salted cryptographic hash.
                </p>
              </div>
              <label className="block space-y-1 text-xs text-slate-300">
                <span>Owner Passphrase (min. 8 characters)</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Create a strong passphrase"
                  className="w-full rounded-xl border border-sky-200/15 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-100"
                />
              </label>
              <label className="block space-y-1 text-xs text-slate-300">
                <span>Confirm Passphrase</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassphrase}
                  onChange={(e) => setConfirmPassphrase(e.target.value)}
                  placeholder="Repeat passphrase"
                  className="w-full rounded-xl border border-sky-200/15 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-100"
                />
              </label>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-sky-400 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-sky-300 disabled:opacity-50"
              >
                {submitting ? 'Securing Runtime…' : 'Set Passphrase & Unlock Jarvis'}
              </button>
            </form>
          ) : tab === 'owner' ? (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Unlock Jarvis
                </h2>
                <p className="text-xs text-slate-400">
                  {authStatus.authMode === 'env-password'
                    ? 'Sign in with the configured JARVIS_ADMIN_PASSWORD.'
                    : 'Enter your local owner passphrase to start an authenticated session.'}
                </p>
              </div>
              <label className="block space-y-1 text-xs text-slate-300">
                <span>Passphrase</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Enter passphrase"
                  className="w-full rounded-xl border border-sky-200/15 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-100"
                />
              </label>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-sky-400 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-sky-300 disabled:opacity-50"
              >
                {submitting ? 'Verifying…' : 'Sign In'}
              </button>
            </form>
          ) : (
            <form onSubmit={handlePairSubmit} className="space-y-4">
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Pair Companion Device
                </h2>
                <p className="text-xs text-slate-400">
                  Generate a pairing QR code on the authenticated desktop (Devices tab) and enter the 6-digit one-time code. Repeated invalid attempts trigger a temporary lockout.
                </p>
              </div>
              <label className="block space-y-1 text-xs text-slate-300">
                <span>Device Name</span>
                <input
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="e.g. Pixel 9"
                  className="w-full rounded-xl border border-sky-200/15 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-100"
                />
              </label>
              <label className="block space-y-1 text-xs text-slate-300">
                <span>6-Digit Pairing Code</span>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="w-full rounded-xl border border-sky-200/15 bg-slate-950/80 px-3.5 py-2.5 font-mono text-base tracking-[0.35em] text-slate-100 tabular-nums"
                />
              </label>
              <button
                type="submit"
                disabled={submitting || pairCode.length !== 6}
                className="w-full rounded-xl bg-emerald-400 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-emerald-300 disabled:opacity-50"
              >
                {submitting ? 'Pairing…' : 'Authenticate & Pair Device'}
              </button>
            </form>
          )}
        </GlassSurface>

        <p className="text-center text-[11px] text-slate-500">
          Sessions use HttpOnly cookies · No credentials are stored in URLs or localStorage
        </p>
      </div>
    </div>
  );
}
