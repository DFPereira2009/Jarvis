import crypto from 'node:crypto';
import type {
  BrowserAction,
  BrowserActionExecutionResult,
  BrowserActionTarget,
  BrowserCaptureResult,
} from '../../src/shared/browserAgentTypes';
import type { BrowserIpcAuthSigner, SignedActionGrant } from './ipc-auth';
import type { BrowserAgentBridge } from './runner';

interface PendingCaptureRequest {
  requestId: string;
  options: Record<string, unknown>;
  resolve: (res: BrowserCaptureResult) => void;
  timer: NodeJS.Timeout;
}

interface PendingActionRequest {
  requestId: string;
  action: BrowserAction;
  target: BrowserActionTarget;
  authGrant: SignedActionGrant;
  resolve: (res: BrowserActionExecutionResult) => void;
  timer: NodeJS.Timeout;
}

/**
 * Relays backend BrowserAgentRunner capture & action requests to the live Electron
 * renderer via WebSocket broadcast + HTTP response endpoints (A1, A5).
 * Every mutative action is signed with a single-use HMAC grant before leaving the backend.
 */
export class BrowserAgentBridgeHub implements BrowserAgentBridge {
  private readonly signer: BrowserIpcAuthSigner;
  private readonly broadcast: (type: string, payload: unknown) => void;
  private readonly timeoutMs: number;
  private readonly pendingCaptures = new Map<string, PendingCaptureRequest>();
  private readonly pendingActions = new Map<string, PendingActionRequest>();

  constructor(options: {
    signer: BrowserIpcAuthSigner;
    broadcast: (type: string, payload: unknown) => void;
    timeoutMs?: number;
  }) {
    this.signer = options.signer;
    this.broadcast = options.broadcast;
    this.timeoutMs = Math.max(2000, Math.min(45_000, options.timeoutMs ?? 15_000));
  }

  public getPendingCounts(): { captures: number; actions: number } {
    return {
      captures: this.pendingCaptures.size,
      actions: this.pendingActions.size,
    };
  }

  public captureViewport(options?: Record<string, unknown>): Promise<BrowserCaptureResult> {
    const requestId = `cap-${crypto.randomBytes(8).toString('hex')}`;
    const safeOpts = options && typeof options === 'object' ? options : { maxWidth: 1280, format: 'jpeg', quality: 80 };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCaptures.delete(requestId);
        resolve({
          ok: false,
          error: 'Timed out waiting for Electron viewport capture response (ensure the Jarvis desktop browser is open).',
        });
      }, this.timeoutMs);
      this.pendingCaptures.set(requestId, { requestId, options: safeOpts, resolve, timer });
      this.broadcast('browser-agent:bridge-capture', { requestId, options: safeOpts });
    });
  }

  public resolveCapture(requestId: string, result: BrowserCaptureResult): boolean {
    const pending = this.pendingCaptures.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingCaptures.delete(requestId);
    pending.resolve(result);
    return true;
  }

  public executeAction(action: BrowserAction, target: BrowserActionTarget): Promise<BrowserActionExecutionResult> {
    const requestId = `act-${crypto.randomBytes(8).toString('hex')}`;
    const authGrant = this.signer.issueActionGrant({ action, target });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingActions.delete(requestId);
        resolve({
          ok: false,
          action: action.kind,
          errorCode: 'aborted',
          error: 'Timed out waiting for Electron browser action execution response.',
        });
      }, this.timeoutMs);
      this.pendingActions.set(requestId, { requestId, action, target, authGrant, resolve, timer });
      this.broadcast('browser-agent:bridge-action', {
        requestId,
        action,
        target,
        authGrant,
      });
    });
  }

  public resolveAction(requestId: string, result: BrowserActionExecutionResult): boolean {
    const pending = this.pendingActions.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingActions.delete(requestId);
    pending.resolve(result);
    return true;
  }

  public abortAll(reason = 'Aborted due to cancellation or Emergency Stop.'): void {
    for (const [id, pending] of this.pendingCaptures.entries()) {
      clearTimeout(pending.timer);
      this.pendingCaptures.delete(id);
      pending.resolve({ ok: false, error: reason });
    }
    for (const [id, pending] of this.pendingActions.entries()) {
      clearTimeout(pending.timer);
      this.pendingActions.delete(id);
      pending.resolve({ ok: false, action: pending.action.kind, errorCode: 'emergency_stop', error: reason });
    }
  }
}
