const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..');
const ELECTRON_DIR = __dirname;

const { findFreePort, resolveDesktopStorage } = require('./backend-manager.cjs');
const { OllamaRuntimeManager } = require('./ollama-runtime.cjs');

test('phase8: findFreePort skips occupied ports, falls back to ephemeral port 0, and fails cleanly on invalid bind', async () => {
  // 1. Occupy a loopback port and verify findFreePort picks a different free port
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const occupiedPort = blocker.address().port;
  try {
    const chosen = await findFreePort(occupiedPort, '127.0.0.1', 10);
    assert.ok(Number.isInteger(chosen) && chosen > 0 && chosen <= 65535);
    assert.notEqual(chosen, occupiedPort);
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }

  // 2. Range beyond 65535 must NOT recurse infinitely — must fall back to ephemeral port 0
  const fallbackPort = await findFreePort(65536, '127.0.0.1', 5);
  assert.ok(Number.isInteger(fallbackPort) && fallbackPort > 0 && fallbackPort <= 65535);

  // 3. Unbindable address rejects cleanly with diagnostic error instead of hanging/crashing
  await assert.rejects(
    () => findFreePort(49000, '203.0.113.1', 2),
    /Unable to bind local loopback port/i
  );
});

test('phase8: resolveDesktopStorage preserves NSIS, legacy OpenJarvis, Portable writable, and Portable read-only fallback', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-storage-p8-'));
  try {
    const appDataDir = path.join(tmpRoot, 'AppData');
    const userDataDir = path.join(appDataDir, 'Jarvis');
    const legacyDir = path.join(appDataDir, 'OpenJarvis', 'data');
    const portableDir = path.join(tmpRoot, 'PortableApp');

    // Legacy OpenJarvis data reused when Jarvis/data does not exist
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyResolved = resolveDesktopStorage({
      isPackaged: true,
      appDataDir,
      userDataDir,
    });
    assert.equal(legacyResolved.installMode, 'installed');
    assert.equal(legacyResolved.dataDir, legacyDir);
    assert.equal(legacyResolved.portableFallback, false);

    // New Jarvis/data takes precedence once created
    const newDataDir = path.join(userDataDir, 'data');
    fs.mkdirSync(newDataDir, { recursive: true });
    const installedResolved = resolveDesktopStorage({
      isPackaged: true,
      appDataDir,
      userDataDir,
    });
    assert.equal(installedResolved.dataDir, newDataDir);
    assert.equal(installedResolved.windowStatePath, path.join(userDataDir, 'window-state.json'));

    // Portable writable binds to Jarvis-Data next to executable
    const portableOk = resolveDesktopStorage({
      isPackaged: true,
      appDataDir,
      userDataDir,
      portableExecutableDir: portableDir,
      canWriteDir: () => true,
    });
    assert.equal(portableOk.installMode, 'portable');
    assert.equal(portableOk.dataDir, path.join(portableDir, 'Jarvis-Data'));
    assert.equal(portableOk.windowStatePath, path.join(portableDir, 'Jarvis-Data', 'window-state.json'));
    assert.equal(portableOk.portableFallback, false);

    // Portable read-only falls back safely to AppData/Jarvis/data
    const portableFallback = resolveDesktopStorage({
      isPackaged: true,
      appDataDir,
      userDataDir,
      portableExecutableDir: portableDir,
      canWriteDir: () => false,
    });
    assert.equal(portableFallback.installMode, 'portable');
    assert.equal(portableFallback.dataDir, newDataDir);
    assert.equal(portableFallback.portableFallback, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('phase8: manifests and all 3 lockfile headers match version 1.3.0 and bump-version preserves lockfile sync', async () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const electronPkg = JSON.parse(fs.readFileSync(path.join(ELECTRON_DIR, 'package.json'), 'utf8'));
  const runtimePkg = JSON.parse(fs.readFileSync(path.join(ELECTRON_DIR, 'server-runtime', 'package.json'), 'utf8'));

  assert.equal(rootPkg.version, electronPkg.version);
  assert.equal(rootPkg.version, runtimePkg.version);

  for (const relLock of [
    'package-lock.json',
    path.join('electron', 'package-lock.json'),
    path.join('electron', 'server-runtime', 'package-lock.json'),
  ]) {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, relLock), 'utf8'));
    assert.equal(lock.version, rootPkg.version, `${relLock} top-level version must match package.json`);
    assert.equal(lock.packages?.['']?.version, rootPkg.version, `${relLock} packages[""].version must match package.json`);
  }

  // Verify bump-version updates lockfile header versions in an isolated temp repo
  const bumpMod = await import(pathToFileURL(path.join(ROOT_DIR, 'scripts', 'bump-version.mjs')).href);
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-p8-bump-'));
  try {
    fs.mkdirSync(path.join(tmpRepo, 'electron', 'server-runtime'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, 'package.json'), JSON.stringify({ name: 'jarvis', version: '1.3.0' }, null, 2));
    fs.writeFileSync(path.join(tmpRepo, 'electron', 'package.json'), JSON.stringify({ name: 'jarvis', version: '1.3.0' }, null, 2));
    fs.writeFileSync(path.join(tmpRepo, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n### Fixed\n- Test.\n');
    for (const relLock of [
      'package-lock.json',
      path.join('electron', 'package-lock.json'),
      path.join('electron', 'server-runtime', 'package-lock.json'),
    ]) {
      fs.writeFileSync(
        path.join(tmpRepo, relLock),
        JSON.stringify({ name: 'jarvis', version: '1.3.0', lockfileVersion: 3, packages: { '': { version: '1.3.0' } } }, null, 2)
      );
    }
    bumpMod.runBumpVersion(['patch'], { rootDir: tmpRepo, gitTags: ['1.3.0'], releaseDate: '2026-12-26' });
    for (const relLock of [
      'package-lock.json',
      path.join('electron', 'package-lock.json'),
      path.join('electron', 'server-runtime', 'package-lock.json'),
    ]) {
      const updated = JSON.parse(fs.readFileSync(path.join(tmpRepo, relLock), 'utf8'));
      assert.equal(updated.version, '1.3.1');
      assert.equal(updated.packages[''].version, '1.3.1');
    }
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('phase8: electron-builder.yml matches Windows x64 policy, safe defaults, and build-electron.mjs checks', () => {
  const yml = fs.readFileSync(path.join(ELECTRON_DIR, 'electron-builder.yml'), 'utf8');
  const buildScript = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'build-electron.mjs'), 'utf8');

  assert.match(yml, /requestedExecutionLevel:\s*asInvoker/);
  assert.match(yml, /perMachine:\s*false/);
  assert.match(yml, /deleteAppDataOnUninstall:\s*false/);
  assert.match(yml, /artifactName:\s*\$\{productName\}-Setup-\$\{version\}-\$\{arch\}\.\$\{ext\}/);
  assert.match(yml, /artifactName:\s*\$\{productName\}-Portable-\$\{version\}-\$\{arch\}\.\$\{ext\}/);
  // Only x64 targets configured (do not silently claim ARM64 or ia32)
  assert.doesNotMatch(yml, /-\s*(arm64|ia32)\b/);

  // Every file listed in electron-builder.yml files: section must exist and be checked by build-electron.mjs
  const filesSection = yml.slice(yml.indexOf('files:'), yml.indexOf('publish:'));
  const entries = [...filesSection.matchAll(/^\s*-\s*([^\s#]+)/gm)].map((m) => m[1]);
  assert.ok(entries.length >= 15);
  for (const entry of entries) {
    assert.equal(fs.existsSync(path.join(ELECTRON_DIR, entry)), true, `Missing packaged file: electron/${entry}`);
    assert.equal(buildScript.includes(`'${entry}'`), true, `build-electron.mjs must verify electron/${entry}`);
  }
});

test('phase8: Ollama runtime recovers when service becomes available later and cloud adapters stay independent', async () => {
  let ollamaOnline = false;
  const manager = new OllamaRuntimeManager({
    endpoint: 'http://127.0.0.1:11434',
    probeImpl: async () =>
      ollamaOnline
        ? { ok: true, responding: true, version: '0.6.0', models: [{ name: 'qwen4:latest' }] }
        : { ok: false, responding: false, error: 'ECONNREFUSED' },
    findBinaryImpl: () => null,
  });

  // Initially absent/offline — fails gracefully without crashing or downloading models
  const first = await manager.ensureRunning();
  assert.equal(first.ok, false);
  assert.equal(manager.getState().status, 'not_installed');

  // Later Ollama becomes available externally — ensureRunning recovers seamlessly
  ollamaOnline = true;
  const second = await manager.ensureRunning();
  assert.equal(second.ok, true);
  assert.equal(second.reused, true);
  assert.equal(second.ownership, 'external');
  assert.equal(manager.getState().status, 'ready');
  assert.equal(manager.getState().models.length, 1);

  await manager.dispose();

  // Verify OpenRouter, NVIDIA, and Gemini provider modules do not import/depend on Ollama
  const providersDir = path.join(ROOT_DIR, 'server', 'ai-providers');
  for (const file of fs.readdirSync(providersDir)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts') || file === 'registry.ts') continue;
    const content = fs.readFileSync(path.join(providersDir, file), 'utf8');
    assert.doesNotMatch(content, /ollama|11434/i, `${file} must not depend on Ollama`);
  }
});
