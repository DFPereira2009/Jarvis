export type StudioModelFormat = 'stl' | '3mf' | 'obj' | 'gcode';

export type CatalogProviderId = 'printables' | 'thingiverse' | 'myminifactory';

export type CatalogSortOption = 'popular' | 'newest' | 'rating';

export interface CatalogProviderStatus {
  id: CatalogProviderId;
  name: string;
  website: string;
  requiresApiKey: boolean;
  apiKeyConfigured: boolean;
  apiKeyHint: string | null;
  available: boolean;
  note: string;
}

export interface CatalogSearchQuery {
  query: string;
  providers?: CatalogProviderId[];
  format?: 'all' | 'stl' | '3mf' | 'obj';
  category?: string;
  license?: string;
  sort?: CatalogSortOption;
  printableOnly?: boolean;
  limit?: number;
}

export interface CatalogModelFile {
  id: string;
  name: string;
  format: StudioModelFormat | 'other';
  sizeBytes?: number;
  downloadUrl: string | null;
}

export interface CatalogModelItem {
  id: string;
  provider: CatalogProviderId;
  providerName: string;
  title: string;
  description: string;
  creator: string;
  sourceUrl: string;
  previewImageUrl: string | null;
  license: string;
  formats: StudioModelFormat[];
  categories: string[];
  printable: boolean;
  likesCount?: number;
  downloadsCount?: number;
  publishedAt?: string;
  downloadAvailable: boolean;
  files: CatalogModelFile[];
}

export interface CatalogProviderSearchError {
  provider: CatalogProviderId;
  error: string;
  needsAuth?: boolean;
}

export interface Dimensions3D {
  x: number;
  y: number;
  z: number;
}

export interface Vector3D {
  x: number;
  y: number;
  z: number;
}

export interface StudioModelAsset {
  id: string;
  name: string;
  originalFilename: string;
  format: StudioModelFormat;
  sourceType: 'upload' | 'catalog' | 'parametric';
  sourceProvider?: CatalogProviderId | 'local';
  sourceUrl?: string;
  creator?: string;
  license?: string;
  categories: string[];
  fileSizeBytes: number;
  triangleCount: number;
  dimensionsMm: Dimensions3D;
  boundsMinMm?: Vector3D;
  boundsMaxMm?: Vector3D;
  sha256: string;
  importedAt: string;
  /** Non-null when importing pre-sliced G-code directly */
  gcodeEstimate?: SliceResultEstimate | null;
}

export type MotionSystemType = 'cartesian' | 'corexy' | 'delta' | 'bed-slinger';
export type BedOriginMode = 'center' | 'front-left';
export type SupportedSlicerEngineId = 'prusaslicer' | 'orcaslicer';

export interface PrinterHardwareProfile {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  isBuiltin: boolean;
  compatiblePrinterId?: string | null;
  buildVolumeMm: Dimensions3D;
  originMode: BedOriginMode;
  nozzleDiameterMm: number;
  extruderCount: number;
  filamentDiameterMm: number;
  motionSystem: MotionSystemType;
  maxNozzleTempC: number;
  maxBedTempC: number;
  maxPrintSpeedMmS: number;
  maxAccelerationMmS2: number;
  slicerEngine: SupportedSlicerEngineId;
  startGcode: string;
  endGcode: string;
  machineNotes?: string;
  updatedAt: string;
}

export type MaterialFamily = 'PLA' | 'PETG' | 'ABS' | 'ASA' | 'TPU' | 'NYLON' | 'OTHER';

export interface MaterialProfile {
  id: string;
  name: string;
  materialType: MaterialFamily;
  isBuiltin: boolean;
  colorHex: string;
  nozzleTempC: number;
  nozzleFirstLayerC: number;
  bedTempC: number;
  bedFirstLayerC: number;
  coolingMinPct: number;
  coolingMaxPct: number;
  bridgeFanPct: number;
  disableFanFirstLayers: number;
  retractionLengthMm: number;
  retractionSpeedMmS: number;
  densityGCm3: number;
  costPerKg: number;
  maxVolumetricFlowMm3S: number;
  notes?: string;
  updatedAt: string;
}

export type QualityPresetId = 'draft' | 'standard' | 'fine' | 'ultra' | 'custom';
export type InfillPattern = 'gyroid' | 'grid' | 'rectilinear' | 'cubic' | 'honeycomb' | 'triangles';
export type SupportMode = 'none' | 'buildplate' | 'everywhere' | 'organic';
export type AdhesionMode = 'none' | 'skirt' | 'brim' | 'raft';

export interface SlicingSettings {
  qualityPreset: QualityPresetId;
  layerHeightMm: number;
  firstLayerHeightMm: number;
  wallLoops: number;
  topShellLayers: number;
  bottomShellLayers: number;
  infillDensityPct: number;
  infillPattern: InfillPattern;
  supportMode: SupportMode;
  supportThresholdDeg: number;
  supportDensityPct: number;
  adhesionMode: AdhesionMode;
  brimWidthMm: number;
  printSpeedMmS: number;
  firstLayerSpeedMmS: number;
  travelSpeedMmS: number;
  zHopMm: number;
  extrusionMultiplier: number;
  spiralVase: boolean;
}

export interface ProfileCompatibilityIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface BuildPlateObject {
  instanceId: string;
  assetId: string;
  name: string;
  visible: boolean;
  /** Offset from bed center in mm. Z >= 0 lifts object off the bed. */
  positionMm: Vector3D;
  rotationDeg: Vector3D;
  scale: Vector3D;
  uniformScale: boolean;
  baseDimensionsMm: Dimensions3D;
}

export interface BuildPlateCollisionPair {
  aId: string;
  bId: string;
  aName: string;
  bName: string;
}

export interface BuildPlateValidationResult {
  valid: boolean;
  outOfBoundsIds: string[];
  floatingIds: string[];
  collisions: BuildPlateCollisionPair[];
  warnings: string[];
}

export interface SlicerEngineInfo {
  id: SupportedSlicerEngineId;
  name: string;
  license: string;
  available: boolean;
  executablePath: string | null;
  configuredPath: string | null;
  version: string | null;
  note: string;
}

export type SliceJobStatus =
  | 'queued'
  | 'preparing'
  | 'slicing'
  | 'validating'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'engine_unavailable';

export interface SliceResultEstimate {
  estimatedTimeSec: number | null;
  filamentUsedMm: number | null;
  filamentUsedG: number | null;
  estimatedMaterialCost: number | null;
  layerCount: number;
  layerHeightMm: number | null;
  totalMoves: number;
  extrusionMoves: number;
  travelMoves: number;
}

export interface GcodeLayerPreview {
  index: number;
  zMm: number;
  /** Flat [x1, y1, x2, y2, ...] extruded segments in bed-centered coordinates (mm) */
  extrudeSegments: number[];
  /** Flat [x1, y1, x2, y2, ...] travel segments in bed-centered coordinates (mm) */
  travelSegments: number[];
  extrusionDistanceMm: number;
}

export interface GcodeToolpathPreview {
  jobId: string;
  filename: string;
  boundingBoxMinMm: Vector3D;
  boundingBoxMaxMm: Vector3D;
  estimate: SliceResultEstimate;
  layerCount: number;
  truncatedLayers: boolean;
  layers: GcodeLayerPreview[];
  warnings: string[];
}

export interface SliceJobRecord {
  id: string;
  projectId: string | null;
  engineId: SupportedSlicerEngineId;
  engineVersion: string | null;
  status: SliceJobStatus;
  progressPct: number;
  stageLabel: string;
  printerProfileId: string;
  printerProfileName: string;
  materialProfileId: string;
  materialProfileName: string;
  outputFilename: string | null;
  outputFileSizeBytes: number | null;
  estimate: SliceResultEstimate | null;
  validationWarnings: string[];
  error: string | null;
  logs: string[];
  startedAt: string;
  finishedAt: string | null;
}

export interface PrintStudioProject {
  id: string;
  name: string;
  description: string;
  printerHardwareProfileId: string;
  materialProfileId: string;
  targetPrinterId: string | null;
  objects: BuildPlateObject[];
  slicingSettings: SlicingSettings;
  lastSliceJobId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PrintDispatchPreflight {
  compatible: boolean;
  printerId: string;
  printerName: string;
  provider: string;
  readOnlyPhase: boolean;
  canUpload: boolean;
  canStartPrint: boolean;
  emergencyStopActive: boolean;
  blockers: string[];
  warnings: string[];
}

export interface PrintStudioOverview {
  engines: SlicerEngineInfo[];
  providers: CatalogProviderStatus[];
  models: StudioModelAsset[];
  printerProfiles: PrinterHardwareProfile[];
  materialProfiles: MaterialProfile[];
  projects: PrintStudioProject[];
  sliceJobs: SliceJobRecord[];
  storageRoot: string;
}
