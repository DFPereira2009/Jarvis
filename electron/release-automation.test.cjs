const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..');
const WORKFLOW_DIR = path.join(ROOT_DIR, '.github', 'workflows');

function loadPrepareReleaseNotes() {
  return import(pathToFileURL(path.join(ROOT_DIR, 'scripts', 'prepare-release-notes.mjs')).href);
}

function createTempReleaseRepo(version, changelogBody = '### Added\n- Feature A.\n\n### Fixed\n- Bug B.') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-phase6-'));
  fs.mkdirSync(path.join(dir, 'electron', 'dist-installer'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'jarvis-desktop', version }, null, 2));
  fs.writeFileSync(path.join(dir, 'electron', 'package.json'), JSON.stringify({ name: 'jarvis-desktop', version }, null, 2));
  fs.writeFileSync(
    path.join(dir, 'electron', 'build-info.json'),
    JSON.stringify({ version, buildId: `${version}-test1234`, builtAt: '2026-12-26T10:00:00.000Z', gitSha: null }, null, 2)
  );
  fs.writeFileSync(
    path.join(dir, 'CHANGELOG.md'),
    `# Changelog\n\n## [Unreleased]\n\n## [${version}] - 2026-12-26\n\n${changelogBody}\n`
  );
  const installerDir = path.join(dir, 'electron', 'dist-installer');
  const setupName = `Jarvis-Setup-${version}-x64.exe`;
  const portableName = `Jarvis-Portable-${version}-x64.exe`;
  const setupBuf = Buffer.from(`setup-binary-${version}`);
  const portableBuf = Buffer.from(`portable-binary-${version}`);
  fs.writeFileSync(path.join(installerDir, setupName), setupBuf);
  fs.writeFileSync(path.join(installerDir, portableName), portableBuf);
  fs.writeFileSync(path.join(installerDir, `${setupName}.blockmap`), Buffer.from('blockmap-data'));
  fs.writeFileSync(
    path.join(installerDir, 'latest.yml'),
    `version: ${version}\npath: ${setupName}\n`
  );
  const setupHash = crypto.createHash('sha256').update(setupBuf).digest('hex');
  const portableHash = crypto.createHash('sha256').update(portableBuf).digest('hex');
  fs.writeFileSync(
    path.join(installerDir, 'SHA256SUMS.txt'),
    `${setupHash}  ${setupName}\n${portableHash}  ${portableName}\n`
  );
  return { dir, installerDir, setupName, portableName, setupHash, portableHash };
}

test('phase6: classifies Alpha, Beta, RC, unknown prerelease, and Stable channels accurately', async () => {
  const mod = await loadPrepareReleaseNotes();

  assert.deepEqual(mod.classifyReleaseChannel('1.3.0'), {
    channel: 'stable',
    label: 'Stable',
    badge: '🌟 Stable Release',
    isPrerelease: false,
    makeLatest: true,
  });

  const alpha = mod.classifyReleaseChannel('1.4.0-alpha.1');
  assert.equal(alpha.channel, 'alpha');
  assert.equal(alpha.label, 'Alpha');
  assert.equal(alpha.isPrerelease, true);
  assert.equal(alpha.makeLatest, false);

  const beta = mod.classifyReleaseChannel('1.4.0-Beta.2');
  assert.equal(beta.channel, 'beta');
  assert.equal(beta.label, 'Beta');
  assert.equal(beta.isPrerelease, true);
  assert.equal(beta.makeLatest, false);

  const rc = mod.classifyReleaseChannel('1.4.0-RC.1');
  assert.equal(rc.channel, 'rc');
  assert.equal(rc.label, 'Release Candidate (RC)');
  assert.equal(rc.isPrerelease, true);
  assert.equal(rc.makeLatest, false);

  const unknownPre = mod.classifyReleaseChannel('1.4.0-preview.3');
  assert.equal(unknownPre.channel, 'prerelease');
  assert.equal(unknownPre.isPrerelease, true);
  assert.equal(unknownPre.makeLatest, false);

  // Never allow pre-release versions to be explicitly forced as Stable
  assert.throws(() => mod.assertReleaseChannelMatches('1.4.0-alpha.1', 'stable'), /Refusing to classify/i);
  assert.throws(() => mod.assertReleaseChannelMatches('1.4.0-beta.1', 'stable'), /Refusing to classify/i);
  assert.throws(() => mod.assertReleaseChannelMatches('1.4.0-rc.1', 'stable'), /Refusing to classify/i);
  assert.throws(() => mod.assertReleaseChannelMatches('1.4.0-preview.1', 'stable'), /Refusing to classify/i);
  assert.throws(() => mod.assertReleaseChannelMatches('1.4.0', 'beta'), /does not match/i);
  assert.throws(() => mod.assertReleaseChannelMatches('1.4.0', 'canary'), /Invalid release channel/i);
  assert.equal(mod.assertReleaseChannelMatches('1.4.0-rc.1', 'rc').channel, 'rc');
});

test('phase6: runPrepareReleaseNotes generates channel-accurate notes and release-env.json end-to-end', async () => {
  const mod = await loadPrepareReleaseNotes();

  const cases = [
    { version: '1.3.0', channel: 'stable', label: 'Stable', isPrerelease: false, makeLatest: true },
    { version: '1.4.0-alpha.1', channel: 'alpha', label: 'Alpha', isPrerelease: true, makeLatest: false },
    { version: '1.4.0-beta.2', channel: 'beta', label: 'Beta', isPrerelease: true, makeLatest: false },
    { version: '1.4.0-rc.1', channel: 'rc', label: 'Release Candidate (RC)', isPrerelease: true, makeLatest: false },
  ];

  for (const c of cases) {
    const tmp = createTempReleaseRepo(c.version);
    try {
      const notesOut = path.join(tmp.installerDir, 'release-notes.md');
      const envOut = path.join(tmp.installerDir, 'release-env.json');
      const meta = mod.runPrepareReleaseNotes(
        [
          '--tag', `v${c.version}`,
          '--installer-dir', tmp.installerDir,
          '--out', notesOut,
          '--env-out', envOut,
          '--signed-status', 'unsigned',
          '--require-updater-metadata',
        ],
        { rootDir: tmp.dir }
      );

      assert.equal(meta.version, c.version);
      assert.equal(meta.tag, `v${c.version}`);
      assert.equal(meta.channel, c.channel);
      assert.equal(meta.channelLabel, c.label);
      assert.equal(meta.isPrerelease, c.isPrerelease);
      assert.equal(meta.makeLatest, c.makeLatest);
      assert.equal(meta.setupFile, tmp.setupName);
      assert.equal(meta.portableFile, tmp.portableName);

      const notes = fs.readFileSync(notesOut, 'utf-8');
      assert.match(notes, /System Requirements & Limitations/);
      assert.match(notes, /### Added/);
      assert.match(notes, /### Fixed/);
      assert.match(notes, new RegExp(tmp.setupHash));
      assert.match(notes, new RegExp(tmp.portableHash));
      assert.match(notes, new RegExp(`"channel":"${c.channel}"`));
      if (c.isPrerelease) {
        assert.match(notes, /Pre-release Notice:/);
      } else {
        assert.doesNotMatch(notes, /Pre-release Notice:/);
      }

      const savedEnv = JSON.parse(fs.readFileSync(envOut, 'utf-8'));
      assert.equal(savedEnv.channel, c.channel);
      assert.equal(savedEnv.makeLatest, c.makeLatest);
    } finally {
      fs.rmSync(tmp.dir, { recursive: true, force: true });
    }
  }
});

test('phase6: blocks secrets/PII in release notes and rejects empty, traversed, duplicate, or incomplete artifacts', async () => {
  const mod = await loadPrepareReleaseNotes();

  // Secret & PII leak checks
  assert.doesNotThrow(() =>
    mod.assertNoSecretsInReleaseNotes('## Jarvis v1.3.0\nChecksum: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  );
  assert.throws(
    () => mod.assertNoSecretsInReleaseNotes('token: ghp_1234567890abcdefghij1234567890'),
    /github-token/
  );
  assert.throws(
    () => mod.assertNoSecretsInReleaseNotes('key: sk-proj-1234567890abcdefghij'),
    /api-key/
  );
  assert.throws(
    () => mod.assertNoSecretsInReleaseNotes('Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'),
    /bearer-token/
  );
  assert.throws(
    () => mod.assertNoSecretsInReleaseNotes('-----BEGIN RSA PRIVATE KEY-----\nabc'),
    /private-key/
  );
  assert.throws(
    () => mod.assertNoSecretsInReleaseNotes('Build log from C:\\Users\\someone\\Desktop\\Jarvis'),
    /personal-windows-path/
  );

  // Artifact emptiness, path traversal, duplicate, and completeness checks
  const tmp = createTempReleaseRepo('1.3.0');
  try {
    // 0-byte blockmap
    fs.writeFileSync(path.join(tmp.installerDir, `${tmp.setupName}.blockmap`), Buffer.alloc(0));
    assert.throws(() => mod.verifyRequiredUpdaterArtifacts(tmp.installerDir, '1.3.0'), /empty/i);
    fs.writeFileSync(path.join(tmp.installerDir, `${tmp.setupName}.blockmap`), Buffer.from('ok'));

    // 0-byte installer
    fs.writeFileSync(path.join(tmp.installerDir, tmp.portableName), Buffer.alloc(0));
    assert.throws(() => mod.verifyRequiredUpdaterArtifacts(tmp.installerDir, '1.3.0'), /empty/i);
    const portableBuf = Buffer.from('portable-restored');
    fs.writeFileSync(path.join(tmp.installerDir, tmp.portableName), portableBuf);
    const portableHash = crypto.createHash('sha256').update(portableBuf).digest('hex');

    // Missing expected binary in SHA256SUMS.txt
    fs.writeFileSync(path.join(tmp.installerDir, 'SHA256SUMS.txt'), `${tmp.setupHash}  ${tmp.setupName}\n`);
    assert.throws(
      () => mod.verifySha256Sums(tmp.installerDir, { expectedFiles: [tmp.setupName, tmp.portableName] }),
      /missing from SHA256SUMS\.txt/i
    );

    // Duplicate entry
    fs.writeFileSync(
      path.join(tmp.installerDir, 'SHA256SUMS.txt'),
      `${tmp.setupHash}  ${tmp.setupName}\n${tmp.setupHash}  ${tmp.setupName}\n`
    );
    assert.throws(() => mod.verifySha256Sums(tmp.installerDir), /Duplicate entry/i);

    // Path traversal entry
    fs.writeFileSync(
      path.join(tmp.installerDir, 'SHA256SUMS.txt'),
      `${tmp.setupHash}  ../${tmp.setupName}\n`
    );
    assert.throws(() => mod.verifySha256Sums(tmp.installerDir), /Unsafe filename/i);

    // Valid complete file passes
    fs.writeFileSync(
      path.join(tmp.installerDir, 'SHA256SUMS.txt'),
      `${tmp.setupHash}  ${tmp.setupName}\n${portableHash}  ${tmp.portableName}\n`
    );
    assert.equal(
      mod.verifySha256Sums(tmp.installerDir, { expectedFiles: [tmp.setupName, tmp.portableName] }).entries.length,
      2
    );
  } finally {
    fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
});

test('phase6: GitHub Actions workflows satisfy structural, security, concurrency, and release-safety checks', () => {
  const buildWinPath = path.join(WORKFLOW_DIR, 'build-windows.yml');
  const ciPath = path.join(WORKFLOW_DIR, 'ci.yml');

  for (const wfPath of [buildWinPath, ciPath]) {
    const content = fs.readFileSync(wfPath, 'utf-8');
    // Basic YAML hygiene checks
    assert.equal(content.includes('\t'), false, `${path.basename(wfPath)} must not contain tabs`);
    assert.match(content, /^name:\s+\S+/m);
    assert.match(content, /^on:\s*$/m);
    assert.match(content, /^permissions:\s*\n\s*contents:\s*read\b/m);
    assert.match(content, /^concurrency:\s*$/m);
    assert.match(content, /^jobs:\s*$/m);
    assert.match(content, /timeout-minutes:\s*\d+/);

    // Every third-party action must be pinned to a full 40-char commit SHA
    const usesMatches = [...content.matchAll(/uses:\s*([^\s]+)/g)];
    assert.ok(usesMatches.length >= 2);
    for (const match of usesMatches) {
      const ref = match[1];
      assert.match(ref, /^[^@]+@[0-9a-f]{40}$/, `Action must be pinned to commit SHA: ${ref}`);
    }
  }

  const winWorkflow = fs.readFileSync(buildWinPath, 'utf-8');
  assert.match(winWorkflow, /tags:\s*\n\s*-\s*['"]v\*['"]/);
  assert.match(winWorkflow, /cancel-in-progress:\s*false/);
  assert.match(winWorkflow, /per_page=100/);
  assert.match(winWorkflow, /needs:\s*build-and-test/);
  assert.match(winWorkflow, /body_path:\s*dist-release\/release-notes\.md/);
  assert.match(winWorkflow, /draft:\s*false/);
  assert.match(winWorkflow, /fail_on_unmatched_files:\s*true/);
  assert.match(winWorkflow, /sha256sum -c SHA256SUMS\.txt/);
  assert.match(winWorkflow, /Refusing to overwrite already-published non-draft GitHub Release/);
  assert.match(winWorkflow, /Pre-release|Release Candidate \(RC\)/);
  assert.match(winWorkflow, /hasPrereleaseSuffix && makeLatest/);

  // Ensure dynamic ref/repo values are NOT interpolated inline inside run: script lines
  const runBlockLines = [];
  const lines = winWorkflow.split(/\r?\n/);
  let inRunIndent = -1;
  for (const line of lines) {
    const indent = line.length - line.trimStart().length;
    if (/^\s*run:\s*/.test(line)) {
      inRunIndent = indent;
      if (/\$\{\{\s*github\.(ref|ref_name|repository)/.test(line)) {
        runBlockLines.push(line);
      }
      continue;
    }
    if (inRunIndent !== -1) {
      if (line.trim() === '' || indent > inRunIndent) {
        if (/\$\{\{\s*github\.(ref|ref_name|repository)/.test(line)) {
          runBlockLines.push(line);
        }
      } else {
        inRunIndent = -1;
      }
    }
  }
  assert.deepEqual(runBlockLines, [], 'Workflow must pass github.* values via env: instead of inline run: interpolation');

  // Verify no version bump occurred during Phase 6
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8'));
  const electronPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'electron', 'package.json'), 'utf-8'));
  assert.equal(rootPkg.version, electronPkg.version);
});
