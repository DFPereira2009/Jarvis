const { contextBridge, ipcRenderer } = require('electron');

const VALID_WINDOW_ACTIONS = new Set(['minimize', 'maximize', 'restore', 'close']);
const VALID_AUDIO_FLOWS = new Set(['render', 'capture']);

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
  getAudioState: () => ipcRenderer.invoke('jarvis:audio-get-state'),
  setMasterVolume: (volumePct) => {
    if (typeof volumePct !== 'number' || !Number.isFinite(volumePct)) {
      return Promise.resolve({ ok: false, error: 'Invalid master volume' });
    }
    return ipcRenderer.invoke('jarvis:audio-set-master-volume', volumePct);
  },
  setMasterMute: (muted) => {
    if (typeof muted !== 'boolean') {
      return Promise.resolve({ ok: false, error: 'Invalid mute flag' });
    }
    return ipcRenderer.invoke('jarvis:audio-set-master-mute', muted);
  },
  setDefaultAudioDevice: (flow, deviceId) => {
    if (!VALID_AUDIO_FLOWS.has(flow) || typeof deviceId !== 'string' || !deviceId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid audio device selection' });
    }
    return ipcRenderer.invoke('jarvis:audio-set-default-device', flow, deviceId);
  },
  setAudioSessionVolume: (sessionId, volumePct) => {
    if (typeof sessionId !== 'string' || !sessionId.trim() || typeof volumePct !== 'number' || !Number.isFinite(volumePct)) {
      return Promise.resolve({ ok: false, error: 'Invalid audio session volume' });
    }
    return ipcRenderer.invoke('jarvis:audio-set-session-volume', sessionId, volumePct);
  },
  setAudioSessionMute: (sessionId, muted) => {
    if (typeof sessionId !== 'string' || !sessionId.trim() || typeof muted !== 'boolean') {
      return Promise.resolve({ ok: false, error: 'Invalid audio session mute' });
    }
    return ipcRenderer.invoke('jarvis:audio-set-session-mute', sessionId, muted);
  },
  onAudioStateChange: (cb) => subscribe('jarvis:audio-state-changed', cb),
  onStartupStatus: (cb) => subscribe('jarvis:startup-status', cb),
  onWindowStateChange: (cb) => subscribe('jarvis:window-state-changed', cb),
  getUpdateState: () => ipcRenderer.invoke('jarvis:updater-get-state'),
  checkForUpdates: () => ipcRenderer.invoke('jarvis:updater-check'),
  downloadUpdate: () => ipcRenderer.invoke('jarvis:updater-download'),
  cancelUpdateDownload: () => ipcRenderer.invoke('jarvis:updater-cancel'),
  installUpdate: (confirmed) => {
    if (confirmed !== true) {
      return Promise.resolve({ ok: false, error: 'Confirmation required before install.' });
    }
    return ipcRenderer.invoke('jarvis:updater-install', true);
  },
  setUpdatePrefs: (patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return Promise.resolve({ ok: false, error: 'Invalid preferences payload.' });
    }
    return ipcRenderer.invoke('jarvis:updater-set-prefs', patch);
  },
  openReleasePage: (url) => {
    if (typeof url !== 'string' || !url.startsWith('https://github.com/DFPereira2009/Jarvis/releases')) {
      return Promise.resolve({ ok: false, error: 'Untrusted release URL.' });
    }
    return ipcRenderer.invoke('jarvis:updater-open-release', url);
  },
  onUpdateStateChange: (cb) => subscribe('jarvis:updater-state-changed', cb),
  browserGetState: () => ipcRenderer.invoke('jarvis:browser-get-state'),
  browserSetVisible: (visible) => ipcRenderer.invoke('jarvis:browser-set-visible', Boolean(visible)),
  browserSetBounds: (bounds) => {
    if (!bounds || typeof bounds !== 'object') {
      return Promise.resolve({ ok: false, error: 'Invalid bounds payload.' });
    }
    return ipcRenderer.invoke('jarvis:browser-set-bounds', {
      x: Number(bounds.x) || 0,
      y: Number(bounds.y) || 0,
      width: Number(bounds.width) || 0,
      height: Number(bounds.height) || 0,
    });
  },
  browserCreateTab: (url, activate) =>
    ipcRenderer.invoke('jarvis:browser-create-tab', typeof url === 'string' ? url : undefined, activate !== false),
  browserCloseTab: (tabId) => ipcRenderer.invoke('jarvis:browser-close-tab', String(tabId || '')),
  browserSelectTab: (tabId) => ipcRenderer.invoke('jarvis:browser-select-tab', String(tabId || '')),
  browserNavigate: (input, tabId) =>
    ipcRenderer.invoke('jarvis:browser-navigate', String(input || ''), typeof tabId === 'string' ? tabId : undefined),
  browserGoBack: (tabId) => ipcRenderer.invoke('jarvis:browser-go-back', typeof tabId === 'string' ? tabId : undefined),
  browserGoForward: (tabId) => ipcRenderer.invoke('jarvis:browser-go-forward', typeof tabId === 'string' ? tabId : undefined),
  browserReload: (tabId) => ipcRenderer.invoke('jarvis:browser-reload', typeof tabId === 'string' ? tabId : undefined),
  browserStop: (tabId) => ipcRenderer.invoke('jarvis:browser-stop', typeof tabId === 'string' ? tabId : undefined),
  browserToggleBookmark: (url, title) =>
    ipcRenderer.invoke('jarvis:browser-toggle-bookmark', String(url || ''), typeof title === 'string' ? title : undefined),
  browserRemoveBookmark: (bookmarkId) =>
    ipcRenderer.invoke('jarvis:browser-remove-bookmark', String(bookmarkId || '')),
  browserClearHistory: () => ipcRenderer.invoke('jarvis:browser-clear-history'),
  browserClearSessionData: () => ipcRenderer.invoke('jarvis:browser-clear-session-data'),
  browserExtractActivePage: () => ipcRenderer.invoke('jarvis:browser-extract-active-page'),
  browserUpdateSettings: (patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return Promise.resolve({ ok: false, error: 'Invalid browser settings payload.' });
    }
    return ipcRenderer.invoke('jarvis:browser-update-settings', patch);
  },
  onBrowserStateChange: (cb) => subscribe('jarvis:browser-state-changed', cb),
}));
