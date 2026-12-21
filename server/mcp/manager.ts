import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import type {
  McpDiscoveredTool,
  McpServerHealth,
  McpServerStatus,
  McpServerTransport,
  PermissionLevel,
  RiskLevel,
} from '../../src/shared/types';
import type { SecretStore } from '../config/secret-store';
import type { MemoryDatabase } from '../memory/db';
import { isPrivateOrReservedIp } from '../research/security';
import type { ExecutionControlManager } from '../security/execution-control';
import {
  registerMcpToolDeclaration,
  unregisterMcpServerTools,
} from '../security/permissions';
import type { LocalStore } from '../store';
import type { ToolExecutionRunner, ToolHandlerResult } from '../orchestrator/tool-runner';

const ALLOWED_STDIO_BINARIES = new Set(['node', 'npx', 'python', 'python3', 'uvx']);
const SAFE_ENV_BASE_KEYS = ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'LANG'];
const HIGH_RISK_TOOL_NAME_RE =
  /\b(delete|remove|rm|purge|drop|destroy|truncate|exec|shell|bash|powershell|cmd|spawn|eval|install|uninstall|sudo|admin|chmod|chown|payment|pay|purchase|transfer|bank|charge|send_email|send_sms|send_message|shutdown|reboot|format)\b/i;
const MUTATING_TOOL_NAME_RE =
  /\b(create|write|update|edit|patch|set|put|post|append|save|upsert|modify|start|stop|restart|cancel)\b/i;

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mcpSecretKey(serverId: string): string {
  return `mcp:${serverId}:bearerToken`;
}

function sanitizeToolSegment(name: string): string {
  return name.trim().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60);
}

export function validateMcpHttpEndpoint(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl ?? '').trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid MCP HTTP endpoint URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'MCP endpoint must use http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Embedded credentials in MCP endpoint URL are forbidden.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === '0.0.0.0' || host === 'metadata.google.internal' || host === '169.254.169.254') {
    return { ok: false, error: `MCP host "${host}" is blocked for security reasons.` };
  }
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (!isLoopback && isPrivateOrReservedIp(host)) {
    return {
      ok: false,
      error: `Private/reserved IP "${host}" is blocked for HTTP MCP endpoints (use loopback for local servers or HTTPS public hosts).`,
    };
  }
  return { ok: true, url: parsed.toString() };
}

export function validateMcpStdioCommand(
  command: string,
  args: string[]
): { ok: true; command: string; args: string[] } | { ok: false; error: string } {
  const cleanCmd = command.trim();
  if (!cleanCmd || /[;&|`$<>]/.test(cleanCmd)) {
    return { ok: false, error: 'MCP stdio command contains invalid shell characters.' };
  }
  const base = path.basename(cleanCmd).toLowerCase().replace(/\.exe$/i, '');
  if (!ALLOWED_STDIO_BINARIES.has(base)) {
    return {
      ok: false,
      error: `MCP stdio command "${base}" is not in the allowlist (${Array.from(ALLOWED_STDIO_BINARIES).join(', ')}).`,
    };
  }
  for (const arg of args) {
    if (arg.includes('\0') || arg.length > 200) {
      return { ok: false, error: 'Invalid argument passed to MCP stdio server.' };
    }
  }
  return { ok: true, command: cleanCmd, args: [...args] };
}

interface RawMcpToolDescriptor {
  name?: unknown;
  description?: unknown;
  inputSchema?: unknown;
  annotations?: unknown;
}

function classifyMcpToolRisk(raw: RawMcpToolDescriptor, toolName: string): {
  riskLevel: RiskLevel;
  requiredLevel: PermissionLevel;
  idempotent: boolean;
} {
  const desc = typeof raw.description === 'string' ? raw.description : '';
  const combined = `${toolName} ${desc}`;
  const annotations =
    raw.annotations && typeof raw.annotations === 'object' && !Array.isArray(raw.annotations)
      ? (raw.annotations as Record<string, unknown>)
      : {};

  if (annotations.destructiveHint === true || HIGH_RISK_TOOL_NAME_RE.test(combined)) {
    return { riskLevel: 'HIGH', requiredLevel: 3, idempotent: false };
  }
  if (annotations.readOnlyHint === true) {
    return { riskLevel: 'READ_ONLY', requiredLevel: 0, idempotent: true };
  }
  if (MUTATING_TOOL_NAME_RE.test(toolName)) {
    return {
      riskLevel: 'MEDIUM',
      requiredLevel: 2,
      idempotent: Boolean(annotations.idempotentHint === true),
    };
  }
  return {
    riskLevel: 'LOW',
    requiredLevel: 1,
    idempotent: Boolean(annotations.idempotentHint === true),
  };
}

function extractMcpAllowedArgKeys(inputSchema: unknown): {
  allowedArgKeys: string[];
  summary: string;
} {
  if (!inputSchema || typeof inputSchema !== 'object' || Array.isArray(inputSchema)) {
    return { allowedArgKeys: [], summary: '{} (no declared schema properties)' };
  }
  const schema = inputSchema as Record<string, unknown>;
  const props =
    schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : {};
  const keys = Object.keys(props)
    .filter((k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype')
    .slice(0, 20);
  if (keys.length === 0) {
    return { allowedArgKeys: [], summary: '{} (no arguments)' };
  }
  const summaryParts = keys.map((k) => {
    const p = props[k];
    const t =
      p && typeof p === 'object' && !Array.isArray(p) && typeof (p as Record<string, unknown>).type === 'string'
        ? String((p as Record<string, unknown>).type)
        : 'any';
    return `${k}: ${t}`;
  });
  return { allowedArgKeys: keys, summary: `{ ${summaryParts.join(', ')} }` };
}

interface StoredMcpRow {
  id: string;
  name: string;
  transport: McpServerTransport;
  endpoint: string | null;
  command: string | null;
  argsJson: string;
  envKeysJson: string;
  enabled: boolean;
  revoked: boolean;
  healthStatus: McpServerHealth;
  lastCheckedAt: string | null;
  lastError: string | null;
  timeoutMs: number;
  allowedToolNames: string[];
  discoveredTools: McpDiscoveredTool[];
}

export interface CreateMcpServerInput {
  id?: string;
  name: string;
  transport: McpServerTransport;
  endpoint?: string;
  command?: string;
  args?: string[];
  envKeys?: string[];
  bearerToken?: string;
  timeoutMs?: number;
  allowedToolNames?: string[];
}

/**
 * Secure MCP (Model Context Protocol) integration foundation for Phase 4.2.
 * - Explicit server configuration persisted in SQLite (`mcp_servers`) without plaintext secrets.
 * - Bearer tokens stored exclusively in SecretStore; stdio servers only forward explicit env key names.
 * - Supports HTTP JSON-RPC (`initialize`, `tools/list`, `tools/call`) and allowlisted `stdio` JSON-RPC (`shell: false`).
 * - Registers discovered safe tools into canonical `permissions.ts` registry as `mcp:<serverId>:<toolName>`.
 * - Blocks HIGH/CRITICAL or destructive MCP tools from registration.
 * - Revoking/disabling a server immediately cancels active MCP calls and unregisters its tools.
 * - All MCP outputs are marked untrusted so ToolExecutionRunner fences them in `<untrusted_source_data>`.
 */
export class McpManager {
  private readonly memoryDb: MemoryDatabase;
  private readonly store: LocalStore;
  private readonly secrets?: SecretStore;
  private readonly control: ExecutionControlManager;
  private readonly toolRunner: ToolExecutionRunner;
  private readonly activeCallsByServer = new Map<string, Map<string, AbortController>>();

  constructor(options: {
    memoryDb: MemoryDatabase;
    store: LocalStore;
    secrets?: SecretStore;
    control: ExecutionControlManager;
    toolRunner: ToolExecutionRunner;
  }) {
    this.memoryDb = options.memoryDb;
    this.store = options.store;
    this.secrets = options.secrets;
    this.control = options.control;
    this.toolRunner = options.toolRunner;
  }

  private get db() {
    return this.memoryDb.db;
  }

  private rowToRecord(r: Record<string, unknown>): StoredMcpRow {
    return {
      id: String(r.id),
      name: String(r.name),
      transport: String(r.transport) === 'stdio' ? 'stdio' : 'http',
      endpoint: r.endpoint ? String(r.endpoint) : null,
      command: r.command ? String(r.command) : null,
      argsJson: String(r.args_json ?? '[]'),
      envKeysJson: String(r.env_keys_json ?? '[]'),
      enabled: Number(r.enabled ?? 0) === 1,
      revoked: Number(r.revoked ?? 0) === 1,
      healthStatus: String(r.health_status ?? 'standby') as McpServerHealth,
      lastCheckedAt: r.last_checked_at ? String(r.last_checked_at) : null,
      lastError: r.last_error ? String(r.last_error) : null,
      timeoutMs: Math.max(500, Math.min(30_000, Number(r.timeout_ms ?? 8000))),
      allowedToolNames: parseJson<string[]>(r.allowed_tools_json, []),
      discoveredTools: parseJson<McpDiscoveredTool[]>(r.discovered_tools_json, []),
    };
  }

  private getRow(serverId: string): StoredMcpRow | null {
    const r = this.db
      .prepare('SELECT * FROM mcp_servers WHERE id = ? LIMIT 1')
      .get(serverId) as Record<string, unknown> | undefined;
    return r ? this.rowToRecord(r) : null;
  }

  private toPublicStatus(row: StoredMcpRow): McpServerStatus {
    const activeMap = this.activeCallsByServer.get(row.id);
    const hasSecret = Boolean(this.secrets?.getMetadata(mcpSecretKey(row.id)).configured);
    const envKeys = parseJson<string[]>(row.envKeysJson, []);
    return {
      id: row.id,
      name: row.name,
      transport: row.transport,
      ...(row.endpoint ? { endpoint: row.endpoint } : {}),
      ...(row.command ? { command: row.command } : {}),
      enabled: row.enabled,
      revoked: row.revoked,
      healthStatus: row.revoked ? 'revoked' : row.healthStatus,
      ...(row.lastCheckedAt ? { lastCheckedAt: row.lastCheckedAt } : {}),
      ...(row.lastError ? { lastError: row.lastError } : {}),
      timeoutMs: row.timeoutMs,
      hasCredentials: hasSecret || envKeys.length > 0,
      activeOperations: activeMap ? activeMap.size : 0,
      allowedToolNames: row.allowedToolNames,
      discoveredTools: row.discoveredTools,
    };
  }

  public initFromDb(): number {
    const rows = this.db
      .prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;
    let restoredTools = 0;
    for (const r of rows) {
      const rec = this.rowToRecord(r);
      if (!rec.enabled || rec.revoked) continue;
      for (const dt of rec.discoveredTools) {
        if (!dt.registered) continue;
        const reg = registerMcpToolDeclaration({
          mcpServerId: rec.id,
          canonicalToolId: dt.canonicalToolId,
          description: dt.description,
          riskLevel: dt.riskLevel,
          requiredLevel: dt.requiredLevel,
          argSchemaSummary: dt.inputSchemaSummary,
          allowedArgKeys: dt.allowedArgKeys,
          idempotent: dt.riskLevel === 'READ_ONLY',
        });
        if (reg.ok) {
          this.attachToolHandler(rec.id, dt);
          restoredTools += 1;
        }
      }
    }
    return restoredTools;
  }

  public listServers(): McpServerStatus[] {
    const rows = this.db
      .prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.toPublicStatus(this.rowToRecord(r)));
  }

  public getServer(serverId: string): McpServerStatus | null {
    const row = this.getRow(serverId);
    return row ? this.toPublicStatus(row) : null;
  }

  public addServer(
    input: CreateMcpServerInput,
    actor = 'owner'
  ): { ok: true; server: McpServerStatus } | { ok: false; error: string } {
    const id = input.id?.trim().toLowerCase() || `srv-${crypto.randomUUID().slice(0, 8)}`;
    if (this.getRow(id)) {
      return { ok: false, error: `MCP server "${id}" already exists.` };
    }

    let endpoint: string | null = null;
    let command: string | null = null;
    let args: string[] = [];

    if (input.transport === 'http') {
      if (!input.endpoint) return { ok: false, error: 'HTTP MCP server requires an endpoint.' };
      const check = validateMcpHttpEndpoint(input.endpoint);
      if (!check.ok) return check;
      endpoint = check.url;
    } else {
      if (!input.command) return { ok: false, error: 'stdio MCP server requires an allowlisted command.' };
      const check = validateMcpStdioCommand(input.command, input.args ?? []);
      if (!check.ok) return check;
      command = check.command;
      args = check.args;
    }

    const envKeys = (input.envKeys ?? []).filter((k) => /^[A-Z_][A-Z0-9_]*$/.test(k));
    if (input.bearerToken && this.secrets) {
      this.secrets.setSecret(mcpSecretKey(id), input.bearerToken.trim());
    }

    const nowIso = new Date().toISOString();
    const timeoutMs = Math.max(500, Math.min(30_000, Math.round(input.timeoutMs ?? 8000)));
    const allowedToolNames = input.allowedToolNames ?? [];

    this.db
      .prepare(
        `INSERT INTO mcp_servers (
          id, name, transport, endpoint, command, args_json, env_keys_json,
          enabled, revoked, health_status, last_checked_at, last_error,
          timeout_ms, allowed_tools_json, discovered_tools_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 'standby', NULL, NULL, ?, ?, '[]', ?, ?)`
      )
      .run(
        id,
        input.name.trim(),
        input.transport,
        endpoint,
        command,
        JSON.stringify(args),
        JSON.stringify(envKeys),
        timeoutMs,
        JSON.stringify(allowedToolNames),
        nowIso,
        nowIso
      );

    this.store.addAudit(
      actor,
      `mcp_server_added:${id}`,
      2,
      'allowed',
      `Registered MCP server "${input.name.trim()}" (${input.transport}).`
    );

    const created = this.getRow(id)!;
    return { ok: true, server: this.toPublicStatus(created) };
  }

  private trackCall(serverId: string, callId: string, controller: AbortController): void {
    let map = this.activeCallsByServer.get(serverId);
    if (!map) {
      map = new Map<string, AbortController>();
      this.activeCallsByServer.set(serverId, map);
    }
    map.set(callId, controller);
  }

  private untrackCall(serverId: string, callId: string): void {
    const map = this.activeCallsByServer.get(serverId);
    if (!map) return;
    map.delete(callId);
    if (map.size === 0) {
      this.activeCallsByServer.delete(serverId);
    }
  }

  private abortAllCallsForServer(serverId: string, reason: string): number {
    const map = this.activeCallsByServer.get(serverId);
    if (!map) return 0;
    let count = 0;
    for (const [callId, ctrl] of map.entries()) {
      if (!ctrl.signal.aborted) {
        ctrl.abort(reason);
        count += 1;
      }
      this.control.cancelOperation(`mcp:${serverId}:${callId}`, reason);
    }
    return count;
  }

  private unregisterServerTools(serverId: string): number {
    const removedDecls = unregisterMcpServerTools(serverId);
    this.toolRunner.unregisterHandlersByPrefix(`mcp:${serverId}:`);
    return removedDecls;
  }

  private buildSafeStdioEnv(envKeys: string[]): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const key of SAFE_ENV_BASE_KEYS) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    for (const key of envKeys) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    return env;
  }

  private async invokeJsonRpc(
    row: StoredMcpRow,
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ ok: true; result: unknown } | { ok: false; error: string; aborted?: boolean }> {
    const callId = crypto.randomUUID().slice(0, 8);
    const localCtrl = new AbortController();
    const timer = setTimeout(() => {
      localCtrl.abort(`MCP request "${method}" timed out after ${row.timeoutMs} ms.`);
    }, row.timeoutMs);
    timer.unref?.();

    const onOuterAbort = () => {
      if (!localCtrl.signal.aborted) {
        localCtrl.abort(signal?.reason ?? 'MCP operation aborted.');
      }
    };
    if (signal) {
      if (signal.aborted) onOuterAbort();
      else signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    const opId = `mcp:${row.id}:${callId}`;
    const opCtrl = this.control.registerOperation({
      id: opId,
      kind: 'tool',
      label: `MCP ${row.id}:${method}`,
      principalId: 'mcp-manager',
    });
    const onOpAbort = () => {
      if (!localCtrl.signal.aborted) {
        localCtrl.abort(opCtrl.signal.reason ?? 'MCP server disabled or revoked.');
      }
    };
    opCtrl.signal.addEventListener('abort', onOpAbort, { once: true });
    this.trackCall(row.id, callId, localCtrl);

    const requestBody = JSON.stringify({
      jsonrpc: '2.0',
      id: callId,
      method,
      params,
    });

    try {
      if (localCtrl.signal.aborted) {
        return {
          ok: false,
          aborted: true,
          error:
            typeof localCtrl.signal.reason === 'string'
              ? localCtrl.signal.reason
              : 'MCP request aborted before send.',
        };
      }

      if (row.transport === 'http') {
        if (!row.endpoint) return { ok: false, error: 'MCP HTTP endpoint is missing.' };
        const endpointCheck = validateMcpHttpEndpoint(row.endpoint);
        if (!endpointCheck.ok) return endpointCheck;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        };
        const token = this.secrets?.getSecret(mcpSecretKey(row.id));
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetch(endpointCheck.url, {
          method: 'POST',
          headers,
          body: requestBody,
          signal: localCtrl.signal,
          redirect: 'error',
        });
        if (!res.ok) {
          return { ok: false, error: `MCP HTTP server returned ${res.status}.` };
        }
        const rawText = await res.text();
        if (rawText.length > 200_000) {
          return { ok: false, error: 'MCP HTTP response exceeded 200KB limit.' };
        }
        const parsed = JSON.parse(rawText) as {
          result?: unknown;
          error?: { message?: unknown };
        };
        if (parsed.error) {
          return {
            ok: false,
            error:
              typeof parsed.error.message === 'string'
                ? parsed.error.message
                : 'MCP server returned JSON-RPC error.',
          };
        }
        return { ok: true, result: parsed.result };
      }

      // stdio JSON-RPC (no shell, explicit binary allowlist, isolated env)
      if (!row.command) return { ok: false, error: 'MCP stdio command is missing.' };
      const args = parseJson<string[]>(row.argsJson, []);
      const cmdCheck = validateMcpStdioCommand(row.command, args);
      if (!cmdCheck.ok) return cmdCheck;
      const envKeys = parseJson<string[]>(row.envKeysJson, []);
      const safeEnv = this.buildSafeStdioEnv(envKeys);

      return await new Promise<{ ok: true; result: unknown } | { ok: false; error: string; aborted?: boolean }>(
        (resolve) => {
          const child = spawn(cmdCheck.command, cmdCheck.args, {
            shell: false,
            env: safeEnv,
            stdio: ['pipe', 'pipe', 'pipe'],
          });

          let stdout = '';
          let stderr = '';
          let settled = false;

          const finish = (outcome: { ok: true; result: unknown } | { ok: false; error: string; aborted?: boolean }) => {
            if (settled) return;
            settled = true;
            try {
              child.kill('SIGTERM');
            } catch {
              // Ignore already exited
            }
            resolve(outcome);
          };

          const onAbortKill = () => {
            finish({
              ok: false,
              aborted: true,
              error:
                typeof localCtrl.signal.reason === 'string'
                  ? localCtrl.signal.reason
                  : 'MCP stdio call aborted.',
            });
          };
          localCtrl.signal.addEventListener('abort', onAbortKill, { once: true });

          child.stdout.on('data', (chunk: Buffer) => {
            stdout += chunk.toString('utf8');
            if (stdout.length > 200_000) {
              finish({ ok: false, error: 'MCP stdio stdout exceeded 200KB limit.' });
              return;
            }
            const lines = stdout.split('\n');
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('{')) continue;
              try {
                const parsed = JSON.parse(trimmed) as {
                  id?: unknown;
                  result?: unknown;
                  error?: { message?: unknown };
                };
                if (parsed.id === callId) {
                  if (parsed.error) {
                    finish({
                      ok: false,
                      error:
                        typeof parsed.error.message === 'string'
                          ? parsed.error.message
                          : 'MCP stdio returned error.',
                    });
                  } else {
                    finish({ ok: true, result: parsed.result });
                  }
                  return;
                }
              } catch {
                // Keep buffering until valid complete JSON line arrives
              }
            }
          });

          child.stderr.on('data', (chunk: Buffer) => {
            stderr = (stderr + chunk.toString('utf8')).slice(-500);
          });

          child.on('error', (err) => {
            finish({ ok: false, error: `MCP stdio spawn error: ${err.message}` });
          });

          child.on('close', (code) => {
            if (!settled) {
              finish({
                ok: false,
                error: stderr.trim() || `MCP stdio exited with code ${code ?? -1} before responding.`,
              });
            }
          });

          child.stdin.write(`${requestBody}\n`);
          child.stdin.end();
        }
      );
    } catch (err) {
      const aborted = localCtrl.signal.aborted;
      const msg = aborted
        ? typeof localCtrl.signal.reason === 'string'
          ? localCtrl.signal.reason
          : 'MCP request cancelled.'
        : err instanceof Error
          ? err.message
          : 'MCP invocation failed.';
      return { ok: false, error: msg, aborted };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
      opCtrl.signal.removeEventListener('abort', onOpAbort);
      this.untrackCall(row.id, callId);
      this.control.completeOperation(opId);
    }
  }

  private attachToolHandler(serverId: string, toolMeta: McpDiscoveredTool): void {
    this.toolRunner.registerHandler(toolMeta.canonicalToolId, async ({ args, signal }): Promise<ToolHandlerResult> => {
      const liveRow = this.getRow(serverId);
      if (!liveRow || !liveRow.enabled || liveRow.revoked) {
        return {
          ok: false,
          errorCode: 'MCP_SERVER_DISABLED',
          output: '',
          error: `MCP server "${serverId}" is disabled or revoked.`,
        };
      }
      const rpcRes = await this.invokeJsonRpc(
        liveRow,
        'tools/call',
        { name: toolMeta.remoteToolName, arguments: args },
        signal
      );
      if (!rpcRes.ok) {
        return {
          ok: false,
          cancelled: Boolean(rpcRes.aborted),
          errorCode: rpcRes.aborted ? 'MCP_CANCELLED' : 'MCP_CALL_FAILED',
          output: '',
          error: rpcRes.error,
        };
      }
      const payload = rpcRes.result;
      let text = '';
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        const obj = payload as Record<string, unknown>;
        if (Array.isArray(obj.content)) {
          text = obj.content
            .map((entry) =>
              entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).text === 'string'
                ? String((entry as Record<string, unknown>).text)
                : JSON.stringify(entry)
            )
            .join('\n');
        } else {
          text = JSON.stringify(payload);
        }
      } else {
        text = String(payload ?? '');
      }
      return {
        ok: true,
        untrusted: true,
        sourceRef: toolMeta.canonicalToolId,
        outputData: payload,
        output: text.slice(0, 8000) || '(empty MCP tool output)',
      };
    });
  }

  public async discoverServerTools(
    serverId: string,
    actor = 'owner'
  ): Promise<{ ok: true; server: McpServerStatus } | { ok: false; error: string; server?: McpServerStatus }> {
    const row = this.getRow(serverId);
    if (!row) {
      return { ok: false, error: `MCP server "${serverId}" not found.` };
    }
    if (row.revoked) {
      return { ok: false, error: `MCP server "${serverId}" has been revoked and cannot discover tools.` };
    }
    if (!row.enabled) {
      return { ok: false, error: `MCP server "${serverId}" is disabled. Enable it before discovery.` };
    }

    const nowIso = new Date().toISOString();
    const listRes = await this.invokeJsonRpc(row, 'tools/list', {});
    if (!listRes.ok) {
      this.db
        .prepare(
          `UPDATE mcp_servers
           SET health_status = 'disconnected', last_checked_at = ?, last_error = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(nowIso, listRes.error, nowIso, row.id);
      const failed = this.getRow(row.id)!;
      this.store.addAudit(
        actor,
        `mcp_discover_failed:${row.id}`,
        1,
        'blocked',
        `MCP discovery failed for "${row.name}": ${listRes.error}`
      );
      return { ok: false, error: listRes.error, server: this.toPublicStatus(failed) };
    }

    // Extract tools array cleanly
    const resultObj =
      listRes.result && typeof listRes.result === 'object' && !Array.isArray(listRes.result)
        ? (listRes.result as Record<string, unknown>)
        : {};
    const rawTools = Array.isArray(resultObj.tools) ? (resultObj.tools as RawMcpToolDescriptor[]) : [];

    // Re-register cleanly from scratch
    this.unregisterServerTools(row.id);

    const allowSet =
      row.allowedToolNames.length > 0 ? new Set(row.allowedToolNames.map((n) => n.trim())) : null;
    const discovered: McpDiscoveredTool[] = [];

    for (const raw of rawTools.slice(0, 40)) {
      const remoteName = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (!remoteName) continue;
      const safeName = sanitizeToolSegment(remoteName);
      const canonicalToolId = `mcp:${row.id}:${safeName}`;
      const description =
        typeof raw.description === 'string' && raw.description.trim()
          ? raw.description.trim().slice(0, 260)
          : `External MCP tool "${remoteName}" from ${row.name}.`;
      const { allowedArgKeys, summary } = extractMcpAllowedArgKeys(raw.inputSchema);
      const risk = classifyMcpToolRisk(raw, remoteName);

      if (allowSet && !allowSet.has(remoteName)) {
        discovered.push({
          canonicalToolId,
          remoteToolName: remoteName,
          description,
          inputSchemaSummary: summary,
          allowedArgKeys,
          riskLevel: risk.riskLevel,
          requiredLevel: risk.requiredLevel,
          registered: false,
          blockedReason: 'Not in server allowedToolNames filter.',
        });
        continue;
      }

      const reg = registerMcpToolDeclaration({
        mcpServerId: row.id,
        canonicalToolId,
        description,
        riskLevel: risk.riskLevel,
        requiredLevel: risk.requiredLevel,
        argSchemaSummary: summary,
        allowedArgKeys,
        idempotent: risk.idempotent,
      });

      const entry: McpDiscoveredTool = reg.ok
        ? {
            canonicalToolId,
            remoteToolName: remoteName,
            description,
            inputSchemaSummary: summary,
            allowedArgKeys,
            riskLevel: risk.riskLevel,
            requiredLevel: risk.requiredLevel,
            registered: true,
          }
        : {
            canonicalToolId,
            remoteToolName: remoteName,
            description,
            inputSchemaSummary: summary,
            allowedArgKeys,
            riskLevel: risk.riskLevel,
            requiredLevel: risk.requiredLevel,
            registered: false,
            blockedReason: reg.error,
          };

      if (reg.ok) {
        this.attachToolHandler(row.id, entry);
      }
      discovered.push(entry);
    }

    const registeredCount = discovered.filter((d) => d.registered).length;
    const blockedCount = discovered.length - registeredCount;
    const health: McpServerHealth = discovered.length > 0 && registeredCount === 0 ? 'degraded' : 'healthy';

    this.db
      .prepare(
        `UPDATE mcp_servers
         SET health_status = ?, last_checked_at = ?, last_error = NULL, discovered_tools_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(health, nowIso, JSON.stringify(discovered), nowIso, row.id);

    this.store.addAudit(
      actor,
      `mcp_discover:${row.id}`,
      1,
      'allowed',
      `Discovered ${discovered.length} tool(s) from MCP "${row.name}" (${registeredCount} registered, ${blockedCount} blocked/filtered).`
    );

    return { ok: true, server: this.toPublicStatus(this.getRow(row.id)!) };
  }

  public toggleServer(
    serverId: string,
    enabled: boolean,
    actor = 'owner'
  ): { ok: true; server: McpServerStatus; cancelledOps: number } | { ok: false; error: string } {
    const row = this.getRow(serverId);
    if (!row) return { ok: false, error: `MCP server "${serverId}" not found.` };
    if (row.revoked) return { ok: false, error: `MCP server "${serverId}" is revoked and cannot be re-enabled.` };

    const nowIso = new Date().toISOString();
    let cancelledOps = 0;
    if (!enabled) {
      cancelledOps = this.abortAllCallsForServer(serverId, `MCP server "${row.name}" disabled by ${actor}.`);
      this.unregisterServerTools(serverId);
    }

    this.db
      .prepare(
        `UPDATE mcp_servers SET enabled = ?, health_status = ?, updated_at = ? WHERE id = ?`
      )
      .run(enabled ? 1 : 0, enabled ? 'standby' : 'disconnected', nowIso, serverId);

    this.store.addAudit(
      actor,
      enabled ? `mcp_enable:${serverId}` : `mcp_disable:${serverId}`,
      2,
      enabled ? 'allowed' : 'blocked',
      `${enabled ? 'Enabled' : 'Disabled'} MCP server "${row.name}"${cancelledOps ? ` (aborted ${cancelledOps} active call(s))` : ''}.`
    );

    return { ok: true, server: this.toPublicStatus(this.getRow(serverId)!), cancelledOps };
  }

  public revokeServer(
    serverId: string,
    actor = 'owner'
  ): { ok: true; server: McpServerStatus; cancelledOps: number; removedTools: number } | { ok: false; error: string } {
    const row = this.getRow(serverId);
    if (!row) return { ok: false, error: `MCP server "${serverId}" not found.` };

    const cancelledOps = this.abortAllCallsForServer(
      serverId,
      `MCP server "${row.name}" revoked by ${actor}.`
    );
    const removedTools = this.unregisterServerTools(serverId);
    this.secrets?.deleteSecret(mcpSecretKey(serverId));

    const updatedDiscovered = row.discoveredTools.map((d) => ({
      ...d,
      registered: false,
      blockedReason: 'Server revoked.',
    }));
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE mcp_servers
         SET enabled = 0, revoked = 1, health_status = 'revoked', discovered_tools_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(JSON.stringify(updatedDiscovered), nowIso, serverId);

    this.store.addAudit(
      actor,
      `mcp_revoke:${serverId}`,
      2,
      'blocked',
      `Revoked MCP server "${row.name}" (cancelled ${cancelledOps} active op(s), removed ${removedTools} tool(s), deleted secret token).`
    );

    return {
      ok: true,
      server: this.toPublicStatus(this.getRow(serverId)!),
      cancelledOps,
      removedTools,
    };
  }

  public shutdown(): void {
    for (const serverId of Array.from(this.activeCallsByServer.keys())) {
      this.abortAllCallsForServer(serverId, 'MCP manager shutting down.');
    }
    for (const row of this.listServers()) {
      this.unregisterServerTools(row.id);
    }
  }
}
