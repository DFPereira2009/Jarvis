import type { WorkspaceTab } from './types';

export type NavGroupId = 'main' | 'tools' | 'system';

export interface NavItemConfig {
  id: WorkspaceTab;
  label: string;
  group: NavGroupId;
  shortLabel?: string;
}

export interface NavGroupConfig {
  id: NavGroupId;
  label: string;
}

export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'jarvis.sidebar.collapsed';
export const ACTIVE_TAB_STORAGE_KEY = 'jarvis.workspace.activeTab';

export const NAV_GROUPS: NavGroupConfig[] = [
  { id: 'main', label: 'MAIN' },
  { id: 'tools', label: 'TOOLS' },
  { id: 'system', label: 'SYSTEM' },
];

export const NAV_ITEMS: NavItemConfig[] = [
  { id: 'hud', label: 'HUD', group: 'main' },
  { id: 'browser', label: 'Browser', group: 'main' },
  { id: 'chat', label: 'AI Chat', group: 'main' },
  { id: 'ai', label: 'AI Models', group: 'main' },
  { id: 'agents', label: 'Agents', group: 'main' },
  { id: 'dashboard', label: 'Overview', group: 'main' },

  { id: 'research', label: 'Research', group: 'tools' },
  { id: 'workspace', label: 'Workspace', group: 'tools' },
  { id: 'projects', label: 'Projects', group: 'tools' },
  { id: 'calendar', label: 'Calendar', group: 'tools' },
  { id: 'content', label: 'Content & SEO', group: 'tools' },
  { id: 'inbox', label: 'Inbox', group: 'tools' },
  { id: 'recorder', label: 'Capture', group: 'tools' },
  { id: 'printers', label: '3D Studio', group: 'tools' },
  { id: 'automation', label: 'Automation', group: 'tools' },
  { id: 'memory', label: 'Memory', group: 'tools' },
  { id: 'optimizer', label: 'Optimize', group: 'tools' },
  { id: 'devices', label: 'Devices', group: 'tools' },

  { id: 'integrations', label: 'Integrations', group: 'system' },
  { id: 'settings', label: 'Settings', group: 'system' },
];

const VALID_TAB_SET = new Set<string>(NAV_ITEMS.map((item) => item.id));

export function isValidWorkspaceTab(value: unknown): value is WorkspaceTab {
  return typeof value === 'string' && VALID_TAB_SET.has(value);
}

export function readPersistedActiveTab(storage?: Pick<Storage, 'getItem'> | null): WorkspaceTab {
  try {
    const raw = storage?.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (isValidWorkspaceTab(raw)) return raw;
  } catch {
    // storage unavailable
  }
  return 'hud';
}

export function persistActiveTab(tab: WorkspaceTab, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    if (isValidWorkspaceTab(tab)) {
      storage?.setItem(ACTIVE_TAB_STORAGE_KEY, tab);
    }
  } catch {
    // storage unavailable
  }
}

export function readSidebarCollapsed(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return storage?.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function persistSidebarCollapsed(
  collapsed: boolean,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    storage?.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? 'true' : 'false');
  } catch {
    // storage unavailable
  }
}
