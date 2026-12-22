import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';
import { formatOperatingSystemLabel, getDiskSpaceInfo, type DiskSpaceInfo } from './environment';

const execFileAsync = promisify(execFile);

export type GpuVendor = 'nvidia' | 'amd' | 'intel' | 'apple' | 'virtual' | 'unknown';
export type AccelerationBackend = 'cuda' | 'directml' | 'rocm' | 'metal' | 'openvino' | 'vulkan' | 'cpu';
export type HardwareTier = 'high' | 'medium' | 'compact' | 'minimal';

export interface DetectedGpuInfo {
  vendor: GpuVendor;
  model: string;
  vramGb: number;
  vramUsedGb?: number | null;
  vramFreeGb?: number | null;
  vramMeasured?: boolean;
  utilizationPct?: number | null;
  temperatureC?: number | null;
  dedicated: boolean;
  driverVersion: string | null;
  backends: AccelerationBackend[];
  detectionStatus: 'detected' | 'unavailable';
  note: string;
}

export interface DetectedCpuInfo {
  model: string;
  architecture: string;
  logicalCores: number;
}

export interface DetectedMemoryInfo {
  totalGb: number;
  availableGb: number;
  usedGb: number;
  usagePct: number;
  tier: 'low' | 'medium' | 'high';
}

export interface HardwareRecommendation {
  tier: HardwareTier;
  preferredBackend: AccelerationBackend;
  maxLocalModelSizeB: number;
  recommendedLocalModels: Array<{
    id: string;
    label: string;
    vramRequiredGb: number;
    ramRequiredGb: number;
    reason: string;
  }>;
  summary: string;
  warnings: string[];
}

export interface DetectedHardwareReport {
  detectedAt: string;
  os: {
    platform: NodeJS.Platform;
    release: string;
    label: string;
    hostname: string;
  };
  cpu: DetectedCpuInfo;
  memory: DetectedMemoryInfo;
  gpu: DetectedGpuInfo;
  disk: DiskSpaceInfo;
  aiRecommendation: HardwareRecommendation;
}

export type ExecRunner = (
  file: string,
  args: string[],
  timeoutMs?: number
) => Promise<{ stdout: string; stderr: string }>;

const defaultExecRunner: ExecRunner = async (file, args, timeoutMs = 3500) => {
  return execFileAsync(file, args, { timeout: timeoutMs, encoding: 'utf8' });
};

function classifyGpuVendor(model: string): GpuVendor {
  const lower = model.toLowerCase();
  if (/(nvidia|geforce|quadro|tesla|rtx|gtx)/.test(lower)) return 'nvidia';
  if (/(amd|radeon|ryzen graphics)/.test(lower)) return 'amd';
  if (/(intel|uhd|iris|arc)/.test(lower)) return 'intel';
  if (/(apple|m1|m2|m3|m4)/.test(lower)) return 'apple';
  if (/(virtual|vmware|hyper-v|qxl|basic display|llvmpipe|microsoft basic)/.test(lower)) return 'virtual';
  return 'unknown';
}

function inferBackends(vendor: GpuVendor, platform: NodeJS.Platform, dedicated: boolean): AccelerationBackend[] {
  if (vendor === 'nvidia') {
    return platform === 'win32' ? ['cuda', 'directml', 'vulkan', 'cpu'] : ['cuda', 'vulkan', 'cpu'];
  }
  if (vendor === 'amd') {
    return platform === 'win32' ? ['directml', 'vulkan', 'cpu'] : ['rocm', 'vulkan', 'cpu'];
  }
  if (vendor === 'intel') {
    return platform === 'win32'
      ? dedicated
        ? ['directml', 'openvino', 'vulkan', 'cpu']
        : ['openvino', 'directml', 'cpu']
      : ['openvino', 'vulkan', 'cpu'];
  }
  if (vendor === 'apple') {
    return ['metal', 'cpu'];
  }
  return ['cpu'];
}

export async function detectGpuInfo(options: {
  platform?: NodeJS.Platform;
  execRunner?: ExecRunner;
  readFileSync?: (filePath: string) => string;
  listDrmCards?: () => string[];
  totalRamGb?: number;
} = {}): Promise<DetectedGpuInfo> {
  const platform = options.platform ?? process.platform;
  const exec = options.execRunner ?? defaultExecRunner;
  const totalRamGb = options.totalRamGb ?? Number((os.totalmem() / 1024 ** 3).toFixed(1));

  // 1. Try NVIDIA SMI first (cross-platform on Windows & Linux)
  try {
    const { stdout } = await exec(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.used,memory.free,driver_version', '--format=csv,noheader,nounits'],
      3000
    );
    const firstLine = stdout.trim().split(/\r?\n/).find(Boolean);
    if (firstLine) {
      const parts = firstLine.split(',').map((s) => s.trim());
      const [rawName, rawTotalMb, rawUsedMb, rawFreeMb, rawDriver, rawUtil, rawTemp] =
        parts.length >= 5 ? parts : [parts[0], parts[1], '', '', parts[2], '', ''];
      const totalMb = Number(rawTotalMb);
      const usedMb = Number(rawUsedMb);
      const freeMb = Number(rawFreeMb);
      const vramGb = Number.isFinite(totalMb) && totalMb > 0 ? Number((totalMb / 1024).toFixed(1)) : 0;
      const utilizationPct = rawUtil && !/n\/a|not supported/i.test(rawUtil) ? Number(rawUtil) : null;
      const temperatureC = rawTemp && !/n\/a|not supported/i.test(rawTemp) ? Number(rawTemp) : null;
      const hasUsedFree =
        rawUsedMb !== '' &&
        rawFreeMb !== '' &&
        Number.isFinite(usedMb) &&
        Number.isFinite(freeMb) &&
        usedMb >= 0 &&
        freeMb >= 0;
      return {
        vendor: 'nvidia',
        model: rawName || 'NVIDIA GPU',
        vramGb,
        vramUsedGb: hasUsedFree ? Number((usedMb / 1024).toFixed(1)) : null,
        vramFreeGb: hasUsedFree ? Number((freeMb / 1024).toFixed(1)) : null,
        vramMeasured: vramGb > 0 && hasUsedFree,
        utilizationPct: Number.isFinite(utilizationPct!) ? utilizationPct : null,
        temperatureC: Number.isFinite(temperatureC!) ? temperatureC : null,
        dedicated: vramGb > 0,
        driverVersion: rawDriver || null,
        backends: inferBackends('nvidia', platform, true),
        detectionStatus: 'detected',
        note: hasUsedFree
          ? 'Detected via nvidia-smi (live total/used/free VRAM measured).'
          : 'Detected via nvidia-smi (total VRAM only; free VRAM unverified).',
      };
    }
  } catch {
    // nvidia-smi not installed or no NVIDIA GPU
  }

  // 2. Windows WMI / CIM fallback (supports AMD, Intel, NVIDIA without nvidia-smi)
  if (platform === 'win32') {
    try {
      const { stdout } = await exec(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Json -Compress',
        ],
        4000
      );
      const trimmed = stdout.trim();
      if (trimmed) {
        const parsed = JSON.parse(trimmed) as
          | Array<{ Name?: string; AdapterRAM?: number | null; DriverVersion?: string | null }>
          | { Name?: string; AdapterRAM?: number | null; DriverVersion?: string | null };
        const items = (Array.isArray(parsed) ? parsed : [parsed]).filter((x) => x && x.Name);
        // Prefer discrete/non-virtual adapter with highest VRAM
        const ranked = items
          .map((item) => {
            const name = String(item.Name || 'Display Adapter').trim();
            const vendor = classifyGpuVendor(name);
            const rawBytes = Number(item.AdapterRAM ?? 0);
            const vramGb =
              Number.isFinite(rawBytes) && rawBytes > 0 ? Number((rawBytes / 1024 ** 3).toFixed(1)) : 0;
            const score =
              (vendor === 'nvidia' || vendor === 'amd' ? 100 : vendor === 'intel' ? 40 : 10) + vramGb;
            return { name, vendor, vramGb, driver: item.DriverVersion ?? null, score };
          })
          .sort((a, b) => b.score - a.score);

        if (ranked.length > 0) {
          const top = ranked[0];
          const dedicated =
            top.vendor === 'nvidia' ||
            top.vendor === 'amd' ||
            (top.vendor === 'intel' && /arc/i.test(top.name)) ||
            top.vramGb >= 2;
          return {
            vendor: top.vendor,
            model: top.name,
            vramGb: top.vramGb,
            vramUsedGb: null,
            vramFreeGb: null,
            vramMeasured: false,
            dedicated,
            driverVersion: top.driver,
            backends: inferBackends(top.vendor, 'win32', dedicated),
            detectionStatus: 'detected',
            note: 'Detected via Windows VideoController CIM (free VRAM not measured by WMI).',
          };
        }
      }
    } catch {
      // Ignore PowerShell probe failures
    }
  }

  // 3. macOS Apple Silicon / Metal fallback
  if (platform === 'darwin') {
    try {
      const { stdout } = await exec('system_profiler', ['SPDisplaysDataType', '-json'], 4000);
      const parsed = JSON.parse(stdout) as {
        SPDisplaysDataType?: Array<{
          sppci_model?: string;
          spdisplays_vram?: string;
          spdisplays_vram_shared?: string;
        }>;
      };
      const display = parsed.SPDisplaysDataType?.[0];
      const model = display?.sppci_model || 'Apple GPU';
      const vendor = classifyGpuVendor(model);
      const vramMatch = (display?.spdisplays_vram || display?.spdisplays_vram_shared || '').match(
        /(\d+)\s*(GB|MB)/i
      );
      let vramGb = 0;
      if (vramMatch) {
        const val = Number(vramMatch[1]);
        vramGb = vramMatch[2].toUpperCase() === 'GB' ? val : Number((val / 1024).toFixed(1));
      } else if (vendor === 'apple') {
        // Apple unified memory shares roughly up to 65% with Metal
        vramGb = Number((totalRamGb * 0.6).toFixed(1));
      }
      return {
        vendor: vendor === 'unknown' ? 'apple' : vendor,
        model,
        vramGb,
        dedicated: vramGb > 0,
        driverVersion: null,
        backends: inferBackends(vendor === 'unknown' ? 'apple' : vendor, 'darwin', true),
        detectionStatus: 'detected',
        note: 'Detected via macOS system_profiler.',
      };
    } catch {
      // Ignore macOS probe failure
    }
  }

  // 4. Linux sysfs DRM / lspci probe
  if (platform === 'linux') {
    try {
      const listCards =
        options.listDrmCards ??
        (() =>
          fs.existsSync('/sys/class/drm')
            ? fs.readdirSync('/sys/class/drm').filter((entry) => /^card\d+$/.test(entry))
            : []);
      const readText =
        options.readFileSync ??
        ((filePath: string) => fs.readFileSync(filePath, 'utf-8'));

      for (const card of listCards()) {
        const vramPath = `/sys/class/drm/${card}/device/mem_info_vram_total`;
        const vendorPath = `/sys/class/drm/${card}/device/vendor`;
        let vendor: GpuVendor = 'unknown';
        try {
          const hex = readText(vendorPath).trim().toLowerCase();
          if (hex === '0x10de') vendor = 'nvidia';
          else if (hex === '0x1002') vendor = 'amd';
          else if (hex === '0x8086') vendor = 'intel';
        } catch {
          // ignore
        }
        let vramGb = 0;
        try {
          const bytes = Number(readText(vramPath).trim());
          if (Number.isFinite(bytes) && bytes > 0) {
            vramGb = Number((bytes / 1024 ** 3).toFixed(1));
          }
        } catch {
          // ignore
        }
        let vramUsedGb: number | null = null;
        let vramFreeGb: number | null = null;
        let vramMeasured = false;
        try {
          const usedBytes = Number(readText(`/sys/class/drm/${card}/device/mem_info_vram_used`).trim());
          if (vramGb > 0 && Number.isFinite(usedBytes) && usedBytes >= 0) {
            vramUsedGb = Number((usedBytes / 1024 ** 3).toFixed(1));
            vramFreeGb = Number(Math.max(0, vramGb - vramUsedGb).toFixed(1));
            vramMeasured = true;
          }
        } catch {
          // mem_info_vram_used not available on all drivers
        }
        if (vendor !== 'unknown') {
          const dedicated = vramGb >= 2;
          return {
            vendor,
            model:
              vendor === 'amd'
                ? 'AMD Radeon GPU (Linux DRM)'
                : vendor === 'nvidia'
                  ? 'NVIDIA GPU (Linux DRM)'
                  : 'Intel Graphics (Linux DRM)',
            vramGb,
            vramUsedGb,
            vramFreeGb,
            vramMeasured,
            dedicated,
            driverVersion: null,
            backends: inferBackends(vendor, 'linux', dedicated),
            detectionStatus: 'detected',
            note: vramMeasured
              ? 'Detected via Linux DRM sysfs (total/used/free VRAM measured).'
              : 'Detected via Linux DRM sysfs (free VRAM unverified).',
          };
        }
      }
    } catch {
      // ignore DRM scan failure
    }
  }

  return {
    vendor: 'unknown',
    model: 'CPU / Integrated Fallback',
    vramGb: 0,
    vramUsedGb: null,
    vramFreeGb: null,
    vramMeasured: false,
    dedicated: false,
    driverVersion: null,
    backends: ['cpu'],
    detectionStatus: 'unavailable',
    note: 'No dedicated GPU accelerator detected; using CPU inference fallback.',
  };
}

export function buildHardwareRecommendation(
  memory: DetectedMemoryInfo,
  gpu: DetectedGpuInfo
): HardwareRecommendation {
  const warnings: string[] = [];
  const preferredBackend = gpu.backends[0] ?? 'cpu';

  if (gpu.dedicated && gpu.vramGb >= 10) {
    return {
      tier: 'high',
      preferredBackend,
      maxLocalModelSizeB: 14,
      recommendedLocalModels: [
        {
          id: 'qwen2.5:7b-instruct-q4_K_M',
          label: 'Qwen 2.5 7B Instruct (Q4)',
          vramRequiredGb: 5.5,
          ramRequiredGb: 8,
          reason: 'Fits comfortably in dedicated VRAM with context headroom.',
        },
        {
          id: 'qwen2.5-coder:7b',
          label: 'Qwen 2.5 Coder 7B',
          vramRequiredGb: 5.5,
          ramRequiredGb: 8,
          reason: 'Recommended for local software development and script tasks.',
        },
      ],
      summary: `High-capacity GPU tier (${gpu.vramGb} GB VRAM, ${memory.totalGb} GB RAM) via ${preferredBackend.toUpperCase()}.`,
      warnings,
    };
  }

  if (gpu.dedicated && gpu.vramGb >= 5) {
    if (memory.totalGb < 16) {
      warnings.push('System RAM is under 16 GB; avoid keeping multiple large local models loaded simultaneously.');
    }
    return {
      tier: 'medium',
      preferredBackend,
      maxLocalModelSizeB: 7,
      recommendedLocalModels: [
        {
          id: 'llama3.2:3b',
          label: 'Llama 3.2 3B',
          vramRequiredGb: 2.6,
          ramRequiredGb: 6,
          reason: 'Fast, balanced local assistant fitting 6–8 GB VRAM cleanly.',
        },
        {
          id: 'qwen2.5:7b-instruct-q4_K_M',
          label: 'Qwen 2.5 7B Instruct (Q4)',
          vramRequiredGb: 5.2,
          ramRequiredGb: 8,
          reason: 'Single-model workload when no competing GPU apps are open.',
        },
      ],
      summary: `Mid-range GPU tier (${gpu.vramGb} GB VRAM, ${memory.totalGb} GB RAM) via ${preferredBackend.toUpperCase()}.`,
      warnings,
    };
  }

  if (memory.totalGb >= 12) {
    warnings.push(
      gpu.dedicated
        ? `Dedicated VRAM (${gpu.vramGb} GB) is compact; Jarvis recommends small 1.5B–3B models or CPU/system-RAM offload.`
        : 'No dedicated VRAM detected; running compact local models on CPU/system RAM with slower token speeds.'
    );
    return {
      tier: 'compact',
      preferredBackend,
      maxLocalModelSizeB: 3,
      recommendedLocalModels: [
        {
          id: 'qwen2.5:3b',
          label: 'Qwen 2.5 3B',
          vramRequiredGb: 0,
          ramRequiredGb: 4,
          reason: 'Compact local model suitable for CPU or low-VRAM machines.',
        },
        {
          id: 'llama3.2:1b',
          label: 'Llama 3.2 1B',
          vramRequiredGb: 0,
          ramRequiredGb: 2,
          reason: 'Low-latency tiny local assistant.',
        },
      ],
      summary: `Compact CPU / integrated tier (${memory.totalGb} GB system RAM).`,
      warnings,
    };
  }

  warnings.push(
    `Detected ${memory.totalGb} GB total RAM and no high-VRAM GPU. Keep only ultra-compact local models (1B–1.5B) or configure an optional cloud provider.`
  );
  return {
    tier: 'minimal',
    preferredBackend: 'cpu',
    maxLocalModelSizeB: 1.5,
    recommendedLocalModels: [
      {
        id: 'qwen2.5:1.5b',
        label: 'Qwen 2.5 1.5B',
        vramRequiredGb: 0,
        ramRequiredGb: 2.5,
        reason: 'Minimum footprint local assistant for low-RAM systems.',
      },
    ],
    summary: `Minimal hardware tier (${memory.totalGb} GB RAM). Tiny local models or optional cloud AI recommended.`,
    warnings,
  };
}

export async function detectSystemHardware(options: {
  dataDir?: string;
  platform?: NodeJS.Platform;
  release?: string;
  hostname?: string;
  cpus?: os.CpuInfo[];
  totalMemBytes?: number;
  freeMemBytes?: number;
  execRunner?: ExecRunner;
  gpuOverride?: DetectedGpuInfo;
} = {}): Promise<DetectedHardwareReport> {
  const platform = options.platform ?? process.platform;
  const release = options.release ?? os.release();
  const cpus = options.cpus ?? os.cpus();
  const totalBytes = options.totalMemBytes ?? os.totalmem();
  const freeBytes = options.freeMemBytes ?? os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);

  const totalGb = Number((totalBytes / 1024 ** 3).toFixed(1));
  const availableGb = Number((freeBytes / 1024 ** 3).toFixed(1));
  const usedGb = Number((usedBytes / 1024 ** 3).toFixed(1));
  const usagePct = totalGb > 0 ? Math.round((usedGb / totalGb) * 100) : 0;

  const memory: DetectedMemoryInfo = {
    totalGb,
    availableGb,
    usedGb,
    usagePct,
    tier: totalGb <= 8 ? 'low' : totalGb <= 20 ? 'medium' : 'high',
  };

  const cpu: DetectedCpuInfo = {
    model: cpus[0]?.model?.trim() || 'Unknown CPU',
    architecture: os.arch(),
    logicalCores: Math.max(1, cpus.length),
  };

  const gpu =
    options.gpuOverride ??
    (await detectGpuInfo({
      platform,
      execRunner: options.execRunner,
      totalRamGb: totalGb,
    }));

  const disk = getDiskSpaceInfo(options.dataDir || process.cwd());
  const aiRecommendation = buildHardwareRecommendation(memory, gpu);

  return {
    detectedAt: new Date().toISOString(),
    os: {
      platform,
      release,
      label: formatOperatingSystemLabel(platform, release),
      hostname: options.hostname ?? os.hostname(),
    },
    cpu,
    memory,
    gpu,
    disk,
    aiRecommendation,
  };
}
