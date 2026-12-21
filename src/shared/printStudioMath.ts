import type {
  BuildPlateCollisionPair,
  BuildPlateObject,
  BuildPlateValidationResult,
  Dimensions3D,
  PrinterHardwareProfile,
  QualityPresetId,
  SlicingSettings,
  Vector3D,
} from './printStudioTypes';

export const QUALITY_PRESETS: Record<
  Exclude<QualityPresetId, 'custom'>,
  { layerHeightMm: number; firstLayerHeightMm: number; printSpeedMmS: number; wallLoops: number }
> = {
  draft: { layerHeightMm: 0.28, firstLayerHeightMm: 0.28, printSpeedMmS: 95, wallLoops: 2 },
  standard: { layerHeightMm: 0.2, firstLayerHeightMm: 0.2, printSpeedMmS: 80, wallLoops: 3 },
  fine: { layerHeightMm: 0.14, firstLayerHeightMm: 0.2, printSpeedMmS: 60, wallLoops: 3 },
  ultra: { layerHeightMm: 0.1, firstLayerHeightMm: 0.16, printSpeedMmS: 45, wallLoops: 4 },
};

export function createDefaultSlicingSettings(preset: QualityPresetId = 'standard'): SlicingSettings {
  const cfg = preset === 'custom' ? QUALITY_PRESETS.standard : (QUALITY_PRESETS[preset] ?? QUALITY_PRESETS.standard);
  return {
    qualityPreset: preset,
    layerHeightMm: cfg.layerHeightMm,
    firstLayerHeightMm: cfg.firstLayerHeightMm,
    wallLoops: cfg.wallLoops,
    topShellLayers: 4,
    bottomShellLayers: 4,
    infillDensityPct: 15,
    infillPattern: 'gyroid',
    supportMode: 'none',
    supportThresholdDeg: 45,
    supportDensityPct: 15,
    adhesionMode: 'skirt',
    brimWidthMm: 5,
    printSpeedMmS: cfg.printSpeedMmS,
    firstLayerSpeedMmS: 30,
    travelSpeedMmS: 150,
    zHopMm: 0.2,
    extrusionMultiplier: 1.0,
    spiralVase: false,
  };
}

export function snapNumericValue(value: number, stepMm: number): number {
  if (!Number.isFinite(value)) return 0;
  if (!Number.isFinite(stepMm) || stepMm <= 0) return value;
  return Math.round(value / stepMm) * stepMm;
}

/**
 * Computes the axis-aligned bounding box extents (in mm) of an object originally sized
 * `baseDimensionsMm`, after applying scale and XYZ Euler rotation (in degrees).
 */
export function computeTransformedExtent(
  baseDimensionsMm: Dimensions3D,
  rotationDeg: Vector3D,
  scale: Vector3D
): Dimensions3D {
  const sx = Math.abs(baseDimensionsMm.x * (Number.isFinite(scale.x) ? scale.x : 1));
  const sy = Math.abs(baseDimensionsMm.y * (Number.isFinite(scale.y) ? scale.y : 1));
  const sz = Math.abs(baseDimensionsMm.z * (Number.isFinite(scale.z) ? scale.z : 1));

  const rx = ((Number.isFinite(rotationDeg.x) ? rotationDeg.x : 0) * Math.PI) / 180;
  const ry = ((Number.isFinite(rotationDeg.y) ? rotationDeg.y : 0) * Math.PI) / 180;
  const rz = ((Number.isFinite(rotationDeg.z) ? rotationDeg.z : 0) * Math.PI) / 180;

  const cx = Math.cos(rx);
  const snx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sny = Math.sin(ry);
  const cz = Math.cos(rz);
  const snz = Math.sin(rz);

  // Intrinsic XYZ rotation matrix elements R = Rx * Ry * Rz
  const m00 = cy * cz;
  const m01 = -cy * snz;
  const m02 = sny;

  const m10 = snx * sny * cz + cx * snz;
  const m11 = -snx * sny * snz + cx * cz;
  const m12 = -snx * cy;

  const m20 = -cx * sny * cz + snx * snz;
  const m21 = cx * sny * snz + snx * cz;
  const m22 = cx * cy;

  return {
    x: Number((Math.abs(m00) * sx + Math.abs(m01) * sy + Math.abs(m02) * sz).toFixed(3)),
    y: Number((Math.abs(m10) * sx + Math.abs(m11) * sy + Math.abs(m12) * sz).toFixed(3)),
    z: Number((Math.abs(m20) * sx + Math.abs(m21) * sy + Math.abs(m22) * sz).toFixed(3)),
  };
}

export interface ObjectWorldBounds {
  instanceId: string;
  name: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  extent: Dimensions3D;
}

export function getBuildPlateObjectBounds(obj: BuildPlateObject): ObjectWorldBounds {
  const extent = computeTransformedExtent(obj.baseDimensionsMm, obj.rotationDeg, obj.scale);
  const hx = extent.x / 2;
  const hy = extent.y / 2;
  const minZ = obj.positionMm.z;
  return {
    instanceId: obj.instanceId,
    name: obj.name,
    minX: obj.positionMm.x - hx,
    maxX: obj.positionMm.x + hx,
    minY: obj.positionMm.y - hy,
    maxY: obj.positionMm.y + hy,
    minZ,
    maxZ: minZ + extent.z,
    extent,
  };
}

export function validateBuildPlateLayout(
  objects: BuildPlateObject[],
  printerProfile: Pick<PrinterHardwareProfile, 'buildVolumeMm' | 'name'>
): BuildPlateValidationResult {
  const active = objects.filter((o) => o.visible);
  const halfX = printerProfile.buildVolumeMm.x / 2;
  const halfY = printerProfile.buildVolumeMm.y / 2;
  const maxZ = printerProfile.buildVolumeMm.z;
  const eps = 0.05;

  const outOfBoundsIds: string[] = [];
  const floatingIds: string[] = [];
  const collisions: BuildPlateCollisionPair[] = [];
  const warnings: string[] = [];

  const boundsList = active.map((obj) => getBuildPlateObjectBounds(obj));

  for (const b of boundsList) {
    if (
      b.minX < -halfX - eps ||
      b.maxX > halfX + eps ||
      b.minY < -halfY - eps ||
      b.maxY > halfY + eps ||
      b.minZ < -eps ||
      b.maxZ > maxZ + eps
    ) {
      outOfBoundsIds.push(b.instanceId);
      warnings.push(
        `"${b.name}" exceeds "${printerProfile.name}" usable build volume (${printerProfile.buildVolumeMm.x}×${printerProfile.buildVolumeMm.y}×${printerProfile.buildVolumeMm.z} mm).`
      );
    }
    if (b.minZ > 0.25) {
      floatingIds.push(b.instanceId);
      warnings.push(`"${b.name}" is raised ${b.minZ.toFixed(1)} mm above the build plate.`);
    }
  }

  for (let i = 0; i < boundsList.length; i++) {
    for (let j = i + 1; j < boundsList.length; j++) {
      const a = boundsList[i];
      const b = boundsList[j];
      const overlapX = a.minX < b.maxX - 0.1 && a.maxX > b.minX + 0.1;
      const overlapY = a.minY < b.maxY - 0.1 && a.maxY > b.minY + 0.1;
      const overlapZ = a.minZ < b.maxZ - 0.1 && a.maxZ > b.minZ + 0.1;
      if (overlapX && overlapY && overlapZ) {
        collisions.push({
          aId: a.instanceId,
          bId: b.instanceId,
          aName: a.name,
          bName: b.name,
        });
        warnings.push(`Collision detected between "${a.name}" and "${b.name}".`);
      }
    }
  }

  return {
    valid: outOfBoundsIds.length === 0 && collisions.length === 0,
    outOfBoundsIds,
    floatingIds,
    collisions,
    warnings,
  };
}

/**
 * Deterministic shelf-packing arrangement placing all visible objects cleanly within the bed
 * centered around (0, 0) while preserving Z = 0 grounding and existing rotations/scales.
 */
export function autoArrangeBuildPlateObjects(
  objects: BuildPlateObject[],
  buildVolumeMm: Dimensions3D,
  gapMm = 8
): BuildPlateObject[] {
  if (objects.length === 0) return objects;

  const entries = objects.map((obj) => ({
    obj,
    extent: computeTransformedExtent(obj.baseDimensionsMm, obj.rotationDeg, obj.scale),
  }));

  if (entries.length === 1) {
    const only = entries[0].obj;
    return [{ ...only, positionMm: { x: 0, y: 0, z: 0 } }];
  }

  // Sort tallest-depth first for cleaner shelf packing
  const sorted = [...entries].sort((a, b) => b.extent.y - a.extent.y);
  const maxShelfWidth = Math.max(40, buildVolumeMm.x - 8);

  const placed = new Map<string, { x: number; y: number; w: number; h: number }>();
  let cursorX = 0;
  let cursorY = 0;
  let rowHeight = 0;
  let maxUsedW = 0;

  for (const item of sorted) {
    const w = Math.max(1, item.extent.x);
    const h = Math.max(1, item.extent.y);

    if (cursorX > 0 && cursorX + w > maxShelfWidth) {
      cursorX = 0;
      cursorY += rowHeight + gapMm;
      rowHeight = 0;
    }

    placed.set(item.obj.instanceId, {
      x: cursorX + w / 2,
      y: cursorY + h / 2,
      w,
      h,
    });

    cursorX += w + gapMm;
    maxUsedW = Math.max(maxUsedW, cursorX - gapMm);
    rowHeight = Math.max(rowHeight, h);
  }

  const totalH = cursorY + rowHeight;
  const offsetX = maxUsedW / 2;
  const offsetY = totalH / 2;

  return objects.map((obj) => {
    const box = placed.get(obj.instanceId);
    if (!box) return obj;
    return {
      ...obj,
      positionMm: {
        x: Number((box.x - offsetX).toFixed(2)),
        y: Number((box.y - offsetY).toFixed(2)),
        z: 0,
      },
    };
  });
}
