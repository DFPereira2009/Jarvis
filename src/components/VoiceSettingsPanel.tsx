import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Download,
  FileAudio,
  HardDrive,
  Mic,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ClientSoftwareReport } from '../shared/configTypes';
import type { OpenJarvisState } from '../shared/types';
import {
  PIPER_TUGAO_RECOMMENDED_PARAMS,
  formatVoiceBytes,
  getDefaultTtsModelForLanguage,
  type AssessedVoiceModelItem,
  type PiperCapabilities,
  type PiperRuntimeDependencies,
  type VoiceDownloadJob,
  type VoiceEngineDescriptor,
  type VoiceModelReadinessState,
} from '../shared/voiceCatalog';
import type { AudioInputDeviceOption } from '../hooks/useVoiceEngine';
import { apiFetch } from '../utils/apiClient';
import { VoiceLibraryTab } from './voice/VoiceLibraryTab';
import { VoiceProfilesTab } from './voice/VoiceProfilesTab';
import { AgentVoiceEditor } from './voice/AgentVoiceEditor';
import { VoiceStudioTab } from './voice/VoiceStudioTab';

interface VoiceProbeInfo {
  id: string;
  kind: 'stt' | 'tts';
  available: boolean;
  executableFound: boolean;
  executablePath: string | null;
  executableName?: string | null;
  architecture?: string | null;
  dependencies?: PiperRuntimeDependencies | null;
  variant?: string | null;
  version?: string | null;
  meetsPiper15?: boolean | null;
  capabilities?: PiperCapabilities | null;
  compatible: boolean;
  modelInstalled?: boolean;
  canRunInference?: boolean;
  endpoint?: string | null;
  status: 'ready' | 'model_missing' | 'unavailable' | 'incompatible' | 'external_not_configured' | 'planned';
  detail: string;
}

interface PiperDefaultsInfo {
  rate: number;
  ttsVolume: number;
  noiseScale: number;
  noiseWidth: number;
  sentenceSilence: number;
  sampleRate: number | null;
  voiceCode: string | null;
  fromModelConfig: boolean;
}

interface VoiceStatusResponse {
  ok: boolean;
  storageDir: string;
  hardware: {
    totalRamGb: number;
    availableRamGb: number;
    cpuModel: string;
    cpuUsagePct: number;
    gpuModel: string;
    vramGb: number;
    vramUsedGb: number | null;
    hasGpu: boolean;
  };
  engines: VoiceEngineDescriptor[];
  probes: VoiceProbeInfo[];
  piperDefaults?: PiperDefaultsInfo;
  models: AssessedVoiceModelItem[];
  jobs: VoiceDownloadJob[];
  privacy: {
    offlineFirst: boolean;
    autoDownloadDisabled: boolean;
    persistTranscripts: boolean;
    voiceCloningConsent: boolean;
  };
}

interface VoiceSettingsPanelProps {
  state: OpenJarvisState;
  sw: ClientSoftwareReport | null | undefined;
  availableVoices: SpeechSynthesisVoice[];
  audioDevices?: AudioInputDeviceOption[];
  onRefreshAudioDevices?: () => Promise<AudioInputDeviceOption[]>;
  onUpdateVoice: (patch: Record<string, unknown>) => Promise<void | { ok: boolean; error?: string }>;
  onTestSpeak?: (text: string) => void;
  onStopSpeaking?: () => void;
  onTranscribeFile?: (file: File) => Promise<{ ok: boolean; text: string; error?: string }>;
  onCancelTranscription?: () => void;
  isSpeaking?: boolean;
}

function readinessBadgeClass(state: VoiceModelReadinessState): string {
  switch (state) {
    case 'ready_offline':
      return 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200';
    case 'engine_missing':
    case 'engine_incompatible':
      return 'border-amber-400/35 bg-amber-500/15 text-amber-200';
    case 'restricted':
      return 'border-rose-400/35 bg-rose-500/15 text-rose-200';
    case 'external_service_required':
      return 'border-sky-400/35 bg-sky-500/10 text-sky-200';
    default:
      return 'border-slate-700 bg-slate-800/70 text-slate-300';
  }
}

function commercialUseLabel(status: AssessedVoiceModelItem['commercialUse']): string {
  switch (status) {
    case 'permitted':
      return 'Uso comercial permitido';
    case 'attribution_required':
      return 'Uso comercial com atribuição';
    case 'restricted':
      return 'NÃO licenciado para uso comercial';
    case 'external_check':
      return 'Verificar licença no servidor externo';
  }
}

export function VoiceSettingsPanel({
  state,
  sw,
  availableVoices,
  audioDevices = [],
  onRefreshAudioDevices,
  onUpdateVoice,
  onTestSpeak,
  onStopSpeaking,
  onTranscribeFile,
  onCancelTranscription,
  isSpeaking = false,
}: VoiceSettingsPanelProps) {
  const [status, setStatus] = useState<VoiceStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ text: string; tone: 'ok' | 'rose' | 'amber' } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [endpointDraft, setEndpointDraft] = useState(state.voiceSettings.chatterboxEndpoint ?? '');
  const [wakeWordDraft, setWakeWordDraft] = useState(state.voiceSettings.wakeWord);
  const [testPhrase, setTestPhrase] = useState(
    'Bom dia. O Jarvis está operacional. Hoje são 29 de dezembro de 2026, são 09 horas e 30 minutos, e a temperatura é de 18,5 graus. A ligação à Internet está indisponível, mas continuo a funcionar localmente.'
  );
  const [fileBusy, setFileBusy] = useState(false);
  const [fileTranscript, setFileTranscript] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'general' | 'studio' | 'library' | 'profiles' | 'agents'>('general');
  const [selectedAgentVoiceId, setSelectedAgentVoiceId] = useState<string>(state.agents[0]?.id ?? 'agent-main');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wakeWordTimerRef = useRef<number | null>(null);

  const applyVoicePatch = useCallback(
    async (patch: Record<string, unknown>) => {
      const res = await onUpdateVoice(patch);
      if (res && res.ok === false) {
        setActionMsg({
          text: res.error || 'Não foi possível guardar a alteração de voz.',
          tone: 'rose',
        });
      }
      return res;
    },
    [onUpdateVoice]
  );

  const loadVoiceStatus = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const resp = await apiFetch(forceRefresh ? '/api/voice/status?refresh=1' : '/api/voice/status');
      if (!resp.ok) {
        const errData = (await resp.json().catch(() => ({}))) as { error?: string };
        setActionMsg({
          text: errData.error || `Falha ao carregar estado de voz (HTTP ${resp.status}).`,
          tone: 'rose',
        });
        return;
      }
      const data = (await resp.json()) as VoiceStatusResponse;
      setStatus(data);
    } catch (err) {
      setActionMsg({
        text: err instanceof Error ? `Erro de rede ao consultar voz: ${err.message}` : 'Não foi possível contactar o servidor de voz.',
        tone: 'rose',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadVoiceStatus(false);
  }, [loadVoiceStatus]);

  useEffect(() => {
    setEndpointDraft(state.voiceSettings.chatterboxEndpoint ?? '');
  }, [state.voiceSettings.chatterboxEndpoint]);

  useEffect(() => {
    setWakeWordDraft(state.voiceSettings.wakeWord);
  }, [state.voiceSettings.wakeWord]);

  useEffect(() => {
    return () => {
      if (wakeWordTimerRef.current !== null) {
        window.clearTimeout(wakeWordTimerRef.current);
      }
    };
  }, []);

  const hasActiveDownloads = Boolean(
    status?.jobs.some((j) => j.status === 'queued' || j.status === 'downloading' || j.status === 'verifying')
  );

  useEffect(() => {
    if (!hasActiveDownloads) return;
    const timer = window.setInterval(() => {
      void loadVoiceStatus(false);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveDownloads, loadVoiceStatus]);

  const handleDownloadModel = async (modelId: string) => {
    setActionMsg(null);
    try {
      const resp = await apiFetch('/api/voice/models/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId }),
      });
      const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string; alreadyInstalled?: boolean };
      if (!resp.ok || !data.ok) {
        setActionMsg({ text: data.error || 'Falha ao iniciar transferência.', tone: 'rose' });
      } else {
        setActionMsg({
          text: data.alreadyInstalled
            ? 'Modelo já disponível localmente (sem duplicação).'
            : 'Transferência iniciada por ação do utilizador.',
          tone: 'ok',
        });
      }
    } catch (err) {
      setActionMsg({
        text: err instanceof Error ? err.message : 'Erro de rede ao iniciar transferência.',
        tone: 'rose',
      });
    }
    await loadVoiceStatus(false);
  };

  const handleCancelDownload = async (modelId: string) => {
    setActionMsg(null);
    try {
      const resp = await apiFetch('/api/voice/models/download/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId }),
      });
      const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string; cancelled?: boolean };
      if (!resp.ok || !data.ok) {
        setActionMsg({ text: data.error || 'Não foi possível cancelar a transferência.', tone: 'rose' });
      } else if (data.cancelled) {
        setActionMsg({ text: 'Transferência cancelada; a limpar ficheiros temporários.', tone: 'amber' });
      }
    } catch (err) {
      setActionMsg({
        text: err instanceof Error ? err.message : 'Erro ao cancelar transferência.',
        tone: 'rose',
      });
    }
    await loadVoiceStatus(false);
  };

  const handleDeleteModel = async (modelId: string) => {
    setActionMsg(null);
    try {
      const resp = await apiFetch('/api/voice/models/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId, confirmed: true }),
      });
      const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      setConfirmDeleteId(null);
      if (!resp.ok || !data.ok) {
        setActionMsg({ text: data.error || 'Não foi possível eliminar o modelo.', tone: 'rose' });
      } else {
        setActionMsg({ text: `Modelo ${modelId} eliminado com confirmação.`, tone: 'ok' });
      }
    } catch (err) {
      setConfirmDeleteId(null);
      setActionMsg({
        text: err instanceof Error ? err.message : 'Erro de rede ao eliminar modelo.',
        tone: 'rose',
      });
    }
    await loadVoiceStatus(false);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onTranscribeFile) return;
    setFileBusy(true);
    setFileTranscript(null);
    setActionMsg(null);
    try {
      const result = await onTranscribeFile(file);
      if (result.ok) {
        setFileTranscript(result.text || '(Sem fala detetada)');
      } else {
        setActionMsg({ text: result.error || 'Falha ao transcrever ficheiro.', tone: 'rose' });
      }
    } finally {
      setFileBusy(false);
    }
  };

  const handleEngineLabel = (probe: VoiceProbeInfo | undefined, defaultName: string): string => {
    if (!probe) return defaultName;
    if (probe.status === 'planned') return `${defaultName} (em preparação — indisponível)`;
    if (probe.status === 'incompatible') return `${defaultName} (executável incompatível)`;
    if (probe.status === 'model_missing') return `${defaultName} (binário OK · falta modelo)`;
    if (probe.status === 'ready') return `${defaultName} ✓`;
    if (probe.status === 'external_not_configured') return `${defaultName} (serviço externo não configurado)`;
    return `${defaultName} (binário em falta)`;
  };

  const probeMap = new Map((status?.probes ?? []).map((p) => [`${p.kind}:${p.id}`, p]));
  const sttModels = status?.models.filter((m) => m.kind === 'stt') ?? [];
  const ttsModels = status?.models.filter((m) => m.kind === 'tts') ?? [];

  const activeSttEngine = state.voiceSettings.sttEngine ?? 'web-speech';
  const activeTtsEngine = state.voiceSettings.ttsEngine ?? 'web-speech';
  const compatibleSttModels = sttModels.filter((m) => m.engineId === activeSttEngine);
  const compatibleTtsModels = ttsModels.filter((m) => m.engineId === activeTtsEngine);

  const selectedSttModelId = state.voiceSettings.sttModelId || (activeSttEngine === 'whisper-cpp' ? 'whisper-small-q5' : 'default');
  const selectedTtsModelId =
    state.voiceSettings.ttsModelId ||
    (activeTtsEngine === 'piper'
      ? getDefaultTtsModelForLanguage(state.voiceSettings.language)
      : activeTtsEngine === 'chatterbox-local'
        ? 'chatterbox-multilingual-local'
        : 'default');
  const selectedTtsModelEntry = compatibleTtsModels.find((m) => m.id === selectedTtsModelId) ?? null;
  const piperProbe = probeMap.get('tts:piper');
  const piperCaps = piperProbe?.capabilities ?? null;
  const piperProbeKnown = Boolean(piperProbe?.executableFound && piperProbe?.compatible && piperCaps);
  const piperDefaults = status?.piperDefaults;
  const recNoiseScale = piperDefaults?.noiseScale ?? PIPER_TUGAO_RECOMMENDED_PARAMS.noiseScale;
  const recNoiseWidth = piperDefaults?.noiseWidth ?? PIPER_TUGAO_RECOMMENDED_PARAMS.noiseWidth;
  const recSentenceSilence = piperDefaults?.sentenceSilence ?? PIPER_TUGAO_RECOMMENDED_PARAMS.sentenceSilence;
  const currentVolume = state.voiceSettings.ttsVolume ?? PIPER_TUGAO_RECOMMENDED_PARAMS.ttsVolume;
  const currentNoiseScale = state.voiceSettings.piperNoiseScale ?? recNoiseScale;
  const currentNoiseWidth = state.voiceSettings.piperNoiseWidth ?? recNoiseWidth;
  const currentSentenceSilence = state.voiceSettings.piperSentenceSilence ?? recSentenceSilence;
  const computedLengthScale = Number((1 / Math.min(2.0, Math.max(0.5, state.voiceSettings.rate || 1.15))).toFixed(2));

  const commitWakeWord = useCallback(
    (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) {
        setActionMsg({
          text: 'A Wake Word não pode ficar vazia.',
          tone: 'amber',
        });
        return;
      }
      if (trimmed !== state.voiceSettings.wakeWord) {
        void applyVoicePatch({ wakeWord: trimmed });
      }
    },
    [applyVoicePatch, state.voiceSettings.wakeWord]
  );

  const compatClass = (c: AssessedVoiceModelItem['compatibility']) => {
    if (c === 'recommended') return 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200';
    if (c === 'tight') return 'border-amber-400/35 bg-amber-500/10 text-amber-200';
    if (c === 'exceeds_ram') return 'border-rose-400/35 bg-rose-500/10 text-rose-200';
    return 'border-sky-400/30 bg-sky-500/10 text-sky-200';
  };

  const renderModelCard = (model: AssessedVoiceModelItem) => {
    const job = model.activeJob;
    const isDownloading =
      job && (job.status === 'queued' || job.status === 'downloading' || job.status === 'verifying');
    const isConfirming = confirmDeleteId === model.id;

    return (
      <div
        key={model.id}
        className="rounded-lg border border-slate-800 bg-[#06090F] p-3.5 space-y-2"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-slate-100">{model.name}</span>
              <span className={`rounded border px-1.5 py-0.5 text-[10px] ${readinessBadgeClass(model.readinessState)}`}>
                {model.readinessLabel}
              </span>
              {!model.deprecatedOrRestricted && (
                <span className={`rounded border px-1.5 py-0.5 text-[10px] ${compatClass(model.compatibility)}`}>
                  {model.compatibility === 'recommended'
                    ? 'Recomendado'
                    : model.compatibility === 'tight'
                      ? 'Exige GPU/Runtime'
                      : model.compatibility === 'exceeds_ram'
                        ? 'RAM Insuficiente'
                        : 'Compatível'}
                </span>
              )}
              {model.installed && (
                <span className="rounded border border-slate-600 bg-slate-800/70 px-1.5 py-0.5 text-[10px] text-slate-200">
                  {model.externalDetected ? 'Detetado externamente' : 'Gerido pelo Jarvis'}
                </span>
              )}
              {model.supportsPtPt && (
                <span className="rounded border border-cyan-400/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-200">
                  pt-PT
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">{model.summary}</p>
            <p className="text-[10px] text-slate-500">
              {model.sizeMb >= 1000 ? `${(model.sizeMb / 1000).toFixed(1)} GB` : `${model.sizeMb} MB`} · RAM ~{model.ramRequiredGb.toFixed(1)} GB
              {model.vramRequiredGb > 0 ? ` · VRAM ~${model.vramRequiredGb.toFixed(1)} GB` : ' · CPU'} · Integridade:{' '}
              {model.checksumStatus === 'verified'
                ? 'SHA-256 verificado'
                : model.checksumStatus === 'external'
                  ? 'Gerida externamente'
                  : 'Sem SHA-256 oficial confirmado'}
            </p>
            <p className="text-[10px] text-slate-500">
              Motor: {model.engineLicense} · Pesos: {model.weightsLicense}
              {model.datasetLicense ? ` · Dataset: ${model.datasetLicense}` : ''} ·{' '}
              <span className={model.commercialUse === 'restricted' ? 'text-rose-300 font-medium' : 'text-slate-400'}>
                {commercialUseLabel(model.commercialUse)}
              </span>
            </p>
            {model.ptPtNote && (
              <p className="text-[10px] text-sky-300/80">{model.ptPtNote}</p>
            )}
            {model.licenseNote && (
              <p className="text-[10px] text-amber-200/80">{model.licenseNote}</p>
            )}
            {model.downloadDisabledReason && (
              <p className="text-[10px] text-rose-300/90">{model.downloadDisabledReason}</p>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!model.installed && !model.requiresExternalRuntime && !model.downloadDisabled && !isDownloading && (
              <button
                type="button"
                onClick={() => void handleDownloadModel(model.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Transferir</span>
              </button>
            )}
            {isDownloading && (
              <button
                type="button"
                onClick={() => void handleCancelDownload(model.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25"
              >
                <Square className="h-3 w-3" />
                <span>Cancelar</span>
              </button>
            )}
            {model.installed && !model.externalDetected && !isConfirming && (
              <button
                type="button"
                onClick={() => setConfirmDeleteId(model.id)}
                aria-label={`Eliminar modelo ${model.name}`}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-300 hover:border-rose-400/50 hover:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
            {isConfirming && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleDeleteModel(model.id)}
                  className="rounded-lg bg-rose-500 px-2 py-1 text-[10px] font-semibold text-white hover:bg-rose-400"
                >
                  Confirmar
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(null)}
                  className="rounded-lg border border-slate-700 px-2 py-1 text-[10px] text-slate-300"
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>
        </div>

        {isDownloading && job && (
          <div className="space-y-1">
            <div className="flex justify-between text-[10px] text-sky-300">
              <span>{job.stage}</span>
              <span>
                {job.progressPct}% ({formatVoiceBytes(job.completedBytes)} / {formatVoiceBytes(job.totalBytes)})
              </span>
            </div>
            <progress
              value={Math.max(2, job.progressPct)}
              max={100}
              className="h-1.5 w-full overflow-hidden rounded-full accent-cyan-400"
            />
          </div>
        )}

        {job?.status === 'failed' && job.error && (
          <p className="text-[11px] text-rose-300">{job.error}</p>
        )}
        {model.externalRuntimeNote && (
          <p className="text-[10px] text-amber-200/80">{model.externalRuntimeNote}</p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header & Hardware strip */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Voz Offline &amp; Motores STT / TTS
            </h2>
            <p className="text-xs text-slate-400">
              {sw?.voice.speechRecognitionNote ||
                'Processamento local prioritário sem FFmpeg nem downloads automáticos. Whisper.cpp usa WAV 16 kHz mono convertido localmente.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadVoiceStatus(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-cyan-400/50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Atualizar estado</span>
          </button>
        </div>

        {status && (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 text-[11px]">
            <div className="rounded-lg border border-slate-800 bg-[#06090F] px-3 py-2 flex items-center gap-2">
              <Cpu className="h-4 w-4 text-sky-300 shrink-0" />
              <div className="min-w-0">
                <div className="text-slate-400">CPU / RAM</div>
                <div className="truncate font-mono text-slate-100">
                  {status.hardware.cpuUsagePct.toFixed(0)}% · {status.hardware.totalRamGb.toFixed(1)} GB RAM
                </div>
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#06090F] px-3 py-2 flex items-center gap-2">
              <HardDrive className="h-4 w-4 text-cyan-300 shrink-0" />
              <div className="min-w-0">
                <div className="text-slate-400">GPU / VRAM</div>
                <div className="truncate font-mono text-slate-100">
                  {status.hardware.hasGpu
                    ? `${status.hardware.gpuModel} (${status.hardware.vramGb.toFixed(0)} GB)`
                    : 'Modo CPU (sem GPU dedicada)'}
                </div>
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#06090F] px-3 py-2 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-300 shrink-0" />
              <div className="min-w-0">
                <div className="text-slate-400">Privacidade</div>
                <div className="truncate text-emerald-200">
                  Offline-first · Sem auto-download
                </div>
              </div>
            </div>
          </div>
        )}

        {actionMsg && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs ${
              actionMsg.tone === 'ok'
                ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                : actionMsg.tone === 'amber'
                  ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                  : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            {actionMsg.text}
          </div>
        )}
      </section>

      {/* Navigation Tabs */}
      <nav
        aria-label="Secções de voz"
        className="flex flex-wrap gap-1.5 rounded-xl border border-slate-800/80 bg-[#0B111C] p-1.5"
      >
        {(
          [
            { id: 'general', label: 'Motor & Geral' },
            { id: 'studio', label: 'Voice Studio' },
            { id: 'library', label: 'Biblioteca de Vozes' },
            { id: 'profiles', label: 'Perfis Vocais' },
            { id: 'agents', label: 'Voz dos Agentes' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              activeTab === tab.id
                ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40'
                : 'text-slate-400 border border-transparent hover:text-slate-200 hover:bg-slate-900/60'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {activeTab === 'studio' && (
        <VoiceStudioTab
          state={state}
          ttsModels={ttsModels}
          piperCapabilities={piperCaps}
          piperProbeKnown={piperProbeKnown}
          piperDefaults={piperDefaults}
          onApplyVoicePatch={applyVoicePatch}
          onRefreshState={async () => {
            await loadVoiceStatus(false);
          }}
        />
      )}

      {activeTab === 'library' && (
        <VoiceLibraryTab onModelsChanged={() => void loadVoiceStatus(false)} />
      )}

      {activeTab === 'profiles' && (
        <VoiceProfilesTab
          state={state}
          onRefreshState={async () => {
            await loadVoiceStatus(false);
          }}
        />
      )}

      {activeTab === 'agents' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-800/80 bg-[#0B111C] p-3">
            {state.agents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                onClick={() => setSelectedAgentVoiceId(agent.id)}
                className={`rounded-lg border px-2.5 py-1.5 text-xs transition ${
                  selectedAgentVoiceId === agent.id
                    ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-100'
                    : 'border-slate-800 bg-[#06090F] text-slate-400 hover:text-slate-200'
                }`}
              >
                {agent.name}
              </button>
            ))}
          </div>
          {(() => {
            const target = state.agents.find((a) => a.id === selectedAgentVoiceId) ?? state.agents[0];
            if (!target) return null;
            return (
              <AgentVoiceEditor
                agentId={target.id}
                agentName={target.name}
                state={state}
                onUpdated={() => void loadVoiceStatus(false)}
              />
            );
          })()}
        </div>
      )}

      {activeTab === 'general' && (
      <>
      {/* Core Voice Settings */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
          <Mic className="h-4 w-4 text-cyan-400" />
          <span>Configuração de Reconhecimento (STT) e Síntese (TTS)</span>
        </h3>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="block space-y-1 text-xs text-slate-400">
            <span>Idioma principal</span>
            <select
              value={state.voiceSettings.language}
              onChange={(e) => {
                const nextLang = e.target.value;
                const patch: Record<string, unknown> = { language: nextLang };
                if (activeTtsEngine === 'piper') {
                  patch.ttsModelId = getDefaultTtsModelForLanguage(nextLang);
                }
                void applyVoicePatch(patch);
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <option value="pt-PT">Português (Portugal) · pt-PT</option>
              <option value="en-GB">English (UK) · en-GB</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Wake Word</span>
            <input
              type="text"
              value={wakeWordDraft}
              onChange={(e) => {
                const nextVal = e.target.value;
                setWakeWordDraft(nextVal);
                if (wakeWordTimerRef.current !== null) {
                  window.clearTimeout(wakeWordTimerRef.current);
                }
                wakeWordTimerRef.current = window.setTimeout(() => {
                  commitWakeWord(nextVal);
                }, 400);
              }}
              onBlur={() => {
                if (wakeWordTimerRef.current !== null) {
                  window.clearTimeout(wakeWordTimerRef.current);
                  wakeWordTimerRef.current = null;
                }
                commitWakeWord(wakeWordDraft);
              }}
              className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
            />
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Motor STT (Reconhecimento)</span>
            <select
              value={activeSttEngine}
              onChange={(e) => {
                const nextEngine = e.target.value;
                void applyVoicePatch({
                  sttEngine: nextEngine,
                  sttModelId: nextEngine === 'whisper-cpp' ? 'whisper-small-q5' : 'default',
                });
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <option value="web-speech">Web Speech API (Fallback / Legado)</option>
              <option value="whisper-cpp">
                {handleEngineLabel(probeMap.get('stt:whisper-cpp'), 'Whisper.cpp Offline')}
              </option>
              <option value="sherpa-onnx" disabled>
                Sherpa-ONNX CPU (em preparação — indisponível)
              </option>
            </select>
          </label>

          {activeSttEngine === 'whisper-cpp' ? (
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Modelo STT (Whisper.cpp)</span>
              <select
                value={selectedSttModelId}
                onChange={(e) => void applyVoicePatch({ sttModelId: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              >
                {compatibleSttModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} — {m.readinessLabel}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="rounded-lg border border-slate-800 bg-[#06090F] px-3 py-2 text-[11px] text-slate-400 flex items-center">
              Web Speech API utiliza o reconhecedor nativo do browser/SO (não requer modelos locais).
            </div>
          )}

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Idioma STT (Manual vs Automático)</span>
            <select
              value={state.voiceSettings.sttLanguageMode ?? 'manual'}
              onChange={(e) => void applyVoicePatch({ sttLanguageMode: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <option value="manual">Manual ({state.voiceSettings.language})</option>
              <option value="auto">Deteção automática</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Qualidade / Desempenho STT</span>
            <select
              value={state.voiceSettings.sttQuality ?? 'balanced'}
              onChange={(e) => void applyVoicePatch({ sttQuality: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <option value="fast">Rápido (menor latência)</option>
              <option value="balanced">Equilibrado (recomendado)</option>
              <option value="accurate">Alta precisão (beam search)</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span className="flex items-center justify-between">
              <span>Microfone de entrada</span>
              {onRefreshAudioDevices && (
                <button
                  type="button"
                  onClick={() => void onRefreshAudioDevices()}
                  className="text-[10px] text-cyan-300 hover:underline"
                >
                  Detetar
                </button>
              )}
            </span>
            <select
              value={state.voiceSettings.sttDeviceId ?? 'default'}
              onChange={(e) => void applyVoicePatch({ sttDeviceId: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <option value="default">Predefinido do sistema</option>
              {audioDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Motor TTS (Síntese de Voz)</span>
            <select
              value={activeTtsEngine}
              onChange={(e) => {
                const nextEngine = e.target.value;
                const nextModel =
                  nextEngine === 'piper'
                    ? getDefaultTtsModelForLanguage(state.voiceSettings.language)
                    : nextEngine === 'chatterbox-local'
                      ? 'chatterbox-multilingual-local'
                      : 'default';
                void applyVoicePatch({ ttsEngine: nextEngine, ttsModelId: nextModel });
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <option value="web-speech">Windows SAPI / Web Speech (Padrão preservado)</option>
              <option value="piper">
                {handleEngineLabel(probeMap.get('tts:piper'), 'Piper Neural TTS')}
              </option>
              <option value="chatterbox-local">
                {handleEngineLabel(probeMap.get('tts:chatterbox-local'), 'Chatterbox Local Bridge')}
              </option>
              <option value="espeak">
                {handleEngineLabel(probeMap.get('tts:espeak'), 'eSpeak-NG CPU')}
              </option>
            </select>
          </label>

          {activeTtsEngine === 'piper' && (
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Voz / Modelo TTS (Piper)</span>
              <select
                value={selectedTtsModelId}
                onChange={(e) => void applyVoicePatch({ ttsModelId: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
              >
                {compatibleTtsModels
                  .filter((m) => !m.deprecatedOrRestricted || m.installed || m.id === selectedTtsModelId)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} — {m.readinessLabel}
                    </option>
                  ))}
              </select>
            </label>
          )}

          {activeTtsEngine === 'piper' && selectedTtsModelEntry?.readinessState === 'engine_incompatible' && (
            <div className="sm:col-span-2 rounded-lg border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
              {selectedTtsModelEntry.readinessLabel}.{' '}
              {selectedTtsModelEntry.minPiperVersion
                ? `A voz "${selectedTtsModelEntry.name}" usa linhagem ${selectedTtsModelEntry.baseModelLineage ?? 'hifi_tts_92'} e requer Piper >= ${selectedTtsModelEntry.minPiperVersion} (ex.: OHF-Voice/piper1-gpl).`
                : 'Atualize o executável Piper para continuar.'}
            </div>
          )}

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Voz do sistema (Web Speech / SAPI)</span>
            <select
              value={state.voiceSettings.voiceName}
              onChange={(e) => void applyVoicePatch({ voiceName: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <option value="default">Selecionar automaticamente pelo idioma</option>
              {availableVoices.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span>
              Velocidade ({state.voiceSettings.rate.toFixed(2)}×
              {activeTtsEngine === 'piper' ? ` · length_scale ${computedLengthScale.toFixed(2)}` : ''})
            </span>
            <input
              type="range"
              min={0.7}
              max={1.5}
              step={0.05}
              value={state.voiceSettings.rate}
              onChange={(e) => void applyVoicePatch({ rate: Number(e.target.value) })}
              className="w-full accent-cyan-400"
            />
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Volume da voz ({Math.round(currentVolume * 100)}%)</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={currentVolume}
              onChange={(e) => void applyVoicePatch({ ttsVolume: Number(e.target.value) })}
              className="w-full accent-cyan-400"
            />
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Tom / Pitch ({state.voiceSettings.pitch.toFixed(2)} · Web Speech / eSpeak)</span>
            <input
              type="range"
              min={0.7}
              max={1.3}
              step={0.05}
              value={state.voiceSettings.pitch}
              onChange={(e) => void applyVoicePatch({ pitch: Number(e.target.value) })}
              className="w-full accent-cyan-400"
            />
          </label>

          {activeTtsEngine === 'piper' && (
            <div className="sm:col-span-2 rounded-lg border border-slate-800 bg-[#06090F] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-100">
                    Afinamento Piper &amp; Tugão ({selectedTtsModelEntry?.name || selectedTtsModelId})
                  </div>
                  <p className="text-[10px] text-slate-400">
                    Normalização PT-PT ativa (números, datas, horas, percentagens, abreviaturas e URLs) sem reiniciar o Jarvis.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void applyVoicePatch({
                      rate: piperDefaults?.rate ?? PIPER_TUGAO_RECOMMENDED_PARAMS.rate,
                      ttsVolume: piperDefaults?.ttsVolume ?? PIPER_TUGAO_RECOMMENDED_PARAMS.ttsVolume,
                      piperNoiseScale: recNoiseScale,
                      piperNoiseWidth: recNoiseWidth,
                      piperSentenceSilence: recSentenceSilence,
                    }).then((res) => {
                      if (!res || res.ok !== false) {
                        setActionMsg({
                          text: 'Valores recomendados do Piper Tugão restaurados (velocidade 1.15×, volume 100%).',
                          tone: 'ok',
                        });
                      }
                    });
                  }}
                  className="rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
                >
                  Restaurar recomendados
                </button>
              </div>

              {piperProbe && (
                <div className="space-y-2 rounded-md border border-slate-800/90 bg-slate-950/60 px-2.5 py-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span
                      className={`rounded border px-1.5 py-0.5 font-medium ${
                        piperProbe.status === 'ready'
                          ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                          : piperProbe.status === 'model_missing'
                            ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                            : piperProbe.status === 'incompatible'
                              ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                              : 'border-slate-700 bg-slate-800/70 text-slate-300'
                      }`}
                    >
                      {piperProbe.status === 'ready'
                        ? 'Pronto offline'
                        : piperProbe.status === 'model_missing'
                          ? 'Binário OK · falta modelo'
                          : piperProbe.status === 'incompatible'
                            ? 'Incompatível / dependências em falta'
                            : 'Não encontrado'}
                    </span>
                    {piperProbe.executableName && (
                      <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-slate-200">
                        {piperProbe.executableName}
                      </span>
                    )}
                    {piperProbe.variant && (
                      <span className="rounded border border-cyan-400/30 bg-cyan-500/10 px-1.5 py-0.5 text-cyan-200">
                        {piperProbe.variant}
                      </span>
                    )}
                    <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-slate-300">
                      {piperProbe.version ? `v${piperProbe.version}` : 'versão não confirmada'}
                    </span>
                    {piperProbe.architecture && piperProbe.architecture !== 'unknown' && (
                      <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 uppercase text-slate-300">
                        {piperProbe.architecture}
                      </span>
                    )}
                  </div>

                  {piperProbe.dependencies?.checked && (
                    <div className="flex flex-wrap gap-1.5 text-[10px]">
                      {(piperProbe.dependencies.layout === 'ohf-libpiper' || piperProbe.dependencies.piperDll) && (
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono ${
                            piperProbe.dependencies.piperDll
                              ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                              : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                          }`}
                        >
                          piper.dll {piperProbe.dependencies.piperDll ? '✓' : '✗'}
                        </span>
                      )}
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono ${
                          piperProbe.dependencies.onnxRuntimeDll
                            ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                            : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                        }`}
                      >
                        onnxruntime.dll {piperProbe.dependencies.onnxRuntimeDll ? '✓' : '✗'}
                      </span>
                      {(piperProbe.dependencies.layout !== 'ohf-libpiper' || piperProbe.dependencies.espeakNgDll) && (
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono ${
                            piperProbe.dependencies.espeakNgDll
                              ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                              : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                          }`}
                        >
                          espeak-ng.dll {piperProbe.dependencies.espeakNgDll ? '✓' : '✗'}
                        </span>
                      )}
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono ${
                          piperProbe.dependencies.espeakNgDataDir
                            ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                            : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                        }`}
                      >
                        espeak-ng-data {piperProbe.dependencies.espeakNgDataDir ? '✓' : '✗'}
                      </span>
                      {piperProbe.dependencies.onnxRuntimeProvidersSharedDll && (
                        <span className="rounded border border-emerald-400/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-emerald-200">
                          onnxruntime_providers_shared.dll ✓
                        </span>
                      )}
                      {piperProbe.dependencies.piperPhonemizeDll && (
                        <span className="rounded border border-emerald-400/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-emerald-200">
                          piper_phonemize.dll ✓
                        </span>
                      )}
                    </div>
                  )}

                  {(piperProbe.status === 'incompatible' || piperProbe.status === 'unavailable') && piperProbe.detail && (
                    <p
                      className={`text-[10px] leading-relaxed ${
                        piperProbe.status === 'incompatible' ? 'text-rose-200' : 'text-slate-400'
                      }`}
                    >
                      {piperProbe.detail}
                    </p>
                  )}

                  <p className="text-[10px] text-slate-500">
                    Motor externo opcional: Piper C++ (OHF-Voice/piper1-gpl, GPL-3.0-or-later) não é distribuído nem descarregado automaticamente pelo Jarvis.
                  </p>
                </div>
              )}

              <div className="flex flex-wrap gap-1.5 text-[10px]">
                {piperProbeKnown && piperCaps ? (
                  <>
                    <span className="rounded border border-emerald-400/35 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-200">
                      Velocidade ({piperCaps.lengthScaleFlag || 'length_scale'})
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 ${
                        piperCaps.noiseScaleFlag
                          ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                          : 'border-slate-700 bg-slate-800/60 text-slate-400'
                      }`}
                    >
                      Noise scale ({piperCaps.noiseScaleFlag || 'não suportado pela CLI'})
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 ${
                        piperCaps.noiseWidthFlag
                          ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                          : 'border-slate-700 bg-slate-800/60 text-slate-400'
                      }`}
                    >
                      Noise width ({piperCaps.noiseWidthFlag || 'não suportado pela CLI'})
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 ${
                        piperCaps.sentenceSilenceFlag
                          ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                          : 'border-slate-700 bg-slate-800/60 text-slate-400'
                      }`}
                    >
                      Pausa ({piperCaps.sentenceSilenceFlag || 'não suportado pela CLI'})
                    </span>
                    <span className="rounded border border-sky-400/35 bg-sky-500/10 px-1.5 py-0.5 text-sky-200">
                      Volume: reprodução local{piperCaps.volumeFlag ? ' (+ --volume detetado)' : ''}
                    </span>
                  </>
                ) : (
                  <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-400">
                    Executável Piper compatível não detetado neste ambiente — os parâmetros ficam guardados para quando o motor estiver ativo.
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block space-y-1 text-xs text-slate-400">
                  <span>
                    Noise scale ({currentNoiseScale.toFixed(3)} · rec. {recNoiseScale})
                  </span>
                  <input
                    type="range"
                    min={0.1}
                    max={1.2}
                    step={0.01}
                    disabled={piperProbeKnown && !piperCaps?.noiseScaleFlag}
                    value={currentNoiseScale}
                    onChange={(e) => void applyVoicePatch({ piperNoiseScale: Number(e.target.value) })}
                    className="w-full accent-cyan-400 disabled:opacity-45"
                  />
                </label>

                <label className="block space-y-1 text-xs text-slate-400">
                  <span>
                    Noise width ({currentNoiseWidth.toFixed(2)} · rec. {recNoiseWidth})
                  </span>
                  <input
                    type="range"
                    min={0.1}
                    max={1.5}
                    step={0.01}
                    disabled={piperProbeKnown && !piperCaps?.noiseWidthFlag}
                    value={currentNoiseWidth}
                    onChange={(e) => void applyVoicePatch({ piperNoiseWidth: Number(e.target.value) })}
                    className="w-full accent-cyan-400 disabled:opacity-45"
                  />
                </label>

                <label className="block space-y-1 text-xs text-slate-400">
                  <span>Pausa entre frases ({currentSentenceSilence.toFixed(2)}s)</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    disabled={piperProbeKnown && !piperCaps?.sentenceSilenceFlag}
                    value={currentSentenceSilence}
                    onChange={(e) => void applyVoicePatch({ piperSentenceSilence: Number(e.target.value) })}
                    className="w-full accent-cyan-400 disabled:opacity-45"
                  />
                </label>
              </div>
            </div>
          )}

          {activeTtsEngine === 'chatterbox-local' && (
            <>
              <div className="sm:col-span-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                Chatterbox requer um <strong>serviço externo local</strong> em loopback (127.0.0.1 / localhost / [::1]).
                Não está incluído nem é instalado automaticamente pelo Jarvis; redirects para endereços externos são bloqueados.
              </div>
              <label className="block space-y-1 text-xs text-slate-400 sm:col-span-2">
                <span>Endereço loopback local do Chatterbox</span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={endpointDraft}
                    onChange={(e) => setEndpointDraft(e.target.value)}
                    placeholder="http://127.0.0.1:8123"
                    className="flex-1 rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => void applyVoicePatch({ chatterboxEndpoint: endpointDraft.trim() })}
                    className="rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-3 py-2 text-xs text-cyan-200 hover:bg-cyan-500/25"
                  >
                    Guardar
                  </button>
                </div>
              </label>

              <label className="block space-y-1 text-xs text-slate-400 sm:col-span-2">
                <span>Expressividade Chatterbox ({(state.voiceSettings.ttsExpressiveness ?? 0.5).toFixed(2)})</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={state.voiceSettings.ttsExpressiveness ?? 0.5}
                  onChange={(e) => void applyVoicePatch({ ttsExpressiveness: Number(e.target.value) })}
                  className="w-full accent-cyan-400"
                />
              </label>
            </>
          )}
        </div>

        {/* Toggles */}
        <div className="space-y-2 border-t border-slate-800/70 pt-3 text-xs text-slate-200">
          <label className="flex items-center justify-between gap-3">
            <span>Respostas faladas (independente das respostas escritas)</span>
            <input
              type="checkbox"
              checked={state.voiceSettings.spokenConfirmations}
              onChange={(e) => void applyVoicePatch({ spokenConfirmations: e.target.checked })}
              className="h-4 w-4 accent-cyan-400"
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Escuta contínua (interruptor de segurança sempre disponível)</span>
            <input
              type="checkbox"
              checked={state.voiceSettings.continuousListening}
              onChange={(e) => void applyVoicePatch({ continuousListening: e.target.checked })}
              className="h-4 w-4 accent-cyan-400"
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Forçar modo CPU no STT (Whisper.cpp -ng)</span>
            <input
              type="checkbox"
              checked={Boolean(state.voiceSettings.sttUseCpuFallback)}
              onChange={(e) => void applyVoicePatch({ sttUseCpuFallback: e.target.checked })}
              className="h-4 w-4 accent-cyan-400"
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Forçar modo CPU no TTS (Chatterbox / fallback local)</span>
            <input
              type="checkbox"
              checked={Boolean(state.voiceSettings.ttsUseCpuFallback)}
              onChange={(e) => void applyVoicePatch({ ttsUseCpuFallback: e.target.checked })}
              className="h-4 w-4 accent-cyan-400"
            />
          </label>
          <div className="space-y-1">
            <label className="flex items-center justify-between gap-3">
              <span>Guardar transcrições de voz no histórico local</span>
              <input
                type="checkbox"
                checked={Boolean(state.voiceSettings.persistTranscripts)}
                onChange={(e) => void applyVoicePatch({ persistTranscripts: e.target.checked })}
                className="h-4 w-4 accent-cyan-400"
              />
            </label>
            <p className="text-[10px] text-slate-500">
              Quando desativado, as transcrições e respostas de voz aparecem apenas durante a sessão atual e não são gravadas no histórico em disco nem na memória persistente (os comandos continuam a executar normalmente).
            </p>
          </div>
          <label className="flex items-center justify-between gap-3">
            <span>Permitir microfone remoto a partir de dispositivo emparelhado</span>
            <input
              type="checkbox"
              checked={state.voiceSettings.remoteMicEnabled}
              onChange={(e) => void applyVoicePatch({ remoteMicEnabled: e.target.checked })}
              className="h-4 w-4 accent-cyan-400"
            />
          </label>
          {activeTtsEngine === 'chatterbox-local' && (
            <label className="flex items-center justify-between gap-3">
              <span>Consentimento explícito para clonagem de voz (Chatterbox local)</span>
              <input
                type="checkbox"
                checked={Boolean(state.voiceSettings.voiceCloningConsent)}
                onChange={(e) => void applyVoicePatch({ voiceCloningConsent: e.target.checked })}
                className="h-4 w-4 accent-amber-400"
              />
            </label>
          )}
        </div>

        {/* Quick TTS Test & Audio File Transcription */}
        <div className="grid grid-cols-1 gap-3 border-t border-slate-800/70 pt-3 sm:grid-cols-2">
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-slate-300 flex items-center gap-1.5">
              <Volume2 className="h-3.5 w-3.5 text-sky-300" />
              <span>Testar síntese de voz</span>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={testPhrase}
                onChange={(e) => setTestPhrase(e.target.value)}
                className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-[#06090F] px-2.5 py-1.5 text-xs text-slate-100"
              />
              {isSpeaking ? (
                <button
                  type="button"
                  onClick={() => onStopSpeaking?.()}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500/20 border border-amber-400/40 px-3 py-1.5 text-xs text-amber-200"
                >
                  <VolumeX className="h-3.5 w-3.5" />
                  <span>Parar</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onTestSpeak?.(testPhrase)}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-500/20 border border-sky-400/40 px-3 py-1.5 text-xs text-sky-200"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>Ouvir</span>
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-medium text-slate-300 flex items-center gap-1.5">
              <FileAudio className="h-3.5 w-3.5 text-cyan-300" />
              <span>Transcrever ficheiro de áudio (Whisper.cpp local)</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/wav,audio/webm,audio/ogg,audio/mpeg,audio/mp4,.wav,.webm,.ogg,.mp3,.m4a"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={fileBusy || activeSttEngine !== 'whisper-cpp'}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-cyan-400/50 disabled:opacity-50"
              >
                <FileAudio className="h-3.5 w-3.5" />
                <span>{fileBusy ? 'A transcrever…' : 'Escolher áudio'}</span>
              </button>
              {fileBusy && (
                <button
                  type="button"
                  onClick={() => onCancelTranscription?.()}
                  className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1.5 text-xs text-amber-200"
                >
                  Cancelar
                </button>
              )}
            </div>
            {activeSttEngine !== 'whisper-cpp' && (
              <p className="text-[10px] text-slate-500">
                Selecione &quot;Whisper.cpp Offline&quot; para transcrever ficheiros de áudio localmente (sem FFmpeg).
              </p>
            )}
            {fileTranscript !== null && (
              <p className="rounded border border-slate-800 bg-[#06090F] px-2.5 py-1.5 text-[11px] text-slate-200">
                {fileTranscript}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Unified Offline Voice Model Manager */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Gestor de Modelos de Voz Offline
            </h3>
            <p className="text-[11px] text-slate-400">
              Armazenamento persistente (preservado entre atualizações):{' '}
              <span className="font-mono text-slate-300">{status?.storageDir || 'data/models/voice'}</span>
            </p>
          </div>
        </div>

        <div className="space-y-2.5">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Reconhecimento de Voz (STT · Whisper.cpp / MIT)
          </h4>
          <div className="space-y-2">{sttModels.map(renderModelCard)}</div>
        </div>

        <div className="space-y-2.5 border-t border-slate-800/70 pt-3">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Síntese de Voz (TTS · Piper / Chatterbox Local)
          </h4>
          <div className="space-y-2">{ttsModels.map(renderModelCard)}</div>
        </div>
      </section>
      </>
      )}
    </div>
  );
}
