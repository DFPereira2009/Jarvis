import type { VoiceAudioProcessingConfig } from './voiceAudioDsp';

export type JarvisState =
  | 'IDLE'
  | 'LISTENING'
  | 'PROCESSING'
  | 'THINKING'
  | 'SPEAKING'
  | 'EXECUTING'
  | 'ERROR';

export type PermissionLevel = 0 | 1 | 2 | 3;

export type RiskLevel = 'READ_ONLY' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type ApprovalExecutionStatus =
  | 'not-started'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'revoked'
  | 'unsupported';

export type WorkspaceTab =
  | 'hud'
  | 'browser'
  | 'chat'
  | 'dashboard'
  | 'agents'
  | 'automation'
  | 'memory'
  | 'ai'
  | 'optimizer'
  | 'printers'
  | 'recorder'
  | 'research'
  | 'devices'
  | 'workspace'
  | 'projects'
  | 'calendar'
  | 'content'
  | 'inbox'
  | 'integrations'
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

export type AiProviderId = 'ollama' | 'openrouter' | 'nvidia' | 'gemini';

export type AiErrorCategory =
  | 'connectivity'
  | 'authentication'
  | 'billing'
  | 'configuration'
  | 'rate_limit'
  | 'provider'
  | 'timeout'
  | 'aborted'
  | 'policy'
  | 'unknown';

export interface AiStructuredError {
  category: AiErrorCategory;
  errorCode: AiErrorCode;
  provider: AiProviderId | 'cloud' | 'unknown';
  modelId?: string;
  httpStatus?: number;
  message: string;
  cause?: string;
  retryable: boolean;
  recoveryHint?: string;
}

export interface ProviderCapabilities {
  chat: boolean;
  streaming: boolean;
  vision: boolean;
  tools: boolean;
  modelDiscovery: boolean;
  customEndpoint: boolean;
}

export interface AiProviderSummary {
  id: AiProviderId;
  name: string;
  kind: 'local' | 'cloud';
  configured: boolean;
  reachable: boolean | null;
  status:
    | 'ready'
    | 'configured_untested'
    | 'auth_failed'
    | 'temporarily_unavailable'
    | 'offline'
    | 'degraded'
    | 'unconfigured';
  endpoint: string;
  modelsCount: number;
  keyHint?: string | null;
  capabilities: ProviderCapabilities;
  lastError?: string | null;
  lastCheckedAt?: string | null;
}

export interface AiRouteSelection {
  providerId: AiProviderId;
  modelId: string;
  modelName: string;
  reason: string;
  requiresConsent: boolean;
}

export interface RoutingDecision {
  provider: 'ollama' | 'cloud' | 'blocked';
  providerId?: AiProviderId;
  modelId: string;
  modelName: string;
  requestedModelId?: string;
  actualModelId?: string;
  executedBy?: string;
  complexity: TaskComplexity;
  reason: string;
  requiresConsent: boolean;
  sensitiveDetected: string[];
  estimatedVramGb: number;
  selectionMode?: 'auto' | 'manual';
  errorCode?: AiErrorCode;
  fallbackApplied?: boolean;
  compatibility?: ModelCompatibilityStatus;
  executionTier?: ModelExecutionTier;
  warning?: string;
  memoryEstimateGb?: number;
}

export type AiErrorCode =
  | 'connection_failed'
  | 'missing_key'
  | 'auth_failed'
  | 'billing_required'
  | 'rate_limit'
  | 'invalid_request'
  | 'model_not_found'
  | 'not_installed'
  | 'timeout'
  | 'aborted'
  | 'invalid_config'
  | 'context_overflow'
  | 'insufficient_memory'
  | 'provider_error'
  | 'empty_response'
  | 'policy_blocked';

export type ModelAvailabilityStatus =
  | 'available'
  | 'missing'
  | 'offline'
  | 'incompatible'
  | 'unconfigured';

export type ModelCompatibilityStatus =
  | 'recommended'
  | 'compatible'
  | 'tight'
  | 'incompatible'
  | 'unknown';

export type ModelExecutionTier =
  | 'vram'
  | 'offload'
  | 'exceeds_ram'
  | 'unknown'
  | 'unavailable';

export type OllamaThinkMode = 'off' | 'auto' | 'on';

export interface OllamaRuntimeModel {
  id: string;
  name: string;
  sizeGb: number;
  sizeVramGb: number;
  expiresAt: string | null;
}

export interface DiscoveredOllamaModel {
  id: string;
  name: string;
  sizeGb: number;
  parameterSize: string | null;
  quantization: string;
  family: string;
  digest?: string;
  modifiedAt?: string;
  capabilities?: string[];
  supportsVision?: boolean;
  supportsTools?: boolean;
  supportsThinking?: boolean;
  contextLength?: number;
}

export interface OllamaProbeResult {
  reachable: boolean;
  endpoint: string;
  models: string[];
  detailedModels?: DiscoveredOllamaModel[];
  runningModels?: OllamaRuntimeModel[];
  psAvailable?: boolean;
  latencyMs?: number;
  error?: string;
  errorCode?: AiErrorCode;
}

export interface ModelDiagnosticsStep {
  id: 'connectivity' | 'availability' | 'inference' | 'completion';
  label: string;
  status: 'pass' | 'fail' | 'skipped';
  detail: string;
  latencyMs?: number;
}

export interface ModelDiagnosticsReport {
  ok: boolean;
  provider: 'ollama' | 'cloud' | 'none';
  modelId: string;
  modelName: string;
  selectionMode: 'auto' | 'manual';
  checkedAt: string;
  totalLatencyMs: number;
  apiConnected: boolean;
  modelAvailable: boolean;
  modelResponded: boolean;
  errorCode?: AiErrorCode;
  error?: string;
  sampleResponse?: string;
  steps: ModelDiagnosticsStep[];
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: 'ollama' | 'cloud';
  providerId?: AiProviderId;
  family: string;
  sizeGb: number;
  vramRequiredGb: number;
  ramRequiredGb: number;
  contextLength: number;
  strengths: string[];
  installed: boolean;
  loaded: boolean;
  quantization: string;
  status?: 'ready' | 'active' | 'error' | 'missing' | 'offline';
  pricingLabel?: string;
  compatReasons?: string[];
  supportsVision?: boolean;
  supportsTools?: boolean;
  supportsThinking?: boolean;
  capabilities?: string[];
  source?: 'discovered' | 'catalog' | 'cloud';
  parameterSize?: string | null;
  estimatedRamGb?: number | null;
  vramVerified?: boolean;
  runtimeLoaded?: boolean;
  runtimeVramGb?: number | null;
  runtimeSizeGb?: number | null;
  runtimeExpiresAt?: string | null;
  lastLatencyMs?: number | null;
  lastCheckedAt?: string | null;
  lastError?: string | null;
  availabilityStatus?: ModelAvailabilityStatus;
  compatibility?: ModelCompatibilityStatus;
  executionTier?: ModelExecutionTier;
  compatibilityReason?: string;
}

export interface AiRoutingConfig {
  preferLocal: boolean;
  hardwareAwareRouting: boolean;
  cloudEnabled: boolean;
  requireSensitiveConsent: boolean;
  explainSelection: boolean;
  ollamaUrl: string;
  nvidiaBaseUrl?: string;
  activeLocalModelId: string;
  activeCloudModelId: string;
  selectionMode?: 'auto' | 'manual';
  manualModelId?: string | null;
  manualProvider?: 'ollama' | 'cloud' | AiProviderId | null;
  ollamaKeepAlive?: string;
  defaultContextWindow?: number;
  ollamaThinkMode?: OllamaThinkMode;
  ollamaInitialTimeoutMs?: number;
  ollamaStallTimeoutMs?: number;
  ollamaDiagnosticsTimeoutMs?: number;
  lastOllamaStatus?: 'unknown' | 'running' | 'offline' | 'error';
  lastOllamaError?: string | null;
  lastOllamaProbeAt?: string | null;
  hardwareProfile: {
    os: string;
    gpu: string;
    vramGb: number;
    ramGb: number;
    cpu: string;
    vramFreeGb?: number | null;
    availableRamGb?: number | null;
    vramMeasured?: boolean;
  };
}

export type ResearchErrorCode =
  | 'missing_key'
  | 'missing_endpoint'
  | 'invalid_endpoint'
  | 'auth_failed'
  | 'quota_exhausted'
  | 'rate_limit'
  | 'timeout'
  | 'network_error'
  | 'invalid_response'
  | 'malformed_response'
  | 'service_error'
  | 'no_results'
  | 'blocked_policy'
  | 'not_configured'
  | 'cancelled';

export type ResearchExecutionStatus =
  | 'not_needed'
  | 'skipped_intent'
  | 'blocked_policy'
  | 'not_configured'
  | 'executing'
  | 'executed'
  | 'no_results'
  | 'partial_results'
  | 'provider_error'
  | 'network_error'
  | 'timeout'
  | 'authentication_error'
  | 'rate_limited'
  | 'cancelled';

export interface ChatResearchSource {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  provider?: string;
  publishedAt?: string | null;
  qualityTier?: 'primary' | 'secondary' | 'community' | 'unknown';
}

export interface ChatResearchMeta {
  needed: boolean;
  status: 'ok' | 'partial' | 'failed' | 'blocked' | 'skipped';
  executionStatus?: ResearchExecutionStatus;
  query?: string;
  freshness?: LangSearchFreshness;
  locale?: string;
  country?: string;
  reason?: string;
  providersUsed: string[];
  attemptedProviders?: string[];
  emptyProviders?: string[];
  skippedProviders?: Array<{
    provider: string;
    code: ResearchErrorCode;
    message: string;
  }>;
  fallbackUsed: boolean;
  sources: ChatResearchSource[];
  errors: Array<{
    provider: string;
    code: ResearchErrorCode;
    message: string;
  }>;
  summary?: string;
  durationMs?: number;
}

export type BrowserContextScope = 'page' | 'selection' | 'metadata';
export type BrowserContextMode = 'one_shot' | 'linked';
export type BrowserContextDefaultPolicy = 'ask' | 'off' | 'session_local';

export interface BrowserExtractOptions {
  scope?: BrowserContextScope;
  tabId?: string;
  maxChars?: number;
}

export interface ChatBrowserContext {
  url: string;
  title: string;
  textLength: number;
  truncated?: boolean;
  originalChars?: number;
  truncatedReason?: string;
  processingMode?: 'local' | 'cloud';
  scope?: BrowserContextScope;
  tabId?: string;
  capturedAt?: string;
  navigationRevision?: number;
  stale?: boolean;
  mode?: BrowserContextMode;
  injectionFlags?: string[];
  redactedCount?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  agentId?: string;
  agentName?: string;
  source?: 'desktop' | 'android' | 'voice';
  ephemeral?: boolean;
  routing?: RoutingDecision;
  approvalId?: string;
  attachmentName?: string;
  errorCode?: AiErrorCode;
  retryable?: boolean;
  fallbackWarning?: {
    message: string;
    errorCode?: AiErrorCode;
    retryable?: boolean;
    providerId?: AiProviderId;
    modelId?: string;
  };
  researchMeta?: ChatResearchMeta;
  browserContext?: ChatBrowserContext;
  toolActions?: Array<{
    name: string;
    level: PermissionLevel;
    status: 'executed' | 'queued-approval' | 'blocked';
    summary: string;
  }>;
}

export type IntegrationCatalogStatus =
  | 'connected'
  | 'needs_setup'
  | 'available'
  | 'unverified'
  | 'error'
  | 'planned';

export type IntegrationCatalogCategory =
  | 'ai_provider'
  | 'web_research'
  | 'mcp'
  | 'messaging'
  | 'productivity'
  | 'development'
  | 'media'
  | 'automation'
  | 'custom';

export interface IntegrationCatalogEntry {
  id: string;
  name: string;
  category: IntegrationCatalogCategory;
  description: string;
  implemented: boolean;
  connectable: boolean;
  status: IntegrationCatalogStatus;
  statusLabel: string;
  statusDetail: string;
  authType: 'none' | 'api_key' | 'url_endpoint' | 'local_service' | 'mcp' | 'oauth_planned';
  secretKeyName?: string;
  secretConfigured?: boolean;
  secretHint?: string | null;
  endpoint?: string | null;
  endpointConfigKey?: 'searxngUrl' | 'ollamaUrl' | 'nvidiaBaseUrl';
  endpointEditable?: boolean;
  capabilities: string[];
  lastCheckedAt?: string | null;
  lastError?: string | null;
  docsNote?: string;
  canDisconnect?: boolean;
  canTest?: boolean;
  priority?: number;
  settingsRoute?: WorkspaceTab;
}

export interface IntegrationCatalogResponse {
  checkedAt: string;
  externalIntegrationsAuthorized: boolean;
  items: IntegrationCatalogEntry[];
  summary: {
    total: number;
    connected: number;
    needsSetup: number;
    unverified: number;
    available: number;
    error: number;
    planned: number;
  };
}

export interface IntegrationTestResult {
  ok: boolean;
  id: string;
  status: IntegrationCatalogStatus;
  statusLabel: string;
  message: string;
  errorCode?: string;
  latencyMs?: number;
  checkedAt: string;
}

export interface JarvisBrowserTab {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  favicon?: string | null;
  error?: string | null;
  lastUpdatedAt: string;
  navigationRevision?: number;
  lastNavigatedAt?: string;
}

export interface JarvisBrowserBookmark {
  id: string;
  url: string;
  title: string;
  createdAt: string;
}

export interface JarvisBrowserHistoryEntry {
  id: string;
  url: string;
  title: string;
  visitedAt: string;
}

export interface JarvisBrowserDownload {
  id: string;
  url: string;
  filename: string;
  savePath: string | null;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted' | 'blocked';
  startedAt: string;
  completedAt?: string | null;
  error?: string | null;
}

export interface JarvisSearchEngine {
  id: string;
  name: string;
  urlTemplate: string;
  isBuiltIn: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface JarvisBrowserSearchHistoryEntry {
  id: string;
  query: string;
  engineId: string;
  engineName: string;
  url: string;
  searchedAt: string;
}

export interface JarvisBrowserSearchMeta {
  query: string;
  engineId: string;
  engineName: string;
  url: string;
}

export interface JarvisBrowserState {
  supported: boolean;
  partition: string;
  activeTabId: string | null;
  tabs: JarvisBrowserTab[];
  bookmarks: JarvisBrowserBookmark[];
  history: JarvisBrowserHistoryEntry[];
  searchHistory?: JarvisBrowserSearchHistoryEntry[];
  downloads: JarvisBrowserDownload[];
  visible: boolean;
  homeUrl: string;
  defaultSearchEngineId?: string;
  searchEngineUrl: string;
  searchEngines?: JarvisSearchEngine[];
}

export interface JarvisBrowserPageContent {
  ok: boolean;
  url?: string;
  title?: string;
  text?: string;
  textLength?: number;
  truncated?: boolean;
  scope?: BrowserContextScope;
  tabId?: string;
  capturedAt?: string;
  navigationRevision?: number;
  selectionEmpty?: boolean;
  redactedCount?: number;
  originalChars?: number;
  error?: string;
}

export interface JarvisBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface JarvisBrowserActionResult {
  ok: boolean;
  error?: string;
  state?: JarvisBrowserState;
  tabId?: string;
  engine?: JarvisSearchEngine;
  search?: JarvisBrowserSearchMeta;
}

export interface ApprovalRequest {
  id: string;
  title: string;
  action: string;
  level: PermissionLevel;
  riskLevel?: RiskLevel;
  source: string;
  agentId?: string;
  agentName: string;
  preview: string;
  impact?: string;
  target: string;
  createdAt: string;
  expiresAt?: string;
  digest?: string;
  ephemeral?: boolean;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled' | 'revoked';
  executionStatus?: ApprovalExecutionStatus;
  executionResult?: string;
  executionError?: string;
  executedAt?: string;
  cancelledAt?: string;
  decidedAt?: string;
  decidedBy?: 'desktop' | 'android' | 'owner';
  payload?: Record<string, unknown>;
  toolResult?: ToolExecutionResult;
}

export interface AgentProfile {
  id: string;
  name: string;
  role: string;
  specialization?: string;
  description: string;
  systemPrompt?: string;
  modelId: string;
  maxPermissionLevel: PermissionLevel;
  tools: string[];
  enabled?: boolean;
  timeoutMs?: number;
  maxIterations?: number;
  maxTokens?: number;
  contextWindow?: number;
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

export type OrchestratorTaskStatus =
  | 'CREATED'
  | 'PLANNING'
  | 'DELEGATED'
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'BLOCKED';

export type OrchestratorTaskComplexity = 'simple' | 'moderate' | 'complex';

export type PlannerMode = 'llm' | 'heuristic' | 'override';

export type AgentMessageType =
  | 'DELEGATE_TASK'
  | 'TASK_RESULT'
  | 'TASK_ERROR'
  | 'TASK_BLOCKED'
  | 'STATUS_UPDATE'
  | 'CONTEXT_REQUEST'
  | 'CLARIFICATION_REQUEST'
  | 'APPROVAL_REQUIRED'
  | 'DEPENDENCY_COMPLETED';

export interface PlannedToolSpec {
  tool: string;
  args?: Record<string, unknown>;
  targetLabel?: string;
  idempotent?: boolean;
}

export interface AgentMessage {
  id: string;
  taskId: string;
  correlationId: string;
  stepId: string;
  senderAgentId: string;
  recipientAgentId: string;
  messageType: AgentMessageType;
  context: string;
  expectedOutput: string;
  constraints: string[];
  timestamp: string;
}

export type ToolExecutionResultStatus =
  | 'success'
  | 'failed'
  | 'blocked'
  | 'cancelled'
  | 'unsupported'
  | 'uncertain'
  | 'waiting_approval';

export interface ToolUncertaintyInfo {
  uncertain: boolean;
  reason: string;
  idempotencyKey?: string;
  recoverable?: boolean;
  resolution?: 'confirmed-applied' | 'confirmed-not-applied' | 'dismissed';
  resolvedAt?: string;
  resolvedBy?: string;
  resolutionNote?: string;
}

export interface ToolExecutionResult {
  executionId: string;
  toolId: string;
  status: ToolExecutionResultStatus;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  output?: unknown;
  outputText: string;
  errorCode?: string;
  errorDescription?: string;
  approvalId?: string;
  uncertain?: ToolUncertaintyInfo;
}

export interface ToolExecutionLedgerEntry {
  executionId: string;
  idempotencyKey: string;
  taskId?: string;
  stepId?: string;
  toolId: string;
  agentId?: string;
  status: ToolExecutionResultStatus;
  idempotent: boolean;
  uncertainOutcome: boolean;
  resolution?: 'confirmed-applied' | 'confirmed-not-applied' | 'dismissed';
  resolvedBy?: string;
  resolvedAt?: string;
  resolutionNote?: string;
  approvalId?: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  result: ToolExecutionResult;
}

export interface ToolExecutionRecord {
  id: string;
  stepId: string;
  agentId: string;
  tool: string;
  argsSummary: string;
  status:
    | 'executed'
    | 'blocked'
    | 'approval-required'
    | 'unsupported'
    | 'invalid-args'
    | 'failed'
    | 'uncertain';
  untrustedData: boolean;
  injectionFlags: string[];
  detail: string;
  durationMs: number;
  timestamp: string;
  approvalId?: string;
  idempotent?: boolean;
  idempotencyKey?: string;
  executionResult?: ToolExecutionResult;
}

export type ToolExecutionKind =
  | 'local-tool'
  | 'approval-gated'
  | 'external-unsupported'
  | 'governance'
  | 'safety'
  | 'orchestrator'
  | 'mcp';

export interface ToolCatalogEntry {
  id: string;
  category: string;
  description: string;
  riskLevel: RiskLevel;
  requiredLevel: PermissionLevel;
  requiresApproval: boolean;
  requiresExternalAuth: boolean;
  ownerOrDesktopOnly: boolean;
  idempotent: boolean;
  supportsCancellation: boolean;
  executionKind: ToolExecutionKind;
  status: 'ready' | 'approval-required' | 'unsupported' | 'unavailable';
  available: boolean;
  argSchemaSummary: string;
  allowedArgKeys: string[];
  unsupportedReason?: string;
  mcpServerId?: string;
}

export type McpServerTransport = 'http' | 'stdio';

export type McpServerHealth = 'healthy' | 'standby' | 'degraded' | 'disconnected' | 'revoked';

export interface McpDiscoveredTool {
  canonicalToolId: string;
  remoteToolName: string;
  description: string;
  inputSchemaSummary: string;
  allowedArgKeys: string[];
  riskLevel: RiskLevel;
  requiredLevel: PermissionLevel;
  registered: boolean;
  blockedReason?: string;
}

export interface McpServerStatus {
  id: string;
  name: string;
  transport: McpServerTransport;
  endpoint?: string;
  command?: string;
  enabled: boolean;
  revoked: boolean;
  healthStatus: McpServerHealth;
  lastCheckedAt?: string;
  lastError?: string;
  timeoutMs: number;
  hasCredentials: boolean;
  activeOperations: number;
  allowedToolNames: string[];
  discoveredTools: McpDiscoveredTool[];
}

export interface OrchestratorStep {
  id: string;
  taskId: string;
  correlationId: string;
  orderIndex: number;
  groupIndex: number;
  agentId: string;
  agentName: string;
  title: string;
  objective: string;
  expectedOutput: string;
  dependsOn: string[];
  requestedTools: string[];
  toolRequests?: PlannedToolSpec[];
  completedToolCount?: number;
  pausedToolIndex?: number;
  status: OrchestratorTaskStatus;
  depth: number;
  attempts: number;
  maxRetries: number;
  assignedModelId?: string;
  executedModel?: string;
  effectiveMaxPermissionLevel: PermissionLevel;
  toolCalls: ToolExecutionRecord[];
  output?: string;
  error?: string;
  blockedReason?: string;
  approvalId?: string;
  approvalDigest?: string;
  approvalAction?: string;
  approvalTarget?: string;
  untrustedWarnings: string[];
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  resumedAt?: string;
  checkpointAt?: string;
  uncertainOutcome?: boolean;
  uncertaintyReason?: string;
}

export interface OrchestratorTask {
  id: string;
  correlationId: string;
  prompt: string;
  source: 'desktop' | 'android' | 'voice';
  mode: 'direct' | 'single-agent' | 'multi-agent';
  plannerMode?: PlannerMode;
  complexity?: OrchestratorTaskComplexity;
  planValidated?: boolean;
  validationWarnings?: string[];
  projectKey?: string;
  status: OrchestratorTaskStatus;
  coordinatorAgentId: string;
  initiatorPrincipalId: string;
  planReason: string;
  summary?: string;
  finalOutput?: string;
  validationPassed?: boolean;
  validationNotes?: string;
  delegationDepth: number;
  maxDelegationDepth: number;
  maxSteps: number;
  steps: OrchestratorStep[];
  messages: AgentMessage[];
  approvalIds: string[];
  resumedFromStepId?: string;
  resumedAt?: string;
  recoveryStatus?: 'none' | 'resumed' | 'requires-review' | 'failed-closed';
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  cancelledBy?: string;
}

export interface OrchestratorPolicyConfig {
  maxDelegationDepth: number;
  maxConcurrentSubtasks: number;
  maxStepsPerTask: number;
  defaultStepTimeoutMs: number;
  defaultMaxIterations: number;
  defaultMaxTokens: number;
  allowRetryOnce: boolean;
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

export interface AutomationStepResult {
  nodeId: string;
  label: string;
  status: 'completed' | 'paused-approval' | 'blocked' | 'cancelled' | 'unsupported' | 'error';
  detail: string;
  durationMs: number;
}

export interface AutomationLog {
  id: string;
  workflowId: string;
  workflowName: string;
  status: 'running' | 'completed' | 'paused-approval' | 'blocked' | 'cancelled' | 'unsupported' | 'error';
  summary: string;
  startedAt: string;
  durationMs: number;
  stepResults?: AutomationStepResult[];
  cancelledBy?: string;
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
  pairingId?: string;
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
  // Phase 3 offline STT/TTS optional extensions (preserving existing defaults)
  sttEngine?: 'web-speech' | 'whisper-cpp' | 'sherpa-onnx';
  sttModelId?: string;
  sttLanguageMode?: 'manual' | 'auto';
  sttQuality?: 'fast' | 'balanced' | 'accurate';
  sttDeviceId?: string;
  ttsEngine?: 'web-speech' | 'piper' | 'chatterbox-local' | 'espeak';
  ttsModelId?: string;
  ttsExpressiveness?: number;
  sttUseCpuFallback?: boolean;
  ttsUseCpuFallback?: boolean;
  chatterboxEndpoint?: string;
  voiceCloningConsent?: boolean;
  persistTranscripts?: boolean;
  ttsVolume?: number;
  piperNoiseScale?: number;
  piperNoiseWidth?: number;
  piperSentenceSilence?: number;
  piperSpeakerId?: number | null;
  activeVoiceProfileId?: string | null;
  voiceStudio?: VoiceAudioProcessingConfig;
}

export interface AppearanceSettings {
  mode: 'standard' | 'compact' | 'fullscreen';
  reducedMotion: boolean;
  showRoutingExplanation: boolean;
  selectedAgentId?: string;
  colorScheme?: 'dark' | 'light';
}

export interface SystemMetrics {
  hostname: string;
  platform: string;
  cpuModel: string;
  cpuCores: number;
  cpuUsagePct: number;
  cpuFreqMhz?: number | null;
  cpuTempC?: number | null;
  ramTotalGb: number;
  ramUsedGb: number;
  ramUsagePct: number;
  uptimeSec: number;
  timestamp: string;
  targetHardware: {
    gpu: string;
    vramTotalGb: number;
    vramAllocatedGb: number;
    vramFreeGb?: number | null;
    gpuUtilizationPct?: number | null;
    gpuTempC?: number | null;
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
    measured?: boolean;
    freeGb?: number | null;
    usedGb?: number | null;
    loadedModels: Array<{
      id: string;
      name: string;
      vramGb: number;
      isActive: boolean;
      verified?: boolean;
    }>;
  };
  hardware?: {
    cpuModel: string;
    cpuCores: number;
    ramTotalGb: number;
    ramAvailableGb: number;
    ramUsedGb: number;
    gpuVendor: string;
    gpuModel: string;
    vramTotalGb: number;
    vramUsedGb: number | null;
    vramFreeGb: number | null;
    vramMeasured: boolean;
    note: string;
  };
  ollamaReachable?: boolean;
  ollamaStatusMessage?: string;
  runningOllamaModels?: Array<{
    id: string;
    name: string;
    sizeGb: number;
    vramGb: number;
    expiresAt: string | null;
    isActive: boolean;
  }>;
  modelPerformance?: Array<{
    id: string;
    name: string;
    provider: 'ollama' | 'cloud';
    contextLength: number;
    sizeGb: number;
    quantization: string;
    estimatedRamGb: number | null;
    vramVerified: boolean;
    compatibility: ModelCompatibilityStatus;
    compatibilityReason: string;
    lastLatencyMs: number | null;
    installed: boolean;
    runtimeLoaded: boolean;
  }>;
  suggestedPullModels?: Array<{
    id: string;
    label: string;
    estimatedRamGb: number;
    reason: string;
    installed: boolean;
  }>;
  appliedOptimizations?: AppliedOptimizationRecord[];
  lastOptimizationSnapshot?: OptimizationSnapshot | null;
  activeRoutinesCount: number;
  processes: OptimizerProcess[];
  recommendations: OptimizerRecommendation[];
  recentActions: AuditEntry[];
}

export interface OptimizationSnapshot {
  capturedAt: string;
  reason: string;
  performanceProfile: PerformanceProfile;
  ollamaKeepAlive?: string;
  defaultContextWindow?: number;
  hardwareAwareRouting: boolean;
  selectionMode?: 'auto' | 'manual';
  activeLocalModelId: string;
  automationPauseStates: Array<{ id: string; paused: boolean }>;
}

export interface AppliedOptimizationRecord {
  id: string;
  label: string;
  appliedAt: string;
  before: Record<string, string | number | boolean | null>;
  after: Record<string, string | number | boolean | null>;
  note?: string;
  rollbackAvailable: boolean;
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
  emergencyStopSemantics?: 'hardware-estop-endpoint' | 'unsupported' | 'read-only-phase';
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
  | 'PART_OF'
  | 'USES'
  | 'RUNS'
  | 'DEVELOPS'
  | 'WORKS_ON'
  | 'CREATED'
  | 'CREATED_BY'
  | 'DECIDED'
  | 'DERIVED_FROM'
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
  importance?: number; // 0..1
  expiresAt?: string | null;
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

export interface RetrievalScoreBreakdown {
  fts: number;
  vector: number;
  embedding: number;
  alias: number;
  graph: number;
  recency: number;
  importance: number;
  confidence: number;
  project: number;
  status: number;
}

export interface HybridRetrievalHit {
  node: GraphNode;
  score: number;
  reasons: string[];
  hopDistance: number;
  connectedVia?: string;
  scoreBreakdown?: RetrievalScoreBreakdown;
}

export interface MemoryAccessAuditEntry {
  id: string;
  actor: string;
  agentId: string | null;
  action: string;
  nodeId: string | null;
  detail: string;
  timestamp: string;
}

export interface MemoryExtractionJobStatus {
  id: string;
  sourceRef: string;
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
  savedNodeIds: string[];
  contradictionIds: string[];
  linkedEdges: number;
  skippedReason: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface MemoryOverview {
  engine: 'sqlite-fts5';
  schemaVersion: number;
  dbPath: string;
  totalNodes: number;
  currentNodes: number;
  outdatedNodes: number;
  expiredNodes?: number;
  totalEdges: number;
  openContradictions: number;
  externalSources: number;
  workingItems: number;
  embeddingsCount?: number;
  auditEventsCount?: number;
  byKind: Record<GraphMemoryKind, number>;
  byStatus: Record<EpistemicStatus, number>;
  projects: string[];
  lastConsolidationAt: string | null;
  lastIntegrityOk: boolean;
}

export type ResearchIntentCategory =
  | 'general'
  | 'weather'
  | 'news'
  | 'latest_version'
  | 'current_event'
  | 'encyclopedic'
  | 'docs'
  | 'comparison'
  | 'memory'
  | 'hardware'
  | 'meta_capability'
  | 'follow_up';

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
  intentCategory?: ResearchIntentCategory;
  isFollowUp?: boolean;
  isMetaQuestion?: boolean;
  usedHistory?: boolean;
}

export type SearchProviderId = 'searxng' | 'wikipedia' | 'brave' | 'tavily' | 'langsearch';

export type LangSearchFreshness = 'noLimit' | 'oneDay' | 'oneWeek' | 'oneMonth' | 'oneYear';

export type LangSearchTransport = 'api' | 'mcp';

export interface SearchProviderOptions {
  transport?: LangSearchTransport;
  maxResults?: number;
  freshness?: LangSearchFreshness;
  language?: string;
  country?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
  includeFullText?: boolean;
  maxCharacters?: number;
}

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
  options?: SearchProviderOptions;
}

export type SourceQualityTier = 'official' | 'academic' | 'reputable' | 'community' | 'unknown';

export interface ResearchExtractedClaim {
  claim: string;
  evidence: string;
  confidence: number;
  category: 'fact' | 'opinion' | 'limitation';
}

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
  contentHash?: string | null;
  duplicateOfSourceId?: string | null;
  snippetOnly?: boolean;
  outdatedWarning?: string | null;
  extractedClaims?: ResearchExtractedClaim[];
  reliabilityNotes?: string[];
  highlights?: string[];
  tokenUsage?: { inputTokens?: number; outputTokens?: number } | null;
}

export type ResearchJobState =
  | 'queued'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface ResearchJobRecord {
  id: string;
  query: string;
  projectKey: string | null;
  status: ResearchJobState;
  stage: string;
  progressPct: number;
  error: string | null;
  reportId: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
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
  providerErrors?: Array<{
    provider: string;
    errorCode: ResearchErrorCode;
    message: string;
  }>;
  skippedProviders?: Array<{
    provider: string;
    errorCode: ResearchErrorCode;
    message: string;
  }>;
  noResultProviders?: Array<{
    provider: string;
    errorCode: 'no_results';
    message: string;
  }>;
  attemptedProviders?: string[];
  emptyProviders?: string[];
  effectiveQuery?: string;
  executionStatus?: ResearchExecutionStatus;
  fallbackUsed?: boolean;
  contradictions: string[];
  unresolvedQuestions?: string[];
  limitations?: string[];
  duplicateSources?: Array<{ sourceId: string; duplicateOfSourceId: string; reason: string }>;
  status?: ResearchJobState;
  jobId?: string | null;
  sources: ResearchSourceRecord[];
  memoryContextUsed: Array<{ nodeId: string; name: string; reason: string }>;
  savedFindings?: Array<{ nodeId: string; name: string; projectKey: string | null }>;
  memoryContradictions?: string[];
  linkedEntities?: string[];
  generatedBy: string;
  createdAt: string;
}

export interface EmergencyStopStatus {
  appEmergencyStop: boolean;
  softwareLock: boolean;
  engagedAt: string | null;
  engagedBy: string | null;
  reason: string | null;
  activeOperationCount: number;
  printerEmergencySemantics: string;
}

export interface OpenJarvisState {
  jarvisState: JarvisState;
  emergencyStop: boolean;
  emergencyStopState?: EmergencyStopStatus;
  executionPolicy?: {
    scheduledExecutionEnabled: boolean;
  };
  automationsKilled: boolean;
  messages: ChatMessage[];
  approvals: ApprovalRequest[];
  permissionRules: PermissionRule[];
  models: ModelInfo[];
  routingConfig: AiRoutingConfig;
  agents: AgentProfile[];
  agentRuns: AgentRun[];
  orchestratorTasks?: OrchestratorTask[];
  orchestratorPolicy?: OrchestratorPolicyConfig;
  toolCatalog?: ToolCatalogEntry[];
  mcpServers?: McpServerStatus[];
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
  voiceProfiles?: import('./voiceProfiles').VoiceProfile[];
  agentVoiceConfigs?: Record<string, import('./voiceProfiles').AgentVoiceConfig>;
  appearance: AppearanceSettings;
  performanceProfile?: PerformanceProfile;
  optimizationSnapshot?: OptimizationSnapshot | null;
  appliedOptimizations?: AppliedOptimizationRecord[];
  lastBackupAt?: string;
}

export interface JarvisDesktopAppInfo {
  name: string;
  version: string;
  buildId?: string | null;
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

export type AudioFlow = 'render' | 'capture';

export interface AudioDeviceInfo {
  id: string;
  name: string;
  flow: AudioFlow;
  isDefault: boolean;
  state: 'active' | 'disabled' | 'unplugged' | 'unknown';
}

export interface AudioMasterState {
  deviceId: string | null;
  deviceName: string | null;
  volumePct: number | null;
  muted: boolean | null;
}

export interface AudioSessionInfo {
  id: string;
  pid: number;
  name: string;
  displayName: string;
  volumePct: number | null;
  muted: boolean | null;
  state: 'active' | 'inactive' | 'expired';
}

export interface NativeAudioCapabilities {
  enumerateDevices: boolean;
  masterVolume: boolean;
  masterMute: boolean;
  setDefaultPlayback: boolean;
  setDefaultRecording: boolean;
  perAppSessions: boolean;
}

export interface NativeAudioSnapshot {
  supported: boolean;
  platform: string;
  backend: 'windows-core-audio' | 'linux-pulse' | 'unsupported' | 'browser-unavailable';
  reason?: string;
  updatedAt: string;
  playbackDevices: AudioDeviceInfo[];
  recordingDevices: AudioDeviceInfo[];
  master: AudioMasterState | null;
  sessions: AudioSessionInfo[];
  capabilities: NativeAudioCapabilities;
}

export interface NativeAudioActionResult {
  ok: boolean;
  error?: string;
  snapshot?: NativeAudioSnapshot;
}

export type AppUpdateStatus =
  | 'idle'
  | 'dev-disabled'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'portable-update-available'
  | 'incompatible'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'cancelled'
  | 'error';

export interface AppReleaseInfo {
  version: string;
  tag: string;
  name: string;
  buildId?: string | null;
  builtAt?: string | null;
  publishedAt: string | null;
  releaseNotes: string;
  htmlUrl: string;
  installerAssetName: string | null;
  installerAssetSize: number | null;
  portableAssetName: string | null;
  hasChecksumFile: boolean;
  hasUpdaterMetadata: boolean;
  prerelease: boolean;
  compatible?: boolean;
  compatibilityReason?: string | null;
  missingMetadata?: boolean;
  missingMetadataReason?: string | null;
}

export interface AppUpdateProgress {
  percent: number;
  transferredBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
}

export interface AppUpdatePrefs {
  autoCheckEnabled: boolean;
  checkIntervalHours: number;
  allowPrerelease: boolean;
}

export interface AppUpdateState {
  status: AppUpdateStatus;
  currentVersion: string;
  currentBuildId?: string | null;
  currentBuiltAt?: string | null;
  installMode: 'portable' | 'installed' | 'development';
  canAutoInstall: boolean;
  repository: string;
  latestRelease: AppReleaseInfo | null;
  versionComparison?: 'newer' | 'equal' | 'older-remote' | 'none';
  buildComparison?: 'match' | 'different' | 'unknown';
  progress: AppUpdateProgress | null;
  lastCheckedAt: string | null;
  downloadedFilePath: string | null;
  integrityVerified: boolean;
  error: string | null;
  recoveryHint: string | null;
  justUpdatedFrom: string | null;
  prefs: AppUpdatePrefs;
}

export interface AppUpdateActionResult {
  ok: boolean;
  error?: string;
  state?: AppUpdateState;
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
  getAudioState: () => Promise<NativeAudioSnapshot>;
  setMasterVolume: (volumePct: number) => Promise<NativeAudioActionResult>;
  setMasterMute: (muted: boolean) => Promise<NativeAudioActionResult>;
  setDefaultAudioDevice: (
    flow: AudioFlow,
    deviceId: string
  ) => Promise<NativeAudioActionResult>;
  setAudioSessionVolume: (
    sessionId: string,
    volumePct: number
  ) => Promise<NativeAudioActionResult>;
  setAudioSessionMute: (
    sessionId: string,
    muted: boolean
  ) => Promise<NativeAudioActionResult>;
  onAudioStateChange: (cb: (snapshot: NativeAudioSnapshot) => void) => () => void;
  onStartupStatus: (cb: (status: JarvisDesktopStartupStatus) => void) => () => void;
  onWindowStateChange: (cb: (state: JarvisDesktopWindowState) => void) => () => void;
  getUpdateState: () => Promise<AppUpdateState>;
  checkForUpdates: () => Promise<AppUpdateActionResult>;
  downloadUpdate: () => Promise<AppUpdateActionResult>;
  cancelUpdateDownload: () => Promise<AppUpdateActionResult>;
  installUpdate: (confirmed: boolean) => Promise<AppUpdateActionResult>;
  setUpdatePrefs: (patch: Partial<AppUpdatePrefs>) => Promise<AppUpdateActionResult>;
  openReleasePage: (url: string) => Promise<{ ok: boolean; error?: string }>;
  onUpdateStateChange: (cb: (state: AppUpdateState) => void) => () => void;
  // Integrated Desktop Browser (WebContentsView)
  browserGetState?: () => Promise<JarvisBrowserState>;
  browserSetVisible?: (visible: boolean) => Promise<JarvisBrowserActionResult>;
  browserSetBounds?: (bounds: JarvisBrowserBounds) => Promise<JarvisBrowserActionResult>;
  browserCreateTab?: (url?: string, activate?: boolean) => Promise<JarvisBrowserActionResult>;
  browserCloseTab?: (tabId: string) => Promise<JarvisBrowserActionResult>;
  browserSelectTab?: (tabId: string) => Promise<JarvisBrowserActionResult>;
  browserNavigate?: (input: string, tabId?: string, options?: { engineId?: string }) => Promise<JarvisBrowserActionResult>;
  browserSearch?: (query: string, options?: { engineId?: string; tabId?: string }) => Promise<JarvisBrowserActionResult>;
  browserSetDefaultSearchEngine?: (engineId: string) => Promise<JarvisBrowserActionResult>;
  browserAddSearchEngine?: (payload: { name: string; urlTemplate: string }) => Promise<JarvisBrowserActionResult>;
  browserUpdateSearchEngine?: (engineId: string, payload: { name?: string; urlTemplate?: string }) => Promise<JarvisBrowserActionResult>;
  browserDeleteSearchEngine?: (engineId: string) => Promise<JarvisBrowserActionResult>;
  browserRestoreDefaultSearchEngines?: (options?: { removeCustom?: boolean; confirmed?: boolean }) => Promise<JarvisBrowserActionResult>;
  browserRepeatSearch?: (entryId: string, tabId?: string) => Promise<JarvisBrowserActionResult>;
  browserRemoveSearchHistory?: (entryId: string) => Promise<JarvisBrowserActionResult>;
  browserClearSearchHistory?: () => Promise<JarvisBrowserActionResult>;
  browserGoBack?: (tabId?: string) => Promise<JarvisBrowserActionResult>;
  browserGoForward?: (tabId?: string) => Promise<JarvisBrowserActionResult>;
  browserReload?: (tabId?: string) => Promise<JarvisBrowserActionResult>;
  browserStop?: (tabId?: string) => Promise<JarvisBrowserActionResult>;
  browserToggleBookmark?: (url: string, title?: string) => Promise<JarvisBrowserActionResult>;
  browserRemoveBookmark?: (bookmarkId: string) => Promise<JarvisBrowserActionResult>;
  browserClearHistory?: () => Promise<JarvisBrowserActionResult>;
  browserClearSessionData?: (options?: { clearSearchHistory?: boolean }) => Promise<JarvisBrowserActionResult>;
  browserExtractActivePage?: (options?: BrowserExtractOptions) => Promise<JarvisBrowserPageContent>;
  browserUpdateSettings?: (patch: { homeUrl?: string; defaultSearchEngineId?: string; searchEngineUrl?: string; persistSession?: boolean }) => Promise<JarvisBrowserActionResult>;
  onBrowserStateChange?: (cb: (state: JarvisBrowserState) => void) => () => void;
  // Background Ollama Runtime Manager (Electron Main)
  ollamaGetState?: () => Promise<OllamaDesktopRuntimeState>;
  ollamaEnsureRunning?: () => Promise<OllamaDesktopActionResult>;
  ollamaRefreshModels?: () => Promise<OllamaDesktopActionResult>;
  ollamaStopOwned?: () => Promise<OllamaDesktopActionResult>;
  ollamaSetEndpoint?: (endpoint: string) => Promise<OllamaDesktopActionResult>;
  onOllamaStateChange?: (cb: (state: OllamaDesktopRuntimeState) => void) => () => void;
  // Native Screen Recording & Capture
  recorderGetState?: () => Promise<import('./screenRecorder').ScreenRecorderState>;
  recorderListSources?: (options?: {
    types?: Array<'screen' | 'window'>;
    thumbnailWidth?: number;
    thumbnailHeight?: number;
  }) => Promise<import('./screenRecorder').ScreenRecorderSourcesResult>;
  recorderStartSession?: (payload: {
    sourceId: string;
    sourceType: 'screen' | 'window';
    sourceName: string;
    fileName?: string;
    mimeType?: string;
    qualityPreset?: string;
    width?: number;
    height?: number;
    fps?: number;
    includeMic?: boolean;
    includeSystemAudio?: boolean;
  }) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderAppendChunk?: (
    sessionId: string,
    chunk: Uint8Array | ArrayBuffer
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderPauseSession?: (
    sessionId: string
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderResumeSession?: (
    sessionId: string
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderStopSession?: (
    sessionId: string
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderAbortSession?: (
    sessionId: string,
    reason?: string
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderSaveScreenshot?: (payload: {
    dataUrl: string;
    fileName?: string;
    sourceName?: string;
    sourceType?: 'screen' | 'window';
    width?: number;
    height?: number;
  }) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderRename?: (
    recordingId: string,
    newName: string
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderReadChunk?: (
    recordingId: string,
    offset?: number,
    length?: number
  ) => Promise<import('./screenRecorder').ScreenRecorderChunkResult>;
  recorderExport?: (
    recordingId: string
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderReveal?: (
    recordingId: string
  ) => Promise<{ ok: boolean; error?: string }>;
  recorderOpen?: (
    recordingId: string
  ) => Promise<{ ok: boolean; error?: string }>;
  recorderOpenFolder?: () => Promise<{ ok: boolean; error?: string }>;
  recorderDelete?: (
    recordingId: string,
    confirmed: boolean
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderRecoverPartial?: (
    fileName: string
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderDeletePartial?: (
    fileName: string,
    confirmed: boolean
  ) => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  recorderReindexOrphans?: () => Promise<import('./screenRecorder').ScreenRecorderActionResult>;
  onRecorderShutdownRequest?: (
    cb: (request: import('./screenRecorder').RecorderShutdownRequest) => void
  ) => () => void;
  recorderShutdownAck?: (
    requestId: string,
    payload: import('./screenRecorder').RecorderShutdownAckPayload
  ) => Promise<{ ok: boolean }>;
  onRecorderStateChange?: (
    cb: (state: import('./screenRecorder').ScreenRecorderState) => void
  ) => () => void;
  // Phase 4 Browser Automation (grant-authorized IPC)
  browserCaptureViewport?: (options?: Record<string, unknown>) => Promise<import('./browserAgentTypes').BrowserCaptureResult>;
  browserAutomateAction?: (
    action: Record<string, unknown>,
    target: Record<string, unknown>,
    authGrant?: Record<string, unknown>
  ) => Promise<import('./browserAgentTypes').BrowserActionExecutionResult>;
  browserAutomateEmergencyStop?: (
    engaged: boolean,
    reason?: string,
    recoveryGrant?: Record<string, unknown>
  ) => Promise<{ ok: boolean; error?: string; status?: Record<string, unknown> }>;
  browserAutomateStatus?: () => Promise<{ ok: boolean; status?: Record<string, unknown>; error?: string }>;
  desktopAutomationStatus?: () => Promise<{ ok: boolean; status?: import('./browserAgentTypes').DesktopAutomationStatus }>;
}

export type OllamaDesktopRuntimeStatus =
  | 'not_installed'
  | 'installed_stopped'
  | 'starting'
  | 'ready'
  | 'running_unavailable'
  | 'startup_failed'
  | 'stopped_unexpectedly';

export interface OllamaDesktopRuntimeModel {
  id: string;
  name: string;
  sizeGb: number;
  family: string | null;
  parameterSize: string | null;
  quantization: string | null;
  modifiedAt: string | null;
}

export interface OllamaDesktopRuntimeState {
  status: OllamaDesktopRuntimeStatus;
  endpoint: string;
  isLoopback: boolean;
  binaryInstalled: boolean;
  binaryPath: string | null;
  modelsDir: string;
  ownership: 'none' | 'external' | 'jarvis';
  managedPid: number | null;
  version: string | null;
  models: OllamaDesktopRuntimeModel[];
  modelsCount: number;
  error: string | null;
  guidance: string;
  lastCheckedAt: string | null;
  lastStartedAt: string | null;
  logs: string[];
}

export interface OllamaDesktopActionResult {
  ok: boolean;
  reused?: boolean;
  stopped?: boolean;
  reason?: string;
  ownership?: 'none' | 'external' | 'jarvis';
  endpoint?: string;
  error?: string;
  models?: OllamaDesktopRuntimeModel[];
  state?: OllamaDesktopRuntimeState;
}

declare global {
  interface Window {
    jarvisDesktop?: JarvisDesktopBridge;
  }
}

export * from './printStudioTypes';

