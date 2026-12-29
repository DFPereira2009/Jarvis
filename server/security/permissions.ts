import type {
  AgentProfile,
  OpenJarvisState,
  PairedDevice,
  PermissionLevel,
  PermissionRule,
  RiskLevel,
  ToolExecutionKind,
} from '../../src/shared/types';

export const RISK_LEVEL_RANK: Record<RiskLevel, number> = {
  READ_ONLY: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

export function isValidRiskLevel(value: unknown): value is RiskLevel {
  return (
    value === 'READ_ONLY' ||
    value === 'LOW' ||
    value === 'MEDIUM' ||
    value === 'HIGH' ||
    value === 'CRITICAL'
  );
}

export function isValidPermissionLevel(value: unknown): value is PermissionLevel {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export function compareRiskLevels(a: RiskLevel, b: RiskLevel): number {
  return RISK_LEVEL_RANK[a] - RISK_LEVEL_RANK[b];
}

export function permissionLevelToRiskLevel(level: PermissionLevel): RiskLevel {
  switch (level) {
    case 0:
      return 'READ_ONLY';
    case 1:
      return 'LOW';
    case 2:
      return 'MEDIUM';
    case 3:
      return 'HIGH';
  }
}

export function riskLevelToPermissionLevel(risk: RiskLevel): PermissionLevel {
  switch (risk) {
    case 'READ_ONLY':
      return 0;
    case 'LOW':
      return 1;
    case 'MEDIUM':
      return 2;
    case 'HIGH':
    case 'CRITICAL':
      return 3;
  }
}

export function resolveLivePrincipal(
  principal: AuthorizationPrincipal,
  state: Pick<OpenJarvisState, 'devices' | 'agents'>
): AuthorizationPrincipal {
  let next: AuthorizationPrincipal = principal;
  if (principal.role === 'device') {
    const dev = state.devices.find((d) => d.id === principal.id);
    next = {
      ...next,
      deviceStatus: dev ? dev.status : 'revoked',
      devicePermissions: dev ? dev.permissions : undefined,
    };
  }
  if (principal.agent) {
    const liveAgent = state.agents.find((a) => a.id === principal.agent?.id);
    next = {
      ...next,
      agent: liveAgent
        ? {
            id: liveAgent.id,
            name: liveAgent.name,
            maxPermissionLevel: liveAgent.maxPermissionLevel,
            tools: liveAgent.tools,
          }
        : {
            id: principal.agent.id,
            name: principal.agent.name,
            maxPermissionLevel: 0,
            tools: [],
          },
    };
  }
  return next;
}

export type PrincipalRole = 'owner' | 'desktop' | 'device';

export interface AuthorizationPrincipal {
  role: PrincipalRole;
  id: string;
  label: string;
  deviceStatus?: PairedDevice['status'];
  devicePermissions?: PairedDevice['permissions'];
  agent?: Pick<AgentProfile, 'id' | 'name' | 'maxPermissionLevel' | 'tools'>;
}

export interface ToolPermissionDeclaration {
  action: string;
  category: string;
  ruleAction?: string;
  riskLevel: RiskLevel;
  requiredLevel: PermissionLevel;
  ownerOrDesktopOnly?: boolean;
  requiredDevicePermission?: keyof PairedDevice['permissions'];
  requiresApproval: boolean;
  requiresExternalAuth?: boolean;
  allowedDuringEmergencyStop?: boolean;
  description: string;
  idempotent: boolean;
  supportsCancellation: boolean;
  executionKind: ToolExecutionKind;
  argSchemaSummary: string;
  allowedArgKeys: readonly string[];
  unsupportedReason?: string;
  mcpServerId?: string;
}

export const TOOL_REGISTRY: Readonly<Record<string, ToolPermissionDeclaration>> = {
  read_system: {
    action: 'read_system',
    category: 'system',
    ruleAction: 'read_system',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{} (no arguments)',
    allowedArgKeys: [],
    description: 'Read local OS, CPU, RAM, disk, and runtime info without mutating state.',
  },
  read_system_metrics: {
    action: 'read_system_metrics',
    category: 'system',
    ruleAction: 'read_system',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{} (no arguments)',
    allowedArgKeys: [],
    description: 'Read live local host telemetry metrics.',
  },
  retrieve_memory: {
    action: 'retrieve_memory',
    category: 'memory',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ query: string (1..500), limit?: int 1..15, projectKey?: string }',
    allowedArgKeys: ['query', 'limit', 'projectKey'],
    description: 'Query scoped local knowledge-graph memory nodes.',
  },
  printer_telemetry: {
    action: 'printer_telemetry',
    category: 'printers',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ printerId?: string }',
    allowedArgKeys: ['printerId'],
    description: 'Read 3D printer telemetry snapshot without sending control commands.',
  },
  web_research: {
    action: 'web_research',
    category: 'research',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    requiresExternalAuth: true,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ query: string (1..400), maxSources?: int 1..6 }',
    allowedArgKeys: ['query', 'maxSources'],
    description: 'Query authorized external public web research providers.',
  },
  notify_local: {
    action: 'notify_local',
    category: 'notifications',
    riskLevel: 'LOW',
    requiredLevel: 1,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ title: string (1..160), message: string (1..500) }',
    allowedArgKeys: ['title', 'message'],
    description: 'Record a local notification inside Jarvis.',
  },
  create_task: {
    action: 'create_task',
    category: 'productivity',
    ruleAction: 'create_document',
    riskLevel: 'LOW',
    requiredLevel: 1,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ title: string (1..200), priority?: high|medium|low, category?: string, dueAt?: string }',
    allowedArgKeys: ['title', 'priority', 'category', 'dueAt'],
    description: 'Create a reversible local task item.',
  },
  create_note: {
    action: 'create_note',
    category: 'productivity',
    ruleAction: 'create_document',
    riskLevel: 'LOW',
    requiredLevel: 1,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ title: string (1..160), content: string (1..10000) }',
    allowedArgKeys: ['title', 'content'],
    description: 'Create a reversible local note item.',
  },
  create_document: {
    action: 'create_document',
    category: 'productivity',
    ruleAction: 'create_document',
    riskLevel: 'LOW',
    requiredLevel: 1,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ title: string (1..160), content: string (1..10000) }',
    allowedArgKeys: ['title', 'content'],
    description: 'Create a local task or note document.',
  },
  memory_save: {
    action: 'memory_save',
    category: 'memory',
    riskLevel: 'LOW',
    requiredLevel: 1,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ name: string (1..160), description: string (1..2000), projectKey?: string, memoryKind?: semantic|working|project|preference|episodic, tags?: string[] }',
    allowedArgKeys: ['name', 'description', 'projectKey', 'memoryKind', 'privacy', 'tags'],
    description: 'Save a non-sensitive entry into local knowledge-graph memory.',
  },
  search_workspace: {
    action: 'search_workspace',
    category: 'productivity',
    ruleAction: 'read_system',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ query: string (1..200) }',
    allowedArgKeys: ['query'],
    description: 'Search local workspace documents, project tasks, and calendar events without modifying state.',
  },
  productivity_overview: {
    action: 'productivity_overview',
    category: 'productivity',
    ruleAction: 'read_system',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{} (no arguments)',
    allowedArgKeys: [],
    description: 'Read overdue tasks, high-priority items, upcoming calendar events, and scheduling conflicts.',
  },
  inbox_overview: {
    action: 'inbox_overview',
    category: 'communications',
    ruleAction: 'read_system',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ limit?: int 1..20 }',
    allowedArgKeys: ['limit'],
    description: 'Summarize local inbox channel readiness and conversations needing attention without exposing secrets or sending messages.',
  },
  seo_audit_html: {
    action: 'seo_audit_html',
    category: 'research',
    ruleAction: 'read_system',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ html: string, url?: string, keywords?: string[] }',
    allowedArgKeys: ['html', 'url', 'keywords'],
    description: 'Run a deterministic offline technical SEO and keyword density audit on provided HTML (zero network egress).',
  },
  system_optimize: {
    action: 'system_optimize',
    category: 'system',
    riskLevel: 'MEDIUM',
    requiredLevel: 2,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'approval-gated',
    argSchemaSummary: '{ actionId: unload_idle_vram|clean_temp_backups|pause_background_routines|trim_runtime_memory|flush_dns }',
    allowedArgKeys: ['actionId'],
    description: 'Run a host optimization action (e.g., trim runtime memory or clean temp backups).',
  },
  update_config: {
    action: 'update_config',
    category: 'settings',
    riskLevel: 'MEDIUM',
    requiredLevel: 2,
    ownerOrDesktopOnly: true,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: false,
    executionKind: 'external-unsupported',
    argSchemaSummary: '{} (owner REST configuration only; unavailable for agent execution)',
    allowedArgKeys: [],
    unsupportedReason: 'Configuration mutations are restricted to verified owner/desktop settings API routes and cannot be executed autonomously by agents.',
    description: 'Modify application configuration or permission policies.',
  },
  external_integration: {
    action: 'external_integration',
    category: 'integrations',
    riskLevel: 'MEDIUM',
    requiredLevel: 2,
    ownerOrDesktopOnly: true,
    requiresApproval: false,
    requiresExternalAuth: true,
    idempotent: false,
    supportsCancellation: false,
    executionKind: 'governance',
    argSchemaSummary: '{} (policy boundary guard for external integrations)',
    allowedArgKeys: [],
    description: 'Enable or query an authorized external integration.',
  },
  printer_command: {
    action: 'printer_command',
    category: 'printers',
    riskLevel: 'HIGH',
    requiredLevel: 2,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'approval-gated',
    argSchemaSummary: '{ printerId: string, command: { type: upload_gcode|start_print|pause_print|resume_print|cancel_print|set_heaters|set_fan|home_axes|emergency_stop, ... } }',
    allowedArgKeys: ['printerId', 'command'],
    description: 'Send a validated control command to a paired 3D printer.',
  },
  printer_emergency_stop: {
    action: 'printer_emergency_stop',
    category: 'printers',
    riskLevel: 'CRITICAL',
    requiredLevel: 0,
    ownerOrDesktopOnly: true,
    requiresApproval: false,
    allowedDuringEmergencyStop: true,
    idempotent: true,
    supportsCancellation: false,
    executionKind: 'safety',
    argSchemaSummary: '{ printerId: string }',
    allowedArgKeys: ['printerId'],
    description: 'Issue a hardware emergency-stop command to a capable printer (even during software lock).',
  },
  send_email: {
    action: 'send_email',
    category: 'communications',
    ruleAction: 'send_email',
    riskLevel: 'HIGH',
    requiredLevel: 2,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    requiresExternalAuth: true,
    idempotent: false,
    supportsCancellation: false,
    executionKind: 'external-unsupported',
    argSchemaSummary: '{ to: string, subject: string, body: string }',
    allowedArgKeys: ['to', 'subject', 'body'],
    unsupportedReason: 'Outbound email is not yet connected to a verified SMTP/OAuth mail provider with secret-scoped credentials.',
    description: 'Send an external email (requires real configured mail integration).',
  },
  send_message: {
    action: 'send_message',
    category: 'communications',
    ruleAction: 'send_message',
    riskLevel: 'HIGH',
    requiredLevel: 2,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    requiresExternalAuth: true,
    idempotent: false,
    supportsCancellation: false,
    executionKind: 'external-unsupported',
    argSchemaSummary: '{ channel: string, recipient: string, text: string }',
    allowedArgKeys: ['channel', 'recipient', 'text'],
    unsupportedReason: 'External messaging bridges (WhatsApp/Telegram/SMS) are not yet connected to a real authenticated bridge adapter.',
    description: 'Send an external message (requires real configured messaging integration).',
  },
  install_software: {
    action: 'install_software',
    category: 'system',
    ruleAction: 'install_software',
    riskLevel: 'HIGH',
    requiredLevel: 2,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    idempotent: false,
    supportsCancellation: false,
    executionKind: 'external-unsupported',
    argSchemaSummary: '{ packageId: string, source?: string }',
    allowedArgKeys: ['packageId', 'source'],
    unsupportedReason: 'Host package installation requires a signed package manifest allowlist and isolated installer verification (disabled in Phase 4.2).',
    description: 'Install external software or packages on the host.',
  },
  bulk_delete: {
    action: 'bulk_delete',
    category: 'data',
    ruleAction: 'bulk_delete',
    riskLevel: 'HIGH',
    requiredLevel: 3,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    idempotent: false,
    supportsCancellation: false,
    executionKind: 'external-unsupported',
    argSchemaSummary: '{ targetScope: string, itemIds: string[] }',
    allowedArgKeys: ['targetScope', 'itemIds'],
    unsupportedReason: 'Bulk deletion requires a staged quarantine/trash recovery layer and destructive confirmation manifest before execution.',
    description: 'Delete or purge multiple files or records.',
  },
  financial_transaction: {
    action: 'financial_transaction',
    category: 'finance',
    ruleAction: 'financial_transaction',
    riskLevel: 'CRITICAL',
    requiredLevel: 3,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    requiresExternalAuth: true,
    idempotent: false,
    supportsCancellation: false,
    executionKind: 'external-unsupported',
    argSchemaSummary: '{ currency: string, amount: number, recipient: string }',
    allowedArgKeys: ['currency', 'amount', 'recipient'],
    unsupportedReason: 'Financial transactions are permanently blocked without a certified payment gateway, hardware-key MFA, and ledger audit integration.',
    description: 'Initiate a financial transaction or payment.',
  },
  decide_approval: {
    action: 'decide_approval',
    category: 'governance',
    riskLevel: 'MEDIUM',
    requiredLevel: 2,
    requiredDevicePermission: 'approvals',
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: false,
    executionKind: 'governance',
    argSchemaSummary: '{} (internal approval decision governance guard)',
    allowedArgKeys: [],
    description: 'Approve, reject, or cancel a pending execution approval request.',
  },
  engage_emergency_stop: {
    action: 'engage_emergency_stop',
    category: 'safety',
    riskLevel: 'CRITICAL',
    requiredLevel: 0,
    ownerOrDesktopOnly: true,
    requiresApproval: false,
    allowedDuringEmergencyStop: true,
    idempotent: true,
    supportsCancellation: false,
    executionKind: 'safety',
    argSchemaSummary: '{} (safety lock API guard)',
    allowedArgKeys: [],
    description: 'Engage or release the application-wide software emergency stop.',
  },
  run_automation: {
    action: 'run_automation',
    category: 'automation',
    riskLevel: 'MEDIUM',
    requiredLevel: 1,
    requiredDevicePermission: 'remoteCommands',
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ workflowId: string, action?: start|cancel }',
    allowedArgKeys: ['workflowId', 'action'],
    description: 'Start or cancel a validated automation workflow.',
  },
  run_agent: {
    action: 'run_agent',
    category: 'agents',
    riskLevel: 'LOW',
    requiredLevel: 1,
    requiredDevicePermission: 'remoteCommands',
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'orchestrator',
    argSchemaSummary: '{} (orchestrator delegation boundary)',
    allowedArgKeys: [],
    description: 'Execute a scoped AI agent task subject to agent permission inheritance and emergency stop.',
  },
  browser_observe: {
    action: 'browser_observe',
    category: 'browser_agent',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    ownerOrDesktopOnly: true,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ tabId?: string, maxWidth?: int 320..1920 }',
    allowedArgKeys: ['tabId', 'maxWidth'],
    description: 'Capture viewport screenshot and verified metadata of the integrated browser tab without mutating state.',
  },
  browser_extract: {
    action: 'browser_extract',
    category: 'browser_agent',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    ownerOrDesktopOnly: true,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ tabId?: string, scope?: metadata|selection|page, maxChars?: int 200..48000 }',
    allowedArgKeys: ['tabId', 'scope', 'maxChars'],
    description: 'Extract read-only visible text from the integrated browser inside an isolated world with secret redaction.',
  },
  browser_navigate: {
    action: 'browser_navigate',
    category: 'browser_agent',
    riskLevel: 'LOW',
    requiredLevel: 1,
    ownerOrDesktopOnly: true,
    requiresApproval: false,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ url: string (http/https public), tabId?: string }',
    allowedArgKeys: ['url', 'tabId'],
    description: 'Navigate the integrated browser to a SSRF-validated public HTTP(S) URL.',
  },
  browser_interact_safe: {
    action: 'browser_interact_safe',
    category: 'browser_agent',
    riskLevel: 'LOW',
    requiredLevel: 1,
    ownerOrDesktopOnly: true,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ kind: click|double_click|hover|scroll|drag|wait|new_tab|switch_tab|close_tab, x?: number, y?: number, toX?: number, toY?: number, deltaX?: number, deltaY?: number, tabId?: string }',
    allowedArgKeys: ['kind', 'x', 'y', 'toX', 'toY', 'coordSpace', 'deltaX', 'deltaY', 'tabId', 'waitMs'],
    description: 'Execute a reversible low-risk browser interaction subject to stale-target validation and Emergency Stop.',
  },
  browser_input: {
    action: 'browser_input',
    category: 'browser_agent',
    riskLevel: 'LOW',
    requiredLevel: 1,
    ownerOrDesktopOnly: true,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ text?: string (1..2000), key?: string, modifiers?: string[] }',
    allowedArgKeys: ['text', 'key', 'modifiers', 'reason'],
    description: 'Type non-sensitive text or press safe keys in the integrated browser; password/payment fields are strictly blocked.',
  },
  browser_submit_or_publish: {
    action: 'browser_submit_or_publish',
    category: 'browser_agent',
    riskLevel: 'HIGH',
    requiredLevel: 2,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'approval-gated',
    argSchemaSummary: '{ kind: string, reason?: string, preview?: string }',
    allowedArgKeys: ['kind', 'x', 'y', 'text', 'key', 'url', 'reason', 'preview'],
    description: 'Submit web forms, publish content, change account settings, or download executable files after explicit Level 2 approval.',
  },
  browser_external_comms: {
    action: 'browser_external_comms',
    category: 'browser_agent',
    ruleAction: 'send_message',
    riskLevel: 'HIGH',
    requiredLevel: 2,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'approval-gated',
    argSchemaSummary: '{ kind: string, reason?: string, preview?: string }',
    allowedArgKeys: ['kind', 'x', 'y', 'text', 'key', 'reason', 'preview'],
    description: 'Send outbound messages or emails via webmail/chat in the browser after explicit Level 2 approval.',
  },
  browser_critical_action: {
    action: 'browser_critical_action',
    category: 'browser_agent',
    ruleAction: 'financial_transaction',
    riskLevel: 'CRITICAL',
    requiredLevel: 3,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'approval-gated',
    argSchemaSummary: '{ kind: string, reason?: string, preview?: string }',
    allowedArgKeys: ['kind', 'x', 'y', 'text', 'key', 'reason', 'preview'],
    description: 'Purchases, checkout, payments, or permanent online deletions requiring explicit Level 3 confirmation.',
  },
  desktop_input: {
    action: 'desktop_input',
    category: 'desktop_computer_use',
    riskLevel: 'CRITICAL',
    requiredLevel: 3,
    ownerOrDesktopOnly: true,
    requiresApproval: true,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'external-unsupported',
    argSchemaSummary: '{} (isolated and disabled in Jarvis 1.4.0 pending signed Win32 UIPI helper)',
    allowedArgKeys: [],
    unsupportedReason: 'Desktop/OS Computer Use outside the integrated browser is isolated and disabled in Jarvis 1.4.0.',
    description: 'Control native OS applications outside the integrated browser (isolated/disabled in v1.4.0).',
  },
  productivity_write: {
    action: 'productivity_write',
    category: 'productivity',
    ruleAction: 'create_document',
    riskLevel: 'LOW',
    requiredLevel: 1,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ entity: document|project|task|event, title: string, content?: string }',
    allowedArgKeys: ['entity', 'title', 'content', 'projectId', 'dueDate', 'priority'],
    description: 'Create or draft local Workspace documents, Project tasks, or Calendar events.',
  },
  seo_audit_url: {
    action: 'seo_audit_url',
    category: 'content_seo',
    riskLevel: 'READ_ONLY',
    requiredLevel: 0,
    requiresApproval: false,
    requiresExternalAuth: true,
    idempotent: true,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ url: string }',
    allowedArgKeys: ['url'],
    description: 'Fetch a public URL via SSRF-guarded research fetcher and run a deterministic technical SEO audit.',
  },
  inbox_draft_reply: {
    action: 'inbox_draft_reply',
    category: 'inbox',
    riskLevel: 'LOW',
    requiredLevel: 1,
    requiresApproval: false,
    idempotent: false,
    supportsCancellation: true,
    executionKind: 'local-tool',
    argSchemaSummary: '{ conversationId: string, body: string }',
    allowedArgKeys: ['conversationId', 'body'],
    description: 'Create an unsent reply draft inside the local unified Inbox without sending externally.',
  },
};

const MCP_REGISTERED_TOOLS = new Map<string, ToolPermissionDeclaration>();

export function isRegisteredCanonicalTool(action: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, action) ||
    MCP_REGISTERED_TOOLS.has(action)
  );
}

export function getToolDeclaration(action: string): ToolPermissionDeclaration | null {
  if (Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, action)) {
    return TOOL_REGISTRY[action];
  }
  return MCP_REGISTERED_TOOLS.get(action) ?? null;
}

export function listCanonicalTools(): ToolPermissionDeclaration[] {
  return [...Object.values(TOOL_REGISTRY), ...MCP_REGISTERED_TOOLS.values()];
}

export function registerMcpToolDeclaration(input: {
  mcpServerId: string;
  canonicalToolId: string;
  description: string;
  riskLevel: RiskLevel;
  requiredLevel: PermissionLevel;
  argSchemaSummary: string;
  allowedArgKeys: readonly string[];
  idempotent?: boolean;
}): { ok: true; declaration: ToolPermissionDeclaration } | { ok: false; error: string } {
  const toolId = input.canonicalToolId.trim();
  if (!toolId.startsWith(`mcp:${input.mcpServerId}:`)) {
    return { ok: false, error: 'MCP tool id must use canonical prefix mcp:<serverId>:<toolName>.' };
  }
  if (Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, toolId)) {
    return { ok: false, error: `Cannot override built-in canonical tool "${toolId}".` };
  }
  if (!isValidRiskLevel(input.riskLevel) || !isValidPermissionLevel(input.requiredLevel)) {
    return { ok: false, error: 'Invalid risk level or permission level for MCP tool.' };
  }
  if (RISK_LEVEL_RANK[input.riskLevel] >= RISK_LEVEL_RANK.HIGH) {
    return {
      ok: false,
      error: `MCP tool "${toolId}" rejected: high-risk (${input.riskLevel}) external MCP actions are blocked in Phase 4.2.`,
    };
  }
  const decl: ToolPermissionDeclaration = {
    action: toolId,
    category: 'mcp',
    ruleAction: 'external_integration',
    riskLevel: input.riskLevel,
    requiredLevel: input.requiredLevel,
    ownerOrDesktopOnly: true,
    requiresApproval: input.requiredLevel >= 2,
    requiresExternalAuth: false,
    idempotent: Boolean(input.idempotent),
    supportsCancellation: true,
    executionKind: 'mcp',
    argSchemaSummary: input.argSchemaSummary,
    allowedArgKeys: [...input.allowedArgKeys],
    mcpServerId: input.mcpServerId,
    description: input.description,
  };
  MCP_REGISTERED_TOOLS.set(toolId, decl);
  return { ok: true, declaration: decl };
}

export function unregisterMcpServerTools(serverId: string): number {
  let removed = 0;
  for (const [toolId, decl] of MCP_REGISTERED_TOOLS.entries()) {
    if (decl.mcpServerId === serverId) {
      MCP_REGISTERED_TOOLS.delete(toolId);
      removed += 1;
    }
  }
  return removed;
}

export interface PermissionEvaluationInput {
  action: string;
  principal: AuthorizationPrincipal;
  permissionRules: PermissionRule[];
  emergencyStop: boolean;
  externalIntegrationsAuthorized: boolean;
  systemMaxLevel?: PermissionLevel;
  requestedLevelOverride?: PermissionLevel;
  requestedRiskOverride?: unknown;
  hasExplicitApproval?: boolean;
  requireAgentToolAllowlist?: boolean;
}

export type PermissionDenialCode =
  | 'ALLOWED'
  | 'UNKNOWN_ACTION'
  | 'INVALID_RISK_LEVEL'
  | 'EMERGENCY_STOP_ACTIVE'
  | 'DEVICE_REVOKED'
  | 'ROLE_FORBIDDEN'
  | 'DEVICE_PERMISSION_REVOKED'
  | 'EXTERNAL_INTEGRATIONS_DISABLED'
  | 'AGENT_TOOL_NOT_ALLOWED'
  | 'AGENT_PERMISSION_EXCEEDED'
  | 'POLICY_LEVEL_DENIED'
  | 'APPROVAL_REQUIRED';

export interface PermissionEvaluationResult {
  allowed: boolean;
  code: PermissionDenialCode;
  riskLevel: RiskLevel;
  requiredLevel: PermissionLevel;
  effectiveMaxLevel: PermissionLevel;
  requiresApproval: boolean;
  reason: string;
}

/**
 * Single centralized permission and risk evaluation engine.
 * Agents inherit the minimum of (agent.maxPermissionLevel, matching rule.level, systemMaxLevel)
 * and can never grant themselves additional permissions or bypass user/system policies.
 */
export function evaluatePermission(input: PermissionEvaluationInput): PermissionEvaluationResult {
  const decl = getToolDeclaration(input.action);
  if (!decl) {
    return {
      allowed: false,
      code: 'UNKNOWN_ACTION',
      riskLevel: 'HIGH',
      requiredLevel: 3,
      effectiveMaxLevel: 0,
      requiresApproval: true,
      reason: `Action "${input.action}" is not declared in the central permission policy registry.`,
    };
  }

  const rule = input.permissionRules.find(
    (r) => r.action === (decl.ruleAction ?? decl.action) || r.action === decl.action
  );

  // Fail closed on unknown/malformed risk or permission levels
  if (
    !isValidRiskLevel(decl.riskLevel) ||
    (input.requestedRiskOverride !== undefined && !isValidRiskLevel(input.requestedRiskOverride)) ||
    (input.requestedLevelOverride !== undefined && !isValidPermissionLevel(input.requestedLevelOverride)) ||
    (rule && !isValidPermissionLevel(rule.level)) ||
    (input.systemMaxLevel !== undefined && !isValidPermissionLevel(input.systemMaxLevel))
  ) {
    return {
      allowed: false,
      code: 'INVALID_RISK_LEVEL',
      riskLevel: 'CRITICAL',
      requiredLevel: 3,
      effectiveMaxLevel: 0,
      requiresApproval: true,
      reason: 'Malformed or unrecognized risk/permission level; failing closed.',
    };
  }

  const systemMaxLevel: PermissionLevel = input.systemMaxLevel ?? 3;
  const requiredLevel: PermissionLevel = Math.max(
    decl.requiredLevel,
    rule ? rule.level : 0,
    input.requestedLevelOverride !== undefined ? input.requestedLevelOverride : 0
  ) as PermissionLevel;
  const baseRisk: RiskLevel =
    input.requestedRiskOverride !== undefined &&
    RISK_LEVEL_RANK[input.requestedRiskOverride] > RISK_LEVEL_RANK[decl.riskLevel]
      ? input.requestedRiskOverride
      : decl.riskLevel;
  const effectiveRisk: RiskLevel =
    requiredLevel >= 3 && RISK_LEVEL_RANK[baseRisk] < RISK_LEVEL_RANK.HIGH
      ? 'HIGH'
      : baseRisk;

  // 1. Companion device revocation check
  if (input.principal.role === 'device' && input.principal.deviceStatus === 'revoked') {
    return {
      allowed: false,
      code: 'DEVICE_REVOKED',
      riskLevel: effectiveRisk,
      requiredLevel,
      effectiveMaxLevel: 0,
      requiresApproval: false,
      reason: 'Companion device access has been revoked.',
    };
  }

  // 2. Role restriction (owner/desktop vs companion device)
  if (decl.ownerOrDesktopOnly && input.principal.role === 'device') {
    return {
      allowed: false,
      code: 'ROLE_FORBIDDEN',
      riskLevel: effectiveRisk,
      requiredLevel,
      effectiveMaxLevel: 0,
      requiresApproval: decl.requiresApproval,
      reason: `Action "${input.action}" requires an authenticated owner or desktop session.`,
    };
  }

  // 3. Companion device granular permission check
  if (input.principal.role === 'device' && decl.requiredDevicePermission) {
    const perms = input.principal.devicePermissions;
    if (!perms || perms[decl.requiredDevicePermission] !== true) {
      return {
        allowed: false,
        code: 'DEVICE_PERMISSION_REVOKED',
        riskLevel: effectiveRisk,
        requiredLevel,
        effectiveMaxLevel: 0,
        requiresApproval: false,
        reason: `Companion device lacks "${decl.requiredDevicePermission}" permission.`,
      };
    }
  }

  // 4. Software Emergency Stop (hardware printer E-Stop & E-Stop release remain explicitly allowed)
  if (input.emergencyStop && !decl.allowedDuringEmergencyStop) {
    return {
      allowed: false,
      code: 'EMERGENCY_STOP_ACTIVE',
      riskLevel: effectiveRisk,
      requiredLevel,
      effectiveMaxLevel: 0,
      requiresApproval: false,
      reason: 'Software emergency stop is active. Release it explicitly before executing normal operations.',
    };
  }

  // 5. External integrations policy
  if (decl.requiresExternalAuth && !input.externalIntegrationsAuthorized) {
    return {
      allowed: false,
      code: 'EXTERNAL_INTEGRATIONS_DISABLED',
      riskLevel: effectiveRisk,
      requiredLevel,
      effectiveMaxLevel: 0,
      requiresApproval: false,
      reason: `Action "${input.action}" is blocked because externalIntegrationsAuthorized is disabled.`,
    };
  }

  // 6. Agent inheritance & tool allowlist enforcement
  let effectiveMaxLevel: PermissionLevel = systemMaxLevel;
  if (input.principal.agent) {
    const agent = input.principal.agent;
    effectiveMaxLevel = Math.min(effectiveMaxLevel, agent.maxPermissionLevel) as PermissionLevel;
    if (input.requireAgentToolAllowlist) {
      const normalizedTools = new Set(agent.tools.map((t) => t.trim().toLowerCase()));
      const actionAllowed =
        normalizedTools.has(decl.action.toLowerCase()) ||
        (decl.ruleAction ? normalizedTools.has(decl.ruleAction.toLowerCase()) : false) ||
        normalizedTools.has(decl.category.toLowerCase());
      if (!actionAllowed) {
        return {
          allowed: false,
          code: 'AGENT_TOOL_NOT_ALLOWED',
          riskLevel: effectiveRisk,
          requiredLevel,
          effectiveMaxLevel,
          requiresApproval: true,
          reason: `Agent "${agent.name}" is not authorized to use tool "${decl.action}".`,
        };
      }
    }
    if (
      decl.action !== 'run_agent' &&
      RISK_LEVEL_RANK[effectiveRisk] > RISK_LEVEL_RANK.READ_ONLY &&
      requiredLevel > effectiveMaxLevel
    ) {
      return {
        allowed: false,
        code: 'AGENT_PERMISSION_EXCEEDED',
        riskLevel: effectiveRisk,
        requiredLevel,
        effectiveMaxLevel,
        requiresApproval: true,
        reason: `Agent "${agent.name}" max permission level (${effectiveMaxLevel}) cannot execute "${decl.action}" (requires level ${requiredLevel} / ${effectiveRisk}).`,
      };
    }
  }

  // 7. System policy cap
  if (requiredLevel > systemMaxLevel && !input.hasExplicitApproval) {
    return {
      allowed: false,
      code: 'POLICY_LEVEL_DENIED',
      riskLevel: effectiveRisk,
      requiredLevel,
      effectiveMaxLevel,
      requiresApproval: true,
      reason: `System policy cap (${systemMaxLevel}) blocks "${decl.action}" (requires level ${requiredLevel}).`,
    };
  }

  // 8. Approval requirement: HIGH and CRITICAL operations always require explicit approval
  // (only authorized emergency safety stop actions are exempted for immediate execution).
  const isEmergencySafetyAction =
    decl.action === 'printer_emergency_stop' || decl.action === 'engage_emergency_stop';
  const ruleBlocksAuto = rule ? !rule.autoExecute && requiredLevel >= 2 : false;
  const needsApproval =
    !input.hasExplicitApproval &&
    !isEmergencySafetyAction &&
    (decl.requiresApproval ||
      ruleBlocksAuto ||
      RISK_LEVEL_RANK[effectiveRisk] >= RISK_LEVEL_RANK.HIGH ||
      (requiredLevel >= 2 &&
        decl.action !== 'update_config' &&
        decl.action !== 'decide_approval' &&
        decl.action !== 'external_integration'));

  if (needsApproval) {
    return {
      allowed: false,
      code: 'APPROVAL_REQUIRED',
      riskLevel: effectiveRisk,
      requiredLevel,
      effectiveMaxLevel,
      requiresApproval: true,
      reason: `Explicit user approval is required before executing "${decl.action}" (risk: ${effectiveRisk}, level ${requiredLevel}).`,
    };
  }

  return {
    allowed: true,
    code: 'ALLOWED',
    riskLevel: effectiveRisk,
    requiredLevel,
    effectiveMaxLevel,
    requiresApproval: false,
    reason: `Authorized (${effectiveRisk}, level ${requiredLevel}).`,
  };
}

export function listPolicySummary(permissionRules: PermissionRule[]) {
  return {
    riskLevels: ['READ_ONLY', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as RiskLevel[],
    tools: listCanonicalTools(),
    rules: permissionRules,
  };
}
