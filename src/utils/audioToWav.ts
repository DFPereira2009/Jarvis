import {
  MAX_VOICE_AUDIO_DURATION_SECONDS,
  MAX_VOICE_WAV_INPUT_BYTES,
  WHISPER_REQUIRED_SAMPLE_RATE,
  encodePcm16Wav,
  mixToMono,
  resampleLinear,
  validateWhisperWavBuffer,
} from '../shared/voiceWav';

export type ConvertAudioToWavResult =
  | { ok: true; blob: Blob; durationSeconds: number; sampleRate: number; channels: number; alreadyCompatible: boolean }
  | { ok: false; errorCode: 'unsupported_format' | 'invalid_audio' | 'audio_too_large' | 'decode_failed'; error: string };

const MAX_ENCODED_INPUT_FILE_BYTES = 25 * 1024 * 1024;

function getAudioContextConstructor(): (typeof AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function getOfflineAudioContextConstructor(): (typeof OfflineAudioContext) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    OfflineAudioContext?: typeof OfflineAudioContext;
    webkitOfflineAudioContext?: typeof OfflineAudioContext;
  };
  return win.OfflineAudioContext ?? win.webkitOfflineAudioContext ?? null;
}

async function renderToMono16k(decoded: AudioBuffer): Promise<Float32Array> {
  const channelData: Float32Array[] = [];
  for (let ch = 0; ch < decoded.numberOfChannels; ch += 1) {
    channelData.push(decoded.getChannelData(ch));
  }
  const mono = mixToMono(channelData);

  if (Math.round(decoded.sampleRate) === WHISPER_REQUIRED_SAMPLE_RATE) {
    return mono;
  }

  const OfflineCtor = getOfflineAudioContextConstructor();
  if (OfflineCtor) {
    try {
      const targetFrames = Math.max(1, Math.ceil(decoded.duration * WHISPER_REQUIRED_SAMPLE_RATE));
      const offline = new OfflineCtor(1, targetFrames, WHISPER_REQUIRED_SAMPLE_RATE);
      const srcBuffer = offline.createBuffer(1, mono.length, decoded.sampleRate);
      srcBuffer.copyToChannel(new Float32Array(mono), 0);
      const source = offline.createBufferSource();
      source.buffer = srcBuffer;
      source.connect(offline.destination);
      source.start(0);
      const rendered = await offline.startRendering();
      return new Float32Array(rendered.getChannelData(0));
    } catch {
      // Fallback cleanly to deterministic linear resampling below
    }
  }

  return resampleLinear(mono, decoded.sampleRate, WHISPER_REQUIRED_SAMPLE_RATE);
}

/**
 * Decodes browser-recorded audio (WebM/OGG) or imported audio files locally in the renderer
 * without FFmpeg, converting to strict 16 kHz mono signed 16-bit LE PCM WAV for Whisper.cpp.
 */
export async function convertAudioBlobToWhisperWav(
  input: Blob,
  options: { maxDurationSeconds?: number; maxWavBytes?: number } = {}
): Promise<ConvertAudioToWavResult> {
  const maxDurationSeconds = options.maxDurationSeconds ?? MAX_VOICE_AUDIO_DURATION_SECONDS;
  const maxWavBytes = options.maxWavBytes ?? MAX_VOICE_WAV_INPUT_BYTES;

  if (!input || input.size === 0) {
    return {
      ok: false,
      errorCode: 'invalid_audio',
      error: 'O áudio capturado ou selecionado está vazio.',
    };
  }
  if (input.size > MAX_ENCODED_INPUT_FILE_BYTES) {
    return {
      ok: false,
      errorCode: 'audio_too_large',
      error: `O ficheiro de áudio excede o limite de ${(MAX_ENCODED_INPUT_FILE_BYTES / (1024 * 1024)).toFixed(0)} MB.`,
    };
  }

  let rawBuffer: ArrayBuffer;
  try {
    rawBuffer = await input.arrayBuffer();
  } catch {
    return {
      ok: false,
      errorCode: 'invalid_audio',
      error: 'Não foi possível ler os bytes do ficheiro de áudio.',
    };
  }

  // Fast path: skip decoding when the input is already valid 16 kHz mono 16-bit PCM WAV.
  const rawBytes = new Uint8Array(rawBuffer);
  const preCheck = validateWhisperWavBuffer(rawBytes, {
    maxDurationSeconds,
    maxBytes: maxWavBytes,
  });
  if (preCheck.ok) {
    return {
      ok: true,
      blob: new Blob([rawBytes], { type: 'audio/wav' }),
      durationSeconds: preCheck.header.durationSeconds,
      sampleRate: preCheck.header.sampleRate,
      channels: preCheck.header.channels,
      alreadyCompatible: true,
    };
  }

  const AudioCtxCtor = getAudioContextConstructor();
  if (!AudioCtxCtor) {
    return {
      ok: false,
      errorCode: 'unsupported_format',
      error:
        'Este ambiente não suporta descodificação local de áudio (AudioContext). Utilize um ficheiro WAV 16 kHz mono PCM 16-bit.',
    };
  }

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtxCtor();
    // decodeAudioData may detach the ArrayBuffer, so pass a fresh slice.
    const decoded = await ctx.decodeAudioData(rawBuffer.slice(0));
    if (!decoded || decoded.duration <= 0 || decoded.length === 0) {
      return {
        ok: false,
        errorCode: 'invalid_audio',
        error: 'O ficheiro de áudio não contém amostras válidas.',
      };
    }
    if (decoded.duration > maxDurationSeconds) {
      return {
        ok: false,
        errorCode: 'audio_too_large',
        error: `A gravação/ficheiro excede a duração máxima permitida (${maxDurationSeconds}s).`,
      };
    }

    const mono16k = await renderToMono16k(decoded);
    const wavBytes = encodePcm16Wav(mono16k, WHISPER_REQUIRED_SAMPLE_RATE);
    const wavCheck = validateWhisperWavBuffer(wavBytes, {
      maxDurationSeconds,
      maxBytes: maxWavBytes,
    });
    if (!wavCheck.ok) {
      return {
        ok: false,
        errorCode: wavCheck.errorCode,
        error: wavCheck.error,
      };
    }

    const copy = new Uint8Array(wavBytes.byteLength);
    copy.set(wavBytes);
    return {
      ok: true,
      blob: new Blob([copy], { type: 'audio/wav' }),
      durationSeconds: wavCheck.header.durationSeconds,
      sampleRate: wavCheck.header.sampleRate,
      channels: wavCheck.header.channels,
      alreadyCompatible: false,
    };
  } catch {
    return {
      ok: false,
      errorCode: 'decode_failed',
      error:
        'Não foi possível descodificar este formato de áudio localmente (sem FFmpeg). Converta para WAV 16 kHz mono PCM 16-bit e tente novamente.',
    };
  } finally {
    if (ctx) {
      try {
        await ctx.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}
