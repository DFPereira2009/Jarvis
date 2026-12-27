import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  Eye,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
  X,
  XCircle,
} from 'lucide-react';
import type { ClientConfigSnapshot } from '../shared/configTypes';
import { estimateModelMemoryRequirement, resolveModelProviderId } from '../shared/core';
import {
  CURATED_OLLAMA_CATALOG,
  assessCatalogForHardware,
  normalizeOllamaModelTag,
  validateOllamaModelTag,
  type AssessedLocalCatalogItem,
  type OllamaPullJob,
} from '../shared/localModelCatalog';
import type {
  ModelDiagnosticsReport,
  ModelExecutionTier,
  ModelInfo,
  OllamaDesktopRuntimeState,
  OllamaProbeResult,
  OllamaThinkMode,
  OpenJarvisState,
} from '../shared/types';
import { apiFetch } from '../utils/apiClient';
import { GlassSurface, SectionHeader } from './ui/GlassPrimitives';

interface AiControlViewProps {
  state: OpenJarvisState;
  configSnapshot?: ClientConfigSnapshot | null;
  onRefresh: () => Promise<void>;
}

function compatibilityBadge(status?: ModelInfo['compatibility']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'recommended':
      return { label: 'Recommended', className: 'text-emerald-300' };
    case 'compatible':
      return { label: 'Compatible', className: 'text-sky-300' };
    case 'tight':
      return { label: 'Tight Fit', className: 'text-amber-300' };
    case 'incompatible':
      return { label: 'Incompatible', className: 'text-rose-400' };
    default:
      return { label: 'Unknown', className: 'text-slate-400' };
  }
}

function executionTierBadge(tier?: ModelExecutionTier): {
  label: string;
  className: string;
} | null {
  switch (tier) {
    case 'vram':
      return { label: 'Fits in VRAM', className: 'text-emerald-300' };
    case 'offload':
      return { label: 'VRAM + RAM Offload', className: 'text-amber-300' };
    case 'exceeds_ram':
      return { label: 'Likely Exceeds RAM', className: 'text-rose-300' };
    case 'unknown':
      return { label: 'Unknown Fit', className: 'text-slate-400' };
    case 'unavailable':
      return { label: 'Cannot Execute', className: 'text-rose-400' };
    default:
      return null;
  }
}

export function AiControlView({ state, configSnapshot, onRefresh }: AiControlViewProps) {
  const [ollamaUrl, setOllamaUrl] = useState(state.routingConfig.ollamaUrl);
  const [nvidiaBaseUrl, setNvidiaBaseUrl] = useState(
    state.routingConfig.nvidiaBaseUrl || 'https://integrate.api.nvidia.com/v1'
  );
  const [ollamaInitialTimeoutSec, setOllamaInitialTimeoutSec] = useState(
    String(Math.round((state.routingConfig.ollamaInitialTimeoutMs ?? 180_000) / 1000))
  );
  const [ollamaStallTimeoutSec, setOllamaStallTimeoutSec] = useState(
    String(Math.round((state.routingConfig.ollamaStallTimeoutMs ?? 60_000) / 1000))
  );
  const [ollamaDiagnosticsTimeoutSec, setOllamaDiagnosticsTimeoutSec] = useState(
    String(Math.round((state.routingConfig.ollamaDiagnosticsTimeoutMs ?? 120_000) / 1000))
  );
  const [testingProvider, setTestingProvider] = useState<string | null>(null);
  const [providerTestResult, setProviderTestResult] = useState<
    Record<string, { ok: boolean; message: string }>
  >({});
  const [probeResult, setProbeResult] = useState<OllamaProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [unloadingId, setUnloadingId] = useState<string | null>(null);

  const [diagnostics, setDiagnostics] = useState<ModelDiagnosticsReport | null>(null);
  const [runningDiagnostics, setRunningDiagnostics] = useState(false);

  const [catalogItems, setCatalogItems] = useState<AssessedLocalCatalogItem[] | null>(null);
  const [pullJobs, setPullJobs] = useState<OllamaPullJob[]>([]);
  const [catalogFilter, setCatalogFilter] = useState<
    'all' | 'installed' | 'fits' | 'vision' | 'coding' | 'reasoning'
  >('all');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [customPullTag, setCustomPullTag] = useState('');
  const [modelManagerNotice, setModelManagerNotice] = useState<{
    tone: 'error' | 'info';
    text: string;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmIncompatiblePullId, setConfirmIncompatiblePullId] = useState<string | null>(null);
  const [deletingModelId, setDeletingModelId] = useState<string | null>(null);

  useEffect(() => {
    setOllamaUrl(state.routingConfig.ollamaUrl);
  }, [state.routingConfig.ollamaUrl]);

  useEffect(() => {
    setNvidiaBaseUrl(state.routingConfig.nvidiaBaseUrl || 'https://integrate.api.nvidia.com/v1');
  }, [state.routingConfig.nvidiaBaseUrl]);

  useEffect(() => {
    setOllamaInitialTimeoutSec(
      String(Math.round((state.routingConfig.ollamaInitialTimeoutMs ?? 180_000) / 1000))
    );
  }, [state.routingConfig.ollamaInitialTimeoutMs]);

  useEffect(() => {
    setOllamaStallTimeoutSec(
      String(Math.round((state.routingConfig.ollamaStallTimeoutMs ?? 60_000) / 1000))
    );
  }, [state.routingConfig.ollamaStallTimeoutMs]);

  useEffect(() => {
    setOllamaDiagnosticsTimeoutSec(
      String(Math.round((state.routingConfig.ollamaDiagnosticsTimeoutMs ?? 120_000) / 1000))
    );
  }, [state.routingConfig.ollamaDiagnosticsTimeoutMs]);

  const desktopBridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
  const [desktopOllamaState, setDesktopOllamaState] = useState<OllamaDesktopRuntimeState | null>(null);
  const [managingOllama, setManagingOllama] = useState(false);

  useEffect(() => {
    if (!desktopBridge?.ollamaGetState) return;
    let active = true;
    void desktopBridge
      .ollamaGetState()
      .then((snap) => {
        if (active && snap) setDesktopOllamaState(snap);
      })
      .catch(() => {});
    const unsubscribe = desktopBridge.onOllamaStateChange?.((snap) => {
      if (active && snap) setDesktopOllamaState(snap);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [desktopBridge]);

  const handleStartOrRetryOllama = async () => {
    if (!desktopBridge?.ollamaEnsureRunning) return;
    setManagingOllama(true);
    try {
      const res = await desktopBridge.ollamaEnsureRunning();
      if (res.state) setDesktopOllamaState(res.state);
      if (res.ok) {
        await apiFetch('/api/models/ollama/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: res.state?.endpoint || ollamaUrl }),
        }).catch(() => {});
        await onRefresh();
      }
    } finally {
      setManagingOllama(false);
    }
  };

  const handleStopManagedOllama = async () => {
    if (!desktopBridge?.ollamaStopOwned) return;
    setManagingOllama(true);
    try {
      const res = await desktopBridge.ollamaStopOwned();
      if (res.state) setDesktopOllamaState(res.state);
      await onRefresh();
    } finally {
      setManagingOllama(false);
    }
  };

  const formatDesktopOllamaStatus = (rt: OllamaDesktopRuntimeState): { label: string; tone: 'emerald' | 'sky' | 'amber' | 'rose' } => {
    switch (rt.status) {
      case 'ready':
        return {
          label: `Ready (${rt.ownership === 'jarvis' ? 'Managed by Jarvis' : 'External Server'})`,
          tone: 'emerald',
        };
      case 'starting':
        return { label: 'Starting silently…', tone: 'sky' };
      case 'installed_stopped':
        return { label: 'Installed, server stopped', tone: 'amber' };
      case 'not_installed':
        return { label: 'Not installed', tone: 'amber' };
      case 'running_unavailable':
        return { label: 'Running but unavailable', tone: 'rose' };
      case 'startup_failed':
        return { label: 'Startup failed', tone: 'rose' };
      case 'stopped_unexpectedly':
        return { label: 'Stopped unexpectedly', tone: 'rose' };
      default:
        return { label: rt.status, tone: 'amber' };
    }
  };

  const testProvider = async (providerId: string) => {
    setTestingProvider(providerId);
    try {
      const resp = await apiFetch(`/api/ai/providers/${encodeURIComponent(providerId)}/test`, {
        method: 'POST',
      });
      const data = (await resp.json()) as { ok: boolean; latencyMs?: number; error?: string };
      setProviderTestResult((prev) => ({
        ...prev,
        [providerId]: {
          ok: Boolean(data.ok),
          message: data.ok
            ? `Connected successfully (${data.latencyMs ?? 0} ms)`
            : data.error || 'Connection failed',
        },
      }));
    } catch (err) {
      setProviderTestResult((prev) => ({
        ...prev,
        [providerId]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Test failed',
        },
      }));
    } finally {
      setTestingProvider(null);
    }
  };

  const [visionPrompt, setVisionPrompt] = useState(
    'Identifica os elementos principais, texto visível (OCR) e recomendações práticas.'
  );
  const [visionResult, setVisionResult] = useState<string | null>(null);
  const [visionError, setVisionError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const selectionMode: 'auto' | 'manual' =
    state.routingConfig.selectionMode === 'manual' ? 'manual' : 'auto';
  const hw = state.routingConfig.hardwareProfile;
  const hwReport = configSnapshot?.hardware;
  const vramMeasured = Boolean(hwReport?.gpu.vramMeasured);
  const localModels = state.models.filter((m) => m.provider === 'ollama');
  const installedLocalModels = localModels.filter((m) => m.installed);
  const cloudModels = state.models.filter((m) => m.provider === 'cloud');

  const selectedModelId =
    selectionMode === 'manual'
      ? state.routingConfig.manualModelId || ''
      : state.routingConfig.activeLocalModelId ||
        (state.routingConfig.cloudEnabled ? state.routingConfig.activeCloudModelId : '');
  const normalizedSelectedId = selectedModelId ? normalizeOllamaModelTag(selectedModelId) : '';
  const selectedModel =
    state.models.find(
      (m) =>
        m.id === selectedModelId ||
        (m.provider === 'ollama' &&
          normalizedSelectedId &&
          normalizeOllamaModelTag(m.id) === normalizedSelectedId)
    ) ?? null;

  const selectedEstimate = selectedModel
    ? estimateModelMemoryRequirement(
        selectedModel,
        {
          vramGb: hwReport?.gpu.vramGb ?? hw.vramGb,
          ramGb: hwReport?.memory.totalGb ?? hw.ramGb,
          vramMeasured,
          vramFreeGb: hwReport?.gpu.vramFreeGb ?? null,
          availableRamGb: hwReport?.memory.availableGb ?? null,
        },
        state.routingConfig.defaultContextWindow
      )
    : null;

  const updateConfig = async (patch: Record<string, unknown>) => {
    setSavingConfig(true);
    setConfigError(null);
    try {
      const resp = await apiFetch('/api/models/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await resp.json()) as { error?: string };
      if (!resp.ok) {
        setConfigError(data.error || `Failed to save config (HTTP ${resp.status}).`);
        return;
      }
      if (typeof patch.ollamaUrl === 'string' && desktopBridge?.ollamaSetEndpoint) {
        const synced = await desktopBridge.ollamaSetEndpoint(patch.ollamaUrl);
        if (synced.state) setDesktopOllamaState(synced.state);
      }
      await onRefresh();
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : 'Failed to update AI settings.');
    } finally {
      setSavingConfig(false);
    }
  };

  const refreshLocalCatalog = async () => {
    try {
      const resp = await apiFetch('/api/models/ollama/catalog');
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        ok?: boolean;
        catalog?: AssessedLocalCatalogItem[];
        jobs?: OllamaPullJob[];
      };
      if (Array.isArray(data.catalog)) setCatalogItems(data.catalog);
      if (Array.isArray(data.jobs)) setPullJobs(data.jobs);
    } catch {
      // Keep client-side fallback catalog view
    }
  };

  const assessedCatalog =
    catalogItems ??
    assessCatalogForHardware(
      CURATED_OLLAMA_CATALOG,
      state.models,
      {
        vramGb: hwReport?.gpu.vramGb ?? hw.vramGb,
        ramGb: hwReport?.memory.totalGb ?? hw.ramGb,
        vramMeasured,
        vramFreeGb: hwReport?.gpu.vramFreeGb ?? null,
        availableRamGb: hwReport?.memory.availableGb ?? null,
      },
      state.routingConfig.defaultContextWindow
    );

  useEffect(() => {
    void refreshLocalCatalog();
  }, [
    state.models,
    state.routingConfig.ollamaUrl,
    state.routingConfig.lastOllamaProbeAt,
    state.routingConfig.defaultContextWindow,
    state.routingConfig.hardwareProfile.ramGb,
    state.routingConfig.hardwareProfile.vramGb,
    hwReport?.memory.totalGb,
    hwReport?.gpu.vramGb,
  ]);

  useEffect(() => {
    const onPullEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<OllamaPullJob>).detail;
      if (!detail || !detail.modelId) return;
      const canonical = normalizeOllamaModelTag(detail.modelId);
      setPullJobs((prev) => {
        const rest = prev.filter((j) => normalizeOllamaModelTag(j.modelId) !== canonical);
        return [detail, ...rest].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      });
      if (detail.status === 'completed' || detail.status === 'cancelled' || detail.status === 'failed') {
        void refreshLocalCatalog();
        void onRefresh();
      }
    };
    window.addEventListener('jarvis:ollama-pull', onPullEvent);
    return () => window.removeEventListener('jarvis:ollama-pull', onPullEvent);
  }, []);

  const hasActivePullJobs = pullJobs.some(
    (j) => j.status === 'queued' || j.status === 'pulling' || j.status === 'verifying'
  );
  const hadActivePullsRef = useRef(false);

  useEffect(() => {
    if (!hasActivePullJobs) {
      if (hadActivePullsRef.current) {
        hadActivePullsRef.current = false;
        void refreshLocalCatalog();
        void onRefresh();
      }
      return;
    }
    hadActivePullsRef.current = true;
    const timer = window.setInterval(async () => {
      try {
        const resp = await apiFetch('/api/models/ollama/jobs');
        if (!resp.ok) return;
        const data = (await resp.json()) as { jobs?: OllamaPullJob[] };
        if (Array.isArray(data.jobs)) {
          setPullJobs(data.jobs);
        }
      } catch {
        // Ignore transient polling hiccup
      }
    }, 900);
    return () => window.clearInterval(timer);
  }, [hasActivePullJobs]);

  const formatBytesCompact = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
    return `${Math.round(bytes / 1024)} KB`;
  };

  const handleStartPull = async (
    rawModelId: string,
    opts?: { confirmIncompatible?: boolean }
  ) => {
    const check = validateOllamaModelTag(rawModelId);
    if (!check.ok) {
      setModelManagerNotice({ tone: 'error', text: check.error });
      return;
    }
    const normalizedTarget = normalizeOllamaModelTag(check.modelId);
    const catalogMatch = assessedCatalog.find(
      (item) => normalizeOllamaModelTag(item.id) === normalizedTarget
    );
    if (!opts?.confirmIncompatible && catalogMatch?.executionTier === 'exceeds_ram') {
      setConfirmIncompatiblePullId(normalizedTarget);
      setModelManagerNotice({
        tone: 'error',
        text: `${normalizedTarget} (${catalogMatch.estimatedRamGb > 0 ? `~${catalogMatch.estimatedRamGb} GB RAM` : 'large model'}) exceeds your system memory. Confirm explicitly if you still want to download it.`,
      });
      return;
    }

    setConfirmIncompatiblePullId(null);
    setModelManagerNotice(null);
    try {
      const resp = await apiFetch('/api/models/ollama/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: check.modelId }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        alreadyRunning?: boolean;
        job?: OllamaPullJob;
        jobs?: OllamaPullJob[];
        error?: string;
      };
      if (!resp.ok || data.ok === false) {
        setModelManagerNotice({
          tone: 'error',
          text: data.error || `Could not start download for ${check.modelId}.`,
        });
        return;
      }
      if (Array.isArray(data.jobs)) {
        setPullJobs(data.jobs);
      } else if (data.job) {
        const canonical = normalizeOllamaModelTag(data.job.modelId);
        setPullJobs((prev) => [
          data.job!,
          ...prev.filter((j) => normalizeOllamaModelTag(j.modelId) !== canonical),
        ]);
      }
      if (rawModelId === customPullTag) {
        setCustomPullTag('');
      }
      const effectiveUrl = state.routingConfig.ollamaUrl;
      const reportedModel = data.job?.modelId ?? normalizedTarget;
      setModelManagerNotice({
        tone: 'info',
        text: data.alreadyRunning
          ? `Download already in progress for ${reportedModel} via ${effectiveUrl}.`
          : `Download started for ${reportedModel} via ${effectiveUrl}.`,
      });
    } catch (err) {
      setModelManagerNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : `Failed to request pull for ${check.modelId}.`,
      });
    }
  };

  const handleCancelPull = async (modelId: string) => {
    try {
      const resp = await apiFetch('/api/models/ollama/pull/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId }),
      });
      const data = (await resp.json()) as { jobs?: OllamaPullJob[]; error?: string };
      if (!resp.ok) {
        setModelManagerNotice({
          tone: 'error',
          text: data.error || `Could not cancel pull for ${modelId}.`,
        });
        return;
      }
      if (Array.isArray(data.jobs)) setPullJobs(data.jobs);
    } catch (err) {
      setModelManagerNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to cancel model pull.',
      });
    }
  };

  const handleDeleteLocalModel = async (modelId: string) => {
    setDeletingModelId(modelId);
    setModelManagerNotice(null);
    try {
      const resp = await apiFetch('/api/models/ollama/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        catalog?: AssessedLocalCatalogItem[];
        jobs?: OllamaPullJob[];
        error?: string;
      };
      if (!resp.ok || data.ok === false) {
        setModelManagerNotice({
          tone: 'error',
          text: data.error || `Could not delete ${modelId} from Ollama.`,
        });
        return;
      }
      if (Array.isArray(data.catalog)) setCatalogItems(data.catalog);
      if (Array.isArray(data.jobs)) setPullJobs(data.jobs);
      setConfirmDeleteId(null);
      setModelManagerNotice({
        tone: 'info',
        text: `Removed local model "${modelId}" from Ollama.`,
      });
      await onRefresh();
    } catch (err) {
      setModelManagerNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : `Failed to delete ${modelId}.`,
      });
    } finally {
      setDeletingModelId(null);
    }
  };

  const probeOllama = async () => {
    setProbing(true);
    setConfigError(null);
    try {
      const resp = await apiFetch('/api/models/ollama/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: ollamaUrl }),
      });
      const data = (await resp.json()) as OllamaProbeResult;
      setProbeResult(data);
      await onRefresh();
      await refreshLocalCatalog();
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : 'Ollama probe failed.');
    } finally {
      setProbing(false);
    }
  };

  const handleSelectManualModel = async (model: ModelInfo) => {
    await updateConfig({
      selectionMode: 'manual',
      manualModelId: model.id,
      manualProvider: resolveModelProviderId(model),
      ...(model.provider === 'ollama'
        ? { activeLocalModelId: model.id }
        : { activeCloudModelId: model.id }),
    });
  };

  const handleUnload = async (modelId: string) => {
    setUnloadingId(modelId);
    setConfigError(null);
    try {
      const resp = await apiFetch('/api/models/ollama/unload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      if (!resp.ok || data.ok === false) {
        setConfigError(data.error || `Could not unload ${modelId} from Ollama.`);
      }
      await onRefresh();
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : 'Unload request failed.');
    } finally {
      setUnloadingId(null);
    }
  };

  const runDiagnostics = async (modelOverride?: { id: string; provider: 'ollama' | 'cloud' | 'openrouter' | 'nvidia' | 'gemini' }) => {
    setRunningDiagnostics(true);
    setConfigError(null);
    try {
      const resp = await apiFetch('/api/models/diagnostics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          modelOverride
            ? { modelId: modelOverride.id, provider: modelOverride.provider }
            : {}
        ),
      });
      const data = (await resp.json()) as { report?: ModelDiagnosticsReport; error?: string };
      if (!resp.ok || !data.report) {
        setConfigError(data.error || 'Diagnostics failed.');
        return;
      }
      setDiagnostics(data.report);
      await onRefresh();
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : 'Diagnostics request failed.');
    } finally {
      setRunningDiagnostics(false);
    }
  };

  const handleVisionUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      setAnalyzing(true);
      setVisionError(null);
      setVisionResult(null);
      try {
        const str = String(reader.result || '');
        const base64 = str.includes(',') ? str.split(',')[1] : str;
        const resp = await apiFetch('/api/vision/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: visionPrompt,
            imageBase64: base64,
            imageMimeType: file.type || 'image/png',
          }),
        });
        const data = (await resp.json()) as { text?: string; error?: string };
        if (!resp.ok || data.error) {
          setVisionError(data.error || 'Vision analysis failed.');
        } else {
          setVisionResult(data.text || '');
        }
      } finally {
        setAnalyzing(false);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const ollamaOnline = probeResult
    ? probeResult.reachable
    : state.routingConfig.lastOllamaStatus === 'running';

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-sky-200/10 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            AI Models &amp; Control
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            {hw.os} · {hw.gpu} ({hw.vramGb > 0 ? `${hw.vramGb} GB VRAM${vramMeasured ? ' measured' : ' unverified free'}` : 'CPU / System RAM'}) · {hw.ramGb} GB RAM · {hw.cpu}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void probeOllama()}
            disabled={probing}
            className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-900/55 px-3.5 py-2 text-xs font-medium text-slate-100 hover:border-sky-300/40 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${probing ? 'animate-spin' : ''}`} />
            Refresh Ollama
          </button>
          <button
            type="button"
            onClick={() => void runDiagnostics()}
            disabled={runningDiagnostics}
            className="flex items-center gap-1.5 rounded-xl bg-sky-400 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-300 disabled:opacity-50 whitespace-nowrap"
          >
            {runningDiagnostics ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Activity className="h-3.5 w-3.5" />
            )}
            Run Diagnostics
          </button>
        </div>
      </div>

      {configError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-400/35 bg-rose-950/30 px-4 py-2.5 text-xs text-rose-200"
        >
          {configError}
        </div>
      )}

      {/* Mode Selection + Selected Model Summary */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1.2fr_1fr]">
        <GlassSurface className="p-5 space-y-4">
          <SectionHeader title="Selection Mode" meta="Persisted" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              disabled={savingConfig}
              onClick={() => void updateConfig({ selectionMode: 'auto' })}
              className={`rounded-2xl border p-4 text-left transition-all ${
                selectionMode === 'auto'
                  ? 'border-sky-300/55 bg-sky-400/12 text-slate-100'
                  : 'border-sky-200/10 bg-slate-950/35 text-slate-300 hover:border-sky-300/30'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">Automatic (Recommended)</span>
                {selectionMode === 'auto' && <CheckCircle2 className="h-4 w-4 text-sky-300" />}
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                Picks the best actually installed local model fitting your hardware and task, respecting cloud privacy rules.
              </p>
            </button>

            <button
              type="button"
              disabled={savingConfig}
              onClick={() => {
                const fallbackManualModel = selectedModel ?? installedLocalModels[0] ?? cloudModels[0];
                const nextManualProvider =
                  state.routingConfig.manualProvider ||
                  (fallbackManualModel ? resolveModelProviderId(fallbackManualModel) : null);
                void updateConfig({
                  selectionMode: 'manual',
                  manualModelId:
                    state.routingConfig.manualModelId ||
                    fallbackManualModel?.id ||
                    null,
                  manualProvider: nextManualProvider,
                });
              }}
              className={`rounded-2xl border p-4 text-left transition-all ${
                selectionMode === 'manual'
                  ? 'border-sky-300/55 bg-sky-400/12 text-slate-100'
                  : 'border-sky-200/10 bg-slate-950/35 text-slate-300 hover:border-sky-300/30'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">Manual Selection</span>
                {selectionMode === 'manual' && <CheckCircle2 className="h-4 w-4 text-sky-300" />}
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                Strictly locks Jarvis to your chosen model. Never silently switches to another model if unavailable.
              </p>
            </button>
          </div>

          {/* Ollama Endpoint */}
          <div className="space-y-2 border-t border-sky-200/10 pt-4">
            <label className="text-xs font-medium text-slate-300" htmlFor="ollama-url-input">
              Local Ollama Endpoint
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="ollama-url-input"
                type="text"
                value={ollamaUrl}
                onChange={(e) => setOllamaUrl(e.target.value)}
                className="min-w-[200px] flex-1 rounded-xl border border-sky-200/15 bg-[#050c19] px-3 py-2 font-mono text-xs text-slate-100 focus:border-sky-400/50 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void updateConfig({ ollamaUrl })}
                disabled={savingConfig || ollamaUrl === state.routingConfig.ollamaUrl}
                className="rounded-xl border border-sky-200/15 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-300/40 disabled:opacity-45"
              >
                Save URL
              </button>
            </div>
            {ollamaUrl !== state.routingConfig.ollamaUrl && (
              <p className="text-[11px] text-amber-300/90">
                Unsaved URL in input — inference and model downloads still use{' '}
                <span className="font-mono">{state.routingConfig.ollamaUrl}</span> until you click Save URL.
              </p>
            )}
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                ollamaOnline
                  ? 'border-emerald-400/30 bg-emerald-950/25 text-emerald-200'
                  : 'border-amber-400/30 bg-amber-950/25 text-amber-200'
              }`}
            >
              {probeResult
                ? probeResult.reachable
                  ? `Connected to ${probeResult.endpoint} · ${probeResult.models.length} installed model(s), ${probeResult.runningModels?.length ?? 0} loaded in memory${probeResult.latencyMs !== undefined ? ` (${probeResult.latencyMs} ms)` : ''}.`
                  : probeResult.error || 'Ollama is unreachable.'
                : state.routingConfig.lastOllamaStatus === 'running'
                  ? `Ollama online (${installedLocalModels.length} installed model(s)).`
                  : state.routingConfig.lastOllamaStatus === 'offline'
                    ? state.routingConfig.lastOllamaError || 'Ollama offline. Start Ollama below or click Refresh Ollama.'
                    : 'Ollama not yet probed this session. Click Refresh Ollama to discover installed local models.'}
            </div>

            {desktopOllamaState && (() => {
              const info = formatDesktopOllamaStatus(desktopOllamaState);
              const toneClass =
                info.tone === 'emerald'
                  ? 'border-emerald-400/30 bg-emerald-950/20 text-emerald-200'
                  : info.tone === 'sky'
                    ? 'border-sky-400/30 bg-sky-950/25 text-sky-200'
                    : info.tone === 'rose'
                      ? 'border-rose-400/30 bg-rose-950/25 text-rose-200'
                      : 'border-amber-400/30 bg-amber-950/20 text-amber-200';
              return (
                <div className={`rounded-xl border px-3.5 py-2.5 text-xs space-y-1.5 ${toneClass}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">
                      Background Runtime: {info.label}
                      {desktopOllamaState.version ? ` · v${desktopOllamaState.version}` : ''}
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {desktopOllamaState.status !== 'ready' && desktopOllamaState.status !== 'starting' && (
                        <button
                          type="button"
                          onClick={() => void handleStartOrRetryOllama()}
                          disabled={managingOllama}
                          className="rounded-lg border border-current/30 bg-black/20 px-2.5 py-1 text-[11px] font-medium hover:bg-black/35 disabled:opacity-50"
                        >
                          {managingOllama ? 'Starting…' : desktopOllamaState.status === 'installed_stopped' ? 'Start Ollama' : 'Retry Ollama'}
                        </button>
                      )}
                      {desktopOllamaState.ownership === 'jarvis' && desktopOllamaState.status === 'ready' && (
                        <button
                          type="button"
                          onClick={() => void handleStopManagedOllama()}
                          disabled={managingOllama}
                          className="rounded-lg border border-current/30 bg-black/20 px-2.5 py-1 text-[11px] font-medium hover:bg-black/35 disabled:opacity-50"
                        >
                          Stop Managed Ollama
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-[11px] opacity-90">{desktopOllamaState.guidance}</p>
                  {desktopOllamaState.error && (
                    <p className="text-[11px] font-mono opacity-85">{desktopOllamaState.error}</p>
                  )}
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[10px] opacity-75 font-mono">
                    <span>Models dir: {desktopOllamaState.modelsDir || 'default'}</span>
                    {desktopOllamaState.binaryPath && <span>CLI: {desktopOllamaState.binaryPath}</span>}
                  </div>
                </div>
              );
            })()}

            {/* Ollama Reliability Settings */}
            <div className="space-y-2.5 pt-3 border-t border-sky-200/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-300">
                  Ollama Thinking &amp; Timeout Settings
                </span>
                <span className="text-[10px] text-slate-400">
                  Applies to local models &amp; large cold loads
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <label className="space-y-1 text-[11px] text-slate-400">
                  <span>Thinking Mode</span>
                  <select
                    aria-label="Ollama Thinking Mode"
                    value={(state.routingConfig.ollamaThinkMode ?? 'off') as OllamaThinkMode}
                    disabled={savingConfig}
                    onChange={(e) =>
                      void updateConfig({
                        ollamaThinkMode: e.target.value as OllamaThinkMode,
                      })
                    }
                    className="w-full rounded-xl border border-sky-200/15 bg-[#050c19] px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-400/50 focus:outline-none"
                  >
                    <option value="off">Off (Recommended)</option>
                    <option value="auto">Auto</option>
                    <option value="on">On</option>
                  </select>
                </label>
                <label className="space-y-1 text-[11px] text-slate-400">
                  <span>Initial Load (s)</span>
                  <input
                    type="number"
                    min={10}
                    max={600}
                    value={ollamaInitialTimeoutSec}
                    onChange={(e) => setOllamaInitialTimeoutSec(e.target.value)}
                    className="w-full rounded-xl border border-sky-200/15 bg-[#050c19] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-400/50 focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-slate-400">
                  <span>Stall Timeout (s)</span>
                  <input
                    type="number"
                    min={5}
                    max={300}
                    value={ollamaStallTimeoutSec}
                    onChange={(e) => setOllamaStallTimeoutSec(e.target.value)}
                    className="w-full rounded-xl border border-sky-200/15 bg-[#050c19] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-400/50 focus:outline-none"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-slate-400">
                  <span>Diagnostics (s)</span>
                  <input
                    type="number"
                    min={10}
                    max={600}
                    value={ollamaDiagnosticsTimeoutSec}
                    onChange={(e) => setOllamaDiagnosticsTimeoutSec(e.target.value)}
                    className="w-full rounded-xl border border-sky-200/15 bg-[#050c19] px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-400/50 focus:outline-none"
                  />
                </label>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={savingConfig}
                  onClick={() => {
                    const initialSec = Math.min(600, Math.max(10, Number(ollamaInitialTimeoutSec) || 180));
                    const stallSec = Math.min(300, Math.max(5, Number(ollamaStallTimeoutSec) || 60));
                    const diagSec = Math.min(600, Math.max(10, Number(ollamaDiagnosticsTimeoutSec) || 120));
                    setOllamaInitialTimeoutSec(String(initialSec));
                    setOllamaStallTimeoutSec(String(stallSec));
                    setOllamaDiagnosticsTimeoutSec(String(diagSec));
                    void updateConfig({
                      ollamaInitialTimeoutMs: Math.round(initialSec * 1000),
                      ollamaStallTimeoutMs: Math.round(stallSec * 1000),
                      ollamaDiagnosticsTimeoutMs: Math.round(diagSec * 1000),
                    });
                  }}
                  className="rounded-xl border border-sky-200/15 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-300/40 disabled:opacity-45"
                >
                  Save Timeout Settings
                </button>
              </div>
            </div>

            {/* NVIDIA NIM Endpoint */}
            <div className="space-y-1.5 pt-3 border-t border-sky-200/10">
              <label className="text-xs font-medium text-slate-300" htmlFor="nvidia-url-input">
                NVIDIA NIM Endpoint (Hosted or Local/LAN Container)
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id="nvidia-url-input"
                  type="text"
                  value={nvidiaBaseUrl}
                  onChange={(e) => setNvidiaBaseUrl(e.target.value)}
                  placeholder="https://integrate.api.nvidia.com/v1"
                  className="min-w-[200px] flex-1 rounded-xl border border-sky-200/15 bg-[#050c19] px-3 py-2 font-mono text-xs text-slate-100 focus:border-sky-400/50 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void updateConfig({ nvidiaBaseUrl })}
                  disabled={savingConfig || nvidiaBaseUrl === (state.routingConfig.nvidiaBaseUrl || 'https://integrate.api.nvidia.com/v1')}
                  className="rounded-xl border border-sky-200/15 bg-slate-900/60 px-3 py-2 text-xs font-medium text-slate-200 hover:border-sky-300/40 disabled:opacity-45"
                >
                  Save NIM URL
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                Default: <span className="font-mono text-slate-300">https://integrate.api.nvidia.com/v1</span>. For local or LAN NIM containers, set <span className="font-mono text-slate-300">http://localhost:8000/v1</span>.
              </p>
            </div>

            {/* Provider Connectivity & Diagnostics Hub */}
            <div className="space-y-2 pt-3 border-t border-sky-200/10">
              <div className="text-xs font-medium text-slate-300">Provider Connection Tests</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(
                  [
                    { id: 'ollama', name: 'Ollama' },
                    { id: 'openrouter', name: 'OpenRouter' },
                    { id: 'nvidia', name: 'NVIDIA NIM' },
                    { id: 'gemini', name: 'Gemini' },
                  ] as const
                ).map((prov) => {
                  const result = providerTestResult[prov.id];
                  return (
                    <div
                      key={prov.id}
                      className="flex flex-col justify-between rounded-xl border border-sky-200/10 bg-slate-950/40 p-2.5 text-xs"
                    >
                      <div className="font-semibold text-slate-200">{prov.name}</div>
                      {result && (
                        <div
                          className={`mt-1 text-[10px] leading-tight ${
                            result.ok ? 'text-emerald-300' : 'text-rose-300'
                          }`}
                        >
                          {result.message}
                        </div>
                      )}
                      <button
                        type="button"
                        disabled={testingProvider === prov.id}
                        onClick={() => void testProvider(prov.id)}
                        className="mt-2 rounded-lg border border-sky-200/20 bg-slate-900/60 px-2 py-1 text-[11px] font-medium text-slate-300 hover:border-sky-300/50 hover:text-white disabled:opacity-50"
                      >
                        {testingProvider === prov.id ? 'Testing…' : 'Test API'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </GlassSurface>

        {/* Model Information Panel */}
        <GlassSurface className="p-5 space-y-3">
          <SectionHeader
            title="Active Model Info"
            meta={selectionMode === 'manual' ? 'Manual lock' : 'Auto target'}
          />
          {selectedModel && selectedEstimate ? (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-base font-semibold text-slate-100 truncate">
                    {selectedModel.name}
                  </div>
                  <div className="font-mono text-[11px] text-slate-400 truncate">
                    {selectedModel.id}
                  </div>
                </div>
                <span
                  className={`shrink-0 font-mono text-[11px] font-semibold ${
                    compatibilityBadge(selectedEstimate.compatibility).className
                  }`}
                >
                  {compatibilityBadge(selectedEstimate.compatibility).label}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-xl border border-sky-200/10 bg-slate-950/35 p-2.5">
                  <div className="text-[10px] text-slate-400">Provider / Mode</div>
                  <div className="mt-0.5 font-medium text-slate-100 capitalize">
                    {selectedModel.provider === 'ollama' ? 'Local (Ollama)' : 'Cloud API'}
                  </div>
                </div>
                <div className="rounded-xl border border-sky-200/10 bg-slate-950/35 p-2.5">
                  <div className="text-[10px] text-slate-400">Memory Estimate</div>
                  <div className="mt-0.5 font-mono text-slate-100 tabular-nums">
                    {selectedModel.provider === 'cloud'
                      ? 'Remote'
                      : selectedEstimate.executionTier === 'unknown' && selectedEstimate.estimatedRamGb <= 0
                        ? 'Unknown size'
                        : `~${selectedEstimate.estimatedRamGb} GB RAM`}
                    {selectedModel.provider === 'ollama' &&
                      !selectedEstimate.vramVerified &&
                      selectedEstimate.estimatedRamGb > 0 && (
                        <span className="ml-1 text-[10px] text-amber-300">(est.)</span>
                      )}
                  </div>
                </div>
                <div className="rounded-xl border border-sky-200/10 bg-slate-950/35 p-2.5">
                  <div className="text-[10px] text-slate-400">Context Window</div>
                  <div className="mt-0.5 font-mono text-slate-100 tabular-nums">
                    {(state.routingConfig.defaultContextWindow ?? selectedModel.contextLength).toLocaleString()} tok
                    <span className="text-[10px] text-slate-400"> / {Math.round(selectedModel.contextLength / 1024)}k max</span>
                  </div>
                </div>
                <div className="rounded-xl border border-sky-200/10 bg-slate-950/35 p-2.5">
                  <div className="text-[10px] text-slate-400">Status / Latency</div>
                  <div className="mt-0.5 font-mono text-slate-100 tabular-nums">
                    {selectedModel.installed ? (selectedModel.runtimeLoaded ? 'Loaded' : 'Installed') : 'Missing'}
                    {typeof selectedModel.lastLatencyMs === 'number'
                      ? ` · ${selectedModel.lastLatencyMs} ms`
                      : ''}
                  </div>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-slate-300">
                {selectedEstimate.reason}
              </p>

              {selectedModel.provider === 'ollama' && executionTierBadge(selectedEstimate.executionTier) && (
                <div
                  className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] ${
                    selectedEstimate.executionTier === 'exceeds_ram' ||
                    selectedEstimate.executionTier === 'unavailable'
                      ? 'border-rose-400/30 bg-rose-950/25 text-rose-200'
                      : selectedEstimate.executionTier === 'offload'
                        ? 'border-amber-400/30 bg-amber-950/25 text-amber-200'
                        : selectedEstimate.executionTier === 'unknown'
                          ? 'border-slate-400/25 bg-slate-900/50 text-slate-300'
                          : 'border-emerald-400/25 bg-emerald-950/20 text-emerald-200'
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    <strong>{executionTierBadge(selectedEstimate.executionTier)?.label}</strong>
                    {selectedEstimate.warning ? ` — ${selectedEstimate.warning}` : ''}
                  </span>
                </div>
              )}

              {selectedModel.lastError && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-950/25 px-3 py-2 text-[11px] text-rose-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{selectedModel.lastError}</span>
                </div>
              )}

              {selectedModel.provider === 'ollama' && selectedModel.runtimeLoaded && (
                <button
                  type="button"
                  onClick={() => void handleUnload(selectedModel.id)}
                  disabled={unloadingId !== null}
                  className="rounded-xl border border-sky-200/15 bg-slate-900/60 px-3 py-1.5 text-xs text-slate-200 hover:border-sky-300/40"
                >
                  {unloadingId === selectedModel.id ? 'Unloading…' : 'Unload from Ollama memory'}
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-amber-400/25 bg-amber-950/20 p-4 text-xs text-amber-200">
              No active model is currently installed or selected. Start Ollama and click Refresh Ollama, or enable the optional Cloud adapter below.
            </div>
          )}
        </GlassSurface>
      </div>

      {/* Diagnostics Result */}
      {diagnostics && (
        <GlassSurface className="p-5 space-y-3">
          <SectionHeader
            title={`Diagnostics · ${diagnostics.modelName}`}
            meta={diagnostics.ok ? `OK (${diagnostics.totalLatencyMs} ms)` : `Failed (${diagnostics.errorCode ?? 'error'})`}
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {diagnostics.steps.map((step) => (
              <div
                key={step.id}
                className={`rounded-xl border p-3 text-xs ${
                  step.status === 'pass'
                    ? 'border-emerald-400/30 bg-emerald-950/20'
                    : step.status === 'fail'
                      ? 'border-rose-400/35 bg-rose-950/25'
                      : 'border-sky-200/10 bg-slate-950/35'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold text-slate-100">
                  {step.status === 'pass' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
                  ) : step.status === 'fail' ? (
                    <XCircle className="h-3.5 w-3.5 text-rose-300 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  )}
                  <span className="truncate">{step.label}</span>
                </div>
                <p className="mt-1 text-[11px] text-slate-300 leading-snug">{step.detail}</p>
              </div>
            ))}
          </div>
          {!diagnostics.ok && diagnostics.apiConnected && !diagnostics.modelResponded && (
            <p className="text-[11px] text-amber-200">
              Note: API connectivity succeeded, but the target model did not complete inference.
            </p>
          )}
        </GlassSurface>
      )}

      {/* Separated Local (Ollama) Manager & Cloud Model Lists */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.25fr_1fr]">
        {/* Local Model Manager (Ollama) */}
        <GlassSurface className="p-5 space-y-4">
          {(() => {
            const activeJobsByModel = new Map(
              pullJobs.map((j) => [normalizeOllamaModelTag(j.modelId), j])
            );
            const visibleJobs = pullJobs.slice(0, 4);
            const searchTerm = catalogSearch.trim().toLowerCase();
            const filteredItems = assessedCatalog.filter((item) => {
              if (catalogFilter === 'installed' && !item.installed) return false;
              if (
                catalogFilter === 'fits' &&
                item.executionTier !== 'vram' &&
                item.executionTier !== 'offload'
              ) {
                return false;
              }
              if (
                (catalogFilter === 'vision' ||
                  catalogFilter === 'coding' ||
                  catalogFilter === 'reasoning') &&
                item.category !== catalogFilter
              ) {
                return false;
              }
              if (!searchTerm) return true;
              return (
                item.id.toLowerCase().includes(searchTerm) ||
                item.name.toLowerCase().includes(searchTerm) ||
                item.family.toLowerCase().includes(searchTerm) ||
                item.summary.toLowerCase().includes(searchTerm)
              );
            });

            return (
              <>
                <SectionHeader
                  title="Local Model Manager (Ollama)"
                  action={
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {installedLocalModels.length} installed · {assessedCatalog.length} cataloged
                      </span>
                      <Cpu className="h-4 w-4 text-sky-300" />
                    </div>
                  }
                />

                {/* Custom Pull Bar */}
                <div className="flex flex-wrap gap-2">
                  <div className="relative min-w-[200px] flex-1">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                      placeholder="Filter catalog (e.g. qwen, vision, 7b, coder)…"
                      aria-label="Filter local models"
                      className="w-full rounded-xl border border-sky-200/15 bg-[#050c19] py-2 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/50 focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-1 min-w-[220px] gap-2">
                    <input
                      type="text"
                      value={customPullTag}
                      onChange={(e) => setCustomPullTag(e.target.value)}
                      placeholder="Custom tag (e.g. qwen2.5:3b)"
                      aria-label="Custom Ollama model tag to pull"
                      className="min-w-[140px] flex-1 rounded-xl border border-sky-200/15 bg-[#050c19] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/50 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleStartPull(customPullTag)}
                      disabled={!customPullTag.trim()}
                      className="flex items-center gap-1.5 rounded-xl bg-sky-400 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-300 disabled:opacity-45 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Pull Model
                    </button>
                  </div>
                </div>

                {/* Filter Buttons */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'all', label: `All (${assessedCatalog.length})` },
                      { id: 'installed', label: `Installed (${installedLocalModels.length})` },
                      {
                        id: 'fits',
                        label: `Fits Hardware (${assessedCatalog.filter((i) => i.executionTier === 'vram' || i.executionTier === 'offload').length})`,
                      },
                      { id: 'vision', label: 'Vision' },
                      { id: 'coding', label: 'Coding' },
                      { id: 'reasoning', label: 'Reasoning' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCatalogFilter(tab.id)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                        catalogFilter === tab.id
                          ? 'bg-sky-400/20 text-sky-200 border border-sky-300/45'
                          : 'border border-sky-200/10 bg-slate-950/35 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {!ollamaOnline && (
                  <div className="rounded-xl border border-amber-400/25 bg-amber-950/20 px-3.5 py-2 text-[11px] text-amber-200">
                    Ollama is currently offline or untested. Click <strong>Refresh Ollama</strong> or <strong>Start Ollama</strong> above before downloading or deleting models.
                  </div>
                )}

                {modelManagerNotice && (
                  <div
                    role="status"
                    className={`rounded-xl border px-3.5 py-2 text-xs ${
                      modelManagerNotice.tone === 'error'
                        ? 'border-rose-400/35 bg-rose-950/25 text-rose-200'
                        : 'border-sky-300/30 bg-sky-950/25 text-sky-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>{modelManagerNotice.text}</span>
                      {confirmIncompatiblePullId && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              void handleStartPull(confirmIncompatiblePullId, {
                                confirmIncompatible: true,
                              })
                            }
                            className="rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 whitespace-nowrap"
                          >
                            Confirm Download
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmIncompatiblePullId(null);
                              setModelManagerNotice(null);
                            }}
                            className="rounded-lg border border-sky-200/20 px-2 py-1 text-[11px] text-slate-300 hover:text-white whitespace-nowrap"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Active & Recent Pull Jobs */}
                {visibleJobs.length > 0 && (
                  <div className="space-y-2 border-y border-sky-200/10 py-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Download Queue
                    </div>
                    {visibleJobs.map((job) => {
                      const active =
                        job.status === 'queued' ||
                        job.status === 'pulling' ||
                        job.status === 'verifying';
                      return (
                        <div
                          key={job.id}
                          className="rounded-xl border border-sky-200/12 bg-slate-950/45 p-3 space-y-1.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 font-mono font-medium text-slate-100 truncate">
                              {job.modelId}
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span
                                className={`font-mono text-[11px] tabular-nums ${
                                  job.status === 'completed'
                                    ? 'text-emerald-300'
                                    : job.status === 'failed'
                                      ? 'text-rose-300'
                                      : job.status === 'cancelled'
                                        ? 'text-slate-400'
                                        : 'text-sky-300'
                                }`}
                              >
                                {job.status === 'completed'
                                  ? '100% · Ready'
                                  : job.status === 'failed'
                                    ? 'Failed'
                                    : job.status === 'cancelled'
                                      ? 'Cancelled'
                                      : `${job.progressPct}%`}
                              </span>
                              {active && (
                                <button
                                  type="button"
                                  onClick={() => void handleCancelPull(job.modelId)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-950/30 px-2 py-0.5 text-[11px] text-rose-200 hover:bg-rose-900/40 whitespace-nowrap"
                                >
                                  <X className="h-3 w-3" />
                                  Cancel
                                </button>
                              )}
                            </div>
                          </div>
                          {active && (
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                              <div
                                className="h-full bg-sky-400 transition-all duration-300"
                                style={{ width: `${Math.max(4, job.progressPct)}%` }}
                              />
                            </div>
                          )}
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span className="truncate">{job.error || job.stage}</span>
                            {job.totalBytes > 0 && (
                              <span className="font-mono tabular-nums shrink-0">
                                {formatBytesCompact(job.completedBytes)} / {formatBytesCompact(job.totalBytes)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Unified Hardware-Assessed Model List */}
                {filteredItems.length === 0 ? (
                  <div className="rounded-xl border border-sky-200/10 bg-slate-950/35 p-4 text-xs text-slate-400">
                    No local catalog models match the current filter. Clear the filter or pull any custom Ollama tag above.
                  </div>
                ) : (
                  <div className="max-h-[640px] overflow-y-auto divide-y divide-sky-200/10 rounded-xl border border-sky-200/10 bg-slate-950/30">
                    {filteredItems.map((item) => {
                      const canonicalItemId = normalizeOllamaModelTag(item.id);
                      const isSelected =
                        selectionMode === 'manual' &&
                        Boolean(state.routingConfig.manualModelId) &&
                        normalizeOllamaModelTag(state.routingConfig.manualModelId || '') ===
                          canonicalItemId;
                      const tierBadge = executionTierBadge(item.executionTier);
                      const job = activeJobsByModel.get(canonicalItemId);
                      const isPulling =
                        job?.status === 'queued' ||
                        job?.status === 'pulling' ||
                        job?.status === 'verifying';
                      const liveModel = state.models.find(
                        (m) =>
                          m.provider === 'ollama' &&
                          normalizeOllamaModelTag(m.id) === canonicalItemId
                      );
                      const isConfirmingDelete = confirmDeleteId === canonicalItemId;
                      const isConfirmingIncompatiblePull =
                        confirmIncompatiblePullId === canonicalItemId;

                      return (
                        <div
                          key={item.id}
                          className={`p-3.5 transition-colors ${
                            isSelected ? 'bg-sky-400/10' : 'hover:bg-slate-900/35'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="text-sm font-medium text-slate-100">
                                  {item.name}
                                </span>
                                {item.installed ? (
                                  <span className="font-mono text-[10px] font-semibold text-emerald-300">
                                    {item.runtimeLoaded
                                      ? `Loaded${item.runtimeVramGb ? ` (${item.runtimeVramGb} GB VRAM)` : ''}`
                                      : 'Installed'}
                                  </span>
                                ) : (
                                  <span className="font-mono text-[10px] text-slate-400">
                                    Available to download
                                  </span>
                                )}
                                {tierBadge && (
                                  <span className={`font-mono text-[10px] ${tierBadge.className}`}>
                                    · {tierBadge.label}
                                  </span>
                                )}
                              </div>

                              <div className="font-mono text-[11px] text-slate-400 tabular-nums break-words">
                                {item.id}
                                {item.parameterSize ? ` · ${item.parameterSize}` : ''}
                                {` · ${item.quantization}`}
                                {item.sizeGb > 0 ? ` · ${item.sizeGb} GB disk` : ''}
                                {item.estimatedRamGb > 0
                                  ? ` · ~${item.estimatedRamGb} GB RAM`
                                  : item.executionTier === 'unknown'
                                    ? ' · Unknown RAM'
                                    : ''}
                                {item.supportsVision ? ' · vision' : ''}
                                {item.supportsTools ? ' · tools' : ''}
                              </div>

                              <p className="text-[11px] text-slate-300/90 leading-snug">
                                {item.summary}
                              </p>

                              {item.compatibilityWarning && (
                                <p className="text-[11px] text-amber-300/90 leading-snug">
                                  {item.compatibilityWarning}
                                </p>
                              )}
                            </div>

                            <div className="flex shrink-0 flex-col items-end gap-1.5">
                              {item.installed ? (
                                <>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (liveModel) void handleSelectManualModel(liveModel);
                                      }}
                                      disabled={savingConfig || !liveModel}
                                      className={`rounded-lg px-3 py-1 text-xs font-medium whitespace-nowrap ${
                                        isSelected
                                          ? 'bg-sky-400 text-slate-950 font-semibold'
                                          : 'border border-sky-200/20 bg-slate-900/70 text-slate-200 hover:border-sky-300/50'
                                      }`}
                                    >
                                      {isSelected ? 'Selected' : 'Use'}
                                    </button>
                                    {!isConfirmingDelete ? (
                                      <button
                                        type="button"
                                        aria-label={`Delete ${item.id}`}
                                        onClick={() => setConfirmDeleteId(canonicalItemId)}
                                        disabled={deletingModelId === canonicalItemId}
                                        className="rounded-lg border border-rose-400/25 bg-rose-950/25 p-1.5 text-rose-300 hover:bg-rose-900/40 disabled:opacity-45"
                                        title="Delete model from Ollama"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    ) : (
                                      <div className="flex items-center gap-1">
                                        <button
                                          type="button"
                                          onClick={() => void handleDeleteLocalModel(item.id)}
                                          disabled={deletingModelId === canonicalItemId}
                                          className="rounded-lg bg-rose-500 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-400 whitespace-nowrap disabled:opacity-50"
                                        >
                                          {deletingModelId === canonicalItemId ? 'Deleting…' : 'Confirm'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteId(null)}
                                          className="rounded-lg border border-sky-200/20 px-2 py-1 text-[11px] text-slate-300 hover:text-white whitespace-nowrap"
                                        >
                                          Keep
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => void runDiagnostics({ id: item.id, provider: 'ollama' })}
                                    disabled={runningDiagnostics}
                                    className="text-[10px] text-slate-400 hover:text-sky-200 underline"
                                  >
                                    Test inference
                                  </button>
                                </>
                              ) : isPulling && job ? (
                                <button
                                  type="button"
                                  onClick={() => void handleCancelPull(item.id)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-rose-400/35 bg-rose-950/30 px-2.5 py-1 text-xs font-medium text-rose-200 hover:bg-rose-900/40 whitespace-nowrap tabular-nums"
                                >
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  {job.progressPct}% · Cancel
                                </button>
                              ) : isConfirmingIncompatiblePull ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleStartPull(item.id, { confirmIncompatible: true })
                                    }
                                    className="rounded-lg bg-amber-500 px-2 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 whitespace-nowrap"
                                  >
                                    Confirm Pull
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmIncompatiblePullId(null);
                                      setModelManagerNotice(null);
                                    }}
                                    className="rounded-lg border border-sky-200/20 px-2 py-1 text-[11px] text-slate-300 hover:text-white whitespace-nowrap"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void handleStartPull(item.id)}
                                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                                    item.executionTier === 'exceeds_ram'
                                      ? 'border border-amber-400/35 bg-amber-950/30 text-amber-200 hover:bg-amber-900/40'
                                      : 'border border-sky-300/35 bg-sky-400/15 text-sky-200 hover:bg-sky-400/25'
                                  }`}
                                >
                                  <Download className="h-3 w-3" />
                                  {item.executionTier === 'exceeds_ram'
                                    ? 'Download (Exceeds RAM)'
                                    : 'Download'}
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            );
          })()}
        </GlassSurface>

        {/* Cloud Providers + Policies */}
        <div className="space-y-5">
          <GlassSurface className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <SectionHeader title="Cloud Models (Optional)" meta={state.routingConfig.cloudEnabled ? 'Enabled' : 'Disabled'} />
              <Cloud className="h-4 w-4 text-sky-300" />
            </div>

            {cloudModels.map((m) => {
              const isSelected = selectionMode === 'manual' && state.routingConfig.manualModelId === m.id;
              return (
                <div
                  key={m.id}
                  className={`rounded-xl border p-3 transition-colors ${
                    isSelected
                      ? 'border-sky-300/55 bg-sky-400/12'
                      : 'border-sky-200/10 bg-slate-950/35 hover:border-sky-300/30'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-100">{m.name}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                        {m.id} · {Math.round(m.contextLength / 1024)}k ctx
                      </div>
                      {!state.routingConfig.cloudEnabled && (
                        <div className="mt-1 text-[11px] text-amber-300">
                          Enable Cloud Fallback below to use this model.
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleSelectManualModel(m)}
                        disabled={savingConfig || !state.routingConfig.cloudEnabled}
                        className={`rounded-lg px-3 py-1 text-xs font-medium whitespace-nowrap disabled:opacity-45 ${
                          isSelected
                            ? 'bg-sky-400 text-slate-950 font-semibold'
                            : 'border border-sky-200/20 bg-slate-900/70 text-slate-200 hover:border-sky-300/50'
                        }`}
                      >
                        {isSelected ? 'Selected' : 'Use'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void runDiagnostics({ id: m.id, provider: resolveModelProviderId(m) })}
                        disabled={runningDiagnostics || !state.routingConfig.cloudEnabled}
                        className="text-[10px] text-slate-400 hover:text-sky-200 underline disabled:opacity-45"
                      >
                        Test
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </GlassSurface>

          <GlassSurface className="p-5 space-y-2.5">
            <div className="flex items-center justify-between">
              <SectionHeader title="Routing &amp; Privacy Policies" meta="Safe defaults" />
              <HardDrive className="h-4 w-4 text-sky-300" />
            </div>
            {[
              {
                key: 'preferLocal',
                label: 'Prefer local Ollama models whenever available',
                checked: state.routingConfig.preferLocal,
              },
              {
                key: 'hardwareAwareRouting',
                label: 'Filter Auto mode to models fitting detected RAM/VRAM',
                checked: state.routingConfig.hardwareAwareRouting,
              },
              {
                key: 'cloudEnabled',
                label: 'Allow optional cloud provider (requires consent for sensitive data)',
                checked: state.routingConfig.cloudEnabled,
              },
              {
                key: 'requireSensitiveConsent',
                label: 'Pause and confirm before sending sensitive data to cloud',
                checked: state.routingConfig.requireSensitiveConsent,
              },
              {
                key: 'explainSelection',
                label: 'Explain model selection on each response',
                checked: state.routingConfig.explainSelection,
              },
            ].map((policy) => (
              <label
                key={policy.key}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-sky-200/10 bg-slate-950/35 px-3.5 py-2 text-xs text-slate-200"
              >
                <span>{policy.label}</span>
                <input
                  type="checkbox"
                  checked={policy.checked}
                  disabled={savingConfig}
                  onChange={(e) => void updateConfig({ [policy.key]: e.target.checked })}
                  className="h-4 w-4 accent-sky-400"
                />
              </label>
            ))}
          </GlassSurface>
        </div>
      </div>

      {/* Vision & OCR Analyzer */}
      <GlassSurface className="p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Vision &amp; Screenshot Analyzer
            </h2>
            <p className="text-xs text-slate-400">
              Upload a screenshot or image for OCR and visual analysis (requires cloud consent)
            </p>
          </div>
          <Eye className="h-4 w-4 text-sky-300" />
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={visionPrompt}
            onChange={(e) => setVisionPrompt(e.target.value)}
            aria-label="Vision prompt"
            className="min-w-[240px] flex-1 rounded-xl border border-sky-200/15 bg-[#050c19] px-3 py-2 text-sm text-slate-100"
          />
          <input ref={fileRef} type="file" accept="image/*" onChange={handleVisionUpload} className="hidden" />
          <button
            type="button"
            disabled={analyzing}
            onClick={() => fileRef.current?.click()}
            className="flex items-center gap-1.5 rounded-xl bg-sky-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-300 disabled:bg-slate-800"
          >
            <UploadCloud className="h-4 w-4" />
            {analyzing ? 'Analyzing…' : 'Upload & Analyze'}
          </button>
        </div>
        {visionError && (
          <p className="rounded-xl border border-rose-400/35 bg-rose-950/25 p-3 text-xs text-rose-200">
            {visionError}
          </p>
        )}
        {visionResult && (
          <div className="rounded-xl border border-sky-200/10 bg-[#050c19] p-4 text-sm leading-relaxed text-slate-200 whitespace-pre-wrap">
            {visionResult}
          </div>
        )}
      </GlassSurface>
    </div>
  );
}
