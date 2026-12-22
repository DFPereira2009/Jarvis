#!/usr/bin/env node
/**
 * Verifies platform-specific native optional dependencies (Rolldown, Tailwind Oxide,
 * LightningCSS, Rollup, and esbuild) in node_modules and package-lock.json before
 * running Vite / esbuild production builds.
 *
 * Usage:
 *   node scripts/verify-native-deps.mjs [--check-lockfile] [--resolve-only] [--root-dir <dir>] [--platform <os>] [--arch <cpu>]
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT_DIR = path.resolve(__dirname, '..');

export const NATIVE_BINDING_MATRIX = Object.freeze({
  'win32:x64': [
    { pkg: '@rolldown/binding-win32-x64-msvc', parent: 'rolldown', loadable: true },
    { pkg: '@tailwindcss/oxide-win32-x64-msvc', parent: '@tailwindcss/oxide', loadable: true },
    { pkg: 'lightningcss-win32-x64-msvc', parent: 'lightningcss', loadable: true },
    { pkg: '@rollup/rollup-win32-x64-msvc', parent: 'rollup', loadable: true },
    { pkg: '@esbuild/win32-x64', parent: 'esbuild', loadable: false },
  ],
  'win32:arm64': [
    { pkg: '@rolldown/binding-win32-arm64-msvc', parent: 'rolldown', loadable: true },
    { pkg: '@tailwindcss/oxide-win32-arm64-msvc', parent: '@tailwindcss/oxide', loadable: true },
    { pkg: 'lightningcss-win32-arm64-msvc', parent: 'lightningcss', loadable: true },
    { pkg: '@rollup/rollup-win32-arm64-msvc', parent: 'rollup', loadable: true },
    { pkg: '@esbuild/win32-arm64', parent: 'esbuild', loadable: false },
  ],
  'linux:x64': [
    { pkg: '@rolldown/binding-linux-x64-gnu', parent: 'rolldown', loadable: true },
    { pkg: '@tailwindcss/oxide-linux-x64-gnu', parent: '@tailwindcss/oxide', loadable: true },
    { pkg: 'lightningcss-linux-x64-gnu', parent: 'lightningcss', loadable: true },
    { pkg: '@rollup/rollup-linux-x64-gnu', parent: 'rollup', loadable: true },
    { pkg: '@esbuild/linux-x64', parent: 'esbuild', loadable: false },
  ],
});

export function getExpectedNativePackages(platform = process.platform, arch = process.arch) {
  const key = `${platform}:${arch}`;
  return NATIVE_BINDING_MATRIX[key] ?? [];
}

export function verifyLockfileNativeEntries(
  lockfilePath = path.join(DEFAULT_ROOT_DIR, 'package-lock.json'),
  platforms = ['win32:x64', 'win32:arm64', 'linux:x64']
) {
  if (!fs.existsSync(lockfilePath)) {
    throw new Error(`Lockfile not found: ${lockfilePath}`);
  }
  const lock = JSON.parse(fs.readFileSync(lockfilePath, 'utf8'));
  const packages = lock?.packages;
  if (!packages || typeof packages !== 'object') {
    throw new Error(`Invalid package-lock.json structure (missing "packages" map): ${lockfilePath}`);
  }

  const missing = [];
  const versionMismatches = [];
  const missingIntegrity = [];
  const checked = [];

  for (const target of platforms) {
    const specs = NATIVE_BINDING_MATRIX[target] || [];
    for (const { pkg, parent } of specs) {
      const entry = packages[`node_modules/${pkg}`];
      const parentEntry = packages[`node_modules/${parent}`];
      if (!entry) {
        missing.push(`${pkg} (${target})`);
        continue;
      }
      if (parentEntry?.version && entry.version !== parentEntry.version) {
        versionMismatches.push(
          `${pkg}@${entry.version} does not match ${parent}@${parentEntry.version}`
        );
      }
      if (target.startsWith('win32:')) {
        if (!entry.resolved || !String(entry.resolved).startsWith('https://')) {
          missingIntegrity.push(`${pkg} missing "resolved" URL`);
        }
        if (!entry.integrity || !String(entry.integrity).startsWith('sha512-')) {
          missingIntegrity.push(`${pkg} missing "integrity" sha512 hash`);
        }
      }
      checked.push(pkg);
    }
  }

  const problems = [
    ...(missing.length ? [`Missing lockfile optional dependencies: ${missing.join(', ')}`] : []),
    ...(versionMismatches.length ? [`Lockfile version mismatches: ${versionMismatches.join('; ')}`] : []),
    ...(missingIntegrity.length ? [`Missing lockfile integrity metadata: ${missingIntegrity.join('; ')}`] : []),
  ];

  if (problems.length > 0) {
    throw new Error(
      `package-lock.json native dependency audit failed:\n- ${problems.join('\n- ')}`
    );
  }

  return { ok: true, checkedCount: checked.length };
}

export async function verifyInstalledNativeBindings({
  rootDir = DEFAULT_ROOT_DIR,
  platform = process.platform,
  arch = process.arch,
  loadBindings = platform === process.platform && arch === process.arch,
} = {}) {
  const expected = getExpectedNativePackages(platform, arch);
  if (expected.length === 0) {
    return {
      ok: true,
      skipped: true,
      reason: `No native binding matrix defined for ${platform}:${arch}`,
      verified: [],
    };
  }

  const req = createRequire(path.join(rootDir, 'package.json'));
  const verified = [];

  for (const spec of expected) {
    let pkgJsonPath;
    try {
      pkgJsonPath = req.resolve(`${spec.pkg}/package.json`);
    } catch (err) {
      throw new Error(
        `Missing required native optional dependency "${spec.pkg}" for ${platform}/${arch}.\n` +
          `Ensure package-lock.json includes "${spec.pkg}" and install with "npm ci --include=optional".\n` +
          `Original error: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const pkgMeta = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    let parentVersion = null;
    try {
      const parentPkgPath = req.resolve(`${spec.parent}/package.json`);
      parentVersion = JSON.parse(fs.readFileSync(parentPkgPath, 'utf8')).version ?? null;
    } catch {
      // Optional parent check if directly hoisted differently
    }

    if (parentVersion && pkgMeta.version !== parentVersion) {
      throw new Error(
        `Native binding version mismatch: "${spec.pkg}" is ${pkgMeta.version}, expected ${parentVersion} (matching "${spec.parent}").`
      );
    }

    if (loadBindings && spec.loadable) {
      try {
        req(spec.pkg);
      } catch (err) {
        throw new Error(
          `Resolved "${spec.pkg}" (${pkgMeta.version}) at ${path.dirname(pkgJsonPath)}, but loading the native addon failed:\n` +
            `${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    verified.push({ pkg: spec.pkg, version: pkgMeta.version, path: path.dirname(pkgJsonPath) });
  }

  if (loadBindings) {
    const rolldownEntry = req.resolve('rolldown');
    await import(pathToFileURL(rolldownEntry).href);
  }

  return { ok: true, skipped: false, platform, arch, verified };
}

function parseArgs(argv) {
  const opts = {
    rootDir: DEFAULT_ROOT_DIR,
    platform: process.platform,
    arch: process.arch,
    checkLockfile: false,
    resolveOnly: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check-lockfile') opts.checkLockfile = true;
    else if (arg === '--resolve-only') opts.resolveOnly = true;
    else if (arg === '--root-dir' && argv[i + 1]) opts.rootDir = path.resolve(argv[++i]);
    else if (arg === '--platform' && argv[i + 1]) opts.platform = argv[++i];
    else if (arg === '--arch' && argv[i + 1]) opts.arch = argv[++i];
  }
  return opts;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  (async () => {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.checkLockfile) {
      const lockRes = verifyLockfileNativeEntries(path.join(opts.rootDir, 'package-lock.json'));
      console.log(`==> Verified ${lockRes.checkedCount} native optional entries in package-lock.json`);
    }
    const installRes = await verifyInstalledNativeBindings({
      rootDir: opts.rootDir,
      platform: opts.platform,
      arch: opts.arch,
      loadBindings: !opts.resolveOnly && opts.platform === process.platform && opts.arch === process.arch,
    });
    if (installRes.skipped) {
      console.log(`==> Native binding check skipped: ${installRes.reason}`);
    } else {
      console.log(
        `==> Verified ${installRes.verified.length} native optional binding(s) for ${opts.platform}/${opts.arch}: ${installRes.verified.map((v) => `${v.pkg}@${v.version}`).join(', ')}`
      );
    }
  })().catch((err) => {
    console.error(`[ERROR] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
