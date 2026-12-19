const { contextBridge, ipcRenderer } = require('electron');

const VALID_WINDOW_ACTIONS = new Set(['minimize', 'maximize', 'restore', 'close']);

function subscribe(channel, callback) {
  if (typeof callback !== 'function') {
    return () => {};
  }
  const listener = (_event, payload) => {
    callback(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('jarvisDesktop', Object.freeze({
  isDesktop: true,
  platform: process.platform,
  getAppInfo: () => ipcRenderer.invoke('jarvis:get-app-info'),
  getStartupStatus: () => ipcRenderer.invoke('jarvis:get-startup-status'),
  retryStartup: () => ipcRenderer.invoke('jarvis:retry-startup'),
  restartBackend: () => ipcRenderer.invoke('jarvis:restart-backend'),
  openDataFolder: () => ipcRenderer.invoke('jarvis:open-data-folder'),
  notify: (payload) => {
    if (!payload || typeof payload !== 'object') {
      return Promise.resolve({ ok: false, shown: false, error: 'Invalid notification payload' });
    }
    return ipcRenderer.invoke('jarvis:notify', {
      title: typeof payload.title === 'string' ? payload.title : '',
      body: typeof payload.body === 'string' ? payload.body : '',
      silent: Boolean(payload.silent),
    });
  },
  windowControl: (action) => {
    if (!VALID_WINDOW_ACTIONS.has(action)) {
      return Promise.resolve({ ok: false, error: 'Invalid window action' });
    }
    return ipcRenderer.invoke('jarvis:window-control', action);
  },
  getWindowState: () => ipcRenderer.invoke('jarvis:get-window-state'),
  quitApp: () => ipcRenderer.invoke('jarvis:quit-app'),
  onStartupStatus: (cb) => subscribe('jarvis:startup-status', cb),
  onWindowStateChange: (cb) => subscribe('jarvis:window-state-changed', cb),
}));
