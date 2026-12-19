import type {
  PrinterCapabilities,
  PrinterCapabilityDescriptor,
  PrinterDeviceLogEntry,
  PrinterProfile,
  PrinterProviderId,
  PrinterRuntimeSnapshot,
  PrinterTelemetry,
  PrinterWriteCommand,
} from '../../src/shared/types';
import {
  createEmptyTelemetry,
  type PrinterAdapter,
  type PrinterCommandExecutionResult,
} from './adapter';
import { CrealityStockAdapter } from './crealityAdapter';
import { MoonrakerAdapter } from './moonrakerAdapter';
import { OctoPrintAdapter } from './octoprintAdapter';

export interface ProtocolMetadata {
  id: PrinterProviderId;
  name: string;
  supportStatus: 'implemented' | 'unsupported';
  defaultHttpPort: number;
  defaultWsPort: number;
  supportsAuthKey: boolean;
  description: string;
  capabilities: PrinterCapabilityDescriptor;
}

export const PRINTER_PROTOCOLS: ProtocolMetadata[] = [
  {
    id: 'creality-stock',
    name: 'Creality Stock LAN (WS + HTTP)',
    supportStatus: 'implemented',
    defaultHttpPort: 80,
    defaultWsPort: 9999,
    supportsAuthKey: false,
    description:
      'Clean-room local LAN adapter for Creality stock firmware (/info HTTP + WS :9999 telemetry + optional MJPEG stream).',
    capabilities: {
      statusMonitoring: 'supported',
      temperatureMonitoring: 'supported',
      printProgress: 'supported',
      fileManagement: 'unsupported',
      printControl: 'unsupported',
      motionControl: 'unsupported',
      heaterControl: 'unsupported',
      fanControl: 'unsupported',
      cameraSupport: 'supported',
      firmwareInfo: 'supported',
    },
  },
  {
    id: 'moonraker',
    name: 'Klipper / Moonraker API',
    supportStatus: 'implemented',
    defaultHttpPort: 7125,
    defaultWsPort: 7125,
    supportsAuthKey: true,
    description:
      'Standard Moonraker HTTP REST API (:7125) supporting telemetry, file lists, and confirmation-gated print, heater, fan, and motion controls.',
    capabilities: {
      statusMonitoring: 'supported',
      temperatureMonitoring: 'supported',
      printProgress: 'supported',
      fileManagement: 'supported',
      printControl: 'supported',
      motionControl: 'supported',
      heaterControl: 'supported',
      fanControl: 'supported',
      cameraSupport: 'supported',
      firmwareInfo: 'supported',
    },
  },
  {
    id: 'octoprint',
    name: 'OctoPrint REST API',
    supportStatus: 'implemented',
    defaultHttpPort: 5000,
    defaultWsPort: 5000,
    supportsAuthKey: true,
    description:
      'OctoPrint HTTP REST API (:5000) supporting temperatures, job progress, file listing, and confirmation-gated job/heater/homing controls.',
    capabilities: {
      statusMonitoring: 'supported',
      temperatureMonitoring: 'supported',
      printProgress: 'supported',
      fileManagement: 'supported',
      printControl: 'supported',
      motionControl: 'supported',
      heaterControl: 'supported',
      fanControl: 'unsupported',
      cameraSupport: 'supported',
      firmwareInfo: 'supported',
    },
  },
  {
    id: 'prusalink',
    name: 'PrusaLink / PrusaConnect',
    supportStatus: 'unsupported',
    defaultHttpPort: 80,
    defaultWsPort: 80,
    supportsAuthKey: true,
    description: 'Adapter not yet implemented or verified in this release.',
    capabilities: {
      statusMonitoring: 'not_verified',
      temperatureMonitoring: 'not_verified',
      printProgress: 'not_verified',
      fileManagement: 'not_verified',
      printControl: 'unsupported',
      motionControl: 'unsupported',
      heaterControl: 'unsupported',
      fanControl: 'unsupported',
      cameraSupport: 'not_verified',
      firmwareInfo: 'not_verified',
    },
  },
  {
    id: 'duet',
    name: 'Duet / RepRapFirmware',
    supportStatus: 'unsupported',
    defaultHttpPort: 80,
    defaultWsPort: 80,
    supportsAuthKey: true,
    description: 'Adapter not yet implemented or verified in this release.',
    capabilities: {
      statusMonitoring: 'not_verified',
      temperatureMonitoring: 'not_verified',
      printProgress: 'not_verified',
      fileManagement: 'not_verified',
      printControl: 'unsupported',
      motionControl: 'unsupported',
      heaterControl: 'unsupported',
      fanControl: 'unsupported',
      cameraSupport: 'not_verified',
      firmwareInfo: 'not_verified',
    },
  },
  {
    id: 'bambu-lan',
    name: 'Bambu Lab LAN Mode',
    supportStatus: 'unsupported',
    defaultHttpPort: 8883,
    defaultWsPort: 8883,
    supportsAuthKey: true,
    description: 'Local MQTT/FTPS adapter not yet implemented in this release.',
    capabilities: {
      statusMonitoring: 'unsupported',
      temperatureMonitoring: 'unsupported',
      printProgress: 'unsupported',
      fileManagement: 'unsupported',
      printControl: 'unsupported',
      motionControl: 'unsupported',
      heaterControl: 'unsupported',
      fanControl: 'unsupported',
      cameraSupport: 'unsupported',
      firmwareInfo: 'unsupported',
    },
  },
];

export function getProtocolMetadata(provider: PrinterProviderId): ProtocolMetadata | undefined {
  const normalized = provider === 'klipper' ? 'moonraker' : provider;
  return PRINTER_PROTOCOLS.find((p) => p.id === normalized);
}

export function isProtocolImplemented(provider: PrinterProviderId): boolean {
  const meta = getProtocolMetadata(provider);
  return Boolean(meta && meta.supportStatus === 'implemented');
}

export class UnsupportedProtocolAdapter implements PrinterAdapter {
  public readonly profile: PrinterProfile;
  public readonly capabilities: PrinterCapabilities = {
    readTelemetry: false,
    cameraStream: false,
    fileList: false,
    uploadGcode: false,
    printControl: false,
    pauseResume: false,
    cancelPrint: false,
    orcaSlicerBridge: false,
  };
  public readonly capabilityDetails: PrinterCapabilityDescriptor = {
    statusMonitoring: 'unsupported',
    temperatureMonitoring: 'unsupported',
    printProgress: 'unsupported',
    fileManagement: 'unsupported',
    printControl: 'unsupported',
    motionControl: 'unsupported',
    heaterControl: 'unsupported',
    fanControl: 'unsupported',
    cameraSupport: 'unsupported',
    firmwareInfo: 'unsupported',
  };
  public readonly readOnlyPhase = true;
  private telemetry: PrinterTelemetry = createEmptyTelemetry();
  private listeners = new Set<(snapshot: PrinterRuntimeSnapshot) => void>();

  constructor(profile: PrinterProfile) {
    this.profile = { ...profile };
    this.telemetry.connectionState = 'error';
    this.telemetry.errorMessage = `Protocol "${profile.provider}" is not supported yet. Configure Creality LAN, Moonraker/Klipper, or OctoPrint.`;
  }

  public async connect(): Promise<void> {
    this.telemetry = {
      ...this.telemetry,
      connectionState: 'error',
      errorMessage: `Protocol "${this.profile.provider}" is not implemented.`,
    };
    this.emit();
  }

  public disconnect(): void {
    this.telemetry = { ...this.telemetry, connectionState: 'disconnected' };
    this.emit();
  }

  public getSnapshot(): PrinterRuntimeSnapshot {
    return {
      profile: { ...this.profile },
      capabilities: { ...this.capabilities },
      capabilityDetails: { ...this.capabilityDetails },
      protocolStatus: 'unsupported',
      readOnlyPhase: true,
      telemetry: { ...this.telemetry },
      logs: this.getLogs(),
    };
  }

  public getLogs(): PrinterDeviceLogEntry[] {
    return [
      {
        ts: this.profile.addedAt,
        level: 'warn',
        message: `Protocol "${this.profile.provider}" is marked unsupported in this build.`,
      },
    ];
  }

  public onUpdate(listener: (snapshot: PrinterRuntimeSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) listener(snap);
  }

  public async executeCommand(
    _command: PrinterWriteCommand,
    _options: { confirmed?: boolean; emergencyStop?: boolean }
  ): Promise<PrinterCommandExecutionResult> {
    return {
      allowed: false,
      code: 'INVALID_COMMAND',
      requiredLevel: 2,
      reason: `Protocol "${this.profile.provider}" is not implemented.`,
    };
  }

  public dispose(): void {
    this.listeners.clear();
  }
}

export function createPrinterAdapter(
  profile: PrinterProfile,
  options: {
    allowLoopback?: boolean;
    allowEphemeralPorts?: boolean;
    readOnlyPhase?: boolean;
    getApiKey?: () => string | null;
  } = {}
): PrinterAdapter {
  if (profile.provider === 'creality-stock') {
    return new CrealityStockAdapter(profile, {
      allowLoopback: options.allowLoopback,
      allowEphemeralPorts: options.allowEphemeralPorts,
      readOnlyPhase: options.readOnlyPhase ?? profile.readOnlyMode ?? true,
      autoReconnect: true,
    });
  }
  if (profile.provider === 'moonraker' || profile.provider === 'klipper') {
    return new MoonrakerAdapter(profile, {
      allowLoopback: options.allowLoopback,
      allowEphemeralPorts: options.allowEphemeralPorts,
      readOnlyPhase: options.readOnlyPhase ?? profile.readOnlyMode ?? true,
      getApiKey: options.getApiKey,
    });
  }
  if (profile.provider === 'octoprint') {
    return new OctoPrintAdapter(profile, {
      allowLoopback: options.allowLoopback,
      allowEphemeralPorts: options.allowEphemeralPorts,
      readOnlyPhase: options.readOnlyPhase ?? profile.readOnlyMode ?? true,
      getApiKey: options.getApiKey,
    });
  }
  return new UnsupportedProtocolAdapter(profile);
}
