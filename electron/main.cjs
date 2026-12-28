const {
  app,
  BrowserWindow,
  WebContentsView,
  desktopCapturer,
  dialog,
  session,
  Tray,
  Menu,
  Notification,
  nativeImage,
  screen,
  shell,
  ipcMain,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { BackendManager, resolveDesktopStorage } = require('./backend-manager.cjs');
const { configureSessionSecurity, attachNavigationGuards } = require('./security.cjs');
const { loadWindowState, saveWindowState } = require('./window-state.cjs');
const { registerIpcHandlers } = require('./ipc-handlers.cjs');
const { AudioMixerManager } = require('./audio-mixer.cjs');
const { UpdaterService, isTrustedGitHubHttpsUrl } = require('./updater.cjs');
const { JarvisBrowserManager } = require('./browser-manager.cjs');
const { BrowserAutomationController } = require('./browser-automation.cjs');
const { OllamaRuntimeManager, DEFAULT_OLLAMA_ENDPOINT } = require('./ollama-runtime.cjs');
const { ScreenRecorderManager, createAppShutdownController } = require('./screen-recorder.cjs');

const ELECTRON_DIR = __dirname;
const ROOT_DIR = path.resolve(__dirname, '..');

let mainWindow = null;
let tray = null;
let backendManager = null;
let audioMixer = null;
let updaterService = null;
let browserManager = null;
let browserAutomation = null;
let ollamaRuntime = null;
let screenRecorder = null;
const shutdownController = createAppShutdownController({
  app,
  dialog,
  getMainWindow: () => mainWindow,
  getScreenRecorder: () => screenRecorder,
  timeoutMs: 8000,
});

function resolveShutdownAck(requestId, payload) {
  shutdownController.resolveShutdownAck(requestId, payload);
}

function requestGracefulAppQuit(reason = 'Application closing') {
  return shutdownController.requestGracefulAppQuit(reason);
}
let startupLockPromise = null;
let startupSnapshot = {
  status: 'idle',
  detail: 'Initializing Jarvis…',
  error: null,
  url: null,
  port: null,
  logs: [],
};

function isDevMode() {
  return !app.isPackaged && (process.env.JARVIS_DESKTOP_DEV === '1' || Boolean(process.env.JARVIS_DEV_URL));
}

let resolvedStorageCache = null;

function getStorageInfo() {
  if (resolvedStorageCache) return resolvedStorageCache;
  resolvedStorageCache = resolveDesktopStorage({
    isPackaged: app.isPackaged,
    devMode: isDevMode(),
    portableExecutableDir: process.env.PORTABLE_EXECUTABLE_DIR,
    userDataDir: app.getPath('userData'),
    appDataDir: app.getPath('appData'),
  });
  return resolvedStorageCache;
}

function getDataDir() {
  return getStorageInfo().dataDir;
}

function getWindowStatePath() {
  return getStorageInfo().windowStatePath;
}

function getInstallMode() {
  return getStorageInfo().installMode;
}

function resolveAssetPath(filename, devRelative) {
  return app.isPackaged
    ? path.join(process.resourcesPath, filename)
    : path.resolve(ELECTRON_DIR, devRelative);
}

function getInstalledBuildInfo() {
  const candidates = [
    path.join(ELECTRON_DIR, 'build-info.json'),
    path.resolve(ROOT_DIR, 'electron', 'build-info.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        return {
          version: typeof parsed.version === 'string' ? parsed.version : app.getVersion(),
          buildId: typeof parsed.buildId === 'string' ? parsed.buildId : null,
          builtAt: typeof parsed.builtAt === 'string' ? parsed.builtAt : null,
          gitSha: typeof parsed.gitSha === 'string' ? parsed.gitSha : null,
        };
      }
    } catch {
      // Ignore malformed/missing build-info.json fallback cleanly
    }
  }
  return {
    version: app.getVersion(),
    buildId: null,
    builtAt: null,
    gitSha: null,
  };
}

function getAppIcons() {
  const iconPng = resolveAssetPath('icon.png', '../public/pwa-512x512.png');
  const iconIco = resolveAssetPath('icon.ico', 'assets/icon.ico');
  const windowIcon = process.platform === 'win32' && fs.existsSync(iconIco) ? iconIco : iconPng;
  const trayIcon = fs.existsSync(iconPng) ? iconPng : windowIcon;
  return { iconPng, iconIco, windowIcon, trayIcon };
}

function publishStartupSnapshot(next) {
  startupSnapshot = { ...startupSnapshot, ...next };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('jarvis:startup-status', startupSnapshot);
  }
}

function pushWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('jarvis:window-state-changed', {
    isMaximized: mainWindow.isMaximized(),
    isMinimized: mainWindow.isMinimized(),
    isFocused: mainWindow.isFocused(),
  });
}

function persistCurrentWindowBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const isMaximized = mainWindow.isMaximized();
  const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
  saveWindowState(
    getWindowStatePath(),
    {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      isMaximized,
    },
    screen.getAllDisplays()
  );
}

function createMainWindow() {
  const displays = screen.getAllDisplays();
  const saved = loadWindowState(getWindowStatePath(), displays);
  const { windowIcon } = getAppIcons();

  mainWindow = new BrowserWindow({
    x: saved.x,
    y: saved.y,
    width: saved.width,
    height: saved.height,
    minWidth: 960,
    minHeight: 680,
    show: false,
    backgroundColor: '#040812',
    title: 'Jarvis',
    autoHideMenuBar: true,
    icon: fs.existsSync(windowIcon) ? windowIcon : undefined,
    webPreferences: {
      preload: path.join(ELECTRON_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  if (saved.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  configureSessionSecurity(mainWindow.webContents.session, () => backendManager?.activeUrl || null);
  attachNavigationGuards(mainWindow, {
    getLocalOrigin: () => backendManager?.activeUrl || null,
    electronDir: ELECTRON_DIR,
    openExternal: (url) => shell.openExternal(url),
  });

  let saveTimer = null;
  const scheduleBoundsSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      persistCurrentWindowBounds();
    }, 250);
  };

  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('move', scheduleBoundsSave);
  mainWindow.on('maximize', () => {
    scheduleBoundsSave();
    pushWindowState();
  });
  mainWindow.on('unmaximize', () => {
    scheduleBoundsSave();
    pushWindowState();
  });
  mainWindow.on('minimize', pushWindowState);
  mainWindow.on('restore', pushWindowState);
  mainWindow.on('focus', pushWindowState);
  mainWindow.on('blur', pushWindowState);

  mainWindow.on('close', (event) => {
    shutdownController.handleWindowClose(event, () => {
      if (saveTimer) clearTimeout(saveTimer);
      persistCurrentWindowBounds();
    });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow;
}

function updateTrayMenu(recordingStatus = null) {
  if (!tray) return;
  const isRec = recordingStatus === 'recording' || recordingStatus === 'paused';
  tray.setToolTip(
    recordingStatus === 'recording'
      ? 'Jarvis — Recording Screen'
      : recordingStatus === 'paused'
        ? 'Jarvis — Recording Paused'
        : 'Jarvis'
  );
  const items = [];
  if (isRec) {
    items.push(
      {
        label: recordingStatus === 'paused' ? '● Recording Paused' : '● Recording Screen…',
        enabled: false,
      },
      { type: 'separator' }
    );
  }
  items.push(
    {
      label: 'Show Jarvis',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Minimize to Tray',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.hide();
        }
      },
    },
    {
      label: 'Restart Backend',
      click: () => {
        void bootBackend();
      },
    },
    {
      label: 'Open Data Folder',
      click: () => {
        const dataDir = getDataDir();
        fs.mkdirSync(dataDir, { recursive: true });
        shell.openPath(dataDir).catch(() => {});
      },
    },
    { type: 'separator' },
    {
      label: 'Quit Jarvis',
      click: () => {
        void requestGracefulAppQuit('Tray menu quit');
      },
    }
  );
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function createTray() {
  if (tray) return tray;
  const { trayIcon } = getAppIcons();
  if (!fs.existsSync(trayIcon)) return null;

  const img = nativeImage.createFromPath(trayIcon).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  updateTrayMenu(null);

  tray.on('double-click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  return tray;
}

function ensureBackendManager() {
  if (backendManager) return backendManager;

  const storage = getStorageInfo();
  const buildInfo = getInstalledBuildInfo();
  backendManager = new BackendManager({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    rootDir: ROOT_DIR,
    dataDir: storage.dataDir,
    installMode: storage.installMode,
    portableFallback: storage.portableFallback,
    devUrl: process.env.JARVIS_DEV_URL || undefined,
    desktopAuthToken: process.env.JARVIS_DESKTOP_BOOTSTRAP_TOKEN || undefined,
    devMode: isDevMode(),
    expectedVersion: app.getVersion(),
    expectedBuildId: buildInfo.buildId || undefined,
    preferredPort: Number(process.env.JARVIS_DESKTOP_PORT || 3000),
    startupTimeoutMs: 30000,
  });

  backendManager.on('status', (info) => {
    publishStartupSnapshot({
      status: info.status,
      detail: info.detail || '',
      url: info.url || null,
      port: info.port || null,
      logs: backendManager.getLogsTail(12),
    });
  });

  backendManager.on('crashed', (info) => {
    if (shutdownController.isQuitting()) return;
    publishStartupSnapshot({
      status: 'crashed',
      detail: 'Jarvis backend stopped unexpectedly.',
      error: info.error,
      logs: info.logs || backendManager.getLogsTail(12),
    });
    if (mainWindow && !mainWindow.isDestroyed()) {
      void mainWindow.loadFile(path.join(ELECTRON_DIR, 'error.html'));
    }
  });

  return backendManager;
}

async function bootBackend() {
  if (startupLockPromise) {
    return startupLockPromise;
  }

  startupLockPromise = (async () => {
    const manager = ensureBackendManager();
    publishStartupSnapshot({
      status: 'starting',
      detail: 'Launching Jarvis backend services…',
      error: null,
    });

    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadFile(path.join(ELECTRON_DIR, 'loading.html'));
    }

    try {
      const info = await manager.start();
      publishStartupSnapshot({
        status: 'ready',
        detail: 'Jarvis ready.',
        error: null,
        url: info.url,
        port: info.port,
        backendBuild: info.health
          ? {
              version: info.health.version || null,
              buildId: info.health.buildId || null,
              builtAt: info.health.builtAt || null,
              gitSha: info.health.gitSha || null,
              runtimeMode: info.health.runtimeMode || null,
            }
          : null,
        buildMismatchWarning: manager.buildMismatchWarning || null,
        logs: manager.getLogsTail(12),
      });

      if (browserAutomation && manager.browserAuthSecret) {
        browserAutomation.setAuthSecret(manager.browserAuthSecret);
      }

      if (info.url && manager.desktopAuthToken) {
        void fetch(`${info.url}/api/state`, {
          headers: { Authorization: `Bearer ${manager.desktopAuthToken}` },
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((st) => {
            if (st && st.emergencyStop === true) {
              if (!browserAutomation) {
                browserAutomation = new BrowserAutomationController({
                  getBrowserManager: () => browserManager,
                  authSecret: manager.browserAuthSecret || '',
                  requireGrant: true,
                });
              }
              browserAutomation.engageEmergencyStop('Synced active Emergency Stop from backend on startup.');
            }
          })
          .catch(() => {
            // Fail-closed: never auto-release on IPC/HTTP sync failure
          });
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        if (manager.desktopAuthToken) {
          await mainWindow.webContents.session.cookies.set({
            url: info.url,
            name: 'jarvis_session',
            value: manager.desktopAuthToken,
            path: '/',
            httpOnly: true,
            sameSite: 'strict',
          });
        }
        await mainWindow.loadURL(info.url);
      }
      if (ollamaRuntime && info.url) {
        const configuredEndpoint = readConfiguredOllamaUrl(getDataDir());
        if (configuredEndpoint) {
          ollamaRuntime.setEndpoint(configuredEndpoint);
        }
        // Start silently in the background without blocking window load; sync models once ready
        void ollamaRuntime
          .ensureRunning()
          .then((res) => {
            if (res && res.ok && backendManager?.activeUrl) {
              return syncOllamaModelsWithBackend(
                backendManager.activeUrl,
                configuredEndpoint || ollamaRuntime.endpoint,
                manager.desktopAuthToken
              );
            }
            return null;
          })
          .catch(() => {});
      }

      return { ok: true, url: info.url };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      publishStartupSnapshot({
        status: 'error',
        detail: 'Jarvis startup failed.',
        error: message,
        logs: manager.getLogsTail(12),
      });
      if (mainWindow && !mainWindow.isDestroyed()) {
        await mainWindow.loadFile(path.join(ELECTRON_DIR, 'error.html'));
      }
      return { ok: false, error: message };
    } finally {
      startupLockPromise = null;
    }
  })();

  return startupLockPromise;
}

function readConfiguredOllamaUrl(dataDir) {
  const candidates = [
    path.join(dataDir, 'config', 'jarvis.config.json'),
    path.join(dataDir, 'jarvis.config.json'),
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      const candidate = parsed?.ai?.ollamaUrl;
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
    } catch {
      // Ignore unreadable/malformed config and fall back to default endpoint
    }
  }
  return DEFAULT_OLLAMA_ENDPOINT;
}

function syncOllamaModelsWithBackend(backendUrl, ollamaEndpoint, desktopAuthToken) {
  return new Promise((resolve) => {
    try {
      const target = new URL('/api/models/ollama/probe', backendUrl);
      const httpMod = target.protocol === 'https:' ? require('node:https') : require('node:http');
      const payload = JSON.stringify({ url: ollamaEndpoint });
      const headers = {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'X-Requested-With': 'JarvisClient',
      };
      if (typeof desktopAuthToken === 'string' && desktopAuthToken.trim()) {
        headers.Authorization = `Bearer ${desktopAuthToken.trim()}`;
      }
      const req = httpMod.request(
        target,
        {
          method: 'POST',
          headers,
          timeout: 8000,
        },
        (res) => {
          const status = res.statusCode || 0;
          res.resume();
          res.on('end', () => {
            if (status < 200 || status >= 300) {
              console.warn(`[Ollama] Background model sync returned HTTP ${status}.`);
              resolve(false);
              return;
            }
            resolve(true);
          });
        }
      );
      req.on('error', (err) => {
        console.warn(`[Ollama] Background model sync failed: ${err && err.code ? err.code : 'network_error'}`);
        resolve(false);
      });
      req.on('timeout', () => {
        req.destroy();
        console.warn('[Ollama] Background model sync timed out.');
        resolve(false);
      });
      req.write(payload);
      req.end();
    } catch {
      console.warn('[Ollama] Background model sync failed: invalid_request');
      resolve(false);
    }
  });
}

function showDesktopNotification({ title, body, silent }) {
  if (!Notification.isSupported()) {
    return false;
  }
  const { trayIcon } = getAppIcons();
  const note = new Notification({
    title,
    body,
    silent: Boolean(silent),
    icon: fs.existsSync(trayIcon) ? trayIcon : undefined,
  });
  note.on('click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  note.show();
  return true;
}

app.setName('Jarvis');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.jarvis.desktop');
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    audioMixer = new AudioMixerManager();
    audioMixer.on('changed', (snapshot) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('jarvis:audio-state-changed', snapshot);
      }
    });

    const installedBuild = getInstalledBuildInfo();
    updaterService = new UpdaterService({
      appVersion: app.getVersion(),
      currentBuildId: installedBuild.buildId,
      currentBuiltAt: installedBuild.builtAt,
      installMode: getInstallMode(),
      isDevMode: isDevMode(),
      userDataDir: app.getPath('userData'),
      platform: process.platform,
      arch: process.arch || 'x64',
    });
    updaterService.on('state-changed', (nextState) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('jarvis:updater-state-changed', nextState);
      }
    });

    browserManager = new JarvisBrowserManager({
      electron: { WebContentsView, session },
      getMainWindow: () => mainWindow,
      getDownloadsDir: () => app.getPath('downloads'),
      dataDir: getDataDir(),
    });
    browserManager.on('state-changed', (nextState) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('jarvis:browser-state-changed', nextState);
      }
    });

    ollamaRuntime = new OllamaRuntimeManager({
      endpoint: readConfiguredOllamaUrl(getDataDir()),
      startupTimeoutMs: 25000,
    });
    ollamaRuntime.on('state-changed', (nextState) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('jarvis:ollama-state-changed', nextState);
      }
    });

    screenRecorder = new ScreenRecorderManager({
      dataDir: getDataDir(),
      desktopCapturer,
      dialog,
      shell,
      screen,
      getMainWindow: () => mainWindow,
      platform: process.platform,
    });
    screenRecorder.on('state-changed', (nextState) => {
      updateTrayMenu(nextState?.activeSession?.status || null);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('jarvis:recorder-state-changed', nextState);
      }
    });

    registerIpcHandlers(ipcMain, {
      appName: 'Jarvis',
      appVersion: app.getVersion(),
      appBuildId: installedBuild.buildId,
      electronDir: ELECTRON_DIR,
      getLocalOrigin: () => backendManager?.activeUrl || null,
      getMainWindow: () => mainWindow,
      getStartupSnapshot: () => startupSnapshot,
      getDataDir,
      getInstallMode,
      isDevMode,
      getAudioMixer: () => audioMixer,
      getUpdater: () => updaterService,
      getBrowserManager: () => browserManager,
      getBrowserAutomation: () => {
        if (!browserAutomation) {
          browserAutomation = new BrowserAutomationController({
            getBrowserManager: () => browserManager,
            authSecret: backendManager?.browserAuthSecret || '',
            requireGrant: true,
          });
        } else if (backendManager?.browserAuthSecret) {
          browserAutomation.setAuthSecret(backendManager.browserAuthSecret);
        }
        return browserAutomation;
      },
      getOllamaRuntime: () => ollamaRuntime,
      getScreenRecorder: () => screenRecorder,
      onRecorderShutdownAck: (requestId, payload) => resolveShutdownAck(requestId, payload),
      openExternalReleaseUrl: async (url) => {
        if (!isTrustedGitHubHttpsUrl(url, { releasePageOnly: true })) {
          return { ok: false, error: 'Untrusted release URL blocked.' };
        }
        await shell.openExternal(url);
        return { ok: true };
      },
      retryStartup: () => bootBackend(),
      restartBackend: () => bootBackend(),
      openPath: async (dir) => {
        fs.mkdirSync(dir, { recursive: true });
        return shell.openPath(dir);
      },
      showNotification: (payload) => showDesktopNotification(payload),
      quitApp: async () => {
        await requestGracefulAppQuit('IPC quit request');
      },
    });

    createMainWindow();
    createTray();
    await bootBackend();
  });
}

app.on('before-quit', (event) => {
  if (shutdownController.isCleanupFinished()) return;

  const allowed = shutdownController.handleBeforeQuit(event, () => {
    if (updaterService) {
      updaterService.dispose();
      updaterService = null;
    }

    if (screenRecorder) {
      screenRecorder.dispose({ preservePartial: true });
      screenRecorder = null;
    }

    if (browserManager) {
      browserManager.dispose();
      browserManager = null;
    }

    if (audioMixer) {
      audioMixer.dispose();
      audioMixer = null;
    }

    if (tray) {
      tray.destroy();
      tray = null;
    }

    const activeOllama = ollamaRuntime;
    const activeBackend = backendManager;
    ollamaRuntime = null;
    backendManager = null;

    if (activeOllama || activeBackend) {
      event.preventDefault();
      shutdownController.setCleanupFinished(true);
      Promise.allSettled([
        activeOllama ? activeOllama.dispose() : Promise.resolve(),
        activeBackend ? activeBackend.stop() : Promise.resolve(),
      ]).finally(() => {
        app.exit(0);
      });
    } else {
      shutdownController.setCleanupFinished(true);
    }
  });
  if (!allowed) return;
});

app.on('window-all-closed', () => {
  shutdownController.setIsQuitting(true);
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
