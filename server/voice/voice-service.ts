import { execFile, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PIPER_TUGAO_RECOMMENDED_PARAMS,
  VOICE_ENGINE_CATALOG,
  classifyEspeakHelpOutput,
  classifyPiperHelpOutput,
  classifyVoiceRuntimeError,
  classifyWhisperHelpOutput,
  detectPiperCapabilities,
  getCuratedVoiceModel,
  isVoiceCloningAllowed,
  parsePiperVersionOutput,
  validateLocalLoopbackUrl,
  validateVoiceModelForEngine,
  validateVoiceRequestId,
  type PiperCapabilities,
  type PiperVariant,
  type SttEngineId,
  type TtsEngineId,
  type WhisperVariant,
} from '../../src/shared/voiceCatalog';
import { normalizePtPtForSpeech } from '../../src/shared/ptPtVoiceNormalizer';
import {
  MAX_VOICE_TTS_AUDIO_BYTES,
  parsePcmWavHeader,
  validateWhisperWavBuffer,
} from '../../src/shared/voiceWav';
import type {
  ExecFileRunner,
  SttTranscribeRequest,
  SttTranscribeResult,
  TtsSynthesizeRequest,
  TtsSynthesizeResult,
  VoiceEngineProbeResult,
} from './engine-interfaces';
import type { VoiceModelManager } from './voice-model-manager';

export { classifyPiperHelpOutput, classifyWhisperHelpOutput, detectPiperCapabilities };
export type { PiperCapabilities, PiperVariant, WhisperVariant };

const MAX_TTS_TEXT_CHARS = 4_000;
const CHATTERBOX_SYNTH_TIMEOUT_MS = 30_000;
const PROBE_CACHE_TTL_MS = 15_000;

export interface VoiceServiceOptions {
  cacheDir: string;
  modelManager: VoiceModelManager;
  platform?: NodeJS.Platform;
  execRunner?: ExecFileRunner;
  fetchImpl?: typeof fetch;
}

interface ProbeCacheEntry<T> {
  checkedAt: number;
  mtimeMs: number;
  value: T;
}

function getSafeMtimeMs(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return -1;
  }
}

function killProcessTree(child: ChildProcess, platform: NodeJS.Platform): void {
  if (!child.pid) {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    return;
  }
  if (platform === 'win32') {
    try {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
        // Ignore errors if process already exited
      });
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    child.kill('SIGTERM');
    const forceKillTimer = setTimeout(() => {
      try {
        if (child.exitCode === null && !child.killed) {
          child.kill('SIGKILL');
        }
      } catch {
        // ignore if already exited
      }
    }, 500);
    forceKillTimer.unref();
    child.once('exit', () => clearTimeout(forceKillTimer));
  } catch {
    // ignore
  }
}

function createDefaultExecRunner(platform: NodeJS.Platform): ExecFileRunner {
  return (file, args, options) =>
    new Promise((resolve, reject) => {
      let settled = false;
      let onAbort: (() => void) | null = null;
      let child: ChildProcess | null = null;

      const cleanupListener = () => {
        if (options.signal && onAbort) {
          options.signal.removeEventListener('abort', onAbort);
          onAbort = null;
        }
      };

      child = execFile(
        file,
        args,
        {
          timeout: options.timeoutMs ?? 60_000,
          maxBuffer: options.maxBuffer ?? 10 * 1024 * 1024,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          cleanupListener();
          if (settled) return;
          settled = true;
          if (err) {
            const detail = stderr?.toString?.() || stdout?.toString?.() || err.message;
            reject(new Error(detail));
            return;
          }
          resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        }
      );

      if (options.signal) {
        onAbort = () => {
          if (child) killProcessTree(child, platform);
        };
        if (options.signal.aborted) {
          onAbort();
        } else {
          options.signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      if (options.stdin !== undefined && child.stdin) {
        child.stdin.on('error', () => {
          // Ignore EPIPE when child exits early (e.g. invalid args)
        });
        if (typeof options.stdin === 'string') {
          child.stdin.end(options.stdin, 'utf8');
        } else {
          child.stdin.end(options.stdin);
        }
      }
    });
}

// CLI help classifiers imported from ../../src/shared/voiceCatalog and re-exported above.

export interface PiperModelInferenceDefaults {
  noiseScale: number;
  noiseWidth: number;
  lengthScale: number;
  sampleRate: number | null;
  voiceCode: string | null;
  fromJson: boolean;
}

export function readPiperModelInferenceDefaults(onnxPath: string | null): PiperModelInferenceDefaults {
  const fallback: PiperModelInferenceDefaults = {
    noiseScale: PIPER_TUGAO_RECOMMENDED_PARAMS.noiseScale,
    noiseWidth: PIPER_TUGAO_RECOMMENDED_PARAMS.noiseWidth,
    lengthScale: 1.0,
    sampleRate: null,
    voiceCode: null,
    fromJson: false,
  };
  if (!onnxPath) return fallback;
  const jsonPath = onnxPath.endsWith('.json') ? onnxPath : `${onnxPath}.json`;
  try {
    const stat = fs.lstatSync(jsonPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 1_048_576) {
      return fallback;
    }
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
      audio?: { sample_rate?: unknown };
      espeak?: { voice?: unknown };
      inference?: { noise_scale?: unknown; noise_w?: unknown; length_scale?: unknown };
    };
    const inf = parsed.inference ?? {};
    const noiseScale =
      typeof inf.noise_scale === 'number' && Number.isFinite(inf.noise_scale)
        ? Math.min(1.2, Math.max(0.1, inf.noise_scale))
        : fallback.noiseScale;
    const noiseWidth =
      typeof inf.noise_w === 'number' && Number.isFinite(inf.noise_w)
        ? Math.min(1.5, Math.max(0.1, inf.noise_w))
        : fallback.noiseWidth;
    const lengthScale =
      typeof inf.length_scale === 'number' && Number.isFinite(inf.length_scale)
        ? Math.min(2.0, Math.max(0.5, inf.length_scale))
        : fallback.lengthScale;
    const sampleRate =
      typeof parsed.audio?.sample_rate === 'number' && Number.isFinite(parsed.audio.sample_rate)
        ? parsed.audio.sample_rate
        : null;
    const voiceCode =
      typeof parsed.espeak?.voice === 'string' && parsed.espeak.voice.trim()
        ? parsed.espeak.voice.trim()
        : null;
    const fromJson =
      typeof inf.noise_scale === 'number' || typeof inf.noise_w === 'number' || typeof inf.length_scale === 'number';
    return {
      noiseScale: Number(noiseScale.toFixed(3)),
      noiseWidth: Number(noiseWidth.toFixed(3)),
      lengthScale: Number(lengthScale.toFixed(3)),
      sampleRate,
      voiceCode,
      fromJson,
    };
  } catch {
    return fallback;
  }
}

export interface BuildPiperArgsOptions {
  capabilities?: PiperCapabilities | null;
  noiseScale?: number;
  noiseWidth?: number;
  sentenceSilence?: number;
  volume?: number;
  applyVolumeFlag?: boolean;
}

export function buildPiperArgs(
  variant: PiperVariant,
  modelPath: string,
  outputWavPath: string,
  lengthScale: number,
  options?: BuildPiperArgsOptions
): string[] {
  const caps = options?.capabilities;
  const outputFlag = caps?.outputFileFlag ?? (variant === 'piper1-gpl' ? '--output-file' : '--output_file');
  const lengthFlag = caps?.lengthScaleFlag ?? (variant === 'piper1-gpl' ? '--length-scale' : '--length_scale');
  const clampedLength = Math.min(2.0, Math.max(0.5, Number.isFinite(lengthScale) ? lengthScale : 1.0));
  const args = ['--model', modelPath, outputFlag, outputWavPath, lengthFlag, String(Number(clampedLength.toFixed(2)))];

  if (caps?.noiseScaleFlag && typeof options?.noiseScale === 'number' && Number.isFinite(options.noiseScale)) {
    const val = Math.min(1.2, Math.max(0.1, options.noiseScale));
    args.push(caps.noiseScaleFlag, String(Number(val.toFixed(3))));
  }
  if (caps?.noiseWidthFlag && typeof options?.noiseWidth === 'number' && Number.isFinite(options.noiseWidth)) {
    const val = Math.min(1.5, Math.max(0.1, options.noiseWidth));
    args.push(caps.noiseWidthFlag, String(Number(val.toFixed(3))));
  }
  if (caps?.sentenceSilenceFlag && typeof options?.sentenceSilence === 'number' && Number.isFinite(options.sentenceSilence)) {
    const val = Math.min(1.5, Math.max(0.0, options.sentenceSilence));
    args.push(caps.sentenceSilenceFlag, String(Number(val.toFixed(2))));
  }
  if (
    options?.applyVolumeFlag &&
    caps?.volumeFlag &&
    typeof options.volume === 'number' &&
    Number.isFinite(options.volume)
  ) {
    const val = Math.min(1.0, Math.max(0.0, options.volume));
    args.push(caps.volumeFlag, String(Number(val.toFixed(2))));
  }
  return args;
}

function mapWhisperLang(language: string, mode: 'manual' | 'auto'): string {
  if (mode === 'auto') return 'auto';
  const base = language.split('-')[0].toLowerCase();
  return ['pt', 'en', 'es', 'fr'].includes(base) ? base : 'pt';
}

async function readResponseWithByteLimit(
  resp: Response,
  maxBytes: number,
  signal: AbortSignal
): Promise<{ ok: true; buffer: Buffer } | { ok: false; error: string }> {
  const contentLen = resp.headers.get('content-length');
  if (contentLen) {
    const parsed = Number(contentLen);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { ok: false, error: `Resposta de áudio excede o limite de ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.` };
    }
  }
  if (!resp.body) {
    const arr = await resp.arrayBuffer();
    if (arr.byteLength === 0) return { ok: false, error: 'Servidor local devolveu resposta de áudio vazia.' };
    if (arr.byteLength > maxBytes) {
      return { ok: false, error: `Resposta de áudio excede o limite de ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.` };
    }
    return { ok: true, buffer: Buffer.from(arr) };
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal.aborted) {
        try {
          void reader.cancel('cancelled');
        } catch {
          // ignore
        }
        throw new Error('cancelled');
      }
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          void reader.cancel('size_limit_exceeded');
        } catch {
          // ignore
        }
        return { ok: false, error: `Resposta de áudio excede o limite de ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.` };
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  if (total === 0) {
    return { ok: false, error: 'Servidor local devolveu áudio vazio.' };
  }
  return { ok: true, buffer: Buffer.concat(chunks, total) };
}

export class VoiceService {
  private readonly tempDir: string;
  private readonly modelManager: VoiceModelManager;
  private readonly platform: NodeJS.Platform;
  private readonly execRunner: ExecFileRunner;
  private readonly fetchImpl: typeof fetch;
  private readonly activeSttControllers = new Map<string, AbortController>();
  private readonly activeTtsControllers = new Map<string, AbortController>();
  private readonly inFlightOperations = new Set<Promise<unknown>>();
  private readonly whisperProbeCache = new Map<string, ProbeCacheEntry<{ variant: WhisperVariant; compatible: boolean; detail: string }>>();
  private readonly piperProbeCache = new Map<
    string,
    ProbeCacheEntry<{
      variant: PiperVariant;
      compatible: boolean;
      detail: string;
      version: string | null;
      meetsPiper15: boolean | null;
      capabilities: PiperCapabilities | null;
    }>
  >();
  private readonly espeakProbeCache = new Map<
    string,
    ProbeCacheEntry<{ variant: 'espeak-ng' | 'espeak' | 'unknown'; compatible: boolean; detail: string }>
  >();
  private readonly executableCache = new Map<string, { checkedAt: number; path: string | null }>();

  constructor(options: VoiceServiceOptions) {
    this.tempDir = path.resolve(options.cacheDir, 'voice-tmp');
    this.modelManager = options.modelManager;
    this.platform = options.platform ?? process.platform;
    this.execRunner = options.execRunner ?? createDefaultExecRunner(this.platform);
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (!fs.existsSync(this.tempDir)) {
      fs.mkdirSync(this.tempDir, { recursive: true });
    }
  }

  private async findExecutable(names: string[], forceRefresh = false): Promise<string | null> {
    const cacheKey = names.join('|');
    const cached = this.executableCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.checkedAt < PROBE_CACHE_TTL_MS) {
      return cached.path;
    }

    const finder = this.platform === 'win32' ? 'where' : 'which';
    let found: string | null = null;
    for (const name of names) {
      try {
        const { stdout } = await this.execRunner(finder, [name], { timeoutMs: 2500 });
        const first = stdout.trim().split(/\r?\n/).find(Boolean);
        if (first) {
          found = first.trim();
          break;
        }
      } catch {
        // not on PATH
      }
    }
    if (!found && this.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA;
      if (localAppData) {
        for (const name of names) {
          const candidates = [
            path.join(localAppData, 'Programs', 'whisper.cpp', `${name}.exe`),
            path.join(localAppData, 'Programs', 'piper', `${name}.exe`),
            path.join(localAppData, 'Jarvis', 'bin', `${name}.exe`),
          ];
          for (const candidate of candidates) {
            if (fs.existsSync(candidate)) {
              found = candidate;
              break;
            }
          }
          if (found) break;
        }
      }
    }

    this.executableCache.set(cacheKey, { checkedAt: Date.now(), path: found });
    return found;
  }

  private async detectWhisperVariant(
    execPath: string,
    forceRefresh = false
  ): Promise<{ variant: WhisperVariant; compatible: boolean; detail: string }> {
    const mtimeMs = getSafeMtimeMs(execPath);
    const cached = this.whisperProbeCache.get(execPath);
    if (!forceRefresh && cached && cached.mtimeMs === mtimeMs && Date.now() - cached.checkedAt < PROBE_CACHE_TTL_MS) {
      return cached.value;
    }
    let result: { variant: WhisperVariant; compatible: boolean; detail: string };
    try {
      const { stdout, stderr } = await this.execRunner(execPath, ['--help'], { timeoutMs: 2500 });
      result = classifyWhisperHelpOutput(`${stdout}\n${stderr}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Some CLI binaries print help with exit code 1
      const classified = classifyWhisperHelpOutput(msg);
      result = classified.compatible
        ? classified
        : {
            variant: 'unknown',
            compatible: false,
            detail: `Não foi possível confirmar compatibilidade do executável whisper-cli (--help falhou).`,
          };
    }
    this.whisperProbeCache.set(execPath, { checkedAt: Date.now(), mtimeMs, value: result });
    return result;
  }

  private async detectPiperVariant(
    execPath: string,
    forceRefresh = false
  ): Promise<{
    variant: PiperVariant;
    compatible: boolean;
    detail: string;
    version: string | null;
    meetsPiper15: boolean | null;
    capabilities: PiperCapabilities | null;
  }> {
    const mtimeMs = getSafeMtimeMs(execPath);
    const cached = this.piperProbeCache.get(execPath);
    if (!forceRefresh && cached && cached.mtimeMs === mtimeMs && Date.now() - cached.checkedAt < PROBE_CACHE_TTL_MS) {
      return cached.value;
    }
    let helpRaw = '';
    let helpResult: { variant: PiperVariant; compatible: boolean; detail: string };
    try {
      const { stdout, stderr } = await this.execRunner(execPath, ['--help'], { timeoutMs: 2500 });
      helpRaw = `${stdout}\n${stderr}`;
      helpResult = classifyPiperHelpOutput(helpRaw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      helpRaw = msg;
      const classified = classifyPiperHelpOutput(msg);
      helpResult = classified.compatible
        ? classified
        : {
            variant: 'unknown',
            compatible: false,
            detail: 'Não foi possível confirmar a variante CLI do executável Piper (--help falhou).',
          };
    }

    const capabilities = helpResult.compatible ? detectPiperCapabilities(helpRaw) : null;

    let versionInfo: { version: string | null; meetsPiper15: boolean | null } = {
      version: null,
      meetsPiper15: null,
    };
    if (helpResult.compatible) {
      try {
        const { stdout, stderr } = await this.execRunner(execPath, ['--version'], { timeoutMs: 2500 });
        versionInfo = parsePiperVersionOutput(`${stdout}\n${stderr}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        versionInfo = parsePiperVersionOutput(msg);
      }
    }

    const result = {
      ...helpResult,
      version: versionInfo.version,
      meetsPiper15: versionInfo.meetsPiper15,
      capabilities,
    };
    this.piperProbeCache.set(execPath, { checkedAt: Date.now(), mtimeMs, value: result });
    return result;
  }

  private async detectEspeakVariant(
    execPath: string,
    forceRefresh = false
  ): Promise<{ variant: 'espeak-ng' | 'espeak' | 'unknown'; compatible: boolean; detail: string }> {
    const mtimeMs = getSafeMtimeMs(execPath);
    const cached = this.espeakProbeCache.get(execPath);
    if (!forceRefresh && cached && cached.mtimeMs === mtimeMs && Date.now() - cached.checkedAt < PROBE_CACHE_TTL_MS) {
      return cached.value;
    }
    let result: { variant: 'espeak-ng' | 'espeak' | 'unknown'; compatible: boolean; detail: string };
    try {
      const { stdout, stderr } = await this.execRunner(execPath, ['--help'], { timeoutMs: 2500 });
      result = classifyEspeakHelpOutput(`${stdout}\n${stderr}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const classified = classifyEspeakHelpOutput(msg);
      result = classified.compatible
        ? classified
        : {
            variant: 'unknown',
            compatible: false,
            detail: 'Não foi possível confirmar a compatibilidade do executável eSpeak (--help falhou).',
          };
    }
    this.espeakProbeCache.set(execPath, { checkedAt: Date.now(), mtimeMs, value: result });
    return result;
  }

  private hasAnyInstalledModelForEngine(engineId: SttEngineId | TtsEngineId, kind: 'stt' | 'tts'): boolean {
    const catalog = this.modelManager.getAssessedCatalog({ totalRamGb: 0, vramGb: 0, hasGpu: false });
    return catalog.some((m) => m.kind === kind && m.engineId === engineId && m.installed);
  }

  public async probeEngines(
    options: { chatterboxEndpoint?: string; forceRefresh?: boolean } = {}
  ): Promise<VoiceEngineProbeResult[]> {
    const force = Boolean(options.forceRefresh);
    const [whisperBin, piperBin, espeakBin] = await Promise.all([
      // Strictly exclude Python "whisper" and "faster-whisper" binaries that use incompatible CLIs.
      this.findExecutable(['whisper-cli', 'whisper-cpp'], force),
      this.findExecutable(['piper'], force),
      this.findExecutable(['espeak-ng', 'espeak'], force),
    ]);

    const whisperInfo = whisperBin
      ? await this.detectWhisperVariant(whisperBin, force)
      : {
          variant: null as WhisperVariant | null,
          compatible: false,
          detail: 'whisper-cli não detetado no PATH. Instale whisper.cpp (MIT) para STT offline ou use Web Speech.',
        };
    const whisperHasModel = this.hasAnyInstalledModelForEngine('whisper-cpp', 'stt');

    const piperInfo = piperBin
      ? await this.detectPiperVariant(piperBin, force)
      : {
          variant: null as PiperVariant | null,
          compatible: false,
          detail: 'Binário Piper não encontrado no PATH. Use Windows SAPI/Web Speech ou instale rhasspy/piper ou piper1-gpl.',
          version: null as string | null,
          meetsPiper15: null as boolean | null,
          capabilities: null as PiperCapabilities | null,
        };
    const piperHasModel = this.hasAnyInstalledModelForEngine('piper', 'tts');

    const espeakInfo = espeakBin
      ? await this.detectEspeakVariant(espeakBin, force)
      : {
          variant: 'unknown' as const,
          compatible: false,
          detail: 'eSpeak-NG não detetado no sistema.',
        };

    let chatterboxProbe: VoiceEngineProbeResult = {
      id: 'chatterbox-local',
      kind: 'tts',
      available: false,
      executableFound: false,
      executablePath: null,
      variant: 'loopback-http',
      compatible: false,
      modelInstalled: false,
      canRunInference: false,
      endpoint: null,
      mode: 'local-loopback-http',
      status: 'external_not_configured',
      detail: 'Serviço externo opcional não configurado (ex.: http://127.0.0.1:8123). Não incluído nem instalado automaticamente.',
    };

    if (options.chatterboxEndpoint && options.chatterboxEndpoint.trim()) {
      const check = validateLocalLoopbackUrl(options.chatterboxEndpoint);
      if (!check.ok) {
        chatterboxProbe = { ...chatterboxProbe, detail: check.error };
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1800);
        try {
          const resp = await this.fetchImpl(`${check.endpoint}/health`, {
            signal: controller.signal,
            redirect: 'error',
          });
          if (resp.url) {
            const urlCheck = validateLocalLoopbackUrl(resp.url);
            if (!urlCheck.ok) {
              throw new Error('redirect_outside_loopback');
            }
          }
          chatterboxProbe = {
            id: 'chatterbox-local',
            kind: 'tts',
            available: resp.ok,
            executableFound: resp.ok,
            executablePath: null,
            variant: 'loopback-http',
            compatible: resp.ok,
            modelInstalled: resp.ok,
            canRunInference: resp.ok,
            endpoint: check.endpoint,
            mode: 'local-loopback-http',
            status: resp.ok ? 'ready' : 'unavailable',
            detail: resp.ok
              ? `Servidor Chatterbox local acessível em ${check.endpoint}.`
              : `Servidor local respondeu HTTP ${resp.status}.`,
          };
        } catch {
          chatterboxProbe = {
            id: 'chatterbox-local',
            kind: 'tts',
            available: false,
            executableFound: false,
            executablePath: null,
            variant: 'loopback-http',
            compatible: false,
            modelInstalled: false,
            canRunInference: false,
            endpoint: check.endpoint,
            mode: 'local-loopback-http',
            status: 'unavailable',
            detail: `Sem resposta loopback válida de ${check.endpoint}. Inicie o serviço local ou verifique se não há redirects.`,
          };
        } finally {
          clearTimeout(timer);
        }
      }
    }

    const piperVersionNote = !piperBin || !piperInfo.compatible
      ? ''
      : piperInfo.meetsPiper15 === false
        ? ` Versão detetada (${piperInfo.version || '< 1.5'}) é incompatível com modelos que exigem Piper >= 1.5 (ex.: pt-PT Tugão).`
        : piperInfo.meetsPiper15 === null
          ? ' Versão não confirmada via --version (modelos com requisito Piper >= 1.5 exigem versão confirmada).'
          : ` Versão ${piperInfo.version ?? '>= 1.5'} confirmada.`;

    return [
      {
        id: 'whisper-cpp',
        kind: 'stt',
        available: Boolean(whisperBin && whisperInfo.compatible && whisperHasModel),
        executableFound: Boolean(whisperBin),
        executablePath: whisperBin,
        variant: whisperInfo.variant,
        compatible: whisperInfo.compatible,
        modelInstalled: whisperHasModel,
        canRunInference: Boolean(whisperBin && whisperInfo.compatible && whisperHasModel),
        mode: 'local-cli-subprocess',
        status: !whisperBin
          ? 'unavailable'
          : !whisperInfo.compatible
            ? 'incompatible'
            : !whisperHasModel
              ? 'model_missing'
              : 'ready',
        detail: whisperBin
          ? `${path.basename(whisperBin)}: ${whisperInfo.detail}${whisperHasModel ? '' : ' Falta transferir um modelo Whisper.'}`
          : whisperInfo.detail,
      },
      {
        id: 'sherpa-onnx',
        kind: 'stt',
        available: false,
        executableFound: false,
        executablePath: null,
        variant: null,
        compatible: false,
        modelInstalled: false,
        canRunInference: false,
        mode: 'local-cli-subprocess',
        status: 'planned',
        detail: 'Em preparação: adaptador CLI e modelos Sherpa-ONNX ainda não estão implementados (seleção desativada).',
      },
      {
        id: 'web-speech',
        kind: 'stt',
        available: true,
        executableFound: true,
        executablePath: null,
        variant: 'renderer-api',
        compatible: true,
        modelInstalled: true,
        canRunInference: true,
        mode: 'builtin-renderer',
        status: 'ready',
        detail: 'Disponível através da API Web Speech do browser/Electron (fallback preservado).',
      },
      {
        id: 'piper',
        kind: 'tts',
        available: Boolean(piperBin && piperInfo.compatible && piperHasModel),
        executableFound: Boolean(piperBin),
        executablePath: piperBin,
        variant: piperInfo.variant,
        version: piperInfo.version,
        meetsPiper15: piperInfo.meetsPiper15,
        capabilities: piperInfo.capabilities,
        compatible: piperInfo.compatible,
        modelInstalled: piperHasModel,
        canRunInference: Boolean(piperBin && piperInfo.compatible && piperHasModel),
        mode: 'local-cli-subprocess',
        status: !piperBin
          ? 'unavailable'
          : !piperInfo.compatible
            ? 'incompatible'
            : !piperHasModel
              ? 'model_missing'
              : 'ready',
        detail: piperBin
          ? `${path.basename(piperBin)}: ${piperInfo.detail}${piperVersionNote}${piperHasModel ? '' : ' Falta transferir uma voz Piper.'}`
          : piperInfo.detail,
      },
      chatterboxProbe,
      {
        id: 'espeak',
        kind: 'tts',
        available: Boolean(espeakBin && espeakInfo.compatible),
        executableFound: Boolean(espeakBin),
        executablePath: espeakBin,
        variant: espeakBin ? (espeakInfo.variant !== 'unknown' ? espeakInfo.variant : path.basename(espeakBin)) : null,
        compatible: espeakInfo.compatible,
        modelInstalled: Boolean(espeakBin && espeakInfo.compatible),
        canRunInference: Boolean(espeakBin && espeakInfo.compatible),
        mode: 'local-cli-subprocess',
        status: !espeakBin ? 'unavailable' : espeakInfo.compatible ? 'ready' : 'incompatible',
        detail: espeakBin
          ? `${path.basename(espeakBin)}: ${espeakInfo.detail}`
          : 'eSpeak-NG não detetado no sistema.',
      },
      {
        id: 'web-speech',
        kind: 'tts',
        available: true,
        executableFound: true,
        executablePath: null,
        variant: this.platform === 'win32' ? 'windows-sapi' : 'renderer-api',
        compatible: true,
        modelInstalled: true,
        canRunInference: true,
        mode: 'builtin-renderer',
        status: 'ready',
        detail:
          this.platform === 'win32'
            ? 'Windows SAPI / vozes nativas do sistema disponíveis sem transferências.'
            : 'Vozes nativas do browser/sistema disponíveis sem transferências.',
      },
    ];
  }

  public getEngineCatalog() {
    return VOICE_ENGINE_CATALOG;
  }

  public getPiperRecommendedDefaults(modelId = 'piper-pt-pt-tugao-medium'): {
    rate: number;
    ttsVolume: number;
    noiseScale: number;
    noiseWidth: number;
    sentenceSilence: number;
    sampleRate: number | null;
    voiceCode: string | null;
    fromModelConfig: boolean;
  } {
    const resolved = this.modelManager.resolveInstalledModel(modelId);
    const cfg = readPiperModelInferenceDefaults(resolved.installed ? resolved.primaryFile : null);
    return {
      rate: PIPER_TUGAO_RECOMMENDED_PARAMS.rate,
      ttsVolume: PIPER_TUGAO_RECOMMENDED_PARAMS.ttsVolume,
      noiseScale: cfg.noiseScale,
      noiseWidth: cfg.noiseWidth,
      sentenceSilence: PIPER_TUGAO_RECOMMENDED_PARAMS.sentenceSilence,
      sampleRate: cfg.sampleRate,
      voiceCode: cfg.voiceCode,
      fromModelConfig: cfg.fromJson,
    };
  }

  public cancelStt(requestId?: string): number {
    if (requestId) {
      const ctrl = this.activeSttControllers.get(requestId);
      if (!ctrl) return 0;
      ctrl.abort('cancelled');
      this.activeSttControllers.delete(requestId);
      return 1;
    }
    const count = this.activeSttControllers.size;
    for (const [id, ctrl] of this.activeSttControllers.entries()) {
      ctrl.abort('cancelled');
      this.activeSttControllers.delete(id);
    }
    return count;
  }

  public cancelTts(requestId?: string): number {
    if (requestId) {
      const ctrl = this.activeTtsControllers.get(requestId);
      if (!ctrl) return 0;
      ctrl.abort('cancelled');
      this.activeTtsControllers.delete(requestId);
      return 1;
    }
    const count = this.activeTtsControllers.size;
    for (const [id, ctrl] of this.activeTtsControllers.entries()) {
      ctrl.abort('cancelled');
      this.activeTtsControllers.delete(id);
    }
    return count;
  }

  private trackInFlight<T>(promise: Promise<T>): Promise<T> {
    this.inFlightOperations.add(promise);
    promise.finally(() => {
      this.inFlightOperations.delete(promise);
    });
    return promise;
  }

  public async transcribeAudio(req: SttTranscribeRequest): Promise<SttTranscribeResult> {
    return this.trackInFlight(this.runTranscribeAudio(req));
  }

  private async runTranscribeAudio(req: SttTranscribeRequest): Promise<SttTranscribeResult> {
    const startedAt = Date.now();
    const rawId = req.requestId || `stt-${crypto.randomUUID().slice(0, 8)}`;
    const idCheck = validateVoiceRequestId(rawId);
    if (!idCheck.ok) {
      return {
        ok: false,
        requestId: 'invalid',
        text: '',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: 0,
        errorCode: 'invalid_request_id',
        error: idCheck.error,
      };
    }
    const requestId = idCheck.requestId;

    if (req.engineId === 'sherpa-onnx') {
      return {
        ok: false,
        requestId,
        text: '',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: 'engine_not_implemented',
        error: 'Sherpa-ONNX ainda não está disponível (sem adaptador CLI nem modelos compatíveis). Selecione Whisper.cpp ou Web Speech.',
        fallbackSuggested: 'web-speech',
      };
    }

    if (req.engineId === 'web-speech') {
      return {
        ok: false,
        requestId,
        text: '',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: 'renderer_only_engine',
        error: 'O motor Web Speech corre diretamente na interface do browser/Electron.',
        fallbackSuggested: 'web-speech',
      };
    }

    // Strict WAV PCM 16 kHz mono 16-bit LE contract check BEFORE invoking whisper-cli
    const wavCheck = validateWhisperWavBuffer(req.audioBuffer);
    if (!wavCheck.ok) {
      return {
        ok: false,
        requestId,
        text: '',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: wavCheck.errorCode,
        error: wavCheck.error,
      };
    }

    const modelCompat = validateVoiceModelForEngine(req.modelId, req.engineId, 'stt');
    if (!modelCompat.ok) {
      return {
        ok: false,
        requestId,
        text: '',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: 'incompatible_model',
        error: modelCompat.error,
      };
    }

    const whisperBin = await this.findExecutable(['whisper-cli', 'whisper-cpp']);
    if (!whisperBin) {
      return {
        ok: false,
        requestId,
        text: '',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: 'missing_binary',
        error: 'Executável whisper-cli não encontrado no sistema. Instale whisper.cpp (MIT) ou utilize o fallback Web Speech.',
        fallbackSuggested: 'web-speech',
      };
    }

    const whisperProbe = await this.detectWhisperVariant(whisperBin);
    if (!whisperProbe.compatible) {
      return {
        ok: false,
        requestId,
        text: '',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: 'incompatible_binary',
        error: whisperProbe.detail,
        fallbackSuggested: 'web-speech',
      };
    }

    const modelState = this.modelManager.resolveInstalledModel(req.modelId);
    if (!modelState.installed || !modelState.primaryFile) {
      return {
        ok: false,
        requestId,
        text: '',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: 'missing_model',
        error: `O modelo STT "${req.modelId}" ainda não está instalado. Transfira-o no Gestor de Modelos de Voz.`,
        fallbackSuggested: 'web-speech',
      };
    }

    // Abort any prior active controller reusing the same requestId
    const prevCtrl = this.activeSttControllers.get(requestId);
    if (prevCtrl) prevCtrl.abort('superseded');

    const controller = new AbortController();
    this.activeSttControllers.set(requestId, controller);
    let removeExternalAbort: (() => void) | null = null;
    if (req.signal) {
      const onExtAbort = () => controller.abort('cancelled');
      if (req.signal.aborted) controller.abort('cancelled');
      else {
        req.signal.addEventListener('abort', onExtAbort, { once: true });
        removeExternalAbort = () => req.signal?.removeEventListener('abort', onExtAbort);
      }
    }

    const uniqueSuffix = crypto.randomUUID().slice(0, 8);
    const tempAudioPath = path.join(this.tempDir, `${requestId}-${uniqueSuffix}.wav`);
    const outPrefix = path.join(this.tempDir, `${requestId}-${uniqueSuffix}-out`);
    const releaseModel = this.modelManager.acquireModelUse(req.modelId);

    try {
      fs.writeFileSync(tempAudioPath, req.audioBuffer);

      const langArg = mapWhisperLang(req.language, req.languageMode);
      const args: string[] = [
        '-m',
        modelState.primaryFile,
        '-f',
        tempAudioPath,
        '-l',
        langArg,
        '-nt',
        '-np',
        '-otxt',
        '-of',
        outPrefix,
      ];
      if (req.quality === 'fast') args.push('-bs', '1');
      if (req.quality === 'accurate') args.push('-bs', '5');
      if (req.useCpuFallback) args.push('-ng');

      const { stdout } = await this.execRunner(whisperBin, args, {
        timeoutMs: 90_000,
        signal: controller.signal,
      });

      const txtFile = `${outPrefix}.txt`;
      const transcript = fs.existsSync(txtFile) ? fs.readFileSync(txtFile, 'utf8').trim() : stdout.trim();

      return {
        ok: true,
        requestId,
        text: transcript,
        detectedLanguage: req.languageMode === 'auto' ? null : req.language,
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const classified = classifyVoiceRuntimeError(controller.signal.aborted ? 'cancelled' : msg);
      return {
        ok: false,
        requestId,
        text: '',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: classified.code,
        error: classified.message,
        fallbackSuggested: classified.code === 'oom' || classified.code === 'missing_binary' ? 'web-speech' : null,
      };
    } finally {
      releaseModel();
      removeExternalAbort?.();
      if (this.activeSttControllers.get(requestId) === controller) {
        this.activeSttControllers.delete(requestId);
      }
      for (const p of [tempAudioPath, `${outPrefix}.txt`]) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    }
  }

  public async synthesizeSpeech(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    return this.trackInFlight(this.runSynthesizeSpeech(req));
  }

  private async runSynthesizeSpeech(req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    const startedAt = Date.now();
    const rawId = req.requestId || `tts-${crypto.randomUUID().slice(0, 8)}`;
    const idCheck = validateVoiceRequestId(rawId);
    if (!idCheck.ok) {
      return {
        ok: false,
        requestId: 'invalid',
        mode: 'renderer',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: 0,
        errorCode: 'invalid_request_id',
        error: idCheck.error,
      };
    }
    const requestId = idCheck.requestId;
    const text = typeof req.text === 'string' ? req.text.trim() : '';

    if (!text) {
      return {
        ok: false,
        requestId,
        mode: 'renderer',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: 0,
        errorCode: 'empty_text',
        error: 'Texto vazio para síntese de voz.',
      };
    }
    if (text.length > MAX_TTS_TEXT_CHARS) {
      return {
        ok: false,
        requestId,
        mode: 'renderer',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: 0,
        errorCode: 'text_too_long',
        error: `Texto demasiado longo para síntese direta (máximo ${MAX_TTS_TEXT_CHARS} caracteres).`,
      };
    }

    if (!isVoiceCloningAllowed({ voiceCloningConsent: req.voiceCloningConsent, useReferenceAudio: req.useReferenceAudio })) {
      return {
        ok: false,
        requestId,
        mode: 'audio',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: 'consent_required',
        error: 'Clonagem de voz requer consentimento explícito ativo nas definições de voz.',
      };
    }

    if (req.engineId === 'web-speech') {
      return {
        ok: true,
        requestId,
        mode: 'renderer',
        engineId: 'web-speech',
        modelId: 'default',
        durationMs: Date.now() - startedAt,
      };
    }

    let restrictedNotice: string | undefined;
    if (req.engineId === 'piper' || req.engineId === 'chatterbox-local') {
      const modelCompat = validateVoiceModelForEngine(req.modelId, req.engineId, 'tts');
      if (!modelCompat.ok) {
        return {
          ok: false,
          requestId,
          mode: 'audio',
          engineId: req.engineId,
          modelId: req.modelId,
          durationMs: Date.now() - startedAt,
          errorCode: 'incompatible_model',
          error: modelCompat.error,
        };
      }
      const entry = getCuratedVoiceModel(req.modelId);
      if (entry?.deprecatedOrRestricted) {
        restrictedNotice =
          entry.downloadDisabledReason ||
          'Aviso: este modelo tem restrições de licença (uso não comercial). Utilize uma alternativa recomendada como Piper · Alba.';
      }
    }

    const prevCtrl = this.activeTtsControllers.get(requestId);
    if (prevCtrl) prevCtrl.abort('superseded');

    const controller = new AbortController();
    this.activeTtsControllers.set(requestId, controller);
    let removeExternalAbort: (() => void) | null = null;
    if (req.signal) {
      const onExtAbort = () => controller.abort('cancelled');
      if (req.signal.aborted) controller.abort('cancelled');
      else {
        req.signal.addEventListener('abort', onExtAbort, { once: true });
        removeExternalAbort = () => req.signal?.removeEventListener('abort', onExtAbort);
      }
    }

    const uniqueSuffix = crypto.randomUUID().slice(0, 8);
    const tempTextPath = path.join(this.tempDir, `${requestId}-${uniqueSuffix}.txt`);
    const tempWavPath = path.join(this.tempDir, `${requestId}-${uniqueSuffix}.wav`);
    let releaseModel: (() => void) | null = null;
    let synthTimeout: NodeJS.Timeout | null = null;

    const spokenText =
      req.language.toLowerCase().startsWith('pt') && !req.disableTextNormalization
        ? normalizePtPtForSpeech(text)
        : text;

    try {
      if (req.engineId === 'chatterbox-local') {
        const check = validateLocalLoopbackUrl(req.chatterboxEndpoint);
        if (!check.ok) {
          return {
            ok: false,
            requestId,
            mode: 'audio',
            engineId: 'chatterbox-local',
            modelId: req.modelId,
            durationMs: Date.now() - startedAt,
            errorCode: 'missing_endpoint',
            error: check.error,
          };
        }
        synthTimeout = setTimeout(() => controller.abort('timeout'), CHATTERBOX_SYNTH_TIMEOUT_MS);
        const resp = await this.fetchImpl(`${check.endpoint}/synthesize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          redirect: 'error',
          body: JSON.stringify({
            text: spokenText,
            language: req.language,
            speed: Math.min(2.0, Math.max(0.5, req.rate || 1.0)),
            exaggeration: Math.min(1.0, Math.max(0.0, req.expressiveness ?? 0.5)),
            device: req.useCpuFallback ? 'cpu' : 'auto',
          }),
          signal: controller.signal,
        });
        if (resp.url) {
          const finalCheck = validateLocalLoopbackUrl(resp.url);
          if (!finalCheck.ok) {
            return {
              ok: false,
              requestId,
              mode: 'audio',
              engineId: 'chatterbox-local',
              modelId: req.modelId,
              durationMs: Date.now() - startedAt,
              errorCode: 'invalid_endpoint',
              error: 'Redirecionamento fora de loopback bloqueado por segurança.',
            };
          }
        }
        if (!resp.ok) {
          const bodyErr = await resp.text().catch(() => '');
          const classified = classifyVoiceRuntimeError(bodyErr || `HTTP ${resp.status}`);
          return {
            ok: false,
            requestId,
            mode: 'audio',
            engineId: 'chatterbox-local',
            modelId: req.modelId,
            durationMs: Date.now() - startedAt,
            errorCode: classified.code,
            error: classified.message,
          };
        }
        const rawContentType = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!rawContentType.startsWith('audio/')) {
          return {
            ok: false,
            requestId,
            mode: 'audio',
            engineId: 'chatterbox-local',
            modelId: req.modelId,
            durationMs: Date.now() - startedAt,
            errorCode: 'unsupported_format',
            error: `Servidor Chatterbox devolveu Content-Type inválido (${rawContentType || 'desconhecido'}). Esperado audio/*.`,
          };
        }
        const readRes = await readResponseWithByteLimit(resp, MAX_VOICE_TTS_AUDIO_BYTES, controller.signal);
        if (!readRes.ok) {
          return {
            ok: false,
            requestId,
            mode: 'audio',
            engineId: 'chatterbox-local',
            modelId: req.modelId,
            durationMs: Date.now() - startedAt,
            errorCode: 'invalid_audio',
            error: readRes.error,
          };
        }
        if (rawContentType === 'audio/wav' || rawContentType === 'audio/x-wav' || rawContentType === 'audio/wave') {
          const wavCheck = parsePcmWavHeader(readRes.buffer);
          if (!wavCheck.ok) {
            return {
              ok: false,
              requestId,
              mode: 'audio',
              engineId: 'chatterbox-local',
              modelId: req.modelId,
              durationMs: Date.now() - startedAt,
              errorCode: wavCheck.errorCode,
              error: `Chatterbox devolveu WAV inválido: ${wavCheck.error}`,
            };
          }
        }
        return {
          ok: true,
          requestId,
          mode: 'audio',
          engineId: 'chatterbox-local',
          modelId: req.modelId,
          mimeType: rawContentType,
          audioBuffer: readRes.buffer,
          durationMs: Date.now() - startedAt,
        };
      }

      if (req.engineId === 'espeak') {
        const espeakBin = await this.findExecutable(['espeak-ng', 'espeak']);
        if (!espeakBin) {
          return {
            ok: false,
            requestId,
            mode: 'audio',
            engineId: 'espeak',
            modelId: 'default',
            durationMs: Date.now() - startedAt,
            errorCode: 'missing_binary',
            error: 'eSpeak-NG não encontrado no PATH.',
          };
        }
        const espeakProbe = await this.detectEspeakVariant(espeakBin);
        if (!espeakProbe.compatible) {
          return {
            ok: false,
            requestId,
            mode: 'audio',
            engineId: 'espeak',
            modelId: 'default',
            durationMs: Date.now() - startedAt,
            errorCode: 'incompatible_binary',
            error: espeakProbe.detail,
          };
        }
        fs.writeFileSync(tempTextPath, spokenText, 'utf8');
        const voiceCode = req.language.toLowerCase().startsWith('pt') ? 'pt-pt' : 'en-gb';
        const speedWpm = Math.round(160 * Math.min(2.0, Math.max(0.5, req.rate || 1.0)));
        const pitchVal = Math.round(50 * Math.min(2.0, Math.max(0.5, req.pitch || 1.0)));
        await this.execRunner(
          espeakBin,
          ['-v', voiceCode, '-s', String(speedWpm), '-p', String(pitchVal), '-f', tempTextPath, '-w', tempWavPath],
          { timeoutMs: 25_000, signal: controller.signal }
        );
        if (!fs.existsSync(tempWavPath)) {
          return {
            ok: false,
            requestId,
            mode: 'audio',
            engineId: 'espeak',
            modelId: 'default',
            durationMs: Date.now() - startedAt,
            errorCode: 'invalid_audio',
            error: 'eSpeak-NG terminou sem gerar ficheiro WAV.',
          };
        }
        const wav = fs.readFileSync(tempWavPath);
        const wavCheck = parsePcmWavHeader(wav);
        if (!wavCheck.ok) {
          return {
            ok: false,
            requestId,
            mode: 'audio',
            engineId: 'espeak',
            modelId: 'default',
            durationMs: Date.now() - startedAt,
            errorCode: wavCheck.errorCode,
            error: wavCheck.error,
          };
        }
        return {
          ok: true,
          requestId,
          mode: 'audio',
          engineId: 'espeak',
          modelId: 'default',
          mimeType: 'audio/wav',
          audioBuffer: wav,
          durationMs: Date.now() - startedAt,
        };
      }

      // Piper local neural TTS (separate external process, UTF-8 text via stdin + EOF)
      const piperBin = await this.findExecutable(['piper']);
      if (!piperBin) {
        return {
          ok: false,
          requestId,
          mode: 'audio',
          engineId: 'piper',
          modelId: req.modelId,
          durationMs: Date.now() - startedAt,
          errorCode: 'missing_binary',
          error: 'Binário Piper não encontrado no PATH. Instale rhasspy/piper ou piper1-gpl ou selecione Windows SAPI / Web Speech.',
        };
      }

      const piperProbe = await this.detectPiperVariant(piperBin);
      if (!piperProbe.compatible || piperProbe.variant === 'unknown') {
        return {
          ok: false,
          requestId,
          mode: 'audio',
          engineId: 'piper',
          modelId: req.modelId,
          durationMs: Date.now() - startedAt,
          errorCode: 'incompatible_binary',
          error: piperProbe.detail,
        };
      }

      const piperEntry = getCuratedVoiceModel(req.modelId);
      if (piperEntry?.minPiperVersion && piperProbe.meetsPiper15 !== true) {
        return {
          ok: false,
          requestId,
          mode: 'audio',
          engineId: 'piper',
          modelId: req.modelId,
          durationMs: Date.now() - startedAt,
          errorCode: 'incompatible_binary',
          error:
            piperProbe.meetsPiper15 === false
              ? `O modelo "${piperEntry.name}" requer Piper >= ${piperEntry.minPiperVersion} (versão instalada: ${piperProbe.version || '< 1.5'}). Atualize o executável Piper (ex.: OHF-Voice/piper1-gpl).`
              : `O modelo "${piperEntry.name}" requer Piper >= ${piperEntry.minPiperVersion}, mas não foi possível confirmar a versão do executável Piper via --version.`,
        };
      }

      const modelState = this.modelManager.resolveInstalledModel(req.modelId);
      if (!modelState.installed || !modelState.primaryFile) {
        return {
          ok: false,
          requestId,
          mode: 'audio',
          engineId: 'piper',
          modelId: req.modelId,
          durationMs: Date.now() - startedAt,
          errorCode: 'missing_model',
          error: `Modelo Piper "${req.modelId}" não está instalado. Transfira-o no Gestor de Modelos de Voz.`,
        };
      }

      releaseModel = this.modelManager.acquireModelUse(req.modelId);
      const modelDefaults = readPiperModelInferenceDefaults(modelState.primaryFile);
      const lengthScale = 1 / Math.min(2.0, Math.max(0.5, req.rate || PIPER_TUGAO_RECOMMENDED_PARAMS.rate));
      const noiseScale = Math.min(
        1.2,
        Math.max(0.1, typeof req.noiseScale === 'number' && Number.isFinite(req.noiseScale) ? req.noiseScale : modelDefaults.noiseScale)
      );
      const noiseWidth = Math.min(
        1.5,
        Math.max(0.1, typeof req.noiseWidth === 'number' && Number.isFinite(req.noiseWidth) ? req.noiseWidth : modelDefaults.noiseWidth)
      );
      const sentenceSilence = Math.min(
        1.5,
        Math.max(
          0.0,
          typeof req.sentenceSilence === 'number' && Number.isFinite(req.sentenceSilence)
            ? req.sentenceSilence
            : PIPER_TUGAO_RECOMMENDED_PARAMS.sentenceSilence
        )
      );
      const piperArgs = buildPiperArgs(piperProbe.variant, modelState.primaryFile, tempWavPath, lengthScale, {
        capabilities: piperProbe.capabilities,
        noiseScale,
        noiseWidth,
        sentenceSilence,
        volume: req.volume,
        applyVolumeFlag: req.applyPiperVolume,
      });

      // Pass normalized UTF-8 text over stdin (closed with EOF by runner) for compatibility with both rhasspy/piper & piper1-gpl.
      await this.execRunner(piperBin, piperArgs, {
        timeoutMs: 45_000,
        signal: controller.signal,
        stdin: `${spokenText}\n`,
      });

      if (!fs.existsSync(tempWavPath)) {
        return {
          ok: false,
          requestId,
          mode: 'audio',
          engineId: 'piper',
          modelId: req.modelId,
          durationMs: Date.now() - startedAt,
          errorCode: 'invalid_audio',
          error: 'O executável Piper terminou sem gerar o ficheiro WAV de saída.',
        };
      }
      const wav = fs.readFileSync(tempWavPath);
      if (wav.byteLength > MAX_VOICE_TTS_AUDIO_BYTES) {
        return {
          ok: false,
          requestId,
          mode: 'audio',
          engineId: 'piper',
          modelId: req.modelId,
          durationMs: Date.now() - startedAt,
          errorCode: 'audio_too_large',
          error: 'O áudio WAV gerado pelo Piper excede o limite de segurança.',
        };
      }
      const wavCheck = parsePcmWavHeader(wav);
      if (!wavCheck.ok) {
        return {
          ok: false,
          requestId,
          mode: 'audio',
          engineId: 'piper',
          modelId: req.modelId,
          durationMs: Date.now() - startedAt,
          errorCode: wavCheck.errorCode,
          error: `Piper gerou um ficheiro WAV inválido: ${wavCheck.error}`,
        };
      }

      return {
        ok: true,
        requestId,
        mode: 'audio',
        engineId: 'piper',
        modelId: req.modelId,
        mimeType: 'audio/wav',
        audioBuffer: wav,
        durationMs: Date.now() - startedAt,
        ...(restrictedNotice ? { notice: restrictedNotice } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = controller.signal.aborted && controller.signal.reason === 'timeout';
      const classified = classifyVoiceRuntimeError(
        isTimeout ? 'timeout' : controller.signal.aborted ? 'cancelled' : msg
      );
      return {
        ok: false,
        requestId,
        mode: 'audio',
        engineId: req.engineId,
        modelId: req.modelId,
        durationMs: Date.now() - startedAt,
        errorCode: classified.code,
        error: classified.message,
      };
    } finally {
      if (synthTimeout) clearTimeout(synthTimeout);
      releaseModel?.();
      removeExternalAbort?.();
      if (this.activeTtsControllers.get(requestId) === controller) {
        this.activeTtsControllers.delete(requestId);
      }
      for (const p of [tempTextPath, tempWavPath]) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    }
  }

  public async shutdown(): Promise<void> {
    this.cancelStt();
    this.cancelTts();
    // Wait for aborted child processes/fetches to exit before sweeping temp files
    if (this.inFlightOperations.size > 0) {
      await Promise.race([
        Promise.allSettled([...this.inFlightOperations]),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    }
    try {
      if (fs.existsSync(this.tempDir)) {
        for (const f of fs.readdirSync(this.tempDir)) {
          try {
            fs.unlinkSync(path.join(this.tempDir, f));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }
}

export type { SttEngineId, TtsEngineId };
