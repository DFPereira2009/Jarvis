import React, { useState } from 'react';
import {
  Box,
  Download,
  ExternalLink,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  CatalogModelFile,
  CatalogModelItem,
  CatalogProviderId,
  CatalogProviderSearchError,
  CatalogProviderStatus,
  CatalogSortOption,
  StudioModelAsset,
} from '../../shared/printStudioTypes';
import { GlassSurface, SectionHeader } from '../ui/GlassPrimitives';
import { apiFetch } from '../../utils/apiClient';

interface CatalogDiscoveryTabProps {
  providers: CatalogProviderStatus[];
  onProvidersUpdated: (next: CatalogProviderStatus[]) => void;
  onModelImported: (asset: StudioModelAsset, addToPlate: boolean) => void;
  onNotice: (text: string, tone: 'ok' | 'amber' | 'rose') => void;
}

export function CatalogDiscoveryTab({
  providers,
  onProvidersUpdated,
  onModelImported,
  onNotice,
}: CatalogDiscoveryTabProps) {
  const [query, setQuery] = useState('calibration');
  const [selectedProviders, setSelectedProviders] = useState<CatalogProviderId[]>(['printables']);
  const [format, setFormat] = useState<'all' | 'stl' | '3mf' | 'obj'>('all');
  const [category, setCategory] = useState('');
  const [license, setLicense] = useState('');
  const [sort, setSort] = useState<CatalogSortOption>('popular');
  const [printableOnly, setPrintableOnly] = useState(true);

  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<CatalogModelItem[]>([]);
  const [searchErrors, setSearchErrors] = useState<CatalogProviderSearchError[]>([]);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [chosenFiles, setChosenFiles] = useState<Record<string, string>>({});

  // API keys management
  const [showKeyConfig, setShowKeyConfig] = useState(false);
  const [thingiverseKey, setThingiverseKey] = useState('');
  const [mmfKey, setMmfKey] = useState('');
  const [savingKeyProvider, setSavingKeyProvider] = useState<CatalogProviderId | null>(null);
  const [generatingPart, setGeneratingPart] = useState<string | null>(null);

  const toggleProvider = (id: CatalogProviderId) => {
    setSelectedProviders((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((p) => p !== id) : prev;
      }
      return [...prev, id];
    });
  };

  const handleSearch = async (ev?: React.FormEvent) => {
    ev?.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    setSearchErrors([]);
    try {
      const resp = await apiFetch('/api/print-studio/catalog/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: query.trim(),
          providers: selectedProviders,
          format,
          category: category.trim() || undefined,
          license: license.trim() || undefined,
          sort,
          printableOnly,
          limit: 12,
        }),
      });
      const data = (await resp.json()) as {
        results?: CatalogModelItem[];
        errors?: CatalogProviderSearchError[];
        error?: string;
      };
      if (!resp.ok) {
        onNotice(data.error || 'Catalog search failed.', 'rose');
        return;
      }
      setResults(Array.isArray(data.results) ? data.results : []);
      setSearchErrors(Array.isArray(data.errors) ? data.errors : []);
    } catch {
      onNotice('Network error while searching 3D model catalogs.', 'rose');
    } finally {
      setSearching(false);
    }
  };

  const handleSaveApiKey = async (provider: CatalogProviderId, apiKey: string) => {
    setSavingKeyProvider(provider);
    try {
      const resp = await apiFetch('/api/print-studio/catalog/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, apiKey }),
      });
      const data = (await resp.json()) as {
        providers?: CatalogProviderStatus[];
        error?: string;
      };
      if (!resp.ok) {
        onNotice(data.error || 'Failed to save API token.', 'rose');
        return;
      }
      if (data.providers) {
        onProvidersUpdated(data.providers);
      }
      onNotice(
        apiKey.trim()
          ? `Saved encrypted ${provider} token in Jarvis SecretStore.`
          : `Cleared ${provider} token.`,
        'ok'
      );
      if (provider === 'thingiverse') setThingiverseKey('');
      if (provider === 'myminifactory') setMmfKey('');
    } finally {
      setSavingKeyProvider(null);
    }
  };

  const handleImportCatalogFile = async (
    item: CatalogModelItem,
    file: CatalogModelFile,
    addToPlate: boolean
  ) => {
    if (!file.downloadUrl) {
      onNotice('No direct STL/3MF/OBJ download URL was returned by the provider for this file.', 'amber');
      return;
    }
    const key = `${item.id}:${file.id}`;
    setDownloadingKey(key);
    try {
      const resp = await apiFetch('/api/print-studio/catalog/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: item.provider,
          downloadUrl: file.downloadUrl,
          filename: file.name,
          title: item.title,
          sourceUrl: item.sourceUrl,
          creator: item.creator,
          license: item.license,
          categories: item.categories,
        }),
      });
      const data = (await resp.json()) as { asset?: StudioModelAsset; error?: string };
      if (!resp.ok || !data.asset) {
        onNotice(data.error || 'Failed to download model file.', 'rose');
        return;
      }
      onModelImported(data.asset, addToPlate);
      onNotice(
        addToPlate
          ? `Downloaded "${data.asset.name}" and placed on build plate.`
          : `Downloaded "${data.asset.name}" to My 3D Models.`,
        'ok'
      );
    } catch {
      onNotice('Failed to download model from catalog.', 'rose');
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleGenerateParametric = async (
    kind: 'cube_20mm' | 'bed_test_grid' | 'overhang_bridge' | 'cylinder_tower'
  ) => {
    setGeneratingPart(kind);
    try {
      const resp = await apiFetch('/api/print-studio/models/parametric', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind }),
      });
      const data = (await resp.json()) as { asset?: StudioModelAsset; error?: string };
      if (!resp.ok || !data.asset) {
        onNotice(data.error || 'Failed to generate calibration model.', 'rose');
        return;
      }
      onModelImported(data.asset, true);
      onNotice(`Generated "${data.asset.name}" and added to build plate.`, 'ok');
    } finally {
      setGeneratingPart(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Offline Parametric Calibration Kit */}
      <GlassSurface className="p-4">
        <SectionHeader
          title="Offline Parametric Calibration Parts"
          meta="Zero-network STL generation for printer tuning"
        />
        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              { id: 'cube_20mm', title: '20mm Calibration Cube', desc: 'XYZ dimensional accuracy check' },
              { id: 'bed_test_grid', title: '5-Point Bed Level Test', desc: 'First-layer adhesion & tramming' },
              { id: 'overhang_bridge', title: 'Bridging Span Test', desc: '42mm cooling & bridging check' },
              { id: 'cylinder_tower', title: 'Cylinder Seam Tower', desc: 'Z-seam & retraction tuning' },
            ] as const
          ).map((part) => (
            <button
              key={part.id}
              type="button"
              disabled={generatingPart !== null}
              onClick={() => void handleGenerateParametric(part.id)}
              className="flex items-start justify-between gap-2 rounded-xl border border-slate-300/80 bg-white/60 p-3 text-left transition-colors hover:border-sky-400/50 hover:bg-sky-50/70 disabled:opacity-50 dark:border-sky-200/15 dark:bg-slate-900/55 dark:hover:border-sky-400/40 dark:hover:bg-slate-900"
            >
              <div>
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {part.title}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                  {part.desc}
                </div>
              </div>
              {generatingPart === part.id ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-400" />
              ) : (
                <Sparkles className="h-4 w-4 shrink-0 text-sky-500 dark:text-sky-400" />
              )}
            </button>
          ))}
        </div>
      </GlassSurface>

      {/* Online 3D Model Catalog Search */}
      <GlassSurface className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionHeader
            title="Discover Printable 3D Models"
            meta="Authorized HTTPS catalog APIs with strict host allowlists"
          />
          <button
            type="button"
            onClick={() => setShowKeyConfig((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300/80 bg-white/60 px-3 py-1.5 text-xs font-medium text-slate-800 hover:border-sky-400/50 dark:border-sky-200/15 dark:bg-slate-900/55 dark:text-slate-200"
          >
            <KeyRound className="h-3.5 w-3.5 text-sky-500 dark:text-sky-400" />
            <span>Catalog API Tokens</span>
          </button>
        </div>

        {showKeyConfig && (
          <div className="mt-3 grid grid-cols-1 gap-3 rounded-xl border border-slate-300/80 bg-slate-100/70 p-3 md:grid-cols-2 dark:border-sky-200/15 dark:bg-slate-950/65">
            {providers
              .filter((p) => p.requiresApiKey)
              .map((p) => {
                const isThing = p.id === 'thingiverse';
                const val = isThing ? thingiverseKey : mmfKey;
                const setVal = isThing ? setThingiverseKey : setMmfKey;
                return (
                  <div key={p.id} className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{p.name}</span>
                      <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        {p.apiKeyConfigured ? `Configured (${p.apiKeyHint})` : 'Token not set'}
                      </span>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="password"
                        value={val}
                        onChange={(e) => setVal(e.target.value)}
                        placeholder={`Paste ${p.name} API token`}
                        className="flex-1 rounded-xl border border-slate-300/80 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        disabled={savingKeyProvider === p.id}
                        onClick={() => void handleSaveApiKey(p.id, val)}
                        className="rounded-xl border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-700 hover:bg-sky-500/25 dark:text-sky-200"
                      >
                        {val.trim() ? 'Save' : 'Clear'}
                      </button>
                    </div>
                  </div>
                );
              })}
          </div>
        )}

        <form onSubmit={(e) => void handleSearch(e)} className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search brackets, enclosures, gridfinity, fan ducts, RC parts..."
                className="w-full rounded-xl border border-slate-300/80 bg-white/80 py-2 pr-3 pl-9 text-xs text-slate-900 focus:border-sky-400 focus:outline-none dark:border-sky-200/15 dark:bg-slate-900/70 dark:text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={searching}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
            >
              {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              <span>Search Models</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">Sources:</span>
            {providers.map((p) => {
              const active = selectedProviders.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => toggleProvider(p.id)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'border-sky-400/50 bg-sky-500/15 text-sky-800 dark:text-sky-200'
                      : 'border-slate-300/80 bg-white/50 text-slate-600 dark:border-sky-200/15 dark:bg-slate-900/45 dark:text-slate-400'
                  }`}
                >
                  <span>{p.name}</span>
                  {p.requiresApiKey && !p.apiKeyConfigured && (
                    <span className="text-[10px] text-amber-500 dark:text-amber-300">(Key)</span>
                  )}
                </button>
              );
            })}

            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as 'all' | 'stl' | '3mf' | 'obj')}
              className="rounded-xl border border-slate-300/80 bg-white/80 px-2.5 py-1 text-xs text-slate-800 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="all">All Formats</option>
              <option value="stl">STL</option>
              <option value="3mf">3MF</option>
              <option value="obj">OBJ</option>
            </select>

            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as CatalogSortOption)}
              className="rounded-xl border border-slate-300/80 bg-white/80 px-2.5 py-1 text-xs text-slate-800 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="popular">Popular</option>
              <option value="newest">Newest</option>
              <option value="rating">Highest Rated</option>
            </select>

            <input
              type="text"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="Category filter..."
              className="w-32 rounded-xl border border-slate-300/80 bg-white/80 px-2.5 py-1 text-xs text-slate-800 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-200"
            />

            <input
              type="text"
              value={license}
              onChange={(e) => setLicense(e.target.value)}
              placeholder="License (CC, MIT...)"
              className="w-32 rounded-xl border border-slate-300/80 bg-white/80 px-2.5 py-1 text-xs text-slate-800 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-200"
            />

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={printableOnly}
                onChange={(e) => setPrintableOnly(e.target.checked)}
                className="accent-sky-500"
              />
              <span>Printable files only</span>
            </label>
          </div>
        </form>

        {searchErrors.length > 0 && (
          <div className="mt-3 space-y-1.5">
            {searchErrors.map((err) => (
              <div
                key={err.provider}
                className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
              >
                <span className="font-semibold uppercase">{err.provider}: </span>
                <span>{err.error}</span>
              </div>
            ))}
          </div>
        )}
      </GlassSurface>

      {/* Catalog Results Grid */}
      {results.length > 0 && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {results.map((item) => {
            const downloadableFiles = item.files.filter((f) => Boolean(f.downloadUrl));
            const selectedFileId = chosenFiles[item.id] ?? downloadableFiles[0]?.id ?? '';
            const chosenFile =
              downloadableFiles.find((f) => f.id === selectedFileId) ?? downloadableFiles[0];
            const isBusy = chosenFile ? downloadingKey === `${item.id}:${chosenFile.id}` : false;

            return (
              <GlassSurface key={item.id} className="flex flex-col justify-between gap-3 p-4">
                <div className="space-y-2.5">
                  <div className="flex gap-3">
                    <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-300/80 bg-slate-900/75 dark:border-sky-200/15">
                      {item.previewImageUrl ? (
                        <img
                          src={item.previewImageUrl}
                          alt={item.title}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Box className="h-7 w-7 text-sky-400/70" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="line-clamp-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {item.title}
                        </h3>
                        <a
                          href={item.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 text-slate-500 hover:text-sky-400"
                          title={`Open on ${item.providerName}`}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                      <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
                        by <span className="font-medium text-slate-800 dark:text-slate-200">{item.creator}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-slate-600 dark:text-slate-400">
                        <span className="font-mono text-sky-600 dark:text-sky-300">{item.providerName}</span>
                        <span>•</span>
                        <span>{item.formats.map((f) => f.toUpperCase()).join(', ')}</span>
                        {item.downloadsCount !== undefined && (
                          <>
                            <span>•</span>
                            <span className="font-mono">{item.downloadsCount.toLocaleString()} dl</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500 dark:text-emerald-400" />
                    <span className="truncate">License: {item.license}</span>
                  </div>
                </div>

                <div className="space-y-2 border-t border-slate-300/60 pt-2.5 dark:border-sky-200/10">
                  {downloadableFiles.length > 0 ? (
                    <>
                      {downloadableFiles.length > 1 && (
                        <select
                          value={chosenFile?.id ?? ''}
                          onChange={(e) =>
                            setChosenFiles((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          className="w-full rounded-xl border border-slate-300/80 bg-white/80 px-2.5 py-1 text-[11px] text-slate-800 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-200"
                        >
                          {downloadableFiles.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name} ({f.format.toUpperCase()})
                            </option>
                          ))}
                        </select>
                      )}
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={isBusy || !chosenFile}
                          onClick={() => chosenFile && void handleImportCatalogFile(item, chosenFile, false)}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300/80 bg-white/70 px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:border-sky-400/50 disabled:opacity-50 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
                        >
                          {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                          <span>Save</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || !chosenFile}
                          onClick={() => chosenFile && void handleImportCatalogFile(item, chosenFile, true)}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>Add to Plate</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <a
                      href={item.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300/80 bg-white/60 px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-sky-400/50 dark:border-sky-200/15 dark:bg-slate-900/55 dark:text-slate-300"
                    >
                      <Layers className="h-3.5 w-3.5" />
                      <span>Download on {item.providerName} &amp; Import</span>
                    </a>
                  )}
                </div>
              </GlassSurface>
            );
          })}
        </div>
      )}
    </div>
  );
}
