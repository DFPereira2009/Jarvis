#!/usr/bin/env node
/**
 * Monotonic semantic version bumper for Jarvis.
 * Keeps all three npm manifests (root, electron, electron/server-runtime),
 * all three package-lock.json files (top-level version and packages[""].version),
 * CHANGELOG.md, and build metadata strictly synchronized without modifying dependencies.
 *
 * Usage:
 *   node scripts/bump-version.mjs <patch|minor|major|X.Y.Z[-prerelease]> [--dry-run] [--allow-empty-changelog]
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateBuildInfo } from './generate-build-info.mjs';
import { compareSemver, normalizeTagToVersion } from './prepare-release-notes.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const VERSIONED_MANIFEST_PATHS = Object.freeze([
  'package.json',
  path.join('electron', 'package.json'),
  path.join('electron', 'server-runtime', 'package.json'),
]);

export const VERSIONED_LOCKFILE_PATHS = Object.freeze([
  'package-lock.json',
  path.join('electron', 'package-lock.json'),
  path.join('electron', 'server-runtime', 'package-lock.json'),
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readJsonFile(filePath, relPath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Required version file is missing: ${relPath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `Invalid JSON in ${relPath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Expected JSON object in ${relPath}.`);
  }
  return { raw, parsed };
}

function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup
    }
    throw err;
  }
}

export function parseAndValidateManifest(filePath, relPath) {
  const { raw, parsed } = readJsonFile(filePath, relPath);
  const version = normalizeTagToVersion(parsed.version);
  return { filePath, relPath, raw, json: parsed, version };
}

export function parseAndValidateLockfile(filePath, relPath) {
  const { raw, parsed } = readJsonFile(filePath, relPath);
  if (!Number.isInteger(parsed.lockfileVersion) || parsed.lockfileVersion < 2) {
    throw new Error(
      `Unsupported or invalid lockfileVersion in ${relPath} (expected integer >= 2).`
    );
  }
  if (!isPlainObject(parsed.packages)) {
    throw new Error(`Invalid lockfile structure in ${relPath}: missing "packages" object.`);
  }
  if (!isPlainObject(parsed.packages[''])) {
    throw new Error(`Invalid lockfile structure in ${relPath}: missing packages[""] entry.`);
  }
  const version = normalizeTagToVersion(parsed.version);
  const rootPackageVersion = normalizeTagToVersion(parsed.packages[''].version);
  return {
    filePath,
    relPath,
    raw,
    json: parsed,
    version,
    rootPackageVersion,
  };
}

export function validateVersionSync(rootDir = ROOT_DIR) {
  const resolvedRoot = path.resolve(rootDir);
  const manifests = VERSIONED_MANIFEST_PATHS.map((relPath) =>
    parseAndValidateManifest(path.join(resolvedRoot, relPath), relPath)
  );
  const lockfiles = VERSIONED_LOCKFILE_PATHS.map((relPath) =>
    parseAndValidateLockfile(path.join(resolvedRoot, relPath), relPath)
  );

  const expectedVersion = manifests[0].version;
  const mismatches = [];

  for (const manifest of manifests) {
    if (manifest.version !== expectedVersion) {
      mismatches.push(`${manifest.relPath}.version (${manifest.version})`);
    }
  }
  for (const lockfile of lockfiles) {
    if (lockfile.version !== expectedVersion) {
      mismatches.push(`${lockfile.relPath}.version (${lockfile.version})`);
    }
    if (lockfile.rootPackageVersion !== expectedVersion) {
      mismatches.push(
        `${lockfile.relPath}.packages[""].version (${lockfile.rootPackageVersion})`
      );
    }
  }

  if (mismatches.length > 0) {
    throw new Error(
      `Cannot bump: inconsistent versions relative to package.json (${expectedVersion}): ${mismatches.join(', ')}.`
    );
  }

  return {
    version: expectedVersion,
    manifests,
    lockfiles,
  };
}

export function computeNextVersion(currentVersion, targetSpec, options = {}) {
  const current = normalizeTagToVersion(currentVersion);
  const spec = String(targetSpec || '').trim();
  if (!spec) {
    throw new Error('Specify patch, minor, major, or an explicit semantic version (e.g. 1.1.0).');
  }

  const [core] = current.split('-', 2);
  const [maj, min, pat] = core.split('.').map((n) => Number(n));
  const preSuffix = options.prerelease ? `-${String(options.prerelease).replace(/^-+/, '')}` : '';

  let next;
  if (spec === 'patch') {
    next = `${maj}.${min}.${pat + 1}${preSuffix}`;
  } else if (spec === 'minor') {
    next = `${maj}.${min + 1}.0${preSuffix}`;
  } else if (spec === 'major') {
    next = `${maj + 1}.0.0${preSuffix}`;
  } else {
    next = normalizeTagToVersion(spec);
  }

  if (compareSemver(next, current) <= 0) {
    throw new Error(
      `Next version (${next}) must be strictly greater than current version (${current}).`
    );
  }
  return next;
}

export function promoteUnreleasedChangelog(changelogText, nextVersion, releaseDate, options = {}) {
  const normalized = normalizeTagToVersion(nextVersion);
  const existingHeaderRe = new RegExp(
    `^##\\s+\\[${normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`,
    'm'
  );
  if (existingHeaderRe.test(changelogText)) {
    throw new Error(`CHANGELOG.md already contains a section for [${normalized}].`);
  }

  const lines = String(changelogText || '').split(/\r?\n/);
  const unreleasedIdx = lines.findIndex((line) => /^##\s+\[Unreleased\]\s*$/i.test(line));
  if (unreleasedIdx === -1) {
    throw new Error('CHANGELOG.md is missing the "## [Unreleased]" heading.');
  }

  let nextHeadingIdx = lines.length;
  for (let i = unreleasedIdx + 1; i < lines.length; i += 1) {
    if (/^##\s+\[/.test(lines[i])) {
      nextHeadingIdx = i;
      break;
    }
  }

  const unreleasedBody = lines.slice(unreleasedIdx + 1, nextHeadingIdx).join('\n').trim();
  if (!unreleasedBody && !options.allowEmptyChangelog) {
    throw new Error(
      'CHANGELOG.md [Unreleased] section is empty. Document changes before bumping version (or pass --allow-empty-changelog).'
    );
  }

  const sectionBody = unreleasedBody || '### Changed\n- Maintenance release.';
  const before = lines.slice(0, unreleasedIdx + 1);
  const after = lines.slice(nextHeadingIdx);

  const rebuilt = [
    ...before,
    '',
    `## [${normalized}] - ${releaseDate}`,
    '',
    sectionBody,
    '',
    ...after,
  ].join('\n');

  return `${rebuilt.replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

function listExistingGitTagVersions(rootDir) {
  try {
    const out = execFileSync('git', ['tag', '-l', 'v*'], {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    })
      .toString('utf8')
      .trim();
    if (!out) return [];
    const versions = [];
    for (const line of out.split(/\r?\n/)) {
      try {
        versions.push(normalizeTagToVersion(line));
      } catch {
        // Ignore non-semver tag
      }
    }
    return versions;
  } catch {
    return [];
  }
}

export function runBumpVersion(argv = process.argv.slice(2), options = {}) {
  const rootDir = options.rootDir ? path.resolve(options.rootDir) : ROOT_DIR;
  let targetSpec = '';
  let dryRun = false;
  let allowEmptyChangelog = false;
  let prerelease = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--allow-empty-changelog') {
      allowEmptyChangelog = true;
    } else if (arg === '--prerelease' && argv[i + 1]) {
      prerelease = argv[++i];
    } else if (!arg.startsWith('-') && !targetSpec) {
      targetSpec = arg;
    }
  }

  // Validate all 3 manifests and all 3 lockfiles BEFORE computing/writing anything
  const syncState = validateVersionSync(rootDir);
  const currentVersion = syncState.version;

  const changelogPath = path.join(rootDir, 'CHANGELOG.md');
  if (!fs.existsSync(changelogPath)) {
    throw new Error('Required release file is missing: CHANGELOG.md');
  }
  const changelogRaw = fs.readFileSync(changelogPath, 'utf8');

  const nextVersion = computeNextVersion(currentVersion, targetSpec, { prerelease });
  const existingTags = options.gitTags ?? listExistingGitTagVersions(rootDir);
  for (const tagVer of existingTags) {
    if (compareSemver(nextVersion, tagVer) <= 0) {
      throw new Error(
        `Target version (${nextVersion}) must be strictly greater than existing git tag v${tagVer}.`
      );
    }
  }

  const releaseDate = options.releaseDate || new Date().toISOString().slice(0, 10);
  const nextChangelog = promoteUnreleasedChangelog(changelogRaw, nextVersion, releaseDate, {
    allowEmptyChangelog,
  });

  const updatedFiles = [
    ...VERSIONED_MANIFEST_PATHS,
    ...VERSIONED_LOCKFILE_PATHS,
    'CHANGELOG.md',
  ];

  if (!dryRun) {
    // Only mutate top-level version and packages[""].version; never alter dependencies/integrity
    for (const manifest of syncState.manifests) {
      manifest.json.version = nextVersion;
      writeFileAtomic(manifest.filePath, `${JSON.stringify(manifest.json, null, 2)}\n`);
    }
    for (const lockfile of syncState.lockfiles) {
      lockfile.json.version = nextVersion;
      lockfile.json.packages[''].version = nextVersion;
      writeFileAtomic(lockfile.filePath, `${JSON.stringify(lockfile.json, null, 2)}\n`);
    }
    writeFileAtomic(changelogPath, nextChangelog);
    generateBuildInfo({ rootDir, writeFile: true });
  }

  return {
    previousVersion: currentVersion,
    nextVersion,
    tag: `v${nextVersion}`,
    dryRun,
    updatedFiles,
  };
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  try {
    const res = runBumpVersion();
    console.log(
      `${res.dryRun ? '[DRY-RUN] ' : ''}Bumped Jarvis version: ${res.previousVersion} -> ${res.nextVersion} (tag ${res.tag})`
    );
  } catch (err) {
    console.error(`[ERROR] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
