import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { computeOptimizationScore, formatBytes } from '../src/shared/core';
import type {
  OpenJarvisState,
  OptimizerActionId,
  OptimizerProcess,
  OptimizerRecommendation,
  OptimizerReport,
  PerformanceProfile,
  SystemMetrics,
} from '../src/shared/types';
import { BACKUP_DIR, DATA_DIR, LocalStore, getRealSystemMetrics } from './store';

const execFileAsync = promisify(execFile);

const KEEP_RECENT_BACKUPS = 3;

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
  metrics?: SystemMetrics
): Promise<OptimizerReport> {
  const liveMetrics = metrics ?? getRealSystemMetrics(state);
  const disk = scanDiskUsage();
  const storage = scanStorageArtifacts();
  const processes = await listTopProcesses();
  const mem = process.memoryUsage();
  const isWindows = process.platform === 'win32';
  const load = os.loadavg();

  const localLoaded = state.models
    .filter((m) => m.provider === 'ollama' && m.loaded)
    .map((m) => ({
      id: m.id,
      name: m.name,
      vramGb: m.vramRequiredGb,
      isActive: m.id === state.routingConfig.activeLocalModelId,
    }));

  const idleLoaded = localLoaded.filter((m) => !m.isActive);
  const idleVramGb = idleLoaded.reduce((sum, m) => sum + m.vramGb, 0);
  const vramTotalGb = liveMetrics.targetHardware.vramTotalGb;
  const vramAllocatedGb = liveMetrics.targetHardware.vramAllocatedGb;
  const vramUsagePct = vramTotalGb > 0 ? Math.min(100, Math.round((vramAllocatedGb / vramTotalGb) * 100)) : 0;

  const excessBackupCount = Math.max(0, storage.backupCount - KEEP_RECENT_BACKUPS);
  const activeRoutinesCount = state.automations.filter((w) => w.enabled && !w.paused).length;

  const { score, status } = computeOptimizationScore({
    cpuUsagePct: liveMetrics.cpuUsagePct,
    ramUsagePct: liveMetrics.ramUsagePct,
    vramUsagePct,
    diskUsagePct: disk.available ? disk.usagePct : 0,
    staleTmpCount: storage.staleTmpCount,
    excessBackupCount,
    idleLoadedModelsCount: idleLoaded.length,
  });

  const cleanableBytes = storage.staleTmpBytes + (excessBackupCount > 0 ? Math.round((storage.backupBytes / Math.max(1, storage.backupCount)) * excessBackupCount) : 0);

  const recommendations: OptimizerRecommendation[] = [
    {
      id: 'unload_idle_vram',
      title: 'Unload idle local models from VRAM',
      description:
        idleLoaded.length > 0
          ? `Frees ${idleVramGb.toFixed(1)} GB on ${liveMetrics.targetHardware.gpu} by unloading ${idleLoaded.map((m) => m.name).join(', ')}.`
          : 'Only essential local models are currently loaded in VRAM.',
      impactLabel: idleLoaded.length > 0 ? `Free ${idleVramGb.toFixed(1)} GB VRAM` : 'Optimal',
      category: 'vram',
      level: 1,
      available: idleLoaded.length > 0,
      needsApproval: false,
      potentialGainPts: idleLoaded.length > 0 ? Math.min(12, idleLoaded.length * 6) : 0,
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
      description: 'Requests garbage collection (when enabled) and clears expired in-memory caches inside the local server.',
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
      gpu: liveMetrics.targetHardware.gpu,
      totalGb: vramTotalGb,
      allocatedGb: vramAllocatedGb,
      usagePct: vramUsagePct,
      loadedModels: localLoaded,
    },
    activeRoutinesCount,
    processes,
    recommendations,
    recentActions,
  };
}

export async function runOptimizerAction(
  actionId: OptimizerActionId,
  store: LocalStore
): Promise<{ ok: boolean; status: 'executed' | 'queued-approval' | 'skipped'; summary: string }> {
  const state = store.getState();

  if (actionId === 'unload_idle_vram') {
    const activeId = state.routingConfig.activeLocalModelId;
    const unloaded: string[] = [];
    let freedGb = 0;
    store.update((draft) => {
      for (const model of draft.models) {
        if (model.provider === 'ollama' && model.loaded && model.id !== activeId) {
          model.loaded = false;
          freedGb += model.vramRequiredGb;
          unloaded.push(model.name);
        }
      }
    });
    if (unloaded.length === 0) {
      return { ok: true, status: 'skipped', summary: 'No idle local models needed unloading.' };
    }
    const summary = `Unloaded ${unloaded.join(', ')} — freed ${freedGb.toFixed(1)} GB VRAM.`;
    store.addAudit('F.R.I.D.A.Y.', 'optimizer:unload_idle_vram', 1, 'allowed', summary);
    return { ok: true, status: 'executed', summary };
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
    let pausedCount = 0;
    store.update((draft) => {
      for (const wf of draft.automations) {
        if (wf.enabled && !wf.paused) {
          wf.paused = true;
          pausedCount += 1;
        }
      }
    });
    if (pausedCount === 0) {
      return { ok: true, status: 'skipped', summary: 'All background routines are already paused.' };
    }
    const summary = `Paused ${pausedCount} background automation routine(s).`;
    store.addAudit('F.R.I.D.A.Y.', 'optimizer:pause_background_routines', 1, 'allowed', summary);
    return { ok: true, status: 'executed', summary };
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
        : `Inspected runtime memory (RSS ${afterMb} MB, heap healthy).`;
    store.addAudit('F.R.I.D.A.Y.', 'optimizer:trim_runtime_memory', 0, 'allowed', summary);
    return { ok: true, status: 'executed', summary };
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

export function applyPerformanceProfile(
  profile: PerformanceProfile,
  store: LocalStore
): { profile: PerformanceProfile; summary: string } {
  const details: string[] = [];

  store.update((draft) => {
    draft.performanceProfile = profile;

    if (profile === 'gaming') {
      let freed = 0;
      for (const m of draft.models) {
        if (m.provider === 'ollama' && m.loaded) {
          m.loaded = false;
          freed += m.vramRequiredGb;
        }
      }
      let paused = 0;
      for (const wf of draft.automations) {
        if (wf.enabled && !wf.paused && wf.id !== 'auto-gaming') {
          wf.paused = true;
          paused += 1;
        }
      }
      details.push(`freed ${freed.toFixed(1)} GB VRAM`, `paused ${paused} routine(s)`);
    } else if (profile === 'focus') {
      let resumed = 0;
      for (const wf of draft.automations) {
        if (wf.id === 'auto-focus' || wf.id === 'auto-work') {
          wf.paused = false;
          resumed += 1;
        }
      }
      const primary = draft.models.find((m) => m.id === draft.routingConfig.activeLocalModelId);
      if (primary && primary.provider === 'ollama') {
        primary.loaded = true;
        details.push(`kept ${primary.name} ready`);
      }
      if (resumed > 0) details.push('enabled focus/work routines');
    } else if (profile === 'eco') {
      let unloaded = 0;
      for (const m of draft.models) {
        if (m.provider === 'ollama' && m.loaded && m.id !== draft.routingConfig.activeLocalModelId) {
          m.loaded = false;
          unloaded += 1;
        }
      }
      details.push(unloaded > 0 ? `unloaded ${unloaded} secondary model(s)` : 'power-saving defaults active');
    } else {
      let resumed = 0;
      for (const wf of draft.automations) {
        if (wf.enabled && wf.paused) {
          wf.paused = false;
          resumed += 1;
        }
      }
      const primary = draft.models.find((m) => m.id === draft.routingConfig.activeLocalModelId);
      if (primary && primary.provider === 'ollama') {
        primary.loaded = true;
      }
      details.push(`balanced routing active`, resumed > 0 ? `resumed ${resumed} routine(s)` : 'all enabled routines ready');
    }
  });

  const summary = `Switched performance profile to ${profile.toUpperCase()} (${details.join(', ')}).`;
  store.addAudit('F.R.I.D.A.Y.', `optimizer:profile_${profile}`, 1, 'allowed', summary);
  return { profile, summary };
}
