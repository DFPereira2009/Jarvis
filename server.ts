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
import {
  AuthManager,
  buildSessionCookieHeader,
  clearSessionCookieHeader,
  getClientIp,
  isHttpsRequest,
  resolveNetworkBinding,
  type PublicPrincipal,
  type ResolvedNetworkBinding,
} from './server/auth';
import { ConfigManager } from './server/config/config-manager';
import { ALLOWED_LANGUAGES, type JarvisConfig } from './server/config/config-schema';
import { detectLocalLanIpv4Addresses, detectPrimaryHostHint } from './server/system/environment';
import { VoiceModelManager } from './server/voice/voice-model-manager';
import { VoiceService } from './server/voice/voice-service';
import { registerExpansionRoutes } from './server/expansion-routes';
import {
  STT_REQUEST_LANGUAGES,
  getDefaultTtsModelForLanguage,
  sanitizeAudioMimeType,
  validateLocalLoopbackUrl,
  validateVoiceModelForEngine,
  validateVoiceModelId,
  validateVoiceRequestId,
  type SttEngineId,
  type SttLanguageMode,
  type SttQualityProfile,
  type TtsEngineId,
  type VoiceLanguageCode,
} from './src/shared/voiceCatalog';
import {
  DEFAULT_AUDIO_PROCESSING,
  sanitizeAudioProcessingConfig,
  type VoiceAudioProcessingConfig,
} from './src/shared/voiceAudioDsp';
import {
  exportVoiceProfileJson,
  filterAndSortVoiceLibrary,
  getAgentsUsingModel,
  getAgentsUsingProfile,
  getAllVoiceProfiles,
  isBuiltinVoiceProfile,
  parseImportedVoiceProfileJson,
  resolveEffectiveVoiceParams,
  validateAgentVoiceConfigInput,
  validateVoiceProfileId,
  validateVoiceProfileInput,
  type AgentVoiceConfig,
  type PiperQualityLevel,
  type VoiceGender,
  type VoiceProfile,
} from './src/shared/voiceProfiles';
import { CURRENT_SCHEMA_VERSION, MemoryDatabase, deriveProjectKey, hydrateInitialGraphFromState } from './server/memory/db';
import { KnowledgeGraphStore, normalizeRelationshipType } from './server/memory/graph';
import {
  MemoryExtractionQueue,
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
import {
  classifyResearchNeed,
  extractRequestedResultCount,
  inferSearchFreshness,
  resolveResearchDecisionWithHistory,
  type ResearchResolutionContext,
} from './server/research/decision';
import {
  classifyResearchError,
  resolveCountryCode,
  resolveLanguageCode,
  SearchProviderRegistry,
} from './server/research/providers';
import {
  formatResearchBlockedContext,
  formatResearchCitations,
  formatResearchContextForPrompt,
  ResearchAgentService,
} from './server/research/agent';
import {
  buildIntegrationCatalog,
  disconnectCatalogIntegration,
  testCatalogIntegration,
} from './server/integrations/catalog';
import {
  BROWSER_ACTION_CONFIRMATION_POLICY,
  detectPromptInjection,
  fenceUntrustedBrowserContext,
  redactSensitivePageText,
  validatePublicHttpUrl,
} from './server/research/security';
import { PrinterManager } from './server/printers/manager';
import { validateCameraUrl } from './server/printers/security';
import {
  applyPerformanceProfile,
  buildOptimizerReport,
  rollbackOptimization,
  runOptimizerAction,
} from './server/optimizer';
import {
  analyzeVisionImage,
  computeBrowserContextCharBudget,
  generateJarvisReply,
  generateWorkflowFromText,
  getAiProviderSummaries,
  probeOllamaServer,
  runModelDiagnostics,
  setGeminiSecretResolver,
  syncOllamaModelsIntoState,
  unloadOllamaModel,
} from './server/ai';
import { OllamaModelManager } from './server/ollama-models';
import { normalizeOllamaModelTag } from './src/shared/core';
import {
  CURATED_OLLAMA_CATALOG,
  assessCatalogForHardware,
  validateOllamaModelTag,
} from './src/shared/localModelCatalog';
import {
  getCloudProviderAdapter,
  getNvidiaAdapter,
  getOpenRouterAdapter,
  setNvidiaBaseUrlResolver,
  setNvidiaSecretResolver,
  setOpenRouterSecretResolver,
  syncCloudProviderModelsIntoState,
} from './server/ai-providers/registry';
import { isHostHardwareTelemetryQuery } from './server/research/decision';
import { detectSystemHardware } from './server/system/hardware-detection';
import { CloudConsentManager, filterMemoryHitsForCloud } from './server/security/consent';
import {
  evaluatePermission,
  listPolicySummary,
  resolveLivePrincipal,
  TOOL_REGISTRY,
  type AuthorizationPrincipal,
} from './server/security/permissions';
import { ExecutionControlManager } from './server/security/execution-control';
import { ApprovalExecutionEngine } from './server/security/approvals';
import { AutomationExecutionEngine } from './server/automations/engine';
import { OrchestratorPersistence } from './server/orchestrator/persistence';
import { AgentModelRouter } from './server/orchestrator/model-router';
import { ToolExecutionRunner } from './server/orchestrator/tool-runner';
import { AgentOrchestrator } from './server/orchestrator/orchestrator';
import { registerCanonicalToolHandlers } from './server/orchestrator/local-tools';
import { McpManager } from './server/mcp/manager';
import { PrintStudioManager } from './server/print-studio/manager';
import { createPrintStudioRouter } from './server/print-studio/routes';
import {
  validateAgentUpdate,
  validateAppearancePatch,
  validateAutomationUpdate,
  validateConfigPatch,
  validateDeviceUpdate,
  validateIdentifier,
  validateIntegrationUpdate,
  validateMcpServerCreateBody,
  validateMcpServerToggleBody,
  validateMediaUpdate,
  validateMemoryImportItem,
  validateMemoryNodeUpdate,
  validateMemoryUpdate,
  validateOnboardingBody,
  validateOrchestratorRunBody,
  validatePermissionRuleUpdate,
  validateRoutingConfigPatch,
  validateTaskUpdate,
  validateUncertainResolutionBody,
  validateVoiceSettingsPatch,
} from './server/security/validation';
import { classifyActionRisk, resolveModelProviderId, selectModelRoute } from './src/shared/core';
import { getEmbeddedBuildInfo } from './src/shared/buildInfo';
import { ARCHITECTURE_BLUEPRINT } from './src/shared/seed';
import type {
  AgentProfile,
  ApprovalRequest,
  AutomationWorkflow,
  ChatMessage,
  DeviceNotification,
  IntegrationItem,
  MemoryItem,
  NetworkMode,
  OpenJarvisState,
  OptimizerActionId,
  OrchestratorTask,
  PairedDevice,
  PairingSession,
  PerformanceProfile,
  PermissionLevel,
  PrinterProviderId,
} from './src/shared/types';

const configManager = new ConfigManager({ dataRoot: STORAGE_LAYOUT.root });
setGeminiSecretResolver(() => configManager.secrets.getSecret('geminiApiKey'));
setOpenRouterSecretResolver(() => configManager.secrets.getSecret('openrouterApiKey'));
setNvidiaSecretResolver(() => configManager.secrets.getSecret('nvidiaApiKey'));
setNvidiaBaseUrlResolver(() => configManager.getConfig().ai.nvidiaBaseUrl || '');

const PORT = Number(process.env.PORT || configManager.getConfig().network.port || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const enableDesktopHmr =
  !isProduction &&
  process.env.JARVIS_DESKTOP_DEV === '1' &&
  process.env.DISABLE_HMR !== 'true';

const effectiveNetwork: ResolvedNetworkBinding = resolveNetworkBinding({
  envHost: process.env.JARVIS_HOST,
  configBindHost: configManager.getConfig().network.bindHost,
  allowLanCompanion: configManager.getConfig().network.allowLanCompanion,
  port: PORT,
});

const authManager = new AuthManager({
  configDir: configManager.layout.configDir,
  desktopBootstrapToken: process.env.JARVIS_DESKTOP_BOOTSTRAP_TOKEN,
  adminPasswordEnv: process.env.JARVIS_ADMIN_PASSWORD,
});

const authPruneTimer = setInterval(() => {
  authManager.pruneExpired();
}, 60_000);
authPruneTimer.unref();

const store = new LocalStore();
const app = express();
app.use(express.json({ limit: '10mb' }));

interface AuthenticatedRequest extends express.Request {
  jarvisAuth?: {
    principal: PublicPrincipal;
    sessionId: string;
    authMethod: 'bearer' | 'cookie';
  };
}

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const socketSessions = new WeakMap<WebSocket, string>();

function disconnectSessions(sessionIds: Set<string>): void {
  if (sessionIds.size === 0) return;
  for (const client of wss.clients) {
    const sid = socketSessions.get(client);
    if (sid && sessionIds.has(sid)) {
      try {
        client.close(4401, 'Session revoked');
      } catch {
        client.terminate();
      }
    }
  }
}

server.on('upgrade', (request, socket, head) => {
  try {
    const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
    if (pathname !== '/ws') {
      if (!enableDesktopHmr) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
      }
      return;
    }

    const authCheck = authManager.authenticateRequest(request, true);
    if (!authCheck.ok || !authCheck.sessionId) {
      const statusText = authCheck.statusCode === 403 ? '403 Forbidden' : '401 Unauthorized';
      socket.write(
        `HTTP/1.1 ${statusText}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${authCheck.error || 'Unauthorized'}`
      );
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      socketSessions.set(ws, authCheck.sessionId as string);
      wss.emit('connection', ws, request);
    });
  } catch {
    socket.destroy();
  }
});

function broadcast(event: string, payload: unknown): void {
  const message = JSON.stringify({ event, payload, timestamp: new Date().toISOString() });
  for (const client of wss.clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    const sid = socketSessions.get(client);
    if (!sid || !authManager.isSessionActive(sid)) {
      try {
        client.close(4401, 'Session expired');
      } catch {
        client.terminate();
      }
      continue;
    }
    client.send(message);
  }
}

wss.on('connection', (socket) => {
  const sid = socketSessions.get(socket);
  if (!sid || !authManager.isSessionActive(sid)) {
    socket.close(4401, 'Unauthorized');
    return;
  }
  socket.send(
    JSON.stringify({
      event: 'state:sync',
      payload: enrichStateWithSecurity(),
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
      const currentSid = socketSessions.get(socket);
      if (!currentSid || !authManager.isSessionActive(currentSid)) {
        socket.close(4401, 'Session expired');
        return;
      }
      const msg = JSON.parse(String(raw)) as { event?: string; payload?: unknown };
      if (msg.event === 'ping') {
        socket.send(JSON.stringify({ event: 'pong', timestamp: new Date().toISOString() }));
      }
    } catch {
      // Ignore malformed socket frames
    }
  });
});

function enrichStateWithSecurity(base = store.getState()) {
  return {
    ...base,
    emergencyStop: executionControl.isLocked(),
    emergencyStopState: executionControl.getStatus(),
    executionPolicy: {
      scheduledExecutionEnabled: automationEngine.scheduledExecutionEnabled,
    },
    orchestratorTasks: orchestratorPersistence.listTasks(20),
    orchestratorPolicy: orchestrator.getPolicy(),
    toolCatalog: toolRunner.getToolCatalog(base),
    mcpServers: mcpManager.listServers(),
  };
}

function syncClients(event = 'state:sync'): void {
  broadcast(event, enrichStateWithSecurity());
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
const consentManager = new CloudConsentManager();
const executionControl = new ExecutionControlManager(store.getState().emergencyStop);
const printStudioManager = new PrintStudioManager({
  rootDir: path.join(STORAGE_LAYOUT.root, 'print-studio'),
  secrets: configManager.secrets,
  printerManager,
  executionControl,
  store,
});
const approvalEngine = new ApprovalExecutionEngine({
  store,
  control: executionControl,
  isExternalAuthorized: () => isExternalIntegrationsAuthorized(),
});
approvalEngine.reconcileOnStartup();

const automationEngine = new AutomationExecutionEngine({
  store,
  control: executionControl,
  approvals: approvalEngine,
  isExternalAuthorized: () => isExternalIntegrationsAuthorized(),
});

const searchProviders = new SearchProviderRegistry(
  memoryDb,
  undefined,
  (key) => configManager.secrets.getSecret(key)
);
const extractionQueue = new MemoryExtractionQueue(knowledgeGraph, { maxConcurrency: 1 });
const researchAgent = new ResearchAgentService(memoryDb, knowledgeGraph, searchProviders);
const reconciledResearchJobs = researchAgent.reconcileInterruptedJobsOnStartup();
if (reconciledResearchJobs > 0) {
  store.addAudit(
    'J.O.C.A.S.T.A.',
    'research_reconcile_startup',
    0,
    'system',
    `Cancelled ${reconciledResearchJobs} interrupted research job(s) after startup.`
  );
}

const orchestratorPersistence = new OrchestratorPersistence(memoryDb);
const reconciledOrchTasks = orchestratorPersistence.reconcileOnStartup();
if (reconciledOrchTasks > 0) {
  store.addAudit(
    'Orchestrator',
    'reconcile_startup',
    1,
    'system',
    `Marked ${reconciledOrchTasks} interrupted orchestrator task(s) as FAILED after startup.`
  );
}

const agentModelRouter = new AgentModelRouter({
  consentManager,
});

function buildCatalogHardware(hw: OpenJarvisState['routingConfig']['hardwareProfile']) {
  return {
    vramGb: hw.vramGb,
    ramGb: hw.ramGb,
    vramFreeGb: hw.vramFreeGb ?? null,
    availableRamGb: hw.availableRamGb ?? null,
    vramMeasured: hw.vramMeasured,
  };
}

const ollamaModelManager = new OllamaModelManager({
  onSyncNeeded: async () => {
    const currentState = store.getState();
    const probe = await probeOllamaServer(currentState.routingConfig.ollamaUrl, {
      includeRunning: true,
      timeoutMs: 3500,
    });
    store.update((draft) => {
      syncOllamaModelsIntoState(
        draft,
        probe,
        buildCatalogHardware(draft.routingConfig.hardwareProfile)
      );
    });
    agentModelRouter.clearCache();
    syncClients();
  },
  onJobUpdate: (job) => {
    broadcast('ollama:pull', job);
  },
});

const voiceModelManager = new VoiceModelManager({
  modelsDir: STORAGE_LAYOUT.modelsDir,
  onJobUpdate: (job) => {
    broadcast('voice:download', job);
  },
});

const voiceService = new VoiceService({
  cacheDir: STORAGE_LAYOUT.cacheDir,
  modelManager: voiceModelManager,
});

const toolRunner = new ToolExecutionRunner({
  store,
  control: executionControl,
  approvals: approvalEngine,
  isExternalAuthorized: () => isExternalIntegrationsAuthorized(),
  persistence: orchestratorPersistence,
});

registerCanonicalToolHandlers({
  store,
  executionControl,
  toolRunner,
  approvalEngine,
  automationEngine,
  printerManager,
  knowledgeGraph,
  researchAgent,
  getProductivityStore: () => (typeof expansionHandles !== 'undefined' ? expansionHandles.productivityStore : null),
  getInboxStore: () => (typeof expansionHandles !== 'undefined' ? expansionHandles.inboxStore : null),
});

const mcpManager = new McpManager({
  memoryDb,
  store,
  secrets: configManager.secrets,
  control: executionControl,
  toolRunner,
});
mcpManager.initFromDb();

const orchestrator = new AgentOrchestrator({
  store,
  persistence: orchestratorPersistence,
  modelRouter: agentModelRouter,
  toolRunner,
  executionControl,
  isExternalAuthorized: () => isExternalIntegrationsAuthorized(),
  memoryGraph: knowledgeGraph,
  extractionQueue,
  onTaskUpdate: (task: OrchestratorTask) => {
    broadcast('orchestrator:update', task);
  },
});

const reconciledWaitingOrchTasks = orchestrator.reconcileWaitingTasksWithApprovals(
  store.getState().approvals
);
if (reconciledWaitingOrchTasks > 0) {
  store.addAudit(
    'Orchestrator',
    'reconcile_waiting_approvals',
    1,
    'system',
    `Closed ${reconciledWaitingOrchTasks} stale WAITING_APPROVAL orchestrator task(s) whose approvals expired, were revoked, or were rejected.`
  );
}

function buildPrincipal(req: AuthenticatedRequest, agent?: AgentProfile): AuthorizationPrincipal {
  const p = req.jarvisAuth?.principal;
  if (!p) {
    return { role: 'device', id: 'anonymous', label: 'Unauthenticated', deviceStatus: 'revoked' };
  }
  if (p.kind === 'device') {
    const dev = store.getState().devices.find((d) => d.id === p.deviceId);
    return {
      role: 'device',
      id: p.deviceId ?? p.fingerprint,
      label: dev?.name ?? 'Android Companion',
      deviceStatus: dev?.status ?? 'revoked',
      devicePermissions: dev?.permissions,
      agent,
    };
  }
  return {
    role: p.kind === 'owner' ? 'owner' : 'desktop',
    id: p.fingerprint,
    label: p.kind === 'owner' ? 'Owner Session' : 'Desktop Bootstrap',
    agent,
  };
}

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
    if (cfg.voice.sttEngine !== undefined) draft.voiceSettings.sttEngine = cfg.voice.sttEngine;
    if (cfg.voice.sttModelId !== undefined) draft.voiceSettings.sttModelId = cfg.voice.sttModelId;
    if (cfg.voice.sttLanguageMode !== undefined) draft.voiceSettings.sttLanguageMode = cfg.voice.sttLanguageMode;
    if (cfg.voice.sttQuality !== undefined) draft.voiceSettings.sttQuality = cfg.voice.sttQuality;
    if (cfg.voice.sttDeviceId !== undefined) draft.voiceSettings.sttDeviceId = cfg.voice.sttDeviceId;
    if (cfg.voice.ttsEngine !== undefined) draft.voiceSettings.ttsEngine = cfg.voice.ttsEngine;
    if (cfg.voice.ttsModelId !== undefined) draft.voiceSettings.ttsModelId = cfg.voice.ttsModelId;
    if (cfg.voice.ttsExpressiveness !== undefined) draft.voiceSettings.ttsExpressiveness = cfg.voice.ttsExpressiveness;
    if (cfg.voice.sttUseCpuFallback !== undefined) draft.voiceSettings.sttUseCpuFallback = cfg.voice.sttUseCpuFallback;
    if (cfg.voice.ttsUseCpuFallback !== undefined) draft.voiceSettings.ttsUseCpuFallback = cfg.voice.ttsUseCpuFallback;
    if (cfg.voice.chatterboxEndpoint !== undefined) draft.voiceSettings.chatterboxEndpoint = cfg.voice.chatterboxEndpoint;
    if (cfg.voice.voiceCloningConsent !== undefined) draft.voiceSettings.voiceCloningConsent = cfg.voice.voiceCloningConsent;
    if (cfg.voice.persistTranscripts !== undefined) draft.voiceSettings.persistTranscripts = cfg.voice.persistTranscripts;
    if (cfg.voice.ttsVolume !== undefined) draft.voiceSettings.ttsVolume = cfg.voice.ttsVolume;
    if (cfg.voice.piperNoiseScale !== undefined) draft.voiceSettings.piperNoiseScale = cfg.voice.piperNoiseScale;
    if (cfg.voice.piperNoiseWidth !== undefined) draft.voiceSettings.piperNoiseWidth = cfg.voice.piperNoiseWidth;
    if (cfg.voice.piperSentenceSilence !== undefined) draft.voiceSettings.piperSentenceSilence = cfg.voice.piperSentenceSilence;
    if ('piperSpeakerId' in cfg.voice) draft.voiceSettings.piperSpeakerId = cfg.voice.piperSpeakerId ?? null;
    if ('activeVoiceProfileId' in cfg.voice) draft.voiceSettings.activeVoiceProfileId = cfg.voice.activeVoiceProfileId ?? null;
    if (cfg.voice.voiceStudio !== undefined) draft.voiceSettings.voiceStudio = cfg.voice.voiceStudio;

    draft.routingConfig.preferLocal = cfg.ai.preferLocal;
    draft.routingConfig.cloudEnabled = cfg.ai.cloudEnabled;
    draft.routingConfig.requireSensitiveConsent = cfg.ai.requireSensitiveConsent;
    draft.routingConfig.explainSelection = cfg.ai.explainSelection;
    draft.routingConfig.ollamaUrl = cfg.ai.ollamaUrl;
    draft.routingConfig.selectionMode = cfg.ai.selectionMode ?? 'auto';
    draft.routingConfig.manualModelId = cfg.ai.manualModelId ?? '';
    draft.routingConfig.manualProvider = cfg.ai.manualProvider ?? null;
    draft.routingConfig.nvidiaBaseUrl = cfg.ai.nvidiaBaseUrl;
    draft.routingConfig.ollamaKeepAlive = cfg.ai.ollamaKeepAlive ?? '5m';
    draft.routingConfig.defaultContextWindow = cfg.ai.defaultContextWindow ?? 8192;
    draft.routingConfig.ollamaThinkMode = cfg.ai.ollamaThinkMode ?? 'off';
    draft.routingConfig.ollamaInitialTimeoutMs = cfg.ai.ollamaInitialTimeoutMs;
    draft.routingConfig.ollamaStallTimeoutMs = cfg.ai.ollamaStallTimeoutMs;
    draft.routingConfig.ollamaDiagnosticsTimeoutMs = cfg.ai.ollamaDiagnosticsTimeoutMs;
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

// --- Public Endpoints (Health, Auth Bootstrap/Login/Logout, Companion Pairing Redemption) ---
app.get('/api/health', (_req, res) => {
  const buildInfo = getEmbeddedBuildInfo();
  res.json({
    ok: true,
    status: 'ready',
    app: 'Jarvis',
    version: buildInfo.version,
    buildId: buildInfo.buildId,
    builtAt: buildInfo.builtAt,
    gitSha: buildInfo.gitSha,
    runtimeMode: isProduction ? 'production' : 'development',
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime()),
    memoryEngine: 'sqlite-fts5',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    onboardingCompleted: configManager.getConfig().onboardingCompleted,
    authRequired: true,
    bindScope: effectiveNetwork.scope,
  });
});

app.get('/api/auth/status', (req, res) => {
  const check = authManager.authenticateRequest(req, false);
  const authenticated = check.ok && Boolean(check.principal);
  const setupCheck = authManager.canPerformFirstRunSetup(req);
  res.json({
    authenticated,
    setupRequired: authManager.isSetupRequired(),
    setupAllowed: setupCheck.allowed,
    storeHealthy: authManager.isStoreHealthy(),
    storeStatus: authManager.getStoreStatus(),
    authMode: authManager.getAuthMode(),
    principal: authenticated ? check.principal : null,
    bindScope: effectiveNetwork.scope,
    effectiveHost: authenticated ? effectiveNetwork.host : effectiveNetwork.scope === 'loopback' ? '127.0.0.1' : 'LAN',
    effectivePort: effectiveNetwork.port,
    lanCompanionEnabled: effectiveNetwork.lanEnabled,
    bindWarning: authenticated ? effectiveNetwork.warning : null,
  });
});

app.post('/api/auth/setup', (req, res) => {
  const setupAccess = authManager.canPerformFirstRunSetup(req);
  if (!setupAccess.allowed) {
    store.addAudit(
      'Security',
      'auth_owner_setup_blocked',
      2,
      'blocked',
      `Blocked remote or proxied first-run owner setup attempt from ${getClientIp(req)}.`
    );
    res.status(403).json({
      error: setupAccess.reason || 'First-run owner setup is only allowed from localhost or the Jarvis desktop app.',
    });
    return;
  }

  const { passphrase } = (req.body ?? {}) as { passphrase?: unknown };
  if (typeof passphrase !== 'string') {
    res.status(400).json({ error: 'Passphrase is required.' });
    return;
  }
  const result = authManager.setupOwnerPassphrase(passphrase, getClientIp(req));
  if (result.retryAfterSeconds) {
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
  }
  if (!result.ok || !result.token || !result.principal) {
    res.status(result.statusCode).json({ error: result.error || 'Setup failed.' });
    return;
  }
  res.setHeader(
    'Set-Cookie',
    buildSessionCookieHeader(result.token, result.expiresInSeconds ?? 86400, isHttpsRequest(req))
  );
  store.addAudit(
    'Security',
    'auth_owner_setup',
    2,
    'approved',
    `Configured owner passphrase authentication (via ${setupAccess.via || 'local'}).`
  );
  const payload: { ok: true; principal: PublicPrincipal; sessionToken?: string } = {
    ok: true,
    principal: result.principal,
  };
  if (req.headers['x-jarvis-token-response'] === 'bearer') {
    payload.sessionToken = result.token;
  }
  res.status(201).json(payload);
});

app.post('/api/auth/login', (req, res) => {
  const { passphrase, label } = (req.body ?? {}) as { passphrase?: unknown; label?: unknown };
  if (typeof passphrase !== 'string' || !passphrase) {
    res.status(400).json({ error: 'Passphrase is required.' });
    return;
  }
  const result = authManager.loginWithPassphrase(
    passphrase,
    getClientIp(req),
    typeof label === 'string' ? label : 'Owner Web Session'
  );
  if (result.retryAfterSeconds) {
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
  }
  if (!result.ok || !result.token || !result.principal) {
    res.status(result.statusCode).json({ error: result.error || 'Sign-in failed.' });
    return;
  }
  res.setHeader(
    'Set-Cookie',
    buildSessionCookieHeader(result.token, result.expiresInSeconds ?? 86400, isHttpsRequest(req))
  );
  store.addAudit('Security', 'auth_login', 1, 'allowed', `Authenticated owner session (${result.principal.fingerprint}).`);
  const payload: { ok: true; principal: PublicPrincipal; sessionToken?: string } = {
    ok: true,
    principal: result.principal,
  };
  if (req.headers['x-jarvis-token-response'] === 'bearer') {
    payload.sessionToken = result.token;
  }
  res.json(payload);
});

app.post('/api/auth/logout', (req, res) => {
  const check = authManager.authenticateRequest(req, false);
  if (check.code === 'CSRF_REJECTED') {
    res.status(403).json({ error: check.error || 'Cross-origin request rejected.' });
    return;
  }
  if (check.ok && check.sessionId) {
    authManager.revokeSessionById(check.sessionId);
    disconnectSessions(new Set([check.sessionId]));
    store.addAudit('Security', 'auth_logout', 1, 'system', `Revoked session (${check.principal?.fingerprint ?? 'active'}).`);
  }
  res.setHeader('Set-Cookie', clearSessionCookieHeader(isHttpsRequest(req)));
  res.json({ ok: true });
});

// Public pairing redemption endpoint (strictly rate-limited, short TTL, single-use, hashed credentials)
app.post('/api/devices/pair/complete', (req, res) => {
  const {
    code,
    token,
    name = 'Mobile Companion',
    model = 'Companion Device',
    networkMode = 'local-wifi',
    batteryPct = 88,
  } = (req.body ?? {}) as {
    code?: string;
    token?: string;
    name?: string;
    model?: string;
    networkMode?: NetworkMode;
    batteryPct?: number;
  };

  const clientIp = getClientIp(req);
  const safeName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : 'Mobile Companion';
  const safeModel = typeof model === 'string' && model.trim() ? model.trim().slice(0, 60) : 'Companion Device';
  const deviceId = `dev-${crypto.randomUUID().slice(0, 8)}`;

  const result = authManager.completePairingSession({
    code: typeof code === 'string' ? code : undefined,
    token: typeof token === 'string' ? token : undefined,
    clientIp,
    deviceKey: `${safeName}|${safeModel}`,
    deviceId,
    deviceLabel: safeName,
  });

  if (result.retryAfterSeconds) {
    res.setHeader('Retry-After', String(result.retryAfterSeconds));
  }
  if (!result.ok || !result.sessionToken || !result.fingerprint || !result.networkMode) {
    res.status(result.statusCode).json({ error: result.error || 'Pairing failed.' });
    return;
  }

  const device: PairedDevice = {
    id: deviceId,
    name: safeName,
    platform: 'android',
    model: safeModel,
    ipAddress: clientIp,
    networkMode: networkMode || result.networkMode,
    status: 'connected',
    batteryPct: Math.min(100, Math.max(0, Number(batteryPct) || 88)),
    lastSeen: new Date().toISOString(),
    pairedAt: new Date().toISOString(),
    fingerprint: result.fingerprint,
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
      title: 'Device paired',
      body: `Authenticated ${device.networkMode} connection (fingerprint ${device.fingerprint}).`,
      kind: 'notification',
      timestamp: new Date().toISOString(),
    });
  });

  store.addAudit('Device Center', 'device_paired', 2, 'approved', `Paired ${device.name} (${device.fingerprint}) via ${device.networkMode}.`);
  syncClients();
  res.setHeader(
    'Set-Cookie',
    buildSessionCookieHeader(
      result.sessionToken,
      result.expiresInSeconds ?? 30 * 86400,
      isHttpsRequest(req)
    )
  );
  res.status(201).json({ device, sessionToken: result.sessionToken, principal: result.principal });
});

// --- Global Authentication Middleware for All Protected /api/* Routes ---
app.use('/api', (req: AuthenticatedRequest, res, next) => {
  const authCheck = authManager.authenticateRequest(req, false);
  if (!authCheck.ok || !authCheck.principal || !authCheck.sessionId || !authCheck.authMethod) {
    res.status(authCheck.statusCode).json({
      error: authCheck.error || 'Authentication required.',
      code: authCheck.code || 'UNAUTHORIZED',
    });
    return;
  }
  req.jarvisAuth = {
    principal: authCheck.principal,
    sessionId: authCheck.sessionId,
    authMethod: authCheck.authMethod,
  };
  next();
});

function requireOwnerOrDesktop(req: AuthenticatedRequest, res: express.Response): boolean {
  if (req.jarvisAuth?.principal.kind === 'device') {
    res.status(403).json({ error: 'Only the desktop owner session can perform this administrative action.' });
    return false;
  }
  return true;
}

function isExternalIntegrationsAuthorized(): boolean {
  return Boolean(configManager.getConfig().permissions.externalIntegrationsAuthorized);
}

function requireExternalIntegrationsAuth(req: AuthenticatedRequest, res: express.Response): boolean {
  if (!isExternalIntegrationsAuthorized()) {
    store.addAudit(
      req.jarvisAuth?.principal.label || 'Security',
      'external_integration_blocked',
      2,
      'blocked',
      `Blocked outbound request on ${req.path} because externalIntegrationsAuthorized is disabled.`
    );
    res.status(403).json({
      error: 'External integrations and web research are disabled in Settings > Permissions.',
      code: 'EXTERNAL_INTEGRATIONS_DISABLED',
    });
    return false;
  }
  return true;
}

const expansionHandles = registerExpansionRoutes({
  app,
  dataDir: STORAGE_LAYOUT.root,
  getState: () => store.getState(),
  executionControl,
  approvalEngine,
  getSecret: (key) => configManager.secrets.getSecret(key),
  setSecret: (key, value) => {
    configManager.secrets.setSecret(key, value);
  },
  requireOwnerOrDesktop: (req, res) => requireOwnerOrDesktop(req as AuthenticatedRequest, res),
  requireExternalIntegrationsAuth: (req, res) => requireExternalIntegrationsAuth(req as AuthenticatedRequest, res),
  broadcast,
  recordAudit: (entry) =>
    store.addAudit(
      entry.actor,
      entry.action,
      entry.level,
      entry.outcome === 'error' ? 'blocked' : entry.outcome,
      entry.detail
    ),
});

app.get('/api/state', (_req, res) => {
  res.json(enrichStateWithSecurity());
});

app.get('/api/architecture', (_req, res) => {
  res.json(ARCHITECTURE_BLUEPRINT);
});

app.get('/api/system/metrics', (_req, res) => {
  res.json(getRealSystemMetrics(store.getState()));
});

// --- Universal Configuration, Hardware Detection & Secrets ---
app.get('/api/config', (_req, res) => {
  res.json({
    ...configManager.getSnapshot(),
    networkRuntime: {
      effectiveHost: effectiveNetwork.host,
      effectivePort: effectiveNetwork.port,
      scope: effectiveNetwork.scope,
      source: effectiveNetwork.source,
      lanEnabled: effectiveNetwork.lanEnabled,
      warning: effectiveNetwork.warning,
    },
  });
});

app.put('/api/config', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const validated = validateConfigPatch(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  const next = configManager.updateUserPreferences(validated.value.patch, validated.value.overrideKeys);
  if (validated.value.patch.ai && 'nvidiaBaseUrl' in validated.value.patch.ai) {
    getNvidiaAdapter().resetState();
    agentModelRouter.clearCache();
  }
  syncStoreWithConfig(next);
  store.addAudit('Settings', 'config_update', 1, 'allowed', 'Updated universal configuration profile.');
  syncClients();
  res.json(configManager.getSnapshot());
});

app.post('/api/config/onboarding', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const validated = validateOnboardingBody(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  const body = validated.value;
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

app.post('/api/config/reset', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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

app.post('/api/config/import', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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

app.put('/api/config/secrets', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  if (!configManager.secrets.isHealthy()) {
    res.status(503).json({
      error: `Secret store is unavailable (${configManager.secrets.getStatus()}). Repair or restore the vault before modifying secrets.`,
    });
    return;
  }
  const { key, value } = (req.body ?? {}) as { key?: string; value?: string | null };
  const allowedKeys = new Set([
    'geminiApiKey',
    'openrouterApiKey',
    'nvidiaApiKey',
    'tavilyApiKey',
    'braveApiKey',
    'langsearchApiKey',
    'searxngToken',
  ]);
  if (!key || !allowedKeys.has(key)) {
    res.status(400).json({ error: 'Unsupported secret key identifier.' });
    return;
  }
  try {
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
    if (key === 'nvidiaApiKey' || key === 'openrouterApiKey') {
      const targetProvider = key === 'nvidiaApiKey' ? 'nvidia' : 'openrouter';
      if (targetProvider === 'nvidia') {
        getNvidiaAdapter().resetState();
      } else {
        getOpenRouterAdapter().resetState();
      }
      store.update((draft) => {
        for (const m of draft.models) {
          if (m.provider === 'cloud' && m.providerId === targetProvider) {
            m.lastError = null;
          }
        }
      });
      agentModelRouter.clearCache();
      syncClients();
    }
    void configManager.refreshEnvironmentDetection();
    res.json({ secrets: configManager.secrets.listMetadata() });
  } catch {
    res.status(500).json({ error: 'Failed to update secret store.' });
  }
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
    effectiveBindHost: effectiveNetwork.host,
    effectivePort: effectiveNetwork.port,
    bindScope: effectiveNetwork.scope,
    lanCompanionEnabled: effectiveNetwork.lanEnabled,
    bindWarning: effectiveNetwork.warning,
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

app.post('/api/system/optimizer/profile', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  if (executionControl.isLocked()) {
    res.status(423).json({ error: 'Emergency Stop is active. Release it before changing performance profiles.' });
    return;
  }
  const { profile } = req.body as { profile?: PerformanceProfile };
  const allowed: PerformanceProfile[] = ['balanced', 'focus', 'gaming', 'eco'];
  if (!profile || !allowed.includes(profile)) {
    res.status(400).json({ error: 'Invalid performance profile.' });
    return;
  }
  const result = await applyPerformanceProfile(profile, store);
  syncClients();
  const state = enrichStateWithSecurity();
  const report = await buildOptimizerReport(state, getRealSystemMetrics(state));
  res.json({ ...result, report, state });
});

app.post('/api/system/optimizer/rollback', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  if (executionControl.isLocked()) {
    res.status(423).json({ error: 'Emergency Stop is active. Release it before restoring settings.' });
    return;
  }
  const result = rollbackOptimization(store);
  syncClients();
  const state = enrichStateWithSecurity();
  const report = await buildOptimizerReport(state, getRealSystemMetrics(state));
  res.status(result.ok ? 200 : 409).json({ ...result, report, state });
});

app.post('/api/system/optimizer/run', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  if (executionControl.isLocked()) {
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
  const results: Array<{ id: OptimizerActionId } & Awaited<ReturnType<typeof runOptimizerAction>>> = [];
  for (const actionId of requested) {
    results.push({ id: actionId, ...(await runOptimizerAction(actionId, store)) });
  }
  syncClients();
  const state = enrichStateWithSecurity();
  const report = await buildOptimizerReport(state, getRealSystemMetrics(state));
  res.json({ results, report, state });
});

app.get('/api/permissions/policy', (_req, res) => {
  res.json(listPolicySummary(store.getState().permissionRules));
});

app.get('/api/operations/status', (_req, res) => {
  res.json({
    emergencyStopState: executionControl.getStatus(),
    activeOperations: executionControl.listActiveOperations(),
    scheduledExecutionEnabled: automationEngine.scheduledExecutionEnabled,
  });
});

app.get('/api/approvals', (_req, res) => {
  res.json({ approvals: store.getState().approvals });
});

app.post('/api/system/emergency-stop', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const { active, confirmedRecovery = false, reason } = (req.body ?? {}) as {
    active?: boolean;
    confirmedRecovery?: boolean;
    reason?: string;
  };
  const currentlyLocked = executionControl.isLocked();
  const nextActive = typeof active === 'boolean' ? active : !currentlyLocked;
  const principal = buildPrincipal(req);

  let recoveryGrant: ReturnType<typeof expansionHandles.issueRecoveryGrant> | undefined;
  if (nextActive) {
    const alreadyPausedWorkflowIds = store
      .getState()
      .automations.filter((w) => w.paused)
      .map((w) => w.id);
    const engaged = executionControl.engage({
      actor: principal.label,
      reason: typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 200) : undefined,
      alreadyPausedWorkflowIds,
    });
    expansionHandles.onEmergencyStopEngaged(
      typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 200) : undefined
    );
    store.update((draft) => {
      draft.emergencyStop = true;
      draft.automationsKilled = true;
      draft.jarvisState = 'ERROR';
      draft.agents.forEach((a) => {
        if (a.status === 'running') a.status = 'idle';
      });
      draft.automations.forEach((w) => {
        w.paused = true;
      });
    });
    store.addAudit(
      principal.label,
      'emergency_stop',
      3,
      'emergency-stop',
      `Software emergency stop engaged: aborted ${engaged.abortedCount} active operation(s), paused automations, blocked normal tools/jobs. Authorized hardware E-Stop remains available on capable printers.`
    );
  } else {
    const release = executionControl.release({
      actor: principal.label,
      confirmedRecovery: Boolean(confirmedRecovery),
    });
    if (!release.ok) {
      res.status(400).json({ error: release.error, code: 'RECOVERY_CONFIRMATION_REQUIRED' });
      return;
    }
    recoveryGrant = expansionHandles.issueRecoveryGrant(principal.label);
    store.update((draft) => {
      draft.emergencyStop = false;
      draft.automationsKilled = false;
      draft.jarvisState = 'IDLE';
      draft.automations.forEach((w) => {
        // Restore only workflows paused by emergency stop; leave manually paused workflows paused.
        if (release.restoreUnpausedFor(w.id)) {
          w.paused = false;
        }
      });
    });
    store.addAudit(
      principal.label,
      'emergency_stop',
      3,
      'emergency-stop',
      'Software emergency stop explicitly released after recovery confirmation.'
    );
  }
  syncClients();
  res.json(recoveryGrant ? { ...enrichStateWithSecurity(), recoveryGrant } : enrichStateWithSecurity());
});

app.post('/api/backup', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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
  } catch {
    res.status(500).json({ error: 'Backup failed.' });
  }
});

app.get('/api/backup/list', (_req, res) => {
  try {
    res.json({ backups: memoryDb.listBackups(BACKUP_DIR) });
  } catch {
    res.status(500).json({ error: 'Failed to list backups.' });
  }
});

app.post('/api/backup/restore', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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
let activeChatRunId = 0;

app.post('/api/chat', async (req: AuthenticatedRequest, res) => {
  const {
    text,
    source = 'desktop',
    agentId = 'agent-main',
    consentToken,
    consentDenied = false,
    imageBase64,
    imageMimeType,
    attachmentName,
    browserContext: rawBrowserContext,
  } = (req.body ?? {}) as {
    text?: string;
    source?: 'desktop' | 'android' | 'voice';
    agentId?: string;
    consentToken?: string;
    consentDenied?: boolean;
    imageBase64?: string;
    imageMimeType?: string;
    attachmentName?: string;
    browserContext?: {
      url?: string;
      title?: string;
      text?: string;
      truncated?: boolean;
      originalChars?: number;
      scope?: 'page' | 'selection' | 'metadata';
      tabId?: string;
      capturedAt?: string;
      navigationRevision?: number;
      stale?: boolean;
      mode?: 'one_shot' | 'linked';
      redactedCount?: number;
    };
  };

  if (!text || typeof text !== 'string' || !text.trim()) {
    res.status(400).json({ error: 'Command text is required.' });
    return;
  }

  const trimmed = text.trim();
  const state = store.getState();
  const agent = state.agents.find((a) => a.id === agentId) ?? state.agents[0];
  const safeSource = source === 'android' || source === 'voice' ? source : 'desktop';
  const activeCfgPre = configManager.getConfig();
  const configuredBrowserMaxChars = Math.max(
    1000,
    Math.min(48_000, Number(activeCfgPre.browser?.maxContextChars ?? 12_000))
  );
  const browserContextPolicy = activeCfgPre.browser?.contextSharingDefault ?? 'ask';

  const recentHistoryPre = state.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .filter((m) => m.text && !m.errorCode)
    .slice(-10)
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.text }));

  const isManualMode = state.routingConfig.selectionMode === 'manual';
  const previewRoute = selectModelRoute(trimmed, state.models, state.routingConfig, {
    hasImage: typeof imageBase64 === 'string' && imageBase64.length > 0,
    hasAttachment: typeof attachmentName === 'string' && attachmentName.length > 0,
    consentGranted: false,
    ...(isManualMode && state.routingConfig.manualModelId
      ? { preferredModelId: state.routingConfig.manualModelId }
      : {}),
  });
  const selectedModelMeta = state.models.find((m) => m.id === previewRoute.modelId);
  const effectiveContextWindow =
    state.routingConfig.defaultContextWindow ?? selectedModelMeta?.contextLength ?? 8192;

  // Strictly sanitize optional browser page context (public URL, redacted, fenced, adaptive budget)
  let sanitizedBrowserContext: {
    url: string;
    title: string;
    text: string;
    textLength: number;
    originalChars: number;
    truncated: boolean;
    truncatedReason?: string;
    scope: 'page' | 'selection' | 'metadata';
    tabId?: string;
    capturedAt?: string;
    navigationRevision?: number;
    stale: boolean;
    mode?: 'one_shot' | 'linked';
    injectionFlags: string[];
    redactedCount: number;
  } | null = null;
  if (
    rawBrowserContext &&
    typeof rawBrowserContext === 'object' &&
    browserContextPolicy !== 'off'
  ) {
    const urlCheck = validatePublicHttpUrl(String(rawBrowserContext.url || ''));
    const requestedScope =
      rawBrowserContext.scope === 'selection' || rawBrowserContext.scope === 'metadata'
        ? rawBrowserContext.scope
        : 'page';
    const rawPageText =
      requestedScope === 'metadata'
        ? ''
        : typeof rawBrowserContext.text === 'string'
          ? rawBrowserContext.text.replace(/\u0000/g, '').trim()
          : '';
    if (urlCheck.ok && (requestedScope === 'metadata' || rawPageText.length > 0)) {
      const urlRedacted = redactSensitivePageText(urlCheck.url.href);
      const textRedacted = redactSensitivePageText(rawPageText);
      const totalRedactedCount =
        urlRedacted.redactedCount +
        textRedacted.redactedCount +
        (Number.isFinite(Number(rawBrowserContext.redactedCount))
          ? Math.max(0, Math.floor(Number(rawBrowserContext.redactedCount)))
          : 0);
      const originalChars = Math.max(
        textRedacted.text.length,
        Number.isFinite(Number(rawBrowserContext.originalChars))
          ? Math.floor(Number(rawBrowserContext.originalChars))
          : textRedacted.text.length
      );
      const budget = computeBrowserContextCharBudget({
        contextWindow: effectiveContextWindow,
        systemPromptChars: (agent?.systemPrompt?.length ?? 400) + 1200,
        historyChars: recentHistoryPre.reduce((sum, h) => sum + h.content.length, 0),
        promptChars: trimmed.length,
        maxChars: configuredBrowserMaxChars,
      });
      const capped =
        requestedScope === 'metadata' ? '' : textRedacted.text.slice(0, budget.maxChars);
      const budgetTruncated =
        requestedScope !== 'metadata' && textRedacted.text.length > budget.maxChars;
      const truncated = Boolean(rawBrowserContext.truncated || budgetTruncated);
      const truncatedReason = truncated
        ? budgetTruncated
          ? `Contexto ajustado ao limite da janela do modelo (~${effectiveContextWindow} tokens, máx. ${budget.maxChars} carateres).`
          : `Conteúdo truncado ao limite configurado (${configuredBrowserMaxChars} carateres).`
        : undefined;
      const injectionFlags =
        requestedScope === 'metadata'
          ? []
          : detectPromptInjection(`${rawBrowserContext.title || ''}\n${capped}`);
      const safeCapturedAt =
        typeof rawBrowserContext.capturedAt === 'string' && rawBrowserContext.capturedAt.trim()
          ? rawBrowserContext.capturedAt.trim().slice(0, 64)
          : new Date().toISOString();
      sanitizedBrowserContext = {
        url: urlRedacted.text,
        title: String(rawBrowserContext.title || urlCheck.url.hostname)
          .replace(/[\u0000-\u001F\u007F]/g, ' ')
          .trim()
          .slice(0, 200),
        text: capped,
        textLength: capped.length,
        originalChars,
        truncated,
        truncatedReason,
        scope: requestedScope,
        tabId:
          typeof rawBrowserContext.tabId === 'string' && rawBrowserContext.tabId.trim()
            ? rawBrowserContext.tabId.trim().slice(0, 120)
            : undefined,
        capturedAt: safeCapturedAt,
        navigationRevision:
          Number.isFinite(Number(rawBrowserContext.navigationRevision))
            ? Math.max(0, Math.floor(Number(rawBrowserContext.navigationRevision)))
            : undefined,
        stale: Boolean(rawBrowserContext.stale),
        mode:
          rawBrowserContext.mode === 'linked' || rawBrowserContext.mode === 'one_shot'
            ? rawBrowserContext.mode
            : undefined,
        injectionFlags,
        redactedCount: totalRedactedCount,
      };
    }
  }

  const browserContextBlock = sanitizedBrowserContext
    ? fenceUntrustedBrowserContext({
        url: sanitizedBrowserContext.url,
        title: sanitizedBrowserContext.title,
        text: sanitizedBrowserContext.text,
        scope: sanitizedBrowserContext.scope,
        capturedAt: sanitizedBrowserContext.capturedAt,
        stale: sanitizedBrowserContext.stale,
        truncated: sanitizedBrowserContext.truncated,
      })
    : '';

  const shouldPersistVoiceTurn = safeSource !== 'voice' || Boolean(state.voiceSettings.persistTranscripts);

  const userMsg: ChatMessage = {
    id: `msg-${crypto.randomUUID().slice(0, 8)}`,
    role: 'user',
    text: trimmed,
    timestamp: new Date().toISOString(),
    source: safeSource,
    ...(shouldPersistVoiceTurn ? {} : { ephemeral: true }),
    attachmentName: typeof attachmentName === 'string' ? attachmentName.slice(0, 160) : undefined,
    browserContext: sanitizedBrowserContext
      ? {
          url: sanitizedBrowserContext.url,
          title: sanitizedBrowserContext.title,
          textLength: sanitizedBrowserContext.textLength,
          originalChars: sanitizedBrowserContext.originalChars,
          truncated: sanitizedBrowserContext.truncated,
          truncatedReason: sanitizedBrowserContext.truncatedReason,
          scope: sanitizedBrowserContext.scope,
          tabId: sanitizedBrowserContext.tabId,
          capturedAt: sanitizedBrowserContext.capturedAt,
          navigationRevision: sanitizedBrowserContext.navigationRevision,
          stale: sanitizedBrowserContext.stale,
          mode: sanitizedBrowserContext.mode,
          injectionFlags:
            sanitizedBrowserContext.injectionFlags.length > 0
              ? sanitizedBrowserContext.injectionFlags
              : undefined,
          redactedCount:
            sanitizedBrowserContext.redactedCount > 0
              ? sanitizedBrowserContext.redactedCount
              : undefined,
        }
      : undefined,
  };

  const chatRunId = ++activeChatRunId;
  const isCurrentChatRun = () => activeChatRunId === chatRunId;

  store.update((draft) => {
    draft.messages.push(userMsg);
    draft.jarvisState = 'THINKING';
  });
  syncClients();

  const chatAbortController = new AbortController();
  let responseFinished = false;
  res.on('finish', () => {
    responseFinished = true;
  });
  // Attach abort detection early so cancelling during web research stops execution cleanly
  res.on('close', () => {
    if (!responseFinished && !res.writableEnded && !chatAbortController.signal.aborted) {
      chatAbortController.abort('Client connection closed before response finished.');
      if (isCurrentChatRun() && store.getState().jarvisState === 'THINKING') {
        store.update((draft) => {
          draft.jarvisState = 'IDLE';
        });
        syncClients();
      }
    }
  });

  try {
  const isEmergencyLocked = executionControl.isLocked();
  const risk = classifyActionRisk(trimmed, state.permissionRules, isEmergencyLocked);

  // Emergency Stop hard guard
  if (isEmergencyLocked) {
    const blockedMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: 'Execução bloqueada: o Emergency Stop está ativo. Desative o bloqueio no topo para retomar automações e comandos.',
      timestamp: new Date().toISOString(),
      agentId: agent.id,
      agentName: agent.name,
      source: safeSource,
      ...(shouldPersistVoiceTurn ? {} : { ephemeral: true }),
      routing: previewRoute,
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
    store.addAudit(safeSource, 'command_blocked', 3, 'blocked', 'Blocked command execution while Emergency Stop was active.');
    syncClients();
    res.json({ message: blockedMsg, state: enrichStateWithSecurity() });
    return;
  }

  // Level 2 / Level 3 actions ALWAYS queue approval request first
  let approval: ApprovalRequest | undefined;
  const route = previewRoute;
  if (risk.requiresApproval) {
    approval = approvalEngine.createApproval({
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
      source: safeSource === 'android' ? 'Android Companion' : safeSource === 'voice' ? 'Voice (PT-PT)' : 'Desktop HUD',
      agentId: agent.id,
      agentName: agent.name,
      preview: risk.preview,
      target: risk.target,
      payload: {
        prompt: trimmed,
        source: safeSource,
        requestedAction: risk.action,
      },
      ephemeral: !shouldPersistVoiceTurn,
    });

    const approvalMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: `Esta ação foi classificada como Nível ${risk.level} (${risk.target}). Por segurança, criei um pedido de confirmação antes de executar qualquer operação. Pode aprovar ou rejeitar abaixo ou no seu smartphone Android.`,
      timestamp: new Date().toISOString(),
      agentId: agent.id,
      agentName: agent.name,
      source: safeSource,
      ...(shouldPersistVoiceTurn ? {} : { ephemeral: true }),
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
    store.addAudit(agent.name, risk.action, risk.level, 'system', `Queued cryptographically bound approval ${approval.id}: ${risk.reason}`);
    syncClients();
    res.json({ message: approvalMsg, approval, state: enrichStateWithSecurity() });
    return;
  }

  // Evaluate operation-scoped, payload-bound cloud consent gate (bare consentGranted booleans are ignored)
  // Fail loudly in manual mode when the chosen model is missing/offline/blocked — never silently substitute.
  if (isManualMode && route.provider === 'blocked' && !route.requiresConsent) {
    const blockedMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: route.reason,
      timestamp: new Date().toISOString(),
      agentId: agent.id,
      agentName: agent.name,
      source: safeSource,
      ...(shouldPersistVoiceTurn ? {} : { ephemeral: true }),
      routing: route,
      errorCode: route.errorCode ?? 'model_not_found',
      retryable: route.errorCode === 'connection_failed' || route.errorCode === 'timeout',
    };
    store.update((draft) => {
      draft.messages.push(blockedMsg);
      draft.jarvisState = 'ERROR';
    });
    store.addAudit(
      'Model Router',
      'manual_model_blocked',
      0,
      'blocked',
      `Manual model "${route.modelId}" blocked (${route.errorCode ?? 'unavailable'}): ${route.reason}`
    );
    syncClients();
    const status =
      route.errorCode === 'model_not_found' || route.errorCode === 'not_installed'
        ? 409
        : route.errorCode === 'connection_failed'
          ? 503
          : 400;
    res.status(status).json({
      error: route.reason,
      errorCode: route.errorCode ?? 'model_not_found',
      retryable: Boolean(blockedMsg.retryable),
      routing: route,
      message: blockedMsg,
      state: enrichStateWithSecurity(),
    });
    return;
  }

  const consentPayload = {
    operation: 'chat' as const,
    prompt: trimmed,
    agentId: agent.id,
    attachmentName: typeof attachmentName === 'string' && attachmentName ? attachmentName : undefined,
    imageBase64: typeof imageBase64 === 'string' && imageBase64 ? imageBase64 : undefined,
    imageMimeType: typeof imageMimeType === 'string' && imageMimeType ? imageMimeType : undefined,
    extraContext: browserContextBlock || undefined,
  };
  const consentDecision =
    isManualMode && route.provider === 'ollama'
      ? {
          allowed: true as const,
          mode: 'local' as const,
          sensitiveCategories: route.sensitiveDetected,
          statusCode: 200,
          code: 'LOCAL_OK',
          reason: route.reason,
          challenge: undefined,
        }
      : consentManager.evaluateCloudRequest({
          routingConfig: state.routingConfig,
          models: state.models,
          payload: consentPayload,
          consentToken: typeof consentToken === 'string' ? consentToken : undefined,
          consentDenied: Boolean(consentDenied),
          preferredModelId: isManualMode && state.routingConfig.manualModelId ? state.routingConfig.manualModelId : undefined,
        });

  if (sanitizedBrowserContext && consentDecision.allowed) {
    store.update((draft) => {
      const targetUserMsg = draft.messages.find((m) => m.id === userMsg.id);
      if (targetUserMsg?.browserContext) {
        targetUserMsg.browserContext.processingMode = consentDecision.mode;
      }
    });
    if (sanitizedBrowserContext.injectionFlags.length > 0) {
      store.addAudit(
        'Browser Context',
        'prompt_injection_flagged',
        1,
        'allowed',
        `Detected potential prompt injection pattern(s) [${sanitizedBrowserContext.injectionFlags.join(', ')}] in fenced browser context (${sanitizedBrowserContext.url}).`
      );
    }
  }

  if (!consentDecision.allowed) {
    const noticeMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: consentDecision.reason,
      timestamp: new Date().toISOString(),
      agentId: agent.id,
      agentName: agent.name,
      source: safeSource,
      ...(shouldPersistVoiceTurn ? {} : { ephemeral: true }),
      routing: {
        ...route,
        provider: 'blocked',
        requiresConsent: Boolean(consentDecision.challenge),
        sensitiveDetected: consentDecision.sensitiveCategories,
        reason: consentDecision.reason,
      },
    };
    store.update((draft) => {
      draft.messages.push(noticeMsg);
      draft.jarvisState = 'IDLE';
    });
    store.addAudit(
      'Model Router',
      'cloud_consent_gate',
      2,
      'blocked',
      `Blocked chat cloud call (${consentDecision.code}; categories: ${consentDecision.sensitiveCategories.join(', ') || 'none'}).`
    );
    syncClients();
    res.status(consentDecision.statusCode).json({
      error: consentDecision.reason,
      code: consentDecision.code,
      consentChallenge: consentDecision.challenge,
      message: noticeMsg,
      state: enrichStateWithSecurity(),
    });
    return;
  }

  // Safe Level 0 / Level 1 automatic side effects (task/note creation/system telemetry)
  const toolActions: ChatMessage['toolActions'] = [];
  let liveHardwareContextBlock = '';
  let fallbackHardwareSummary = '';

  const isHardwareQuery = isHostHardwareTelemetryQuery(trimmed);
  if (isHardwareQuery) {
    try {
      const hwReport = await detectSystemHardware();
      store.syncDetectedEnvironment(hwReport);
      const metrics = getRealSystemMetrics(store.getState());
      toolActions.push({
        name: 'read_system_metrics',
        level: 0,
        status: 'executed',
        summary: `CPU ${metrics.cpuUsagePct}% · RAM ${metrics.ramUsedGb}/${metrics.ramTotalGb} GB · GPU ${metrics.targetHardware.gpu} (${metrics.targetHardware.vramAllocatedGb}/${metrics.targetHardware.vramTotalGb} GB VRAM)`,
      });
      liveHardwareContextBlock = [
        'Host System Real Hardware Telemetry (Verified Live OS Metrics):',
        `- CPU: ${metrics.cpuModel} (${metrics.cpuCores} cores), usage: ${metrics.cpuUsagePct}%${metrics.cpuFreqMhz ? `, frequency: ${metrics.cpuFreqMhz} MHz` : ''}${metrics.cpuTempC ? `, temp: ${metrics.cpuTempC} °C` : ''}`,
        `- RAM: ${metrics.ramUsedGb} GB used / ${metrics.ramTotalGb} GB total (${metrics.ramUsagePct}% utilization)`,
        `- GPU: ${metrics.targetHardware.gpu}, VRAM allocated: ${metrics.targetHardware.vramAllocatedGb} GB / ${metrics.targetHardware.vramTotalGb} GB total${metrics.targetHardware.vramFreeGb !== null ? ` (${metrics.targetHardware.vramFreeGb} GB free)` : ''}${metrics.targetHardware.gpuUtilizationPct !== null ? `, GPU usage: ${metrics.targetHardware.gpuUtilizationPct}%` : ''}${metrics.targetHardware.gpuTempC !== null ? `, temp: ${metrics.targetHardware.gpuTempC} °C` : ''}`,
        `- Uptime: ${Math.floor(metrics.uptimeSec / 3600)}h ${Math.floor((metrics.uptimeSec % 3600) / 60)}m`,
      ].join('\n');

      const isPt = state.voiceSettings.language === 'pt-PT';
      fallbackHardwareSummary = isPt
        ? `Estado atual do sistema:\n• CPU: ${metrics.cpuModel} (${metrics.cpuCores} núcleos) — ${metrics.cpuUsagePct}% de utilização${metrics.cpuFreqMhz ? `, ${metrics.cpuFreqMhz} MHz` : ''}${metrics.cpuTempC ? `, ${metrics.cpuTempC} °C` : ''}.\n• Memória RAM: ${metrics.ramUsedGb} GB em uso de ${metrics.ramTotalGb} GB (${metrics.ramUsagePct}%).\n• GPU: ${metrics.targetHardware.gpu} — ${metrics.targetHardware.vramAllocatedGb} GB de VRAM alocada de ${metrics.targetHardware.vramTotalGb} GB total${metrics.targetHardware.vramFreeGb !== null ? ` (${metrics.targetHardware.vramFreeGb} GB livre)` : ''}${metrics.targetHardware.gpuTempC ? `, ${metrics.targetHardware.gpuTempC} °C` : ''}.\n• Uptime: ${Math.floor(metrics.uptimeSec / 3600)}h ${Math.floor((metrics.uptimeSec % 3600) / 60)}m.`
        : `Current system status:\n• CPU: ${metrics.cpuModel} (${metrics.cpuCores} cores) — ${metrics.cpuUsagePct}% load${metrics.cpuFreqMhz ? `, ${metrics.cpuFreqMhz} MHz` : ''}${metrics.cpuTempC ? `, ${metrics.cpuTempC} °C` : ''}.\n• RAM: ${metrics.ramUsedGb} GB used of ${metrics.ramTotalGb} GB (${metrics.ramUsagePct}%).\n• GPU: ${metrics.targetHardware.gpu} — ${metrics.targetHardware.vramAllocatedGb} GB VRAM allocated of ${metrics.targetHardware.vramTotalGb} GB total${metrics.targetHardware.vramFreeGb !== null ? ` (${metrics.targetHardware.vramFreeGb} GB free)` : ''}${metrics.targetHardware.gpuTempC ? `, ${metrics.targetHardware.gpuTempC} °C` : ''}.\n• Uptime: ${Math.floor(metrics.uptimeSec / 3600)}h ${Math.floor((metrics.uptimeSec % 3600) / 60)}m.`;
    } catch {
      // Telemetry probe error handled gracefully
    }
  }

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
  } else if (risk.action === 'read_system' && !isHardwareQuery) {
    const m = getRealSystemMetrics(state);
    toolActions.push({
      name: 'read_system_metrics',
      level: 0,
      status: 'executed',
      summary: `CPU ${m.cpuUsagePct}% · RAM ${m.ramUsedGb}/${m.ramTotalGb} GB`,
    });
  }

  // Build live temporal/regional & capability context for grounded, anti-fabrication replies
  const activeCfg = configManager.getConfig();
  const configuredLocale = activeCfg.region?.locale || activeCfg.language || state.voiceSettings.language || 'en-GB';
  const configuredLanguage = activeCfg.language || state.voiceSettings.language || configuredLocale;
  const configuredTimezone = activeCfg.region?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const configuredCountry = resolveCountryCode(undefined, configuredLocale) || undefined;
  const resolutionContext: ResearchResolutionContext = {
    now: new Date(),
    timezone: configuredTimezone,
    locale: configuredLocale,
    language: configuredLanguage,
    country: configuredCountry,
    hasBrowserContext: Boolean(sanitizedBrowserContext),
  };

  const recentHistory = state.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .filter((m) => m.text && !m.errorCode && m.id !== userMsg.id)
    .slice(-10)
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.text }));

  const externalResearchAuthorized = isExternalIntegrationsAuthorized();
  const providerList = searchProviders.listProviders();
  const enabledConfiguredProviders = providerList.filter((p) => p.enabled && p.configured).map((p) => p.name);
  const enabledUnconfiguredProviders = providerList
    .filter((p) => p.enabled && !p.configured)
    .map((p) => `${p.name} (${p.id === 'searxng' ? 'missing endpoint' : p.requiresApiKey ? 'missing API key' : 'not configured'})`);
  const researchCfg = activeCfg.research;
  const autoResearchAllowed = researchCfg?.autoResearchEnabled !== false;
  const fallbackEnabled = researchCfg?.fallbackEnabled !== false;
  const configuredMaxSources = Math.max(1, Math.min(8, Number(researchCfg?.maxSources ?? 4)));

  const capabilitySummary = [
    `External Web Research Authorization: ${externalResearchAuthorized ? 'AUTHORIZED' : 'BLOCKED (disabled in Settings)'}.`,
    `Automatic Web Research: ${autoResearchAllowed ? 'ENABLED' : 'DISABLED'}.`,
    `Configured & enabled search providers: ${enabledConfiguredProviders.length > 0 ? enabledConfiguredProviders.join(', ') : 'NONE'}.`,
    ...(enabledUnconfiguredProviders.length > 0
      ? [`Enabled but unconfigured (skipped): ${enabledUnconfiguredProviders.join(', ')}.`]
      : []),
    'Integrated Electron Browser: strictly user-controlled only (Jarvis cannot autonomously open tabs, navigate, click, type, or search in it; users may attach active page context to chat).',
    'Who can search: Backend-managed Jarvis Universal Web Research runs automatically for qualifying turns for both J.A.R.V.I.S. and J.O.C.A.S.T.A., regardless of local model tool-calling support.',
  ].join('\n');

  const regionalContext = {
    now: resolutionContext.now,
    locale: configuredLocale,
    language: configuredLanguage,
    timezone: configuredTimezone,
    country: configuredCountry,
    capabilitySummary,
  };

  // Research Decision Engine (history-aware using recent user-only turns) + Networked Memory Retrieval + Real Web Research Tool
  const resolvedResearch = resolveResearchDecisionWithHistory(trimmed, recentHistory, resolutionContext);
  const researchDecision = resolvedResearch.decision;
  const effectiveResearchQuery = resolvedResearch.effectiveQuery || trimmed;
  const resolvedFreshness = resolvedResearch.freshness ?? inferSearchFreshness(effectiveResearchQuery);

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
  let researchMeta: ChatMessage['researchMeta'] = undefined;
  const requestedCount = extractRequestedResultCount(trimmed);
  const effectiveMaxSources = Math.max(
    configuredMaxSources,
    Math.min(8, requestedCount ?? configuredMaxSources)
  );
  const searchLang = resolveLanguageCode(configuredLocale) ?? resolveLanguageCode(configuredLanguage) ?? undefined;

  if (researchDecision.needsWeb && !isHardwareQuery && autoResearchAllowed) {
    const researchStart = Date.now();
    if (!externalResearchAuthorized) {
      const blockedReason = 'External web research is disabled (externalIntegrationsAuthorized is false in settings).';
      toolActions.push({
        name: 'web_research',
        level: 0,
        status: 'blocked',
        summary: `Skipped external web research: ${blockedReason}`,
      });
      researchContextBlock = formatResearchBlockedContext(blockedReason);
      researchMeta = {
        needed: true,
        status: 'blocked',
        executionStatus: 'blocked_policy',
        query: effectiveResearchQuery,
        freshness: resolvedFreshness,
        locale: configuredLocale,
        country: configuredCountry,
        reason: researchDecision.reason,
        providersUsed: [],
        attemptedProviders: [],
        emptyProviders: [],
        skippedProviders: [],
        fallbackUsed: false,
        sources: [],
        errors: [{ provider: 'policy', code: 'blocked_policy', message: blockedReason }],
        durationMs: Date.now() - researchStart,
      };
    } else {
      const report = await researchAgent.runResearch(trimmed, {
        maxSources: effectiveMaxSources,
        fetchPages: true,
        fallbackEnabled,
        overrideQuery: effectiveResearchQuery,
        resolutionContext,
        signal: chatAbortController.signal,
        searchOptions: {
          ...(resolvedFreshness ? { freshness: resolvedFreshness } : {}),
          ...(searchLang ? { language: configuredLocale } : {}),
          ...(configuredCountry ? { country: configuredCountry } : {}),
        },
      });
      if (chatAbortController.signal.aborted) {
        if (isCurrentChatRun() && store.getState().jarvisState === 'THINKING') {
          store.update((draft) => {
            draft.jarvisState = 'IDLE';
          });
          syncClients();
        }
        if (!res.headersSent) {
          res.status(499).json({
            error: 'Chat request cancelled during web research.',
            errorCode: 'aborted',
            cancelled: true,
            state: enrichStateWithSecurity(),
          });
        }
        return;
      }
      const failedEmpty =
        report.sources.length === 0 &&
        (report.executionStatus === 'not_configured' ||
          report.executionStatus === 'provider_error' ||
          report.executionStatus === 'network_error' ||
          report.executionStatus === 'timeout' ||
          report.executionStatus === 'authentication_error' ||
          report.executionStatus === 'rate_limited' ||
          report.executionStatus === 'cancelled' ||
          (!report.executionStatus && report.unverified.length > 0));
      const noResultsOnly = report.sources.length === 0 && report.executionStatus === 'no_results';
      const structuredErrors = (report.providerErrors ?? []).map((err) => ({
        provider: err.provider,
        code: err.errorCode,
        message: err.message,
      }));
      const nonProviderWarnings = report.unverified
        .filter((errStr) => !/^Provider .+ failed: /.test(errStr) && !/skipped \(/i.test(errStr))
        .map((errStr) => ({
          provider: 'search',
          code: classifyResearchError({ message: errStr }),
          message: errStr,
        }));
      const mergedErrors = [...structuredErrors, ...nonProviderWarnings].slice(0, 6);
      const executionStatus =
        report.executionStatus ??
        (report.sources.length > 0
          ? report.unverified.length > 0
            ? 'partial_results'
            : 'executed'
          : failedEmpty
            ? 'provider_error'
            : 'no_results');
      const legacyStatus: NonNullable<ChatMessage['researchMeta']>['status'] =
        report.sources.length > 0
          ? executionStatus === 'partial_results'
            ? 'partial'
            : 'ok'
          : executionStatus === 'blocked_policy'
            ? 'blocked'
            : 'failed';

      toolActions.push({
        name: 'web_research',
        level: 0,
        status: failedEmpty ? 'blocked' : 'executed',
        summary: failedEmpty
          ? `0 source(s) retrieved (status: ${executionStatus}; attempted: ${(report.attemptedProviders ?? []).join(', ') || 'none'}): ${report.unverified[0] || report.summary}`
          : noResultsOnly
            ? `0 source(s) matched (attempted: ${(report.attemptedProviders ?? []).join(', ') || 'none'}).`
            : `${report.sources.length} source(s) retrieved (${report.providersUsed.join(', ') || 'none'}).`,
      });
      researchContextBlock = formatResearchContextForPrompt(report, effectiveMaxSources);
      researchMeta = {
        needed: true,
        status: legacyStatus,
        executionStatus,
        query: report.effectiveQuery || effectiveResearchQuery,
        freshness: resolvedFreshness,
        locale: configuredLocale,
        country: configuredCountry,
        reason: researchDecision.reason,
        providersUsed: report.providersUsed,
        attemptedProviders: report.attemptedProviders ?? [],
        emptyProviders: report.emptyProviders ?? [],
        skippedProviders: (report.skippedProviders ?? []).map((s) => ({
          provider: s.provider,
          code: s.errorCode,
          message: s.message,
        })),
        fallbackUsed:
          report.fallbackUsed ??
          (report.providersUsed.length > 1 || (report.sources.length > 0 && report.unverified.length > 0)),
        sources: report.sources.slice(0, effectiveMaxSources).map((s) => ({
          title: s.title,
          url: s.url,
          domain: s.domain,
          snippet: (s.excerpt || '').slice(0, 260),
          publishedAt: s.publishedAt ?? null,
          qualityTier:
            s.qualityTier === 'official' || s.qualityTier === 'academic'
              ? 'primary'
              : s.qualityTier === 'reputable'
                ? 'secondary'
                : s.qualityTier === 'community'
                  ? 'community'
                  : 'unknown',
        })),
        errors: mergedErrors,
        summary: report.summary,
        durationMs: Date.now() - researchStart,
      };
      if (report.sources.length > 0) {
        const citationLines = formatResearchCitations(report, effectiveMaxSources);
        fallbackResearchSummary = `${report.summary}\n\nSources:\n${citationLines.join('\n')}`;
      } else {
        const errDetails = report.unverified.length > 0 ? `\n\nRetrieval notes:\n${report.unverified.map((e) => `- ${e}`).join('\n')}` : '';
        fallbackResearchSummary = `${report.summary}${errDetails}`;
      }
    }
  } else if (researchDecision.needsWeb && !isHardwareQuery && !autoResearchAllowed) {
    researchMeta = {
      needed: true,
      status: 'blocked',
      executionStatus: 'blocked_policy',
      query: effectiveResearchQuery,
      freshness: resolvedFreshness,
      locale: configuredLocale,
      country: configuredCountry,
      reason: 'Automatic web research is disabled in Research settings.',
      providersUsed: [],
      attemptedProviders: [],
      emptyProviders: [],
      skippedProviders: [],
      fallbackUsed: false,
      sources: [],
      errors: [{ provider: 'policy', code: 'blocked_policy', message: 'Automatic web research is disabled (autoResearchEnabled is false).' }],
    };
    researchContextBlock = formatResearchBlockedContext(
      'Automatic web research is disabled in Settings (research.autoResearchEnabled is false).'
    );
  } else if (researchDecision.isMetaQuestion) {
    researchMeta = {
      needed: false,
      status: 'skipped',
      executionStatus: 'skipped_intent',
      reason: researchDecision.reason,
      providersUsed: [],
      fallbackUsed: false,
      sources: [],
      errors: [],
    };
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
    if (!shouldPersistVoiceTurn) {
      toolActions.push({
        name: 'memory_extract',
        level: 1,
        status: 'blocked',
        summary: 'Skipped storing memory: voice transcript persistence is disabled in Settings -> Voice.',
      });
    } else {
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
  }

  // Never transmit personal/sensitive memory nodes to cloud providers
  const memoryHitsForPrompt =
    consentDecision.mode === 'cloud' ? filterMemoryHitsForCloud(memoryHits) : memoryHits;

  // browserContextBlock is pre-built, redacted, fenced, and payload-bound for consent before this point.

  const extraContext = [
    liveHardwareContextBlock,
    formatRetrievedMemoryForPrompt(memoryHitsForPrompt),
    `Research Decision: ${researchDecision.mode} — ${researchDecision.reason}`,
    researchContextBlock,
    browserContextBlock,
  ]
    .filter(Boolean)
    .join('\n\n');

  if (chatAbortController.signal.aborted) {
    if (isCurrentChatRun() && store.getState().jarvisState === 'THINKING') {
      store.update((draft) => {
        draft.jarvisState = 'IDLE';
      });
      syncClients();
    }
    if (!res.headersSent) {
      res.status(499).json({
        error: 'Chat request cancelled.',
        errorCode: 'aborted',
        cancelled: true,
        state: enrichStateWithSecurity(),
      });
    }
    return;
  }

  const targetProvider: 'ollama' | 'cloud' =
    isManualMode && (route.provider === 'ollama' || route.provider === 'cloud')
      ? route.provider
      : consentDecision.mode === 'local'
        ? 'ollama'
        : 'cloud';

  const aiResult = await generateJarvisReply({
    state: store.getState(),
    prompt: trimmed,
    agent,
    useProvider: targetProvider,
    providerId: route.providerId,
    modelId: route.modelId,
    history: recentHistory,
    imageBase64,
    imageMimeType,
    extraContext,
    regionalContext,
    allowCloudFallback: false,
    signal: chatAbortController.signal,
    keepAlive: state.routingConfig.ollamaKeepAlive,
    contextWindow: state.routingConfig.defaultContextWindow,
    thinkMode: state.routingConfig.ollamaThinkMode,
    initialTimeoutMs: state.routingConfig.ollamaInitialTimeoutMs,
    stallTimeoutMs: state.routingConfig.ollamaStallTimeoutMs,
  });

  const checkedAt = new Date().toISOString();

  if (!aiResult.ok) {
    store.update((draft) => {
      const m = draft.models.find((item) => item.id === route.modelId);
      if (m) {
        m.lastCheckedAt = checkedAt;
        m.lastLatencyMs = aiResult.latencyMs;
        m.lastError = aiResult.error;
      }
      if (aiResult.errorCode === 'connection_failed' && aiResult.providerId === 'ollama') {
        draft.routingConfig.lastOllamaStatus = 'offline';
        draft.routingConfig.lastOllamaError = aiResult.error;
      }
    });

    // If real web research or local hardware probe succeeded, return the honest telemetry/citation report
    // while explicitly preserving the underlying model error as fallbackWarning so failures are never hidden.
    const fallbackOfflineText = fallbackHardwareSummary || fallbackResearchSummary;
    if (fallbackOfflineText && aiResult.errorCode !== 'aborted') {
      const fallbackWarning = {
        message: aiResult.error,
        errorCode: aiResult.errorCode,
        retryable: aiResult.retryable,
        providerId: aiResult.providerId,
        modelId: route.modelId,
      };
      const groundedMsg: ChatMessage = {
        id: `msg-${crypto.randomUUID().slice(0, 8)}`,
        role: 'assistant',
        text: fallbackOfflineText,
        timestamp: checkedAt,
        agentId: 'agent-main',
        agentName: 'J.A.R.V.I.S.',
        source: safeSource,
        ...(shouldPersistVoiceTurn ? {} : { ephemeral: true }),
        routing: {
          ...route,
          errorCode: aiResult.errorCode,
          executedBy: fallbackHardwareSummary ? 'local:hardware_telemetry' : 'local:web_research',
        },
        fallbackWarning,
        researchMeta,
        toolActions,
      };
      store.update((draft) => {
        draft.messages.push(groundedMsg);
        draft.jarvisState = 'IDLE';
      });
      syncClients();
      res.json({
        message: groundedMsg,
        warning: aiResult.error,
        modelErrorCode: aiResult.errorCode,
        modelRetryable: aiResult.retryable,
        fallbackWarning,
        state: enrichStateWithSecurity(),
      });
      return;
    }

    if (chatAbortController.signal.aborted || aiResult.errorCode === 'aborted') {
      if (isCurrentChatRun() && store.getState().jarvisState === 'THINKING') {
        store.update((draft) => {
          draft.jarvisState = 'IDLE';
        });
        syncClients();
      }
      if (!res.headersSent) {
        res.status(499).json({
          error: aiResult.error || 'Chat request cancelled.',
          errorCode: 'aborted',
          cancelled: true,
          state: enrichStateWithSecurity(),
        });
      }
      return;
    }

    const errMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: aiResult.error,
      timestamp: checkedAt,
      agentId: agent.id,
      agentName: agent.name,
      source: safeSource,
      ...(shouldPersistVoiceTurn ? {} : { ephemeral: true }),
      routing: { ...route, errorCode: aiResult.errorCode },
      errorCode: aiResult.errorCode,
      retryable: aiResult.retryable,
      researchMeta,
      toolActions,
    };
    store.update((draft) => {
      draft.messages.push(errMsg);
      if (isCurrentChatRun()) {
        draft.jarvisState = 'ERROR';
      }
    });
    syncClients();
    if (!res.headersSent) {
      const httpStatus =
        aiResult.errorCode === 'timeout'
          ? 504
          : aiResult.errorCode === 'model_not_found' ||
              aiResult.errorCode === 'not_installed' ||
              aiResult.errorCode === 'insufficient_memory'
            ? 409
            : aiResult.errorCode === 'invalid_config'
              ? 400
              : 502;
      res.status(httpStatus).json({
        error: aiResult.error,
        errorCode: aiResult.errorCode,
        retryable: aiResult.retryable,
        routing: { ...route, errorCode: aiResult.errorCode },
        message: errMsg,
        state: enrichStateWithSecurity(),
      });
    }
    return;
  }

  // Selective non-sensitive background extraction for preferences/decisions/procedures
  if (!isExplicitRememberRequest(trimmed) && shouldPersistVoiceTurn) {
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
    timestamp: checkedAt,
    agentId: agent.id,
    agentName: agent.name,
    source: safeSource,
    ...(shouldPersistVoiceTurn ? {} : { ephemeral: true }),
    routing: {
      ...route,
      providerId: aiResult.providerId,
      requestedModelId: aiResult.requestedModelId || route.modelId,
      actualModelId: aiResult.actualModelId,
      executedBy: aiResult.executedBy,
      modelName: aiResult.executedBy.startsWith('cloud-fallback:')
        ? `${aiResult.executedBy.replace('cloud-fallback:', '')} (Cloud Fallback)`
        : route.modelName,
      provider: aiResult.providerId === 'ollama' ? 'ollama' : 'cloud',
    },
    researchMeta,
    toolActions,
  };

  store.update((draft) => {
    const m = draft.models.find((item) => item.id === route.modelId);
    if (m) {
      m.lastCheckedAt = checkedAt;
      m.lastLatencyMs = aiResult.latencyMs;
      m.lastError = null;
      m.availabilityStatus = 'available';
      if (aiResult.executedBy.startsWith('ollama:')) {
        draft.routingConfig.lastOllamaStatus = 'running';
        draft.routingConfig.lastOllamaError = null;
      }
    }
    draft.messages.push(replyMsg);
    if (isCurrentChatRun()) {
      draft.jarvisState = 'IDLE';
    }
  });
  store.addAudit(
    agent.name,
    risk.action,
    risk.level,
    'allowed',
    `Executed via ${aiResult.executedBy} (${route.complexity}, ${aiResult.latencyMs} ms)`
  );
  syncClients();
  res.json({
    message: replyMsg,
    latencyMs: aiResult.latencyMs,
    browserContextNotice: sanitizedBrowserContext?.truncatedReason,
    browserContextMeta: userMsg.browserContext
      ? {
          ...userMsg.browserContext,
          processingMode: consentDecision.mode,
        }
      : undefined,
    state: enrichStateWithSecurity(),
  });
  } catch (err) {
    if (chatAbortController.signal.aborted) {
      if (isCurrentChatRun() && store.getState().jarvisState === 'THINKING') {
        store.update((draft) => {
          draft.jarvisState = 'IDLE';
        });
        syncClients();
      }
      if (!res.headersSent) {
        res.status(499).json({
          error: 'Chat request cancelled.',
          errorCode: 'aborted',
          cancelled: true,
          state: enrichStateWithSecurity(),
        });
      }
      return;
    }
    const detail = err instanceof Error ? err.message : String(err || 'Unexpected error during chat execution.');
    console.error('[Chat] Unexpected error during /api/chat execution:', err);
    const errMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      text: `Erro inesperado ao processar o pedido: ${detail}`,
      timestamp: new Date().toISOString(),
      agentId: agent.id,
      agentName: agent.name,
      source: safeSource,
      ...(shouldPersistVoiceTurn ? {} : { ephemeral: true }),
      routing: { ...previewRoute, errorCode: 'provider_error' },
      errorCode: 'provider_error',
      retryable: true,
    };
    store.update((draft) => {
      draft.messages.push(errMsg);
      if (isCurrentChatRun()) {
        draft.jarvisState = 'ERROR';
      }
    });
    store.addAudit(agent.name, 'chat_execution_error', 0, 'system', detail);
    syncClients();
    if (!res.headersSent) {
      res.status(500).json({
        error: errMsg.text,
        errorCode: 'provider_error',
        retryable: true,
        message: errMsg,
        state: enrichStateWithSecurity(),
      });
    }
  } finally {
    if (isCurrentChatRun() && store.getState().jarvisState === 'THINKING') {
      store.update((draft) => {
        draft.jarvisState = 'IDLE';
      });
      syncClients();
    }
  }
});

// --- Approvals (Cryptographically Bound Real Execution Engine) ---
app.post('/api/approvals/:id/decide', async (req: AuthenticatedRequest, res) => {
  const idRes = validateIdentifier(req.params.id, 'approval id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const rawBody = (req.body ?? {}) as Record<string, unknown>;
  const { decision, expectedDigest, payload } = rawBody as {
    decision?: 'approved' | 'rejected';
    expectedDigest?: string;
    payload?: Record<string, unknown>;
  };
  if (decision !== 'approved' && decision !== 'rejected') {
    res.status(400).json({ error: 'decision must be approved or rejected.' });
    return;
  }
  const principal = buildPrincipal(req);
  const result = await approvalEngine.decide({
    id: idRes.value,
    decision,
    principal,
    expectedDigest: typeof expectedDigest === 'string' ? expectedDigest : undefined,
    payloadOverride: payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : undefined,
    fieldOverrides: {
      action: rawBody.action,
      target: rawBody.target,
      expiresAt: rawBody.expiresAt,
      riskLevel: rawBody.riskLevel,
      level: rawBody.level,
      source: rawBody.source,
      agentId: rawBody.agentId,
    },
  });

  const resumeOutcome = result.approval
    ? await orchestrator.handleApprovalDecision({
        approval: result.approval,
        decisionResult: result,
        principal,
      })
    : { handled: false, resumed: false };

  if (result.approval) {
    await expansionHandles.onApprovalDecision(result.approval, decision);
  }

  syncClients();
  res.status(result.httpStatus).json({
    ok: result.ok,
    code: result.code,
    error: result.error,
    approval: result.approval,
    execution: result.execution,
    orchestratorTask: resumeOutcome.task,
    orchestratorResumed: resumeOutcome.resumed,
    state: enrichStateWithSecurity(),
  });
});

app.post('/api/approvals/:id/cancel', async (req: AuthenticatedRequest, res) => {
  const idRes = validateIdentifier(req.params.id, 'approval id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const principal = buildPrincipal(req);
  const result = approvalEngine.cancel(idRes.value, principal);
  const resumeOutcome = result.approval
    ? await orchestrator.handleApprovalDecision({
        approval: result.approval,
        decisionResult: result,
        principal,
      })
    : { handled: false, resumed: false };
  if (result.approval) {
    await expansionHandles.onApprovalDecision(result.approval, 'cancelled');
  }
  syncClients();
  res.status(result.httpStatus).json({
    ok: result.ok,
    code: result.code,
    error: result.error,
    approval: result.approval,
    orchestratorTask: resumeOutcome.task,
    orchestratorResumed: resumeOutcome.resumed,
    state: enrichStateWithSecurity(),
  });
});

// --- Permission Rules & Voice/Appearance Settings ---
app.put('/api/permissions/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'permission rule id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const validated = validatePermissionRuleUpdate(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  let found = false;
  store.update((draft) => {
    const rule = draft.permissionRules.find((r) => r.id === idRes.value);
    if (rule) {
      found = true;
      if (validated.value.level !== undefined) rule.level = validated.value.level;
      if (validated.value.autoExecute !== undefined) rule.autoExecute = validated.value.autoExecute;
    }
  });
  if (!found) {
    res.status(404).json({ error: 'Permission rule not found.' });
    return;
  }
  store.addAudit('Settings', 'update_permission_rule', 2, 'system', `Updated permission rule ${idRes.value}.`);
  syncClients();
  res.json(store.getState());
});

app.put('/api/settings/voice', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const validated = validateVoiceSettingsPatch(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  const current = store.getState().voiceSettings;
  const nextMerged = { ...current, ...validated.value };
  // If engine changed without explicit modelId, reset to a safe compatible default instead of failing.
  if (validated.value.sttEngine && !('sttModelId' in validated.value)) {
    const check = validateVoiceModelForEngine(nextMerged.sttModelId || '', validated.value.sttEngine, 'stt');
    if (!check.ok) {
      nextMerged.sttModelId = validated.value.sttEngine === 'whisper-cpp' ? 'whisper-small-q5' : 'default';
      validated.value.sttModelId = nextMerged.sttModelId;
    }
  }
  if (validated.value.ttsEngine && !('ttsModelId' in validated.value)) {
    const check = validateVoiceModelForEngine(
      nextMerged.ttsModelId || '',
      validated.value.ttsEngine,
      'tts',
      (id) => voiceModelManager.getModelEntry(id)
    );
    if (!check.ok) {
      nextMerged.ttsModelId =
        validated.value.ttsEngine === 'piper'
          ? getDefaultTtsModelForLanguage(nextMerged.language)
          : validated.value.ttsEngine === 'chatterbox-local'
            ? 'chatterbox-multilingual-local'
            : 'default';
      validated.value.ttsModelId = nextMerged.ttsModelId;
    }
  }
  if (nextMerged.sttEngine && nextMerged.sttModelId && nextMerged.sttEngine !== 'web-speech') {
    const compat = validateVoiceModelForEngine(nextMerged.sttModelId, nextMerged.sttEngine, 'stt');
    if (!compat.ok) {
      res.status(400).json({ error: compat.error });
      return;
    }
  }
  if (nextMerged.ttsEngine && nextMerged.ttsModelId && nextMerged.ttsEngine !== 'web-speech' && nextMerged.ttsEngine !== 'espeak') {
    const compat = validateVoiceModelForEngine(
      nextMerged.ttsModelId,
      nextMerged.ttsEngine,
      'tts',
      (id) => voiceModelManager.getModelEntry(id)
    );
    if (!compat.ok) {
      res.status(400).json({ error: compat.error });
      return;
    }
  }

  // Persist into configManager with userOverrides so settings survive server restart (syncStoreWithConfig runs on boot).
  const overrideKeys = Object.keys(validated.value).map((k) => `voice.${k}`);
  const nextConfig = configManager.updateUserPreferences(
    { voice: validated.value as JarvisConfig['voice'] },
    overrideKeys
  );
  syncStoreWithConfig(nextConfig);
  syncClients();
  res.json(store.getState().voiceSettings);
});

// --- Phase 3 / 3.1: Offline STT & TTS Voice Engine + Model Manager API ---

function getVoiceHardwareSnapshot() {
  const hw = store.getState().routingConfig.hardwareProfile;
  const sys = getRealSystemMetrics(store.getState());
  const hasGpu = Boolean(hw.vramGb && hw.vramGb > 0);
  return {
    totalRamGb: hw.ramGb || sys.ramTotalGb || 0,
    availableRamGb: hw.availableRamGb ?? Math.max(0, (sys.ramTotalGb || 0) - (sys.ramUsedGb || 0)),
    cpuModel: sys.cpuModel || hw.cpu || 'CPU',
    cpuUsagePct: sys.cpuUsagePct ?? 0,
    gpuModel: hw.gpu || sys.targetHardware?.gpu || 'Integrated / CPU',
    vramGb: hw.vramGb || 0,
    vramUsedGb: sys.targetHardware?.vramAllocatedGb ?? null,
    hasGpu,
  };
}

function buildProbeLookupMap(probes: Awaited<ReturnType<typeof voiceService.probeEngines>>) {
  const map = new Map<
    string,
    {
      executableFound: boolean;
      compatible: boolean;
      available: boolean;
      version?: string | null;
      meetsPiper15?: boolean | null;
    }
  >();
  for (const p of probes) {
    map.set(`${p.kind}:${p.id}`, {
      executableFound: p.executableFound,
      compatible: p.compatible,
      available: p.available,
      version: p.version ?? null,
      meetsPiper15: p.meetsPiper15 ?? null,
    });
  }
  return map;
}

app.get('/api/voice/status', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const vs = store.getState().voiceSettings;
  const hardware = getVoiceHardwareSnapshot();
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const probes = await voiceService.probeEngines({
    chatterboxEndpoint: vs.chatterboxEndpoint,
    forceRefresh,
  });
  const models = voiceModelManager.getAssessedCatalog(
    {
      totalRamGb: hardware.totalRamGb,
      vramGb: hardware.vramGb,
      hasGpu: hardware.hasGpu,
    },
    buildProbeLookupMap(probes)
  );
  const activePiperModelId =
    vs.ttsEngine === 'piper' && vs.ttsModelId
      ? vs.ttsModelId
      : getDefaultTtsModelForLanguage(vs.language || 'pt-PT');
  res.json({
    ok: true,
    settings: vs,
    hardware,
    storageDir: voiceModelManager.voiceModelsRoot,
    engines: voiceService.getEngineCatalog(),
    probes,
    piperDefaults: voiceService.getPiperRecommendedDefaults(activePiperModelId),
    models,
    jobs: voiceModelManager.listJobs(),
    privacy: {
      offlineFirst: true,
      autoDownloadDisabled: true,
      persistTranscripts: Boolean(vs.persistTranscripts),
      voiceCloningConsent: Boolean(vs.voiceCloningConsent),
    },
  });
});

app.get('/api/voice/models', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const vs = store.getState().voiceSettings;
  const hardware = getVoiceHardwareSnapshot();
  const probes = await voiceService.probeEngines({
    chatterboxEndpoint: vs.chatterboxEndpoint,
  });
  res.json({
    ok: true,
    storageDir: voiceModelManager.voiceModelsRoot,
    catalogMeta: voiceModelManager.getCatalogMeta(),
    models: voiceModelManager.getAssessedCatalog(
      {
        totalRamGb: hardware.totalRamGb,
        vramGb: hardware.vramGb,
        hasGpu: hardware.hasGpu,
      },
      buildProbeLookupMap(probes)
    ),
    jobs: voiceModelManager.listJobs(),
  });
});

app.get('/api/voice/library', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const state = store.getState();
  const vs = state.voiceSettings;
  const hardware = getVoiceHardwareSnapshot();
  const probes = await voiceService.probeEngines({
    chatterboxEndpoint: vs.chatterboxEndpoint,
    forceRefresh: req.query.refresh === '1' || req.query.refresh === 'true',
  });
  const assessed = voiceModelManager.getAssessedCatalog(
    {
      totalRamGb: hardware.totalRamGb,
      vramGb: hardware.vramGb,
      hasGpu: hardware.hasGpu,
    },
    buildProbeLookupMap(probes)
  );
  const kindFilter = req.query.kind === 'stt' || req.query.kind === 'tts' ? req.query.kind : 'tts';
  const scoped = kindFilter === 'tts' ? assessed.filter((m) => m.kind === 'tts') : assessed.filter((m) => m.kind === 'stt');
  const filtered = filterAndSortVoiceLibrary(scoped, {
    query: typeof req.query.q === 'string' ? req.query.q : undefined,
    language: typeof req.query.language === 'string' ? req.query.language : undefined,
    variant: typeof req.query.variant === 'string' ? req.query.variant : undefined,
    gender: typeof req.query.gender === 'string' ? (req.query.gender as VoiceGender | 'all') : 'all',
    quality: typeof req.query.quality === 'string' ? (req.query.quality as PiperQualityLevel | 'all') : 'all',
    sizeBucket:
      req.query.sizeBucket === 'small' || req.query.sizeBucket === 'medium' || req.query.sizeBucket === 'large'
        ? req.query.sizeBucket
        : 'all',
    installFilter:
      req.query.installFilter === 'installed' || req.query.installFilter === 'available'
        ? req.query.installFilter
        : 'all',
    sortBy:
      req.query.sortBy === 'quality' || req.query.sortBy === 'name' || req.query.sortBy === 'size'
        ? req.query.sortBy
        : 'language',
  });

  const agentUsage: Record<string, Array<{ id: string; name: string; viaGlobal: boolean }>> = {};
  for (const m of filtered) {
    const usage = getAgentsUsingModel(m.id, state.agents, state.agentVoiceConfigs, vs);
    if (usage.length > 0) agentUsage[m.id] = usage;
  }
  const partialDownloads: Record<string, number> = {};
  for (const m of filtered) {
    const partial = voiceModelManager.getPartialDownloadBytes(m.id);
    if (partial > 0) partialDownloads[m.id] = partial;
  }

  res.json({
    ok: true,
    storageDir: voiceModelManager.voiceModelsRoot,
    catalogMeta: voiceModelManager.getCatalogMeta(),
    piperProbe: probes.find((p) => p.kind === 'tts' && p.id === 'piper') ?? null,
    models: filtered,
    agentUsage,
    partialDownloads,
    jobs: voiceModelManager.listJobs(),
  });
});

app.post('/api/voice/library/refresh', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const refreshed = await voiceModelManager.refreshOfficialCatalog();
  if (!refreshed.ok) {
    res.status(502).json({
      ok: false,
      error: refreshed.error || 'Não foi possível atualizar o catálogo oficial Piper.',
      catalogMeta: refreshed.meta,
    });
    return;
  }
  store.addAudit(
    'Voice',
    'voice_catalog_refresh',
    1,
    'allowed',
    `Refreshed official Piper voice catalog (${refreshed.addedCount} dynamic entries).`
  );
  res.json({
    ok: true,
    catalogMeta: refreshed.meta,
    addedCount: refreshed.addedCount,
  });
});

app.get('/api/voice/models/:modelId/details', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const check = validateVoiceModelId(req.params.modelId);
  if (!check.ok) {
    res.status(400).json({ ok: false, error: check.error });
    return;
  }
  const entry = voiceModelManager.getModelEntry(check.modelId);
  if (!entry) {
    res.status(404).json({ ok: false, error: `Modelo desconhecido: ${check.modelId}.` });
    return;
  }
  const state = store.getState();
  const hardware = getVoiceHardwareSnapshot();
  const details = voiceModelManager.getModelDetails(check.modelId);
  const compatibility = await voiceService.getModelCompatibility(check.modelId, hardware.availableRamGb);
  const affectedAgents = getAgentsUsingModel(check.modelId, state.agents, state.agentVoiceConfigs, state.voiceSettings);
  res.json({
    ok: true,
    entry,
    details,
    compatibility,
    affectedAgents,
  });
});

app.get('/api/voice/profiles', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const state = store.getState();
  const profiles = getAllVoiceProfiles(state.voiceProfiles);
  const usage: Record<string, Array<{ id: string; name: string }>> = {};
  for (const p of profiles) {
    const usedBy = getAgentsUsingProfile(p.id, state.agents, state.agentVoiceConfigs);
    if (usedBy.length > 0) usage[p.id] = usedBy;
  }
  res.json({ ok: true, profiles, usage });
});

app.post('/api/voice/profiles', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const validated = validateVoiceProfileInput(req.body, { requireName: true });
  if (!validated.ok) {
    res.status(400).json({ ok: false, error: validated.error });
    return;
  }
  const now = new Date().toISOString();
  const profile: VoiceProfile = {
    id: `profile-${crypto.randomUUID().slice(0, 8)}`,
    name: validated.value.name!,
    description: validated.value.description ?? 'Perfil vocal personalizado.',
    isBuiltin: false,
    ...(validated.value.ttsEngine ? { ttsEngine: validated.value.ttsEngine } : {}),
    ...(validated.value.modelId ? { modelId: validated.value.modelId } : {}),
    ...(validated.value.speakerId !== undefined ? { speakerId: validated.value.speakerId } : {}),
    rate: validated.value.rate ?? 1.15,
    volume: validated.value.volume ?? 1.0,
    expressiveness: validated.value.expressiveness ?? 0.55,
    stability: validated.value.stability ?? 0.55,
    noiseScale: validated.value.noiseScale ?? 0.667,
    noiseWidth: validated.value.noiseWidth ?? 0.8,
    sentenceSilence: validated.value.sentenceSilence ?? 0.2,
    audioProcessing: validated.value.audioProcessing ?? { ...DEFAULT_AUDIO_PROCESSING },
    createdAt: now,
    updatedAt: now,
  };
  store.update((draft) => {
    if (!Array.isArray(draft.voiceProfiles)) draft.voiceProfiles = [];
    draft.voiceProfiles.push(profile);
  });
  store.addAudit('Voice', 'voice_profile_create', 1, 'allowed', `Created voice profile "${profile.name}".`);
  syncClients();
  res.status(201).json({ ok: true, profile, profiles: getAllVoiceProfiles(store.getState().voiceProfiles) });
});

app.get('/api/voice/profiles/:id/export', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idCheck = validateVoiceProfileId(req.params.id);
  if (!idCheck.ok) {
    res.status(400).json({ ok: false, error: idCheck.error });
    return;
  }
  const all = getAllVoiceProfiles(store.getState().voiceProfiles);
  const found = all.find((p) => p.id === idCheck.id);
  if (!found) {
    res.status(404).json({ ok: false, error: 'Perfil vocal não encontrado.' });
    return;
  }
  res.json({ ok: true, payload: exportVoiceProfileJson(found) });
});

app.post('/api/voice/profiles/import', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const parsed = parseImportedVoiceProfileJson(req.body);
  if (!parsed.ok) {
    res.status(400).json({ ok: false, error: parsed.error });
    return;
  }
  const now = new Date().toISOString();
  const profile: VoiceProfile = {
    id: `profile-${crypto.randomUUID().slice(0, 8)}`,
    name: parsed.value.name!,
    description: parsed.value.description ?? 'Perfil vocal importado.',
    isBuiltin: false,
    ...(parsed.value.ttsEngine ? { ttsEngine: parsed.value.ttsEngine } : {}),
    ...(parsed.value.modelId ? { modelId: parsed.value.modelId } : {}),
    ...(parsed.value.speakerId !== undefined ? { speakerId: parsed.value.speakerId } : {}),
    rate: parsed.value.rate ?? 1.15,
    volume: parsed.value.volume ?? 1.0,
    expressiveness: parsed.value.expressiveness ?? 0.55,
    stability: parsed.value.stability ?? 0.55,
    noiseScale: parsed.value.noiseScale ?? 0.667,
    noiseWidth: parsed.value.noiseWidth ?? 0.8,
    sentenceSilence: parsed.value.sentenceSilence ?? 0.2,
    audioProcessing: parsed.value.audioProcessing ?? { ...DEFAULT_AUDIO_PROCESSING },
    createdAt: now,
    updatedAt: now,
  };
  store.update((draft) => {
    if (!Array.isArray(draft.voiceProfiles)) draft.voiceProfiles = [];
    draft.voiceProfiles.push(profile);
  });
  store.addAudit('Voice', 'voice_profile_import', 1, 'allowed', `Imported voice profile "${profile.name}".`);
  syncClients();
  res.status(201).json({ ok: true, profile, profiles: getAllVoiceProfiles(store.getState().voiceProfiles) });
});

app.put('/api/voice/profiles/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idCheck = validateVoiceProfileId(req.params.id);
  if (!idCheck.ok) {
    res.status(400).json({ ok: false, error: idCheck.error });
    return;
  }
  if (isBuiltinVoiceProfile(idCheck.id)) {
    res.status(403).json({
      ok: false,
      error: 'Os presets integrados não podem ser alterados diretamente. Duplique o preset para personalizar.',
    });
    return;
  }
  const validated = validateVoiceProfileInput(req.body, { requireName: false });
  if (!validated.ok) {
    res.status(400).json({ ok: false, error: validated.error });
    return;
  }
  let updated: VoiceProfile | null = null;
  store.update((draft) => {
    if (!Array.isArray(draft.voiceProfiles)) draft.voiceProfiles = [];
    const target = draft.voiceProfiles.find((p) => p.id === idCheck.id);
    if (!target) return;
    Object.assign(target, validated.value, { updatedAt: new Date().toISOString() });
    updated = { ...target };
  });
  if (!updated) {
    res.status(404).json({ ok: false, error: 'Perfil vocal não encontrado.' });
    return;
  }
  syncClients();
  res.json({ ok: true, profile: updated, profiles: getAllVoiceProfiles(store.getState().voiceProfiles) });
});

app.delete('/api/voice/profiles/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idCheck = validateVoiceProfileId(req.params.id);
  if (!idCheck.ok) {
    res.status(400).json({ ok: false, error: idCheck.error });
    return;
  }
  if (isBuiltinVoiceProfile(idCheck.id)) {
    res.status(403).json({ ok: false, error: 'Os presets integrados do Jarvis não podem ser eliminados.' });
    return;
  }
  const state = store.getState();
  const affectedAgents = getAgentsUsingProfile(idCheck.id, state.agents, state.agentVoiceConfigs);
  const confirmAgentsInUse = req.body?.confirmAgentsInUse === true || req.query.confirmAgentsInUse === 'true';
  if (affectedAgents.length > 0 && !confirmAgentsInUse) {
    res.status(409).json({
      ok: false,
      affectedAgents,
      error: `Este perfil vocal está em utilização por ${affectedAgents.map((a) => a.name).join(', ')}. Confirme para eliminar e repor a referência desses agentes.`,
    });
    return;
  }
  let removed = false;
  store.update((draft) => {
    if (!Array.isArray(draft.voiceProfiles)) draft.voiceProfiles = [];
    const before = draft.voiceProfiles.length;
    draft.voiceProfiles = draft.voiceProfiles.filter((p) => p.id !== idCheck.id);
    removed = draft.voiceProfiles.length < before;
    if (removed && draft.agentVoiceConfigs) {
      for (const cfg of Object.values(draft.agentVoiceConfigs)) {
        if (cfg && cfg.profileId === idCheck.id) {
          delete cfg.profileId;
          cfg.updatedAt = new Date().toISOString();
        }
      }
    }
  });
  if (!removed) {
    res.status(404).json({ ok: false, error: 'Perfil vocal não encontrado.' });
    return;
  }
  store.addAudit('Voice', 'voice_profile_delete', 1, 'allowed', `Deleted voice profile ${idCheck.id}.`);
  syncClients();
  res.json({ ok: true, deletedId: idCheck.id, profiles: getAllVoiceProfiles(store.getState().voiceProfiles) });
});

app.get('/api/voice/agents', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const state = store.getState();
  const configs = state.agentVoiceConfigs ?? {};
  const allProfiles = getAllVoiceProfiles(state.voiceProfiles);
  const resolved = state.agents.map((agent) => ({
    agentId: agent.id,
    agentName: agent.name,
    role: agent.role,
    isCustom: Boolean(agent.isCustom),
    config: configs[agent.id] ?? null,
    effective: resolveEffectiveVoiceParams({
      agentId: agent.id,
      globalSettings: state.voiceSettings,
      agentConfig: configs[agent.id] ?? null,
      profiles: allProfiles,
      modelInstalled: (modelId) => voiceModelManager.resolveInstalledModel(modelId).installed,
    }),
  }));
  res.json({ ok: true, agents: resolved, configs, profiles: allProfiles });
});

app.put('/api/voice/agents/:agentId', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.agentId, 'agent id');
  if (!idRes.ok) {
    res.status(400).json({ ok: false, error: idRes.error });
    return;
  }
  const state = store.getState();
  const agent = state.agents.find((a) => a.id === idRes.value);
  if (!agent) {
    res.status(404).json({ ok: false, error: 'Agente não encontrado.' });
    return;
  }
  const validated = validateAgentVoiceConfigInput(req.body);
  if (!validated.ok) {
    res.status(400).json({ ok: false, error: validated.error });
    return;
  }
  if (validated.value.profileId) {
    const allProfiles = getAllVoiceProfiles(state.voiceProfiles);
    if (!allProfiles.some((p) => p.id === validated.value.profileId)) {
      res.status(400).json({ ok: false, error: `Perfil vocal "${validated.value.profileId}" não encontrado.` });
      return;
    }
  }
  if (validated.value.ttsEngine && validated.value.modelId && validated.value.ttsEngine !== 'web-speech' && validated.value.ttsEngine !== 'espeak') {
    const compat = validateVoiceModelForEngine(
      validated.value.modelId,
      validated.value.ttsEngine,
      'tts',
      (id) => voiceModelManager.getModelEntry(id)
    );
    if (!compat.ok) {
      res.status(400).json({ ok: false, error: compat.error });
      return;
    }
  }

  let saved: AgentVoiceConfig | null = null;
  store.update((draft) => {
    if (!draft.agentVoiceConfigs || typeof draft.agentVoiceConfigs !== 'object') {
      draft.agentVoiceConfigs = {};
    }
    const existing = draft.agentVoiceConfigs[idRes.value];
    const next: AgentVoiceConfig = {
      ...(existing ?? { agentId: idRes.value }),
      ...validated.value,
      agentId: idRes.value,
      updatedAt: new Date().toISOString(),
    };
    if (req.body?.modelId === null || req.body?.modelId === '') delete next.modelId;
    if (req.body?.profileId === null || req.body?.profileId === '') delete next.profileId;
    if (req.body?.fallbackModelId === null || req.body?.fallbackModelId === '') delete next.fallbackModelId;
    if (req.body?.overrides === null) delete next.overrides;
    draft.agentVoiceConfigs[idRes.value] = next;
    saved = next;
  });

  const nextState = store.getState();
  const effective = resolveEffectiveVoiceParams({
    agentId: idRes.value,
    globalSettings: nextState.voiceSettings,
    agentConfig: saved,
    profiles: getAllVoiceProfiles(nextState.voiceProfiles),
    modelInstalled: (modelId) => voiceModelManager.resolveInstalledModel(modelId).installed,
  });
  store.addAudit('Voice', 'agent_voice_update', 1, 'allowed', `Updated voice config for agent "${agent.name}".`);
  syncClients();
  res.json({ ok: true, config: saved, effective });
});

app.delete('/api/voice/agents/:agentId', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.agentId, 'agent id');
  if (!idRes.ok) {
    res.status(400).json({ ok: false, error: idRes.error });
    return;
  }
  store.update((draft) => {
    if (draft.agentVoiceConfigs && draft.agentVoiceConfigs[idRes.value]) {
      delete draft.agentVoiceConfigs[idRes.value];
    }
  });
  syncClients();
  res.json({ ok: true, agentId: idRes.value, resetToGlobal: true });
});

app.post('/api/voice/models/download', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId : '';
  const replaceExisting = req.body?.replaceExisting === true;
  const resume = req.body?.resume !== false;
  const result = voiceModelManager.startDownload(modelId, { replaceExisting, resume });
  if (!result.ok) {
    res.status(result.statusCode).json({ ok: false, error: result.error });
    return;
  }
  store.addAudit(
    'Voice',
    'voice_model_download',
    1,
    'allowed',
    result.alreadyInstalled
      ? `Voice model ${result.job.modelId} already available locally.`
      : result.alreadyRunning
        ? `Voice model download ${result.job.modelId} already running.`
        : `Started user-requested voice model download: ${result.job.modelId}.`
  );
  res.status(result.alreadyRunning || result.alreadyInstalled ? 200 : 202).json({
    ok: true,
    alreadyRunning: Boolean(result.alreadyRunning),
    alreadyInstalled: Boolean(result.alreadyInstalled),
    job: result.job,
    jobs: voiceModelManager.listJobs(),
  });
});

app.post('/api/voice/models/download/cancel', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId : '';
  const preservePartial = req.body?.preservePartial === true;
  const result = voiceModelManager.cancelDownload(modelId, { preservePartial });
  if (!result.ok) {
    res.status(400).json({ ok: false, error: result.error || 'Identificador inválido.' });
    return;
  }
  if (result.cancelled) {
    store.addAudit(
      'Voice',
      'voice_model_download_cancel',
      1,
      'allowed',
      `Cancelled voice model download: ${result.job?.modelId ?? modelId}.`
    );
  }
  res.json({
    ok: true,
    cancelled: result.cancelled,
    job: result.job ?? null,
    jobs: voiceModelManager.listJobs(),
  });
});

app.post('/api/voice/models/delete', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId : '';
  const confirmed = req.body?.confirmed === true;
  const confirmAgentsInUse = req.body?.confirmAgentsInUse === true;
  const check = validateVoiceModelId(modelId);
  if (!check.ok) {
    res.status(400).json({ ok: false, error: check.error });
    return;
  }
  const state = store.getState();
  const affectedAgents = getAgentsUsingModel(check.modelId, state.agents, state.agentVoiceConfigs, state.voiceSettings);
  const result = voiceModelManager.deleteModel(check.modelId, confirmed, {
    affectedAgents,
    confirmAgentsInUse,
  });
  if (!result.ok) {
    res.status(result.statusCode).json({
      ok: false,
      error: result.error,
      ...(result.affectedAgents ? { affectedAgents: result.affectedAgents } : {}),
    });
    return;
  }
  store.addAudit('Voice', 'voice_model_delete', 2, 'allowed', `Deleted local voice model ${result.modelId}.`);
  const vs = store.getState().voiceSettings;
  const hardware = getVoiceHardwareSnapshot();
  const probes = await voiceService.probeEngines({ chatterboxEndpoint: vs.chatterboxEndpoint });
  res.json({
    ok: true,
    modelId: result.modelId,
    models: voiceModelManager.getAssessedCatalog(
      {
        totalRamGb: hardware.totalRamGb,
        vramGb: hardware.vramGb,
        hasGpu: hardware.hasGpu,
      },
      buildProbeLookupMap(probes)
    ),
    jobs: voiceModelManager.listJobs(),
  });
});

app.post('/api/voice/stt/transcribe', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const vs = store.getState().voiceSettings;
  if (vs.micKilled && req.body?.source !== 'file') {
    res.status(403).json({ ok: false, errorCode: 'mic_killed', error: 'Microfone desativado pelo interruptor de segurança.' });
    return;
  }
  const rawBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
  if (!rawBase64) {
    res.status(400).json({ ok: false, errorCode: 'invalid_audio', error: 'Áudio em base64 obrigatório.' });
    return;
  }
  if (rawBase64.length > 16_500_000) {
    res.status(413).json({ ok: false, errorCode: 'audio_too_large', error: 'Áudio excede o limite máximo permitido (~12 MB WAV).' });
    return;
  }
  const mimeType = sanitizeAudioMimeType(req.body?.mimeType);
  if (!mimeType) {
    res.status(400).json({ ok: false, errorCode: 'unsupported_format', error: 'Formato de áudio inválido.' });
    return;
  }
  const engineId = (['web-speech', 'whisper-cpp', 'sherpa-onnx'].includes(req.body?.engineId)
    ? req.body.engineId
    : vs.sttEngine || 'whisper-cpp') as SttEngineId;
  if (engineId === 'sherpa-onnx') {
    res.status(422).json({
      ok: false,
      errorCode: 'engine_not_implemented',
      error: 'Sherpa-ONNX ainda não está disponível (em preparação). Selecione Whisper.cpp ou Web Speech.',
    });
    return;
  }
  const audioBuffer = Buffer.from(rawBase64, 'base64');
  const modelId = typeof req.body?.modelId === 'string' && req.body.modelId.trim()
    ? req.body.modelId.trim()
    : vs.sttModelId || 'whisper-small-q5';
  const languageMode = (req.body?.languageMode === 'auto' || req.body?.languageMode === 'manual'
    ? req.body.languageMode
    : vs.sttLanguageMode || 'manual') as SttLanguageMode;
  const language = (typeof req.body?.language === 'string' && (STT_REQUEST_LANGUAGES as readonly string[]).includes(req.body.language)
    ? req.body.language
    : vs.language || 'pt-PT') as VoiceLanguageCode;
  const quality = (['fast', 'balanced', 'accurate'].includes(req.body?.quality)
    ? req.body.quality
    : vs.sttQuality || 'balanced') as SttQualityProfile;
  const hasExplicitRequestId =
    req.body?.requestId !== undefined && req.body?.requestId !== null && req.body?.requestId !== '';
  let requestId: string;
  if (hasExplicitRequestId) {
    const reqIdCheck = validateVoiceRequestId(req.body.requestId);
    if (!reqIdCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'invalid_request_id', error: reqIdCheck.error });
      return;
    }
    requestId = reqIdCheck.requestId;
  } else {
    requestId = `stt-${crypto.randomUUID().slice(0, 8)}`;
  }

  const result = await voiceService.transcribeAudio({
    requestId,
    audioBuffer,
    mimeType,
    engineId,
    modelId,
    languageMode,
    language,
    quality,
    useCpuFallback: Boolean(req.body?.useCpuFallback ?? vs.sttUseCpuFallback),
  });
  res.status(result.ok ? 200 : 422).json(result);
});

app.post('/api/voice/stt/cancel', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const rawReqId = req.body?.requestId;
  const hasExplicitRequestId = rawReqId !== undefined && rawReqId !== null && rawReqId !== '';
  let requestId: string | undefined;
  if (hasExplicitRequestId) {
    const reqIdCheck = validateVoiceRequestId(rawReqId);
    if (!reqIdCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'invalid_request_id', error: reqIdCheck.error });
      return;
    }
    requestId = reqIdCheck.requestId;
  }
  const cancelledCount = voiceService.cancelStt(requestId);
  res.json({ ok: true, cancelledCount });
});

app.post('/api/voice/tts/synthesize', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const state = store.getState();
  const vs = state.voiceSettings;
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  const rawAgentId = typeof req.body?.agentId === 'string' && req.body.agentId.trim() ? req.body.agentId.trim() : null;
  const rawProfileId = typeof req.body?.profileId === 'string' && req.body.profileId.trim() ? req.body.profileId.trim() : null;
  const rawSpeakerId =
    typeof req.body?.speakerId === 'number' && Number.isInteger(req.body.speakerId) && req.body.speakerId >= 0
      ? req.body.speakerId
      : undefined;
  const rawAudioProcessing =
    req.body?.audioProcessing && typeof req.body.audioProcessing === 'object' && !Array.isArray(req.body.audioProcessing)
      ? sanitizeAudioProcessingConfig(req.body.audioProcessing as Partial<VoiceAudioProcessingConfig>)
      : undefined;

  let agentConfig: AgentVoiceConfig | null = null;
  if (rawAgentId) {
    const idCheck = validateIdentifier(rawAgentId, 'agent id');
    if (!idCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'invalid_agent_id', error: idCheck.error });
      return;
    }
    agentConfig = state.agentVoiceConfigs?.[idCheck.value] ?? null;
  }

  let effectiveProfileId: string | null = rawProfileId;
  if (effectiveProfileId) {
    const pCheck = validateVoiceProfileId(effectiveProfileId);
    if (!pCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'invalid_profile_id', error: pCheck.error });
      return;
    }
    effectiveProfileId = pCheck.id;
  }

  const useVoiceResolver = Boolean(
    rawAgentId ||
      effectiveProfileId ||
      vs.activeVoiceProfileId ||
      vs.voiceStudio ||
      vs.piperSpeakerId !== undefined ||
      rawAudioProcessing ||
      rawSpeakerId !== undefined
  );
  const resolvedParams = useVoiceResolver
    ? resolveEffectiveVoiceParams({
        agentId: rawAgentId,
        globalSettings: {
          ...vs,
          speakerId: vs.piperSpeakerId ?? null,
        },
        agentConfig,
        profiles: getAllVoiceProfiles(state.voiceProfiles),
        overrideProfileId: effectiveProfileId,
        requestOverrides: {
          ...(typeof req.body?.rate === 'number' ? { rate: req.body.rate } : {}),
          ...(typeof req.body?.volume === 'number' ? { volume: req.body.volume } : {}),
          ...(typeof req.body?.noiseScale === 'number' ? { noiseScale: req.body.noiseScale } : {}),
          ...(typeof req.body?.noiseWidth === 'number' ? { noiseWidth: req.body.noiseWidth } : {}),
          ...(typeof req.body?.sentenceSilence === 'number' ? { sentenceSilence: req.body.sentenceSilence } : {}),
          ...(rawSpeakerId !== undefined ? { speakerId: rawSpeakerId } : {}),
          ...(rawAudioProcessing ? { audioProcessing: rawAudioProcessing } : {}),
        },
        modelInstalled: rawAgentId
          ? (mId) => voiceModelManager.resolveInstalledModel(mId).installed
          : undefined,
      })
    : null;

  const engineId = (['web-speech', 'piper', 'chatterbox-local', 'espeak'].includes(req.body?.engineId)
    ? req.body.engineId
    : resolvedParams?.engineId || vs.ttsEngine || 'web-speech') as TtsEngineId;
  const language = (typeof req.body?.language === 'string' && (STT_REQUEST_LANGUAGES as readonly string[]).includes(req.body.language)
    ? req.body.language
    : resolvedParams?.language || vs.language || 'pt-PT') as VoiceLanguageCode;
  const defaultModelForEngine =
    engineId === 'piper'
      ? getDefaultTtsModelForLanguage(language)
      : engineId === 'chatterbox-local'
        ? 'chatterbox-multilingual-local'
        : 'default';
  const modelResolver = (id: string) => voiceModelManager.getModelEntry(id);
  const modelId = typeof req.body?.modelId === 'string' && req.body.modelId.trim()
    ? req.body.modelId.trim()
    : resolvedParams?.modelId && validateVoiceModelForEngine(resolvedParams.modelId, engineId, 'tts', modelResolver).ok
      ? resolvedParams.modelId
      : vs.ttsModelId && validateVoiceModelForEngine(vs.ttsModelId, engineId, 'tts', modelResolver).ok
        ? vs.ttsModelId
        : defaultModelForEngine;
  const endpointRaw = typeof req.body?.chatterboxEndpoint === 'string'
    ? req.body.chatterboxEndpoint
    : vs.chatterboxEndpoint || '';
  if (engineId === 'chatterbox-local') {
    const check = validateLocalLoopbackUrl(endpointRaw);
    if (!check.ok) {
      res.status(400).json({ ok: false, errorCode: 'invalid_endpoint', error: check.error });
      return;
    }
  }
  const hasExplicitRequestId =
    req.body?.requestId !== undefined && req.body?.requestId !== null && req.body?.requestId !== '';
  let requestId: string;
  if (hasExplicitRequestId) {
    const reqIdCheck = validateVoiceRequestId(req.body.requestId);
    if (!reqIdCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'invalid_request_id', error: reqIdCheck.error });
      return;
    }
    requestId = reqIdCheck.requestId;
  } else {
    requestId = `tts-${crypto.randomUUID().slice(0, 8)}`;
  }

  const result = await voiceService.synthesizeSpeech({
    requestId,
    text,
    engineId,
    modelId,
    language,
    voiceName: vs.voiceName,
    rate: typeof req.body?.rate === 'number' ? req.body.rate : resolvedParams?.rate ?? vs.rate,
    pitch: typeof req.body?.pitch === 'number' ? req.body.pitch : vs.pitch,
    expressiveness:
      typeof req.body?.expressiveness === 'number'
        ? req.body.expressiveness
        : resolvedParams?.expressiveness ?? vs.ttsExpressiveness,
    noiseScale:
      typeof req.body?.noiseScale === 'number'
        ? req.body.noiseScale
        : resolvedParams?.noiseScale ?? vs.piperNoiseScale,
    noiseWidth:
      typeof req.body?.noiseWidth === 'number'
        ? req.body.noiseWidth
        : resolvedParams?.noiseWidth ?? vs.piperNoiseWidth,
    sentenceSilence:
      typeof req.body?.sentenceSilence === 'number'
        ? req.body.sentenceSilence
        : resolvedParams?.sentenceSilence ?? vs.piperSentenceSilence,
    speakerId: rawSpeakerId ?? resolvedParams?.speakerId ?? null,
    volume: typeof req.body?.volume === 'number' ? req.body.volume : resolvedParams?.volume ?? vs.ttsVolume,
    audioProcessing: rawAudioProcessing ?? resolvedParams?.audioProcessing ?? null,
    agentId: rawAgentId,
    profileId: resolvedParams?.profileId ?? effectiveProfileId,
    disableTextNormalization: req.body?.disableTextNormalization === true,
    useCpuFallback: Boolean(req.body?.useCpuFallback ?? vs.ttsUseCpuFallback),
    chatterboxEndpoint: endpointRaw,
    voiceCloningConsent: Boolean(vs.voiceCloningConsent),
    useReferenceAudio: Boolean(req.body?.useReferenceAudio),
  });
  if (!result.ok) {
    res.status(result.errorCode === 'consent_required' ? 403 : 422).json({
      ok: false,
      requestId: result.requestId,
      mode: result.mode,
      engineId: result.engineId,
      modelId: result.modelId,
      errorCode: result.errorCode,
      error: result.error,
    });
    return;
  }
  if (result.mode === 'renderer') {
    res.json({
      ok: true,
      requestId: result.requestId,
      mode: 'renderer',
      engineId: result.engineId,
      modelId: result.modelId,
      ...(resolvedParams?.usedFallback ? { usedFallback: true, warning: resolvedParams.warning } : {}),
    });
    return;
  }
  res.json({
    ok: true,
    requestId: result.requestId,
    mode: 'audio',
    engineId: result.engineId,
    modelId: result.modelId,
    mimeType: result.mimeType || 'audio/wav',
    audioBase64: result.audioBuffer ? result.audioBuffer.toString('base64') : '',
    durationMs: result.durationMs,
    ...(result.agentId ? { agentId: result.agentId } : {}),
    ...(result.profileId ? { profileId: result.profileId } : {}),
    ...(result.speakerId !== undefined && result.speakerId !== null ? { speakerId: result.speakerId } : {}),
    ...(result.dspApplied ? { dspApplied: true } : {}),
    ...(resolvedParams?.usedFallback ? { usedFallback: true, warning: resolvedParams.warning } : {}),
    ...(result.notice ? { notice: result.notice } : {}),
  });
});

app.post('/api/voice/tts/cancel', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const rawReqId = req.body?.requestId;
  const hasExplicitRequestId = rawReqId !== undefined && rawReqId !== null && rawReqId !== '';
  let requestId: string | undefined;
  if (hasExplicitRequestId) {
    const reqIdCheck = validateVoiceRequestId(rawReqId);
    if (!reqIdCheck.ok) {
      res.status(400).json({ ok: false, errorCode: 'invalid_request_id', error: reqIdCheck.error });
      return;
    }
    requestId = reqIdCheck.requestId;
  }
  const cancelledCount = voiceService.cancelTts(requestId);
  res.json({ ok: true, cancelledCount });
});

app.put('/api/settings/appearance', (req, res) => {
  const validated = validateAppearancePatch(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  store.update((draft) => {
    draft.appearance = { ...draft.appearance, ...validated.value };
  });
  syncClients();
  res.json(store.getState().appearance);
});

// --- AI Engine & Models ---
app.get('/api/ai/providers', (_req, res) => {
  res.json({ ok: true, providers: getAiProviderSummaries(store.getState()) });
});

app.post('/api/ai/providers/:id/test', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const rawId = String(req.params.id || '').trim().toLowerCase();
  const state = store.getState();

  if (rawId === 'ollama') {
    const probe = await probeOllamaServer(state.routingConfig.ollamaUrl, { includeRunning: true, timeoutMs: 4000 });
    store.update((draft) => {
      syncOllamaModelsIntoState(draft, probe, buildCatalogHardware(draft.routingConfig.hardwareProfile));
    });
    agentModelRouter.clearCache();
    syncClients();
    res.json({
      ok: probe.reachable,
      providerId: 'ollama',
      test: {
        ok: probe.reachable,
        providerId: 'ollama',
        latencyMs: probe.latencyMs,
        modelsCount: probe.models.length,
        endpoint: probe.endpoint,
        error: probe.error,
        errorCode: probe.errorCode,
      },
      providers: getAiProviderSummaries(store.getState()),
      state: enrichStateWithSecurity(),
    });
    return;
  }

  if (rawId === 'gemini') {
    const diag = await runModelDiagnostics({
      state,
      providerId: 'gemini',
      modelId: 'gemini-helium',
      timeoutMs: 8000,
    });
    res.json({
      ok: diag.ok,
      providerId: 'gemini',
      test: {
        ok: diag.ok,
        providerId: 'gemini',
        latencyMs: diag.totalLatencyMs,
        modelsCount: state.models.filter((m) => m.provider === 'cloud' && m.id.startsWith('gemini-')).length,
        error: diag.error,
        errorCode: diag.errorCode,
      },
      providers: getAiProviderSummaries(store.getState()),
      state: enrichStateWithSecurity(),
    });
    return;
  }

  if (rawId !== 'openrouter' && rawId !== 'nvidia') {
    res.status(400).json({ error: `Unsupported AI provider "${rawId}".` });
    return;
  }

  const adapter = getCloudProviderAdapter(rawId);
  const testRes = await adapter.testConnection({ timeoutMs: 12000 });
  if (testRes.ok && testRes.models && testRes.models.length > 0) {
    store.update((draft) => {
      syncCloudProviderModelsIntoState(draft, rawId, testRes.models ?? []);
    });
  }
  syncClients();
  res.json({
    ok: testRes.ok,
    providerId: rawId,
    test: testRes,
    providers: getAiProviderSummaries(store.getState()),
    state: enrichStateWithSecurity(),
  });
});

app.post('/api/ai/providers/:id/models', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const rawId = String(req.params.id || '').trim().toLowerCase();
  const state = store.getState();

  if (rawId === 'ollama') {
    const probe = await probeOllamaServer(state.routingConfig.ollamaUrl, { includeRunning: true, timeoutMs: 4000 });
    store.update((draft) => {
      syncOllamaModelsIntoState(draft, probe, buildCatalogHardware(draft.routingConfig.hardwareProfile));
    });
    agentModelRouter.clearCache();
    syncClients();
    res.json({
      ok: probe.reachable,
      providerId: 'ollama',
      models: probe.detailedModels,
      error: probe.error,
      errorCode: probe.errorCode,
      providers: getAiProviderSummaries(store.getState()),
      state: enrichStateWithSecurity(),
    });
    return;
  }

  if (rawId !== 'openrouter' && rawId !== 'nvidia') {
    res.status(400).json({ error: `Provider "${rawId}" does not support remote model discovery.` });
    return;
  }

  const adapter = getCloudProviderAdapter(rawId);
  const discovered = await adapter.discoverModels({ timeoutMs: 15000 });
  if (discovered.ok && discovered.models.length > 0) {
    store.update((draft) => {
      syncCloudProviderModelsIntoState(draft, rawId, discovered.models);
    });
    syncClients();
  }
  res.json({
    ok: discovered.ok,
    providerId: rawId,
    models: discovered.models,
    error: discovered.error,
    errorCode: discovered.errorCode,
    providers: getAiProviderSummaries(store.getState()),
    state: enrichStateWithSecurity(),
  });
});

app.put('/api/models/config', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const validated = validateRoutingConfigPatch(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  store.update((draft) => {
    draft.routingConfig = { ...draft.routingConfig, ...validated.value };
    if (draft.routingConfig.nvidiaBaseUrl === '') {
      draft.routingConfig.nvidiaBaseUrl = undefined;
    }
  });

  if ('nvidiaBaseUrl' in validated.value) {
    getNvidiaAdapter().resetState();
  }

  const overrideKeys: string[] = [];
  for (const k of Object.keys(validated.value)) {
    overrideKeys.push(`ai.${k}`);
  }
  const mergedAi = { ...configManager.getConfig().ai, ...validated.value };
  configManager.updateUserPreferences({ ai: mergedAi }, overrideKeys);
  agentModelRouter.clearCache();
  syncClients();
  res.json(store.getState().routingConfig);
});

app.post('/api/models/ollama/probe', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const rawUrl = typeof req.body?.url === 'string' && req.body.url.trim()
    ? req.body.url.trim()
    : store.getState().routingConfig.ollamaUrl;
  const result = await probeOllamaServer(rawUrl, { includeRunning: true, timeoutMs: 3500 });
  if (result.errorCode === 'invalid_config') {
    res.status(400).json({ ok: false, ...result });
    return;
  }
  store.update((draft) => {
    syncOllamaModelsIntoState(draft, result, buildCatalogHardware(draft.routingConfig.hardwareProfile));
  });
  agentModelRouter.clearCache();
  syncClients();
  res.json({ ...result, state: enrichStateWithSecurity() });
});

app.get('/api/models/ollama/catalog', (_req, res) => {
  const current = store.getState();
  const hw = buildCatalogHardware(current.routingConfig.hardwareProfile);
  const catalog = assessCatalogForHardware(
    CURATED_OLLAMA_CATALOG,
    current.models,
    hw,
    current.routingConfig.defaultContextWindow
  );
  res.json({
    ok: true,
    ollamaUrl: current.routingConfig.ollamaUrl,
    ollamaStatus: current.routingConfig.lastOllamaStatus ?? 'untested',
    hardware: current.routingConfig.hardwareProfile,
    catalog,
    jobs: ollamaModelManager.listJobs(),
  });
});

app.get('/api/models/ollama/jobs', (_req, res) => {
  res.json({
    ok: true,
    jobs: ollamaModelManager.listJobs(),
  });
});

app.post('/api/models/ollama/pull', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const current = store.getState();
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId : '';
  const tagCheck = validateOllamaModelTag(modelId);
  if (!tagCheck.ok) {
    res.status(400).json({ ok: false, error: tagCheck.error });
    return;
  }

  const existingActive = ollamaModelManager.getActivePull(tagCheck.modelId);
  if (existingActive) {
    store.addAudit(
      'AI Control',
      'ollama_pull_start',
      1,
      'allowed',
      `Pull for ${existingActive.job.modelId} already in progress.`
    );
    res.status(200).json({
      ok: true,
      alreadyRunning: true,
      job: existingActive.job,
      jobs: ollamaModelManager.listJobs(),
    });
    return;
  }

  const probe = await probeOllamaServer(current.routingConfig.ollamaUrl, {
    includeRunning: false,
    timeoutMs: 2500,
  });
  if (!probe.reachable) {
    store.update((draft) => {
      syncOllamaModelsIntoState(
        draft,
        probe,
        buildCatalogHardware(draft.routingConfig.hardwareProfile)
      );
    });
    agentModelRouter.clearCache();
    syncClients();
    res.status(probe.errorCode === 'invalid_config' ? 400 : 503).json({
      ok: false,
      errorCode: probe.errorCode ?? 'connection_failed',
      error:
        probe.error ||
        'Ollama daemon is unreachable. Start Ollama before downloading models.',
    });
    return;
  }

  const started = ollamaModelManager.startPull(tagCheck.modelId, current.routingConfig.ollamaUrl);
  if (!started.ok) {
    res.status(started.statusCode).json({ ok: false, error: started.error });
    return;
  }
  store.addAudit(
    'AI Control',
    'ollama_pull_start',
    1,
    'allowed',
    started.alreadyRunning
      ? `Pull for ${started.job.modelId} already in progress.`
      : `Started user-requested Ollama pull for ${started.job.modelId}.`
  );
  res.status(started.alreadyRunning ? 200 : 202).json({
    ok: true,
    alreadyRunning: Boolean(started.alreadyRunning),
    job: started.job,
    jobs: ollamaModelManager.listJobs(),
  });
});

app.post('/api/models/ollama/pull/cancel', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId : '';
  const result = ollamaModelManager.cancelPull(modelId);
  if (!result.ok) {
    res.status(400).json({ error: result.error || 'Invalid modelId.' });
    return;
  }
  if (result.cancelled) {
    store.addAudit(
      'AI Control',
      'ollama_pull_cancel',
      1,
      'allowed',
      `Cancelled Ollama pull for ${result.job?.modelId ?? modelId}.`
    );
  }
  res.json({
    ok: true,
    cancelled: result.cancelled,
    job: result.job ?? null,
    jobs: ollamaModelManager.listJobs(),
  });
});

async function handleDeleteOllamaModel(req: AuthenticatedRequest, res: express.Response, rawModelId: string) {
  const current = store.getState();
  const deleted = await ollamaModelManager.deleteModel(rawModelId, current.routingConfig.ollamaUrl);
  if (!deleted.ok) {
    res.status(deleted.statusCode).json({ error: deleted.error });
    return;
  }

  const canonicalDeleted = normalizeOllamaModelTag(deleted.modelId);
  let clearedManualSelection = false;
  let updatedActiveLocalModelId = current.routingConfig.activeLocalModelId;

  store.update((draft) => {
    for (const m of draft.models) {
      if (
        m.provider === 'ollama' &&
        (normalizeOllamaModelTag(m.id) === canonicalDeleted ||
          normalizeOllamaModelTag(m.name) === canonicalDeleted)
      ) {
        m.installed = false;
        m.loaded = false;
        m.runtimeLoaded = false;
        m.runtimeVramGb = null;
        m.runtimeSizeGb = null;
        m.availabilityStatus = 'missing';
        m.status = 'missing';
      }
    }
    if (
      draft.routingConfig.manualModelId &&
      normalizeOllamaModelTag(draft.routingConfig.manualModelId) === canonicalDeleted
    ) {
      draft.routingConfig.manualModelId = null;
      if (draft.routingConfig.manualProvider === 'ollama') {
        draft.routingConfig.manualProvider = null;
      }
      clearedManualSelection = true;
    }
    if (
      draft.routingConfig.activeLocalModelId &&
      normalizeOllamaModelTag(draft.routingConfig.activeLocalModelId) === canonicalDeleted
    ) {
      const nextInstalled = draft.models.find((m) => m.provider === 'ollama' && m.installed);
      draft.routingConfig.activeLocalModelId = nextInstalled?.id ?? '';
      updatedActiveLocalModelId = draft.routingConfig.activeLocalModelId;
    }
  });

  if (
    clearedManualSelection ||
    updatedActiveLocalModelId !== current.routingConfig.activeLocalModelId
  ) {
    const latestRouting = store.getState().routingConfig;
    try {
      const mergedAi = {
        ...configManager.getConfig().ai,
        manualModelId: latestRouting.manualModelId ?? null,
        manualProvider: latestRouting.manualProvider ?? null,
        activeLocalModelId: latestRouting.activeLocalModelId,
      };
      configManager.updateUserPreferences(
        { ai: mergedAi },
        ['ai.manualModelId', 'ai.manualProvider', 'ai.activeLocalModelId']
      );
    } catch {
      // Non-fatal if config snapshot cannot be persisted during test teardown
    }
  }

  agentModelRouter.clearCache();
  syncClients();

  store.addAudit(
    'AI Control',
    'ollama_delete_model',
    2,
    'allowed',
    `Deleted local Ollama model ${deleted.modelId}.`
  );
  const updated = store.getState();
  const catalog = assessCatalogForHardware(
    CURATED_OLLAMA_CATALOG,
    updated.models,
    buildCatalogHardware(updated.routingConfig.hardwareProfile),
    updated.routingConfig.defaultContextWindow
  );
  res.json({
    ok: true,
    modelId: deleted.modelId,
    ...(deleted.syncWarning ? { syncWarning: deleted.syncWarning } : {}),
    catalog,
    jobs: ollamaModelManager.listJobs(),
    state: enrichStateWithSecurity(updated),
  });
}

app.post('/api/models/ollama/delete', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const rawModelId = typeof req.body?.modelId === 'string' ? req.body.modelId : '';
  await handleDeleteOllamaModel(req, res, rawModelId);
});

app.delete('/api/models/ollama/:id', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  let decoded = '';
  try {
    decoded = decodeURIComponent(String(req.params.id || ''));
  } catch {
    res.status(400).json({ error: 'Invalid model ID encoding.' });
    return;
  }
  await handleDeleteOllamaModel(req, res, decoded);
});

app.delete('/api/models/ollama/*', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const wildcardRaw = String((req.params as Record<string, unknown>)[0] || '');
  let decoded = '';
  try {
    decoded = decodeURIComponent(wildcardRaw);
  } catch {
    res.status(400).json({ error: 'Invalid model ID encoding.' });
    return;
  }
  await handleDeleteOllamaModel(req, res, decoded);
});

app.post('/api/models/ollama/unload', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const modelId = String(req.body?.modelId || '').trim();
  if (!modelId) {
    res.status(400).json({ error: 'modelId is required.' });
    return;
  }
  const unloadRes = await unloadOllamaModel(store.getState().routingConfig.ollamaUrl, modelId);
  if (unloadRes.ok) {
    store.update((draft) => {
      const m = draft.models.find((item) => item.id === modelId);
      if (m) {
        m.loaded = false;
        m.runtimeLoaded = false;
        m.runtimeVramGb = null;
        m.runtimeExpiresAt = null;
      }
    });
    store.addAudit('AI Control', 'ollama_unload', 1, 'allowed', `Sent keep_alive: 0 to unload ${modelId}.`);
    syncClients();
  }
  res.status(unloadRes.ok ? 200 : 502).json({ ...unloadRes, state: enrichStateWithSecurity() });
});

app.post('/api/models/diagnostics', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : undefined;
  const provider =
    typeof req.body?.provider === 'string' && req.body.provider.trim()
      ? (req.body.provider.trim() as any)
      : undefined;
  const rawTimeoutMs = Number(req.body?.timeoutMs);
  const timeoutMs =
    Number.isFinite(rawTimeoutMs) && rawTimeoutMs >= 10_000 && rawTimeoutMs <= 600_000
      ? Math.round(rawTimeoutMs)
      : undefined;
  const report = await runModelDiagnostics({
    state: store.getState(),
    modelId: modelId || undefined,
    provider,
    timeoutMs,
  });
  store.update((draft) => {
    const target = draft.models.find((m) => m.id === report.modelId);
    if (target) {
      target.lastCheckedAt = report.checkedAt;
      if (report.modelResponded) {
        const infStep = report.steps.find((s) => s.id === 'inference');
        target.lastLatencyMs = infStep?.latencyMs ?? report.totalLatencyMs;
        target.lastError = null;
        target.availabilityStatus = 'available';
      } else {
        target.lastError = report.error ?? 'Diagnostics check failed.';
      }
    }
    if (report.provider === 'ollama') {
      draft.routingConfig.lastOllamaStatus = report.apiConnected ? 'running' : 'offline';
      draft.routingConfig.lastOllamaError = report.apiConnected ? null : report.error ?? null;
      draft.routingConfig.lastOllamaProbeAt = report.checkedAt;
    }
  });
  syncClients();
  res.json({ report, state: enrichStateWithSecurity() });
});

app.post('/api/models/:id/toggle-load', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const { id } = req.params;
  const current = store.getState();
  const model = current.models.find((m) => m.id === id);
  if (!model) {
    res.status(404).json({ error: 'Model not found.' });
    return;
  }
  if (model.provider === 'ollama' && (model.runtimeLoaded || model.loaded)) {
    const unloadRes = await unloadOllamaModel(current.routingConfig.ollamaUrl, model.id);
    if (!unloadRes.ok) {
      res.status(502).json({
        error: unloadRes.error ?? `Failed to unload "${model.id}" from Ollama.`,
        errorCode: unloadRes.errorCode ?? 'connection_failed',
      });
      return;
    }
    store.update((draft) => {
      const target = draft.models.find((m) => m.id === id);
      if (target) {
        target.loaded = false;
        target.runtimeLoaded = false;
        target.runtimeVramGb = null;
        target.runtimeExpiresAt = null;
      }
    });
    syncClients();
    res.json(enrichStateWithSecurity());
    return;
  }

  let persistedAiPatch: Record<string, unknown> = {};
  store.update((draft) => {
    const target = draft.models.find((m) => m.id === id);
    if (!target) return;
    if (target.provider === 'ollama') {
      draft.routingConfig.activeLocalModelId = target.id;
      if (draft.routingConfig.selectionMode === 'manual') {
        draft.routingConfig.manualModelId = target.id;
        draft.routingConfig.manualProvider = 'ollama';
        persistedAiPatch = {
          activeLocalModelId: target.id,
          manualModelId: target.id,
          manualProvider: 'ollama',
        };
      } else {
        persistedAiPatch = { activeLocalModelId: target.id };
      }
    } else {
      draft.routingConfig.activeCloudModelId = target.id;
      const targetProv = resolveModelProviderId(target);
      if (draft.routingConfig.selectionMode === 'manual') {
        draft.routingConfig.manualModelId = target.id;
        draft.routingConfig.manualProvider = targetProv;
        persistedAiPatch = {
          activeCloudModelId: target.id,
          manualModelId: target.id,
          manualProvider: targetProv,
        };
      } else {
        persistedAiPatch = { activeCloudModelId: target.id };
      }
    }
  });

  if (Object.keys(persistedAiPatch).length > 0) {
    configManager.updateUserPreferences({
      ai: { ...configManager.getConfig().ai, ...persistedAiPatch },
    });
  }
  agentModelRouter.clearCache();
  syncClients();
  res.json(enrichStateWithSecurity());
  return;
});

app.post('/api/models/:id/install', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const { id } = req.params;
  const safeId = id.replace(/[^a-zA-Z0-9._:/-]/g, '');
  res.status(409).json({
    ok: false,
    errorCode: 'not_installed',
    pullCommand: `ollama pull ${safeId}`,
    error: `Jarvis does not mark unpulled models as installed. Run \`ollama pull ${safeId}\` in a terminal, then click Refresh Ollama.`,
  });
});

// --- Vision ---
app.post('/api/vision/analyze', async (req, res) => {
  const { prompt, imageBase64, imageMimeType, consentToken, consentDenied = false } = (req.body ?? {}) as {
    prompt?: string;
    imageBase64?: string;
    imageMimeType?: string;
    consentToken?: string;
    consentDenied?: boolean;
  };
  if (typeof imageBase64 !== 'string' || !imageBase64 || typeof imageMimeType !== 'string' || !imageMimeType) {
    res.status(400).json({ error: 'imageBase64 and imageMimeType are required.' });
    return;
  }
  const state = store.getState();
  const visionPrompt = typeof prompt === 'string' ? prompt : '';
  const decision = consentManager.evaluateCloudRequest({
    routingConfig: state.routingConfig,
    models: state.models.filter((m) => m.provider === 'cloud'),
    payload: {
      operation: 'vision_analyze',
      prompt: visionPrompt,
      imageBase64,
      imageMimeType,
    },
    consentToken: typeof consentToken === 'string' ? consentToken : undefined,
    consentDenied: Boolean(consentDenied),
  });
  if (!decision.allowed) {
    store.addAudit(
      'Vision Module',
      'cloud_consent_gate',
      2,
      'blocked',
      `Blocked cloud vision call (${decision.code}).`
    );
    res.status(decision.statusCode).json({
      error: decision.reason,
      code: decision.code,
      consentChallenge: decision.challenge,
    });
    return;
  }
  const result = await analyzeVisionImage({
    prompt: visionPrompt,
    imageBase64,
    imageMimeType,
    language: state.voiceSettings.language,
    allowCloud: decision.mode === 'cloud',
  });
  if (!result.ok) {
    res.status(502).json({ error: result.error });
    return;
  }
  store.addAudit('Vision Module', 'analyze_image', 0, 'allowed', `Analyzed image via ${result.model}.`);
  res.json(result);
});

// --- Agents ---
app.post('/api/agents', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const {
    name,
    role,
    specialization,
    description,
    systemPrompt,
    modelId,
    maxPermissionLevel = 1,
    tools = [],
    enabled = true,
    timeoutMs = 25_000,
    maxIterations = 3,
    maxTokens = 1600,
    contextWindow = 16_384,
  } = req.body as Partial<AgentProfile>;
  if (!name?.trim() || !role?.trim()) {
    res.status(400).json({ error: 'Agent name and role are required.' });
    return;
  }
  const safeTools = Array.isArray(tools)
    ? tools.filter(
        (t): t is string =>
          typeof t === 'string' && Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, t)
      )
    : [];
  const resolvedTools = safeTools.length > 0 ? safeTools : ['retrieve_memory', 'create_note'];

  const newAgent: AgentProfile = {
    id: `agent-${crypto.randomUUID().slice(0, 8)}`,
    name: name.trim(),
    role: role.trim(),
    specialization: specialization?.trim() || role.trim().toLowerCase(),
    description: description?.trim() || 'Custom Jarvis specialist agent.',
    systemPrompt: systemPrompt?.trim() || description?.trim() || 'Act as a scoped Jarvis specialist agent.',
    modelId: modelId || store.getState().routingConfig.activeLocalModelId,
    maxPermissionLevel: Math.min(3, Math.max(0, Number(maxPermissionLevel))) as PermissionLevel,
    tools: resolvedTools,
    enabled: typeof enabled === 'boolean' ? enabled : true,
    timeoutMs: Math.max(1000, Math.min(120_000, Math.round(Number(timeoutMs) || 25_000))),
    maxIterations: Math.max(1, Math.min(12, Math.trunc(Number(maxIterations) || 3))),
    maxTokens: Math.max(128, Math.min(32_768, Math.trunc(Number(maxTokens) || 1600))),
    contextWindow: Math.max(1024, Math.min(131_072, Math.trunc(Number(contextWindow) || 16_384))),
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

app.put('/api/agents/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'agent id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const validated = validateAgentUpdate(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  if (validated.value.tools !== undefined) {
    const unknownTool = validated.value.tools.find(
      (t) => !Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, t)
    );
    if (unknownTool) {
      res.status(400).json({ error: `Unknown tool "${unknownTool}" is not in TOOL_REGISTRY.` });
      return;
    }
  }
  let updated: AgentProfile | undefined;
  store.update((draft) => {
    updated = draft.agents.find((a) => a.id === idRes.value);
    if (updated) Object.assign(updated, validated.value);
  });
  if (!updated) {
    res.status(404).json({ error: 'Agent not found.' });
    return;
  }
  if (validated.value.tools !== undefined || validated.value.enabled === false) {
    executionControl.cancelOperationsForActor(
      idRes.value,
      validated.value.enabled === false
        ? 'Agent was disabled during execution.'
        : 'Agent tool allowlist updated during active execution.'
    );
  }
  syncClients();
  res.json(updated);
});

app.delete('/api/agents/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'agent id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const state = store.getState();
  const target = state.agents.find((a) => a.id === idRes.value);
  if (!target) {
    res.status(404).json({ error: 'Agent not found.' });
    return;
  }
  if (!target.isCustom) {
    res.status(403).json({ error: 'Built-in Jarvis agents cannot be deleted.' });
    return;
  }
  // Strictly remove only the agent and its own voice binding — NEVER delete shared voice models or profiles.
  store.update((draft) => {
    draft.agents = draft.agents.filter((a) => a.id !== idRes.value);
    if (draft.agentVoiceConfigs && draft.agentVoiceConfigs[idRes.value]) {
      delete draft.agentVoiceConfigs[idRes.value];
    }
  });
  executionControl.cancelOperationsForActor(idRes.value, 'Agent was deleted by user.');
  store.addAudit('Agent Workspace', 'delete_agent', 1, 'allowed', `Deleted custom agent "${target.name}". Shared voice models preserved.`);
  syncClients();
  res.json({ ok: true, deletedId: idRes.value, sharedModelsPreserved: true });
});

app.post('/api/agents/:id/run', async (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const { prompt, consentToken, consentDenied = false } = (req.body ?? {}) as {
    prompt?: string;
    consentToken?: string;
    consentDenied?: boolean;
  };
  const state = store.getState();
  const agent = state.agents.find((a) => a.id === id);
  if (!agent) {
    res.status(404).json({ error: 'Agent not found.' });
    return;
  }
  if (agent.enabled === false) {
    res.status(403).json({ error: `Agent "${agent.name}" is currently disabled.`, code: 'AGENT_DISABLED' });
    return;
  }
  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    res.status(400).json({ error: 'Task prompt is required.' });
    return;
  }
  const principal = buildPrincipal(req, agent);
  const runAuth = evaluatePermission({
    action: 'run_agent',
    principal,
    permissionRules: state.permissionRules,
    emergencyStop: executionControl.isLocked(),
    externalIntegrationsAuthorized: isExternalIntegrationsAuthorized(),
  });
  if (!runAuth.allowed) {
    store.addAudit(
      agent.name,
      'agent_task_run',
      runAuth.requiredLevel,
      'blocked',
      runAuth.reason
    );
    const status =
      runAuth.code === 'EMERGENCY_STOP_ACTIVE' ? 423 : 403;
    res.status(status).json({ error: runAuth.reason, code: runAuth.code });
    return;
  }

  const trimmedPrompt = prompt.trim();
  const startedAt = Date.now();
  const opId = `agent-${crypto.randomUUID().slice(0, 8)}`;
  const opController = executionControl.registerOperation({
    id: opId,
    kind: 'agent',
    label: `Agent run: ${agent.name}`,
    principalId: principal.id,
    agentId: agent.id,
  });
  let failureHttpStatus = 500;

  const assertLiveAgentAuthorized = () => {
    if (opController.signal.aborted) {
      failureHttpStatus = 423;
      const reason =
        typeof opController.signal.reason === 'string'
          ? opController.signal.reason
          : 'Agent execution cancelled by emergency stop or revocation.';
      throw new Error(reason);
    }
    const liveState = store.getState();
    const livePrincipal = resolveLivePrincipal(principal, liveState);
    const recheck = evaluatePermission({
      action: 'run_agent',
      principal: livePrincipal,
      permissionRules: liveState.permissionRules,
      emergencyStop: executionControl.isLocked(),
      externalIntegrationsAuthorized: isExternalIntegrationsAuthorized(),
    });
    if (!recheck.allowed) {
      failureHttpStatus = recheck.code === 'EMERGENCY_STOP_ACTIVE' ? 423 : 403;
      throw new Error(recheck.reason);
    }
  };

  try {
    // Evaluate routing and payload-bound consent BEFORE calling any external provider.
    // A blocked route MUST NEVER be converted to cloud.
    const route = selectModelRoute(trimmedPrompt, state.models, state.routingConfig, {
      preferredModelId: agent.modelId,
      consentGranted: false,
    });
    const consentDecision = consentManager.evaluateCloudRequest({
      routingConfig: state.routingConfig,
      models: state.models,
      payload: {
        operation: 'agent_run',
        prompt: trimmedPrompt,
        agentId: agent.id,
      },
      consentToken: typeof consentToken === 'string' ? consentToken : undefined,
      consentDenied: Boolean(consentDenied),
      preferredModelId: agent.modelId,
    });

    if (!consentDecision.allowed) {
      store.addAudit(
        agent.name,
        'cloud_consent_gate',
        2,
        'blocked',
        `Blocked agent cloud call (${consentDecision.code}; categories: ${consentDecision.sensitiveCategories.join(', ') || 'none'}).`
      );
      res.status(consentDecision.statusCode).json({
        error: consentDecision.reason,
        code: consentDecision.code,
        consentChallenge: consentDecision.challenge,
        state: enrichStateWithSecurity(),
      });
      return;
    }

    store.update((draft) => {
      const a = draft.agents.find((x) => x.id === id);
      if (a) {
        a.status = 'running';
        a.lastTask = trimmedPrompt;
      }
    });
    syncClients();

    const scopedMemory = retrieveHybridMemories(knowledgeGraph, {
      query: trimmedPrompt,
      agentId: agent.id,
      limit: 6,
      maxHops: 2,
    });
    const memoryForPrompt =
      consentDecision.mode === 'cloud' ? filterMemoryHitsForCloud(scopedMemory) : scopedMemory;

    let researchBlock = '';
    let researchFallback = '';
    const agentHasWebResearch =
      agent.id === 'agent-research' ||
      (Array.isArray(agent.tools) &&
        agent.tools.includes('web_research') &&
        classifyResearchNeed(trimmedPrompt).needsWeb);
    if (agentHasWebResearch) {
      assertLiveAgentAuthorized();
      const liveStateForWeb = store.getState();
      const webAuth = evaluatePermission({
        action: 'web_research',
        principal: resolveLivePrincipal(principal, liveStateForWeb),
        permissionRules: liveStateForWeb.permissionRules,
        emergencyStop: executionControl.isLocked(),
        externalIntegrationsAuthorized: isExternalIntegrationsAuthorized(),
      });
      if (!webAuth.allowed) {
        researchBlock = formatResearchBlockedContext(webAuth.reason);
        researchFallback = `External research blocked: ${webAuth.reason}`;
      } else {
        const report = await researchAgent.runResearch(trimmedPrompt, {
          forceWeb: true,
          maxSources: 4,
          fetchPages: true,
        });
        assertLiveAgentAuthorized();
        researchBlock = formatResearchContextForPrompt(report, 4);
        const cites = formatResearchCitations(report, 4);
        const errDetails =
          report.sources.length === 0 && report.unverified.length > 0
            ? `\n\nRetrieval errors:\n${report.unverified.map((e) => `- ${e}`).join('\n')}`
            : '';
        researchFallback = `${report.summary}${cites.length > 0 ? `\n\nSources:\n${cites.join('\n')}` : errDetails}`;
      }
    }

    assertLiveAgentAuthorized();

    const runCfg = configManager.getConfig();
    const runLocale = runCfg.region?.locale || runCfg.language || 'en-GB';
    const runCountry = resolveCountryCode(undefined, runLocale) || undefined;
    const runResolutionCtx: ResearchResolutionContext = {
      now: new Date(),
      timezone: runCfg.region?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      locale: runLocale,
      language: runCfg.language || runLocale,
      country: runCountry,
    };
    const reply = await generateJarvisReply({
      state: store.getState(),
      prompt: trimmedPrompt,
      agent,
      useProvider: consentDecision.mode === 'local' ? 'ollama' : 'cloud',
      providerId: route.providerId,
      modelId: route.modelId,
      extraContext: [formatRetrievedMemoryForPrompt(memoryForPrompt), researchBlock].filter(Boolean).join('\n\n'),
      regionalContext: {
        ...runResolutionCtx,
        capabilitySummary: `External Web Research Authorization: ${isExternalIntegrationsAuthorized() ? 'AUTHORIZED' : 'BLOCKED'}. Integrated Electron browser is user-controlled only.`,
      },
      allowCloudFallback: false,
    });

    assertLiveAgentAuthorized();

    const durationMs = Date.now() - startedAt;
    const okWithFallback = reply.ok || Boolean(researchFallback);
    const run = {
      id: `run-${crypto.randomUUID().slice(0, 8)}`,
      agentId: agent.id,
      agentName: agent.name,
      prompt: trimmedPrompt,
      status: okWithFallback ? ('completed' as const) : ('error' as const),
      output: reply.ok ? reply.text : researchFallback || reply.error,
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
    store.addAudit(
      agent.name,
      'agent_task_run',
      agent.maxPermissionLevel,
      okWithFallback ? 'allowed' : 'blocked',
      `${agent.name}: executed via ${run.modelUsed} (${okWithFallback ? 'completed' : 'error'}).`
    );
    syncClients();
    res.json({ run, state: enrichStateWithSecurity() });
  } catch (err) {
    const cancelled = opController.signal.aborted;
    const message = err instanceof Error ? err.message : 'Agent execution failed.';
    store.update((draft) => {
      const a = draft.agents.find((x) => x.id === id);
      if (a) {
        a.status = cancelled ? 'idle' : 'error';
        a.lastResult = message;
        a.lastRunAt = new Date().toISOString();
      }
    });
    store.addAudit(agent.name, 'agent_task_run', agent.maxPermissionLevel, 'blocked', message);
    syncClients();
    res.status(cancelled ? 423 : failureHttpStatus).json({ error: message, state: enrichStateWithSecurity() });
  } finally {
    executionControl.completeOperation(opId);
  }
});

// --- Phase 4.0 Multi-Agent Orchestrator ---
app.get('/api/orchestrator/policy', (_req, res) => {
  res.json({ policy: orchestrator.getPolicy() });
});

app.get('/api/orchestrator/tasks', (req, res) => {
  const rawLimit = Number(req.query.limit ?? 25);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.trunc(rawLimit))) : 25;
  res.json({ tasks: orchestrator.listTasks(limit) });
});

app.get('/api/orchestrator/tasks/:id', (req, res) => {
  const idRes = validateIdentifier(req.params.id, 'orchestrator task id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const task = orchestrator.getTask(idRes.value);
  if (!task) {
    res.status(404).json({ error: 'Orchestrator task not found.' });
    return;
  }
  res.json({ task });
});

app.post('/api/orchestrator/run', async (req: AuthenticatedRequest, res) => {
  const validated = validateOrchestratorRunBody(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  const state = store.getState();
  const coordinator = state.agents.find((a) => a.id === 'agent-main') ?? state.agents[0];
  const preferredAgent = validated.value.preferredAgentId
    ? state.agents.find((a) => a.id === validated.value.preferredAgentId)
    : undefined;
  if (validated.value.preferredAgentId && !preferredAgent) {
    res.status(404).json({ error: `Agent "${validated.value.preferredAgentId}" not found.` });
    return;
  }
  if (preferredAgent && preferredAgent.enabled === false) {
    res.status(403).json({
      error: `Agent "${preferredAgent.name}" is disabled.`,
      code: 'AGENT_DISABLED',
    });
    return;
  }

  const principal = buildPrincipal(req, preferredAgent ?? coordinator);
  const runAuth = evaluatePermission({
    action: 'run_agent',
    principal,
    permissionRules: state.permissionRules,
    emergencyStop: executionControl.isLocked(),
    externalIntegrationsAuthorized: isExternalIntegrationsAuthorized(),
  });
  if (!runAuth.allowed) {
    store.addAudit(
      'Orchestrator',
      'orchestrator_run',
      runAuth.requiredLevel,
      'blocked',
      runAuth.reason
    );
    res.status(runAuth.code === 'EMERGENCY_STOP_ACTIVE' ? 423 : 403).json({
      error: runAuth.reason,
      code: runAuth.code,
      state: enrichStateWithSecurity(),
    });
    return;
  }

  const task = await orchestrator.runTask({
    prompt: validated.value.prompt,
    source: validated.value.source ?? 'desktop',
    principal,
    preferredAgentId: validated.value.preferredAgentId,
    projectKey: validated.value.projectKey,
    consentToken: validated.value.consentToken,
    consentDenied: validated.value.consentDenied,
    useLlmPlanner: validated.value.useLlmPlanner,
  });

  syncClients();

  const statusCode =
    task.status === 'BLOCKED'
      ? executionControl.isLocked()
        ? 423
        : 403
      : task.status === 'CANCELLED'
        ? 409
        : task.status === 'FAILED'
          ? 502
          : 200;

  res.status(statusCode).json({
    task,
    error:
      task.status === 'BLOCKED' || task.status === 'CANCELLED' || task.status === 'FAILED'
        ? task.summary
        : undefined,
    state: enrichStateWithSecurity(),
  });
});

app.post('/api/orchestrator/tasks/:id/resume', async (req: AuthenticatedRequest, res) => {
  const idRes = validateIdentifier(req.params.id, 'orchestrator task id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const liveState = store.getState();
  const coordinator =
    liveState.agents.find((a) => a.id === 'agent-main') ?? liveState.agents[0];
  const principal = buildPrincipal(req, coordinator);
  const runAuth = evaluatePermission({
    action: 'run_agent',
    principal,
    permissionRules: liveState.permissionRules,
    emergencyStop: executionControl.isLocked(),
    externalIntegrationsAuthorized: isExternalIntegrationsAuthorized(),
  });
  if (!runAuth.allowed) {
    res.status(runAuth.code === 'EMERGENCY_STOP_ACTIVE' ? 423 : 403).json({
      error: runAuth.reason,
      code: runAuth.code,
      state: enrichStateWithSecurity(),
    });
    return;
  }

  const resumeRes = await orchestrator.resumeTaskById(idRes.value, principal);
  syncClients();
  res.status(resumeRes.statusCode).json({
    ok: resumeRes.ok,
    task: resumeRes.task,
    error: resumeRes.error,
    state: enrichStateWithSecurity(),
  });
});

app.post('/api/orchestrator/tasks/:id/cancel', (req: AuthenticatedRequest, res) => {
  const idRes = validateIdentifier(req.params.id, 'orchestrator task id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const existing = orchestrator.getTask(idRes.value);
  if (!existing) {
    res.status(404).json({ error: 'Orchestrator task not found.' });
    return;
  }
  const principal = buildPrincipal(req);
  const cancelled = orchestrator.cancelTask(idRes.value, principal.label);
  const updated = orchestrator.getTask(idRes.value);
  syncClients();
  res.status(cancelled ? 200 : 409).json({
    ok: cancelled,
    task: updated,
    state: enrichStateWithSecurity(),
  });
});

// --- Phase 4.2 Tool Catalog, Execution Ledger Uncertainty Resolution & MCP Servers ---
app.get('/api/tools/catalog', (_req, res) => {
  const tools = toolRunner.getToolCatalog(store.getState());
  const uncertain = orchestratorPersistence.listUncertainToolExecutions(false, 50);
  const recentExecutions = orchestratorPersistence.listToolExecutions(30);
  res.json({
    tools,
    uncertainCount: uncertain.length,
    uncertain,
    recentExecutions,
  });
});

app.get('/api/orchestrator/uncertain', (req, res) => {
  const includeResolved = req.query.includeResolved === 'true';
  res.json({
    entries: orchestratorPersistence.listUncertainToolExecutions(includeResolved, 100),
  });
});

app.post(
  '/api/orchestrator/tasks/:id/steps/:stepId/resolve-uncertain',
  (req: AuthenticatedRequest, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const taskIdRes = validateIdentifier(req.params.id, 'orchestrator task id');
    if (!taskIdRes.ok) {
      res.status(400).json({ error: taskIdRes.error });
      return;
    }
    const stepIdRes = validateIdentifier(req.params.stepId, 'orchestrator step id');
    if (!stepIdRes.ok) {
      res.status(400).json({ error: stepIdRes.error });
      return;
    }
    const bodyRes = validateUncertainResolutionBody(req.body);
    if (!bodyRes.ok) {
      res.status(400).json({ error: bodyRes.error });
      return;
    }
    const principal = buildPrincipal(req);
    const result = orchestrator.resolveUncertainStep({
      taskId: taskIdRes.value,
      stepId: stepIdRes.value,
      resolution: bodyRes.value.resolution,
      note: bodyRes.value.note,
      principal,
    });
    syncClients();
    res.status(result.statusCode).json({
      ok: result.ok,
      task: result.task,
      updatedLedgerRows: result.updatedLedgerRows ?? 0,
      error: result.error,
      state: enrichStateWithSecurity(),
    });
  }
);

app.get('/api/mcp/servers', (_req, res) => {
  res.json({ servers: mcpManager.listServers() });
});

app.post('/api/mcp/servers', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const bodyRes = validateMcpServerCreateBody(req.body);
  if (!bodyRes.ok) {
    res.status(400).json({ error: bodyRes.error });
    return;
  }
  const principal = buildPrincipal(req);
  const created = mcpManager.addServer(bodyRes.value, principal.label);
  if (!created.ok) {
    res.status(400).json({ error: created.error });
    return;
  }
  syncClients();
  res.status(201).json({
    ok: true,
    server: created.server,
    state: enrichStateWithSecurity(),
  });
});

app.post('/api/mcp/servers/:id/discover', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'mcp server id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const principal = buildPrincipal(req);
  const result = await mcpManager.discoverServerTools(idRes.value, principal.label);
  syncClients();
  if (!result.ok) {
    res.status(result.server ? 502 : 404).json({
      ok: false,
      error: result.error,
      server: result.server,
      state: enrichStateWithSecurity(),
    });
    return;
  }
  res.json({
    ok: true,
    server: result.server,
    state: enrichStateWithSecurity(),
  });
});

app.post('/api/mcp/servers/:id/toggle', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'mcp server id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const bodyRes = validateMcpServerToggleBody(req.body);
  if (!bodyRes.ok) {
    res.status(400).json({ error: bodyRes.error });
    return;
  }
  const principal = buildPrincipal(req);
  const result = mcpManager.toggleServer(idRes.value, bodyRes.value.enabled, principal.label);
  if (!result.ok) {
    res.status(404).json({ error: result.error });
    return;
  }
  syncClients();
  res.json({
    ok: true,
    server: result.server,
    cancelledOps: result.cancelledOps,
    state: enrichStateWithSecurity(),
  });
});

app.delete('/api/mcp/servers/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'mcp server id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const principal = buildPrincipal(req);
  const result = mcpManager.revokeServer(idRes.value, principal.label);
  if (!result.ok) {
    res.status(404).json({ error: result.error });
    return;
  }
  syncClients();
  res.json({
    ok: true,
    server: result.server,
    cancelledOps: result.cancelledOps,
    removedTools: result.removedTools,
    state: enrichStateWithSecurity(),
  });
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

app.put('/api/memory/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'memory id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const validated = validateMemoryUpdate(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  let updated: MemoryItem | undefined;
  store.update((draft) => {
    updated = draft.memories.find((m) => m.id === idRes.value);
    if (updated) {
      Object.assign(updated, validated.value, { updatedAt: new Date().toISOString() });
    }
  });
  if (!updated) {
    res.status(404).json({ error: 'Memory item not found.' });
    return;
  }
  knowledgeGraph.updateNode(`node-mem-${idRes.value}`, {
    name: updated.title,
    description: updated.content,
    tags: updated.tags,
    privacy: updated.localOnly ? 'personal' : 'project',
  });
  syncClients();
  res.json(updated);
});

app.delete('/api/memory/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const { id } = req.params;
  store.update((draft) => {
    draft.memories = draft.memories.filter((m) => m.id !== id);
  });
  knowledgeGraph.deleteNode(`node-mem-${id}`);
  store.addAudit('Memory Center', 'memory_delete', 1, 'allowed', `Deleted memory ${id}.`);
  syncClients();
  res.json({ ok: true });
});

app.post('/api/memory/import', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const { items } = (req.body ?? {}) as { items?: unknown };
  if (!Array.isArray(items) || items.length > 500) {
    res.status(400).json({ error: 'Expected items array (max 500 items).' });
    return;
  }
  const validItems: Array<ReturnType<typeof validateMemoryImportItem> & { ok: true }> = [];
  for (const rawItem of items) {
    const check = validateMemoryImportItem(rawItem);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    validItems.push(check);
  }
  let added = 0;
  const importedItems: MemoryItem[] = [];
  store.update((draft) => {
    for (const check of validItems) {
      const item = check.value;
      const resolvedId = item.id || `mem-${crypto.randomUUID().slice(0, 8)}`;
      if (!draft.memories.some((m) => m.id === resolvedId)) {
        const normalized: MemoryItem = {
          id: resolvedId,
          title: item.title,
          content: item.content,
          category: item.category,
          tags: item.tags,
          localOnly: item.localOnly,
          retentionDays: item.retentionDays,
          createdAt: item.createdAt,
          updatedAt: new Date().toISOString(),
        };
        draft.memories.unshift(normalized);
        importedItems.push(normalized);
        added++;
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
    excludeSensitive: req.query.excludeSensitive === 'true',
    forCloud: req.query.forCloud === 'true',
    asOf: req.query.asOf ? String(req.query.asOf) : undefined,
    limit: req.query.limit ? Number(req.query.limit) : 12,
    maxHops: req.query.hops ? Number(req.query.hops) : 2,
    includeOutdated: req.query.includeOutdated === 'true',
    includeExpired: req.query.includeExpired === 'true',
    auditActor: 'api:retrieve',
  });
  res.json({ query: q, hits });
});

app.get('/api/memory/audit', (_req, res) => {
  res.json(knowledgeGraph.listAccessAudit(60));
});

app.post('/api/memory/prune', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const { includeConfirmed = false } = (req.body ?? {}) as { includeConfirmed?: boolean };
  const result = knowledgeGraph.pruneExpiredNodes({
    includeConfirmed: Boolean(includeConfirmed),
    actor: 'api:prune',
  });
  store.addAudit('Memory Graph', 'memory_prune_expired', 1, 'allowed', `Pruned ${result.removedCount} expired memory node(s).`);
  res.json(result);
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
    importance: typeof body.importance === 'number' ? body.importance : undefined,
    expiresAt: typeof body.expiresAt === 'string' ? body.expiresAt : null,
    aliases: Array.isArray(body.aliases) ? body.aliases.map(String) : [],
    tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
    sources: Array.isArray(body.sources) ? body.sources.map(String) : ['user'],
    freshnessDays: typeof body.freshnessDays === 'number' ? body.freshnessDays : null,
  });
  if (typeof body.connectToId === 'string' && body.connectToId) {
    const safeRel = typeof body.relType === 'string' ? normalizeRelationshipType(body.relType) : 'RELATED_TO';
    if (safeRel) {
      knowledgeGraph.createEdge({
        sourceId: node.id,
        targetId: body.connectToId,
        type: safeRel,
        sourceRef: 'user',
      });
    }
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

app.put('/api/memory/nodes/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const validated = validateMemoryNodeUpdate(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  const updated = knowledgeGraph.updateNode(
    req.params.id,
    validated.value as Parameters<KnowledgeGraphStore['updateNode']>[1]
  );
  if (!updated) {
    res.status(404).json({ error: 'Memory node not found.' });
    return;
  }
  store.addAudit('Memory Graph', 'node_update', 1, 'allowed', `Updated node "${updated.name}".`);
  res.json(updated);
});

app.delete('/api/memory/nodes/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const ok = knowledgeGraph.deleteNode(req.params.id);
  if (!ok) {
    res.status(404).json({ error: 'Memory node not found.' });
    return;
  }
  store.addAudit('Memory Graph', 'node_delete', 2, 'allowed', `Deleted memory node ${req.params.id}.`);
  res.json({ ok: true });
});

app.delete('/api/memory/projects/:projectKey', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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
    type?: string;
    confidence?: number;
  };
  if (!sourceId || !targetId || !type) {
    res.status(400).json({ error: 'sourceId, targetId, and type are required.' });
    return;
  }
  const relType = normalizeRelationshipType(String(type));
  if (!relType) {
    res.status(400).json({ error: `Unsupported relationship type: "${String(type)}".` });
    return;
  }
  const edge = knowledgeGraph.createEdge({ sourceId, targetId, type: relType, confidence, sourceRef: 'user' });
  if (!edge) {
    res.status(400).json({ error: 'Invalid relationship nodes or self-loop.' });
    return;
  }
  res.status(201).json(edge);
});

app.put('/api/memory/edges/:id', (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  let nextType: ReturnType<typeof normalizeRelationshipType> = null;
  if (body.type !== undefined) {
    nextType = normalizeRelationshipType(String(body.type));
    if (!nextType) {
      res.status(400).json({ error: `Unsupported relationship type: "${String(body.type)}".` });
      return;
    }
  }
  const updated = knowledgeGraph.updateEdge(req.params.id, {
    type: nextType ?? undefined,
    confidence: typeof body.confidence === 'number' ? body.confidence : undefined,
    sourceRef: typeof body.sourceRef === 'string' ? body.sourceRef : undefined,
    isCurrent: typeof body.isCurrent === 'boolean' ? body.isCurrent : undefined,
    validTo: body.validTo === null || typeof body.validTo === 'string' ? body.validTo : undefined,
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
  const { text, explicit = true, allowSensitive = false, projectKey = null, async: runAsync = false } = (req.body ?? {}) as {
    text?: string;
    explicit?: boolean;
    allowSensitive?: boolean;
    projectKey?: string | null;
    async?: boolean;
  };
  if (!text?.trim()) {
    res.status(400).json({ error: 'text is required.' });
    return;
  }
  if (runAsync) {
    const job = extractionQueue.enqueue({
      text: text.trim(),
      sourceRef: 'api:extract-async',
      explicitUserRequest: Boolean(explicit),
      allowSensitive: Boolean(allowSensitive),
      projectKey,
    });
    res.status(202).json(job);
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

app.get('/api/memory/extract/jobs', (_req, res) => {
  res.json(extractionQueue.listJobs(25));
});

app.post('/api/memory/extract/jobs/:id/cancel', (req, res) => {
  const ok = extractionQueue.cancel(req.params.id);
  if (!ok) {
    res.status(404).json({ error: 'Active extraction job not found.' });
    return;
  }
  res.json({ ok: true, job: extractionQueue.getJob(req.params.id) });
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

app.post('/api/memory/import/graph', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const bundle = (req.body ?? {}) as Parameters<KnowledgeGraphStore['importBundle']>[0];
  res.json(knowledgeGraph.importBundle(bundle));
});

app.post('/api/memory/clear', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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

const VALID_SEARCH_PROVIDER_IDS = new Set([
  'searxng',
  'wikipedia',
  'brave',
  'tavily',
  'langsearch',
]);

app.put('/api/research/providers/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const rawId = req.params.id;
  if (!VALID_SEARCH_PROVIDER_IDS.has(rawId)) {
    res.status(404).json({ error: 'Search provider not found.' });
    return;
  }
  const id = rawId as 'searxng' | 'wikipedia' | 'brave' | 'tavily' | 'langsearch';
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: {
    enabled?: boolean;
    priority?: number;
    endpoint?: string;
    options?: Record<string, unknown>;
  } = {};
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') {
      res.status(400).json({ error: 'enabled must be a boolean.' });
      return;
    }
    if (body.enabled === true && !requireExternalIntegrationsAuth(req, res)) return;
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
  if (body.options !== undefined) {
    if (!body.options || typeof body.options !== 'object' || Array.isArray(body.options)) {
      res.status(400).json({ error: 'options must be an object.' });
      return;
    }
    patch.options = body.options as Record<string, unknown>;
  }
  const result = searchProviders.updateProvider(id, patch);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result.provider);
});

app.post('/api/research/providers/:id/check', async (req: AuthenticatedRequest, res) => {
  if (!requireExternalIntegrationsAuth(req, res)) return;
  const rawId = req.params.id;
  if (!VALID_SEARCH_PROVIDER_IDS.has(rawId)) {
    res.status(404).json({ error: 'Search provider not found.' });
    return;
  }
  const id = rawId as 'searxng' | 'wikipedia' | 'brave' | 'tavily' | 'langsearch';
  const updated = await searchProviders.checkProviderHealth(id);
  if (!updated) {
    res.status(404).json({ error: 'Search provider not found.' });
    return;
  }
  res.json(updated);
});

app.post('/api/research/providers/:id/test', async (req: AuthenticatedRequest, res) => {
  if (!requireExternalIntegrationsAuth(req, res)) return;
  const rawId = req.params.id;
  if (!VALID_SEARCH_PROVIDER_IDS.has(rawId)) {
    res.status(404).json({ error: 'Search provider not found.' });
    return;
  }
  const id = rawId as 'searxng' | 'wikipedia' | 'brave' | 'tavily' | 'langsearch';
  const result = await searchProviders.testProviderConnection(id);
  res.status(result.ok ? 200 : 502).json(result);
});

app.post('/api/research/cache/prune', (_req, res) => {
  const pruned = searchProviders.pruneExpiredCache();
  res.json({ ok: true, pruned });
});

app.post('/api/research/classify', (req, res) => {
  const query = String((req.body ?? {}).query ?? '');
  res.json(classifyResearchNeed(query));
});

app.post('/api/research/search', async (req: AuthenticatedRequest, res) => {
  if (!requireExternalIntegrationsAuth(req, res)) return;
  const { query, maxResults = 6, options } = (req.body ?? {}) as {
    query?: string;
    maxResults?: number;
    options?: Record<string, unknown>;
  };
  if (!query?.trim()) {
    res.status(400).json({ error: 'query is required.' });
    return;
  }
  const safeMax = Number.isFinite(Number(maxResults))
    ? Math.max(1, Math.min(50, Math.trunc(Number(maxResults))))
    : 6;
  const result = await searchProviders.searchWithFallback(
    query.trim(),
    safeMax,
    undefined,
    options && typeof options === 'object' && !Array.isArray(options) ? options : undefined
  );
  res.json(result);
});

app.post('/api/research/fetch', async (req: AuthenticatedRequest, res) => {
  if (!requireExternalIntegrationsAuth(req, res)) return;
  const { url } = (req.body ?? {}) as { url?: string };
  if (!url?.trim()) {
    res.status(400).json({ error: 'Public URL is required.' });
    return;
  }
  const source = await researchAgent.fetchAndStoreUrl(url.trim());
  const status = source.domain === 'blocked' ? 400 : 200;
  res.status(status).json(source);
});

app.post('/api/research/run', async (req: AuthenticatedRequest, res) => {
  if (!requireExternalIntegrationsAuth(req, res)) return;
  const {
    query,
    fetchPages = true,
    maxSources = 4,
    projectKey = null,
    forceWeb = false,
    autoSaveFindings = false,
    searchOptions,
  } = (req.body ?? {}) as {
    query?: string;
    fetchPages?: boolean;
    maxSources?: number;
    projectKey?: string | null;
    forceWeb?: boolean;
    autoSaveFindings?: boolean;
    searchOptions?: Record<string, unknown>;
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
    searchOptions:
      searchOptions && typeof searchOptions === 'object' && !Array.isArray(searchOptions)
        ? searchOptions
        : undefined,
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

app.post('/api/research/jobs', (req: AuthenticatedRequest, res) => {
  if (!requireExternalIntegrationsAuth(req, res)) return;
  const {
    query,
    fetchPages = true,
    maxSources = 4,
    projectKey = null,
    forceWeb = false,
    autoSaveFindings = false,
    searchOptions,
  } = (req.body ?? {}) as {
    query?: string;
    fetchPages?: boolean;
    maxSources?: number;
    projectKey?: string | null;
    forceWeb?: boolean;
    autoSaveFindings?: boolean;
    searchOptions?: Record<string, unknown>;
  };
  if (!query?.trim()) {
    res.status(400).json({ error: 'query is required.' });
    return;
  }
  if (store.getState().emergencyStop) {
    res.status(423).json({ error: 'Emergency Stop is active. Release it before running external research.' });
    return;
  }
  const { job } = researchAgent.startResearchJob(query.trim(), {
    fetchPages: Boolean(fetchPages),
    maxSources,
    projectKey,
    forceWeb: Boolean(forceWeb),
    autoSaveFindings: Boolean(autoSaveFindings),
    searchOptions:
      searchOptions && typeof searchOptions === 'object' && !Array.isArray(searchOptions)
        ? searchOptions
        : undefined,
  });
  res.status(202).json(job);
});

app.get('/api/research/jobs', (_req, res) => {
  res.json(researchAgent.listJobs(20));
});

app.post('/api/research/jobs/:id/cancel', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const result = researchAgent.cancelResearchJob(req.params.id);
  if (!result.job) {
    res.status(404).json({ error: 'Research job not found.' });
    return;
  }
  res.json(result);
});

app.post('/api/research/reports/:id/save-findings', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const { projectKey = null } = (req.body ?? {}) as { projectKey?: string | null };
  const result = researchAgent.saveReportFindingsToMemory(req.params.id, projectKey);
  if (!result.ok) {
    res.status(404).json({ error: result.error });
    return;
  }
  store.addAudit(
    'Research -> Memory',
    'save_report_findings',
    1,
    'allowed',
    `Saved ${result.savedFindings.length} finding(s) from report ${req.params.id} (skipped ${result.skipped}).`
  );
  res.json(result);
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
  if (!result.ok) {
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
  if (!result.ok) {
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
  const { description, consentToken, consentDenied = false } = (req.body ?? {}) as {
    description?: string;
    consentToken?: string;
    consentDenied?: boolean;
  };
  if (!description || typeof description !== 'string' || !description.trim()) {
    res.status(400).json({ error: 'Workflow description is required.' });
    return;
  }
  const cleanDescription = description.trim();
  const state = store.getState();
  const decision = consentManager.evaluateCloudRequest({
    routingConfig: state.routingConfig,
    models: state.models.filter((m) => m.provider === 'cloud'),
    payload: {
      operation: 'automation_generate',
      prompt: cleanDescription,
    },
    consentToken: typeof consentToken === 'string' ? consentToken : undefined,
    consentDenied: Boolean(consentDenied),
  });
  const allowCloud = decision.allowed && decision.mode === 'cloud';
  const workflow = await generateWorkflowFromText(
    cleanDescription,
    state.voiceSettings.language,
    { allowCloud }
  );
  store.update((draft) => {
    draft.automations.unshift(workflow);
  });
  store.addAudit(
    'Automation Studio',
    'workflow_create',
    1,
    'allowed',
    `Created workflow "${workflow.name}" (${allowCloud ? 'cloud-assisted' : 'local-template'}).`
  );
  syncClients();
  res.status(201).json(workflow);
});

app.put('/api/automations/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'workflow id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const validated = validateAutomationUpdate(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  let wf: AutomationWorkflow | undefined;
  store.update((draft) => {
    wf = draft.automations.find((w) => w.id === idRes.value);
    if (wf) Object.assign(wf, validated.value);
  });
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  syncClients();
  res.json(wf);
});

app.post('/api/automations/:id/run', async (req: AuthenticatedRequest, res) => {
  const idRes = validateIdentifier(req.params.id, 'workflow id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const result = await automationEngine.runWorkflow(idRes.value, buildPrincipal(req));
  syncClients();
  res.status(result.httpStatus).json({
    ok: result.ok,
    status: result.status,
    summary: result.summary,
    stepResults: result.stepResults,
    approvalId: result.approvalId,
    log: result.log,
    error: result.ok ? undefined : result.summary,
    state: enrichStateWithSecurity(),
  });
});

app.post('/api/automations/:id/cancel', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'workflow id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const cancelled = automationEngine.cancelWorkflow(idRes.value);
  if (!cancelled) {
    res.status(404).json({ error: 'No active running execution for this workflow.' });
    return;
  }
  store.addAudit(buildPrincipal(req).label, `automation_cancel:${idRes.value}`, 1, 'blocked', `Cancelled running workflow ${idRes.value}.`);
  syncClients();
  res.json({ ok: true, cancelled: true, state: enrichStateWithSecurity() });
});

// --- Companion Device Direct Pairing & Companion API ---
app.post('/api/devices/pair/init', async (req: AuthenticatedRequest, res) => {
  const principalKind = req.jarvisAuth?.principal.kind;
  if (principalKind === 'device') {
    res.status(403).json({ error: 'Only the desktop owner session can initiate device pairing.' });
    return;
  }

  const { networkMode = 'local-wifi', hostHint = detectPrimaryHostHint(PORT) } = (req.body ?? {}) as {
    networkMode?: NetworkMode;
    hostHint?: string;
  };
  const safeHostHint =
    typeof hostHint === 'string' && hostHint.trim()
      ? hostHint.trim().slice(0, 120)
      : detectPrimaryHostHint(PORT);

  const created = authManager.createPairingSession({
    networkMode,
    hostHint: safeHostHint,
  });

  const payload = JSON.stringify({
    v: 1,
    app: 'Jarvis',
    host: safeHostHint,
    mode: networkMode,
    token: created.token,
    code: created.code,
    ws: '/ws',
  });
  const qrDataUrl = await QRCode.toDataURL(payload, {
    width: 220,
    margin: 2,
    color: { dark: '#06090F', light: '#E2E8F0' },
  });

  const session: PairingSession = {
    pairingId: created.pairingId,
    token: created.token,
    code: created.code,
    qrDataUrl,
    expiresAt: created.expiresAt,
    hostHint: safeHostHint,
    networkMode,
    used: false,
  };
  store.addAudit(
    'Device Center',
    'pairing_init',
    2,
    'system',
    `Generated time-limited QR pairing session (${created.pairingId}, mode ${networkMode}).`
  );
  res.json(session);
});

app.put('/api/devices/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'device id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const validated = validateDeviceUpdate(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  let found: PairedDevice | undefined;
  let shouldRevoke = false;
  let shouldCancelActiveOps = false;
  store.update((draft) => {
    found = draft.devices.find((d) => d.id === idRes.value);
    if (found) {
      if (validated.value.status) {
        found.status = validated.value.status;
        if (validated.value.status === 'revoked') {
          shouldRevoke = true;
          shouldCancelActiveOps = true;
        } else if (validated.value.status === 'disconnected') {
          shouldCancelActiveOps = true;
        }
      }
      if (validated.value.permissions) {
        if (
          validated.value.permissions.remoteCommands === false ||
          validated.value.permissions.approvals === false
        ) {
          shouldCancelActiveOps = true;
        }
        found.permissions = { ...found.permissions, ...validated.value.permissions };
      }
      if (validated.value.networkMode) found.networkMode = validated.value.networkMode;
      found.lastSeen = new Date().toISOString();
    }
  });
  if (!found) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }
  if (shouldRevoke) {
    const revokedIds = authManager.revokeDeviceSessions(idRes.value);
    disconnectSessions(new Set(revokedIds));
  }
  if (shouldCancelActiveOps) {
    executionControl.cancelOperationsForActor(
      idRes.value,
      'Companion device was revoked or its permissions were reduced.'
    );
  }
  syncClients();
  res.json(found);
});

app.delete('/api/devices/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const { id } = req.params;
  const revokedIds = authManager.revokeDeviceSessions(id);
  disconnectSessions(new Set(revokedIds));
  executionControl.cancelOperationsForActor(id, 'Companion device removed.');
  store.update((draft) => {
    draft.devices = draft.devices.filter((d) => d.id !== id);
  });
  store.addAudit('Device Center', 'device_revoked', 2, 'system', `Revoked paired device ${id} and invalidated ${revokedIds.length} active session(s).`);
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

app.post('/api/printers/discover', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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
  } catch {
    res.status(500).json({ error: 'LAN printer scan failed.' });
  }
});

app.post('/api/printers', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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
  if (!result.ok) {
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

app.put('/api/printers/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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
  if (!result.ok) {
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

app.delete('/api/printers/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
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

app.post('/api/printers/:id/command', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const { command, confirmed = false } = (req.body ?? {}) as {
    command?: unknown;
    confirmed?: boolean;
  };
  const cmdType =
    command && typeof command === 'object' && !Array.isArray(command)
      ? String((command as Record<string, unknown>).type ?? '')
      : '';
  const permAction = cmdType === 'emergency_stop' ? 'printer_emergency_stop' : 'printer_command';
  const perm = evaluatePermission({
    action: permAction,
    principal: buildPrincipal(req),
    permissionRules: store.getState().permissionRules,
    emergencyStop: executionControl.isLocked(),
    externalIntegrationsAuthorized: isExternalIntegrationsAuthorized(),
    hasExplicitApproval: permAction === 'printer_command' ? Boolean(confirmed) : false,
  });
  const blockOnPerm =
    permAction === 'printer_emergency_stop'
      ? !perm.allowed
      : !perm.allowed && perm.code !== 'APPROVAL_REQUIRED';
  if (blockOnPerm) {
    res.status(perm.code === 'EMERGENCY_STOP_ACTIVE' ? 423 : 403).json({
      allowed: false,
      code: perm.code,
      requiredLevel: perm.requiredLevel,
      reason: perm.reason,
    });
    return;
  }

  const auth = await printerManager.executeCommand(
    req.params.id,
    command as Parameters<PrinterManager['executeCommand']>[1],
    Boolean(confirmed),
    { emergencyStop: executionControl.isLocked() }
  );
  if (!auth) {
    res.status(404).json({ error: 'Printer not found.' });
    return;
  }
  const statusCode = auth.allowed
    ? 200
    : auth.code === 'EMERGENCY_STOP'
      ? 423
      : auth.code === 'UNSUPPORTED_CAPABILITY'
        ? 501
        : auth.code === 'UPSTREAM_ERROR'
          ? 502
          : auth.code === 'INVALID_COMMAND' ||
              auth.code === 'INVALID_FILENAME' ||
              auth.code === 'ARBITRARY_GCODE_BLOCKED'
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
  if (!camCheck.ok) {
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
      const rawContentType = String(upstreamRes.headers['content-type'] || '').trim();
      const baseMime = rawContentType.split(';')[0]?.trim().toLowerCase() || '';
      const allowedCameraMimes = new Set([
        'multipart/x-mixed-replace',
        'image/jpeg',
        'image/jpg',
        'image/png',
        'image/webp',
        'image/gif',
      ]);
      if (!allowedCameraMimes.has(baseMime)) {
        upstreamRes.resume();
        if (!res.headersSent) {
          res.status(502).json({ error: 'Camera stream returned an unsupported content type.' });
        }
        return;
      }
      res.setHeader('Content-Type', rawContentType);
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

app.use(
  '/api/print-studio',
  createPrintStudioRouter({
    manager: printStudioManager,
    store,
    executionControl,
    isExternalAuthorized: () => isExternalIntegrationsAuthorized(),
  })
);

// --- Centralized Integrations Center Catalog & Real Connection Tests ---
const getIntegrationCatalogDeps = () => ({
  getState: () => store.getState(),
  configManager,
  secretStore: configManager.secrets,
  searchRegistry: searchProviders,
  mcpManager,
  isExternalAuthorized: () => isExternalIntegrationsAuthorized(),
});

app.get('/api/integrations/catalog', (_req, res) => {
  res.json(buildIntegrationCatalog(getIntegrationCatalogDeps()));
});

app.post('/api/integrations/catalog/:id/test', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'integration id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const result = await testCatalogIntegration(getIntegrationCatalogDeps(), idRes.value);
  syncClients();
  res.status(result.ok ? 200 : result.status === 'planned' ? 400 : 200).json(result);
});

app.post('/api/integrations/catalog/:id/disconnect', async (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'integration id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const result = await disconnectCatalogIntegration(getIntegrationCatalogDeps(), idRes.value);
  syncStoreWithConfig(configManager.getConfig());
  syncClients();
  res.status(result.ok ? 200 : 400).json(result);
});

// --- Integrations / MCP ---
app.post('/api/integrations/:id/check', (req: AuthenticatedRequest, res) => {
  if (!requireExternalIntegrationsAuth(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'integration id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  let item: IntegrationItem | undefined;
  store.update((draft) => {
    item = draft.integrations.find((i) => i.id === idRes.value);
    if (item) {
      item.lastCheck = new Date().toISOString();
      // Do not fabricate "healthy" status without a live adapter check.
      item.healthStatus = 'standby';
    }
  });
  if (!item) {
    res.status(404).json({ error: 'Integration not found.' });
    return;
  }
  syncClients();
  res.json({
    ...item,
    note: 'Legacy integration entry has no live adapter probe; use /api/integrations/catalog/:id/test for verified connections.',
  });
});

app.put('/api/integrations/:id', (req: AuthenticatedRequest, res) => {
  if (!requireOwnerOrDesktop(req, res)) return;
  const idRes = validateIdentifier(req.params.id, 'integration id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const validated = validateIntegrationUpdate(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  // Enabling an external integration requires externalIntegrationsAuthorized; disconnecting always stays allowed.
  if (validated.value.connected === true && !requireExternalIntegrationsAuth(req, res)) return;

  let item: IntegrationItem | undefined;
  store.update((draft) => {
    item = draft.integrations.find((i) => i.id === idRes.value);
    if (item) {
      if (validated.value.connected !== undefined) item.connected = validated.value.connected;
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
  const idRes = validateIdentifier(req.params.id, 'task id');
  if (!idRes.ok) {
    res.status(400).json({ error: idRes.error });
    return;
  }
  const validated = validateTaskUpdate(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  let found = false;
  store.update((draft) => {
    const t = draft.tasks.find((x) => x.id === idRes.value);
    if (t) {
      found = true;
      Object.assign(t, validated.value);
    }
  });
  if (!found) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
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
  const validated = validateMediaUpdate(req.body);
  if (!validated.ok) {
    res.status(400).json({ error: validated.error });
    return;
  }
  store.update((draft) => {
    const { appVolumes, ...rest } = validated.value;
    draft.media = {
      ...draft.media,
      ...rest,
      appVolumes: appVolumes
        ? { ...draft.media.appVolumes, ...appVolumes }
        : draft.media.appVolumes,
    };
  });
  syncClients();
  res.json(store.getState().media);
});

// --- Frontend Serving ---
async function start(): Promise<void> {
  let viteServer: { close: () => Promise<void>; middlewares: express.RequestHandler } | null = null;

  if (!isProduction) {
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

    clearInterval(authPruneTimer);
    void ollamaModelManager.shutdown();
    extractionQueue.shutdown();
    researchAgent.shutdown();
    mcpManager.shutdown();
    printStudioManager.dispose();
    printerManager.shutdown();
    expansionHandles.shutdown();

    const voiceShutdown = Promise.allSettled([
      voiceModelManager.shutdown(),
      voiceService.shutdown(),
    ]);

    const finish = () => {
      memoryDb.close();
      server.close(() => {
        clearTimeout(forceTimer);
        process.exit(0);
      });
    };

    void voiceShutdown.finally(() => {
      if (viteServer) {
        viteServer.close().catch(() => {}).finally(finish);
      } else {
        finish();
      }
    });
  };
  process.once('SIGINT', handleShutdown);
  process.once('SIGTERM', handleShutdown);

  server.listen(PORT, effectiveNetwork.host, () => {
    const displayHost = effectiveNetwork.host.includes(':')
      ? `[${effectiveNetwork.host}]`
      : effectiveNetwork.host;
    console.log(
      `Jarvis server listening on http://${displayHost}:${PORT} (scope: ${effectiveNetwork.scope}, source: ${effectiveNetwork.source})`
    );
    if (effectiveNetwork.warning) {
      console.warn(`[Network Security] ${effectiveNetwork.warning}`);
    }
  });
}

start().catch((err) => {
  console.error('Failed to start Jarvis server:', err);
  process.exit(1);
});
