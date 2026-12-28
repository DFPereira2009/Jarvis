import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  CalendarConflict,
  CalendarEvent,
  CalendarRecurrence,
  ProjectTask,
} from '../shared/productivityTypes';
import { apiFetch } from '../utils/apiClient';

interface EventOccurrence {
  event: CalendarEvent;
  occurrenceStart: string;
  occurrenceEnd: string;
  isRecurringInstance: boolean;
}

type CalendarMode = 'month' | 'week' | 'day';

function toLocalDateInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function startOfWeek(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = (copy.getDay() + 6) % 7; // Monday start
  copy.setDate(copy.getDate() - diff);
  return copy;
}

export function CalendarView() {
  const [mode, setMode] = useState<CalendarMode>('month');
  const [cursor, setCursor] = useState<Date>(() => new Date());
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [occurrences, setOccurrences] = useState<EventOccurrence[]>([]);
  const [conflicts, setConflicts] = useState<CalendarConflict[]>([]);
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [dueReminders, setDueReminders] = useState<Array<{
    key: string;
    eventId: string;
    title: string;
    occurrenceStart: string;
    reminderMinutes: number;
    firedAt: string;
  }>>([]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [startAt, setStartAt] = useState(() => {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 1);
    return toLocalDateInput(d.toISOString());
  });
  const [endAt, setEndAt] = useState(() => {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + 2);
    return toLocalDateInput(d.toISOString());
  });
  const [allDay, setAllDay] = useState(false);
  const [recurrence, setRecurrence] = useState<CalendarRecurrence>('none');
  const [reminderMinutes, setReminderMinutes] = useState<string>('15');
  const [notifyLocal, setNotifyLocal] = useState(true);
  const [linkedTaskId, setLinkedTaskId] = useState('');

  const rangeBounds = useMemo(() => {
    if (mode === 'day') {
      const start = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 0, 0, 0, 0);
      const end = new Date(start.getTime() + 86_400_000 - 1);
      return { start, end };
    }
    if (mode === 'week') {
      const start = startOfWeek(cursor);
      const end = new Date(start.getTime() + 7 * 86_400_000 - 1);
      return { start, end };
    }
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const gridStart = startOfWeek(first);
    const gridEnd = new Date(gridStart.getTime() + 42 * 86_400_000 - 1);
    return { start: gridStart, end: gridEnd };
  }, [cursor, mode]);

  const loadCalendar = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({
        start: rangeBounds.start.toISOString(),
        end: rangeBounds.end.toISOString(),
      });
      const [evResp, snapResp] = await Promise.all([
        apiFetch(`/api/productivity/events?${params.toString()}`),
        apiFetch('/api/productivity/snapshot'),
      ]);
      if (!evResp.ok) throw new Error('Failed to load calendar events.');
      const evData = await evResp.json();
      setEvents(Array.isArray(evData.events) ? evData.events : []);
      setOccurrences(Array.isArray(evData.occurrences) ? evData.occurrences : []);
      setConflicts(Array.isArray(evData.conflicts) ? evData.conflicts : []);

      if (snapResp.ok) {
        const snapData = await snapResp.json();
        setTasks(Array.isArray(snapData.tasks) ? snapData.tasks : []);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load calendar.');
    } finally {
      setLoading(false);
    }
  }, [rangeBounds.end, rangeBounds.start]);

  useEffect(() => {
    void loadCalendar();
  }, [loadCalendar]);

  const loadPendingReminders = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/productivity/reminders/pending');
      if (!resp.ok) return;
      const data = await resp.json();
      if (Array.isArray(data.reminders)) {
        setDueReminders(data.reminders);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    void loadPendingReminders();
    const timer = window.setInterval(() => {
      void loadPendingReminders();
    }, 30_000);
    const onReminderEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        key?: string;
        eventId?: string;
        title?: string;
        occurrenceStart?: string;
        reminderMinutes?: number;
        firedAt?: string;
      }>).detail;
      if (!detail?.key || !detail.title) return;
      setDueReminders((prev) => {
        if (prev.some((r) => r.key === detail.key)) return prev;
        return [
          {
            key: detail.key!,
            eventId: detail.eventId || '',
            title: detail.title!,
            occurrenceStart: detail.occurrenceStart || new Date().toISOString(),
            reminderMinutes: detail.reminderMinutes ?? 0,
            firedAt: detail.firedAt || new Date().toISOString(),
          },
          ...prev,
        ];
      });
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(`Jarvis Reminder: ${detail.title}`, {
            body: `Starts ${new Date(detail.occurrenceStart || Date.now()).toLocaleTimeString()}`,
          });
        } catch {
          // ignore runtime notification restriction
        }
      }
    };
    window.addEventListener('jarvis:productivity-reminder', onReminderEvent);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('jarvis:productivity-reminder', onReminderEvent);
    };
  }, [loadPendingReminders]);

  const handleAckReminder = async (key: string) => {
    const resp = await apiFetch('/api/productivity/reminders/ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    if (resp.ok) {
      setDueReminders((prev) => prev.filter((r) => r.key !== key));
    }
  };

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setDescription('');
    setLocation('');
    const s = new Date();
    s.setMinutes(0, 0, 0);
    s.setHours(s.getHours() + 1);
    const e = new Date(s.getTime() + 3_600_000);
    setStartAt(toLocalDateInput(s.toISOString()));
    setEndAt(toLocalDateInput(e.toISOString()));
    setAllDay(false);
    setRecurrence('none');
    setReminderMinutes('15');
    setNotifyLocal(true);
    setLinkedTaskId('');
  };

  const openEditEvent = (ev: CalendarEvent) => {
    setEditingId(ev.id);
    setTitle(ev.title);
    setDescription(ev.description || '');
    setLocation(ev.location || '');
    setStartAt(toLocalDateInput(ev.startAt));
    setEndAt(toLocalDateInput(ev.endAt));
    setAllDay(Boolean(ev.allDay));
    setRecurrence(ev.recurrence || 'none');
    setReminderMinutes(ev.reminderMinutes != null ? String(ev.reminderMinutes) : '');
    setNotifyLocal(Boolean(ev.notifyLocal));
    setLinkedTaskId(ev.linkedTaskId || '');
    setShowForm(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !startAt || !endAt) {
      setErrorMsg('Title, start time, and end time are required.');
      return;
    }
    const startIso = new Date(startAt).toISOString();
    const endIso = new Date(endAt).toISOString();
    if (Date.parse(endIso) < Date.parse(startIso)) {
      setErrorMsg('End time must be after start time.');
      return;
    }
    setErrorMsg(null);
    const payload = {
      title: title.trim(),
      description: description.trim() || undefined,
      location: location.trim() || undefined,
      startAt: startIso,
      endAt: endIso,
      allDay,
      recurrence,
      reminderMinutes: reminderMinutes === '' ? null : Math.max(0, Number(reminderMinutes) || 0),
      notifyLocal,
      linkedTaskId: linkedTaskId || null,
    };
    const resp = await apiFetch(
      editingId
        ? `/api/productivity/events/${encodeURIComponent(editingId)}`
        : '/api/productivity/events',
      {
        method: editingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setErrorMsg(data.error || 'Could not save event.');
      return;
    }
    const conflictCount = Array.isArray(data.conflicts) ? data.conflicts.length : 0;
    setNoticeMsg(
      conflictCount > 0
        ? `Event saved with ${conflictCount} scheduling conflict(s) detected.`
        : editingId
          ? 'Event updated.'
          : 'Event created.'
    );
    resetForm();
    setShowForm(false);
    await loadCalendar();
  };

  const handleDelete = async (id: string) => {
    const resp = await apiFetch(`/api/productivity/events/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!resp.ok) {
      setErrorMsg('Failed to delete event.');
      return;
    }
    setNoticeMsg('Event removed.');
    if (editingId === id) {
      resetForm();
      setShowForm(false);
    }
    await loadCalendar();
  };

  const handleShift = (dir: -1 | 1) => {
    const next = new Date(cursor);
    if (mode === 'day') next.setDate(next.getDate() + dir);
    else if (mode === 'week') next.setDate(next.getDate() + dir * 7);
    else next.setMonth(next.getMonth() + dir);
    setCursor(next);
  };

  const requestLocalNotification = async () => {
    if (typeof Notification === 'undefined') {
      setNoticeMsg('Local system notifications are unavailable in this browser runtime.');
      return;
    }
    const perm = await Notification.requestPermission();
    setNoticeMsg(
      perm === 'granted'
        ? 'Local reminders enabled via desktop notifications.'
        : `Notification permission is ${perm}.`
    );
  };

  const days = useMemo(() => {
    const list: Date[] = [];
    const total = mode === 'day' ? 1 : mode === 'week' ? 7 : 42;
    for (let i = 0; i < total; i++) {
      list.push(new Date(rangeBounds.start.getTime() + i * 86_400_000));
    }
    return list;
  }, [mode, rangeBounds.start]);

  const occurrencesByDay = useMemo(() => {
    const map = new Map<string, EventOccurrence[]>();
    for (const occ of occurrences) {
      const k = dayKey(new Date(occ.occurrenceStart));
      const arr = map.get(k) ?? [];
      arr.push(occ);
      map.set(k, arr);
    }
    return map;
  }, [occurrences]);

  const tasksByDay = useMemo(() => {
    const map = new Map<string, ProjectTask[]>();
    for (const task of tasks) {
      if (!task.dueDate || task.status === 'done') continue;
      const k = task.dueDate.slice(0, 10);
      const arr = map.get(k) ?? [];
      arr.push(task);
      map.set(k, arr);
    }
    return map;
  }, [tasks]);

  const todayKey = dayKey(new Date());
  const headerLabel =
    mode === 'day'
      ? cursor.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
      : cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Calendar &amp; Scheduling
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Local-first schedule with recurring events, task due dates, conflict checks, and reminders
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void requestLocalNotification()}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-300 hover:border-slate-500"
          >
            <Bell className="h-3.5 w-3.5" />
            Local Reminders
          </button>
          <button
            type="button"
            onClick={() => {
              resetForm();
              setShowForm((prev) => !prev);
            }}
            className="flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
          >
            <Plus className="h-4 w-4" />
            New Event
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}
      {noticeMsg && (
        <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 px-4 py-2.5 text-xs text-cyan-200">
          {noticeMsg}
        </div>
      )}

      {dueReminders.length > 0 && (
        <div className="rounded-xl border border-cyan-500/40 bg-cyan-950/25 p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-cyan-200">
            <Bell className="h-4 w-4" />
            Upcoming Reminders ({dueReminders.length})
          </div>
          <ul className="space-y-1.5">
            {dueReminders.slice(0, 5).map((r) => (
              <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 rounded border border-cyan-500/25 bg-[#06090F]/70 px-3 py-1.5 text-xs text-slate-100">
                <span>
                  <strong>{r.title}</strong> · {new Date(r.occurrenceStart).toLocaleString()} ({r.reminderMinutes}m notice)
                </span>
                <button
                  type="button"
                  onClick={() => void handleAckReminder(r.key)}
                  className="rounded border border-cyan-500/40 px-2 py-0.5 text-[11px] text-cyan-200 hover:bg-cyan-500/20"
                >
                  Dismiss
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {conflicts.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
            <AlertTriangle className="h-4 w-4" />
            {conflicts.length} scheduling conflict{conflicts.length === 1 ? '' : 's'} detected
          </div>
          <ul className="mt-2 space-y-1 text-xs text-amber-100/90">
            {conflicts.slice(0, 5).map((c, idx) => (
              <li key={`${c.eventAId}-${c.eventBId}-${idx}`}>
                &ldquo;{c.eventATitle}&rdquo; overlaps &ldquo;{c.eventBTitle}&rdquo; (
                {new Date(c.overlapStart).toLocaleString()} – {new Date(c.overlapEnd).toLocaleTimeString()})
              </li>
            ))}
          </ul>
        </div>
      )}

      {showForm && (
        <form
          onSubmit={handleSave}
          className="grid grid-cols-1 gap-3 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 md:grid-cols-2"
        >
          <div className="md:col-span-2 flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-slate-100">
              {editingId ? 'Edit Event' : 'Create Local Event'}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={() => void handleDelete(editingId)}
                className="flex items-center gap-1 rounded-lg border border-rose-500/40 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
            )}
          </div>
          <label className="space-y-1 text-xs text-slate-300 md:col-span-2">
            <span>Title</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              placeholder="Team sync, maintenance window, reminder..."
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
            />
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Start</span>
            <input
              type="datetime-local"
              value={startAt}
              onChange={(e) => setStartAt(e.target.value)}
              required
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
            />
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>End</span>
            <input
              type="datetime-local"
              value={endAt}
              onChange={(e) => setEndAt(e.target.value)}
              required
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
            />
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Recurrence</span>
            <select
              value={recurrence}
              onChange={(e) => setRecurrence(e.target.value as CalendarRecurrence)}
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
            >
              <option value="none">Does not repeat</option>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Reminder (minutes before)</span>
            <input
              type="number"
              min={0}
              max={10080}
              value={reminderMinutes}
              onChange={(e) => setReminderMinutes(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
            />
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Location</span>
            <input
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Optional"
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
            />
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Linked Project Task</span>
            <select
              value={linkedTaskId}
              onChange={(e) => setLinkedTaskId(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
            >
              <option value="">None</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} ({t.status})
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-slate-300 md:col-span-2">
            <span>Description</span>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
            />
          </label>
          <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4 text-xs text-slate-300">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={allDay}
                  onChange={(e) => setAllDay(e.target.checked)}
                />
                All day
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={notifyLocal}
                  onChange={(e) => setNotifyLocal(e.target.checked)}
                />
                Local notification
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setShowForm(false);
                }}
                className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:border-slate-500"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
              >
                {editingId ? 'Save Changes' : 'Create Event'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/80 bg-[#0B111C] px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleShift(-1)}
            aria-label="Previous period"
            className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:border-slate-500"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setCursor(new Date())}
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:border-slate-500"
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => handleShift(1)}
            aria-label="Next period"
            className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:border-slate-500"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <h2 className="ml-2 font-display text-base font-semibold text-slate-100">{headerLabel}</h2>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#06090F] p-1">
          {(['month', 'week', 'day'] as CalendarMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`rounded-md px-3 py-1 text-xs font-medium capitalize ${
                mode === m
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-8 text-center text-sm text-slate-400">
          Loading local schedule…
        </div>
      ) : (
        <div
          className={`grid gap-2 ${
            mode === 'day'
              ? 'grid-cols-1'
              : 'grid-cols-1 sm:grid-cols-2 md:grid-cols-7'
          }`}
        >
          {days.map((day) => {
            const key = dayKey(day);
            const dayOccs = occurrencesByDay.get(key) ?? [];
            const dayTasks = tasksByDay.get(key) ?? [];
            const inMonth = mode !== 'month' || day.getMonth() === cursor.getMonth();
            const isToday = key === todayKey;

            return (
              <div
                key={key}
                className={`min-h-[112px] rounded-xl border p-2.5 ${
                  isToday
                    ? 'border-cyan-500/50 bg-cyan-950/15'
                    : inMonth
                      ? 'border-slate-800/80 bg-[#0B111C]'
                      : 'border-slate-900 bg-[#06090F] opacity-60'
                }`}
              >
                <div className="mb-1.5 flex items-center justify-between">
                  <span className={`font-mono text-xs tabular-nums ${isToday ? 'font-bold text-cyan-300' : 'text-slate-300'}`}>
                    {mode === 'month'
                      ? day.getDate()
                      : day.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}
                  </span>
                  {dayOccs.length + dayTasks.length > 0 && (
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                      {dayOccs.length + dayTasks.length}
                    </span>
                  )}
                </div>

                <div className="space-y-1">
                  {dayOccs.map((occ, i) => {
                    const sourceEv = events.find((e) => e.id === occ.event.id) || occ.event;
                    return (
                      <button
                        key={`${occ.event.id}-${occ.occurrenceStart}-${i}`}
                        type="button"
                        onClick={() => openEditEvent(sourceEv)}
                        className="block w-full truncate rounded border border-cyan-500/30 bg-cyan-950/30 px-1.5 py-1 text-left text-[11px] text-cyan-100 hover:bg-cyan-900/40"
                        title={`${occ.event.title} (${new Date(occ.occurrenceStart).toLocaleTimeString()})`}
                      >
                        <span className="font-mono text-[10px] text-cyan-300">
                          {occ.event.allDay
                            ? 'ALL '
                            : `${new Date(occ.occurrenceStart).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} `}
                        </span>
                        {occ.event.title}
                      </button>
                    );
                  })}
                  {dayTasks.map((task) => (
                    <div
                      key={`task-${task.id}`}
                      className="flex items-center gap-1 truncate rounded border border-amber-500/30 bg-amber-950/20 px-1.5 py-0.5 text-[11px] text-amber-200"
                      title={`Task due: ${task.title}`}
                    >
                      <Clock className="h-3 w-3 shrink-0 text-amber-300" />
                      <span className="truncate">{task.title}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Upcoming events list */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
        <div className="flex items-center gap-2">
          <CalendarIcon className="h-4 w-4 text-cyan-400" />
          <h2 className="font-display text-base font-semibold text-slate-100">
            All Scheduled Events ({events.length})
          </h2>
        </div>
        {events.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">
            No events yet. Create your first local event above.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-800/70">
            {events.map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                <div>
                  <button
                    type="button"
                    onClick={() => openEditEvent(ev)}
                    className="font-medium text-slate-100 hover:text-cyan-300"
                  >
                    {ev.title}
                  </button>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                    {new Date(ev.startAt).toLocaleString()} – {new Date(ev.endAt).toLocaleTimeString()}
                    {ev.recurrence !== 'none' ? ` · repeats ${ev.recurrence}` : ''}
                    {ev.location ? ` · ${ev.location}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDelete(ev.id)}
                  aria-label={`Delete event ${ev.title}`}
                  className="rounded border border-slate-700 px-2 py-1 text-slate-400 hover:border-rose-500/50 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
