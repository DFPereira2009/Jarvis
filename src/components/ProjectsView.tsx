import { useCallback, useEffect, useState } from 'react';
import {
  Calendar as CalendarIcon,
  CheckSquare,
  KanbanSquare,
  List,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  Project,
  ProjectTask,
  ProjectTaskPriority,
  ProjectTaskStatus,
} from '../shared/productivityTypes';
import { apiFetch } from '../utils/apiClient';

const COLUMNS: Array<{ id: ProjectTaskStatus; label: string }> = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'todo', label: 'To Do' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'review', label: 'Review' },
  { id: 'done', label: 'Done' },
];

const PRIORITY_COLORS: Record<ProjectTaskPriority, string> = {
  urgent: 'text-rose-300 border-rose-500/40 bg-rose-500/10',
  high: 'text-amber-300 border-amber-500/40 bg-amber-500/10',
  medium: 'text-cyan-300 border-cyan-500/40 bg-cyan-500/10',
  low: 'text-slate-300 border-slate-600 bg-slate-800/70',
};

export function ProjectsView() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'kanban' | 'list' | 'calendar'>('kanban');
  const [search, setSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');

  const [newProjectName, setNewProjectName] = useState('');
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<ProjectTaskPriority>('medium');
  const [newTaskDue, setNewTaskDue] = useState('');
  const [aiGoal, setAiGoal] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [subtaskDrafts, setSubtaskDrafts] = useState<Record<string, string>>({});
  const [depDrafts, setDepDrafts] = useState<Record<string, string>>({});

  const loadSnapshot = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/productivity/snapshot');
      if (!resp.ok) throw new Error('Failed to load projects.');
      const data = await resp.json();
      setProjects(Array.isArray(data.projects) ? data.projects : []);
      setTasks(Array.isArray(data.tasks) ? data.tasks : []);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load projects.');
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const handleCreateProject = async () => {
    if (!newProjectName.trim()) return;
    const resp = await apiFetch('/api/productivity/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newProjectName.trim() }),
    });
    const data = await resp.json();
    if (resp.ok && data.project) {
      setProjects((prev) => [...prev, data.project]);
      setSelectedProjectId(data.project.id);
      setNewProjectName('');
    }
  };

  const handleCreateTask = async () => {
    if (!newTaskTitle.trim()) return;
    setErrorMsg(null);
    const resp = await apiFetch('/api/productivity/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: selectedProjectId !== 'all' ? selectedProjectId : projects[0]?.id,
        title: newTaskTitle.trim(),
        priority: newTaskPriority,
        dueDate: newTaskDue || null,
      }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.task) {
      setErrorMsg(data.error || 'Failed to create task.');
      return;
    }
    setTasks((prev) => [data.task, ...prev]);
    setNewTaskTitle('');
    setNewTaskDue('');
  };

  const handleMoveStatus = async (taskId: string, status: ProjectTaskStatus) => {
    const resp = await apiFetch(`/api/productivity/tasks/${taskId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    const data = await resp.json();
    if (resp.ok && data.task) {
      setTasks((prev) => prev.map((t) => (t.id === taskId ? data.task : t)));
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    const resp = await apiFetch(`/api/productivity/tasks/${taskId}`, { method: 'DELETE' });
    if (resp.ok) {
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
    }
  };

  const handleToggleSubtask = async (task: ProjectTask, subId: string) => {
    const nextSubs = task.subtasks.map((s) => (s.id === subId ? { ...s, completed: !s.completed } : s));
    const resp = await apiFetch(`/api/productivity/tasks/${task.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subtasks: nextSubs }),
    });
    const data = await resp.json();
    if (resp.ok && data.task) {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task : t)));
    }
  };

  const handleAddSubtask = async (task: ProjectTask) => {
    const title = (subtaskDrafts[task.id] || '').trim();
    if (!title) return;
    setErrorMsg(null);
    const nextSubs = [...task.subtasks, { id: `sub-${Date.now()}`, title, completed: false }];
    const resp = await apiFetch(`/api/productivity/tasks/${task.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subtasks: nextSubs }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.task) {
      setErrorMsg(data.error || 'Failed to add subtask.');
      return;
    }
    setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task : t)));
    setSubtaskDrafts((prev) => ({ ...prev, [task.id]: '' }));
  };

  const handleRemoveSubtask = async (task: ProjectTask, subId: string) => {
    const nextSubs = task.subtasks.filter((s) => s.id !== subId);
    const resp = await apiFetch(`/api/productivity/tasks/${task.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subtasks: nextSubs }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.task) {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task : t)));
    }
  };

  const handleAddDependency = async (task: ProjectTask, depId: string) => {
    if (!depId) return;
    setErrorMsg(null);
    const nextDeps = Array.from(new Set([...task.dependsOn, depId]));
    const resp = await apiFetch(`/api/productivity/tasks/${task.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dependsOn: nextDeps }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.task) {
      setErrorMsg(data.error || 'Could not add dependency (possible cycle or missing task).');
      return;
    }
    setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task : t)));
    setDepDrafts((prev) => ({ ...prev, [task.id]: '' }));
    setNoticeMsg('Dependency added.');
  };

  const handleRemoveDependency = async (task: ProjectTask, depId: string) => {
    setErrorMsg(null);
    const nextDeps = task.dependsOn.filter((id) => id !== depId);
    const resp = await apiFetch(`/api/productivity/tasks/${task.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dependsOn: nextDeps }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.task) {
      setErrorMsg(data.error || 'Could not remove dependency.');
      return;
    }
    setTasks((prev) => prev.map((t) => (t.id === task.id ? data.task : t)));
  };

  const handleAiPlan = async () => {
    if (!aiGoal.trim()) return;
    setAiBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const resp = await apiFetch('/api/productivity/ai/assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'plan_project', prompt: aiGoal.trim() }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || 'AI planner unavailable (configure local Ollama or enable cloud).');
        return;
      }
      const proposed = Array.isArray(data.tasks) ? data.tasks : [];
      if (proposed.length === 0) {
        setNoticeMsg(data.text || 'AI returned no structured tasks.');
        return;
      }
      let added = 0;
      for (const item of proposed) {
        const tResp = await apiFetch('/api/productivity/tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: selectedProjectId !== 'all' ? selectedProjectId : projects[0]?.id,
            title: item.title,
            description: item.description,
            priority: item.priority || 'medium',
            source: 'ai_plan',
          }),
        });
        const tData = await tResp.json();
        if (tResp.ok && tData.task) {
          setTasks((prev) => [tData.task, ...prev]);
          added += 1;
        }
      }
      setAiGoal('');
      setNoticeMsg(`Created ${added} task(s) from AI project plan.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI plan failed.');
    } finally {
      setAiBusy(false);
    }
  };

  const filteredTasks = tasks.filter((t) => {
    if (selectedProjectId !== 'all' && t.projectId !== selectedProjectId) return false;
    if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.tags.some((tg) => tg.includes(q))
      );
    }
    return true;
  });

  const overdueCount = filteredTasks.filter(
    (t) => t.status !== 'done' && t.dueDate && Date.parse(`${t.dueDate}T23:59:59Z`) < Date.now()
  ).length;

  return (
    <div className="flex h-full flex-col gap-4 p-4 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">Projects & Tasks</h2>
          <p className="text-xs text-slate-400">
            Local project board with List, Kanban, and Calendar views, subtasks, priorities, and dependencies.
            {overdueCount > 0 && <span className="ml-2 text-rose-300">· {overdueCount} overdue</span>}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 p-1 text-xs">
          {[
            ['kanban', 'Kanban', KanbanSquare],
            ['list', 'List', List],
            ['calendar', 'Due Dates', CalendarIcon],
          ].map(([id, label, Icon]) => {
            const Ic = Icon as typeof List;
            return (
              <button
                key={id as string}
                onClick={() => setViewMode(id as 'kanban' | 'list' | 'calendar')}
                className={`flex items-center gap-1 rounded-md px-2.5 py-1 ${
                  viewMode === id ? 'bg-cyan-600/30 text-cyan-200' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Ic className="h-3.5 w-3.5" />
                {label as string}
              </button>
            );
          })}
        </div>
      </div>

      {errorMsg && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{errorMsg}</div>}
      {noticeMsg && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">{noticeMsg}</div>}

      {/* Quick create bar */}
      <div className="grid gap-3 rounded-xl border border-slate-700/60 bg-slate-900/60 p-3 md:grid-cols-12">
        <select
          value={selectedProjectId}
          onChange={(e) => setSelectedProjectId(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 md:col-span-2"
        >
          <option value="all">All Projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input
          value={newTaskTitle}
          onChange={(e) => setNewTaskTitle(e.target.value)}
          placeholder="New task title..."
          onKeyDown={(e) => e.key === 'Enter' && void handleCreateTask()}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 md:col-span-4"
        />
        <select
          value={newTaskPriority}
          onChange={(e) => setNewTaskPriority(e.target.value as ProjectTaskPriority)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 md:col-span-2"
        >
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <input
          type="date"
          value={newTaskDue}
          onChange={(e) => setNewTaskDue(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 md:col-span-2"
        />
        <button
          onClick={handleCreateTask}
          className="flex items-center justify-center gap-1 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-500 md:col-span-2"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Task
        </button>
      </div>

      {/* Filters + New project + AI Goal */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter tasks..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-2.5 text-xs text-slate-200"
          />
        </div>
        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-300"
        >
          <option value="all">All Priorities</option>
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <div className="flex gap-1">
          <input
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            placeholder="New project..."
            className="w-36 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200"
          />
          <button
            onClick={handleCreateProject}
            className="rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
          >
            + Project
          </button>
        </div>
        <div className="flex gap-1">
          <input
            value={aiGoal}
            onChange={(e) => setAiGoal(e.target.value)}
            placeholder="Break goal into tasks (AI)..."
            className="w-48 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200"
          />
          <button
            onClick={handleAiPlan}
            disabled={aiBusy || !aiGoal.trim()}
            className="flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1.5 text-xs text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {aiBusy ? 'Planning...' : 'Plan'}
          </button>
        </div>
      </div>

      {/* Views */}
      {viewMode === 'kanban' ? (
        <div className="grid min-h-0 flex-1 gap-3 overflow-x-auto md:grid-cols-5">
          {COLUMNS.map((col) => {
            const colTasks = filteredTasks.filter((t) => t.status === col.id);
            return (
              <div key={col.id} className="flex min-w-[210px] flex-col gap-2 rounded-xl border border-slate-800 bg-slate-900/50 p-2.5">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-300">
                  <span>{col.label}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-400">{colTasks.length}</span>
                </div>
                <div className="flex-1 space-y-2 overflow-y-auto">
                  {colTasks.map((task) => (
                    <div key={task.id} className="space-y-1.5 rounded-lg border border-slate-700/70 bg-slate-950/70 p-2.5 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-medium text-slate-100">{task.title}</span>
                        <button onClick={() => handleDeleteTask(task.id)} className="text-slate-500 hover:text-rose-400">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className={`rounded border px-1.5 py-0.5 uppercase ${PRIORITY_COLORS[task.priority]}`}>
                          {task.priority}
                        </span>
                        {task.dueDate && <span className="text-slate-400">{task.dueDate}</span>}
                        {task.dependsOn.length > 0 && (
                          <span className="text-amber-300">deps:{task.dependsOn.length}</span>
                        )}
                      </div>
                      {task.subtasks.length > 0 && (
                        <div className="space-y-1 pt-1">
                          {task.subtasks.map((s) => (
                            <div key={s.id} className="flex items-center justify-between gap-1 text-[11px] text-slate-400">
                              <button
                                onClick={() => handleToggleSubtask(task, s.id)}
                                className="flex min-w-0 items-center gap-1.5 hover:text-slate-200"
                              >
                                <CheckSquare className={`h-3 w-3 shrink-0 ${s.completed ? 'text-emerald-400' : 'text-slate-600'}`} />
                                <span className={`truncate ${s.completed ? 'line-through opacity-60' : ''}`}>{s.title}</span>
                              </button>
                              <button
                                onClick={() => void handleRemoveSubtask(task, s.id)}
                                title="Remove subtask"
                                className="text-slate-600 hover:text-rose-400"
                              >
                                ×
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-1 pt-0.5">
                        <button
                          type="button"
                          onClick={() => setExpandedTaskId((prev) => (prev === task.id ? null : task.id))}
                          className="text-[10px] text-cyan-300 hover:underline"
                        >
                          {expandedTaskId === task.id ? 'Hide details' : 'Subtasks & deps'}
                        </button>
                      </div>
                      {expandedTaskId === task.id && (
                        <div className="space-y-2 rounded border border-slate-800 bg-slate-900/70 p-2">
                          <div className="flex gap-1">
                            <input
                              value={subtaskDrafts[task.id] || ''}
                              onChange={(e) => setSubtaskDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))}
                              onKeyDown={(e) => e.key === 'Enter' && void handleAddSubtask(task)}
                              placeholder="Add subtask..."
                              className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 text-[10px] text-slate-100"
                            />
                            <button
                              type="button"
                              onClick={() => void handleAddSubtask(task)}
                              className="rounded border border-cyan-500/40 px-1.5 py-0.5 text-[10px] text-cyan-200"
                            >
                              +
                            </button>
                          </div>
                          <div className="space-y-1">
                            <div className="text-[10px] font-medium text-slate-400">Dependencies</div>
                            {task.dependsOn.map((depId) => {
                              const depTask = tasks.find((x) => x.id === depId);
                              return (
                                <div key={depId} className="flex items-center justify-between gap-1 text-[10px] text-amber-200">
                                  <span className="truncate">{depTask ? depTask.title : depId}</span>
                                  <button
                                    type="button"
                                    onClick={() => void handleRemoveDependency(task, depId)}
                                    className="text-slate-400 hover:text-rose-400"
                                  >
                                    ×
                                  </button>
                                </div>
                              );
                            })}
                            <div className="flex gap-1">
                              <select
                                value={depDrafts[task.id] || ''}
                                onChange={(e) => setDepDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))}
                                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-[10px] text-slate-200"
                              >
                                <option value="">Depends on…</option>
                                {tasks
                                  .filter((cand) => cand.id !== task.id && !task.dependsOn.includes(cand.id))
                                  .map((cand) => (
                                    <option key={cand.id} value={cand.id}>
                                      {cand.title}
                                    </option>
                                  ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => void handleAddDependency(task, depDrafts[task.id] || '')}
                                className="rounded border border-amber-500/40 px-1.5 py-0.5 text-[10px] text-amber-200"
                              >
                                Add
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                      <select
                        value={task.status}
                        onChange={(e) => handleMoveStatus(task.id, e.target.value as ProjectTaskStatus)}
                        className="mt-1 w-full rounded border border-slate-800 bg-slate-900 px-1.5 py-1 text-[10px] text-slate-300"
                      >
                        {COLUMNS.map((c) => (
                          <option key={c.id} value={c.id}>
                            Move → {c.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      ) : viewMode === 'list' ? (
        <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-slate-700/60 bg-slate-900/60">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400">
              <tr>
                <th className="p-3">Task</th>
                <th className="p-3">Status</th>
                <th className="p-3">Priority</th>
                <th className="p-3">Due</th>
                <th className="p-3">Source</th>
                <th className="p-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredTasks.map((t) => (
                <tr key={t.id} className="hover:bg-slate-800/30">
                  <td className="p-3 font-medium text-slate-100">{t.title}</td>
                  <td className="p-3">
                    <select
                      value={t.status}
                      onChange={(e) => handleMoveStatus(t.id, e.target.value as ProjectTaskStatus)}
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
                    >
                      {COLUMNS.map((c) => (
                        <option key={c.id} value={c.id}>{c.label}</option>
                      ))}
                    </select>
                  </td>
                  <td className="p-3">
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] uppercase ${PRIORITY_COLORS[t.priority]}`}>
                      {t.priority}
                    </span>
                  </td>
                  <td className="p-3 text-slate-400">{t.dueDate || '—'}</td>
                  <td className="p-3 text-slate-400">{t.source || 'manual'}</td>
                  <td className="p-3 text-right">
                    <button onClick={() => handleDeleteTask(t.id)} className="text-slate-500 hover:text-rose-400">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto rounded-xl border border-slate-700/60 bg-slate-900/60 p-4">
          {filteredTasks
            .filter((t) => t.dueDate)
            .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''))
            .map((t) => (
              <div key={t.id} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs">
                <div>
                  <span className="font-semibold text-cyan-300">{t.dueDate}</span>
                  <span className="ml-3 text-slate-100">{t.title}</span>
                </div>
                <span className="text-slate-400">{t.status}</span>
              </div>
            ))}
          {filteredTasks.filter((t) => t.dueDate).length === 0 && (
            <p className="text-xs text-slate-500">No tasks have due dates assigned yet.</p>
          )}
        </div>
      )}
    </div>
  );
}
