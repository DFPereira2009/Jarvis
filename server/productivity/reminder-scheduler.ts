import path from 'node:path';
import type { CalendarEvent } from '../../src/shared/productivityTypes';
import { loadJsonSafe, writeJsonAtomic } from '../shared/safe-json-store';
import { expandEventOccurrences, type ProductivityStore } from './productivity-store';

export interface FiredReminderRecord {
  key: string; // `${eventId}:${occurrenceStart}:${reminderMinutes}`
  eventId: string;
  title: string;
  occurrenceStart: string;
  reminderMinutes: number;
  firedAt: string;
}

interface ReminderStateData {
  schemaVersion: 1;
  deliveredKeys: string[];
  recentReminders: FiredReminderRecord[];
  updatedAt: string;
}

function createDefaultReminderState(): ReminderStateData {
  return {
    schemaVersion: 1,
    deliveredKeys: [],
    recentReminders: [],
    updatedAt: new Date().toISOString(),
  };
}

function validateReminderState(raw: unknown): raw is ReminderStateData {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Partial<ReminderStateData>;
  return Array.isArray(obj.deliveredKeys) && Array.isArray(obj.recentReminders);
}

/**
 * Server-side Calendar reminder scheduler (B1).
 * Works independently of whether the React UI is open, persists delivered reminder keys
 * to prevent duplicate alerts across restarts, and recalculates safely whenever events change.
 */
export class CalendarReminderScheduler {
  private readonly store: ProductivityStore;
  private readonly statePath: string;
  private readonly onReminderDue?: (reminder: FiredReminderRecord) => void;
  private readonly tickIntervalMs: number;
  private state: ReminderStateData;
  private degradedReadOnly = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly firedInProcess = new Set<string>();

  constructor(options: {
    dataDir: string;
    productivityStore: ProductivityStore;
    onReminderDue?: (reminder: FiredReminderRecord) => void;
    tickIntervalMs?: number;
  }) {
    this.store = options.productivityStore;
    this.statePath = path.join(options.dataDir, 'calendar-reminders-state.json');
    this.onReminderDue = options.onReminderDue;
    this.tickIntervalMs = Math.max(1000, options.tickIntervalMs ?? 15_000);
    const loaded = loadJsonSafe(this.statePath, {
      createDefault: createDefaultReminderState,
      validate: validateReminderState,
      label: 'calendar-reminders-state.json',
    });
    this.state = loaded.data;
    this.degradedReadOnly = loaded.degradedReadOnly;
    for (const k of this.state.deliveredKeys) {
      this.firedInProcess.add(k);
    }
  }

  private persist(): void {
    if (this.degradedReadOnly) return;
    this.state.updatedAt = new Date().toISOString();
    // Bound persisted history
    if (this.state.deliveredKeys.length > 1000) {
      this.state.deliveredKeys = this.state.deliveredKeys.slice(-1000);
    }
    if (this.state.recentReminders.length > 100) {
      this.state.recentReminders = this.state.recentReminders.slice(0, 100);
    }
    writeJsonAtomic(this.statePath, this.state, {
      isValidBackup: validateReminderState,
      degradedReadOnly: this.degradedReadOnly,
      label: 'calendar-reminders-state.json',
    });
  }

  public start(): void {
    if (this.timer) return;
    this.checkDueReminders();
    this.timer = setInterval(() => this.checkDueReminders(), this.tickIntervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public recalculate(): FiredReminderRecord[] {
    // Prune delivered keys for deleted events so edits/deletions cleanly stay in sync
    const snap = this.store.getSnapshot();
    const activeEventIds = new Set(snap.events.map((e) => e.id));
    const filtered = this.state.deliveredKeys.filter((k) => {
      const evId = k.split(':')[0];
      return activeEventIds.has(evId);
    });
    if (filtered.length !== this.state.deliveredKeys.length) {
      this.state.deliveredKeys = filtered;
      this.persist();
    }
    return this.checkDueReminders();
  }

  public getRecentReminders(limit = 20): FiredReminderRecord[] {
    return this.state.recentReminders.slice(0, Math.max(1, limit));
  }

  public acknowledgeReminder(key: string): boolean {
    const before = this.state.recentReminders.length;
    this.state.recentReminders = this.state.recentReminders.filter((r) => r.key !== key);
    if (this.state.recentReminders.length !== before) {
      this.persist();
      return true;
    }
    return false;
  }

  /**
   * Computes which reminders are due right now (`nowMs`) using UTC epoch math
   * (immune to DST jump ambiguities on recurring occurrences expanded via local/UTC dates).
   * Fires each `(eventId, occurrenceStart, reminderMinutes)` key at most once.
   */
  public checkDueReminders(nowMs: number = Date.now()): FiredReminderRecord[] {
    const snap = this.store.getSnapshot();
    const due: FiredReminderRecord[] = [];
    // Look 15 min behind to catch reminders after sleep/restart, and 24h ahead for upcoming occurrences
    const windowStartMs = nowMs - 15 * 60_000;
    const windowEndMs = nowMs + 24 * 60 * 60_000;

    for (const ev of snap.events) {
      if (typeof ev.reminderMinutes !== 'number' || !Number.isFinite(ev.reminderMinutes) || ev.reminderMinutes < 0) {
        continue;
      }
      const occurrences = expandEventOccurrences(ev, windowStartMs, windowEndMs, 10);
      for (const occ of occurrences) {
        const occStartMs = Date.parse(occ.occurrenceStart);
        if (!Number.isFinite(occStartMs)) continue;
        const triggerMs = occStartMs - ev.reminderMinutes * 60_000;
        // Fire if within [triggerMs, occStartMs + 5min] and not already fired
        if (nowMs >= triggerMs && nowMs <= occStartMs + 5 * 60_000) {
          const key = `${ev.id}:${occ.occurrenceStart}:${ev.reminderMinutes}`;
          if (this.firedInProcess.has(key) || this.state.deliveredKeys.includes(key)) {
            continue;
          }
          const record: FiredReminderRecord = {
            key,
            eventId: ev.id,
            title: ev.title,
            occurrenceStart: occ.occurrenceStart,
            reminderMinutes: ev.reminderMinutes,
            firedAt: new Date(nowMs).toISOString(),
          };
          this.firedInProcess.add(key);
          this.state.deliveredKeys.push(key);
          this.state.recentReminders.unshift(record);
          due.push(record);
          this.onReminderDue?.(record);
        }
      }
    }

    if (due.length > 0) {
      this.persist();
    }
    return due;
  }

  public removeEventReminders(eventId: string): void {
    const prefix = `${eventId}:`;
    const nextKeys = this.state.deliveredKeys.filter((k) => !k.startsWith(prefix));
    const nextRecent = this.state.recentReminders.filter((r) => r.eventId !== eventId);
    if (nextKeys.length !== this.state.deliveredKeys.length || nextRecent.length !== this.state.recentReminders.length) {
      this.state.deliveredKeys = nextKeys;
      this.state.recentReminders = nextRecent;
      for (const k of [...this.firedInProcess]) {
        if (k.startsWith(prefix)) this.firedInProcess.delete(k);
      }
      this.persist();
    }
  }
}

export function getReminderTriggerIso(event: CalendarEvent): string | null {
  if (typeof event.reminderMinutes !== 'number' || !Number.isFinite(event.reminderMinutes) || event.reminderMinutes < 0) {
    return null;
  }
  const start = Date.parse(event.startAt);
  if (!Number.isFinite(start)) return null;
  return new Date(start - event.reminderMinutes * 60_000).toISOString();
}
