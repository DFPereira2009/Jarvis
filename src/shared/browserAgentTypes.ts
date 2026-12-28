export type BrowserActionKind =
  | 'observe'
  | 'extract'
  | 'click'
  | 'double_click'
  | 'right_click'
  | 'hover'
  | 'type'
  | 'key'
  | 'scroll'
  | 'drag'
  | 'navigate'
  | 'new_tab'
  | 'switch_tab'
  | 'close_tab'
  | 'wait'
  | 'ask_user'
  | 'done'
  | 'abort';

export interface BrowserViewportBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserCaptureResult {
  ok: boolean;
  error?: string;
  tabId?: string;
  url?: string;
  origin?: string;
  title?: string;
  navigationRevision?: number;
  dataUrl?: string;
  base64?: string;
  mimeType?: 'image/jpeg' | 'image/png';
  width?: number;
  height?: number;
  viewportBounds?: BrowserViewportBounds;
  deviceScaleFactor?: number;
  sensitiveInputFocused?: boolean;
  hasPasswordField?: boolean;
  sha256Hash?: string;
  capturedAt?: string;
}

export interface BrowserActionTarget {
  tabId: string;
  expectedOrigin?: string;
  expectedNavigationRevision?: number;
}

export interface BrowserAction {
  kind: BrowserActionKind;
  x?: number; // 0..1000 normalized or image pixels depending on coordSpace
  y?: number;
  toX?: number;
  toY?: number;
  coordSpace?: 'normalized' | 'image_px' | 'dip';
  imageWidth?: number;
  imageHeight?: number;
  text?: string;
  key?: string;
  modifiers?: Array<'ctrl' | 'shift' | 'alt' | 'meta'>;
  deltaX?: number;
  deltaY?: number;
  url?: string;
  tabId?: string;
  waitMs?: number;
  extractSchema?: string;
  reason?: string;
  finalSummary?: string;
  extractedData?: Record<string, unknown> | Array<Record<string, unknown>>;
}

export interface BrowserActionExecutionResult {
  ok: boolean;
  action: BrowserActionKind;
  error?: string;
  errorCode?:
    | 'emergency_stop'
    | 'stale_target'
    | 'invalid_url'
    | 'invalid_action'
    | 'sensitive_field_blocked'
    | 'policy_blocked'
    | 'tab_unavailable'
    | 'aborted'
    | 'execution_error';
  tabId?: string;
  url?: string;
  navigationRevision?: number;
  mappedCoords?: { x: number; y: number };
  elapsedMs?: number;
}

export interface BrowserAgentPolicyDecision {
  allowed: boolean;
  requiresApproval: boolean;
  level: 0 | 1 | 2 | 3;
  riskLevel: 'READ_ONLY' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  toolAction: string;
  reason: string;
  preview: string;
  blockedByPromptInjection?: boolean;
}

export interface BrowserAgentStep {
  stepNumber: number;
  timestamp: string;
  action: BrowserAction;
  policy: BrowserAgentPolicyDecision;
  result?: BrowserActionExecutionResult;
  modelProvider?: string;
  modelId?: string;
  latencyMs?: number;
  verifiedProgress?: boolean;
  frameHashBefore?: string;
  frameHashAfter?: string;
  error?: string;
}

export type BrowserAgentRunStatus =
  | 'idle'
  | 'observing'
  | 'thinking'
  | 'awaiting_approval'
  | 'needs_input'
  | 'max_steps_reached'
  | 'executing'
  | 'completed'
  | 'cancelled'
  | 'emergency_stopped'
  | 'failed';

export type BrowserAgentTerminationReason =
  | 'done'
  | 'ask_user'
  | 'max_steps'
  | 'loop_detected'
  | 'emergency_stop'
  | 'cancelled'
  | 'stale_target'
  | 'error';

export interface BrowserAgentRun {
  id: string;
  instruction: string;
  mode: 'observe_only' | 'assisted';
  status: BrowserAgentRunStatus;
  terminationReason?: BrowserAgentTerminationReason;
  providerId: 'ollama' | 'gemini' | 'openrouter' | 'nvidia' | 'none';
  modelId: string;
  isLocal: boolean;
  maxSteps: number;
  currentStep: number;
  maxDurationMs: number;
  allowedDomains: string[];
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  summary?: string;
  error?: string;
  pendingApprovalId?: string;
  pendingAction?: BrowserAction;
  extractedData?: Record<string, unknown> | Array<Record<string, unknown>>;
  steps: BrowserAgentStep[];
  lastScreenshotDataUrl?: string;
  lastUrl?: string;
  lastTitle?: string;
  lastTargetCoords?: { x: number; y: number };
}

export interface DesktopAutomationStatus {
  enabled: false;
  platform: string;
  status: 'isolated_disabled';
  reason: string;
  allowlist: string[];
  uacProtection: string;
  uipiProtection: string;
  globalEmergencyStopReady: boolean;
  requiresSignedWindowsHelper: boolean;
}
