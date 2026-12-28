import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVE_TAB_STORAGE_KEY,
  NAV_GROUPS,
  NAV_ITEMS,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  isValidWorkspaceTab,
  persistActiveTab,
  persistSidebarCollapsed,
  readPersistedActiveTab,
  readSidebarCollapsed,
} from './navigation';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

test('Sidebar navigation preserves all existing destinations and adds browser, chat, integrations', () => {
  const ids = new Set(NAV_ITEMS.map((i) => i.id));
  for (const required of [
    'hud',
    'browser',
    'chat',
    'dashboard',
    'agents',
    'automation',
    'memory',
    'ai',
    'optimizer',
    'printers',
    'recorder',
    'research',
    'workspace',
    'projects',
    'calendar',
    'content',
    'inbox',
    'devices',
    'integrations',
    'settings',
  ]) {
    assert.ok(ids.has(required as never), `Missing nav destination: ${required}`);
  }
  assert.equal(NAV_GROUPS.map((g) => g.id).join(','), 'main,tools,system');
  // Do not invent fake unimplemented routes
  assert.equal(isValidWorkspaceTab('files'), false);
  assert.equal(isValidWorkspaceTab('invalid-route'), false);
});

test('Sidebar collapse state and active route persist and validate safely', () => {
  const storage = createMemoryStorage();
  assert.equal(readPersistedActiveTab(storage), 'hud');
  assert.equal(readSidebarCollapsed(storage), false);

  persistActiveTab('browser', storage);
  persistSidebarCollapsed(true, storage);

  assert.equal(storage.getItem(ACTIVE_TAB_STORAGE_KEY), 'browser');
  assert.equal(storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY), 'true');
  assert.equal(readPersistedActiveTab(storage), 'browser');
  assert.equal(readSidebarCollapsed(storage), true);

  // Tampered invalid route safely falls back to hud
  storage.setItem(ACTIVE_TAB_STORAGE_KEY, 'not-a-tab');
  assert.equal(readPersistedActiveTab(storage), 'hud');
});
