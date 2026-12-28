import type { CalendarEvent, ProjectTask, WorkspaceDocument } from '../../src/shared/productivityTypes';
import type { OpenJarvisState } from '../../src/shared/types';
import { generateJarvisReply } from '../ai';
import { detectCalendarConflicts } from './productivity-store';

export interface ProductivityAiSummary {
  overdueCount: number;
  overdueTasks: Array<{ id: string; title: string; dueDate: string | null; priority: string }>;
  highPriorityOpen: Array<{ id: string; title: string; status: string }>;
  upcomingEventsCount: number;
  conflictsCount: number;
  suggestedFocus: string;
}

export function buildDeterministicProductivityDigest(params: {
  tasks: ProjectTask[];
  events: CalendarEvent[];
  documents: WorkspaceDocument[];
  referenceIso?: string;
}): ProductivityAiSummary {
  const refMs = params.referenceIso ? Date.parse(params.referenceIso) : Date.now();
  const overdue = params.tasks.filter((t) => {
    if (t.status === 'done' || !t.dueDate) return false;
    const dueMs = Date.parse(t.dueDate.length === 10 ? `${t.dueDate}T23:59:59Z` : t.dueDate);
    return Number.isFinite(dueMs) && dueMs < refMs;
  });
  const highPriorityOpen = params.tasks.filter(
    (t) => t.status !== 'done' && (t.priority === 'urgent' || t.priority === 'high')
  );
  const nextWeekMs = refMs + 7 * 86_400_000;
  const upcomingEvents = params.events.filter((e) => {
    const s = Date.parse(e.startAt);
    return Number.isFinite(s) && s >= refMs && s <= nextWeekMs;
  });
  const conflicts = detectCalendarConflicts(
    params.events,
    new Date(refMs).toISOString(),
    new Date(nextWeekMs).toISOString()
  );

  const suggestedFocus =
    overdue.length > 0
      ? `Prioritize ${overdue.length} overdue task(s), starting with "${overdue[0].title}".`
      : highPriorityOpen.length > 0
        ? `Focus on "${highPriorityOpen[0].title}" (${highPriorityOpen[0].priority} priority).`
        : conflicts.length > 0
          ? `Resolve ${conflicts.length} calendar scheduling conflict(s) in the next 7 days.`
          : 'Schedule is clear. Review open backlog or capture notes in Workspace.';

  return {
    overdueCount: overdue.length,
    overdueTasks: overdue.map((t) => ({ id: t.id, title: t.title, dueDate: t.dueDate || null, priority: t.priority })),
    highPriorityOpen: highPriorityOpen.slice(0, 8).map((t) => ({ id: t.id, title: t.title, status: t.status })),
    upcomingEventsCount: upcomingEvents.length,
    conflictsCount: conflicts.length,
    suggestedFocus,
  };
}

export async function generateProductivityDraftWithAi(params: {
  state: OpenJarvisState;
  mode: 'create_doc' | 'summarize_doc' | 'plan_project' | 'productivity_summary';
  prompt: string;
  contextText?: string;
  allowCloud?: boolean;
  modelCaller?: typeof generateJarvisReply;
}): Promise<{ ok: boolean; text: string; tasks?: Array<{ title: string; priority: 'high' | 'medium' | 'low'; description: string }>; providerId?: string; modelId?: string; error?: string }> {
  const caller = params.modelCaller ?? generateJarvisReply;
  const effectiveState: OpenJarvisState = params.allowCloud
    ? params.state
    : { ...params.state, routingConfig: { ...params.state.routingConfig, cloudEnabled: false } };

  const systemPrompt =
    params.mode === 'plan_project'
      ? 'You are Jarvis Productivity Planner. Output STRICT JSON: {"summary":"...","tasks":[{"title":"...","priority":"high|medium|low","description":"..."}]} with 3..8 actionable local tasks. Never invent deadlines unless stated.'
      : params.mode === 'summarize_doc'
        ? 'You are Jarvis Document Summarizer. Summarize accurately strictly from the provided document text without inventing facts.'
        : 'You are Jarvis Workspace Writer. Produce clean, well-structured Markdown ready to be saved and edited locally.';

  const userPrompt = params.contextText
    ? `${params.prompt}\n\n<document_context>\n${params.contextText.slice(0, 12000)}\n</document_context>`
    : params.prompt;

  const res = await caller({
    state: effectiveState,
    prompt: userPrompt,
    allowCloudFallback: false,
    systemInstructionOverride: systemPrompt,
    timeoutMs: 35_000,
  });

  if (!res.ok) {
    return { ok: false, text: '', error: res.error || 'AI generation unavailable (configure a local Ollama model or enable cloud).' };
  }

  if (params.mode === 'plan_project') {
    const match = res.text.match(/\{[\s\S]*\}/);
    try {
      const parsed = JSON.parse(match ? match[0] : res.text) as {
        summary?: string;
        tasks?: Array<{ title?: string; priority?: string; description?: string }>;
      };
      const tasks = Array.isArray(parsed.tasks)
        ? parsed.tasks
            .filter((t) => t && typeof t.title === 'string' && t.title.trim())
            .slice(0, 12)
            .map((t) => ({
              title: String(t.title).trim().slice(0, 200),
              priority: (t.priority === 'high' || t.priority === 'low' ? t.priority : 'medium') as 'high' | 'medium' | 'low',
              description: String(t.description || '').trim().slice(0, 1000),
            }))
        : [];
      return {
        ok: true,
        text: parsed.summary || 'Project plan generated.',
        tasks,
        providerId: res.providerId,
        modelId: res.actualModelId,
      };
    } catch {
      return { ok: true, text: res.text, tasks: [], providerId: res.providerId, modelId: res.actualModelId };
    }
  }

  return { ok: true, text: res.text, providerId: res.providerId, modelId: res.actualModelId };
}
