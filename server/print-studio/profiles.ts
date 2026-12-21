import crypto from 'node:crypto';
import type {
  BedOriginMode,
  MaterialFamily,
  MaterialProfile,
  MotionSystemType,
  PrinterHardwareProfile,
  ProfileCompatibilityIssue,
  SlicingSettings,
  SupportedSlicerEngineId,
} from '../../src/shared/printStudioTypes';
import { createDefaultSlicingSettings } from '../../src/shared/printStudioMath';

const DEFAULT_START_GCODE = [
  'G90 ; use absolute coordinates',
  'M83 ; extruder relative mode',
  'M104 S[first_layer_temperature] ; set extruder temp',
  'M140 S[first_layer_bed_temperature] ; set bed temp',
  'G28 ; home all axes',
  'M190 S[first_layer_bed_temperature] ; wait for bed temp',
  'M109 S[first_layer_temperature] ; wait for extruder temp',
  'G1 Z2.0 F3000 ; lift nozzle',
].join('\n');

const DEFAULT_END_GCODE = [
  'G91 ; relative positioning',
  'G1 E-2 F2700 ; retract filament',
  'G1 Z10 F600 ; raise Z',
  'G90 ; absolute positioning',
  'M104 S0 ; turn off hotend',
  'M140 S0 ; turn off bed',
  'M107 ; turn off part cooling fan',
  'M84 ; disable motors',
].join('\n');

export function createBuiltinPrinterProfiles(): PrinterHardwareProfile[] {
  const now = '2026-01-01T00:00:00.000Z';
  return [
    {
      id: 'hw-generic-220-bedslinger',
      name: 'Generic 220×220×250 Bed-Slinger',
      manufacturer: 'Generic FFF',
      model: '220mm Single Extruder',
      isBuiltin: true,
      compatiblePrinterId: null,
      buildVolumeMm: { x: 220, y: 220, z: 250 },
      originMode: 'front-left',
      nozzleDiameterMm: 0.4,
      extruderCount: 1,
      filamentDiameterMm: 1.75,
      motionSystem: 'bed-slinger',
      maxNozzleTempC: 260,
      maxBedTempC: 100,
      maxPrintSpeedMmS: 150,
      maxAccelerationMmS2: 2500,
      slicerEngine: 'prusaslicer',
      startGcode: DEFAULT_START_GCODE,
      endGcode: DEFAULT_END_GCODE,
      machineNotes: 'Standard open-frame bed-slinger baseline (220×220×250 mm, 0.4 mm nozzle).',
      updatedAt: now,
    },
    {
      id: 'hw-generic-235-direct',
      name: 'Generic 235×235×250 High-Speed Direct Drive',
      manufacturer: 'Generic FFF',
      model: '235mm Direct-Drive',
      isBuiltin: true,
      compatiblePrinterId: null,
      buildVolumeMm: { x: 235, y: 235, z: 250 },
      originMode: 'front-left',
      nozzleDiameterMm: 0.4,
      extruderCount: 1,
      filamentDiameterMm: 1.75,
      motionSystem: 'bed-slinger',
      maxNozzleTempC: 300,
      maxBedTempC: 110,
      maxPrintSpeedMmS: 300,
      maxAccelerationMmS2: 5000,
      slicerEngine: 'prusaslicer',
      startGcode: DEFAULT_START_GCODE,
      endGcode: DEFAULT_END_GCODE,
      machineNotes: 'High-flow all-metal hotend bed-slinger baseline (235×235×250 mm).',
      updatedAt: now,
    },
    {
      id: 'hw-generic-250-corexy',
      name: 'Generic 250×250×250 Enclosed CoreXY',
      manufacturer: 'Generic FFF',
      model: '250mm CoreXY',
      isBuiltin: true,
      compatiblePrinterId: null,
      buildVolumeMm: { x: 250, y: 250, z: 250 },
      originMode: 'front-left',
      nozzleDiameterMm: 0.4,
      extruderCount: 1,
      filamentDiameterMm: 1.75,
      motionSystem: 'corexy',
      maxNozzleTempC: 300,
      maxBedTempC: 120,
      maxPrintSpeedMmS: 350,
      maxAccelerationMmS2: 8000,
      slicerEngine: 'prusaslicer',
      startGcode: DEFAULT_START_GCODE,
      endGcode: DEFAULT_END_GCODE,
      machineNotes: 'Enclosed high-speed CoreXY kinematic profile suitable for PLA, PETG, ABS, and ASA.',
      updatedAt: now,
    },
    {
      id: 'hw-generic-300-large',
      name: 'Generic 300×300×320 Large Format',
      manufacturer: 'Generic FFF',
      model: '300mm Large Format',
      isBuiltin: true,
      compatiblePrinterId: null,
      buildVolumeMm: { x: 300, y: 300, z: 320 },
      originMode: 'front-left',
      nozzleDiameterMm: 0.4,
      extruderCount: 1,
      filamentDiameterMm: 1.75,
      motionSystem: 'cartesian',
      maxNozzleTempC: 280,
      maxBedTempC: 110,
      maxPrintSpeedMmS: 180,
      maxAccelerationMmS2: 3000,
      slicerEngine: 'prusaslicer',
      startGcode: DEFAULT_START_GCODE,
      endGcode: DEFAULT_END_GCODE,
      machineNotes: 'Large-format build volume reference profile.',
      updatedAt: now,
    },
    {
      id: 'hw-generic-180-compact',
      name: 'Generic 180×180×180 Compact Cantilever',
      manufacturer: 'Generic FFF',
      model: '180mm Compact',
      isBuiltin: true,
      compatiblePrinterId: null,
      buildVolumeMm: { x: 180, y: 180, z: 180 },
      originMode: 'front-left',
      nozzleDiameterMm: 0.4,
      extruderCount: 1,
      filamentDiameterMm: 1.75,
      motionSystem: 'bed-slinger',
      maxNozzleTempC: 260,
      maxBedTempC: 100,
      maxPrintSpeedMmS: 150,
      maxAccelerationMmS2: 2500,
      slicerEngine: 'prusaslicer',
      startGcode: DEFAULT_START_GCODE,
      endGcode: DEFAULT_END_GCODE,
      machineNotes: 'Compact desktop FFF baseline profile.',
      updatedAt: now,
    },
  ];
}

export function createBuiltinMaterialProfiles(): MaterialProfile[] {
  const now = '2026-01-01T00:00:00.000Z';
  return [
    {
      id: 'mat-generic-pla',
      name: 'Generic PLA',
      materialType: 'PLA',
      isBuiltin: true,
      colorHex: '#38bdf8',
      nozzleTempC: 210,
      nozzleFirstLayerC: 215,
      bedTempC: 60,
      bedFirstLayerC: 60,
      coolingMinPct: 100,
      coolingMaxPct: 100,
      bridgeFanPct: 100,
      disableFanFirstLayers: 1,
      retractionLengthMm: 0.8,
      retractionSpeedMmS: 40,
      densityGCm3: 1.24,
      costPerKg: 22,
      maxVolumetricFlowMm3S: 15,
      notes: 'Standard rigid prototyping PLA with full part cooling.',
      updatedAt: now,
    },
    {
      id: 'mat-generic-petg',
      name: 'Generic PETG',
      materialType: 'PETG',
      isBuiltin: true,
      colorHex: '#34d399',
      nozzleTempC: 240,
      nozzleFirstLayerC: 240,
      bedTempC: 80,
      bedFirstLayerC: 80,
      coolingMinPct: 20,
      coolingMaxPct: 50,
      bridgeFanPct: 60,
      disableFanFirstLayers: 3,
      retractionLengthMm: 1.0,
      retractionSpeedMmS: 35,
      densityGCm3: 1.27,
      costPerKg: 25,
      maxVolumetricFlowMm3S: 11,
      notes: 'Tough chemical-resistant PETG with moderated part cooling.',
      updatedAt: now,
    },
    {
      id: 'mat-generic-abs',
      name: 'Generic ABS',
      materialType: 'ABS',
      isBuiltin: true,
      colorHex: '#f59e0b',
      nozzleTempC: 255,
      nozzleFirstLayerC: 255,
      bedTempC: 100,
      bedFirstLayerC: 100,
      coolingMinPct: 0,
      coolingMaxPct: 15,
      bridgeFanPct: 25,
      disableFanFirstLayers: 4,
      retractionLengthMm: 0.8,
      retractionSpeedMmS: 40,
      densityGCm3: 1.04,
      costPerKg: 26,
      maxVolumetricFlowMm3S: 14,
      notes: 'Requires enclosed chamber / ventilated workspace.',
      updatedAt: now,
    },
    {
      id: 'mat-generic-asa',
      name: 'Generic ASA (UV Resistant)',
      materialType: 'ASA',
      isBuiltin: true,
      colorHex: '#fb7185',
      nozzleTempC: 260,
      nozzleFirstLayerC: 260,
      bedTempC: 105,
      bedFirstLayerC: 105,
      coolingMinPct: 0,
      coolingMaxPct: 15,
      bridgeFanPct: 25,
      disableFanFirstLayers: 4,
      retractionLengthMm: 0.8,
      retractionSpeedMmS: 40,
      densityGCm3: 1.07,
      costPerKg: 32,
      maxVolumetricFlowMm3S: 13,
      notes: 'Outdoor UV-stable engineering thermoplastics.',
      updatedAt: now,
    },
    {
      id: 'mat-generic-tpu',
      name: 'Generic TPU 95A',
      materialType: 'TPU',
      isBuiltin: true,
      colorHex: '#a78bfa',
      nozzleTempC: 225,
      nozzleFirstLayerC: 228,
      bedTempC: 50,
      bedFirstLayerC: 50,
      coolingMinPct: 50,
      coolingMaxPct: 80,
      bridgeFanPct: 80,
      disableFanFirstLayers: 2,
      retractionLengthMm: 0.4,
      retractionSpeedMmS: 20,
      densityGCm3: 1.21,
      costPerKg: 34,
      maxVolumetricFlowMm3S: 3.5,
      notes: 'Flexible elastomer; reduce print speed & disable fast retractions.',
      updatedAt: now,
    },
    {
      id: 'mat-generic-nylon',
      name: 'Generic PA6 Nylon',
      materialType: 'NYLON',
      isBuiltin: true,
      colorHex: '#94a3b8',
      nozzleTempC: 275,
      nozzleFirstLayerC: 280,
      bedTempC: 95,
      bedFirstLayerC: 95,
      coolingMinPct: 0,
      coolingMaxPct: 10,
      bridgeFanPct: 20,
      disableFanFirstLayers: 5,
      retractionLengthMm: 1.0,
      retractionSpeedMmS: 35,
      densityGCm3: 1.14,
      costPerKg: 58,
      maxVolumetricFlowMm3S: 9,
      notes: 'Requires dry filament & all-metal high-temperature hotend.',
      updatedAt: now,
    },
  ];
}

function clampFinite(value: unknown, min: number, max: number, label: string): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`);
  }
  return num;
}

function sanitizeSafeGcodeTemplate(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  if (cleaned.length > 4000) {
    throw new Error('Start/End G-code template exceeds 4000 character limit.');
  }
  return cleaned;
}

export function validatePrinterHardwareProfileInput(
  raw: unknown,
  existing?: PrinterHardwareProfile
): PrinterHardwareProfile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Printer profile payload must be an object.');
  }
  const obj = raw as Record<string, unknown>;
  const name = String(obj.name ?? existing?.name ?? '').trim();
  if (!name || name.length > 80) {
    throw new Error('Printer profile name is required (1–80 characters).');
  }

  const bv = (obj.buildVolumeMm ?? existing?.buildVolumeMm ?? {}) as Record<string, unknown>;
  const bx = clampFinite(bv.x ?? 220, 40, 1000, 'Build volume X');
  const by = clampFinite(bv.y ?? 220, 40, 1000, 'Build volume Y');
  const bz = clampFinite(bv.z ?? 250, 40, 1200, 'Build volume Z');

  const originRaw = String(obj.originMode ?? existing?.originMode ?? 'front-left');
  const originMode: BedOriginMode = originRaw === 'center' ? 'center' : 'front-left';

  const motionRaw = String(obj.motionSystem ?? existing?.motionSystem ?? 'bed-slinger');
  const validMotions = new Set<MotionSystemType>(['cartesian', 'corexy', 'delta', 'bed-slinger']);
  const motionSystem: MotionSystemType = validMotions.has(motionRaw as MotionSystemType)
    ? (motionRaw as MotionSystemType)
    : 'cartesian';

  const engineRaw = String(obj.slicerEngine ?? existing?.slicerEngine ?? 'prusaslicer');
  const slicerEngine: SupportedSlicerEngineId =
    engineRaw === 'orcaslicer' ? 'orcaslicer' : 'prusaslicer';

  const filRaw = Number(obj.filamentDiameterMm ?? existing?.filamentDiameterMm ?? 1.75);
  const filamentDiameterMm = filRaw === 2.85 ? 2.85 : 1.75;

  return {
    id: existing?.id ?? `hw-${crypto.randomUUID().slice(0, 8)}`,
    name,
    manufacturer: String(obj.manufacturer ?? existing?.manufacturer ?? 'Custom').trim().slice(0, 60) || 'Custom',
    model: String(obj.model ?? existing?.model ?? name).trim().slice(0, 60) || name,
    isBuiltin: existing ? existing.isBuiltin : false,
    compatiblePrinterId:
      typeof obj.compatiblePrinterId === 'string'
        ? obj.compatiblePrinterId.trim() || null
        : existing?.compatiblePrinterId ?? null,
    buildVolumeMm: { x: bx, y: by, z: bz },
    originMode,
    nozzleDiameterMm: clampFinite(obj.nozzleDiameterMm ?? existing?.nozzleDiameterMm ?? 0.4, 0.1, 2.0, 'Nozzle diameter'),
    extruderCount: Math.trunc(clampFinite(obj.extruderCount ?? existing?.extruderCount ?? 1, 1, 8, 'Extruder count')),
    filamentDiameterMm,
    motionSystem,
    maxNozzleTempC: Math.trunc(clampFinite(obj.maxNozzleTempC ?? existing?.maxNozzleTempC ?? 260, 150, 500, 'Max nozzle temp')),
    maxBedTempC: Math.trunc(clampFinite(obj.maxBedTempC ?? existing?.maxBedTempC ?? 110, 0, 200, 'Max bed temp')),
    maxPrintSpeedMmS: Math.trunc(clampFinite(obj.maxPrintSpeedMmS ?? existing?.maxPrintSpeedMmS ?? 200, 10, 1000, 'Max print speed')),
    maxAccelerationMmS2: Math.trunc(clampFinite(obj.maxAccelerationMmS2 ?? existing?.maxAccelerationMmS2 ?? 3000, 100, 50000, 'Max acceleration')),
    slicerEngine,
    startGcode: sanitizeSafeGcodeTemplate(obj.startGcode, existing?.startGcode ?? DEFAULT_START_GCODE),
    endGcode: sanitizeSafeGcodeTemplate(obj.endGcode, existing?.endGcode ?? DEFAULT_END_GCODE),
    machineNotes:
      typeof obj.machineNotes === 'string'
        ? obj.machineNotes.trim().slice(0, 300)
        : existing?.machineNotes,
    updatedAt: new Date().toISOString(),
  };
}

export function validateMaterialProfileInput(
  raw: unknown,
  existing?: MaterialProfile
): MaterialProfile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Material profile payload must be an object.');
  }
  const obj = raw as Record<string, unknown>;
  const name = String(obj.name ?? existing?.name ?? '').trim();
  if (!name || name.length > 80) {
    throw new Error('Material profile name is required (1–80 characters).');
  }

  const validTypes = new Set<MaterialFamily>(['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'NYLON', 'OTHER']);
  const typeRaw = String(obj.materialType ?? existing?.materialType ?? 'PLA').toUpperCase();
  const materialType: MaterialFamily = validTypes.has(typeRaw as MaterialFamily)
    ? (typeRaw as MaterialFamily)
    : 'OTHER';

  const colorRaw = String(obj.colorHex ?? existing?.colorHex ?? '#38bdf8').trim();
  const colorHex = /^#[0-9a-fA-F]{6}$/.test(colorRaw) ? colorRaw : '#38bdf8';

  return {
    id: existing?.id ?? `mat-${crypto.randomUUID().slice(0, 8)}`,
    name,
    materialType,
    isBuiltin: existing ? existing.isBuiltin : false,
    colorHex,
    nozzleTempC: Math.trunc(clampFinite(obj.nozzleTempC ?? existing?.nozzleTempC ?? 210, 140, 450, 'Nozzle temp')),
    nozzleFirstLayerC: Math.trunc(clampFinite(obj.nozzleFirstLayerC ?? existing?.nozzleFirstLayerC ?? 215, 140, 450, 'First-layer nozzle temp')),
    bedTempC: Math.trunc(clampFinite(obj.bedTempC ?? existing?.bedTempC ?? 60, 0, 180, 'Bed temp')),
    bedFirstLayerC: Math.trunc(clampFinite(obj.bedFirstLayerC ?? existing?.bedFirstLayerC ?? 60, 0, 180, 'First-layer bed temp')),
    coolingMinPct: Math.trunc(clampFinite(obj.coolingMinPct ?? existing?.coolingMinPct ?? 50, 0, 100, 'Min cooling fan')),
    coolingMaxPct: Math.trunc(clampFinite(obj.coolingMaxPct ?? existing?.coolingMaxPct ?? 100, 0, 100, 'Max cooling fan')),
    bridgeFanPct: Math.trunc(clampFinite(obj.bridgeFanPct ?? existing?.bridgeFanPct ?? 100, 0, 100, 'Bridge fan')),
    disableFanFirstLayers: Math.trunc(clampFinite(obj.disableFanFirstLayers ?? existing?.disableFanFirstLayers ?? 1, 0, 20, 'Disable fan first layers')),
    retractionLengthMm: clampFinite(obj.retractionLengthMm ?? existing?.retractionLengthMm ?? 0.8, 0, 15, 'Retraction length'),
    retractionSpeedMmS: Math.trunc(clampFinite(obj.retractionSpeedMmS ?? existing?.retractionSpeedMmS ?? 40, 5, 120, 'Retraction speed')),
    densityGCm3: clampFinite(obj.densityGCm3 ?? existing?.densityGCm3 ?? 1.24, 0.5, 4.0, 'Filament density'),
    costPerKg: clampFinite(obj.costPerKg ?? existing?.costPerKg ?? 25, 0, 500, 'Cost per kg'),
    maxVolumetricFlowMm3S: clampFinite(obj.maxVolumetricFlowMm3S ?? existing?.maxVolumetricFlowMm3S ?? 12, 1, 60, 'Max volumetric flow'),
    notes: typeof obj.notes === 'string' ? obj.notes.trim().slice(0, 300) : existing?.notes,
    updatedAt: new Date().toISOString(),
  };
}

export function validateSlicingSettingsInput(raw: unknown): SlicingSettings {
  const base = createDefaultSlicingSettings('standard');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  const obj = raw as Record<string, unknown>;
  const presets = new Set(['draft', 'standard', 'fine', 'ultra', 'custom']);
  const patterns = new Set(['gyroid', 'grid', 'rectilinear', 'cubic', 'honeycomb', 'triangles']);
  const supports = new Set(['none', 'buildplate', 'everywhere', 'organic']);
  const adhesions = new Set(['none', 'skirt', 'brim', 'raft']);

  return {
    qualityPreset: presets.has(String(obj.qualityPreset))
      ? (String(obj.qualityPreset) as SlicingSettings['qualityPreset'])
      : base.qualityPreset,
    layerHeightMm: clampFinite(obj.layerHeightMm ?? base.layerHeightMm, 0.04, 1.2, 'Layer height'),
    firstLayerHeightMm: clampFinite(obj.firstLayerHeightMm ?? base.firstLayerHeightMm, 0.08, 1.2, 'First layer height'),
    wallLoops: Math.trunc(clampFinite(obj.wallLoops ?? base.wallLoops, 1, 20, 'Wall loops')),
    topShellLayers: Math.trunc(clampFinite(obj.topShellLayers ?? base.topShellLayers, 0, 30, 'Top layers')),
    bottomShellLayers: Math.trunc(clampFinite(obj.bottomShellLayers ?? base.bottomShellLayers, 0, 30, 'Bottom layers')),
    infillDensityPct: Math.trunc(clampFinite(obj.infillDensityPct ?? base.infillDensityPct, 0, 100, 'Infill density')),
    infillPattern: patterns.has(String(obj.infillPattern))
      ? (String(obj.infillPattern) as SlicingSettings['infillPattern'])
      : base.infillPattern,
    supportMode: supports.has(String(obj.supportMode))
      ? (String(obj.supportMode) as SlicingSettings['supportMode'])
      : base.supportMode,
    supportThresholdDeg: Math.trunc(clampFinite(obj.supportThresholdDeg ?? base.supportThresholdDeg, 10, 80, 'Support threshold')),
    supportDensityPct: Math.trunc(clampFinite(obj.supportDensityPct ?? base.supportDensityPct, 5, 60, 'Support density')),
    adhesionMode: adhesions.has(String(obj.adhesionMode))
      ? (String(obj.adhesionMode) as SlicingSettings['adhesionMode'])
      : base.adhesionMode,
    brimWidthMm: clampFinite(obj.brimWidthMm ?? base.brimWidthMm, 0, 30, 'Brim width'),
    printSpeedMmS: Math.trunc(clampFinite(obj.printSpeedMmS ?? base.printSpeedMmS, 5, 600, 'Print speed')),
    firstLayerSpeedMmS: Math.trunc(clampFinite(obj.firstLayerSpeedMmS ?? base.firstLayerSpeedMmS, 5, 200, 'First layer speed')),
    travelSpeedMmS: Math.trunc(clampFinite(obj.travelSpeedMmS ?? base.travelSpeedMmS, 20, 800, 'Travel speed')),
    zHopMm: clampFinite(obj.zHopMm ?? base.zHopMm, 0, 5, 'Z-hop'),
    extrusionMultiplier: clampFinite(obj.extrusionMultiplier ?? base.extrusionMultiplier, 0.7, 1.3, 'Extrusion multiplier'),
    spiralVase: Boolean(obj.spiralVase),
  };
}

export function evaluateProfileCompatibility(
  printer: PrinterHardwareProfile,
  material: MaterialProfile,
  settings: SlicingSettings
): ProfileCompatibilityIssue[] {
  const issues: ProfileCompatibilityIssue[] = [];

  if (material.nozzleTempC > printer.maxNozzleTempC || material.nozzleFirstLayerC > printer.maxNozzleTempC) {
    issues.push({
      severity: 'error',
      code: 'NOZZLE_TEMP_EXCEEDS_LIMIT',
      message: `${material.name} requires up to ${Math.max(material.nozzleTempC, material.nozzleFirstLayerC)} °C nozzle, exceeding ${printer.name} limit (${printer.maxNozzleTempC} °C).`,
    });
  }

  if (material.bedTempC > printer.maxBedTempC || material.bedFirstLayerC > printer.maxBedTempC) {
    issues.push({
      severity: 'error',
      code: 'BED_TEMP_EXCEEDS_LIMIT',
      message: `${material.name} requires up to ${Math.max(material.bedTempC, material.bedFirstLayerC)} °C bed, exceeding ${printer.name} limit (${printer.maxBedTempC} °C).`,
    });
  }

  if (settings.layerHeightMm > printer.nozzleDiameterMm * 0.8) {
    issues.push({
      severity: 'error',
      code: 'LAYER_HEIGHT_EXCEEDS_NOZZLE',
      message: `Layer height (${settings.layerHeightMm} mm) exceeds 80% of nozzle diameter (${printer.nozzleDiameterMm} mm).`,
    });
  }

  if (settings.firstLayerHeightMm > printer.nozzleDiameterMm * 0.85) {
    issues.push({
      severity: 'warning',
      code: 'FIRST_LAYER_THICK',
      message: `First layer height (${settings.firstLayerHeightMm} mm) is very thick for a ${printer.nozzleDiameterMm} mm nozzle.`,
    });
  }

  if (settings.printSpeedMmS > printer.maxPrintSpeedMmS) {
    issues.push({
      severity: 'warning',
      code: 'SPEED_EXCEEDS_PRINTER_LIMIT',
      message: `Requested speed (${settings.printSpeedMmS} mm/s) exceeds profile max (${printer.maxPrintSpeedMmS} mm/s).`,
    });
  }

  if (material.materialType === 'TPU' && settings.printSpeedMmS > 60) {
    issues.push({
      severity: 'warning',
      code: 'TPU_SPEED_HIGH',
      message: 'TPU 95A typically prints best below 45–60 mm/s to avoid extruder buckling.',
    });
  }

  if ((material.materialType === 'ABS' || material.materialType === 'ASA') && material.coolingMaxPct > 40) {
    issues.push({
      severity: 'warning',
      code: 'HIGH_COOLING_FOR_ABS',
      message: 'High part cooling on ABS/ASA increases warping and layer delamination risk.',
    });
  }

  if (settings.spiralVase && settings.supportMode !== 'none') {
    issues.push({
      severity: 'warning',
      code: 'SPIRAL_VASE_SUPPORTS',
      message: 'Spiral vase mode is incompatible with generated supports; supports will be disabled.',
    });
  }

  return issues;
}

function escapeIniMultiline(text: string): string {
  return text.replace(/\r?\n/g, '\\n');
}

export function buildPrusaSlicerIni(
  printer: PrinterHardwareProfile,
  material: MaterialProfile,
  settings: SlicingSettings
): string {
  const bx = printer.buildVolumeMm.x;
  const by = printer.buildVolumeMm.y;
  const bedShape =
    printer.originMode === 'center'
      ? `${-bx / 2}x${-by / 2},${bx / 2}x${-by / 2},${bx / 2}x${by / 2},${-bx / 2}x${by / 2}`
      : `0x0,${bx}x0,${bx}x${by},0x${by}`;

  const supportEnabled = settings.supportMode !== 'none' && !settings.spiralVase;
  const supportStyle = settings.supportMode === 'organic' ? 'organic' : 'grid';
  const supportBuildplateOnly = settings.supportMode === 'buildplate' ? 1 : 0;

  const lines = [
    '# Generated by Jarvis 3D Print Studio',
    `bed_shape = ${bedShape}`,
    `max_print_height = ${printer.buildVolumeMm.z}`,
    `nozzle_diameter = ${printer.nozzleDiameterMm}`,
    `filament_diameter = ${printer.filamentDiameterMm}`,
    `gcode_flavor = marlin2`,
    `start_gcode = ${escapeIniMultiline(printer.startGcode)}`,
    `end_gcode = ${escapeIniMultiline(printer.endGcode)}`,
    `machine_max_acceleration_x = ${printer.maxAccelerationMmS2}`,
    `machine_max_acceleration_y = ${printer.maxAccelerationMmS2}`,
    `machine_max_feedrate_x = ${printer.maxPrintSpeedMmS}`,
    `machine_max_feedrate_y = ${printer.maxPrintSpeedMmS}`,
    `temperature = ${material.nozzleTempC}`,
    `first_layer_temperature = ${material.nozzleFirstLayerC}`,
    `bed_temperature = ${material.bedTempC}`,
    `first_layer_bed_temperature = ${material.bedFirstLayerC}`,
    `min_fan_speed = ${material.coolingMinPct}`,
    `max_fan_speed = ${material.coolingMaxPct}`,
    `bridge_fan_speed = ${material.bridgeFanPct}`,
    `disable_fan_first_layers = ${material.disableFanFirstLayers}`,
    `retract_length = ${material.retractionLengthMm}`,
    `retract_speed = ${material.retractionSpeedMmS}`,
    `filament_density = ${material.densityGCm3}`,
    `filament_cost = ${material.costPerKg}`,
    `filament_max_volumetric_speed = ${material.maxVolumetricFlowMm3S}`,
    `extrusion_multiplier = ${settings.extrusionMultiplier}`,
    `layer_height = ${settings.layerHeightMm}`,
    `first_layer_height = ${settings.firstLayerHeightMm}`,
    `perimeters = ${settings.wallLoops}`,
    `top_solid_layers = ${settings.topShellLayers}`,
    `bottom_solid_layers = ${settings.bottomShellLayers}`,
    `fill_density = ${settings.infillDensityPct}%`,
    `fill_pattern = ${settings.infillPattern === 'rectilinear' ? 'alignedrectilinear' : settings.infillPattern}`,
    `support_material = ${supportEnabled ? 1 : 0}`,
    `support_material_buildplate_only = ${supportBuildplateOnly}`,
    `support_material_threshold = ${settings.supportThresholdDeg}`,
    `support_material_style = ${supportStyle}`,
    `skirts = ${settings.adhesionMode === 'skirt' ? 2 : 0}`,
    `brim_width = ${settings.adhesionMode === 'brim' ? settings.brimWidthMm : 0}`,
    `raft_layers = ${settings.adhesionMode === 'raft' ? 3 : 0}`,
    `perimeter_speed = ${settings.printSpeedMmS}`,
    `infill_speed = ${settings.printSpeedMmS}`,
    `first_layer_speed = ${settings.firstLayerSpeedMmS}`,
    `travel_speed = ${settings.travelSpeedMmS}`,
    `retract_lift = ${settings.zHopMm}`,
    `spiral_vase = ${settings.spiralVase ? 1 : 0}`,
  ];

  return lines.join('\n') + '\n';
}
