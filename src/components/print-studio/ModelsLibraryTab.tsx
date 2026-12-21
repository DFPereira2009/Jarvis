import React, { useRef, useState } from 'react';
import {
  Box,
  Eye,
  FileUp,
  Loader2,
  Plus,
  Trash2,
} from 'lucide-react';
import type { StudioModelAsset } from '../../shared/printStudioTypes';
import { GlassSurface, SectionHeader } from '../ui/GlassPrimitives';
import { apiFetch } from '../../utils/apiClient';

interface ModelsLibraryTabProps {
  models: StudioModelAsset[];
  onModelImported: (asset: StudioModelAsset, addToPlate: boolean) => void;
  onAddModelToPlate: (asset: StudioModelAsset) => void;
  onInspectGcodeModel: (asset: StudioModelAsset) => void;
  onDeleteModel: (id: string) => Promise<void>;
  onNotice: (text: string, tone: 'ok' | 'amber' | 'rose') => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function ModelsLibraryTab({
  models,
  onModelImported,
  onAddModelToPlate,
  onInspectGcodeModel,
  onDeleteModel,
  onNotice,
}: ModelsLibraryTabProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [formatFilter, setFormatFilter] = useState<'all' | 'stl' | '3mf' | 'obj' | 'gcode'>('all');

  const uploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    try {
      for (const file of Array.from(fileList)) {
        const buffer = await file.arrayBuffer();
        const resp = await apiFetch('/api/print-studio/models/import', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'x-filename': encodeURIComponent(file.name),
          },
          body: buffer,
        });
        const data = (await resp.json()) as { asset?: StudioModelAsset; error?: string };
        if (!resp.ok || !data.asset) {
          onNotice(data.error || `Failed to import "${file.name}".`, 'rose');
          continue;
        }
        const addToPlate = data.asset.format !== 'gcode';
        onModelImported(data.asset, addToPlate);
        onNotice(
          addToPlate
            ? `Imported "${data.asset.name}" and added to build plate.`
            : `Imported pre-sliced G-code "${data.asset.name}".`,
          'ok'
        );
      }
    } catch {
      onNotice('Error uploading 3D model file.', 'rose');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const filtered = models.filter((m) => {
    if (formatFilter !== 'all' && m.format !== formatFilter) return false;
    if (filterText.trim()) {
      const q = filterText.trim().toLowerCase();
      return (
        m.name.toLowerCase().includes(q) ||
        m.originalFilename.toLowerCase().includes(q) ||
        (m.creator ?? '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-4">
      <GlassSurface className="p-4">
        <SectionHeader
          title="Import 3D Model or G-Code File"
          meta="Supported: .stl, .3mf, .obj, .gcode, .gco (max 50 MB)"
        />
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void uploadFiles(e.dataTransfer.files);
          }}
          className={`mt-3 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
            dragging
              ? 'border-sky-400 bg-sky-500/10'
              : 'border-slate-300/80 bg-slate-100/50 dark:border-sky-200/15 dark:bg-slate-900/45'
          }`}
        >
          {uploading ? (
            <Loader2 className="h-7 w-7 animate-spin text-sky-400" />
          ) : (
            <FileUp className="h-7 w-7 text-sky-500 dark:text-sky-400" />
          )}
          <div className="mt-2 text-xs font-medium text-slate-900 dark:text-slate-100">
            Drop STL, 3MF, OBJ, or G-code files here
          </div>
          <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
            Geometry is parsed on the local backend and stored inside your managed Jarvis Print Studio library.
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".stl,.3mf,.obj,.gcode,.gco"
            onChange={(e) => void uploadFiles(e.target.files)}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="mt-3 rounded-xl bg-sky-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
          >
            Choose Local File(s)
          </button>
        </div>
      </GlassSurface>

      <GlassSurface className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionHeader title="Managed 3D Model Library" meta={`${filtered.length} model(s)`} />
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter library..."
              className="rounded-xl border border-slate-300/80 bg-white/80 px-3 py-1.5 text-xs text-slate-900 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
            />
            <select
              value={formatFilter}
              onChange={(e) => setFormatFilter(e.target.value as typeof formatFilter)}
              className="rounded-xl border border-slate-300/80 bg-white/80 px-2.5 py-1.5 text-xs text-slate-800 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="all">All Formats</option>
              <option value="stl">STL</option>
              <option value="3mf">3MF</option>
              <option value="obj">OBJ</option>
              <option value="gcode">G-code</option>
            </select>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="mt-4 rounded-xl border border-slate-300/60 bg-slate-100/50 p-6 text-center text-xs text-slate-600 dark:border-sky-200/10 dark:bg-slate-900/40 dark:text-slate-400">
            No models in library yet. Import a local STL/3MF/OBJ file or download one from Discover Models.
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((asset) => (
              <div
                key={asset.id}
                className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-300/80 bg-white/60 p-3.5 dark:border-sky-200/15 dark:bg-slate-900/55"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Box className="h-4 w-4 shrink-0 text-sky-500 dark:text-sky-400" />
                      <div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {asset.name}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] font-semibold uppercase text-sky-600 dark:text-sky-300">
                      {asset.format}
                    </span>
                  </div>

                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                    {asset.dimensionsMm.x.toFixed(1)} × {asset.dimensionsMm.y.toFixed(1)} ×{' '}
                    {asset.dimensionsMm.z.toFixed(1)} mm
                  </div>

                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600 dark:text-slate-400">
                    <span>{formatBytes(asset.fileSizeBytes)}</span>
                    {asset.triangleCount > 0 && (
                      <span>{asset.triangleCount.toLocaleString()} tris</span>
                    )}
                    <span className="capitalize">{asset.sourceProvider || asset.sourceType}</span>
                  </div>

                  {asset.license && (
                    <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                      License: {asset.license}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 border-t border-slate-300/60 pt-2.5 dark:border-sky-200/10">
                  {asset.format === 'gcode' ? (
                    <button
                      type="button"
                      onClick={() => onInspectGcodeModel(asset)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>Preview &amp; Print</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onAddModelToPlate(asset)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-sky-500 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add to Plate</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void onDeleteModel(asset.id)}
                    className="rounded-xl border border-rose-400/35 bg-rose-500/10 p-1.5 text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
                    title="Delete model from library"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </GlassSurface>
    </div>
  );
}
