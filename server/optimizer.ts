import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  computeOptimizationScore,
  estimateModelMemoryRequirement,
  formatBytes,
} from '../src/shared/core';
import type {
  AppliedOptimizationRecord,
  OllamaProbeResult,
  OpenJarvisState,
  OptimizationSnapshot,
  OptimizerActionId,
  OptimizerProcess,
  OptimizerRecommendation,
  OptimizerReport,
  PerformanceProfile,
  SystemMetrics,
} from '../src/shared/types';
import { probeOllamaServer, unloadOllamaModel } from './ai';
import {
  detectSystemHardware,
  type DetectedHardwareReport,
} from './system/hardware-detection';
import { BACKUP_DIR, DATA_DIR, LocalStore, getRealSystemMetrics } from './store';

const execFileAsync = promisify(execFile);

const KEEP_RECENT_BACKUPS = 3;

export interface OptimizerDependencies {
  probeOllamaFn?: (url: string) => Promise<OllamaProbeResult>;
  unloadOllamaFn?: typeof unloadOllamaModel;
  detectHardwareFn?: () => Promise<DetectedHardwareReport>;
}

export function captureOptimizationSnapshot(
  state: OpenJarvisState,
  reason: string
): OptimizationSnapshot {
  return {
    capturedAt: new Date().toISOString(),
    reason,
    performanceProfile: state.performanceProfile ?? 'balanced',
    ollamaKeepAlive: state.routingConfig.ollamaKeepAlive ?? '5m',
    defaultContextWindow: state.routingConfig.defaultContextWindow ?? 8192,
    hardwareAwareRouting: state.routingConfig.hardwareAwareRouting,
    selectionMode: state.routingConfig.selectionMode ?? 'auto',
    activeLocalModelId: state.routingConfig.activeLocalModelId,
    automationPauseStates: state.automations.map((w) => ({ id: w.id, paused: w.paused })),
  };
}

function recordAppliedOptimization(
  draft: OpenJarvisState,
  record: AppliedOptimizationRecord
): void {
  const existing = draft.appliedOptimizations ?? [];
  draft.appliedOptimizations = [record, ...existing].slice(0, 12);
}

function scanDiskUsage(): OptimizerReport['disk'] {
  try {
    if (typeof fs.statfsSync === 'function') {
      const stats = fs.statfsSync(DATA_DIR);
      const blockSize = Number(stats.bsize);
      const totalBytes = Number(stats.blocks) * blockSize;
      const freeBytes = Number(stats.bavail) * blockSize;
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const totalGb = Number((totalBytes / 1024 ** 3).toFixed(1));
      const usedGb = Number((usedBytes / 1024 ** 3).toFixed(1));
      const freeGb = Number((freeBytes / 1024 ** 3).toFixed(1));
      const usagePct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;
      return { totalGb, usedGb, freeGb, usagePct, available: totalBytes > 0 };
    }
  } catch {
    // Fallback below when statfs is unavailable
  }
  return { totalGb: 0, usedGb: 0, freeGb: 0, usagePct: 0, available: false };
}

function scanStorageArtifacts(): OptimizerReport['storage'] {
  let backupCount = 0;
  let backupBytes = 0;
  let staleTmpCount = 0;
  let staleTmpBytes = 0;
  let osTmpEntries = 0;

  try {
    if (fs.existsSync(BACKUP_DIR)) {
      for (const name of fs.readdirSync(BACKUP_DIR)) {
        const full = path.join(BACKUP_DIR, name);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile()) {
            backupCount += 1;
            backupBytes += stat.size;
          }
        } catch {
          // Ignore disappeared files
        }
      }
    }
  } catch {
    // Ignore unreadable backup dir
  }

  try {
    if (fs.existsSync(DATA_DIR)) {
      for (const name of fs.readdirSync(DATA_DIR)) {
        if (!name.endsWith('.tmp')) continue;
        const full = path.join(DATA_DIR, name);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile()) {
            staleTmpCount += 1;
            staleTmpBytes += stat.size;
          }
        } catch {
          // Ignore disappeared files
        }
      }
    }
  } catch {
    // Ignore unreadable data dir
  }

  try {
    osTmpEntries = fs.readdirSync(os.tmpdir()).length;
  } catch {
    osTmpEntries = 0;
  }

  return { backupCount, backupBytes, staleTmpCount, staleTmpBytes, osTmpEntries };
}

async function listTopProcesses(): Promise<OptimizerProcess[]> {
  const mem = process.memoryUsage();
  const selfProc: OptimizerProcess = {
    pid: process.pid,
    name: 'Jarvis Server',
    cpuPct: 0,
    memoryMb: Math.round(mem.rss / (1024 * 1024)),
    isCurrent: true,
  };

  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 8 Id,ProcessName,@{n="MemMB";e={[math]::Round($_.WorkingSet64/1MB,1)}},@{n="CPU";e={[math]::Round($_.CPU,1)}} | ConvertTo-Json -Compress',
        ],
        { timeout: 3500 }
      );
      const parsed = JSON.parse(stdout.trim()) as
        | Array<{ Id: number; ProcessName: string; MemMB: number; CPU: number | null }>
        | { Id: number; ProcessName: string; MemMB: number; CPU: number | null };
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows
        .filter((r) => r && Number.isFinite(r.Id))
        .map((r) => ({
          pid: r.Id,
          name: r.ProcessName || 'process',
          cpuPct: Number((r.CPU ?? 0).toFixed(1)),
          memoryMb: Number((r.MemMB ?? 0).toFixed(1)),
          isCurrent: r.Id === process.pid,
        }));
    }

    const { stdout } = await execFileAsync(
      'ps',
      ['-eo', 'pid,pcpu,rss,comm', '--sort=-rss'],
      { timeout: 2500 }
    );
    const lines = stdout.trim().split('\n').slice(1, 9);
    const rows = lines
      .map((line) => line.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/))
      .filter((m): m is RegExpMatchArray => Boolean(m))
      .map((m) => ({
        pid: Number(m[1]),
        cpuPct: Number(Number(m[2]).toFixed(1)),
        memoryMb: Number((Number(m[3]) / 1024).toFixed(1)),
        name: path.basename(m[4]),
        isCurrent: Number(m[1]) === process.pid,
      }));
    if (rows.length > 0) return rows;
  } catch {
    // Clean fallback to running Node process metrics
  }

  return [selfProc];
}

export async function buildOptimizerReport(
  state: OpenJarvisState,
  metrics?: SystemMetrics,
  deps: OptimizerDependencies = {}
): Promise<OptimizerReport> {
  const liveMetrics = metrics ?? getRealSystemMetrics(state);
  const disk = scanDiskUsage();
  const storage = scanStorageArtifacts();
  const processes = await listTopProcesses();
  const mem = process.memoryUsage();
  const isWindows = process.platform === 'win32';
  const load = os.loadavg();

  const hwReport = await (deps.detectHardwareFn
    ? deps.detectHardwareFn()
    : detectSystemHardware({ dataDir: DATA_DIR }));

  const probe = await (deps.probeOllamaFn
    ? deps.probeOllamaFn(state.routingConfig.ollamaUrl)
    : probeOllamaServer(state.routingConfig.ollamaUrl, { timeoutMs: 2200, includeRunning: true }));

  const activeId =
    state.routingConfig.selectionMode === 'manual' && state.routingConfig.manualModelId
      ? state.routingConfig.manualModelId
      : state.routingConfig.activeLocalModelId;

  const runningOllamaModels = probe.reachable
    ? (probe.runningModels ?? []).map((rm) => ({
        id: rm.id,
        name: rm.name,
        sizeGb: rm.sizeGb,
        vramGb: rm.sizeVramGb,
        expiresAt: rm.expiresAt,
        isActive: rm.id === activeId,
      }))
    : [];

  const localLoaded = runningOllamaModels.map((rm) => ({
    id: rm.id,
    name: rm.name,
    vramGb: rm.vramGb,
    isActive: rm.isActive,
    verified: true,
  }));

  const idleLoaded = localLoaded.filter((m) => !m.isActive);
  const idleVramGb = idleLoaded.reduce((sum, m) => sum + m.vramGb, 0);
  const vramTotalGb = hwReport.gpu.vramGb > 0 ? hwReport.gpu.vramGb : liveMetrics.targetHardware.vramTotalGb;
  const vramMeasured = Boolean(hwReport.gpu.vramMeasured);
  const vramAllocatedGb = vramMeasured && typeof hwReport.gpu.vramUsedGb === 'number'
    ? hwReport.gpu.vramUsedGb
    : Number(localLoaded.reduce((sum, m) => sum + m.vramGb, 0).toFixed(2));
  const vramUsagePct = vramTotalGb > 0 ? Math.min(100, Math.round((vramAllocatedGb / vramTotalGb) * 100)) : 0;

  const excessBackupCount = Math.max(0, storage.backupCount - KEEP_RECENT_BACKUPS);
  const activeRoutinesCount = state.automations.filter((w) => w.enabled && !w.paused).length;

  const { score, status } = computeOptimizationScore({
    cpuUsagePct: liveMetrics.cpuUsagePct,
    ramUsagePct: hwReport.memory.usagePct,
    vramUsagePct,
    diskUsagePct: disk.available ? disk.usagePct : 0,
    staleTmpCount: storage.staleTmpCount,
    excessBackupCount,
    idleLoadedModelsCount: idleLoaded.length,
  });

  const cleanableBytes =
    storage.staleTmpBytes +
    (excessBackupCount > 0
      ? Math.round((storage.backupBytes / Math.max(1, storage.backupCount)) * excessBackupCount)
      : 0);

  const ollamaStatusMessage = !probe.reachable
    ? probe.error ?? `Ollama unreachable at ${state.routingConfig.ollamaUrl}.`
    : runningOllamaModels.length > 0
      ? `Ollama online — ${runningOllamaModels.length} model(s) currently resident in memory (/api/ps).`
      : probe.psAvailable
        ? `Ollama online — no models currently loaded in memory (${probe.models.length} installed).`
        : `Ollama online (${probe.models.length} installed), but /api/ps runtime inspection is unavailable.`;

  const modelPerformance = state.models
    .filter((m) => m.provider === 'ollama' || m.id === state.routingConfig.activeCloudModelId)
    .map((m) => {
      const est = estimateModelMemoryRequirement(
        m,
        {
          vramGb: hwReport.gpu.vramGb,
          ramGb: hwReport.memory.totalGb,
          vramMeasured: hwReport.gpu.vramMeasured,
          vramFreeGb: hwReport.gpu.vramFreeGb,
          availableRamGb: hwReport.memory.availableGb,
        },
        state.routingConfig.defaultContextWindow
      );
      const isRunning = runningOllamaModels.some((rm) => rm.id === m.id);
      return {
        id: m.id,
        name: m.name,
        provider: m.provider,
        contextLength: m.contextLength,
        sizeGb: m.sizeGb,
        quantization: m.quantization,
        estimatedRamGb: est.estimatedRamGb,
        vramVerified: est.vramVerified,
        compatibility: est.compatibility,
        compatibilityReason: est.reason,
        lastLatencyMs: m.lastLatencyMs ?? null,
        installed: m.provider === 'cloud' ? true : probe.reachable ? probe.models.includes(m.id) : m.installed,
        runtimeLoaded: isRunning,
      };
    });

  const installedIds = new Set(probe.reachable ? probe.models : state.models.filter((m) => m.installed).map((m) => m.id));
  const suggestedPullModels = hwReport.aiRecommendation.recommendedLocalModels.map((rec) => ({
    id: rec.id,
    label: rec.label,
    estimatedRamGb: rec.ramRequiredGb,
    reason: rec.reason,
    installed: installedIds.has(rec.id),
  }));

  const recommendations: OptimizerRecommendation[] = [
    {
      id: 'unload_idle_vram',
      title: 'Unload idle local models from Ollama memory',
      description: !probe.reachable
        ? `Ollama is currently offline at ${state.routingConfig.ollamaUrl}. Jarvis cannot unload models until Ollama is running.`
        : idleLoaded.length > 0
          ? `Calls Ollama keep_alive: 0 on ${idleLoaded.map((m) => m.name).join(', ')} to free ~${idleVramGb.toFixed(1)} GB of active memory.`
          : 'No idle models are currently loaded in Ollama (/api/ps).',
      impactLabel: !probe.reachable
        ? 'Ollama offline'
        : idleLoaded.length > 0
          ? `Unload ${idleLoaded.length} model(s)`
          : 'Optimal',
      category: 'vram',
      level: 1,
      available: probe.reachable && idleLoaded.length > 0,
      needsApproval: false,
      potentialGainPts: probe.reachable && idleLoaded.length > 0 ? Math.min(12, idleLoaded.length * 6) : 0,
      platformNote: vramMeasured
        ? `Measured VRAM: ${hwReport.gpu.vramFreeGb ?? '?'} GB free of ${hwReport.gpu.vramGb} GB.`
        : 'Free VRAM is not independently measurable on this host; showing Ollama /api/ps resident memory.',
    },
    {
      id: 'clean_temp_backups',
      title: 'Clean stale temp files & excess backups',
      description:
        storage.staleTmpCount > 0 || excessBackupCount > 0
          ? `Removes ${storage.staleTmpCount} stale .tmp file(s) and trims ${excessBackupCount} older backup(s), keeping the latest ${KEEP_RECENT_BACKUPS}.`
          : `Storage is tidy (${storage.backupCount} backup(s), 0 stale .tmp files).`,
      impactLabel:
        cleanableBytes > 0
          ? `Reclaim ${formatBytes(cleanableBytes)}`
          : storage.staleTmpCount + excessBackupCount > 0
            ? `${storage.staleTmpCount + excessBackupCount} item(s)`
            : 'Clean',
      category: 'storage',
      level: 1,
      available: storage.staleTmpCount > 0 || excessBackupCount > 0,
      needsApproval: false,
      potentialGainPts: Math.min(10, storage.staleTmpCount * 2 + excessBackupCount * 2),
    },
    {
      id: 'pause_background_routines',
      title: 'Pause background automation routines',
      description:
        activeRoutinesCount > 0
          ? `Temporarily pauses ${activeRoutinesCount} active scheduled routine(s) to reduce background CPU wakeups during heavy work or gaming.`
          : 'All background routines are already paused or disabled.',
      impactLabel: activeRoutinesCount > 0 ? `Pause ${activeRoutinesCount} routine(s)` : 'Paused',
      category: 'routines',
      level: 1,
      available: activeRoutinesCount > 0,
      needsApproval: false,
      potentialGainPts: activeRoutinesCount > 0 ? 3 : 0,
    },
    {
      id: 'trim_runtime_memory',
      title: 'Trim Jarvis runtime memory',
      description: 'Requests garbage collection (when enabled) inside the local Jarvis Node process.',
      impactLabel: `RSS ${Math.round(mem.rss / (1024 * 1024))} MB`,
      category: 'memory',
      level: 0,
      available: true,
      needsApproval: false,
      potentialGainPts: 2,
    },
    {
      id: 'flush_dns',
      title: 'Flush DNS resolver cache',
      description: isWindows
        ? 'Refreshes Windows DNS cache (ipconfig /flushdns) to resolve stale local hostnames and speed up reconnects.'
        : 'Windows DNS resolver flush (ipconfig /flushdns) is only supported on Windows hosts.',
      impactLabel: isWindows ? 'Level 2 approval' : 'Windows only',
      category: 'network',
      level: 2,
      available: isWindows,
      needsApproval: true,
      potentialGainPts: isWindows ? 2 : 0,
      platformNote: isWindows
        ? 'Executes safely after Level 2 confirmation.'
        : 'Skipped automatically on non-Windows operating systems.',
    },
  ];

  const recentActions = state.auditLog
    .filter((entry) => entry.action.startsWith('optimizer:'))
    .slice(0, 8);

  return {
    score,
    status,
    profile: state.performanceProfile ?? 'balanced',
    scannedAt: new Date().toISOString(),
    platform: `${os.platform()} ${os.release()}`,
    isWindows,
    loadAvg: [
      Number(load[0].toFixed(2)),
      Number(load[1].toFixed(2)),
      Number(load[2].toFixed(2)),
    ],
    disk,
    storage,
    runtime: {
      rssMb: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      heapTotalMb: Math.round(mem.heapTotal / (1024 * 1024)),
    },
    vram: {
      gpu: hwReport.gpu.model,
      totalGb: vramTotalGb,
      allocatedGb: vramAllocatedGb,
      usagePct: vramUsagePct,
      measured: vramMeasured,
      freeGb: hwReport.gpu.vramFreeGb ?? null,
      usedGb: hwReport.gpu.vramUsedGb ?? null,
      loadedModels: localLoaded,
    },
    hardware: {
      cpuModel: hwReport.cpu.model,
      cpuCores: hwReport.cpu.logicalCores,
      ramTotalGb: hwReport.memory.totalGb,
      ramAvailableGb: hwReport.memory.availableGb,
      ramUsedGb: hwReport.memory.usedGb,
      gpuVendor: hwReport.gpu.vendor,
      gpuModel: hwReport.gpu.model,
      vramTotalGb: hwReport.gpu.vramGb,
      vramUsedGb: hwReport.gpu.vramUsedGb ?? null,
      vramFreeGb: hwReport.gpu.vramFreeGb ?? null,
      vramMeasured,
      note: hwReport.gpu.note,
    },
    ollamaReachable: probe.reachable,
    ollamaStatusMessage,
    runningOllamaModels,
    modelPerformance,
    suggestedPullModels,
    appliedOptimizations: state.appliedOptimizations ?? [],
    lastOptimizationSnapshot: state.optimizationSnapshot ?? null,
    activeRoutinesCount,
    processes,
    recommendations,
    recentActions,
  };
}

export async function runOptimizerAction(
  actionId: OptimizerActionId,
  store: LocalStore,
  deps: OptimizerDependencies = {}
): Promise<{
  ok: boolean;
  status: 'executed' | 'queued-approval' | 'skipped' | 'failed';
  summary: string;
  before?: Record<string, string | number | boolean | null>;
  after?: Record<string, string | number | boolean | null>;
}> {
  const state = store.getState();

  if (actionId === 'unload_idle_vram') {
    const probe = await (deps.probeOllamaFn
      ? deps.probeOllamaFn(state.routingConfig.ollamaUrl)
      : probeOllamaServer(state.routingConfig.ollamaUrl, { timeoutMs: 2500, includeRunning: true }));

    if (!probe.reachable) {
      const summary = `Skipped real unload: Ollama is unreachable at ${state.routingConfig.ollamaUrl}. No GPU memory was freed.`;
      store.addAudit('F.R.I.D.A.Y.', 'optimizer:unload_idle_vram', 1, 'blocked', summary);
      return { ok: false, status: 'failed', summary };
    }

    const activeId =
      state.routingConfig.selectionMode === 'manual' && state.routingConfig.manualModelId
        ? state.routingConfig.manualModelId
        : state.routingConfig.activeLocalModelId;
    const running = probe.runningModels ?? [];
    const idleRunning = running.filter((m) => m.id !== activeId);

    if (idleRunning.length === 0) {
      store.update((draft) => {
        for (const model of draft.models) {
          if (model.provider === 'ollama' && !running.some((r) => r.id === model.id)) {
            model.loaded = false;
            model.runtimeLoaded = false;
            model.runtimeVramGb = null;
          }
        }
      });
      return { ok: true, status: 'skipped', summary: 'No idle models are currently loaded in Ollama (/api/ps).' };
    }

    const unloadFn = deps.unloadOllamaFn ?? unloadOllamaModel;
    const unloaded: string[] = [];
    const failed: string[] = [];
    let freedGb = 0;

    for (const rm of idleRunning) {
      const res = await unloadFn(probe.endpoint, rm.id);
      if (res.ok) {
        unloaded.push(rm.id);
        freedGb += rm.sizeVramGb || rm.sizeGb;
      } else {
        failed.push(`${rm.id} (${res.error ?? 'failed'})`);
      }
    }

    const before = { runningModels: idleRunning.map((m) => m.id).join(', ') };
    const after = { unloadedModels: unloaded.join(', ') || 'none', failedCount: failed.length };

    store.update((draft) => {
      for (const model of draft.models) {
        if (unloaded.includes(model.id)) {
          model.loaded = false;
          model.runtimeLoaded = false;
          model.runtimeVramGb = null;
          model.runtimeExpiresAt = null;
        }
      }
      if (unloaded.length > 0) {
        recordAppliedOptimization(draft, {
          id: `opt-${crypto.randomUUID().slice(0, 8)}`,
          label: 'Unload idle Ollama models (keep_alive: 0)',
          appliedAt: new Date().toISOString(),
          before,
          after,
          note: failed.length > 0 ? `Failed: ${failed.join('; ')}` : `Freed ~${freedGb.toFixed(1)} GB resident memory.`,
          rollbackAvailable: false,
        });
      }
    });

    if (unloaded.length === 0) {
      const summary = `Failed to unload idle Ollama model(s): ${failed.join('; ')}`;
      store.addAudit('F.R.I.D.A.Y.', 'optimizer:unload_idle_vram', 1, 'blocked', summary);
      return { ok: false, status: 'failed', summary, before, after };
    }

    const summary =
      failed.length > 0
        ? `Unloaded ${unloaded.join(', ')} (~${freedGb.toFixed(1)} GB); failed for ${failed.join(', ')}.`
        : `Sent keep_alive: 0 to unload ${unloaded.join(', ')} (~${freedGb.toFixed(1)} GB resident memory).`;
    store.addAudit('F.R.I.D.A.Y.', 'optimizer:unload_idle_vram', 1, 'allowed', summary);
    return { ok: true, status: 'executed', summary, before, after };
  }

  if (actionId === 'clean_temp_backups') {
    let removedTmp = 0;
    let removedBackups = 0;
    let reclaimedBytes = 0;

    if (fs.existsSync(DATA_DIR)) {
      for (const name of fs.readdirSync(DATA_DIR)) {
        if (!name.endsWith('.tmp')) continue;
        const full = path.resolve(DATA_DIR, name);
        if (!full.startsWith(DATA_DIR + path.sep)) continue;
        try {
          const stat = fs.statSync(full);
          if (stat.isFile()) {
            fs.unlinkSync(full);
            removedTmp += 1;
            reclaimedBytes += stat.size;
          }
        } catch {
          // Ignore locked files
        }
      }
    }

    if (fs.existsSync(BACKUP_DIR)) {
      const backups = fs
        .readdirSync(BACKUP_DIR)
        .map((name) => {
          const full = path.resolve(BACKUP_DIR, name);
          try {
            const stat = fs.statSync(full);
            return stat.isFile() ? { name, full, mtimeMs: stat.mtimeMs, size: stat.size } : null;
          } catch {
            return null;
          }
        })
        .filter((item): item is { name: string; full: string; mtimeMs: number; size: number } => Boolean(item))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      for (const old of backups.slice(KEEP_RECENT_BACKUPS)) {
        if (!old.full.startsWith(BACKUP_DIR + path.sep)) continue;
        try {
          fs.unlinkSync(old.full);
          removedBackups += 1;
          reclaimedBytes += old.size;
        } catch {
          // Ignore locked files
        }
      }
    }

    if (removedTmp === 0 && removedBackups === 0) {
      return { ok: true, status: 'skipped', summary: 'No stale .tmp files or excess backups found.' };
    }
    const summary = `Cleaned ${removedTmp} temp file(s) and ${removedBackups} old backup(s), reclaiming ${formatBytes(reclaimedBytes)}.`;
    store.addAudit('F.R.I.D.A.Y.', 'optimizer:clean_temp_backups', 1, 'allowed', summary);
    return { ok: true, status: 'executed', summary };
  }

  if (actionId === 'pause_background_routines') {
    const snapshot = captureOptimizationSnapshot(state, 'pause_background_routines');
    let pausedCount = 0;
    const before = { activeRoutines: state.automations.filter((w) => w.enabled && !w.paused).length };
    store.update((draft) => {
      draft.optimizationSnapshot = snapshot;
      for (const wf of draft.automations) {
        if (wf.enabled && !wf.paused) {
          wf.paused = true;
          pausedCount += 1;
        }
      }
      if (pausedCount > 0) {
        recordAppliedOptimization(draft, {
          id: `opt-${crypto.randomUUID().slice(0, 8)}`,
          label: 'Pause background automation routines',
          appliedAt: new Date().toISOString(),
          before,
          after: { activeRoutines: 0, pausedCount },
          rollbackAvailable: true,
        });
      }
    });
    if (pausedCount === 0) {
      return { ok: true, status: 'skipped', summary: 'All background routines are already paused.' };
    }
    const summary = `Paused ${pausedCount} background automation routine(s). Rollback available.`;
    store.addAudit('F.R.I.D.A.Y.', 'optimizer:pause_background_routines', 1, 'allowed', summary);
    return { ok: true, status: 'executed', summary, before, after: { activeRoutines: 0, pausedCount } };
  }

  if (actionId === 'trim_runtime_memory') {
    const beforeMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    if (typeof global.gc === 'function') {
      global.gc();
    }
    const afterMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
    const delta = Math.max(0, beforeMb - afterMb);
    const summary =
      delta > 0
        ? `Trimmed Jarvis runtime memory (${beforeMb} MB -> ${afterMb} MB, freed ${delta} MB).`
        : `Inspected runtime memory (RSS ${afterMb} MB, no GC reclaim reported).`;
    store.addAudit('F.R.I.D.A.Y.', 'optimizer:trim_runtime_memory', 0, 'allowed', summary);
    return { ok: true, status: 'executed', summary, before: { rssMb: beforeMb }, after: { rssMb: afterMb } };
  }

  if (actionId === 'flush_dns') {
    store.update((draft) => {
      draft.approvals.unshift({
        id: `apr-${crypto.randomUUID().slice(0, 8)}`,
        title: 'Flush Windows DNS cache (ipconfig /flushdns)',
        action: 'system_optimize',
        level: 2,
        riskLevel: 'MEDIUM',
        source: 'PC Optimizer · F.R.I.D.A.Y.',
        agentName: 'F.R.I.D.A.Y.',
        preview:
          process.platform === 'win32'
            ? 'Command: ipconfig /flushdns\nEffect: Clears local DNS resolver cache safely without closing active apps.'
            : 'Command (queued for Windows desktop host): ipconfig /flushdns\nNote: Current host is non-Windows.',
        target: 'Windows Network Stack',
        createdAt: new Date().toISOString(),
        status: 'pending',
        payload: { actionId: 'flush_dns' },
      });
    });
    const summary = 'Queued DNS cache flush as a Level 2 approval request for confirmation.';
    store.addAudit('F.R.I.D.A.Y.', 'optimizer:flush_dns', 2, 'system', summary);
    return { ok: true, status: 'queued-approval', summary };
  }

  throw new Error(`Unsupported optimizer action: ${actionId}`);
}

export async function applyPerformanceProfile(
  profile: PerformanceProfile,
  store: LocalStore,
  deps: OptimizerDependencies = {}
): Promise<{
  profile: PerformanceProfile;
  summary: string;
  before: Record<string, string | number | boolean | null>;
  after: Record<string, string | number | boolean | null>;
  ollamaUnloaded: string[];
  ollamaNote?: string;
}> {
  const prevState = store.getState();
  const snapshot = captureOptimizationSnapshot(prevState, `profile:${profile}`);
  const before: Record<string, string | number | boolean | null> = {
    profile: prevState.performanceProfile ?? 'balanced',
    ollamaKeepAlive: prevState.routingConfig.ollamaKeepAlive ?? '5m',
    defaultContextWindow: prevState.routingConfig.defaultContextWindow ?? 8192,
    activeRoutines: prevState.automations.filter((w) => w.enabled && !w.paused).length,
  };

  const targetKeepAlive =
    profile === 'gaming'
      ? '0'
      : profile === 'eco'
        ? '1m'
        : profile === 'focus'
          ? '10m'
          : '5m';
  const targetContext =
    profile === 'gaming' || profile === 'eco'
      ? 4096
      : profile === 'focus'
        ? 8192
        : 8192;

  const details: string[] = [`keep_alive: ${targetKeepAlive}`, `ctx: ${targetContext}`];
  const ollamaUnloaded: string[] = [];
  let ollamaNote: string | undefined;

  if (profile === 'gaming' || profile === 'eco') {
    const probe = await (deps.probeOllamaFn
      ? deps.probeOllamaFn(prevState.routingConfig.ollamaUrl)
      : probeOllamaServer(prevState.routingConfig.ollamaUrl, { timeoutMs: 2200, includeRunning: true }));

    if (probe.reachable) {
      const unloadFn = deps.unloadOllamaFn ?? unloadOllamaModel;
      const toUnload = (probe.runningModels ?? []).filter((rm) =>
        profile === 'gaming' ? true : rm.id !== prevState.routingConfig.activeLocalModelId
      );
      for (const rm of toUnload) {
        const res = await unloadFn(probe.endpoint, rm.id);
        if (res.ok) ollamaUnloaded.push(rm.id);
      }
      if (ollamaUnloaded.length > 0) {
        details.push(`unloaded ${ollamaUnloaded.join(', ')} from Ollama`);
      } else {
        ollamaNote = 'No resident Ollama models required unloading.';
      }
    } else {
      ollamaNote = 'Ollama unreachable — updated Jarvis runtime defaults only; no GPU models were unloaded.';
      details.push('Ollama offline (no models unloaded)');
    }
  }

  store.update((draft) => {
    draft.optimizationSnapshot = snapshot;
    draft.performanceProfile = profile;
    draft.routingConfig.ollamaKeepAlive = targetKeepAlive;
    draft.routingConfig.defaultContextWindow = targetContext;

    if (profile === 'gaming') {
      let paused = 0;
      for (const wf of draft.automations) {
        if (wf.enabled && !wf.paused && wf.id !== 'auto-gaming') {
          wf.paused = true;
          paused += 1;
        }
      }
      for (const m of draft.models) {
        if (ollamaUnloaded.includes(m.id)) {
          m.loaded = false;
          m.runtimeLoaded = false;
          m.runtimeVramGb = null;
        }
      }
      details.push(`paused ${paused} routine(s)`);
    } else if (profile === 'focus') {
      let resumed = 0;
      for (const wf of draft.automations) {
        if (wf.id === 'auto-focus' || wf.id === 'auto-work') {
          if (wf.paused) {
            wf.paused = false;
            resumed += 1;
          }
        }
      }
      if (resumed > 0) details.push(`resumed ${resumed} focus/work routine(s)`);
    } else if (profile === 'eco') {
      for (const m of draft.models) {
        if (ollamaUnloaded.includes(m.id)) {
          m.loaded = false;
          m.runtimeLoaded = false;
          m.runtimeVramGb = null;
        }
      }
    } else {
      let resumed = 0;
      for (const wf of draft.automations) {
        if (wf.enabled && wf.paused) {
          wf.paused = false;
          resumed += 1;
        }
      }
      if (resumed > 0) details.push(`resumed ${resumed} routine(s)`);
    }

    const after: Record<string, string | number | boolean | null> = {
      profile,
      ollamaKeepAlive: targetKeepAlive,
      defaultContextWindow: targetContext,
      activeRoutines: draft.automations.filter((w) => w.enabled && !w.paused).length,
    };

    recordAppliedOptimization(draft, {
      id: `opt-${crypto.randomUUID().slice(0, 8)}`,
      label: `Performance profile: ${profile.toUpperCase()}`,
      appliedAt: new Date().toISOString(),
      before,
      after,
      note: ollamaNote,
      rollbackAvailable: true,
    });
  });

  const nextState = store.getState();
  const after: Record<string, string | number | boolean | null> = {
    profile: nextState.performanceProfile ?? profile,
    ollamaKeepAlive: nextState.routingConfig.ollamaKeepAlive ?? targetKeepAlive,
    defaultContextWindow: nextState.routingConfig.defaultContextWindow ?? targetContext,
    activeRoutines: nextState.automations.filter((w) => w.enabled && !w.paused).length,
  };

  const summary = `Applied ${profile.toUpperCase()} profile (${details.join(', ')}). Previous settings saved for rollback.`;
  store.addAudit('F.R.I.D.A.Y.', `optimizer:profile_${profile}`, 1, 'allowed', summary);
  return { profile, summary, before, after, ollamaUnloaded, ollamaNote };
}

export function rollbackOptimization(store: LocalStore): {
  ok: boolean;
  summary: string;
  before?: Record<string, string | number | boolean | null>;
  after?: Record<string, string | number | boolean | null>;
} {
  const current = store.getState();
  const snapshot = current.optimizationSnapshot;
  if (!snapshot) {
    return { ok: false, summary: 'No saved optimization snapshot is available to restore.' };
  }

  const before: Record<string, string | number | boolean | null> = {
    profile: current.performanceProfile ?? 'balanced',
    ollamaKeepAlive: current.routingConfig.ollamaKeepAlive ?? '5m',
    defaultContextWindow: current.routingConfig.defaultContextWindow ?? 8192,
    activeRoutines: current.automations.filter((w) => w.enabled && !w.paused).length,
  };

  store.update((draft) => {
    draft.performanceProfile = snapshot.performanceProfile;
    draft.routingConfig.ollamaKeepAlive = snapshot.ollamaKeepAlive ?? '5m';
    draft.routingConfig.defaultContextWindow = snapshot.defaultContextWindow ?? 8192;
    draft.routingConfig.hardwareAwareRouting = snapshot.hardwareAwareRouting;
    if (snapshot.selectionMode) {
      draft.routingConfig.selectionMode = snapshot.selectionMode;
    }
    const pauseMap = new Map(snapshot.automationPauseStates.map((p) => [p.id, p.paused]));
    for (const wf of draft.automations) {
      if (pauseMap.has(wf.id)) {
        wf.paused = Boolean(pauseMap.get(wf.id));
      }
    }
    draft.optimizationSnapshot = null;

    const after: Record<string, string | number | boolean | null> = {
      profile: draft.performanceProfile,
      ollamaKeepAlive: draft.routingConfig.ollamaKeepAlive,
      defaultContextWindow: draft.routingConfig.defaultContextWindow,
      activeRoutines: draft.automations.filter((w) => w.enabled && !w.paused).length,
    };

    recordAppliedOptimization(draft, {
      id: `opt-${crypto.randomUUID().slice(0, 8)}`,
      label: `Restored settings from ${snapshot.reason}`,
      appliedAt: new Date().toISOString(),
      before,
      after,
      note: `Snapshot captured at ${snapshot.capturedAt}`,
      rollbackAvailable: false,
    });
  });

  const next = store.getState();
  const after: Record<string, string | number | boolean | null> = {
    profile: next.performanceProfile ?? 'balanced',
    ollamaKeepAlive: next.routingConfig.ollamaKeepAlive ?? '5m',
    defaultContextWindow: next.routingConfig.defaultContextWindow ?? 8192,
    activeRoutines: next.automations.filter((w) => w.enabled && !w.paused).length,
  };

  const summary = `Restored previous settings (profile: ${snapshot.performanceProfile.toUpperCase()}, keep_alive: ${after.ollamaKeepAlive}, ctx: ${after.defaultContextWindow}).`;
  store.addAudit('F.R.I.D.A.Y.', 'optimizer:rollback', 1, 'allowed', summary);
  return { ok: true, summary, before, after };
}
