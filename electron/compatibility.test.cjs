const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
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

test('phase8: manifests and all 3 lockfile headers match root version and bump-version preserves strict sync', async () => {
  const bumpMod = await import(pathToFileURL(path.join(ROOT_DIR, 'scripts', 'bump-version.mjs')).href);
  const rootPkgVersion = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version;

  // Real repository must pass strict sync validation across all manifests and lockfiles
  const realSync = bumpMod.validateVersionSync(ROOT_DIR);
  assert.equal(realSync.version, rootPkgVersion);
  assert.equal(realSync.manifests.length, 3);
  assert.equal(realSync.lockfiles.length, 3);

  const createFixture = (overrides = {}) => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-p8-bump-'));
    fs.mkdirSync(path.join(tmpRepo, 'electron', 'server-runtime'), { recursive: true });
    fs.mkdirSync(path.join(tmpRepo, 'src', 'shared'), { recursive: true });
    const manifests = {
      'package.json': {
        name: 'jarvis-desktop',
        version: overrides.rootVer ?? '1.3.0',
        dependencies: { express: '^5.1.0', dotenv: '^17.0.0' },
        devDependencies: { vite: '^8.0.0' },
      },
      [path.join('electron', 'package.json')]: {
        name: 'jarvis-desktop',
        version: overrides.electronVer ?? '1.3.0',
        dependencies: { 'electron-updater': '^6.8.0' },
      },
      [path.join('electron', 'server-runtime', 'package.json')]: {
        name: 'jarvis-server-runtime',
        version: overrides.runtimeVer ?? '1.3.0',
        dependencies: { express: '^5.1.0', dotenv: '^17.0.0' },
      },
    };
    for (const [rel, obj] of Object.entries(manifests)) {
      fs.writeFileSync(path.join(tmpRepo, rel), `${JSON.stringify(obj, null, 2)}\n`);
    }
    const lockDefs = [
      ['package-lock.json', 'jarvis-desktop', 'express', '5.1.0', 'sha512-rootdep==', overrides.rootLockVer, overrides.rootLockPkgVer],
      [path.join('electron', 'package-lock.json'), 'jarvis-desktop', 'electron-updater', '6.8.0', 'sha512-elecdep==', overrides.electronLockVer, overrides.electronLockPkgVer],
      [path.join('electron', 'server-runtime', 'package-lock.json'), 'jarvis-server-runtime', 'express', '5.1.0', 'sha512-rtdep==', overrides.runtimeLockVer, overrides.runtimeLockPkgVer],
    ];
    for (const [rel, name, dep, depVer, integrity, topVer, pkgVer] of lockDefs) {
      const lockObj = {
        name,
        version: topVer ?? '1.3.0',
        lockfileVersion: 3,
        packages: {
          '': {
            name,
            version: pkgVer ?? '1.3.0',
            dependencies: { [dep]: `^${depVer}` },
          },
          [`node_modules/${dep}`]: {
            version: depVer,
            resolved: `https://registry.npmjs.org/${dep}/-/${dep}-${depVer}.tgz`,
            integrity,
          },
        },
      };
      if (overrides.corruptLock === rel) {
        delete lockObj.packages[''];
      }
      fs.writeFileSync(path.join(tmpRepo, rel), `${JSON.stringify(lockObj, null, 2)}\n`);
    }
    fs.writeFileSync(path.join(tmpRepo, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n### Fixed\n- Test.\n');
    return tmpRepo;
  };

  // 1. --dry-run must NOT modify any file
  const dryRepo = createFixture();
  try {
    const beforeSnapshot = {};
    for (const rel of [...bumpMod.VERSIONED_MANIFEST_PATHS, ...bumpMod.VERSIONED_LOCKFILE_PATHS, 'CHANGELOG.md']) {
      beforeSnapshot[rel] = fs.readFileSync(path.join(dryRepo, rel), 'utf8');
    }
    const dryRes = bumpMod.runBumpVersion(['patch', '--dry-run'], {
      rootDir: dryRepo,
      gitTags: ['1.3.0'],
      releaseDate: '2026-12-26',
    });
    assert.equal(dryRes.dryRun, true);
    assert.equal(dryRes.nextVersion, '1.3.1');
    for (const [rel, raw] of Object.entries(beforeSnapshot)) {
      assert.equal(fs.readFileSync(path.join(dryRepo, rel), 'utf8'), raw, `--dry-run must not mutate ${rel}`);
    }
    assert.equal(fs.existsSync(path.join(dryRepo, 'electron', 'build-info.json')), false);
  } finally {
    fs.rmSync(dryRepo, { recursive: true, force: true });
  }

  // 2. Real bump updates ALL 3 manifests + ALL 3 lockfiles (top-level & packages[""]) without changing dependencies/integrity
  const syncRepo = createFixture();
  try {
    const beforeLocks = {};
    for (const rel of bumpMod.VERSIONED_LOCKFILE_PATHS) {
      beforeLocks[rel] = JSON.parse(fs.readFileSync(path.join(syncRepo, rel), 'utf8'));
    }
    const beforeManifests = {};
    for (const rel of bumpMod.VERSIONED_MANIFEST_PATHS) {
      beforeManifests[rel] = JSON.parse(fs.readFileSync(path.join(syncRepo, rel), 'utf8'));
    }
    bumpMod.runBumpVersion(['patch'], { rootDir: syncRepo, gitTags: ['1.3.0'], releaseDate: '2026-12-26' });

    for (const rel of bumpMod.VERSIONED_MANIFEST_PATHS) {
      const updated = JSON.parse(fs.readFileSync(path.join(syncRepo, rel), 'utf8'));
      assert.equal(updated.version, '1.3.1', `${rel} must bump to 1.3.1`);
      assert.deepEqual(updated.dependencies, beforeManifests[rel].dependencies);
      assert.deepEqual(updated.devDependencies, beforeManifests[rel].devDependencies);
    }
    for (const rel of bumpMod.VERSIONED_LOCKFILE_PATHS) {
      const updated = JSON.parse(fs.readFileSync(path.join(syncRepo, rel), 'utf8'));
      assert.equal(updated.version, '1.3.1', `${rel} top-level version must bump to 1.3.1`);
      assert.equal(updated.packages[''].version, '1.3.1', `${rel} packages[""].version must bump to 1.3.1`);
      // Dependencies, resolved URLs, and integrity hashes must stay identical
      const beforePkgs = structuredClone(beforeLocks[rel].packages);
      const afterPkgs = structuredClone(updated.packages);
      delete beforePkgs[''].version;
      delete afterPkgs[''].version;
      assert.deepEqual(afterPkgs, beforePkgs, `${rel} packages/dependencies/integrity must remain untouched`);
    }
  } finally {
    fs.rmSync(syncRepo, { recursive: true, force: true });
  }

  // 3. Rejects any initially inconsistent manifest or lockfile BEFORE writing anything
  const badCases = [
    { label: 'server-runtime manifest drift', opts: { runtimeVer: '1.2.0' }, regex: /server-runtime[\\/]package\.json\.version/i },
    { label: 'root lockfile top-level drift', opts: { rootLockVer: '1.0.0' }, regex: /package-lock\.json\.version/i },
    { label: 'electron lockfile packages[""] drift', opts: { electronLockPkgVer: '1.0.0' }, regex: /electron[\\/]package-lock\.json\.packages\[""\]\.version/i },
    { label: 'server-runtime lockfile top-level drift', opts: { runtimeLockVer: '1.0.0' }, regex: /server-runtime[\\/]package-lock\.json\.version/i },
    { label: 'missing packages[""] entry', opts: { corruptLock: 'package-lock.json' }, regex: /missing packages\[""\]/i },
  ];
  for (const tc of badCases) {
    const badRepo = createFixture(tc.opts);
    try {
      const rootBefore = fs.readFileSync(path.join(badRepo, 'package.json'), 'utf8');
      const elecBefore = fs.readFileSync(path.join(badRepo, 'electron', 'package.json'), 'utf8');
      assert.throws(
        () => bumpMod.runBumpVersion(['patch'], { rootDir: badRepo, gitTags: ['1.3.0'] }),
        tc.regex,
        `Expected rejection for: ${tc.label}`
      );
      assert.equal(fs.readFileSync(path.join(badRepo, 'package.json'), 'utf8'), rootBefore);
      assert.equal(fs.readFileSync(path.join(badRepo, 'electron', 'package.json'), 'utf8'), elecBefore);
    } finally {
      fs.rmSync(badRepo, { recursive: true, force: true });
    }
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
  let unownedSpawnCalls = 0;
  const manager = new OllamaRuntimeManager({
    endpoint: 'http://127.0.0.1:11434',
    probeImpl: async () =>
      ollamaOnline
        ? { ok: true, responding: true, version: '0.6.0', models: [{ name: 'qwen4:latest' }] }
        : { ok: false, responding: false, error: 'ECONNREFUSED' },
    findExecutableImpl: async () => null,
    spawnImpl: () => {
      unownedSpawnCalls += 1;
      throw new Error('Must not spawn when Ollama executable is missing');
    },
  });

  // Initially absent/offline — fails gracefully without crashing, spawning, or downloading models
  const first = await manager.ensureRunning();
  assert.equal(first.ok, false);
  assert.equal(unownedSpawnCalls, 0);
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

  // Also verify recovery when binary exists, local startup fails (startup_failed), and external service comes online later
  let failedOnline = false;
  const observedStatuses = [];
  const fakeBinary = '/mock/ollama';
  const failRecoverManager = new OllamaRuntimeManager({
    endpoint: 'http://127.0.0.1:11434',
    pollIntervalMs: 5,
    startupTimeoutMs: 100,
    fsImpl: {
      statSync: (p) => {
        if (p === fakeBinary) return { isFile: () => true };
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        throw err;
      },
    },
    findExecutableImpl: async () => fakeBinary,
    probeImpl: async () =>
      failedOnline
        ? { ok: true, responding: true, version: '0.6.0', models: [{ name: 'qwen4:latest' }] }
        : { ok: false, responding: false, error: 'ECONNREFUSED' },
    spawnImpl: () => {
      const child = new EventEmitter();
      child.pid = 41234;
      child.exitCode = null;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      process.nextTick(() => {
        child.exitCode = 1;
        child.emit('exit', 1, null);
      });
      return child;
    },
  });
  failRecoverManager.on('state-changed', (s) => observedStatuses.push(s.status));

  const failedStart = await failRecoverManager.ensureRunning();
  assert.equal(failedStart.ok, false);
  assert.ok(observedStatuses.includes('starting'));
  assert.equal(failRecoverManager.getState().status, 'startup_failed');

  failedOnline = true;
  const recovered = await failRecoverManager.ensureRunning();
  assert.equal(recovered.ok, true);
  assert.equal(recovered.reused, true);
  assert.equal(recovered.ownership, 'external');
  assert.equal(failRecoverManager.getState().status, 'ready');

  await failRecoverManager.dispose();

  // Verify OpenRouter, NVIDIA, and Gemini provider modules do not import/depend on Ollama
  const providersDir = path.join(ROOT_DIR, 'server', 'ai-providers');
  for (const file of fs.readdirSync(providersDir)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts') || file === 'registry.ts') continue;
    const content = fs.readFileSync(path.join(providersDir, file), 'utf8');
    assert.doesNotMatch(content, /ollama|11434/i, `${file} must not depend on Ollama`);
  }
});
