import crypto from 'node:crypto';
import type {
  DiscoveredPrinter,
  PrinterProfile,
  PrinterProviderId,
  PrinterRuntimeSnapshot,
  PrinterWriteCommand,
} from '../../src/shared/types';
import type { LocalStore } from '../store';
import type { PrinterAdapter } from './adapter';
import { CrealityStockAdapter } from './crealityAdapter';
import { discoverLanPrinters } from './discovery';
import {
  buildDefaultNebulaCameraUrl,
  validateCameraUrl,
  validatePrinterHost,
  validatePrinterPort,
  type CommandAuthResult,
} from './security';

const SUPPORTED_PROVIDERS = new Set<PrinterProviderId>(['creality-stock']);

export interface AddPrinterInput {
  name?: string;
  provider?: PrinterProviderId;
  host: string;
  httpPort?: number;
  wsPort?: number;
  cameraEnabled?: boolean;
  cameraUrl?: string;
}

export interface UpdatePrinterInput {
  name?: string;
  cameraEnabled?: boolean;
  cameraUrl?: string;
}

export class PrinterManager {
  private readonly store: LocalStore;
  private readonly onBroadcast: (snapshots: PrinterRuntimeSnapshot[]) => void;
  private readonly adapters = new Map<string, PrinterAdapter>();
  private broadcastTimer: NodeJS.Timeout | null = null;
  private readonly readOnlyPhase = true;

  constructor(store: LocalStore, onBroadcast: (snapshots: PrinterRuntimeSnapshot[]) => void) {
    this.store = store;
    this.onBroadcast = onBroadcast;
  }

  public initFromStore(): void {
    const profiles = this.store.getState().printers ?? [];
    for (const profile of profiles) {
      this.ensureAdapter(profile);
    }
  }

  private scheduleBroadcast(): void {
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      this.onBroadcast(this.getSnapshots());
    }, 120);
  }

  private ensureAdapter(profile: PrinterProfile): PrinterAdapter {
    const existing = this.adapters.get(profile.id);
    if (existing) return existing;

    const adapter = new CrealityStockAdapter(profile, {
      readOnlyPhase: this.readOnlyPhase,
      autoReconnect: true,
    });
    adapter.onUpdate((snapshot) => {
      if (snapshot.telemetry.connectionState === 'connected') {
        const stored = this.store.getState().printers.find((p) => p.id === profile.id);
        if (stored && !stored.lastConnectedAt) {
          this.store.update((draft) => {
            const target = draft.printers.find((p) => p.id === profile.id);
            if (target) target.lastConnectedAt = new Date().toISOString();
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
    return (this.store.getState().printers ?? []).find((p) => p.id === id);
  }

  public async discover(): Promise<{ subnetsScanned: string[]; printers: DiscoveredPrinter[] }> {
    const result = await discoverLanPrinters();
    this.store.addAudit(
      'Printer Service',
      'printer_lan_scan',
      0,
      'allowed',
      `Scanned ${result.subnetsScanned.length} private subnet(s); found ${result.printers.length} printer(s).`
    );
    return result;
  }

  public async addPrinter(
    input: AddPrinterInput
  ): Promise<{ ok: true; snapshot: PrinterRuntimeSnapshot } | { ok: false; error: string }> {
    const provider: PrinterProviderId = input.provider ?? 'creality-stock';
    if (!SUPPORTED_PROVIDERS.has(provider)) {
      return {
        ok: false,
        error: `Provider "${provider}" is planned for a future adapter release. Select creality-stock.`,
      };
    }

    const hostCheck = validatePrinterHost(input.host);
    if (!hostCheck.ok) return hostCheck;

    const httpCheck = validatePrinterPort(input.httpPort, 80);
    if (!httpCheck.ok) return httpCheck;

    const wsCheck = validatePrinterPort(input.wsPort, 9999);
    if (!wsCheck.ok) return wsCheck;

    const cameraEnabled = Boolean(input.cameraEnabled);
    let cameraUrl: string | undefined;
    if (cameraEnabled) {
      const candidate = input.cameraUrl?.trim() || buildDefaultNebulaCameraUrl(hostCheck.host, 8080);
      const camCheck = validateCameraUrl(candidate, hostCheck.host);
      if (!camCheck.ok) return camCheck;
      cameraUrl = camCheck.url;
    }

    const duplicate = (this.store.getState().printers ?? []).find(
      (p) => p.host === hostCheck.host && p.wsPort === wsCheck.port
    );
    if (duplicate) {
      return { ok: false, error: `A printer at ${hostCheck.host}:${wsCheck.port} is already configured.` };
    }

    const profile: PrinterProfile = {
      id: `prt-${crypto.randomUUID().slice(0, 8)}`,
      name: input.name?.trim() || `Ender 3 V3 KE (${hostCheck.host})`,
      provider,
      host: hostCheck.host,
      httpPort: httpCheck.port,
      wsPort: wsCheck.port,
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
      `Added ${profile.name} (${profile.host}:${profile.wsPort}, read-only Phase 1).`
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
        input.cameraUrl?.trim() || existing.cameraUrl || buildDefaultNebulaCameraUrl(existing.host, 8080);
      const camCheck = validateCameraUrl(candidate, existing.host);
      if (!camCheck.ok) return camCheck;
      nextCamUrl = camCheck.url;
    } else if (input.cameraEnabled === false) {
      nextCamUrl = undefined;
    }

    let updatedProfile: PrinterProfile = existing;
    this.store.update((draft) => {
      const target = draft.printers.find((p) => p.id === id);
      if (target) {
        target.name = nextName;
        target.cameraEnabled = nextCamEnabled;
        target.cameraUrl = nextCamUrl;
        updatedProfile = { ...target };
      }
    });

    // Rebuild adapter instance with updated camera capability while keeping clean lifecycle
    const oldAdapter = this.adapters.get(id);
    const wasConnected = oldAdapter?.getSnapshot().telemetry.connectionState === 'connected';
    oldAdapter?.dispose();
    this.adapters.delete(id);
    const fresh = this.ensureAdapter(updatedProfile);
    if (wasConnected) {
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

  public async executeCommand(
    id: string,
    command: PrinterWriteCommand,
    confirmed: boolean
  ): Promise<CommandAuthResult | null> {
    const profile = this.getProfile(id);
    if (!profile) return null;
    const adapter = this.ensureAdapter(profile);
    const auth = await adapter.executeCommand(command, {
      confirmed,
      emergencyStop: this.store.getState().emergencyStop,
    });
    this.store.addAudit(
      'Printer Service',
      `printer_cmd:${String((command as { type?: unknown })?.type ?? 'unknown')}`,
      auth.requiredLevel,
      auth.allowed ? 'allowed' : 'blocked',
      `${profile.name}: ${auth.reason}`
    );
    return auth;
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
