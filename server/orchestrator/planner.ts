import type {
  AgentProfile,
  AiProviderId,
  OpenJarvisState,
  OrchestratorPolicyConfig,
  OrchestratorStep,
  PermissionLevel,
  PlannedToolSpec,
  PlannerMode,
  OrchestratorTaskComplexity,
} from '../../src/shared/types';
import { resolveModelProviderId } from '../../src/shared/core';
import { generateJarvisReply } from '../ai';
import { isPlainObject } from '../config/config-schema';
import {
  classifyResearchNeed,
  extractRequestedResultCount,
  extractSearchQuery,
} from '../research/decision';
import {
  evaluatePermission,
  isRegisteredCanonicalTool,
  resolveLivePrincipal,
  type AuthorizationPrincipal,
} from '../security/permissions';
import type { AgentModelRouter } from './model-router';
import { computeInheritedAgentMaxLevel } from './tool-runner';

export interface PlannedToolRequest extends PlannedToolSpec {
  tool: string;
  args?: Record<string, unknown>;
  targetLabel?: string;
  idempotent?: boolean;
}

export interface PlannedStepInput {
  id?: string;
  agentId: string;
  title: string;
  objective: string;
  expectedOutput: string;
  dependsOn?: string[];
  toolRequests?: PlannedToolRequest[];
  depth?: number;
  maxRetries?: number;
}

export interface ExecutionPlanDraft {
  mode: 'direct' | 'single-agent' | 'multi-agent';
  complexity: OrchestratorTaskComplexity;
  plannerMode: PlannerMode;
  planReason: string;
  steps: PlannedStepInput[];
  warnings?: string[];
}

export type AgentModelExecutor = (params: {
  state: OpenJarvisState;
  prompt: string;
  agent: AgentProfile;
  useProvider: 'ollama' | 'cloud' | 'blocked';
  providerId?: AiProviderId;
  modelId: string;
  extraContext?: string;
  allowCloudFallback?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxTokens?: number;
  contextWindow?: number;
  systemInstructionOverride?: string;
}) => Promise<{ ok: true; text: string; executedBy: string } | { ok: false; error: string }>;

export interface ValidatedDag {
  ok: true;
  waves: OrchestratorStep[][];
  maxDepth: number;
}

export interface InvalidDag {
  ok: false;
  reason: string;
}

const SIMPLE_GREETING_RE =
  /^(hi|hello|hey|good morning|good afternoon|good evening|ol[aá]|bom dia|boa tarde|boa noite|obrigado|thanks|thank you|status|ping|ok)[\s!.?]*$/i;

export function estimateTaskComplexity(prompt: string): OrchestratorTaskComplexity {
  const clean = prompt.trim();
  const words = clean.split(/\s+/).filter(Boolean).length;
  if (
    SIMPLE_GREETING_RE.test(clean) ||
    (words <= 8 &&
      !/(research|search|audit|build|implement|compare|deploy|printer|3d|workflow|automation|and also|then )/i.test(
        clean
      ))
  ) {
    return 'simple';
  }
  const multiSignals = [
    /\b(research|investigate|search|compare|sources|docs|documentation|benchmark|find out|pesquisa|comparar)\b/i,
    /\b(code|implement|typescript|react|refactor|bug|architecture|backend|frontend|api|module|script|build)\b/i,
    /\b(security|audit|vulnerability|permission|privacy|hardening|risk|consent|seguran[cç]a)\b/i,
    /\b(test|qa|verify|regression|check edge cases|validate)\b/i,
    /\b(system|cpu|ram|vram|gpu|ollama|printer|3d|klipper|moonraker|octoprint|diagnostics)\b/i,
    /\b(roadmap|plan|checklist|task|note|milestone|schedule|organise|organize|tarefa|nota)\b/i,
    /\b(automation|workflow|trigger|routine|automate)\b/i,
    /\b(sql|sqlite|schema|database|metrics|telemetry|analytics|chart)\b/i,
    /\b(draft|write|summary|brief|documentation|release notes|report|document)\b/i,
  ].filter((re) => re.test(clean)).length;

  if (multiSignals >= 2 || words > 35 || /\b(and then|after that|in parallel|step by step|both)\b/i.test(clean)) {
    return 'complex';
  }
  return 'moderate';
}

export function validateAndGroupDag(
  steps: OrchestratorStep[],
  policy: OrchestratorPolicyConfig
): ValidatedDag | InvalidDag {
  if (steps.length === 0) {
    return { ok: false, reason: 'Execution plan contains zero steps.' };
  }
  if (steps.length > policy.maxStepsPerTask) {
    return {
      ok: false,
      reason: `Plan exceeds maxStepsPerTask (${steps.length} > ${policy.maxStepsPerTask}).`,
    };
  }

  const byId = new Map<string, OrchestratorStep>();
  for (const step of steps) {
    if (byId.has(step.id)) {
      return { ok: false, reason: `Duplicate step id "${step.id}" in delegation graph.` };
    }
    if (!Number.isInteger(step.depth) || step.depth < 1) {
      return {
        ok: false,
        reason: `Step "${step.title}" has invalid delegation depth (${step.depth}).`,
      };
    }
    if (step.depth > policy.maxDelegationDepth) {
      return {
        ok: false,
        reason: `Step "${step.title}" exceeds maxDelegationDepth (${step.depth} > ${policy.maxDelegationDepth}).`,
      };
    }
    byId.set(step.id, step);
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    inDegree.set(step.id, 0);
    dependents.set(step.id, []);
  }

  for (const step of steps) {
    const seenDeps = new Set<string>();
    for (const depId of step.dependsOn) {
      if (depId === step.id) {
        return {
          ok: false,
          reason: `Circular self-dependency detected on step "${step.id}".`,
        };
      }
      if (!byId.has(depId)) {
        return {
          ok: false,
          reason: `Step "${step.id}" references unknown dependency "${depId}".`,
        };
      }
      if (seenDeps.has(depId)) {
        continue;
      }
      seenDeps.add(depId);
      inDegree.set(step.id, (inDegree.get(step.id) ?? 0) + 1);
      dependents.get(depId)!.push(step.id);
    }
  }

  const waves: OrchestratorStep[][] = [];
  let ready = steps.filter((s) => (inDegree.get(s.id) ?? 0) === 0);
  let visitedCount = 0;

  while (ready.length > 0) {
    const waveIndex = waves.length;
    for (const s of ready) {
      s.groupIndex = waveIndex;
    }
    waves.push(ready);
    const nextReady: OrchestratorStep[] = [];
    for (const step of ready) {
      visitedCount += 1;
      for (const childId of dependents.get(step.id) ?? []) {
        const nextDeg = (inDegree.get(childId) ?? 0) - 1;
        inDegree.set(childId, nextDeg);
        if (nextDeg === 0) {
          const child = byId.get(childId);
          if (child) nextReady.push(child);
        }
      }
    }
    ready = nextReady;
  }

  if (visitedCount !== steps.length) {
    return {
      ok: false,
      reason: 'Circular dependency detected in task delegation graph.',
    };
  }

  const maxDepth = steps.reduce((acc, s) => Math.max(acc, s.depth), 0);
  return { ok: true, waves, maxDepth };
}

function hasUnsafeKeys(obj: Record<string, unknown>): string | null {
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return `Disallowed property "${key}" in untrusted planner JSON.`;
    }
  }
  return null;
}

/**
 * Parses untrusted LLM JSON output strictly without executing or implicitly coercing unsafe structures.
 */
export function parseUntrustedPlannerJson(
  rawText: string
):
  | {
      ok: true;
      draft: {
        mode: 'direct' | 'single-agent' | 'multi-agent';
        complexity?: OrchestratorTaskComplexity;
        planReason: string;
        steps: PlannedStepInput[];
      };
    }
  | { ok: false; reason: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, reason: 'LLM planner returned empty output.' };
  }
  if (trimmed.length > 32_000) {
    return { ok: false, reason: 'LLM planner output exceeded maximum allowed byte budget.' };
  }

  // Extract clean JSON either directly or from a single fenced ```json block
  let candidate = trimmed;
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenceMatch) {
    candidate = fenceMatch[1].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch (err) {
    return {
      ok: false,
      reason: `LLM planner returned malformed JSON (${err instanceof Error ? err.message : 'parse error'}).`,
    };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, reason: 'LLM planner JSON root must be a plain object.' };
  }
  const unsafeRoot = hasUnsafeKeys(parsed);
  if (unsafeRoot) return { ok: false, reason: unsafeRoot };

  const mode = parsed.mode;
  if (mode !== 'direct' && mode !== 'single-agent' && mode !== 'multi-agent') {
    return { ok: false, reason: `Unsupported plan mode "${String(mode)}".` };
  }

  const planReason = typeof parsed.planReason === 'string' ? parsed.planReason.trim() : '';
  if (!planReason || planReason.length > 400) {
    return { ok: false, reason: 'Planner output requires a bounded non-empty planReason.' };
  }

  const rawComplexity = parsed.complexity;
  const complexity: OrchestratorTaskComplexity | undefined =
    rawComplexity === 'simple' || rawComplexity === 'moderate' || rawComplexity === 'complex'
      ? rawComplexity
      : undefined;

  if (!Array.isArray(parsed.steps) || parsed.steps.length === 0) {
    return { ok: false, reason: 'Planner output must include a non-empty steps array.' };
  }

  const steps: PlannedStepInput[] = [];
  for (let i = 0; i < parsed.steps.length; i++) {
    const rawStep = parsed.steps[i];
    if (!isPlainObject(rawStep)) {
      return { ok: false, reason: `Planned step ${i + 1} must be a plain object.` };
    }
    const unsafeStep = hasUnsafeKeys(rawStep);
    if (unsafeStep) return { ok: false, reason: unsafeStep };

    const id = typeof rawStep.id === 'string' ? rawStep.id.trim() : `step-${i + 1}`;
    const agentId = typeof rawStep.agentId === 'string' ? rawStep.agentId.trim() : '';
    const title = typeof rawStep.title === 'string' ? rawStep.title.trim() : '';
    const objective = typeof rawStep.objective === 'string' ? rawStep.objective.trim() : '';
    const expectedOutput =
      typeof rawStep.expectedOutput === 'string' ? rawStep.expectedOutput.trim() : '';

    if (!id || !/^[A-Za-z0-9._:-]+$/.test(id)) {
      return { ok: false, reason: `Planned step ${i + 1} has invalid step id.` };
    }
    if (!agentId) {
      return { ok: false, reason: `Planned step "${id}" is missing agentId.` };
    }
    if (!title || title.length > 160) {
      return { ok: false, reason: `Planned step "${id}" requires a title (1..160 chars).` };
    }
    if (!objective || objective.length > 4000) {
      return { ok: false, reason: `Planned step "${id}" requires a clear objective (1..4000 chars).` };
    }
    if (!expectedOutput || expectedOutput.length > 600) {
      return {
        ok: false,
        reason: `Planned step "${id}" requires a bounded expectedOutput (1..600 chars).`,
      };
    }

    let dependsOn: string[] = [];
    if (rawStep.dependsOn !== undefined) {
      if (!Array.isArray(rawStep.dependsOn) || !rawStep.dependsOn.every((d) => typeof d === 'string')) {
        return { ok: false, reason: `Planned step "${id}" has non-string dependsOn entries.` };
      }
      dependsOn = rawStep.dependsOn.map((d) => d.trim()).filter(Boolean);
    }

    let depth = 1;
    if (rawStep.depth !== undefined) {
      if (typeof rawStep.depth !== 'number' || !Number.isInteger(rawStep.depth)) {
        return { ok: false, reason: `Planned step "${id}" depth must be an integer.` };
      }
      depth = rawStep.depth;
    }

    const toolRequests: PlannedToolRequest[] = [];
    if (rawStep.toolRequests !== undefined) {
      if (!Array.isArray(rawStep.toolRequests)) {
        return { ok: false, reason: `Planned step "${id}" toolRequests must be an array.` };
      }
      if (rawStep.toolRequests.length > 6) {
        return { ok: false, reason: `Planned step "${id}" exceeds maximum 6 tools per step.` };
      }
      for (const rawTool of rawStep.toolRequests) {
        if (typeof rawTool === 'string') {
          toolRequests.push({ tool: rawTool.trim(), args: {} });
          continue;
        }
        if (!isPlainObject(rawTool)) {
          return { ok: false, reason: `Tool request inside step "${id}" must be an object.` };
        }
        const unsafeTool = hasUnsafeKeys(rawTool);
        if (unsafeTool) return { ok: false, reason: unsafeTool };

        const toolName = typeof rawTool.tool === 'string' ? rawTool.tool.trim() : '';
        if (!toolName) {
          return { ok: false, reason: `Tool request inside step "${id}" is missing tool name.` };
        }
        let args: Record<string, unknown> = {};
        if (rawTool.args !== undefined) {
          if (!isPlainObject(rawTool.args)) {
            return {
              ok: false,
              reason: `Args for tool "${toolName}" in step "${id}" must be a plain object.`,
            };
          }
          const unsafeArgs = hasUnsafeKeys(rawTool.args);
          if (unsafeArgs) return { ok: false, reason: unsafeArgs };
          args = rawTool.args;
        }
        const targetLabel =
          typeof rawTool.targetLabel === 'string' ? rawTool.targetLabel.trim().slice(0, 120) : undefined;
        toolRequests.push({ tool: toolName, args, targetLabel });
      }
    }

    steps.push({
      id,
      agentId,
      title,
      objective,
      expectedOutput,
      dependsOn,
      toolRequests,
      depth,
    });
  }

  return {
    ok: true,
    draft: {
      mode,
      complexity,
      planReason,
      steps,
    },
  };
}

/**
 * Strict, fail-closed validator for ANY orchestration plan (LLM-generated, heuristic, or override).
 * Enforces:
 * - Step budget and delegation depth ceilings
 * - Existing enabled agent identities
 * - Canonical TOOL_REGISTRY + agent tool allowlists + inherited permission ceilings
 * - Live principal and external authorization policy (allowing only APPROVAL_REQUIRED to pause cleanly)
 * - Acyclic dependency graph invariants
 */
export function validateOrchestratorPlan(params: {
  draft: {
    mode: 'direct' | 'single-agent' | 'multi-agent';
    complexity?: OrchestratorTaskComplexity;
    plannerMode: PlannerMode;
    planReason: string;
    steps: PlannedStepInput[];
  };
  coordinator: AgentProfile;
  state: OpenJarvisState;
  policy: OrchestratorPolicyConfig;
  principal: AuthorizationPrincipal;
  emergencyStop: boolean;
  externalIntegrationsAuthorized: boolean;
}):
  | {
      ok: true;
      plan: ExecutionPlanDraft;
      steps: OrchestratorStep[];
      waves: OrchestratorStep[][];
      maxDepth: number;
      toolRequestsByStepId: Map<string, PlannedToolRequest[]>;
      delegationChainsByStepId: Map<string, AgentProfile[]>;
    }
  | { ok: false; reasons: string[] } {
  const { draft, coordinator, state, policy } = params;
  const reasons: string[] = [];

  if (draft.mode !== 'direct' && draft.mode !== 'single-agent' && draft.mode !== 'multi-agent') {
    reasons.push(`Unsupported orchestration mode "${String(draft.mode)}".`);
  }
  if (!draft.planReason || !draft.planReason.trim()) {
    reasons.push('Plan is missing a valid planReason.');
  }
  if (!Array.isArray(draft.steps) || draft.steps.length === 0) {
    reasons.push('Execution plan contains zero steps.');
  }
  if (draft.steps.length > policy.maxStepsPerTask) {
    reasons.push(
      `Plan exceeds maxStepsPerTask (${draft.steps.length} > ${policy.maxStepsPerTask}).`
    );
  }
  if (reasons.length > 0) {
    return { ok: false, reasons };
  }

  const builtSteps: OrchestratorStep[] = [];
  const toolRequestsByStepId = new Map<string, PlannedToolRequest[]>();
  const delegationChainsByStepId = new Map<string, AgentProfile[]>();

  for (let i = 0; i < draft.steps.length; i++) {
    const p = draft.steps[i];
    const stepId = (p.id && p.id.trim()) || `step-${i + 1}`;
    const targetAgent = state.agents.find((a) => a.id === p.agentId);
    if (!targetAgent) {
      reasons.push(`Step "${p.title || stepId}" references unknown agent "${p.agentId}".`);
      continue;
    }
    if (targetAgent.enabled === false) {
      reasons.push(`Agent "${targetAgent.name}" (${targetAgent.id}) is disabled.`);
      continue;
    }
    if (!p.title || !p.title.trim()) {
      reasons.push(`Step "${stepId}" is missing a title.`);
      continue;
    }
    if (!p.objective || !p.objective.trim()) {
      reasons.push(`Step "${stepId}" is missing a clear objective.`);
      continue;
    }
    if (!p.expectedOutput || !p.expectedOutput.trim()) {
      reasons.push(`Step "${stepId}" is missing an expectedOutput definition.`);
      continue;
    }

    const depth = p.depth ?? 1;
    if (!Number.isInteger(depth) || depth < 1 || depth > policy.maxDelegationDepth) {
      reasons.push(
        `Step "${p.title}" exceeds maxDelegationDepth (${depth} > ${policy.maxDelegationDepth}).`
      );
      continue;
    }

    const chain = targetAgent.id === coordinator.id ? [coordinator] : [coordinator, targetAgent];
    const effectiveMax = computeInheritedAgentMaxLevel(chain, 3);
    const livePrincipal = resolveLivePrincipal(
      {
        ...params.principal,
        agent: {
          id: targetAgent.id,
          name: targetAgent.name,
          maxPermissionLevel: effectiveMax,
          tools: targetAgent.tools,
        },
      },
      state
    );
    if (livePrincipal.agent) {
      livePrincipal.agent = {
        ...livePrincipal.agent,
        maxPermissionLevel: Math.min(
          livePrincipal.agent.maxPermissionLevel,
          effectiveMax
        ) as PermissionLevel,
      };
    }

    const enforcePlanTimeTools = draft.plannerMode !== 'override';
    const normalizedRequests: PlannedToolRequest[] = [];
    for (const reqTool of p.toolRequests ?? []) {
      const toolName = reqTool.tool?.trim() ?? '';
      if (enforcePlanTimeTools) {
        if (!toolName || !isRegisteredCanonicalTool(toolName)) {
          reasons.push(`Step "${stepId}" requests unknown tool "${toolName}".`);
          continue;
        }
        if (!targetAgent.tools.includes(toolName)) {
          reasons.push(
            `Tool "${toolName}" is not in "${targetAgent.name}"'s explicit allowlist.`
          );
          continue;
        }

        const evalPerm = evaluatePermission({
          action: toolName,
          principal: livePrincipal,
          permissionRules: state.permissionRules,
          emergencyStop: params.emergencyStop,
          externalIntegrationsAuthorized: params.externalIntegrationsAuthorized,
          requireAgentToolAllowlist: true,
        });

        if (!evalPerm.allowed && evalPerm.code !== 'APPROVAL_REQUIRED') {
          reasons.push(`Tool "${toolName}" rejected for step "${stepId}": ${evalPerm.reason}`);
          continue;
        }
      }

      normalizedRequests.push({
        tool: toolName,
        args: reqTool.args && isPlainObject(reqTool.args) ? { ...reqTool.args } : {},
        targetLabel: reqTool.targetLabel,
        idempotent: reqTool.idempotent,
      });
    }

    toolRequestsByStepId.set(stepId, normalizedRequests);
    delegationChainsByStepId.set(stepId, chain);

    builtSteps.push({
      id: stepId,
      taskId: '',
      correlationId: '',
      orderIndex: i,
      groupIndex: 0,
      agentId: targetAgent.id,
      agentName: targetAgent.name,
      title: p.title.trim(),
      objective: p.objective.trim(),
      expectedOutput: p.expectedOutput.trim(),
      dependsOn: [...(p.dependsOn ?? [])],
      requestedTools: normalizedRequests.map((t) => t.tool),
      toolRequests: normalizedRequests,
      completedToolCount: 0,
      status: 'CREATED',
      depth,
      attempts: 0,
      maxRetries:
        p.maxRetries !== undefined
          ? Math.max(0, Math.min(1, p.maxRetries))
          : policy.allowRetryOnce
            ? 1
            : 0,
      assignedModelId: targetAgent.modelId,
      effectiveMaxPermissionLevel: effectiveMax,
      toolCalls: [],
      untrustedWarnings: [],
    });
  }

  if (reasons.length > 0) {
    return { ok: false, reasons };
  }

  const dagCheck = validateAndGroupDag(builtSteps, policy);
  if (!dagCheck.ok) {
    return { ok: false, reasons: [dagCheck.reason] };
  }

  return {
    ok: true,
    plan: {
      mode: draft.mode,
      complexity: draft.complexity ?? 'moderate',
      plannerMode: draft.plannerMode,
      planReason: draft.planReason.trim(),
      steps: draft.steps,
    },
    steps: builtSteps,
    waves: dagCheck.waves,
    maxDepth: dagCheck.maxDepth,
    toolRequestsByStepId,
    delegationChainsByStepId,
  };
}

export class OrchestratorPlanner {
  private readonly modelRouter: AgentModelRouter;
  private readonly modelExecutor: AgentModelExecutor;
  private readonly plannerTimeoutMs: number;

  constructor(options: {
    modelRouter: AgentModelRouter;
    modelExecutor?: AgentModelExecutor;
    plannerTimeoutMs?: number;
  }) {
    this.modelRouter = options.modelRouter;
    this.modelExecutor = options.modelExecutor ?? generateJarvisReply;
    this.plannerTimeoutMs = options.plannerTimeoutMs ?? 5000;
  }

  public inferDefaultToolRequests(
    agent: AgentProfile,
    prompt: string,
    options?: { externalIntegrationsAuthorized?: boolean }
  ): PlannedToolRequest[] {
    const out: PlannedToolRequest[] = [];
    const lower = prompt.toLowerCase();
    const allow = new Set(agent.tools);

    if (
      allow.has('read_system_metrics') &&
      /\b(cpu|ram|vram|memory|system|host|metrics|diagnostics|status)\b/i.test(lower)
    ) {
      out.push({ tool: 'read_system_metrics', args: {} });
    } else if (
      allow.has('read_system') &&
      /\b(cpu|ram|vram|memory|system|host|metrics|diagnostics|status)\b/i.test(lower)
    ) {
      out.push({ tool: 'read_system', args: {} });
    }

    if (
      allow.has('printer_telemetry') &&
      /\b(printer|nozzle|bed|klipper|moonraker|octoprint|3d)\b/i.test(lower)
    ) {
      out.push({ tool: 'printer_telemetry', args: {} });
    }

    if (
      allow.has('retrieve_memory') &&
      /\b(memory|previous|context|remember|history|project|last time|saved|mem[oó]ria)\b/i.test(lower)
    ) {
      out.push({
        tool: 'retrieve_memory',
        args: { query: prompt.slice(0, 200), limit: 4 },
      });
    }

    const researchDecision = classifyResearchNeed(prompt);
    if (
      options?.externalIntegrationsAuthorized !== false &&
      allow.has('web_research') &&
      researchDecision.needsWeb
    ) {
      out.push({
        tool: 'web_research',
        args: {
          query: extractSearchQuery(prompt).slice(0, 200),
          maxSources: Math.max(1, Math.min(6, extractRequestedResultCount(prompt) ?? 3)),
        },
      });
    }

    return out;
  }

  public buildHeuristicPlan(params: {
    prompt: string;
    preferredAgentId?: string;
    agents: AgentProfile[];
    coordinator: AgentProfile;
    policy: OrchestratorPolicyConfig;
    externalIntegrationsAuthorized?: boolean;
  }): ExecutionPlanDraft {
    const prompt = params.prompt.trim();
    const lower = prompt.toLowerCase();
    const complexity = estimateTaskComplexity(prompt);
    const { agents, coordinator, policy } = params;
    const toolOpts = { externalIntegrationsAuthorized: params.externalIntegrationsAuthorized };

    if (params.preferredAgentId && params.preferredAgentId !== coordinator.id) {
      const target = agents.find((a) => a.id === params.preferredAgentId) ?? coordinator;
      return {
        mode: 'single-agent',
        complexity,
        plannerMode: 'heuristic',
        planReason: `User selected specialist agent "${target.name}".`,
        steps: [
          {
            id: 'step-1',
            agentId: target.id,
            title: `${target.name} specialist task`,
            objective: prompt,
            expectedOutput: 'Concise specialist solution grounded in verified local context.',
            depth: 1,
            toolRequests: this.inferDefaultToolRequests(target, prompt, toolOpts),
          },
        ],
      };
    }

    if (complexity === 'simple') {
      return {
        mode: 'direct',
        complexity: 'simple',
        plannerMode: 'heuristic',
        planReason: 'Simple request routed directly to Coordinator without multi-agent fan-out.',
        steps: [
          {
            id: 'step-1',
            agentId: coordinator.id,
            title: 'Direct coordinator response',
            objective: prompt,
            expectedOutput: 'Direct, accurate answer in user preferred language.',
            depth: 1,
            toolRequests: this.inferDefaultToolRequests(coordinator, prompt, toolOpts),
          },
        ],
      };
    }

    const wantsResearch =
      /\b(research|investigate|search|compare|sources|docs|documentation|benchmark|find out|pesquisa|comparar)\b/i.test(
        lower
      );
    const wantsCode =
      /\b(code|implement|typescript|react|refactor|bug|architecture|backend|frontend|api|module|script|build)\b/i.test(
        lower
      );
    const wantsSecurity =
      /\b(security|audit|vulnerability|permission|privacy|hardening|risk|consent|seguran[cç]a)\b/i.test(
        lower
      );
    const wantsQa = /\b(test|qa|verify|regression|check edge cases|validate)\b/i.test(lower);
    const wantsHardware =
      /\b(system|cpu|ram|vram|gpu|ollama|printer|3d|klipper|moonraker|octoprint|diagnostics)\b/i.test(
        lower
      );
    const wantsPlanning =
      /\b(roadmap|plan|checklist|task|note|milestone|schedule|organise|organize|tarefa|nota)\b/i.test(
        lower
      );
    const wantsAutomation = /\b(automation|workflow|trigger|routine|automate)\b/i.test(lower);
    const wantsData = /\b(sql|sqlite|schema|database|metrics|telemetry|analytics|chart)\b/i.test(lower);
    const wantsCreative =
      /\b(draft|write|summary|brief|documentation|release notes|report|document)\b/i.test(lower);

    const domainHits: Array<{
      matched: boolean;
      agentId: string;
      title: string;
      expectedOutput: string;
    }> = [
      {
        matched: wantsResearch,
        agentId: 'agent-research',
        title: 'Research & evidence synthesis',
        expectedOutput: 'Verified technical/domain facts with untrusted sources fenced.',
      },
      {
        matched: wantsSecurity,
        agentId: 'agent-security',
        title: 'Security & policy review',
        expectedOutput: 'Permission, privacy, and risk assessment findings.',
      },
      {
        matched: wantsCode,
        agentId: 'agent-dev',
        title: 'Engineering implementation analysis',
        expectedOutput: 'Actionable architecture or code solution.',
      },
      {
        matched: wantsHardware,
        agentId: 'agent-windows',
        title: 'Host hardware & printer inspection',
        expectedOutput: 'Live host telemetry or printer diagnostics.',
      },
      {
        matched: wantsData,
        agentId: 'agent-data',
        title: 'Data & telemetry analysis',
        expectedOutput: 'Structured analysis of local metrics/schema.',
      },
      {
        matched: wantsAutomation,
        agentId: 'agent-automation',
        title: 'Automation workflow design',
        expectedOutput: 'Safe trigger/condition/action sequence.',
      },
      {
        matched: wantsPlanning,
        agentId: 'agent-pm',
        title: 'Project & task organization',
        expectedOutput: 'Structured milestones, priorities, and next tasks.',
      },
      {
        matched: wantsCreative,
        agentId: 'agent-creative',
        title: 'Brief & documentation drafting',
        expectedOutput: 'Clean, structured written deliverable.',
      },
      {
        matched: wantsQa,
        agentId: 'agent-qa',
        title: 'Verification & QA checklist',
        expectedOutput: 'Edge-case checks and pass/fail validation criteria.',
      },
    ];

    const matchedDomains = domainHits.filter(
      (d) => d.matched && agents.some((a) => a.id === d.agentId && a.enabled !== false)
    );

    if (matchedDomains.length === 0) {
      return {
        mode: 'single-agent',
        complexity,
        plannerMode: 'heuristic',
        planReason: 'General reasoning task handled by main Jarvis Coordinator.',
        steps: [
          {
            id: 'step-1',
            agentId: coordinator.id,
            title: 'Coordinator analysis & reply',
            objective: prompt,
            expectedOutput: 'Clear and verified response.',
            depth: 1,
            toolRequests: this.inferDefaultToolRequests(coordinator, prompt, toolOpts),
          },
        ],
      };
    }

    if (matchedDomains.length === 1) {
      const specialist = agents.find((a) => a.id === matchedDomains[0].agentId) ?? coordinator;
      return {
        mode: 'single-agent',
        complexity,
        plannerMode: 'heuristic',
        planReason: `Single-domain request routed to ${specialist.name}.`,
        steps: [
          {
            id: 'step-1',
            agentId: specialist.id,
            title: matchedDomains[0].title,
            objective: prompt,
            expectedOutput: matchedDomains[0].expectedOutput,
            depth: 1,
            toolRequests: this.inferDefaultToolRequests(specialist, prompt, toolOpts),
          },
        ],
      };
    }

    const selected = matchedDomains.slice(0, Math.min(3, Math.max(1, policy.maxStepsPerTask - 1)));
    const parallelSteps: PlannedStepInput[] = selected.map((d, idx) => {
      const specialist = agents.find((a) => a.id === d.agentId) ?? coordinator;
      return {
        id: `step-${idx + 1}`,
        agentId: specialist.id,
        title: d.title,
        objective: `${prompt}\n\nFocus strictly on your domain (${specialist.specialization ?? specialist.role}).`,
        expectedOutput: d.expectedOutput,
        dependsOn: [],
        depth: 1,
        toolRequests: this.inferDefaultToolRequests(specialist, prompt, toolOpts),
      };
    });

    const depIds = parallelSteps.map((s) => s.id!).filter(Boolean);
    const synthesisStep: PlannedStepInput = {
      id: `step-${parallelSteps.length + 1}`,
      agentId: coordinator.id,
      title: 'Synthesize verified multi-agent deliverable',
      objective: `Combine specialist outputs accurately to answer the user request: "${prompt}"`,
      expectedOutput: 'Unified, verified final response resolving any conflicts or blocked steps.',
      dependsOn: depIds,
      depth: 1,
      toolRequests: [],
    };

    return {
      mode: 'multi-agent',
      complexity: 'complex',
      plannerMode: 'heuristic',
      planReason: `Multi-domain request decomposed across ${parallelSteps.length} parallel specialists + coordinator synthesis.`,
      steps: [...parallelSteps, synthesisStep],
    };
  }

  private buildPlannerSystemPrompt(
    state: OpenJarvisState,
    policy: OrchestratorPolicyConfig,
    coordinator: AgentProfile
  ): string {
    const enabledAgents = state.agents
      .filter((a) => a.enabled !== false)
      .map(
        (a) =>
          `- id="${a.id}", name="${a.name}", role="${a.role}", maxPermissionLevel=${a.maxPermissionLevel}, tools=[${a.tools.join(', ')}]`
      )
      .join('\n');

    return [
      `You are the Jarvis Planning Kernel operating inside ${coordinator.name}.`,
      'Your task is ONLY to emit a strict JSON orchestration plan for the user request. Never execute actions.',
      'Constraints:',
      `- maxStepsPerTask: ${policy.maxStepsPerTask}`,
      `- maxDelegationDepth: ${policy.maxDelegationDepth}`,
      '- Simple questions/greetings MUST use mode="direct" with 1 step assigned to agent-main.',
      '- Single-domain specialist requests MUST use mode="single-agent".',
      '- Multi-domain requests use mode="multi-agent" with independent specialist steps + a synthesis step.',
      '- Every agentId MUST come strictly from the Enabled Agents list below.',
      '- Every tool inside toolRequests MUST belong to that agent\'s tools list and the canonical registry.',
      '- Dependencies MUST form a strictly acyclic DAG.',
      '- Output valid JSON ONLY matching: {"mode":"direct"|"single-agent"|"multi-agent","complexity":"simple"|"moderate"|"complex","planReason":"...","steps":[{"id":"step-1","agentId":"...","title":"...","objective":"...","expectedOutput":"...","dependsOn":[],"depth":1,"toolRequests":[{"tool":"...","args":{}}]}]}',
      `Enabled Agents:\n${enabledAgents}`,
    ].join('\n');
  }

  public async planTask(params: {
    prompt: string;
    state: OpenJarvisState;
    coordinator: AgentProfile;
    policy: OrchestratorPolicyConfig;
    principal: AuthorizationPrincipal;
    emergencyStop: boolean;
    externalIntegrationsAuthorized: boolean;
    preferredAgentId?: string;
    consentToken?: string;
    consentDenied?: boolean;
    useLlmPlanner?: boolean;
    forceLlmPlanner?: boolean;
    signal?: AbortSignal;
    planOverride?: {
      mode: 'direct' | 'single-agent' | 'multi-agent';
      planReason: string;
      steps: PlannedStepInput[];
    };
  }): Promise<
    | {
        ok: true;
        plan: ExecutionPlanDraft;
        steps: OrchestratorStep[];
        waves: OrchestratorStep[][];
        maxDepth: number;
        toolRequestsByStepId: Map<string, PlannedToolRequest[]>;
        delegationChainsByStepId: Map<string, AgentProfile[]>;
        warnings: string[];
      }
    | { ok: false; reasons: string[]; warnings: string[] }
  > {
    const warnings: string[] = [];

    // 1. Explicit override: strictly validate and fail closed if invalid (never silently bypass)
    if (params.planOverride) {
      const checked = validateOrchestratorPlan({
        draft: {
          mode: params.planOverride.mode,
          complexity: estimateTaskComplexity(params.prompt),
          plannerMode: 'override',
          planReason: params.planOverride.planReason,
          steps: params.planOverride.steps,
        },
        coordinator: params.coordinator,
        state: params.state,
        policy: params.policy,
        principal: params.principal,
        emergencyStop: params.emergencyStop,
        externalIntegrationsAuthorized: params.externalIntegrationsAuthorized,
      });
      if (!checked.ok) {
        return { ok: false, reasons: checked.reasons, warnings };
      }
      return { ...checked, warnings };
    }

    const estimatedComplexity = estimateTaskComplexity(params.prompt);
    const shouldAttemptLlm =
      params.useLlmPlanner !== false &&
      (params.forceLlmPlanner === true ||
        (estimatedComplexity !== 'simple' && !params.preferredAgentId));

    // 2. Optional LLM-backed structured planning (local-first, consent-gated, strictly validated)
    if (shouldAttemptLlm) {
      try {
        const routeRes = await this.modelRouter.resolveAgentRoute({
          agent: params.coordinator,
          prompt: `Plan orchestration DAG for: ${params.prompt.slice(0, 600)}`,
          models: params.state.models,
          routingConfig: params.state.routingConfig,
          consentToken: params.consentToken,
          consentDenied: params.consentDenied,
          probeLiveOllama: true,
        });

        const canInvokeModel =
          routeRes.consentDecision.allowed &&
          routeRes.route.provider !== 'blocked' &&
          (routeRes.consentDecision.mode === 'cloud' ||
            Boolean(routeRes.ollamaHealth?.reachable));

        if (!routeRes.consentDecision.allowed) {
          warnings.push(
            `LLM planner skipped (${routeRes.consentDecision.reason}); used deterministic heuristic planner.`
          );
        } else if (!canInvokeModel) {
          warnings.push(
            'Local Ollama daemon unavailable for LLM planner; used deterministic heuristic planner.'
          );
        } else {
          const selectedModelId =
            routeRes.consentDecision.mode === 'cloud'
              ? params.state.routingConfig.activeCloudModelId || routeRes.route.modelId
              : routeRes.route.modelId;
          const selectedModelObj = params.state.models.find((m) => m.id === selectedModelId);
          const selectedProviderId: AiProviderId =
            routeRes.consentDecision.mode === 'cloud'
              ? routeRes.route.provider === 'cloud' && routeRes.route.providerId
                ? routeRes.route.providerId
                : resolveModelProviderId(
                    selectedModelObj ?? { id: selectedModelId, provider: 'cloud' },
                    'openrouter'
                  )
              : routeRes.route.providerId ?? 'ollama';

          const plannerPrompt = `Decompose and route this Jarvis user request into a valid JSON execution DAG:\n"${params.prompt}"`;
          const llmRes = await this.modelExecutor({
            state: params.state,
            prompt: plannerPrompt,
            agent: params.coordinator,
            useProvider:
              routeRes.consentDecision.mode === 'cloud' ? 'cloud' : routeRes.route.provider,
            providerId: selectedProviderId,
            modelId: selectedModelId,
            allowCloudFallback: routeRes.consentDecision.mode === 'cloud',
            signal: params.signal,
            timeoutMs: Math.min(this.plannerTimeoutMs, params.policy.defaultStepTimeoutMs),
            maxTokens: Math.min(1000, routeRes.maxTokens),
            contextWindow: routeRes.contextWindow,
            systemInstructionOverride: this.buildPlannerSystemPrompt(
              params.state,
              params.policy,
              params.coordinator
            ),
          });

          if (!llmRes.ok) {
            warnings.push(
              `LLM planner failed (${llmRes.error}); safely fell back to deterministic heuristic planner.`
            );
          } else {
            const parsed = parseUntrustedPlannerJson(llmRes.text);
            if (!parsed.ok) {
              warnings.push(
                `Untrusted LLM plan rejected (${parsed.reason}); safely fell back to deterministic heuristic planner.`
              );
            } else {
              const validated = validateOrchestratorPlan({
                draft: {
                  ...parsed.draft,
                  complexity: parsed.draft.complexity ?? estimatedComplexity,
                  plannerMode: 'llm',
                },
                coordinator: params.coordinator,
                state: params.state,
                policy: params.policy,
                principal: params.principal,
                emergencyStop: params.emergencyStop,
                externalIntegrationsAuthorized: params.externalIntegrationsAuthorized,
              });
              if (validated.ok) {
                return { ...validated, warnings };
              }
              warnings.push(
                `LLM plan failed strict security validation (${validated.reasons.join(' | ')}); safely fell back to deterministic heuristic planner.`
              );
            }
          }
        }
      } catch (err) {
        warnings.push(
          `LLM planner threw error (${err instanceof Error ? err.message : 'unknown'}); safely fell back to deterministic heuristic planner.`
        );
      }
    }

    // 3. Deterministic heuristic fallback / fast-path (still validated strictly)
    const heuristicDraft = this.buildHeuristicPlan({
      prompt: params.prompt,
      preferredAgentId: params.preferredAgentId,
      agents: params.state.agents,
      coordinator: params.coordinator,
      policy: params.policy,
      externalIntegrationsAuthorized: params.externalIntegrationsAuthorized,
    });
    const validatedHeuristic = validateOrchestratorPlan({
      draft: heuristicDraft,
      coordinator: params.coordinator,
      state: params.state,
      policy: params.policy,
      principal: params.principal,
      emergencyStop: params.emergencyStop,
      externalIntegrationsAuthorized: params.externalIntegrationsAuthorized,
    });
    if (!validatedHeuristic.ok) {
      return { ok: false, reasons: validatedHeuristic.reasons, warnings };
    }
    return { ...validatedHeuristic, warnings };
  }
}
