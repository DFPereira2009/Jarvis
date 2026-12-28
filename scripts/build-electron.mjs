#!/usr/bin/env node
/**
 * Automated build script for Jarvis Windows Electron installer (.exe).
 *
 * Usage:
 *   node scripts/build-electron.mjs [options]
 *
 * Options:
 *   --nsis               Build NSIS installer (.exe) only
 *   --portable           Build portable executable (.exe) only
 *   --dir                Build unpacked app directory only (fast smoke test)
 *   --prepare-only       Build web/server, validate bundle, and stage runtime (no electron-builder)
 *   --skip-root-install  Skip `npm install` at project root (e.g. after `npm ci` in CI)
 *   --skip-build         Skip `npm run build` (reuse existing dist/ and dist-server/)
 *   --skip-install       Skip installing npm dependencies in electron/ and server-runtime/
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const ELECTRON_DIR = path.join(ROOT_DIR, 'electron');
const RUNTIME_DIR = path.join(ELECTRON_DIR, 'server-runtime');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const DIST_SERVER_DIR = path.join(ROOT_DIR, 'dist-server');
const INSTALLER_DIR = path.join(ELECTRON_DIR, 'dist-installer');
const ICON_ICO_PATH = path.join(ELECTRON_DIR, 'assets', 'icon.ico');
const ICON_PNG_PATH = path.join(ROOT_DIR, 'public', 'pwa-512x512.png');

const RUNTIME_DEPENDENCY_NAMES = ['@google/genai', 'dotenv', 'express', 'qrcode', 'ws'];

export function parseBuildArgs(argv = process.argv.slice(2)) {
  const args = new Set(argv);
  return {
    nsisOnly: args.has('--nsis'),
    portableOnly: args.has('--portable'),
    dirOnly: args.has('--dir'),
    prepareOnly: args.has('--prepare-only'),
    skipRootInstall: args.has('--skip-root-install'),
    skipBuild: args.has('--skip-build'),
    skipInstall: args.has('--skip-install'),
    skipElectronInstall: args.has('--skip-electron-install'),
    help: args.has('--help') || args.has('-h'),
  };
}

export function resolveDistScript(buildFlags) {
  if (buildFlags?.dirOnly) return 'dist:dir';
  if (buildFlags?.nsisOnly) return 'dist:nsis';
  if (buildFlags?.portableOnly) return 'dist:portable';
  return 'dist:win';
}

export function assertPackagingNeverPublishes(electronPkg, distScript) {
  const scriptCmd = electronPkg?.scripts?.[distScript];
  if (typeof scriptCmd !== 'string' || !scriptCmd.includes('electron-builder')) {
    throw new Error(`Missing electron-builder script "${distScript}" in electron/package.json.`);
  }
  if (!/--publish(?:=|\s+)never\b/.test(scriptCmd)) {
    throw new Error(
      `Electron script "${distScript}" must specify "--publish never" to prevent implicit CI publishing.`
    );
  }
  return scriptCmd;
}

const flags = parseBuildArgs();

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint && flags.help) {
  console.log(`
Jarvis Windows .EXE Build Script

Usage:
  node scripts/build-electron.mjs [options]

Options:
  --nsis               Build NSIS installer (.exe) only
  --portable           Build portable executable (.exe) only
  --dir                Build unpacked app directory only
  --prepare-only       Build web + server bundles, validate, and stage server-runtime
  --skip-root-install  Skip npm install in repo root
  --skip-build         Reuse existing dist/ and dist-server/
  --skip-install       Skip npm install in electron/ and server-runtime/
`);
  process.exit(0);
}

const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

function runStep(label, command, commandArgs, cwd = ROOT_DIR) {
  console.log(`\n==> ${label}`);
  const result = spawnSync(command, commandArgs, {
    cwd,
    stdio: 'inherit',
    shell: isWin && command.endsWith('.cmd'),
  });
  if (result.error) {
    throw new Error(`${label} failed to spawn: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${label} exited with code ${result.status}`);
  }
}

function createPngInIco(pngPath, icoPath) {
  const pngBuffer = fs.readFileSync(pngPath);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Type: icon
  header.writeUInt16LE(1, 4); // Image count: 1

  const entry = Buffer.alloc(16);
  entry.writeUInt8(0, 0); // 0 = 256px (or PNG native size)
  entry.writeUInt8(0, 1);
  entry.writeUInt8(0, 2); // Color palette
  entry.writeUInt8(0, 3); // Reserved
  entry.writeUInt16LE(1, 4); // Color planes
  entry.writeUInt16LE(32, 6); // Bits per pixel
  entry.writeUInt32LE(pngBuffer.length, 8); // Image size in bytes
  entry.writeUInt32LE(6 + 16, 12); // Offset to image data

  fs.mkdirSync(path.dirname(icoPath), { recursive: true });
  fs.writeFileSync(icoPath, Buffer.concat([header, entry, pngBuffer]));
}

function ensureWindowsIcon() {
  if (fs.existsSync(ICON_ICO_PATH)) {
    const size = fs.statSync(ICON_ICO_PATH).size;
    console.log(`==> Windows icon verified: electron/assets/icon.ico (${(size / 1024).toFixed(1)} KB)`);
    return;
  }
  if (!fs.existsSync(ICON_PNG_PATH)) {
    throw new Error('Missing source icon public/pwa-512x512.png.');
  }
  console.log('==> Generating fallback electron/assets/icon.ico from public/pwa-512x512.png...');
  createPngInIco(ICON_PNG_PATH, ICON_ICO_PATH);
}

function assertCleanServerBundle() {
  const indexHtml = path.join(DIST_DIR, 'index.html');
  const serverMjs = path.join(DIST_SERVER_DIR, 'server.mjs');
  if (!fs.existsSync(indexHtml)) {
    throw new Error(`Missing frontend build output: ${indexHtml}`);
  }
  if (!fs.existsSync(serverMjs)) {
    throw new Error(`Missing server bundle output: ${serverMjs}`);
  }
  const serverCode = fs.readFileSync(serverMjs, 'utf-8');
  if (/^\s*import\s+.*['"]vite['"]/m.test(serverCode)) {
    throw new Error(
      'dist-server/server.mjs contains a static top-level "vite" import! ' +
        'Keep Vite dynamically imported inside `if (!isProduction)` so the desktop .exe can run without Vite.'
    );
  }
  const sizeKb = (fs.statSync(serverMjs).size / 1024).toFixed(1);

  // Verify every external package import in dist-server/server.mjs is either a Node built-in
  // or staged inside RUNTIME_DEPENDENCY_NAMES (with vite allowed only behind dynamic import).
  const allowedExternal = new Set(RUNTIME_DEPENDENCY_NAMES);
  const externalImports = new Set();
  const importRegex = /(?:from\s+|import\s*\()\s*['"]([^'"./][^'"]*)['"]/g;
  let match;
  while ((match = importRegex.exec(serverCode)) !== null) {
    const specifier = match[1];
    if (specifier.startsWith('node:') || specifier === 'vite') continue;
    const pkgName = specifier.startsWith('@')
      ? specifier.split('/').slice(0, 2).join('/')
      : specifier.split('/')[0];
    externalImports.add(pkgName);
  }
  const missingFromStage = [...externalImports].filter((pkg) => !allowedExternal.has(pkg));
  if (missingFromStage.length > 0) {
    throw new Error(
      `dist-server/server.mjs imports un-staged package(s): ${missingFromStage.join(', ')}. ` +
        'Add them to RUNTIME_DEPENDENCY_NAMES in scripts/build-electron.mjs.'
    );
  }

  const buildMetaFile = path.join(ROOT_DIR, 'src', 'shared', 'build-info.generated.ts');
  const electronBuildInfoFile = path.join(ELECTRON_DIR, 'build-info.json');
  if (fs.existsSync(buildMetaFile)) {
    const metaText = fs.readFileSync(buildMetaFile, 'utf-8');
    const idMatch = metaText.match(/buildId:\s*['"]([^'"]+)['"]/);
    const verMatch = metaText.match(/version:\s*['"]([^'"]+)['"]/);
    if (idMatch) {
      const expectedBuildId = idMatch[1];
      const expectedVer = verMatch?.[1] ?? null;
      if (!fs.existsSync(electronBuildInfoFile)) {
        throw new Error(
          `Build parity error: missing electron/build-info.json. Run "npm run build" cleanly.`
        );
      }
      const electronMeta = JSON.parse(fs.readFileSync(electronBuildInfoFile, 'utf-8'));
      if (electronMeta.buildId !== expectedBuildId || (expectedVer && electronMeta.version !== expectedVer)) {
        throw new Error(
          `Build parity error: electron/build-info.json (${electronMeta.version} / ${electronMeta.buildId}) does not match generated build-info (${expectedVer} / ${expectedBuildId}).`
        );
      }
      if (!serverCode.includes(expectedBuildId)) {
        throw new Error(
          `Build parity error: dist-server/server.mjs does not contain expected buildId "${expectedBuildId}". Run "npm run build" cleanly.`
        );
      }
      const distAssetsDir = path.join(DIST_DIR, 'assets');
      if (fs.existsSync(distAssetsDir)) {
        const jsFiles = fs.readdirSync(distAssetsDir).filter((f) => f.endsWith('.js'));
        const foundInFrontend = jsFiles.some((file) =>
          fs.readFileSync(path.join(distAssetsDir, file), 'utf-8').includes(expectedBuildId)
        );
        if (!foundInFrontend) {
          throw new Error(
            `Build parity error: dist/assets does not contain expected buildId "${expectedBuildId}". Frontend and backend bundles are out of sync; run "npm run build".`
          );
        }
      }
    }
  }

  console.log(
    `==> Verified dist/index.html and dist-server/server.mjs (${sizeKb} KB, ${externalImports.size} staged runtime pkg(s))`
  );
}

function assertElectronSourceFiles() {
  const requiredFiles = [
    'main.cjs',
    'preload.cjs',
    'audio-mixer.cjs',
    'backend-manager.cjs',
    'browser-manager.cjs',
    'browser-automation.cjs',
    'desktop-automation.cjs',
    'ipc-handlers.cjs',
    'ollama-runtime.cjs',
    'screen-recorder.cjs',
    'security.cjs',
    'updater.cjs',
    'window-state.cjs',
    'loading.html',
    'loading.js',
    'error.html',
    'error.js',
    'build-info.json',
    'electron-builder.yml',
    'package.json',
  ];
  for (const rel of requiredFiles) {
    const target = path.join(ELECTRON_DIR, rel);
    if (!fs.existsSync(target)) {
      throw new Error(`Missing required Electron packaging file: electron/${rel}`);
    }
  }
  const preloadCode = fs.readFileSync(path.join(ELECTRON_DIR, 'preload.cjs'), 'utf-8');
  if (/require\(['"](node:)?(fs|child_process|os|net|http|https)['"]\)/.test(preloadCode)) {
    throw new Error('electron/preload.cjs must remain sandbox-safe without direct Node system module requires.');
  }
  console.log(`==> Verified ${requiredFiles.length} Electron main, preload, security, and UI files`);
}

function stageServerRuntime(rootPkg, targetVersion) {
  console.log('\n==> Staging lightweight production server runtime...');
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const deps = {};
  for (const name of RUNTIME_DEPENDENCY_NAMES) {
    const version = rootPkg.dependencies?.[name];
    if (!version) {
      throw new Error(`Required server dependency "${name}" not found in root package.json.`);
    }
    deps[name] = version;
  }
  const runtimePkgPath = path.join(RUNTIME_DIR, 'package.json');
  const runtimePkg = {
    name: 'jarvis-server-runtime',
    private: true,
    version: targetVersion,
    type: 'module',
    dependencies: deps,
  };
  fs.writeFileSync(runtimePkgPath, `${JSON.stringify(runtimePkg, null, 2)}\n`, 'utf-8');

  if (!flags.skipInstall) {
    const hasLockfile = fs.existsSync(path.join(RUNTIME_DIR, 'package-lock.json'));
    const installSubcmd = hasLockfile ? 'ci' : 'install';
    runStep(
      `Installing server runtime dependencies (npm ${installSubcmd} --omit=dev)`,
      npmCmd,
      [installSubcmd, '--omit=dev', '--no-audit', '--no-fund'],
      RUNTIME_DIR
    );
  } else {
    console.log('==> Skipping server-runtime npm install (--skip-install)');
  }

  for (const name of RUNTIME_DEPENDENCY_NAMES) {
    const modPath = path.join(RUNTIME_DIR, 'node_modules', ...name.split('/'));
    if (!fs.existsSync(modPath)) {
      throw new Error(
        `Staged server runtime dependency missing: electron/server-runtime/node_modules/${name}`
      );
    }
  }
  console.log(`==> Verified all ${RUNTIME_DEPENDENCY_NAMES.length} staged server runtime packages`);
}

function assertVersionParity(rootPkg) {
  const electronPkgPath = path.join(ELECTRON_DIR, 'package.json');
  const electronPkg = JSON.parse(fs.readFileSync(electronPkgPath, 'utf-8'));
  const rootVer = String(rootPkg.version || '').trim();
  const electronVer = String(electronPkg.version || '').trim();

  if (!rootVer || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(rootVer)) {
    throw new Error(`Root package.json version "${rootVer}" is not valid Semantic Versioning.`);
  }

  if (rootVer !== electronVer) {
    throw new Error(
      `Version mismatch between package.json (${rootVer}) and electron/package.json (${electronVer}). ` +
        'Version updates must be deliberate and committed in both files before building.'
    );
  }

  const releaseTag = process.env.GITHUB_REF_NAME || process.env.JARVIS_RELEASE_TAG;
  if (releaseTag && releaseTag.startsWith('v')) {
    const tagVer = releaseTag.replace(/^v/, '');
    if (tagVer !== rootVer) {
      throw new Error(
        `Git release tag (${releaseTag}) does not match package.json version (${rootVer}).`
      );
    }
  }

  console.log(`==> Verified version parity: ${rootVer} (package.json == electron/package.json)`);
  return rootVer;
}

function writeChecksumsAndReport(targetVersion) {
  if (!fs.existsSync(INSTALLER_DIR)) {
    throw new Error(`Expected installer output directory not found: ${INSTALLER_DIR}`);
  }
  const files = fs
    .readdirSync(INSTALLER_DIR)
    .filter((file) => file.endsWith('.exe'))
    .sort();

  if (flags.dirOnly) {
    console.log(`\n==> Unpacked Windows app ready in: ${path.relative(ROOT_DIR, path.join(INSTALLER_DIR, 'win-unpacked'))}`);
    return;
  }

  if (files.length === 0) {
    throw new Error(`No .exe installers were produced in ${INSTALLER_DIR}`);
  }

  const expectedSetup = `Jarvis-Setup-${targetVersion}-x64.exe`;
  const expectedPortable = `Jarvis-Portable-${targetVersion}-x64.exe`;

  if (!flags.portableOnly && !files.includes(expectedSetup)) {
    throw new Error(`Expected NSIS installer electron/dist-installer/${expectedSetup} was not generated.`);
  }
  if (!flags.nsisOnly && !files.includes(expectedPortable)) {
    throw new Error(`Expected Portable executable electron/dist-installer/${expectedPortable} was not generated.`);
  }

  const checksumLines = [];
  console.log('\n================================================');
  console.log('  Jarvis Windows .EXE Artifacts Ready');
  console.log('================================================');
  for (const file of files) {
    const fullPath = path.join(INSTALLER_DIR, file);
    const buffer = fs.readFileSync(fullPath);
    if (buffer.length < 1024 * 1024) {
      throw new Error(`Generated binary ${file} is unexpectedly small (${buffer.length} bytes).`);
    }
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const sizeMb = (buffer.length / (1024 * 1024)).toFixed(2);
    checksumLines.push(`${sha256}  ${file}`);
    console.log(`  - electron/dist-installer/${file} (${sizeMb} MB)`);
    console.log(`    SHA-256: ${sha256}`);
  }

  const checksumPath = path.join(INSTALLER_DIR, 'SHA256SUMS.txt');
  fs.writeFileSync(checksumPath, `${checksumLines.join('\n')}\n`, 'utf-8');
  console.log(`  - electron/dist-installer/SHA256SUMS.txt`);
  console.log('================================================\n');
}

function main() {
  const majorNode = Number(process.versions.node.split('.')[0]);
  if (Number.isNaN(majorNode) || majorNode < 22) {
    throw new Error(
      `Node.js 22 LTS or newer is required for Jarvis (built-in node:sqlite). Detected ${process.versions.node}.`
    );
  }

  // Prevent electron-builder from treating empty string secrets as invalid certificate paths
  if (!process.env.CSC_LINK || !process.env.CSC_LINK.trim()) {
    delete process.env.CSC_LINK;
  }
  if (!process.env.CSC_KEY_PASSWORD || !process.env.CSC_KEY_PASSWORD.trim()) {
    delete process.env.CSC_KEY_PASSWORD;
  }

  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));

  console.log('================================================');
  console.log('  Jarvis — Automated Windows .EXE Builder');
  console.log('================================================');

  if (!flags.skipRootInstall && !flags.skipBuild && !flags.skipInstall) {
    runStep('Installing root dependencies', npmCmd, ['install', '--no-audit', '--no-fund'], ROOT_DIR);
  }

  if (!flags.skipBuild) {
    runStep('Building frontend (Vite) and local server (esbuild)', npmCmd, ['run', 'build'], ROOT_DIR);
  } else {
    console.log('\n==> Skipping npm run build (--skip-build)');
  }

  assertCleanServerBundle();
  assertElectronSourceFiles();
  ensureWindowsIcon();
  const targetVersion = assertVersionParity(rootPkg);
  stageServerRuntime(rootPkg, targetVersion);

  if (flags.prepareOnly) {
    console.log('\n==> Prepare-only complete. Run without --prepare-only to generate the Windows .exe.');
    return;
  }

  if (!flags.skipInstall && !flags.skipElectronInstall) {
    runStep('Installing Electron builder dependencies', npmCmd, ['install', '--no-audit', '--no-fund'], ELECTRON_DIR);
  } else {
    console.log('==> Skipping electron/ npm install');
  }

  const electronPkg = JSON.parse(
    fs.readFileSync(path.join(ELECTRON_DIR, 'package.json'), 'utf-8')
  );
  const distScript = resolveDistScript(flags);
  assertPackagingNeverPublishes(electronPkg, distScript);

  runStep(
    `Packaging Windows target (${distScript}, --publish never)`,
    npmCmd,
    ['run', distScript],
    ELECTRON_DIR
  );
  writeChecksumsAndReport(targetVersion);
}

if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(`\n[ERROR] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
