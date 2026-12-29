import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createInitialState } from '../src/shared/seed';
import type { AuditEntry, OpenJarvisState, PermissionLevel, SystemMetrics } from '../src/shared/types';
import { sanitizeAudioProcessingConfig } from '../src/shared/voiceAudioDsp';
import {
  ensureStorageDirectories,
  resolveStorageLayout,
  type StorageLayout,
} from './system/environment';
import type { DetectedHardwareReport } from './system/hardware-detection';
import type { DetectedSoftwareReport } from './system/software-detection';

export const STORAGE_LAYOUT: StorageLayout = resolveStorageLayout();
export const DATA_DIR = STORAGE_LAYOUT.root;
const STORE_PATH = STORAGE_LAYOUT.legacyStoreFile;
export const BACKUP_DIR = STORAGE_LAYOUT.backupsDir;

function ensureDirs(): void {
  ensureStorageDirectories(STORAGE_LAYOUT);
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

function migrateLegacyStoreState(state: OpenJarvisState): boolean {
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

  const defaultsByAgentId = new Map(createInitialState().agents.map((a) => [a.id, a]));
  const legacyToolSet = new Set([
    'task_manager',
    'memory_store',
    'delegation',
    'system_metrics',
    'routine_runner',
    'web_search',
    'document_reader',
    'vscode_bridge',
    'github_mcp',
    'terminal_sandbox',
    'file_editor',
    'audit_log',
    'permission_policy',
    'network_check',
    'app_launcher',
    'window_control',
    'audio_mixer',
    'process_monitor',
    'scheduler',
    'home_assistant',
    'csv_parser',
    'chart_builder',
    'calendar_sync',
    'reminders',
    'notes_editor',
    'media_briefs',
    'test_runner',
    'screenshot_ocr',
  ]);

  for (const agent of state.agents) {
    agent.name = mapName(agent.name);
    const seedAgent = defaultsByAgentId.get(agent.id);
    if (agent.enabled === undefined) {
      agent.enabled = true;
      changed = true;
    }
    if (seedAgent) {
      if (!agent.specialization && seedAgent.specialization) {
        agent.specialization = seedAgent.specialization;
        changed = true;
      }
      if (!agent.systemPrompt && seedAgent.systemPrompt) {
        agent.systemPrompt = seedAgent.systemPrompt;
        changed = true;
      }
      if (agent.timeoutMs === undefined && seedAgent.timeoutMs !== undefined) {
        agent.timeoutMs = seedAgent.timeoutMs;
        changed = true;
      }
      if (agent.maxIterations === undefined && seedAgent.maxIterations !== undefined) {
        agent.maxIterations = seedAgent.maxIterations;
        changed = true;
      }
      if (agent.maxTokens === undefined && seedAgent.maxTokens !== undefined) {
        agent.maxTokens = seedAgent.maxTokens;
        changed = true;
      }
      if (agent.contextWindow === undefined && seedAgent.contextWindow !== undefined) {
        agent.contextWindow = seedAgent.contextWindow;
        changed = true;
      }
      if (agent.tools.length > 0 && agent.tools.every((t) => legacyToolSet.has(t))) {
        agent.tools = [...seedAgent.tools];
        changed = true;
      }
      if (agent.id === 'agent-main' && !agent.tools.includes('web_research')) {
        agent.tools = [...agent.tools, 'web_research'];
        changed = true;
      }
    }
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

  // Strip unedited legacy developer-specific hardware seed assumptions
  if (
    state.routingConfig.hardwareProfile.gpu === 'NVIDIA RTX 3060' &&
    state.routingConfig.hardwareProfile.cpu === 'Intel Core i5-13400F'
  ) {
    state.routingConfig.hardwareProfile = createInitialState().routingConfig.hardwareProfile;
    changed = true;
  }

  const prevMemCount = state.memories.length;
  state.memories = state.memories.filter(
    (m) => !(m.id === 'mem-2' && m.tags.includes('rtx-3060') && /13400F/i.test(m.content))
  );
  if (state.memories.length !== prevMemCount) {
    changed = true;
  }

  if (!Array.isArray(state.printers)) {
    state.printers = [];
    changed = true;
  }
  return changed;
}

export class LocalStore {
  private state: OpenJarvisState;
  private readonly storePath: string;

  constructor(storePath?: string) {
    this.storePath = storePath ?? STORE_PATH;
    if (storePath) {
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
    } else {
      ensureDirs();
    }
    this.state = this.load();
  }

  private load(): OpenJarvisState {
    try {
      if (fs.existsSync(this.storePath)) {
        const raw = fs.readFileSync(this.storePath, 'utf-8');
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
            ...(parsed.voiceSettings?.voiceStudio
              ? { voiceStudio: sanitizeAudioProcessingConfig(parsed.voiceSettings.voiceStudio) }
              : {}),
          },
          voiceProfiles: Array.isArray(parsed.voiceProfiles)
            ? parsed.voiceProfiles.map((p) => ({
                ...p,
                audioProcessing: sanitizeAudioProcessingConfig(p?.audioProcessing),
              }))
            : [],
          agentVoiceConfigs:
            parsed.agentVoiceConfigs &&
            typeof parsed.agentVoiceConfigs === 'object' &&
            !Array.isArray(parsed.agentVoiceConfigs)
              ? parsed.agentVoiceConfigs
              : {},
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
          messages: Array.isArray(parsed.messages)
            ? parsed.messages.filter((m) => !m?.ephemeral)
            : defaults.messages,
          approvals: Array.isArray(parsed.approvals)
            ? parsed.approvals.filter((a) => !a?.ephemeral)
            : defaults.approvals,
        };
        if (migrateLegacyStoreState(merged)) {
          this.save(merged);
        }
        return merged;
      }
    } catch (err) {
      console.error('Failed to read Jarvis local store; initializing clean defaults.', err);
    }
    const fresh = createInitialState();
    this.save(fresh);
    return fresh;
  }

  public syncDetectedEnvironment(
    hardware: DetectedHardwareReport,
    software?: DetectedSoftwareReport
  ): void {
    this.update((draft) => {
      draft.routingConfig.hardwareProfile = {
        os: hardware.os.label,
        gpu: hardware.gpu.model,
        vramGb: hardware.gpu.vramGb,
        ramGb: hardware.memory.totalGb,
        cpu: hardware.cpu.model,
        vramFreeGb: hardware.gpu.vramFreeGb ?? null,
        availableRamGb: hardware.memory.availableGb ?? null,
        vramMeasured: Boolean(hardware.gpu.vramMeasured),
      };

      if (software) {
        const detectedNames = new Set(software.ollama.models.map((m) => m.id));
        for (const model of draft.models) {
          if (model.provider === 'ollama') {
            model.installed = detectedNames.has(model.id);
            if (!model.installed) {
              model.loaded = false;
            }
          }
        }
        for (const dm of software.ollama.models) {
          if (!draft.models.some((m) => m.id === dm.id)) {
            const estVram = dm.sizeGb > 0 ? Number((dm.sizeGb * 1.15).toFixed(1)) : 2.0;
            const estRam = dm.sizeGb > 0 ? Number((dm.sizeGb * 1.25).toFixed(1)) : 2.0;
            draft.models.unshift({
              id: dm.id,
              name: dm.name,
              provider: 'ollama',
              providerId: 'ollama',
              family: dm.family || 'Local Ollama',
              sizeGb: dm.sizeGb,
              vramRequiredGb: hardware.gpu.dedicated ? estVram : 0,
              ramRequiredGb: estRam,
              contextLength: 32768,
              strengths: /coder|code/i.test(dm.id)
                ? ['coding', 'general']
                : /vision|llava|vl/i.test(dm.id)
                  ? ['vision', 'ocr']
                  : /r1|reason/i.test(dm.id)
                    ? ['reasoning']
                    : ['general'],
              installed: true,
              loaded: false,
              quantization: dm.quantization || 'Local',
              supportsVision: /vision|llava|vl/i.test(dm.id),
            });
          }
        }

        const isManual = draft.routingConfig.selectionMode === 'manual';
        const activeExists = draft.models.some(
          (m) => m.id === draft.routingConfig.activeLocalModelId && m.installed
        );
        if (!isManual && !activeExists) {
          const firstInstalled = draft.models.find((m) => m.provider === 'ollama' && m.installed);
          draft.routingConfig.activeLocalModelId = firstInstalled?.id ?? '';
        }
      }
    });
  }

  public getState(): OpenJarvisState {
    return this.state;
  }

  public save(next?: OpenJarvisState): void {
    if (next) this.state = next;
    if (this.storePath === STORE_PATH) {
      ensureDirs();
    } else {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    }
    const persistedState: OpenJarvisState = {
      ...this.state,
      messages: this.state.messages.filter((m) => !m.ephemeral),
      approvals: this.state.approvals.filter((a) => !a.ephemeral),
    };
    const tmp = `${this.storePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(persistedState, null, 2), { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmp, this.storePath);
      try {
        fs.chmodSync(this.storePath, 0o600);
      } catch {
        // chmod may be a no-op on Windows NTFS
      }
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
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
    const persistedState: OpenJarvisState = {
      ...this.state,
      messages: this.state.messages.filter((m) => !m.ephemeral),
      approvals: this.state.approvals.filter((a) => !a.ephemeral),
    };
    const serialized = JSON.stringify(persistedState, null, 2);
    const tmp = `${target}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, serialized, { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmp, target);
      try {
        fs.chmodSync(target, 0o600);
      } catch {
        // chmod may be a no-op on Windows NTFS
      }
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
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
      ramBudgetGb: ramTotalGb > 0 ? ramTotalGb : state.routingConfig.hardwareProfile.ramGb,
      cpu: state.routingConfig.hardwareProfile.cpu,
    },
  };
}
