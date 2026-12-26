const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { pathToFileURL } = require('node:url');

const {
  isAllowedLocalUrl,
  isAllowedElectronPageUrl,
  isAllowedExternalUrl,
  configureSessionSecurity,
  attachNavigationGuards,
} = require('./security.cjs');
const {
  DEFAULT_WINDOW_STATE,
  sanitizeWindowState,
  loadWindowState,
  saveWindowState,
} = require('./window-state.cjs');
const {
  validateNotifyPayload,
  validateWindowAction,
  createIpcHandlers,
} = require('./ipc-handlers.cjs');
const {
  BackendManager,
  resolveProductionPaths,
  assertProductionResources,
  resolveDesktopStorage,
} = require('./backend-manager.cjs');
const {
  validateAudioFlow,
  validateVolumePct,
  validateBooleanFlag,
  validateAudioDeviceId,
  validateAudioSessionId,
  AudioMixerManager,
} = require('./audio-mixer.cjs');
const crypto = require('node:crypto');

const ELECTRON_DIR = __dirname;
const ROOT_DIR = path.resolve(__dirname, '..');

test('security: strict origin, electron page, and external protocol checks', () => {
  const localOrigin = 'http://127.0.0.1:4321';

  assert.equal(isAllowedLocalUrl('http://127.0.0.1:4321/', localOrigin), true);
  assert.equal(isAllowedLocalUrl('http://127.0.0.1:4321/api/state?view=hud', localOrigin), true);

  // Reject origin/port/scheme spoofing
  assert.equal(isAllowedLocalUrl('http://127.0.0.1:43210/', localOrigin), false);
  assert.equal(isAllowedLocalUrl('http://127.0.0.1:4321.evil.com/', localOrigin), false);
  assert.equal(isAllowedLocalUrl('https://127.0.0.1:4321/', localOrigin), false);
  assert.equal(isAllowedLocalUrl('http://localhost:4321/', localOrigin), false);
  assert.equal(isAllowedLocalUrl('file:///etc/passwd', localOrigin), false);

  // Allow only bundled splash and error HTML pages
  const loadingUrl = pathToFileURL(path.join(ELECTRON_DIR, 'loading.html')).href;
  const errorUrl = pathToFileURL(path.join(ELECTRON_DIR, 'error.html')).href;
  const outsideUrl = pathToFileURL(path.join(ROOT_DIR, 'index.html')).href;
  assert.equal(isAllowedElectronPageUrl(loadingUrl, ELECTRON_DIR), true);
  assert.equal(isAllowedElectronPageUrl(`${errorUrl}?reason=crash`, ELECTRON_DIR), true);
  assert.equal(isAllowedElectronPageUrl(outsideUrl, ELECTRON_DIR), false);

  // External links only accept http/https/mailto
  assert.equal(isAllowedExternalUrl('https://example.com/docs'), true);
  assert.equal(isAllowedExternalUrl('mailto:support@example.com'), true);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalUrl('file:///C:/Windows/System32/cmd.exe'), false);
  assert.equal(isAllowedExternalUrl('data:text/html,<h1>x</h1>'), false);
});

test('security: session permission handler and navigation guards block unsafe actions', () => {
  const localOrigin = 'http://127.0.0.1:3456';
  let requestHandler = null;
  let checkHandler = null;
  const fakeSession = {
    setPermissionRequestHandler(fn) {
      requestHandler = fn;
    },
    setPermissionCheckHandler(fn) {
      checkHandler = fn;
    },
  };
  configureSessionSecurity(fakeSession, () => localOrigin);

  let granted = false;
  requestHandler({ getURL: () => localOrigin }, 'media', (res) => {
    granted = res;
  }, { requestingUrl: `${localOrigin}/hud` });
  assert.equal(granted, true);

  let deniedGeo = true;
  requestHandler({ getURL: () => localOrigin }, 'geolocation', (res) => {
    deniedGeo = res;
  }, { requestingUrl: `${localOrigin}/hud` });
  assert.equal(deniedGeo, false);

  let deniedOrigin = true;
  requestHandler({ getURL: () => 'https://evil.test' }, 'notifications', (res) => {
    deniedOrigin = res;
  }, { requestingUrl: 'https://evil.test' });
  assert.equal(deniedOrigin, false);

  assert.equal(checkHandler(null, 'notifications', localOrigin), true);
  assert.equal(checkHandler(null, 'notifications', 'https://evil.test'), false);

  // Navigation & webview blocking
  let windowOpenHandler = null;
  const listeners = new Map();
  const openedExternal = [];
  const fakeWin = {
    webContents: {
      setWindowOpenHandler(fn) {
        windowOpenHandler = fn;
      },
      on(event, fn) {
        listeners.set(event, fn);
      },
    },
  };
  attachNavigationGuards(fakeWin, {
    getLocalOrigin: () => localOrigin,
    electronDir: ELECTRON_DIR,
    openExternal: async (url) => {
      openedExternal.push(url);
    },
  });

  assert.deepEqual(windowOpenHandler({ url: 'https://docs.example.com' }), { action: 'deny' });
  assert.deepEqual(windowOpenHandler({ url: 'file:///C:/secret.txt' }), { action: 'deny' });
  assert.deepEqual(openedExternal, ['https://docs.example.com']);

  let navPrevented = false;
  listeners.get('will-navigate')({ preventDefault: () => { navPrevented = true; } }, 'https://evil.com');
  assert.equal(navPrevented, true);

  let localNavPrevented = false;
  listeners.get('will-navigate')(
    { preventDefault: () => { localNavPrevented = true; } },
    `${localOrigin}/memory`
  );
  assert.equal(localNavPrevented, false);

  let webviewPrevented = false;
  listeners.get('will-attach-webview')({ preventDefault: () => { webviewPrevented = true; } });
  assert.equal(webviewPrevented, true);
});

test('preload: sandbox-safe contextBridge validation rejects invalid inputs', async () => {
  const preloadCode = fs.readFileSync(path.join(ELECTRON_DIR, 'preload.cjs'), 'utf-8');
  assert.equal(/require\(['"](node:)?(fs|child_process|os|net|http|https)['"]\)/.test(preloadCode), false);

  const exposed = {};
  const invoked = [];
  const mockElectron = {
    contextBridge: {
      exposeInMainWorld(key, api) {
        exposed[key] = api;
      },
    },
    ipcRenderer: {
      invoke(channel, arg) {
        invoked.push({ channel, arg });
        return Promise.resolve({ ok: true, shown: true });
      },
      on() {},
      removeListener() {},
    },
  };

  const sandbox = {
    require: (id) => {
      assert.equal(id, 'electron');
      return mockElectron;
    },
    process: { platform: 'win32' },
    module: { exports: {} },
  };
  vm.runInNewContext(preloadCode, sandbox);

  const api = exposed.jarvisDesktop;
  assert.ok(api);
  assert.equal(api.isDesktop, true);

  const badWindow = await api.windowControl('exec-shell');
  assert.equal(badWindow.ok, false);
  assert.equal(invoked.length, 0);

  const badNotify = await api.notify('not-an-object');
  assert.equal(badNotify.ok, false);
  assert.equal(invoked.length, 0);

  await api.windowControl('minimize');
  assert.deepEqual(invoked[0], { channel: 'jarvis:window-control', arg: 'minimize' });
});

test('ipc-handlers: rejects untrusted sender frames and validates notification/window payloads', async () => {
  assert.equal(validateWindowAction('minimize').valid, true);
  assert.equal(validateWindowAction('eval').valid, false);
  assert.equal(validateNotifyPayload({ title: '', body: 'ok' }).valid, false);
  assert.equal(validateNotifyPayload({ title: 'Alert\u0007', body: 'Ready' }).value.title, 'Alert');

  let maximized = false;
  let notified = [];
  const handlers = createIpcHandlers({
    electronDir: ELECTRON_DIR,
    getLocalOrigin: () => 'http://127.0.0.1:4100',
    getMainWindow: () => ({
      isDestroyed: () => false,
      isMaximized: () => maximized,
      isMinimized: () => false,
      isFocused: () => true,
      maximize: () => { maximized = true; },
      unmaximize: () => { maximized = false; },
      minimize: () => {},
      restore: () => {},
      close: () => {},
    }),
    getStartupSnapshot: () => ({ status: 'ready', detail: 'ok', error: null, url: 'http://127.0.0.1:4100', port: 4100, logs: [] }),
    getDataDir: () => path.join(os.tmpdir(), 'jarvis-test-data'),
    getInstallMode: () => 'portable',
    isDevMode: () => false,
    retryStartup: async () => ({ ok: true }),
    restartBackend: async () => ({ ok: true }),
    openPath: async () => '',
    showNotification: (payload) => {
      notified.push(payload);
      return true;
    },
    quitApp: async () => {},
  });

  await assert.rejects(
    handlers['jarvis:get-app-info']({ senderFrame: { url: 'https://malicious.example/' } }),
    /Unauthorized IPC sender origin/
  );

  const trustedEvent = { senderFrame: { url: 'http://127.0.0.1:4100/' } };
  const appInfo = await handlers['jarvis:get-app-info'](trustedEvent);
  assert.equal(appInfo.name, 'Jarvis');
  assert.equal(appInfo.installMode, 'portable');

  const winRes = await handlers['jarvis:window-control'](trustedEvent, 'maximize');
  assert.equal(winRes.ok, true);
  assert.equal(winRes.isMaximized, true);

  const badNote = await handlers['jarvis:notify'](trustedEvent, { title: '', body: '' });
  assert.equal(badNote.ok, false);

  const goodNote = await handlers['jarvis:notify'](trustedEvent, { title: 'Jarvis', body: 'Print complete' });
  assert.equal(goodNote.ok, true);
  assert.equal(goodNote.shown, true);
  assert.equal(notified.length, 1);

  const splashEvent = { senderFrame: { url: pathToFileURL(path.join(ELECTRON_DIR, 'error.html')).href } };
  const snap = await handlers['jarvis:get-startup-status'](splashEvent);
  assert.equal(snap.status, 'ready');
});

test('window-state: persists geometry and clamps off-screen / corrupt data', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-winstate-'));
  const filePath = path.join(tmpDir, 'window-state.json');

  try {
    const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
    saveWindowState(filePath, { x: 120, y: 90, width: 1280, height: 800, isMaximized: true }, displays);

    const loaded = loadWindowState(filePath, displays);
    assert.deepEqual(loaded, { x: 120, y: 90, width: 1280, height: 800, isMaximized: true });

    // Off-screen monitor reset
    const offscreen = sanitizeWindowState({ x: 4000, y: 200, width: 500, height: 400 }, displays);
    assert.equal(offscreen.width, DEFAULT_WINDOW_STATE.minWidth);
    assert.equal(offscreen.height, DEFAULT_WINDOW_STATE.minHeight);
    assert.equal(offscreen.x, undefined);

    // Corrupt JSON recovery
    fs.writeFileSync(filePath, '{corrupt json', 'utf-8');
    const recovered = loadWindowState(filePath, displays);
    assert.equal(recovered.width, DEFAULT_WINDOW_STATE.width);
    assert.equal(recovered.height, DEFAULT_WINDOW_STATE.height);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('backend-manager: detects missing production resources cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-missing-res-'));
  try {
    const paths = resolveProductionPaths({ isPackaged: false, rootDir: tmpDir });
    assert.throws(() => assertProductionResources(paths), /Jarvis backend bundle is missing/);

    fs.mkdirSync(path.dirname(paths.serverEntry), { recursive: true });
    fs.writeFileSync(paths.serverEntry, '// stub', 'utf-8');
    assert.throws(() => assertProductionResources(paths), /Jarvis frontend assets are missing/);

    fs.mkdirSync(paths.distDir, { recursive: true });
    fs.writeFileSync(path.join(paths.distDir, 'index.html'), '<html></html>', 'utf-8');
    assert.throws(() => assertProductionResources(paths), /Jarvis server runtime dependencies are missing/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('backend-manager: boots compiled production server without Vite, serves frontend, detects crash, and stops cleanly', async () => {
  const prodPaths = resolveProductionPaths({ isPackaged: false, rootDir: ROOT_DIR });
  assert.equal(
    fs.existsSync(prodPaths.serverEntry),
    true,
    'dist-server/server.mjs must exist (run npm run build before npm run test:electron)'
  );
  assert.equal(
    fs.existsSync(path.join(prodPaths.distDir, 'index.html')),
    true,
    'dist/index.html must exist (run npm run build before npm run test:electron)'
  );

  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-prod-runtime-'));
  const manager = new BackendManager({
    isPackaged: false,
    rootDir: ROOT_DIR,
    dataDir: tmpDataDir,
    nodeExecutable: process.execPath,
    preferredPort: 46100,
    startupTimeoutMs: 15000,
  });

  try {
    const started = await manager.start();
    assert.equal(started.mode, 'production');
    assert.equal(started.health.ok, true);
    assert.equal(started.health.status, 'ready');
    assert.equal(started.health.app, 'Jarvis');
    assert.equal(started.health.memoryEngine, 'sqlite-fts5');

    // Verify packaged static HTML loads without Vite dev server
    const html = await new Promise((resolve, reject) => {
      http.get(started.url, (res) => {
        assert.equal(res.statusCode, 200);
        let body = '';
        res.setEncoding('utf-8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve(body));
      }).on('error', reject);
    });
    assert.match(html, /Jarvis/i);
    assert.equal(html.includes('/@vite/client'), false);

    // Verify unexpected crash emission
    const crashPromise = new Promise((resolve) => {
      manager.once('crashed', (payload) => resolve(payload));
    });
    const spawnedPid = manager.process.pid;
    assert.ok(spawnedPid > 0);
    process.kill(spawnedPid, 'SIGKILL');
    const crashInfo = await crashPromise;
    // On Windows, child process kill produces code != 0 with signal null; on POSIX it produces signal 'SIGKILL'
    assert.ok(
      crashInfo.signal === 'SIGKILL' || crashInfo.code !== 0 || crashInfo.code !== null,
      `Expected crash info, got signal=${crashInfo.signal}, code=${crashInfo.code}`
    );

    // Restart cleanly and verify clean stop() leaves no running process
    const restarted = await manager.start();
    assert.equal(restarted.health.ok, true);
    const activePid = manager.process.pid;
    const stopRes = await manager.stop();
    assert.equal(stopRes.exited, true);
    assert.equal(manager.process, null);

    // Verify OS PID is gone
    let stillAlive = true;
    try {
      process.kill(activePid, 0);
    } catch {
      stillAlive = false;
    }
    assert.equal(stillAlive, false);
  } finally {
    await manager.stop().catch(() => {});
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
});

test('packaging: electron-builder.yml, main.cjs, and loading/error HTML enforce required desktop config', () => {
  const yml = fs.readFileSync(path.join(ELECTRON_DIR, 'electron-builder.yml'), 'utf-8');
  const mainCode = fs.readFileSync(path.join(ELECTRON_DIR, 'main.cjs'), 'utf-8');
  const loadingHtml = fs.readFileSync(path.join(ELECTRON_DIR, 'loading.html'), 'utf-8');
  const errorHtml = fs.readFileSync(path.join(ELECTRON_DIR, 'error.html'), 'utf-8');

  for (const required of [
    'productName: Jarvis',
    'appId: com.jarvis.desktop',
    'requestedExecutionLevel: asInvoker',
    'deleteAppDataOnUninstall: false',
    'createDesktopShortcut: true',
    'createStartMenuShortcut: true',
    'artifactName: ${productName}-Setup-${version}-${arch}.${ext}',
    'artifactName: ${productName}-Portable-${version}-${arch}.${ext}',
    '- main.cjs',
    '- preload.cjs',
    '- audio-mixer.cjs',
    '- backend-manager.cjs',
    '- ipc-handlers.cjs',
    '- security.cjs',
    '- window-state.cjs',
    '- loading.html',
    '- error.html',
    'nsis',
    'portable',
  ]) {
    assert.equal(yml.includes(required), true, `electron-builder.yml missing "${required}"`);
  }

  // Ensure developer .env or data folders are never bundled as installer resources
  assert.equal(yml.includes('../data'), false);
  assert.equal(yml.includes('.env'), false);
  assert.equal(yml.includes('../config'), false);

  for (const required of [
    'contextIsolation: true',
    'nodeIntegration: false',
    'sandbox: true',
    'requestSingleInstanceLock',
    'setAppUserModelId',
    'loading.html',
    'error.html',
    'resolveDesktopStorage',
  ]) {
    assert.equal(mainCode.includes(required), true, `electron/main.cjs missing "${required}"`);
  }

  assert.match(loadingHtml, /Content-Security-Policy/);
  assert.match(errorHtml, /Content-Security-Policy/);
  assert.equal(fs.existsSync(path.join(ELECTRON_DIR, 'assets', 'icon.ico')), true);
});

test('portable-storage: resolves Jarvis-Data next to portable executable with read-only fallback', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-portable-storage-'));
  const portableDir = path.join(tmpDir, 'usb-drive');
  const userDataDir = path.join(tmpDir, 'appdata', 'Jarvis');
  fs.mkdirSync(portableDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  try {
    const writablePortable = resolveDesktopStorage({
      isPackaged: true,
      portableExecutableDir: portableDir,
      userDataDir,
    });
    assert.equal(writablePortable.installMode, 'portable');
    assert.equal(writablePortable.portableFallback, false);
    assert.equal(writablePortable.dataDir, path.join(portableDir, 'Jarvis-Data'));
    assert.equal(
      writablePortable.windowStatePath,
      path.join(portableDir, 'Jarvis-Data', 'window-state.json')
    );

    const readOnlyPortable = resolveDesktopStorage({
      isPackaged: true,
      portableExecutableDir: portableDir,
      userDataDir,
      canWriteDir: () => false,
    });
    assert.equal(readOnlyPortable.installMode, 'portable');
    assert.equal(readOnlyPortable.portableFallback, true);
    assert.equal(readOnlyPortable.dataDir, path.join(userDataDir, 'data'));
    assert.equal(readOnlyPortable.windowStatePath, path.join(userDataDir, 'window-state.json'));

    const standardInstalled = resolveDesktopStorage({
      isPackaged: true,
      userDataDir,
    });
    assert.equal(standardInstalled.installMode, 'installed');
    assert.equal(standardInstalled.portableFallback, false);
    assert.equal(standardInstalled.dataDir, path.join(userDataDir, 'data'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('release: prepare-release-notes validates version parity, extracts CHANGELOG, and verifies SHA256SUMS', async () => {
  const mod = await import(pathToFileURL(path.join(ROOT_DIR, 'scripts', 'prepare-release-notes.mjs')).href);
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
  const electronPkg = JSON.parse(fs.readFileSync(path.join(ELECTRON_DIR, 'package.json'), 'utf-8'));
  const changelog = fs.readFileSync(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf-8');

  // Verify channel detection
  assert.equal(mod.isPrereleaseVersion('1.0.0'), false);
  assert.equal(mod.isPrereleaseVersion('1.0.0-beta.1'), true);
  assert.equal(mod.isPrereleaseVersion('2.0.0-rc.0'), true);

  assert.equal(
    mod.assertReleaseVersionsMatch({
      rootVersion: rootPkg.version,
      electronVersion: electronPkg.version,
      tagOrVersion: `v${rootPkg.version}`,
    }),
    rootPkg.version
  );

  assert.throws(
    () =>
      mod.assertReleaseVersionsMatch({
        rootVersion: '1.0.0',
        electronVersion: '1.0.0',
        tagOrVersion: 'v9.9.9',
      }),
    /does not match/
  );

  const section = mod.parseChangelogSection(changelog, rootPkg.version);
  assert.ok(section.body.length > 40);
  assert.match(section.body, /###\s+(Added|Changed|Fixed)/);

  // Monotonic published-tag enforcement
  assert.equal(
    mod.assertMonotonicAgainstPublishedReleases({
      targetVersion: '1.1.0',
      publishedTags: ['v1.0.0'],
    }),
    '1.1.0'
  );
  assert.throws(
    () =>
      mod.assertMonotonicAgainstPublishedReleases({
        targetVersion: '1.0.0',
        publishedTags: ['v1.0.0'],
      }),
    /already exists/i
  );
  assert.throws(
    () =>
      mod.assertMonotonicAgainstPublishedReleases({
        targetVersion: '1.0.9',
        publishedTags: ['v1.1.0'],
      }),
    /lower than already-published/i
  );

  const tmpReleaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-release-sums-'));
  try {
    const setupBuf = Buffer.from('dummy-nsis-binary');
    const portableBuf = Buffer.from('dummy-portable-binary');
    const setupName = `Jarvis-Setup-${rootPkg.version}-x64.exe`;
    const portableName = `Jarvis-Portable-${rootPkg.version}-x64.exe`;

    fs.writeFileSync(path.join(tmpReleaseDir, setupName), setupBuf);
    fs.writeFileSync(path.join(tmpReleaseDir, portableName), portableBuf);

    const setupHash = crypto.createHash('sha256').update(setupBuf).digest('hex');
    const portableHash = crypto.createHash('sha256').update(portableBuf).digest('hex');
    fs.writeFileSync(
      path.join(tmpReleaseDir, 'SHA256SUMS.txt'),
      `${setupHash}  ${setupName}\n${portableHash}  ${portableName}\n`,
      'utf-8'
    );

    const verified = mod.verifySha256Sums(tmpReleaseDir);
    assert.equal(verified.entries.length, 2);

    const notes = mod.buildReleaseNotes({
      version: rootPkg.version,
      changelogBody: section.body,
      checksumsRaw: verified.raw,
      signedStatus: 'unsigned',
      buildId: `${rootPkg.version}-abc1234`,
      builtAt: '2026-12-22T09:00:00Z',
    });
    assert.match(notes, new RegExp(setupName));
    assert.match(notes, new RegExp(portableName));
    assert.match(notes, new RegExp(setupHash));
    assert.match(notes, /Code Signing & Trust/);
    assert.match(notes, /jarvis-release-meta:/);
    assert.match(notes, new RegExp(`${rootPkg.version}-abc1234`));

    // Tampered binary fails checksum verification
    fs.writeFileSync(path.join(tmpReleaseDir, setupName), Buffer.from('tampered'));
    assert.throws(() => mod.verifySha256Sums(tmpReleaseDir), /SHA-256 mismatch/);
  } finally {
    fs.rmSync(tmpReleaseDir, { recursive: true, force: true });
  }
});

test('release: bump-version enforces monotonic SemVer, updates manifests & CHANGELOG, and rejects duplicate tags', async () => {
  const bumpMod = await import(pathToFileURL(path.join(ROOT_DIR, 'scripts', 'bump-version.mjs')).href);

  assert.equal(bumpMod.computeNextVersion('1.0.0', 'patch'), '1.0.1');
  assert.equal(bumpMod.computeNextVersion('1.0.0', 'minor'), '1.1.0');
  assert.equal(bumpMod.computeNextVersion('1.1.0', 'major'), '2.0.0');
  assert.equal(bumpMod.computeNextVersion('1.1.0', 'minor', { prerelease: 'rc.1' }), '1.2.0-rc.1');
  assert.throws(() => bumpMod.computeNextVersion('1.1.0', '1.0.0'), /strictly greater/i);
  assert.throws(() => bumpMod.computeNextVersion('1.1.0', '1.1.0'), /strictly greater/i);

  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-bump-test-'));
  try {
    fs.mkdirSync(path.join(tmpRepo, 'electron', 'server-runtime'), { recursive: true });
    fs.mkdirSync(path.join(tmpRepo, 'src', 'shared'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, 'package.json'), JSON.stringify({ name: 'jarvis', version: '1.1.0', dependencies: { express: '^5.0.0' } }, null, 2));
    fs.writeFileSync(path.join(tmpRepo, 'electron', 'package.json'), JSON.stringify({ name: 'jarvis-desktop', version: '1.1.0', dependencies: { 'electron-updater': '^6.0.0' } }, null, 2));
    fs.writeFileSync(path.join(tmpRepo, 'electron', 'server-runtime', 'package.json'), JSON.stringify({ name: 'jarvis-server-runtime', version: '1.1.0', dependencies: { express: '^5.0.0' } }, null, 2));
    for (const [relLock, name, depName] of [
      ['package-lock.json', 'jarvis', 'express'],
      [path.join('electron', 'package-lock.json'), 'jarvis-desktop', 'electron-updater'],
      [path.join('electron', 'server-runtime', 'package-lock.json'), 'jarvis-server-runtime', 'express'],
    ]) {
      fs.writeFileSync(
        path.join(tmpRepo, relLock),
        JSON.stringify(
          {
            name,
            version: '1.1.0',
            lockfileVersion: 3,
            packages: {
              '': { name, version: '1.1.0', dependencies: { [depName]: '^5.0.0' } },
              [`node_modules/${depName}`]: { version: '5.0.0', integrity: 'sha512-test==' },
            },
          },
          null,
          2
        )
      );
    }
    fs.writeFileSync(
      path.join(tmpRepo, 'CHANGELOG.md'),
      '# Changelog\n\n## [Unreleased]\n\n### Added\n- New desktop diagnostics.\n\n## [1.1.0] - 2026-12-22\n\n- Prior release.\n'
    );

    assert.throws(
      () => bumpMod.runBumpVersion(['patch'], { rootDir: tmpRepo, gitTags: ['1.1.1'] }),
      /strictly greater than existing git tag/i
    );

    const res = bumpMod.runBumpVersion(['minor'], {
      rootDir: tmpRepo,
      gitTags: ['1.0.0', '1.1.0'],
      releaseDate: '2026-12-23',
    });
    assert.equal(res.previousVersion, '1.1.0');
    assert.equal(res.nextVersion, '1.2.0');
    assert.equal(res.tag, 'v1.2.0');

    const nextRoot = JSON.parse(fs.readFileSync(path.join(tmpRepo, 'package.json'), 'utf8'));
    const nextElectron = JSON.parse(fs.readFileSync(path.join(tmpRepo, 'electron', 'package.json'), 'utf8'));
    const nextRuntime = JSON.parse(fs.readFileSync(path.join(tmpRepo, 'electron', 'server-runtime', 'package.json'), 'utf8'));
    const nextBuildInfo = JSON.parse(fs.readFileSync(path.join(tmpRepo, 'electron', 'build-info.json'), 'utf8'));
    const nextChangelog = fs.readFileSync(path.join(tmpRepo, 'CHANGELOG.md'), 'utf8');

    assert.equal(nextRoot.version, '1.2.0');
    assert.equal(nextElectron.version, '1.2.0');
    assert.equal(nextRuntime.version, '1.2.0');
    assert.equal(nextBuildInfo.version, '1.2.0');
    for (const relLock of [
      'package-lock.json',
      path.join('electron', 'package-lock.json'),
      path.join('electron', 'server-runtime', 'package-lock.json'),
    ]) {
      const nextLock = JSON.parse(fs.readFileSync(path.join(tmpRepo, relLock), 'utf8'));
      assert.equal(nextLock.version, '1.2.0');
      assert.equal(nextLock.packages[''].version, '1.2.0');
    }
    assert.match(nextChangelog, /## \[1\.2\.0\] - 2026-12-23/);
    assert.match(nextChangelog, /New desktop diagnostics/);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('audio-mixer preload & ipc: validates channels, rejects untrusted senders and unsafe arguments', async () => {
  const preloadCode = fs.readFileSync(path.join(ELECTRON_DIR, 'preload.cjs'), 'utf-8');
  const exposed = {};
  const invoked = [];
  const ipcListeners = new Map();

  const sandbox = {
    require: (id) => {
      assert.equal(id, 'electron');
      return {
        contextBridge: {
          exposeInMainWorld(key, api) {
            exposed[key] = api;
          },
        },
        ipcRenderer: {
          invoke(channel, ...args) {
            invoked.push({ channel, args });
            return Promise.resolve({ ok: true });
          },
          on(channel, fn) {
            ipcListeners.set(channel, fn);
          },
          removeListener(channel) {
            ipcListeners.delete(channel);
          },
        },
      };
    },
    process: { platform: 'win32' },
    module: { exports: {} },
  };
  vm.runInNewContext(preloadCode, sandbox);

  const api = exposed.jarvisDesktop;
  assert.ok(api);

  // Invalid client inputs fail before IPC
  assert.equal((await api.setMasterVolume(Number.NaN)).ok, false);
  assert.equal((await api.setMasterMute('yes')).ok, false);
  assert.equal((await api.setDefaultAudioDevice('playback', 'dev-1')).ok, false);
  assert.equal((await api.setDefaultAudioDevice('render', '   ')).ok, false);
  assert.equal((await api.setAudioSessionVolume('', 50)).ok, false);
  assert.equal((await api.setAudioSessionMute('sess-1', 1)).ok, false);
  assert.equal(invoked.length, 0);

  // Valid calls forward properly
  await api.getAudioState();
  await api.setMasterVolume(42);
  await api.setMasterMute(true);
  await api.setDefaultAudioDevice('capture', '{0.0.1.00000000}.{mic-1}');
  await api.setAudioSessionVolume('sess-spotify', 65);
  await api.setAudioSessionMute('sess-spotify', false);
  assert.deepEqual(
    invoked.map((entry) => entry.channel),
    [
      'jarvis:audio-get-state',
      'jarvis:audio-set-master-volume',
      'jarvis:audio-set-master-mute',
      'jarvis:audio-set-default-device',
      'jarvis:audio-set-session-volume',
      'jarvis:audio-set-session-mute',
    ]
  );

  const updates = [];
  const unsubscribe = api.onAudioStateChange((snap) => updates.push(snap));
  ipcListeners.get('jarvis:audio-state-changed')?.({}, { supported: true });
  assert.equal(updates.length, 1);
  unsubscribe();
  assert.equal(ipcListeners.has('jarvis:audio-state-changed'), false);

  // Validator unit assertions
  assert.equal(validateAudioFlow('render').valid, true);
  assert.equal(validateAudioFlow('capture').valid, true);
  assert.equal(validateAudioFlow('invalid').valid, false);
  assert.equal(validateVolumePct(101).valid, false);
  assert.equal(validateVolumePct(-1).valid, false);
  assert.equal(validateVolumePct(73.6).value, 74);
  assert.equal(validateBooleanFlag('true', 'Muted').valid, false);
  assert.equal(validateAudioDeviceId('{0.0.0.0}.{abc};whoami').valid, false);
  assert.equal(validateAudioDeviceId('{0.0.0.00000000}.{1234-abcd}').valid, true);
  assert.equal(validateAudioSessionId('sess\n1').valid, false);

  // IPC handler enforcement
  const calls = [];
  const mockMixer = {
    startMonitoring() {
      calls.push({ op: 'startMonitoring' });
    },
    async getSnapshot() {
      return { supported: true, platform: 'win32', backend: 'windows-core-audio', playbackDevices: [], recordingDevices: [], master: null, sessions: [], capabilities: {} };
    },
    async setMasterVolume(v) {
      calls.push({ op: 'setMasterVolume', v });
      return { ok: true };
    },
    async setMasterMute(m) {
      calls.push({ op: 'setMasterMute', m });
      return { ok: true };
    },
    async setDefaultDevice(flow, id) {
      calls.push({ op: 'setDefaultDevice', flow, id });
      return { ok: true };
    },
    async setSessionVolume(id, v) {
      calls.push({ op: 'setSessionVolume', id, v });
      return { ok: true };
    },
    async setSessionMute(id, m) {
      calls.push({ op: 'setSessionMute', id, m });
      return { ok: true };
    },
  };

  const handlers = createIpcHandlers({
    electronDir: ELECTRON_DIR,
    getLocalOrigin: () => 'http://127.0.0.1:4100',
    getMainWindow: () => null,
    getStartupSnapshot: () => ({ status: 'ready' }),
    getDataDir: () => os.tmpdir(),
    getInstallMode: () => 'installed',
    isDevMode: () => false,
    retryStartup: async () => ({ ok: true }),
    restartBackend: async () => ({ ok: true }),
    openPath: async () => '',
    showNotification: () => true,
    quitApp: async () => {},
    getAudioMixer: () => mockMixer,
  });

  await assert.rejects(
    handlers['jarvis:audio-get-state']({ senderFrame: { url: 'https://untrusted.test/' } }),
    /Unauthorized IPC sender origin/
  );

  const trustedEvent = { senderFrame: { url: 'http://127.0.0.1:4100/' } };
  const initialSnap = await handlers['jarvis:audio-get-state'](trustedEvent);
  assert.equal(initialSnap.supported, true);

  assert.equal((await handlers['jarvis:audio-set-master-volume'](trustedEvent, 150)).ok, false);
  assert.equal((await handlers['jarvis:audio-set-default-device'](trustedEvent, 'render', 'id;rm -rf /')).ok, false);
  assert.equal((await handlers['jarvis:audio-set-session-mute'](trustedEvent, 'bad\x00id', true)).ok, false);

  await handlers['jarvis:audio-set-master-volume'](trustedEvent, 58);
  await handlers['jarvis:audio-set-master-mute'](trustedEvent, true);
  await handlers['jarvis:audio-set-default-device'](trustedEvent, 'render', '{0.0.0.0}.{speaker}');
  await handlers['jarvis:audio-set-session-volume'](trustedEvent, 'sess-1', 35);
  await handlers['jarvis:audio-set-session-mute'](trustedEvent, 'sess-1', true);

  assert.deepEqual(calls, [
    { op: 'startMonitoring' },
    { op: 'setMasterVolume', v: 58 },
    { op: 'setMasterMute', m: true },
    { op: 'setDefaultDevice', flow: 'render', id: '{0.0.0.0}.{speaker}' },
    { op: 'setSessionVolume', id: 'sess-1', v: 35 },
    { op: 'setSessionMute', id: 'sess-1', m: true },
  ]);
});

test('audio-mixer: Windows COM worker protocol normalizes devices/sessions, syncs changes, and disposes cleanly', async () => {
  let spawnedCmd = null;
  let spawnedArgs = null;
  const commandsReceived = [];
  let stdinScriptReceived = '';

  const baseSnapshot = {
    supported: true,
    platform: 'win32',
    backend: 'windows-core-audio',
    playbackDevices: [
      { id: '{0.0.0.0}.{spk-1}', name: 'Speakers (Realtek Audio)', flow: 'render', isDefault: true, state: 'active' },
      { id: '{0.0.0.0}.{hdp-2}', name: 'Headphones (USB DAC)', flow: 'render', isDefault: false, state: 'active' },
    ],
    recordingDevices: [
      { id: '{0.0.1.0}.{mic-1}', name: 'Microphone (Yeti)', flow: 'capture', isDefault: true, state: 'active' },
    ],
    master: {
      deviceId: '{0.0.0.0}.{spk-1}',
      deviceName: 'Speakers (Realtek Audio)',
      volumePct: 62,
      muted: false,
    },
    sessions: [
      { id: 'sess-101', pid: 4412, name: 'Spotify', displayName: 'Spotify', volumePct: 45, muted: false, state: 'active' },
    ],
    capabilities: {
      enumerateDevices: true,
      masterVolume: true,
      masterMute: true,
      setDefaultPlayback: true,
      setDefaultRecording: true,
      perAppSessions: true,
    },
  };

  let currentSnapshot = JSON.parse(JSON.stringify(baseSnapshot));
  let fakeChildRef = null;

  const mockSpawn = (cmd, args) => {
    spawnedCmd = cmd;
    spawnedArgs = args;
    const child = new EventEmitter();
    child.killed = false;
    child.exitCode = null;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => {
      child.killed = true;
      child.exitCode = 0;
      child.emit('exit', 0);
    };

    let buffer = '';
    let scriptComplete = false;
    child.stdin.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (!scriptComplete) {
        stdinScriptReceived += text;
        if (stdinScriptReceived.includes('Emit-Line @{ type = \'ready\'') || stdinScriptReceived.includes('CoreAudioBridge]::GetSnapshot()')) {
          scriptComplete = true;
          setImmediate(() => {
            child.stdout.write(`${JSON.stringify({ type: 'ready', snapshot: currentSnapshot })}\n`);
          });
        }
        return;
      }
      buffer += text;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed || !trimmed.startsWith('{')) continue;
        const msg = JSON.parse(trimmed);
        commandsReceived.push(msg);
        if (msg.action === 'setMasterVolume') {
          currentSnapshot.master.volumePct = msg.volumePct;
        } else if (msg.action === 'setMasterMute') {
          currentSnapshot.master.muted = msg.muted;
        } else if (msg.action === 'setDefaultDevice') {
          currentSnapshot.playbackDevices = currentSnapshot.playbackDevices.map((d) => ({
            ...d,
            isDefault: d.id === msg.deviceId,
          }));
          currentSnapshot.master.deviceId = msg.deviceId;
        } else if (msg.action === 'setSessionVolume') {
          currentSnapshot.sessions[0].volumePct = msg.volumePct;
        } else if (msg.action === 'setSessionMute') {
          currentSnapshot.sessions[0].muted = msg.muted;
        }
        child.stdout.write(`${JSON.stringify({ type: 'response', id: msg.id, ok: true, snapshot: currentSnapshot })}\n`);
      }
    });

    fakeChildRef = child;
    return child;
  };

  const mixer = new AudioMixerManager({
    platform: 'win32',
    spawnFn: mockSpawn,
    commandTimeoutMs: 2000,
  });

  const emittedChanges = [];
  mixer.on('changed', (snap) => emittedChanges.push(snap));

  const snap = await mixer.getSnapshot();
  assert.equal(spawnedCmd, 'powershell.exe');
  assert.ok(Array.isArray(spawnedArgs) && spawnedArgs.includes('-Command'));
  assert.equal(snap.supported, true);
  assert.equal(snap.backend, 'windows-core-audio');
  assert.equal(snap.playbackDevices.length, 2);
  assert.equal(snap.recordingDevices[0].name, 'Microphone (Yeti)');
  assert.equal(snap.master.volumePct, 62);
  assert.equal(snap.sessions[0].displayName, 'Spotify');

  const volRes = await mixer.setMasterVolume(80);
  assert.equal(volRes.ok, true);
  assert.equal(volRes.snapshot.master.volumePct, 80);

  const muteRes = await mixer.setMasterMute(true);
  assert.equal(muteRes.ok, true);
  assert.equal(muteRes.snapshot.master.muted, true);

  const devRes = await mixer.setDefaultDevice('render', '{0.0.0.0}.{hdp-2}');
  assert.equal(devRes.ok, true);
  assert.equal(devRes.snapshot.playbackDevices.find((d) => d.isDefault).id, '{0.0.0.0}.{hdp-2}');

  const sessVolRes = await mixer.setSessionVolume('sess-101', 30);
  assert.equal(sessVolRes.ok, true);
  assert.equal(sessVolRes.snapshot.sessions[0].volumePct, 30);

  const sessMuteRes = await mixer.setSessionMute('sess-101', true);
  assert.equal(sessMuteRes.ok, true);
  assert.equal(sessMuteRes.snapshot.sessions[0].muted, true);

  // Simulate unsolicited OS hardware event (e.g., headphone plug-in)
  const updatedHardware = JSON.parse(JSON.stringify(currentSnapshot));
  updatedHardware.master.volumePct = 25;
  fakeChildRef.stdout.write(`${JSON.stringify({ type: 'event', event: 'changed', snapshot: updatedHardware })}\n`);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(emittedChanges[emittedChanges.length - 1].master.volumePct, 25);

  mixer.dispose();
  assert.equal(fakeChildRef.killed, true);
});

test('audio-mixer: returns honest unsupported state without fake devices when OS audio is unavailable', async () => {
  const darwinMixer = new AudioMixerManager({ platform: 'darwin' });
  const darwinSnap = await darwinMixer.getSnapshot();
  assert.equal(darwinSnap.supported, false);
  assert.equal(darwinSnap.backend, 'unsupported');
  assert.deepEqual(darwinSnap.playbackDevices, []);
  assert.deepEqual(darwinSnap.recordingDevices, []);
  assert.deepEqual(darwinSnap.sessions, []);
  assert.equal(darwinSnap.master, null);
  assert.equal((await darwinMixer.setMasterVolume(50)).ok, false);
  darwinMixer.dispose();

  const headlessLinuxMixer = new AudioMixerManager({
    platform: 'linux',
    execFileFn: (_cmd, _args, _opts, cb) => cb(new Error('Connection failure: Connection refused')),
  });
  const linuxSnap = await headlessLinuxMixer.getSnapshot();
  assert.equal(linuxSnap.supported, false);
  assert.equal(linuxSnap.backend, 'unsupported');
  assert.match(linuxSnap.reason, /PulseAudio|PipeWire/i);
  assert.deepEqual(linuxSnap.playbackDevices, []);
  assert.deepEqual(linuxSnap.sessions, []);
  headlessLinuxMixer.dispose();
});

const {
  parseSemver,
  compareSemver,
  compareBuildIds,
  extractReleaseMetadata,
  evaluateReleaseCompatibility,
  isTrustedGitHubHttpsUrl,
  selectBestRelease,
  UpdaterService,
} = require('./updater.cjs');

test('updater: semver parsing, comparison, build ID comparison, compatibility skipping, and GitHub HTTPS lock', () => {
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.1.0', '1.0.9'), 1);
  assert.equal(compareSemver('1.0.0-beta.1', '1.0.0'), -1);
  assert.equal(compareSemver('v2.0.0', '1.9.9'), 1);
  assert.equal(parseSemver('not-a-version'), null);

  assert.equal(compareBuildIds('1.1.0-abc123', '1.1.0-abc123'), 'match');
  assert.equal(compareBuildIds('1.1.0-abc123', '1.1.0-def456'), 'different');
  assert.equal(compareBuildIds('1.1.0-abc123', null), 'unknown');

  assert.equal(isTrustedGitHubHttpsUrl('https://api.github.com/repos/DFPereira2009/Jarvis/releases'), true);
  assert.equal(isTrustedGitHubHttpsUrl('https://github.com/DFPereira2009/Jarvis/releases/tag/v1.1.0', { releasePageOnly: true }), true);
  assert.equal(isTrustedGitHubHttpsUrl('http://github.com/DFPereira2009/Jarvis/releases/tag/v1.1.0'), false);
  assert.equal(isTrustedGitHubHttpsUrl('https://github.com/other/repo/releases/download/v1.0.0/evil.exe'), false);
  assert.equal(isTrustedGitHubHttpsUrl('https://evil.example/Jarvis-Setup-1.1.0-x64.exe'), false);

  const releases = [
    {
      tag_name: 'v2.0.0-draft',
      draft: true,
      prerelease: false,
      assets: [],
    },
    {
      tag_name: 'v1.2.0-beta.1',
      draft: false,
      prerelease: true,
      assets: [
        {
          name: 'Jarvis-Setup-1.2.0-beta.1-x64.exe',
          size: 1000,
          browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.2.0-beta.1/Jarvis-Setup-1.2.0-beta.1-x64.exe',
        },
        {
          name: 'SHA256SUMS.txt',
          size: 120,
          browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.2.0-beta.1/SHA256SUMS.txt',
        },
      ],
    },
    {
      tag_name: 'v1.1.0',
      draft: false,
      prerelease: false,
      name: 'Jarvis v1.1.0',
      body: '<!-- jarvis-release-meta:{"version":"1.1.0","buildId":"1.1.0-rel001","platform":"win32","arch":"x64"} -->\nStability improvements.',
      html_url: 'https://github.com/DFPereira2009/Jarvis/releases/tag/v1.1.0',
      published_at: '2026-06-01T12:00:00Z',
      assets: [
        {
          name: 'Jarvis-Setup-1.1.0-x64.exe',
          size: 1000,
          browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.1.0/Jarvis-Setup-1.1.0-x64.exe',
        },
        {
          name: 'SHA256SUMS.txt',
          size: 120,
          browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.1.0/SHA256SUMS.txt',
        },
      ],
    },
  ];

  // Newer release detection (1.0.0 -> 1.1.0)
  const stable = selectBestRelease(releases, {
    currentVersion: '1.0.0',
    currentBuildId: '1.0.0-old001',
    allowPrerelease: false,
  });
  assert.equal(stable.ok, true);
  assert.equal(stable.isNewer, true);
  assert.equal(stable.versionComparison, 'newer');
  assert.equal(stable.buildComparison, 'different');
  assert.equal(stable.latest.version, '1.1.0');
  assert.equal(stable.latest.buildId, '1.1.0-rel001');

  const withPre = selectBestRelease(releases, { currentVersion: '1.0.0', allowPrerelease: true });
  assert.equal(withPre.latest.version, '1.2.0-beta.1');

  // Equal SemVer with matching build ID -> up to date
  const equalMatch = selectBestRelease(releases, {
    currentVersion: '1.1.0',
    currentBuildId: '1.1.0-rel001',
    allowPrerelease: false,
  });
  assert.equal(equalMatch.isNewer, false);
  assert.equal(equalMatch.versionComparison, 'equal');
  assert.equal(equalMatch.buildComparison, 'match');

  // Equal SemVer with differing build ID -> buildComparison: 'different', still NOT isNewer
  const equalDiffBuild = selectBestRelease(releases, {
    currentVersion: '1.1.0',
    currentBuildId: '1.1.0-dev999',
    allowPrerelease: false,
  });
  assert.equal(equalDiffBuild.isNewer, false);
  assert.equal(equalDiffBuild.versionComparison, 'equal');
  assert.equal(equalDiffBuild.buildComparison, 'different');

  // Older remote release rejection
  const olderRemote = selectBestRelease(releases, {
    currentVersion: '1.2.0',
    currentBuildId: '1.2.0-local1',
    allowPrerelease: false,
  });
  assert.equal(olderRemote.isNewer, false);
  assert.equal(olderRemote.versionComparison, 'older-remote');
  assert.equal(olderRemote.latest.version, '1.1.0');

  // Skips incompatible higher tag (arm64/linux) if a compatible newer x64 release exists
  const mixedCompat = selectBestRelease([
    {
      tag_name: 'v1.3.0',
      draft: false,
      prerelease: false,
      body: '<!-- jarvis-release-meta:{"platform":"linux","arch":"arm64"} -->',
      assets: [],
    },
    releases[2],
  ], { currentVersion: '1.0.0', allowPrerelease: false, platform: 'win32', arch: 'x64' });
  assert.equal(mixedCompat.latest.version, '1.1.0');
  assert.equal(mixedCompat.skippedIncompatibleTag, 'v1.3.0');
});

test('updater: dev-mode and portable-mode guards behave honestly without in-place installs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-updater-modes-'));
  try {
    const devUpdater = new UpdaterService({
      appVersion: '1.1.0',
      currentBuildId: '1.1.0-dev001',
      installMode: 'development',
      isDevMode: true,
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
    });
    assert.equal(devUpdater.getState().status, 'dev-disabled');
    assert.equal(devUpdater.getState().canAutoInstall, false);
    assert.equal(devUpdater.getState().currentBuildId, '1.1.0-dev001');
    const devCheck = await devUpdater.checkForUpdates();
    assert.equal(devCheck.ok, false);
    devUpdater.dispose();

    const portableUpdater = new UpdaterService({
      appVersion: '1.1.0',
      installMode: 'portable',
      isDevMode: false,
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async () => new Response(JSON.stringify([
        {
          tag_name: 'v1.2.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/DFPereira2009/Jarvis/releases/tag/v1.2.0',
          assets: [
            {
              name: 'Jarvis-Portable-1.2.0-x64.exe',
              size: 500,
              browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.2.0/Jarvis-Portable-1.2.0-x64.exe',
            },
          ],
        },
      ]), { status: 200 }),
    });
    const portableCheck = await portableUpdater.checkForUpdates();
    assert.equal(portableCheck.ok, true);
    assert.equal(portableCheck.state.status, 'portable-update-available');
    assert.equal(portableCheck.state.canAutoInstall, false);
    const dlBlocked = await portableUpdater.downloadUpdate();
    assert.equal(dlBlocked.ok, false);
    portableUpdater.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('updater: handles empty/missing metadata, equal vs different build IDs, older release rejection, API errors, and incompatible releases', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-updater-errs-'));
  try {
    // 1. GitHub API 429 error -> status: 'error'
    const apiErr = new UpdaterService({
      appVersion: '1.1.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async () => new Response('rate limit', { status: 429 }),
    });
    const r1 = await apiErr.checkForUpdates();
    assert.equal(r1.ok, false);
    assert.equal(r1.state.status, 'error');
    assert.match(r1.error, /rate limit/i);
    apiErr.dispose();

    // 2. Malformed JSON -> status: 'error'
    const badJson = new UpdaterService({
      appVersion: '1.1.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async () => new Response('{invalid-json', { status: 200 }),
    });
    const r2 = await badJson.checkForUpdates();
    assert.equal(r2.ok, false);
    assert.equal(r2.state.status, 'error');
    assert.match(r2.error, /invalid JSON/i);
    badJson.dispose();

    // 3. Timeout -> status: 'error'
    const timedOut = new UpdaterService({
      appVersion: '1.1.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      requestTimeoutMs: 25,
      lazyLoadElectronUpdater: false,
      fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
      }),
    });
    const r3 = await timedOut.checkForUpdates();
    assert.equal(r3.ok, false);
    assert.equal(r3.state.status, 'error');
    assert.match(r3.error, /timed out/i);
    timedOut.dispose();

    // 4. Empty releases array -> must NOT falsely claim 'up-to-date'
    const noReleases = new UpdaterService({
      appVersion: '1.1.0',
      currentBuildId: '1.1.0-local1',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async () => new Response(JSON.stringify([]), { status: 200 }),
    });
    const rEmpty = await noReleases.checkForUpdates();
    assert.equal(rEmpty.ok, false);
    assert.equal(rEmpty.state.status, 'error');
    assert.equal(rEmpty.state.versionComparison, 'none');
    assert.match(rEmpty.error, /No published releases/i);
    noReleases.dispose();

    // 5. Missing verification metadata (neither SHA256SUMS.txt nor latest.yml) on newer release
    const missingMeta = new UpdaterService({
      appVersion: '1.1.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async () => new Response(JSON.stringify([
        {
          tag_name: 'v1.2.0',
          draft: false,
          prerelease: false,
          assets: [
            {
              name: 'Jarvis-Setup-1.2.0-x64.exe',
              size: 1000,
              browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.2.0/Jarvis-Setup-1.2.0-x64.exe',
            },
          ],
        },
      ]), { status: 200 }),
    });
    const rMeta = await missingMeta.checkForUpdates();
    assert.equal(rMeta.ok, false);
    assert.equal(rMeta.state.status, 'error');
    assert.equal(rMeta.state.latestRelease.missingMetadata, true);
    assert.match(rMeta.error, /verification metadata/i);
    missingMeta.dispose();

    // 6. Incompatible release (missing Windows x64 installer asset) -> status: 'incompatible'
    const noWinAsset = new UpdaterService({
      appVersion: '1.1.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async () => new Response(JSON.stringify([
        {
          tag_name: 'v1.3.0',
          draft: false,
          prerelease: false,
          assets: [
            {
              name: 'Jarvis-1.3.0.AppImage',
              size: 100,
              browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.3.0/Jarvis-1.3.0.AppImage',
            },
          ],
        },
      ]), { status: 200 }),
    });
    const r4 = await noWinAsset.checkForUpdates();
    assert.equal(r4.ok, false);
    assert.equal(r4.state.status, 'incompatible');
    assert.match(r4.error, /Windows x64 installer asset/i);
    noWinAsset.dispose();

    // 7. Incompatible release via minSupportedVersion -> status: 'incompatible'
    const minSupportedErr = new UpdaterService({
      appVersion: '1.0.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async () => new Response(JSON.stringify([
        {
          tag_name: 'v2.0.0',
          draft: false,
          prerelease: false,
          body: '<!-- jarvis-release-meta:{"minSupportedVersion":"1.1.0","platform":"win32","arch":"x64"} -->',
          assets: [
            {
              name: 'Jarvis-Setup-2.0.0-x64.exe',
              size: 1000,
              browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v2.0.0/Jarvis-Setup-2.0.0-x64.exe',
            },
            {
              name: 'SHA256SUMS.txt',
              size: 100,
              browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v2.0.0/SHA256SUMS.txt',
            },
          ],
        },
      ]), { status: 200 }),
    });
    const rMin = await minSupportedErr.checkForUpdates();
    assert.equal(rMin.ok, false);
    assert.equal(rMin.state.status, 'incompatible');
    assert.match(rMin.error, /requires at least v1\.1\.0/i);
    minSupportedErr.dispose();

    // 8. Equal SemVer + differing buildId fetches buildId from release-env.json and sets buildComparison: 'different'
    const releaseEnvUrl = 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.1.0/release-env.json';
    const diffBuildUpdater = new UpdaterService({
      appVersion: '1.1.0',
      currentBuildId: '1.1.0-localbuild',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async (url) => {
        if (url === releaseEnvUrl) {
          return new Response(JSON.stringify({ version: '1.1.0', buildId: '1.1.0-ci9999', platform: 'win32', arch: 'x64' }), { status: 200 });
        }
        return new Response(JSON.stringify([
          {
            tag_name: 'v1.1.0',
            draft: false,
            prerelease: false,
            assets: [
              { name: 'Jarvis-Setup-1.1.0-x64.exe', size: 100, browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.1.0/Jarvis-Setup-1.1.0-x64.exe' },
              { name: 'SHA256SUMS.txt', size: 100, browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.1.0/SHA256SUMS.txt' },
              { name: 'release-env.json', size: 100, browser_download_url: releaseEnvUrl },
            ],
          },
        ]), { status: 200 });
      },
    });
    const rDiffBuild = await diffBuildUpdater.checkForUpdates();
    assert.equal(rDiffBuild.ok, true);
    assert.equal(rDiffBuild.state.status, 'up-to-date');
    assert.equal(rDiffBuild.state.versionComparison, 'equal');
    assert.equal(rDiffBuild.state.buildComparison, 'different');
    assert.equal(rDiffBuild.state.latestRelease.buildId, '1.1.0-ci9999');
    assert.match(rDiffBuild.state.recoveryHint, /build IDs differ/i);
    diffBuildUpdater.dispose();

    // 9. Older remote release blocked from download
    const olderUpdater = new UpdaterService({
      appVersion: '1.2.0',
      currentBuildId: '1.2.0-local1',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async () => new Response(JSON.stringify([
        {
          tag_name: 'v1.1.0',
          draft: false,
          prerelease: false,
          assets: [
            { name: 'Jarvis-Setup-1.1.0-x64.exe', size: 100, browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.1.0/Jarvis-Setup-1.1.0-x64.exe' },
            { name: 'SHA256SUMS.txt', size: 100, browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.1.0/SHA256SUMS.txt' },
          ],
        },
      ]), { status: 200 }),
    });
    const rOlder = await olderUpdater.checkForUpdates();
    assert.equal(rOlder.ok, true);
    assert.equal(rOlder.state.status, 'up-to-date');
    assert.equal(rOlder.state.versionComparison, 'older-remote');
    const dlOlder = await olderUpdater.downloadUpdate();
    assert.equal(dlOlder.ok, false);
    assert.match(dlOlder.error, /No downloadable update/i);
    olderUpdater.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('updater: downloads with progress, verifies SHA-256, rejects mismatch, cancels cleanly, preserves user data, and gates install confirmation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-updater-dl-'));
  try {
    // Seed user data to confirm updater never touches it
    const userConfigFile = path.join(tmpDir, 'config.json');
    fs.writeFileSync(userConfigFile, JSON.stringify({ theme: 'dark', keep: true }), 'utf-8');
    // Seed prior version to verify post-restart update confirmation banner
    fs.writeFileSync(path.join(tmpDir, 'updater-prefs.json'), JSON.stringify({
      lastKnownVersion: '0.9.0',
      prefs: { autoCheckEnabled: false, checkIntervalHours: 24, allowPrerelease: false },
    }), 'utf-8');

    const fakeInstallerBytes = Buffer.from('JARVIS_FAKE_INSTALLER_PAYLOAD_1234567890');
    const validSha256 = crypto.createHash('sha256').update(fakeInstallerBytes).digest('hex');
    const installerUrl = 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.4.0/Jarvis-Setup-1.4.0-x64.exe';
    const checksumUrl = 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.4.0/SHA256SUMS.txt';

    let serveCorrupt = false;
    const fakeFetch = async (url) => {
      if (url.includes('/releases?')) {
        return new Response(JSON.stringify([
          {
            tag_name: 'v1.4.0',
            draft: false,
            prerelease: false,
            name: 'Jarvis v1.4.0',
            body: 'Release notes here',
            html_url: 'https://github.com/DFPereira2009/Jarvis/releases/tag/v1.4.0',
            assets: [
              { name: 'Jarvis-Setup-1.4.0-x64.exe', size: fakeInstallerBytes.length, browser_download_url: installerUrl },
              { name: 'SHA256SUMS.txt', size: 100, browser_download_url: checksumUrl },
            ],
          },
        ]), { status: 200 });
      }
      if (url === installerUrl) {
        const body = serveCorrupt ? Buffer.from('CORRUPTED_BYTES') : fakeInstallerBytes;
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(body.subarray(0, 10));
            controller.enqueue(body.subarray(10));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-length': String(body.length) },
        });
      }
      if (url === checksumUrl) {
        return new Response(`${validSha256}  Jarvis-Setup-1.4.0-x64.exe\n`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const updater = new UpdaterService({
      appVersion: '1.0.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: fakeFetch,
    });
    assert.equal(updater.getState().justUpdatedFrom, '0.9.0');

    const progressSeen = [];
    updater.on('state-changed', (s) => {
      if (s.progress) progressSeen.push(s.progress.percent);
    });

    // 1. Check finds v1.4.0
    const check = await updater.checkForUpdates();
    assert.equal(check.ok, true);
    assert.equal(check.state.status, 'available');

    // 2. Rejects tampered binary on SHA-256 mismatch
    serveCorrupt = true;
    const badDl = await updater.downloadUpdate();
    assert.equal(badDl.ok, false);
    assert.match(badDl.error, /SHA-256 checksum mismatch/i);
    assert.equal(badDl.state.integrityVerified, false);

    // 3. Valid download succeeds with progress tracking
    serveCorrupt = false;
    const goodDl = await updater.downloadUpdate();
    assert.equal(goodDl.ok, true);
    assert.equal(goodDl.state.status, 'downloaded');
    assert.equal(goodDl.state.integrityVerified, true);
    assert.ok(progressSeen.includes(100));

    // 4. Install requires explicit confirmation
    const unconfirmed = updater.installUpdate(false);
    assert.equal(unconfirmed.ok, false);
    assert.match(unconfirmed.error, /confirmation/i);

    // 5. User data completely untouched
    assert.deepEqual(JSON.parse(fs.readFileSync(userConfigFile, 'utf-8')), { theme: 'dark', keep: true });

    // 6. HTTP download failure (500 server error) returns error and leaves user data untouched
    const httpFailUpdater = new UpdaterService({
      appVersion: '1.0.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async (url) => {
        if (url.includes('/releases?')) return fakeFetch(url);
        if (url === checksumUrl) return fakeFetch(url);
        return new Response('server error', { status: 500 });
      },
    });
    await httpFailUpdater.checkForUpdates();
    const httpFailRes = await httpFailUpdater.downloadUpdate();
    assert.equal(httpFailRes.ok, false);
    assert.equal(httpFailRes.state.status, 'error');
    assert.match(httpFailRes.error, /HTTP 500/i);
    assert.deepEqual(JSON.parse(fs.readFileSync(userConfigFile, 'utf-8')), { theme: 'dark', keep: true });
    httpFailUpdater.dispose();

    // 7. Cancel download test with fake slow stream
    const slowUpdater = new UpdaterService({
      appVersion: '1.0.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      lazyLoadElectronUpdater: false,
      fetchImpl: async (url, init) => {
        if (url.includes('/releases?')) return fakeFetch(url);
        return new Response(new ReadableStream({
          start(controller) {
            if (init && init.signal) {
              const onAbort = () => {
                try {
                  controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                } catch {
                  // Stream already closed or errored
                }
              };
              if (init.signal.aborted) {
                onAbort();
              } else {
                init.signal.addEventListener('abort', onAbort, { once: true });
              }
            }
          },
        }), { status: 200, headers: { 'content-length': '1024' } });
      },
    });
    await slowUpdater.checkForUpdates();
    const dlPromise = slowUpdater.downloadUpdate();
    await new Promise((r) => setTimeout(r, 15));
    const cancelled = slowUpdater.cancelDownload();
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.state.status, 'cancelled');
    await dlPromise;

    // 8. Install lifecycle with mocked electron-updater quitAndInstall & feed mismatch guard
    let quitAndInstallCalled = false;
    const fakeAutoUpdater = new EventEmitter();
    fakeAutoUpdater.setFeedURL = () => {};
    fakeAutoUpdater.checkForUpdates = async () => ({ updateInfo: { version: '1.4.0' } });
    fakeAutoUpdater.createCancellationToken = () => ({ cancel: () => {} });
    fakeAutoUpdater.downloadUpdate = async () => {
      fakeAutoUpdater.emit('download-progress', { percent: 100, transferred: 100, total: 100, bytesPerSecond: 100 });
    };
    fakeAutoUpdater.quitAndInstall = () => {
      quitAndInstallCalled = true;
    };

    const nativeUpdater = new UpdaterService({
      appVersion: '1.0.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      electronUpdater: fakeAutoUpdater,
      fetchImpl: async () => new Response(JSON.stringify([
        {
          tag_name: 'v1.4.0',
          draft: false,
          prerelease: false,
          assets: [
            { name: 'Jarvis-Setup-1.4.0-x64.exe', size: 100, browser_download_url: installerUrl },
            { name: 'latest.yml', size: 50, browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.4.0/latest.yml' },
          ],
        },
      ]), { status: 200 }),
    });
    await nativeUpdater.checkForUpdates();
    const nDl = await nativeUpdater.downloadUpdate();
    assert.equal(nDl.ok, true);
    assert.equal(nDl.state.status, 'downloaded');
    const nInstall = nativeUpdater.installUpdate(true);
    assert.equal(nInstall.ok, true);
    assert.equal(quitAndInstallCalled, true);

    // Reject if electron-updater feed advertises mismatched or downgraded version
    const fakeMismatchAutoUpdater = new EventEmitter();
    fakeMismatchAutoUpdater.setFeedURL = () => {};
    fakeMismatchAutoUpdater.checkForUpdates = async () => ({ updateInfo: { version: '1.0.0' } });
    fakeMismatchAutoUpdater.createCancellationToken = () => ({ cancel: () => {} });
    fakeMismatchAutoUpdater.downloadUpdate = async () => {};
    const nativeUpdaterMismatch = new UpdaterService({
      appVersion: '1.0.0',
      installMode: 'installed',
      platform: 'win32',
      userDataDir: tmpDir,
      electronUpdater: fakeMismatchAutoUpdater,
      fetchImpl: async () => new Response(JSON.stringify([
        {
          tag_name: 'v1.4.0',
          draft: false,
          prerelease: false,
          assets: [
            { name: 'Jarvis-Setup-1.4.0-x64.exe', size: 100, browser_download_url: installerUrl },
            { name: 'latest.yml', size: 50, browser_download_url: 'https://github.com/DFPereira2009/Jarvis/releases/download/v1.4.0/latest.yml' },
          ],
        },
      ]), { status: 200 }),
    });
    await nativeUpdaterMismatch.checkForUpdates();
    const mismatchedFeed = await nativeUpdaterMismatch.downloadUpdate();
    assert.equal(mismatchedFeed.ok, false);
    assert.match(mismatchedFeed.error, /returned non-newer version/i);

    updater.dispose();
    slowUpdater.dispose();
    nativeUpdater.dispose();
    nativeUpdaterMismatch.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('packaging: electron-builder.yml includes updater.cjs, build-info.json, and GitHub publish config', () => {
  const yml = fs.readFileSync(path.join(ELECTRON_DIR, 'electron-builder.yml'), 'utf-8');
  assert.equal(yml.includes('- updater.cjs'), true);
  assert.equal(yml.includes('- build-info.json'), true);
  assert.equal(yml.includes('provider: github'), true);
  assert.equal(yml.includes('owner: DFPereira2009'), true);
  assert.equal(yml.includes('repo: Jarvis'), true);
  const workflow = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'build-windows.yml'), 'utf-8');
  assert.equal(workflow.includes('latest.yml'), true);
  assert.equal(workflow.includes('*.blockmap'), true);
  assert.equal(workflow.includes('--require-updater-metadata'), true);
  assert.equal(workflow.includes('--published-tags'), true);

  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
  const electronPkg = JSON.parse(fs.readFileSync(path.join(ELECTRON_DIR, 'package.json'), 'utf-8'));
  assert.equal(rootPkg.version, electronPkg.version, 'root package.json and electron/package.json versions must stay synchronized');

  const electronLock = JSON.parse(fs.readFileSync(path.join(ELECTRON_DIR, 'package-lock.json'), 'utf-8'));
  assert.ok(electronPkg.dependencies && electronPkg.dependencies['electron-updater']);
  assert.equal(
    electronLock.packages['']?.dependencies?.['electron-updater'],
    electronPkg.dependencies['electron-updater'],
    'electron/package-lock.json must stay in sync with electron/package.json dependencies'
  );
  assert.ok(electronLock.packages['node_modules/electron-updater']);
});

test('release: downgrade guard and required updater artifact verification', async () => {
  const mod = await import('../scripts/prepare-release-notes.mjs');
  assert.equal(mod.compareSemver('1.0.0', '0.1.0') > 0, true);
  assert.equal(mod.compareSemver('1.0.0-beta.1', '1.0.0') < 0, true);
  assert.equal(mod.compareSemver('1.0.0', '1.0.0'), 0);
  assert.doesNotThrow(() => mod.assertVersionNotLowerThan('1.0.0', '0.1.0'));
  assert.throws(() => mod.assertVersionNotLowerThan('0.9.0', '1.0.0'), /Refusing downgrade/i);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rel-check-'));
  try {
    assert.throws(() => mod.verifyRequiredUpdaterArtifacts(tmpDir, '1.1.0'), /Missing required Windows release artifact/i);
    fs.writeFileSync(path.join(tmpDir, 'Jarvis-Setup-1.1.0-x64.exe'), 'exe');
    fs.writeFileSync(path.join(tmpDir, 'Jarvis-Portable-1.1.0-x64.exe'), 'exe');
    fs.writeFileSync(path.join(tmpDir, 'latest.yml'), 'version: 1.0.0\npath: Jarvis-Setup-1.0.0-x64.exe\n');
    fs.writeFileSync(path.join(tmpDir, 'SHA256SUMS.txt'), 'abc\n');
    assert.throws(() => mod.verifyRequiredUpdaterArtifacts(tmpDir, '1.1.0'), /does not match release version/i);
    fs.writeFileSync(path.join(tmpDir, 'latest.yml'), 'version: 1.1.0\npath: Jarvis-Setup-1.1.0-x64.exe\n');
    assert.throws(() => mod.verifyRequiredUpdaterArtifacts(tmpDir, '1.1.0'), /blockmap/i);
    fs.writeFileSync(path.join(tmpDir, 'Jarvis-Setup-1.1.0-x64.exe.blockmap'), 'map');
    const ok = mod.verifyRequiredUpdaterArtifacts(tmpDir, '1.1.0');
    assert.equal(ok.blockmaps.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('build-parity: generate-build-info emits unique metadata and BackendManager detects version and buildId drift', async () => {
  const buildMod = await import(pathToFileURL(path.join(ROOT_DIR, 'scripts', 'generate-build-info.mjs')).href);
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));

  const infoA = buildMod.generateBuildInfo({ writeFile: false });
  const infoB = buildMod.generateBuildInfo({ writeFile: false });
  assert.equal(infoA.version, rootPkg.version);
  assert.ok(infoA.buildId && infoA.buildId.length >= 6);
  assert.ok(infoB.buildId && infoB.buildId.length >= 6);
  assert.notEqual(infoA.buildId, infoB.buildId);
  assert.ok(!Number.isNaN(Date.parse(infoA.builtAt)));

  const manager = new BackendManager({
    expectedVersion: '9.9.9',
    expectedBuildId: '9.9.9-expected',
    devMode: false,
  });
  const warn = manager.evaluateHealthParity({
    ok: true,
    status: 'ready',
    version: infoA.version,
    buildId: infoA.buildId,
    builtAt: infoA.builtAt,
    runtimeMode: 'production',
  });
  assert.match(warn, /differs from running backend/i);
  assert.equal(manager.lastHealth.buildId, infoA.buildId);
  assert.ok(manager.getLogsTail(5).some((line) => line.includes('[BUILD]') && line.includes(infoA.buildId)));
  assert.ok(manager.getLogsTail(5).some((line) => line.includes('[BUILD_WARN]')));

  const sameVerDiffBuild = new BackendManager({
    expectedVersion: infoA.version,
    expectedBuildId: '0.0.0-different',
    devMode: false,
  });
  const buildWarn = sameVerDiffBuild.evaluateHealthParity({
    ok: true,
    status: 'ready',
    version: infoA.version,
    buildId: infoA.buildId,
    builtAt: infoA.builtAt,
    runtimeMode: 'production',
  });
  assert.match(buildWarn, /buildId.*differs from running backend/i);
});

test('ipc: jarvis:get-app-info and updater fallback expose version and buildId cleanly', async () => {
  const handlers = createIpcHandlers({
    appName: 'Jarvis',
    appVersion: '1.1.0',
    appBuildId: '1.1.0-abc1234',
    electronDir: ELECTRON_DIR,
    getLocalOrigin: () => 'http://127.0.0.1:4100',
    getMainWindow: () => null,
    getStartupSnapshot: () => ({ status: 'ready' }),
    getDataDir: () => os.tmpdir(),
    getInstallMode: () => 'installed',
    isDevMode: () => false,
    retryStartup: async () => ({ ok: true }),
    restartBackend: async () => ({ ok: true }),
    openPath: async () => '',
    showNotification: () => true,
    quitApp: async () => {},
    getUpdater: () => null,
  });

  const trustedEvent = { senderFrame: { url: 'http://127.0.0.1:4100/' } };
  const appInfo = await handlers['jarvis:get-app-info'](trustedEvent);
  assert.equal(appInfo.version, '1.1.0');
  assert.equal(appInfo.buildId, '1.1.0-abc1234');
  assert.equal(appInfo.installMode, 'installed');

  const fallbackUpdateState = await handlers['jarvis:updater-get-state'](trustedEvent);
  assert.equal(fallbackUpdateState.currentVersion, '1.1.0');
  assert.equal(fallbackUpdateState.currentBuildId, '1.1.0-abc1234');
  assert.equal(fallbackUpdateState.versionComparison, 'none');
  assert.equal(fallbackUpdateState.buildComparison, 'unknown');
});

test('packaging: package-lock.json includes Windows native optional dependencies and verify-native-deps fails clearly when missing', async () => {
  const nativeMod = await import(pathToFileURL(path.join(ROOT_DIR, 'scripts', 'verify-native-deps.mjs')).href);

  // 1. Real root lockfile contains all required Windows & Linux optional native entries
  const lockCheck = nativeMod.verifyLockfileNativeEntries(path.join(ROOT_DIR, 'package-lock.json'));
  assert.equal(lockCheck.ok, true);
  assert.ok(lockCheck.checkedCount >= 15);

  // 2. Host native bindings resolve and load cleanly
  const hostCheck = await nativeMod.verifyInstalledNativeBindings({ rootDir: ROOT_DIR });
  assert.equal(hostCheck.ok, true);

  // 3. Missing win32-x64 lockfile entry fails clearly
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-native-check-'));
  try {
    const brokenLock = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package-lock.json'), 'utf-8'));
    delete brokenLock.packages['node_modules/@rolldown/binding-win32-x64-msvc'];
    const brokenLockPath = path.join(tmpDir, 'package-lock.json');
    fs.writeFileSync(brokenLockPath, JSON.stringify(brokenLock));
    assert.throws(
      () => nativeMod.verifyLockfileNativeEntries(brokenLockPath),
      /@rolldown\/binding-win32-x64-msvc/
    );

    // 4. Missing node_modules Windows binding fails clearly with actionable error
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'dummy', version: '1.0.0' }));
    await assert.rejects(
      nativeMod.verifyInstalledNativeBindings({
        rootDir: tmpDir,
        platform: 'win32',
        arch: 'x64',
        loadBindings: false,
      }),
      /@rolldown\/binding-win32-x64-msvc.*npm ci --include=optional/s
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. GitHub Actions Windows workflow enforces --include=optional and verifies native bindings before build
  const winWorkflow = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'build-windows.yml'), 'utf-8');
  assert.match(winWorkflow, /npm ci --include=optional --no-audit --no-fund/);
  const verifyIdx = winWorkflow.indexOf('node scripts/verify-native-deps.mjs --check-lockfile');
  const buildIdx = winWorkflow.indexOf('npm run build');
  assert.ok(verifyIdx > 0 && buildIdx > verifyIdx, 'verify-native-deps.mjs must run before npm run build');
});

test('packaging: separates packaging (--publish never) from tag-only GitHub Release publishing', async () => {
  const buildElectronMod = await import(pathToFileURL(path.join(ROOT_DIR, 'scripts', 'build-electron.mjs')).href);
  const electronPkg = JSON.parse(fs.readFileSync(path.join(ELECTRON_DIR, 'package.json'), 'utf-8'));

  // 1. Every dist script enforces --publish never so CI detection never attempts GH_TOKEN upload during packaging
  for (const scriptName of ['dist:win', 'dist:nsis', 'dist:portable', 'dist:dir']) {
    const cmd = buildElectronMod.assertPackagingNeverPublishes(electronPkg, scriptName);
    assert.match(cmd, /--publish\s+never\b/);
  }

  assert.equal(buildElectronMod.resolveDistScript({ dirOnly: true }), 'dist:dir');
  assert.equal(buildElectronMod.resolveDistScript({ nsisOnly: true }), 'dist:nsis');
  assert.equal(buildElectronMod.resolveDistScript({ portableOnly: true }), 'dist:portable');
  assert.equal(buildElectronMod.resolveDistScript({}), 'dist:win');

  // 2. Rejects any script missing --publish never
  assert.throws(
    () =>
      buildElectronMod.assertPackagingNeverPublishes(
        { scripts: { 'dist:win': 'electron-builder --config electron-builder.yml --win nsis --x64' } },
        'dist:win'
      ),
    /must specify "--publish never"/i
  );

  // 3. Workflow separates read-only packaging job from push-tag-only release publication
  const workflow = fs.readFileSync(path.join(ROOT_DIR, '.github', 'workflows', 'build-windows.yml'), 'utf-8');
  const buildJobSection = workflow.slice(workflow.indexOf('  build-and-test:'), workflow.indexOf('  publish-release:'));
  const publishJobSection = workflow.slice(workflow.indexOf('  publish-release:'));

  assert.match(buildJobSection, /permissions:\s*\n\s*contents:\s*read/);
  assert.doesNotMatch(buildJobSection, /softprops\/action-gh-release/);
  const packagingStep = buildJobSection.slice(
    buildJobSection.indexOf('Build Jarvis Windows Binaries'),
    buildJobSection.indexOf('Inspect Authenticode signature status')
  );
  assert.doesNotMatch(packagingStep, /GH_TOKEN/);

  assert.match(
    publishJobSection,
    /if:\s*github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\)/
  );
  assert.match(publishJobSection, /permissions:\s*\n\s*contents:\s*write/);
  assert.match(publishJobSection, /uses:\s*softprops\/action-gh-release@/);
  assert.match(publishJobSection, /GITHUB_TOKEN:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/);
  assert.match(publishJobSection, /dist-release\/\*\.exe/);
  assert.match(publishJobSection, /dist-release\/\*\.blockmap/);
  assert.match(publishJobSection, /dist-release\/latest\.yml/);
  assert.match(publishJobSection, /dist-release\/SHA256SUMS\.txt/);
  assert.match(publishJobSection, /dist-release\/release-env\.json/);
});

test('packaging: electron-builder.yml includes ollama-runtime.cjs and every local require in main.cjs', () => {
  const yml = fs.readFileSync(path.join(ELECTRON_DIR, 'electron-builder.yml'), 'utf-8');
  const mainCode = fs.readFileSync(path.join(ELECTRON_DIR, 'main.cjs'), 'utf-8');

  assert.equal(yml.includes('- ollama-runtime.cjs'), true, 'electron-builder.yml must include ollama-runtime.cjs');

  const localRequireRegex = /require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g;
  const requiredLocalFiles = new Set();
  let match;
  while ((match = localRequireRegex.exec(mainCode)) !== null) {
    requiredLocalFiles.add(match[1]);
  }
  assert.ok(requiredLocalFiles.has('ollama-runtime.cjs'));

  for (const relFile of requiredLocalFiles) {
    assert.equal(
      fs.existsSync(path.join(ELECTRON_DIR, relFile)),
      true,
      `main.cjs requires missing local file electron/${relFile}`
    );
    assert.equal(
      yml.includes(`- ${relFile}`),
      true,
      `electron-builder.yml files list is missing "${relFile}" required by main.cjs`
    );
  }
});

test('main.cjs: syncOllamaModelsWithBackend authenticates with desktop Bearer token and CSRF header', () => {
  const mainCode = fs.readFileSync(path.join(ELECTRON_DIR, 'main.cjs'), 'utf-8');
  assert.match(mainCode, /syncOllamaModelsWithBackend\(\s*backendManager\.activeUrl,\s*configuredEndpoint \|\| ollamaRuntime\.endpoint,\s*manager\.desktopAuthToken\s*\)/);
  assert.match(mainCode, /'X-Requested-With':\s*'JarvisClient'/);
  assert.match(mainCode, /headers\.Authorization\s*=\s*`Bearer \$\{desktopAuthToken\.trim\(\)\}`/);
  assert.doesNotMatch(mainCode, /console\.(log|warn|error)\([^)]*desktopAuthToken/);
});




