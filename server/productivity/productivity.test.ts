import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInitialState } from '../../src/shared/seed';
import {
  ProductivityStore,
  detectCalendarConflicts,
  expandEventOccurrences,
  hasTaskDependencyCycle,
} from './productivity-store';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-prod-test-'));
}

test('ProductivityStore persists atomically and recovers from .bak after corruption', () => {
  const dir = makeTempDir();
  try {
    const store1 = new ProductivityStore(dir);
    const doc = store1.createDocument({ title: 'Architecture Notes', content: 'Initial draft', tags: ['v1'] });
    store1.updateDocument(doc.id, { content: 'Updated content v2' });

    // Corrupt primary JSON — should recover from .bak cleanly
    const jsonPath = path.join(dir, 'productivity.json');
    assert.equal(fs.existsSync(`${jsonPath}.bak`), true);
    fs.writeFileSync(jsonPath, '{corrupted json!!!', 'utf-8');

    const store2 = new ProductivityStore(dir);
    const recovered = store2.getSnapshot().documents.find((d) => d.id === doc.id);
    assert.ok(recovered);
    assert.equal(recovered?.title, 'Architecture Notes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncFromLegacyState imports notes, tasks, and reminders idempotently', () => {
  const dir = makeTempDir();
  try {
    const store = new ProductivityStore(dir);
    const legacy = createInitialState();
    legacy.notes = [{ id: 'n-1', title: 'Legacy Note', content: 'Keep safe', updatedAt: new Date().toISOString() }];
    legacy.tasks = [{ id: 't-1', title: 'Legacy Task', priority: 'high', completed: false, category: 'general', syncedToAndroid: false, createdAt: new Date().toISOString() }];
    legacy.reminders = [{ id: 'r-1', title: 'Legacy Reminder', timeLabel: '09:00', active: true }];

    store.syncFromLegacyState(legacy);
    const firstCounts = {
      docs: store.getSnapshot().documents.length,
      tasks: store.getSnapshot().tasks.length,
      events: store.getSnapshot().events.length,
    };
    assert.equal(firstCounts.docs, 1);
    assert.equal(firstCounts.tasks, 1);
    assert.equal(firstCounts.events, 1);

    // Re-running must NOT duplicate any imported record
    store.syncFromLegacyState(legacy);
    assert.equal(store.getSnapshot().documents.length, 1);
    assert.equal(store.getSnapshot().tasks.length, 1);
    assert.equal(store.getSnapshot().events.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Document revisions record changes and support exact restore', () => {
  const dir = makeTempDir();
  try {
    const store = new ProductivityStore(dir);
    const doc = store.createDocument({ title: 'Spec', content: 'Version 1' });
    const updated = store.updateDocument(doc.id, { content: 'Version 2' }, { recordRevision: true, revisionSummary: 'v2 edit' });
    assert.ok(updated);
    assert.ok(updated.revisions.length >= 1);
    const firstRev = updated.revisions[0];
    const restored = store.restoreDocumentRevision(doc.id, firstRev.id);
    assert.ok(restored);
    assert.equal(restored.content, 'Version 1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hasTaskDependencyCycle detects direct and transitive cycles and store rejects cyclic updates', () => {
  const dir = makeTempDir();
  try {
    const store = new ProductivityStore(dir);
    const a = store.createTask({ title: 'Task A' });
    const b = store.createTask({ title: 'Task B' });
    assert.equal(a.ok && b.ok, true);
    if (!a.ok || !b.ok) return;

    const c = store.createTask({ title: 'Task C', dependsOn: [b.task.id] });
    assert.equal(c.ok, true);
    if (!c.ok) return;

    const linkBA = store.updateTask(b.task.id, { dependsOn: [a.task.id] });
    assert.equal(linkBA.ok, true);

    // Transitive cycle: A -> C -> B -> A must be rejected
    assert.equal(hasTaskDependencyCycle(store.getSnapshot().tasks, a.task.id, [c.task.id]), true);
    const cyclicUpdate = store.updateTask(a.task.id, { dependsOn: [c.task.id] });
    assert.equal(cyclicUpdate.ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('expandEventOccurrences and detectCalendarConflicts handle recurring schedules and overlaps', () => {
  const baseStart = '2026-12-01T10:00:00.000Z';
  const baseEnd = '2026-12-01T11:00:00.000Z';
  const weekly = {
    id: 'ev-1',
    title: 'Weekly Review',
    startAt: baseStart,
    endAt: baseEnd,
    allDay: false,
    recurrence: 'weekly' as const,
    reminderMinutes: 15,
    notifyLocal: true,
    createdAt: baseStart,
    updatedAt: baseStart,
  };
  const overlap = {
    id: 'ev-2',
    title: 'Client Call',
    startAt: '2026-12-08T10:30:00.000Z',
    endAt: '2026-12-08T11:30:00.000Z',
    allDay: false,
    recurrence: 'none' as const,
    reminderMinutes: 10,
    notifyLocal: true,
    createdAt: baseStart,
    updatedAt: baseStart,
  };

  const expanded = expandEventOccurrences(
    weekly,
    Date.parse('2026-12-01T00:00:00.000Z'),
    Date.parse('2026-12-22T23:59:59.000Z')
  );
  assert.equal(expanded.length, 4);

  const conflicts = detectCalendarConflicts(
    [weekly, overlap],
    '2026-12-01T00:00:00.000Z',
    '2026-12-30T00:00:00.000Z'
  );
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].overlapStart, '2026-12-08T10:30:00.000Z');
  assert.equal(conflicts[0].overlapEnd, '2026-12-08T11:00:00.000Z');
});
