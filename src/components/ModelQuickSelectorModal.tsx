import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cloud,
  Cpu,
  Database,
  ExternalLink,
  HardDrive,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Sliders,
  Sparkles,
  Zap,
  X,
} from 'lucide-react';
import { resolveModelProviderId } from '../shared/core';
import type { AiProviderId, AiRoutingConfig, ModelInfo, OpenJarvisState } from '../shared/types';

interface ModelQuickSelectorModalProps {
  open: boolean;
  onClose: () => void;
  state: OpenJarvisState;
  sending: boolean;
  onUpdateRoutingConfig?: (updates: Partial<AiRoutingConfig>) => Promise<{ ok: boolean; error?: string }>;
  onRefreshModels?: (providerId?: string) => Promise<{ ok: boolean; error?: string }>;
  onToggleModelLoad?: (modelId: string) => Promise<{ ok: boolean; error?: string }>;
}

const PROVIDER_INFO: Record<AiProviderId, { label: string; icon: React.ComponentType<{ className?: string }>; color: string; badgeClass: string }> = {
  ollama: {
    label: 'Ollama (Local)',
    icon: HardDrive,
    color: '#34d399',
    badgeClass: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300',
  },
  openrouter: {
    label: 'OpenRouter (Cloud)',
    icon: Cloud,
    color: '#60a5fa',
    badgeClass: 'border-sky-400/30 bg-sky-500/10 text-sky-300',
  },
  nvidia: {
    label: 'NVIDIA NIM (Cloud/LAN)',
    icon: Cpu,
    color: '#76b900',
    badgeClass: 'border-lime-400/30 bg-lime-500/10 text-lime-300',
  },
  gemini: {
    label: 'Google Gemini (Cloud)',
    icon: Sparkles,
    color: '#c084fc',
    badgeClass: 'border-purple-400/30 bg-purple-500/10 text-purple-300',
  },
};

export function ModelQuickSelectorModal({
  open,
  onClose,
  state,
  sending,
  onUpdateRoutingConfig,
  onRefreshModels,
  onToggleModelLoad,
}: ModelQuickSelectorModalProps) {
  const [filterProvider, setFilterProvider] = useState<'all' | AiProviderId>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [loadingModelId, setLoadingModelId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(null);

  const routingConfig = state.routingConfig;
  const isManual = routingConfig.selectionMode === 'manual';
  const activeModelId = isManual && routingConfig.manualModelId
    ? routingConfig.manualModelId
    : routingConfig.activeLocalModelId;

  // Filter models
  const filteredModels = useMemo(() => {
    return state.models.filter((m) => {
      const providerId: AiProviderId = m.providerId || (m.provider === 'ollama' ? 'ollama' : 'openrouter');
      if (filterProvider !== 'all' && providerId !== filterProvider) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesName = m.name.toLowerCase().includes(q);
        const matchesId = m.id.toLowerCase().includes(q);
        const matchesFamily = m.family?.toLowerCase().includes(q) ?? false;
        const matchesParam = m.parameterSize?.toLowerCase().includes(q) ?? false;
        if (!matchesName && !matchesId && !matchesFamily && !matchesParam) {
          return false;
        }
      }
      return true;
    });
  }, [state.models, filterProvider, searchQuery]);

  // Provider model counts
  const providerCounts = useMemo(() => {
    const counts: Record<string, number> = { all: state.models.length, ollama: 0, openrouter: 0, nvidia: 0, gemini: 0 };
    for (const m of state.models) {
      const p = m.providerId || (m.provider === 'ollama' ? 'ollama' : 'openrouter');
      if (counts[p] !== undefined) {
        counts[p] += 1;
      }
    }
    return counts;
  }, [state.models]);

  if (!open) return null;

  const handleSelectMode = async (mode: 'auto' | 'manual') => {
    if (!onUpdateRoutingConfig) return;
    try {
      const res = await onUpdateRoutingConfig({
        selectionMode: mode,
        manualModelId: mode === 'manual' ? (routingConfig.manualModelId || activeModelId) : undefined,
      });
      if (res.ok) {
        setNotice({
          text: mode === 'manual'
            ? 'Manual mode locked: Jarvis will strictly use the selected model without auto-switching.'
            : 'Auto mode enabled: Jarvis will dynamically route tasks to the best local/cloud model.',
          tone: 'ok',
        });
      } else {
        setNotice({ text: res.error || 'Failed to update selection mode.', tone: 'rose' });
      }
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : 'Update failed.', tone: 'rose' });
    }
  };

  const handleSelectModel = async (model: ModelInfo) => {
    if (!onUpdateRoutingConfig) return;
    const providerId: AiProviderId = resolveModelProviderId(model);
    try {
      const updates: Partial<AiRoutingConfig> = {
        selectionMode: 'manual',
        manualModelId: model.id,
        manualProvider: providerId,
      };
      if (providerId === 'ollama') {
        updates.activeLocalModelId = model.id;
      } else {
        updates.cloudEnabled = true;
        updates.activeCloudModelId = model.id;
      }

      const res = await onUpdateRoutingConfig(updates);
      if (res.ok) {
        setNotice({
          text: sending
            ? `Locked to ${model.name}. Request in progress: changes will apply to your next message.`
            : `Active model locked to ${model.name} (${PROVIDER_INFO[providerId]?.label || providerId}).`,
          tone: sending ? 'amber' : 'ok',
        });
      } else {
        setNotice({ text: res.error || 'Failed to select model.', tone: 'rose' });
      }
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : 'Model lock failed.', tone: 'rose' });
    }
  };

  const handleRefresh = async () => {
    if (!onRefreshModels) return;
    setRefreshing(true);
    setNotice(null);
    try {
      const targetProvider = filterProvider === 'all' ? undefined : filterProvider;
      const res = await onRefreshModels(targetProvider);
      if (res.ok) {
        setNotice({ text: 'Models catalog successfully refreshed.', tone: 'ok' });
      } else {
        setNotice({ text: res.error || 'Refresh failed.', tone: 'rose' });
      }
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : 'Refresh failed.', tone: 'rose' });
    } finally {
      setRefreshing(false);
    }
  };

  const handleToggleLoad = async (modelId: string) => {
    if (!onToggleModelLoad) return;
    setLoadingModelId(modelId);
    try {
      const res = await onToggleModelLoad(modelId);
      if (res.ok) {
        setNotice({ text: `Model state updated.`, tone: 'ok' });
      } else {
        setNotice({ text: res.error || 'Toggle failed.', tone: 'rose' });
      }
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : 'Toggle failed.', tone: 'rose' });
    } finally {
      setLoadingModelId(null);
    }
  };

  return (
    <div
      className="jarvis-modal-veil fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Quick AI Model and Provider Selector"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="animate-modal-enter glass-modal flex h-[85vh] max-h-[760px] w-full max-w-3xl flex-col overflow-hidden border border-sky-400/20 bg-[#070e1b]/95 shadow-2xl backdrop-blur-xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-sky-200/10 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-sky-400/30 bg-sky-500/10 text-sky-300">
              <Sliders className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                AI Model &amp; Provider Selector
              </h2>
              <p className="text-xs text-slate-400">
                Select inference engine across Local Ollama, OpenRouter, NVIDIA NIM, and Gemini.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="flex items-center gap-1.5 rounded-xl border border-sky-200/15 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-300/40 hover:text-white disabled:opacity-50"
              title="Refresh models catalog from providers"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close model selector"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-sky-200/15 bg-slate-900/60 text-slate-300 transition-colors hover:border-sky-300/40 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* In-Flight Warning Notice if sending */}
        {sending && (
          <div className="flex items-center gap-2.5 border-b border-amber-500/30 bg-amber-950/30 px-5 py-2.5 text-xs text-amber-200">
            <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              <strong>Request in progress:</strong> You can choose a new model now; your selection will safely apply to your next message without interrupting the current reply.
            </span>
          </div>
        )}

        {/* Feedback notice */}
        {notice && (
          <div
            className={`flex items-center justify-between gap-2 border-b px-5 py-2 text-xs ${
              notice.tone === 'ok'
                ? 'border-emerald-500/30 bg-emerald-950/25 text-emerald-200'
                : notice.tone === 'amber'
                  ? 'border-amber-500/30 bg-amber-950/25 text-amber-200'
                  : 'border-rose-500/30 bg-rose-950/25 text-rose-200'
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="underline text-[11px]">
              Dismiss
            </button>
          </div>
        )}

        {/* Controls: Mode Switcher + Provider Pills + Search */}
        <div className="space-y-3 border-b border-sky-200/10 bg-slate-950/40 p-4">
          {/* Mode Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-300">Selection Policy:</span>
              <div className="inline-flex rounded-xl border border-sky-200/15 bg-slate-900/80 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => void handleSelectMode('auto')}
                  className={`rounded-lg px-3 py-1 font-medium transition-colors ${
                    !isManual
                      ? 'bg-sky-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Auto Routing
                </button>
                <button
                  type="button"
                  onClick={() => void handleSelectMode('manual')}
                  className={`rounded-lg px-3 py-1 font-medium transition-colors ${
                    isManual
                      ? 'bg-sky-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Manual Lock
                </button>
              </div>
            </div>

            <div className="text-[11px] text-slate-400">
              Current active: <span className="font-mono text-sky-300">{activeModelId || 'None'}</span>
            </div>
          </div>

          {/* Provider Filter Pills */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {(
              [
                { id: 'all', label: `All (${providerCounts.all})` },
                { id: 'ollama', label: `Ollama (${providerCounts.ollama})` },
                { id: 'openrouter', label: `OpenRouter (${providerCounts.openrouter})` },
                { id: 'nvidia', label: `NVIDIA NIM (${providerCounts.nvidia})` },
                { id: 'gemini', label: `Gemini (${providerCounts.gemini})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterProvider(tab.id)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  filterProvider === tab.id
                    ? 'border-sky-400/40 bg-sky-500/20 text-sky-200'
                    : 'border-slate-800 bg-slate-900/40 text-slate-400 hover:border-slate-700 hover:text-slate-300'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Search bar */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter by name, ID, parameter size (e.g. 7b, qwen, llama)…"
              className="w-full rounded-xl border border-sky-200/15 bg-[#050b17] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400/50 focus:outline-none"
            />
          </div>
        </div>

        {/* Models List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {filteredModels.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-400">
              <AlertCircle className="h-6 w-6 text-slate-600 mb-2" />
              <p>No models match your current provider or search query.</p>
              <button
                type="button"
                onClick={handleRefresh}
                className="mt-3 text-sky-400 hover:underline"
              >
                Refresh models from active providers
              </button>
            </div>
          ) : (
            filteredModels.map((model) => {
              const providerId: AiProviderId =
                model.providerId || (model.provider === 'ollama' ? 'ollama' : 'openrouter');
              const pInfo = PROVIDER_INFO[providerId] || PROVIDER_INFO.ollama;
              const ProviderIcon = pInfo.icon;
              const isCurrent = model.id === activeModelId;

              return (
                <div
                  key={model.id}
                  className={`flex flex-col gap-3 rounded-xl border p-3.5 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                    isCurrent
                      ? 'border-sky-400/50 bg-sky-950/20 shadow-sm'
                      : 'border-slate-800/80 bg-slate-900/30 hover:border-sky-400/30 hover:bg-slate-900/60'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-100 text-sm">
                        {model.name}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10px] font-medium ${pInfo.badgeClass}`}
                      >
                        <ProviderIcon className="h-3 w-3" />
                        {pInfo.label}
                      </span>
                      {isCurrent && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-sky-500/20 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                          <Check className="h-3 w-3" />
                          Active
                        </span>
                      )}
                      {model.runtimeLoaded && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-mono text-emerald-300">
                          <Zap className="h-2.5 w-2.5" />
                          In VRAM
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-400">
                      <span className="text-slate-300">{model.id}</span>
                      {model.parameterSize && <span>Params: {model.parameterSize}</span>}
                      {model.quantization && <span>Quant: {model.quantization}</span>}
                      {model.sizeGb !== undefined && <span>Size: {model.sizeGb} GB</span>}
                      {model.pricingLabel && (
                        <span className="text-amber-300/90">{model.pricingLabel}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {/* Ollama Load/Unload button */}
                    {providerId === 'ollama' && model.installed && onToggleModelLoad && (
                      <button
                        type="button"
                        disabled={loadingModelId === model.id}
                        onClick={() => void handleToggleLoad(model.id)}
                        className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                          model.runtimeLoaded
                            ? 'border-amber-400/30 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                            : 'border-slate-700 bg-slate-800 text-slate-300 hover:text-white'
                        }`}
                        title={model.runtimeLoaded ? 'Unload model from RAM/VRAM' : 'Preload model into RAM/VRAM'}
                      >
                        {loadingModelId === model.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : model.runtimeLoaded ? (
                          'Unload'
                        ) : (
                          'Preload'
                        )}
                      </button>
                    )}

                    {/* Lock & Select button */}
                    <button
                      type="button"
                      disabled={isCurrent && isManual}
                      onClick={() => void handleSelectModel(model)}
                      className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                        isCurrent && isManual
                          ? 'border border-sky-400/40 bg-sky-500/10 text-sky-200 opacity-80 cursor-default'
                          : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                      }`}
                    >
                      {isCurrent && isManual ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          Locked
                        </>
                      ) : (
                        'Select & Lock'
                      )}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-sky-200/10 bg-slate-950/50 px-5 py-3 text-xs text-slate-400">
          <div className="flex items-center gap-2">
            <span>Hardware status:</span>
            <span className="font-mono text-slate-200">
              {state.routingConfig.hardwareProfile.vramGb > 0
                ? `${state.routingConfig.hardwareProfile.vramGb} GB VRAM`
                : 'Shared Memory'}
            </span>
          </div>
          <div>
            To add Cloud keys, visit <span className="font-medium text-sky-300">Settings &gt; Secrets Vault</span>.
          </div>
        </div>
      </div>
    </div>
  );
}
