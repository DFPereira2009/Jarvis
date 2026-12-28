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
  browserNavigate: (input, tabId, options) => {
    const safeOptions =
      options && typeof options === 'object' && !Array.isArray(options) && typeof options.engineId === 'string'
        ? { engineId: options.engineId }
        : undefined;
    return ipcRenderer.invoke(
      'jarvis:browser-navigate',
      String(input || ''),
      typeof tabId === 'string' ? tabId : undefined,
      safeOptions
    );
  },
  browserSearch: (query, options) => {
    if (typeof query !== 'string' || !query.trim()) {
      return Promise.resolve({ ok: false, error: 'Search query cannot be empty.' });
    }
    const safeOptions =
      options && typeof options === 'object' && !Array.isArray(options)
        ? {
            engineId: typeof options.engineId === 'string' ? options.engineId : undefined,
            tabId: typeof options.tabId === 'string' ? options.tabId : undefined,
          }
        : undefined;
    return ipcRenderer.invoke('jarvis:browser-search', query, safeOptions);
  },
  browserSetDefaultSearchEngine: (engineId) => {
    if (typeof engineId !== 'string' || !engineId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid search engine ID.' });
    }
    return ipcRenderer.invoke('jarvis:browser-set-default-search-engine', engineId.trim());
  },
  browserAddSearchEngine: (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return Promise.resolve({ ok: false, error: 'Invalid custom search engine payload.' });
    }
    return ipcRenderer.invoke('jarvis:browser-add-search-engine', {
      name: typeof payload.name === 'string' ? payload.name : '',
      urlTemplate: typeof payload.urlTemplate === 'string' ? payload.urlTemplate : '',
    });
  },
  browserUpdateSearchEngine: (engineId, payload) => {
    if (typeof engineId !== 'string' || !engineId.trim() || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return Promise.resolve({ ok: false, error: 'Invalid custom search engine update payload.' });
    }
    return ipcRenderer.invoke('jarvis:browser-update-search-engine', engineId.trim(), {
      name: typeof payload.name === 'string' ? payload.name : undefined,
      urlTemplate: typeof payload.urlTemplate === 'string' ? payload.urlTemplate : undefined,
    });
  },
  browserDeleteSearchEngine: (engineId) => {
    if (typeof engineId !== 'string' || !engineId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid search engine ID.' });
    }
    return ipcRenderer.invoke('jarvis:browser-delete-search-engine', engineId.trim());
  },
  browserRestoreDefaultSearchEngines: (options) => {
    const safeOptions =
      options && typeof options === 'object' && !Array.isArray(options)
        ? { removeCustom: options.removeCustom === true, confirmed: options.confirmed === true }
        : undefined;
    return ipcRenderer.invoke('jarvis:browser-restore-default-search-engines', safeOptions);
  },
  browserRepeatSearch: (entryId, tabId) => {
    if (typeof entryId !== 'string' || !entryId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid search history entry ID.' });
    }
    return ipcRenderer.invoke('jarvis:browser-repeat-search', entryId.trim(), typeof tabId === 'string' ? tabId : undefined);
  },
  browserRemoveSearchHistory: (entryId) => {
    if (typeof entryId !== 'string' || !entryId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid search history entry ID.' });
    }
    return ipcRenderer.invoke('jarvis:browser-remove-search-history', entryId.trim());
  },
  browserClearSearchHistory: () => ipcRenderer.invoke('jarvis:browser-clear-search-history'),
  browserGoBack: (tabId) => ipcRenderer.invoke('jarvis:browser-go-back', typeof tabId === 'string' ? tabId : undefined),
  browserGoForward: (tabId) => ipcRenderer.invoke('jarvis:browser-go-forward', typeof tabId === 'string' ? tabId : undefined),
  browserReload: (tabId) => ipcRenderer.invoke('jarvis:browser-reload', typeof tabId === 'string' ? tabId : undefined),
  browserStop: (tabId) => ipcRenderer.invoke('jarvis:browser-stop', typeof tabId === 'string' ? tabId : undefined),
  browserToggleBookmark: (url, title) =>
    ipcRenderer.invoke('jarvis:browser-toggle-bookmark', String(url || ''), typeof title === 'string' ? title : undefined),
  browserRemoveBookmark: (bookmarkId) =>
    ipcRenderer.invoke('jarvis:browser-remove-bookmark', String(bookmarkId || '')),
  browserClearHistory: () => ipcRenderer.invoke('jarvis:browser-clear-history'),
  browserClearSessionData: (options) => {
    const safeOptions =
      options && typeof options === 'object' && !Array.isArray(options)
        ? { clearSearchHistory: options.clearSearchHistory === true }
        : undefined;
    return ipcRenderer.invoke('jarvis:browser-clear-session-data', safeOptions);
  },
  browserExtractActivePage: (options) => {
    if (options === undefined || options === null) {
      return ipcRenderer.invoke('jarvis:browser-extract-active-page');
    }
    if (typeof options !== 'object' || Array.isArray(options)) {
      return Promise.resolve({ ok: false, error: 'Invalid extraction options payload.' });
    }
    const safeOptions = {};
    if (options.scope === 'page' || options.scope === 'selection' || options.scope === 'metadata') {
      safeOptions.scope = options.scope;
    }
    if (typeof options.tabId === 'string' && options.tabId.trim()) {
      safeOptions.tabId = options.tabId.trim().slice(0, 120);
    }
    if (typeof options.maxChars === 'number' && Number.isFinite(options.maxChars)) {
      safeOptions.maxChars = Math.max(200, Math.min(48000, Math.floor(options.maxChars)));
    }
    return ipcRenderer.invoke('jarvis:browser-extract-active-page', safeOptions);
  },
  browserUpdateSettings: (patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return Promise.resolve({ ok: false, error: 'Invalid browser settings payload.' });
    }
    return ipcRenderer.invoke('jarvis:browser-update-settings', patch);
  },
  onBrowserStateChange: (cb) => subscribe('jarvis:browser-state-changed', cb),
  ollamaGetState: () => ipcRenderer.invoke('jarvis:ollama-get-state'),
  ollamaEnsureRunning: () => ipcRenderer.invoke('jarvis:ollama-ensure-running'),
  ollamaRefreshModels: () => ipcRenderer.invoke('jarvis:ollama-refresh-models'),
  ollamaStopOwned: () => ipcRenderer.invoke('jarvis:ollama-stop-owned'),
  ollamaSetEndpoint: (endpoint) => {
    if (typeof endpoint !== 'string' || !/^https?:\/\//i.test(endpoint.trim())) {
      return Promise.resolve({ ok: false, error: 'Ollama endpoint must be a valid http:// or https:// URL.' });
    }
    return ipcRenderer.invoke('jarvis:ollama-set-endpoint', endpoint.trim());
  },
  onOllamaStateChange: (cb) => subscribe('jarvis:ollama-state-changed', cb),
  // Native Screen Recording & Capture
  recorderGetState: () => ipcRenderer.invoke('jarvis:recorder-get-state'),
  recorderListSources: (options) => {
    const safeOptions =
      options && typeof options === 'object' && !Array.isArray(options)
        ? {
            types: Array.isArray(options.types)
              ? options.types.filter((t) => t === 'screen' || t === 'window')
              : ['screen', 'window'],
            thumbnailWidth: Number.isFinite(options.thumbnailWidth) ? Math.floor(options.thumbnailWidth) : undefined,
            thumbnailHeight: Number.isFinite(options.thumbnailHeight) ? Math.floor(options.thumbnailHeight) : undefined,
          }
        : undefined;
    return ipcRenderer.invoke('jarvis:recorder-list-sources', safeOptions);
  },
  recorderStartSession: (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return Promise.resolve({ ok: false, error: 'Invalid recording session payload.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-start-session', {
      sourceId: typeof payload.sourceId === 'string' ? payload.sourceId : '',
      sourceType: payload.sourceType === 'window' ? 'window' : 'screen',
      sourceName: typeof payload.sourceName === 'string' ? payload.sourceName : '',
      fileName: typeof payload.fileName === 'string' ? payload.fileName : undefined,
      mimeType: typeof payload.mimeType === 'string' ? payload.mimeType : undefined,
      qualityPreset: typeof payload.qualityPreset === 'string' ? payload.qualityPreset : undefined,
      width: Number.isFinite(payload.width) ? Math.floor(payload.width) : undefined,
      height: Number.isFinite(payload.height) ? Math.floor(payload.height) : undefined,
      fps: Number.isFinite(payload.fps) ? Math.floor(payload.fps) : undefined,
      includeMic: Boolean(payload.includeMic),
      includeSystemAudio: Boolean(payload.includeSystemAudio),
    });
  },
  recorderAppendChunk: (sessionId, chunk) => {
    if (typeof sessionId !== 'string' || !sessionId.trim() || !(chunk instanceof Uint8Array || chunk instanceof ArrayBuffer)) {
      return Promise.resolve({ ok: false, error: 'Invalid recording chunk payload.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-append-chunk', sessionId.trim(), chunk);
  },
  recorderPauseSession: (sessionId) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid recording session ID.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-pause-session', sessionId.trim());
  },
  recorderResumeSession: (sessionId) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid recording session ID.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-resume-session', sessionId.trim());
  },
  recorderStopSession: (sessionId) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid recording session ID.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-stop-session', sessionId.trim());
  },
  recorderAbortSession: (sessionId, reason) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid recording session ID.' });
    }
    return ipcRenderer.invoke(
      'jarvis:recorder-abort-session',
      sessionId.trim(),
      typeof reason === 'string' ? reason : undefined
    );
  },
  recorderSaveScreenshot: (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.dataUrl !== 'string') {
      return Promise.resolve({ ok: false, error: 'Invalid screenshot payload.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-save-screenshot', {
      dataUrl: payload.dataUrl,
      fileName: typeof payload.fileName === 'string' ? payload.fileName : undefined,
      sourceName: typeof payload.sourceName === 'string' ? payload.sourceName : undefined,
      sourceType: payload.sourceType === 'window' ? 'window' : 'screen',
      width: Number.isFinite(payload.width) ? Math.floor(payload.width) : undefined,
      height: Number.isFinite(payload.height) ? Math.floor(payload.height) : undefined,
    });
  },
  recorderRename: (recordingId, newName) => {
    if (typeof recordingId !== 'string' || !recordingId.trim() || typeof newName !== 'string' || !newName.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid rename payload.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-rename', recordingId.trim(), newName.trim());
  },
  recorderReadChunk: (recordingId, offset, length) => {
    if (typeof recordingId !== 'string' || !recordingId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid recording ID.' });
    }
    return ipcRenderer.invoke(
      'jarvis:recorder-read-chunk',
      recordingId.trim(),
      Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0,
      Number.isFinite(length) ? Math.max(1, Math.floor(length)) : 1024 * 1024
    );
  },
  recorderExport: (recordingId) => {
    if (typeof recordingId !== 'string' || !recordingId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid recording ID.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-export', recordingId.trim());
  },
  recorderReveal: (recordingId) => {
    if (typeof recordingId !== 'string' || !recordingId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid recording ID.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-reveal', recordingId.trim());
  },
  recorderOpen: (recordingId) => {
    if (typeof recordingId !== 'string' || !recordingId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid recording ID.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-open', recordingId.trim());
  },
  recorderOpenFolder: () => ipcRenderer.invoke('jarvis:recorder-open-folder'),
  recorderDelete: (recordingId, confirmed) => {
    if (confirmed !== true) {
      return Promise.resolve({ ok: false, error: 'Explicit confirmation is required before deleting a recording.' });
    }
    if (typeof recordingId !== 'string' || !recordingId.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid recording ID.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-delete', recordingId.trim(), true);
  },
  recorderRecoverPartial: (fileName) => {
    if (typeof fileName !== 'string' || !fileName.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid partial recording filename.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-recover-partial', fileName.trim());
  },
  recorderDeletePartial: (fileName, confirmed) => {
    if (confirmed !== true) {
      return Promise.resolve({ ok: false, error: 'Explicit confirmation is required before deleting a temporary recording.' });
    }
    if (typeof fileName !== 'string' || !fileName.trim()) {
      return Promise.resolve({ ok: false, error: 'Invalid partial recording filename.' });
    }
    return ipcRenderer.invoke('jarvis:recorder-delete-partial', fileName.trim(), true);
  },
  recorderReindexOrphans: () => ipcRenderer.invoke('jarvis:recorder-reindex-orphans'),
  onRecorderShutdownRequest: (cb) => subscribe('jarvis:recorder-shutdown-request', cb),
  recorderShutdownAck: (requestId, payload) => {
    if (typeof requestId !== 'string' || !requestId.trim()) {
      return Promise.resolve({ ok: false });
    }
    return ipcRenderer.invoke('jarvis:recorder-shutdown-ack', requestId.trim(), payload);
  },
  onRecorderStateChange: (cb) => subscribe('jarvis:recorder-state-changed', cb),
  browserCaptureViewport: (options) =>
    ipcRenderer.invoke('jarvis:browser-capture', options && typeof options === 'object' ? options : {}),
  browserAutomateAction: (action, target, authGrant) =>
    ipcRenderer.invoke(
      'jarvis:browser-automate-action',
      action && typeof action === 'object' ? action : {},
      target && typeof target === 'object' ? target : {},
      authGrant && typeof authGrant === 'object' ? authGrant : undefined
    ),
  browserAutomateEmergencyStop: (engaged, reason, recoveryGrant) =>
    ipcRenderer.invoke(
      'jarvis:browser-automate-estop',
      Boolean(engaged),
      typeof reason === 'string' ? reason : undefined,
      recoveryGrant && typeof recoveryGrant === 'object' ? recoveryGrant : undefined
    ),
  browserAutomateStatus: () => ipcRenderer.invoke('jarvis:browser-automate-status'),
  desktopAutomationStatus: () => ipcRenderer.invoke('jarvis:desktop-automation-status'),
}));
