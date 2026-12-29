import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Info,
  Play,
  Plus,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type { OpenJarvisState } from '../../shared/types';
import {
  DEFAULT_AUDIO_PROCESSING,
  describeActiveAudioEffects,
  hasActiveAudioProcessing,
  sanitizeAudioProcessingConfig,
  type VoiceAudioProcessingConfig,
  type VoiceNoiseType,
} from '../../shared/voiceAudioDsp';
import {
  PIPER_TUGAO_RECOMMENDED_PARAMS,
  getDefaultTtsModelForLanguage,
  type AssessedVoiceModelItem,
  type PiperCapabilities,
  type TtsEngineId,
} from '../../shared/voiceCatalog';
import {
  exportVoiceProfileJson,
  parseImportedVoiceProfileJson,
  type VoiceProfile,
} from '../../shared/voiceProfiles';
import { apiFetch } from '../../utils/apiClient';

export interface VoiceStudioPiperDefaults {
  rate: number;
  ttsVolume: number;
  noiseScale: number;
  noiseWidth: number;
  sentenceSilence: number;
  sampleRate: number | null;
  voiceCode: string | null;
  fromModelConfig: boolean;
}

interface VoiceStudioTabProps {
  state: OpenJarvisState;
  ttsModels: AssessedVoiceModelItem[];
  piperCapabilities: PiperCapabilities | null;
  piperProbeKnown: boolean;
  piperDefaults?: VoiceStudioPiperDefaults;
  onApplyVoicePatch: (patch: Record<string, unknown>) => Promise<void | { ok: boolean; error?: string }>;
  onRefreshState?: () => Promise<void>;
}

interface StudioDraft {
  engineId: TtsEngineId;
  modelId: string;
  speakerId: number | null;
  rate: number;
  noiseScale: number;
  noiseWidth: number;
  sentenceSilence: number;
  audioProcessing: VoiceAudioProcessingConfig;
}

type StudioCategoryKey = 'native' | 'eq' | 'identity' | 'effects' | 'dynamics';

interface SliderRowProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit?: string;
  decimals?: number;
  disabled?: boolean;
  disabledReason?: string;
  hint?: string;
  onChange: (next: number) => void;
}

function clampAndRound(val: number, min: number, max: number, decimals: number): number {
  const clamped = Math.min(max, Math.max(min, val));
  return Number(clamped.toFixed(decimals));
}

function StudioSliderRow({
  id,
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  unit = '',
  decimals = 2,
  disabled = false,
  disabledReason,
  hint,
  onChange,
}: SliderRowProps) {
  const [numericDraft, setNumericDraft] = useState(value.toFixed(decimals));
  const isModified = Math.abs(value - defaultValue) > Math.pow(10, -(decimals + 1));

  useEffect(() => {
    setNumericDraft(value.toFixed(decimals));
  }, [value, decimals]);

  const commitNumeric = (raw: string) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setNumericDraft(value.toFixed(decimals));
      return;
    }
    const next = clampAndRound(parsed, min, max, decimals);
    onChange(next);
    setNumericDraft(next.toFixed(decimals));
  };

  return (
    <div
      className={`rounded-lg border px-3 py-2.5 space-y-1.5 ${
        disabled ? 'border-slate-800/60 bg-[#05070C] opacity-65' : 'border-slate-800 bg-[#06090F]'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`${id}-range`} className="text-[11px] font-medium text-slate-200 truncate">
          {label}
        </label>
        <div className="flex items-center gap-1.5 shrink-0">
          <input
            id={`${id}-number`}
            aria-label={`${label} (valor numérico)`}
            type="number"
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            value={numericDraft}
            onChange={(e) => {
              const raw = e.target.value;
              setNumericDraft(raw);
              const n = Number(raw);
              if (Number.isFinite(n) && n >= min && n <= max) {
                onChange(clampAndRound(n, min, max, decimals));
              }
            }}
            onBlur={(e) => commitNumeric(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitNumeric((e.target as HTMLInputElement).value);
            }}
            className="w-[74px] rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-right font-mono text-[11px] tabular-nums text-cyan-200 focus:border-cyan-400 focus:outline-none disabled:opacity-50"
          />
          {unit && <span className="w-8 font-mono text-[10px] text-slate-400">{unit}</span>}
          <button
            type="button"
            disabled={disabled || !isModified}
            onClick={() => onChange(defaultValue)}
            title={`Repor ${label} (${defaultValue}${unit ? ` ${unit}` : ''})`}
            aria-label={`Repor ${label}`}
            className="rounded border border-slate-700/80 bg-slate-900 p-1 text-slate-400 hover:border-cyan-400/50 hover:text-cyan-200 disabled:opacity-30"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        </div>
      </div>

      <input
        id={`${id}-range`}
        type="range"
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(clampAndRound(Number(e.target.value), min, max, decimals))}
        className="w-full accent-cyan-400 disabled:cursor-not-allowed"
      />

      <div className="flex items-center justify-between gap-2 font-mono text-[10px] tabular-nums text-slate-500">
        <span>
          {min}
          {unit ? ` ${unit}` : ''}
        </span>
        {hint && <span className="font-sans text-slate-400 truncate">{hint}</span>}
        <span>
          {max}
          {unit ? ` ${unit}` : ''}
        </span>
      </div>
      {disabled && disabledReason && (
        <p className="text-[10px] text-amber-300/90">{disabledReason}</p>
      )}
    </div>
  );
}

function GraphicEqVisualizer({
  bands,
  disabled,
}: {
  bands: Array<{ label: string; freq: string; db: number }>;
  disabled: boolean;
}) {
  const width = 420;
  const height = 84;
  const midY = height / 2;
  const stepX = width / (bands.length + 1);
  const points = bands.map((b, i) => {
    const x = stepX * (i + 1);
    const y = midY - (b.db / 12) * (midY - 12);
    return { x, y, ...b };
  });
  const polyline = `0,${midY} ${points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')} ${width},${midY}`;

  return (
    <div className={`rounded-lg border border-slate-800 bg-[#05080F] p-3 ${disabled ? 'opacity-50' : ''}`}>
      <div className="mb-1.5 flex items-center justify-between text-[10px] text-slate-400">
        <span>Curva de Equalização (5 bandas · -12 a +12 dB)</span>
        <span className="font-mono text-slate-500">0 dB linha central</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-20 w-full overflow-visible"
        role="img"
        aria-label="Visualização do equalizador gráfico de 5 bandas"
      >
        <line x1={0} y1={midY} x2={width} y2={midY} stroke="rgba(148,163,184,0.22)" strokeDasharray="3 3" />
        <line x1={0} y1={12} x2={width} y2={12} stroke="rgba(148,163,184,0.1)" />
        <line x1={0} y1={height - 12} x2={width} y2={height - 12} stroke="rgba(148,163,184,0.1)" />
        <polyline
          fill="none"
          stroke={disabled ? '#64748b' : '#22d3ee'}
          strokeWidth={2}
          strokeLinejoin="round"
          points={polyline}
        />
        {points.map((p) => (
          <g key={p.freq}>
            <line
              x1={p.x}
              y1={midY}
              x2={p.x}
              y2={p.y}
              stroke={p.db >= 0 ? 'rgba(34,211,238,0.45)' : 'rgba(245,158,11,0.45)'}
              strokeWidth={6}
              strokeLinecap="round"
            />
            <circle cx={p.x} cy={p.y} r={3.5} fill="#0f172a" stroke="#22d3ee" strokeWidth={1.75} />
            <text
              x={p.x}
              y={height - 1}
              textAnchor="middle"
              fontSize={9}
              fill="rgba(148,163,184,0.85)"
              fontFamily="monospace"
            >
              {p.freq}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function VoiceStudioTab({
  state,
  ttsModels,
  piperCapabilities,
  piperProbeKnown,
  piperDefaults,
  onApplyVoicePatch,
  onRefreshState,
}: VoiceStudioTabProps) {
  const vs = state.voiceSettings;
  const recRate = piperDefaults?.rate ?? PIPER_TUGAO_RECOMMENDED_PARAMS.rate;
  const recNoiseScale = piperDefaults?.noiseScale ?? PIPER_TUGAO_RECOMMENDED_PARAMS.noiseScale;
  const recNoiseWidth = piperDefaults?.noiseWidth ?? PIPER_TUGAO_RECOMMENDED_PARAMS.noiseWidth;
  const recSentenceSilence = piperDefaults?.sentenceSilence ?? PIPER_TUGAO_RECOMMENDED_PARAMS.sentenceSilence;

  const initialEngine = (vs.ttsEngine ?? 'web-speech') as TtsEngineId;
  const initialModel =
    vs.ttsModelId ||
    (initialEngine === 'piper'
      ? getDefaultTtsModelForLanguage(vs.language)
      : initialEngine === 'chatterbox-local'
        ? 'chatterbox-multilingual-local'
        : 'default');

  const [draft, setDraft] = useState<StudioDraft>(() => ({
    engineId: initialEngine,
    modelId: initialModel,
    speakerId: vs.piperSpeakerId ?? null,
    rate: vs.rate ?? recRate,
    noiseScale: vs.piperNoiseScale ?? recNoiseScale,
    noiseWidth: vs.piperNoiseWidth ?? recNoiseWidth,
    sentenceSilence: vs.piperSentenceSilence ?? recSentenceSilence,
    audioProcessing: sanitizeAudioProcessingConfig(
      vs.voiceStudio ?? {
        ...DEFAULT_AUDIO_PROCESSING,
        volume: vs.ttsVolume ?? 1.0,
      }
    ),
  }));

  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>(vs.activeVoiceProfileId || 'preset-natural');
  const [profileNameDraft, setProfileNameDraft] = useState('');
  const [profileDescDraft, setProfileDescDraft] = useState('');
  const [bindEngineModel, setBindEngineModel] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [numSpeakers, setNumSpeakers] = useState(1);
  const [speakerMap, setSpeakerMap] = useState<Record<string, number>>({});

  const [openCategories, setOpenCategories] = useState<Record<StudioCategoryKey, boolean>>({
    native: true,
    eq: true,
    identity: true,
    effects: false,
    dynamics: false,
  });

  const [previewText, setPreviewText] = useState(
    'Bom dia. Esta é uma demonstração do Voice Studio do Jarvis em processamento local.'
  );
  const [previewBusy, setPreviewBusy] = useState<'original' | 'modified' | null>(null);
  const [playingMode, setPlayingMode] = useState<'original' | 'modified' | null>(null);
  const [lastPreviewMeta, setLastPreviewMeta] = useState<{
    mode: 'original' | 'modified';
    durationMs: number;
    dspApplied: boolean;
    engineId: string;
    modelId: string;
  } | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(null);
  const [saving, setSaving] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedProfileId) ?? null,
    [profiles, selectedProfileId]
  );

  const loadProfiles = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/voice/profiles');
      if (!resp.ok) return;
      const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; profiles?: VoiceProfile[] };
      if (json.ok && Array.isArray(json.profiles)) {
        setProfiles(json.profiles);
      }
    } catch {
      // ignore transient offline fetch
    }
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    if (selectedProfile) {
      setProfileNameDraft(selectedProfile.name);
      setProfileDescDraft(selectedProfile.description ?? '');
      setConfirmDelete(false);
    }
  }, [selectedProfile]);

  // Fetch multi-speaker metadata whenever Piper model changes
  useEffect(() => {
    if (draft.engineId !== 'piper' || !draft.modelId || draft.modelId === 'default') {
      setNumSpeakers(1);
      setSpeakerMap({});
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const resp = await apiFetch(`/api/voice/models/${encodeURIComponent(draft.modelId)}/details`);
        if (!resp.ok || cancelled) return;
        const json = (await resp.json().catch(() => ({}))) as {
          details?: { metadata?: { numSpeakers?: number; speakerIdMap?: Record<string, number> } | null } | null;
        };
        if (cancelled) return;
        const n = json.details?.metadata?.numSpeakers ?? 1;
        setNumSpeakers(n);
        setSpeakerMap(json.details?.metadata?.speakerIdMap ?? {});
      } catch {
        if (!cancelled) {
          setNumSpeakers(1);
          setSpeakerMap({});
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [draft.engineId, draft.modelId]);

  const stopPreview = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    const reqId = activeRequestIdRef.current;
    activeRequestIdRef.current = null;
    if (reqId) {
      void apiFetch('/api/voice/tts/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: reqId }),
      }).catch(() => {});
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setPreviewBusy(null);
    setPlayingMode(null);
  }, []);

  useEffect(() => {
    return () => {
      stopPreview();
    };
  }, [stopPreview]);

  const updateDsp = useCallback(
    <K extends keyof VoiceAudioProcessingConfig>(key: K, value: VoiceAudioProcessingConfig[K]) => {
      setDraft((prev) => {
        const nextAudio = sanitizeAudioProcessingConfig({
          ...prev.audioProcessing,
          [key]: value,
          ...(key !== 'enabled' && !prev.audioProcessing.enabled ? { enabled: true } : {}),
        });
        return { ...prev, audioProcessing: nextAudio };
      });
    },
    []
  );

  const loadProfileIntoDraft = useCallback(
    (profile: VoiceProfile) => {
      setSelectedProfileId(profile.id);
      setDraft((prev) => ({
        engineId: profile.ttsEngine ?? prev.engineId,
        modelId:
          profile.modelId ??
          (profile.ttsEngine && profile.ttsEngine !== prev.engineId
            ? profile.ttsEngine === 'piper'
              ? getDefaultTtsModelForLanguage(vs.language)
              : 'default'
            : prev.modelId),
        speakerId: profile.speakerId !== undefined ? profile.speakerId : prev.speakerId,
        rate: profile.rate,
        noiseScale: profile.noiseScale,
        noiseWidth: profile.noiseWidth,
        sentenceSilence: profile.sentenceSilence,
        audioProcessing: sanitizeAudioProcessingConfig({
          ...profile.audioProcessing,
          volume: profile.audioProcessing.volume ?? profile.volume,
        }),
      }));
      setStatusMsg({
        text: `Perfil "${profile.name}" carregado no Voice Studio. Pode pré-escutar ou aplicar globalmente.`,
        tone: 'ok',
      });
    },
    [vs.language]
  );

  const handleResetAll = () => {
    setDraft((prev) => ({
      ...prev,
      speakerId: null,
      rate: recRate,
      noiseScale: recNoiseScale,
      noiseWidth: recNoiseWidth,
      sentenceSilence: recSentenceSilence,
      audioProcessing: { ...DEFAULT_AUDIO_PROCESSING },
    }));
    setStatusMsg({
      text: 'Todos os parâmetros nativos e DSP foram repostos para o estado neutro original.',
      tone: 'ok',
    });
  };

  const handleApplyGlobal = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const clampedTtsVolume = Math.min(1, Math.max(0, draft.audioProcessing.volume));
      const res = await onApplyVoicePatch({
        ttsEngine: draft.engineId,
        ttsModelId: draft.modelId,
        rate: draft.rate,
        ttsVolume: Number(clampedTtsVolume.toFixed(2)),
        piperNoiseScale: draft.noiseScale,
        piperNoiseWidth: draft.noiseWidth,
        piperSentenceSilence: draft.sentenceSilence,
        piperSpeakerId: draft.speakerId,
        activeVoiceProfileId: selectedProfile?.id ?? null,
        voiceStudio: draft.audioProcessing,
      });
      if (res && res.ok === false) {
        setStatusMsg({ text: res.error || 'Não foi possível aplicar ao Jarvis.', tone: 'rose' });
      } else {
        setStatusMsg({
          text: 'Definições do Voice Studio aplicadas ao Jarvis global e persistidas.',
          tone: 'ok',
        });
        await onRefreshState?.();
      }
    } finally {
      setSaving(false);
    }
  };

  const buildProfilePayload = (name: string, description: string) => ({
    name,
    description,
    rate: draft.rate,
    volume: draft.audioProcessing.volume,
    expressiveness: Number(Math.min(1, Math.max(0, (draft.noiseScale - 0.1) / 1.1)).toFixed(2)),
    stability: Number(Math.min(1, Math.max(0, 1 - (draft.noiseWidth - 0.1) / 1.4)).toFixed(2)),
    noiseScale: draft.noiseScale,
    noiseWidth: draft.noiseWidth,
    sentenceSilence: draft.sentenceSilence,
    ...(bindEngineModel
      ? {
          ttsEngine: draft.engineId,
          modelId: draft.modelId,
          speakerId: draft.speakerId,
        }
      : {}),
    audioProcessing: draft.audioProcessing,
  });

  const handleSaveCustomProfile = async () => {
    if (!selectedProfile || selectedProfile.isBuiltin) return;
    const trimmedName = profileNameDraft.trim();
    if (!trimmedName) {
      setStatusMsg({ text: 'Indique um nome válido para o perfil.', tone: 'amber' });
      return;
    }
    setSaving(true);
    setStatusMsg(null);
    try {
      const resp = await apiFetch(`/api/voice/profiles/${encodeURIComponent(selectedProfile.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildProfilePayload(trimmedName, profileDescDraft.trim())),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        profile?: VoiceProfile;
        error?: string;
      };
      if (!resp.ok || !json.ok) {
        setStatusMsg({ text: json.error || 'Falha ao guardar perfil.', tone: 'rose' });
        return;
      }
      await loadProfiles();
      await onRefreshState?.();
      setStatusMsg({ text: `Perfil "${trimmedName}" guardado com sucesso.`, tone: 'ok' });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateOrDuplicate = async (asDuplicate: boolean) => {
    setSaving(true);
    setStatusMsg(null);
    const suggestedName = asDuplicate && selectedProfile
      ? `${selectedProfile.name} (Estúdio)`
      : profileNameDraft.trim() && !selectedProfile?.isBuiltin
        ? `${profileNameDraft.trim()} (Cópia)`
        : 'Perfil Estúdio Personalizado';
    try {
      const resp = await apiFetch('/api/voice/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          buildProfilePayload(
            suggestedName.slice(0, 64),
            profileDescDraft.trim() || 'Perfil personalizado criado no Voice Studio.'
          )
        ),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        profile?: VoiceProfile;
        error?: string;
      };
      if (!resp.ok || !json.ok || !json.profile) {
        setStatusMsg({ text: json.error || 'Falha ao criar perfil.', tone: 'rose' });
        return;
      }
      setSelectedProfileId(json.profile.id);
      await loadProfiles();
      await onRefreshState?.();
      setStatusMsg({ text: `Perfil "${json.profile.name}" criado.`, tone: 'ok' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProfile = async (confirmAgentsInUse = false) => {
    if (!selectedProfile || selectedProfile.isBuiltin) return;
    setSaving(true);
    try {
      const resp = await apiFetch(`/api/voice/profiles/${encodeURIComponent(selectedProfile.id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmAgentsInUse }),
      });
      const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (resp.status === 409) {
        setConfirmDelete(true);
        setStatusMsg({ text: json.error || 'Perfil em utilização por agentes.', tone: 'amber' });
        return;
      }
      if (!resp.ok || !json.ok) {
        setStatusMsg({ text: json.error || 'Falha ao eliminar perfil.', tone: 'rose' });
        return;
      }
      setConfirmDelete(false);
      setSelectedProfileId('preset-natural');
      await loadProfiles();
      await onRefreshState?.();
      setStatusMsg({ text: 'Perfil eliminado.', tone: 'ok' });
    } finally {
      setSaving(false);
    }
  };

  const handleExportProfile = () => {
    const profileToExport: VoiceProfile = selectedProfile
      ? {
          ...selectedProfile,
          ...buildProfilePayload(
            profileNameDraft.trim() || selectedProfile.name,
            profileDescDraft.trim() || selectedProfile.description || ''
          ),
        }
      : {
          id: 'studio-export',
          isBuiltin: false,
          ...buildProfilePayload('Voice Studio Export', 'Exportado do Jarvis Voice Studio'),
          expressiveness: 0.55,
          stability: 0.55,
        };
    const payload = exportVoiceProfileJson(profileToExport);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = profileToExport.name.toLowerCase().replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'voice-profile';
    a.href = url;
    a.download = `${safeName}.jarvis-voice.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatusMsg({ text: `Perfil "${profileToExport.name}" exportado em JSON.`, tone: 'ok' });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rawText = await file.text();
      const parsedJson = JSON.parse(rawText) as unknown;
      const clientCheck = parseImportedVoiceProfileJson(parsedJson);
      if (!clientCheck.ok) {
        setStatusMsg({ text: clientCheck.error, tone: 'rose' });
        return;
      }
      const resp = await apiFetch('/api/voice/profiles/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsedJson),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        profile?: VoiceProfile;
        error?: string;
      };
      if (!resp.ok || !json.ok || !json.profile) {
        setStatusMsg({ text: json.error || 'Falha ao importar perfil.', tone: 'rose' });
        return;
      }
      await loadProfiles();
      loadProfileIntoDraft(json.profile);
      await onRefreshState?.();
      setStatusMsg({ text: `Perfil "${json.profile.name}" importado e carregado no estúdio.`, tone: 'ok' });
    } catch {
      setStatusMsg({ text: 'Ficheiro JSON inválido para perfil vocal.', tone: 'rose' });
    }
  };

  const playPreview = async (mode: 'original' | 'modified') => {
    const phrase = previewText.trim() || 'Olá. Teste de voz do Jarvis Voice Studio.';
    stopPreview();

    if (draft.engineId === 'web-speech') {
      if (!('speechSynthesis' in window)) {
        setStatusMsg({ text: 'Web Speech API indisponível neste ambiente.', tone: 'rose' });
        return;
      }
      const utterance = new SpeechSynthesisUtterance(phrase);
      utterance.lang = vs.language;
      utterance.rate = draft.rate;
      utterance.volume = Math.min(1, Math.max(0, mode === 'modified' ? draft.audioProcessing.volume : 1));
      setPlayingMode(mode);
      utterance.onend = () => setPlayingMode(null);
      utterance.onerror = () => setPlayingMode(null);
      window.speechSynthesis.speak(utterance);
      setStatusMsg({
        text:
          mode === 'modified'
            ? 'Web Speech reproduzido apenas com velocidade/volume nativos. Para DSP WAV completo (EQ, formantes, reverb, eco), selecione Piper, eSpeak ou Chatterbox.'
            : 'Web Speech reproduzido em modo original.',
        tone: 'amber',
      });
      return;
    }

    const requestId = `studio-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const controller = new AbortController();
    abortRef.current = controller;
    activeRequestIdRef.current = requestId;
    setPreviewBusy(mode);
    setStatusMsg(null);

    try {
      const resp = await apiFetch('/api/voice/tts/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId,
          text: phrase,
          engineId: draft.engineId,
          modelId: draft.modelId,
          language: vs.language,
          rate: draft.rate,
          volume: mode === 'modified' ? Math.min(1, draft.audioProcessing.volume) : 1.0,
          noiseScale: draft.noiseScale,
          noiseWidth: draft.noiseWidth,
          sentenceSilence: draft.sentenceSilence,
          speakerId: draft.speakerId ?? undefined,
          audioProcessing:
            mode === 'original'
              ? { ...DEFAULT_AUDIO_PROCESSING, enabled: false }
              : draft.audioProcessing,
        }),
        signal: controller.signal,
      });
      const json = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        mode?: 'audio' | 'renderer';
        mimeType?: string;
        audioBase64?: string;
        durationMs?: number;
        dspApplied?: boolean;
        engineId?: string;
        modelId?: string;
        error?: string;
      };
      if (controller.signal.aborted) return;
      if (!resp.ok || !json.ok || !json.audioBase64) {
        setStatusMsg({ text: json.error || 'Falha na pré-visualização áudio.', tone: 'rose' });
        return;
      }

      const bin = Uint8Array.from(atob(json.audioBase64), (c) => c.charCodeAt(0));
      const blob = new Blob([bin], { type: json.mimeType || 'audio/wav' });
      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      setPlayingMode(mode);
      setLastPreviewMeta({
        mode,
        durationMs: json.durationMs ?? 0,
        dspApplied: Boolean(json.dspApplied),
        engineId: json.engineId ?? draft.engineId,
        modelId: json.modelId ?? draft.modelId,
      });
      audio.onended = () => {
        setPlayingMode(null);
      };
      audio.onerror = () => {
        setPlayingMode(null);
        setStatusMsg({ text: 'Não foi possível reproduzir o WAV gerado.', tone: 'rose' });
      };
      await audio.play();
    } catch (err) {
      if (!controller.signal.aborted) {
        setStatusMsg({
          text: err instanceof Error ? err.message : 'Erro na síntese de pré-visualização.',
          tone: 'rose',
        });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (activeRequestIdRef.current === requestId) activeRequestIdRef.current = null;
      setPreviewBusy(null);
    }
  };

  const toggleCategory = (key: StudioCategoryKey) => {
    setOpenCategories((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const dsp = draft.audioProcessing;
  const activeEffects = useMemo(() => describeActiveAudioEffects(dsp), [dsp]);
  const dspIsActive = useMemo(() => hasActiveAudioProcessing(dsp), [dsp]);

  const compatibleModels = useMemo(
    () => ttsModels.filter((m) => m.engineId === draft.engineId),
    [ttsModels, draft.engineId]
  );

  const isPiper = draft.engineId === 'piper';
  const sentenceSilenceSupported = !isPiper || !piperProbeKnown || Boolean(piperCapabilities?.sentenceSilenceFlag);
  const speakerSupported = isPiper && numSpeakers > 1 && (!piperProbeKnown || Boolean(piperCapabilities?.speakerFlag));

  const studioPresets = useMemo(
    () => profiles.filter((p) => p.isBuiltin && p.studioCategory === 'studio'),
    [profiles]
  );
  const classicPresets = useMemo(
    () => profiles.filter((p) => p.isBuiltin && p.studioCategory !== 'studio'),
    [profiles]
  );
  const customProfiles = useMemo(
    () => profiles.filter((p) => !p.isBuiltin),
    [profiles]
  );

  const lengthScale = Number((1 / Math.min(2.0, Math.max(0.5, draft.rate || 1.15))).toFixed(2));
  const speakerEntries = Object.entries(speakerMap);

  return (
    <div className="space-y-4">
      {/* Studio Header, Presets & Profile Actions */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Sliders className="h-4 w-4 text-cyan-400" />
              <span>Voice Studio · Personalização Avançada &amp; DSP Offline</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Separação explícita entre parâmetros nativos do Piper e processamento pós-síntese PCM16 WAV (sem FFmpeg nem Python).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleResetAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:border-amber-400/50 hover:text-amber-200"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Repor tudo</span>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleApplyGlobal()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>Aplicar ao Jarvis</span>
            </button>
          </div>
        </div>

        {/* Active Effects Indicator */}
        <div className="rounded-lg border border-slate-800 bg-[#06090F] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Sparkles className={`h-3.5 w-3.5 shrink-0 ${dspIsActive ? 'text-cyan-400' : 'text-slate-500'}`} />
            <span className="font-medium text-slate-300">Efeitos DSP ativos:</span>
            {activeEffects.length > 0 ? (
              <span className="font-mono text-[11px] text-cyan-200">
                {activeEffects.join(' · ')}
              </span>
            ) : (
              <span className="text-[11px] text-slate-500">
                Bypass ativo (áudio nativo limpo bit-exato)
              </span>
            )}
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={dsp.enabled}
              onChange={(e) => updateDsp('enabled', e.target.checked)}
              className="accent-cyan-400"
            />
            <span>DSP Ativo</span>
          </label>
        </div>

        {statusMsg && (
          <div
            role="status"
            className={`rounded-lg border px-3 py-2 text-xs ${
              statusMsg.tone === 'ok'
                ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200'
                : statusMsg.tone === 'amber'
                  ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                  : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            {statusMsg.text}
          </div>
        )}

        {/* Engine, Model & Profile Loader */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className="block space-y-1 text-xs text-slate-400">
            <span>Motor TTS no Estúdio</span>
            <select
              aria-label="Motor TTS no Estúdio"
              value={draft.engineId}
              onChange={(e) => {
                const nextEngine = e.target.value as TtsEngineId;
                const nextModel =
                  nextEngine === 'piper'
                    ? getDefaultTtsModelForLanguage(vs.language)
                    : nextEngine === 'chatterbox-local'
                      ? 'chatterbox-multilingual-local'
                      : 'default';
                setDraft((prev) => ({
                  ...prev,
                  engineId: nextEngine,
                  modelId: nextModel,
                  speakerId: null,
                }));
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <option value="piper">Piper Neural TTS</option>
              <option value="espeak">eSpeak-NG CPU</option>
              <option value="chatterbox-local">Chatterbox Local</option>
              <option value="web-speech">Web Speech API (Sem DSP WAV)</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Modelo / Voz</span>
            <select
              aria-label="Modelo TTS no Estúdio"
              value={draft.modelId}
              disabled={draft.engineId === 'web-speech' || draft.engineId === 'espeak'}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, modelId: e.target.value, speakerId: null }))
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 disabled:opacity-50"
            >
              {compatibleModels.length > 0 ? (
                compatibleModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.installed ? 'instalado' : 'não instalado'})
                  </option>
                ))
              ) : (
                <option value="default">Padrão do motor</option>
              )}
            </select>
          </label>

          <label className="block space-y-1 text-xs text-slate-400">
            <span>Carregar Preset / Perfil</span>
            <select
              aria-label="Carregar Preset ou Perfil"
              value={selectedProfileId}
              onChange={(e) => {
                const found = profiles.find((p) => p.id === e.target.value);
                if (found) loadProfileIntoDraft(found);
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
            >
              <optgroup label="Presets Voice Studio">
                {studioPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
              {classicPresets.length > 0 && (
                <optgroup label="Presets Clássicos">
                  {classicPresets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {customProfiles.length > 0 && (
                <optgroup label="Perfis Personalizados">
                  {customProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
        </div>

        {/* Quick Studio Preset Buttons */}
        <div className="flex flex-wrap gap-1.5">
          {studioPresets.map((preset) => {
            const active = selectedProfileId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => loadProfileIntoDraft(preset)}
                title={preset.description}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                  active
                    ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-100'
                    : 'border-slate-800 bg-[#06090F] text-slate-300 hover:border-slate-700 hover:text-slate-100'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>

        {/* Profile Save / Rename / Duplicate / Export / Import / Delete */}
        <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3.5 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Nome do Perfil {selectedProfile?.isBuiltin ? '(duplique para editar/renomear)' : ''}</span>
              <input
                type="text"
                value={profileNameDraft}
                disabled={Boolean(selectedProfile?.isBuiltin)}
                onChange={(e) => setProfileNameDraft(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 disabled:opacity-60"
              />
            </label>
            <label className="block space-y-1 text-xs text-slate-400">
              <span>Descrição</span>
              <input
                type="text"
                value={profileDescDraft}
                disabled={Boolean(selectedProfile?.isBuiltin)}
                onChange={(e) => setProfileDescDraft(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 disabled:opacity-60"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={bindEngineModel}
                onChange={(e) => setBindEngineModel(e.target.checked)}
                className="accent-cyan-400"
              />
              <span>Associar motor, modelo e speaker ID atuais ao guardar perfil</span>
            </label>

            <div className="flex flex-wrap items-center gap-1.5">
              {!selectedProfile?.isBuiltin && selectedProfile && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveCustomProfile()}
                  className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <Save className="h-3 w-3" />
                  <span>Guardar / Renomear</span>
                </button>
              )}
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleCreateOrDuplicate(false)}
                className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                <span>Guardar como Novo</span>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleCreateOrDuplicate(true)}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50"
              >
                <Copy className="h-3 w-3" />
                <span>Duplicar</span>
              </button>
              <button
                type="button"
                onClick={handleExportProfile}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50"
              >
                <Download className="h-3 w-3" />
                <span>Exportar JSON</span>
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleImportFile(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-400/50"
              >
                <Upload className="h-3 w-3" />
                <span>Importar JSON</span>
              </button>
              {!selectedProfile?.isBuiltin && selectedProfile && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Eliminar</span>
                </button>
              )}
            </div>
          </div>

          {confirmDelete && selectedProfile && !selectedProfile.isBuiltin && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-100">
              <span>
                Confirmar eliminação de <strong>{selectedProfile.name}</strong>?
              </span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleDeleteProfile(true)}
                  className="rounded bg-rose-500 px-2.5 py-1 text-[11px] font-semibold text-white"
                >
                  Confirmar
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded border border-slate-600 px-2.5 py-1 text-[11px]"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Preview & Original vs Modified A/B Compare */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Pré-visualização &amp; Comparação Original vs Modificada
          </h4>
          {lastPreviewMeta && (
            <span className="font-mono text-[11px] text-slate-400">
              Último teste: {lastPreviewMeta.mode === 'original' ? 'Original' : 'Modificada'} ·{' '}
              {lastPreviewMeta.dspApplied ? 'DSP ativo' : 'Sem DSP'} · {lastPreviewMeta.durationMs} ms
            </span>
          )}
        </div>

        <textarea
          rows={2}
          aria-label="Texto de pré-visualização da voz"
          value={previewText}
          onChange={(e) => setPreviewText(e.target.value)}
          className="w-full rounded-lg border border-slate-700 bg-[#06090F] px-3 py-2 text-xs text-slate-100"
        />

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={previewBusy !== null}
            onClick={() => void playPreview('original')}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              playingMode === 'original'
                ? 'border-amber-400/60 bg-amber-500/20 text-amber-100'
                : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500'
            } disabled:opacity-50`}
          >
            <Play className="h-3.5 w-3.5" />
            <span>{previewBusy === 'original' ? 'A sintetizar…' : 'Ouvir Original'}</span>
          </button>

          <button
            type="button"
            disabled={previewBusy !== null}
            onClick={() => void playPreview('modified')}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              playingMode === 'modified'
                ? 'border-cyan-400/70 bg-cyan-500/25 text-cyan-100'
                : 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25'
            } disabled:opacity-50`}
          >
            <Play className="h-3.5 w-3.5" />
            <span>{previewBusy === 'modified' ? 'A sintetizar…' : 'Ouvir Modificada'}</span>
          </button>

          <button
            type="button"
            disabled={previewBusy !== null}
            onClick={() =>
              void playPreview(lastPreviewMeta?.mode === 'modified' ? 'original' : 'modified')
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#06090F] px-3 py-1.5 text-xs text-slate-200 hover:border-cyan-400/50 disabled:opacity-50"
          >
            <span>
              Alternar A/B ({lastPreviewMeta?.mode === 'modified' ? 'Passar para Original' : 'Passar para Modificada'})
            </span>
          </button>

          <button
            type="button"
            onClick={stopPreview}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:border-rose-400/50 hover:text-rose-200"
          >
            <Square className="h-3 w-3" />
            <span>Cancelar / Parar</span>
          </button>
        </div>
      </section>

      {/* Category 1: Native Piper Parameters */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] overflow-hidden">
        <button
          type="button"
          aria-expanded={openCategories.native}
          onClick={() => toggleCategory('native')}
          className="w-full flex items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-slate-900/40"
        >
          <div>
            <div className="text-xs font-semibold text-slate-100">
              1. Parâmetros Nativos do Piper (Motor TTS)
            </div>
            <div className="text-[11px] text-slate-400">
              Controlos executados diretamente pelo binário Piper antes da geração do WAV.
            </div>
          </div>
          {openCategories.native ? (
            <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
          )}
        </button>

        {openCategories.native && (
          <div className="border-t border-slate-800/80 p-5 space-y-3">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <StudioSliderRow
                id="studio-rate"
                label="Velocidade / Length Scale"
                value={draft.rate}
                min={0.5}
                max={2.0}
                step={0.05}
                defaultValue={recRate}
                unit="×"
                decimals={2}
                hint={`length_scale = ${lengthScale.toFixed(2)}`}
                onChange={(v) => setDraft((prev) => ({ ...prev, rate: v }))}
              />
              <StudioSliderRow
                id="studio-noise-scale"
                label="Noise Scale (variação acústica)"
                value={draft.noiseScale}
                min={0.1}
                max={1.2}
                step={0.01}
                defaultValue={recNoiseScale}
                decimals={3}
                disabled={!isPiper || (piperProbeKnown && !piperCapabilities?.noiseScaleFlag)}
                disabledReason={
                  !isPiper
                    ? 'Disponível apenas no motor Piper.'
                    : 'Flag --noise_scale não detetada nesta CLI Piper.'
                }
                onChange={(v) => setDraft((prev) => ({ ...prev, noiseScale: v }))}
              />
              <StudioSliderRow
                id="studio-noise-width"
                label="Noise W (variação temporal / duração)"
                value={draft.noiseWidth}
                min={0.1}
                max={1.5}
                step={0.01}
                defaultValue={recNoiseWidth}
                decimals={3}
                disabled={!isPiper || (piperProbeKnown && !piperCapabilities?.noiseWidthFlag)}
                disabledReason={
                  !isPiper
                    ? 'Disponível apenas no motor Piper.'
                    : 'Flag --noise_w não detetada nesta CLI Piper.'
                }
                onChange={(v) => setDraft((prev) => ({ ...prev, noiseWidth: v }))}
              />
              <StudioSliderRow
                id="studio-sentence-silence"
                label="Sentence Silence (Nativo CLI)"
                value={draft.sentenceSilence}
                min={0}
                max={1.5}
                step={0.05}
                defaultValue={recSentenceSilence}
                unit="s"
                decimals={2}
                disabled={!sentenceSilenceSupported}
                disabledReason={
                  !isPiper
                    ? 'Disponível apenas no Piper legado com suporte nativo.'
                    : 'A CLI Piper C++ 1.9.3 (piper_exe.exe) não expõe --sentence_silence. Utilize as pausas DSP na secção Dinâmica & Comportamento.'
                }
                onChange={(v) => setDraft((prev) => ({ ...prev, sentenceSilence: v }))}
              />
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#06090F] px-3 py-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-[11px] font-medium text-slate-200">
                  Speaker ID (Multi-orador nativo)
                </div>
                <div className="text-[10px] text-slate-400">
                  {speakerSupported
                    ? `Modelo com ${numSpeakers} oradores disponíveis (--speaker).`
                    : isPiper
                      ? `O modelo atual (${draft.modelId}) possui apenas 1 orador.`
                      : 'Disponível apenas para modelos multi-orador Piper.'}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {speakerEntries.length > 0 ? (
                  <select
                    aria-label="Speaker ID nativo"
                    disabled={!speakerSupported}
                    value={draft.speakerId ?? ''}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        speakerId: e.target.value === '' ? null : Number(e.target.value),
                      }))
                    }
                    className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100 disabled:opacity-50"
                  >
                    <option value="">Predefinido (0)</option>
                    {speakerEntries.map(([spkName, spkId]) => (
                      <option key={spkId} value={spkId}>
                        #{spkId} · {spkName}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    aria-label="Speaker ID numérico"
                    type="number"
                    min={0}
                    max={Math.max(0, numSpeakers - 1)}
                    disabled={!speakerSupported}
                    value={draft.speakerId ?? 0}
                    onChange={(e) => {
                      const n = Math.trunc(Number(e.target.value));
                      setDraft((prev) => ({
                        ...prev,
                        speakerId: Number.isFinite(n) ? Math.max(0, Math.min(numSpeakers - 1, n)) : 0,
                      }));
                    }}
                    className="w-20 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-right font-mono text-xs text-slate-100 disabled:opacity-50"
                  />
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Category 2: Graphic EQ & Tonality (DSP) */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] overflow-hidden">
        <button
          type="button"
          aria-expanded={openCategories.eq}
          onClick={() => toggleCategory('eq')}
          className="w-full flex items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-slate-900/40"
        >
          <div>
            <div className="text-xs font-semibold text-slate-100">
              2. Equalizador Gráfico &amp; Tonalidade (DSP WAV)
            </div>
            <div className="text-[11px] text-slate-400">
              Equalizador de 5 bandas, presença, brilho, calor e filtros passa-alto / passa-baixo individuais.
            </div>
          </div>
          {openCategories.eq ? (
            <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
          )}
        </button>

        {openCategories.eq && (
          <div className="border-t border-slate-800/80 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dsp.eqEnabled}
                  onChange={(e) => updateDsp('eqEnabled', e.target.checked)}
                  className="accent-cyan-400"
                />
                <span>Ativar secção de Equalização &amp; Tonalidade</span>
              </label>
              <button
                type="button"
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    audioProcessing: sanitizeAudioProcessingConfig({
                      ...prev.audioProcessing,
                      lowGainDb: 0,
                      highGainDb: 0,
                      bassGainDb: 0,
                      lowMidGainDb: 0,
                      midGainDb: 0,
                      highMidGainDb: 0,
                      trebleGainDb: 0,
                      presenceDb: 0,
                      brightnessDb: 0,
                      warmthDb: 0,
                      highPassEnabled: false,
                      highPassHz: 85,
                      lowPassEnabled: false,
                      lowPassHz: 7500,
                    }),
                  }))
                }
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:border-cyan-400/50"
              >
                <RotateCcw className="h-3 w-3" /> Repor EQ
              </button>
            </div>

            <GraphicEqVisualizer
              disabled={!dsp.enabled || !dsp.eqEnabled}
              bands={[
                { label: 'Bass', freq: '90 Hz', db: dsp.bassGainDb },
                { label: 'Low Mid', freq: '280 Hz', db: dsp.lowMidGainDb },
                { label: 'Mid', freq: '1 kHz', db: dsp.midGainDb },
                { label: 'High Mid', freq: '3.5 kHz', db: dsp.highMidGainDb },
                { label: 'Treble', freq: '8 kHz', db: dsp.trebleGainDb },
              ]}
            />

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              <StudioSliderRow
                id="dsp-bass"
                label="Bass (90 Hz)"
                value={dsp.bassGainDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                disabled={!dsp.eqEnabled}
                onChange={(v) => updateDsp('bassGainDb', v)}
              />
              <StudioSliderRow
                id="dsp-low-mid"
                label="Low Mid (280 Hz)"
                value={dsp.lowMidGainDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                disabled={!dsp.eqEnabled}
                onChange={(v) => updateDsp('lowMidGainDb', v)}
              />
              <StudioSliderRow
                id="dsp-mid"
                label="Mid (1 kHz)"
                value={dsp.midGainDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                disabled={!dsp.eqEnabled}
                onChange={(v) => updateDsp('midGainDb', v)}
              />
              <StudioSliderRow
                id="dsp-high-mid"
                label="High Mid (3.5 kHz)"
                value={dsp.highMidGainDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                disabled={!dsp.eqEnabled}
                onChange={(v) => updateDsp('highMidGainDb', v)}
              />
              <StudioSliderRow
                id="dsp-treble"
                label="Treble (8 kHz)"
                value={dsp.trebleGainDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                disabled={!dsp.eqEnabled}
                onChange={(v) => updateDsp('trebleGainDb', v)}
              />
              <StudioSliderRow
                id="dsp-presence"
                label="Presence (4.5 kHz)"
                value={dsp.presenceDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                disabled={!dsp.eqEnabled}
                onChange={(v) => updateDsp('presenceDb', v)}
              />
              <StudioSliderRow
                id="dsp-brightness"
                label="Brightness / Ar (6.5 kHz)"
                value={dsp.brightnessDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                disabled={!dsp.eqEnabled}
                onChange={(v) => updateDsp('brightnessDb', v)}
              />
              <StudioSliderRow
                id="dsp-warmth"
                label="Warmth (180 Hz)"
                value={dsp.warmthDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                disabled={!dsp.eqEnabled}
                onChange={(v) => updateDsp('warmthDb', v)}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!dsp.eqEnabled}
                    checked={dsp.highPassEnabled}
                    onChange={(e) => updateDsp('highPassEnabled', e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>High-pass Filter (corte de sub-graves)</span>
                </label>
                <StudioSliderRow
                  id="dsp-hpf"
                  label="Frequência HPF"
                  value={dsp.highPassHz}
                  min={20}
                  max={500}
                  step={5}
                  defaultValue={85}
                  unit="Hz"
                  decimals={0}
                  disabled={!dsp.eqEnabled || !dsp.highPassEnabled}
                  onChange={(v) => updateDsp('highPassHz', v)}
                />
              </div>

              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!dsp.eqEnabled}
                    checked={dsp.lowPassEnabled}
                    onChange={(e) => updateDsp('lowPassEnabled', e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Low-pass Filter (suavizar agudos)</span>
                </label>
                <StudioSliderRow
                  id="dsp-lpf"
                  label="Frequência LPF"
                  value={dsp.lowPassHz}
                  min={1000}
                  max={12000}
                  step={100}
                  defaultValue={7500}
                  unit="Hz"
                  decimals={0}
                  disabled={!dsp.eqEnabled || !dsp.lowPassEnabled}
                  onChange={(v) => updateDsp('lowPassHz', v)}
                />
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Category 3: Vocal Identity (DSP) */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] overflow-hidden">
        <button
          type="button"
          aria-expanded={openCategories.identity}
          onClick={() => toggleCategory('identity')}
          className="w-full flex items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-slate-900/40"
        >
          <div>
            <div className="text-xs font-semibold text-slate-100">
              3. Identidade Vocal (DSP WAV · Pitch &amp; Formantes Independentes)
            </div>
            <div className="text-[11px] text-slate-400">
              Pitch WSOLA, deslocação espectral de formantes cepstrais, profundidade, calor, presença e clareza.
            </div>
          </div>
          {openCategories.identity ? (
            <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
          )}
        </button>

        {openCategories.identity && (
          <div className="border-t border-slate-800/80 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={dsp.vocalIdentityEnabled}
                  onChange={(e) => updateDsp('vocalIdentityEnabled', e.target.checked)}
                  className="accent-cyan-400"
                />
                <span>Ativar secção de Identidade Vocal</span>
              </label>
              <span className="text-[10px] text-slate-400">
                Formant Shift usa envelope cepstral FFT independente do Pitch Shift.
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              <StudioSliderRow
                id="dsp-pitch"
                label="Pitch Shift (WSOLA)"
                value={dsp.pitchSemitones}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="st"
                decimals={1}
                disabled={!dsp.vocalIdentityEnabled}
                hint="Preserva duração"
                onChange={(v) => updateDsp('pitchSemitones', v)}
              />
              <StudioSliderRow
                id="dsp-formant"
                label="Formant Shift (Envelope)"
                value={dsp.formantShiftSemitones}
                min={-6}
                max={6}
                step={0.25}
                defaultValue={0}
                unit="st"
                decimals={2}
                disabled={!dsp.vocalIdentityEnabled}
                hint="Independente do pitch"
                onChange={(v) => updateDsp('formantShiftSemitones', v)}
              />
              <StudioSliderRow
                id="dsp-voice-depth"
                label="Voice Depth (ressonância peito)"
                value={Number((dsp.voiceDepth * 100).toFixed(0))}
                min={0}
                max={100}
                step={5}
                defaultValue={0}
                unit="%"
                decimals={0}
                disabled={!dsp.vocalIdentityEnabled}
                onChange={(v) => updateDsp('voiceDepth', Number((v / 100).toFixed(2)))}
              />
              <StudioSliderRow
                id="dsp-vocal-brightness"
                label="Vocal Brightness"
                value={dsp.vocalBrightness}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                disabled={!dsp.vocalIdentityEnabled}
                onChange={(v) => updateDsp('vocalBrightness', v)}
              />
              <StudioSliderRow
                id="dsp-vocal-warmth"
                label="Vocal Warmth"
                value={Number((dsp.vocalWarmth * 100).toFixed(0))}
                min={0}
                max={100}
                step={5}
                defaultValue={0}
                unit="%"
                decimals={0}
                disabled={!dsp.vocalIdentityEnabled}
                onChange={(v) => updateDsp('vocalWarmth', Number((v / 100).toFixed(2)))}
              />
              <StudioSliderRow
                id="dsp-vocal-presence"
                label="Vocal Presence"
                value={Number((dsp.vocalPresence * 100).toFixed(0))}
                min={0}
                max={100}
                step={5}
                defaultValue={0}
                unit="%"
                decimals={0}
                disabled={!dsp.vocalIdentityEnabled}
                onChange={(v) => updateDsp('vocalPresence', Number((v / 100).toFixed(2)))}
              />
              <StudioSliderRow
                id="dsp-vocal-clarity"
                label="Vocal Clarity"
                value={Number((dsp.vocalClarity * 100).toFixed(0))}
                min={0}
                max={100}
                step={5}
                defaultValue={0}
                unit="%"
                decimals={0}
                disabled={!dsp.vocalIdentityEnabled}
                onChange={(v) => updateDsp('vocalClarity', Number((v / 100).toFixed(2)))}
              />
            </div>
          </div>
        )}
      </section>

      {/* Category 4: Audio Effects (DSP) */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] overflow-hidden">
        <button
          type="button"
          aria-expanded={openCategories.effects}
          onClick={() => toggleCategory('effects')}
          className="w-full flex items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-slate-900/40"
        >
          <div>
            <div className="text-xs font-semibold text-slate-100">
              4. Efeitos de Áudio (DSP WAV · Ativação Individual)
            </div>
            <div className="text-[11px] text-slate-400">
              Ruído (branco/rosa/castanho), Reverb, Eco, Distorção, Saturação, Compressão, Limiter, Robótico, Stereo e Dry/Wet.
            </div>
          </div>
          {openCategories.effects ? (
            <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
          )}
        </button>

        {openCategories.effects && (
          <div className="border-t border-slate-800/80 p-5 space-y-4">
            <StudioSliderRow
              id="dsp-dry-wet"
              label="Mistura Global Dry / Wet"
              value={Number((dsp.dryWet * 100).toFixed(0))}
              min={0}
              max={100}
              step={5}
              defaultValue={100}
              unit="%"
              decimals={0}
              hint="0% = sinal seco original · 100% = processado"
              onChange={(v) => updateDsp('dryWet', Number((v / 100).toFixed(2)))}
            />

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {/* Background Noise */}
              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dsp.noiseEnabled}
                      onChange={(e) => updateDsp('noiseEnabled', e.target.checked)}
                      className="accent-cyan-400"
                    />
                    <span>Background Noise</span>
                  </label>
                  <select
                    aria-label="Tipo de ruído de fundo"
                    disabled={!dsp.noiseEnabled}
                    value={dsp.noiseType}
                    onChange={(e) => updateDsp('noiseType', e.target.value as VoiceNoiseType)}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100 disabled:opacity-50"
                  >
                    <option value="white">White (Branco)</option>
                    <option value="pink">Pink (Rosa)</option>
                    <option value="brown">Brown (Castanho)</option>
                  </select>
                </div>
                <StudioSliderRow
                  id="dsp-noise-mix"
                  label="Noise Mix"
                  value={Number((dsp.noiseMix * 100).toFixed(1))}
                  min={0}
                  max={50}
                  step={0.5}
                  defaultValue={3}
                  unit="%"
                  decimals={1}
                  disabled={!dsp.noiseEnabled}
                  onChange={(v) => updateDsp('noiseMix', Number((v / 100).toFixed(3)))}
                />
              </div>

              {/* Reverb */}
              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dsp.reverbEnabled}
                    onChange={(e) => updateDsp('reverbEnabled', e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Reverb (Schroeder / Sala)</span>
                </label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <StudioSliderRow
                    id="dsp-reverb-mix"
                    label="Reverb Mix"
                    value={Number((dsp.reverbMix * 100).toFixed(0))}
                    min={0}
                    max={100}
                    step={5}
                    defaultValue={22}
                    unit="%"
                    decimals={0}
                    disabled={!dsp.reverbEnabled}
                    onChange={(v) => updateDsp('reverbMix', Number((v / 100).toFixed(2)))}
                  />
                  <StudioSliderRow
                    id="dsp-room-size"
                    label="Room Size"
                    value={Number((dsp.roomSize * 100).toFixed(0))}
                    min={0}
                    max={100}
                    step={5}
                    defaultValue={45}
                    unit="%"
                    decimals={0}
                    disabled={!dsp.reverbEnabled}
                    onChange={(v) => updateDsp('roomSize', Number((v / 100).toFixed(2)))}
                  />
                </div>
              </div>

              {/* Echo */}
              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2 md:col-span-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dsp.echoEnabled}
                    onChange={(e) => updateDsp('echoEnabled', e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Echo / Delay</span>
                </label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <StudioSliderRow
                    id="dsp-echo-mix"
                    label="Echo Mix"
                    value={Number((dsp.echoMix * 100).toFixed(0))}
                    min={0}
                    max={100}
                    step={5}
                    defaultValue={20}
                    unit="%"
                    decimals={0}
                    disabled={!dsp.echoEnabled}
                    onChange={(v) => updateDsp('echoMix', Number((v / 100).toFixed(2)))}
                  />
                  <StudioSliderRow
                    id="dsp-echo-delay"
                    label="Delay"
                    value={dsp.echoDelayMs}
                    min={20}
                    max={600}
                    step={10}
                    defaultValue={180}
                    unit="ms"
                    decimals={0}
                    disabled={!dsp.echoEnabled}
                    onChange={(v) => updateDsp('echoDelayMs', v)}
                  />
                  <StudioSliderRow
                    id="dsp-echo-feedback"
                    label="Feedback"
                    value={Number((dsp.echoFeedback * 100).toFixed(0))}
                    min={0}
                    max={65}
                    step={5}
                    defaultValue={28}
                    unit="%"
                    decimals={0}
                    disabled={!dsp.echoEnabled}
                    onChange={(v) => updateDsp('echoFeedback', Number((v / 100).toFixed(2)))}
                  />
                </div>
              </div>

              {/* Distortion & Saturation */}
              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dsp.distortionEnabled}
                    onChange={(e) => updateDsp('distortionEnabled', e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Distortion (Overdrive)</span>
                </label>
                <StudioSliderRow
                  id="dsp-distortion"
                  label="Distortion Amount"
                  value={Number((dsp.distortionAmount * 100).toFixed(0))}
                  min={0}
                  max={100}
                  step={5}
                  defaultValue={0}
                  unit="%"
                  decimals={0}
                  disabled={!dsp.distortionEnabled}
                  onChange={(v) => updateDsp('distortionAmount', Number((v / 100).toFixed(2)))}
                />
              </div>

              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dsp.saturationEnabled}
                    onChange={(e) => updateDsp('saturationEnabled', e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Saturation (Tubo / Fita)</span>
                </label>
                <StudioSliderRow
                  id="dsp-saturation"
                  label="Saturation Amount"
                  value={Number((dsp.saturationAmount * 100).toFixed(0))}
                  min={0}
                  max={100}
                  step={5}
                  defaultValue={0}
                  unit="%"
                  decimals={0}
                  disabled={!dsp.saturationEnabled}
                  onChange={(v) => updateDsp('saturationAmount', Number((v / 100).toFixed(2)))}
                />
              </div>

              {/* Compression & Limiter */}
              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dsp.compressionEnabled}
                      onChange={(e) => updateDsp('compressionEnabled', e.target.checked)}
                      className="accent-cyan-400"
                    />
                    <span>Compression</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dsp.limiterEnabled}
                      onChange={(e) => updateDsp('limiterEnabled', e.target.checked)}
                      className="accent-cyan-400"
                    />
                    <span>Peak Limiter</span>
                  </label>
                </div>
                <StudioSliderRow
                  id="dsp-compression"
                  label="Compression Amount"
                  value={Number((dsp.compressionAmount * 100).toFixed(0))}
                  min={0}
                  max={100}
                  step={5}
                  defaultValue={0}
                  unit="%"
                  decimals={0}
                  disabled={!dsp.compressionEnabled}
                  onChange={(v) => updateDsp('compressionAmount', Number((v / 100).toFixed(2)))}
                />
              </div>

              {/* Robotic & Stereo Width */}
              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dsp.roboticEnabled}
                    onChange={(e) => updateDsp('roboticEnabled', e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Robotic Modulation</span>
                </label>
                <StudioSliderRow
                  id="dsp-robotic"
                  label="Robotic Amount"
                  value={Number((dsp.roboticAmount * 100).toFixed(0))}
                  min={0}
                  max={100}
                  step={5}
                  defaultValue={0}
                  unit="%"
                  decimals={0}
                  disabled={!dsp.roboticEnabled}
                  onChange={(v) => updateDsp('roboticAmount', Number((v / 100).toFixed(2)))}
                />
              </div>

              <div className="rounded-lg border border-slate-800 bg-[#06090F] p-3 space-y-2 md:col-span-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dsp.stereoWidthEnabled}
                    onChange={(e) => updateDsp('stereoWidthEnabled', e.target.checked)}
                    className="accent-cyan-400"
                  />
                  <span>Stereo Width (upmix Mid/Side a partir de WAV mono)</span>
                </label>
                <StudioSliderRow
                  id="dsp-stereo-width"
                  label="Stereo Width"
                  value={Number((dsp.stereoWidth * 100).toFixed(0))}
                  min={0}
                  max={200}
                  step={5}
                  defaultValue={100}
                  unit="%"
                  decimals={0}
                  disabled={!dsp.stereoWidthEnabled}
                  hint="0% = mono · 100% = normal · 200% = amplo"
                  onChange={(v) => updateDsp('stereoWidth', Number((v / 100).toFixed(2)))}
                />
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Category 5: Dynamics & Behavior (DSP) */}
      <section className="rounded-xl border border-slate-800/80 bg-[#0B111C] overflow-hidden">
        <button
          type="button"
          aria-expanded={openCategories.dynamics}
          onClick={() => toggleCategory('dynamics')}
          className="w-full flex items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-slate-900/40"
        >
          <div>
            <div className="text-xs font-semibold text-slate-100">
              5. Dinâmica &amp; Comportamento (DSP WAV)
            </div>
            <div className="text-[11px] text-slate-400">
              Volume de ganho (0–150%), alcance dinâmico, attack/release, loudness e pausas determinísticas.
            </div>
          </div>
          {openCategories.dynamics ? (
            <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
          )}
        </button>

        {openCategories.dynamics && (
          <div className="border-t border-slate-800/80 p-5 space-y-3">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              <StudioSliderRow
                id="dsp-volume"
                label="Volume / Ganho (DSP)"
                value={Number((dsp.volume * 100).toFixed(0))}
                min={0}
                max={150}
                step={5}
                defaultValue={100}
                unit="%"
                decimals={0}
                hint="Protegido por limitador"
                onChange={(v) => updateDsp('volume', Number((v / 100).toFixed(2)))}
              />
              <StudioSliderRow
                id="dsp-dynamic-range"
                label="Dynamic Range"
                value={Number((dsp.dynamicRange * 100).toFixed(0))}
                min={0}
                max={100}
                step={5}
                defaultValue={50}
                unit="%"
                decimals={0}
                hint="50% = neutro"
                onChange={(v) => updateDsp('dynamicRange', Number((v / 100).toFixed(2)))}
              />
              <StudioSliderRow
                id="dsp-loudness"
                label="Loudness Trim"
                value={dsp.loudnessDb}
                min={-12}
                max={12}
                step={0.5}
                defaultValue={0}
                unit="dB"
                decimals={1}
                onChange={(v) => updateDsp('loudnessDb', v)}
              />
              <StudioSliderRow
                id="dsp-attack"
                label="Attack"
                value={dsp.attackMs}
                min={1}
                max={200}
                step={1}
                defaultValue={12}
                unit="ms"
                decimals={0}
                onChange={(v) => updateDsp('attackMs', v)}
              />
              <StudioSliderRow
                id="dsp-release"
                label="Release"
                value={dsp.releaseMs}
                min={20}
                max={1000}
                step={10}
                defaultValue={120}
                unit="ms"
                decimals={0}
                onChange={(v) => updateDsp('releaseMs', v)}
              />
              <StudioSliderRow
                id="dsp-pause-before"
                label="Pause Before Sentence"
                value={dsp.pauseBeforeMs}
                min={0}
                max={1500}
                step={25}
                defaultValue={0}
                unit="ms"
                decimals={0}
                onChange={(v) => updateDsp('pauseBeforeMs', v)}
              />
              <StudioSliderRow
                id="dsp-pause-after"
                label="Pause After Sentence"
                value={dsp.pauseAfterMs}
                min={0}
                max={1500}
                step={25}
                defaultValue={0}
                unit="ms"
                decimals={0}
                onChange={(v) => updateDsp('pauseAfterMs', v)}
              />
              <StudioSliderRow
                id="dsp-pause-inter"
                label="Inter-Sentence Pause (DSP)"
                value={dsp.interSentencePauseMs}
                min={0}
                max={1000}
                step={25}
                defaultValue={0}
                unit="ms"
                decimals={0}
                hint="Estende pausas entre frases no WAV"
                onChange={(v) => updateDsp('interSentencePauseMs', v)}
              />
            </div>

            <p className="flex items-start gap-2 rounded-lg border border-slate-800 bg-[#06090F] px-3 py-2 text-[11px] text-slate-400">
              <Info className="h-4 w-4 shrink-0 mt-0.5 text-slate-400" />
              <span>
                Limitação técnica do motor Piper: o Piper não sintetiza respiração natural nem hesitações emocionais realistas.
                Os controlos de pausa acima inserem e estendem silêncios reais de forma determinística no WAV PCM16.
              </span>
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
