import React, { useState } from 'react';
import { Bot, Play, Plus } from 'lucide-react';
import type { AgentProfile, OpenJarvisState, PermissionLevel } from '../shared/types';
import { formatPermissionLabel } from '../shared/core';

interface AgentsViewProps {
  state: OpenJarvisState;
  onRefresh: () => Promise<void>;
}

export function AgentsView({ state, onRefresh }: AgentsViewProps) {
  const [selectedId, setSelectedId] = useState(state.agents[0]?.id ?? 'agent-main');
  const [taskPrompt, setTaskPrompt] = useState('');
  const [runningId, setRunningId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newModel, setNewModel] = useState(state.routingConfig.activeLocalModelId);
  const [newPerm, setNewPerm] = useState<PermissionLevel>(1);

  const selected: AgentProfile | undefined =
    state.agents.find((a) => a.id === selectedId) ?? state.agents[0];

  const handleRun = async (agentId: string) => {
    if (!taskPrompt.trim()) return;
    setRunningId(agentId);
    try {
      await fetch(`/api/agents/${encodeURIComponent(agentId)}/run`, {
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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newRole.trim()) return;
    const resp = await fetch('/api/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newName.trim(),
        role: newRole.trim(),
        description: newDesc.trim(),
        modelId: newModel,
        maxPermissionLevel: newPerm,
        tools: ['memory_store'],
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

  const updateAgentModel = async (agentId: string, modelId: string) => {
    await fetch(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId }),
    });
    await onRefresh();
  };

  const updateAgentPerm = async (agentId: string, maxPermissionLevel: PermissionLevel) => {
    await fetch(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxPermissionLevel }),
    });
    await onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Agent Workspace
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {state.agents.length} specialized agents governed by central permission ceilings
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

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.15fr_1fr]">
        {/* Agent Directory */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {state.agents.map((agent) => {
            const isActive = agent.id === selected?.id;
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
                    <Bot className={`h-4 w-4 ${isActive ? 'text-cyan-300' : 'text-slate-400'}`} />
                    <span className="text-sm font-semibold text-slate-100">{agent.name}</span>
                  </div>
                  <span className="font-mono text-xs text-slate-400">{agent.status}</span>
                </div>
                <div className="mt-1 text-xs text-cyan-300/90">{agent.role}</div>
                <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-400">
                  {agent.description}
                </p>
                <div className="mt-3 text-xs font-mono text-slate-400">
                  <span>{formatPermissionLabel(agent.maxPermissionLevel)}</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Agent Inspector & Delegation Console */}
        <section className="space-y-5 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 h-fit">
          {selected && (
            <>
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-100">
                  {selected.name}
                </h2>
                <p className="mt-1 text-xs text-slate-400">{selected.description}</p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-xs text-slate-400">
                  <span>Assigned Model</span>
                  <select
                    value={selected.modelId}
                    onChange={(e) => void updateAgentModel(selected.id, e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100"
                  >
                    {state.models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1 text-xs text-slate-400">
                  <span>Permission Ceiling</span>
                  <select
                    value={selected.maxPermissionLevel}
                    onChange={(e) =>
                      void updateAgentPerm(selected.id, Number(e.target.value) as PermissionLevel)
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100"
                  >
                    <option value={0}>Level 0 · Read-only</option>
                    <option value={1}>Level 1 · Reversible</option>
                    <option value={2}>Level 2 · Confirmation</option>
                    <option value={3}>Level 3 · Critical</option>
                  </select>
                </label>
              </div>

              <div className="text-xs text-slate-400">
                <span className="font-medium text-slate-300">Tools: </span>
                <span className="font-mono">{selected.tools.join(' · ') || 'none'}</span>
              </div>

              <div className="space-y-2 border-t border-slate-800/80 pt-4">
                <label className="block text-xs font-medium text-slate-300">
                  Delegate Task to {selected.name}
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
                  disabled={runningId === selected.id || !taskPrompt.trim() || state.emergencyStop}
                  onClick={() => void handleRun(selected.id)}
                  className="flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:bg-slate-800 disabled:text-slate-500"
                >
                  <Play className="h-3.5 w-3.5" />
                  {runningId === selected.id ? 'Executing…' : 'Delegate & Run'}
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
            </>
          )}

          {state.agentRuns.length > 0 && (
            <div className="border-t border-slate-800/80 pt-4">
              <div className="text-xs font-medium text-slate-300">Recent Delegations</div>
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
    </div>
  );
}
