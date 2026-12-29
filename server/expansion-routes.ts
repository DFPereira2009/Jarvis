import type express from 'express';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import type { BrowserAction, BrowserActionExecutionResult, BrowserActionTarget, BrowserCaptureResult } from '../src/shared/browserAgentTypes';
import type { ContentAssetType, ContentPublishStatus } from '../src/shared/contentSeoTypes';
import type { InboxConversationStatus, InboxPriority } from '../src/shared/inboxTypes';
import type { CalendarRecurrence, ProjectTaskPriority, ProjectTaskStatus } from '../src/shared/productivityTypes';
import type { OpenJarvisState } from '../src/shared/types';
import { generateJarvisReply } from './ai';
import { BrowserAgentBridgeHub } from './browser-agent/bridge-hub';
import { getDesktopAutomationStatus } from './browser-agent/desktop-isolation';
import { BrowserIpcAuthSigner } from './browser-agent/ipc-auth';
import { evaluateBrowserActionPolicy } from './browser-agent/policy';
import { BrowserAgentRunner } from './browser-agent/runner';
import { generateContentDraftWithAi, synthesizeResearchSources } from './content/content-ai';
import { ContentStore } from './content/content-store';
import { analyzeKeywordUsage, compareSeoReports, runDeterministicSeoAudit } from './content/seo-auditor';
import { evaluateLocalRuntimeCoexistence, getMagnitudeAdapter } from './ai-providers/registry';
import { getChannelConnector, sanitizeTelegramError } from './inbox/connectors';
import { analyzeConversationWithAi, classifyMessagePriorityDeterministic } from './inbox/inbox-ai';
import { InboxStore } from './inbox/inbox-store';
import { TelegramPollingService } from './inbox/telegram-poller';
import { buildDeterministicProductivityDigest, generateProductivityDraftWithAi } from './productivity/productivity-ai';
import { detectCalendarConflicts, expandEventOccurrences, findAvailableSlots, ProductivityStore } from './productivity/productivity-store';
import { CalendarReminderScheduler } from './productivity/reminder-scheduler';
import { resolveAndValidatePublicHost, validatePublicHttpUrl } from './research/security';
import type { ApprovalExecutionEngine } from './security/approvals';
import type { ExecutionControlManager } from './security/execution-control';

export interface ExpansionRoutesDeps {
  app: express.Express;
  dataDir: string;
  getState: () => OpenJarvisState;
  executionControl: ExecutionControlManager;
  approvalEngine: ApprovalExecutionEngine;
  getSecret: (key: string) => string | null;
  setSecret: (key: string, value: string) => void;
  requireOwnerOrDesktop: (req: express.Request, res: express.Response) => boolean;
  requireExternalIntegrationsAuth: (req: express.Request, res: express.Response) => boolean;
  broadcast: (event: string, payload: unknown) => void;
  recordAudit?: (entry: { actor: string; action: string; level: 0 | 1 | 2 | 3; outcome: 'allowed' | 'blocked' | 'approved' | 'rejected' | 'error' | 'system'; detail: string }) => void;
  browserAuthSigner?: BrowserIpcAuthSigner;
  fetchImpl?: typeof fetch;
}

export interface ExpansionRuntimeHandles {
  productivityStore: ProductivityStore;
  contentStore: ContentStore;
  inboxStore: InboxStore;
  browserAgentRunner: BrowserAgentRunner;
  browserAuthSigner: BrowserIpcAuthSigner;
  reminderScheduler: CalendarReminderScheduler;
  telegramPoller: TelegramPollingService;
  onApprovalDecision: (approval: { id: string; source: string; status: string; payload?: Record<string, unknown> }, decision: 'approved' | 'rejected' | 'cancelled') => Promise<void>;
  onEmergencyStopEngaged: (reason?: string) => void;
  issueRecoveryGrant: (actor: string) => ReturnType<BrowserIpcAuthSigner['issueRecoveryGrant']>;
  shutdown: () => void;
}

export const MAX_SEO_HTML_BYTES = 1_500_000;

export function isAllowedHtmlContentType(rawHeader: string | undefined): boolean {
  if (!rawHeader) return false;
  const mediaType = rawHeader.split(';')[0].trim().toLowerCase();
  return mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
}

export async function fetchPublicHtmlForSeoAudit(
  rawUrl: string,
  options?: { maxBytes?: number; allowLoopbackForTests?: boolean }
): Promise<{ ok: true; finalUrl: string; html: string; latencyMs: number } | { ok: false; error: string }> {
  const maxBytes = Math.max(1024, options?.maxBytes ?? MAX_SEO_HTML_BYTES);
  let currentUrl = rawUrl.trim();
  const startedAt = Date.now();
  for (let hop = 0; hop < 4; hop++) {
    let targetUrl: URL;
    let addr: { address: string; family: number };
    if (options?.allowLoopbackForTests) {
      try {
        targetUrl = new URL(currentUrl);
        if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
          return { ok: false, error: 'Only HTTP/HTTPS URLs are supported.' };
        }
        addr = { address: targetUrl.hostname === '::1' ? '::1' : '127.0.0.1', family: targetUrl.hostname === '::1' ? 6 : 4 };
      } catch {
        return { ok: false, error: 'Invalid URL.' };
      }
    } else {
      const check = validatePublicHttpUrl(currentUrl);
      if (!check.ok) return { ok: false, error: check.error };
      const resolved = await resolveAndValidatePublicHost(check.url);
      if (!resolved.ok) return { ok: false, error: resolved.error };
      targetUrl = check.url;
      addr = resolved.addresses[0];
    }

    const port = targetUrl.port ? parseInt(targetUrl.port, 10) : targetUrl.protocol === 'https:' ? 443 : 80;
    const isHttps = targetUrl.protocol === 'https:';
    const result = await new Promise<{ status: number; location?: string; body: string; error?: string }>((resolve) => {
      let settled = false;
      const done = (val: { status: number; location?: string; body: string; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const mod = isHttps ? https : http;
      const req = mod.request(
        {
          hostname: targetUrl.hostname,
          port,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: 'GET',
          headers: {
            'User-Agent': 'Jarvis-SEO-Auditor/1.4.0 (+local-first)',
            Accept: 'text/html,application/xhtml+xml;q=0.9',
          },
          timeout: 12_000,
          lookup: (_h, _opts, cb) => {
            cb(null, addr.address, addr.family);
          },
          ...(isHttps ? { servername: targetUrl.hostname } : {}),
        },
        (resp) => {
          const status = resp.statusCode || 0;
          const location = typeof resp.headers.location === 'string' ? resp.headers.location : undefined;
          if (status >= 300 && status < 400 && location) {
            resp.destroy();
            done({ status, location, body: '' });
            return;
          }
          if (status < 200 || status >= 400) {
            resp.destroy();
            done({ status, body: '' });
            return;
          }
          // Enforce HTML/XHTML Content-Type strictly before buffering (M2)
          const contentType = Array.isArray(resp.headers['content-type'])
            ? resp.headers['content-type'][0]
            : resp.headers['content-type'];
          if (!isAllowedHtmlContentType(contentType)) {
            resp.destroy();
            req.destroy();
            done({
              status,
              body: '',
              error: `Unsupported Content-Type "${contentType || 'missing'}". Only text/html and application/xhtml+xml are allowed.`,
            });
            return;
          }
          // Reject declared oversized Content-Length immediately before reading body (M2)
          const rawLen = resp.headers['content-length'];
          if (typeof rawLen === 'string') {
            const declared = Number(rawLen);
            if (Number.isFinite(declared) && declared > maxBytes) {
              resp.destroy();
              req.destroy();
              done({
                status,
                body: '',
                error: `Response Content-Length (${declared} bytes) exceeds maximum limit of ${maxBytes} bytes.`,
              });
              return;
            }
          }

          const chunks: Buffer[] = [];
          let total = 0;
          resp.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              resp.destroy();
              req.destroy();
              done({
                status,
                body: '',
                error: `Response stream exceeded maximum limit of ${maxBytes} bytes and was aborted.`,
              });
              return;
            }
            chunks.push(chunk);
          });
          resp.on('end', () => {
            done({ status, body: Buffer.concat(chunks).toString('utf-8') });
          });
          resp.on('error', (err) => {
            done({ status: 0, body: '', error: err.message });
          });
        }
      );
      req.on('timeout', () => {
        req.destroy(new Error('Request timed out while fetching URL for SEO audit.'));
      });
      req.on('error', (err) => {
        done({ status: 0, body: '', error: err.message });
      });
      req.end();
    });
    if (result.error) return { ok: false, error: result.error };
    if (result.status >= 300 && result.status < 400 && result.location) {
      try {
        currentUrl = new URL(result.location, targetUrl).toString();
        continue;
      } catch {
        return { ok: false, error: 'Invalid redirect URL encountered.' };
      }
    }
    if (result.status < 200 || result.status >= 400) {
      return { ok: false, error: `Target URL returned HTTP ${result.status}.` };
    }
    // Note: DNS was pinned directly via lookup callback above to prevent DNS rebinding SSRF
    void dns;
    return { ok: true, finalUrl: targetUrl.toString(), html: result.body, latencyMs: Date.now() - startedAt };
  }
  return { ok: false, error: 'Too many redirects while fetching URL.' };
}

export function registerExpansionRoutes(deps: ExpansionRoutesDeps): ExpansionRuntimeHandles {
  const {
    app,
    dataDir,
    getState,
    executionControl,
    approvalEngine,
    getSecret,
    setSecret,
    requireOwnerOrDesktop,
    requireExternalIntegrationsAuth,
    broadcast,
    recordAudit,
  } = deps;

  const productivityStore = new ProductivityStore(dataDir);
  const contentStore = new ContentStore(dataDir);
  const inboxStore = new InboxStore(dataDir);

  // Non-destructively import legacy notes, tasks, and reminders once on startup
  try {
    productivityStore.syncFromLegacyState(getState());
  } catch {
    // Non-fatal; legacy state remains completely untouched
  }

  const browserAuthSigner = deps.browserAuthSigner ?? new BrowserIpcAuthSigner();
  const bridgeHub = new BrowserAgentBridgeHub({
    signer: browserAuthSigner,
    broadcast,
  });

  const browserAgentRunner = new BrowserAgentRunner({
    getState,
    executionControl,
    approvalEngine,
    bridge: bridgeHub,
    onRunUpdate: (run) => broadcast('browser-agent:update', run),
    onApprovalCreated: (approvalId, run) => {
      broadcast('approval:updated', { approvalId, source: 'Browser Agent', runId: run.id });
    },
  });

  const reminderScheduler = new CalendarReminderScheduler({
    dataDir,
    productivityStore,
    onReminderDue: (reminder) => {
      broadcast('productivity:reminder', reminder);
    },
  });
  reminderScheduler.start();

  const telegramPoller = new TelegramPollingService({
    inboxStore,
    getSecret,
    fetchImpl: deps.fetchImpl,
    onMessageReceived: ({ conversationId, messageId }) => {
      broadcast('inbox:updated', { entity: 'message', conversationId, messageId });
    },
  });
  telegramPoller.startIfEnabled();

  // Atomic in-flight dispatch guard preventing duplicate external sends under concurrency (A4)
  const inFlightInboxMessages = new Set<string>();

  async function executeInboxMessageDispatch(params: {
    messageId: string;
    approvalId?: string;
    requireApprovalConsumption: boolean;
  }): Promise<{ ok: boolean; status: number; error?: string; message?: ReturnType<InboxStore['getMessageById']> }> {
    const { messageId, approvalId, requireApprovalConsumption } = params;
    if (inFlightInboxMessages.has(messageId)) {
      return { ok: false, status: 409, error: 'Message send is already in progress.' };
    }
    inFlightInboxMessages.add(messageId);
    try {
      const snap = inboxStore.getSnapshot();
      const msg = snap.messages.find((m) => m.id === messageId);
      if (!msg) {
        return { ok: false, status: 404, error: 'Message not found.' };
      }
      if (msg.sendStatus === 'sent') {
        return { ok: false, status: 409, error: 'Message has already been sent.' };
      }
      const conv = snap.conversations.find((c) => c.id === msg.conversationId);
      const ch = conv ? inboxStore.getChannel(conv.channelId) : null;
      if (!conv || !ch) {
        return { ok: false, status: 404, error: 'Conversation or channel not found.' };
      }
      if (approvalId && msg.consumedApprovalIds?.includes(approvalId)) {
        return { ok: false, status: 409, error: 'This approval has already been consumed and cannot be replayed.' };
      }
      if (requireApprovalConsumption) {
        if (!approvalId) {
          return { ok: false, status: 403, error: 'A valid Level 2 approval is required to send via external channels.' };
        }
        inboxStore.markApprovalConsumedForMessage(msg.id, approvalId);
      }

      inboxStore.updateMessageStatus(msg.id, { sendStatus: 'sending', lastSendError: null });
      const contact = snap.contacts.find((c) => c.id === conv.contactId);
      const recipient = contact?.handle || contact?.email || ch.settings.defaultChatId || '';
      const sendRes = await getChannelConnector(ch.type).sendMessage(ch, recipient, msg.body, getSecret, {
        fetchImpl: deps.fetchImpl,
      });
      if (!sendRes.ok) {
        const safeErr = sanitizeTelegramError(sendRes.error || 'Channel send failed.');
        const failed = inboxStore.updateMessageStatus(msg.id, {
          sendStatus: 'failed',
          lastSendError: safeErr,
        });
        recordAudit?.({
          actor: 'User',
          action: ch.type === 'email_imap_smtp' ? 'send_email' : 'send_message',
          level: ch.requiresExternalCredentials ? 2 : 1,
          outcome: 'error',
          detail: `Failed to send message via ${ch.name} (conversation ${conv.id}): ${safeErr}`,
        });
        broadcast('inbox:updated', { entity: 'message', conversationId: conv.id });
        return { ok: false, status: 502, error: safeErr, message: failed };
      }
      const updated = inboxStore.updateMessageStatus(msg.id, {
        isDraft: false,
        sendStatus: 'sent',
        externalMessageId: sendRes.externalMessageId,
        sentAt: new Date().toISOString(),
        lastSendError: null,
      });
      recordAudit?.({
        actor: 'User',
        action: ch.type === 'email_imap_smtp' ? 'send_email' : 'send_message',
        level: ch.requiresExternalCredentials ? 2 : 1,
        outcome: 'allowed',
        detail: `Sent message via ${ch.name} (conversation ${conv.id})`,
      });
      broadcast('inbox:updated', { entity: 'message', conversationId: conv.id });
      return { ok: true, status: 200, message: updated };
    } finally {
      inFlightInboxMessages.delete(messageId);
    }
  }

  // Register real L2 executors on ApprovalExecutionEngine so POST /api/approvals/:id/decide dispatches once (A4)
  const inboxApprovalExecutor = async ({ approval }: { approval: { id: string; source: string; payload?: Record<string, unknown> } }) => {
    const messageId = typeof approval.payload?.messageId === 'string' ? approval.payload.messageId : '';
    const channelId = typeof approval.payload?.channelId === 'string' ? approval.payload.channelId : '';
    if (!messageId) {
      return { ok: false, status: 'failed' as const, error: 'Approval payload is missing messageId.' };
    }
    const existingMsg = inboxStore.getMessageById(messageId);
    if (!existingMsg) {
      return { ok: false, status: 'failed' as const, error: 'Referenced inbox message no longer exists.' };
    }
    if (channelId && existingMsg.channelId !== channelId) {
      return { ok: false, status: 'failed' as const, error: 'Approval channelId does not match message channel.' };
    }
    const dispatchRes = await executeInboxMessageDispatch({
      messageId,
      approvalId: approval.id,
      requireApprovalConsumption: true,
    });
    if (!dispatchRes.ok) {
      return { ok: false, status: 'failed' as const, error: dispatchRes.error || 'Inbox dispatch failed.' };
    }
    return {
      ok: true,
      status: 'completed' as const,
      result: `Dispatched message ${messageId} via approved channel.`,
    };
  };
  approvalEngine.registerExecutor('send_message', inboxApprovalExecutor);
  approvalEngine.registerExecutor('send_email', inboxApprovalExecutor);

  // =========================================================================
  // PHASE 4 — Browser Agent & Isolated Desktop Computer Use
  // =========================================================================
  app.get('/api/browser-agent/status', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    res.json({
      ...browserAgentRunner.getStatus(),
      pendingBridge: bridgeHub.getPendingCounts(),
      desktopAutomation: getDesktopAutomationStatus(),
    });
  });

  app.get('/api/browser-agent/desktop-status', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    res.json(getDesktopAutomationStatus());
  });

  app.get('/api/browser-agent/runs', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    res.json({
      activeRun: browserAgentRunner.getActiveRun(),
      history: browserAgentRunner.getHistory(),
    });
  });

  app.get('/api/browser-agent/runs/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const active = browserAgentRunner.getActiveRun();
    if (active && active.id === req.params.id) {
      res.json({ ok: true, run: active });
      return;
    }
    const found = browserAgentRunner.getHistory().find((r) => r.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'Browser Agent run not found.' });
      return;
    }
    res.json({ ok: true, run: found });
  });

  app.post('/api/browser-agent/runs', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    if (executionControl.isLocked()) {
      res.status(423).json({ error: 'Emergency stop is engaged.' });
      return;
    }
    const current = browserAgentRunner.getActiveRun();
    if (current && ['observing', 'thinking', 'executing', 'awaiting_approval'].includes(current.status)) {
      res.status(409).json({
        error: 'A Browser Agent run is already active. Cancel or wait for it to finish before starting another.',
        activeRunId: current.id,
      });
      return;
    }
    const body = (req.body ?? {}) as {
      instruction?: string;
      mode?: 'observe_only' | 'assisted';
      maxSteps?: number;
      maxDurationMs?: number;
      allowedDomains?: string[];
      allowCloud?: boolean;
      preferredModelId?: string;
      initialObservation?: BrowserCaptureResult;
      initialPageText?: string;
    };
    if (!body.instruction?.trim()) {
      res.status(400).json({ error: 'instruction is required.' });
      return;
    }
    const runPromise = browserAgentRunner.start({
      instruction: body.instruction.trim(),
      mode: body.mode === 'observe_only' ? 'observe_only' : 'assisted',
      maxSteps: body.maxSteps,
      maxDurationMs: body.maxDurationMs,
      allowedDomains: body.allowedDomains,
      allowCloud: body.allowCloud,
      preferredModelId: body.preferredModelId,
      initialObservation: body.initialObservation,
      initialPageText: body.initialPageText,
    });
    // Wait briefly so clients receive the active run ID & initial state immediately
    await new Promise((r) => setTimeout(r, 25));
    const started = browserAgentRunner.getActiveRun() ?? browserAgentRunner.getHistory()[0] ?? null;
    void runPromise.catch(() => {});
    res.status(202).json({ ok: true, run: started });
  });

  app.post('/api/browser-agent/runs/:id/resume', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const active = browserAgentRunner.getActiveRun();
    if (!active || active.id !== req.params.id) {
      res.status(404).json({ error: 'Active Browser Agent run not found for resume.' });
      return;
    }
    if (active.status !== 'awaiting_approval') {
      res.status(409).json({ error: `Run is in status "${active.status}", not awaiting_approval.` });
      return;
    }
    const decision = req.body?.decision === 'rejected' ? 'rejected' : 'approved';
    const outcome = await browserAgentRunner.resumeAfterApproval(decision, bridgeHub);
    res.status(outcome.ok ? 200 : 400).json(outcome);
  });

  app.post('/api/browser-agent/runs/:id/cancel', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const active = browserAgentRunner.getActiveRun();
    if (active && active.id !== req.params.id) {
      res.status(404).json({ error: 'Specified run is not currently active.' });
      return;
    }
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Cancelled by user.';
    bridgeHub.abortAll(reason);
    const result = browserAgentRunner.cancel(reason);
    recordAudit?.({
      actor: 'User',
      action: 'browser_agent_cancel',
      level: 0,
      outcome: 'system',
      detail: reason,
    });
    res.json(result);
  });

  app.post('/api/browser-agent/authorize-action', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    if (executionControl.isLocked()) {
      res.status(423).json({ error: 'Emergency stop is engaged.' });
      return;
    }
    const body = (req.body ?? {}) as {
      action?: BrowserAction;
      target?: BrowserActionTarget;
      currentUrl?: string;
      pageTitle?: string;
      pageTextSnippet?: string;
      userInstruction?: string;
      allowedDomains?: string[];
      mode?: 'observe_only' | 'assisted';
      sensitiveInputFocused?: boolean;
    };
    if (!body.action || typeof body.action.kind !== 'string' || !body.target || typeof body.target.tabId !== 'string') {
      res.status(400).json({ error: 'Valid action and target.tabId are required.' });
      return;
    }
    const decision = evaluateBrowserActionPolicy({
      action: body.action,
      currentUrl: body.currentUrl,
      pageTitle: body.pageTitle,
      pageTextSnippet: body.pageTextSnippet,
      userInstruction: body.userInstruction || '',
      allowedDomains: body.allowedDomains,
      mode: body.mode === 'observe_only' ? 'observe_only' : 'assisted',
      sensitiveInputFocused: Boolean(body.sensitiveInputFocused),
    });
    if (!decision.allowed) {
      res.status(403).json({ ok: false, decision, error: decision.reason });
      return;
    }
    if (decision.requiresApproval) {
      const approval = approvalEngine.createApproval({
        title: `Browser Action L${decision.level}: ${body.action.kind}`,
        action: decision.toolAction,
        target: body.currentUrl || body.target.tabId,
        source: 'Browser Agent',
        agentName: 'Browser Agent',
        level: decision.level === 3 ? 3 : 2,
        riskLevel: decision.riskLevel,
        preview: decision.preview,
        payload: { action: body.action, target: body.target },
      });
      res.status(202).json({ ok: true, requiresApproval: true, approvalId: approval.id, decision });
      return;
    }
    const authGrant = browserAuthSigner.issueActionGrant({
      action: body.action,
      target: body.target,
    });
    res.json({ ok: true, decision, authGrant });
  });

  app.post('/api/browser-agent/bridge/capture-response', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const { requestId, result } = (req.body ?? {}) as { requestId?: string; result?: BrowserCaptureResult };
    if (!requestId || !result) {
      res.status(400).json({ error: 'requestId and result are required.' });
      return;
    }
    const resolved = bridgeHub.resolveCapture(requestId, result);
    res.json({ ok: resolved });
  });

  app.post('/api/browser-agent/bridge/action-response', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const { requestId, result } = (req.body ?? {}) as { requestId?: string; result?: BrowserActionExecutionResult };
    if (!requestId || !result) {
      res.status(400).json({ error: 'requestId and result are required.' });
      return;
    }
    const resolved = bridgeHub.resolveAction(requestId, result);
    res.json({ ok: resolved });
  });

  app.post('/api/browser-agent/policy-check', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      action?: BrowserAction;
      currentUrl?: string;
      pageTitle?: string;
      pageTextSnippet?: string;
      userInstruction?: string;
      allowedDomains?: string[];
      mode?: 'observe_only' | 'assisted';
      sensitiveInputFocused?: boolean;
    };
    if (!body.action || typeof body.action.kind !== 'string') {
      res.status(400).json({ error: 'Valid action object is required.' });
      return;
    }
    const decision = evaluateBrowserActionPolicy({
      action: body.action,
      currentUrl: body.currentUrl,
      pageTitle: body.pageTitle,
      pageTextSnippet: body.pageTextSnippet,
      userInstruction: body.userInstruction || '',
      allowedDomains: body.allowedDomains,
      mode: body.mode === 'observe_only' ? 'observe_only' : 'assisted',
      sensitiveInputFocused: Boolean(body.sensitiveInputFocused),
    });
    res.json(decision);
  });

  app.post('/api/browser-agent/vision-analyze', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    if (executionControl.isLocked()) {
      res.status(423).json({ error: 'Emergency stop is engaged.' });
      return;
    }
    const body = (req.body ?? {}) as {
      imageBase64?: string;
      imageMimeType?: string;
      prompt?: string;
      preferredModelId?: string;
      allowCloud?: boolean;
    };
    if (!body.imageBase64 || typeof body.imageBase64 !== 'string') {
      res.status(400).json({ error: 'imageBase64 is required.' });
      return;
    }
    const state = getState();
    const allowCloud = Boolean(body.allowCloud && state.routingConfig.cloudEnabled);
    const effectiveState: OpenJarvisState = allowCloud
      ? state
      : { ...state, routingConfig: { ...state.routingConfig, cloudEnabled: false } };

    const result = await generateJarvisReply({
      state: effectiveState,
      prompt: body.prompt?.trim() || 'Describe this screenshot accurately and list visible interactive elements.',
      imageBase64: body.imageBase64,
      imageMimeType: body.imageMimeType || 'image/jpeg',
      preferredModelId: body.preferredModelId,
      allowCloudFallback: false,
      timeoutMs: 45_000,
    });
    if (!result.ok) {
      res.status(result.errorCode === 'policy_blocked' ? 403 : 502).json(result);
      return;
    }
    res.json({
      ...result,
      isLocal: result.providerId === 'ollama',
    });
  });

  app.post('/api/browser-agent/cancel', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Cancelled by user.';
    bridgeHub.abortAll(reason);
    const result = browserAgentRunner.cancel(reason);
    recordAudit?.({
      actor: 'User',
      action: 'browser_agent_cancel',
      level: 0,
      outcome: 'system',
      detail: reason,
    });
    res.json(result);
  });

  app.post('/api/browser-agent/export-to-workspace', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const { title, content, sourceUrl, tags } = (req.body ?? {}) as {
      title?: string;
      content?: string;
      sourceUrl?: string;
      tags?: string[];
    };
    const doc = productivityStore.createDocument({
      title: title || 'Browser Agent Extraction',
      content: content || '',
      tags: Array.isArray(tags) ? tags : ['browser-agent', 'extracted'],
      source: 'browser_agent',
      sourceUrl,
    });
    broadcast('productivity:updated', { entity: 'document', id: doc.id });
    res.status(201).json({ ok: true, document: doc });
  });

  app.post('/api/browser-agent/create-tasks', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const { projectId, items } = (req.body ?? {}) as {
      projectId?: string;
      items?: Array<{ title: string; description?: string; priority?: ProjectTaskPriority }>;
    };
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'At least one task item is required.' });
      return;
    }
    const created = [];
    for (const item of items.slice(0, 20)) {
      if (!item?.title?.trim()) continue;
      const out = productivityStore.createTask({
        projectId,
        title: item.title,
        description: item.description,
        priority: item.priority || 'medium',
        source: 'browser_agent',
        tags: ['browser-agent'],
      });
      if (out.ok) created.push(out.task);
    }
    broadcast('productivity:updated', { entity: 'task' });
    res.status(201).json({ ok: true, tasks: created });
  });

  // =========================================================================
  // PHASE 5 — Local Productivity (Workspace, Projects/Tasks, Calendar)
  // =========================================================================
  app.get('/api/productivity/snapshot', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const snapshot = productivityStore.getSnapshot();
    const conflicts = detectCalendarConflicts(snapshot.events);
    res.json({
      ...snapshot,
      conflicts,
      digest: buildDeterministicProductivityDigest({
        tasks: snapshot.tasks,
        events: snapshot.events,
        documents: snapshot.documents,
      }),
    });
  });

  app.get('/api/productivity/search', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json(productivityStore.searchAll(q));
  });

  app.post('/api/productivity/spaces', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const { name, description, color } = (req.body ?? {}) as { name?: string; description?: string; color?: string };
    if (!name?.trim()) {
      res.status(400).json({ error: 'Space name is required.' });
      return;
    }
    const space = productivityStore.createSpace({ name, description, color });
    broadcast('productivity:updated', { entity: 'space', id: space.id });
    res.status(201).json({ ok: true, space });
  });

  app.post('/api/productivity/folders', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const { spaceId, parentId, name } = (req.body ?? {}) as { spaceId?: string; parentId?: string | null; name?: string };
    if (!name?.trim()) {
      res.status(400).json({ error: 'Folder name is required.' });
      return;
    }
    const folder = productivityStore.createFolder({ spaceId: spaceId || 'space-personal', parentId, name });
    broadcast('productivity:updated', { entity: 'folder', id: folder.id });
    res.status(201).json({ ok: true, folder });
  });

  app.post('/api/productivity/documents', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      spaceId?: string;
      folderId?: string | null;
      title?: string;
      content?: string;
      format?: 'markdown' | 'rich';
      tags?: string[];
      source?: 'manual' | 'ai_draft' | 'research' | 'browser_agent' | 'content_studio';
      sourceUrl?: string;
    };
    const doc = productivityStore.createDocument({
      ...body,
      title: body.title || 'Untitled Document',
    });
    broadcast('productivity:updated', { entity: 'document', id: doc.id });
    res.status(201).json({ ok: true, document: doc });
  });

  app.put('/api/productivity/documents/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const updated = productivityStore.updateDocument(
      req.params.id,
      body,
      { recordRevision: body.recordRevision !== false, revisionSummary: typeof body.revisionSummary === 'string' ? body.revisionSummary : undefined }
    );
    if (!updated) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    broadcast('productivity:updated', { entity: 'document', id: updated.id });
    res.json({ ok: true, document: updated });
  });

  app.post('/api/productivity/documents/:id/restore/:revId', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const restored = productivityStore.restoreDocumentRevision(req.params.id, req.params.revId);
    if (!restored) {
      res.status(404).json({ error: 'Document or revision not found.' });
      return;
    }
    broadcast('productivity:updated', { entity: 'document', id: restored.id });
    res.json({ ok: true, document: restored });
  });

  app.delete('/api/productivity/documents/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    if (req.query.confirmed !== 'true' && req.body?.confirmed !== true) {
      res.status(400).json({ error: 'Explicit confirmation required before deleting a document.' });
      return;
    }
    const ok = productivityStore.deleteDocument(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    broadcast('productivity:updated', { entity: 'document', deletedId: req.params.id });
    res.json({ ok: true });
  });

  app.post('/api/productivity/projects', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const { name, description, color } = (req.body ?? {}) as { name?: string; description?: string; color?: string };
    if (!name?.trim()) {
      res.status(400).json({ error: 'Project name is required.' });
      return;
    }
    const project = productivityStore.createProject({ name, description, color });
    broadcast('productivity:updated', { entity: 'project', id: project.id });
    res.status(201).json({ ok: true, project });
  });

  app.post('/api/productivity/tasks', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      projectId?: string;
      title?: string;
      description?: string;
      status?: ProjectTaskStatus;
      priority?: ProjectTaskPriority;
      dueDate?: string | null;
      tags?: string[];
      assignee?: string;
      subtasks?: Array<{ id: string; title: string; completed: boolean }>;
      dependsOn?: string[];
      source?: 'manual' | 'ai_plan' | 'browser_agent' | 'inbox';
      sourceRef?: string;
    };
    if (!body.title?.trim()) {
      res.status(400).json({ error: 'Task title is required.' });
      return;
    }
    const out = productivityStore.createTask({ ...body, title: body.title });
    if (!out.ok) {
      res.status(400).json({ error: out.error });
      return;
    }
    broadcast('productivity:updated', { entity: 'task', id: out.task.id });
    res.status(201).json({ ok: true, task: out.task });
  });

  app.put('/api/productivity/tasks/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const out = productivityStore.updateTask(req.params.id, req.body ?? {});
    if (!out.ok) {
      res.status(out.error === 'Task not found.' ? 404 : 400).json({ error: out.error });
      return;
    }
    broadcast('productivity:updated', { entity: 'task', id: out.task.id });
    res.json({ ok: true, task: out.task });
  });

  app.delete('/api/productivity/tasks/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const ok = productivityStore.deleteTask(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    broadcast('productivity:updated', { entity: 'task', deletedId: req.params.id });
    res.json({ ok: true });
  });

  app.get('/api/productivity/events', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const start = typeof req.query.start === 'string' ? Date.parse(req.query.start) : Date.now() - 31 * 86_400_000;
    const end = typeof req.query.end === 'string' ? Date.parse(req.query.end) : Date.now() + 62 * 86_400_000;
    const snapshot = productivityStore.getSnapshot();
    const expanded = snapshot.events.flatMap((ev) => expandEventOccurrences(ev, start, end));
    const conflicts = detectCalendarConflicts(
      snapshot.events,
      new Date(start).toISOString(),
      new Date(end).toISOString()
    );
    res.json({ events: snapshot.events, occurrences: expanded, conflicts });
  });

  app.get('/api/productivity/availability', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const now = new Date();
    const defaultStart = now.toISOString();
    const defaultEnd = new Date(now.getTime() + 7 * 86_400_000).toISOString();
    const startIso = typeof req.query.start === 'string' && req.query.start.trim() ? req.query.start.trim() : defaultStart;
    const endIso = typeof req.query.end === 'string' && req.query.end.trim() ? req.query.end.trim() : defaultEnd;
    const slotDurationMinutes = req.query.duration ? Number(req.query.duration) : 30;
    const bufferMinutes = req.query.buffer ? Number(req.query.buffer) : 0;
    const workdayStartHour = req.query.dayStart ? Number(req.query.dayStart) : 9;
    const workdayEndHour = req.query.dayEnd ? Number(req.query.dayEnd) : 18;
    const weekdaysOnly = req.query.weekdaysOnly !== 'false';
    const result = findAvailableSlots(productivityStore.getSnapshot().events, {
      startIso,
      endIso,
      slotDurationMinutes,
      bufferMinutes,
      workdayStartHour,
      workdayEndHour,
      weekdaysOnly,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({
      ok: true,
      startAt: startIso,
      endAt: endIso,
      slotDurationMinutes,
      bufferMinutes,
      slots: result.slots,
    });
  });

  app.post('/api/productivity/events', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      title?: string;
      description?: string;
      startAt?: string;
      endAt?: string;
      allDay?: boolean;
      location?: string;
      recurrence?: CalendarRecurrence;
      reminderMinutes?: number | null;
      color?: string;
      linkedTaskId?: string | null;
      linkedProjectId?: string | null;
      notifyLocal?: boolean;
    };
    if (!body.title?.trim() || !body.startAt || !body.endAt) {
      res.status(400).json({ error: 'title, startAt, and endAt are required.' });
      return;
    }
    const out = productivityStore.createEvent({
      ...body,
      title: body.title,
      startAt: body.startAt,
      endAt: body.endAt,
    });
    if (!out.ok) {
      res.status(400).json({ error: out.error });
      return;
    }
    reminderScheduler.recalculate();
    broadcast('productivity:updated', { entity: 'event', id: out.event.id });
    res.status(201).json({ ok: true, event: out.event, conflicts: out.conflicts });
  });

  app.put('/api/productivity/events/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const out = productivityStore.updateEvent(req.params.id, req.body ?? {});
    if (!out.ok) {
      res.status(out.error === 'Event not found.' ? 404 : 400).json({ error: out.error });
      return;
    }
    reminderScheduler.removeEventReminders(out.event.id);
    reminderScheduler.recalculate();
    broadcast('productivity:updated', { entity: 'event', id: out.event.id });
    res.json({ ok: true, event: out.event, conflicts: out.conflicts });
  });

  app.delete('/api/productivity/events/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const ok = productivityStore.deleteEvent(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }
    reminderScheduler.removeEventReminders(req.params.id);
    broadcast('productivity:updated', { entity: 'event', deletedId: req.params.id });
    res.json({ ok: true });
  });

  app.get('/api/productivity/reminders/pending', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    reminderScheduler.checkDueReminders();
    res.json({ ok: true, reminders: reminderScheduler.getRecentReminders(30) });
  });

  app.post('/api/productivity/reminders/ack', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const key = typeof req.body?.key === 'string' ? req.body.key : '';
    if (!key) {
      res.status(400).json({ error: 'Reminder key is required.' });
      return;
    }
    const ok = reminderScheduler.acknowledgeReminder(key);
    res.json({ ok });
  });

  app.post('/api/productivity/ai/assist', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      mode?: 'create_doc' | 'summarize_doc' | 'plan_project' | 'productivity_summary';
      prompt?: string;
      contextText?: string;
      allowCloud?: boolean;
    };
    const mode = body.mode || 'create_doc';
    const result = await generateProductivityDraftWithAi({
      state: getState(),
      mode,
      prompt: body.prompt?.trim() || 'Generate a helpful summary.',
      contextText: body.contextText,
      allowCloud: Boolean(body.allowCloud && getState().routingConfig.cloudEnabled),
    });
    res.status(result.ok ? 200 : 502).json(result);
  });

  // =========================================================================
  // PHASE 6 — Content Studio & Deterministic SEO Audit
  // =========================================================================
  app.get('/api/content/snapshot', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    res.json(contentStore.getSnapshot());
  });

  app.post('/api/content/projects', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as { name?: string; client?: string; description?: string; language?: 'pt-PT' | 'en' };
    if (!body.name?.trim()) {
      res.status(400).json({ error: 'Project name is required.' });
      return;
    }
    const project = contentStore.createProject({ ...body, name: body.name });
    broadcast('content:updated', { entity: 'project', id: project.id });
    res.status(201).json({ ok: true, project });
  });

  app.post('/api/content/assets', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      projectId?: string;
      type?: ContentAssetType;
      language?: 'pt-PT' | 'en';
      title?: string;
      metaDescription?: string;
      keywords?: string[];
      outline?: string[];
      body?: string;
      sources?: Array<{ title: string; url: string; publishedAt?: string; outdated?: boolean }>;
    };
    const asset = contentStore.createAsset({
      ...body,
      title: body.title || 'Untitled Content',
    });
    broadcast('content:updated', { entity: 'asset', id: asset.id });
    res.status(201).json({ ok: true, asset });
  });

  app.put('/api/content/assets/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      title?: string;
      metaDescription?: string;
      keywords?: string[];
      outline?: string[];
      body?: string;
      status?: ContentPublishStatus;
      linkedDocumentId?: string | null;
      sources?: Array<{ title: string; url: string; publishedAt?: string; outdated?: boolean }>;
    };
    const updated = contentStore.updateAsset(req.params.id, body);
    if (!updated) {
      res.status(404).json({ error: 'Content asset not found.' });
      return;
    }
    broadcast('content:updated', { entity: 'asset', id: updated.id });
    res.json({ ok: true, asset: updated });
  });

  app.delete('/api/content/assets/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const ok = contentStore.deleteAsset(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Content asset not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.get('/api/content/assets/:id/export', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const format = req.query.format === 'html' ? 'html' : 'markdown';
    const out = contentStore.exportAsset(req.params.id, format);
    if (!out.ok) {
      res.status(404).json({ error: out.error });
      return;
    }
    res.json(out);
  });

  app.post('/api/content/assets/:id/save-to-workspace', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const asset = contentStore.getSnapshot().assets.find((a) => a.id === req.params.id);
    if (!asset) {
      res.status(404).json({ error: 'Content asset not found.' });
      return;
    }
    const doc = productivityStore.createDocument({
      title: asset.title,
      content: `${asset.metaDescription ? `> ${asset.metaDescription}\n\n` : ''}${asset.body}`,
      tags: ['content-studio', asset.type, ...asset.keywords.slice(0, 5)],
      source: 'content_studio',
    });
    contentStore.updateAsset(asset.id, { linkedDocumentId: doc.id });
    broadcast('productivity:updated', { entity: 'document', id: doc.id });
    res.status(201).json({ ok: true, document: doc });
  });

  app.post('/api/content/seo/audit', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as { url?: string; html?: string };
    let targetUrl = (body.url || '').trim();
    let html = typeof body.html === 'string' ? body.html : '';
    let fetchLatencyMs: number | null = null;

    if (!html && targetUrl) {
      if (!requireExternalIntegrationsAuth(req, res)) return;
      const fetched = await fetchPublicHtmlForSeoAudit(targetUrl);
      if (!fetched.ok) {
        res.status(400).json({ error: fetched.error });
        return;
      }
      targetUrl = fetched.finalUrl;
      html = fetched.html;
      fetchLatencyMs = fetched.latencyMs;
    } else if (!html) {
      res.status(400).json({ error: 'Provide either a public URL or raw HTML content to audit.' });
      return;
    }

    const report = runDeterministicSeoAudit({
      url: targetUrl || 'https://local-draft.invalid/',
      html,
      fetchLatencyMs,
    });
    contentStore.recordAudit(report);
    broadcast('content:updated', { entity: 'audit', id: report.id });
    res.json({ ok: true, report });
  });

  app.post('/api/content/seo/analyze-keywords', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as { url?: string; html?: string; keywords?: string[] };
    let targetUrl = (body.url || '').trim();
    let html = typeof body.html === 'string' ? body.html : '';
    const keywords = Array.isArray(body.keywords) ? body.keywords : [];

    if (!html && targetUrl) {
      if (!requireExternalIntegrationsAuth(req, res)) return;
      const fetched = await fetchPublicHtmlForSeoAudit(targetUrl);
      if (!fetched.ok) {
        res.status(400).json({ error: fetched.error });
        return;
      }
      targetUrl = fetched.finalUrl;
      html = fetched.html;
    } else if (!html) {
      res.status(400).json({ error: 'Provide either a public URL or raw HTML content to analyze keywords.' });
      return;
    }

    const analysis = analyzeKeywordUsage({
      url: targetUrl || 'https://local-draft.invalid/',
      html,
      keywords,
    });
    res.json({ ok: true, analysis });
  });

  app.post('/api/content/seo/compare', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      primary?: { url?: string; html?: string };
      competitors?: Array<{ url?: string; html?: string }>;
    };
    if (!body.primary) {
      res.status(400).json({ error: 'primary page { url or html } is required.' });
      return;
    }

    const resolvePage = async (item: { url?: string; html?: string }): Promise<{ ok: true; url: string; html: string } | { ok: false; error: string }> => {
      const html = typeof item.html === 'string' ? item.html : '';
      const url = (item.url || '').trim();
      if (html) return { ok: true, url: url || 'https://local-draft.invalid/', html };
      if (!url) return { ok: false, error: 'Each page must provide either html or a public url.' };
      if (!requireExternalIntegrationsAuth(req, res)) return { ok: false, error: 'External web access disabled.' };
      const fetched = await fetchPublicHtmlForSeoAudit(url);
      if (!fetched.ok) return { ok: false, error: fetched.error };
      return { ok: true, url: fetched.finalUrl, html: fetched.html };
    };

    const primary = await resolvePage(body.primary);
    if (!primary.ok) {
      if (!res.headersSent) res.status(400).json({ error: primary.error });
      return;
    }

    const comps: Array<{ url: string; html: string }> = [];
    for (const c of (body.competitors ?? []).slice(0, 5)) {
      const resolved = await resolvePage(c);
      if (!resolved.ok) {
        if (!res.headersSent) res.status(400).json({ error: resolved.error });
        return;
      }
      comps.push({ url: resolved.url, html: resolved.html });
    }

    const report = compareSeoReports({ primary: { url: primary.url, html: primary.html }, competitors: comps });
    res.json({ ok: true, report });
  });

  // Optional external Magnitude local tiered inference status/probe routes
  app.get('/api/ai/magnitude/status', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const adapter = getMagnitudeAdapter();
    const summary = adapter.getSummary();
    const state = getState();
    const totalRamGb = Number((os.totalmem() / 1024 ** 3).toFixed(1));
    const availableRamGb = Number((os.freemem() / 1024 ** 3).toFixed(1));
    const coexistence = evaluateLocalRuntimeCoexistence({
      ollamaRunning: state.routingConfig.lastOllamaStatus === 'running',
      magnitudeRunning: summary.reachable === true,
      totalRamGb,
      availableRamGb,
      vramGb: 0,
    });
    res.json({ ok: true, provider: summary, coexistence });
  });

  app.post('/api/ai/magnitude/test', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const adapter = getMagnitudeAdapter();
    const probe = await adapter.testConnection();
    res.json({ ok: probe.ok, probe, provider: adapter.getSummary() });
  });

  app.post('/api/content/ai/generate', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      type?: ContentAssetType;
      language?: 'pt-PT' | 'en';
      topic?: string;
      keywords?: string[];
      instructions?: string;
      existingBody?: string;
      allowCloud?: boolean;
    };
    if (!body.topic?.trim()) {
      res.status(400).json({ error: 'topic is required.' });
      return;
    }
    const result = await generateContentDraftWithAi({
      state: getState(),
      type: body.type || 'article',
      language: body.language === 'en' ? 'en' : 'pt-PT',
      topic: body.topic.trim(),
      keywords: body.keywords,
      instructions: body.instructions,
      existingBody: body.existingBody,
      allowCloud: Boolean(body.allowCloud && getState().routingConfig.cloudEnabled),
    });
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/content/ai/synthesize', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      topic?: string;
      sources?: Array<{ title: string; url: string; snippet: string; publishedAt?: string }>;
      saveToWorkspace?: boolean;
      allowCloud?: boolean;
    };
    const report = await synthesizeResearchSources({
      state: getState(),
      topic: body.topic?.trim() || 'Research Synthesis',
      sources: Array.isArray(body.sources) ? body.sources : [],
      allowCloud: Boolean(body.allowCloud && getState().routingConfig.cloudEnabled),
    });
    let documentId: string | undefined;
    if (body.saveToWorkspace && report.sourcesCount > 0) {
      const doc = productivityStore.createDocument({
        title: `Research: ${report.topic}`,
        content: `${report.summary}\n\n## Sources\n\n${report.citationsMarkdown}`,
        tags: ['research', 'synthesis'],
        source: 'research',
      });
      documentId = doc.id;
      broadcast('productivity:updated', { entity: 'document', id: doc.id });
    }
    res.json({ ok: true, report, documentId });
  });

  // =========================================================================
  // PHASE 7 — Unified Omnichannel Inbox
  // =========================================================================
  app.get('/api/inbox/snapshot', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const snapshot = inboxStore.getSnapshot();
    // Reflect live secret availability without exposing secret values
    const channels = snapshot.channels.map((ch) => {
      if (ch.type === 'telegram_bot') {
        const hasToken = Boolean(getSecret('TELEGRAM_BOT_TOKEN') || process.env.TELEGRAM_BOT_TOKEN);
        return { ...ch, configured: hasToken, status: hasToken ? ch.status : ('needs_credentials' as const) };
      }
      if (ch.type === 'email_imap_smtp') {
        const hasPass = Boolean(getSecret('EMAIL_SMTP_PASSWORD') || process.env.EMAIL_SMTP_PASSWORD);
        return { ...ch, configured: Boolean(hasPass && ch.settings.imapHost && ch.settings.smtpHost) };
      }
      return ch;
    });
    res.json({ ...snapshot, channels });
  });

  app.put('/api/inbox/channels/:id', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const ch = inboxStore.getChannel(req.params.id);
    if (!ch) {
      res.status(404).json({ error: 'Channel not found.' });
      return;
    }
    const body = (req.body ?? {}) as {
      enabled?: boolean;
      settings?: Record<string, unknown>;
      secretToken?: string;
      testConnection?: boolean;
    };
    // Route any credential strictly into the encrypted Secrets Vault, never inbox.json
    if (typeof body.secretToken === 'string' && body.secretToken.trim()) {
      if (ch.type === 'telegram_bot') setSecret('TELEGRAM_BOT_TOKEN', body.secretToken.trim());
      if (ch.type === 'email_imap_smtp') setSecret('EMAIL_SMTP_PASSWORD', body.secretToken.trim());
    }
    inboxStore.updateChannel(ch.id, {
      enabled: body.enabled,
      settings: body.settings as typeof ch.settings,
    });
    let testResult = null;
    if (body.testConnection) {
      const updated = inboxStore.getChannel(ch.id)!;
      testResult = await getChannelConnector(updated.type).testConnection(updated, getSecret, {
        fetchImpl: deps.fetchImpl,
      });
      inboxStore.updateChannel(ch.id, {
        status: testResult.status,
        configured: testResult.ok,
        lastError: testResult.ok ? null : sanitizeTelegramError(testResult.detail),
        settings: testResult.botUsername ? { botUsername: testResult.botUsername } : undefined,
      });
    }
    if (ch.type === 'telegram_bot') {
      telegramPoller.startIfEnabled();
    }
    broadcast('inbox:updated', { entity: 'channel', id: ch.id });
    res.json({ ok: true, channel: inboxStore.getChannel(ch.id), testResult });
  });

  app.get('/api/inbox/channels/:id/poll-status', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    if (req.params.id !== 'ch-telegram') {
      res.json({ ok: true, running: false, lastPollAt: null, lastError: null });
      return;
    }
    res.json({ ok: true, ...telegramPoller.getStatus() });
  });

  app.post('/api/inbox/channels/:id/poll', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    if (req.params.id !== 'ch-telegram') {
      res.status(400).json({ error: 'Long polling is only supported on the official Telegram Bot channel.' });
      return;
    }
    const result = await telegramPoller.pollOnce();
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/inbox/conversations', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      channelId?: string;
      contactName?: string;
      contactEmail?: string;
      contactHandle?: string;
      subject?: string;
      body?: string;
      direction?: 'inbound' | 'outbound';
      priority?: InboxPriority;
      tags?: string[];
    };
    const channel = inboxStore.getChannel(body.channelId || 'ch-local-webchat');
    if (!channel) {
      res.status(404).json({ error: 'Channel not found.' });
      return;
    }
    const contact = inboxStore.upsertContact({
      name: body.contactName || 'Local Contact',
      email: body.contactEmail,
      handle: body.contactHandle,
      channelType: channel.type,
    });
    const classification = body.body ? classifyMessagePriorityDeterministic(body.body) : null;
    const created = inboxStore.createConversation({
      channelId: channel.id,
      contactId: contact.id,
      subject: body.subject || 'New Conversation',
      priority: body.priority || classification?.priority || 'normal',
      tags: body.tags || classification?.tags || [],
      initialMessage: body.body
        ? {
            authorName: body.direction === 'outbound' ? 'You' : contact.name,
            body: body.body,
            direction: body.direction === 'outbound' ? 'outbound' : 'inbound',
          }
        : undefined,
    });
    if (!created.ok) {
      res.status(400).json({ error: created.error });
      return;
    }
    broadcast('inbox:updated', { entity: 'conversation', id: created.conversation.id });
    res.status(201).json({ ...created, contact });
  });

  app.put('/api/inbox/conversations/:id', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const updated = inboxStore.updateConversation(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    broadcast('inbox:updated', { entity: 'conversation', id: updated.id });
    res.json({ ok: true, conversation: updated });
  });

  app.post('/api/inbox/conversations/:id/messages', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as {
      direction?: 'inbound' | 'outbound' | 'internal';
      authorName?: string;
      body?: string;
      isDraft?: boolean;
    };
    if (!body.body?.trim()) {
      res.status(400).json({ error: 'Message body is required.' });
      return;
    }
    const direction = body.direction || 'internal';
    // Outbound messages saved via this route ALWAYS start as draft or awaiting_approval — never auto-sent
    const isDraft = direction === 'outbound' ? body.isDraft !== false : false;
    const out = inboxStore.addMessage({
      conversationId: req.params.id,
      direction,
      authorName: body.authorName || (direction === 'internal' ? 'Internal Note' : 'User'),
      body: body.body,
      isDraft,
      sendStatus: direction === 'outbound' ? 'draft' : 'received',
    });
    if (!out.ok) {
      res.status(404).json({ error: out.error });
      return;
    }
    broadcast('inbox:updated', { entity: 'message', conversationId: req.params.id });
    res.status(201).json({ ok: true, message: out.message });
  });

  app.post('/api/inbox/messages/:id/send', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const rawBody = (req.body ?? {}) as { approvalId?: string; confirmed?: boolean };
    const snap = inboxStore.getSnapshot();
    const msg = snap.messages.find((m) => m.id === req.params.id);
    if (!msg) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    if (msg.sendStatus === 'sent') {
      res.status(409).json({ error: 'Message has already been sent.' });
      return;
    }
    if (inFlightInboxMessages.has(msg.id)) {
      res.status(409).json({ error: 'Message send is already in progress.' });
      return;
    }
    const conv = snap.conversations.find((c) => c.id === msg.conversationId);
    const ch = conv ? inboxStore.getChannel(conv.channelId) : null;
    if (!conv || !ch) {
      res.status(404).json({ error: 'Conversation or channel not found.' });
      return;
    }

    // External channels ALWAYS require a real, approved, single-use ApprovalExecutionEngine record (A4).
    // Passing { confirmed: true } without a verified approval record is strictly rejected with 403.
    if (ch.requiresExternalCredentials) {
      const providedApprovalId = typeof rawBody.approvalId === 'string' ? rawBody.approvalId.trim() : '';
      if (!providedApprovalId) {
        if (rawBody.confirmed === true) {
          res.status(403).json({
            ok: false,
            code: 'APPROVAL_REQUIRED',
            error: 'External channel delivery requires an approved Level 2 record from ApprovalExecutionEngine; confirmed=true alone is rejected.',
          });
          return;
        }
        // If already awaiting an active pending approval, return it instead of creating duplicates
        const existingPending = msg.approvalId
          ? getState().approvals.find((a) => a.id === msg.approvalId && a.status === 'pending')
          : undefined;
        if (existingPending) {
          res.status(202).json({ ok: true, requiresApproval: true, approvalId: existingPending.id });
          return;
        }
        const approval = approvalEngine.createApproval({
          title: `Send ${ch.name} message`,
          action: ch.type === 'email_imap_smtp' ? 'send_email' : 'send_message',
          target: ch.name,
          source: 'Omnichannel Inbox',
          agentName: 'Jarvis Inbox',
          level: 2,
          riskLevel: 'HIGH',
          preview: msg.body.slice(0, 240),
          payload: { messageId: msg.id, conversationId: conv.id, channelId: ch.id },
        });
        inboxStore.updateMessageStatus(msg.id, {
          sendStatus: 'awaiting_approval',
          approvalId: approval.id,
          lastSendError: null,
        });
        broadcast('approval:updated', { approvalId: approval.id, source: 'Omnichannel Inbox' });
        broadcast('inbox:updated', { entity: 'message', conversationId: conv.id });
        res.status(202).json({ ok: true, requiresApproval: true, approvalId: approval.id });
        return;
      }

      // Caller supplied an approvalId: strictly verify existence, ownership, approved status, and single-use
      const approval = getState().approvals.find((a) => a.id === providedApprovalId);
      if (!approval) {
        res.status(403).json({ ok: false, code: 'APPROVAL_NOT_FOUND', error: 'Approval record not found.' });
        return;
      }
      if (approval.source !== 'Omnichannel Inbox' || approval.payload?.messageId !== msg.id || approval.payload?.channelId !== ch.id) {
        res.status(403).json({ ok: false, code: 'APPROVAL_MISMATCH', error: 'Approval does not match this message or channel.' });
        return;
      }
      if (approval.status === 'pending') {
        res.status(403).json({ ok: false, code: 'APPROVAL_PENDING', error: 'Approval is still pending user decision.' });
        return;
      }
      if (approval.status !== 'approved') {
        res.status(403).json({ ok: false, code: 'APPROVAL_INVALID_STATUS', error: `Approval status "${approval.status}" cannot authorize sending.` });
        return;
      }
      if (msg.consumedApprovalIds?.includes(approval.id) || approval.executionStatus === 'completed' || approval.executionStatus === 'failed') {
        res.status(409).json({ ok: false, code: 'APPROVAL_ALREADY_CONSUMED', error: 'Approval has already been consumed and cannot be reused.' });
        return;
      }

      const dispatchRes = await executeInboxMessageDispatch({
        messageId: msg.id,
        approvalId: approval.id,
        requireApprovalConsumption: true,
      });
      res.status(dispatchRes.status).json({
        ok: dispatchRes.ok,
        error: dispatchRes.error,
        message: dispatchRes.message,
      });
      return;
    }

    // Local WebChat (non-external) dispatches locally without external network egress
    const dispatchRes = await executeInboxMessageDispatch({
      messageId: msg.id,
      requireApprovalConsumption: false,
    });
    res.status(dispatchRes.status).json({
      ok: dispatchRes.ok,
      error: dispatchRes.error,
      message: dispatchRes.message,
    });
  });

  app.post('/api/inbox/conversations/:id/ai', async (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const body = (req.body ?? {}) as { mode?: 'summarize' | 'draft_reply' | 'extract_tasks'; allowCloud?: boolean };
    const snap = inboxStore.getSnapshot();
    const conv = snap.conversations.find((c) => c.id === req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    const contact = snap.contacts.find((c) => c.id === conv.contactId) ?? null;
    const messages = snap.messages.filter((m) => m.conversationId === conv.id);
    const result = await analyzeConversationWithAi({
      state: getState(),
      mode: body.mode || 'summarize',
      contact,
      messages,
      allowCloud: Boolean(body.allowCloud && getState().routingConfig.cloudEnabled),
    });
    if (result.ok && body.mode === 'summarize') {
      inboxStore.updateConversation(conv.id, { aiSummary: result.text });
    }
    if (result.ok && body.mode === 'draft_reply') {
      // Strictly saved as an UNSENT draft
      inboxStore.addMessage({
        conversationId: conv.id,
        direction: 'outbound',
        authorName: 'Jarvis (Draft)',
        body: result.text,
        isDraft: true,
        sendStatus: 'draft',
      });
      broadcast('inbox:updated', { entity: 'message', conversationId: conv.id });
    }
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/inbox/conversations/:id/create-task', (req, res) => {
    if (!requireOwnerOrDesktop(req, res)) return;
    const snap = inboxStore.getSnapshot();
    const conv = snap.conversations.find((c) => c.id === req.params.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    const body = (req.body ?? {}) as { title?: string; description?: string; priority?: ProjectTaskPriority; projectId?: string };
    const out = productivityStore.createTask({
      projectId: body.projectId,
      title: body.title || `Follow up: ${conv.subject}`,
      description: body.description || conv.aiSummary || conv.lastMessagePreview,
      priority: body.priority || (conv.priority === 'urgent' ? 'urgent' : conv.priority === 'high' ? 'high' : 'medium'),
      source: 'inbox',
      sourceRef: conv.id,
      tags: ['inbox', conv.channelType],
    });
    if (!out.ok) {
      res.status(400).json({ error: out.error });
      return;
    }
    broadcast('productivity:updated', { entity: 'task', id: out.task.id });
    res.status(201).json({ ok: true, task: out.task });
  });

  return {
    productivityStore,
    contentStore,
    inboxStore,
    browserAgentRunner,
    browserAuthSigner,
    reminderScheduler,
    telegramPoller,
    onApprovalDecision: async (approval, decision) => {
      if (approval.source === 'Browser Agent') {
        const active = browserAgentRunner.getActiveRun();
        if (active && active.status === 'awaiting_approval' && active.pendingApprovalId === approval.id) {
          void browserAgentRunner
            .resumeAfterApproval(decision === 'approved' ? 'approved' : 'rejected', bridgeHub)
            .catch(() => {});
        }
      }
      if (approval.source === 'Omnichannel Inbox' && decision !== 'approved') {
        const msgId = typeof approval.payload?.messageId === 'string' ? approval.payload.messageId : '';
        if (msgId) {
          const msg = inboxStore.getMessageById(msgId);
          if (msg && msg.sendStatus === 'awaiting_approval') {
            inboxStore.updateMessageStatus(msg.id, {
              sendStatus: 'draft',
              lastSendError: `Approval ${decision} by user.`,
            });
            broadcast('inbox:updated', { entity: 'message', conversationId: msg.conversationId });
          }
        }
      }
    },
    onEmergencyStopEngaged: (reason) => {
      bridgeHub.abortAll(reason || 'Emergency stop engaged.');
      browserAgentRunner.cancel(reason || 'Emergency stop engaged.');
    },
    issueRecoveryGrant: (actor) => browserAuthSigner.issueRecoveryGrant({ actor }),
    shutdown: () => {
      bridgeHub.abortAll('Server shutting down.');
      browserAgentRunner.cancel('Server shutting down.');
      reminderScheduler.stop();
      telegramPoller.stop();
    },
  };
}
