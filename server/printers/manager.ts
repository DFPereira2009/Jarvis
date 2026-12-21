import crypto from 'node:crypto';
import type {
  DiscoveredPrinter,
  PrinterDeviceLogEntry,
  PrinterFileEntry,
  PrinterProfile,
  PrinterProviderId,
  PrinterRuntimeSnapshot,
  PrinterWriteCommand,
} from '../../src/shared/types';
import type { SecretStore } from '../config/secret-store';
import type { LocalStore } from '../store';
import type { PrinterAdapter, PrinterGcodeUploadResult, PrinterTestResult } from './adapter';
import { discoverLanPrinters } from './discovery';
import {
  createPrinterAdapter,
  getProtocolMetadata,
  isProtocolImplemented,
  PRINTER_PROTOCOLS,
  type ProtocolMetadata,
} from './protocol-registry';
import {
  buildDefaultCameraUrl,
  validateCameraUrl,
  validatePrinterHost,
  validatePrinterPort,
  type CommandAuthResult,
} from './security';

export interface AddPrinterInput {
  name?: string;
  provider?: PrinterProviderId;
  host: string;
  httpPort?: number;
  wsPort?: number;
  manufacturer?: string;
  model?: string;
  readOnlyMode?: boolean;
  cameraEnabled?: boolean;
  cameraUrl?: string;
  apiKey?: string;
}

export interface UpdatePrinterInput {
  name?: string;
  manufacturer?: string;
  model?: string;
  enabled?: boolean;
  readOnlyMode?: boolean;
  cameraEnabled?: boolean;
  cameraUrl?: string;
  apiKey?: string;
}

function printerSecretKey(printerId: string): string {
  return `printer:${printerId}:apiKey`;
}

export class PrinterManager {
  private readonly store: LocalStore;
  private readonly secrets?: SecretStore;
  private readonly onBroadcast: (snapshots: PrinterRuntimeSnapshot[]) => void;
  private readonly adapters = new Map<string, PrinterAdapter>();
  private broadcastTimer: NodeJS.Timeout | null = null;
  private readonly defaultReadOnlyPhase: boolean;

  constructor(
    store: LocalStore,
    onBroadcast: (snapshots: PrinterRuntimeSnapshot[]) => void,
    options: { secrets?: SecretStore; readOnlyPhase?: boolean } = {}
  ) {
    this.store = store;
    this.secrets = options.secrets;
    this.onBroadcast = onBroadcast;
    this.defaultReadOnlyPhase = options.readOnlyPhase ?? true;
  }

  public initFromStore(): void {
    const profiles = this.store.getState().printers ?? [];
    for (const profile of profiles) {
      this.ensureAdapter(profile);
    }
  }

  public getProtocols(): ProtocolMetadata[] {
    return PRINTER_PROTOCOLS;
  }

  private scheduleBroadcast(): void {
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      this.onBroadcast(this.getSnapshots());
    }, 120);
  }

  private enrichProfileSecretMeta(profile: PrinterProfile): PrinterProfile {
    if (!this.secrets) return profile;
    const meta = this.secrets.getMetadata(printerSecretKey(profile.id));
    return {
      ...profile,
      hasApiKey: meta.configured,
      apiKeyHint: meta.hint,
    };
  }

  private ensureAdapter(profile: PrinterProfile): PrinterAdapter {
    const existing = this.adapters.get(profile.id);
    if (existing) return existing;

    const effectiveReadOnly =
      profile.provider === 'creality-stock'
        ? this.defaultReadOnlyPhase
        : profile.readOnlyMode ?? true;

    const enriched = this.enrichProfileSecretMeta(profile);
    const adapter = createPrinterAdapter(enriched, {
      readOnlyPhase: effectiveReadOnly,
      getApiKey: () => this.secrets?.getSecret(printerSecretKey(profile.id)) ?? null,
    });
    adapter.onUpdate((snapshot) => {
      if (snapshot.telemetry.connectionState === 'connected') {
        const stored = this.store.getState().printers.find((p) => p.id === profile.id);
        if (stored && (!stored.lastConnectedAt || (snapshot.telemetry.model && !stored.model))) {
          this.store.update((draft) => {
            const target = draft.printers.find((p) => p.id === profile.id);
            if (target) {
              if (!target.lastConnectedAt) target.lastConnectedAt = new Date().toISOString();
              if (snapshot.telemetry.model && !target.model) {
                target.model = snapshot.telemetry.model;
              }
              if (snapshot.telemetry.manufacturer && !target.manufacturer) {
                target.manufacturer = snapshot.telemetry.manufacturer;
              }
            }
          });
        }
      }
      this.scheduleBroadcast();
    });
    this.adapters.set(profile.id, adapter);
    return adapter;
  }

  public getSnapshots(): PrinterRuntimeSnapshot[] {
    const profiles = this.store.getState().printers ?? [];
    return profiles.map((profile) => this.ensureAdapter(profile).getSnapshot());
  }

  public getProfile(id: string): PrinterProfile | undefined {
    const found = (this.store.getState().printers ?? []).find((p) => p.id === id);
    return found ? this.enrichProfileSecretMeta(found) : undefined;
  }

  public getLogs(id: string): PrinterDeviceLogEntry[] {
    const profile = this.getProfile(id);
    if (!profile) return [];
    const adapter = this.ensureAdapter(profile);
    return adapter.getLogs ? adapter.getLogs() : [];
  }

  public async discover(options: {
    authorized?: boolean;
    protocols?: PrinterProviderId[];
  } = {}): Promise<{ subnetsScanned: string[]; printers: DiscoveredPrinter[] }> {
    if (options.authorized === false) {
      throw new Error('LAN discovery requires explicit user authorization.');
    }
    const result = await discoverLanPrinters({ protocols: options.protocols });
    this.store.addAudit(
      'Printer Service',
      'printer_lan_scan',
      0,
      'allowed',
      `Scanned ${result.subnetsScanned.length} private subnet(s); found ${result.printers.length} printer(s).`
    );
    return result;
  }

  public async testConnectionInput(input: {
    provider: PrinterProviderId;
    host: string;
    httpPort?: number;
    wsPort?: number;
    apiKey?: string;
    printerIdForExistingKey?: string;
    allowLoopback?: boolean;
    allowEphemeralPorts?: boolean;
  }): Promise<PrinterTestResult> {
    if (!isProtocolImplemented(input.provider)) {
      return {
        ok: false,
        latencyMs: 0,
        error: `Protocol "${input.provider}" is not supported yet in this release.`,
      };
    }

    const hostCheck = validatePrinterHost(input.host, { allowLoopback: input.allowLoopback });
    if (!hostCheck.ok) {
      return { ok: false, latencyMs: 0, error: hostCheck.error };
    }
    const meta = getProtocolMetadata(input.provider);
    const httpCheck = validatePrinterPort(
      input.httpPort,
      meta?.defaultHttpPort ?? 80,
      { allowEphemeral: input.allowEphemeralPorts }
    );
    if (!httpCheck.ok) {
      return { ok: false, latencyMs: 0, error: httpCheck.error };
    }

    const tempProfile: PrinterProfile = {
      id: 'prt-probe',
      name: 'Connection Probe',
      provider: input.provider,
      host: hostCheck.host,
      httpPort: httpCheck.port,
      wsPort: Number(input.wsPort || meta?.defaultWsPort || httpCheck.port),
      cameraEnabled: false,
      addedAt: new Date().toISOString(),
    };

    const existingSecret = input.printerIdForExistingKey
      ? this.secrets?.getSecret(printerSecretKey(input.printerIdForExistingKey))
      : null;

    const tempAdapter = createPrinterAdapter(tempProfile, {
      allowLoopback: input.allowLoopback,
      allowEphemeralPorts: input.allowEphemeralPorts,
      getApiKey: () => input.apiKey?.trim() || existingSecret || null,
    });
    try {
      if (tempAdapter.testConnection) {
        return await tempAdapter.testConnection();
      }
      return { ok: false, latencyMs: 0, error: 'Protocol adapter does not implement connection test.' };
    } finally {
      tempAdapter.dispose();
    }
  }

  public async addPrinter(
    input: AddPrinterInput
  ): Promise<{ ok: true; snapshot: PrinterRuntimeSnapshot } | { ok: false; error: string }> {
    const provider: PrinterProviderId = input.provider ?? 'creality-stock';
    if (!isProtocolImplemented(provider)) {
      return {
        ok: false,
        error: `Protocol "${provider}" is not supported yet. Choose Creality LAN, Moonraker/Klipper, or OctoPrint.`,
      };
    }

    const meta = getProtocolMetadata(provider);
    const hostCheck = validatePrinterHost(input.host);
    if (!hostCheck.ok) return hostCheck;

    const httpCheck = validatePrinterPort(input.httpPort, meta?.defaultHttpPort ?? 80);
    if (!httpCheck.ok) return httpCheck;

    const wsCheck = validatePrinterPort(input.wsPort, meta?.defaultWsPort ?? httpCheck.port);
    if (!wsCheck.ok) return wsCheck;

    const cameraEnabled = Boolean(input.cameraEnabled);
    let cameraUrl: string | undefined;
    if (cameraEnabled) {
      const candidate =
        input.cameraUrl?.trim() || buildDefaultCameraUrl(provider, hostCheck.host, httpCheck.port);
      const camCheck = validateCameraUrl(candidate, hostCheck.host);
      if (!camCheck.ok) return camCheck;
      cameraUrl = camCheck.url;
    }

    const duplicate = (this.store.getState().printers ?? []).find(
      (p) => p.host === hostCheck.host && p.httpPort === httpCheck.port && p.wsPort === wsCheck.port
    );
    if (duplicate) {
      return {
        ok: false,
        error: `A printer at ${hostCheck.host}:${httpCheck.port} is already configured.`,
      };
    }

    const printerId = `prt-${crypto.randomUUID().slice(0, 8)}`;
    if (input.apiKey && input.apiKey.trim() && this.secrets) {
      this.secrets.setSecret(printerSecretKey(printerId), input.apiKey.trim());
    }

    const modelTrim = input.model?.trim() || undefined;
    const manufacturerTrim = input.manufacturer?.trim() || undefined;
    const defaultLabel = modelTrim
      ? `${modelTrim} (${hostCheck.host})`
      : `3D Printer (${hostCheck.host})`;

    const profile: PrinterProfile = {
      id: printerId,
      name: input.name?.trim() || defaultLabel,
      provider,
      host: hostCheck.host,
      httpPort: httpCheck.port,
      wsPort: wsCheck.port,
      manufacturer: manufacturerTrim,
      model: modelTrim,
      enabled: true,
      readOnlyMode: provider === 'creality-stock' ? true : input.readOnlyMode ?? true,
      cameraEnabled,
      cameraUrl,
      addedAt: new Date().toISOString(),
    };

    this.store.update((draft) => {
      if (!Array.isArray(draft.printers)) draft.printers = [];
      draft.printers.push(profile);
    });

    this.store.addAudit(
      'Printer Service',
      'printer_added',
      1,
      'allowed',
      `Added ${profile.name} (${profile.provider} at ${profile.host}:${profile.httpPort}).`
    );

    const adapter = this.ensureAdapter(profile);
    void adapter.connect();
    this.onBroadcast(this.getSnapshots());
    return { ok: true, snapshot: adapter.getSnapshot() };
  }

  public updatePrinter(
    id: string,
    input: UpdatePrinterInput
  ): { ok: true; snapshot: PrinterRuntimeSnapshot } | { ok: false; error: string; notFound?: boolean } {
    const existing = this.getProfile(id);
    if (!existing) {
      return { ok: false, error: 'Printer not found.', notFound: true };
    }

    const nextName = input.name !== undefined ? input.name.trim() || existing.name : existing.name;
    const nextCamEnabled =
      input.cameraEnabled !== undefined ? Boolean(input.cameraEnabled) : existing.cameraEnabled;
    let nextCamUrl = existing.cameraUrl;

    if (nextCamEnabled) {
      const candidate =
        input.cameraUrl?.trim() ||
        existing.cameraUrl ||
        buildDefaultCameraUrl(existing.provider, existing.host, existing.httpPort);
      const camCheck = validateCameraUrl(candidate, existing.host);
      if (!camCheck.ok) return camCheck;
      nextCamUrl = camCheck.url;
    } else if (input.cameraEnabled === false) {
      nextCamUrl = undefined;
    }

    if (input.apiKey !== undefined && this.secrets) {
      if (input.apiKey.trim()) {
        this.secrets.setSecret(printerSecretKey(id), input.apiKey.trim());
      } else {
        this.secrets.deleteSecret(printerSecretKey(id));
      }
    }

    let updatedProfile: PrinterProfile = existing;
    this.store.update((draft) => {
      const target = draft.printers.find((p) => p.id === id);
      if (target) {
        target.name = nextName;
        if (input.manufacturer !== undefined) target.manufacturer = input.manufacturer.trim() || undefined;
        if (input.model !== undefined) target.model = input.model.trim() || undefined;
        if (input.enabled !== undefined) target.enabled = Boolean(input.enabled);
        if (input.readOnlyMode !== undefined) {
          target.readOnlyMode = target.provider === 'creality-stock' ? true : Boolean(input.readOnlyMode);
        }
        target.cameraEnabled = nextCamEnabled;
        target.cameraUrl = nextCamUrl;
        updatedProfile = { ...target };
      }
    });

    const oldAdapter = this.adapters.get(id);
    const wasConnected = oldAdapter?.getSnapshot().telemetry.connectionState === 'connected';
    oldAdapter?.dispose();
    this.adapters.delete(id);

    const fresh = this.ensureAdapter(updatedProfile);
    if (updatedProfile.enabled === false) {
      fresh.disconnect();
    } else if (wasConnected || input.enabled === true) {
      void fresh.connect();
    }
    this.onBroadcast(this.getSnapshots());
    return { ok: true, snapshot: fresh.getSnapshot() };
  }

  public removePrinter(id: string): boolean {
    const existing = this.getProfile(id);
    if (!existing) return false;

    const adapter = this.adapters.get(id);
    adapter?.dispose();
    this.adapters.delete(id);
    this.secrets?.deleteSecret(printerSecretKey(id));

    this.store.update((draft) => {
      draft.printers = draft.printers.filter((p) => p.id !== id);
    });
    this.store.addAudit(
      'Printer Service',
      'printer_removed',
      1,
      'allowed',
      `Removed printer ${existing.name} (${existing.host}).`
    );
    this.onBroadcast(this.getSnapshots());
    return true;
  }

  public async connectPrinter(id: string): Promise<PrinterRuntimeSnapshot | null> {
    const profile = this.getProfile(id);
    if (!profile) return null;
    if (profile.enabled === false) {
      this.updatePrinter(id, { enabled: true });
    }
    const adapter = this.ensureAdapter(profile);
    await adapter.connect();
    this.onBroadcast(this.getSnapshots());
    return adapter.getSnapshot();
  }

  public disconnectPrinter(id: string): PrinterRuntimeSnapshot | null {
    const profile = this.getProfile(id);
    if (!profile) return null;
    const adapter = this.ensureAdapter(profile);
    adapter.disconnect();
    this.onBroadcast(this.getSnapshots());
    return adapter.getSnapshot();
  }

  public async listPrinterFiles(id: string): Promise<PrinterFileEntry[] | null> {
    const profile = this.getProfile(id);
    if (!profile) return null;
    const adapter = this.ensureAdapter(profile);
    if (!adapter.listFiles) return [];
    const files = await adapter.listFiles();
    this.onBroadcast(this.getSnapshots());
    return files;
  }

  public async executeCommand(
    id: string,
    command: PrinterWriteCommand,
    confirmed: boolean,
    options: { emergencyStop?: boolean } = {}
  ): Promise<CommandAuthResult | null> {
    const profile = this.getProfile(id);
    if (!profile) return null;
    const adapter = this.ensureAdapter(profile);
    const auth = await adapter.executeCommand(command, {
      confirmed,
      emergencyStop: options.emergencyStop ?? this.store.getState().emergencyStop,
    });
    this.store.addAudit(
      'Printer Service',
      `printer_cmd:${String((command as { type?: unknown })?.type ?? 'unknown')}`,
      auth.requiredLevel,
      auth.allowed ? 'allowed' : 'blocked',
      `${profile.name}: ${auth.reason}`
    );
    this.onBroadcast(this.getSnapshots());
    return auth;
  }

  public async uploadGcodeToPrinter(
    id: string,
    filename: string,
    content: Buffer,
    confirmed: boolean,
    options: { emergencyStop?: boolean; startAfterUpload?: boolean } = {}
  ): Promise<PrinterGcodeUploadResult | null> {
    const profile = this.getProfile(id);
    if (!profile) return null;
    const adapter = this.ensureAdapter(profile);
    if (!adapter.uploadGcodeFile) {
      const denied: PrinterGcodeUploadResult = {
        allowed: false,
        code: 'UNSUPPORTED_CAPABILITY',
        requiredLevel: 2,
        reason: `Printer protocol "${profile.provider}" does not support G-code upload.`,
      };
      this.store.addAudit('Printer Service', 'printer_upload_gcode', 2, 'blocked', `${profile.name}: ${denied.reason}`);
      return denied;
    }
    const result = await adapter.uploadGcodeFile(filename, content, {
      confirmed,
      emergencyStop: options.emergencyStop ?? this.store.getState().emergencyStop,
      startAfterUpload: options.startAfterUpload,
    });
    this.store.addAudit(
      'Printer Service',
      'printer_upload_gcode',
      result.requiredLevel,
      result.allowed ? 'allowed' : 'blocked',
      `${profile.name}: ${result.reason}`
    );
    this.onBroadcast(this.getSnapshots());
    return result;
  }

  public shutdown(): void {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    for (const adapter of this.adapters.values()) {
      adapter.dispose();
    }
    this.adapters.clear();
  }
}
