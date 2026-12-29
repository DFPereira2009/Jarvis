import type { VoiceAudioProcessingConfig } from '../../src/shared/voiceAudioDsp';

export const CONFIG_SCHEMA_VERSION = 3;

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
    ollamaThinkMode?: 'off' | 'auto' | 'on';
    ollamaInitialTimeoutMs?: number;
    ollamaStallTimeoutMs?: number;
    ollamaDiagnosticsTimeoutMs?: number;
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
    sttEngine?: 'web-speech' | 'whisper-cpp' | 'sherpa-onnx';
    sttModelId?: string;
    sttLanguageMode?: 'manual' | 'auto';
    sttQuality?: 'fast' | 'balanced' | 'accurate';
    sttDeviceId?: string;
    ttsEngine?: 'web-speech' | 'piper' | 'chatterbox-local' | 'espeak';
    ttsModelId?: string;
    ttsExpressiveness?: number;
    sttUseCpuFallback?: boolean;
    ttsUseCpuFallback?: boolean;
    chatterboxEndpoint?: string;
    voiceCloningConsent?: boolean;
    persistTranscripts?: boolean;
    ttsVolume?: number;
    piperNoiseScale?: number;
    piperNoiseWidth?: number;
    piperSentenceSilence?: number;
    piperSpeakerId?: number | null;
    activeVoiceProfileId?: string | null;
    voiceStudio?: VoiceAudioProcessingConfig;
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
    contextSharingDefault?: 'ask' | 'off' | 'session_local';
    maxContextChars?: number;
    autoRefreshLocal?: boolean;
  };
  research?: {
    autoResearchEnabled: boolean;
    maxSources: number;
    fallbackEnabled: boolean;
    /**
     * Reserved/deprecated compatibility field. The integrated Electron browser is
     * strictly user-controlled (manual page-context attachment only) and does NOT
     * perform autonomous browsing or search fallback.
     */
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

const BLOCKED_SEARCH_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.aws.internal',
  'metadata',
  'ip6-localhost',
  'ip6-loopback',
]);

function isPrivateIpv4Host(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function isBlockedSearchHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) return true;
  if (BLOCKED_SEARCH_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return isPrivateIpv4Host(host);
  if (host.includes(':')) {
    const ip = host.split('%')[0];
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:') || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb') || ip.startsWith('ff') || ip.startsWith('64:ff9b:') || ip.startsWith('2002:') || ip.startsWith('2001:db8:') || ip.startsWith('2001:0db8:')) {
      return true;
    }
    return false;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  if (!host.includes('.')) return true;
  return false;
}

export function validateBrowserSearchTemplate(rawTemplate: unknown): { ok: true; urlTemplate: string } | { ok: false; error: string } {
  if (typeof rawTemplate !== 'string') {
    return { ok: false, error: 'Search engine URL template must be a string.' };
  }
  if (/[\u0000-\u001F\u007F]/.test(rawTemplate)) {
    return { ok: false, error: 'Search engine URL template must not contain control characters.' };
  }
  const trimmed = rawTemplate.trim();
  if (!trimmed) return { ok: false, error: 'Search engine URL template cannot be empty.' };
  if (trimmed.length > 500) return { ok: false, error: 'Search engine URL template must be 500 characters or fewer.' };
  if (!trimmed.includes('{query}')) return { ok: false, error: 'Search engine URL template must contain {query}.' };

  const schemeSep = trimmed.indexOf('://');
  if (schemeSep === -1) return { ok: false, error: 'Search engine URL template must start with http:// or https://.' };
  const rawScheme = trimmed.slice(0, schemeSep + 1).toLowerCase();
  if (rawScheme.includes('{query}') || (rawScheme !== 'http:' && rawScheme !== 'https:')) {
    return { ok: false, error: 'Only http:// and https:// search engine URL templates are allowed.' };
  }
  const afterScheme = trimmed.slice(schemeSep + 3);
  const authorityEndIdx = afterScheme.search(/[/?#]/);
  const rawAuthority = authorityEndIdx === -1 ? afterScheme : afterScheme.slice(0, authorityEndIdx);
  if (rawAuthority.includes('@')) {
    return { ok: false, error: 'Search engine URL templates with embedded credentials are blocked.' };
  }
  if (rawAuthority.includes('{query}')) {
    return { ok: false, error: '{query} is only allowed in the URL path or query string.' };
  }

  const sentinel = 'JARVISQUERYTOKEN';
  const substituted = trimmed.replace(/\{query\}/g, () => sentinel);
  let parsed: URL;
  try {
    parsed = new URL(substituted);
  } catch {
    return { ok: false, error: 'Invalid search engine URL template format.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// search engine URL templates are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Search engine URL templates with embedded credentials are blocked.' };
  }
  if (parsed.hostname.toLowerCase().includes(sentinel.toLowerCase()) || parsed.port.includes(sentinel) || parsed.hash.includes(sentinel)) {
    return { ok: false, error: '{query} is only allowed in the URL path or query string.' };
  }
  if (!parsed.pathname.includes(sentinel) && !parsed.search.includes(sentinel)) {
    return { ok: false, error: '{query} must appear in the URL path or query string.' };
  }
  if (isBlockedSearchHostname(parsed.hostname)) {
    return { ok: false, error: `Blocked local or private hostname "${parsed.hostname}".` };
  }
  return { ok: true, urlTemplate: trimmed };
}
