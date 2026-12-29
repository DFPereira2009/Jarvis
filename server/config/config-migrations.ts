import {
  sanitizeAudioProcessingConfig,
  type VoiceAudioProcessingConfig,
} from '../../src/shared/voiceAudioDsp';
import {
  getCuratedVoiceModel,
  getDefaultSttModelForEngine,
  getDefaultTtsModelForLanguage,
  validateLocalLoopbackUrl,
  validateVoiceModelForEngine,
  validateVoiceModelId,
} from '../../src/shared/voiceCatalog';
import { validateVoiceProfileId } from '../../src/shared/voiceProfiles';
import {
  ALLOWED_LANGUAGES,
  CONFIG_SCHEMA_VERSION,
  isPlainObject,
  sanitizePort,
  sanitizeUrl,
  validateBrowserSearchTemplate,
  type DeviceSpecificConfig,
  type JarvisConfig,
  type SupportedLanguage,
} from './config-schema';
import { getApplicationDefaults } from './defaults';

export interface ConfigMigrationResult {
  config: JarvisConfig;
  migratedFrom: number;
  migrated: boolean;
  warnings: string[];
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeLanguage(value: unknown, fallback: SupportedLanguage): SupportedLanguage {
  if (typeof value === 'string' && ALLOWED_LANGUAGES.includes(value as SupportedLanguage)) {
    return value as SupportedLanguage;
  }
  return fallback;
}

export function migrateConfig(raw: unknown): ConfigMigrationResult {
  const base = getApplicationDefaults();
  const warnings: string[] = [];

  if (!isPlainObject(raw)) {
    warnings.push('Configuration payload was invalid or empty; initialized clean defaults.');
    return {
      config: base,
      migratedFrom: 0,
      migrated: true,
      warnings,
    };
  }

  const rawVersion = Number(raw.schemaVersion ?? 0);
  const migratedFrom = Number.isInteger(rawVersion) && rawVersion >= 0 ? rawVersion : 0;

  // Support v0 legacy flat/partial shapes (e.g. imported from legacy openjarvis-store settings)
  const rawAi = isPlainObject(raw.ai)
    ? raw.ai
    : isPlainObject(raw.routingConfig)
      ? raw.routingConfig
      : {};
  const rawVoice = isPlainObject(raw.voice)
    ? raw.voice
    : isPlainObject(raw.voiceSettings)
      ? raw.voiceSettings
      : {};
  const rawRegion = isPlainObject(raw.region) ? raw.region : {};
  const rawSystem = isPlainObject(raw.system) ? raw.system : {};
  const rawNetwork = isPlainObject(raw.network) ? raw.network : {};
  const rawPermissions = isPlainObject(raw.permissions) ? raw.permissions : {};
  const rawIntegrations = isPlainObject(raw.integrations) ? raw.integrations : {};
  const rawBrowser = isPlainObject(raw.browser) ? raw.browser : {};
  const rawResearch = isPlainObject(raw.research) ? raw.research : {};
  const rawDevices = isPlainObject(raw.devices) ? raw.devices : {};

  // Strip deprecated developer-specific model defaults if present unmodified from legacy v0/v1
  let activeLocalModelId = typeof rawAi.activeLocalModelId === 'string' ? rawAi.activeLocalModelId.trim() : '';
  if (migratedFrom < 2 && activeLocalModelId === 'qwen2.5:7b-instruct-q4_K_M' && !raw.onboardingCompleted) {
    activeLocalModelId = '';
    warnings.push('Cleared legacy hardcoded local model default so hardware detection can choose an eligible model.');
  }

  const language = normalizeLanguage(raw.language ?? rawVoice.language, base.language);
  const voiceLang: 'pt-PT' | 'en-GB' = language === 'pt-PT' ? 'pt-PT' : 'en-GB';

  const devices: Record<string, DeviceSpecificConfig> = {};
  for (const [id, entry] of Object.entries(rawDevices)) {
    if (!isPlainObject(entry)) continue;
    const category =
      entry.category === 'printer' ||
      entry.category === 'companion' ||
      entry.category === 'runtime' ||
      entry.category === 'custom'
        ? entry.category
        : 'custom';
    const settings: Record<string, string | number | boolean | null> = {};
    if (isPlainObject(entry.settings)) {
      for (const [k, v] of Object.entries(entry.settings)) {
        // Never retain raw secrets inside config device settings
        if (/(api_?key|token|secret|password)/i.test(k)) continue;
        if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          settings[k] = v;
        }
      }
    }
    devices[id] = {
      deviceId: asString(entry.deviceId, id),
      category,
      label: asString(entry.label, id),
      protocol: typeof entry.protocol === 'string' ? entry.protocol : undefined,
      enabled: asBool(entry.enabled, true),
      settings,
      updatedAt: asString(entry.updatedAt, new Date().toISOString()),
    };
  }

  const perfRaw = rawSystem.performanceProfile;
  const performanceProfile =
    perfRaw === 'balanced' || perfRaw === 'focus' || perfRaw === 'gaming' || perfRaw === 'eco'
      ? perfRaw
      : base.system.performanceProfile;

  const fallbackPolicyRaw = rawAi.fallbackPolicy;
  const fallbackPolicy =
    fallbackPolicyRaw === 'local-only' ||
    fallbackPolicyRaw === 'local-then-cloud' ||
    fallbackPolicyRaw === 'cloud-only'
      ? fallbackPolicyRaw
      : base.ai.fallbackPolicy;

  const networkModeRaw = rawNetwork.preferredNetworkMode;
  const preferredNetworkMode =
    networkModeRaw === 'local-wifi' ||
    networkModeRaw === 'wireguard-tailscale' ||
    networkModeRaw === 'usb-diagnostic'
      ? networkModeRaw
      : base.network.preferredNetworkMode;

  const defaultLevelRaw = Number(rawPermissions.defaultLevel);
  const defaultLevel: 0 | 1 | 2 | 3 =
    defaultLevelRaw === 0 || defaultLevelRaw === 1 || defaultLevelRaw === 2 || defaultLevelRaw === 3
      ? defaultLevelRaw
      : base.permissions.defaultLevel;

  const migrated: JarvisConfig = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    installationId: asString(raw.installationId, base.installationId),
    profileName: asString(raw.profileName, base.profileName),
    onboardingCompleted: asBool(raw.onboardingCompleted, false),
    onboardingCompletedAt:
      typeof raw.onboardingCompletedAt === 'string' ? raw.onboardingCompletedAt : null,
    language,
    region: {
      locale: asString(rawRegion.locale, language),
      timezone: asString(rawRegion.timezone, base.region.timezone),
      measurementSystem:
        rawRegion.measurementSystem === 'imperial' ? 'imperial' : 'metric',
      dateFormat:
        rawRegion.dateFormat === 'YYYY-MM-DD' ||
        rawRegion.dateFormat === 'DD/MM/YYYY' ||
        rawRegion.dateFormat === 'MM/DD/YYYY'
          ? rawRegion.dateFormat
          : language === 'en-US'
            ? 'MM/DD/YYYY'
            : 'DD/MM/YYYY',
    },
    system: {
      osLabel: asString(rawSystem.osLabel, base.system.osLabel),
      customDataDir:
        typeof rawSystem.customDataDir === 'string' && rawSystem.customDataDir.trim()
          ? rawSystem.customDataDir.trim()
          : null,
      performanceProfile,
      backupRetentionCount: asNumber(
        rawSystem.backupRetentionCount,
        base.system.backupRetentionCount,
        1,
        50
      ),
      telemetryRetentionDays: asNumber(
        rawSystem.telemetryRetentionDays,
        base.system.telemetryRetentionDays,
        1,
        365
      ),
    },
    ai: {
      preferLocal: asBool(rawAi.preferLocal, base.ai.preferLocal),
      hardwareAwareRouting: asBool(rawAi.hardwareAwareRouting, base.ai.hardwareAwareRouting),
      cloudEnabled: asBool(rawAi.cloudEnabled, base.ai.cloudEnabled),
      requireSensitiveConsent: asBool(
        rawAi.requireSensitiveConsent,
        base.ai.requireSensitiveConsent
      ),
      explainSelection: asBool(rawAi.explainSelection, base.ai.explainSelection),
      ollamaUrl: sanitizeUrl(rawAi.ollamaUrl, base.ai.ollamaUrl) || base.ai.ollamaUrl,
      ...(typeof rawAi.nvidiaBaseUrl === 'string' && rawAi.nvidiaBaseUrl.trim()
        ? { nvidiaBaseUrl: sanitizeUrl(rawAi.nvidiaBaseUrl, '') || undefined }
        : {}),
      activeLocalModelId,
      activeCloudModelId: asString(rawAi.activeCloudModelId, base.ai.activeCloudModelId),
      ...(rawAi.selectionMode === 'auto' || rawAi.selectionMode === 'manual'
        ? { selectionMode: rawAi.selectionMode }
        : {}),
      ...(rawAi.manualModelId === null || typeof rawAi.manualModelId === 'string'
        ? { manualModelId: rawAi.manualModelId }
        : {}),
      ...(rawAi.manualProvider === null ||
      rawAi.manualProvider === 'ollama' ||
      rawAi.manualProvider === 'cloud' ||
      rawAi.manualProvider === 'openrouter' ||
      rawAi.manualProvider === 'nvidia' ||
      rawAi.manualProvider === 'gemini'
        ? { manualProvider: rawAi.manualProvider }
        : {}),
      ...(typeof rawAi.ollamaKeepAlive === 'string' && rawAi.ollamaKeepAlive.trim()
        ? { ollamaKeepAlive: rawAi.ollamaKeepAlive.trim() }
        : {}),
      ...(typeof rawAi.defaultContextWindow === 'number' && Number.isFinite(rawAi.defaultContextWindow)
        ? { defaultContextWindow: asNumber(rawAi.defaultContextWindow, 8192, 512, 1_048_576) }
        : {}),
      ...(rawAi.ollamaThinkMode === 'off' || rawAi.ollamaThinkMode === 'auto' || rawAi.ollamaThinkMode === 'on'
        ? { ollamaThinkMode: rawAi.ollamaThinkMode }
        : {}),
      ...(typeof rawAi.ollamaInitialTimeoutMs === 'number' && Number.isFinite(rawAi.ollamaInitialTimeoutMs)
        ? { ollamaInitialTimeoutMs: asNumber(rawAi.ollamaInitialTimeoutMs, 180_000, 10_000, 600_000) }
        : {}),
      ...(typeof rawAi.ollamaStallTimeoutMs === 'number' && Number.isFinite(rawAi.ollamaStallTimeoutMs)
        ? { ollamaStallTimeoutMs: asNumber(rawAi.ollamaStallTimeoutMs, 60_000, 5_000, 300_000) }
        : {}),
      ...(typeof rawAi.ollamaDiagnosticsTimeoutMs === 'number' && Number.isFinite(rawAi.ollamaDiagnosticsTimeoutMs)
        ? { ollamaDiagnosticsTimeoutMs: asNumber(rawAi.ollamaDiagnosticsTimeoutMs, 120_000, 10_000, 600_000) }
        : {}),
      fallbackPolicy,
    },
    voice: (() => {
      const migratedVoiceLang: 'pt-PT' | 'en-GB' =
        rawVoice.language === 'pt-PT' || rawVoice.language === 'en-GB'
          ? rawVoice.language
          : voiceLang;

      let sttEngine: 'web-speech' | 'whisper-cpp' | undefined;
      if (rawVoice.sttEngine !== undefined) {
        if (rawVoice.sttEngine === 'web-speech' || rawVoice.sttEngine === 'whisper-cpp') {
          sttEngine = rawVoice.sttEngine;
        } else if (rawVoice.sttEngine === 'sherpa-onnx') {
          sttEngine = 'web-speech';
          warnings.push('Normalized disabled voice.sttEngine "sherpa-onnx" to "web-speech".');
        } else {
          warnings.push('Ignored unsupported voice.sttEngine value during config migration.');
        }
      }

      let sttModelId: string | undefined;
      if (rawVoice.sttModelId !== undefined) {
        if (typeof rawVoice.sttModelId === 'string') {
          const trimmed = rawVoice.sttModelId.trim();
          if (trimmed === 'default' || trimmed === '') {
            if (sttEngine === 'whisper-cpp') {
              sttModelId = getDefaultSttModelForEngine('whisper-cpp');
              warnings.push('Normalized incompatible empty/default voice.sttModelId for whisper-cpp.');
            } else if (trimmed === 'default') {
              sttModelId = 'default';
            }
          } else {
            const idCheck = validateVoiceModelId(trimmed);
            const entry = idCheck.ok ? getCuratedVoiceModel(idCheck.modelId) : null;
            if (!idCheck.ok || !entry || entry.kind !== 'stt') {
              warnings.push(`Ignored invalid or unknown voice.sttModelId "${trimmed}".`);
              if (sttEngine) {
                sttModelId = getDefaultSttModelForEngine(sttEngine);
              }
            } else if (sttEngine && !validateVoiceModelForEngine(idCheck.modelId, sttEngine, 'stt').ok) {
              sttModelId = getDefaultSttModelForEngine(sttEngine);
              warnings.push(`Normalized incompatible voice.sttModelId "${idCheck.modelId}" for "${sttEngine}".`);
            } else {
              sttModelId = idCheck.modelId;
            }
          }
        } else {
          warnings.push('Ignored non-string voice.sttModelId during config migration.');
        }
      }

      let sttLanguageMode: 'manual' | 'auto' | undefined;
      if (rawVoice.sttLanguageMode !== undefined) {
        if (rawVoice.sttLanguageMode === 'manual' || rawVoice.sttLanguageMode === 'auto') {
          sttLanguageMode = rawVoice.sttLanguageMode;
        } else {
          warnings.push('Ignored invalid voice.sttLanguageMode during config migration.');
        }
      }

      let sttQuality: 'fast' | 'balanced' | 'accurate' | undefined;
      if (rawVoice.sttQuality !== undefined) {
        if (rawVoice.sttQuality === 'fast' || rawVoice.sttQuality === 'balanced' || rawVoice.sttQuality === 'accurate') {
          sttQuality = rawVoice.sttQuality;
        } else {
          warnings.push('Ignored invalid voice.sttQuality during config migration.');
        }
      }

      let sttDeviceId: string | undefined;
      if (rawVoice.sttDeviceId !== undefined) {
        if (typeof rawVoice.sttDeviceId === 'string' && !/[\u0000-\u001F\u007F]/.test(rawVoice.sttDeviceId)) {
          const trimmed = rawVoice.sttDeviceId.trim();
          if (trimmed.length <= 160) {
            sttDeviceId = trimmed;
          } else {
            warnings.push('Ignored oversized voice.sttDeviceId during config migration.');
          }
        } else {
          warnings.push('Ignored invalid voice.sttDeviceId during config migration.');
        }
      }

      let ttsEngine: 'web-speech' | 'piper' | 'chatterbox-local' | 'espeak' | undefined;
      if (rawVoice.ttsEngine !== undefined) {
        if (
          rawVoice.ttsEngine === 'web-speech' ||
          rawVoice.ttsEngine === 'piper' ||
          rawVoice.ttsEngine === 'chatterbox-local' ||
          rawVoice.ttsEngine === 'espeak'
        ) {
          ttsEngine = rawVoice.ttsEngine;
        } else {
          warnings.push('Ignored unsupported voice.ttsEngine value during config migration.');
        }
      }

      const defaultTtsModelForMigratedEngine = (engine: 'web-speech' | 'piper' | 'chatterbox-local' | 'espeak'): string => {
        if (engine === 'piper') return getDefaultTtsModelForLanguage(migratedVoiceLang);
        if (engine === 'chatterbox-local') return 'chatterbox-multilingual-local';
        return 'default';
      };

      let ttsModelId: string | undefined;
      if (rawVoice.ttsModelId !== undefined) {
        if (typeof rawVoice.ttsModelId === 'string') {
          const trimmed = rawVoice.ttsModelId.trim();
          if (trimmed === 'default' || trimmed === '') {
            if (ttsEngine === 'piper' || ttsEngine === 'chatterbox-local') {
              ttsModelId = defaultTtsModelForMigratedEngine(ttsEngine);
              warnings.push(`Normalized incompatible empty/default voice.ttsModelId for "${ttsEngine}".`);
            } else if (trimmed === 'default') {
              ttsModelId = 'default';
            }
          } else {
            const idCheck = validateVoiceModelId(trimmed);
            const entry = idCheck.ok ? getCuratedVoiceModel(idCheck.modelId) : null;
            if (!idCheck.ok || !entry || entry.kind !== 'tts') {
              warnings.push(`Ignored invalid or unknown voice.ttsModelId "${trimmed}".`);
              if (ttsEngine) {
                ttsModelId = defaultTtsModelForMigratedEngine(ttsEngine);
              }
            } else if (ttsEngine && !validateVoiceModelForEngine(idCheck.modelId, ttsEngine, 'tts').ok) {
              ttsModelId = defaultTtsModelForMigratedEngine(ttsEngine);
              warnings.push(`Normalized incompatible voice.ttsModelId "${idCheck.modelId}" for "${ttsEngine}".`);
            } else {
              ttsModelId = idCheck.modelId;
            }
          }
        } else {
          warnings.push('Ignored non-string voice.ttsModelId during config migration.');
        }
      }

      let ttsExpressiveness: number | undefined;
      if (rawVoice.ttsExpressiveness !== undefined) {
        if (typeof rawVoice.ttsExpressiveness === 'number' && Number.isFinite(rawVoice.ttsExpressiveness)) {
          ttsExpressiveness = Math.max(0.0, Math.min(1.0, rawVoice.ttsExpressiveness));
        } else {
          warnings.push('Ignored invalid voice.ttsExpressiveness during config migration.');
        }
      }

      let sttUseCpuFallback: boolean | undefined;
      if (rawVoice.sttUseCpuFallback !== undefined) {
        if (typeof rawVoice.sttUseCpuFallback === 'boolean') {
          sttUseCpuFallback = rawVoice.sttUseCpuFallback;
        } else {
          warnings.push('Ignored non-boolean voice.sttUseCpuFallback during config migration.');
        }
      }

      let ttsUseCpuFallback: boolean | undefined;
      if (rawVoice.ttsUseCpuFallback !== undefined) {
        if (typeof rawVoice.ttsUseCpuFallback === 'boolean') {
          ttsUseCpuFallback = rawVoice.ttsUseCpuFallback;
        } else {
          warnings.push('Ignored non-boolean voice.ttsUseCpuFallback during config migration.');
        }
      }

      let chatterboxEndpoint: string | undefined;
      if (rawVoice.chatterboxEndpoint !== undefined) {
        const cb = validateLocalLoopbackUrl(rawVoice.chatterboxEndpoint, { allowEmpty: true });
        if (cb.ok) {
          chatterboxEndpoint = cb.endpoint;
        } else {
          warnings.push(`Removed invalid voice.chatterboxEndpoint during config migration: ${cb.error}`);
        }
      }

      let voiceCloningConsent: boolean | undefined;
      if (rawVoice.voiceCloningConsent !== undefined) {
        if (typeof rawVoice.voiceCloningConsent === 'boolean') {
          voiceCloningConsent = rawVoice.voiceCloningConsent;
        } else {
          warnings.push('Ignored non-boolean voice.voiceCloningConsent during config migration.');
        }
      }

      let persistTranscripts: boolean | undefined;
      if (rawVoice.persistTranscripts !== undefined) {
        if (typeof rawVoice.persistTranscripts === 'boolean') {
          persistTranscripts = rawVoice.persistTranscripts;
        } else {
          warnings.push('Ignored non-boolean voice.persistTranscripts during config migration.');
        }
      }

      let ttsVolume: number | undefined;
      if (rawVoice.ttsVolume !== undefined) {
        if (typeof rawVoice.ttsVolume === 'number' && Number.isFinite(rawVoice.ttsVolume)) {
          ttsVolume = Math.max(0.0, Math.min(1.0, rawVoice.ttsVolume));
        } else {
          warnings.push('Ignored invalid voice.ttsVolume during config migration.');
        }
      }

      let piperNoiseScale: number | undefined;
      if (rawVoice.piperNoiseScale !== undefined) {
        if (typeof rawVoice.piperNoiseScale === 'number' && Number.isFinite(rawVoice.piperNoiseScale)) {
          piperNoiseScale = Math.max(0.1, Math.min(1.2, rawVoice.piperNoiseScale));
        } else {
          warnings.push('Ignored invalid voice.piperNoiseScale during config migration.');
        }
      }

      let piperNoiseWidth: number | undefined;
      if (rawVoice.piperNoiseWidth !== undefined) {
        if (typeof rawVoice.piperNoiseWidth === 'number' && Number.isFinite(rawVoice.piperNoiseWidth)) {
          piperNoiseWidth = Math.max(0.1, Math.min(1.5, rawVoice.piperNoiseWidth));
        } else {
          warnings.push('Ignored invalid voice.piperNoiseWidth during config migration.');
        }
      }

      let piperSentenceSilence: number | undefined;
      if (rawVoice.piperSentenceSilence !== undefined) {
        if (typeof rawVoice.piperSentenceSilence === 'number' && Number.isFinite(rawVoice.piperSentenceSilence)) {
          piperSentenceSilence = Math.max(0.0, Math.min(1.5, rawVoice.piperSentenceSilence));
        } else {
          warnings.push('Ignored invalid voice.piperSentenceSilence during config migration.');
        }
      }

      let piperSpeakerId: number | null | undefined;
      if (rawVoice.piperSpeakerId !== undefined) {
        if (rawVoice.piperSpeakerId === null || rawVoice.piperSpeakerId === '') {
          piperSpeakerId = null;
        } else if (
          typeof rawVoice.piperSpeakerId === 'number' &&
          Number.isInteger(rawVoice.piperSpeakerId) &&
          rawVoice.piperSpeakerId >= 0 &&
          rawVoice.piperSpeakerId < 10_000
        ) {
          piperSpeakerId = rawVoice.piperSpeakerId;
        } else {
          warnings.push('Ignored invalid voice.piperSpeakerId during config migration.');
        }
      }

      let activeVoiceProfileId: string | null | undefined;
      if (rawVoice.activeVoiceProfileId !== undefined) {
        if (rawVoice.activeVoiceProfileId === null || rawVoice.activeVoiceProfileId === '') {
          activeVoiceProfileId = null;
        } else {
          const pidCheck = validateVoiceProfileId(rawVoice.activeVoiceProfileId);
          if (pidCheck.ok) {
            activeVoiceProfileId = pidCheck.id;
          } else {
            warnings.push('Ignored invalid voice.activeVoiceProfileId during config migration.');
          }
        }
      }

      let voiceStudio: VoiceAudioProcessingConfig | undefined;
      if (rawVoice.voiceStudio !== undefined) {
        if (isPlainObject(rawVoice.voiceStudio)) {
          voiceStudio = sanitizeAudioProcessingConfig(
            rawVoice.voiceStudio as Partial<VoiceAudioProcessingConfig>
          );
        } else {
          warnings.push('Ignored invalid voice.voiceStudio during config migration.');
        }
      }

      return {
        language: migratedVoiceLang,
        wakeWord: asString(rawVoice.wakeWord, voiceLang === 'pt-PT' ? 'Olá, Jarvis' : 'Hey Jarvis'),
        continuousListening: asBool(rawVoice.continuousListening, base.voice.continuousListening),
        pushToTalkKey: asString(rawVoice.pushToTalkKey, base.voice.pushToTalkKey),
        voiceName: asString(rawVoice.voiceName, base.voice.voiceName),
        rate: asNumber(rawVoice.rate, base.voice.rate, 0.5, 2.0),
        pitch: asNumber(rawVoice.pitch, base.voice.pitch, 0.5, 2.0),
        spokenConfirmations: asBool(rawVoice.spokenConfirmations, base.voice.spokenConfirmations),
        remoteMicEnabled: asBool(rawVoice.remoteMicEnabled, base.voice.remoteMicEnabled),
        micKilled: asBool(rawVoice.micKilled, base.voice.micKilled),
        ...(sttEngine !== undefined ? { sttEngine } : {}),
        ...(sttModelId !== undefined ? { sttModelId } : {}),
        ...(sttLanguageMode !== undefined ? { sttLanguageMode } : {}),
        ...(sttQuality !== undefined ? { sttQuality } : {}),
        ...(sttDeviceId !== undefined ? { sttDeviceId } : {}),
        ...(ttsEngine !== undefined ? { ttsEngine } : {}),
        ...(ttsModelId !== undefined ? { ttsModelId } : {}),
        ...(ttsExpressiveness !== undefined ? { ttsExpressiveness } : {}),
        ...(sttUseCpuFallback !== undefined ? { sttUseCpuFallback } : {}),
        ...(ttsUseCpuFallback !== undefined ? { ttsUseCpuFallback } : {}),
        ...(chatterboxEndpoint !== undefined ? { chatterboxEndpoint } : {}),
        ...(voiceCloningConsent !== undefined ? { voiceCloningConsent } : {}),
        ...(persistTranscripts !== undefined ? { persistTranscripts } : {}),
        ...(ttsVolume !== undefined ? { ttsVolume } : {}),
        ...(piperNoiseScale !== undefined ? { piperNoiseScale } : {}),
        ...(piperNoiseWidth !== undefined ? { piperNoiseWidth } : {}),
        ...(piperSentenceSilence !== undefined ? { piperSentenceSilence } : {}),
        ...(piperSpeakerId !== undefined ? { piperSpeakerId } : {}),
        ...(activeVoiceProfileId !== undefined ? { activeVoiceProfileId } : {}),
        ...(voiceStudio !== undefined ? { voiceStudio } : {}),
      };
    })(),
    network: {
      bindHost: asString(rawNetwork.bindHost, base.network.bindHost),
      port: sanitizePort(rawNetwork.port, base.network.port),
      allowLanCompanion: asBool(rawNetwork.allowLanCompanion, base.network.allowLanCompanion),
      preferredNetworkMode,
    },
    permissions: {
      defaultLevel,
      requireConfirmForPrinterWrites: asBool(
        rawPermissions.requireConfirmForPrinterWrites,
        base.permissions.requireConfirmForPrinterWrites
      ),
      lanDiscoveryAuthorized: asBool(
        rawPermissions.lanDiscoveryAuthorized,
        base.permissions.lanDiscoveryAuthorized
      ),
      externalIntegrationsAuthorized: asBool(
        rawPermissions.externalIntegrationsAuthorized,
        base.permissions.externalIntegrationsAuthorized
      ),
    },
    integrations: {
      searxngUrl: sanitizeUrl(rawIntegrations.searxngUrl, ''),
      telemetryEnabled: asBool(rawIntegrations.telemetryEnabled, false),
    },
    browser: {
      homeUrl: sanitizeUrl(rawBrowser.homeUrl, base.browser?.homeUrl ?? 'https://duckduckgo.com') || 'https://duckduckgo.com',
      searchEngineUrl: (() => {
        const tplCheck = validateBrowserSearchTemplate(rawBrowser.searchEngineUrl);
        return tplCheck.ok
          ? tplCheck.urlTemplate
          : (base.browser?.searchEngineUrl ?? 'https://duckduckgo.com/?q={query}');
      })(),
      persistSession: asBool(rawBrowser.persistSession, base.browser?.persistSession ?? true),
      contextSharingDefault:
        rawBrowser.contextSharingDefault === 'ask' ||
        rawBrowser.contextSharingDefault === 'off' ||
        rawBrowser.contextSharingDefault === 'session_local'
          ? rawBrowser.contextSharingDefault
          : (base.browser?.contextSharingDefault ?? 'ask'),
      maxContextChars: asNumber(rawBrowser.maxContextChars, base.browser?.maxContextChars ?? 12000, 1000, 48000),
      autoRefreshLocal: asBool(rawBrowser.autoRefreshLocal, base.browser?.autoRefreshLocal ?? false),
    },
    research: {
      autoResearchEnabled: asBool(rawResearch.autoResearchEnabled, base.research?.autoResearchEnabled ?? true),
      maxSources: asNumber(rawResearch.maxSources, base.research?.maxSources ?? 4, 1, 8),
      fallbackEnabled: asBool(rawResearch.fallbackEnabled, base.research?.fallbackEnabled ?? true),
      allowBrowserFallback: asBool(rawResearch.allowBrowserFallback, base.research?.allowBrowserFallback ?? false),
    },
    devices,
    userOverrides: Array.isArray(raw.userOverrides)
      ? raw.userOverrides.filter((item): item is string => typeof item === 'string')
      : [],
    updatedAt: asString(raw.updatedAt, new Date().toISOString()),
  };

  if (migratedFrom > CONFIG_SCHEMA_VERSION) {
    warnings.push(
      `Configuration was saved with newer schema v${migratedFrom}; normalized to supported v${CONFIG_SCHEMA_VERSION}.`
    );
  }

  return {
    config: migrated,
    migratedFrom,
    migrated: migratedFrom !== CONFIG_SCHEMA_VERSION || warnings.length > 0,
    warnings,
  };
}
