const path = require('node:path');
const { fileURLToPath } = require('node:url');

const ALLOWED_LOCAL_PERMISSIONS = new Set(['media', 'notifications', 'audioCapture']);

function isAllowedLocalUrl(rawUrl, localOrigin) {
  if (!rawUrl || !localOrigin) return false;
  try {
    const target = new URL(rawUrl);
    const expected = new URL(localOrigin);
    return (
      target.origin === expected.origin &&
      (target.protocol === 'http:' || target.protocol === 'https:')
    );
  } catch {
    return false;
  }
}

function isAllowedElectronPageUrl(rawUrl, electronDir) {
  if (!rawUrl || !electronDir) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'file:') return false;
    const targetPath = path.resolve(fileURLToPath(parsed));
    const allowedPages = [
      path.resolve(electronDir, 'loading.html'),
      path.resolve(electronDir, 'error.html'),
    ];
    return allowedPages.includes(targetPath);
  } catch {
    return false;
  }
}

function isAllowedExternalUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function configureSessionSecurity(ses, getLocalOrigin) {
  if (!ses || typeof ses.setPermissionRequestHandler !== 'function') return;

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const originUrl = details?.requestingUrl || webContents?.getURL?.() || '';
    const localOrigin = getLocalOrigin();
    const allowed =
      Boolean(localOrigin) &&
      isAllowedLocalUrl(originUrl, localOrigin) &&
      ALLOWED_LOCAL_PERMISSIONS.has(permission);
    callback(allowed);
  });

  if (typeof ses.setPermissionCheckHandler === 'function') {
    ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
      const localOrigin = getLocalOrigin();
      return (
        Boolean(localOrigin) &&
        isAllowedLocalUrl(requestingOrigin, localOrigin) &&
        ALLOWED_LOCAL_PERMISSIONS.has(permission)
      );
    });
  }

  // Never allow unguarded implicit display-capture prompts.
  // Screen recording uses explicit user-selected desktopCapturer sources via trusted IPC.
  if (typeof ses.setDisplayMediaRequestHandler === 'function') {
    ses.setDisplayMediaRequestHandler((_request, callback) => {
      callback({});
    });
  }
}

function attachNavigationGuards(win, options) {
  const { getLocalOrigin, electronDir, openExternal } = options;
  const webContents = win.webContents;

  webContents.setWindowOpenHandler(({ url }) => {
    const localOrigin = getLocalOrigin();
    if (!isAllowedLocalUrl(url, localOrigin) && isAllowedExternalUrl(url)) {
      Promise.resolve(openExternal(url)).catch(() => {});
    }
    return { action: 'deny' };
  });

  webContents.on('will-navigate', (event, url) => {
    const localOrigin = getLocalOrigin();
    if (isAllowedLocalUrl(url, localOrigin) || isAllowedElectronPageUrl(url, electronDir)) {
      return;
    }
    event.preventDefault();
    if (isAllowedExternalUrl(url)) {
      Promise.resolve(openExternal(url)).catch(() => {});
    }
  });

  webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
}

module.exports = {
  ALLOWED_LOCAL_PERMISSIONS,
  isAllowedLocalUrl,
  isAllowedElectronPageUrl,
  isAllowedExternalUrl,
  configureSessionSecurity,
  attachNavigationGuards,
};
