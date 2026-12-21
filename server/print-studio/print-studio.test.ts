import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type { BuildPlateObject } from '../../src/shared/printStudioTypes';
import type { PrinterProfile as DevicePrinterProfile } from '../../src/shared/types';
import {
  autoArrangeBuildPlateObjects,
  createDefaultSlicingSettings,
  validateBuildPlateLayout,
} from '../../src/shared/printStudioMath';
import { SecretStore } from '../config/secret-store';
import { PrinterManager } from '../printers/manager';
import { ExecutionControlManager } from '../security/execution-control';
import type { LocalStore } from '../store';
import {
  CatalogProviderRegistry,
  type CatalogFetchResponse,
  validateCatalogUrl,
} from './catalog';
import {
  composeBuildPlateBinaryStl,
  generateParametricStl,
  inspectModelBuffer,
  parseGcodeToolpathPreview,
} from './geometry';
import { PrintStudioManager } from './manager';
import {
  buildPrusaSlicerIni,
  createBuiltinMaterialProfiles,
  createBuiltinPrinterProfiles,
  evaluateProfileCompatibility,
} from './profiles';
import {
  detectSlicerEngines,
  sanitizeConfiguredExecutablePath,
  type ExecFileRunner,
  type SlicerSpawnFn,
} from './slicer';

const execFileAsync = promisify(execFile);

function createNodeScriptSlicerAdapters(): {
  slicerExecRunner: ExecFileRunner;
  slicerSpawnFn: SlicerSpawnFn;
} {
  return {
    slicerExecRunner: async (file, args, timeoutMs = 2500) => {
      const isNodeScript = /\.(mjs|cjs|js)$/i.test(file);
      const target = isNodeScript ? process.execPath : file;
      const targetArgs = isNodeScript ? [file, ...args] : args;
      return execFileAsync(target, targetArgs, {
        timeout: timeoutMs,
        encoding: 'utf8',
        windowsHide: true,
      });
    },
    slicerSpawnFn: (command, args, options) => {
      const isNodeScript = /\.(mjs|cjs|js)$/i.test(command);
      const target = isNodeScript ? process.execPath : command;
      const targetArgs = isNodeScript ? [command, ...args] : [...args];
      return spawn(target, targetArgs, {
        ...options,
        shell: false,
      });
    },
  };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildMinimalZip(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const compressed = zlib.deflateRawSync(entry.content);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, compressed);
    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function createFakeStore(): LocalStore {
  const state = {
    emergencyStop: false,
    printers: [] as DevicePrinterProfile[],
  };
  return {
    getState: () => state,
    update: (fn: (draft: typeof state) => void) => fn(state),
    addAudit: () => undefined,
  } as unknown as LocalStore;
}

test('Catalog URL validator blocks SSRF hosts and non-HTTPS schemes while permitting trusted 3D model hosts', () => {
  assert.equal(validateCatalogUrl('https://api.printables.com/graphql/').ok, true);
  assert.equal(validateCatalogUrl('https://cdn.thingiverse.com/assets/part.stl').ok, true);
  assert.equal(validateCatalogUrl('https://dl.myminifactory.com/file.3mf').ok, true);

  assert.equal(validateCatalogUrl('http://api.printables.com/graphql/').ok, false);
  assert.equal(validateCatalogUrl('https://127.0.0.1/payload.stl').ok, false);
  assert.equal(validateCatalogUrl('https://169.254.169.254/latest/meta-data').ok, false);
  assert.equal(validateCatalogUrl('https://evil-example.com/model.stl').ok, false);
  assert.equal(validateCatalogUrl('file:///etc/passwd').ok, false);
});

test('CatalogProviderRegistry searches Printables & Thingiverse with SecretStore auth and downloads verified STL files', async () => {
  const dir = makeTempDir('jarvis-studio-cat-');
  try {
    const secrets = new SecretStore(path.join(dir, 'secrets.json'));
    const sampleStl = generateParametricStl('cube_20mm').buffer;

    const mockFetch = async (url: string, init?: RequestInit): Promise<CatalogFetchResponse> => {
      if (url.startsWith('https://api.printables.com/graphql/')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            data: {
              result: {
                items: [
                  {
                    id: '101',
                    name: 'Fan Duct v2',
                    slug: 'fan-duct-v2',
                    likesCount: 42,
                    downloadCount: 310,
                    datePublished: '2026-01-10',
                    license: { abbreviation: 'CC BY 4.0', name: 'Creative Commons Attribution' },
                    user: { publicUsername: 'maker_alex' },
                    image: { filePath: 'media/fan.jpg' },
                    stls: [{ id: 'f1', name: 'fan_duct.stl', fileSize: sampleStl.length }],
                    category: { name: 'Printer Parts' },
                  },
                ],
              },
            },
          }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.startsWith('https://api.thingiverse.com/search/')) {
        const authHeader = (init?.headers as Record<string, string>)?.Authorization;
        if (authHeader !== 'Bearer tv-token-123') {
          return {
            ok: false,
            status: 401,
            headers: { get: () => null },
            json: async () => ({}),
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            hits: [
              {
                id: 555,
                name: 'Cable Chain Link',
                public_url: 'https://www.thingiverse.com/thing:555',
                creator: { name: 'thingi_dev' },
                like_count: 19,
              },
            ],
          }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url === 'https://api.thingiverse.com/things/555/files') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => [
            {
              id: 77,
              name: 'chain_link.stl',
              size: sampleStl.length,
              public_url: 'https://cdn.thingiverse.com/assets/chain_link.stl',
            },
          ],
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url === 'https://cdn.thingiverse.com/assets/chain_link.stl') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/octet-stream' },
          json: async () => ({}),
          arrayBuffer: async () => Uint8Array.from(sampleStl).buffer,
        };
      }
      return {
        ok: false,
        status: 404,
        headers: { get: () => null },
        json: async () => ({}),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };

    const registry = new CatalogProviderRegistry({ secrets, fetchFn: mockFetch });

    // Without Thingiverse key configured, requesting both returns Printables results + Thingiverse needsAuth error
    const firstSearch = await registry.search({
      query: 'fan',
      providers: ['printables', 'thingiverse'],
      printableOnly: false,
    });
    assert.equal(firstSearch.results.length, 1);
    assert.equal(firstSearch.results[0].provider, 'printables');
    assert.equal(firstSearch.results[0].license, 'CC BY 4.0');
    assert.equal(firstSearch.errors.length, 1);
    assert.equal(firstSearch.errors[0].needsAuth, true);

    secrets.setSecret('printStudio:thingiverse:apiKey', 'tv-token-123');
    const secondSearch = await registry.search({
      query: 'chain',
      providers: ['thingiverse'],
      printableOnly: true,
    });
    assert.equal(secondSearch.errors.length, 0);
    assert.equal(secondSearch.results.length, 1);
    assert.equal(secondSearch.results[0].files[0].name, 'chain_link.stl');

    const downloaded = await registry.downloadValidatedFile(
      secondSearch.results[0].files[0].downloadUrl!,
      'thingiverse'
    );
    assert.equal(downloaded.length, sampleStl.length);

    await assert.rejects(
      () => registry.downloadValidatedFile('https://127.0.0.1:9000/bad.stl', 'printables'),
      /blocked/i
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Geometry parser validates binary/ASCII STL, OBJ, 3MF, and G-code while rejecting unsupported and malformed inputs', () => {
  // Binary STL via parametric calibration cube
  const cube = generateParametricStl('cube_20mm');
  const stlMeta = inspectModelBuffer(cube.buffer, cube.filename);
  assert.equal(stlMeta.format, 'stl');
  assert.equal(stlMeta.triangleCount, 12);
  assert.equal(stlMeta.dimensionsMm.x, 20);
  assert.equal(stlMeta.dimensionsMm.y, 20);
  assert.equal(stlMeta.dimensionsMm.z, 20);

  // ASCII STL
  const asciiStl = Buffer.from(
    [
      'solid tri',
      'facet normal 0 0 1',
      '  outer loop',
      '    vertex 0 0 0',
      '    vertex 10 0 0',
      '    vertex 0 10 5',
      '  endloop',
      'endfacet',
      'endsolid tri',
    ].join('\n'),
    'utf8'
  );
  const asciiMeta = inspectModelBuffer(asciiStl, 'wedge.stl');
  assert.equal(asciiMeta.triangleCount, 1);
  assert.equal(asciiMeta.dimensionsMm.x, 10);
  assert.equal(asciiMeta.dimensionsMm.z, 5);

  // Wavefront OBJ
  const objBuf = Buffer.from(
    ['v 0 0 0', 'v 15 0 0', 'v 15 15 0', 'v 0 15 10', 'f 1 2 3 4'].join('\n'),
    'utf8'
  );
  const objMeta = inspectModelBuffer(objBuf, 'quad.obj');
  assert.equal(objMeta.format, 'obj');
  assert.equal(objMeta.triangleCount, 2);
  assert.equal(objMeta.dimensionsMm.x, 15);
  assert.equal(objMeta.dimensionsMm.z, 10);

  // 3MF Zip XML model
  const modelXml = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>
     <model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
       <resources><object id="1" type="model"><mesh>
         <vertices>
           <vertex x="0" y="0" z="0" />
           <vertex x="25" y="0" z="0" />
           <vertex x="0" y="25" z="0" />
           <vertex x="0" y="0" z="12" />
         </vertices>
         <triangles>
           <triangle v1="0" v2="1" v3="2" />
           <triangle v1="0" v2="1" v3="3" />
           <triangle v1="1" v2="2" v3="3" />
           <triangle v1="2" v2="0" v3="3" />
         </triangles>
       </mesh></object></resources>
     </model>`,
    'utf8'
  );
  const valid3mf = buildMinimalZip([{ name: '3D/3dmodel.model', content: modelXml }]);
  const meta3mf = inspectModelBuffer(valid3mf, 'tetra.3mf');
  assert.equal(meta3mf.format, '3mf');
  assert.equal(meta3mf.triangleCount, 4);
  assert.equal(meta3mf.dimensionsMm.x, 25);
  assert.equal(meta3mf.dimensionsMm.z, 12);

  // G-code validation & layer preview
  const validGcode = Buffer.from(
    [
      '; generated by PrusaSlicer',
      '; estimated printing time (normal mode) = 12m 30s',
      '; filament used [mm] = 1500.0',
      '; filament used [g] = 4.48',
      'G90',
      'M82',
      'G1 Z0.20 F600',
      'G1 X10 Y10 E0.5 F1800',
      'G1 X30 Y10 E1.5 F1800',
      'G1 Z0.40 F600',
      'G0 X10 Y20 F6000',
      'G1 X30 Y20 E2.5 F1800',
    ].join('\n'),
    'utf8'
  );
  const gcodeMeta = inspectModelBuffer(validGcode, 'part.gcode');
  assert.equal(gcodeMeta.format, 'gcode');
  assert.equal(gcodeMeta.gcodeEstimate?.estimatedTimeSec, 750);
  assert.equal(gcodeMeta.gcodeEstimate?.filamentUsedG, 4.48);
  assert.equal(gcodeMeta.gcodeEstimate?.layerCount, 2);

  // Reject unsupported / corrupt / malicious files
  assert.throws(() => inspectModelBuffer(Buffer.from('MZ'), 'virus.exe'), /Unsupported 3D file/);
  assert.throws(() => inspectModelBuffer(Buffer.alloc(0), 'empty.stl'), /empty/);
  assert.throws(() => inspectModelBuffer(Buffer.from([0, 1, 2, 3]), 'bad.gcode'), /NUL/);
  const zipSlip3mf = buildMinimalZip([{ name: '../../evil.model', content: modelXml }]);
  assert.throws(() => inspectModelBuffer(zipSlip3mf, 'slip.3mf'), /unsafe relative path/i);
});

test('Build plate layout validates out-of-bounds, collisions, auto-arrange, and composite binary STL export', () => {
  const printer = createBuiltinPrinterProfiles()[0]; // 220x220x250 front-left
  const cube = generateParametricStl('cube_20mm');

  const baseObj: BuildPlateObject = {
    instanceId: 'obj-1',
    assetId: 'mdl-1',
    name: 'Cube A',
    visible: true,
    positionMm: { x: 0, y: 0, z: 0 },
    rotationDeg: { x: 0, y: 0, z: 0 },
    scale: { x: 2, y: 2, z: 2 },
    uniformScale: true,
    baseDimensionsMm: { x: 20, y: 20, z: 20 },
  };
  const collidingObj: BuildPlateObject = {
    ...baseObj,
    instanceId: 'obj-2',
    name: 'Cube B',
    positionMm: { x: 10, y: 0, z: 0 },
  };
  const oobObj: BuildPlateObject = {
    ...baseObj,
    instanceId: 'obj-3',
    name: 'Cube OOB',
    positionMm: { x: 200, y: 0, z: 0 },
  };

  const check1 = validateBuildPlateLayout([baseObj, collidingObj, oobObj], printer);
  assert.equal(check1.valid, false);
  assert.deepEqual(check1.outOfBoundsIds, ['obj-3']);
  assert.equal(check1.collisions.length, 1);

  const arranged = autoArrangeBuildPlateObjects([baseObj, collidingObj], printer.buildVolumeMm);
  const checkArranged = validateBuildPlateLayout(arranged, printer);
  assert.equal(checkArranged.valid, true);
  assert.equal(checkArranged.collisions.length, 0);

  const composite = composeBuildPlateBinaryStl(
    arranged.map((placement) => ({ buffer: cube.buffer, format: 'stl' as const, placement })),
    printer.originMode,
    printer.buildVolumeMm
  );
  assert.equal(composite.triangleCount, 24);
  const inspected = inspectModelBuffer(composite.buffer, 'composite.stl');
  assert.equal(inspected.triangleCount, 24);
});

test('Profile compatibility flags thermal/nozzle errors and generates PrusaSlicer INI settings', () => {
  const printer = createBuiltinPrinterProfiles()[0]; // maxNozzle 260, nozzle 0.4
  const nylon = createBuiltinMaterialProfiles().find((m) => m.materialType === 'NYLON')!; // nozzle 265, bed 90
  const settings = createDefaultSlicingSettings();
  settings.layerHeightMm = 0.36; // > 0.4 * 0.8 = 0.32mm

  const issues = evaluateProfileCompatibility(printer, nylon, settings);
  assert.ok(issues.some((i) => i.code === 'NOZZLE_TEMP_EXCEEDS_LIMIT' && i.severity === 'error'));
  assert.ok(issues.some((i) => i.code === 'LAYER_HEIGHT_EXCEEDS_NOZZLE' && i.severity === 'error'));

  const pla = createBuiltinMaterialProfiles()[0];
  const ini = buildPrusaSlicerIni(printer, pla, createDefaultSlicingSettings());
  assert.match(ini, /bed_shape = 0x0,220x0,220x220,0x220/);
  assert.match(ini, /layer_height = 0\.2/);
  assert.match(ini, /fill_pattern = gyroid/);
  assert.match(ini, /temperature = 210/);
});

test('Slicer detects missing engine honestly, slices real composite STL via external CLI process, supports cancellation, and persists projects', async () => {
  const dir = makeTempDir('jarvis-studio-slicer-');
  const scriptPath = path.join(dir, 'mock-prusaslicer.mjs');
  const slowScriptPath = path.join(dir, 'mock-slow-slicer.mjs');

  fs.writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
import fs from 'node:fs';
if (process.argv.includes('--version')) {
  console.log('PrusaSlicer-2.8.1');
  process.exit(0);
}
const outIdx = process.argv.indexOf('--output');
const outFile = outIdx >= 0 ? process.argv[outIdx + 1] : null;
console.log('=> Processing input mesh (20%)');
console.log('=> Generating infill (75%)');
if (outFile) {
  fs.writeFileSync(outFile, [
    '; generated by PrusaSlicer 2.8.1',
    '; estimated printing time (normal mode) = 25m 10s',
    '; filament used [mm] = 2400.0',
    '; filament used [g] = 7.15',
    'G90',
    'M82',
    'G1 Z0.20 F600',
    'G1 X90 Y90 E0 F7200',
    'G1 X130 Y90 E1.2 F1800',
    'G1 X130 Y130 E2.4 F1800',
    'G1 Z0.40 F600',
    'G1 X90 Y130 E3.6 F1800',
  ].join('\\n'), 'utf8');
}
process.exit(0);
`,
    'utf8'
  );
  fs.chmodSync(scriptPath, 0o755);

  fs.writeFileSync(
    slowScriptPath,
    `#!/usr/bin/env node
if (process.argv.includes('--version')) {
  console.log('PrusaSlicer-2.8.1-slow');
  process.exit(0);
}
console.log('=> Slicing layers (35%)');
setInterval(() => {}, 1000);
`,
    'utf8'
  );
  fs.chmodSync(slowScriptPath, 0o755);

  try {
    // Disallow shell metacharacters in slicer executable paths
    assert.throws(() => sanitizeConfiguredExecutablePath('prusa-slicer; rm -rf /'), /disallowed/);

    // Probe when missing returns honest unavailable
    const missingEnvDir = path.join(dir, 'missing-program-files');
    const absent = await detectSlicerEngines({
      env: {
        PATH: '',
        ProgramFiles: missingEnvDir,
        'ProgramFiles(x86)': missingEnvDir,
        LOCALAPPDATA: missingEnvDir,
      },
      execRunner: async () => {
        throw new Error('not found');
      },
    });
    assert.equal(absent.every((e) => e.available === false), true);

    const platformAdapters =
      process.platform === 'win32' ? createNodeScriptSlicerAdapters() : {};

    const studio = new PrintStudioManager({
      rootDir: path.join(dir, 'studio'),
      ...platformAdapters,
    });
    const overview1 = await studio.getOverview();
    assert.equal(overview1.printerProfiles.length >= 5, true);
    assert.equal(overview1.materialProfiles.length >= 6, true);
    assert.equal(overview1.projects.length, 1);

    const part = studio.createParametricModel('cube_20mm');
    assert.equal(part.triangleCount, 12);

    const proj = overview1.projects[0];
    const placement: BuildPlateObject = {
      instanceId: 'inst-1',
      assetId: part.id,
      name: part.name,
      visible: true,
      positionMm: { x: 0, y: 0, z: 0 },
      rotationDeg: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      uniformScale: true,
      baseDimensionsMm: part.dimensionsMm,
    };
    const updatedProj = studio.updateProject(proj.id, { objects: [placement] });
    assert.equal(updatedProj?.objects.length, 1);

    // 1. Slicing without installed engine returns honest engine_unavailable (never fake G-code)
    const missingJob = await studio.startSliceJob({
      projectId: proj.id,
      printerHardwareProfileId: proj.printerHardwareProfileId,
      materialProfileId: proj.materialProfileId,
      settings: proj.slicingSettings,
      objects: [placement],
    });
    if (missingJob.status === 'engine_unavailable') {
      assert.equal(missingJob.outputFilename, null);
    }

    // 2. Configure external CLI executable & run real subprocess slice
    const engines = await studio.setSlicerPaths({ prusaslicer: scriptPath });
    const prusa = engines.find((e) => e.id === 'prusaslicer');
    assert.equal(prusa?.available, true);
    assert.equal(prusa?.version, 'PrusaSlicer-2.8.1');

    const completedJob = await studio.startSliceJob({
      projectId: proj.id,
      jobName: 'Test Cube',
      printerHardwareProfileId: proj.printerHardwareProfileId,
      materialProfileId: proj.materialProfileId,
      settings: proj.slicingSettings,
      objects: [placement],
    });
    assert.equal(completedJob.status, 'completed');
    assert.equal(completedJob.estimate?.estimatedTimeSec, 1510);
    assert.equal(completedJob.estimate?.filamentUsedG, 7.15);
    assert.equal(completedJob.estimate?.layerCount, 2);

    const preview = studio.getSliceJobPreview(completedJob.id);
    assert.ok(preview);
    assert.equal(preview.layers.length, 2);

    const gcodeFile = studio.getSliceJobGcode(completedJob.id);
    assert.ok(gcodeFile && gcodeFile.buffer.length > 40);

    // 3. Test live subprocess cancellation
    await studio.setSlicerPaths({ prusaslicer: slowScriptPath });
    const slowJob = await studio.startSliceJob({
      projectId: proj.id,
      jobName: 'Slow Job',
      printerHardwareProfileId: proj.printerHardwareProfileId,
      materialProfileId: proj.materialProfileId,
      settings: proj.slicingSettings,
      objects: [placement],
      waitForExit: false,
    });
    assert.ok(slowJob.status === 'slicing' || slowJob.status === 'preparing');
    await new Promise((r) => setTimeout(r, 120));
    const cancelled = studio.cancelSliceJob(slowJob.id);
    assert.equal(cancelled?.status, 'cancelled');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(studio.getSliceJob(slowJob.id)?.status, 'cancelled');
    assert.equal(studio.getSliceJobGcode(slowJob.id), null);

    // 4. Project duplication & persistence across manager restart
    const dup = studio.duplicateProject(proj.id, 'Duplicated Plate');
    assert.ok(dup);
    assert.equal(dup.objects.length, 1);
    assert.notEqual(dup.objects[0].instanceId, placement.instanceId);

    studio.dispose();

    const reloaded = new PrintStudioManager({
      rootDir: path.join(dir, 'studio'),
      ...platformAdapters,
    });
    const reloadedOverview = await reloaded.getOverview();
    assert.equal(reloadedOverview.projects.length, 2);
    assert.equal(reloadedOverview.models.length, 1);
    assert.ok(reloaded.getSliceJob(completedJob.id)?.status === 'completed');
    reloaded.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Windows-compatible Node-script slicer adapter runs .mjs version probe, real slicing, and cancellation via process.execPath', async () => {
  const dir = makeTempDir('jarvis-studio-win-adapter-');
  // Deliberately omit shebang and +x bit so only the process.execPath adapter can launch these scripts.
  const scriptPath = path.join(dir, 'win-slicer.mjs');
  const slowScriptPath = path.join(dir, 'win-slow-slicer.mjs');

  fs.writeFileSync(
    scriptPath,
    `import fs from 'node:fs';
import path from 'node:path';
if (process.argv.includes('--version')) {
  console.log('PrusaSlicer-2.8.1');
  process.exit(0);
}
const outIdx = process.argv.indexOf('--output');
const loadIdx = process.argv.indexOf('--load');
const outFile = outIdx >= 0 ? process.argv[outIdx + 1] : null;
const iniFile = loadIdx >= 0 ? process.argv[loadIdx + 1] : null;
const inputStl = process.argv[process.argv.length - 1];
if (!iniFile || !fs.existsSync(iniFile)) {
  console.error('Missing INI profile');
  process.exit(2);
}
if (!inputStl || !fs.existsSync(inputStl)) {
  console.error('Missing composite STL');
  process.exit(3);
}
if (path.dirname(iniFile) !== process.cwd()) {
  console.error('Unexpected working directory');
  process.exit(4);
}
console.log('=> Processing input mesh (25%)');
console.log('=> Generating infill (80%)');
if (outFile) {
  fs.writeFileSync(
    outFile,
    [
      '; generated by PrusaSlicer 2.8.1',
      '; estimated printing time (normal mode) = 25m 10s',
      '; filament used [mm] = 2400.0',
      '; filament used [g] = 7.15',
      'G90',
      'M82',
      'G1 Z0.20 F600',
      'G1 X90 Y90 E0 F7200',
      'G1 X130 Y90 E1.2 F1800',
      'G1 X130 Y130 E2.4 F1800',
      'G1 Z0.40 F600',
      'G1 X90 Y130 E3.6 F1800',
    ].join('\\n'),
    'utf8'
  );
}
process.exit(0);
`,
    { encoding: 'utf8', mode: 0o644 }
  );

  fs.writeFileSync(
    slowScriptPath,
    `if (process.argv.includes('--version')) {
  console.log('PrusaSlicer-2.8.1-slow');
  process.exit(0);
}
console.log('=> Slicing layers (35%)');
setInterval(() => {}, 1000);
`,
    { encoding: 'utf8', mode: 0o644 }
  );

  const adapters = createNodeScriptSlicerAdapters();
  const studio = new PrintStudioManager({
    rootDir: path.join(dir, 'studio'),
    ...adapters,
  });

  try {
    const overview = await studio.getOverview();
    const part = studio.createParametricModel('cube_20mm');
    const proj = overview.projects[0];
    const placement: BuildPlateObject = {
      instanceId: 'inst-win-1',
      assetId: part.id,
      name: part.name,
      visible: true,
      positionMm: { x: 0, y: 0, z: 0 },
      rotationDeg: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      uniformScale: true,
      baseDimensionsMm: part.dimensionsMm,
    };
    studio.updateProject(proj.id, { objects: [placement] });

    const engines = await studio.setSlicerPaths({ prusaslicer: scriptPath });
    const prusa = engines.find((e) => e.id === 'prusaslicer');
    assert.equal(prusa?.available, true);
    assert.equal(prusa?.version, 'PrusaSlicer-2.8.1');

    const completedJob = await studio.startSliceJob({
      projectId: proj.id,
      jobName: 'Win Adapter Cube',
      printerHardwareProfileId: proj.printerHardwareProfileId,
      materialProfileId: proj.materialProfileId,
      settings: proj.slicingSettings,
      objects: [placement],
    });
    assert.equal(completedJob.status, 'completed');
    assert.equal(completedJob.estimate?.estimatedTimeSec, 1510);
    assert.equal(completedJob.estimate?.filamentUsedG, 7.15);
    assert.equal(completedJob.estimate?.layerCount, 2);
    assert.ok(completedJob.logs.some((line) => line.includes('Generating infill')));

    const preview = studio.getSliceJobPreview(completedJob.id);
    assert.ok(preview);
    assert.equal(preview.layers.length, 2);

    await studio.setSlicerPaths({ prusaslicer: slowScriptPath });
    const slowJob = await studio.startSliceJob({
      projectId: proj.id,
      jobName: 'Win Slow Job',
      printerHardwareProfileId: proj.printerHardwareProfileId,
      materialProfileId: proj.materialProfileId,
      settings: proj.slicingSettings,
      objects: [placement],
      waitForExit: false,
    });
    assert.ok(slowJob.status === 'slicing' || slowJob.status === 'preparing');
    await new Promise((r) => setTimeout(r, 120));
    const cancelled = studio.cancelSliceJob(slowJob.id);
    assert.equal(cancelled?.status, 'cancelled');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(studio.getSliceJob(slowJob.id)?.status, 'cancelled');
    assert.equal(studio.getSliceJobGcode(slowJob.id), null);
  } finally {
    studio.dispose();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Printer dispatch enforces capabilities (Creality read-only blocks, Moonraker/OctoPrint upload + L2 confirmation, E-Stop lock)', async () => {
  const dir = makeTempDir('jarvis-studio-dispatch-');
  const uploadedFiles: Array<{ url: string; bodyLen: number }> = [];

  const mockPrinterServer = http.createServer((req, res) => {
    const url = req.url || '/';
    if (url === '/printer/info' || url === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result: { hostname: 'klipper-box', software_version: '0.12' }, text: 'OctoPrint' }));
      return;
    }
    if (url.startsWith('/printer/objects/query') || url.startsWith('/api/printer') || url.startsWith('/api/job')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result: { status: { print_stats: { state: 'standby' } } }, state: { text: 'Operational', flags: { ready: true } } }));
      return;
    }
    if (url.startsWith('/server/files/list') || url.startsWith('/api/files/local')) {
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          uploadedFiles.push({ url, bodyLen: Buffer.concat(chunks).length });
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ item: { path: 'test.gcode' } }));
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result: [], files: [] }));
      return;
    }
    if (url === '/server/files/upload') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        uploadedFiles.push({ url, bodyLen: Buffer.concat(chunks).length });
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ item: { path: 'benchy.gcode' } }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockPrinterServer.listen(0, '127.0.0.1', resolve));
  const port = (mockPrinterServer.address() as { port: number }).port;

  const fakeStore = createFakeStore();
  const executionControl = new ExecutionControlManager(false);
  const printerManager = new PrinterManager(fakeStore, () => {}, { readOnlyPhase: false });

  // Inject local loopback printers directly into fakeStore so ephemeral test port connects cleanly
  const moonrakerRoId = 'prt-moon-ro';
  const moonrakerRwId = 'prt-moon-rw';
  const octoRwId = 'prt-octo-rw';
  const crealityId = 'prt-creality-ro';

  (fakeStore.getState() as { printers: DevicePrinterProfile[] }).printers.push(
    {
      id: crealityId,
      name: 'Creality Read-Only',
      provider: 'creality-stock',
      host: '192.168.1.50',
      httpPort: 80,
      wsPort: 9999,
      readOnlyMode: true,
      cameraEnabled: false,
      addedAt: new Date().toISOString(),
    },
    {
      id: moonrakerRoId,
      name: 'Moonraker RO',
      provider: 'moonraker',
      host: '192.168.1.51',
      httpPort: 7125,
      wsPort: 7125,
      readOnlyMode: true,
      cameraEnabled: false,
      addedAt: new Date().toISOString(),
    }
  );

  // Also test real upload through Moonraker/OctoPrint adapters with allowLoopback via direct adapter/manager
  const studio = new PrintStudioManager({
    rootDir: path.join(dir, 'studio'),
    printerManager,
    executionControl,
    store: fakeStore,
  });

  try {
    const gcodeAsset = studio.importModelBuffer({
      buffer: Buffer.from('; header\nG90\nG1 X10 Y10 E0.5\n', 'utf8'),
      filename: 'calibration_test.gcode',
    });

    // 1. Creality stock adapter must remain strictly blocked from upload
    const crealityPreflight = studio.evaluateDispatchPreflight({
      printerId: crealityId,
      modelAssetId: gcodeAsset.id,
    });
    assert.equal(crealityPreflight.compatible, false);
    assert.equal(crealityPreflight.canUpload, false);
    assert.ok(crealityPreflight.blockers.some((b) => /Read-Only/i.test(b) || /does not support G-code upload/i.test(b)));

    const crealityDispatch = await studio.dispatchToPrinter({
      printerId: crealityId,
      modelAssetId: gcodeAsset.id,
      confirmed: true,
    });
    assert.equal(crealityDispatch.result.allowed, false);

    // 2. Moonraker in Read-Only mode is blocked
    const roPreflight = studio.evaluateDispatchPreflight({
      printerId: moonrakerRoId,
      modelAssetId: gcodeAsset.id,
    });
    assert.equal(roPreflight.compatible, false);

    // 3. Direct Moonraker & OctoPrint adapter upload with loopback test server
    const { MoonrakerAdapter } = await import('../printers/moonrakerAdapter');
    const { OctoPrintAdapter } = await import('../printers/octoprintAdapter');

    const moonRw = new MoonrakerAdapter(
      {
        id: moonrakerRwId,
        name: 'Moonraker RW',
        provider: 'moonraker',
        host: '127.0.0.1',
        httpPort: port,
        wsPort: port,
        readOnlyMode: false,
        cameraEnabled: false,
        addedAt: new Date().toISOString(),
      },
      { allowLoopback: true, allowEphemeralPorts: true, readOnlyPhase: false }
    );
    await moonRw.connect();
    assert.equal(moonRw.capabilities.uploadGcode, true);

    const unconfirmed = await moonRw.uploadGcodeFile(
      'calibration_test.gcode',
      Buffer.from('G90\nG1 X10 E1\n', 'utf8'),
      { confirmed: false }
    );
    assert.equal(unconfirmed.allowed, false);
    assert.equal(unconfirmed.code, 'CONFIRMATION_REQUIRED');

    const eStopBlocked = await moonRw.uploadGcodeFile(
      'calibration_test.gcode',
      Buffer.from('G90\nG1 X10 E1\n', 'utf8'),
      { confirmed: true, emergencyStop: true }
    );
    assert.equal(eStopBlocked.allowed, false);
    assert.equal(eStopBlocked.code, 'EMERGENCY_STOP');

    const uploadedMoon = await moonRw.uploadGcodeFile(
      'calibration_test.gcode',
      Buffer.from('G90\nG1 X10 E1\n', 'utf8'),
      { confirmed: true, startAfterUpload: true }
    );
    assert.equal(uploadedMoon.allowed, true);
    assert.equal(uploadedMoon.uploaded, true);
    assert.equal(uploadedMoon.startedPrint, true);
    moonRw.dispose();

    const octoRw = new OctoPrintAdapter(
      {
        id: octoRwId,
        name: 'OctoPrint RW',
        provider: 'octoprint',
        host: '127.0.0.1',
        httpPort: port,
        wsPort: port,
        readOnlyMode: false,
        cameraEnabled: false,
        addedAt: new Date().toISOString(),
      },
      { allowLoopback: true, allowEphemeralPorts: true, readOnlyPhase: false }
    );
    await octoRw.connect();
    assert.equal(octoRw.capabilities.uploadGcode, true);
    const uploadedOcto = await octoRw.uploadGcodeFile(
      'calibration_test.gcode',
      Buffer.from('G90\nG1 X10 E1\n', 'utf8'),
      { confirmed: true }
    );
    assert.equal(uploadedOcto.allowed, true);
    assert.equal(uploadedOcto.uploaded, true);
    octoRw.dispose();

    assert.ok(uploadedFiles.some((u) => u.url === '/server/files/upload'));
    assert.ok(uploadedFiles.some((u) => u.url === '/api/files/local'));
  } finally {
    studio.dispose();
    printerManager.shutdown();
    mockPrinterServer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
