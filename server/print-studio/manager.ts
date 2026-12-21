import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BuildPlateObject,
  CatalogModelItem,
  CatalogProviderId,
  CatalogProviderStatus,
  CatalogSearchQuery,
  GcodeToolpathPreview,
  MaterialProfile,
  PrintDispatchPreflight,
  PrinterHardwareProfile,
  PrintStudioOverview,
  PrintStudioProject,
  SliceJobRecord,
  SlicerEngineInfo,
  SlicingSettings,
  StudioModelAsset,
  SupportedSlicerEngineId,
} from '../../src/shared/printStudioTypes';
import {
  createDefaultSlicingSettings,
  validateBuildPlateLayout,
} from '../../src/shared/printStudioMath';
import type { SecretStore } from '../config/secret-store';
import type { PrinterGcodeUploadResult } from '../printers/adapter';
import type { PrinterManager } from '../printers/manager';
import { validateGcodeFilename } from '../printers/security';
import type { ExecutionControlManager } from '../security/execution-control';
import type { LocalStore } from '../store';
import { CatalogProviderRegistry, type CatalogFetchFn } from './catalog';
import {
  generateParametricStl,
  inspectModelBuffer,
  parseGcodeToolpathPreview,
  validateGcodeContent,
  type ParametricPartKind,
} from './geometry';
import {
  createBuiltinMaterialProfiles,
  createBuiltinPrinterProfiles,
  evaluateProfileCompatibility,
  validateMaterialProfileInput,
  validatePrinterHardwareProfileInput,
  validateSlicingSettingsInput,
} from './profiles';
import {
  detectSlicerEngines,
  sanitizeConfiguredExecutablePath,
  SlicerJobManager,
  type ExecFileRunner,
  type SlicerEngineConfigPaths,
} from './slicer';
import type { spawn } from 'node:child_process';

interface PersistedStudioIndex {
  version: 1;
  slicerPaths: SlicerEngineConfigPaths;
  models: StudioModelAsset[];
  printerProfiles: PrinterHardwareProfile[];
  materialProfiles: MaterialProfile[];
  projects: PrintStudioProject[];
  sliceJobs: SliceJobRecord[];
}

export interface PrintStudioManagerOptions {
  rootDir: string;
  secrets?: SecretStore;
  printerManager?: PrinterManager;
  executionControl?: ExecutionControlManager;
  store?: LocalStore;
  catalogFetchFn?: CatalogFetchFn;
  slicerSpawnFn?: typeof spawn;
  slicerExecRunner?: ExecFileRunner;
}

function confinePathInside(parentDir: string, targetPath: string): string {
  const root = path.resolve(parentDir);
  const resolved = path.resolve(targetPath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error('Access outside Print Studio storage root is forbidden.');
  }
  return resolved;
}

function sanitizeFilename(raw: string): string {
  const base = path.basename(String(raw ?? 'model.stl')).trim();
  const clean = base.replace(/[^A-Za-z0-9._\-() ]+/g, '_').replace(/^\.+/, '');
  return clean || 'model.stl';
}

function makeModelStoredFilename(id: string, format: StudioModelAsset['format']): string {
  return `${id}.${format}`;
}

export class PrintStudioManager {
  public readonly rootDir: string;
  private readonly modelsDir: string;
  private readonly projectsDir: string;
  private readonly slicesDir: string;
  private readonly indexFile: string;

  private readonly secrets?: SecretStore;
  private readonly printerManager?: PrinterManager;
  private readonly executionControl?: ExecutionControlManager;
  private readonly store?: LocalStore;
  private readonly catalogRegistry: CatalogProviderRegistry;
  private readonly slicerManager: SlicerJobManager;
  private readonly execRunner?: ExecFileRunner;

  private data: PersistedStudioIndex;

  constructor(options: PrintStudioManagerOptions) {
    this.rootDir = path.resolve(options.rootDir);
    this.modelsDir = path.join(this.rootDir, 'models');
    this.projectsDir = path.join(this.rootDir, 'projects');
    this.slicesDir = path.join(this.rootDir, 'slices');
    this.indexFile = path.join(this.rootDir, 'index.json');

    this.secrets = options.secrets;
    this.printerManager = options.printerManager;
    this.executionControl = options.executionControl;
    this.store = options.store;
    this.execRunner = options.slicerExecRunner;

    fs.mkdirSync(this.rootDir, { recursive: true });
    fs.mkdirSync(this.modelsDir, { recursive: true });
    fs.mkdirSync(this.projectsDir, { recursive: true });
    fs.mkdirSync(this.slicesDir, { recursive: true });

    this.catalogRegistry = new CatalogProviderRegistry({
      secrets: this.secrets,
      fetchFn: options.catalogFetchFn,
    });
    this.slicerManager = new SlicerJobManager({
      spawnFn: options.slicerSpawnFn,
      execRunner: options.slicerExecRunner,
    });

    this.data = this.loadIndex();
    this.slicerManager.setInitialJobs(this.data.sliceJobs, this.slicesDir);
  }

  private createSeedIndex(): PersistedStudioIndex {
    const printers = createBuiltinPrinterProfiles();
    const materials = createBuiltinMaterialProfiles();
    const now = new Date().toISOString();
    const defaultProject: PrintStudioProject = {
      id: 'proj-default-workspace',
      name: 'Starter Build Plate',
      description: 'Default workspace configured with Generic 220mm printer and PLA profile.',
      printerHardwareProfileId: printers[0].id,
      materialProfileId: materials[0].id,
      targetPrinterId: null,
      objects: [],
      slicingSettings: createDefaultSlicingSettings(),
      lastSliceJobId: null,
      createdAt: now,
      updatedAt: now,
    };
    return {
      version: 1,
      slicerPaths: {},
      models: [],
      printerProfiles: printers,
      materialProfiles: materials,
      projects: [defaultProject],
      sliceJobs: [],
    };
  }

  private mergeBuiltins(loaded: PersistedStudioIndex): PersistedStudioIndex {
    const builtinPrinters = createBuiltinPrinterProfiles();
    const builtinMaterials = createBuiltinMaterialProfiles();

    const customPrinters = loaded.printerProfiles.filter((p) => !p.isBuiltin);
    const customMaterials = loaded.materialProfiles.filter((m) => !m.isBuiltin);

    const projects =
      loaded.projects.length > 0 ? loaded.projects : this.createSeedIndex().projects;

    return {
      version: 1,
      slicerPaths: loaded.slicerPaths ?? {},
      models: Array.isArray(loaded.models) ? loaded.models : [],
      printerProfiles: [...builtinPrinters, ...customPrinters],
      materialProfiles: [...builtinMaterials, ...customMaterials],
      projects,
      sliceJobs: Array.isArray(loaded.sliceJobs) ? loaded.sliceJobs.slice(0, 60) : [],
    };
  }

  private loadIndex(): PersistedStudioIndex {
    if (!fs.existsSync(this.indexFile)) {
      const seed = this.createSeedIndex();
      this.saveIndexData(seed);
      return seed;
    }
    try {
      const raw = fs.readFileSync(this.indexFile, 'utf8');
      const parsed = JSON.parse(raw) as PersistedStudioIndex;
      const merged = this.mergeBuiltins(parsed);
      return merged;
    } catch {
      const seed = this.createSeedIndex();
      this.saveIndexData(seed);
      return seed;
    }
  }

  private saveIndexData(data: PersistedStudioIndex): void {
    const tmpFile = `${this.indexFile}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpFile, this.indexFile);
  }

  private persist(): void {
    this.data.sliceJobs = this.slicerManager.listJobs().slice(0, 60);
    this.saveIndexData(this.data);
  }

  // ---------------------------------------------------------------------------
  // Overview & Slicer Configuration
  // ---------------------------------------------------------------------------

  public async detectEngines(): Promise<SlicerEngineInfo[]> {
    return detectSlicerEngines({
      customPaths: this.data.slicerPaths,
      execRunner: this.execRunner,
    });
  }

  public async setSlicerPaths(paths: SlicerEngineConfigPaths): Promise<SlicerEngineInfo[]> {
    const next: SlicerEngineConfigPaths = { ...this.data.slicerPaths };
    if (paths.prusaslicer !== undefined) {
      next.prusaslicer = sanitizeConfiguredExecutablePath(paths.prusaslicer) ?? undefined;
    }
    if (paths.orcaslicer !== undefined) {
      next.orcaslicer = sanitizeConfiguredExecutablePath(paths.orcaslicer) ?? undefined;
    }
    this.data.slicerPaths = next;
    this.persist();
    return this.detectEngines();
  }

  public async getOverview(): Promise<PrintStudioOverview> {
    const engines = await this.detectEngines();
    return {
      engines,
      providers: this.catalogRegistry.getStatuses(),
      models: this.data.models.slice(),
      printerProfiles: this.data.printerProfiles.slice(),
      materialProfiles: this.data.materialProfiles.slice(),
      projects: this.data.projects.slice(),
      sliceJobs: this.slicerManager.listJobs().slice(0, 40),
      storageRoot: this.rootDir,
    };
  }

  // ---------------------------------------------------------------------------
  // Catalog Search & Authorized Downloads
  // ---------------------------------------------------------------------------

  public getCatalogProviders(): CatalogProviderStatus[] {
    return this.catalogRegistry.getStatuses();
  }

  public setCatalogApiKey(
    provider: CatalogProviderId,
    apiKey: string
  ): CatalogProviderStatus[] {
    if (!this.secrets) {
      throw new Error('SecretStore is unavailable for saving catalog API tokens.');
    }
    if (provider !== 'thingiverse' && provider !== 'myminifactory') {
      throw new Error(`Provider "${provider}" does not use an API token.`);
    }
    const secretKey =
      provider === 'thingiverse'
        ? 'printStudio:thingiverse:apiKey'
        : 'printStudio:myminifactory:apiKey';
    const trimmed = apiKey.trim();
    if (trimmed) {
      this.secrets.setSecret(secretKey, trimmed);
    } else {
      this.secrets.deleteSecret(secretKey);
    }
    return this.catalogRegistry.getStatuses();
  }

  public async searchCatalog(query: CatalogSearchQuery): Promise<{
    results: CatalogModelItem[];
    errors: Array<{ provider: CatalogProviderId; error: string; needsAuth?: boolean }>;
  }> {
    return this.catalogRegistry.search(query);
  }

  public async importCatalogFile(input: {
    provider: CatalogProviderId;
    downloadUrl: string;
    filename: string;
    title?: string;
    sourceUrl?: string;
    creator?: string;
    license?: string;
    categories?: string[];
  }): Promise<StudioModelAsset> {
    const buffer = await this.catalogRegistry.downloadValidatedFile(
      input.downloadUrl,
      input.provider
    );
    return this.importModelBuffer({
      buffer,
      filename: input.filename,
      name: input.title,
      sourceType: 'catalog',
      sourceProvider: input.provider,
      sourceUrl: input.sourceUrl,
      creator: input.creator,
      license: input.license,
      categories: input.categories,
    });
  }

  // ---------------------------------------------------------------------------
  // Local 3D Model Library
  // ---------------------------------------------------------------------------

  public importModelBuffer(input: {
    buffer: Buffer;
    filename: string;
    name?: string;
    sourceType?: StudioModelAsset['sourceType'];
    sourceProvider?: StudioModelAsset['sourceProvider'];
    sourceUrl?: string;
    creator?: string;
    license?: string;
    categories?: string[];
  }): StudioModelAsset {
    const cleanFilename = sanitizeFilename(input.filename);
    const inspection = inspectModelBuffer(input.buffer, cleanFilename);
    const id = `mdl-${crypto.randomUUID().slice(0, 10)}`;
    const destPath = confinePathInside(
      this.modelsDir,
      path.join(this.modelsDir, makeModelStoredFilename(id, inspection.format))
    );
    fs.writeFileSync(destPath, input.buffer);

    const baseName = cleanFilename.replace(/\.[^.]+$/, '');
    const asset: StudioModelAsset = {
      id,
      name: (input.name || baseName || '3D Model').trim().slice(0, 120),
      originalFilename: cleanFilename,
      format: inspection.format,
      sourceType: input.sourceType ?? 'upload',
      sourceProvider: input.sourceProvider ?? 'local',
      sourceUrl: input.sourceUrl,
      creator: input.creator,
      license: input.license,
      categories: Array.isArray(input.categories) ? input.categories.slice(0, 12) : [],
      fileSizeBytes: inspection.fileSizeBytes,
      triangleCount: inspection.triangleCount,
      dimensionsMm: inspection.dimensionsMm,
      boundsMinMm: inspection.boundsMinMm,
      boundsMaxMm: inspection.boundsMaxMm,
      sha256: inspection.sha256,
      importedAt: new Date().toISOString(),
      gcodeEstimate: inspection.gcodeEstimate ?? null,
    };

    this.data.models.unshift(asset);
    this.persist();
    return asset;
  }

  public createParametricModel(kind: ParametricPartKind): StudioModelAsset {
    const generated = generateParametricStl(kind);
    return this.importModelBuffer({
      buffer: generated.buffer,
      filename: generated.filename,
      name: generated.name,
      sourceType: 'parametric',
      sourceProvider: 'local',
      license: 'MIT (Jarvis Generated Calibration Part)',
      categories: ['Calibration'],
    });
  }

  public getModel(id: string): StudioModelAsset | null {
    return this.data.models.find((m) => m.id === id) ?? null;
  }

  public getModelFile(id: string): { asset: StudioModelAsset; buffer: Buffer } | null {
    const asset = this.getModel(id);
    if (!asset) return null;
    const filePath = confinePathInside(
      this.modelsDir,
      path.join(this.modelsDir, makeModelStoredFilename(asset.id, asset.format))
    );
    if (!fs.existsSync(filePath)) return null;
    return { asset, buffer: fs.readFileSync(filePath) };
  }

  public getGcodeModelPreview(id: string): GcodeToolpathPreview | null {
    const loaded = this.getModelFile(id);
    if (!loaded || loaded.asset.format !== 'gcode') return null;
    const text = validateGcodeContent(loaded.buffer);
    return parseGcodeToolpathPreview(text, {
      jobId: `asset:${loaded.asset.id}`,
      filename: loaded.asset.originalFilename,
    });
  }

  public deleteModel(id: string): boolean {
    const existing = this.getModel(id);
    if (!existing) return false;
    const filePath = confinePathInside(
      this.modelsDir,
      path.join(this.modelsDir, makeModelStoredFilename(existing.id, existing.format))
    );
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
    }
    this.data.models = this.data.models.filter((m) => m.id !== id);
    this.persist();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Printer Hardware & Material Profiles
  // ---------------------------------------------------------------------------

  public upsertPrinterProfile(raw: unknown): PrinterHardwareProfile {
    const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const existing =
      typeof record.id === 'string'
        ? this.data.printerProfiles.find((p) => p.id === record.id)
        : undefined;

    if (existing?.isBuiltin) {
      throw new Error('Built-in generic printer profiles cannot be modified directly. Duplicate it to customize.');
    }

    const validated = validatePrinterHardwareProfileInput(raw, existing);
    if (existing) {
      this.data.printerProfiles = this.data.printerProfiles.map((p) =>
        p.id === existing.id ? validated : p
      );
    } else {
      this.data.printerProfiles.push(validated);
    }
    this.persist();
    return validated;
  }

  public duplicatePrinterProfile(id: string, name?: string): PrinterHardwareProfile {
    const source = this.data.printerProfiles.find((p) => p.id === id);
    if (!source) throw new Error('Printer hardware profile not found.');
    const clone = validatePrinterHardwareProfileInput({
      ...source,
      id: `hw-${crypto.randomUUID().slice(0, 8)}`,
      name: (name || `${source.name} (Copy)`).trim(),
      isBuiltin: false,
    });
    this.data.printerProfiles.push(clone);
    this.persist();
    return clone;
  }

  public deletePrinterProfile(id: string): boolean {
    const target = this.data.printerProfiles.find((p) => p.id === id);
    if (!target) return false;
    if (target.isBuiltin) {
      throw new Error('Built-in printer hardware profiles cannot be deleted.');
    }
    this.data.printerProfiles = this.data.printerProfiles.filter((p) => p.id !== id);
    this.persist();
    return true;
  }

  public upsertMaterialProfile(raw: unknown): MaterialProfile {
    const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const existing =
      typeof record.id === 'string'
        ? this.data.materialProfiles.find((m) => m.id === record.id)
        : undefined;

    if (existing?.isBuiltin) {
      throw new Error('Built-in material profiles cannot be modified directly. Duplicate it to customize.');
    }

    const validated = validateMaterialProfileInput(raw, existing);
    if (existing) {
      this.data.materialProfiles = this.data.materialProfiles.map((m) =>
        m.id === existing.id ? validated : m
      );
    } else {
      this.data.materialProfiles.push(validated);
    }
    this.persist();
    return validated;
  }

  public duplicateMaterialProfile(id: string, name?: string): MaterialProfile {
    const source = this.data.materialProfiles.find((m) => m.id === id);
    if (!source) throw new Error('Material profile not found.');
    const clone = validateMaterialProfileInput({
      ...source,
      id: `mat-${crypto.randomUUID().slice(0, 8)}`,
      name: (name || `${source.name} (Copy)`).trim(),
      isBuiltin: false,
    });
    this.data.materialProfiles.push(clone);
    this.persist();
    return clone;
  }

  public deleteMaterialProfile(id: string): boolean {
    const target = this.data.materialProfiles.find((m) => m.id === id);
    if (!target) return false;
    if (target.isBuiltin) {
      throw new Error('Built-in material profiles cannot be deleted.');
    }
    this.data.materialProfiles = this.data.materialProfiles.filter((m) => m.id !== id);
    this.persist();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Studio Project Persistence
  // ---------------------------------------------------------------------------

  private writeProjectSnapshot(project: PrintStudioProject): void {
    const file = confinePathInside(this.projectsDir, path.join(this.projectsDir, `${project.id}.json`));
    fs.writeFileSync(file, JSON.stringify(project, null, 2), 'utf8');
  }

  public getProject(id: string): PrintStudioProject | null {
    return this.data.projects.find((p) => p.id === id) ?? null;
  }

  public createProject(input: {
    name?: string;
    description?: string;
    printerHardwareProfileId?: string;
    materialProfileId?: string;
    targetPrinterId?: string | null;
    objects?: BuildPlateObject[];
    slicingSettings?: SlicingSettings;
  }): PrintStudioProject {
    const now = new Date().toISOString();
    const printerId =
      input.printerHardwareProfileId &&
      this.data.printerProfiles.some((p) => p.id === input.printerHardwareProfileId)
        ? input.printerHardwareProfileId
        : this.data.printerProfiles[0].id;
    const materialId =
      input.materialProfileId &&
      this.data.materialProfiles.some((m) => m.id === input.materialProfileId)
        ? input.materialProfileId
        : this.data.materialProfiles[0].id;

    const project: PrintStudioProject = {
      id: `proj-${crypto.randomUUID().slice(0, 10)}`,
      name: (input.name || 'Untitled Print Project').trim().slice(0, 120),
      description: String(input.description ?? '').trim().slice(0, 500),
      printerHardwareProfileId: printerId,
      materialProfileId: materialId,
      targetPrinterId: input.targetPrinterId ?? null,
      objects: Array.isArray(input.objects) ? input.objects : [],
      slicingSettings: validateSlicingSettingsInput(
        input.slicingSettings ?? createDefaultSlicingSettings()
      ),
      lastSliceJobId: null,
      createdAt: now,
      updatedAt: now,
    };

    this.data.projects.unshift(project);
    this.writeProjectSnapshot(project);
    this.persist();
    return project;
  }

  public updateProject(
    id: string,
    patch: Partial<Omit<PrintStudioProject, 'id' | 'createdAt'>>
  ): PrintStudioProject | null {
    const existing = this.getProject(id);
    if (!existing) return null;

    if (
      patch.printerHardwareProfileId &&
      !this.data.printerProfiles.some((p) => p.id === patch.printerHardwareProfileId)
    ) {
      throw new Error('Selected printer hardware profile does not exist.');
    }
    if (
      patch.materialProfileId &&
      !this.data.materialProfiles.some((m) => m.id === patch.materialProfileId)
    ) {
      throw new Error('Selected material profile does not exist.');
    }

    const updated: PrintStudioProject = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim().slice(0, 120) || existing.name : existing.name,
      description:
        patch.description !== undefined
          ? String(patch.description).trim().slice(0, 500)
          : existing.description,
      printerHardwareProfileId:
        patch.printerHardwareProfileId ?? existing.printerHardwareProfileId,
      materialProfileId: patch.materialProfileId ?? existing.materialProfileId,
      targetPrinterId:
        patch.targetPrinterId !== undefined ? patch.targetPrinterId : existing.targetPrinterId,
      objects: Array.isArray(patch.objects) ? patch.objects : existing.objects,
      slicingSettings: patch.slicingSettings
        ? validateSlicingSettingsInput({ ...existing.slicingSettings, ...patch.slicingSettings })
        : existing.slicingSettings,
      lastSliceJobId:
        patch.lastSliceJobId !== undefined ? patch.lastSliceJobId : existing.lastSliceJobId,
      updatedAt: new Date().toISOString(),
    };

    this.data.projects = this.data.projects.map((p) => (p.id === id ? updated : p));
    this.writeProjectSnapshot(updated);
    this.persist();
    return updated;
  }

  public duplicateProject(id: string, name?: string): PrintStudioProject | null {
    const source = this.getProject(id);
    if (!source) return null;
    return this.createProject({
      name: name || `${source.name} (Copy)`,
      description: source.description,
      printerHardwareProfileId: source.printerHardwareProfileId,
      materialProfileId: source.materialProfileId,
      targetPrinterId: source.targetPrinterId,
      objects: source.objects.map((o) => ({
        ...o,
        instanceId: `obj-${crypto.randomUUID().slice(0, 8)}`,
      })),
      slicingSettings: { ...source.slicingSettings },
    });
  }

  public deleteProject(id: string): boolean {
    if (this.data.projects.length <= 1) {
      throw new Error('Cannot delete the last remaining Print Studio project.');
    }
    const existing = this.getProject(id);
    if (!existing) return false;
    const file = confinePathInside(this.projectsDir, path.join(this.projectsDir, `${id}.json`));
    if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    this.data.projects = this.data.projects.filter((p) => p.id !== id);
    this.persist();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Real Slicing Execution
  // ---------------------------------------------------------------------------

  public async startSliceJob(input: {
    projectId?: string | null;
    jobName?: string;
    engineId?: SupportedSlicerEngineId;
    printerHardwareProfileId: string;
    materialProfileId: string;
    settings: SlicingSettings;
    objects: BuildPlateObject[];
    timeoutMs?: number;
    waitForExit?: boolean;
  }): Promise<SliceJobRecord> {
    const printer = this.data.printerProfiles.find((p) => p.id === input.printerHardwareProfileId);
    if (!printer) throw new Error('Printer hardware profile not found.');

    const material = this.data.materialProfiles.find((m) => m.id === input.materialProfileId);
    if (!material) throw new Error('Material profile not found.');

    const settings = validateSlicingSettingsInput(input.settings);
    const compatibilityIssues = evaluateProfileCompatibility(printer, material, settings);
    const blockingError = compatibilityIssues.find((i) => i.severity === 'error');
    if (blockingError) {
      throw new Error(blockingError.message);
    }

    const layoutCheck = validateBuildPlateLayout(input.objects, printer);
    if (layoutCheck.outOfBoundsIds.length > 0) {
      throw new Error('One or more build plate objects exceed the printer build volume.');
    }

    const visibleObjects = input.objects.filter((o) => o.visible);
    if (visibleObjects.length === 0) {
      throw new Error('Place at least one visible 3D mesh on the build plate before slicing.');
    }

    const items = visibleObjects.map((placement) => {
      const loaded = this.getModelFile(placement.assetId);
      if (!loaded) {
        throw new Error(`Model asset "${placement.name}" is missing from library.`);
      }
      if (loaded.asset.format === 'gcode') {
        throw new Error(
          `"${loaded.asset.name}" is already pre-sliced G-code. Inspect it in Print Preview or slice STL/3MF/OBJ meshes.`
        );
      }
      return {
        buffer: loaded.buffer,
        format: loaded.asset.format,
        placement,
      };
    });

    const jobName =
      input.jobName?.trim() ||
      (visibleObjects.length === 1 ? visibleObjects[0].name : `plate_${visibleObjects.length}_parts`);

    const job = await this.slicerManager.startSliceJob({
      projectId: input.projectId ?? null,
      jobName,
      engineId: input.engineId ?? printer.slicerEngine,
      printer,
      material,
      settings,
      items,
      slicesRootDir: this.slicesDir,
      customPaths: this.data.slicerPaths,
      timeoutMs: input.timeoutMs,
      waitForExit: input.waitForExit,
      onJobUpdated: () => {
        this.persist();
      },
    });

    if (input.projectId && job.status === 'completed') {
      this.updateProject(input.projectId, { lastSliceJobId: job.id });
    } else {
      this.persist();
    }

    return job;
  }

  public cancelSliceJob(jobId: string): SliceJobRecord | null {
    const cancelled = this.slicerManager.cancelJob(jobId);
    if (cancelled) this.persist();
    return cancelled;
  }

  public getSliceJob(jobId: string): SliceJobRecord | null {
    return this.slicerManager.getJob(jobId);
  }

  public getSliceJobPreview(jobId: string): GcodeToolpathPreview | null {
    return this.slicerManager.getJobPreview(jobId, this.slicesDir);
  }

  public getSliceJobGcode(jobId: string): { filename: string; buffer: Buffer } | null {
    const job = this.slicerManager.getJob(jobId);
    if (!job) return null;
    const gcodePath = this.slicerManager.getJobGcodePath(jobId, this.slicesDir);
    if (!gcodePath || !fs.existsSync(gcodePath)) return null;
    return {
      filename: job.outputFilename || `${job.id}.gcode`,
      buffer: fs.readFileSync(gcodePath),
    };
  }

  // ---------------------------------------------------------------------------
  // Printer Compatibility Preflight & Dispatch
  // ---------------------------------------------------------------------------

  private resolveGcodeSource(input: {
    sliceJobId?: string;
    modelAssetId?: string;
  }): {
    filename: string;
    buffer: Buffer;
    preview: GcodeToolpathPreview;
    printerProfileId?: string;
    materialProfileId?: string;
  } {
    if (input.sliceJobId) {
      const job = this.getSliceJob(input.sliceJobId);
      if (!job) throw new Error('Slice job not found.');
      if (job.status !== 'completed') {
        throw new Error(`Slice job status is "${job.status}". Only completed jobs can be dispatched.`);
      }
      const file = this.getSliceJobGcode(input.sliceJobId);
      if (!file) throw new Error('Generated G-code file is missing on disk.');
      const text = validateGcodeContent(file.buffer);
      const preview =
        this.getSliceJobPreview(input.sliceJobId) ??
        parseGcodeToolpathPreview(text, { jobId: job.id, filename: file.filename });
      return {
        filename: file.filename,
        buffer: file.buffer,
        preview,
        printerProfileId: job.printerProfileId,
        materialProfileId: job.materialProfileId,
      };
    }

    if (input.modelAssetId) {
      const loaded = this.getModelFile(input.modelAssetId);
      if (!loaded || loaded.asset.format !== 'gcode') {
        throw new Error('Selected model asset is not a G-code file.');
      }
      const text = validateGcodeContent(loaded.buffer);
      const preview = parseGcodeToolpathPreview(text, {
        jobId: `asset:${loaded.asset.id}`,
        filename: loaded.asset.originalFilename,
      });
      return {
        filename: loaded.asset.originalFilename,
        buffer: loaded.buffer,
        preview,
      };
    }

    throw new Error('Specify a completed sliceJobId or a pre-sliced G-code modelAssetId.');
  }

  public evaluateDispatchPreflight(input: {
    printerId: string;
    sliceJobId?: string;
    modelAssetId?: string;
  }): PrintDispatchPreflight {
    if (!this.printerManager) {
      throw new Error('PrinterManager is not attached to PrintStudioManager.');
    }
    const snap = this.printerManager
      .getSnapshots()
      .find((s) => s.profile.id === input.printerId);
    if (!snap) {
      throw new Error('Target printer not found.');
    }

    const blockers: string[] = [];
    const warnings: string[] = [];
    const emergencyStopActive = Boolean(this.executionControl?.isLocked());

    if (emergencyStopActive) {
      blockers.push('Software Emergency Stop is active. Release Emergency Stop before dispatching G-code.');
    }
    if (snap.profile.enabled === false) {
      blockers.push(`Printer "${snap.profile.name}" is disabled.`);
    }
    if (snap.readOnlyPhase) {
      blockers.push(
        `Printer "${snap.profile.name}" is currently in Read-Only mode. Disable Read-Only mode on capable adapters (Moonraker/OctoPrint) before uploading G-code.`
      );
    }
    if (!snap.capabilities.uploadGcode) {
      blockers.push(
        `Printer protocol "${snap.profile.provider}" does not support G-code upload in Jarvis.`
      );
    }
    if (snap.telemetry.connectionState !== 'connected') {
      blockers.push(
        `Printer "${snap.profile.name}" is currently ${snap.telemetry.connectionState}. Connect to the printer first.`
      );
    }
    if (snap.telemetry.jobState === 'printing' || snap.telemetry.jobState === 'paused') {
      blockers.push(`Printer is busy (${snap.telemetry.jobState}). Wait until idle before starting a new job.`);
    }

    const source = this.resolveGcodeSource(input);
    const nameCheck = validateGcodeFilename(source.filename);
    if (!nameCheck.ok) {
      blockers.push(nameCheck.error);
    }

    if (source.preview.warnings.length > 0) {
      warnings.push(...source.preview.warnings);
    }

    if (source.printerProfileId && source.materialProfileId) {
      const hw = this.data.printerProfiles.find((p) => p.id === source.printerProfileId);
      const mat = this.data.materialProfiles.find((m) => m.id === source.materialProfileId);
      if (hw && mat) {
        const compat = evaluateProfileCompatibility(hw, mat, createDefaultSlicingSettings());
        for (const issue of compat) {
          if (issue.severity === 'error') blockers.push(issue.message);
          else warnings.push(issue.message);
        }
        if (
          hw.compatiblePrinterId &&
          hw.compatiblePrinterId !== snap.profile.id
        ) {
          warnings.push(
            `Sliced with hardware profile "${hw.name}", which is linked to a different printer profile.`
          );
        }
      }
    }

    return {
      compatible: blockers.length === 0,
      printerId: snap.profile.id,
      printerName: snap.profile.name,
      provider: snap.profile.provider,
      readOnlyPhase: snap.readOnlyPhase,
      canUpload: Boolean(snap.capabilities.uploadGcode && !snap.readOnlyPhase),
      canStartPrint: Boolean(snap.capabilities.printControl && !snap.readOnlyPhase),
      emergencyStopActive,
      blockers,
      warnings,
    };
  }

  public async dispatchToPrinter(input: {
    printerId: string;
    sliceJobId?: string;
    modelAssetId?: string;
    confirmed: boolean;
    startAfterUpload?: boolean;
  }): Promise<{
    preflight: PrintDispatchPreflight;
    result: PrinterGcodeUploadResult;
  }> {
    if (!this.printerManager) {
      throw new Error('PrinterManager is not attached to PrintStudioManager.');
    }

    const preflight = this.evaluateDispatchPreflight(input);
    if (!preflight.compatible) {
      return {
        preflight,
        result: {
          allowed: false,
          code: preflight.emergencyStopActive
            ? 'EMERGENCY_STOP'
            : preflight.readOnlyPhase
            ? 'READ_ONLY_PHASE'
            : 'UNSUPPORTED_CAPABILITY',
          requiredLevel: 2,
          reason: preflight.blockers[0] || 'Printer preflight validation failed.',
        },
      };
    }

    if (!input.confirmed) {
      return {
        preflight,
        result: {
          allowed: false,
          code: 'CONFIRMATION_REQUIRED',
          requiredLevel: 2,
          reason: 'Explicit Level 2 confirmation is required before uploading or starting a print.',
        },
      };
    }

    const source = this.resolveGcodeSource(input);
    const result = await this.printerManager.uploadGcodeToPrinter(
      input.printerId,
      source.filename,
      source.buffer,
      input.confirmed,
      {
        emergencyStop: preflight.emergencyStopActive,
        startAfterUpload: Boolean(input.startAfterUpload),
      }
    );

    if (!result) {
      throw new Error('Printer disappeared during dispatch.');
    }

    this.store?.addAudit(
      '3D Print Studio',
      input.startAfterUpload ? 'studio_upload_and_start' : 'studio_upload_gcode',
      result.requiredLevel,
      result.allowed ? 'allowed' : 'blocked',
      `${preflight.printerName}: ${source.filename} — ${result.reason}`
    );

    return { preflight, result };
  }

  public dispose(): void {
    this.slicerManager.dispose();
  }
}
