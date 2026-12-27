const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const GITHUB_OWNER = 'DFPereira2009';
const GITHUB_REPO = 'Jarvis';
const OFFICIAL_REPO_SLUG = `${GITHUB_OWNER}/${GITHUB_REPO}`;
const GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${OFFICIAL_REPO_SLUG}/releases?per_page=20`;
const GITHUB_RELEASES_WEB_PREFIX = `https://github.com/${OFFICIAL_REPO_SLUG}/releases`;

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

const DEFAULT_PREFS = Object.freeze({
  autoCheckEnabled: true,
  checkIntervalHours: 24,
  allowPrerelease: false,
});

const ALLOWED_INTERVAL_HOURS = new Set([6, 12, 24, 72, 168]);
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const MAX_INSTALLER_BYTES = 600 * 1024 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 12000;

function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split('.').filter(Boolean) : [];
  const buildMetadata = match[5] || null;
  const coreNormalized = `${major}.${minor}.${patch}${prerelease.length ? `-${prerelease.join('.')}` : ''}`;
  return { major, minor, patch, prerelease, buildMetadata, normalized: coreNormalized };
}

function compareSemver(aRaw, bRaw) {
  const a = typeof aRaw === 'string' ? parseSemver(aRaw) : aRaw;
  const b = typeof bRaw === 'string' ? parseSemver(bRaw) : bRaw;
  if (!a || !b) return null;
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;

  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) > Number(bi) ? 1 : -1;
    if (aNum) return -1;
    if (bNum) return 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

function isTrustedGitHubHttpsUrl(rawUrl, options = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (options.releasePageOnly) {
      return (
        host === 'github.com' &&
        parsed.pathname.toLowerCase().startsWith(`/${OFFICIAL_REPO_SLUG.toLowerCase()}/releases`)
      );
    }
    if (!TRUSTED_DOWNLOAD_HOSTS.has(host)) return false;
    if (host === 'github.com') {
      return parsed.pathname.toLowerCase().startsWith(`/${OFFICIAL_REPO_SLUG.toLowerCase()}/`);
    }
    if (host === 'api.github.com') {
      return parsed.pathname.toLowerCase().startsWith(`/repos/${OFFICIAL_REPO_SLUG.toLowerCase()}/`);
    }
    return true;
  } catch {
    return false;
  }
}

function validateUpdaterPrefsPatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, error: 'Update preferences must be an object.' };
  }
  const patch = {};
  if (raw.autoCheckEnabled !== undefined) {
    if (typeof raw.autoCheckEnabled !== 'boolean') {
      return { valid: false, error: 'autoCheckEnabled must be a boolean.' };
    }
    patch.autoCheckEnabled = raw.autoCheckEnabled;
  }
  if (raw.checkIntervalHours !== undefined) {
    const hours = Number(raw.checkIntervalHours);
    if (!ALLOWED_INTERVAL_HOURS.has(hours)) {
      return { valid: false, error: 'Unsupported checkIntervalHours value.' };
    }
    patch.checkIntervalHours = hours;
  }
  if (raw.allowPrerelease !== undefined) {
    if (typeof raw.allowPrerelease !== 'boolean') {
      return { valid: false, error: 'allowPrerelease must be a boolean.' };
    }
    patch.allowPrerelease = raw.allowPrerelease;
  }
  return { valid: true, value: patch };
}

function parseSha256Sums(text) {
  const map = new Map();
  if (typeof text !== 'string') return map;
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (match) {
      map.set(match[2].trim(), match[1].toLowerCase());
    }
  }
  return map;
}

function parseLatestYmlSha512(text) {
  if (typeof text !== 'string') return null;
  const files = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const urlMatch = rawLine.match(/^\s*-\s*url:\s*(.+?)\s*$/);
    if (urlMatch) {
      current = { url: urlMatch[1].replace(/^['"]|['"]$/g, ''), sha512: null };
      files.push(current);
      continue;
    }
    const shaMatch = rawLine.match(/^\s*sha512:\s*(.+?)\s*$/);
    if (shaMatch && current && !current.sha512) {
      current.sha512 = shaMatch[1].replace(/^['"]|['"]$/g, '').trim();
    }
  }
  if (files.length > 0) return files;
  const topSha = text.match(/^sha512:\s*(.+?)\s*$/m);
  const topPath = text.match(/^path:\s*(.+?)\s*$/m);
  if (topSha && topPath) {
    return [{ url: topPath[1].trim(), sha512: topSha[1].trim() }];
  }
  return null;
}

function pickWindowsAssets(assets) {
  if (!Array.isArray(assets)) {
    return {
      installer: null,
      portable: null,
      checksumFile: null,
      latestYml: null,
      releaseMetadata: null,
    };
  }
  const safeAssets = assets.filter(
    (a) => a && typeof a.name === 'string' && isTrustedGitHubHttpsUrl(a.browser_download_url)
  );
  const installer =
    safeAssets.find((a) => /^Jarvis-Setup-[0-9A-Za-z.-]+-x64\.exe$/i.test(a.name)) ??
    safeAssets.find((a) => /setup.*x64.*\.exe$/i.test(a.name)) ??
    safeAssets.find((a) => /setup.*\.exe$/i.test(a.name)) ??
    null;
  const portable =
    safeAssets.find((a) => /^Jarvis-Portable-[0-9A-Za-z.-]+-x64\.exe$/i.test(a.name)) ??
    safeAssets.find((a) => /portable.*x64.*\.exe$/i.test(a.name)) ??
    safeAssets.find((a) => /portable.*\.exe$/i.test(a.name)) ??
    null;
  const checksumFile = safeAssets.find((a) => a.name.toLowerCase() === 'sha256sums.txt') ?? null;
  const latestYml = safeAssets.find((a) => a.name.toLowerCase() === 'latest.yml') ?? null;
  const releaseMetadata =
    safeAssets.find((a) => a.name.toLowerCase() === 'release-env.json') ??
    safeAssets.find((a) => a.name.toLowerCase() === 'release-metadata.json') ??
    null;
  return { installer, portable, checksumFile, latestYml, releaseMetadata };
}

function compareBuildIds(installedBuildId, remoteBuildId) {
  const a = typeof installedBuildId === 'string' && installedBuildId.trim() ? installedBuildId.trim() : null;
  const b = typeof remoteBuildId === 'string' && remoteBuildId.trim() ? remoteBuildId.trim() : null;
  if (!a || !b) return 'unknown';
  return a === b ? 'match' : 'different';
}

function extractReleaseMetadata(rel, parsedSemver = null) {
  const body = typeof rel?.body === 'string' ? rel.body : '';
  const meta = {
    buildId: parsedSemver?.buildMetadata || null,
    builtAt: null,
    gitSha: null,
    platform: null,
    arch: null,
    minSupportedVersion: null,
  };

  const commentMatch = body.match(/<!--\s*jarvis-release-meta:(\{[\s\S]*?\})\s*-->/i);
  if (commentMatch) {
    try {
      const parsed = JSON.parse(commentMatch[1]);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.buildId === 'string' && parsed.buildId.trim()) {
          meta.buildId = parsed.buildId.trim();
        }
        if (typeof parsed.builtAt === 'string' && parsed.builtAt.trim()) {
          meta.builtAt = parsed.builtAt.trim();
        }
        if (typeof parsed.gitSha === 'string' && parsed.gitSha.trim()) {
          meta.gitSha = parsed.gitSha.trim();
        }
        if (typeof parsed.platform === 'string' && parsed.platform.trim()) {
          meta.platform = parsed.platform.trim().toLowerCase();
        }
        if (typeof parsed.arch === 'string' && parsed.arch.trim()) {
          meta.arch = parsed.arch.trim().toLowerCase();
        }
        if (typeof parsed.minSupportedVersion === 'string' && parsed.minSupportedVersion.trim()) {
          meta.minSupportedVersion = parsed.minSupportedVersion.trim();
        }
      }
    } catch {
      // Ignore malformed comment metadata; continue with line regex
    }
  }

  if (!meta.buildId) {
    const buildIdMatch = body.match(/(?:^|\n)\s*(?:[-*]\s*)?\*{0,2}Build\s+ID\*{0,2}\s*:\s*`?([0-9A-Za-z._-]+)`?/i);
    if (buildIdMatch) {
      meta.buildId = buildIdMatch[1].trim();
    }
  }
  return meta;
}

function evaluateReleaseCompatibility(rel, assets, options = {}) {
  const platform = String(options.platform || 'win32').toLowerCase();
  const arch = String(options.arch || 'x64').toLowerCase();
  const installMode = options.installMode || 'installed';
  const currentVersion = options.currentVersion || require('./package.json').version;
  const parsedSemver = options.parsedSemver || parseSemver(rel?.tag_name || '');
  const meta = {
    ...extractReleaseMetadata(rel, parsedSemver),
    ...(options.externalMetadata && typeof options.externalMetadata === 'object'
      ? options.externalMetadata
      : {}),
  };

  const tag = String(rel?.tag_name || parsedSemver?.normalized || 'release');

  if (meta.platform && meta.platform !== platform) {
    return {
      compatible: false,
      incompatibleReason: `Release ${tag} targets "${meta.platform}", which is incompatible with this "${platform}" installation.`,
      missingMetadata: false,
      missingMetadataReason: null,
      meta,
    };
  }

  if (meta.arch && meta.arch !== arch) {
    return {
      compatible: false,
      incompatibleReason: `Release ${tag} targets "${meta.arch}", which is incompatible with this "${arch}" installation.`,
      missingMetadata: false,
      missingMetadataReason: null,
      meta,
    };
  }

  if (meta.minSupportedVersion && parseSemver(meta.minSupportedVersion) && parseSemver(currentVersion)) {
    const minCmp = compareSemver(currentVersion, meta.minSupportedVersion);
    if (minCmp !== null && minCmp < 0) {
      return {
        compatible: false,
        incompatibleReason: `Release ${tag} requires at least v${meta.minSupportedVersion} before auto-updating (installed: v${currentVersion}).`,
        missingMetadata: false,
        missingMetadataReason: null,
        meta,
      };
    }
  }

  if (platform !== 'win32') {
    return {
      compatible: false,
      incompatibleReason: `In-app installer updates require Windows (current platform: ${platform}).`,
      missingMetadata: false,
      missingMetadataReason: null,
      meta,
    };
  }

  if (installMode === 'portable') {
    if (!assets?.portable) {
      return {
        compatible: false,
        incompatibleReason: `Release ${tag} does not include a Windows ${arch} portable executable asset.`,
        missingMetadata: false,
        missingMetadataReason: null,
        meta,
      };
    }
    return {
      compatible: true,
      incompatibleReason: null,
      missingMetadata: !assets.checksumFile,
      missingMetadataReason: !assets.checksumFile
        ? `Release ${tag} is missing SHA256SUMS.txt checksum metadata.`
        : null,
      meta,
    };
  }

  if (!assets?.installer) {
    return {
      compatible: false,
      incompatibleReason: `Release ${tag} does not include a Windows ${arch} installer asset.`,
      missingMetadata: false,
      missingMetadataReason: null,
      meta,
    };
  }

  const hasVerificationMetadata = Boolean(assets.checksumFile || assets.latestYml);
  return {
    compatible: true,
    incompatibleReason: null,
    missingMetadata: !hasVerificationMetadata,
    missingMetadataReason: hasVerificationMetadata
      ? null
      : `Release ${tag} is missing required verification metadata (SHA256SUMS.txt or latest.yml).`,
    meta,
  };
}

function selectBestRelease(
  releases,
  {
    currentVersion,
    currentBuildId = null,
    allowPrerelease = false,
    platform = 'win32',
    arch = 'x64',
    installMode = 'installed',
  }
) {
  if (!Array.isArray(releases)) {
    return { ok: false, error: 'GitHub Releases response was not an array.' };
  }
  const currentSemver = parseSemver(currentVersion);
  if (!currentSemver) {
    return { ok: false, error: `Installed version "${currentVersion}" is not valid semver.` };
  }

  const candidates = [];
  let sawDraftOrPreOnly = false;
  let sawUnparseable = false;

  for (const rel of releases) {
    if (!rel || typeof rel !== 'object') continue;
    if (rel.draft === true) {
      sawDraftOrPreOnly = true;
      continue;
    }
    const isPre = rel.prerelease === true;
    const tag = typeof rel.tag_name === 'string' ? rel.tag_name.trim() : '';
    const parsed = parseSemver(tag);
    if (!parsed) {
      sawUnparseable = true;
      continue;
    }
    const isSemverPre = isPre || parsed.prerelease.length > 0;
    if (isSemverPre && !allowPrerelease) {
      sawDraftOrPreOnly = true;
      continue;
    }
    const htmlUrl = isTrustedGitHubHttpsUrl(rel.html_url, { releasePageOnly: true })
      ? rel.html_url
      : `${GITHUB_RELEASES_WEB_PREFIX}/tag/${encodeURIComponent(tag)}`;
    const assets = pickWindowsAssets(rel.assets);
    const compat = evaluateReleaseCompatibility(rel, assets, {
      platform,
      arch,
      installMode,
      currentVersion,
      parsedSemver: parsed,
    });
    candidates.push({ rel, parsed, isSemverPre, htmlUrl, assets, compat });
  }

  if (candidates.length === 0) {
    const noReleasesReason =
      releases.length === 0
        ? 'No published releases found on GitHub yet.'
        : sawDraftOrPreOnly
          ? 'Only draft or pre-release tags were found on GitHub.'
          : sawUnparseable
            ? 'Published GitHub releases lack valid semantic version tags.'
            : 'No compatible release metadata found on GitHub.';
    return {
      ok: true,
      latest: null,
      assets: null,
      compat: null,
      isNewer: false,
      versionComparison: 'none',
      buildComparison: 'unknown',
      noReleasesReason,
    };
  }

  candidates.sort((a, b) => compareSemver(b.parsed, a.parsed) ?? 0);
  const highest = candidates[0];
  const newerCompatible = candidates.find(
    (c) => (compareSemver(c.parsed, currentSemver) ?? 0) > 0 && c.compat.compatible
  );
  const best =
    !highest.compat.compatible && newerCompatible
      ? newerCompatible
      : highest;

  const cmp = compareSemver(best.parsed, currentSemver);
  const versionComparison =
    cmp !== null && cmp > 0
      ? 'newer'
      : cmp === 0
        ? 'equal'
        : 'older-remote';
  const buildComparison = compareBuildIds(currentBuildId, best.compat.meta.buildId);

  const info = {
    version: best.parsed.normalized,
    tag: String(best.rel.tag_name || `v${best.parsed.normalized}`),
    name: String(best.rel.name || best.rel.tag_name || `Jarvis v${best.parsed.normalized}`),
    buildId: best.compat.meta.buildId ?? null,
    builtAt: best.compat.meta.builtAt ?? null,
    publishedAt: typeof best.rel.published_at === 'string' ? best.rel.published_at : null,
    releaseNotes: typeof best.rel.body === 'string' ? best.rel.body.slice(0, 12000) : '',
    htmlUrl: best.htmlUrl,
    installerAssetName: best.assets.installer ? best.assets.installer.name : null,
    installerAssetSize:
      best.assets.installer && Number.isFinite(Number(best.assets.installer.size))
        ? Number(best.assets.installer.size)
        : null,
    portableAssetName: best.assets.portable ? best.assets.portable.name : null,
    hasChecksumFile: Boolean(best.assets.checksumFile),
    hasUpdaterMetadata: Boolean(best.assets.latestYml),
    prerelease: best.isSemverPre,
    compatible: best.compat.compatible,
    compatibilityReason: best.compat.incompatibleReason,
    missingMetadata: best.compat.missingMetadata,
    missingMetadataReason: best.compat.missingMetadataReason,
  };

  return {
    ok: true,
    latest: info,
    assets: best.assets,
    compat: best.compat,
    isNewer: cmp !== null && cmp > 0,
    versionComparison,
    buildComparison,
    skippedIncompatibleTag:
      best !== highest && !highest.compat.compatible ? String(highest.rel.tag_name || '') : null,
  };
}

async function computeFileHashes(filePath, fsImpl = fs) {
  return new Promise((resolve, reject) => {
    const sha256 = crypto.createHash('sha256');
    const sha512 = crypto.createHash('sha512');
    const stream = fsImpl.createReadStream(filePath);
    stream.on('data', (chunk) => {
      sha256.update(chunk);
      sha512.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve({
        sha256Hex: sha256.digest('hex').toLowerCase(),
        sha512Base64: sha512.digest('base64'),
      });
    });
  });
}

function tryLoadElectronUpdater() {
  try {
    const mod = require('electron-updater');
    return mod?.autoUpdater ?? null;
  } catch {
    return null;
  }
}

class UpdaterService extends EventEmitter {
  constructor(options = {}) {
    super();
    this.currentVersion = String(options.appVersion || require('./package.json').version);
    this.currentBuildId =
      typeof options.currentBuildId === 'string' && options.currentBuildId.trim()
        ? options.currentBuildId.trim()
        : null;
    this.currentBuiltAt =
      typeof options.currentBuiltAt === 'string' && options.currentBuiltAt.trim()
        ? options.currentBuiltAt.trim()
        : null;
    this.installMode = options.installMode || 'installed';
    this.isDevMode = Boolean(options.isDevMode);
    this.platform = options.platform || process.platform;
    this.arch = options.arch || process.arch || 'x64';
    this.userDataDir = options.userDataDir || null;
    this.fs = options.fsImpl || fs;
    this.fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    this.requestTimeoutMs = Number(options.requestTimeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
    this.electronUpdater = options.electronUpdater ?? null;
    this.lazyLoadElectronUpdater = options.lazyLoadElectronUpdater !== false;
    this.prefsPath = this.userDataDir ? path.join(this.userDataDir, 'updater-prefs.json') : null;
    this.stagingDir = this.userDataDir ? path.join(this.userDataDir, 'updates-staging') : null;

    this.downloadAbortController = null;
    this.activeAssets = null;
    this.autoCheckTimer = null;
    this.lastKnownVersion = null;
    this.usingElectronUpdater = false;

    const loaded = this._loadPrefsAndVersion();
    this.prefs = loaded.prefs;
    const justUpdatedFrom =
      loaded.lastKnownVersion &&
      parseSemver(loaded.lastKnownVersion) &&
      parseSemver(this.currentVersion) &&
      compareSemver(this.currentVersion, loaded.lastKnownVersion) > 0
        ? loaded.lastKnownVersion
        : null;

    this.state = {
      status: this.isDevMode ? 'dev-disabled' : 'idle',
      currentVersion: this.currentVersion,
      currentBuildId: this.currentBuildId,
      currentBuiltAt: this.currentBuiltAt,
      installMode: this.isDevMode ? 'development' : this.installMode,
      canAutoInstall: this._canUseInPlaceInstaller(),
      repository: OFFICIAL_REPO_SLUG,
      latestRelease: null,
      versionComparison: 'none',
      buildComparison: 'unknown',
      progress: null,
      lastCheckedAt: null,
      downloadedFilePath: null,
      integrityVerified: false,
      error: null,
      recoveryHint: null,
      justUpdatedFrom,
      prefs: { ...this.prefs },
    };

    if (!this.isDevMode) {
      this._persistPrefs(this.currentVersion);
      this._scheduleAutoCheck();
    }
  }

  _canUseInPlaceInstaller() {
    return !this.isDevMode && this.platform === 'win32' && this.installMode === 'installed';
  }

  _loadPrefsAndVersion() {
    if (!this.prefsPath) {
      return { prefs: { ...DEFAULT_PREFS }, lastKnownVersion: null };
    }
    try {
      if (!this.fs.existsSync(this.prefsPath)) {
        return { prefs: { ...DEFAULT_PREFS }, lastKnownVersion: null };
      }
      const parsed = JSON.parse(this.fs.readFileSync(this.prefsPath, 'utf-8'));
      const valid = validateUpdaterPrefsPatch(parsed?.prefs ?? {});
      return {
        prefs: { ...DEFAULT_PREFS, ...(valid.valid ? valid.value : {}) },
        lastKnownVersion:
          typeof parsed?.lastKnownVersion === 'string' ? parsed.lastKnownVersion : null,
      };
    } catch {
      return { prefs: { ...DEFAULT_PREFS }, lastKnownVersion: null };
    }
  }

  _persistPrefs(lastKnownVersion = this.currentVersion) {
    if (!this.prefsPath) return;
    try {
      this.fs.mkdirSync(path.dirname(this.prefsPath), { recursive: true });
      this.fs.writeFileSync(
        this.prefsPath,
        `${JSON.stringify(
          {
            prefs: this.prefs,
            lastKnownVersion,
            ...(this.currentBuildId ? { lastKnownBuildId: this.currentBuildId } : {}),
          },
          null,
          2
        )}\n`,
        'utf-8'
      );
    } catch {
      // Non-fatal; never disrupt startup or user data
    }
  }

  _emitState(patch) {
    this.state = {
      ...this.state,
      ...patch,
      prefs: { ...this.prefs },
    };
    this.emit('state-changed', this.getState());
    return this.getState();
  }

  getState() {
    return {
      ...this.state,
      latestRelease: this.state.latestRelease ? { ...this.state.latestRelease } : null,
      progress: this.state.progress ? { ...this.state.progress } : null,
      prefs: { ...this.prefs },
    };
  }

  _resolveElectronUpdater() {
    if (this.electronUpdater) return this.electronUpdater;
    if (!this.lazyLoadElectronUpdater || !this._canUseInPlaceInstaller()) return null;
    this.electronUpdater = tryLoadElectronUpdater();
    return this.electronUpdater;
  }

  _scheduleAutoCheck() {
    if (this.autoCheckTimer) {
      clearInterval(this.autoCheckTimer);
      this.autoCheckTimer = null;
    }
    if (this.isDevMode || !this.prefs.autoCheckEnabled) return;
    const ms = Math.max(1, this.prefs.checkIntervalHours) * 60 * 60 * 1000;
    this.autoCheckTimer = setInterval(() => {
      void this.checkForUpdates().catch(() => {});
    }, ms);
    if (typeof this.autoCheckTimer.unref === 'function') {
      this.autoCheckTimer.unref();
    }
  }

  setPrefs(rawPatch) {
    const validated = validateUpdaterPrefsPatch(rawPatch);
    if (!validated.valid) {
      return { ok: false, error: validated.error, state: this.getState() };
    }
    this.prefs = { ...this.prefs, ...validated.value };
    this._persistPrefs(this.currentVersion);
    this._scheduleAutoCheck();
    const state = this._emitState({ prefs: { ...this.prefs } });
    return { ok: true, state };
  }

  async _fetchWithTimeout(url, init = {}, externalSignal = null) {
    if (!this.fetchImpl) {
      throw new Error('HTTP client unavailable.');
    }
    if (!isTrustedGitHubHttpsUrl(url)) {
      throw new Error('Refused to contact untrusted update URL.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Request timed out.')), this.requestTimeoutMs);
    const onExternalAbort = () => controller.abort(externalSignal.reason);
    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Jarvis-Desktop/${this.currentVersion}`,
          ...(init.headers || {}),
        },
      });
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  async checkForUpdates() {
    if (this.isDevMode) {
      const state = this._emitState({
        status: 'dev-disabled',
        error: null,
        recoveryHint: 'Update checks are disabled in development mode.',
      });
      return { ok: false, error: 'Update checks are disabled in development mode.', state };
    }
    if (this.state.status === 'downloading' || this.state.status === 'installing') {
      return { ok: false, error: 'An update operation is already in progress.', state: this.getState() };
    }

    this._emitState({
      status: 'checking',
      error: null,
      recoveryHint: null,
      progress: null,
    });

    const checkedAt = new Date().toISOString();
    try {
      const resp = await this._fetchWithTimeout(GITHUB_RELEASES_API_URL);
      if (!resp.ok) {
        const msg =
          resp.status === 403 || resp.status === 429
            ? `GitHub API rate limit reached (HTTP ${resp.status}). Try again later.`
            : resp.status === 404
              ? 'No published releases found on GitHub yet.'
              : `GitHub Releases returned HTTP ${resp.status}.`;
        const state = this._emitState({
          status: 'error',
          lastCheckedAt: checkedAt,
          error: msg,
          recoveryHint: 'Check your internet connection or try again later. You can also visit GitHub Releases manually.',
        });
        return { ok: false, error: msg, state };
      }

      const rawText = await resp.text();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_METADATA_BYTES) {
        throw new Error('GitHub Releases metadata exceeded maximum allowed size.');
      }

      let payload;
      try {
        payload = JSON.parse(rawText);
      } catch {
        throw new Error('GitHub Releases returned invalid JSON metadata.');
      }

      const selected = selectBestRelease(payload, {
        currentVersion: this.currentVersion,
        currentBuildId: this.currentBuildId,
        allowPrerelease: this.prefs.allowPrerelease,
        platform: this.platform,
        arch: this.arch,
        installMode: this.installMode,
      });
      if (!selected.ok) {
        throw new Error(selected.error);
      }

      if (!selected.latest) {
        this.activeAssets = null;
        const msg = selected.noReleasesReason || 'No published release metadata found on GitHub.';
        const state = this._emitState({
          status: 'error',
          latestRelease: null,
          versionComparison: 'none',
          buildComparison: 'unknown',
          lastCheckedAt: checkedAt,
          downloadedFilePath: null,
          integrityVerified: false,
          error: msg,
          recoveryHint:
            'No compatible release metadata is published yet. Check GitHub Releases or retry later.',
        });
        return { ok: false, error: msg, state };
      }

      let latestRelease = selected.latest;
      let compat = selected.compat;
      let buildComparison = selected.buildComparison;

      if (selected.assets?.releaseMetadata?.browser_download_url) {
        try {
          const metaResp = await this._fetchWithTimeout(
            selected.assets.releaseMetadata.browser_download_url,
            { headers: { Accept: 'application/json' } }
          );
          if (metaResp.ok) {
            const metaText = await metaResp.text();
            if (Buffer.byteLength(metaText, 'utf8') <= 64 * 1024) {
              const extMeta = JSON.parse(metaText);
              if (extMeta && typeof extMeta === 'object') {
                const reEval = evaluateReleaseCompatibility(
                  { tag_name: latestRelease.tag, body: latestRelease.releaseNotes },
                  selected.assets,
                  {
                    platform: this.platform,
                    arch: this.arch,
                    installMode: this.installMode,
                    currentVersion: this.currentVersion,
                    externalMetadata: extMeta,
                  }
                );
                compat = reEval;
                latestRelease = {
                  ...latestRelease,
                  buildId: reEval.meta.buildId ?? latestRelease.buildId,
                  builtAt: reEval.meta.builtAt ?? latestRelease.builtAt,
                  compatible: reEval.compatible,
                  compatibilityReason: reEval.incompatibleReason,
                  missingMetadata: reEval.missingMetadata,
                  missingMetadataReason: reEval.missingMetadataReason,
                };
                buildComparison = compareBuildIds(this.currentBuildId, latestRelease.buildId);
              }
            }
          }
        } catch {
          // Optional metadata fetch failure should not block checking release tag/assets
        }
      }

      if (!selected.isNewer) {
        this.activeAssets = null;
        const recoveryHint =
          selected.versionComparison === 'older-remote'
            ? `Installed v${this.currentVersion} is newer than the latest published release (${latestRelease.tag}). Downgrades are blocked.`
            : buildComparison === 'different'
              ? `Installed v${this.currentVersion} (${this.currentBuildId}) matches remote SemVer ${latestRelease.tag}, but build IDs differ (${latestRelease.buildId}). Bump semantic version for automatic release upgrades.`
              : null;
        const state = this._emitState({
          status: 'up-to-date',
          latestRelease,
          versionComparison: selected.versionComparison,
          buildComparison,
          lastCheckedAt: checkedAt,
          downloadedFilePath: null,
          integrityVerified: false,
          error: null,
          recoveryHint,
        });
        return { ok: true, state };
      }

      if (!compat?.compatible) {
        this.activeAssets = null;
        const msg =
          compat?.incompatibleReason ||
          `Release ${latestRelease.tag} is incompatible with this ${this.platform}/${this.arch} installation.`;
        const state = this._emitState({
          status: 'incompatible',
          latestRelease,
          versionComparison: selected.versionComparison,
          buildComparison,
          lastCheckedAt: checkedAt,
          downloadedFilePath: null,
          integrityVerified: false,
          error: msg,
          recoveryHint:
            'This release cannot be auto-installed on your current platform, architecture, or version path. Check GitHub Releases for compatible binaries.',
        });
        return { ok: false, error: msg, state };
      }

      this.activeAssets = selected.assets;

      if (this.installMode === 'portable') {
        const state = this._emitState({
          status: 'portable-update-available',
          latestRelease,
          versionComparison: selected.versionComparison,
          buildComparison,
          lastCheckedAt: checkedAt,
          canAutoInstall: false,
          error: null,
          recoveryHint:
            'Portable builds cannot auto-install in place. Download the new portable executable from GitHub Releases and keep your Jarvis-Data folder.',
        });
        return { ok: true, state };
      }

      if (compat.missingMetadata) {
        this.activeAssets = null;
        const msg =
          compat.missingMetadataReason ||
          `Release ${latestRelease.tag} is missing required verification metadata.`;
        const state = this._emitState({
          status: 'error',
          latestRelease,
          versionComparison: selected.versionComparison,
          buildComparison,
          lastCheckedAt: checkedAt,
          downloadedFilePath: null,
          integrityVerified: false,
          error: msg,
          recoveryHint:
            'Wait for the release workflow to finish uploading checksums/latest.yml or verify manually on GitHub Releases.',
        });
        return { ok: false, error: msg, state };
      }

      const skippedNote = selected.skippedIncompatibleTag
        ? `Skipped incompatible newer release ${selected.skippedIncompatibleTag}; offering latest compatible ${latestRelease.tag}.`
        : null;

      const state = this._emitState({
        status: 'available',
        latestRelease,
        versionComparison: selected.versionComparison,
        buildComparison,
        lastCheckedAt: checkedAt,
        downloadedFilePath: null,
        integrityVerified: false,
        error: null,
        recoveryHint: skippedNote,
      });
      return { ok: true, state };
    } catch (err) {
      const msg =
        err?.name === 'AbortError'
          ? 'Update check timed out while contacting GitHub.'
          : err instanceof Error
            ? err.message
            : 'Update check failed.';
      const state = this._emitState({
        status: 'error',
        lastCheckedAt: checkedAt,
        error: msg,
        recoveryHint: 'Verify network connectivity and retry. Installed app data was not modified.',
      });
      return { ok: false, error: msg, state };
    }
  }

  _cleanStagingDir() {
    if (!this.stagingDir) return;
    try {
      if (this.fs.existsSync(this.stagingDir)) {
        this.fs.rmSync(this.stagingDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup error
    }
  }

  async _verifyAssetIntegrity(filePath, assetName) {
    const hashes = await computeFileHashes(filePath, this.fs);
    if (this.activeAssets?.checksumFile?.browser_download_url) {
      const sumResp = await this._fetchWithTimeout(
        this.activeAssets.checksumFile.browser_download_url,
        { headers: { Accept: 'text/plain' } }
      );
      if (sumResp.ok) {
        const sums = parseSha256Sums(await sumResp.text());
        const expected = sums.get(assetName);
        if (expected) {
          if (hashes.sha256Hex !== expected) {
            return {
              ok: false,
              error: `SHA-256 checksum mismatch for ${assetName}. Download discarded for safety.`,
            };
          }
          return { ok: true, method: 'sha256' };
        }
      }
    }

    if (this.activeAssets?.latestYml?.browser_download_url) {
      const ymlResp = await this._fetchWithTimeout(
        this.activeAssets.latestYml.browser_download_url,
        { headers: { Accept: 'text/plain' } }
      );
      if (ymlResp.ok) {
        const entries = parseLatestYmlSha512(await ymlResp.text());
        const match = entries?.find((e) => e.url === assetName);
        if (match?.sha512) {
          if (hashes.sha512Base64 !== match.sha512) {
            return {
              ok: false,
              error: `SHA-512 checksum mismatch for ${assetName}. Download discarded for safety.`,
            };
          }
          return { ok: true, method: 'sha512' };
        }
      }
    }

    return {
      ok: false,
      error: `Missing verifiable checksum metadata (SHA256SUMS.txt or latest.yml) for ${assetName}. Refusing unverified installer.`,
    };
  }

  async downloadUpdate() {
    if (this.isDevMode) {
      return {
        ok: false,
        error: 'Update downloads are disabled in development mode.',
        state: this.getState(),
      };
    }
    if (this.installMode === 'portable') {
      return {
        ok: false,
        error: 'Portable builds use manual downloads from GitHub Releases.',
        state: this.getState(),
      };
    }
    if (this.state.status !== 'available' && this.state.status !== 'cancelled' && this.state.status !== 'error') {
      return {
        ok: false,
        error: 'No downloadable update is currently available.',
        state: this.getState(),
      };
    }
    const installer = this.activeAssets?.installer;
    if (!installer || !isTrustedGitHubHttpsUrl(installer.browser_download_url)) {
      const state = this._emitState({
        status: 'error',
        error: 'Trusted Windows installer asset is missing for this release.',
        recoveryHint: 'Re-run Check for Updates or download manually from GitHub Releases.',
      });
      return { ok: false, error: state.error, state };
    }

    // Delegate to electron-updater when available on packaged Windows NSIS installs
    const autoUpdater = this._resolveElectronUpdater();
    if (autoUpdater && this.activeAssets?.latestYml) {
      return this._downloadViaElectronUpdater(autoUpdater);
    }

    if (!this.stagingDir) {
      return {
        ok: false,
        error: 'Update staging directory is not configured.',
        state: this.getState(),
      };
    }

    this.usingElectronUpdater = false;
    this.downloadAbortController = new AbortController();
    const signal = this.downloadAbortController.signal;

    this._cleanStagingDir();
    this.fs.mkdirSync(this.stagingDir, { recursive: true });
    const targetName = path.basename(installer.name);
    const targetPath = path.join(this.stagingDir, targetName);
    const partialPath = `${targetPath}.part`;

    this._emitState({
      status: 'downloading',
      progress: {
        percent: 0,
        transferredBytes: 0,
        totalBytes: Number(installer.size || 0),
        bytesPerSecond: 0,
      },
      downloadedFilePath: null,
      integrityVerified: false,
      error: null,
      recoveryHint: null,
    });

    const startedAt = Date.now();
    try {
      const resp = await this.fetchImpl(installer.browser_download_url, {
        signal,
        headers: {
          Accept: 'application/octet-stream',
          'User-Agent': `Jarvis-Desktop/${this.currentVersion}`,
        },
      });
      if (!resp.ok) {
        throw new Error(`Installer download failed (HTTP ${resp.status}).`);
      }

      const totalBytes = Number(resp.headers.get('content-length') || installer.size || 0);
      if (totalBytes > MAX_INSTALLER_BYTES) {
        throw new Error('Installer asset exceeds maximum allowed download size.');
      }

      const writer = this.fs.createWriteStream(partialPath);
      let transferred = 0;

      try {
        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader();
          let rejectOnAbort = null;
          const abortPromise = new Promise((_, reject) => {
            rejectOnAbort = () => {
              reader.cancel().catch(() => {});
              reject(Object.assign(new Error('Download cancelled by user.'), { name: 'AbortError' }));
            };
          });
          abortPromise.catch(() => {});
          signal.addEventListener('abort', rejectOnAbort, { once: true });
          try {
            while (true) {
              if (signal.aborted) {
                throw Object.assign(new Error('Download cancelled by user.'), { name: 'AbortError' });
              }
              const { value, done } = await Promise.race([
                reader.read(),
                abortPromise,
              ]);
              if (done || !value) break;
              if (signal.aborted) {
                await reader.cancel().catch(() => {});
                throw Object.assign(new Error('Download cancelled by user.'), { name: 'AbortError' });
              }
              transferred += value.byteLength;
              if (transferred > MAX_INSTALLER_BYTES) {
                await reader.cancel().catch(() => {});
                throw new Error('Installer download exceeded maximum allowed size.');
              }
              writer.write(Buffer.from(value));
              const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
              const percent = totalBytes > 0 ? Math.min(99, Math.round((transferred / totalBytes) * 100)) : 0;
              this._emitState({
                status: 'downloading',
                progress: {
                  percent,
                  transferredBytes: transferred,
                  totalBytes,
                  bytesPerSecond: Math.round(transferred / elapsedSec),
                },
              });
            }
          } finally {
            signal.removeEventListener('abort', rejectOnAbort);
          }
        } else {
          const buf = Buffer.from(await resp.arrayBuffer());
          transferred = buf.length;
          if (transferred > MAX_INSTALLER_BYTES) {
            throw new Error('Installer download exceeded maximum allowed size.');
          }
          writer.write(buf);
        }
      } finally {
        await new Promise((resolve) => writer.end(resolve));
      }

      if (signal.aborted) {
        throw Object.assign(new Error('Download cancelled by user.'), { name: 'AbortError' });
      }

      const verification = await this._verifyAssetIntegrity(partialPath, targetName);
      if (!verification.ok) {
        this._cleanStagingDir();
        const state = this._emitState({
          status: 'error',
          progress: null,
          downloadedFilePath: null,
          integrityVerified: false,
          error: verification.error,
          recoveryHint: 'Retry the download or verify manually on GitHub Releases. Your existing installation is untouched.',
        });
        return { ok: false, error: verification.error, state };
      }

      this.fs.renameSync(partialPath, targetPath);
      const state = this._emitState({
        status: 'downloaded',
        progress: {
          percent: 100,
          transferredBytes: transferred,
          totalBytes: totalBytes || transferred,
          bytesPerSecond: Math.round(transferred / Math.max(0.05, (Date.now() - startedAt) / 1000)),
        },
        downloadedFilePath: targetPath,
        integrityVerified: true,
        error: null,
        recoveryHint: null,
      });
      return { ok: true, state };
    } catch (err) {
      this._cleanStagingDir();
      if (signal.aborted || err?.name === 'AbortError') {
        const state = this._emitState({
          status: 'cancelled',
          progress: null,
          downloadedFilePath: null,
          integrityVerified: false,
          error: null,
          recoveryHint: 'Download was cancelled safely. No files were installed.',
        });
        return { ok: true, state };
      }
      const msg = err instanceof Error ? err.message : 'Update download failed.';
      const state = this._emitState({
        status: 'error',
        progress: null,
        downloadedFilePath: null,
        integrityVerified: false,
        error: msg,
        recoveryHint: 'Check your connection and retry. Your existing installation and user data were preserved.',
      });
      return { ok: false, error: msg, state };
    } finally {
      this.downloadAbortController = null;
    }
  }

  async _downloadViaElectronUpdater(autoUpdater) {
    this.usingElectronUpdater = true;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = this.prefs.allowPrerelease;
    autoUpdater.setFeedURL({
      provider: 'github',
      owner: GITHUB_OWNER,
      repo: GITHUB_REPO,
      releaseType: this.prefs.allowPrerelease ? 'prerelease' : 'release',
    });

    this._emitState({
      status: 'downloading',
      progress: { percent: 0, transferredBytes: 0, totalBytes: 0, bytesPerSecond: 0 },
      error: null,
      recoveryHint: null,
    });

    const onProgress = (info) => {
      this._emitState({
        status: 'downloading',
        progress: {
          percent: Math.round(Number(info?.percent || 0)),
          transferredBytes: Number(info?.transferred || 0),
          totalBytes: Number(info?.total || 0),
          bytesPerSecond: Math.round(Number(info?.bytesPerSecond || 0)),
        },
      });
    };
    const onError = (err) => {
      this._emitState({
        status: 'error',
        progress: null,
        error: err instanceof Error ? err.message : String(err),
        recoveryHint: 'Updater failed safely. Your current version and data remain intact.',
      });
    };

    autoUpdater.on('download-progress', onProgress);
    autoUpdater.on('error', onError);
    try {
      const checkRes = await autoUpdater.checkForUpdates();
      const feedVersion = checkRes?.updateInfo?.version ? String(checkRes.updateInfo.version) : null;
      if (feedVersion) {
        const vsCurrent = compareSemver(feedVersion, this.currentVersion);
        if (vsCurrent === null || vsCurrent <= 0) {
          throw new Error(
            `Updater feed returned non-newer version "${feedVersion}" (installed: "${this.currentVersion}"). Refusing install.`
          );
        }
        if (
          this.state.latestRelease?.version &&
          compareSemver(feedVersion, this.state.latestRelease.version) !== 0
        ) {
          throw new Error(
            `Updater feed version (${feedVersion}) does not match selected release (${this.state.latestRelease.version}).`
          );
        }
      }
      const cancelToken = typeof autoUpdater.createCancellationToken === 'function'
        ? autoUpdater.createCancellationToken()
        : null;
      this.activeCancellationToken = cancelToken;
      await autoUpdater.downloadUpdate(cancelToken ?? undefined);
      const state = this._emitState({
        status: 'downloaded',
        progress: {
          percent: 100,
          transferredBytes: this.state.progress?.totalBytes || 0,
          totalBytes: this.state.progress?.totalBytes || 0,
          bytesPerSecond: 0,
        },
        integrityVerified: true,
        error: null,
        recoveryHint: null,
      });
      return { ok: true, state };
    } catch (err) {
      const cancelled = /cancel/i.test(err instanceof Error ? err.message : '');
      const state = this._emitState({
        status: cancelled ? 'cancelled' : 'error',
        progress: null,
        integrityVerified: false,
        error: cancelled ? null : err instanceof Error ? err.message : 'Download failed.',
        recoveryHint: cancelled
          ? 'Download cancelled safely.'
          : 'You can retry or download the installer from GitHub Releases.',
      });
      return { ok: cancelled, error: state.error ?? undefined, state };
    } finally {
      this.activeCancellationToken = null;
      autoUpdater.removeListener?.('download-progress', onProgress);
      autoUpdater.removeListener?.('error', onError);
    }
  }

  cancelDownload() {
    if (this.state.status !== 'downloading') {
      return { ok: false, error: 'No active download to cancel.', state: this.getState() };
    }
    if (this.activeCancellationToken && typeof this.activeCancellationToken.cancel === 'function') {
      this.activeCancellationToken.cancel();
    }
    if (this.downloadAbortController) {
      this.downloadAbortController.abort(new Error('Cancelled by user.'));
    }
    this._cleanStagingDir();
    const state = this._emitState({
      status: 'cancelled',
      progress: null,
      downloadedFilePath: null,
      integrityVerified: false,
      error: null,
      recoveryHint: 'Download cancelled safely before installation.',
    });
    return { ok: true, state };
  }

  installUpdate(confirmed) {
    if (confirmed !== true) {
      return {
        ok: false,
        error: 'Explicit user confirmation is required before installing and restarting.',
        state: this.getState(),
      };
    }
    if (!this._canUseInPlaceInstaller()) {
      return {
        ok: false,
        error: 'In-place installation is only supported on installed Windows NSIS builds.',
        state: this.getState(),
      };
    }
    if (this.state.status !== 'downloaded' || !this.state.integrityVerified) {
      return {
        ok: false,
        error: 'A verified update package must finish downloading before installation.',
        state: this.getState(),
      };
    }

    const autoUpdater = this._resolveElectronUpdater();
    if (this.usingElectronUpdater && autoUpdater && typeof autoUpdater.quitAndInstall === 'function') {
      this._emitState({ status: 'installing', error: null });
      autoUpdater.quitAndInstall(false, true);
      return { ok: true, state: this.getState() };
    }

    return {
      ok: false,
      error: 'Downloaded installer is verified in staging, but electron-updater is unavailable in this environment. Run the staged installer or download from GitHub Releases.',
      state: this.getState(),
    };
  }

  dispose() {
    if (this.autoCheckTimer) {
      clearInterval(this.autoCheckTimer);
      this.autoCheckTimer = null;
    }
    if (this.downloadAbortController) {
      this.downloadAbortController.abort(new Error('App shutting down.'));
      this.downloadAbortController = null;
    }
  }
}

module.exports = {
  GITHUB_OWNER,
  GITHUB_REPO,
  OFFICIAL_REPO_SLUG,
  GITHUB_RELEASES_API_URL,
  GITHUB_RELEASES_WEB_PREFIX,
  DEFAULT_PREFS,
  parseSemver,
  compareSemver,
  compareBuildIds,
  extractReleaseMetadata,
  evaluateReleaseCompatibility,
  isTrustedGitHubHttpsUrl,
  validateUpdaterPrefsPatch,
  parseSha256Sums,
  parseLatestYmlSha512,
  pickWindowsAssets,
  selectBestRelease,
  UpdaterService,
};
