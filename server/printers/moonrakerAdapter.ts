import type {
  PrinterCapabilities,
  PrinterCapabilityDescriptor,
  PrinterDeviceLogEntry,
  PrinterFileEntry,
  PrinterJobState,
  PrinterProfile,
  PrinterRuntimeSnapshot,
  PrinterTelemetry,
  PrinterWriteCommand,
} from '../../src/shared/types';
import {
  createEmptyTelemetry,
  MAX_TEMP_SAMPLES,
  type PrinterAdapter,
  type PrinterCommandExecutionResult,
  type PrinterGcodeUploadResult,
  type PrinterIdentifyInfo,
  type PrinterTestResult,
} from './adapter';
import {
  authorizePrinterCommand,
  validatePrinterHost,
  validatePrinterPort,
} from './security';

export interface MoonrakerAdapterOptions {
  allowLoopback?: boolean;
  allowEphemeralPorts?: boolean;
  httpTimeoutMs?: number;
  pollIntervalMs?: number;
  readOnlyPhase?: boolean;
  getApiKey?: () => string | null;
}

function mapMoonrakerJobState(rawState: unknown): PrinterJobState {
  const s = String(rawState ?? '').trim().toLowerCase();
  if (s === 'printing') return 'printing';
  if (s === 'paused') return 'paused';
  if (s === 'complete' || s === 'completed') return 'completed';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  if (s === 'error') return 'error';
  if (s === 'standby' || s === 'ready' || s === 'idle') return 'idle';
  return 'unknown';
}

function toFinite(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

export class MoonrakerAdapter implements PrinterAdapter {
  public readonly profile: PrinterProfile;
  public readonly capabilities: PrinterCapabilities;
  public readonly capabilityDetails: PrinterCapabilityDescriptor;
  public readonly readOnlyPhase: boolean;

  private readonly options: Omit<Required<MoonrakerAdapterOptions>, 'getApiKey'> & {
    getApiKey?: () => string | null;
  };
  private telemetry: PrinterTelemetry = createEmptyTelemetry();
  private listeners = new Set<(snapshot: PrinterRuntimeSnapshot) => void>();
  private logs: PrinterDeviceLogEntry[] = [];
  private pollTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(profile: PrinterProfile, options: MoonrakerAdapterOptions = {}) {
    this.profile = { ...profile };
    this.readOnlyPhase = options.readOnlyPhase ?? profile.readOnlyMode ?? true;
    this.options = {
      allowLoopback: options.allowLoopback ?? false,
      allowEphemeralPorts: options.allowEphemeralPorts ?? false,
      httpTimeoutMs: options.httpTimeoutMs ?? 3000,
      pollIntervalMs: options.pollIntervalMs ?? 3500,
      readOnlyPhase: this.readOnlyPhase,
      getApiKey: options.getApiKey,
    };

    const allowWrites = !this.readOnlyPhase;
    this.capabilities = {
      readTelemetry: true,
      cameraStream: Boolean(profile.cameraEnabled),
      fileList: true,
      uploadGcode: allowWrites,
      printControl: allowWrites,
      pauseResume: allowWrites,
      cancelPrint: allowWrites,
      orcaSlicerBridge: false,
      heaterControl: allowWrites,
      fanControl: allowWrites,
      motionControl: allowWrites,
      emergencyStop: allowWrites,
      emergencyStopSemantics: allowWrites ? 'hardware-estop-endpoint' : 'read-only-phase',
    };

    this.capabilityDetails = {
      statusMonitoring: 'supported',
      temperatureMonitoring: 'supported',
      printProgress: 'supported',
      fileManagement: 'supported',
      printControl: 'supported',
      motionControl: 'supported',
      heaterControl: 'supported',
      fanControl: 'supported',
      cameraSupport: profile.cameraEnabled ? 'supported' : 'unavailable',
      firmwareInfo: 'supported',
    };

    this.telemetry.manufacturer = profile.manufacturer ?? null;
    this.telemetry.model = profile.model ?? null;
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
        files: this.telemetry.files ? this.telemetry.files.slice() : null,
      },
      logs: this.logs.slice(0, 15),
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

  private validateTarget(): { ok: true } | { ok: false; error: string } {
    const hostCheck = validatePrinterHost(this.profile.host, {
      allowLoopback: this.options.allowLoopback,
    });
    if (!hostCheck.ok) return hostCheck;
    const portCheck = validatePrinterPort(this.profile.httpPort, 7125, {
      allowEphemeral: this.options.allowEphemeralPorts,
    });
    if (!portCheck.ok) return portCheck;
    return { ok: true };
  }

  private buildHeaders(hasJsonBody = false): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (hasJsonBody) headers['Content-Type'] = 'application/json';
    const key = this.options.getApiKey?.();
    if (key && key.trim()) {
      headers['X-Api-Key'] = key.trim();
    }
    return headers;
  }

  private async requestJson<T>(
    apiPath: string,
    method: 'GET' | 'POST' = 'GET',
    body?: Record<string, unknown>
  ): Promise<{ ok: true; data: T } | { ok: false; status?: number; error: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.httpTimeoutMs);
    try {
      const resp = await fetch(`http://${this.profile.host}:${this.profile.httpPort}${apiPath}`, {
        method,
        redirect: 'error',
        signal: controller.signal,
        headers: this.buildHeaders(Boolean(body)),
        body: body ? JSON.stringify(body) : undefined,
      });
      if (resp.status === 401 || resp.status === 403) {
        return {
          ok: false,
          status: resp.status,
          error: `Moonraker authentication failed (HTTP ${resp.status}). Provide a valid API key.`,
        };
      }
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          error: `Moonraker endpoint returned HTTP ${resp.status}.`,
        };
      }
      const data = (await resp.json()) as T;
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach Moonraker API.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async identify(): Promise<PrinterIdentifyInfo> {
    const infoRes = await this.requestJson<{
      result?: {
        hostname?: string;
        software_version?: string;
        state_message?: string;
        cpu_info?: string;
      };
    }>('/printer/info');
    if (infoRes.ok && infoRes.data?.result) {
      const r = infoRes.data.result;
      return {
        protocol: 'moonraker',
        manufacturer: this.profile.manufacturer ?? 'Klipper',
        model: this.profile.model ?? r.hostname ?? null,
        firmwareVersion: r.software_version ?? null,
      };
    }
    return {
      protocol: 'moonraker',
      manufacturer: this.profile.manufacturer ?? null,
      model: this.profile.model ?? null,
      firmwareVersion: null,
    };
  }

  public async testConnection(): Promise<PrinterTestResult> {
    const started = Date.now();
    const check = this.validateTarget();
    if (!check.ok) {
      return { ok: false, latencyMs: Date.now() - started, error: check.error };
    }
    const res = await this.requestJson<{
      result?: { hostname?: string; software_version?: string };
    }>('/printer/info');
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return { ok: false, latencyMs, error: res.error };
    }
    return {
      ok: true,
      latencyMs,
      info: {
        protocol: 'moonraker',
        manufacturer: this.profile.manufacturer ?? 'Klipper',
        model: this.profile.model ?? res.data?.result?.hostname ?? null,
        firmwareVersion: res.data?.result?.software_version ?? null,
      },
    };
  }

  public async listFiles(): Promise<PrinterFileEntry[]> {
    const res = await this.requestJson<{
      result?: Array<{ path?: string; size?: number; modified?: number }>;
    }>('/server/files/list?root=gcodes');
    if (!res.ok || !Array.isArray(res.data?.result)) return [];
    const files: PrinterFileEntry[] = res.data.result
      .filter((f) => f && typeof f.path === 'string')
      .slice(0, 40)
      .map((f) => ({
        name: String(f.path),
        sizeBytes: typeof f.size === 'number' ? f.size : undefined,
        modifiedAt:
          typeof f.modified === 'number' ? new Date(f.modified * 1000).toISOString() : undefined,
      }));
    this.telemetry = { ...this.telemetry, files };
    this.emit();
    return files;
  }

  private async pollOnce(): Promise<void> {
    if (this.disposed) return;
    const infoRes = await this.requestJson<{
      result?: { hostname?: string; software_version?: string; state?: string };
    }>('/printer/info');
    if (!infoRes.ok) {
      this.telemetry = {
        ...this.telemetry,
        connectionState: 'error',
        errorMessage: infoRes.error,
      };
      this.pushLog('error', infoRes.error);
      this.emit();
      return;
    }

    const queryRes = await this.requestJson<{
      result?: {
        status?: {
          extruder?: { temperature?: number; target?: number };
          heater_bed?: { temperature?: number; target?: number };
          print_stats?: {
            state?: string;
            filename?: string;
            print_duration?: number;
            info?: { current_layer?: number; total_layer?: number };
          };
          virtual_sdcard?: { progress?: number };
          display_status?: { progress?: number };
          fan?: { speed?: number };
          toolhead?: { position?: [number, number, number, number] };
        };
      };
    }>(
      '/printer/objects/query?heater_bed&extruder&print_stats&virtual_sdcard&display_status&fan&toolhead'
    );

    if (!queryRes.ok) {
      this.telemetry = {
        ...this.telemetry,
        connectionState: 'error',
        errorMessage: queryRes.error,
      };
      this.pushLog('error', queryRes.error);
      this.emit();
      return;
    }

    const now = new Date().toISOString();
    const status = queryRes.data?.result?.status ?? {};
    const extruder = status.extruder;
    const bed = status.heater_bed;
    const stats = status.print_stats;
    const vsd = status.virtual_sdcard;
    const disp = status.display_status;

    const nozzleTempC = toFinite(extruder?.temperature) ?? this.telemetry.nozzleTempC;
    const nozzleTargetC = toFinite(extruder?.target) ?? this.telemetry.nozzleTargetC;
    const bedTempC = toFinite(bed?.temperature) ?? this.telemetry.bedTempC;
    const bedTargetC = toFinite(bed?.target) ?? this.telemetry.bedTargetC;

    const rawProgress = toFinite(vsd?.progress ?? disp?.progress);
    const progressPct =
      rawProgress !== null ? Math.round(rawProgress * (rawProgress <= 1 ? 100 : 1)) : this.telemetry.progressPct;

    const fanRaw = toFinite(status.fan?.speed);
    const fanSpeedPct = fanRaw !== null ? Math.round(fanRaw * (fanRaw <= 1 ? 100 : 1)) : this.telemetry.fanSpeedPct;

    const posArr = Array.isArray(status.toolhead?.position) ? status.toolhead.position : null;
    const position = posArr
      ? {
          x: toFinite(posArr[0]),
          y: toFinite(posArr[1]),
          z: toFinite(posArr[2]),
        }
      : this.telemetry.position ?? null;

    const samples =
      extruder || bed
        ? [
            ...this.telemetry.samples,
            {
              ts: now,
              nozzleActual: nozzleTempC,
              nozzleTarget: nozzleTargetC,
              bedActual: bedTempC,
              bedTarget: bedTargetC,
            },
          ].slice(-MAX_TEMP_SAMPLES)
        : this.telemetry.samples;

    this.telemetry = {
      ...this.telemetry,
      connectionState: 'connected',
      jobState: stats?.state ? mapMoonrakerJobState(stats.state) : this.telemetry.jobState,
      manufacturer: this.profile.manufacturer ?? 'Klipper',
      model: this.profile.model ?? infoRes.data?.result?.hostname ?? this.telemetry.model,
      firmwareVersion: infoRes.data?.result?.software_version ?? this.telemetry.firmwareVersion,
      nozzleTempC,
      nozzleTargetC,
      bedTempC,
      bedTargetC,
      progressPct,
      elapsedSec: toFinite(stats?.print_duration) ?? this.telemetry.elapsedSec,
      currentLayer: toFinite(stats?.info?.current_layer) ?? this.telemetry.currentLayer,
      totalLayers: toFinite(stats?.info?.total_layer) ?? this.telemetry.totalLayers,
      fileName: stats?.filename || this.telemetry.fileName,
      fanSpeedPct,
      position,
      lastUpdatedAt: now,
      errorMessage: null,
      samples,
    };
    this.emit();
  }

  public async connect(): Promise<void> {
    if (this.disposed) return;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    const check = this.validateTarget();
    if (!check.ok) {
      this.telemetry = {
        ...this.telemetry,
        connectionState: 'error',
        errorMessage: check.error,
      };
      this.pushLog('error', check.error);
      this.emit();
      return;
    }

    this.telemetry = {
      ...this.telemetry,
      connectionState: 'connecting',
      errorMessage: null,
    };
    this.emit();

    await this.pollOnce();
    if (this.telemetry.connectionState === 'connected') {
      this.pushLog('info', `Connected to Moonraker at ${this.profile.host}:${this.profile.httpPort}.`);
      await this.listFiles();
      this.pollTimer = setInterval(() => {
        void this.pollOnce();
      }, this.options.pollIntervalMs);
    }
  }

  public disconnect(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.telemetry = {
      ...this.telemetry,
      connectionState: 'disconnected',
      errorMessage: null,
    };
    this.pushLog('info', 'Disconnected from Moonraker.');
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
      capabilities: this.capabilities,
    });
    if (!auth.allowed) {
      this.pushLog('warn', `Blocked ${command.type}: ${auth.reason}`);
      return auth;
    }

    let endpoint = '';
    let body: Record<string, unknown> | undefined;

    if (command.type === 'pause_print') {
      endpoint = '/printer/print/pause';
    } else if (command.type === 'resume_print') {
      endpoint = '/printer/print/resume';
    } else if (command.type === 'cancel_print') {
      endpoint = '/printer/print/cancel';
    } else if (command.type === 'start_print') {
      endpoint = '/printer/print/start';
      body = { filename: command.filename };
    } else if (command.type === 'emergency_stop') {
      endpoint = '/printer/emergency_stop';
    } else if (command.type === 'set_heaters') {
      const scripts: string[] = [];
      if (command.nozzleTargetC !== undefined) {
        scripts.push(`SET_HEATER_TEMPERATURE HEATER=extruder TARGET=${Math.round(command.nozzleTargetC)}`);
      }
      if (command.bedTargetC !== undefined) {
        scripts.push(`SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=${Math.round(command.bedTargetC)}`);
      }
      endpoint = '/printer/gcode/script';
      body = { script: scripts.join('\n') };
    } else if (command.type === 'set_fan') {
      const pwm = Math.round((command.speedPct / 100) * 255);
      endpoint = '/printer/gcode/script';
      body = { script: `M106 S${pwm}` };
    } else if (command.type === 'home_axes') {
      const script =
        command.axes === 'XYZ' ? 'G28' : `G28 ${command.axes}`;
      endpoint = '/printer/gcode/script';
      body = { script };
    } else {
      return {
        ...auth,
        allowed: false,
        code: 'INVALID_COMMAND',
        reason: `Command ${command.type} is not supported by Moonraker adapter.`,
      };
    }

    const res = await this.requestJson(endpoint, 'POST', body);
    if (!res.ok) {
      this.pushLog('error', `Command ${command.type} failed: ${res.error}`);
      return {
        ...auth,
        allowed: false,
        code: 'UPSTREAM_ERROR',
        reason: res.error,
        upstreamError: res.error,
      };
    }

    this.pushLog(
      'info',
      command.type === 'emergency_stop'
        ? 'Sent Moonraker firmware emergency_stop (/printer/emergency_stop). Sending this command does not guarantee physical safety.'
        : `Executed Moonraker command: ${command.type}.`
    );
    void this.pollOnce();
    return { ...auth, executed: true };
  }

  public async uploadGcodeFile(
    filename: string,
    content: Buffer,
    options: { confirmed?: boolean; emergencyStop?: boolean; startAfterUpload?: boolean }
  ): Promise<PrinterGcodeUploadResult> {
    const auth = authorizePrinterCommand(
      { type: 'upload_gcode', filename },
      {
        readOnlyPhase: this.readOnlyPhase,
        confirmed: options.confirmed,
        emergencyStop: options.emergencyStop,
        capabilities: this.capabilities,
      }
    );
    if (!auth.allowed) {
      this.pushLog('warn', `Blocked upload_gcode: ${auth.reason}`);
      return auth;
    }

    if (options.startAfterUpload) {
      const startAuth = authorizePrinterCommand(
        { type: 'start_print', filename },
        {
          readOnlyPhase: this.readOnlyPhase,
          confirmed: options.confirmed,
          emergencyStop: options.emergencyStop,
          capabilities: this.capabilities,
        }
      );
      if (!startAuth.allowed) {
        this.pushLog('warn', `Blocked start_print on upload: ${startAuth.reason}`);
        return startAuth;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(this.options.httpTimeoutMs, 15000));
    try {
      const form = new FormData();
      form.append('root', 'gcodes');
      if (options.startAfterUpload) {
        form.append('print', 'true');
      }
      const blob = new Blob([new Uint8Array(content)], { type: 'text/plain' });
      form.append('file', blob, filename);

      const headers: Record<string, string> = { Accept: 'application/json' };
      const key = this.options.getApiKey?.();
      if (key && key.trim()) {
        headers['X-Api-Key'] = key.trim();
      }

      const resp = await fetch(
        `http://${this.profile.host}:${this.profile.httpPort}/server/files/upload`,
        {
          method: 'POST',
          redirect: 'error',
          signal: controller.signal,
          headers,
          body: form,
        }
      );

      if (resp.status === 401 || resp.status === 403) {
        const msg = `Moonraker authentication failed on upload (HTTP ${resp.status}).`;
        this.pushLog('error', msg);
        return { ...auth, allowed: false, code: 'UPSTREAM_ERROR', reason: msg, upstreamError: msg };
      }
      if (!resp.ok) {
        const msg = `Moonraker upload failed with HTTP ${resp.status}.`;
        this.pushLog('error', msg);
        return { ...auth, allowed: false, code: 'UPSTREAM_ERROR', reason: msg, upstreamError: msg };
      }

      this.pushLog(
        'info',
        `Uploaded G-code "${filename}" to Moonraker${options.startAfterUpload ? ' and started print' : ''}.`
      );
      void this.listFiles();
      void this.pollOnce();
      return {
        ...auth,
        uploaded: true,
        remoteFilename: filename,
        startedPrint: Boolean(options.startAfterUpload),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Moonraker G-code upload failed.';
      this.pushLog('error', msg);
      return { ...auth, allowed: false, code: 'UPSTREAM_ERROR', reason: msg, upstreamError: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.listeners.clear();
  }
}
