import type {
  PiperCapabilities,
  SttEngineId,
  SttLanguageMode,
  SttQualityProfile,
  TtsEngineId,
  VoiceLanguageCode,
} from '../../src/shared/voiceCatalog';

export interface VoiceHardwareSnapshot {
  totalRamGb: number;
  availableRamGb: number;
  cpuModel: string;
  cpuUsagePct: number;
  gpuModel: string;
  vramGb: number;
  vramUsedGb: number | null;
  hasGpu: boolean;
}

export type VoiceProbeStatus =
  | 'ready'
  | 'model_missing'
  | 'unavailable'
  | 'incompatible'
  | 'external_not_configured'
  | 'planned';

export interface VoiceEngineProbeResult {
  id: SttEngineId | TtsEngineId;
  kind: 'stt' | 'tts';
  available: boolean;
  executableFound: boolean;
  executablePath: string | null;
  variant?: string | null;
  version?: string | null;
  meetsPiper15?: boolean | null;
  capabilities?: PiperCapabilities | null;
  compatible: boolean;
  modelInstalled?: boolean;
  canRunInference?: boolean;
  endpoint?: string | null;
  mode: 'builtin-renderer' | 'local-cli-subprocess' | 'local-loopback-http';
  status: VoiceProbeStatus;
  detail: string;
}

export interface SttTranscribeRequest {
  requestId: string;
  audioBuffer: Buffer;
  mimeType: string;
  engineId: SttEngineId;
  modelId: string;
  languageMode: SttLanguageMode;
  language: VoiceLanguageCode;
  quality: SttQualityProfile;
  useCpuFallback?: boolean;
  signal?: AbortSignal;
}

export interface SttTranscribeResult {
  ok: boolean;
  requestId: string;
  text: string;
  detectedLanguage?: string | null;
  engineId: SttEngineId;
  modelId: string;
  durationMs: number;
  errorCode?: string;
  error?: string;
  fallbackSuggested?: 'web-speech' | null;
}

export interface TtsSynthesizeRequest {
  requestId: string;
  text: string;
  engineId: TtsEngineId;
  modelId: string;
  language: VoiceLanguageCode;
  voiceName?: string;
  rate: number;
  pitch: number;
  expressiveness?: number;
  noiseScale?: number;
  noiseWidth?: number;
  sentenceSilence?: number;
  volume?: number;
  applyPiperVolume?: boolean;
  disableTextNormalization?: boolean;
  useCpuFallback?: boolean;
  chatterboxEndpoint?: string;
  voiceCloningConsent?: boolean;
  useReferenceAudio?: boolean;
  signal?: AbortSignal;
}

export interface TtsSynthesizeResult {
  ok: boolean;
  requestId: string;
  mode: 'audio' | 'renderer';
  engineId: TtsEngineId;
  modelId: string;
  mimeType?: string;
  audioBuffer?: Buffer;
  durationMs: number;
  errorCode?: string;
  error?: string;
  notice?: string;
}

export interface SttEngineAdapter {
  readonly id: SttEngineId;
  probe(): Promise<VoiceEngineProbeResult>;
  transcribe(req: SttTranscribeRequest): Promise<SttTranscribeResult>;
}

export interface TtsEngineAdapter {
  readonly id: TtsEngineId;
  probe(options?: { chatterboxEndpoint?: string }): Promise<VoiceEngineProbeResult>;
  synthesize(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
}

export type ExecFileRunner = (
  file: string,
  args: string[],
  options: { timeoutMs?: number; signal?: AbortSignal; maxBuffer?: number; stdin?: string | Buffer }
) => Promise<{ stdout: string; stderr: string }>;
