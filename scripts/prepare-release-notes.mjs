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

export function classifyReleaseChannel(version) {
  const norm = normalizeTagToVersion(version);
  const dashIdx = norm.indexOf('-');
  if (dashIdx === -1) {
    return {
      channel: 'stable',
      label: 'Stable',
      badge: '🌟 Stable Release',
      isPrerelease: false,
      makeLatest: true,
    };
  }

  const prereleaseTag = norm.slice(dashIdx + 1).toLowerCase();
  if (/^alpha(?:[.-]|$)/.test(prereleaseTag)) {
    return {
      channel: 'alpha',
      label: 'Alpha',
      badge: '🧪 Alpha (Pre-release)',
      isPrerelease: true,
      makeLatest: false,
    };
  }
  if (/^beta(?:[.-]|$)/.test(prereleaseTag)) {
    return {
      channel: 'beta',
      label: 'Beta',
      badge: '🧪 Beta (Pre-release)',
      isPrerelease: true,
      makeLatest: false,
    };
  }
  if (/^rc(?:[.-]|$)/.test(prereleaseTag)) {
    return {
      channel: 'rc',
      label: 'Release Candidate (RC)',
      badge: '🔎 Release Candidate (RC — Pre-release)',
      isPrerelease: true,
      makeLatest: false,
    };
  }
  return {
    channel: 'prerelease',
    label: 'Pre-release',
    badge: '🧪 Pre-release (Preview Build)',
    isPrerelease: true,
    makeLatest: false,
  };
}

export function assertReleaseChannelMatches(version, explicitChannel) {
  const classified = classifyReleaseChannel(version);
  if (!explicitChannel) return classified;
  const normalizedExpected = String(explicitChannel).trim().toLowerCase();
  const allowed = new Set(['alpha', 'beta', 'rc', 'prerelease', 'stable']);
  if (!allowed.has(normalizedExpected)) {
    throw new Error(
      `Invalid release channel "${explicitChannel}". Expected one of: alpha, beta, rc, prerelease, stable.`
    );
  }
  if (normalizedExpected === 'stable' && classified.isPrerelease) {
    throw new Error(
      `Refusing to classify pre-release version "${normalizeTagToVersion(version)}" (${classified.label}) as Stable.`
    );
  }
  if (normalizedExpected !== classified.channel) {
    throw new Error(
      `Explicit release channel "${normalizedExpected}" does not match version "${normalizeTagToVersion(version)}" (classified as "${classified.channel}").`
    );
  }
  return classified;
}

export function isPrereleaseVersion(version) {
  return classifyReleaseChannel(version).isPrerelease;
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
    const stat = fs.statSync(full);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`Required Windows release artifact is empty: ${name}`);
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
  for (const bm of blockmaps) {
    const stat = fs.statSync(path.join(installerDir, bm));
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`electron-updater blockmap artifact is empty: ${bm}`);
    }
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

export function verifySha256Sums(installerDir, options = {}) {
  const sumsPath = path.join(installerDir, 'SHA256SUMS.txt');
  if (!fs.existsSync(sumsPath)) {
    throw new Error(`Missing checksum file: ${sumsPath}`);
  }
  const raw = fs.readFileSync(sumsPath, 'utf-8').trim();
  if (!raw) {
    throw new Error(`Checksum file is empty: ${sumsPath}`);
  }

  const entries = [];
  const seenFiles = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) {
      throw new Error(`Invalid line in SHA256SUMS.txt: "${trimmed}"`);
    }
    const expectedHash = match[1].toLowerCase();
    const filename = match[2].trim();
    if (
      !filename ||
      filename.includes('..') ||
      filename.includes('/') ||
      filename.includes('\\') ||
      path.basename(filename) !== filename
    ) {
      throw new Error(`Unsafe filename in SHA256SUMS.txt: "${filename}"`);
    }
    if (seenFiles.has(filename)) {
      throw new Error(`Duplicate entry in SHA256SUMS.txt: "${filename}"`);
    }
    seenFiles.add(filename);
    const filePath = path.join(installerDir, filename);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Artifact listed in SHA256SUMS.txt is missing: ${filePath}`);
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`Artifact listed in SHA256SUMS.txt is empty: ${filename}`);
    }
    const actualHash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    if (actualHash !== expectedHash) {
      throw new Error(
        `SHA-256 mismatch for ${filename}: expected ${expectedHash}, got ${actualHash}`
      );
    }
    const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);
    entries.push({ filename, sha256: expectedHash, sizeMb });
  }

  if (entries.length === 0) {
    throw new Error('No verifiable checksum entries found in SHA256SUMS.txt.');
  }

  if (Array.isArray(options.expectedFiles)) {
    for (const expectedName of options.expectedFiles) {
      if (!seenFiles.has(expectedName)) {
        throw new Error(`Expected release artifact missing from SHA256SUMS.txt: ${expectedName}`);
      }
    }
  }

  return { raw, entries };
}

const RELEASE_NOTES_SECRET_PATTERNS = [
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { id: 'api-key', re: /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|nvapi-[A-Za-z0-9_-]{16,}|tvly-[A-Za-z0-9_-]{16,}|BSA_[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/ },
  { id: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._\-+=/]{20,}\b/i },
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { id: 'personal-windows-path', re: /[A-Za-z]:[\\/]Users[\\/](?!Public[\\/]|Default[\\/]|<[^>]+>[\\/])[^\\/\s`"']+[\\/]/i },
];

export function assertNoSecretsInReleaseNotes(markdownText) {
  const text = String(markdownText || '');
  for (const rule of RELEASE_NOTES_SECRET_PATTERNS) {
    if (rule.re.test(text)) {
      throw new Error(
        `Release notes failed secret/PII safety check (matched rule: ${rule.id}). Remove sensitive data before publishing.`
      );
    }
  }
  return true;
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
  const channelInfo = classifyReleaseChannel(version);
  const { isPrerelease, channel, label, badge } = channelInfo;
  const setupFilename = `Jarvis-Setup-${version}-x64.exe`;
  const portableFilename = `Jarvis-Portable-${version}-x64.exe`;

  const metaPayload = {
    version,
    channel,
    isPrerelease,
    buildId: buildId || null,
    builtAt: builtAt || null,
    gitSha: gitSha || null,
    platform: 'win32',
    arch: 'x64',
  };

  const sections = [
    `<!-- jarvis-release-meta:${JSON.stringify(metaPayload)} -->`,
    `## Jarvis v${version} ${isPrerelease ? `(${label})` : '— Windows Desktop Release'}`,
    '',
    `> **Release Channel:** ${badge}`,
    ...(buildId ? [`> **Build ID:** \`${buildId}\`${builtAt ? ` · **Built:** \`${builtAt}\`` : ''}`] : []),
    ...(isPrerelease
      ? [
          '',
          `> **Pre-release Notice:** This is a **${label}** build intended for early testing and feedback. It is **not** marked as the latest Stable release.`,
        ]
      : []),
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
    '',
    '### System Requirements & Limitations',
    '',
    '- **OS & Architecture:** Windows 10 / 11 (64-bit x64).',
    '- **End-user prerequisites:** None — Node.js, Git, and Python are not required.',
    '- **Local & Cloud AI:** Local models run optionally via an external Ollama installation (memory/VRAM requirements depend on the chosen model). Cloud providers (OpenRouter, NVIDIA NIM, Google Gemini) require your own API keys configured inside Jarvis.',
    '- **Browser & Hardware:** Embedded browser context extraction and native Windows audio controls run inside the Windows desktop app; web-preview builds have reduced OS integration.',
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
      `Get-FileHash .\\${portableFilename} -Algorithm SHA256`,
      '```'
    );
  }

  const markdown = `${sections.join('\n')}\n`;
  assertNoSecretsInReleaseNotes(markdown);
  return markdown;
}

function parseArgs(argv) {
  const parsed = {
    tag: null,
    version: null,
    channel: null,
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
    } else if (arg === '--channel' && argv[i + 1]) {
      parsed.channel = argv[++i];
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

function readEmbeddedBuildInfo(rootDir = ROOT_DIR) {
  const electronInfoPath = path.join(rootDir, 'electron', 'build-info.json');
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
  const genPath = path.join(rootDir, 'src', 'shared', 'build-info.generated.ts');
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

export function runPrepareReleaseNotes(argv = process.argv.slice(2), options = {}) {
  const rootDir = options.rootDir ? path.resolve(options.rootDir) : ROOT_DIR;
  const opts = parseArgs(argv);
  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));
  const electronPkg = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'electron', 'package.json'), 'utf-8')
  );
  const changelog = fs.readFileSync(path.join(rootDir, 'CHANGELOG.md'), 'utf-8');

  const version = assertReleaseVersionsMatch({
    rootVersion: rootPkg.version,
    electronVersion: electronPkg.version,
    tagOrVersion: opts.tag || opts.version,
  });

  const channelInfo = assertReleaseChannelMatches(version, opts.channel);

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

  const embeddedBuild = readEmbeddedBuildInfo(rootDir);
  const buildId = embeddedBuild.version === version ? embeddedBuild.buildId : null;
  const builtAt = embeddedBuild.version === version ? embeddedBuild.builtAt : null;
  const gitSha = embeddedBuild.version === version ? embeddedBuild.gitSha : null;

  const { body } = parseChangelogSection(changelog, version);
  const setupFile = `Jarvis-Setup-${version}-x64.exe`;
  const portableFile = `Jarvis-Portable-${version}-x64.exe`;

  let checksumsRaw = null;
  if (!opts.skipArtifacts) {
    let expectedFiles = null;
    if (opts.requireUpdaterMetadata) {
      const checked = verifyRequiredUpdaterArtifacts(opts.installerDir, version);
      expectedFiles = [checked.expectedSetup, checked.expectedPortable];
      console.log(`==> Verified required updater artifacts (latest.yml + ${checked.blockmaps.length} blockmap file(s)).`);
    }
    const verified = verifySha256Sums(opts.installerDir, { expectedFiles });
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
    isPrerelease: channelInfo.isPrerelease,
    makeLatest: channelInfo.makeLatest,
    channel: channelInfo.channel,
    channelLabel: channelInfo.label,
    signedStatus: opts.signedStatus,
    setupFile,
    portableFile,
    checksumFile: 'SHA256SUMS.txt',
    updaterMetadataFile: 'latest.yml',
    releaseNotesPath: opts.out,
  };
  fs.mkdirSync(path.dirname(opts.envOut), { recursive: true });
  fs.writeFileSync(opts.envOut, `${JSON.stringify(metadata, null, 2)}\n`, 'utf-8');

  console.log(`==> Wrote GitHub Release notes for v${version} (${metadata.channelLabel}) to ${path.relative(rootDir, opts.out)}`);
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
