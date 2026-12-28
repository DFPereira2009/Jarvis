import type { EmergencyStopStatus } from '../../src/shared/types';

export interface ActiveOperation {
  id: string;
  kind: 'automation' | 'agent' | 'tool' | 'approval';
  label: string;
  principalId?: string;
  agentId?: string;
  startedAt: string;
  controller: AbortController;
}

/**
 * Central execution-control and emergency-stop coordinator.
 *
 * Explicitly distinguishes:
 *  - appEmergencyStop / softwareLock: prevents new automations, agent tools, and normal printer jobs.
 *  - preStopPausedWorkflowIds: remembers workflows paused manually BEFORE emergency stop so
 *    releasing emergency stop never silently re-enables user-paused workflows.
 *  - Hardware printer emergency-stop commands remain callable by authorized owner/desktop callers
 *    even while softwareLock is active (software lock cannot lock out hardware E-Stop).
 */
export class ExecutionControlManager {
  private appEmergencyStop = false;
  private softwareLock = false;
  private engagedAt: string | null = null;
  private engagedBy: string | null = null;
  private reason: string | null = null;
  private readonly activeOps = new Map<string, ActiveOperation>();
  private readonly runningWorkflowIds = new Set<string>();
  private preStopPausedWorkflowIds = new Set<string>();
  private readonly emergencyStopListeners = new Set<(engaged: boolean, reason?: string) => void>();

  constructor(initialEmergencyStop = false) {
    if (initialEmergencyStop) {
      this.appEmergencyStop = true;
      this.softwareLock = true;
      this.engagedAt = new Date().toISOString();
      this.engagedBy = 'persisted-state';
      this.reason = 'Restored active emergency-stop state from disk.';
    }
  }

  public onEmergencyStopChange(listener: (engaged: boolean, reason?: string) => void): () => void {
    this.emergencyStopListeners.add(listener);
    return () => {
      this.emergencyStopListeners.delete(listener);
    };
  }

  private notifyEmergencyStopListeners(engaged: boolean, reason?: string): void {
    for (const listener of this.emergencyStopListeners) {
      try {
        listener(engaged, reason);
      } catch {
        // Never allow a listener error to block emergency stop
      }
    }
  }

  public isLocked(): boolean {
    return this.appEmergencyStop || this.softwareLock;
  }

  public getStatus(): EmergencyStopStatus {
    return {
      appEmergencyStop: this.appEmergencyStop,
      softwareLock: this.softwareLock,
      engagedAt: this.engagedAt,
      engagedBy: this.engagedBy,
      reason: this.reason,
      activeOperationCount: this.activeOps.size,
      printerEmergencySemantics:
        'Software emergency stop locks automations, tools, and normal printer jobs while preserving authorized hardware E-Stop commands on capable adapters. Sending a firmware E-Stop command does not guarantee physical safety.',
    };
  }

  public engage(params: {
    actor: string;
    reason?: string;
    alreadyPausedWorkflowIds?: string[];
  }): { abortedCount: number; status: EmergencyStopStatus } {
    if (!this.isLocked() && params.alreadyPausedWorkflowIds) {
      this.preStopPausedWorkflowIds = new Set(params.alreadyPausedWorkflowIds);
    }
    this.appEmergencyStop = true;
    this.softwareLock = true;
    this.engagedAt = new Date().toISOString();
    this.engagedBy = params.actor;
    this.reason = params.reason ?? 'Emergency stop engaged by user control.';

    this.notifyEmergencyStopListeners(true, this.reason);
    const abortedCount = this.cancelAllOperations(this.reason);
    return { abortedCount, status: this.getStatus() };
  }

  public release(params: {
    actor: string;
    confirmedRecovery: boolean;
  }):
    | { ok: true; restoreUnpausedFor: (workflowId: string) => boolean; status: EmergencyStopStatus }
    | { ok: false; error: string } {
    if (!params.confirmedRecovery) {
      return {
        ok: false,
        error: 'Explicit recovery confirmation is required before releasing emergency stop.',
      };
    }
    const previouslyPaused = new Set(this.preStopPausedWorkflowIds);
    this.appEmergencyStop = false;
    this.softwareLock = false;
    this.engagedAt = null;
    this.engagedBy = null;
    this.reason = null;
    this.preStopPausedWorkflowIds.clear();
    this.notifyEmergencyStopListeners(false);

    return {
      ok: true,
      restoreUnpausedFor: (workflowId: string) => !previouslyPaused.has(workflowId),
      status: this.getStatus(),
    };
  }

  public registerOperation(params: {
    id: string;
    kind: ActiveOperation['kind'];
    label: string;
    principalId?: string;
    agentId?: string;
  }): AbortController {
    const controller = new AbortController();
    this.activeOps.set(params.id, {
      id: params.id,
      kind: params.kind,
      label: params.label,
      principalId: params.principalId,
      agentId: params.agentId,
      startedAt: new Date().toISOString(),
      controller,
    });
    return controller;
  }

  public completeOperation(id: string): void {
    this.activeOps.delete(id);
  }

  public cancelOperation(id: string, reason = 'Cancelled by user.'): boolean {
    const op = this.activeOps.get(id);
    if (!op) return false;
    op.controller.abort(reason);
    this.activeOps.delete(id);
    return true;
  }

  public cancelOperationsForActor(
    actorId: string,
    reason = 'Permissions revoked during execution.'
  ): number {
    let count = 0;
    for (const [id, op] of this.activeOps.entries()) {
      if (op.principalId === actorId || op.agentId === actorId) {
        if (!op.controller.signal.aborted) {
          op.controller.abort(reason);
          count += 1;
        }
        this.activeOps.delete(id);
      }
    }
    return count;
  }

  public cancelAllOperations(reason = 'Emergency stop engaged.'): number {
    let count = 0;
    for (const [id, op] of this.activeOps.entries()) {
      if (!op.controller.signal.aborted) {
        op.controller.abort(reason);
        count += 1;
      }
      this.activeOps.delete(id);
    }
    return count;
  }

  public acquireWorkflowLock(workflowId: string): boolean {
    if (this.runningWorkflowIds.has(workflowId)) return false;
    this.runningWorkflowIds.add(workflowId);
    return true;
  }

  public releaseWorkflowLock(workflowId: string): void {
    this.runningWorkflowIds.delete(workflowId);
  }

  public isWorkflowRunning(workflowId: string): boolean {
    return this.runningWorkflowIds.has(workflowId);
  }

  public listActiveOperations(): Array<Omit<ActiveOperation, 'controller'>> {
    return [...this.activeOps.values()].map(({ controller: _c, ...rest }) => rest);
  }
}
