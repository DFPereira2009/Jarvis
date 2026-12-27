const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  ScreenRecorderManager,
  validateRecordingId,
  validateSourceId,
  sanitizeRecordingName,
  resolveSafeRecordingPath,
  validateVideoMimeType,
  validateImageDataUrl,
  computeCapabilities,
} = require('./screen-recorder.cjs');
const { createIpcHandlers } = require('./ipc-handlers.cjs');
const { configureSessionSecurity } = require('./security.cjs');

// Minimal valid 1x1 transparent PNG
const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`;

// Minimal valid EBML header declaring DocType "webm"
const VALID_WEBM_HEADER = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x93,
  0x42, 0x86, 0x81, 0x01,
  0x42, 0xf7, 0x81, 0x01,
  0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d, // DocType = "webm"
  0x42, 0x87, 0x81, 0x04,
]);
const MATROSKA_EBML_HEADER = Buffer.from([
  0x1a, 0x45, 0xdf, 0xa3, 0x97,
  0x42, 0x86, 0x81, 0x01,
  0x42, 0xf7, 0x81, 0x01,
  0x42, 0x82, 0x88, 0x6d, 0x61, 0x74, 0x72, 0x6f, 0x73, 0x6b, 0x61, // DocType = "matroska"
  0x42, 0x87, 0x81, 0x04,
]);

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-rec-test-'));
}

function createMockSources() {
  return [
    {
      id: 'screen:0:0',
      name: 'Entire Screen',
      display_id: '101',
      thumbnail: { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,AAA=' },
      appIcon: { isEmpty: () => true, toDataURL: () => '' },
    },
    {
      id: 'screen:1:0',
      name: 'Screen 2',
      display_id: '202',
      thumbnail: { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,BBB=' },
      appIcon: { isEmpty: () => true, toDataURL: () => '' },
    },
    {
      id: 'window:99:0',
      name: 'Visual Studio Code',
      display_id: '',
      thumbnail: { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,CCC=' },
      appIcon: { isEmpty: () => false, toDataURL: () => 'data:image/png;base64,DDD=' },
    },
  ];
}

test('screen-recorder: security validators block path traversal, reserved Windows names, invalid IDs, and fake image payloads', () => {
  // IDs
  assert.equal(validateRecordingId('rec_abcdef123456').ok, true);
  assert.equal(validateRecordingId('../etc/passwd').ok, false);
  assert.equal(validateRecordingId('a/b').ok, false);
  assert.equal(validateRecordingId('ab').ok, false);
  assert.equal(validateRecordingId('').ok, false);

  // Source IDs
  assert.equal(validateSourceId('screen:0:0').ok, true);
  assert.equal(validateSourceId('window:123:0').ok, true);
  assert.equal(validateSourceId('').ok, false);
  assert.equal(validateSourceId('screen\u0000bad').ok, false);

  // Filename sanitization including Windows reserved names
  assert.equal(sanitizeRecordingName('../../evil\\name?.webm'), 'evil-name');
  // Strip trailing dashes/dots/spaces cleanly
  assert.equal(sanitizeRecordingName('..CON.webm'), 'capture-CON');
  assert.equal(sanitizeRecordingName('nul'), 'capture-nul');
  assert.equal(sanitizeRecordingName('COM1.png'), 'capture-COM1');
  assert.equal(sanitizeRecordingName('LPT9'), 'capture-LPT9');
  assert.equal(sanitizeRecordingName('My Demo: Part 1?.webm'), 'My Demo- Part 1');
  assert.equal(sanitizeRecordingName('   '), 'jarvis-capture');

  // Path confinement
  const tmpDir = createTempDir();
  try {
    const recDir = path.join(tmpDir, 'recordings');
    fs.mkdirSync(recDir, { recursive: true });
    assert.equal(resolveSafeRecordingPath(recDir, 'valid-file.webm').ok, true);
    assert.equal(resolveSafeRecordingPath(recDir, '../outside.webm').ok, false);
    assert.equal(resolveSafeRecordingPath(recDir, 'sub/file.webm').ok, false);
    assert.equal(resolveSafeRecordingPath(recDir, 'sub\\file.webm').ok, false);
    assert.equal(resolveSafeRecordingPath(recDir, path.join(tmpDir, 'abs.webm')).ok, false);

    // MIME types
    assert.equal(validateVideoMimeType('video/webm;codecs=vp9,opus').ok, true);
    assert.equal(validateVideoMimeType('video/webm;codecs=vp8,opus').ok, true);
    assert.equal(validateVideoMimeType('video/webm').ok, true);
    assert.equal(validateVideoMimeType('text/html').ok, false);
    assert.equal(validateVideoMimeType('application/javascript').ok, false);

    // Image data URLs + magic bytes check
    assert.equal(validateImageDataUrl(VALID_PNG_DATA_URL).ok, true);
    assert.equal(validateImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=').ok, false);
    assert.equal(
      validateImageDataUrl(`data:image/png;base64,${Buffer.from('NOT_A_PNG_FILE').toString('base64')}`).ok,
      false
    );
    assert.equal(validateImageDataUrl(VALID_PNG_DATA_URL, 10).ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('screen-recorder: does NOT silently capture on init; lists screens, windows, and multi-monitor metadata on explicit request', async () => {
  const tmpDir = createTempDir();
  let getSourcesCalls = 0;
  try {
    const manager = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'win32',
      desktopCapturer: {
        getSources: async (opts) => {
          getSourcesCalls += 1;
          const all = createMockSources();
          return all.filter((s) => opts.types.some((t) => s.id.startsWith(`${t}:`)));
        },
      },
      screen: {
        getAllDisplays: () => [
          { id: 101, scaleFactor: 1, bounds: { width: 1920, height: 1080 } },
          { id: 202, scaleFactor: 1.5, bounds: { width: 1920, height: 1080 } },
        ],
        getPrimaryDisplay: () => ({ id: 101 }),
      },
    });

    // Zero silent captures on instantiation or getState()
    assert.equal(getSourcesCalls, 0);
    const state = manager.getState();
    assert.equal(state.supported, true);
    assert.equal(state.capabilities.localOnly, true);
    assert.equal(state.capabilities.cloudUploadsEnabled, false);
    assert.equal(state.capabilities.requiresExternalTools, false);
    assert.equal(state.capabilities.systemAudioLoopback, true);
    assert.equal(getSourcesCalls, 0);
    assert.equal(fs.existsSync(path.join(tmpDir, 'recordings')), false);

    // Explicit source listing
    const allRes = await manager.listSources({ types: ['screen', 'window'] });
    assert.equal(allRes.ok, true);
    assert.equal(getSourcesCalls, 1);
    assert.equal(allRes.sources.length, 3);
    assert.equal(allRes.sources[0].isPrimary, true);
    assert.equal(allRes.sources[0].width, 1920);
    assert.equal(allRes.sources[1].width, 2880); // 1920 * 1.5 scaleFactor
    assert.equal(allRes.sources[2].type, 'window');

    const screensOnly = await manager.listSources({ types: ['screen'] });
    assert.equal(screensOnly.sources.length, 2);
    assert.ok(screensOnly.sources.every((s) => s.type === 'screen'));

    const windowsOnly = await manager.listSources({ types: ['window'] });
    assert.equal(windowsOnly.sources.length, 1);
    assert.equal(windowsOnly.sources[0].name, 'Visual Studio Code');

    manager.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('screen-recorder: full start -> write -> pause -> resume -> stop lifecycle excludes paused time and persists locally', async () => {
  const tmpDir = createTempDir();
  let fakeNow = 1_700_000_000_000;
  try {
    const manager = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'win32',
      now: () => fakeNow,
      desktopCapturer: { getSources: async () => createMockSources() },
    });
    await manager.listSources({ types: ['screen', 'window'] });

    const events = [];
    manager.on('state-changed', (s) => events.push(s.activeSession?.status ?? 'idle'));

    const started = manager.startSession({
      sourceId: 'screen:0:0',
      sourceType: 'screen',
      sourceName: 'Main Monitor',
      fileName: 'Demo Capture: Test?.webm',
      mimeType: 'video/webm;codecs=vp9,opus',
      qualityPreset: '1080p30',
      width: 1920,
      height: 1080,
      fps: 30,
      includeMic: true,
      includeSystemAudio: true,
    });
    assert.equal(started.ok, true);
    const sid = started.session.sessionId;
    assert.equal(started.session.status, 'recording');

    // Reject concurrent second session
    const dup = manager.startSession({ sourceId: 'screen:1:0' });
    assert.equal(dup.ok, false);
    assert.match(dup.error, /already active/i);

    // Record 2s, write chunk
    fakeNow += 2000;
    const c1 = manager.appendChunk(sid, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]));
    assert.equal(c1.ok, true);
    assert.equal(c1.bytesWritten, 7);

    // Pause for 10s
    const paused = manager.pauseSession(sid);
    assert.equal(paused.ok, true);
    assert.equal(paused.session.status, 'paused');
    fakeNow += 10_000;

    // Cannot pause twice
    assert.equal(manager.pauseSession(sid).ok, false);

    // Resume and record 3s more
    const resumed = manager.resumeSession(sid);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.session.status, 'recording');
    fakeNow += 3000;
    const c2 = manager.appendChunk(sid, new Uint8Array([4, 5, 6, 7, 8]));
    assert.equal(c2.ok, true);
    assert.equal(c2.bytesWritten, 12);

    // Stop and verify duration excludes 10s pause -> 5000ms
    const stopped = manager.stopSession(sid);
    assert.equal(stopped.ok, true);
    assert.equal(stopped.recording.durationMs, 5000);
    assert.equal(stopped.recording.sizeBytes, 12);
    assert.equal(stopped.recording.extension, '.webm');
    assert.equal(stopped.recording.interrupted, false);
    assert.ok(fs.existsSync(path.join(manager.recordingsDir, stopped.recording.fileName)));

    // No lingering .part files
    const files = fs.readdirSync(manager.recordingsDir);
    assert.equal(files.some((f) => f.endsWith('.part')), false);

    // Chunked read back matches exact bytes
    const read1 = manager.readRecordingChunk(stopped.recording.id, 0, 5);
    assert.equal(read1.ok, true);
    assert.equal(read1.eof, false);
    assert.deepEqual(Array.from(read1.bytes), [0x1a, 0x45, 0xdf, 0xa3, 1]);

    const read2 = manager.readRecordingChunk(stopped.recording.id, 5, 20);
    assert.equal(read2.ok, true);
    assert.equal(read2.eof, true);
    assert.deepEqual(Array.from(read2.bytes), [2, 3, 4, 5, 6, 7, 8]);

    assert.deepEqual(events, ['recording', 'paused', 'recording', 'idle']);
    manager.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('screen-recorder: empty stop discards file, abort cleans temp file, and dispose finalizes non-empty partial recording', async () => {
  const tmpDir = createTempDir();
  try {
    const manager = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'win32',
      desktopCapturer: { getSources: async () => createMockSources() },
    });
    await manager.listSources({ types: ['screen', 'window'] });

    // 1. Stopping with 0 bytes discards cleanly
    const sEmpty = manager.startSession({ sourceId: 'screen:0:0' });
    const stopEmpty = manager.stopSession(sEmpty.session.sessionId);
    assert.equal(stopEmpty.ok, false);
    assert.match(stopEmpty.error, /no video data/i);
    assert.equal(manager.listRecordings().length, 0);

    // 2. Abort removes temp .part file
    const sAbort = manager.startSession({ sourceId: 'screen:0:0' });
    manager.appendChunk(sAbort.session.sessionId, new Uint8Array([1, 2, 3]));
    const aborted = manager.abortSession(sAbort.session.sessionId, 'Permission lost');
    assert.equal(aborted.ok, true);
    assert.equal(aborted.aborted, true);
    assert.equal(
      fs.readdirSync(manager.recordingsDir).some((f) => f.endsWith('.part')),
      false
    );
    assert.equal(manager.listRecordings().length, 0);

    // 3. App quit / dispose() while recording preserves non-empty footage safely
    const sQuit = manager.startSession({ sourceId: 'screen:0:0', fileName: 'Before Quit' });
    manager.appendChunk(sQuit.session.sessionId, new Uint8Array([9, 8, 7, 6]));
    manager.dispose({ preservePartial: true });

    // Re-open manager on same dataDir to verify persistence
    const reloaded = new ScreenRecorderManager({ dataDir: tmpDir, platform: 'win32' });
    const items = reloaded.listRecordings();
    assert.equal(items.length, 1);
    assert.equal(items[0].interrupted, true);
    assert.equal(items[0].sizeBytes, 4);
    assert.equal(
      fs.readdirSync(reloaded.recordingsDir).some((f) => f.endsWith('.part')),
      false
    );
    reloaded.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('screen-recorder: screenshot, rename, export (cancel & copy), reveal, and confirmed-only delete', async () => {
  const tmpDir = createTempDir();
  const exportTarget = path.join(tmpDir, 'exported-copy.png');
  let cancelNextDialog = true;
  let revealedPath = null;
  try {
    const manager = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'win32',
      desktopCapturer: { getSources: async () => [] },
      dialog: {
        showSaveDialog: async () =>
          cancelNextDialog
            ? { canceled: true, filePath: undefined }
            : { canceled: false, filePath: exportTarget },
      },
      shell: {
        showItemInFolder: (p) => {
          revealedPath = p;
        },
        openPath: async () => '',
      },
    });

    // Save PNG screenshot
    const shot = manager.saveScreenshot({
      dataUrl: VALID_PNG_DATA_URL,
      fileName: 'Test Shot',
      sourceName: 'Main Display',
      width: 1920,
      height: 1080,
    });
    assert.equal(shot.ok, true);
    assert.equal(shot.recording.kind, 'screenshot');
    assert.equal(shot.recording.extension, '.png');

    // Rename preserves extension & rejects empty
    assert.equal(manager.renameRecording(shot.recording.id, '   ').ok, false);
    const renamed = manager.renameRecording(shot.recording.id, 'Renamed Shot/..\\CON');
    assert.equal(renamed.ok, true);
    assert.equal(renamed.recording.extension, '.png');
    assert.ok(fs.existsSync(path.join(manager.recordingsDir, renamed.recording.fileName)));

    // Export cancel does not create target file
    const expCancel = await manager.exportRecording(shot.recording.id);
    assert.equal(expCancel.ok, false);
    assert.equal(expCancel.cancelled, true);
    assert.equal(fs.existsSync(exportTarget), false);

    // Export confirm copies file while preserving original in Jarvis library
    cancelNextDialog = false;
    const expOk = await manager.exportRecording(shot.recording.id);
    assert.equal(expOk.ok, true);
    assert.equal(fs.existsSync(exportTarget), true);
    assert.equal(fs.readFileSync(exportTarget).equals(VALID_PNG_BYTES), true);
    assert.ok(fs.existsSync(path.join(manager.recordingsDir, renamed.recording.fileName)));

    // Reveal calls shell.showItemInFolder strictly inside recordingsDir
    assert.equal(manager.revealRecording(shot.recording.id).ok, true);
    assert.equal(revealedPath, path.join(manager.recordingsDir, renamed.recording.fileName));

    // Delete REQUIRES explicit confirmed === true
    assert.equal(manager.deleteRecording(shot.recording.id, false).ok, false);
    assert.equal(manager.deleteRecording(shot.recording.id, undefined).ok, false);
    assert.equal(manager.listRecordings().length, 1);

    const deleted = manager.deleteRecording(shot.recording.id, true);
    assert.equal(deleted.ok, true);
    assert.equal(manager.listRecordings().length, 0);
    assert.equal(fs.existsSync(path.join(manager.recordingsDir, renamed.recording.fileName)), false);

    manager.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('screen-recorder: capture errors, missing mic fallback note, and non-Windows capability reporting', async () => {
  const tmpDir = createTempDir();
  try {
    const manager = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'linux',
      desktopCapturer: {
        getSources: async () => {
          throw new Error('OS denied screen capture access');
        },
      },
    });
    const res = await manager.listSources();
    assert.equal(res.ok, false);
    assert.match(res.error, /OS denied/i);

    const linuxCaps = computeCapabilities({ platform: 'linux', desktopCapturerAvailable: true });
    assert.equal(linuxCaps.systemAudioLoopback, false);
    assert.equal(linuxCaps.localOnly, true);
    assert.equal(linuxCaps.cloudUploadsEnabled, false);

    const winCaps = computeCapabilities({ platform: 'win32', desktopCapturerAvailable: true });
    assert.equal(winCaps.systemAudioLoopback, true);
    assert.match(winCaps.systemAudioLoopbackNote, /WASAPI/i);

    // Oversized chunk rejected cleanly (after listing sources)
    manager.desktopCapturer = { getSources: async () => createMockSources() };
    await manager.listSources({ types: ['screen', 'window'] });
    const s = manager.startSession({ sourceId: 'screen:0:0' });
    manager.maxChunkBytes = 4;
    const tooBig = manager.appendChunk(s.session.sessionId, new Uint8Array([1, 2, 3, 4, 5]));
    assert.equal(tooBig.ok, false);
    assert.match(tooBig.error, /limit/i);
    manager.abortSession(s.session.sessionId, 'Cleanup');
    manager.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('screen-recorder: IPC handlers reject untrusted origins and enforce confirmation, security.cjs blocks implicit display capture', async () => {
  const tmpDir = createTempDir();
  try {
    const manager = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'win32',
      desktopCapturer: {
        getSources: async (opts) =>
          createMockSources().filter((s) => opts.types.some((t) => s.id.startsWith(`${t}:`))),
      },
    });
    const handlers = createIpcHandlers({
      electronDir: __dirname,
      getLocalOrigin: () => 'http://127.0.0.1:3000',
      getMainWindow: () => null,
      getStartupSnapshot: () => ({}),
      getDataDir: () => tmpDir,
      getInstallMode: () => 'installed',
      isDevMode: () => false,
      getScreenRecorder: () => manager,
    });

    const untrustedEvent = { senderFrame: { url: 'https://evil.example.com/' } };
    const trustedEvent = { senderFrame: { url: 'http://127.0.0.1:3000/' } };

    const recorderChannels = Object.keys(handlers).filter((c) => c.startsWith('jarvis:recorder-'));
    assert.ok(recorderChannels.length >= 14);
    for (const ch of recorderChannels) {
      await assert.rejects(() => handlers[ch](untrustedEvent), /Unauthorized IPC sender origin/);
    }

    // Trusted delete without confirmation MUST fail
    const delFail = await handlers['jarvis:recorder-delete'](trustedEvent, 'rec_123456', false);
    assert.equal(delFail.ok, false);

    // Trusted list-sources works and returns sanitized sources
    const listed = await handlers['jarvis:recorder-list-sources'](trustedEvent, { types: ['screen'] });
    assert.equal(listed.ok, true);
    assert.equal(listed.sources.length, 2);

    // Session security handler blocks implicit display media prompts
    let capturedDisplayHandler = null;
    configureSessionSecurity(
      {
        setPermissionRequestHandler: () => {},
        setPermissionCheckHandler: () => {},
        setDisplayMediaRequestHandler: (fn) => {
          capturedDisplayHandler = fn;
        },
      },
      () => 'http://127.0.0.1:3000'
    );
    assert.equal(typeof capturedDisplayHandler, 'function');
    let grantedResponse = null;
    capturedDisplayHandler({}, (resp) => {
      grantedResponse = resp;
    });
    assert.deepEqual(grantedResponse, {});

    manager.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('screen-recorder Phase 2.1: strict sourceId validation, desktopCapturer cache check, and recordingsDir symlink protection', async () => {
  const { resolveSafeRecordingsDir, coordinateRecorderShutdown } = require('./screen-recorder.cjs');

  // Strict sourceId regex blocks arbitrary IDs
  assert.equal(validateSourceId('arbitrary:123').ok, false);
  assert.equal(validateSourceId('not-a-source').ok, false);
  assert.equal(validateSourceId('screen:0:0').ok, true);
  assert.equal(validateSourceId('window:42:0').ok, true);

  const tmpDir = createTempDir();
  const outsideDir = createTempDir();
  try {
    // Symlink recordingsDir pointing outside dataDir MUST be blocked
    const symlinkRecDir = path.join(tmpDir, 'recordings');
    fs.symlinkSync(outsideDir, symlinkRecDir, 'dir');
    assert.equal(resolveSafeRecordingsDir(tmpDir, symlinkRecDir).ok, false);
    assert.equal(resolveSafeRecordingPath(symlinkRecDir, 'video.webm', fs, tmpDir).ok, false);

    const managerBlocked = new ScreenRecorderManager({ dataDir: tmpDir, platform: 'win32' });
    assert.equal(managerBlocked.getState().indexWarning?.code, 'unsafe_recordings_dir');
    assert.equal(managerBlocked.startSession({ sourceId: 'screen:0:0' }).ok, false);
    managerBlocked.dispose();

    // Remove symlink and verify cache cross-check
    fs.unlinkSync(symlinkRecDir);
    const manager = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'win32',
      desktopCapturer: {
        getSources: async () => createMockSources(),
      },
    });
    const listRes = await manager.listSources({ types: ['screen', 'window'] });
    assert.equal(listRes.ok, true);

    // Source ID NOT in desktopCapturer list is rejected
    const spoofed = manager.startSession({ sourceId: 'screen:999:0', sourceName: 'Spoofed' });
    assert.equal(spoofed.ok, false);
    assert.match(spoofed.error, /not in the current desktop capture list/i);

    // Valid listed source succeeds and uses trusted cached name/type
    const okStart = manager.startSession({
      sourceId: 'window:99:0',
      sourceType: 'screen', // mismatched renderer claim should be overridden by trusted cache
      sourceName: 'Fake Name',
    });
    assert.equal(okStart.ok, true);
    assert.equal(okStart.session.sourceType, 'window');
    assert.equal(okStart.session.sourceName, 'Visual Studio Code');

    // Shutdown coordinator: Keep Recording cancels quit
    let dialogCalls = 0;
    const cancelOutcome = await coordinateRecorderShutdown({
      screenRecorder: manager,
      confirmStopAndSave: () => {
        dialogCalls += 1;
        return false;
      },
      requestRendererFlush: async () => ({ ok: true }),
    });
    assert.equal(cancelOutcome.proceed, false);
    assert.equal(dialogCalls, 1);
    assert.ok(manager.getState().activeSession);

    // Shutdown coordinator: Stop & Save waits for renderer ack and finishes cleanly
    manager.appendChunk(okStart.session.sessionId, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2]));
    const flushOutcome = await coordinateRecorderShutdown({
      screenRecorder: manager,
      confirmStopAndSave: () => true,
      requestRendererFlush: async () => {
        manager.stopSession(okStart.session.sessionId);
        return { ok: true, status: 'stopped' };
      },
    });
    assert.equal(flushOutcome.proceed, true);
    assert.equal(flushOutcome.flushedByRenderer, true);
    assert.equal(flushOutcome.timedOut, false);
    assert.equal(manager.getState().activeSession, null);

    // Shutdown coordinator: timeout falls back to preserving partial footage
    const sTimeout = manager.startSession({ sourceId: 'screen:0:0', fileName: 'Timeout Save' });
    manager.appendChunk(sTimeout.session.sessionId, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 9]));
    const timeoutOutcome = await coordinateRecorderShutdown({
      screenRecorder: manager,
      timeoutMs: 60,
      confirmStopAndSave: () => true,
      requestRendererFlush: () => new Promise(() => {}), // never resolves
    });
    assert.equal(timeoutOutcome.proceed, true);
    assert.equal(timeoutOutcome.timedOut, true);
    assert.equal(timeoutOutcome.preservedPartial, true);
    assert.equal(manager.listRecordings().some((r) => r.interrupted && r.sizeBytes === 6), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('screen-recorder Phase 2.1: export extension mismatch, transactional rename/delete, case-only rename, corrupt index backup, and .part recovery', async () => {
  const tmpDir = createTempDir();
  try {
    let dialogTarget = path.join(tmpDir, 'wrong-ext.png');
    const manager = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'win32',
      desktopCapturer: { getSources: async () => createMockSources() },
      dialog: {
        showSaveDialog: async () => ({ canceled: false, filePath: dialogTarget }),
      },
    });
    await manager.listSources({ types: ['screen', 'window'] });

    // Save a WebM video
    const s = manager.startSession({ sourceId: 'screen:0:0', fileName: 'demo-clip' });
    manager.appendChunk(s.session.sessionId, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]));
    const stopped = manager.stopSession(s.session.sessionId);
    assert.equal(stopped.ok, true);
    const recId = stopped.recording.id;

    // Reject exporting .webm as .png (and do not create wrong file)
    const badExport = await manager.exportRecording(recId);
    assert.equal(badExport.ok, false);
    assert.match(badExport.error, /incompatible export extension/i);
    assert.equal(fs.existsSync(dialogTarget), false);

    // Valid async export .webm -> .webm succeeds
    dialogTarget = path.join(tmpDir, 'valid-copy.webm');
    const goodExport = await manager.exportRecording(recId);
    assert.equal(goodExport.ok, true);
    assert.equal(fs.existsSync(dialogTarget), true);
    assert.equal(fs.readFileSync(dialogTarget).length, 8);

    // Case-only rename updates actual filename on disk
    const caseRenamed = manager.renameRecording(recId, 'Demo-Clip');
    assert.equal(caseRenamed.ok, true);
    assert.equal(caseRenamed.recording.fileName, 'Demo-Clip.webm');
    assert.equal(fs.readdirSync(manager.recordingsDir).includes('Demo-Clip.webm'), true);

    // Transactional rollback on _saveIndex() failure during rename
    const origSave = manager._saveIndex.bind(manager);
    manager._saveIndex = () => {
      throw new Error('DISK_FULL_SIMULATED');
    };
    const failRename = manager.renameRecording(recId, 'ShouldRollback');
    assert.equal(failRename.ok, false);
    assert.equal(failRename.indexInconsistent, false);
    assert.equal(fs.existsSync(path.join(manager.recordingsDir, 'Demo-Clip.webm')), true);
    assert.equal(fs.existsSync(path.join(manager.recordingsDir, 'ShouldRollback.webm')), false);

    // Honest inconsistency warning on _saveIndex() failure during delete
    const failDelete = manager.deleteRecording(recId, true);
    assert.equal(failDelete.ok, false);
    assert.equal(failDelete.indexInconsistent, true);
    assert.equal(manager.getState().indexWarning?.code, 'delete_index_inconsistent');
    manager._saveIndex = origSave;

    // Corrupt recordings.json is backed up with unique .bak file (never overwritten) and preserves video files
    const orphanVideoPath = path.join(manager.recordingsDir, 'preserved-video.webm');
    fs.writeFileSync(orphanVideoPath, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 7, 8, 9]));
    fs.writeFileSync(manager.indexPath, '{BROKEN_JSON', 'utf-8');

    const reloaded1 = new ScreenRecorderManager({ dataDir: tmpDir, platform: 'win32' });
    assert.equal(reloaded1.getState().indexWarning?.code, 'corrupt_index_backed_up');
    const bak1 = reloaded1.getState().indexWarning.backupPath;
    assert.ok(bak1 && fs.existsSync(path.join(reloaded1.recordingsDir, bak1)));
    assert.equal(fs.existsSync(orphanVideoPath), true);

    // Second corruption creates a second distinct backup without overwriting first
    fs.writeFileSync(reloaded1.indexPath, 'not-an-array-json', 'utf-8');
    const reloaded2 = new ScreenRecorderManager({ dataDir: tmpDir, platform: 'win32' });
    const bak2 = reloaded2.getState().indexWarning.backupPath;
    assert.ok(bak2 && bak2 !== bak1);
    assert.equal(fs.existsSync(path.join(reloaded2.recordingsDir, bak1)), true);
    assert.equal(fs.existsSync(path.join(reloaded2.recordingsDir, bak2)), true);

    // Reindex restores orphan video without deleting anything
    const reindexed = reloaded2.reindexOrphans();
    assert.equal(reindexed.ok, true);
    assert.equal(reindexed.reindexedCount, 1);
    assert.equal(reloaded2.getState().indexWarning, null);

    // Orphan .part detection & explicit recovery (never auto-deleted)
    const validPart = path.join(reloaded2.recordingsDir, 'rec_orphanvalid1.part');
    const invalidPart = path.join(reloaded2.recordingsDir, 'rec_orphanbad01.part');
    fs.writeFileSync(validPart, VALID_WEBM_HEADER);
    fs.writeFileSync(invalidPart, Buffer.from('CORRUPT_FRAGMENT'));

    const reloaded3 = new ScreenRecorderManager({ dataDir: tmpDir, platform: 'win32' });
    const pendings = reloaded3.getState().pendingRecoveries;
    assert.equal(pendings.length, 2);
    assert.equal(pendings.find((p) => p.fileName === 'rec_orphanvalid1.part')?.headerValid, true);
    assert.equal(pendings.find((p) => p.fileName === 'rec_orphanbad01.part')?.headerValid, false);

    // Invalid .part cannot be finalized and is preserved untouched
    const badRec = reloaded3.recoverPartialRecording('rec_orphanbad01.part');
    assert.equal(badRec.ok, false);
    assert.equal(badRec.preserved, true);
    assert.equal(fs.existsSync(invalidPart), true);

    // Valid .part recovers cleanly with honest durationMs = 0 and interrupted = true
    const okRec = reloaded3.recoverPartialRecording('rec_orphanvalid1.part');
    assert.equal(okRec.ok, true);
    assert.equal(okRec.recovered, true);
    assert.equal(okRec.recording.durationMs, 0);
    assert.equal(okRec.recording.interrupted, true);
    assert.equal(fs.existsSync(validPart), false);

    // Deleting .part requires explicit confirmed === true
    assert.equal(reloaded3.deletePartialRecording('rec_orphanbad01.part', false).ok, false);
    assert.equal(fs.existsSync(invalidPart), true);
    assert.equal(reloaded3.deletePartialRecording('rec_orphanbad01.part', true).ok, true);
    assert.equal(fs.existsSync(invalidPart), false);

    // Verify new IPC channels enforce origin & confirmation
    let ackReceived = null;
    const handlers = createIpcHandlers({
      electronDir: __dirname,
      getLocalOrigin: () => 'http://127.0.0.1:3000',
      getMainWindow: () => null,
      getStartupSnapshot: () => ({}),
      getDataDir: () => tmpDir,
      getInstallMode: () => 'installed',
      isDevMode: () => false,
      getScreenRecorder: () => reloaded3,
      onRecorderShutdownAck: (id, payload) => {
        ackReceived = { id, payload };
      },
    });
    const untrusted = { senderFrame: { url: 'https://evil.example/' } };
    const trusted = { senderFrame: { url: 'http://127.0.0.1:3000/' } };
    for (const ch of [
      'jarvis:recorder-recover-partial',
      'jarvis:recorder-delete-partial',
      'jarvis:recorder-reindex-orphans',
      'jarvis:recorder-shutdown-ack',
    ]) {
      await assert.rejects(() => handlers[ch](untrusted), /Unauthorized IPC sender origin/);
    }
    assert.equal((await handlers['jarvis:recorder-delete-partial'](trusted, 'rec_abc123.part', false)).ok, false);
    const ackRes = await handlers['jarvis:recorder-shutdown-ack'](trusted, 'shut_1', {
      ok: true,
      status: 'stopped',
      bytesWritten: 1024,
    });
    assert.equal(ackRes.ok, true);
    assert.equal(ackReceived?.id, 'shut_1');
    assert.equal(ackReceived?.payload.status, 'stopped');

    reloaded3.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('screen-recorder Phase 2.2: N1 sourceId list enforcement & disappearance, N2 reindex rollback & warning persistence, N6 write failure lock, N7 dangling symlinks, N10 shutdown controller, N12 EBML DocType', async () => {
  const {
    inspectWebmEbmlHeader,
    hasValidWebmHeader,
    createAppShutdownController,
  } = require('./screen-recorder.cjs');

  const tmpDir = createTempDir();
  const outsideDir = createTempDir();
  try {
    // N1: startSession() BEFORE any listSources() MUST fail even with valid regex sourceId
    let availableSources = createMockSources();
    const manager = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'win32',
      desktopCapturer: {
        getSources: async (opts) => availableSources.filter((s) => opts.types.some((t) => s.id.startsWith(`${t}:`))),
      },
    });
    const beforeList = manager.startSession({ sourceId: 'screen:0:0' });
    assert.equal(beforeList.ok, false);
    assert.match(beforeList.error, /not been listed/i);

    // Populate list, then reject unknown syntactically valid sourceId
    await manager.listSources({ types: ['screen', 'window'] });
    const unknownSource = manager.startSession({ sourceId: 'screen:42:0' });
    assert.equal(unknownSource.ok, false);
    assert.match(unknownSource.error, /not in the current desktop capture list/i);

    // N1: source disappears between listSources() and verifySourceAndStartSession()
    availableSources = availableSources.filter((s) => s.id !== 'window:99:0');
    const vanished = await manager.verifySourceAndStartSession({ sourceId: 'window:99:0' });
    assert.equal(vanished.ok, false);
    assert.match(vanished.error, /no longer available/i);

    // Valid live source succeeds
    const validStart = await manager.verifySourceAndStartSession({ sourceId: 'screen:0:0', fileName: 'n6-write-fail' });
    assert.equal(validStart.ok, true);
    const sid = validStart.session.sessionId;

    // N6: simulate writeSync failure -> invalidates session, closes fd, blocks retries, preserves .part
    assert.equal(manager.appendChunk(sid, VALID_WEBM_HEADER).ok, true);
    const origWrite = manager.fs.writeSync.bind(manager.fs);
    let failWriteOnce = true;
    manager.fs.writeSync = (...args) => {
      if (failWriteOnce) {
        failWriteOnce = false;
        throw new Error('ENOSPC: no space left on device');
      }
      return origWrite(...args);
    };
    const writeErr = manager.appendChunk(sid, Buffer.from([1, 2, 3, 4]));
    assert.equal(writeErr.ok, false);
    assert.equal(writeErr.sessionFailed, true);
    assert.equal(manager._activeFd, null);

    // Subsequent write/pause/resume MUST be rejected
    const retryWrite = manager.appendChunk(sid, Buffer.from([5, 6, 7, 8]));
    assert.equal(retryWrite.ok, false);
    assert.equal(retryWrite.sessionFailed, true);
    assert.equal(manager.pauseSession(sid).ok, false);
    assert.equal(manager.resumeSession(sid).ok, false);
    manager.fs.writeSync = origWrite;

    // Stopping finalizes preserved partial data marked interrupted=true
    const stoppedPartial = manager.stopSession(sid);
    assert.equal(stoppedPartial.ok, true);
    assert.equal(stoppedPartial.recording.interrupted, true);
    assert.equal(stoppedPartial.recording.sizeBytes, VALID_WEBM_HEADER.length);

    // N7: dangling symlink & outside symlink rejected directly via lstatSync
    const danglingLink = path.join(manager.recordingsDir, 'dangling.webm');
    fs.symlinkSync(path.join(outsideDir, 'does-not-exist-yet.webm'), danglingLink);
    const danglingCheck = resolveSafeRecordingPath(manager.recordingsDir, 'dangling.webm', fs, tmpDir);
    assert.equal(danglingCheck.ok, false);
    assert.match(danglingCheck.error, /symbolic link/i);
    fs.unlinkSync(danglingLink);

    const outsideFile = path.join(outsideDir, 'secret.webm');
    fs.writeFileSync(outsideFile, VALID_WEBM_HEADER);
    const outsideLink = path.join(manager.recordingsDir, 'escape.webm');
    fs.symlinkSync(outsideFile, outsideLink);
    assert.equal(resolveSafeRecordingPath(manager.recordingsDir, 'escape.webm', fs, tmpDir).ok, false);
    fs.unlinkSync(outsideLink);

    // N2: reindexOrphans() rolls back in-memory _records if _saveIndex() fails
    const orphanPath = path.join(manager.recordingsDir, 'orphan-rollback.webm');
    fs.writeFileSync(orphanPath, VALID_WEBM_HEADER);
    const snapshotBefore = manager._records.map((r) => r.id);
    const origSave = manager._saveIndex.bind(manager);
    manager._saveIndex = () => {
      throw new Error('INDEX_IO_ERROR');
    };
    const reindexFail = manager.reindexOrphans();
    assert.equal(reindexFail.ok, false);
    assert.deepEqual(manager._records.map((r) => r.id), snapshotBefore);
    manager._saveIndex = origSave;

    // N2: delete_index_inconsistent warning preserved when no new orphans exist & record missing
    const ghostRecId = stoppedPartial.recording.id;
    manager._saveIndex = () => {
      throw new Error('DELETE_INDEX_IO_ERROR');
    };
    const failDel = manager.deleteRecording(ghostRecId, true);
    assert.equal(failDel.ok, false);
    assert.equal(failDel.indexInconsistent, true);
    manager._saveIndex = origSave;

    // First reindex adds orphan-rollback.webm, BUT missing ghost record still exists -> warning preserved!
    const reindexPartial = manager.reindexOrphans();
    assert.equal(reindexPartial.ok, true);
    assert.equal(reindexPartial.reindexedCount, 1);
    assert.equal(manager.getState().indexWarning?.code, 'delete_index_inconsistent');

    // No new orphans -> warning still preserved!
    const reindexNone = manager.reindexOrphans();
    assert.equal(reindexNone.ok, true);
    assert.equal(reindexNone.reindexedCount, 0);
    assert.equal(manager.getState().indexWarning?.code, 'delete_index_inconsistent');

    // Retrying deleteRecording() removes missing record cleanly -> warning cleared!
    const delResolved = manager.deleteRecording(ghostRecId, true);
    assert.equal(delResolved.ok, true);
    assert.equal(manager.getState().indexWarning, null);

    // N12: EBML DocType validation rejects 4-byte stub, truncated header, and matroska
    assert.equal(hasValidWebmHeader(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), false);
    assert.equal(hasValidWebmHeader(VALID_WEBM_HEADER.subarray(0, 10)), false);
    assert.equal(hasValidWebmHeader(MATROSKA_EBML_HEADER), false);
    assert.match(inspectWebmEbmlHeader(MATROSKA_EBML_HEADER).reason, /matroska/i);
    assert.equal(hasValidWebmHeader(VALID_WEBM_HEADER), true);

    const stubPart = path.join(manager.recordingsDir, 'rec_stub4byte1.part');
    fs.writeFileSync(stubPart, Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    const stubRecover = manager.recoverPartialRecording('rec_stub4byte1.part');
    assert.equal(stubRecover.ok, false);
    assert.equal(stubRecover.preserved, true);
    assert.equal(fs.existsSync(stubPart), true);

    // N10: createAppShutdownController lifecycle (Keep, single-flight, ACK timeout cleanup, destroyed renderer, repeated quit after external cancel)
    let quitCalls = 0;
    let dialogCalls = 0;
    let dialogChoice = 1; // Keep Recording
    let winDestroyed = false;
    let sentRequests = [];
    const fakeApp = { quit: () => { quitCalls += 1; } };
    const fakeDialog = {
      showMessageBoxSync: () => {
        dialogCalls += 1;
        return dialogChoice;
      },
    };
    const fakeWin = {
      isDestroyed: () => winDestroyed,
      webContents: {
        isDestroyed: () => winDestroyed,
        send: (_ch, payload) => {
          sentRequests.push(payload);
        },
      },
    };
    const ctrl = createAppShutdownController({
      app: fakeApp,
      dialog: fakeDialog,
      getMainWindow: () => fakeWin,
      getScreenRecorder: () => manager,
      timeoutMs: 60,
    });

    // Start session 1
    const s1 = manager.startSession({ sourceId: 'screen:0:0', fileName: 'shutdown-s1' });
    manager.appendChunk(s1.session.sessionId, VALID_WEBM_HEADER);

    // Close prevented while recording -> Keep Recording cancels cleanly
    let closePrevented = false;
    assert.equal(ctrl.handleWindowClose({ preventDefault: () => { closePrevented = true; } }), false);
    assert.equal(closePrevented, true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dialogCalls, 1);
    assert.equal(quitCalls, 0);
    assert.equal(ctrl.getPendingAckCount(), 0);

    // Stop & Save with unresponsive renderer -> timeout cleans pendingShutdownAcks & preserves partial
    dialogChoice = 0;
    let beforeQuitPrevented = false;
    const p1 = ctrl.requestGracefulAppQuit('Tray menu quit');
    assert.equal(ctrl.handleBeforeQuit({ preventDefault: () => { beforeQuitPrevented = true; } }), false);
    assert.equal(beforeQuitPrevented, true);
    const timeoutOutcome = await p1;
    assert.equal(timeoutOutcome.proceed, true);
    assert.equal(timeoutOutcome.timedOut, true);
    assert.equal(timeoutOutcome.preservedPartial, true);
    assert.equal(ctrl.getPendingAckCount(), 0);
    assert.equal(dialogCalls, 2); // single-flight: before-quit reused active coordinator
    assert.equal(quitCalls, 1);

    // Simulate external quit cancel + new session 2 -> MUST prompt again (no sticky shutdownConfirmed!)
    const manager2 = new ScreenRecorderManager({
      dataDir: tmpDir,
      platform: 'win32',
      desktopCapturer: { getSources: async () => createMockSources() },
    });
    await manager2.listSources({ types: ['screen', 'window'] });
    const s2 = manager2.startSession({ sourceId: 'screen:0:0', fileName: 'shutdown-s2' });
    manager2.appendChunk(s2.session.sessionId, VALID_WEBM_HEADER);
    winDestroyed = true;
    const ctrl2 = createAppShutdownController({
      app: fakeApp,
      dialog: fakeDialog,
      getMainWindow: () => fakeWin,
      getScreenRecorder: () => manager2,
      timeoutMs: 60,
    });
    const destroyedOutcome = await ctrl2.requestGracefulAppQuit('IPC quit request');
    assert.equal(destroyedOutcome.proceed, true);
    assert.equal(destroyedOutcome.preservedPartial, true);
    assert.equal(ctrl2.getPendingAckCount(), 0);
    assert.equal(dialogCalls, 3);

    manager.dispose();
    manager2.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});
