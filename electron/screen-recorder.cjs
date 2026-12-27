const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const RECORDING_ID_REGEX = /^[a-zA-Z0-9_-]{4,80}$/;
const PARTIAL_FILENAME_REGEX = /^[a-zA-Z0-9_-]{4,80}\.part$/;
const SOURCE_ID_REGEX = /^(screen|window):[a-zA-Z0-9._:-]{1,240}$/;
const ALLOWED_EXTENSIONS = new Set(['.webm', '.png', '.jpg', '.jpeg']);
const VIDEO_EXTENSIONS = new Set(['.webm']);
const JPEG_EXTENSIONS = new Set(['.jpg', '.jpeg']);
const PNG_EXTENSIONS = new Set(['.png']);
const ALLOWED_VIDEO_MIME_TYPES = new Set([
  'video/webm',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
]);
const ALLOWED_IMAGE_MIME_MAP = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
]);

const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

const MAX_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MB per IPC chunk
const MAX_READ_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB per preview read chunk
const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB per screenshot
const MAX_RECORDING_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB safety cap
const MAX_FILENAME_BASE_LENGTH = 80;

function validateRecordingId(rawId) {
  if (typeof rawId !== 'string') {
    return { ok: false, error: 'Recording ID must be a string.' };
  }
  const trimmed = rawId.trim();
  if (!RECORDING_ID_REGEX.test(trimmed)) {
    return { ok: false, error: 'Invalid recording ID format.' };
  }
  return { ok: true, id: trimmed };
}

function validateSourceId(rawSourceId) {
  if (typeof rawSourceId !== 'string') {
    return { ok: false, error: 'Capture source ID must be a string.' };
  }
  const trimmed = rawSourceId.trim();
  if (!trimmed || trimmed.length > 256 || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { ok: false, error: 'Invalid capture source ID.' };
  }
  if (!SOURCE_ID_REGEX.test(trimmed)) {
    return {
      ok: false,
      error: 'Capture source ID must be a valid Electron screen: or window: source identifier.',
    };
  }
  return {
    ok: true,
    sourceId: trimmed,
    sourceType: trimmed.startsWith('window:') ? 'window' : 'screen',
  };
}

function getCompatibleExportExtensions(sourceExt, kind) {
  const ext = String(sourceExt || '').toLowerCase();
  if (kind === 'video' || VIDEO_EXTENSIONS.has(ext)) {
    return VIDEO_EXTENSIONS;
  }
  if (PNG_EXTENSIONS.has(ext)) {
    return PNG_EXTENSIONS;
  }
  if (JPEG_EXTENSIONS.has(ext)) {
    return JPEG_EXTENSIONS;
  }
  return new Set([ext || '.webm']);
}

function readEbmlVint(buffer, offset, maskFirstByte = true) {
  if (offset >= buffer.length) return null;
  const first = buffer[offset];
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    length += 1;
    mask >>= 1;
  }
  if (length > 8 || offset + length > buffer.length) return null;
  let value = maskFirstByte ? first & (mask - 1) : first;
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + buffer[offset + i];
  }
  // Check EBML "unknown size" sentinel (all value bits set to 1)
  const unknownSize = maskFirstByte ? value === Math.pow(2, 7 * length) - 1 : false;
  return { value, length, unknownSize };
}

function inspectWebmEbmlHeader(buffer) {
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) {
    return { valid: false, docType: null, reason: 'Buffer is missing or unreadable.' };
  }
  if (buffer.length < 12) {
    return {
      valid: false,
      docType: null,
      reason: `EBML/WebM header is truncated (${buffer.length} bytes). Preserved without modification.`,
    };
  }
  if (buffer[0] !== 0x1a || buffer[1] !== 0x45 || buffer[2] !== 0xdf || buffer[3] !== 0xa3) {
    return {
      valid: false,
      docType: null,
      reason: 'Missing EBML header signature (1A 45 DF A3). Preserved without modification.',
    };
  }

  const headerSizeInfo = readEbmlVint(buffer, 4, true);
  if (!headerSizeInfo || headerSizeInfo.unknownSize || headerSizeInfo.value <= 0) {
    return {
      valid: false,
      docType: null,
      reason: 'Malformed or truncated EBML header size. Preserved without modification.',
    };
  }

  const payloadStart = 4 + headerSizeInfo.length;
  if (payloadStart >= buffer.length || headerSizeInfo.value > 4096) {
    return {
      valid: false,
      docType: null,
      reason: 'Invalid or incomplete EBML header payload. Preserved without modification.',
    };
  }

  const headerEnd = Math.min(buffer.length, payloadStart + headerSizeInfo.value);
  let pos = payloadStart;
  let docType = null;

  while (pos < headerEnd) {
    const idInfo = readEbmlVint(buffer, pos, false);
    if (!idInfo || idInfo.length > 4) break;
    pos += idInfo.length;
    const sizeInfo = readEbmlVint(buffer, pos, true);
    if (!sizeInfo || sizeInfo.unknownSize) break;
    pos += sizeInfo.length;
    if (pos + sizeInfo.value > buffer.length) {
      return {
        valid: false,
        docType: null,
        reason: 'Truncated element inside EBML header. Preserved without modification.',
      };
    }
    if (idInfo.value === 0x4282) {
      // DocType element (ASCII string)
      const slice = buffer.subarray(pos, pos + sizeInfo.value);
      docType = Buffer.from(slice).toString('ascii').replace(/\0+$/, '').trim();
      break;
    }
    pos += sizeInfo.value;
  }

  if (!docType) {
    return {
      valid: false,
      docType: null,
      reason: 'EBML header is missing a DocType declaration. Preserved without modification.',
    };
  }
  if (docType.toLowerCase() !== 'webm') {
    return {
      valid: false,
      docType,
      reason: `Unsupported EBML DocType "${docType}" (expected "webm"). Preserved without modification.`,
    };
  }
  return {
    valid: true,
    docType: 'webm',
    reason: 'Plausible EBML header with DocType "webm" detected. Cluster integrity, duration, and seek cues are NOT guaranteed until verified in a media player.',
  };
}

function hasValidWebmHeader(buffer) {
  return inspectWebmEbmlHeader(buffer).valid;
}

function sanitizeText(value, maxLen = 160) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function stripAllowedExtension(rawName) {
  const lower = rawName.toLowerCase();
  for (const ext of ALLOWED_EXTENSIONS) {
    if (lower.endsWith(ext)) {
      return rawName.slice(0, -ext.length);
    }
  }
  return rawName;
}

function sanitizeRecordingName(rawName, fallbackBase = 'jarvis-capture') {
  const raw = typeof rawName === 'string' ? rawName : '';
  const withoutExt = stripAllowedExtension(raw);
  let cleaned = withoutExt
    .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '-')
    .replace(/-+/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+/, '')
    .replace(/[.\s-]+$/, '');

  if (!cleaned) {
    cleaned = fallbackBase;
  }

  cleaned = cleaned.slice(0, MAX_FILENAME_BASE_LENGTH).replace(/[.\s]+$/, '');
  if (!cleaned) {
    cleaned = fallbackBase;
  }

  const stemUpper = cleaned.split('.')[0].toUpperCase();
  if (WINDOWS_RESERVED_NAMES.has(stemUpper)) {
    cleaned = `capture-${cleaned}`.slice(0, MAX_FILENAME_BASE_LENGTH);
  }

  return cleaned;
}

function buildUniqueFileName(recordingsDir, baseName, ext, fsImpl = fs) {
  const safeExt = ALLOWED_EXTENSIONS.has(ext.toLowerCase()) ? ext.toLowerCase() : '.webm';
  const safeBase = sanitizeRecordingName(baseName, 'jarvis-capture');
  let candidate = `${safeBase}${safeExt}`;
  let counter = 2;
  while (fsImpl.existsSync(path.join(recordingsDir, candidate))) {
    const suffix = `-${counter}`;
    const trimmedBase = safeBase.slice(0, Math.max(1, MAX_FILENAME_BASE_LENGTH - suffix.length));
    candidate = `${trimmedBase}${suffix}${safeExt}`;
    counter += 1;
    if (counter > 9999) {
      candidate = `${safeBase.slice(0, 40)}-${crypto.randomBytes(4).toString('hex')}${safeExt}`;
      break;
    }
  }
  return candidate;
}

function safeLstat(fsImpl, targetPath) {
  try {
    return { exists: true, stat: fsImpl.lstatSync(targetPath), error: null };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, stat: null, error: null };
    }
    return { exists: false, stat: null, error: err };
  }
}

function resolveSafeRecordingsDir(dataDir, recordingsDir, fsImpl = fs) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    return { ok: false, error: 'Data directory is unavailable.' };
  }
  if (typeof recordingsDir !== 'string' || !recordingsDir.trim()) {
    return { ok: false, error: 'Recordings directory is unavailable.' };
  }
  const baseData = path.resolve(dataDir);
  const resolvedRec = path.resolve(recordingsDir);
  const dataPrefix = baseData.endsWith(path.sep) ? baseData : `${baseData}${path.sep}`;
  if (resolvedRec !== baseData && !resolvedRec.startsWith(dataPrefix)) {
    return { ok: false, error: 'Recordings directory escapes authorized data directory.' };
  }
  try {
    const recInfo = safeLstat(fsImpl, resolvedRec);
    if (recInfo.error) {
      return { ok: false, error: 'Unable to validate recordings directory path.' };
    }
    if (recInfo.exists) {
      if (recInfo.stat.isSymbolicLink()) {
        return { ok: false, error: 'Symbolic links or junctions are not allowed as the recordings directory.' };
      }
      if (!recInfo.stat.isDirectory()) {
        return { ok: false, error: 'Recordings path is not a directory.' };
      }
    }
    const baseInfo = safeLstat(fsImpl, baseData);
    if (baseInfo.error) {
      return { ok: false, error: 'Unable to validate data directory path.' };
    }
    if (typeof fsImpl.realpathSync === 'function' && baseInfo.exists && recInfo.exists) {
      const realData = fsImpl.realpathSync(baseData);
      const realRec = fsImpl.realpathSync(resolvedRec);
      const realPrefix = realData.endsWith(path.sep) ? realData : `${realData}${path.sep}`;
      if (realRec !== realData && !realRec.startsWith(realPrefix)) {
        return { ok: false, error: 'Recordings directory resolves outside authorized data directory.' };
      }
    }
  } catch {
    return { ok: false, error: 'Unable to validate recordings directory path.' };
  }
  return { ok: true, recordingsDir: resolvedRec };
}

function resolveSafeRecordingPath(recordingsDir, fileName, fsImpl = fs, dataDir = null) {
  if (typeof recordingsDir !== 'string' || !recordingsDir.trim()) {
    return { ok: false, error: 'Recordings directory is unavailable.' };
  }
  if (dataDir) {
    const dirCheck = resolveSafeRecordingsDir(dataDir, recordingsDir, fsImpl);
    if (!dirCheck.ok) return dirCheck;
  }
  if (typeof fileName !== 'string' || !fileName.trim()) {
    return { ok: false, error: 'Recording filename is required.' };
  }
  if (
    fileName.includes('..') ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    path.isAbsolute(fileName) ||
    /[\u0000-\u001F\u007F]/.test(fileName)
  ) {
    return { ok: false, error: 'Invalid recording filename path.' };
  }
  const baseDir = path.resolve(recordingsDir);
  const resolved = path.resolve(baseDir, fileName);
  const prefix = baseDir.endsWith(path.sep) ? baseDir : `${baseDir}${path.sep}`;
  if (!resolved.startsWith(prefix)) {
    return { ok: false, error: 'Recording path escapes managed directory.' };
  }
  try {
    const dirInfo = safeLstat(fsImpl, baseDir);
    if (dirInfo.error) {
      return { ok: false, error: 'Unable to validate recordings directory path.' };
    }
    if (dirInfo.exists) {
      if (dirInfo.stat.isSymbolicLink()) {
        return { ok: false, error: 'Symbolic links or junctions are not allowed as the recordings directory.' };
      }
      if (!dirInfo.stat.isDirectory()) {
        return { ok: false, error: 'Recordings path is not a directory.' };
      }
    }
    // Directly call lstatSync (never gated by existsSync) so dangling symlinks are caught and rejected
    const targetInfo = safeLstat(fsImpl, resolved);
    if (targetInfo.error) {
      return { ok: false, error: 'Unable to validate recording file path.' };
    }
    if (targetInfo.exists) {
      if (targetInfo.stat.isSymbolicLink()) {
        return { ok: false, error: 'Symbolic links are not allowed in recordings directory.' };
      }
      if (!targetInfo.stat.isFile()) {
        return { ok: false, error: 'Recording target is not a regular file.' };
      }
      if (typeof fsImpl.realpathSync === 'function' && dirInfo.exists) {
        const realBase = fsImpl.realpathSync(baseDir);
        const realTarget = fsImpl.realpathSync(resolved);
        const realPrefix = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
        if (!realTarget.startsWith(realPrefix)) {
          return { ok: false, error: 'Recording file resolves outside managed directory.' };
        }
      }
    }
  } catch {
    return { ok: false, error: 'Unable to validate recording file path.' };
  }
  return { ok: true, filePath: resolved };
}

function validateVideoMimeType(rawMime) {
  if (rawMime === undefined || rawMime === null || rawMime === '') {
    return { ok: true, mimeType: 'video/webm' };
  }
  if (typeof rawMime !== 'string') {
    return { ok: false, error: 'Invalid video MIME type.' };
  }
  const normalized = rawMime.trim().toLowerCase().replace(/\s+/g, '');
  if (!ALLOWED_VIDEO_MIME_TYPES.has(normalized)) {
    return { ok: false, error: `Unsupported video MIME type: ${normalized.slice(0, 64)}` };
  }
  return { ok: true, mimeType: normalized };
}

function hasValidImageMagicBytes(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return false;
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  return false;
}

function validateImageDataUrl(rawDataUrl, maxBytes = MAX_IMAGE_BYTES) {
  if (typeof rawDataUrl !== 'string' || !rawDataUrl.startsWith('data:')) {
    return { ok: false, error: 'Screenshot payload must be a valid image data URL.' };
  }
  const match = rawDataUrl.match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    return { ok: false, error: 'Only base64 PNG or JPEG screenshots are allowed.' };
  }
  const mimeType = match[1];
  const base64Body = match[2];
  const estimatedBytes = Math.floor((base64Body.length * 3) / 4);
  if (estimatedBytes <= 0 || estimatedBytes > maxBytes) {
    return { ok: false, error: `Screenshot exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).` };
  }
  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length <= 0 || buffer.length > maxBytes) {
    return { ok: false, error: 'Invalid screenshot buffer size.' };
  }
  if (!hasValidImageMagicBytes(buffer, mimeType)) {
    return { ok: false, error: 'Screenshot binary header does not match image MIME type.' };
  }
  return {
    ok: true,
    mimeType,
    extension: ALLOWED_IMAGE_MIME_MAP.get(mimeType) || '.png',
    buffer,
  };
}

function toUint8Array(rawChunk) {
  if (rawChunk instanceof Uint8Array) {
    return rawChunk;
  }
  if (ArrayBuffer.isView(rawChunk)) {
    return new Uint8Array(rawChunk.buffer, rawChunk.byteOffset, rawChunk.byteLength);
  }
  if (rawChunk instanceof ArrayBuffer) {
    return new Uint8Array(rawChunk);
  }
  return null;
}

function computeCapabilities({ platform = process.platform, desktopCapturerAvailable = false } = {}) {
  const isWindows = platform === 'win32';
  return {
    screenCapture: desktopCapturerAvailable,
    windowCapture: desktopCapturerAvailable,
    multiMonitor: desktopCapturerAvailable,
    screenshot: desktopCapturerAvailable,
    microphoneAudio: true,
    systemAudioLoopback: desktopCapturerAvailable && isWindows,
    systemAudioLoopbackNote: isWindows
      ? 'System audio uses native Chromium/Windows WASAPI loopback when available. Per-window audio isolation is not guaranteed; full-screen capture is recommended for system audio.'
      : 'Native system audio loopback is primarily supported on Windows 10/11 desktop builds. On other platforms, availability depends on OS/Chromium support.',
    supportedFormat: 'webm',
    supportedCodecs: ['vp9,opus', 'vp8,opus'],
    requiresExternalTools: false,
    localOnly: true,
    cloudUploadsEnabled: false,
    aiAutoSendEnabled: false,
  };
}

function formatAutoTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

class ScreenRecorderManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.dataDir = options.dataDir;
    this.recordingsDir = path.join(this.dataDir, 'recordings');
    this.indexPath = path.join(this.recordingsDir, 'recordings.json');
    this.desktopCapturer = options.desktopCapturer || null;
    this.dialog = options.dialog || null;
    this.shell = options.shell || null;
    this.screen = options.screen || null;
    this.getMainWindow = options.getMainWindow || (() => null);
    this.fs = options.fs || fs;
    this.platform = options.platform || process.platform;
    this.now = options.now || (() => Date.now());
    this.maxChunkBytes = Number.isFinite(options.maxChunkBytes) ? options.maxChunkBytes : MAX_CHUNK_BYTES;
    this.maxRecordingBytes = Number.isFinite(options.maxRecordingBytes) ? options.maxRecordingBytes : MAX_RECORDING_BYTES;
    this.maxImageBytes = Number.isFinite(options.maxImageBytes) ? options.maxImageBytes : MAX_IMAGE_BYTES;

    this._indexWarning = null;
    this._lastKnownSources = new Map();
    this._sourcesListed = false;
    this._records = this._loadIndex();
    this._pendingRecoveries = this._scanPendingRecoveries();
    this._activeSession = null;
    this._activeFd = null;
    this._disposed = false;
  }

  _assertSafeDir() {
    return resolveSafeRecordingsDir(this.dataDir, this.recordingsDir, this.fs);
  }

  _safePath(fileName) {
    return resolveSafeRecordingPath(this.recordingsDir, fileName, this.fs, this.dataDir);
  }

  _ensureDir() {
    const check = this._assertSafeDir();
    if (!check.ok) {
      throw new Error(check.error);
    }
    this.fs.mkdirSync(this.recordingsDir, { recursive: true });
    const recheck = this._assertSafeDir();
    if (!recheck.ok) {
      throw new Error(recheck.error);
    }
  }

  _backupCorruptIndex(reason) {
    const stamp = formatAutoTimestamp(new Date(this.now()));
    let backupName = `recordings.json.corrupt.${stamp}.bak`;
    let backupPath = path.join(this.recordingsDir, backupName);
    let attempt = 1;
    while (this.fs.existsSync(backupPath)) {
      attempt += 1;
      const rand = crypto.randomBytes(2).toString('hex');
      backupName = `recordings.json.corrupt.${stamp}-${attempt}-${rand}.bak`;
      backupPath = path.join(this.recordingsDir, backupName);
    }
    try {
      this.fs.renameSync(this.indexPath, backupPath);
      this._indexWarning = {
        code: 'corrupt_index_backed_up',
        message: `recordings.json could not be parsed (${reason}). Original file preserved as ${backupName}. Existing capture files were NOT deleted; you can scan and reindex them.`,
        backupPath: backupName,
        detectedAt: new Date(this.now()).toISOString(),
      };
    } catch {
      this._indexWarning = {
        code: 'corrupt_index_unreadable',
        message: `recordings.json could not be parsed (${reason}) and automatic backup failed. Existing capture files were NOT deleted.`,
        backupPath: null,
        detectedAt: new Date(this.now()).toISOString(),
      };
    }
  }

  _loadIndex() {
    const dirCheck = this._assertSafeDir();
    if (!dirCheck.ok) {
      this._indexWarning = {
        code: 'unsafe_recordings_dir',
        message: dirCheck.error,
        backupPath: null,
        detectedAt: new Date(this.now()).toISOString(),
      };
      return [];
    }
    try {
      if (!this.fs.existsSync(this.indexPath)) return [];
      const lst = this.fs.lstatSync(this.indexPath);
      if (lst.isSymbolicLink() || !lst.isFile()) {
        this._indexWarning = {
          code: 'unsafe_index_file',
          message: 'recordings.json is not a regular file (symlink blocked). Existing capture files were preserved.',
          backupPath: null,
          detectedAt: new Date(this.now()).toISOString(),
        };
        return [];
      }
      const rawText = this.fs.readFileSync(this.indexPath, 'utf-8');
      const raw = JSON.parse(rawText);
      if (!Array.isArray(raw)) {
        this._backupCorruptIndex('expected JSON array');
        return [];
      }
      return raw.filter((item) => {
        if (!item || typeof item !== 'object') return false;
        if (!validateRecordingId(item.id).ok) return false;
        if (typeof item.fileName !== 'string' || !this._safePath(item.fileName).ok) {
          return false;
        }
        return item.kind === 'video' || item.kind === 'screenshot';
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this._backupCorruptIndex(reason);
      return [];
    }
  }

  _inspectWebmHeader(filePath) {
    let fd = null;
    try {
      const st = this.fs.lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile()) {
        return { headerValid: false, sizeBytes: 0, reason: 'Not a regular file (symlink blocked).' };
      }
      if (st.size <= 0) {
        return { headerValid: false, sizeBytes: 0, reason: 'Empty temporary file (0 bytes). Preserved for inspection.' };
      }
      const readLen = Math.min(256, st.size);
      const buf = Buffer.alloc(readLen);
      fd = this.fs.openSync(filePath, 'r');
      const read = this.fs.readSync(fd, buf, 0, readLen, 0);
      const slice = read === buf.length ? buf : buf.subarray(0, read);
      const inspected = inspectWebmEbmlHeader(slice);
      return {
        headerValid: inspected.valid,
        sizeBytes: st.size,
        reason: inspected.reason,
      };
    } catch (err) {
      return {
        headerValid: false,
        sizeBytes: 0,
        reason: `Unable to inspect file: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      if (fd !== null) {
        try {
          this.fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }
  }

  _scanPendingRecoveries() {
    const dirCheck = this._assertSafeDir();
    if (!dirCheck.ok || !this.fs.existsSync(this.recordingsDir)) {
      return [];
    }
    const activeTempName = this._activeSession?.tempFilePath
      ? path.basename(this._activeSession.tempFilePath)
      : null;
    try {
      const entries = this.fs.readdirSync(this.recordingsDir);
      const pending = [];
      for (const name of entries) {
        if (!PARTIAL_FILENAME_REGEX.test(name)) continue;
        if (activeTempName && name === activeTempName) continue;
        const safe = this._safePath(name);
        if (!safe.ok || !this.fs.existsSync(safe.filePath)) continue;
        let modifiedAt = new Date(this.now()).toISOString();
        try {
          modifiedAt = this.fs.statSync(safe.filePath).mtime.toISOString();
        } catch {
          // keep fallback timestamp
        }
        const inspected = this._inspectWebmHeader(safe.filePath);
        pending.push({
          fileName: name,
          sessionId: name.replace(/\.part$/, ''),
          sizeBytes: inspected.sizeBytes,
          modifiedAt,
          headerValid: inspected.headerValid,
          reason: inspected.reason,
        });
      }
      return pending.sort((a, b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)));
    } catch {
      return [];
    }
  }

  _saveIndex() {
    this._ensureDir();
    const tmpPath = `${this.indexPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      this.fs.writeFileSync(tmpPath, `${JSON.stringify(this._records, null, 2)}\n`, 'utf-8');
      this.fs.renameSync(tmpPath, this.indexPath);
    } catch (err) {
      try {
        if (this.fs.existsSync(tmpPath)) this.fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  _computeElapsedMs(session) {
    if (!session) return 0;
    const refNow = session.status === 'paused' && session.pausedAtMs ? session.pausedAtMs : this.now();
    return Math.max(0, refNow - session.startedAtMs - session.accumulatedPausedMs);
  }

  _serializeActiveSession() {
    if (!this._activeSession) return null;
    const s = this._activeSession;
    return {
      sessionId: s.sessionId,
      status: s.status,
      sourceId: s.sourceId,
      sourceType: s.sourceType,
      sourceName: s.sourceName,
      fileName: s.fileName,
      mimeType: s.mimeType,
      qualityPreset: s.qualityPreset,
      width: s.width,
      height: s.height,
      fps: s.fps,
      includeMic: s.includeMic,
      includeSystemAudio: s.includeSystemAudio,
      bytesWritten: s.bytesWritten,
      startedAt: new Date(s.startedAtMs).toISOString(),
      elapsedMs: this._computeElapsedMs(s),
    };
  }

  _serializeRecord(item) {
    const safePath = this._safePath(item.fileName);
    const exists = safePath.ok && this.fs.existsSync(safePath.filePath);
    let actualSize = item.sizeBytes || 0;
    if (exists) {
      try {
        actualSize = this.fs.statSync(safePath.filePath).size;
      } catch {
        // keep stored size
      }
    }
    return {
      id: item.id,
      kind: item.kind,
      title: item.title,
      fileName: item.fileName,
      mimeType: item.mimeType,
      extension: path.extname(item.fileName).toLowerCase(),
      sizeBytes: actualSize,
      durationMs: item.durationMs || 0,
      width: item.width || null,
      height: item.height || null,
      fps: item.fps || null,
      qualityPreset: item.qualityPreset || null,
      sourceName: item.sourceName || '',
      sourceType: item.sourceType || 'screen',
      includeMic: Boolean(item.includeMic),
      includeSystemAudio: Boolean(item.includeSystemAudio),
      interrupted: Boolean(item.interrupted),
      createdAt: item.createdAt,
      updatedAt: item.updatedAt || item.createdAt,
      exists,
    };
  }

  _emitState() {
    this.emit('state-changed', this.getState());
  }

  _findRecordIndex(id) {
    return this._records.findIndex((r) => r.id === id);
  }

  _closeActiveFd() {
    if (this._activeFd !== null) {
      try {
        this.fs.closeSync(this._activeFd);
      } catch {
        // ignore close error
      }
      this._activeFd = null;
    }
  }

  _cleanupTempFile(tempFilePath) {
    if (!tempFilePath) return;
    try {
      if (this.fs.existsSync(tempFilePath)) {
        this.fs.unlinkSync(tempFilePath);
      }
    } catch {
      // ignore unlink error
    }
  }

  getState() {
    const desktopCapturerAvailable = Boolean(
      this.desktopCapturer && typeof this.desktopCapturer.getSources === 'function'
    );
    const recordings = this._records
      .map((item) => this._serializeRecord(item))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    this._pendingRecoveries = this._scanPendingRecoveries();

    return {
      supported: desktopCapturerAvailable,
      platform: this.platform,
      capabilities: computeCapabilities({ platform: this.platform, desktopCapturerAvailable }),
      recordingsDir: this.recordingsDir,
      activeSession: this._serializeActiveSession(),
      recordings,
      indexWarning: this._indexWarning,
      pendingRecoveries: this._pendingRecoveries,
    };
  }

  listRecordings() {
    return this.getState().recordings;
  }

  async listSources(options = {}) {
    if (this._disposed) {
      return { ok: false, error: 'Screen recorder has been shut down.', sources: [] };
    }
    if (!this.desktopCapturer || typeof this.desktopCapturer.getSources !== 'function') {
      return {
        ok: false,
        error: 'Native desktop capture is unavailable in this environment.',
        sources: [],
      };
    }

    const rawTypes = Array.isArray(options.types) ? options.types : ['screen', 'window'];
    const types = rawTypes.filter((t) => t === 'screen' || t === 'window');
    if (types.length === 0) {
      return { ok: false, error: 'Invalid source filter types.', sources: [] };
    }

    const thumbW = Math.max(120, Math.min(640, Math.floor(Number(options.thumbnailWidth) || 360)));
    const thumbH = Math.max(80, Math.min(360, Math.floor(Number(options.thumbnailHeight) || 202)));

    try {
      const rawSources = await this.desktopCapturer.getSources({
        types,
        thumbnailSize: { width: thumbW, height: thumbH },
        fetchWindowIcons: true,
      });

      const displays =
        this.screen && typeof this.screen.getAllDisplays === 'function'
          ? this.screen.getAllDisplays()
          : [];
      const primaryDisplay =
        this.screen && typeof this.screen.getPrimaryDisplay === 'function'
          ? this.screen.getPrimaryDisplay()
          : null;

      const displayMap = new Map();
      for (const d of displays) {
        displayMap.set(String(d.id), d);
      }

      const sources = (Array.isArray(rawSources) ? rawSources : []).map((src, idx) => {
        const id = String(src.id || '');
        const isScreen = id.startsWith('screen:');
        const displayId = src.display_id ? String(src.display_id) : null;
        const displayInfo = displayId ? displayMap.get(displayId) : null;
        const scaleFactor = displayInfo?.scaleFactor || 1;
        const width = displayInfo?.bounds?.width
          ? Math.round(displayInfo.bounds.width * scaleFactor)
          : null;
        const height = displayInfo?.bounds?.height
          ? Math.round(displayInfo.bounds.height * scaleFactor)
          : null;

        let thumbnailDataUrl = null;
        if (src.thumbnail && typeof src.thumbnail.isEmpty === 'function' && !src.thumbnail.isEmpty()) {
          try {
            thumbnailDataUrl = src.thumbnail.toDataURL();
          } catch {
            thumbnailDataUrl = null;
          }
        }

        let appIconDataUrl = null;
        if (src.appIcon && typeof src.appIcon.isEmpty === 'function' && !src.appIcon.isEmpty()) {
          try {
            appIconDataUrl = src.appIcon.toDataURL();
          } catch {
            appIconDataUrl = null;
          }
        }

        const rawName = sanitizeText(src.name || '', 160);
        return {
          id,
          type: isScreen ? 'screen' : 'window',
          name: rawName || (isScreen ? `Display ${idx + 1}` : `Window ${idx + 1}`),
          displayId,
          width,
          height,
          isPrimary: Boolean(primaryDisplay && displayId && String(primaryDisplay.id) === displayId),
          thumbnailDataUrl,
          appIconDataUrl,
        };
      });

      const cacheMap = new Map();
      for (const s of sources) {
        if (SOURCE_ID_REGEX.test(s.id)) {
          cacheMap.set(s.id, { type: s.type, name: s.name });
        }
      }
      // Update trusted cache for startSession cross-validation
      if (types.includes('screen') && types.includes('window')) {
        this._lastKnownSources = cacheMap;
      } else {
        for (const [k, v] of cacheMap.entries()) {
          this._lastKnownSources.set(k, v);
        }
      }
      this._sourcesListed = true;

      return { ok: true, sources };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: `Failed to enumerate capture sources: ${message}`,
        sources: [],
      };
    }
  }

  async verifySourceAndStartSession(payload = {}) {
    if (this._disposed) {
      return { ok: false, error: 'Screen recorder has been shut down.' };
    }
    if (this._activeSession) {
      return {
        ok: false,
        error: 'A recording session is already active. Stop or cancel it before starting a new one.',
      };
    }
    const sourceCheck = validateSourceId(payload.sourceId);
    if (!sourceCheck.ok) return sourceCheck;

    if (!this._sourcesListed) {
      return {
        ok: false,
        error: 'Capture sources have not been listed yet. Load sources and select a valid screen or window before recording.',
      };
    }
    if (!this._lastKnownSources.has(sourceCheck.sourceId)) {
      return {
        ok: false,
        error: 'Selected capture source is not in the current desktop capture list. Refresh sources and try again.',
      };
    }

    if (this.desktopCapturer && typeof this.desktopCapturer.getSources === 'function') {
      try {
        const liveSources = await this.desktopCapturer.getSources({
          types: [sourceCheck.sourceType],
          thumbnailSize: { width: 1, height: 1 },
          fetchWindowIcons: false,
        });
        const found = (Array.isArray(liveSources) ? liveSources : []).find(
          (src) => String(src?.id || '') === sourceCheck.sourceId
        );
        if (!found) {
          this._lastKnownSources.delete(sourceCheck.sourceId);
          return {
            ok: false,
            error: 'Selected capture source is no longer available. Refresh sources and select another source.',
          };
        }
        this._lastKnownSources.set(sourceCheck.sourceId, {
          type: sourceCheck.sourceType,
          name: sanitizeText(found.name || '', 160) || this._lastKnownSources.get(sourceCheck.sourceId)?.name || sourceCheck.sourceType,
        });
      } catch (err) {
        return {
          ok: false,
          error: `Could not verify capture source availability: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    return this.startSession(payload);
  }

  startSession(payload = {}) {
    if (this._disposed) {
      return { ok: false, error: 'Screen recorder has been shut down.' };
    }
    if (this._activeSession) {
      return {
        ok: false,
        error: 'A recording session is already active. Stop or cancel it before starting a new one.',
      };
    }
    const sourceCheck = validateSourceId(payload.sourceId);
    if (!sourceCheck.ok) return sourceCheck;

    if (!this._sourcesListed) {
      return {
        ok: false,
        error: 'Capture sources have not been listed yet. Load sources and select a valid screen or window before recording.',
      };
    }
    const cachedSource = this._lastKnownSources.get(sourceCheck.sourceId) || null;
    if (!cachedSource) {
      return {
        ok: false,
        error: 'Selected capture source is not in the current desktop capture list. Refresh sources and try again.',
      };
    }

    const mimeCheck = validateVideoMimeType(payload.mimeType);
    if (!mimeCheck.ok) return mimeCheck;

    const sourceType = cachedSource ? cachedSource.type : sourceCheck.sourceType;
    const sourceName =
      (cachedSource && cachedSource.name) ||
      sanitizeText(payload.sourceName || sourceType, 120) ||
      sourceType;
    const qualityPreset = sanitizeText(payload.qualityPreset || '1080p30', 32) || '1080p30';
    const width = Number.isFinite(Number(payload.width)) && Number(payload.width) > 0
      ? Math.min(7680, Math.floor(Number(payload.width)))
      : null;
    const height = Number.isFinite(Number(payload.height)) && Number(payload.height) > 0
      ? Math.min(4320, Math.floor(Number(payload.height)))
      : null;
    const fps = Number.isFinite(Number(payload.fps)) && Number(payload.fps) > 0
      ? Math.min(120, Math.floor(Number(payload.fps)))
      : null;

    try {
      this._ensureDir();
    } catch (err) {
      return {
        ok: false,
        error: `Could not prepare recordings directory: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    const sessionId = `rec_${crypto.randomBytes(8).toString('hex')}`;
    const timestamp = formatAutoTimestamp(new Date(this.now()));
    const requestedBase = payload.fileName
      ? sanitizeRecordingName(payload.fileName, `jarvis-recording-${timestamp}`)
      : sanitizeRecordingName(`jarvis-recording-${timestamp}`, `jarvis-recording-${timestamp}`);
    const fileName = buildUniqueFileName(this.recordingsDir, requestedBase, '.webm', this.fs);
    const tempFileName = `${sessionId}.part`;

    const safeFinal = this._safePath(fileName);
    const safeTemp = this._safePath(tempFileName);
    if (!safeFinal.ok) return safeFinal;
    if (!safeTemp.ok) return safeTemp;

    let fd = null;
    try {
      fd = this.fs.openSync(safeTemp.filePath, 'w');
    } catch (err) {
      return {
        ok: false,
        error: `Could not create recording file: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    this._activeFd = fd;
    this._activeSession = {
      sessionId,
      status: 'recording',
      sourceId: sourceCheck.sourceId,
      sourceType,
      sourceName,
      fileName,
      title: stripAllowedExtension(fileName),
      finalFilePath: safeFinal.filePath,
      tempFilePath: safeTemp.filePath,
      mimeType: mimeCheck.mimeType,
      qualityPreset,
      width,
      height,
      fps,
      includeMic: Boolean(payload.includeMic),
      includeSystemAudio: Boolean(payload.includeSystemAudio),
      bytesWritten: 0,
      writeFailed: false,
      writeError: null,
      startedAtMs: this.now(),
      pausedAtMs: null,
      accumulatedPausedMs: 0,
    };

    this._emitState();
    return {
      ok: true,
      session: this._serializeActiveSession(),
      state: this.getState(),
    };
  }

  appendChunk(sessionId, rawChunk) {
    if (!this._activeSession || this._activeSession.sessionId !== sessionId) {
      return { ok: false, error: 'No matching active recording session.' };
    }
    if (this._activeSession.writeFailed) {
      return {
        ok: false,
        sessionFailed: true,
        error: `Recording session failed after a previous write error (${this._activeSession.writeError || 'disk error'}). Stop or recover the partial file.`,
      };
    }
    if (this._activeSession.status !== 'recording' && this._activeSession.status !== 'paused') {
      return { ok: false, error: `Cannot append data while session is "${this._activeSession.status}".` };
    }
    if (this._activeFd === null) {
      return { ok: false, error: 'Recording file handle is closed.' };
    }

    const bytes = toUint8Array(rawChunk);
    if (!bytes || bytes.byteLength === 0) {
      return { ok: false, error: 'Recording chunk is empty or invalid.' };
    }
    if (bytes.byteLength > this.maxChunkBytes) {
      return {
        ok: false,
        error: `Recording chunk exceeds limit (${Math.round(this.maxChunkBytes / (1024 * 1024))} MB).`,
      };
    }
    if (this._activeSession.bytesWritten + bytes.byteLength > this.maxRecordingBytes) {
      return {
        ok: false,
        error: 'Recording reached the maximum local safety size limit.',
      };
    }

    try {
      const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      this.fs.writeSync(this._activeFd, buf);
      this._activeSession.bytesWritten += buf.length;
      return {
        ok: true,
        bytesWritten: this._activeSession.bytesWritten,
        elapsedMs: this._computeElapsedMs(this._activeSession),
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      // Invalidate the session and close the fd while preserving the .part file on disk for recovery
      this._activeSession.writeFailed = true;
      this._activeSession.writeError = errMsg;
      this._activeSession.status = 'saving';
      this._closeActiveFd();
      this._emitState();
      return {
        ok: false,
        sessionFailed: true,
        error: `Failed to write recording chunk: ${errMsg}`,
      };
    }
  }

  pauseSession(sessionId) {
    if (!this._activeSession || this._activeSession.sessionId !== sessionId) {
      return { ok: false, error: 'No matching active recording session.' };
    }
    if (this._activeSession.writeFailed) {
      return { ok: false, sessionFailed: true, error: 'Cannot pause a session that failed due to a write error.' };
    }
    if (this._activeSession.status !== 'recording') {
      return { ok: false, error: `Cannot pause session in "${this._activeSession.status}" state.` };
    }
    this._activeSession.status = 'paused';
    this._activeSession.pausedAtMs = this.now();
    this._emitState();
    return { ok: true, session: this._serializeActiveSession(), state: this.getState() };
  }

  resumeSession(sessionId) {
    if (!this._activeSession || this._activeSession.sessionId !== sessionId) {
      return { ok: false, error: 'No matching active recording session.' };
    }
    if (this._activeSession.writeFailed) {
      return { ok: false, sessionFailed: true, error: 'Cannot resume a session that failed due to a write error.' };
    }
    if (this._activeSession.status !== 'paused') {
      return { ok: false, error: `Cannot resume session in "${this._activeSession.status}" state.` };
    }
    const pausedDuration = this._activeSession.pausedAtMs
      ? Math.max(0, this.now() - this._activeSession.pausedAtMs)
      : 0;
    this._activeSession.accumulatedPausedMs += pausedDuration;
    this._activeSession.pausedAtMs = null;
    this._activeSession.status = 'recording';
    this._emitState();
    return { ok: true, session: this._serializeActiveSession(), state: this.getState() };
  }

  stopSession(sessionId, options = {}) {
    if (!this._activeSession || this._activeSession.sessionId !== sessionId) {
      return { ok: false, error: 'No matching active recording session.' };
    }
    const session = this._activeSession;
    session.status = 'saving';
    const durationMs = this._computeElapsedMs(session);
    const interrupted = Boolean(options.interrupted || session.writeFailed);

    this._closeActiveFd();

    if (session.bytesWritten <= 0) {
      this._cleanupTempFile(session.tempFilePath);
      this._activeSession = null;
      this._emitState();
      return {
        ok: false,
        error: 'Recording contained no video data and was discarded.',
        state: this.getState(),
      };
    }

    try {
      this.fs.renameSync(session.tempFilePath, session.finalFilePath);
    } catch (err) {
      this._cleanupTempFile(session.tempFilePath);
      this._activeSession = null;
      this._emitState();
      return {
        ok: false,
        error: `Failed to finalize recording file: ${err instanceof Error ? err.message : String(err)}`,
        state: this.getState(),
      };
    }

    const nowIso = new Date(this.now()).toISOString();
    const record = {
      id: session.sessionId,
      kind: 'video',
      title: interrupted ? `${session.title} (Interrupted)` : session.title,
      fileName: session.fileName,
      mimeType: session.mimeType,
      sizeBytes: session.bytesWritten,
      durationMs,
      width: session.width,
      height: session.height,
      fps: session.fps,
      qualityPreset: session.qualityPreset,
      sourceName: session.sourceName,
      sourceType: session.sourceType,
      includeMic: session.includeMic,
      includeSystemAudio: session.includeSystemAudio,
      interrupted,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this._records.push(record);
    try {
      this._saveIndex();
    } catch (err) {
      this._records.pop();
      this._activeSession = null;
      this._emitState();
      return {
        ok: false,
        error: `Recording saved to disk but index update failed: ${err instanceof Error ? err.message : String(err)}`,
        state: this.getState(),
      };
    }

    this._activeSession = null;
    this._emitState();
    return {
      ok: true,
      recording: this._serializeRecord(record),
      state: this.getState(),
    };
  }

  abortSession(sessionId, reason = 'Cancelled by user.') {
    if (!this._activeSession || this._activeSession.sessionId !== sessionId) {
      return { ok: false, error: 'No matching active recording session.' };
    }
    const tempFilePath = this._activeSession.tempFilePath;
    this._closeActiveFd();
    this._cleanupTempFile(tempFilePath);
    this._activeSession = null;
    this._emitState();
    return {
      ok: true,
      aborted: true,
      reason: sanitizeText(reason, 200),
      state: this.getState(),
    };
  }

  saveScreenshot(payload = {}) {
    if (this._disposed) {
      return { ok: false, error: 'Screen recorder has been shut down.' };
    }
    const imgCheck = validateImageDataUrl(payload.dataUrl, this.maxImageBytes);
    if (!imgCheck.ok) return imgCheck;

    try {
      this._ensureDir();
    } catch (err) {
      return {
        ok: false,
        error: `Could not prepare recordings directory: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    const id = `img_${crypto.randomBytes(8).toString('hex')}`;
    const timestamp = formatAutoTimestamp(new Date(this.now()));
    const baseName = payload.fileName
      ? sanitizeRecordingName(payload.fileName, `jarvis-screenshot-${timestamp}`)
      : sanitizeRecordingName(`jarvis-screenshot-${timestamp}`, `jarvis-screenshot-${timestamp}`);
    const fileName = buildUniqueFileName(this.recordingsDir, baseName, imgCheck.extension, this.fs);
    const safePath = this._safePath(fileName);
    if (!safePath.ok) return safePath;

    const tmpPath = `${safePath.filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      this.fs.writeFileSync(tmpPath, imgCheck.buffer);
      this.fs.renameSync(tmpPath, safePath.filePath);
    } catch (err) {
      this._cleanupTempFile(tmpPath);
      return {
        ok: false,
        error: `Failed to save screenshot: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const nowIso = new Date(this.now()).toISOString();
    const record = {
      id,
      kind: 'screenshot',
      title: stripAllowedExtension(fileName),
      fileName,
      mimeType: imgCheck.mimeType,
      sizeBytes: imgCheck.buffer.length,
      durationMs: 0,
      width: Number.isFinite(Number(payload.width)) && Number(payload.width) > 0
        ? Math.floor(Number(payload.width))
        : null,
      height: Number.isFinite(Number(payload.height)) && Number(payload.height) > 0
        ? Math.floor(Number(payload.height))
        : null,
      fps: null,
      qualityPreset: null,
      sourceName: sanitizeText(payload.sourceName || 'Screen', 120),
      sourceType: payload.sourceType === 'window' ? 'window' : 'screen',
      includeMic: false,
      includeSystemAudio: false,
      interrupted: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this._records.push(record);
    try {
      this._saveIndex();
    } catch (err) {
      this._records.pop();
      this._cleanupTempFile(safePath.filePath);
      return {
        ok: false,
        error: `Failed to update recordings index: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    this._emitState();
    return {
      ok: true,
      recording: this._serializeRecord(record),
      state: this.getState(),
    };
  }

  renameRecording(rawId, rawNewName) {
    const idCheck = validateRecordingId(rawId);
    if (!idCheck.ok) return idCheck;
    const idx = this._findRecordIndex(idCheck.id);
    if (idx === -1) {
      return { ok: false, error: 'Recording not found.' };
    }
    if (typeof rawNewName !== 'string' || !rawNewName.trim()) {
      return { ok: false, error: 'A new filename is required.' };
    }

    const record = this._records[idx];
    const currentSafe = this._safePath(record.fileName);
    if (!currentSafe.ok) return currentSafe;

    const ext = path.extname(record.fileName).toLowerCase();
    const safeBase = sanitizeRecordingName(rawNewName, 'jarvis-capture');
    const nextFileName = `${safeBase}${ext}`;
    const nextSafe = this._safePath(nextFileName);
    if (!nextSafe.ok) return nextSafe;

    const isCaseOnlyRename =
      nextFileName !== record.fileName &&
      nextFileName.toLowerCase() === record.fileName.toLowerCase();
    const isNameChange = nextFileName !== record.fileName;
    const prevFileName = record.fileName;
    const prevTitle = record.title;
    const prevUpdatedAt = record.updatedAt;

    let renamedOnDisk = false;
    let intermediateTmpPath = null;

    if (isNameChange && this.fs.existsSync(currentSafe.filePath)) {
      if (!isCaseOnlyRename && this.fs.existsSync(nextSafe.filePath)) {
        return { ok: false, error: 'Another recording already uses that filename.' };
      }
      try {
        if (isCaseOnlyRename) {
          // Two-step rename works identically on case-insensitive Windows NTFS and Linux ext4
          const tmpName = `.rename-${crypto.randomBytes(6).toString('hex')}${ext}`;
          intermediateTmpPath = path.join(this.recordingsDir, tmpName);
          this.fs.renameSync(currentSafe.filePath, intermediateTmpPath);
          this.fs.renameSync(intermediateTmpPath, nextSafe.filePath);
          intermediateTmpPath = null;
        } else {
          this.fs.renameSync(currentSafe.filePath, nextSafe.filePath);
        }
        renamedOnDisk = true;
      } catch (err) {
        if (intermediateTmpPath && this.fs.existsSync(intermediateTmpPath)) {
          try {
            this.fs.renameSync(intermediateTmpPath, currentSafe.filePath);
          } catch {
            // preserve tmp path if rollback fails
          }
        }
        return {
          ok: false,
          error: `Failed to rename recording file: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    record.fileName = nextFileName;
    record.title = safeBase;
    record.updatedAt = new Date(this.now()).toISOString();

    try {
      this._saveIndex();
    } catch (err) {
      // Roll back metadata and disk rename so index and file stay consistent
      record.fileName = prevFileName;
      record.title = prevTitle;
      record.updatedAt = prevUpdatedAt;
      let rollbackFailed = false;
      if (renamedOnDisk && this.fs.existsSync(nextSafe.filePath)) {
        try {
          if (isCaseOnlyRename) {
            const rbTmp = path.join(this.recordingsDir, `.rollback-${crypto.randomBytes(6).toString('hex')}${ext}`);
            this.fs.renameSync(nextSafe.filePath, rbTmp);
            this.fs.renameSync(rbTmp, currentSafe.filePath);
          } else {
            this.fs.renameSync(nextSafe.filePath, currentSafe.filePath);
          }
        } catch {
          rollbackFailed = true;
        }
      }
      if (rollbackFailed) {
        this._indexWarning = {
          code: 'rename_index_inconsistent',
          message: `File was renamed to "${nextFileName}" on disk, but recordings.json update and rollback failed.`,
          backupPath: null,
          detectedAt: new Date(this.now()).toISOString(),
        };
      }
      return {
        ok: false,
        indexInconsistent: rollbackFailed,
        error: `Failed to update recordings index during rename: ${err instanceof Error ? err.message : String(err)}`,
        state: this.getState(),
      };
    }

    this._emitState();
    return {
      ok: true,
      recording: this._serializeRecord(record),
      state: this.getState(),
    };
  }

  readRecordingChunk(rawId, rawOffset = 0, rawLength = 1024 * 1024) {
    const idCheck = validateRecordingId(rawId);
    if (!idCheck.ok) return idCheck;
    const idx = this._findRecordIndex(idCheck.id);
    if (idx === -1) return { ok: false, error: 'Recording not found.' };

    const record = this._records[idx];
    const safePath = this._safePath(record.fileName);
    if (!safePath.ok) return safePath;
    if (!this.fs.existsSync(safePath.filePath)) {
      return { ok: false, error: 'Recording file no longer exists on disk.' };
    }

    const offset = Math.max(0, Math.floor(Number(rawOffset) || 0));
    const length = Math.max(1, Math.min(MAX_READ_CHUNK_BYTES, Math.floor(Number(rawLength) || 1024 * 1024)));

    let fd = null;
    try {
      fd = this.fs.openSync(safePath.filePath, 'r');
      // Inspect opened descriptor directly to minimize stat->open TOCTOU risk
      const stat = typeof this.fs.fstatSync === 'function' ? this.fs.fstatSync(fd) : this.fs.statSync(safePath.filePath);
      if (!stat.isFile()) {
        return { ok: false, error: 'Recording target is not a regular file.' };
      }
      if (offset >= stat.size) {
        return {
          ok: true,
          bytes: new Uint8Array(0),
          offset,
          totalSize: stat.size,
          eof: true,
          mimeType: record.mimeType,
        };
      }
      const toRead = Math.min(length, stat.size - offset);
      const buf = Buffer.alloc(toRead);
      const read = this.fs.readSync(fd, buf, 0, toRead, offset);
      const slice = read === buf.length ? buf : buf.subarray(0, read);
      return {
        ok: true,
        bytes: new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength).slice(),
        offset: offset + read,
        totalSize: stat.size,
        eof: offset + read >= stat.size,
        mimeType: record.mimeType,
      };
    } catch (err) {
      return {
        ok: false,
        error: `Failed to read recording data: ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      if (fd !== null) {
        try {
          this.fs.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }
  }

  async _copyFileAsync(srcPath, destPath) {
    if (this.fs.promises && typeof this.fs.promises.copyFile === 'function') {
      await this.fs.promises.copyFile(srcPath, destPath);
      return;
    }
    if (typeof this.fs.createReadStream === 'function' && typeof this.fs.createWriteStream === 'function') {
      await new Promise((resolve, reject) => {
        const rs = this.fs.createReadStream(srcPath);
        const ws = this.fs.createWriteStream(destPath);
        const onErr = (err) => {
          rs.destroy();
          ws.destroy();
          reject(err);
        };
        rs.once('error', onErr);
        ws.once('error', onErr);
        ws.once('finish', resolve);
        rs.pipe(ws);
      });
      return;
    }
    throw new Error('Async file copy is unavailable.');
  }

  async exportRecording(rawId) {
    const idCheck = validateRecordingId(rawId);
    if (!idCheck.ok) return idCheck;
    const idx = this._findRecordIndex(idCheck.id);
    if (idx === -1) return { ok: false, error: 'Recording not found.' };

    const record = this._records[idx];
    const safeSrc = this._safePath(record.fileName);
    if (!safeSrc.ok) return safeSrc;
    if (!this.fs.existsSync(safeSrc.filePath)) {
      return { ok: false, error: 'Recording file no longer exists on disk.' };
    }
    if (!this.dialog || typeof this.dialog.showSaveDialog !== 'function') {
      return { ok: false, error: 'Native save dialog is unavailable.' };
    }

    const sourceExtWithDot = path.extname(record.fileName).toLowerCase() || (record.kind === 'screenshot' ? '.png' : '.webm');
    const ext = sourceExtWithDot.replace(/^\./, '');
    const compatibleExts = getCompatibleExportExtensions(sourceExtWithDot, record.kind);
    const filterName = record.kind === 'screenshot' ? 'Image' : 'WebM Video';
    const win = this.getMainWindow();
    const dialogOpts = {
      title: 'Export Jarvis Capture',
      defaultPath: record.fileName,
      filters: [{ name: filterName, extensions: Array.from(compatibleExts).map((e) => e.replace(/^\./, '')) }],
    };

    try {
      const result = win
        ? await this.dialog.showSaveDialog(win, dialogOpts)
        : await this.dialog.showSaveDialog(dialogOpts);
      if (!result || result.canceled || !result.filePath) {
        return { ok: false, cancelled: true, error: 'Export cancelled by user.' };
      }

      const destPath = path.resolve(result.filePath);
      const destExt = path.extname(destPath).toLowerCase();
      let targetPath = destPath;
      if (!destExt) {
        targetPath = `${destPath}.${ext}`;
      } else if (!compatibleExts.has(destExt)) {
        return {
          ok: false,
          error: `Incompatible export extension "${destExt}". Expected ${Array.from(compatibleExts).join(' or ')} for this ${record.kind}.`,
        };
      }

      // Re-verify source symlink safety right before async copy
      const recheckSrc = this._safePath(record.fileName);
      if (!recheckSrc.ok) return recheckSrc;

      await this._copyFileAsync(recheckSrc.filePath, targetPath);
      return {
        ok: true,
        exportedPath: targetPath,
        recording: this._serializeRecord(record),
      };
    } catch (err) {
      return {
        ok: false,
        error: `Failed to export recording: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  revealRecording(rawId) {
    const idCheck = validateRecordingId(rawId);
    if (!idCheck.ok) return { ok: false, error: idCheck.error };
    const idx = this._findRecordIndex(idCheck.id);
    if (idx === -1) return { ok: false, error: 'Recording not found.' };

    const safePath = this._safePath(this._records[idx].fileName);
    if (!safePath.ok) return safePath;
    if (!this.fs.existsSync(safePath.filePath)) {
      return { ok: false, error: 'Recording file no longer exists on disk.' };
    }
    if (!this.shell || typeof this.shell.showItemInFolder !== 'function') {
      return { ok: false, error: 'File explorer integration unavailable.' };
    }
    this.shell.showItemInFolder(safePath.filePath);
    return { ok: true };
  }

  async openRecording(rawId) {
    const idCheck = validateRecordingId(rawId);
    if (!idCheck.ok) return { ok: false, error: idCheck.error };
    const idx = this._findRecordIndex(idCheck.id);
    if (idx === -1) return { ok: false, error: 'Recording not found.' };

    const record = this._records[idx];
    const ext = path.extname(record.fileName).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return { ok: false, error: 'Unsupported file type.' };
    }
    const safePath = this._safePath(record.fileName);
    if (!safePath.ok) return safePath;
    if (!this.fs.existsSync(safePath.filePath)) {
      return { ok: false, error: 'Recording file no longer exists on disk.' };
    }
    if (!this.shell || typeof this.shell.openPath !== 'function') {
      return { ok: false, error: 'System media player integration unavailable.' };
    }
    const errMsg = await this.shell.openPath(safePath.filePath);
    if (errMsg) {
      return { ok: false, error: errMsg };
    }
    return { ok: true };
  }

  async openRecordingsFolder() {
    try {
      this._ensureDir();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (!this.shell || typeof this.shell.openPath !== 'function') {
      return { ok: false, error: 'File explorer integration unavailable.' };
    }
    const errMsg = await this.shell.openPath(this.recordingsDir);
    if (errMsg) {
      return { ok: false, error: errMsg };
    }
    return { ok: true };
  }

  deleteRecording(rawId, confirmed) {
    if (confirmed !== true) {
      return { ok: false, error: 'Explicit confirmation is required before deleting a recording.' };
    }
    const idCheck = validateRecordingId(rawId);
    if (!idCheck.ok) return idCheck;
    const idx = this._findRecordIndex(idCheck.id);
    if (idx === -1) return { ok: false, error: 'Recording not found.' };

    const record = this._records[idx];
    const safePath = this._safePath(record.fileName);
    if (!safePath.ok) return safePath;

    let deletedFromDisk = false;
    if (this.fs.existsSync(safePath.filePath)) {
      try {
        this.fs.unlinkSync(safePath.filePath);
        deletedFromDisk = true;
      } catch (err) {
        return {
          ok: false,
          error: `Failed to delete recording file: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    const [removed] = this._records.splice(idx, 1);
    try {
      this._saveIndex();
    } catch (err) {
      // Restore in-memory record to match persisted recordings.json and expose explicit inconsistency warning
      this._records.splice(idx, 0, removed);
      const msg = deletedFromDisk
        ? `File "${record.fileName}" was deleted from disk, but recordings.json could not be updated (${err instanceof Error ? err.message : String(err)}). Retry deletion or inspect folder permissions.`
        : `Failed to update recordings.json (${err instanceof Error ? err.message : String(err)}).`;
      this._indexWarning = {
        code: 'delete_index_inconsistent',
        message: msg,
        backupPath: null,
        detectedAt: new Date(this.now()).toISOString(),
      };
      this._emitState();
      return {
        ok: false,
        indexInconsistent: deletedFromDisk,
        error: msg,
        state: this.getState(),
      };
    }

    if (this._indexWarning?.code === 'delete_index_inconsistent') {
      const stillMissing = this._records.some((r) => {
        const s = this._safePath(r.fileName);
        return !s.ok || !this.fs.existsSync(s.filePath);
      });
      if (!stillMissing) {
        this._indexWarning = null;
      }
    }
    this._emitState();
    return { ok: true, deletedId: idCheck.id, state: this.getState() };
  }

  recoverPartialRecording(rawFileName) {
    if (this._disposed) {
      return { ok: false, error: 'Screen recorder has been shut down.' };
    }
    if (typeof rawFileName !== 'string' || !PARTIAL_FILENAME_REGEX.test(rawFileName.trim())) {
      return { ok: false, error: 'Invalid partial recording filename.' };
    }
    const fileName = rawFileName.trim();
    if (this._activeSession?.tempFilePath && path.basename(this._activeSession.tempFilePath) === fileName) {
      return { ok: false, error: 'Cannot recover a temporary file belonging to the currently active recording.' };
    }
    const safePart = this._safePath(fileName);
    if (!safePart.ok) return safePart;
    if (!this.fs.existsSync(safePart.filePath)) {
      return { ok: false, error: 'Temporary recording file no longer exists on disk.' };
    }

    const inspection = this._inspectWebmHeader(safePart.filePath);
    if (!inspection.headerValid) {
      return {
        ok: false,
        preserved: true,
        error: `Cannot recover "${fileName}": ${inspection.reason}`,
        state: this.getState(),
      };
    }

    const stamp = formatAutoTimestamp(new Date(this.now()));
    const finalFileName = buildUniqueFileName(this.recordingsDir, `jarvis-recovered-${stamp}`, '.webm', this.fs);
    const safeFinal = this._safePath(finalFileName);
    if (!safeFinal.ok) return safeFinal;

    try {
      this.fs.renameSync(safePart.filePath, safeFinal.filePath);
    } catch (err) {
      return {
        ok: false,
        preserved: true,
        error: `Failed to finalize recovered recording: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const nowIso = new Date(this.now()).toISOString();
    const record = {
      id: `rec_${crypto.randomBytes(8).toString('hex')}`,
      kind: 'video',
      title: `${stripAllowedExtension(finalFileName)} (Recovered)`,
      fileName: finalFileName,
      mimeType: 'video/webm',
      sizeBytes: inspection.sizeBytes,
      durationMs: 0, // Honest: duration cannot be inferred reliably from a crashed WebM fragment
      width: null,
      height: null,
      fps: null,
      qualityPreset: null,
      sourceName: 'Recovered partial capture',
      sourceType: 'screen',
      includeMic: false,
      includeSystemAudio: false,
      interrupted: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this._records.push(record);
    try {
      this._saveIndex();
    } catch (err) {
      this._records.pop();
      try {
        this.fs.renameSync(safeFinal.filePath, safePart.filePath);
      } catch {
        // leave finalized file on disk if rollback fails
      }
      return {
        ok: false,
        preserved: true,
        error: `Could not update recordings index during recovery: ${err instanceof Error ? err.message : String(err)}`,
        state: this.getState(),
      };
    }

    this._emitState();
    return {
      ok: true,
      recovered: true,
      recording: this._serializeRecord(record),
      warning: 'Duration could not be determined from the recovered fragment; verify playback in your media player.',
      state: this.getState(),
    };
  }

  deletePartialRecording(rawFileName, confirmed) {
    if (confirmed !== true) {
      return { ok: false, error: 'Explicit confirmation is required before deleting a temporary recording.' };
    }
    if (typeof rawFileName !== 'string' || !PARTIAL_FILENAME_REGEX.test(rawFileName.trim())) {
      return { ok: false, error: 'Invalid partial recording filename.' };
    }
    const fileName = rawFileName.trim();
    if (this._activeSession?.tempFilePath && path.basename(this._activeSession.tempFilePath) === fileName) {
      return { ok: false, error: 'Cannot delete the temporary file of an active recording session.' };
    }
    const safePart = this._safePath(fileName);
    if (!safePart.ok) return safePart;
    if (this.fs.existsSync(safePart.filePath)) {
      try {
        this.fs.unlinkSync(safePart.filePath);
      } catch (err) {
        return {
          ok: false,
          error: `Failed to delete temporary file: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
    this._emitState();
    return { ok: true, deletedFileName: fileName, state: this.getState() };
  }

  reindexOrphans() {
    const dirCheck = this._assertSafeDir();
    if (!dirCheck.ok) return dirCheck;
    if (!this.fs.existsSync(this.recordingsDir)) {
      return { ok: true, reindexedCount: 0, state: this.getState() };
    }

    const indexedNames = new Set(this._records.map((r) => String(r.fileName).toLowerCase()));
    const added = [];
    try {
      const entries = this.fs.readdirSync(this.recordingsDir);
      for (const name of entries) {
        const ext = path.extname(name).toLowerCase();
        if (!ALLOWED_EXTENSIONS.has(ext)) continue;
        if (indexedNames.has(name.toLowerCase())) continue;
        const safe = this._safePath(name);
        if (!safe.ok || !this.fs.existsSync(safe.filePath)) continue;
        let stat;
        try {
          stat = this.fs.lstatSync(safe.filePath);
          if (stat.isSymbolicLink() || !stat.isFile()) continue;
        } catch {
          continue;
        }
        const isVideo = VIDEO_EXTENSIONS.has(ext);
        const mimeType = isVideo ? 'video/webm' : ext === '.png' ? 'image/png' : 'image/jpeg';
        const record = {
          id: `${isVideo ? 'rec' : 'img'}_${crypto.randomBytes(8).toString('hex')}`,
          kind: isVideo ? 'video' : 'screenshot',
          title: stripAllowedExtension(name),
          fileName: name,
          mimeType,
          sizeBytes: stat.size,
          durationMs: 0,
          width: null,
          height: null,
          fps: null,
          qualityPreset: null,
          sourceName: 'Reindexed local file',
          sourceType: 'screen',
          includeMic: false,
          includeSystemAudio: false,
          interrupted: false,
          createdAt: stat.mtime.toISOString(),
          updatedAt: new Date(this.now()).toISOString(),
        };
        added.push(record);
        indexedNames.add(name.toLowerCase());
      }
      const prevLen = this._records.length;
      if (added.length > 0) {
        this._records.push(...added);
        try {
          this._saveIndex();
        } catch (saveErr) {
          // Roll back in-memory additions so memory never diverges from disk
          this._records.length = prevLen;
          return {
            ok: false,
            error: `Failed to save reindexed recordings index: ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`,
            state: this.getState(),
          };
        }
      } else if (this._indexWarning?.code === 'corrupt_index_backed_up') {
        try {
          this._saveIndex();
        } catch (saveErr) {
          return {
            ok: false,
            error: `Failed to rebuild recordings index: ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`,
            state: this.getState(),
          };
        }
      }

      if (this._indexWarning?.code === 'corrupt_index_backed_up') {
        this._indexWarning = null;
      } else if (this._indexWarning?.code === 'delete_index_inconsistent') {
        const stillMissing = this._records.some((r) => {
          const s = this._safePath(r.fileName);
          return !s.ok || !this.fs.existsSync(s.filePath);
        });
        if (added.length > 0 && !stillMissing) {
          this._indexWarning = null;
        }
      }

      this._emitState();
      return { ok: true, reindexedCount: added.length, state: this.getState() };
    } catch (err) {
      return {
        ok: false,
        error: `Failed to reindex recordings folder: ${err instanceof Error ? err.message : String(err)}`,
        state: this.getState(),
      };
    }
  }

  dispose(options = {}) {
    if (this._disposed) return;
    this._disposed = true;
    const preservePartial = options.preservePartial !== false;
    if (this._activeSession) {
      if (preservePartial && this._activeSession.bytesWritten > 0) {
        this.stopSession(this._activeSession.sessionId, { interrupted: true });
      } else {
        this.abortSession(this._activeSession.sessionId, 'Application shutting down.');
      }
    } else {
      this._closeActiveFd();
    }
  }
}

/**
 * Coordinates graceful shutdown between Electron main process and the renderer
 * when a screen recording is active. Ensures only one warning dialog is ever
 * shown, waits for the renderer to stop MediaRecorder and flush pending chunks,
 * and falls back to preserving partial footage on timeout or failure.
 */
async function coordinateRecorderShutdown({
  screenRecorder,
  confirmStopAndSave,
  requestRendererFlush,
  onRequestFinished,
  reason = 'Application closing',
  timeoutMs = 8000,
}) {
  const activeSession = screenRecorder?.getState?.()?.activeSession;
  if (!activeSession) {
    return { proceed: true, flushedByRenderer: false, timedOut: false, preservedPartial: false };
  }

  const confirmed = typeof confirmStopAndSave === 'function' ? Boolean(confirmStopAndSave(activeSession)) : true;
  if (!confirmed) {
    return { proceed: false, flushedByRenderer: false, timedOut: false, preservedPartial: false };
  }

  let flushedByRenderer = false;
  let timedOut = false;

  if (typeof requestRendererFlush === 'function') {
    const requestId = `shut_${crypto.randomBytes(6).toString('hex')}`;
    let timer = null;
    try {
      const outcome = await Promise.race([
        Promise.resolve(requestRendererFlush(requestId, reason)).then((res) => ({ kind: 'ack', res })),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ kind: 'timeout' }), Math.max(50, timeoutMs));
        }),
      ]);
      if (outcome.kind === 'timeout') {
        timedOut = true;
      } else if (outcome.kind === 'ack' && outcome.res && outcome.res.ok) {
        flushedByRenderer = true;
      }
    } catch {
      flushedByRenderer = false;
    } finally {
      if (timer) clearTimeout(timer);
      if (typeof onRequestFinished === 'function') {
        onRequestFinished(requestId);
      }
    }
  }

  let preservedPartial = false;
  if (screenRecorder && screenRecorder.getState().activeSession) {
    screenRecorder.dispose({ preservePartial: true });
    preservedPartial = true;
  }

  return { proceed: true, flushedByRenderer, timedOut, preservedPartial };
}

/**
 * Single-flight shutdown state controller shared by Electron main.cjs and tests.
 * Prevents sticky shutdownConfirmed flags, duplicate confirmation dialogs, and
 * leaked pendingShutdownAcks entries on timeout or cancellation.
 */
function createAppShutdownController({
  app,
  dialog,
  getMainWindow,
  getScreenRecorder,
  timeoutMs = 8000,
}) {
  let isQuitting = false;
  let cleanupFinished = false;
  let confirmedShutdownSessionId = null;
  let shutdownCoordinatorPromise = null;
  const pendingShutdownAcks = new Map();

  function resolveShutdownAck(requestId, payload) {
    const entry = pendingShutdownAcks.get(requestId);
    if (!entry) return false;
    pendingShutdownAcks.delete(requestId);
    entry.resolve(payload);
    return true;
  }

  function clearPendingAck(requestId) {
    pendingShutdownAcks.delete(requestId);
  }

  function sendRecorderShutdownToRenderer(requestId, reason) {
    const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
    if (!win || win.isDestroyed?.() || !win.webContents || win.webContents.isDestroyed?.()) {
      return Promise.resolve({ ok: false, status: 'error', error: 'Main window unavailable.' });
    }
    return new Promise((resolve) => {
      pendingShutdownAcks.set(requestId, { resolve });
      try {
        win.webContents.send('jarvis:recorder-shutdown-request', { requestId, reason });
      } catch (err) {
        pendingShutdownAcks.delete(requestId);
        resolve({ ok: false, status: 'error', error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  function isSessionConfirmedForShutdown(activeRec) {
    return Boolean(activeRec && confirmedShutdownSessionId && confirmedShutdownSessionId === activeRec.sessionId);
  }

  function resetShutdownConfirmation() {
    confirmedShutdownSessionId = null;
  }

  function requestGracefulAppQuit(reason = 'Application closing') {
    const screenRecorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
    const activeRec = screenRecorder?.getState?.()?.activeSession || null;
    if (cleanupFinished || (activeRec && isSessionConfirmedForShutdown(activeRec))) {
      isQuitting = true;
      app.quit();
      return Promise.resolve({ proceed: true });
    }
    if (shutdownCoordinatorPromise) {
      return shutdownCoordinatorPromise;
    }

    const targetSessionId = activeRec ? activeRec.sessionId : null;
    shutdownCoordinatorPromise = coordinateRecorderShutdown({
      screenRecorder,
      reason,
      timeoutMs,
      confirmStopAndSave: () => {
        const win = typeof getMainWindow === 'function' ? getMainWindow() : null;
        const boxOpts = {
          type: 'warning',
          buttons: ['Stop & Save Recording', 'Keep Recording'],
          defaultId: 1,
          cancelId: 1,
          title: 'Screen Recording in Progress',
          message: 'A local screen recording is currently active.',
          detail: 'Closing Jarvis now will stop the recorder, flush pending footage, and save the capture locally.',
        };
        const choice = win && !win.isDestroyed?.()
          ? dialog.showMessageBoxSync(win, boxOpts)
          : dialog.showMessageBoxSync(boxOpts);
        return choice === 0;
      },
      requestRendererFlush: (requestId, reqReason) => sendRecorderShutdownToRenderer(requestId, reqReason),
      onRequestFinished: (requestId) => clearPendingAck(requestId),
    })
      .then((outcome) => {
        if (!outcome.proceed) {
          isQuitting = false;
          confirmedShutdownSessionId = null;
          return outcome;
        }
        confirmedShutdownSessionId = targetSessionId;
        isQuitting = true;
        app.quit();
        return outcome;
      })
      .finally(() => {
        shutdownCoordinatorPromise = null;
      });

    return shutdownCoordinatorPromise;
  }

  return {
    resolveShutdownAck,
    clearPendingAck,
    requestGracefulAppQuit,
    isSessionConfirmedForShutdown,
    resetShutdownConfirmation,
    getPendingAckCount: () => pendingShutdownAcks.size,
    isCoordinatorActive: () => Boolean(shutdownCoordinatorPromise),
    isQuitting: () => isQuitting,
    setIsQuitting: (val) => {
      isQuitting = Boolean(val);
    },
    isCleanupFinished: () => cleanupFinished,
    setCleanupFinished: (val) => {
      cleanupFinished = Boolean(val);
    },
    shouldPreventForActiveRecording: () => {
      const screenRecorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      const activeRec = screenRecorder?.getState?.()?.activeSession || null;
      return Boolean(activeRec && !isSessionConfirmedForShutdown(activeRec));
    },
    handleWindowClose(event, onAllowClose) {
      if (this.shouldPreventForActiveRecording()) {
        event.preventDefault();
        if (!shutdownCoordinatorPromise) {
          void requestGracefulAppQuit('Main window closed');
        }
        return false;
      }
      confirmedShutdownSessionId = null;
      isQuitting = true;
      if (typeof onAllowClose === 'function') onAllowClose();
      return true;
    },
    handleBeforeQuit(event, onProceedCleanup) {
      if (cleanupFinished) return true;
      if (this.shouldPreventForActiveRecording()) {
        event.preventDefault();
        if (!shutdownCoordinatorPromise) {
          void requestGracefulAppQuit('Application quit');
        }
        return false;
      }
      confirmedShutdownSessionId = null;
      isQuitting = true;
      if (typeof onProceedCleanup === 'function') onProceedCleanup();
      return true;
    },
  };
}

module.exports = {
  RECORDING_ID_REGEX,
  PARTIAL_FILENAME_REGEX,
  SOURCE_ID_REGEX,
  ALLOWED_EXTENSIONS,
  ALLOWED_VIDEO_MIME_TYPES,
  WINDOWS_RESERVED_NAMES,
  MAX_CHUNK_BYTES,
  MAX_READ_CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  MAX_RECORDING_BYTES,
  validateRecordingId,
  validateSourceId,
  getCompatibleExportExtensions,
  inspectWebmEbmlHeader,
  hasValidWebmHeader,
  sanitizeRecordingName,
  resolveSafeRecordingsDir,
  resolveSafeRecordingPath,
  validateVideoMimeType,
  validateImageDataUrl,
  computeCapabilities,
  formatAutoTimestamp,
  coordinateRecorderShutdown,
  createAppShutdownController,
  ScreenRecorderManager,
};
