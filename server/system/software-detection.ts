import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  PIPER_EXECUTABLE_NAMES,
  classifyEspeakHelpOutput,
  classifyPiperHelpOutput,
  classifyWhisperHelpOutput,
} from '../../src/shared/voiceCatalog';
import type { ExecRunner } from './hardware-detection';

const execFileAsync = promisify(execFile);

export interface DetectedOllamaModel {
  id: string;
  name: string;
  sizeGb: number;
  family: string | null;
  parameterSize: string | null;
  quantization: string | null;
  modifiedAt: string | null;
}

export interface OllamaRuntimeStatus {
  endpoint: string;
  binaryInstalled: boolean;
  binaryPath: string | null;
  serviceRunning: boolean;
  status: 'running' | 'installed_stopped' | 'not_installed' | 'unreachable';
  version: string | null;
  models: DetectedOllamaModel[];
  error: string | null;
  guidance: string;
}

export interface VoiceRuntimeStatus {
  speechSynthesisSupportedInRenderer: boolean;
  speechRecognitionNote: string;
  osTtsEngines: Array<{ id: string; label: string; available: boolean }>;
}

export interface DetectedSoftwareReport {
  detectedAt: string;
  nodeVersion: string;
  ollama: OllamaRuntimeStatus;
  voice: VoiceRuntimeStatus;
  cloudProviders: {
    geminiApiKeyConfigured: boolean;
    openRouterApiKeyConfigured?: boolean;
    nvidiaApiKeyConfigured?: boolean;
  };
  optionalRuntimes: Array<{
    id: string;
    label: string;
    available: boolean;
    detail: string;
  }>;
}

const defaultExec: ExecRunner = async (file, args, timeoutMs = 2500) => {
  return execFileAsync(file, args, { timeout: timeoutMs, encoding: 'utf8' });
};

export type FetchLike = (
  input: string | URL,
  init?: RequestInit
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

async function findExecutable(
  names: string[],
  platform: NodeJS.Platform,
  exec: ExecRunner
): Promise<string | null> {
  const finder = platform === 'win32' ? 'where' : 'which';
  for (const name of names) {
    try {
      const { stdout } = await exec(finder, [name], 2000);
      const first = stdout.trim().split(/\r?\n/).find(Boolean);
      if (first) return first.trim();
    } catch {
      // not on PATH
    }
  }
  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData && names.includes('ollama')) {
      const candidate = path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export async function probeOllamaRuntime(
  endpointInput = 'http://127.0.0.1:11434',
  options: {
    platform?: NodeJS.Platform;
    execRunner?: ExecRunner;
    fetchImpl?: FetchLike;
    timeoutMs?: number;
  } = {}
): Promise<OllamaRuntimeStatus> {
  const platform = options.platform ?? process.platform;
  const exec = options.execRunner ?? defaultExec;
  const fetchFn: FetchLike =
    options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 2500;
  const endpoint = endpointInput.trim().replace(/\/+$/, '') || 'http://127.0.0.1:11434';

  const binaryPath = await findExecutable(['ollama'], platform, exec);
  const binaryInstalled = Boolean(binaryPath);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let serviceRunning = false;
  let version: string | null = null;
  let models: DetectedOllamaModel[] = [];
  let error: string | null = null;

  try {
    const resp = await fetchFn(`${endpoint}/api/tags`, { signal: controller.signal });
    if (!resp.ok) {
      error = `Ollama returned HTTP ${resp.status}.`;
    } else {
      serviceRunning = true;
      const data = (await resp.json()) as {
        models?: Array<{
          name?: string;
          model?: string;
          size?: number;
          modified_at?: string;
          details?: {
            family?: string;
            parameter_size?: string;
            quantization_level?: string;
          };
        }>;
      };
      models = (data.models ?? [])
        .filter((m) => m && (m.name || m.model))
        .map((m) => {
          const id = String(m.name || m.model);
          const bytes = Number(m.size ?? 0);
          return {
            id,
            name: id,
            sizeGb: bytes > 0 ? Number((bytes / 1024 ** 3).toFixed(1)) : 0,
            family: m.details?.family ?? null,
            parameterSize: m.details?.parameter_size ?? null,
            quantization: m.details?.quantization_level ?? null,
            modifiedAt: m.modified_at ?? null,
          };
        });

      try {
        const verResp = await fetchFn(`${endpoint}/api/version`, { signal: controller.signal });
        if (verResp.ok) {
          const verJson = (await verResp.json()) as { version?: string };
          version = verJson.version ?? null;
        }
      } catch {
        // /api/version optional
      }
    }
  } catch (err) {
    error = err instanceof Error ? err.message : 'Unable to reach Ollama endpoint.';
  } finally {
    clearTimeout(timer);
  }

  let status: OllamaRuntimeStatus['status'];
  let guidance: string;
  if (serviceRunning) {
    status = 'running';
    guidance =
      models.length > 0
        ? `Ollama is running (${models.length} local model(s) installed).`
        : 'Ollama is running, but no local models are installed yet. Run "ollama pull <model>" or enable a cloud adapter.';
  } else if (binaryInstalled) {
    status = 'installed_stopped';
    guidance = 'Ollama binary was found on this computer, but the service is not responding. Start Ollama ("ollama serve") or verify the configured URL.';
  } else {
    status = endpoint.includes('127.0.0.1') || endpoint.includes('localhost')
      ? 'not_installed'
      : 'unreachable';
    guidance =
      status === 'not_installed'
        ? 'Ollama is not installed locally. Install Ollama if you want offline local LLMs, or enable an optional cloud adapter.'
        : `Remote Ollama endpoint ${endpoint} did not respond.`;
  }

  return {
    endpoint,
    binaryInstalled,
    binaryPath,
    serviceRunning,
    status,
    version,
    models,
    error,
    guidance,
  };
}

async function verifyCliHelp(
  execPath: string | null,
  classifier: (text: string) => { compatible: boolean },
  exec: ExecRunner
): Promise<boolean> {
  if (!execPath) return false;
  try {
    const { stdout, stderr } = await exec(execPath, ['--help'], 2500);
    return classifier(`${stdout ?? ''}\n${stderr ?? ''}`).compatible;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return classifier(msg).compatible;
  }
}

export async function detectVoiceCapabilities(options: {
  platform?: NodeJS.Platform;
  execRunner?: ExecRunner;
} = {}): Promise<VoiceRuntimeStatus> {
  const platform = options.platform ?? process.platform;
  const exec = options.execRunner ?? defaultExec;
  const osTtsEngines: VoiceRuntimeStatus['osTtsEngines'] = [];

  if (platform === 'win32') {
    osTtsEngines.push({
      id: 'windows-sapi',
      label: 'Windows Speech Platform (SAPI / Web Speech)',
      available: true,
    });
  } else if (platform === 'darwin') {
    const sayPath = await findExecutable(['say'], platform, exec);
    osTtsEngines.push({
      id: 'macos-say',
      label: 'macOS Speech Synthesis',
      available: Boolean(sayPath),
    });
  }

  const findFirstCompatiblePiper = async (): Promise<boolean> => {
    const finder = platform === 'win32' ? 'where' : 'which';
    const seen = new Set<string>();
    const candidates: string[] = [];
    for (const name of PIPER_EXECUTABLE_NAMES) {
      try {
        const { stdout } = await exec(finder, [name], 2500);
        for (const line of String(stdout ?? '').split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const key = platform === 'win32' ? trimmed.toLowerCase() : trimmed;
          if (!seen.has(key)) {
            seen.add(key);
            candidates.push(trimmed);
          }
        }
      } catch {
        // ignore missing candidate
      }
    }
    for (const candidate of candidates) {
      if (await verifyCliHelp(candidate, classifyPiperHelpOutput, exec)) {
        return true;
      }
    }
    return false;
  };

  const [whisperBin, piperCompatible, espeakBin] = await Promise.all([
    findExecutable(['whisper-cli', 'whisper-cpp'], platform, exec),
    findFirstCompatiblePiper(),
    findExecutable(['espeak-ng', 'espeak'], platform, exec),
  ]);

  const [whisperCompatible, espeakCompatible] = await Promise.all([
    verifyCliHelp(whisperBin, classifyWhisperHelpOutput, exec),
    verifyCliHelp(espeakBin, classifyEspeakHelpOutput, exec),
  ]);

  if (platform !== 'win32' && platform !== 'darwin') {
    osTtsEngines.push(
      { id: 'piper', label: 'Piper Local Neural TTS', available: piperCompatible },
      { id: 'espeak', label: 'eSpeak / eSpeak-NG', available: espeakCompatible }
    );
  }

  osTtsEngines.push({
    id: 'local-whisper',
    label: 'Local Whisper.cpp CLI STT',
    available: whisperCompatible,
  });

  osTtsEngines.push({
    id: 'sherpa-onnx',
    label: 'Sherpa-ONNX Local STT (Em preparação — desativado)',
    available: false,
  });

  if (platform === 'win32' || platform === 'darwin') {
    osTtsEngines.push(
      { id: 'piper', label: 'Piper Local Neural TTS', available: piperCompatible },
      { id: 'espeak', label: 'eSpeak / eSpeak-NG', available: espeakCompatible }
    );
  }

  return {
    speechSynthesisSupportedInRenderer: true,
    speechRecognitionNote:
      'Browser/Electron Web Speech API is available when supported by the host OS microphone permissions; offline Whisper.cpp (WAV 16 kHz mono) and Piper (rhasspy/piper ou piper1-gpl via stdin) are managed in Settings -> Voice. Sherpa-ONNX is currently disabled.',
    osTtsEngines,
  };
}

export async function detectSoftwareEnvironment(options: {
  ollamaUrl?: string;
  platform?: NodeJS.Platform;
  execRunner?: ExecRunner;
  fetchImpl?: FetchLike;
  hasGeminiApiKey?: boolean;
  hasOpenRouterApiKey?: boolean;
  hasNvidiaApiKey?: boolean;
} = {}): Promise<DetectedSoftwareReport> {
  const platform = options.platform ?? process.platform;
  const exec = options.execRunner ?? defaultExec;

  const [ollama, voice, gitPath, pythonPath] = await Promise.all([
    probeOllamaRuntime(options.ollamaUrl ?? 'http://127.0.0.1:11434', {
      platform,
      execRunner: exec,
      fetchImpl: options.fetchImpl,
    }),
    detectVoiceCapabilities({ platform, execRunner: exec }),
    findExecutable(['git'], platform, exec),
    findExecutable(['python3', 'python'], platform, exec),
  ]);

  return {
    detectedAt: new Date().toISOString(),
    nodeVersion: process.version,
    ollama,
    voice,
    cloudProviders: {
      geminiApiKeyConfigured: Boolean(
        options.hasGeminiApiKey ?? (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim())
      ),
      openRouterApiKeyConfigured: Boolean(
        options.hasOpenRouterApiKey ?? (process.env.OPENROUTER_API_KEY && process.env.OPENROUTER_API_KEY.trim())
      ),
      nvidiaApiKeyConfigured: Boolean(
        options.hasNvidiaApiKey ?? (process.env.NVIDIA_API_KEY && process.env.NVIDIA_API_KEY.trim())
      ),
    },
    optionalRuntimes: [
      {
        id: 'git',
        label: 'Git CLI',
        available: Boolean(gitPath),
        detail: gitPath || 'Not found on PATH',
      },
      {
        id: 'python',
        label: 'Python',
        available: Boolean(pythonPath),
        detail: pythonPath || 'Not found on PATH',
      },
    ],
  };
}
