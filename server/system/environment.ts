import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface StorageLayout {
  root: string;
  configDir: string;
  configFile: string;
  secretsFile: string;
  databaseDir: string;
  memoryDir: string;
  backupsDir: string;
  logsDir: string;
  cacheDir: string;
  modelsDir: string;
  devicesDir: string;
  legacyStoreFile: string;
  legacyDbFile: string;
  source: 'portable' | 'env' | 'os-user-data' | 'workspace-dev' | 'custom';
}

export interface DiskSpaceInfo {
  path: string;
  totalGb: number;
  usedGb: number;
  freeGb: number;
  usagePct: number;
  available: boolean;
}

export interface NetworkInterfaceSummary {
  name: string;
  address: string;
  netmask: string;
  cidr: string | null;
  subnetPrefix: string;
}

export function getOsDefaultDataRoot(platform: NodeJS.Platform = process.platform): string {
  const home = os.homedir();
  if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Jarvis');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Jarvis');
  }
  const xdgData = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(xdgData, 'Jarvis');
}

export function resolveDataRoot(customRoot?: string): {
  root: string;
  source: StorageLayout['source'];
} {
  if (customRoot && customRoot.trim()) {
    return { root: path.resolve(customRoot.trim()), source: 'custom' };
  }
  const isPortable =
    process.env.JARVIS_INSTALL_MODE === 'portable' ||
    Boolean(process.env.PORTABLE_EXECUTABLE_DIR && process.env.PORTABLE_EXECUTABLE_DIR.trim());
  const envDir = process.env.JARVIS_DATA_DIR || process.env.OPENJARVIS_DATA_DIR;
  if (envDir && envDir.trim()) {
    return { root: path.resolve(envDir.trim()), source: isPortable ? 'portable' : 'env' };
  }
  const portableExecDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableExecDir && portableExecDir.trim()) {
    return {
      root: path.join(path.resolve(portableExecDir.trim()), 'Jarvis-Data'),
      source: 'portable',
    };
  }
  const useOsUserData =
    process.env.JARVIS_USE_OS_DATA_DIR === '1' || process.env.NODE_ENV === 'production';
  if (useOsUserData) {
    return { root: getOsDefaultDataRoot(), source: 'os-user-data' };
  }
  return { root: path.resolve(process.cwd(), 'data'), source: 'workspace-dev' };
}

export function resolveStorageLayout(customRoot?: string): StorageLayout {
  const { root, source } = resolveDataRoot(customRoot);
  return {
    root,
    source,
    configDir: path.join(root, 'config'),
    configFile: path.join(root, 'config', 'jarvis.config.json'),
    secretsFile: path.join(root, 'config', 'secrets.vault.json'),
    databaseDir: path.join(root, 'database'),
    memoryDir: path.join(root, 'memory'),
    backupsDir: path.join(root, 'backups'),
    logsDir: path.join(root, 'logs'),
    cacheDir: path.join(root, 'cache'),
    modelsDir: path.join(root, 'models'),
    devicesDir: path.join(root, 'devices'),
    legacyStoreFile: path.join(root, 'openjarvis-store.json'),
    legacyDbFile: path.join(root, 'jarvis-memory.sqlite'),
  };
}

export function ensureStorageDirectories(layout: StorageLayout): void {
  const dirs = [
    layout.root,
    layout.configDir,
    layout.databaseDir,
    layout.memoryDir,
    layout.backupsDir,
    layout.logsDir,
    layout.cacheDir,
    layout.modelsDir,
    layout.devicesDir,
  ];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export function getDiskSpaceInfo(targetPath: string): DiskSpaceInfo {
  try {
    const checkPath = fs.existsSync(targetPath) ? targetPath : path.dirname(targetPath);
    if (typeof fs.statfsSync === 'function') {
      const stats = fs.statfsSync(checkPath);
      const blockSize = Number(stats.bsize);
      const totalBytes = Number(stats.blocks) * blockSize;
      const freeBytes = Number(stats.bavail) * blockSize;
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const totalGb = Number((totalBytes / 1024 ** 3).toFixed(1));
      const usedGb = Number((usedBytes / 1024 ** 3).toFixed(1));
      const freeGb = Number((freeBytes / 1024 ** 3).toFixed(1));
      const usagePct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;
      return {
        path: targetPath,
        totalGb,
        usedGb,
        freeGb,
        usagePct,
        available: totalBytes > 0,
      };
    }
  } catch {
    // Fallback when statfsSync is unsupported
  }
  return {
    path: targetPath,
    totalGb: 0,
    usedGb: 0,
    freeGb: 0,
    usagePct: 0,
    available: false,
  };
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function detectLocalLanIpv4Addresses(
  interfacesProvider: () => NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces
): NetworkInterfaceSummary[] {
  const interfaces = interfacesProvider();
  const results: NetworkInterfaceSummary[] = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (!isPrivateIpv4(entry.address)) continue;
      const parts = entry.address.split('.');
      results.push({
        name,
        address: entry.address,
        netmask: entry.netmask,
        cidr: entry.cidr ?? null,
        subnetPrefix: `${parts[0]}.${parts[1]}.${parts[2]}`,
      });
    }
  }

  return results.sort((a, b) => {
    const score = (item: NetworkInterfaceSummary) => {
      if (item.address.startsWith('192.168.')) return 0;
      if (item.address.startsWith('10.')) return 1;
      return 2;
    };
    return score(a) - score(b);
  });
}

export function detectPrimaryHostHint(port = 3000): string {
  const lan = detectLocalLanIpv4Addresses();
  if (lan.length > 0) {
    return `${lan[0].address}:${port}`;
  }
  return `localhost:${port}`;
}

export function formatOperatingSystemLabel(
  platform: NodeJS.Platform = process.platform,
  release: string = os.release()
): string {
  if (platform === 'win32') {
    const build = Number(release.split('.')[2] ?? 0);
    if (build >= 22000) return `Windows 11 (${release})`;
    if (build >= 10240) return `Windows 10 (${release})`;
    return `Windows (${release})`;
  }
  if (platform === 'darwin') {
    return `macOS (${release})`;
  }
  if (platform === 'linux') {
    return `Linux (${release})`;
  }
  return `${platform} (${release})`;
}
