import {
  decodePcm16Channels,
  encodePcm16WavChannels,
  normalizeWavToPcm16,
  parsePcmWavHeader,
} from './voiceWav';

export type VoiceAudioEffectPreset =
  | 'none'
  | 'natural'
  | 'subtle_warm'
  | 'deep'
  | 'dark'
  | 'warm'
  | 'radio'
  | 'studio'
  | 'cinematic'
  | 'robotic'
  | 'vintage'
  | 'distorted'
  | 'whisper_like'
  | 'authoritative'
  | 'soft';

export type VoiceNoiseType = 'white' | 'pink' | 'brown';

export interface VoiceAudioProcessingConfig {
  enabled: boolean;
  /** Optional named effect tag for UI clarity. */
  effectPreset: VoiceAudioEffectPreset;
  /** Soft peak protection / limiter when gain or EQ raises peaks near full scale. */
  normalizePeak: boolean;

  // --- Vocal Identity ---
  /** Enable/disable vocal identity stage cleanly. */
  vocalIdentityEnabled: boolean;
  /** Duration-preserving pitch shift in semitones (-12..+12). */
  pitchSemitones: number;
  /** Independent spectral-envelope formant shift in semitones (-6..+6). */
  formantShiftSemitones: number;
  /** Chest-resonance depth boost (0..1). */
  voiceDepth: number;
  /** Upper-harmonic vocal brilliance / air (-12..+12 dB). */
  vocalBrightness: number;
  /** Even-harmonic vocal warmth (0..1). */
  vocalWarmth: number;
  /** Articulation / consonant presence (0..1). */
  vocalPresence: number;
  /** Mud reduction + upper-mid clarity (0..1). */
  vocalClarity: number;

  // --- EQ & Tonality ---
  /** Enable/disable EQ & tonality stage. */
  eqEnabled: boolean;
  /** Legacy low-shelf EQ gain around 220 Hz (-12..+12 dB) kept for backwards compat. */
  lowGainDb: number;
  /** Legacy high-shelf EQ gain around 3200 Hz (-12..+12 dB) kept for backwards compat. */
  highGainDb: number;
  /** 5-band Graphic EQ: Bass ~90 Hz (-12..+12 dB). */
  bassGainDb: number;
  /** 5-band Graphic EQ: Low-Mid ~280 Hz (-12..+12 dB). */
  lowMidGainDb: number;
  /** 5-band Graphic EQ: Mid ~1000 Hz (-12..+12 dB). */
  midGainDb: number;
  /** 5-band Graphic EQ: High-Mid ~3500 Hz (-12..+12 dB). */
  highMidGainDb: number;
  /** 5-band Graphic EQ: Treble ~8000 Hz (-12..+12 dB). */
  trebleGainDb: number;
  /** Articulation presence band ~4500 Hz (-12..+12 dB). */
  presenceDb: number;
  /** Air / brightness shelf ~6500 Hz (-12..+12 dB). */
  brightnessDb: number;
  /** Analog warmth peaking ~180 Hz (-12..+12 dB). */
  warmthDb: number;
  /** High-pass Butterworth filter toggle & cutoff Hz (20..500 Hz). */
  highPassEnabled: boolean;
  highPassHz: number;
  /** Low-pass Butterworth filter toggle & cutoff Hz (1000..12000 Hz). */
  lowPassEnabled: boolean;
  lowPassHz: number;

  // --- Audio Effects (each individually toggleable + master Dry/Wet) ---
  /** Deterministic acoustic noise bed generator. */
  noiseEnabled: boolean;
  noiseType: VoiceNoiseType;
  noiseMix: number;
  /** Schroeder/Freeverb room reverberation. */
  reverbEnabled: boolean;
  reverbMix: number;
  roomSize: number;
  /** Feedback delay echo effect. */
  echoEnabled: boolean;
  echoMix: number;
  echoDelayMs: number;
  echoFeedback: number;
  /** Overdrive waveshaping distortion. */
  distortionEnabled: boolean;
  distortionAmount: number;
  /** Smooth tape/tube harmonic saturation. */
  saturationEnabled: boolean;
  saturationAmount: number;
  /** Dynamic range compressor. */
  compressionEnabled: boolean;
  compressionAmount: number;
  /** Brickwall peak limiter toggle. */
  limiterEnabled: boolean;
  /** Controlled ring-modulation metallic robotic blend (0..1). */
  roboticEnabled: boolean;
  roboticAmount: number;
  /** Mid/Side stereo width (0 = mono folddown, 1 = natural, 2 = wide stereo). */
  stereoWidthEnabled: boolean;
  stereoWidth: number;
  /** Master dry/wet mix across vocal/EQ/effects (0 = 100% dry, 1 = 100% processed). */
  dryWet: number;

  // --- Dynamics & Behavior ---
  /** Gain multiplier applied cleanly to PCM samples (0..1.5). */
  volume: number;
  /** Dynamic range control (0 = compressed, 0.5 = neutral, 1 = expanded). */
  dynamicRange: number;
  /** Dynamics envelope attack time in milliseconds (1..200). */
  attackMs: number;
  /** Dynamics envelope release time in milliseconds (20..1000). */
  releaseMs: number;
  /** Output loudness gain/trim in dB (-12..+12), protected by limiter. */
  loudnessDb: number;
  /** Prepend exact silence before speech in milliseconds (0..1500). */
  pauseBeforeMs: number;
  /** Append exact silence after speech in milliseconds (0..1500). */
  pauseAfterMs: number;
  /** Extra DSP silence inserted at detected inter-sentence gaps in milliseconds (0..1000). */
  interSentencePauseMs: number;
}

export const DEFAULT_AUDIO_PROCESSING: VoiceAudioProcessingConfig = {
  enabled: false,
  effectPreset: 'none',
  normalizePeak: true,

  vocalIdentityEnabled: true,
  pitchSemitones: 0,
  formantShiftSemitones: 0,
  voiceDepth: 0,
  vocalBrightness: 0,
  vocalWarmth: 0,
  vocalPresence: 0,
  vocalClarity: 0,

  eqEnabled: true,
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
  highPassHz: 80,
  lowPassEnabled: false,
  lowPassHz: 8000,

  noiseEnabled: false,
  noiseType: 'pink',
  noiseMix: 0.03,
  reverbEnabled: false,
  reverbMix: 0.2,
  roomSize: 0.45,
  echoEnabled: false,
  echoMix: 0.2,
  echoDelayMs: 180,
  echoFeedback: 0.28,
  distortionEnabled: false,
  distortionAmount: 0.25,
  saturationEnabled: false,
  saturationAmount: 0.25,
  compressionEnabled: false,
  compressionAmount: 0.4,
  limiterEnabled: true,
  roboticEnabled: true,
  roboticAmount: 0,
  stereoWidthEnabled: false,
  stereoWidth: 1.0,
  dryWet: 1.0,

  volume: 1.0,
  dynamicRange: 0.5,
  attackMs: 12,
  releaseMs: 140,
  loudnessDb: 0,
  pauseBeforeMs: 0,
  pauseAfterMs: 0,
  interSentencePauseMs: 0,
};

const VALID_EFFECT_PRESETS = new Set<VoiceAudioEffectPreset>([
  'none',
  'natural',
  'subtle_warm',
  'deep',
  'dark',
  'warm',
  'radio',
  'studio',
  'cinematic',
  'robotic',
  'vintage',
  'distorted',
  'whisper_like',
  'authoritative',
  'soft',
]);

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function sanitizeAudioProcessingConfig(
  raw?: Partial<VoiceAudioProcessingConfig> | null
): VoiceAudioProcessingConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_AUDIO_PROCESSING };
  }
  const presetRaw = raw.effectPreset;
  const effectPreset: VoiceAudioEffectPreset =
    typeof presetRaw === 'string' && VALID_EFFECT_PRESETS.has(presetRaw as VoiceAudioEffectPreset)
      ? (presetRaw as VoiceAudioEffectPreset)
      : 'none';
  const noiseType: VoiceNoiseType =
    raw.noiseType === 'white' || raw.noiseType === 'pink' || raw.noiseType === 'brown'
      ? raw.noiseType
      : 'pink';

  const round2 = (n: number) => Number(n.toFixed(2));
  const round3 = (n: number) => Number(n.toFixed(3));

  return {
    enabled: Boolean(raw.enabled),
    effectPreset,
    normalizePeak: raw.normalizePeak !== false,

    vocalIdentityEnabled: raw.vocalIdentityEnabled !== false,
    pitchSemitones: round2(clampNumber(raw.pitchSemitones, -12, 12, 0)),
    formantShiftSemitones: round2(clampNumber(raw.formantShiftSemitones, -6, 6, 0)),
    voiceDepth: round2(clampNumber(raw.voiceDepth, 0, 1, 0)),
    vocalBrightness: round2(clampNumber(raw.vocalBrightness, -12, 12, 0)),
    vocalWarmth: round2(clampNumber(raw.vocalWarmth, 0, 1, 0)),
    vocalPresence: round2(clampNumber(raw.vocalPresence, 0, 1, 0)),
    vocalClarity: round2(clampNumber(raw.vocalClarity, 0, 1, 0)),

    eqEnabled: raw.eqEnabled !== false,
    lowGainDb: round2(clampNumber(raw.lowGainDb, -12, 12, 0)),
    highGainDb: round2(clampNumber(raw.highGainDb, -12, 12, 0)),
    bassGainDb: round2(clampNumber(raw.bassGainDb, -12, 12, 0)),
    lowMidGainDb: round2(clampNumber(raw.lowMidGainDb, -12, 12, 0)),
    midGainDb: round2(clampNumber(raw.midGainDb, -12, 12, 0)),
    highMidGainDb: round2(clampNumber(raw.highMidGainDb, -12, 12, 0)),
    trebleGainDb: round2(clampNumber(raw.trebleGainDb, -12, 12, 0)),
    presenceDb: round2(clampNumber(raw.presenceDb, -12, 12, 0)),
    brightnessDb: round2(clampNumber(raw.brightnessDb, -12, 12, 0)),
    warmthDb: round2(clampNumber(raw.warmthDb, -12, 12, 0)),
    highPassEnabled: Boolean(raw.highPassEnabled),
    highPassHz: Math.round(clampNumber(raw.highPassHz, 20, 500, 80)),
    lowPassEnabled: Boolean(raw.lowPassEnabled),
    lowPassHz: Math.round(clampNumber(raw.lowPassHz, 1000, 12000, 8000)),

    noiseEnabled: Boolean(raw.noiseEnabled),
    noiseType,
    noiseMix: round3(clampNumber(raw.noiseMix, 0, 0.5, 0.03)),
    reverbEnabled: Boolean(raw.reverbEnabled),
    reverbMix: round2(clampNumber(raw.reverbMix, 0, 1, 0.2)),
    roomSize: round2(clampNumber(raw.roomSize, 0, 1, 0.45)),
    echoEnabled: Boolean(raw.echoEnabled),
    echoMix: round2(clampNumber(raw.echoMix, 0, 1, 0.2)),
    echoDelayMs: Math.round(clampNumber(raw.echoDelayMs, 20, 600, 180)),
    echoFeedback: round2(clampNumber(raw.echoFeedback, 0, 0.65, 0.28)),
    distortionEnabled: Boolean(raw.distortionEnabled),
    distortionAmount: round2(clampNumber(raw.distortionAmount, 0, 1, 0.25)),
    saturationEnabled: Boolean(raw.saturationEnabled),
    saturationAmount: round2(clampNumber(raw.saturationAmount, 0, 1, 0.25)),
    compressionEnabled: Boolean(raw.compressionEnabled),
    compressionAmount: round2(clampNumber(raw.compressionAmount, 0, 1, 0.4)),
    limiterEnabled: raw.limiterEnabled !== false,
    roboticEnabled: raw.roboticEnabled !== false,
    roboticAmount: round2(clampNumber(raw.roboticAmount, 0, 1, 0)),
    stereoWidthEnabled: Boolean(raw.stereoWidthEnabled),
    stereoWidth: round2(clampNumber(raw.stereoWidth, 0, 2, 1.0)),
    dryWet: round2(clampNumber(raw.dryWet, 0, 1, 1.0)),

    volume: round2(clampNumber(raw.volume, 0, 1.5, 1.0)),
    dynamicRange: round2(clampNumber(raw.dynamicRange, 0, 1, 0.5)),
    attackMs: Math.round(clampNumber(raw.attackMs, 1, 200, 12)),
    releaseMs: Math.round(clampNumber(raw.releaseMs, 20, 1000, 140)),
    loudnessDb: round2(clampNumber(raw.loudnessDb, -12, 12, 0)),
    pauseBeforeMs: Math.round(clampNumber(raw.pauseBeforeMs, 0, 1500, 0)),
    pauseAfterMs: Math.round(clampNumber(raw.pauseAfterMs, 0, 1500, 0)),
    interSentencePauseMs: Math.round(clampNumber(raw.interSentencePauseMs, 0, 1000, 0)),
  };
}

export function hasActiveAudioProcessing(cfg?: VoiceAudioProcessingConfig | null): boolean {
  if (!cfg || !cfg.enabled) return false;

  const vocalActive =
    cfg.vocalIdentityEnabled !== false &&
    (Math.abs(cfg.pitchSemitones ?? 0) > 0.05 ||
      Math.abs(cfg.formantShiftSemitones ?? 0) > 0.05 ||
      (cfg.voiceDepth ?? 0) > 0.01 ||
      Math.abs(cfg.vocalBrightness ?? 0) > 0.05 ||
      (cfg.vocalWarmth ?? 0) > 0.01 ||
      (cfg.vocalPresence ?? 0) > 0.01 ||
      (cfg.vocalClarity ?? 0) > 0.01);

  const eqActive =
    cfg.eqEnabled !== false &&
    (Math.abs(cfg.lowGainDb ?? 0) > 0.05 ||
      Math.abs(cfg.highGainDb ?? 0) > 0.05 ||
      Math.abs(cfg.bassGainDb ?? 0) > 0.05 ||
      Math.abs(cfg.lowMidGainDb ?? 0) > 0.05 ||
      Math.abs(cfg.midGainDb ?? 0) > 0.05 ||
      Math.abs(cfg.highMidGainDb ?? 0) > 0.05 ||
      Math.abs(cfg.trebleGainDb ?? 0) > 0.05 ||
      Math.abs(cfg.presenceDb ?? 0) > 0.05 ||
      Math.abs(cfg.brightnessDb ?? 0) > 0.05 ||
      Math.abs(cfg.warmthDb ?? 0) > 0.05 ||
      Boolean(cfg.highPassEnabled) ||
      Boolean(cfg.lowPassEnabled));

  const fxActive =
    (Boolean(cfg.noiseEnabled) && (cfg.noiseMix ?? 0) > 0.001) ||
    (Boolean(cfg.reverbEnabled) && (cfg.reverbMix ?? 0) > 0.005) ||
    (Boolean(cfg.echoEnabled) && (cfg.echoMix ?? 0) > 0.005) ||
    (Boolean(cfg.distortionEnabled) && (cfg.distortionAmount ?? 0) > 0.01) ||
    (Boolean(cfg.saturationEnabled) && (cfg.saturationAmount ?? 0) > 0.01) ||
    (Boolean(cfg.compressionEnabled) && (cfg.compressionAmount ?? 0) > 0.01) ||
    (cfg.roboticEnabled !== false && (cfg.roboticAmount ?? 0) > 0.01) ||
    (Boolean(cfg.stereoWidthEnabled) && Math.abs((cfg.stereoWidth ?? 1) - 1) > 0.02);

  const dynActive =
    Math.abs((cfg.volume ?? 1) - 1.0) > 0.01 ||
    Math.abs((cfg.dynamicRange ?? 0.5) - 0.5) > 0.02 ||
    Math.abs(cfg.loudnessDb ?? 0) > 0.05 ||
    (cfg.pauseBeforeMs ?? 0) > 0 ||
    (cfg.pauseAfterMs ?? 0) > 0 ||
    (cfg.interSentencePauseMs ?? 0) > 5;

  return vocalActive || eqActive || fxActive || dynActive;
}

export function describeActiveAudioEffects(raw?: Partial<VoiceAudioProcessingConfig> | null): string[] {
  const cfg = sanitizeAudioProcessingConfig(raw);
  if (!cfg.enabled) return [];
  const active: string[] = [];

  if (cfg.vocalIdentityEnabled) {
    if (Math.abs(cfg.pitchSemitones) > 0.05) {
      active.push(`Pitch ${cfg.pitchSemitones >= 0 ? '+' : ''}${cfg.pitchSemitones} st`);
    }
    if (Math.abs(cfg.formantShiftSemitones) > 0.05) {
      active.push(`Formant ${cfg.formantShiftSemitones >= 0 ? '+' : ''}${cfg.formantShiftSemitones} st`);
    }
    if (cfg.voiceDepth > 0.01) active.push(`Depth ${Math.round(cfg.voiceDepth * 100)}%`);
    if (Math.abs(cfg.vocalBrightness) > 0.05) active.push(`Vocal Bright ${cfg.vocalBrightness} dB`);
    if (cfg.vocalWarmth > 0.01) active.push(`Vocal Warmth ${Math.round(cfg.vocalWarmth * 100)}%`);
    if (cfg.vocalPresence > 0.01) active.push(`Vocal Presence ${Math.round(cfg.vocalPresence * 100)}%`);
    if (cfg.vocalClarity > 0.01) active.push(`Clarity ${Math.round(cfg.vocalClarity * 100)}%`);
  }

  if (cfg.eqEnabled) {
    const anyBand =
      Math.abs(cfg.bassGainDb) > 0.05 ||
      Math.abs(cfg.lowMidGainDb) > 0.05 ||
      Math.abs(cfg.midGainDb) > 0.05 ||
      Math.abs(cfg.highMidGainDb) > 0.05 ||
      Math.abs(cfg.trebleGainDb) > 0.05 ||
      Math.abs(cfg.lowGainDb) > 0.05 ||
      Math.abs(cfg.highGainDb) > 0.05 ||
      Math.abs(cfg.presenceDb) > 0.05 ||
      Math.abs(cfg.brightnessDb) > 0.05 ||
      Math.abs(cfg.warmthDb) > 0.05;
    if (anyBand) active.push('EQ Tonalidade');
    if (cfg.highPassEnabled) active.push(`HPF ${cfg.highPassHz} Hz`);
    if (cfg.lowPassEnabled) active.push(`LPF ${cfg.lowPassHz} Hz`);
  }

  if (cfg.noiseEnabled && cfg.noiseMix > 0.001) active.push(`Ruído (${cfg.noiseType})`);
  if (cfg.reverbEnabled && cfg.reverbMix > 0.005) active.push(`Reverb ${Math.round(cfg.reverbMix * 100)}%`);
  if (cfg.echoEnabled && cfg.echoMix > 0.005) active.push(`Echo ${cfg.echoDelayMs} ms`);
  if (cfg.distortionEnabled && cfg.distortionAmount > 0.01) active.push(`Distorção ${Math.round(cfg.distortionAmount * 100)}%`);
  if (cfg.saturationEnabled && cfg.saturationAmount > 0.01) active.push(`Saturação ${Math.round(cfg.saturationAmount * 100)}%`);
  if (cfg.compressionEnabled && cfg.compressionAmount > 0.01) active.push(`Compressor ${Math.round(cfg.compressionAmount * 100)}%`);
  if (cfg.roboticEnabled && cfg.roboticAmount > 0.01) active.push(`Robótico ${Math.round(cfg.roboticAmount * 100)}%`);
  if (cfg.stereoWidthEnabled && Math.abs(cfg.stereoWidth - 1) > 0.02) active.push(`Stereo ${cfg.stereoWidth.toFixed(2)}×`);
  if (cfg.limiterEnabled && active.length > 0) active.push('Limiter');

  if (Math.abs(cfg.loudnessDb) > 0.05) active.push(`Loudness ${cfg.loudnessDb >= 0 ? '+' : ''}${cfg.loudnessDb} dB`);
  if (Math.abs(cfg.dynamicRange - 0.5) > 0.02) active.push('Dinâmica');
  if (Math.abs(cfg.volume - 1) > 0.01) active.push(`Ganho ${Math.round(cfg.volume * 100)}%`);
  if (cfg.pauseBeforeMs > 0 || cfg.pauseAfterMs > 0 || cfg.interSentencePauseMs > 5) {
    active.push('Pausas DSP');
  }

  return active;
}

// -----------------------------------------------------------------------------
// Pure Resampling & Pitch Shifting (WSOLA)
// -----------------------------------------------------------------------------

function resampleToLength(samples: Float32Array, targetLength: number): Float32Array {
  if (samples.length === 0 || targetLength <= 0) return new Float32Array(0);
  if (samples.length === targetLength) return new Float32Array(samples);
  const out = new Float32Array(targetLength);
  const ratio = (samples.length - 1) / Math.max(1, targetLength - 1);
  for (let i = 0; i < targetLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = samples[idx] ?? 0;
    const s1 = samples[Math.min(samples.length - 1, idx + 1)] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

function wsolaTimeStretch(samples: Float32Array, stretchFactor: number, sampleRate: number): Float32Array {
  if (samples.length === 0 || !Number.isFinite(stretchFactor) || Math.abs(stretchFactor - 1.0) < 0.005) {
    return new Float32Array(samples);
  }
  const winSize = Math.max(256, Math.round(sampleRate * 0.032));
  const synthesisHop = Math.max(64, Math.floor(winSize / 2));
  const searchRadius = Math.max(32, Math.floor(winSize / 4));
  const targetLen = Math.max(winSize, Math.round(samples.length * stretchFactor));

  if (samples.length <= winSize * 2) {
    return resampleToLength(samples, targetLen);
  }

  const window = new Float32Array(winSize);
  for (let i = 0; i < winSize; i += 1) {
    window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / winSize));
  }

  const out = new Float32Array(targetLen + winSize);
  const norm = new Float32Array(targetLen + winSize);
  const analysisHop = synthesisHop / stretchFactor;

  let readPos = 0;
  let writePos = 0;
  let frameIndex = 0;

  while (writePos < targetLen && readPos < samples.length) {
    let bestOffset = Math.round(readPos);
    if (frameIndex > 0 && bestOffset + winSize < samples.length) {
      const minStart = Math.max(0, bestOffset - searchRadius);
      const maxStart = Math.min(samples.length - winSize, bestOffset + searchRadius);
      let bestCorr = -Infinity;
      const overlapLen = synthesisHop;
      const step = Math.max(1, Math.floor(overlapLen / 48));

      for (let cand = minStart; cand <= maxStart; cand += 2) {
        let corr = 0;
        let energy = 1e-6;
        for (let k = 0; k < overlapLen; k += step) {
          const ov = out[writePos + k] ?? 0;
          const sv = samples[cand + k] ?? 0;
          corr += ov * sv;
          energy += sv * sv;
        }
        const score = corr / Math.sqrt(energy);
        if (score > bestCorr) {
          bestCorr = score;
          bestOffset = cand;
        }
      }
    }

    bestOffset = Math.max(0, Math.min(samples.length - 1, bestOffset));
    for (let i = 0; i < winSize; i += 1) {
      const s = samples[bestOffset + i] ?? 0;
      const w = window[i];
      out[writePos + i] += s * w;
      norm[writePos + i] += w;
    }

    frameIndex += 1;
    writePos += synthesisHop;
    readPos = frameIndex * analysisHop;
  }

  const trimmed = new Float32Array(targetLen);
  for (let i = 0; i < targetLen; i += 1) {
    trimmed[i] = norm[i] > 1e-4 ? out[i] / norm[i] : out[i];
  }
  return trimmed;
}

// -----------------------------------------------------------------------------
// Radix-2 FFT & Cepstral Spectral Envelope Formant Warping (Independent of Pitch)
// -----------------------------------------------------------------------------

function fftRadix2(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j += 1) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i += 1) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/**
 * Warps ONLY the smooth vocal-tract spectral envelope by `warpRatio` (2^(semitones/12)),
 * keeping harmonic frequencies (fundamental f0 / pitch) and signal duration intact.
 */
function applyCepstralFormantWarp(
  samples: Float32Array,
  warpRatio: number,
  sampleRate: number
): Float32Array {
  if (samples.length < 256 || !Number.isFinite(warpRatio) || Math.abs(warpRatio - 1.0) < 0.008) {
    return new Float32Array(samples);
  }

  const fftSize = 1024;
  const half = fftSize >> 1;
  const hop = 256;
  const lifterOrder = Math.max(10, Math.min(24, Math.round(sampleRate / 950)));

  const win = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i += 1) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / fftSize));
  }

  const out = new Float32Array(samples.length + fftSize);
  const norm = new Float32Array(samples.length + fftSize);

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const cepsRe = new Float64Array(fftSize);
  const cepsIm = new Float64Array(fftSize);
  const env = new Float64Array(half + 1);

  for (let start = 0; start < samples.length; start += hop) {
    re.fill(0);
    im.fill(0);
    let frameEnergy = 0;
    for (let i = 0; i < fftSize; i += 1) {
      const idx = start + i;
      const s = idx < samples.length ? samples[idx] : 0;
      const w = s * win[i];
      re[i] = w;
      frameEnergy += w * w;
    }

    if (frameEnergy < 1e-9) {
      for (let i = 0; i < fftSize; i += 1) {
        norm[start + i] += win[i] * win[i];
      }
      continue;
    }

    fftRadix2(re, im, false);

    // Log magnitude spectrum -> real cepstrum via IFFT -> low-quefrency lifter -> smooth log envelope
    for (let k = 0; k <= half; k += 1) {
      const mag = Math.hypot(re[k], im[k]);
      const lm = Math.log(Math.max(1e-5, mag));
      cepsRe[k] = lm;
      if (k > 0 && k < half) {
        cepsRe[fftSize - k] = lm;
      }
    }
    cepsIm.fill(0);
    fftRadix2(cepsRe, cepsIm, true);

    for (let q = lifterOrder + 1; q < fftSize - lifterOrder; q += 1) {
      cepsRe[q] = 0;
      cepsIm[q] = 0;
    }
    // Smooth cosine taper at lifter cutoff boundary to prevent spectral ripple
    for (let t = 0; t < 4; t += 1) {
      const q = lifterOrder - t;
      if (q > 1) {
        const taper = 0.5 * (1 - Math.cos((Math.PI * (t + 1)) / 5));
        cepsRe[q] *= taper;
        cepsRe[fftSize - q] *= taper;
      }
    }
    fftRadix2(cepsRe, cepsIm, false);

    for (let k = 0; k <= half; k += 1) {
      env[k] = Math.exp(Math.max(-14, Math.min(14, cepsRe[k])));
    }

    // Apply warped envelope gain ratio preserving fine harmonic phase & frequency
    for (let k = 1; k < half; k += 1) {
      const srcPos = k / warpRatio;
      const idx0 = Math.max(0, Math.min(half, Math.floor(srcPos)));
      const idx1 = Math.max(0, Math.min(half, idx0 + 1));
      const frac = Math.max(0, Math.min(1, srcPos - Math.floor(srcPos)));
      const targetEnv = env[idx0] * (1 - frac) + env[idx1] * frac;
      const gain = Math.min(4.0, Math.max(0.25, targetEnv / Math.max(1e-5, env[k])));
      re[k] *= gain;
      im[k] *= gain;
      re[fftSize - k] *= gain;
      im[fftSize - k] *= gain;
    }

    fftRadix2(re, im, true);
    for (let i = 0; i < fftSize; i += 1) {
      const w = win[i];
      out[start + i] += re[i] * w;
      norm[start + i] += w * w;
    }
  }

  const result = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    result[i] = norm[i] > 1e-5 ? out[i] / norm[i] : samples[i];
  }
  return result;
}

/**
 * Independent pitch + formant processing:
 * - Pitch factor `P = 2^(pitchSemitones/12)` shifts harmonics via WSOLA + resample.
 * - Spectral envelope warp `R = F / P = 2^((formant - pitch)/12)` decouples formants from pitch!
 */
function applyPitchAndFormant(
  samples: Float32Array,
  pitchSemitones: number,
  formantSemitones: number,
  sampleRate: number
): Float32Array {
  let current = samples;
  const pitchActive = Math.abs(pitchSemitones) > 0.05;
  const formantActive = Math.abs(formantSemitones) > 0.05;

  if (!pitchActive && !formantActive) return current;

  if (pitchActive) {
    const pitchFactor = Math.pow(2, pitchSemitones / 12);
    const stretched = wsolaTimeStretch(current, pitchFactor, sampleRate);
    current = resampleToLength(stretched, samples.length);
  }

  // Only run cepstral envelope compensation when formant shift differs from raw pitch shift
  // or when user explicitly set formantShift != 0. If user shifts pitch only, preserve formants
  // when |pitchSemitones| > 1.5 or when formantShift != 0 so speech sounds natural without chipmunk artifact.
  const envelopeCorrectionSt = formantActive
    ? formantSemitones - pitchSemitones
    : Math.abs(pitchSemitones) > 0.05
      ? -pitchSemitones
      : 0;

  if (Math.abs(envelopeCorrectionSt) > 0.08) {
    const warpRatio = Math.pow(2, envelopeCorrectionSt / 12);
    current = applyCepstralFormantWarp(current, warpRatio, sampleRate);
  }

  return current;
}

// -----------------------------------------------------------------------------
// Biquad Filters (Shelf, Peaking EQ, High-Pass, Low-Pass)
// -----------------------------------------------------------------------------

type BiquadKind = 'lowshelf' | 'highshelf' | 'peaking' | 'highpass' | 'lowpass';

function applyBiquadFilter(
  samples: Float32Array,
  sampleRate: number,
  freqHz: number,
  kind: BiquadKind,
  gainDb = 0,
  q = 0.7071
): void {
  if (samples.length === 0) return;
  if ((kind === 'lowshelf' || kind === 'highshelf' || kind === 'peaking') && Math.abs(gainDb) <= 0.05) {
    return;
  }

  const clampedFreq = Math.max(15, Math.min(freqHz, sampleRate * 0.46));
  const w0 = (2 * Math.PI * clampedFreq) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const safeQ = Math.max(0.25, Math.min(12, q));

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (kind === 'lowshelf' || kind === 'highshelf') {
    const a = Math.pow(10, gainDb / 40);
    const alpha = (sinW0 / 2) * Math.sqrt(2);
    const sqrtA2Alpha = 2 * Math.sqrt(a) * alpha;
    if (kind === 'lowshelf') {
      b0 = a * (a + 1 - (a - 1) * cosW0 + sqrtA2Alpha);
      b1 = 2 * a * (a - 1 - (a + 1) * cosW0);
      b2 = a * (a + 1 - (a - 1) * cosW0 - sqrtA2Alpha);
      a0 = a + 1 + (a - 1) * cosW0 + sqrtA2Alpha;
      a1 = -2 * (a - 1 + (a + 1) * cosW0);
      a2 = a + 1 + (a - 1) * cosW0 - sqrtA2Alpha;
    } else {
      b0 = a * (a + 1 + (a - 1) * cosW0 + sqrtA2Alpha);
      b1 = -2 * a * (a - 1 + (a + 1) * cosW0);
      b2 = a * (a + 1 + (a - 1) * cosW0 - sqrtA2Alpha);
      a0 = a + 1 - (a - 1) * cosW0 + sqrtA2Alpha;
      a1 = 2 * (a - 1 - (a + 1) * cosW0);
      a2 = a + 1 - (a - 1) * cosW0 - sqrtA2Alpha;
    }
  } else if (kind === 'peaking') {
    const a = Math.pow(10, gainDb / 40);
    const alpha = sinW0 / (2 * safeQ);
    b0 = 1 + alpha * a;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * a;
    a0 = 1 + alpha / a;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / a;
  } else if (kind === 'highpass') {
    const alpha = sinW0 / (2 * safeQ);
    b0 = (1 + cosW0) / 2;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (kind === 'lowpass') {
    const alpha = sinW0 / (2 * safeQ);
    b0 = (1 - cosW0) / 2;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  }

  const nb0 = b0 / a0;
  const nb1 = b1 / a0;
  const nb2 = b2 / a0;
  const na1 = a1 / a0;
  const na2 = a2 / a0;

  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const x0 = samples[i];
    const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    samples[i] = y0;
  }
}

// -----------------------------------------------------------------------------
// Vocal Identity & Effects DSP Modules
// -----------------------------------------------------------------------------

function applySaturation(samples: Float32Array, amount: number): void {
  if (amount <= 0.01 || samples.length === 0) return;
  const drive = 1 + amount * 5.0;
  const norm = Math.tanh(drive);
  const evenBias = amount * 0.14;
  let dcPrevX = 0;
  let dcPrevY = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i];
    const shaped = Math.tanh(x * drive) / norm + evenBias * x * x;
    // Simple 1-pole DC blocker to remove any even-harmonic DC offset
    const y = shaped - dcPrevX + 0.995 * dcPrevY;
    dcPrevX = shaped;
    dcPrevY = y;
    samples[i] = x * (1 - amount * 0.4) + y * (amount * 0.6 + 0.4) * 0.92;
  }
}

function applyDistortion(samples: Float32Array, amount: number): void {
  if (amount <= 0.01 || samples.length === 0) return;
  const drive = 1.5 + amount * 14.0;
  const mix = Math.min(1, 0.25 + amount * 0.75);
  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i];
    const asym = x >= 0 ? Math.tanh(x * drive) : Math.tanh(x * drive * 0.88);
    samples[i] = x * (1 - mix) + asym * mix * 0.82;
  }
}

function applyRoboticEffect(samples: Float32Array, amount: number, sampleRate: number): void {
  if (amount <= 0.01 || samples.length === 0) return;
  const wet = Math.min(0.85, Math.max(0, amount));
  const dry = 1 - wet * 0.65;
  const carrierHz = 95;
  const delaySamples = Math.max(16, Math.round(sampleRate * 0.008));
  const snapshot = new Float32Array(samples);

  for (let i = 0; i < samples.length; i += 1) {
    const carrier = Math.sin((2 * Math.PI * carrierHz * i) / sampleRate);
    const ringMod = snapshot[i] * (0.45 + 0.55 * carrier);
    const comb = i >= delaySamples ? snapshot[i - delaySamples] * 0.35 : 0;
    samples[i] = snapshot[i] * dry + (ringMod + comb) * wet * 0.72;
  }
}

function applyDynamicEnvelope(
  samples: Float32Array,
  sampleRate: number,
  options: {
    compressionAmount: number;
    dynamicRange: number;
    attackMs: number;
    releaseMs: number;
  }
): void {
  if (samples.length === 0) return;
  const compActive = options.compressionAmount > 0.01;
  const rangeDelta = options.dynamicRange - 0.5;
  const rangeActive = Math.abs(rangeDelta) > 0.02;
  if (!compActive && !rangeActive) return;

  const attackCoef = Math.exp(-1 / Math.max(1, (options.attackMs * sampleRate) / 1000));
  const releaseCoef = Math.exp(-1 / Math.max(1, (options.releaseMs * sampleRate) / 1000));

  // Combine compressionAmount + dynamicRange squeeze into effective ratio
  const squeeze = Math.min(0.95, options.compressionAmount + (rangeDelta < 0 ? -rangeDelta * 1.4 : 0));
  const expand = rangeDelta > 0 ? rangeDelta * 1.2 : 0;

  const threshold = 0.16 - squeeze * 0.08;
  const ratio = 1 + squeeze * 6.0;
  const makeup = 1 + squeeze * 0.45;

  let env = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const x = samples[i];
    const absX = Math.abs(x);
    env = absX > env ? attackCoef * env + (1 - attackCoef) * absX : releaseCoef * env + (1 - releaseCoef) * absX;

    let gain = 1;
    if (squeeze > 0.01 && env > threshold) {
      const over = env - threshold;
      const targetEnv = threshold + over / ratio;
      gain *= targetEnv / Math.max(1e-6, env);
    }
    if (squeeze > 0.01) {
      gain *= makeup;
    }
    if (expand > 0.02) {
      // Soft expander: quiet regions get gently attenuated while peaks stay punchy
      if (env < 0.08) {
        const expFactor = Math.max(0.35, 1 - expand * (0.08 - env) * 5.0);
        gain *= expFactor;
      } else {
        gain *= 1 + expand * 0.18;
      }
    }
    samples[i] = x * gain;
  }
}

function applyEcho(
  samples: Float32Array,
  sampleRate: number,
  mix: number,
  delayMs: number,
  feedback: number
): void {
  if (mix <= 0.005 || samples.length === 0) return;
  const delaySamples = Math.max(64, Math.min(sampleRate * 2, Math.round((delayMs * sampleRate) / 1000)));
  const fb = Math.max(0, Math.min(0.65, feedback));
  const wet = Math.max(0, Math.min(1, mix));
  const delayBuf = new Float32Array(samples.length);

  for (let i = 0; i < samples.length; i += 1) {
    const delayed = i >= delaySamples ? delayBuf[i - delaySamples] : 0;
    delayBuf[i] = samples[i] + delayed * fb;
    samples[i] = samples[i] * (1 - wet * 0.35) + delayed * wet;
  }
}

function applySchroederReverb(
  samples: Float32Array,
  sampleRate: number,
  mix: number,
  roomSize: number,
  channelIndex: number
): void {
  if (mix <= 0.005 || samples.length === 0) return;
  const scale = sampleRate / 22050;
  const stereoOffset = channelIndex % 2 === 1 ? 19 : 0;
  const baseCombs = [557, 677, 797, 919].map((c) => Math.max(64, Math.round((c + stereoOffset) * scale * (0.5 + roomSize * 0.8))));
  const combFeedback = 0.62 + roomSize * 0.24;
  const damp = 0.28;

  const wetAcc = new Float32Array(samples.length);
  for (const d of baseCombs) {
    const buf = new Float32Array(d);
    let lp = 0;
    let ptr = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const y = buf[ptr];
      lp = y * (1 - damp) + lp * damp;
      buf[ptr] = samples[i] + lp * combFeedback;
      wetAcc[i] += y * 0.25;
      ptr += 1;
      if (ptr >= d) ptr = 0;
    }
  }

  // Two series allpass diffusers
  for (const apBase of [113, 337]) {
    const d = Math.max(16, Math.round((apBase + stereoOffset) * scale));
    const buf = new Float32Array(d);
    let ptr = 0;
    const g = 0.5;
    for (let i = 0; i < wetAcc.length; i += 1) {
      const bufOut = buf[ptr];
      const inp = wetAcc[i];
      buf[ptr] = inp + bufOut * g;
      wetAcc[i] = bufOut - g * inp;
      ptr += 1;
      if (ptr >= d) ptr = 0;
    }
  }

  const wet = Math.max(0, Math.min(1, mix));
  const dry = 1 - wet * 0.35;
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = samples[i] * dry + wetAcc[i] * wet;
  }
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function applyBackgroundNoise(
  samples: Float32Array,
  noiseType: VoiceNoiseType,
  noiseMix: number,
  channelIndex: number
): void {
  if (noiseMix <= 0.001 || samples.length === 0) return;
  const rand = createMulberry32(0x4a5256 + channelIndex * 7919);
  const level = Math.min(0.45, Math.max(0, noiseMix)) * 0.25;

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let brown = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const white = rand() * 2 - 1;
    let noiseVal = white;
    if (noiseType === 'pink') {
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      noiseVal = (b0 + b1 + b2 + white * 0.1848) * 0.22;
    } else if (noiseType === 'brown') {
      brown = (brown + 0.02 * white) / 1.02;
      noiseVal = brown * 3.5;
    }
    samples[i] += noiseVal * level;
  }
}

function applyStereoWidthChannels(
  channels: Float32Array[],
  stereoWidth: number,
  sampleRate: number
): Float32Array[] {
  const width = Math.max(0, Math.min(2, stereoWidth));
  if (Math.abs(width - 1) <= 0.02 && channels.length >= 2) {
    return channels;
  }

  let left: Float32Array;
  let right: Float32Array;

  if (channels.length === 1) {
    if (width <= 1.02) {
      // Narrowing or neutral on mono does not need stereo expansion
      return channels;
    }
    // Gentle Haas/all-pass side decorrelation to create real stereo width from mono voice
    const src = channels[0];
    left = new Float32Array(src.length);
    right = new Float32Array(src.length);
    const delay = Math.max(8, Math.round(sampleRate * 0.005));
    const sideAmount = (width - 1) * 0.45;
    for (let i = 0; i < src.length; i += 1) {
      const delayed = i >= delay ? src[i - delay] : 0;
      const side = (src[i] - delayed) * sideAmount;
      left[i] = src[i] + side;
      right[i] = src[i] - side;
    }
    return [left, right];
  }

  left = new Float32Array(channels[0]);
  right = new Float32Array(channels[1]);
  for (let i = 0; i < left.length; i += 1) {
    const mid = 0.5 * (left[i] + right[i]);
    const side = 0.5 * (left[i] - right[i]) * width;
    left[i] = mid + side;
    right[i] = mid - side;
  }
  return [left, right, ...channels.slice(2)];
}

function applySoftBrickwallLimiter(channels: Float32Array[], ceiling = 0.96): void {
  const threshold = 0.85;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i += 1) {
      let s = ch[i];
      if (!Number.isFinite(s)) {
        ch[i] = 0;
        continue;
      }
      const abs = Math.abs(s);
      if (abs > threshold) {
        const sign = s >= 0 ? 1 : -1;
        const over = abs - threshold;
        const compressed = threshold + (ceiling - threshold) * Math.tanh(over / (ceiling - threshold));
        s = sign * Math.min(ceiling, compressed);
      }
      ch[i] = s;
    }
  }
}

function applyPauseSilenceAdjustments(
  channels: Float32Array[],
  sampleRate: number,
  pauseBeforeMs: number,
  pauseAfterMs: number,
  interSentencePauseMs: number
): Float32Array[] {
  if (channels.length === 0) return channels;
  const origLen = channels[0].length;
  const beforeFrames = Math.max(0, Math.round((pauseBeforeMs * sampleRate) / 1000));
  const afterFrames = Math.max(0, Math.round((pauseAfterMs * sampleRate) / 1000));
  const extraGapFrames = Math.max(0, Math.round((interSentencePauseMs * sampleRate) / 1000));

  // Detect internal silence segments (>= 110ms below 0.008 amplitude) away from leading/trailing silence
  const gapInsertIndices: number[] = [];
  if (extraGapFrames > 0 && origLen > sampleRate * 0.25) {
    const minRunFrames = Math.max(120, Math.round(sampleRate * 0.11));
    let inVoice = false;
    let silentRun = 0;
    for (let i = 0; i < origLen; i += 1) {
      let frameAmp = 0;
      for (let c = 0; c < channels.length; c += 1) {
        const a = Math.abs(channels[c][i]);
        if (a > frameAmp) frameAmp = a;
      }
      if (frameAmp > 0.012) {
        if (inVoice && silentRun >= minRunFrames) {
          gapInsertIndices.push(i - Math.floor(silentRun / 2));
        }
        inVoice = true;
        silentRun = 0;
      } else if (inVoice) {
        silentRun += 1;
      }
    }
  }

  const totalExtraInternal = gapInsertIndices.length * extraGapFrames;
  if (beforeFrames === 0 && afterFrames === 0 && totalExtraInternal === 0) {
    return channels;
  }

  const newLen = beforeFrames + origLen + totalExtraInternal + afterFrames;
  return channels.map((ch) => {
    const out = new Float32Array(newLen);
    let writePos = beforeFrames;
    let readStart = 0;
    for (const splitAt of gapInsertIndices) {
      const segLen = Math.max(0, splitAt - readStart);
      if (segLen > 0) {
        out.set(ch.subarray(readStart, splitAt), writePos);
        writePos += segLen;
      }
      writePos += extraGapFrames;
      readStart = splitAt;
    }
    if (readStart < origLen) {
      out.set(ch.subarray(readStart, origLen), writePos);
    }
    return out;
  });
}

// -----------------------------------------------------------------------------
// Main Entrypoint
// -----------------------------------------------------------------------------

/**
 * Applies real offline PCM16 WAV post-processing (Vocal Identity pitch + independent formants,
 * 5-band Graphic EQ + filters, Reverb/Echo/Noise/Distortion/Saturation/Compression/Stereo Width/Dry-Wet,
 * Dynamics/Loudness/Pauses, and Brickwall Limiter).
 *
 * Strictly pure: returns input bytes unchanged (bit-exact passthrough) when disabled or neutral.
 * Accepts PCM16 or IEEE Float32 WAV (normalizing Float32 safely via `normalizeWavToPcm16`).
 */
export function processWavAudioBuffer(
  wavBytes: Uint8Array,
  rawConfig?: Partial<VoiceAudioProcessingConfig> | null
): Uint8Array {
  const cfg = sanitizeAudioProcessingConfig(rawConfig);
  if (!hasActiveAudioProcessing(cfg)) {
    return wavBytes;
  }

  // Safely accept IEEE Float32 or PCM16 input
  let workingWav = wavBytes;
  let parsed = parsePcmWavHeader(workingWav);
  if (!parsed.ok) {
    const normalized = normalizeWavToPcm16(workingWav);
    if (!normalized.ok) {
      return wavBytes;
    }
    workingWav = normalized.wavBytes;
    parsed = parsePcmWavHeader(workingWav);
  }
  if (!parsed.ok || parsed.header.bitsPerSample !== 16) {
    return wavBytes;
  }

  const { sampleRate, channels: channelCount, dataOffset, dataBytes } = parsed.header;
  let channels = decodePcm16Channels(workingWav, dataOffset, dataBytes, channelCount);
  if (channels.length === 0 || channels[0].length === 0) {
    return wavBytes;
  }

  // Preserve exact dry snapshot if dryWet blending is requested
  const useDryWetBlend = cfg.dryWet < 0.995;
  const dryChannels = useDryWetBlend ? channels.map((ch) => new Float32Array(ch)) : null;

  // 1. Vocal Identity Stage (per channel)
  if (cfg.vocalIdentityEnabled) {
    channels = channels.map((ch) => {
      let processed = applyPitchAndFormant(ch, cfg.pitchSemitones, cfg.formantShiftSemitones, sampleRate);
      if (processed === ch) processed = new Float32Array(ch);

      if (cfg.voiceDepth > 0.01) {
        applyBiquadFilter(processed, sampleRate, 130, 'peaking', cfg.voiceDepth * 5.5, 1.25);
      }
      if (cfg.vocalWarmth > 0.01) {
        applyBiquadFilter(processed, sampleRate, 200, 'peaking', cfg.vocalWarmth * 3.8, 0.85);
        applySaturation(processed, cfg.vocalWarmth * 0.25);
      }
      if (cfg.vocalPresence > 0.01) {
        applyBiquadFilter(processed, sampleRate, 2800, 'peaking', cfg.vocalPresence * 5.5, 1.45);
      }
      if (cfg.vocalClarity > 0.01) {
        applyBiquadFilter(processed, sampleRate, 320, 'peaking', -cfg.vocalClarity * 3.8, 1.2);
        applyBiquadFilter(processed, sampleRate, 4200, 'peaking', cfg.vocalClarity * 4.0, 1.1);
      }
      if (Math.abs(cfg.vocalBrightness) > 0.05) {
        applyBiquadFilter(processed, sampleRate, 5500, 'highshelf', cfg.vocalBrightness * 0.75);
      }
      return processed;
    });
  }

  // 2. EQ & Tonality Stage (per channel)
  if (cfg.eqEnabled) {
    for (const ch of channels) {
      if (cfg.highPassEnabled) {
        applyBiquadFilter(ch, sampleRate, cfg.highPassHz, 'highpass', 0, 0.7071);
      }
      if (cfg.lowPassEnabled) {
        applyBiquadFilter(ch, sampleRate, cfg.lowPassHz, 'lowpass', 0, 0.7071);
      }
      // Legacy 2-band shelf compatibility
      applyBiquadFilter(ch, sampleRate, 220, 'lowshelf', cfg.lowGainDb);
      applyBiquadFilter(ch, sampleRate, 3200, 'highshelf', cfg.highGainDb);

      // 5-band Graphic EQ
      applyBiquadFilter(ch, sampleRate, 90, 'lowshelf', cfg.bassGainDb);
      applyBiquadFilter(ch, sampleRate, 280, 'peaking', cfg.lowMidGainDb, 1.1);
      applyBiquadFilter(ch, sampleRate, 1000, 'peaking', cfg.midGainDb, 1.0);
      applyBiquadFilter(ch, sampleRate, 3500, 'peaking', cfg.highMidGainDb, 1.1);
      applyBiquadFilter(ch, sampleRate, 8000, 'highshelf', cfg.trebleGainDb);

      // Tonal shaping
      applyBiquadFilter(ch, sampleRate, 180, 'peaking', cfg.warmthDb, 0.8);
      applyBiquadFilter(ch, sampleRate, 4500, 'peaking', cfg.presenceDb, 1.35);
      applyBiquadFilter(ch, sampleRate, 6500, 'highshelf', cfg.brightnessDb);
    }
  }

  // 3. Audio Effects Stage (individually toggleable)
  for (let chIdx = 0; chIdx < channels.length; chIdx += 1) {
    const ch = channels[chIdx];
    if (cfg.saturationEnabled && cfg.saturationAmount > 0.01) {
      applySaturation(ch, cfg.saturationAmount);
    }
    if (cfg.distortionEnabled && cfg.distortionAmount > 0.01) {
      applyDistortion(ch, cfg.distortionAmount);
    }
    if (cfg.roboticEnabled && cfg.roboticAmount > 0.01) {
      applyRoboticEffect(ch, cfg.roboticAmount, sampleRate);
    }
    if (cfg.compressionEnabled || Math.abs(cfg.dynamicRange - 0.5) > 0.02) {
      applyDynamicEnvelope(ch, sampleRate, {
        compressionAmount: cfg.compressionEnabled ? cfg.compressionAmount : 0,
        dynamicRange: cfg.dynamicRange,
        attackMs: cfg.attackMs,
        releaseMs: cfg.releaseMs,
      });
    }
    if (cfg.echoEnabled && cfg.echoMix > 0.005) {
      applyEcho(ch, sampleRate, cfg.echoMix, cfg.echoDelayMs, cfg.echoFeedback);
    }
    if (cfg.reverbEnabled && cfg.reverbMix > 0.005) {
      applySchroederReverb(ch, sampleRate, cfg.reverbMix, cfg.roomSize, chIdx);
    }
    if (cfg.noiseEnabled && cfg.noiseMix > 0.001) {
      applyBackgroundNoise(ch, cfg.noiseType, cfg.noiseMix, chIdx);
    }
  }

  if (cfg.stereoWidthEnabled) {
    channels = applyStereoWidthChannels(channels, cfg.stereoWidth, sampleRate);
  }

  // Dry/Wet Blend (aligning channels cleanly if stereo-widened from mono)
  if (dryChannels && cfg.dryWet < 0.995) {
    const wet = Math.max(0, Math.min(1, cfg.dryWet));
    const dry = 1 - wet;
    for (let c = 0; c < channels.length; c += 1) {
      const wetBuf = channels[c];
      const dryBuf = dryChannels[Math.min(c, dryChannels.length - 1)];
      const len = Math.min(wetBuf.length, dryBuf.length);
      for (let i = 0; i < len; i += 1) {
        wetBuf[i] = dryBuf[i] * dry + wetBuf[i] * wet;
      }
    }
  }

  // 4. Dynamics Gain / Loudness & Soft Peak Protection
  const loudnessGain = Math.abs(cfg.loudnessDb) > 0.05 ? Math.pow(10, cfg.loudnessDb / 20) : 1.0;
  const totalGain = loudnessGain * cfg.volume;
  if (Math.abs(totalGain - 1.0) > 0.005) {
    for (const ch of channels) {
      for (let i = 0; i < ch.length; i += 1) {
        ch[i] *= totalGain;
      }
    }
  }

  if (cfg.limiterEnabled || cfg.normalizePeak) {
    applySoftBrickwallLimiter(channels, 0.96);
  }

  // 5. Pauses (clean digital silence insertion)
  if (cfg.pauseBeforeMs > 0 || cfg.pauseAfterMs > 0 || cfg.interSentencePauseMs > 5) {
    channels = applyPauseSilenceAdjustments(
      channels,
      sampleRate,
      cfg.pauseBeforeMs,
      cfg.pauseAfterMs,
      cfg.interSentencePauseMs
    );
  }

  return encodePcm16WavChannels(channels, sampleRate);
}

// -----------------------------------------------------------------------------
// Model Validation Helpers
// -----------------------------------------------------------------------------

/**
 * Validates that downloaded bytes are a plausible ONNX model (rejects HTML/JSON/text/PE/ELF executables).
 */
export function validateOnnxModelBuffer(bytes: Uint8Array): { ok: true } | { ok: false; error: string } {
  if (!bytes || bytes.byteLength < 64) {
    return { ok: false, error: 'Ficheiro ONNX vazio ou demasiado pequeno para ser um modelo válido.' };
  }
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) {
    return { ok: false, error: 'Ficheiro rejeitado: cabeçalho executável Windows (MZ/PE) detetado em vez de ONNX.' };
  }
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    return { ok: false, error: 'Ficheiro rejeitado: cabeçalho executável ELF detetado em vez de ONNX.' };
  }
  if (bytes[0] === 0x23 && bytes[1] === 0x21) {
    return { ok: false, error: 'Ficheiro rejeitado: script executável (#!) detetado em vez de ONNX.' };
  }
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(256, bytes.byteLength)))
    .trimStart();
  if (/^(<!doctype html|<html|<head|<body|\{|\[)/i.test(headText)) {
    return { ok: false, error: 'Ficheiro rejeitado: o conteúdo parece ser HTML ou JSON em vez de um modelo ONNX binário.' };
  }
  const firstTagField = bytes[0] >> 3;
  const firstWireType = bytes[0] & 0x07;
  if (firstTagField === 0 || firstWireType > 5) {
    return { ok: false, error: 'Cabeçalho protobuf ONNX inválido.' };
  }
  return { ok: true };
}

export interface ParsedPiperModelJson {
  sampleRate: number | null;
  quality: 'x_low' | 'low' | 'medium' | 'high' | null;
  phonemeType: string | null;
  espeakVoice: string | null;
  numSpeakers: number;
  speakerIdMap: Record<string, number>;
  noiseScale: number | null;
  lengthScale: number | null;
  noiseWidth: number | null;
}

/**
 * Validates and extracts metadata from a Piper `.onnx.json` model configuration buffer.
 */
export function validatePiperConfigJson(
  rawText: string
): { ok: true; metadata: ParsedPiperModelJson } | { ok: false; error: string } {
  if (!rawText || !rawText.trim()) {
    return { ok: false, error: 'Ficheiro .onnx.json está vazio.' };
  }
  let parsed: Record<string, unknown>;
  try {
    const val = JSON.parse(rawText) as unknown;
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      return { ok: false, error: 'Ficheiro .onnx.json deve ser um objeto JSON válido.' };
    }
    parsed = val as Record<string, unknown>;
  } catch {
    return { ok: false, error: 'Ficheiro .onnx.json contém JSON inválido.' };
  }

  const audio = (parsed.audio && typeof parsed.audio === 'object' ? parsed.audio : {}) as Record<string, unknown>;
  const espeak = (parsed.espeak && typeof parsed.espeak === 'object' ? parsed.espeak : {}) as Record<string, unknown>;
  const inf = (parsed.inference && typeof parsed.inference === 'object' ? parsed.inference : {}) as Record<string, unknown>;

  const sampleRate =
    typeof audio.sample_rate === 'number' && Number.isFinite(audio.sample_rate) && audio.sample_rate >= 8_000
      ? Math.round(audio.sample_rate)
      : null;
  if (sampleRate === null) {
    return { ok: false, error: 'Configuração .onnx.json sem audio.sample_rate válido.' };
  }
  if (!parsed.phoneme_id_map || typeof parsed.phoneme_id_map !== 'object') {
    return { ok: false, error: 'Configuração .onnx.json sem phoneme_id_map obrigatório.' };
  }

  const qualityRaw = typeof audio.quality === 'string' ? audio.quality : '';
  const quality =
    qualityRaw === 'x_low' || qualityRaw === 'low' || qualityRaw === 'medium' || qualityRaw === 'high'
      ? qualityRaw
      : null;

  const numSpeakersRaw =
    typeof parsed.num_speakers === 'number' && Number.isFinite(parsed.num_speakers)
      ? Math.max(1, Math.trunc(parsed.num_speakers))
      : 1;

  const speakerIdMap: Record<string, number> = {};
  if (parsed.speaker_id_map && typeof parsed.speaker_id_map === 'object' && !Array.isArray(parsed.speaker_id_map)) {
    for (const [k, v] of Object.entries(parsed.speaker_id_map as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 10_000) {
        speakerIdMap[k.slice(0, 80)] = v;
      }
    }
  }

  return {
    ok: true,
    metadata: {
      sampleRate,
      quality,
      phonemeType: typeof parsed.phoneme_type === 'string' ? parsed.phoneme_type.trim() : null,
      espeakVoice: typeof espeak.voice === 'string' ? espeak.voice.trim() : null,
      numSpeakers: Math.max(numSpeakersRaw, Object.keys(speakerIdMap).length || 1),
      speakerIdMap,
      noiseScale: typeof inf.noise_scale === 'number' && Number.isFinite(inf.noise_scale) ? inf.noise_scale : null,
      lengthScale: typeof inf.length_scale === 'number' && Number.isFinite(inf.length_scale) ? inf.length_scale : null,
      noiseWidth: typeof inf.noise_w === 'number' && Number.isFinite(inf.noise_w) ? inf.noise_w : null,
    },
  };
}
