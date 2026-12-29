import { encodePcm16Wav, parsePcmWavHeader } from './voiceWav';

export type VoiceAudioEffectPreset = 'none' | 'subtle_warm' | 'robotic' | 'authoritative' | 'soft';

export interface VoiceAudioProcessingConfig {
  enabled: boolean;
  /** Pitch shift in semitones (-6..+6) using duration-preserving WSOLA + resampling. */
  pitchSemitones: number;
  /** Controlled ring-modulation metallic robotic blend (0..1). */
  roboticAmount: number;
  /** Low-shelf EQ gain around 220 Hz (-6..+6 dB). */
  lowGainDb: number;
  /** High-shelf EQ gain around 3200 Hz (-6..+6 dB). */
  highGainDb: number;
  /** Gain multiplier applied cleanly to PCM samples (0..1). */
  volume: number;
  /** Optional named effect tag for UI clarity. */
  effectPreset: VoiceAudioEffectPreset;
  /** Soft peak protection when DSP gain/EQ raises peaks near full scale. */
  normalizePeak: boolean;
}

export const DEFAULT_AUDIO_PROCESSING: VoiceAudioProcessingConfig = {
  enabled: false,
  pitchSemitones: 0,
  roboticAmount: 0,
  lowGainDb: 0,
  highGainDb: 0,
  volume: 1.0,
  effectPreset: 'none',
  normalizePeak: true,
};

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
    presetRaw === 'subtle_warm' ||
    presetRaw === 'robotic' ||
    presetRaw === 'authoritative' ||
    presetRaw === 'soft'
      ? presetRaw
      : 'none';
  return {
    enabled: Boolean(raw.enabled),
    pitchSemitones: Number(clampNumber(raw.pitchSemitones, -6, 6, 0).toFixed(2)),
    roboticAmount: Number(clampNumber(raw.roboticAmount, 0, 1, 0).toFixed(2)),
    lowGainDb: Number(clampNumber(raw.lowGainDb, -6, 6, 0).toFixed(2)),
    highGainDb: Number(clampNumber(raw.highGainDb, -6, 6, 0).toFixed(2)),
    volume: Number(clampNumber(raw.volume, 0, 1, 1.0).toFixed(2)),
    effectPreset,
    normalizePeak: raw.normalizePeak !== false,
  };
}

export function hasActiveAudioProcessing(cfg?: VoiceAudioProcessingConfig | null): boolean {
  if (!cfg || !cfg.enabled) return false;
  return (
    Math.abs(cfg.pitchSemitones) > 0.05 ||
    cfg.roboticAmount > 0.01 ||
    Math.abs(cfg.lowGainDb) > 0.05 ||
    Math.abs(cfg.highGainDb) > 0.05 ||
    cfg.volume < 0.99
  );
}

/**
 * Decodes PCM16 little-endian audio bytes from a parsed WAV buffer into mono Float32 [-1, 1].
 */
function decodePcm16Mono(wav: Uint8Array, dataOffset: number, dataBytes: number, channels: number): Float32Array {
  const safeCh = Math.max(1, channels);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const maxAvailableBytes = Math.max(0, wav.byteLength - dataOffset);
  const usableBytes = Math.min(dataBytes, maxAvailableBytes);
  const totalSamples = Math.floor(usableBytes / 2);
  const frameCount = Math.floor(totalSamples / safeCh);
  const out = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i += 1) {
    let sum = 0;
    for (let ch = 0; ch < safeCh; ch += 1) {
      const bytePos = dataOffset + (i * safeCh + ch) * 2;
      sum += view.getInt16(bytePos, true) / 32768;
    }
    out[i] = sum / safeCh;
  }
  return out;
}

/**
 * Resamples audio using linear interpolation (produces `targetLength` samples when specified).
 */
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

/**
 * Duration-preserving WSOLA (Waveform Similarity Overlap-Add) time-stretch.
 * `stretchFactor > 1` lengthens the signal; `< 1` shortens it.
 */
function wsolaTimeStretch(samples: Float32Array, stretchFactor: number, sampleRate: number): Float32Array {
  if (samples.length === 0 || !Number.isFinite(stretchFactor) || Math.abs(stretchFactor - 1.0) < 0.005) {
    return new Float32Array(samples);
  }
  const winSize = Math.max(256, Math.round(sampleRate * 0.032)); // ~32 ms window
  const synthesisHop = Math.max(64, Math.floor(winSize / 2)); // 50% overlap
  const searchRadius = Math.max(32, Math.floor(winSize / 4));
  const targetLen = Math.max(winSize, Math.round(samples.length * stretchFactor));

  if (samples.length <= winSize * 2) {
    return resampleToLength(samples, targetLen);
  }

  // Periodic Hann window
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
      // Maximize cross-correlation in the overlap region for phase coherence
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

/**
 * Duration-preserving pitch shift in semitones:
 * 1. WSOLA stretch by `pitchFactor` (2^(semitones/12))
 * 2. Resample back to original length -> pitch shifts without changing speaking rate.
 */
function applyPitchShift(samples: Float32Array, semitones: number, sampleRate: number): Float32Array {
  if (Math.abs(semitones) <= 0.05) return samples;
  const pitchFactor = Math.pow(2, semitones / 12);
  const stretched = wsolaTimeStretch(samples, pitchFactor, sampleRate);
  return resampleToLength(stretched, samples.length);
}

/**
 * RBJ cookbook biquad shelf filter applied in-place on a copy.
 */
function applyBiquadShelf(
  samples: Float32Array,
  sampleRate: number,
  freqHz: number,
  gainDb: number,
  kind: 'low' | 'high'
): void {
  if (Math.abs(gainDb) <= 0.05 || samples.length === 0) return;
  const a = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * Math.min(freqHz, sampleRate * 0.45)) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = (sinW0 / 2) * Math.sqrt(2);
  const sqrtA2Alpha = 2 * Math.sqrt(a) * alpha;

  let b0: number;
  let b1: number;
  let b2: number;
  let a0: number;
  let a1: number;
  let a2: number;

  if (kind === 'low') {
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

/**
 * Applies controlled metallic robotic modulation (ring modulation + short comb echo)
 * blended softly with dry speech so intelligibility is preserved.
 */
function applyRoboticEffect(samples: Float32Array, amount: number, sampleRate: number): void {
  if (amount <= 0.01 || samples.length === 0) return;
  const wet = Math.min(0.85, Math.max(0, amount));
  const dry = 1 - wet * 0.65;
  const carrierHz = 95;
  const delaySamples = Math.max(16, Math.round(sampleRate * 0.008)); // 8 ms comb resonance
  const snapshot = new Float32Array(samples);

  for (let i = 0; i < samples.length; i += 1) {
    const carrier = Math.sin((2 * Math.PI * carrierHz * i) / sampleRate);
    const ringMod = snapshot[i] * (0.45 + 0.55 * carrier);
    const comb = i >= delaySamples ? snapshot[i - delaySamples] * 0.35 : 0;
    samples[i] = snapshot[i] * dry + (ringMod + comb) * wet * 0.72;
  }
}

/**
 * Applies real offline PCM16 WAV post-processing (pitch shift with duration preservation,
 * shelf EQ, robotic modulation, volume gain, and soft peak limiter).
 * Strictly pure: never mutates the input buffer.
 */
export function processWavAudioBuffer(
  wavBytes: Uint8Array,
  rawConfig?: Partial<VoiceAudioProcessingConfig> | null
): Uint8Array {
  const cfg = sanitizeAudioProcessingConfig(rawConfig);
  if (!hasActiveAudioProcessing(cfg)) {
    return wavBytes;
  }

  const parsed = parsePcmWavHeader(wavBytes);
  if (!parsed.ok || parsed.header.bitsPerSample !== 16) {
    return wavBytes;
  }
  const { sampleRate, channels, dataOffset, dataBytes } = parsed.header;
  let samples = decodePcm16Mono(wavBytes, dataOffset, dataBytes, channels);
  if (samples.length === 0) return wavBytes;

  if (Math.abs(cfg.pitchSemitones) > 0.05) {
    samples = applyPitchShift(samples, cfg.pitchSemitones, sampleRate);
  }
  if (Math.abs(cfg.lowGainDb) > 0.05) {
    applyBiquadShelf(samples, sampleRate, 220, cfg.lowGainDb, 'low');
  }
  if (Math.abs(cfg.highGainDb) > 0.05) {
    applyBiquadShelf(samples, sampleRate, 3200, cfg.highGainDb, 'high');
  }
  if (cfg.roboticAmount > 0.01) {
    applyRoboticEffect(samples, cfg.roboticAmount, sampleRate);
  }

  // Peak protection before applying requested user volume
  if (cfg.normalizePeak) {
    let peak = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const a = Math.abs(samples[i]);
      if (a > peak) peak = a;
    }
    if (peak > 0.96) {
      const scale = 0.96 / peak;
      for (let i = 0; i < samples.length; i += 1) {
        samples[i] *= scale;
      }
    }
  }

  if (Math.abs(cfg.volume - 1.0) > 0.005) {
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] *= cfg.volume;
    }
  }

  return encodePcm16Wav(samples, sampleRate);
}

/**
 * Validates that downloaded bytes are a plausible ONNX model (rejects HTML/JSON/text/PE/ELF executables).
 */
export function validateOnnxModelBuffer(bytes: Uint8Array): { ok: true } | { ok: false; error: string } {
  if (!bytes || bytes.byteLength < 64) {
    return { ok: false, error: 'Ficheiro ONNX vazio ou demasiado pequeno para ser um modelo válido.' };
  }
  // Reject executable magic bytes (Windows MZ/PE, Linux ELF, macOS Mach-O, shell scripts)
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) {
    return { ok: false, error: 'Ficheiro rejeitado: cabeçalho executável Windows (MZ/PE) detetado em vez de ONNX.' };
  }
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    return { ok: false, error: 'Ficheiro rejeitado: cabeçalho executável ELF detetado em vez de ONNX.' };
  }
  if (bytes[0] === 0x23 && bytes[1] === 0x21) {
    return { ok: false, error: 'Ficheiro rejeitado: script executável (#!) detetado em vez de ONNX.' };
  }
  const headText = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(256, bytes.byteLength))).trimStart();
  if (/^(<!doctype html|<html|<head|<body|\{|\[)/i.test(headText)) {
    return { ok: false, error: 'Ficheiro rejeitado: o conteúdo parece ser HTML ou JSON em vez de um modelo ONNX binário.' };
  }
  // ONNX protobuf ModelProto typically begins with field 1 varint (0x08) or another valid protobuf field key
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

  const numSpeakersRaw = typeof parsed.num_speakers === 'number' && Number.isFinite(parsed.num_speakers)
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
