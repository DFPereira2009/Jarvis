import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
import { promisify } from 'node:util';
import type {
  OptimizerActionId,
  PrinterWriteCommand,
} from '../../src/shared/types';
import type { AutomationExecutionEngine } from '../automations/engine';
import type { KnowledgeGraphStore } from '../memory/graph';
import { formatRetrievedMemoryForPrompt, retrieveHybridMemories } from '../memory/retrieval';
import { runOptimizerAction } from '../optimizer';
import type { PrinterManager } from '../printers/manager';
import type { ResearchAgentService } from '../research/agent';
import { inferSearchFreshness } from '../research/decision';
import type { ApprovalExecutionEngine } from '../security/approvals';
import type { ExecutionControlManager } from '../security/execution-control';
import { DATA_DIR, getRealSystemMetrics, type LocalStore } from '../store';
import { getDiskSpaceInfo } from '../system/environment';
import { analyzeKeywordUsage, runDeterministicSeoAudit } from '../content/seo-auditor';
import { buildDeterministicProductivityDigest } from '../productivity/productivity-ai';
import type { ProductivityStore } from '../productivity/productivity-store';
import type { InboxStore } from '../inbox/inbox-store';
import type { ToolExecutionRunner, ToolHandlerResult } from './tool-runner';

const execFileAsync = promisify(execFile);

const ALLOWED_OPTIMIZER_ACTIONS = new Set<OptimizerActionId>([
  'unload_idle_vram',
  'clean_temp_backups',
  'pause_background_routines',
  'trim_runtime_memory',
  'flush_dns',
]);

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal, label: string): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      new Error(typeof signal.reason === 'string' ? signal.reason : `${label} aborted.`)
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        new Error(typeof signal.reason === 'string' ? signal.reason : `${label} aborted.`)
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function isOptimizerActionId(value: unknown): value is OptimizerActionId {
  return typeof value === 'string' && ALLOWED_OPTIMIZER_ACTIONS.has(value as OptimizerActionId);
}

export interface RegisterCanonicalToolsOptions {
  store: LocalStore;
  executionControl: ExecutionControlManager;
  toolRunner: ToolExecutionRunner;
  approvalEngine: ApprovalExecutionEngine;
  automationEngine: AutomationExecutionEngine;
  printerManager: PrinterManager;
  knowledgeGraph: KnowledgeGraphStore;
  researchAgent: ResearchAgentService;
  getProductivityStore?: () => ProductivityStore | null;
  getInboxStore?: () => InboxStore | null;
}

/**
 * Registers all canonical, real local tool handlers once with full parity across:
 *   - ToolExecutionRunner (orchestrated agents)
 *   - ApprovalExecutionEngine (approved L2/HIGH actions)
 *   - AutomationExecutionEngine (manual controlled workflows)
 *
 * External unimplemented integrations (`send_email`, `send_message`, `install_software`,
 * `bulk_delete`, `financial_transaction`, `update_config`) intentionally have NO fake executor.
 */
export function registerCanonicalToolHandlers(opts: RegisterCanonicalToolsOptions): void {
  const {
    store,
    executionControl,
    toolRunner,
    approvalEngine,
    automationEngine,
    printerManager,
    knowledgeGraph,
    researchAgent,
    getProductivityStore,
    getInboxStore,
  } = opts;

  const readSystemSnapshot = (): ToolHandlerResult => {
    const state = store.getState();
    const metrics = getRealSystemMetrics(state);
    const disk = getDiskSpaceInfo(DATA_DIR);
    const mem = process.memoryUsage();
    const data = {
      hostname: os.hostname(),
      platform: `${os.platform()} ${os.release()}`,
      arch: os.arch(),
      nodeVersion: process.version,
      uptimeSec: Math.round(os.uptime()),
      cpuCores: metrics.cpuCores,
      cpuUsagePct: metrics.cpuUsagePct,
      ramUsedGb: metrics.ramUsedGb,
      ramTotalGb: metrics.ramTotalGb,
      ramUsagePct: metrics.ramUsagePct,
      runtimeRssMb: Math.round(mem.rss / (1024 * 1024)),
      disk: disk.available
        ? {
            usedGb: disk.usedGb,
            totalGb: disk.totalGb,
            freeGb: disk.freeGb,
            usagePct: disk.usagePct,
          }
        : { available: false },
      gpu: metrics.targetHardware.gpu,
      vramAllocatedGb: metrics.targetHardware.vramAllocatedGb,
      vramTotalGb: metrics.targetHardware.vramTotalGb,
    };
    const diskSummary = disk.available
      ? `Disk ${disk.usedGb}/${disk.totalGb} GB (${disk.usagePct}%)`
      : 'Disk info unavailable';
    return {
      ok: true,
      outputData: data,
      output: `Host ${data.hostname} (${data.platform}, ${data.arch}): CPU ${data.cpuUsagePct}% (${data.cpuCores} cores), RAM ${data.ramUsedGb}/${data.ramTotalGb} GB (${data.ramUsagePct}%), ${diskSummary}, RSS ${data.runtimeRssMb} MB, Target GPU ${data.gpu} (${data.vramAllocatedGb}/${data.vramTotalGb} GB VRAM).`,
    };
  };

  const readSystemMetrics = (): ToolHandlerResult => {
    const metrics = getRealSystemMetrics(store.getState());
    const load = os.loadavg().map((n) => Number(n.toFixed(2)));
    const activeOps = executionControl.listActiveOperations().length;
    const data = {
      cpuUsagePct: metrics.cpuUsagePct,
      cpuCores: metrics.cpuCores,
      ramUsedGb: metrics.ramUsedGb,
      ramTotalGb: metrics.ramTotalGb,
      ramUsagePct: metrics.ramUsagePct,
      vramAllocatedGb: metrics.targetHardware.vramAllocatedGb,
      vramTotalGb: metrics.targetHardware.vramTotalGb,
      loadAvg: load,
      activeOperations: activeOps,
      uptimeSec: metrics.uptimeSec,
      timestamp: metrics.timestamp,
    };
    return {
      ok: true,
      outputData: data,
      output: `Telemetry (${metrics.hostname}): CPU ${metrics.cpuUsagePct}%, RAM ${metrics.ramUsedGb}/${metrics.ramTotalGb} GB (${metrics.ramUsagePct}%), VRAM ${metrics.targetHardware.vramAllocatedGb}/${metrics.targetHardware.vramTotalGb} GB, Load [${load.join(', ')}], Active ops ${activeOps}.`,
    };
  };

  const executeOptimizeAction = async (
    actionId: unknown,
    signal: AbortSignal
  ): Promise<ToolHandlerResult> => {
    if (!isOptimizerActionId(actionId)) {
      return {
        ok: false,
        errorCode: 'INVALID_OPTIMIZER_ACTION',
        output: '',
        error: 'Invalid or missing optimizer actionId.',
      };
    }

    if (actionId === 'flush_dns') {
      if (process.platform !== 'win32') {
        return {
          ok: false,
          unsupported: true,
          errorCode: 'UNSUPPORTED_PLATFORM',
          output: '',
          error: 'Windows DNS resolver flush (ipconfig /flushdns) is only supported on Windows hosts.',
        };
      }
      const { stdout } = await execFileAsync('ipconfig', ['/flushdns'], {
        timeout: 8_000,
        signal,
      });
      const summary = stdout.trim() || 'Flushed Windows DNS resolver cache.';
      store.addAudit('System Optimizer', 'optimizer:flush_dns', 2, 'allowed', summary);
      return {
        ok: true,
        outputData: { actionId, summary },
        output: summary,
      };
    }

    const res = await runOptimizerAction(actionId, store);
    return {
      ok: res.ok,
      outputData: { actionId, status: res.status, summary: res.summary },
      output: res.summary,
      ...(res.ok ? {} : { errorCode: 'OPTIMIZER_FAILED', error: res.summary }),
    };
  };

  const executePrinterCommand = async (
    printerId: unknown,
    command: unknown,
    emergencyStopOverride?: boolean
  ): Promise<ToolHandlerResult> => {
    if (typeof printerId !== 'string' || !printerId.trim() || !command || typeof command !== 'object') {
      return {
        ok: false,
        errorCode: 'INVALID_PRINTER_COMMAND',
        output: '',
        error: 'Missing printerId or structured command object.',
      };
    }
    const res = await printerManager.executeCommand(
      printerId.trim(),
      command as PrinterWriteCommand,
      true,
      { emergencyStop: emergencyStopOverride ?? executionControl.isLocked() }
    );
    if (!res) {
      return {
        ok: false,
        errorCode: 'PRINTER_NOT_FOUND',
        output: '',
        error: `Printer "${printerId.trim()}" was not found.`,
      };
    }
    if (!res.allowed) {
      if (res.code === 'UNSUPPORTED_CAPABILITY') {
        return {
          ok: false,
          unsupported: true,
          errorCode: res.code,
          output: '',
          error: res.reason,
        };
      }
      if (res.code === 'UPSTREAM_ERROR') {
        // Transport/upstream error after dispatch may have changed physical printer state
        return {
          ok: false,
          uncertain: true,
          errorCode: res.code,
          output: '',
          error: `${res.reason} Physical printer command outcome is uncertain; verify printer state before retrying.`,
        };
      }
      return {
        ok: false,
        errorCode: res.code,
        output: '',
        error: res.reason,
      };
    }
    return {
      ok: true,
      outputData: { printerId: printerId.trim(), code: res.code, reason: res.reason },
      output: res.reason,
    };
  };

  const executeCreateTask = (args: Record<string, unknown>, category: string) => {
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 200) : '';
    if (!title) {
      return { ok: false, errorCode: 'INVALID_TOOL_ARGS', output: '', error: 'Task title is required.' };
    }
    const priority: 'high' | 'medium' | 'low' =
      args.priority === 'high' || args.priority === 'medium' || args.priority === 'low'
        ? args.priority
        : 'medium';
    const item = {
      id: `task-${crypto.randomUUID().slice(0, 8)}`,
      title,
      priority,
      completed: false,
      category: typeof args.category === 'string' && args.category.trim() ? args.category.trim().slice(0, 60) : category,
      ...(typeof args.dueAt === 'string' && args.dueAt.trim() ? { dueAt: args.dueAt.trim().slice(0, 64) } : {}),
      syncedToAndroid: true,
      createdAt: new Date().toISOString(),
    };
    store.update((draft) => {
      draft.tasks.unshift(item);
    });
    return {
      ok: true,
      outputData: item,
      output: `Created task "${item.title}" (${item.id}).`,
    };
  };

  const executeCreateNote = (args: Record<string, unknown>) => {
    const content = typeof args.content === 'string' && args.content.trim() ? args.content.trim().slice(0, 10_000) : '';
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 160) : content.slice(0, 42);
    if (!title || !content) {
      return { ok: false, errorCode: 'INVALID_TOOL_ARGS', output: '', error: 'Title and content are required.' };
    }
    const note = {
      id: `note-${crypto.randomUUID().slice(0, 8)}`,
      title,
      content,
      updatedAt: new Date().toISOString(),
    };
    store.update((draft) => {
      draft.notes.unshift(note);
    });
    return {
      ok: true,
      outputData: note,
      output: `Saved note "${note.title}" (${note.id}).`,
    };
  };

  const executeMemorySave = (args: Record<string, unknown>, sourceTag: string): ToolHandlerResult => {
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    const description = typeof args.description === 'string' ? args.description.trim() : '';
    if (!name || !description) {
      return { ok: false, errorCode: 'INVALID_TOOL_ARGS', output: '', error: 'name and description are required.' };
    }
    if (args.privacy === 'sensitive') {
      return {
        ok: false,
        errorCode: 'SENSITIVE_PRIVACY_BLOCKED',
        output: '',
        error: 'Sensitive secrets cannot be persisted via autonomous memory_save.',
      };
    }
    const allowedKinds = new Set(['semantic', 'working', 'project', 'preference', 'episodic']);
    const memoryKind =
      typeof args.memoryKind === 'string' && allowedKinds.has(args.memoryKind)
        ? (args.memoryKind as 'semantic' | 'working' | 'project' | 'preference' | 'episodic')
        : 'project';
    const tags = Array.isArray(args.tags)
      ? args.tags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim())).map((t) => t.trim())
      : ['agent-saved'];
    const node = knowledgeGraph.createNode({
      entityType: 'fact',
      memoryKind,
      name,
      description,
      projectKey: typeof args.projectKey === 'string' && args.projectKey.trim() ? args.projectKey.trim() : 'jarvis-orchestrator',
      privacy: 'project',
      status: 'confirmed',
      confidence: 0.85,
      sources: [sourceTag],
      tags,
    });
    return {
      ok: true,
      outputData: { id: node.id, name: node.name, projectKey: node.projectKey },
      output: `Saved project memory node "${node.name}" (${node.id}).`,
    };
  };

  // --- ToolExecutionRunner handlers ---
  toolRunner.registerHandler('read_system', async () => readSystemSnapshot());
  toolRunner.registerHandler('read_system_metrics', async () => readSystemMetrics());

  toolRunner.registerHandler('retrieve_memory', async ({ args, agent }) => {
    const query = String(args.query || '');
    const limit = Number(args.limit || 5);
    const projectKey = typeof args.projectKey === 'string' ? args.projectKey : undefined;
    const hits = retrieveHybridMemories(knowledgeGraph, {
      query,
      agentId: agent.id,
      projectKey,
      limit,
      maxHops: 2,
    });
    if (hits.length === 0) {
      return {
        ok: true,
        outputData: { count: 0, hits: [] },
        output: 'No scoped memory entries matched this query.',
      };
    }
    const hasExternal = hits.some((h) => h.node.privacy === 'external');
    return {
      ok: true,
      untrusted: hasExternal,
      sourceRef: 'knowledge-graph',
      outputData: {
        count: hits.length,
        hits: hits.map((h) => ({ id: h.node.id, name: h.node.name, privacy: h.node.privacy, score: h.score })),
      },
      output: formatRetrievedMemoryForPrompt(hits),
    };
  });

  toolRunner.registerHandler('printer_telemetry', async ({ args }) => {
    const snaps = printerManager.getSnapshots();
    const printerId = typeof args.printerId === 'string' ? args.printerId.trim() : undefined;
    const target = printerId ? snaps.filter((s) => s.profile.id === printerId) : snaps;
    if (printerId && target.length === 0) {
      return {
        ok: false,
        errorCode: 'PRINTER_NOT_FOUND',
        output: '',
        error: `Printer "${printerId}" is not paired.`,
      };
    }
    if (target.length === 0) {
      return {
        ok: true,
        outputData: { count: 0, printers: [] },
        output: 'No matching 3D printers are currently paired.',
      };
    }
    const summaryData = target.map((s) => ({
      id: s.profile.id,
      name: s.profile.name,
      provider: s.profile.provider,
      connectionState: s.telemetry.connectionState,
      jobState: s.telemetry.jobState,
      nozzleTempC: s.telemetry.nozzleTempC,
      bedTempC: s.telemetry.bedTempC,
      progressPct: s.telemetry.progressPct,
    }));
    const lines = summaryData.map(
      (s) =>
        `${s.name} (${s.provider}): connection=${s.connectionState}, job=${s.jobState}, nozzle=${s.nozzleTempC ?? 'n/a'}°C, bed=${s.bedTempC ?? 'n/a'}°C`
    );
    return {
      ok: true,
      outputData: { count: summaryData.length, printers: summaryData },
      output: lines.join('\n'),
    };
  });

  toolRunner.registerHandler('printer_command', async ({ args }) => {
    return executePrinterCommand(args.printerId, args.command);
  });

  toolRunner.registerHandler('printer_emergency_stop', async ({ args }) => {
    return executePrinterCommand(args.printerId, { type: 'emergency_stop' });
  });

  toolRunner.registerHandler('web_research', async ({ args, signal }) => {
    const query = String(args.query || '');
    const maxSources = Number(args.maxSources || 3);
    const freshness = inferSearchFreshness(query);
    const report = await raceWithAbort(
      researchAgent.runResearch(query, {
        forceWeb: true,
        maxSources,
        fetchPages: true,
        searchOptions: freshness ? { freshness } : undefined,
        signal,
      }),
      signal,
      'web_research'
    );
    const lines = report.sources.map((s) => {
      const datePart = s.publishedAt ? `, ${s.publishedAt.slice(0, 10)}` : '';
      const highlightPart = s.highlights && s.highlights.length > 0 ? ` — ${s.highlights.slice(0, 2).join(' | ')}` : '';
      return `[${s.title}](${s.url}) (${s.qualityTier}${datePart}): ${s.excerpt.slice(0, 240)}${highlightPart}`;
    });
    const failedEmpty = report.sources.length === 0 && report.unverified.length > 0;
    return {
      ok: !failedEmpty,
      error: failedEmpty ? report.unverified.join(' | ') : undefined,
      untrusted: true,
      sourceRef: report.providersUsed.join(', ') || 'public-web',
      outputData: {
        reportId: report.id,
        sourceCount: report.sources.length,
        providersUsed: report.providersUsed,
        summary: report.summary,
        errors: report.unverified,
      },
      output: [
        report.summary,
        ...lines,
        ...(failedEmpty ? [`Errors: ${report.unverified.join(' | ')}`] : []),
      ]
        .filter(Boolean)
        .join('\n')
        .trim(),
    };
  });

  toolRunner.registerHandler('notify_local', async ({ args }) => {
    const title = String(args.title || 'Jarvis Notice');
    const message = String(args.message || '');
    const id = `notif-${crypto.randomUUID().slice(0, 8)}`;
    store.addAudit('Orchestrator', 'notify_local', 1, 'allowed', `${title}: ${message}`);
    return {
      ok: true,
      outputData: { id, title, message },
      output: `Logged local notification "${title}".`,
    };
  });

  toolRunner.registerHandler('create_task', async ({ args }) =>
    executeCreateTask(args, 'Orchestrator')
  );
  toolRunner.registerHandler('create_note', async ({ args }) => executeCreateNote(args));
  toolRunner.registerHandler('create_document', async ({ args }) => executeCreateNote(args));
  toolRunner.registerHandler('memory_save', async ({ args, agent }) =>
    executeMemorySave(args, `agent:${agent.id}`)
  );
  toolRunner.registerHandler('system_optimize', async ({ args, signal }) =>
    executeOptimizeAction(args.actionId, signal)
  );

  toolRunner.registerHandler('search_workspace', async ({ args }) => {
    const pStore = getProductivityStore?.() ?? null;
    if (!pStore) {
      return {
        ok: false,
        unsupported: true,
        errorCode: 'STORE_UNAVAILABLE',
        output: '',
        error: 'Productivity workspace store is not initialized in this runtime.',
      };
    }
    const query = typeof args.query === 'string' ? args.query.trim().slice(0, 200) : '';
    const hits = pStore.searchAll(query);
    return {
      ok: true,
      outputData: {
        query,
        documentsCount: hits.documents.length,
        tasksCount: hits.tasks.length,
        eventsCount: hits.events.length,
        documents: hits.documents.slice(0, 8).map((d) => ({ id: d.id, title: d.title, tags: d.tags })),
        tasks: hits.tasks.slice(0, 10).map((t) => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, dueDate: t.dueDate })),
        events: hits.events.slice(0, 8).map((e) => ({ id: e.id, title: e.title, startAt: e.startAt, endAt: e.endAt })),
      },
      output: `Workspace matches for "${query}": ${hits.documents.length} document(s), ${hits.tasks.length} task(s), ${hits.events.length} event(s).`,
    };
  });

  toolRunner.registerHandler('productivity_overview', async () => {
    const pStore = getProductivityStore?.() ?? null;
    if (!pStore) {
      return {
        ok: false,
        unsupported: true,
        errorCode: 'STORE_UNAVAILABLE',
        output: '',
        error: 'Productivity workspace store is not initialized in this runtime.',
      };
    }
    const snap = pStore.getSnapshot();
    const digest = buildDeterministicProductivityDigest({
      tasks: snap.tasks,
      events: snap.events,
      documents: snap.documents,
    });
    return {
      ok: true,
      outputData: {
        documentsCount: snap.documents.length,
        projectsCount: snap.projects.length,
        tasksCount: snap.tasks.length,
        eventsCount: snap.events.length,
        ...digest,
      },
      output: `Productivity: ${snap.documents.length} doc(s), ${digest.overdueCount} overdue task(s), ${digest.highPriorityOpen.length} high-priority open, ${digest.upcomingEventsCount} event(s) next 7d, ${digest.conflictsCount} conflict(s). ${digest.suggestedFocus}`,
    };
  });

  toolRunner.registerHandler('inbox_overview', async ({ args }) => {
    const iStore = getInboxStore?.() ?? null;
    if (!iStore) {
      return {
        ok: false,
        unsupported: true,
        errorCode: 'STORE_UNAVAILABLE',
        output: '',
        error: 'Unified Inbox store is not initialized in this runtime.',
      };
    }
    const limit = Math.max(1, Math.min(20, Math.floor(Number(args.limit) || 10)));
    const snap = iStore.getSnapshot();
    const attention = snap.conversations.filter((c) => c.needsAttention || c.unreadCount > 0).slice(0, limit);
    return {
      ok: true,
      outputData: {
        channels: snap.channels.map((c) => ({ id: c.id, name: c.name, type: c.type, status: c.status, enabled: c.enabled })),
        totalConversations: snap.conversations.length,
        attentionCount: snap.conversations.filter((c) => c.needsAttention || c.unreadCount > 0).length,
        conversations: attention.map((c) => ({
          id: c.id,
          subject: c.subject,
          channelType: c.channelType,
          priority: c.priority,
          status: c.status,
          unreadCount: c.unreadCount,
        })),
      },
      output: `Inbox: ${snap.channels.filter((c) => c.status === 'ready').length}/${snap.channels.length} channel(s) ready, ${snap.conversations.length} conversation(s), ${attention.length} needing attention.`,
    };
  });

  toolRunner.registerHandler('seo_audit_html', async ({ args }) => {
    const html = typeof args.html === 'string' ? args.html : '';
    if (!html.trim()) {
      return { ok: false, errorCode: 'INVALID_TOOL_ARGS', output: '', error: 'html string is required for seo_audit_html.' };
    }
    const url = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : 'https://local-draft.invalid/';
    const report = runDeterministicSeoAudit({ url, html: html.slice(0, 500_000) });
    const keywords = Array.isArray(args.keywords)
      ? args.keywords.filter((k): k is string => typeof k === 'string' && Boolean(k.trim())).slice(0, 20)
      : [];
    const keywordAnalysis = keywords.length > 0 ? analyzeKeywordUsage({ url, html: html.slice(0, 500_000), keywords }) : null;
    return {
      ok: true,
      outputData: {
        observableScore: report.observableScore,
        findingsCount: report.findings.length,
        metrics: report.metrics,
        findings: report.findings.slice(0, 12),
        ...(keywordAnalysis ? { keywordAnalysis } : {}),
      },
      output: `Offline SEO audit score: ${report.observableScore}/100 (${report.findings.length} finding(s), ${report.metrics.wordCount} word(s)).`,
    };
  });

  toolRunner.registerHandler('run_automation', async ({ args, principal, agent }) => {
    const workflowId = String(args.workflowId || '');
    const action = args.action === 'cancel' ? 'cancel' : 'start';
    if (action === 'cancel') {
      const cancelled = automationEngine.cancelWorkflow(workflowId);
      return {
        ok: true,
        outputData: { workflowId, action: 'cancel', cancelled },
        output: cancelled
          ? `Cancelled active automation "${workflowId}".`
          : `Automation "${workflowId}" was not running.`,
      };
    }
    const result = await automationEngine.runWorkflow(workflowId, principal);
    const label = result.log?.workflowName ?? workflowId;
    if (result.status === 'unsupported') {
      return {
        ok: false,
        unsupported: true,
        errorCode: 'AUTOMATION_UNSUPPORTED',
        output: '',
        error: `Automation "${label}" is unsupported: ${result.summary}`,
      };
    }
    return {
      ok: result.status === 'completed' || result.status === 'paused-approval',
      outputData: {
        workflowId,
        status: result.status,
        summary: result.summary,
        approvalId: result.approvalId,
      },
      output: `Automation "${label}" -> ${result.status}: ${result.summary}`,
      error:
        result.status === 'error' || result.status === 'blocked' || result.status === 'cancelled'
          ? `${agent.name}: ${result.summary}`
          : undefined,
    };
  });

  // --- ApprovalExecutionEngine parity executors ---
  approvalEngine.registerExecutor('create_task', async ({ approval }) => {
    const payload = approval.payload ?? {};
    const title =
      typeof payload.title === 'string' && payload.title.trim()
        ? payload.title.trim()
        : approval.title;
    const res = executeCreateTask({ ...payload, title }, 'Approved');
    return {
      ok: res.ok,
      status: res.ok ? 'completed' : 'failed',
      result: res.ok ? res.output : undefined,
      error: res.ok ? undefined : res.error,
    };
  });

  const approvalNoteExecutor = async ({ approval }: Parameters<Parameters<ApprovalExecutionEngine['registerExecutor']>[1]>[0]) => {
    const payload = approval.payload ?? {};
    const content =
      typeof payload.content === 'string' && payload.content.trim()
        ? payload.content.trim()
        : approval.preview;
    const title =
      typeof payload.title === 'string' && payload.title.trim()
        ? payload.title.trim()
        : content.slice(0, 42);
    const res = executeCreateNote({ title, content });
    return {
      ok: res.ok,
      status: res.ok ? ('completed' as const) : ('failed' as const),
      result: res.ok ? res.output : undefined,
      error: res.ok ? undefined : res.error,
    };
  };
  approvalEngine.registerExecutor('create_note', approvalNoteExecutor);
  approvalEngine.registerExecutor('create_document', approvalNoteExecutor);

  approvalEngine.registerExecutor('memory_save', async ({ approval }) => {
    const payload = approval.payload ?? {};
    const res = executeMemorySave(payload, `approval:${approval.id}`);
    return {
      ok: res.ok,
      status: res.ok ? 'completed' : 'failed',
      result: res.ok ? res.output : undefined,
      error: res.ok ? undefined : res.error,
    };
  });

  approvalEngine.registerExecutor('system_optimize', async ({ approval, signal }) => {
    const res = await executeOptimizeAction(approval.payload?.actionId, signal);
    return {
      ok: res.ok,
      status: res.ok ? 'completed' : res.unsupported ? 'unsupported' : 'failed',
      result: res.ok ? res.output : undefined,
      error: res.ok ? undefined : res.error,
    };
  });

  approvalEngine.registerExecutor('printer_command', async ({ approval }) => {
    const res = await executePrinterCommand(approval.payload?.printerId, approval.payload?.command);
    return {
      ok: res.ok,
      status: res.ok ? 'completed' : res.unsupported ? 'unsupported' : 'failed',
      result: res.ok ? res.output : undefined,
      error: res.ok ? undefined : res.error,
      uncertain: Boolean(res.uncertain),
    };
  });

  approvalEngine.registerExecutor('printer_emergency_stop', async ({ approval }) => {
    const res = await executePrinterCommand(approval.payload?.printerId, { type: 'emergency_stop' });
    return {
      ok: res.ok,
      status: res.ok ? 'completed' : res.unsupported ? 'unsupported' : 'failed',
      result: res.ok ? res.output : undefined,
      error: res.ok ? undefined : res.error,
      uncertain: Boolean(res.uncertain),
    };
  });

  approvalEngine.registerExecutor('run_automation', async ({ approval, principal }) => {
    const workflowId = typeof approval.payload?.workflowId === 'string' ? approval.payload.workflowId : '';
    if (!workflowId) {
      return { ok: false, status: 'failed', error: 'Missing workflowId in approval payload.' };
    }
    const action = approval.payload?.action === 'cancel' ? 'cancel' : 'start';
    if (action === 'cancel') {
      const cancelled = automationEngine.cancelWorkflow(workflowId);
      return {
        ok: true,
        status: 'completed',
        result: cancelled
          ? `Cancelled active automation "${workflowId}".`
          : `Automation "${workflowId}" was not running.`,
      };
    }
    const result = await automationEngine.runWorkflow(workflowId, principal);
    return {
      ok: result.status === 'completed' || result.status === 'paused-approval',
      status:
        result.status === 'completed' || result.status === 'paused-approval'
          ? 'completed'
          : result.status === 'unsupported'
            ? 'unsupported'
            : result.status === 'cancelled'
              ? 'cancelled'
              : 'failed',
      result: result.ok ? result.summary : undefined,
      error: result.ok ? undefined : result.summary,
    };
  });

  // --- AutomationExecutionEngine parity handlers ---
  automationEngine.registerHandler('read_system_metrics', async () => {
    const res = readSystemMetrics();
    return { ok: res.ok, detail: res.output };
  });

  automationEngine.registerHandler('retrieve_memory', async ({ node }) => {
    const hits = retrieveHybridMemories(knowledgeGraph, {
      query: `${node.label} ${node.detail}`,
      agentId: 'agent-main',
      limit: 4,
      maxHops: 1,
    });
    return { ok: true, detail: `Retrieved ${hits.length} scoped memory node(s).` };
  });

  automationEngine.registerHandler('web_research', async ({ node, signal }) => {
    const autoQuery = node.detail || node.label;
    const freshness = inferSearchFreshness(autoQuery);
    const report = await raceWithAbort(
      researchAgent.runResearch(autoQuery, {
        maxSources: 2,
        fetchPages: true,
        searchOptions: freshness ? { freshness } : undefined,
        signal,
      }),
      signal,
      'automation:web_research'
    );
    const failedEmpty = report.sources.length === 0 && report.unverified.length > 0;
    return {
      ok: !failedEmpty,
      detail: failedEmpty
        ? `Web research returned 0 source(s): ${report.unverified[0]}`
        : `Retrieved ${report.sources.length} public web source(s) (${report.providersUsed.join(', ') || 'none'}).`,
    };
  });

  automationEngine.registerHandler('create_task', async ({ workflow, node }) => {
    const res = executeCreateTask({ title: `${workflow.name}: ${node.label}`.slice(0, 140) }, 'Automation');
    return { ok: res.ok, detail: res.ok ? res.output : res.error || 'Failed to create task.' };
  });

  const autoNoteHandler = async ({ workflow, node }: { workflow: { name: string }; node: { label: string; detail: string } }) => {
    const res = executeCreateNote({
      title: `${workflow.name}: ${node.label}`.slice(0, 80),
      content: node.detail || node.label,
    });
    return { ok: res.ok, detail: res.ok ? res.output : res.error || 'Failed to save note.' };
  };
  automationEngine.registerHandler('create_note', autoNoteHandler);
  automationEngine.registerHandler('create_document', autoNoteHandler);

  automationEngine.registerHandler('memory_save', async ({ workflow, node }) => {
    const res = executeMemorySave(
      {
        name: `${workflow.name}: ${node.label}`.slice(0, 120),
        description: node.detail || node.label,
      },
      `automation:${workflow.id}`
    );
    return { ok: res.ok, detail: res.ok ? res.output : res.error || 'Failed to save memory.' };
  });

  automationEngine.registerHandler('notify_local', async ({ workflow, node }) => {
    store.addAudit('Automation', `notify:${workflow.id}`, 1, 'allowed', `${node.label}: ${node.detail.slice(0, 120)}`);
    return { ok: true, detail: `Logged local notification "${node.label}".` };
  });

  automationEngine.registerHandler('printer_telemetry', async () => {
    const snaps = printerManager.getSnapshots();
    return { ok: true, detail: `Read telemetry for ${snaps.length} configured printer(s).` };
  });

  automationEngine.registerHandler('system_optimize', async ({ node, signal }) => {
    const text = `${node.label} ${node.detail}`.toLowerCase();
    const actionId: OptimizerActionId = text.includes('vram')
      ? 'unload_idle_vram'
      : text.includes('backup') || text.includes('temp')
        ? 'clean_temp_backups'
        : text.includes('pause') || text.includes('routine')
          ? 'pause_background_routines'
          : text.includes('dns')
            ? 'flush_dns'
            : 'trim_runtime_memory';
    const res = await executeOptimizeAction(actionId, signal);
    return {
      ok: res.ok,
      unsupported: res.unsupported,
      detail: res.ok ? res.output : res.error || res.output || 'Optimization failed.',
    };
  });
}
