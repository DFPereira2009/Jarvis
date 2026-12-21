import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type http from 'node:http';
import type { NetworkMode } from '../src/shared/types';

export const SESSION_COOKIE_NAME = 'jarvis_session';
export const PAIRING_TTL_MS = 2 * 60 * 1000; // 2 minutes
export const MAX_ACTIVE_PAIRING_SESSIONS = 10;
export const OWNER_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DESKTOP_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEVICE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const MAX_FAILED_AUTH_ATTEMPTS = 5;
export const AUTH_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
export const BASE_LOCKOUT_MS = 15 * 1000; // 15 seconds, doubles per lockout wave
export const MAX_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes max

export type PrincipalKind = 'owner' | 'desktop' | 'device';
export type AuthStoreStatus = 'ok' | 'missing' | 'corrupt' | 'unreadable' | 'dpapi_unavailable';

export interface StoredOwnerCredential {
  salt: string;
  hash: string;
  createdAt: string;
}

export interface StoredSessionRecord {
  id: string;
  kind: PrincipalKind;
  deviceId: string | null;
  label: string;
  tokenHash: string;
  fingerprint: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string;
  revokedAt: string | null;
}

export interface PublicPrincipal {
  id: string;
  kind: PrincipalKind;
  deviceId: string | null;
  label: string;
  fingerprint: string;
  expiresAt: string;
}

interface AuthStoreFileV1 {
  version: 1;
  ownerCredential: StoredOwnerCredential | null;
  sessions: StoredSessionRecord[];
}

interface AuthStoreFileV2Dpapi {
  version: 2;
  protection: 'dpapi-current-user';
  payload: string;
}

export interface DpapiProvider {
  available(): boolean;
  protect(plainBase64: string): string;
  unprotect(protectedBase64: string): string;
}

export interface FileAclResult {
  ok: boolean;
  applied: boolean;
  error?: string;
}

export type FileAclApplier = (targetPath: string, isDirectory?: boolean) => FileAclResult;

export interface InternalPairingRecord {
  pairingId: string;
  tokenHash: string;
  codeHash: string;
  expiresAt: string;
  hostHint: string;
  networkMode: NetworkMode;
  used: boolean;
  locked: boolean;
  failedAttempts: number;
  createdAt: string;
}

export interface ResolvedNetworkBinding {
  host: string;
  port: number;
  scope: 'loopback' | 'lan';
  source: 'default' | 'config' | 'env' | 'fallback';
  lanEnabled: boolean;
  warning: string | null;
}

export interface AuthCheckResult {
  ok: boolean;
  statusCode: number;
  code?: 'UNAUTHORIZED' | 'SESSION_EXPIRED' | 'CSRF_REJECTED';
  error?: string;
  principal?: PublicPrincipal;
  sessionId?: string;
  authMethod?: 'bearer' | 'cookie';
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

interface RateBucket {
  failures: number[];
  lockoutWaves: number;
  lockedUntil: number;
  lastTouched: number;
}

const HEX_PATTERN = /^[0-9a-f]+$/i;
const SID_PATTERN = /S-1-\d+(?:-\d+)+/;
const EXACT_SID_PATTERN = /^S-1-\d+(?:-\d+)+$/;

export function normalizeIpAddress(raw: string): string {
  const trimmed = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!trimmed) return '';
  if (trimmed.startsWith('::ffff:')) {
    const mapped = trimmed.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return mapped;
    }
  }
  return trimmed;
}

export function isLoopbackHost(host: string): boolean {
  const normalized = normalizeIpAddress(host);
  if (!normalized) return false;
  if (normalized === 'localhost' || normalized === '::1') {
    return true;
  }
  if (net.isIPv4(normalized)) {
    return normalized.startsWith('127.');
  }
  return false;
}

export function isValidBindHost(host: string): boolean {
  const normalized = normalizeIpAddress(host);
  if (!normalized) return false;
  if (normalized === 'localhost') return true;
  return net.isIP(normalized) !== 0;
}

export function hasProxyForwardingHeaders(req: http.IncomingMessage): boolean {
  for (const name of ['x-forwarded-for', 'forwarded', 'x-real-ip'] as const) {
    const value = req.headers[name];
    if (typeof value === 'string' && value.trim().length > 0) {
      return true;
    }
    if (Array.isArray(value) && value.some((v) => typeof v === 'string' && v.trim().length > 0)) {
      return true;
    }
  }
  return false;
}

export function isDirectLoopbackRequest(req: http.IncomingMessage): boolean {
  const remoteIp = getClientIp(req);
  if (!isLoopbackHost(remoteIp)) {
    return false;
  }
  return !hasProxyForwardingHeaders(req);
}

export function resolveNetworkBinding(options: {
  envHost?: string;
  configBindHost: string;
  allowLanCompanion: boolean;
  port: number;
}): ResolvedNetworkBinding {
  const port = options.port;
  const envHost = typeof options.envHost === 'string' ? options.envHost.trim() : '';

  if (envHost) {
    if (isValidBindHost(envHost)) {
      const loopback = isLoopbackHost(envHost);
      return {
        host: envHost,
        port,
        scope: loopback ? 'loopback' : 'lan',
        source: 'env',
        lanEnabled: !loopback,
        warning: loopback
          ? null
          : `JARVIS_HOST=${envHost} explicitly overrides the 127.0.0.1 default; authentication remains enforced on all protected routes.`,
      };
    }
    return {
      host: '127.0.0.1',
      port,
      scope: 'loopback',
      source: 'fallback',
      lanEnabled: false,
      warning: `Invalid JARVIS_HOST value ignored; falling back to 127.0.0.1.`,
    };
  }

  const configHost = typeof options.configBindHost === 'string' ? options.configBindHost.trim() : '';
  if (configHost && isValidBindHost(configHost)) {
    if (isLoopbackHost(configHost)) {
      return {
        host: configHost,
        port,
        scope: 'loopback',
        source: 'config',
        lanEnabled: false,
        warning: null,
      };
    }

    if (options.allowLanCompanion) {
      return {
        host: configHost,
        port,
        scope: 'lan',
        source: 'config',
        lanEnabled: true,
        warning: `LAN companion binding is active on ${configHost}:${port}. Ensure all companion devices are paired and revoked when no longer needed.`,
      };
    }

    return {
      host: '127.0.0.1',
      port,
      scope: 'loopback',
      source: 'fallback',
      lanEnabled: false,
      warning: `Configured bindHost "${configHost}" requires explicitly enabling "Allow LAN Companion" in Settings. Falling back to 127.0.0.1.`,
    };
  }

  return {
    host: '127.0.0.1',
    port,
    scope: 'loopback',
    source: 'default',
    lanEnabled: false,
    warning: configHost
      ? `Configured bindHost "${configHost}" is invalid; falling back to 127.0.0.1.`
      : null,
  };
}

export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function generatePairingCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function hashPassphrase(
  passphrase: string,
  existingSaltHex?: string
): { salt: string; hash: string } {
  const salt = existingSaltHex
    ? Buffer.from(existingSaltHex, 'hex')
    : crypto.randomBytes(16);
  const derived = crypto.scryptSync(passphrase, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
  });
  return {
    salt: salt.toString('hex'),
    hash: derived.toString('hex'),
  };
}

export function verifyPassphrase(
  passphrase: string,
  storedHashHex: string,
  saltHex: string
): boolean {
  if (!passphrase || !storedHashHex || !saltHex) return false;
  try {
    const derived = hashPassphrase(passphrase, saltHex).hash;
    return safeEqualHex(derived, storedHashHex);
  } catch {
    return false;
  }
}

export function getClientIp(req: http.IncomingMessage): string {
  const raw = req.socket?.remoteAddress;
  if (typeof raw !== 'string' || !raw.trim()) return 'unknown';
  return normalizeIpAddress(raw) || 'unknown';
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function isHttpsRequest(req: http.IncomingMessage): boolean {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    const first = forwardedProto.split(',')[0]?.trim().toLowerCase();
    if (first === 'https') return true;
  }
  return Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
}

export function buildSessionCookieHeader(
  token: string,
  maxAgeSeconds: number,
  https: boolean
): string {
  const encoded = encodeURIComponent(token);
  const clampedAge = Math.max(0, Math.floor(maxAgeSeconds));
  if (https) {
    return `${SESSION_COOKIE_NAME}=${encoded}; Path=/; Max-Age=${clampedAge}; HttpOnly; Secure; SameSite=None; Partitioned`;
  }
  return `${SESSION_COOKIE_NAME}=${encoded}; Path=/; Max-Age=${clampedAge}; HttpOnly; SameSite=Strict`;
}

export function clearSessionCookieHeader(https: boolean): string {
  if (https) {
    return `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`;
  }
  return `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`;
}

function getExpectedHost(req: http.IncomingMessage): string {
  const forwardedHost = req.headers['x-forwarded-host'];
  if (typeof forwardedHost === 'string' && forwardedHost.trim()) {
    return forwardedHost.split(',')[0].trim().toLowerCase();
  }
  const host = req.headers.host;
  return typeof host === 'string' ? host.trim().toLowerCase() : '';
}

function isSameOriginHeader(req: http.IncomingMessage, requireSchemeMatch = false): boolean {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin.trim()) {
    return false;
  }
  try {
    const parsedOrigin = new URL(origin.trim());
    if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
      return false;
    }
    if (requireSchemeMatch) {
      const expectedProto = isHttpsRequest(req) ? 'https:' : 'http:';
      if (parsedOrigin.protocol !== expectedProto) {
        return false;
      }
    }
    const originHost = parsedOrigin.host.toLowerCase();
    const expectedHost = getExpectedHost(req);
    return Boolean(expectedHost) && originHost === expectedHost;
  } catch {
    return false;
  }
}

export function isCookieCsrfAllowed(req: http.IncomingMessage, isWebSocketUpgrade = false): boolean {
  if (isWebSocketUpgrade) {
    // Browser cookie-authenticated WebSocket upgrades MUST include a valid same-origin Origin header.
    // Missing, "null", malformed, wrong-scheme, or cross-origin Origin headers are strictly rejected.
    return isSameOriginHeader(req, true);
  }

  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  // If a browser attached an Origin header on a mutation, reject cross-origin even if a custom header is present.
  const hasOriginHeader = typeof req.headers.origin === 'string' && req.headers.origin.trim().length > 0;
  if (hasOriginHeader) {
    return isSameOriginHeader(req, false);
  }

  const xRequestedWith = req.headers['x-requested-with'];
  if (typeof xRequestedWith === 'string' && xRequestedWith.trim() === 'JarvisClient') {
    return true;
  }

  return false;
}

export function buildWindowsIcaclsArgs(targetPath: string, userSid: string, isDirectory: boolean): string[] {
  const resolved = path.resolve(targetPath);
  const cleanSid = userSid.trim();
  if (!EXACT_SID_PATTERN.test(cleanSid)) {
    throw new Error('Invalid Windows user SID for ACL restriction.');
  }
  const grant = isDirectory ? `*${cleanSid}:(OI)(CI)(F)` : `*${cleanSid}:(F)`;
  return [resolved, '/inheritance:r', '/grant:r', grant];
}

function getCurrentWindowsSid(): string | null {
  if (process.platform !== 'win32') return null;
  const output = execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf-8',
    windowsHide: true,
    timeout: 5000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const match = SID_PATTERN.exec(output);
  return match ? match[0] : null;
}

export function restrictFileAcl(targetPath: string, isDirectory = false): FileAclResult {
  const resolved = path.resolve(targetPath);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(resolved, isDirectory ? 0o700 : 0o600);
      return { ok: true, applied: true };
    } catch (err) {
      return {
        ok: false,
        applied: false,
        error: err instanceof Error ? err.message : 'Unable to update POSIX file permissions.',
      };
    }
  }

  try {
    const sid = getCurrentWindowsSid();
    if (!sid) {
      return { ok: false, applied: false, error: 'Unable to determine current Windows user SID.' };
    }
    const args = buildWindowsIcaclsArgs(resolved, sid, isDirectory);
    execFileSync('icacls', args, {
      encoding: 'utf-8',
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, applied: true };
  } catch (err) {
    return {
      ok: false,
      applied: false,
      error: err instanceof Error ? err.message : 'Failed to restrict Windows NTFS ACL.',
    };
  }
}

export function createWindowsDpapiProvider(): DpapiProvider {
  let availabilityChecked = false;
  let isAvailable = false;

  const protectScript =
    'Add-Type -AssemblyName System.Security; ' +
    '$b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ' +
    '$p = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
    '[Console]::Out.Write([Convert]::ToBase64String($p))';

  const unprotectScript =
    'Add-Type -AssemblyName System.Security; ' +
    '$p = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); ' +
    '$b = [System.Security.Cryptography.ProtectedData]::Unprotect($p, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
    '[Console]::Out.Write([Convert]::ToBase64String($b))';

  const runPs = (script: string, stdin: string): string =>
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      input: stdin,
      encoding: 'utf-8',
      windowsHide: true,
      timeout: 8000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();

  return {
    available(): boolean {
      if (process.platform !== 'win32') return false;
      if (availabilityChecked) return isAvailable;
      availabilityChecked = true;
      try {
        const probe = Buffer.from('jarvis-dpapi-probe', 'utf8').toString('base64');
        const wrapped = runPs(protectScript, probe);
        const unwrapped = runPs(unprotectScript, wrapped);
        isAvailable = unwrapped === probe;
      } catch {
        isAvailable = false;
      }
      return isAvailable;
    },
    protect(plainBase64: string): string {
      if (process.platform !== 'win32') {
        throw new Error('Windows DPAPI is only available on win32.');
      }
      return runPs(protectScript, plainBase64);
    },
    unprotect(protectedBase64: string): string {
      if (process.platform !== 'win32') {
        throw new Error('Windows DPAPI is only available on win32.');
      }
      return runPs(unprotectScript, protectedBase64);
    },
  };
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function isValidOwnerCredential(value: unknown): value is StoredOwnerCredential {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.salt === 'string' &&
    rec.salt.length >= 16 &&
    HEX_PATTERN.test(rec.salt) &&
    typeof rec.hash === 'string' &&
    rec.hash.length === 128 &&
    HEX_PATTERN.test(rec.hash) &&
    isValidIsoTimestamp(rec.createdAt)
  );
}

function isValidSessionRecord(value: unknown): value is StoredSessionRecord {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === 'string' &&
    rec.id.trim().length > 0 &&
    (rec.kind === 'owner' || rec.kind === 'device') &&
    (rec.deviceId === null || typeof rec.deviceId === 'string') &&
    typeof rec.label === 'string' &&
    typeof rec.tokenHash === 'string' &&
    rec.tokenHash.length === 64 &&
    HEX_PATTERN.test(rec.tokenHash) &&
    typeof rec.fingerprint === 'string' &&
    isValidIsoTimestamp(rec.createdAt) &&
    isValidIsoTimestamp(rec.expiresAt) &&
    isValidIsoTimestamp(rec.lastUsedAt) &&
    (rec.revokedAt === null || isValidIsoTimestamp(rec.revokedAt))
  );
}

function validateV1StorePayload(raw: unknown): AuthStoreFileV1 | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Record<string, unknown>;
  if (parsed.version !== 1 || !Array.isArray(parsed.sessions)) {
    return null;
  }
  let ownerCredential: StoredOwnerCredential | null = null;
  if (parsed.ownerCredential !== null && parsed.ownerCredential !== undefined) {
    if (!isValidOwnerCredential(parsed.ownerCredential)) {
      return null;
    }
    ownerCredential = parsed.ownerCredential;
  }
  for (const s of parsed.sessions) {
    if (!isValidSessionRecord(s)) {
      return null;
    }
  }
  return {
    version: 1,
    ownerCredential,
    sessions: parsed.sessions as StoredSessionRecord[],
  };
}

export class RateLimiter {
  private readonly buckets = new Map<string, RateBucket>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly baseLockoutMs: number;
  private readonly maxLockoutMs: number;

  constructor(options: {
    maxAttempts?: number;
    windowMs?: number;
    baseLockoutMs?: number;
    maxLockoutMs?: number;
  } = {}) {
    this.maxAttempts = options.maxAttempts ?? MAX_FAILED_AUTH_ATTEMPTS;
    this.windowMs = options.windowMs ?? AUTH_WINDOW_MS;
    this.baseLockoutMs = options.baseLockoutMs ?? BASE_LOCKOUT_MS;
    this.maxLockoutMs = options.maxLockoutMs ?? MAX_LOCKOUT_MS;
  }

  private getOrCreate(key: string, now: number): RateBucket {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { failures: [], lockoutWaves: 0, lockedUntil: 0, lastTouched: now };
      this.buckets.set(key, bucket);
    }
    bucket.failures = bucket.failures.filter((ts) => now - ts < this.windowMs);
    bucket.lastTouched = now;
    return bucket;
  }

  public check(key: string, now = Date.now()): RateLimitDecision {
    const bucket = this.buckets.get(key);
    if (!bucket) {
      return { allowed: true, retryAfterSeconds: 0, remaining: this.maxAttempts };
    }
    bucket.failures = bucket.failures.filter((ts) => now - ts < this.windowMs);
    if (bucket.lockedUntil > now) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000)),
        remaining: 0,
      };
    }
    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: Math.max(0, this.maxAttempts - bucket.failures.length),
    };
  }

  public recordFailure(key: string, now = Date.now()): RateLimitDecision {
    const bucket = this.getOrCreate(key, now);
    bucket.failures.push(now);

    if (bucket.failures.length >= this.maxAttempts) {
      const lockoutMs = Math.min(
        this.maxLockoutMs,
        this.baseLockoutMs * 2 ** bucket.lockoutWaves
      );
      bucket.lockoutWaves += 1;
      bucket.lockedUntil = now + lockoutMs;
      bucket.failures = [];
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(lockoutMs / 1000)),
        remaining: 0,
      };
    }

    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: Math.max(0, this.maxAttempts - bucket.failures.length),
    };
  }

  public reset(key: string): void {
    this.buckets.delete(key);
  }

  public prune(now = Date.now()): number {
    let removed = 0;
    const staleThreshold = Math.max(this.windowMs * 2, this.maxLockoutMs);
    for (const [key, bucket] of this.buckets.entries()) {
      const unlocked = bucket.lockedUntil <= now;
      const activeFailures = bucket.failures.some((ts) => now - ts < this.windowMs);
      if (unlocked && !activeFailures && now - bucket.lastTouched > staleThreshold) {
        this.buckets.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public size(): number {
    return this.buckets.size;
  }
}

export interface AuthManagerOptions {
  configDir: string;
  desktopBootstrapToken?: string;
  adminPasswordEnv?: string;
  ownerSessionTtlMs?: number;
  deviceSessionTtlMs?: number;
  pairingTtlMs?: number;
  now?: () => number;
  dpapi?: DpapiProvider;
  aclApplier?: FileAclApplier;
}

export class AuthManager {
  public readonly storePath: string;
  public readonly loginLimiter: RateLimiter;
  public readonly setupLimiter: RateLimiter;
  public readonly pairingIpLimiter: RateLimiter;
  public readonly pairingDeviceLimiter: RateLimiter;

  private readonly now: () => number;
  private readonly ownerSessionTtlMs: number;
  private readonly deviceSessionTtlMs: number;
  private readonly pairingTtlMs: number;
  private readonly dpapi: DpapiProvider;
  private readonly aclApplier: FileAclApplier;
  private readonly adminPasswordEnvHash: StoredOwnerCredential | null;
  private readonly desktopSession: StoredSessionRecord | null;
  private readonly pairingSessions = new Map<string, InternalPairingRecord>();
  private state: AuthStoreFileV1;
  private storeStatus: AuthStoreStatus = 'missing';
  private storeError: string | null = null;
  private dpapiWarningLogged = false;

  constructor(options: AuthManagerOptions) {
    this.now = options.now ?? (() => Date.now());
    this.ownerSessionTtlMs = options.ownerSessionTtlMs ?? OWNER_SESSION_TTL_MS;
    this.deviceSessionTtlMs = options.deviceSessionTtlMs ?? DEVICE_SESSION_TTL_MS;
    this.pairingTtlMs = options.pairingTtlMs ?? PAIRING_TTL_MS;
    this.dpapi = options.dpapi ?? createWindowsDpapiProvider();
    this.aclApplier = options.aclApplier ?? restrictFileAcl;
    this.storePath = path.join(path.resolve(options.configDir), 'auth-store.json');

    this.loginLimiter = new RateLimiter();
    this.setupLimiter = new RateLimiter();
    this.pairingIpLimiter = new RateLimiter();
    this.pairingDeviceLimiter = new RateLimiter();

    const envPw = typeof options.adminPasswordEnv === 'string' ? options.adminPasswordEnv.trim() : '';
    this.adminPasswordEnvHash = envPw
      ? { ...hashPassphrase(envPw), createdAt: new Date(this.now()).toISOString() }
      : null;

    const desktopToken =
      typeof options.desktopBootstrapToken === 'string' ? options.desktopBootstrapToken.trim() : '';
    if (desktopToken && desktopToken.length >= 24) {
      const createdAtMs = this.now();
      const tokenHash = hashToken(desktopToken);
      this.desktopSession = {
        id: 'sess-desktop-runtime',
        kind: 'desktop',
        deviceId: null,
        label: 'Jarvis Desktop Shell',
        tokenHash,
        fingerprint: tokenHash.slice(0, 16),
        createdAt: new Date(createdAtMs).toISOString(),
        expiresAt: new Date(createdAtMs + DESKTOP_SESSION_TTL_MS).toISOString(),
        lastUsedAt: new Date(createdAtMs).toISOString(),
        revokedAt: null,
      };
    } else {
      this.desktopSession = null;
    }

    this.state = this.load();
    if (this.isStoreHealthy()) {
      this.pruneExpired();
    }
  }

  public getStoreStatus(): AuthStoreStatus {
    return this.storeStatus;
  }

  public getStoreError(): string | null {
    return this.storeError;
  }

  public isStoreHealthy(): boolean {
    return this.storeStatus === 'ok' || this.storeStatus === 'missing';
  }

  private ensureDir(): void {
    const dir = path.dirname(this.storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    this.aclApplier(dir, true);
  }

  private load(): AuthStoreFileV1 {
    const empty: AuthStoreFileV1 = { version: 1, ownerCredential: null, sessions: [] };
    if (!fs.existsSync(this.storePath)) {
      this.storeStatus = 'missing';
      this.storeError = null;
      return empty;
    }

    let rawContent: string;
    try {
      rawContent = fs.readFileSync(this.storePath, 'utf-8');
    } catch {
      this.storeStatus = 'unreadable';
      this.storeError = 'Authentication store cannot be read. Refusing to reset authentication.';
      return empty;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      this.storeStatus = 'corrupt';
      this.storeError = 'Authentication store is corrupted (invalid JSON). Refusing to reset authentication.';
      return empty;
    }

    if (parsed && typeof parsed === 'object') {
      const candidate = parsed as Partial<AuthStoreFileV2Dpapi>;
      if (candidate.version === 2 && candidate.protection === 'dpapi-current-user') {
        if (typeof candidate.payload !== 'string' || !candidate.payload.trim()) {
          this.storeStatus = 'corrupt';
          this.storeError = 'Protected authentication store payload is invalid.';
          return empty;
        }
        if (!this.dpapi.available()) {
          this.storeStatus = 'dpapi_unavailable';
          this.storeError =
            'Authentication store is protected with Windows DPAPI, which is unavailable in this runtime. Refusing to reset authentication.';
          return empty;
        }
        try {
          const decryptedBase64 = this.dpapi.unprotect(candidate.payload);
          const innerJson = Buffer.from(decryptedBase64, 'base64').toString('utf-8');
          const validatedInner = validateV1StorePayload(JSON.parse(innerJson));
          if (!validatedInner) {
            this.storeStatus = 'corrupt';
            this.storeError = 'Decrypted authentication store payload is invalid.';
            return empty;
          }
          this.storeStatus = 'ok';
          this.storeError = null;
          return validatedInner;
        } catch {
          this.storeStatus = 'dpapi_unavailable';
          this.storeError =
            'Unable to decrypt Windows DPAPI authentication store for the current user account. Refusing to reset authentication.';
          return empty;
        }
      }
    }

    const validated = validateV1StorePayload(parsed);
    if (!validated) {
      this.storeStatus = 'corrupt';
      this.storeError = 'Authentication store schema is invalid. Refusing to reset authentication.';
      return empty;
    }

    this.storeStatus = 'ok';
    this.storeError = null;
    return validated;
  }

  private serializeForDisk(state: AuthStoreFileV1): string {
    const plainJson = JSON.stringify(state, null, 2);
    if (this.dpapi.available()) {
      const plainBase64 = Buffer.from(plainJson, 'utf-8').toString('base64');
      const protectedPayload = this.dpapi.protect(plainBase64);
      const envelope: AuthStoreFileV2Dpapi = {
        version: 2,
        protection: 'dpapi-current-user',
        payload: protectedPayload,
      };
      return JSON.stringify(envelope, null, 2);
    }

    if (process.platform === 'win32' && !this.dpapiWarningLogged) {
      this.dpapiWarningLogged = true;
      console.warn(
        '[Auth Security] Windows DPAPI is unavailable; storing hashed credentials protected by NTFS ACLs only.'
      );
    }
    return plainJson;
  }

  private persist(): void {
    if (!this.isStoreHealthy()) {
      throw new Error(this.storeError || 'Authentication store is unavailable; refusing to overwrite.');
    }

    this.ensureDir();
    const tmp = `${this.storePath}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    const serialized = this.serializeForDisk(this.state);

    try {
      // Create empty file with strict permissions before writing sensitive store contents
      fs.writeFileSync(tmp, '', { encoding: 'utf-8', mode: 0o600 });
      const tmpAcl = this.aclApplier(tmp, false);
      if (!tmpAcl.ok && process.platform === 'win32') {
        throw new Error(tmpAcl.error || 'Failed to apply restrictive ACL to temporary auth store.');
      }

      fs.writeFileSync(tmp, serialized, { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmp, this.storePath);

      const finalAcl = this.aclApplier(this.storePath, false);
      if (!finalAcl.ok && process.platform === 'win32') {
        throw new Error(finalAcl.error || 'Failed to apply restrictive ACL to auth store.');
      }
      this.storeStatus = 'ok';
      this.storeError = null;
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // Ignore temp cleanup failure
      }
      throw err;
    }
  }

  private toPublicPrincipal(rec: StoredSessionRecord): PublicPrincipal {
    return {
      id: rec.id,
      kind: rec.kind,
      deviceId: rec.deviceId,
      label: rec.label,
      fingerprint: rec.fingerprint,
      expiresAt: rec.expiresAt,
    };
  }

  public isEnvPasswordConfigured(): boolean {
    return this.adminPasswordEnvHash !== null;
  }

  public isSetupRequired(): boolean {
    if (this.adminPasswordEnvHash !== null) return false;
    if (!this.isStoreHealthy()) return false;
    return this.state.ownerCredential === null;
  }

  public getAuthMode(): 'env-password' | 'local-passphrase' | 'setup-required' | 'store-error' {
    if (this.adminPasswordEnvHash) return 'env-password';
    if (!this.isStoreHealthy()) return 'store-error';
    if (this.state.ownerCredential) return 'local-passphrase';
    return 'setup-required';
  }

  public canPerformFirstRunSetup(req: http.IncomingMessage): {
    allowed: boolean;
    via?: 'desktop' | 'loopback';
    reason?: string;
  } {
    const authCheck = this.authenticateRequest(req, false);
    if (authCheck.ok && authCheck.principal?.kind === 'desktop') {
      return { allowed: true, via: 'desktop' };
    }
    if (isDirectLoopbackRequest(req)) {
      return { allowed: true, via: 'loopback' };
    }
    return {
      allowed: false,
      reason: 'First-run owner setup is only allowed from localhost or the Jarvis desktop app.',
    };
  }

  public setupOwnerPassphrase(
    passphrase: string,
    clientIp: string
  ): {
    ok: boolean;
    statusCode: number;
    error?: string;
    retryAfterSeconds?: number;
    token?: string;
    expiresInSeconds?: number;
    principal?: PublicPrincipal;
  } {
    const normalizedIp = normalizeIpAddress(clientIp) || 'unknown';
    const setupKey = `setup:${normalizedIp}`;
    const limit = this.setupLimiter.check(setupKey, this.now());
    if (!limit.allowed) {
      return {
        ok: false,
        statusCode: 429,
        error: 'Too many setup attempts. Please wait before trying again.',
        retryAfterSeconds: limit.retryAfterSeconds,
      };
    }

    if (this.adminPasswordEnvHash !== null) {
      return {
        ok: false,
        statusCode: 409,
        error: 'Owner authentication is already configured via JARVIS_ADMIN_PASSWORD.',
      };
    }

    if (!this.isStoreHealthy()) {
      return {
        ok: false,
        statusCode: 503,
        error: this.storeError || 'Authentication store is unavailable; refusing to reset authentication.',
      };
    }

    if (this.state.ownerCredential !== null) {
      return {
        ok: false,
        statusCode: 409,
        error: 'Owner authentication is already configured.',
      };
    }

    const trimmed = passphrase.trim();
    if (trimmed.length < 8) {
      this.setupLimiter.recordFailure(setupKey, this.now());
      return {
        ok: false,
        statusCode: 400,
        error: 'Passphrase must be at least 8 characters.',
      };
    }

    const { salt, hash } = hashPassphrase(trimmed);
    const prevCredential = this.state.ownerCredential;
    const prevSessions = [...this.state.sessions];
    const createdAtMs = this.now();
    const token = generateSecureToken(32);
    const tokenHash = hashToken(token);
    const record: StoredSessionRecord = {
      id: `sess-${crypto.randomUUID().slice(0, 12)}`,
      kind: 'owner',
      deviceId: null,
      label: 'Owner Session',
      tokenHash,
      fingerprint: tokenHash.slice(0, 16),
      createdAt: new Date(createdAtMs).toISOString(),
      expiresAt: new Date(createdAtMs + this.ownerSessionTtlMs).toISOString(),
      lastUsedAt: new Date(createdAtMs).toISOString(),
      revokedAt: null,
    };

    this.state.ownerCredential = {
      salt,
      hash,
      createdAt: new Date(createdAtMs).toISOString(),
    };
    this.state.sessions.push(record);

    try {
      this.persist();
    } catch {
      this.state.ownerCredential = prevCredential;
      this.state.sessions = prevSessions;
      return {
        ok: false,
        statusCode: 503,
        error: 'Unable to persist authentication credentials safely.',
      };
    }

    this.setupLimiter.reset(setupKey);
    return {
      ok: true,
      statusCode: 201,
      token,
      expiresInSeconds: Math.floor(this.ownerSessionTtlMs / 1000),
      principal: this.toPublicPrincipal(record),
    };
  }

  public loginWithPassphrase(
    passphrase: string,
    clientIp: string,
    label = 'Owner Web Session'
  ): {
    ok: boolean;
    statusCode: number;
    error?: string;
    retryAfterSeconds?: number;
    token?: string;
    expiresInSeconds?: number;
    principal?: PublicPrincipal;
  } {
    const normalizedIp = normalizeIpAddress(clientIp) || 'unknown';
    const key = `login:${normalizedIp}`;
    const limit = this.loginLimiter.check(key, this.now());
    if (!limit.allowed) {
      return {
        ok: false,
        statusCode: 429,
        error: `Too many failed sign-in attempts. Locked out for ${limit.retryAfterSeconds}s.`,
        retryAfterSeconds: limit.retryAfterSeconds,
      };
    }

    if (!this.adminPasswordEnvHash && !this.isStoreHealthy()) {
      return {
        ok: false,
        statusCode: 503,
        error: this.storeError || 'Authentication store is unavailable.',
      };
    }

    const activeCredential = this.adminPasswordEnvHash ?? this.state.ownerCredential;
    if (!activeCredential) {
      return {
        ok: false,
        statusCode: 409,
        error: 'Owner authentication has not been configured yet. Complete first-run setup locally first.',
      };
    }

    const verified = verifyPassphrase(passphrase, activeCredential.hash, activeCredential.salt);
    if (!verified) {
      const failDecision = this.loginLimiter.recordFailure(key, this.now());
      if (!failDecision.allowed) {
        return {
          ok: false,
          statusCode: 429,
          error: `Too many failed sign-in attempts. Locked out for ${failDecision.retryAfterSeconds}s.`,
          retryAfterSeconds: failDecision.retryAfterSeconds,
        };
      }
      return {
        ok: false,
        statusCode: 401,
        error: `Invalid passphrase. ${failDecision.remaining} attempt(s) remaining before temporary lockout.`,
      };
    }

    this.loginLimiter.reset(key);
    try {
      const session = this.createSession({
        kind: 'owner',
        label: label.trim().slice(0, 80) || 'Owner Web Session',
        ttlMs: this.ownerSessionTtlMs,
      });
      return {
        ok: true,
        statusCode: 200,
        token: session.token,
        expiresInSeconds: Math.floor(this.ownerSessionTtlMs / 1000),
        principal: session.principal,
      };
    } catch {
      return {
        ok: false,
        statusCode: 503,
        error: 'Authentication store is unavailable; unable to create session.',
      };
    }
  }

  public createSession(options: {
    kind: 'owner' | 'device';
    deviceId?: string | null;
    label: string;
    ttlMs?: number;
  }): { token: string; principal: PublicPrincipal; expiresInSeconds: number } {
    if (!this.isStoreHealthy()) {
      throw new Error(this.storeError || 'Authentication store is unavailable.');
    }

    this.pruneExpired();
    const token = generateSecureToken(32);
    const tokenHash = hashToken(token);
    const createdAtMs = this.now();
    const ttlMs =
      options.ttlMs ??
      (options.kind === 'device' ? this.deviceSessionTtlMs : this.ownerSessionTtlMs);
    const record: StoredSessionRecord = {
      id: `sess-${crypto.randomUUID().slice(0, 12)}`,
      kind: options.kind,
      deviceId: options.deviceId ?? null,
      label: options.label.trim().slice(0, 80) || 'Jarvis Session',
      tokenHash,
      fingerprint: tokenHash.slice(0, 16),
      createdAt: new Date(createdAtMs).toISOString(),
      expiresAt: new Date(createdAtMs + ttlMs).toISOString(),
      lastUsedAt: new Date(createdAtMs).toISOString(),
      revokedAt: null,
    };

    const prevSessions = [...this.state.sessions];
    this.state.sessions.push(record);
    try {
      this.persist();
    } catch (err) {
      this.state.sessions = prevSessions;
      throw err;
    }

    return {
      token,
      principal: this.toPublicPrincipal(record),
      expiresInSeconds: Math.floor(ttlMs / 1000),
    };
  }

  public verifyToken(token: string): {
    ok: boolean;
    code?: 'UNAUTHORIZED' | 'SESSION_EXPIRED';
    principal?: PublicPrincipal;
    sessionId?: string;
  } {
    const trimmed = token.trim();
    if (!trimmed || trimmed.length < 16 || trimmed.length > 256) {
      return { ok: false, code: 'UNAUTHORIZED' };
    }

    const candidateHash = hashToken(trimmed);
    const nowMs = this.now();

    if (this.desktopSession && !this.desktopSession.revokedAt) {
      if (safeEqualHex(candidateHash, this.desktopSession.tokenHash)) {
        if (Date.parse(this.desktopSession.expiresAt) <= nowMs) {
          return { ok: false, code: 'SESSION_EXPIRED' };
        }
        this.desktopSession.lastUsedAt = new Date(nowMs).toISOString();
        return {
          ok: true,
          principal: this.toPublicPrincipal(this.desktopSession),
          sessionId: this.desktopSession.id,
        };
      }
    }

    if (!this.isStoreHealthy()) {
      return { ok: false, code: 'UNAUTHORIZED' };
    }

    for (const rec of this.state.sessions) {
      if (safeEqualHex(candidateHash, rec.tokenHash)) {
        if (rec.revokedAt) {
          return { ok: false, code: 'UNAUTHORIZED' };
        }
        if (Date.parse(rec.expiresAt) <= nowMs) {
          return { ok: false, code: 'SESSION_EXPIRED' };
        }
        const prevUsed = Date.parse(rec.lastUsedAt) || 0;
        if (nowMs - prevUsed > 60_000) {
          const oldLastUsed = rec.lastUsedAt;
          rec.lastUsedAt = new Date(nowMs).toISOString();
          try {
            this.persist();
          } catch {
            rec.lastUsedAt = oldLastUsed;
          }
        }
        return {
          ok: true,
          principal: this.toPublicPrincipal(rec),
          sessionId: rec.id,
        };
      }
    }

    return { ok: false, code: 'UNAUTHORIZED' };
  }

  public isSessionActive(sessionId: string): boolean {
    const nowMs = this.now();
    if (this.desktopSession && this.desktopSession.id === sessionId) {
      return (
        !this.desktopSession.revokedAt &&
        Date.parse(this.desktopSession.expiresAt) > nowMs
      );
    }
    if (!this.isStoreHealthy()) {
      return false;
    }
    const rec = this.state.sessions.find((s) => s.id === sessionId);
    if (!rec) return false;
    return !rec.revokedAt && Date.parse(rec.expiresAt) > nowMs;
  }

  public extractCredentials(req: http.IncomingMessage): {
    token: string;
    method: 'bearer' | 'cookie';
  } | null {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.trim()) {
      const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
      if (match && match[1]) {
        return { token: match[1], method: 'bearer' };
      }
      return null;
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME];
    if (typeof cookieToken === 'string' && cookieToken.trim()) {
      return { token: cookieToken.trim(), method: 'cookie' };
    }

    return null;
  }

  public authenticateRequest(req: http.IncomingMessage, isWebSocketUpgrade = false): AuthCheckResult {
    const creds = this.extractCredentials(req);
    if (!creds) {
      return {
        ok: false,
        statusCode: 401,
        code: 'UNAUTHORIZED',
        error: 'Authentication required.',
      };
    }

    if (creds.method === 'cookie' && !isCookieCsrfAllowed(req, isWebSocketUpgrade)) {
      return {
        ok: false,
        statusCode: 403,
        code: 'CSRF_REJECTED',
        error: isWebSocketUpgrade
          ? 'WebSocket connection requires a valid same-origin Origin header.'
          : 'Cross-origin request rejected.',
      };
    }

    const verified = this.verifyToken(creds.token);
    if (!verified.ok || !verified.principal || !verified.sessionId) {
      return {
        ok: false,
        statusCode: 401,
        code: verified.code ?? 'UNAUTHORIZED',
        error:
          verified.code === 'SESSION_EXPIRED'
            ? 'Session expired. Please sign in again.'
            : 'Invalid or revoked authentication credentials.',
      };
    }

    return {
      ok: true,
      statusCode: 200,
      principal: verified.principal,
      sessionId: verified.sessionId,
      authMethod: creds.method,
    };
  }

  public revokeSessionById(sessionId: string): boolean {
    if (this.desktopSession && this.desktopSession.id === sessionId) {
      this.desktopSession.revokedAt = new Date(this.now()).toISOString();
      return true;
    }
    const rec = this.state.sessions.find((s) => s.id === sessionId);
    if (!rec || rec.revokedAt) return false;
    rec.revokedAt = new Date(this.now()).toISOString();
    if (this.isStoreHealthy()) {
      try {
        this.persist();
      } catch {
        // Keep revokedAt set in memory so revocation fails closed
      }
    }
    return true;
  }

  public revokeDeviceSessions(deviceId: string): string[] {
    const revokedIds: string[] = [];
    const nowIso = new Date(this.now()).toISOString();
    for (const rec of this.state.sessions) {
      if (rec.kind === 'device' && rec.deviceId === deviceId && !rec.revokedAt) {
        rec.revokedAt = nowIso;
        revokedIds.push(rec.id);
      }
    }
    if (revokedIds.length > 0 && this.isStoreHealthy()) {
      try {
        this.persist();
      } catch {
        // Keep revokedAt set in memory so revocation fails closed
      }
    }
    return revokedIds;
  }

  public createPairingSession(options: {
    hostHint: string;
    networkMode: NetworkMode;
  }): {
    pairingId: string;
    token: string;
    code: string;
    expiresAt: string;
    hostHint: string;
    networkMode: NetworkMode;
    used: false;
  } {
    this.pruneExpired();

    if (this.pairingSessions.size >= MAX_ACTIVE_PAIRING_SESSIONS) {
      const oldestKey = this.pairingSessions.keys().next().value;
      if (oldestKey) this.pairingSessions.delete(oldestKey);
    }

    const pairingId = `pair-${crypto.randomUUID().slice(0, 8)}`;
    const token = generateSecureToken(24);
    const code = generatePairingCode();
    const createdAtMs = this.now();
    const expiresAt = new Date(createdAtMs + this.pairingTtlMs).toISOString();

    this.pairingSessions.set(pairingId, {
      pairingId,
      tokenHash: hashToken(token),
      codeHash: hashToken(code),
      expiresAt,
      hostHint: options.hostHint,
      networkMode: options.networkMode,
      used: false,
      locked: false,
      failedAttempts: 0,
      createdAt: new Date(createdAtMs).toISOString(),
    });

    return {
      pairingId,
      token,
      code,
      expiresAt,
      hostHint: options.hostHint,
      networkMode: options.networkMode,
      used: false,
    };
  }

  public completePairingSession(options: {
    token?: string;
    code?: string;
    clientIp: string;
    deviceKey: string;
    deviceId: string;
    deviceLabel: string;
  }): {
    ok: boolean;
    statusCode: number;
    error?: string;
    retryAfterSeconds?: number;
    networkMode?: NetworkMode;
    sessionToken?: string;
    expiresInSeconds?: number;
    fingerprint?: string;
    principal?: PublicPrincipal;
  } {
    this.pruneExpired();
    const nowMs = this.now();
    const normalizedIp = normalizeIpAddress(options.clientIp) || 'unknown';
    const ipKey = `pair-ip:${normalizedIp}`;
    const devKey = `pair-dev:${options.deviceKey.trim().toLowerCase().slice(0, 64) || 'default'}`;

    const ipCheck = this.pairingIpLimiter.check(ipKey, nowMs);
    if (!ipCheck.allowed) {
      return {
        ok: false,
        statusCode: 429,
        error: `Too many failed pairing attempts from this address. Locked out for ${ipCheck.retryAfterSeconds}s.`,
        retryAfterSeconds: ipCheck.retryAfterSeconds,
      };
    }

    const devCheck = this.pairingDeviceLimiter.check(devKey, nowMs);
    if (!devCheck.allowed) {
      return {
        ok: false,
        statusCode: 429,
        error: `Too many failed pairing attempts for this device. Locked out for ${devCheck.retryAfterSeconds}s.`,
        retryAfterSeconds: devCheck.retryAfterSeconds,
      };
    }

    if (!this.isStoreHealthy()) {
      return {
        ok: false,
        statusCode: 503,
        error: this.storeError || 'Authentication store is unavailable.',
      };
    }

    const suppliedToken = typeof options.token === 'string' ? options.token.trim() : '';
    const suppliedCode = typeof options.code === 'string' ? options.code.trim() : '';

    if (!suppliedToken && !suppliedCode) {
      const failIp = this.pairingIpLimiter.recordFailure(ipKey, nowMs);
      this.pairingDeviceLimiter.recordFailure(devKey, nowMs);
      return {
        ok: false,
        statusCode: failIp.allowed ? 401 : 429,
        retryAfterSeconds: failIp.allowed ? undefined : failIp.retryAfterSeconds,
        error: 'Pairing code or token is required.',
      };
    }

    let matched: InternalPairingRecord | null = null;
    if (suppliedToken) {
      const tHash = hashToken(suppliedToken);
      for (const session of this.pairingSessions.values()) {
        if (safeEqualHex(tHash, session.tokenHash)) {
          matched = session;
          break;
        }
      }
    }

    if (!matched && suppliedCode) {
      const cHash = hashToken(suppliedCode);
      for (const session of this.pairingSessions.values()) {
        if (safeEqualHex(cHash, session.codeHash)) {
          matched = session;
          break;
        }
      }
    }

    const invalid =
      !matched ||
      matched.used ||
      matched.locked ||
      Date.parse(matched.expiresAt) <= nowMs ||
      (suppliedToken && suppliedCode && !safeEqualHex(hashToken(suppliedCode), matched.codeHash));

    if (invalid || !matched) {
      if (matched && !matched.used && !matched.locked) {
        matched.failedAttempts += 1;
        if (matched.failedAttempts >= MAX_FAILED_AUTH_ATTEMPTS) {
          matched.locked = true;
          this.pairingSessions.delete(matched.pairingId);
        }
      }
      const failIp = this.pairingIpLimiter.recordFailure(ipKey, nowMs);
      const failDev = this.pairingDeviceLimiter.recordFailure(devKey, nowMs);
      const retryAfter = Math.max(failIp.retryAfterSeconds, failDev.retryAfterSeconds);
      if (!failIp.allowed || !failDev.allowed) {
        return {
          ok: false,
          statusCode: 429,
          error: `Too many failed pairing attempts. Locked out for ${retryAfter}s.`,
          retryAfterSeconds: retryAfter,
        };
      }
      return {
        ok: false,
        statusCode: 401,
        error: 'Invalid or expired pairing code. Generate a new QR code on the desktop.',
      };
    }

    matched.used = true;
    this.pairingSessions.delete(matched.pairingId);
    this.pairingIpLimiter.reset(ipKey);
    this.pairingDeviceLimiter.reset(devKey);

    try {
      const session = this.createSession({
        kind: 'device',
        deviceId: options.deviceId,
        label: options.deviceLabel,
        ttlMs: this.deviceSessionTtlMs,
      });

      return {
        ok: true,
        statusCode: 201,
        networkMode: matched.networkMode,
        sessionToken: session.token,
        expiresInSeconds: session.expiresInSeconds,
        fingerprint: session.principal.fingerprint,
        principal: session.principal,
      };
    } catch {
      return {
        ok: false,
        statusCode: 503,
        error: 'Authentication store is unavailable; unable to create device session.',
      };
    }
  }

  public getActivePairingCount(): number {
    this.pruneExpired();
    return this.pairingSessions.size;
  }

  public pruneExpired(): { removedPairing: number; removedSessions: number } {
    const nowMs = this.now();
    let removedPairing = 0;
    for (const [id, session] of this.pairingSessions.entries()) {
      if (session.used || session.locked || Date.parse(session.expiresAt) <= nowMs) {
        this.pairingSessions.delete(id);
        removedPairing += 1;
      }
    }

    let removedSessions = 0;
    if (this.isStoreHealthy()) {
      const beforeSessions = this.state.sessions.length;
      const graceMs = 24 * 60 * 60 * 1000;
      const nextSessions = this.state.sessions.filter((s) => {
        if (s.revokedAt) {
          return nowMs - Date.parse(s.revokedAt) < graceMs;
        }
        return Date.parse(s.expiresAt) > nowMs;
      });
      removedSessions = beforeSessions - nextSessions.length;
      if (removedSessions > 0) {
        const prev = this.state.sessions;
        this.state.sessions = nextSessions;
        try {
          this.persist();
        } catch {
          this.state.sessions = prev;
          removedSessions = 0;
        }
      }
    }

    this.loginLimiter.prune(nowMs);
    this.setupLimiter.prune(nowMs);
    this.pairingIpLimiter.prune(nowMs);
    this.pairingDeviceLimiter.prune(nowMs);

    return { removedPairing, removedSessions };
  }
}
