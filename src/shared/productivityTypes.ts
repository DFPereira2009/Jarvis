export interface WorkspaceSpace {
  id: string;
  name: string;
  description?: string;
  color?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceFolder {
  id: string;
  spaceId: string;
  parentId?: string | null;
  name: string;
  createdAt: string;
}

export interface DocumentRevision {
  id: string;
  savedAt: string;
  title: string;
  content: string;
  summary?: string;
  author: string;
}

export interface WorkspaceDocument {
  id: string;
  spaceId: string;
  folderId?: string | null;
  title: string;
  content: string;
  format: 'markdown' | 'rich';
  tags: string[];
  favorite: boolean;
  archived: boolean;
  pinned?: boolean;
  source?: 'manual' | 'ai_draft' | 'research' | 'browser_agent' | 'content_studio' | 'legacy_note';
  sourceUrl?: string;
  revisions: DocumentRevision[];
  createdAt: string;
  updatedAt: string;
  autosavedAt?: string;
}

export type ProjectTaskStatus = 'backlog' | 'todo' | 'in_progress' | 'review' | 'done';
export type ProjectTaskPriority = 'urgent' | 'high' | 'medium' | 'low';

export interface ProjectSubtask {
  id: string;
  title: string;
  completed: boolean;
}

export interface Project {
  id: string;
  name: string;
  description?: string;
  color?: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectTask {
  id: string;
  projectId: string;
  title: string;
  description: string;
  status: ProjectTaskStatus;
  priority: ProjectTaskPriority;
  dueDate?: string | null; // YYYY-MM-DD or ISO datetime
  tags: string[];
  assignee: string; // local assignee label
  subtasks: ProjectSubtask[];
  dependsOn: string[]; // other task IDs (cycle-checked)
  source?: 'manual' | 'ai_plan' | 'browser_agent' | 'inbox' | 'legacy_task';
  sourceRef?: string;
  createdAt: string;
  updatedAt: string;
}

export type CalendarRecurrence = 'none' | 'daily' | 'weekly' | 'monthly';

export interface CalendarEvent {
  id: string;
  title: string;
  description?: string;
  startAt: string; // ISO string
  endAt: string; // ISO string
  allDay: boolean;
  location?: string;
  recurrence: CalendarRecurrence;
  reminderMinutes: number | null;
  color?: string;
  linkedTaskId?: string | null;
  linkedProjectId?: string | null;
  notifyLocal: boolean;
  source?: 'manual' | 'ai_plan' | 'legacy_reminder';
  createdAt: string;
  updatedAt: string;
}

export interface CalendarConflict {
  eventAId: string;
  eventATitle: string;
  eventBId: string;
  eventBTitle: string;
  overlapStart: string;
  overlapEnd: string;
}

export interface AvailabilitySlot {
  startAt: string;
  endAt: string;
  durationMinutes: number;
}

export interface ProductivityStoreData {
  schemaVersion: 1;
  spaces: WorkspaceSpace[];
  folders: WorkspaceFolder[];
  documents: WorkspaceDocument[];
  projects: Project[];
  tasks: ProjectTask[];
  events: CalendarEvent[];
  importedLegacyNoteIds: string[];
  importedLegacyTaskIds: string[];
  importedLegacyReminderIds: string[];
  updatedAt: string;
}
