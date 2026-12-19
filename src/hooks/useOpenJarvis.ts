import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientConfigSnapshot, PrinterProtocolInfo } from '../shared/configTypes';
import type { OpenJarvisState, PrinterRuntimeSnapshot, SystemMetrics } from '../shared/types';

export function useOpenJarvis() {
  const [state, setState] = useState<OpenJarvisState | null>(null);
  const [configSnapshot, setConfigSnapshot] = useState<ClientConfigSnapshot | null>(null);
  const [printerProtocols, setPrinterProtocols] = useState<PrinterProtocolInfo[]>([]);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [printers, setPrinters] = useState<PrinterRuntimeSnapshot[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  const fetchConfig = useCallback(async () => {
    try {
      const resp = await fetch('/api/config');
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
      const resp = await fetch('/api/printers/protocols');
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
      const resp = await fetch('/api/state');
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
      const resp = await fetch('/api/system/metrics');
      if (resp.ok) {
        const data = (await resp.json()) as SystemMetrics;
        setMetrics(data);
      }
    } catch {
      // Transient metrics polling error
    }
  }, []);

  useEffect(() => {
    void fetchState();
    void fetchProtocols();
    void fetchMetrics();
    const timer = window.setInterval(() => {
      void fetchMetrics();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [fetchState, fetchProtocols, fetchMetrics]);

  useEffect(() => {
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
          }
        } catch {
          // Ignore malformed frame
        }
      };

      socket.onclose = () => {
        if (!closed) {
          setWsConnected(false);
          reconnectTimer = window.setTimeout(connect, 2500);
        }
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
  }, []);

  const sendCommand = useCallback(
    async (
      text: string,
      options: {
        source?: 'desktop' | 'android' | 'voice';
        agentId?: string;
        consentGranted?: boolean;
        imageBase64?: string;
        imageMimeType?: string;
        attachmentName?: string;
      } = {}
    ) => {
      setSending(true);
      setError(null);
      try {
        const resp = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, ...options }),
        });
        const data = (await resp.json()) as { state?: OpenJarvisState; error?: string; message?: { text?: string } };
        if (data.state) setState(data.state);
        if (!resp.ok && data.error) {
          setError(data.error);
        }
        return data;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to send command.';
        setError(msg);
        return { error: msg };
      } finally {
        setSending(false);
      }
    },
    []
  );

  const decideApproval = useCallback(
    async (id: string, decision: 'approved' | 'rejected', decidedBy: 'desktop' | 'android' = 'desktop') => {
      const resp = await fetch(`/api/approvals/${encodeURIComponent(id)}/decide`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, decidedBy }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { state: OpenJarvisState };
        setState(data.state);
      }
    },
    []
  );

  const toggleEmergencyStop = useCallback(async (active?: boolean) => {
    const resp = await fetch('/api/system/emergency-stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(typeof active === 'boolean' ? { active } : {}),
    });
    if (resp.ok) {
      const data = (await resp.json()) as OpenJarvisState;
      setState(data);
    }
  }, []);

  const refreshState = fetchState;

  return {
    state,
    setState,
    configSnapshot,
    setConfigSnapshot,
    refreshConfig: fetchConfig,
    printerProtocols,
    metrics,
    printers,
    setPrinters,
    wsConnected,
    error,
    setError,
    sending,
    sendCommand,
    decideApproval,
    toggleEmergencyStop,
    refreshState,
    fetchMetrics,
  };
}
