import crypto from 'node:crypto';
import {
  normalizeOllamaModelTag,
  validateOllamaModelTag,
  type OllamaPullJob,
} from '../src/shared/localModelCatalog';
import {
  classifyFetchError,
  classifyOllamaRuntimeError,
  validateOllamaEndpoint,
} from './ai';

export interface OllamaModelManagerOptions {
  fetchImpl?: typeof fetch;
  onSyncNeeded?: () => Promise<void> | void;
  onJobUpdate?: (job: OllamaPullJob) => void;
  maxJobHistory?: number;
}

interface ActivePullEntry {
  job: OllamaPullJob;
  controller: AbortController;
  promise: Promise<OllamaPullJob>;
}

function mapPullStage(rawStatus: string): OllamaPullJob['status'] {
  const s = rawStatus.toLowerCase();
  if (s === 'success') return 'completed';
  if (/verifying|writing manifest/.test(s)) return 'verifying';
  return 'pulling';
}

export class OllamaModelManager {
  private readonly fetchImpl: typeof fetch;
  private readonly onSyncNeeded?: () => Promise<void> | void;
  private readonly onJobUpdate?: (job: OllamaPullJob) => void;
  private readonly maxJobHistory: number;
  private readonly jobs = new Map<string, OllamaPullJob>();
  private readonly activeControllers = new Map<string, ActivePullEntry>();

  constructor(options: OllamaModelManagerOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onSyncNeeded = options.onSyncNeeded;
    this.onJobUpdate = options.onJobUpdate;
    this.maxJobHistory = Math.max(1, Math.trunc(options.maxJobHistory ?? 20));
  }

  public listJobs(): OllamaPullJob[] {
    return [...this.jobs.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, this.maxJobHistory)
      .map((j) => ({ ...j }));
  }

  public getJob(modelId: string): OllamaPullJob | null {
    const normalized = normalizeOllamaModelTag(modelId);
    if (!normalized) return null;
    const found = this.jobs.get(normalized);
    return found ? { ...found } : null;
  }

  public getActivePull(rawModelId: string): { job: OllamaPullJob; donePromise: Promise<OllamaPullJob> } | null {
    const tagCheck = validateOllamaModelTag(rawModelId);
    if (!tagCheck.ok) return null;
    const normalized = normalizeOllamaModelTag(tagCheck.modelId);
    const active = this.activeControllers.get(normalized);
    if (!active) return null;
    return {
      job: { ...active.job },
      donePromise: active.promise,
    };
  }

  private pruneOldTerminalJobs(): void {
    if (this.jobs.size <= this.maxJobHistory) return;
    const terminalJobs = [...this.jobs.values()]
      .filter((j) => j.status === 'completed' || j.status === 'cancelled' || j.status === 'failed')
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));

    for (const old of terminalJobs) {
      if (this.jobs.size <= this.maxJobHistory) break;
      this.jobs.delete(old.modelId);
    }
  }

  private emitJob(job: OllamaPullJob): void {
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

  /**
   * Starts a user-initiated Ollama model download (`POST /api/pull`).
   * NEVER invoke automatically without explicit user intent.
   */
  public startPull(
    rawModelId: string,
    rawOllamaUrl: string
  ):
    | { ok: true; job: OllamaPullJob; alreadyRunning?: boolean; donePromise: Promise<OllamaPullJob> }
    | { ok: false; error: string; statusCode: number } {
    const tagCheck = validateOllamaModelTag(rawModelId);
    if (!tagCheck.ok) {
      return { ok: false, error: tagCheck.error, statusCode: 400 };
    }

    const endpointCheck = validateOllamaEndpoint(rawOllamaUrl);
    if (!endpointCheck.ok) {
      return { ok: false, error: endpointCheck.error, statusCode: 400 };
    }

    const modelId = normalizeOllamaModelTag(tagCheck.modelId);
    const endpoint = endpointCheck.endpoint;

    const existingActive = this.activeControllers.get(modelId);
    if (existingActive) {
      return {
        ok: true,
        alreadyRunning: true,
        job: { ...existingActive.job },
        donePromise: existingActive.promise,
      };
    }

    const now = new Date().toISOString();
    const job: OllamaPullJob = {
      id: `pull-${crypto.randomUUID().slice(0, 8)}`,
      modelId,
      status: 'queued',
      progressPct: 0,
      completedBytes: 0,
      totalBytes: 0,
      stage: 'Connecting to Ollama…',
      error: null,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
    };
    const controller = new AbortController();
    const entry: ActivePullEntry = {
      job,
      controller,
      promise: Promise.resolve(job),
    };
    this.activeControllers.set(modelId, entry);
    this.emitJob(job);

    const donePromise = this.runPullStream(entry, endpoint);
    entry.promise = donePromise;
    return { ok: true, job: { ...job }, donePromise };
  }

  private async runPullStream(entry: ActivePullEntry, endpoint: string): Promise<OllamaPullJob> {
    const { job, controller } = entry;
    const modelId = job.modelId;

    const finalize = (
      status: OllamaPullJob['status'],
      patch: Partial<OllamaPullJob> = {}
    ): OllamaPullJob => {
      const ts = new Date().toISOString();
      Object.assign(job, patch, {
        status,
        updatedAt: ts,
        finishedAt: ts,
      });
      this.activeControllers.delete(modelId);
      this.emitJob(job);
      return { ...job };
    };

    try {
      const resp = await this.fetchImpl(`${endpoint}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId, stream: true }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const bodyText = await resp.text().catch(() => '');
        const classified = classifyOllamaRuntimeError(bodyText, modelId, resp.status);
        return finalize('failed', {
          stage: 'Pull failed',
          error: classified.error,
        });
      }

      if (!resp.body) {
        return finalize('failed', {
          stage: 'Empty response stream from Ollama.',
          error: 'Ollama did not return a pull progress stream.',
        });
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let sawSuccess = false;

      const handleLine = (line: string): string | null => {
        const trimmed = line.trim();
        if (!trimmed) return null;
        try {
          const parsed = JSON.parse(trimmed) as {
            status?: string;
            digest?: string;
            total?: number;
            completed?: number;
            error?: string;
          };
          if (typeof parsed.error === 'string' && parsed.error.trim()) {
            return parsed.error.trim();
          }
          const rawStatus = typeof parsed.status === 'string' ? parsed.status : 'pulling';
          if (rawStatus.toLowerCase() === 'success') {
            sawSuccess = true;
          }
          const total = typeof parsed.total === 'number' && parsed.total > 0 ? parsed.total : job.totalBytes;
          const completed =
            typeof parsed.completed === 'number' && parsed.completed >= 0
              ? parsed.completed
              : job.completedBytes;
          const progressPct =
            sawSuccess
              ? 100
              : total > 0
                ? Math.min(99, Math.max(job.progressPct, Math.round((completed / total) * 100)))
                : job.progressPct;
          job.status = mapPullStage(rawStatus);
          job.stage = parsed.digest
            ? `${rawStatus} (${parsed.digest.replace(/^sha256:/, '').slice(0, 12)})`
            : rawStatus;
          job.totalBytes = total;
          job.completedBytes = completed;
          job.progressPct = progressPct;
          job.updatedAt = new Date().toISOString();
          this.emitJob(job);
        } catch {
          // Ignore malformed NDJSON chunk
        }
        return null;
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx = buffer.indexOf('\n');
        while (nlIdx !== -1) {
          const line = buffer.slice(0, nlIdx);
          buffer = buffer.slice(nlIdx + 1);
          const errText = handleLine(line);
          if (errText) {
            try {
              void reader.cancel('pull_error');
            } catch {
              // ignore
            }
            const classified = classifyOllamaRuntimeError(errText, modelId);
            return finalize('failed', { stage: 'Pull failed', error: classified.error });
          }
          nlIdx = buffer.indexOf('\n');
        }
      }

      if (buffer.trim()) {
        const errText = handleLine(buffer);
        if (errText) {
          const classified = classifyOllamaRuntimeError(errText, modelId);
          return finalize('failed', { stage: 'Pull failed', error: classified.error });
        }
      }

      if (controller.signal.aborted) {
        const reason =
          typeof controller.signal.reason === 'string' && controller.signal.reason.trim()
            ? controller.signal.reason.trim()
            : 'Download cancelled by user.';
        return finalize('cancelled', {
          stage: reason,
          error: null,
        });
      }

      const doneJob = finalize('completed', {
        progressPct: 100,
        stage: sawSuccess ? 'Installed and verified' : 'Pull completed',
        error: null,
      });
      if (this.onSyncNeeded) {
        try {
          await Promise.resolve(this.onSyncNeeded());
        } catch (syncErr) {
          console.warn(
            `[OllamaModelManager] Post-pull sync failed for ${modelId}:`,
            syncErr instanceof Error ? syncErr.message : String(syncErr)
          );
        }
      }
      return doneJob;
    } catch (err) {
      if (controller.signal.aborted) {
        const reason =
          typeof controller.signal.reason === 'string' && controller.signal.reason.trim()
            ? controller.signal.reason.trim()
            : 'Download cancelled by user.';
        return finalize('cancelled', {
          stage: reason,
          error: null,
        });
      }
      const classified = classifyFetchError(err, controller.signal);
      return finalize('failed', {
        stage: classified.errorCode === 'connection_failed' ? 'Ollama unreachable' : 'Pull failed',
        error: classified.error,
      });
    }
  }

  public cancelPull(rawModelId: string): { ok: boolean; cancelled: boolean; job?: OllamaPullJob; error?: string } {
    const tagCheck = validateOllamaModelTag(rawModelId);
    if (!tagCheck.ok) {
      return { ok: false, cancelled: false, error: tagCheck.error };
    }
    const normalized = normalizeOllamaModelTag(tagCheck.modelId);
    const active = this.activeControllers.get(normalized);
    if (!active) {
      const existing = this.jobs.get(normalized);
      return {
        ok: true,
        cancelled: false,
        ...(existing ? { job: { ...existing } } : {}),
      };
    }

    active.controller.abort('Download cancelled by user.');
    const ts = new Date().toISOString();
    active.job.status = 'cancelled';
    active.job.stage = 'Download cancelled by user.';
    active.job.error = null;
    active.job.updatedAt = ts;
    active.job.finishedAt = ts;
    this.activeControllers.delete(normalized);
    this.emitJob(active.job);
    return { ok: true, cancelled: true, job: { ...active.job } };
  }

  public async shutdown(): Promise<number> {
    const entries = [...this.activeControllers.values()];
    if (entries.length === 0) return 0;

    const ts = new Date().toISOString();
    for (const entry of entries) {
      entry.controller.abort('Download aborted during server shutdown.');
      entry.job.status = 'cancelled';
      entry.job.stage = 'Download aborted during server shutdown.';
      entry.job.error = null;
      entry.job.updatedAt = ts;
      entry.job.finishedAt = ts;
      this.activeControllers.delete(entry.job.modelId);
      this.emitJob(entry.job);
    }

    await Promise.race([
      Promise.allSettled(entries.map((e) => e.promise)),
      new Promise((resolve) => setTimeout(resolve, 400)),
    ]);

    this.activeControllers.clear();
    return entries.length;
  }

  public async deleteModel(
    rawModelId: string,
    rawOllamaUrl: string
  ): Promise<
    | { ok: true; modelId: string; syncWarning?: string }
    | { ok: false; error: string; statusCode: number }
  > {
    const tagCheck = validateOllamaModelTag(rawModelId);
    if (!tagCheck.ok) {
      return { ok: false, error: tagCheck.error, statusCode: 400 };
    }

    const endpointCheck = validateOllamaEndpoint(rawOllamaUrl);
    if (!endpointCheck.ok) {
      return { ok: false, error: endpointCheck.error, statusCode: 400 };
    }

    const modelId = normalizeOllamaModelTag(tagCheck.modelId);
    if (this.activeControllers.has(modelId)) {
      return {
        ok: false,
        error: `Model "${modelId}" is currently downloading. Cancel the pull before deleting.`,
        statusCode: 409,
      };
    }

    try {
      const resp = await this.fetchImpl(`${endpointCheck.endpoint}/api/delete`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId }),
      });

      if (!resp.ok) {
        const bodyText = await resp.text().catch(() => '');
        const classified = classifyOllamaRuntimeError(bodyText, modelId, resp.status);
        return {
          ok: false,
          error: classified.error,
          statusCode: resp.status === 404 ? 404 : 502,
        };
      }

      let syncWarning: string | undefined;
      if (this.onSyncNeeded) {
        try {
          await Promise.resolve(this.onSyncNeeded());
        } catch (syncErr) {
          syncWarning =
            syncErr instanceof Error ? syncErr.message : String(syncErr || 'Post-delete state sync failed.');
          console.warn(`[OllamaModelManager] Post-delete sync failed for ${modelId}: ${syncWarning}`);
        }
      }
      return syncWarning ? { ok: true, modelId, syncWarning } : { ok: true, modelId };
    } catch (err) {
      const classified = classifyFetchError(err);
      return {
        ok: false,
        error: classified.error,
        statusCode: classified.errorCode === 'connection_failed' ? 503 : 502,
      };
    }
  }
}
