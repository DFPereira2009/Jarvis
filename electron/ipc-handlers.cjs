const { isAllowedLocalUrl, isAllowedElectronPageUrl } = require('./security.cjs');

const VALID_WINDOW_ACTIONS = new Set(['minimize', 'maximize', 'restore', 'close']);

function sanitizeText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, maxLength);
}

function validateNotifyPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, error: 'Notification payload must be an object.' };
  }
  const title = sanitizeText(raw.title, 100);
  const body = sanitizeText(raw.body, 500);
  if (!title || !body) {
    return { valid: false, error: 'Notification title and body are required.' };
  }
  return {
    valid: true,
    value: {
      title,
      body,
      silent: Boolean(raw.silent),
    },
  };
}

function validateWindowAction(action) {
  if (typeof action !== 'string' || !VALID_WINDOW_ACTIONS.has(action)) {
    return { valid: false, error: 'Unsupported window control action.' };
  }
  return { valid: true, value: action };
}

function isTrustedSender(event, { getLocalOrigin, electronDir }) {
  const frameUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
  const localOrigin = getLocalOrigin();
  return (
    (Boolean(localOrigin) && isAllowedLocalUrl(frameUrl, localOrigin)) ||
    isAllowedElectronPageUrl(frameUrl, electronDir)
  );
}

function createIpcHandlers(deps) {
  const {
    appName = 'Jarvis',
    appVersion = '1.0.0',
    electronDir,
    getLocalOrigin,
    getMainWindow,
    getStartupSnapshot,
    getDataDir,
    getInstallMode,
    isDevMode,
    retryStartup,
    restartBackend,
    openPath,
    showNotification,
    quitApp,
  } = deps;

  let lastNotifyAt = 0;

  function assertTrusted(event) {
    if (!isTrustedSender(event, { getLocalOrigin, electronDir })) {
      throw new Error('Unauthorized IPC sender origin');
    }
  }

  return {
    'jarvis:get-app-info': async (event) => {
      assertTrusted(event);
      return {
        name: appName,
        version: appVersion,
        platform: process.platform,
        arch: process.arch,
        isDev: Boolean(isDevMode()),
        installMode: typeof getInstallMode === 'function' ? getInstallMode() : 'installed',
        dataDir: getDataDir(),
        localOrigin: getLocalOrigin(),
      };
    },

    'jarvis:get-startup-status': async (event) => {
      assertTrusted(event);
      return getStartupSnapshot();
    },

    'jarvis:retry-startup': async (event) => {
      assertTrusted(event);
      return retryStartup();
    },

    'jarvis:restart-backend': async (event) => {
      assertTrusted(event);
      return restartBackend();
    },

    'jarvis:open-data-folder': async (event) => {
      assertTrusted(event);
      const dir = getDataDir();
      const err = await openPath(dir);
      return { ok: !err, error: err || undefined };
    },

    'jarvis:notify': async (event, rawPayload) => {
      assertTrusted(event);
      const validated = validateNotifyPayload(rawPayload);
      if (!validated.valid) {
        return { ok: false, shown: false, error: validated.error };
      }
      const now = Date.now();
      if (now - lastNotifyAt < 1500) {
        return { ok: true, shown: false, throttled: true };
      }
      lastNotifyAt = now;
      const shown = await showNotification(validated.value);
      return { ok: true, shown: Boolean(shown) };
    },

    'jarvis:window-control': async (event, rawAction) => {
      assertTrusted(event);
      const validated = validateWindowAction(rawAction);
      if (!validated.valid) {
        return { ok: false, error: validated.error };
      }
      const win = getMainWindow();
      if (!win || win.isDestroyed()) {
        return { ok: false, error: 'Window unavailable' };
      }
      switch (validated.value) {
        case 'minimize':
          win.minimize();
          break;
        case 'maximize':
          if (win.isMaximized()) {
            win.unmaximize();
          } else {
            win.maximize();
          }
          break;
        case 'restore':
          if (win.isMinimized()) win.restore();
          if (win.isMaximized()) win.unmaximize();
          break;
        case 'close':
          win.close();
          break;
      }
      return {
        ok: true,
        isMaximized: !win.isDestroyed() ? win.isMaximized() : false,
      };
    },

    'jarvis:get-window-state': async (event) => {
      assertTrusted(event);
      const win = getMainWindow();
      if (!win || win.isDestroyed()) {
        return { isMaximized: false, isMinimized: false, isFocused: false };
      }
      return {
        isMaximized: win.isMaximized(),
        isMinimized: win.isMinimized(),
        isFocused: win.isFocused(),
      };
    },

    'jarvis:quit-app': async (event) => {
      assertTrusted(event);
      await quitApp();
    },
  };
}

function registerIpcHandlers(ipcMain, deps) {
  const handlers = createIpcHandlers(deps);
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, handler);
  }
  return handlers;
}

module.exports = {
  VALID_WINDOW_ACTIONS,
  validateNotifyPayload,
  validateWindowAction,
  isTrustedSender,
  createIpcHandlers,
  registerIpcHandlers,
};
