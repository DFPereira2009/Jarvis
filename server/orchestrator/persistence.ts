import crypto from 'node:crypto';
import type {
  AgentMessage,
  OrchestratorStep,
  OrchestratorTask,
  OrchestratorTaskStatus,
  PermissionLevel,
  PlannedToolSpec,
  OrchestratorTaskComplexity,
  PlannerMode,
  ToolExecutionLedgerEntry,
  ToolExecutionRecord,
  ToolExecutionResult,
  ToolExecutionResultStatus,
} from '../../src/shared/types';
import type { MemoryDatabase } from '../memory/db';
import { getToolDeclaration } from '../security/permissions';

const IN_FLIGHT_STATUSES = new Set<OrchestratorTaskStatus>([
  'CREATED',
  'PLANNING',
  'DELEGATED',
  'RUNNING',
]);

function isNonIdempotentCanonicalTool(toolName: string): boolean {
  const decl = getToolDeclaration(toolName);
  return decl ? !decl.idempotent : true;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class OrchestratorPersistence {
  private readonly memoryDb: MemoryDatabase;

  constructor(memoryDb: MemoryDatabase) {
    this.memoryDb = memoryDb;
  }

  private get db() {
    return this.memoryDb.db;
  }

  public saveTask(task: OrchestratorTask): void {
    this.memoryDb.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO orchestrator_tasks (
            id, correlation_id, prompt, source, mode, planner_mode, complexity,
            project_key, plan_validated, validation_warnings_json,
            status, coordinator_agent_id, initiator_principal_id, plan_reason,
            summary, final_output, validation_passed, validation_notes,
            delegation_depth, max_delegation_depth, max_steps,
            approval_ids_json, resumed_from_step_id, resumed_at, recovery_status,
            created_at, started_at, finished_at, duration_ms, cancelled_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            mode = excluded.mode,
            planner_mode = excluded.planner_mode,
            complexity = excluded.complexity,
            project_key = excluded.project_key,
            plan_validated = excluded.plan_validated,
            validation_warnings_json = excluded.validation_warnings_json,
            status = excluded.status,
            plan_reason = excluded.plan_reason,
            summary = excluded.summary,
            final_output = excluded.final_output,
            validation_passed = excluded.validation_passed,
            validation_notes = excluded.validation_notes,
            delegation_depth = excluded.delegation_depth,
            approval_ids_json = excluded.approval_ids_json,
            resumed_from_step_id = excluded.resumed_from_step_id,
            resumed_at = excluded.resumed_at,
            recovery_status = excluded.recovery_status,
            started_at = excluded.started_at,
            finished_at = excluded.finished_at,
            duration_ms = excluded.duration_ms,
            cancelled_by = excluded.cancelled_by`
        )
        .run(
          task.id,
          task.correlationId,
          task.prompt,
          task.source,
          task.mode,
          task.plannerMode ?? null,
          task.complexity ?? null,
          task.projectKey ?? null,
          task.planValidated === undefined ? null : task.planValidated ? 1 : 0,
          JSON.stringify(task.validationWarnings ?? []),
          task.status,
          task.coordinatorAgentId,
          task.initiatorPrincipalId,
          task.planReason,
          task.summary ?? null,
          task.finalOutput ?? null,
          task.validationPassed === undefined ? null : task.validationPassed ? 1 : 0,
          task.validationNotes ?? null,
          task.delegationDepth,
          task.maxDelegationDepth,
          task.maxSteps,
          JSON.stringify(task.approvalIds),
          task.resumedFromStepId ?? null,
          task.resumedAt ?? null,
          task.recoveryStatus ?? 'none',
          task.createdAt,
          task.startedAt ?? null,
          task.finishedAt ?? null,
          task.durationMs ?? null,
          task.cancelledBy ?? null
        );

      const upsertStep = this.db.prepare(
        `INSERT INTO orchestrator_steps (
          id, task_id, correlation_id, order_index, group_index,
          agent_id, agent_name, title, objective, expected_output,
          depends_on_json, requested_tools_json, tool_requests_json,
          completed_tool_count, paused_tool_index,
          status, depth, attempts, max_retries,
          assigned_model_id, executed_model, effective_max_permission_level,
          tool_calls_json, output, error, blocked_reason,
          approval_id, approval_digest, approval_action, approval_target,
          untrusted_warnings_json, started_at, finished_at, duration_ms,
          resumed_at, checkpoint_at, uncertain_outcome, uncertainty_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          group_index = excluded.group_index,
          tool_requests_json = excluded.tool_requests_json,
          completed_tool_count = excluded.completed_tool_count,
          paused_tool_index = excluded.paused_tool_index,
          status = excluded.status,
          attempts = excluded.attempts,
          assigned_model_id = excluded.assigned_model_id,
          executed_model = excluded.executed_model,
          effective_max_permission_level = excluded.effective_max_permission_level,
          tool_calls_json = excluded.tool_calls_json,
          output = excluded.output,
          error = excluded.error,
          blocked_reason = excluded.blocked_reason,
          approval_id = excluded.approval_id,
          approval_digest = excluded.approval_digest,
          approval_action = excluded.approval_action,
          approval_target = excluded.approval_target,
          untrusted_warnings_json = excluded.untrusted_warnings_json,
          started_at = excluded.started_at,
          finished_at = excluded.finished_at,
          duration_ms = excluded.duration_ms,
          resumed_at = excluded.resumed_at,
          checkpoint_at = excluded.checkpoint_at,
          uncertain_outcome = excluded.uncertain_outcome,
          uncertainty_reason = excluded.uncertainty_reason`
      );

      for (const step of task.steps) {
        upsertStep.run(
          step.id,
          step.taskId,
          step.correlationId,
          step.orderIndex,
          step.groupIndex,
          step.agentId,
          step.agentName,
          step.title,
          step.objective,
          step.expectedOutput,
          JSON.stringify(step.dependsOn),
          JSON.stringify(step.requestedTools),
          JSON.stringify(step.toolRequests ?? []),
          step.completedToolCount ?? 0,
          step.pausedToolIndex ?? null,
          step.status,
          step.depth,
          step.attempts,
          step.maxRetries,
          step.assignedModelId ?? null,
          step.executedModel ?? null,
          step.effectiveMaxPermissionLevel,
          JSON.stringify(step.toolCalls),
          step.output ?? null,
          step.error ?? null,
          step.blockedReason ?? null,
          step.approvalId ?? null,
          step.approvalDigest ?? null,
          step.approvalAction ?? null,
          step.approvalTarget ?? null,
          JSON.stringify(step.untrustedWarnings),
          step.startedAt ?? null,
          step.finishedAt ?? null,
          step.durationMs ?? null,
          step.resumedAt ?? null,
          step.checkpointAt ?? null,
          step.uncertainOutcome ? 1 : 0,
          step.uncertaintyReason ?? null
        );
      }

      const insertMsg = this.db.prepare(
        `INSERT OR IGNORE INTO orchestrator_messages (
          id, task_id, correlation_id, step_id, sender_agent_id, recipient_agent_id,
          message_type, context, expected_output, constraints_json, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const msg of task.messages) {
        insertMsg.run(
          msg.id,
          msg.taskId,
          msg.correlationId,
          msg.stepId,
          msg.senderAgentId,
          msg.recipientAgentId,
          msg.messageType,
          msg.context,
          msg.expectedOutput,
          JSON.stringify(msg.constraints),
          msg.timestamp
        );
      }
    });
  }

  private hydrateSteps(taskId: string): OrchestratorStep[] {
    const rows = this.db
      .prepare('SELECT * FROM orchestrator_steps WHERE task_id = ? ORDER BY order_index ASC')
      .all(taskId) as Array<Record<string, unknown>>;

    return rows.map((r) => {
      const requestedTools = parseJson<string[]>(r.requested_tools_json, []);
      const parsedToolRequests = parseJson<PlannedToolSpec[]>(r.tool_requests_json, []);
      const toolRequests =
        parsedToolRequests.length > 0
          ? parsedToolRequests
          : requestedTools.map((tool) => ({ tool }));

      return {
        id: String(r.id),
        taskId: String(r.task_id),
        correlationId: String(r.correlation_id),
        orderIndex: Number(r.order_index ?? 0),
        groupIndex: Number(r.group_index ?? 0),
        agentId: String(r.agent_id),
        agentName: String(r.agent_name),
        title: String(r.title),
        objective: String(r.objective),
        expectedOutput: String(r.expected_output),
        dependsOn: parseJson<string[]>(r.depends_on_json, []),
        requestedTools,
        toolRequests,
        completedToolCount: Number(r.completed_tool_count ?? 0),
        pausedToolIndex:
          r.paused_tool_index !== null && r.paused_tool_index !== undefined
            ? Number(r.paused_tool_index)
            : undefined,
        status: String(r.status) as OrchestratorTaskStatus,
        depth: Number(r.depth ?? 1),
        attempts: Number(r.attempts ?? 0),
        maxRetries: Number(r.max_retries ?? 1),
        assignedModelId: r.assigned_model_id ? String(r.assigned_model_id) : undefined,
        executedModel: r.executed_model ? String(r.executed_model) : undefined,
        effectiveMaxPermissionLevel: Math.min(
          3,
          Math.max(0, Number(r.effective_max_permission_level ?? 0))
        ) as PermissionLevel,
        toolCalls: parseJson<ToolExecutionRecord[]>(r.tool_calls_json, []),
        output: r.output !== null && r.output !== undefined ? String(r.output) : undefined,
        error: r.error !== null && r.error !== undefined ? String(r.error) : undefined,
        blockedReason:
          r.blocked_reason !== null && r.blocked_reason !== undefined
            ? String(r.blocked_reason)
            : undefined,
        approvalId:
          r.approval_id !== null && r.approval_id !== undefined ? String(r.approval_id) : undefined,
        approvalDigest:
          r.approval_digest !== null && r.approval_digest !== undefined
            ? String(r.approval_digest)
            : undefined,
        approvalAction:
          r.approval_action !== null && r.approval_action !== undefined
            ? String(r.approval_action)
            : undefined,
        approvalTarget:
          r.approval_target !== null && r.approval_target !== undefined
            ? String(r.approval_target)
            : undefined,
        untrustedWarnings: parseJson<string[]>(r.untrusted_warnings_json, []),
        startedAt: r.started_at ? String(r.started_at) : undefined,
        finishedAt: r.finished_at ? String(r.finished_at) : undefined,
        durationMs:
          r.duration_ms !== null && r.duration_ms !== undefined ? Number(r.duration_ms) : undefined,
        resumedAt: r.resumed_at ? String(r.resumed_at) : undefined,
        checkpointAt: r.checkpoint_at ? String(r.checkpoint_at) : undefined,
        uncertainOutcome: Number(r.uncertain_outcome ?? 0) === 1,
        uncertaintyReason:
          r.uncertainty_reason !== null && r.uncertainty_reason !== undefined
            ? String(r.uncertainty_reason)
            : undefined,
      };
    });
  }

  private hydrateMessages(taskId: string): AgentMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM orchestrator_messages WHERE task_id = ? ORDER BY timestamp ASC')
      .all(taskId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      taskId: String(r.task_id),
      correlationId: String(r.correlation_id),
      stepId: String(r.step_id),
      senderAgentId: String(r.sender_agent_id),
      recipientAgentId: String(r.recipient_agent_id),
      messageType: String(r.message_type) as AgentMessage['messageType'],
      context: String(r.context),
      expectedOutput: String(r.expected_output),
      constraints: parseJson<string[]>(r.constraints_json, []),
      timestamp: String(r.timestamp),
    }));
  }

  private rowToTask(r: Record<string, unknown>): OrchestratorTask {
    const id = String(r.id);
    return {
      id,
      correlationId: String(r.correlation_id),
      prompt: String(r.prompt),
      source: String(r.source) as OrchestratorTask['source'],
      mode: String(r.mode) as OrchestratorTask['mode'],
      plannerMode: r.planner_mode ? (String(r.planner_mode) as PlannerMode) : undefined,
      complexity: r.complexity ? (String(r.complexity) as OrchestratorTaskComplexity) : undefined,
      projectKey: r.project_key ? String(r.project_key) : undefined,
      planValidated:
        r.plan_validated === null || r.plan_validated === undefined
          ? undefined
          : Number(r.plan_validated) === 1,
      validationWarnings: parseJson<string[]>(r.validation_warnings_json, []),
      status: String(r.status) as OrchestratorTaskStatus,
      coordinatorAgentId: String(r.coordinator_agent_id),
      initiatorPrincipalId: String(r.initiator_principal_id),
      planReason: String(r.plan_reason ?? ''),
      summary: r.summary !== null && r.summary !== undefined ? String(r.summary) : undefined,
      finalOutput:
        r.final_output !== null && r.final_output !== undefined
          ? String(r.final_output)
          : undefined,
      validationPassed:
        r.validation_passed === null || r.validation_passed === undefined
          ? undefined
          : Number(r.validation_passed) === 1,
      validationNotes:
        r.validation_notes !== null && r.validation_notes !== undefined
          ? String(r.validation_notes)
          : undefined,
      delegationDepth: Number(r.delegation_depth ?? 0),
      maxDelegationDepth: Number(r.max_delegation_depth ?? 3),
      maxSteps: Number(r.max_steps ?? 8),
      steps: this.hydrateSteps(id),
      messages: this.hydrateMessages(id),
      approvalIds: parseJson<string[]>(r.approval_ids_json, []),
      resumedFromStepId: r.resumed_from_step_id ? String(r.resumed_from_step_id) : undefined,
      resumedAt: r.resumed_at ? String(r.resumed_at) : undefined,
      recoveryStatus: r.recovery_status
        ? (String(r.recovery_status) as OrchestratorTask['recoveryStatus'])
        : 'none',
      createdAt: String(r.created_at),
      startedAt: r.started_at ? String(r.started_at) : undefined,
      finishedAt: r.finished_at ? String(r.finished_at) : undefined,
      durationMs:
        r.duration_ms !== null && r.duration_ms !== undefined ? Number(r.duration_ms) : undefined,
      cancelledBy: r.cancelled_by ? String(r.cancelled_by) : undefined,
    };
  }

  public getTask(taskId: string): OrchestratorTask | null {
    const row = this.db
      .prepare('SELECT * FROM orchestrator_tasks WHERE id = ?')
      .get(taskId) as Record<string, unknown> | undefined;
    return row ? this.rowToTask(row) : null;
  }

  public findTaskByApprovalId(approvalId: string): OrchestratorTask | null {
    const stepRow = this.db
      .prepare('SELECT task_id FROM orchestrator_steps WHERE approval_id = ? LIMIT 1')
      .get(approvalId) as { task_id?: string } | undefined;
    if (stepRow?.task_id) {
      return this.getTask(String(stepRow.task_id));
    }

    const waitingRows = this.db
      .prepare(
        `SELECT id, approval_ids_json FROM orchestrator_tasks
         WHERE status = 'WAITING_APPROVAL'
         ORDER BY created_at DESC LIMIT 50`
      )
      .all() as Array<{ id: string; approval_ids_json: string }>;

    for (const row of waitingRows) {
      const ids = parseJson<string[]>(row.approval_ids_json, []);
      if (ids.includes(approvalId)) {
        return this.getTask(row.id);
      }
    }
    return null;
  }

  public listTasks(limit = 25): OrchestratorTask[] {
    const safeLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = this.db
      .prepare('SELECT * FROM orchestrator_tasks ORDER BY created_at DESC LIMIT ?')
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToTask(r));
  }

  public listWaitingApprovalTasks(): OrchestratorTask[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM orchestrator_tasks WHERE status = 'WAITING_APPROVAL' ORDER BY created_at DESC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToTask(r));
  }

  /**
   * Fails closed on any orchestrator task or step left in-flight across a server restart.
   * Marks in-flight steps containing non-idempotent tools with uncertainOutcome so they are
   * never blindly replayed on recovery.
   */
  public reconcileOnStartup(): number {
    const nowIso = new Date().toISOString();
    let changed = 0;
    this.memoryDb.transaction(() => {
      const staleTasks = this.db
        .prepare(
          `SELECT id, status FROM orchestrator_tasks
           WHERE status IN ('CREATED', 'PLANNING', 'DELEGATED', 'RUNNING')`
        )
        .all() as Array<{ id: string; status: string }>;

      const updateTask = this.db.prepare(
        `UPDATE orchestrator_tasks
         SET status = 'FAILED',
             recovery_status = 'requires-review',
             summary = COALESCE(summary, 'Interrupted by server restart before completion.'),
             finished_at = COALESCE(finished_at, ?)
         WHERE id = ?`
      );
      const getInFlightSteps = this.db.prepare(
        `SELECT id, agent_id, requested_tools_json, completed_tool_count, status, attempts
         FROM orchestrator_steps
         WHERE task_id = ? AND status IN ('CREATED', 'PLANNING', 'DELEGATED', 'RUNNING')`
      );
      const updateStep = this.db.prepare(
        `UPDATE orchestrator_steps
         SET status = 'FAILED',
             error = COALESCE(error, 'Interrupted by server restart before completion.'),
             uncertain_outcome = ?,
             uncertainty_reason = COALESCE(uncertainty_reason, ?),
             finished_at = COALESCE(finished_at, ?)
         WHERE id = ?`
      );
      const insertLedgerUncertain = this.db.prepare(
        `INSERT OR IGNORE INTO tool_executions (
          execution_id, idempotency_key, task_id, step_id, tool_id, agent_id,
          status, idempotent, uncertain_outcome, approval_id,
          started_at, completed_at, duration_ms, result_json
        ) VALUES (?, ?, ?, ?, ?, ?, 'uncertain', 0, 1, NULL, ?, ?, 0, ?)`
      );

      for (const row of staleTasks) {
        if (IN_FLIGHT_STATUSES.has(row.status as OrchestratorTaskStatus)) {
          updateTask.run(nowIso, row.id);
          const steps = getInFlightSteps.all(row.id) as Array<{
            id: string;
            agent_id: string;
            status: string;
            requested_tools_json: string;
            completed_tool_count: number;
            attempts: number;
          }>;
          for (const st of steps) {
            const tools = parseJson<string[]>(st.requested_tools_json, []);
            const hasNonIdempotent = tools.some((t) => isNonIdempotentCanonicalTool(t));
            const uncertain = st.status === 'RUNNING' && (hasNonIdempotent || Number(st.attempts) > 0);
            const reason =
              'Process restarted while active; side effects are uncertain and will not be auto-replayed.';
            updateStep.run(uncertain ? 1 : 0, uncertain ? reason : null, nowIso, st.id);
            if (uncertain) {
              const activeIdx = Math.max(0, Number(st.completed_tool_count ?? 0));
              const activeTool =
                tools[activeIdx] ??
                tools.find((t) => isNonIdempotentCanonicalTool(t)) ??
                'unknown_tool';
              const idempotencyKey = `${row.id}:${st.id}:${activeIdx}:${activeTool}`;
              const existing = this.db
                .prepare('SELECT 1 FROM tool_executions WHERE idempotency_key = ? LIMIT 1')
                .get(idempotencyKey);
              if (!existing) {
                const execId = `exec-${crypto.randomUUID().slice(0, 10)}`;
                const resultObj: ToolExecutionResult = {
                  executionId: execId,
                  toolId: activeTool,
                  status: 'uncertain',
                  startedAt: nowIso,
                  completedAt: nowIso,
                  durationMs: 0,
                  outputText: reason,
                  errorCode: 'PROCESS_RESTART_UNCERTAIN',
                  errorDescription: reason,
                  uncertain: {
                    uncertain: true,
                    reason,
                    idempotencyKey,
                    recoverable: false,
                  },
                };
                insertLedgerUncertain.run(
                  execId,
                  idempotencyKey,
                  row.id,
                  st.id,
                  activeTool,
                  st.agent_id,
                  nowIso,
                  nowIso,
                  JSON.stringify(resultObj)
                );
              }
            }
          }
          changed += 1;
        }
      }
    });
    return changed;
  }

  private rowToLedgerEntry(r: Record<string, unknown>): ToolExecutionLedgerEntry {
    const parsedResult = parseJson<ToolExecutionResult>(r.result_json, {
      executionId: String(r.execution_id),
      toolId: String(r.tool_id),
      status: String(r.status) as ToolExecutionResultStatus,
      startedAt: String(r.started_at),
      completedAt: String(r.completed_at),
      durationMs: Number(r.duration_ms ?? 0),
      outputText: '',
    });
    return {
      executionId: String(r.execution_id),
      idempotencyKey: String(r.idempotency_key),
      taskId: r.task_id ? String(r.task_id) : undefined,
      stepId: r.step_id ? String(r.step_id) : undefined,
      toolId: String(r.tool_id),
      agentId: r.agent_id ? String(r.agent_id) : undefined,
      status: String(r.status) as ToolExecutionResultStatus,
      idempotent: Number(r.idempotent ?? 1) === 1,
      uncertainOutcome: Number(r.uncertain_outcome ?? 0) === 1,
      resolution: r.resolution
        ? (String(r.resolution) as ToolExecutionLedgerEntry['resolution'])
        : undefined,
      resolvedBy: r.resolved_by ? String(r.resolved_by) : undefined,
      resolvedAt: r.resolved_at ? String(r.resolved_at) : undefined,
      resolutionNote: r.resolution_note ? String(r.resolution_note) : undefined,
      approvalId: r.approval_id ? String(r.approval_id) : undefined,
      startedAt: String(r.started_at),
      completedAt: String(r.completed_at),
      durationMs: Number(r.duration_ms ?? 0),
      result: parsedResult,
    };
  }

  public recordToolExecution(entry: {
    idempotencyKey: string;
    taskId?: string;
    stepId?: string;
    agentId?: string;
    idempotent: boolean;
    approvalId?: string;
    result: ToolExecutionResult;
  }): void {
    const isUncertain =
      entry.result.status === 'uncertain' || Boolean(entry.result.uncertain?.uncertain);
    this.db
      .prepare(
        `INSERT INTO tool_executions (
          execution_id, idempotency_key, task_id, step_id, tool_id, agent_id,
          status, idempotent, uncertain_outcome, approval_id,
          started_at, completed_at, duration_ms, result_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(execution_id) DO UPDATE SET
          status = excluded.status,
          uncertain_outcome = excluded.uncertain_outcome,
          approval_id = COALESCE(excluded.approval_id, approval_id),
          completed_at = excluded.completed_at,
          duration_ms = excluded.duration_ms,
          result_json = excluded.result_json`
      )
      .run(
        entry.result.executionId,
        entry.idempotencyKey,
        entry.taskId ?? null,
        entry.stepId ?? null,
        entry.result.toolId,
        entry.agentId ?? null,
        entry.result.status,
        entry.idempotent ? 1 : 0,
        isUncertain ? 1 : 0,
        entry.approvalId ?? entry.result.approvalId ?? null,
        entry.result.startedAt,
        entry.result.completedAt,
        Math.max(0, Math.round(entry.result.durationMs)),
        JSON.stringify(entry.result)
      );
  }

  public findToolExecutionByIdempotencyKey(idempotencyKey: string): ToolExecutionLedgerEntry | null {
    const row = this.db
      .prepare(
        `SELECT * FROM tool_executions
         WHERE idempotency_key = ?
         ORDER BY completed_at DESC
         LIMIT 1`
      )
      .get(idempotencyKey) as Record<string, unknown> | undefined;
    return row ? this.rowToLedgerEntry(row) : null;
  }

  public findToolExecutionById(executionId: string): ToolExecutionLedgerEntry | null {
    const row = this.db
      .prepare('SELECT * FROM tool_executions WHERE execution_id = ? LIMIT 1')
      .get(executionId) as Record<string, unknown> | undefined;
    return row ? this.rowToLedgerEntry(row) : null;
  }

  public listToolExecutions(limit = 40): ToolExecutionLedgerEntry[] {
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = this.db
      .prepare('SELECT * FROM tool_executions ORDER BY completed_at DESC LIMIT ?')
      .all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToLedgerEntry(r));
  }

  public listUncertainToolExecutions(
    includeResolved = false,
    limit = 50
  ): ToolExecutionLedgerEntry[] {
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
    const sql = includeResolved
      ? `SELECT * FROM tool_executions WHERE uncertain_outcome = 1 ORDER BY completed_at DESC LIMIT ?`
      : `SELECT * FROM tool_executions WHERE uncertain_outcome = 1 AND resolved_at IS NULL ORDER BY completed_at DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(safeLimit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToLedgerEntry(r));
  }

  public resolveUncertainToolExecution(params: {
    executionId?: string;
    idempotencyKey?: string;
    taskId?: string;
    stepId?: string;
    resolution: 'confirmed-applied' | 'confirmed-not-applied' | 'dismissed';
    resolvedBy: string;
    note?: string;
  }): number {
    const nowIso = new Date().toISOString();
    let updated = 0;
    this.memoryDb.transaction(() => {
      let rows: Array<Record<string, unknown>> = [];
      if (params.executionId) {
        rows = this.db
          .prepare('SELECT * FROM tool_executions WHERE execution_id = ?')
          .all(params.executionId) as Array<Record<string, unknown>>;
      } else if (params.idempotencyKey) {
        rows = this.db
          .prepare('SELECT * FROM tool_executions WHERE idempotency_key = ?')
          .all(params.idempotencyKey) as Array<Record<string, unknown>>;
      } else if (params.taskId && params.stepId) {
        rows = this.db
          .prepare(
            'SELECT * FROM tool_executions WHERE task_id = ? AND step_id = ? AND uncertain_outcome = 1'
          )
          .all(params.taskId, params.stepId) as Array<Record<string, unknown>>;
      }

      const stmt = this.db.prepare(
        `UPDATE tool_executions
         SET resolution = ?,
             resolved_by = ?,
             resolved_at = ?,
             resolution_note = ?,
             result_json = ?
         WHERE execution_id = ?`
      );

      for (const r of rows) {
        const parsed = parseJson<ToolExecutionResult>(r.result_json, {
          executionId: String(r.execution_id),
          toolId: String(r.tool_id),
          status: 'uncertain',
          startedAt: String(r.started_at),
          completedAt: String(r.completed_at),
          durationMs: Number(r.duration_ms ?? 0),
          outputText: '',
        });
        const nextResult: ToolExecutionResult = {
          ...parsed,
          uncertain: {
            uncertain: true,
            reason: parsed.uncertain?.reason || parsed.errorDescription || 'Uncertain execution',
            idempotencyKey: String(r.idempotency_key),
            recoverable: params.resolution === 'confirmed-not-applied',
            resolution: params.resolution,
            resolvedAt: nowIso,
            resolvedBy: params.resolvedBy,
            resolutionNote: params.note,
          },
        };
        stmt.run(
          params.resolution,
          params.resolvedBy,
          nowIso,
          params.note ?? null,
          JSON.stringify(nextResult),
          String(r.execution_id)
        );
        updated += 1;
      }
    });
    return updated;
  }
}
