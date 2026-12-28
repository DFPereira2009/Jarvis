import crypto from 'node:crypto';
import type {
  ApprovalExecutionStatus,
  ApprovalRequest,
  PermissionLevel,
  RiskLevel,
  ToolExecutionResult,
  ToolExecutionResultStatus,
} from '../../src/shared/types';
import type { LocalStore } from '../store';
import type { ExecutionControlManager } from './execution-control';
import {
  evaluatePermission,
  getToolDeclaration,
  isValidPermissionLevel,
  isValidRiskLevel,
  permissionLevelToRiskLevel,
  resolveLivePrincipal,
  type AuthorizationPrincipal,
} from './permissions';

export const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000; // 15 minutes

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function computeApprovalDigest(approval: {
  id: string;
  action: string;
  target: string;
  level: PermissionLevel;
  riskLevel?: RiskLevel;
  source: string;
  agentId?: string;
  agentName?: string;
  createdAt?: string;
  expiresAt?: string;
  payload?: Record<string, unknown>;
}): string {
  const canonical = canonicalJson({
    id: approval.id,
    action: approval.action,
    target: approval.target,
    level: approval.level,
    riskLevel: approval.riskLevel ?? permissionLevelToRiskLevel(approval.level),
    source: approval.source,
    agentId: approval.agentId ?? '',
    agentName: approval.agentName ?? '',
    createdAt: approval.createdAt ?? '',
    expiresAt: approval.expiresAt ?? '',
    payload: approval.payload ?? {},
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    if (ba.length === 0 || ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export interface ApprovalExecutionContext {
  approval: ApprovalRequest;
  principal: AuthorizationPrincipal;
  signal: AbortSignal;
}

export interface ApprovalExecutionOutcome {
  ok: boolean;
  status: ApprovalExecutionStatus;
  result?: string;
  error?: string;
  uncertain?: boolean;
  toolResult?: ToolExecutionResult;
}

export type ApprovalExecutor = (
  ctx: ApprovalExecutionContext
) => Promise<ApprovalExecutionOutcome>;

export interface CreateApprovalInput {
  id?: string;
  title: string;
  action: string;
  level?: PermissionLevel;
  riskLevel?: RiskLevel;
  source: string;
  agentId?: string;
  agentName: string;
  preview: string;
  impact?: string;
  target: string;
  payload?: Record<string, unknown>;
  ttlMs?: number;
  ephemeral?: boolean;
}

export interface ApprovalDecisionResult {
  ok: boolean;
  httpStatus: number;
  code:
    | 'APPROVED_AND_EXECUTED'
    | 'APPROVED_UNSUPPORTED'
    | 'APPROVED_EXECUTION_FAILED'
    | 'APPROVED_CANCELLED'
    | 'REJECTED'
    | 'CANCELLED'
    | 'NOT_FOUND'
    | 'ALREADY_DECIDED'
    | 'EXPIRED'
    | 'TAMPERED'
    | 'DUPLICATE_IN_FLIGHT'
    | 'FORBIDDEN'
    | 'EMERGENCY_STOP_ACTIVE'
    | 'UNCERTAIN_STATE';
  approval?: ApprovalRequest;
  error?: string;
  execution?: ApprovalExecutionOutcome;
}

/**
 * Cryptographically bound, single-use approval execution engine.
 *
 * Lifecycle:
 *   1. createApproval() binds SHA-256 digest over exact action, target, risk, and payload + expiresAt.
 *   2. decide() verifies RBAC, pending state, expiry, digest integrity, emergency-stop lock,
 *      and centralized permissions immediately before invoking the registered real executor.
 *   3. No fake success: actions without a registered real executor return explicit `unsupported`.
 *   4. reconcileOnStartup() fails closed on approvals left mid-flight across restarts.
 */
export class ApprovalExecutionEngine {
  private readonly store: LocalStore;
  private readonly control: ExecutionControlManager;
  private readonly isExternalAuthorized: () => boolean;
  private readonly executors = new Map<string, ApprovalExecutor>();
  private readonly inFlightIds = new Set<string>();
  private readonly now: () => number;

  constructor(options: {
    store: LocalStore;
    control: ExecutionControlManager;
    isExternalAuthorized: () => boolean;
    now?: () => number;
  }) {
    this.store = options.store;
    this.control = options.control;
    this.isExternalAuthorized = options.isExternalAuthorized;
    this.now = options.now ?? (() => Date.now());
  }

  public registerExecutor(action: string, executor: ApprovalExecutor): void {
    this.executors.set(action, executor);
  }

  public hasExecutor(action: string): boolean {
    return this.executors.has(action);
  }

  /**
   * Fails closed on any approval that was left `running` across a server restart
   * or any pending approval missing a valid digest/expiration or corrupted payload.
   */
  public reconcileOnStartup(): number {
    let changed = 0;
    const nowIso = new Date(this.now()).toISOString();
    this.store.update((draft) => {
      for (const apr of draft.approvals) {
        if (apr.executionStatus === 'running') {
          apr.status = 'revoked';
          apr.executionStatus = 'revoked';
          apr.executionError = 'Server restarted while operation was in flight; manual review required.';
          changed += 1;
        } else if (apr.status === 'pending') {
          const expiresMs = apr.expiresAt ? Date.parse(apr.expiresAt) : Number.NaN;
          if (!Number.isFinite(expiresMs) || expiresMs <= this.now()) {
            apr.status = 'expired';
            apr.executionStatus = 'expired';
            apr.executionError = 'Approval expired or lacked a valid expiration timestamp.';
            apr.decidedAt = nowIso;
            changed += 1;
          } else if (
            !apr.digest ||
            !safeEqualHex(apr.digest, computeApprovalDigest(apr))
          ) {
            apr.status = 'revoked';
            apr.executionStatus = 'revoked';
            apr.executionError = 'Pending approval failed cryptographic digest check on startup.';
            apr.decidedAt = nowIso;
            changed += 1;
          }
        }
      }
    });
    return changed;
  }

  public createApproval(input: CreateApprovalInput): ApprovalRequest {
    const decl = getToolDeclaration(input.action) ?? undefined;
    const id = input.id ?? `apr-${crypto.randomUUID().slice(0, 8)}`;
    const level: PermissionLevel = isValidPermissionLevel(input.level)
      ? input.level
      : decl?.requiredLevel ?? 2;
    const riskLevel: RiskLevel = isValidRiskLevel(input.riskLevel)
      ? input.riskLevel
      : decl?.riskLevel ?? permissionLevelToRiskLevel(level);
    const createdMs = this.now();
    const ttlMs = typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
      ? input.ttlMs
      : DEFAULT_APPROVAL_TTL_MS;
    const createdAt = new Date(createdMs).toISOString();
    const expiresAt = new Date(createdMs + ttlMs).toISOString();
    const payload = input.payload ? structuredClone(input.payload) : {};

    const approval: ApprovalRequest = {
      id,
      title: input.title,
      action: input.action,
      level,
      riskLevel,
      source: input.source,
      agentId: input.agentId,
      agentName: input.agentName,
      preview: input.preview,
      impact:
        input.impact ??
        (this.executors.has(input.action)
          ? `Approving executes "${input.action}" once against "${input.target}".`
          : `No live executor is configured for "${input.action}". Approving will report unsupported rather than simulating execution.`),
      target: input.target,
      createdAt,
      expiresAt,
      ...(input.ephemeral ? { ephemeral: true } : {}),
      status: 'pending',
      executionStatus: 'not-started',
      payload,
    };
    approval.digest = computeApprovalDigest(approval);

    this.store.update((draft) => {
      draft.approvals.unshift(approval);
      draft.approvals = draft.approvals.slice(0, 120);
    });
    return approval;
  }

  public cancel(id: string, principal: AuthorizationPrincipal): ApprovalDecisionResult {
    const state = this.store.getState();
    const livePrincipal = resolveLivePrincipal(principal, state);
    const perm = evaluatePermission({
      action: 'decide_approval',
      principal: livePrincipal,
      permissionRules: state.permissionRules,
      emergencyStop: false,
      externalIntegrationsAuthorized: this.isExternalAuthorized(),
    });
    if (!perm.allowed) {
      return { ok: false, httpStatus: 403, code: 'FORBIDDEN', error: perm.reason };
    }

    const existing = state.approvals.find((a) => a.id === id);
    if (!existing) {
      return { ok: false, httpStatus: 404, code: 'NOT_FOUND', error: 'Approval request not found.' };
    }

    const abortedInFlight = this.control.cancelOperation(`approval:${id}`, 'Cancelled by user.');
    if (existing.status !== 'pending' && !abortedInFlight) {
      return {
        ok: false,
        httpStatus: 409,
        code: 'ALREADY_DECIDED',
        approval: existing,
        error: `Approval is already in terminal state "${existing.status}".`,
      };
    }

    let updated: ApprovalRequest | undefined;
    const nowIso = new Date(this.now()).toISOString();
    this.store.update((draft) => {
      const target = draft.approvals.find((a) => a.id === id);
      if (target) {
        target.status = 'cancelled';
        target.executionStatus = 'cancelled';
        target.cancelledAt = nowIso;
        target.decidedAt = nowIso;
        target.decidedBy = livePrincipal.role === 'device' ? 'android' : livePrincipal.role;
        target.executionError = 'Cancelled by user before completion.';
        updated = { ...target };
      }
    });
    this.store.addAudit(
      livePrincipal.label,
      existing.action,
      existing.level,
      'blocked',
      existing.ephemeral
        ? `Cancelled ephemeral approval ${id} (action: ${existing.action}).`
        : `Cancelled approval ${id} ("${existing.title}").`
    );
    return { ok: true, httpStatus: 200, code: 'CANCELLED', approval: updated };
  }

  public async decide(params: {
    id: string;
    decision: 'approved' | 'rejected';
    principal: AuthorizationPrincipal;
    expectedDigest?: string;
    payloadOverride?: Record<string, unknown>;
    fieldOverrides?: {
      action?: unknown;
      target?: unknown;
      expiresAt?: unknown;
      riskLevel?: unknown;
      level?: unknown;
      source?: unknown;
      agentId?: unknown;
    };
  }): Promise<ApprovalDecisionResult> {
    const state = this.store.getState();
    const livePrincipal = resolveLivePrincipal(params.principal, state);

    // 1. Caller authorization (revoked device / missing approvals perm rejected immediately)
    const callerPerm = evaluatePermission({
      action: 'decide_approval',
      principal: livePrincipal,
      permissionRules: state.permissionRules,
      emergencyStop: false, // rejecting/reviewing stays allowed during software lock
      externalIntegrationsAuthorized: this.isExternalAuthorized(),
    });
    if (!callerPerm.allowed) {
      return { ok: false, httpStatus: 403, code: 'FORBIDDEN', error: callerPerm.reason };
    }

    const existing = state.approvals.find((a) => a.id === params.id);
    if (!existing) {
      return { ok: false, httpStatus: 404, code: 'NOT_FOUND', error: 'Approval request not found.' };
    }

    // 2. Reject concurrent duplicate in-flight & post-decision replay
    if (this.inFlightIds.has(params.id)) {
      return {
        ok: false,
        httpStatus: 409,
        code: 'DUPLICATE_IN_FLIGHT',
        approval: existing,
        error: 'Approval execution is already in progress.',
      };
    }
    if (existing.status !== 'pending') {
      return {
        ok: false,
        httpStatus: 409,
        code: 'ALREADY_DECIDED',
        approval: existing,
        error: `Approval has already been finalized with status "${existing.status}".`,
      };
    }

    const nowIso = new Date(this.now()).toISOString();

    // 3. Expiration validation (fail closed if missing or unparseable)
    const expiresMs = existing.expiresAt ? Date.parse(existing.expiresAt) : Number.NaN;
    if (!Number.isFinite(expiresMs)) {
      let revoked: ApprovalRequest | undefined;
      this.store.update((draft) => {
        const t = draft.approvals.find((a) => a.id === params.id);
        if (t) {
          t.status = 'revoked';
          t.executionStatus = 'revoked';
          t.decidedAt = nowIso;
          t.executionError = 'Approval lacks a valid expiration timestamp.';
          revoked = { ...t };
        }
      });
      return {
        ok: false,
        httpStatus: 409,
        code: 'UNCERTAIN_STATE',
        approval: revoked,
        error: 'Approval expiration timestamp is missing or malformed.',
      };
    }

    if (expiresMs <= this.now()) {
      let expired: ApprovalRequest | undefined;
      this.store.update((draft) => {
        const t = draft.approvals.find((a) => a.id === params.id);
        if (t) {
          t.status = 'expired';
          t.executionStatus = 'expired';
          t.decidedAt = nowIso;
          t.executionError = 'Approval request expired before decision.';
          expired = { ...t };
        }
      });
      this.store.addAudit(
        params.principal.label,
        existing.action,
        existing.level,
        'blocked',
        existing.ephemeral
          ? `Rejected expired ephemeral approval ${params.id} (action: ${existing.action}).`
          : `Rejected expired approval ${params.id} ("${existing.title}").`
      );
      return {
        ok: false,
        httpStatus: 410,
        code: 'EXPIRED',
        approval: expired,
        error: 'Approval request has expired. Request a fresh approval.',
      };
    }

    // 4. Reject path
    if (params.decision === 'rejected') {
      let rejected: ApprovalRequest | undefined;
      this.store.update((draft) => {
        const t = draft.approvals.find((a) => a.id === params.id);
        if (t) {
          t.status = 'rejected';
          t.executionStatus = 'cancelled';
          t.decidedAt = nowIso;
          t.decidedBy = params.principal.role === 'device' ? 'android' : params.principal.role;
          rejected = { ...t };
        }
      });
      this.store.addAudit(
        params.principal.label,
        existing.action,
        existing.level,
        'rejected',
        existing.ephemeral
          ? `Rejected ephemeral approval ${params.id} (action: ${existing.action}).`
          : `Rejected "${existing.title}" (${existing.target}).`
      );
      return { ok: true, httpStatus: 200, code: 'REJECTED', approval: rejected };
    }

    // 5. Digest verification (uncertain or tampered approvals MUST NOT execute)
    if (!existing.digest) {
      let revoked: ApprovalRequest | undefined;
      this.store.update((draft) => {
        const t = draft.approvals.find((a) => a.id === params.id);
        if (t) {
          t.status = 'revoked';
          t.executionStatus = 'revoked';
          t.decidedAt = nowIso;
          t.executionError = 'Missing cryptographic digest; authorization state is uncertain.';
          revoked = { ...t };
        }
      });
      return {
        ok: false,
        httpStatus: 409,
        code: 'UNCERTAIN_STATE',
        approval: revoked,
        error: 'Approval lacks integrity digest and cannot be executed.',
      };
    }

    const recomputed = computeApprovalDigest(existing);
    if (!safeEqualHex(existing.digest, recomputed)) {
      let revoked: ApprovalRequest | undefined;
      this.store.update((draft) => {
        const t = draft.approvals.find((a) => a.id === params.id);
        if (t) {
          t.status = 'revoked';
          t.executionStatus = 'revoked';
          t.decidedAt = nowIso;
          t.executionError = 'Stored approval payload no longer matches its signed digest.';
          revoked = { ...t };
        }
      });
      this.store.addAudit(
        params.principal.label,
        existing.action,
        3,
        'blocked',
        `Blocked tampered approval ${params.id}: digest mismatch.`
      );
      return {
        ok: false,
        httpStatus: 409,
        code: 'TAMPERED',
        approval: revoked,
        error: 'Approval payload failed integrity verification and was revoked.',
      };
    }

    if (params.expectedDigest && !safeEqualHex(existing.digest, params.expectedDigest.trim())) {
      return {
        ok: false,
        httpStatus: 409,
        code: 'TAMPERED',
        approval: existing,
        error: 'Supplied expectedDigest does not match the pending approval.',
      };
    }

    if (params.payloadOverride !== undefined) {
      const candidateDigest = computeApprovalDigest({
        ...existing,
        payload: params.payloadOverride,
      });
      if (!safeEqualHex(existing.digest, candidateDigest)) {
        return {
          ok: false,
          httpStatus: 409,
          code: 'TAMPERED',
          approval: existing,
          error: 'Modified arguments are not permitted under an existing approval.',
        };
      }
    }

    if (params.fieldOverrides) {
      const ov = params.fieldOverrides;
      if (
        (ov.action !== undefined && ov.action !== existing.action) ||
        (ov.target !== undefined && ov.target !== existing.target) ||
        (ov.expiresAt !== undefined && ov.expiresAt !== existing.expiresAt) ||
        (ov.riskLevel !== undefined && ov.riskLevel !== existing.riskLevel) ||
        (ov.level !== undefined && ov.level !== existing.level) ||
        (ov.source !== undefined && ov.source !== existing.source) ||
        (ov.agentId !== undefined && ov.agentId !== existing.agentId)
      ) {
        return {
          ok: false,
          httpStatus: 409,
          code: 'TAMPERED',
          approval: existing,
          error: 'Immutable approval fields cannot be overridden at decision time.',
        };
      }
    }

    // 6. Re-evaluate live centralized permission immediately BEFORE execution
    const freshState = this.store.getState();
    const execPrincipal = resolveLivePrincipal(livePrincipal, freshState);
    const actionPerm = evaluatePermission({
      action: existing.action,
      principal: execPrincipal,
      permissionRules: freshState.permissionRules,
      emergencyStop: this.control.isLocked(),
      externalIntegrationsAuthorized: this.isExternalAuthorized(),
      requestedLevelOverride: existing.level,
      requestedRiskOverride: existing.riskLevel,
      hasExplicitApproval: true,
    });
    if (!actionPerm.allowed) {
      const code = actionPerm.code === 'EMERGENCY_STOP_ACTIVE' ? 'EMERGENCY_STOP_ACTIVE' : 'FORBIDDEN';
      const httpStatus = code === 'EMERGENCY_STOP_ACTIVE' ? 423 : 403;
      this.store.addAudit(
        execPrincipal.label,
        existing.action,
        existing.level,
        'blocked',
        `Blocked execution of approval ${params.id}: ${actionPerm.reason}`
      );
      return { ok: false, httpStatus, code, approval: existing, error: actionPerm.reason };
    }

    // 7. Acquire single-execution lock and mark approved + running
    this.inFlightIds.add(params.id);
    const controller = this.control.registerOperation({
      id: `approval:${params.id}`,
      kind: 'approval',
      label: existing.title,
      principalId: execPrincipal.id,
      agentId: existing.agentId,
    });

    this.store.update((draft) => {
      const t = draft.approvals.find((a) => a.id === params.id);
      if (t) {
        t.status = 'approved';
        t.executionStatus = 'running';
        t.decidedAt = nowIso;
        t.decidedBy = execPrincipal.role === 'device' ? 'android' : execPrincipal.role;
      }
    });

    const execStartedMs = this.now();
    const execStartedIso = new Date(execStartedMs).toISOString();
    let outcome: ApprovalExecutionOutcome;
    try {
      const executor = this.executors.get(existing.action);
      if (!executor) {
        outcome = {
          ok: false,
          status: 'unsupported',
          error: `No live executor is configured for action "${existing.action}". Jarvis does not simulate privileged execution.`,
        };
      } else if (controller.signal.aborted) {
        outcome = {
          ok: false,
          status: 'cancelled',
          error: 'Operation was cancelled before execution started.',
        };
      } else {
        const res = await executor({
          approval: existing,
          principal: execPrincipal,
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          outcome = {
            ok: false,
            status: 'cancelled',
            error:
              typeof controller.signal.reason === 'string'
                ? controller.signal.reason
                : 'Operation was cancelled during execution.',
          };
        } else {
          outcome = res;
        }
      }
    } catch (err) {
      outcome = {
        ok: false,
        status: controller.signal.aborted ? 'cancelled' : 'failed',
        error: err instanceof Error ? err.message : 'Execution failed unexpectedly.',
      };
    } finally {
      this.control.completeOperation(`approval:${params.id}`);
      this.inFlightIds.delete(params.id);
    }

    const finishedMs = this.now();
    const finishedIso = new Date(finishedMs).toISOString();
    const decl = getToolDeclaration(existing.action);
    const nonIdempotent = decl ? !decl.idempotent : true;
    const mappedResultStatus: ToolExecutionResultStatus = outcome.ok
      ? 'success'
      : outcome.uncertain || (outcome.status === 'cancelled' && nonIdempotent)
        ? 'uncertain'
        : outcome.status === 'unsupported'
          ? 'unsupported'
          : outcome.status === 'cancelled'
            ? 'cancelled'
            : 'failed';

    const standardizedToolResult: ToolExecutionResult = outcome.toolResult ?? {
      executionId: `exec-apr-${existing.id}`,
      toolId: existing.action,
      status: mappedResultStatus,
      startedAt: execStartedIso,
      completedAt: finishedIso,
      durationMs: Math.max(0, finishedMs - execStartedMs),
      output: outcome.ok ? { result: outcome.result ?? 'completed', approvalId: existing.id } : undefined,
      outputText: outcome.ok ? outcome.result ?? 'completed' : outcome.error ?? 'failed',
      errorCode: outcome.ok
        ? undefined
        : mappedResultStatus === 'unsupported'
          ? 'UNSUPPORTED_TOOL'
          : mappedResultStatus === 'uncertain'
            ? 'UNCERTAIN_EXECUTION'
            : mappedResultStatus === 'cancelled'
              ? 'EXECUTION_CANCELLED'
              : 'EXECUTION_FAILED',
      errorDescription: outcome.ok ? undefined : outcome.error,
      approvalId: existing.id,
      uncertain:
        mappedResultStatus === 'uncertain'
          ? {
              uncertain: true,
              reason: outcome.error ?? 'Non-idempotent approved operation had uncertain outcome.',
              recoverable: false,
            }
          : undefined,
    };
    outcome.toolResult = standardizedToolResult;

    let finalApproval: ApprovalRequest | undefined;
    this.store.update((draft) => {
      const t = draft.approvals.find((a) => a.id === params.id);
      if (t) {
        if (outcome.status === 'cancelled') {
          t.status = 'cancelled';
        }
        t.executionStatus = outcome.status;
        t.executionResult = outcome.result;
        t.executionError = outcome.error;
        t.toolResult = standardizedToolResult;
        t.executedAt = finishedIso;
        finalApproval = { ...t };
      }
    });

    this.store.addAudit(
      params.principal.label,
      existing.action,
      existing.level,
      outcome.ok ? 'approved' : 'blocked',
      existing.ephemeral
        ? `Ephemeral approval ${params.id} (${existing.action}) ended with status=${outcome.status}.`
        : outcome.ok
          ? `Executed approved action "${existing.title}": ${outcome.result ?? 'completed'}`
          : `Approved action "${existing.title}" ended with status=${outcome.status}: ${outcome.error ?? 'failed'}`
    );

    if (outcome.status === 'unsupported') {
      return {
        ok: false,
        httpStatus: 501,
        code: 'APPROVED_UNSUPPORTED',
        approval: finalApproval,
        execution: outcome,
        error: outcome.error,
      };
    }
    if (outcome.status === 'cancelled') {
      return {
        ok: false,
        httpStatus: 409,
        code: 'APPROVED_CANCELLED',
        approval: finalApproval,
        execution: outcome,
        error: outcome.error,
      };
    }
    if (!outcome.ok) {
      return {
        ok: false,
        httpStatus: 502,
        code: 'APPROVED_EXECUTION_FAILED',
        approval: finalApproval,
        execution: outcome,
        error: outcome.error,
      };
    }
    return {
      ok: true,
      httpStatus: 200,
      code: 'APPROVED_AND_EXECUTED',
      approval: finalApproval,
      execution: outcome,
    };
  }
}
