import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  GitBranch,
  KeyRound,
  Play,
  Plug,
  Plus,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
  Wrench,
} from 'lucide-react';
import type {
  AgentProfile,
  McpServerStatus,
  OpenJarvisState,
  OrchestratorTask,
  OrchestratorTaskStatus,
  PermissionLevel,
  ToolCatalogEntry,
  ToolExecutionResultStatus,
} from '../shared/types';
import { formatPermissionLabel } from '../shared/core';
import { resolveAgentTheme } from '../shared/agentThemes';
import { apiFetch } from '../utils/apiClient';
import { AgentEmblem } from './AgentEmblem';
import { AgentVoiceEditor } from './voice/AgentVoiceEditor';

interface AgentsViewProps {
  state: OpenJarvisState;
  activeWorkspaceAgentId?: string;
  onSelectWorkspaceAgent?: (agentId: string) => void;
  onRefresh: () => Promise<void>;
  onRunOrchestration: (
    prompt: string,
    options?: { preferredAgentId?: string }
  ) => Promise<{ task?: OrchestratorTask; error?: string }>;
  onCancelOrchestration: (taskId: string) => Promise<void>;
  onResumeOrchestration?: (
    taskId: string
  ) => Promise<{ ok: boolean; task?: OrchestratorTask; error?: string }>;
  onDecideApproval?: (
    id: string,
    decision: 'approved' | 'rejected',
    decidedBy?: 'desktop' | 'android',
    expectedDigest?: string
  ) => Promise<void>;
  onResolveUncertainStep?: (
    taskId: string,
    stepId: string,
    resolution: 'confirmed-applied' | 'confirmed-not-applied' | 'dismissed',
    note?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  onRefreshToolCatalog?: () => Promise<ToolCatalogEntry[]>;
  onCreateMcpServer?: (payload: {
    id?: string;
    name: string;
    transport: 'http' | 'stdio';
    endpoint?: string;
    command?: string;
    args?: string[];
    envKeys?: string[];
    bearerToken?: string;
    timeoutMs?: number;
    allowedToolNames?: string[];
  }) => Promise<{ ok: boolean; server?: McpServerStatus; error?: string }>;
  onDiscoverMcpServer?: (
    id: string
  ) => Promise<{ ok: boolean; server?: McpServerStatus; error?: string }>;
  onToggleMcpServer?: (
    id: string,
    enabled: boolean
  ) => Promise<{ ok: boolean; server?: McpServerStatus; error?: string }>;
  onRevokeMcpServer?: (id: string) => Promise<{ ok: boolean; error?: string }>;
}

const TOOL_RESULT_BADGE_MAP: Record<ToolExecutionResultStatus, string> = {
  success: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  failed: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
  blocked: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
  cancelled: 'border-slate-600 bg-slate-800/70 text-slate-300',
  unsupported: 'border-slate-600 bg-slate-800/70 text-slate-300',
  uncertain: 'border-amber-500/50 bg-amber-500/15 text-amber-200',
  waiting_approval: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
};

const CATALOG_STATUS_BADGE_MAP: Record<ToolCatalogEntry['status'], string> = {
  ready: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  'approval-required': 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  unsupported: 'border-slate-600 bg-slate-800/70 text-slate-300',
  unavailable: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
};

const MCP_HEALTH_BADGE_MAP: Record<McpServerStatus['healthStatus'], string> = {
  healthy: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  standby: 'border-slate-600 bg-slate-800/70 text-slate-300',
  degraded: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  disconnected: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
  revoked: 'border-slate-700 bg-slate-900 text-slate-500',
};

const STATUS_BADGE_MAP: Record<OrchestratorTaskStatus, string> = {
  CREATED: 'border-slate-700 bg-slate-900 text-slate-300',
  PLANNING: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  DELEGATED: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  RUNNING: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  WAITING_APPROVAL: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  COMPLETED: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  FAILED: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
  CANCELLED: 'border-slate-600 bg-slate-800/70 text-slate-300',
  BLOCKED: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
};

const IN_FLIGHT_SET = new Set<OrchestratorTaskStatus>([
  'CREATED',
  'PLANNING',
  'DELEGATED',
  'RUNNING',
]);

export function AgentsView({
  state,
  activeWorkspaceAgentId,
  onSelectWorkspaceAgent,
  onRefresh,
  onRunOrchestration,
  onCancelOrchestration,
  onResumeOrchestration,
  onDecideApproval,
  onResolveUncertainStep,
  onRefreshToolCatalog,
  onCreateMcpServer,
  onDiscoverMcpServer,
  onToggleMcpServer,
  onRevokeMcpServer,
}: AgentsViewProps) {
  const [selectedId, setSelectedId] = useState(
    activeWorkspaceAgentId ?? state.agents[0]?.id ?? 'agent-main'
  );
  const [taskPrompt, setTaskPrompt] = useState('');
  const [runningId, setRunningId] = useState<string | null>(null);

  const [orchPrompt, setOrchPrompt] = useState('');
  const [orchAgentId, setOrchAgentId] = useState('');
  const [orchRunning, setOrchRunning] = useState(false);
  const [orchActionBusy, setOrchActionBusy] = useState<string | null>(null);
  const [orchFeedback, setOrchFeedback] = useState<string | null>(null);
  const [selectedOrchTaskId, setSelectedOrchTaskId] = useState<string | null>(null);
  const [showMessages, setShowMessages] = useState(false);
  const [resolveNotes, setResolveNotes] = useState<Record<string, string>>({});

  const [showCatalogFilter, setShowCatalogFilter] = useState<'all' | 'ready' | 'approval-required' | 'unsupported'>('all');
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);

  const [showAddMcp, setShowAddMcp] = useState(false);
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'http' | 'stdio'>('http');
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpEnvKeys, setMcpEnvKeys] = useState('');
  const [mcpBearerToken, setMcpBearerToken] = useState('');
  const [mcpBusy, setMcpBusy] = useState<string | null>(null);
  const [mcpFeedback, setMcpFeedback] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newModel, setNewModel] = useState(state.routingConfig.activeLocalModelId);
  const [newPerm, setNewPerm] = useState<PermissionLevel>(1);
  const [confirmDeleteAgentId, setConfirmDeleteAgentId] = useState<string | null>(null);

  const selected: AgentProfile | undefined =
    state.agents.find((a) => a.id === selectedId) ?? state.agents[0];

  const orchestratorTasks = state.orchestratorTasks ?? [];
  const activeOrchTask = useMemo(() => {
    if (selectedOrchTaskId) {
      const found = orchestratorTasks.find((t) => t.id === selectedOrchTaskId);
      if (found) return found;
    }
    return orchestratorTasks[0] ?? null;
  }, [orchestratorTasks, selectedOrchTaskId]);

  const approvalById = useMemo(() => {
    const map = new Map(state.approvals.map((a) => [a.id, a]));
    return map;
  }, [state.approvals]);

  const handleRun = async (agentId: string) => {
    if (!taskPrompt.trim()) return;
    setRunningId(agentId);
    try {
      await apiFetch(`/api/agents/${encodeURIComponent(agentId)}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: taskPrompt.trim() }),
      });
      setTaskPrompt('');
      await onRefresh();
    } finally {
      setRunningId(null);
    }
  };

  const handleDeleteCustomAgent = async (agentId: string) => {
    const resp = await apiFetch(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: 'DELETE',
    });
    if (resp.ok) {
      setConfirmDeleteAgentId(null);
      setSelectedId('agent-main');
      await onRefresh();
    }
  };

  const handleRunOrchestrator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orchPrompt.trim() || orchRunning) return;
    setOrchRunning(true);
    setOrchFeedback(null);
    try {
      const res = await onRunOrchestration(orchPrompt.trim(), {
        preferredAgentId: orchAgentId || undefined,
      });
      if (res.task) {
        setSelectedOrchTaskId(res.task.id);
        setOrchPrompt('');
      }
      if (res.error) {
        setOrchFeedback(res.error);
      }
      await onRefresh();
    } finally {
      setOrchRunning(false);
    }
  };

  const handleInlineApproval = async (
    approvalId: string,
    decision: 'approved' | 'rejected',
    digest?: string
  ) => {
    if (!onDecideApproval) return;
    setOrchActionBusy(approvalId);
    setOrchFeedback(null);
    try {
      await onDecideApproval(approvalId, decision, 'desktop', digest);
      await onRefresh();
    } finally {
      setOrchActionBusy(null);
    }
  };

  const handleManualResume = async (taskId: string) => {
    if (!onResumeOrchestration) return;
    setOrchActionBusy(taskId);
    setOrchFeedback(null);
    try {
      const res = await onResumeOrchestration(taskId);
      if (!res.ok && res.error) {
        setOrchFeedback(res.error);
      }
      await onRefresh();
    } finally {
      setOrchActionBusy(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newRole.trim()) return;
    const resp = await apiFetch('/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newName.trim(),
        role: newRole.trim(),
        description: newDesc.trim(),
        modelId: newModel,
        maxPermissionLevel: newPerm,
        tools: ['retrieve_memory', 'create_note'],
      }),
    });
    if (resp.ok) {
      const created = (await resp.json()) as AgentProfile;
      setSelectedId(created.id);
      setNewName('');
      setNewRole('');
      setNewDesc('');
      setShowCreate(false);
      await onRefresh();
    }
  };

  const updateAgentPatch = async (agentId: string, patch: Partial<AgentProfile>) => {
    await apiFetch(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    await onRefresh();
  };

  const handleResolveUncertain = async (
    taskId: string,
    stepId: string,
    resolution: 'confirmed-applied' | 'confirmed-not-applied' | 'dismissed'
  ) => {
    if (!onResolveUncertainStep) return;
    setOrchActionBusy(`${taskId}:${stepId}`);
    setOrchFeedback(null);
    try {
      const note = resolveNotes[stepId]?.trim() || undefined;
      const res = await onResolveUncertainStep(taskId, stepId, resolution, note);
      if (!res.ok && res.error) {
        setOrchFeedback(res.error);
      } else {
        setResolveNotes((prev) => {
          const next = { ...prev };
          delete next[stepId];
          return next;
        });
      }
      await onRefresh();
    } finally {
      setOrchActionBusy(null);
    }
  };

  const handleRefreshCatalog = async () => {
    if (!onRefreshToolCatalog) return;
    setCatalogRefreshing(true);
    try {
      await onRefreshToolCatalog();
    } finally {
      setCatalogRefreshing(false);
    }
  };

  const handleCreateMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateMcpServer || !mcpName.trim()) return;
    setMcpBusy('create');
    setMcpFeedback(null);
    try {
      const argsList = mcpArgs
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const envKeyList = mcpEnvKeys
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await onCreateMcpServer({
        name: mcpName.trim(),
        transport: mcpTransport,
        ...(mcpTransport === 'http'
          ? {
              endpoint: mcpEndpoint.trim(),
              ...(mcpBearerToken.trim() ? { bearerToken: mcpBearerToken.trim() } : {}),
            }
          : {
              command: mcpCommand.trim(),
              ...(argsList.length > 0 ? { args: argsList } : {}),
              ...(envKeyList.length > 0 ? { envKeys: envKeyList } : {}),
            }),
      });
      if (!res.ok) {
        setMcpFeedback(res.error ?? 'Failed to register MCP server.');
        return;
      }
      setMcpName('');
      setMcpEndpoint('');
      setMcpCommand('');
      setMcpArgs('');
      setMcpEnvKeys('');
      setMcpBearerToken('');
      setShowAddMcp(false);
      await onRefresh();
    } finally {
      setMcpBusy(null);
    }
  };

  const handleDiscoverMcp = async (id: string) => {
    if (!onDiscoverMcpServer) return;
    setMcpBusy(`discover:${id}`);
    setMcpFeedback(null);
    try {
      const res = await onDiscoverMcpServer(id);
      if (!res.ok && res.error) setMcpFeedback(res.error);
      await onRefresh();
    } finally {
      setMcpBusy(null);
    }
  };

  const handleToggleMcp = async (id: string, enabled: boolean) => {
    if (!onToggleMcpServer) return;
    setMcpBusy(`toggle:${id}`);
    setMcpFeedback(null);
    try {
      const res = await onToggleMcpServer(id, enabled);
      if (!res.ok && res.error) setMcpFeedback(res.error);
      await onRefresh();
    } finally {
      setMcpBusy(null);
    }
  };

  const handleRevokeMcp = async (id: string) => {
    if (!onRevokeMcpServer) return;
    setMcpBusy(`revoke:${id}`);
    setMcpFeedback(null);
    try {
      const res = await onRevokeMcpServer(id);
      if (!res.ok && res.error) setMcpFeedback(res.error);
      await onRefresh();
    } finally {
      setMcpBusy(null);
    }
  };

  const policy = state.orchestratorPolicy;
  const toolCatalog = state.toolCatalog ?? [];
  const filteredCatalog = useMemo(() => {
    if (showCatalogFilter === 'all') return toolCatalog;
    if (showCatalogFilter === 'unsupported') {
      return toolCatalog.filter((t) => t.status === 'unsupported' || t.status === 'unavailable');
    }
    return toolCatalog.filter((t) => t.status === showCatalogFilter);
  }, [toolCatalog, showCatalogFilter]);
  const mcpServers = state.mcpServers ?? [];
  const uncertainCount = useMemo(
    () =>
      orchestratorTasks.reduce(
        (acc, t) => acc + t.steps.filter((s) => s.uncertainOutcome).length,
        0
      ),
    [orchestratorTasks]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Agent Orchestration & Workspace
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {state.agents.filter((a) => a.enabled !== false).length} of {state.agents.length} agents
            enabled · Max depth {policy?.maxDelegationDepth ?? 3} · Max{' '}
            {policy?.maxStepsPerTask ?? 8} steps/task
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 whitespace-nowrap"
        >
          <Plus className="h-4 w-4" />
          New Custom Agent
        </button>
      </div>

      {/* Custom Agent Form */}
      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="grid grid-cols-1 gap-3 rounded-xl border border-cyan-500/35 bg-[#0B111C] p-5 sm:grid-cols-2"
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Agent name (e.g. DevOps Agent)"
            required
            className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
          />
          <input
            type="text"
            value={newRole}
            onChange={(e) => setNewRole(e.target.value)}
            placeholder="Role (e.g. Container Diagnostics)"
            required
            className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
          />
          <input
            type="text"
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            placeholder="Short mission statement"
            className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100 sm:col-span-2"
          />
          <select
            value={newModel}
            onChange={(e) => setNewModel(e.target.value)}
            aria-label="New agent model"
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
          >
            {state.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.provider})
              </option>
            ))}
          </select>
          <select
            value={newPerm}
            onChange={(e) => setNewPerm(Number(e.target.value) as PermissionLevel)}
            aria-label="New agent permission level"
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100"
          >
            <option value={0}>Level 0 · Read-only</option>
            <option value={1}>Level 1 · Reversible</option>
            <option value={2}>Level 2 · Confirmation</option>
            <option value={3}>Level 3 · Critical</option>
          </select>
          <div className="flex gap-2 sm:col-span-2">
            <button
              type="submit"
              className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
            >
              Create Agent
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Multi-Agent Orchestrator Execution Panel */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-cyan-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Multi-Agent Orchestrator
            </h2>
          </div>
          <span className="flex items-center gap-2 font-mono text-xs text-slate-400 tabular-nums">
            {uncertainCount > 0 && (
              <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                {uncertainCount} uncertain
              </span>
            )}
            <span>
              {orchestratorTasks.length} persisted run{orchestratorTasks.length === 1 ? '' : 's'}
            </span>
          </span>
        </div>

        <form onSubmit={handleRunOrchestrator} className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_220px_auto]">
          <input
            type="text"
            value={orchPrompt}
            onChange={(e) => setOrchPrompt(e.target.value)}
            placeholder="Dispatch a task (auto-routes simple queries directly, or decomposes multi-domain goals)…"
            className="rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
          />
          <select
            value={orchAgentId}
            onChange={(e) => setOrchAgentId(e.target.value)}
            aria-label="Orchestrator target agent"
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
          >
            <option value="">Auto Coordinator (DAG)</option>
            {state.agents
              .filter((a) => a.enabled !== false)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} (L{a.maxPermissionLevel})
                </option>
              ))}
          </select>
          <button
            type="submit"
            disabled={orchRunning || !orchPrompt.trim() || state.emergencyStop}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:bg-slate-800 disabled:text-slate-500 whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5" />
            {orchRunning ? 'Orchestrating…' : 'Orchestrate'}
          </button>
        </form>

        {orchFeedback && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rose-300" />
            <span>{orchFeedback}</span>
          </div>
        )}

        {orchestratorTasks.length > 0 && (
          <div className="grid grid-cols-1 gap-4 border-t border-slate-800/80 pt-4 lg:grid-cols-[280px_1fr]">
            {/* Recent Orchestrated Runs List */}
            <div className="space-y-1.5 max-h-96 overflow-y-auto pr-1">
              {orchestratorTasks.slice(0, 10).map((t) => {
                const isSelected = activeOrchTask?.id === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedOrchTaskId(t.id)}
                    className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      isSelected
                        ? 'border-cyan-500/50 bg-cyan-950/20'
                        : 'border-slate-800/80 bg-[#06090F] hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${STATUS_BADGE_MAP[t.status]}`}
                      >
                        {t.status}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                        {t.mode} · {t.steps.length} step{t.steps.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <p className="mt-1.5 truncate text-xs text-slate-200">{t.prompt}</p>
                    <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-500 tabular-nums">
                      <span>{t.plannerMode ?? 'heuristic'} · {t.complexity ?? 'moderate'}</span>
                      <span>{t.durationMs !== undefined ? `${t.durationMs}ms` : 'active'}</span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Active / Selected Task Inspector */}
            {activeOrchTask && (
              <div className="space-y-3 rounded-lg border border-slate-800/80 bg-[#06090F] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-800/80 pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                      <span
                        className={`rounded border px-2 py-0.5 font-medium ${STATUS_BADGE_MAP[activeOrchTask.status]}`}
                      >
                        {activeOrchTask.status}
                      </span>
                      <span className="text-slate-400 tabular-nums">
                        mode={activeOrchTask.mode} · planner={activeOrchTask.plannerMode ?? 'heuristic'} · complexity=
                        {activeOrchTask.complexity ?? 'moderate'} · depth={activeOrchTask.delegationDepth}/
                        {activeOrchTask.maxDelegationDepth}
                      </span>
                      <span className="text-slate-500">
                        {activeOrchTask.correlationId}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm font-medium text-slate-100">
                      {activeOrchTask.prompt}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {activeOrchTask.planReason}
                      {activeOrchTask.resumedFromStepId
                        ? ` · Resumed from step ${activeOrchTask.resumedFromStepId}`
                        : ''}
                      {activeOrchTask.recoveryStatus && activeOrchTask.recoveryStatus !== 'none'
                        ? ` · Recovery: ${activeOrchTask.recoveryStatus}`
                        : ''}
                    </p>
                    {activeOrchTask.validationWarnings && activeOrchTask.validationWarnings.length > 0 && (
                      <div className="mt-1.5 rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                        {activeOrchTask.validationWarnings.join(' · ')}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeOrchTask.status === 'WAITING_APPROVAL' && onResumeOrchestration && (
                      <button
                        type="button"
                        disabled={orchActionBusy === activeOrchTask.id}
                        onClick={() => void handleManualResume(activeOrchTask.id)}
                        className="flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                      >
                        <Play className="h-3 w-3" />
                        Resume Workflow
                      </button>
                    )}
                    {(IN_FLIGHT_SET.has(activeOrchTask.status) ||
                      activeOrchTask.status === 'WAITING_APPROVAL') && (
                      <button
                        type="button"
                        onClick={() => void onCancelOrchestration(activeOrchTask.id)}
                        className="flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20"
                      >
                        <Square className="h-3 w-3" />
                        Cancel Run
                      </button>
                    )}
                  </div>
                </div>

                {/* Steps & Dependencies */}
                <div className="space-y-2">
                  {activeOrchTask.steps.map((step) => {
                    const linkedApproval = step.approvalId ? approvalById.get(step.approvalId) : undefined;
                    return (
                      <div
                        key={step.id}
                        className="rounded-lg border border-slate-800/80 bg-[#0B111C] p-3 text-xs space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                              W{step.groupIndex} · #{step.orderIndex + 1}
                            </span>
                            <span className="font-semibold text-slate-100">{step.agentName}</span>
                            <span className="text-slate-300">{step.title}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                              L{step.effectiveMaxPermissionLevel} ·{' '}
                              {step.executedModel ?? step.assignedModelId ?? 'local'}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${STATUS_BADGE_MAP[step.status]}`}
                            >
                              {step.status}
                            </span>
                          </div>
                        </div>

                        {(step.dependsOn.length > 0 || step.checkpointAt || step.resumedAt) && (
                          <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-slate-400 tabular-nums">
                            {step.dependsOn.length > 0 && (
                              <span>dependsOn: {step.dependsOn.join(', ')}</span>
                            )}
                            {step.checkpointAt && (
                              <span>checkpoint: {new Date(step.checkpointAt).toLocaleTimeString()}</span>
                            )}
                            {step.resumedAt && (
                              <span className="text-cyan-300">
                                resumed: {new Date(step.resumedAt).toLocaleTimeString()}
                              </span>
                            )}
                          </div>
                        )}

                        {step.approvalId && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200">
                            <div className="font-mono">
                              Approval {step.approvalId}
                              {linkedApproval ? ` · status=${linkedApproval.status}` : ''}
                              {step.approvalAction ? ` · action=${step.approvalAction}` : ''}
                              {step.approvalDigest ? ` · digest=${step.approvalDigest.slice(0, 10)}…` : ''}
                            </div>
                            {linkedApproval?.status === 'pending' && onDecideApproval && (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={orchActionBusy === linkedApproval.id || state.emergencyStop}
                                  onClick={() =>
                                    void handleInlineApproval(
                                      linkedApproval.id,
                                      'approved',
                                      linkedApproval.digest
                                    )
                                  }
                                  className="rounded bg-emerald-500 px-2.5 py-1 font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                                >
                                  Approve &amp; Resume
                                </button>
                                <button
                                  type="button"
                                  disabled={orchActionBusy === linkedApproval.id}
                                  onClick={() =>
                                    void handleInlineApproval(
                                      linkedApproval.id,
                                      'rejected',
                                      linkedApproval.digest
                                    )
                                  }
                                  className="rounded border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                                >
                                  Reject
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        {step.toolCalls.length > 0 && (
                          <div className="space-y-1.5">
                            {step.toolCalls.map((tc) => {
                              const er = tc.executionResult;
                              const badgeClass = er
                                ? TOOL_RESULT_BADGE_MAP[er.status]
                                : 'border-slate-700/80 bg-slate-900 text-slate-300';
                              return (
                                <div
                                  key={tc.id}
                                  className="rounded border border-slate-800/80 bg-[#06090F] px-2.5 py-1.5 font-mono text-[10px] space-y-1"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Wrench className="h-2.5 w-2.5 text-cyan-400" />
                                      <span className="font-semibold text-slate-200">{tc.tool}</span>
                                      <span className={`rounded border px-1.5 py-0.5 ${badgeClass}`}>
                                        {er ? er.status : tc.status}
                                      </span>
                                      {tc.untrustedData && (
                                        <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 py-0.5 text-amber-300">
                                          untrusted-fenced
                                        </span>
                                      )}
                                      {(er?.approvalId || tc.approvalId) && (
                                        <span className="text-amber-200">
                                          approval={er?.approvalId ?? tc.approvalId}
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-slate-500 tabular-nums">
                                      {er?.executionId ? `${er.executionId} · ` : ''}
                                      {er?.durationMs ?? tc.durationMs}ms
                                    </span>
                                  </div>
                                  {er?.errorCode && (
                                    <div className="text-rose-300">
                                      {er.errorCode}
                                      {er.errorDescription ? `: ${er.errorDescription}` : ''}
                                    </div>
                                  )}
                                  {!er?.errorCode && tc.detail && (
                                    <div className="text-slate-400 truncate" title={tc.detail}>
                                      {tc.detail}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {step.uncertainOutcome && (
                          <div className="space-y-2 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200">
                            <div className="flex items-start gap-1.5">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                              <span>
                                Uncertain execution outcome (non-idempotent auto-retry disabled):{' '}
                                {step.uncertaintyReason ?? step.error ?? 'Verify host/side-effect state before re-running.'}
                              </span>
                            </div>
                            {onResolveUncertainStep && (
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <input
                                  type="text"
                                  value={resolveNotes[step.id] ?? ''}
                                  onChange={(e) =>
                                    setResolveNotes((prev) => ({ ...prev, [step.id]: e.target.value }))
                                  }
                                  placeholder="Optional verification note…"
                                  className="min-w-[180px] flex-1 rounded border border-amber-500/35 bg-[#06090F] px-2 py-1 text-[11px] text-slate-100 placeholder:text-slate-500"
                                />
                                <button
                                  type="button"
                                  disabled={orchActionBusy === `${activeOrchTask.id}:${step.id}`}
                                  onClick={() =>
                                    void handleResolveUncertain(
                                      activeOrchTask.id,
                                      step.id,
                                      'confirmed-applied'
                                    )
                                  }
                                  className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                                >
                                  Confirm Applied
                                </button>
                                <button
                                  type="button"
                                  disabled={orchActionBusy === `${activeOrchTask.id}:${step.id}`}
                                  onClick={() =>
                                    void handleResolveUncertain(
                                      activeOrchTask.id,
                                      step.id,
                                      'confirmed-not-applied'
                                    )
                                  }
                                  className="rounded border border-cyan-500/40 bg-cyan-500/15 px-2 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                                >
                                  Confirm Not Applied
                                </button>
                                <button
                                  type="button"
                                  disabled={orchActionBusy === `${activeOrchTask.id}:${step.id}`}
                                  onClick={() =>
                                    void handleResolveUncertain(
                                      activeOrchTask.id,
                                      step.id,
                                      'dismissed'
                                    )
                                  }
                                  className="rounded border border-slate-600 bg-slate-800/70 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                                >
                                  Dismiss
                                </button>
                              </div>
                            )}
                          </div>
                        )}

                        {step.untrustedWarnings.length > 0 && (
                          <div className="flex items-start gap-1.5 text-[11px] text-amber-300">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{step.untrustedWarnings.join(' ')}</span>
                          </div>
                        )}

                        {step.blockedReason && (
                          <div className="text-[11px] text-rose-300">{step.blockedReason}</div>
                        )}
                        {step.error && (
                          <div className="text-[11px] text-rose-300">{step.error}</div>
                        )}
                        {step.output && (
                          <div className="rounded border border-slate-800/80 bg-[#06090F] p-2 text-[11px] text-slate-300 whitespace-pre-wrap">
                            {step.output}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {activeOrchTask.finalOutput && (
                  <div className="border-t border-slate-800/80 pt-3">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Validated Final Output
                    </div>
                    <p className="mt-1.5 rounded border border-slate-800 bg-[#0B111C] p-3 text-xs leading-relaxed text-slate-200 whitespace-pre-wrap">
                      {activeOrchTask.finalOutput}
                    </p>
                  </div>
                )}

                {activeOrchTask.summary && !activeOrchTask.finalOutput && (
                  <div className="flex items-center gap-1.5 text-xs text-slate-300">
                    <Clock className="h-3.5 w-3.5 text-slate-400" />
                    <span>{activeOrchTask.summary}</span>
                  </div>
                )}

                {activeOrchTask.messages.length > 0 && (
                  <div className="border-t border-slate-800/80 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowMessages((v) => !v)}
                      className="font-mono text-[11px] text-cyan-300 hover:text-cyan-200"
                    >
                      {showMessages
                        ? `Hide A2A Messages (${activeOrchTask.messages.length})`
                        : `Inspect A2A Messages (${activeOrchTask.messages.length})`}
                    </button>
                    {showMessages && (
                      <ul className="mt-2 space-y-1.5 max-h-48 overflow-y-auto">
                        {activeOrchTask.messages.map((m) => (
                          <li
                            key={m.id}
                            className="rounded border border-slate-800 bg-[#0B111C] px-2.5 py-1.5 font-mono text-[10px] text-slate-300"
                          >
                            <span className="text-cyan-300">{m.messageType}</span> ·{' '}
                            {m.senderAgentId} → {m.recipientAgentId}:{' '}
                            <span className="text-slate-400">{m.context.slice(0, 140)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Agent Directory & Inspector */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.15fr_1fr]">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {state.agents.map((agent) => {
            const isActive = agent.id === selected?.id;
            const isWorkspace = agent.id === activeWorkspaceAgentId;
            const isEnabled = agent.enabled !== false;
            const agTheme = resolveAgentTheme(agent.id, agent);
            return (
              <button
                key={agent.id}
                type="button"
                onClick={() => setSelectedId(agent.id)}
                className={`rounded-xl border p-4 text-left transition-colors ${
                  isActive
                    ? 'border-cyan-500/60 bg-cyan-950/20'
                    : 'border-slate-800/80 bg-[#0B111C] hover:border-slate-700'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AgentEmblem
                      variant={agTheme.emblem.variant}
                      accentColor={agTheme.primaryAccent}
                      size={18}
                    />
                    <span className="text-sm font-semibold text-slate-100">{agent.name}</span>
                  </div>
                  <span
                    className={`font-mono text-[11px] ${
                      !isEnabled
                        ? 'text-rose-400'
                        : isWorkspace
                          ? 'text-cyan-300'
                          : agent.status === 'running'
                            ? 'text-emerald-300'
                            : 'text-slate-400'
                    }`}
                  >
                    {!isEnabled ? 'disabled' : isWorkspace ? 'workspace' : agent.status}
                  </span>
                </div>
                <div className="mt-1 text-xs" style={{ color: agTheme.primaryAccent }}>
                  {agent.role}
                  {agent.specialization ? ` · ${agent.specialization}` : ''}
                </div>
                <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-400">
                  {agent.description}
                </p>
                <div className="mt-3 flex items-center justify-between text-xs font-mono text-slate-400 tabular-nums">
                  <span>{formatPermissionLabel(agent.maxPermissionLevel)}</span>
                  <span>{agent.tools.length} tools</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Agent Inspector & Single-Agent Delegation */}
        <section className="space-y-5 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 h-fit">
          {selected && (
            <>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-100">
                    {selected.name}
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">{selected.description}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {onSelectWorkspaceAgent && (
                    <button
                      type="button"
                      onClick={() => onSelectWorkspaceAgent(selected.id)}
                      className="rounded-lg border border-sky-400/40 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/25 whitespace-nowrap"
                    >
                      {activeWorkspaceAgentId === selected.id
                        ? 'Active Workspace'
                        : 'Open Workspace'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void updateAgentPatch(selected.id, { enabled: selected.enabled === false })
                    }
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                      selected.enabled === false
                        ? 'border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                        : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    }`}
                  >
                    {selected.enabled === false ? 'Disabled' : 'Enabled'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs text-slate-400">
                  <span>Assigned Model</span>
                  <select
                    value={selected.modelId}
                    onChange={(e) => void updateAgentPatch(selected.id, { modelId: e.target.value })}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100"
                  >
                    {state.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="block space-y-1 text-xs text-slate-400">
                  <span>Permission Ceiling (Immutable)</span>
                  <div className="rounded-lg border border-slate-800 bg-[#06090F] px-2.5 py-2 font-mono text-xs text-slate-200">
                    {formatPermissionLabel(selected.maxPermissionLevel)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs font-mono text-slate-400 tabular-nums">
                <div className="rounded-lg border border-slate-800/80 bg-[#06090F] px-2.5 py-1.5">
                  Timeout: {selected.timeoutMs ?? 25000}ms
                </div>
                <div className="rounded-lg border border-slate-800/80 bg-[#06090F] px-2.5 py-1.5">
                  Max Iter: {selected.maxIterations ?? 3}
                </div>
                <div className="rounded-lg border border-slate-800/80 bg-[#06090F] px-2.5 py-1.5">
                  Max Tokens: {selected.maxTokens ?? 1600}
                </div>
              </div>

              <div className="text-xs text-slate-400">
                <span className="font-medium text-slate-300">Allowlisted Tools: </span>
                <span className="font-mono">{selected.tools.join(' · ') || 'none'}</span>
              </div>

              <div className="space-y-2 border-t border-slate-800/80 pt-4">
                <label className="block text-xs font-medium text-slate-300">
                  Direct Single-Agent Run ({selected.name})
                </label>
                <textarea
                  rows={3}
                  value={taskPrompt}
                  onChange={(e) => setTaskPrompt(e.target.value)}
                  placeholder={`Ask ${selected.name} to analyze, draft, or verify a task…`}
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500"
                />
                <button
                  type="button"
                  disabled={
                    runningId === selected.id ||
                    !taskPrompt.trim() ||
                    state.emergencyStop ||
                    selected.enabled === false
                  }
                  onClick={() => void handleRun(selected.id)}
                  className="flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:bg-slate-800 disabled:text-slate-500"
                >
                  <Play className="h-3.5 w-3.5" />
                  {runningId === selected.id ? 'Executing…' : 'Run Single Agent'}
                </button>
              </div>

              {selected.lastResult && (
                <div className="border-t border-slate-800/80 pt-4">
                  <div className="text-xs font-medium text-slate-300">Latest Output</div>
                  <p className="mt-1.5 rounded-lg border border-slate-800 bg-[#06090F] p-3 text-xs leading-relaxed text-slate-300 whitespace-pre-wrap">
                    {selected.lastResult}
                  </p>
                </div>
              )}

              {/* Per-Agent Independent Voice & Vocal Personality */}
              <div className="border-t border-slate-800/80 pt-4">
                <AgentVoiceEditor
                  agentId={selected.id}
                  agentName={selected.name}
                  state={state}
                  compact
                  onUpdated={onRefresh}
                />
              </div>

              {selected.isCustom && (
                <div className="border-t border-slate-800/80 pt-3 flex flex-wrap items-center justify-between gap-2">
                  {confirmDeleteAgentId === selected.id ? (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-rose-200">
                      <span>Eliminar agente? Modelos de voz partilhados serão preservados.</span>
                      <button
                        type="button"
                        onClick={() => void handleDeleteCustomAgent(selected.id)}
                        className="rounded bg-rose-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950"
                      >
                        Confirmar eliminação
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteAgentId(null)}
                        className="rounded border border-slate-600 px-2 py-1 text-[11px] text-slate-200"
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteAgentId(selected.id)}
                      className="inline-flex items-center gap-1.5 rounded border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3 w-3" /> Delete Custom Agent
                    </button>
                  )}
                </div>
              )}
            </>
          )}

          {state.agentRuns.length > 0 && (
            <div className="border-t border-slate-800/80 pt-4">
              <div className="text-xs font-medium text-slate-300">Recent Single-Agent Runs</div>
              <ul className="mt-2 divide-y divide-slate-800/70">
                {state.agentRuns.slice(0, 6).map((run) => (
                  <li key={run.id} className="py-2.5 text-xs">
                    <div className="flex items-center justify-between text-slate-200">
                      <span className="font-medium">{run.agentName}</span>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {run.status} · {run.durationMs ?? 0}ms
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-slate-400">{run.prompt}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>

      {/* Canonical Tool Catalog */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Wrench className="h-4 w-4 text-cyan-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Canonical Tool Catalog
            </h2>
            <span className="font-mono text-xs text-slate-400 tabular-nums">
              ({filteredCatalog.length}/{toolCatalog.length})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(['all', 'ready', 'approval-required', 'unsupported'] as const).map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => setShowCatalogFilter(filter)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  showCatalogFilter === filter
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-slate-700/80 bg-[#06090F] text-slate-400 hover:text-slate-200'
                }`}
              >
                {filter === 'all'
                  ? 'All'
                  : filter === 'ready'
                    ? 'Ready'
                    : filter === 'approval-required'
                      ? 'Approval-Gated'
                      : 'Unsupported'}
              </button>
            ))}
            {onRefreshToolCatalog && (
              <button
                type="button"
                disabled={catalogRefreshing}
                onClick={() => void handleRefreshCatalog()}
                className="flex items-center gap-1 rounded-lg border border-slate-700/80 bg-[#06090F] px-2.5 py-1 text-[11px] text-slate-300 hover:text-white disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${catalogRefreshing ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            )}
          </div>
        </div>

        {filteredCatalog.length === 0 ? (
          <p className="text-xs text-slate-500">
            No tools match the active filter.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {filteredCatalog.map((tool) => (
              <div
                key={tool.id}
                className="rounded-lg border border-slate-800/80 bg-[#06090F] p-3 text-xs space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-mono font-semibold text-slate-100 break-all">{tool.id}</span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] ${CATALOG_STATUS_BADGE_MAP[tool.status]}`}
                  >
                    {tool.status}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 leading-snug">{tool.description}</p>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-400">
                  <span>{tool.riskLevel}</span>
                  <span>· L{tool.requiredLevel}</span>
                  <span>· {tool.idempotent ? 'idempotent' : 'non-idempotent'}</span>
                  <span>· {tool.supportsCancellation ? 'cancellable' : 'non-cancellable'}</span>
                </div>
                <div className="font-mono text-[10px] text-slate-500 break-all">
                  args: {tool.argSchemaSummary}
                </div>
                {tool.unsupportedReason && (
                  <div className="rounded border border-slate-700/80 bg-slate-900/80 px-2 py-1 text-[10px] text-slate-300">
                    {tool.unsupportedReason}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* MCP Servers Panel */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-cyan-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              MCP Tool Servers
            </h2>
            <span className="font-mono text-xs text-slate-400 tabular-nums">
              ({mcpServers.filter((s) => !s.revoked).length} active)
            </span>
          </div>
          {onCreateMcpServer && (
            <button
              type="button"
              onClick={() => setShowAddMcp((v) => !v)}
              className="flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20"
            >
              <Plus className="h-3.5 w-3.5" />
              Add MCP Server
            </button>
          )}
        </div>

        {mcpFeedback && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rose-300" />
            <span>{mcpFeedback}</span>
          </div>
        )}

        {showAddMcp && (
          <form
            onSubmit={handleCreateMcp}
            className="grid grid-cols-1 gap-3 rounded-lg border border-cyan-500/35 bg-[#06090F] p-4 sm:grid-cols-2"
          >
            <input
              type="text"
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder="Server name (e.g. Local Docs MCP)"
              required
              className="rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-100"
            />
            <select
              value={mcpTransport}
              onChange={(e) => setMcpTransport(e.target.value as 'http' | 'stdio')}
              aria-label="MCP transport"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <option value="http">HTTP JSON-RPC</option>
              <option value="stdio">stdio (allowlisted binary, shell=false)</option>
            </select>

            {mcpTransport === 'http' ? (
              <>
                <input
                  type="url"
                  value={mcpEndpoint}
                  onChange={(e) => setMcpEndpoint(e.target.value)}
                  placeholder="http://127.0.0.1:4100/mcp"
                  required
                  className="rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-100 sm:col-span-2"
                />
                <input
                  type="password"
                  value={mcpBearerToken}
                  onChange={(e) => setMcpBearerToken(e.target.value)}
                  placeholder="Optional bearer token (stored encrypted in SecretStore)"
                  className="rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-100 sm:col-span-2"
                />
              </>
            ) : (
              <>
                <input
                  type="text"
                  value={mcpCommand}
                  onChange={(e) => setMcpCommand(e.target.value)}
                  placeholder="Allowlisted binary (node, npx, python, python3, uvx)"
                  required
                  className="rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-100"
                />
                <input
                  type="text"
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder="Space-separated args"
                  className="rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-100"
                />
                <input
                  type="text"
                  value={mcpEnvKeys}
                  onChange={(e) => setMcpEnvKeys(e.target.value)}
                  placeholder="Allowed env var names (comma-separated, e.g. API_URL)"
                  className="rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-100 sm:col-span-2"
                />
              </>
            )}

            <div className="flex items-center gap-2 sm:col-span-2">
              <button
                type="submit"
                disabled={mcpBusy === 'create'}
                className="rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
              >
                {mcpBusy === 'create' ? 'Registering…' : 'Register Server'}
              </button>
              <button
                type="button"
                onClick={() => setShowAddMcp(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {mcpServers.length === 0 ? (
          <p className="text-xs text-slate-500">
            No MCP servers configured. Discovered HIGH/CRITICAL tools are automatically blocked; external MCP outputs are fenced as untrusted.
          </p>
        ) : (
          <div className="space-y-3">
            {mcpServers.map((srv) => (
              <div
                key={srv.id}
                className="rounded-lg border border-slate-800/80 bg-[#06090F] p-4 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-100">{srv.name}</span>
                      <span className="font-mono text-[10px] text-slate-400">{srv.id}</span>
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${MCP_HEALTH_BADGE_MAP[srv.healthStatus]}`}
                      >
                        {srv.healthStatus}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">{srv.transport}</span>
                      {srv.hasCredentials && (
                        <span className="inline-flex items-center gap-1 rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
                          <KeyRound className="h-2.5 w-2.5" />
                          token stored
                        </span>
                      )}
                      {srv.activeOperations > 0 && (
                        <span className="font-mono text-[10px] text-amber-300 tabular-nums">
                          {srv.activeOperations} active
                        </span>
                      )}
                    </div>
                    <div className="mt-1 font-mono text-[10px] text-slate-500 break-all">
                      {srv.endpoint ?? srv.command ?? 'n/a'} · timeout={srv.timeoutMs}ms
                    </div>
                  </div>
                  {!srv.revoked && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {onDiscoverMcpServer && (
                        <button
                          type="button"
                          disabled={mcpBusy === `discover:${srv.id}` || !srv.enabled}
                          onClick={() => void handleDiscoverMcp(srv.id)}
                          className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                        >
                          {mcpBusy === `discover:${srv.id}` ? 'Discovering…' : 'Discover'}
                        </button>
                      )}
                      {onToggleMcpServer && (
                        <button
                          type="button"
                          disabled={mcpBusy === `toggle:${srv.id}`}
                          onClick={() => void handleToggleMcp(srv.id, !srv.enabled)}
                          className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                        >
                          {srv.enabled ? 'Disable' : 'Enable'}
                        </button>
                      )}
                      {onRevokeMcpServer && (
                        <button
                          type="button"
                          disabled={mcpBusy === `revoke:${srv.id}`}
                          onClick={() => void handleRevokeMcp(srv.id)}
                          className="flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" />
                          Revoke
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {srv.lastError && (
                  <div className="text-[11px] text-rose-300">{srv.lastError}</div>
                )}

                {srv.discoveredTools.length > 0 && (
                  <div className="space-y-1 border-t border-slate-800/80 pt-2">
                    {srv.discoveredTools.map((dt) => (
                      <div
                        key={dt.canonicalToolId}
                        className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px]"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={dt.registered ? 'text-emerald-300' : 'text-rose-300'}>
                            {dt.canonicalToolId}
                          </span>
                          <span className="text-slate-500">
                            {dt.riskLevel} · L{dt.requiredLevel}
                          </span>
                        </div>
                        <span className={dt.registered ? 'text-emerald-300' : 'text-rose-300'}>
                          {dt.registered ? 'registered' : dt.blockedReason ?? 'blocked'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
