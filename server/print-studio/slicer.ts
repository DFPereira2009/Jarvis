import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  BuildPlateObject,
  GcodeToolpathPreview,
  MaterialProfile,
  PrinterHardwareProfile,
  SliceJobRecord,
  SlicerEngineInfo,
  SlicingSettings,
  StudioModelFormat,
  SupportedSlicerEngineId,
} from '../../src/shared/printStudioTypes';
import {
  composeBuildPlateBinaryStl,
  parseGcodeToolpathPreview,
  validateGcodeContent,
} from './geometry';
import { buildPrusaSlicerIni } from './profiles';

const execFileAsync = promisify(execFile);

export type ExecFileRunner = (
  file: string,
  args: string[],
  timeoutMs?: number
) => Promise<{ stdout: string; stderr: string }>;

export type SlicerSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

const defaultExecRunner: ExecFileRunner = async (file, args, timeoutMs = 2500) => {
  return execFileAsync(file, args, {
    timeout: timeoutMs,
    encoding: 'utf8',
    windowsHide: true,
  });
};

export interface SlicerEngineConfigPaths {
  prusaslicer?: string | null;
  orcaslicer?: string | null;
}

export interface DetectSlicerOptions {
  customPaths?: SlicerEngineConfigPaths;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execRunner?: ExecFileRunner;
}

const DISALLOWED_EXECUTABLE_CHARS = /[;|&$`<>()!\r\n\0]/;

export function sanitizeConfiguredExecutablePath(rawPath: string | null | undefined): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim().replace(/^"(.*)"$/, '$1');
  if (!trimmed) return null;
  if (DISALLOWED_EXECUTABLE_CHARS.test(trimmed)) {
    throw new Error('Executable path contains disallowed shell characters.');
  }
  return path.resolve(trimmed);
}

function isExecutableFileSync(candidatePath: string): boolean {
  try {
    const stat = fs.statSync(candidatePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function findBinaryOnPath(
  names: string[],
  platform: NodeJS.Platform,
  execRunner: ExecFileRunner
): Promise<string | null> {
  const finder = platform === 'win32' ? 'where.exe' : 'which';
  for (const name of names) {
    try {
      const { stdout } = await execRunner(finder, [name], 2000);
      const hit = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => Boolean(line) && isExecutableFileSync(line));
      if (hit) return hit;
    } catch {
      // Binary not on PATH
    }
  }
  return null;
}

function candidateInstallLocations(
  engineId: SupportedSlicerEngineId,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): string[] {
  if (engineId === 'prusaslicer') {
    if (platform === 'win32') {
      const pf = env.ProgramFiles || 'C:\\Program Files';
      const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
      const local = env.LOCALAPPDATA || '';
      return [
        path.join(pf, 'Prusa3D', 'PrusaSlicer', 'prusa-slicer-console.exe'),
        path.join(pf, 'Prusa3D', 'PrusaSlicer', 'prusa-slicer.exe'),
        path.join(pf86, 'Prusa3D', 'PrusaSlicer', 'prusa-slicer-console.exe'),
        ...(local ? [path.join(local, 'Programs', 'PrusaSlicer', 'prusa-slicer-console.exe')] : []),
      ];
    }
    if (platform === 'darwin') {
      return [
        '/Applications/Original Prusa Drivers/PrusaSlicer.app/Contents/MacOS/PrusaSlicer',
        '/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer',
        '/opt/homebrew/bin/prusa-slicer',
      ];
    }
    return ['/usr/bin/prusa-slicer', '/usr/local/bin/prusa-slicer', '/snap/bin/prusa-slicer'];
  }

  // orcaslicer
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const local = env.LOCALAPPDATA || '';
    return [
      path.join(pf, 'OrcaSlicer', 'orca-slicer.exe'),
      ...(local ? [path.join(local, 'Programs', 'OrcaSlicer', 'orca-slicer.exe')] : []),
    ];
  }
  if (platform === 'darwin') {
    return ['/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer', '/opt/homebrew/bin/orca-slicer'];
  }
  return ['/usr/bin/orca-slicer', '/usr/local/bin/orca-slicer'];
}

async function probeVersion(
  exePath: string,
  execRunner: ExecFileRunner
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execRunner(exePath, ['--version'], 2500);
    const first = `${stdout}\n${stderr}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    return first ? first.slice(0, 120) : null;
  } catch {
    try {
      const { stdout, stderr } = await execRunner(exePath, ['--help'], 2500);
      const first = `${stdout}\n${stderr}`
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean);
      return first ? first.slice(0, 120) : 'CLI executable available';
    } catch {
      return null;
    }
  }
}

export async function detectSlicerEngines(
  options: DetectSlicerOptions = {}
): Promise<SlicerEngineInfo[]> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execRunner = options.execRunner ?? defaultExecRunner;
  const custom = options.customPaths ?? {};

  const specs: Array<{
    id: SupportedSlicerEngineId;
    name: string;
    license: string;
    pathNames: string[];
    customPath: string | null | undefined;
  }> = [
    {
      id: 'prusaslicer',
      name: 'PrusaSlicer CLI',
      license: 'AGPL-3.0 (External Subprocess)',
      pathNames:
        platform === 'win32'
          ? ['prusa-slicer-console.exe', 'prusa-slicer-console', 'prusa-slicer.exe']
          : ['prusa-slicer', 'prusaslicer'],
      customPath: custom.prusaslicer,
    },
    {
      id: 'orcaslicer',
      name: 'OrcaSlicer CLI',
      license: 'AGPL-3.0 (External Subprocess)',
      pathNames: platform === 'win32' ? ['orca-slicer.exe', 'orca-slicer'] : ['orca-slicer', 'orcaslicer'],
      customPath: custom.orcaslicer,
    },
  ];

  const results: SlicerEngineInfo[] = [];

  for (const spec of specs) {
    let configuredPath: string | null = null;
    let resolvedExe: string | null = null;
    let configError: string | null = null;

    if (spec.customPath) {
      try {
        configuredPath = sanitizeConfiguredExecutablePath(spec.customPath);
        if (configuredPath && isExecutableFileSync(configuredPath)) {
          resolvedExe = configuredPath;
        } else {
          configError = `Configured path not found: ${spec.customPath}`;
        }
      } catch (err) {
        configError = err instanceof Error ? err.message : 'Invalid configured path.';
      }
    }

    if (!resolvedExe) {
      resolvedExe = await findBinaryOnPath(spec.pathNames, platform, execRunner);
    }
    if (!resolvedExe) {
      for (const candidate of candidateInstallLocations(spec.id, platform, env)) {
        if (isExecutableFileSync(candidate)) {
          resolvedExe = candidate;
          break;
        }
      }
    }

    let version: string | null = null;
    let available = false;
    if (resolvedExe) {
      version = await probeVersion(resolvedExe, execRunner);
      available = version !== null || isExecutableFileSync(resolvedExe);
    }

    const installHint =
      spec.id === 'prusaslicer'
        ? 'Install PrusaSlicer (prusa-slicer-console.exe on Windows / prusa-slicer on Linux/macOS) or specify a custom binary path in Slicing & Profiles.'
        : 'Install OrcaSlicer (orca-slicer.exe / orca-slicer) or specify a custom binary path in Slicing & Profiles.';

    results.push({
      id: spec.id,
      name: spec.name,
      license: spec.license,
      available,
      executablePath: available ? resolvedExe : null,
      configuredPath,
      version,
      note: available
        ? `Ready via external CLI subprocess (${resolvedExe}).`
        : configError || installHint,
    });
  }

  return results;
}

export interface SlicePlateInputItem {
  buffer: Buffer;
  format: StudioModelFormat;
  placement: BuildPlateObject;
}

export interface StartSliceJobParams {
  jobId?: string;
  projectId?: string | null;
  jobName: string;
  engineId?: SupportedSlicerEngineId;
  printer: PrinterHardwareProfile;
  material: MaterialProfile;
  settings: SlicingSettings;
  items: SlicePlateInputItem[];
  slicesRootDir: string;
  customPaths?: SlicerEngineConfigPaths;
  timeoutMs?: number;
  waitForExit?: boolean;
  onJobUpdated?: (job: SliceJobRecord) => void;
}

interface ActiveProcessEntry {
  child: ChildProcess;
  cancelled: boolean;
  killEscalationTimer?: NodeJS.Timeout;
  timeoutTimer?: NodeJS.Timeout;
}

function confinePathInside(parentDir: string, targetPath: string): string {
  const root = path.resolve(parentDir);
  const resolved = path.resolve(targetPath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error('Resolved slice output path escaped storage root.');
  }
  return resolved;
}

function sanitizeOutputStem(raw: string): string {
  const stem = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
  return (stem || 'jarvis_print_job').slice(0, 80);
}

function parseProgressFromLine(line: string): { progressPct?: number; stageLabel?: string } {
  const pctMatch = /(\d{1,3})\s*%/.exec(line);
  let progressPct: number | undefined;
  if (pctMatch) {
    const val = Number(pctMatch[1]);
    if (Number.isFinite(val) && val >= 0 && val <= 100) {
      progressPct = val;
    }
  }
  const stageMatch = /^=>\s*(.+)$/.exec(line.trim());
  const stageLabel = stageMatch ? stageMatch[1].trim().slice(0, 80) : undefined;
  return { progressPct, stageLabel };
}

export class SlicerJobManager {
  private readonly jobs = new Map<string, SliceJobRecord>();
  private readonly activeProcesses = new Map<string, ActiveProcessEntry>();
  private readonly previews = new Map<string, GcodeToolpathPreview>();
  private readonly gcodePaths = new Map<string, string>();
  private readonly spawnFn: SlicerSpawnFn;
  private readonly execRunner: ExecFileRunner;

  constructor(options: { spawnFn?: SlicerSpawnFn; execRunner?: ExecFileRunner } = {}) {
    this.spawnFn = options.spawnFn ?? spawn;
    this.execRunner = options.execRunner ?? defaultExecRunner;
  }

  public setInitialJobs(records: SliceJobRecord[], slicesRootDir: string): void {
    for (const rec of records) {
      // Any job left mid-flight before process exit cannot resume a dead subprocess
      const normalized: SliceJobRecord =
        rec.status === 'queued' ||
        rec.status === 'preparing' ||
        rec.status === 'slicing' ||
        rec.status === 'validating'
          ? {
              ...rec,
              status: 'failed',
              error: 'Slicing process was interrupted by application restart.',
              finishedAt: rec.finishedAt ?? new Date().toISOString(),
            }
          : rec;
      this.jobs.set(normalized.id, normalized);
      if (normalized.outputFilename && normalized.status === 'completed') {
        const gcodePath = path.join(slicesRootDir, normalized.id, normalized.outputFilename);
        if (fs.existsSync(gcodePath)) {
          this.gcodePaths.set(normalized.id, gcodePath);
        }
      }
    }
  }

  public listJobs(): SliceJobRecord[] {
    return Array.from(this.jobs.values()).sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt)
    );
  }

  public getJob(jobId: string): SliceJobRecord | null {
    return this.jobs.get(jobId) ?? null;
  }

  public getJobGcodePath(jobId: string, slicesRootDir: string): string | null {
    const direct = this.gcodePaths.get(jobId);
    if (direct && fs.existsSync(direct)) {
      return confinePathInside(slicesRootDir, direct);
    }
    const job = this.jobs.get(jobId);
    if (!job?.outputFilename) return null;
    const candidate = confinePathInside(
      slicesRootDir,
      path.join(slicesRootDir, jobId, job.outputFilename)
    );
    if (fs.existsSync(candidate)) {
      this.gcodePaths.set(jobId, candidate);
      return candidate;
    }
    return null;
  }

  public getJobPreview(jobId: string, slicesRootDir: string): GcodeToolpathPreview | null {
    const cached = this.previews.get(jobId);
    if (cached) return cached;
    const previewFile = confinePathInside(
      slicesRootDir,
      path.join(slicesRootDir, jobId, 'preview.json')
    );
    if (!fs.existsSync(previewFile)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(previewFile, 'utf8')) as GcodeToolpathPreview;
      this.previews.set(jobId, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  public async startSliceJob(params: StartSliceJobParams): Promise<SliceJobRecord> {
    const jobId = params.jobId || `slice-${crypto.randomUUID().slice(0, 10)}`;
    const engineId: SupportedSlicerEngineId = params.engineId ?? params.printer.slicerEngine ?? 'prusaslicer';
    const startedAt = new Date().toISOString();

    const engines = await detectSlicerEngines({
      customPaths: params.customPaths,
      execRunner: this.execRunner,
    });
    const chosenEngine = engines.find((e) => e.id === engineId);

    const record: SliceJobRecord = {
      id: jobId,
      projectId: params.projectId ?? null,
      engineId,
      engineVersion: chosenEngine?.version ?? null,
      status: 'preparing',
      progressPct: 0,
      stageLabel: 'Validating slicer engine',
      printerProfileId: params.printer.id,
      printerProfileName: params.printer.name,
      materialProfileId: params.material.id,
      materialProfileName: params.material.name,
      outputFilename: null,
      outputFileSizeBytes: null,
      estimate: null,
      validationWarnings: [],
      error: null,
      logs: [],
      startedAt,
      finishedAt: null,
    };

    const emitUpdate = () => {
      this.jobs.set(jobId, { ...record, logs: record.logs.slice(-60) });
      params.onJobUpdated?.(this.jobs.get(jobId)!);
    };

    emitUpdate();

    if (!chosenEngine || !chosenEngine.available || !chosenEngine.executablePath) {
      record.status = 'engine_unavailable';
      record.stageLabel = 'External slicer not found';
      record.error =
        chosenEngine?.note ||
        `No external ${engineId} executable is installed. Install PrusaSlicer or OrcaSlicer and configure its CLI path.`;
      record.finishedAt = new Date().toISOString();
      emitUpdate();
      return this.jobs.get(jobId)!;
    }

    const slicesRoot = path.resolve(params.slicesRootDir);
    fs.mkdirSync(slicesRoot, { recursive: true });
    const jobDir = confinePathInside(slicesRoot, path.join(slicesRoot, jobId));
    fs.mkdirSync(jobDir, { recursive: true });

    const stem = sanitizeOutputStem(params.jobName);
    const inputStlPath = confinePathInside(jobDir, path.join(jobDir, `${stem}_plate.stl`));
    const profileIniPath = confinePathInside(jobDir, path.join(jobDir, 'slicer_profile.ini'));
    const outputFilename = `${stem}.gcode`;
    const outputGcodePath = confinePathInside(jobDir, path.join(jobDir, outputFilename));

    try {
      record.stageLabel = 'Preparing composite build plate geometry';
      record.progressPct = 5;
      emitUpdate();

      const composite = composeBuildPlateBinaryStl(
        params.items,
        params.printer.originMode,
        params.printer.buildVolumeMm
      );
      fs.writeFileSync(inputStlPath, composite.buffer);

      const iniText = buildPrusaSlicerIni(params.printer, params.material, params.settings);
      fs.writeFileSync(profileIniPath, iniText, 'utf8');

      record.logs.push(
        `Prepared composite plate (${composite.triangleCount.toLocaleString()} triangles, ${params.printer.originMode} origin).`
      );
      record.status = 'slicing';
      record.stageLabel = `Running ${chosenEngine.name}`;
      record.progressPct = 10;
      emitUpdate();

      const cliArgs =
        engineId === 'orcaslicer'
          ? ['--slice', '0', '--load', profileIniPath, '--outputdir', jobDir, inputStlPath]
          : ['--export-gcode', '--load', profileIniPath, '--output', outputGcodePath, inputStlPath];

      const exitPromise = new Promise<void>((resolve) => {
        const child = this.spawnFn(chosenEngine.executablePath!, cliArgs, {
          cwd: jobDir,
          shell: false,
          windowsHide: true,
        });

        const activeEntry: ActiveProcessEntry = {
          child,
          cancelled: false,
        };

        const timeoutMs = params.timeoutMs ?? 5 * 60 * 1000;
        activeEntry.timeoutTimer = setTimeout(() => {
          if (this.activeProcesses.has(jobId)) {
            record.logs.push(`Slicing exceeded ${Math.round(timeoutMs / 1000)}s timeout; terminating.`);
            void this.cancelJob(jobId, 'Slicer timed out.');
          }
        }, timeoutMs);

        this.activeProcesses.set(jobId, activeEntry);

        const handleChunk = (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          for (const rawLine of text.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            record.logs.push(line.slice(0, 240));
            if (record.logs.length > 80) record.logs.shift();
            const parsed = parseProgressFromLine(line);
            if (parsed.progressPct !== undefined) {
              record.progressPct = Math.max(10, Math.min(92, parsed.progressPct));
            }
            if (parsed.stageLabel) {
              record.stageLabel = parsed.stageLabel;
            }
          }
          emitUpdate();
        };

        child.stdout?.on('data', handleChunk);
        child.stderr?.on('data', handleChunk);

        child.once('error', (err) => {
          if (activeEntry.timeoutTimer) clearTimeout(activeEntry.timeoutTimer);
          if (activeEntry.killEscalationTimer) clearTimeout(activeEntry.killEscalationTimer);
          this.activeProcesses.delete(jobId);
          record.status = activeEntry.cancelled ? 'cancelled' : 'failed';
          record.error = activeEntry.cancelled
            ? record.error || 'Slicing cancelled by user.'
            : `Failed to launch slicer process: ${err.message}`;
          record.stageLabel = activeEntry.cancelled ? 'Cancelled' : 'Launch failed';
          record.finishedAt = new Date().toISOString();
          emitUpdate();
          resolve();
        });

        child.once('exit', (code, signal) => {
          if (activeEntry.timeoutTimer) clearTimeout(activeEntry.timeoutTimer);
          if (activeEntry.killEscalationTimer) clearTimeout(activeEntry.killEscalationTimer);
          this.activeProcesses.delete(jobId);

          if (activeEntry.cancelled) {
            record.status = 'cancelled';
            record.stageLabel = 'Cancelled';
            record.error = record.error || 'Slicing cancelled by user.';
            record.finishedAt = new Date().toISOString();
            try {
              if (fs.existsSync(outputGcodePath)) fs.rmSync(outputGcodePath, { force: true });
            } catch {
              // ignore cleanup errors
            }
            emitUpdate();
            resolve();
            return;
          }

          if (code !== 0) {
            record.status = 'failed';
            record.stageLabel = 'Slicer exited with error';
            record.error = `Slicer exited with code ${code ?? 'null'}${signal ? ` (signal ${signal})` : ''}.`;
            record.finishedAt = new Date().toISOString();
            emitUpdate();
            resolve();
            return;
          }

          // Locate output .gcode (OrcaSlicer may write <stem>_plate.gcode into jobDir)
          let actualOutput = outputGcodePath;
          if (!fs.existsSync(actualOutput)) {
            const candidate = fs
              .readdirSync(jobDir)
              .find((name) => /\.(gcode|gco)$/i.test(name));
            if (candidate) {
              actualOutput = confinePathInside(jobDir, path.join(jobDir, candidate));
              if (actualOutput !== outputGcodePath) {
                fs.renameSync(actualOutput, outputGcodePath);
                actualOutput = outputGcodePath;
              }
            }
          }

          try {
            record.status = 'validating';
            record.stageLabel = 'Validating G-code output and building layer preview';
            record.progressPct = 95;
            emitUpdate();

            if (!fs.existsSync(actualOutput)) {
              throw new Error('Slicer finished without writing a .gcode file.');
            }

            const gcodeBuf = fs.readFileSync(actualOutput);
            const gcodeText = validateGcodeContent(gcodeBuf);
            const preview = parseGcodeToolpathPreview(gcodeText, {
              jobId,
              filename: outputFilename,
              bedOriginMode: params.printer.originMode,
              buildVolumeMm: params.printer.buildVolumeMm,
              materialDensityGCm3: params.material.densityGCm3,
              materialCostPerKg: params.material.costPerKg,
            });

            fs.writeFileSync(
              confinePathInside(jobDir, path.join(jobDir, 'preview.json')),
              JSON.stringify(preview),
              'utf8'
            );

            this.previews.set(jobId, preview);
            this.gcodePaths.set(jobId, actualOutput);

            record.status = 'completed';
            record.progressPct = 100;
            record.stageLabel = 'Ready for preview and dispatch';
            record.outputFilename = outputFilename;
            record.outputFileSizeBytes = gcodeBuf.length;
            record.estimate = preview.estimate;
            record.validationWarnings = preview.warnings;
            record.finishedAt = new Date().toISOString();
            emitUpdate();
          } catch (err) {
            record.status = 'failed';
            record.stageLabel = 'G-code validation failed';
            record.error = err instanceof Error ? err.message : 'Invalid G-code output.';
            record.finishedAt = new Date().toISOString();
            emitUpdate();
          }
          resolve();
        });
      });

      if (params.waitForExit !== false) {
        await exitPromise;
      }

      return this.jobs.get(jobId)!;
    } catch (err) {
      record.status = 'failed';
      record.stageLabel = 'Preparation failed';
      record.error = err instanceof Error ? err.message : 'Failed to prepare slice job.';
      record.finishedAt = new Date().toISOString();
      emitUpdate();
      return this.jobs.get(jobId)!;
    }
  }

  public cancelJob(jobId: string, reason = 'Slicing cancelled by user.'): SliceJobRecord | null {
    const record = this.jobs.get(jobId);
    if (!record) return null;

    const active = this.activeProcesses.get(jobId);
    if (!active) {
      if (record.status === 'queued' || record.status === 'preparing') {
        const updated: SliceJobRecord = {
          ...record,
          status: 'cancelled',
          stageLabel: 'Cancelled',
          error: reason,
          finishedAt: new Date().toISOString(),
        };
        this.jobs.set(jobId, updated);
        return updated;
      }
      return record;
    }

    active.cancelled = true;
    record.error = reason;
    record.logs.push(reason);

    try {
      active.child.kill('SIGTERM');
      active.killEscalationTimer = setTimeout(() => {
        try {
          if (!active.child.killed) {
            active.child.kill('SIGKILL');
          }
        } catch {
          // Process already exited
        }
      }, 1500);
    } catch {
      // Process may have exited synchronously
    }

    const updated: SliceJobRecord = {
      ...record,
      status: 'cancelled',
      stageLabel: 'Cancelling subprocess',
      error: reason,
    };
    this.jobs.set(jobId, updated);
    return updated;
  }

  public dispose(): void {
    for (const [jobId, active] of this.activeProcesses.entries()) {
      active.cancelled = true;
      if (active.timeoutTimer) clearTimeout(active.timeoutTimer);
      if (active.killEscalationTimer) clearTimeout(active.killEscalationTimer);
      try {
        active.child.kill('SIGKILL');
      } catch {
        // Ignore cleanup errors
      }
      this.activeProcesses.delete(jobId);
    }
  }
}
