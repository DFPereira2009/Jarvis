import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  KeyRound,
  Plug,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type {
  IntegrationCatalogCategory,
  IntegrationCatalogEntry,
  IntegrationCatalogResponse,
  IntegrationCatalogStatus,
  IntegrationTestResult,
  WorkspaceTab,
} from '../shared/types';
import { apiFetch } from '../utils/apiClient';

interface IntegrationsViewProps {
  externalIntegrationsAuthorized: boolean;
  onNavigate: (tab: WorkspaceTab) => void;
  onOpenSecuritySettings: () => void;
  onRefreshState: () => Promise<void>;
  onRefreshConfig: () => Promise<void>;
}

const CATEGORY_LABELS: Record<'all' | IntegrationCatalogCategory, string> = {
  all: 'All',
  ai_provider: 'AI Providers',
  web_research: 'Web Research',
  mcp: 'MCP Servers',
  messaging: 'Messaging',
  productivity: 'Productivity',
  development: 'Development',
  media: 'Media',
  automation: 'Automation',
  custom: 'Custom',
};

const STATUS_STYLE: Record<IntegrationCatalogStatus, string> = {
  connected: 'text-emerald-600 dark:text-emerald-300',
  unverified: 'text-amber-600 dark:text-amber-300',
  needs_setup: 'text-slate-600 dark:text-slate-400',
  available: 'text-sky-600 dark:text-sky-300',
  error: 'text-rose-600 dark:text-rose-300',
  planned: 'text-slate-500 dark:text-slate-500',
};

const STATUS_DOT: Record<IntegrationCatalogStatus, string> = {
  connected: 'bg-emerald-500',
  unverified: 'bg-amber-400',
  needs_setup: 'bg-slate-400',
  available: 'bg-sky-400',
  error: 'bg-rose-500',
  planned: 'bg-slate-400/60',
};

export function IntegrationsView({
  externalIntegrationsAuthorized,
  onNavigate,
  onOpenSecuritySettings,
  onRefreshState,
  onRefreshConfig,
}: IntegrationsViewProps) {
  const [catalog, setCatalog] = useState<IntegrationCatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | IntegrationCatalogCategory>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | IntegrationCatalogStatus>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'warn' | 'rose' } | null>(null);

  // Ephemeral drawer input state — never persisted in localStorage
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [endpointDraft, setEndpointDraft] = useState('');

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await apiFetch('/api/integrations/catalog');
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(body.error || `Failed to load integrations (HTTP ${resp.status}).`);
      }
      const data = (await resp.json()) as IntegrationCatalogResponse;
      setCatalog(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load integrations catalog.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const selected = useMemo(
    () => catalog?.items.find((item) => item.id === selectedId) ?? null,
    [catalog, selectedId]
  );

  useEffect(() => {
    setApiKeyDraft('');
    setEndpointDraft(selected?.endpoint ?? '');
  }, [selected?.id, selected?.endpoint]);

  const filteredItems = useMemo(() => {
    if (!catalog) return [];
    const q = searchQuery.trim().toLowerCase();
    return catalog.items.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.capabilities.some((c) => c.toLowerCase().includes(q))
      );
    });
  }, [catalog, searchQuery, categoryFilter, statusFilter]);

  const handleTest = async (item: IntegrationCatalogEntry) => {
    setTestingId(item.id);
    setNotice(null);
    try {
      const resp = await apiFetch(`/api/integrations/catalog/${encodeURIComponent(item.id)}/test`, {
        method: 'POST',
      });
      const result = (await resp.json()) as IntegrationTestResult & { error?: string };
      if (!resp.ok && !result.message) {
        throw new Error(result.error || `Test failed (HTTP ${resp.status}).`);
      }
      setNotice({
        text: `${item.name}: ${result.message || (result.ok ? 'Verified.' : 'Check failed.')}`,
        tone: result.ok ? 'ok' : result.status === 'available' ? 'warn' : 'rose',
      });
      await loadCatalog();
      await onRefreshState();
    } catch (err) {
      setNotice({
        text: `${item.name}: ${err instanceof Error ? err.message : 'Test request failed.'}`,
        tone: 'rose',
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleSaveCredentials = async (item: IntegrationCatalogEntry) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      const trimmedKey = apiKeyDraft.trim();
      const trimmedEndpoint = endpointDraft.trim();
      let updatedAnything = false;

      if (item.secretKeyName && trimmedKey) {
        const resp = await apiFetch('/api/config/secrets', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: item.secretKeyName, value: trimmedKey }),
        });
        if (!resp.ok) {
          const body = await resp.json().catch(() => ({}));
          throw new Error(body.error || 'Failed to save API key.');
        }
        setApiKeyDraft('');
        updatedAnything = true;
      }

      if (item.endpointEditable && item.endpointConfigKey && trimmedEndpoint !== (item.endpoint ?? '')) {
        if (item.endpointConfigKey === 'searxngUrl') {
          const resp = await apiFetch('/api/research/providers/searxng', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: trimmedEndpoint, enabled: Boolean(trimmedEndpoint) }),
          });
          if (!resp.ok) {
            const body = await resp.json().catch(() => ({}));
            throw new Error(body.error || 'Failed to update SearXNG URL.');
          }
        } else {
          const patch =
            item.endpointConfigKey === 'ollamaUrl'
              ? { ai: { ollamaUrl: trimmedEndpoint } }
              : { ai: { nvidiaBaseUrl: trimmedEndpoint } };
          const resp = await apiFetch('/api/config', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ patch, overrideKeys: [`ai.${item.endpointConfigKey}`] }),
          });
          if (!resp.ok) {
            const body = await resp.json().catch(() => ({}));
            throw new Error(body.error || 'Failed to update endpoint URL.');
          }
        }
        updatedAnything = true;
      }

      if (!updatedAnything) {
        setNotice({ text: 'Enter a new API key or endpoint URL to save.', tone: 'warn' });
        return;
      }

      setNotice({
        text: `Saved ${item.name} settings in encrypted storage. Click Test Connection to verify live access.`,
        tone: 'ok',
      });
      await Promise.all([loadCatalog(), onRefreshConfig(), onRefreshState()]);
    } catch (err) {
      setNotice({
        text: err instanceof Error ? err.message : 'Unable to save integration settings.',
        tone: 'rose',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (item: IntegrationCatalogEntry) => {
    setBusyId(item.id);
    setNotice(null);
    try {
      const resp = await apiFetch(`/api/integrations/catalog/${encodeURIComponent(item.id)}/disconnect`, {
        method: 'POST',
      });
      const body = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(body.error || body.message || 'Failed to disconnect integration.');
      }
      setNotice({ text: body.message || `${item.name} disconnected.`, tone: 'ok' });
      await Promise.all([loadCatalog(), onRefreshConfig(), onRefreshState()]);
    } catch (err) {
      setNotice({
        text: err instanceof Error ? err.message : 'Failed to disconnect integration.',
        tone: 'rose',
      });
    } finally {
      setBusyId(null);
    }
  };

  const availableCategories = useMemo(() => {
    const set = new Set<IntegrationCatalogCategory>();
    for (const item of catalog?.items ?? []) set.add(item.category);
    return ['all', ...Array.from(set)] as Array<'all' | IntegrationCatalogCategory>;
  }, [catalog]);

  return (
    <div className="space-y-6 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-300/60 pb-4 dark:border-sky-200/10">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium tracking-[0.12em] text-slate-500 uppercase">
            <Plug className="h-3.5 w-3.5" />
            <span>Integrations Center</span>
          </div>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Connected Apps &amp; Services
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-400">
            Manage AI providers, web research engines, and custom MCP servers in one place. Status only shows Connected after a real verification check passes.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadCatalog()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300/80 bg-white/70 px-3.5 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-white disabled:opacity-50 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200 dark:hover:bg-slate-900"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Policy Notice */}
      {!externalIntegrationsAuthorized && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              External integrations are currently disabled by your security settings. Web research tests will stay blocked until you authorize them.
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenSecuritySettings}
            className="rounded-lg border border-amber-500/40 px-3 py-1.5 font-medium transition-colors hover:bg-amber-500/20"
          >
            Open Security Settings
          </button>
        </div>
      )}

      {/* Summary metrics strip */}
      {catalog && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Connected', value: catalog.summary.connected, tone: 'text-emerald-600 dark:text-emerald-300' },
            { label: 'Unverified', value: catalog.summary.unverified, tone: 'text-amber-600 dark:text-amber-300' },
            { label: 'Needs Setup', value: catalog.summary.needsSetup, tone: 'text-slate-700 dark:text-slate-300' },
            { label: 'Available', value: catalog.summary.available, tone: 'text-sky-600 dark:text-sky-300' },
            { label: 'Errors', value: catalog.summary.error, tone: 'text-rose-600 dark:text-rose-300' },
            { label: 'Planned', value: catalog.summary.planned, tone: 'text-slate-500 dark:text-slate-500' },
          ].map((stat) => (
            <div
              key={stat.label}
              className="rounded-xl border border-slate-300/60 bg-white/60 px-3.5 py-2.5 dark:border-sky-200/10 dark:bg-slate-900/40"
            >
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{stat.label}</div>
              <div className={`mt-0.5 font-mono text-xl font-semibold tabular-nums ${stat.tone}`}>
                {stat.value}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Action notice */}
      {notice && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs ${
            notice.tone === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
              : notice.tone === 'warn'
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-200'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-900 dark:text-rose-200'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-800 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Search & filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[220px] flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search integrations or capabilities..."
            aria-label="Search integrations"
            className="w-full rounded-xl border border-slate-300/80 bg-white/80 py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-400 focus:outline-none dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-100"
          />
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as 'all' | IntegrationCatalogCategory)}
          aria-label="Filter by category"
          className="rounded-xl border border-slate-300/80 bg-white/80 px-3 py-2 text-xs text-slate-800 focus:border-sky-400 focus:outline-none dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
        >
          {availableCategories.map((cat) => (
            <option key={cat} value={cat}>
              {CATEGORY_LABELS[cat]}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | IntegrationCatalogStatus)}
          aria-label="Filter by status"
          className="rounded-xl border border-slate-300/80 bg-white/80 px-3 py-2 text-xs text-slate-800 focus:border-sky-400 focus:outline-none dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
        >
          <option value="all">All statuses</option>
          <option value="connected">Connected</option>
          <option value="unverified">Unverified</option>
          <option value="needs_setup">Needs Setup</option>
          <option value="available">Available</option>
          <option value="error">Error</option>
          <option value="planned">Planned</option>
        </select>
      </div>

      {/* Main Grid + Detail Panel */}
      <div className={`grid gap-5 ${selected ? 'lg:grid-cols-[1fr_360px]' : ''}`}>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 content-start">
          {filteredItems.map((item) => {
            const isSelected = selectedId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedId(item.id)}
                data-testid={`integration-card-${item.id}`}
                className={`flex flex-col rounded-xl border p-4 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                  isSelected
                    ? 'border-sky-400/70 bg-sky-500/10'
                    : item.implemented
                      ? 'border-slate-300/60 bg-white/60 hover:border-slate-400/70 dark:border-sky-200/10 dark:bg-slate-900/45 dark:hover:border-sky-300/25'
                      : 'border-dashed border-slate-300/60 bg-white/35 opacity-85 hover:opacity-100 dark:border-slate-700/70 dark:bg-slate-950/35'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {item.name}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      {CATEGORY_LABELS[item.category]}
                    </div>
                  </div>
                  <span className={`inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium ${STATUS_STYLE[item.status]}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[item.status]}`} />
                    {item.statusLabel}
                  </span>
                </div>

                <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  {item.description}
                </p>

                <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-slate-500">
                  <span>{item.capabilities.slice(0, 3).join(' · ')}</span>
                </div>

                {item.secretConfigured && item.secretHint && (
                  <div className="mt-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    Key: {item.secretHint}
                  </div>
                )}
              </button>
            );
          })}

          {!loading && filteredItems.length === 0 && (
            <div className="col-span-full rounded-xl border border-slate-300/60 px-6 py-10 text-center text-sm text-slate-500 dark:border-sky-200/10 dark:text-slate-400">
              No integrations match your current filter.
            </div>
          )}
        </div>

        {/* Setup & Diagnostics Panel */}
        {selected && (
          <aside className="h-fit rounded-xl border border-slate-300/70 bg-white/80 p-5 dark:border-sky-200/15 dark:bg-slate-950/75">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {CATEGORY_LABELS[selected.category]}
                </div>
                <h2 className="mt-0.5 text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {selected.name}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="Close details"
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className={`mt-3 flex items-center gap-2 text-xs font-medium ${STATUS_STYLE[selected.status]}`}>
              {selected.status === 'connected' ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : selected.status === 'planned' ? (
                <Clock className="h-4 w-4" />
              ) : (
                <AlertCircle className="h-4 w-4" />
              )}
              <span>{selected.statusLabel}</span>
            </div>

            <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
              {selected.statusDetail}
            </p>

            {selected.lastError && selected.status === 'error' && (
              <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] text-rose-800 dark:text-rose-200">
                {selected.lastError}
              </div>
            )}

            {selected.implemented ? (
              <div className="mt-4 space-y-4 border-t border-slate-300/60 pt-4 dark:border-sky-200/10">
                {selected.secretKeyName && (
                  <label className="block space-y-1.5">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>
                        API Key {selected.secretHint ? `(saved: ${selected.secretHint})` : '(not set)'}
                      </span>
                    </span>
                    <input
                      type="password"
                      value={apiKeyDraft}
                      onChange={(e) => setApiKeyDraft(e.target.value)}
                      autoComplete="off"
                      placeholder={selected.secretConfigured ? 'Enter new key to replace...' : 'Paste API key...'}
                      className="w-full rounded-lg border border-slate-300/80 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-400 focus:outline-none dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
                    />
                    <span className="block text-[11px] text-slate-500 dark:text-slate-500">
                      Stored encrypted on the backend. Never saved in browser storage.
                    </span>
                  </label>
                )}

                {selected.endpointEditable && (
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Service Endpoint URL
                    </span>
                    <input
                      type="url"
                      value={endpointDraft}
                      onChange={(e) => setEndpointDraft(e.target.value)}
                      placeholder="https://..."
                      className="w-full rounded-lg border border-slate-300/80 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-400 focus:outline-none dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </label>
                )}

                {!selected.endpointEditable && selected.endpoint && (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Endpoint: <span className="font-mono text-slate-700 dark:text-slate-300">{selected.endpoint}</span>
                  </div>
                )}

                {selected.docsNote && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">{selected.docsNote}</p>
                )}

                <div className="flex flex-wrap gap-2">
                  {(selected.secretKeyName || selected.endpointEditable) && (
                    <button
                      type="button"
                      disabled={busyId === selected.id}
                      onClick={() => void handleSaveCredentials(selected)}
                      className="flex-1 rounded-lg bg-sky-500 px-3 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
                    >
                      Save Settings
                    </button>
                  )}

                  {selected.canTest && (
                    <button
                      type="button"
                      disabled={testingId === selected.id}
                      onClick={() => void handleTest(selected)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300/80 bg-white px-3 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${testingId === selected.id ? 'animate-spin' : ''}`} />
                      <span>Test Connection</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {selected.settingsRoute && (
                    <button
                      type="button"
                      onClick={() => onNavigate(selected.settingsRoute!)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:underline dark:text-sky-300"
                    >
                      <span>Open in {CATEGORY_LABELS[selected.category]}</span>
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  )}

                  {selected.canDisconnect && (
                    <button
                      type="button"
                      disabled={busyId === selected.id}
                      onClick={() => void handleDisconnect(selected)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:underline disabled:opacity-50 dark:text-rose-300"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Disconnect</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="mt-4 rounded-lg border border-dashed border-slate-300/80 bg-slate-100/60 p-3 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900/50 dark:text-slate-400">
                <div className="font-medium text-slate-800 dark:text-slate-200">Not Yet Implemented</div>
                <p className="mt-1 leading-relaxed">
                  {selected.docsNote || 'This service is on the roadmap and cannot be connected yet.'}
                </p>
              </div>
            )}

            <div className="mt-4 border-t border-slate-300/60 pt-3 dark:border-sky-200/10">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Capabilities</div>
              <div className="mt-1.5 text-xs text-slate-700 dark:text-slate-300">
                {selected.capabilities.join(' · ')}
              </div>
              {selected.lastCheckedAt && (
                <div className="mt-2 font-mono text-[10px] text-slate-500">
                  Last checked: {new Date(selected.lastCheckedAt).toLocaleString('pt-PT')}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
