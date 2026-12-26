#!/usr/bin/env node
/**
 * Monotonic semantic version bumper for Jarvis.
 * Keeps root package.json, electron/package.json, CHANGELOG.md, and build metadata synchronized.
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

  const rootPkgPath = path.join(rootDir, 'package.json');
  const electronPkgPath = path.join(rootDir, 'electron', 'package.json');
  const changelogPath = path.join(rootDir, 'CHANGELOG.md');

  const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
  const electronPkg = JSON.parse(fs.readFileSync(electronPkgPath, 'utf8'));
  const changelogRaw = fs.readFileSync(changelogPath, 'utf8');

  const rootVer = normalizeTagToVersion(rootPkg.version);
  const electronVer = normalizeTagToVersion(electronPkg.version);
  if (rootVer !== electronVer) {
    throw new Error(
      `Cannot bump: package.json (${rootVer}) and electron/package.json (${electronVer}) do not match.`
    );
  }

  const nextVersion = computeNextVersion(rootVer, targetSpec, { prerelease });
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

  if (!dryRun) {
    rootPkg.version = nextVersion;
    electronPkg.version = nextVersion;
    fs.writeFileSync(rootPkgPath, `${JSON.stringify(rootPkg, null, 2)}\n`, 'utf8');
    fs.writeFileSync(electronPkgPath, `${JSON.stringify(electronPkg, null, 2)}\n`, 'utf8');
    for (const relLock of [
      'package-lock.json',
      path.join('electron', 'package-lock.json'),
      path.join('electron', 'server-runtime', 'package-lock.json'),
    ]) {
      const lockPath = path.join(rootDir, relLock);
      if (!fs.existsSync(lockPath)) continue;
      const lockJson = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      lockJson.version = nextVersion;
      if (lockJson.packages && lockJson.packages['']) {
        lockJson.packages[''].version = nextVersion;
      }
      fs.writeFileSync(lockPath, `${JSON.stringify(lockJson, null, 2)}\n`, 'utf8');
    }
    fs.writeFileSync(changelogPath, nextChangelog, 'utf8');
    generateBuildInfo({ rootDir, writeFile: true });
  }

  return {
    previousVersion: rootVer,
    nextVersion,
    tag: `v${nextVersion}`,
    dryRun,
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
