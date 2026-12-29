import crypto from 'node:crypto';
import path from 'node:path';
import type {
  AvailabilitySlot,
  CalendarConflict,
  CalendarEvent,
  CalendarRecurrence,
  DocumentRevision,
  ProductivityStoreData,
  Project,
  ProjectSubtask,
  ProjectTask,
  ProjectTaskPriority,
  ProjectTaskStatus,
  WorkspaceDocument,
  WorkspaceFolder,
  WorkspaceSpace,
} from '../../src/shared/productivityTypes';
import type { OpenJarvisState } from '../../src/shared/types';
import { loadJsonSafe, writeJsonAtomic } from '../shared/safe-json-store';

const MAX_REVISIONS_PER_DOC = 50;

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export function createDefaultProductivityData(): ProductivityStoreData {
  const now = nowIso();
  const defaultSpaceId = 'space-personal';
  const defaultProjectId = 'proj-jarvis';
  return {
    schemaVersion: 1,
    spaces: [
      {
        id: defaultSpaceId,
        name: 'Personal Workspace',
        description: 'Local-first notes, drafts, research briefs, and documentation.',
        color: '#22d3ee',
        createdAt: now,
        updatedAt: now,
      },
    ],
    folders: [
      {
        id: 'folder-research',
        spaceId: defaultSpaceId,
        parentId: null,
        name: 'Research & Briefs',
        createdAt: now,
      },
    ],
    documents: [],
    projects: [
      {
        id: defaultProjectId,
        name: 'General Tasks',
        description: 'Everyday local tasks, milestones, and follow-ups.',
        color: '#38bdf8',
        archived: false,
        createdAt: now,
        updatedAt: now,
      },
    ],
    tasks: [],
    events: [],
    importedLegacyNoteIds: [],
    importedLegacyTaskIds: [],
    importedLegacyReminderIds: [],
    updatedAt: now,
  };
}

/**
 * Detects whether adding `dependsOnIds` to `taskId` would introduce a dependency cycle.
 */
export function hasTaskDependencyCycle(
  tasks: ProjectTask[],
  taskId: string,
  candidateDependsOn: string[]
): boolean {
  const adj = new Map<string, string[]>();
  for (const t of tasks) {
    adj.set(t.id, t.id === taskId ? candidateDependsOn : t.dependsOn);
  }
  if (!adj.has(taskId)) {
    adj.set(taskId, candidateDependsOn);
  }

  const visited = new Set<string>();
  const stack = new Set<string>();

  const dfs = (node: string): boolean => {
    if (stack.has(node)) return true;
    if (visited.has(node)) return false;
    visited.add(node);
    stack.add(node);
    for (const next of adj.get(node) ?? []) {
      if (dfs(next)) return true;
    }
    stack.delete(node);
    return false;
  };

  return dfs(taskId);
}

/**
 * Expands a single calendar event's occurrences within `[rangeStartMs, rangeEndMs]`.
 */
export function expandEventOccurrences(
  event: CalendarEvent,
  rangeStartMs: number,
  rangeEndMs: number,
  maxInstances = 60
): Array<{ event: CalendarEvent; occurrenceStart: string; occurrenceEnd: string; isRecurringInstance: boolean }> {
  const baseStart = Date.parse(event.startAt);
  const baseEnd = Date.parse(event.endAt);
  if (!Number.isFinite(baseStart) || !Number.isFinite(baseEnd) || baseEnd < baseStart) {
    return [];
  }
  const durationMs = Math.max(60_000, baseEnd - baseStart);
  const out: Array<{ event: CalendarEvent; occurrenceStart: string; occurrenceEnd: string; isRecurringInstance: boolean }> = [];

  if (event.recurrence === 'none') {
    if (baseEnd >= rangeStartMs && baseStart <= rangeEndMs) {
      out.push({
        event,
        occurrenceStart: new Date(baseStart).toISOString(),
        occurrenceEnd: new Date(baseEnd).toISOString(),
        isRecurringInstance: false,
      });
    }
    return out;
  }

  let cursor = new Date(baseStart);
  let safety = 0;
  while (cursor.getTime() <= rangeEndMs && out.length < maxInstances && safety < 500) {
    safety += 1;
    const occStartMs = cursor.getTime();
    const occEndMs = occStartMs + durationMs;
    if (occEndMs >= rangeStartMs && occStartMs <= rangeEndMs) {
      out.push({
        event,
        occurrenceStart: new Date(occStartMs).toISOString(),
        occurrenceEnd: new Date(occEndMs).toISOString(),
        isRecurringInstance: occStartMs !== baseStart,
      });
    }
    if (event.recurrence === 'daily') cursor.setDate(cursor.getDate() + 1);
    else if (event.recurrence === 'weekly') cursor.setDate(cursor.getDate() + 7);
    else if (event.recurrence === 'monthly') cursor.setMonth(cursor.getMonth() + 1);
    else break;
  }
  return out;
}

export function detectCalendarConflicts(
  events: CalendarEvent[],
  windowStartIso?: string,
  windowEndIso?: string
): CalendarConflict[] {
  const now = Date.now();
  const rangeStartMs = windowStartIso ? Date.parse(windowStartIso) : now - 7 * 86_400_000;
  const rangeEndMs = windowEndIso ? Date.parse(windowEndIso) : now + 60 * 86_400_000;
  const instances = events
    .filter((ev) => !ev.allDay)
    .flatMap((ev) => expandEventOccurrences(ev, rangeStartMs, rangeEndMs, 40));

  instances.sort((a, b) => Date.parse(a.occurrenceStart) - Date.parse(b.occurrenceStart));

  const conflicts: CalendarConflict[] = [];
  const seenPairs = new Set<string>();
  for (let i = 0; i < instances.length; i++) {
    const a = instances[i];
    const aStart = Date.parse(a.occurrenceStart);
    const aEnd = Date.parse(a.occurrenceEnd);
    for (let j = i + 1; j < instances.length; j++) {
      const b = instances[j];
      const bStart = Date.parse(b.occurrenceStart);
      if (bStart >= aEnd) break;
      if (a.event.id === b.event.id) continue;
      const bEnd = Date.parse(b.occurrenceEnd);
      const overlapStart = Math.max(aStart, bStart);
      const overlapEnd = Math.min(aEnd, bEnd);
      if (overlapEnd > overlapStart) {
        const pairKey = [a.event.id, b.event.id].sort().join('::') + `::${overlapStart}`;
        if (!seenPairs.has(pairKey)) {
          seenPairs.add(pairKey);
          conflicts.push({
            eventAId: a.event.id,
            eventATitle: a.event.title,
            eventBId: b.event.id,
            eventBTitle: b.event.title,
            overlapStart: new Date(overlapStart).toISOString(),
            overlapEnd: new Date(overlapEnd).toISOString(),
          });
        }
      }
    }
  }
  return conflicts;
}

/**
 * Cal.diy-style local availability slot finder.
 * Expands recurring calendar events, merges overlapping busy blocks (with optional buffer),
 * and emits free non-overlapping slots within the configured daily working window.
 */
export function findAvailableSlots(
  events: CalendarEvent[],
  options: {
    startIso: string;
    endIso: string;
    slotDurationMinutes?: number;
    bufferMinutes?: number;
    workdayStartHour?: number;
    workdayEndHour?: number;
    weekdaysOnly?: boolean;
    maxSlots?: number;
  }
): { ok: true; slots: AvailabilitySlot[] } | { ok: false; error: string } {
  const rangeStartMs = Date.parse(options.startIso);
  const rangeEndMs = Date.parse(options.endIso);
  if (!Number.isFinite(rangeStartMs) || !Number.isFinite(rangeEndMs) || rangeEndMs <= rangeStartMs) {
    return { ok: false, error: 'Invalid availability date range.' };
  }
  const maxRangeMs = 31 * 86_400_000;
  const clampedEndMs = Math.min(rangeEndMs, rangeStartMs + maxRangeMs);
  const slotMin = Math.max(5, Math.min(480, Math.floor(options.slotDurationMinutes ?? 30)));
  const slotMs = slotMin * 60_000;
  const bufferMs = Math.max(0, Math.min(120, Math.floor(options.bufferMinutes ?? 0))) * 60_000;
  const startHour = Math.max(0, Math.min(23, Math.floor(options.workdayStartHour ?? 9)));
  const endHour = Math.max(startHour + 1, Math.min(24, Math.floor(options.workdayEndHour ?? 18)));
  const weekdaysOnly = options.weekdaysOnly !== false;
  const maxSlots = Math.max(1, Math.min(100, Math.floor(options.maxSlots ?? 40)));

  // Collect busy intervals expanded from all events (including recurring)
  const busy: Array<{ start: number; end: number }> = [];
  for (const ev of events) {
    const occs = expandEventOccurrences(ev, rangeStartMs - bufferMs, clampedEndMs + bufferMs, 80);
    for (const occ of occs) {
      const s = Date.parse(occ.occurrenceStart) - bufferMs;
      const e = Date.parse(occ.occurrenceEnd) + bufferMs;
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) {
        busy.push({ start: s, end: e });
      }
    }
  }
  busy.sort((a, b) => a.start - b.start);

  // Merge overlapping busy intervals
  const merged: Array<{ start: number; end: number }> = [];
  for (const interval of busy) {
    const prev = merged[merged.length - 1];
    if (prev && interval.start <= prev.end) {
      prev.end = Math.max(prev.end, interval.end);
    } else {
      merged.push({ ...interval });
    }
  }

  const slots: AvailabilitySlot[] = [];
  const cursorDay = new Date(rangeStartMs);
  cursorDay.setHours(0, 0, 0, 0);

  while (cursorDay.getTime() <= clampedEndMs && slots.length < maxSlots) {
    const dow = cursorDay.getDay();
    if (!weekdaysOnly || (dow !== 0 && dow !== 6)) {
      const winStart = new Date(cursorDay);
      winStart.setHours(startHour, 0, 0, 0);
      const winEnd = new Date(cursorDay);
      winEnd.setHours(endHour, 0, 0, 0);

      let slotCursor = Math.max(winStart.getTime(), rangeStartMs);
      const dayEnd = Math.min(winEnd.getTime(), clampedEndMs);

      while (slotCursor + slotMs <= dayEnd && slots.length < maxSlots) {
        const candidateEnd = slotCursor + slotMs;
        const clash = merged.find((b) => b.start < candidateEnd && b.end > slotCursor);
        if (!clash) {
          slots.push({
            startAt: new Date(slotCursor).toISOString(),
            endAt: new Date(candidateEnd).toISOString(),
            durationMinutes: slotMin,
          });
          slotCursor = candidateEnd;
        } else {
          slotCursor = Math.max(slotCursor + 5 * 60_000, clash.end);
        }
      }
    }
    cursorDay.setDate(cursorDay.getDate() + 1);
  }

  return { ok: true, slots };
}

export class ProductivityStore {
  private readonly filePath: string;
  private data: ProductivityStoreData;
  private degradedReadOnly = false;
  private recoveryWarning: string | null = null;
  private quarantinedFile?: string;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'productivity.json');
    const loaded = this.load();
    this.data = loaded.data;
    this.degradedReadOnly = loaded.degradedReadOnly;
    this.quarantinedFile = loaded.quarantinedFile;
    this.recoveryWarning = loaded.error ?? null;
  }

  private migrate(raw: unknown): ProductivityStoreData {
    const base = createDefaultProductivityData();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    const obj = raw as Partial<ProductivityStoreData>;
    return {
      schemaVersion: 1,
      spaces: Array.isArray(obj.spaces) && obj.spaces.length > 0 ? obj.spaces : base.spaces,
      folders: Array.isArray(obj.folders) ? obj.folders : base.folders,
      documents: Array.isArray(obj.documents) ? obj.documents : [],
      projects: Array.isArray(obj.projects) && obj.projects.length > 0 ? obj.projects : base.projects,
      tasks: Array.isArray(obj.tasks) ? obj.tasks : [],
      events: Array.isArray(obj.events) ? obj.events : [],
      importedLegacyNoteIds: Array.isArray(obj.importedLegacyNoteIds) ? obj.importedLegacyNoteIds : [],
      importedLegacyTaskIds: Array.isArray(obj.importedLegacyTaskIds) ? obj.importedLegacyTaskIds : [],
      importedLegacyReminderIds: Array.isArray(obj.importedLegacyReminderIds) ? obj.importedLegacyReminderIds : [],
      updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : nowIso(),
    };
  }

  private isValidData(raw: unknown): raw is ProductivityStoreData {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const obj = raw as Partial<ProductivityStoreData>;
    return (
      Array.isArray(obj.spaces) &&
      Array.isArray(obj.folders) &&
      Array.isArray(obj.documents) &&
      Array.isArray(obj.projects) &&
      Array.isArray(obj.tasks) &&
      Array.isArray(obj.events)
    );
  }

  private load() {
    return loadJsonSafe<ProductivityStoreData>(this.filePath, {
      createDefault: createDefaultProductivityData,
      validate: (raw): raw is ProductivityStoreData => this.isValidData(raw),
      migrate: (raw) => this.migrate(raw),
      label: 'productivity.json',
    });
  }

  private save(next: ProductivityStoreData = this.data): void {
    next.updatedAt = nowIso();
    writeJsonAtomic(this.filePath, next, {
      isValidBackup: (raw) => this.isValidData(raw),
      degradedReadOnly: this.degradedReadOnly,
      label: 'productivity.json',
    });
    this.data = next;
  }

  public getRecoveryStatus(): { degradedReadOnly: boolean; warning: string | null; quarantinedFile?: string } {
    return {
      degradedReadOnly: this.degradedReadOnly,
      warning: this.recoveryWarning,
      quarantinedFile: this.quarantinedFile,
    };
  }

  public getSnapshot(): ProductivityStoreData {
    return JSON.parse(JSON.stringify(this.data)) as ProductivityStoreData;
  }

  /**
   * Non-destructively imports legacy Jarvis notes, tasks, and reminders once (idempotent).
   */
  public syncFromLegacyState(state: Pick<OpenJarvisState, 'notes' | 'tasks' | 'reminders'>): {
    importedNotes: number;
    importedTasks: number;
    importedReminders: number;
  } {
    let importedNotes = 0;
    let importedTasks = 0;
    let importedReminders = 0;
    const defaultSpaceId = this.data.spaces[0]?.id || 'space-personal';
    const defaultProjectId = this.data.projects[0]?.id || 'proj-jarvis';

    for (const note of state.notes ?? []) {
      if (this.data.importedLegacyNoteIds.includes(note.id)) continue;
      this.data.documents.push({
        id: `doc-legacy-${note.id}`,
        spaceId: defaultSpaceId,
        folderId: null,
        title: note.title || 'Untitled Note',
        content: note.content || '',
        format: 'markdown',
        tags: ['imported'],
        favorite: Boolean(note.pinned),
        archived: false,
        pinned: Boolean(note.pinned),
        source: 'legacy_note',
        revisions: [],
        createdAt: note.updatedAt || nowIso(),
        updatedAt: note.updatedAt || nowIso(),
      });
      this.data.importedLegacyNoteIds.push(note.id);
      importedNotes += 1;
    }

    for (const t of state.tasks ?? []) {
      if (this.data.importedLegacyTaskIds.includes(t.id)) continue;
      this.data.tasks.push({
        id: `task-legacy-${t.id}`,
        projectId: defaultProjectId,
        title: t.title,
        description: t.category ? `Imported from ${t.category}` : '',
        status: t.completed ? 'done' : 'todo',
        priority: t.priority === 'high' ? 'high' : t.priority === 'low' ? 'low' : 'medium',
        dueDate: null,
        tags: t.category ? [t.category.toLowerCase()] : ['imported'],
        assignee: 'Me',
        subtasks: [],
        dependsOn: [],
        source: 'legacy_task',
        createdAt: t.createdAt || nowIso(),
        updatedAt: nowIso(),
      });
      this.data.importedLegacyTaskIds.push(t.id);
      importedTasks += 1;
    }

    for (const rem of state.reminders ?? []) {
      if (this.data.importedLegacyReminderIds.includes(rem.id)) continue;
      const [hh, mm] = (rem.timeLabel || '09:00').split(':').map((v) => parseInt(v, 10));
      const start = new Date();
      start.setHours(Number.isFinite(hh) ? hh : 9, Number.isFinite(mm) ? mm : 0, 0, 0);
      const end = new Date(start.getTime() + 30 * 60_000);
      this.data.events.push({
        id: `evt-legacy-${rem.id}`,
        title: rem.title,
        description: rem.recurring ? `Imported reminder (${rem.recurring})` : 'Imported reminder',
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        allDay: false,
        recurrence: /daily/i.test(rem.recurring || '') ? 'daily' : 'none',
        reminderMinutes: 10,
        notifyLocal: Boolean(rem.active),
        source: 'legacy_reminder',
        createdAt: nowIso(),
        updatedAt: nowIso(),
      });
      this.data.importedLegacyReminderIds.push(rem.id);
      importedReminders += 1;
    }

    if (importedNotes > 0 || importedTasks > 0 || importedReminders > 0) {
      this.save();
    }
    return { importedNotes, importedTasks, importedReminders };
  }

  // ---- Spaces & Folders ----
  public createSpace(input: { name: string; description?: string; color?: string }): WorkspaceSpace {
    const now = nowIso();
    const space: WorkspaceSpace = {
      id: makeId('space'),
      name: String(input.name).trim().slice(0, 100),
      description: input.description?.trim().slice(0, 300),
      color: input.color || '#22d3ee',
      createdAt: now,
      updatedAt: now,
    };
    this.data.spaces.push(space);
    this.save();
    return space;
  }

  public createFolder(input: { spaceId: string; parentId?: string | null; name: string }): WorkspaceFolder {
    const spaceExists = this.data.spaces.some((s) => s.id === input.spaceId);
    const folder: WorkspaceFolder = {
      id: makeId('folder'),
      spaceId: spaceExists ? input.spaceId : this.data.spaces[0].id,
      parentId: input.parentId || null,
      name: String(input.name).trim().slice(0, 100),
      createdAt: nowIso(),
    };
    this.data.folders.push(folder);
    this.save();
    return folder;
  }

  // ---- Documents ----
  public createDocument(input: {
    spaceId?: string;
    folderId?: string | null;
    title: string;
    content?: string;
    format?: 'markdown' | 'rich';
    tags?: string[];
    source?: WorkspaceDocument['source'];
    sourceUrl?: string;
  }): WorkspaceDocument {
    const now = nowIso();
    const doc: WorkspaceDocument = {
      id: makeId('doc'),
      spaceId: input.spaceId || this.data.spaces[0]?.id || 'space-personal',
      folderId: input.folderId || null,
      title: String(input.title || 'Untitled Document').trim().slice(0, 200),
      content: String(input.content || ''),
      format: input.format === 'rich' ? 'rich' : 'markdown',
      tags: Array.isArray(input.tags)
        ? [...new Set(input.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 20)
        : [],
      favorite: false,
      archived: false,
      pinned: false,
      source: input.source || 'manual',
      sourceUrl: input.sourceUrl,
      revisions: [],
      createdAt: now,
      updatedAt: now,
      autosavedAt: now,
    };
    this.data.documents.unshift(doc);
    this.save();
    return doc;
  }

  public updateDocument(
    id: string,
    patch: Partial<Pick<WorkspaceDocument, 'title' | 'content' | 'folderId' | 'spaceId' | 'tags' | 'favorite' | 'archived' | 'pinned' | 'format'>>,
    options: { author?: string; recordRevision?: boolean; revisionSummary?: string } = {}
  ): WorkspaceDocument | null {
    const doc = this.data.documents.find((d) => d.id === id);
    if (!doc) return null;

    const contentChanged =
      (patch.content !== undefined && patch.content !== doc.content) ||
      (patch.title !== undefined && patch.title !== doc.title);

    if (options.recordRevision !== false && contentChanged) {
      const rev: DocumentRevision = {
        id: makeId('rev'),
        savedAt: doc.updatedAt,
        title: doc.title,
        content: doc.content,
        summary: options.revisionSummary,
        author: options.author || 'User',
      };
      doc.revisions = [rev, ...doc.revisions].slice(0, MAX_REVISIONS_PER_DOC);
    }

    if (patch.title !== undefined) doc.title = String(patch.title).trim().slice(0, 200) || 'Untitled Document';
    if (patch.content !== undefined) doc.content = String(patch.content);
    if (patch.spaceId !== undefined) doc.spaceId = patch.spaceId;
    if (patch.folderId !== undefined) doc.folderId = patch.folderId;
    if (patch.format === 'markdown' || patch.format === 'rich') doc.format = patch.format;
    if (Array.isArray(patch.tags)) {
      doc.tags = [...new Set(patch.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 20);
    }
    if (typeof patch.favorite === 'boolean') doc.favorite = patch.favorite;
    if (typeof patch.archived === 'boolean') doc.archived = patch.archived;
    if (typeof patch.pinned === 'boolean') doc.pinned = patch.pinned;

    const now = nowIso();
    doc.updatedAt = now;
    doc.autosavedAt = now;
    this.save();
    return doc;
  }

  public restoreDocumentRevision(docId: string, revisionId: string): WorkspaceDocument | null {
    const doc = this.data.documents.find((d) => d.id === docId);
    if (!doc) return null;
    const rev = doc.revisions.find((r) => r.id === revisionId);
    if (!rev) return null;
    return this.updateDocument(
      docId,
      { title: rev.title, content: rev.content },
      { author: 'Restore', recordRevision: true, revisionSummary: `Restored revision from ${rev.savedAt}` }
    );
  }

  public deleteDocument(id: string): boolean {
    const idx = this.data.documents.findIndex((d) => d.id === id);
    if (idx === -1) return false;
    this.data.documents.splice(idx, 1);
    this.save();
    return true;
  }

  // ---- Projects & Tasks ----
  public createProject(input: { name: string; description?: string; color?: string }): Project {
    const now = nowIso();
    const project: Project = {
      id: makeId('proj'),
      name: String(input.name).trim().slice(0, 120),
      description: input.description?.trim().slice(0, 500),
      color: input.color || '#38bdf8',
      archived: false,
      createdAt: now,
      updatedAt: now,
    };
    this.data.projects.push(project);
    this.save();
    return project;
  }

  public createTask(input: {
    projectId?: string;
    title: string;
    description?: string;
    status?: ProjectTaskStatus;
    priority?: ProjectTaskPriority;
    dueDate?: string | null;
    tags?: string[];
    assignee?: string;
    subtasks?: ProjectSubtask[];
    dependsOn?: string[];
    source?: ProjectTask['source'];
    sourceRef?: string;
  }): { ok: true; task: ProjectTask } | { ok: false; error: string } {
    const projectId =
      input.projectId && this.data.projects.some((p) => p.id === input.projectId)
        ? input.projectId
        : this.data.projects[0]?.id || 'proj-jarvis';
    const id = makeId('ptask');
    const dependsOn: string[] = [];
    if (Array.isArray(input.dependsOn)) {
      for (const depId of new Set(input.dependsOn)) {
        if (depId === id) {
          return { ok: false, error: 'A task cannot depend on itself.' };
        }
        if (!this.data.tasks.some((t) => t.id === depId)) {
          return { ok: false, error: `Referenced dependency task "${depId}" does not exist.` };
        }
        dependsOn.push(depId);
      }
    }
    if (hasTaskDependencyCycle(this.data.tasks, id, dependsOn)) {
      return { ok: false, error: 'Circular task dependency detected.' };
    }
    const now = nowIso();
    const task: ProjectTask = {
      id,
      projectId,
      title: String(input.title || 'Untitled Task').trim().slice(0, 200),
      description: String(input.description || '').slice(0, 4000),
      status: input.status || 'todo',
      priority: input.priority || 'medium',
      dueDate: input.dueDate || null,
      tags: Array.isArray(input.tags)
        ? [...new Set(input.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 15)
        : [],
      assignee: String(input.assignee || 'Me').trim().slice(0, 60),
      subtasks: Array.isArray(input.subtasks)
        ? input.subtasks.map((s) => ({
            id: s.id || makeId('sub'),
            title: String(s.title).trim().slice(0, 200),
            completed: Boolean(s.completed),
          }))
        : [],
      dependsOn,
      source: input.source || 'manual',
      sourceRef: input.sourceRef,
      createdAt: now,
      updatedAt: now,
    };
    this.data.tasks.unshift(task);
    this.save();
    return { ok: true, task };
  }

  public updateTask(
    id: string,
    patch: Partial<Omit<ProjectTask, 'id' | 'createdAt'>>
  ): { ok: true; task: ProjectTask } | { ok: false; error: string } {
    const task = this.data.tasks.find((t) => t.id === id);
    if (!task) return { ok: false, error: 'Task not found.' };
    if (patch.dependsOn !== undefined) {
      const cleanDeps: string[] = [];
      for (const depId of new Set(patch.dependsOn)) {
        if (depId === id) {
          return { ok: false, error: 'A task cannot depend on itself.' };
        }
        if (!this.data.tasks.some((t) => t.id === depId)) {
          return { ok: false, error: `Referenced dependency task "${depId}" does not exist.` };
        }
        cleanDeps.push(depId);
      }
      if (hasTaskDependencyCycle(this.data.tasks, id, cleanDeps)) {
        return { ok: false, error: 'Updating dependencies would create a circular dependency cycle.' };
      }
      task.dependsOn = cleanDeps;
    }
    if (patch.projectId !== undefined && this.data.projects.some((p) => p.id === patch.projectId)) {
      task.projectId = patch.projectId;
    }
    if (patch.title !== undefined) task.title = String(patch.title).trim().slice(0, 200) || task.title;
    if (patch.description !== undefined) task.description = String(patch.description).slice(0, 4000);
    if (patch.status !== undefined) task.status = patch.status;
    if (patch.priority !== undefined) task.priority = patch.priority;
    if (patch.dueDate !== undefined) task.dueDate = patch.dueDate;
    if (patch.tags !== undefined) {
      task.tags = [...new Set(patch.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 15);
    }
    if (patch.assignee !== undefined) task.assignee = String(patch.assignee).trim().slice(0, 60);
    if (Array.isArray(patch.subtasks)) task.subtasks = patch.subtasks;
    task.updatedAt = nowIso();
    this.save();
    return { ok: true, task };
  }

  public deleteTask(id: string): boolean {
    const idx = this.data.tasks.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    this.data.tasks.splice(idx, 1);
    for (const t of this.data.tasks) {
      t.dependsOn = t.dependsOn.filter((d) => d !== id);
    }
    this.save();
    return true;
  }

  // ---- Calendar Events ----
  public createEvent(input: {
    title: string;
    description?: string;
    startAt: string;
    endAt: string;
    allDay?: boolean;
    location?: string;
    recurrence?: CalendarRecurrence;
    reminderMinutes?: number | null;
    color?: string;
    linkedTaskId?: string | null;
    linkedProjectId?: string | null;
    notifyLocal?: boolean;
    source?: CalendarEvent['source'];
  }): { ok: true; event: CalendarEvent; conflicts: CalendarConflict[] } | { ok: false; error: string } {
    const startMs = Date.parse(input.startAt);
    const endMs = Date.parse(input.endAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
      return { ok: false, error: 'Invalid event start/end time range.' };
    }
    const now = nowIso();
    const event: CalendarEvent = {
      id: makeId('evt'),
      title: String(input.title || 'Untitled Event').trim().slice(0, 200),
      description: input.description?.trim().slice(0, 2000),
      startAt: new Date(startMs).toISOString(),
      endAt: new Date(endMs).toISOString(),
      allDay: Boolean(input.allDay),
      location: input.location?.trim().slice(0, 200),
      recurrence: input.recurrence || 'none',
      reminderMinutes:
        typeof input.reminderMinutes === 'number' && Number.isFinite(input.reminderMinutes)
          ? Math.max(0, Math.min(10080, Math.floor(input.reminderMinutes)))
          : null,
      color: input.color || '#22d3ee',
      linkedTaskId: input.linkedTaskId || null,
      linkedProjectId: input.linkedProjectId || null,
      notifyLocal: input.notifyLocal !== false,
      source: input.source || 'manual',
      createdAt: now,
      updatedAt: now,
    };
    this.data.events.push(event);
    this.save();
    const conflicts = detectCalendarConflicts(this.data.events, event.startAt, event.endAt).filter(
      (c) => c.eventAId === event.id || c.eventBId === event.id
    );
    return { ok: true, event, conflicts };
  }

  public updateEvent(
    id: string,
    patch: Partial<Omit<CalendarEvent, 'id' | 'createdAt'>>
  ): { ok: true; event: CalendarEvent; conflicts: CalendarConflict[] } | { ok: false; error: string } {
    const evt = this.data.events.find((e) => e.id === id);
    if (!evt) return { ok: false, error: 'Event not found.' };
    const nextStart = patch.startAt ? Date.parse(patch.startAt) : Date.parse(evt.startAt);
    const nextEnd = patch.endAt ? Date.parse(patch.endAt) : Date.parse(evt.endAt);
    if (!Number.isFinite(nextStart) || !Number.isFinite(nextEnd) || nextEnd < nextStart) {
      return { ok: false, error: 'Invalid event start/end time range.' };
    }
    if (patch.title !== undefined) evt.title = String(patch.title).trim().slice(0, 200) || evt.title;
    if (patch.description !== undefined) evt.description = patch.description?.trim().slice(0, 2000);
    evt.startAt = new Date(nextStart).toISOString();
    evt.endAt = new Date(nextEnd).toISOString();
    if (typeof patch.allDay === 'boolean') evt.allDay = patch.allDay;
    if (patch.location !== undefined) evt.location = patch.location?.trim().slice(0, 200);
    if (patch.recurrence) evt.recurrence = patch.recurrence;
    if (patch.reminderMinutes !== undefined) evt.reminderMinutes = patch.reminderMinutes;
    if (patch.color) evt.color = patch.color;
    if (patch.linkedTaskId !== undefined) evt.linkedTaskId = patch.linkedTaskId;
    if (patch.linkedProjectId !== undefined) evt.linkedProjectId = patch.linkedProjectId;
    if (typeof patch.notifyLocal === 'boolean') evt.notifyLocal = patch.notifyLocal;
    evt.updatedAt = nowIso();
    this.save();
    const conflicts = detectCalendarConflicts(this.data.events, evt.startAt, evt.endAt).filter(
      (c) => c.eventAId === evt.id || c.eventBId === evt.id
    );
    return { ok: true, event: evt, conflicts };
  }

  public deleteEvent(id: string): boolean {
    const idx = this.data.events.findIndex((e) => e.id === id);
    if (idx === -1) return false;
    this.data.events.splice(idx, 1);
    this.save();
    return true;
  }

  public searchAll(query: string): {
    documents: WorkspaceDocument[];
    tasks: ProjectTask[];
    events: CalendarEvent[];
  } {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return { documents: this.data.documents, tasks: this.data.tasks, events: this.data.events };
    return {
      documents: this.data.documents.filter(
        (d) =>
          d.title.toLowerCase().includes(q) ||
          d.content.toLowerCase().includes(q) ||
          d.tags.some((t) => t.includes(q))
      ),
      tasks: this.data.tasks.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          t.tags.some((tg) => tg.includes(q))
      ),
      events: this.data.events.filter(
        (e) => e.title.toLowerCase().includes(q) || (e.description || '').toLowerCase().includes(q)
      ),
    };
  }

  public getOverdueTasks(referenceIso = nowIso()): ProjectTask[] {
    const refMs = Date.parse(referenceIso);
    return this.data.tasks.filter((t) => {
      if (t.status === 'done' || !t.dueDate) return false;
      const dueMs = Date.parse(t.dueDate.length === 10 ? `${t.dueDate}T23:59:59Z` : t.dueDate);
      return Number.isFinite(dueMs) && dueMs < refMs;
    });
  }
}
