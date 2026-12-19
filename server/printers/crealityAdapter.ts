import WebSocket from 'ws';
import type {
  PrinterCapabilities,
  PrinterCapabilityDescriptor,
  PrinterDeviceLogEntry,
  PrinterProfile,
  PrinterRuntimeSnapshot,
  PrinterTelemetry,
  PrinterWriteCommand,
} from '../../src/shared/types';
import {
  createEmptyTelemetry,
  normalizeCrealityTelemetry,
  parseCrealityInfo,
  type PrinterAdapter,
  type PrinterCommandExecutionResult,
  type PrinterIdentifyInfo,
  type PrinterTestResult,
} from './adapter';
import {
  authorizePrinterCommand,
  validatePrinterHost,
  validatePrinterPort,
} from './security';

export interface CrealityAdapterOptions {
  allowLoopback?: boolean;
  allowEphemeralPorts?: boolean;
  httpTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  autoReconnect?: boolean;
  readOnlyPhase?: boolean;
}

const CREALITY_PHASE1_CAPABILITIES: PrinterCapabilities = {
  readTelemetry: true,
  cameraStream: true,
  fileList: false,
  uploadGcode: false,
  printControl: false,
  pauseResume: false,
  cancelPrint: false,
  orcaSlicerBridge: false,
};

/**
 * Standalone clean-room adapter for Creality Ender 3 V3 KE stock firmware.
 * Communicates over LAN HTTP (/info) and WebSocket (port 9999 JSON telemetry).
 * Does not require root access or firmware modifications.
 *
 * Protocol observations credited to Theralley/orca-creality-agents (AGPL-3.0).
 * No code from that project is copied or embedded here.
 */
export class CrealityStockAdapter implements PrinterAdapter {
  public readonly profile: PrinterProfile;
  public readonly capabilities: PrinterCapabilities;
  public readonly capabilityDetails: PrinterCapabilityDescriptor;
  public readonly readOnlyPhase: boolean;

  private readonly options: Required<CrealityAdapterOptions>;
  private telemetry: PrinterTelemetry = createEmptyTelemetry();
  private listeners = new Set<(snapshot: PrinterRuntimeSnapshot) => void>();
  private logs: PrinterDeviceLogEntry[] = [];
  private socket: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private manuallyDisconnected = false;
  private disposed = false;

  constructor(profile: PrinterProfile, options: CrealityAdapterOptions = {}) {
    this.profile = { ...profile };
    this.readOnlyPhase = options.readOnlyPhase ?? true;
    this.options = {
      allowLoopback: options.allowLoopback ?? false,
      allowEphemeralPorts: options.allowEphemeralPorts ?? false,
      httpTimeoutMs: options.httpTimeoutMs ?? 3000,
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? 5000,
      reconnectBaseMs: options.reconnectBaseMs ?? 1500,
      reconnectMaxMs: options.reconnectMaxMs ?? 30000,
      autoReconnect: options.autoReconnect ?? true,
      readOnlyPhase: this.readOnlyPhase,
    };
    this.capabilities = {
      ...CREALITY_PHASE1_CAPABILITIES,
      cameraStream: Boolean(profile.cameraEnabled),
    };
    this.capabilityDetails = {
      statusMonitoring: 'supported',
      temperatureMonitoring: 'supported',
      printProgress: 'supported',
      fileManagement: 'unsupported',
      printControl: 'unsupported',
      motionControl: 'unsupported',
      heaterControl: 'unsupported',
      fanControl: 'unsupported',
      cameraSupport: profile.cameraEnabled ? 'supported' : 'unavailable',
      firmwareInfo: 'supported',
    };
    if (profile.manufacturer || profile.model) {
      this.telemetry.manufacturer = profile.manufacturer ?? null;
      this.telemetry.model = profile.model ?? null;
    }
  }

  private pushLog(level: PrinterDeviceLogEntry['level'], message: string): void {
    this.logs.unshift({ ts: new Date().toISOString(), level, message });
    if (this.logs.length > 40) this.logs.length = 40;
  }

  public getLogs(): PrinterDeviceLogEntry[] {
    return this.logs.slice();
  }

  public getSnapshot(): PrinterRuntimeSnapshot {
    return {
      profile: { ...this.profile },
      capabilities: { ...this.capabilities },
      capabilityDetails: { ...this.capabilityDetails },
      protocolStatus: 'implemented',
      readOnlyPhase: this.readOnlyPhase,
      telemetry: {
        ...this.telemetry,
        samples: this.telemetry.samples.slice(),
      },
      logs: this.logs.slice(0, 15),
    };
  }

  public async identify(): Promise<PrinterIdentifyInfo> {
    await this.probeHttpInfo();
    return {
      protocol: 'creality-stock',
      manufacturer: this.telemetry.manufacturer ?? 'Creality',
      model: this.telemetry.model ?? this.profile.model ?? null,
      firmwareVersion: this.telemetry.firmwareVersion ?? null,
    };
  }

  public async testConnection(): Promise<PrinterTestResult> {
    const started = Date.now();
    const check = this.validateTarget();
    if ('error' in check) {
      return { ok: false, latencyMs: Date.now() - started, error: check.error };
    }
    const info = await this.identify();
    return {
      ok: true,
      latencyMs: Date.now() - started,
      info,
    };
  }

  public onUpdate(listener: (snapshot: PrinterRuntimeSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private validateTarget(): { ok: true } | { ok: false; error: string } {
    const hostCheck = validatePrinterHost(this.profile.host, {
      allowLoopback: this.options.allowLoopback,
    });
    if ('error' in hostCheck) return { ok: false, error: hostCheck.error };
    const httpCheck = validatePrinterPort(this.profile.httpPort, 80, {
      allowEphemeral: this.options.allowEphemeralPorts,
    });
    if ('error' in httpCheck) return { ok: false, error: httpCheck.error };
    const wsCheck = validatePrinterPort(this.profile.wsPort, 9999, {
      allowEphemeral: this.options.allowEphemeralPorts,
    });
    if ('error' in wsCheck) return { ok: false, error: wsCheck.error };
    return { ok: true };
  }

  private async probeHttpInfo(): Promise<void> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.httpTimeoutMs);
    try {
      const resp = await fetch(`http://${this.profile.host}:${this.profile.httpPort}/info`, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!resp.ok) {
        return;
      }
      const text = await resp.text();
      if (!text.trim()) return;
      const parsed = JSON.parse(text) as unknown;
      const info = parseCrealityInfo(parsed);
      if (info.model || info.firmwareVersion) {
        this.telemetry = {
          ...this.telemetry,
          model: info.model ?? this.telemetry.model,
          firmwareVersion: info.firmwareVersion ?? this.telemetry.firmwareVersion,
        };
      }
    } catch {
      // HTTP /info is optional enrichment; WS telemetry remains the primary channel
    } finally {
      clearTimeout(timeout);
    }
  }

  public async connect(): Promise<void> {
    if (this.disposed) return;
    this.manuallyDisconnected = false;
    this.clearTimers();

    const targetCheck = this.validateTarget();
    if ('error' in targetCheck) {
      this.telemetry = {
        ...this.telemetry,
        connectionState: 'error',
        errorMessage: targetCheck.error,
      };
      this.emit();
      return;
    }

    this.telemetry = {
      ...this.telemetry,
      connectionState: this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting',
      errorMessage: null,
    };
    this.emit();

    await this.probeHttpInfo();
    if (this.manuallyDisconnected || this.disposed) return;

    this.closeSocket();

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const wsUrl = `ws://${this.profile.host}:${this.profile.wsPort}/`;
      const socket = new WebSocket(wsUrl, {
        handshakeTimeout: this.options.httpTimeoutMs,
      });
      this.socket = socket;

      socket.on('open', () => {
        if (this.socket !== socket || this.disposed || this.manuallyDisconnected) {
          socket.close();
          finish();
          return;
        }
        this.reconnectAttempt = 0;
        this.telemetry = {
          ...this.telemetry,
          connectionState: 'connected',
          errorMessage: null,
        };
        this.emit();
        this.startHeartbeat(socket);
        finish();
      });

      socket.on('message', (data) => {
        if (this.socket !== socket || this.disposed) return;
        const text = String(data).trim();
        if (!text) return;

        // Respond to stock-firmware keepalive pings
        if (text === 'heart_beat' || text === '"heart_beat"' || text === 'ping') {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send('ok');
          }
          return;
        }

        try {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (parsed && (parsed.modeCode === 'heart_beat' || parsed.cmd === 'heart_beat')) {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send('ok');
            }
            return;
          }
          const result = normalizeCrealityTelemetry(parsed, this.telemetry);
          if (result.changed) {
            this.telemetry = {
              ...result.telemetry,
              connectionState: 'connected',
            };
            this.emit();
          }
        } catch {
          // Ignore non-JSON or malformed frames safely
        }
      });

      socket.on('error', (err) => {
        if (this.socket !== socket || this.disposed || this.manuallyDisconnected) {
          finish();
          return;
        }
        this.telemetry = {
          ...this.telemetry,
          connectionState: 'error',
          errorMessage: err.message || 'Unable to reach printer WebSocket.',
        };
        this.emit();
        finish();
      });

      socket.on('close', () => {
        if (this.socket !== socket) {
          finish();
          return;
        }
        this.socket = null;
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
        }
        if (this.disposed || this.manuallyDisconnected) {
          this.telemetry = {
            ...this.telemetry,
            connectionState: 'disconnected',
            errorMessage: null,
          };
          this.emit();
          finish();
          return;
        }
        this.telemetry = {
          ...this.telemetry,
          connectionState: this.options.autoReconnect ? 'reconnecting' : 'disconnected',
          errorMessage: this.telemetry.errorMessage ?? 'Connection to printer closed.',
        };
        this.emit();
        this.scheduleReconnect();
        finish();
      });
    });
  }

  private startHeartbeat(socket: WebSocket): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.socket === socket && socket.readyState === WebSocket.OPEN) {
        try {
          socket.send('ok');
        } catch {
          // Close handler will manage reconnection
        }
      }
    }, this.options.heartbeatIntervalMs);
  }

  private scheduleReconnect(): void {
    if (!this.options.autoReconnect || this.disposed || this.manuallyDisconnected) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delay = Math.min(
      this.options.reconnectMaxMs,
      this.options.reconnectBaseMs * Math.pow(2, this.reconnectAttempt)
    );
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 8);
    this.reconnectTimer = setTimeout(() => {
      void this.connect();
    }, delay);
  }

  private closeSocket(): void {
    if (this.socket) {
      const current = this.socket;
      this.socket = null;
      if (current.readyState === WebSocket.CONNECTING) {
        try {
          current.terminate();
        } catch {
          // Ignore teardown errors
        }
      } else if (current.readyState === WebSocket.OPEN) {
        try {
          current.close();
        } catch {
          current.terminate();
        }
      }
    }
  }

  public disconnect(): void {
    this.manuallyDisconnected = true;
    this.reconnectAttempt = 0;
    this.clearTimers();
    this.closeSocket();
    this.telemetry = {
      ...this.telemetry,
      connectionState: 'disconnected',
      errorMessage: null,
    };
    this.emit();
  }

  public async executeCommand(
    command: PrinterWriteCommand,
    options: { confirmed?: boolean; emergencyStop?: boolean }
  ): Promise<PrinterCommandExecutionResult> {
    const auth = authorizePrinterCommand(command, {
      readOnlyPhase: this.readOnlyPhase,
      confirmed: options.confirmed,
      emergencyStop: options.emergencyStop,
    });
    this.pushLog(auth.allowed ? 'info' : 'warn', `${command.type}: ${auth.reason}`);
    return auth;
  }

  public dispose(): void {
    this.disposed = true;
    this.manuallyDisconnected = true;
    this.clearTimers();
    this.closeSocket();
    this.listeners.clear();
  }
}
