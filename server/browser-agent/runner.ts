import crypto from 'node:crypto';
import type {
  BrowserAction,
  BrowserActionExecutionResult,
  BrowserActionTarget,
  BrowserAgentRun,
  BrowserAgentStep,
  BrowserCaptureResult,
} from '../../src/shared/browserAgentTypes';
import type { OpenJarvisState } from '../../src/shared/types';
import { generateJarvisReply } from '../ai';
import { fenceUntrustedBrowserContext, redactSensitivePageText } from '../research/security';
import type { ExecutionControlManager } from '../security/execution-control';
import type { ApprovalExecutionEngine } from '../security/approvals';
import { evaluateBrowserActionPolicy } from './policy';
import {
  BROWSER_AGENT_SYSTEM_PROMPT,
  buildActionSignature,
  parseBrowserAgentModelOutput,
} from './prompts';

export interface BrowserAgentBridge {
  captureViewport(options?: { tabId?: string; maxWidth?: number; format?: string; quality?: number }): Promise<BrowserCaptureResult>;
  extractText?(options?: { tabId?: string; maxChars?: number }): Promise<{ ok: boolean; text?: string; title?: string; url?: string }>;
  executeAction(action: BrowserAction, target: BrowserActionTarget): Promise<BrowserActionExecutionResult>;
}

export interface BrowserAgentStartParams {
  instruction: string;
  mode?: 'observe_only' | 'assisted';
  maxSteps?: number;
  maxDurationMs?: number;
  allowedDomains?: string[];
  preferredModelId?: string;
  allowCloud?: boolean;
  initialObservation?: BrowserCaptureResult;
  initialPageText?: string;
}

export interface BrowserAgentDependencies {
  getState: () => OpenJarvisState;
  executionControl: ExecutionControlManager;
  approvalEngine?: ApprovalExecutionEngine;
  onApprovalCreated?: (approvalId: string, run: BrowserAgentRun) => void;
  onRunUpdate?: (run: BrowserAgentRun) => void;
  modelCaller?: typeof generateJarvisReply;
  bridge?: BrowserAgentBridge;
}

export class BrowserAgentRunner {
  private readonly deps: BrowserAgentDependencies;
  private activeRun: BrowserAgentRun | null = null;
  private runHistory: BrowserAgentRun[] = [];
  private activeAbortController: AbortController | null = null;
  private activeOpId: string | null = null;

  constructor(deps: BrowserAgentDependencies) {
    this.deps = deps;
  }

  public getCurrentRun(): BrowserAgentRun | null {
    return this.activeRun ? this.cloneRun(this.activeRun) : null;
  }

  public getActiveRun(): BrowserAgentRun | null {
    return this.getCurrentRun();
  }

  public getHistory(): BrowserAgentRun[] {
    return this.runHistory.map((r) => this.cloneRun(r));
  }

  public getStatus(): {
    activeRun: BrowserAgentRun | null;
    history: BrowserAgentRun[];
    emergencyStopLocked: boolean;
  } {
    return {
      activeRun: this.getCurrentRun(),
      history: this.getHistory().slice(0, 20),
      emergencyStopLocked: this.deps.executionControl.isLocked(),
    };
  }

  private cloneRun(run: BrowserAgentRun): BrowserAgentRun {
    return {
      ...run,
      allowedDomains: [...run.allowedDomains],
      steps: run.steps.map((s) => ({ ...s, action: { ...s.action }, policy: { ...s.policy } })),
    };
  }

  private emitUpdate(): void {
    if (!this.activeRun) return;
    this.activeRun.updatedAt = new Date().toISOString();
    this.deps.onRunUpdate?.(this.cloneRun(this.activeRun));
  }

  private archiveRun(run: BrowserAgentRun): void {
    // Do NOT retain raw screenshots in long-lived history arrays
    const sanitized: BrowserAgentRun = {
      ...this.cloneRun(run),
      lastScreenshotDataUrl: undefined,
    };
    this.runHistory = [sanitized, ...this.runHistory.filter((r) => r.id !== sanitized.id)].slice(0, 25);
  }

  public cancel(reason = 'Cancelled by user.'): { ok: boolean; run: BrowserAgentRun | null } {
    if (this.activeOpId) {
      this.deps.executionControl.cancelOperation(this.activeOpId, reason);
      this.activeOpId = null;
    }
    if (this.activeAbortController && !this.activeAbortController.signal.aborted) {
      this.activeAbortController.abort(reason);
    }
    this.activeAbortController = null;
    if (this.activeRun && !['completed', 'cancelled', 'emergency_stopped', 'failed'].includes(this.activeRun.status)) {
      this.activeRun.status = this.deps.executionControl.isLocked() ? 'emergency_stopped' : 'cancelled';
      this.activeRun.error = reason;
      this.activeRun.completedAt = new Date().toISOString();
      this.activeRun.pendingApprovalId = undefined;
      this.activeRun.pendingAction = undefined;
      this.emitUpdate();
      this.archiveRun(this.activeRun);
      return { ok: true, run: this.getCurrentRun() };
    }
    return { ok: false, run: this.getCurrentRun() };
  }

  /**
   * Starts a bounded visual automation session.
   * Requires an explicit BrowserAgentBridge (Electron IPC bridge) OR caller-supplied initialObservation.
   * Never silently falls back to cloud providers.
   */
  public async start(
    params: BrowserAgentStartParams,
    bridgeOverride?: BrowserAgentBridge
  ): Promise<{ ok: boolean; run?: BrowserAgentRun; error?: string }> {
    if (this.deps.executionControl.isLocked()) {
      return { ok: false, error: 'Emergency stop is engaged. Confirm recovery before starting Browser Agent.' };
    }
    if (
      this.activeRun &&
      ['observing', 'thinking', 'executing', 'awaiting_approval'].includes(this.activeRun.status)
    ) {
      return { ok: false, error: 'A Browser Agent run is already active. Cancel or finish it first.' };
    }

    const instruction = String(params.instruction ?? '').trim();
    if (!instruction || instruction.length > 2000) {
      return { ok: false, error: 'Instruction must be 1..2000 characters.' };
    }

    const bridge = bridgeOverride ?? this.deps.bridge;
    if (!bridge) {
      return {
        ok: false,
        error: 'Native Electron browser automation bridge is unavailable in this runtime. Open Jarvis Desktop to run Browser Agent.',
      };
    }

    const state = this.deps.getState();
    const allowCloud = Boolean(params.allowCloud && state.routingConfig.cloudEnabled);
    const maxSteps = Math.max(1, Math.min(40, Math.floor(params.maxSteps ?? 15)));
    const maxDurationMs = Math.max(15_000, Math.min(600_000, Math.floor(params.maxDurationMs ?? 180_000)));
    const allowedDomains = Array.isArray(params.allowedDomains)
      ? params.allowedDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)
      : [];

    const runId = `bagent-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const opId = `op-${runId}`;
    const abortController = this.deps.executionControl.registerOperation({
      id: opId,
      kind: 'automation',
      label: `Browser Agent: ${instruction.slice(0, 60)}`,
    });
    this.activeAbortController = abortController;
    this.activeOpId = opId;

    const now = new Date().toISOString();
    const run: BrowserAgentRun = {
      id: runId,
      instruction,
      mode: params.mode === 'observe_only' ? 'observe_only' : 'assisted',
      status: 'observing',
      providerId: 'none',
      modelId: params.preferredModelId || state.routingConfig.activeLocalModelId || 'auto-vision',
      isLocal: !allowCloud,
      maxSteps,
      currentStep: 0,
      maxDurationMs,
      allowedDomains,
      startedAt: now,
      updatedAt: now,
      steps: [],
    };
    this.activeRun = run;
    this.emitUpdate();

    try {
      await this.runLoop(run, bridge, abortController.signal, {
        allowCloud,
        preferredModelId: params.preferredModelId,
        initialObservation: params.initialObservation,
        initialPageText: params.initialPageText,
      });
    } finally {
      if (this.activeOpId === opId && run.status !== 'awaiting_approval') {
        this.deps.executionControl.completeOperation(opId);
        this.activeOpId = null;
        this.activeAbortController = null;
      }
      if (
        ['completed', 'needs_input', 'max_steps_reached', 'cancelled', 'emergency_stopped', 'failed'].includes(
          run.status
        )
      ) {
        this.archiveRun(run);
      }
      this.emitUpdate();
    }

    return {
      ok: run.status === 'completed' || run.status === 'awaiting_approval' || run.status === 'needs_input',
      run: this.cloneRun(run),
      error: run.error,
    };
  }

  public async resumeAfterApproval(
    decision: 'approved' | 'rejected',
    bridgeOverride?: BrowserAgentBridge
  ): Promise<{ ok: boolean; run?: BrowserAgentRun; error?: string }> {
    const run = this.activeRun;
    if (!run || run.status !== 'awaiting_approval' || !run.pendingAction) {
      return { ok: false, error: 'No Browser Agent action is currently awaiting approval.' };
    }
    if (this.deps.executionControl.isLocked()) {
      run.status = 'emergency_stopped';
      run.error = 'Emergency stop is engaged; pending action aborted.';
      run.pendingAction = undefined;
      run.pendingApprovalId = undefined;
      this.archiveRun(run);
      this.emitUpdate();
      return { ok: false, error: run.error, run: this.cloneRun(run) };
    }

    const pendingAction = run.pendingAction;
    run.pendingAction = undefined;
    run.pendingApprovalId = undefined;

    if (decision === 'rejected') {
      run.status = 'cancelled';
      run.error = 'Pending action rejected by user.';
      run.completedAt = new Date().toISOString();
      if (this.activeOpId) {
        this.deps.executionControl.completeOperation(this.activeOpId);
        this.activeOpId = null;
      }
      this.archiveRun(run);
      this.emitUpdate();
      return { ok: true, run: this.cloneRun(run) };
    }

    const bridge = bridgeOverride ?? this.deps.bridge;
    if (!bridge) {
      run.status = 'failed';
      run.error = 'Browser bridge unavailable when resuming approved action.';
      this.archiveRun(run);
      this.emitUpdate();
      return { ok: false, error: run.error };
    }

    const obs = await bridge.captureViewport({ maxWidth: 1280 });
    if (!obs.ok) {
      run.status = 'failed';
      run.error = obs.error || 'Unable to verify target tab before executing approved action.';
      this.archiveRun(run);
      this.emitUpdate();
      return { ok: false, error: run.error };
    }

    run.status = 'executing';
    this.emitUpdate();
    const execResult = await bridge.executeAction(pendingAction, {
      tabId: obs.tabId || '',
      expectedOrigin: obs.origin,
      expectedNavigationRevision: obs.navigationRevision,
    });

    const lastStep = run.steps[run.steps.length - 1];
    if (lastStep) {
      lastStep.result = execResult;
    }
    if (!execResult.ok) {
      run.status = execResult.errorCode === 'emergency_stop' ? 'emergency_stopped' : 'failed';
      run.error = execResult.error || 'Approved action failed.';
      run.completedAt = new Date().toISOString();
      this.archiveRun(run);
      this.emitUpdate();
      return { ok: false, run: this.cloneRun(run), error: run.error };
    }

    // Continue bounded loop after approved action succeeds
    const abortSignal = this.activeAbortController?.signal ?? new AbortController().signal;
    await this.runLoop(run, bridge, abortSignal, {
      allowCloud: !run.isLocal,
      preferredModelId: run.modelId !== 'auto-vision' ? run.modelId : undefined,
    });

    if (['completed', 'cancelled', 'emergency_stopped', 'failed'].includes(run.status)) {
      if (this.activeOpId) {
        this.deps.executionControl.completeOperation(this.activeOpId);
        this.activeOpId = null;
      }
      this.archiveRun(run);
    }
    this.emitUpdate();
    const finalStatus = String(run.status);
    return { ok: finalStatus !== 'failed', run: this.cloneRun(run), error: run.error };
  }

  private async runLoop(
    run: BrowserAgentRun,
    bridge: BrowserAgentBridge,
    signal: AbortSignal,
    opts: {
      allowCloud: boolean;
      preferredModelId?: string;
      initialObservation?: BrowserCaptureResult;
      initialPageText?: string;
    }
  ): Promise<void> {
    const modelCaller = this.deps.modelCaller ?? generateJarvisReply;
    const deadlineMs = Date.parse(run.startedAt) + run.maxDurationMs;
    let consecutiveFailures = 0;
    let stagnantFrames = 0;
    const recentSignatures: string[] = [];
    let lastHash = '';

    while (run.currentStep < run.maxSteps) {
      if (signal.aborted || this.deps.executionControl.isLocked()) {
        run.status = this.deps.executionControl.isLocked() ? 'emergency_stopped' : 'cancelled';
        run.error = this.deps.executionControl.isLocked()
          ? 'Emergency stop engaged.'
          : 'Run cancelled by user.';
        run.completedAt = new Date().toISOString();
        return;
      }

      if (Date.now() > deadlineMs) {
        run.status = 'failed';
        run.error = `Execution timed out after ${Math.round(run.maxDurationMs / 1000)}s.`;
        run.completedAt = new Date().toISOString();
        return;
      }

      run.status = 'observing';
      this.emitUpdate();

      const obs =
        run.currentStep === 0 && opts.initialObservation?.ok
          ? opts.initialObservation
          : await bridge.captureViewport({ maxWidth: 1280 });

      if (!obs.ok || !obs.base64) {
        consecutiveFailures += 1;
        run.error = obs.error || 'Failed to capture browser viewport screenshot.';
        if (consecutiveFailures >= 3) {
          run.status = 'failed';
          run.completedAt = new Date().toISOString();
          return;
        }
        continue;
      }

      run.lastScreenshotDataUrl = obs.dataUrl;
      run.lastUrl = obs.url;
      run.lastTitle = obs.title;

      const currentHash = obs.sha256Hash || crypto.createHash('sha256').update(obs.base64).digest('hex');
      if (lastHash && currentHash === lastHash) {
        stagnantFrames += 1;
      } else {
        stagnantFrames = 0;
      }
      lastHash = currentHash;

      let pageTextSnippet = opts.initialPageText || '';
      if (!pageTextSnippet && bridge.extractText) {
        try {
          const ext = await bridge.extractText({ tabId: obs.tabId, maxChars: 4000 });
          if (ext.ok && ext.text) pageTextSnippet = ext.text;
        } catch {
          // continue visually if read-only DOM text extraction fails
        }
      }
      const safePageText = pageTextSnippet ? redactSensitivePageText(pageTextSnippet).text : '';

      const fencedContext = fenceUntrustedBrowserContext({
        url: obs.url || '',
        title: obs.title || '',
        text: safePageText,
        scope: 'page',
        capturedAt: obs.capturedAt || new Date().toISOString(),
        truncated: safePageText.length >= 4000,
      });

      const historySummary = run.steps
        .slice(-6)
        .map(
          (s) =>
            `Step ${s.stepNumber}: ${s.action.kind}${s.action.reason ? ` (${s.action.reason})` : ''} -> ${
              s.result ? (s.result.ok ? 'OK' : `FAIL: ${s.result.error || s.result.errorCode}`) : 'PENDING'
            }`
        )
        .join('\n');

      const prompt = [
        `USER INSTRUCTION: ${run.instruction}`,
        `CURRENT STEP: ${run.currentStep + 1} / ${run.maxSteps}`,
        `CURRENT TAB: id=${obs.tabId || 'active'} url=${obs.url || 'unknown'} title=${obs.title || 'unknown'}`,
        obs.sensitiveInputFocused
          ? 'SECURITY NOTICE: A password or payment input field is currently focused. Do NOT output a type action; respond with ask_user so the user can enter credentials manually.'
          : '',
        historySummary ? `RECENT ACTIONS:\n${historySummary}` : '',
        'Choose the single next JSON action based on the current screenshot and instruction.',
      ]
        .filter(Boolean)
        .join('\n\n');

      run.status = 'thinking';
      run.currentStep += 1;
      this.emitUpdate();

      const liveState = this.deps.getState();
      const effectiveState: OpenJarvisState = opts.allowCloud
        ? liveState
        : {
            ...liveState,
            routingConfig: {
              ...liveState.routingConfig,
              cloudEnabled: false,
            },
          };

      const aiRes = await modelCaller({
        state: effectiveState,
        prompt,
        extraContext: [fencedContext],
        imageBase64: obs.base64,
        imageMimeType: obs.mimeType || 'image/jpeg',
        preferredModelId: opts.preferredModelId,
        allowCloudFallback: false, // STRICT: never silently fall back to cloud for screenshots
        systemInstructionOverride: BROWSER_AGENT_SYSTEM_PROMPT,
        signal,
        timeoutMs: 45_000,
      });

      if (signal.aborted || this.deps.executionControl.isLocked()) {
        run.status = this.deps.executionControl.isLocked() ? 'emergency_stopped' : 'cancelled';
        run.error = 'Aborted during vision inference.';
        run.completedAt = new Date().toISOString();
        return;
      }

      if (!aiRes.ok) {
        run.status = 'failed';
        run.error = aiRes.error || 'Vision model inference failed.';
        run.completedAt = new Date().toISOString();
        return;
      }

      run.providerId = aiRes.providerId;
      run.modelId = aiRes.actualModelId || aiRes.requestedModelId;
      run.isLocal = aiRes.providerId === 'ollama';

      const parsed = parseBrowserAgentModelOutput(aiRes.text);
      if (!parsed.ok) {
        consecutiveFailures += 1;
        run.steps.push({
          stepNumber: run.currentStep,
          timestamp: new Date().toISOString(),
          action: { kind: 'abort', reason: parsed.error },
          policy: {
            allowed: false,
            requiresApproval: false,
            level: 0,
            riskLevel: 'READ_ONLY',
            toolAction: 'browser_observe',
            reason: parsed.error,
            preview: 'Invalid JSON action output',
          },
          modelProvider: aiRes.providerId,
          modelId: aiRes.actualModelId,
          latencyMs: aiRes.latencyMs,
          error: parsed.error,
        });
        if (consecutiveFailures >= 3) {
          run.status = 'failed';
          run.error = `Model produced invalid actions 3 times: ${parsed.error}`;
          run.completedAt = new Date().toISOString();
          return;
        }
        continue;
      }

      const action = parsed.action;
      if (action.x !== undefined && action.y !== undefined) {
        run.lastTargetCoords = { x: action.x, y: action.y };
      }

      // Loop / stagnation detection
      const signature = buildActionSignature(action);
      const repeats = recentSignatures.filter((sig) => sig === signature).length;
      recentSignatures.push(signature);
      if (recentSignatures.length > 6) recentSignatures.shift();
      if (
        action.kind !== 'done' &&
        action.kind !== 'ask_user' &&
        action.kind !== 'abort' &&
        (stagnantFrames >= 3 || repeats >= 3)
      ) {
        run.status = 'failed';
        run.terminationReason = 'loop_detected';
        run.error =
          'Loop/stagnation detected (identical frames or repeated action). Stopped safely to prevent infinite execution.';
        run.completedAt = new Date().toISOString();
        return;
      }

      // Deterministic backend L0-L3 policy evaluation (NEVER trusts the model)
      const policy = evaluateBrowserActionPolicy({
        action,
        currentUrl: obs.url,
        pageTitle: obs.title,
        pageTextSnippet: safePageText,
        userInstruction: run.instruction,
        allowedDomains: run.allowedDomains,
        mode: run.mode,
        sensitiveInputFocused: obs.sensitiveInputFocused,
      });

      const step: BrowserAgentStep = {
        stepNumber: run.currentStep,
        timestamp: new Date().toISOString(),
        action,
        policy,
        modelProvider: aiRes.providerId,
        modelId: aiRes.actualModelId,
        latencyMs: aiRes.latencyMs,
        frameHashBefore: currentHash,
      };
      run.steps.push(step);

      if (action.extractedData) {
        run.extractedData = action.extractedData;
      }

      // Handle terminal model transitions with exact semantics (M1)
      if (action.kind === 'done') {
        run.status = 'completed';
        run.terminationReason = 'done';
        run.summary = action.finalSummary || action.reason || 'Task completed.';
        run.completedAt = new Date().toISOString();
        return;
      }
      if (action.kind === 'ask_user') {
        run.status = 'needs_input';
        run.terminationReason = 'ask_user';
        run.summary = action.reason || 'Paused for user input.';
        run.completedAt = new Date().toISOString();
        return;
      }
      if (action.kind === 'abort') {
        run.status = 'failed';
        run.terminationReason = 'error';
        run.error = action.reason || 'Agent aborted task.';
        run.completedAt = new Date().toISOString();
        return;
      }

      // Blocked by deterministic policy
      if (!policy.allowed) {
        run.status = 'failed';
        run.terminationReason = 'error';
        run.error = policy.reason;
        run.completedAt = new Date().toISOString();
        return;
      }

      // Pause for explicit Level 2 / Level 3 approval
      if (policy.requiresApproval) {
        run.status = 'awaiting_approval';
        run.pendingAction = action;
        if (this.deps.approvalEngine) {
          const approval = this.deps.approvalEngine.createApproval({
            title: `Browser Agent L${policy.level}: ${action.kind}`,
            action: policy.toolAction,
            target: obs.url || 'integrated-browser',
            source: 'Browser Agent',
            agentName: 'Browser Agent',
            level: policy.level === 3 ? 3 : 2,
            riskLevel: policy.riskLevel,
            preview: policy.preview,
            payload: { runId: run.id, action, url: obs.url },
          });
          run.pendingApprovalId = approval.id;
          this.deps.onApprovalCreated?.(approval.id, this.cloneRun(run));
        }
        this.emitUpdate();
        return;
      }

      // Execute safe L0/L1 action
      if (action.kind === 'observe' || action.kind === 'extract') {
        step.result = { ok: true, action: action.kind, tabId: obs.tabId, url: obs.url };
        consecutiveFailures = 0;
        continue;
      }

      run.status = 'executing';
      this.emitUpdate();

      const execResult = await bridge.executeAction(action, {
        tabId: obs.tabId || '',
        expectedOrigin: obs.origin,
        expectedNavigationRevision: obs.navigationRevision,
      });
      step.result = execResult;

      if (!execResult.ok) {
        consecutiveFailures += 1;
        step.error = execResult.error;
        step.verifiedProgress = false;
        if (execResult.errorCode === 'emergency_stop') {
          run.status = 'emergency_stopped';
          run.terminationReason = 'emergency_stop';
          run.error = execResult.error || 'Emergency stop engaged.';
          run.completedAt = new Date().toISOString();
          return;
        }
        if (execResult.errorCode === 'stale_target') {
          run.status = 'failed';
          run.terminationReason = 'stale_target';
          run.error = execResult.error || 'Target navigation changed before action executed.';
          run.completedAt = new Date().toISOString();
          return;
        }
        if (consecutiveFailures >= 3) {
          run.status = 'failed';
          run.terminationReason = 'error';
          run.error = execResult.error || 'Action failed repeatedly.';
          run.completedAt = new Date().toISOString();
          return;
        }
      } else {
        consecutiveFailures = 0;
        // Post-action frame verification (M1): capture hash after action when available
        try {
          const postObs = await bridge.captureViewport({ maxWidth: 1280, format: 'jpeg', quality: 75 });
          if (postObs.ok && postObs.sha256Hash) {
            step.frameHashAfter = postObs.sha256Hash;
            step.verifiedProgress = Boolean(currentHash ? postObs.sha256Hash !== currentHash : true);
            if (!step.verifiedProgress) {
              stagnantFrames += 1;
            }
          }
        } catch {
          step.verifiedProgress = undefined;
        }
      }
    }

    run.status = 'max_steps_reached';
    run.terminationReason = 'max_steps';
    run.summary = run.summary || `Reached step limit (${run.maxSteps}/${run.maxSteps}) without completing task.`;
    run.completedAt = new Date().toISOString();
  }
}
