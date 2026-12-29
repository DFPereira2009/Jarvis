export type SttEngineId = 'web-speech' | 'whisper-cpp' | 'sherpa-onnx';
export type TtsEngineId = 'web-speech' | 'piper' | 'chatterbox-local' | 'espeak';
export type AppVoiceLanguageCode = 'pt-PT' | 'en-GB';
export type VoiceLanguageCode = 'pt-PT' | 'en-GB' | 'en-US' | 'es-ES' | 'fr-FR';
export type SttLanguageMode = 'manual' | 'auto';
export type SttQualityProfile = 'fast' | 'balanced' | 'accurate';

export const APP_VOICE_LANGUAGES: readonly AppVoiceLanguageCode[] = ['pt-PT', 'en-GB'] as const;
export const STT_REQUEST_LANGUAGES: readonly VoiceLanguageCode[] = ['pt-PT', 'en-GB', 'en-US', 'es-ES', 'fr-FR'] as const;
export const STT_ENGINE_IDS: readonly SttEngineId[] = ['web-speech', 'whisper-cpp', 'sherpa-onnx'] as const;
export const TTS_ENGINE_IDS: readonly TtsEngineId[] = ['web-speech', 'piper', 'chatterbox-local', 'espeak'] as const;

export type VoiceCommercialUseStatus =
  | 'permitted'
  | 'attribution_required'
  | 'restricted'
  | 'external_check';

export type VoiceChecksumStatus = 'verified' | 'unverified' | 'external';

export const PIPER_VOICES_REGISTRY_URL =
  'https://huggingface.co/rhasspy/piper-voices/resolve/main/voices.json';

export interface VoiceModelDownloadArtifact {
  filename: string;
  altFilenames?: string[];
  url: string;
  approxBytes: number;
  maxBytes?: number;
  sha256?: string;
  md5?: string;
  optional?: boolean;
  checksumStatus: VoiceChecksumStatus;
  checksumSource?: string;
}

export interface CuratedVoiceModelEntry {
  id: string;
  kind: 'stt' | 'tts';
  engineId: SttEngineId | TtsEngineId;
  name: string;
  languages: VoiceLanguageCode[];
  primaryLanguage: VoiceLanguageCode | 'multi';
  languageVariant?: string;
  gender?: 'male' | 'female' | 'neutral' | 'unspecified';
  quality?: 'x_low' | 'low' | 'medium' | 'high';
  sampleRate?: number;
  numSpeakers?: number;
  speakerIdMap?: Record<string, number>;
  phonemeType?: string;
  modelCardUrl?: string;
  dynamicCatalog?: boolean;
  supportsPtPt: boolean;
  ptPtNote?: string;
  sizeMb: number;
  ramRequiredGb: number;
  vramRequiredGb: number;
  supportsCpu: boolean;
  supportsGpu: boolean;
  license: string;
  engineLicense: string;
  weightsLicense: string;
  datasetLicense?: string;
  commercialUse: VoiceCommercialUseStatus;
  licenseNote?: string;
  deprecatedOrRestricted?: boolean;
  downloadDisabled?: boolean;
  downloadDisabledReason?: string;
  sourceProject: string;
  qualityTier: 'compact' | 'balanced' | 'high';
  summary: string;
  requiresConsentForCloning?: boolean;
  requiresExternalRuntime?: boolean;
  externalRuntimeNote?: string;
  minPiperVersion?: string;
  baseModelLineage?: string;
  artifacts: VoiceModelDownloadArtifact[];
}

export interface VoiceEngineDescriptor {
  id: SttEngineId | TtsEngineId;
  kind: 'stt' | 'tts';
  name: string;
  inspiredBy?: string;
  license: string;
  integrationMode: 'builtin-renderer' | 'local-cli-subprocess' | 'local-loopback-http';
  offlineCapable: boolean;
  supportsPtPt: boolean;
  supportsStreaming: boolean;
  supportsCpu: boolean;
  supportsGpu: boolean;
  requiresExternalBinary: boolean;
  selectable: boolean;
  availabilityStatus: 'active' | 'planned';
  notes: string;
}

export interface VoiceDownloadJob {
  id: string;
  modelId: string;
  kind: 'stt' | 'tts';
  status: 'queued' | 'downloading' | 'verifying' | 'completed' | 'cancelled' | 'failed';
  progressPct: number;
  completedBytes: number;
  totalBytes: number;
  stage: string;
  error?: string | null;
  checksumVerified?: boolean;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string | null;
}

export type VoiceModelCompatibility = 'recommended' | 'compatible' | 'tight' | 'exceeds_ram';

export type VoiceModelReadinessState =
  | 'ready_offline'
  | 'model_missing'
  | 'engine_missing'
  | 'engine_incompatible'
  | 'external_service_required'
  | 'restricted';

export interface AssessedVoiceModelItem extends CuratedVoiceModelEntry {
  installed: boolean;
  externalDetected: boolean;
  installPath: string | null;
  compatibility: VoiceModelCompatibility;
  compatibilityReason: string;
  engineCompatible: boolean;
  engineAvailable: boolean;
  engineVersion?: string | null;
  meetsMinPiperVersion?: boolean | null;
  readinessState: VoiceModelReadinessState;
  readinessLabel: string;
  checksumStatus: VoiceChecksumStatus;
  activeJob: VoiceDownloadJob | null;
}

export const ALLOWED_VOICE_DOWNLOAD_HOSTS = new Set([
  'huggingface.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.huggingface.co',
  'cdn-lfs-eu-1.huggingface.co',
]);

export const VOICE_ENGINE_CATALOG: VoiceEngineDescriptor[] = [
  {
    id: 'whisper-cpp',
    kind: 'stt',
    name: 'Whisper.cpp Local STT',
    inspiredBy: 'Handy (MIT)',
    license: 'MIT (engine + Whisper weights)',
    integrationMode: 'local-cli-subprocess',
    offlineCapable: true,
    supportsPtPt: true,
    supportsStreaming: false,
    supportsCpu: true,
    supportsGpu: true,
    requiresExternalBinary: true,
    selectable: true,
    availabilityStatus: 'active',
    notes:
      'Executa modelos GGML offline sem Python nem FFmpeg. Requer WAV 16 kHz mono PCM 16-bit (convertido localmente no renderer).',
  },
  {
    id: 'sherpa-onnx',
    kind: 'stt',
    name: 'Sherpa-ONNX Local STT (Em preparação)',
    inspiredBy: 'Handy (MIT)',
    license: 'Apache-2.0 (framework)',
    integrationMode: 'local-cli-subprocess',
    offlineCapable: true,
    supportsPtPt: true,
    supportsStreaming: true,
    supportsCpu: true,
    supportsGpu: false,
    requiresExternalBinary: true,
    selectable: false,
    availabilityStatus: 'planned',
    notes:
      'Indisponível nesta versão: o adaptador CLI específico e os modelos ONNX ainda não estão implementados. Seleção desativada por segurança.',
  },
  {
    id: 'web-speech',
    kind: 'stt',
    name: 'Web Speech API (Fallback)',
    license: 'Nativo do sistema / browser',
    integrationMode: 'builtin-renderer',
    offlineCapable: false,
    supportsPtPt: true,
    supportsStreaming: true,
    supportsCpu: true,
    supportsGpu: false,
    requiresExternalBinary: false,
    selectable: true,
    availabilityStatus: 'active',
    notes:
      'Motor legado preservado. Dependência de permissões do Chromium/Windows; pode usar serviços do browser em certos sistemas.',
  },
  {
    id: 'piper',
    kind: 'tts',
    name: 'Piper Local Neural TTS',
    license: 'GPL-3.0-or-later (piper1-gpl) / MIT (rhasspy/piper legado) — processo externo',
    integrationMode: 'local-cli-subprocess',
    offlineCapable: true,
    supportsPtPt: true,
    supportsStreaming: false,
    supportsCpu: true,
    supportsGpu: false,
    requiresExternalBinary: true,
    selectable: true,
    availabilityStatus: 'active',
    notes:
      'Invocado exclusivamente como processo externo via stdin UTF-8 (sem ligação estática ao código MIT do Jarvis e sem inclusão nos instaladores). Suporta deteção validada de piper.exe, piper-tts.exe e piper_exe.exe (rhasspy/piper ou OHF-Voice/piper1-gpl / libpiper C++).',
  },
  {
    id: 'chatterbox-local',
    kind: 'tts',
    name: 'Chatterbox Multilingual (Local Bridge)',
    inspiredBy: 'Chatterbox (MIT)',
    license: 'MIT (repositório de investigação arquivado)',
    integrationMode: 'local-loopback-http',
    offlineCapable: true,
    supportsPtPt: true,
    supportsStreaming: false,
    supportsCpu: false,
    supportsGpu: true,
    requiresExternalBinary: true,
    selectable: true,
    availabilityStatus: 'active',
    notes:
      'Serviço externo opcional apenas em loopback (127.0.0.1 / localhost / [::1]). O Jarvis não instala Python, PyTorch nem FFmpeg.',
  },
  {
    id: 'espeak',
    kind: 'tts',
    name: 'eSpeak-NG (Fallback CPU)',
    license: 'GPL-3.0-or-later (binário externo)',
    integrationMode: 'local-cli-subprocess',
    offlineCapable: true,
    supportsPtPt: true,
    supportsStreaming: false,
    supportsCpu: true,
    supportsGpu: false,
    requiresExternalBinary: true,
    selectable: true,
    availabilityStatus: 'active',
    notes: 'Fallback robótico ultraleve totalmente offline em Linux/Windows quando Piper não está instalado.',
  },
  {
    id: 'web-speech',
    kind: 'tts',
    name: 'Windows SAPI / Web Speech (Padrão)',
    license: 'Nativo do sistema operativo',
    integrationMode: 'builtin-renderer',
    offlineCapable: true,
    supportsPtPt: true,
    supportsStreaming: true,
    supportsCpu: true,
    supportsGpu: false,
    requiresExternalBinary: false,
    selectable: true,
    availabilityStatus: 'active',
    notes: 'Vozes nativas do Windows/macOS/Linux preservadas sem qualquer transferência adicional.',
  },
];

export const CURATED_VOICE_MODEL_CATALOG: CuratedVoiceModelEntry[] = [
  {
    id: 'whisper-base-q5',
    kind: 'stt',
    engineId: 'whisper-cpp',
    name: 'Whisper Base (Q5_1 · Compacto)',
    languages: ['pt-PT', 'en-GB', 'en-US', 'es-ES', 'fr-FR'],
    primaryLanguage: 'multi',
    supportsPtPt: true,
    ptPtNote: 'Rápido em CPU; precisão razoável em pt-PT com pouco ruído.',
    sizeMb: 60,
    ramRequiredGb: 0.5,
    vramRequiredGb: 0.4,
    supportsCpu: true,
    supportsGpu: true,
    license: 'MIT',
    engineLicense: 'MIT (whisper.cpp)',
    weightsLicense: 'MIT (OpenAI Whisper GGML)',
    commercialUse: 'permitted',
    sourceProject: 'ggerganov/whisper.cpp (OpenAI Whisper)',
    qualityTier: 'compact',
    summary: 'Modelo ultraleve multilingue (~59.7 MB) para ditado rápido e hardware modesto.',
    artifacts: [
      {
        filename: 'ggml-base-q5_1.bin',
        url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin',
        approxBytes: 59_707_625,
        maxBytes: 75_000_000,
        sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898',
        checksumStatus: 'verified',
        checksumSource: 'ggerganov/whisper.cpp (Hugging Face LFS)',
      },
    ],
  },
  {
    id: 'whisper-small-q5',
    kind: 'stt',
    engineId: 'whisper-cpp',
    name: 'Whisper Small (Q5_1 · Recomendado PT-PT)',
    languages: ['pt-PT', 'en-GB', 'en-US', 'es-ES', 'fr-FR'],
    primaryLanguage: 'multi',
    supportsPtPt: true,
    ptPtNote: 'Excelente equilíbrio velocidade/precisão para Português de Portugal.',
    sizeMb: 190,
    ramRequiredGb: 1.0,
    vramRequiredGb: 0.9,
    supportsCpu: true,
    supportsGpu: true,
    license: 'MIT',
    engineLicense: 'MIT (whisper.cpp)',
    weightsLicense: 'MIT (OpenAI Whisper GGML)',
    commercialUse: 'permitted',
    sourceProject: 'ggerganov/whisper.cpp (OpenAI Whisper)',
    qualityTier: 'balanced',
    summary: 'Recomendado para uso diário em Windows (CPU i5-13400F ou RTX 3060).',
    artifacts: [
      {
        filename: 'ggml-small-q5_1.bin',
        url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
        approxBytes: 190_085_487,
        maxBytes: 225_000_000,
        sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
        checksumStatus: 'verified',
        checksumSource: 'ggerganov/whisper.cpp (Hugging Face LFS)',
      },
    ],
  },
  {
    id: 'whisper-large-v3-turbo-q5',
    kind: 'stt',
    engineId: 'whisper-cpp',
    name: 'Whisper Large v3 Turbo (Q5_0 · Alta Precisão)',
    languages: ['pt-PT', 'en-GB', 'en-US', 'es-ES', 'fr-FR'],
    primaryLanguage: 'multi',
    supportsPtPt: true,
    ptPtNote: 'Melhor qualidade disponível para sotaque europeu e vocabulário técnico.',
    sizeMb: 574,
    ramRequiredGb: 2.2,
    vramRequiredGb: 1.8,
    supportsCpu: true,
    supportsGpu: true,
    license: 'MIT',
    engineLicense: 'MIT (whisper.cpp)',
    weightsLicense: 'MIT (OpenAI Whisper GGML)',
    commercialUse: 'permitted',
    sourceProject: 'ggerganov/whisper.cpp (OpenAI Whisper)',
    qualityTier: 'high',
    summary: 'Precisão quase máxima com baixa latência numa RTX 3060 12 GB (~1.8 GB VRAM).',
    artifacts: [
      {
        filename: 'ggml-large-v3-turbo-q5_0.bin',
        url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
        approxBytes: 574_041_195,
        maxBytes: 640_000_000,
        sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
        checksumStatus: 'verified',
        checksumSource: 'ggerganov/whisper.cpp (Hugging Face LFS)',
      },
    ],
  },
  {
    id: 'piper-pt-pt-tugao-medium',
    kind: 'tts',
    engineId: 'piper',
    name: 'Piper · Tugão (pt-PT · Medium)',
    languages: ['pt-PT'],
    primaryLanguage: 'pt-PT',
    languageVariant: 'pt-PT',
    gender: 'male',
    quality: 'medium',
    sampleRate: 22050,
    numSpeakers: 1,
    phonemeType: 'espeak',
    modelCardUrl: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_PT/tug%C3%A3o/medium/MODEL_CARD',
    supportsPtPt: true,
    ptPtNote: 'Voz nativa de Português de Portugal (22.05 kHz). Dataset domínio público CC0; requer Piper >= 1.5 (base hifi_tts_92).',
    sizeMb: 63,
    ramRequiredGb: 0.3,
    vramRequiredGb: 0,
    supportsCpu: true,
    supportsGpu: false,
    license: 'CC0-1.0 (dataset) · Motor externo GPL-3.0/MIT',
    engineLicense: 'GPL-3.0-or-later (piper1-gpl) / MIT (rhasspy/piper legado)',
    weightsLicense: 'Herdado do dataset (ver MODEL_CARD oficial)',
    datasetLicense: 'CC0-1.0 (Public Domain)',
    commercialUse: 'permitted',
    licenseNote: 'Requer Piper 1.5 ou superior (finetuned de hifi_tts_92 U.S. English). Sem hash SHA-256 oficial confirmado no código; verifique a integridade caso importe manualmente.',
    sourceProject: 'rhasspy/piper-voices',
    qualityTier: 'balanced',
    summary: 'Voz masculina em Português de Portugal rápida e totalmente offline em CPU (requer Piper >= 1.5).',
    minPiperVersion: '1.5.0',
    baseModelLineage: 'hifi_tts_92 (U.S. English)',
    artifacts: [
      {
        filename: 'pt_PT-tugao-medium.onnx',
        altFilenames: ['pt_PT-tugão-medium.onnx'],
        url: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_PT/tug%C3%A3o/medium/pt_PT-tug%C3%A3o-medium.onnx',
        approxBytes: 63_201_294,
        maxBytes: 80_000_000,
        checksumStatus: 'unverified',
      },
      {
        filename: 'pt_PT-tugao-medium.onnx.json',
        altFilenames: ['pt_PT-tugão-medium.onnx.json'],
        url: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_PT/tug%C3%A3o/medium/pt_PT-tug%C3%A3o-medium.onnx.json',
        approxBytes: 5_000,
        maxBytes: 256_000,
        checksumStatus: 'unverified',
      },
      {
        filename: 'MODEL_CARD',
        url: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_PT/tug%C3%A3o/medium/MODEL_CARD',
        approxBytes: 1_500,
        maxBytes: 128_000,
        optional: true,
        checksumStatus: 'unverified',
      },
    ],
  },
  {
    id: 'piper-en-gb-alba-medium',
    kind: 'tts',
    engineId: 'piper',
    name: 'Piper · Alba (en-GB · Medium)',
    languages: ['en-GB'],
    primaryLanguage: 'en-GB',
    languageVariant: 'en-GB',
    gender: 'unspecified',
    quality: 'medium',
    sampleRate: 22050,
    numSpeakers: 1,
    phonemeType: 'espeak',
    modelCardUrl: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alba/medium/MODEL_CARD',
    supportsPtPt: false,
    sizeMb: 63,
    ramRequiredGb: 0.3,
    vramRequiredGb: 0,
    supportsCpu: true,
    supportsGpu: false,
    license: 'CC BY 4.0 (dataset Alba · atribuição exigida)',
    engineLicense: 'GPL-3.0-or-later (piper1-gpl) / MIT (rhasspy/piper legado)',
    weightsLicense: 'CC BY 4.0 (herdado do dataset)',
    datasetLicense: 'CC BY 4.0 (University of Edinburgh — Alba corpus)',
    commercialUse: 'attribution_required',
    licenseNote: 'Uso comercial permitido com atribuição (CC BY 4.0). Sem hash SHA-256 oficial confirmado no código.',
    sourceProject: 'rhasspy/piper-voices',
    qualityTier: 'balanced',
    summary: 'Voz britânica clara em CPU (CC BY 4.0) para quem utiliza en-GB.',
    artifacts: [
      {
        filename: 'en_GB-alba-medium.onnx',
        url: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alba/medium/en_GB-alba-medium.onnx',
        approxBytes: 63_201_294,
        maxBytes: 80_000_000,
        checksumStatus: 'unverified',
      },
      {
        filename: 'en_GB-alba-medium.onnx.json',
        url: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alba/medium/en_GB-alba-medium.onnx.json',
        approxBytes: 6_300,
        maxBytes: 256_000,
        checksumStatus: 'unverified',
      },
      {
        filename: 'MODEL_CARD',
        url: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alba/medium/MODEL_CARD',
        approxBytes: 1_500,
        maxBytes: 128_000,
        optional: true,
        checksumStatus: 'unverified',
      },
    ],
  },
  {
    id: 'piper-en-gb-alan-medium',
    kind: 'tts',
    engineId: 'piper',
    name: 'Piper · Alan (en-GB · Restrito — Transferência desativada)',
    languages: ['en-GB'],
    primaryLanguage: 'en-GB',
    languageVariant: 'en-GB',
    gender: 'unspecified',
    quality: 'medium',
    sampleRate: 22050,
    numSpeakers: 1,
    phonemeType: 'espeak',
    supportsPtPt: false,
    sizeMb: 63,
    ramRequiredGb: 0.3,
    vramRequiredGb: 0,
    supportsCpu: true,
    supportsGpu: false,
    license: 'All Rights Reserved (Mycroft AI — uso não comercial)',
    engineLicense: 'GPL-3.0-or-later (piper1-gpl) / MIT (rhasspy/piper legado)',
    weightsLicense: 'All Rights Reserved (não licenciado para uso comercial)',
    datasetLicense: 'Mycroft AI Mimic 3 apope — Copyright 2022 Mycroft AI, All Rights Reserved',
    commercialUse: 'restricted',
    deprecatedOrRestricted: true,
    downloadDisabled: true,
    downloadDisabledReason:
      'Transferência desativada: o dataset desta voz (Mycroft AI apope) é "All Rights Reserved" e não permite uso comercial. Utilize "Piper · Alba (en-GB · CC BY 4.0)".',
    sourceProject: 'rhasspy/piper-voices (MycroftAI/mimic3-voices)',
    qualityTier: 'balanced',
    summary: 'Entrada preservada apenas para referência de instalações legadas. Transferência desativada por restrição de licença.',
    artifacts: [
      {
        filename: 'en_GB-alan-medium.onnx',
        url: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alan/medium/en_GB-alan-medium.onnx',
        approxBytes: 63_201_294,
        maxBytes: 80_000_000,
        checksumStatus: 'unverified',
      },
      {
        filename: 'en_GB-alan-medium.onnx.json',
        url: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alan/medium/en_GB-alan-medium.onnx.json',
        approxBytes: 4_900,
        maxBytes: 256_000,
        checksumStatus: 'unverified',
      },
    ],
  },
  {
    id: 'chatterbox-multilingual-local',
    kind: 'tts',
    engineId: 'chatterbox-local',
    name: 'Chatterbox Multilingual (0.5B · Servidor Local)',
    languages: ['pt-PT', 'en-GB', 'en-US', 'es-ES', 'fr-FR'],
    primaryLanguage: 'multi',
    supportsPtPt: true,
    ptPtNote:
      'Requer runtime Python 3.11 + PyTorch/CUDA externo; não é instalado nem descarregado pelo Jarvis.',
    sizeMb: 2100,
    ramRequiredGb: 8.0,
    vramRequiredGb: 8.0,
    supportsCpu: false,
    supportsGpu: true,
    license: 'MIT (repositório arquivado Resemble AI; verifique licenças dos pesos externos)',
    engineLicense: 'MIT (resemble-ai/chatterbox — bridge externa)',
    weightsLicense: 'Gerido pelo servidor externo local (verifique a fonte oficial)',
    commercialUse: 'external_check',
    sourceProject: 'resemble-ai/chatterbox',
    qualityTier: 'high',
    summary: 'Expressividade avançada e clonagem zero-shot apenas com consentimento explícito em servidor loopback local.',
    requiresConsentForCloning: true,
    requiresExternalRuntime: true,
    externalRuntimeNote:
      'O Jarvis não instala Python/PyTorch nem envia texto para a cloud. Inicie um servidor Chatterbox compatível apenas em http://127.0.0.1 e configure o endereço nas definições.',
    artifacts: [],
  },
];

const VOICE_MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
const VOICE_REQUEST_ID_RE = /^[a-z0-9][a-z0-9_-]{3,47}$/i;

export function validateVoiceModelId(raw: unknown): { ok: true; modelId: string } | { ok: false; error: string } {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) {
    return { ok: false, error: 'Identificador do modelo de voz obrigatório.' };
  }
  if (!VOICE_MODEL_ID_RE.test(value) || value.includes('..')) {
    return { ok: false, error: 'Identificador de modelo de voz inválido.' };
  }
  return { ok: true, modelId: value };
}

export function validateVoiceRequestId(raw: unknown): { ok: true; requestId: string } | { ok: false; error: string } {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || !VOICE_REQUEST_ID_RE.test(value) || value.includes('..')) {
    return { ok: false, error: 'Identificador de pedido de voz inválido.' };
  }
  return { ok: true, requestId: value };
}

export function getCuratedVoiceModel(modelId: string): CuratedVoiceModelEntry | null {
  return CURATED_VOICE_MODEL_CATALOG.find((m) => m.id === modelId) ?? null;
}

export function getDefaultTtsModelForLanguage(language: string): string {
  const lower = (language || '').toLowerCase();
  if (lower.startsWith('pt')) return 'piper-pt-pt-tugao-medium';
  return 'piper-en-gb-alba-medium';
}

export function getDefaultSttModelForEngine(engineId: SttEngineId): string {
  if (engineId === 'whisper-cpp') return 'whisper-small-q5';
  return 'default';
}

export function validateVoiceModelForEngine(
  modelId: string,
  engineId: SttEngineId | TtsEngineId,
  kind: 'stt' | 'tts',
  resolver: (id: string) => CuratedVoiceModelEntry | null = getCuratedVoiceModel
): { ok: true; entry: CuratedVoiceModelEntry | null } | { ok: false; error: string } {
  const trimmed = (modelId || '').trim();
  if (engineId === 'web-speech' || engineId === 'espeak') {
    if (!trimmed || trimmed === 'default') return { ok: true, entry: null };
    return { ok: false, error: `O motor "${engineId}" não utiliza o modelo "${trimmed}".` };
  }
  if (engineId === 'sherpa-onnx') {
    return {
      ok: false,
      error: 'O motor Sherpa-ONNX está temporariamente desativado (sem adaptador CLI nem modelos compatíveis).',
    };
  }
  const idCheck = validateVoiceModelId(trimmed);
  if (!idCheck.ok) return { ok: false, error: idCheck.error };
  const entry = resolver(idCheck.modelId) ?? getCuratedVoiceModel(idCheck.modelId);
  if (!entry) {
    return { ok: false, error: `Modelo desconhecido no catálogo de voz: ${idCheck.modelId}.` };
  }
  if (entry.kind !== kind || entry.engineId !== engineId) {
    return {
      ok: false,
      error: `O modelo "${entry.id}" pertence ao motor "${entry.engineId}" (${entry.kind}) e não é compatível com "${engineId}" (${kind}).`,
    };
  }
  return { ok: true, entry };
}

export function getModelChecksumStatus(entry: CuratedVoiceModelEntry): VoiceChecksumStatus {
  if (entry.requiresExternalRuntime || entry.artifacts.length === 0) return 'external';
  if (entry.artifacts.every((a) => a.checksumStatus === 'verified' && Boolean(a.sha256))) {
    return 'verified';
  }
  return 'unverified';
}

export function validateVoiceDownloadUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'URL de transferência inválida.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Apenas ligações HTTPS são permitidas para transferir modelos.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs com credenciais embutidas não são permitidas.' };
  }
  if (!ALLOWED_VOICE_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, error: `Servidor não autorizado para modelos de voz: ${parsed.hostname}.` };
  }
  return { ok: true, url: parsed };
}

/**
 * Validates an optional local TTS bridge endpoint (e.g. Chatterbox local sidecar).
 * Strictly limited to loopback addresses with no embedded credentials.
 */
export function validateLocalLoopbackUrl(
  rawUrl: unknown,
  options: { allowEmpty?: boolean } = {}
): { ok: true; endpoint: string } | { ok: false; error: string } {
  if (typeof rawUrl !== 'string') {
    return options.allowEmpty ? { ok: true, endpoint: '' } : { ok: false, error: 'Endereço local inválido.' };
  }
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return options.allowEmpty
      ? { ok: true, endpoint: '' }
      : { ok: false, error: 'Endereço loopback local obrigatório.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Formato de URL inválido (ex.: http://127.0.0.1:8123).' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Use apenas http:// ou https:// em endereços loopback.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Credenciais embutidas no URL loopback não são permitidas.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    return {
      ok: false,
      error: 'O motor TTS local aceita apenas endereços loopback (127.0.0.1, localhost ou [::1]) para manter o áudio offline.',
    };
  }
  return { ok: true, endpoint: trimmed };
}

export type PiperVariant = 'rhasspy-cpp' | 'piper1-gpl' | 'unknown';
export type WhisperVariant = 'whisper-cpp' | 'incompatible-python' | 'unknown';

export function classifyWhisperHelpOutput(helpText: string): {
  variant: WhisperVariant;
  compatible: boolean;
  detail: string;
} {
  const lower = (helpText || '').toLowerCase();
  const looksLikePythonWhisper =
    lower.includes('--model_dir') || lower.includes('--output_format') || lower.includes('--fp16') || lower.includes('faster-whisper');
  const hasWhisperCppFlags =
    (lower.includes('-m ') || lower.includes('--model')) &&
    (lower.includes('-f ') || lower.includes('--file')) &&
    (lower.includes('-otxt') || lower.includes('--output-txt')) &&
    (lower.includes('-of ') || lower.includes('--output-file'));

  if (looksLikePythonWhisper && !lower.includes('-otxt')) {
    return {
      variant: 'incompatible-python',
      compatible: false,
      detail: 'Executável incompatível (parece ser OpenAI Whisper / faster-whisper em Python, não whisper.cpp).',
    };
  }
  if (hasWhisperCppFlags) {
    return {
      variant: 'whisper-cpp',
      compatible: true,
      detail: 'CLI whisper.cpp compatível confirmada.',
    };
  }
  return {
    variant: 'unknown',
    compatible: false,
    detail: 'Executável encontrado, mas as flags de CLI não correspondem ao whisper.cpp esperado.',
  };
}

export const PIPER_EXECUTABLE_NAMES = ['piper', 'piper-tts', 'piper_exe'] as const;

export type PiperArchitecture = 'x64' | 'x86' | 'arm64' | 'unknown';

export interface PiperRuntimeDependencies {
  checked: boolean;
  ok: boolean;
  layout?: 'ohf-libpiper' | 'rhasspy-cpp' | 'unknown';
  architecture: PiperArchitecture | null;
  architectureCompatible: boolean;
  onnxRuntimeDll: string | null;
  onnxRuntimeProvidersSharedDll?: string | null;
  espeakNgDll: string | null;
  espeakNgDataDir: string | null;
  piperDll: string | null;
  piperPhonemizeDll: string | null;
  missing: string[];
  detail: string;
}

export interface PiperCapabilities {
  modelFlag?: '--model' | '-m' | null;
  configFlag?: '--config' | '-c' | null;
  outputFileFlag: '--output-file' | '--output_file' | '-f' | null;
  outputDirFlag?: '--output_dir' | '--output-dir' | '-d' | null;
  lengthScaleFlag: '--length-scale' | '--length_scale' | null;
  noiseScaleFlag: '--noise-scale' | '--noise_scale' | null;
  noiseWidthFlag: '--noise-w-scale' | '--noise_w_scale' | '--noise-w' | '--noise_w' | null;
  sentenceSilenceFlag: '--sentence-silence' | '--sentence_silence' | null;
  speakerFlag?: '--speaker' | '-s' | null;
  volumeFlag: '--volume' | null;
  espeakDataFlag?: '--espeak_data' | '--espeak-data' | null;
  dataDirFlag?: '--data_dir' | '--data-dir' | null;
  g2pwDirFlag?: '--g2pw_dir' | '--g2pw-dir' | null;
  jsonInputFlag?: '--json-input' | '--json_input' | null;
}

export const PIPER_TUGAO_RECOMMENDED_PARAMS = {
  rate: 1.15,
  ttsVolume: 1.0,
  noiseScale: 0.667,
  noiseWidth: 0.8,
  sentenceSilence: 0.2,
} as const;

function hasCliFlag(helpText: string, flag: string): boolean {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[\\s,|/\\[\\]()=])${escaped}(?=$|[\\s,/=\\]\\)<:])`, 'im');
  return re.test(helpText);
}

export function detectPiperCapabilities(helpText: string): PiperCapabilities {
  const text = helpText || '';
  return {
    modelFlag: hasCliFlag(text, '--model')
      ? '--model'
      : hasCliFlag(text, '-m')
        ? '-m'
        : null,
    configFlag: hasCliFlag(text, '--config')
      ? '--config'
      : hasCliFlag(text, '-c')
        ? '-c'
        : null,
    outputFileFlag: hasCliFlag(text, '--output-file')
      ? '--output-file'
      : hasCliFlag(text, '--output_file')
        ? '--output_file'
        : hasCliFlag(text, '-f')
          ? '-f'
          : null,
    outputDirFlag: hasCliFlag(text, '--output_dir')
      ? '--output_dir'
      : hasCliFlag(text, '--output-dir')
        ? '--output-dir'
        : hasCliFlag(text, '-d')
          ? '-d'
          : null,
    lengthScaleFlag: hasCliFlag(text, '--length-scale')
      ? '--length-scale'
      : hasCliFlag(text, '--length_scale')
        ? '--length_scale'
        : null,
    noiseScaleFlag: hasCliFlag(text, '--noise-scale')
      ? '--noise-scale'
      : hasCliFlag(text, '--noise_scale')
        ? '--noise_scale'
        : null,
    noiseWidthFlag: hasCliFlag(text, '--noise-w-scale')
      ? '--noise-w-scale'
      : hasCliFlag(text, '--noise_w_scale')
        ? '--noise_w_scale'
        : hasCliFlag(text, '--noise-w')
          ? '--noise-w'
          : hasCliFlag(text, '--noise_w')
            ? '--noise_w'
            : null,
    sentenceSilenceFlag: hasCliFlag(text, '--sentence-silence')
      ? '--sentence-silence'
      : hasCliFlag(text, '--sentence_silence')
        ? '--sentence_silence'
        : null,
    speakerFlag: hasCliFlag(text, '--speaker')
      ? '--speaker'
      : hasCliFlag(text, '-s')
        ? '-s'
        : null,
    volumeFlag: hasCliFlag(text, '--volume') ? '--volume' : null,
    espeakDataFlag: hasCliFlag(text, '--espeak_data')
      ? '--espeak_data'
      : hasCliFlag(text, '--espeak-data')
        ? '--espeak-data'
        : null,
    dataDirFlag: hasCliFlag(text, '--data_dir')
      ? '--data_dir'
      : hasCliFlag(text, '--data-dir')
        ? '--data-dir'
        : null,
    g2pwDirFlag: hasCliFlag(text, '--g2pw_dir')
      ? '--g2pw_dir'
      : hasCliFlag(text, '--g2pw-dir')
        ? '--g2pw-dir'
        : null,
    jsonInputFlag: hasCliFlag(text, '--json-input')
      ? '--json-input'
      : hasCliFlag(text, '--json_input')
        ? '--json_input'
        : null,
  };
}

export function classifyPiperHelpOutput(helpText: string): {
  variant: PiperVariant;
  compatible: boolean;
  detail: string;
} {
  const text = helpText || '';
  const hasOhfBanner = /(?:ohf-voice\/(?:piper1-gpl|libpiper)|piper1-gpl|libpiper)/i.test(text);
  const hasModelFlag = hasCliFlag(text, '--model') || hasCliFlag(text, '-m');
  const hasOutputFileHyphen = hasCliFlag(text, '--output-file');
  const hasOutputFileUnderscore = hasCliFlag(text, '--output_file');
  const hasOutputFileShort = hasCliFlag(text, '-f');
  const hasInputFileHyphen = hasCliFlag(text, '--input-file');
  const hasLengthScaleHyphen = hasCliFlag(text, '--length-scale');
  const hasLengthScaleUnderscore = hasCliFlag(text, '--length_scale');
  const hasNoiseHyphen =
    hasCliFlag(text, '--noise-scale') ||
    hasCliFlag(text, '--noise-w-scale') ||
    hasCliFlag(text, '--noise-w') ||
    hasCliFlag(text, '--sentence-silence');
  const hasNoiseUnderscore =
    hasCliFlag(text, '--noise_scale') ||
    hasCliFlag(text, '--noise_w_scale') ||
    hasCliFlag(text, '--noise_w') ||
    hasCliFlag(text, '--sentence_silence');
  const hasEspeakDataFlag = hasCliFlag(text, '--espeak_data') || hasCliFlag(text, '--espeak-data');
  const hasDataDirFlag = hasCliFlag(text, '--data_dir') || hasCliFlag(text, '--data-dir');
  const hasG2pwDirFlag = hasCliFlag(text, '--g2pw_dir') || hasCliFlag(text, '--g2pw-dir');

  const hasAnyOutputFlag = hasOutputFileHyphen || hasOutputFileUnderscore || hasOutputFileShort;
  const hasAnySynthesisFlag =
    hasLengthScaleHyphen || hasLengthScaleUnderscore || hasNoiseHyphen || hasNoiseUnderscore;

  // OHF-Voice/piper1-gpl 1.9.3 C++ (libpiper) uses underscore flags (--output_file, --length_scale,
  // --noise_scale, --noise_w, --espeak_data, --data_dir, --g2pw_dir) plus --json-input, while
  // hyphenated CLI builds use --output-file / --length-scale. Recognize both without misclassifying
  // OHF-Voice 1.9.3 C++ as legacy rhasspy/piper.
  const isOhfBannerMatch = hasModelFlag && hasOhfBanner && (hasAnyOutputFlag || hasAnySynthesisFlag);
  const isOhfG2pwMatch = hasModelFlag && hasG2pwDirFlag && hasAnyOutputFlag;
  const isOhfDataDirMatch =
    hasModelFlag && hasOutputFileUnderscore && hasDataDirFlag && hasEspeakDataFlag && hasAnySynthesisFlag;
  const isOhfHyphenMatch =
    hasModelFlag && (hasInputFileHyphen || (hasOutputFileHyphen && (hasLengthScaleHyphen || hasNoiseHyphen)));

  if (isOhfBannerMatch || isOhfG2pwMatch || isOhfDataDirMatch || isOhfHyphenMatch) {
    const styleNote = hasOutputFileUnderscore || hasLengthScaleUnderscore
      ? '--output_file, --length_scale'
      : '--output-file, --length-scale';
    return {
      variant: 'piper1-gpl',
      compatible: true,
      detail: `Variante OHF-Voice/piper1-gpl (libpiper) compatível (texto via stdin UTF-8, ${styleNote}).`,
    };
  }
  if (
    hasModelFlag &&
    (hasOutputFileUnderscore ||
      hasLengthScaleUnderscore ||
      (hasOutputFileUnderscore && hasNoiseUnderscore))
  ) {
    return {
      variant: 'rhasspy-cpp',
      compatible: true,
      detail: 'Variante rhasspy/piper C++ compatível (texto via stdin UTF-8, --output_file, --length_scale).',
    };
  }
  return {
    variant: 'unknown',
    compatible: false,
    detail: 'Executável Piper encontrado, mas a CLI não corresponde a rhasspy/piper nem OHF-Voice/piper1-gpl (libpiper).',
  };
}

function evaluatePiperSemver(majorRaw: string, minorRaw: string, patchRaw?: string): {
  version: string;
  meetsPiper15: boolean;
} | null {
  const major = Number(majorRaw);
  const minor = Number(minorRaw);
  const patch = patchRaw !== undefined ? Number(patchRaw) : 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  const version = patchRaw !== undefined ? `${major}.${minor}.${patch}` : `${major}.${minor}`;
  const meetsPiper15 = major > 1 || (major === 1 && minor >= 5);
  return { version, meetsPiper15 };
}

export function parsePiperVersionOutput(rawOutput: string): {
  version: string | null;
  meetsPiper15: boolean | null;
} {
  const text = (rawOutput || '').trim();
  if (!text) return { version: null, meetsPiper15: null };

  // 1. Prioritize version tokens explicitly attached to Piper / piper_exe / libpiper / piper1-gpl
  // (e.g. "piper 1.9.3", "piper_exe 1.9.3", "libpiper version: 1.9.3", "OHF-Voice/piper1-gpl v1.9.3",
  // "Piper 1.2.0 (onnx 1.16)", "espeak-ng 1.51 / piper 1.2.0", "piper1-gpl v1.5.0-rc1").
  // Require a boundary separator after the product name so dependency names like "piper-onnx" never match.
  const piperLabeledRe =
    /(?:\b(?:ohf-voice\/)?(?:piper(?:1-gpl|-tts|_tts|_exe)?|libpiper)(?:\.exe)?)(?=[\s:=(\]]|$)(?:[\s:]+(?:version|ver\.?))?(?:[\s:=(\[]+)v?(?:(20\d{2}\.\d{1,2}\.\d{1,2}(?:-\d+)?)|(\d{1,3})\.(\d{1,3})(?:\.(\d{1,3}))?)(?:[-+][a-z0-9._-]+)?(?=$|[^.\d])/gi;
  const labeledMatch = piperLabeledRe.exec(text);
  if (labeledMatch) {
    if (labeledMatch[1]) {
      return { version: labeledMatch[1], meetsPiper15: false };
    }
    const parsed = evaluatePiperSemver(labeledMatch[2], labeledMatch[3], labeledMatch[4]);
    if (parsed) return parsed;
  }

  // 2. If Piper is NOT unambiguously labeled, only accept a clean standalone version string
  // (e.g. "1.9.3", "v1.5.0", "2023.11.14-2", "version: 1.9.3") with no dependency/tool text.
  const standaloneDateMatch = text.match(/^(?:(?:version|ver\.?)\s*[:=]?\s+)?v?(20\d{2}\.\d{1,2}\.\d{1,2}(?:-\d+)?)$/i);
  if (standaloneDateMatch) {
    return { version: standaloneDateMatch[1], meetsPiper15: false };
  }

  const standaloneSemverMatch = text.match(
    /^(?:(?:version|ver\.?)\s*[:=]?\s+)?v?(\d{1,3})\.(\d{1,3})(?:\.(\d{1,3}))?(?:[-+][a-z0-9._-]+)?$/i
  );
  if (standaloneSemverMatch) {
    const parsed = evaluatePiperSemver(
      standaloneSemverMatch[1],
      standaloneSemverMatch[2],
      standaloneSemverMatch[3]
    );
    if (parsed) return parsed;
  }

  // Reject ambiguous outputs or dependency-only versions (e.g. onnxruntime / espeak-ng / "piper ready (onnx 1.16.0)")
  return { version: null, meetsPiper15: null };
}

export function classifyEspeakHelpOutput(helpText: string): {
  variant: 'espeak-ng' | 'espeak' | 'unknown';
  compatible: boolean;
  detail: string;
} {
  const lower = (helpText || '').toLowerCase();
  const hasWavOutFlag = /(?:^|\s)-w(?:\s|<|$)/m.test(lower);
  const hasVoiceFlag = /(?:^|\s)-v(?:\s|<|$)/m.test(lower) || lower.includes('--voices');
  const hasSpeedOrPitchOrFile =
    /(?:^|\s)-s(?:\s|<|$)/m.test(lower) ||
    /(?:^|\s)-p(?:\s|<|$)/m.test(lower) ||
    /(?:^|\s)-f(?:\s|<|$)/m.test(lower);
  if (hasWavOutFlag && hasVoiceFlag && hasSpeedOrPitchOrFile) {
    const variant = lower.includes('espeak-ng') || lower.includes('espeak ng') ? 'espeak-ng' : 'espeak';
    return {
      variant,
      compatible: true,
      detail: `CLI ${variant} compatível confirmada (-v, -s, -p, -f, -w).`,
    };
  }
  return {
    variant: 'unknown',
    compatible: false,
    detail: 'Executável eSpeak encontrado, mas as flags de CLI (-w, -v, -s/-p/-f) não foram confirmadas.',
  };
}

export function deriveModelReadiness(
  entry: CuratedVoiceModelEntry,
  installed: boolean,
  engineStatus: {
    executableFound?: boolean;
    compatible?: boolean;
    available?: boolean;
    version?: string | null;
    meetsMinPiperVersion?: boolean | null;
  }
): { state: VoiceModelReadinessState; label: string } {
  if (entry.requiresExternalRuntime) {
    return engineStatus.available
      ? { state: 'ready_offline', label: 'Serviço local acessível' }
      : { state: 'external_service_required', label: 'Serviço externo local necessário' };
  }
  if (entry.downloadDisabled && !installed) {
    return { state: 'restricted', label: 'Restrito (transferência desativada)' };
  }
  if (!installed) {
    return { state: 'model_missing', label: 'Modelo não instalado' };
  }
  if (!engineStatus.executableFound) {
    return { state: 'engine_missing', label: 'Modelo instalado, mas motor não encontrado' };
  }
  if (engineStatus.compatible === false) {
    return { state: 'engine_incompatible', label: 'Motor encontrado, mas incompatível' };
  }
  if (entry.minPiperVersion && entry.engineId === 'piper') {
    if (engineStatus.meetsMinPiperVersion === false) {
      return {
        state: 'engine_incompatible',
        label: engineStatus.version
          ? `Requer Piper >= ${entry.minPiperVersion} (instalado: ${engineStatus.version})`
          : `Requer Piper >= ${entry.minPiperVersion} (versão instalada incompatível)`,
      };
    }
    if (engineStatus.meetsMinPiperVersion !== true) {
      return {
        state: 'engine_incompatible',
        label: `Versão do Piper não confirmada (requer >= ${entry.minPiperVersion})`,
      };
    }
  }
  if (!engineStatus.compatible) {
    return { state: 'engine_missing', label: 'Modelo instalado, mas motor não encontrado' };
  }
  return { state: 'ready_offline', label: 'Pronto para inferência offline' };
}

export function assessVoiceModelForHardware(
  entry: CuratedVoiceModelEntry,
  hardware: { totalRamGb: number; vramGb: number; hasGpu: boolean },
  status: {
    installed: boolean;
    externalDetected: boolean;
    installPath: string | null;
    activeJob: VoiceDownloadJob | null;
    engineExecutableFound?: boolean;
    engineCompatible?: boolean;
    engineAvailable?: boolean;
    engineVersion?: string | null;
    meetsMinPiperVersion?: boolean | null;
  }
): AssessedVoiceModelItem {
  const ramGb = Math.max(0, hardware.totalRamGb || 0);
  const vramGb = Math.max(0, hardware.vramGb || 0);
  let compatibility: VoiceModelCompatibility = 'compatible';
  let compatibilityReason = 'Compatível com o hardware detetado.';

  if (entry.ramRequiredGb > 0 && ramGb > 0 && entry.ramRequiredGb > ramGb * 0.9) {
    compatibility = 'exceeds_ram';
    compatibilityReason = `Excede a RAM segura disponível (~${entry.ramRequiredGb.toFixed(1)} GB necessários vs ${ramGb.toFixed(1)} GB).`;
  } else if (entry.requiresExternalRuntime && (!hardware.hasGpu || vramGb < entry.vramRequiredGb)) {
    compatibility = 'tight';
    compatibilityReason = `Requer GPU dedicada com ~${entry.vramRequiredGb.toFixed(0)} GB VRAM e runtime externo.`;
  } else if (entry.supportsGpu && entry.vramRequiredGb > 0 && hardware.hasGpu && vramGb >= entry.vramRequiredGb + 0.5) {
    compatibility = 'recommended';
    compatibilityReason = entry.supportsPtPt
      ? 'Recomendado: cabe confortavelmente na GPU e suporta Português (pt-PT).'
      : 'Recomendado para a GPU detetada.';
  } else if (!entry.supportsGpu && entry.supportsCpu && entry.supportsPtPt) {
    compatibility = 'recommended';
    compatibilityReason = 'Recomendado: execução rápida em CPU offline com Português (pt-PT).';
  } else if (entry.supportsCpu) {
    compatibility = 'compatible';
    compatibilityReason = hardware.hasGpu
      ? 'Compatível (executa em CPU ou GPU com offload).'
      : 'Compatível em modo CPU (sem GPU dedicada detetada).';
  }

  const engineAvailable = Boolean(status.engineAvailable);
  const engineCompatible = Boolean(status.engineCompatible);
  const readiness = deriveModelReadiness(entry, status.installed, {
    executableFound: status.engineExecutableFound,
    compatible: engineCompatible,
    available: engineAvailable,
    version: status.engineVersion ?? null,
    meetsMinPiperVersion: status.meetsMinPiperVersion ?? null,
  });

  return {
    ...entry,
    installed: status.installed,
    externalDetected: status.externalDetected,
    installPath: status.installPath,
    compatibility,
    compatibilityReason,
    engineAvailable,
    engineCompatible,
    engineVersion: status.engineVersion ?? null,
    meetsMinPiperVersion: status.meetsMinPiperVersion ?? null,
    readinessState: readiness.state,
    readinessLabel: readiness.label,
    checksumStatus: getModelChecksumStatus(entry),
    activeJob: status.activeJob,
  };
}

export function isVoiceCloningAllowed(settings: {
  voiceCloningConsent?: boolean;
  useReferenceAudio?: boolean;
}): boolean {
  if (!settings.useReferenceAudio) return true;
  return Boolean(settings.voiceCloningConsent);
}

export function sanitizeAudioMimeType(raw: unknown): 'audio/wav' | 'audio/webm' | 'audio/ogg' | 'audio/mpeg' | 'audio/mp4' | null {
  if (typeof raw !== 'string') return null;
  const base = raw.split(';')[0].trim().toLowerCase();
  if (base === 'audio/wav' || base === 'audio/x-wav' || base === 'audio/wave') return 'audio/wav';
  if (base === 'audio/webm') return 'audio/webm';
  if (base === 'audio/ogg') return 'audio/ogg';
  if (base === 'audio/mpeg' || base === 'audio/mp3') return 'audio/mpeg';
  if (base === 'audio/mp4' || base === 'audio/m4a' || base === 'audio/x-m4a') return 'audio/mp4';
  return null;
}

export function audioExtensionForMime(mime: string): string {
  switch (mime) {
    case 'audio/wav':
      return '.wav';
    case 'audio/webm':
      return '.webm';
    case 'audio/ogg':
      return '.ogg';
    case 'audio/mpeg':
      return '.mp3';
    case 'audio/mp4':
      return '.m4a';
    default:
      return '.audio';
  }
}

function sanitizePiperSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '');
}

function encodeHfRepoPath(repoRelPath: string): string {
  return repoRelPath
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function mapLangCodeToAppLang(langCode: string): VoiceLanguageCode | 'multi' {
  const norm = langCode.replace('_', '-');
  const lower = norm.toLowerCase();
  if (lower.startsWith('pt-pt')) return 'pt-PT';
  if (lower.startsWith('pt')) return 'pt-PT';
  if (lower.startsWith('en-gb')) return 'en-GB';
  if (lower.startsWith('en-us') || lower.startsWith('en')) return 'en-US';
  if (lower.startsWith('es')) return 'es-ES';
  if (lower.startsWith('fr')) return 'fr-FR';
  return 'multi';
}

export function parsePiperVoicesRegistryJson(
  rawJson: unknown,
  options: { maxEntries?: number } = {}
): CuratedVoiceModelEntry[] {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return [];
  }
  const maxEntries = Math.max(1, Math.min(2000, Math.trunc(options.maxEntries ?? 600)));
  const entries: CuratedVoiceModelEntry[] = [];
  const seenIds = new Set<string>();

  for (const [key, value] of Object.entries(rawJson as Record<string, unknown>)) {
    if (entries.length >= maxEntries) break;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const rec = value as Record<string, unknown>;
    const langObj =
      rec.language && typeof rec.language === 'object' && !Array.isArray(rec.language)
        ? (rec.language as Record<string, unknown>)
        : {};
    const rawCode = typeof langObj.code === 'string' && langObj.code.trim() ? langObj.code.trim() : '';
    const langCode = rawCode.replace('_', '-');
    const langRegion = typeof langObj.region === 'string' ? langObj.region.trim() : '';
    const langFamily = typeof langObj.family === 'string' ? langObj.family.trim() : '';
    const langNameNative =
      typeof langObj.name_native === 'string'
        ? langObj.name_native.trim()
        : typeof langObj.name_english === 'string'
          ? langObj.name_english.trim()
          : langCode;

    const qualityRaw = typeof rec.quality === 'string' ? rec.quality.trim().toLowerCase() : 'medium';
    const quality: 'x_low' | 'low' | 'medium' | 'high' =
      qualityRaw === 'x_low' || qualityRaw === 'low' || qualityRaw === 'high' ? qualityRaw : 'medium';
    const qualityTier: 'compact' | 'balanced' | 'high' =
      quality === 'x_low' || quality === 'low' ? 'compact' : quality === 'high' ? 'high' : 'balanced';

    const voiceName = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : key;
    const slugKey = sanitizePiperSlug(key);
    if (!slugKey) continue;
    const id = `piper-${slugKey}`.slice(0, 64).replace(/[-._]+$/, '');
    if (!id || seenIds.has(id) || !validateVoiceModelId(id).ok) continue;

    const filesObj =
      rec.files && typeof rec.files === 'object' && !Array.isArray(rec.files)
        ? (rec.files as Record<string, unknown>)
        : {};

    let onnxRelPath: string | null = null;
    let onnxMeta: Record<string, unknown> = {};
    let jsonRelPath: string | null = null;
    let jsonMeta: Record<string, unknown> = {};
    let modelCardRelPath: string | null = null;
    let modelCardMeta: Record<string, unknown> = {};

    for (const [relPath, fileVal] of Object.entries(filesObj)) {
      if (relPath.includes('..') || relPath.startsWith('/') || relPath.includes('\\')) continue;
      const meta =
        fileVal && typeof fileVal === 'object' && !Array.isArray(fileVal)
          ? (fileVal as Record<string, unknown>)
          : {};
      if (relPath.endsWith('.onnx') && !onnxRelPath) {
        onnxRelPath = relPath;
        onnxMeta = meta;
      } else if (relPath.endsWith('.onnx.json') && !jsonRelPath) {
        jsonRelPath = relPath;
        jsonMeta = meta;
      } else if (relPath.endsWith('MODEL_CARD') && !modelCardRelPath) {
        modelCardRelPath = relPath;
        modelCardMeta = meta;
      }
    }

    if (!onnxRelPath || !jsonRelPath) continue;

    const onnxBase = onnxRelPath.split('/').pop() ?? '';
    const jsonBase = jsonRelPath.split('/').pop() ?? '';
    if (!onnxBase.endsWith('.onnx') || !jsonBase.endsWith('.onnx.json')) continue;

    const baseHfUrl = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/';
    const onnxBytes =
      typeof onnxMeta.size_bytes === 'number' && Number.isFinite(onnxMeta.size_bytes) && onnxMeta.size_bytes > 0
        ? Math.round(onnxMeta.size_bytes)
        : quality === 'high'
          ? 110_000_000
          : quality === 'low' || quality === 'x_low'
            ? 25_000_000
            : 63_000_000;
    const jsonBytes =
      typeof jsonMeta.size_bytes === 'number' && Number.isFinite(jsonMeta.size_bytes) && jsonMeta.size_bytes > 0
        ? Math.round(jsonMeta.size_bytes)
        : 8_192;
    const onnxMd5 =
      typeof onnxMeta.md5_digest === 'string' && /^[a-f0-9]{32}$/i.test(onnxMeta.md5_digest)
        ? onnxMeta.md5_digest.toLowerCase()
        : undefined;
    const jsonMd5 =
      typeof jsonMeta.md5_digest === 'string' && /^[a-f0-9]{32}$/i.test(jsonMeta.md5_digest)
        ? jsonMeta.md5_digest.toLowerCase()
        : undefined;

    const artifacts: VoiceModelDownloadArtifact[] = [
      {
        filename: onnxBase,
        url: `${baseHfUrl}${encodeHfRepoPath(onnxRelPath)}`,
        approxBytes: onnxBytes,
        maxBytes: Math.max(Math.ceil(onnxBytes * 1.15), onnxBytes + 2 * 1024 * 1024),
        ...(onnxMd5 ? { md5: onnxMd5 } : {}),
        checksumStatus: 'unverified',
        checksumSource: onnxMd5
          ? 'rhasspy/piper-voices voices.json (MD5 oficial; SHA-256 não fornecido)'
          : 'rhasspy/piper-voices voices.json',
      },
      {
        filename: jsonBase,
        url: `${baseHfUrl}${encodeHfRepoPath(jsonRelPath)}`,
        approxBytes: jsonBytes,
        maxBytes: Math.max(jsonBytes * 4, 2 * 1024 * 1024),
        ...(jsonMd5 ? { md5: jsonMd5 } : {}),
        checksumStatus: 'unverified',
        checksumSource: jsonMd5
          ? 'rhasspy/piper-voices voices.json (MD5 oficial; SHA-256 não fornecido)'
          : 'rhasspy/piper-voices voices.json',
      },
    ];

    let modelCardUrl: string | undefined;
    if (modelCardRelPath) {
      modelCardUrl = `${baseHfUrl}${encodeHfRepoPath(modelCardRelPath)}`;
      const cardBytes =
        typeof modelCardMeta.size_bytes === 'number' &&
        Number.isFinite(modelCardMeta.size_bytes) &&
        modelCardMeta.size_bytes > 0
          ? Math.round(modelCardMeta.size_bytes)
          : 4_096;
      artifacts.push({
        filename: 'MODEL_CARD',
        url: modelCardUrl,
        approxBytes: cardBytes,
        maxBytes: Math.max(cardBytes * 4, 512 * 1024),
        optional: true,
        checksumStatus: 'external',
        checksumSource: 'rhasspy/piper-voices MODEL_CARD (opcional)',
      });
    }

    // Never infer gender from voice names — only honor explicit metadata when present.
    const rawGender = typeof rec.gender === 'string' ? rec.gender.trim().toLowerCase() : '';
    const gender: 'male' | 'female' | 'neutral' | 'unspecified' =
      rawGender === 'male' || rawGender === 'female' || rawGender === 'neutral' ? rawGender : 'unspecified';

    const numSpeakers =
      typeof rec.num_speakers === 'number' && Number.isFinite(rec.num_speakers) && rec.num_speakers >= 1
        ? Math.trunc(rec.num_speakers)
        : 1;
    const speakerIdMap: Record<string, number> = {};
    if (rec.speaker_id_map && typeof rec.speaker_id_map === 'object' && !Array.isArray(rec.speaker_id_map)) {
      for (const [spkName, spkIdx] of Object.entries(rec.speaker_id_map as Record<string, unknown>)) {
        if (typeof spkIdx === 'number' && Number.isInteger(spkIdx) && spkIdx >= 0) {
          speakerIdMap[spkName] = spkIdx;
        }
      }
    }

    const appLang = mapLangCodeToAppLang(langCode || langFamily || 'en');
    const supportsPtPt = langCode.toLowerCase().startsWith('pt-pt');
    const isPtBr = langCode.toLowerCase().startsWith('pt-br');
    const sizeMb = Math.max(1, Math.round((onnxBytes + jsonBytes) / (1024 * 1024)));
    const ramRequiredGb = quality === 'high' ? 1.5 : quality === 'medium' ? 1.0 : 0.6;
    const displayRegion = langCode || [langFamily, langRegion].filter(Boolean).join('-') || 'multi';
    const prettyVoice = voiceName.charAt(0).toUpperCase() + voiceName.slice(1);

    seenIds.add(id);
    entries.push({
      id,
      kind: 'tts',
      engineId: 'piper',
      name: `Piper · ${prettyVoice} (${displayRegion}, ${quality})`,
      languages: appLang === 'multi' ? ['pt-PT', 'en-GB'] : [appLang],
      primaryLanguage: appLang,
      languageVariant: displayRegion,
      gender,
      quality,
      numSpeakers,
      ...(Object.keys(speakerIdMap).length > 0 ? { speakerIdMap } : {}),
      ...(modelCardUrl ? { modelCardUrl } : {}),
      dynamicCatalog: true,
      supportsPtPt,
      ...(isPtBr
        ? {
            ptPtNote:
              'Português do Brasil (pt-BR), não Europeu (pt-PT). Para pt-PT utilize pt_PT-tugao-medium.',
          }
        : {}),
      sizeMb,
      ramRequiredGb,
      vramRequiredGb: 0,
      supportsCpu: true,
      supportsGpu: false,
      license: 'Verificar MODEL_CARD (catálogo rhasspy/piper-voices)',
      engineLicense: 'GPL-3.0 (piper1-gpl externo) / MIT (rhasspy/piper legado)',
      weightsLicense: 'Verificar MODEL_CARD oficial',
      commercialUse: 'external_check',
      licenseNote:
        'Modelo proveniente do índice oficial rhasspy/piper-voices. Consulte o MODEL_CARD antes de uso comercial.',
      sourceProject: 'rhasspy/piper-voices',
      qualityTier,
      summary: `Voz Piper (${langNameNative || displayRegion}) · qualidade ${quality}${numSpeakers > 1 ? ` · ${numSpeakers} speakers` : ''}.`,
      artifacts,
    });
  }

  return entries;
}

export interface PiperModelCompatibilityReport {
  modelId: string;
  compatibleWithPiper193: boolean;
  compatibleWithLegacy: boolean;
  onnxFormatValid: boolean | null;
  jsonConfigValid: boolean | null;
  phonemeType: string | null;
  languageCode: string | null;
  espeakDataRequired: boolean;
  espeakDataFound: boolean | null;
  ramRequiredGb: number;
  ramSufficient: boolean;
  notes: string[];
}

export function assessPiperModelCompatibility(
  entry: CuratedVoiceModelEntry,
  options: {
    piperVariant?: PiperVariant | null;
    piperVersion?: string | null;
    meetsPiper15?: boolean | null;
    espeakDataFound?: boolean | null;
    availableRamGb?: number | null;
    onnxFormatValid?: boolean | null;
    jsonConfigValid?: boolean | null;
    phonemeType?: string | null;
    languageCode?: string | null;
  } = {}
): PiperModelCompatibilityReport {
  const notes: string[] = [];
  const phonemeType = options.phonemeType ?? entry.phonemeType ?? 'espeak';
  const espeakDataRequired = phonemeType.toLowerCase().includes('espeak');
  const requiresPiper15 = Boolean(entry.minPiperVersion);

  const compatibleWithPiper193 = options.onnxFormatValid !== false && options.jsonConfigValid !== false;
  let compatibleWithLegacy = !requiresPiper15 && options.onnxFormatValid !== false && options.jsonConfigValid !== false;
  if (requiresPiper15) {
    compatibleWithLegacy = false;
    notes.push(`Requer Piper >= ${entry.minPiperVersion} (incompatível com binários legados < 1.5).`);
  }

  if (options.espeakDataFound === false && espeakDataRequired) {
    notes.push('Diretório espeak-ng-data não encontrado junto ao executável Piper.');
  }
  if (options.onnxFormatValid === false) {
    notes.push('Ficheiro .onnx falhou validação estrutural.');
  }
  if (options.jsonConfigValid === false) {
    notes.push('Ficheiro .onnx.json inválido ou em falta.');
  }
  if (options.piperVariant === 'rhasspy-cpp' && options.meetsPiper15 === false && requiresPiper15) {
    notes.push(`Versão Piper instalada (${options.piperVersion || '< 1.5'}) é anterior ao mínimo exigido.`);
  }

  const ramSufficient =
    typeof options.availableRamGb === 'number' && options.availableRamGb > 0
      ? options.availableRamGb >= entry.ramRequiredGb
      : true;
  if (!ramSufficient) {
    notes.push(`RAM estimada insuficiente (${entry.ramRequiredGb} GB recomendados).`);
  }

  return {
    modelId: entry.id,
    compatibleWithPiper193,
    compatibleWithLegacy,
    onnxFormatValid: options.onnxFormatValid ?? null,
    jsonConfigValid: options.jsonConfigValid ?? null,
    phonemeType,
    languageCode: options.languageCode ?? entry.languageVariant ?? (entry.primaryLanguage === 'multi' ? null : entry.primaryLanguage),
    espeakDataRequired,
    espeakDataFound: options.espeakDataFound ?? null,
    ramRequiredGb: entry.ramRequiredGb,
    ramSufficient,
    notes,
  };
}

export function classifyVoiceRuntimeError(rawMessage: string): {
  code: 'oom' | 'missing_binary' | 'missing_model' | 'device_unavailable' | 'timeout' | 'cancelled' | 'consent_required' | 'unsupported_format' | 'unknown';
  message: string;
} {
  const lower = rawMessage.toLowerCase();
  if (/abort|cancel/.test(lower)) {
    return { code: 'cancelled', message: 'Operação de voz cancelada pelo utilizador.' };
  }
  if (/out of memory|cudamalloc|enomem|oom|insufficient memory/.test(lower)) {
    return {
      code: 'oom',
      message: 'Memória RAM/VRAM insuficiente. Tente um modelo mais leve ou ative o modo CPU.',
    };
  }
  if (/enoent|not found on path|não encontrado|binary/.test(lower)) {
    return {
      code: 'missing_binary',
      message: rawMessage.trim() || 'Executável local do motor de voz não encontrado.',
    };
  }
  if (/not installed|modelo não instalado|missing model/.test(lower)) {
    return {
      code: 'missing_model',
      message: rawMessage.trim() || 'Modelo de voz não instalado. Transfira-o no gestor de modelos.',
    };
  }
  if (/permission|notallowed|notfounderror|microphone|microfone|device/.test(lower)) {
    return {
      code: 'device_unavailable',
      message: 'Microfone indisponível ou permissão negada no sistema.',
    };
  }
  if (/timeout|timed out|etimedout/.test(lower)) {
    return { code: 'timeout', message: 'A operação de voz excedeu o tempo limite.' };
  }
  if (/consent|consentimento/.test(lower)) {
    return {
      code: 'consent_required',
      message: 'Clonagem de voz bloqueada: requer consentimento explícito do utilizador.',
    };
  }
  if (/riff|wav|16000|pcm|unsupported format|formato/.test(lower)) {
    return {
      code: 'unsupported_format',
      message: rawMessage.trim() || 'Formato de áudio incompatível.',
    };
  }
  return { code: 'unknown', message: rawMessage.trim() || 'Erro inesperado no motor de voz offline.' };
}

export function formatVoiceBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
