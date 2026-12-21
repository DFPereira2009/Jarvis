import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import test from 'node:test';
import {
  compareRiskLevels,
  evaluatePermission,
  isValidPermissionLevel,
  isValidRiskLevel,
  RISK_LEVEL_RANK,
  TOOL_REGISTRY,
  type AuthorizationPrincipal,
} from './permissions';
import { ExecutionControlManager } from './execution-control';
import { ApprovalExecutionEngine, computeApprovalDigest } from './approvals';
import { AutomationExecutionEngine } from '../automations/engine';
import { MoonrakerAdapter } from '../printers/moonrakerAdapter';
import type { LocalStore } from '../store';
import type {
  AutomationWorkflow,
  OpenJarvisState,
  PermissionRule,
  PrinterProfile,
  RiskLevel,
} from '../../src/shared/types';
import { createInitialState } from '../../src/shared/seed';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-phase31-'));
process.env.JARVIS_DATA_DIR = tmpRoot;
process.env.OPEN_JARVIS_DATA_DIR = tmpRoot;

function makeRules(
  overrides: Partial<Record<string, { level?: 0 | 1 | 2 | 3; autoExecute?: boolean }>> = {}
): PermissionRule[] {
  const base = createInitialState().permissionRules;
  return base.map((r) => {
    const ov = overrides[r.action];
    if (!ov) return r;
    return {
      ...r,
      level: ov.level ?? r.level,
      autoExecute: ov.autoExecute ?? r.autoExecute,
    };
  });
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

async function startJarvisServer(seedFn?: (dataDir: string) => void): Promise<{
  port: number;
  baseUrl: string;
  dataDir: string;
  stop: () => Promise<void>;
}> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-p31-srv-'));
  if (seedFn) {
    seedFn(dataDir);
  }
  const port = 35000 + Math.floor(Math.random() * 1000);
  const bootstrapToken = 'p31-bootstrap-token-secret-value-123456';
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

// 1. Risk-Level Integrity: unique ordered ranks, HIGH != CRITICAL, fail-closed validation, no rule/approval bypass
test('phase3.1: risk levels have unique ordered ranks, HIGH and CRITICAL are distinct, and malformed levels fail closed', () => {
  assert.deepEqual(RISK_LEVEL_RANK, {
    READ_ONLY: 0,
    LOW: 1,
    MEDIUM: 2,
    HIGH: 3,
    CRITICAL: 4,
  });

  const ranks = Object.values(RISK_LEVEL_RANK);
  assert.equal(new Set(ranks).size, 5, 'All 5 risk levels must have unique numeric values');
  assert.ok(RISK_LEVEL_RANK.HIGH < RISK_LEVEL_RANK.CRITICAL);
  assert.equal(compareRiskLevels('CRITICAL', 'HIGH'), 1);
  assert.equal(compareRiskLevels('HIGH', 'CRITICAL'), -1);

  assert.equal(TOOL_REGISTRY.bulk_delete.riskLevel, 'HIGH');
  assert.equal(TOOL_REGISTRY.financial_transaction.riskLevel, 'CRITICAL');
  assert.equal(TOOL_REGISTRY.printer_emergency_stop.riskLevel, 'CRITICAL');
  assert.equal(TOOL_REGISTRY.engage_emergency_stop.riskLevel, 'CRITICAL');

  // Verify HIGH vs CRITICAL distinction at runtime evaluation
  const rulesAllAuto = makeRules({
    bulk_delete: { level: 1, autoExecute: true },
    financial_transaction: { level: 1, autoExecute: true },
    send_email: { level: 1, autoExecute: true },
    printer_command: { level: 1, autoExecute: true },
  });

  const bulkEval = evaluatePermission({
    action: 'bulk_delete',
    principal: makeOwner(),
    permissionRules: rulesAllAuto,
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
  });
  const finEval = evaluatePermission({
    action: 'financial_transaction',
    principal: makeOwner(),
    permissionRules: rulesAllAuto,
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
  });
  assert.equal(bulkEval.allowed, false);
  assert.equal(bulkEval.code, 'APPROVAL_REQUIRED');
  assert.equal(bulkEval.riskLevel, 'HIGH');

  assert.equal(finEval.allowed, false);
  assert.equal(finEval.code, 'APPROVAL_REQUIRED');
  assert.equal(finEval.riskLevel, 'CRITICAL');
  assert.notEqual(bulkEval.riskLevel, finEval.riskLevel);

  // requestedRiskOverride CRITICAL distinguishes over HIGH bulk_delete
  const escalatedEval = evaluatePermission({
    action: 'bulk_delete',
    principal: makeOwner(),
    permissionRules: rulesAllAuto,
    emergencyStop: false,
    externalIntegrationsAuthorized: true,
    requestedRiskOverride: 'CRITICAL',
    hasExplicitApproval: true,
  });
  assert.equal(escalatedEval.allowed, true);
  assert.equal(escalatedEval.riskLevel, 'CRITICAL');

  // Emergency stop distinction: HIGH blocked, CRITICAL emergency_stop allowed
  const bulkStop = evaluatePermission({
    action: 'bulk_delete',
    principal: makeOwner(),
    permissionRules: rulesAllAuto,
    emergencyStop: true,
    externalIntegrationsAuthorized: true,
    hasExplicitApproval: true,
  });
  assert.equal(bulkStop.allowed, false);
  assert.equal(bulkStop.code, 'EMERGENCY_STOP_ACTIVE');

  const eStopEval = evaluatePermission({
    action: 'printer_emergency_stop',
    principal: makeOwner(),
    permissionRules: rulesAllAuto,
    emergencyStop: true,
    externalIntegrationsAuthorized: false,
    hasExplicitApproval: false,
  });
  assert.equal(eStopEval.allowed, true);
  assert.equal(eStopEval.code, 'ALLOWED');
  assert.equal(eStopEval.riskLevel, 'CRITICAL');
  assert.equal(eStopEval.requiresApproval, false);

  // Malformed risk or permission levels fail closed
  assert.equal(isValidRiskLevel('UNKNOWN'), false);
  assert.equal(isValidPermissionLevel(4), false);

  const badRisk = evaluatePermission({
    action: 'read_system',
    principal: makeOwner(),
    permissionRules: rulesAllAuto,
    emergencyStop: false,
    externalIntegrationsAuthorized: false,
    requestedRiskOverride: 'EXTREME' as unknown as RiskLevel,
  });
  assert.equal(badRisk.allowed, false);
  assert.equal(badRisk.code, 'INVALID_RISK_LEVEL');

  const badSysLevel = evaluatePermission({
    action: 'read_system',
    principal: makeOwner(),
    permissionRules: rulesAllAuto,
    emergencyStop: false,
    externalIntegrationsAuthorized: false,
    systemMaxLevel: 99 as unknown as 3,
  });
  assert.equal(badSysLevel.allowed, false);
  assert.equal(badSysLevel.code, 'INVALID_RISK_LEVEL');
});

// 2. Emergency Stop Race-Condition & Upstream Hardware Failure Honesty
test('phase3.1: software emergency stop racing with Moonraker hardware E-Stop does not abort hardware stop, and HTTP failure returns UPSTREAM_ERROR', async () => {
  let estopMode: 'slow-ok' | 'fail-500' = 'slow-ok';
  let estopAttempts = 0;

  const mockMoonraker = await startMockServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/printer/emergency_stop') {
      estopAttempts += 1;
      if (estopMode === 'slow-ok') {
        await new Promise((r) => setTimeout(r, 80));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'ok' }));
      } else {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'MCU fault' }));
      }
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const control = new ExecutionControlManager(false);
    const activeOp = control.registerOperation({ id: 'op-normal', kind: 'automation', label: 'Normal op' });
    const moonraker = new MoonrakerAdapter(makePrinterProfile('moonraker', mockMoonraker.port, false), {
      allowLoopback: true,
      allowEphemeralPorts: true,
      readOnlyPhase: false,
    });

    // Race: hardware emergency_stop starts while software emergency stop engages mid-flight
    const hwStopPromise = moonraker.executeCommand(
      { type: 'emergency_stop' },
      { confirmed: false, emergencyStop: control.isLocked() }
    );
    await new Promise((r) => setTimeout(r, 15));
    const engaged = control.engage({
      actor: 'owner',
      reason: 'Race test',
      alreadyPausedWorkflowIds: ['wf-already-paused'],
    });
    assert.equal(engaged.abortedCount, 1);
    assert.equal(activeOp.signal.aborted, true);

    const hwRes = await hwStopPromise;
    assert.equal(hwRes.allowed, true);
    assert.equal(hwRes.executed, true);
    assert.equal(estopAttempts, 1);

    // HTTP 500 or unreachable adapter NEVER silently succeeds or reports code='ALLOWED'
    estopMode = 'fail-500';
    const failRes = await moonraker.executeCommand(
      { type: 'emergency_stop' },
      { confirmed: false, emergencyStop: true }
    );
    assert.equal(failRes.allowed, false);
    assert.equal(failRes.code, 'UPSTREAM_ERROR');
    assert.ok(failRes.upstreamError);

    await mockMoonraker.close();

    // Closed socket / unreachable printer also reports UPSTREAM_ERROR
    const deadRes = await moonraker.executeCommand(
      { type: 'emergency_stop' },
      { confirmed: false, emergencyStop: true }
    );
    assert.equal(deadRes.allowed, false);
    assert.equal(deadRes.code, 'UPSTREAM_ERROR');
  } finally {
    await mockMoonraker.close().catch(() => {});
  }
});

// 3. Approval Integrity: expiresAt/target/risk/fieldOverrides protection, startup audit, and mid-flight abort race
test('phase3.1: approval engine protects expiresAt, immutable fields, startup state, and mid-flight cancellation', async () => {
  const { store, getState } = makeIsolatedStore();
  const control = new ExecutionControlManager(false);
  const currentNow = Date.now();

  const engine = new ApprovalExecutionEngine({
    store,
    control,
    isExternalAuthorized: () => false,
    now: () => currentNow,
  });

  // (a) Extending or stripping expiresAt invalidates digest / fails closed
  const apr1 = engine.createApproval({
    title: 'Task approval',
    action: 'create_task',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Create task',
    target: 'tasks',
    payload: { title: 'Test' },
    ttlMs: 60_000,
  });
  const stored1 = getState().approvals.find((a) => a.id === apr1.id)!;
  stored1.expiresAt = new Date(currentNow + 3_600_000).toISOString();
  const extRes = await engine.decide({
    id: apr1.id,
    decision: 'approved',
    principal: makeOwner(),
    expectedDigest: apr1.digest,
  });
  assert.equal(extRes.ok, false);
  assert.equal(extRes.code, 'TAMPERED');
  assert.equal(extRes.approval?.status, 'revoked');

  const aprStrip = engine.createApproval({
    title: 'Strip expiry',
    action: 'create_task',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Create task',
    target: 'tasks',
    payload: { title: 'Strip' },
  });
  delete getState().approvals.find((a) => a.id === aprStrip.id)!.expiresAt;
  const stripRes = await engine.decide({
    id: aprStrip.id,
    decision: 'approved',
    principal: makeOwner(),
    expectedDigest: aprStrip.digest,
  });
  assert.equal(stripRes.ok, false);
  assert.equal(stripRes.code, 'UNCERTAIN_STATE');
  assert.equal(stripRes.approval?.status, 'revoked');

  // (b) fieldOverrides rejected with TAMPERED
  const aprOv = engine.createApproval({
    title: 'Field override check',
    action: 'create_task',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Safe task',
    target: 'tasks',
    payload: { title: 'Safe' },
  });
  const ovRes = await engine.decide({
    id: aprOv.id,
    decision: 'approved',
    principal: makeOwner(),
    expectedDigest: aprOv.digest,
    fieldOverrides: { target: 'different-target', action: 'bulk_delete' },
  });
  assert.equal(ovRes.ok, false);
  assert.equal(ovRes.code, 'TAMPERED');
  assert.equal(ovRes.httpStatus, 409);

  // (c) Startup reconciliation revokes tampered pending approval
  const aprBoot = engine.createApproval({
    title: 'Boot check',
    action: 'create_task',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Boot',
    target: 'tasks',
    payload: { title: 'Boot' },
  });
  getState().approvals.find((a) => a.id === aprBoot.id)!.target = 'tampered-on-disk';
  const changed = engine.reconcileOnStartup();
  assert.ok(changed >= 1);
  assert.equal(getState().approvals.find((a) => a.id === aprBoot.id)!.status, 'revoked');

  // (d) Mid-flight abort race: executor finishes cleanly after abort -> result MUST be cancelled, not completed
  engine.registerExecutor('create_task', async () => {
    await new Promise((r) => setTimeout(r, 60));
    return { ok: true, status: 'completed', result: 'Should not report completed' };
  });
  const aprRace = engine.createApproval({
    title: 'Cancel race',
    action: 'create_task',
    source: 'chat',
    agentName: 'Jarvis',
    preview: 'Race',
    target: 'tasks',
    payload: { title: 'Race' },
  });
  const decidePromise = engine.decide({
    id: aprRace.id,
    decision: 'approved',
    principal: makeOwner(),
    expectedDigest: aprRace.digest,
  });
  await new Promise((r) => setTimeout(r, 15));
  control.engage({ actor: 'owner', reason: 'Stop during approval execution' });
  const raceRes = await decidePromise;
  assert.equal(raceRes.ok, false);
  assert.equal(raceRes.code, 'APPROVED_CANCELLED');
  assert.equal(raceRes.approval?.status, 'cancelled');
  assert.equal(raceRes.approval?.executionStatus, 'cancelled');
});

// 4. Mid-Flight Revocation & Concurrency: device revocation, agent permission reduction, owner rule tightening
test('phase3.1: mid-workflow device revocation, agent permission downgrade, and owner rule update take effect immediately', async () => {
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

  // Ensure device dev-1 exists in store
  getState().devices.push({
    id: 'dev-1',
    name: 'Android Companion',
    platform: 'android',
    model: 'Pixel',
    ipAddress: '192.168.1.50',
    networkMode: 'local-wifi',
    status: 'connected',
    batteryPct: 90,
    lastSeen: new Date().toISOString(),
    pairedAt: new Date().toISOString(),
    fingerprint: 'fp-1',
    permissions: {
      remoteCommands: true,
      approvals: true,
      notifications: true,
      fileTransfer: false,
      remoteMic: true,
      mediaControls: false,
      locationOnRequest: false,
    },
  });

  const wfTwoSteps: AutomationWorkflow = {
    id: 'wf-mid-revoke',
    name: 'Two Step Revoke Test',
    description: 'Step 1 checks metrics, step 2 creates task',
    category: 'routine',
    trigger: 'manual',
    enabled: true,
    paused: false,
    errorHandling: 'halt',
    nodes: [
      { id: 'n1', type: 'trigger', label: 'Check CPU metrics', detail: 'Read CPU', permissionLevel: 0 },
      { id: 'n2', type: 'action', label: 'Create task entry', detail: 'Add task', permissionLevel: 1 },
    ],
    runCount: 0,
  };
  getState().automations.push(wfTwoSteps);

  let step2Calls = 0;
  let hookAfterStep1: (() => void) | null = null;
  automations.registerHandler('read_system_metrics', async () => {
    hookAfterStep1?.();
    return { ok: true, detail: 'CPU ok' };
  });
  automations.registerHandler('create_task', async () => {
    step2Calls += 1;
    return { ok: true, detail: 'Task created' };
  });

  // Scenario A: Device revoked right after step 1 -> step 2 MUST block with DEVICE_REVOKED
  hookAfterStep1 = () => {
    getState().devices[0].status = 'revoked';
    control.cancelOperationsForActor('dev-1', 'Device revoked');
  };
  const devRevokeRes = await automations.runWorkflow('wf-mid-revoke', makeDevice());
  assert.equal(devRevokeRes.ok, false);
  assert.equal(devRevokeRes.status, 'cancelled');
  assert.equal(step2Calls, 0);

  // Restore device, Scenario B: Agent maxPermissionLevel reduced mid-run (without aborting step 1) -> step 2 blocked by AGENT_PERMISSION_EXCEEDED
  getState().devices[0].status = 'connected';
  getState().agents.push({
    id: 'agent-scoped-mid',
    name: 'Scoped Agent',
    role: 'Worker',
    description: 'Test',
    modelId: 'qwen2.5:1.5b',
    maxPermissionLevel: 2,
    tools: ['read_system_metrics', 'create_task'],
    status: 'idle',
    isCustom: true,
    sharedContextEnabled: true,
  });
  hookAfterStep1 = () => {
    const a = getState().agents.find((x) => x.id === 'agent-scoped-mid')!;
    a.maxPermissionLevel = 0; // downgrade below create_task (level 1)
  };
  const agentPrincipal: AuthorizationPrincipal = {
    ...makeOwner(),
    agent: {
      id: 'agent-scoped-mid',
      name: 'Scoped Agent',
      maxPermissionLevel: 2,
      tools: ['read_system_metrics', 'create_task'],
    },
  };
  const agentDowngradeRes = await automations.runWorkflow('wf-mid-revoke', agentPrincipal);
  assert.equal(agentDowngradeRes.ok, false);
  assert.equal(agentDowngradeRes.status, 'blocked');
  assert.match(agentDowngradeRes.summary, /max permission level/i);
  assert.equal(step2Calls, 0);

  // Scenario C: Owner changes permission rule create_document -> level 2 & autoExecute: false mid-run -> step 2 pauses for approval
  hookAfterStep1 = () => {
    const r = getState().permissionRules.find((x) => x.action === 'create_document')!;
    r.level = 2;
    r.autoExecute = false;
  };
  const ruleChangeRes = await automations.runWorkflow('wf-mid-revoke', makeOwner());
  assert.equal(ruleChangeRes.status, 'paused-approval');
  assert.ok(ruleChangeRes.approvalId);
  assert.equal(step2Calls, 0);
});

// 5. Live HTTP server integration for Phase 3.1 fixes (fieldOverrides 409, mocked Moonraker HTTP 502 & E-Stop during software lock)
test('phase3.1: live server enforces approval fieldOverrides, printer upstream HTTP 502, and pre-paused workflow preservation', async () => {
  let moonrakerShouldFail = false;
  const mockPrinter = await startMockServer((req, res) => {
    if (req.method === 'POST' && req.url === '/printer/emergency_stop') {
      if (moonrakerShouldFail) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Offline' }));
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'ok' }));
      }
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const seededPrinterId = 'prt-mock-31';
  const srv = await startJarvisServer((dataDir) => {
    const initial = createInitialState();
    initial.printers.push({
      id: seededPrinterId,
      name: 'Mock Klipper',
      provider: 'moonraker',
      host: '127.0.0.1',
      httpPort: mockPrinter.port,
      wsPort: mockPrinter.port,
      enabled: true,
      readOnlyMode: false,
      cameraEnabled: false,
      addedAt: new Date().toISOString(),
    });
    // Pause the second automation manually prior to emergency stop
    if (initial.automations.length > 1) {
      initial.automations[1].paused = true;
    }
    fs.writeFileSync(path.join(dataDir, 'openjarvis-store.json'), JSON.stringify(initial, null, 2), 'utf8');
  });

  try {
    const setupResp = await fetch(`${srv.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-jarvis-token-response': 'bearer' },
      body: JSON.stringify({ passphrase: 'Phase31StrongPassphrase!123' }),
    });
    assert.equal(setupResp.status, 201);
    const { sessionToken } = (await setupResp.json()) as { sessionToken: string };
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    };

    // 1. Approval fieldOverrides rejected with 409 TAMPERED
    const chatResp = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: 'send email to user@example.com about audit', source: 'desktop' }),
    });
    assert.equal(chatResp.status, 200);
    const chatData = (await chatResp.json()) as { approval?: { id: string; digest: string } };
    assert.ok(chatData.approval?.id && chatData.approval.digest);

    const overrideResp = await fetch(
      `${srv.baseUrl}/api/approvals/${encodeURIComponent(chatData.approval.id)}/decide`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          decision: 'approved',
          expectedDigest: chatData.approval.digest,
          target: 'hijacked-target',
          expiresAt: '2099-01-01T00:00:00.000Z',
        }),
      }
    );
    assert.equal(overrideResp.status, 409);
    const ovJson = (await overrideResp.json()) as { code: string };
    assert.equal(ovJson.code, 'TAMPERED');

    // 2. Engage software emergency stop -> normal printer command blocked 423, hardware emergency_stop allowed 200
    const engageResp = await fetch(`${srv.baseUrl}/api/system/emergency-stop`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ active: true, reason: 'Phase 3.1 live race/printer test' }),
    });
    assert.equal(engageResp.status, 200);

    const normalCmdBlocked = await fetch(`${srv.baseUrl}/api/printers/${seededPrinterId}/command`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ command: { type: 'cancel_print' }, confirmed: true }),
    });
    assert.equal(normalCmdBlocked.status, 423);

    const hwStopOk = await fetch(`${srv.baseUrl}/api/printers/${seededPrinterId}/command`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ command: { type: 'emergency_stop' }, confirmed: false }),
    });
    assert.equal(hwStopOk.status, 200);
    const hwStopJson = (await hwStopOk.json()) as { allowed: boolean; executed?: boolean };
    assert.equal(hwStopJson.allowed, true);
    assert.equal(hwStopJson.executed, true);

    // 3. Upstream failure returns HTTP 502 with UPSTREAM_ERROR
    moonrakerShouldFail = true;
    const hwStopFail = await fetch(`${srv.baseUrl}/api/printers/${seededPrinterId}/command`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ command: { type: 'emergency_stop' }, confirmed: false }),
    });
    assert.equal(hwStopFail.status, 502);
    const hwFailJson = (await hwStopFail.json()) as { allowed: boolean; code: string };
    assert.equal(hwFailJson.allowed, false);
    assert.equal(hwFailJson.code, 'UPSTREAM_ERROR');

    // 4. Release emergency stop -> pre-paused automation remains paused
    const releaseResp = await fetch(`${srv.baseUrl}/api/system/emergency-stop`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ active: false, confirmedRecovery: true }),
    });
    assert.equal(releaseResp.status, 200);
    const releasedState = (await releaseResp.json()) as OpenJarvisState;
    if (releasedState.automations.length > 1) {
      assert.equal(releasedState.automations[0].paused, false);
      assert.equal(releasedState.automations[1].paused, true);
    }
  } finally {
    await srv.stop();
    await mockPrinter.close();
  }
});

// 6. Concurrent requests exceeding permission limits & AbortSignal propagation on revocation
test('phase3.1: concurrent privileged requests exceeding limits are all blocked and revocation propagates AbortSignal immediately', async () => {
  const { store, getState } = makeIsolatedStore();
  const control = new ExecutionControlManager(false);
  const approvals = new ApprovalExecutionEngine({
    store,
    control,
    isExternalAuthorized: () => true,
  });
  const automations = new AutomationExecutionEngine({
    store,
    control,
    approvals,
    isExternalAuthorized: () => true,
  });

  // Track handler execution and AbortSignal events
  let systemOptimizeExecutions = 0;
  let abortedSignals = 0;
  automations.registerHandler('system_optimize', async () => {
    systemOptimizeExecutions += 1;
    return { ok: true, detail: 'Optimized' };
  });
  automations.registerHandler('read_system_metrics', async ({ signal }) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 120);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        abortedSignals += 1;
        reject(new Error('Aborted via signal'));
      });
    });
    return { ok: true, detail: 'Metrics ok' };
  });

  // Create 4 distinct workflows requiring Level 2 (system_optimize)
  const restrictedAgent: AuthorizationPrincipal['agent'] = {
    id: 'agent-concurrent-low',
    name: 'Low Concurrent Agent',
    maxPermissionLevel: 1,
    tools: ['system_optimize', 'read_system_metrics'],
  };

  for (let i = 0; i < 4; i++) {
    getState().automations.push({
      id: `wf-conc-${i}`,
      name: `Concurrent Priv Flow ${i}`,
      description: 'Tests concurrent permission boundary',
      category: 'routine',
      trigger: 'manual',
      enabled: true,
      paused: false,
      errorHandling: 'halt',
      nodes: [
        { id: `n-${i}`, type: 'action', label: 'Optimize runtime', detail: 'Trim memory', permissionLevel: 2 },
      ],
      runCount: 0,
    });
  }

  // Fire all 4 privileged runs concurrently under a Level-1 agent -> all 4 must block cleanly
  const concResults = await Promise.all(
    [0, 1, 2, 3].map((i) =>
      automations.runWorkflow(`wf-conc-${i}`, { ...makeOwner(), agent: restrictedAgent })
    )
  );
  assert.equal(systemOptimizeExecutions, 0);
  for (const res of concResults) {
    assert.equal(res.ok, false);
    assert.equal(res.status, 'blocked');
  }

  // Verify AbortSignal propagation across active ops for a revoked device
  getState().devices.push({
    id: 'dev-abort-test',
    name: 'Abort Companion',
    platform: 'android',
    model: 'Pixel',
    ipAddress: '192.168.1.99',
    networkMode: 'local-wifi',
    status: 'connected',
    batteryPct: 80,
    lastSeen: new Date().toISOString(),
    pairedAt: new Date().toISOString(),
    fingerprint: 'fp-abort',
    permissions: {
      remoteCommands: true,
      approvals: true,
      notifications: true,
      fileTransfer: false,
      remoteMic: false,
      mediaControls: false,
      locationOnRequest: false,
    },
  });
  getState().automations.push({
    id: 'wf-abort-signal',
    name: 'Long Read Signal Test',
    description: 'Slow read step',
    category: 'routine',
    trigger: 'manual',
    enabled: true,
    paused: false,
    errorHandling: 'halt',
    nodes: [{ id: 'n-slow', type: 'trigger', label: 'Check CPU metrics', detail: 'Read CPU', permissionLevel: 0 }],
    runCount: 0,
  });

  const devRunPromise = automations.runWorkflow(
    'wf-abort-signal',
    makeDevice({ id: 'dev-abort-test' })
  );
  await new Promise((r) => setTimeout(r, 20));
  const cancelledCount = control.cancelOperationsForActor('dev-abort-test', 'Device revoked');
  assert.equal(cancelledCount, 1);
  const devRunRes = await devRunPromise;
  assert.equal(devRunRes.ok, false);
  assert.equal(devRunRes.status, 'cancelled');
  assert.equal(abortedSignals, 1);
});

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
