import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RECORDING_QUALITY_PRESETS,
  WEBM_SEEK_LIMITATION_NOTE,
  buildAutoRecordingFileName,
  buildShutdownAckFromStopResult,
  classifyCaptureError,
  computeTimerElapsedMs,
  createAsyncRequestGuard,
  createSingleShotAckSender,
  createSyncActionLock,
  evaluateChunkWriteOutcome,
  formatBytesCompact,
  formatRecordingDuration,
  getQualityPreset,
  hasValidWebmHeaderBytes,
  inspectWebmHeaderBytes,
  pickSupportedVideoMimeType,
  sanitizeDisplayFileName,
} from './screenRecorder';

// Minimal valid EBML header with DocType "webm"
const VALID_WEBM_HEADER = new Uint8Array([
  0x1a, 0x45, 0xdf, 0xa3, 0x93,
  0x42, 0x86, 0x81, 0x01,
  0x42, 0xf7, 0x81, 0x01,
  0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d, // DocType = "webm"
  0x42, 0x87, 0x81, 0x04,
]);

// Valid EBML header with DocType "matroska" (must be rejected for WebM recovery)
const MATROSKA_EBML_HEADER = new Uint8Array([
  0x1a, 0x45, 0xdf, 0xa3, 0x97,
  0x42, 0x86, 0x81, 0x01,
  0x42, 0xf7, 0x81, 0x01,
  0x42, 0x82, 0x88, 0x6d, 0x61, 0x74, 0x72, 0x6f, 0x73, 0x6b, 0x61, // DocType = "matroska"
  0x42, 0x87, 0x81, 0x04,
]);

test('screenRecorder: quality presets and MIME codec fallback selection', () => {
  assert.ok(RECORDING_QUALITY_PRESETS.length >= 4);
  assert.equal(getQualityPreset('720p30').maxWidth, 1280);
  assert.equal(getQualityPreset('native').maxWidth, null);
  assert.equal(getQualityPreset('unknown-preset').id, '1080p30');

  assert.equal(
    pickSupportedVideoMimeType((m) => m === 'video/webm;codecs=vp8,opus'),
    'video/webm;codecs=vp8,opus'
  );
  assert.equal(
    pickSupportedVideoMimeType(() => false),
    'video/webm'
  );
  assert.equal(
    pickSupportedVideoMimeType((m) => {
      if (m.includes('vp9')) throw new Error('codec probe error');
      return m === 'video/webm;codecs=vp8';
    }),
    'video/webm;codecs=vp8'
  );
});

test('screenRecorder: duration, byte formatting, filename sanitization, and error classification', () => {
  assert.equal(formatRecordingDuration(0), '00:00');
  assert.equal(formatRecordingDuration(65_000), '01:05');
  assert.equal(formatRecordingDuration(3_723_000), '01:02:03');
  assert.equal(formatRecordingDuration(-500), '00:00');

  assert.equal(formatBytesCompact(512), '512 B');
  assert.equal(formatBytesCompact(2048), '2.0 KB');
  assert.equal(formatBytesCompact(5 * 1024 * 1024), '5.0 MB');

  assert.equal(sanitizeDisplayFileName('demo/clip:*?.webm'), 'demo-clip-.webm');
  assert.equal(sanitizeDisplayFileName('   '), 'jarvis-capture');

  const fixedDate = new Date(2026, 11, 27, 9, 5, 3);
  assert.equal(buildAutoRecordingFileName('video', fixedDate), 'jarvis-recording-2026-12-27_09-05-03');
  assert.equal(buildAutoRecordingFileName('screenshot', fixedDate), 'jarvis-screenshot-2026-12-27_09-05-03');

  assert.equal(
    computeTimerElapsedMs({
      startedAtMs: 1000,
      pausedAtMs: 5000,
      accumulatedPausedMs: 1000,
      status: 'paused',
      nowMs: 25_000,
    }),
    3000
  );
  assert.equal(
    computeTimerElapsedMs({
      startedAtMs: 1000,
      pausedAtMs: null,
      accumulatedPausedMs: 2000,
      status: 'recording',
      nowMs: 9000,
    }),
    6000
  );

  assert.match(classifyCaptureError(new Error('NotAllowedError: Permission denied')), /denied or cancelled/i);
  assert.match(classifyCaptureError(new Error('NotFoundError: Requested device not found')), /unavailable/i);
  assert.match(classifyCaptureError(new Error('NotReadableError: Could not start video source')), /could not be opened/i);
});

test('screenRecorder Phase 2.1/2.2: strict EBML/WebM DocType check, async preview guard, shared capture lock, and chunk write errors', () => {
  // Reject 4-byte stub, truncated EBML, wrong DocType, and null
  assert.equal(hasValidWebmHeaderBytes(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])), false);
  assert.equal(hasValidWebmHeaderBytes(VALID_WEBM_HEADER.subarray(0, 10)), false);
  assert.equal(hasValidWebmHeaderBytes(VALID_WEBM_HEADER.subarray(0, 17)), false);
  assert.equal(hasValidWebmHeaderBytes(MATROSKA_EBML_HEADER), false);
  assert.match(inspectWebmHeaderBytes(MATROSKA_EBML_HEADER).reason, /matroska/i);
  assert.equal(hasValidWebmHeaderBytes(new Uint8Array([0x00, 0x00, 0x00, 0x00])), false);
  assert.equal(hasValidWebmHeaderBytes(null), false);

  // Accept plausible EBML header with DocType "webm" and state limits honestly
  const okHeader = inspectWebmHeaderBytes(VALID_WEBM_HEADER);
  assert.equal(okHeader.valid, true);
  assert.equal(okHeader.docType, 'webm');
  assert.match(okHeader.reason, /NOT guaranteed/i);

  // Preview A/B race guard & modal/live close invalidation
  const guard = createAsyncRequestGuard();
  const reqA = guard.next();
  const reqB = guard.next();
  assert.equal(guard.isCurrent(reqA), false);
  assert.equal(guard.isCurrent(reqB), true);
  guard.invalidate();
  assert.equal(guard.isCurrent(reqB), false);

  // Shared synchronous mutual-exclusion lock (blocks concurrent startRecording + screenshot)
  const lock = createSyncActionLock();
  assert.equal(lock.tryAcquire(), true);
  assert.equal(lock.isLocked(), true);
  assert.equal(lock.tryAcquire(), false);
  lock.release();
  assert.equal(lock.isLocked(), false);
  assert.equal(lock.tryAcquire(), true);

  // Chunk write failure triggers exactly one controlled stop
  const okRes = evaluateChunkWriteOutcome({ ok: true }, false);
  assert.equal(okRes.failed, false);
  assert.equal(okRes.shouldStopRecorder, false);

  const firstFail = evaluateChunkWriteOutcome({ ok: false, error: 'ENOSPC: no space left on device' }, false);
  assert.equal(firstFail.failed, true);
  assert.equal(firstFail.shouldStopRecorder, true);
  assert.match(firstFail.errorMessage || '', /ENOSPC/i);

  const secondFail = evaluateChunkWriteOutcome({ ok: false, error: 'ENOSPC' }, true);
  assert.equal(secondFail.failed, true);
  assert.equal(secondFail.shouldStopRecorder, false);

  assert.match(WEBM_SEEK_LIMITATION_NOTE, /EBML Cues|duration|seek/i);
  assert.match(WEBM_SEEK_LIMITATION_NOTE, /FFmpeg/i);
});

test('screenRecorder Phase 2.2: single-shot shutdown ACK truthfully propagates persistence failures', async () => {
  const sent: Array<{ ok: boolean; status: string; bytesWritten?: number; error?: string }> = [];
  const ackSender = createSingleShotAckSender((payload) => {
    sent.push(payload);
  });

  const failedStopAck = buildShutdownAckFromStopResult(
    { ok: false, error: 'Index write failed (ENOSPC)', bytesWritten: 4096 },
    4096
  );
  assert.equal(failedStopAck.ok, false);
  assert.equal(failedStopAck.status, 'error');
  assert.match(failedStopAck.error || '', /ENOSPC/i);

  // Only the first send is transmitted
  assert.equal(await ackSender.send(failedStopAck), true);
  assert.equal(await ackSender.send({ ok: true, status: 'stopped', bytesWritten: 4096 }), false);
  assert.equal(ackSender.wasSent(), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ok, false);

  const okAck = buildShutdownAckFromStopResult({ ok: true, bytesWritten: 8192 }, 0);
  assert.equal(okAck.ok, true);
  assert.equal(okAck.status, 'stopped');
  assert.equal(okAck.bytesWritten, 8192);
});
