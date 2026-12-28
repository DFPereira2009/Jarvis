import { useCallback, useEffect, useRef, useState } from 'react';
import type { BackendHealthInfo } from '../shared/buildInfo';
import type { AuthStatusInfo, ClientConfigSnapshot, PrinterProtocolInfo } from '../shared/configTypes';
import type {
  AiProviderSummary,
  AiRoutingConfig,
  McpServerStatus,
  OpenJarvisState,
  OrchestratorTask,
  PrinterRuntimeSnapshot,
  SystemMetrics,
  ToolCatalogEntry,
} from '../shared/types';
import { apiFetch, onUnauthorized } from '../utils/apiClient';

export function useOpenJarvis() {
  const [authStatus, setAuthStatus] = useState<AuthStatusInfo | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [state, setState] = useState<OpenJarvisState | null>(null);
  const [configSnapshot, setConfigSnapshot] = useState<ClientConfigSnapshot | null>(null);
  const [backendHealth, setBackendHealth] = useState<BackendHealthInfo | null>(null);
  const [printerProtocols, setPrinterProtocols] = useState<PrinterProtocolInfo[]>([]);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [printers, setPrinters] = useState<PrinterRuntimeSnapshot[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendStartedAt, setSendStartedAt] = useState<number | null>(null);
  const [lastChatError, setLastChatError] = useState<{
    message: string;
    errorCode?: string;
    retryable: boolean;
  } | null>(null);
  const lastFailedRef = useRef<{
    text: string;
    options: {
      source?: 'desktop' | 'android' | 'voice';
      agentId?: string;
      consentToken?: string;
      consentDenied?: boolean;
      imageBase64?: string;
      imageMimeType?: string;
      attachmentName?: string;
    };
  } | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const inFlightSendRef = useRef(false);
  const requestSeqRef = useRef(0);
  const wsRef = useRef<WebSocket | null>(null);
  const routingConfigRef = useRef<AiRoutingConfig | undefined>(undefined);
  const lastOllamaReadyEndpointRef = useRef<string | null>(null);

  const isAuthenticated = Boolean(authStatus?.authenticated);

  useEffect(() => {
    routingConfigRef.current = state?.routingConfig;
  }, [state?.routingConfig]);

  const clearProtectedState = useCallback(() => {
    setState(null);
    setConfigSnapshot(null);
    setPrinterProtocols([]);
    setMetrics(null);
    setPrinters([]);
    setWsConnected(false);
    wsRef.current?.close();
    wsRef.current = null;
  }, []);

  const refreshAuthStatus = useCallback(async (): Promise<AuthStatusInfo | null> => {
    try {
      const resp = await apiFetch('/api/auth/status');
      if (!resp.ok) {
        setError(`Auth check failed (HTTP ${resp.status})`);
        return null;
      }
      const data = (await resp.json()) as AuthStatusInfo;
      setAuthStatus(data);
      if (!data.authenticated) {
        clearProtectedState();
      } else {
        setError(null);
      }
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Jarvis backend.');
      return null;
    } finally {
      setAuthLoading(false);
    }
  }, [clearProtectedState]);

  const refreshHealth = useCallback(async (): Promise<BackendHealthInfo | null> => {
    try {
      const resp = await apiFetch('/api/health');
      if (!resp.ok) return null;
      const data = (await resp.json()) as BackendHealthInfo;
      setBackendHealth(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshAuthStatus();
    void refreshHealth();
  }, [refreshAuthStatus, refreshHealth]);

  useEffect(() => {
    return onUnauthorized((reason) => {
      setAuthNotice(
        reason === 'expired'
          ? 'Your session expired. Sign in again to continue.'
          : 'Authentication required. Please sign in.'
      );
      setAuthStatus((prev) => (prev ? { ...prev, authenticated: false, principal: null } : prev));
      clearProtectedState();
    });
  }, [clearProtectedState]);

  const fetchConfig = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/config');
      if (resp.ok) {
        const data = (await resp.json()) as ClientConfigSnapshot;
        setConfigSnapshot(data);
      }
    } catch {
      // Non-fatal config fetch error
    }
  }, []);

  const fetchProtocols = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/printers/protocols');
      if (resp.ok) {
        const data = (await resp.json()) as { protocols?: PrinterProtocolInfo[] };
        if (Array.isArray(data.protocols)) setPrinterProtocols(data.protocols);
      }
    } catch {
      // Non-fatal protocol metadata fetch error
    }
  }, []);

  const fetchState = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/state');
      if (resp.status === 401) return;
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as OpenJarvisState;
      setState(data);
      setError(null);
      void fetchConfig();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Jarvis backend.');
    }
  }, [fetchConfig]);

  const fetchMetrics = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/system/metrics');
      if (resp.ok) {
        const data = (await resp.json()) as SystemMetrics;
        setMetrics(data);
      }
    } catch {
      // Transient metrics polling error
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    void fetchState();
    void fetchProtocols();
    void fetchMetrics();
    const timer = window.setInterval(() => {
      void fetchMetrics();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [isAuthenticated, fetchState, fetchProtocols, fetchMetrics]);

  // Sync discovered local Ollama models into backend state when Electron's background runtime becomes ready
  useEffect(() => {
    if (!isAuthenticated) {
      lastOllamaReadyEndpointRef.current = null;
      return;
    }
    const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
    if (!bridge?.onOllamaStateChange) return;

    const syncReadyEndpoint = (endpoint: string) => {
      if (!endpoint || lastOllamaReadyEndpointRef.current === endpoint) return;
      lastOllamaReadyEndpointRef.current = endpoint;
      void apiFetch('/api/models/ollama/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: endpoint }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { state?: OpenJarvisState } | null) => {
          if (d?.state) setState(d.state);
        })
        .catch(() => {
          lastOllamaReadyEndpointRef.current = null;
        });
    };

    const unsubscribe = bridge.onOllamaStateChange((rt) => {
      if (rt?.status === 'ready' && rt.endpoint) {
        syncReadyEndpoint(rt.endpoint);
      } else if (rt?.status !== 'ready') {
        lastOllamaReadyEndpointRef.current = null;
      }
    });

    if (bridge.ollamaGetState) {
      void bridge
        .ollamaGetState()
        .then((rt) => {
          if (rt?.status === 'ready' && rt.endpoint) {
            syncReadyEndpoint(rt.endpoint);
          }
        })
        .catch(() => {});
    }

    return () => {
      unsubscribe?.();
    };
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) {
      setWsConnected(false);
      return;
    }

    let closed = false;
    let reconnectTimer: number | undefined;

    function connect() {
      if (closed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws`;
      const socket = new WebSocket(url);
      wsRef.current = socket;

      socket.onopen = () => {
        if (!closed) setWsConnected(true);
      };

      socket.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as { event?: string; payload?: unknown };
          if (msg.event === 'state:sync' && msg.payload) {
            setState(msg.payload as OpenJarvisState);
          } else if (msg.event === 'printer:sync' && Array.isArray(msg.payload)) {
            setPrinters(msg.payload as PrinterRuntimeSnapshot[]);
          } else if (msg.event === 'ollama:pull' && msg.payload) {
            window.dispatchEvent(new CustomEvent('jarvis:ollama-pull', { detail: msg.payload }));
          } else if (msg.event === 'browser-agent:bridge-capture' && msg.payload) {
            window.dispatchEvent(new CustomEvent('jarvis:browser-bridge-capture', { detail: msg.payload }));
          } else if (msg.event === 'browser-agent:bridge-action' && msg.payload) {
            window.dispatchEvent(new CustomEvent('jarvis:browser-bridge-action', { detail: msg.payload }));
          } else if (msg.event === 'productivity:reminder' && msg.payload) {
            window.dispatchEvent(new CustomEvent('jarvis:productivity-reminder', { detail: msg.payload }));
          } else if (msg.event === 'orchestrator:update' && msg.payload) {
            const updatedTask = msg.payload as OrchestratorTask;
            setState((prev) => {
              if (!prev) return prev;
              const existing = prev.orchestratorTasks ?? [];
              const rest = existing.filter((t) => t.id !== updatedTask.id);
              return {
                ...prev,
                orchestratorTasks: [updatedTask, ...rest].slice(0, 20),
              };
            });
          }
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onclose = (evt) => {
        if (closed) return;
        setWsConnected(false);
        if (evt.code === 4401) {
          setAuthNotice('Your session ended or was revoked. Please sign in again.');
          void refreshAuthStatus();
          return;
        }
        reconnectTimer = window.setTimeout(connect, 2500);
      };

      socket.onerror = () => {
        socket.close();
      };
    }

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [isAuthenticated, refreshAuthStatus]);

  const setupOwner = useCallback(
    async (passphrase: string): Promise<{ ok: boolean; error?: string }> => {
      try {
        const resp = await apiFetch('/api/auth/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase }),
        });
        const data = (await resp.json()) as { error?: string };
        if (!resp.ok) {
          return { ok: false, error: data.error || `HTTP ${resp.status}` };
        }
        setAuthNotice(null);
        await refreshAuthStatus();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Setup failed.' };
      }
    },
    [refreshAuthStatus]
  );

  const login = useCallback(
    async (passphrase: string): Promise<{ ok: boolean; error?: string }> => {
      try {
        const resp = await apiFetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase }),
        });
        const data = (await resp.json()) as { error?: string };
        if (!resp.ok) {
          return { ok: false, error: data.error || `HTTP ${resp.status}` };
        }
        setAuthNotice(null);
        await refreshAuthStatus();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Sign-in failed.' };
      }
    },
    [refreshAuthStatus]
  );

  const completeDevicePair = useCallback(
    async (payload: {
      code: string;
      name: string;
      model?: string;
    }): Promise<{ ok: boolean; error?: string }> => {
      try {
        const resp = await apiFetch('/api/devices/pair/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = (await resp.json()) as { error?: string };
        if (!resp.ok) {
          return { ok: false, error: data.error || `HTTP ${resp.status}` };
        }
        setAuthNotice(null);
        await refreshAuthStatus();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Pairing failed.' };
      }
    },
    [refreshAuthStatus]
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Proceed with local lock even if request fails
    }
    setAuthNotice(null);
    clearProtectedState();
    await refreshAuthStatus();
  }, [clearProtectedState, refreshAuthStatus]);

  const cancelCommand = useCallback(() => {
    requestSeqRef.current += 1;
    if (chatAbortRef.current) {
      chatAbortRef.current.abort('Request cancelled by user.');
      chatAbortRef.current = null;
    }
    inFlightSendRef.current = false;
    setSending(false);
    setSendStartedAt(null);
    setLastChatError({
      message: 'Request cancelled by user.',
      errorCode: 'aborted',
      retryable: true,
    });
  }, []);

  const sendCommand = useCallback(
    async (
      text: string,
      options: {
        source?: 'desktop' | 'android' | 'voice';
        agentId?: string;
        consentToken?: string;
        consentDenied?: boolean;
        imageBase64?: string;
        imageMimeType?: string;
        attachmentName?: string;
        browserContext?: {
          url: string;
          title: string;
          text: string;
          truncated?: boolean;
          originalChars?: number;
          scope?: 'page' | 'selection' | 'metadata';
          mode?: 'one_shot' | 'linked';
          tabId?: string;
          capturedAt?: string;
          navigationRevision?: number;
          stale?: boolean;
          redactedCount?: number;
        };
      } = {}
    ) => {
      if (inFlightSendRef.current) {
        return { error: 'A request is already in progress. Wait or cancel it before sending another.' };
      }
      inFlightSendRef.current = true;
      const currentSeq = ++requestSeqRef.current;
      const controller = new AbortController();
      chatAbortRef.current = controller;
      setSending(true);
      setSendStartedAt(Date.now());
      setError(null);
      setLastChatError(null);
      try {
        // Prevent the first local request from racing against Electron's background Ollama startup
        const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
        const routing = routingConfigRef.current;
        const targetsLocal =
          !routing ||
          (routing.selectionMode === 'manual'
            ? routing.manualProvider === 'ollama'
            : !routing.cloudEnabled || routing.preferLocal);
        if (targetsLocal && bridge?.ollamaGetState && bridge?.ollamaEnsureRunning) {
          try {
            const rt = await bridge.ollamaGetState();
            if (rt && (rt.status === 'starting' || rt.status === 'installed_stopped')) {
              const ensured = await bridge.ollamaEnsureRunning();
              if (ensured.ok && ensured.state?.endpoint) {
                await apiFetch('/api/models/ollama/probe', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ url: ensured.state.endpoint }),
                })
                  .then((r) => (r.ok ? r.json() : null))
                  .then((d: { state?: OpenJarvisState } | null) => {
                    if (d?.state) setState(d.state);
                  })
                  .catch(() => {});
              }
            }
          } catch {
            // Never silently fall back to cloud; let the backend report the real local runtime state
          }
        }

        const resp = await apiFetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ text, ...options }),
        });
        const data = (await resp.json()) as {
          state?: OpenJarvisState;
          error?: string;
          errorCode?: string;
          retryable?: boolean;
          warning?: string;
          browserContextNotice?: string;
          modelErrorCode?: string;
          modelRetryable?: boolean;
          fallbackWarning?: {
            message: string;
            errorCode?: string;
            retryable?: boolean;
          };
          code?: string;
          consentChallenge?: { consentToken: string; expiresAt: string; sensitiveCategories: string[]; reason: string };
          message?: {
            text?: string;
            fallbackWarning?: {
              message: string;
              errorCode?: string;
              retryable?: boolean;
            };
          };
        };
        if (data.state) setState(data.state);
        if (requestSeqRef.current === currentSeq) {
          if (!resp.ok && data.error && !data.consentChallenge) {
            setError(data.error);
            setLastChatError({
              message: data.error,
              errorCode: data.errorCode,
              retryable: data.retryable !== false,
            });
            lastFailedRef.current = { text, options };
          } else if (resp.ok) {
            const fbWarn = data.fallbackWarning || data.message?.fallbackWarning;
            const warningText = fbWarn?.message || data.warning;
            if (warningText) {
              setLastChatError({
                message: warningText,
                errorCode: fbWarn?.errorCode || data.modelErrorCode,
                retryable: (fbWarn?.retryable ?? data.modelRetryable) !== false,
              });
              lastFailedRef.current = { text, options };
            } else {
              lastFailedRef.current = null;
              setLastChatError(null);
            }
          }
        }
        return data;
      } catch (err) {
        if (requestSeqRef.current !== currentSeq) {
          return { error: 'Request superseded.', errorCode: 'aborted', retryable: true };
        }
        const isAbort = err instanceof Error && err.name === 'AbortError';
        const msg = isAbort
          ? 'Request cancelled by user.'
          : err instanceof Error
            ? err.message
            : 'Failed to send command.';
        setError(msg);
        setLastChatError({
          message: msg,
          errorCode: isAbort ? 'aborted' : 'connection_failed',
          retryable: true,
        });
        lastFailedRef.current = { text, options };
        return { error: msg, errorCode: isAbort ? 'aborted' : 'connection_failed', retryable: true };
      } finally {
        if (chatAbortRef.current === controller) {
          chatAbortRef.current = null;
        }
        if (requestSeqRef.current === currentSeq) {
          inFlightSendRef.current = false;
          setSending(false);
          setSendStartedAt(null);
        }
      }
    },
    []
  );

  const retryLastCommand = useCallback(async () => {
    const prev = lastFailedRef.current;
    if (!prev) return { error: 'No previous failed request to retry.' };
    return sendCommand(prev.text, prev.options);
  }, [sendCommand]);

  const decideApproval = useCallback(
    async (
      id: string,
      decision: 'approved' | 'rejected',
      decidedBy: 'desktop' | 'android' = 'desktop',
      expectedDigest?: string
    ) => {
      const resp = await apiFetch(`/api/approvals/${encodeURIComponent(id)}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          decidedBy,
          ...(expectedDigest ? { expectedDigest } : {}),
        }),
      });
      const data = (await resp.json()) as { state?: OpenJarvisState; error?: string };
      if (data.state) {
        setState(data.state);
      }
      if (!resp.ok && data.error) {
        setError(data.error);
      }
    },
    []
  );

  const cancelApproval = useCallback(async (id: string) => {
    const resp = await apiFetch(`/api/approvals/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    });
    const data = (await resp.json()) as { state?: OpenJarvisState; error?: string };
    if (data.state) {
      setState(data.state);
    }
    if (!resp.ok && data.error) {
      setError(data.error);
    }
  }, []);

  const cancelAutomation = useCallback(async (id: string) => {
    const resp = await apiFetch(`/api/automations/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    });
    const data = (await resp.json()) as { state?: OpenJarvisState; error?: string };
    if (data.state) {
      setState(data.state);
    }
    if (!resp.ok && data.error) {
      setError(data.error);
    }
  }, []);

  const toggleEmergencyStop = useCallback(
    async (active?: boolean, confirmedRecovery?: boolean) => {
      const nextActive = typeof active === 'boolean' ? active : undefined;
      const body: { active?: boolean; confirmedRecovery?: boolean; reason?: string } = {};
      const desktop = (window as unknown as {
        jarvisDesktop?: {
          browserAutomateEmergencyStop?: (
            engaged: boolean,
            reason?: string,
            recoveryGrant?: Record<string, unknown>
          ) => Promise<{ ok: boolean; error?: string }>;
        };
      }).jarvisDesktop;

      if (typeof nextActive === 'boolean') {
        body.active = nextActive;
      }
      if (nextActive === false || confirmedRecovery) {
        body.confirmedRecovery = true;
      }
      // Engage main-process Electron hard-abort gate immediately when stopping (fail-closed)
      if (nextActive === true) {
        body.reason = 'User engaged Emergency Stop';
        void desktop?.browserAutomateEmergencyStop?.(true, body.reason).catch(() => {});
      }

      const resp = await apiFetch('/api/system/emergency-stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await resp.json()) as OpenJarvisState & {
        error?: string;
        recoveryGrant?: Record<string, unknown>;
      };
      if (resp.ok) {
        setState(data);
        if (data.emergencyStop) {
          void desktop?.browserAutomateEmergencyStop?.(true, 'Emergency Stop active in backend').catch(() => {});
        } else if (data.recoveryGrant) {
          await desktop?.browserAutomateEmergencyStop?.(false, 'Authorized recovery confirmed', data.recoveryGrant).catch(() => {});
        }
      } else if (data.error) {
        setError(data.error);
      }
    },
    []
  );

  // Sync Emergency Stop lock to Electron main process even if triggered externally (e.g., Android Companion)
  useEffect(() => {
    if (!state?.emergencyStop) return;
    const desktop = (window as unknown as {
      jarvisDesktop?: {
        browserAutomateEmergencyStop?: (engaged: boolean, reason?: string) => Promise<unknown>;
      };
    }).jarvisDesktop;
    void desktop?.browserAutomateEmergencyStop?.(true, 'Emergency Stop synced from backend state').catch(() => {});
  }, [state?.emergencyStop]);

  const runOrchestration = useCallback(
    async (
      prompt: string,
      options: {
        preferredAgentId?: string;
        source?: 'desktop' | 'android' | 'voice';
      } = {}
    ): Promise<{ task?: OrchestratorTask; error?: string }> => {
      setError(null);
      try {
        const resp = await apiFetch('/api/orchestrator/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            source: options.source ?? 'desktop',
            ...(options.preferredAgentId ? { preferredAgentId: options.preferredAgentId } : {}),
          }),
        });
        const data = (await resp.json()) as {
          task?: OrchestratorTask;
          state?: OpenJarvisState;
          error?: string;
        };
        if (data.state) setState(data.state);
        if (!resp.ok && data.error) setError(data.error);
        return { task: data.task, error: data.error };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Orchestrator request failed.';
        setError(msg);
        return { error: msg };
      }
    },
    []
  );

  const cancelOrchestration = useCallback(async (taskId: string) => {
    const resp = await apiFetch(`/api/orchestrator/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: 'POST',
    });
    const data = (await resp.json()) as { state?: OpenJarvisState; error?: string };
    if (data.state) setState(data.state);
    if (!resp.ok && data.error) setError(data.error);
  }, []);

  const resumeOrchestration = useCallback(async (taskId: string) => {
    const resp = await apiFetch(`/api/orchestrator/tasks/${encodeURIComponent(taskId)}/resume`, {
      method: 'POST',
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      task?: OrchestratorTask;
      state?: OpenJarvisState;
      error?: string;
    };
    if (data.state) setState(data.state);
    if (!resp.ok && data.error) setError(data.error);
    return { ok: Boolean(data.ok), task: data.task, error: data.error };
  }, []);

  const refreshToolCatalog = useCallback(async (): Promise<ToolCatalogEntry[]> => {
    const resp = await apiFetch('/api/tools/catalog');
    if (!resp.ok) return [];
    const data = (await resp.json()) as { tools?: ToolCatalogEntry[] };
    const tools = Array.isArray(data.tools) ? data.tools : [];
    setState((prev) => (prev ? { ...prev, toolCatalog: tools } : prev));
    return tools;
  }, []);

  const resolveUncertainStep = useCallback(
    async (
      taskId: string,
      stepId: string,
      resolution: 'confirmed-applied' | 'confirmed-not-applied' | 'dismissed',
      note?: string
    ): Promise<{ ok: boolean; error?: string }> => {
      const resp = await apiFetch(
        `/api/orchestrator/tasks/${encodeURIComponent(taskId)}/steps/${encodeURIComponent(stepId)}/resolve-uncertain`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ resolution, ...(note ? { note } : {}) }),
        }
      );
      const data = (await resp.json()) as {
        ok?: boolean;
        state?: OpenJarvisState;
        error?: string;
      };
      if (data.state) setState(data.state);
      if (!resp.ok && data.error) setError(data.error);
      return { ok: Boolean(resp.ok && data.ok !== false), error: data.error };
    },
    []
  );

  const createMcpServer = useCallback(
    async (payload: {
      id?: string;
      name: string;
      transport: 'http' | 'stdio';
      endpoint?: string;
      command?: string;
      args?: string[];
      envKeys?: string[];
      bearerToken?: string;
      timeoutMs?: number;
      allowedToolNames?: string[];
    }): Promise<{ ok: boolean; server?: McpServerStatus; error?: string }> => {
      const resp = await apiFetch('/api/mcp/servers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await resp.json()) as {
        server?: McpServerStatus;
        state?: OpenJarvisState;
        error?: string;
      };
      if (data.state) setState(data.state);
      if (!resp.ok && data.error) setError(data.error);
      return { ok: resp.ok, server: data.server, error: data.error };
    },
    []
  );

  const discoverMcpServer = useCallback(
    async (id: string): Promise<{ ok: boolean; server?: McpServerStatus; error?: string }> => {
      const resp = await apiFetch(`/api/mcp/servers/${encodeURIComponent(id)}/discover`, {
        method: 'POST',
      });
      const data = (await resp.json()) as {
        server?: McpServerStatus;
        state?: OpenJarvisState;
        error?: string;
      };
      if (data.state) setState(data.state);
      if (!resp.ok && data.error) setError(data.error);
      return { ok: resp.ok, server: data.server, error: data.error };
    },
    []
  );

  const toggleMcpServer = useCallback(
    async (
      id: string,
      enabled: boolean
    ): Promise<{ ok: boolean; server?: McpServerStatus; error?: string }> => {
      const resp = await apiFetch(`/api/mcp/servers/${encodeURIComponent(id)}/toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      const data = (await resp.json()) as {
        server?: McpServerStatus;
        state?: OpenJarvisState;
        error?: string;
      };
      if (data.state) setState(data.state);
      if (!resp.ok && data.error) setError(data.error);
      return { ok: resp.ok, server: data.server, error: data.error };
    },
    []
  );

  const revokeMcpServer = useCallback(
    async (id: string): Promise<{ ok: boolean; error?: string }> => {
      const resp = await apiFetch(`/api/mcp/servers/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        state?: OpenJarvisState;
        error?: string;
      };
      if (data.state) setState(data.state);
      if (!resp.ok && data.error) setError(data.error);
      return { ok: resp.ok, error: data.error };
    },
    []
  );

  const updateRoutingConfig = useCallback(async (patch: Partial<AiRoutingConfig>) => {
    try {
      const resp = await apiFetch('/api/models/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!resp.ok) {
        const data = (await resp.json()) as { error?: string };
        return { ok: false, error: data.error || `HTTP ${resp.status}` };
      }
      const routing = (await resp.json()) as AiRoutingConfig;
      setState((prev) => (prev ? { ...prev, routingConfig: routing } : prev));
      return { ok: true, routing };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to update routing configuration.' };
    }
  }, []);

  const listAiProviders = useCallback(async (): Promise<{ ok: boolean; providers?: AiProviderSummary[]; error?: string }> => {
    try {
      const resp = await apiFetch('/api/ai/providers');
      if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
      const data = (await resp.json()) as { providers: AiProviderSummary[] };
      return { ok: true, providers: data.providers };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to list AI providers.' };
    }
  }, []);

  const testAiProvider = useCallback(async (id: string) => {
    try {
      const resp = await apiFetch(`/api/ai/providers/${encodeURIComponent(id)}/test`, {
        method: 'POST',
      });
      const data = (await resp.json()) as {
        ok: boolean;
        test?: any;
        providers?: AiProviderSummary[];
        state?: OpenJarvisState;
        error?: string;
      };
      if (data.state) setState(data.state);
      return data;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Test failed.' };
    }
  }, []);

  const refreshAiProviderModels = useCallback(async (id?: string) => {
    const targetId = id && id.trim() ? id.trim() : 'ollama';
    try {
      const resp = await apiFetch(`/api/ai/providers/${encodeURIComponent(targetId)}/models`, {
        method: 'POST',
      });
      const data = (await resp.json()) as {
        ok: boolean;
        models?: any[];
        providers?: AiProviderSummary[];
        state?: OpenJarvisState;
        error?: string;
      };
      if (data.state) setState(data.state);
      return data;
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to refresh models.' };
    }
  }, []);

  const toggleModelLoad = useCallback(async (modelId: string) => {
    try {
      const resp = await apiFetch(`/api/models/${encodeURIComponent(modelId)}/toggle-load`, {
        method: 'POST',
      });
      const data = (await resp.json()) as OpenJarvisState | { error?: string };
      if (resp.ok) {
        setState(data as OpenJarvisState);
        return { ok: true };
      }
      return { ok: false, error: (data as { error?: string }).error || `HTTP ${resp.status}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Toggle failed.' };
    }
  }, []);

  const refreshState = fetchState;

  return {
    authStatus,
    authLoading,
    authNotice,
    setupOwner,
    login,
    completeDevicePair,
    logout,
    refreshAuthStatus,
    state,
    setState,
    configSnapshot,
    setConfigSnapshot,
    refreshConfig: fetchConfig,
    backendHealth,
    refreshHealth,
    printerProtocols,
    metrics,
    printers,
    setPrinters,
    wsConnected,
    error,
    setError,
    sending,
    sendStartedAt,
    lastChatError,
    sendCommand,
    cancelCommand,
    retryLastCommand,
    decideApproval,
    cancelApproval,
    cancelAutomation,
    runOrchestration,
    cancelOrchestration,
    resumeOrchestration,
    resolveUncertainStep,
    refreshToolCatalog,
    createMcpServer,
    discoverMcpServer,
    toggleMcpServer,
    revokeMcpServer,
    toggleEmergencyStop,
    refreshState,
    fetchMetrics,
    updateRoutingConfig,
    listAiProviders,
    testAiProvider,
    refreshAiProviderModels,
    toggleModelLoad,
  };
}
