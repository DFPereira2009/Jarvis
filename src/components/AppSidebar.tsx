import React, { useEffect } from 'react';
import {
  Activity,
  Bot,
  Brain,
  Calendar,
  Cpu,
  FileText,
  Gauge,
  Globe,
  Inbox,
  KanbanSquare,
  LayoutDashboard,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  PenTool,
  Plug,
  Printer,
  Search,
  Settings,
  Smartphone,
  Video,
  Workflow,
  X,
} from 'lucide-react';
import { NAV_GROUPS, NAV_ITEMS } from '../shared/navigation';
import type { WorkspaceTab } from '../shared/types';
import { AgentEmblem } from './AgentEmblem';

const TAB_ICONS: Record<WorkspaceTab, React.ComponentType<{ className?: string }>> = {
  hud: Activity,
  browser: Globe,
  chat: MessageSquare,
  ai: Cpu,
  agents: Bot,
  dashboard: LayoutDashboard,
  research: Search,
  workspace: FileText,
  projects: KanbanSquare,
  calendar: Calendar,
  content: PenTool,
  inbox: Inbox,
  recorder: Video,
  printers: Printer,
  automation: Workflow,
  memory: Brain,
  optimizer: Gauge,
  devices: Smartphone,
  integrations: Plug,
  settings: Settings,
};

interface AppSidebarProps {
  activeTab: WorkspaceTab;
  collapsed: boolean;
  mobileOpen: boolean;
  pendingApprovals: number;
  recordingActive?: boolean;
  agentName: string;
  emblemVariant: Parameters<typeof AgentEmblem>[0]['variant'];
  accentColor: string;
  activeTitleClass: string;
  activeBgClass: string;
  activeBorderClass: string;
  activeAccentTextClass: string;
  onSelectTab: (tab: WorkspaceTab) => void;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
  onOpenAndroid: () => void;
}

export function AppSidebar({
  activeTab,
  collapsed,
  mobileOpen,
  pendingApprovals,
  recordingActive = false,
  agentName,
  emblemVariant,
  accentColor,
  activeTitleClass,
  activeBgClass,
  activeBorderClass,
  activeAccentTextClass,
  onSelectTab,
  onToggleCollapse,
  onCloseMobile,
  onOpenAndroid,
}: AppSidebarProps) {
  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const handleSelect = (tab: WorkspaceTab) => {
    onSelectTab(tab);
    if (mobileOpen) onCloseMobile();
  };

  const renderNavContent = (isCompact: boolean, isMobileDrawer: boolean) => (
    <div className="flex h-full flex-col">
      {/* Sidebar header */}
      <div
        className={`flex h-14 shrink-0 items-center border-b border-slate-300/60 dark:border-sky-200/8 ${
          isCompact ? 'justify-center px-2' : 'justify-between px-4'
        }`}
      >
        <div className={`flex items-center gap-2.5 min-w-0 ${isCompact ? 'justify-center' : ''}`}>
          <AgentEmblem variant={emblemVariant} accentColor={accentColor} size={18} />
          {!isCompact && (
            <span
              className={`truncate font-display text-sm font-semibold tracking-[0.06em] ${activeTitleClass}`}
            >
              {agentName}
            </span>
          )}
        </div>
        {isMobileDrawer ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-sky-500/10 dark:hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          !isCompact && (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 dark:text-slate-400 dark:hover:bg-sky-500/10 dark:hover:text-slate-100"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          )
        )}
      </div>

      {/* Expand button when collapsed */}
      {isCompact && !isMobileDrawer && (
        <div className="flex justify-center border-b border-slate-300/40 py-2 dark:border-sky-200/8">
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label="Expand sidebar"
            title="Expand sidebar"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 dark:text-slate-400 dark:hover:bg-sky-500/10 dark:hover:text-slate-100"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Navigation groups */}
      <nav
        aria-label="Primary workspaces"
        className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4"
      >
        {NAV_GROUPS.map((group) => {
          const items = NAV_ITEMS.filter((item) => item.group === group.id);
          return (
            <div key={group.id} className="space-y-0.5">
              {!isCompact ? (
                <div className="px-2.5 pb-1.5 text-[10px] font-semibold tracking-[0.14em] text-slate-500 dark:text-slate-500">
                  {group.label}
                </div>
              ) : (
                <div
                  className="mx-auto my-1.5 h-px w-6 bg-slate-300/60 dark:bg-sky-200/12"
                  aria-hidden="true"
                />
              )}
              {items.map((item) => {
                const Icon = TAB_ICONS[item.id];
                const isActive = activeTab === item.id;
                const badgeCount = item.id === 'dashboard' ? pendingApprovals : 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelect(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    aria-label={item.label}
                    title={isCompact ? item.label : undefined}
                    data-testid={`nav-${item.id}`}
                    className={`group relative flex w-full items-center rounded-xl border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                      isCompact ? 'justify-center px-0 py-2.5' : 'justify-between gap-2.5 px-3 py-2'
                    } ${
                      isActive
                        ? `${activeBgClass} ${activeBorderClass} ${activeTitleClass}`
                        : 'border-transparent text-slate-600 hover:bg-slate-200/60 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-sky-500/8 dark:hover:text-slate-100'
                    }`}
                  >
                    <span className={`flex items-center min-w-0 ${isCompact ? 'justify-center' : 'gap-2.5'}`}>
                      <Icon
                        className={`h-4 w-4 shrink-0 ${isActive ? activeAccentTextClass : ''}`}
                      />
                      {!isCompact && (
                        <span className="truncate text-[13px] font-medium">{item.label}</span>
                      )}
                    </span>
                    {!isCompact && badgeCount > 0 && (
                      <span className="font-mono text-[11px] font-semibold text-amber-600 tabular-nums dark:text-amber-300">
                        {badgeCount}
                      </span>
                    )}
                    {!isCompact && item.id === 'recorder' && recordingActive && (
                      <span
                        className="flex items-center gap-1.5 font-mono text-[10px] font-semibold tracking-wider text-rose-600 dark:text-rose-400"
                        aria-label="Screen recording active"
                      >
                        <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
                        REC
                      </span>
                    )}
                    {isCompact && badgeCount > 0 && (
                      <span
                        className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-amber-500"
                        aria-label={`${badgeCount} pending approvals`}
                      />
                    )}
                    {isCompact && item.id === 'recorder' && recordingActive && (
                      <span
                        className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500 animate-pulse"
                        aria-label="Screen recording active"
                      />
                    )}
                    {/* Tooltip when collapsed */}
                    {isCompact && (
                      <span
                        role="tooltip"
                        className="pointer-events-none fixed left-[72px] z-50 hidden -translate-y-1/2 rounded-lg border border-slate-300/80 bg-white px-2.5 py-1 text-xs font-medium text-slate-900 shadow-lg whitespace-nowrap group-hover:block dark:border-sky-200/15 dark:bg-slate-950 dark:text-slate-100"
                      >
                        {item.label}
                        {badgeCount > 0 ? ` · ${badgeCount}` : ''}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>

      {/* Footer companion launcher */}
      <div className="shrink-0 border-t border-slate-300/60 p-2.5 dark:border-sky-200/8">
        <button
          type="button"
          onClick={() => {
            onOpenAndroid();
            if (mobileOpen) onCloseMobile();
          }}
          aria-label="Open Android companion view"
          title={isCompact ? 'Android Companion' : undefined}
          className={`group flex w-full items-center rounded-xl border border-transparent py-2 text-[13px] font-medium transition-colors hover:bg-slate-200/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 dark:hover:bg-sky-500/8 ${
            isCompact ? 'justify-center px-0' : 'gap-2.5 px-3'
          } ${activeAccentTextClass}`}
        >
          <Smartphone className="h-4 w-4 shrink-0" />
          {!isCompact && <span className="truncate">Android Companion</span>}
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop collapsible sidebar */}
      <aside
        data-testid="app-sidebar"
        data-collapsed={collapsed ? 'true' : 'false'}
        className={`hidden shrink-0 border-r border-slate-300/60 bg-white/70 backdrop-blur-xl transition-[width] duration-200 ease-out dark:border-sky-200/8 dark:bg-slate-950/65 md:flex md:flex-col ${
          collapsed ? 'w-16' : 'w-[232px]'
        }`}
      >
        {renderNavContent(collapsed, false)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <button
            type="button"
            aria-label="Close navigation backdrop"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
          />
          <aside className="relative z-10 flex h-full w-[256px] max-w-[82vw] flex-col border-r border-slate-300/70 bg-white shadow-2xl dark:border-sky-200/12 dark:bg-slate-950">
            {renderNavContent(false, true)}
          </aside>
        </div>
      )}
    </>
  );
}
