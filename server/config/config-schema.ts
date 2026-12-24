export const CONFIG_SCHEMA_VERSION = 2;

export type SettingSourceStatus = 'detected' | 'user' | 'default' | 'unavailable';

export type ConfigLayerName =
  | 'appDefaults'
  | 'osDefaults'
  | 'installConfig'
  | 'userPreferences'
  | 'deviceConfig'
  | 'runtimeState';

export type SupportedLanguage = 'pt-PT' | 'en-GB' | 'en-US' | 'es-ES' | 'fr-FR';

export type MeasurementSystem = 'metric' | 'imperial';

export interface ResolvedSetting<T = unknown> {
  key: string;
  value: T;
  source: SettingSourceStatus;
  layer: ConfigLayerName;
  reason?: string;
}

export interface DeviceSpecificConfig {
  deviceId: string;
  category: 'printer' | 'companion' | 'runtime' | 'custom';
  label: string;
  protocol?: string;
  enabled: boolean;
  settings: Record<string, string | number | boolean | null>;
  updatedAt: string;
}

export interface JarvisConfig {
  schemaVersion: number;
  installationId: string;
  profileName: string;
  onboardingCompleted: boolean;
  onboardingCompletedAt: string | null;
  language: SupportedLanguage;
  region: {
    locale: string;
    timezone: string;
    measurementSystem: MeasurementSystem;
    dateFormat: 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY';
  };
  system: {
    osLabel: string;
    customDataDir: string | null;
    performanceProfile: 'balanced' | 'focus' | 'gaming' | 'eco';
    backupRetentionCount: number;
    telemetryRetentionDays: number;
  };
  ai: {
    preferLocal: boolean;
    hardwareAwareRouting: boolean;
    cloudEnabled: boolean;
    requireSensitiveConsent: boolean;
    explainSelection: boolean;
    ollamaUrl: string;
    nvidiaBaseUrl?: string;
    activeLocalModelId: string;
    activeCloudModelId: string;
    selectionMode?: 'auto' | 'manual';
    manualModelId?: string | null;
    manualProvider?: 'ollama' | 'cloud' | 'openrouter' | 'nvidia' | 'gemini' | null;
    ollamaKeepAlive?: string;
    defaultContextWindow?: number;
    fallbackPolicy: 'local-only' | 'local-then-cloud' | 'cloud-only';
  };
  voice: {
    language: 'pt-PT' | 'en-GB';
    wakeWord: string;
    continuousListening: boolean;
    pushToTalkKey: string;
    voiceName: string;
    rate: number;
    pitch: number;
    spokenConfirmations: boolean;
    remoteMicEnabled: boolean;
    micKilled: boolean;
  };
  network: {
    bindHost: string;
    port: number;
    allowLanCompanion: boolean;
    preferredNetworkMode: 'local-wifi' | 'wireguard-tailscale' | 'usb-diagnostic';
  };
  permissions: {
    defaultLevel: 0 | 1 | 2 | 3;
    requireConfirmForPrinterWrites: boolean;
    lanDiscoveryAuthorized: boolean;
    externalIntegrationsAuthorized: boolean;
  };
  integrations: {
    searxngUrl: string;
    telemetryEnabled: boolean;
  };
  browser?: {
    homeUrl: string;
    searchEngineUrl: string;
    persistSession: boolean;
  };
  research?: {
    autoResearchEnabled: boolean;
    maxSources: number;
    fallbackEnabled: boolean;
    allowBrowserFallback: boolean;
  };
  devices: Record<string, DeviceSpecificConfig>;
  userOverrides: string[];
  updatedAt: string;
}

export interface SanitizedConfigExport {
  exportedAt: string;
  schemaVersion: number;
  format: 'jarvis-config-export-v2';
  config: Omit<JarvisConfig, 'installationId'> & { installationId?: never };
  note: string;
}

export const ALLOWED_LANGUAGES: ReadonlyArray<SupportedLanguage> = [
  'pt-PT',
  'en-GB',
  'en-US',
  'es-ES',
  'fr-FR',
];

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function sanitizePort(value: unknown, fallback = 3000): number {
  const num = Number(value);
  if (Number.isInteger(num) && num >= 1 && num <= 65535) return num;
  return fallback;
}

export function sanitizeUrl(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed.replace(/\/+$/, '');
    }
  } catch {
    // invalid URL
  }
  return fallback;
}
