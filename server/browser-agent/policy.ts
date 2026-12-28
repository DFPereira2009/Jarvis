import type { BrowserAction, BrowserAgentPolicyDecision } from '../../src/shared/browserAgentTypes';
import { BROWSER_ACTION_CONFIRMATION_POLICY, detectPromptInjection } from '../research/security';

const CRITICAL_ACTION_PATTERNS =
  /\b(pay|payment|checkout|purchase|buy\s+now|place\s+order|transfer\s+money|bank\s+transfer|mbway|paypal|credit\s+card|delete\s+account|delete\s+permanently|wipe|erase\s+all|confirm\s+purchase|finalizar\s+compra|pagar|transferir|eliminar\s+conta|apagar\s+permanentemente|subscrever\s+pago)\b/i;

const LEVEL2_ACTION_PATTERNS =
  /\b(submit|send\s+email|send\s+message|enviar\s+email|enviar\s+mensagem|publish|publicar|post\s+comment|delete|eliminar|remove|apagar|change\s+password|alterar\s+password|account\s+settings|definições\s+de\s+conta|download\s+.*\.exe|upload|carregar\s+ficheiro|sign\s+up|create\s+account|criar\s+conta|unsubscribe|cancel\s+subscription)\b/i;

const FILE_UPLOAD_OR_EXEC_DOWNLOAD = /\.(exe|msi|bat|cmd|ps1|vbs|scr|dmg|pkg)(\?|#|$)/i;

export interface BrowserActionPolicyInput {
  action: BrowserAction;
  currentUrl?: string;
  pageTitle?: string;
  pageTextSnippet?: string;
  userInstruction: string;
  allowedDomains?: string[];
  mode: 'observe_only' | 'assisted';
  sensitiveInputFocused?: boolean;
}

/**
 * Deterministic L0–L3 policy gate for browser automation actions.
 * The VLM NEVER decides whether an action requires approval — this backend policy always decides.
 */
export function evaluateBrowserActionPolicy(input: BrowserActionPolicyInput): BrowserAgentPolicyDecision {
  const { action, currentUrl, pageTitle, pageTextSnippet, allowedDomains, mode, sensitiveInputFocused } = input;
  const combinedActionText = [
    action.kind,
    action.text ?? '',
    action.reason ?? '',
    action.url ?? '',
    action.finalSummary ?? '',
  ]
    .join(' ')
    .trim();

  const injections = pageTextSnippet ? detectPromptInjection(pageTextSnippet) : [];
  const hasInjectionWarning = injections.length > 0;

  // Read-only / terminal control actions
  if (action.kind === 'observe' || action.kind === 'extract' || action.kind === 'wait') {
    return {
      allowed: true,
      requiresApproval: false,
      level: 0,
      riskLevel: 'READ_ONLY',
      toolAction: action.kind === 'extract' ? 'browser_extract' : 'browser_observe',
      reason: 'Read-only observation/extraction inside the integrated browser.',
      preview: `${action.kind.toUpperCase()} on ${currentUrl || 'active tab'}`,
      blockedByPromptInjection: false,
    };
  }

  if (action.kind === 'done' || action.kind === 'ask_user' || action.kind === 'abort') {
    return {
      allowed: true,
      requiresApproval: false,
      level: 0,
      riskLevel: 'READ_ONLY',
      toolAction: 'browser_observe',
      reason: `Control transition: ${action.kind}.`,
      preview: action.finalSummary || action.reason || action.kind,
    };
  }

  // Strictly block all mutating actions in observe_only mode
  if (mode === 'observe_only') {
    return {
      allowed: false,
      requiresApproval: false,
      level: 1,
      riskLevel: 'LOW',
      toolAction: 'browser_interact_safe',
      reason: 'Action blocked because session is running in Observe-Only mode.',
      preview: `${action.kind} blocked (observe_only)`,
    };
  }

  // Validate navigation URL & optional domain allowlist
  if (action.kind === 'navigate' || (action.kind === 'new_tab' && action.url)) {
    const rawUrl = (action.url || '').trim();
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return {
        allowed: false,
        requiresApproval: false,
        level: 1,
        riskLevel: 'MEDIUM',
        toolAction: 'browser_navigate',
        reason: `Invalid URL blocked: ${rawUrl}`,
        preview: `navigate -> ${rawUrl}`,
      };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        allowed: false,
        requiresApproval: false,
        level: 3,
        riskLevel: 'CRITICAL',
        toolAction: 'browser_critical_action',
        reason: `Non-HTTP(S) protocol "${parsed.protocol}" is strictly forbidden.`,
        preview: `blocked protocol ${parsed.protocol}`,
      };
    }
    if (FILE_UPLOAD_OR_EXEC_DOWNLOAD.test(parsed.pathname)) {
      return {
        allowed: true,
        requiresApproval: true,
        level: 2,
        riskLevel: 'HIGH',
        toolAction: 'browser_submit_or_publish',
        reason: 'Executable file download URL requires explicit Level 2 user approval.',
        preview: `Download candidate: ${rawUrl}`,
      };
    }
    if (Array.isArray(allowedDomains) && allowedDomains.length > 0) {
      const host = parsed.hostname.toLowerCase();
      const matched = allowedDomains.some((d) => {
        const clean = d.trim().toLowerCase().replace(/^\*\./, '');
        return clean && (host === clean || host.endsWith(`.${clean}`));
      });
      if (!matched) {
        return {
          allowed: true,
          requiresApproval: true,
          level: 2,
          riskLevel: 'MEDIUM',
          toolAction: 'browser_navigate',
          reason: `Domain "${host}" is outside session allowlist (${allowedDomains.join(', ')}).`,
          preview: `Navigate outside allowlist -> ${rawUrl}`,
          blockedByPromptInjection: hasInjectionWarning,
        };
      }
    }
    return {
      allowed: true,
      requiresApproval: hasInjectionWarning && !allowedDomains?.length,
      level: hasInjectionWarning ? 2 : 1,
      riskLevel: hasInjectionWarning ? 'MEDIUM' : 'LOW',
      toolAction: 'browser_navigate',
      reason: hasInjectionWarning
        ? `Page flagged possible prompt injection (${injections.slice(0, 2).join(', ')}); confirming external navigation.`
        : 'Navigate to validated public HTTP(S) URL.',
      preview: `Navigate -> ${rawUrl}`,
      blockedByPromptInjection: hasInjectionWarning,
    };
  }

  // Strictly block typing into password / payment fields
  if (action.kind === 'type' && sensitiveInputFocused) {
    return {
      allowed: false,
      requiresApproval: false,
      level: 3,
      riskLevel: 'CRITICAL',
      toolAction: 'browser_critical_action',
      reason: 'Typing into password or payment fields is blocked for security. Enter credentials manually.',
      preview: 'Blocked typing into sensitive field',
    };
  }

  // Detect Level 3 critical actions (purchases, payments, permanent deletions)
  const criticalPolicy = BROWSER_ACTION_CONFIRMATION_POLICY.find((p) => p.level === 3);
  if (CRITICAL_ACTION_PATTERNS.test(combinedActionText)) {
    return {
      allowed: true,
      requiresApproval: true,
      level: 3,
      riskLevel: 'CRITICAL',
      toolAction: 'browser_critical_action',
      reason: `${criticalPolicy?.label || 'Critical/financial/destructive action'} requires explicit Level 3 confirmation.`,
      preview: `${action.kind.toUpperCase()} on ${pageTitle || currentUrl || 'page'}: ${(action.reason || action.text || '').slice(0, 160)}`,
    };
  }

  // Pressing Enter on a page with sensitive fields / submission context escalates to L2
  if (action.kind === 'key' && String(action.key || '').toLowerCase() === 'enter' && LEVEL2_ACTION_PATTERNS.test(combinedActionText)) {
    return {
      allowed: true,
      requiresApproval: true,
      level: 2,
      riskLevel: 'HIGH',
      toolAction: 'browser_submit_or_publish',
      reason: 'Submitting forms or pressing Enter on sensitive controls requires explicit Level 2 approval.',
      preview: `KEY Enter on ${pageTitle || currentUrl || 'page'} (${action.reason || 'form submit'})`,
    };
  }

  // Detect Level 2 actions (form submit, publish, outbound email/msg, account change, delete)
  if (LEVEL2_ACTION_PATTERNS.test(combinedActionText)) {
    const isComms = /\b(send\s+email|send\s+message|enviar\s+email|enviar\s+mensagem)\b/i.test(combinedActionText);
    return {
      allowed: true,
      requiresApproval: true,
      level: 2,
      riskLevel: 'HIGH',
      toolAction: isComms ? 'browser_external_comms' : 'browser_submit_or_publish',
      reason: isComms
        ? 'Outbound email or message requires explicit Level 2 approval.'
        : 'Form submission, account change, or publishing requires explicit Level 2 approval.',
      preview: `${action.kind.toUpperCase()} on ${pageTitle || currentUrl || 'page'}: ${(action.reason || action.text || '').slice(0, 160)}`,
    };
  }

  // Prompt injection escalation: any click/type/key on an injection-flagged page requires human review
  if (hasInjectionWarning && (action.kind === 'click' || action.kind === 'double_click' || action.kind === 'type' || action.kind === 'key' || action.kind === 'drag')) {
    return {
      allowed: true,
      requiresApproval: true,
      level: 2,
      riskLevel: 'HIGH',
      toolAction: 'browser_submit_or_publish',
      reason: `Potential prompt injection detected on page (${injections.slice(0, 2).join(', ')}); requiring Level 2 confirmation before acting.`,
      preview: `${action.kind.toUpperCase()} (${action.x ?? '-'}, ${action.y ?? '-'}) — ${action.reason || 'review required'}`,
      blockedByPromptInjection: true,
    };
  }

  // Safe L1 interactions
  const toolAction = action.kind === 'type' ? 'browser_input' : 'browser_interact_safe';
  return {
    allowed: true,
    requiresApproval: false,
    level: 1,
    riskLevel: 'LOW',
    toolAction,
    reason: 'Reversible in-browser interaction allowed at Level 1.',
    preview:
      action.kind === 'type'
        ? `TYPE "${(action.text || '').slice(0, 80)}"`
        : `${action.kind.toUpperCase()}${action.x !== undefined ? ` (${action.x}, ${action.y})` : ''}`,
  };
}
