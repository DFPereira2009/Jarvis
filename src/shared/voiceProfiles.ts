import {
  DEFAULT_AUDIO_PROCESSING,
  clampNumber,
  sanitizeAudioProcessingConfig,
  type VoiceAudioProcessingConfig,
} from './voiceAudioDsp';
import type { TtsEngineId, VoiceLanguageCode } from './voiceCatalog';

export type VoiceGender = 'male' | 'female' | 'neutral' | 'unspecified';
export type PiperQualityLevel = 'x_low' | 'low' | 'medium' | 'high';

export interface VoiceProfile {
  id: string;
  name: string;
  description?: string;
  isBuiltin: boolean;
  presetKey?: string;
  studioCategory?: 'studio' | 'classic';
  /** Optional TTS engine association when saving a Voice Studio profile. */
  ttsEngine?: TtsEngineId;
  /** Optional TTS model association when saving a Voice Studio profile. */
  modelId?: string;
  /** Optional multi-speaker Piper speaker ID association. */
  speakerId?: number | null;
  /** Playback speaking rate (0.5..2.0). Mapped to Piper `length_scale = 1 / rate`. */
  rate: number;
  /** Gain multiplier (0..1.5). Applied in DSP and/or renderer playback. */
  volume: number;
  /** High-level expressiveness control (0..1) mapped cleanly with noiseScale/noiseWidth. */
  expressiveness: number;
  /** High-level stability control (0..1; inverse variance hint for UI). */
  stability: number;
  /** Native Piper `noise_scale` (0.1..1.2). NOT pitch or timbre. */
  noiseScale: number;
  /** Native Piper `noise_w_scale` / `noise_w` (0.1..1.5). NOT pitch or timbre. */
  noiseWidth: number;
  /** Native Piper `sentence_silence` seconds (0.0..1.5). */
  sentenceSilence: number;
  /** Offline PCM WAV post-processing (pitch, formant, EQ, effects, dynamics, peak limiter). */
  audioProcessing: VoiceAudioProcessingConfig;
  createdAt?: string;
  updatedAt?: string;
}

export interface AgentVoiceOverrides {
  rate?: number;
  volume?: number;
  expressiveness?: number;
  stability?: number;
  noiseScale?: number;
  noiseWidth?: number;
  sentenceSilence?: number;
  audioProcessing?: Partial<VoiceAudioProcessingConfig>;
}

export interface AgentVoiceConfig {
  agentId: string;
  /** When omitted, inherits global `voiceSettings.ttsEngine`. */
  ttsEngine?: TtsEngineId;
  /** Reference to a shared installed model ID (e.g. `piper-pt-pt-tugao-medium`). */
  modelId?: string;
  /** Multi-speaker Piper speaker ID (0..N-1). */
  speakerId?: number | null;
  language?: VoiceLanguageCode;
  languageVariant?: string;
  /** Reference to a built-in preset or custom `VoiceProfile`. */
  profileId?: string;
  /** Fallback TTS engine if the selected model is unavailable. */
  fallbackEngineId?: TtsEngineId;
  /** Fallback model ID if the selected model is unavailable. */
  fallbackModelId?: string;
  /** Per-agent fine-grained overrides on top of the selected profile. */
  overrides?: AgentVoiceOverrides;
  updatedAt?: string;
}

export const BUILTIN_VOICE_PROFILES: VoiceProfile[] = [
  {
    id: 'preset-natural',
    name: 'Natural',
    description: 'Equilíbrio natural para conversas diárias com velocidade ligeiramente ágil.',
    isBuiltin: true,
    presetKey: 'natural',
    studioCategory: 'studio',
    rate: 1.1,
    volume: 1.0,
    expressiveness: 0.55,
    stability: 0.55,
    noiseScale: 0.667,
    noiseWidth: 0.8,
    sentenceSilence: 0.2,
    audioProcessing: { ...DEFAULT_AUDIO_PROCESSING },
  },
  {
    id: 'preset-calmo',
    name: 'Calmo',
    description: 'Ritmo sereno, pausas maiores e agudos suavizados.',
    isBuiltin: true,
    presetKey: 'calmo',
    rate: 0.95,
    volume: 0.95,
    expressiveness: 0.42,
    stability: 0.68,
    noiseScale: 0.58,
    noiseWidth: 0.72,
    sentenceSilence: 0.35,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      lowGainDb: 1.0,
      highGainDb: -1.0,
      effectPreset: 'subtle_warm',
    },
  },
  {
    id: 'preset-grave',
    name: 'Grave',
    description: 'Tonalidade mais grave (-2.5 st com WSOLA) e ritmo pausado.',
    isBuiltin: true,
    presetKey: 'grave',
    rate: 0.95,
    volume: 1.0,
    expressiveness: 0.38,
    stability: 0.72,
    noiseScale: 0.55,
    noiseWidth: 0.7,
    sentenceSilence: 0.25,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      pitchSemitones: -2.5,
      lowGainDb: 2.5,
      highGainDb: -1.0,
      effectPreset: 'subtle_warm',
    },
  },
  {
    id: 'preset-robotico',
    name: 'Robótico',
    description: 'Modulação robótica controlada mantendo a inteligibilidade da fala.',
    isBuiltin: true,
    presetKey: 'robotico',
    rate: 1.2,
    volume: 0.95,
    expressiveness: 0.2,
    stability: 0.9,
    noiseScale: 0.35,
    noiseWidth: 0.4,
    sentenceSilence: 0.15,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      roboticAmount: 0.42,
      highGainDb: 1.0,
      effectPreset: 'robotic',
    },
  },
  {
    id: 'preset-expressivo',
    name: 'Expressivo',
    description: 'Maior variação prosódica nativa (noise_scale/noise_w mais altos) e ligeiro brilho.',
    isBuiltin: true,
    presetKey: 'expressivo',
    rate: 1.08,
    volume: 1.0,
    expressiveness: 0.82,
    stability: 0.35,
    noiseScale: 0.85,
    noiseWidth: 0.95,
    sentenceSilence: 0.22,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      pitchSemitones: 0.5,
      highGainDb: 1.0,
    },
  },
  {
    id: 'preset-profissional',
    name: 'Profissional',
    description: 'Dicção firme, ritmo claro e estabilidade elevada para trabalho e análise.',
    isBuiltin: true,
    presetKey: 'profissional',
    rate: 1.12,
    volume: 1.0,
    expressiveness: 0.45,
    stability: 0.74,
    noiseScale: 0.52,
    noiseWidth: 0.68,
    sentenceSilence: 0.24,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      lowGainDb: 0.8,
      highGainDb: 0.8,
    },
  },
  {
    id: 'preset-rapido',
    name: 'Rápido',
    description: 'Leitura acelerada com pausas curtas para notificações e resumos.',
    isBuiltin: true,
    presetKey: 'rapido',
    rate: 1.28,
    volume: 1.0,
    expressiveness: 0.48,
    stability: 0.66,
    noiseScale: 0.6,
    noiseWidth: 0.72,
    sentenceSilence: 0.12,
    audioProcessing: { ...DEFAULT_AUDIO_PROCESSING },
  },
  {
    id: 'preset-suave',
    name: 'Suave',
    description: 'Volume moderado, agudos atenuados e cadência acolhedora.',
    isBuiltin: true,
    presetKey: 'suave',
    rate: 1.0,
    volume: 0.85,
    expressiveness: 0.46,
    stability: 0.62,
    noiseScale: 0.62,
    noiseWidth: 0.76,
    sentenceSilence: 0.3,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      volume: 0.85,
      lowGainDb: 1.0,
      highGainDb: -2.0,
      effectPreset: 'soft',
    },
  },
  {
    id: 'preset-autoritario',
    name: 'Autoritário',
    description: 'Presença marcada (-1.8 st), graves reforçados e alta estabilidade.',
    isBuiltin: true,
    presetKey: 'autoritario',
    rate: 0.98,
    volume: 1.0,
    expressiveness: 0.32,
    stability: 0.82,
    noiseScale: 0.48,
    noiseWidth: 0.62,
    sentenceSilence: 0.28,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      pitchSemitones: -1.8,
      lowGainDb: 3.0,
      highGainDb: 0.5,
      effectPreset: 'authoritative',
    },
  },
  // --- Voice Studio Presets ---
  {
    id: 'preset-deep',
    name: 'Deep',
    description: 'Voz profunda com formantes descidos, ressonância de peito e graves reforçados.',
    isBuiltin: true,
    presetKey: 'deep',
    studioCategory: 'studio',
    rate: 0.96,
    volume: 1.0,
    expressiveness: 0.42,
    stability: 0.72,
    noiseScale: 0.56,
    noiseWidth: 0.72,
    sentenceSilence: 0.25,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'deep',
      pitchSemitones: -3.5,
      formantShiftSemitones: -1.8,
      voiceDepth: 0.7,
      bassGainDb: 3.5,
      warmthDb: 2.0,
      compressionEnabled: true,
      compressionAmount: 0.35,
    },
  },
  {
    id: 'preset-dark',
    name: 'Dark',
    description: 'Timbre sombrio com agudos suavizados, filtro passa-baixo e ligeira ambiência.',
    isBuiltin: true,
    presetKey: 'dark',
    studioCategory: 'studio',
    rate: 0.94,
    volume: 1.0,
    expressiveness: 0.38,
    stability: 0.74,
    noiseScale: 0.52,
    noiseWidth: 0.68,
    sentenceSilence: 0.3,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'dark',
      pitchSemitones: -2.2,
      formantShiftSemitones: -2.5,
      voiceDepth: 0.55,
      bassGainDb: 3.0,
      trebleGainDb: -4.0,
      brightnessDb: -3.0,
      lowPassEnabled: true,
      lowPassHz: 4800,
      reverbEnabled: true,
      reverbMix: 0.24,
      roomSize: 0.6,
    },
  },
  {
    id: 'preset-warm',
    name: 'Warm',
    description: 'Calor analógico suave com saturação harmónica subtil e médios equilibrados.',
    isBuiltin: true,
    presetKey: 'warm',
    studioCategory: 'studio',
    rate: 1.04,
    volume: 1.0,
    expressiveness: 0.56,
    stability: 0.6,
    noiseScale: 0.64,
    noiseWidth: 0.78,
    sentenceSilence: 0.24,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'warm',
      vocalWarmth: 0.65,
      warmthDb: 3.5,
      bassGainDb: 1.5,
      highMidGainDb: -1.2,
      saturationEnabled: true,
      saturationAmount: 0.28,
      compressionEnabled: true,
      compressionAmount: 0.3,
    },
  },
  {
    id: 'preset-radio',
    name: 'Radio',
    description: 'Presença de emissão FM com filtro vocal passa-banda, compressão firme e brilho.',
    isBuiltin: true,
    presetKey: 'radio',
    studioCategory: 'studio',
    rate: 1.12,
    volume: 1.0,
    expressiveness: 0.52,
    stability: 0.68,
    noiseScale: 0.62,
    noiseWidth: 0.74,
    sentenceSilence: 0.18,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'radio',
      highPassEnabled: true,
      highPassHz: 180,
      lowPassEnabled: true,
      lowPassHz: 5200,
      lowMidGainDb: -2.5,
      highMidGainDb: 4.5,
      presenceDb: 4.0,
      saturationEnabled: true,
      saturationAmount: 0.35,
      compressionEnabled: true,
      compressionAmount: 0.78,
      attackMs: 5,
      releaseMs: 90,
      loudnessDb: 2.5,
    },
  },
  {
    id: 'preset-studio',
    name: 'Studio',
    description: 'Clareza de estúdio para locução precisa com de-mud e controlo dinâmico limpo.',
    isBuiltin: true,
    presetKey: 'studio',
    studioCategory: 'studio',
    rate: 1.08,
    volume: 1.0,
    expressiveness: 0.5,
    stability: 0.66,
    noiseScale: 0.6,
    noiseWidth: 0.75,
    sentenceSilence: 0.22,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'studio',
      highPassEnabled: true,
      highPassHz: 75,
      vocalClarity: 0.55,
      vocalPresence: 0.45,
      presenceDb: 2.0,
      brightnessDb: 1.5,
      compressionEnabled: true,
      compressionAmount: 0.45,
      loudnessDb: 1.5,
    },
  },
  {
    id: 'preset-cinematic',
    name: 'Cinematic',
    description: 'Locução épica ampla com graves cinematográficos, reverberação de sala e largura stereo.',
    isBuiltin: true,
    presetKey: 'cinematic',
    studioCategory: 'studio',
    rate: 0.94,
    volume: 1.0,
    expressiveness: 0.48,
    stability: 0.68,
    noiseScale: 0.58,
    noiseWidth: 0.76,
    sentenceSilence: 0.32,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'cinematic',
      pitchSemitones: -2.0,
      formantShiftSemitones: -1.2,
      voiceDepth: 0.6,
      bassGainDb: 3.0,
      presenceDb: 2.5,
      reverbEnabled: true,
      reverbMix: 0.32,
      roomSize: 0.75,
      stereoWidthEnabled: true,
      stereoWidth: 1.35,
      compressionEnabled: true,
      compressionAmount: 0.5,
    },
  },
  {
    id: 'preset-robotic',
    name: 'Robotic',
    description: 'Síntese robótica de estúdio com ressonância metálica e eco curto sincronizado.',
    isBuiltin: true,
    presetKey: 'robotic',
    studioCategory: 'studio',
    rate: 1.18,
    volume: 0.98,
    expressiveness: 0.22,
    stability: 0.88,
    noiseScale: 0.35,
    noiseWidth: 0.42,
    sentenceSilence: 0.15,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'robotic',
      roboticEnabled: true,
      roboticAmount: 0.58,
      highPassEnabled: true,
      highPassHz: 160,
      highMidGainDb: 2.5,
      echoEnabled: true,
      echoMix: 0.14,
      echoDelayMs: 42,
      echoFeedback: 0.18,
    },
  },
  {
    id: 'preset-vintage',
    name: 'Vintage',
    description: 'Textura retro passa-banda com saturação de válvula e ruído rosa subtil.',
    isBuiltin: true,
    presetKey: 'vintage',
    studioCategory: 'studio',
    rate: 1.0,
    volume: 0.96,
    expressiveness: 0.5,
    stability: 0.62,
    noiseScale: 0.62,
    noiseWidth: 0.76,
    sentenceSilence: 0.24,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'vintage',
      highPassEnabled: true,
      highPassHz: 260,
      lowPassEnabled: true,
      lowPassHz: 3400,
      midGainDb: 4.0,
      saturationEnabled: true,
      saturationAmount: 0.45,
      noiseEnabled: true,
      noiseType: 'pink',
      noiseMix: 0.045,
      compressionEnabled: true,
      compressionAmount: 0.55,
    },
  },
  {
    id: 'preset-distorted',
    name: 'Distorted',
    description: 'Overdrive agressivo com corte nos graves extremos e proteção de pico no limitador.',
    isBuiltin: true,
    presetKey: 'distorted',
    studioCategory: 'studio',
    rate: 1.08,
    volume: 0.95,
    expressiveness: 0.6,
    stability: 0.5,
    noiseScale: 0.68,
    noiseWidth: 0.8,
    sentenceSilence: 0.18,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'distorted',
      distortionEnabled: true,
      distortionAmount: 0.62,
      highPassEnabled: true,
      highPassHz: 140,
      midGainDb: 3.0,
      compressionEnabled: true,
      compressionAmount: 0.6,
    },
  },
  {
    id: 'preset-whisper-like',
    name: 'Whisper-like',
    description: 'Aproximação DSP suave e arejada (atenuação de graves, ar nos agudos e volume reduzido; não é síntese neural de sussurro real).',
    isBuiltin: true,
    presetKey: 'whisper-like',
    studioCategory: 'studio',
    rate: 0.92,
    volume: 0.78,
    expressiveness: 0.35,
    stability: 0.75,
    noiseScale: 0.55,
    noiseWidth: 0.68,
    sentenceSilence: 0.34,
    audioProcessing: {
      ...DEFAULT_AUDIO_PROCESSING,
      enabled: true,
      effectPreset: 'whisper_like',
      highPassEnabled: true,
      highPassHz: 240,
      bassGainDb: -5.0,
      lowMidGainDb: -3.5,
      highMidGainDb: 3.5,
      trebleGainDb: 4.5,
      brightnessDb: 4.0,
      noiseEnabled: true,
      noiseType: 'pink',
      noiseMix: 0.06,
      compressionEnabled: true,
      compressionAmount: 0.5,
      volume: 0.78,
    },
  },
];

const VOICE_PROFILE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;

export function validateVoiceProfileId(raw: unknown): { ok: true; id: string } | { ok: false; error: string } {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !VOICE_PROFILE_ID_RE.test(value) || value.includes('..')) {
    return { ok: false, error: 'Identificador de perfil vocal inválido.' };
  }
  return { ok: true, id: value };
}

export function isBuiltinVoiceProfile(profileId: string): boolean {
  return BUILTIN_VOICE_PROFILES.some((p) => p.id === profileId);
}

export function getAllVoiceProfiles(customProfiles?: VoiceProfile[] | null): VoiceProfile[] {
  const custom = Array.isArray(customProfiles)
    ? customProfiles.filter((p) => p && !isBuiltinVoiceProfile(p.id))
    : [];
  return [
    ...BUILTIN_VOICE_PROFILES.map((p) => ({
      ...p,
      audioProcessing: { ...p.audioProcessing },
    })),
    ...custom.map((p) => ({
      ...p,
      isBuiltin: false,
      audioProcessing: sanitizeAudioProcessingConfig(p.audioProcessing),
    })),
  ];
}

export function validateVoiceProfileInput(
  raw: unknown,
  options: { requireName?: boolean } = { requireName: true }
): { ok: true; value: Partial<VoiceProfile> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Dados do perfil vocal inválidos.' };
  }
  const obj = raw as Record<string, unknown>;
  const out: Partial<VoiceProfile> = {};

  if (obj.name !== undefined || options.requireName) {
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!name || name.length > 64) {
      return { ok: false, error: 'Nome do perfil vocal obrigatório (1 a 64 caracteres).' };
    }
    out.name = name;
  }
  if (obj.description !== undefined) {
    out.description = typeof obj.description === 'string' ? obj.description.trim().slice(0, 220) : '';
  }
  if (obj.rate !== undefined) {
    if (typeof obj.rate !== 'number' || !Number.isFinite(obj.rate) || obj.rate < 0.5 || obj.rate > 2.0) {
      return { ok: false, error: 'Velocidade deve estar entre 0.5 e 2.0.' };
    }
    out.rate = Number(obj.rate.toFixed(2));
  }
  if (obj.volume !== undefined) {
    if (typeof obj.volume !== 'number' || !Number.isFinite(obj.volume) || obj.volume < 0 || obj.volume > 1.5) {
      return { ok: false, error: 'Volume deve estar entre 0 e 1.5.' };
    }
    out.volume = Number(obj.volume.toFixed(2));
  }
  if (obj.ttsEngine !== undefined && obj.ttsEngine !== null && obj.ttsEngine !== '') {
    if (!VALID_TTS_ENGINES.has(obj.ttsEngine as TtsEngineId)) {
      return { ok: false, error: 'Motor TTS associado ao perfil é inválido.' };
    }
    out.ttsEngine = obj.ttsEngine as TtsEngineId;
  }
  if (obj.modelId !== undefined) {
    if (obj.modelId === null || obj.modelId === '') {
      out.modelId = undefined;
    } else if (typeof obj.modelId === 'string' && /^[a-z0-9][a-z0-9._-]{1,63}$/i.test(obj.modelId.trim()) && !obj.modelId.includes('..')) {
      out.modelId = obj.modelId.trim();
    } else {
      return { ok: false, error: 'Identificador do modelo associado ao perfil é inválido.' };
    }
  }
  if (obj.speakerId !== undefined) {
    if (obj.speakerId === null || obj.speakerId === '') {
      out.speakerId = null;
    } else if (typeof obj.speakerId === 'number' && Number.isInteger(obj.speakerId) && obj.speakerId >= 0 && obj.speakerId < 10_000) {
      out.speakerId = obj.speakerId;
    } else {
      return { ok: false, error: 'Speaker ID associado deve ser um inteiro >= 0.' };
    }
  }
  if (obj.expressiveness !== undefined) {
    out.expressiveness = Number(clampNumber(obj.expressiveness, 0, 1, 0.55).toFixed(2));
  }
  if (obj.stability !== undefined) {
    out.stability = Number(clampNumber(obj.stability, 0, 1, 0.55).toFixed(2));
  }
  if (obj.noiseScale !== undefined) {
    if (typeof obj.noiseScale !== 'number' || !Number.isFinite(obj.noiseScale) || obj.noiseScale < 0.1 || obj.noiseScale > 1.2) {
      return { ok: false, error: 'noiseScale deve estar entre 0.1 e 1.2.' };
    }
    out.noiseScale = Number(obj.noiseScale.toFixed(3));
  }
  if (obj.noiseWidth !== undefined) {
    if (typeof obj.noiseWidth !== 'number' || !Number.isFinite(obj.noiseWidth) || obj.noiseWidth < 0.1 || obj.noiseWidth > 1.5) {
      return { ok: false, error: 'noiseWidth deve estar entre 0.1 e 1.5.' };
    }
    out.noiseWidth = Number(obj.noiseWidth.toFixed(3));
  }
  if (obj.sentenceSilence !== undefined) {
    if (
      typeof obj.sentenceSilence !== 'number' ||
      !Number.isFinite(obj.sentenceSilence) ||
      obj.sentenceSilence < 0 ||
      obj.sentenceSilence > 1.5
    ) {
      return { ok: false, error: 'sentenceSilence deve estar entre 0.0 e 1.5 segundos.' };
    }
    out.sentenceSilence = Number(obj.sentenceSilence.toFixed(2));
  }
  if (obj.audioProcessing !== undefined) {
    if (!obj.audioProcessing || typeof obj.audioProcessing !== 'object' || Array.isArray(obj.audioProcessing)) {
      return { ok: false, error: 'audioProcessing inválido.' };
    }
    out.audioProcessing = sanitizeAudioProcessingConfig(
      obj.audioProcessing as Partial<VoiceAudioProcessingConfig>
    );
  }
  return { ok: true, value: out };
}

const VALID_TTS_ENGINES = new Set<TtsEngineId>(['web-speech', 'piper', 'chatterbox-local', 'espeak']);
const VALID_VOICE_LANGUAGES = new Set<VoiceLanguageCode>(['pt-PT', 'en-GB']);

export function validateAgentVoiceConfigInput(
  raw: unknown
): { ok: true; value: Partial<AgentVoiceConfig> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Configuração de voz do agente inválida.' };
  }
  const obj = raw as Record<string, unknown>;
  const out: Partial<AgentVoiceConfig> = {};

  if (obj.ttsEngine !== undefined && obj.ttsEngine !== null && obj.ttsEngine !== '') {
    if (!VALID_TTS_ENGINES.has(obj.ttsEngine as TtsEngineId)) {
      return { ok: false, error: 'Motor TTS inválido.' };
    }
    out.ttsEngine = obj.ttsEngine as TtsEngineId;
  }
  if (obj.modelId !== undefined) {
    if (obj.modelId === null || obj.modelId === '') {
      out.modelId = undefined;
    } else if (typeof obj.modelId === 'string' && /^[a-z0-9][a-z0-9._-]{1,63}$/i.test(obj.modelId.trim()) && !obj.modelId.includes('..')) {
      out.modelId = obj.modelId.trim();
    } else {
      return { ok: false, error: 'Identificador do modelo de voz inválido.' };
    }
  }
  if (obj.speakerId !== undefined) {
    if (obj.speakerId === null || obj.speakerId === '') {
      out.speakerId = null;
    } else if (typeof obj.speakerId === 'number' && Number.isInteger(obj.speakerId) && obj.speakerId >= 0 && obj.speakerId < 10_000) {
      out.speakerId = obj.speakerId;
    } else {
      return { ok: false, error: 'Speaker ID deve ser um inteiro >= 0.' };
    }
  }
  if (obj.language !== undefined && obj.language !== null && obj.language !== '') {
    if (!VALID_VOICE_LANGUAGES.has(obj.language as VoiceLanguageCode)) {
      return { ok: false, error: 'Idioma inválido (esperado pt-PT ou en-GB).' };
    }
    out.language = obj.language as VoiceLanguageCode;
  }
  if (obj.languageVariant !== undefined) {
    out.languageVariant = typeof obj.languageVariant === 'string' ? obj.languageVariant.trim().slice(0, 32) : undefined;
  }
  if (obj.profileId !== undefined) {
    if (obj.profileId === null || obj.profileId === '') {
      out.profileId = undefined;
    } else {
      const pid = validateVoiceProfileId(obj.profileId);
      if (!pid.ok) return pid;
      out.profileId = pid.id;
    }
  }
  if (obj.fallbackEngineId !== undefined && obj.fallbackEngineId !== null && obj.fallbackEngineId !== '') {
    if (!VALID_TTS_ENGINES.has(obj.fallbackEngineId as TtsEngineId)) {
      return { ok: false, error: 'Motor de fallback inválido.' };
    }
    out.fallbackEngineId = obj.fallbackEngineId as TtsEngineId;
  }
  if (obj.fallbackModelId !== undefined) {
    if (obj.fallbackModelId === null || obj.fallbackModelId === '') {
      out.fallbackModelId = undefined;
    } else if (typeof obj.fallbackModelId === 'string' && /^[a-z0-9][a-z0-9._-]{1,63}$/i.test(obj.fallbackModelId.trim()) && !obj.fallbackModelId.includes('..')) {
      out.fallbackModelId = obj.fallbackModelId.trim();
    } else {
      return { ok: false, error: 'Identificador do modelo de fallback inválido.' };
    }
  }
  if (obj.overrides !== undefined && obj.overrides !== null) {
    const ovCheck = validateVoiceProfileInput(obj.overrides, { requireName: false });
    if (!ovCheck.ok) return ovCheck;
    out.overrides = {
      ...(ovCheck.value.rate !== undefined ? { rate: ovCheck.value.rate } : {}),
      ...(ovCheck.value.volume !== undefined ? { volume: ovCheck.value.volume } : {}),
      ...(ovCheck.value.expressiveness !== undefined ? { expressiveness: ovCheck.value.expressiveness } : {}),
      ...(ovCheck.value.stability !== undefined ? { stability: ovCheck.value.stability } : {}),
      ...(ovCheck.value.noiseScale !== undefined ? { noiseScale: ovCheck.value.noiseScale } : {}),
      ...(ovCheck.value.noiseWidth !== undefined ? { noiseWidth: ovCheck.value.noiseWidth } : {}),
      ...(ovCheck.value.sentenceSilence !== undefined ? { sentenceSilence: ovCheck.value.sentenceSilence } : {}),
      ...(ovCheck.value.audioProcessing !== undefined ? { audioProcessing: ovCheck.value.audioProcessing } : {}),
    };
  }
  return { ok: true, value: out };
}

export interface EffectiveVoiceParams {
  agentId: string | null;
  engineId: TtsEngineId;
  modelId: string;
  speakerId: number | null;
  language: VoiceLanguageCode;
  languageVariant: string | null;
  profileId: string | null;
  profileName: string | null;
  rate: number;
  volume: number;
  expressiveness: number;
  stability: number;
  noiseScale: number;
  noiseWidth: number;
  sentenceSilence: number;
  audioProcessing: VoiceAudioProcessingConfig;
  usedFallback: boolean;
  warning: string | null;
}

/**
 * Pure, stateless resolver producing an isolated synthesis parameter snapshot for one request.
 * Never reads or writes global mutable agent state.
 */
export interface ExportedVoiceProfilePayload {
  format: 'jarvis-voice-profile-v1';
  exportedAt: string;
  profile: Omit<VoiceProfile, 'id' | 'isBuiltin'>;
}

export function exportVoiceProfileJson(profile: VoiceProfile): ExportedVoiceProfilePayload {
  const { id: _omitId, isBuiltin: _omitBuiltin, ...rest } = profile;
  return {
    format: 'jarvis-voice-profile-v1',
    exportedAt: new Date().toISOString(),
    profile: {
      ...rest,
      audioProcessing: sanitizeAudioProcessingConfig(profile.audioProcessing),
    },
  };
}

export function parseImportedVoiceProfileJson(
  raw: unknown
): { ok: true; value: Partial<VoiceProfile> } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Ficheiro JSON de perfil vocal inválido.' };
  }
  const obj = raw as Record<string, unknown>;
  const candidate =
    obj.format === 'jarvis-voice-profile-v1' && obj.profile && typeof obj.profile === 'object'
      ? obj.profile
      : obj;
  return validateVoiceProfileInput(candidate, { requireName: true });
}

export function resolveEffectiveVoiceParams(input: {
  agentId?: string | null;
  globalSettings: {
    language: VoiceLanguageCode;
    ttsEngine?: TtsEngineId;
    ttsModelId?: string;
    rate?: number;
    ttsVolume?: number;
    ttsExpressiveness?: number;
    piperNoiseScale?: number;
    piperNoiseWidth?: number;
    piperSentenceSilence?: number;
    speakerId?: number | null;
    activeVoiceProfileId?: string | null;
    voiceStudio?: Partial<VoiceAudioProcessingConfig> | null;
  };
  agentConfig?: AgentVoiceConfig | null;
  profiles?: VoiceProfile[] | null;
  overrideProfileId?: string | null;
  requestOverrides?: {
    rate?: number;
    volume?: number;
    noiseScale?: number;
    noiseWidth?: number;
    sentenceSilence?: number;
    speakerId?: number | null;
    audioProcessing?: Partial<VoiceAudioProcessingConfig> | null;
  };
  modelInstalled?: (modelId: string) => boolean;
}): EffectiveVoiceParams {
  const { globalSettings, agentConfig, overrideProfileId, requestOverrides, modelInstalled } = input;
  const allProfiles = getAllVoiceProfiles(input.profiles);

  const selectedProfileId = overrideProfileId || agentConfig?.profileId || globalSettings.activeVoiceProfileId || null;
  const profile = selectedProfileId ? allProfiles.find((p) => p.id === selectedProfileId) ?? null : null;

  let engineId: TtsEngineId = agentConfig?.ttsEngine ?? globalSettings.ttsEngine ?? 'web-speech';
  const language: VoiceLanguageCode = agentConfig?.language ?? globalSettings.language ?? 'pt-PT';
  let modelId =
    agentConfig?.modelId ??
    globalSettings.ttsModelId ??
    (engineId === 'piper'
      ? language === 'en-GB'
        ? 'piper-en-gb-alba-medium'
        : 'piper-pt-pt-tugao-medium'
      : 'default');

  let usedFallback = false;
  let warning: string | null = null;

  if (engineId === 'piper' && modelInstalled && !modelInstalled(modelId)) {
    const fbEngine = agentConfig?.fallbackEngineId ?? 'web-speech';
    const fbModel = agentConfig?.fallbackModelId ?? (fbEngine === 'piper' ? 'piper-pt-pt-tugao-medium' : 'default');
    const canUseFallbackPiper = fbEngine === 'piper' && modelInstalled(fbModel);
    usedFallback = true;
    warning = `Modelo "${modelId}" indisponível; a aplicar fallback "${fbEngine}"${fbModel !== 'default' ? ` (${fbModel})` : ''}. O perfil vocal foi preservado.`;
    engineId = fbEngine === 'piper' && !canUseFallbackPiper ? 'web-speech' : fbEngine;
    modelId = engineId === 'piper' ? fbModel : 'default';
  }

  const ov = agentConfig?.overrides;
  const useGlobalStudio = !overrideProfileId && !agentConfig?.profileId && Boolean(globalSettings.voiceStudio);
  const baseAudioProc = useGlobalStudio
    ? sanitizeAudioProcessingConfig(globalSettings.voiceStudio)
    : profile
      ? profile.audioProcessing
      : DEFAULT_AUDIO_PROCESSING;
  const mergedAudioProc = sanitizeAudioProcessingConfig({
    ...baseAudioProc,
    ...(ov?.audioProcessing ?? {}),
    ...(requestOverrides?.audioProcessing ?? {}),
  });

  const rate = Number(
    clampNumber(
      requestOverrides?.rate ?? ov?.rate ?? profile?.rate ?? globalSettings.rate ?? 1.15,
      0.5,
      2.0,
      1.15
    ).toFixed(2)
  );
  const volume = Number(
    clampNumber(
      requestOverrides?.volume ?? ov?.volume ?? profile?.volume ?? globalSettings.ttsVolume ?? 1.0,
      0,
      1.5,
      1.0
    ).toFixed(2)
  );
  const expressiveness = Number(
    clampNumber(
      ov?.expressiveness ?? profile?.expressiveness ?? globalSettings.ttsExpressiveness ?? 0.55,
      0,
      1,
      0.55
    ).toFixed(2)
  );
  const stability = Number(
    clampNumber(ov?.stability ?? profile?.stability ?? 0.55, 0, 1, 0.55).toFixed(2)
  );
  const noiseScale = Number(
    clampNumber(
      requestOverrides?.noiseScale ?? ov?.noiseScale ?? profile?.noiseScale ?? globalSettings.piperNoiseScale ?? 0.667,
      0.1,
      1.2,
      0.667
    ).toFixed(3)
  );
  const noiseWidth = Number(
    clampNumber(
      requestOverrides?.noiseWidth ?? ov?.noiseWidth ?? profile?.noiseWidth ?? globalSettings.piperNoiseWidth ?? 0.8,
      0.1,
      1.5,
      0.8
    ).toFixed(3)
  );
  const sentenceSilence = Number(
    clampNumber(
      requestOverrides?.sentenceSilence ??
        ov?.sentenceSilence ??
        profile?.sentenceSilence ??
        globalSettings.piperSentenceSilence ??
        0.2,
      0.0,
      1.5,
      0.2
    ).toFixed(2)
  );

  // Keep DSP volume aligned with profile volume if DSP is active
  if (mergedAudioProc.enabled && Math.abs(volume - 1.0) > 0.005 && Math.abs(mergedAudioProc.volume - 1.0) <= 0.005) {
    mergedAudioProc.volume = volume;
  }

  return {
    agentId: input.agentId ?? agentConfig?.agentId ?? null,
    engineId,
    modelId,
    speakerId: requestOverrides?.speakerId ?? agentConfig?.speakerId ?? profile?.speakerId ?? globalSettings.speakerId ?? null,
    language,
    languageVariant: agentConfig?.languageVariant ?? language,
    profileId: profile?.id ?? null,
    profileName: profile?.name ?? null,
    rate,
    volume,
    expressiveness,
    stability,
    noiseScale,
    noiseWidth,
    sentenceSilence,
    audioProcessing: mergedAudioProc,
    usedFallback,
    warning,
  };
}

export interface VoiceLibraryFilterOptions {
  query?: string;
  language?: string;
  variant?: string;
  gender?: VoiceGender | 'all';
  quality?: PiperQualityLevel | 'all';
  sizeBucket?: 'all' | 'small' | 'medium' | 'large';
  installFilter?: 'all' | 'installed' | 'available';
  sortBy?: 'language' | 'quality' | 'name' | 'size';
}

const QUALITY_ORDER: Record<string, number> = {
  x_low: 1,
  low: 2,
  medium: 3,
  high: 4,
};

export function filterAndSortVoiceLibrary<
  T extends {
    id: string;
    name: string;
    primaryLanguage: string;
    languages: string[];
    languageVariant?: string;
    gender?: VoiceGender;
    quality?: PiperQualityLevel;
    sizeMb: number;
    installed: boolean;
  }
>(items: T[], filters: VoiceLibraryFilterOptions): T[] {
  const q = (filters.query ?? '').trim().toLowerCase();
  const lang = (filters.language ?? 'all').trim().toLowerCase();
  const variant = (filters.variant ?? 'all').trim().toLowerCase();
  const gender = filters.gender ?? 'all';
  const quality = filters.quality ?? 'all';
  const sizeBucket = filters.sizeBucket ?? 'all';
  const installFilter = filters.installFilter ?? 'all';

  const filtered = items.filter((item) => {
    if (q) {
      const hay = `${item.name} ${item.id} ${item.primaryLanguage} ${item.languageVariant ?? ''} ${item.languages.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (lang !== 'all') {
      const family = item.primaryLanguage.split(/[-_]/)[0]?.toLowerCase() ?? '';
      const exactMatch =
        item.primaryLanguage.toLowerCase() === lang ||
        item.languages.some((l) => l.toLowerCase() === lang || l.split(/[-_]/)[0]?.toLowerCase() === lang);
      if (family !== lang && !exactMatch) return false;
    }
    if (variant !== 'all') {
      const itemVar = (item.languageVariant ?? item.primaryLanguage).toLowerCase();
      if (itemVar !== variant && !item.languages.some((l) => l.toLowerCase() === variant)) return false;
    }
    if (gender !== 'all') {
      if ((item.gender ?? 'unspecified') !== gender) return false;
    }
    if (quality !== 'all') {
      if (item.quality !== quality) return false;
    }
    if (sizeBucket === 'small' && item.sizeMb > 35) return false;
    if (sizeBucket === 'medium' && (item.sizeMb <= 35 || item.sizeMb > 90)) return false;
    if (sizeBucket === 'large' && item.sizeMb <= 90) return false;
    if (installFilter === 'installed' && !item.installed) return false;
    if (installFilter === 'available' && item.installed) return false;
    return true;
  });

  const sortBy = filters.sortBy ?? 'language';
  return [...filtered].sort((a, b) => {
    if (sortBy === 'size') return a.sizeMb - b.sizeMb || a.name.localeCompare(b.name);
    if (sortBy === 'quality') {
      return (QUALITY_ORDER[b.quality ?? ''] ?? 0) - (QUALITY_ORDER[a.quality ?? ''] ?? 0) || a.name.localeCompare(b.name);
    }
    if (sortBy === 'name') return a.name.localeCompare(b.name);
    // default: language (pt-PT first, then en-GB, then alphabetical)
    const prio = (l: string) => (l === 'pt-PT' ? 0 : l === 'en-GB' ? 1 : 2);
    return prio(a.primaryLanguage) - prio(b.primaryLanguage) || a.primaryLanguage.localeCompare(b.primaryLanguage) || a.name.localeCompare(b.name);
  });
}

export function getAgentsUsingModel(
  modelId: string,
  agents: Array<{ id: string; name: string }>,
  agentVoiceConfigs?: Record<string, AgentVoiceConfig> | null,
  globalVoiceSettings?: { ttsEngine?: string; ttsModelId?: string } | null
): Array<{ id: string; name: string; viaGlobal: boolean }> {
  const affected: Array<{ id: string; name: string; viaGlobal: boolean }> = [];
  for (const agent of agents) {
    const cfg = agentVoiceConfigs?.[agent.id];
    if (cfg?.modelId === modelId) {
      affected.push({ id: agent.id, name: agent.name, viaGlobal: false });
    } else if (!cfg?.modelId && globalVoiceSettings?.ttsEngine === 'piper' && globalVoiceSettings?.ttsModelId === modelId) {
      affected.push({ id: agent.id, name: agent.name, viaGlobal: true });
    }
  }
  return affected;
}

export function getAgentsUsingProfile(
  profileId: string,
  agents: Array<{ id: string; name: string }>,
  agentVoiceConfigs?: Record<string, AgentVoiceConfig> | null
): Array<{ id: string; name: string }> {
  return agents
    .filter((agent) => agentVoiceConfigs?.[agent.id]?.profileId === profileId)
    .map((agent) => ({ id: agent.id, name: agent.name }));
}
