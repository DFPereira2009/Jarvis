export const WHISPER_REQUIRED_SAMPLE_RATE = 16_000;
export const WHISPER_REQUIRED_CHANNELS = 1;
export const WHISPER_REQUIRED_BITS_PER_SAMPLE = 16;
export const MAX_VOICE_AUDIO_DURATION_SECONDS = 120;
export const MAX_VOICE_WAV_INPUT_BYTES = 12 * 1024 * 1024;
export const MAX_VOICE_TTS_AUDIO_BYTES = 16 * 1024 * 1024;

export interface ParsedPcmWavHeader {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  dataOffset: number;
  dataBytes: number;
  durationSeconds: number;
}

export type WavValidationResult =
  | { ok: true; header: ParsedPcmWavHeader }
  | { ok: false; errorCode: 'invalid_audio' | 'unsupported_format' | 'audio_too_large'; error: string };

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i) & 0xff);
  }
}

/**
 * Downmixes multi-channel planar Float32 audio into a single mono channel.
 */
export function mixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return new Float32Array(channels[0]);
  const length = channels[0].length;
  const mono = new Float32Array(length);
  const scale = 1 / channels.length;
  for (let i = 0; i < length; i += 1) {
    let sum = 0;
    for (let ch = 0; ch < channels.length; ch += 1) {
      sum += channels[ch][i] ?? 0;
    }
    mono[i] = sum * scale;
  }
  return mono;
}

/**
 * Pure linear resampler used as fallback when OfflineAudioContext is unavailable.
 */
export function resampleLinear(
  samples: Float32Array,
  fromRate: number,
  toRate: number = WHISPER_REQUIRED_SAMPLE_RATE
): Float32Array {
  if (samples.length === 0 || !Number.isFinite(fromRate) || fromRate <= 0 || !Number.isFinite(toRate) || toRate <= 0) {
    return new Float32Array(0);
  }
  if (Math.round(fromRate) === Math.round(toRate)) {
    return new Float32Array(samples);
  }
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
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
 * Encodes mono Float32 PCM samples into a strict RIFF/WAVE signed 16-bit LE buffer.
 */
export function encodePcm16Wav(
  samples: Float32Array,
  sampleRate: number = WHISPER_REQUIRED_SAMPLE_RATE
): Uint8Array {
  const safeRate = Math.max(8_000, Math.round(sampleRate));
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');

  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // audioFormat = PCM (1)
  view.setUint16(22, WHISPER_REQUIRED_CHANNELS, true); // mono
  view.setUint32(24, safeRate, true);
  view.setUint32(28, safeRate * WHISPER_REQUIRED_CHANNELS * 2, true); // byteRate
  view.setUint16(32, WHISPER_REQUIRED_CHANNELS * 2, true); // blockAlign
  view.setUint16(34, WHISPER_REQUIRED_BITS_PER_SAMPLE, true);

  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const raw = samples[i];
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    const pcm = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, Math.max(-32768, Math.min(32767, pcm)), true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Encodes planar multi-channel Float32 PCM samples into a strict RIFF/WAVE signed 16-bit LE buffer.
 */
export function encodePcm16WavChannels(
  channels: Float32Array[],
  sampleRate: number = WHISPER_REQUIRED_SAMPLE_RATE
): Uint8Array {
  if (channels.length === 0) {
    return encodePcm16Wav(new Float32Array(0), sampleRate);
  }
  if (channels.length === 1) {
    return encodePcm16Wav(channels[0], sampleRate);
  }
  const safeRate = Math.max(8_000, Math.round(sampleRate));
  const safeCh = Math.min(8, Math.max(1, channels.length));
  const frameCount = channels[0].length;
  const blockAlign = safeCh * 2;
  const dataBytes = frameCount * blockAlign;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');

  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, safeCh, true);
  view.setUint32(24, safeRate, true);
  view.setUint32(28, safeRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, WHISPER_REQUIRED_BITS_PER_SAMPLE, true);

  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < frameCount; i += 1) {
    for (let ch = 0; ch < safeCh; ch += 1) {
      const raw = channels[ch]?.[i] ?? 0;
      const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
      const pcm = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
      view.setInt16(offset, Math.max(-32768, Math.min(32767, pcm)), true);
      offset += 2;
    }
  }

  return new Uint8Array(buffer);
}

/**
 * Decodes PCM16 little-endian audio bytes from a parsed WAV buffer into planar Float32 [-1, 1] arrays.
 */
export function decodePcm16Channels(
  wav: Uint8Array,
  dataOffset: number,
  dataBytes: number,
  channels: number
): Float32Array[] {
  const safeCh = Math.max(1, Math.min(8, channels));
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const maxAvailableBytes = Math.max(0, wav.byteLength - dataOffset);
  const usableBytes = Math.min(dataBytes, maxAvailableBytes);
  const totalSamples = Math.floor(usableBytes / 2);
  const frameCount = Math.floor(totalSamples / safeCh);
  const out = Array.from({ length: safeCh }, () => new Float32Array(frameCount));

  for (let i = 0; i < frameCount; i += 1) {
    for (let ch = 0; ch < safeCh; ch += 1) {
      const bytePos = dataOffset + (i * safeCh + ch) * 2;
      out[ch][i] = view.getInt16(bytePos, true) / 32768;
    }
  }
  return out;
}

export const WAV_FORMAT_PCM = 1;
export const WAV_FORMAT_IEEE_FLOAT = 3;

export type NormalizeWavToPcm16Result =
  | {
      ok: true;
      wavBytes: Uint8Array;
      converted: boolean;
      sourceFormat: number;
      sourceBitsPerSample: number;
      header: ParsedPcmWavHeader;
      sanitizedNonFiniteSamples: number;
      clippedSamples: number;
    }
  | { ok: false; errorCode: 'invalid_audio' | 'unsupported_format' | 'audio_too_large'; error: string };

/**
 * Converts a single IEEE Float32 sample into signed 16-bit PCM.
 * Finite values outside [-1, 1] are clipped; NaN and ±Infinity are sanitized to 0.
 */
export function convertFloat32ToInt16(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const clamped = Math.max(-1, Math.min(1, sample));
  const pcm = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  return Math.max(-32768, Math.min(32767, pcm));
}

function inspectWavHeader(
  bytes: Uint8Array,
  options: { strictChunkBounds?: boolean } = {}
): WavValidationResult {
  if (!bytes || bytes.byteLength < 44) {
    return {
      ok: false,
      errorCode: 'invalid_audio',
      error: 'Áudio WAV inválido ou truncado (cabeçalho RIFF/WAVE incompleto).',
    };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    return {
      ok: false,
      errorCode: 'unsupported_format',
      error: 'Formato inválido: esperado WAV PCM (RIFF/WAVE). Formatos WebM/OGG/MP3 devem ser convertidos localmente antes do envio.',
    };
  }

  let offset = 12;
  let fmt: {
    audioFormat: number;
    channels: number;
    sampleRate: number;
    byteRate: number;
    blockAlign: number;
    bitsPerSample: number;
  } | null = null;
  let dataOffset = -1;
  let dataBytes = 0;

  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadOffset = offset + 8;

    if (chunkId === 'fmt ') {
      if (chunkSize < 16 || payloadOffset + 16 > bytes.byteLength) {
        return { ok: false, errorCode: 'invalid_audio', error: 'Chunk "fmt " WAV inválido ou truncado.' };
      }
      fmt = {
        audioFormat: view.getUint16(payloadOffset, true),
        channels: view.getUint16(payloadOffset + 2, true),
        sampleRate: view.getUint32(payloadOffset + 4, true),
        byteRate: view.getUint32(payloadOffset + 8, true),
        blockAlign: view.getUint16(payloadOffset + 12, true),
        bitsPerSample: view.getUint16(payloadOffset + 14, true),
      };
    } else if (chunkId === 'data') {
      dataOffset = payloadOffset;
      const remaining = Math.max(0, bytes.byteLength - payloadOffset);
      if (options.strictChunkBounds && chunkSize !== 0xffffffff && chunkSize > remaining) {
        return {
          ok: false,
          errorCode: 'invalid_audio',
          error: `Ficheiro WAV truncado: bloco "data" declara ${chunkSize} bytes, mas apenas ${remaining} estão disponíveis.`,
        };
      }
      // Some streaming WAV encoders emit 0xFFFFFFFF; clamp to actual bytes remaining.
      dataBytes = chunkSize === 0xffffffff || chunkSize > remaining ? remaining : chunkSize;
      break;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    const nextOffset = payloadOffset + paddedSize;
    if (nextOffset <= offset || nextOffset > bytes.byteLength) {
      break;
    }
    offset = nextOffset;
  }

  if (!fmt) {
    return { ok: false, errorCode: 'invalid_audio', error: 'Cabeçalho WAV sem secção "fmt ".' };
  }
  if (fmt.channels <= 0 || fmt.channels > 32 || fmt.sampleRate <= 0 || fmt.sampleRate > 384_000 || fmt.bitsPerSample <= 0) {
    return { ok: false, errorCode: 'invalid_audio', error: 'Parâmetros de áudio WAV inválidos.' };
  }
  if (dataOffset === -1 || dataBytes <= 0) {
    return { ok: false, errorCode: 'invalid_audio', error: 'Ficheiro WAV sem dados de áudio.' };
  }

  const expectedBytesPerSec = fmt.sampleRate * fmt.channels * (fmt.bitsPerSample / 8);
  const durationSeconds = expectedBytesPerSec > 0 ? dataBytes / expectedBytesPerSec : 0;

  return {
    ok: true,
    header: {
      ...fmt,
      dataOffset,
      dataBytes,
      durationSeconds,
    },
  };
}

/**
 * Parses and validates a standard RIFF/WAVE PCM header (handles extra metadata chunks before `data`).
 */
export function parsePcmWavHeader(bytes: Uint8Array): WavValidationResult {
  const inspected = inspectWavHeader(bytes);
  if (!inspected.ok) return inspected;
  if (inspected.header.audioFormat !== WAV_FORMAT_PCM) {
    return {
      ok: false,
      errorCode: 'unsupported_format',
      error: `Codificação WAV não suportada (audioFormat=${inspected.header.audioFormat}). Utilize PCM 16-bit.`,
    };
  }
  return inspected;
}

/**
 * Validates and normalizes a WAV buffer to strict RIFF/WAVE signed 16-bit PCM (`audioFormat=1`).
 * - Valid PCM 16-bit inputs are returned as-is (zero copy, zero conversion).
 * - Valid IEEE Float32 (`audioFormat=3`, 32-bit) inputs are safely converted to PCM 16-bit,
 *   preserving sample rate, channel count, interleaved order, and exact duration.
 * - Malformed, truncated, misaligned, or unsupported WAV encodings are rejected with clear errors.
 */
export function normalizeWavToPcm16(
  bytes: Uint8Array,
  options: { maxOutputBytes?: number } = {}
): NormalizeWavToPcm16Result {
  const inspected = inspectWavHeader(bytes, { strictChunkBounds: true });
  if (!inspected.ok) return inspected;

  const { header } = inspected;
  const bytesPerSample = header.bitsPerSample / 8;
  if (!Number.isInteger(bytesPerSample) || bytesPerSample <= 0) {
    return {
      ok: false,
      errorCode: 'invalid_audio',
      error: `Profundidade de bits WAV inválida (${header.bitsPerSample}-bit).`,
    };
  }

  const frameBytes = header.channels * bytesPerSample;
  if (header.blockAlign !== 0 && header.blockAlign !== frameBytes) {
    return {
      ok: false,
      errorCode: 'invalid_audio',
      error: `Cabeçalho WAV inconsistente (blockAlign=${header.blockAlign}, esperado=${frameBytes}).`,
    };
  }
  if (header.dataBytes < frameBytes || header.dataBytes % frameBytes !== 0) {
    return {
      ok: false,
      errorCode: 'invalid_audio',
      error: 'Dados de áudio WAV truncados ou desalinhados (frame incompleto).',
    };
  }

  if (header.audioFormat === WAV_FORMAT_PCM) {
    if (header.bitsPerSample !== 16) {
      return {
        ok: false,
        errorCode: 'unsupported_format',
        error: `Codificação PCM WAV não suportada (${header.bitsPerSample}-bit). Utilize PCM 16-bit ou IEEE Float32.`,
      };
    }
    return {
      ok: true,
      wavBytes: bytes,
      converted: false,
      sourceFormat: header.audioFormat,
      sourceBitsPerSample: header.bitsPerSample,
      header,
      sanitizedNonFiniteSamples: 0,
      clippedSamples: 0,
    };
  }

  if (header.audioFormat !== WAV_FORMAT_IEEE_FLOAT) {
    return {
      ok: false,
      errorCode: 'unsupported_format',
      error: `Codificação WAV não suportada (audioFormat=${header.audioFormat}). Utilize PCM 16-bit ou IEEE Float32.`,
    };
  }

  if (header.bitsPerSample !== 32) {
    return {
      ok: false,
      errorCode: 'unsupported_format',
      error: `Codificação WAV IEEE Float não suportada (${header.bitsPerSample}-bit). Apenas IEEE Float 32-bit é suportado.`,
    };
  }

  const frameCount = header.dataBytes / frameBytes;
  const totalSamples = frameCount * header.channels;
  const outDataBytes = totalSamples * 2;
  const outTotalBytes = 44 + outDataBytes;
  const maxOutputBytes = options.maxOutputBytes ?? MAX_VOICE_TTS_AUDIO_BYTES;
  if (outTotalBytes > maxOutputBytes) {
    return {
      ok: false,
      errorCode: 'audio_too_large',
      error: `Áudio WAV convertido excede o limite de ${(maxOutputBytes / (1024 * 1024)).toFixed(0)} MB.`,
    };
  }

  const outBlockAlign = header.channels * 2;
  const outByteRate = header.sampleRate * outBlockAlign;
  const outBuffer = new ArrayBuffer(outTotalBytes);
  const outView = new DataView(outBuffer);

  writeAscii(outView, 0, 'RIFF');
  outView.setUint32(4, 36 + outDataBytes, true);
  writeAscii(outView, 8, 'WAVE');

  writeAscii(outView, 12, 'fmt ');
  outView.setUint32(16, 16, true);
  outView.setUint16(20, WAV_FORMAT_PCM, true);
  outView.setUint16(22, header.channels, true);
  outView.setUint32(24, header.sampleRate, true);
  outView.setUint32(28, outByteRate, true);
  outView.setUint16(32, outBlockAlign, true);
  outView.setUint16(34, 16, true);

  writeAscii(outView, 36, 'data');
  outView.setUint32(40, outDataBytes, true);

  const inView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let inOffset = header.dataOffset;
  let outOffset = 44;
  let sanitizedNonFiniteSamples = 0;
  let clippedSamples = 0;

  for (let i = 0; i < totalSamples; i += 1) {
    const raw = inView.getFloat32(inOffset, true);
    if (!Number.isFinite(raw)) {
      sanitizedNonFiniteSamples += 1;
    } else if (raw > 1 || raw < -1) {
      clippedSamples += 1;
    }
    outView.setInt16(outOffset, convertFloat32ToInt16(raw), true);
    inOffset += 4;
    outOffset += 2;
  }

  return {
    ok: true,
    wavBytes: new Uint8Array(outBuffer),
    converted: true,
    sourceFormat: header.audioFormat,
    sourceBitsPerSample: header.bitsPerSample,
    header: {
      audioFormat: WAV_FORMAT_PCM,
      channels: header.channels,
      sampleRate: header.sampleRate,
      byteRate: outByteRate,
      blockAlign: outBlockAlign,
      bitsPerSample: 16,
      dataOffset: 44,
      dataBytes: outDataBytes,
      durationSeconds: frameCount / header.sampleRate,
    },
    sanitizedNonFiniteSamples,
    clippedSamples,
  };
}

/**
 * Validates that a WAV buffer matches the exact native Whisper.cpp input contract:
 * PCM signed 16-bit LE, mono (1 channel), 16 kHz, non-empty, within duration and size limits.
 */
export function validateWhisperWavBuffer(
  bytes: Uint8Array,
  options: { maxDurationSeconds?: number; maxBytes?: number } = {}
): WavValidationResult {
  const maxBytes = options.maxBytes ?? MAX_VOICE_WAV_INPUT_BYTES;
  const maxDurationSeconds = options.maxDurationSeconds ?? MAX_VOICE_AUDIO_DURATION_SECONDS;

  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, errorCode: 'invalid_audio', error: 'Nenhum áudio recebido para transcrição.' };
  }
  if (bytes.byteLength > maxBytes) {
    return {
      ok: false,
      errorCode: 'audio_too_large',
      error: `Áudio WAV excede o limite de ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`,
    };
  }

  const parsed = parsePcmWavHeader(bytes);
  if (!parsed.ok) return parsed;
  const { header } = parsed;

  if (header.channels !== WHISPER_REQUIRED_CHANNELS) {
    return {
      ok: false,
      errorCode: 'unsupported_format',
      error: `Whisper.cpp requer áudio mono (1 canal); recebido ${header.channels} canais.`,
    };
  }
  if (header.sampleRate !== WHISPER_REQUIRED_SAMPLE_RATE) {
    return {
      ok: false,
      errorCode: 'unsupported_format',
      error: `Whisper.cpp requer 16000 Hz; recebido ${header.sampleRate} Hz.`,
    };
  }
  if (header.bitsPerSample !== WHISPER_REQUIRED_BITS_PER_SAMPLE) {
    return {
      ok: false,
      errorCode: 'unsupported_format',
      error: `Whisper.cpp requer PCM 16-bit; recebido ${header.bitsPerSample}-bit.`,
    };
  }
  if (header.durationSeconds > maxDurationSeconds) {
    return {
      ok: false,
      errorCode: 'audio_too_large',
      error: `Áudio excede a duração máxima permitida de ${maxDurationSeconds}s.`,
    };
  }

  return parsed;
}
