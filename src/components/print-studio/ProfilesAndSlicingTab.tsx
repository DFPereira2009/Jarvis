import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Save,
  Sliders,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AdhesionMode,
  InfillPattern,
  MaterialFamily,
  MaterialProfile,
  MotionSystemType,
  PrinterHardwareProfile,
  ProfileCompatibilityIssue,
  QualityPresetId,
  SliceJobRecord,
  SlicerEngineInfo,
  SlicingSettings,
  SupportMode,
  SupportedSlicerEngineId,
} from '../../shared/printStudioTypes';
import type { PrinterRuntimeSnapshot } from '../../shared/types';
import { QUALITY_PRESETS } from '../../shared/printStudioMath';
import { GlassSurface, ProgressRail, SectionHeader } from '../ui/GlassPrimitives';
import { apiFetch } from '../../utils/apiClient';

interface ProfilesAndSlicingTabProps {
  engines: SlicerEngineInfo[];
  printerProfiles: PrinterHardwareProfile[];
  materialProfiles: MaterialProfile[];
  connectedPrinters: PrinterRuntimeSnapshot[];
  activePrinterProfile: PrinterHardwareProfile;
  activeMaterialProfile: MaterialProfile;
  slicingSettings: SlicingSettings;
  compatibilityIssues: ProfileCompatibilityIssue[];
  activeSliceJob: SliceJobRecord | null;
  hasPlateObjects: boolean;
  onSelectPrinterProfile: (id: string) => void;
  onSelectMaterialProfile: (id: string) => void;
  onChangeSlicingSettings: (next: SlicingSettings) => void;
  onProfilesChanged: () => Promise<void>;
  onEnginesUpdated: (next: SlicerEngineInfo[]) => void;
  onStartSlice: () => Promise<void>;
  onCancelSlice: (jobId: string) => Promise<void>;
  onOpenPreview: (jobId: string) => void;
  onNotice: (text: string, tone: 'ok' | 'amber' | 'rose') => void;
}

function downloadJsonFile(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ProfilesAndSlicingTab({
  engines,
  printerProfiles,
  materialProfiles,
  connectedPrinters,
  activePrinterProfile,
  activeMaterialProfile,
  slicingSettings,
  compatibilityIssues,
  activeSliceJob,
  hasPlateObjects,
  onSelectPrinterProfile,
  onSelectMaterialProfile,
  onChangeSlicingSettings,
  onProfilesChanged,
  onEnginesUpdated,
  onStartSlice,
  onCancelSlice,
  onOpenPreview,
  onNotice,
}: ProfilesAndSlicingTabProps) {
  const prusaEngine = engines.find((e) => e.id === 'prusaslicer');
  const orcaEngine = engines.find((e) => e.id === 'orcaslicer');

  const [prusaPathInput, setPrusaPathInput] = useState(prusaEngine?.configuredPath ?? '');
  const [orcaPathInput, setOrcaPathInput] = useState(orcaEngine?.configuredPath ?? '');
  const [savingEngineConfig, setSavingEngineConfig] = useState(false);

  const [hwDraft, setHwDraft] = useState<PrinterHardwareProfile>(activePrinterProfile);
  const [matDraft, setMatDraft] = useState<MaterialProfile>(activeMaterialProfile);
  const [savingProfile, setSavingProfile] = useState(false);
  const importHwRef = useRef<HTMLInputElement | null>(null);
  const importMatRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setHwDraft(activePrinterProfile);
  }, [activePrinterProfile]);

  useEffect(() => {
    setMatDraft(activeMaterialProfile);
  }, [activeMaterialProfile]);

  useEffect(() => {
    setPrusaPathInput(prusaEngine?.configuredPath ?? '');
    setOrcaPathInput(orcaEngine?.configuredPath ?? '');
  }, [prusaEngine?.configuredPath, orcaEngine?.configuredPath]);

  const applyQualityPreset = (preset: QualityPresetId) => {
    if (preset === 'custom') {
      onChangeSlicingSettings({ ...slicingSettings, qualityPreset: 'custom' });
      return;
    }
    const vals = QUALITY_PRESETS[preset];
    onChangeSlicingSettings({
      ...slicingSettings,
      qualityPreset: preset,
      ...vals,
    });
  };

  const handleSaveEnginePaths = async () => {
    setSavingEngineConfig(true);
    try {
      const resp = await apiFetch('/api/print-studio/slicer/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prusaslicer: prusaPathInput.trim() || null,
          orcaslicer: orcaPathInput.trim() || null,
        }),
      });
      const data = (await resp.json()) as { engines?: SlicerEngineInfo[]; error?: string };
      if (!resp.ok || !data.engines) {
        onNotice(data.error || 'Failed to update slicer CLI paths.', 'rose');
        return;
      }
      onEnginesUpdated(data.engines);
      onNotice('Updated slicer engine configuration and re-probed local binaries.', 'ok');
    } finally {
      setSavingEngineConfig(false);
    }
  };

  const handleSaveHardwareProfile = async () => {
    setSavingProfile(true);
    try {
      const resp = await apiFetch('/api/print-studio/profiles/printers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hwDraft),
      });
      const data = (await resp.json()) as { profile?: PrinterHardwareProfile; error?: string };
      if (!resp.ok || !data.profile) {
        onNotice(data.error || 'Failed to save printer hardware profile.', 'rose');
        return;
      }
      await onProfilesChanged();
      onNotice(`Saved printer hardware profile "${data.profile.name}".`, 'ok');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleDuplicateHardwareProfile = async () => {
    setSavingProfile(true);
    try {
      const resp = await apiFetch(
        `/api/print-studio/profiles/printers/${activePrinterProfile.id}/duplicate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: `${activePrinterProfile.name} (Custom)` }),
        }
      );
      const data = (await resp.json()) as { profile?: PrinterHardwareProfile; error?: string };
      if (!resp.ok || !data.profile) {
        onNotice(data.error || 'Failed to clone profile.', 'rose');
        return;
      }
      await onProfilesChanged();
      onSelectPrinterProfile(data.profile.id);
      onNotice(`Created editable copy "${data.profile.name}".`, 'ok');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleDeleteHardwareProfile = async () => {
    if (activePrinterProfile.isBuiltin) return;
    const resp = await apiFetch(
      `/api/print-studio/profiles/printers/${activePrinterProfile.id}`,
      { method: 'DELETE' }
    );
    if (!resp.ok) {
      const data = (await resp.json()) as { error?: string };
      onNotice(data.error || 'Failed to delete printer profile.', 'rose');
      return;
    }
    await onProfilesChanged();
    onSelectPrinterProfile(printerProfiles[0].id);
    onNotice('Deleted custom printer hardware profile.', 'ok');
  };

  const handleSaveMaterialProfile = async () => {
    setSavingProfile(true);
    try {
      const resp = await apiFetch('/api/print-studio/profiles/materials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(matDraft),
      });
      const data = (await resp.json()) as { profile?: MaterialProfile; error?: string };
      if (!resp.ok || !data.profile) {
        onNotice(data.error || 'Failed to save material profile.', 'rose');
        return;
      }
      await onProfilesChanged();
      onNotice(`Saved material profile "${data.profile.name}".`, 'ok');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleDuplicateMaterialProfile = async () => {
    setSavingProfile(true);
    try {
      const resp = await apiFetch(
        `/api/print-studio/profiles/materials/${activeMaterialProfile.id}/duplicate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: `${activeMaterialProfile.name} (Custom)` }),
        }
      );
      const data = (await resp.json()) as { profile?: MaterialProfile; error?: string };
      if (!resp.ok || !data.profile) {
        onNotice(data.error || 'Failed to duplicate material.', 'rose');
        return;
      }
      await onProfilesChanged();
      onSelectMaterialProfile(data.profile.id);
      onNotice(`Created editable material "${data.profile.name}".`, 'ok');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleDeleteMaterialProfile = async () => {
    if (activeMaterialProfile.isBuiltin) return;
    const resp = await apiFetch(
      `/api/print-studio/profiles/materials/${activeMaterialProfile.id}`,
      { method: 'DELETE' }
    );
    if (!resp.ok) {
      const data = (await resp.json()) as { error?: string };
      onNotice(data.error || 'Failed to delete material profile.', 'rose');
      return;
    }
    await onProfilesChanged();
    onSelectMaterialProfile(materialProfiles[0].id);
    onNotice('Deleted custom material profile.', 'ok');
  };

  const handleImportProfileJson = async (
    file: File | undefined,
    kind: 'printer' | 'material'
  ) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      delete parsed.id;
      parsed.isBuiltin = false;
      const endpoint =
        kind === 'printer'
          ? '/api/print-studio/profiles/printers'
          : '/api/print-studio/profiles/materials';
      const resp = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = (await resp.json()) as { profile?: { id: string; name: string }; error?: string };
      if (!resp.ok || !data.profile) {
        onNotice(data.error || 'Invalid profile JSON.', 'rose');
        return;
      }
      await onProfilesChanged();
      if (kind === 'printer') onSelectPrinterProfile(data.profile.id);
      else onSelectMaterialProfile(data.profile.id);
      onNotice(`Imported ${kind} profile "${data.profile.name}".`, 'ok');
    } catch {
      onNotice('Could not parse profile JSON file.', 'rose');
    }
  };

  const hasBlockingCompatError = compatibilityIssues.some((i) => i.severity === 'error');
  const isSlicingActive =
    activeSliceJob?.status === 'preparing' ||
    activeSliceJob?.status === 'slicing' ||
    activeSliceJob?.status === 'validating';

  return (
    <div className="space-y-4">
      {/* External CLI Slicer Engines */}
      <GlassSurface className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionHeader
            title="External Slicer Engine Integration"
            meta="Runs PrusaSlicer or OrcaSlicer as an isolated CLI subprocess (AGPL-3.0 boundary)"
          />
          <button
            type="button"
            disabled={savingEngineConfig}
            onClick={() => void handleSaveEnginePaths()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-500/25 disabled:opacity-50 dark:text-sky-200"
          >
            {savingEngineConfig ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>Save &amp; Re-detect Engines</span>
          </button>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
          {engines.map((eng) => {
            const isPrusa = eng.id === 'prusaslicer';
            return (
              <div
                key={eng.id}
                className="space-y-2 rounded-2xl border border-slate-300/80 bg-white/60 p-3.5 text-xs dark:border-sky-200/15 dark:bg-slate-900/55"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{eng.name}</span>
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      eng.available
                        ? 'text-emerald-600 dark:text-emerald-300'
                        : 'text-amber-600 dark:text-amber-300'
                    }`}
                  >
                    {eng.available ? 'Available' : 'Not Installed'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  {eng.version ? eng.version : eng.note}
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-700 dark:text-slate-300">
                    Custom CLI Executable Path (optional)
                  </label>
                  <input
                    type="text"
                    value={isPrusa ? prusaPathInput : orcaPathInput}
                    onChange={(e) =>
                      isPrusa ? setPrusaPathInput(e.target.value) : setOrcaPathInput(e.target.value)
                    }
                    placeholder={
                      isPrusa
                        ? 'C:\\Program Files\\Prusa3D\\PrusaSlicer\\prusa-slicer-console.exe'
                        : 'C:\\Program Files\\OrcaSlicer\\orca-slicer.exe'
                    }
                    className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-[11px] text-slate-900 dark:border-sky-200/15 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </GlassSurface>

      {/* Slicing Parameters + Live Compatibility + Run */}
      <GlassSurface className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionHeader
            title="Slicing Parameters & Quality"
            meta={`Engine: ${activePrinterProfile.slicerEngine === 'orcaslicer' ? 'OrcaSlicer' : 'PrusaSlicer'}`}
          />
          <div className="flex flex-wrap items-center gap-2">
            {isSlicingActive && activeSliceJob ? (
              <button
                type="button"
                onClick={() => void onCancelSlice(activeSliceJob.id)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-500/20 px-4 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-500/30 dark:text-rose-200"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Cancel Slicing</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!hasPlateObjects || hasBlockingCompatError}
                onClick={() => void onStartSlice()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-45"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Slice Build Plate</span>
              </button>
            )}
          </div>
        </div>

        {/* Quality Preset Buttons */}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {(
            [
              { id: 'draft', label: 'Draft (0.28mm)' },
              { id: 'standard', label: 'Standard (0.20mm)' },
              { id: 'fine', label: 'Fine (0.12mm)' },
              { id: 'ultra', label: 'Ultra Detail (0.08mm)' },
            ] as const
          ).map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyQualityPreset(preset.id)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                slicingSettings.qualityPreset === preset.id
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-800 dark:text-sky-200'
                  : 'border-slate-300/80 bg-white/60 text-slate-700 dark:border-sky-200/15 dark:bg-slate-900/50 dark:text-slate-300'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-5">
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-600 dark:text-slate-400">Layer Height (mm)</span>
            <input
              type="number"
              step="0.02"
              min="0.04"
              max="0.6"
              value={slicingSettings.layerHeightMm}
              onChange={(e) =>
                onChangeSlicingSettings({
                  ...slicingSettings,
                  qualityPreset: 'custom',
                  layerHeightMm: Number(e.target.value) || 0.2,
                })
              }
              className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-600 dark:text-slate-400">First Layer (mm)</span>
            <input
              type="number"
              step="0.02"
              min="0.08"
              max="0.6"
              value={slicingSettings.firstLayerHeightMm}
              onChange={(e) =>
                onChangeSlicingSettings({
                  ...slicingSettings,
                  firstLayerHeightMm: Number(e.target.value) || 0.2,
                })
              }
              className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-600 dark:text-slate-400">Wall Loops</span>
            <input
              type="number"
              min="1"
              max="20"
              value={slicingSettings.wallLoops}
              onChange={(e) =>
                onChangeSlicingSettings({
                  ...slicingSettings,
                  wallLoops: Math.max(1, Number(e.target.value) || 2),
                })
              }
              className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-600 dark:text-slate-400">Top / Bottom Shells</span>
            <div className="flex gap-1.5">
              <input
                type="number"
                min="0"
                max="20"
                value={slicingSettings.topShellLayers}
                onChange={(e) =>
                  onChangeSlicingSettings({
                    ...slicingSettings,
                    topShellLayers: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2 py-1.5 font-mono text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
              <input
                type="number"
                min="0"
                max="20"
                value={slicingSettings.bottomShellLayers}
                onChange={(e) =>
                  onChangeSlicingSettings({
                    ...slicingSettings,
                    bottomShellLayers: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2 py-1.5 font-mono text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-600 dark:text-slate-400">Infill (%)</span>
            <input
              type="number"
              min="0"
              max="100"
              step="5"
              value={slicingSettings.infillDensityPct}
              onChange={(e) =>
                onChangeSlicingSettings({
                  ...slicingSettings,
                  infillDensityPct: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                })
              }
              className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-600 dark:text-slate-400">Infill Pattern</span>
            <select
              value={slicingSettings.infillPattern}
              onChange={(e) =>
                onChangeSlicingSettings({
                  ...slicingSettings,
                  infillPattern: e.target.value as InfillPattern,
                })
              }
              className="w-full rounded-xl border border-slate-300/80 bg-white px-2 py-1.5 text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="gyroid">Gyroid</option>
              <option value="grid">Grid</option>
              <option value="rectilinear">Rectilinear</option>
              <option value="cubic">Cubic</option>
              <option value="honeycomb">Honeycomb</option>
              <option value="triangles">Triangles</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-600 dark:text-slate-400">Supports</span>
            <select
              value={slicingSettings.supportMode}
              onChange={(e) =>
                onChangeSlicingSettings({
                  ...slicingSettings,
                  supportMode: e.target.value as SupportMode,
                })
              }
              className="w-full rounded-xl border border-slate-300/80 bg-white px-2 py-1.5 text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="none">None</option>
              <option value="buildplate">On Build Plate Only</option>
              <option value="everywhere">Everywhere</option>
              <option value="organic">Organic / Tree</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-600 dark:text-slate-400">Bed Adhesion</span>
            <select
              value={slicingSettings.adhesionMode}
              onChange={(e) =>
                onChangeSlicingSettings({
                  ...slicingSettings,
                  adhesionMode: e.target.value as AdhesionMode,
                })
              }
              className="w-full rounded-xl border border-slate-300/80 bg-white px-2 py-1.5 text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="skirt">Skirt</option>
              <option value="brim">Brim</option>
              <option value="raft">Raft</option>
              <option value="none">None</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-600 dark:text-slate-400">Print Speed (mm/s)</span>
            <input
              type="number"
              min="5"
              max="600"
              value={slicingSettings.printSpeedMmS}
              onChange={(e) =>
                onChangeSlicingSettings({
                  ...slicingSettings,
                  printSpeedMmS: Math.max(5, Number(e.target.value) || 60),
                })
              }
              className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="flex items-end gap-2 pb-1.5 text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={slicingSettings.spiralVase}
              onChange={(e) =>
                onChangeSlicingSettings({
                  ...slicingSettings,
                  spiralVase: e.target.checked,
                })
              }
              className="accent-sky-500"
            />
            <span>Spiral Vase Mode</span>
          </label>
        </div>

        {/* Compatibility Issues */}
        {compatibilityIssues.length > 0 && (
          <div className="mt-3 space-y-1.5">
            {compatibilityIssues.map((issue) => (
              <div
                key={issue.code}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                  issue.severity === 'error'
                    ? 'border-rose-400/45 bg-rose-500/15 text-rose-800 dark:text-rose-200'
                    : 'border-amber-400/40 bg-amber-500/15 text-amber-800 dark:text-amber-200'
                }`}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{issue.message}</span>
              </div>
            ))}
          </div>
        )}

        {/* Active / Latest Slice Job Status */}
        {activeSliceJob && (
          <div className="mt-3 rounded-2xl border border-slate-300/80 bg-slate-100/70 p-3 text-xs dark:border-sky-200/15 dark:bg-slate-950/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {activeSliceJob.stageLabel}
                </span>
                <span className="ml-2 font-mono text-[11px] uppercase text-slate-500 dark:text-slate-400">
                  [{activeSliceJob.status}]
                </span>
              </div>
              {activeSliceJob.status === 'completed' && (
                <button
                  type="button"
                  onClick={() => onOpenPreview(activeSliceJob.id)}
                  className="rounded-xl bg-emerald-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  Open Print Preview
                </button>
              )}
            </div>
            <div className="mt-2">
              <ProgressRail
                value={activeSliceJob.progressPct}
                tone={
                  activeSliceJob.status === 'completed'
                    ? 'emerald'
                    : activeSliceJob.status === 'failed' || activeSliceJob.status === 'engine_unavailable'
                      ? 'rose'
                      : activeSliceJob.status === 'cancelled'
                        ? 'amber'
                        : 'cyan'
                }
              />
            </div>
            {activeSliceJob.error && (
              <div className="mt-2 text-rose-600 dark:text-rose-300">{activeSliceJob.error}</div>
            )}
            {activeSliceJob.logs.length > 0 && (
              <pre className="mt-2 max-h-24 overflow-y-auto rounded-xl bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
                {activeSliceJob.logs.slice(-10).join('\n')}
              </pre>
            )}
          </div>
        )}
      </GlassSurface>

      {/* Generic Printer Hardware & Material Profile Editors */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {/* Printer Hardware Profile Editor */}
        <GlassSurface className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionHeader
              title="Printer Hardware Profile"
              meta={activePrinterProfile.isBuiltin ? 'Built-in Preset' : 'Custom Profile'}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleDuplicateHardwareProfile()}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300/80 bg-white/70 px-2.5 py-1 text-[11px] font-medium text-slate-800 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
              >
                <Copy className="h-3 w-3" />
                <span>Clone</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadJsonFile(
                    `${activePrinterProfile.name.replace(/\s+/g, '_')}.json`,
                    activePrinterProfile
                  )
                }
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300/80 bg-white/70 px-2.5 py-1 text-[11px] font-medium text-slate-800 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
              >
                <Download className="h-3 w-3" />
                <span>Export</span>
              </button>
              <input
                ref={importHwRef}
                type="file"
                accept=".json"
                onChange={(e) => void handleImportProfileJson(e.target.files?.[0], 'printer')}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => importHwRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300/80 bg-white/70 px-2.5 py-1 text-[11px] font-medium text-slate-800 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
              >
                <Upload className="h-3 w-3" />
                <span>Import</span>
              </button>
              {!activePrinterProfile.isBuiltin && (
                <button
                  type="button"
                  onClick={() => void handleDeleteHardwareProfile()}
                  className="rounded-xl border border-rose-400/35 bg-rose-500/10 p-1.5 text-rose-600 dark:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <select
            value={activePrinterProfile.id}
            onChange={(e) => onSelectPrinterProfile(e.target.value)}
            className="w-full rounded-xl border border-slate-300/80 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
          >
            {printerProfiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.buildVolumeMm.x}×{p.buildVolumeMm.y}×{p.buildVolumeMm.z} mm)
              </option>
            ))}
          </select>

          <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
            <label className="col-span-2 space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Profile Name</span>
              <input
                type="text"
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.name}
                onChange={(e) => setHwDraft({ ...hwDraft, name: e.target.value })}
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Slicer Engine</span>
              <select
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.slicerEngine}
                onChange={(e) =>
                  setHwDraft({ ...hwDraft, slicerEngine: e.target.value as SupportedSlicerEngineId })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2 py-1.5 text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="prusaslicer">PrusaSlicer</option>
                <option value="orcaslicer">OrcaSlicer</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Bed X (mm)</span>
              <input
                type="number"
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.buildVolumeMm.x}
                onChange={(e) =>
                  setHwDraft({
                    ...hwDraft,
                    buildVolumeMm: { ...hwDraft.buildVolumeMm, x: Number(e.target.value) || 220 },
                  })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Bed Y (mm)</span>
              <input
                type="number"
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.buildVolumeMm.y}
                onChange={(e) =>
                  setHwDraft({
                    ...hwDraft,
                    buildVolumeMm: { ...hwDraft.buildVolumeMm, y: Number(e.target.value) || 220 },
                  })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Max Z (mm)</span>
              <input
                type="number"
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.buildVolumeMm.z}
                onChange={(e) =>
                  setHwDraft({
                    ...hwDraft,
                    buildVolumeMm: { ...hwDraft.buildVolumeMm, z: Number(e.target.value) || 250 },
                  })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Nozzle (mm)</span>
              <input
                type="number"
                step="0.05"
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.nozzleDiameterMm}
                onChange={(e) =>
                  setHwDraft({ ...hwDraft, nozzleDiameterMm: Number(e.target.value) || 0.4 })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Max Nozzle °C</span>
              <input
                type="number"
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.maxNozzleTempC}
                onChange={(e) =>
                  setHwDraft({ ...hwDraft, maxNozzleTempC: Number(e.target.value) || 260 })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Max Bed °C</span>
              <input
                type="number"
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.maxBedTempC}
                onChange={(e) =>
                  setHwDraft({ ...hwDraft, maxBedTempC: Number(e.target.value) || 100 })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Motion System</span>
              <select
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.motionSystem}
                onChange={(e) =>
                  setHwDraft({ ...hwDraft, motionSystem: e.target.value as MotionSystemType })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2 py-1.5 text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="bed-slinger">Bed-Slinger</option>
                <option value="corexy">CoreXY</option>
                <option value="cartesian">Cartesian</option>
                <option value="delta">Delta</option>
              </select>
            </label>

            <label className="col-span-2 space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">
                Linked Jarvis Printer (optional)
              </span>
              <select
                disabled={activePrinterProfile.isBuiltin}
                value={hwDraft.compatiblePrinterId ?? ''}
                onChange={(e) =>
                  setHwDraft({ ...hwDraft, compatiblePrinterId: e.target.value || null })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2 py-1.5 text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="">Any Compatible FFF Printer</option>
                {connectedPrinters.map((p) => (
                  <option key={p.profile.id} value={p.profile.id}>
                    {p.profile.name} ({p.profile.host})
                  </option>
                ))}
              </select>
            </label>
          </div>

          {!activePrinterProfile.isBuiltin ? (
            <button
              type="button"
              disabled={savingProfile}
              onClick={() => void handleSaveHardwareProfile()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              <span>Save Hardware Profile</span>
            </button>
          ) : (
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Built-in presets are locked for safety. Click <strong>Clone</strong> to customize bed size, nozzle, or G-code hooks.
            </div>
          )}
        </GlassSurface>

        {/* Material Profile Editor */}
        <GlassSurface className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionHeader
              title="Filament & Material Profile"
              meta={activeMaterialProfile.isBuiltin ? 'Built-in Preset' : 'Custom Material'}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleDuplicateMaterialProfile()}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300/80 bg-white/70 px-2.5 py-1 text-[11px] font-medium text-slate-800 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
              >
                <Copy className="h-3 w-3" />
                <span>Clone</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadJsonFile(
                    `${activeMaterialProfile.name.replace(/\s+/g, '_')}.json`,
                    activeMaterialProfile
                  )
                }
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300/80 bg-white/70 px-2.5 py-1 text-[11px] font-medium text-slate-800 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
              >
                <Download className="h-3 w-3" />
                <span>Export</span>
              </button>
              <input
                ref={importMatRef}
                type="file"
                accept=".json"
                onChange={(e) => void handleImportProfileJson(e.target.files?.[0], 'material')}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => importMatRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-300/80 bg-white/70 px-2.5 py-1 text-[11px] font-medium text-slate-800 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
              >
                <Upload className="h-3 w-3" />
                <span>Import</span>
              </button>
              {!activeMaterialProfile.isBuiltin && (
                <button
                  type="button"
                  onClick={() => void handleDeleteMaterialProfile()}
                  className="rounded-xl border border-rose-400/35 bg-rose-500/10 p-1.5 text-rose-600 dark:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <select
            value={activeMaterialProfile.id}
            onChange={(e) => onSelectMaterialProfile(e.target.value)}
            className="w-full rounded-xl border border-slate-300/80 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
          >
            {materialProfiles.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.nozzleTempC}°C / {m.bedTempC}°C)
              </option>
            ))}
          </select>

          <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-3">
            <label className="col-span-2 space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Material Name</span>
              <input
                type="text"
                disabled={activeMaterialProfile.isBuiltin}
                value={matDraft.name}
                onChange={(e) => setMatDraft({ ...matDraft, name: e.target.value })}
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Polymer Family</span>
              <select
                disabled={activeMaterialProfile.isBuiltin}
                value={matDraft.materialType}
                onChange={(e) =>
                  setMatDraft({ ...matDraft, materialType: e.target.value as MaterialFamily })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2 py-1.5 text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="PLA">PLA</option>
                <option value="PETG">PETG</option>
                <option value="ABS">ABS</option>
                <option value="ASA">ASA</option>
                <option value="TPU">TPU</option>
                <option value="NYLON">Nylon</option>
                <option value="OTHER">Other</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Nozzle °C</span>
              <input
                type="number"
                disabled={activeMaterialProfile.isBuiltin}
                value={matDraft.nozzleTempC}
                onChange={(e) =>
                  setMatDraft({ ...matDraft, nozzleTempC: Number(e.target.value) || 200 })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Bed °C</span>
              <input
                type="number"
                disabled={activeMaterialProfile.isBuiltin}
                value={matDraft.bedTempC}
                onChange={(e) =>
                  setMatDraft({ ...matDraft, bedTempC: Number(e.target.value) || 60 })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Max Fan (%)</span>
              <input
                type="number"
                disabled={activeMaterialProfile.isBuiltin}
                value={matDraft.coolingMaxPct}
                onChange={(e) =>
                  setMatDraft({ ...matDraft, coolingMaxPct: Number(e.target.value) || 0 })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Retract (mm)</span>
              <input
                type="number"
                step="0.1"
                disabled={activeMaterialProfile.isBuiltin}
                value={matDraft.retractionLengthMm}
                onChange={(e) =>
                  setMatDraft({ ...matDraft, retractionLengthMm: Number(e.target.value) || 0.8 })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Cost / kg ($)</span>
              <input
                type="number"
                step="0.5"
                disabled={activeMaterialProfile.isBuiltin}
                value={matDraft.costPerKg}
                onChange={(e) =>
                  setMatDraft({ ...matDraft, costPerKg: Number(e.target.value) || 20 })
                }
                className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 font-mono text-slate-900 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Preview Color</span>
              <input
                type="color"
                disabled={activeMaterialProfile.isBuiltin}
                value={matDraft.colorHex}
                onChange={(e) => setMatDraft({ ...matDraft, colorHex: e.target.value })}
                className="h-8 w-full cursor-pointer rounded-xl border border-slate-300/80 bg-white px-1 py-0.5 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900"
              />
            </label>
          </div>

          {!activeMaterialProfile.isBuiltin ? (
            <button
              type="button"
              disabled={savingProfile}
              onClick={() => void handleSaveMaterialProfile()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>Save Material Profile</span>
            </button>
          ) : (
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Built-in filament presets are read-only. Click <strong>Clone</strong> to tune temps, cooling, retraction, or spool price.
            </div>
          )}
        </GlassSurface>
      </div>
    </div>
  );
}
