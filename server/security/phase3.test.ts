import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import test from 'node:test';
import {
  evaluatePermission,
  listPolicySummary,
  type AuthorizationPrincipal,
} from './permissions';
import { ExecutionControlManager } from './execution-control';
import { ApprovalExecutionEngine, computeApprovalDigest } from './approvals';
import { AutomationExecutionEngine, resolveWorkflowNodeAction, validateWorkflowDefinition } from '../automations/engine';
import { authorizePrinterCommand } from '../printers/security';
import { MoonrakerAdapter } from '../printers/moonrakerAdapter';
import { OctoPrintAdapter } from '../printers/octoprintAdapter';
import { CrealityStockAdapter } from '../printers/crealityAdapter';
import type { LocalStore } from '../store';
import type { AutomationWorkflow, OpenJarvisState, PermissionRule, PrinterProfile } from '../../src/shared/types';
import { createInitialState } from '../../src/shared/seed';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-phase3-'));
process.env.JARVIS_DATA_DIR = tmpRoot;
process.env.OPEN_JARVIS_DATA_DIR = tmpRoot;

function makeRules(overrides: Partial<Record<string, boolean>> = {}): PermissionRule[] {
  const base = createInitialState().permissionRules;
  return base.map((r) =>
    typeof overrides[r.action] === 'boolean' ? { ...r, autoExecute: overrides[r.action]! } : r
  );
}

function makeOwner(): AuthorizationPrincipal {
  return { role: 'owner', id: 'owner-1', label: 'Owner Session' };
}

function makeDevice(overrides: Partial<AuthorizationPrincipal> = {}): AuthorizationPrincipal {
  return {
    role: 'device',
    id: 'dev-1',
    label: 'Android Companion',
    deviceStatus: 'connected',
    devicePermissions: {
      remoteCommands: true,
      approvals: true,
      notifications: true,
      fileTransfer: false,
      remoteMic: true,
      mediaControls: false,
      locationOnRequest: false,
    },
    ...overrides,
  };
}

/**
 * Isolated in-memory LocalStore-compatible adapter backed by real createInitialState()
 * so unit tests never touch user data files on disk.
 */
function makeIsolatedStore(): { store: LocalStore; getState: () => OpenJarvisState } {
  const state = createInitialState();
  const fake = {
    getState: () => state,
    update: (mutator: (draft: OpenJarvisState) => void) => {
      mutator(state);
    },
    addAudit: (
      actor: string,
      action: string,
      level: 0 | 1 | 2 | 3,
      outcome: 'allowed' | 'blocked' | 'approved' | 'rejected',
      detail: string
    ) => {
      state.auditLog.unshift({
        id: `aud-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        actor,
        action,
        level,
        outcome,
        detail,
      });
    },
  };
  return {
    store: fake as unknown as LocalStore,
    getState: () => state,
  };
}

function makePrinterProfile(provider: PrinterProfile['provider'], port: number, readOnlyMode = false): PrinterProfile {
  return {
    id: `prn-${provider}-${port}`,
    name: `${provider} Mock`,
    provider,
    host: '127.0.0.1',
    httpPort: port,
    wsPort: port,
    enabled: true,
    readOnlyMode,
    cameraEnabled: false,
    addedAt: new Date().toISOString(),
  };
}

async function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ server: http.Server; port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    server,
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((e) => (e ? reject(e) : resolve()));
      }),
  };
}

async function startJarvisServer(): Promise<{
  port: number;
  baseUrl: string;
  dataDir: string;
  stop: () => Promise<void>;
}> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-p3-srv-'));
  const port = 34000 + Math.floor(Math.random() * 1000);
  const bootstrapToken = 'p3-bootstrap-token-secret-value-123456';
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      JARVIS_HOST: '127.0.0.1',
      BIND_HOST: '127.0.0.1',
      JARVIS_DATA_DIR: dataDir,
      OPENJARVIS_DATA_DIR: dataDir,
      OPEN_JARVIS_DATA_DIR: dataDir,
      JARVIS_DESKTOP_BOOTSTRAP_TOKEN: bootstrapToken,
      GEMINI_API_KEY: '',
      NO_OPEN: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const resp = await fetch(`${baseUrl}/api/health`);
      if (resp.ok) {
        ready = true;
        break;
      }
    } catch {
      // Wait for boot
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) {
    child.kill('SIGKILL');
    throw new Error(`Jarvis test server failed to start on ${baseUrl}`);
  }

  return {
    port,
    baseUrl,
    dataDir,
    stop: async () => {
      if (child.exitCode === null && !child.killed) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 2000);
          timer.unref();
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          child.kill('SIGTERM');
        });
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

// 1. Permission inheritance, role distinction & denial
test('phase3: permission engine enforces roles, revoked devices, external auth, and risk summary', () => {
  const rules = makeRules({ create_document: true });

  // Owner can perform READ_ONLY and LOW without approval
  const readOk = evaluatePermission({
    action: 'read_system',
    principal: makeOwner(),
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: false,
  });
  assert.equal(readOk.allowed, true);
  assert.equal(readOk.riskLevel, 'READ_ONLY');

  // Revoked device is always denied
  const revokedRes = evaluatePermission({
    action: 'read_system',
    principal: makeDevice({ deviceStatus: 'revoked' }),
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
  });
  assert.equal(revokedRes.allowed, false);
  assert.equal(revokedRes.code, 'DEVICE_REVOKED');

  // Device missing granular permission cannot decide approvals
  const noApprovalPerm = evaluatePermission({
    action: 'decide_approval',
    principal: makeDevice({
      devicePermissions: {
        remoteCommands: true,
        approvals: false,
        notifications: true,
        fileTransfer: false,
        remoteMic: true,
        mediaControls: false,
        locationOnRequest: false,
      },
    }),
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: false,
  });
  assert.equal(noApprovalPerm.allowed, false);
  assert.equal(noApprovalPerm.code, 'DEVICE_PERMISSION_REVOKED');

  // Device cannot run ownerOrDesktopOnly actions
  const printerDeny = evaluatePermission({
    action: 'printer_command',
    principal: makeDevice(),
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: false,
    hasExplicitApproval: true,
  });
  assert.equal(printerDeny.allowed, false);
  assert.equal(printerDeny.code, 'ROLE_FORBIDDEN');

  // External integration denied when unauthorized
  const extDeny = evaluatePermission({
    action: 'web_research',
    principal: makeOwner(),
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: false,
  });
  assert.equal(extDeny.allowed, false);
  assert.equal(extDeny.code, 'EXTERNAL_INTEGRATIONS_DISABLED');

  // External integration allowed when authorized
  const extOk = evaluatePermission({
    action: 'web_research',
    principal: makeOwner(),
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
  });
  assert.equal(extOk.allowed, true);

  // Unknown actions fail closed
  const unknown = evaluatePermission({
    action: 'rm_rf_root',
    principal: makeOwner(),
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
  });
  assert.equal(unknown.allowed, false);
  assert.equal(unknown.code, 'UNKNOWN_ACTION');

  // Policy summary includes all canonical actions
  const summary = listPolicySummary(rules);
  assert.ok(summary.tools.some((item) => item.action === 'printer_emergency_stop' && item.riskLevel === 'CRITICAL'));
  assert.ok(summary.tools.some((item) => item.action === 'run_agent'));
});

// 2. Agent privilege escalation & tool allowlist enforcement
test('phase3: agents inherit restrictions, cannot escalate permissions, and enforce tool allowlists', () => {
  const rules = makeRules();
  const restrictedAgent: AuthorizationPrincipal['agent'] = {
    id: 'agent-low',
    name: 'Scoped Agent',
    maxPermissionLevel: 1,
    tools: ['read_system', 'create_note'],
  };

  // Allowed tool within level
  const ok = evaluatePermission({
    action: 'create_note',
    principal: { ...makeOwner(), agent: restrictedAgent },
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
    requireAgentToolAllowlist: true,
  });
  assert.equal(ok.allowed, true);

  // Attempting to invoke tool not in allowlist
  const notListed = evaluatePermission({
    action: 'create_task',
    principal: { ...makeOwner(), agent: restrictedAgent },
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
    requireAgentToolAllowlist: true,
  });
  assert.equal(notListed.allowed, false);
  assert.equal(notListed.code, 'AGENT_TOOL_NOT_ALLOWED');

  // Attempting to escalate beyond agent maxPermissionLevel (even if caller is owner!)
  const escalated = evaluatePermission({
    action: 'system_optimize',
    principal: { ...makeOwner(), agent: restrictedAgent },
    permissionRules: rules,
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
    hasExplicitApproval: true,
  });
  assert.equal(escalated.allowed, false);
  assert.equal(escalated.code, 'AGENT_PERMISSION_EXCEEDED');
});

// 3. Approval expiration, replay, argument tampering, duplicate in-flight, restart reconciliation, unsupported
test('phase3: approval engine enforces expiry, replay protection, digest tampering, in-flight lock, and honest unsupported', async () => {
  const { store, getState } = makeIsolatedStore();
  const control = new ExecutionControlManager(false);
  let currentNow = Date.now();
  let runCount = 0;

  const engine = new ApprovalExecutionEngine({
    store,
    control,
    isExternalAuthorized: () => false,
    now: () => currentNow,
  });

  engine.registerExecutor('create_task', async ({ approval }) => {
    runCount += 1;
    // Simulate async work to test duplicate in-flight guard
    await new Promise((r) => setTimeout(r, 40));
    return {
      ok: true,
      status: 'completed',
      result: `Created task: ${String(approval.payload?.title ?? '')}`,
    };
  });

  // (a) Valid create -> decide -> replay blocked -> concurrent duplicate blocked
  const apr1 = engine.createApproval({
    title: 'Create security note',
    action: 'create_task',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Create task "Audit logs"',
    target: 'tasks',
    payload: { title: 'Audit logs' },
  });
  assert.ok(apr1.digest && apr1.digest.length === 64);

  const [resA, resB] = await Promise.all([
    engine.decide({ id: apr1.id, decision: 'approved', principal: makeOwner(), expectedDigest: apr1.digest }),
    engine.decide({ id: apr1.id, decision: 'approved', principal: makeOwner(), expectedDigest: apr1.digest }),
  ]);
  const statuses = [resA.code, resB.code].sort();
  assert.deepEqual(statuses, ['APPROVED_AND_EXECUTED', 'DUPLICATE_IN_FLIGHT']);
  assert.equal(runCount, 1);

  const replay = await engine.decide({
    id: apr1.id,
    decision: 'approved',
    principal: makeOwner(),
    expectedDigest: apr1.digest,
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'ALREADY_DECIDED');
  assert.equal(replay.httpStatus, 409);

  // (b) Expired approval rejected with 410
  const aprExp = engine.createApproval({
    title: 'Expiring action',
    action: 'create_task',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Will expire',
    target: 'tasks',
    payload: { title: 'Too late' },
    ttlMs: 1000,
  });
  currentNow += 2000;
  const expiredRes = await engine.decide({
    id: aprExp.id,
    decision: 'approved',
    principal: makeOwner(),
    expectedDigest: aprExp.digest,
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.code, 'EXPIRED');
  assert.equal(expiredRes.httpStatus, 410);

  // (c) Argument tampering via payloadOverride or mutated stored payload
  const aprTamper = engine.createApproval({
    title: 'Tamper test',
    action: 'create_task',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Original payload',
    target: 'tasks',
    payload: { title: 'Safe task' },
  });
  const overrideAttempt = await engine.decide({
    id: aprTamper.id,
    decision: 'approved',
    principal: makeOwner(),
    expectedDigest: aprTamper.digest,
    payloadOverride: { title: 'Evil mutated task' },
  });
  assert.equal(overrideAttempt.ok, false);
  assert.equal(overrideAttempt.code, 'TAMPERED');
  assert.equal(overrideAttempt.httpStatus, 409);

  // Direct mutation in store invalidates digest
  const aprMut = engine.createApproval({
    title: 'Stored tamper test',
    action: 'create_task',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Stored',
    target: 'tasks',
    payload: { title: 'Original' },
  });
  const stored = getState().approvals.find((a) => a.id === aprMut.id)!;
  stored.payload = { title: 'Tampered' };
  const mutatedRes = await engine.decide({
    id: aprMut.id,
    decision: 'approved',
    principal: makeOwner(),
    expectedDigest: aprMut.digest,
  });
  assert.equal(mutatedRes.ok, false);
  assert.equal(mutatedRes.code, 'TAMPERED');
  assert.equal(mutatedRes.approval?.status, 'revoked');
  assert.notEqual(computeApprovalDigest(stored), aprMut.digest);

  // (d) Unsupported action returns honest 501 unsupported, never fake success
  const aprMail = engine.createApproval({
    title: 'Send email',
    action: 'send_email',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Send email to alice@example.com',
    target: 'alice@example.com',
    payload: { to: 'alice@example.com' },
  });
  // Even when external auth is enabled, no executor exists -> unsupported
  const mailEngine = new ApprovalExecutionEngine({
    store,
    control,
    isExternalAuthorized: () => true,
    now: () => currentNow,
  });
  const mailRes = await mailEngine.decide({
    id: aprMail.id,
    decision: 'approved',
    principal: makeOwner(),
    expectedDigest: aprMail.digest,
  });
  assert.equal(mailRes.ok, false);
  assert.equal(mailRes.code, 'APPROVED_UNSUPPORTED');
  assert.equal(mailRes.httpStatus, 501);
  assert.equal(mailRes.approval?.executionStatus, 'unsupported');

  // (e) Permission revocation between creation and approval blocks execution
  const aprRevoke = engine.createApproval({
    title: 'Device revoked mid-flight',
    action: 'create_task',
    source: 'android',
    agentName: 'Jarvis',
    preview: 'Should block',
    target: 'tasks',
    payload: { title: 'Nope' },
  });
  const revokedDeviceRes = await engine.decide({
    id: aprRevoke.id,
    decision: 'approved',
    principal: makeDevice({ deviceStatus: 'revoked' }),
    expectedDigest: aprRevoke.digest,
  });
  assert.equal(revokedDeviceRes.ok, false);
  assert.equal(revokedDeviceRes.code, 'FORBIDDEN');
  assert.equal(revokedDeviceRes.httpStatus, 403);

  // (f) Restart reconciliation marks running approvals as revoked
  getState().approvals.unshift({
    id: 'apr-crash',
    title: 'Interrupted',
    action: 'create_task',
    level: 1,
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Was running',
    target: 'tasks',
    createdAt: new Date(currentNow).toISOString(),
    status: 'approved',
    executionStatus: 'running',
  });
  const reconciled = engine.reconcileOnStartup();
  assert.ok(reconciled >= 1);
  const crashed = getState().approvals.find((a) => a.id === 'apr-crash')!;
  assert.equal(crashed.status, 'revoked');
  assert.equal(crashed.executionStatus, 'revoked');
});

// 4. Emergency stop: software lock, AbortController cancellation, preserve manually paused workflows, recovery confirm
test('phase3: emergency stop cancels active ops, preserves pre-stop paused workflows, and requires confirmedRecovery', () => {
  const control = new ExecutionControlManager(false);
  const opCtrl = control.registerOperation({ id: 'op-1', kind: 'automation', label: 'Running wf' });
  assert.equal(opCtrl.signal.aborted, false);

  const engaged = control.engage({
    actor: 'owner',
    reason: 'Unit test stop',
    alreadyPausedWorkflowIds: ['wf-user-paused'],
  });
  assert.equal(control.isLocked(), true);
  assert.equal(engaged.abortedCount, 1);
  assert.equal(opCtrl.signal.aborted, true);

  // Cannot release without explicit confirmedRecovery
  const denied = control.release({ actor: 'owner', confirmedRecovery: false });
  assert.equal(denied.ok, false);
  assert.equal(control.isLocked(), true);

  // Explicit recovery release succeeds and preserves pre-stop paused workflow
  const released = control.release({ actor: 'owner', confirmedRecovery: true });
  assert.equal(released.ok, true);
  assert.equal(control.isLocked(), false);
  if (released.ok) {
    assert.equal(released.restoreUnpausedFor('wf-user-paused'), false);
    assert.equal(released.restoreUnpausedFor('wf-was-active'), true);
  }
});

// 5. Automation engine: validation, cancellation, concurrency lock, honest unsupported
test('phase3: automation engine enforces definition validation, concurrency lock, cancellation, and honest unsupported', async () => {
  const { store, getState } = makeIsolatedStore();
  const control = new ExecutionControlManager(false);
  const approvals = new ApprovalExecutionEngine({
    store,
    control,
    isExternalAuthorized: () => false,
  });
  const automations = new AutomationExecutionEngine({
    store,
    control,
    approvals,
    isExternalAuthorized: () => false,
  });
  assert.equal(automations.scheduledExecutionEnabled, false);

  // Definition validation
  assert.equal(
    validateWorkflowDefinition({
      id: '',
      name: '',
      description: '',
      category: 'routine',
      trigger: 'manual',
      enabled: true,
      paused: false,
      errorHandling: 'halt',
      nodes: [],
      runCount: 0,
    }).ok,
    false
  );

  // Register a slow step to test concurrent run blocking & cancellation
  automations.registerHandler('read_system_metrics', async ({ signal }) => {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, 120);
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new Error('Aborted by signal'));
      });
    });
    return { ok: true, detail: 'Read metrics ok' };
  });

  const wfSlow: AutomationWorkflow = {
    id: 'wf-slow',
    name: 'Slow Metrics Check',
    description: 'Tests concurrency and cancellation',
    category: 'routine',
    trigger: 'manual',
    enabled: true,
    paused: false,
    errorHandling: 'halt',
    nodes: [{ id: 'n1', type: 'trigger', label: 'Check CPU metrics', detail: 'Read CPU', permissionLevel: 0 }],
    runCount: 0,
  };
  const wfUnsupported: AutomationWorkflow = {
    id: 'wf-unsup',
    name: 'Unsupported Action Flow',
    description: 'Contains unimplemented external step',
    category: 'routine',
    trigger: 'manual',
    enabled: true,
    paused: false,
    errorHandling: 'halt',
    nodes: [{ id: 'n1', type: 'action', label: 'Launch rocket', detail: 'Unknown step', permissionLevel: 1 }],
    runCount: 0,
  };
  getState().automations.push(wfSlow, wfUnsupported);

  // Concurrent execution rejected with 409
  const firstRun = automations.runWorkflow('wf-slow', makeOwner());
  const secondRun = await automations.runWorkflow('wf-slow', makeOwner());
  assert.equal(secondRun.ok, false);
  assert.equal(secondRun.httpStatus, 409);

  // Cancel the running workflow
  const cancelled = automations.cancelWorkflow('wf-slow');
  assert.equal(cancelled, true);
  const firstRes = await firstRun;
  assert.equal(firstRes.status, 'cancelled');

  // Unsupported action reported honestly (never faked)
  assert.equal(resolveWorkflowNodeAction(wfUnsupported.nodes[0]), 'unsupported_action');
  const unsupRes = await automations.runWorkflow('wf-unsup', makeOwner());
  assert.equal(unsupRes.ok, false);
  assert.equal(unsupRes.status, 'unsupported');
  assert.equal(unsupRes.httpStatus, 501);
});

// 6. Printer safety: capability checks, hardware E-Stop allowed during software emergency stop (mocked HTTP, NO real hardware)
test('phase3: printer E-Stop works during software lock on capable Moonraker mock and blocks unsupported adapters', async () => {
  let estopHits = 0;
  let cancelHits = 0;
  const mockMoonraker = await startMockServer((req, res) => {
    if (req.method === 'POST' && req.url === '/printer/emergency_stop') {
      estopHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result: 'ok' }));
      return;
    }
    if (req.method === 'POST' && req.url === '/printer/print/cancel') {
      cancelHits += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result: 'ok' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const moonraker = new MoonrakerAdapter(makePrinterProfile('moonraker', mockMoonraker.port, false), {
      allowLoopback: true,
      allowEphemeralPorts: true,
      readOnlyPhase: false,
    });
    assert.equal(moonraker.capabilities.emergencyStopSemantics, 'hardware-estop-endpoint');

    // Software emergency stop blocks normal printer command
    const blockedCancel = await moonraker.executeCommand(
      { type: 'cancel_print' },
      { confirmed: true, emergencyStop: true }
    );
    assert.equal(blockedCancel.allowed, false);
    assert.equal(blockedCancel.code, 'EMERGENCY_STOP');
    assert.equal(cancelHits, 0);

    // Software emergency stop does NOT lock out authorized hardware emergency_stop (and no confirmation delay!)
    const estopRes = await moonraker.executeCommand(
      { type: 'emergency_stop' },
      { confirmed: false, emergencyStop: true }
    );
    assert.equal(estopRes.allowed, true);
    assert.equal(estopHits, 1);

    // OctoPrint declares unsupported emergencyStopSemantics and rejects E-Stop
    const octoprint = new OctoPrintAdapter(makePrinterProfile('octoprint', mockMoonraker.port, false), {
      allowLoopback: true,
      allowEphemeralPorts: true,
      readOnlyPhase: false,
    });
    assert.equal(octoprint.capabilities.emergencyStopSemantics, 'unsupported');
    const octoStop = await octoprint.executeCommand(
      { type: 'emergency_stop' },
      { confirmed: true, emergencyStop: false }
    );
    assert.equal(octoStop.allowed, false);
    assert.equal(octoStop.code, 'UNSUPPORTED_CAPABILITY');

    // Creality read-only phase rejects write commands cleanly
    const creality = new CrealityStockAdapter(makePrinterProfile('creality-stock', mockMoonraker.port, true), {
      allowLoopback: true,
      allowEphemeralPorts: true,
      readOnlyPhase: true,
    });
    assert.equal(creality.capabilities.emergencyStopSemantics, 'read-only-phase');
    const crealityWrite = authorizePrinterCommand(
      { type: 'emergency_stop' },
      { readOnlyPhase: true, confirmed: true, capabilities: creality.capabilities }
    );
    assert.equal(crealityWrite.allowed, false);
    assert.equal(crealityWrite.code, 'READ_ONLY_PHASE');
  } finally {
    await mockMoonraker.close();
  }
});

// 7. Live HTTP integration test against server.ts
test('phase3: live server enforces policy endpoint, recovery confirmation, approval replay, and unsupported actions', async () => {
  const srv = await startJarvisServer();
  try {
    // Setup owner from localhost using bearer session response
    const setupResp = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-jarvis-token-response': 'bearer',
      },
      body: JSON.stringify({ passphrase: 'StrongPhase3Password!123' }),
    });
    assert.equal(setupResp.status, 201);
    const setupBody = (await setupResp.json()) as { sessionToken?: string };
    assert.ok(setupBody.sessionToken, 'Expected sessionToken from /api/auth/setup');

    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${setupBody.sessionToken}`,
    };

    // Policy & operations endpoints return structured Phase 3 data
    const policyResp = await fetch(`${srv.baseUrl}/api/permissions/policy`, { headers: authHeaders });
    assert.equal(policyResp.status, 200);
    const policyData = (await policyResp.json()) as {
      tools: Array<{ action: string }>;
      emergencyStopState: { softwareLock: boolean };
    };
    assert.ok(policyData.tools.some((t) => t.action === 'printer_emergency_stop'));

    const stateResp = await fetch(`${srv.baseUrl}/api/state`, { headers: authHeaders });
    assert.equal(stateResp.status, 200);
    const stateData = (await stateResp.json()) as OpenJarvisState;
    assert.equal(stateData.executionPolicy?.scheduledExecutionEnabled, false);

    // Engage emergency stop
    const engageResp = await fetch(`${srv.baseUrl}/api/system/emergency-stop`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ active: true, reason: 'Live Phase 3 test' }),
    });
    assert.equal(engageResp.status, 200);
    const engagedState = (await engageResp.json()) as OpenJarvisState;
    assert.equal(engagedState.emergencyStop, true);

    // Releasing WITHOUT confirmedRecovery must fail with 400
    const badRelease = await fetch(`${srv.baseUrl}/api/system/emergency-stop`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ active: false }),
    });
    assert.equal(badRelease.status, 400);

    // Running an agent or automation while emergency stop is active returns 423
    const agentBlocked = await fetch(`${srv.baseUrl}/api/agents/agent-main/run`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ prompt: 'Hello' }),
    });
    assert.equal(agentBlocked.status, 423);

    const autoBlocked = await fetch(`${srv.baseUrl}/api/automations/${stateData.automations[0].id}/run`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(autoBlocked.status, 423);

    // Release WITH confirmedRecovery succeeds
    const goodRelease = await fetch(`${srv.baseUrl}/api/system/emergency-stop`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ active: false, confirmedRecovery: true }),
    });
    assert.equal(goodRelease.status, 200);
    const releasedState = (await goodRelease.json()) as OpenJarvisState;
    assert.equal(releasedState.emergencyStop, false);

    // Unsupported approval flow via /api/chat -> tampered digest 409 -> /api/approvals/:id/decide honest 403/501
    const chatResp = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: 'send email to test@example.com about report', source: 'desktop' }),
    });
    assert.equal(chatResp.status, 200);
    const chatData = (await chatResp.json()) as { approval?: { id: string; digest?: string } };
    assert.ok(chatData.approval?.id && chatData.approval?.digest);

    // Tampered expectedDigest rejected with 409
    const badDigestResp = await fetch(
      `${srv.baseUrl}/api/approvals/${encodeURIComponent(chatData.approval.id)}/decide`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          decision: 'approved',
          decidedBy: 'desktop',
          expectedDigest: '0'.repeat(64),
        }),
      }
    );
    assert.equal(badDigestResp.status, 409);

    // Cancelling a pending approval succeeds cleanly
    const cancelResp = await fetch(
      `${srv.baseUrl}/api/approvals/${encodeURIComponent(chatData.approval.id)}/cancel`,
      { method: 'POST', headers: authHeaders }
    );
    assert.equal(cancelResp.status, 200);

    // Replaying cancelled approval is rejected with 409
    const replayResp = await fetch(
      `${srv.baseUrl}/api/approvals/${encodeURIComponent(chatData.approval.id)}/decide`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          decision: 'approved',
          decidedBy: 'desktop',
          expectedDigest: chatData.approval.digest,
        }),
      }
    );
    assert.equal(replayResp.status, 409);
  } finally {
    await srv.stop();
  }
});

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
