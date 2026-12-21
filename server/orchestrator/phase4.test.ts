import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import test from 'node:test';
import { createInitialState } from '../../src/shared/seed';
import type { OpenJarvisState, OrchestratorTask } from '../../src/shared/types';
import { MemoryDatabase } from '../memory/db';
import { KnowledgeGraphStore } from '../memory/graph';
import { ApprovalExecutionEngine } from '../security/approvals';
import { CloudConsentManager } from '../security/consent';
import { ExecutionControlManager } from '../security/execution-control';
import type { AuthorizationPrincipal } from '../security/permissions';
import type { LocalStore } from '../store';
import { AgentModelRouter } from './model-router';
import { AgentOrchestrator, validateStepOutput } from './orchestrator';
import { OrchestratorPersistence } from './persistence';
import { computeInheritedAgentMaxLevel, ToolExecutionRunner } from './tool-runner';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-phase4-unit-'));

function createTestHarness(options?: {
  externalAuthorized?: boolean;
  policy?: {
    maxDelegationDepth?: number;
    maxConcurrentSubtasks?: number;
    maxStepsPerTask?: number;
    defaultStepTimeoutMs?: number;
    allowRetryOnce?: boolean;
  };
  modelExecutor?: ConstructorParameters<typeof AgentOrchestrator>[0]['modelExecutor'];
}) {
  const dbPath = path.join(tempDir, `orch-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.sqlite`);
  const memoryDb = new MemoryDatabase({ dbPath });
  const graph = new KnowledgeGraphStore(memoryDb);
  const persistence = new OrchestratorPersistence(memoryDb);
  const state = createInitialState();

  // Typed in-memory store matching LocalStore interface methods used by security & orchestrator
  const fakeStore: Pick<LocalStore, 'getState' | 'update' | 'addAudit'> = {
    getState: () => state,
    update: (mutator: (draft: OpenJarvisState) => void) => {
      mutator(state);
      return state;
    },
    addAudit: (actor, action, level, outcome, detail) => {
      const entry = {
        id: `aud-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        actor,
        action,
        level,
        outcome,
        detail,
      };
      state.auditLog.unshift(entry);
      return entry;
    },
  };
  const store = fakeStore as LocalStore;

  let externalAuthorized = options?.externalAuthorized ?? false;
  const executionControl = new ExecutionControlManager(false);
  const approvals = new ApprovalExecutionEngine({
    store,
    control: executionControl,
    isExternalAuthorized: () => externalAuthorized,
  });
  const consentManager = new CloudConsentManager();
  const modelRouter = new AgentModelRouter({
    consentManager,
    prober: async (url) => ({
      reachable: true,
      endpoint: url,
      models: state.models.filter((m) => m.provider === 'ollama').map((m) => m.id),
    }),
  });

  const toolRunner = new ToolExecutionRunner({
    store,
    control: executionControl,
    approvals,
    isExternalAuthorized: () => externalAuthorized,
  });

  toolRunner.registerHandler('read_system_metrics', async () => ({
    ok: true,
    output: 'CPU 18% · RAM 11.2/32 GB',
  }));
  toolRunner.registerHandler('retrieve_memory', async ({ args }) => ({
    ok: true,
    output: `Scoped memory match for "${String(args.query)}"`,
  }));
  toolRunner.registerHandler('create_note', async ({ args }) => ({
    ok: true,
    output: `Created note "${String(args.title)}"`,
  }));

  const updates: OrchestratorTask[] = [];
  const orchestrator = new AgentOrchestrator({
    store,
    persistence,
    modelRouter,
    toolRunner,
    executionControl,
    isExternalAuthorized: () => externalAuthorized,
    memoryGraph: graph,
    policy: options?.policy,
    modelExecutor:
      options?.modelExecutor ??
      (async ({ agent, prompt }) => ({
        ok: true,
        text: `[${agent.name}] Completed: ${prompt.slice(0, 120)}`,
        executedBy: `mock:${agent.modelId}`,
      })),
    onTaskUpdate: (task) => updates.push(structuredClone(task)),
  });

  const cleanup = () => {
    memoryDb.close();
  };

  return {
    dbPath,
    memoryDb,
    graph,
    persistence,
    state,
    store,
    executionControl,
    approvals,
    toolRunner,
    orchestrator,
    updates,
    setExternalAuthorized: (val: boolean) => {
      externalAuthorized = val;
    },
    cleanup,
  };
}

const OWNER_PRINCIPAL: AuthorizationPrincipal = {
  role: 'owner',
  id: 'owner-1',
  label: 'Owner Session',
};

test('1. Simple prompt routes directly without multi-agent fan-out; complex prompt decomposes to multi-agent DAG', async () => {
  const h = createTestHarness();
  try {
    const simple = await h.orchestrator.runTask({
      prompt: 'Hello Jarvis',
      principal: OWNER_PRINCIPAL,
    });
    assert.equal(simple.status, 'COMPLETED');
    assert.equal(simple.mode, 'direct');
    assert.equal(simple.steps.length, 1);
    assert.equal(simple.steps[0].agentId, 'agent-main');

    const complex = await h.orchestrator.runTask({
      prompt:
        'Research local model benchmarks, audit security permissions, and verify QA regression coverage',
      principal: OWNER_PRINCIPAL,
    });
    assert.equal(complex.status, 'COMPLETED');
    assert.equal(complex.mode, 'multi-agent');
    assert.ok(complex.steps.length >= 3);
    const coordinatorStep = complex.steps[complex.steps.length - 1];
    assert.equal(coordinatorStep.agentId, 'agent-main');
    assert.ok(coordinatorStep.dependsOn.length >= 2);
  } finally {
    h.cleanup();
  }
});

test('2. Sequential task delegation respects strict dependency order', async () => {
  const order: string[] = [];
  const h = createTestHarness({
    modelExecutor: async ({ agent, prompt, extraContext }) => {
      order.push(`${agent.id}:start`);
      await new Promise((r) => setTimeout(r, 15));
      order.push(`${agent.id}:end`);
      return {
        ok: true,
        text: `Output from ${agent.name} for "${prompt}" | sawUpstream=${Boolean(
          extraContext?.includes('Upstream Dependency Outputs')
        )}`,
        executedBy: `mock:${agent.modelId}`,
      };
    },
  });

  try {
    const task = await h.orchestrator.runTask({
      prompt: 'Sequential pipeline',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'multi-agent',
        planReason: 'Sequential test DAG',
        steps: [
          {
            id: 's1',
            agentId: 'agent-research',
            title: 'Step 1 research',
            objective: 'Gather technical baseline',
            expectedOutput: 'Research notes',
          },
          {
            id: 's2',
            agentId: 'agent-dev',
            title: 'Step 2 implementation',
            objective: 'Use baseline to propose fix',
            expectedOutput: 'Code plan',
            dependsOn: ['s1'],
          },
        ],
      },
    });

    assert.equal(task.status, 'COMPLETED');
    assert.deepEqual(order, ['agent-research:start', 'agent-research:end', 'agent-dev:start', 'agent-dev:end']);
    assert.equal(task.steps[0].groupIndex, 0);
    assert.equal(task.steps[1].groupIndex, 1);
    assert.ok(task.steps[1].output?.includes('sawUpstream=true'));
  } finally {
    h.cleanup();
  }
});

test('3. Parallel task delegation executes independent wave steps concurrently', async () => {
  let concurrentPeak = 0;
  let activeCount = 0;
  const h = createTestHarness({
    policy: { maxConcurrentSubtasks: 3 },
    modelExecutor: async ({ agent }) => {
      activeCount += 1;
      concurrentPeak = Math.max(concurrentPeak, activeCount);
      await new Promise((r) => setTimeout(r, 40));
      activeCount -= 1;
      return {
        ok: true,
        text: `Parallel result from ${agent.name}`,
        executedBy: 'mock:local',
      };
    },
  });

  try {
    const task = await h.orchestrator.runTask({
      prompt: 'Parallel independent analysis',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'multi-agent',
        planReason: 'Parallel wave test',
        steps: [
          {
            id: 'p1',
            agentId: 'agent-research',
            title: 'Parallel Research',
            objective: 'Branch A',
            expectedOutput: 'A',
          },
          {
            id: 'p2',
            agentId: 'agent-security',
            title: 'Parallel Security',
            objective: 'Branch B',
            expectedOutput: 'B',
          },
          {
            id: 'p3',
            agentId: 'agent-main',
            title: 'Synthesis',
            objective: 'Merge A and B',
            expectedOutput: 'Final',
            dependsOn: ['p1', 'p2'],
          },
        ],
      },
    });

    assert.equal(task.status, 'COMPLETED');
    assert.equal(concurrentPeak, 2);
    assert.equal(task.steps[0].groupIndex, 0);
    assert.equal(task.steps[1].groupIndex, 0);
    assert.equal(task.steps[2].groupIndex, 1);
  } finally {
    h.cleanup();
  }
});

test('4. Scoped A2A context excludes raw sensitive memory and stops downstream steps when upstream fails', async () => {
  let seenContext = '';
  const h = createTestHarness({
    modelExecutor: async ({ agent, extraContext }) => {
      if (agent.id === 'agent-dev') {
        return { ok: false, error: 'Simulated hard upstream failure' };
      }
      seenContext = extraContext ?? '';
      return { ok: true, text: 'Checked context', executedBy: 'mock:local' };
    },
  });

  try {
    h.graph.createNode({
      entityType: 'fact',
      memoryKind: 'semantic',
      name: 'Secret Key Token',
      description: 'SENSITIVE_SECRET_XYZ_999',
      privacy: 'sensitive',
      projectKey: 'alpha',
    });
    h.graph.createNode({
      entityType: 'project',
      memoryKind: 'project',
      name: 'Alpha Architecture',
      description: 'Public architecture notes for project Alpha',
      privacy: 'project',
      projectKey: 'alpha',
    });

    const cleanRun = await h.orchestrator.runTask({
      prompt: 'Check Alpha Architecture and Secret Key Token context',
      projectKey: 'alpha',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'single-agent',
        planReason: 'Scoped memory isolation check',
        steps: [
          {
            id: 'm1',
            agentId: 'agent-research',
            title: 'Read scoped project memory',
            objective: 'Inspect Alpha Architecture and Secret Key Token',
            expectedOutput: 'Report',
          },
        ],
      },
    });
    assert.equal(cleanRun.status, 'COMPLETED');
    assert.ok(!seenContext.includes('SENSITIVE_SECRET_XYZ_999'));

    const failedChain = await h.orchestrator.runTask({
      prompt: 'Failing dependency chain',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'multi-agent',
        planReason: 'Upstream failure blocks downstream',
        steps: [
          {
            id: 'u1',
            agentId: 'agent-dev',
            title: 'Broken step',
            objective: 'Fail',
            expectedOutput: 'None',
            maxRetries: 0,
          },
          {
            id: 'd1',
            agentId: 'agent-qa',
            title: 'Downstream QA',
            objective: 'Should not execute',
            expectedOutput: 'None',
            dependsOn: ['u1'],
          },
        ],
      },
    });

    assert.equal(failedChain.steps[0].status, 'FAILED');
    assert.equal(failedChain.steps[1].status, 'BLOCKED');
    assert.notEqual(failedChain.status, 'COMPLETED');
  } finally {
    h.cleanup();
  }
});

test('5. Circular delegation and max delegation depth / step limits fail closed before execution', async () => {
  const h = createTestHarness({
    policy: { maxDelegationDepth: 2, maxStepsPerTask: 3 },
  });
  try {
    const cycleTask = await h.orchestrator.runTask({
      prompt: 'Cyclic plan',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'multi-agent',
        planReason: 'Cycle test',
        steps: [
          {
            id: 'a',
            agentId: 'agent-dev',
            title: 'Step A',
            objective: 'A',
            expectedOutput: 'A',
            dependsOn: ['b'],
          },
          {
            id: 'b',
            agentId: 'agent-qa',
            title: 'Step B',
            objective: 'B',
            expectedOutput: 'B',
            dependsOn: ['a'],
          },
        ],
      },
    });
    assert.equal(cycleTask.status, 'BLOCKED');
    assert.match(cycleTask.summary ?? '', /circular/i);

    const depthTask = await h.orchestrator.runTask({
      prompt: 'Excessive depth plan',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'multi-agent',
        planReason: 'Depth guard test',
        steps: [
          {
            id: 'd1',
            agentId: 'agent-dev',
            title: 'Deep step',
            objective: 'Too deep',
            expectedOutput: 'None',
            depth: 4,
          },
        ],
      },
    });
    assert.equal(depthTask.status, 'BLOCKED');
    assert.match(depthTask.summary ?? '', /maxDelegationDepth/i);

    const budgetTask = await h.orchestrator.runTask({
      prompt: 'Step budget overflow',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'multi-agent',
        planReason: 'Budget guard test',
        steps: [
          { id: '1', agentId: 'agent-dev', title: 'S1', objective: '1', expectedOutput: '1' },
          { id: '2', agentId: 'agent-dev', title: 'S2', objective: '2', expectedOutput: '2' },
          { id: '3', agentId: 'agent-dev', title: 'S3', objective: '3', expectedOutput: '3' },
          { id: '4', agentId: 'agent-dev', title: 'S4', objective: '4', expectedOutput: '4' },
        ],
      },
    });
    assert.equal(budgetTask.status, 'BLOCKED');
    assert.match(budgetTask.summary ?? '', /maxStepsPerTask/i);
  } finally {
    h.cleanup();
  }
});

test('6. Permission inheritance across delegation enforces strict ceiling (no privilege escalation)', async () => {
  assert.equal(
    computeInheritedAgentMaxLevel([{ maxPermissionLevel: 1 }, { maxPermissionLevel: 3 }], 3),
    1
  );
  assert.equal(
    computeInheritedAgentMaxLevel([{ maxPermissionLevel: 2 }, { maxPermissionLevel: 0 }], 3),
    0
  );

  const h = createTestHarness();
  try {
    // Lower coordinator's ceiling to Level 0 while leaving agent-pm at Level 1
    h.state.agents.find((a) => a.id === 'agent-main')!.maxPermissionLevel = 0;

    const task = await h.orchestrator.runTask({
      prompt: 'Attempt L1 task under L0 coordinator',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'multi-agent',
        planReason: 'Inheritance ceiling test',
        steps: [
          {
            id: 'pm-step',
            agentId: 'agent-pm',
            title: 'Create note under L0 coordinator',
            objective: 'Create note',
            expectedOutput: 'Blocked',
            toolRequests: [
              {
                tool: 'create_note',
                args: { title: 'Test Note', content: 'Should be blocked by inheritance' },
              },
            ],
          },
        ],
      },
    });

    assert.equal(task.status, 'BLOCKED');
    assert.equal(task.steps[0].effectiveMaxPermissionLevel, 0);
    assert.equal(task.steps[0].toolCalls[0].status, 'blocked');
  } finally {
    h.cleanup();
  }
});

test('7. Tool allowlist & argument validation reject disallowed tools and malformed args without executing handlers', async () => {
  const h = createTestHarness();
  try {
    // agent-qa does NOT have create_task in tools allowlist
    const disallowedTask = await h.orchestrator.runTask({
      prompt: 'Disallow unlisted tool',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'single-agent',
        planReason: 'Allowlist test',
        steps: [
          {
            id: 'qa-1',
            agentId: 'agent-qa',
            title: 'Attempt unlisted tool',
            objective: 'Try create_task',
            expectedOutput: 'Blocked',
            toolRequests: [{ tool: 'create_task', args: { title: 'Unauthorized task' } }],
          },
        ],
      },
    });
    assert.equal(disallowedTask.status, 'BLOCKED');
    assert.equal(disallowedTask.steps[0].toolCalls[0].status, 'blocked');

    // Invalid args for allowlisted retrieve_memory (missing query)
    const invalidArgsTask = await h.orchestrator.runTask({
      prompt: 'Bad tool args',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'single-agent',
        planReason: 'Invalid args test',
        steps: [
          {
            id: 'mem-bad',
            agentId: 'agent-main',
            title: 'Call retrieve_memory without query',
            objective: 'Fail validation',
            expectedOutput: 'Invalid args',
            toolRequests: [{ tool: 'retrieve_memory', args: {} }],
          },
        ],
      },
    });
    assert.equal(invalidArgsTask.status, 'BLOCKED');
    assert.equal(invalidArgsTask.steps[0].toolCalls[0].status, 'invalid-args');
  } finally {
    h.cleanup();
  }
});

test('8. Mid-run device revocation, agent disabling, and Emergency Stop halt execution immediately', async () => {
  // 8a: Mid-run device revocation
  const h1 = createTestHarness({
    modelExecutor: async ({ agent }) => {
      if (agent.id === 'agent-research') {
        // Revoke device during step 1
        h1.state.devices[0].status = 'revoked';
      }
      return { ok: true, text: `Step ${agent.id} done`, executedBy: 'mock:local' };
    },
  });

  try {
    const dev = {
      id: 'dev-test-1',
      name: 'Test Pixel',
      platform: 'android' as const,
      model: 'Pixel 8',
      ipAddress: '127.0.0.1',
      networkMode: 'local-wifi' as const,
      status: 'connected' as const,
      batteryPct: 90,
      lastSeen: new Date().toISOString(),
      pairedAt: new Date().toISOString(),
      fingerprint: 'fp-dev-1',
      permissions: {
        remoteCommands: true,
        approvals: true,
        notifications: true,
        fileTransfer: false,
        remoteMic: false,
        mediaControls: false,
        locationOnRequest: false,
      },
    };
    h1.state.devices.push(dev);
    const devicePrincipal: AuthorizationPrincipal = {
      role: 'device',
      id: dev.id,
      label: dev.name,
      deviceStatus: 'connected',
      devicePermissions: dev.permissions,
    };

    const revokedTask = await h1.orchestrator.runTask({
      prompt: 'Multi-step from device',
      source: 'android',
      principal: devicePrincipal,
      planOverride: {
        mode: 'multi-agent',
        planReason: 'Mid-run device revocation',
        steps: [
          { id: 'r1', agentId: 'agent-research', title: 'R1', objective: '1', expectedOutput: '1' },
          {
            id: 'r2',
            agentId: 'agent-qa',
            title: 'R2',
            objective: '2',
            expectedOutput: '2',
            dependsOn: ['r1'],
          },
        ],
      },
    });
    assert.equal(revokedTask.status, 'BLOCKED');
    assert.equal(revokedTask.steps[1].status, 'BLOCKED');
  } finally {
    h1.cleanup();
  }

  // 8b: Mid-run agent disabling
  const h2 = createTestHarness({
    modelExecutor: async ({ agent }) => {
      if (agent.id === 'agent-research') {
        h2.state.agents.find((a) => a.id === 'agent-qa')!.enabled = false;
      }
      return { ok: true, text: 'Step 1 done', executedBy: 'mock:local' };
    },
  });
  try {
    const disabledTask = await h2.orchestrator.runTask({
      prompt: 'Disable next agent mid-run',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'multi-agent',
        planReason: 'Mid-run disable test',
        steps: [
          { id: 'd1', agentId: 'agent-research', title: 'D1', objective: '1', expectedOutput: '1' },
          {
            id: 'd2',
            agentId: 'agent-qa',
            title: 'D2',
            objective: '2',
            expectedOutput: '2',
            dependsOn: ['d1'],
          },
        ],
      },
    });
    assert.equal(disabledTask.status, 'BLOCKED');
    assert.equal(disabledTask.steps[1].status, 'BLOCKED');
  } finally {
    h2.cleanup();
  }

  // 8c: Emergency stop engaged mid-execution
  const h3 = createTestHarness({
    modelExecutor: async () => {
      h3.executionControl.engage({ actor: 'owner', reason: 'Test E-stop' });
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true, text: 'Should not complete', executedBy: 'mock:local' };
    },
  });
  try {
    const estopTask = await h3.orchestrator.runTask({
      prompt: 'Engage E-stop during inference',
      principal: OWNER_PRINCIPAL,
    });
    assert.equal(estopTask.status, 'BLOCKED');
  } finally {
    h3.cleanup();
  }
});

test('9. Timeout, transient retry (max 1 retry), unsupported tools, and output validation work safely', async () => {
  // 9a: Transient failure retries once and succeeds
  let attemptCount = 0;
  const hRetry = createTestHarness({
    policy: { allowRetryOnce: true },
    modelExecutor: async () => {
      attemptCount += 1;
      if (attemptCount === 1) {
        return { ok: false, error: 'Transient Ollama socket reset' };
      }
      return { ok: true, text: 'Recovered on retry 2', executedBy: 'mock:local' };
    },
  });
  try {
    const retried = await hRetry.orchestrator.runTask({
      prompt: 'Hello retry',
      principal: OWNER_PRINCIPAL,
    });
    assert.equal(retried.status, 'COMPLETED');
    assert.equal(retried.steps[0].attempts, 2);
    assert.equal(retried.finalOutput, 'Recovered on retry 2');
  } finally {
    hRetry.cleanup();
  }

  // 9b: Timeout aborts step cleanly
  const hTimeout = createTestHarness({
    policy: { defaultStepTimeoutMs: 60, allowRetryOnce: false },
    modelExecutor: async ({ signal }) => {
      return await new Promise((resolve) => {
        const timer = setTimeout(
          () => resolve({ ok: true, text: 'Too late', executedBy: 'mock:local' }),
          400
        );
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve({ ok: false, error: 'aborted by timeout' });
          },
          { once: true }
        );
      });
    },
  });
  try {
    const timedOutTask = await hTimeout.orchestrator.runTask({
      prompt: 'Slow step timeout',
      principal: OWNER_PRINCIPAL,
    });
    assert.equal(timedOutTask.status, 'FAILED');
    assert.match(timedOutTask.summary ?? '', /timed out/i);
  } finally {
    hTimeout.cleanup();
  }

  // 9c: Unsupported tool (registered in TOOL_REGISTRY & allowed on agent, but no live handler) -> explicit unsupported
  const hUnsupported = createTestHarness();
  try {
    // system_optimize has no registered handler on toolRunner in harness, give agent-windows L2 + system_optimize
    const winAgent = hUnsupported.state.agents.find((a) => a.id === 'agent-windows')!;
    winAgent.tools = ['system_optimize'];
    // Notice system_optimize requires approval; also test a handler-less L1 tool via a custom handlerless tool check:
    const runner = hUnsupported.toolRunner;
    assert.equal(runner.hasHandler('update_config'), false);
    const mainAgent = hUnsupported.state.agents.find((a) => a.id === 'agent-main')!;
    mainAgent.tools = [...mainAgent.tools, 'update_config'];

    const unsupTask = await hUnsupported.orchestrator.runTask({
      prompt: 'Unsupported config mutation',
      principal: OWNER_PRINCIPAL,
      planOverride: {
        mode: 'single-agent',
        planReason: 'Unsupported tool check',
        steps: [
          {
            id: 'unsup-1',
            agentId: 'agent-main',
            title: 'Invoke handler-less update_config',
            objective: 'Call update_config',
            expectedOutput: 'Explicit unsupported notice',
            toolRequests: [{ tool: 'update_config', args: {} }],
          },
        ],
      },
    });
    assert.equal(unsupTask.status, 'COMPLETED');
    assert.equal(unsupTask.steps[0].toolCalls[0].status, 'unsupported');
  } finally {
    hUnsupported.cleanup();
  }

  // 9d: Output validation rejects empty or malformed output
  assert.equal(validateStepOutput('').valid, false);
  assert.equal(validateStepOutput('[error]').valid, false);
  const hEmpty = createTestHarness({
    policy: { allowRetryOnce: false },
    modelExecutor: async () => ({ ok: true, text: '   ', executedBy: 'mock:local' }),
  });
  try {
    const invalidOutTask = await hEmpty.orchestrator.runTask({
      prompt: 'Empty model output',
      principal: OWNER_PRINCIPAL,
    });
    assert.equal(invalidOutTask.status, 'FAILED');
  } finally {
    hEmpty.cleanup();
  }
});

test('10. SQLite persistence survives reopen and reconcileOnStartup marks interrupted tasks FAILED', async () => {
  const h = createTestHarness();
  const persistedDbPath = h.dbPath;
  let savedTaskId = '';
  try {
    const completed = await h.orchestrator.runTask({
      prompt: 'Research persistent graph state and QA verify',
      principal: OWNER_PRINCIPAL,
    });
    assert.equal(completed.status, 'COMPLETED');
    savedTaskId = completed.id;

    // Insert an artificial stale in-flight row simulating a crash mid-run
    h.memoryDb.db
      .prepare(
        `INSERT INTO orchestrator_tasks (
          id, correlation_id, prompt, source, mode, status,
          coordinator_agent_id, initiator_principal_id, plan_reason,
          delegation_depth, max_delegation_depth, max_steps, approval_ids_json, created_at
        ) VALUES ('orch-stale-crash', 'corr-stale', 'Interrupted run', 'desktop', 'direct', 'RUNNING',
          'agent-main', 'owner-1', 'crash test', 1, 3, 8, '[]', ?)`
      )
      .run(new Date().toISOString());
    h.memoryDb.db
      .prepare(
        `INSERT INTO orchestrator_steps (
          id, task_id, correlation_id, order_index, group_index,
          agent_id, agent_name, title, objective, expected_output,
          depends_on_json, requested_tools_json, status, depth, attempts, max_retries,
          effective_max_permission_level, tool_calls_json, untrusted_warnings_json
        ) VALUES ('step-stale', 'orch-stale-crash', 'corr-stale', 0, 0,
          'agent-main', 'J.A.R.V.I.S.', 'Interrupted step', 'obj', 'exp',
          '[]', '[]', 'RUNNING', 1, 1, 1, 2, '[]', '[]')`
      )
      .run();
  } finally {
    h.cleanup();
  }

  const reopenedDb = new MemoryDatabase({ dbPath: persistedDbPath });
  try {
    const persistence2 = new OrchestratorPersistence(reopenedDb);
    const reconciledCount = persistence2.reconcileOnStartup();
    assert.equal(reconciledCount, 1);

    const restoredCompleted = persistence2.getTask(savedTaskId);
    assert.ok(restoredCompleted);
    assert.equal(restoredCompleted.status, 'COMPLETED');
    assert.ok(restoredCompleted.steps.length >= 1);
    assert.ok(restoredCompleted.messages.length >= 2);

    const reconciledStale = persistence2.getTask('orch-stale-crash');
    assert.ok(reconciledStale);
    assert.equal(reconciledStale.status, 'FAILED');
    assert.equal(reconciledStale.steps[0].status, 'FAILED');
  } finally {
    reopenedDb.close();
  }
});

test('11. Live HTTP server integration enforces auth, immutable maxPermissionLevel, disabled agent guard, and orchestrator API', async () => {
  const srvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-phase4-srv-'));
  const port = 4390 + Math.floor(Math.random() * 400);
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      JARVIS_DATA_DIR: srvDir,
      OPEN_JARVIS_DATA_DIR: srvDir,
      JARVIS_HOST: '127.0.0.1',
      NODE_ENV: 'production',
      DISABLE_HMR: 'true',
      GEMINI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const cleanupChild = async () => {
    if (!child.killed) {
      child.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
    }
    fs.rmSync(srvDir, { recursive: true, force: true });
  };

  try {
    // Wait for /api/health
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`${baseUrl}/api/health`);
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {
        // Retry until port binds
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, 'Server failed to reach /api/health');

    // Unauthenticated call must fail closed (401)
    const unauth = await fetch(`${baseUrl}/api/orchestrator/policy`);
    assert.equal(unauth.status, 401);

    // Perform localhost owner setup
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: 'Phase4StrongPassword!2026' }),
    });
    assert.equal(setupRes.status, 201);
    const cookieHeader = setupRes.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.ok(cookieHeader.includes('jarvis_session='));

    const policyRes = await fetch(`${baseUrl}/api/orchestrator/policy`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(policyRes.status, 200);
    const policyJson = (await policyRes.json()) as { policy: { maxDelegationDepth: number } };
    assert.equal(policyJson.policy.maxDelegationDepth, 3);

    // Confirm PUT /api/agents/:id still rejects maxPermissionLevel escalation
    const escalateRes = await fetch(`${baseUrl}/api/agents/agent-pm`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader, Origin: baseUrl },
      body: JSON.stringify({ maxPermissionLevel: 3 }),
    });
    assert.equal(escalateRes.status, 400);

    // Disable an agent via PUT and confirm single-agent & orchestrator refuse it with 403
    const disableRes = await fetch(`${baseUrl}/api/agents/agent-qa`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader, Origin: baseUrl },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRes.status, 200);

    const runDisabledRes = await fetch(`${baseUrl}/api/agents/agent-qa/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader, Origin: baseUrl },
      body: JSON.stringify({ prompt: 'Run test' }),
    });
    assert.equal(runDisabledRes.status, 403);

    const orchDisabledRes = await fetch(`${baseUrl}/api/orchestrator/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader, Origin: baseUrl },
      body: JSON.stringify({ prompt: 'Run test', preferredAgentId: 'agent-qa' }),
    });
    assert.equal(orchDisabledRes.status, 403);

    // Dispatch orchestrator run (since no local Ollama is running in CI, backend persists clean BLOCKED/FAILED state cleanly)
    const orchRunRes = await fetch(`${baseUrl}/api/orchestrator/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader, Origin: baseUrl },
      body: JSON.stringify({ prompt: 'Hello Jarvis' }),
    });
    const orchRunJson = (await orchRunRes.json()) as { task?: OrchestratorTask };
    assert.ok(orchRunJson.task);
    assert.equal(orchRunJson.task.mode, 'direct');

    const listRes = await fetch(`${baseUrl}/api/orchestrator/tasks`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { tasks: OrchestratorTask[] };
    assert.ok(listJson.tasks.some((t) => t.id === orchRunJson.task!.id));
  } finally {
    await cleanupChild();
  }
});
