const { isAllowedLocalUrl, isAllowedElectronPageUrl } = require('./security.cjs');
const {
  createUnsupportedSnapshot,
  validateAudioFlow,
  validateVolumePct,
  validateBooleanFlag,
  validateAudioDeviceId,
  validateAudioSessionId,
} = require('./audio-mixer.cjs');
const {
  OFFICIAL_REPO_SLUG,
  DEFAULT_PREFS,
  isTrustedGitHubHttpsUrl,
} = require('./updater.cjs');
const { DEFAULT_OLLAMA_ENDPOINT, normalizeOllamaEndpoint } = require('./ollama-runtime.cjs');
const { DEFAULT_SEARCH_ENGINE_ID, BUILT_IN_SEARCH_ENGINES, validateSearchUrlTemplate } = require('./browser-manager.cjs');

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
    appVersion = require('./package.json').version,
    appBuildId = null,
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
    getAudioMixer,
    getUpdater,
    getBrowserManager,
    getBrowserAutomation,
    getOllamaRuntime,
    getScreenRecorder,
    onRecorderShutdownAck,
    openExternalReleaseUrl,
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
        buildId: appBuildId,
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

    'jarvis:audio-get-state': async (event) => {
      assertTrusted(event);
      const mixer = typeof getAudioMixer === 'function' ? getAudioMixer() : null;
      if (!mixer) {
        return createUnsupportedSnapshot(process.platform, 'Native audio mixer is not initialized.');
      }
      mixer.startMonitoring?.();
      return mixer.getSnapshot();
    },

    'jarvis:audio-set-master-volume': async (event, rawVolumePct) => {
      assertTrusted(event);
      const valid = validateVolumePct(rawVolumePct);
      if (!valid.valid) return { ok: false, error: valid.error };
      const mixer = typeof getAudioMixer === 'function' ? getAudioMixer() : null;
      if (!mixer) return { ok: false, error: 'Native audio mixer unavailable.' };
      return mixer.setMasterVolume(valid.value);
    },

    'jarvis:audio-set-master-mute': async (event, rawMuted) => {
      assertTrusted(event);
      const valid = validateBooleanFlag(rawMuted, 'Muted');
      if (!valid.valid) return { ok: false, error: valid.error };
      const mixer = typeof getAudioMixer === 'function' ? getAudioMixer() : null;
      if (!mixer) return { ok: false, error: 'Native audio mixer unavailable.' };
      return mixer.setMasterMute(valid.value);
    },

    'jarvis:audio-set-default-device': async (event, rawFlow, rawDeviceId) => {
      assertTrusted(event);
      const validFlow = validateAudioFlow(rawFlow);
      if (!validFlow.valid) return { ok: false, error: validFlow.error };
      const validDeviceId = validateAudioDeviceId(rawDeviceId);
      if (!validDeviceId.valid) return { ok: false, error: validDeviceId.error };
      const mixer = typeof getAudioMixer === 'function' ? getAudioMixer() : null;
      if (!mixer) return { ok: false, error: 'Native audio mixer unavailable.' };
      return mixer.setDefaultDevice(validFlow.value, validDeviceId.value);
    },

    'jarvis:audio-set-session-volume': async (event, rawSessionId, rawVolumePct) => {
      assertTrusted(event);
      const validSession = validateAudioSessionId(rawSessionId);
      if (!validSession.valid) return { ok: false, error: validSession.error };
      const validVol = validateVolumePct(rawVolumePct);
      if (!validVol.valid) return { ok: false, error: validVol.error };
      const mixer = typeof getAudioMixer === 'function' ? getAudioMixer() : null;
      if (!mixer) return { ok: false, error: 'Native audio mixer unavailable.' };
      return mixer.setSessionVolume(validSession.value, validVol.value);
    },

    'jarvis:audio-set-session-mute': async (event, rawSessionId, rawMuted) => {
      assertTrusted(event);
      const validSession = validateAudioSessionId(rawSessionId);
      if (!validSession.valid) return { ok: false, error: validSession.error };
      const validMute = validateBooleanFlag(rawMuted, 'Muted');
      if (!validMute.valid) return { ok: false, error: validMute.error };
      const mixer = typeof getAudioMixer === 'function' ? getAudioMixer() : null;
      if (!mixer) return { ok: false, error: 'Native audio mixer unavailable.' };
      return mixer.setSessionMute(validSession.value, validMute.value);
    },

    'jarvis:updater-get-state': async (event) => {
      assertTrusted(event);
      const updater = typeof getUpdater === 'function' ? getUpdater() : null;
      if (!updater) {
        return {
          status: 'dev-disabled',
          currentVersion: appVersion,
          currentBuildId: appBuildId,
          installMode: isDevMode() ? 'development' : 'installed',
          canAutoInstall: false,
          repository: OFFICIAL_REPO_SLUG,
          latestRelease: null,
          versionComparison: 'none',
          buildComparison: 'unknown',
          progress: null,
          lastCheckedAt: null,
          downloadedFilePath: null,
          integrityVerified: false,
          error: null,
          recoveryHint: 'Updater service is unavailable.',
          justUpdatedFrom: null,
          prefs: { ...DEFAULT_PREFS },
        };
      }
      return updater.getState();
    },

    'jarvis:updater-check': async (event) => {
      assertTrusted(event);
      const updater = typeof getUpdater === 'function' ? getUpdater() : null;
      if (!updater) return { ok: false, error: 'Updater service unavailable.' };
      return updater.checkForUpdates();
    },

    'jarvis:updater-download': async (event) => {
      assertTrusted(event);
      const updater = typeof getUpdater === 'function' ? getUpdater() : null;
      if (!updater) return { ok: false, error: 'Updater service unavailable.' };
      return updater.downloadUpdate();
    },

    'jarvis:updater-cancel': async (event) => {
      assertTrusted(event);
      const updater = typeof getUpdater === 'function' ? getUpdater() : null;
      if (!updater) return { ok: false, error: 'Updater service unavailable.' };
      return updater.cancelDownload();
    },

    'jarvis:updater-install': async (event, rawConfirmed) => {
      assertTrusted(event);
      if (rawConfirmed !== true) {
        return { ok: false, error: 'Explicit confirmation is required to install and restart.' };
      }
      const updater = typeof getUpdater === 'function' ? getUpdater() : null;
      if (!updater) return { ok: false, error: 'Updater service unavailable.' };
      return updater.installUpdate(true);
    },

    'jarvis:updater-set-prefs': async (event, rawPatch) => {
      assertTrusted(event);
      const updater = typeof getUpdater === 'function' ? getUpdater() : null;
      if (!updater) return { ok: false, error: 'Updater service unavailable.' };
      return updater.setPrefs(rawPatch);
    },

    'jarvis:updater-open-release': async (event, rawUrl) => {
      assertTrusted(event);
      if (typeof rawUrl !== 'string' || !isTrustedGitHubHttpsUrl(rawUrl, { releasePageOnly: true })) {
        return { ok: false, error: 'Only official GitHub Releases HTTPS URLs are permitted.' };
      }
      if (typeof openExternalReleaseUrl !== 'function') {
        return { ok: false, error: 'External URL opener is unavailable.' };
      }
      return openExternalReleaseUrl(rawUrl);
    },

    'jarvis:browser-get-state': async (event) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) {
        return {
          supported: false,
          partition: 'persist:jarvis-browser',
          activeTabId: null,
          tabs: [],
          bookmarks: [],
          history: [],
          searchHistory: [],
          downloads: [],
          visible: false,
          homeUrl: 'https://duckduckgo.com',
          defaultSearchEngineId: DEFAULT_SEARCH_ENGINE_ID,
          searchEngineUrl: 'https://duckduckgo.com/?q={query}',
          searchEngines: BUILT_IN_SEARCH_ENGINES.map((engine) => ({ ...engine })),
        };
      }
      return browser.getState();
    },

    'jarvis:browser-set-visible': async (event, visible) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.setVisible(Boolean(visible));
    },

    'jarvis:browser-set-bounds': async (event, bounds) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.setBounds(bounds);
    },

    'jarvis:browser-create-tab': async (event, rawUrl, activate) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.createTab(typeof rawUrl === 'string' ? rawUrl : undefined, activate !== false);
    },

    'jarvis:browser-close-tab': async (event, tabId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof tabId !== 'string' || !tabId) return { ok: false, error: 'Invalid tab id.' };
      return browser.closeTab(tabId);
    },

    'jarvis:browser-select-tab': async (event, tabId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof tabId !== 'string' || !tabId) return { ok: false, error: 'Invalid tab id.' };
      return browser.selectTab(tabId);
    },

    'jarvis:browser-navigate': async (event, rawInput, tabId, rawOptions) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof rawInput !== 'string') return { ok: false, error: 'Invalid URL or query.' };
      const options =
        rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions) && typeof rawOptions.engineId === 'string'
          ? { engineId: rawOptions.engineId }
          : undefined;
      return browser.navigate(rawInput, typeof tabId === 'string' ? tabId : undefined, options);
    },

    'jarvis:browser-search': async (event, rawQuery, rawOptions) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof rawQuery !== 'string' || !rawQuery.trim()) {
        return { ok: false, error: 'Search query cannot be empty.' };
      }
      const options = {};
      if (rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)) {
        if (typeof rawOptions.engineId === 'string' && rawOptions.engineId.trim()) {
          options.engineId = rawOptions.engineId.trim();
        }
        if (typeof rawOptions.tabId === 'string' && rawOptions.tabId.trim()) {
          options.tabId = rawOptions.tabId.trim();
        }
      }
      return browser.search(rawQuery, options);
    },

    'jarvis:browser-set-default-search-engine': async (event, engineId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof engineId !== 'string' || !engineId.trim()) {
        return { ok: false, error: 'Invalid search engine ID.' };
      }
      return browser.setDefaultSearchEngine(engineId.trim());
    },

    'jarvis:browser-add-search-engine': async (event, rawPayload) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
        return { ok: false, error: 'Invalid custom search engine payload.' };
      }
      if (typeof rawPayload.name !== 'string' || typeof rawPayload.urlTemplate !== 'string') {
        return { ok: false, error: 'Display name and URL template are required.' };
      }
      return browser.addCustomSearchEngine({
        name: rawPayload.name,
        urlTemplate: rawPayload.urlTemplate,
      });
    },

    'jarvis:browser-update-search-engine': async (event, engineId, rawPayload) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof engineId !== 'string' || !engineId.trim()) {
        return { ok: false, error: 'Invalid search engine ID.' };
      }
      if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
        return { ok: false, error: 'Invalid custom search engine payload.' };
      }
      const patch = {};
      if (rawPayload.name !== undefined) {
        if (typeof rawPayload.name !== 'string') return { ok: false, error: 'Display name must be a string.' };
        patch.name = rawPayload.name;
      }
      if (rawPayload.urlTemplate !== undefined) {
        if (typeof rawPayload.urlTemplate !== 'string') return { ok: false, error: 'URL template must be a string.' };
        patch.urlTemplate = rawPayload.urlTemplate;
      }
      return browser.updateCustomSearchEngine(engineId.trim(), patch);
    },

    'jarvis:browser-delete-search-engine': async (event, engineId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof engineId !== 'string' || !engineId.trim()) {
        return { ok: false, error: 'Invalid search engine ID.' };
      }
      return browser.deleteCustomSearchEngine(engineId.trim());
    },

    'jarvis:browser-restore-default-search-engines': async (event, rawOptions) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      const options =
        rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
          ? { removeCustom: rawOptions.removeCustom === true, confirmed: rawOptions.confirmed === true }
          : {};
      return browser.restoreDefaultSearchEngines(options);
    },

    'jarvis:browser-repeat-search': async (event, entryId, tabId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof entryId !== 'string' || !entryId.trim()) {
        return { ok: false, error: 'Invalid search history entry ID.' };
      }
      return browser.repeatSearch(entryId.trim(), typeof tabId === 'string' ? tabId : undefined);
    },

    'jarvis:browser-remove-search-history': async (event, entryId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof entryId !== 'string' || !entryId.trim()) {
        return { ok: false, error: 'Invalid search history entry ID.' };
      }
      return browser.removeSearchHistoryEntry(entryId.trim());
    },

    'jarvis:browser-clear-search-history': async (event) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.clearSearchHistory();
    },

    'jarvis:browser-go-back': async (event, tabId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.goBack(typeof tabId === 'string' ? tabId : undefined);
    },

    'jarvis:browser-go-forward': async (event, tabId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.goForward(typeof tabId === 'string' ? tabId : undefined);
    },

    'jarvis:browser-reload': async (event, tabId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.reload(typeof tabId === 'string' ? tabId : undefined);
    },

    'jarvis:browser-stop': async (event, tabId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.stop(typeof tabId === 'string' ? tabId : undefined);
    },

    'jarvis:browser-toggle-bookmark': async (event, rawUrl, title) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.toggleBookmark(rawUrl, typeof title === 'string' ? title : undefined);
    },

    'jarvis:browser-remove-bookmark': async (event, bookmarkId) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (typeof bookmarkId !== 'string' || !bookmarkId) return { ok: false, error: 'Invalid bookmark id.' };
      return browser.removeBookmark(bookmarkId);
    },

    'jarvis:browser-clear-history': async (event) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      return browser.clearHistory();
    },

    'jarvis:browser-clear-session-data': async (event, rawOptions) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      const options =
        rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
          ? { clearSearchHistory: rawOptions.clearSearchHistory === true }
          : undefined;
      return browser.clearSessionData(options);
    },

    'jarvis:browser-extract-active-page': async (event, rawOptions) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (rawOptions === undefined || rawOptions === null) {
        return browser.extractActivePageContent();
      }
      if (typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
        return { ok: false, error: 'Invalid extraction options payload.' };
      }
      const cleanOptions = {};
      if (rawOptions.scope !== undefined) {
        if (rawOptions.scope !== 'page' && rawOptions.scope !== 'selection' && rawOptions.scope !== 'metadata') {
          return { ok: false, error: 'Invalid extraction scope. Use "page", "selection", or "metadata".' };
        }
        cleanOptions.scope = rawOptions.scope;
      }
      if (rawOptions.tabId !== undefined) {
        if (typeof rawOptions.tabId !== 'string' || !rawOptions.tabId.trim() || rawOptions.tabId.trim().length > 120) {
          return { ok: false, error: 'Invalid tabId.' };
        }
        cleanOptions.tabId = rawOptions.tabId.trim();
      }
      if (rawOptions.maxChars !== undefined) {
        const n = Number(rawOptions.maxChars);
        if (!Number.isFinite(n) || n < 200 || n > 48000) {
          return { ok: false, error: 'maxChars must be a number between 200 and 48000.' };
        }
        cleanOptions.maxChars = Math.floor(n);
      }
      return browser.extractActivePageContent(cleanOptions);
    },

    'jarvis:browser-update-settings': async (event, patch) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser) return { ok: false, error: 'Browser manager unavailable.' };
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, error: 'Invalid browser settings payload.' };
      }
      if (patch.searchEngineUrl !== undefined) {
        const tplCheck = validateSearchUrlTemplate(patch.searchEngineUrl);
        if (!tplCheck.ok) {
          return { ok: false, error: `Invalid search engine URL: ${tplCheck.error}` };
        }
      }
      return browser.updateSettings(patch);
    },

    'jarvis:ollama-get-state': async (event) => {
      assertTrusted(event);
      const runtime = typeof getOllamaRuntime === 'function' ? getOllamaRuntime() : null;
      if (!runtime) {
        return {
          status: 'not_installed',
          endpoint: DEFAULT_OLLAMA_ENDPOINT,
          isLoopback: true,
          binaryInstalled: false,
          binaryPath: null,
          modelsDir: '',
          ownership: 'none',
          managedPid: null,
          version: null,
          models: [],
          modelsCount: 0,
          error: 'Ollama runtime manager is unavailable.',
          guidance: 'Restart Jarvis Desktop to initialize local Ollama management.',
          lastCheckedAt: null,
          lastStartedAt: null,
          logs: [],
        };
      }
      return runtime.getState();
    },

    'jarvis:ollama-ensure-running': async (event) => {
      assertTrusted(event);
      const runtime = typeof getOllamaRuntime === 'function' ? getOllamaRuntime() : null;
      if (!runtime) {
        return { ok: false, error: 'Ollama runtime manager is unavailable.' };
      }
      return runtime.ensureRunning();
    },

    'jarvis:ollama-refresh-models': async (event) => {
      assertTrusted(event);
      const runtime = typeof getOllamaRuntime === 'function' ? getOllamaRuntime() : null;
      if (!runtime) {
        return { ok: false, error: 'Ollama runtime manager is unavailable.', models: [] };
      }
      return runtime.refreshModels();
    },

    'jarvis:ollama-stop-owned': async (event) => {
      assertTrusted(event);
      const runtime = typeof getOllamaRuntime === 'function' ? getOllamaRuntime() : null;
      if (!runtime) {
        return { ok: false, error: 'Ollama runtime manager is unavailable.' };
      }
      return runtime.stop();
    },

    'jarvis:ollama-set-endpoint': async (event, rawEndpoint) => {
      assertTrusted(event);
      const normalized = normalizeOllamaEndpoint(rawEndpoint);
      if (!normalized.ok) {
        return { ok: false, error: normalized.error };
      }
      const runtime = typeof getOllamaRuntime === 'function' ? getOllamaRuntime() : null;
      if (!runtime) {
        return { ok: false, error: 'Ollama runtime manager is unavailable.' };
      }
      return runtime.setEndpoint(normalized.endpoint);
    },

    'jarvis:recorder-get-state': async (event) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) {
        return {
          supported: false,
          platform: process.platform,
          capabilities: {
            screenCapture: false,
            windowCapture: false,
            multiMonitor: false,
            screenshot: false,
            microphoneAudio: false,
            systemAudioLoopback: false,
            systemAudioLoopbackNote: 'Screen recorder is unavailable in this session.',
            supportedFormat: 'webm',
            supportedCodecs: [],
            requiresExternalTools: false,
            localOnly: true,
            cloudUploadsEnabled: false,
            aiAutoSendEnabled: false,
          },
          recordingsDir: '',
          activeSession: null,
          recordings: [],
          indexWarning: null,
          pendingRecoveries: [],
        };
      }
      return recorder.getState();
    },

    'jarvis:recorder-list-sources': async (event, rawOptions) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) {
        return { ok: false, error: 'Screen recorder manager is unavailable.', sources: [] };
      }
      const cleanOptions =
        rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
          ? {
              types: Array.isArray(rawOptions.types)
                ? rawOptions.types.filter((t) => t === 'screen' || t === 'window')
                : ['screen', 'window'],
              thumbnailWidth: rawOptions.thumbnailWidth,
              thumbnailHeight: rawOptions.thumbnailHeight,
            }
          : {};
      return recorder.listSources(cleanOptions);
    },

    'jarvis:recorder-start-session': async (event, payload) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, error: 'Invalid recording session payload.' };
      }
      if (typeof recorder.verifySourceAndStartSession === 'function') {
        return recorder.verifySourceAndStartSession(payload);
      }
      return recorder.startSession(payload);
    },

    'jarvis:recorder-append-chunk': async (event, sessionId, chunk) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: 'Invalid recording session ID.' };
      }
      return recorder.appendChunk(sessionId.trim(), chunk);
    },

    'jarvis:recorder-pause-session': async (event, sessionId) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: 'Invalid recording session ID.' };
      }
      return recorder.pauseSession(sessionId.trim());
    },

    'jarvis:recorder-resume-session': async (event, sessionId) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: 'Invalid recording session ID.' };
      }
      return recorder.resumeSession(sessionId.trim());
    },

    'jarvis:recorder-stop-session': async (event, sessionId) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: 'Invalid recording session ID.' };
      }
      return recorder.stopSession(sessionId.trim());
    },

    'jarvis:recorder-abort-session': async (event, sessionId, reason) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (typeof sessionId !== 'string' || !sessionId.trim()) {
        return { ok: false, error: 'Invalid recording session ID.' };
      }
      return recorder.abortSession(sessionId.trim(), typeof reason === 'string' ? reason : undefined);
    },

    'jarvis:recorder-save-screenshot': async (event, payload) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, error: 'Invalid screenshot payload.' };
      }
      return recorder.saveScreenshot(payload);
    },

    'jarvis:recorder-rename': async (event, recordingId, newName) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      return recorder.renameRecording(recordingId, newName);
    },

    'jarvis:recorder-read-chunk': async (event, recordingId, offset, length) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      return recorder.readRecordingChunk(recordingId, offset, length);
    },

    'jarvis:recorder-export': async (event, recordingId) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      return recorder.exportRecording(recordingId);
    },

    'jarvis:recorder-reveal': async (event, recordingId) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      return recorder.revealRecording(recordingId);
    },

    'jarvis:recorder-open': async (event, recordingId) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      return recorder.openRecording(recordingId);
    },

    'jarvis:recorder-open-folder': async (event) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      return recorder.openRecordingsFolder();
    },

    'jarvis:recorder-delete': async (event, recordingId, confirmed) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (confirmed !== true) {
        return { ok: false, error: 'Explicit confirmation is required before deleting a recording.' };
      }
      return recorder.deleteRecording(recordingId, true);
    },

    'jarvis:recorder-recover-partial': async (event, fileName) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (typeof fileName !== 'string' || !fileName.trim()) {
        return { ok: false, error: 'Invalid partial recording filename.' };
      }
      return recorder.recoverPartialRecording(fileName.trim());
    },

    'jarvis:recorder-delete-partial': async (event, fileName, confirmed) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      if (confirmed !== true) {
        return { ok: false, error: 'Explicit confirmation is required before deleting a temporary recording.' };
      }
      if (typeof fileName !== 'string' || !fileName.trim()) {
        return { ok: false, error: 'Invalid partial recording filename.' };
      }
      return recorder.deletePartialRecording(fileName.trim(), true);
    },

    'jarvis:recorder-reindex-orphans': async (event) => {
      assertTrusted(event);
      const recorder = typeof getScreenRecorder === 'function' ? getScreenRecorder() : null;
      if (!recorder) return { ok: false, error: 'Screen recorder manager is unavailable.' };
      return recorder.reindexOrphans();
    },

    'jarvis:recorder-shutdown-ack': async (event, requestId, payload) => {
      assertTrusted(event);
      if (typeof requestId !== 'string' || !requestId.trim()) {
        return { ok: false };
      }
      if (typeof onRecorderShutdownAck === 'function') {
        const safePayload =
          payload && typeof payload === 'object' && !Array.isArray(payload)
            ? {
                ok: Boolean(payload.ok),
                status:
                  payload.status === 'stopped' || payload.status === 'idle' || payload.status === 'error'
                    ? payload.status
                    : 'error',
                bytesWritten: Number.isFinite(payload.bytesWritten) ? Math.max(0, Math.floor(payload.bytesWritten)) : undefined,
                error: typeof payload.error === 'string' ? sanitizeText(payload.error, 300) : undefined,
              }
            : { ok: false, status: 'error', error: 'Invalid acknowledgment payload.' };
        onRecorderShutdownAck(requestId.trim(), safePayload);
        return { ok: true };
      }
      return { ok: false };
    },

    'jarvis:browser-capture': async (event, options) => {
      assertTrusted(event);
      const browser = typeof getBrowserManager === 'function' ? getBrowserManager() : null;
      if (!browser || typeof browser.captureViewport !== 'function') {
        return { ok: false, error: 'Browser viewport capture is unavailable.' };
      }
      return browser.captureViewport(options && typeof options === 'object' ? options : {});
    },

    'jarvis:browser-automate-action': async (event, action, target, authGrant) => {
      assertTrusted(event);
      const controller = typeof getBrowserAutomation === 'function' ? getBrowserAutomation() : null;
      if (!controller) {
        return { ok: false, errorCode: 'tab_unavailable', error: 'Browser automation controller is unavailable.' };
      }
      return controller.executeAction(
        action && typeof action === 'object' ? action : {},
        target && typeof target === 'object' ? target : {},
        authGrant && typeof authGrant === 'object' ? authGrant : undefined
      );
    },

    'jarvis:browser-automate-estop': async (event, engaged, reason, recoveryGrant) => {
      assertTrusted(event);
      const controller = typeof getBrowserAutomation === 'function' ? getBrowserAutomation() : null;
      if (!controller) {
        return { ok: false, error: 'Browser automation controller is unavailable.' };
      }
      if (engaged) {
        const status = controller.engageEmergencyStop(
          typeof reason === 'string' ? reason : 'Emergency stop engaged via IPC.'
        );
        return { ok: true, status };
      }
      // Renderer cannot unlock Emergency Stop without a backend-signed single-use recovery grant (A2)
      const released = controller.releaseEmergencyStop({
        recoveryGrant: recoveryGrant && typeof recoveryGrant === 'object' ? recoveryGrant : undefined,
      });
      return {
        ok: Boolean(released.ok),
        error: released.error,
        status: released.status,
      };
    },

    'jarvis:browser-automate-status': async (event) => {
      assertTrusted(event);
      const controller = typeof getBrowserAutomation === 'function' ? getBrowserAutomation() : null;
      if (!controller) {
        return { ok: false, error: 'Browser automation controller is unavailable.' };
      }
      return { ok: true, status: controller.getSafetyStatus() };
    },

    'jarvis:desktop-automation-status': async (event) => {
      assertTrusted(event);
      const { getDesktopAutomationStatus } = require('./desktop-automation.cjs');
      return { ok: true, status: getDesktopAutomationStatus() };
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
