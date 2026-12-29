import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CURATED_VOICE_MODEL_CATALOG,
  PIPER_VOICES_REGISTRY_URL,
  assessVoiceModelForHardware,
  getCuratedVoiceModel,
  parsePiperVoicesRegistryJson,
  validateVoiceDownloadUrl,
  validateVoiceModelId,
  type AssessedVoiceModelItem,
  type CuratedVoiceModelEntry,
  type VoiceDownloadJob,
  type VoiceModelDownloadArtifact,
} from '../../src/shared/voiceCatalog';
import {
  validateOnnxModelBuffer,
  validatePiperConfigJson,
  type ParsedPiperModelJson,
} from '../../src/shared/voiceAudioDsp';

export interface VoiceModelManagerOptions {
  modelsDir: string;
  externalSearchDirs?: string[];
  fetchImpl?: typeof fetch;
  onJobUpdate?: (job: VoiceDownloadJob) => void;
  maxJobHistory?: number;
  diskSpaceCheck?: (dirPath: string) => number | null;
}

export interface VoiceCatalogMeta {
  sourceUrl: string;
  updatedAt: string | null;
  curatedCount: number;
  dynamicCount: number;
  totalCount: number;
  fromCache: boolean;
}

export interface VoiceModelAgentUsage {
  id: string;
  name: string;
  viaGlobal?: boolean;
}

export interface VoiceModelDetails {
  modelId: string;
  installed: boolean;
  externalDetected: boolean;
  installPath: string | null;
  primaryFile: string | null;
  onnxValid: boolean | null;
  jsonValid: boolean | null;
  metadata: ParsedPiperModelJson | null;
  modelCardText: string | null;
  partialDownloadBytes: number;
}

interface ActiveDownloadEntry {
  job: VoiceDownloadJob;
  controller: AbortController;
  promise: Promise<VoiceDownloadJob>;
  cleaning: boolean;
  preservePartial: boolean;
}

interface PersistedCatalogCache {
  version: 1;
  sourceUrl: string;
  updatedAt: string;
  entries: CuratedVoiceModelEntry[];
}

const MAX_REDIRECT_HOPS = 5;
const MAX_CATALOG_JSON_BYTES = 10 * 1024 * 1024;
const MAX_MODEL_CARD_BYTES = 32 * 1024;
const MAX_CONFIG_JSON_BYTES = 2 * 1024 * 1024;
const PROGRESS_EMIT_INTERVAL_MS = 150;
const PROGRESS_EMIT_STEP_PCT = 2;
const DISK_SPACE_SAFETY_MARGIN_BYTES = 16 * 1024 * 1024;
const CATALOG_CACHE_FILENAME = 'piper-catalog-cache.json';

function safeLstat(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export function resolveSafeVoiceSubpath(baseDir: string, relativeParts: string[]): string | null {
  const resolvedBase = path.resolve(baseDir);
  for (const part of relativeParts) {
    if (!part || part.includes('\0') || part === '.' || part === '..' || /[\\/]/.test(part)) {
      return null;
    }
  }
  const resolvedTarget = path.resolve(resolvedBase, ...relativeParts);
  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
  if (!resolvedTarget.startsWith(prefix)) {
    return null;
  }
  return resolvedTarget;
}

function defaultDiskSpaceCheck(dirPath: string): number | null {
  try {
    const statfs = (fs as unknown as { statfsSync?: (p: string) => { bavail: number; bsize: number } }).statfsSync;
    if (typeof statfs !== 'function') return null;
    const stats = statfs(dirPath);
    if (!Number.isFinite(stats.bavail) || !Number.isFinite(stats.bsize)) return null;
    return Math.max(0, stats.bavail * stats.bsize);
  } catch {
    return null;
  }
}

function defaultExternalSearchDirs(): string[] {
  const dirs: string[] = [];
  const envVars = [
    process.env.JARVIS_VOICE_MODELS_DIR,
    process.env.WHISPER_MODELS_DIR,
    process.env.PIPER_VOICES_DIR,
  ];
  for (const raw of envVars) {
    if (raw && raw.trim()) dirs.push(path.resolve(raw.trim()));
  }
  const home = os.homedir();
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    dirs.push(
      path.join(localAppData, 'whisper', 'models'),
      path.join(localAppData, 'piper', 'voices'),
      path.join(appData, 'com.pais.handy', 'models')
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
    dirs.push(
      path.join(xdgData, 'whisper'),
      path.join(xdgData, 'whisper.cpp', 'models'),
      path.join(xdgData, 'piper', 'voices'),
      path.join(xdgData, 'com.pais.handy', 'models')
    );
  }
  return [...new Set(dirs)];
}

function computeFileDigests(filePath: string): { sha256: string; md5: string; size: number } {
  const sha = crypto.createHash('sha256');
  const md5 = crypto.createHash('md5');
  const fd = fs.openSync(filePath, 'r');
  let total = 0;
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const read = fs.readSync(fd, buf, 0, buf.length, null);
      if (read <= 0) break;
      const chunk = buf.subarray(0, read);
      sha.update(chunk);
      md5.update(chunk);
      total += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { sha256: sha.digest('hex'), md5: md5.digest('hex'), size: total };
}

function parseContentRangeStart(header: string | null): { start: number; end: number; total: number | null } | null {
  if (!header) return null;
  const match = header.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return null;
  if (total !== null && (!Number.isSafeInteger(total) || total <= end)) return null;
  return { start, end, total };
}

export class VoiceModelManager {
  public readonly voiceModelsRoot: string;
  private readonly sttDir: string;
  private readonly ttsDir: string;
  private readonly catalogCachePath: string;
  private readonly externalSearchDirs: string[];
  private readonly fetchImpl: typeof fetch;
  private readonly onJobUpdate?: (job: VoiceDownloadJob) => void;
  private readonly maxJobHistory: number;
  private readonly diskSpaceCheck: (dirPath: string) => number | null;
  private readonly jobs = new Map<string, VoiceDownloadJob>();
  private readonly activeDownloads = new Map<string, ActiveDownloadEntry>();
  private readonly inUseCounts = new Map<string, number>();
  private readonly dynamicEntries = new Map<string, CuratedVoiceModelEntry>();
  private catalogMeta: { sourceUrl: string; updatedAt: string | null; fromCache: boolean } = {
    sourceUrl: PIPER_VOICES_REGISTRY_URL,
    updatedAt: null,
    fromCache: false,
  };

  constructor(options: VoiceModelManagerOptions) {
    this.voiceModelsRoot = path.resolve(options.modelsDir, 'voice');
    this.sttDir = path.join(this.voiceModelsRoot, 'stt');
    this.ttsDir = path.join(this.voiceModelsRoot, 'tts');
    this.catalogCachePath = path.join(this.voiceModelsRoot, CATALOG_CACHE_FILENAME);
    this.externalSearchDirs = options.externalSearchDirs ?? defaultExternalSearchDirs();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onJobUpdate = options.onJobUpdate;
    this.maxJobHistory = Math.max(1, Math.trunc(options.maxJobHistory ?? 20));
    this.diskSpaceCheck = options.diskSpaceCheck ?? defaultDiskSpaceCheck;
    this.ensureDirs();
    this.loadCatalogCache();
  }

  private ensureDirs(): void {
    for (const dir of [this.voiceModelsRoot, this.sttDir, this.ttsDir]) {
      const stat = safeLstat(dir);
      if (stat && stat.isSymbolicLink()) {
        throw new Error(`Diretório de modelos de voz não pode ser symlink: ${dir}`);
      }
      if (!stat) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
  }

  private loadCatalogCache(): void {
    try {
      const stat = safeLstat(this.catalogCachePath);
      if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_CATALOG_JSON_BYTES) {
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(this.catalogCachePath, 'utf8')) as Partial<PersistedCatalogCache>;
      if (!parsed || !Array.isArray(parsed.entries)) return;
      this.dynamicEntries.clear();
      for (const entry of parsed.entries) {
        if (!entry || typeof entry !== 'object') continue;
        const idCheck = validateVoiceModelId(entry.id);
        if (!idCheck.ok) continue;
        if (getCuratedVoiceModel(idCheck.modelId)) continue;
        if (!Array.isArray(entry.artifacts) || entry.artifacts.length === 0) continue;
        const urlsOk = entry.artifacts.every((a) => validateVoiceDownloadUrl(a.url).ok);
        if (!urlsOk) continue;
        this.dynamicEntries.set(idCheck.modelId, entry);
      }
      this.catalogMeta = {
        sourceUrl: typeof parsed.sourceUrl === 'string' ? parsed.sourceUrl : PIPER_VOICES_REGISTRY_URL,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        fromCache: this.dynamicEntries.size > 0,
      };
    } catch {
      // Ignore corrupt cache safely; curated catalog always stays available offline.
    }
  }

  private saveCatalogCache(sourceUrl: string, updatedAt: string, entries: CuratedVoiceModelEntry[]): void {
    const tmpPath = `${this.catalogCachePath}.tmp`;
    const st = safeLstat(this.catalogCachePath);
    if (st && st.isSymbolicLink()) return;
    const payload: PersistedCatalogCache = {
      version: 1,
      sourceUrl,
      updatedAt,
      entries,
    };
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.catalogCachePath);
  }

  public getCatalogMeta(): VoiceCatalogMeta {
    const curatedCount = CURATED_VOICE_MODEL_CATALOG.length;
    const dynamicCount = this.dynamicEntries.size;
    return {
      sourceUrl: this.catalogMeta.sourceUrl,
      updatedAt: this.catalogMeta.updatedAt,
      curatedCount,
      dynamicCount,
      totalCount: curatedCount + dynamicCount,
      fromCache: this.catalogMeta.fromCache,
    };
  }

  public getAllEntries(): CuratedVoiceModelEntry[] {
    const curatedIds = new Set(CURATED_VOICE_MODEL_CATALOG.map((m) => m.id));
    const extras: CuratedVoiceModelEntry[] = [];
    for (const [id, entry] of this.dynamicEntries.entries()) {
      if (!curatedIds.has(id)) {
        extras.push(entry);
      }
    }
    return [...CURATED_VOICE_MODEL_CATALOG, ...extras];
  }

  public getModelEntry(modelId: string): CuratedVoiceModelEntry | null {
    const curated = getCuratedVoiceModel(modelId);
    if (curated) return curated;
    return this.dynamicEntries.get(modelId) ?? null;
  }

  /**
   * Manually refreshes the official Piper voices index from HTTPS allowlisted registry.
   * NEVER invoke automatically on startup.
   */
  public async refreshOfficialCatalog(options?: {
    url?: string;
    signal?: AbortSignal;
  }): Promise<{
    ok: boolean;
    meta: VoiceCatalogMeta;
    addedCount: number;
    error?: string;
  }> {
    const sourceUrl = options?.url ?? PIPER_VOICES_REGISTRY_URL;
    const urlCheck = validateVoiceDownloadUrl(sourceUrl);
    if (!urlCheck.ok) {
      return { ok: false, meta: this.getCatalogMeta(), addedCount: 0, error: urlCheck.error };
    }

    const controller = new AbortController();
    const onExtAbort = () => controller.abort('cancelled');
    if (options?.signal) {
      if (options.signal.aborted) controller.abort('cancelled');
      else options.signal.addEventListener('abort', onExtAbort, { once: true });
    }
    const timeout = setTimeout(() => controller.abort('timeout'), 20_000);

    try {
      const fetched = await this.fetchWithManualRedirects(sourceUrl, controller.signal);
      if (!fetched.ok) {
        return { ok: false, meta: this.getCatalogMeta(), addedCount: 0, error: fetched.error };
      }
      const resp = fetched.response;
      if (!resp.ok) {
        return {
          ok: false,
          meta: this.getCatalogMeta(),
          addedCount: 0,
          error: `Servidor devolveu HTTP ${resp.status} ao atualizar o catálogo oficial.`,
        };
      }
      const contentLen = resp.headers.get('content-length');
      if (contentLen && Number(contentLen) > MAX_CATALOG_JSON_BYTES) {
        return {
          ok: false,
          meta: this.getCatalogMeta(),
          addedCount: 0,
          error: 'Catálogo oficial excede o limite de tamanho permitido (10 MB).',
        };
      }

      const chunks: Buffer[] = [];
      let total = 0;
      if (resp.body) {
        const reader = resp.body.getReader();
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_CATALOG_JSON_BYTES) {
            await reader.cancel('size_limit').catch(() => {});
            return {
              ok: false,
              meta: this.getCatalogMeta(),
              addedCount: 0,
              error: 'Catálogo oficial excede o limite de tamanho permitido (10 MB).',
            };
          }
          chunks.push(Buffer.from(value));
        }
      } else {
        const raw = Buffer.from(await resp.arrayBuffer());
        if (raw.byteLength > MAX_CATALOG_JSON_BYTES) {
          return {
            ok: false,
            meta: this.getCatalogMeta(),
            addedCount: 0,
            error: 'Catálogo oficial excede o limite de tamanho permitido (10 MB).',
          };
        }
        chunks.push(raw);
      }

      const text = Buffer.concat(chunks).toString('utf8');
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(text);
      } catch {
        return {
          ok: false,
          meta: this.getCatalogMeta(),
          addedCount: 0,
          error: 'Resposta do catálogo oficial não é JSON válido.',
        };
      }

      const parsedEntries = parsePiperVoicesRegistryJson(rawJson);
      if (parsedEntries.length === 0) {
        return {
          ok: false,
          meta: this.getCatalogMeta(),
          addedCount: 0,
          error: 'O catálogo oficial recebido não contém entradas Piper válidas.',
        };
      }

      const curatedIds = new Set(CURATED_VOICE_MODEL_CATALOG.map((m) => m.id));
      const nextDynamic: CuratedVoiceModelEntry[] = [];
      this.dynamicEntries.clear();
      for (const entry of parsedEntries) {
        if (curatedIds.has(entry.id)) continue;
        this.dynamicEntries.set(entry.id, entry);
        nextDynamic.push(entry);
      }
      const updatedAt = new Date().toISOString();
      this.catalogMeta = { sourceUrl, updatedAt, fromCache: false };
      this.saveCatalogCache(sourceUrl, updatedAt, nextDynamic);

      return {
        ok: true,
        meta: this.getCatalogMeta(),
        addedCount: nextDynamic.length,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        meta: this.getCatalogMeta(),
        addedCount: 0,
        error: controller.signal.aborted ? 'Atualização do catálogo cancelada ou expirou.' : msg,
      };
    } finally {
      clearTimeout(timeout);
      if (options?.signal) {
        options.signal.removeEventListener('abort', onExtAbort);
      }
    }
  }

  public getModelDir(entry: CuratedVoiceModelEntry): string | null {
    const kindDir = entry.kind === 'stt' ? this.sttDir : this.ttsDir;
    return resolveSafeVoiceSubpath(kindDir, [entry.id]);
  }

  public acquireModelUse(modelId: string): () => void {
    const current = this.inUseCounts.get(modelId) ?? 0;
    this.inUseCounts.set(modelId, current + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.inUseCounts.get(modelId) ?? 1) - 1;
      if (next <= 0) this.inUseCounts.delete(modelId);
      else this.inUseCounts.set(modelId, next);
    };
  }

  public isModelInUse(modelId: string): boolean {
    return (this.inUseCounts.get(modelId) ?? 0) > 0;
  }

  public listJobs(): VoiceDownloadJob[] {
    return [...this.jobs.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, this.maxJobHistory)
      .map((j) => ({ ...j }));
  }

  public getJob(modelId: string): VoiceDownloadJob | null {
    const check = validateVoiceModelId(modelId);
    if (!check.ok) return null;
    const found = this.jobs.get(check.modelId);
    return found ? { ...found } : null;
  }

  private pruneOldTerminalJobs(): void {
    if (this.jobs.size <= this.maxJobHistory) return;
    const terminal = [...this.jobs.values()]
      .filter((j) => j.status === 'completed' || j.status === 'cancelled' || j.status === 'failed')
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    for (const item of terminal) {
      if (this.jobs.size <= this.maxJobHistory) break;
      this.jobs.delete(item.modelId);
    }
  }

  private emitJob(job: VoiceDownloadJob): void {
    this.jobs.set(job.modelId, { ...job });
    this.pruneOldTerminalJobs();
    if (this.onJobUpdate) {
      try {
        this.onJobUpdate({ ...job });
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private findArtifactFileInDir(artifact: VoiceModelDownloadArtifact, dir: string): string | null {
    const candidates = [artifact.filename, ...(artifact.altFilenames ?? [])];
    for (const name of candidates) {
      const candidate = resolveSafeVoiceSubpath(dir, [name]);
      if (!candidate) continue;
      const stat = safeLstat(candidate);
      if (stat && !stat.isSymbolicLink() && stat.isFile() && stat.size > 0) {
        return candidate;
      }
    }
    return null;
  }

  private locateArtifactsInDir(entry: CuratedVoiceModelEntry, dir: string): string[] | null {
    const required = entry.artifacts.filter((a) => !a.optional);
    if (required.length === 0) return null;
    const resolved: string[] = [];
    for (const artifact of required) {
      const match = this.findArtifactFileInDir(artifact, dir);
      if (!match) return null;
      resolved.push(match);
    }
    return resolved;
  }

  public getPartialDownloadBytes(modelId: string): number {
    const entry = this.getModelEntry(modelId);
    if (!entry) return 0;
    const targetDir = this.getModelDir(entry);
    if (!targetDir) return 0;
    let total = 0;
    for (const artifact of entry.artifacts) {
      const tempPath = resolveSafeVoiceSubpath(targetDir, [`${artifact.filename}.downloading`]);
      if (!tempPath) continue;
      const st = safeLstat(tempPath);
      if (st && !st.isSymbolicLink() && st.isFile() && st.size > 0) {
        total += st.size;
      }
    }
    return total;
  }

  public resolveInstalledModel(modelId: string): {
    installed: boolean;
    externalDetected: boolean;
    installPath: string | null;
    primaryFile: string | null;
  } {
    const entry = this.getModelEntry(modelId);
    if (!entry || entry.artifacts.length === 0) {
      return { installed: false, externalDetected: false, installPath: null, primaryFile: null };
    }

    const managedDir = this.getModelDir(entry);
    if (managedDir) {
      const dirStat = safeLstat(managedDir);
      if (dirStat && !dirStat.isSymbolicLink() && dirStat.isDirectory()) {
        const files = this.locateArtifactsInDir(entry, managedDir);
        if (files && files[0]) {
          return {
            installed: true,
            externalDetected: false,
            installPath: managedDir,
            primaryFile: files[0],
          };
        }
      }
    }

    // External read-only discovery (never duplicates or renames user files)
    for (const extDir of this.externalSearchDirs) {
      try {
        const extStat = safeLstat(extDir);
        if (!extStat || extStat.isSymbolicLink() || !extStat.isDirectory()) continue;
        const filesDirect = this.locateArtifactsInDir(entry, extDir);
        if (filesDirect && filesDirect[0]) {
          return {
            installed: true,
            externalDetected: true,
            installPath: extDir,
            primaryFile: filesDirect[0],
          };
        }
        const nested = resolveSafeVoiceSubpath(extDir, [entry.id]);
        if (nested) {
          const nestedStat = safeLstat(nested);
          if (nestedStat && !nestedStat.isSymbolicLink() && nestedStat.isDirectory()) {
            const filesNested = this.locateArtifactsInDir(entry, nested);
            if (filesNested && filesNested[0]) {
              return {
                installed: true,
                externalDetected: true,
                installPath: nested,
                primaryFile: filesNested[0],
              };
            }
          }
        }
      } catch {
        // Ignore unreadable external directories
      }
    }

    return { installed: false, externalDetected: false, installPath: null, primaryFile: null };
  }

  public getModelDetails(rawModelId: string): VoiceModelDetails | null {
    const check = validateVoiceModelId(rawModelId);
    if (!check.ok) return null;
    const entry = this.getModelEntry(check.modelId);
    if (!entry) return null;
    const resolved = this.resolveInstalledModel(entry.id);
    const partialDownloadBytes = this.getPartialDownloadBytes(entry.id);

    if (!resolved.installed || !resolved.primaryFile || !resolved.installPath) {
      return {
        modelId: entry.id,
        installed: false,
        externalDetected: false,
        installPath: null,
        primaryFile: null,
        onnxValid: null,
        jsonValid: null,
        metadata: null,
        modelCardText: null,
        partialDownloadBytes,
      };
    }

    let onnxValid: boolean | null = null;
    let jsonValid: boolean | null = null;
    let metadata: ParsedPiperModelJson | null = null;
    let modelCardText: string | null = null;

    if (entry.engineId === 'piper' && resolved.primaryFile.endsWith('.onnx')) {
      try {
        const fd = fs.openSync(resolved.primaryFile, 'r');
        try {
          const sample = Buffer.alloc(256);
          const n = fs.readSync(fd, sample, 0, sample.length, 0);
          onnxValid = validateOnnxModelBuffer(sample.subarray(0, n)).ok;
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        onnxValid = false;
      }

      const jsonPath = `${resolved.primaryFile}.json`;
      try {
        const st = safeLstat(jsonPath);
        if (st && !st.isSymbolicLink() && st.isFile() && st.size <= MAX_CONFIG_JSON_BYTES) {
          const parsed = validatePiperConfigJson(fs.readFileSync(jsonPath, 'utf8'));
          jsonValid = parsed.ok;
          if (parsed.ok) metadata = parsed.metadata;
        } else {
          jsonValid = false;
        }
      } catch {
        jsonValid = false;
      }
    }

    const cardPath = resolveSafeVoiceSubpath(resolved.installPath, ['MODEL_CARD']);
    if (cardPath) {
      try {
        const st = safeLstat(cardPath);
        if (st && !st.isSymbolicLink() && st.isFile() && st.size > 0) {
          const readLen = Math.min(st.size, MAX_MODEL_CARD_BYTES);
          const fd = fs.openSync(cardPath, 'r');
          try {
            const buf = Buffer.alloc(readLen);
            const n = fs.readSync(fd, buf, 0, readLen, 0);
            modelCardText = buf.subarray(0, n).toString('utf8');
          } finally {
            fs.closeSync(fd);
          }
        }
      } catch {
        modelCardText = null;
      }
    }

    return {
      modelId: entry.id,
      installed: true,
      externalDetected: resolved.externalDetected,
      installPath: resolved.installPath,
      primaryFile: resolved.primaryFile,
      onnxValid,
      jsonValid,
      metadata,
      modelCardText,
      partialDownloadBytes,
    };
  }

  public getAssessedCatalog(
    hardware: { totalRamGb: number; vramGb: number; hasGpu: boolean },
    engineProbes?: Map<
      string,
      {
        executableFound?: boolean;
        compatible?: boolean;
        available?: boolean;
        version?: string | null;
        meetsPiper15?: boolean | null;
      }
    >
  ): AssessedVoiceModelItem[] {
    return this.getAllEntries().map((entry) => {
      const resolved = this.resolveInstalledModel(entry.id);
      const activeJob = this.activeDownloads.get(entry.id)?.job ?? this.jobs.get(entry.id) ?? null;
      const probeKey = `${entry.kind}:${entry.engineId}`;
      const probe = engineProbes?.get(probeKey);
      return assessVoiceModelForHardware(entry, hardware, {
        installed: resolved.installed,
        externalDetected: resolved.externalDetected,
        installPath: resolved.installPath,
        activeJob: activeJob ? { ...activeJob } : null,
        engineExecutableFound: probe?.executableFound,
        engineCompatible: probe?.compatible,
        engineAvailable: probe?.available,
        engineVersion: probe?.version ?? null,
        meetsMinPiperVersion: probe?.meetsPiper15 ?? null,
      });
    });
  }

  private async fetchWithManualRedirects(
    initialUrl: string,
    signal: AbortSignal,
    extraHeaders?: Record<string, string>
  ): Promise<{ ok: true; response: Response } | { ok: false; error: string }> {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      const check = validateVoiceDownloadUrl(currentUrl);
      if (!check.ok) {
        return { ok: false, error: check.error };
      }
      const resp = await this.fetchImpl(check.url.toString(), {
        method: 'GET',
        signal,
        redirect: 'manual',
        ...(extraHeaders && Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : {}),
      });

      if (resp.status >= 300 && resp.status < 400) {
        await resp.body?.cancel().catch(() => {});
        const location = resp.headers.get('location');
        if (!location) {
          return { ok: false, error: `Redirecionamento HTTP ${resp.status} sem cabeçalho Location.` };
        }
        if (hop >= MAX_REDIRECT_HOPS) {
          return { ok: false, error: 'Demasiados redirecionamentos durante a transferência do modelo.' };
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, check.url).toString();
        } catch {
          return { ok: false, error: 'Destino de redirecionamento inválido.' };
        }
        const nextCheck = validateVoiceDownloadUrl(nextUrl);
        if (!nextCheck.ok) {
          return { ok: false, error: `Redirecionamento bloqueado: ${nextCheck.error}` };
        }
        currentUrl = nextCheck.url.toString();
        continue;
      }

      if (resp.url) {
        const finalCheck = validateVoiceDownloadUrl(resp.url);
        if (!finalCheck.ok) {
          return { ok: false, error: `Redirecionamento bloqueado: ${finalCheck.error}` };
        }
      }
      return { ok: true, response: resp };
    }
    return { ok: false, error: 'Limite de redirecionamentos excedido.' };
  }

  private validateStagedArtifact(
    entry: CuratedVoiceModelEntry,
    artifact: VoiceModelDownloadArtifact,
    tempPath: string
  ): { ok: true; verifiedSha256: boolean; verifiedMd5: boolean } | { ok: false; stage: string; error: string } {
    const stat = safeLstat(tempPath);
    if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0) {
      return {
        ok: false,
        stage: 'Ficheiro vazio',
        error: `Ficheiro transferido está vazio ou inválido: ${artifact.filename}.`,
      };
    }

    if (entry.engineId === 'piper' && artifact.filename.endsWith('.onnx')) {
      const fd = fs.openSync(tempPath, 'r');
      try {
        const head = Buffer.alloc(Math.min(stat.size, 256));
        fs.readSync(fd, head, 0, head.length, 0);
        const onnxCheck = validateOnnxModelBuffer(head);
        if (!onnxCheck.ok) {
          return { ok: false, stage: 'Ficheiro ONNX inválido', error: onnxCheck.error };
        }
      } finally {
        fs.closeSync(fd);
      }
    }

    if (entry.engineId === 'piper' && artifact.filename.endsWith('.onnx.json')) {
      if (stat.size > MAX_CONFIG_JSON_BYTES) {
        return {
          ok: false,
          stage: 'Configuração inválida',
          error: `Ficheiro .onnx.json excede o tamanho máximo esperado: ${artifact.filename}.`,
        };
      }
      const rawText = fs.readFileSync(tempPath, 'utf8');
      const jsonCheck = validatePiperConfigJson(rawText);
      if (!jsonCheck.ok) {
        return { ok: false, stage: 'Ficheiro .onnx.json inválido', error: jsonCheck.error };
      }
    }

    const needSha = Boolean(artifact.sha256 && artifact.checksumStatus === 'verified');
    const needMd5 = Boolean(!needSha && artifact.md5);
    if (needSha || needMd5) {
      const digests = computeFileDigests(tempPath);
      if (needSha && digests.sha256.toLowerCase() !== artifact.sha256!.toLowerCase()) {
        return {
          ok: false,
          stage: 'Falha na verificação SHA-256',
          error: `Checksum SHA-256 inválido para ${artifact.filename}. Ficheiro descartado.`,
        };
      }
      if (needMd5 && digests.md5.toLowerCase() !== artifact.md5!.toLowerCase()) {
        return {
          ok: false,
          stage: 'Falha na verificação MD5',
          error: `Checksum MD5 inválido para ${artifact.filename}. Ficheiro descartado.`,
        };
      }
      return { ok: true, verifiedSha256: needSha, verifiedMd5: needMd5 };
    }

    return { ok: true, verifiedSha256: false, verifiedMd5: false };
  }

  /**
   * Starts an explicit, user-initiated model download from curated or refreshed official HTTPS allowlist ONLY.
   * NEVER invoke automatically on startup.
   */
  public startDownload(
    rawModelId: string,
    options?: { replaceExisting?: boolean; resume?: boolean }
  ):
    | { ok: true; job: VoiceDownloadJob; alreadyRunning?: boolean; alreadyInstalled?: boolean; donePromise?: Promise<VoiceDownloadJob> }
    | { ok: false; error: string; statusCode: number } {
    const check = validateVoiceModelId(rawModelId);
    if (!check.ok) {
      return { ok: false, error: check.error, statusCode: 400 };
    }
    const entry = this.getModelEntry(check.modelId);
    if (!entry) {
      return { ok: false, error: `Modelo desconhecido no catálogo: ${check.modelId}.`, statusCode: 404 };
    }
    if (entry.downloadDisabled) {
      return {
        ok: false,
        error: entry.downloadDisabledReason || 'Transferência desativada para este modelo devido a restrições de licença.',
        statusCode: 400,
      };
    }
    if (entry.requiresExternalRuntime || entry.artifacts.length === 0) {
      return {
        ok: false,
        error:
          entry.externalRuntimeNote ||
          'Este modelo requer runtime externo e não é transferido automaticamente pelo Jarvis.',
        statusCode: 400,
      };
    }

    const existingActive = this.activeDownloads.get(entry.id);
    if (existingActive) {
      if (existingActive.cleaning) {
        return {
          ok: false,
          error: 'A transferência anterior ainda está a limpar ficheiros temporários. Aguarde um instante e tente novamente.',
          statusCode: 409,
        };
      }
      return {
        ok: true,
        alreadyRunning: true,
        job: { ...existingActive.job },
        donePromise: existingActive.promise,
      };
    }

    const installed = this.resolveInstalledModel(entry.id);
    if (installed.installed && !options?.replaceExisting) {
      const now = new Date().toISOString();
      const job: VoiceDownloadJob = {
        id: `voice-dl-${crypto.randomUUID().slice(0, 8)}`,
        modelId: entry.id,
        kind: entry.kind,
        status: 'completed',
        progressPct: 100,
        completedBytes: 0,
        totalBytes: 0,
        stage: installed.externalDetected
          ? 'Já detetado externamente (sem duplicação)'
          : 'Já instalado localmente',
        error: null,
        startedAt: now,
        updatedAt: now,
        finishedAt: now,
      };
      this.emitJob(job);
      return { ok: true, alreadyInstalled: true, job: { ...job } };
    }
    if (installed.installed && installed.externalDetected && options?.replaceExisting) {
      return {
        ok: false,
        error: 'Este modelo foi detetado externamente (read-only) e não pode ser substituído pelo Jarvis.',
        statusCode: 409,
      };
    }
    if (installed.installed && options?.replaceExisting && this.isModelInUse(entry.id)) {
      return {
        ok: false,
        error: 'Este modelo está em utilização numa inferência ativa. Aguarde antes de substituir.',
        statusCode: 409,
      };
    }

    for (const artifact of entry.artifacts) {
      const urlCheck = validateVoiceDownloadUrl(artifact.url);
      if (!urlCheck.ok) {
        return { ok: false, error: urlCheck.error, statusCode: 400 };
      }
    }

    const totalApprox = entry.artifacts.reduce((acc, a) => acc + Math.max(0, a.approxBytes), 0);
    const freeBytes = this.diskSpaceCheck(this.voiceModelsRoot);
    if (freeBytes !== null && totalApprox > 0 && freeBytes < totalApprox + DISK_SPACE_SAFETY_MARGIN_BYTES) {
      return {
        ok: false,
        error: `Espaço em disco insuficiente para transferir ${entry.name} (~${Math.ceil((totalApprox + DISK_SPACE_SAFETY_MARGIN_BYTES) / (1024 * 1024))} MB livres necessários).`,
        statusCode: 507,
      };
    }

    const now = new Date().toISOString();
    const job: VoiceDownloadJob = {
      id: `voice-dl-${crypto.randomUUID().slice(0, 8)}`,
      modelId: entry.id,
      kind: entry.kind,
      status: 'queued',
      progressPct: 0,
      completedBytes: 0,
      totalBytes: totalApprox,
      stage: 'A preparar transferência segura…',
      error: null,
      checksumVerified: false,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
    };

    const controller = new AbortController();
    const activeEntry: ActiveDownloadEntry = {
      job,
      controller,
      promise: Promise.resolve(job),
      cleaning: false,
      preservePartial: false,
    };
    this.activeDownloads.set(entry.id, activeEntry);
    this.emitJob(job);

    const donePromise = this.runDownload(activeEntry, entry, {
      resume: options?.resume !== false,
    });
    activeEntry.promise = donePromise;
    return { ok: true, job: { ...job }, donePromise };
  }

  private async runDownload(
    active: ActiveDownloadEntry,
    entry: CuratedVoiceModelEntry,
    options: { resume: boolean }
  ): Promise<VoiceDownloadJob> {
    const { job, controller } = active;
    const stagedFiles: Array<{ artifact: VoiceModelDownloadArtifact; tempPath: string; finalPath: string }> = [];
    const createdTempPaths: string[] = [];

    const cleanupTempFiles = (pathsToClean: string[] = createdTempPaths) => {
      for (const tempPath of pathsToClean) {
        try {
          const st = safeLstat(tempPath);
          if (st && !st.isSymbolicLink() && st.isFile()) {
            fs.unlinkSync(tempPath);
          }
        } catch {
          // Ignore temp cleanup failure
        }
      }
    };

    const finalize = (
      status: VoiceDownloadJob['status'],
      patch: Partial<VoiceDownloadJob> = {}
    ): VoiceDownloadJob => {
      const ts = new Date().toISOString();
      Object.assign(job, patch, { status, updatedAt: ts, finishedAt: ts });
      if (this.activeDownloads.get(entry.id) === active) {
        this.activeDownloads.delete(entry.id);
      }
      this.emitJob(job);
      return { ...job };
    };

    try {
      const targetDir = this.getModelDir(entry);
      if (!targetDir) {
        return finalize('failed', { stage: 'Falha de caminho', error: 'Diretório de destino inválido.' });
      }
      const existingStat = safeLstat(targetDir);
      if (existingStat && existingStat.isSymbolicLink()) {
        return finalize('failed', {
          stage: 'Caminho bloqueado',
          error: 'Diretório de destino do modelo não pode ser symlink.',
        });
      }
      if (!existingStat) {
        fs.mkdirSync(targetDir, { recursive: true });
      }

      let downloadedPriorArtifacts = 0;
      const requiredCount = entry.artifacts.filter((a) => !a.optional).length;
      let allVerified = requiredCount > 0;
      const expectedTotal = Math.max(
        1,
        entry.artifacts.reduce((sum, a) => sum + Math.max(1, a.approxBytes), 0)
      );

      for (const artifact of entry.artifacts) {
        if (controller.signal.aborted) {
          if (!active.preservePartial) cleanupTempFiles();
          return finalize('cancelled', { stage: 'Transferência cancelada pelo utilizador.', error: null });
        }

        const finalPath = resolveSafeVoiceSubpath(targetDir, [artifact.filename]);
        const tempPath = resolveSafeVoiceSubpath(targetDir, [`${artifact.filename}.downloading`]);
        if (!finalPath || !tempPath) {
          cleanupTempFiles();
          return finalize('failed', { stage: 'Caminho inválido', error: 'Nome de ficheiro de modelo inválido.' });
        }
        const finalStat = safeLstat(finalPath);
        if (finalStat && finalStat.isSymbolicLink()) {
          cleanupTempFiles();
          return finalize('failed', { stage: 'Symlink bloqueado', error: 'Ficheiro destino não pode ser symlink.' });
        }
        const tempStat = safeLstat(tempPath);
        if (tempStat && (tempStat.isSymbolicLink() || tempStat.isDirectory())) {
          cleanupTempFiles();
          return finalize('failed', { stage: 'Symlink bloqueado', error: 'Ficheiro temporário inseguro ou symlink recusado.' });
        }

        const maxArtifactBytes =
          artifact.maxBytes && artifact.maxBytes > 0
            ? artifact.maxBytes
            : Math.max(artifact.approxBytes * 1.15, artifact.approxBytes + 1_048_576);

        let resumeOffset = 0;
        if (options.resume && tempStat && tempStat.isFile() && tempStat.size > 0 && tempStat.size < maxArtifactBytes) {
          resumeOffset = tempStat.size;
        }

        createdTempPaths.push(tempPath);
        job.status = 'downloading';
        job.stage =
          resumeOffset > 0
            ? `A retomar ${artifact.filename} (${Math.round(resumeOffset / 1024)} KB já transferidos)…`
            : `A transferir ${artifact.filename}…`;
        job.updatedAt = new Date().toISOString();
        this.emitJob(job);

        const reqHeaders: Record<string, string> = {};
        if (resumeOffset > 0) {
          reqHeaders.Range = `bytes=${resumeOffset}-`;
        }

        const fetched = await this.fetchWithManualRedirects(artifact.url, controller.signal, reqHeaders);
        if (!fetched.ok) {
          if (artifact.optional) {
            continue;
          }
          cleanupTempFiles();
          return finalize('failed', {
            stage: 'Redirecionamento/URL bloqueado',
            error: fetched.error,
          });
        }

        let resp = fetched.response;
        let appendMode = false;

        // Handle 416 (range not satisfiable) by restarting cleanly from byte 0
        if (resp.status === 416 && resumeOffset > 0) {
          await resp.body?.cancel().catch(() => {});
          resumeOffset = 0;
          const retry = await this.fetchWithManualRedirects(artifact.url, controller.signal);
          if (!retry.ok) {
            if (artifact.optional) continue;
            cleanupTempFiles();
            return finalize('failed', { stage: 'Falha ao reiniciar transferência', error: retry.error });
          }
          resp = retry.response;
        }

        if (!resp.ok) {
          await resp.body?.cancel().catch(() => {});
          if (artifact.optional) {
            continue;
          }
          cleanupTempFiles();
          return finalize('failed', {
            stage: 'Falha na transferência',
            error: `Servidor devolveu HTTP ${resp.status} ao transferir ${artifact.filename}.`,
          });
        }

        if (resp.status === 206 && resumeOffset > 0) {
          const rangeInfo = parseContentRangeStart(resp.headers.get('content-range'));
          if (rangeInfo && rangeInfo.start === resumeOffset) {
            appendMode = true;
          } else {
            // Unexpected Content-Range — restart cleanly without mixing offsets
            await resp.body?.cancel().catch(() => {});
            resumeOffset = 0;
            const retry = await this.fetchWithManualRedirects(artifact.url, controller.signal);
            if (!retry.ok || !retry.response.ok) {
              if (artifact.optional) continue;
              cleanupTempFiles();
              return finalize('failed', {
                stage: 'Falha ao reiniciar transferência',
                error: retry.ok ? `HTTP ${retry.response.status}` : retry.error,
              });
            }
            resp = retry.response;
          }
        } else {
          // Server returned 200 OK (ignored Range) — overwrite cleanly from byte 0
          resumeOffset = 0;
        }

        const contentLenHeader = resp.headers.get('content-length');
        if (contentLenHeader) {
          const declaredLen = Number(contentLenHeader);
          if (Number.isFinite(declaredLen) && resumeOffset + declaredLen > maxArtifactBytes) {
            await resp.body?.cancel().catch(() => {});
            if (artifact.optional) continue;
            cleanupTempFiles();
            return finalize('failed', {
              stage: 'Ficheiro excede limite',
              error: `Tamanho anunciado (${resumeOffset + declaredLen} bytes) excede o limite de segurança para ${artifact.filename}.`,
            });
          }
        }
        if (!resp.body) {
          if (artifact.optional) continue;
          cleanupTempFiles();
          return finalize('failed', {
            stage: 'Resposta vazia',
            error: `O servidor não devolveu stream para ${artifact.filename}.`,
          });
        }

        const openFlags =
          fs.constants.O_WRONLY |
          fs.constants.O_CREAT |
          (appendMode ? fs.constants.O_APPEND : fs.constants.O_TRUNC) |
          ((fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0);
        const fd = fs.openSync(tempPath, openFlags, 0o600);
        let artifactBytes = appendMode ? resumeOffset : 0;
        let lastEmitAt = 0;
        let lastEmitPct = job.progressPct;
        let interruptedError: Error | null = null;

        try {
          const reader = resp.body.getReader();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (controller.signal.aborted) {
              try {
                void reader.cancel('cancelled');
              } catch {
                // ignore
              }
              throw new Error('aborted_by_user');
            }
            const buf = Buffer.from(value);
            artifactBytes += buf.length;
            if (artifactBytes > maxArtifactBytes) {
              try {
                void reader.cancel('size_limit_exceeded');
              } catch {
                // ignore
              }
              throw new Error(`Tamanho transferido excede o limite permitido para ${artifact.filename}.`);
            }
            fs.writeSync(fd, buf);

            const totalCompleted = downloadedPriorArtifacts + artifactBytes;
            const nextPct = Math.min(99, Math.round((totalCompleted / Math.max(expectedTotal, totalCompleted)) * 100));
            const nowMs = Date.now();
            job.completedBytes = totalCompleted;
            job.totalBytes = Math.max(expectedTotal, totalCompleted);
            job.progressPct = nextPct;
            if (nowMs - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS || nextPct - lastEmitPct >= PROGRESS_EMIT_STEP_PCT) {
              lastEmitAt = nowMs;
              lastEmitPct = nextPct;
              job.updatedAt = new Date().toISOString();
              this.emitJob(job);
            }
          }
        } catch (streamErr) {
          interruptedError = streamErr instanceof Error ? streamErr : new Error(String(streamErr));
        } finally {
          fs.closeSync(fd);
        }

        if (interruptedError) {
          if (artifact.optional && !controller.signal.aborted) {
            cleanupTempFiles([tempPath]);
            continue;
          }
          // Preserve partial file ONLY on unexpected network drop (allows Range resume).
          // Always clean up on explicit cancel (unless preservePartial=true) or size violation.
          const isSizeLimit = /limite permitido/i.test(interruptedError.message);
          const isAbort = controller.signal.aborted || interruptedError.message === 'aborted_by_user';
          if (isSizeLimit || (isAbort && !active.preservePartial)) {
            cleanupTempFiles();
          }
          throw interruptedError;
        }

        if (artifactBytes <= 0) {
          if (artifact.optional) {
            cleanupTempFiles([tempPath]);
            continue;
          }
          cleanupTempFiles();
          return finalize('failed', {
            stage: 'Ficheiro vazio',
            error: `Ficheiro transferido está vazio: ${artifact.filename}.`,
          });
        }

        job.status = 'verifying';
        job.stage = `A validar integridade e formato de ${artifact.filename}…`;
        job.updatedAt = new Date().toISOString();
        this.emitJob(job);

        const validation = this.validateStagedArtifact(entry, artifact, tempPath);
        if (!validation.ok) {
          if (artifact.optional) {
            cleanupTempFiles([tempPath]);
            continue;
          }
          cleanupTempFiles();
          return finalize('failed', {
            stage: validation.stage,
            error: validation.error,
            checksumVerified: false,
          });
        }

        if (!artifact.optional && !validation.verifiedSha256) {
          allVerified = false;
        }

        stagedFiles.push({ artifact, tempPath, finalPath });
        downloadedPriorArtifacts += artifactBytes;
      }

      // Atomic commit phase: all required artifacts have been downloaded AND validated.
      for (const staged of stagedFiles) {
        fs.renameSync(staged.tempPath, staged.finalPath);
        const idx = createdTempPaths.indexOf(staged.tempPath);
        if (idx !== -1) createdTempPaths.splice(idx, 1);
      }

      return finalize('completed', {
        progressPct: 100,
        checksumVerified: allVerified,
        stage: allVerified
          ? 'Instalado (integridade SHA-256 verificada)'
          : 'Instalado (sem checksum oficial confirmado)',
        error: null,
      });
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.message === 'aborted_by_user')) {
        if (!active.preservePartial) cleanupTempFiles();
        return finalize('cancelled', {
          stage: active.preservePartial
            ? 'Transferência em pausa (pode retomar).'
            : 'Transferência cancelada pelo utilizador.',
          error: null,
        });
      }
      const msg = err instanceof Error ? err.message : String(err);
      return finalize('failed', {
        stage: 'Falha na transferência',
        error: msg || 'Erro desconhecido ao transferir modelo.',
      });
    }
  }

  public cancelDownload(
    rawModelId: string,
    options?: { preservePartial?: boolean }
  ): {
    ok: boolean;
    cancelled: boolean;
    job?: VoiceDownloadJob;
    error?: string;
  } {
    const check = validateVoiceModelId(rawModelId);
    if (!check.ok) {
      return { ok: false, cancelled: false, error: check.error };
    }
    const active = this.activeDownloads.get(check.modelId);
    if (!active) {
      const existing = this.jobs.get(check.modelId);
      return { ok: true, cancelled: false, ...(existing ? { job: { ...existing } } : {}) };
    }
    active.cleaning = true;
    active.preservePartial = Boolean(options?.preservePartial);
    active.controller.abort('Transferência cancelada pelo utilizador.');
    const ts = new Date().toISOString();
    active.job.status = 'cancelled';
    active.job.stage = active.preservePartial
      ? 'A pausar transferência (parcial preservado)…'
      : 'A cancelar e limpar ficheiros temporários…';
    active.job.error = null;
    active.job.updatedAt = ts;
    active.job.finishedAt = ts;
    this.emitJob(active.job);
    return { ok: true, cancelled: true, job: { ...active.job } };
  }

  public deleteModel(
    rawModelId: string,
    confirmed: boolean,
    options?: { affectedAgents?: VoiceModelAgentUsage[]; confirmAgentsInUse?: boolean }
  ): {
    ok: boolean;
    statusCode: number;
    modelId?: string;
    affectedAgents?: VoiceModelAgentUsage[];
    error?: string;
  } {
    if (!confirmed) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Confirmação explícita obrigatória para eliminar um modelo de voz.',
      };
    }
    const check = validateVoiceModelId(rawModelId);
    if (!check.ok) {
      return { ok: false, statusCode: 400, error: check.error };
    }
    const entry = this.getModelEntry(check.modelId);
    if (!entry) {
      return { ok: false, statusCode: 404, error: `Modelo desconhecido: ${check.modelId}.` };
    }
    if (this.activeDownloads.has(entry.id)) {
      return {
        ok: false,
        statusCode: 409,
        error: 'Cancele e aguarde a limpeza da transferência ativa antes de eliminar este modelo.',
      };
    }
    if (this.isModelInUse(entry.id)) {
      return {
        ok: false,
        statusCode: 409,
        error: 'Este modelo está em utilização numa inferência de voz ativa. Cancele ou aguarde o fim antes de eliminar.',
      };
    }
    if (options?.affectedAgents && options.affectedAgents.length > 0 && !options.confirmAgentsInUse) {
      const names = options.affectedAgents.map((a) => a.name).join(', ');
      return {
        ok: false,
        statusCode: 409,
        affectedAgents: options.affectedAgents,
        error: `Este modelo está associado aos seguintes agentes: ${names}. Confirme explicitamente para eliminar.`,
      };
    }

    const targetDir = this.getModelDir(entry);
    if (!targetDir) {
      return { ok: false, statusCode: 400, error: 'Diretório de modelo inválido.' };
    }
    const stat = safeLstat(targetDir);
    if (!stat) {
      const ext = this.resolveInstalledModel(entry.id);
      if (ext.externalDetected) {
        return {
          ok: false,
          statusCode: 400,
          error: 'Este modelo foi detetado externamente e não é gerido pelo Jarvis. Remova-o na origem se desejar.',
        };
      }
      return { ok: false, statusCode: 404, error: 'Modelo não encontrado no armazenamento do Jarvis.' };
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return { ok: false, statusCode: 400, error: 'Caminho de modelo inseguro ou symlink recusado.' };
    }

    fs.rmSync(targetDir, { recursive: true, force: false });
    this.jobs.delete(entry.id);
    return { ok: true, statusCode: 200, modelId: entry.id };
  }

  public async shutdown(): Promise<number> {
    const entries = [...this.activeDownloads.values()];
    if (entries.length === 0) return 0;
    const ts = new Date().toISOString();
    for (const entry of entries) {
      entry.cleaning = true;
      entry.controller.abort('Transferência abortada ao encerrar o Jarvis.');
      entry.job.status = 'cancelled';
      entry.job.stage = 'Transferência abortada ao encerrar o servidor.';
      entry.job.error = null;
      entry.job.updatedAt = ts;
      entry.job.finishedAt = ts;
      this.emitJob(entry.job);
    }
    const settledEntries = new Set<ActiveDownloadEntry>();
    await Promise.race([
      Promise.allSettled(
        entries.map((entry) =>
          entry.promise.finally(() => {
            settledEntries.add(entry);
          })
        )
      ),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    for (const entry of settledEntries) {
      if (this.activeDownloads.get(entry.job.modelId) === entry) {
        this.activeDownloads.delete(entry.job.modelId);
      }
    }
    return entries.length;
  }
}
