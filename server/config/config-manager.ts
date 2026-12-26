import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ensureStorageDirectories,
  resolveStorageLayout,
  type StorageLayout,
} from '../system/environment';
import {
  detectSystemHardware,
  type DetectedHardwareReport,
} from '../system/hardware-detection';
import {
  detectSoftwareEnvironment,
  type DetectedSoftwareReport,
} from '../system/software-detection';
import { migrateConfig } from './config-migrations';
import {
  CONFIG_SCHEMA_VERSION,
  isPlainObject,
  type ConfigLayerName,
  type DeviceSpecificConfig,
  type JarvisConfig,
  type ResolvedSetting,
  type SanitizedConfigExport,
  type SettingSourceStatus,
} from './config-schema';
import { getApplicationDefaults, getOsDefaults } from './defaults';
import { SecretStore } from './secret-store';

export interface ConfigRecoveryEvent {
  recoveredAt: string;
  reason: string;
  backupPath: string | null;
}

export interface ConfigSnapshotPayload {
  config: JarvisConfig;
  storage: StorageLayout;
  hardware: DetectedHardwareReport | null;
  software: DetectedSoftwareReport | null;
  sources: Record<string, ResolvedSetting>;
  migrationWarnings: string[];
  recoveryEvent: ConfigRecoveryEvent | null;
  secrets: Array<{ key: string; configured: boolean; hint: string | null; updatedAt: string | null }>;
}

export interface ConfigManagerOptions {
  dataRoot?: string;
  platform?: NodeJS.Platform;
  installDefaults?: Partial<JarvisConfig>;
}

function deepMergeConfig(target: JarvisConfig, patch: Partial<JarvisConfig>): JarvisConfig {
  const next: JarvisConfig = {
    ...target,
    ...patch,
    region: { ...target.region, ...(patch.region ?? {}) },
    system: { ...target.system, ...(patch.system ?? {}) },
    ai: { ...target.ai, ...(patch.ai ?? {}) },
    voice: { ...target.voice, ...(patch.voice ?? {}) },
    network: { ...target.network, ...(patch.network ?? {}) },
    permissions: { ...target.permissions, ...(patch.permissions ?? {}) },
    integrations: { ...target.integrations, ...(patch.integrations ?? {}) },
    browser: target.browser || patch.browser
      ? {
          homeUrl: target.browser?.homeUrl ?? 'https://duckduckgo.com',
          searchEngineUrl: target.browser?.searchEngineUrl ?? 'https://duckduckgo.com/?q={query}',
          persistSession: target.browser?.persistSession ?? true,
          contextSharingDefault: target.browser?.contextSharingDefault ?? 'ask',
          maxContextChars: target.browser?.maxContextChars ?? 12000,
          autoRefreshLocal: target.browser?.autoRefreshLocal ?? false,
          ...(patch.browser ?? {}),
        }
      : undefined,
    research: target.research || patch.research
      ? {
          autoResearchEnabled: target.research?.autoResearchEnabled ?? true,
          maxSources: target.research?.maxSources ?? 4,
          fallbackEnabled: target.research?.fallbackEnabled ?? true,
          allowBrowserFallback: target.research?.allowBrowserFallback ?? false,
          ...(patch.research ?? {}),
        }
      : undefined,
    devices: { ...target.devices, ...(patch.devices ?? {}) },
  };
  return next;
}

export class ConfigManager {
  public readonly layout: StorageLayout;
  public readonly secrets: SecretStore;
  private readonly platform: NodeJS.Platform;
  private readonly appDefaults: JarvisConfig;
  private readonly osDefaults: Partial<JarvisConfig>;
  private readonly installDefaults: Partial<JarvisConfig>;
  private config: JarvisConfig;
  private runtimeOverrides: Partial<JarvisConfig> = {};
  private hardwareReport: DetectedHardwareReport | null = null;
  private softwareReport: DetectedSoftwareReport | null = null;
  private migrationWarnings: string[] = [];
  private recoveryEvent: ConfigRecoveryEvent | null = null;

  constructor(options: ConfigManagerOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.layout = resolveStorageLayout(options.dataRoot);
    ensureStorageDirectories(this.layout);
    this.secrets = new SecretStore(this.layout.secretsFile);
    this.appDefaults = getApplicationDefaults();
    this.osDefaults = getOsDefaults(this.platform);
    this.installDefaults = options.installDefaults ?? this.readInstallDefaults();
    this.config = this.loadAndMigrate();
  }

  private readInstallDefaults(): Partial<JarvisConfig> {
    const installFile = path.join(this.layout.configDir, 'install.defaults.json');
    try {
      if (fs.existsSync(installFile)) {
        const raw = JSON.parse(fs.readFileSync(installFile, 'utf-8'));
        if (isPlainObject(raw)) {
          return raw as Partial<JarvisConfig>;
        }
      }
    } catch {
      // Ignore invalid install defaults file
    }
    return {};
  }

  private loadAndMigrate(): JarvisConfig {
    let base = deepMergeConfig(this.appDefaults, this.osDefaults);
    base = deepMergeConfig(base, this.installDefaults);

    if (!fs.existsSync(this.layout.configFile)) {
      // Attempt non-destructive migration if legacy openjarvis-store.json exists
      if (fs.existsSync(this.layout.legacyStoreFile)) {
        try {
          const legacyRaw = JSON.parse(fs.readFileSync(this.layout.legacyStoreFile, 'utf-8'));
          const migrated = migrateConfig({ ...legacyRaw, schemaVersion: 0 });
          this.migrationWarnings = migrated.warnings;
          const merged = deepMergeConfig(base, migrated.config);
          merged.onboardingCompleted = true;
          merged.onboardingCompletedAt = merged.onboardingCompletedAt || new Date().toISOString();
          this.persistConfig(merged);
          return merged;
        } catch {
          // Fall back to clean defaults
        }
      }
      this.persistConfig(base);
      return base;
    }

    try {
      const rawText = fs.readFileSync(this.layout.configFile, 'utf-8');
      const parsed = JSON.parse(rawText);
      const migrated = migrateConfig(parsed);
      this.migrationWarnings = migrated.warnings;
      const merged = deepMergeConfig(base, migrated.config);
      if (migrated.migrated) {
        this.persistConfig(merged);
      }
      return merged;
    } catch (err) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const corruptBackup = path.join(
        this.layout.backupsDir,
        `jarvis.config.corrupt.${stamp}.json`
      );
      try {
        fs.copyFileSync(this.layout.configFile, corruptBackup);
      } catch {
        // Ignore backup failure
      }
      this.recoveryEvent = {
        recoveredAt: new Date().toISOString(),
        reason: err instanceof Error ? err.message : 'Corrupted JSON configuration file.',
        backupPath: fs.existsSync(corruptBackup) ? corruptBackup : null,
      };
      this.persistConfig(base);
      return base;
    }
  }

  private persistConfig(next: JarvisConfig): void {
    ensureStorageDirectories(this.layout);
    const updated: JarvisConfig = {
      ...next,
      schemaVersion: CONFIG_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    };
    const tmp = `${this.layout.configFile}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(updated, null, 2), { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmp, this.layout.configFile);
      try {
        fs.chmodSync(this.layout.configFile, 0o600);
      } catch {
        // chmod may be a no-op on Windows NTFS
      }
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
    this.config = updated;
  }

  public getConfig(): JarvisConfig {
    if (Object.keys(this.runtimeOverrides).length === 0) {
      return this.config;
    }
    return deepMergeConfig(this.config, this.runtimeOverrides);
  }

  public updateUserPreferences(
    patch: Partial<JarvisConfig>,
    overrideKeys: string[] = []
  ): JarvisConfig {
    const merged = deepMergeConfig(this.config, patch);
    const sanitized = migrateConfig(merged).config;
    const overrideSet = new Set(sanitized.userOverrides);
    for (const key of overrideKeys) overrideSet.add(key);
    sanitized.userOverrides = [...overrideSet];
    this.persistConfig(sanitized);
    return this.config;
  }

  public setRuntimeOverride(patch: Partial<JarvisConfig>): JarvisConfig {
    this.runtimeOverrides = deepMergeConfig(
      deepMergeConfig(this.appDefaults, this.runtimeOverrides),
      patch
    );
    return this.getConfig();
  }

  public clearRuntimeOverrides(): void {
    this.runtimeOverrides = {};
  }

  public setDeviceConfig(device: DeviceSpecificConfig): DeviceSpecificConfig {
    const nextDevices = {
      ...this.config.devices,
      [device.deviceId]: {
        ...device,
        updatedAt: new Date().toISOString(),
      },
    };
    this.persistConfig({ ...this.config, devices: nextDevices });
    return nextDevices[device.deviceId];
  }

  public removeDeviceConfig(deviceId: string): boolean {
    if (!(deviceId in this.config.devices)) return false;
    const nextDevices = { ...this.config.devices };
    delete nextDevices[deviceId];
    this.persistConfig({ ...this.config, devices: nextDevices });
    return true;
  }

  public getDeviceConfig(deviceId: string): DeviceSpecificConfig | null {
    return this.config.devices[deviceId] ?? null;
  }

  public resetConfig(scope: 'all' | 'ai' | 'voice' | 'network' | 'permissions' = 'all'): JarvisConfig {
    let freshBase = deepMergeConfig(this.appDefaults, this.osDefaults);
    freshBase = deepMergeConfig(freshBase, this.installDefaults);

    if (scope === 'all') {
      freshBase.installationId = this.config.installationId;
      freshBase.onboardingCompleted = false;
      freshBase.onboardingCompletedAt = null;
      this.persistConfig(freshBase);
      return this.config;
    }

    const prefix = `${scope}.`;
    const nextOverrides = this.config.userOverrides.filter((k) => !k.startsWith(prefix));
    const next: JarvisConfig = {
      ...this.config,
      [scope]: freshBase[scope],
      userOverrides: nextOverrides,
    };
    this.persistConfig(next);
    return this.config;
  }

  public exportSanitizedConfig(): SanitizedConfigExport {
    const { installationId: _omit, ...rest } = this.config;
    return {
      exportedAt: new Date().toISOString(),
      schemaVersion: CONFIG_SCHEMA_VERSION,
      format: 'jarvis-config-export-v2',
      config: rest,
      note: 'Sanitized Jarvis configuration export. Secrets, API keys, and pairing tokens are intentionally excluded.',
    };
  }

  public importSanitizedConfig(payload: unknown): {
    config: JarvisConfig;
    warnings: string[];
  } {
    const sourceObj =
      isPlainObject(payload) && isPlainObject(payload.config) ? payload.config : payload;
    const migrated = migrateConfig(sourceObj);
    const merged: JarvisConfig = {
      ...migrated.config,
      installationId: this.config.installationId,
    };
    this.persistConfig(merged);
    return { config: this.config, warnings: migrated.warnings };
  }

  public async refreshEnvironmentDetection(options: {
    hardwareOverride?: DetectedHardwareReport;
    softwareOverride?: DetectedSoftwareReport;
  } = {}): Promise<{
    hardware: DetectedHardwareReport;
    software: DetectedSoftwareReport;
  }> {
    const hardware =
      options.hardwareOverride ??
      (await detectSystemHardware({
        dataDir: this.layout.root,
        platform: this.platform,
      }));
    const software =
      options.softwareOverride ??
      (await detectSoftwareEnvironment({
        ollamaUrl: this.getConfig().ai.ollamaUrl,
        platform: this.platform,
        hasGeminiApiKey: Boolean(this.secrets.getSecret('geminiApiKey')),
        hasOpenRouterApiKey: Boolean(this.secrets.getSecret('openrouterApiKey')),
        hasNvidiaApiKey: Boolean(this.secrets.getSecret('nvidiaApiKey')),
      }));

    this.hardwareReport = hardware;
    this.softwareReport = software;

    // Update detected OS label cleanly unless user explicitly overrode system.osLabel
    if (!this.config.userOverrides.includes('system.osLabel')) {
      this.config.system.osLabel = hardware.os.label;
      if (!this.config.userOverrides.includes('ai.activeLocalModelId') && !this.config.ai.activeLocalModelId) {
        if (software.ollama.models.length > 0) {
          this.config.ai.activeLocalModelId = software.ollama.models[0].id;
        }
      }
      this.persistConfig(this.config);
    }

    return { hardware, software };
  }

  public getSourceAttribution(): Record<string, ResolvedSetting> {
    const cfg = this.getConfig();
    const overrides = new Set(cfg.userOverrides);
    const hw = this.hardwareReport;
    const sw = this.softwareReport;

    const attr = <T>(
      key: string,
      value: T,
      detectedAvailable = false,
      defaultLayer: ConfigLayerName = 'appDefaults',
      reason?: string
    ): ResolvedSetting<T> => {
      if (overrides.has(key)) {
        return { key, value, source: 'user', layer: 'userPreferences', reason: 'Configured by user' };
      }
      if (detectedAvailable) {
        return { key, value, source: 'detected', layer: 'osDefaults', reason };
      }
      return { key, value, source: 'default', layer: defaultLayer, reason };
    };

    const sources: Record<string, ResolvedSetting> = {
      'system.osLabel': attr('system.osLabel', cfg.system.osLabel, Boolean(hw), 'osDefaults'),
      'system.gpu': hw
        ? {
            key: 'system.gpu',
            value: hw.gpu.model,
            source: hw.gpu.detectionStatus === 'detected' ? 'detected' : 'unavailable',
            layer: 'osDefaults',
            reason: hw.gpu.note,
          }
        : {
            key: 'system.gpu',
            value: 'Not scanned yet',
            source: 'unavailable',
            layer: 'appDefaults',
          },
      'system.ramGb': hw
        ? {
            key: 'system.ramGb',
            value: hw.memory.totalGb,
            source: 'detected',
            layer: 'osDefaults',
          }
        : {
            key: 'system.ramGb',
            value: 0,
            source: 'unavailable',
            layer: 'appDefaults',
          },
      'ai.ollamaStatus': sw
        ? {
            key: 'ai.ollamaStatus',
            value: sw.ollama.status,
            source: sw.ollama.serviceRunning || sw.ollama.binaryInstalled ? 'detected' : 'unavailable',
            layer: 'osDefaults',
            reason: sw.ollama.guidance,
          }
        : {
            key: 'ai.ollamaStatus',
            value: 'not_scanned',
            source: 'unavailable',
            layer: 'appDefaults',
          },
      'ai.ollamaUrl': attr('ai.ollamaUrl', cfg.ai.ollamaUrl, false, 'appDefaults'),
      'ai.activeLocalModelId': cfg.ai.activeLocalModelId
        ? attr(
            'ai.activeLocalModelId',
            cfg.ai.activeLocalModelId,
            Boolean(sw && sw.ollama.models.length > 0),
            'appDefaults'
          )
        : {
            key: 'ai.activeLocalModelId',
            value: 'None selected',
            source: sw?.ollama.models.length ? 'default' : 'unavailable',
            layer: 'appDefaults',
            reason: sw?.ollama.models.length
              ? 'Select an installed local model'
              : 'No local Ollama models detected',
          },
      'language': attr('language', cfg.language, false, 'appDefaults'),
      'voice.wakeWord': attr('voice.wakeWord', cfg.voice.wakeWord, false, 'osDefaults'),
      'network.port': attr('network.port', cfg.network.port, false, 'appDefaults'),
    };

    return sources;
  }

  public getSnapshot(): ConfigSnapshotPayload {
    return {
      config: this.getConfig(),
      storage: this.layout,
      hardware: this.hardwareReport,
      software: this.softwareReport,
      sources: this.getSourceAttribution(),
      migrationWarnings: [...this.migrationWarnings],
      recoveryEvent: this.recoveryEvent,
      secrets: this.secrets.listMetadata(),
    };
  }
}
