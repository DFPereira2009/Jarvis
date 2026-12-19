const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_WINDOW_STATE = Object.freeze({
  width: 1440,
  height: 900,
  minWidth: 960,
  minHeight: 680,
  isMaximized: false,
});

function isPointVisibleOnDisplays(bounds, displays) {
  if (!Array.isArray(displays) || displays.length === 0) return true;
  if (typeof bounds.x !== 'number' || typeof bounds.y !== 'number') return false;

  const right = bounds.x + bounds.width;
  const bottom = bounds.y + bounds.height;

  return displays.some((display) => {
    const area = display?.workArea || display?.bounds;
    if (!area) return false;
    const overlapX = Math.min(right, area.x + area.width) - Math.max(bounds.x, area.x);
    const overlapY = Math.min(bottom, area.y + area.height) - Math.max(bounds.y, area.y);
    return overlapX >= 160 && overlapY >= 100;
  });
}

function sanitizeWindowState(raw, displays = []) {
  const safe = {
    width: DEFAULT_WINDOW_STATE.width,
    height: DEFAULT_WINDOW_STATE.height,
    isMaximized: false,
  };

  if (!raw || typeof raw !== 'object') {
    return safe;
  }

  if (Number.isFinite(raw.width)) {
    safe.width = Math.max(
      DEFAULT_WINDOW_STATE.minWidth,
      Math.min(Math.round(raw.width), 7680)
    );
  }

  if (Number.isFinite(raw.height)) {
    safe.height = Math.max(
      DEFAULT_WINDOW_STATE.minHeight,
      Math.min(Math.round(raw.height), 4320)
    );
  }

  if (typeof raw.isMaximized === 'boolean') {
    safe.isMaximized = raw.isMaximized;
  }

  if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
    const candidate = {
      x: Math.round(raw.x),
      y: Math.round(raw.y),
      width: safe.width,
      height: safe.height,
    };
    if (isPointVisibleOnDisplays(candidate, displays)) {
      safe.x = candidate.x;
      safe.y = candidate.y;
    }
  }

  return safe;
}

function loadWindowState(filePath, displays = []) {
  try {
    if (!fs.existsSync(filePath)) {
      return sanitizeWindowState(null, displays);
    }
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(content);
    return sanitizeWindowState(parsed, displays);
  } catch {
    return sanitizeWindowState(null, displays);
  }
}

function saveWindowState(filePath, state, displays = []) {
  try {
    const clean = sanitizeWindowState(state, displays);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(clean, null, 2)}\n`, 'utf-8');
    fs.renameSync(tmpPath, filePath);
    return clean;
  } catch {
    return null;
  }
}

module.exports = {
  DEFAULT_WINDOW_STATE,
  sanitizeWindowState,
  loadWindowState,
  saveWindowState,
};
