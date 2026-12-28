import fs from 'node:fs';
import path from 'node:path';

export interface SafeLoadOptions<T> {
  createDefault: () => T;
  validate: (raw: unknown) => raw is T;
  migrate?: (raw: unknown) => T;
  label: string;
}

export interface SafeLoadResult<T> {
  data: T;
  recoveredFromBackup: boolean;
  quarantinedFile?: string;
  degradedReadOnly: boolean;
  error?: string;
}

function tryFsyncFd(fd: number): void {
  try {
    fs.fsyncSync(fd);
  } catch {
    // Some virtual/network filesystems do not support fsync on all descriptors.
  }
}

function tryFsyncDir(dirPath: string): void {
  let fd: number | null = null;
  try {
    fd = fs.openSync(dirPath, 'r');
    tryFsyncFd(fd);
  } catch {
    // Windows and some filesystems disallow opening directories for fsync.
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function readAndParseJson(filePath: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    const rawText = fs.readFileSync(filePath, 'utf-8');
    if (!rawText.trim()) {
      return { ok: false, error: 'File is empty.' };
    }
    return { ok: true, value: JSON.parse(rawText) as unknown };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON.' };
  }
}

function quarantineCorruptFile(filePath: string): string | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let target = `${filePath}.corrupt-${stamp}`;
  let suffix = 1;
  while (fs.existsSync(target)) {
    target = `${filePath}.corrupt-${stamp}-${suffix}`;
    suffix += 1;
  }
  try {
    fs.copyFileSync(filePath, target);
    return target;
  } catch {
    return undefined;
  }
}

/**
 * Safely writes JSON atomically:
 * 1. Validates JSON serializability in memory.
 * 2. Copies current primary to `.bak` ONLY if current primary exists and parses as valid JSON.
 * 3. Writes to a temp file, calls fsyncSync, closes, then atomically renames over primary.
 * 4. Best-effort directory fsync.
 */
export function writeJsonAtomic<T>(
  filePath: string,
  data: T,
  options?: { isValidBackup?: (raw: unknown) => boolean; degradedReadOnly?: boolean; label?: string }
): void {
  if (options?.degradedReadOnly) {
    throw new Error(
      `Refusing to overwrite ${options.label || path.basename(filePath)} while in degraded read-only mode after unrecoverable corruption.`
    );
  }

  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const serialized = JSON.stringify(data, null, 2);
  // Sanity-check serialized payload is valid JSON before touching disk
  JSON.parse(serialized);

  // Never overwrite a valid .bak with a corrupt primary file
  if (fs.existsSync(filePath)) {
    const existing = readAndParseJson(filePath);
    const validForBackup = existing.ok && (!options?.isValidBackup || options.isValidBackup(existing.value));
    if (validForBackup) {
      const bakPath = `${filePath}.bak`;
      const bakTmp = `${bakPath}.${process.pid}.${Date.now()}.tmp`;
      const bakFd = fs.openSync(bakTmp, 'w');
      try {
        fs.writeFileSync(bakFd, fs.readFileSync(filePath));
        tryFsyncFd(bakFd);
      } finally {
        fs.closeSync(bakFd);
      }
      fs.renameSync(bakTmp, bakPath);
    }
  }

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, serialized, 'utf-8');
    tryFsyncFd(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
  fs.closeSync(fd);

  try {
    fs.renameSync(tmpPath, filePath);
    tryFsyncDir(dir);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Loads JSON safely with `.corrupt-<timestamp>` quarantine, `.bak` recovery,
 * migration/validation on both primary and backup, and degraded read-only fallback
 * so subsequent saves never permanently destroy unrecoverable files.
 */
export function loadJsonSafe<T>(filePath: string, options: SafeLoadOptions<T>): SafeLoadResult<T> {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  if (!fs.existsSync(filePath)) {
    const bakPath = `${filePath}.bak`;
    if (fs.existsSync(bakPath)) {
      const bakParsed = readAndParseJson(bakPath);
      if (bakParsed.ok) {
        try {
          const migrated = options.migrate ? options.migrate(bakParsed.value) : (bakParsed.value as T);
          if (options.validate(migrated)) {
            writeJsonAtomic(filePath, migrated, { isValidBackup: options.validate, label: options.label });
            return { data: migrated, recoveredFromBackup: true, degradedReadOnly: false };
          }
        } catch {
          // fall through to fresh default
        }
      }
    }
    const init = options.createDefault();
    writeJsonAtomic(filePath, init, { isValidBackup: options.validate, label: options.label });
    return { data: init, recoveredFromBackup: false, degradedReadOnly: false };
  }

  const primaryParsed = readAndParseJson(filePath);
  if (primaryParsed.ok) {
    try {
      const migrated = options.migrate ? options.migrate(primaryParsed.value) : (primaryParsed.value as T);
      if (options.validate(migrated)) {
        return { data: migrated, recoveredFromBackup: false, degradedReadOnly: false };
      }
    } catch {
      // fall through to quarantine & backup recovery
    }
  }

  // Primary is unreadable, corrupt JSON, or fails schema validation — preserve it!
  const quarantinedFile = quarantineCorruptFile(filePath);
  const bakPath = `${filePath}.bak`;
  if (fs.existsSync(bakPath)) {
    const bakParsed = readAndParseJson(bakPath);
    if (bakParsed.ok) {
      try {
        const migrated = options.migrate ? options.migrate(bakParsed.value) : (bakParsed.value as T);
        if (options.validate(migrated)) {
          // Restore primary atomically without touching the preserved corrupt copy
          const restoreTmp = `${filePath}.${process.pid}.${Date.now()}.restore.tmp`;
          const fd = fs.openSync(restoreTmp, 'w');
          try {
            fs.writeFileSync(fd, JSON.stringify(migrated, null, 2), 'utf-8');
            tryFsyncFd(fd);
          } finally {
            fs.closeSync(fd);
          }
          fs.renameSync(restoreTmp, filePath);
          tryFsyncDir(dir);
          return {
            data: migrated,
            recoveredFromBackup: true,
            quarantinedFile,
            degradedReadOnly: false,
            error: `Primary ${options.label} was corrupt and restored from valid backup.`,
          };
        }
      } catch {
        // fall through to degraded read-only mode
      }
    }
  }

  // Both primary and backup are unrecoverable: quarantine backup too if present and lock writes!
  if (fs.existsSync(bakPath)) {
    quarantineCorruptFile(bakPath);
  }
  return {
    data: options.createDefault(),
    recoveredFromBackup: false,
    quarantinedFile,
    degradedReadOnly: true,
    error: `Both primary and backup ${options.label} files are corrupt. Quarantined copy saved; writes are locked to prevent data loss.`,
  };
}
