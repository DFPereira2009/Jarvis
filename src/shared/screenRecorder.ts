export type RecordingQualityPresetId = '720p30' | '1080p30' | '1080p60' | 'native';

export interface RecordingQualityPreset {
  id: RecordingQualityPresetId;
  label: string;
  description: string;
  maxWidth: number | null;
  maxHeight: number | null;
  fps: number;
  videoBitsPerSecond: number;
  resourceNote: string;
}

export const RECORDING_QUALITY_PRESETS: RecordingQualityPreset[] = [
  {
    id: '720p30',
    label: '720p · 30 fps',
    description: '1280×720 · Balanced',
    maxWidth: 1280,
    maxHeight: 720,
    fps: 30,
    videoBitsPerSecond: 2_500_000,
    resourceNote: 'Low CPU/RAM usage · Smaller files (~19 MB/min)',
  },
  {
    id: '1080p30',
    label: '1080p · 30 fps',
    description: '1920×1080 · Standard',
    maxWidth: 1920,
    maxHeight: 1080,
    fps: 30,
    videoBitsPerSecond: 5_000_000,
    resourceNote: 'Recommended for most Windows 10/11 PCs (~38 MB/min)',
  },
  {
    id: '1080p60',
    label: '1080p · 60 fps',
    description: '1920×1080 · Smooth',
    maxWidth: 1920,
    maxHeight: 1080,
    fps: 60,
    videoBitsPerSecond: 8_000_000,
    resourceNote: 'Higher CPU/GPU usage (~60 MB/min)',
  },
  {
    id: 'native',
    label: 'Source Native · 30 fps',
    description: 'Display resolution · Crisp',
    maxWidth: null,
    maxHeight: null,
    fps: 30,
    videoBitsPerSecond: 10_000_000,
    resourceNote: 'Uses full monitor/window resolution · Larger files on 1440p/4K',
  },
];

export const PREFERRED_VIDEO_MIME_TYPES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

export function getQualityPreset(id: RecordingQualityPresetId | string | null | undefined): RecordingQualityPreset {
  return (
    RECORDING_QUALITY_PRESETS.find((preset) => preset.id === id) ??
    RECORDING_QUALITY_PRESETS[1]
  );
}

export function pickSupportedVideoMimeType(
  isTypeSupported?: (mime: string) => boolean
): string {
  const checker =
    typeof isTypeSupported === 'function'
      ? isTypeSupported
      : typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
        ? (mime: string) => MediaRecorder.isTypeSupported(mime)
        : null;

  if (!checker) {
    return 'video/webm';
  }
  for (const candidate of PREFERRED_VIDEO_MIME_TYPES) {
    try {
      if (checker(candidate)) {
        return candidate;
      }
    } catch {
      // continue checking fallbacks
    }
  }
  return 'video/webm';
}

export function formatRecordingDuration(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? Math.floor(elapsedMs) : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function formatBytesCompact(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function sanitizeDisplayFileName(raw: string, fallback = 'jarvis-capture'): string {
  const cleaned = String(raw || '')
    .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '-')
    .replace(/-+/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+/, '')
    .replace(/[.\s-]+$/, '')
    .slice(0, 80);
  return cleaned || fallback;
}

export function buildAutoRecordingFileName(
  kind: 'video' | 'screenshot',
  date: Date = new Date()
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return kind === 'screenshot'
    ? `jarvis-screenshot-${stamp}`
    : `jarvis-recording-${stamp}`;
}

export function computeTimerElapsedMs(params: {
  startedAtMs: number | null;
  pausedAtMs: number | null;
  accumulatedPausedMs: number;
  status: 'idle' | 'recording' | 'paused' | 'saving';
  nowMs?: number;
}): number {
  if (!params.startedAtMs || params.status === 'idle') return 0;
  const now = typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const ref = params.status === 'paused' && params.pausedAtMs ? params.pausedAtMs : now;
  return Math.max(0, ref - params.startedAtMs - Math.max(0, params.accumulatedPausedMs));
}

export interface RecorderCapabilities {
  screenCapture: boolean;
  windowCapture: boolean;
  multiMonitor: boolean;
  screenshot: boolean;
  microphoneAudio: boolean;
  systemAudioLoopback: boolean;
  systemAudioLoopbackNote: string;
  supportedFormat: string;
  supportedCodecs: string[];
  requiresExternalTools: boolean;
  localOnly: boolean;
  cloudUploadsEnabled: boolean;
  aiAutoSendEnabled: boolean;
}

export interface CaptureSourceItem {
  id: string;
  type: 'screen' | 'window';
  name: string;
  displayId: string | null;
  width: number | null;
  height: number | null;
  isPrimary: boolean;
  thumbnailDataUrl: string | null;
  appIconDataUrl: string | null;
}

export interface ActiveRecordingSession {
  sessionId: string;
  status: 'recording' | 'paused' | 'saving';
  sourceId: string;
  sourceType: 'screen' | 'window';
  sourceName: string;
  fileName: string;
  mimeType: string;
  qualityPreset: string;
  width: number | null;
  height: number | null;
  fps: number | null;
  includeMic: boolean;
  includeSystemAudio: boolean;
  bytesWritten: number;
  startedAt: string;
  elapsedMs: number;
}

export interface SavedRecordingItem {
  id: string;
  kind: 'video' | 'screenshot';
  title: string;
  fileName: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  durationMs: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  qualityPreset: string | null;
  sourceName: string;
  sourceType: 'screen' | 'window';
  includeMic: boolean;
  includeSystemAudio: boolean;
  interrupted: boolean;
  createdAt: string;
  updatedAt: string;
  exists: boolean;
}

export interface IndexWarning {
  code: string;
  message: string;
  backupPath?: string | null;
  detectedAt: string;
}

export interface PendingRecoveryItem {
  fileName: string;
  sessionId: string | null;
  sizeBytes: number;
  modifiedAt: string;
  headerValid: boolean;
  reason: string;
}

export const WEBM_SEEK_LIMITATION_NOTE =
  'Note: Streaming WebM recordings created by Chromium MediaRecorder may omit final duration and seek cues (EBML Cues) in some players. Jarvis keeps capture 100% native without FFmpeg or external binaries.';

export interface ScreenRecorderState {
  supported: boolean;
  platform: string;
  capabilities: RecorderCapabilities;
  recordingsDir: string;
  activeSession: ActiveRecordingSession | null;
  recordings: SavedRecordingItem[];
  indexWarning?: IndexWarning | null;
  pendingRecoveries?: PendingRecoveryItem[];
}

export interface ScreenRecorderSourcesResult {
  ok: boolean;
  error?: string;
  sources: CaptureSourceItem[];
}

export interface ScreenRecorderActionResult {
  ok: boolean;
  error?: string;
  warning?: string;
  cancelled?: boolean;
  aborted?: boolean;
  recovered?: boolean;
  preserved?: boolean;
  indexInconsistent?: boolean;
  reindexedCount?: number;
  reason?: string;
  exportedPath?: string;
  deletedId?: string;
  deletedFileName?: string;
  bytesWritten?: number;
  elapsedMs?: number;
  session?: ActiveRecordingSession;
  recording?: SavedRecordingItem;
  state?: ScreenRecorderState;
}

export interface ScreenRecorderChunkResult {
  ok: boolean;
  error?: string;
  bytes?: Uint8Array;
  offset?: number;
  totalSize?: number;
  eof?: boolean;
  mimeType?: string;
}

export interface RecorderShutdownRequest {
  requestId: string;
  reason: string;
}

export interface RecorderShutdownAckPayload {
  ok: boolean;
  status: 'stopped' | 'idle' | 'error';
  bytesWritten?: number;
  error?: string;
}

function readEbmlVint(bytes: Uint8Array, offset: number, maskFirstByte = true): { value: number; length: number; unknownSize: boolean } | null {
  if (offset >= bytes.byteLength) return null;
  const first = bytes[offset];
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    length += 1;
    mask >>= 1;
  }
  if (length > 8 || offset + length > bytes.byteLength) return null;
  let value = maskFirstByte ? first & (mask - 1) : first;
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + bytes[offset + i];
  }
  const unknownSize = maskFirstByte ? value === Math.pow(2, 7 * length) - 1 : false;
  return { value, length, unknownSize };
}

/**
 * Inspects an EBML container header and verifies that DocType is "webm".
 * Does NOT guarantee cluster integrity, duration, or seek cues.
 */
export function inspectWebmHeaderBytes(bytes: Uint8Array | null | undefined): {
  valid: boolean;
  docType: string | null;
  reason: string;
} {
  if (!bytes || bytes.byteLength < 12) {
    return {
      valid: false,
      docType: null,
      reason: `EBML/WebM header is truncated (${bytes?.byteLength ?? 0} bytes). Preserved without modification.`,
    };
  }
  if (bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) {
    return {
      valid: false,
      docType: null,
      reason: 'Missing EBML header signature (1A 45 DF A3). Preserved without modification.',
    };
  }
  const headerSizeInfo = readEbmlVint(bytes, 4, true);
  if (!headerSizeInfo || headerSizeInfo.unknownSize || headerSizeInfo.value <= 0) {
    return { valid: false, docType: null, reason: 'Malformed or truncated EBML header size.' };
  }
  const payloadStart = 4 + headerSizeInfo.length;
  if (payloadStart >= bytes.byteLength || headerSizeInfo.value > 4096) {
    return { valid: false, docType: null, reason: 'Invalid or incomplete EBML header payload.' };
  }
  const headerEnd = Math.min(bytes.byteLength, payloadStart + headerSizeInfo.value);
  let pos = payloadStart;
  let docType: string | null = null;

  while (pos < headerEnd) {
    const idInfo = readEbmlVint(bytes, pos, false);
    if (!idInfo || idInfo.length > 4) break;
    pos += idInfo.length;
    const sizeInfo = readEbmlVint(bytes, pos, true);
    if (!sizeInfo || sizeInfo.unknownSize) break;
    pos += sizeInfo.length;
    if (pos + sizeInfo.value > bytes.byteLength) {
      return { valid: false, docType: null, reason: 'Truncated element inside EBML header.' };
    }
    if (idInfo.value === 0x4282) {
      let str = '';
      for (let i = 0; i < sizeInfo.value; i += 1) {
        const ch = bytes[pos + i];
        if (ch === 0) break;
        str += String.fromCharCode(ch);
      }
      docType = str.trim();
      break;
    }
    pos += sizeInfo.value;
  }

  if (!docType) {
    return { valid: false, docType: null, reason: 'EBML header is missing a DocType declaration.' };
  }
  if (docType.toLowerCase() !== 'webm') {
    return { valid: false, docType, reason: `Unsupported EBML DocType "${docType}" (expected "webm").` };
  }
  return {
    valid: true,
    docType: 'webm',
    reason: 'Plausible EBML header with DocType "webm" detected. Cluster integrity, duration, and seek cues are NOT guaranteed.',
  };
}

export function hasValidWebmHeaderBytes(bytes: Uint8Array | null | undefined): boolean {
  return inspectWebmHeaderBytes(bytes).valid;
}

/**
 * Ensures a renderer shutdown ACK is sent at most once and truthfully reflects
 * whether pending chunks were drained and finalization succeeded.
 */
export function createSingleShotAckSender(
  sendAck: ((payload: RecorderShutdownAckPayload) => Promise<unknown> | unknown) | undefined
) {
  let sent = false;
  return {
    async send(payload: RecorderShutdownAckPayload): Promise<boolean> {
      if (sent) return false;
      sent = true;
      await sendAck?.(payload);
      return true;
    },
    wasSent(): boolean {
      return sent;
    },
  };
}

export function buildShutdownAckFromStopResult(
  stopResult: { ok: boolean; error?: string; bytesWritten?: number } | null | undefined,
  fallbackBytesWritten: number
): RecorderShutdownAckPayload {
  const bytesWritten = typeof stopResult?.bytesWritten === 'number'
    ? stopResult.bytesWritten
    : fallbackBytesWritten;
  if (stopResult && stopResult.ok) {
    return {
      ok: true,
      status: 'stopped',
      bytesWritten,
    };
  }
  return {
    ok: false,
    status: 'error',
    bytesWritten,
    error: stopResult?.error || 'Failed to finalize recording before shutdown.',
  };
}

/**
 * Tracks monotonically increasing request IDs so stale async preview reads
 * never overwrite a newer preview or run after the preview modal closes.
 */
export function createAsyncRequestGuard() {
  let currentId = 0;
  return {
    next(): number {
      currentId += 1;
      return currentId;
    },
    invalidate(): void {
      currentId += 1;
    },
    isCurrent(id: number): boolean {
      return id === currentId;
    },
  };
}

/**
 * Creates a synchronous single-flight execution lock to prevent double-clicks
 * from spawning duplicate capture streams or recording sessions.
 */
export function createSyncActionLock() {
  let locked = false;
  return {
    tryAcquire(): boolean {
      if (locked) return false;
      locked = true;
      return true;
    },
    release(): void {
      locked = false;
    },
    isLocked(): boolean {
      return locked;
    },
  };
}

/**
 * Decides what to do when a MediaRecorder chunk write returns a failure result
 * or throws/rejects over IPC. Always triggers a single controlled stop so the
 * UI never keeps pretending to record while dropping footage.
 */
export function evaluateChunkWriteOutcome(
  result: { ok: boolean; error?: string } | null | undefined,
  alreadyFailed: boolean
): { failed: boolean; shouldStopRecorder: boolean; errorMessage: string | null } {
  if (result && result.ok) {
    return { failed: false, shouldStopRecorder: false, errorMessage: null };
  }
  const errorMessage =
    result?.error || 'Failed while writing recording chunk to disk. Recording stopped to protect captured footage.';
  return {
    failed: true,
    shouldStopRecorder: !alreadyFailed,
    errorMessage,
  };
}

export function classifyCaptureError(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err || 'Unknown capture error');
  if (/NotAllowedError|Permission denied|Permission dismissed/i.test(raw)) {
    return 'Capture permission was denied or cancelled. Nothing was recorded.';
  }
  if (/NotFoundError|Requested device not found|no device/i.test(raw)) {
    return 'The selected screen, window, or microphone is unavailable.';
  }
  if (/NotReadableError|Could not start video source|Could not start audio source/i.test(raw)) {
    return 'The selected source could not be opened. Another app may be using it, or Windows blocked capture.';
  }
  if (/AbortError/i.test(raw)) {
    return 'Capture was interrupted before starting.';
  }
  if (/SecurityError/i.test(raw)) {
    return 'Screen capture is blocked by the browser security context.';
  }
  return raw;
}
