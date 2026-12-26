import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Compass,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  Unlink,
} from 'lucide-react';
import type {
  ResearchDecision,
  ResearchJobRecord,
  ResearchReport,
  ResearchSourceRecord,
  SearchProviderConfig,
  SearchProviderId,
  SearchProviderOptions,
} from '../shared/types';
import { GlassSurface, SectionHeader } from './ui/GlassPrimitives';
import { apiFetch } from '../utils/apiClient';

interface BrowserPolicyRule {
  action: string;
  level: number;
  label: string;
  requiresConfirmation: boolean;
}

function safeExternalUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function tierBadgeClass(tier: ResearchSourceRecord['qualityTier']): string {
  switch (tier) {
    case 'official':
      return 'border-emerald-400/35 bg-emerald-500/12 text-emerald-200';
    case 'academic':
      return 'border-sky-400/35 bg-sky-500/12 text-sky-200';
    case 'reputable':
      return 'border-indigo-400/35 bg-indigo-500/12 text-indigo-200';
    case 'community':
      return 'border-amber-400/35 bg-amber-500/12 text-amber-200';
    default:
      return 'border-slate-600/50 bg-slate-800/50 text-slate-300';
  }
}

interface ResearchViewProps {
  externalIntegrationsAuthorized?: boolean;
  onOpenSettings?: () => void;
  onOpenInBrowser?: (url: string) => void;
}

export function ResearchView({
  externalIntegrationsAuthorized = true,
  onOpenSettings,
  onOpenInBrowser,
}: ResearchViewProps = {}) {
  const [query, setQuery] = useState('');
  const [projectKey, setProjectKey] = useState('');
  const [forceWeb, setForceWeb] = useState(false);
  const [autoSaveFindings, setAutoSaveFindings] = useState(false);
  const [unlinkMenuSourceId, setUnlinkMenuSourceId] = useState<string | null>(null);
  const [decision, setDecision] = useState<ResearchDecision | null>(null);
  const [running, setRunning] = useState(false);
  const [jobs, setJobs] = useState<ResearchJobRecord[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [savingFindings, setSavingFindings] = useState(false);
  const [activeReport, setActiveReport] = useState<ResearchReport | null>(null);
  const [reports, setReports] = useState<ResearchReport[]>([]);
  const [sources, setSources] = useState<ResearchSourceRecord[]>([]);
  const [providers, setProviders] = useState<SearchProviderConfig[]>([]);
  const [policy, setPolicy] = useState<BrowserPolicyRule[]>([]);

  const [directUrl, setDirectUrl] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [fetchedSource, setFetchedSource] = useState<ResearchSourceRecord | null>(null);

  const [searxngEndpoint, setSearxngEndpoint] = useState('');
  const [checkingProvider, setCheckingProvider] = useState<SearchProviderId | null>(null);
  const [testingProvider, setTestingProvider] = useState<SearchProviderId | null>(null);
  const [lsIncludeDomains, setLsIncludeDomains] = useState('');
  const [lsExcludeDomains, setLsExcludeDomains] = useState('');
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(null);

  const loadWorkspace = async () => {
    try {
      const [provRes, repRes, srcRes, polRes, jobRes] = await Promise.all([
        apiFetch('/api/research/providers'),
        apiFetch('/api/research/reports'),
        apiFetch('/api/research/sources'),
        apiFetch('/api/research/policy'),
        apiFetch('/api/research/jobs'),
      ]);
      if (provRes.ok) {
        const list = (await provRes.json()) as SearchProviderConfig[];
        setProviders(list);
        const sx = list.find((p) => p.id === 'searxng');
        if (sx) setSearxngEndpoint(sx.endpoint);
      }
      if (repRes.ok) {
        const list = (await repRes.json()) as ResearchReport[];
        setReports(list);
        setActiveReport((prev) => prev ?? list[0] ?? null);
      }
      if (srcRes.ok) {
        setSources((await srcRes.json()) as ResearchSourceRecord[]);
      }
      if (polRes.ok) {
        setPolicy((await polRes.json()) as BrowserPolicyRule[]);
      }
      if (jobRes.ok) {
        const jobList = (await jobRes.json()) as ResearchJobRecord[];
        setJobs(jobList);
        const stillRunning = jobList.find((j) => j.status === 'queued' || j.status === 'running');
        if (stillRunning) {
          setActiveJobId(stillRunning.id);
          setRunning(true);
        }
      }
    } catch {
      setFeedback({ text: 'Unable to load research configuration right now.', tone: 'rose' });
    }
  };

  useEffect(() => {
    void loadWorkspace();
  }, []);

  useEffect(() => {
    if (!activeJobId) return;
    const timer = window.setInterval(async () => {
      try {
        const resp = await apiFetch('/api/research/jobs');
        if (!resp.ok) return;
        const jobList = (await resp.json()) as ResearchJobRecord[];
        setJobs(jobList);
        const current = jobList.find((j) => j.id === activeJobId);
        if (!current) return;
        if (current.status === 'completed' || current.status === 'cancelled' || current.status === 'failed') {
          setActiveJobId(null);
          setRunning(false);
          const [repRes, srcRes] = await Promise.all([
            apiFetch('/api/research/reports'),
            apiFetch('/api/research/sources'),
          ]);
          if (repRes.ok) {
            const list = (await repRes.json()) as ResearchReport[];
            setReports(list);
            if (current.reportId) {
              const found = list.find((r) => r.id === current.reportId);
              if (found) setActiveReport(found);
            }
          }
          if (srcRes.ok) {
            setSources((await srcRes.json()) as ResearchSourceRecord[]);
          }
          if (current.status === 'completed') {
            setFeedback({ text: `Research job completed (${current.stage}).`, tone: 'ok' });
          } else if (current.status === 'cancelled') {
            setFeedback({ text: 'Research job cancelled.', tone: 'amber' });
          } else {
            setFeedback({ text: current.error || 'Research job failed.', tone: 'rose' });
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 800);
    return () => window.clearInterval(timer);
  }, [activeJobId]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 4) {
      setDecision(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const resp = await apiFetch('/api/research/classify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: trimmed }),
        });
        if (resp.ok) {
          setDecision((await resp.json()) as ResearchDecision);
        }
      } catch {
        // Ignore transient preview error
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [query]);

  const handleRunResearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() || running) return;
    setRunning(true);
    setFeedback(null);
    try {
      const resp = await apiFetch('/api/research/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: query.trim(),
          projectKey: projectKey.trim() || null,
          forceWeb,
          autoSaveFindings,
          fetchPages: true,
          maxSources: 4,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setFeedback({ text: String(data?.error || 'Research run failed.'), tone: 'rose' });
        setRunning(false);
        return;
      }
      const job = data as ResearchJobRecord;
      setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)].slice(0, 20));
      setActiveJobId(job.id);
    } catch {
      setFeedback({ text: 'Network error while starting research job.', tone: 'rose' });
      setRunning(false);
    }
  };

  const handleCancelActiveJob = async (jobId: string) => {
    const resp = await apiFetch(`/api/research/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
    });
    if (resp.ok) {
      setFeedback({ text: 'Cancellation requested for active research job.', tone: 'amber' });
    } else {
      const data = (await resp.json().catch(() => ({}))) as { error?: string };
      setFeedback({ text: data.error || 'Could not cancel research job.', tone: 'rose' });
    }
  };

  const handleSaveReportFindings = async (reportId: string) => {
    if (savingFindings) return;
    setSavingFindings(true);
    try {
      const resp = await apiFetch(`/api/research/reports/${encodeURIComponent(reportId)}/save-findings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectKey: projectKey.trim() || null }),
      });
      const data = (await resp.json()) as {
        savedFindings?: Array<{ nodeId: string; name: string; projectKey: string | null }>;
        skipped?: number;
        error?: string;
      };
      if (!resp.ok) {
        setFeedback({ text: data.error || 'Could not save verified findings.', tone: 'rose' });
        return;
      }
      const saved = data.savedFindings ?? [];
      setFeedback({
        text: `Saved ${saved.length} verified finding(s) to memory (skipped ${data.skipped ?? 0}).`,
        tone: 'ok',
      });
      const repRes = await apiFetch('/api/research/reports');
      if (repRes.ok) {
        const list = (await repRes.json()) as ResearchReport[];
        setReports(list);
        const updated = list.find((r) => r.id === reportId);
        if (updated) setActiveReport(updated);
      }
    } finally {
      setSavingFindings(false);
    }
  };

  const handleFetchUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directUrl.trim() || fetchingUrl) return;
    setFetchingUrl(true);
    setFeedback(null);
    try {
      const resp = await apiFetch('/api/research/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: directUrl.trim() }),
      });
      const data = (await resp.json()) as ResearchSourceRecord;
      setFetchedSource(data);
      if (!resp.ok) {
        setFeedback({
          text: data.inaccessibleReason || 'URL blocked by public-network safety check.',
          tone: 'amber',
        });
      } else if (data.inaccessibleReason) {
        setFeedback({ text: data.inaccessibleReason, tone: 'amber' });
      } else {
        setFeedback({ text: `Extracted structured content from ${data.domain}.`, tone: 'ok' });
        const srcRes = await apiFetch('/api/research/sources');
        if (srcRes.ok) setSources((await srcRes.json()) as ResearchSourceRecord[]);
      }
    } catch {
      setFeedback({ text: 'Failed to retrieve public URL.', tone: 'rose' });
    } finally {
      setFetchingUrl(false);
    }
  };

  const handleSaveSourceToMemory = async (sourceId: string) => {
    const resp = await apiFetch(`/api/research/sources/${encodeURIComponent(sourceId)}/save-memory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectKey: projectKey.trim() || null }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      setFeedback({ text: String(data?.error || 'Could not save source to memory.'), tone: 'rose' });
      return;
    }
    setFeedback({
      text: `Saved "${data.name}" into knowledge graph as external research.`,
      tone: 'ok',
    });
    setSources((prev) =>
      prev.map((s) => (s.id === sourceId ? { ...s, savedToMemoryNodeId: String(data.id) } : s))
    );
    if (activeReport) {
      setActiveReport({
        ...activeReport,
        sources: activeReport.sources.map((s) =>
          s.id === sourceId ? { ...s, savedToMemoryNodeId: String(data.id) } : s
        ),
      });
    }
    if (fetchedSource?.id === sourceId) {
      setFetchedSource({ ...fetchedSource, savedToMemoryNodeId: String(data.id) });
    }
  };

  const handleUnlinkSource = async (sourceId: string, deleteNode: boolean) => {
    const resp = await apiFetch(`/api/research/sources/${encodeURIComponent(sourceId)}/unlink-memory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteNode }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      setFeedback({ text: String(data?.error || 'Could not unlink source.'), tone: 'rose' });
      return;
    }
    setUnlinkMenuSourceId(null);
    setSources((prev) =>
      prev.map((s) => (s.id === sourceId ? { ...s, savedToMemoryNodeId: null } : s))
    );
    if (activeReport) {
      setActiveReport({
        ...activeReport,
        sources: activeReport.sources.map((s) =>
          s.id === sourceId ? { ...s, savedToMemoryNodeId: null } : s
        ),
      });
    }
    if (fetchedSource?.id === sourceId) {
      setFetchedSource({ ...fetchedSource, savedToMemoryNodeId: null });
    }
    setFeedback({
      text: deleteNode
        ? `Unlinked source and removed external node${data.deletedFindings ? ` (+${data.deletedFindings} finding(s))` : ''}.`
        : 'Detached source from memory while keeping the graph node.',
      tone: 'ok',
    });
  };

  const handlePruneExpiredSources = async () => {
    const resp = await apiFetch('/api/research/sources/prune', { method: 'POST' });
    if (resp.ok) {
      const data = (await resp.json()) as { pruned: number };
      const srcRes = await apiFetch('/api/research/sources');
      if (srcRes.ok) setSources((await srcRes.json()) as ResearchSourceRecord[]);
      setFeedback({ text: `Pruned ${data.pruned} expired unsaved source(s).`, tone: 'ok' });
    }
  };

  const handlePruneCache = async () => {
    const resp = await apiFetch('/api/research/cache/prune', { method: 'POST' });
    if (resp.ok) {
      const data = (await resp.json()) as { pruned: number };
      setFeedback({ text: `Cleared ${data.pruned} stale search cache entry/entries.`, tone: 'ok' });
    }
  };

  const handleDeleteSource = async (sourceId: string) => {
    const resp = await apiFetch(`/api/research/sources/${encodeURIComponent(sourceId)}`, {
      method: 'DELETE',
    });
    if (resp.ok) {
      setSources((prev) => prev.filter((s) => s.id !== sourceId));
    }
  };

  const handleUpdateProvider = async (
    id: SearchProviderId,
    patch: { enabled?: boolean; priority?: number; endpoint?: string; options?: SearchProviderOptions }
  ) => {
    const resp = await apiFetch(`/api/research/providers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await resp.json();
    if (!resp.ok) {
      setFeedback({ text: String(data?.error || 'Provider update rejected.'), tone: 'amber' });
      return;
    }
    setProviders((prev) =>
      prev
        .map((p) => (p.id === id ? (data as SearchProviderConfig) : p))
        .sort((a, b) => a.priority - b.priority)
    );
    setFeedback({ text: `Updated ${id} provider settings.`, tone: 'ok' });
  };

  const handleCheckProvider = async (id: SearchProviderId) => {
    setCheckingProvider(id);
    setFeedback(null);
    try {
      const resp = await apiFetch(`/api/research/providers/${encodeURIComponent(id)}/check`, {
        method: 'POST',
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok) {
        setProviders((prev) => prev.map((p) => (p.id === id ? (data as SearchProviderConfig) : p)));
        setFeedback({ text: `Checked ${id} provider status.`, tone: 'ok' });
      } else {
        setFeedback({
          text: String((data as { error?: string })?.error || `Health check blocked or failed (HTTP ${resp.status}).`),
          tone: resp.status === 403 ? 'amber' : 'rose',
        });
      }
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Provider health check failed.',
        tone: 'rose',
      });
    } finally {
      setCheckingProvider(null);
    }
  };

  const handleTestProvider = async (id: SearchProviderId) => {
    setTestingProvider(id);
    setFeedback(null);
    try {
      const resp = await apiFetch(`/api/research/providers/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      });
      const data = (await resp.json()) as { ok?: boolean; provider?: SearchProviderConfig; message?: string };
      if (data.provider) {
        setProviders((prev) => prev.map((p) => (p.id === id ? data.provider! : p)));
      }
      setFeedback({
        text: data.message || (resp.ok ? 'Connection test succeeded.' : 'Connection test failed.'),
        tone: data.ok ? 'ok' : 'amber',
      });
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : 'Connection test failed.',
        tone: 'rose',
      });
    } finally {
      setTestingProvider(null);
    }
  };

  const sourceById = new Map<string, ResearchSourceRecord>();
  for (const s of sources) sourceById.set(s.id, s);
  for (const s of activeReport?.sources ?? []) sourceById.set(s.id, s);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-sky-200/10 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Internet Research
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Decision-gated web search, cited source extraction, and isolated external-memory learning via Jarvis (and J.O.C.A.S.T.A.).
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadWorkspace()}
          className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-900/60 px-3 py-2 text-xs text-slate-200 transition-colors hover:border-sky-300/40 hover:text-white"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {!externalIntegrationsAuthorized && (
        <GlassSurface
          as="div"
          tone="amber"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
        >
          <div className="flex items-start gap-2.5 text-amber-100">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <div>
              <div className="font-semibold">External web research &amp; LangSearch are currently blocked by policy</div>
              <p className="mt-0.5 text-amber-200/90">
                Enable <span className="font-mono">External Web Research &amp; Integration Authorization</span> in Settings → Permissions before running live searches or provider connection tests.
              </p>
            </div>
          </div>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-lg border border-amber-400/45 bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-500/30 whitespace-nowrap"
            >
              Open Permissions Settings
            </button>
          )}
        </GlassSurface>
      )}

      {feedback && (
        <GlassSurface
          as="div"
          tone={feedback.tone === 'rose' ? 'rose' : feedback.tone === 'amber' ? 'amber' : 'subtle'}
          className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-300 underline hover:text-white"
          >
            Dismiss
          </button>
        </GlassSurface>
      )}

      {/* Query Runner & Decision Engine Preview */}
      <GlassSurface className="space-y-3 p-5">
        <SectionHeader title="Research Query & Decision Engine" meta="Real public retrieval · No fabricated citations" />
        <form onSubmit={handleRunResearch} className="space-y-3">
          <div className="flex flex-col gap-3 md:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ask to research docs, latest versions, alternatives, or technical comparisons…"
                aria-label="Research query"
                className="w-full rounded-xl border border-sky-200/15 bg-slate-950/65 py-2.5 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400/55 focus:outline-none"
              />
            </div>
            <input
              type="text"
              value={projectKey}
              onChange={(e) => setProjectKey(e.target.value)}
              placeholder="Project tag (optional)"
              aria-label="Project tag"
              className="rounded-xl border border-sky-200/15 bg-slate-950/65 px-3 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 md:w-44"
            />
            <button
              type="submit"
              disabled={running || !query.trim()}
              className="flex items-center justify-center gap-2 rounded-xl bg-sky-500 px-5 py-2.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50 whitespace-nowrap"
            >
              {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Compass className="h-3.5 w-3.5" />}
              {running ? 'Researching…' : 'Run Research'}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={forceWeb}
                  onChange={(e) => setForceWeb(e.target.checked)}
                  className="accent-sky-400"
                />
                Force web search
              </label>
              <label className="flex items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={autoSaveFindings}
                  onChange={(e) => setAutoSaveFindings(e.target.checked)}
                  className="accent-emerald-400"
                />
                Auto-save verified findings
              </label>
            </div>
            {decision && (
              <div className="flex flex-wrap items-center gap-2 text-slate-300">
                <span className="rounded-lg border border-sky-400/30 bg-sky-500/12 px-2 py-0.5 font-mono text-[11px] text-sky-200">
                  Route: {decision.mode}
                </span>
                <span className="text-slate-400">{decision.reason}</span>
              </div>
            )}
          </div>
          {activeJobId && (() => {
            const activeJob = jobs.find((j) => j.id === activeJobId);
            if (!activeJob) return null;
            return (
              <div className="space-y-1.5 rounded-xl border border-sky-400/25 bg-sky-950/20 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-sky-200">
                    Stage: {activeJob.stage} ({activeJob.progressPct}%)
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCancelActiveJob(activeJob.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/12 px-2.5 py-1 text-[11px] text-amber-200 hover:bg-amber-500/20"
                  >
                    <Square className="h-3 w-3" />
                    Cancel
                  </button>
                </div>
                <progress
                  max={100}
                  value={Math.max(4, Math.min(100, activeJob.progressPct))}
                  aria-label="Research job progress"
                  className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800 accent-sky-400"
                />
              </div>
            );
          })()}
        </form>
      </GlassSurface>

      {/* Main Split: Active Report + Providers/URL Reader */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Structured Report */}
        <div className="space-y-5 lg:col-span-8">
          <GlassSurface className="space-y-4 p-5">
            <SectionHeader
              title={activeReport ? `Report: ${activeReport.query}` : 'Research Report'}
              meta={
                activeReport
                  ? `${activeReport.generatedBy} · ${new Date(activeReport.createdAt).toLocaleString('pt-PT')}`
                  : 'No report yet'
              }
            />

            {!activeReport ? (
              <div className="rounded-xl border border-sky-200/8 bg-slate-950/35 p-6 text-sm text-slate-400">
                Enter a research query above to evaluate whether external search is needed and generate a structured report distinguishing verified facts, conclusions, community viewpoints, and contradictions.
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-sm leading-relaxed text-slate-200">{activeReport.summary}</p>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400 font-mono">
                    <span>Mode: {activeReport.decision.mode}</span>
                    <span>Providers: {activeReport.providersUsed.join(', ') || 'none'}</span>
                    <span>Sources: {activeReport.sources.length}</span>
                    {(activeReport.duplicateSources?.length ?? 0) > 0 && (
                      <span className="text-amber-300">
                        Duplicates skipped: {activeReport.duplicateSources?.length}
                      </span>
                    )}
                    {activeReport.status && <span>Status: {activeReport.status}</span>}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSaveReportFindings(activeReport.id)}
                    disabled={savingFindings || activeReport.sources.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/30 bg-emerald-500/12 px-3 py-1.5 text-[11px] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20 disabled:opacity-45"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    {savingFindings ? 'Saving…' : 'Save Verified Findings'}
                  </button>
                </div>

                {activeReport.verifiedFacts.length > 0 && (
                  <div className="space-y-2 border-t border-sky-200/10 pt-3">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Verified Fact Excerpts
                    </h3>
                    <ul className="space-y-2">
                      {activeReport.verifiedFacts.map((fact, idx) => (
                        <li key={idx} className="rounded-xl border border-emerald-400/15 bg-emerald-950/15 p-3 text-xs leading-relaxed text-slate-200">
                          <div>{fact.claim}</div>
                          <div className="mt-1.5 flex flex-wrap gap-2">
                            {fact.sourceIds.map((sid) => {
                              const src = sourceById.get(sid);
                              const safe = src ? safeExternalUrl(src.url) : null;
                              if (!src || !safe) return null;
                              return (
                                <a
                                  key={sid}
                                  href={safe}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={
                                    onOpenInBrowser
                                      ? (e) => {
                                          if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
                                            e.preventDefault();
                                            onOpenInBrowser(safe);
                                          }
                                        }
                                      : undefined
                                  }
                                  title={onOpenInBrowser ? 'Open in Jarvis Browser' : 'Open externally'}
                                  className="inline-flex items-center gap-1 font-mono text-[11px] text-sky-300 hover:underline"
                                >
                                  {src.domain}
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              );
                            })}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeReport.conclusions.length > 0 && (
                  <div className="space-y-1.5 border-t border-sky-200/10 pt-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-300">
                      Conclusions
                    </h3>
                    <ul className="list-disc space-y-1 pl-5 text-xs text-slate-300">
                      {activeReport.conclusions.map((c, idx) => (
                        <li key={idx}>{c}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeReport.opinions.length > 0 && (
                  <div className="space-y-1.5 border-t border-sky-200/10 pt-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                      Opinions & Community Viewpoints
                    </h3>
                    <ul className="space-y-1.5 text-xs text-slate-300">
                      {activeReport.opinions.map((op, idx) => (
                        <li key={idx} className="rounded-xl border border-amber-400/15 bg-amber-950/15 p-2.5">
                          {op.claim}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeReport.contradictions.length > 0 && (
                  <div className="space-y-1.5 border-t border-sky-200/10 pt-3">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-rose-300">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Contradictions Detected
                    </h3>
                    <ul className="list-disc space-y-1 pl-5 text-xs text-rose-200">
                      {activeReport.contradictions.map((c, idx) => (
                        <li key={idx}>{c}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeReport.unverified.length > 0 && (
                  <div className="space-y-1.5 border-t border-sky-200/10 pt-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Unverified / Notes
                    </h3>
                    <ul className="list-disc space-y-1 pl-5 text-xs text-slate-400">
                      {activeReport.unverified.map((u, idx) => (
                        <li key={idx}>{u}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {(activeReport.unresolvedQuestions?.length ?? 0) > 0 && (
                  <div className="space-y-1.5 border-t border-sky-200/10 pt-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-300/90">
                      Unresolved Questions
                    </h3>
                    <ul className="list-disc space-y-1 pl-5 text-xs text-slate-300">
                      {activeReport.unresolvedQuestions?.map((q, idx) => (
                        <li key={idx}>{q}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {(activeReport.limitations?.length ?? 0) > 0 && (
                  <div className="space-y-1.5 border-t border-sky-200/10 pt-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-300/90">
                      Limitations
                    </h3>
                    <ul className="list-disc space-y-1 pl-5 text-xs text-amber-200/85">
                      {activeReport.limitations?.map((l, idx) => (
                        <li key={idx}>{l}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeReport.memoryContextUsed.length > 0 && (
                  <div className="border-t border-sky-200/10 pt-3 text-xs text-slate-400">
                    <span className="font-semibold text-slate-300">Scoped memory consulted: </span>
                    {activeReport.memoryContextUsed.map((m) => m.name).join(' · ')}
                  </div>
                )}

                {((activeReport.savedFindings?.length ?? 0) > 0 || (activeReport.linkedEntities?.length ?? 0) > 0) && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-sky-200/10 pt-3 text-xs text-emerald-200/90">
                    {(activeReport.savedFindings?.length ?? 0) > 0 && (
                      <span>
                        <span className="font-semibold text-emerald-300">Saved findings: </span>
                        {activeReport.savedFindings?.map((f) => f.name).join(' · ')}
                      </span>
                    )}
                    {(activeReport.linkedEntities?.length ?? 0) > 0 && (
                      <span>
                        <span className="font-semibold text-sky-300">Linked entities: </span>
                        {activeReport.linkedEntities?.join(' · ')}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </GlassSurface>

          {/* Retrieved Source Cards */}
          <GlassSurface className="space-y-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SectionHeader title="Retrieved Sources" meta={`${sources.length} stored locally`} />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handlePruneExpiredSources()}
                  className="rounded-lg border border-sky-200/15 px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-300/40"
                >
                  Prune expired
                </button>
                <button
                  type="button"
                  onClick={() => void handlePruneCache()}
                  className="rounded-lg border border-sky-200/15 px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-300/40"
                >
                  Clear stale cache
                </button>
              </div>
            </div>
            {sources.length === 0 ? (
              <p className="text-xs text-slate-400">No sources retrieved yet.</p>
            ) : (
              <div className="space-y-3">
                {sources.slice(0, 12).map((src) => {
                  const safe = safeExternalUrl(src.url);
                  const isExpired = Boolean(src.expiresAt && Date.parse(src.expiresAt) < Date.now());
                  return (
                    <article
                      key={src.id}
                      className="rounded-xl border border-sky-200/10 bg-slate-950/45 p-3.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {safe ? (
                              <a
                                href={safe}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={
                                  onOpenInBrowser
                                    ? (e) => {
                                        if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
                                          e.preventDefault();
                                          onOpenInBrowser(safe);
                                        }
                                      }
                                    : undefined
                                }
                                title={onOpenInBrowser ? 'Open in Jarvis Browser' : 'Open externally'}
                                className="inline-flex items-center gap-1 text-sm font-medium text-sky-200 hover:text-white hover:underline"
                              >
                                <span className="truncate">{src.title}</span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                            ) : (
                              <span className="text-sm font-medium text-slate-200">{src.title}</span>
                            )}
                            <span
                              className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] uppercase ${tierBadgeClass(
                                src.qualityTier
                              )}`}
                            >
                              {src.qualityTier}
                            </span>
                            {src.snippetOnly && (
                              <span className="rounded-md border border-slate-500/40 bg-slate-800/60 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                snippet-only
                              </span>
                            )}
                            {src.duplicateOfSourceId && (
                              <span className="rounded-md border border-amber-400/35 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                                duplicate
                              </span>
                            )}
                            {src.outdatedWarning && (
                              <span className="rounded-md border border-rose-400/35 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[10px] text-rose-200">
                                outdated
                              </span>
                            )}
                            {src.projectKey && (
                              <span className="font-mono text-[10px] text-sky-300">
                                #{src.projectKey}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-slate-400">
                            <span>{src.domain}</span>
                            <span>·</span>
                            <span>{Math.round(src.confidence * 100)}% conf</span>
                            {src.publishedAt && (
                              <>
                                <span>·</span>
                                <span>pub {src.publishedAt.slice(0, 10)}</span>
                              </>
                            )}
                            {src.updatedAt && (
                              <>
                                <span>·</span>
                                <span>upd {src.updatedAt.slice(0, 10)}</span>
                              </>
                            )}
                            <span>·</span>
                            <span>ret {src.retrievedAt.slice(0, 10)}</span>
                            {src.expiresAt && (
                              <>
                                <span>·</span>
                                <span className={isExpired ? 'text-amber-300' : 'text-slate-400'}>
                                  {isExpired ? 'expired' : 'exp'} {src.expiresAt.slice(0, 10)}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {!src.savedToMemoryNodeId ? (
                            <button
                              type="button"
                              onClick={() => void handleSaveSourceToMemory(src.id)}
                              className="flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/12 px-2.5 py-1 text-[11px] text-sky-200 transition-colors hover:bg-sky-500/20"
                            >
                              <BookmarkPlus className="h-3 w-3" />
                              Save to Memory
                            </button>
                          ) : unlinkMenuSourceId === src.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleUnlinkSource(src.id, false)}
                                className="rounded-lg border border-amber-400/35 bg-amber-500/12 px-2 py-1 text-[10px] text-amber-200 hover:bg-amber-500/20"
                              >
                                Detach
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleUnlinkSource(src.id, true)}
                                className="rounded-lg border border-rose-400/35 bg-rose-500/15 px-2 py-1 text-[10px] text-rose-200 hover:bg-rose-500/25"
                              >
                                + Delete Node
                              </button>
                              <button
                                type="button"
                                onClick={() => setUnlinkMenuSourceId(null)}
                                className="rounded-lg px-1.5 py-1 text-[10px] text-slate-400 hover:text-slate-200"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setUnlinkMenuSourceId(src.id)}
                              className="flex items-center gap-1 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-200 transition-colors hover:border-amber-400/40 hover:text-amber-200"
                            >
                              <Unlink className="h-3 w-3" />
                              Unlink
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleDeleteSource(src.id)}
                            aria-label={`Delete source ${src.title}`}
                            className="rounded-lg p-1.5 text-slate-500 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      {src.inaccessibleReason ? (
                        <p className="mt-2 text-xs text-amber-200">{src.inaccessibleReason}</p>
                      ) : (
                        <p className="mt-2 text-xs leading-relaxed text-slate-300">{src.excerpt}</p>
                      )}
                      {src.outdatedWarning && (
                        <p className="mt-1.5 text-[11px] text-rose-200/90">
                          {src.outdatedWarning}
                        </p>
                      )}
                      {src.injectionFlags.length > 0 && (
                        <p className="mt-2 text-[11px] text-amber-300">
                          Untrusted instruction pattern flagged ({src.injectionFlags.join(', ')}) — content isolated as data.
                        </p>
                      )}
                      {(src.extractedClaims?.length ?? 0) > 0 && (
                        <ul className="mt-2 space-y-1 border-t border-sky-200/8 pt-2 text-[11px] text-slate-300">
                          {src.extractedClaims?.slice(0, 3).map((c, idx) => (
                            <li key={idx} className="flex items-start gap-1.5">
                              <span className="shrink-0 font-mono text-[10px] uppercase text-sky-300">
                                [{c.category}]
                              </span>
                              <span className="line-clamp-2">{c.claim}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {(src.reliabilityNotes?.length ?? 0) > 0 && (
                        <p className="mt-1.5 font-mono text-[10px] text-slate-400">
                          {src.reliabilityNotes?.join(' · ')}
                        </p>
                      )}
                      {src.tables.length > 0 && (
                        <p className="mt-1.5 font-mono text-[10px] text-slate-400">
                          {src.tables.length} structured table(s) extracted
                        </p>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </GlassSurface>
        </div>

        {/* Right: Providers, Direct URL Reader, History, Action Policy */}
        <div className="space-y-5 lg:col-span-4">
          {/* Direct URL Reader */}
          <GlassSurface className="space-y-3 p-5">
            <SectionHeader title="Direct Public URL Reader" meta="Safety-checked" />
            <form onSubmit={handleFetchUrl} className="space-y-2">
              <div className="flex gap-2">
                <input
                  type="url"
                  value={directUrl}
                  onChange={(e) => setDirectUrl(e.target.value)}
                  placeholder="https://example.org/docs"
                  aria-label="Public URL to read"
                  className="min-w-0 flex-1 rounded-xl border border-sky-200/15 bg-slate-950/65 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  disabled={fetchingUrl || !directUrl.trim()}
                  className="flex items-center gap-1.5 rounded-xl bg-sky-500/85 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                >
                  {fetchingUrl ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Globe className="h-3.5 w-3.5" />}
                  Read
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                Blocks local/private network targets, respects login walls &amp; CAPTCHAs, and isolates untrusted page instructions.
              </p>
            </form>
            {fetchedSource && !fetchedSource.inaccessibleReason && (
              <div className="space-y-2 rounded-xl border border-sky-200/10 bg-slate-950/50 p-3 text-xs">
                <div className="font-medium text-slate-100">{fetchedSource.title}</div>
                <p className="leading-relaxed text-slate-300 line-clamp-5">{fetchedSource.excerpt}</p>
                {fetchedSource.tables.length > 0 && (
                  <div className="overflow-x-auto pt-1">
                    <table className="w-full border-collapse text-[11px] font-mono text-slate-300">
                      <tbody>
                        {fetchedSource.tables[0].slice(0, 4).map((row, rIdx) => (
                          <tr key={rIdx} className="border-t border-slate-800">
                            {row.slice(0, 4).map((cell, cIdx) => (
                              <td key={cIdx} className="py-1 pr-2">
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </GlassSurface>

          {/* Search Providers */}
          <GlassSurface className="space-y-3 p-5">
            <SectionHeader title="Search Providers" meta="Fallback order" />
            <div className="space-y-3">
              {providers.map((p) => (
                <div key={p.id} className="space-y-2 rounded-xl border border-sky-200/10 bg-slate-950/45 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <label className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                          <input
                            type="checkbox"
                            checked={p.enabled}
                            onChange={(e) => void handleUpdateProvider(p.id, { enabled: e.target.checked })}
                            className="accent-sky-400"
                          />
                          {p.name}
                        </label>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        {p.requiresApiKey ? 'API key required (server env)' : 'Free / No API key'}
                        {p.paidPossible ? ' · Paid tier possible' : ''}
                      </div>
                    </div>
                    <span
                      className={`font-mono text-[10px] ${
                        p.lastStatus === 'healthy'
                          ? 'text-emerald-300'
                          : p.lastStatus === 'unavailable'
                            ? 'text-rose-300'
                            : 'text-slate-400'
                      }`}
                    >
                      {p.configured ? p.lastStatus : 'not configured'}
                    </span>
                  </div>

                  {p.envVarName && (
                    <div className="font-mono text-[10px] text-slate-400">
                      Env: {p.envVarName} ({p.configured ? 'set' : 'unset'})
                    </div>
                  )}

                  {p.id === 'searxng' && (
                    <div className="flex gap-1.5">
                      <input
                        type="url"
                        value={searxngEndpoint}
                        onChange={(e) => setSearxngEndpoint(e.target.value)}
                        placeholder="http://127.0.0.1:8080"
                        aria-label="SearXNG URL"
                        className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950/80 px-2 py-1 font-mono text-[11px] text-slate-200"
                      />
                      <button
                        type="button"
                        onClick={() => void handleUpdateProvider('searxng', { endpoint: searxngEndpoint })}
                        className="rounded-lg border border-sky-400/30 px-2 py-1 text-[11px] text-sky-200 hover:bg-sky-500/15"
                      >
                        Save
                      </button>
                    </div>
                  )}

                  {p.id === 'langsearch' && (
                    <div className="space-y-2 rounded-lg border border-sky-400/15 bg-slate-950/60 p-2.5 text-[11px]">
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1 text-slate-400">
                          <span>Transport</span>
                          <select
                            aria-label="LangSearch transport"
                            value={p.options?.transport ?? 'api'}
                            onChange={(e) =>
                              void handleUpdateProvider('langsearch', {
                                options: { transport: e.target.value as 'api' | 'mcp' },
                              })
                            }
                            className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px] text-slate-100"
                          >
                            <option value="api">REST API (official)</option>
                            <option value="mcp">Hosted MCP</option>
                          </select>
                        </label>
                        <label className="space-y-1 text-slate-400">
                          <span>Freshness</span>
                          <select
                            aria-label="LangSearch freshness"
                            value={p.options?.freshness ?? 'noLimit'}
                            onChange={(e) =>
                              void handleUpdateProvider('langsearch', {
                                options: {
                                  freshness: e.target.value as SearchProviderOptions['freshness'],
                                },
                              })
                            }
                            className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px] text-slate-100"
                          >
                            <option value="noLimit">Any time</option>
                            <option value="oneDay">Past 24h</option>
                            <option value="oneWeek">Past week</option>
                            <option value="oneMonth">Past month</option>
                            <option value="oneYear">Past year</option>
                          </select>
                        </label>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-1.5 text-slate-400">
                          Results
                          <input
                            type="number"
                            min={1}
                            max={50}
                            value={p.options?.maxResults ?? 6}
                            onChange={(e) =>
                              void handleUpdateProvider('langsearch', {
                                options: { maxResults: Number(e.target.value) },
                              })
                            }
                            className="w-14 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-100 tabular-nums"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-slate-300">
                          <input
                            type="checkbox"
                            checked={p.options?.includeFullText !== false}
                            onChange={(e) =>
                              void handleUpdateProvider('langsearch', {
                                options: { includeFullText: e.target.checked },
                              })
                            }
                            className="accent-sky-400"
                          />
                          Full text
                        </label>
                      </div>

                      <div className="space-y-1">
                        <input
                          type="text"
                          value={lsIncludeDomains || (p.options?.includeDomains ?? []).join(', ')}
                          onChange={(e) => setLsIncludeDomains(e.target.value)}
                          placeholder="Include domains (comma-separated)"
                          aria-label="LangSearch include domains"
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-200 placeholder:text-slate-500"
                        />
                        <input
                          type="text"
                          value={lsExcludeDomains || (p.options?.excludeDomains ?? []).join(', ')}
                          onChange={(e) => setLsExcludeDomains(e.target.value)}
                          placeholder="Exclude domains (comma-separated)"
                          aria-label="LangSearch exclude domains"
                          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-200 placeholder:text-slate-500"
                        />
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              const inc = (lsIncludeDomains || (p.options?.includeDomains ?? []).join(','))
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean);
                              const exc = (lsExcludeDomains || (p.options?.excludeDomains ?? []).join(','))
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean);
                              void handleUpdateProvider('langsearch', {
                                options: { includeDomains: inc, excludeDomains: exc },
                              });
                            }}
                            className="rounded border border-sky-400/30 px-2 py-0.5 text-[10px] text-sky-200 hover:bg-sky-500/15"
                          >
                            Save filters
                          </button>
                          <button
                            type="button"
                            disabled={!p.configured || testingProvider === 'langsearch'}
                            onClick={() => void handleTestProvider('langsearch')}
                            className="rounded border border-emerald-400/30 px-2 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-500/15 disabled:opacity-45"
                            title="Runs 1 live search query (consumes API quota)"
                          >
                            {testingProvider === 'langsearch' ? 'Testing…' : 'Test live (1 query)'}
                          </button>
                        </div>
                      </div>
                      <p className="text-[10px] text-slate-500">
                        Store key in Settings → API Keys &amp; Secrets. Rate limits and plan quotas apply.
                      </p>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                      Priority
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={p.priority}
                        onChange={(e) => void handleUpdateProvider(p.id, { priority: Number(e.target.value) })}
                        className="w-12 rounded border border-slate-700 bg-slate-950/80 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 tabular-nums"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleCheckProvider(p.id)}
                      disabled={checkingProvider === p.id}
                      className="rounded-lg border border-sky-200/15 px-2.5 py-1 text-[11px] text-slate-200 hover:border-sky-300/40"
                    >
                      {checkingProvider === p.id ? 'Checking…' : 'Check health'}
                    </button>
                  </div>
                  {p.cooldownUntil && Date.parse(p.cooldownUntil) > Date.now() && (
                    <p className="text-[10px] font-mono text-amber-300">
                      Cooldown active until {new Date(p.cooldownUntil).toLocaleTimeString('pt-PT')}
                    </p>
                  )}
                  {p.lastError && <p className="text-[10px] text-amber-300">{p.lastError}</p>}
                </div>
              ))}
            </div>
          </GlassSurface>

          {/* Recent Reports */}
          {reports.length > 1 && (
            <GlassSurface className="space-y-2 p-5">
              <SectionHeader title="Recent Reports" meta={`${reports.length}`} />
              <div className="space-y-1.5">
                {reports.slice(0, 6).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setActiveReport(r)}
                    className={`w-full rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                      activeReport?.id === r.id
                        ? 'border-sky-400/40 bg-sky-500/12 text-sky-100'
                        : 'border-sky-200/8 bg-slate-950/35 text-slate-300 hover:border-sky-300/30'
                    }`}
                  >
                    <div className="truncate font-medium">{r.query}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                      {r.decision.mode} · {r.sources.length} sources
                    </div>
                  </button>
                ))}
              </div>
            </GlassSurface>
          )}

          {/* Browser Action Safety Policy */}
          {policy.length > 0 && (
            <GlassSurface className="space-y-2.5 p-5">
              <SectionHeader
                title="Browser Confirmation Policy"
                meta={
                  <span className="inline-flex items-center gap-1 text-emerald-300">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Active
                  </span>
                }
              />
              <div className="space-y-1.5">
                {policy.map((rule) => (
                  <div
                    key={rule.action}
                    className="rounded-lg border border-sky-200/8 bg-slate-950/35 px-3 py-2 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-slate-200">
                        L{rule.level} · {rule.label}
                      </span>
                      <span className={rule.requiresConfirmation ? 'text-amber-300' : 'text-emerald-300'}>
                        {rule.requiresConfirmation ? 'Confirm' : 'Auto'}
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400">{rule.action}</div>
                  </div>
                ))}
              </div>
            </GlassSurface>
          )}
        </div>
      </div>
    </div>
  );
}
