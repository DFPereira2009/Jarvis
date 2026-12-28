'use strict';

const crypto = require('node:crypto');
const { validateBrowserNavigationUrl } = require('./browser-manager.cjs');

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function hashBrowserActionPayload(action, target = {}) {
  const payload = {
    action,
    target: {
      tabId: typeof target.tabId === 'string' ? target.tabId : '',
      expectedOrigin:
        typeof target.expectedOrigin === 'string' && target.expectedOrigin.trim()
          ? target.expectedOrigin.trim()
          : null,
      expectedNavigationRevision:
        typeof target.expectedNavigationRevision === 'number' && Number.isFinite(target.expectedNavigationRevision)
          ? Math.floor(target.expectedNavigationRevision)
          : null,
    },
  };
  return crypto.createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

function deriveBrowserAuthKey(rawSecret) {
  if (typeof rawSecret !== 'string' || !rawSecret.trim()) return null;
  return crypto.createHmac('sha256', rawSecret.trim()).update('jarvis-browser-action-auth-v1').digest();
}

function safeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) return false;
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

const ALLOWED_SPECIAL_KEYS = new Map([
  ['enter', 'Enter'],
  ['return', 'Enter'],
  ['tab', 'Tab'],
  ['escape', 'Escape'],
  ['esc', 'Escape'],
  ['backspace', 'Backspace'],
  ['delete', 'Delete'],
  ['del', 'Delete'],
  ['space', 'Space'],
  [' ', 'Space'],
  ['arrowup', 'Up'],
  ['up', 'Up'],
  ['arrowdown', 'Down'],
  ['down', 'Down'],
  ['arrowleft', 'Left'],
  ['left', 'Left'],
  ['arrowright', 'Right'],
  ['right', 'Right'],
  ['home', 'Home'],
  ['end', 'End'],
  ['pageup', 'PageUp'],
  ['pagedown', 'PageDown'],
  ['a', 'A'],
  ['c', 'C'],
  ['v', 'V'],
  ['x', 'X'],
  ['z', 'Z'],
  ['f', 'F'],
]);

const ALLOWED_MODIFIERS = new Set(['ctrl', 'shift', 'alt', 'meta']);

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function mapActionCoordsToDip(action, viewportBounds) {
  const vpW = Math.max(1, Math.round(viewportBounds?.width || 1280));
  const vpH = Math.max(1, Math.round(viewportBounds?.height || 720));
  const space = action.coordSpace || 'normalized';

  const convert = (rawX, rawY) => {
    let x = Number(rawX);
    let y = Number(rawY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return null;
    }
    if (space === 'normalized') {
      x = (clampNumber(x, 0, 1000, 500) / 1000) * vpW;
      y = (clampNumber(y, 0, 1000, 500) / 1000) * vpH;
    } else if (space === 'image_px') {
      const imgW = Math.max(1, Number(action.imageWidth) || vpW);
      const imgH = Math.max(1, Number(action.imageHeight) || vpH);
      x = (x / imgW) * vpW;
      y = (y / imgH) * vpH;
    }
    return {
      x: Math.round(clampNumber(x, 1, Math.max(1, vpW - 1), 1)),
      y: Math.round(clampNumber(y, 1, Math.max(1, vpH - 1), 1)),
    };
  };

  const from = convert(action.x, action.y);
  const to =
    action.toX !== undefined && action.toY !== undefined
      ? convert(action.toX, action.toY)
      : null;

  return { from, to };
}

function normalizeModifiers(modifiers) {
  if (!Array.isArray(modifiers)) return [];
  const out = [];
  for (const m of modifiers) {
    const clean = String(m || '').toLowerCase().trim();
    if (!ALLOWED_MODIFIERS.has(clean)) continue;
    if (clean === 'ctrl') out.push('control');
    else if (clean === 'meta') out.push('meta');
    else out.push(clean);
  }
  return [...new Set(out)];
}

function normalizeSpecialKey(rawKey) {
  const clean = String(rawKey || '').trim().toLowerCase();
  return ALLOWED_SPECIAL_KEYS.get(clean) || null;
}

class BrowserAutomationController {
  constructor(options = {}) {
    this.getBrowserManager = typeof options.getBrowserManager === 'function' ? options.getBrowserManager : () => null;
    this.authKey = deriveBrowserAuthKey(options.authSecret || '');
    this.requireGrant = options.requireGrant !== false;
    this.usedGrantIds = new Map(); // jti -> expMs
    this.emergencyStopped = false;
    this.emergencyStopReason = null;
    this.emergencyStopAt = null;
    this.activeDrag = null;
    this.abortWaiters = new Set();
  }

  setAuthSecret(rawSecret) {
    this.authKey = deriveBrowserAuthKey(rawSecret);
  }

  pruneExpiredGrants(nowMs = Date.now()) {
    for (const [jti, exp] of this.usedGrantIds.entries()) {
      if (exp <= nowMs) {
        this.usedGrantIds.delete(jti);
      }
    }
    if (this.usedGrantIds.size > 2000) {
      const oldest = [...this.usedGrantIds.keys()].slice(0, this.usedGrantIds.size - 1000);
      for (const k of oldest) this.usedGrantIds.delete(k);
    }
  }

  verifyAndConsumeActionGrant(action, target, grant, nowMs = Date.now()) {
    if (!this.requireGrant) {
      return { ok: true };
    }
    if (!this.authKey) {
      return { ok: false, errorCode: 'unauthorized', error: 'Browser automation signing key is not configured (fail-closed).' };
    }
    if (!grant || typeof grant !== 'object' || Array.isArray(grant)) {
      return { ok: false, errorCode: 'unauthorized', error: 'Missing backend policy authorization grant.' };
    }
    if (
      grant.version !== 1 ||
      typeof grant.jti !== 'string' ||
      !grant.jti.trim() ||
      typeof grant.sessionId !== 'string' ||
      typeof grant.actionKind !== 'string' ||
      typeof grant.actionHash !== 'string' ||
      typeof grant.exp !== 'number' ||
      !Number.isFinite(grant.exp) ||
      typeof grant.sig !== 'string'
    ) {
      return { ok: false, errorCode: 'unauthorized', error: 'Malformed authorization grant.' };
    }
    if (grant.exp <= nowMs) {
      return { ok: false, errorCode: 'unauthorized', error: 'Authorization grant expired.' };
    }
    this.pruneExpiredGrants(nowMs);
    if (this.usedGrantIds.has(grant.jti)) {
      return { ok: false, errorCode: 'unauthorized', error: 'Authorization grant was already consumed (replay blocked).' };
    }
    const expectedOrigin =
      typeof target?.expectedOrigin === 'string' && target.expectedOrigin.trim() ? target.expectedOrigin.trim() : null;
    const expectedNavigationRevision =
      typeof target?.expectedNavigationRevision === 'number' && Number.isFinite(target.expectedNavigationRevision)
        ? Math.floor(target.expectedNavigationRevision)
        : null;
    const tabId = typeof target?.tabId === 'string' ? target.tabId : '';

    if (grant.actionKind !== action.kind) {
      return { ok: false, errorCode: 'unauthorized', error: 'Authorization grant action kind mismatch.' };
    }
    if (grant.tabId !== tabId) {
      return { ok: false, errorCode: 'unauthorized', error: 'Authorization grant tab mismatch.' };
    }
    if (grant.expectedOrigin !== expectedOrigin || grant.expectedNavigationRevision !== expectedNavigationRevision) {
      return { ok: false, errorCode: 'stale_target', error: 'Authorization grant navigation binding mismatch.' };
    }
    const computedHash = hashBrowserActionPayload(action, target);
    if (!safeHexEqual(grant.actionHash, computedHash)) {
      return { ok: false, errorCode: 'unauthorized', error: 'Authorization grant payload hash mismatch.' };
    }
    const msg = canonicalJson({
      version: 1,
      jti: grant.jti,
      sessionId: grant.sessionId,
      tabId: grant.tabId,
      actionKind: grant.actionKind,
      actionHash: grant.actionHash,
      expectedOrigin: grant.expectedOrigin,
      expectedNavigationRevision: grant.expectedNavigationRevision,
      exp: grant.exp,
    });
    const expectedSig = crypto.createHmac('sha256', this.authKey).update(msg).digest('hex');
    if (!safeHexEqual(grant.sig, expectedSig)) {
      return { ok: false, errorCode: 'unauthorized', error: 'Invalid authorization grant signature.' };
    }
    this.usedGrantIds.set(grant.jti, grant.exp);
    return { ok: true };
  }

  verifyAndConsumeRecoveryGrant(grant, nowMs = Date.now()) {
    if (!this.authKey) {
      return { ok: false, error: 'Recovery signing key unavailable (fail-closed).' };
    }
    if (!grant || typeof grant !== 'object' || Array.isArray(grant)) {
      return { ok: false, error: 'Authorized backend recovery grant is required to release Emergency Stop.' };
    }
    if (
      grant.version !== 1 ||
      grant.purpose !== 'emergency_stop_release' ||
      typeof grant.jti !== 'string' ||
      !grant.jti.trim() ||
      typeof grant.actor !== 'string' ||
      typeof grant.exp !== 'number' ||
      !Number.isFinite(grant.exp) ||
      typeof grant.sig !== 'string'
    ) {
      return { ok: false, error: 'Malformed recovery grant.' };
    }
    if (grant.exp <= nowMs) {
      return { ok: false, error: 'Recovery grant expired.' };
    }
    this.pruneExpiredGrants(nowMs);
    if (this.usedGrantIds.has(grant.jti)) {
      return { ok: false, error: 'Recovery grant already consumed.' };
    }
    const msg = canonicalJson({
      version: 1,
      jti: grant.jti,
      purpose: 'emergency_stop_release',
      actor: grant.actor,
      exp: grant.exp,
    });
    const expectedSig = crypto.createHmac('sha256', this.authKey).update(msg).digest('hex');
    if (!safeHexEqual(grant.sig, expectedSig)) {
      return { ok: false, error: 'Invalid recovery grant signature.' };
    }
    this.usedGrantIds.set(grant.jti, grant.exp);
    return { ok: true };
  }

  isEmergencyStopped() {
    return this.emergencyStopped;
  }

  getSafetyStatus() {
    return {
      emergencyStopped: this.emergencyStopped,
      reason: this.emergencyStopReason,
      engagedAt: this.emergencyStopAt,
      activeDrag: Boolean(this.activeDrag),
    };
  }

  engageEmergencyStop(reason = 'Emergency stop engaged.') {
    this.emergencyStopped = true;
    this.emergencyStopReason = String(reason || 'Emergency stop engaged.').slice(0, 300);
    this.emergencyStopAt = new Date().toISOString();

    for (const cancel of this.abortWaiters) {
      try {
        cancel(this.emergencyStopReason);
      } catch {
        // ignore
      }
    }
    this.abortWaiters.clear();

    if (this.activeDrag) {
      const { wc, x, y } = this.activeDrag;
      this.activeDrag = null;
      try {
        wc?.sendInputEvent?.({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      } catch {
        // ignore
      }
    }

    return this.getSafetyStatus();
  }

  releaseEmergencyStop(options = {}) {
    if (options && options.internalTrustedRelease === true) {
      this.emergencyStopped = false;
      this.emergencyStopReason = null;
      this.emergencyStopAt = null;
      return { ok: true, status: this.getSafetyStatus() };
    }
    const verified = this.verifyAndConsumeRecoveryGrant(options?.recoveryGrant);
    if (!verified.ok) {
      return { ok: false, error: verified.error, status: this.getSafetyStatus() };
    }
    this.emergencyStopped = false;
    this.emergencyStopReason = null;
    this.emergencyStopAt = null;
    return { ok: true, status: this.getSafetyStatus() };
  }

  abortableWait(ms) {
    const safeMs = Math.max(50, Math.min(10000, Math.floor(Number(ms) || 500)));
    if (this.emergencyStopped) {
      return Promise.resolve({ ok: false, errorCode: 'emergency_stop', error: this.emergencyStopReason || 'Emergency stop active.' });
    }
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.abortWaiters.delete(cancel);
        resolve({ ok: true });
      }, safeMs);
      const cancel = (reason) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, errorCode: 'emergency_stop', error: reason || 'Wait aborted by emergency stop.' });
      };
      this.abortWaiters.add(cancel);
    });
  }

  validateTarget(manager, target) {
    if (this.emergencyStopped) {
      return {
        ok: false,
        errorCode: 'emergency_stop',
        error: this.emergencyStopReason || 'Blocked by main-process Emergency Stop gate.',
      };
    }
    const tabId = target && typeof target.tabId === 'string' && target.tabId.trim() ? target.tabId.trim() : manager.activeTabId;
    const metrics = manager.getViewportMetrics(tabId);
    if (!metrics.ok) {
      return { ok: false, errorCode: 'tab_unavailable', error: metrics.error || 'Target tab is unavailable.' };
    }
    if (target && typeof target.expectedOrigin === 'string' && target.expectedOrigin.trim()) {
      if (metrics.origin !== target.expectedOrigin.trim()) {
        return {
          ok: false,
          errorCode: 'stale_target',
          error: `Target origin changed (expected ${target.expectedOrigin}, got ${metrics.origin || 'none'}).`,
        };
      }
    }
    if (
      target &&
      typeof target.expectedNavigationRevision === 'number' &&
      Number.isFinite(target.expectedNavigationRevision)
    ) {
      if (metrics.navigationRevision !== Math.floor(target.expectedNavigationRevision)) {
        return {
          ok: false,
          errorCode: 'stale_target',
          error: `Target navigation revision changed (expected ${Math.floor(target.expectedNavigationRevision)}, got ${metrics.navigationRevision}).`,
        };
      }
    }
    const view = manager.views?.get?.(metrics.tabId);
    const wc = view?.webContents;
    if (!wc) {
      return { ok: false, errorCode: 'tab_unavailable', error: 'WebContents unavailable for target tab.' };
    }
    return { ok: true, metrics, wc };
  }

  async executeAction(action, target = {}, authGrant = undefined) {
    const startedAt = Date.now();
    const safeAction = action && typeof action === 'object' && !Array.isArray(action) ? action : null;
    if (!safeAction || typeof safeAction.kind !== 'string') {
      return { ok: false, action: 'invalid', errorCode: 'invalid_action', error: 'Invalid browser action payload.' };
    }
    const kind = safeAction.kind;

    if (this.emergencyStopped) {
      return {
        ok: false,
        action: kind,
        errorCode: 'emergency_stop',
        error: this.emergencyStopReason || 'Emergency stop is engaged.',
        elapsedMs: Date.now() - startedAt,
      };
    }

    const authCheck = this.verifyAndConsumeActionGrant(safeAction, target || {}, authGrant);
    if (!authCheck.ok) {
      return {
        ok: false,
        action: kind,
        errorCode: authCheck.errorCode || 'unauthorized',
        error: authCheck.error || 'Action authorization failed.',
        elapsedMs: Date.now() - startedAt,
      };
    }

    const manager = this.getBrowserManager();
    if (!manager || !manager.isSupported()) {
      return {
        ok: false,
        action: kind,
        errorCode: 'tab_unavailable',
        error: 'Native Electron browser manager is unavailable.',
        elapsedMs: Date.now() - startedAt,
      };
    }

    // Tab management & navigation actions
    if (kind === 'new_tab') {
      if (safeAction.url) {
        const check = validateBrowserNavigationUrl(safeAction.url, { allowBlank: true });
        if (!check.ok) {
          return { ok: false, action: kind, errorCode: 'invalid_url', error: check.error, elapsedMs: Date.now() - startedAt };
        }
        const res = manager.createTab(check.url, true);
        return {
          ok: Boolean(res?.ok),
          action: kind,
          tabId: res?.tabId,
          error: res?.error,
          elapsedMs: Date.now() - startedAt,
        };
      }
      const res = manager.createTab(manager.homeUrl, true);
      return { ok: Boolean(res?.ok), action: kind, tabId: res?.tabId, error: res?.error, elapsedMs: Date.now() - startedAt };
    }

    if (kind === 'switch_tab') {
      const targetId = typeof safeAction.tabId === 'string' ? safeAction.tabId.trim() : '';
      if (!targetId) {
        return { ok: false, action: kind, errorCode: 'invalid_action', error: 'tabId is required for switch_tab.' };
      }
      const res = manager.selectTab(targetId);
      return { ok: Boolean(res?.ok), action: kind, tabId: targetId, error: res?.error, elapsedMs: Date.now() - startedAt };
    }

    if (kind === 'close_tab') {
      const targetId = typeof safeAction.tabId === 'string' ? safeAction.tabId.trim() : target.tabId;
      if (!targetId) {
        return { ok: false, action: kind, errorCode: 'invalid_action', error: 'tabId is required for close_tab.' };
      }
      const res = manager.closeTab(targetId);
      return { ok: Boolean(res?.ok), action: kind, tabId: targetId, error: res?.error, elapsedMs: Date.now() - startedAt };
    }

    if (kind === 'navigate') {
      const rawUrl = typeof safeAction.url === 'string' ? safeAction.url.trim() : '';
      const check = validateBrowserNavigationUrl(rawUrl, { allowBlank: false });
      if (!check.ok) {
        return { ok: false, action: kind, errorCode: 'invalid_url', error: check.error, elapsedMs: Date.now() - startedAt };
      }
      if (this.emergencyStopped) {
        return { ok: false, action: kind, errorCode: 'emergency_stop', error: 'Emergency stop engaged.', elapsedMs: Date.now() - startedAt };
      }
      // Strictly validate expectedOrigin and expectedNavigationRevision on navigate as well (A5)
      if (target && (target.expectedOrigin || typeof target.expectedNavigationRevision === 'number')) {
        const navValid = this.validateTarget(manager, target);
        if (!navValid.ok) {
          return {
            ok: false,
            action: kind,
            errorCode: navValid.errorCode,
            error: navValid.error,
            elapsedMs: Date.now() - startedAt,
          };
        }
      }
      const tabId = target.tabId || manager.activeTabId;
      const res = manager.navigate(check.url, tabId);
      return {
        ok: Boolean(res?.ok),
        action: kind,
        tabId,
        url: check.url,
        error: res?.error,
        elapsedMs: Date.now() - startedAt,
      };
    }

    if (kind === 'wait') {
      const waitRes = await this.abortableWait(safeAction.waitMs ?? 600);
      return {
        ok: waitRes.ok,
        action: kind,
        errorCode: waitRes.errorCode,
        error: waitRes.error,
        elapsedMs: Date.now() - startedAt,
      };
    }

    // All input actions strictly validate live target state
    const valid = this.validateTarget(manager, target);
    if (!valid.ok) {
      return {
        ok: false,
        action: kind,
        errorCode: valid.errorCode,
        error: valid.error,
        elapsedMs: Date.now() - startedAt,
      };
    }
    const { metrics, wc } = valid;

    if (typeof wc.sendInputEvent !== 'function') {
      return {
        ok: false,
        action: kind,
        errorCode: 'execution_error',
        error: 'sendInputEvent is unavailable on this WebContents instance.',
        elapsedMs: Date.now() - startedAt,
      };
    }

    try {
      if (kind === 'click' || kind === 'double_click' || kind === 'right_click' || kind === 'hover') {
        const { from } = mapActionCoordsToDip(safeAction, metrics.viewportBounds);
        if (!from) {
          return { ok: false, action: kind, errorCode: 'invalid_action', error: 'Valid x/y coordinates are required.' };
        }
        if (this.emergencyStopped) {
          return { ok: false, action: kind, errorCode: 'emergency_stop', error: 'Emergency stop engaged.' };
        }
        wc.sendInputEvent({ type: 'mouseMove', x: from.x, y: from.y });
        if (kind !== 'hover') {
          const button = kind === 'right_click' ? 'right' : 'left';
          const clickCount = kind === 'double_click' ? 2 : 1;
          wc.sendInputEvent({ type: 'mouseDown', x: from.x, y: from.y, button, clickCount });
          if (this.emergencyStopped) {
            wc.sendInputEvent({ type: 'mouseUp', x: from.x, y: from.y, button, clickCount });
            return { ok: false, action: kind, errorCode: 'emergency_stop', error: 'Aborted during click.' };
          }
          wc.sendInputEvent({ type: 'mouseUp', x: from.x, y: from.y, button, clickCount });
        }
        return {
          ok: true,
          action: kind,
          tabId: metrics.tabId,
          url: metrics.url,
          navigationRevision: metrics.navigationRevision,
          mappedCoords: from,
          elapsedMs: Date.now() - startedAt,
        };
      }

      if (kind === 'scroll') {
        const { from } = mapActionCoordsToDip(
          { ...safeAction, x: safeAction.x ?? 500, y: safeAction.y ?? 500 },
          metrics.viewportBounds
        );
        const deltaX = Math.round(clampNumber(safeAction.deltaX ?? 0, -2400, 2400, 0));
        const deltaY = Math.round(clampNumber(safeAction.deltaY ?? 480, -2400, 2400, 480));
        wc.sendInputEvent({
          type: 'mouseWheel',
          x: from.x,
          y: from.y,
          deltaX,
          deltaY: -deltaY, // Electron wheel deltaY is inverted vs visual scroll down
          canScroll: true,
        });
        return {
          ok: true,
          action: kind,
          tabId: metrics.tabId,
          url: metrics.url,
          navigationRevision: metrics.navigationRevision,
          mappedCoords: from,
          elapsedMs: Date.now() - startedAt,
        };
      }

      if (kind === 'drag') {
        const { from, to } = mapActionCoordsToDip(safeAction, metrics.viewportBounds);
        if (!from || !to) {
          return { ok: false, action: kind, errorCode: 'invalid_action', error: 'Drag requires valid x, y, toX, toY coordinates.' };
        }
        this.activeDrag = { wc, x: from.x, y: from.y };
        wc.sendInputEvent({ type: 'mouseMove', x: from.x, y: from.y });
        wc.sendInputEvent({ type: 'mouseDown', x: from.x, y: from.y, button: 'left', clickCount: 1 });
        const steps = 6;
        for (let i = 1; i <= steps; i++) {
          if (this.emergencyStopped) {
            this.activeDrag = null;
            wc.sendInputEvent({ type: 'mouseUp', x: from.x, y: from.y, button: 'left', clickCount: 1 });
            return { ok: false, action: kind, errorCode: 'emergency_stop', error: 'Drag aborted by emergency stop.' };
          }
          const nx = Math.round(from.x + ((to.x - from.x) * i) / steps);
          const ny = Math.round(from.y + ((to.y - from.y) * i) / steps);
          this.activeDrag = { wc, x: nx, y: ny };
          wc.sendInputEvent({ type: 'mouseMove', x: nx, y: ny });
          const pause = await this.abortableWait(25);
          if (!pause.ok) {
            this.activeDrag = null;
            wc.sendInputEvent({ type: 'mouseUp', x: nx, y: ny, button: 'left', clickCount: 1 });
            return { ok: false, action: kind, errorCode: 'emergency_stop', error: pause.error };
          }
        }
        this.activeDrag = null;
        wc.sendInputEvent({ type: 'mouseUp', x: to.x, y: to.y, button: 'left', clickCount: 1 });
        return {
          ok: true,
          action: kind,
          tabId: metrics.tabId,
          url: metrics.url,
          navigationRevision: metrics.navigationRevision,
          mappedCoords: to,
          elapsedMs: Date.now() - startedAt,
        };
      }

      if (kind === 'type') {
        const text = typeof safeAction.text === 'string' ? safeAction.text : '';
        if (!text || text.length > 2000) {
          return { ok: false, action: kind, errorCode: 'invalid_action', error: 'Type text must be 1..2000 characters.' };
        }
        // Strictly refuse typing into password or credit-card fields
        const sensitive = await manager.detectSensitiveInputState(metrics.tabId);
        if (sensitive.sensitiveInputFocused) {
          return {
            ok: false,
            action: kind,
            errorCode: 'sensitive_field_blocked',
            error: 'Typing into password or payment fields is blocked. Please enter sensitive credentials manually.',
          };
        }
        if (this.emergencyStopped) {
          return { ok: false, action: kind, errorCode: 'emergency_stop', error: 'Emergency stop engaged.' };
        }
        if (typeof wc.insertText === 'function') {
          await wc.insertText(text);
        } else {
          for (const ch of text) {
            if (this.emergencyStopped) {
              return { ok: false, action: kind, errorCode: 'emergency_stop', error: 'Typing aborted by emergency stop.' };
            }
            wc.sendInputEvent({ type: 'char', keyCode: ch });
          }
        }
        return {
          ok: true,
          action: kind,
          tabId: metrics.tabId,
          url: metrics.url,
          navigationRevision: metrics.navigationRevision,
          elapsedMs: Date.now() - startedAt,
        };
      }

      if (kind === 'key') {
        const keyCode = normalizeSpecialKey(safeAction.key);
        if (!keyCode) {
          return { ok: false, action: kind, errorCode: 'invalid_action', error: `Unsupported key: ${String(safeAction.key)}` };
        }
        const modifiers = normalizeModifiers(safeAction.modifiers);
        wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
        wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
        return {
          ok: true,
          action: kind,
          tabId: metrics.tabId,
          url: metrics.url,
          navigationRevision: metrics.navigationRevision,
          elapsedMs: Date.now() - startedAt,
        };
      }

      return {
        ok: false,
        action: kind,
        errorCode: 'invalid_action',
        error: `Action "${kind}" is not executable as a low-level input event.`,
      };
    } catch (err) {
      return {
        ok: false,
        action: kind,
        errorCode: 'execution_error',
        error: err instanceof Error ? err.message : 'Browser input execution failed.',
        elapsedMs: Date.now() - startedAt,
      };
    }
  }
}

module.exports = {
  ALLOWED_SPECIAL_KEYS,
  canonicalJson,
  hashBrowserActionPayload,
  deriveBrowserAuthKey,
  mapActionCoordsToDip,
  normalizeModifiers,
  normalizeSpecialKey,
  BrowserAutomationController,
};
