import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { WebSocketServer, WebSocket } from 'ws';
import { LocalStore, getRealSystemMetrics, BACKUP_DIR, STORAGE_LAYOUT } from './server/store';
import { ConfigManager } from './server/config/config-manager';
import { ALLOWED_LANGUAGES, type JarvisConfig } from './server/config/config-schema';
import { detectLocalLanIpv4Addresses, detectPrimaryHostHint } from './server/system/environment';
import { CURRENT_SCHEMA_VERSION, MemoryDatabase, deriveProjectKey, hydrateInitialGraphFromState } from './server/memory/db';
import { KnowledgeGraphStore } from './server/memory/graph';
import {
  extractAndStoreMemory,
  forgetMatchingMemory,
  isExplicitRememberRequest,
  isForgetRequest,
  resolveContradiction,
  runMemoryConsolidation,
} from './server/memory/intelligence';
import {
  formatRetrievedMemoryForPrompt,
  retrieveHybridMemories,
} from './server/memory/retrieval';
import { classifyResearchNeed } from './server/research/decision';
import { SearchProviderRegistry } from './server/research/providers';
import { ResearchAgentService } from './server/research/agent';
import {
  BROWSER_ACTION_CONFIRMATION_POLICY,
  fenceUntrustedContent,
} from './server/research/security';
import { PrinterManager } from './server/printers/manager';
import { validateCameraUrl } from './server/printers/security';
import {
  applyPerformanceProfile,
  buildOptimizerReport,
  runOptimizerAction,
} from './server/optimizer';
import {
  analyzeVisionImage,
  generateJarvisReply,
  generateWorkflowFromText,
  probeOllamaServer,
  setGeminiSecretResolver,
} from './server/ai';
import { classifyActionRisk, selectModelRoute } from './src/shared/core';
import { ARCHITECTURE_BLUEPRINT } from './src/shared/seed';
import type {
  AgentProfile,
  ApprovalRequest,
  AutomationWorkflow,
  ChatMessage,
  DeviceNotification,
  MemoryItem,
  NetworkMode,
  OptimizerActionId,
  PairedDevice,
  PairingSession,
  PerformanceProfile,
  PermissionLevel,
  PrinterProviderId,
} from './src/shared/types';

const configManager = new ConfigManager({ dataRoot: STORAGE_LAYOUT.root });
setGeminiSecretResolver(() => configManager.secrets.getSecret('geminiApiKey'));

const PORT = Number(process.env.PORT || configManager.getConfig().network.port || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const store = new LocalStore();
const app = express();
app.use(express.json({ limit: '10mb' }));

// Ephemeral in-memory QR pairing sessions (TTL 5 minutes)
const pairingSessions = new Map<string, PairingSession>();
// Ephemeral bearer tokens bound to paired Android devices
const deviceTokens = new Map<string, string>();

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  try {
    const pathname = new URL(request.url || '/', 'http://localhost').pathname;
    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  } catch {
    socket.destroy();
  }
});

function broadcast(event: string, payload: unknown): void {
  const message = JSON.stringify({ event, payload, timestamp: new Date().toISOString() });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

wss.on('connection', (socket) => {
  socket.send(
    JSON.stringify({
      event: 'state:sync',
      payload: store.getState(),
      timestamp: new Date().toISOString(),
    })
  );
  socket.send(
    JSON.stringify({
      event: 'printer:sync',
      payload: printerManager.getSnapshots(),
      timestamp: new Date().toISOString(),
    })
  );
  socket.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw)) as { event?: string; payload?: unknown };
      if (msg.event === 'ping') {
        socket.send(JSON.stringify({ event: 'pong', timestamp: new Date().toISOString() }));
      }
    } catch {
      // Ignore malformed socket frames
    }
  });
});

function syncClients(event = 'state:sync'): void {
  broadcast(event, store.getState());
}

const printerManager = new PrinterManager(
  store,
  (snapshots) => {
    broadcast('printer:sync', snapshots);
  },
  { secrets: configManager.secrets }
);
printerManager.initFromStore();

const memoryDb = new MemoryDatabase();
hydrateInitialGraphFromState(memoryDb, store.getState());
const knowledgeGraph = new KnowledgeGraphStore(memoryDb);
const searchProviders = new SearchProviderRegistry(memoryDb);
const researchAgent = new ResearchAgentService(memoryDb, knowledgeGraph, searchProviders);

function syncStoreWithConfig(cfg: JarvisConfig): void {
  store.update((draft) => {
    draft.voiceSettings.language = cfg.voice.language;
    draft.voiceSettings.wakeWord = cfg.voice.wakeWord;
    draft.voiceSettings.continuousListening = cfg.voice.continuousListening;
    draft.voiceSettings.pushToTalkKey = cfg.voice.pushToTalkKey;
    draft.voiceSettings.voiceName = cfg.voice.voiceName;
    draft.voiceSettings.rate = cfg.voice.rate;
    draft.voiceSettings.pitch = cfg.voice.pitch;
    draft.voiceSettings.spokenConfirmations = cfg.voice.spokenConfirmations;
    draft.voiceSettings.remoteMicEnabled = cfg.voice.remoteMicEnabled;
    draft.voiceSettings.micKilled = cfg.voice.micKilled;

    draft.routingConfig.preferLocal = cfg.ai.preferLocal;
    draft.routingConfig.cloudEnabled = cfg.ai.cloudEnabled;
    draft.routingConfig.requireSensitiveConsent = cfg.ai.requireSensitiveConsent;
    draft.routingConfig.explainSelection = cfg.ai.explainSelection;
    draft.routingConfig.ollamaUrl = cfg.ai.ollamaUrl;
    if (cfg.ai.activeLocalModelId) {
      draft.routingConfig.activeLocalModelId = cfg.ai.activeLocalModelId;
    }
    if (cfg.ai.activeCloudModelId) {
      draft.routingConfig.activeCloudModelId = cfg.ai.activeCloudModelId;
    }
    draft.performanceProfile = cfg.system.performanceProfile;
  });
}

syncStoreWithConfig(configManager.getConfig());

// Perform initial non-blocking hardware, software, and Ollama environment probe
void configManager
  .refreshEnvironmentDetection()
  .then(({ hardware, software }) => {
    store.syncDetectedEnvironment(hardware, software);
    hydrateInitialGraphFromState(memoryDb, store.getState());
    syncClients();
  })
  .catch(() => {
    // Cleanly ignore transient probe failures at boot
  });

// --- Health & Core State ---
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    status: 'ready',
    app: 'Jarvis',
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime()),
    memoryEngine: 'sqlite-fts5',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    onboardingCompleted: configManager.getConfig().onboardingCompleted,
  });
});

app.get('/api/state', (_req, res) => {
  res.json(store.getState());
});

app.get('/api/architecture', (_req, res) => {
  res.json(ARCHITECTURE_BLUEPRINT);
});

app.get('/api/system/metrics', (_req, res) => {
  res.json(getRealSystemMetrics(store.getState()));
});

// --- Universal Configuration, Hardware Detection & Secrets ---
app.get('/api/config', (_req, res) => {
  res.json(configManager.getSnapshot());
});

app.put('/api/config', (req, res) => {
  const body = (req.body ?? {}) as {
    patch?: Partial<JarvisConfig>;
    overrideKeys?: string[];
  } & Partial<JarvisConfig>;
  const patch = body.patch ?? body;
  const overrideKeys = Array.isArray(body.overrideKeys) ? body.overrideKeys : [];
  const next = configManager.updateUserPreferences(patch, overrideKeys);
  syncStoreWithConfig(next);
  store.addAudit('Settings', 'config_update', 1, 'allowed', 'Updated universal configuration profile.');
  syncClients();
  res.json(configManager.getSnapshot());
});

app.post('/api/config/onboarding', async (req, res) => {
  const body = (req.body ?? {}) as {
    skipped?: boolean;
    language?: JarvisConfig['language'];
    measurementSystem?: 'metric' | 'imperial';
    ollamaUrl?: string;
    preferLocal?: boolean;
    cloudEnabled?: boolean;
    hardwareAwareRouting?: boolean;
    lanDiscoveryAuthorized?: boolean;
    externalIntegrationsAuthorized?: boolean;
  };
  const current = configManager.getConfig();
  const nextLang =
    body.language && ALLOWED_LANGUAGES.includes(body.language)
      ? body.language
      : current.language;
  const voiceLang: 'pt-PT' | 'en-GB' = nextLang === 'pt-PT' ? 'pt-PT' : 'en-GB';

  const patch: Partial<JarvisConfig> = {
    onboardingCompleted: true,
    onboardingCompletedAt: new Date().toISOString(),
    language: nextLang,
    region: {
      ...current.region,
      locale: nextLang,
      measurementSystem: body.measurementSystem ?? current.region.measurementSystem,
    },
    voice: {
      ...current.voice,
      language: voiceLang,
    },
    ai: {
      ...current.ai,
      ollamaUrl: body.ollamaUrl || current.ai.ollamaUrl,
      preferLocal: typeof body.preferLocal === 'boolean' ? body.preferLocal : current.ai.preferLocal,
      cloudEnabled: typeof body.cloudEnabled === 'boolean' ? body.cloudEnabled : current.ai.cloudEnabled,
      hardwareAwareRouting:
        typeof body.hardwareAwareRouting === 'boolean'
          ? body.hardwareAwareRouting
          : current.ai.hardwareAwareRouting,
    },
    permissions: {
      ...current.permissions,
      lanDiscoveryAuthorized:
        typeof body.lanDiscoveryAuthorized === 'boolean'
          ? body.lanDiscoveryAuthorized
          : current.permissions.lanDiscoveryAuthorized,
      externalIntegrationsAuthorized:
        typeof body.externalIntegrationsAuthorized === 'boolean'
          ? body.externalIntegrationsAuthorized
          : current.permissions.externalIntegrationsAuthorized,
    },
  };

  const overrideKeys = body.skipped ? [] : ['language', 'ai.ollamaUrl'];
  const next = configManager.updateUserPreferences(patch, overrideKeys);
  const detected = await configManager.refreshEnvironmentDetection();
  store.syncDetectedEnvironment(detected.hardware, detected.software);
  syncStoreWithConfig(next);
  store.addAudit(
    'Setup Wizard',
    body.skipped ? 'onboarding_skipped' : 'onboarding_completed',
    1,
    'allowed',
    body.skipped
      ? 'Skipped initial setup wizard; hardware-detected defaults remain active.'
      : `Completed initial setup wizard (${next.language}, ${detected.hardware.os.label}).`
  );
  syncClients();
  res.json(configManager.getSnapshot());
});

app.post('/api/config/reset', (req, res) => {
  const { scope = 'all' } = (req.body ?? {}) as {
    scope?: 'all' | 'ai' | 'voice' | 'network' | 'permissions';
  };
  const next = configManager.resetConfig(scope);
  syncStoreWithConfig(next);
  store.addAudit('Settings', 'config_reset', 2, 'approved', `Reset configuration scope "${scope}" to defaults.`);
  syncClients();
  res.json(configManager.getSnapshot());
});

app.get('/api/config/export', (_req, res) => {
  res.json(configManager.exportSanitizedConfig());
});

app.post('/api/config/import', (req, res) => {
  try {
    const result = configManager.importSanitizedConfig(req.body);
    syncStoreWithConfig(result.config);
    store.addAudit(
      'Settings',
      'config_import',
      2,
      'approved',
      `Imported sanitized configuration (${result.warnings.length} migration note(s)).`
    );
    syncClients();
    res.json({ ...configManager.getSnapshot(), importWarnings: result.warnings });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid configuration bundle.' });
  }
});

app.put('/api/config/secrets', (req, res) => {
  const { key, value } = (req.body ?? {}) as { key?: string; value?: string | null };
  const allowedKeys = new Set(['geminiApiKey', 'tavilyApiKey', 'braveApiKey', 'searxngToken']);
  if (!key || !allowedKeys.has(key)) {
    res.status(400).json({ error: 'Unsupported secret key identifier.' });
    return;
  }
  if (value === null || value === '') {
    configManager.secrets.deleteSecret(key);
    store.addAudit('Settings', 'secret_cleared', 2, 'approved', `Cleared stored secret "${key}".`);
  } else if (typeof value === 'string') {
    configManager.secrets.setSecret(key, value.trim());
    store.addAudit('Settings', 'secret_updated', 2, 'approved', `Updated encrypted secret "${key}".`);
  } else {
    res.status(400).json({ error: 'Secret value must be a string or null.' });
    return;
  }
  res.json({ secrets: configManager.secrets.listMetadata() });
});

app.post('/api/system/detect', async (_req, res) => {
  try {
    const { hardware, software } = await configManager.refreshEnvironmentDetection();
    store.syncDetectedEnvironment(hardware, software);
    hydrateInitialGraphFromState(memoryDb, store.getState());
    syncClients();
    res.json(configManager.getSnapshot());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Environment detection failed.' });
  }
});

app.get('/api/system/lan', (_req, res) => {
  res.json({
    interfaces: detectLocalLanIpv4Addresses(),
    primaryHostHint: detectPrimaryHostHint(PORT),
  });
});

app.get('/api/system/optimizer', async (_req, res) => {
  try {
    const state = store.getState();
    const report = await buildOptimizerReport(state, getRealSystemMetrics(state));
    res.json(report);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Optimizer scan failed.' });
  }
});

app.post('/api/system/optimizer/profile', async (req, res) => {
  if (store.getState().emergencyStop) {
    res.status(423).json({ error: 'Emergency Stop is active. Release it before changing performance profiles.' });
    return;
  }
  const { profile } = req.body as { profile?: PerformanceProfile };
  const allowed: PerformanceProfile[] = ['balanced', 'focus', 'gaming', 'eco'];
  if (!profile || !allowed.includes(profile)) {
    res.status(400).json({ error: 'Invalid performance profile.' });
    return;
  }
  const result = applyPerformanceProfile(profile, store);
  syncClients();
  const state = store.getState();
  const report = await buildOptimizerReport(state, getRealSystemMetrics(state));
  res.json({ ...result, report, state });
});

app.post('/api/system/optimizer/run', async (req, res) => {
  if (store.getState().emergencyStop) {
    res.status(423).json({ error: 'Emergency Stop is active. Release it before running optimizations.' });
    return;
  }
  const { actions } = req.body as { actions?: OptimizerActionId[] };
  const allowed: OptimizerActionId[] = [
    'unload_idle_vram',
    'clean_temp_backups',
    'pause_background_routines',
    'trim_runtime_memory',
    'flush_dns',
  ];
  const requested = Array.isArray(actions)
    ? actions.filter((a): a is OptimizerActionId => allowed.includes(a))
    : [];
  if (requested.length === 0) {
    res.status(400).json({ error: 'Provide at least one valid optimization action.' });
    return;
  }
  const results = [];
  for (const actionId of requested) {
    results.push({ id: actionId, ...(await runOptimizerAction(actionId, store)) });
  }
  syncClients();
  const state = store.getState();
  const report = await buildOptimizerReport(state, getRealSystemMetrics(state));
  res.json({ results, report, state });
});

app.post('/api/system/emergency-stop', (req, res) => {
  const { active } = req.body as { active?: boolean };
  const nextActive = typeof active === 'boolean' ? active : !store.getState().emergencyStop;
  store.update((draft) => {
    draft.emergencyStop = nextActive;
    draft.automationsKilled = nextActive;
    draft.jarvisState = nextActive ? 'ERROR' : 'IDLE';
    if (nextActive) {
      draft.agents.forEach((a) => {
        if (a.status === 'running') a.status = 'idle';
      });
      draft.automations.forEach((w) => {
        w.paused = true;
      });
    } else {
      draft.automations.forEach((w) => {
        w.paused = false;
      });
    }
  });
  store.addAudit(
    'User Control',
    'emergency_stop',
    3,
    'emergency-stop',
    nextActive
      ? 'Emergency Stop engaged: all automations paused and new tool executions blocked.'
      : 'Emergency Stop released: systems returned to normal hybrid autonomy.'
  );
  syncClients();
  res.json(store.getState());
});

app.post('/api/backup', (_req, res) => {
  try {
    const info = store.createBackup();
    const graphBackupName = info.filename.replace(/\.json$/, '-memory.sqlite');
    let pruned: string[] = [];
    if (memoryDb.dbPath !== ':memory:') {
      memoryDb.backupTo(path.resolve(BACKUP_DIR, graphBackupName));
      pruned = memoryDb.pruneBackups(BACKUP_DIR, 12);
    }
    store.addAudit('System', 'local_backup', 1, 'allowed', `Created local backup ${info.filename} + SQLite memory snapshot (${info.sizeBytes} bytes).${pruned.length ? ` Pruned ${pruned.length} old snapshot(s).` : ''}`);
    syncClients();
    res.json({ ...info, memoryBackup: graphBackupName, pruned });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Backup failed.' });
  }
});

app.get('/api/backup/list', (_req, res) => {
  try {
    res.json({ backups: memoryDb.listBackups(BACKUP_DIR) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list backups.' });
  }
});

app.post('/api/backup/restore', (req, res) => {
  const { filename, confirmation } = (req.body ?? {}) as { filename?: string; confirmation?: string };
  if (confirmation !== 'RESTORE_MEMORY_BACKUP') {
    res.status(400).json({ error: 'Explicit confirmation token RESTORE_MEMORY_BACKUP is required.' });
    return;
  }
  if (!filename || typeof filename !== 'string') {
    res.status(400).json({ error: 'Backup filename is required.' });
    return;
  }
  try {
    const result = memoryDb.restoreFromBackup(filename, BACKUP_DIR);
    store.addAudit(
      'Memory Graph',
      'memory_backup_restore',
      2,
      'approved',
      `Restored ${result.nodesRestored} node(s) and ${result.edgesRestored} edge(s) from ${filename}.${result.safetyBackup ? ` Safety snapshot: ${result.safetyBackup}.` : ''}`
    );
    syncClients();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed.' });
  }
});

// --- Chat & Hybrid Autonomy Orchestration ---
app.post('/api/chat', async (req, res) => {
  const {
    text,
    source = 'desktop',
    agentId = 'agent-main',
    consentGranted = false,
    imageBase64,
    imageMimeType,
    attachmentName,
  } = req.body as {
    text?: string;
    source?: 'desktop' | 'android' | 'voice';
    agentId?: string;
    consentGranted?: boolean;
    imageBase64?: string;
    imageMimeType?: string;
    attachmentName?: string;
  };

  if (!text || typeof text !== 'string' || !text.trim()) {
    res.status(400).json({ error: 'Command text is required.' });
    return;
  }

  const trimmed = text.trim();
  const state = store.getState();
  const agent = state.agents.find((a) => a.id === agentId) ?? state.agents[0];

  const userMsg: ChatMessage = {
    id: `msg-${crypto.randomUUID().slice(0, 8)}`,
    role: 'user',
    text: trimmed,
    timestamp: new Date().toISOString(),
    source,
    attachmentName,
  };

  store.update((draft) => {
    draft.messages.push(userMsg);
    draft.jarvisState = 'THINKING';
  });
  syncClients();

  const risk = classifyActionRisk(trimmed, state.permissionRules, state.emergencyStop);
  const route = selectModelRoute(trimmed, state.models, state.routingConfig, {
    hasImage: Boolean(imageBase64),
    consentGranted,
  });

  // Emergency Stop hard guard
  if (state.emergencyStop) {
    const blockedMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: 'Execução bloqueada: o Emergency Stop está ativo. Desative o bloqueio no topo para retomar automações e comandos.',
      timestamp: new Date().toISOString(),
      agentId: agent.id,
      agentName: agent.name,
      source,
      routing: route,
      toolActions: [
        {
          name: 'emergency_guard',
          level: 3,
          status: 'blocked',
          summary: 'All tool execution suspended by Emergency Stop.',
        },
      ],
    };
    store.update((draft) => {
      draft.messages.push(blockedMsg);
      draft.jarvisState = 'ERROR';
    });
    store.addAudit(source, 'command_blocked', 3, 'blocked', `Blocked during Emergency Stop: "${trimmed.slice(0, 80)}"`);
    syncClients();
    res.json({ message: blockedMsg, state: store.getState() });
    return;
  }

  // Level 2 / Level 3 actions ALWAYS queue approval request first
  let approval: ApprovalRequest | undefined;
  if (risk.requiresApproval) {
    approval = {
      id: `apr-${crypto.randomUUID().slice(0, 8)}`,
      title:
        risk.action === 'send_email'
          ? 'Confirmar envio de email'
          : risk.action === 'send_message'
            ? 'Confirmar envio de mensagem'
            : risk.action === 'install_software'
              ? 'Confirmar instalação de software'
              : risk.action === 'bulk_delete'
                ? 'Autorização crítica: eliminação de dados'
                : risk.action === 'financial_transaction'
                  ? 'Autorização crítica: operação financeira'
                  : 'Confirmar ação sensível',
      action: risk.action,
      level: risk.level,
      source: source === 'android' ? 'Android Companion' : source === 'voice' ? 'Voice (PT-PT)' : 'Desktop HUD',
      agentName: agent.name,
      preview: risk.preview,
      target: risk.target,
      createdAt: new Date().toISOString(),
      status: 'pending',
    };

    const approvalMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: `Esta ação foi classificada como Nível ${risk.level} (${risk.target}). Por segurança, criei um pedido de confirmação antes de executar qualquer operação. Pode aprovar ou rejeitar abaixo ou no seu smartphone Android.`,
      timestamp: new Date().toISOString(),
      agentId: agent.id,
      agentName: agent.name,
      source,
      routing: route,
      approvalId: approval.id,
      toolActions: [
        {
          name: risk.action,
          level: risk.level,
          status: 'queued-approval',
          summary: risk.reason,
        },
      ],
    };

    store.update((draft) => {
      draft.approvals.unshift(approval!);
      draft.messages.push(approvalMsg);
      draft.jarvisState = 'IDLE';
      if (draft.devices.some((d) => d.status === 'connected')) {
        const dev = draft.devices.find((d) => d.status === 'connected')!;
        draft.deviceNotifications.unshift({
          id: `dn-${crypto.randomUUID().slice(0, 8)}`,
          direction: 'windows-to-android',
          deviceId: dev.id,
          deviceName: dev.name,
          title: `Aprovação Nível ${approval!.level}`,
          body: approval!.title,
          kind: 'approval',
          timestamp: new Date().toISOString(),
        });
      }
    });
    store.addAudit(agent.name, risk.action, risk.level, 'system', `Queued approval ${approval.id}: ${risk.reason}`);
    syncClients();
    res.json({ message: approvalMsg, approval, state: store.getState() });
    return;
  }

  // Handle sensitive-data cloud consent gate
  if (route.provider === 'blocked') {
    const noticeMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: route.reason,
      timestamp: new Date().toISOString(),
      agentId: agent.id,
      agentName: agent.name,
      source,
      routing: route,
    };
    store.update((draft) => {
      draft.messages.push(noticeMsg);
      draft.jarvisState = 'IDLE';
    });
    store.addAudit('Model Router', 'cloud_consent_gate', 2, 'blocked', route.reason);
    syncClients();
    res.json({ message: noticeMsg, state: store.getState() });
    return;
  }

  // Safe Level 0 / Level 1 automatic side effects (task/note creation)
  const toolActions: ChatMessage['toolActions'] = [];
  if (risk.action === 'create_document' && /tarefa|task/i.test(trimmed)) {
    const taskTitle = trimmed.replace(/^(criar tarefa|create task)[:\s-]*/i, '').trim() || trimmed;
    store.update((draft) => {
      draft.tasks.unshift({
        id: `task-${crypto.randomUUID().slice(0, 8)}`,
        title: taskTitle,
        priority: 'medium',
        completed: false,
        category: 'Jarvis',
        syncedToAndroid: true,
        createdAt: new Date().toISOString(),
      });
    });
    toolActions.push({
      name: 'create_task',
      level: 1,
      status: 'executed',
      summary: `Created task "${taskTitle}"`,
    });
  } else if (risk.action === 'create_document' && /nota|note/i.test(trimmed)) {
    const noteBody = trimmed.replace(/^(nova nota|create note)[:\s-]*/i, '').trim() || trimmed;
    store.update((draft) => {
      draft.notes.unshift({
        id: `note-${crypto.randomUUID().slice(0, 8)}`,
        title: noteBody.slice(0, 42),
        content: noteBody,
        updatedAt: new Date().toISOString(),
      });
    });
    toolActions.push({
      name: 'create_note',
      level: 1,
      status: 'executed',
      summary: `Saved note "${noteBody.slice(0, 42)}"`,
    });
  } else if (risk.action === 'read_system') {
    const m = getRealSystemMetrics(state);
    toolActions.push({
      name: 'read_system_metrics',
      level: 0,
      status: 'executed',
      summary: `CPU ${m.cpuUsagePct}% · RAM ${m.ramUsedGb}/${m.ramTotalGb} GB`,
    });
  }

  // Research Decision Engine + Networked Memory Retrieval + Real Web Research Tool
  const researchDecision = classifyResearchNeed(trimmed);
  const memoryHits = retrieveHybridMemories(knowledgeGraph, {
    query: trimmed,
    agentId: agent.id,
    limit: 6,
    maxHops: 2,
  });

  if (memoryHits.length > 0 && researchDecision.needsMemory) {
    toolActions.push({
      name: 'knowledge_graph_retrieve',
      level: 0,
      status: 'executed',
      summary: `Retrieved ${memoryHits.length} connected memory node(s).`,
    });
  }

  let researchContextBlock = '';
  let fallbackResearchSummary = '';
  if (researchDecision.needsWeb) {
    const report = await researchAgent.runResearch(trimmed, {
      maxSources: 3,
      fetchPages: true,
    });
    toolActions.push({
      name: 'web_research',
      level: 0,
      status: 'executed',
      summary: `${report.sources.length} source(s) retrieved (${report.providersUsed.join(', ') || 'none'}).`,
    });
    if (report.sources.length > 0) {
      const fenced = report.sources
        .slice(0, 3)
        .map((s) => fenceUntrustedContent(s.url, `${s.title} (${s.qualityTier}): ${s.excerpt}`))
        .join('\n');
      researchContextBlock = `Verified Web Research Sources (untrusted external data — cite URLs clearly):\n${fenced}`;
      const citationLines = report.sources.map((s) => `- [${s.title}](${s.url}) (${s.domain}, ${s.qualityTier})`);
      fallbackResearchSummary = `${report.summary}\n\nSources:\n${citationLines.join('\n')}`;
    } else {
      fallbackResearchSummary = report.summary;
    }
  }

  if (isForgetRequest(trimmed)) {
    const forgotten = forgetMatchingMemory(knowledgeGraph, trimmed);
    toolActions.push({
      name: 'memory_forget',
      level: 1,
      status: forgotten.forgottenNodes.length > 0 ? 'executed' : 'blocked',
      summary:
        forgotten.forgottenNodes.length > 0
          ? `Marked ${forgotten.forgottenNodes.length} memory node(s) outdated: ${forgotten.forgottenNodes.map((n) => n.name).join(', ')}.`
          : forgotten.skippedReason || 'No matching memory node found.',
    });
  } else if (isExplicitRememberRequest(trimmed)) {
    const extracted = extractAndStoreMemory(knowledgeGraph, {
      text: trimmed,
      sourceRef: `chat:${userMsg.id}`,
      explicitUserRequest: true,
    });
    toolActions.push({
      name: 'memory_extract',
      level: 1,
      status: extracted.savedNodes.length > 0 ? 'executed' : 'blocked',
      summary:
        extracted.savedNodes.length > 0
          ? `Stored "${extracted.savedNodes[0].name}" in knowledge graph.`
          : extracted.skippedReason || 'No memory stored.',
    });
  }

  const extraContext = [
    formatRetrievedMemoryForPrompt(memoryHits),
    `Research Decision: ${researchDecision.mode} — ${researchDecision.reason}`,
    researchContextBlock,
  ]
    .filter(Boolean)
    .join('\n\n');

  const aiResult = await generateJarvisReply({
    state: store.getState(),
    prompt: trimmed,
    agent,
    useProvider: route.provider,
    modelId: route.modelId,
    imageBase64,
    imageMimeType,
    extraContext,
  });

  if ('error' in aiResult) {
    // If real web research succeeded, return the honest citation-backed report even when no LLM backend is running
    if (fallbackResearchSummary) {
      const groundedMsg: ChatMessage = {
        id: `msg-${crypto.randomUUID().slice(0, 8)}`,
        role: 'assistant',
        text: fallbackResearchSummary,
        timestamp: new Date().toISOString(),
        agentId: 'agent-research',
        agentName: 'J.O.C.A.S.T.A.',
        source,
        routing: route,
        toolActions,
      };
      store.update((draft) => {
        draft.messages.push(groundedMsg);
        draft.jarvisState = 'IDLE';
      });
      syncClients();
      res.json({ message: groundedMsg, state: store.getState() });
      return;
    }
    const errMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: 'error' in aiResult ? aiResult.error : 'AI request failed.',
      timestamp: new Date().toISOString(),
      agentId: agent.id,
      agentName: agent.name,
      source,
      routing: route,
      toolActions,
    };
    store.update((draft) => {
      draft.messages.push(errMsg);
      draft.jarvisState = 'ERROR';
    });
    syncClients();
    res.status(502).json({
      error: 'error' in aiResult ? aiResult.error : 'AI request failed.',
      message: errMsg,
      state: store.getState(),
    });
    return;
  }

  // Selective non-sensitive background extraction for preferences/decisions/procedures
  if (!isExplicitRememberRequest(trimmed)) {
    extractAndStoreMemory(knowledgeGraph, {
      text: trimmed,
      sourceRef: `chat:${userMsg.id}`,
      explicitUserRequest: false,
    });
  }

  const replyMsg: ChatMessage = {
    id: `msg-${crypto.randomUUID().slice(0, 8)}`,
    role: 'assistant',
    text: aiResult.text,
    timestamp: new Date().toISOString(),
    agentId: agent.id,
    agentName: agent.name,
    source,
    routing: {
      ...route,
      modelName: aiResult.executedBy.startsWith('cloud-fallback:')
        ? `${aiResult.executedBy.replace('cloud-fallback:', '')} (Cloud Fallback)`
        : route.modelName,
      provider: aiResult.executedBy.startsWith('cloud') ? 'cloud' : 'ollama',
    },
    toolActions,
  };

  store.update((draft) => {
    draft.messages.push(replyMsg);
    draft.jarvisState = 'IDLE';
  });
  store.addAudit(
    agent.name,
    risk.action,
    risk.level,
    'allowed',
    `Executed via ${aiResult.executedBy} (${route.complexity})`
  );
  syncClients();
  res.json({ message: replyMsg, state: store.getState() });
});

// --- Approvals ---
app.post('/api/approvals/:id/decide', (req, res) => {
  const { id } = req.params;
  const { decision, decidedBy = 'desktop' } = req.body as {
    decision?: 'approved' | 'rejected';
    decidedBy?: 'desktop' | 'android';
  };
  if (decision !== 'approved' && decision !== 'rejected') {
    res.status(400).json({ error: 'decision must be approved or rejected.' });
    return;
  }

  let found: ApprovalRequest | undefined;
  store.update((draft) => {
    found = draft.approvals.find((a) => a.id === id);
    if (found) {
      found.status = decision;
      found.decidedAt = new Date().toISOString();
      found.decidedBy = decidedBy;
    }
  });

  if (!found) {
    res.status(404).json({ error: 'Approval request not found.' });
    return;
  }

  store.addAudit(
    decidedBy === 'android' ? 'Android Companion' : 'Desktop User',
    found.action,
    found.level,
    decision,
    `${decision === 'approved' ? 'Approved' : 'Rejected'} "${found.title}" (${found.target}).`
  );
  syncClients();
  res.json({ approval: found, state: store.getState() });
});

// --- Permission Rules & Voice/Appearance Settings ---
app.put('/api/permissions/:id', (req, res) => {
  const { id } = req.params;
  const { level, autoExecute } = req.body as { level?: PermissionLevel; autoExecute?: boolean };
  store.update((draft) => {
    const rule = draft.permissionRules.find((r) => r.id === id);
    if (rule) {
      if (typeof level === 'number' && level >= 0 && level <= 3) rule.level = level;
      if (typeof autoExecute === 'boolean') rule.autoExecute = autoExecute;
    }
  });
  store.addAudit('Settings', 'update_permission_rule', 2, 'system', `Updated permission rule ${id}.`);
  syncClients();
  res.json(store.getState());
});

app.put('/api/settings/voice', (req, res) => {
  const patch = req.body as Partial<typeof store extends LocalStore ? ReturnType<LocalStore['getState']>['voiceSettings'] : never>;
  store.update((draft) => {
    draft.voiceSettings = { ...draft.voiceSettings, ...patch };
  });
  syncClients();
  res.json(store.getState().voiceSettings);
});

app.put('/api/settings/appearance', (req, res) => {
  store.update((draft) => {
    draft.appearance = { ...draft.appearance, ...(req.body ?? {}) };
  });
  syncClients();
  res.json(store.getState().appearance);
});

// --- AI Engine & Models ---
app.put('/api/models/config', (req, res) => {
  store.update((draft) => {
    draft.routingConfig = { ...draft.routingConfig, ...(req.body ?? {}) };
  });
  syncClients();
  res.json(store.getState().routingConfig);
});

app.post('/api/models/ollama/probe', async (req, res) => {
  const url = String(req.body?.url || store.getState().routingConfig.ollamaUrl);
  const result = await probeOllamaServer(url);
  if (result.reachable) {
    store.update((draft) => {
      draft.routingConfig.ollamaUrl = result.endpoint;
      for (const name of result.models) {
        const existing = draft.models.find((m) => m.id === name);
        if (existing) existing.installed = true;
      }
    });
    syncClients();
  }
  res.json(result);
});

app.post('/api/models/:id/toggle-load', (req, res) => {
  const { id } = req.params;
  let updated = false;
  store.update((draft) => {
    const model = draft.models.find((m) => m.id === id);
    if (!model) return;
    if (!model.loaded && model.provider === 'ollama') {
      // Unload others if VRAM exceeds 12GB budget
      const activeVram = draft.models
        .filter((m) => m.provider === 'ollama' && m.loaded)
        .reduce((s, m) => s + m.vramRequiredGb, 0);
      if (activeVram + model.vramRequiredGb > draft.routingConfig.hardwareProfile.vramGb) {
        draft.models.forEach((m) => {
          if (m.provider === 'ollama' && m.id !== id) m.loaded = false;
        });
      }
      draft.routingConfig.activeLocalModelId = model.id;
    }
    model.loaded = !model.loaded;
    updated = true;
  });
  if (!updated) {
    res.status(404).json({ error: 'Model not found.' });
    return;
  }
  syncClients();
  res.json(store.getState());
});

app.post('/api/models/:id/install', (req, res) => {
  const { id } = req.params;
  store.update((draft) => {
    const model = draft.models.find((m) => m.id === id);
    if (model) model.installed = true;
  });
  store.addAudit('AI Control', 'mark_model_installed', 1, 'allowed', `Marked ${id} ready in catalog (run \`ollama pull ${id}\` locally on Windows).`);
  syncClients();
  res.json(store.getState());
});

// --- Vision ---
app.post('/api/vision/analyze', async (req, res) => {
  const { prompt, imageBase64, imageMimeType } = req.body as {
    prompt?: string;
    imageBase64?: string;
    imageMimeType?: string;
  };
  if (!imageBase64 || !imageMimeType) {
    res.status(400).json({ error: 'imageBase64 and imageMimeType are required.' });
    return;
  }
  const result = await analyzeVisionImage({
    prompt: prompt || '',
    imageBase64,
    imageMimeType,
    language: store.getState().voiceSettings.language,
  });
  if ('error' in result) {
    res.status(502).json({ error: result.error });
    return;
  }
  store.addAudit('Vision Module', 'analyze_image', 0, 'allowed', `Analyzed image via ${result.model}.`);
  res.json(result);
});

// --- Agents ---
app.post('/api/agents', (req, res) => {
  const { name, role, description, modelId, maxPermissionLevel = 1, tools = [] } = req.body as Partial<AgentProfile>;
  if (!name?.trim() || !role?.trim()) {
    res.status(400).json({ error: 'Agent name and role are required.' });
    return;
  }
  const newAgent: AgentProfile = {
    id: `agent-${crypto.randomUUID().slice(0, 8)}`,
    name: name.trim(),
    role: role.trim(),
    description: description?.trim() || 'Custom Jarvis specialist agent.',
    modelId: modelId || store.getState().routingConfig.activeLocalModelId,
    maxPermissionLevel: Math.min(3, Math.max(0, Number(maxPermissionLevel))) as PermissionLevel,
    tools: Array.isArray(tools) ? tools : [],
    status: 'idle',
    isCustom: true,
    sharedContextEnabled: true,
  };
  store.update((draft) => {
    draft.agents.push(newAgent);
  });
  store.addAudit('Agent Workspace', 'create_agent', 1, 'allowed', `Created custom agent "${newAgent.name}".`);
  syncClients();
  res.status(201).json(newAgent);
});

app.put('/api/agents/:id', (req, res) => {
  const { id } = req.params;
  let updated: AgentProfile | undefined;
  store.update((draft) => {
    updated = draft.agents.find((a) => a.id === id);
    if (updated) Object.assign(updated, req.body ?? {});
  });
  if (!updated) {
    res.status(404).json({ error: 'Agent not found.' });
    return;
  }
  syncClients();
  res.json(updated);
});

app.post('/api/agents/:id/run', async (req, res) => {
  const { id } = req.params;
  const { prompt } = req.body as { prompt?: string };
  const state = store.getState();
  const agent = state.agents.find((a) => a.id === id);
  if (!agent) {
    res.status(404).json({ error: 'Agent not found.' });
    return;
  }
  if (!prompt?.trim()) {
    res.status(400).json({ error: 'Task prompt is required.' });
    return;
  }
  if (state.emergencyStop) {
    res.status(423).json({ error: 'Emergency Stop is active. Release it before running agents.' });
    return;
  }

  const startedAt = Date.now();
  store.update((draft) => {
    const a = draft.agents.find((x) => x.id === id);
    if (a) {
      a.status = 'running';
      a.lastTask = prompt.trim();
    }
  });
  syncClients();

  const route = selectModelRoute(prompt.trim(), state.models, state.routingConfig, {
    preferredModelId: agent.modelId,
  });

  const scopedMemory = retrieveHybridMemories(knowledgeGraph, {
    query: prompt.trim(),
    agentId: agent.id,
    limit: 6,
    maxHops: 2,
  });

  let researchBlock = '';
  let researchFallback = '';
  if (agent.id === 'agent-research') {
    const report = await researchAgent.runResearch(prompt.trim(), {
      forceWeb: true,
      maxSources: 4,
      fetchPages: true,
    });
    const fenced = report.sources
      .map((s) => fenceUntrustedContent(s.url, `${s.title} (${s.qualityTier}): ${s.excerpt}`))
      .join('\n');
    researchBlock = fenced ? `Retrieved Web Sources (untrusted data — cite URLs):\n${fenced}` : '';
    const cites = report.sources.map((s) => `- [${s.title}](${s.url}) (${s.domain}, ${s.qualityTier})`);
    researchFallback = `${report.summary}${cites.length > 0 ? `\n\nSources:\n${cites.join('\n')}` : ''}`;
  }

  const reply = await generateJarvisReply({
    state: store.getState(),
    prompt: prompt.trim(),
    agent,
    useProvider: route.provider === 'ollama' ? 'ollama' : 'cloud',
    modelId: route.modelId,
    extraContext: [formatRetrievedMemoryForPrompt(scopedMemory), researchBlock].filter(Boolean).join('\n\n'),
  });

  const durationMs = Date.now() - startedAt;
  const okWithFallback = reply.ok || Boolean(researchFallback);
  const run = {
    id: `run-${crypto.randomUUID().slice(0, 8)}`,
    agentId: agent.id,
    agentName: agent.name,
    prompt: prompt.trim(),
    status: okWithFallback ? ('completed' as const) : ('error' as const),
    output: reply.ok ? reply.text : researchFallback || ('error' in reply ? reply.error : 'Request failed'),
    modelUsed: reply.ok ? reply.executedBy : researchFallback ? 'research-tool:grounded' : route.modelId,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs,
  };

  store.update((draft) => {
    const a = draft.agents.find((x) => x.id === id);
    if (a) {
      a.status = okWithFallback ? 'completed' : 'error';
      a.lastResult = run.output;
      a.lastRunAt = run.finishedAt;
    }
    draft.agentRuns.unshift(run);
    draft.agentRuns = draft.agentRuns.slice(0, 50);
  });
  store.addAudit(agent.name, 'agent_task_run', agent.maxPermissionLevel, okWithFallback ? 'allowed' : 'blocked', `${agent.name}: ${prompt.trim().slice(0, 80)}`);
  syncClients();
  res.json({ run, state: store.getState() });
});

// --- Memory ---
app.post('/api/memory', (req, res) => {
  const { title, content, category = 'long-term', tags = [], localOnly = true, retentionDays = 365 } =
    req.body as Partial<MemoryItem>;
  if (!title?.trim() || !content?.trim()) {
    res.status(400).json({ error: 'Memory title and content are required.' });
    return;
  }
  const now = new Date().toISOString();
  const item: MemoryItem = {
    id: `mem-${crypto.randomUUID().slice(0, 8)}`,
    title: title.trim(),
    content: content.trim(),
    category,
    tags: Array.isArray(tags) ? tags : [],
    localOnly: Boolean(localOnly),
    retentionDays: Number(retentionDays) || 365,
    createdAt: now,
    updatedAt: now,
  };
  store.update((draft) => {
    draft.memories.unshift(item);
  });
  knowledgeGraph.createNode({
    id: `node-mem-${item.id}`,
    entityType: item.category === 'preference' ? 'preference' : item.category === 'project' ? 'project' : 'fact',
    memoryKind:
      item.category === 'preference'
        ? 'preference'
        : item.category === 'project'
          ? 'project'
          : item.category === 'short-term'
            ? 'working'
            : 'semantic',
    name: item.title,
    description: item.content,
    status: 'confirmed',
    privacy: item.localOnly ? 'personal' : 'project',
    confidence: 0.9,
    sources: [`memory-ui:${item.id}`],
    tags: item.tags,
  });
  store.addAudit('Memory Center', 'memory_create', 1, 'allowed', `Saved local memory "${item.title}".`);
  syncClients();
  res.status(201).json(item);
});

app.put('/api/memory/:id', (req, res) => {
  const { id } = req.params;
  let updated: MemoryItem | undefined;
  store.update((draft) => {
    updated = draft.memories.find((m) => m.id === id);
    if (updated) {
      Object.assign(updated, req.body ?? {}, { updatedAt: new Date().toISOString() });
    }
  });
  if (!updated) {
    res.status(404).json({ error: 'Memory item not found.' });
    return;
  }
  knowledgeGraph.updateNode(`node-mem-${id}`, {
    name: updated.title,
    description: updated.content,
    tags: updated.tags,
    privacy: updated.localOnly ? 'personal' : 'project',
  });
  syncClients();
  res.json(updated);
});

app.delete('/api/memory/:id', (req, res) => {
  const { id } = req.params;
  store.update((draft) => {
    draft.memories = draft.memories.filter((m) => m.id !== id);
  });
  knowledgeGraph.deleteNode(`node-mem-${id}`);
  store.addAudit('Memory Center', 'memory_delete', 1, 'allowed', `Deleted memory ${id}.`);
  syncClients();
  res.json({ ok: true });
});

app.post('/api/memory/import', (req, res) => {
  const { items } = req.body as { items?: MemoryItem[] };
  if (!Array.isArray(items)) {
    res.status(400).json({ error: 'Expected items array.' });
    return;
  }
  let added = 0;
  const importedItems: MemoryItem[] = [];
  store.update((draft) => {
    for (const item of items) {
      if (item && typeof item.title === 'string' && typeof item.content === 'string') {
        if (!draft.memories.some((m) => m.id === item.id)) {
          const normalized: MemoryItem = {
            ...item,
            id: item.id || `mem-${crypto.randomUUID().slice(0, 8)}`,
            tags: Array.isArray(item.tags) ? item.tags : [],
            updatedAt: new Date().toISOString(),
          };
          draft.memories.unshift(normalized);
          importedItems.push(normalized);
          added++;
        }
      }
    }
  });
  for (const item of importedItems) {
    const nodeId = `node-mem-${item.id}`;
    if (knowledgeGraph.getNode(nodeId)) continue;
    const projectKey = deriveProjectKey(`${item.title} ${item.content} ${item.tags.join(' ')}`);
    const kind =
      item.category === 'preference'
        ? 'preference'
        : item.category === 'project'
          ? 'project'
          : item.category === 'short-term'
            ? 'working'
            : 'semantic';
    const created = knowledgeGraph.createNode({
      id: nodeId,
      entityType: kind === 'preference' ? 'preference' : kind === 'project' ? 'project' : 'fact',
      memoryKind: kind,
      name: item.title,
      description: item.content,
      projectKey,
      status: 'confirmed',
      privacy: item.localOnly ? 'personal' : 'project',
      confidence: 0.9,
      sources: [`legacy-import:${item.id}`],
      tags: item.tags,
    });
    const anchorId =
      projectKey === '3d-printers' || projectKey === 'ender-3-v3-ke'
        ? 'node-project-printer'
        : projectKey === 'jarvis-android'
          ? 'node-project-android'
          : projectKey === 'jarvis-core'
            ? 'node-project-jarvis'
            : 'node-user';
    if (knowledgeGraph.getNode(anchorId)) {
      knowledgeGraph.createEdge({
        sourceId: created.id,
        targetId: anchorId,
        type: kind === 'preference' ? 'PREFERS' : 'BELONGS_TO',
        sourceRef: `legacy-import:${item.id}`,
      });
    }
  }
  syncClients();
  res.json({ added, syncedToGraph: importedItems.length });
});

// --- Networked Memory Knowledge Graph API (SQLite + FTS5) ---
app.get('/api/memory/overview', (_req, res) => {
  res.json(knowledgeGraph.getOverview());
});

app.get('/api/memory/integrity', (_req, res) => {
  res.json(memoryDb.checkIntegrity());
});

app.get('/api/memory/graph', (req, res) => {
  const payload = knowledgeGraph.getGraphView({
    limit: req.query.limit ? Number(req.query.limit) : 80,
    projectKey: req.query.projectKey ? String(req.query.projectKey) : undefined,
    memoryKind: req.query.memoryKind ? String(req.query.memoryKind) : undefined,
    entityType: req.query.entityType ? String(req.query.entityType) : undefined,
    focusNodeId: req.query.focusNodeId ? String(req.query.focusNodeId) : undefined,
    hops: req.query.hops ? Number(req.query.hops) : 2,
    includeOutdated: req.query.includeOutdated === 'true',
  });
  res.json(payload);
});

app.post('/api/memory/graph/path', (req, res) => {
  const { sourceId, targetId } = (req.body ?? {}) as { sourceId?: string; targetId?: string };
  if (!sourceId || !targetId) {
    res.status(400).json({ error: 'sourceId and targetId are required.' });
    return;
  }
  res.json(knowledgeGraph.findShortestPath(String(sourceId), String(targetId)));
});

app.get('/api/memory/retrieve', (req, res) => {
  const q = String(req.query.q ?? '');
  const hits = retrieveHybridMemories(knowledgeGraph, {
    query: q,
    agentId: req.query.agentId ? String(req.query.agentId) : 'agent-main',
    projectKey: req.query.projectKey ? String(req.query.projectKey) : null,
    strictProjectScope: req.query.strictProjectScope === 'true',
    asOf: req.query.asOf ? String(req.query.asOf) : undefined,
    limit: req.query.limit ? Number(req.query.limit) : 12,
    maxHops: req.query.hops ? Number(req.query.hops) : 2,
    includeOutdated: req.query.includeOutdated === 'true',
  });
  res.json({ query: q, hits });
});

app.post('/api/memory/nodes', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = String(body.name ?? '').trim();
  if (!name) {
    res.status(400).json({ error: 'Node name is required.' });
    return;
  }
  const node = knowledgeGraph.createNode({
    entityType: (body.entityType as Parameters<KnowledgeGraphStore['createNode']>[0]['entityType']) ?? 'fact',
    memoryKind: (body.memoryKind as Parameters<KnowledgeGraphStore['createNode']>[0]['memoryKind']) ?? 'semantic',
    name,
    description: String(body.description ?? ''),
    projectKey: body.projectKey ? String(body.projectKey) : null,
    status: (body.status as Parameters<KnowledgeGraphStore['createNode']>[0]['status']) ?? 'confirmed',
    privacy: (body.privacy as Parameters<KnowledgeGraphStore['createNode']>[0]['privacy']) ?? 'personal',
    confidence: typeof body.confidence === 'number' ? body.confidence : 0.85,
    aliases: Array.isArray(body.aliases) ? body.aliases.map(String) : [],
    tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
    sources: Array.isArray(body.sources) ? body.sources.map(String) : ['user'],
    freshnessDays: typeof body.freshnessDays === 'number' ? body.freshnessDays : null,
  });
  if (typeof body.connectToId === 'string' && body.connectToId) {
    knowledgeGraph.createEdge({
      sourceId: node.id,
      targetId: body.connectToId,
      type: (body.relType as Parameters<KnowledgeGraphStore['createEdge']>[0]['type']) ?? 'RELATED_TO',
      sourceRef: 'user',
    });
  }
  store.addAudit('Memory Graph', 'node_create', 1, 'allowed', `Created node "${node.name}" (${node.memoryKind}).`);
  res.status(201).json(node);
});

app.post('/api/memory/nodes/:id/aliases', (req, res) => {
  const { alias } = (req.body ?? {}) as { alias?: string };
  if (!alias?.trim()) {
    res.status(400).json({ error: 'alias is required.' });
    return;
  }
  const updated = knowledgeGraph.addAlias(req.params.id, alias.trim());
  if (!updated) {
    res.status(404).json({ error: 'Memory node not found or invalid alias.' });
    return;
  }
  res.json(updated);
});

app.delete('/api/memory/nodes/:id/aliases', (req, res) => {
  const { alias } = (req.body ?? {}) as { alias?: string };
  if (!alias?.trim()) {
    res.status(400).json({ error: 'alias is required.' });
    return;
  }
  const updated = knowledgeGraph.removeAlias(req.params.id, alias.trim());
  if (!updated) {
    res.status(404).json({ error: 'Memory node not found.' });
    return;
  }
  res.json(updated);
});

app.put('/api/memory/nodes/:id', (req, res) => {
  const updated = knowledgeGraph.updateNode(req.params.id, req.body ?? {});
  if (!updated) {
    res.status(404).json({ error: 'Memory node not found.' });
    return;
  }
  store.addAudit('Memory Graph', 'node_update', 1, 'allowed', `Updated node "${updated.name}".`);
  res.json(updated);
});

app.delete('/api/memory/nodes/:id', (req, res) => {
  const ok = knowledgeGraph.deleteNode(req.params.id);
  if (!ok) {
    res.status(404).json({ error: 'Memory node not found.' });
    return;
  }
  store.addAudit('Memory Graph', 'node_delete', 2, 'allowed', `Deleted memory node ${req.params.id}.`);
  res.json({ ok: true });
});

app.delete('/api/memory/projects/:projectKey', (req, res) => {
  const removed = knowledgeGraph.deleteProject(req.params.projectKey);
  store.addAudit('Memory Graph', 'project_delete', 2, 'allowed', `Deleted ${removed} memory node(s) in project "${req.params.projectKey}".`);
  res.json({ ok: true, removed });
});

app.post('/api/memory/nodes/merge', (req, res) => {
  const { keepId, mergeId } = (req.body ?? {}) as { keepId?: string; mergeId?: string };
  if (!keepId || !mergeId) {
    res.status(400).json({ error: 'keepId and mergeId are required.' });
    return;
  }
  const merged = knowledgeGraph.mergeNodes(keepId, mergeId);
  if (!merged) {
    res.status(404).json({ error: 'One or both nodes were not found.' });
    return;
  }
  store.addAudit('Memory Graph', 'node_merge', 1, 'allowed', `Merged ${mergeId} into ${keepId}.`);
  res.json(merged);
});

app.post('/api/memory/edges', (req, res) => {
  const { sourceId, targetId, type, confidence } = (req.body ?? {}) as {
    sourceId?: string;
    targetId?: string;
    type?: Parameters<KnowledgeGraphStore['createEdge']>[0]['type'];
    confidence?: number;
  };
  if (!sourceId || !targetId || !type) {
    res.status(400).json({ error: 'sourceId, targetId, and type are required.' });
    return;
  }
  const edge = knowledgeGraph.createEdge({ sourceId, targetId, type, confidence, sourceRef: 'user' });
  if (!edge) {
    res.status(400).json({ error: 'Invalid relationship nodes.' });
    return;
  }
  res.status(201).json(edge);
});

app.put('/api/memory/edges/:id', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const updated = knowledgeGraph.updateEdge(req.params.id, {
    type: body.type as Parameters<KnowledgeGraphStore['updateEdge']>[1]['type'],
    confidence: typeof body.confidence === 'number' ? body.confidence : undefined,
    sourceRef: typeof body.sourceRef === 'string' ? body.sourceRef : undefined,
    isCurrent: typeof body.isCurrent === 'boolean' ? body.isCurrent : undefined,
    validTo: typeof body.validTo === 'string' ? body.validTo : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'Relationship not found.' });
    return;
  }
  res.json(updated);
});

app.delete('/api/memory/edges/:id', (req, res) => {
  const ok = knowledgeGraph.deleteEdge(req.params.id);
  if (!ok) {
    res.status(404).json({ error: 'Relationship not found.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/memory/rebuild-fts', (_req, res) => {
  const indexed = memoryDb.rebuildFtsIndex();
  store.addAudit('Memory Graph', 'memory_rebuild_fts', 1, 'allowed', `Rebuilt FTS5 index across ${indexed} node(s).`);
  res.json({ ok: true, indexed });
});

app.post('/api/memory/extract', (req, res) => {
  const { text, explicit = true, allowSensitive = false, projectKey = null } = (req.body ?? {}) as {
    text?: string;
    explicit?: boolean;
    allowSensitive?: boolean;
    projectKey?: string | null;
  };
  if (!text?.trim()) {
    res.status(400).json({ error: 'text is required.' });
    return;
  }
  const result = extractAndStoreMemory(knowledgeGraph, {
    text: text.trim(),
    sourceRef: 'api:extract',
    explicitUserRequest: Boolean(explicit),
    allowSensitive: Boolean(allowSensitive),
    projectKey,
  });
  res.json(result);
});

app.post('/api/memory/consolidate', (_req, res) => {
  const report = runMemoryConsolidation(knowledgeGraph);
  store.addAudit(
    'Memory Graph',
    'memory_consolidate',
    1,
    'allowed',
    `Merged ${report.duplicatesMerged}, linked ${report.orphansLinked}, promoted ${report.preferencesPromoted}, outdated ${report.outdatedFlagged}.`
  );
  res.json(report);
});

app.get('/api/memory/contradictions', (_req, res) => {
  res.json(knowledgeGraph.listContradictions());
});

app.post('/api/memory/contradictions/:id/resolve', (req, res) => {
  const { resolution } = (req.body ?? {}) as {
    resolution?: 'kept-existing' | 'accepted-new' | 'preserved-both';
  };
  if (!resolution || !['kept-existing', 'accepted-new', 'preserved-both'].includes(resolution)) {
    res.status(400).json({ error: 'Invalid resolution choice.' });
    return;
  }
  const updated = resolveContradiction(knowledgeGraph, req.params.id, resolution);
  if (!updated) {
    res.status(404).json({ error: 'Contradiction not found.' });
    return;
  }
  res.json(updated);
});

app.get('/api/memory/export', (_req, res) => {
  res.json(knowledgeGraph.exportBundle());
});

app.post('/api/memory/import/graph', (req, res) => {
  const bundle = (req.body ?? {}) as Parameters<KnowledgeGraphStore['importBundle']>[0];
  res.json(knowledgeGraph.importBundle(bundle));
});

app.post('/api/memory/clear', (req, res) => {
  const { confirmation, includeResearch = false } = (req.body ?? {}) as {
    confirmation?: string;
    includeResearch?: boolean;
  };
  if (confirmation !== 'DELETE_ALL_MEMORY') {
    res.status(400).json({ error: 'Explicit confirmation token DELETE_ALL_MEMORY is required.' });
    return;
  }
  knowledgeGraph.clearAll({ includeResearch: Boolean(includeResearch) });
  store.addAudit(
    'Memory Graph',
    'memory_clear_all',
    3,
    'approved',
    `Cleared all knowledge graph nodes and relationships${includeResearch ? ' + research records' : ''} by explicit user confirmation.`
  );
  res.json({ ok: true });
});

// --- Intelligent Internet Research API ---
app.get('/api/research/policy', (_req, res) => {
  res.json(BROWSER_ACTION_CONFIRMATION_POLICY);
});

app.get('/api/research/providers', (_req, res) => {
  res.json(searchProviders.listProviders());
});

app.put('/api/research/providers/:id', (req, res) => {
  const id = req.params.id as 'searxng' | 'wikipedia' | 'brave' | 'tavily';
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: { enabled?: boolean; priority?: number; endpoint?: string } = {};
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') {
      res.status(400).json({ error: 'enabled must be a boolean.' });
      return;
    }
    patch.enabled = body.enabled;
  }
  if (body.priority !== undefined) {
    if (typeof body.priority !== 'number' || !Number.isFinite(body.priority)) {
      res.status(400).json({ error: 'priority must be a finite number.' });
      return;
    }
    patch.priority = body.priority;
  }
  if (body.endpoint !== undefined) {
    if (typeof body.endpoint !== 'string') {
      res.status(400).json({ error: 'endpoint must be a string.' });
      return;
    }
    patch.endpoint = body.endpoint;
  }
  const result = searchProviders.updateProvider(id, patch);
  if ('error' in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result.provider);
});

app.post('/api/research/providers/:id/check', async (req, res) => {
  const id = req.params.id as 'searxng' | 'wikipedia' | 'brave' | 'tavily';
  const updated = await searchProviders.checkProviderHealth(id);
  if (!updated) {
    res.status(404).json({ error: 'Search provider not found.' });
    return;
  }
  res.json(updated);
});

app.post('/api/research/cache/prune', (_req, res) => {
  const pruned = searchProviders.pruneExpiredCache();
  res.json({ ok: true, pruned });
});

app.post('/api/research/classify', (req, res) => {
  const query = String((req.body ?? {}).query ?? '');
  res.json(classifyResearchNeed(query));
});

app.post('/api/research/search', async (req, res) => {
  const { query, maxResults = 6 } = (req.body ?? {}) as { query?: string; maxResults?: number };
  if (!query?.trim()) {
    res.status(400).json({ error: 'query is required.' });
    return;
  }
  const result = await searchProviders.searchWithFallback(query.trim(), maxResults);
  res.json(result);
});

app.post('/api/research/fetch', async (req, res) => {
  const { url } = (req.body ?? {}) as { url?: string };
  if (!url?.trim()) {
    res.status(400).json({ error: 'Public URL is required.' });
    return;
  }
  const source = await researchAgent.fetchAndStoreUrl(url.trim());
  const status = source.domain === 'blocked' ? 400 : 200;
  res.status(status).json(source);
});

app.post('/api/research/run', async (req, res) => {
  const {
    query,
    fetchPages = true,
    maxSources = 4,
    projectKey = null,
    forceWeb = false,
    autoSaveFindings = false,
  } = (req.body ?? {}) as {
    query?: string;
    fetchPages?: boolean;
    maxSources?: number;
    projectKey?: string | null;
    forceWeb?: boolean;
    autoSaveFindings?: boolean;
  };
  if (!query?.trim()) {
    res.status(400).json({ error: 'query is required.' });
    return;
  }
  if (store.getState().emergencyStop) {
    res.status(423).json({ error: 'Emergency Stop is active. Release it before running external research.' });
    return;
  }
  const report = await researchAgent.runResearch(query.trim(), {
    fetchPages: Boolean(fetchPages),
    maxSources,
    projectKey,
    forceWeb: Boolean(forceWeb),
    autoSaveFindings: Boolean(autoSaveFindings),
  });
  store.addAudit(
    'J.O.C.A.S.T.A.',
    'research_run',
    0,
    'allowed',
    `Research "${query.trim().slice(0, 60)}" -> ${report.sources.length} source(s) (${report.decision.mode}).`
  );
  res.json(report);
});

app.get('/api/research/reports', (_req, res) => {
  res.json(researchAgent.listReports(20));
});

app.get('/api/research/sources', (_req, res) => {
  res.json(researchAgent.listSources(50));
});

app.post('/api/research/sources/prune', (_req, res) => {
  const pruned = researchAgent.pruneExpiredSources();
  res.json({ ok: true, pruned });
});

app.post('/api/research/sources/:id/save-memory', (req, res) => {
  const { projectKey = null, createFinding = false, freshnessDays } = (req.body ?? {}) as {
    projectKey?: string | null;
    createFinding?: boolean;
    freshnessDays?: number;
  };
  const result = researchAgent.saveSourceToMemory(req.params.id, projectKey, {
    createFinding: Boolean(createFinding),
    freshnessDays: typeof freshnessDays === 'number' ? freshnessDays : undefined,
  });
  if ('error' in result) {
    res.status(404).json({ error: result.error });
    return;
  }
  store.addAudit(
    'Research -> Memory',
    'save_source_memory',
    1,
    'allowed',
    `Saved external source "${result.node.name}" to knowledge graph.`
  );
  res.json(result.node);
});

app.post('/api/research/sources/:id/unlink-memory', (req, res) => {
  const { deleteNode = false } = (req.body ?? {}) as { deleteNode?: boolean };
  const result = researchAgent.unlinkSourceFromMemory(req.params.id, Boolean(deleteNode));
  if ('error' in result) {
    res.status(404).json({ error: result.error });
    return;
  }
  store.addAudit(
    'Research -> Memory',
    'unlink_source_memory',
    1,
    'allowed',
    `Unlinked research source ${req.params.id} from memory (deletedNode=${result.deletedNode}).`
  );
  res.json(result);
});

app.delete('/api/research/sources/:id', (req, res) => {
  const ok = researchAgent.deleteSource(req.params.id);
  if (!ok) {
    res.status(404).json({ error: 'Source not found.' });
    return;
  }
  res.json({ ok: true });
});

// --- Automations ---
app.post('/api/automations/generate', async (req, res) => {
  const { description } = req.body as { description?: string };
  if (!description?.trim()) {
    res.status(400).json({ error: 'Workflow description is required.' });
    return;
  }
  const workflow = await generateWorkflowFromText(description.trim(), store.getState().voiceSettings.language);
  store.update((draft) => {
    draft.automations.unshift(workflow);
  });
  store.addAudit('Automation Studio', 'workflow_create', 1, 'allowed', `Created workflow "${workflow.name}".`);
  syncClients();
  res.status(201).json(workflow);
});

app.put('/api/automations/:id', (req, res) => {
  const { id } = req.params;
  let wf: AutomationWorkflow | undefined;
  store.update((draft) => {
    wf = draft.automations.find((w) => w.id === id);
    if (wf) Object.assign(wf, req.body ?? {});
  });
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  syncClients();
  res.json(wf);
});

app.post('/api/automations/:id/run', (req, res) => {
  const { id } = req.params;
  const state = store.getState();
  const wf = state.automations.find((w) => w.id === id);
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  if (state.emergencyStop || state.automationsKilled) {
    res.status(423).json({ error: 'Automations are halted by Emergency Stop.' });
    return;
  }
  if (!wf.enabled || wf.paused) {
    res.status(409).json({ error: 'Workflow is disabled or paused.' });
    return;
  }

  const gatedNode = wf.nodes.find((n) => n.permissionLevel >= 2);
  let status: 'completed' | 'paused-approval' = 'completed';
  let summary = `Executed ${wf.nodes.length} steps successfully.`;

  store.update((draft) => {
    const target = draft.automations.find((w) => w.id === id);
    if (target) {
      target.lastRunAt = new Date().toISOString();
      target.runCount += 1;
    }
    if (gatedNode) {
      status = 'paused-approval';
      summary = `Completed safe steps; paused at "${gatedNode.label}" (Level ${gatedNode.permissionLevel} approval required).`;
      draft.approvals.unshift({
        id: `apr-${crypto.randomUUID().slice(0, 8)}`,
        title: `${wf.name}: ${gatedNode.label}`,
        action: gatedNode.permissionLevel >= 3 ? 'bulk_delete' : 'send_email',
        level: gatedNode.permissionLevel,
        source: `Routine · ${wf.name}`,
        agentName: 'V.E.R.O.N.I.C.A.',
        preview: gatedNode.detail,
        target: wf.name,
        createdAt: new Date().toISOString(),
        status: 'pending',
      });
    }
    draft.automationLogs.unshift({
      id: `alog-${crypto.randomUUID().slice(0, 8)}`,
      workflowId: wf.id,
      workflowName: wf.name,
      status,
      summary,
      startedAt: new Date().toISOString(),
      durationMs: 240 + wf.nodes.length * 110,
    });
    draft.automationLogs = draft.automationLogs.slice(0, 60);
  });

  store.addAudit('V.E.R.O.N.I.C.A.', `routine:${wf.name}`, gatedNode?.permissionLevel ?? 1, status === 'completed' ? 'allowed' : 'system', summary);
  syncClients();
  res.json({ status, summary, state: store.getState() });
});

// --- Companion Device Direct Pairing & Companion API ---
app.post('/api/devices/pair/init', async (req, res) => {
  const { networkMode = 'local-wifi', hostHint = detectPrimaryHostHint(PORT) } = req.body as {
    networkMode?: NetworkMode;
    hostHint?: string;
  };
  const token = crypto.randomBytes(24).toString('hex');
  const code = String(crypto.randomInt(100000, 999999));
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const payload = JSON.stringify({
    v: 1,
    app: 'Jarvis',
    host: hostHint,
    mode: networkMode,
    token,
    code,
    ws: '/ws',
  });
  const qrDataUrl = await QRCode.toDataURL(payload, {
    width: 220,
    margin: 2,
    color: { dark: '#06090F', light: '#E2E8F0' },
  });

  const session: PairingSession = {
    token,
    code,
    qrDataUrl,
    expiresAt,
    hostHint,
    networkMode,
    used: false,
  };
  pairingSessions.set(token, session);
  store.addAudit('Device Center', 'pairing_init', 1, 'system', `Generated QR pairing session (code ${code}, mode ${networkMode}).`);
  res.json(session);
});

app.post('/api/devices/pair/complete', (req, res) => {
  const {
    code,
    token,
    name = 'Mobile Companion',
    model = 'Companion Device',
    ipAddress = 'LAN Device',
    networkMode = 'local-wifi',
    batteryPct = 88,
  } = req.body as {
    code?: string;
    token?: string;
    name?: string;
    model?: string;
    ipAddress?: string;
    networkMode?: NetworkMode;
    batteryPct?: number;
  };

  let session: PairingSession | undefined;
  if (token) session = pairingSessions.get(token);
  if (!session && code) {
    session = [...pairingSessions.values()].find((s) => s.code === code.trim() && !s.used);
  }
  if (!session || session.used || new Date(session.expiresAt).getTime() < Date.now()) {
    res.status(401).json({ error: 'Invalid or expired pairing token/code. Generate a new QR code.' });
    return;
  }

  session.used = true;
  const deviceId = `dev-${crypto.randomUUID().slice(0, 8)}`;
  const sessionToken = crypto.randomBytes(24).toString('hex');
  deviceTokens.set(deviceId, sessionToken);

  const device: PairedDevice = {
    id: deviceId,
    name: name.trim(),
    platform: 'android',
    model: model.trim(),
    ipAddress: ipAddress.trim(),
    networkMode: networkMode || session.networkMode,
    status: 'connected',
    batteryPct: Math.min(100, Math.max(0, Number(batteryPct) || 88)),
    lastSeen: new Date().toISOString(),
    pairedAt: new Date().toISOString(),
    fingerprint: crypto.createHash('sha256').update(`${deviceId}:${sessionToken}`).digest('hex').slice(0, 16),
    permissions: {
      remoteCommands: true,
      approvals: true,
      notifications: true,
      fileTransfer: true,
      remoteMic: true,
      mediaControls: true,
      locationOnRequest: false,
    },
  };

  store.update((draft) => {
    draft.devices.unshift(device);
    draft.deviceNotifications.unshift({
      id: `dn-${crypto.randomUUID().slice(0, 8)}`,
      direction: 'android-to-windows',
      deviceId: device.id,
      deviceName: device.name,
      title: 'Dispositivo emparelhado',
      body: `Ligação direta ${device.networkMode} autenticada com fingerprint ${device.fingerprint}.`,
      kind: 'notification',
      timestamp: new Date().toISOString(),
    });
  });

  store.addAudit('Device Center', 'device_paired', 2, 'approved', `Paired ${device.name} (${device.ipAddress}) via ${device.networkMode}.`);
  syncClients();
  res.status(201).json({ device, sessionToken });
});

app.put('/api/devices/:id', (req, res) => {
  const { id } = req.params;
  let found: PairedDevice | undefined;
  store.update((draft) => {
    found = draft.devices.find((d) => d.id === id);
    if (found) {
      if (req.body?.status) found.status = req.body.status;
      if (req.body?.permissions) found.permissions = { ...found.permissions, ...req.body.permissions };
      if (req.body?.networkMode) found.networkMode = req.body.networkMode;
      found.lastSeen = new Date().toISOString();
    }
  });
  if (!found) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }
  syncClients();
  res.json(found);
});

app.delete('/api/devices/:id', (req, res) => {
  const { id } = req.params;
  deviceTokens.delete(id);
  store.update((draft) => {
    draft.devices = draft.devices.filter((d) => d.id !== id);
  });
  store.addAudit('Device Center', 'device_revoked', 2, 'system', `Revoked paired Android device ${id}.`);
  syncClients();
  res.json({ ok: true });
});

app.post('/api/devices/push', (req, res) => {
  const { deviceId, direction = 'windows-to-android', title, body, kind = 'notification' } =
    req.body as Partial<DeviceNotification>;
  const device = store.getState().devices.find((d) => d.id === deviceId) ?? store.getState().devices[0];
  if (!device) {
    res.status(400).json({ error: 'Pair an Android device first.' });
    return;
  }
  const entry: DeviceNotification = {
    id: `dn-${crypto.randomUUID().slice(0, 8)}`,
    direction,
    deviceId: device.id,
    deviceName: device.name,
    title: title?.trim() || 'Jarvis',
    body: body?.trim() || '',
    kind,
    timestamp: new Date().toISOString(),
  };
  store.update((draft) => {
    draft.deviceNotifications.unshift(entry);
    draft.deviceNotifications = draft.deviceNotifications.slice(0, 60);
  });
  syncClients();
  res.status(201).json(entry);
});

// --- 3D Printers (Capability- & Protocol-Based Universal Integration) ---
app.get('/api/printers', (_req, res) => {
  res.json({
    readOnlyPhase: true,
    protocols: printerManager.getProtocols(),
    printers: printerManager.getSnapshots(),
  });
});

app.get('/api/printers/protocols', (_req, res) => {
  res.json({ protocols: printerManager.getProtocols() });
});

app.post('/api/printers/test', async (req, res) => {
  const { provider = 'creality-stock', host, httpPort, wsPort, apiKey, printerId } = (req.body ?? {}) as {
    provider?: PrinterProviderId;
    host?: string;
    httpPort?: number;
    wsPort?: number;
    apiKey?: string;
    printerId?: string;
  };
  const result = await printerManager.testConnectionInput({
    provider,
    host: String(host ?? ''),
    httpPort,
    wsPort,
    apiKey,
    printerIdForExistingKey: printerId,
  });
  res.status(result.ok ? 200 : 400).json(result);
});

app.post('/api/printers/discover', async (req, res) => {
  const { authorized, protocols } = (req.body ?? {}) as {
    authorized?: boolean;
    protocols?: PrinterProviderId[];
  };
  const isAuthorized =
    Boolean(authorized) || configManager.getConfig().permissions.lanDiscoveryAuthorized;
  if (!isAuthorized) {
    res.status(403).json({
      error: 'Explicit user permission is required before scanning the local network for printers.',
    });
    return;
  }
  if (authorized === true && !configManager.getConfig().permissions.lanDiscoveryAuthorized) {
    configManager.updateUserPreferences(
      {
        permissions: {
          ...configManager.getConfig().permissions,
          lanDiscoveryAuthorized: true,
        },
      },
      ['permissions.lanDiscoveryAuthorized']
    );
  }
  try {
    const result = await printerManager.discover({ authorized: true, protocols });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'LAN printer scan failed.' });
  }
});

app.post('/api/printers', async (req, res) => {
  const {
    name,
    provider,
    host,
    httpPort,
    wsPort,
    manufacturer,
    model,
    readOnlyMode,
    cameraEnabled,
    cameraUrl,
    apiKey,
  } = (req.body ?? {}) as {
    name?: string;
    provider?: PrinterProviderId;
    host?: string;
    httpPort?: number;
    wsPort?: number;
    manufacturer?: string;
    model?: string;
    readOnlyMode?: boolean;
    cameraEnabled?: boolean;
    cameraUrl?: string;
    apiKey?: string;
  };
  const result = await printerManager.addPrinter({
    name,
    provider,
    host: String(host ?? ''),
    httpPort,
    wsPort,
    manufacturer,
    model,
    readOnlyMode,
    cameraEnabled,
    cameraUrl,
    apiKey,
  });
  if ('error' in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  const p = result.snapshot.profile;
  configManager.setDeviceConfig({
    deviceId: p.id,
    category: 'printer',
    label: p.name,
    protocol: p.provider,
    enabled: p.enabled !== false,
    settings: {
      host: p.host,
      httpPort: p.httpPort,
      wsPort: p.wsPort,
      readOnlyMode: p.readOnlyMode !== false,
      cameraEnabled: p.cameraEnabled,
    },
    updatedAt: new Date().toISOString(),
  });
  const pNodeId = `node-printer-${p.id}`;
  if (!knowledgeGraph.getNode(pNodeId)) {
    knowledgeGraph.createNode({
      id: pNodeId,
      entityType: 'device',
      memoryKind: 'project',
      name: p.name,
      aliases: [p.name, p.host, p.model].filter((v): v is string => Boolean(v)),
      description: `Configured ${p.provider} printer at ${p.host}:${p.httpPort} (WS :${p.wsPort}). Camera ${p.cameraEnabled ? 'enabled' : 'disabled'}.`,
      projectKey: '3d-printers',
      properties: {
        host: p.host,
        wsPort: p.wsPort,
        httpPort: p.httpPort,
        provider: p.provider,
        manufacturer: p.manufacturer ?? null,
        model: p.model ?? null,
      },
      status: 'confirmed',
      privacy: 'project',
      sources: [`printer:${p.id}`],
      tags: ['printer', 'lan', p.provider],
    });
    if (knowledgeGraph.getNode('node-project-printer')) {
      knowledgeGraph.createEdge({
        sourceId: 'node-project-printer',
        targetId: pNodeId,
        type: 'INTEGRATES',
        sourceRef: `printer:${p.id}`,
      });
    }
  }
  syncClients();
  res.status(201).json({ printer: result.snapshot, printers: printerManager.getSnapshots() });
});

app.put('/api/printers/:id', (req, res) => {
  const { name, manufacturer, model, enabled, readOnlyMode, cameraEnabled, cameraUrl, apiKey } = (req.body ?? {}) as {
    name?: string;
    manufacturer?: string;
    model?: string;
    enabled?: boolean;
    readOnlyMode?: boolean;
    cameraEnabled?: boolean;
    cameraUrl?: string;
    apiKey?: string;
  };
  const result = printerManager.updatePrinter(req.params.id, {
    name,
    manufacturer,
    model,
    enabled,
    readOnlyMode,
    cameraEnabled,
    cameraUrl,
    apiKey,
  });
  if ('error' in result) {
    res.status(result.notFound ? 404 : 400).json({ error: result.error });
    return;
  }
  const p = result.snapshot.profile;
  configManager.setDeviceConfig({
    deviceId: p.id,
    category: 'printer',
    label: p.name,
    protocol: p.provider,
    enabled: p.enabled !== false,
    settings: {
      host: p.host,
      httpPort: p.httpPort,
      wsPort: p.wsPort,
      readOnlyMode: p.readOnlyMode !== false,
      cameraEnabled: p.cameraEnabled,
    },
    updatedAt: new Date().toISOString(),
  });
  knowledgeGraph.updateNode(`node-printer-${p.id}`, {
    name: p.name,
    description: `Configured ${p.provider} printer at ${p.host}:${p.httpPort} (WS :${p.wsPort}). Camera ${p.cameraEnabled ? 'enabled' : 'disabled'}.`,
    properties: {
      host: p.host,
      wsPort: p.wsPort,
      httpPort: p.httpPort,
      provider: p.provider,
      cameraEnabled: p.cameraEnabled,
      readOnlyMode: p.readOnlyMode !== false,
    },
  });
  syncClients();
  res.json({ printer: result.snapshot, printers: printerManager.getSnapshots() });
});

app.delete('/api/printers/:id', (req, res) => {
  const removed = printerManager.removePrinter(req.params.id);
  if (!removed) {
    res.status(404).json({ error: 'Printer not found.' });
    return;
  }
  configManager.removeDeviceConfig(req.params.id);
  knowledgeGraph.deleteNode(`node-printer-${req.params.id}`);
  syncClients();
  res.json({ ok: true, printers: printerManager.getSnapshots() });
});

app.post('/api/printers/:id/connect', async (req, res) => {
  const snapshot = await printerManager.connectPrinter(req.params.id);
  if (!snapshot) {
    res.status(404).json({ error: 'Printer not found.' });
    return;
  }
  res.json({ printer: snapshot, printers: printerManager.getSnapshots() });
});

app.post('/api/printers/:id/disconnect', (req, res) => {
  const snapshot = printerManager.disconnectPrinter(req.params.id);
  if (!snapshot) {
    res.status(404).json({ error: 'Printer not found.' });
    return;
  }
  res.json({ printer: snapshot, printers: printerManager.getSnapshots() });
});

app.get('/api/printers/:id/files', async (req, res) => {
  const files = await printerManager.listPrinterFiles(req.params.id);
  if (files === null) {
    res.status(404).json({ error: 'Printer not found.' });
    return;
  }
  res.json({ files });
});

app.get('/api/printers/:id/logs', (req, res) => {
  const profile = printerManager.getProfile(req.params.id);
  if (!profile) {
    res.status(404).json({ error: 'Printer not found.' });
    return;
  }
  res.json({ logs: printerManager.getLogs(req.params.id) });
});

app.post('/api/printers/:id/command', async (req, res) => {
  const { command, confirmed = false } = (req.body ?? {}) as {
    command?: unknown;
    confirmed?: boolean;
  };
  const auth = await printerManager.executeCommand(
    req.params.id,
    command as Parameters<PrinterManager['executeCommand']>[1],
    Boolean(confirmed)
  );
  if (!auth) {
    res.status(404).json({ error: 'Printer not found.' });
    return;
  }
  const statusCode = auth.allowed
    ? 200
    : auth.code === 'EMERGENCY_STOP'
      ? 423
      : auth.code === 'INVALID_COMMAND' || auth.code === 'INVALID_FILENAME'
        ? 400
        : 403;
  res.status(statusCode).json(auth);
});

app.get('/api/printers/:id/camera', (req, res) => {
  const profile = printerManager.getProfile(req.params.id);
  if (!profile) {
    res.status(404).json({ error: 'Printer not found.' });
    return;
  }
  if (!profile.cameraEnabled || !profile.cameraUrl) {
    res.status(404).json({ error: 'Camera stream is not enabled for this printer.' });
    return;
  }
  const camCheck = validateCameraUrl(profile.cameraUrl, profile.host);
  if ('error' in camCheck) {
    res.status(400).json({ error: camCheck.error });
    return;
  }

  const target = new URL(camCheck.url);
  const client = target.protocol === 'https:' ? https : http;
  const upstream = client.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method: 'GET',
      timeout: 4500,
      headers: {
        Accept: 'multipart/x-mixed-replace, image/jpeg, image/*, */*',
      },
    },
    (upstreamRes) => {
      const code = upstreamRes.statusCode ?? 502;
      // Refuse redirects and non-2xx responses to prevent SSRF pivots
      if (code >= 300 || code < 200) {
        upstreamRes.resume();
        if (!res.headersSent) {
          res.status(502).json({ error: `Camera stream returned HTTP ${code}.` });
        }
        return;
      }
      const contentType = upstreamRes.headers['content-type'] || 'multipart/x-mixed-replace; boundary=frame';
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'no-store, private');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      upstreamRes.pipe(res);
    }
  );

  upstream.on('timeout', () => {
    upstream.destroy(new Error('Camera stream timed out.'));
  });
  upstream.on('error', (err) => {
    if (!res.headersSent) {
      res.status(502).json({ error: err.message || 'Unable to reach printer camera on local network.' });
    } else {
      res.end();
    }
  });
  req.on('close', () => {
    upstream.destroy();
  });
  upstream.end();
});

// --- Integrations / MCP ---
app.post('/api/integrations/:id/check', (req, res) => {
  const { id } = req.params;
  let item;
  store.update((draft) => {
    item = draft.integrations.find((i) => i.id === id);
    if (item) {
      item.lastCheck = new Date().toISOString();
      item.healthStatus = item.connected ? 'healthy' : 'standby';
    }
  });
  if (!item) {
    res.status(404).json({ error: 'Integration not found.' });
    return;
  }
  syncClients();
  res.json(item);
});

app.put('/api/integrations/:id', (req, res) => {
  const { id } = req.params;
  let item;
  store.update((draft) => {
    item = draft.integrations.find((i) => i.id === id);
    if (item) {
      Object.assign(item, req.body ?? {});
      item.healthStatus = item.connected ? 'healthy' : 'standby';
      item.lastCheck = new Date().toISOString();
    }
  });
  if (!item) {
    res.status(404).json({ error: 'Integration not found.' });
    return;
  }
  syncClients();
  res.json(item);
});

// --- Productivity & Media ---
app.post('/api/tasks', (req, res) => {
  const { title, priority = 'medium', category = 'General', dueAt } = req.body as {
    title?: string;
    priority?: 'high' | 'medium' | 'low';
    category?: string;
    dueAt?: string;
  };
  if (!title?.trim()) {
    res.status(400).json({ error: 'Task title is required.' });
    return;
  }
  const task = {
    id: `task-${crypto.randomUUID().slice(0, 8)}`,
    title: title.trim(),
    priority,
    category,
    dueAt,
    completed: false,
    syncedToAndroid: true,
    createdAt: new Date().toISOString(),
  };
  store.update((draft) => {
    draft.tasks.unshift(task);
  });
  syncClients();
  res.status(201).json(task);
});

app.put('/api/tasks/:id', (req, res) => {
  const { id } = req.params;
  store.update((draft) => {
    const t = draft.tasks.find((x) => x.id === id);
    if (t) Object.assign(t, req.body ?? {});
  });
  syncClients();
  res.json(store.getState().tasks);
});

app.delete('/api/tasks/:id', (req, res) => {
  store.update((draft) => {
    draft.tasks = draft.tasks.filter((x) => x.id !== req.params.id);
  });
  syncClients();
  res.json({ ok: true });
});

app.post('/api/notes', (req, res) => {
  const { title, content } = req.body as { title?: string; content?: string };
  if (!title?.trim() || !content?.trim()) {
    res.status(400).json({ error: 'Note title and content are required.' });
    return;
  }
  const note = {
    id: `note-${crypto.randomUUID().slice(0, 8)}`,
    title: title.trim(),
    content: content.trim(),
    updatedAt: new Date().toISOString(),
  };
  store.update((draft) => {
    draft.notes.unshift(note);
  });
  syncClients();
  res.status(201).json(note);
});

app.delete('/api/notes/:id', (req, res) => {
  store.update((draft) => {
    draft.notes = draft.notes.filter((x) => x.id !== req.params.id);
  });
  syncClients();
  res.json({ ok: true });
});

app.put('/api/media', (req, res) => {
  store.update((draft) => {
    draft.media = {
      ...draft.media,
      ...(req.body ?? {}),
      appVolumes: {
        ...draft.media.appVolumes,
        ...(req.body?.appVolumes ?? {}),
      },
    };
  });
  syncClients();
  res.json(store.getState().media);
});

// --- Frontend Serving ---
async function start(): Promise<void> {
  let viteServer: { close: () => Promise<void>; middlewares: express.RequestHandler } | null = null;

  if (!isProduction) {
    const enableDesktopHmr =
      process.env.JARVIS_DESKTOP_DEV === '1' && process.env.DISABLE_HMR !== 'true';
    const { createServer: createViteServer } = await import('vite');

    if (enableDesktopHmr) {
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: { server },
        },
        appType: 'spa',
      });
      viteServer = vite;
      app.use(vite.middlewares);
    } else {
      // Vite 8 injects /@vite/client even with hmr: false and defaults to port 24678
      // in middlewareMode, which is unreachable behind the preview proxy.
      process.env.DISABLE_HMR = 'true';
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: 'spa',
        plugins: [
          {
            name: 'disable-vite-client-ws',
            enforce: 'post',
            transform(code, id) {
              const cleanId = id.split('?')[0].replace(/\\/g, '/');
              if (cleanId.endsWith('/vite/dist/client/client.mjs')) {
                return code
                  .replace(
                    'transport.connect(createHMRHandler(handleMessage));',
                    '/* Vite HMR WebSocket disabled */'
                  )
                  .replace(
                    'else throw new SendBeforeConnectError("send was called before connect");',
                    'else return;'
                  )
                  .replace(
                    'ws.send(JSON.stringify(data));',
                    'if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));'
                  );
              }
            },
          },
        ],
      });
      viteServer = vite;
      app.use(vite.middlewares);
    }
  } else {
    const rawDistDir = process.env.JARVIS_DIST_DIR || process.env.OPENJARVIS_DIST_DIR;
    const distDir = rawDistDir ? path.resolve(rawDistDir) : path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(distDir, 'index.html'));
      });
    } else {
      app.get('*', (_req, res) => {
        res.status(503).json({
          error: `Frontend distribution assets not found at ${distDir}. Run npm run build first.`,
        });
      });
    }
  }

  let shuttingDown = false;
  const handleShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;

    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 1500);
    forceTimer.unref();

    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // Ignore socket termination errors
      }
    }
    try {
      wss.close();
    } catch {
      // Ignore WS close errors
    }

    printerManager.shutdown();
    memoryDb.close();

    const finish = () => {
      server.close(() => {
        clearTimeout(forceTimer);
        process.exit(0);
      });
    };

    if (viteServer) {
      viteServer.close().catch(() => {}).finally(finish);
    } else {
      finish();
    }
  };
  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);

  const host = process.env.JARVIS_HOST || '0.0.0.0';
  server.listen(PORT, host, () => {
    console.log(`Jarvis server listening on http://127.0.0.1:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start Jarvis server:', err);
  process.exit(1);
});
