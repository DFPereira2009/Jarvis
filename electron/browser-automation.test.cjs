'use strict';

const crypto = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BrowserAutomationController,
  canonicalJson,
  hashBrowserActionPayload,
  deriveBrowserAuthKey,
  mapActionCoordsToDip,
  normalizeModifiers,
  normalizeSpecialKey,
} = require('./browser-automation.cjs');
const {
  getDesktopAutomationStatus,
  executeDesktopAction,
} = require('./desktop-automation.cjs');

const TEST_SECRET = 'test-browser-ipc-auth-secret-1234567890';

function signActionGrant(secret, action, target = {}, overrides = {}) {
  const key = deriveBrowserAuthKey(secret);
  const expectedOrigin = target.expectedOrigin ?? null;
  const expectedNavigationRevision =
    typeof target.expectedNavigationRevision === 'number'
      ? Math.floor(target.expectedNavigationRevision)
      : null;
  const grant = {
    version: 1,
    jti: `bg-${crypto.randomBytes(8).toString('hex')}`,
    sessionId: 'sess-test',
    tabId: target.tabId || '',
    actionKind: action.kind,
    actionHash: hashBrowserActionPayload(action, target),
    expectedOrigin,
    expectedNavigationRevision,
    exp: Date.now() + 15_000,
    ...overrides,
  };
  const msg = canonicalJson({
    version: grant.version,
    jti: grant.jti,
    sessionId: grant.sessionId,
    tabId: grant.tabId,
    actionKind: grant.actionKind,
    actionHash: grant.actionHash,
    expectedOrigin: grant.expectedOrigin,
    expectedNavigationRevision: grant.expectedNavigationRevision,
    exp: grant.exp,
  });
  grant.sig = crypto.createHmac('sha256', key).update(msg).digest('hex');
  return grant;
}

function signRecoveryGrant(secret, actor = 'owner', overrides = {}) {
  const key = deriveBrowserAuthKey(secret);
  const grant = {
    version: 1,
    jti: `br-${crypto.randomBytes(8).toString('hex')}`,
    purpose: 'emergency_stop_release',
    actor,
    exp: Date.now() + 30_000,
    ...overrides,
  };
  const msg = canonicalJson({
    version: grant.version,
    jti: grant.jti,
    purpose: 'emergency_stop_release',
    actor: grant.actor,
    exp: grant.exp,
  });
  grant.sig = crypto.createHmac('sha256', key).update(msg).digest('hex');
  return grant;
}

test('mapActionCoordsToDip scales normalized and image_px coordinates accurately and clamps bounds', () => {
  const norm = mapActionCoordsToDip({ coordSpace: 'normalized', x: 500, y: 250 }, { width: 1280, height: 720 });
  assert.deepEqual(norm.from, { x: 640, y: 180 });
  assert.equal(norm.to, null);

  const imgPx = mapActionCoordsToDip(
    { coordSpace: 'image_px', x: 320, y: 180, imageWidth: 640, imageHeight: 360, toX: 640, toY: 360 },
    { width: 1280, height: 720 }
  );
  assert.deepEqual(imgPx.from, { x: 640, y: 360 });
  assert.deepEqual(imgPx.to, { x: 1279, y: 719 });

  const clamped = mapActionCoordsToDip({ coordSpace: 'normalized', x: -50, y: 5000 }, { width: 800, height: 600 });
  assert.deepEqual(clamped.from, { x: 1, y: 599 });
});

test('normalizeModifiers and normalizeSpecialKey whitelist safe inputs', () => {
  assert.deepEqual(normalizeModifiers(['ctrl', 'SHIFT', 'bogus', 'ctrl']), ['control', 'shift']);
  assert.equal(normalizeSpecialKey('enter'), 'Enter');
  assert.equal(normalizeSpecialKey('ArrowDown'), 'Down');
  assert.equal(normalizeSpecialKey('F12'), null);
});

function createMockBrowserManager(overrides = {}) {
  const events = [];
  const state = {
    activeTabId: 'tab-1',
    url: 'https://example.com/page',
    navigationRevision: 3,
    sensitiveInputFocused: false,
    ...overrides,
  };
  const webContents = {
    sendInputEvent: (ev) => events.push({ kind: 'input', ev }),
    insertText: async (text) => events.push({ kind: 'insertText', text }),
    focus: () => events.push({ kind: 'focus' }),
    isDestroyed: () => false,
    getURL: () => state.url,
  };
  const manager = {
    isSupported: () => true,
    activeTabId: state.activeTabId,
    views: new Map([[state.activeTabId, { webContents }]]),
    getViewportMetrics: () => ({
      ok: true,
      tabId: state.activeTabId,
      url: state.url,
      origin: new URL(state.url).origin,
      navigationRevision: state.navigationRevision,
      viewportBounds: { x: 0, y: 0, width: 1280, height: 720 },
      deviceScaleFactor: 1,
    }),
    detectSensitiveInputState: async () => ({ sensitiveInputFocused: state.sensitiveInputFocused }),
    getActiveTabEntry: () => ({ id: state.activeTabId, url: state.url, navigationRevision: state.navigationRevision, view: { webContents } }),
    getTabEntry: (id) => (id === state.activeTabId ? { id, url: state.url, navigationRevision: state.navigationRevision, view: { webContents } } : null),
    getState: () => ({ activeTabId: state.activeTabId, tabs: [{ id: state.activeTabId, url: state.url, navigationRevision: state.navigationRevision }] }),
    navigate: async (url) => {
      events.push({ kind: 'navigate', url });
      return { ok: true, url };
    },
    events,
    state,
  };
  return manager;
}

test('A5: BrowserAutomationController fails closed without valid signed grant and blocks replay/tampering/expiry', async () => {
  const manager = createMockBrowserManager();
  const controller = new BrowserAutomationController({
    getBrowserManager: () => manager,
    authSecret: TEST_SECRET,
  });

  const action = { kind: 'click', x: 500, y: 500 };
  const target = { tabId: 'tab-1', expectedOrigin: 'https://example.com', expectedNavigationRevision: 3 };

  // Missing grant rejected
  const missing = await controller.executeAction(action, target);
  assert.equal(missing.ok, false);
  assert.equal(missing.errorCode, 'unauthorized');

  // Expired grant rejected
  const expiredGrant = signActionGrant(TEST_SECRET, action, target, { exp: Date.now() - 500 });
  const expired = await controller.executeAction(action, target, expiredGrant);
  assert.equal(expired.ok, false);
  assert.equal(expired.errorCode, 'unauthorized');

  // Tampered action rejected (hash mismatch)
  const validForClick = signActionGrant(TEST_SECRET, action, target);
  const tampered = await controller.executeAction({ kind: 'click', x: 900, y: 900 }, target, validForClick);
  assert.equal(tampered.ok, false);
  assert.equal(tampered.errorCode, 'unauthorized');

  // Wrong signature rejected
  const badSig = signActionGrant('wrong-secret-000000000000', action, target);
  const forged = await controller.executeAction(action, target, badSig);
  assert.equal(forged.ok, false);
  assert.equal(forged.errorCode, 'unauthorized');

  // Valid grant executes once
  const validGrant = signActionGrant(TEST_SECRET, action, target);
  const okRes = await controller.executeAction(action, target, validGrant);
  assert.equal(okRes.ok, true);

  // Replaying same grant is blocked
  const replay = await controller.executeAction(action, target, validGrant);
  assert.equal(replay.ok, false);
  assert.equal(replay.errorCode, 'unauthorized');
});

test('A5: BrowserAutomationController rejects stale target metadata on click and navigate, and blocks password typing', async () => {
  const manager = createMockBrowserManager();
  const controller = new BrowserAutomationController({
    getBrowserManager: () => manager,
    authSecret: TEST_SECRET,
  });

  // Stale navigationRevision rejected on click
  const clickAction = { kind: 'click', x: 500, y: 500 };
  const staleTargetRev = { tabId: 'tab-1', expectedOrigin: 'https://example.com', expectedNavigationRevision: 1 };
  const staleRev = await controller.executeAction(
    clickAction,
    staleTargetRev,
    signActionGrant(TEST_SECRET, clickAction, staleTargetRev)
  );
  assert.equal(staleRev.ok, false);
  assert.equal(staleRev.errorCode, 'stale_target');

  // Stale origin rejected on click
  const staleTargetOrigin = { tabId: 'tab-1', expectedOrigin: 'https://other.example.com', expectedNavigationRevision: 3 };
  const staleOrigin = await controller.executeAction(
    clickAction,
    staleTargetOrigin,
    signActionGrant(TEST_SECRET, clickAction, staleTargetOrigin)
  );
  assert.equal(staleOrigin.ok, false);
  assert.equal(staleOrigin.errorCode, 'stale_target');

  // Stale origin / revision rejected on navigate
  const navAction = { kind: 'navigate', url: 'https://example.org' };
  const staleNavTarget = { tabId: 'tab-1', expectedOrigin: 'https://example.com', expectedNavigationRevision: 1 };
  const staleNav = await controller.executeAction(
    navAction,
    staleNavTarget,
    signActionGrant(TEST_SECRET, navAction, staleNavTarget)
  );
  assert.equal(staleNav.ok, false);
  assert.equal(staleNav.errorCode, 'stale_target');
  assert.equal(manager.events.some((e) => e.kind === 'navigate'), false);

  // Password/sensitive field blocks typing even with valid grant
  manager.state.sensitiveInputFocused = true;
  const typeAction = { kind: 'type', text: 'supersecret' };
  const validTarget = { tabId: 'tab-1', expectedOrigin: 'https://example.com', expectedNavigationRevision: 3 };
  const pwdBlocked = await controller.executeAction(
    typeAction,
    validTarget,
    signActionGrant(TEST_SECRET, typeAction, validTarget)
  );
  assert.equal(pwdBlocked.ok, false);
  assert.equal(pwdBlocked.errorCode, 'sensitive_field_blocked');
  assert.equal(manager.events.some((e) => e.kind === 'insertText'), false);
});

test('A2: BrowserAutomationController Emergency Stop releases active drag, blocks actions, and requires signed recovery grant', async () => {
  const manager = createMockBrowserManager();
  const controller = new BrowserAutomationController({
    getBrowserManager: () => manager,
    authSecret: TEST_SECRET,
  });

  controller.activeDrag = { wc: manager.getActiveTabEntry().view.webContents, x: 400, y: 300, tabId: 'tab-1' };
  controller.engageEmergencyStop('Manual abort');

  assert.equal(controller.isEmergencyStopped(), true);
  assert.equal(controller.activeDrag, null);
  assert.equal(
    manager.events.some((e) => e.kind === 'input' && e.ev.type === 'mouseUp'),
    true
  );

  const clickAction = { kind: 'click', x: 500, y: 500 };
  const validTarget = { tabId: 'tab-1', expectedOrigin: 'https://example.com', expectedNavigationRevision: 3 };
  const blocked = await controller.executeAction(
    clickAction,
    validTarget,
    signActionGrant(TEST_SECRET, clickAction, validTarget)
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errorCode, 'emergency_stop');

  // Unauthenticated release rejected
  const deniedNoGrant = controller.releaseEmergencyStop({});
  assert.equal(deniedNoGrant.ok, false);
  assert.equal(controller.isEmergencyStopped(), true);

  // Forged recovery grant rejected
  const deniedBadGrant = controller.releaseEmergencyStop({
    recoveryGrant: signRecoveryGrant('other-secret-000000000000'),
  });
  assert.equal(deniedBadGrant.ok, false);
  assert.equal(controller.isEmergencyStopped(), true);

  // Valid signed recovery grant releases E-Stop once
  const validRecovery = signRecoveryGrant(TEST_SECRET, 'owner');
  const released = controller.releaseEmergencyStop({ recoveryGrant: validRecovery });
  assert.equal(released.ok, true);
  assert.equal(controller.isEmergencyStopped(), false);

  // Re-engage & attempt replay of same recovery grant
  controller.engageEmergencyStop('Second abort');
  const replayRecovery = controller.releaseEmergencyStop({ recoveryGrant: validRecovery });
  assert.equal(replayRecovery.ok, false);
  assert.equal(controller.isEmergencyStopped(), true);
});

test('desktop-automation.cjs stays safely disabled and fail-closed', () => {
  const status = getDesktopAutomationStatus();
  assert.equal(status.enabled, false);
  assert.equal(status.status, 'isolated_disabled');
  const res = executeDesktopAction({ kind: 'click' });
  assert.equal(res.ok, false);
  assert.equal(res.errorCode, 'isolated_disabled');
});
