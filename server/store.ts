import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createInitialState } from '../src/shared/seed';
import type { AuditEntry, OpenJarvisState, PermissionLevel, SystemMetrics } from '../src/shared/types';

const resolvedDataEnv = process.env.JARVIS_DATA_DIR || process.env.OPENJARVIS_DATA_DIR;
export const DATA_DIR = resolvedDataEnv
  ? path.resolve(resolvedDataEnv)
  : path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'openjarvis-store.json');
export const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');

function ensureDirs(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

const LEGACY_AGENT_NAMES: Record<string, string> = {
  'Main Jarvis': 'J.A.R.V.I.S.',
  'Research Agent': 'J.O.C.A.S.T.A.',
  'Developer Agent': 'T.A.D.A.S.H.I.',
  'Security Agent': 'E.D.I.T.H.',
  'Windows System Agent': 'F.R.I.D.A.Y.',
  'Automation Agent': 'V.E.R.O.N.I.C.A.',
  'Data Analyst': 'K.A.R.E.N.',
  'Project Manager': 'V.I.S.I.O.N.',
  'Creative Agent': 'DUM-E',
  'QA and Testing Agent': 'U.L.T.R.O.N.',
};

function migrateLegacyAgentNames(state: OpenJarvisState): boolean {
  let changed = false;
  const mapName = (value: string): string => {
    const next = LEGACY_AGENT_NAMES[value];
    if (next) {
      changed = true;
      return next;
    }
    return value;
  };
  const replaceInText = (text: string): string => {
    let out = text;
    for (const [oldName, newName] of Object.entries(LEGACY_AGENT_NAMES)) {
      if (out.includes(oldName)) {
        out = out.split(oldName).join(newName);
        changed = true;
      }
    }
    return out;
  };

  for (const agent of state.agents) {
    agent.name = mapName(agent.name);
  }
  for (const msg of state.messages) {
    if (msg.agentName) msg.agentName = mapName(msg.agentName);
  }
  for (const apr of state.approvals) {
    if (apr.agentName) apr.agentName = mapName(apr.agentName);
  }
  for (const run of state.agentRuns) {
    if (run.agentName) run.agentName = mapName(run.agentName);
  }
  for (const entry of state.auditLog) {
    if (entry.actor) entry.actor = mapName(entry.actor);
  }
  for (const wf of state.automations) {
    wf.description = replaceInText(wf.description);
  }
  for (const item of state.integrations) {
    item.description = replaceInText(item.description);
  }
  const replaceBrand = (text: string): string => {
    if (text.includes('OpenJarvis')) {
      changed = true;
      return text.split('OpenJarvis').join('Jarvis');
    }
    return text;
  };
  for (const msg of state.messages) {
    if (msg.id === 'msg-welcome-1') msg.text = replaceBrand(msg.text);
  }
  for (const apr of state.approvals) {
    if (apr.id === 'apr-seed-1') apr.preview = replaceBrand(apr.preview);
  }
  for (const mem of state.memories) {
    if (mem.id === 'mem-3') mem.title = replaceBrand(mem.title);
  }
  if (!Array.isArray(state.printers)) {
    state.printers = [];
    changed = true;
  }
  return changed;
}

export class LocalStore {
  private state: OpenJarvisState;

  constructor() {
    ensureDirs();
    this.state = this.load();
  }

  private load(): OpenJarvisState {
    try {
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<OpenJarvisState>;
        const defaults = createInitialState();
        const merged: OpenJarvisState = {
          ...defaults,
          ...parsed,
          routingConfig: {
            ...defaults.routingConfig,
            ...(parsed.routingConfig ?? {}),
            hardwareProfile: {
              ...defaults.routingConfig.hardwareProfile,
              ...(parsed.routingConfig?.hardwareProfile ?? {}),
            },
          },
          voiceSettings: {
            ...defaults.voiceSettings,
            ...(parsed.voiceSettings ?? {}),
          },
          appearance: {
            ...defaults.appearance,
            ...(parsed.appearance ?? {}),
          },
          media: {
            ...defaults.media,
            ...(parsed.media ?? {}),
            appVolumes: {
              ...defaults.media.appVolumes,
              ...(parsed.media?.appVolumes ?? {}),
            },
          },
        };
        if (migrateLegacyAgentNames(merged)) {
          this.save(merged);
        }
        return merged;
      }
    } catch (err) {
      console.error('Failed to read OpenJarvis local store; initializing defaults.', err);
    }
    const fresh = createInitialState();
    this.save(fresh);
    return fresh;
  }

  public getState(): OpenJarvisState {
    return this.state;
  }

  public save(next?: OpenJarvisState): void {
    if (next) this.state = next;
    ensureDirs();
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf-8');
    fs.renameSync(tmp, STORE_PATH);
  }

  public update(mutator: (draft: OpenJarvisState) => void): OpenJarvisState {
    mutator(this.state);
    this.save();
    return this.state;
  }

  public addAudit(
    actor: string,
    action: string,
    level: PermissionLevel,
    outcome: AuditEntry['outcome'],
    detail: string
  ): AuditEntry {
    const entry: AuditEntry = {
      id: `aud-${crypto.randomUUID().slice(0, 8)}`,
      timestamp: new Date().toISOString(),
      actor,
      action,
      level,
      outcome,
      detail,
    };
    this.state.auditLog = [entry, ...this.state.auditLog].slice(0, 180);
    this.save();
    return entry;
  }

  public createBackup(): { filename: string; createdAt: string; sizeBytes: number } {
    ensureDirs();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `jarvis-backup-${stamp}.json`;
    const target = path.resolve(BACKUP_DIR, filename);
    if (!target.startsWith(BACKUP_DIR + path.sep)) {
      throw new Error('Invalid backup path.');
    }
    const serialized = JSON.stringify(this.state, null, 2);
    fs.writeFileSync(target, serialized, 'utf-8');
    const createdAt = new Date().toISOString();
    this.state.lastBackupAt = createdAt;
    this.save();
    return {
      filename,
      createdAt,
      sizeBytes: Buffer.byteLength(serialized, 'utf-8'),
    };
  }
}

let lastCpuInfo: { idle: number; total: number } | null = null;

function readCpuUsagePct(): number {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  if (!lastCpuInfo) {
    lastCpuInfo = { idle, total };
    return Math.min(100, Math.round((os.loadavg()[0] / Math.max(1, cpus.length)) * 100));
  }
  const idleDelta = idle - lastCpuInfo.idle;
  const totalDelta = total - lastCpuInfo.total;
  lastCpuInfo = { idle, total };
  if (totalDelta <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
}

export function getRealSystemMetrics(state: OpenJarvisState): SystemMetrics {
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const ramTotalGb = Number((totalBytes / 1024 ** 3).toFixed(1));
  const ramUsedGb = Number((usedBytes / 1024 ** 3).toFixed(1));
  const loadedVram = state.models
    .filter((m) => m.provider === 'ollama' && m.loaded)
    .reduce((sum, m) => sum + m.vramRequiredGb, 0);

  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.release()}`,
    cpuModel: os.cpus()[0]?.model ?? 'Unknown CPU',
    cpuCores: os.cpus().length,
    cpuUsagePct: readCpuUsagePct(),
    ramTotalGb,
    ramUsedGb,
    ramUsagePct: ramTotalGb > 0 ? Math.round((ramUsedGb / ramTotalGb) * 100) : 0,
    uptimeSec: Math.round(os.uptime()),
    timestamp: new Date().toISOString(),
    targetHardware: {
      gpu: state.routingConfig.hardwareProfile.gpu,
      vramTotalGb: state.routingConfig.hardwareProfile.vramGb,
      vramAllocatedGb: Number(loadedVram.toFixed(1)),
      ramBudgetGb: state.routingConfig.hardwareProfile.ramGb,
      cpu: state.routingConfig.hardwareProfile.cpu,
    },
  };
}
