import crypto from 'node:crypto';
import type {
  AgentProfile,
  OpenJarvisState,
  PermissionLevel,
  ToolCatalogEntry,
  ToolExecutionRecord,
  ToolExecutionResult,
  ToolExecutionResultStatus,
} from '../../src/shared/types';
import { isPlainObject } from '../config/config-schema';
import { detectPromptInjection, fenceUntrustedContent } from '../research/security';
import type { ApprovalExecutionEngine } from '../security/approvals';
import type { ExecutionControlManager } from '../security/execution-control';
import {
  evaluatePermission,
  getToolDeclaration,
  isRegisteredCanonicalTool,
  listCanonicalTools,
  resolveLivePrincipal,
  type AuthorizationPrincipal,
} from '../security/permissions';
import { hasForbiddenKeys, validateIdentifier } from '../security/validation';
import type { LocalStore } from '../store';
import type { OrchestratorPersistence } from './persistence';

export const NON_IDEMPOTENT_TOOLS = new Set<string>(
  listCanonicalTools()
    .filter((d) => !d.idempotent)
    .map((d) => d.action)
);

export function isToolIdempotent(tool: string): boolean {
  const decl = getToolDeclaration(tool);
  return decl ? decl.idempotent : false;
}

export interface ToolHandlerContext {
  tool: string;
  args: Record<string, unknown>;
  agent: AgentProfile;
  principal: AuthorizationPrincipal;
  signal: AbortSignal;
  taskId: string;
  stepId: string;
}

export interface ToolHandlerResult {
  ok: boolean;
  output: string;
  outputData?: unknown;
  errorCode?: string;
  untrusted?: boolean;
  sourceRef?: string;
  unsupported?: boolean;
  cancelled?: boolean;
  uncertain?: boolean;
  error?: string;
}

export type ToolHandler = (ctx: ToolHandlerContext) => Promise<ToolHandlerResult>;

export function validateToolArgs(
  tool: string,
  rawArgs: unknown
): { ok: true; args: Record<string, unknown>; summary: string } | { ok: false; error: string } {
  if (rawArgs === undefined || rawArgs === null) {
    rawArgs = {};
  }
  if (!isPlainObject(rawArgs)) {
    return { ok: false, error: `Arguments for tool "${tool}" must be a plain object.` };
  }
  for (const key of Object.keys(rawArgs)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return { ok: false, error: `Disallowed prototype property "${key}" in tool arguments.` };
    }
  }

  const decl = getToolDeclaration(tool);
  if (decl) {
    const unexpectedErr = hasForbiddenKeys(rawArgs, new Set(decl.allowedArgKeys));
    if (unexpectedErr) {
      return { ok: false, error: `Invalid arguments for "${tool}": ${unexpectedErr}` };
    }
  }

  switch (tool) {
    case 'read_system':
    case 'read_system_metrics':
    case 'update_config':
    case 'external_integration':
    case 'decide_approval':
    case 'engage_emergency_stop':
    case 'run_agent': {
      return { ok: true, args: {}, summary: 'no-args' };
    }
    case 'printer_telemetry': {
      if (rawArgs.printerId !== undefined) {
        const idCheck = validateIdentifier(rawArgs.printerId, 'printerId');
        if (!idCheck.ok) {
          return { ok: false, error: idCheck.error };
        }
        return {
          ok: true,
          args: { printerId: idCheck.value },
          summary: `printerId="${idCheck.value}"`,
        };
      }
      return { ok: true, args: {}, summary: 'all paired printers telemetry' };
    }
    case 'printer_emergency_stop': {
      const idCheck = validateIdentifier(rawArgs.printerId, 'printerId');
      if (!idCheck.ok) {
        return { ok: false, error: `printer_emergency_stop requires valid printerId: ${idCheck.error}` };
      }
      return {
        ok: true,
        args: { printerId: idCheck.value },
        summary: `printerId="${idCheck.value}"`,
      };
    }
    case 'retrieve_memory': {
      const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim() : '';
      if (!query || query.length > 500) {
        return { ok: false, error: 'retrieve_memory requires a non-empty query string (<= 500 chars).' };
      }
      const limit =
        rawArgs.limit === undefined
          ? 5
          : typeof rawArgs.limit === 'number' &&
              Number.isInteger(rawArgs.limit) &&
              rawArgs.limit >= 1 &&
              rawArgs.limit <= 15
            ? rawArgs.limit
            : null;
      if (limit === null) {
        return { ok: false, error: 'retrieve_memory limit must be an integer between 1 and 15.' };
      }
      let projectKey: string | undefined;
      if (rawArgs.projectKey !== undefined) {
        if (typeof rawArgs.projectKey !== 'string' || rawArgs.projectKey.trim().length > 120) {
          return { ok: false, error: 'retrieve_memory projectKey must be a string <= 120 chars.' };
        }
        projectKey = rawArgs.projectKey.trim() || undefined;
      }
      return {
        ok: true,
        args: { query, limit, ...(projectKey ? { projectKey } : {}) },
        summary: `query="${query.slice(0, 60)}"`,
      };
    }
    case 'web_research': {
      const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim() : '';
      if (!query || query.length > 400) {
        return { ok: false, error: 'web_research requires a non-empty query string (<= 400 chars).' };
      }
      const maxSources =
        rawArgs.maxSources === undefined
          ? 3
          : typeof rawArgs.maxSources === 'number' &&
              Number.isInteger(rawArgs.maxSources) &&
              rawArgs.maxSources >= 1 &&
              rawArgs.maxSources <= 6
            ? rawArgs.maxSources
            : null;
      if (maxSources === null) {
        return { ok: false, error: 'web_research maxSources must be an integer between 1 and 6.' };
      }
      return {
        ok: true,
        args: { query, maxSources },
        summary: `query="${query.slice(0, 60)}"`,
      };
    }
    case 'notify_local': {
      const title = typeof rawArgs.title === 'string' ? rawArgs.title.trim() : '';
      const message = typeof rawArgs.message === 'string' ? rawArgs.message.trim() : '';
      if (!title || title.length > 160 || !message || message.length > 500) {
        return { ok: false, error: 'notify_local requires non-empty title (<=160) and message (<=500).' };
      }
      return { ok: true, args: { title, message }, summary: `title="${title.slice(0, 50)}"` };
    }
    case 'create_task': {
      const title = typeof rawArgs.title === 'string' ? rawArgs.title.trim() : '';
      if (!title || title.length > 200) {
        return { ok: false, error: 'create_task requires a non-empty title (<= 200 chars).' };
      }
      const priority =
        rawArgs.priority === undefined
          ? 'medium'
          : rawArgs.priority === 'high' || rawArgs.priority === 'medium' || rawArgs.priority === 'low'
            ? rawArgs.priority
            : null;
      if (!priority) {
        return { ok: false, error: 'create_task priority must be high, medium, or low.' };
      }
      let category: string | undefined;
      if (rawArgs.category !== undefined) {
        if (typeof rawArgs.category !== 'string' || !rawArgs.category.trim() || rawArgs.category.trim().length > 60) {
          return { ok: false, error: 'create_task category must be 1..60 chars.' };
        }
        category = rawArgs.category.trim();
      }
      let dueAt: string | undefined;
      if (rawArgs.dueAt !== undefined) {
        if (typeof rawArgs.dueAt !== 'string' || rawArgs.dueAt.trim().length > 64) {
          return { ok: false, error: 'create_task dueAt must be a bounded string (<=64).' };
        }
        dueAt = rawArgs.dueAt.trim() || undefined;
      }
      return {
        ok: true,
        args: {
          title,
          priority,
          ...(category ? { category } : {}),
          ...(dueAt ? { dueAt } : {}),
        },
        summary: `task="${title.slice(0, 60)}"`,
      };
    }
    case 'create_note':
    case 'create_document': {
      const title = typeof rawArgs.title === 'string' ? rawArgs.title.trim() : '';
      const content = typeof rawArgs.content === 'string' ? rawArgs.content.trim() : '';
      if (!title || title.length > 160 || !content || content.length > 10_000) {
        return { ok: false, error: `${tool} requires non-empty title (<=160) and content (<=10000).` };
      }
      return { ok: true, args: { title, content }, summary: `title="${title.slice(0, 60)}"` };
    }
    case 'memory_save': {
      const name = typeof rawArgs.name === 'string' ? rawArgs.name.trim() : '';
      const description = typeof rawArgs.description === 'string' ? rawArgs.description.trim() : '';
      if (!name || name.length > 160 || !description || description.length > 2000) {
        return { ok: false, error: 'memory_save requires non-empty name (<=160) and description (<=2000).' };
      }
      if (rawArgs.privacy === 'sensitive') {
        return { ok: false, error: 'memory_save cannot auto-persist sensitive secrets during orchestrated runs.' };
      }
      let projectKey = 'jarvis-orchestrator';
      if (rawArgs.projectKey !== undefined) {
        if (typeof rawArgs.projectKey !== 'string' || rawArgs.projectKey.trim().length > 120) {
          return { ok: false, error: 'memory_save projectKey must be a string <= 120 chars.' };
        }
        projectKey = rawArgs.projectKey.trim() || projectKey;
      }
      const allowedKinds = new Set(['semantic', 'working', 'project', 'preference', 'episodic']);
      const memoryKind =
        rawArgs.memoryKind === undefined
          ? 'project'
          : typeof rawArgs.memoryKind === 'string' && allowedKinds.has(rawArgs.memoryKind)
            ? rawArgs.memoryKind
            : null;
      if (!memoryKind) {
        return { ok: false, error: 'memory_save memoryKind is invalid.' };
      }
      let tags: string[] = ['agent-saved'];
      if (rawArgs.tags !== undefined) {
        if (!Array.isArray(rawArgs.tags) || rawArgs.tags.length > 12 || !rawArgs.tags.every((t) => typeof t === 'string' && t.trim().length <= 40)) {
          return { ok: false, error: 'memory_save tags must be up to 12 short strings.' };
        }
        tags = rawArgs.tags.map((t) => t.trim()).filter(Boolean);
      }
      return {
        ok: true,
        args: { name, description, projectKey, memoryKind, tags },
        summary: `memory="${name.slice(0, 60)}"`,
      };
    }
    case 'run_automation': {
      const idCheck = validateIdentifier(rawArgs.workflowId, 'workflowId');
      if (!idCheck.ok) {
        return { ok: false, error: `run_automation requires a valid workflowId: ${idCheck.error}` };
      }
      const action =
        rawArgs.action === undefined
          ? 'start'
          : rawArgs.action === 'start' || rawArgs.action === 'cancel'
            ? rawArgs.action
            : null;
      if (!action) {
        return { ok: false, error: 'run_automation action must be "start" or "cancel".' };
      }
      return {
        ok: true,
        args: { workflowId: idCheck.value, action },
        summary: `workflowId="${idCheck.value}" (${action})`,
      };
    }
    case 'system_optimize': {
      const actionId = typeof rawArgs.actionId === 'string' ? rawArgs.actionId.trim() : '';
      const allowed = new Set([
        'unload_idle_vram',
        'clean_temp_backups',
        'pause_background_routines',
        'trim_runtime_memory',
        'flush_dns',
      ]);
      if (!allowed.has(actionId)) {
        return { ok: false, error: 'system_optimize requires a valid allowed optimizer actionId.' };
      }
      return { ok: true, args: { actionId }, summary: `actionId="${actionId}"` };
    }
    case 'printer_command': {
      const printerCheck = validateIdentifier(rawArgs.printerId, 'printerId');
      if (!printerCheck.ok || !isPlainObject(rawArgs.command)) {
        return { ok: false, error: 'printer_command requires valid printerId and a structured command object.' };
      }
      for (const ck of Object.keys(rawArgs.command)) {
        if (ck === '__proto__' || ck === 'constructor' || ck === 'prototype') {
          return { ok: false, error: `Disallowed prototype property "${ck}" in printer command.` };
        }
      }
      const cmdType = typeof rawArgs.command.type === 'string' ? rawArgs.command.type.trim() : '';
      if (!cmdType) {
        return { ok: false, error: 'printer_command.command.type must be a non-empty string.' };
      }
      return {
        ok: true,
        args: { printerId: printerCheck.value, command: rawArgs.command },
        summary: `printerId="${printerCheck.value}", type="${cmdType}"`,
      };
    }
    case 'send_email': {
      const to = typeof rawArgs.to === 'string' ? rawArgs.to.trim() : '';
      const subject = typeof rawArgs.subject === 'string' ? rawArgs.subject.trim() : '';
      const body = typeof rawArgs.body === 'string' ? rawArgs.body.trim() : '';
      if (!to || to.length > 240 || !subject || subject.length > 240 || !body || body.length > 10_000) {
        return { ok: false, error: 'send_email requires non-empty to, subject, and body.' };
      }
      return { ok: true, args: { to, subject, body }, summary: `to="${to}"` };
    }
    case 'send_message': {
      const channel = typeof rawArgs.channel === 'string' ? rawArgs.channel.trim() : '';
      const recipient = typeof rawArgs.recipient === 'string' ? rawArgs.recipient.trim() : '';
      const text = typeof rawArgs.text === 'string' ? rawArgs.text.trim() : '';
      if (!channel || !recipient || !text || text.length > 4000) {
        return { ok: false, error: 'send_message requires non-empty channel, recipient, and text.' };
      }
      return { ok: true, args: { channel, recipient, text }, summary: `channel="${channel}"` };
    }
    case 'install_software': {
      const packageId = typeof rawArgs.packageId === 'string' ? rawArgs.packageId.trim() : '';
      if (!packageId || !/^[A-Za-z0-9._:@/-]+$/.test(packageId)) {
        return { ok: false, error: 'install_software requires a valid packageId.' };
      }
      const source = typeof rawArgs.source === 'string' ? rawArgs.source.trim().slice(0, 60) : undefined;
      return {
        ok: true,
        args: { packageId, ...(source ? { source } : {}) },
        summary: `packageId="${packageId}"`,
      };
    }
    case 'bulk_delete': {
      const targetScope = typeof rawArgs.targetScope === 'string' ? rawArgs.targetScope.trim() : '';
      if (!targetScope || !Array.isArray(rawArgs.itemIds) || rawArgs.itemIds.length === 0) {
        return { ok: false, error: 'bulk_delete requires targetScope and non-empty itemIds array.' };
      }
      if (!rawArgs.itemIds.every((id) => typeof id === 'string' && id.trim().length > 0)) {
        return { ok: false, error: 'bulk_delete itemIds must be non-empty strings.' };
      }
      return {
        ok: true,
        args: { targetScope, itemIds: rawArgs.itemIds },
        summary: `scope="${targetScope}", count=${rawArgs.itemIds.length}`,
      };
    }
    case 'financial_transaction': {
      const currency = typeof rawArgs.currency === 'string' ? rawArgs.currency.trim() : '';
      const recipient = typeof rawArgs.recipient === 'string' ? rawArgs.recipient.trim() : '';
      const amount = rawArgs.amount;
      if (!currency || !recipient || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
        return { ok: false, error: 'financial_transaction requires currency, positive amount, and recipient.' };
      }
      return {
        ok: true,
        args: { currency, amount, recipient },
        summary: `${amount} ${currency} -> ${recipient}`,
      };
    }
    default: {
      // Dynamic MCP tools validate primitive/bounded JSON arguments strictly against allowedArgKeys (checked above)
      for (const [k, v] of Object.entries(rawArgs)) {
        if (
          v !== null &&
          typeof v !== 'string' &&
          typeof v !== 'number' &&
          typeof v !== 'boolean'
        ) {
          return {
            ok: false,
            error: `Argument "${k}" for "${tool}" must be a primitive JSON value.`,
          };
        }
        if (typeof v === 'string' && v.length > 4000) {
          return { ok: false, error: `Argument "${k}" for "${tool}" exceeds 4000 chars.` };
        }
      }
      return {
        ok: true,
        args: { ...rawArgs },
        summary: Object.keys(rawArgs).slice(0, 4).join(', ') || 'no-args',
      };
    }
  }
}

/**
 * Computes the strict effective permission ceiling inherited through a delegation chain.
 * A delegated sub-agent can never escalate above its parent/originating agent or system ceiling.
 */
export function computeInheritedAgentMaxLevel(
  agentChain: ReadonlyArray<Pick<AgentProfile, 'maxPermissionLevel'>>,
  systemMaxLevel: PermissionLevel = 3
): PermissionLevel {
  let effective: number = systemMaxLevel;
  for (const agent of agentChain) {
    effective = Math.min(effective, agent.maxPermissionLevel);
  }
  return Math.max(0, Math.min(3, effective)) as PermissionLevel;
}

export interface ToolRunnerExecuteOutput {
  record: ToolExecutionRecord;
  executionResult: ToolExecutionResult;
  fencedOutput: string;
  approvalId?: string;
  approvalDigest?: string;
  approvalAction?: string;
  approvalTarget?: string;
  blocked: boolean;
  unsupported: boolean;
  cancelled: boolean;
  uncertain: boolean;
}

/**
 * Canonical, security-enforced tool runner for orchestrated agents.
 * - Uses canonical TOOL_REGISTRY (and dynamically registered MCP tools) via permissions.ts
 * - Validates arguments strictly before dispatching handlers
 * - Tracks execution ledger & idempotency in SQLite (blocks duplicate non-idempotent replays)
 * - Returns unified ToolExecutionResult alongside backward-compatible ToolExecutionRecord
 * - Never fakes execution for unsupported actions
 * - Wraps untrusted external tool outputs in <untrusted_source_data> fences and detects injections
 */
export class ToolExecutionRunner {
  private readonly store: LocalStore;
  private readonly control: ExecutionControlManager;
  private readonly approvals: ApprovalExecutionEngine;
  private readonly isExternalAuthorized: () => boolean;
  private readonly persistence?: OrchestratorPersistence;
  private readonly handlers = new Map<string, ToolHandler>();

  constructor(options: {
    store: LocalStore;
    control: ExecutionControlManager;
    approvals: ApprovalExecutionEngine;
    isExternalAuthorized: () => boolean;
    persistence?: OrchestratorPersistence;
  }) {
    this.store = options.store;
    this.control = options.control;
    this.approvals = options.approvals;
    this.isExternalAuthorized = options.isExternalAuthorized;
    this.persistence = options.persistence;
  }

  public registerHandler(toolName: string, handler: ToolHandler): void {
    this.handlers.set(toolName, handler);
  }

  public unregisterHandler(toolName: string): boolean {
    return this.handlers.delete(toolName);
  }

  public unregisterHandlersByPrefix(prefix: string): number {
    let removed = 0;
    for (const key of Array.from(this.handlers.keys())) {
      if (key.startsWith(prefix)) {
        this.handlers.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public hasHandler(toolName: string): boolean {
    return this.handlers.has(toolName);
  }

  public listRegisteredHandlers(): string[] {
    return Array.from(this.handlers.keys()).sort();
  }

  public getToolCatalog(state?: Pick<OpenJarvisState, 'permissionRules'>): ToolCatalogEntry[] {
    const extAuthorized = this.isExternalAuthorized();
    const rules = state?.permissionRules ?? this.store.getState().permissionRules;

    return listCanonicalTools().map((decl) => {
      const rule = rules.find(
        (r) => r.action === (decl.ruleAction ?? decl.action) || r.action === decl.action
      );
      const effectiveLevel = Math.max(
        decl.requiredLevel,
        rule ? rule.level : 0
      ) as PermissionLevel;
      const requiresApproval =
        decl.action !== 'printer_emergency_stop' &&
        decl.action !== 'engage_emergency_stop' &&
        (decl.requiresApproval ||
          decl.riskLevel === 'HIGH' ||
          decl.riskLevel === 'CRITICAL' ||
          (effectiveLevel >= 2 &&
            decl.action !== 'update_config' &&
            decl.action !== 'decide_approval' &&
            decl.action !== 'external_integration'));

      const hasLiveHandler =
        this.handlers.has(decl.action) ||
        decl.executionKind === 'governance' ||
        decl.executionKind === 'safety' ||
        decl.executionKind === 'orchestrator';

      let status: ToolCatalogEntry['status'];
      let available = true;
      let unsupportedReason = decl.unsupportedReason;

      if (decl.executionKind === 'external-unsupported' || !hasLiveHandler) {
        status = 'unsupported';
        available = false;
        unsupportedReason =
          unsupportedReason ??
          `Tool "${decl.action}" has no registered live executor in this workspace.`;
      } else if (decl.requiresExternalAuth && !extAuthorized) {
        status = 'unavailable';
        available = false;
        unsupportedReason = `External integrations are disabled in Settings (${decl.action} requires explicit authorization).`;
      } else if (requiresApproval) {
        status = 'approval-required';
      } else {
        status = 'ready';
      }

      return {
        id: decl.action,
        category: decl.category,
        description: decl.description,
        riskLevel: decl.riskLevel,
        requiredLevel: effectiveLevel,
        requiresApproval,
        requiresExternalAuth: Boolean(decl.requiresExternalAuth),
        ownerOrDesktopOnly: Boolean(decl.ownerOrDesktopOnly),
        idempotent: decl.idempotent,
        supportsCancellation: decl.supportsCancellation,
        executionKind: decl.executionKind,
        status,
        available,
        argSchemaSummary: decl.argSchemaSummary,
        allowedArgKeys: [...decl.allowedArgKeys],
        ...(unsupportedReason ? { unsupportedReason } : {}),
        ...(decl.mcpServerId ? { mcpServerId: decl.mcpServerId } : {}),
      };
    });
  }

  private buildExecutionResult(params: {
    executionId: string;
    toolId: string;
    status: ToolExecutionResultStatus;
    startedAt: string;
    completedAt: string;
    durationMs: number;
    output?: unknown;
    outputText: string;
    errorCode?: string;
    errorDescription?: string;
    approvalId?: string;
    uncertainReason?: string;
    idempotencyKey?: string;
  }): ToolExecutionResult {
    return {
      executionId: params.executionId,
      toolId: params.toolId,
      status: params.status,
      startedAt: params.startedAt,
      completedAt: params.completedAt,
      durationMs: params.durationMs,
      ...(params.output !== undefined ? { output: params.output } : {}),
      outputText: params.outputText,
      ...(params.errorCode ? { errorCode: params.errorCode } : {}),
      ...(params.errorDescription ? { errorDescription: params.errorDescription } : {}),
      ...(params.approvalId ? { approvalId: params.approvalId } : {}),
      ...(params.status === 'uncertain' || params.uncertainReason
        ? {
            uncertain: {
              uncertain: true,
              reason: params.uncertainReason || params.errorDescription || 'Uncertain execution outcome.',
              idempotencyKey: params.idempotencyKey,
              recoverable: false,
            },
          }
        : {}),
    };
  }

  private persistLedger(params: {
    idempotencyKey: string;
    taskId: string;
    stepId: string;
    agentId: string;
    idempotent: boolean;
    approvalId?: string;
    result: ToolExecutionResult;
  }): void {
    if (!this.persistence) return;
    try {
      this.persistence.recordToolExecution(params);
    } catch {
      // Ledger write failure should not crash error cleanup, though SQLite normally succeeds atomically
    }
  }

  public async execute(params: {
    taskId: string;
    stepId: string;
    tool: string;
    args?: unknown;
    principal: AuthorizationPrincipal;
    agent: AgentProfile;
    delegationChain?: AgentProfile[];
    signal: AbortSignal;
    targetLabel?: string;
    toolIndex?: number;
    idempotencyKey?: string;
  }): Promise<ToolRunnerExecuteOutput> {
    const startedMs = Date.now();
    const nowIso = new Date(startedMs).toISOString();
    const recId = `tool-${crypto.randomUUID().slice(0, 8)}`;
    const executionId = `exec-${crypto.randomUUID().slice(0, 10)}`;
    const idempotent = isToolIdempotent(params.tool);
    const idempotencyKey =
      params.idempotencyKey ??
      `${params.taskId}:${params.stepId}:${params.toolIndex ?? 0}:${params.tool}`;

    const finalize = (opts: {
      argsSummary: string;
      recordStatus: ToolExecutionRecord['status'];
      resultStatus: ToolExecutionResultStatus;
      detail: string;
      fencedOutput?: string;
      outputData?: unknown;
      errorCode?: string;
      errorDescription?: string;
      untrustedData?: boolean;
      injectionFlags?: string[];
      approvalId?: string;
      approvalDigest?: string;
      approvalAction?: string;
      approvalTarget?: string;
      blocked: boolean;
      unsupported: boolean;
      cancelled: boolean;
      uncertain: boolean;
      recordInLedger?: boolean;
    }): ToolRunnerExecuteOutput => {
      const completedMs = Date.now();
      const completedAt = new Date(completedMs).toISOString();
      const durationMs = Math.max(0, completedMs - startedMs);
      const executionResult = this.buildExecutionResult({
        executionId,
        toolId: params.tool,
        status: opts.resultStatus,
        startedAt: nowIso,
        completedAt,
        durationMs,
        output: opts.outputData,
        outputText: opts.fencedOutput || opts.detail,
        errorCode: opts.errorCode,
        errorDescription: opts.errorDescription,
        approvalId: opts.approvalId,
        uncertainReason: opts.uncertain ? opts.detail : undefined,
        idempotencyKey,
      });

      if (opts.recordInLedger) {
        this.persistLedger({
          idempotencyKey,
          taskId: params.taskId,
          stepId: params.stepId,
          agentId: params.agent.id,
          idempotent,
          approvalId: opts.approvalId,
          result: executionResult,
        });
      }

      return {
        record: {
          id: recId,
          stepId: params.stepId,
          agentId: params.agent.id,
          tool: params.tool,
          argsSummary: opts.argsSummary,
          status: opts.recordStatus,
          untrustedData: Boolean(opts.untrustedData),
          injectionFlags: opts.injectionFlags ?? [],
          detail: opts.detail,
          durationMs,
          timestamp: nowIso,
          ...(opts.approvalId ? { approvalId: opts.approvalId } : {}),
          idempotent,
          idempotencyKey,
          executionResult,
        },
        executionResult,
        fencedOutput: opts.fencedOutput ?? '',
        ...(opts.approvalId ? { approvalId: opts.approvalId } : {}),
        ...(opts.approvalDigest ? { approvalDigest: opts.approvalDigest } : {}),
        ...(opts.approvalAction ? { approvalAction: opts.approvalAction } : {}),
        ...(opts.approvalTarget ? { approvalTarget: opts.approvalTarget } : {}),
        blocked: opts.blocked,
        unsupported: opts.unsupported,
        cancelled: opts.cancelled,
        uncertain: opts.uncertain,
      };
    };

    if (params.signal.aborted) {
      const reason =
        typeof params.signal.reason === 'string'
          ? params.signal.reason
          : 'Tool execution aborted before start.';
      return finalize({
        argsSummary: 'aborted',
        recordStatus: 'blocked',
        resultStatus: 'cancelled',
        detail: reason,
        errorCode: 'EXECUTION_CANCELLED',
        errorDescription: reason,
        blocked: true,
        unsupported: false,
        cancelled: true,
        uncertain: false,
      });
    }

    if (!isRegisteredCanonicalTool(params.tool)) {
      const detail = `Tool "${params.tool}" is not registered in the canonical TOOL_REGISTRY.`;
      return finalize({
        argsSummary: 'unregistered',
        recordStatus: 'unsupported',
        resultStatus: 'unsupported',
        detail,
        errorCode: 'UNREGISTERED_TOOL',
        errorDescription: detail,
        blocked: false,
        unsupported: true,
        cancelled: false,
        uncertain: false,
      });
    }

    const argsCheck = validateToolArgs(params.tool, params.args);
    if (!argsCheck.ok) {
      return finalize({
        argsSummary: 'invalid-args',
        recordStatus: 'invalid-args',
        resultStatus: 'blocked',
        detail: argsCheck.error,
        errorCode: 'INVALID_TOOL_ARGS',
        errorDescription: argsCheck.error,
        blocked: true,
        unsupported: false,
        cancelled: false,
        uncertain: false,
      });
    }

    // Check durable SQLite idempotency ledger BEFORE side-effect execution
    if (this.persistence) {
      const existing = this.persistence.findToolExecutionByIdempotencyKey(idempotencyKey);
      if (existing) {
        if (existing.uncertainOutcome && existing.resolution !== 'confirmed-not-applied') {
          const msg = `Execution blocked: prior run ${existing.executionId} for idempotencyKey "${idempotencyKey}" ended with unresolved uncertain outcome.`;
          return finalize({
            argsSummary: argsCheck.summary,
            recordStatus: 'uncertain',
            resultStatus: 'uncertain',
            detail: msg,
            errorCode: 'UNRESOLVED_UNCERTAIN_EXECUTION',
            errorDescription: msg,
            outputData: existing.result.output,
            blocked: true,
            unsupported: false,
            cancelled: false,
            uncertain: true,
          });
        }
        if (!idempotent && existing.status === 'success') {
          const msg = `Duplicate non-idempotent execution blocked for idempotencyKey "${idempotencyKey}" (already completed in ${existing.executionId}).`;
          return finalize({
            argsSummary: argsCheck.summary,
            recordStatus: 'blocked',
            resultStatus: 'blocked',
            detail: msg,
            errorCode: 'DUPLICATE_IDEMPOTENCY_KEY',
            errorDescription: msg,
            outputData: existing.result.output,
            blocked: true,
            unsupported: false,
            cancelled: false,
            uncertain: false,
          });
        }
      }
    }

    // Re-resolve live principal, live agent profile, and delegation ceiling immediately before execution
    const liveState = this.store.getState();
    const liveAgent = liveState.agents.find((a) => a.id === params.agent.id);
    if (!liveAgent || liveAgent.enabled === false) {
      const detail = !liveAgent
        ? `Agent "${params.agent.id}" no longer exists.`
        : `Agent "${liveAgent.name}" is disabled.`;
      return finalize({
        argsSummary: argsCheck.summary,
        recordStatus: 'blocked',
        resultStatus: 'blocked',
        detail,
        errorCode: 'AGENT_UNAVAILABLE',
        errorDescription: detail,
        blocked: true,
        unsupported: false,
        cancelled: false,
        uncertain: false,
      });
    }

    const liveChain: AgentProfile[] = (params.delegationChain ?? [liveAgent]).map((chainAgent) => {
      const fresh = liveState.agents.find((a) => a.id === chainAgent.id);
      return fresh ?? { ...chainAgent, maxPermissionLevel: 0, tools: [] };
    });
    const inheritedMaxLevel = computeInheritedAgentMaxLevel(liveChain, 3);

    const livePrincipal = resolveLivePrincipal(
      {
        ...params.principal,
        agent: {
          id: liveAgent.id,
          name: liveAgent.name,
          maxPermissionLevel: inheritedMaxLevel,
          tools: liveAgent.tools,
        },
      },
      liveState
    );
    if (livePrincipal.agent) {
      livePrincipal.agent = {
        ...livePrincipal.agent,
        maxPermissionLevel: Math.min(
          livePrincipal.agent.maxPermissionLevel,
          inheritedMaxLevel
        ) as PermissionLevel,
      };
    }

    const perm = evaluatePermission({
      action: params.tool,
      principal: livePrincipal,
      permissionRules: liveState.permissionRules,
      emergencyStop: this.control.isLocked(),
      externalIntegrationsAuthorized: this.isExternalAuthorized(),
      requireAgentToolAllowlist: true,
    });

    const decl = getToolDeclaration(params.tool)!;

    // External-unsupported capabilities must honestly report unsupported even before approval gating,
    // or report unsupported explicitly when no live executor exists.
    if (decl.executionKind === 'external-unsupported') {
      const detail =
        decl.unsupportedReason ||
        `External capability "${params.tool}" is not connected to a verified live adapter.`;
      return finalize({
        argsSummary: argsCheck.summary,
        recordStatus: 'unsupported',
        resultStatus: 'unsupported',
        detail,
        errorCode: 'UNSUPPORTED_CAPABILITY',
        errorDescription: detail,
        blocked: false,
        unsupported: true,
        cancelled: false,
        uncertain: false,
        recordInLedger: true,
      });
    }

    if (!perm.allowed && perm.code === 'APPROVAL_REQUIRED') {
      const target = params.targetLabel ?? decl.category;
      const approval = this.approvals.createApproval({
        title: `${liveAgent.name}: ${params.tool}`,
        action: params.tool,
        level: perm.requiredLevel,
        riskLevel: perm.riskLevel,
        source: `Orchestrator · ${params.taskId}`,
        agentId: liveAgent.id,
        agentName: liveAgent.name,
        preview: `${params.targetLabel ?? params.tool}: ${argsCheck.summary}`,
        target,
        payload: {
          ...argsCheck.args,
          taskId: params.taskId,
          stepId: params.stepId,
          ...(params.toolIndex !== undefined ? { toolIndex: params.toolIndex } : {}),
        },
      });
      this.store.addAudit(
        liveAgent.name,
        params.tool,
        perm.requiredLevel,
        'system',
        `Orchestrator queued approval ${approval.id} (${perm.riskLevel}) for "${params.tool}".`
      );
      return finalize({
        argsSummary: argsCheck.summary,
        recordStatus: 'approval-required',
        resultStatus: 'waiting_approval',
        detail: `Approval ${approval.id} required (${perm.riskLevel}).`,
        approvalId: approval.id,
        approvalDigest: approval.digest,
        approvalAction: approval.action,
        approvalTarget: approval.target,
        blocked: true,
        unsupported: false,
        cancelled: false,
        uncertain: false,
        recordInLedger: true,
      });
    }

    if (!perm.allowed) {
      this.store.addAudit(
        liveAgent.name,
        params.tool,
        perm.requiredLevel,
        'blocked',
        perm.reason
      );
      return finalize({
        argsSummary: argsCheck.summary,
        recordStatus: 'blocked',
        resultStatus: 'blocked',
        detail: perm.reason,
        errorCode: perm.code,
        errorDescription: perm.reason,
        blocked: true,
        unsupported: false,
        cancelled: false,
        uncertain: false,
      });
    }

    const handler = this.handlers.get(params.tool);
    if (!handler) {
      const detail =
        decl.unsupportedReason ||
        `No live handler is implemented for "${params.tool}". Jarvis does not fabricate tool outputs.`;
      return finalize({
        argsSummary: argsCheck.summary,
        recordStatus: 'unsupported',
        resultStatus: 'unsupported',
        detail,
        errorCode: 'MISSING_TOOL_HANDLER',
        errorDescription: detail,
        blocked: false,
        unsupported: true,
        cancelled: false,
        uncertain: false,
        recordInLedger: true,
      });
    }

    const toolOpId = `tool:${params.taskId}:${recId}`;
    const toolController = this.control.registerOperation({
      id: toolOpId,
      kind: 'tool',
      label: `${liveAgent.name}:${params.tool}`,
      principalId: livePrincipal.id,
      agentId: liveAgent.id,
    });
    const combinedController = new AbortController();
    const relayAbort = (src: AbortSignal) => {
      if (!combinedController.signal.aborted) {
        combinedController.abort(src.reason ?? 'Tool execution aborted.');
      }
    };
    const onParentAbort = () => relayAbort(params.signal);
    const onToolAbort = () => relayAbort(toolController.signal);
    params.signal.addEventListener('abort', onParentAbort, { once: true });
    toolController.signal.addEventListener('abort', onToolAbort, { once: true });

    try {
      const res = await handler({
        tool: params.tool,
        args: argsCheck.args,
        agent: liveAgent,
        principal: livePrincipal,
        signal: combinedController.signal,
        taskId: params.taskId,
        stepId: params.stepId,
      });

      if (combinedController.signal.aborted) {
        const reason =
          typeof combinedController.signal.reason === 'string'
            ? combinedController.signal.reason
            : 'Tool cancelled mid-execution.';
        const nonIdempotentUncertain = !idempotent;
        return finalize({
          argsSummary: argsCheck.summary,
          recordStatus: nonIdempotentUncertain ? 'uncertain' : 'blocked',
          resultStatus: nonIdempotentUncertain ? 'uncertain' : 'cancelled',
          detail: nonIdempotentUncertain
            ? `${reason} Non-idempotent side-effect state is uncertain; manual inspection required.`
            : reason,
          errorCode: nonIdempotentUncertain ? 'CANCELLED_UNCERTAIN' : 'EXECUTION_CANCELLED',
          errorDescription: reason,
          blocked: !nonIdempotentUncertain,
          unsupported: false,
          cancelled: true,
          uncertain: nonIdempotentUncertain,
          recordInLedger: true,
        });
      }

      if (res.unsupported) {
        const detail = res.error || res.output || `Tool "${params.tool}" is unsupported.`;
        return finalize({
          argsSummary: argsCheck.summary,
          recordStatus: 'unsupported',
          resultStatus: 'unsupported',
          detail,
          errorCode: res.errorCode || 'UNSUPPORTED_CAPABILITY',
          errorDescription: detail,
          blocked: false,
          unsupported: true,
          cancelled: false,
          uncertain: false,
          recordInLedger: true,
        });
      }

      if (res.cancelled || res.errorCode === 'MCP_CANCELLED') {
        const detail = res.error || res.output || `Tool "${params.tool}" execution was cancelled.`;
        return finalize({
          argsSummary: argsCheck.summary,
          recordStatus: 'blocked',
          resultStatus: 'cancelled',
          detail,
          errorCode: res.errorCode || 'EXECUTION_CANCELLED',
          errorDescription: detail,
          blocked: true,
          unsupported: false,
          cancelled: true,
          uncertain: false,
          recordInLedger: true,
        });
      }

      if (res.uncertain || (!res.ok && !idempotent)) {
        const detail =
          res.error ||
          res.output ||
          `Non-idempotent tool "${params.tool}" ended in an uncertain state and will not auto-retry.`;
        return finalize({
          argsSummary: argsCheck.summary,
          recordStatus: 'uncertain',
          resultStatus: 'uncertain',
          detail,
          outputData: res.outputData,
          errorCode: res.errorCode || 'UNCERTAIN_EXECUTION',
          errorDescription: detail,
          blocked: false,
          unsupported: false,
          cancelled: false,
          uncertain: true,
          recordInLedger: true,
        });
      }

      if (!res.ok) {
        const detail = res.error || res.output || `Tool "${params.tool}" failed.`;
        return finalize({
          argsSummary: argsCheck.summary,
          recordStatus: 'failed',
          resultStatus: 'failed',
          detail,
          outputData: res.outputData,
          errorCode: res.errorCode || 'TOOL_EXECUTION_FAILED',
          errorDescription: detail,
          blocked: false,
          unsupported: false,
          cancelled: false,
          uncertain: false,
          recordInLedger: true,
        });
      }

      const rawOutput = String(res.output ?? '').trim();
      const injectionFlags = detectPromptInjection(rawOutput);
      const isUntrusted = Boolean(res.untrusted) || injectionFlags.length > 0;
      const fencedOutput = isUntrusted
        ? fenceUntrustedContent(res.sourceRef || `tool:${params.tool}`, rawOutput)
        : rawOutput;

      this.store.addAudit(
        liveAgent.name,
        params.tool,
        perm.requiredLevel,
        'allowed',
        `Executed tool "${params.tool}" (${argsCheck.summary})${injectionFlags.length ? ` [injection patterns fenced: ${injectionFlags.join(', ')}]` : ''}.`
      );

      return finalize({
        argsSummary: argsCheck.summary,
        recordStatus: 'executed',
        resultStatus: 'success',
        detail: rawOutput.slice(0, 260),
        fencedOutput,
        outputData: res.outputData ?? rawOutput,
        untrustedData: isUntrusted,
        injectionFlags,
        blocked: false,
        unsupported: false,
        cancelled: false,
        uncertain: false,
        recordInLedger: true,
      });
    } catch (err) {
      const cancelled = combinedController.signal.aborted;
      const uncertain = !idempotent;
      const msg = err instanceof Error ? err.message : 'Tool threw unexpected error.';
      return finalize({
        argsSummary: argsCheck.summary,
        recordStatus: uncertain ? 'uncertain' : cancelled ? 'blocked' : 'failed',
        resultStatus: uncertain ? 'uncertain' : cancelled ? 'cancelled' : 'failed',
        detail: uncertain ? `${msg} Non-idempotent outcome is uncertain.` : msg,
        errorCode: uncertain
          ? 'EXCEPTION_UNCERTAIN'
          : cancelled
            ? 'EXECUTION_CANCELLED'
            : 'TOOL_EXCEPTION',
        errorDescription: msg,
        blocked: cancelled && !uncertain,
        unsupported: false,
        cancelled,
        uncertain,
        recordInLedger: true,
      });
    } finally {
      params.signal.removeEventListener('abort', onParentAbort);
      toolController.signal.removeEventListener('abort', onToolAbort);
      this.control.completeOperation(toolOpId);
    }
  }
}
