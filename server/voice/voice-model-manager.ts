import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CURATED_VOICE_MODEL_CATALOG,
  assessVoiceModelForHardware,
  getCuratedVoiceModel,
  validateVoiceDownloadUrl,
  validateVoiceModelId,
  type AssessedVoiceModelItem,
  type CuratedVoiceModelEntry,
  type VoiceDownloadJob,
  type VoiceModelDownloadArtifact,
} from '../../src/shared/voiceCatalog';

export interface VoiceModelManagerOptions {
  modelsDir: string;
  externalSearchDirs?: string[];
  fetchImpl?: typeof fetch;
  onJobUpdate?: (job: VoiceDownloadJob) => void;
  maxJobHistory?: number;
  diskSpaceCheck?: (dirPath: string) => number | null;
}

interface ActiveDownloadEntry {
  job: VoiceDownloadJob;
  controller: AbortController;
  promise: Promise<VoiceDownloadJob>;
  cleaning: boolean;
}

const MAX_REDIRECT_HOPS = 5;
const PROGRESS_EMIT_INTERVAL_MS = 150;
const PROGRESS_EMIT_STEP_PCT = 2;
const DISK_SPACE_SAFETY_MARGIN_BYTES = 16 * 1024 * 1024;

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

export class VoiceModelManager {
  public readonly voiceModelsRoot: string;
  private readonly sttDir: string;
  private readonly ttsDir: string;
  private readonly externalSearchDirs: string[];
  private readonly fetchImpl: typeof fetch;
  private readonly onJobUpdate?: (job: VoiceDownloadJob) => void;
  private readonly maxJobHistory: number;
  private readonly diskSpaceCheck: (dirPath: string) => number | null;
  private readonly jobs = new Map<string, VoiceDownloadJob>();
  private readonly activeDownloads = new Map<string, ActiveDownloadEntry>();
  private readonly inUseCounts = new Map<string, number>();

  constructor(options: VoiceModelManagerOptions) {
    this.voiceModelsRoot = path.resolve(options.modelsDir, 'voice');
    this.sttDir = path.join(this.voiceModelsRoot, 'stt');
    this.ttsDir = path.join(this.voiceModelsRoot, 'tts');
    this.externalSearchDirs = options.externalSearchDirs ?? defaultExternalSearchDirs();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onJobUpdate = options.onJobUpdate;
    this.maxJobHistory = Math.max(1, Math.trunc(options.maxJobHistory ?? 20));
    this.diskSpaceCheck = options.diskSpaceCheck ?? defaultDiskSpaceCheck;
    this.ensureDirs();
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
    if (entry.artifacts.length === 0) return null;
    const resolved: string[] = [];
    for (const artifact of entry.artifacts) {
      const match = this.findArtifactFileInDir(artifact, dir);
      if (!match) return null;
      resolved.push(match);
    }
    return resolved;
  }

  public resolveInstalledModel(modelId: string): {
    installed: boolean;
    externalDetected: boolean;
    installPath: string | null;
    primaryFile: string | null;
  } {
    const entry = getCuratedVoiceModel(modelId);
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
    return CURATED_VOICE_MODEL_CATALOG.map((entry) => {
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
    signal: AbortSignal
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

  /**
   * Starts an explicit, user-initiated model download from curated HTTPS allowlist ONLY.
   * NEVER invoke automatically on startup.
   */
  public startDownload(rawModelId: string):
    | { ok: true; job: VoiceDownloadJob; alreadyRunning?: boolean; alreadyInstalled?: boolean; donePromise?: Promise<VoiceDownloadJob> }
    | { ok: false; error: string; statusCode: number } {
    const check = validateVoiceModelId(rawModelId);
    if (!check.ok) {
      return { ok: false, error: check.error, statusCode: 400 };
    }
    const entry = getCuratedVoiceModel(check.modelId);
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
    if (installed.installed) {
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
    };
    this.activeDownloads.set(entry.id, activeEntry);
    this.emitJob(job);

    const donePromise = this.runDownload(activeEntry, entry);
    activeEntry.promise = donePromise;
    return { ok: true, job: { ...job }, donePromise };
  }

  private async runDownload(
    active: ActiveDownloadEntry,
    entry: CuratedVoiceModelEntry
  ): Promise<VoiceDownloadJob> {
    const { job, controller } = active;
    const tempFiles: string[] = [];

    const cleanupTempFiles = () => {
      for (const tempPath of tempFiles) {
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
      let allVerified = entry.artifacts.length > 0;
      const expectedTotal = Math.max(
        1,
        entry.artifacts.reduce((sum, a) => sum + Math.max(1, a.approxBytes), 0)
      );

      for (const artifact of entry.artifacts) {
        if (controller.signal.aborted) {
          cleanupTempFiles();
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

        tempFiles.push(tempPath);
        job.status = 'downloading';
        job.stage = `A transferir ${artifact.filename}…`;
        job.updatedAt = new Date().toISOString();
        this.emitJob(job);

        const fetched = await this.fetchWithManualRedirects(artifact.url, controller.signal);
        if (!fetched.ok) {
          cleanupTempFiles();
          return finalize('failed', {
            stage: 'Redirecionamento/URL bloqueado',
            error: fetched.error,
          });
        }
        const resp = fetched.response;
        if (!resp.ok) {
          cleanupTempFiles();
          return finalize('failed', {
            stage: 'Falha na transferência',
            error: `Servidor devolveu HTTP ${resp.status} ao transferir ${artifact.filename}.`,
          });
        }
        const contentLenHeader = resp.headers.get('content-length');
        if (contentLenHeader) {
          const declaredLen = Number(contentLenHeader);
          if (Number.isFinite(declaredLen) && declaredLen > maxArtifactBytes) {
            cleanupTempFiles();
            return finalize('failed', {
              stage: 'Ficheiro excede limite',
              error: `Tamanho anunciado (${declaredLen} bytes) excede o limite de segurança para ${artifact.filename}.`,
            });
          }
        }
        if (!resp.body) {
          cleanupTempFiles();
          return finalize('failed', {
            stage: 'Resposta vazia',
            error: `O servidor não devolveu stream para ${artifact.filename}.`,
          });
        }

        const openFlags =
          fs.constants.O_WRONLY |
          fs.constants.O_CREAT |
          fs.constants.O_TRUNC |
          ((fs.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0);
        const fd = fs.openSync(tempPath, openFlags, 0o600);
        const hash = crypto.createHash('sha256');
        let artifactBytes = 0;
        let lastEmitAt = 0;
        let lastEmitPct = job.progressPct;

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
            hash.update(buf);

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
        } finally {
          fs.closeSync(fd);
        }

        if (artifactBytes <= 0) {
          cleanupTempFiles();
          return finalize('failed', {
            stage: 'Ficheiro vazio',
            error: `Ficheiro transferido está vazio: ${artifact.filename}.`,
          });
        }

        if (artifact.sha256 && artifact.checksumStatus === 'verified') {
          job.status = 'verifying';
          job.stage = `A verificar integridade SHA-256 de ${artifact.filename}…`;
          job.updatedAt = new Date().toISOString();
          this.emitJob(job);
          const actualDigest = hash.digest('hex');
          if (actualDigest.toLowerCase() !== artifact.sha256.toLowerCase()) {
            cleanupTempFiles();
            return finalize('failed', {
              stage: 'Falha na verificação SHA-256',
              error: `Checksum SHA-256 inválido para ${artifact.filename}. Ficheiro descartado.`,
              checksumVerified: false,
            });
          }
        } else {
          allVerified = false;
        }

        fs.renameSync(tempPath, finalPath);
        const idx = tempFiles.indexOf(tempPath);
        if (idx !== -1) tempFiles.splice(idx, 1);
        downloadedPriorArtifacts += artifactBytes;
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
      cleanupTempFiles();
      if (controller.signal.aborted || (err instanceof Error && err.message === 'aborted_by_user')) {
        return finalize('cancelled', {
          stage: 'Transferência cancelada pelo utilizador.',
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

  public cancelDownload(rawModelId: string): {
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
    // Keep entry in activeDownloads with cleaning=true until runDownload closes FD & deletes temp files.
    active.cleaning = true;
    active.controller.abort('Transferência cancelada pelo utilizador.');
    const ts = new Date().toISOString();
    active.job.status = 'cancelled';
    active.job.stage = 'A cancelar e limpar ficheiros temporários…';
    active.job.error = null;
    active.job.updatedAt = ts;
    active.job.finishedAt = ts;
    this.emitJob(active.job);
    return { ok: true, cancelled: true, job: { ...active.job } };
  }

  public deleteModel(rawModelId: string, confirmed: boolean): {
    ok: boolean;
    statusCode: number;
    modelId?: string;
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
    const entry = getCuratedVoiceModel(check.modelId);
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
