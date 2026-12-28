import crypto from 'node:crypto';
import type { BrowserAction, BrowserActionTarget } from '../../src/shared/browserAgentTypes';

const DEFAULT_GRANT_TTL_MS = 15_000;
const DEFAULT_RECOVERY_TTL_MS = 30_000;

export interface SignedActionGrant {
  version: 1;
  jti: string;
  sessionId: string;
  tabId: string;
  actionKind: string;
  actionHash: string;
  expectedOrigin: string | null;
  expectedNavigationRevision: number | null;
  exp: number;
  sig: string;
}

export interface SignedRecoveryGrant {
  version: 1;
  jti: string;
  purpose: 'emergency_stop_release';
  actor: string;
  exp: number;
  sig: string;
}

/**
 * Canonical JSON serialization (sorted object keys) so action hashes match
 * identically between TypeScript backend and CommonJS Electron main process.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function hashBrowserActionPayload(action: BrowserAction, target: BrowserActionTarget): string {
  const payload = {
    action,
    target: {
      tabId: target.tabId || '',
      expectedOrigin: target.expectedOrigin ?? null,
      expectedNavigationRevision:
        typeof target.expectedNavigationRevision === 'number' && Number.isFinite(target.expectedNavigationRevision)
          ? Math.floor(target.expectedNavigationRevision)
          : null,
    },
  };
  return crypto.createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export class BrowserIpcAuthSigner {
  private readonly secret: Buffer;
  private readonly sessionId: string;

  constructor(options?: { secret?: string; sessionId?: string }) {
    const raw =
      options?.secret?.trim() ||
      process.env.JARVIS_BROWSER_AUTH_SECRET?.trim() ||
      process.env.JARVIS_DESKTOP_BOOTSTRAP_TOKEN?.trim() ||
      '';
    if (raw) {
      this.secret = crypto.createHmac('sha256', raw).update('jarvis-browser-action-auth-v1').digest();
    } else {
      // Ephemeral per-process secret for standalone dev/test mode
      this.secret = crypto.randomBytes(32);
    }
    this.sessionId = options?.sessionId || `sess-${crypto.randomBytes(6).toString('hex')}`;
  }

  public getSessionId(): string {
    return this.sessionId;
  }

  private signString(message: string): string {
    return crypto.createHmac('sha256', this.secret).update(message).digest('hex');
  }

  public issueActionGrant(params: {
    action: BrowserAction;
    target: BrowserActionTarget;
    ttlMs?: number;
    sessionId?: string;
    nowMs?: number;
  }): SignedActionGrant {
    const now = params.nowMs ?? Date.now();
    const ttl = Math.max(1000, Math.min(60_000, params.ttlMs ?? DEFAULT_GRANT_TTL_MS));
    const expectedOrigin = params.target.expectedOrigin?.trim() || null;
    const expectedNavigationRevision =
      typeof params.target.expectedNavigationRevision === 'number' &&
      Number.isFinite(params.target.expectedNavigationRevision)
        ? Math.floor(params.target.expectedNavigationRevision)
        : null;
    const actionHash = hashBrowserActionPayload(params.action, {
      tabId: params.target.tabId,
      expectedOrigin: expectedOrigin ?? undefined,
      expectedNavigationRevision: expectedNavigationRevision ?? undefined,
    });
    const jti = `bg-${crypto.randomBytes(12).toString('hex')}`;
    const sessionId = params.sessionId || this.sessionId;
    const exp = now + ttl;
    const message = canonicalJson({
      version: 1,
      jti,
      sessionId,
      tabId: params.target.tabId || '',
      actionKind: params.action.kind,
      actionHash,
      expectedOrigin,
      expectedNavigationRevision,
      exp,
    });
    return {
      version: 1,
      jti,
      sessionId,
      tabId: params.target.tabId || '',
      actionKind: params.action.kind,
      actionHash,
      expectedOrigin,
      expectedNavigationRevision,
      exp,
      sig: this.signString(message),
    };
  }

  public issueRecoveryGrant(params: { actor: string; ttlMs?: number; nowMs?: number }): SignedRecoveryGrant {
    const now = params.nowMs ?? Date.now();
    const ttl = Math.max(1000, Math.min(60_000, params.ttlMs ?? DEFAULT_RECOVERY_TTL_MS));
    const jti = `rg-${crypto.randomBytes(12).toString('hex')}`;
    const exp = now + ttl;
    const actor = String(params.actor || 'owner').slice(0, 120);
    const message = canonicalJson({
      version: 1,
      jti,
      purpose: 'emergency_stop_release',
      actor,
      exp,
    });
    return {
      version: 1,
      jti,
      purpose: 'emergency_stop_release',
      actor,
      exp,
      sig: this.signString(message),
    };
  }
}
