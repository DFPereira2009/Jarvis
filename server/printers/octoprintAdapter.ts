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

export interface OctoPrintAdapterOptions {
  allowLoopback?: boolean;
  allowEphemeralPorts?: boolean;
  httpTimeoutMs?: number;
  pollIntervalMs?: number;
  readOnlyPhase?: boolean;
  getApiKey?: () => string | null;
}

function toFinite(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function mapOctoPrintState(stateText: unknown, flags?: Record<string, boolean>): PrinterJobState {
  if (flags) {
    if (flags.printing) return 'printing';
    if (flags.paused || flags.pausing) return 'paused';
    if (flags.cancelling) return 'cancelled';
    if (flags.error) return 'error';
    if (flags.ready || flags.operational) return 'idle';
  }
  const s = String(stateText ?? '').toLowerCase();
  if (s.includes('printing')) return 'printing';
  if (s.includes('paused')) return 'paused';
  if (s.includes('error')) return 'error';
  if (s.includes('operational') || s.includes('ready')) return 'idle';
  return 'unknown';
}

export class OctoPrintAdapter implements PrinterAdapter {
  public readonly profile: PrinterProfile;
  public readonly capabilities: PrinterCapabilities;
  public readonly capabilityDetails: PrinterCapabilityDescriptor;
  public readonly readOnlyPhase: boolean;

  private readonly options: Omit<Required<OctoPrintAdapterOptions>, 'getApiKey'> & {
    getApiKey?: () => string | null;
  };
  private telemetry: PrinterTelemetry = createEmptyTelemetry();
  private listeners = new Set<(snapshot: PrinterRuntimeSnapshot) => void>();
  private logs: PrinterDeviceLogEntry[] = [];
  private pollTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(profile: PrinterProfile, options: OctoPrintAdapterOptions = {}) {
    this.profile = { ...profile };
    this.readOnlyPhase = options.readOnlyPhase ?? profile.readOnlyMode ?? true;
    this.options = {
      allowLoopback: options.allowLoopback ?? false,
      allowEphemeralPorts: options.allowEphemeralPorts ?? false,
      httpTimeoutMs: options.httpTimeoutMs ?? 3000,
      pollIntervalMs: options.pollIntervalMs ?? 4000,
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
      fanControl: false,
      motionControl: allowWrites,
      emergencyStop: false,
      emergencyStopSemantics: 'unsupported',
    };

    this.capabilityDetails = {
      statusMonitoring: 'supported',
      temperatureMonitoring: 'supported',
      printProgress: 'supported',
      fileManagement: 'supported',
      printControl: 'supported',
      motionControl: 'supported',
      heaterControl: 'supported',
      fanControl: 'unsupported',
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
    const portCheck = validatePrinterPort(this.profile.httpPort, 5000, {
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
          error: `OctoPrint authentication failed (HTTP ${resp.status}). Provide a valid X-Api-Key.`,
        };
      }
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          error: `OctoPrint endpoint returned HTTP ${resp.status}.`,
        };
      }
      if (resp.status === 204) {
        return { ok: true, data: {} as T };
      }
      const data = (await resp.json()) as T;
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach OctoPrint API.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async identify(): Promise<PrinterIdentifyInfo> {
    const verRes = await this.requestJson<{ server?: string; text?: string }>('/api/version');
    return {
      protocol: 'octoprint',
      manufacturer: this.profile.manufacturer ?? null,
      model: this.profile.model ?? null,
      firmwareVersion: verRes.ok ? verRes.data?.text ?? verRes.data?.server ?? null : null,
    };
  }

  public async testConnection(): Promise<PrinterTestResult> {
    const started = Date.now();
    const check = this.validateTarget();
    if (!check.ok) {
      return { ok: false, latencyMs: Date.now() - started, error: check.error };
    }
    const verRes = await this.requestJson<{ server?: string; text?: string }>('/api/version');
    const latencyMs = Date.now() - started;
    if (!verRes.ok) {
      return { ok: false, latencyMs, error: verRes.error };
    }
    return {
      ok: true,
      latencyMs,
      info: {
        protocol: 'octoprint',
        manufacturer: this.profile.manufacturer ?? null,
        model: this.profile.model ?? null,
        firmwareVersion: verRes.data?.text ?? verRes.data?.server ?? null,
      },
    };
  }

  public async listFiles(): Promise<PrinterFileEntry[]> {
    const res = await this.requestJson<{
      files?: Array<{ name?: string; path?: string; size?: number; date?: number }>;
    }>('/api/files/local');
    if (!res.ok || !Array.isArray(res.data?.files)) return [];
    const files: PrinterFileEntry[] = res.data.files
      .filter((f) => f && (f.name || f.path))
      .slice(0, 40)
      .map((f) => ({
        name: String(f.path || f.name),
        sizeBytes: typeof f.size === 'number' ? f.size : undefined,
        modifiedAt:
          typeof f.date === 'number' ? new Date(f.date * 1000).toISOString() : undefined,
      }));
    this.telemetry = { ...this.telemetry, files };
    this.emit();
    return files;
  }

  private async pollOnce(): Promise<void> {
    if (this.disposed) return;
    const verRes = await this.requestJson<{ server?: string; text?: string }>('/api/version');
    if (!verRes.ok) {
      this.telemetry = {
        ...this.telemetry,
        connectionState: 'error',
        errorMessage: verRes.error,
      };
      this.pushLog('error', verRes.error);
      this.emit();
      return;
    }

    const [printerRes, jobRes] = await Promise.all([
      this.requestJson<{
        state?: { text?: string; flags?: Record<string, boolean> };
        temperature?: {
          tool0?: { actual?: number; target?: number };
          bed?: { actual?: number; target?: number };
        };
      }>('/api/printer'),
      this.requestJson<{
        job?: { file?: { name?: string | null } };
        progress?: { completion?: number | null; printTime?: number | null; printTimeLeft?: number | null };
        state?: string;
      }>('/api/job'),
    ]);

    const now = new Date().toISOString();
    let nozzleTempC = this.telemetry.nozzleTempC;
    let nozzleTargetC = this.telemetry.nozzleTargetC;
    let bedTempC = this.telemetry.bedTempC;
    let bedTargetC = this.telemetry.bedTargetC;
    let jobState: PrinterJobState = this.telemetry.jobState;
    let sawTemp = false;

    if (printerRes.ok) {
      const temp = printerRes.data?.temperature;
      if (temp?.tool0) {
        nozzleTempC = toFinite(temp.tool0.actual) ?? nozzleTempC;
        nozzleTargetC = toFinite(temp.tool0.target) ?? nozzleTargetC;
        sawTemp = true;
      }
      if (temp?.bed) {
        bedTempC = toFinite(temp.bed.actual) ?? bedTempC;
        bedTargetC = toFinite(temp.bed.target) ?? bedTargetC;
        sawTemp = true;
      }
      jobState = mapOctoPrintState(printerRes.data?.state?.text, printerRes.data?.state?.flags);
    } else if (printerRes.status === 409) {
      // OctoPrint returns 409 Conflict when serial printer isn't connected yet
      jobState = 'idle';
    }

    let fileName = this.telemetry.fileName;
    let progressPct = this.telemetry.progressPct;
    let elapsedSec = this.telemetry.elapsedSec;
    let remainingSec = this.telemetry.remainingSec;

    if (jobRes.ok) {
      fileName = jobRes.data?.job?.file?.name || fileName;
      const comp = toFinite(jobRes.data?.progress?.completion);
      if (comp !== null) progressPct = Math.round(comp);
      elapsedSec = toFinite(jobRes.data?.progress?.printTime) ?? elapsedSec;
      remainingSec = toFinite(jobRes.data?.progress?.printTimeLeft) ?? remainingSec;
      if (jobState === 'unknown' && jobRes.data?.state) {
        jobState = mapOctoPrintState(jobRes.data.state);
      }
    }

    const samples = sawTemp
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
      jobState,
      manufacturer: this.profile.manufacturer ?? this.telemetry.manufacturer,
      model: this.profile.model ?? this.telemetry.model,
      firmwareVersion: verRes.data?.text ?? verRes.data?.server ?? this.telemetry.firmwareVersion,
      nozzleTempC,
      nozzleTargetC,
      bedTempC,
      bedTargetC,
      progressPct,
      elapsedSec,
      remainingSec,
      fileName,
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
      this.pushLog('info', `Connected to OctoPrint at ${this.profile.host}:${this.profile.httpPort}.`);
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
    this.pushLog('info', 'Disconnected from OctoPrint.');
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

    let res: { ok: true; data: unknown } | { ok: false; status?: number; error: string };
    if (command.type === 'pause_print') {
      res = await this.requestJson('/api/job', 'POST', { command: 'pause', action: 'pause' });
    } else if (command.type === 'resume_print') {
      res = await this.requestJson('/api/job', 'POST', { command: 'pause', action: 'resume' });
    } else if (command.type === 'cancel_print') {
      res = await this.requestJson('/api/job', 'POST', { command: 'cancel' });
    } else if (command.type === 'start_print') {
      res = await this.requestJson(
        `/api/files/local/${encodeURIComponent(command.filename)}`,
        'POST',
        { command: 'select', print: true }
      );
    } else if (command.type === 'set_heaters') {
      res = { ok: true, data: {} };
      if (command.nozzleTargetC !== undefined) {
        const r1 = await this.requestJson('/api/printer/tool', 'POST', {
          command: 'target',
          targets: { tool0: Math.round(command.nozzleTargetC) },
        });
        if (!r1.ok) res = r1;
      }
      if (res.ok && command.bedTargetC !== undefined) {
        res = await this.requestJson('/api/printer/bed', 'POST', {
          command: 'target',
          target: Math.round(command.bedTargetC),
        });
      }
    } else if (command.type === 'home_axes') {
      const axes =
        command.axes === 'XYZ' ? ['x', 'y', 'z'] : [command.axes.toLowerCase()];
      res = await this.requestJson('/api/printer/printhead', 'POST', {
        command: 'home',
        axes,
      });
    } else {
      return {
        ...auth,
        allowed: false,
        code: 'INVALID_COMMAND',
        reason: `Command ${command.type} is not supported by OctoPrint adapter.`,
      };
    }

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

    this.pushLog('info', `Executed OctoPrint command: ${command.type}.`);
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
      if (options.startAfterUpload) {
        form.append('select', 'true');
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
        `http://${this.profile.host}:${this.profile.httpPort}/api/files/local`,
        {
          method: 'POST',
          redirect: 'error',
          signal: controller.signal,
          headers,
          body: form,
        }
      );

      if (resp.status === 401 || resp.status === 403) {
        const msg = `OctoPrint authentication failed on upload (HTTP ${resp.status}).`;
        this.pushLog('error', msg);
        return { ...auth, allowed: false, code: 'UPSTREAM_ERROR', reason: msg, upstreamError: msg };
      }
      if (!resp.ok) {
        const msg = `OctoPrint upload failed with HTTP ${resp.status}.`;
        this.pushLog('error', msg);
        return { ...auth, allowed: false, code: 'UPSTREAM_ERROR', reason: msg, upstreamError: msg };
      }

      this.pushLog(
        'info',
        `Uploaded G-code "${filename}" to OctoPrint${options.startAfterUpload ? ' and started print' : ''}.`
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
      const msg = err instanceof Error ? err.message : 'OctoPrint G-code upload failed.';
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
