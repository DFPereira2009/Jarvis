import { execFile, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PIPER_EXECUTABLE_NAMES,
  PIPER_TUGAO_RECOMMENDED_PARAMS,
  VOICE_ENGINE_CATALOG,
  assessPiperModelCompatibility,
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
  type PiperArchitecture,
  type PiperCapabilities,
  type PiperModelCompatibilityReport,
  type PiperRuntimeDependencies,
  type PiperVariant,
  type SttEngineId,
  type TtsEngineId,
  type WhisperVariant,
} from '../../src/shared/voiceCatalog';
import {
  hasActiveAudioProcessing,
  processWavAudioBuffer,
  sanitizeAudioProcessingConfig,
} from '../../src/shared/voiceAudioDsp';
import { normalizePtPtForSpeech } from '../../src/shared/ptPtVoiceNormalizer';
import {
  MAX_VOICE_TTS_AUDIO_BYTES,
  normalizeWavToPcm16,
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
  targetArch?: string;
  piperSearchDirs?: string[];
  env?: NodeJS.ProcessEnv;
  execRunner?: ExecFileRunner;
  fetchImpl?: typeof fetch;
}

/**
 * Returns predictable, non-recursive external Piper installation directories
 * for the given platform and environment without scanning the entire disk.
 */
export function getKnownPiperInstallDirs(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  if (platform !== 'win32') return [];
  const dirs: string[] = [];
  const seen = new Set<string>();
  const addDir = (candidate: string, isWinStyle: boolean) => {
    const trimmed = candidate.trim();
    if (!trimmed) return;
    const normalized = isWinStyle ? path.win32.normalize(trimmed) : path.normalize(trimmed);
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(normalized);
  };

  const userProfile = (env.USERPROFILE ?? '').trim();
  const userIsWinStyle = /^[a-zA-Z]:/.test(userProfile) || userProfile.includes('\\');
  const userPath = userIsWinStyle ? path.win32 : path;
  if (userProfile && (path.isAbsolute(userProfile) || path.win32.isAbsolute(userProfile))) {
    addDir(userPath.join(userProfile, 'piper-1.9.3-install', 'bin'), userIsWinStyle);
    addDir(userPath.join(userProfile, 'piper-1.9.3-install'), userIsWinStyle);
    addDir(userPath.join(userProfile, 'piper', 'bin'), userIsWinStyle);
    addDir(userPath.join(userProfile, 'piper'), userIsWinStyle);
    addDir(userPath.join(userProfile, 'piper1-gpl', 'bin'), userIsWinStyle);
    addDir(userPath.join(userProfile, 'piper1-gpl'), userIsWinStyle);
    addDir(userPath.join(userProfile, 'libpiper', 'bin'), userIsWinStyle);
    addDir(userPath.join(userProfile, 'libpiper'), userIsWinStyle);
  }

  const localAppData = (env.LOCALAPPDATA ?? '').trim();
  const localIsWinStyle = /^[a-zA-Z]:/.test(localAppData) || localAppData.includes('\\');
  const localPath = localIsWinStyle ? path.win32 : path;
  if (localAppData && (path.isAbsolute(localAppData) || path.win32.isAbsolute(localAppData))) {
    addDir(localPath.join(localAppData, 'Programs', 'piper-1.9.3-install', 'bin'), localIsWinStyle);
    addDir(localPath.join(localAppData, 'Programs', 'piper-1.9.3-install'), localIsWinStyle);
    addDir(localPath.join(localAppData, 'Programs', 'piper'), localIsWinStyle);
    addDir(localPath.join(localAppData, 'Programs', 'piper', 'bin'), localIsWinStyle);
    addDir(localPath.join(localAppData, 'Programs', 'piper1-gpl'), localIsWinStyle);
    addDir(localPath.join(localAppData, 'Programs', 'piper1-gpl', 'bin'), localIsWinStyle);
    addDir(localPath.join(localAppData, 'Programs', 'libpiper'), localIsWinStyle);
    addDir(localPath.join(localAppData, 'Programs', 'libpiper', 'bin'), localIsWinStyle);
    addDir(localPath.join(localAppData, 'Jarvis', 'bin'), localIsWinStyle);
  }

  return dirs;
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
          ...(options.cwd ? { cwd: options.cwd } : {}),
          ...(options.env ? { env: options.env } : {}),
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
  numSpeakers: number;
  speakerIdMap: Record<string, number>;
  fromJson: boolean;
}

export function readPiperModelInferenceDefaults(onnxPath: string | null): PiperModelInferenceDefaults {
  const fallback: PiperModelInferenceDefaults = {
    noiseScale: PIPER_TUGAO_RECOMMENDED_PARAMS.noiseScale,
    noiseWidth: PIPER_TUGAO_RECOMMENDED_PARAMS.noiseWidth,
    lengthScale: 1.0,
    sampleRate: null,
    voiceCode: null,
    numSpeakers: 1,
    speakerIdMap: {},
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
      num_speakers?: unknown;
      speaker_id_map?: Record<string, unknown>;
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
    const numSpeakers =
      typeof parsed.num_speakers === 'number' && Number.isInteger(parsed.num_speakers) && parsed.num_speakers >= 1
        ? parsed.num_speakers
        : 1;
    const speakerIdMap: Record<string, number> = {};
    if (parsed.speaker_id_map && typeof parsed.speaker_id_map === 'object' && !Array.isArray(parsed.speaker_id_map)) {
      for (const [k, v] of Object.entries(parsed.speaker_id_map)) {
        if (typeof v === 'number' && Number.isInteger(v) && v >= 0) {
          speakerIdMap[k] = v;
        }
      }
    }
    const fromJson =
      typeof inf.noise_scale === 'number' || typeof inf.noise_w === 'number' || typeof inf.length_scale === 'number';
    return {
      noiseScale: Number(noiseScale.toFixed(3)),
      noiseWidth: Number(noiseWidth.toFixed(3)),
      lengthScale: Number(lengthScale.toFixed(3)),
      sampleRate,
      voiceCode,
      numSpeakers,
      speakerIdMap,
      fromJson,
    };
  } catch {
    return fallback;
  }
}

export function inspectPeArchitecture(filePath: string): PiperArchitecture {
  let fd: number | null = null;
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 64) {
      return 'unknown';
    }
    fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(4096);
    const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
    if (bytesRead < 64 || header.readUInt16LE(0) !== 0x5a4d) {
      return 'unknown';
    }
    const peOffset = header.readUInt32LE(0x3c);
    if (peOffset < 0x40 || peOffset + 6 > stat.size) {
      return 'unknown';
    }
    let sig: number;
    let machine: number;
    if (peOffset + 6 <= bytesRead) {
      sig = header.readUInt32LE(peOffset);
      machine = header.readUInt16LE(peOffset + 4);
    } else {
      const peBuf = Buffer.alloc(6);
      const peRead = fs.readSync(fd, peBuf, 0, 6, peOffset);
      if (peRead < 6) return 'unknown';
      sig = peBuf.readUInt32LE(0);
      machine = peBuf.readUInt16LE(4);
    }
    if (sig !== 0x00004550) return 'unknown';
    if (machine === 0x8664) return 'x64';
    if (machine === 0x014c) return 'x86';
    if (machine === 0xaa64) return 'arm64';
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

interface DllInspectionResult {
  foundPath: string | null;
  architecture: PiperArchitecture | null;
  error: string | null;
}

function inspectSafePeDll(candidates: string[], dllName: string, expectedArch: PiperArchitecture): DllInspectionResult {
  let firstError: string | null = null;
  for (const candidate of candidates) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(candidate);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      firstError = firstError ?? `${dllName} (symlink rejeitado)`;
      continue;
    }
    if (!stat.isFile() || stat.size <= 0) {
      firstError = firstError ?? `${dllName} (ficheiro inválido ou vazio)`;
      continue;
    }
    const dllArch = inspectPeArchitecture(candidate);
    if (dllArch === 'unknown') {
      firstError = firstError ?? `${dllName} (PE inválido ou arquitetura não reconhecida)`;
      continue;
    }
    if (dllArch !== expectedArch) {
      firstError = firstError ?? `${dllName} (arquitetura ${dllArch} incompatível, esperado ${expectedArch})`;
      continue;
    }
    return { foundPath: candidate, architecture: dllArch, error: null };
  }
  return { foundPath: null, architecture: null, error: firstError };
}

function findSafeNonEmptyDirectory(candidates: string[]): string | null {
  for (const candidate of candidates) {
    try {
      const stat = fs.lstatSync(candidate);
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        if (fs.readdirSync(candidate).length > 0) {
          return candidate;
        }
      }
    } catch {
      // not found
    }
  }
  return null;
}

export function inspectPiperRuntimeDependencies(
  execPath: string,
  options: { platform?: NodeJS.Platform; targetArch?: string; variant?: PiperVariant } = {}
): PiperRuntimeDependencies {
  const platform = options.platform ?? process.platform;
  const targetArch = options.targetArch ?? process.arch;
  const isWindowsBinary = platform === 'win32' || /\.exe$/i.test(execPath);

  const makeUnchecked = (detail: string): PiperRuntimeDependencies => ({
    checked: false,
    ok: true,
    layout: 'unknown',
    architecture: null,
    architectureCompatible: true,
    onnxRuntimeDll: null,
    onnxRuntimeProvidersSharedDll: null,
    espeakNgDll: null,
    espeakNgDataDir: null,
    piperDll: null,
    piperPhonemizeDll: null,
    missing: [],
    detail,
  });

  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(execPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' && !isWindowsBinary) {
      return makeUnchecked('Verificação de dependências Windows não aplicável neste binário.');
    }
    if (code === 'ENOENT' && platform !== 'win32') {
      // Mocked non-existent Windows path in non-Windows unit test harnesses
      return makeUnchecked('Executável Windows não acessível localmente para inspeção de ficheiros.');
    }
    return {
      checked: true,
      ok: false,
      layout: 'unknown',
      architecture: 'unknown',
      architectureCompatible: false,
      onnxRuntimeDll: null,
      onnxRuntimeProvidersSharedDll: null,
      espeakNgDll: null,
      espeakNgDataDir: null,
      piperDll: null,
      piperPhonemizeDll: null,
      missing: ['executável inacessível'],
      detail: `Não foi possível aceder ao executável Piper: ${execPath}.`,
    };
  }

  if (stat.isSymbolicLink()) {
    return {
      checked: true,
      ok: false,
      layout: 'unknown',
      architecture: 'unknown',
      architectureCompatible: false,
      onnxRuntimeDll: null,
      onnxRuntimeProvidersSharedDll: null,
      espeakNgDll: null,
      espeakNgDataDir: null,
      piperDll: null,
      piperPhonemizeDll: null,
      missing: ['symlink rejeitado'],
      detail: 'Executável Piper rejeitado por segurança (ligação simbólica / symlink).',
    };
  }

  if (!stat.isFile()) {
    return {
      checked: true,
      ok: false,
      layout: 'unknown',
      architecture: 'unknown',
      architectureCompatible: false,
      onnxRuntimeDll: null,
      onnxRuntimeProvidersSharedDll: null,
      espeakNgDll: null,
      espeakNgDataDir: null,
      piperDll: null,
      piperPhonemizeDll: null,
      missing: ['ficheiro inválido'],
      detail: 'O caminho indicado para o Piper não é um ficheiro executável válido.',
    };
  }

  if (!isWindowsBinary) {
    return makeUnchecked('Verificação de DLLs Windows não aplicável neste binário.');
  }

  const execDir = path.dirname(execPath);
  const execBase = path.basename(execPath).toLowerCase();
  const dllDirs = [
    execDir,
    path.join(execDir, 'lib'),
    path.resolve(execDir, '..', 'lib'),
  ];
  const dataDirs = [
    path.join(execDir, 'espeak-ng-data'),
    path.resolve(execDir, '..', 'share', 'espeak-ng-data'),
    path.resolve(execDir, '..', 'espeak-ng-data'),
  ];

  const arch = inspectPeArchitecture(execPath);
  const expectedArch: PiperArchitecture =
    targetArch === 'arm64' ? 'arm64' : targetArch === 'ia32' || targetArch === 'x86' ? 'x86' : 'x64';
  const architectureCompatible = arch === expectedArch;

  const onnxRuntimeCheck = inspectSafePeDll(dllDirs.map((d) => path.join(d, 'onnxruntime.dll')), 'onnxruntime.dll', expectedArch);
  const providersCheck = inspectSafePeDll(
    dllDirs.map((d) => path.join(d, 'onnxruntime_providers_shared.dll')),
    'onnxruntime_providers_shared.dll',
    expectedArch
  );
  const piperDllCheck = inspectSafePeDll(dllDirs.map((d) => path.join(d, 'piper.dll')), 'piper.dll', expectedArch);
  const espeakNgDllCheck = inspectSafePeDll(dllDirs.map((d) => path.join(d, 'espeak-ng.dll')), 'espeak-ng.dll', expectedArch);
  const piperPhonemizeCheck = inspectSafePeDll(
    dllDirs.map((d) => path.join(d, 'piper_phonemize.dll')),
    'piper_phonemize.dll',
    expectedArch
  );
  const espeakNgDataDir = findSafeNonEmptyDirectory(dataDirs);

  // OHF-Voice/piper1-gpl 1.9.3 C++ (libpiper) links piper_exe.exe -> piper.dll -> onnxruntime.dll
  // and does NOT depend on espeak-ng.dll or piper_phonemize.dll. Legacy rhasspy/piper ships without
  // piper.dll and requires espeak-ng.dll.
  const hasPiperDllArtifact = Boolean(piperDllCheck.foundPath || piperDllCheck.error);
  const isOhfLayout =
    options.variant === 'piper1-gpl' ||
    hasPiperDllArtifact ||
    execBase === 'piper_exe.exe';
  const layout: 'ohf-libpiper' | 'rhasspy-cpp' = isOhfLayout ? 'ohf-libpiper' : 'rhasspy-cpp';

  const missing: string[] = [];
  if (!architectureCompatible) {
    missing.push(
      arch === 'unknown'
        ? 'executável PE inválido ou arquitetura não reconhecida'
        : `arquitetura ${arch} incompatível (esperado ${expectedArch})`
    );
  }

  if (!onnxRuntimeCheck.foundPath) {
    missing.push(onnxRuntimeCheck.error ?? 'onnxruntime.dll');
  }
  // Optional provider DLL: reject only if present and corrupt/symlink/wrong-arch
  if (!providersCheck.foundPath && providersCheck.error) {
    missing.push(providersCheck.error);
  }

  if (layout === 'ohf-libpiper') {
    if (!piperDllCheck.foundPath) {
      missing.push(piperDllCheck.error ?? 'piper.dll');
    }
    // Optional for OHF-Voice: reject only if present and invalid/symlink/wrong-arch
    if (!espeakNgDllCheck.foundPath && espeakNgDllCheck.error) {
      missing.push(espeakNgDllCheck.error);
    }
    if (!piperPhonemizeCheck.foundPath && piperPhonemizeCheck.error) {
      missing.push(piperPhonemizeCheck.error);
    }
  } else {
    if (!espeakNgDllCheck.foundPath) {
      missing.push(espeakNgDllCheck.error ?? 'espeak-ng.dll');
    }
    if (!piperPhonemizeCheck.foundPath && piperPhonemizeCheck.error) {
      missing.push(piperPhonemizeCheck.error);
    }
  }

  if (!espeakNgDataDir) {
    missing.push('espeak-ng-data');
  }

  const ok = architectureCompatible && missing.length === 0;
  const detail = ok
    ? layout === 'ohf-libpiper'
      ? `Binário ${arch} validado (OHF-Voice/libpiper) com piper.dll, onnxruntime.dll e espeak-ng-data.`
      : `Binário ${arch} validado (rhasspy/piper legado) com onnxruntime.dll, espeak-ng.dll e espeak-ng-data.`
    : `Dependências ou arquitetura inválidas em ${execDir}: em falta/erro (${missing.join(', ')}).`;

  return {
    checked: true,
    ok,
    layout,
    architecture: arch,
    architectureCompatible,
    onnxRuntimeDll: onnxRuntimeCheck.foundPath,
    onnxRuntimeProvidersSharedDll: providersCheck.foundPath,
    espeakNgDll: espeakNgDllCheck.foundPath,
    espeakNgDataDir,
    piperDll: piperDllCheck.foundPath,
    piperPhonemizeDll: piperPhonemizeCheck.foundPath,
    missing,
    detail,
  };
}

function getSafeExecDirectory(execPath: string): string | undefined {
  const dir = path.dirname(execPath);
  if (!dir || dir === '.' || dir === execPath) return undefined;
  try {
    const stat = fs.lstatSync(dir);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      return dir;
    }
  } catch {
    // ignore
  }
  return undefined;
}

export function buildSafePiperEnv(
  execPath: string,
  deps: PiperRuntimeDependencies | null | undefined,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv | undefined {
  const safeExecDir = getSafeExecDirectory(execPath);
  const extraDirs: string[] = [];
  if (safeExecDir) extraDirs.push(safeExecDir);
  for (const dllPath of [
    deps?.piperDll,
    deps?.onnxRuntimeDll,
    deps?.onnxRuntimeProvidersSharedDll,
    deps?.espeakNgDll,
    deps?.piperPhonemizeDll,
  ]) {
    if (dllPath) {
      const dllDir = getSafeExecDirectory(dllPath);
      if (dllDir && !extraDirs.includes(dllDir)) {
        extraDirs.push(dllDir);
      }
    }
  }
  if (extraDirs.length === 0) return undefined;

  const env: NodeJS.ProcessEnv = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? (platform === 'win32' ? 'Path' : 'PATH');
  const sep = platform === 'win32' ? ';' : path.delimiter;
  const existing = (env[pathKey] ?? '').split(sep).filter(Boolean);
  const merged = [...extraDirs];
  for (const item of existing) {
    const alreadyPresent = merged.some((d) =>
      platform === 'win32' ? d.toLowerCase() === item.toLowerCase() : d === item
    );
    if (!alreadyPresent) merged.push(item);
  }
  env[pathKey] = merged.join(sep);
  return env;
}

export interface BuildPiperArgsOptions {
  capabilities?: PiperCapabilities | null;
  noiseScale?: number;
  noiseWidth?: number;
  sentenceSilence?: number;
  speakerId?: number | null;
  espeakDataDir?: string | null;
  volume?: number;
  applyVolumeFlag?: boolean;
}

export function buildPiperArgs(
  _variant: PiperVariant,
  modelPath: string,
  outputWavPath: string,
  lengthScale: number,
  options?: BuildPiperArgsOptions
): string[] {
  const caps = options?.capabilities;
  const modelFlag = caps?.modelFlag ?? '--model';
  // OHF-Voice/piper1-gpl 1.9.3 C++ (libpiper) and legacy rhasspy/piper both use underscore flags.
  // Always honor the exact flags detected from --help when capabilities are present.
  const outputFlag = caps?.outputFileFlag ?? '--output_file';
  const lengthFlag = caps?.lengthScaleFlag ?? '--length_scale';
  const clampedLength = Math.min(2.0, Math.max(0.5, Number.isFinite(lengthScale) ? lengthScale : 1.0));
  const args = [modelFlag, modelPath, outputFlag, outputWavPath, lengthFlag, String(Number(clampedLength.toFixed(2)))];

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
    caps?.speakerFlag &&
    typeof options?.speakerId === 'number' &&
    Number.isInteger(options.speakerId) &&
    options.speakerId >= 0
  ) {
    args.push(caps.speakerFlag, String(options.speakerId));
  }
  if (
    caps?.espeakDataFlag &&
    typeof options?.espeakDataDir === 'string' &&
    options.espeakDataDir.trim().length > 0
  ) {
    args.push(caps.espeakDataFlag, options.espeakDataDir.trim());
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
  private readonly targetArch: string;
  private readonly piperSearchDirs?: string[];
  private readonly env: NodeJS.ProcessEnv;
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
      dependencies: PiperRuntimeDependencies;
    }>
  >();
  private readonly espeakProbeCache = new Map<
    string,
    ProbeCacheEntry<{ variant: 'espeak-ng' | 'espeak' | 'unknown'; compatible: boolean; detail: string }>
  >();
  private readonly executableCache = new Map<string, { checkedAt: number; path: string | null }>();
  private readonly candidateListCache = new Map<string, { checkedAt: number; paths: string[] }>();

  constructor(options: VoiceServiceOptions) {
    this.tempDir = path.resolve(options.cacheDir, 'voice-tmp');
    this.modelManager = options.modelManager;
    this.platform = options.platform ?? process.platform;
    this.targetArch = options.targetArch ?? process.arch;
    this.piperSearchDirs = options.piperSearchDirs;
    this.env = options.env ?? process.env;
    this.execRunner = options.execRunner ?? createDefaultExecRunner(this.platform);
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (!fs.existsSync(this.tempDir)) {
      fs.mkdirSync(this.tempDir, { recursive: true });
    }
  }

  private async findExecutableCandidates(
    names: readonly string[],
    extraDirs: string[] = [],
    forceRefresh = false,
    kind: 'piper' | 'generic' = 'generic'
  ): Promise<string[]> {
    const cacheKey = `${kind}::${names.join('|')}::${extraDirs.join('|')}`;
    const cached = this.candidateListCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.checkedAt < PROBE_CACHE_TTL_MS) {
      return cached.paths;
    }

    const finder = this.platform === 'win32' ? 'where' : 'which';
    const seen = new Set<string>();
    const results: string[] = [];
    const normalizeCandidateKey = (raw: string): string => {
      const normalized = this.platform === 'win32'
        ? path.win32.normalize(raw.replace(/\//g, '\\'))
        : path.normalize(raw);
      return this.platform === 'win32' ? normalized.toLowerCase() : normalized;
    };
    const pushCandidate = (rawPath: string) => {
      const cleaned = rawPath.trim();
      if (!cleaned) return;
      const key = normalizeCandidateKey(cleaned);
      if (seen.has(key)) return;
      seen.add(key);
      results.push(cleaned);
    };

    for (const name of names) {
      try {
        const { stdout } = await this.execRunner(finder, [name], { timeoutMs: 2500 });
        for (const line of stdout.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed) pushCandidate(trimmed);
        }
      } catch {
        // not on PATH
      }
    }

    const dirsToScan: string[] = [];
    const seenDirs = new Set<string>();
    const pushDir = (rawDir: string) => {
      const trimmed = rawDir.trim();
      if (!trimmed) return;
      const key = normalizeCandidateKey(trimmed);
      if (seenDirs.has(key)) return;
      seenDirs.add(key);
      dirsToScan.push(trimmed);
    };

    for (const dir of extraDirs) {
      pushDir(dir);
      // Allow custom install roots (e.g. C:\Users\david\piper-1.9.3-install) without recursive disk scanning
      if (kind === 'piper') {
        const base = path.basename(path.normalize(dir)).toLowerCase();
        if (base !== 'bin') {
          pushDir(path.join(dir, 'bin'));
        }
      }
    }

    if (this.platform === 'win32') {
      if (kind === 'piper') {
        for (const knownDir of getKnownPiperInstallDirs(this.platform, this.env)) {
          pushDir(knownDir);
        }
      } else {
        const localAppData = (this.env.LOCALAPPDATA ?? '').trim();
        if (localAppData && (path.isAbsolute(localAppData) || path.win32.isAbsolute(localAppData))) {
          pushDir(path.join(localAppData, 'Jarvis', 'bin'));
          pushDir(path.join(localAppData, 'Programs', 'whisper.cpp'));
        }
      }
    }

    for (const dir of dirsToScan) {
      try {
        const dirStat = fs.lstatSync(dir);
        if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
          continue;
        }
      } catch {
        continue;
      }
      for (const name of names) {
        const fileName = this.platform === 'win32' ? `${name}.exe` : name;
        const candidate = path.join(dir, fileName);
        try {
          fs.lstatSync(candidate);
          pushCandidate(candidate);
        } catch {
          // Check .exe fallback on non-Windows tests using custom piperSearchDirs
          if (this.platform !== 'win32' && extraDirs.length > 0) {
            const exeCandidate = path.join(dir, `${name}.exe`);
            try {
              fs.lstatSync(exeCandidate);
              pushCandidate(exeCandidate);
            } catch {
              // not found
            }
          }
        }
      }
    }

    this.candidateListCache.set(cacheKey, { checkedAt: Date.now(), paths: results });
    return results;
  }

  private async findExecutable(names: readonly string[], forceRefresh = false): Promise<string | null> {
    const cacheKey = names.join('|');
    const cached = this.executableCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() - cached.checkedAt < PROBE_CACHE_TTL_MS) {
      return cached.path;
    }

    const candidates = await this.findExecutableCandidates(names, [], forceRefresh);
    const found = candidates[0] ?? null;

    this.executableCache.set(cacheKey, { checkedAt: Date.now(), path: found });
    return found;
  }

  private async findValidatedPiperBinary(forceRefresh = false): Promise<{
    execPath: string | null;
    probe: {
      variant: PiperVariant;
      compatible: boolean;
      detail: string;
      version: string | null;
      meetsPiper15: boolean | null;
      capabilities: PiperCapabilities | null;
      dependencies: PiperRuntimeDependencies | null;
    };
  }> {
    const candidates = await this.findExecutableCandidates(
      PIPER_EXECUTABLE_NAMES,
      this.piperSearchDirs ?? [],
      forceRefresh,
      'piper'
    );
    if (candidates.length === 0) {
      return {
        execPath: null,
        probe: {
          variant: null as unknown as PiperVariant,
          compatible: false,
          detail:
            'Binário Piper não encontrado (piper.exe, piper-tts.exe ou piper_exe.exe). Instale OHF-Voice/piper1-gpl (libpiper C++) ou rhasspy/piper externamente ou utilize Windows SAPI / Web Speech.',
          version: null,
          meetsPiper15: null,
          capabilities: null,
          dependencies: null,
        },
      };
    }

    let bestCompatOld: { execPath: string; probe: Awaited<ReturnType<VoiceService['detectPiperVariant']>> } | null = null;
    let bestDepsFail: { execPath: string; probe: Awaited<ReturnType<VoiceService['detectPiperVariant']>> } | null = null;
    let firstInvalid: { execPath: string; probe: Awaited<ReturnType<VoiceService['detectPiperVariant']>> } | null = null;

    for (const candidate of candidates) {
      const probe = await this.detectPiperVariant(candidate, forceRefresh);
      if (probe.compatible && probe.dependencies.ok) {
        if (probe.meetsPiper15 === true) {
          return { execPath: candidate, probe };
        }
        if (!bestCompatOld) {
          bestCompatOld = { execPath: candidate, probe };
        }
        continue;
      }
      if (probe.dependencies.checked && !probe.dependencies.ok) {
        if (!bestDepsFail) bestDepsFail = { execPath: candidate, probe };
        continue;
      }
      if (!firstInvalid) firstInvalid = { execPath: candidate, probe };
    }

    if (bestCompatOld) return bestCompatOld;
    if (bestDepsFail) return bestDepsFail;
    return firstInvalid!;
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
    dependencies: PiperRuntimeDependencies;
  }> {
    const mtimeMs = getSafeMtimeMs(execPath);
    const cached = this.piperProbeCache.get(execPath);
    if (!forceRefresh && cached && cached.mtimeMs === mtimeMs && Date.now() - cached.checkedAt < PROBE_CACHE_TTL_MS) {
      return cached.value;
    }

    const dependencies = inspectPiperRuntimeDependencies(execPath, {
      platform: this.platform,
      targetArch: this.targetArch,
    });
    if (dependencies.checked && !dependencies.ok) {
      const failedResult = {
        variant: 'unknown' as PiperVariant,
        compatible: false,
        detail: dependencies.detail,
        version: null,
        meetsPiper15: null,
        capabilities: null,
        dependencies,
      };
      this.piperProbeCache.set(execPath, { checkedAt: Date.now(), mtimeMs, value: failedResult });
      return failedResult;
    }

    const safeCwd = getSafeExecDirectory(execPath);
    const safeEnv = buildSafePiperEnv(execPath, dependencies, this.platform);
    const probeExecOpts = {
      timeoutMs: 2500,
      ...(safeCwd ? { cwd: safeCwd } : {}),
      ...(safeEnv ? { env: safeEnv } : {}),
    };

    let helpRaw = '';
    let helpResult: { variant: PiperVariant; compatible: boolean; detail: string };
    try {
      const { stdout, stderr } = await this.execRunner(execPath, ['--help'], probeExecOpts);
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

    let versionRawCombined = '';
    let versionInfo: { version: string | null; meetsPiper15: boolean | null } = {
      version: null,
      meetsPiper15: null,
    };
    if (helpResult.compatible) {
      for (const verFlag of ['--version', '-V'] as const) {
        try {
          const { stdout, stderr } = await this.execRunner(execPath, [verFlag], probeExecOpts);
          const raw = `${stdout}\n${stderr}`;
          versionRawCombined += `\n${raw}`;
          const parsed = parsePiperVersionOutput(raw);
          if (parsed.version) {
            versionInfo = parsed;
            break;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          versionRawCombined += `\n${msg}`;
          const parsed = parsePiperVersionOutput(msg);
          if (parsed.version) {
            versionInfo = parsed;
            break;
          }
        }
      }
      if (!versionInfo.version && helpRaw) {
        const fromHelp = parsePiperVersionOutput(helpRaw);
        if (fromHelp.version) {
          versionInfo = fromHelp;
        }
      }
    }

    let finalVariant = helpResult.variant;
    let finalDetail = helpResult.detail;
    let finalDependencies = dependencies;
    let finalCompatible = helpResult.compatible;

    const versionMentionsOhf = /(?:ohf-voice\/(?:piper1-gpl|libpiper)|piper1-gpl|libpiper)/i.test(versionRawCombined);
    if (
      finalCompatible &&
      finalVariant === 'rhasspy-cpp' &&
      (versionMentionsOhf || (dependencies.layout === 'ohf-libpiper' && versionInfo.meetsPiper15 === true))
    ) {
      finalVariant = 'piper1-gpl';
      finalDetail = 'Variante OHF-Voice/piper1-gpl (libpiper) compatível (texto via stdin UTF-8, --output_file, --length_scale).';
    }

    // Ensure OHF-Voice variant strictly enforces piper.dll + onnxruntime.dll + espeak-ng-data
    // even if the executable was renamed (e.g. piper.exe).
    if (finalCompatible && finalVariant === 'piper1-gpl' && dependencies.checked && dependencies.layout !== 'ohf-libpiper') {
      finalDependencies = inspectPiperRuntimeDependencies(execPath, {
        platform: this.platform,
        targetArch: this.targetArch,
        variant: 'piper1-gpl',
      });
      if (!finalDependencies.ok) {
        finalCompatible = false;
        finalDetail = finalDependencies.detail;
      }
    }

    const result = {
      variant: finalVariant,
      compatible: finalCompatible,
      detail: finalDetail,
      version: versionInfo.version,
      meetsPiper15: versionInfo.meetsPiper15,
      capabilities,
      dependencies: finalDependencies,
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
    const [whisperBin, piperSelection, espeakBin] = await Promise.all([
      // Strictly exclude Python "whisper" and "faster-whisper" binaries that use incompatible CLIs.
      this.findExecutable(['whisper-cli', 'whisper-cpp'], force),
      this.findValidatedPiperBinary(force),
      this.findExecutable(['espeak-ng', 'espeak'], force),
    ]);
    const piperBin = piperSelection.execPath;

    const whisperInfo = whisperBin
      ? await this.detectWhisperVariant(whisperBin, force)
      : {
          variant: null as WhisperVariant | null,
          compatible: false,
          detail: 'whisper-cli não detetado no PATH. Instale whisper.cpp (MIT) para STT offline ou use Web Speech.',
        };
    const whisperHasModel = this.hasAnyInstalledModelForEngine('whisper-cpp', 'stt');

    const piperInfo = piperSelection.probe;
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
        executableName: piperBin ? path.basename(piperBin) : null,
        variant: piperInfo.variant,
        version: piperInfo.version,
        meetsPiper15: piperInfo.meetsPiper15,
        architecture: piperInfo.dependencies?.architecture ?? null,
        capabilities: piperInfo.capabilities,
        dependencies: piperInfo.dependencies,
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

  public async getModelCompatibility(
    modelId: string,
    availableRamGb?: number | null
  ): Promise<PiperModelCompatibilityReport | null> {
    const entry = this.modelManager.getModelEntry(modelId);
    if (!entry || entry.engineId !== 'piper') return null;
    const piperSelection = await this.findValidatedPiperBinary();
    const details = this.modelManager.getModelDetails(modelId);
    return assessPiperModelCompatibility(entry, {
      piperVariant: piperSelection.probe.variant ?? null,
      piperVersion: piperSelection.probe.version ?? null,
      meetsPiper15: piperSelection.probe.meetsPiper15 ?? null,
      espeakDataFound: piperSelection.probe.dependencies?.espeakNgDataDir
        ? true
        : piperSelection.execPath && piperSelection.probe.dependencies?.checked
          ? false
          : null,
      availableRamGb: availableRamGb ?? null,
      onnxFormatValid: details?.onnxValid ?? null,
      jsonConfigValid: details?.jsonValid ?? null,
      phonemeType: details?.metadata?.phonemeType ?? entry.phonemeType ?? null,
      languageCode: details?.metadata?.espeakVoice ?? entry.languageVariant ?? null,
    });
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
      const modelCompat = validateVoiceModelForEngine(
        req.modelId,
        req.engineId,
        'tts',
        (id) => this.modelManager.getModelEntry(id)
      );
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
      const entry = this.modelManager.getModelEntry(req.modelId) ?? getCuratedVoiceModel(req.modelId);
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
        let outputAudio: Buffer = readRes.buffer;
        let dspApplied = false;
        if (
          req.audioProcessing &&
          (rawContentType === 'audio/wav' || rawContentType === 'audio/x-wav' || rawContentType === 'audio/wave')
        ) {
          const dspCfg = sanitizeAudioProcessingConfig(req.audioProcessing);
          if (hasActiveAudioProcessing(dspCfg)) {
            outputAudio = Buffer.from(processWavAudioBuffer(readRes.buffer, dspCfg));
            dspApplied = true;
          }
        }
        return {
          ok: true,
          requestId,
          mode: 'audio',
          engineId: 'chatterbox-local',
          modelId: req.modelId,
          mimeType: rawContentType,
          audioBuffer: outputAudio,
          durationMs: Date.now() - startedAt,
          ...(req.agentId ? { agentId: req.agentId } : {}),
          ...(req.profileId ? { profileId: req.profileId } : {}),
          ...(dspApplied ? { dspApplied: true } : {}),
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
        let outputWav: Buffer = wav;
        let dspApplied = false;
        if (req.audioProcessing) {
          const dspCfg = sanitizeAudioProcessingConfig(req.audioProcessing);
          if (hasActiveAudioProcessing(dspCfg)) {
            outputWav = Buffer.from(processWavAudioBuffer(wav, dspCfg));
            dspApplied = true;
          }
        }
        return {
          ok: true,
          requestId,
          mode: 'audio',
          engineId: 'espeak',
          modelId: 'default',
          mimeType: 'audio/wav',
          audioBuffer: outputWav,
          durationMs: Date.now() - startedAt,
          ...(req.agentId ? { agentId: req.agentId } : {}),
          ...(req.profileId ? { profileId: req.profileId } : {}),
          ...(dspApplied ? { dspApplied: true } : {}),
        };
      }

      // Piper local neural TTS (separate external process, UTF-8 text via stdin + EOF)
      const piperSelection = await this.findValidatedPiperBinary();
      const piperBin = piperSelection.execPath;
      if (!piperBin) {
        return {
          ok: false,
          requestId,
          mode: 'audio',
          engineId: 'piper',
          modelId: req.modelId,
          durationMs: Date.now() - startedAt,
          errorCode: 'missing_binary',
          error: piperSelection.probe.detail,
        };
      }

      const piperProbe = piperSelection.probe;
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

      const piperEntry = this.modelManager.getModelEntry(req.modelId) ?? getCuratedVoiceModel(req.modelId);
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

      let validatedSpeakerId: number | null = null;
      if (typeof req.speakerId === 'number' && Number.isFinite(req.speakerId)) {
        const spk = Math.trunc(req.speakerId);
        if (spk < 0 || spk >= modelDefaults.numSpeakers) {
          return {
            ok: false,
            requestId,
            mode: 'audio',
            engineId: 'piper',
            modelId: req.modelId,
            durationMs: Date.now() - startedAt,
            errorCode: 'invalid_speaker',
            error: `Speaker ID (${spk}) fora do intervalo suportado por "${req.modelId}" (0..${Math.max(0, modelDefaults.numSpeakers - 1)}).`,
          };
        }
        validatedSpeakerId = modelDefaults.numSpeakers > 1 ? spk : null;
      }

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
        speakerId: validatedSpeakerId,
        espeakDataDir: piperProbe.dependencies?.espeakNgDataDir ?? undefined,
        volume: req.volume,
        applyVolumeFlag: req.applyPiperVolume,
      });

      const safeCwd = getSafeExecDirectory(piperBin);
      const safeEnv = buildSafePiperEnv(piperBin, piperProbe.dependencies, this.platform);

      // Pass normalized UTF-8 text over stdin (closed with EOF by runner) for compatibility with both rhasspy/piper & piper1-gpl (libpiper C++).
      await this.execRunner(piperBin, piperArgs, {
        timeoutMs: 45_000,
        signal: controller.signal,
        stdin: `${spokenText}\n`,
        ...(safeCwd ? { cwd: safeCwd } : {}),
        ...(safeEnv ? { env: safeEnv } : {}),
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
      // Shared output contract for both Piper C++ 1.9.3 (which may emit IEEE Float32, audioFormat=3)
      // and legacy rhasspy/piper (PCM16, audioFormat=1): normalize to PCM 16-bit without copying valid PCM16.
      const wavCheck = normalizeWavToPcm16(wav, { maxOutputBytes: MAX_VOICE_TTS_AUDIO_BYTES });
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

      // Apply stateless offline PCM16 WAV DSP strictly to this request's local buffer.
      let outputWav: Buffer = wavCheck.converted ? Buffer.from(wavCheck.wavBytes) : wav;
      let dspApplied = false;
      if (req.audioProcessing) {
        const dspCfg = sanitizeAudioProcessingConfig(req.audioProcessing);
        if (hasActiveAudioProcessing(dspCfg)) {
          outputWav = Buffer.from(processWavAudioBuffer(outputWav, dspCfg));
          dspApplied = true;
        }
      }

      return {
        ok: true,
        requestId,
        mode: 'audio',
        engineId: 'piper',
        modelId: req.modelId,
        mimeType: 'audio/wav',
        audioBuffer: outputWav,
        durationMs: Date.now() - startedAt,
        ...(req.agentId ? { agentId: req.agentId } : {}),
        ...(req.profileId ? { profileId: req.profileId } : {}),
        ...(validatedSpeakerId !== null ? { speakerId: validatedSpeakerId } : {}),
        ...(dspApplied ? { dspApplied: true } : {}),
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
