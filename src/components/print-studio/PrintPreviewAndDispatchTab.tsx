import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode2,
  Layers,
  Loader2,
  Play,
  Send,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import type {
  GcodeToolpathPreview,
  PrintDispatchPreflight,
  PrinterHardwareProfile,
  SliceJobRecord,
  StudioModelAsset,
} from '../../shared/printStudioTypes';
import type { PrinterRuntimeSnapshot } from '../../shared/types';
import { BuildPlateViewport } from './BuildPlateViewport';
import { GlassSurface, SectionHeader } from '../ui/GlassPrimitives';
import { apiFetch } from '../../utils/apiClient';

interface PrintPreviewAndDispatchTabProps {
  sliceJobs: SliceJobRecord[];
  gcodeModels: StudioModelAsset[];
  selectedJobId: string | null;
  selectedGcodeAssetId: string | null;
  activePrinterProfile: PrinterHardwareProfile;
  printers: PrinterRuntimeSnapshot[];
  selectedPrinterId: string | null;
  onSelectPrinterId: (id: string | null) => void;
  onSelectSource: (source: { jobId?: string | null; modelAssetId?: string | null }) => void;
  onNotice: (text: string, tone: 'ok' | 'amber' | 'rose') => void;
  onSwitchToPrintersTab: () => void;
}

function formatDuration(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return 'N/A (not emitted)';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function PrintPreviewAndDispatchTab({
  sliceJobs,
  gcodeModels,
  selectedJobId,
  selectedGcodeAssetId,
  activePrinterProfile,
  printers,
  selectedPrinterId,
  onSelectPrinterId,
  onSelectSource,
  onNotice,
  onSwitchToPrintersTab,
}: PrintPreviewAndDispatchTabProps) {
  const completedJobs = sliceJobs.filter((j) => j.status === 'completed');

  const [preview, setPreview] = useState<GcodeToolpathPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [layerIndex, setLayerIndex] = useState(0);
  const [showTravelMoves, setShowTravelMoves] = useState(false);

  const [preflight, setPreflight] = useState<PrintDispatchPreflight | null>(null);
  const [checkingPreflight, setCheckingPreflight] = useState(false);
  const [startAfterUpload, setStartAfterUpload] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [dispatching, setDispatching] = useState(false);

  // Load real G-code toolpath preview when source changes
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!selectedJobId && !selectedGcodeAssetId) {
        setPreview(null);
        return;
      }
      setLoadingPreview(true);
      try {
        const url = selectedJobId
          ? `/api/print-studio/slicer/jobs/${selectedJobId}/preview`
          : `/api/print-studio/models/${selectedGcodeAssetId}/preview`;
        const resp = await apiFetch(url);
        if (!resp.ok) {
          if (!cancelled) setPreview(null);
          return;
        }
        const data = (await resp.json()) as { preview?: GcodeToolpathPreview };
        if (!cancelled && data.preview) {
          setPreview(data.preview);
          setLayerIndex(Math.max(0, data.preview.layerCount - 1));
        }
      } finally {
        if (!cancelled) setLoadingPreview(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [selectedJobId, selectedGcodeAssetId]);

  // Run live compatibility preflight check
  useEffect(() => {
    setConfirmChecked(false);
    if (!selectedPrinterId || (!selectedJobId && !selectedGcodeAssetId)) {
      setPreflight(null);
      return;
    }
    let cancelled = false;
    const run = async () => {
      setCheckingPreflight(true);
      try {
        const resp = await apiFetch('/api/print-studio/preflight', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            printerId: selectedPrinterId,
            sliceJobId: selectedJobId || undefined,
            modelAssetId: selectedGcodeAssetId || undefined,
          }),
        });
        if (!resp.ok) {
          if (!cancelled) setPreflight(null);
          return;
        }
        const data = (await resp.json()) as { preflight?: PrintDispatchPreflight };
        if (!cancelled) setPreflight(data.preflight ?? null);
      } finally {
        if (!cancelled) setCheckingPreflight(false);
      }
    };
    void run();
  }, [selectedPrinterId, selectedJobId, selectedGcodeAssetId, printers]);

  const handleDownloadGcode = async () => {
    if (!preview) return;
    const url = selectedJobId
      ? `/api/print-studio/slicer/jobs/${selectedJobId}/gcode`
      : selectedGcodeAssetId
        ? `/api/print-studio/models/${selectedGcodeAssetId}/file`
        : null;
    if (!url) return;
    const resp = await apiFetch(url);
    if (!resp.ok) {
      onNotice('Could not download G-code file.', 'rose');
      return;
    }
    const blob = await resp.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = preview.filename || 'print_job.gcode';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(objectUrl);
  };

  const handleDispatch = async () => {
    if (!selectedPrinterId || !confirmChecked) return;
    setDispatching(true);
    try {
      const resp = await apiFetch('/api/print-studio/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          printerId: selectedPrinterId,
          sliceJobId: selectedJobId || undefined,
          modelAssetId: selectedGcodeAssetId || undefined,
          confirmed: true,
          startAfterUpload,
        }),
      });
      const data = (await resp.json()) as {
        result?: { allowed: boolean; reason: string; startedPrint?: boolean };
        error?: string;
      };
      if (!resp.ok || !data.result?.allowed) {
        onNotice(data.result?.reason || data.error || 'Printer dispatch failed.', 'rose');
        return;
      }
      setConfirmChecked(false);
      onNotice(
        data.result.startedPrint
          ? `Uploaded G-code and started print on ${preflight?.printerName}.`
          : `Uploaded G-code to ${preflight?.printerName}.`,
        'ok'
      );
    } catch {
      onNotice('Failed to send G-code to printer.', 'rose');
    } finally {
      setDispatching(false);
    }
  };

  const activeLayer = preview?.layers[layerIndex];

  return (
    <div className="space-y-4">
      <GlassSurface className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionHeader
            title="G-Code Toolpath & Layer Preview"
            meta="Verified toolpath parsed from generated or imported G-code"
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={
                selectedJobId
                  ? `job:${selectedJobId}`
                  : selectedGcodeAssetId
                    ? `asset:${selectedGcodeAssetId}`
                    : ''
              }
              onChange={(e) => {
                const v = e.target.value;
                if (v.startsWith('job:')) {
                  onSelectSource({ jobId: v.slice(4), modelAssetId: null });
                } else if (v.startsWith('asset:')) {
                  onSelectSource({ jobId: null, modelAssetId: v.slice(6) });
                }
              }}
              className="rounded-xl border border-slate-300/80 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="">Select sliced job or G-code file...</option>
              {completedJobs.map((j) => (
                <option key={j.id} value={`job:${j.id}`}>
                  Sliced: {j.outputFilename || j.id} ({j.printerProfileName})
                </option>
              ))}
              {gcodeModels.map((m) => (
                <option key={m.id} value={`asset:${m.id}`}>
                  Imported G-code: {m.originalFilename}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={!preview}
              onClick={() => void handleDownloadGcode()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300/80 bg-white/70 px-3 py-1.5 text-xs font-medium text-slate-800 hover:border-sky-400/50 disabled:opacity-45 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export .gcode</span>
            </button>
          </div>
        </div>
      </GlassSurface>

      {loadingPreview ? (
        <GlassSurface className="flex items-center justify-center p-10 text-xs text-slate-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
          <span>Parsing G-code layers and toolpath segments…</span>
        </GlassSurface>
      ) : !preview ? (
        <GlassSurface className="p-8 text-center text-xs text-slate-600 dark:text-slate-400">
          <FileCode2 className="mx-auto mb-2 h-7 w-7 text-sky-400/70" />
          <div>No G-code toolpath selected yet.</div>
          <div className="mt-1">
            Slice a build plate using PrusaSlicer/OrcaSlicer or import a pre-sliced `.gcode` file in My 3D Models.
          </div>
        </GlassSurface>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-3">
            <BuildPlateViewport
              mode="toolpath"
              printerProfile={activePrinterProfile}
              materialColorHex="#38bdf8"
              objects={[]}
              assets={[]}
              selectedInstanceId={null}
              validation={{
                valid: true,
                outOfBoundsIds: [],
                floatingIds: [],
                collisions: [],
                warnings: [],
              }}
              toolpathPreview={preview}
              toolpathMaxLayer={layerIndex}
              showTravelMoves={showTravelMoves}
              onSelectObject={() => undefined}
              onUpdateObject={() => undefined}
            />

            {/* Layer Z Scrubber */}
            <GlassSurface className="p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-mono text-slate-900 dark:text-slate-100">
                  <Layers className="h-4 w-4 text-sky-400" />
                  <span>
                    Layer {layerIndex + 1} / {preview.layerCount}
                  </span>
                  {activeLayer && (
                    <span className="text-sky-600 dark:text-sky-300">
                      (Z = {activeLayer.zMm.toFixed(2)} mm)
                    </span>
                  )}
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={showTravelMoves}
                    onChange={(e) => setShowTravelMoves(e.target.checked)}
                    className="accent-amber-500"
                  />
                  <span>Show travel moves on active layer</span>
                </label>
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(0, preview.layerCount - 1)}
                value={layerIndex}
                onChange={(e) => setLayerIndex(Number(e.target.value))}
                className="mt-2.5 w-full accent-sky-500"
              />
              {preview.truncatedLayers && (
                <div className="mt-1 text-[11px] text-amber-600 dark:text-amber-300">
                  Preview capped at first {preview.layerCount} layers to keep GPU memory responsive; full G-code remains intact.
                </div>
              )}
            </GlassSurface>
          </div>

          {/* Right Column: Estimates & Capability-Gated Dispatch */}
          <div className="space-y-4">
            <GlassSurface className="space-y-2.5 p-4 text-xs">
              <SectionHeader title="Print Estimates" meta={preview.filename} />
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <div className="rounded-xl border border-slate-300/60 bg-white/60 p-2.5 dark:border-sky-200/10 dark:bg-slate-900/50">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">Est. Print Time</div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {formatDuration(preview.estimate.estimatedTimeSec)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-300/60 bg-white/60 p-2.5 dark:border-sky-200/10 dark:bg-slate-900/50">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">Filament Used</div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {preview.estimate.filamentUsedG !== null
                      ? `${preview.estimate.filamentUsedG} g`
                      : preview.estimate.filamentUsedMm !== null
                        ? `${(preview.estimate.filamentUsedMm / 1000).toFixed(2)} m`
                        : 'N/A'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-300/60 bg-white/60 p-2.5 dark:border-sky-200/10 dark:bg-slate-900/50">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">Est. Material Cost</div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {preview.estimate.estimatedMaterialCost !== null
                      ? `$${preview.estimate.estimatedMaterialCost.toFixed(2)}`
                      : 'N/A'}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-300/60 bg-white/60 p-2.5 dark:border-sky-200/10 dark:bg-slate-900/50">
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">Toolpath Moves</div>
                  <div className="mt-0.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {preview.estimate.extrusionMoves.toLocaleString()} ext
                  </div>
                </div>
              </div>
              {preview.warnings.length > 0 && (
                <div className="space-y-1 pt-1">
                  {preview.warnings.map((w, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200"
                    >
                      {w}
                    </div>
                  ))}
                </div>
              )}
            </GlassSurface>

            {/* Printer Compatibility & Explicit Confirmation Dispatch */}
            <GlassSurface className="space-y-3 p-4 text-xs">
              <SectionHeader title="Send to Paired Printer" meta="Capability & L2 Safety Gated" />

              {printers.length === 0 ? (
                <div className="space-y-2 text-slate-600 dark:text-slate-400">
                  <div>No LAN printers are configured in Jarvis yet.</div>
                  <button
                    type="button"
                    onClick={onSwitchToPrintersTab}
                    className="rounded-xl border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-700 dark:text-sky-200"
                  >
                    Open Printer Queue &amp; Status
                  </button>
                </div>
              ) : (
                <>
                  <select
                    value={selectedPrinterId ?? ''}
                    onChange={(e) => onSelectPrinterId(e.target.value || null)}
                    className="w-full rounded-xl border border-slate-300/80 bg-white px-3 py-1.5 text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="">Choose target printer...</option>
                    {printers.map((p) => (
                      <option key={p.profile.id} value={p.profile.id}>
                        {p.profile.name} ({p.profile.provider} • {p.telemetry.connectionState})
                      </option>
                    ))}
                  </select>

                  {checkingPreflight && (
                    <div className="flex items-center gap-2 text-slate-500">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                      <span>Verifying printer capabilities and preflight safety…</span>
                    </div>
                  )}

                  {preflight && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between rounded-xl border border-slate-300/60 bg-white/60 px-2.5 py-1.5 font-mono text-[11px] dark:border-sky-200/10 dark:bg-slate-900/50">
                        <span>Protocol: {preflight.provider}</span>
                        <span
                          className={
                            preflight.compatible
                              ? 'text-emerald-600 dark:text-emerald-300'
                              : 'text-rose-600 dark:text-rose-300'
                          }
                        >
                          {preflight.compatible ? 'Ready' : 'Blocked'}
                        </span>
                      </div>

                      {preflight.blockers.map((b, i) => (
                        <div
                          key={i}
                          className="flex items-start gap-2 rounded-xl border border-rose-400/45 bg-rose-500/15 p-2.5 text-[11px] text-rose-800 dark:text-rose-200"
                        >
                          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{b}</span>
                        </div>
                      ))}

                      {preflight.warnings.map((w, i) => (
                        <div
                          key={i}
                          className="flex items-start gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 p-2.5 text-[11px] text-amber-800 dark:text-amber-200"
                        >
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>{w}</span>
                        </div>
                      ))}

                      {preflight.compatible && (
                        <div className="space-y-2.5 border-t border-slate-300/60 pt-2.5 dark:border-sky-200/10">
                          <label className="flex cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-300">
                            <input
                              type="checkbox"
                              checked={startAfterUpload}
                              onChange={(e) => setStartAfterUpload(e.target.checked)}
                              className="accent-sky-500"
                            />
                            <span>Start print immediately after upload</span>
                          </label>

                          <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-sky-400/30 bg-sky-500/10 p-2.5 text-[11px] text-slate-800 dark:text-slate-200">
                            <input
                              type="checkbox"
                              checked={confirmChecked}
                              onChange={(e) => setConfirmChecked(e.target.checked)}
                              className="mt-0.5 accent-sky-500"
                            />
                            <span>
                              I confirm the build plate is clear, nozzle/bed hardware matches this G-code, and authorize Level-2 printer dispatch.
                            </span>
                          </label>

                          <button
                            type="button"
                            disabled={!confirmChecked || dispatching}
                            onClick={() => void handleDispatch()}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-45"
                          >
                            {dispatching ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : startAfterUpload ? (
                              <Play className="h-3.5 w-3.5" />
                            ) : (
                              <Upload className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {startAfterUpload ? 'Confirm Upload & Start Print' : 'Confirm Upload to Printer'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {!preflight && !checkingPreflight && (
                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Select a connected printer above to verify compatibility and upload options.</span>
                    </div>
                  )}
                </>
              )}

              <div className="flex items-center gap-1.5 border-t border-slate-300/60 pt-2 text-[10px] text-slate-500 dark:border-sky-200/10 dark:text-slate-400">
                <Send className="h-3 w-3 shrink-0" />
                <span>
                  Creality stock LAN stays read-only telemetry. Moonraker &amp; OctoPrint support verified uploads when Read-Only Mode is disabled.
                </span>
              </div>
            </GlassSurface>
          </div>
        </div>
      )}
    </div>
  );
}
