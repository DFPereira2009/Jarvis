import type {
  PrinterCapabilities,
  PrinterCapabilityDescriptor,
  PrinterDeviceLogEntry,
  PrinterFileEntry,
  PrinterJobState,
  PrinterProfile,
  PrinterRuntimeSnapshot,
  PrinterTelemetry,
  PrinterTempSample,
  PrinterWriteCommand,
} from '../../src/shared/types';
import type { CommandAuthResult } from './security';

export const MAX_TEMP_SAMPLES = 120;

export interface PrinterIdentifyInfo {
  protocol: string;
  manufacturer: string | null;
  model: string | null;
  firmwareVersion: string | null;
}

export interface PrinterTestResult {
  ok: boolean;
  latencyMs: number;
  info?: PrinterIdentifyInfo;
  error?: string;
}

export interface PrinterCommandExecutionResult extends CommandAuthResult {
  executed?: boolean;
  upstreamError?: string;
}

export interface PrinterGcodeUploadResult extends CommandAuthResult {
  uploaded?: boolean;
  remoteFilename?: string;
  startedPrint?: boolean;
  upstreamError?: string;
}

export interface PrinterAdapter {
  readonly profile: PrinterProfile;
  readonly capabilities: PrinterCapabilities;
  readonly capabilityDetails: PrinterCapabilityDescriptor;
  readonly readOnlyPhase: boolean;
  connect(): Promise<void>;
  disconnect(): void;
  identify?(): Promise<PrinterIdentifyInfo>;
  testConnection?(): Promise<PrinterTestResult>;
  listFiles?(): Promise<PrinterFileEntry[]>;
  getSnapshot(): PrinterRuntimeSnapshot;
  getLogs?(): PrinterDeviceLogEntry[];
  onUpdate(listener: (snapshot: PrinterRuntimeSnapshot) => void): () => void;
  executeCommand(
    command: PrinterWriteCommand,
    options: { confirmed?: boolean; emergencyStop?: boolean }
  ): Promise<PrinterCommandExecutionResult>;
  uploadGcodeFile?(
    filename: string,
    content: Buffer,
    options: { confirmed?: boolean; emergencyStop?: boolean; startAfterUpload?: boolean }
  ): Promise<PrinterGcodeUploadResult>;
  dispose(): void;
}

export function createEmptyTelemetry(): PrinterTelemetry {
  return {
    connectionState: 'disconnected',
    jobState: 'unknown',
    manufacturer: null,
    model: null,
    firmwareVersion: null,
    nozzleTempC: null,
    nozzleTargetC: null,
    bedTempC: null,
    bedTargetC: null,
    progressPct: null,
    elapsedSec: null,
    remainingSec: null,
    currentLayer: null,
    totalLayers: null,
    fileName: null,
    fanSpeedPct: null,
    position: null,
    files: null,
    lastUpdatedAt: null,
    errorMessage: null,
    samples: [],
  };
}

function toFiniteNumber(value: unknown, min = -Infinity, max = Infinity): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(max, Math.max(min, value));
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return Math.min(max, Math.max(min, parsed));
    }
  }
  return null;
}

function toNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeJobState(rawState: unknown): PrinterJobState | null {
  if (typeof rawState === 'string') {
    const lower = rawState.trim().toLowerCase();
    if (lower.includes('printing') || lower === 'busy') return 'printing';
    if (lower.includes('pause')) return 'paused';
    if (lower.includes('complete') || lower.includes('finish') || lower === 'done') return 'completed';
    if (lower.includes('cancel') || lower.includes('abort') || lower.includes('stop')) return 'cancelled';
    if (lower.includes('error') || lower.includes('fail') || lower.includes('fault')) return 'error';
    if (lower.includes('idle') || lower.includes('ready') || lower.includes('standby')) return 'idle';
  }
  // Common numeric status codes on Creality stock firmware payloads:
  // 0 = idle/standby, 1 = printing, 2 = completed, 3 = failed/error, 4 = cancelled, 5 = paused
  const numeric = toFiniteNumber(rawState);
  if (numeric !== null) {
    switch (Math.trunc(numeric)) {
      case 0:
        return 'idle';
      case 1:
        return 'printing';
      case 2:
        return 'completed';
      case 3:
        return 'error';
      case 4:
        return 'cancelled';
      case 5:
        return 'paused';
      default:
        return 'unknown';
    }
  }
  return null;
}

export function parseCrealityInfo(raw: unknown): {
  model: string | null;
  firmwareVersion: string | null;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { model: null, firmwareVersion: null };
  }
  const data = raw as Record<string, unknown>;
  const model =
    toNonEmptyString(data.model) ??
    toNonEmptyString(data.productModel) ??
    toNonEmptyString(data.printerName) ??
    toNonEmptyString(data.hostname);
  const firmwareVersion =
    toNonEmptyString(data.modelVersion) ??
    toNonEmptyString(data.firmwareVersion) ??
    toNonEmptyString(data.version) ??
    toNonEmptyString(data.softwareVersion);
  return { model, firmwareVersion };
}

/**
 * Normalizes a Creality stock-firmware JSON telemetry delta onto the previous snapshot.
 * Missing fields remain null (or retain the last real reported value) — never simulated.
 */
export function normalizeCrealityTelemetry(
  raw: unknown,
  previous: PrinterTelemetry,
  nowIso = new Date().toISOString()
): { telemetry: PrinterTelemetry; changed: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { telemetry: previous, changed: false };
  }
  const payload = raw as Record<string, unknown>;
  const source =
    payload.params && typeof payload.params === 'object' && !Array.isArray(payload.params)
      ? (payload.params as Record<string, unknown>)
      : payload;

  const model =
    toNonEmptyString(source.model) ??
    toNonEmptyString(source.productModel) ??
    previous.model;
  const firmwareVersion =
    toNonEmptyString(source.modelVersion) ??
    toNonEmptyString(source.firmwareVersion) ??
    previous.firmwareVersion;

  const nozzleTempC =
    toFiniteNumber(source.nozzleTemp, -20, 500) ?? previous.nozzleTempC;
  const nozzleTargetC =
    toFiniteNumber(source.targetNozzleTemp, 0, 500) ?? previous.nozzleTargetC;
  const bedTempC =
    toFiniteNumber(source.bedTemp0 ?? source.bedTemp, -20, 200) ?? previous.bedTempC;
  const bedTargetC =
    toFiniteNumber(source.targetBedTemp0 ?? source.targetBedTemp, 0, 200) ??
    previous.bedTargetC;

  const rawProgress = toFiniteNumber(source.printProgress, 0, 100);
  const progressPct = rawProgress !== null ? Math.round(rawProgress) : previous.progressPct;

  const elapsedSec =
    toFiniteNumber(source.printJobTime, 0, 10_000_000) ?? previous.elapsedSec;
  const remainingSec =
    toFiniteNumber(source.printLeftTime, 0, 10_000_000) ?? previous.remainingSec;

  const rawLayer = toFiniteNumber(source.layer, 0, 100_000);
  const currentLayer = rawLayer !== null ? Math.trunc(rawLayer) : previous.currentLayer;

  const rawTotalLayer = toFiniteNumber(source.TotalLayer ?? source.totalLayer, 0, 100_000);
  const totalLayers = rawTotalLayer !== null ? Math.trunc(rawTotalLayer) : previous.totalLayers;

  const rawFile =
    toNonEmptyString(source.printFileName) ??
    toNonEmptyString(source.fileName);
  const fileName = rawFile
    ? rawFile.split(/[\\/]/).pop() || rawFile
    : previous.fileName;

  const rawFan = toFiniteNumber(source.fanPct ?? source.modelFanPct ?? source.fanSpeed, 0, 100);
  const fanSpeedPct = rawFan !== null ? Math.round(rawFan) : previous.fanSpeedPct;

  const parsedJobState = normalizeJobState(source.state ?? source.deviceState ?? source.printState);
  const jobState = parsedJobState ?? previous.jobState;

  const sawTempUpdate =
    'nozzleTemp' in source ||
    'targetNozzleTemp' in source ||
    'bedTemp0' in source ||
    'bedTemp' in source ||
    'targetBedTemp0' in source ||
    'targetBedTemp' in source;

  const samples: PrinterTempSample[] = sawTempUpdate
    ? [
        ...previous.samples,
        {
          ts: nowIso,
          nozzleActual: nozzleTempC,
          nozzleTarget: nozzleTargetC,
          bedActual: bedTempC,
          bedTarget: bedTargetC,
        },
      ].slice(-MAX_TEMP_SAMPLES)
    : previous.samples;

  const recognizedAny =
    sawTempUpdate ||
    'printProgress' in source ||
    'printLeftTime' in source ||
    'printJobTime' in source ||
    'printFileName' in source ||
    'fileName' in source ||
    'layer' in source ||
    'TotalLayer' in source ||
    'totalLayer' in source ||
    'state' in source ||
    'deviceState' in source ||
    'printState' in source ||
    'model' in source ||
    'modelVersion' in source ||
    'fanPct' in source ||
    'modelFanPct' in source ||
    'fanSpeed' in source;

  if (!recognizedAny) {
    return { telemetry: previous, changed: false };
  }

  return {
    changed: true,
    telemetry: {
      ...previous,
      model,
      firmwareVersion,
      nozzleTempC,
      nozzleTargetC,
      bedTempC,
      bedTargetC,
      progressPct,
      elapsedSec,
      remainingSec,
      currentLayer,
      totalLayers,
      fileName,
      fanSpeedPct,
      jobState,
      lastUpdatedAt: nowIso,
      errorMessage: null,
      samples,
    },
  };
}
