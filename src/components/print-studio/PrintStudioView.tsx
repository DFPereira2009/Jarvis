import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Compass,
  Copy,
  CopyPlus,
  Eye,
  EyeOff,
  FileCode2,
  FolderKanban,
  Loader2,
  Play,
  Plus,
  Printer,
  RotateCcw,
  Save,
  Sliders,
  Square,
  Trash2,
} from 'lucide-react';
import type { PrinterProtocolInfo } from '../../shared/configTypes';
import type {
  BuildPlateObject,
  CatalogProviderStatus,
  PrintStudioOverview,
  PrintStudioProject,
  SliceJobRecord,
  SlicerEngineInfo,
  SlicingSettings,
  StudioModelAsset,
} from '../../shared/printStudioTypes';
import type { PrinterRuntimeSnapshot } from '../../shared/types';
import {
  autoArrangeBuildPlateObjects,
  computeTransformedExtent,
  createDefaultSlicingSettings,
  validateBuildPlateLayout,
} from '../../shared/printStudioMath';
import { apiFetch } from '../../utils/apiClient';
import { PrintersView } from '../PrintersView';
import { GlassSurface, ProgressRail, SectionHeader } from '../ui/GlassPrimitives';
import { BuildPlateViewport } from './BuildPlateViewport';
import { CatalogDiscoveryTab } from './CatalogDiscoveryTab';
import { ModelsLibraryTab } from './ModelsLibraryTab';
import { PrintPreviewAndDispatchTab } from './PrintPreviewAndDispatchTab';
import { ProfilesAndSlicingTab } from './ProfilesAndSlicingTab';

export type StudioSubTab =
  | 'plate'
  | 'discover'
  | 'library'
  | 'profiles'
  | 'preview'
  | 'printers';

interface PrintStudioViewProps {
  printers: PrinterRuntimeSnapshot[];
  protocols: PrinterProtocolInfo[];
  lanAuthorized: boolean;
  onPrintersChange: (next: PrinterRuntimeSnapshot[]) => void;
  onConfigRefresh?: () => Promise<void>;
}

const STUDIO_TABS: Array<{
  id: StudioSubTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'plate', label: 'Build Plate', icon: Box },
  { id: 'discover', label: 'Discover Models', icon: Compass },
  { id: 'library', label: 'My 3D Models', icon: FolderKanban },
  { id: 'profiles', label: 'Slicing & Profiles', icon: Sliders },
  { id: 'preview', label: 'Print Preview', icon: FileCode2 },
  { id: 'printers', label: 'Printer Queue & Status', icon: Printer },
];

export function PrintStudioView({
  printers,
  protocols,
  lanAuthorized,
  onPrintersChange,
  onConfigRefresh,
}: PrintStudioViewProps) {
  const [subTab, setSubTab] = useState<StudioSubTab>('plate');
  const [overview, setOverview] = useState<PrintStudioOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'amber' | 'rose' } | null>(null);

  // Active workspace editing state
  const [activeProjectId, setActiveProjectId] = useState<string>('');
  const [projectName, setProjectName] = useState('Starter Build Plate');
  const [printerProfileId, setPrinterProfileId] = useState('');
  const [materialProfileId, setMaterialProfileId] = useState('');
  const [targetPrinterId, setTargetPrinterId] = useState<string | null>(null);
  const [objects, setObjects] = useState<BuildPlateObject[]>([]);
  const [slicingSettings, setSlicingSettings] = useState<SlicingSettings>(createDefaultSlicingSettings);
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [savingProject, setSavingProject] = useState(false);

  // Active slicing & preview state
  const [activeSliceJob, setActiveSliceJob] = useState<SliceJobRecord | null>(null);
  const [previewJobId, setPreviewJobId] = useState<string | null>(null);
  const [previewGcodeAssetId, setPreviewGcodeAssetId] = useState<string | null>(null);

  const showNotice = useCallback((text: string, tone: 'ok' | 'amber' | 'rose') => {
    setNotice({ text, tone });
  }, []);

  const applyProjectToWorkspace = useCallback((project: PrintStudioProject) => {
    setActiveProjectId(project.id);
    setProjectName(project.name);
    setPrinterProfileId(project.printerHardwareProfileId);
    setMaterialProfileId(project.materialProfileId);
    setTargetPrinterId(project.targetPrinterId);
    setObjects(project.objects);
    setSlicingSettings(project.slicingSettings);
    setSelectedInstanceId(project.objects[0]?.instanceId ?? null);
    setDirty(false);
    if (project.lastSliceJobId) {
      setPreviewJobId(project.lastSliceJobId);
    }
  }, []);

  const loadOverview = useCallback(
    async (preserveCurrentProjectSelection = true) => {
      try {
        const resp = await apiFetch('/api/print-studio/overview');
        if (!resp.ok) {
          showNotice('Could not load 3D Print Studio workspace.', 'rose');
          return;
        }
        const data = (await resp.json()) as PrintStudioOverview;
        setOverview(data);

        const targetProj =
          preserveCurrentProjectSelection && activeProjectId
            ? data.projects.find((p) => p.id === activeProjectId) ?? data.projects[0]
            : data.projects[0];
        if (targetProj && (!preserveCurrentProjectSelection || !activeProjectId)) {
          applyProjectToWorkspace(targetProj);
        }
        const completed = data.sliceJobs.find((j) => j.status === 'completed');
        if (completed && !previewJobId && !previewGcodeAssetId) {
          setPreviewJobId(completed.id);
        }
      } finally {
        setLoading(false);
      }
    },
    [activeProjectId, applyProjectToWorkspace, previewGcodeAssetId, previewJobId, showNotice]
  );

  useEffect(() => {
    void loadOverview(false);
    // Initial hydration only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll active slice job while preparing / slicing / validating
  useEffect(() => {
    if (
      !activeSliceJob ||
      (activeSliceJob.status !== 'queued' &&
        activeSliceJob.status !== 'preparing' &&
        activeSliceJob.status !== 'slicing' &&
        activeSliceJob.status !== 'validating')
    ) {
      return;
    }

    const timer = window.setInterval(async () => {
      try {
        const resp = await apiFetch(`/api/print-studio/slicer/jobs/${activeSliceJob.id}`);
        if (!resp.ok) return;
        const data = (await resp.json()) as { job?: SliceJobRecord };
        if (!data.job) return;
        setActiveSliceJob(data.job);
        if (data.job.status === 'completed') {
          setPreviewJobId(data.job.id);
          setPreviewGcodeAssetId(null);
          showNotice('Slicing completed! Inspect layers in Print Preview.', 'ok');
          void loadOverview(true);
        } else if (
          data.job.status === 'failed' ||
          data.job.status === 'cancelled' ||
          data.job.status === 'engine_unavailable'
        ) {
          showNotice(data.job.error || `Slicing ended (${data.job.status}).`, 'amber');
          void loadOverview(true);
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 400);

    return () => window.clearInterval(timer);
  }, [activeSliceJob, loadOverview, showNotice]);

  const activePrinterProfile = useMemo(() => {
    const list = overview?.printerProfiles ?? [];
    return list.find((p) => p.id === printerProfileId) ?? list[0];
  }, [overview?.printerProfiles, printerProfileId]);

  const activeMaterialProfile = useMemo(() => {
    const list = overview?.materialProfiles ?? [];
    return list.find((m) => m.id === materialProfileId) ?? list[0];
  }, [overview?.materialProfiles, materialProfileId]);

  const plateValidation = useMemo(() => {
    if (!activePrinterProfile) {
      return {
        valid: true,
        outOfBoundsIds: [],
        floatingIds: [],
        collisions: [],
        warnings: [],
      };
    }
    return validateBuildPlateLayout(objects, activePrinterProfile);
  }, [activePrinterProfile, objects]);

  const compatibilityIssues = useMemo(() => {
    if (!activePrinterProfile || !activeMaterialProfile) return [];
    const issues: Array<{ severity: 'error' | 'warning'; code: string; message: string }> = [];
    if (
      activeMaterialProfile.nozzleTempC > activePrinterProfile.maxNozzleTempC ||
      activeMaterialProfile.nozzleFirstLayerC > activePrinterProfile.maxNozzleTempC
    ) {
      issues.push({
        severity: 'error',
        code: 'NOZZLE_TEMP_EXCEEDS_LIMIT',
        message: `${activeMaterialProfile.name} nozzle temp exceeds ${activePrinterProfile.name} max (${activePrinterProfile.maxNozzleTempC}°C).`,
      });
    }
    if (
      activeMaterialProfile.bedTempC > activePrinterProfile.maxBedTempC ||
      activeMaterialProfile.bedFirstLayerC > activePrinterProfile.maxBedTempC
    ) {
      issues.push({
        severity: 'error',
        code: 'BED_TEMP_EXCEEDS_LIMIT',
        message: `${activeMaterialProfile.name} bed temp exceeds ${activePrinterProfile.name} max (${activePrinterProfile.maxBedTempC}°C).`,
      });
    }
    if (slicingSettings.layerHeightMm > activePrinterProfile.nozzleDiameterMm * 0.8) {
      issues.push({
        severity: 'error',
        code: 'LAYER_HEIGHT_EXCEEDS_NOZZLE',
        message: `Layer height (${slicingSettings.layerHeightMm} mm) exceeds 80% of ${activePrinterProfile.nozzleDiameterMm} mm nozzle.`,
      });
    }
    return issues;
  }, [activeMaterialProfile, activePrinterProfile, slicingSettings.layerHeightMm]);

  const selectedObject = useMemo(
    () => objects.find((o) => o.instanceId === selectedInstanceId) ?? null,
    [objects, selectedInstanceId]
  );

  const persistActiveProject = async (overrideObjects?: BuildPlateObject[]) => {
    if (!activeProjectId) return;
    setSavingProject(true);
    try {
      const resp = await apiFetch(`/api/print-studio/projects/${activeProjectId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: projectName,
          printerHardwareProfileId: printerProfileId,
          materialProfileId,
          targetPrinterId,
          objects: overrideObjects ?? objects,
          slicingSettings,
        }),
      });
      const data = (await resp.json()) as { project?: PrintStudioProject; error?: string };
      if (!resp.ok || !data.project) {
        showNotice(data.error || 'Failed to save Print Studio project.', 'rose');
        return;
      }
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              projects: prev.projects.map((p) => (p.id === data.project!.id ? data.project! : p)),
            }
          : prev
      );
      setDirty(false);
    } finally {
      setSavingProject(false);
    }
  };

  const addModelAssetToPlate = useCallback(
    (asset: StudioModelAsset) => {
      if (asset.format === 'gcode') {
        setPreviewJobId(null);
        setPreviewGcodeAssetId(asset.id);
        setSubTab('preview');
        return;
      }
      const instanceId = `obj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const offsetCount = objects.length;
      const newObj: BuildPlateObject = {
        instanceId,
        assetId: asset.id,
        name: asset.name,
        visible: true,
        positionMm: {
          x: offsetCount === 0 ? 0 : ((offsetCount % 3) - 1) * 45,
          y: offsetCount === 0 ? 0 : Math.floor(offsetCount / 3) * 45,
          z: 0,
        },
        rotationDeg: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        uniformScale: true,
        baseDimensionsMm: asset.dimensionsMm,
      };
      const nextObjects = [...objects, newObj];
      setObjects(nextObjects);
      setSelectedInstanceId(instanceId);
      setDirty(true);
      setSubTab('plate');
    },
    [objects]
  );

  const handleUpdateObject = useCallback((instanceId: string, patch: Partial<BuildPlateObject>) => {
    setObjects((prev) =>
      prev.map((obj) => (obj.instanceId === instanceId ? { ...obj, ...patch } : obj))
    );
    setDirty(true);
  }, []);

  const handleDuplicateObject = (obj: BuildPlateObject) => {
    const ext = computeTransformedExtent(obj.baseDimensionsMm, obj.rotationDeg, obj.scale);
    const clone: BuildPlateObject = {
      ...obj,
      instanceId: `obj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${obj.name} Copy`,
      positionMm: {
        x: Number((obj.positionMm.x + ext.x + 8).toFixed(1)),
        y: obj.positionMm.y,
        z: obj.positionMm.z,
      },
    };
    setObjects((prev) => [...prev, clone]);
    setSelectedInstanceId(clone.instanceId);
    setDirty(true);
  };

  const handleDeleteObject = (instanceId: string) => {
    setObjects((prev) => prev.filter((o) => o.instanceId !== instanceId));
    if (selectedInstanceId === instanceId) {
      setSelectedInstanceId(null);
    }
    setDirty(true);
  };

  const handleAutoArrange = () => {
    if (!activePrinterProfile) return;
    const arranged = autoArrangeBuildPlateObjects(objects, activePrinterProfile.buildVolumeMm);
    setObjects(arranged);
    setDirty(true);
    showNotice('Auto-arranged visible parts onto build plate and dropped all to Z = 0.', 'ok');
  };

  const handleStartSlice = async () => {
    if (!activePrinterProfile || !activeMaterialProfile) return;
    await persistActiveProject();
    const resp = await apiFetch('/api/print-studio/slicer/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: activeProjectId || null,
        jobName: projectName,
        engineId: activePrinterProfile.slicerEngine,
        printerHardwareProfileId: activePrinterProfile.id,
        materialProfileId: activeMaterialProfile.id,
        settings: slicingSettings,
        objects,
      }),
    });
    const data = (await resp.json()) as { job?: SliceJobRecord; error?: string };
    if (!resp.ok || !data.job) {
      showNotice(data.error || 'Could not start slicing.', 'rose');
      return;
    }
    setActiveSliceJob(data.job);
    if (data.job.status === 'engine_unavailable') {
      showNotice(
        data.job.error ||
          'No external slicer executable detected. Configure PrusaSlicer or OrcaSlicer in Slicing & Profiles.',
        'amber'
      );
      setSubTab('profiles');
    } else {
      showNotice(`Started ${data.job.engineId} slicing job…`, 'ok');
    }
  };

  const handleCancelSlice = async (jobId: string) => {
    const resp = await apiFetch(`/api/print-studio/slicer/jobs/${jobId}/cancel`, {
      method: 'POST',
    });
    if (resp.ok) {
      const data = (await resp.json()) as { job?: SliceJobRecord };
      if (data.job) setActiveSliceJob(data.job);
      showNotice('Slicing job cancelled.', 'amber');
    }
  };

  const handleCreateProject = async () => {
    const resp = await apiFetch('/api/print-studio/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `Build Plate ${(overview?.projects.length ?? 0) + 1}`,
        printerHardwareProfileId: printerProfileId,
        materialProfileId,
        targetPrinterId,
      }),
    });
    const data = (await resp.json()) as { project?: PrintStudioProject; error?: string };
    if (!resp.ok || !data.project) {
      showNotice(data.error || 'Failed to create project.', 'rose');
      return;
    }
    await loadOverview(false);
    applyProjectToWorkspace(data.project);
    showNotice(`Created project "${data.project.name}".`, 'ok');
  };

  const handleDuplicateProject = async () => {
    if (!activeProjectId) return;
    await persistActiveProject();
    const resp = await apiFetch(`/api/print-studio/projects/${activeProjectId}/duplicate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `${projectName} (Copy)` }),
    });
    const data = (await resp.json()) as { project?: PrintStudioProject; error?: string };
    if (!resp.ok || !data.project) {
      showNotice(data.error || 'Failed to duplicate project.', 'rose');
      return;
    }
    await loadOverview(false);
    applyProjectToWorkspace(data.project);
    showNotice(`Duplicated project "${data.project.name}".`, 'ok');
  };

  const handleDeleteProject = async () => {
    if (!activeProjectId) return;
    const resp = await apiFetch(`/api/print-studio/projects/${activeProjectId}`, {
      method: 'DELETE',
    });
    if (!resp.ok) {
      const data = (await resp.json()) as { error?: string };
      showNotice(data.error || 'Could not delete project.', 'rose');
      return;
    }
    await loadOverview(false);
    showNotice('Deleted Print Studio project.', 'ok');
  };

  if (loading || !overview || !activePrinterProfile || !activeMaterialProfile) {
    return (
      <GlassSurface className="flex items-center justify-center p-10 text-xs text-slate-600 dark:text-slate-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
        <span>Initializing Jarvis 3D Print Studio…</span>
      </GlassSurface>
    );
  }

  const isSlicing =
    activeSliceJob?.status === 'queued' ||
    activeSliceJob?.status === 'preparing' ||
    activeSliceJob?.status === 'slicing' ||
    activeSliceJob?.status === 'validating';

  const canQuickSlice =
    objects.some((o) => o.visible) &&
    plateValidation.outOfBoundsIds.length === 0 &&
    compatibilityIssues.every((i) => i.severity !== 'error') &&
    !isSlicing;

  return (
    <div className="space-y-4">
      {/* Studio Workspace Header & Sub-Tab Navigation */}
      <GlassSurface className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold tracking-tight text-slate-950 dark:text-slate-100">
              Jarvis 3D Print Studio
            </h1>
            <div className="text-xs text-slate-600 dark:text-slate-400">
              Model Discovery, Interactive Build Plate, External CLI Slicing &amp; LAN Printer Control
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={activeProjectId}
              onChange={(e) => {
                const proj = overview.projects.find((p) => p.id === e.target.value);
                if (proj) applyProjectToWorkspace(proj);
              }}
              className="rounded-xl border border-slate-300/80 bg-white px-3 py-1.5 text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            >
              {overview.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  Project: {p.name}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => void persistActiveProject()}
              disabled={savingProject}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-medium transition-colors ${
                dirty
                  ? 'border-sky-400 bg-sky-500 text-slate-950 hover:bg-sky-400'
                  : 'border-slate-300/80 bg-white/70 text-slate-800 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200'
              }`}
            >
              <Save className="h-3.5 w-3.5" />
              <span>{dirty ? 'Save*' : 'Saved'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCreateProject()}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-300/80 bg-white/70 px-2.5 py-1.5 text-slate-800 hover:border-sky-400/50 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
              title="New Project"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDuplicateProject()}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-300/80 bg-white/70 px-2.5 py-1.5 text-slate-800 hover:border-sky-400/50 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
              title="Duplicate Project"
            >
              <CopyPlus className="h-3.5 w-3.5" />
            </button>
            {overview.projects.length > 1 && (
              <button
                type="button"
                onClick={() => void handleDeleteProject()}
                className="rounded-xl border border-rose-400/35 bg-rose-500/10 p-1.5 text-rose-600 dark:text-rose-300"
                title="Delete Project"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Sub-Tabs */}
        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-300/60 pt-3 dark:border-sky-200/10">
          {STUDIO_TABS.map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? 'border-sky-400/60 bg-sky-500/18 text-sky-800 dark:text-sky-200'
                    : 'border-transparent bg-slate-200/55 text-slate-700 hover:bg-slate-200 dark:bg-slate-900/55 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </GlassSurface>

      {notice && (
        <div
          className={`flex items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 text-xs ${
            notice.tone === 'ok'
              ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200'
              : notice.tone === 'amber'
                ? 'border-amber-400/40 bg-amber-500/15 text-amber-900 dark:text-amber-200'
                : 'border-rose-400/45 bg-rose-500/15 text-rose-900 dark:text-rose-200'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* TAB 1: Interactive 3D Build Plate Studio */}
      {subTab === 'plate' && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[270px_minmax(0,1fr)_310px]">
          {/* Left Panel: Plate Objects & Quick Model Add */}
          <GlassSurface className="space-y-3 p-3.5 text-xs">
            <SectionHeader title="Build Plate Objects" meta={`${objects.length}`} />

            {objects.length === 0 ? (
              <div className="space-y-2 rounded-xl border border-slate-300/60 bg-slate-100/60 p-3 text-slate-600 dark:border-sky-200/10 dark:bg-slate-900/45 dark:text-slate-400">
                <div>Your build plate is empty.</div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSubTab('discover')}
                    className="rounded-lg bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950"
                  >
                    Discover Models
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubTab('library')}
                    className="rounded-lg border border-slate-300/80 bg-white/70 px-2.5 py-1 text-[11px] text-slate-800 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-200"
                  >
                    Import STL/3MF
                  </button>
                </div>
              </div>
            ) : (
              <div className="max-h-72 space-y-1.5 overflow-y-auto">
                {objects.map((obj) => {
                  const selected = obj.instanceId === selectedInstanceId;
                  const out = plateValidation.outOfBoundsIds.includes(obj.instanceId);
                  return (
                    <div
                      key={obj.instanceId}
                      onClick={() => setSelectedInstanceId(obj.instanceId)}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border p-2 transition-colors ${
                        selected
                          ? 'border-sky-400/60 bg-sky-500/15'
                          : 'border-slate-300/60 bg-white/50 hover:bg-white/80 dark:border-sky-200/10 dark:bg-slate-900/45 dark:hover:bg-slate-900'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-slate-900 dark:text-slate-100">
                          {obj.name}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                          {out ? (
                            <span className="text-rose-500 dark:text-rose-300">Out of bounds</span>
                          ) : (
                            `(${obj.positionMm.x.toFixed(0)}, ${obj.positionMm.y.toFixed(0)}, ${obj.positionMm.z.toFixed(0)}) mm`
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleUpdateObject(obj.instanceId, { visible: !obj.visible });
                          }}
                          className="rounded-lg p-1 text-slate-500 hover:text-sky-400"
                          title={obj.visible ? 'Hide' : 'Show'}
                        >
                          {obj.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDuplicateObject(obj);
                          }}
                          className="rounded-lg p-1 text-slate-500 hover:text-sky-400"
                          title="Duplicate on plate"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteObject(obj.instanceId);
                          }}
                          className="rounded-lg p-1 text-slate-500 hover:text-rose-400"
                          title="Remove from plate"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Quick Add from Library */}
            <div className="border-t border-slate-300/60 pt-2.5 dark:border-sky-200/10">
              <SectionHeader title="Quick Add from Library" />
              <div className="mt-2 max-h-44 space-y-1 overflow-y-auto">
                {overview.models
                  .filter((m) => m.format !== 'gcode')
                  .slice(0, 8)
                  .map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => addModelAssetToPlate(m)}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-300/60 bg-white/50 px-2.5 py-1.5 text-left text-[11px] hover:border-sky-400/50 dark:border-sky-200/10 dark:bg-slate-900/45"
                    >
                      <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                        {m.name}
                      </span>
                      <Plus className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                    </button>
                  ))}
                {overview.models.filter((m) => m.format !== 'gcode').length === 0 && (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Use Discover Models to generate a calibration cube or import STL/3MF files.
                  </div>
                )}
              </div>
            </div>
          </GlassSurface>

          {/* Center Canvas: Interactive 3D Build Plate Viewport */}
          <div className="space-y-3">
            <BuildPlateViewport
              mode="plate"
              printerProfile={activePrinterProfile}
              materialColorHex={activeMaterialProfile.colorHex}
              objects={objects}
              assets={overview.models}
              selectedInstanceId={selectedInstanceId}
              validation={plateValidation}
              onSelectObject={setSelectedInstanceId}
              onUpdateObject={handleUpdateObject}
              onDropSelectedToBed={() => {
                if (!selectedObject) return;
                handleUpdateObject(selectedObject.instanceId, {
                  positionMm: { ...selectedObject.positionMm, z: 0 },
                });
              }}
              onCenterSelected={() => {
                if (!selectedObject) return;
                handleUpdateObject(selectedObject.instanceId, {
                  positionMm: { x: 0, y: 0, z: selectedObject.positionMm.z },
                });
              }}
              onAutoArrange={handleAutoArrange}
              onResetSelectedTransform={() => {
                if (!selectedObject) return;
                handleUpdateObject(selectedObject.instanceId, {
                  positionMm: { x: 0, y: 0, z: 0 },
                  rotationDeg: { x: 0, y: 0, z: 0 },
                  scale: { x: 1, y: 1, z: 1 },
                });
              }}
            />

            {/* Validation Warnings Strip */}
            {plateValidation.warnings.length > 0 && (
              <GlassSurface tone="amber" className="space-y-1 p-3 text-xs">
                {plateValidation.warnings.map((w, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{w}</span>
                  </div>
                ))}
              </GlassSurface>
            )}
          </div>

          {/* Right Panel: Selected Object Transform & Quick Slice */}
          <div className="space-y-3">
            <GlassSurface className="space-y-2.5 p-3.5 text-xs">
              <SectionHeader
                title="Transform Inspector"
                action={
                  selectedObject ? (
                    <button
                      type="button"
                      onClick={() =>
                        handleUpdateObject(selectedObject.instanceId, {
                          positionMm: { x: 0, y: 0, z: 0 },
                          rotationDeg: { x: 0, y: 0, z: 0 },
                          scale: { x: 1, y: 1, z: 1 },
                        })
                      }
                      className="text-[11px] text-sky-500 hover:underline"
                    >
                      <RotateCcw className="mr-1 inline h-3 w-3" />
                      Reset
                    </button>
                  ) : undefined
                }
              />

              {!selectedObject ? (
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Click any 3D part on the plate to inspect or adjust exact XYZ position, rotation, and scale.
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {selectedObject.name}
                  </div>

                  {/* Position mm */}
                  <div>
                    <div className="mb-1 text-[10px] font-medium uppercase text-slate-500 dark:text-slate-400">
                      Position (mm from center)
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['x', 'y', 'z'] as const).map((axis) => (
                        <label key={axis} className="space-y-0.5">
                          <span className="block font-mono text-[10px] uppercase text-slate-500">
                            {axis}
                          </span>
                          <input
                            type="number"
                            step="1"
                            value={selectedObject.positionMm[axis]}
                            onChange={(e) =>
                              handleUpdateObject(selectedObject.instanceId, {
                                positionMm: {
                                  ...selectedObject.positionMm,
                                  [axis]: Number(e.target.value) || 0,
                                },
                              })
                            }
                            className="w-full rounded-lg border border-slate-300/80 bg-white px-2 py-1 font-mono text-[11px] text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
                          />
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Rotation deg */}
                  <div>
                    <div className="mb-1 text-[10px] font-medium uppercase text-slate-500 dark:text-slate-400">
                      Rotation (deg)
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['x', 'y', 'z'] as const).map((axis) => (
                        <label key={axis} className="space-y-0.5">
                          <span className="block font-mono text-[10px] uppercase text-slate-500">
                            R{axis}
                          </span>
                          <input
                            type="number"
                            step="15"
                            value={selectedObject.rotationDeg[axis]}
                            onChange={(e) =>
                              handleUpdateObject(selectedObject.instanceId, {
                                rotationDeg: {
                                  ...selectedObject.rotationDeg,
                                  [axis]: Number(e.target.value) || 0,
                                },
                              })
                            }
                            className="w-full rounded-lg border border-slate-300/80 bg-white px-2 py-1 font-mono text-[11px] text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
                          />
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Scale */}
                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-[10px] font-medium uppercase text-slate-500 dark:text-slate-400">
                        Scale Factor
                      </span>
                      <label className="inline-flex items-center gap-1 text-[10px] text-slate-600 dark:text-slate-400">
                        <input
                          type="checkbox"
                          checked={selectedObject.uniformScale}
                          onChange={(e) =>
                            handleUpdateObject(selectedObject.instanceId, {
                              uniformScale: e.target.checked,
                            })
                          }
                          className="accent-sky-500"
                        />
                        Uniform
                      </label>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['x', 'y', 'z'] as const).map((axis) => (
                        <label key={axis} className="space-y-0.5">
                          <span className="block font-mono text-[10px] uppercase text-slate-500">
                            S{axis}
                          </span>
                          <input
                            type="number"
                            step="0.1"
                            min="0.05"
                            max="20"
                            value={selectedObject.scale[axis]}
                            onChange={(e) => {
                              const nextVal = Math.max(0.05, Number(e.target.value) || 1);
                              handleUpdateObject(selectedObject.instanceId, {
                                scale: selectedObject.uniformScale
                                  ? { x: nextVal, y: nextVal, z: nextVal }
                                  : { ...selectedObject.scale, [axis]: nextVal },
                              });
                            }}
                            className="w-full rounded-lg border border-slate-300/80 bg-white px-2 py-1 font-mono text-[11px] text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </GlassSurface>

            {/* Quick Profile & Slice Controls */}
            <GlassSurface className="space-y-2.5 p-3.5 text-xs">
              <SectionHeader title="Print & Slice Setup" />

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                  Printer Hardware Profile
                </span>
                <select
                  value={activePrinterProfile.id}
                  onChange={(e) => {
                    setPrinterProfileId(e.target.value);
                    setDirty(true);
                  }}
                  className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
                >
                  {overview.printerProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">
                  Filament Material
                </span>
                <select
                  value={activeMaterialProfile.id}
                  onChange={(e) => {
                    setMaterialProfileId(e.target.value);
                    setDirty(true);
                  }}
                  className="w-full rounded-xl border border-slate-300/80 bg-white px-2.5 py-1.5 text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
                >
                  {overview.materialProfiles.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.nozzleTempC}°C / {m.bedTempC}°C)
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl border border-slate-300/60 bg-white/50 p-2 font-mono text-[11px] dark:border-sky-200/10 dark:bg-slate-900/45">
                  <div className="text-[10px] text-slate-500">Layer / Infill</div>
                  <div className="text-slate-900 dark:text-slate-100">
                    {slicingSettings.layerHeightMm}mm • {slicingSettings.infillDensityPct}%
                  </div>
                </div>
                <div className="rounded-xl border border-slate-300/60 bg-white/50 p-2 font-mono text-[11px] dark:border-sky-200/10 dark:bg-slate-900/45">
                  <div className="text-[10px] text-slate-500">Supports / Bed</div>
                  <div className="capitalize text-slate-900 dark:text-slate-100">
                    {slicingSettings.supportMode} • {slicingSettings.adhesionMode}
                  </div>
                </div>
              </div>

              {isSlicing && activeSliceJob ? (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between text-[11px] text-sky-400">
                    <span>{activeSliceJob.stageLabel}</span>
                    <span className="font-mono">{activeSliceJob.progressPct}%</span>
                  </div>
                  <ProgressRail value={activeSliceJob.progressPct} />
                  <button
                    type="button"
                    onClick={() => void handleCancelSlice(activeSliceJob.id)}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-500/20 px-3 py-2 font-semibold text-rose-700 hover:bg-rose-500/30 dark:text-rose-200"
                  >
                    <Square className="h-3.5 w-3.5" />
                    <span>Cancel Slicing</span>
                  </button>
                </div>
              ) : (
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    disabled={!canQuickSlice}
                    onClick={() => void handleStartSlice()}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-3 py-2 font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-45"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Slice Now</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubTab('profiles')}
                    className="rounded-xl border border-slate-300/80 bg-white/70 px-3 py-2 font-medium text-slate-800 hover:border-sky-400/50 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200"
                    title="Edit all slicing & profile parameters"
                  >
                    Settings
                  </button>
                </div>
              )}

              {activeSliceJob?.status === 'completed' && (
                <button
                  type="button"
                  onClick={() => {
                    setPreviewJobId(activeSliceJob.id);
                    setPreviewGcodeAssetId(null);
                    setSubTab('preview');
                  }}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  <span>Inspect G-Code &amp; Print</span>
                </button>
              )}
            </GlassSurface>
          </div>
        </div>
      )}

      {/* TAB 2: Discover Models */}
      {subTab === 'discover' && (
        <CatalogDiscoveryTab
          providers={overview.providers}
          onProvidersUpdated={(next: CatalogProviderStatus[]) =>
            setOverview((prev) => (prev ? { ...prev, providers: next } : prev))
          }
          onModelImported={(asset, addToPlate) => {
            setOverview((prev) =>
              prev ? { ...prev, models: [asset, ...prev.models] } : prev
            );
            if (addToPlate) {
              addModelAssetToPlate(asset);
            }
          }}
          onNotice={showNotice}
        />
      )}

      {/* TAB 3: My 3D Models */}
      {subTab === 'library' && (
        <ModelsLibraryTab
          models={overview.models}
          onModelImported={(asset, addToPlate) => {
            setOverview((prev) =>
              prev ? { ...prev, models: [asset, ...prev.models] } : prev
            );
            if (addToPlate) {
              addModelAssetToPlate(asset);
            }
          }}
          onAddModelToPlate={addModelAssetToPlate}
          onInspectGcodeModel={(asset) => {
            setPreviewJobId(null);
            setPreviewGcodeAssetId(asset.id);
            setSubTab('preview');
          }}
          onDeleteModel={async (id) => {
            const resp = await apiFetch(`/api/print-studio/models/${id}`, { method: 'DELETE' });
            if (!resp.ok) {
              showNotice('Could not delete model.', 'rose');
              return;
            }
            setObjects((prev) => prev.filter((o) => o.assetId !== id));
            setOverview((prev) =>
              prev ? { ...prev, models: prev.models.filter((m) => m.id !== id) } : prev
            );
            showNotice('Deleted model from library.', 'ok');
          }}
          onNotice={showNotice}
        />
      )}

      {/* TAB 4: Slicing & Profiles */}
      {subTab === 'profiles' && (
        <ProfilesAndSlicingTab
          engines={overview.engines}
          printerProfiles={overview.printerProfiles}
          materialProfiles={overview.materialProfiles}
          connectedPrinters={printers}
          activePrinterProfile={activePrinterProfile}
          activeMaterialProfile={activeMaterialProfile}
          slicingSettings={slicingSettings}
          compatibilityIssues={compatibilityIssues}
          activeSliceJob={activeSliceJob}
          hasPlateObjects={objects.some((o) => o.visible)}
          onSelectPrinterProfile={(id) => {
            setPrinterProfileId(id);
            setDirty(true);
          }}
          onSelectMaterialProfile={(id) => {
            setMaterialProfileId(id);
            setDirty(true);
          }}
          onChangeSlicingSettings={(next) => {
            setSlicingSettings(next);
            setDirty(true);
          }}
          onProfilesChanged={() => loadOverview(true)}
          onEnginesUpdated={(next: SlicerEngineInfo[]) =>
            setOverview((prev) => (prev ? { ...prev, engines: next } : prev))
          }
          onStartSlice={handleStartSlice}
          onCancelSlice={handleCancelSlice}
          onOpenPreview={(jobId) => {
            setPreviewJobId(jobId);
            setPreviewGcodeAssetId(null);
            setSubTab('preview');
          }}
          onNotice={showNotice}
        />
      )}

      {/* TAB 5: Print Preview & Dispatch */}
      {subTab === 'preview' && (
        <PrintPreviewAndDispatchTab
          sliceJobs={overview.sliceJobs}
          gcodeModels={overview.models.filter((m) => m.format === 'gcode')}
          selectedJobId={previewJobId}
          selectedGcodeAssetId={previewGcodeAssetId}
          activePrinterProfile={activePrinterProfile}
          printers={printers}
          selectedPrinterId={targetPrinterId}
          onSelectPrinterId={(id) => {
            setTargetPrinterId(id);
            setDirty(true);
          }}
          onSelectSource={({ jobId, modelAssetId }) => {
            setPreviewJobId(jobId ?? null);
            setPreviewGcodeAssetId(modelAssetId ?? null);
          }}
          onNotice={showNotice}
          onSwitchToPrintersTab={() => setSubTab('printers')}
        />
      )}

      {/* TAB 6: Printer Queue & Status (Preserves existing PrintersView completely) */}
      {subTab === 'printers' && (
        <PrintersView
          printers={printers}
          protocols={protocols}
          lanAuthorized={lanAuthorized}
          onPrintersChange={onPrintersChange}
          onConfigRefresh={onConfigRefresh}
        />
      )}
    </div>
  );
}
