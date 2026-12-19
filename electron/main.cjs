const { app, BrowserWindow, Tray, Menu, nativeImage, dialog, shell } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');

let mainWindow = null;
let tray = null;
let serverProcess = null;
let activePort = 3000;
let isQuitting = false;
const serverLogs = [];

function recordServerLog(prefix, chunk) {
  const line = `${prefix} ${String(chunk).trim()}`;
  serverLogs.push(line);
  if (serverLogs.length > 40) {
    serverLogs.shift();
  }
  return line;
}

function resolveAssetPath(filename, devRelative) {
  return app.isPackaged
    ? path.join(process.resourcesPath, filename)
    : path.resolve(__dirname, devRelative);
}

function getDataDir() {
  const newDir = path.join(app.getPath('userData'), 'data');
  const legacyDir = path.join(app.getPath('appData'), 'OpenJarvis', 'data');
  if (!fs.existsSync(newDir) && fs.existsSync(legacyDir)) {
    return legacyDir;
  }
  return newDir;
}

function findFreePort(startPort) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(findFreePort(startPort + 1)));
    tester.once('listening', () => {
      const addr = tester.address();
      const port = typeof addr === 'object' && addr ? addr.port : startPort;
      tester.close(() => resolve(port));
    });
    tester.listen(startPort, '127.0.0.1');
  });
}

function waitForServer(port, timeoutMs = 20000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const probe = () => {
      if (serverProcess && serverProcess.exitCode !== null) {
        const tail = serverLogs.slice(-8).join('\n') || 'Server exited unexpectedly.';
        reject(new Error(`Jarvis local server stopped during startup (code ${serverProcess.exitCode}).\n\n${tail}`));
        return;
      }

      const req = http.get(`http://127.0.0.1:${port}/api/system/metrics`, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else {
          retry();
        }
      });
      req.on('error', retry);
      req.setTimeout(1000, () => {
        req.destroy();
        retry();
      });
    };

    const retry = () => {
      if (Date.now() - started > timeoutMs) {
        const tail = serverLogs.slice(-8).join('\n');
        reject(new Error(`Jarvis local server did not start in time.${tail ? `\n\n${tail}` : ''}`));
        return;
      }
      setTimeout(probe, 250);
    };

    probe();
  });
}

function startLocalServer(port) {
  const isPackaged = app.isPackaged;
  const serverEntry = isPackaged
    ? path.join(process.resourcesPath, 'app-server', 'server.mjs')
    : path.resolve(__dirname, '..', 'dist-server', 'server.mjs');
  const distDir = isPackaged
    ? path.join(process.resourcesPath, 'app-dist')
    : path.resolve(__dirname, '..', 'dist');
  const serverCwd = path.dirname(serverEntry);
  const dataDir = getDataDir();

  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Server bundle not found at ${serverEntry}. Run npm run build first.`);
  }
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Frontend build not found at ${distDir}. Run npm run build first.`);
  }

  fs.mkdirSync(dataDir, { recursive: true });

  serverProcess = spawn(process.execPath, [serverEntry], {
    cwd: serverCwd,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(port),
      OPENJARVIS_DIST_DIR: distDir,
      OPENJARVIS_DATA_DIR: dataDir,
    },
    stdio: 'pipe',
    windowsHide: true,
  });

  serverProcess.stdout.on('data', (chunk) => {
    console.log(recordServerLog('[Jarvis Server]', chunk));
  });
  serverProcess.stderr.on('data', (chunk) => {
    console.error(recordServerLog('[Jarvis Server Error]', chunk));
  });
  serverProcess.on('exit', (code) => {
    if (!isQuitting && code !== 0) {
      console.error(recordServerLog('[Jarvis Server Exit]', `code=${code}`));
    }
  });
}

function stopLocalServer() {
  if (serverProcess && !serverProcess.killed) {
    try {
      serverProcess.kill('SIGTERM');
    } catch {
      try {
        serverProcess.kill();
      } catch {
        // Ignore shutdown races
      }
    }
    serverProcess = null;
  }
}

function isAllowedExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function createWindow(port) {
  const localOrigin = `http://127.0.0.1:${port}`;
  const iconPng = resolveAssetPath('icon.png', '../public/pwa-512x512.png');
  const iconIco = resolveAssetPath('icon.ico', 'assets/icon.ico');
  const windowIcon = process.platform === 'win32' && fs.existsSync(iconIco) ? iconIco : iconPng;

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: '#040812',
    title: 'Jarvis',
    autoHideMenuBar: true,
    icon: fs.existsSync(windowIcon) ? windowIcon : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(localOrigin)) {
      return { action: 'allow' };
    }
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(localOrigin)) {
      event.preventDefault();
      if (isAllowedExternalUrl(url)) {
        shell.openExternal(url).catch(() => {});
      }
    }
  });

  mainWindow.loadURL(localOrigin);

  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const trayIconPath = fs.existsSync(iconPng) ? iconPng : windowIcon;
  if (fs.existsSync(trayIconPath) && !tray) {
    const img = nativeImage.createFromPath(trayIconPath).resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip('Jarvis');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: 'Open Jarvis',
          click: () => {
            if (mainWindow) {
              mainWindow.show();
              mainWindow.focus();
            }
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
          label: 'Quit',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ])
    );
    tray.on('double-click', () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  }
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.jarvis.desktop');
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      activePort = await findFreePort(3000);
      startLocalServer(activePort);
      await waitForServer(activePort);
      createWindow(activePort);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Failed to launch Jarvis desktop:', err);
      dialog.showErrorBox('Jarvis Startup Error', message);
      stopLocalServer();
      app.quit();
    }
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  stopLocalServer();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !tray) {
    app.quit();
  }
});
