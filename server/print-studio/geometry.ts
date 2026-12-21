import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type {
  BedOriginMode,
  BuildPlateObject,
  Dimensions3D,
  GcodeLayerPreview,
  GcodeToolpathPreview,
  SliceResultEstimate,
  StudioModelFormat,
  Vector3D,
} from '../../src/shared/printStudioTypes';

export const MAX_MODEL_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_3MF_DECOMPRESSED_BYTES = 80 * 1024 * 1024;
export const MAX_PREVIEW_LAYERS = 350;
export const MAX_SEGMENTS_PER_LAYER = 1600;

export interface ParsedModelInspection {
  format: StudioModelFormat;
  triangleCount: number;
  dimensionsMm: Dimensions3D;
  boundsMinMm: Vector3D;
  boundsMaxMm: Vector3D;
  sha256: string;
  fileSizeBytes: number;
  gcodeEstimate?: SliceResultEstimate | null;
}

export function detectModelFormatFromFilename(filename: string): StudioModelFormat | null {
  const lower = String(filename ?? '').trim().toLowerCase();
  if (lower.endsWith('.stl')) return 'stl';
  if (lower.endsWith('.3mf')) return '3mf';
  if (lower.endsWith('.obj')) return 'obj';
  if (lower.endsWith('.gcode') || lower.endsWith('.gco')) return 'gcode';
  return null;
}

function updateBounds(
  bounds: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number },
  x: number,
  y: number,
  z: number
): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
  if (x < bounds.minX) bounds.minX = x;
  if (y < bounds.minY) bounds.minY = y;
  if (z < bounds.minZ) bounds.minZ = z;
  if (x > bounds.maxX) bounds.maxX = x;
  if (y > bounds.maxY) bounds.maxY = y;
  if (z > bounds.maxZ) bounds.maxZ = z;
}

function finalizeBounds(bounds: {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}): { boundsMinMm: Vector3D; boundsMaxMm: Vector3D; dimensionsMm: Dimensions3D } {
  if (!Number.isFinite(bounds.minX) || !Number.isFinite(bounds.maxX)) {
    throw new Error('Model contains no valid 3D geometry vertices.');
  }
  const min: Vector3D = {
    x: Number(bounds.minX.toFixed(3)),
    y: Number(bounds.minY.toFixed(3)),
    z: Number(bounds.minZ.toFixed(3)),
  };
  const max: Vector3D = {
    x: Number(bounds.maxX.toFixed(3)),
    y: Number(bounds.maxY.toFixed(3)),
    z: Number(bounds.maxZ.toFixed(3)),
  };
  return {
    boundsMinMm: min,
    boundsMaxMm: max,
    dimensionsMm: {
      x: Number(Math.max(0.01, max.x - min.x).toFixed(3)),
      y: Number(Math.max(0.01, max.y - min.y).toFixed(3)),
      z: Number(Math.max(0.01, max.z - min.z).toFixed(3)),
    },
  };
}

function isBinaryStlBuffer(buffer: Buffer): boolean {
  if (buffer.length < 84) return false;
  const triCount = buffer.readUInt32LE(80);
  const expectedSize = 84 + triCount * 50;
  if (expectedSize === buffer.length && triCount > 0) {
    return true;
  }
  const headText = buffer.subarray(0, Math.min(256, buffer.length)).toString('utf8');
  if (/^\s*solid\b/i.test(headText) && /\bfacet\s+normal\b/i.test(buffer.subarray(0, Math.min(4096, buffer.length)).toString('utf8'))) {
    return false;
  }
  return buffer.length >= 84 && expectedSize <= buffer.length + 256 && triCount > 0 && triCount < 25_000_000;
}

export function extractStlTriangles(buffer: Buffer): {
  triangles: Float32Array;
  triangleCount: number;
  boundsMinMm: Vector3D;
  boundsMaxMm: Vector3D;
  dimensionsMm: Dimensions3D;
} {
  if (buffer.length === 0) {
    throw new Error('STL file is empty.');
  }
  const bounds = {
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
  };

  if (isBinaryStlBuffer(buffer)) {
    const triCount = buffer.readUInt32LE(80);
    if (triCount === 0 || 84 + triCount * 50 > buffer.length) {
      throw new Error('Invalid or truncated binary STL triangle data.');
    }
    const triangles = new Float32Array(triCount * 9);
    let offset = 84;
    for (let i = 0; i < triCount; i++) {
      // Skip 12-byte normal, read 3 vertices (9 float32s)
      const base = i * 9;
      for (let v = 0; v < 3; v++) {
        const vx = buffer.readFloatLE(offset + 12 + v * 12);
        const vy = buffer.readFloatLE(offset + 16 + v * 12);
        const vz = buffer.readFloatLE(offset + 20 + v * 12);
        if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) {
          throw new Error('Binary STL contains non-finite vertex coordinates.');
        }
        triangles[base + v * 3] = vx;
        triangles[base + v * 3 + 1] = vy;
        triangles[base + v * 3 + 2] = vz;
        updateBounds(bounds, vx, vy, vz);
      }
      offset += 50;
    }
    return { triangles, triangleCount: triCount, ...finalizeBounds(bounds) };
  }

  // ASCII STL fallback
  const text = buffer.toString('utf8');
  if (!/^\s*solid\b/i.test(text) || !/\bvertex\b/i.test(text)) {
    throw new Error('Unsupported or corrupted STL file.');
  }
  const vertexRegex = /\bvertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  const coords: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = vertexRegex.exec(text)) !== null) {
    const vx = Number(match[1]);
    const vy = Number(match[2]);
    const vz = Number(match[3]);
    if (Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz)) {
      coords.push(vx, vy, vz);
      updateBounds(bounds, vx, vy, vz);
    }
  }
  const triCount = Math.floor(coords.length / 9);
  if (triCount <= 0) {
    throw new Error('ASCII STL contains no valid triangles.');
  }
  const triangles = new Float32Array(coords.slice(0, triCount * 9));
  return { triangles, triangleCount: triCount, ...finalizeBounds(bounds) };
}

export function extractObjTriangles(buffer: Buffer): {
  triangles: Float32Array;
  triangleCount: number;
  boundsMinMm: Vector3D;
  boundsMaxMm: Vector3D;
  dimensionsMm: Dimensions3D;
} {
  const text = buffer.toString('utf8');
  const lines = text.split(/\r?\n/);
  const vertices: number[] = [];
  const faces: number[] = [];
  const bounds = {
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('v ')) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        const x = Number(parts[1]);
        const y = Number(parts[2]);
        const z = Number(parts[3]);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          vertices.push(x, y, z);
          updateBounds(bounds, x, y, z);
        }
      }
    } else if (line.startsWith('f ')) {
      const tokens = line.slice(2).trim().split(/\s+/);
      const idxs: number[] = [];
      const vertexCount = vertices.length / 3;
      for (const tok of tokens) {
        const rawIdx = tok.split('/')[0];
        const parsed = Number(rawIdx);
        if (!Number.isInteger(parsed) || parsed === 0) continue;
        const resolved = parsed > 0 ? parsed - 1 : vertexCount + parsed;
        if (resolved >= 0 && resolved < vertexCount) {
          idxs.push(resolved);
        }
      }
      for (let i = 1; i + 1 < idxs.length; i++) {
        faces.push(idxs[0], idxs[i], idxs[i + 1]);
      }
    }
  }

  const triCount = Math.floor(faces.length / 3);
  if (vertices.length < 9 || triCount <= 0) {
    throw new Error('OBJ file contains no valid 3D faces.');
  }

  const triangles = new Float32Array(triCount * 9);
  for (let t = 0; t < triCount; t++) {
    for (let v = 0; v < 3; v++) {
      const vi = faces[t * 3 + v] * 3;
      triangles[t * 9 + v * 3] = vertices[vi];
      triangles[t * 9 + v * 3 + 1] = vertices[vi + 1];
      triangles[t * 9 + v * 3 + 2] = vertices[vi + 2];
    }
  }

  return { triangles, triangleCount: triCount, ...finalizeBounds(bounds) };
}

interface ZipEntryRecord {
  filename: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function readZipCentralDirectory(buffer: Buffer): ZipEntryRecord[] {
  // Locate End of Central Directory (0x06054b50) near tail of file
  const minOffset = Math.max(0, buffer.length - 65558);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid 3MF archive (missing ZIP directory).');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (cdOffset >= buffer.length) {
    throw new Error('Corrupted 3MF ZIP directory offset.');
  }

  const entries: ZipEntryRecord[] = [];
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries && cursor + 46 <= buffer.length; i++) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) {
      break;
    }
    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const filename = buffer
      .subarray(cursor + 46, cursor + 46 + nameLen)
      .toString('utf8');

    if (filename.includes('..') || filename.startsWith('/') || filename.startsWith('\\')) {
      throw new Error('3MF archive contains unsafe relative path traversal.');
    }

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_3MF_DECOMPRESSED_BYTES) {
      throw new Error('3MF archive exceeds safe decompressed size limit.');
    }

    entries.push({
      filename,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

function readZipEntryBuffer(buffer: Buffer, entry: ZipEntryRecord): Buffer {
  const off = entry.localHeaderOffset;
  if (off + 30 > buffer.length || buffer.readUInt32LE(off) !== 0x04034b50) {
    throw new Error(`Invalid local ZIP header for ${entry.filename}.`);
  }
  const nameLen = buffer.readUInt16LE(off + 26);
  const extraLen = buffer.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) {
    throw new Error(`Truncated 3MF entry data for ${entry.filename}.`);
  }
  const slice = buffer.subarray(dataStart, dataEnd);
  if (entry.compressionMethod === 0) {
    return slice;
  }
  if (entry.compressionMethod === 8) {
    return zlib.inflateRawSync(slice, { maxOutputLength: MAX_3MF_DECOMPRESSED_BYTES });
  }
  throw new Error(`Unsupported 3MF ZIP compression method (${entry.compressionMethod}).`);
}

export function extract3mfTriangles(buffer: Buffer): {
  triangles: Float32Array;
  triangleCount: number;
  boundsMinMm: Vector3D;
  boundsMaxMm: Vector3D;
  dimensionsMm: Dimensions3D;
} {
  if (buffer.length < 30 || buffer.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('Invalid 3MF file header (expected ZIP container).');
  }
  const entries = readZipCentralDirectory(buffer);
  const modelEntries = entries.filter((e) => /\.model$/i.test(e.filename));
  if (modelEntries.length === 0) {
    throw new Error('3MF archive does not contain a 3D .model mesh payload.');
  }

  const bounds = {
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
  };

  const allTriangles: number[] = [];

  for (const entry of modelEntries) {
    const xml = readZipEntryBuffer(buffer, entry).toString('utf8');
    // Parse <mesh> blocks safely
    const meshRegex = /<mesh\b[^>]*>([\s\S]*?)<\/mesh>/gi;
    let meshMatch: RegExpExecArray | null;
    while ((meshMatch = meshRegex.exec(xml)) !== null) {
      const meshXml = meshMatch[1];
      const vertices: number[] = [];
      const vertexRegex = /<vertex\b([^>]*)\/?>/gi;
      let vm: RegExpExecArray | null;
      while ((vm = vertexRegex.exec(meshXml)) !== null) {
        const attrs = vm[1];
        const xm = /\bx=["']([^"']+)["']/.exec(attrs);
        const ym = /\by=["']([^"']+)["']/.exec(attrs);
        const zm = /\bz=["']([^"']+)["']/.exec(attrs);
        if (xm && ym && zm) {
          const x = Number(xm[1]);
          const y = Number(ym[1]);
          const z = Number(zm[1]);
          if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
            vertices.push(x, y, z);
            updateBounds(bounds, x, y, z);
          }
        }
      }

      const vCount = vertices.length / 3;
      const triRegex = /<triangle\b([^>]*)\/?>/gi;
      let tm: RegExpExecArray | null;
      while ((tm = triRegex.exec(meshXml)) !== null) {
        const attrs = tm[1];
        const m1 = /\bv1=["'](\d+)["']/.exec(attrs);
        const m2 = /\bv2=["'](\d+)["']/.exec(attrs);
        const m3 = /\bv3=["'](\d+)["']/.exec(attrs);
        if (m1 && m2 && m3) {
          const i1 = Number(m1[1]);
          const i2 = Number(m2[1]);
          const i3 = Number(m3[1]);
          if (i1 < vCount && i2 < vCount && i3 < vCount) {
            allTriangles.push(
              vertices[i1 * 3],
              vertices[i1 * 3 + 1],
              vertices[i1 * 3 + 2],
              vertices[i2 * 3],
              vertices[i2 * 3 + 1],
              vertices[i2 * 3 + 2],
              vertices[i3 * 3],
              vertices[i3 * 3 + 1],
              vertices[i3 * 3 + 2]
            );
          }
        }
      }
    }
  }

  const triCount = Math.floor(allTriangles.length / 9);
  if (triCount <= 0) {
    throw new Error('3MF archive contains no valid triangle meshes.');
  }

  return {
    triangles: new Float32Array(allTriangles),
    triangleCount: triCount,
    ...finalizeBounds(bounds),
  };
}

export function extractModelTriangles(
  buffer: Buffer,
  format: StudioModelFormat
): {
  triangles: Float32Array;
  triangleCount: number;
  boundsMinMm: Vector3D;
  boundsMaxMm: Vector3D;
  dimensionsMm: Dimensions3D;
} {
  if (format === 'stl') return extractStlTriangles(buffer);
  if (format === 'obj') return extractObjTriangles(buffer);
  if (format === '3mf') return extract3mfTriangles(buffer);
  throw new Error(`Mesh triangle extraction is unsupported for format "${format}".`);
}

function parseEstimatedSecondsFromComment(text: string): number | null {
  const m = /;\s*estimated printing time(?:\s*\([^)]+\))?\s*=\s*([^\r\n]+)/i.exec(text);
  if (!m) return null;
  const spec = m[1];
  let total = 0;
  let matched = false;
  const d = /(\d+)\s*d/.exec(spec);
  const h = /(\d+)\s*h/.exec(spec);
  const min = /(\d+)\s*m(?!m)/.exec(spec);
  const s = /(\d+)\s*s/.exec(spec);
  if (d) {
    total += Number(d[1]) * 86400;
    matched = true;
  }
  if (h) {
    total += Number(h[1]) * 3600;
    matched = true;
  }
  if (min) {
    total += Number(min[1]) * 60;
    matched = true;
  }
  if (s) {
    total += Number(s[1]);
    matched = true;
  }
  return matched ? total : null;
}

function parseSingleNumberComment(text: string, patterns: RegExp[]): number | null {
  for (const re of patterns) {
    const m = re.exec(text);
    if (m && m[1]) {
      const val = Number(m[1]);
      if (Number.isFinite(val) && val >= 0) return val;
    }
  }
  return null;
}

export function validateGcodeContent(buffer: Buffer): string {
  if (buffer.length === 0) {
    throw new Error('G-code output file is empty.');
  }
  if (buffer.includes(0)) {
    throw new Error('G-code file contains unexpected binary NUL bytes.');
  }
  const text = buffer.toString('utf8');
  if (!/\bG[01]\b/i.test(text)) {
    throw new Error('G-code file does not contain valid motion commands (G0/G1).');
  }
  return text;
}

/**
 * Parses real G-code toolpaths and slicer-emitted metadata headers for layer-by-layer preview
 * and validation. Never invents print time or filament weight if omitted by the slicer.
 */
export function parseGcodeToolpathPreview(
  gcodeText: string,
  options: {
    jobId: string;
    filename: string;
    bedOriginMode?: BedOriginMode;
    buildVolumeMm?: Dimensions3D;
    materialDensityGCm3?: number;
    materialCostPerKg?: number;
  }
): GcodeToolpathPreview {
  const bedCenterX =
    options.bedOriginMode === 'front-left' && options.buildVolumeMm
      ? options.buildVolumeMm.x / 2
      : 0;
  const bedCenterY =
    options.bedOriginMode === 'front-left' && options.buildVolumeMm
      ? options.buildVolumeMm.y / 2
      : 0;

  const lines = gcodeText.split(/\r?\n/);
  let absXYZ = true;
  let absE = true;
  let curX = bedCenterX;
  let curY = bedCenterY;
  let curZ = 0;
  let curE = 0;

  let totalMoves = 0;
  let extrusionMoves = 0;
  let travelMoves = 0;
  let totalExtrudeMm = 0;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const layers: GcodeLayerPreview[] = [];
  let activeLayer: GcodeLayerPreview | null = null;
  let truncatedLayers = false;

  const ensureLayer = (zVal: number): GcodeLayerPreview => {
    if (activeLayer && Math.abs(activeLayer.zMm - zVal) < 0.005) {
      return activeLayer;
    }
    if (layers.length >= MAX_PREVIEW_LAYERS) {
      truncatedLayers = true;
      return activeLayer!;
    }
    const next: GcodeLayerPreview = {
      index: layers.length,
      zMm: Number(zVal.toFixed(3)),
      extrudeSegments: [],
      travelSegments: [],
      extrusionDistanceMm: 0,
    };
    layers.push(next);
    activeLayer = next;
    return next;
  };

  for (const rawLine of lines) {
    const commentIdx = rawLine.indexOf(';');
    const comment = commentIdx >= 0 ? rawLine.slice(commentIdx + 1).trim() : '';
    const code = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();

    if (comment) {
      const zMarker = /^(?:Z:|LAYER_CHANGE.*?Z[:=]\s*|LAYER:\d+\s+Z:)([-+]?\d*\.?\d+)/i.exec(comment);
      if (zMarker) {
        const parsedZ = Number(zMarker[1]);
        if (Number.isFinite(parsedZ) && parsedZ >= 0) {
          curZ = parsedZ;
          ensureLayer(curZ);
        }
      }
    }

    if (!code) continue;
    const parts = code.split(/\s+/);
    const op = parts[0].toUpperCase();

    if (op === 'G90') {
      absXYZ = true;
      continue;
    }
    if (op === 'G91') {
      absXYZ = false;
      continue;
    }
    if (op === 'M82') {
      absE = true;
      continue;
    }
    if (op === 'M83') {
      absE = false;
      continue;
    }
    if (op === 'G92') {
      for (const p of parts.slice(1)) {
        if (p.startsWith('E') || p.startsWith('e')) {
          const v = Number(p.slice(1));
          if (Number.isFinite(v)) curE = v;
        }
      }
      continue;
    }

    if (op !== 'G0' && op !== 'G1') continue;

    let nextX = curX;
    let nextY = curY;
    let nextZ = curZ;
    let nextE = curE;
    let sawX = false;
    let sawY = false;
    let sawZ = false;
    let sawE = false;

    for (const token of parts.slice(1)) {
      const axis = token[0]?.toUpperCase();
      const val = Number(token.slice(1));
      if (!Number.isFinite(val)) continue;
      if (axis === 'X') {
        nextX = absXYZ ? val : curX + val;
        sawX = true;
      } else if (axis === 'Y') {
        nextY = absXYZ ? val : curY + val;
        sawY = true;
      } else if (axis === 'Z') {
        nextZ = absXYZ ? val : curZ + val;
        sawZ = true;
      } else if (axis === 'E') {
        nextE = absE ? val : curE + val;
        sawE = true;
      }
    }

    const deltaE = sawE ? nextE - curE : 0;
    const isExtruding = deltaE > 0.0001;
    if (isExtruding) totalExtrudeMm += deltaE;

    if (sawZ && nextZ !== curZ && nextZ >= 0) {
      curZ = nextZ;
    }

    if (sawX || sawY) {
      totalMoves++;
      const layer = ensureLayer(curZ);
      const sx1 = Number((curX - bedCenterX).toFixed(2));
      const sy1 = Number((curY - bedCenterY).toFixed(2));
      const sx2 = Number((nextX - bedCenterX).toFixed(2));
      const sy2 = Number((nextY - bedCenterY).toFixed(2));

      if (isExtruding) {
        extrusionMoves++;
        if (layer.extrudeSegments.length < MAX_SEGMENTS_PER_LAYER * 4) {
          layer.extrudeSegments.push(sx1, sy1, sx2, sy2);
        }
        const segLen = Math.hypot(sx2 - sx1, sy2 - sy1);
        layer.extrusionDistanceMm = Number((layer.extrusionDistanceMm + segLen).toFixed(2));
        minX = Math.min(minX, sx1, sx2);
        maxX = Math.max(maxX, sx1, sx2);
        minY = Math.min(minY, sy1, sy2);
        maxY = Math.max(maxY, sy1, sy2);
        minZ = Math.min(minZ, curZ);
        maxZ = Math.max(maxZ, curZ);
      } else {
        travelMoves++;
        if (layer.travelSegments.length < MAX_SEGMENTS_PER_LAYER * 4) {
          layer.travelSegments.push(sx1, sy1, sx2, sy2);
        }
      }
    }

    curX = nextX;
    curY = nextY;
    curZ = nextZ;
    curE = nextE;
  }

  const headTail = `${gcodeText.slice(0, 12_000)}\n${gcodeText.slice(-16_000)}`;
  const estimatedTimeSec = parseEstimatedSecondsFromComment(headTail);
  const parsedFilamentMm = parseSingleNumberComment(headTail, [
    /;\s*filament used \[mm\]\s*=\s*([\d.]+)/i,
    /;\s*FILAMENT_USED_MM:\s*([\d.]+)/i,
  ]);
  const parsedFilamentG = parseSingleNumberComment(headTail, [
    /;\s*filament used \[g\]\s*=\s*([\d.]+)/i,
    /;\s*FILAMENT_USED_G:\s*([\d.]+)/i,
  ]);
  const parsedLayerHeight = parseSingleNumberComment(headTail, [
    /;\s*layer_height\s*=\s*([\d.]+)/i,
  ]);

  const filamentUsedMm =
    parsedFilamentMm !== null
      ? Number(parsedFilamentMm.toFixed(1))
      : totalExtrudeMm > 0
        ? Number(totalExtrudeMm.toFixed(1))
        : null;

  const filamentUsedG =
    parsedFilamentG !== null
      ? Number(parsedFilamentG.toFixed(2))
      : filamentUsedMm !== null && options.materialDensityGCm3
        ? Number(
            (
              (filamentUsedMm * Math.PI * (1.75 / 2) * (1.75 / 2) * options.materialDensityGCm3) /
              1000
            ).toFixed(2)
          )
        : null;

  const estimatedMaterialCost =
    filamentUsedG !== null && options.materialCostPerKg
      ? Number(((filamentUsedG / 1000) * options.materialCostPerKg).toFixed(2))
      : null;

  const safeMin: Vector3D = {
    x: Number.isFinite(minX) ? Number(minX.toFixed(2)) : 0,
    y: Number.isFinite(minY) ? Number(minY.toFixed(2)) : 0,
    z: Number.isFinite(minZ) ? Number(minZ.toFixed(2)) : 0,
  };
  const safeMax: Vector3D = {
    x: Number.isFinite(maxX) ? Number(maxX.toFixed(2)) : 0,
    y: Number.isFinite(maxY) ? Number(maxY.toFixed(2)) : 0,
    z: Number.isFinite(maxZ) ? Number(maxZ.toFixed(2)) : 0,
  };

  const warnings: string[] = [];
  if (options.buildVolumeMm) {
    const halfX = options.buildVolumeMm.x / 2 + 0.5;
    const halfY = options.buildVolumeMm.y / 2 + 0.5;
    if (safeMin.x < -halfX || safeMax.x > halfX || safeMin.y < -halfY || safeMax.y > halfY || safeMax.z > options.buildVolumeMm.z + 0.5) {
      warnings.push(
        `Toolpath bounds (${safeMin.x}..${safeMax.x} × ${safeMin.y}..${safeMax.y} mm, Z up to ${safeMax.z} mm) exceed build volume.`
      );
    }
  }
  if (truncatedLayers) {
    warnings.push(`Layer preview truncated at ${MAX_PREVIEW_LAYERS} layers for interactive responsiveness.`);
  }

  return {
    jobId: options.jobId,
    filename: options.filename,
    boundingBoxMinMm: safeMin,
    boundingBoxMaxMm: safeMax,
    estimate: {
      estimatedTimeSec,
      filamentUsedMm,
      filamentUsedG,
      estimatedMaterialCost,
      layerCount: layers.length,
      layerHeightMm: parsedLayerHeight,
      totalMoves,
      extrusionMoves,
      travelMoves,
    },
    layerCount: layers.length,
    truncatedLayers,
    layers,
    warnings,
  };
}

export function inspectModelBuffer(buffer: Buffer, filename: string): ParsedModelInspection {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Model file buffer is empty.');
  }
  if (buffer.length > MAX_MODEL_FILE_BYTES) {
    throw new Error(`Model file exceeds ${Math.round(MAX_MODEL_FILE_BYTES / 1024 / 1024)} MB safety limit.`);
  }
  const format = detectModelFormatFromFilename(filename);
  if (!format) {
    throw new Error('Unsupported 3D file format. Import STL, 3MF, OBJ, or pre-sliced G-code.');
  }
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  if (format === 'gcode') {
    const text = validateGcodeContent(buffer);
    const preview = parseGcodeToolpathPreview(text, { jobId: 'inspect', filename });
    return {
      format: 'gcode',
      triangleCount: 0,
      boundsMinMm: preview.boundingBoxMinMm,
      boundsMaxMm: preview.boundingBoxMaxMm,
      dimensionsMm: {
        x: Number(Math.max(0.1, preview.boundingBoxMaxMm.x - preview.boundingBoxMinMm.x).toFixed(2)),
        y: Number(Math.max(0.1, preview.boundingBoxMaxMm.y - preview.boundingBoxMinMm.y).toFixed(2)),
        z: Number(Math.max(0.1, preview.boundingBoxMaxMm.z - preview.boundingBoxMinMm.z).toFixed(2)),
      },
      sha256,
      fileSizeBytes: buffer.length,
      gcodeEstimate: preview.estimate,
    };
  }

  const parsed = extractModelTriangles(buffer, format);
  return {
    format,
    triangleCount: parsed.triangleCount,
    dimensionsMm: parsed.dimensionsMm,
    boundsMinMm: parsed.boundsMinMm,
    boundsMaxMm: parsed.boundsMaxMm,
    sha256,
    fileSizeBytes: buffer.length,
  };
}

function buildRotationMatrix(rotDeg: Vector3D): [number, number, number, number, number, number, number, number, number] {
  const rx = (rotDeg.x * Math.PI) / 180;
  const ry = (rotDeg.y * Math.PI) / 180;
  const rz = (rotDeg.z * Math.PI) / 180;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  return [
    cy * cz,
    -cy * sz,
    sy,
    sx * sy * cz + cx * sz,
    -sx * sy * sz + cx * cz,
    -sx * cy,
    -cx * sy * cz + sx * sz,
    cx * sy * sz + sx * cz,
    cx * cy,
  ];
}

/**
 * Merges one or more transformed build plate assets into a single real binary STL buffer
 * positioned in the target printer's coordinate frame (`center` or `front-left`).
 */
export function composeBuildPlateBinaryStl(
  items: Array<{
    buffer: Buffer;
    format: StudioModelFormat;
    placement: BuildPlateObject;
  }>,
  originMode: BedOriginMode,
  buildVolumeMm: Dimensions3D
): { buffer: Buffer; triangleCount: number } {
  const bedOffsetX = originMode === 'front-left' ? buildVolumeMm.x / 2 : 0;
  const bedOffsetY = originMode === 'front-left' ? buildVolumeMm.y / 2 : 0;

  const transformedChunks: Float32Array[] = [];
  let totalTriangles = 0;

  for (const item of items) {
    if (!item.placement.visible) continue;
    const { triangles, triangleCount, boundsMinMm, boundsMaxMm } = extractModelTriangles(
      item.buffer,
      item.format
    );
    const centerX = (boundsMinMm.x + boundsMaxMm.x) / 2;
    const centerY = (boundsMinMm.y + boundsMaxMm.y) / 2;
    const centerZ = (boundsMinMm.z + boundsMaxMm.z) / 2;

    const rot = buildRotationMatrix(item.placement.rotationDeg);
    const sx = item.placement.scale.x;
    const sy = item.placement.scale.y;
    const sz = item.placement.scale.z;

    const out = new Float32Array(triangleCount * 9);
    let minTransformedZ = Infinity;

    for (let i = 0; i < triangleCount * 3; i++) {
      const lx = (triangles[i * 3] - centerX) * sx;
      const ly = (triangles[i * 3 + 1] - centerY) * sy;
      const lz = (triangles[i * 3 + 2] - centerZ) * sz;

      const wx = rot[0] * lx + rot[1] * ly + rot[2] * lz;
      const wy = rot[3] * lx + rot[4] * ly + rot[5] * lz;
      const wz = rot[6] * lx + rot[7] * ly + rot[8] * lz;

      out[i * 3] = wx;
      out[i * 3 + 1] = wy;
      out[i * 3 + 2] = wz;
      if (wz < minTransformedZ) minTransformedZ = wz;
    }

    const tx = item.placement.positionMm.x + bedOffsetX;
    const ty = item.placement.positionMm.y + bedOffsetY;
    const tz = item.placement.positionMm.z - (Number.isFinite(minTransformedZ) ? minTransformedZ : 0);

    for (let i = 0; i < triangleCount * 3; i++) {
      out[i * 3] += tx;
      out[i * 3 + 1] += ty;
      out[i * 3 + 2] += tz;
    }

    transformedChunks.push(out);
    totalTriangles += triangleCount;
  }

  if (totalTriangles === 0) {
    throw new Error('Build plate has no visible mesh geometry to prepare for slicing.');
  }

  const outBuf = Buffer.alloc(84 + totalTriangles * 50);
  outBuf.write('Jarvis 3D Print Studio Composite STL', 0, 'ascii');
  outBuf.writeUInt32LE(totalTriangles, 80);

  let writeOffset = 84;
  for (const chunk of transformedChunks) {
    const triCount = chunk.length / 9;
    for (let t = 0; t < triCount; t++) {
      const b = t * 9;
      const ax = chunk[b];
      const ay = chunk[b + 1];
      const az = chunk[b + 2];
      const bx = chunk[b + 3];
      const by = chunk[b + 4];
      const bz = chunk[b + 5];
      const cx = chunk[b + 6];
      const cy = chunk[b + 7];
      const cz = chunk[b + 8];

      // Compute face normal
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-8) {
        nx /= len;
        ny /= len;
        nz /= len;
      } else {
        nx = 0;
        ny = 0;
        nz = 1;
      }

      outBuf.writeFloatLE(nx, writeOffset);
      outBuf.writeFloatLE(ny, writeOffset + 4);
      outBuf.writeFloatLE(nz, writeOffset + 8);

      for (let j = 0; j < 9; j++) {
        outBuf.writeFloatLE(chunk[b + j], writeOffset + 12 + j * 4);
      }
      outBuf.writeUInt16LE(0, writeOffset + 48);
      writeOffset += 50;
    }
  }

  return { buffer: outBuf, triangleCount: totalTriangles };
}

function writeTriangleToBinaryList(
  list: number[],
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number
): void {
  list.push(ax, ay, az, bx, by, bz, cx, cy, cz);
}

function pushBoxTriangles(
  list: number[],
  cx: number,
  cy: number,
  zMin: number,
  w: number,
  d: number,
  h: number
): void {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - d / 2;
  const y1 = cy + d / 2;
  const z0 = zMin;
  const z1 = zMin + h;

  // Bottom (-Z)
  writeTriangleToBinaryList(list, x0, y0, z0, x1, y1, z0, x1, y0, z0);
  writeTriangleToBinaryList(list, x0, y0, z0, x0, y1, z0, x1, y1, z0);
  // Top (+Z)
  writeTriangleToBinaryList(list, x0, y0, z1, x1, y0, z1, x1, y1, z1);
  writeTriangleToBinaryList(list, x0, y0, z1, x1, y1, z1, x0, y1, z1);
  // Front (-Y)
  writeTriangleToBinaryList(list, x0, y0, z0, x1, y0, z0, x1, y0, z1);
  writeTriangleToBinaryList(list, x0, y0, z0, x1, y0, z1, x0, y0, z1);
  // Back (+Y)
  writeTriangleToBinaryList(list, x0, y1, z0, x1, y1, z1, x1, y1, z0);
  writeTriangleToBinaryList(list, x0, y1, z0, x0, y1, z1, x1, y1, z1);
  // Left (-X)
  writeTriangleToBinaryList(list, x0, y0, z0, x0, y0, z1, x0, y1, z1);
  writeTriangleToBinaryList(list, x0, y0, z0, x0, y1, z1, x0, y1, z0);
  // Right (+X)
  writeTriangleToBinaryList(list, x1, y0, z0, x1, y1, z1, x1, y0, z1);
  writeTriangleToBinaryList(list, x1, y0, z0, x1, y1, z0, x1, y1, z1);
}

function encodeTrianglesAsBinaryStl(coords: number[], label: string): Buffer {
  const triCount = coords.length / 9;
  const buf = Buffer.alloc(84 + triCount * 50);
  buf.write(label.slice(0, 79), 0, 'ascii');
  buf.writeUInt32LE(triCount, 80);
  let off = 84;
  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    const ux = coords[b + 3] - coords[b];
    const uy = coords[b + 4] - coords[b + 1];
    const uz = coords[b + 5] - coords[b + 2];
    const vx = coords[b + 6] - coords[b];
    const vy = coords[b + 7] - coords[b + 1];
    const vz = coords[b + 8] - coords[b + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    buf.writeFloatLE(nx, off);
    buf.writeFloatLE(ny, off + 4);
    buf.writeFloatLE(nz, off + 8);
    for (let j = 0; j < 9; j++) {
      buf.writeFloatLE(coords[b + j], off + 12 + j * 4);
    }
    buf.writeUInt16LE(0, off + 48);
    off += 50;
  }
  return buf;
}

export type ParametricPartKind = 'cube_20mm' | 'bed_test_grid' | 'overhang_bridge' | 'cylinder_tower';

export function generateParametricStl(kind: ParametricPartKind): {
  filename: string;
  name: string;
  buffer: Buffer;
} {
  const list: number[] = [];

  if (kind === 'cube_20mm') {
    pushBoxTriangles(list, 0, 0, 0, 20, 20, 20);
    return {
      filename: 'calibration_cube_20mm.stl',
      name: '20mm Calibration Cube',
      buffer: encodeTrianglesAsBinaryStl(list, 'Jarvis 20mm Calibration Cube'),
    };
  }

  if (kind === 'bed_test_grid') {
    const padSize = 18;
    const h = 0.6;
    const span = 50;
    for (const [x, y] of [
      [-span, -span],
      [span, -span],
      [0, 0],
      [-span, span],
      [span, span],
    ]) {
      pushBoxTriangles(list, x, y, 0, padSize, padSize, h);
    }
    // Connecting calibration rails
    pushBoxTriangles(list, 0, -span, 0, span * 2, 3, h);
    pushBoxTriangles(list, 0, span, 0, span * 2, 3, h);
    pushBoxTriangles(list, -span, 0, 0, 3, span * 2, h);
    pushBoxTriangles(list, span, 0, 0, 3, span * 2, h);
    return {
      filename: 'bed_level_5point_test.stl',
      name: '5-Point Bed Level Test',
      buffer: encodeTrianglesAsBinaryStl(list, 'Jarvis 5-Point Bed Test'),
    };
  }

  if (kind === 'overhang_bridge') {
    pushBoxTriangles(list, -16, 0, 0, 10, 12, 18);
    pushBoxTriangles(list, 16, 0, 0, 10, 12, 18);
    pushBoxTriangles(list, 0, 0, 15, 42, 12, 3);
    return {
      filename: 'bridging_test_42mm.stl',
      name: 'Bridging & Span Test',
      buffer: encodeTrianglesAsBinaryStl(list, 'Jarvis Bridging Test'),
    };
  }

  // cylinder_tower
  const segs = 32;
  const radius = 12;
  const height = 35;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const x0 = Math.cos(a0) * radius;
    const y0 = Math.sin(a0) * radius;
    const x1 = Math.cos(a1) * radius;
    const y1 = Math.sin(a1) * radius;
    writeTriangleToBinaryList(list, 0, 0, 0, x1, y1, 0, x0, y0, 0);
    writeTriangleToBinaryList(list, 0, 0, height, x0, y0, height, x1, y1, height);
    writeTriangleToBinaryList(list, x0, y0, 0, x1, y1, 0, x1, y1, height);
    writeTriangleToBinaryList(list, x0, y0, 0, x1, y1, height, x0, y0, height);
  }
  return {
    filename: 'cylinder_seam_tower.stl',
    name: 'Cylinder Seam Tower',
    buffer: encodeTrianglesAsBinaryStl(list, 'Jarvis Cylinder Tower'),
  };
}
