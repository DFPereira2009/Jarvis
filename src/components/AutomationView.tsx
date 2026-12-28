import React, { useState } from 'react';
import { ArrowRight, Pause, Play, Sparkles } from 'lucide-react';
import type { OpenJarvisState, WorkspaceTab } from '../shared/types';
import { apiFetch } from '../utils/apiClient';
import { BrowserAgentPanel } from './BrowserAgentPanel';

interface AutomationViewProps {
  state: OpenJarvisState;
  onRefresh: () => Promise<void>;
  onCancelAutomation?: (id: string) => Promise<void>;
  onEmergencyStop?: () => void;
  onNavigate?: (tab: WorkspaceTab) => void;
}

export function AutomationView({
  state,
  onRefresh,
  onCancelAutomation,
  onEmergencyStop,
  onNavigate,
}: AutomationViewProps) {
  const [subTab, setSubTab] = useState<'workflows' | 'browser_agent'>('workflows');
  const [prompt, setPrompt] = useState('');
  const [creating, setCreating] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runMessage, setRunMessage] = useState<string | null>(null);

  const handleRun = async (id: string) => {
    setRunningId(id);
    try {
      const resp = await apiFetch(`/api/automations/${encodeURIComponent(id)}/run`, {
        method: 'POST',
      });
      const data = (await resp.json()) as {
        summary?: string;
        error?: string;
        log?: { status?: string; summary?: string };
      };
      setRunMessage(data.log?.summary ?? data.summary ?? data.error ?? 'Routine updated.');
      await onRefresh();
    } finally {
      setRunningId(null);
    }
  };

  const handleCancel = async (id: string) => {
    if (onCancelAutomation) {
      await onCancelAutomation(id);
    } else {
      await apiFetch(`/api/automations/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
    }
    setRunMessage('Cancellation signal sent to workflow.');
    await onRefresh();
  };

  const handleToggle = async (id: string, field: 'enabled' | 'paused', value: boolean) => {
    await apiFetch(`/api/automations/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [field]: value }),
    });
    await onRefresh();
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setCreating(true);
    try {
      const resp = await apiFetch('/api/automations/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: prompt.trim() }),
      });
      if (resp.ok) {
        setPrompt('');
        setRunMessage('Custom workflow created and ready to run.');
        await onRefresh();
      }
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Automation Studio
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Visual workflows, native Browser Agent, voice triggers, and approval-gated execution
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#06090F] p-1">
            <button
              type="button"
              onClick={() => setSubTab('workflows')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                subTab === 'workflows'
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Workflows
            </button>
            <button
              type="button"
              onClick={() => setSubTab('browser_agent')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                subTab === 'browser_agent'
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Browser Agent
            </button>
          </div>
          {state.executionPolicy?.scheduledExecutionEnabled === false && (
            <span className="font-mono text-[11px] text-slate-400">
              Scheduled execution disabled (manual triggers only)
            </span>
          )}
          {state.automationsKilled && (
            <span className="font-mono text-xs font-semibold text-rose-400">
              All automations halted by software Emergency Stop
            </span>
          )}
        </div>
      </div>

      {subTab === 'browser_agent' ? (
        <BrowserAgentPanel
          state={state}
          onEmergencyStop={() => {
            if (onEmergencyStop) onEmergencyStop();
          }}
          onOpenBrowserTab={onNavigate ? () => onNavigate('browser') : undefined}
          onOpenWorkspaceTab={onNavigate ? () => onNavigate('workspace') : undefined}
        />
      ) : (
        <>

      {/* Natural-language workflow creation */}
      <form
        onSubmit={handleGenerate}
        className="flex flex-col gap-3 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 sm:flex-row sm:items-center"
      >
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder='Descreva uma automação (ex: "Às 22h ativar modo silêncio e fazer backup local")'
          aria-label="Describe a workflow to create"
          className="flex-1 rounded-lg border border-slate-700 bg-[#06090F] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500"
        />
        <button
          type="submit"
          disabled={creating || !prompt.trim()}
          className="flex items-center justify-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:bg-slate-800 disabled:text-slate-500 whitespace-nowrap"
        >
          <Sparkles className="h-4 w-4" />
          {creating ? 'Building…' : 'Create Workflow'}
        </button>
      </form>

      {runMessage && (
        <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 px-4 py-2.5 text-xs text-cyan-200">
          {runMessage}
        </div>
      )}

      {/* Workflows Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {state.automations.map((wf) => (
          <article
            key={wf.id}
            className="flex flex-col justify-between rounded-xl border border-slate-800/80 bg-[#0B111C] p-5"
          >
            <div>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-100">
                    {wf.name}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    <span>{wf.trigger}</span>
                    {wf.voiceTrigger && (
                      <>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>&ldquo;{wf.voiceTrigger}&rdquo;</span>
                      </>
                    )}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{wf.runCount} runs</span>
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggle(wf.id, 'paused', !wf.paused)}
                    className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-500"
                  >
                    {wf.paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggle(wf.id, 'enabled', !wf.enabled)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                      wf.enabled
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-slate-700 bg-slate-900 text-slate-400'
                    }`}
                  >
                    {wf.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>
              </div>

              <p className="mt-2.5 text-xs leading-relaxed text-slate-400">{wf.description}</p>

              {/* Visual Flow Nodes */}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {wf.nodes.map((node, idx) => (
                  <React.Fragment key={node.id}>
                    <div
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        node.permissionLevel >= 2
                          ? 'border-amber-500/40 bg-amber-950/20 text-amber-200'
                          : 'border-slate-800 bg-[#06090F] text-slate-200'
                      }`}
                    >
                      <div className="font-medium">{node.label}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                        {node.type} · L{node.permissionLevel}
                      </div>
                    </div>
                    {idx < wf.nodes.length - 1 && (
                      <ArrowRight className="h-3.5 w-3.5 text-slate-600 shrink-0" />
                    )}
                  </React.Fragment>
                ))}
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-800/70 pt-3">
              <span className="text-xs text-slate-500">
                Error policy: {wf.errorHandling}
              </span>
              <div className="flex items-center gap-2">
                {runningId === wf.id && (
                  <button
                    type="button"
                    onClick={() => void handleCancel(wf.id)}
                    className="rounded-lg border border-rose-500/45 bg-rose-950/30 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-950/50"
                  >
                    Cancel Run
                  </button>
                )}
                <button
                  type="button"
                  disabled={!wf.enabled || wf.paused || state.emergencyStop || runningId === wf.id}
                  onClick={() => void handleRun(wf.id)}
                  className="flex items-center gap-1.5 rounded-lg bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 ring-1 ring-cyan-500/35 hover:bg-cyan-500/25 disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5" />
                  {runningId === wf.id ? 'Running…' : 'Run Now'}
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>

      {/* Execution History */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
        <h2 className="font-display text-base font-semibold text-slate-100">Execution History</h2>
        {state.automationLogs.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">
            No workflow runs recorded in this session yet. Click &ldquo;Run Now&rdquo; on any routine above.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-800/70">
            {state.automationLogs.slice(0, 12).map((log) => (
              <li key={log.id} className="space-y-1.5 py-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-medium text-slate-100">{log.workflowName}</span>
                    <span className="mx-2 text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-400">{log.summary}</span>
                  </div>
                  <span
                    className={`font-mono tabular-nums ${
                      log.status === 'completed'
                        ? 'text-emerald-300'
                        : log.status === 'paused-approval'
                          ? 'text-amber-300'
                          : log.status === 'unsupported'
                            ? 'text-slate-300'
                            : 'text-rose-300'
                    }`}
                  >
                    {log.status} · {log.durationMs}ms
                  </span>
                </div>
                {log.stepResults && log.stepResults.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {log.stepResults.map((step) => (
                      <span
                        key={`${log.id}-${step.nodeId}`}
                        title={step.detail}
                        className="rounded border border-slate-800 bg-[#06090F] px-2 py-0.5 font-mono text-[10px] text-slate-400"
                      >
                        {step.label}: {step.status} ({step.durationMs}ms)
                      </span>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
        </>
      )}
    </div>
  );
}
