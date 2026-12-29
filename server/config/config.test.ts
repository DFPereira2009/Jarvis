import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ConfigManager } from './config-manager';
import { migrateConfig } from './config-migrations';
import { SecretStore } from './secret-store';
import { detectGpuInfo, detectSystemHardware } from '../system/hardware-detection';
import { resolveStorageLayout } from '../system/environment';
import { probeOllamaRuntime } from '../system/software-detection';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('ConfigManager clean first launch creates separated directories and neutral defaults', () => {
  const tmpRoot = createTempDir('jarvis-cfg-clean-');
  try {
    const manager = new ConfigManager({ dataRoot: tmpRoot, platform: 'linux' });
    const cfg = manager.getConfig();

    assert.equal(cfg.onboardingCompleted, false);
    assert.equal(cfg.ai.activeLocalModelId, '');
    assert.ok(fs.existsSync(manager.layout.configDir));
    assert.ok(fs.existsSync(manager.layout.databaseDir));
    assert.ok(fs.existsSync(manager.layout.memoryDir));
    assert.ok(fs.existsSync(manager.layout.backupsDir));
    assert.ok(fs.existsSync(manager.layout.logsDir));
    assert.ok(fs.existsSync(manager.layout.cacheDir));
    assert.ok(fs.existsSync(manager.layout.modelsDir));
    assert.ok(fs.existsSync(manager.layout.devicesDir));
    assert.ok(fs.existsSync(manager.layout.configFile));

    const serialized = JSON.stringify(cfg);
    assert.equal(/RTX\s*3060|13400F|Ender\s*3\s*V3/i.test(serialized), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('ConfigManager respects 6-layer precedence, runtime overrides, and device config isolation', () => {
  const tmpRoot = createTempDir('jarvis-cfg-layers-');
  try {
    const manager = new ConfigManager({
      dataRoot: tmpRoot,
      platform: 'win32',
      installDefaults: {
        profileName: 'Lab Workstation',
        network: {
          bindHost: '127.0.0.1',
          port: 4123,
          allowLanCompanion: false,
          preferredNetworkMode: 'local-wifi',
        },
      },
    });

    assert.equal(manager.getConfig().profileName, 'Lab Workstation');
    assert.equal(manager.getConfig().network.port, 4123);

    manager.updateUserPreferences({ language: 'pt-PT' }, ['language']);
    assert.equal(manager.getConfig().language, 'pt-PT');

    manager.setDeviceConfig({
      deviceId: 'prt-klipper-1',
      category: 'printer',
      label: 'Workshop Klipper',
      protocol: 'moonraker',
      enabled: true,
      settings: { host: '192.168.1.50', httpPort: 7125 },
      updatedAt: new Date().toISOString(),
    });
    assert.equal(manager.getConfig().language, 'pt-PT');
    assert.equal(manager.getDeviceConfig('prt-klipper-1')?.label, 'Workshop Klipper');

    manager.setRuntimeOverride({ language: 'en-US' });
    assert.equal(manager.getConfig().language, 'en-US');

    manager.clearRuntimeOverrides();
    assert.equal(manager.getConfig().language, 'pt-PT');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('ConfigManager recovers corrupted jarvis.config.json cleanly and writes backup', () => {
  const tmpRoot = createTempDir('jarvis-cfg-corrupt-');
  try {
    const configDir = path.join(tmpRoot, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'jarvis.config.json'), '{not-valid-json{{{', 'utf-8');

    const manager = new ConfigManager({ dataRoot: tmpRoot, platform: 'linux' });
    const snap = manager.getSnapshot();

    assert.ok(snap.recoveryEvent !== null);
    assert.ok(snap.recoveryEvent?.backupPath);
    assert.ok(fs.existsSync(snap.recoveryEvent!.backupPath!));
    assert.equal(snap.config.schemaVersion, 3);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('migrateConfig strips unedited legacy v0 local model defaults while keeping explicit user onboarding configs', () => {
  const legacyUnedited = migrateConfig({
    schemaVersion: 0,
    onboardingCompleted: false,
    routingConfig: {
      activeLocalModelId: 'qwen2.5:7b-instruct-q4_K_M',
      ollamaUrl: 'http://127.0.0.1:11434',
    },
  });
  assert.equal(legacyUnedited.migrated, true);
  assert.equal(legacyUnedited.config.ai.activeLocalModelId, '');
  assert.ok(legacyUnedited.warnings.length >= 1);

  const userConfigured = migrateConfig({
    schemaVersion: 1,
    onboardingCompleted: true,
    ai: {
      activeLocalModelId: 'qwen2.5:7b-instruct-q4_K_M',
    },
  });
  assert.equal(userConfigured.config.ai.activeLocalModelId, 'qwen2.5:7b-instruct-q4_K_M');
});

test('SecretStore encrypts at rest and sanitized export/import excludes installationId and secrets', () => {
  const tmpRoot = createTempDir('jarvis-cfg-secrets-');
  try {
    const manager = new ConfigManager({ dataRoot: tmpRoot, platform: 'linux' });
    const rawSecret = 'sk-super-secret-demo-9876';
    const meta = manager.secrets.setSecret('geminiApiKey', rawSecret);

    assert.equal(meta.configured, true);
    assert.equal(meta.hint, '••••9876');
    assert.equal(manager.secrets.getSecret('geminiApiKey'), rawSecret);

    const vaultContent = fs.readFileSync(manager.layout.secretsFile, 'utf-8');
    assert.equal(vaultContent.includes(rawSecret), false);

    manager.updateUserPreferences({ profileName: 'Portable Workstation', language: 'es-ES' }, [
      'profileName',
      'language',
    ]);
    const originalInstallId = manager.getConfig().installationId;
    const exported = manager.exportSanitizedConfig();
    const exportedText = JSON.stringify(exported);

    assert.equal('installationId' in exported.config, false);
    assert.equal(exportedText.includes(rawSecret), false);

    const tmpRoot2 = createTempDir('jarvis-cfg-import-');
    try {
      const targetManager = new ConfigManager({ dataRoot: tmpRoot2, platform: 'linux' });
      const targetInstallId = targetManager.getConfig().installationId;
      assert.notEqual(targetInstallId, originalInstallId);

      targetManager.importSanitizedConfig(exported);
      assert.equal(targetManager.getConfig().profileName, 'Portable Workstation');
      assert.equal(targetManager.getConfig().language, 'es-ES');
      assert.equal(targetManager.getConfig().installationId, targetInstallId);
    } finally {
      fs.rmSync(tmpRoot2, { recursive: true, force: true });
    }

    const standaloneStore = new SecretStore(manager.layout.secretsFile);
    assert.equal(standaloneStore.getSecret('geminiApiKey'), rawSecret);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('detectGpuInfo and detectSystemHardware adapt across NVIDIA, AMD, Apple Silicon, and CPU-only systems', async () => {
  const nvidiaGpu = await detectGpuInfo({
    platform: 'linux',
    execRunner: async (file) => {
      if (file === 'nvidia-smi') {
        return { stdout: 'NVIDIA GeForce RTX 4070, 12288, 560.94\n', stderr: '' };
      }
      throw new Error('not found');
    },
  });
  assert.equal(nvidiaGpu.vendor, 'nvidia');
  assert.equal(nvidiaGpu.vramGb, 12);
  assert.equal(nvidiaGpu.dedicated, true);
  assert.ok(nvidiaGpu.backends.includes('cuda'));

  const amdWindowsGpu = await detectGpuInfo({
    platform: 'win32',
    execRunner: async (file) => {
      if (file === 'nvidia-smi') throw new Error('no nvidia');
      if (file === 'powershell.exe') {
        return {
          stdout: JSON.stringify([
            { Name: 'AMD Radeon RX 6700 XT', AdapterRAM: 12 * 1024 ** 3, DriverVersion: '31.0.1' },
          ]),
          stderr: '',
        };
      }
      throw new Error('unexpected');
    },
  });
  assert.equal(amdWindowsGpu.vendor, 'amd');
  assert.equal(amdWindowsGpu.dedicated, true);
  assert.ok(amdWindowsGpu.backends.includes('directml'));

  const appleGpu = await detectGpuInfo({
    platform: 'darwin',
    totalRamGb: 16,
    execRunner: async (file) => {
      if (file === 'nvidia-smi') throw new Error('no nvidia');
      if (file === 'system_profiler') {
        return {
          stdout: JSON.stringify({
            SPDisplaysDataType: [{ sppci_model: 'Apple M2 Pro', spdisplays_vram_shared: '16 GB' }],
          }),
          stderr: '',
        };
      }
      throw new Error('unexpected');
    },
  });
  assert.equal(appleGpu.vendor, 'apple');
  assert.ok(appleGpu.backends.includes('metal'));

  const cpuOnlyReport = await detectSystemHardware({
    platform: 'win32',
    totalMemBytes: 8 * 1024 ** 3,
    freeMemBytes: 3 * 1024 ** 3,
    gpuOverride: {
      vendor: 'unknown',
      model: 'CPU / Integrated Fallback',
      vramGb: 0,
      dedicated: false,
      driverVersion: null,
      backends: ['cpu'],
      detectionStatus: 'unavailable',
      note: 'No discrete GPU found',
    },
  });
  assert.equal(cpuOnlyReport.aiRecommendation.tier, 'minimal');
  assert.equal(cpuOnlyReport.aiRecommendation.preferredBackend, 'cpu');
  assert.ok(cpuOnlyReport.aiRecommendation.warnings.length >= 1);

  const highTierReport = await detectSystemHardware({
    platform: 'linux',
    totalMemBytes: 32 * 1024 ** 3,
    freeMemBytes: 24 * 1024 ** 3,
    gpuOverride: nvidiaGpu,
  });
  assert.equal(highTierReport.aiRecommendation.tier, 'high');
  assert.equal(highTierReport.aiRecommendation.preferredBackend, 'cuda');
});

test('probeOllamaRuntime distinguishes running, empty, installed_stopped, not_installed, and unreachable', async () => {
  const runningWithModels = await probeOllamaRuntime('http://127.0.0.1:11434', {
    platform: 'linux',
    execRunner: async () => ({ stdout: '/usr/local/bin/ollama\n', stderr: '' }),
    fetchImpl: async (url) => {
      if (String(url).endsWith('/api/tags')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [{ name: 'llama3.2:3b', size: 2_000_000_000, details: { family: 'llama' } }],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ version: '0.5.7' }) };
    },
  });
  assert.equal(runningWithModels.status, 'running');
  assert.equal(runningWithModels.models.length, 1);
  assert.equal(runningWithModels.version, '0.5.7');

  const runningEmpty = await probeOllamaRuntime('http://127.0.0.1:11434', {
    platform: 'linux',
    execRunner: async () => ({ stdout: '/usr/local/bin/ollama\n', stderr: '' }),
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ models: [] }) }),
  });
  assert.equal(runningEmpty.status, 'running');
  assert.equal(runningEmpty.models.length, 0);
  assert.match(runningEmpty.guidance, /no local models/i);

  const installedStopped = await probeOllamaRuntime('http://127.0.0.1:11434', {
    platform: 'linux',
    execRunner: async () => ({ stdout: '/usr/local/bin/ollama\n', stderr: '' }),
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(installedStopped.status, 'installed_stopped');
  assert.equal(installedStopped.binaryInstalled, true);

  const notInstalled = await probeOllamaRuntime('http://127.0.0.1:11434', {
    platform: 'linux',
    execRunner: async () => {
      throw new Error('not found');
    },
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(notInstalled.status, 'not_installed');

  const unreachableRemote = await probeOllamaRuntime('http://192.168.1.99:11434', {
    platform: 'linux',
    execRunner: async () => {
      throw new Error('not found');
    },
    fetchImpl: async () => {
      throw new Error('ETIMEDOUT');
    },
  });
  assert.equal(unreachableRemote.status, 'unreachable');
});

test('resolveStorageLayout detects portable storage from JARVIS_INSTALL_MODE or PORTABLE_EXECUTABLE_DIR', () => {
  const prevInstallMode = process.env.JARVIS_INSTALL_MODE;
  const prevPortableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  const prevDataDir = process.env.JARVIS_DATA_DIR;

  try {
    process.env.JARVIS_INSTALL_MODE = 'portable';
    process.env.JARVIS_DATA_DIR = '/tmp/jarvis-usb/Jarvis-Data';
    delete process.env.PORTABLE_EXECUTABLE_DIR;
    const explicitPortable = resolveStorageLayout();
    assert.equal(explicitPortable.source, 'portable');
    assert.equal(explicitPortable.root, path.resolve('/tmp/jarvis-usb/Jarvis-Data'));

    delete process.env.JARVIS_INSTALL_MODE;
    delete process.env.JARVIS_DATA_DIR;
    process.env.PORTABLE_EXECUTABLE_DIR = '/tmp/jarvis-portable-exec';
    const fallbackPortable = resolveStorageLayout();
    assert.equal(fallbackPortable.source, 'portable');
    assert.equal(fallbackPortable.root, path.resolve('/tmp/jarvis-portable-exec', 'Jarvis-Data'));
  } finally {
    if (prevInstallMode === undefined) delete process.env.JARVIS_INSTALL_MODE;
    else process.env.JARVIS_INSTALL_MODE = prevInstallMode;
    if (prevPortableDir === undefined) delete process.env.PORTABLE_EXECUTABLE_DIR;
    else process.env.PORTABLE_EXECUTABLE_DIR = prevPortableDir;
    if (prevDataDir === undefined) delete process.env.JARVIS_DATA_DIR;
    else process.env.JARVIS_DATA_DIR = prevDataDir;
  }
});

test('ConfigManager persists and reloads all 13 Phase 3 voice fields plus 10 legacy voice fields without data loss', () => {
  const tmpRoot = createTempDir('jarvis-cfg-voice-');
  try {
    const manager1 = new ConfigManager({ dataRoot: tmpRoot, platform: 'linux' });
    const fullVoice = {
      language: 'en-GB' as const,
      wakeWord: 'Hey Jarvis Lab',
      continuousListening: true,
      pushToTalkKey: 'Control+Space',
      voiceName: 'Microsoft Hazel',
      rate: 1.25,
      pitch: 0.9,
      spokenConfirmations: false,
      remoteMicEnabled: true,
      micKilled: false,
      sttEngine: 'whisper-cpp' as const,
      sttModelId: 'whisper-large-v3-turbo-q5',
      sttLanguageMode: 'auto' as const,
      sttQuality: 'accurate' as const,
      sttDeviceId: 'mic-usb-focusrite-1',
      ttsEngine: 'piper' as const,
      ttsModelId: 'piper-en-gb-alba-medium',
      ttsExpressiveness: 0.72,
      sttUseCpuFallback: true,
      ttsUseCpuFallback: true,
      chatterboxEndpoint: 'http://127.0.0.1:8123',
      voiceCloningConsent: true,
      persistTranscripts: true,
    };

    const overrideKeys = Object.keys(fullVoice).map((k) => `voice.${k}`);
    manager1.updateUserPreferences({ voice: fullVoice }, overrideKeys);

    // Reload from disk via a brand-new ConfigManager instance
    const manager2 = new ConfigManager({ dataRoot: tmpRoot, platform: 'linux' });
    const reloaded = manager2.getConfig().voice;

    assert.equal(reloaded.language, 'en-GB');
    assert.equal(reloaded.wakeWord, 'Hey Jarvis Lab');
    assert.equal(reloaded.continuousListening, true);
    assert.equal(reloaded.pushToTalkKey, 'Control+Space');
    assert.equal(reloaded.voiceName, 'Microsoft Hazel');
    assert.equal(reloaded.rate, 1.25);
    assert.equal(reloaded.pitch, 0.9);
    assert.equal(reloaded.spokenConfirmations, false);
    assert.equal(reloaded.remoteMicEnabled, true);
    assert.equal(reloaded.micKilled, false);
    assert.equal(reloaded.sttEngine, 'whisper-cpp');
    assert.equal(reloaded.sttModelId, 'whisper-large-v3-turbo-q5');
    assert.equal(reloaded.sttLanguageMode, 'auto');
    assert.equal(reloaded.sttQuality, 'accurate');
    assert.equal(reloaded.sttDeviceId, 'mic-usb-focusrite-1');
    assert.equal(reloaded.ttsEngine, 'piper');
    assert.equal(reloaded.ttsModelId, 'piper-en-gb-alba-medium');
    assert.equal(reloaded.ttsExpressiveness, 0.72);
    assert.equal(reloaded.sttUseCpuFallback, true);
    assert.equal(reloaded.ttsUseCpuFallback, true);
    assert.equal(reloaded.chatterboxEndpoint, 'http://127.0.0.1:8123');
    assert.equal(reloaded.voiceCloningConsent, true);
    assert.equal(reloaded.persistTranscripts, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('migrateConfig normalizes invalid voice fields, preserves legacy configs without Phase 3 keys, and is idempotent', () => {
  const normalized = migrateConfig({
    schemaVersion: 2,
    language: 'pt-PT',
    voice: {
      language: 'pt-PT',
      sttEngine: 'sherpa-onnx',
      sttModelId: 'piper-pt-pt-tugao-medium',
      ttsEngine: 'piper',
      ttsModelId: 'whisper-small-q5',
      ttsExpressiveness: 2.5,
      chatterboxEndpoint: 'https://remote.example.com/tts',
      persistTranscripts: false,
    },
  });

  assert.equal(normalized.config.voice.sttEngine, 'web-speech');
  assert.equal(normalized.config.voice.sttModelId, 'default');
  assert.equal(normalized.config.voice.ttsEngine, 'piper');
  assert.equal(normalized.config.voice.ttsModelId, 'piper-pt-pt-tugao-medium');
  assert.equal(normalized.config.voice.ttsExpressiveness, 1.0);
  assert.equal(normalized.config.voice.chatterboxEndpoint, undefined);
  assert.equal(normalized.config.voice.persistTranscripts, false);
  assert.ok(normalized.warnings.length >= 4);

  // Legacy config without any of the 13 Phase 3 keys must migrate without inventing undefined keys
  const legacyOnly = migrateConfig({
    schemaVersion: 1,
    language: 'pt-PT',
    voice: {
      wakeWord: 'Jarvis',
      continuousListening: false,
      pushToTalkKey: 'Space',
      voiceName: '',
      rate: 1,
      pitch: 1,
      spokenConfirmations: true,
      remoteMicEnabled: false,
      micKilled: false,
    },
  });
  assert.equal(legacyOnly.config.voice.wakeWord, 'Jarvis');
  assert.equal(Object.prototype.hasOwnProperty.call(legacyOnly.config.voice, 'sttEngine'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(legacyOnly.config.voice, 'persistTranscripts'), false);

  // Double-migration idempotence
  const twice = migrateConfig(JSON.parse(JSON.stringify(normalized.config)));
  assert.deepEqual(twice.config.voice, normalized.config.voice);
});

test('ConfigManager persists Piper Tugão prosody tuning fields and uses 1.15 initial speed default without inventing legacy keys', () => {
  const tmpRoot = createTempDir('jarvis-cfg-piper-');
  try {
    const cleanMgr = new ConfigManager({ dataRoot: tmpRoot, platform: 'win32' });
    assert.equal(cleanMgr.getConfig().voice.rate, 1.15);

    cleanMgr.updateUserPreferences(
      {
        voice: {
          ...cleanMgr.getConfig().voice,
          ttsEngine: 'piper',
          ttsModelId: 'piper-pt-pt-tugao-medium',
          ttsVolume: 0.85,
          piperNoiseScale: 0.6,
          piperNoiseWidth: 0.75,
          piperSentenceSilence: 0.25,
        },
      },
      [
        'voice.ttsEngine',
        'voice.ttsModelId',
        'voice.ttsVolume',
        'voice.piperNoiseScale',
        'voice.piperNoiseWidth',
        'voice.piperSentenceSilence',
      ]
    );

    const reloadedMgr = new ConfigManager({ dataRoot: tmpRoot, platform: 'win32' });
    const v = reloadedMgr.getConfig().voice;
    assert.equal(v.rate, 1.15);
    assert.equal(v.ttsVolume, 0.85);
    assert.equal(v.piperNoiseScale, 0.6);
    assert.equal(v.piperNoiseWidth, 0.75);
    assert.equal(v.piperSentenceSilence, 0.25);

    const clamped = migrateConfig({
      schemaVersion: 2,
      language: 'pt-PT',
      voice: {
        ttsVolume: 5,
        piperNoiseScale: 0.01,
        piperNoiseWidth: 9,
        piperSentenceSilence: -2,
      },
    });
    assert.equal(clamped.config.voice.ttsVolume, 1.0);
    assert.equal(clamped.config.voice.piperNoiseScale, 0.1);
    assert.equal(clamped.config.voice.piperNoiseWidth, 1.5);
    assert.equal(clamped.config.voice.piperSentenceSilence, 0.0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('ConfigManager v3 persists Voice Studio settings cleanly without inventing keys on legacy v2 configs', () => {
  const tmpRoot = createTempDir('jarvis-cfg-studio-');
  try {
    // Legacy v2 config without Voice Studio keys must migrate cleanly without inventing keys
    const legacyV2 = migrateConfig({
      schemaVersion: 2,
      language: 'pt-PT',
      voice: {
        wakeWord: 'Jarvis',
        ttsEngine: 'piper',
        ttsModelId: 'piper-pt-pt-tugao-medium',
      },
    });
    assert.equal(legacyV2.config.schemaVersion, 3);
    assert.equal(Object.prototype.hasOwnProperty.call(legacyV2.config.voice, 'voiceStudio'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(legacyV2.config.voice, 'activeVoiceProfileId'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(legacyV2.config.voice, 'piperSpeakerId'), false);

    const mgr = new ConfigManager({ dataRoot: tmpRoot, platform: 'win32' });
    mgr.updateUserPreferences(
      {
        voice: {
          ...mgr.getConfig().voice,
          ttsEngine: 'piper',
          ttsModelId: 'piper-pt-pt-tugao-medium',
          piperSpeakerId: 2,
          activeVoiceProfileId: 'preset-radio',
          voiceStudio: {
            enabled: true,
            effectPreset: 'radio',
            normalizePeak: true,
            vocalIdentityEnabled: true,
            pitchSemitones: -1.5,
            formantShiftSemitones: -1,
            voiceDepth: 0.4,
            vocalBrightness: 2,
            vocalWarmth: 0.3,
            vocalPresence: 0.5,
            vocalClarity: 0.4,
            eqEnabled: true,
            lowGainDb: 0,
            highGainDb: 0,
            bassGainDb: 2,
            lowMidGainDb: -2,
            midGainDb: 1,
            highMidGainDb: 4,
            trebleGainDb: 2,
            presenceDb: 3.5,
            brightnessDb: 2,
            warmthDb: 1.5,
            highPassEnabled: true,
            highPassHz: 180,
            lowPassEnabled: true,
            lowPassHz: 5200,
            noiseEnabled: false,
            noiseType: 'pink',
            noiseMix: 0.04,
            reverbEnabled: false,
            reverbMix: 0.2,
            roomSize: 0.4,
            echoEnabled: false,
            echoMix: 0.2,
            echoDelayMs: 180,
            echoFeedback: 0.25,
            distortionEnabled: false,
            distortionAmount: 0,
            saturationEnabled: true,
            saturationAmount: 0.35,
            compressionEnabled: true,
            compressionAmount: 0.7,
            limiterEnabled: true,
            roboticEnabled: false,
            roboticAmount: 0,
            stereoWidthEnabled: false,
            stereoWidth: 1,
            dryWet: 1,
            volume: 1.1,
            dynamicRange: 0.45,
            attackMs: 8,
            releaseMs: 100,
            loudnessDb: 2,
            pauseBeforeMs: 50,
            pauseAfterMs: 100,
            interSentencePauseMs: 0,
          },
        },
      },
      ['voice.piperSpeakerId', 'voice.activeVoiceProfileId', 'voice.voiceStudio']
    );

    const reloaded = new ConfigManager({ dataRoot: tmpRoot, platform: 'win32' });
    const v = reloaded.getConfig().voice;
    assert.equal(v.piperSpeakerId, 2);
    assert.equal(v.activeVoiceProfileId, 'preset-radio');
    assert.equal(v.voiceStudio?.enabled, true);
    assert.equal(v.voiceStudio?.highPassHz, 180);
    assert.equal(v.voiceStudio?.formantShiftSemitones, -1);
    assert.equal(v.voiceStudio?.volume, 1.1);

    // Double-migration idempotence
    const twice = migrateConfig(JSON.parse(JSON.stringify(reloaded.getConfig())));
    assert.deepEqual(twice.config.voice, v);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});


