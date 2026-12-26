import type { PrinterProviderId } from './types';

export type SettingSourceStatus = 'detected' | 'user' | 'default' | 'unavailable';

export type SupportedLanguage = 'pt-PT' | 'en-GB' | 'en-US' | 'es-ES' | 'fr-FR';

export type AccelerationBackend =
  | 'cuda'
  | 'directml'
  | 'rocm'
  | 'metal'
  | 'openvino'
  | 'vulkan'
  | 'cpu';

export interface ClientHardwareReport {
  detectedAt: string;
  os: {
    platform: string;
    release: string;
    label: string;
    hostname: string;
  };
  cpu: {
    model: string;
    architecture: string;
    logicalCores: number;
  };
  memory: {
    totalGb: number;
    availableGb: number;
    usedGb: number;
    usagePct: number;
    tier: 'low' | 'medium' | 'high';
  };
  gpu: {
    vendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'virtual' | 'unknown';
    model: string;
    vramGb: number;
    vramUsedGb?: number | null;
    vramFreeGb?: number | null;
    vramMeasured?: boolean;
    dedicated: boolean;
    driverVersion: string | null;
    backends: AccelerationBackend[];
    detectionStatus: 'detected' | 'unavailable';
    note: string;
  };
  disk: {
    path: string;
    totalGb: number;
    usedGb: number;
    freeGb: number;
    usagePct: number;
    available: boolean;
  };
  aiRecommendation: {
    tier: 'high' | 'medium' | 'compact' | 'minimal';
    preferredBackend: AccelerationBackend;
    maxLocalModelSizeB: number;
    recommendedLocalModels: Array<{
      id: string;
      label: string;
      vramRequiredGb: number;
      ramRequiredGb: number;
      reason: string;
    }>;
    summary: string;
    warnings: string[];
  };
}

export interface ClientSoftwareReport {
  detectedAt: string;
  nodeVersion: string;
  ollama: {
    endpoint: string;
    binaryInstalled: boolean;
    binaryPath: string | null;
    serviceRunning: boolean;
    status: 'running' | 'installed_stopped' | 'not_installed' | 'unreachable';
    version: string | null;
    models: Array<{
      id: string;
      name: string;
      sizeGb: number;
      family: string | null;
      parameterSize: string | null;
      quantization: string | null;
      modifiedAt: string | null;
    }>;
    error: string | null;
    guidance: string;
  };
  voice: {
    speechSynthesisSupportedInRenderer: boolean;
    speechRecognitionNote: string;
    osTtsEngines: Array<{ id: string; label: string; available: boolean }>;
  };
  cloudProviders: {
    geminiApiKeyConfigured: boolean;
  };
  optionalRuntimes: Array<{
    id: string;
    label: string;
    available: boolean;
    detail: string;
  }>;
}

export interface ClientConfigSnapshot {
  config: {
    schemaVersion: number;
    installationId: string;
    profileName: string;
    onboardingCompleted: boolean;
    onboardingCompletedAt: string | null;
    language: SupportedLanguage;
    region: {
      locale: string;
      timezone: string;
      measurementSystem: 'metric' | 'imperial';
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
      allowBrowserFallback: boolean;
    };
    userOverrides: string[];
    updatedAt: string;
  };
  storage: {
    root: string;
    source?: 'portable' | 'env' | 'os-user-data' | 'workspace-dev' | 'custom';
    configDir: string;
    databaseDir: string;
    memoryDir: string;
    backupsDir: string;
    logsDir: string;
    cacheDir: string;
    modelsDir: string;
    devicesDir: string;
  };
  hardware: ClientHardwareReport | null;
  software: ClientSoftwareReport | null;
  sources: Record<
    string,
    {
      key: string;
      value: unknown;
      source: SettingSourceStatus;
      layer: string;
      reason?: string;
    }
  >;
  migrationWarnings: string[];
  recoveryEvent: {
    recoveredAt: string;
    reason: string;
    backupPath: string | null;
  } | null;
  secrets: Array<{
    key: string;
    configured: boolean;
    hint: string | null;
    updatedAt: string | null;
  }>;
  networkRuntime?: {
    effectiveHost: string;
    effectivePort: number;
    scope: 'loopback' | 'lan';
    source: 'default' | 'config' | 'env' | 'fallback';
    lanEnabled: boolean;
    warning: string | null;
  };
}

export interface AuthPrincipalInfo {
  id: string;
  kind: 'owner' | 'desktop' | 'device';
  deviceId: string | null;
  label: string;
  fingerprint: string;
  expiresAt: string;
}

export interface AuthStatusInfo {
  authenticated: boolean;
  setupRequired: boolean;
  setupAllowed?: boolean;
  storeHealthy?: boolean;
  storeStatus?: 'ok' | 'missing' | 'corrupt' | 'unreadable' | 'dpapi_unavailable';
  authMode: 'env-password' | 'local-passphrase' | 'setup-required' | 'store-error';
  principal: AuthPrincipalInfo | null;
  bindScope: 'loopback' | 'lan';
  effectiveHost: string;
  effectivePort: number;
  lanCompanionEnabled: boolean;
  bindWarning: string | null;
}

export interface PrinterProtocolInfo {
  id: PrinterProviderId;
  label: string;
  description: string;
  status: 'implemented' | 'unsupported';
  defaultHttpPort: number;
  defaultWsPort: number;
  supportsApiKey: boolean;
  requiresEncryptionWarning: boolean;
  documentationNote: string;
}
