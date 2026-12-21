import crypto from 'node:crypto';
import type {
  AutomationLog,
  AutomationStepResult,
  AutomationWorkflow,
  WorkflowNode,
} from '../../src/shared/types';
import type { LocalStore } from '../store';
import type { ApprovalExecutionEngine } from '../security/approvals';
import type { ExecutionControlManager } from '../security/execution-control';
import {
  evaluatePermission,
  permissionLevelToRiskLevel,
  resolveLivePrincipal,
  type AuthorizationPrincipal,
} from '../security/permissions';

export interface AutomationActionHandlerResult {
  ok: boolean;
  detail: string;
  unsupported?: boolean;
}

export type AutomationStepHandler = (params: {
  workflow: AutomationWorkflow;
  node: WorkflowNode;
  signal: AbortSignal;
}) => Promise<AutomationActionHandlerResult>;

export interface AutomationRunResult {
  ok: boolean;
  httpStatus: number;
  log?: AutomationLog;
  status: AutomationLog['status'];
  summary: string;
  stepResults: AutomationStepResult[];
  approvalId?: string;
}

/**
 * Maps a workflow node label/detail to a canonical action identifier without ever
 * executing arbitrary strings or faking unimplemented external actions.
 */
export function resolveWorkflowNodeAction(node: WorkflowNode): string {
  if (node.type === 'trigger' || node.type === 'condition') {
    return 'read_system_metrics';
  }
  const text = `${node.label} ${node.detail}`.toLowerCase();
  if (/e-?mail|gmail|outlook/.test(text)) return 'send_email';
  if (/mensagem|message|sms|whatsapp|telegram|discord|slack/.test(text)) return 'send_message';
  if (/pagament|payment|compra|purchase|transfer/.test(text)) return 'financial_transaction';
  if (/apagar|delete|purge|limpar dados|remove all/.test(text)) return 'bulk_delete';
  if (/instalar|install/.test(text)) return 'install_software';
  if (/impressora|printer|gcode|aquec|heater|print/.test(text)) {
    if (/telemetri|status|temp|monitor/.test(text)) return 'printer_telemetry';
    return 'printer_command';
  }
  if (/otimiz|optimiz|trim memory|cleanup temp/.test(text)) return 'system_optimize';
  if (/pesquis|research|web|search|noticia|news/.test(text)) return 'web_research';
  if (/mem[oó]ria|memory|knowledge|graph/.test(text)) return 'retrieve_memory';
  if (/tarefa|task|to-?do/.test(text)) return 'create_task';
  if (/nota|note|resumo|summary/.test(text)) return 'create_note';
  if (/notif|aviso|alert/.test(text)) return 'notify_local';
  if (/cpu|ram|gpu|metric|system|estado|health|status/.test(text)) return 'read_system_metrics';
  return 'unsupported_action';
}

export function validateWorkflowDefinition(workflow: AutomationWorkflow): { ok: true } | { ok: false; error: string } {
  if (!workflow.id || !workflow.name?.trim()) {
    return { ok: false, error: 'Workflow must have a valid id and name.' };
  }
  if (!Array.isArray(workflow.nodes) || workflow.nodes.length === 0) {
    return { ok: false, error: 'Workflow has no executable nodes.' };
  }
  if (workflow.nodes.length > 25) {
    return { ok: false, error: 'Workflow exceeds maximum allowed node count (25).' };
  }
  for (const node of workflow.nodes) {
    if (!node.id || !node.label?.trim()) {
      return { ok: false, error: 'Every workflow node must have an id and label.' };
    }
    if (![0, 1, 2, 3].includes(node.permissionLevel)) {
      return { ok: false, error: `Invalid permission level on node "${node.label}".` };
    }
  }
  return { ok: true };
}

/**
 * Controlled, non-simulated automation execution engine.
 * - Validates definitions before running.
 * - Prevents duplicate/concurrent execution of the same workflow.
 * - Checks emergency stop and permissions immediately before every step.
 * - Supports real cancellation via AbortController.
 * - Never fakes execution for unsupported actions.
 * - Keeps scheduled execution disabled until explicit safety gates are satisfied.
 */
export class AutomationExecutionEngine {
  public readonly scheduledExecutionEnabled = false;
  private readonly store: LocalStore;
  private readonly control: ExecutionControlManager;
  private readonly approvals: ApprovalExecutionEngine;
  private readonly isExternalAuthorized: () => boolean;
  private readonly handlers = new Map<string, AutomationStepHandler>();

  constructor(options: {
    store: LocalStore;
    control: ExecutionControlManager;
    approvals: ApprovalExecutionEngine;
    isExternalAuthorized: () => boolean;
  }) {
    this.store = options.store;
    this.control = options.control;
    this.approvals = options.approvals;
    this.isExternalAuthorized = options.isExternalAuthorized;
  }

  public registerHandler(action: string, handler: AutomationStepHandler): void {
    this.handlers.set(action, handler);
  }

  public cancelWorkflow(workflowId: string): boolean {
    return this.control.cancelOperation(`automation:${workflowId}`, 'Automation cancelled by user.');
  }

  public async runWorkflow(
    workflowId: string,
    principal: AuthorizationPrincipal,
    options: { timeoutMs?: number } = {}
  ): Promise<AutomationRunResult> {
    const state = this.store.getState();
    const wf = state.automations.find((w) => w.id === workflowId);
    if (!wf) {
      return {
        ok: false,
        httpStatus: 404,
        status: 'error',
        summary: 'Workflow not found.',
        stepResults: [],
      };
    }

    const liveStartPrincipal = resolveLivePrincipal(principal, state);
    const startPerm = evaluatePermission({
      action: 'run_automation',
      principal: liveStartPrincipal,
      permissionRules: state.permissionRules,
      emergencyStop: this.control.isLocked(),
      externalIntegrationsAuthorized: this.isExternalAuthorized(),
    });
    if (!startPerm.allowed) {
      const httpStatus = startPerm.code === 'EMERGENCY_STOP_ACTIVE' ? 423 : 403;
      return {
        ok: false,
        httpStatus,
        status: 'blocked',
        summary: startPerm.reason,
        stepResults: [],
      };
    }

    if (!wf.enabled || wf.paused) {
      return {
        ok: false,
        httpStatus: 409,
        status: 'blocked',
        summary: 'Workflow is disabled or paused.',
        stepResults: [],
      };
    }

    const defCheck = validateWorkflowDefinition(wf);
    if (!defCheck.ok) {
      return {
        ok: false,
        httpStatus: 400,
        status: 'error',
        summary: defCheck.error,
        stepResults: [],
      };
    }

    if (!this.control.acquireWorkflowLock(wf.id)) {
      return {
        ok: false,
        httpStatus: 409,
        status: 'blocked',
        summary: `Workflow "${wf.name}" is already running. Concurrent execution is blocked.`,
        stepResults: [],
      };
    }

    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();
    const opId = `automation:${wf.id}`;
    const controller = this.control.registerOperation({
      id: opId,
      kind: 'automation',
      label: wf.name,
      principalId: liveStartPrincipal.id,
      agentId: liveStartPrincipal.agent?.id,
    });
    const timeoutMs = Math.max(100, Math.min(60_000, options.timeoutMs ?? 20_000));
    const timeoutTimer = setTimeout(() => {
      controller.abort(`Workflow timed out after ${timeoutMs} ms.`);
    }, timeoutMs);
    timeoutTimer.unref?.();

    const stepResults: AutomationStepResult[] = [];
    let finalStatus: AutomationLog['status'] = 'completed';
    let summary = '';
    let approvalId: string | undefined;

    try {
      for (const node of wf.nodes) {
        const stepStart = Date.now();

        if (controller.signal.aborted) {
          finalStatus = 'cancelled';
          const reason =
            typeof controller.signal.reason === 'string'
              ? controller.signal.reason
              : 'Workflow execution cancelled.';
          stepResults.push({
            nodeId: node.id,
            label: node.label,
            status: 'cancelled',
            detail: reason,
            durationMs: Date.now() - stepStart,
          });
          summary = reason;
          break;
        }

        const action = resolveWorkflowNodeAction(node);
        if (action === 'unsupported_action') {
          finalStatus = 'unsupported';
          const detail = `Action for node "${node.label}" is not implemented; no simulated step was executed.`;
          stepResults.push({
            nodeId: node.id,
            label: node.label,
            status: 'unsupported',
            detail,
            durationMs: Date.now() - stepStart,
          });
          summary = detail;
          break;
        }

        // Re-check fresh state AND live principal immediately before every step
        // (picks up device revocation, agent permission reduction, rule changes, or emergency stop)
        const liveState = this.store.getState();
        const liveStepPrincipal = resolveLivePrincipal(liveStartPrincipal, liveState);
        const stepPerm = evaluatePermission({
          action,
          principal: liveStepPrincipal,
          permissionRules: liveState.permissionRules,
          emergencyStop: this.control.isLocked(),
          externalIntegrationsAuthorized: this.isExternalAuthorized(),
          requestedLevelOverride: node.permissionLevel,
        });

        if (stepPerm.code === 'EMERGENCY_STOP_ACTIVE') {
          finalStatus = 'blocked';
          stepResults.push({
            nodeId: node.id,
            label: node.label,
            status: 'blocked',
            detail: stepPerm.reason,
            durationMs: Date.now() - stepStart,
          });
          summary = `Stopped at "${node.label}": ${stepPerm.reason}`;
          break;
        }

        if (!stepPerm.allowed && stepPerm.code === 'APPROVAL_REQUIRED') {
          const apr = this.approvals.createApproval({
            title: `${wf.name}: ${node.label}`,
            action,
            level: stepPerm.requiredLevel,
            riskLevel: stepPerm.riskLevel ?? permissionLevelToRiskLevel(node.permissionLevel),
            source: `Automation · ${wf.name}`,
            agentName: 'V.E.R.O.N.I.C.A.',
            preview: node.detail,
            target: wf.name,
            payload: {
              workflowId: wf.id,
              workflowName: wf.name,
              nodeId: node.id,
              nodeLabel: node.label,
              nodeDetail: node.detail,
            },
          });
          approvalId = apr.id;
          finalStatus = 'paused-approval';
          const detail = `Paused at "${node.label}" pending approval ${apr.id} (${stepPerm.riskLevel}).`;
          stepResults.push({
            nodeId: node.id,
            label: node.label,
            status: 'paused-approval',
            detail,
            durationMs: Date.now() - stepStart,
          });
          summary = detail;
          break;
        }

        if (!stepPerm.allowed) {
          finalStatus = 'blocked';
          stepResults.push({
            nodeId: node.id,
            label: node.label,
            status: 'blocked',
            detail: stepPerm.reason,
            durationMs: Date.now() - stepStart,
          });
          summary = `Blocked at "${node.label}": ${stepPerm.reason}`;
          break;
        }

        const handler = this.handlers.get(action);
        if (!handler) {
          finalStatus = 'unsupported';
          const detail = `No live handler registered for "${action}" (node "${node.label}").`;
          stepResults.push({
            nodeId: node.id,
            label: node.label,
            status: 'unsupported',
            detail,
            durationMs: Date.now() - stepStart,
          });
          summary = detail;
          break;
        }

        try {
          const res = await handler({ workflow: wf, node, signal: controller.signal });
          if (controller.signal.aborted) {
            finalStatus = 'cancelled';
            const reason =
              typeof controller.signal.reason === 'string'
                ? controller.signal.reason
                : 'Workflow execution cancelled.';
            stepResults.push({
              nodeId: node.id,
              label: node.label,
              status: 'cancelled',
              detail: reason,
              durationMs: Date.now() - stepStart,
            });
            summary = reason;
            break;
          }
          if (res.unsupported) {
            finalStatus = 'unsupported';
            stepResults.push({
              nodeId: node.id,
              label: node.label,
              status: 'unsupported',
              detail: res.detail,
              durationMs: Date.now() - stepStart,
            });
            summary = res.detail;
            break;
          }
          if (!res.ok) {
            stepResults.push({
              nodeId: node.id,
              label: node.label,
              status: 'error',
              detail: res.detail,
              durationMs: Date.now() - stepStart,
            });
            if (wf.errorHandling === 'notify-and-continue') {
              continue;
            }
            finalStatus = 'error';
            summary = `Step "${node.label}" failed: ${res.detail}`;
            break;
          }
          stepResults.push({
            nodeId: node.id,
            label: node.label,
            status: 'completed',
            detail: res.detail,
            durationMs: Date.now() - stepStart,
          });
        } catch (err) {
          if (controller.signal.aborted) {
            finalStatus = 'cancelled';
            const reason =
              typeof controller.signal.reason === 'string'
                ? controller.signal.reason
                : 'Workflow execution cancelled.';
            stepResults.push({
              nodeId: node.id,
              label: node.label,
              status: 'cancelled',
              detail: reason,
              durationMs: Date.now() - stepStart,
            });
            summary = reason;
            break;
          }
          const msg = err instanceof Error ? err.message : 'Step execution error.';
          stepResults.push({
            nodeId: node.id,
            label: node.label,
            status: 'error',
            detail: msg,
            durationMs: Date.now() - stepStart,
          });
          if (wf.errorHandling === 'notify-and-continue') {
            continue;
          }
          finalStatus = 'error';
          summary = `Step "${node.label}" threw error: ${msg}`;
          break;
        }
      }

      if (!summary) {
        const completedCount = stepResults.filter((s) => s.status === 'completed').length;
        const failedCount = stepResults.filter((s) => s.status === 'error').length;
        summary =
          failedCount > 0
            ? `Finished with ${completedCount} completed and ${failedCount} failed step(s).`
            : `Executed ${completedCount}/${wf.nodes.length} real step(s) successfully.`;
      }
    } finally {
      clearTimeout(timeoutTimer);
      this.control.completeOperation(opId);
      this.control.releaseWorkflowLock(wf.id);
    }

    const durationMs = Date.now() - startedAtMs;
    const log: AutomationLog = {
      id: `alog-${crypto.randomUUID().slice(0, 8)}`,
      workflowId: wf.id,
      workflowName: wf.name,
      status: finalStatus,
      summary,
      startedAt: startedAtIso,
      durationMs,
      stepResults,
      cancelledBy: finalStatus === 'cancelled' ? principal.label : undefined,
    };

    this.store.update((draft) => {
      const target = draft.automations.find((w) => w.id === wf.id);
      if (target) {
        target.lastRunAt = startedAtIso;
        if (finalStatus === 'completed' || finalStatus === 'paused-approval') {
          target.runCount += 1;
        }
      }
      draft.automationLogs.unshift(log);
      draft.automationLogs = draft.automationLogs.slice(0, 60);
    });

    this.store.addAudit(
      'V.E.R.O.N.I.C.A.',
      `routine:${wf.name}`,
      finalStatus === 'paused-approval' ? 2 : 1,
      finalStatus === 'completed' ? 'allowed' : finalStatus === 'paused-approval' ? 'system' : 'blocked',
      summary
    );

    const httpStatus =
      finalStatus === 'unsupported'
        ? 501
        : finalStatus === 'cancelled'
          ? 409
          : finalStatus === 'error'
            ? 502
            : 200;

    return {
      ok: finalStatus === 'completed' || finalStatus === 'paused-approval',
      httpStatus,
      log,
      status: finalStatus,
      summary,
      stepResults,
      approvalId,
    };
  }
}
