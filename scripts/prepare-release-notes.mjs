#!/usr/bin/env node
/**
 * Validates release version parity, verifies Windows artifact SHA-256 checksums,
 * determines release channel (stable vs. prerelease), records code-signing status,
 * and builds GitHub Release markdown notes from CHANGELOG.md.
 *
 * Usage:
 *   node scripts/prepare-release-notes.mjs [--tag v1.0.0 | --version 1.0.0] [--out <path>] [--skip-artifacts] [--signed-status <signed|unsigned>]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export function normalizeTagToVersion(tagOrVersion) {
  const cleaned = String(tagOrVersion || '').trim().replace(/^refs\/tags\//, '').replace(/^v/i, '');
  if (!cleaned || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(cleaned)) {
    throw new Error(`Invalid semantic version or tag: "${tagOrVersion}"`);
  }
  return cleaned;
}

export function isPrereleaseVersion(version) {
  const norm = normalizeTagToVersion(version);
  return norm.includes('-');
}

export function assertReleaseVersionsMatch({ rootVersion, electronVersion, tagOrVersion }) {
  const normalizedRoot = normalizeTagToVersion(rootVersion);
  const normalizedElectron = normalizeTagToVersion(electronVersion);
  if (normalizedRoot !== normalizedElectron) {
    throw new Error(
      `Version mismatch between package.json (${normalizedRoot}) and electron/package.json (${normalizedElectron}).`
    );
  }
  if (tagOrVersion) {
    const normalizedTag = normalizeTagToVersion(tagOrVersion);
    if (normalizedTag !== normalizedRoot) {
      throw new Error(
        `Git tag version (${normalizedTag}) does not match package.json version (${normalizedRoot}).`
      );
    }
  }
  return normalizedRoot;
}

export function compareSemver(a, b) {
  const parse = (raw) => {
    const clean = normalizeTagToVersion(raw);
    const [core, prerelease = ''] = clean.split('-', 2);
    const [major, minor, patch] = core.split('.').map((n) => Number(n));
    return { major, minor, patch, prerelease: prerelease ? prerelease.split('.') : [] };
  };
  const va = parse(a);
  const vb = parse(b);
  if (va.major !== vb.major) return va.major - vb.major;
  if (va.minor !== vb.minor) return va.minor - vb.minor;
  if (va.patch !== vb.patch) return va.patch - vb.patch;
  if (va.prerelease.length === 0 && vb.prerelease.length === 0) return 0;
  if (va.prerelease.length === 0) return 1;
  if (vb.prerelease.length === 0) return -1;
  const len = Math.max(va.prerelease.length, vb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const pa = va.prerelease[i];
    const pb = vb.prerelease[i];
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    const na = /^\d+$/.test(pa) ? Number(pa) : NaN;
    const nb = /^\d+$/.test(pb) ? Number(pb) : NaN;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return na - nb;
    } else if (!Number.isNaN(na)) {
      return -1;
    } else if (!Number.isNaN(nb)) {
      return 1;
    } else if (pa !== pb) {
      return pa < pb ? -1 : 1;
    }
  }
  return 0;
}

export function assertVersionNotLowerThan(targetVersion, minVersion) {
  if (!minVersion) return;
  const cmp = compareSemver(targetVersion, minVersion);
  if (cmp < 0) {
    throw new Error(
      `Release version (${normalizeTagToVersion(targetVersion)}) is lower than minimum allowed/published version (${normalizeTagToVersion(minVersion)}). Refusing downgrade.`
    );
  }
}

export function assertMonotonicAgainstPublishedReleases({
  targetVersion,
  publishedTags = [],
  allowSameTag = false,
}) {
  const target = normalizeTagToVersion(targetVersion);
  for (const rawTag of publishedTags) {
    let existing;
    try {
      existing = normalizeTagToVersion(rawTag);
    } catch {
      continue;
    }
    const cmp = compareSemver(target, existing);
    if (cmp < 0) {
      throw new Error(
        `Release version (${target}) is lower than already-published GitHub release (${existing}). Refusing out-of-order release.`
      );
    }
    if (cmp === 0 && !allowSameTag) {
      throw new Error(
        `Release version (${target}) already exists as published GitHub release (${existing}). Bump semantic version before releasing.`
      );
    }
  }
  return target;
}

export function verifyRequiredUpdaterArtifacts(installerDir, version) {
  const expectedSetup = `Jarvis-Setup-${version}-x64.exe`;
  const expectedPortable = `Jarvis-Portable-${version}-x64.exe`;
  const requiredExact = [expectedSetup, expectedPortable, 'latest.yml', 'SHA256SUMS.txt'];
  for (const name of requiredExact) {
    const full = path.join(installerDir, name);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing required Windows release artifact: ${name}`);
    }
  }
  const latestYmlRaw = fs.readFileSync(path.join(installerDir, 'latest.yml'), 'utf-8');
  const ymlVersionMatch = latestYmlRaw.match(/^version:\s*['"]?([^'"\r\n]+)['"]?/m);
  if (!ymlVersionMatch || normalizeTagToVersion(ymlVersionMatch[1]) !== normalizeTagToVersion(version)) {
    throw new Error(
      `latest.yml version (${ymlVersionMatch?.[1] ?? 'missing'}) does not match release version (${version}).`
    );
  }
  if (!latestYmlRaw.includes(expectedSetup)) {
    throw new Error(`latest.yml does not reference expected installer "${expectedSetup}".`);
  }
  const blockmaps = fs.readdirSync(installerDir).filter((f) => f.endsWith('.blockmap'));
  if (blockmaps.length === 0) {
    throw new Error(`Missing required electron-updater blockmap artifact (*.blockmap) in ${installerDir}`);
  }
  return { expectedSetup, expectedPortable, blockmaps };
}

export function parseChangelogSection(changelogText, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lines = String(changelogText || '').split(/\r?\n/);
  const headingRegex = new RegExp(`^##\\s+\\[${escaped}\\](?:\\s+-\\s*(.*))?\\s*$`);

  let startIndex = -1;
  let headingLine = '';
  for (let i = 0; i < lines.length; i += 1) {
    if (headingRegex.test(lines[i])) {
      startIndex = i + 1;
      headingLine = lines[i];
      break;
    }
  }

  if (startIndex === -1) {
    throw new Error(`CHANGELOG.md does not contain a "## [${version}]" section.`);
  }

  const bodyLines = [];
  for (let i = startIndex; i < lines.length; i += 1) {
    if (/^##\s+\[/.test(lines[i])) break;
    bodyLines.push(lines[i]);
  }

  const body = bodyLines.join('\n').trim();
  if (!body) {
    throw new Error(`CHANGELOG.md section "## [${version}]" is empty.`);
  }
  return { heading: headingLine, body };
}

export function verifySha256Sums(installerDir) {
  const sumsPath = path.join(installerDir, 'SHA256SUMS.txt');
  if (!fs.existsSync(sumsPath)) {
    throw new Error(`Missing checksum file: ${sumsPath}`);
  }
  const raw = fs.readFileSync(sumsPath, 'utf-8').trim();
  if (!raw) {
    throw new Error(`Checksum file is empty: ${sumsPath}`);
  }

  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) {
      throw new Error(`Invalid line in SHA256SUMS.txt: "${trimmed}"`);
    }
    const expectedHash = match[1].toLowerCase();
    const filename = match[2].trim();
    const filePath = path.join(installerDir, filename);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Artifact listed in SHA256SUMS.txt is missing: ${filePath}`);
    }
    const actualHash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    if (actualHash !== expectedHash) {
      throw new Error(
        `SHA-256 mismatch for ${filename}: expected ${expectedHash}, got ${actualHash}`
      );
    }
    const sizeMb = (fs.statSync(filePath).size / (1024 * 1024)).toFixed(2);
    entries.push({ filename, sha256: expectedHash, sizeMb });
  }

  if (entries.length === 0) {
    throw new Error('No verifiable checksum entries found in SHA256SUMS.txt.');
  }

  return { raw, entries };
}

export function buildReleaseNotes({
  version,
  changelogBody,
  checksumsRaw = null,
  signedStatus = 'unsigned',
  buildId = null,
  builtAt = null,
  gitSha = null,
}) {
  const isPrerelease = isPrereleaseVersion(version);
  const setupFilename = `Jarvis-Setup-${version}-x64.exe`;
  const portableFilename = `Jarvis-Portable-${version}-x64.exe`;

  const metaPayload = {
    version,
    buildId: buildId || null,
    builtAt: builtAt || null,
    gitSha: gitSha || null,
    platform: 'win32',
    arch: 'x64',
  };

  const sections = [
    `<!-- jarvis-release-meta:${JSON.stringify(metaPayload)} -->`,
    `## Jarvis v${version} ${isPrerelease ? '(Pre-release)' : '— Windows Desktop Release'}`,
    '',
    `> **Release Channel:** ${isPrerelease ? '🧪 Pre-release (Preview Build)' : '🌟 Stable Release'}`,
    ...(buildId ? [`> **Build ID:** \`${buildId}\`${builtAt ? ` · **Built:** \`${builtAt}\`` : ''}`] : []),
    '',
    '### Quick Windows Downloads (No Node.js, Git, or Python Required)',
    '',
    '| Package | Best For | Behavior |',
    '| --- | --- | --- |',
    `| **\`${setupFilename}\`** | Most Windows 10/11 users (Recommended) | Standard installation wizard with Start Menu shortcut, Desktop shortcut, clean uninstaller, and persistent storage in \`%APPDATA%\\Jarvis\`. |`,
    `| **\`${portableFilename}\`** | USB / folder-contained usage without installation | Runs directly from any writable folder without admin rights and stores all data in \`<ExecutableFolder>\\Jarvis-Data\`. |`,
    '',
    '### Code Signing & Trust',
    '',
    signedStatus === 'signed'
      ? '✅ **Authenticode Signed**: These executables are digitally signed with an Authenticode code-signing certificate.'
      : '⚠️ **Unsigned Community Open-Source Build**: Windows Defender SmartScreen may display a warning (*"Windows protected your PC"*). Click **"More info" → "Run anyway"** after verifying the SHA-256 checksum below.',
    '',
    '### What’s Included',
    '',
    changelogBody,
  ];

  if (checksumsRaw) {
    sections.push(
      '',
      '### Verification Checksums (`SHA256SUMS.txt`)',
      '',
      '```text',
      checksumsRaw.trim(),
      '```',
      '',
      'Verify on Windows PowerShell:',
      '```powershell',
      `Get-FileHash .\\${setupFilename} -Algorithm SHA256`,
      '```'
    );
  }

  return `${sections.join('\n')}\n`;
}

function parseArgs(argv) {
  const parsed = {
    tag: null,
    version: null,
    minVersion: null,
    publishedTags: null,
    out: path.join(ROOT_DIR, 'electron', 'dist-installer', 'release-notes.md'),
    envOut: path.join(ROOT_DIR, 'electron', 'dist-installer', 'release-env.json'),
    installerDir: path.join(ROOT_DIR, 'electron', 'dist-installer'),
    skipArtifacts: false,
    requireUpdaterMetadata: false,
    signedStatus: process.env.JARVIS_SIGNED_STATUS || 'unsigned',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tag' && argv[i + 1]) {
      parsed.tag = argv[++i];
    } else if (arg === '--version' && argv[i + 1]) {
      parsed.version = argv[++i];
    } else if (arg === '--min-version' && argv[i + 1]) {
      parsed.minVersion = argv[++i];
    } else if (arg === '--published-tags' && argv[i + 1]) {
      parsed.publishedTags = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--out' && argv[i + 1]) {
      parsed.out = path.resolve(argv[++i]);
    } else if (arg === '--env-out' && argv[i + 1]) {
      parsed.envOut = path.resolve(argv[++i]);
    } else if (arg === '--installer-dir' && argv[i + 1]) {
      parsed.installerDir = path.resolve(argv[++i]);
    } else if (arg === '--signed-status' && argv[i + 1]) {
      parsed.signedStatus = argv[++i];
    } else if (arg === '--skip-artifacts') {
      parsed.skipArtifacts = true;
    } else if (arg === '--require-updater-metadata') {
      parsed.requireUpdaterMetadata = true;
    }
  }
  return parsed;
}

function readEmbeddedBuildInfo() {
  const electronInfoPath = path.join(ROOT_DIR, 'electron', 'build-info.json');
  if (fs.existsSync(electronInfoPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(electronInfoPath, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        return {
          version: typeof parsed.version === 'string' ? parsed.version : null,
          buildId: typeof parsed.buildId === 'string' ? parsed.buildId : null,
          builtAt: typeof parsed.builtAt === 'string' ? parsed.builtAt : null,
          gitSha: typeof parsed.gitSha === 'string' ? parsed.gitSha : null,
        };
      }
    } catch {
      // Fallback to TS generated module regex
    }
  }
  const genPath = path.join(ROOT_DIR, 'src', 'shared', 'build-info.generated.ts');
  if (fs.existsSync(genPath)) {
    const raw = fs.readFileSync(genPath, 'utf-8');
    return {
      version: raw.match(/version:\s*['"]([^'"]+)['"]/)?.[1] ?? null,
      buildId: raw.match(/buildId:\s*['"]([^'"]+)['"]/)?.[1] ?? null,
      builtAt: raw.match(/builtAt:\s*['"]([^'"]+)['"]/)?.[1] ?? null,
      gitSha: raw.match(/gitSha:\s*['"]([^'"]+)['"]/)?.[1] ?? null,
    };
  }
  return { version: null, buildId: null, builtAt: null, gitSha: null };
}

export function runPrepareReleaseNotes(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
  const electronPkg = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'electron', 'package.json'), 'utf-8')
  );
  const changelog = fs.readFileSync(path.join(ROOT_DIR, 'CHANGELOG.md'), 'utf-8');

  const version = assertReleaseVersionsMatch({
    rootVersion: rootPkg.version,
    electronVersion: electronPkg.version,
    tagOrVersion: opts.tag || opts.version,
  });

  if (opts.minVersion) {
    assertVersionNotLowerThan(version, opts.minVersion);
  }
  if (opts.publishedTags && opts.publishedTags.length > 0) {
    assertMonotonicAgainstPublishedReleases({
      targetVersion: version,
      publishedTags: opts.publishedTags,
      allowSameTag: false,
    });
  }

  const embeddedBuild = readEmbeddedBuildInfo();
  const buildId = embeddedBuild.version === version ? embeddedBuild.buildId : null;
  const builtAt = embeddedBuild.version === version ? embeddedBuild.builtAt : null;
  const gitSha = embeddedBuild.version === version ? embeddedBuild.gitSha : null;

  const { body } = parseChangelogSection(changelog, version);
  const isPrerelease = isPrereleaseVersion(version);

  let checksumsRaw = null;
  if (!opts.skipArtifacts) {
    if (opts.requireUpdaterMetadata) {
      const checked = verifyRequiredUpdaterArtifacts(opts.installerDir, version);
      console.log(`==> Verified required updater artifacts (latest.yml + ${checked.blockmaps.length} blockmap file(s)).`);
    }
    const verified = verifySha256Sums(opts.installerDir);
    checksumsRaw = verified.raw;
    console.log(`==> Verified ${verified.entries.length} release binary checksum(s).`);
  } else {
    console.log('==> Skipping binary checksum verification (--skip-artifacts).');
  }

  const markdown = buildReleaseNotes({
    version,
    changelogBody: body,
    checksumsRaw,
    signedStatus: opts.signedStatus,
    buildId,
    builtAt,
    gitSha,
  });

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, markdown, 'utf-8');

  const metadata = {
    version,
    tag: `v${version}`,
    buildId,
    builtAt,
    gitSha,
    platform: 'win32',
    arch: 'x64',
    isPrerelease,
    channel: isPrerelease ? 'prerelease' : 'stable',
    signedStatus: opts.signedStatus,
    setupFile: `Jarvis-Setup-${version}-x64.exe`,
    portableFile: `Jarvis-Portable-${version}-x64.exe`,
    releaseNotesPath: opts.out,
  };
  fs.mkdirSync(path.dirname(opts.envOut), { recursive: true });
  fs.writeFileSync(opts.envOut, `${JSON.stringify(metadata, null, 2)}\n`, 'utf-8');

  console.log(`==> Wrote GitHub Release notes for v${version} (${metadata.channel}) to ${path.relative(ROOT_DIR, opts.out)}`);
  return metadata;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  try {
    runPrepareReleaseNotes();
  } catch (err) {
    console.error(`[ERROR] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
