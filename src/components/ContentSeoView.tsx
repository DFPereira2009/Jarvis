import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileText,
  FolderPlus,
  Globe,
  Plus,
  SearchCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  ContentAiGenerateResponse,
  ContentAiSynthesizeResponse,
  ContentAsset,
  ContentAssetType,
  ContentProject,
  ContentPublishStatus,
  ContentTemplate,
  ResearchSynthesisReport,
  SeoAuditReport,
} from '../shared/contentSeoTypes';
import { apiFetch } from '../utils/apiClient';
import { SafeRichText } from './SafeRichText';

type SubTab = 'studio' | 'seo' | 'synthesis' | 'library';

interface SynthesisSourceDraft {
  title: string;
  url: string;
  snippet: string;
  publishedAt: string;
}

interface ContentSeoViewProps {
  onOpenWorkspaceTab?: () => void;
}

export function ContentSeoView({ onOpenWorkspaceTab }: ContentSeoViewProps) {
  const [subTab, setSubTab] = useState<SubTab>('studio');
  const [projects, setProjects] = useState<ContentProject[]>([]);
  const [assets, setAssets] = useState<ContentAsset[]>([]);
  const [templates, setTemplates] = useState<ContentTemplate[]>([]);
  const [audits, setAudits] = useState<SeoAuditReport[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Content Studio form state
  const [draftTitle, setDraftTitle] = useState('');
  const [draftMeta, setDraftMeta] = useState('');
  const [draftKeywords, setDraftKeywords] = useState('');
  const [draftType, setDraftType] = useState<ContentAssetType>('article');
  const [draftLang, setDraftLang] = useState<'pt-PT' | 'en'>('pt-PT');
  const [draftStatus, setDraftStatus] = useState<ContentPublishStatus>('draft');
  const [draftBody, setDraftBody] = useState('');
  const [aiTopic, setAiTopic] = useState('');
  const [aiInstructions, setAiInstructions] = useState('');
  const [allowCloud, setAllowCloud] = useState(false);
  const [busyAi, setBusyAi] = useState(false);

  // SEO Audit state
  const [auditUrl, setAuditUrl] = useState('');
  const [auditHtml, setAuditHtml] = useState('');
  const [auditing, setAuditing] = useState(false);
  const [activeReport, setActiveReport] = useState<SeoAuditReport | null>(null);

  // Research synthesis state
  const [synthTopic, setSynthTopic] = useState('');
  const [synthSaveToWorkspace, setSynthSaveToWorkspace] = useState(true);
  const [synthSources, setSynthSources] = useState<SynthesisSourceDraft[]>([
    { title: '', url: '', snippet: '', publishedAt: '' },
  ]);
  const [synthBusy, setSynthBusy] = useState(false);
  const [synthReport, setSynthReport] = useState<ResearchSynthesisReport | null>(null);
  const activeReportRef = useRef<SeoAuditReport | null>(null);
  const selectedAssetIdRef = useRef<string | null>(null);
  useEffect(() => {
    activeReportRef.current = activeReport;
  }, [activeReport]);
  useEffect(() => {
    selectedAssetIdRef.current = selectedAssetId;
  }, [selectedAssetId]);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await apiFetch('/api/content/snapshot');
      if (!resp.ok) throw new Error('Failed to load Content & SEO workspace.');
      const data = await resp.json();
      setProjects(Array.isArray(data.projects) ? data.projects : []);
      const nextAssets = Array.isArray(data.assets) ? (data.assets as ContentAsset[]) : [];
      setAssets(nextAssets);
      setTemplates(Array.isArray(data.templates) ? data.templates : []);
      const nextAudits = Array.isArray(data.audits) ? (data.audits as SeoAuditReport[]) : [];
      setAudits(nextAudits);
      if (nextAudits.length > 0 && !activeReportRef.current) {
        setActiveReport(nextAudits[0]);
      }
      if (!selectedAssetIdRef.current && nextAssets.length > 0) {
        const first = nextAssets[0];
        setSelectedAssetId(first.id);
        setDraftTitle(first.title);
        setDraftMeta(first.metaDescription);
        setDraftKeywords(first.keywords.join(', '));
        setDraftType(first.type);
        setDraftLang(first.language);
        setDraftStatus(first.status);
        setDraftBody(first.body);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load content store.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const hydrateEditor = (asset: ContentAsset) => {
    setDraftTitle(asset.title);
    setDraftMeta(asset.metaDescription);
    setDraftKeywords(asset.keywords.join(', '));
    setDraftType(asset.type);
    setDraftLang(asset.language);
    setDraftStatus(asset.status);
    setDraftBody(asset.body);
  };

  const handleSelectAsset = (asset: ContentAsset) => {
    setSelectedAssetId(asset.id);
    hydrateEditor(asset);
    setSubTab('studio');
  };

  const handleCreateAsset = async (override?: Partial<{ title: string; type: ContentAssetType; language: 'pt-PT' | 'en'; body: string; outline: string[] }>) => {
    setErrorMsg(null);
    const resp = await apiFetch('/api/content/assets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: projects[0]?.id,
        title: override?.title || 'New Content Draft',
        type: override?.type || draftType,
        language: override?.language || draftLang,
        body: override?.body || '',
        outline: override?.outline || [],
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.asset) {
      setErrorMsg(data.error || 'Could not create content asset.');
      return;
    }
    setAssets((prev) => [data.asset, ...prev]);
    setSelectedAssetId(data.asset.id);
    hydrateEditor(data.asset);
    setSubTab('studio');
    setNoticeMsg('Content draft created.');
  };

  const handleSaveAsset = async () => {
    if (!selectedAssetId) {
      await handleCreateAsset({ title: draftTitle || 'Untitled Content', body: draftBody });
      return;
    }
    setErrorMsg(null);
    const keywords = draftKeywords.split(',').map((k) => k.trim()).filter(Boolean);
    const resp = await apiFetch(`/api/content/assets/${encodeURIComponent(selectedAssetId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: draftTitle,
        metaDescription: draftMeta,
        keywords,
        status: draftStatus,
        body: draftBody,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.asset) {
      setErrorMsg(data.error || 'Failed to save asset.');
      return;
    }
    setAssets((prev) => prev.map((a) => (a.id === data.asset.id ? data.asset : a)));
    setNoticeMsg('Asset saved and version snapshot recorded.');
  };

  const handleDeleteAsset = async (id: string) => {
    const resp = await apiFetch(`/api/content/assets/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!resp.ok) {
      setErrorMsg('Could not delete content asset.');
      return;
    }
    setAssets((prev) => prev.filter((a) => a.id !== id));
    if (selectedAssetId === id) {
      setSelectedAssetId(null);
      setDraftTitle('');
      setDraftMeta('');
      setDraftKeywords('');
      setDraftBody('');
    }
    setNoticeMsg('Content asset deleted.');
  };

  const handleExportAsset = async (format: 'markdown' | 'html') => {
    if (!selectedAssetId) return;
    const resp = await apiFetch(`/api/content/assets/${encodeURIComponent(selectedAssetId)}/export?format=${format}`);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.content) {
      setErrorMsg(data.error || 'Export failed.');
      return;
    }
    const blob = new Blob([data.content], {
      type: format === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = data.filename || `jarvis-content.${format === 'html' ? 'html' : 'md'}`;
    a.click();
    URL.revokeObjectURL(url);
    setNoticeMsg(`Exported as ${format.toUpperCase()}.`);
  };

  const handleSaveToWorkspace = async () => {
    if (!selectedAssetId) return;
    const resp = await apiFetch(`/api/content/assets/${encodeURIComponent(selectedAssetId)}/save-to-workspace`, {
      method: 'POST',
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      setErrorMsg(data.error || 'Failed to save to Workspace.');
      return;
    }
    setNoticeMsg('Saved a copy directly into Workspace documents.');
    if (onOpenWorkspaceTab) onOpenWorkspaceTab();
  };

  const handleGenerateAi = async () => {
    if (!aiTopic.trim()) {
      setErrorMsg('Enter a topic to generate a draft.');
      return;
    }
    setBusyAi(true);
    setErrorMsg(null);
    try {
      const resp = await apiFetch('/api/content/ai/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: draftType,
          language: draftLang,
          topic: aiTopic.trim(),
          keywords: draftKeywords.split(',').map((k) => k.trim()).filter(Boolean),
          instructions: aiInstructions.trim() || undefined,
          existingBody: draftBody.trim() || undefined,
          allowCloud,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as ContentAiGenerateResponse;
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || 'AI generation failed.');
        return;
      }
      if (data.body) {
        setDraftBody(data.body);
        if (data.title && !draftTitle.trim()) setDraftTitle(data.title);
        else if (!draftTitle.trim()) setDraftTitle(aiTopic.trim());
        if (data.metaDescription && !draftMeta.trim()) setDraftMeta(data.metaDescription);
        if (Array.isArray(data.keywords) && data.keywords.length > 0 && !draftKeywords.trim()) {
          setDraftKeywords(data.keywords.join(', '));
        }
        const isLocal = !data.providerId || data.providerId === 'ollama';
        setNoticeMsg(`Draft generated (${isLocal ? 'local model' : `cloud provider: ${data.providerId}`}).`);
      } else {
        setErrorMsg('AI returned an empty draft. Check that your local Ollama model is running.');
      }
    } finally {
      setBusyAi(false);
    }
  };

  const handleRunSeoAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!auditUrl.trim() && !auditHtml.trim()) {
      setErrorMsg('Enter a public URL or paste raw HTML to audit.');
      return;
    }
    setAuditing(true);
    setErrorMsg(null);
    try {
      const resp = await apiFetch('/api/content/seo/audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: auditUrl.trim() || undefined,
          html: auditHtml.trim() || undefined,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.report) {
        setErrorMsg(data.error || 'SEO audit failed.');
        return;
      }
      setActiveReport(data.report);
      setAudits((prev) => [data.report, ...prev]);
      setNoticeMsg('Deterministic HTML SEO audit complete.');
    } finally {
      setAuditing(false);
    }
  };

  const handleSynthesize = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSources = synthSources.filter((s) => s.title.trim() && s.snippet.trim());
    if (!synthTopic.trim() || cleanSources.length === 0) {
      setErrorMsg('Enter a topic and at least one source with title and snippet.');
      return;
    }
    setSynthBusy(true);
    setErrorMsg(null);
    try {
      const resp = await apiFetch('/api/content/ai/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: synthTopic.trim(),
          sources: cleanSources.map((s) => ({
            title: s.title.trim(),
            url: s.url.trim() || 'https://source.local/',
            snippet: s.snippet.trim(),
            publishedAt: s.publishedAt.trim() || undefined,
          })),
          saveToWorkspace: synthSaveToWorkspace,
          allowCloud,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as ContentAiSynthesizeResponse;
      if (!resp.ok || !data.ok || !data.report) {
        setErrorMsg(data.error || 'Synthesis failed.');
        return;
      }
      setSynthReport(data.report);
      setNoticeMsg(
        data.documentId
          ? 'Research synthesis generated and saved to Workspace.'
          : 'Research synthesis generated.'
      );
    } finally {
      setSynthBusy(false);
    }
  };

  const activeAsset = assets.find((a) => a.id === selectedAssetId) || null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800/80 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            Content &amp; Web Intelligence
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Editorial studio, deterministic HTML SEO auditing, and source-grounded research synthesis
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-800 bg-[#06090F] p-1">
          {([
            ['studio', 'Content Studio'],
            ['seo', 'SEO Audit'],
            ['synthesis', 'Research Synthesis'],
            ['library', 'Library & Templates'],
          ] as Array<[SubTab, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                subTab === id
                  ? 'bg-cyan-500/20 text-cyan-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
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

      {loading ? (
        <div className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-8 text-center text-sm text-slate-400">
          Loading Content &amp; SEO workspace…
        </div>
      ) : subTab === 'studio' ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <aside className="space-y-3 rounded-xl border border-slate-800/80 bg-[#0B111C] p-4 lg:col-span-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Drafts ({assets.length})
              </h2>
              <button
                type="button"
                onClick={() => void handleCreateAsset()}
                aria-label="New content draft"
                className="flex items-center gap-1 rounded-lg bg-cyan-500/15 px-2 py-1 text-xs font-medium text-cyan-200 ring-1 ring-cyan-500/30 hover:bg-cyan-500/25"
              >
                <Plus className="h-3.5 w-3.5" />
                New
              </button>
            </div>
            <div className="space-y-1.5 max-h-[480px] overflow-y-auto">
              {assets.length === 0 ? (
                <p className="text-xs text-slate-500">No drafts yet. Create one or pick a template.</p>
              ) : (
                assets.map((asset) => (
                  <button
                    key={asset.id}
                    type="button"
                    onClick={() => handleSelectAsset(asset)}
                    className={`w-full rounded-lg border px-3 py-2 text-left text-xs ${
                      asset.id === selectedAssetId
                        ? 'border-cyan-500/50 bg-cyan-950/25 text-cyan-100'
                        : 'border-slate-800 bg-[#06090F] text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="truncate font-medium">{asset.title}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                      {asset.type.replace('_', ' ')} · {asset.language} · {asset.status}
                    </div>
                  </button>
                ))
              )}
            </div>
          </aside>

          <section className="space-y-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 lg:col-span-9">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Content type"
                  value={draftType}
                  onChange={(e) => setDraftType(e.target.value as ContentAssetType)}
                  className="rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <option value="article">Article</option>
                  <option value="social_post">Social Post</option>
                  <option value="product_description">Product Description</option>
                  <option value="website_copy">Website Copy</option>
                  <option value="seo_brief">SEO Brief</option>
                  <option value="research_report">Research Report</option>
                </select>
                <select
                  aria-label="Content language"
                  value={draftLang}
                  onChange={(e) => setDraftLang(e.target.value as 'pt-PT' | 'en')}
                  className="rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <option value="pt-PT">PT-PT</option>
                  <option value="en">EN</option>
                </select>
                <select
                  aria-label="Publication status"
                  value={draftStatus}
                  onChange={(e) => setDraftStatus(e.target.value as ContentPublishStatus)}
                  className="rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <option value="draft">Draft</option>
                  <option value="review">Review</option>
                  <option value="ready">Ready</option>
                  <option value="published">Published</option>
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveAsset()}
                  className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
                >
                  Save Version
                </button>
                <button
                  type="button"
                  disabled={!selectedAssetId}
                  onClick={() => void handleExportAsset('markdown')}
                  className="flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-200 hover:border-slate-500 disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" />
                  MD
                </button>
                <button
                  type="button"
                  disabled={!selectedAssetId}
                  onClick={() => void handleExportAsset('html')}
                  className="flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-200 hover:border-slate-500 disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" />
                  HTML
                </button>
                <button
                  type="button"
                  disabled={!selectedAssetId}
                  onClick={() => void handleSaveToWorkspace()}
                  className="flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                  Save to Workspace
                </button>
                {selectedAssetId && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteAsset(selectedAssetId)}
                    aria-label="Delete draft"
                    className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:border-rose-500/50 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="space-y-1 text-xs text-slate-300">
                <span>Title</span>
                <input
                  type="text"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
                />
              </label>
              <label className="space-y-1 text-xs text-slate-300">
                <span>Keywords (comma-separated)</span>
                <input
                  type="text"
                  value={draftKeywords}
                  onChange={(e) => setDraftKeywords(e.target.value)}
                  placeholder="local ai, desktop workspace, privacy"
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
                />
              </label>
              <label className="space-y-1 text-xs text-slate-300 md:col-span-2">
                <span>Meta Description</span>
                <input
                  type="text"
                  value={draftMeta}
                  onChange={(e) => setDraftMeta(e.target.value)}
                  placeholder="Concise summary for search results (120–160 chars)"
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-sm text-slate-100"
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs text-slate-300">
              <span>Markdown Body</span>
              <textarea
                rows={10}
                value={draftBody}
                onChange={(e) => setDraftBody(e.target.value)}
                placeholder="Write content in Markdown or generate a local draft below..."
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] p-3 font-mono text-xs leading-relaxed text-slate-100"
              />
            </label>

            <div className="rounded-lg border border-slate-800 bg-[#06090F] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-cyan-200">
                  <Sparkles className="h-4 w-4" />
                  AI Draft Assistant (Local-First)
                </div>
                <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <input
                    type="checkbox"
                    checked={allowCloud}
                    onChange={(e) => setAllowCloud(e.target.checked)}
                  />
                  Allow cloud provider if enabled in Settings
                </label>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={aiTopic}
                  onChange={(e) => setAiTopic(e.target.value)}
                  placeholder="Topic or headline"
                  aria-label="AI draft topic"
                  className="rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-100"
                />
                <input
                  type="text"
                  value={aiInstructions}
                  onChange={(e) => setAiInstructions(e.target.value)}
                  placeholder="Tone / instructions (optional)"
                  aria-label="AI instructions"
                  className="rounded-lg border border-slate-700 bg-[#0B111C] px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <button
                type="button"
                disabled={busyAi}
                onClick={() => void handleGenerateAi()}
                className="rounded-lg bg-cyan-500/20 px-3.5 py-1.5 text-xs font-medium text-cyan-200 ring-1 ring-cyan-500/35 hover:bg-cyan-500/30 disabled:opacity-40"
              >
                {busyAi ? 'Generating…' : 'Generate / Rewrite Draft'}
              </button>
            </div>

            {activeAsset && activeAsset.versions.length > 0 && (
              <div className="text-[11px] text-slate-500">
                Recorded versions: <span className="font-mono tabular-nums">{activeAsset.versions.length}</span>
              </div>
            )}
          </section>
        </div>
      ) : subTab === 'seo' ? (
        <div className="space-y-4">
          <form onSubmit={handleRunSeoAudit} className="space-y-3 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <SearchCheck className="h-4 w-4 text-cyan-400" />
              Deterministic Static HTML SEO Audit
            </div>
            <p className="text-xs text-slate-400">
              Inspects observable HTML only. Backlinks, organic traffic, and field Core Web Vitals are explicitly marked unavailable without external APIs.
            </p>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="space-y-1 text-xs text-slate-300">
                <span>Public URL (fetched via SSRF-safe server proxy)</span>
                <input
                  type="url"
                  value={auditUrl}
                  onChange={(e) => setAuditUrl(e.target.value)}
                  placeholder="https://example.com/page"
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
                />
              </label>
              <label className="space-y-1 text-xs text-slate-300">
                <span>Or paste raw HTML directly (offline audit)</span>
                <textarea
                  rows={3}
                  value={auditHtml}
                  onChange={(e) => setAuditHtml(e.target.value)}
                  placeholder="<html><head><title>...</title></head><body><h1>...</h1></body></html>"
                  className="w-full rounded-lg border border-slate-700 bg-[#06090F] p-2.5 font-mono text-xs text-slate-100"
                />
              </label>
            </div>
            <button
              type="submit"
              disabled={auditing}
              className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40"
            >
              {auditing ? 'Auditing…' : 'Run Deterministic Audit'}
            </button>
          </form>

          {activeReport && (
            <div className="space-y-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <h2 className="font-display text-base font-semibold text-slate-100">
                    Observable HTML Score:{' '}
                    <span className="font-mono text-cyan-300 tabular-nums">{activeReport.observableScore}/100</span>
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-400 truncate max-w-2xl">
                    {activeReport.sourceUrl} · {new Date(activeReport.auditedAt).toLocaleString()}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['Title Length', `${activeReport.metrics.titleLength} chars`],
                  ['Meta Description', `${activeReport.metrics.metaDescriptionLength} chars`],
                  ['H1 Count', String(activeReport.metrics.h1Count)],
                  ['Images Missing Alt', String(activeReport.metrics.imagesMissingAlt)],
                  ['Internal / External Links', `${activeReport.metrics.internalLinks} / ${activeReport.metrics.externalLinks}`],
                  ['Word Count', String(activeReport.metrics.wordCount)],
                  ['Duplicate Paragraphs', String(activeReport.metrics.duplicateParagraphs)],
                  ['HTML Size', `${(activeReport.metrics.htmlBytes / 1024).toFixed(1)} KB`],
                ].map(([label, val]) => (
                  <div key={label} className="rounded-lg border border-slate-800 bg-[#06090F] p-3">
                    <div className="text-[11px] text-slate-400">{label}</div>
                    <div className="mt-1 font-mono text-sm font-semibold text-slate-100 tabular-nums">{val}</div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {[
                  ['Backlinks', activeReport.metrics.backlinksCount],
                  ['Organic Traffic Estimate', activeReport.metrics.organicTrafficEstimate],
                  ['Core Web Vitals (Field)', activeReport.metrics.coreWebVitalsFieldData],
                ].map(([label, status]) => (
                  <div key={label} className="rounded-lg border border-amber-500/30 bg-amber-950/15 p-3">
                    <div className="flex items-center gap-1.5 text-[11px] text-amber-200">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {label}
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-amber-100/80">
                      Unavailable — requires external API ({status})
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Findings ({activeReport.findings.length})
                </h3>
                <ul className="mt-2 space-y-2">
                  {activeReport.findings.map((f) => (
                    <li key={f.id} className="rounded-lg border border-slate-800 bg-[#06090F] p-3 text-xs">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                            f.severity === 'critical'
                              ? 'bg-rose-500/20 text-rose-300'
                              : f.severity === 'warning'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-cyan-500/15 text-cyan-300'
                          }`}
                        >
                          {f.severity}
                        </span>
                        <span className="font-medium text-slate-100">{f.message}</span>
                      </div>
                      <p className="mt-1 text-slate-400">{f.recommendation}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {audits.length > 1 && (
            <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Recent Audits</h3>
              <ul className="mt-2 divide-y divide-slate-800/70">
                {audits.slice(0, 8).map((r) => (
                  <li key={r.id} className="flex items-center justify-between py-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setActiveReport(r)}
                      className="truncate text-slate-200 hover:text-cyan-300"
                    >
                      {r.sourceUrl}
                    </button>
                    <span className="font-mono text-cyan-300 tabular-nums">{r.observableScore}/100</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : subTab === 'synthesis' ? (
        <div className="space-y-4">
          <form onSubmit={handleSynthesize} className="space-y-4 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Globe className="h-4 w-4 text-cyan-400" />
              Source-Grounded Research Synthesis
            </div>
            <label className="block space-y-1 text-xs text-slate-300">
              <span>Research Topic</span>
              <input
                type="text"
                value={synthTopic}
                onChange={(e) => setSynthTopic(e.target.value)}
                required
                placeholder="e.g., Local vision models VRAM usage in 2026"
                className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
              />
            </label>

            <div className="space-y-2">
              {synthSources.map((src, idx) => (
                <div key={idx} className="grid grid-cols-1 gap-2 rounded-lg border border-slate-800 bg-[#06090F] p-3 md:grid-cols-3">
                  <input
                    type="text"
                    placeholder="Source title"
                    value={src.title}
                    onChange={(e) =>
                      setSynthSources((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, title: e.target.value } : item))
                      )
                    }
                    className="rounded border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    type="url"
                    placeholder="Source URL"
                    value={src.url}
                    onChange={(e) =>
                      setSynthSources((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, url: e.target.value } : item))
                      )
                    }
                    className="rounded border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    type="date"
                    value={src.publishedAt}
                    onChange={(e) =>
                      setSynthSources((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, publishedAt: e.target.value } : item))
                      )
                    }
                    aria-label="Published date"
                    className="rounded border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <textarea
                    rows={2}
                    placeholder="Quoted snippet or key finding"
                    value={src.snippet}
                    onChange={(e) =>
                      setSynthSources((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, snippet: e.target.value } : item))
                      )
                    }
                    className="rounded border border-slate-700 bg-[#0B111C] px-2.5 py-1.5 text-xs text-slate-100 md:col-span-3"
                  />
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  setSynthSources((prev) => [...prev, { title: '', url: '', snippet: '', publishedAt: '' }])
                }
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:border-slate-500"
              >
                + Add Source
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={synthSaveToWorkspace}
                  onChange={(e) => setSynthSaveToWorkspace(e.target.checked)}
                />
                Save report to Workspace documents
              </label>
              <button
                type="submit"
                disabled={synthBusy}
                className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40"
              >
                {synthBusy ? 'Synthesizing…' : 'Synthesize Sources'}
              </button>
            </div>
          </form>

          {synthReport && (
            <section className="space-y-3 rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
              <h2 className="font-display text-base font-semibold text-slate-100">{synthReport.topic}</h2>
              <p className="text-xs text-slate-400">
                Sources analyzed: <span className="font-mono tabular-nums">{synthReport.sourcesCount}</span> · Flagged outdated:{' '}
                <span className="font-mono tabular-nums">{synthReport.outdatedSources.length}</span>
                {synthReport.providerId && (
                  <>
                    {' '}· Engine: <span className="font-mono">{synthReport.providerId === 'ollama' ? 'local (ollama)' : synthReport.providerId}</span>
                  </>
                )}
              </p>
              <SafeRichText text={synthReport.summary} />
              {synthReport.outdatedSources.length > 0 && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-950/20 p-3 text-xs text-amber-200">
                  <strong>Outdated sources (&gt;18 months):</strong>
                  <ul className="mt-1 list-disc pl-4 space-y-0.5">
                    {synthReport.outdatedSources.map((src, idx) => (
                      <li key={idx}>{src}</li>
                    ))}
                  </ul>
                </div>
              )}
              {synthReport.contradictionsNote && (
                <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 p-3 text-xs text-cyan-100">
                  <strong>Verification note:</strong> {synthReport.contradictionsNote}
                </div>
              )}
              <div className="border-t border-slate-800 pt-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Citations</h3>
                <SafeRichText text={synthReport.citationsMarkdown} />
              </div>
            </section>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {templates.map((tpl) => (
            <article key={tpl.id} className="flex flex-col justify-between rounded-xl border border-slate-800/80 bg-[#0B111C] p-5">
              <div>
                <div className="flex items-center gap-2 text-cyan-300">
                  <FileText className="h-4 w-4" />
                  <span className="font-mono text-[10px] uppercase">{tpl.language} · {tpl.type.replace('_', ' ')}</span>
                </div>
                <h2 className="mt-2 font-display text-base font-semibold text-slate-100">{tpl.name}</h2>
                <p className="mt-1 text-xs text-slate-400">{tpl.description}</p>
              </div>
              <button
                type="button"
                onClick={() =>
                  void handleCreateAsset({
                    title: tpl.name,
                    type: tpl.type,
                    language: tpl.language,
                    outline: tpl.outline,
                    body: tpl.bodyTemplate,
                  })
                }
                className="mt-4 rounded-lg bg-cyan-500/15 px-3 py-2 text-xs font-medium text-cyan-200 ring-1 ring-cyan-500/35 hover:bg-cyan-500/25"
              >
                Use Template
              </button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
