import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Info,
  Pause,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import {
  formatVoiceBytes,
  type AssessedVoiceModelItem,
  type VoiceDownloadJob,
} from '../../shared/voiceCatalog';
import type { PiperQualityLevel, VoiceGender } from '../../shared/voiceProfiles';
import { apiFetch } from '../../utils/apiClient';

interface AgentUsageItem {
  id: string;
  name: string;
  viaGlobal?: boolean;
}

interface CatalogMeta {
  sourceUrl: string;
  updatedAt: string | null;
  curatedCount: number;
  dynamicCount: number;
  totalCount: number;
  fromCache: boolean;
}

interface VoiceLibraryResponse {
  ok: boolean;
  storageDir: string;
  catalogMeta: CatalogMeta;
  piperProbe?: {
    executableFound: boolean;
    compatible: boolean;
    variant?: string | null;
    version?: string | null;
    meetsPiper15?: boolean | null;
    detail: string;
  } | null;
  models: AssessedVoiceModelItem[];
  agentUsage: Record<string, AgentUsageItem[]>;
  partialDownloads: Record<string, number>;
  jobs: VoiceDownloadJob[];
}

interface ModelDetailsResponse {
  ok: boolean;
  details: {
    installed: boolean;
    externalDetected: boolean;
    onnxValid: boolean | null;
    jsonValid: boolean | null;
    metadata: {
      sampleRate: number | null;
      quality: string | null;
      phonemeType: string | null;
      espeakVoice: string | null;
      numSpeakers: number;
      speakerIdMap: Record<string, number>;
    } | null;
    modelCardText: string | null;
    partialDownloadBytes: number;
  } | null;
  compatibility: {
    compatibleWithPiper193: boolean;
    compatibleWithLegacy: boolean;
    espeakDataRequired: boolean;
    espeakDataFound: boolean | null;
    ramRequiredGb: number;
    ramSufficient: boolean;
    notes: string[];
  } | null;
  affectedAgents: AgentUsageItem[];
}

interface VoiceLibraryTabProps {
  onModelsChanged?: () => void;
}

function genderLabel(gender?: VoiceGender): string {
  switch (gender) {
    case 'male':
      return 'Masculino';
    case 'female':
      return 'Feminino';
    case 'neutral':
      return 'Neutro';
    default:
      return 'Não especificado';
  }
}

export function VoiceLibraryTab({ onModelsChanged }: VoiceLibraryTabProps) {
  const [data, setData] = useState<VoiceLibraryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(null);

  const [query, setQuery] = useState('');
  const [language, setLanguage] = useState('all');
  const [variant, setVariant] = useState('all');
  const [gender, setGender] = useState<VoiceGender | 'all'>('all');
  const [quality, setQuality] = useState<PiperQualityLevel | 'all'>('all');
  const [sizeBucket, setSizeBucket] = useState<'all' | 'small' | 'medium' | 'large'>('all');
  const [installFilter, setInstallFilter] = useState<'all' | 'installed' | 'available'>('all');
  const [sortBy, setSortBy] = useState<'language' | 'quality' | 'name' | 'size'>('language');

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [pendingDeleteAgents, setPendingDeleteAgents] = useState<AgentUsageItem[]>([]);
  const [confirmReplaceId, setConfirmReplaceId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailsMap, setDetailsMap] = useState<Record<string, ModelDetailsResponse>>({});
  const [detailsLoadingId, setDetailsLoadingId] = useState<string | null>(null);

  const loadLibrary = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ kind: 'tts', sortBy });
      if (query.trim()) params.set('q', query.trim());
      if (language !== 'all') params.set('language', language);
      if (variant !== 'all') params.set('variant', variant);
      if (gender !== 'all') params.set('gender', gender);
      if (quality !== 'all') params.set('quality', quality);
      if (sizeBucket !== 'all') params.set('sizeBucket', sizeBucket);
      if (installFilter !== 'all') params.set('installFilter', installFilter);

      const resp = await apiFetch(`/api/voice/library?${params.toString()}`);
      const json = (await resp.json().catch(() => ({}))) as VoiceLibraryResponse & { error?: string };
      if (!resp.ok || !json.ok) {
        setMessage({ text: json.error || 'Falha ao carregar biblioteca de vozes.', tone: 'rose' });
        return;
      }
      setData(json);
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : 'Erro de rede ao consultar biblioteca.',
        tone: 'rose',
      });
    } finally {
      setLoading(false);
    }
  }, [query, language, variant, gender, quality, sizeBucket, installFilter, sortBy]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const hasActiveDownload = Boolean(
    data?.jobs.some((j) => j.status === 'queued' || j.status === 'downloading' || j.status === 'verifying')
  );

  useEffect(() => {
    if (!hasActiveDownload) return;
    const t = window.setInterval(() => {
      void loadLibrary();
    }, 1000);
    return () => window.clearInterval(t);
  }, [hasActiveDownload, loadLibrary]);

  const availableLanguages = useMemo(() => {
    const set = new Set<string>(['pt', 'en', 'es', 'fr']);
    for (const m of data?.models ?? []) {
      const fam = m.primaryLanguage.split(/[-_]/)[0]?.toLowerCase();
      if (fam && fam !== 'multi') set.add(fam);
    }
    return [...set].sort();
  }, [data?.models]);

  const availableVariants = useMemo(() => {
    const set = new Set<string>(['pt-PT', 'en-GB', 'en-US']);
    for (const m of data?.models ?? []) {
      if (m.languageVariant) set.add(m.languageVariant);
    }
    return [...set].sort();
  }, [data?.models]);

  const handleRefreshCatalog = async () => {
    setRefreshingCatalog(true);
    setMessage(null);
    try {
      const resp = await apiFetch('/api/voice/library/refresh', { method: 'POST' });
      const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; addedCount?: number; error?: string };
      if (!resp.ok || !json.ok) {
        setMessage({ text: json.error || 'Não foi possível atualizar o índice oficial.', tone: 'amber' });
        return;
      }
      setMessage({
        text: `Catálogo oficial atualizado manualmente (+${json.addedCount ?? 0} vozes Piper disponíveis no índice).`,
        tone: 'ok',
      });
      await loadLibrary();
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : 'Erro de rede ao atualizar catálogo oficial.',
        tone: 'rose',
      });
    } finally {
      setRefreshingCatalog(false);
    }
  };

  const handleStartDownload = async (modelId: string, options?: { replaceExisting?: boolean; resume?: boolean }) => {
    setMessage(null);
    setConfirmReplaceId(null);
    try {
      const resp = await apiFetch('/api/voice/models/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelId,
          replaceExisting: Boolean(options?.replaceExisting),
          resume: options?.resume !== false,
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!resp.ok || !json.ok) {
        setMessage({ text: json.error || 'Falha ao iniciar transferência.', tone: 'rose' });
        return;
      }
      setMessage({ text: 'Transferência iniciada por ação do utilizador.', tone: 'ok' });
      await loadLibrary();
      onModelsChanged?.();
    } catch (err) {
      setMessage({
        text: err instanceof Error ? err.message : 'Erro de rede ao transferir modelo.',
        tone: 'rose',
      });
    }
  };

  const handleCancelDownload = async (modelId: string, preservePartial: boolean) => {
    try {
      const resp = await apiFetch('/api/voice/models/download/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId, preservePartial }),
      });
      const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!resp.ok || !json.ok) {
        setMessage({ text: json.error || 'Não foi possível cancelar.', tone: 'rose' });
        return;
      }
      setMessage({
        text: preservePartial
          ? 'Transferência em pausa. Pode retomar mais tarde.'
          : 'Transferência cancelada e ficheiros temporários limpos.',
        tone: 'ok',
      });
      await loadLibrary();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : 'Erro ao cancelar.', tone: 'rose' });
    }
  };

  const handleDelete = async (modelId: string, confirmAgentsInUse = false) => {
    setMessage(null);
    try {
      const resp = await apiFetch('/api/voice/models/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId, confirmed: true, confirmAgentsInUse }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        affectedAgents?: AgentUsageItem[];
      };
      if (resp.status === 409 && json.affectedAgents && json.affectedAgents.length > 0) {
        setConfirmDeleteId(modelId);
        setPendingDeleteAgents(json.affectedAgents);
        return;
      }
      if (!resp.ok || !json.ok) {
        setMessage({ text: json.error || 'Não foi possível eliminar o modelo.', tone: 'rose' });
        return;
      }
      setConfirmDeleteId(null);
      setPendingDeleteAgents([]);
      setMessage({ text: 'Modelo removido do armazenamento do Jarvis.', tone: 'ok' });
      await loadLibrary();
      onModelsChanged?.();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : 'Erro ao eliminar modelo.', tone: 'rose' });
    }
  };

  const handleToggleDetails = async (modelId: string) => {
    if (expandedId === modelId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(modelId);
    setDetailsLoadingId(modelId);
    try {
      const resp = await apiFetch(`/api/voice/models/${encodeURIComponent(modelId)}/details`);
      const json = (await resp.json().catch(() => ({}))) as ModelDetailsResponse;
      if (resp.ok && json.ok) {
        setDetailsMap((prev) => ({ ...prev, [modelId]: json }));
      }
    } finally {
      setDetailsLoadingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-100">Biblioteca de Vozes Piper</h3>
            <p className="text-[11px] text-slate-400">
              Catálogo curado e índice oficial <span className="font-mono text-slate-300">rhasspy/piper-voices</span>.
              Nunca descarrega vozes nem binários GPL automaticamente.
            </p>
            {data?.catalogMeta && (
              <p className="text-[11px] text-slate-500">
                {data.catalogMeta.totalCount} entradas ({data.catalogMeta.curatedCount} curadas ·{' '}
                {data.catalogMeta.dynamicCount} do índice oficial)
                {data.catalogMeta.updatedAt
                  ? ` · atualizado em ${new Date(data.catalogMeta.updatedAt).toLocaleString('pt-PT')}`
                  : ' · modo offline (clique para atualizar o índice)'}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRefreshCatalog()}
              disabled={refreshingCatalog}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingCatalog ? 'animate-spin' : ''}`} />
              <span>Atualizar catálogo</span>
            </button>
          </div>
        </div>

        {message && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs ${
              message.tone === 'ok'
                ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                : message.tone === 'amber'
                  ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                  : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            {message.text}
          </div>
        )}

        {/* Filter bar */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="relative flex items-center lg:col-span-2">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Pesquisar voz, idioma ou identificador…"
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500"
            />
          </label>
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            aria-label="Filtrar por idioma"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="all">Todos os idiomas</option>
            {availableLanguages.map((l) => (
              <option key={l} value={l}>
                {l.toUpperCase()}
              </option>
            ))}
          </select>
          <select
            value={variant}
            onChange={(e) => setVariant(e.target.value)}
            aria-label="Filtrar por variante regional"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="all">Todas as variantes</option>
            {availableVariants.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          <select
            value={gender}
            onChange={(e) => setGender(e.target.value as VoiceGender | 'all')}
            aria-label="Filtrar por género"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="all">Género: todos</option>
            <option value="male">Masculino</option>
            <option value="female">Feminino</option>
            <option value="neutral">Neutro</option>
            <option value="unspecified">Não especificado</option>
          </select>
          <select
            value={quality}
            onChange={(e) => setQuality(e.target.value as PiperQualityLevel | 'all')}
            aria-label="Filtrar por qualidade"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="all">Qualidade: todas</option>
            <option value="x_low">x_low</option>
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
          </select>
          <select
            value={sizeBucket}
            onChange={(e) => setSizeBucket(e.target.value as 'all' | 'small' | 'medium' | 'large')}
            aria-label="Filtrar por tamanho"
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="all">Tamanho: todos</option>
            <option value="small">Pequeno (≤ 35 MB)</option>
            <option value="medium">Médio (36–90 MB)</option>
            <option value="large">Grande (&gt; 90 MB)</option>
          </select>
          <div className="flex gap-2">
            <select
              value={installFilter}
              onChange={(e) => setInstallFilter(e.target.value as 'all' | 'installed' | 'available')}
              aria-label="Estado de instalação"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100"
            >
              <option value="all">Todas</option>
              <option value="installed">Instaladas</option>
              <option value="available">Disponíveis</option>
            </select>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'language' | 'quality' | 'name' | 'size')}
              aria-label="Ordenar por"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100"
            >
              <option value="language">Idioma</option>
              <option value="quality">Qualidade</option>
              <option value="name">Nome</option>
              <option value="size">Tamanho</option>
            </select>
          </div>
        </div>

        {/* Voice cards */}
        {loading && !data ? (
          <p className="text-xs text-slate-400">A carregar biblioteca de vozes…</p>
        ) : (data?.models ?? []).length === 0 ? (
          <p className="rounded-lg border border-slate-800 bg-[#06090F] px-4 py-6 text-center text-xs text-slate-400">
            Nenhum modelo corresponde aos filtros selecionados.
          </p>
        ) : (
          <div className="space-y-2.5">
            {(data?.models ?? []).map((model) => {
              const job = model.activeJob;
              const isDownloading = Boolean(
                job && (job.status === 'queued' || job.status === 'downloading' || job.status === 'verifying')
              );
              const partialBytes = data?.partialDownloads?.[model.id] ?? 0;
              const usedBy = data?.agentUsage?.[model.id] ?? [];
              const isConfirmDelete = confirmDeleteId === model.id;
              const isConfirmReplace = confirmReplaceId === model.id;
              const isExpanded = expandedId === model.id;
              const details = detailsMap[model.id];

              return (
                <div
                  key={model.id}
                  className="rounded-lg border border-slate-800 bg-[#06090F] p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-100">{model.name}</span>
                        {model.installed && (
                          <span className="inline-flex items-center gap-1 rounded border border-emerald-400/35 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-200">
                            <CheckCircle2 className="h-3 w-3" />
                            {model.externalDetected ? 'Externa (read-only)' : 'Instalada'}
                          </span>
                        )}
                        {model.deprecatedOrRestricted && (
                          <span className="rounded border border-rose-400/35 bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-200">
                            Restrita (não comercial)
                          </span>
                        )}
                        {model.quality && (
                          <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                            {model.quality}
                          </span>
                        )}
                        <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300">
                          {genderLabel(model.gender)}
                        </span>
                        {model.numSpeakers && model.numSpeakers > 1 && (
                          <span className="rounded border border-sky-400/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-200">
                            {model.numSpeakers} speakers
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400">{model.summary}</p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
                        <span>Idioma: <strong className="text-slate-300">{model.languageVariant || model.primaryLanguage}</strong></span>
                        <span>Tamanho: <strong className="text-slate-300">{model.sizeMb} MB</strong></span>
                        <span>RAM est.: <strong className="text-slate-300">{model.ramRequiredGb} GB</strong></span>
                        <span>Licença: <strong className="text-slate-300">{model.weightsLicense}</strong></span>
                        {model.modelCardUrl && (
                          <a
                            href={model.modelCardUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-0.5 text-cyan-300 hover:underline"
                          >
                            MODEL_CARD <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                      </div>
                      {usedBy.length > 0 && (
                        <p className="text-[10px] text-cyan-200/80">
                          Em uso por: {usedBy.map((a) => `${a.name}${a.viaGlobal ? ' (global)' : ''}`).join(', ')}
                        </p>
                      )}
                      {model.ptPtNote && (
                        <p className="text-[10px] text-amber-200/90">{model.ptPtNote}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleToggleDetails(model.id)}
                        className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-slate-500"
                      >
                        <Info className="h-3 w-3" />
                        Detalhes
                      </button>

                      {isDownloading ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleCancelDownload(model.id, true)}
                            className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200 hover:bg-amber-500/20"
                          >
                            <Pause className="h-3 w-3" />
                            Pausar
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCancelDownload(model.id, false)}
                            className="inline-flex items-center gap-1 rounded border border-rose-400/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                          >
                            <Square className="h-3 w-3" />
                            Cancelar
                          </button>
                        </>
                      ) : model.installed ? (
                        !model.externalDetected && !model.downloadDisabled && !model.requiresExternalRuntime && (
                          <>
                            <button
                              type="button"
                              onClick={() => setConfirmReplaceId(model.id)}
                              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50"
                            >
                              <RefreshCw className="h-3 w-3" />
                              Substituir
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(model.id);
                                setPendingDeleteAgents(usedBy);
                              }}
                              className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                            >
                              <Trash2 className="h-3 w-3" />
                              Eliminar
                            </button>
                          </>
                        )
                      ) : !model.downloadDisabled && !model.requiresExternalRuntime ? (
                        <button
                          type="button"
                          onClick={() => void handleStartDownload(model.id, { resume: partialBytes > 0 })}
                          className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
                        >
                          {partialBytes > 0 ? <Play className="h-3 w-3" /> : <Download className="h-3 w-3" />}
                          {partialBytes > 0 ? `Retomar (${formatVoiceBytes(partialBytes)})` : 'Transferir'}
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {isDownloading && job && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] text-slate-300">
                        <span>{job.stage}</span>
                        <span className="font-mono tabular-nums">
                          {formatVoiceBytes(job.completedBytes)} / {formatVoiceBytes(job.totalBytes)} ({job.progressPct}%)
                        </span>
                      </div>
                      <progress
                        value={Math.max(2, job.progressPct)}
                        max={100}
                        className="h-1.5 w-full overflow-hidden rounded-full accent-cyan-400"
                      />
                    </div>
                  )}

                  {isConfirmReplace && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
                      <span>Voltar a transferir e substituir os ficheiros deste modelo instalado?</span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleStartDownload(model.id, { replaceExisting: true, resume: false })}
                          className="rounded bg-amber-400 px-2.5 py-1 font-semibold text-slate-950 hover:bg-amber-300"
                        >
                          Confirmar substituição
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmReplaceId(null)}
                          className="rounded border border-slate-600 px-2 py-1 text-slate-200"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}

                  {isConfirmDelete && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-100">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300 mt-0.5" />
                        <span>
                          Eliminar <strong>{model.name}</strong> do disco?
                          {pendingDeleteAgents.length > 0 && (
                            <>
                              {' '}
                              Agentes afetados:{' '}
                              <strong>{pendingDeleteAgents.map((a) => a.name).join(', ')}</strong> (ficarão com fallback preservando o perfil vocal).
                            </>
                          )}
                        </span>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDelete(model.id, pendingDeleteAgents.length > 0)}
                          className="rounded bg-rose-500 px-2.5 py-1 font-semibold text-slate-950 hover:bg-rose-400"
                        >
                          Confirmar eliminação
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(null);
                            setPendingDeleteAgents([]);
                          }}
                          className="rounded border border-slate-600 px-2 py-1 text-slate-200"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}

                  {isExpanded && (
                    <div className="border-t border-slate-800/80 pt-2.5 text-[11px] text-slate-300 space-y-2">
                      {detailsLoadingId === model.id && !details ? (
                        <p className="text-slate-400">A verificar metadados e compatibilidade…</p>
                      ) : details ? (
                        <>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div className="rounded border border-slate-800 bg-slate-950/60 p-2.5 space-y-1">
                              <div className="font-semibold text-slate-200">Compatibilidade</div>
                              {details.compatibility ? (
                                <ul className="space-y-0.5 text-[10px] text-slate-400">
                                  <li>
                                    Piper 1.9.3 C++:{' '}
                                    <strong className={details.compatibility.compatibleWithPiper193 ? 'text-emerald-300' : 'text-rose-300'}>
                                      {details.compatibility.compatibleWithPiper193 ? 'Compatível' : 'Incompatível'}
                                    </strong>
                                  </li>
                                  <li>
                                    Piper legado:{' '}
                                    <strong className={details.compatibility.compatibleWithLegacy ? 'text-emerald-300' : 'text-amber-300'}>
                                      {details.compatibility.compatibleWithLegacy ? 'Compatível' : 'Requer >= 1.5'}
                                    </strong>
                                  </li>
                                  <li>
                                    espeak-ng-data:{' '}
                                    <strong className="text-slate-200">
                                      {details.compatibility.espeakDataFound === true
                                        ? 'Detetado'
                                        : details.compatibility.espeakDataFound === false
                                          ? 'Em falta'
                                          : details.compatibility.espeakDataRequired
                                            ? 'Necessário (verificar binário)'
                                            : 'Não obrigatório'}
                                    </strong>
                                  </li>
                                  {details.compatibility.notes.map((n, idx) => (
                                    <li key={idx} className="text-amber-200/90">• {n}</li>
                                  ))}
                                </ul>
                              ) : (
                                <p className="text-[10px] text-slate-500">Sem relatório específico de Piper.</p>
                              )}
                            </div>
                            <div className="rounded border border-slate-800 bg-slate-950/60 p-2.5 space-y-1">
                              <div className="font-semibold text-slate-200">Estrutura &amp; Speakers</div>
                              {details.details?.metadata ? (
                                <ul className="space-y-0.5 text-[10px] text-slate-400">
                                  <li>ONNX: <strong className={details.details.onnxValid ? 'text-emerald-300' : 'text-rose-300'}>{details.details.onnxValid ? 'Válido' : 'Inválido'}</strong></li>
                                  <li>JSON: <strong className={details.details.jsonValid ? 'text-emerald-300' : 'text-rose-300'}>{details.details.jsonValid ? 'Válido' : 'Inválido'}</strong></li>
                                  <li>Sample rate: <strong className="text-slate-200">{details.details.metadata.sampleRate ?? '—'} Hz</strong></li>
                                  <li>Phoneme type: <strong className="text-slate-200">{details.details.metadata.phonemeType ?? '—'}</strong></li>
                                  <li>Speakers: <strong className="text-slate-200">{details.details.metadata.numSpeakers}</strong></li>
                                  {Object.keys(details.details.metadata.speakerIdMap).length > 0 && (
                                    <li className="truncate">
                                      Mapa: {Object.entries(details.details.metadata.speakerIdMap).slice(0, 6).map(([k, v]) => `${k}(#${v})`).join(', ')}
                                    </li>
                                  )}
                                </ul>
                              ) : (
                                <p className="text-[10px] text-slate-500">
                                  Instale o modelo para inspecionar o ficheiro .onnx e .onnx.json localmente.
                                </p>
                              )}
                            </div>
                          </div>
                          {details.details?.modelCardText && (
                            <pre className="max-h-40 overflow-auto rounded border border-slate-800 bg-slate-950/80 p-2.5 text-[10px] text-slate-400 whitespace-pre-wrap">
                              {details.details.modelCardText}
                            </pre>
                          )}
                        </>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
