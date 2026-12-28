import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FolderPlus,
  Globe,
  MonitorOff,
  Play,
  ShieldAlert,
  ShieldCheck,
  Square,
  FileText,
  Camera,
} from 'lucide-react';
import type {
  BrowserAgentRun,
  DesktopAutomationStatus,
} from '../shared/browserAgentTypes';
import type { OpenJarvisState } from '../shared/types';
import { apiFetch } from '../utils/apiClient';

interface BrowserAgentPanelProps {
  state: OpenJarvisState;
  onEmergencyStop: () => void;
  onOpenBrowserTab?: () => void;
  onOpenWorkspaceTab?: () => void;
}

export function BrowserAgentPanel({
  state,
  onEmergencyStop,
  onOpenBrowserTab,
  onOpenWorkspaceTab,
}: BrowserAgentPanelProps) {
  const [instruction, setInstruction] = useState('');
  const [mode, setMode] = useState<'observe_only' | 'assisted'>('assisted');
  const [maxSteps, setMaxSteps] = useState(12);
  const [allowedDomainsRaw, setAllowedDomainsRaw] = useState('');
  const [allowCloud, setAllowCloud] = useState(false);
  const [selectedModelId, setSelectedModelId] = useState('');

  const [activeRun, setActiveRun] = useState<BrowserAgentRun | null>(null);
  const [history, setHistory] = useState<BrowserAgentRun[]>([]);
  const [desktopStatus, setDesktopStatus] = useState<DesktopAutomationStatus | null>(null);
  const [capturePreview, setCapturePreview] = useState<string | null>(null);
  const [captureMeta, setCaptureMeta] = useState<{ url?: string; title?: string; width?: number; height?: number } | null>(null);
  const [visionSummary, setVisionSummary] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const visionModels = state.models.filter((m) => {
    if (m.provider === 'ollama') return Boolean(m.installed && m.supportsVision);
    return allowCloud && state.routingConfig.cloudEnabled && Boolean(m.supportsVision);
  });

  const activeModel = visionModels.find((m) => m.id === selectedModelId) || visionModels[0] || null;
  const isLocalModel = !activeModel || activeModel.provider === 'ollama';

  const loadStatus = useCallback(async () => {
    try {
      const resp = await apiFetch('/api/browser-agent/status');
      if (!resp.ok) return;
      const data = await resp.json();
      setActiveRun(data.activeRun || null);
      setHistory(Array.isArray(data.history) ? data.history : []);
      setDesktopStatus(data.desktopAutomation || null);
    } catch {
      // ignore initial fetch error
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Poll active run while running or awaiting approval
  useEffect(() => {
    const running = activeRun && ['observing', 'thinking', 'executing', 'awaiting_approval'].includes(activeRun.status);
    if (!running) return;
    const timer = window.setInterval(() => {
      void loadStatus();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activeRun, loadStatus]);

  // Relay backend capture/action bridge requests to Electron Main via signed grants (A1, A5)
  useEffect(() => {
    const handleBridgeCapture = async (evt: Event) => {
      const detail = (evt as CustomEvent<{ requestId?: string; options?: Record<string, unknown> }>).detail;
      if (!detail?.requestId) return;
      const bridge = window.jarvisDesktop;
      let result: Record<string, unknown>;
      if (!bridge?.browserCaptureViewport) {
        result = { ok: false, error: 'Native Electron viewport capture unavailable in web-only mode.' };
      } else {
        try {
          result = (await bridge.browserCaptureViewport(detail.options)) as unknown as Record<string, unknown>;
        } catch (err) {
          result = { ok: false, error: err instanceof Error ? err.message : 'Capture failed.' };
        }
      }
      await apiFetch('/api/browser-agent/bridge/capture-response', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: detail.requestId, result }),
      }).catch(() => {});
    };

    const handleBridgeAction = async (evt: Event) => {
      const detail = (evt as CustomEvent<{
        requestId?: string;
        action?: Record<string, unknown>;
        target?: Record<string, unknown>;
        authGrant?: Record<string, unknown>;
      }>).detail;
      if (!detail?.requestId || !detail.action || !detail.target) return;
      const bridge = window.jarvisDesktop;
      let result: Record<string, unknown>;
      if (!bridge?.browserAutomateAction) {
        result = {
          ok: false,
          action: String(detail.action.kind || 'unknown'),
          errorCode: 'unsupported',
          error: 'Native Electron browser automation unavailable in web-only mode.',
        };
      } else {
        try {
          result = (await bridge.browserAutomateAction(
            detail.action as never,
            detail.target as never,
            detail.authGrant as never
          )) as unknown as Record<string, unknown>;
        } catch (err) {
          result = {
            ok: false,
            action: String(detail.action.kind || 'unknown'),
            errorCode: 'error',
            error: err instanceof Error ? err.message : 'Action failed.',
          };
        }
      }
      await apiFetch('/api/browser-agent/bridge/action-response', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: detail.requestId, result }),
      }).catch(() => {});
    };

    window.addEventListener('jarvis:browser-bridge-capture', handleBridgeCapture);
    window.addEventListener('jarvis:browser-bridge-action', handleBridgeAction);
    return () => {
      window.removeEventListener('jarvis:browser-bridge-capture', handleBridgeCapture);
      window.removeEventListener('jarvis:browser-bridge-action', handleBridgeAction);
    };
  }, []);

  const handleCaptureViewport = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    const bridge = (window as unknown as { jarvisDesktop?: { browserCaptureViewport?: (o?: Record<string, unknown>) => Promise<Record<string, unknown>> } }).jarvisDesktop;
    if (!bridge?.browserCaptureViewport) {
      setErrorMsg('Native Electron viewport capture is unavailable in web-only mode. Launch Jarvis Desktop to capture the integrated browser.');
      return;
    }
    setLoading(true);
    try {
      const cap = await bridge.browserCaptureViewport({ maxWidth: 1280, format: 'jpeg', quality: 82 });
      if (!cap?.ok || typeof cap.dataUrl !== 'string') {
        setErrorMsg(String(cap?.error || 'Unable to capture browser viewport.'));
        return;
      }
      setCapturePreview(cap.dataUrl);
      setCaptureMeta({
        url: typeof cap.url === 'string' ? cap.url : undefined,
        title: typeof cap.title === 'string' ? cap.title : undefined,
        width: typeof cap.width === 'number' ? cap.width : undefined,
        height: typeof cap.height === 'number' ? cap.height : undefined,
      });
      setNoticeMsg('Viewport captured locally inside Electron (no data sent externally).');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Capture failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleAnalyzeScreenshot = async () => {
    if (!capturePreview) {
      setErrorMsg('Capture a viewport screenshot first.');
      return;
    }
    if (state.emergencyStop) {
      setErrorMsg('Emergency Stop is active. Confirm recovery before running analysis.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setVisionSummary(null);
    try {
      const resp = await apiFetch('/api/browser-agent/vision-analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: capturePreview,
          imageMimeType: 'image/jpeg',
          prompt: instruction.trim() || 'Describe the current webpage accurately and identify the main interactive buttons/links.',
          preferredModelId: activeModel?.id || undefined,
          allowCloud: allowCloud && state.routingConfig.cloudEnabled,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || data.text || 'Vision analysis failed.');
        return;
      }
      setVisionSummary(String(data.text || ''));
      setNoticeMsg(`Analyzed via ${data.isLocal ? 'LOCAL' : 'CLOUD'} model: ${data.actualModelId || data.providerId}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Vision request failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleStartRun = async () => {
    if (!instruction.trim()) {
      setErrorMsg('Enter an instruction for the Browser Agent first.');
      return;
    }
    if (state.emergencyStop) {
      setErrorMsg('Emergency Stop is active. Confirm recovery before starting a run.');
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const allowedDomains = allowedDomainsRaw
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean);
      const resp = await apiFetch('/api/browser-agent/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instruction: instruction.trim(),
          mode,
          maxSteps,
          allowedDomains: allowedDomains.length > 0 ? allowedDomains : undefined,
          allowCloud: allowCloud && state.routingConfig.cloudEnabled,
          preferredModelId: activeModel?.id || undefined,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || 'Could not start Browser Agent run.');
        return;
      }
      setActiveRun(data.run || null);
      setNoticeMsg('Browser Agent run started.');
      await loadStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start Browser Agent run.');
    } finally {
      setLoading(false);
    }
  };

  const handleResumeApproval = async (decision: 'approved' | 'rejected') => {
    if (!activeRun) return;
    setErrorMsg(null);
    try {
      const resp = await apiFetch(`/api/browser-agent/runs/${encodeURIComponent(activeRun.id)}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        setErrorMsg(data.error || 'Failed to resume Browser Agent run.');
        return;
      }
      setNoticeMsg(decision === 'approved' ? 'Pending action approved and executed.' : 'Pending action rejected.');
      await loadStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Resume failed.');
    }
  };

  const handleCancel = async () => {
    try {
      const url = activeRun?.id
        ? `/api/browser-agent/runs/${encodeURIComponent(activeRun.id)}/cancel`
        : '/api/browser-agent/cancel';
      await apiFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Cancelled from Browser Agent UI.' }),
      });
      await loadStatus();
      setNoticeMsg('Browser Agent cancelled.');
    } catch {
      setErrorMsg('Failed to cancel run.');
    }
  };

  const handleSaveToWorkspace = async () => {
    const bodyText =
      visionSummary ||
      activeRun?.summary ||
      (activeRun?.extractedData ? JSON.stringify(activeRun.extractedData, null, 2) : '');
    if (!bodyText) {
      setErrorMsg('No analysis or extracted data to save yet.');
      return;
    }
    try {
      const resp = await apiFetch('/api/browser-agent/export-to-workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: `Browser Capture: ${captureMeta?.title || activeRun?.lastTitle || 'Extraction'}`,
          content: bodyText,
          sourceUrl: captureMeta?.url || activeRun?.lastUrl,
        }),
      });
      if (!resp.ok) throw new Error('Export failed.');
      setNoticeMsg('Saved directly to Workspace.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save to Workspace.');
    }
  };

  const handleCreateTasks = async () => {
    const title = instruction.trim() || activeRun?.instruction || 'Review browser findings';
    try {
      const resp = await apiFetch('/api/browser-agent/create-tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [
            {
              title: `Follow up: ${title.slice(0, 120)}`,
              description: (visionSummary || activeRun?.summary || '').slice(0, 1000),
              priority: 'medium',
            },
          ],
        }),
      });
      if (!resp.ok) throw new Error('Task creation failed.');
      setNoticeMsg('Task created in Projects.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create task.');
    }
  };

  const screenshotSrc = activeRun?.lastScreenshotDataUrl || capturePreview;

  return (
    <div className="space-y-4">
      {/* Top Status & Emergency Stop Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700/60 bg-slate-900/70 p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <Globe className="h-5 w-5 text-cyan-400" />
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-100">Browser Agent (Native WebContentsView)</h3>
              <span
                className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                  isLocalModel
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                }`}
              >
                {isLocalModel ? 'LOCAL' : 'CLOUD'} · {activeModel?.name || 'No vision model'}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Clean-room automation over the integrated browser — zero external Chromium, zero silent cloud fallback.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {onOpenBrowserTab && (
            <button
              onClick={onOpenBrowserTab}
              className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              Open Browser Tab
            </button>
          )}
          <button
            onClick={onEmergencyStop}
            className="flex items-center gap-1.5 rounded-lg border border-rose-500/60 bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/30"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            Emergency Stop
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}
      {noticeMsg && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
          {noticeMsg}
        </div>
      )}

      {/* Controls */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-3 rounded-xl border border-slate-700/60 bg-slate-900/60 p-4 lg:col-span-2">
          <label className="block text-xs font-medium text-slate-300">Instruction</label>
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={3}
            placeholder="Describe what to inspect, extract, or compare in the integrated browser..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
          />

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Mode</label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as 'observe_only' | 'assisted')}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
              >
                <option value="assisted">Assisted (L2/L3 pause)</option>
                <option value="observe_only">Observe-Only (L0)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Max Steps (1–40)</label>
              <input
                type="number"
                min={1}
                max={40}
                value={maxSteps}
                onChange={(e) => setMaxSteps(Math.max(1, Math.min(40, Number(e.target.value) || 12)))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Vision Model</label>
              <select
                value={selectedModelId}
                onChange={(e) => setSelectedModelId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
              >
                {visionModels.length === 0 && <option value="">No vision model available</option>}
                {visionModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    [{m.provider === 'ollama' ? 'Local' : 'Cloud'}] {m.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Allowed domains (optional, comma-separated)</label>
              <input
                type="text"
                value={allowedDomainsRaw}
                onChange={(e) => setAllowedDomainsRaw(e.target.value)}
                placeholder="e.g. docs.magnitude.run, github.com"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-500"
              />
            </div>
            <label className="mt-5 flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={allowCloud}
                disabled={!state.routingConfig.cloudEnabled}
                onChange={(e) => setAllowCloud(e.target.checked)}
                className="rounded border-slate-600"
              />
              Allow cloud vision (requires Cloud Enabled in AI Models)
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              onClick={handleStartRun}
              disabled={
                loading ||
                state.emergencyStop ||
                !instruction.trim() ||
                Boolean(activeRun && ['observing', 'thinking', 'executing', 'awaiting_approval'].includes(activeRun.status))
              }
              className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              Start Agent Run
            </button>
            <button
              onClick={handleCaptureViewport}
              disabled={loading || state.emergencyStop}
              className="flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
            >
              <Camera className="h-3.5 w-3.5" />
              Capture Viewport
            </button>
            <button
              onClick={handleAnalyzeScreenshot}
              disabled={loading || !capturePreview || state.emergencyStop}
              className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              {mode === 'observe_only' ? <Eye className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {loading ? 'Working...' : 'Analyze with Vision Model'}
            </button>
            {activeRun && ['observing', 'thinking', 'executing', 'awaiting_approval'].includes(activeRun.status) && (
              <button
                onClick={handleCancel}
                className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25"
              >
                <Square className="h-3.5 w-3.5" />
                Stop Run
              </button>
            )}
            <button
              onClick={handleSaveToWorkspace}
              disabled={!visionSummary && !activeRun?.summary && !activeRun?.extractedData}
              className="flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <FileText className="h-3.5 w-3.5" />
              Save to Workspace
            </button>
            <button
              onClick={handleCreateTasks}
              className="flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              Create Task
            </button>
            {onOpenWorkspaceTab && (
              <button
                onClick={onOpenWorkspaceTab}
                className="text-xs text-cyan-300 underline-offset-2 hover:underline"
              >
                Open Workspace
              </button>
            )}
          </div>
        </div>

        {/* Phase 4.4 Isolated Status & Policy Summary */}
        <div className="space-y-3 rounded-xl border border-slate-700/60 bg-slate-900/60 p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            Permission Boundaries (L0–L3)
          </div>
          <ul className="space-y-1.5 text-[11px] text-slate-400">
            <li>• <strong className="text-slate-200">L0:</strong> Observe & read-only extraction.</li>
            <li>• <strong className="text-slate-200">L1:</strong> Safe navigation, scroll, non-sensitive input.</li>
            <li>• <strong className="text-slate-200">L2:</strong> Form submits, emails, messages, downloads (approval).</li>
            <li>• <strong className="text-slate-200">L3:</strong> Purchases, payments, deletions (explicit confirm).</li>
            <li>• Password fields are strictly blocked from typing.</li>
          </ul>

          <div className="mt-3 rounded-lg border border-slate-700/70 bg-slate-950/60 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-amber-300">
              <MonitorOff className="h-3.5 w-3.5" />
              Phase 4.4 — Desktop Computer Use
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              {desktopStatus?.reason ||
                'Isolated and disabled in Jarvis 1.4.0 pending a signed Win32 UIPI-aware helper validated on Windows 10/11 x64.'}
            </p>
          </div>
        </div>
      </div>

      {/* Screenshot Viewport (rendered as <img> to avoid WebContentsView z-order overlap) */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-700/60 bg-slate-900/60 p-4">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">Current Viewport Screenshot</span>
            <span className="text-slate-400">
              {captureMeta?.url || activeRun?.lastUrl || 'No active capture'}
            </span>
          </div>
          {screenshotSrc ? (
            <div className="relative overflow-hidden rounded-lg border border-slate-700 bg-black">
              <img src={screenshotSrc} alt="Browser viewport capture" className="max-h-80 w-full object-contain" />
              {activeRun?.lastTargetCoords && (
                <div
                  className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-cyan-400 bg-cyan-400/20"
                  style={{
                    left: `${activeRun.lastTargetCoords.x / 10}%`,
                    top: `${activeRun.lastTargetCoords.y / 10}%`,
                  }}
                />
              )}
            </div>
          ) : (
            <div className="flex h-48 flex-col items-center justify-center rounded-lg border border-dashed border-slate-700 bg-slate-950/40 text-xs text-slate-500">
              <Camera className="mb-2 h-6 w-6 opacity-50" />
              Click "Capture Viewport" in Jarvis Desktop to inspect the active browser tab.
            </div>
          )}
        </div>

        {/* Vision Analysis & Action History */}
        <div className="space-y-3 rounded-xl border border-slate-700/60 bg-slate-900/60 p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-200">Analysis & Action History</span>
            <span className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300">
              Status: {activeRun?.status || (loading ? 'running' : 'idle')}
            </span>
          </div>

          {activeRun?.status === 'awaiting_approval' && activeRun.pendingAction && (
            <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-xs text-amber-100">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4" />
                Pending Level Approval Required
              </div>
              <p className="mt-1 text-amber-200/90">
                Action: {activeRun.pendingAction.kind} — {activeRun.pendingAction.reason || 'Review before proceeding.'}
              </p>
              <div className="mt-2 flex items-center gap-2">
                <button
                  onClick={() => void handleResumeApproval('approved')}
                  className="rounded bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-amber-400"
                >
                  Approve &amp; Continue
                </button>
                <button
                  onClick={() => void handleResumeApproval('rejected')}
                  className="rounded border border-slate-600 px-2.5 py-1 text-[11px] text-slate-200 hover:border-rose-500/50"
                >
                  Reject Action
                </button>
              </div>
            </div>
          )}

          {activeRun?.error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-200">
              {activeRun.terminationReason ? `[${activeRun.terminationReason}] ` : ''}{activeRun.error}
            </div>
          )}

          {activeRun?.summary && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-100">
              <strong>Result ({activeRun.terminationReason || activeRun.status}):</strong> {activeRun.summary}
            </div>
          )}

          {visionSummary && (
            <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-700 bg-slate-950/60 p-3 text-xs whitespace-pre-wrap text-slate-200">
              {visionSummary}
            </div>
          )}

          {activeRun?.steps && activeRun.steps.length > 0 ? (
            <div className="max-h-48 space-y-1.5 overflow-y-auto">
              {activeRun.steps.map((s) => (
                <div
                  key={s.stepNumber}
                  className="flex items-start justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/50 px-2.5 py-2 text-[11px]"
                >
                  <div>
                    <span className="font-semibold text-cyan-300">#{s.stepNumber} {s.action.kind}</span>{' '}
                    <span className="text-slate-400">L{s.policy.level}</span>
                    {s.verifiedProgress === false && <span className="ml-1.5 text-amber-300">(no visual change)</span>}
                    {s.action.reason && <div className="text-slate-400">{s.action.reason}</div>}
                  </div>
                  <span className={s.result?.ok ? 'text-emerald-400' : s.error ? 'text-rose-400' : 'text-slate-400'}>
                    {s.result?.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : s.error ? 'Failed' : 'Pending'}
                  </span>
                </div>
              ))}
            </div>
          ) : !visionSummary ? (
            <p className="text-xs text-slate-500">
              No actions recorded yet. Vision runs stay strictly local unless cloud vision is explicitly enabled.
            </p>
          ) : null}

          {history.length > 0 && (
            <div className="border-t border-slate-800 pt-2 text-[11px] text-slate-400">
              Recent sessions: {history.slice(0, 3).map((h) => `${h.status} (${h.steps.length} steps)`).join(' · ')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
