import crypto from 'node:crypto';
import type { AiRoutingConfig, HybridRetrievalHit, ModelInfo } from '../../src/shared/types';
import { detectSensitiveData, selectModelRoute } from '../../src/shared/core';

export const CLOUD_CONSENT_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_PENDING_CONSENT_CHALLENGES = 100;

export type CloudOperation = 'chat' | 'agent_run' | 'vision_analyze' | 'automation_generate';

export interface CloudConsentPayloadInput {
  operation: CloudOperation;
  prompt: string;
  agentId?: string;
  attachmentName?: string;
  imageBase64?: string;
  imageMimeType?: string;
  extraContext?: string;
}

export interface CloudConsentChallenge {
  consentToken: string;
  operation: CloudOperation;
  expiresAt: string;
  sensitiveCategories: string[];
  reason: string;
}

interface StoredConsentChallenge {
  tokenHash: string;
  operation: CloudOperation;
  payloadDigest: string;
  sensitiveCategories: string[];
  expiresAtMs: number;
  used: boolean;
}

export type CloudConsentDecision =
  | {
      allowed: true;
      mode: 'local' | 'cloud';
      requiresConsent: false;
      sensitiveCategories: string[];
      reason: string;
    }
  | {
      allowed: false;
      code:
        | 'CLOUD_DISABLED'
        | 'CONSENT_REQUIRED'
        | 'CONSENT_INVALID'
        | 'CONSENT_EXPIRED'
        | 'CONSENT_SCOPE_MISMATCH'
        | 'BLOCKED';
      statusCode: number;
      sensitiveCategories: string[];
      reason: string;
      challenge?: CloudConsentChallenge;
    };

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function detectSensitiveCategoriesForPayload(input: CloudConsentPayloadInput): string[] {
  const categories = new Set<string>();
  for (const label of detectSensitiveData(input.prompt || '')) {
    categories.add(label);
  }
  if (input.attachmentName) {
    for (const label of detectSensitiveData(input.attachmentName)) {
      categories.add(label);
    }
    categories.add('attachment');
  }
  if (input.imageBase64) {
    categories.add('image/document attachment');
  }
  if (input.extraContext) {
    for (const label of detectSensitiveData(input.extraContext)) {
      categories.add(label);
    }
  }
  return [...categories];
}

export function computePayloadDigest(input: CloudConsentPayloadInput): string {
  const canonical = JSON.stringify({
    operation: input.operation,
    agentId: input.agentId ?? '',
    promptHash: sha256Hex(input.prompt ?? ''),
    attachmentName: input.attachmentName ?? '',
    imageMimeType: input.imageMimeType ?? '',
    imageHash: input.imageBase64 ? sha256Hex(input.imageBase64) : '',
    contextHash: input.extraContext ? sha256Hex(input.extraContext) : '',
  });
  return sha256Hex(canonical);
}

/**
 * Removes `personal` and `sensitive` knowledge-graph nodes before assembling context
 * that could be transmitted to an external cloud AI provider.
 */
export function filterMemoryHitsForCloud(hits: HybridRetrievalHit[]): HybridRetrievalHit[] {
  return hits.filter((hit) => hit.node.privacy === 'project' || hit.node.privacy === 'external');
}

/**
 * Manages short-lived, single-use, payload-bound consent challenges for cloud AI calls.
 * A general cloudEnabled preference is never treated as consent to transmit private data.
 */
export class CloudConsentManager {
  private readonly challenges = new Map<string, StoredConsentChallenge>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? CLOUD_CONSENT_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  public pruneExpired(): number {
    const nowMs = this.now();
    let removed = 0;
    for (const [key, rec] of this.challenges.entries()) {
      if (rec.used || rec.expiresAtMs <= nowMs) {
        this.challenges.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public createChallenge(
    input: CloudConsentPayloadInput,
    sensitiveCategories: string[],
    reason: string
  ): CloudConsentChallenge {
    this.pruneExpired();
    if (this.challenges.size >= MAX_PENDING_CONSENT_CHALLENGES) {
      const oldest = this.challenges.keys().next().value;
      if (oldest) this.challenges.delete(oldest);
    }

    const rawToken = crypto.randomBytes(24).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const expiresAtMs = this.now() + this.ttlMs;

    this.challenges.set(tokenHash, {
      tokenHash,
      operation: input.operation,
      payloadDigest: computePayloadDigest(input),
      sensitiveCategories: [...sensitiveCategories],
      expiresAtMs,
      used: false,
    });

    return {
      consentToken: rawToken,
      operation: input.operation,
      expiresAt: new Date(expiresAtMs).toISOString(),
      sensitiveCategories: [...sensitiveCategories],
      reason,
    };
  }

  public consumeChallenge(
    rawToken: string,
    input: CloudConsentPayloadInput
  ):
    | { ok: true }
    | { ok: false; code: 'CONSENT_INVALID' | 'CONSENT_EXPIRED' | 'CONSENT_SCOPE_MISMATCH'; reason: string } {
    const trimmed = rawToken.trim();
    if (!trimmed || trimmed.length < 16 || trimmed.length > 128) {
      return {
        ok: false,
        code: 'CONSENT_INVALID',
        reason: 'Invalid cloud consent token.',
      };
    }

    const candidateHash = sha256Hex(trimmed);
    let matched: StoredConsentChallenge | null = null;
    for (const rec of this.challenges.values()) {
      if (safeEqualHex(candidateHash, rec.tokenHash)) {
        matched = rec;
        break;
      }
    }

    if (!matched || matched.used) {
      return {
        ok: false,
        code: 'CONSENT_INVALID',
        reason: 'Cloud consent token is invalid or has already been used.',
      };
    }

    if (matched.expiresAtMs <= this.now()) {
      this.challenges.delete(matched.tokenHash);
      return {
        ok: false,
        code: 'CONSENT_EXPIRED',
        reason: 'Cloud consent token has expired. Review and authorize the request again.',
      };
    }

    const expectedDigest = computePayloadDigest(input);
    if (matched.operation !== input.operation || !safeEqualHex(matched.payloadDigest, expectedDigest)) {
      return {
        ok: false,
        code: 'CONSENT_SCOPE_MISMATCH',
        reason: 'Cloud consent token does not match this exact operation or data payload.',
      };
    }

    // Single-use: consume immediately
    matched.used = true;
    this.challenges.delete(matched.tokenHash);
    return { ok: true };
  }

  public evaluateCloudRequest(params: {
    routingConfig: AiRoutingConfig;
    models: ModelInfo[];
    payload: CloudConsentPayloadInput;
    consentToken?: string;
    consentDenied?: boolean;
    preferredModelId?: string;
  }): CloudConsentDecision {
    const { routingConfig, models, payload, consentToken, consentDenied, preferredModelId } = params;
    const sensitiveCategories = detectSensitiveCategoriesForPayload(payload);

    // Explicitly check route without granting blanket consent
    const initialRoute = selectModelRoute(payload.prompt, models, routingConfig, {
      hasImage: Boolean(payload.imageBase64),
      hasAttachment: Boolean(payload.attachmentName),
      extraContext: payload.extraContext,
      consentGranted: false,
      preferredModelId,
    });

    if (initialRoute.provider === 'ollama') {
      return {
        allowed: true,
        mode: 'local',
        requiresConsent: false,
        sensitiveCategories,
        reason: initialRoute.reason,
      };
    }

    if (!routingConfig.cloudEnabled) {
      return {
        allowed: false,
        code: 'CLOUD_DISABLED',
        statusCode: 403,
        sensitiveCategories,
        reason: initialRoute.reason || 'Cloud providers are disabled by local-first policy.',
      };
    }

    if (consentDenied) {
      return {
        allowed: false,
        code: 'CONSENT_REQUIRED',
        statusCode: 403,
        sensitiveCategories,
        reason: 'Cloud transmission denied by user. Sensitive data was not sent.',
      };
    }

    const requiresConsent = routingConfig.requireSensitiveConsent && sensitiveCategories.length > 0;
    if (!requiresConsent) {
      return {
        allowed: true,
        mode: 'cloud',
        requiresConsent: false,
        sensitiveCategories,
        reason: initialRoute.reason,
      };
    }

    if (!consentToken || typeof consentToken !== 'string' || !consentToken.trim()) {
      const reason = `Paused before cloud transmission: detected ${sensitiveCategories.join(', ')}. Explicit single-use consent is required for this exact request.`;
      const challenge = this.createChallenge(payload, sensitiveCategories, reason);
      return {
        allowed: false,
        code: 'CONSENT_REQUIRED',
        statusCode: 403,
        sensitiveCategories,
        reason,
        challenge,
      };
    }

    const check = this.consumeChallenge(consentToken, payload);
    if (!check.ok) {
      const challenge = this.createChallenge(payload, sensitiveCategories, check.reason);
      return {
        allowed: false,
        code: check.code,
        statusCode: 403,
        sensitiveCategories,
        reason: check.reason,
        challenge,
      };
    }

    return {
      allowed: true,
      mode: 'cloud',
      requiresConsent: false,
      sensitiveCategories,
      reason: 'Explicit single-use user consent verified for this exact cloud transmission.',
    };
  }
}
