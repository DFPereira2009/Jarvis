import crypto from 'node:crypto';
import { formatOperatingSystemLabel } from '../system/environment';
import { CONFIG_SCHEMA_VERSION, type JarvisConfig } from './config-schema';

export function getApplicationDefaults(): JarvisConfig {
  const systemTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    installationId: `inst-${crypto.randomUUID().slice(0, 12)}`,
    profileName: 'Default Profile',
    onboardingCompleted: false,
    onboardingCompletedAt: null,
    language: 'en-GB',
    region: {
      locale: 'en-GB',
      timezone: systemTz,
      measurementSystem: 'metric',
      dateFormat: 'DD/MM/YYYY',
    },
    system: {
      osLabel: 'Detecting OS…',
      customDataDir: null,
      performanceProfile: 'balanced',
      backupRetentionCount: 3,
      telemetryRetentionDays: 30,
    },
    ai: {
      preferLocal: true,
      hardwareAwareRouting: true,
      cloudEnabled: false,
      requireSensitiveConsent: true,
      explainSelection: true,
      ollamaUrl: 'http://127.0.0.1:11434',
      activeLocalModelId: '',
      activeCloudModelId: 'gemini-2.5-flash',
      fallbackPolicy: 'local-then-cloud',
    },
    voice: {
      language: 'en-GB',
      wakeWord: 'Hey Jarvis',
      continuousListening: false,
      pushToTalkKey: 'Ctrl+Shift+J',
      voiceName: 'Auto (System Default)',
      rate: 1.15,
      pitch: 1.0,
      spokenConfirmations: true,
      remoteMicEnabled: true,
      micKilled: false,
    },
    network: {
      bindHost: '127.0.0.1',
      port: 3000,
      allowLanCompanion: false,
      preferredNetworkMode: 'local-wifi',
    },
    permissions: {
      defaultLevel: 1,
      requireConfirmForPrinterWrites: true,
      lanDiscoveryAuthorized: false,
      externalIntegrationsAuthorized: false,
    },
    integrations: {
      searxngUrl: '',
      telemetryEnabled: false,
    },
    browser: {
      homeUrl: 'https://duckduckgo.com',
      searchEngineUrl: 'https://duckduckgo.com/?q={query}',
      persistSession: true,
      contextSharingDefault: 'ask',
      maxContextChars: 12000,
      autoRefreshLocal: false,
    },
    research: {
      autoResearchEnabled: true,
      maxSources: 4,
      fallbackEnabled: true,
      allowBrowserFallback: false,
    },
    devices: {},
    userOverrides: [],
    updatedAt: new Date().toISOString(),
  };
}

export function getOsDefaults(
  platform: NodeJS.Platform = process.platform,
  release?: string
): Partial<JarvisConfig> {
  const osLabel = formatOperatingSystemLabel(platform, release);
  if (platform === 'win32') {
    return {
      system: {
        osLabel,
        customDataDir: null,
        performanceProfile: 'balanced',
        backupRetentionCount: 3,
        telemetryRetentionDays: 30,
      },
      voice: {
        language: 'en-GB',
        wakeWord: 'Hey Jarvis',
        continuousListening: false,
        pushToTalkKey: 'Ctrl+Shift+J',
        voiceName: 'Auto (Windows SAPI)',
        rate: 1.15,
        pitch: 1.0,
        spokenConfirmations: true,
        remoteMicEnabled: true,
        micKilled: false,
      },
    };
  }
  if (platform === 'darwin') {
    return {
      system: {
        osLabel,
        customDataDir: null,
        performanceProfile: 'balanced',
        backupRetentionCount: 3,
        telemetryRetentionDays: 30,
      },
      voice: {
        language: 'en-GB',
        wakeWord: 'Hey Jarvis',
        continuousListening: false,
        pushToTalkKey: 'Cmd+Shift+J',
        voiceName: 'Auto (macOS Speech)',
        rate: 1.15,
        pitch: 1.0,
        spokenConfirmations: true,
        remoteMicEnabled: true,
        micKilled: false,
      },
    };
  }
  return {
    system: {
      osLabel,
      customDataDir: null,
      performanceProfile: 'balanced',
      backupRetentionCount: 3,
      telemetryRetentionDays: 30,
    },
    voice: {
      language: 'en-GB',
      wakeWord: 'Hey Jarvis',
      continuousListening: false,
      pushToTalkKey: 'Ctrl+Shift+J',
      voiceName: 'Auto (System Default)',
      rate: 1.15,
      pitch: 1.0,
      spokenConfirmations: true,
      remoteMicEnabled: true,
      micKilled: false,
    },
  };
}
