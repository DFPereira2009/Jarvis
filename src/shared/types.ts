export type JarvisState =
  | 'IDLE'
  | 'LISTENING'
  | 'PROCESSING'
  | 'THINKING'
  | 'SPEAKING'
  | 'EXECUTING'
  | 'ERROR';

export type PermissionLevel = 0 | 1 | 2 | 3;

export type WorkspaceTab =
  | 'hud'
  | 'dashboard'
  | 'agents'
  | 'automation'
  | 'memory'
  | 'ai'
  | 'optimizer'
  | 'printers'
  | 'research'
  | 'devices'
  | 'settings';

export type MemoryCategory =
  | 'short-term'
  | 'long-term'
  | 'project'
  | 'preference'
  | 'important';

export type TaskComplexity = 'simple' | 'standard' | 'complex' | 'vision' | 'code';

export type NetworkMode = 'local-wifi' | 'wireguard-tailscale' | 'usb-diagnostic';

export interface PermissionRule {
  id: string;
  action: string;
  category: string;
  level: PermissionLevel;
  description: string;
  autoExecute: boolean;
}

export interface RoutingDecision {
  provider: 'ollama' | 'cloud' | 'blocked';
  modelId: string;
  modelName: string;
  complexity: TaskComplexity;
  reason: string;
  requiresConsent: boolean;
  sensitiveDetected: string[];
  estimatedVramGb: number;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: 'ollama' | 'cloud';
  family: string;
  sizeGb: number;
  vramRequiredGb: number;
  ramRequiredGb: number;
  contextLength: number;
  strengths: string[];
  installed: boolean;
  loaded: boolean;
  quantization: string;
  supportsVision?: boolean;
  supportsTools?: boolean;
}

export interface AiRoutingConfig {
  preferLocal: boolean;
  hardwareAwareRouting: boolean;
  cloudEnabled: boolean;
  requireSensitiveConsent: boolean;
  explainSelection: boolean;
  ollamaUrl: string;
  activeLocalModelId: string;
  activeCloudModelId: string;
  hardwareProfile: {
    os: string;
    gpu: string;
    vramGb: number;
    ramGb: number;
    cpu: string;
  };
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  agentId?: string;
  agentName?: string;
  source?: 'desktop' | 'android' | 'voice';
  routing?: RoutingDecision;
  approvalId?: string;
  attachmentName?: string;
  toolActions?: Array<{
    name: string;
    level: PermissionLevel;
    status: 'executed' | 'queued-approval' | 'blocked';
    summary: string;
  }>;
}

export interface ApprovalRequest {
  id: string;
  title: string;
  action: string;
  level: PermissionLevel;
  source: string;
  agentName: string;
  preview: string;
  target: string;
  createdAt: string;
  status: 'pending' | 'approved' | 'rejected';
  decidedAt?: string;
  decidedBy?: 'desktop' | 'android';
  payload?: Record<string, unknown>;
}

export interface AgentProfile {
  id: string;
  name: string;
  role: string;
  description: string;
  modelId: string;
  maxPermissionLevel: PermissionLevel;
  tools: string[];
  status: 'idle' | 'running' | 'completed' | 'error';
  lastTask?: string;
  lastResult?: string;
  lastRunAt?: string;
  isCustom?: boolean;
  sharedContextEnabled: boolean;
}

export interface AgentRun {
  id: string;
  agentId: string;
  agentName: string;
  prompt: string;
  status: 'running' | 'completed' | 'blocked' | 'error';
  output: string;
  modelUsed: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
}

export interface MemoryItem {
  id: string;
  title: string;
  content: string;
  category: MemoryCategory;
  tags: string[];
  localOnly: boolean;
  retentionDays: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowNode {
  id: string;
  type: 'trigger' | 'condition' | 'action' | 'parallel';
  label: string;
  detail: string;
  permissionLevel: PermissionLevel;
}

export interface AutomationWorkflow {
  id: string;
  name: string;
  description: string;
  category: 'routine' | 'custom';
  trigger: string;
  voiceTrigger?: string;
  enabled: boolean;
  paused: boolean;
  nodes: WorkflowNode[];
  lastRunAt?: string;
  runCount: number;
  errorHandling: 'halt' | 'notify-and-continue' | 'retry-once';
}

export interface AutomationLog {
  id: string;
  workflowId: string;
  workflowName: string;
  status: 'completed' | 'paused-approval' | 'blocked' | 'error';
  summary: string;
  startedAt: string;
  durationMs: number;
}

export interface PairedDevice {
  id: string;
  name: string;
  platform: 'android';
  model: string;
  ipAddress: string;
  networkMode: NetworkMode;
  status: 'connected' | 'disconnected' | 'revoked';
  batteryPct: number;
  lastSeen: string;
  pairedAt: string;
  fingerprint: string;
  permissions: {
    remoteCommands: boolean;
    approvals: boolean;
    notifications: boolean;
    fileTransfer: boolean;
    remoteMic: boolean;
    mediaControls: boolean;
    locationOnRequest: boolean;
  };
}

export interface PairingSession {
  token: string;
  code: string;
  qrDataUrl: string;
  expiresAt: string;
  hostHint: string;
  networkMode: NetworkMode;
  used: boolean;
}

export interface DeviceNotification {
  id: string;
  direction: 'windows-to-android' | 'android-to-windows';
  deviceId: string;
  deviceName: string;
  title: string;
  body: string;
  kind: 'notification' | 'reminder' | 'approval' | 'file' | 'command' | 'link';
  timestamp: string;
}

export interface IntegrationItem {
  id: string;
  name: string;
  category: 'mcp' | 'messaging' | 'media' | 'dev' | 'home' | 'windows';
  description: string;
  connected: boolean;
  endpoint: string;
  healthStatus: 'healthy' | 'standby' | 'error';
  lastCheck?: string;
  maxPermissionLevel: PermissionLevel;
  tools: string[];
}

export interface TaskItem {
  id: string;
  title: string;
  priority: 'high' | 'medium' | 'low';
  dueAt?: string;
  completed: boolean;
  category: string;
  syncedToAndroid: boolean;
  createdAt: string;
}

export interface NoteItem {
  id: string;
  title: string;
  content: string;
  updatedAt: string;
  pinned?: boolean;
}

export interface ReminderItem {
  id: string;
  title: string;
  timeLabel: string;
  recurring?: string;
  active: boolean;
}

export interface MediaState {
  source: 'Spotify' | 'YouTube' | 'Local';
  title: string;
  artist: string;
  playing: boolean;
  masterVolume: number;
  appVolumes: Record<string, number>;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  level: PermissionLevel;
  outcome: 'allowed' | 'approved' | 'rejected' | 'blocked' | 'emergency-stop' | 'system';
  detail: string;
}

export interface VoiceSettings {
  language: 'pt-PT' | 'en-GB';
  wakeWord: string;
  continuousListening: boolean;
  pushToTalkKey: string;
  voiceName: string;
  rate: number;
  pitch: number;
  spokenConfirmations: boolean;
  remoteMicEnabled: boolean;
  micKilled: boolean;
}

export interface AppearanceSettings {
  mode: 'standard' | 'compact' | 'fullscreen';
  reducedMotion: boolean;
  showRoutingExplanation: boolean;
}

export interface SystemMetrics {
  hostname: string;
  platform: string;
  cpuModel: string;
  cpuCores: number;
  cpuUsagePct: number;
  ramTotalGb: number;
  ramUsedGb: number;
  ramUsagePct: number;
  uptimeSec: number;
  timestamp: string;
  targetHardware: {
    gpu: string;
    vramTotalGb: number;
    vramAllocatedGb: number;
    ramBudgetGb: number;
    cpu: string;
  };
}

export type PerformanceProfile = 'balanced' | 'focus' | 'gaming' | 'eco';

export type OptimizerActionId =
  | 'unload_idle_vram'
  | 'clean_temp_backups'
  | 'pause_background_routines'
  | 'trim_runtime_memory'
  | 'flush_dns';

export interface OptimizerRecommendation {
  id: OptimizerActionId;
  title: string;
  description: string;
  impactLabel: string;
  category: 'memory' | 'vram' | 'storage' | 'routines' | 'network';
  level: PermissionLevel;
  available: boolean;
  needsApproval: boolean;
  potentialGainPts: number;
  platformNote?: string;
}

export interface OptimizerProcess {
  pid: number;
  name: string;
  cpuPct: number;
  memoryMb: number;
  isCurrent?: boolean;
}

export interface OptimizerReport {
  score: number;
  status: 'optimal' | 'good' | 'attention';
  profile: PerformanceProfile;
  scannedAt: string;
  platform: string;
  isWindows: boolean;
  loadAvg: [number, number, number];
  disk: {
    totalGb: number;
    usedGb: number;
    freeGb: number;
    usagePct: number;
    available: boolean;
  };
  storage: {
    backupCount: number;
    backupBytes: number;
    staleTmpCount: number;
    staleTmpBytes: number;
    osTmpEntries: number;
  };
  runtime: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
  };
  vram: {
    gpu: string;
    totalGb: number;
    allocatedGb: number;
    usagePct: number;
    loadedModels: Array<{
      id: string;
      name: string;
      vramGb: number;
      isActive: boolean;
    }>;
  };
  activeRoutinesCount: number;
  processes: OptimizerProcess[];
  recommendations: OptimizerRecommendation[];
  recentActions: AuditEntry[];
}

export type PrinterProviderId =
  | 'creality-stock'
  | 'moonraker'
  | 'octoprint'
  | 'klipper'
  | 'prusalink'
  | 'duet'
  | 'bambu-lan'
  | 'custom';

export type CapabilitySupportStatus =
  | 'supported'
  | 'unsupported'
  | 'unavailable'
  | 'not_verified';

export interface PrinterCapabilityDescriptor {
  statusMonitoring: CapabilitySupportStatus;
  temperatureMonitoring: CapabilitySupportStatus;
  printProgress: CapabilitySupportStatus;
  fileManagement: CapabilitySupportStatus;
  printControl: CapabilitySupportStatus;
  motionControl: CapabilitySupportStatus;
  heaterControl: CapabilitySupportStatus;
  fanControl: CapabilitySupportStatus;
  cameraSupport: CapabilitySupportStatus;
  firmwareInfo: CapabilitySupportStatus;
}

export type PrinterConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type PrinterJobState =
  | 'idle'
  | 'printing'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'error'
  | 'unknown';

export interface PrinterCapabilities {
  readTelemetry: boolean;
  cameraStream: boolean;
  fileList: boolean;
  uploadGcode: boolean;
  printControl: boolean;
  pauseResume: boolean;
  cancelPrint: boolean;
  orcaSlicerBridge: boolean;
  heaterControl?: boolean;
  fanControl?: boolean;
  motionControl?: boolean;
  emergencyStop?: boolean;
}

export interface PrinterProfile {
  id: string;
  name: string;
  provider: PrinterProviderId;
  host: string;
  httpPort: number;
  wsPort: number;
  manufacturer?: string;
  model?: string;
  enabled?: boolean;
  readOnlyMode?: boolean;
  hasApiKey?: boolean;
  apiKeyHint?: string | null;
  cameraEnabled: boolean;
  cameraUrl?: string;
  addedAt: string;
  lastConnectedAt?: string;
}

export interface PrinterTempSample {
  ts: string;
  nozzleActual: number | null;
  nozzleTarget: number | null;
  bedActual: number | null;
  bedTarget: number | null;
}

export interface PrinterFileEntry {
  name: string;
  sizeBytes?: number;
  modifiedAt?: string;
}

export interface PrinterTelemetry {
  connectionState: PrinterConnectionState;
  jobState: PrinterJobState;
  manufacturer?: string | null;
  model: string | null;
  firmwareVersion: string | null;
  nozzleTempC: number | null;
  nozzleTargetC: number | null;
  bedTempC: number | null;
  bedTargetC: number | null;
  progressPct: number | null;
  elapsedSec: number | null;
  remainingSec: number | null;
  currentLayer: number | null;
  totalLayers: number | null;
  fileName: string | null;
  fanSpeedPct: number | null;
  position?: { x: number | null; y: number | null; z: number | null } | null;
  files?: PrinterFileEntry[] | null;
  lastUpdatedAt: string | null;
  errorMessage: string | null;
  samples: PrinterTempSample[];
}

export interface PrinterDeviceLogEntry {
  ts: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface PrinterRuntimeSnapshot {
  profile: PrinterProfile;
  capabilities: PrinterCapabilities;
  capabilityDetails?: PrinterCapabilityDescriptor;
  protocolStatus?: 'implemented' | 'unsupported';
  readOnlyPhase: boolean;
  telemetry: PrinterTelemetry;
  logs?: PrinterDeviceLogEntry[];
}

export interface DiscoveredPrinter {
  host: string;
  httpPort: number;
  wsPort: number;
  provider: PrinterProviderId;
  protocolLabel?: string;
  model: string | null;
  firmwareVersion: string | null;
  cameraLikelyAvailable: boolean;
  requiresApiKey?: boolean;
  responseMs: number;
}

export type PrinterWriteCommand =
  | { type: 'upload_gcode'; filename: string }
  | { type: 'start_print'; filename: string }
  | { type: 'pause_print' }
  | { type: 'resume_print' }
  | { type: 'cancel_print' }
  | { type: 'set_heaters'; nozzleTargetC?: number; bedTargetC?: number }
  | { type: 'set_fan'; speedPct: number }
  | { type: 'home_axes'; axes: 'X' | 'Y' | 'Z' | 'XYZ' }
  | { type: 'emergency_stop' };

// Reserved for Phase 2 print history & filament inventory
export interface PrintHistoryRecord {
  id: string;
  printerId: string;
  fileName: string;
  startedAt: string;
  finishedAt?: string;
  durationSec?: number;
  status: 'completed' | 'cancelled' | 'failed';
  estimatedFilamentG?: number;
  estimatedCostEur?: number;
}

export interface FilamentSpool {
  id: string;
  name: string;
  material: string;
  color: string;
  weightTotalG: number;
  weightRemainingG: number;
  pricePerKgEur: number;
}

export type GraphEntityType =
  | 'user'
  | 'person'
  | 'device'
  | 'application'
  | 'project'
  | 'technology'
  | 'agent'
  | 'preference'
  | 'routine'
  | 'procedure'
  | 'event'
  | 'task'
  | 'document'
  | 'concept'
  | 'source'
  | 'research_finding'
  | 'location'
  | 'fact';

export type GraphMemoryKind =
  | 'episodic'
  | 'semantic'
  | 'procedural'
  | 'preference'
  | 'project'
  | 'working';

export type EpistemicStatus =
  | 'confirmed'
  | 'inferred'
  | 'temporary'
  | 'uncertain'
  | 'outdated'
  | 'external_research';

export type PrivacyClass = 'personal' | 'project' | 'external' | 'sensitive';

export type RelationshipType =
  | 'OWNS'
  | 'CONTAINS'
  | 'USES'
  | 'RUNS'
  | 'DEVELOPS'
  | 'WORKS_ON'
  | 'CREATED'
  | 'INTEGRATES'
  | 'CONFIGURED_WITH'
  | 'PREFERS'
  | 'BELONGS_TO'
  | 'CAUSED'
  | 'DESCRIBES'
  | 'COMPLETED'
  | 'DEPENDS_ON'
  | 'SUPPORTS'
  | 'CONTRADICTS'
  | 'SUPERSEDES'
  | 'REPLACED_BY'
  | 'RELATED_TO'
  | 'LEARNED_FROM';

export interface GraphNode {
  id: string;
  entityType: GraphEntityType;
  memoryKind: GraphMemoryKind;
  name: string;
  canonicalKey?: string;
  aliases: string[];
  description: string;
  projectKey: string | null;
  properties: Record<string, string | number | boolean | null>;
  status: EpistemicStatus;
  privacy: PrivacyClass;
  confidence: number; // 0..1
  sources: string[];
  tags: string[];
  validFrom: string;
  validTo: string | null;
  learnedAt: string;
  updatedAt: string;
  isCurrent: boolean;
  supersedesId: string | null;
  evidenceCount: number;
  freshnessDays: number | null;
}

export interface GraphEdge {
  id: string;
  sourceId: string;
  targetId: string;
  type: RelationshipType;
  confidence: number;
  sourceRef: string | null;
  validFrom: string;
  validTo: string | null;
  isCurrent: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryBackupInfo {
  filename: string;
  sizeBytes: number;
  createdAt: string;
  valid: boolean;
  detail: string;
}

export interface MemoryContradiction {
  id: string;
  existingNodeId: string;
  existingValue: string;
  proposedNodeId: string | null;
  proposedValue: string;
  subjectName: string;
  reason: string;
  status: 'open' | 'kept-existing' | 'accepted-new' | 'preserved-both';
  detectedAt: string;
  resolvedAt: string | null;
}

export interface GraphViewPayload {
  nodes: GraphNode[];
  edges: GraphEdge[];
  totalNodes: number;
  totalEdges: number;
  truncated: boolean;
  projects: string[];
  clusters: Array<{ entityType: GraphEntityType; count: number }>;
}

export interface HybridRetrievalHit {
  node: GraphNode;
  score: number;
  reasons: string[];
  hopDistance: number;
  connectedVia?: string;
}

export interface MemoryOverview {
  engine: 'sqlite-fts5';
  schemaVersion: number;
  dbPath: string;
  totalNodes: number;
  currentNodes: number;
  outdatedNodes: number;
  totalEdges: number;
  openContradictions: number;
  externalSources: number;
  workingItems: number;
  byKind: Record<GraphMemoryKind, number>;
  byStatus: Record<EpistemicStatus, number>;
  projects: string[];
  lastConsolidationAt: string | null;
  lastIntegrityOk: boolean;
}

export interface ResearchDecision {
  mode:
    | 'direct'
    | 'local_memory'
    | 'local_knowledge'
    | 'web_search'
    | 'official_docs'
    | 'comparative_research'
    | 'continue_project'
    | 'complex_delegation';
  needsWeb: boolean;
  needsMemory: boolean;
  delegateToResearchAgent: boolean;
  compareMultipleSources: boolean;
  reason: string;
  suggestedQueries: string[];
}

export type SearchProviderId = 'searxng' | 'wikipedia' | 'brave' | 'tavily';

export interface SearchProviderConfig {
  id: SearchProviderId;
  name: string;
  enabled: boolean;
  priority: number;
  endpoint: string;
  requiresApiKey: boolean;
  paidPossible: boolean;
  envVarName: string | null;
  configured: boolean;
  lastStatus: 'unknown' | 'healthy' | 'degraded' | 'unavailable';
  lastCheckAt: string | null;
  lastError: string | null;
  cooldownUntil?: string | null;
  lastRateLimitAt?: string | null;
}

export type SourceQualityTier = 'official' | 'academic' | 'reputable' | 'community' | 'unknown';

export interface ResearchSourceRecord {
  id: string;
  url: string;
  title: string;
  domain: string;
  publisher: string;
  publishedAt: string | null;
  updatedAt: string | null;
  retrievedAt: string;
  provider: SearchProviderId | 'direct-fetch';
  qualityTier: SourceQualityTier;
  confidence: number;
  excerpt: string;
  contentText: string;
  tables: string[][][];
  injectionFlags: string[];
  inaccessibleReason: string | null;
  savedToMemoryNodeId: string | null;
  projectKey?: string | null;
  freshnessDays?: number | null;
  expiresAt?: string | null;
}

export interface ResearchReport {
  id: string;
  query: string;
  decision: ResearchDecision;
  subQueries: string[];
  providersUsed: string[];
  summary: string;
  verifiedFacts: Array<{ claim: string; sourceIds: string[] }>;
  conclusions: string[];
  opinions: Array<{ claim: string; sourceIds: string[] }>;
  unverified: string[];
  contradictions: string[];
  sources: ResearchSourceRecord[];
  memoryContextUsed: Array<{ nodeId: string; name: string; reason: string }>;
  savedFindings?: Array<{ nodeId: string; name: string; projectKey: string | null }>;
  memoryContradictions?: string[];
  linkedEntities?: string[];
  generatedBy: string;
  createdAt: string;
}

export interface OpenJarvisState {
  jarvisState: JarvisState;
  emergencyStop: boolean;
  automationsKilled: boolean;
  messages: ChatMessage[];
  approvals: ApprovalRequest[];
  permissionRules: PermissionRule[];
  models: ModelInfo[];
  routingConfig: AiRoutingConfig;
  agents: AgentProfile[];
  agentRuns: AgentRun[];
  memories: MemoryItem[];
  automations: AutomationWorkflow[];
  automationLogs: AutomationLog[];
  devices: PairedDevice[];
  deviceNotifications: DeviceNotification[];
  printers: PrinterProfile[];
  integrations: IntegrationItem[];
  tasks: TaskItem[];
  notes: NoteItem[];
  reminders: ReminderItem[];
  media: MediaState;
  auditLog: AuditEntry[];
  voiceSettings: VoiceSettings;
  appearance: AppearanceSettings;
  performanceProfile?: PerformanceProfile;
  lastBackupAt?: string;
}

export interface JarvisDesktopAppInfo {
  name: string;
  version: string;
  platform: string;
  arch: string;
  isDev: boolean;
  installMode?: 'portable' | 'installed' | 'development';
  dataDir: string;
  localOrigin: string | null;
}

export interface JarvisDesktopStartupStatus {
  status: string;
  detail: string;
  error: string | null;
  url: string | null;
  port: number | null;
  logs: string[];
}

export interface JarvisDesktopWindowState {
  isMaximized: boolean;
  isMinimized: boolean;
  isFocused: boolean;
}

export interface JarvisDesktopBridge {
  readonly isDesktop: true;
  readonly platform: string;
  getAppInfo: () => Promise<JarvisDesktopAppInfo>;
  getStartupStatus: () => Promise<JarvisDesktopStartupStatus>;
  retryStartup: () => Promise<{ ok: boolean; url?: string; error?: string }>;
  restartBackend: () => Promise<{ ok: boolean; url?: string; error?: string }>;
  openDataFolder: () => Promise<{ ok: boolean; error?: string }>;
  notify: (payload: {
    title: string;
    body: string;
    silent?: boolean;
  }) => Promise<{ ok: boolean; shown: boolean; throttled?: boolean; error?: string }>;
  windowControl: (
    action: 'minimize' | 'maximize' | 'restore' | 'close'
  ) => Promise<{ ok: boolean; isMaximized?: boolean; error?: string }>;
  getWindowState: () => Promise<JarvisDesktopWindowState>;
  quitApp: () => Promise<void>;
  onStartupStatus: (cb: (status: JarvisDesktopStartupStatus) => void) => () => void;
  onWindowStateChange: (cb: (state: JarvisDesktopWindowState) => void) => () => void;
}

declare global {
  interface Window {
    jarvisDesktop?: JarvisDesktopBridge;
  }
}
