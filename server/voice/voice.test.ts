import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_AUDIO_PROCESSING } from '../../src/shared/voiceAudioDsp';
import { getCuratedVoiceModel } from '../../src/shared/voiceCatalog';
import {
  convertFloat32ToInt16,
  encodePcm16Wav,
  normalizeWavToPcm16,
  parsePcmWavHeader,
  validateWhisperWavBuffer,
} from '../../src/shared/voiceWav';
import { validateConfigPatch, validateVoiceSettingsPatch } from '../security/validation';
import { detectVoiceCapabilities } from '../system/software-detection';
import type { ExecFileRunner } from './engine-interfaces';
import { VoiceModelManager, resolveSafeVoiceSubpath } from './voice-model-manager';
import {
  VoiceService,
  buildPiperArgs,
  classifyPiperHelpOutput,
  classifyWhisperHelpOutput,
  detectPiperCapabilities,
  getKnownPiperInstallDirs,
  inspectPeArchitecture,
  inspectPiperRuntimeDependencies,
  readPiperModelInferenceDefaults,
} from './voice-service';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeIsolatedVoiceEnv(tmp: string): NodeJS.ProcessEnv {
  const userProfile = path.join(tmp, 'empty-userprofile');
  const localAppData = path.join(tmp, 'empty-localappdata');
  fs.mkdirSync(userProfile, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  return {
    USERPROFILE: userProfile,
    LOCALAPPDATA: localAppData,
    PATH: '',
    Path: '',
  };
}

function makeChunkedStream(chunks: Uint8Array[], delayMs = 0): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

function makeValidWhisperWav(durationSec = 0.25): Buffer {
  const sampleCount = Math.max(160, Math.round(16_000 * durationSec));
  const samples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / 16_000);
  }
  return Buffer.from(encodePcm16Wav(samples, 16_000));
}

const WHISPER_CPP_HELP = `
usage: whisper-cli [options] file0 file1 ...
  -m FNAME, --model FNAME     model path
  -f FNAME, --file FNAME      input WAV file path
  -l LANG,  --language LANG   spoken language
  -otxt,    --output-txt      output result in a text file
  -of FNAME, --output-file    output file path (without file extension)
  -ng,      --no-gpu          disable GPU
`;

const PYTHON_WHISPER_HELP = `
usage: whisper [-h] [--model MODEL] [--model_dir MODEL_DIR] [--output_format {txt,vtt,srt,tsv,json,all}] [--fp16 FP16]
`;

const PIPER_RHASSPY_HELP = `
usage: piper [options]
  --model FILE          path to ONNX voice model
  --output_file FILE    path to output WAV file
  --length_scale VALUE  phoneme length scale
`;

const PIPER_GPL_HELP = `
usage: piper_exe [options]
  -m / --model FILE          path to ONNX voice model
  -c / --config FILE         path to JSON voice config
  -f / --output_file FILE    path to output WAV file
  -d / --output_dir DIR      path to output directory
  -s / --speaker ID          speaker id
  --noise_scale VALUE        generator noise
  --length_scale VALUE       phoneme length scale
  --noise_w VALUE            phoneme width noise
  --espeak_data DIR          path to espeak-ng-data
  --data_dir DIR             path to data directory
  --g2pw_dir DIR             path to g2pW directory
  --json-input               read JSON lines from stdin
`;

const PIPER_GPL_HYPHEN_HELP = `
usage: piper [options]
  --model FILE          path to ONNX voice model
  --output-file FILE    path to output WAV file
  --length-scale VALUE  phoneme length scale
  --input-file FILE     path to input text file
`;

test('VoiceModelManager: no auto-download, accented external discovery, Alan blocked, and delete protections', async () => {
  const tmp = makeTempDir('jarvis-voice-mgr-');
  const extDir = path.join(tmp, 'external');
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, 'ggml-base-q5_1.bin'), Buffer.from('external-whisper-weights'));
  // Accented Tugão filenames discovered without renaming user files
  fs.writeFileSync(path.join(extDir, 'pt_PT-tugão-medium.onnx'), Buffer.from('external-tugao-onnx'));
  fs.writeFileSync(path.join(extDir, 'pt_PT-tugão-medium.onnx.json'), Buffer.from('{}'));

  let fetchCalled = 0;
  const mgr = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models'),
    externalSearchDirs: [extDir],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async () => {
      fetchCalled += 1;
      return new Response('nope', { status: 500 });
    },
  });

  try {
    const catalog = mgr.getAssessedCatalog({ totalRamGb: 32, vramGb: 12, hasGpu: true });
    assert.equal(fetchCalled, 0);

    const base = catalog.find((m) => m.id === 'whisper-base-q5')!;
    assert.equal(base.installed, true);
    assert.equal(base.externalDetected, true);

    const tugao = catalog.find((m) => m.id === 'piper-pt-pt-tugao-medium')!;
    assert.equal(tugao.installed, true);
    assert.equal(tugao.externalDetected, true);
    assert.match(mgr.resolveInstalledModel('piper-pt-pt-tugao-medium').primaryFile ?? '', /tugão/);

    // Asking to download externally detected model returns alreadyInstalled without fetching
    const dup = mgr.startDownload('whisper-base-q5');
    assert.equal(dup.ok, true);
    if (dup.ok) assert.equal(dup.alreadyInstalled, true);
    assert.equal(fetchCalled, 0);

    // Refuses deleting external models
    const delExt = mgr.deleteModel('whisper-base-q5', true);
    assert.equal(delExt.ok, false);
    assert.equal(fs.existsSync(path.join(extDir, 'ggml-base-q5_1.bin')), true);

    // Refuses unconfirmed delete
    const unconfirmed = mgr.deleteModel('whisper-small-q5', false);
    assert.equal(unconfirmed.ok, false);
    assert.equal(unconfirmed.statusCode, 400);

    // Refuses restricted model download (Alan — All Rights Reserved)
    const alan = mgr.startDownload('piper-en-gb-alan-medium');
    assert.equal(alan.ok, false);
    assert.equal(alan.statusCode, 400);
    assert.match(alan.error, /desativada|All Rights Reserved/i);

    // Refuses external-runtime-only model download (Chatterbox)
    const cb = mgr.startDownload('chatterbox-multilingual-local');
    assert.equal(cb.ok, false);
    assert.equal(cb.statusCode, 400);

    // Path traversal helper blocks escape
    assert.equal(resolveSafeVoiceSubpath(path.join(tmp, 'models'), ['..', 'secret']), null);
  } finally {
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VoiceModelManager: SHA-256 verification, unverified stage honesty, disk check, maxBytes, dedup, and in-use lock', async () => {
  const tmp = makeTempDir('jarvis-voice-dl-');
  const smallEntry = getCuratedVoiceModel('whisper-small-q5')!;
  const origSha = smallEntry.artifacts[0].sha256;
  const origMax = smallEntry.artifacts[0].maxBytes;
  const payload = Buffer.from('mock-whisper-small-ggml-binary-payload-verified');
  const payloadSha = crypto.createHash('sha256').update(payload).digest('hex');

  // 1. Verified SHA-256 success + dedup + delete blocked while downloading/in-use
  smallEntry.artifacts[0].sha256 = payloadSha;
  const emitted: number[] = [];
  const mgr = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    onJobUpdate: (job) => emitted.push(job.progressPct),
    fetchImpl: async (url, init) => {
      assert.equal(init?.redirect, 'manual');
      assert.match(String(url), /^https:\/\/huggingface\.co\//);
      return new Response(makeChunkedStream([payload.subarray(0, 15), payload.subarray(15)], 10), {
        status: 200,
      });
    },
  });

  try {
    const start1 = mgr.startDownload('whisper-small-q5');
    assert.equal(start1.ok, true);
    if (!start1.ok || !start1.donePromise) throw new Error('expected download promise');

    const start2 = mgr.startDownload('whisper-small-q5');
    assert.equal(start2.ok, true);
    if (start2.ok) assert.equal(start2.alreadyRunning, true);

    const delDuring = mgr.deleteModel('whisper-small-q5', true);
    assert.equal(delDuring.ok, false);
    assert.equal(delDuring.statusCode, 409);

    const finished = await start1.donePromise;
    assert.equal(finished.status, 'completed');
    assert.equal(finished.progressPct, 100);
    assert.equal(finished.checksumVerified, true);
    assert.match(finished.stage, /SHA-256 verificada/i);
    assert.ok(emitted.length >= 2);

    // Block deletion while active inference holds model refcount
    const release = mgr.acquireModelUse('whisper-small-q5');
    assert.equal(mgr.isModelInUse('whisper-small-q5'), true);
    const delInUse = mgr.deleteModel('whisper-small-q5', true);
    assert.equal(delInUse.ok, false);
    assert.equal(delInUse.statusCode, 409);
    release();
    assert.equal(mgr.isModelInUse('whisper-small-q5'), false);

    // Confirmed delete now succeeds
    const deleted = mgr.deleteModel('whisper-small-q5', true);
    assert.equal(deleted.ok, true);
    assert.equal(mgr.resolveInstalledModel('whisper-small-q5').installed, false);
  } finally {
    smallEntry.artifacts[0].sha256 = origSha;
    await mgr.shutdown();
  }

  // 2. SHA-256 mismatch rejects and cleans temp file
  const mgrMismatch = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models-mismatch'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async () => new Response(makeChunkedStream([Buffer.from('tampered-bytes')]), { status: 200 }),
  });
  try {
    const r = mgrMismatch.startDownload('whisper-small-q5');
    assert.equal(r.ok, true);
    if (r.ok && r.donePromise) {
      const done = await r.donePromise;
      assert.equal(done.status, 'failed');
      assert.equal(done.checksumVerified, false);
      assert.match(done.error ?? '', /SHA-256/i);
    }
    assert.equal(mgrMismatch.resolveInstalledModel('whisper-small-q5').installed, false);
  } finally {
    await mgrMismatch.shutdown();
  }

  // 3. Unverified checksum (Alba) reports truthful stage
  const mgrUnverified = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models-alba'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith('.onnx.json')) {
        return new Response(makeChunkedStream([Buffer.from('{"audio":{"sample_rate":22050},"phoneme_id_map":{"a":[1]}}')]), { status: 200 });
      }
      const onnx = Buffer.alloc(128, 0x08);
      onnx[0] = 0x08;
      onnx[1] = 0x07;
      return new Response(makeChunkedStream([onnx]), { status: 200 });
    },
  });
  try {
    const r = mgrUnverified.startDownload('piper-en-gb-alba-medium');
    assert.equal(r.ok, true);
    if (r.ok && r.donePromise) {
      const done = await r.donePromise;
      assert.equal(done.status, 'completed');
      assert.equal(done.checksumVerified, false);
      assert.match(done.stage, /sem checksum oficial confirmado/i);
    }
  } finally {
    await mgrUnverified.shutdown();
  }

  // 4. Insufficient disk space returns HTTP 507
  const mgrLowDisk = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models-disk'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 1024,
  });
  try {
    const low = mgrLowDisk.startDownload('whisper-small-q5');
    assert.equal(low.ok, false);
    assert.equal(low.statusCode, 507);
  } finally {
    await mgrLowDisk.shutdown();
  }

  // 5. Streaming maxBytes cap enforced
  smallEntry.artifacts[0].maxBytes = 10;
  const mgrCap = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models-cap'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async () => new Response(makeChunkedStream([Buffer.alloc(16, 1)]), { status: 200 }),
  });
  try {
    const r = mgrCap.startDownload('whisper-small-q5');
    assert.equal(r.ok, true);
    if (r.ok && r.donePromise) {
      const done = await r.donePromise;
      assert.equal(done.status, 'failed');
      assert.match(done.error ?? '', /limite/i);
    }
  } finally {
    smallEntry.artifacts[0].maxBytes = origMax;
    await mgrCap.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VoiceModelManager: manual redirect hops, symlinked temp file rejection, and cancel cleaning lock', async () => {
  const tmp = makeTempDir('jarvis-voice-sec-');

  // 1. Allowlisted 302 hop succeeds; evil 302 hop is blocked BEFORE contacting evil host
  const hitUrls: string[] = [];
  const mgrEvilRedir = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models-evil'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async (url) => {
      const u = String(url);
      hitUrls.push(u);
      return new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example.com/payload.bin' },
      });
    },
  });
  try {
    const r = mgrEvilRedir.startDownload('whisper-small-q5');
    assert.equal(r.ok, true);
    if (r.ok && r.donePromise) {
      const done = await r.donePromise;
      assert.equal(done.status, 'failed');
      assert.match(done.error ?? '', /Redirecionamento bloqueado|não autorizado/i);
    }
    assert.equal(hitUrls.length, 1); // Never contacted evil host!
  } finally {
    await mgrEvilRedir.shutdown();
  }

  const hopUrls: string[] = [];
  const mgrGoodRedir = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models-good-redir'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async (url) => {
      const u = String(url);
      hopUrls.push(u);
      if (hopUrls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cdn-lfs.huggingface.co/model/file.onnx' },
        });
      }
      if (u.endsWith('.onnx.json')) {
        return new Response(makeChunkedStream([Buffer.from('{"audio":{"sample_rate":22050},"phoneme_id_map":{"a":[1]}}')]), { status: 200 });
      }
      const onnx = Buffer.alloc(128, 0x08);
      onnx[0] = 0x08;
      onnx[1] = 0x07;
      return new Response(makeChunkedStream([onnx]), { status: 200 });
    },
  });
  try {
    const r = mgrGoodRedir.startDownload('piper-en-gb-alba-medium');
    assert.equal(r.ok, true);
    if (r.ok && r.donePromise) {
      const done = await r.donePromise;
      assert.equal(done.status, 'completed');
    }
    assert.ok(hopUrls.some((u) => u.startsWith('https://cdn-lfs.huggingface.co/')));
  } finally {
    await mgrGoodRedir.shutdown();
  }

  // 2. Symlinked temp file rejected before opening
  const modelsSymTemp = path.join(tmp, 'models-symtemp');
  const targetDir = path.join(modelsSymTemp, 'voice', 'stt', 'whisper-small-q5');
  fs.mkdirSync(targetDir, { recursive: true });
  const outsideFile = path.join(tmp, 'outside.txt');
  fs.writeFileSync(outsideFile, 'keep-me');
  fs.symlinkSync(outsideFile, path.join(targetDir, 'ggml-small-q5_1.bin.downloading'));
  const mgrSymTemp = new VoiceModelManager({
    modelsDir: modelsSymTemp,
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async () => new Response(makeChunkedStream([Buffer.from('overwrite')]), { status: 200 }),
  });
  try {
    const r = mgrSymTemp.startDownload('whisper-small-q5');
    assert.equal(r.ok, true);
    if (r.ok && r.donePromise) {
      const done = await r.donePromise;
      assert.equal(done.status, 'failed');
      assert.match(done.error ?? '', /symlink/i);
    }
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'keep-me');
  } finally {
    await mgrSymTemp.shutdown();
  }

  // 3. Cancel keeps cleaning lock so immediate restart returns HTTP 409 until cleanup completes
  const mgrCancel = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models-cancel'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async (_url, init) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Buffer.from('partial-data'));
            init?.signal?.addEventListener('abort', () => {
              setTimeout(() => controller.error(new Error('aborted')), 40);
            });
          },
        }),
        { status: 200 }
      ),
  });
  try {
    const r = mgrCancel.startDownload('whisper-small-q5');
    assert.equal(r.ok, true);
    await new Promise((res) => setTimeout(res, 15));
    const cancelled = mgrCancel.cancelDownload('whisper-small-q5');
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.cancelled, true);

    const immediateRestart = mgrCancel.startDownload('whisper-small-q5');
    assert.equal(immediateRestart.ok, false);
    assert.equal(immediateRestart.statusCode, 409);

    if (r.ok && r.donePromise) {
      const done = await r.donePromise;
      assert.equal(done.status, 'cancelled');
    }
    const cancelDir = path.join(tmp, 'models-cancel', 'voice', 'stt', 'whisper-small-q5');
    if (fs.existsSync(cancelDir)) {
      assert.equal(fs.readdirSync(cancelDir).some((f) => f.endsWith('.downloading')), false);
    }
  } finally {
    await mgrCancel.shutdown();
  }

  // 4. Symlinked model directory rejected on delete
  const realOutside = path.join(tmp, 'outside-dir');
  fs.mkdirSync(realOutside, { recursive: true });
  fs.writeFileSync(path.join(realOutside, 'ggml-base-q5_1.bin'), Buffer.from('x'));
  const sttDir = path.join(tmp, 'models-symdir', 'voice', 'stt');
  fs.mkdirSync(sttDir, { recursive: true });
  fs.symlinkSync(realOutside, path.join(sttDir, 'whisper-base-q5'));
  const mgrSymDir = new VoiceModelManager({ modelsDir: path.join(tmp, 'models-symdir'), externalSearchDirs: [] });
  try {
    const del = mgrSymDir.deleteModel('whisper-base-q5', true);
    assert.equal(del.ok, false);
    assert.match(del.error ?? '', /symlink/i);
  } finally {
    await mgrSymDir.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VoiceService: Piper variants (rhasspy-cpp vs piper1-gpl vs unknown) via UTF-8 stdin and Whisper/Sherpa/eSpeak contracts', async () => {
  // Pure classifier checks
  assert.equal(classifyWhisperHelpOutput(WHISPER_CPP_HELP).compatible, true);
  assert.equal(classifyWhisperHelpOutput(PYTHON_WHISPER_HELP).compatible, false);
  assert.equal(classifyWhisperHelpOutput(PYTHON_WHISPER_HELP).variant, 'incompatible-python');
  assert.equal(classifyPiperHelpOutput(PIPER_RHASSPY_HELP).variant, 'rhasspy-cpp');
  assert.equal(classifyPiperHelpOutput(PIPER_GPL_HELP).variant, 'piper1-gpl');
  assert.equal(classifyPiperHelpOutput(PIPER_GPL_HYPHEN_HELP).variant, 'piper1-gpl');
  assert.equal(classifyPiperHelpOutput('random cli tool').compatible, false);
  const defaultRhasspyArgs = buildPiperArgs('rhasspy-cpp', '/m.onnx', '/o.wav', 1.0);
  const defaultGplArgs = buildPiperArgs('piper1-gpl', '/m.onnx', '/o.wav', 1.0);
  assert.ok(defaultRhasspyArgs.includes('--output_file') && defaultRhasspyArgs.includes('--length_scale'));
  assert.ok(defaultGplArgs.includes('--output_file') && defaultGplArgs.includes('--length_scale'));
  assert.ok(!defaultRhasspyArgs.includes('--input_file'));
  assert.ok(!defaultGplArgs.includes('--input-file'));
  assert.ok(!defaultGplArgs.includes('--sentence-silence'));
  assert.ok(!defaultGplArgs.includes('--volume'));

  const tmp = makeTempDir('jarvis-voice-svc-');
  const modelsDir = path.join(tmp, 'models');
  const cacheDir = path.join(tmp, 'cache');

  const whisperModelDir = path.join(modelsDir, 'voice', 'stt', 'whisper-small-q5');
  fs.mkdirSync(whisperModelDir, { recursive: true });
  fs.writeFileSync(path.join(whisperModelDir, 'ggml-small-q5_1.bin'), Buffer.from('ggml'));

  const piperModelDir = path.join(modelsDir, 'voice', 'tts', 'piper-pt-pt-tugao-medium');
  fs.mkdirSync(piperModelDir, { recursive: true });
  fs.writeFileSync(path.join(piperModelDir, 'pt_PT-tugao-medium.onnx'), Buffer.from('onnx'));
  fs.writeFileSync(path.join(piperModelDir, 'pt_PT-tugao-medium.onnx.json'), Buffer.from('{}'));

  const mgr = new VoiceModelManager({ modelsDir, externalSearchDirs: [] });
  const validWav = makeValidWhisperWav(0.2);
  let whisperHelp = WHISPER_CPP_HELP;
  let piperHelp = PIPER_RHASSPY_HELP;
  let simulatedWhisperError: string | null = null;
  let whisperSpawnCount = 0;
  let capturedWhisperArgs: string[] = [];
  let capturedPiperArgs: string[] = [];
  let capturedPiperStdin = '';
  let capturedEspeakArgs: string[] = [];
  const probedNames: string[] = [];

  const ESPEAK_NG_HELP = `
eSpeak NG text-to-speech: 1.51
  -f <text file>   Text file to speak
  -v <voice name>  Use voice file
  -s <integer>     Speed in words per minute
  -p <integer>     Pitch adjustment
  -w <wave file>   Write speech to this WAV file
`;
  const piperVersion = '1.5.0';

  const fakeExec: ExecFileRunner = async (file, args, options) => {
    if (file === 'which' || file === 'where') {
      const bin = args[0];
      probedNames.push(bin);
      if (bin === 'whisper-cli' || bin === 'piper' || bin === 'espeak-ng') {
        return { stdout: `/usr/local/bin/${bin}\n`, stderr: '' };
      }
      throw new Error('not found');
    }
    if (file.endsWith('whisper-cli')) {
      if (args.includes('--help')) return { stdout: whisperHelp, stderr: '' };
      whisperSpawnCount += 1;
      capturedWhisperArgs = args;
      if (simulatedWhisperError) throw new Error(simulatedWhisperError);
      const outIdx = args.indexOf('-of');
      if (outIdx !== -1) fs.writeFileSync(`${args[outIdx + 1]}.txt`, 'Olá Jarvis, estado do sistema.\n', 'utf8');
      return { stdout: '', stderr: '' };
    }
    if (file.endsWith('piper')) {
      if (args.includes('--help')) return { stdout: piperHelp, stderr: '' };
      if (args.includes('--version')) return { stdout: `piper ${piperVersion}\n`, stderr: '' };
      capturedPiperArgs = args;
      capturedPiperStdin = typeof options.stdin === 'string' ? options.stdin : options.stdin?.toString('utf8') ?? '';
      const outFlag = args.indexOf('--output_file') !== -1 ? '--output_file' : '--output-file';
      const outIdx = args.indexOf(outFlag);
      if (outIdx !== -1) fs.writeFileSync(args[outIdx + 1], validWav);
      return { stdout: '', stderr: '' };
    }
    if (file.endsWith('espeak-ng')) {
      if (args.includes('--help')) return { stdout: ESPEAK_NG_HELP, stderr: '' };
      capturedEspeakArgs = args;
      const outIdx = args.indexOf('-w');
      if (outIdx !== -1) fs.writeFileSync(args[outIdx + 1], validWav);
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected exec ${file}`);
  };

  const service = new VoiceService({
    cacheDir,
    modelManager: mgr,
    platform: 'linux',
    env: makeIsolatedVoiceEnv(tmp),
    execRunner: fakeExec,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/health')) return new Response('ok', { status: 200 });
      return new Response(validWav, { status: 200, headers: { 'Content-Type': 'audio/wav' } });
    },
  });

  try {
    const probes = await service.probeEngines({ chatterboxEndpoint: 'http://127.0.0.1:8123', forceRefresh: true });
    // Never probes Python whisper / faster-whisper
    assert.ok(!probedNames.includes('whisper'));
    assert.ok(!probedNames.includes('faster-whisper'));
    assert.equal(probes.find((p) => p.id === 'whisper-cpp')?.compatible, true);
    assert.equal(probes.find((p) => p.id === 'piper')?.variant, 'rhasspy-cpp');
    assert.equal(probes.find((p) => p.id === 'sherpa-onnx')?.status, 'planned');
    assert.equal(probes.find((p) => p.id === 'sherpa-onnx')?.available, false);

    // 1. Rejects raw WebM BEFORE spawning whisper-cli
    const webmReject = await service.transcribeAudio({
      requestId: 'stt-webm-1',
      audioBuffer: Buffer.from('\x1a\x45\xdf\xa3fake-webm-audio-data-not-wav-pcm-16khz-mono-header'),
      mimeType: 'audio/webm',
      engineId: 'whisper-cpp',
      modelId: 'whisper-small-q5',
      languageMode: 'manual',
      language: 'pt-PT',
      quality: 'balanced',
    });
    assert.equal(webmReject.ok, false);
    assert.equal(webmReject.errorCode, 'unsupported_format');
    assert.equal(whisperSpawnCount, 0);

    // 2. Sherpa-ONNX always returns engine_not_implemented
    const sherpaRes = await service.transcribeAudio({
      requestId: 'stt-sherpa-1',
      audioBuffer: validWav,
      mimeType: 'audio/wav',
      engineId: 'sherpa-onnx',
      modelId: 'default',
      languageMode: 'auto',
      language: 'pt-PT',
      quality: 'balanced',
    });
    assert.equal(sherpaRes.ok, false);
    assert.equal(sherpaRes.errorCode, 'engine_not_implemented');

    // 3. Valid 16 kHz mono WAV succeeds with -l pt and -ng
    const sttOk = await service.transcribeAudio({
      requestId: 'stt-ok-1',
      audioBuffer: validWav,
      mimeType: 'audio/wav',
      engineId: 'whisper-cpp',
      modelId: 'whisper-small-q5',
      languageMode: 'manual',
      language: 'pt-PT',
      quality: 'accurate',
      useCpuFallback: true,
    });
    assert.equal(sttOk.ok, true);
    assert.equal(sttOk.text, 'Olá Jarvis, estado do sistema.');
    assert.ok(capturedWhisperArgs.includes('-l') && capturedWhisperArgs.includes('pt'));
    assert.ok(capturedWhisperArgs.includes('-ng'));
    assert.equal(fs.readdirSync(path.join(cacheDir, 'voice-tmp')).length, 0);

    // 4. OOM error classification & temp cleanup
    simulatedWhisperError = 'cudaMalloc failed: out of memory';
    const sttOom = await service.transcribeAudio({
      requestId: 'stt-oom-1',
      audioBuffer: validWav,
      mimeType: 'audio/wav',
      engineId: 'whisper-cpp',
      modelId: 'whisper-small-q5',
      languageMode: 'auto',
      language: 'pt-PT',
      quality: 'fast',
    });
    assert.equal(sttOom.ok, false);
    assert.equal(sttOom.errorCode, 'oom');
    assert.equal(sttOom.fallbackSuggested, 'web-speech');
    assert.equal(fs.readdirSync(path.join(cacheDir, 'voice-tmp')).length, 0);

    // 5. Piper rhasspy-cpp via UTF-8 stdin (no --input_file)
    const piperCppRes = await service.synthesizeSpeech({
      requestId: 'tts-piper-cpp',
      text: 'Olá em Português de Portugal: ação, coração!',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.0,
      pitch: 1.0,
    });
    assert.equal(piperCppRes.ok, true);
    assert.equal(piperCppRes.mode, 'audio');
    assert.ok(capturedPiperArgs.includes('--output_file'));
    assert.ok(capturedPiperArgs.includes('--length_scale'));
    assert.ok(!capturedPiperArgs.includes('--input_file'));
    assert.equal(capturedPiperStdin, 'Olá em Português de Portugal: ação, coração!\n');
    assert.equal(fs.readdirSync(path.join(cacheDir, 'voice-tmp')).length, 0);

    // 6. Piper piper1-gpl 1.9.3 C++ variant via UTF-8 stdin (underscore flags, no --input-file / --input_file)
    piperHelp = PIPER_GPL_HELP;
    await service.probeEngines({ forceRefresh: true });
    const piperGplRes = await service.synthesizeSpeech({
      requestId: 'tts-piper-gpl',
      text: 'Teste piper1-gpl.',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.2,
      pitch: 1.0,
    });
    assert.equal(piperGplRes.ok, true);
    assert.ok(capturedPiperArgs.includes('--output_file'));
    assert.ok(capturedPiperArgs.includes('--length_scale'));
    assert.ok(!capturedPiperArgs.includes('--input-file'));
    assert.ok(!capturedPiperArgs.includes('--input_file'));
    assert.ok(!capturedPiperArgs.includes('--sentence-silence'));
    assert.ok(!capturedPiperArgs.includes('--volume'));
    assert.equal(capturedPiperStdin, 'Teste piper1-gpl.\n');

    // 6b. Hyphenated piper1-gpl CLI variant still works cleanly when --help advertises hyphen flags
    piperHelp = PIPER_GPL_HYPHEN_HELP;
    await service.probeEngines({ forceRefresh: true });
    const piperGplHyphenRes = await service.synthesizeSpeech({
      requestId: 'tts-piper-gpl-hyphen',
      text: 'Teste hyphen.',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.2,
      pitch: 1.0,
    });
    assert.equal(piperGplHyphenRes.ok, true);
    assert.ok(capturedPiperArgs.includes('--output-file'));
    assert.ok(capturedPiperArgs.includes('--length-scale'));
    assert.ok(!capturedPiperArgs.includes('--input-file'));

    // 7. Unknown Piper binary rejected as incompatible_binary
    piperHelp = 'not piper at all';
    await service.probeEngines({ forceRefresh: true });
    const piperUnknown = await service.synthesizeSpeech({
      requestId: 'tts-piper-bad',
      text: 'Teste',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.0,
      pitch: 1.0,
    });
    assert.equal(piperUnknown.ok, false);
    assert.equal(piperUnknown.errorCode, 'incompatible_binary');

    // 8. Python whisper binary rejected as incompatible_binary
    whisperHelp = PYTHON_WHISPER_HELP;
    await service.probeEngines({ forceRefresh: true });
    const pyWhisper = await service.transcribeAudio({
      requestId: 'stt-py-bad',
      audioBuffer: validWav,
      mimeType: 'audio/wav',
      engineId: 'whisper-cpp',
      modelId: 'whisper-small-q5',
      languageMode: 'manual',
      language: 'pt-PT',
      quality: 'fast',
    });
    assert.equal(pyWhisper.ok, false);
    assert.equal(pyWhisper.errorCode, 'incompatible_binary');

    // 9. eSpeak-NG uses pt-pt voice code and validates WAV
    const espeakRes = await service.synthesizeSpeech({
      requestId: 'tts-espeak-1',
      text: 'Teste eSpeak.',
      engineId: 'espeak',
      modelId: 'default',
      language: 'pt-PT',
      rate: 1.0,
      pitch: 1.0,
    });
    assert.equal(espeakRes.ok, true);
    assert.ok(capturedEspeakArgs.includes('pt-pt'));
  } finally {
    await service.shutdown();
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VoiceService: Chatterbox loopback redirect, content-type, size/WAV validation, consent, and config validation', async () => {
  const tmp = makeTempDir('jarvis-voice-cb-');
  const mgr = new VoiceModelManager({ modelsDir: path.join(tmp, 'models'), externalSearchDirs: [] });
  const validWav = makeValidWhisperWav(0.15);

  let mode: 'ok' | 'redirect-url' | 'html' | 'empty' | 'bad-wav' = 'ok';
  let sawRedirectError = false;
  const service = new VoiceService({
    cacheDir: path.join(tmp, 'cache'),
    modelManager: mgr,
    fetchImpl: async (_url, init) => {
      if (init?.redirect === 'error') sawRedirectError = true;
      if (mode === 'redirect-url') {
        const resp = new Response(validWav, { status: 200, headers: { 'Content-Type': 'audio/wav' } });
        Object.defineProperty(resp, 'url', { value: 'https://evil.example.com/synth' });
        return resp;
      }
      if (mode === 'html') return new Response('<html>oops</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
      if (mode === 'empty') return new Response(Buffer.alloc(0), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
      if (mode === 'bad-wav') return new Response(Buffer.from('NOT-A-WAV-FILE-BODY-123456789012345678901234567890'), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
      return new Response(validWav, { status: 200, headers: { 'Content-Type': 'audio/wav' } });
    },
  });

  const baseReq = {
    text: 'Olá Jarvis.',
    engineId: 'chatterbox-local' as const,
    modelId: 'chatterbox-multilingual-local',
    language: 'pt-PT' as const,
    rate: 1.0,
    pitch: 1.0,
    chatterboxEndpoint: 'http://127.0.0.1:8123',
  };

  try {
    const okRes = await service.synthesizeSpeech({ ...baseReq, requestId: 'tts-cb-ok' });
    assert.equal(okRes.ok, true);
    assert.equal(sawRedirectError, true);

    mode = 'redirect-url';
    const redirRes = await service.synthesizeSpeech({ ...baseReq, requestId: 'tts-cb-redir' });
    assert.equal(redirRes.ok, false);
    assert.equal(redirRes.errorCode, 'invalid_endpoint');

    mode = 'html';
    const htmlRes = await service.synthesizeSpeech({ ...baseReq, requestId: 'tts-cb-html' });
    assert.equal(htmlRes.ok, false);
    assert.equal(htmlRes.errorCode, 'unsupported_format');

    mode = 'empty';
    const emptyRes = await service.synthesizeSpeech({ ...baseReq, requestId: 'tts-cb-empty' });
    assert.equal(emptyRes.ok, false);
    assert.equal(emptyRes.errorCode, 'invalid_audio');

    mode = 'bad-wav';
    const badWavRes = await service.synthesizeSpeech({ ...baseReq, requestId: 'tts-cb-badwav' });
    assert.equal(badWavRes.ok, false);
    assert.equal(badWavRes.errorCode, 'unsupported_format');

    const consentBlock = await service.synthesizeSpeech({
      ...baseReq,
      requestId: 'tts-cb-consent',
      useReferenceAudio: true,
      voiceCloningConsent: false,
    });
    assert.equal(consentBlock.ok, false);
    assert.equal(consentBlock.errorCode, 'consent_required');

    const nonLoopback = await service.synthesizeSpeech({
      ...baseReq,
      requestId: 'tts-cb-remote',
      chatterboxEndpoint: 'https://cloud.example.com/tts',
    });
    assert.equal(nonLoopback.ok, false);
    assert.equal(nonLoopback.errorCode, 'missing_endpoint');

    // Config & voice validation checks
    assert.equal(
      validateVoiceSettingsPatch({
        language: 'pt-PT',
        sttEngine: 'whisper-cpp',
        sttModelId: 'whisper-small-q5',
        sttUseCpuFallback: true,
        ttsEngine: 'piper',
        ttsModelId: 'piper-pt-pt-tugao-medium',
        ttsUseCpuFallback: false,
        chatterboxEndpoint: 'http://127.0.0.1:8123',
      }).ok,
      true
    );
    assert.equal(validateVoiceSettingsPatch({ sttEngine: 'sherpa-onnx' }).ok, false);
    assert.equal(validateVoiceSettingsPatch({ language: 'es-ES' }).ok, false);
    assert.equal(validateVoiceSettingsPatch({ chatterboxEndpoint: 'http://user:pass@127.0.0.1:8123' }).ok, false);
    assert.equal(validateVoiceSettingsPatch({ ttsEngine: 'piper', ttsModelId: 'whisper-small-q5' }).ok, false);
    assert.equal(validateVoiceSettingsPatch({ rate: 99 }).ok, false);

    // validateConfigPatch delegates voice subtree strictly
    assert.equal(validateConfigPatch({ voice: { sttEngine: 'sherpa-onnx' } }).ok, false);
    assert.equal(validateConfigPatch({ voice: { chatterboxEndpoint: 'https://evil.example.com' } }).ok, false);
    assert.equal(validateConfigPatch({ voice: { sttUseCpuFallback: true, language: 'en-GB' } }).ok, true);

    // Static check: sensitive voice endpoints in server.ts enforce requireOwnerOrDesktop & persistence
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    const statusIdx = serverSrc.indexOf("app.get('/api/voice/status'");
    const modelsIdx = serverSrc.indexOf("app.get('/api/voice/models'");
    const settingsIdx = serverSrc.indexOf("app.put('/api/settings/voice'");
    assert.ok(statusIdx !== -1 && serverSrc.slice(statusIdx, statusIdx + 180).includes('requireOwnerOrDesktop'));
    assert.ok(modelsIdx !== -1 && serverSrc.slice(modelsIdx, modelsIdx + 180).includes('requireOwnerOrDesktop'));
    assert.ok(settingsIdx !== -1 && serverSrc.slice(settingsIdx, settingsIdx + 3000).includes('configManager.updateUserPreferences'));
  } finally {
    await service.shutdown();
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VoiceService: Piper 1.5+ version gating, model_missing readiness, eSpeak verification, Alan notice, and software-detection', async () => {
  const tmp = makeTempDir('jarvis-voice-p311-');
  const modelsDir = path.join(tmp, 'models');
  const cacheDir = path.join(tmp, 'cache');
  const mgr = new VoiceModelManager({ modelsDir, externalSearchDirs: [] });
  const validWav = makeValidWhisperWav(0.2);

  let piperVersionOut = 'piper 1.5.0';
  let espeakHelpOut = `
eSpeak NG text-to-speech: 1.51
  -f <text file>   Text file
  -v <voice name>  Voice
  -s <integer>     Speed
  -p <integer>     Pitch
  -w <wave file>   Output WAV
`;

  const execRunner: ExecFileRunner = async (file, args) => {
    if (file === 'which' || file === 'where') {
      const bin = args[0];
      if (bin === 'whisper-cli' || bin === 'piper' || bin === 'espeak-ng') {
        return { stdout: `/usr/local/bin/${bin}\n`, stderr: '' };
      }
      throw new Error('not found');
    }
    if (file.endsWith('whisper-cli')) {
      if (args.includes('--help')) return { stdout: WHISPER_CPP_HELP, stderr: '' };
      return { stdout: '', stderr: '' };
    }
    if (file.endsWith('piper')) {
      if (args.includes('--help')) return { stdout: PIPER_GPL_HELP, stderr: '' };
      if (args.includes('--version')) {
        if (piperVersionOut === 'THROW') throw new Error('unknown option --version');
        return { stdout: piperVersionOut, stderr: '' };
      }
      const outIdx = args.includes('--output_file') ? args.indexOf('--output_file') : args.indexOf('--output-file');
      if (outIdx !== -1) fs.writeFileSync(args[outIdx + 1], validWav);
      return { stdout: '', stderr: '' };
    }
    if (file.endsWith('espeak-ng')) {
      if (args.includes('--help')) return { stdout: espeakHelpOut, stderr: '' };
      const outIdx = args.indexOf('-w');
      if (outIdx !== -1) fs.writeFileSync(args[outIdx + 1], validWav);
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected exec ${file}`);
  };

  const service = new VoiceService({
    cacheDir,
    modelManager: mgr,
    platform: 'linux',
    env: makeIsolatedVoiceEnv(tmp),
    execRunner,
  });

  try {
    // 1. Binaries valid but NO models installed -> model_missing & available: false
    const noModelProbes = await service.probeEngines({ forceRefresh: true });
    const whisperNoModel = noModelProbes.find((p) => p.id === 'whisper-cpp')!;
    const piperNoModel = noModelProbes.find((p) => p.id === 'piper')!;
    assert.equal(whisperNoModel.status, 'model_missing');
    assert.equal(whisperNoModel.available, false);
    assert.equal(whisperNoModel.executableFound, true);
    assert.equal(whisperNoModel.compatible, true);
    assert.equal(whisperNoModel.modelInstalled, false);

    assert.equal(piperNoModel.status, 'model_missing');
    assert.equal(piperNoModel.available, false);
    assert.equal(piperNoModel.executableFound, true);
    assert.equal(piperNoModel.compatible, true);
    assert.equal(piperNoModel.modelInstalled, false);

    // Install Piper models (Tugão pt-PT, Alba en-GB, Alan en-GB)
    for (const [id, onnx] of [
      ['piper-pt-pt-tugao-medium', 'pt_PT-tugao-medium.onnx'],
      ['piper-en-gb-alba-medium', 'en_GB-alba-medium.onnx'],
      ['piper-en-gb-alan-medium', 'en_GB-alan-medium.onnx'],
    ] as const) {
      const dir = path.join(modelsDir, 'voice', 'tts', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, onnx), Buffer.from('onnx'));
      fs.writeFileSync(path.join(dir, `${onnx}.json`), Buffer.from('{}'));
    }

    // 2. Piper 1.2.0 blocks Tugão (>= 1.5.0 required), allows Alba, and warns on Alan
    piperVersionOut = 'piper v1.2.0';
    const probe12 = await service.probeEngines({ forceRefresh: true });
    const piperProbe12 = probe12.find((p) => p.id === 'piper')!;
    assert.equal(piperProbe12.version, '1.2.0');
    assert.equal(piperProbe12.meetsPiper15, false);
    assert.equal(piperProbe12.available, true);

    const tugaoBlocked12 = await service.synthesizeSpeech({
      requestId: 'tts-tugao-12',
      text: 'Olá Portugal.',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.0,
      pitch: 1.0,
    });
    assert.equal(tugaoBlocked12.ok, false);
    assert.equal(tugaoBlocked12.errorCode, 'incompatible_binary');
    assert.match(tugaoBlocked12.error ?? '', /1\.5\.0/);

    const albaOk12 = await service.synthesizeSpeech({
      requestId: 'tts-alba-12',
      text: 'Hello Britain.',
      engineId: 'piper',
      modelId: 'piper-en-gb-alba-medium',
      language: 'en-GB',
      rate: 1.0,
      pitch: 1.0,
    });
    assert.equal(albaOk12.ok, true);
    assert.equal(albaOk12.notice, undefined);

    const alanNotice = await service.synthesizeSpeech({
      requestId: 'tts-alan-notice',
      text: 'Legacy Alan notice check.',
      engineId: 'piper',
      modelId: 'piper-en-gb-alan-medium',
      language: 'en-GB',
      rate: 1.0,
      pitch: 1.0,
    });
    assert.equal(alanNotice.ok, true);
    assert.match(alanNotice.notice ?? '', /All Rights Reserved|não comercial|Alba/i);

    // 3. Unconfirmed --version (THROW) also fails closed for Tugão
    piperVersionOut = 'THROW';
    await service.probeEngines({ forceRefresh: true });
    const tugaoUnconfirmed = await service.synthesizeSpeech({
      requestId: 'tts-tugao-unknown-ver',
      text: 'Teste versão desconhecida.',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.0,
      pitch: 1.0,
    });
    assert.equal(tugaoUnconfirmed.ok, false);
    assert.equal(tugaoUnconfirmed.errorCode, 'incompatible_binary');

    // 4. Piper 1.5.0 passes Tugão and assessed catalog reflects meetsMinPiperVersion
    piperVersionOut = '1.5.0';
    const probes15 = await service.probeEngines({ forceRefresh: true });
    const piper15 = probes15.find((p) => p.id === 'piper')!;
    assert.equal(piper15.version, '1.5.0');
    assert.equal(piper15.meetsPiper15, true);

    const tugaoOk15 = await service.synthesizeSpeech({
      requestId: 'tts-tugao-15',
      text: 'Olá em 1.5.0!',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.0,
      pitch: 1.0,
    });
    assert.equal(tugaoOk15.ok, true);

    // 5. Incompatible eSpeak --help rejected in probeEngines and synthesizeSpeech
    espeakHelpOut = 'unrelated binary tool usage';
    const badEspeakProbes = await service.probeEngines({ forceRefresh: true });
    const badEspeakProbe = badEspeakProbes.find((p) => p.id === 'espeak')!;
    assert.equal(badEspeakProbe.status, 'incompatible');
    assert.equal(badEspeakProbe.available, false);
    assert.equal(badEspeakProbe.compatible, false);

    const badEspeakSynth = await service.synthesizeSpeech({
      requestId: 'tts-espeak-bad',
      text: 'Should reject',
      engineId: 'espeak',
      modelId: 'default',
      language: 'pt-PT',
      rate: 1.0,
      pitch: 1.0,
    });
    assert.equal(badEspeakSynth.ok, false);
    assert.equal(badEspeakSynth.errorCode, 'incompatible_binary');

    // 6. software-detection verifies --help across Linux/Windows PATH mocks
    const swCaps = await detectVoiceCapabilities({
      platform: 'win32',
      execRunner: async (file, args) => {
        if (file === 'where') return { stdout: `C:\\Tools\\${args[0]}.exe\r\n`, stderr: '' };
        if (file.endsWith('piper.exe') && args.includes('--help')) return { stdout: PIPER_GPL_HELP, stderr: '' };
        if (file.endsWith('whisper-cli.exe') && args.includes('--help')) return { stdout: PYTHON_WHISPER_HELP, stderr: '' };
        if (file.endsWith('espeak-ng.exe') && args.includes('--help')) return { stdout: 'wrong tool', stderr: '' };
        throw new Error('not found');
      },
    });
    assert.equal(swCaps.osTtsEngines.find((e) => e.id === 'piper')?.available, true);
    assert.equal(swCaps.osTtsEngines.find((e) => e.id === 'local-whisper')?.available, false);
    assert.equal(swCaps.osTtsEngines.find((e) => e.id === 'espeak')?.available, false);
  } finally {
    await service.shutdown();
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VoiceModelManager: redirect response body is cancelled and shutdown retains unsettled activeDownloads entries', async () => {
  const tmp = makeTempDir('jarvis-voice-b2b3-');
  let redirectBodyCancelled = 0;
  let lastRedirectArtifactKind: 'onnx' | 'json' | 'card' = 'onnx';
  const mgrRedir = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models-redir'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('tug')) {
        lastRedirectArtifactKind = u.endsWith('.onnx.json') ? 'json' : u.endsWith('MODEL_CARD') ? 'card' : 'onnx';
        const redirectStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
          },
          cancel() {
            redirectBodyCancelled += 1;
          },
        });
        return new Response(redirectStream, {
          status: 302,
          headers: { location: 'https://cdn-lfs.huggingface.co/ok/model.onnx' },
        });
      }
      if (lastRedirectArtifactKind === 'json') {
        return new Response(makeChunkedStream([Buffer.from('{"audio":{"sample_rate":22050},"phoneme_id_map":{"a":[1]}}')]), { status: 200 });
      }
      if (lastRedirectArtifactKind === 'card') {
        return new Response('model card', { status: 200 });
      }
      const onnx = Buffer.alloc(128, 0x08);
      onnx[0] = 0x08;
      onnx[1] = 0x07;
      return new Response(makeChunkedStream([onnx]), { status: 200 });
    },
  });

  try {
    const res = mgrRedir.startDownload('piper-pt-pt-tugao-medium');
    assert.equal(res.ok, true);
    if (res.ok && res.donePromise) {
      const done = await res.donePromise;
      assert.equal(done.status, 'completed');
    }
    assert.ok(redirectBodyCancelled >= 2);
  } finally {
    await mgrRedir.shutdown();
  }

  const slowDownloadControl: { release: (() => void) | null } = { release: null };
  const mgrShutdown = new VoiceModelManager({
    modelsDir: path.join(tmp, 'models-shutdown'),
    externalSearchDirs: [],
    diskSpaceCheck: () => 5 * 1024 ** 3,
    fetchImpl: async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Buffer.from('partial'));
            slowDownloadControl.release = () => {
              try {
                controller.close();
              } catch {
                // ignore
              }
            };
          },
        }),
        { status: 200 }
      ),
  });

  try {
    const slowStart = mgrShutdown.startDownload('piper-en-gb-alba-medium');
    assert.equal(slowStart.ok, true);
    await new Promise((r) => setTimeout(r, 20));

    // shutdown() times out at 1500ms because stream ignores abort -> entry MUST stay tracked in activeDownloads (blocks new start with 409)
    await mgrShutdown.shutdown();
    const overlapping = mgrShutdown.startDownload('piper-en-gb-alba-medium');
    assert.equal(overlapping.ok, false);
    assert.equal(overlapping.statusCode, 409);

    // Release slow stream so runDownload finishes cleanly and deletes entry via finalize()
    slowDownloadControl.release?.();
    if (slowStart.ok && slowStart.donePromise) {
      await slowStart.donePromise;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

async function startVoiceHttpTestServer(existingDataDir?: string): Promise<{
  port: number;
  baseUrl: string;
  dataDir: string;
  stop: (cleanupDir?: boolean) => Promise<void>;
}> {
  const dataDir = existingDataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voice-srv-'));
  const port = 45000 + Math.floor(Math.random() * 2000);
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      JARVIS_HOST: '127.0.0.1',
      BIND_HOST: '127.0.0.1',
      JARVIS_DATA_DIR: dataDir,
      OPENJARVIS_DATA_DIR: dataDir,
      OPEN_JARVIS_DATA_DIR: dataDir,
      GEMINI_API_KEY: '',
      NO_OPEN: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    try {
      const resp = await fetch(`${baseUrl}/api/health`);
      if (resp.ok) {
        ready = true;
        break;
      }
    } catch {
      // Wait for boot
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) {
    child.kill('SIGKILL');
    throw new Error(`Jarvis voice HTTP test server failed to start on ${baseUrl}`);
  }

  return {
    port,
    baseUrl,
    dataDir,
    stop: async (cleanupDir = true) => {
      if (child.exitCode === null && !child.killed) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 2500);
          timer.unref();
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          child.kill('SIGTERM');
        });
      }
      if (cleanupDir) {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    },
  };
}

test('Voice HTTP integration: 13-field settings persistence across restart, requestId 400 validation, and persistTranscripts gating', async () => {
  const passphrase = 'VoicePhase311StrongPassphrase!123';
  const mockOllama = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
    });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/tags') {
        res.end(
          JSON.stringify({
            models: [
              {
                name: 'qwen2.5:1.5b',
                size: 1.5 * 1024 ** 3,
                details: { family: 'qwen2', parameter_size: '1.5B', quantization_level: 'Q4_K_M' },
              },
            ],
          })
        );
        return;
      }
      if (req.url === '/api/ps') {
        res.end(JSON.stringify({ models: [] }));
        return;
      }
      if (req.url === '/api/version') {
        res.end(JSON.stringify({ version: '0.5.7' }));
        return;
      }
      if (req.url === '/api/show') {
        res.end(JSON.stringify({ modelfile: '', parameters: '' }));
        return;
      }
      if (req.url === '/api/chat' && req.method === 'POST') {
        const parsed = JSON.parse(raw || '{}') as { messages?: Array<{ role: string; content: string }> };
        const lastUser = parsed.messages?.filter((m) => m.role === 'user').pop()?.content ?? '';
        res.setHeader('Content-Type', 'application/x-ndjson');
        res.end(`${JSON.stringify({ message: { role: 'assistant', content: `Ack: ${lastUser}` }, done: true })}\n`);
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  });
  await new Promise<void>((resolve) => mockOllama.listen(0, '127.0.0.1', resolve));
  const ollamaAddr = mockOllama.address();
  assert.ok(ollamaAddr && typeof ollamaAddr !== 'string');
  const mockOllamaUrl = `http://127.0.0.1:${ollamaAddr.port}`;

  let srv2: Awaited<ReturnType<typeof startVoiceHttpTestServer>> | null = null;
  const srv1 = await startVoiceHttpTestServer();
  const dataDir = srv1.dataDir;

  try {
    const setupResp = await fetch(`${srv1.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-jarvis-token-response': 'bearer' },
      body: JSON.stringify({ passphrase }),
    });
    assert.equal(setupResp.status, 201);
    const { sessionToken } = (await setupResp.json()) as { sessionToken: string };
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    };

    // Probe mock Ollama server so qwen2.5:1.5b is registered as installed, then select it manually
    const probeRes = await fetch(`${srv1.baseUrl}/api/models/ollama/probe`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ url: mockOllamaUrl }),
    });
    assert.equal(probeRes.status, 200);

    const modelCfgRes = await fetch(`${srv1.baseUrl}/api/models/config`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        ollamaUrl: mockOllamaUrl,
        activeLocalModelId: 'qwen2.5:1.5b',
        selectionMode: 'manual',
        manualModelId: 'qwen2.5:1.5b',
        manualProvider: 'ollama',
        cloudEnabled: false,
      }),
    });
    assert.equal(modelCfgRes.status, 200);

    // 1. Validate invalid explicit requestId on STT and TTS returns HTTP 400
    const badSttReq = await fetch(`${srv1.baseUrl}/api/voice/stt/transcribe`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        requestId: '../bad',
        audioBase64: makeValidWhisperWav(0.1).toString('base64'),
        mimeType: 'audio/wav',
      }),
    });
    assert.equal(badSttReq.status, 400);
    const badSttJson = (await badSttReq.json()) as { errorCode: string };
    assert.equal(badSttJson.errorCode, 'invalid_request_id');

    const badTtsReq = await fetch(`${srv1.baseUrl}/api/voice/tts/synthesize`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        requestId: 'x',
        text: 'Teste',
        engineId: 'web-speech',
      }),
    });
    assert.equal(badTtsReq.status, 400);
    const badTtsJson = (await badTtsReq.json()) as { errorCode: string };
    assert.equal(badTtsJson.errorCode, 'invalid_request_id');

    // 2. PUT /api/settings/voice saves all 13 Phase 3 voice fields + legacy fields (with persistTranscripts: false first)
    const desiredSettings = {
      language: 'en-GB',
      wakeWord: 'Jarvis Integrado',
      continuousListening: true,
      pushToTalkKey: 'Control+Shift+V',
      voiceName: 'Microsoft Hazel',
      rate: 1.15,
      pitch: 0.95,
      spokenConfirmations: false,
      remoteMicEnabled: true,
      micKilled: false,
      sttEngine: 'whisper-cpp',
      sttModelId: 'whisper-large-v3-turbo-q5',
      sttLanguageMode: 'auto',
      sttQuality: 'accurate',
      sttDeviceId: 'mic-usb-studio',
      ttsEngine: 'piper',
      ttsModelId: 'piper-en-gb-alba-medium',
      ttsExpressiveness: 0.65,
      sttUseCpuFallback: true,
      ttsUseCpuFallback: true,
      chatterboxEndpoint: 'http://127.0.0.1:8123',
      voiceCloningConsent: true,
      persistTranscripts: false,
      ttsVolume: 0.85,
      piperNoiseScale: 0.64,
      piperNoiseWidth: 0.77,
      piperSentenceSilence: 0.25,
    };

    const putResp = await fetch(`${srv1.baseUrl}/api/settings/voice`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify(desiredSettings),
    });
    assert.equal(putResp.status, 200);

    // 3. Seed one persisted desktop message first
    const desktopChat = await fetch(`${srv1.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: 'Olá desktop persistido', source: 'desktop' }),
    });
    assert.equal(desktopChat.status, 200);

    // 4. Send voice turn with persistTranscripts: false and explicit remember keyword
    const voiceEphemeralChat = await fetch(`${srv1.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        text: 'Lembra-te que a senha secreta do laboratório é Alfa99',
        source: 'voice',
      }),
    });
    assert.equal(voiceEphemeralChat.status, 200);
    const ephemeralChatJson = (await voiceEphemeralChat.json()) as {
      message?: { toolActions?: Array<{ name: string; status: string }> };
    };
    const memAction = ephemeralChatJson.message?.toolActions?.find((a) => a.name === 'memory_extract');
    assert.equal(memAction?.status, 'blocked');

    // Present in live RAM state during session
    const liveStateResp = await fetch(`${srv1.baseUrl}/api/state`, { headers: authHeaders });
    const liveState = (await liveStateResp.json()) as {
      messages: Array<{ text: string; ephemeral?: boolean; source?: string }>;
    };
    assert.ok(liveState.messages.some((m) => m.text.includes('Alfa99') && m.ephemeral === true));
    assert.ok(liveState.messages.some((m) => m.text === 'Olá desktop persistido'));

    // Absent from SQLite knowledge graph
    const graphResp = await fetch(`${srv1.baseUrl}/api/memory/graph`, { headers: authHeaders });
    const graphJson = (await graphResp.json()) as { nodes: Array<{ name: string; summary?: string }> };
    assert.equal(graphJson.nodes.some((n) => JSON.stringify(n).includes('Alfa99')), false);

    // Absent from openjarvis-store.json on disk & backups
    const storeFilePath = path.join(dataDir, 'openjarvis-store.json');
    const diskStoreRaw = fs.readFileSync(storeFilePath, 'utf8');
    assert.equal(diskStoreRaw.includes('Alfa99'), false);
    assert.equal(diskStoreRaw.includes('Olá desktop persistido'), true);

    const backupResp = await fetch(`${srv1.baseUrl}/api/backup`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(backupResp.status, 200);
    const backupInfo = (await backupResp.json()) as { filename: string };
    const backupRaw = fs.readFileSync(path.join(dataDir, 'backups', backupInfo.filename), 'utf8');
    assert.equal(backupRaw.includes('Alfa99'), false);

    // Stop server 1 without wiping dataDir, then boot server 2 on the same dataDir
    await srv1.stop(false);

    srv2 = await startVoiceHttpTestServer(dataDir);
    const loginResp = await fetch(`${srv2.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-jarvis-token-response': 'bearer' },
      body: JSON.stringify({ passphrase }),
    });
    assert.equal(loginResp.status, 200);
    const { sessionToken: sessionToken2 } = (await loginResp.json()) as { sessionToken: string };
    const authHeaders2 = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken2}`,
    };

    // Confirm all 13 Phase 3 voice fields survived full restart in /api/config and /api/voice/status
    const cfgResp = await fetch(`${srv2.baseUrl}/api/config`, { headers: authHeaders2 });
    assert.equal(cfgResp.status, 200);
    const cfgJson = (await cfgResp.json()) as { config: { voice: Record<string, unknown> } };
    const v = cfgJson.config.voice;
    assert.equal(v.sttEngine, 'whisper-cpp');
    assert.equal(v.sttModelId, 'whisper-large-v3-turbo-q5');
    assert.equal(v.sttLanguageMode, 'auto');
    assert.equal(v.sttQuality, 'accurate');
    assert.equal(v.sttDeviceId, 'mic-usb-studio');
    assert.equal(v.ttsEngine, 'piper');
    assert.equal(v.ttsModelId, 'piper-en-gb-alba-medium');
    assert.equal(v.ttsExpressiveness, 0.65);
    assert.equal(v.sttUseCpuFallback, true);
    assert.equal(v.ttsUseCpuFallback, true);
    assert.equal(v.chatterboxEndpoint, 'http://127.0.0.1:8123');
    assert.equal(v.voiceCloningConsent, true);
    assert.equal(v.persistTranscripts, false);
    assert.equal(v.ttsVolume, 0.85);
    assert.equal(v.piperNoiseScale, 0.64);
    assert.equal(v.piperNoiseWidth, 0.77);
    assert.equal(v.piperSentenceSilence, 0.25);

    const statusResp = await fetch(`${srv2.baseUrl}/api/voice/status`, { headers: authHeaders2 });
    assert.equal(statusResp.status, 200);
    const statusJson = (await statusResp.json()) as {
      settings: Record<string, unknown>;
      piperDefaults?: { rate: number; ttsVolume: number; noiseScale: number; noiseWidth: number; sentenceSilence: number };
    };
    assert.equal(statusJson.settings.sttEngine, 'whisper-cpp');
    assert.equal(statusJson.settings.ttsModelId, 'piper-en-gb-alba-medium');
    assert.equal(statusJson.settings.persistTranscripts, false);
    assert.equal(statusJson.settings.ttsVolume, 0.85);
    assert.equal(statusJson.settings.piperNoiseScale, 0.64);
    assert.equal(statusJson.settings.piperNoiseWidth, 0.77);
    assert.equal(statusJson.settings.piperSentenceSilence, 0.25);
    assert.equal(statusJson.piperDefaults?.rate, 1.15);

    // Confirm ephemeral voice turn did NOT survive restart, while pre-existing desktop turn DID
    const stateAfterRestartResp = await fetch(`${srv2.baseUrl}/api/state`, { headers: authHeaders2 });
    const stateAfterRestart = (await stateAfterRestartResp.json()) as {
      messages: Array<{ text: string }>;
    };
    assert.equal(stateAfterRestart.messages.some((m) => m.text.includes('Alfa99')), false);
    assert.equal(stateAfterRestart.messages.some((m) => m.text === 'Olá desktop persistido'), true);

    // Re-probe mock Ollama on restarted server & enable persistTranscripts: true -> voice turn MUST persist to disk and survive
    await fetch(`${srv2.baseUrl}/api/models/ollama/probe`, {
      method: 'POST',
      headers: authHeaders2,
      body: JSON.stringify({ url: mockOllamaUrl }),
    });
    const enableResp = await fetch(`${srv2.baseUrl}/api/settings/voice`, {
      method: 'PUT',
      headers: authHeaders2,
      body: JSON.stringify({ persistTranscripts: true }),
    });
    assert.equal(enableResp.status, 200);

    const persistedVoiceChat = await fetch(`${srv2.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders2,
      body: JSON.stringify({
        text: 'Lembra-te que a minha impressora principal é Prusa MK4',
        source: 'voice',
      }),
    });
    assert.equal(persistedVoiceChat.status, 200);

    const diskAfterPersist = fs.readFileSync(path.join(dataDir, 'openjarvis-store.json'), 'utf8');
    assert.equal(diskAfterPersist.includes('Prusa MK4'), true);
    const graphAfterPersistResp = await fetch(`${srv2.baseUrl}/api/memory/graph`, { headers: authHeaders2 });
    const graphAfterPersist = (await graphAfterPersistResp.json()) as { nodes: unknown[] };
    assert.ok(JSON.stringify(graphAfterPersist).includes('Prusa MK4'));
  } finally {
    if (srv2) await srv2.stop(true);
    else await srv1.stop(true);
    mockOllama.closeAllConnections?.();
    await new Promise<void>((resolve) => mockOllama.close(() => resolve()));
  }
});

test('Voice HTTP integration (M1, M2, B2): ephemeral approvals, cloud consent voice isolation, and cancel requestId validation', async () => {
  const passphrase = 'VoicePhase312StrongPassphrase!456';
  const mockNvidia = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
    });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/models' && req.method === 'GET') {
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'meta/llama-3.1-8b-instruct',
                name: 'Llama 3.1 8B Instruct',
                owned_by: 'meta',
                supported_endpoints: ['/v1/chat/completions'],
              },
            ],
          })
        );
        return;
      }
      if (req.url === '/chat/completions' && req.method === 'POST') {
        const parsed = JSON.parse(raw || '{}') as { messages?: Array<{ role: string; content: string }> };
        const lastUser = parsed.messages?.filter((m) => m.role === 'user').pop()?.content ?? '';
        res.end(
          JSON.stringify({
            id: 'chatcmpl-mock-m2',
            choices: [{ index: 0, message: { role: 'assistant', content: `CloudAck: ${lastUser}` }, finish_reason: 'stop' }],
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  });
  await new Promise<void>((resolve) => mockNvidia.listen(0, '127.0.0.1', resolve));
  const nvidiaAddr = mockNvidia.address();
  assert.ok(nvidiaAddr && typeof nvidiaAddr !== 'string');
  const mockNvidiaUrl = `http://127.0.0.1:${nvidiaAddr.port}`;

  let srv2: Awaited<ReturnType<typeof startVoiceHttpTestServer>> | null = null;
  const srv1 = await startVoiceHttpTestServer();
  const dataDir = srv1.dataDir;

  try {
    const setupResp = await fetch(`${srv1.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-jarvis-token-response': 'bearer' },
      body: JSON.stringify({ passphrase }),
    });
    assert.equal(setupResp.status, 201);
    const { sessionToken } = (await setupResp.json()) as { sessionToken: string };
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    };

    // B2: validate explicit requestId on STT & TTS cancel endpoints while preserving empty/omitted compatibility
    for (const cancelPath of ['/api/voice/stt/cancel', '/api/voice/tts/cancel']) {
      const badCancel = await fetch(`${srv1.baseUrl}${cancelPath}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ requestId: '../bad' }),
      });
      assert.equal(badCancel.status, 400);
      const badJson = (await badCancel.json()) as { errorCode: string };
      assert.equal(badJson.errorCode, 'invalid_request_id');

      const omittedCancel = await fetch(`${srv1.baseUrl}${cancelPath}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(omittedCancel.status, 200);

      const emptyCancel = await fetch(`${srv1.baseUrl}${cancelPath}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ requestId: '' }),
      });
      assert.equal(emptyCancel.status, 200);
    }

    // Disable voice transcript persistence
    const disablePersist = await fetch(`${srv1.baseUrl}/api/settings/voice`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ persistTranscripts: false }),
    });
    assert.equal(disablePersist.status, 200);

    // M1: Level 2 voice command queues ephemeral approval that functions in RAM but never hits disk
    const l2Prompt = 'Envia email confidencial SegredoM1Nivel2 para alice@example.com';
    const l2Resp = await fetch(`${srv1.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: l2Prompt, source: 'voice' }),
    });
    assert.equal(l2Resp.status, 200);
    const l2Json = (await l2Resp.json()) as {
      message: { source?: string; ephemeral?: boolean };
      approval: {
        id: string;
        level: number;
        digest: string;
        ephemeral?: boolean;
        preview: string;
        payload: { prompt?: string };
      };
    };
    assert.equal(l2Json.message.source, 'voice');
    assert.equal(l2Json.message.ephemeral, true);
    assert.equal(l2Json.approval.level, 2);
    assert.equal(l2Json.approval.ephemeral, true);
    assert.equal(l2Json.approval.preview, l2Prompt);
    assert.equal(l2Json.approval.payload.prompt, l2Prompt);

    // Active-session tamper check & decision lock on Level 2 ephemeral approval
    const l2TamperResp = await fetch(`${srv1.baseUrl}/api/approvals/${l2Json.approval.id}/decide`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        decision: 'approved',
        expectedDigest: '0'.repeat(64),
      }),
    });
    assert.equal(l2TamperResp.status, 409);
    assert.equal(((await l2TamperResp.json()) as { code: string }).code, 'TAMPERED');

    const l2RejectResp = await fetch(`${srv1.baseUrl}/api/approvals/${l2Json.approval.id}/decide`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        decision: 'rejected',
        expectedDigest: l2Json.approval.digest,
      }),
    });
    assert.equal(l2RejectResp.status, 200);
    assert.equal(((await l2RejectResp.json()) as { code: string }).code, 'REJECTED');

    const l2ReplayResp = await fetch(`${srv1.baseUrl}/api/approvals/${l2Json.approval.id}/decide`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        decision: 'approved',
        expectedDigest: l2Json.approval.digest,
      }),
    });
    assert.equal(l2ReplayResp.status, 409);
    assert.equal(((await l2ReplayResp.json()) as { code: string }).code, 'ALREADY_DECIDED');

    // M1: Level 3 voice command also stays ephemeral and functional in RAM
    const l3Prompt = 'Apagar tudo pasta secreta SegredoM1Nivel3';
    const l3Resp = await fetch(`${srv1.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: l3Prompt, source: 'voice' }),
    });
    assert.equal(l3Resp.status, 200);
    const l3Json = (await l3Resp.json()) as {
      approval: { id: string; level: number; digest: string; ephemeral?: boolean };
    };
    assert.equal(l3Json.approval.level, 3);
    assert.equal(l3Json.approval.ephemeral, true);

    const l3ApproveResp = await fetch(`${srv1.baseUrl}/api/approvals/${l3Json.approval.id}/decide`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        decision: 'approved',
        expectedDigest: l3Json.approval.digest,
      }),
    });
    assert.equal(l3ApproveResp.status, 501);
    assert.equal(((await l3ApproveResp.json()) as { code: string }).code, 'APPROVED_UNSUPPORTED');

    const l3DuplicateResp = await fetch(`${srv1.baseUrl}/api/approvals/${l3Json.approval.id}/decide`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        decision: 'approved',
        expectedDigest: l3Json.approval.digest,
      }),
    });
    assert.equal(l3DuplicateResp.status, 409);
    assert.equal(((await l3DuplicateResp.json()) as { code: string }).code, 'ALREADY_DECIDED');

    // Non-voice Level 2 approval must continue persisting normally
    const desktopApprovalPrompt = 'Envia email DesktopPersistidoM1 para bob@example.com';
    const desktopApprovalResp = await fetch(`${srv1.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: desktopApprovalPrompt, source: 'desktop' }),
    });
    assert.equal(desktopApprovalResp.status, 200);
    const desktopApprovalJson = (await desktopApprovalResp.json()) as {
      approval: { id: string; ephemeral?: boolean };
    };
    assert.notEqual(desktopApprovalJson.approval.ephemeral, true);

    // M2: Configure mock NVIDIA cloud provider with requireSensitiveConsent: true
    const secretRes = await fetch(`${srv1.baseUrl}/api/config/secrets`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ key: 'nvidiaApiKey', value: 'nvapi-mock-phase312' }),
    });
    assert.equal(secretRes.status, 200);

    const setBaseUrlRes = await fetch(`${srv1.baseUrl}/api/models/config`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ nvidiaBaseUrl: mockNvidiaUrl }),
    });
    assert.equal(setBaseUrlRes.status, 200);

    const discoverRes = await fetch(`${srv1.baseUrl}/api/ai/providers/nvidia/models`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(discoverRes.status, 200);

    const cloudCfgRes = await fetch(`${srv1.baseUrl}/api/models/config`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        selectionMode: 'manual',
        manualProvider: 'nvidia',
        manualModelId: 'nvidia:meta/llama-3.1-8b-instruct',
        cloudEnabled: true,
        requireSensitiveConsent: true,
        preferLocal: false,
      }),
    });
    assert.equal(cloudCfgRes.status, 200);

    // Voice turn triggering cloud consent challenge -> 409 + ephemeral challenge message
    const voiceCloudPrompt = 'Analisa a minha password SegredoM2CloudVoice e lembra-te disto';
    const voiceConsentChallengeResp = await fetch(`${srv1.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: voiceCloudPrompt, source: 'voice' }),
    });
    assert.equal(voiceConsentChallengeResp.status, 403);
    const challengeJson = (await voiceConsentChallengeResp.json()) as {
      code: string;
      consentChallenge?: { consentToken: string };
      message?: { source?: string; ephemeral?: boolean };
    };
    assert.equal(challengeJson.code, 'CONSENT_REQUIRED');
    assert.ok(challengeJson.consentChallenge?.consentToken);
    assert.equal(challengeJson.message?.source, 'voice');
    assert.equal(challengeJson.message?.ephemeral, true);

    // Re-send preserving source: 'voice' + consentToken -> succeeds, remains ephemeral, blocks memory extraction
    const voiceConsentedResp = await fetch(`${srv1.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        text: voiceCloudPrompt,
        source: 'voice',
        consentToken: challengeJson.consentChallenge.consentToken,
      }),
    });
    assert.equal(voiceConsentedResp.status, 200);
    const voiceConsentedJson = (await voiceConsentedResp.json()) as {
      message?: {
        source?: string;
        ephemeral?: boolean;
        text?: string;
        toolActions?: Array<{ name: string; status: string }>;
      };
    };
    assert.equal(voiceConsentedJson.message?.source, 'voice');
    assert.equal(voiceConsentedJson.message?.ephemeral, true);
    assert.match(voiceConsentedJson.message?.text ?? '', /CloudAck:/);
    assert.equal(
      voiceConsentedJson.message?.toolActions?.find((a) => a.name === 'memory_extract')?.status,
      'blocked'
    );

    // Desktop cloud-consent turn MUST persist to disk as usual
    const desktopCloudPrompt = 'Analisa a minha password DesktopCloudPersistidoM2';
    const desktopChallengeResp = await fetch(`${srv1.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ text: desktopCloudPrompt, source: 'desktop' }),
    });
    assert.equal(desktopChallengeResp.status, 403);
    const desktopChallengeJson = (await desktopChallengeResp.json()) as {
      consentChallenge: { consentToken: string };
    };
    const desktopConsentedResp = await fetch(`${srv1.baseUrl}/api/chat`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        text: desktopCloudPrompt,
        source: 'desktop',
        consentToken: desktopChallengeJson.consentChallenge.consentToken,
      }),
    });
    assert.equal(desktopConsentedResp.status, 200);

    // Create backup and inspect disk store, backup, memory graph, and audit logs for zero leakage
    const backupResp = await fetch(`${srv1.baseUrl}/api/backup`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(backupResp.status, 200);
    const backupInfo = (await backupResp.json()) as { filename: string };

    const diskStoreRaw = fs.readFileSync(path.join(dataDir, 'openjarvis-store.json'), 'utf8');
    const backupRaw = fs.readFileSync(path.join(dataDir, 'backups', backupInfo.filename), 'utf8');
    const graphResp = await fetch(`${srv1.baseUrl}/api/memory/graph`, { headers: authHeaders });
    const graphRaw = await graphResp.text();
    const auditResp = await fetch(`${srv1.baseUrl}/api/audit`, { headers: authHeaders });
    const auditRaw = await auditResp.text();

    for (const secretMarker of ['SegredoM1Nivel2', 'SegredoM1Nivel3', 'SegredoM2CloudVoice']) {
      assert.equal(diskStoreRaw.includes(secretMarker), false, `${secretMarker} leaked into openjarvis-store.json`);
      assert.equal(backupRaw.includes(secretMarker), false, `${secretMarker} leaked into backup`);
      assert.equal(graphRaw.includes(secretMarker), false, `${secretMarker} leaked into SQLite knowledge graph`);
      assert.equal(auditRaw.includes(secretMarker), false, `${secretMarker} leaked into audit log`);
    }
    assert.equal(diskStoreRaw.includes('DesktopPersistidoM1'), true);
    assert.equal(backupRaw.includes('DesktopPersistidoM1'), true);
    assert.equal(diskStoreRaw.includes('DesktopCloudPersistidoM2'), true);

    // Restart server on same dataDir -> ephemeral approval IDs cannot survive or execute
    await srv1.stop(false);
    srv2 = await startVoiceHttpTestServer(dataDir);

    const loginResp = await fetch(`${srv2.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-jarvis-token-response': 'bearer' },
      body: JSON.stringify({ passphrase }),
    });
    assert.equal(loginResp.status, 200);
    const { sessionToken: sessionToken2 } = (await loginResp.json()) as { sessionToken: string };
    const authHeaders2 = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken2}`,
    };

    const stateAfterRestartResp = await fetch(`${srv2.baseUrl}/api/state`, { headers: authHeaders2 });
    const stateAfterRestart = (await stateAfterRestartResp.json()) as {
      approvals: Array<{ id: string; preview: string }>;
      messages: Array<{ text: string }>;
    };
    assert.equal(stateAfterRestart.approvals.some((a) => a.id === l2Json.approval.id), false);
    assert.equal(stateAfterRestart.approvals.some((a) => a.id === l3Json.approval.id), false);
    assert.equal(stateAfterRestart.approvals.some((a) => a.id === desktopApprovalJson.approval.id), true);
    assert.equal(stateAfterRestart.messages.some((m) => m.text.includes('SegredoM2CloudVoice')), false);
    assert.equal(stateAfterRestart.messages.some((m) => m.text.includes('DesktopCloudPersistidoM2')), true);

    // Old ephemeral approval IDs must return 404 after restart
    for (const oldApprovalId of [l2Json.approval.id, l3Json.approval.id]) {
      const oldDecide: Response = await fetch(`${srv2.baseUrl}/api/approvals/${oldApprovalId}/decide`, {
        method: 'POST',
        headers: authHeaders2,
        body: JSON.stringify({ decision: 'approved' }),
      });
      assert.equal(oldDecide.status, 404);
    }
  } finally {
    if (srv2) await srv2.stop(true);
    else await srv1.stop(true);
    mockNvidia.closeAllConnections?.();
    await new Promise<void>((resolve) => mockNvidia.close(() => resolve()));
  }
});

test('VoiceService: Piper Tugão .onnx.json defaults, safe CLI capability flags, PT-PT text normalization, and non-PT isolation', async () => {
  const tmp = makeTempDir('jarvis-voice-tugao-');
  const modelsDir = path.join(tmp, 'models');
  const cacheDir = path.join(tmp, 'cache');
  const tugaoDir = path.join(modelsDir, 'voice', 'tts', 'piper-pt-pt-tugao-medium');
  const albaDir = path.join(modelsDir, 'voice', 'tts', 'piper-en-gb-alba-medium');
  fs.mkdirSync(tugaoDir, { recursive: true });
  fs.mkdirSync(albaDir, { recursive: true });

  const tugaoOnnx = path.join(tugaoDir, 'pt_PT-tugao-medium.onnx');
  fs.writeFileSync(tugaoOnnx, Buffer.from('onnx'));
  fs.writeFileSync(
    `${tugaoOnnx}.json`,
    JSON.stringify({
      audio: { sample_rate: 22050 },
      espeak: { voice: 'pt-pt' },
      inference: { noise_scale: 0.62, length_scale: 1.0, noise_w: 0.78 },
    })
  );

  const albaOnnx = path.join(albaDir, 'en_GB-alba-medium.onnx');
  fs.writeFileSync(albaOnnx, Buffer.from('onnx'));
  fs.writeFileSync(`${albaOnnx}.json`, JSON.stringify({ inference: { noise_scale: 0.667, noise_w: 0.8 } }));

  const modelDefaults = readPiperModelInferenceDefaults(tugaoOnnx);
  assert.equal(modelDefaults.fromJson, true);
  assert.equal(modelDefaults.noiseScale, 0.62);
  assert.equal(modelDefaults.noiseWidth, 0.78);
  assert.equal(modelDefaults.sampleRate, 22050);
  assert.equal(modelDefaults.voiceCode, 'pt-pt');

  // buildPiperArgs emits ONLY capabilities actually present in real OHF-Voice 1.9.3 C++ --help
  const gplCaps = detectPiperCapabilities(PIPER_GPL_HELP);
  assert.equal(gplCaps.modelFlag, '--model');
  assert.equal(gplCaps.outputFileFlag, '--output_file');
  assert.equal(gplCaps.lengthScaleFlag, '--length_scale');
  assert.equal(gplCaps.noiseScaleFlag, '--noise_scale');
  assert.equal(gplCaps.noiseWidthFlag, '--noise_w');
  assert.equal(gplCaps.speakerFlag, '--speaker');
  assert.equal(gplCaps.espeakDataFlag, '--espeak_data');
  assert.equal(gplCaps.sentenceSilenceFlag, null);
  assert.equal(gplCaps.volumeFlag, null);

  const gplArgsNoVol = buildPiperArgs('piper1-gpl', tugaoOnnx, '/out.wav', 1 / 1.15, {
    capabilities: gplCaps,
    noiseScale: 0.62,
    noiseWidth: 0.78,
    sentenceSilence: 0.25,
    speakerId: 0,
    espeakDataDir: 'C:\\piper\\bin\\espeak-ng-data',
    volume: 0.5,
    applyVolumeFlag: true,
  });
  assert.deepEqual(gplArgsNoVol, [
    '--model',
    tugaoOnnx,
    '--output_file',
    '/out.wav',
    '--length_scale',
    '0.87',
    '--noise_scale',
    '0.62',
    '--noise_w',
    '0.78',
    '--speaker',
    '0',
    '--espeak_data',
    'C:\\piper\\bin\\espeak-ng-data',
  ]);
  assert.equal(gplArgsNoVol.includes('--sentence-silence'), false);
  assert.equal(gplArgsNoVol.includes('--sentence_silence'), false);
  assert.equal(gplArgsNoVol.includes('--noise-w-scale'), false);
  assert.equal(gplArgsNoVol.includes('--volume'), false);

  const minimalArgs = buildPiperArgs('rhasspy-cpp', tugaoOnnx, '/out.wav', 1 / 1.15, {
    capabilities: detectPiperCapabilities('piper --model M --output_file O --length_scale 1'),
    noiseScale: 0.5,
    noiseWidth: 0.5,
    sentenceSilence: 0.4,
    espeakDataDir: '/espeak-ng-data',
  });
  assert.equal(minimalArgs.includes('--noise_scale'), false);
  assert.equal(minimalArgs.includes('--noise_w'), false);
  assert.equal(minimalArgs.includes('--sentence_silence'), false);
  assert.equal(minimalArgs.includes('--espeak_data'), false);

  const validWav = makeValidWhisperWav(0.2);
  let capturedArgs: string[] = [];
  let capturedStdin = '';
  let currentHelp = PIPER_GPL_HELP;

  const execRunner: ExecFileRunner = async (file, args, options) => {
    if (file === 'which' || file === 'where') {
      if (args[0] === 'piper') return { stdout: '/usr/local/bin/piper\n', stderr: '' };
      throw new Error('not found');
    }
    if (file.endsWith('piper')) {
      if (args.includes('--help')) return { stdout: currentHelp, stderr: '' };
      if (args.includes('--version')) return { stdout: 'piper_exe 1.9.3', stderr: '' };
      capturedArgs = args;
      capturedStdin = typeof options.stdin === 'string' ? options.stdin : options.stdin?.toString('utf8') ?? '';
      const outFlag = args.includes('--output-file') ? '--output-file' : '--output_file';
      const outIdx = args.indexOf(outFlag);
      if (outIdx !== -1) fs.writeFileSync(args[outIdx + 1], validWav);
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected ${file}`);
  };

  const mgr = new VoiceModelManager({ modelsDir, externalSearchDirs: [] });
  const service = new VoiceService({
    cacheDir,
    modelManager: mgr,
    platform: 'linux',
    env: makeIsolatedVoiceEnv(tmp),
    execRunner,
  });

  try {
    const probes = await service.probeEngines({ forceRefresh: true });
    const piperProbe = probes.find((p) => p.id === 'piper')!;
    assert.equal(piperProbe.variant, 'piper1-gpl');
    assert.equal(piperProbe.capabilities?.noiseWidthFlag, '--noise_w');
    assert.equal(piperProbe.capabilities?.sentenceSilenceFlag, null);
    assert.equal(piperProbe.capabilities?.espeakDataFlag, '--espeak_data');
    assert.equal(service.getPiperRecommendedDefaults('piper-pt-pt-tugao-medium').noiseScale, 0.62);

    // 1. PT-PT synthesis normalizes benchmark text and uses .onnx.json defaults + real 1.9.3 underscore flags
    const ptRes = await service.synthesizeSpeech({
      requestId: 'tts-tugao-norm',
      text: 'Hoje são 29 de dezembro de 2026, são 09:30, temperatura 18,5 °C.',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.15,
      pitch: 1.0,
      sentenceSilence: 0.2,
    });
    assert.equal(ptRes.ok, true);
    assert.match(capturedStdin, /vinte e nove de dezembro de dois mil e vinte e seis/);
    assert.match(capturedStdin, /nove horas e trinta minutos/);
    assert.match(capturedStdin, /dezoito vírgula cinco graus Celsius/);
    assert.ok(capturedArgs.includes('--output_file'));
    assert.ok(capturedArgs.includes('--length_scale') && capturedArgs.includes('0.87'));
    assert.ok(capturedArgs.includes('--noise_scale') && capturedArgs.includes('0.62'));
    assert.ok(capturedArgs.includes('--noise_w') && capturedArgs.includes('0.78'));
    assert.equal(capturedArgs.includes('--sentence-silence'), false);
    assert.equal(capturedArgs.includes('--sentence_silence'), false);
    assert.equal(capturedArgs.includes('--noise-w-scale'), false);
    assert.equal(capturedArgs.includes('--volume'), false);

    // 2. en-GB synthesis must NOT apply PT-PT text normalization
    const enRes = await service.synthesizeSpeech({
      requestId: 'tts-alba-en',
      text: 'Temperature is 18.5 degrees at 09:30.',
      engineId: 'piper',
      modelId: 'piper-en-gb-alba-medium',
      language: 'en-GB',
      rate: 1.15,
      pitch: 1.0,
    });
    assert.equal(enRes.ok, true);
    assert.equal(capturedStdin, 'Temperature is 18.5 degrees at 09:30.\n');

    // 3. rhasspy/piper variant without --volume or --sentence_silence sends ONLY supported flags
    currentHelp = `
usage: piper [options]
  --model FILE
  --output_file FILE
  --length_scale VALUE
  --noise_scale VALUE
  --noise_w VALUE
`;
    await service.probeEngines({ forceRefresh: true });
    const cppRes = await service.synthesizeSpeech({
      requestId: 'tts-tugao-cpp',
      text: 'Teste 50%.',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.15,
      pitch: 1.0,
      noiseScale: 0.55,
      noiseWidth: 0.9,
      sentenceSilence: 0.35,
    });
    assert.equal(cppRes.ok, true);
    assert.equal(capturedStdin, 'Teste cinquenta por cento.\n');
    assert.ok(capturedArgs.includes('--noise_scale') && capturedArgs.includes('0.55'));
    assert.ok(capturedArgs.includes('--noise_w') && capturedArgs.includes('0.9'));
    assert.equal(capturedArgs.includes('--sentence_silence'), false);
    assert.equal(capturedArgs.includes('--volume'), false);

    // 4. Validation accepts/rejects new Piper tuning & volume fields cleanly
    assert.equal(
      validateVoiceSettingsPatch({
        rate: 1.15,
        ttsVolume: 0.9,
        piperNoiseScale: 0.667,
        piperNoiseWidth: 0.8,
        piperSentenceSilence: 0.2,
      }).ok,
      true
    );
    assert.equal(validateVoiceSettingsPatch({ ttsVolume: 1.5 }).ok, false);
    assert.equal(validateVoiceSettingsPatch({ piperNoiseScale: 0.02 }).ok, false);
    assert.equal(validateVoiceSettingsPatch({ piperSentenceSilence: 4 }).ok, false);
  } finally {
    await service.shutdown();
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function makeFakePeExecutable(arch: 'x64' | 'x86' | 'arm64' | 'invalid'): Buffer {
  if (arch === 'invalid') {
    return Buffer.from('not-a-valid-pe-executable-header-0123456789');
  }
  const buf = Buffer.alloc(0x100);
  // DOS MZ header
  buf.writeUInt16LE(0x5a4d, 0);
  // e_lfanew pointing to PE signature at 0x80
  buf.writeUInt32LE(0x80, 0x3c);
  // PE\0\0 signature
  buf.writeUInt32LE(0x00004550, 0x80);
  // COFF Machine field
  const machine = arch === 'x64' ? 0x8664 : arch === 'x86' ? 0x014c : 0xaa64;
  buf.writeUInt16LE(machine, 0x84);
  return buf;
}

function writeCompletePiperDir(
  dir: string,
  exeName: string,
  arch: 'x64' | 'x86' | 'arm64' | 'invalid' = 'x64',
  opts: {
    onnxRuntime?: boolean;
    providersSharedDll?: boolean;
    piperDll?: boolean;
    espeakDll?: boolean;
    dllArch?: 'x64' | 'x86' | 'arm64' | 'invalid';
    espeakData?: 'full' | 'empty' | 'missing';
    cmakeLayout?: boolean;
  } = {}
): string {
  const isOhfExe = exeName.toLowerCase() === 'piper_exe.exe';
  const {
    onnxRuntime = true,
    providersSharedDll = isOhfExe,
    piperDll = isOhfExe,
    espeakDll = !isOhfExe,
    dllArch = arch === 'invalid' ? 'x64' : arch,
    espeakData = 'full',
    cmakeLayout = false,
  } = opts;
  const binDir = cmakeLayout ? path.join(dir, 'bin') : dir;
  const libDir = cmakeLayout ? path.join(dir, 'lib') : dir;
  const dataDir = cmakeLayout ? path.join(dir, 'share', 'espeak-ng-data') : path.join(dir, 'espeak-ng-data');

  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(libDir, { recursive: true });

  const exePath = path.join(binDir, exeName);
  fs.writeFileSync(exePath, makeFakePeExecutable(arch));

  const dllBytes = makeFakePeExecutable(dllArch);
  if (onnxRuntime) fs.writeFileSync(path.join(libDir, 'onnxruntime.dll'), dllBytes);
  if (providersSharedDll) fs.writeFileSync(path.join(libDir, 'onnxruntime_providers_shared.dll'), dllBytes);
  if (piperDll) fs.writeFileSync(path.join(libDir, 'piper.dll'), dllBytes);
  if (espeakDll) fs.writeFileSync(path.join(libDir, 'espeak-ng.dll'), dllBytes);
  if (espeakData === 'full') {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'pt_dict'), Buffer.from('dict'));
  } else if (espeakData === 'empty') {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  return exePath;
}

function seedTugaoAndAlbaModels(modelsDir: string): void {
  const tugaoDir = path.join(modelsDir, 'voice', 'tts', 'piper-pt-pt-tugao-medium');
  const albaDir = path.join(modelsDir, 'voice', 'tts', 'piper-en-gb-alba-medium');
  fs.mkdirSync(tugaoDir, { recursive: true });
  fs.mkdirSync(albaDir, { recursive: true });
  fs.writeFileSync(path.join(tugaoDir, 'pt_PT-tugao-medium.onnx'), Buffer.from('onnx'));
  fs.writeFileSync(
    path.join(tugaoDir, 'pt_PT-tugao-medium.onnx.json'),
    JSON.stringify({ audio: { sample_rate: 22050 }, espeak: { voice: 'pt-pt' }, inference: { noise_scale: 0.667, noise_w: 0.8 } })
  );
  fs.writeFileSync(path.join(albaDir, 'en_GB-alba-medium.onnx'), Buffer.from('onnx'));
  fs.writeFileSync(path.join(albaDir, 'en_GB-alba-medium.onnx.json'), JSON.stringify({ inference: { noise_scale: 0.667, noise_w: 0.8 } }));
}

test('VoiceService: Piper 1.9.3 C++ executable discovery, ranking, legacy fallback, and -V/--help version fallback', async () => {
  const tmp = makeTempDir('jarvis-piper-193-');
  const modelsDir = path.join(tmp, 'models');
  const cacheDir = path.join(tmp, 'cache');
  seedTugaoAndAlbaModels(modelsDir);

  const dirBad = path.join(tmp, 'bad-bin');
  const dirLegacy = path.join(tmp, 'legacy-bin');
  const dirTts = path.join(tmp, 'tts-bin');
  const dir193 = path.join(tmp, 'libpiper-193');

  const badExe = writeCompletePiperDir(dirBad, 'piper.exe', 'x64');
  const legacyExe = writeCompletePiperDir(dirLegacy, 'piper.exe', 'x64');
  const ttsExe = writeCompletePiperDir(dirTts, 'piper-tts.exe', 'x64', { piperDll: true, espeakDll: false });
  // Real OHF-Voice/piper1-gpl 1.9.3 layout: bin/piper_exe.exe + piper.dll + onnxruntime.dll + onnxruntime_providers_shared.dll + espeak-ng-data/ (NO espeak-ng.dll, NO piper_phonemize.dll)
  const libpiperExe = writeCompletePiperDir(dir193, 'piper_exe.exe', 'x64', {
    piperDll: true,
    onnxRuntime: true,
    providersSharedDll: true,
    espeakDll: false,
    espeakData: 'full',
  });

  const PIPER_193_HELP = `OHF-Voice/piper1-gpl libpiper 1.9.3\n${PIPER_GPL_HELP}`;
  const validWav = makeValidWhisperWav(0.2);

  // Case 1: Skip bogus piper.exe and prefer piper_exe.exe 1.9.3 over legacy piper.exe 1.2.0
  const execRanking: ExecFileRunner = async (file, args, options) => {
    if (file === 'where' || file === 'which') {
      if (args[0] === 'piper') return { stdout: `${badExe}\r\n${legacyExe}\r\n`, stderr: '' };
      if (args[0] === 'piper-tts') return { stdout: `${ttsExe}\r\n`, stderr: '' };
      if (args[0] === 'piper_exe') return { stdout: `${libpiperExe}\r\n`, stderr: '' };
      throw new Error('not found');
    }
    if (file === badExe) {
      if (args.includes('--help')) return { stdout: 'some unrelated tool --help', stderr: '' };
      throw new Error('unsupported');
    }
    if (file === legacyExe) {
      if (args.includes('--help')) return { stdout: PIPER_RHASSPY_HELP, stderr: '' };
      if (args.includes('--version')) return { stdout: 'piper 1.2.0', stderr: '' };
      const idx = args.indexOf('--output_file');
      if (idx !== -1) fs.writeFileSync(args[idx + 1], validWav);
      return { stdout: '', stderr: '' };
    }
    if (file === ttsExe) {
      if (args.includes('--help')) return { stdout: PIPER_193_HELP.replace('1.9.3', '1.4.2'), stderr: '' };
      if (args.includes('--version')) return { stdout: 'piper-tts 1.4.2', stderr: '' };
      return { stdout: '', stderr: '' };
    }
    if (file === libpiperExe) {
      if (args.includes('--help')) return { stdout: PIPER_193_HELP, stderr: '' };
      if (args.includes('--version')) return { stdout: 'libpiper version: 1.9.3 (onnxruntime 1.20.1)', stderr: '' };
      assert.ok((options.stdin ?? '').toString().length > 0);
      assert.equal(args.includes('--sentence-silence'), false);
      assert.equal(args.includes('--noise-w-scale'), false);
      assert.equal(args.includes('--volume'), false);
      assert.ok(args.includes('--output_file'));
      assert.ok(args.includes('--length_scale'));
      assert.ok(args.includes('--espeak_data'));
      const idx = args.indexOf('--output_file');
      if (idx !== -1) fs.writeFileSync(args[idx + 1], validWav);
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected ${file}`);
  };

  const mgr = new VoiceModelManager({ modelsDir, externalSearchDirs: [] });
  const service = new VoiceService({
    cacheDir,
    modelManager: mgr,
    platform: 'win32',
    targetArch: 'x64',
    piperSearchDirs: [dirBad, dirLegacy, dirTts, dir193],
    execRunner: execRanking,
  });

  try {
    const probes = await service.probeEngines({ forceRefresh: true });
    const piperProbe = probes.find((p) => p.id === 'piper')!;
    assert.equal(piperProbe.status, 'ready');
    assert.equal(piperProbe.executablePath, libpiperExe);
    assert.equal(piperProbe.executableName, 'piper_exe.exe');
    assert.equal(piperProbe.variant, 'piper1-gpl');
    assert.equal(piperProbe.version, '1.9.3');
    assert.equal(piperProbe.meetsPiper15, true);
    assert.equal(piperProbe.architecture, 'x64');
    assert.equal(piperProbe.dependencies?.ok, true);

    // Tugão succeeds on 1.9.3
    const tugaoRes = await service.synthesizeSpeech({
      requestId: 'tts-193-tugao',
      text: 'Olá no Piper 1.9.3.',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.15,
      pitch: 1.0,
    });
    assert.equal(tugaoRes.ok, true);

    // Case 2: Legacy 1.2.0 only -> fallback still works for Alba, blocks Tugão
    const legacyOnlyService = new VoiceService({
      cacheDir,
      modelManager: mgr,
      platform: 'win32',
      targetArch: 'x64',
      piperSearchDirs: [dirLegacy],
      execRunner: async (file, args) => {
        if (file === 'where') {
          if (args[0] === 'piper') return { stdout: `${legacyExe}\r\n`, stderr: '' };
          throw new Error('not found');
        }
        if (file === legacyExe) {
          if (args.includes('--help')) return { stdout: PIPER_RHASSPY_HELP, stderr: '' };
          if (args.includes('--version')) return { stdout: 'piper 1.2.0', stderr: '' };
          const idx = args.indexOf('--output_file');
          if (idx !== -1) fs.writeFileSync(args[idx + 1], validWav);
          return { stdout: '', stderr: '' };
        }
        throw new Error(`unexpected ${file}`);
      },
    });
    try {
      const legacyAlba = await legacyOnlyService.synthesizeSpeech({
        requestId: 'tts-legacy-alba',
        text: 'Hello Alba.',
        engineId: 'piper',
        modelId: 'piper-en-gb-alba-medium',
        language: 'en-GB',
        rate: 1.0,
        pitch: 1.0,
      });
      assert.equal(legacyAlba.ok, true);

      const legacyTugao = await legacyOnlyService.synthesizeSpeech({
        requestId: 'tts-legacy-tugao',
        text: 'Olá Tugão.',
        engineId: 'piper',
        modelId: 'piper-pt-pt-tugao-medium',
        language: 'pt-PT',
        rate: 1.0,
        pitch: 1.0,
      });
      assert.equal(legacyTugao.ok, false);
      assert.equal(legacyTugao.errorCode, 'incompatible_binary');
    } finally {
      await legacyOnlyService.shutdown();
    }

    // Case 3: -V fallback when --version fails, and --help header fallback when both fail
    let failVersionMode: 'dash-v' | 'help-header' = 'dash-v';
    const fallbackVerService = new VoiceService({
      cacheDir,
      modelManager: mgr,
      platform: 'win32',
      targetArch: 'x64',
      piperSearchDirs: [dir193],
      execRunner: async (file, args) => {
        if (file === 'where') {
          if (args[0] === 'piper_exe') return { stdout: `${libpiperExe}\r\n`, stderr: '' };
          throw new Error('not found');
        }
        if (file === libpiperExe) {
          if (args.includes('--help')) return { stdout: PIPER_193_HELP, stderr: '' };
          if (args.includes('--version')) throw new Error('unknown flag --version');
          if (args.includes('-V')) {
            if (failVersionMode === 'dash-v') return { stdout: 'piper_exe 1.9.3', stderr: '' };
            throw new Error('unknown flag -V');
          }
        }
        throw new Error(`unexpected ${file}`);
      },
    });
    try {
      const pDashV = (await fallbackVerService.probeEngines({ forceRefresh: true })).find((p) => p.id === 'piper')!;
      assert.equal(pDashV.version, '1.9.3');
      assert.equal(pDashV.meetsPiper15, true);

      failVersionMode = 'help-header';
      const pHelp = (await fallbackVerService.probeEngines({ forceRefresh: true })).find((p) => p.id === 'piper')!;
      assert.equal(pHelp.version, '1.9.3');
      assert.equal(pHelp.meetsPiper15, true);
    } finally {
      await fallbackVerService.shutdown();
    }

    // Case 4: software-detection recognizes piper-tts.exe and piper_exe.exe
    const swCaps = await detectVoiceCapabilities({
      platform: 'win32',
      execRunner: async (file, args) => {
        if (file === 'where') {
          if (args[0] === 'piper_exe') return { stdout: `${libpiperExe}\r\n`, stderr: '' };
          throw new Error('not found');
        }
        if (file === libpiperExe && args.includes('--help')) {
          return { stdout: PIPER_193_HELP, stderr: '' };
        }
        throw new Error('not found');
      },
    });
    assert.equal(swCaps.osTtsEngines.find((e) => e.id === 'piper')?.available, true);
  } finally {
    await service.shutdown();
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VoiceService: Piper C++ PE/DLL/espeak-ng-data security checks, CMake layout, spaces/non-ASCII cwd/PATH, and cancel/error cleanup', async () => {
  const tmp = makeTempDir('jarvis-piper-sec-');
  const modelsDir = path.join(tmp, 'models');
  const cacheDir = path.join(tmp, 'cache');
  seedTugaoAndAlbaModels(modelsDir);

  const mgr = new VoiceModelManager({ modelsDir, externalSearchDirs: [] });

  try {
    // 1. Direct PE architecture inspection
    const x64Exe = writeCompletePiperDir(path.join(tmp, 'arch-x64'), 'piper_exe.exe', 'x64');
    const x86Exe = writeCompletePiperDir(path.join(tmp, 'arch-x86'), 'piper_exe.exe', 'x86');
    const arm64Exe = writeCompletePiperDir(path.join(tmp, 'arch-arm64'), 'piper_exe.exe', 'arm64');
    const corruptExe = writeCompletePiperDir(path.join(tmp, 'arch-bad'), 'piper_exe.exe', 'invalid');
    assert.equal(inspectPeArchitecture(x64Exe), 'x64');
    assert.equal(inspectPeArchitecture(x86Exe), 'x86');
    assert.equal(inspectPeArchitecture(arm64Exe), 'arm64');
    assert.equal(inspectPeArchitecture(corruptExe), 'unknown');

    // 2. Real OHF-Voice 1.9.3 bin/ layout WITHOUT espeak-ng.dll and WITHOUT piper_phonemize.dll MUST PASS
    const realOhfBinExe = writeCompletePiperDir(path.join(tmp, 'real-ohf-bin'), 'piper_exe.exe', 'x64', {
      piperDll: true,
      onnxRuntime: true,
      providersSharedDll: true,
      espeakDll: false,
      espeakData: 'full',
    });
    const realOhfDeps = inspectPiperRuntimeDependencies(realOhfBinExe, { platform: 'win32', targetArch: 'x64' });
    assert.equal(realOhfDeps.ok, true);
    assert.equal(realOhfDeps.layout, 'ohf-libpiper');
    assert.ok(realOhfDeps.piperDll);
    assert.ok(realOhfDeps.onnxRuntimeDll);
    assert.ok(realOhfDeps.onnxRuntimeProvidersSharedDll);
    assert.equal(realOhfDeps.espeakNgDll, null);
    assert.equal(realOhfDeps.piperPhonemizeDll, null);
    assert.ok(realOhfDeps.espeakNgDataDir);

    // 3. Reject missing piper.dll (for OHF-Voice), missing onnxruntime.dll, missing espeak-ng.dll (for legacy piper.exe),
    //    missing/empty espeak-ng-data, symlink exe/dll, corrupt PE exe/dll, and wrong arch exe/dll
    const noPiperDllExe = writeCompletePiperDir(path.join(tmp, 'no-piper-dll'), 'piper_exe.exe', 'x64', {
      piperDll: false,
      onnxRuntime: true,
      espeakDll: false,
    });
    const noOnnxExe = writeCompletePiperDir(path.join(tmp, 'no-onnx'), 'piper_exe.exe', 'x64', { onnxRuntime: false });
    const legacyNoEspeakDllExe = writeCompletePiperDir(path.join(tmp, 'legacy-no-espeak-dll'), 'piper.exe', 'x64', {
      piperDll: false,
      onnxRuntime: true,
      espeakDll: false,
    });
    const noEspeakDataExe = writeCompletePiperDir(path.join(tmp, 'no-espeak-data'), 'piper_exe.exe', 'x64', { espeakData: 'missing' });
    const emptyEspeakDataExe = writeCompletePiperDir(path.join(tmp, 'empty-espeak-data'), 'piper_exe.exe', 'x64', { espeakData: 'empty' });
    const wrongArchDllExe = writeCompletePiperDir(path.join(tmp, 'wrong-arch-dll'), 'piper_exe.exe', 'x64', { dllArch: 'x86' });
    const corruptDllExe = writeCompletePiperDir(path.join(tmp, 'corrupt-dll'), 'piper_exe.exe', 'x64', { dllArch: 'invalid' });
    const symlinkDir = path.join(tmp, 'symlink-dir');
    fs.mkdirSync(symlinkDir, { recursive: true });
    const symlinkExe = path.join(symlinkDir, 'piper_exe.exe');
    fs.symlinkSync(x64Exe, symlinkExe);

    const symlinkDllDir = path.join(tmp, 'symlink-dll-dir');
    const symlinkDllExe = writeCompletePiperDir(symlinkDllDir, 'piper_exe.exe', 'x64', { piperDll: false });
    fs.symlinkSync(path.join(path.dirname(x64Exe), 'piper.dll'), path.join(symlinkDllDir, 'piper.dll'));

    const corruptProviderDir = path.join(tmp, 'corrupt-provider-dir');
    const corruptProviderExe = writeCompletePiperDir(corruptProviderDir, 'piper_exe.exe', 'x64', { providersSharedDll: false });
    fs.writeFileSync(path.join(corruptProviderDir, 'onnxruntime_providers_shared.dll'), Buffer.from('corrupt-not-pe'));

    assert.equal(inspectPiperRuntimeDependencies(noPiperDllExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.match(inspectPiperRuntimeDependencies(noPiperDllExe, { platform: 'win32', targetArch: 'x64' }).missing.join(','), /piper\.dll/);
    assert.equal(inspectPiperRuntimeDependencies(noOnnxExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.match(inspectPiperRuntimeDependencies(noOnnxExe, { platform: 'win32', targetArch: 'x64' }).missing.join(','), /onnxruntime\.dll/);
    assert.equal(inspectPiperRuntimeDependencies(legacyNoEspeakDllExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.match(inspectPiperRuntimeDependencies(legacyNoEspeakDllExe, { platform: 'win32', targetArch: 'x64' }).missing.join(','), /espeak-ng\.dll/);
    assert.equal(inspectPiperRuntimeDependencies(noEspeakDataExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.equal(inspectPiperRuntimeDependencies(emptyEspeakDataExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.equal(inspectPiperRuntimeDependencies(x86Exe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.equal(inspectPiperRuntimeDependencies(corruptExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.equal(inspectPiperRuntimeDependencies(wrongArchDllExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.match(inspectPiperRuntimeDependencies(wrongArchDllExe, { platform: 'win32', targetArch: 'x64' }).missing.join(','), /x86/);
    assert.equal(inspectPiperRuntimeDependencies(corruptDllExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.equal(inspectPiperRuntimeDependencies(symlinkExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.equal(inspectPiperRuntimeDependencies(symlinkDllExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.match(inspectPiperRuntimeDependencies(symlinkDllExe, { platform: 'win32', targetArch: 'x64' }).missing.join(','), /symlink/);
    assert.equal(inspectPiperRuntimeDependencies(corruptProviderExe, { platform: 'win32', targetArch: 'x64' }).ok, false);
    assert.match(
      inspectPiperRuntimeDependencies(corruptProviderExe, { platform: 'win32', targetArch: 'x64' }).missing.join(','),
      /onnxruntime_providers_shared\.dll/
    );

    // Ensure rejected binaries are NEVER spawned by VoiceService
    const isolatedEnv = makeIsolatedVoiceEnv(tmp);
    const spawnedPaths: string[] = [];
    const rejectService = new VoiceService({
      cacheDir,
      modelManager: mgr,
      platform: 'win32',
      targetArch: 'x64',
      env: isolatedEnv,
      piperSearchDirs: [],
      execRunner: async (file, args) => {
        if (file === 'where') {
          if (args[0] === 'piper_exe') {
            return {
              stdout:
                [
                  noPiperDllExe,
                  noOnnxExe,
                  emptyEspeakDataExe,
                  x86Exe,
                  corruptExe,
                  wrongArchDllExe,
                  corruptDllExe,
                  symlinkExe,
                  symlinkDllExe,
                  corruptProviderExe,
                ].join('\r\n') + '\r\n',
              stderr: '',
            };
          }
          throw new Error('not found');
        }
        spawnedPaths.push(file);
        throw new Error('MUST NOT EXECUTE');
      },
    });
    try {
      const probes = await rejectService.probeEngines({ forceRefresh: true });
      const piperProbe = probes.find((p) => p.id === 'piper')!;
      assert.equal(piperProbe.status, 'incompatible');
      assert.equal(piperProbe.compatible, false);
      assert.equal(piperProbe.dependencies?.ok, false);
      assert.deepEqual(spawnedPaths, []);
    } finally {
      await rejectService.shutdown();
    }

    // 4. CMake install layout (bin/piper_exe.exe + lib/*.dll + share/espeak-ng-data) with spaces & non-ASCII, WITHOUT espeak-ng.dll
    const installRoot = path.join(tmp, 'Dir com Espaços e João Tugão');
    const cmakeExe = writeCompletePiperDir(installRoot, 'piper_exe.exe', 'x64', {
      cmakeLayout: true,
      piperDll: true,
      onnxRuntime: true,
      providersSharedDll: true,
      espeakDll: false,
    });
    const cmakeDeps = inspectPiperRuntimeDependencies(cmakeExe, { platform: 'win32', targetArch: 'x64' });
    assert.equal(cmakeDeps.ok, true);
    assert.equal(cmakeDeps.layout, 'ohf-libpiper');
    assert.ok(cmakeDeps.piperDll?.includes(path.join(installRoot, 'lib')));
    assert.ok(cmakeDeps.onnxRuntimeDll?.includes(path.join(installRoot, 'lib')));
    assert.equal(cmakeDeps.espeakNgDll, null);
    assert.ok(cmakeDeps.espeakNgDataDir?.includes(path.join(installRoot, 'share', 'espeak-ng-data')));

    const validWav = makeValidWhisperWav(0.2);
    let capturedCwd: string | undefined;
    let capturedPathEnv = '';
    let capturedArgs: string[] = [];
    let capturedStdin = '';
    let synthMode: 'ok' | 'error' | 'abort' = 'ok';

    const cmakeService = new VoiceService({
      cacheDir,
      modelManager: mgr,
      platform: 'win32',
      targetArch: 'x64',
      env: isolatedEnv,
      piperSearchDirs: [path.dirname(cmakeExe)],
      execRunner: async (file, args, options) => {
        if (file === 'where') {
          if (args[0] === 'piper_exe') return { stdout: `${cmakeExe}\r\n`, stderr: '' };
          throw new Error('not found');
        }
        if (file === cmakeExe) {
          if (args.includes('--help')) {
            return { stdout: PIPER_GPL_HELP, stderr: '' };
          }
          if (args.includes('--version')) return { stdout: 'piper_exe 1.9.3', stderr: '' };
          capturedCwd = options.cwd;
          capturedPathEnv = String(options.env?.Path ?? options.env?.PATH ?? '');
          capturedArgs = args;
          capturedStdin = typeof options.stdin === 'string' ? options.stdin : options.stdin?.toString('utf8') ?? '';
          if (synthMode === 'error') {
            throw new Error('onnxruntime init failed');
          }
          if (synthMode === 'abort') {
            return await new Promise((_, reject) => {
              options.signal?.addEventListener('abort', () => reject(new Error('AbortError: cancelled')));
            });
          }
          const idx = args.indexOf('--output_file');
          if (idx !== -1) fs.writeFileSync(args[idx + 1], validWav);
          return { stdout: '', stderr: '' };
        }
        throw new Error(`unexpected ${file}`);
      },
    });

    try {
      const okRes = await cmakeService.synthesizeSpeech({
        requestId: 'tts-cmake-ok',
        text: 'Atenção: 18,5% concluído.',
        engineId: 'piper',
        modelId: 'piper-pt-pt-tugao-medium',
        language: 'pt-PT',
        rate: 1.15,
        pitch: 1.0,
        noiseScale: 0.65,
        noiseWidth: 0.82,
        sentenceSilence: 0.25,
      });
      assert.equal(okRes.ok, true);
      assert.equal(capturedCwd, path.dirname(cmakeExe));
      assert.ok(capturedPathEnv.includes(path.join(installRoot, 'bin')));
      assert.ok(capturedPathEnv.includes(path.join(installRoot, 'lib')));
      assert.match(capturedStdin, /dezoito vírgula cinco por cento concluído/);
      assert.ok(capturedArgs.includes('--output_file'));
      assert.ok(capturedArgs.includes('--length_scale') && capturedArgs.includes('0.87'));
      assert.ok(capturedArgs.includes('--noise_scale') && capturedArgs.includes('0.65'));
      assert.ok(capturedArgs.includes('--noise_w') && capturedArgs.includes('0.82'));
      assert.ok(capturedArgs.includes('--espeak_data') && capturedArgs.includes(cmakeDeps.espeakNgDataDir!));
      assert.equal(capturedArgs.includes('--sentence-silence'), false);
      assert.equal(capturedArgs.includes('--sentence_silence'), false);
      assert.equal(capturedArgs.includes('--noise-w-scale'), false);
      assert.equal(capturedArgs.includes('--volume'), false);

      // Error leaves no leftover temp files
      synthMode = 'error';
      const errRes = await cmakeService.synthesizeSpeech({
        requestId: 'tts-cmake-err',
        text: 'Falha controlada.',
        engineId: 'piper',
        modelId: 'piper-pt-pt-tugao-medium',
        language: 'pt-PT',
        rate: 1.15,
        pitch: 1.0,
      });
      assert.equal(errRes.ok, false);

      // Abort via cancelTts leaves no leftover temp files
      synthMode = 'abort';
      const abortPromise = cmakeService.synthesizeSpeech({
        requestId: 'tts-cmake-abort',
        text: 'Cancelamento controlado.',
        engineId: 'piper',
        modelId: 'piper-pt-pt-tugao-medium',
        language: 'pt-PT',
        rate: 1.15,
        pitch: 1.0,
      });
      await new Promise((r) => setTimeout(r, 25));
      const cancelledCount = cmakeService.cancelTts('tts-cmake-abort');
      assert.equal(cancelledCount, 1);
      const abortRes = await abortPromise;
      assert.equal(abortRes.ok, false);
      assert.equal(abortRes.errorCode, 'cancelled');

      const voiceTmpDir = path.join(cacheDir, 'voice-tmp');
      if (fs.existsSync(voiceTmpDir)) {
        assert.deepEqual(fs.readdirSync(voiceTmpDir), []);
      }
    } finally {
      await cmakeService.shutdown();
    }
  } finally {
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VoiceModelManager: dynamic catalog refresh, Range resume (206/200), optional MODEL_CARD 404, corrupt ONNX rejection, atomic install, and delete-in-use 409', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voice-lib-'));
  const validOnnx = Buffer.alloc(256, 0x08);
  validOnnx[0] = 0x08;
  validOnnx[1] = 0x07;
  const validJson = Buffer.from(
    JSON.stringify({
      audio: { sample_rate: 22050, quality: 'medium' },
      phoneme_type: 'espeak',
      espeak: { voice: 'pt-pt' },
      num_speakers: 2,
      speaker_id_map: { s0: 0, s1: 1 },
      phoneme_id_map: { a: [1] },
    })
  );

  try {
    // 1. Dynamic catalog refresh (manual) + offline persistence reload
    const registryPayload = {
      'pt_BR-faber-medium': {
        key: 'pt_BR-faber-medium',
        name: 'faber',
        language: { code: 'pt_BR', family: 'pt', region: 'BR', name_native: 'Português (BR)' },
        quality: 'medium',
        num_speakers: 1,
        speaker_id_map: {},
        files: {
          'pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx': { size_bytes: validOnnx.length },
          'pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx.json': { size_bytes: validJson.length },
          'pt/pt_BR/faber/medium/MODEL_CARD': { size_bytes: 120 },
        },
      },
    };
    const mgr1 = new VoiceModelManager({
      modelsDir: tmp,
      externalSearchDirs: [],
      diskSpaceCheck: () => 5 * 1024 ** 3,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith('voices.json')) {
          return new Response(JSON.stringify(registryPayload), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
    });
    const ref = await mgr1.refreshOfficialCatalog();
    assert.equal(ref.ok, true);
    assert.equal(ref.addedCount, 1);
    assert.ok(mgr1.getModelEntry('piper-pt_br-faber-medium'));

    // Reload from disk cache without network
    const mgrReload = new VoiceModelManager({
      modelsDir: tmp,
      externalSearchDirs: [],
      diskSpaceCheck: () => 5 * 1024 ** 3,
      fetchImpl: async () => {
        throw new Error('must not auto-fetch on startup');
      },
    });
    assert.equal(mgrReload.getCatalogMeta().fromCache, true);
    assert.ok(mgrReload.getModelEntry('piper-pt_br-faber-medium'));

    // 2. Corrupt ONNX (MZ executable) is rejected and does not commit JSON either
    const mgrCorrupt = new VoiceModelManager({
      modelsDir: path.join(tmp, 'corrupt'),
      externalSearchDirs: [],
      diskSpaceCheck: () => 5 * 1024 ** 3,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith('.onnx.json')) return new Response(validJson, { status: 200 });
        const mz = Buffer.alloc(128);
        mz[0] = 0x4d;
        mz[1] = 0x5a;
        return new Response(mz, { status: 200 });
      },
    });
    const badStart = mgrCorrupt.startDownload('piper-en-gb-alba-medium');
    assert.equal(badStart.ok, true);
    if (badStart.ok && badStart.donePromise) {
      const done = await badStart.donePromise;
      assert.equal(done.status, 'failed');
      assert.match(done.error ?? '', /MZ\/PE/i);
    }
    assert.equal(mgrCorrupt.resolveInstalledModel('piper-en-gb-alba-medium').installed, false);

    // 3. Resumable download (Range -> 206) + optional MODEL_CARD 404 tolerated
    let seenRangeHeader: string | null = null;
    const resumeDir = path.join(tmp, 'resume');
    const partialTarget = path.join(resumeDir, 'voice', 'tts', 'piper-pt-pt-tugao-medium');
    fs.mkdirSync(partialTarget, { recursive: true });
    const half = validOnnx.subarray(0, 128);
    fs.writeFileSync(path.join(partialTarget, 'pt_PT-tugao-medium.onnx.downloading'), half);

    const mgrResume = new VoiceModelManager({
      modelsDir: resumeDir,
      externalSearchDirs: [],
      diskSpaceCheck: () => 5 * 1024 ** 3,
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.endsWith('MODEL_CARD')) return new Response('missing', { status: 404 });
        if (u.endsWith('.onnx.json')) return new Response(validJson, { status: 200 });
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        seenRangeHeader = hdrs.Range ?? null;
        if (seenRangeHeader === 'bytes=128-') {
          return new Response(validOnnx.subarray(128), {
            status: 206,
            headers: { 'content-range': `bytes 128-${validOnnx.length - 1}/${validOnnx.length}` },
          });
        }
        return new Response(validOnnx, { status: 200 });
      },
    });
    const resStart = mgrResume.startDownload('piper-pt-pt-tugao-medium', { resume: true });
    assert.equal(resStart.ok, true);
    if (resStart.ok && resStart.donePromise) {
      const done = await resStart.donePromise;
      assert.equal(done.status, 'completed');
    }
    assert.equal(seenRangeHeader, 'bytes=128-');
    assert.equal(mgrResume.resolveInstalledModel('piper-pt-pt-tugao-medium').installed, true);
    const details = mgrResume.getModelDetails('piper-pt-pt-tugao-medium');
    assert.equal(details?.onnxValid, true);
    assert.equal(details?.jsonValid, true);
    assert.equal(details?.metadata?.numSpeakers, 2);

    // 4. Delete in use returns 409 with affectedAgents until confirmAgentsInUse=true
    const blocked = mgrResume.deleteModel('piper-pt-pt-tugao-medium', true, {
      affectedAgents: [{ id: 'agent-dev', name: 'T.A.D.A.S.H.I.' }],
      confirmAgentsInUse: false,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.affectedAgents?.length, 1);

    const allowed = mgrResume.deleteModel('piper-pt-pt-tugao-medium', true, {
      affectedAgents: [{ id: 'agent-dev', name: 'T.A.D.A.S.H.I.' }],
      confirmAgentsInUse: true,
    });
    assert.equal(allowed.ok, true);

    await mgr1.shutdown();
    await mgrReload.shutdown();
    await mgrCorrupt.shutdown();
    await mgrResume.shutdown();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VoiceService: concurrent synthesis of 2 agents sharing exact same Piper model stays strictly isolated (zero cross-agent contamination)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voice-conc-'));
  const modelsDir = path.join(tmp, 'models');
  const cacheDir = path.join(tmp, 'cache');
  const tugaoDir = path.join(modelsDir, 'voice', 'tts', 'piper-pt-pt-tugao-medium');
  fs.mkdirSync(tugaoDir, { recursive: true });
  const onnx = Buffer.alloc(128, 0x08);
  onnx[0] = 0x08;
  onnx[1] = 0x07;
  fs.writeFileSync(path.join(tugaoDir, 'pt_PT-tugao-medium.onnx'), onnx);
  fs.writeFileSync(
    path.join(tugaoDir, 'pt_PT-tugao-medium.onnx.json'),
    JSON.stringify({
      audio: { sample_rate: 22050 },
      num_speakers: 3,
      speaker_id_map: { s0: 0, s1: 1, s2: 2 },
      phoneme_id_map: { a: [1] },
      inference: { noise_scale: 0.667, noise_w: 0.8 },
    })
  );

  // Build valid 22050 Hz sine wave WAV for mock Piper executable output
  const sampleCount = Math.round(22050 * 0.15);
  const pcmData = Buffer.alloc(sampleCount * 2);
  for (let i = 0; i < sampleCount; i += 1) {
    pcmData.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / 22050) * 14000), i * 2);
  }
  const wavHeader = Buffer.alloc(44);
  wavHeader.write('RIFF', 0);
  wavHeader.writeUInt32LE(36 + pcmData.length, 4);
  wavHeader.write('WAVE', 8);
  wavHeader.write('fmt ', 12);
  wavHeader.writeUInt32LE(16, 16);
  wavHeader.writeUInt16LE(1, 20);
  wavHeader.writeUInt16LE(1, 22);
  wavHeader.writeUInt32LE(22050, 24);
  wavHeader.writeUInt32LE(22050 * 2, 28);
  wavHeader.writeUInt16LE(2, 32);
  wavHeader.writeUInt16LE(16, 34);
  wavHeader.write('data', 36);
  wavHeader.writeUInt32LE(pcmData.length, 40);
  const synthWav = Buffer.concat([wavHeader, pcmData]);

  const invocations: Array<{ args: string[]; stdin: string }> = [];
  const mgr = new VoiceModelManager({ modelsDir, externalSearchDirs: [] });
  const service = new VoiceService({
    cacheDir,
    modelManager: mgr,
    platform: 'linux',
    execRunner: async (file, args, options) => {
      if (file === 'which') {
        if (args[0] === 'piper') return { stdout: '/usr/local/bin/piper\n', stderr: '' };
        throw new Error('not found');
      }
      if (args.includes('--help')) {
        return {
          stdout: PIPER_GPL_HELP,
          stderr: '',
        };
      }
      if (args.includes('--version')) {
        return { stdout: '1.9.3\n', stderr: '' };
      }
      invocations.push({ args: [...args], stdin: String(options.stdin ?? '') });
      await new Promise((r) => setTimeout(r, args.includes('1') ? 35 : 10));
      const outIdx = args.indexOf('--output_file');
      if (outIdx !== -1 && args[outIdx + 1]) {
        fs.writeFileSync(args[outIdx + 1], synthWav);
      }
      return { stdout: '', stderr: '' };
    },
  });

  try {
    const [resA, resB] = await Promise.all([
      service.synthesizeSpeech({
        requestId: 'conc-agent-a',
        agentId: 'agent-dev',
        profileId: 'preset-grave',
        text: 'Mensagem do agente A.',
        engineId: 'piper',
        modelId: 'piper-pt-pt-tugao-medium',
        language: 'pt-PT',
        rate: 0.9,
        pitch: 1.0,
        speakerId: 1,
        audioProcessing: { enabled: true, effectPreset: 'subtle_warm', pitchSemitones: -4, lowGainDb: 3, highGainDb: -1, roboticAmount: 0, volume: 1, normalizePeak: true },
      }),
      service.synthesizeSpeech({
        requestId: 'conc-agent-b',
        agentId: 'agent-research',
        profileId: 'preset-rapido',
        text: 'Mensagem do agente B.',
        engineId: 'piper',
        modelId: 'piper-pt-pt-tugao-medium',
        language: 'pt-PT',
        rate: 1.4,
        pitch: 1.0,
        speakerId: 2,
        audioProcessing: { enabled: false, effectPreset: 'none', pitchSemitones: 0, lowGainDb: 0, highGainDb: 0, roboticAmount: 0, volume: 1, normalizePeak: true },
      }),
    ]);

    assert.equal(resA.ok, true);
    assert.equal(resB.ok, true);
    assert.equal(resA.agentId, 'agent-dev');
    assert.equal(resB.agentId, 'agent-research');
    assert.equal(resA.speakerId, 1);
    assert.equal(resB.speakerId, 2);
    assert.equal(resA.dspApplied, true);
    assert.equal(resB.dspApplied, undefined);
    assert.notEqual(Buffer.compare(resA.audioBuffer!, resB.audioBuffer!), 0);

    const invA = invocations.find((i) => i.stdin.includes('agente A'));
    const invB = invocations.find((i) => i.stdin.includes('agente B'));
    assert.ok(invA && invB);
    assert.equal(invA.args[invA.args.indexOf('--speaker') + 1], '1');
    assert.equal(invB.args[invB.args.indexOf('--speaker') + 1], '2');
    assert.equal(invA.args[invA.args.indexOf('--length_scale') + 1], '1.11');
    assert.equal(invB.args[invB.args.indexOf('--length_scale') + 1], '0.71');
    assert.equal(invA.args.includes('--sentence-silence'), false);
    assert.equal(invA.args.includes('--noise-w-scale'), false);
    assert.equal(invA.args.includes('--volume'), false);

    // Out-of-range speaker ID rejected cleanly
    const badSpk = await service.synthesizeSpeech({
      requestId: 'conc-bad-spk',
      text: 'Teste speaker inválido.',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      language: 'pt-PT',
      rate: 1.0,
      pitch: 1.0,
      speakerId: 9,
    });
    assert.equal(badSpk.ok, false);
    assert.equal(badSpk.errorCode, 'invalid_speaker');
  } finally {
    await service.shutdown();
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Voice HTTP integration: library auth, 9 presets, custom profile CRUD, shared-model agents, restart persistence, and safe agent deletion', async () => {
  const passphrase = 'VoiceLibraryStrongPassphrase!123';
  const srv1 = await startVoiceHttpTestServer();
  let srv2: Awaited<ReturnType<typeof startVoiceHttpTestServer>> | null = null;
  const dataDir = srv1.dataDir;

  try {
    // 1. Unauthenticated requests blocked with 401
    for (const p of ['/api/voice/library', '/api/voice/profiles', '/api/voice/agents']) {
      const r = await fetch(`${srv1.baseUrl}${p}`);
      assert.equal(r.status, 401, `expected 401 on ${p}`);
    }

    const setupResp = await fetch(`${srv1.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-jarvis-token-response': 'bearer' },
      body: JSON.stringify({ passphrase }),
    });
    assert.equal(setupResp.status, 201);
    const { sessionToken } = (await setupResp.json()) as { sessionToken: string };
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessionToken}`,
    };

    // 2. Library endpoint returns curated Piper entries including pt_PT-tugao-medium
    const libResp = await fetch(`${srv1.baseUrl}/api/voice/library?kind=tts`, { headers: authHeaders });
    assert.equal(libResp.status, 200);
    const lib = (await libResp.json()) as { ok: boolean; models: Array<{ id: string }> };
    assert.equal(lib.ok, true);
    assert.ok(lib.models.some((m) => m.id === 'piper-pt-pt-tugao-medium'));

    // 3. Profiles list returns 19 built-in presets; built-ins cannot be modified or deleted
    const profResp = await fetch(`${srv1.baseUrl}/api/voice/profiles`, { headers: authHeaders });
    assert.equal(profResp.status, 200);
    const profData = (await profResp.json()) as { profiles: Array<{ id: string; isBuiltin: boolean }> };
    assert.equal(profData.profiles.filter((p) => p.isBuiltin).length, 19);

    const editBuiltin = await fetch(`${srv1.baseUrl}/api/voice/profiles/preset-grave`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Hacked' }),
    });
    assert.equal(editBuiltin.status, 403);

    const delBuiltin = await fetch(`${srv1.baseUrl}/api/voice/profiles/preset-grave`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(delBuiltin.status, 403);

    // 4. Create custom profile & assign to 2 agents sharing exact same model
    const createProf = await fetch(`${srv1.baseUrl}/api/voice/profiles`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Narrador Calmo',
        rate: 0.95,
        volume: 0.9,
        noiseScale: 0.6,
        noiseWidth: 0.75,
        sentenceSilence: 0.35,
        audioProcessing: {
          enabled: true,
          effectPreset: 'subtle_warm',
          pitchSemitones: -2,
          lowGainDb: 2,
          highGainDb: -1,
          roboticAmount: 0,
          volume: 0.9,
          normalizePeak: true,
        },
      }),
    });
    assert.equal(createProf.status, 201);
    const { profile: customProf } = (await createProf.json()) as { profile: { id: string; name: string } };

    // Create a custom agent to verify safe deletion preserves shared models/profiles
    const createAgent = await fetch(`${srv1.baseUrl}/api/agents`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Narrador Auxiliar',
        role: 'Voice Test',
        description: 'Temporary custom agent for voice isolation test',
      }),
    });
    assert.equal(createAgent.status, 201);
    const customAgent = (await createAgent.json()) as { id: string };

    const assignDev = await fetch(`${srv1.baseUrl}/api/voice/agents/agent-dev`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        ttsEngine: 'piper',
        modelId: 'piper-pt-pt-tugao-medium',
        profileId: customProf.id,
      }),
    });
    assert.equal(assignDev.status, 200);

    const assignCustom = await fetch(`${srv1.baseUrl}/api/voice/agents/${customAgent.id}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        ttsEngine: 'piper',
        modelId: 'piper-pt-pt-tugao-medium',
        profileId: 'preset-rapido',
      }),
    });
    assert.equal(assignCustom.status, 200);

    // 5. Deleting profile in use returns 409 until confirmed
    const delBlocked = await fetch(`${srv1.baseUrl}/api/voice/profiles/${customProf.id}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(delBlocked.status, 409);

    // 6. Restart server and verify persistence
    await srv1.stop(false);
    srv2 = await startVoiceHttpTestServer(dataDir);
    const loginResp = await fetch(`${srv2.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-jarvis-token-response': 'bearer' },
      body: JSON.stringify({ passphrase }),
    });
    assert.equal(loginResp.status, 200);
    const { sessionToken: tok2 } = (await loginResp.json()) as { sessionToken: string };
    const authHeaders2 = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok2}` };

    const agentsVoiceResp = await fetch(`${srv2.baseUrl}/api/voice/agents`, { headers: authHeaders2 });
    assert.equal(agentsVoiceResp.status, 200);
    const agentsVoice = (await agentsVoiceResp.json()) as {
      configs: Record<string, { modelId?: string; profileId?: string }>;
      profiles: Array<{ id: string }>;
    };
    assert.equal(agentsVoice.configs['agent-dev']?.profileId, customProf.id);
    assert.equal(agentsVoice.configs[customAgent.id]?.profileId, 'preset-rapido');
    assert.ok(agentsVoice.profiles.some((p) => p.id === customProf.id));

    // 7. Deleting custom agent removes its voice config without touching agent-dev or shared profile
    const delAgent = await fetch(`${srv2.baseUrl}/api/agents/${customAgent.id}`, {
      method: 'DELETE',
      headers: authHeaders2,
    });
    assert.equal(delAgent.status, 200);
    const afterDel = (await (await fetch(`${srv2.baseUrl}/api/voice/agents`, { headers: authHeaders2 })).json()) as {
      configs: Record<string, { profileId?: string }>;
      profiles: Array<{ id: string }>;
    };
    assert.equal(afterDel.configs[customAgent.id], undefined);
    assert.equal(afterDel.configs['agent-dev']?.profileId, customProf.id);
    assert.ok(afterDel.profiles.some((p) => p.id === customProf.id));

    // 8. Confirmed delete of custom profile clears agent-dev reference cleanly
    const delConfirmed = await fetch(`${srv2.baseUrl}/api/voice/profiles/${customProf.id}`, {
      method: 'DELETE',
      headers: authHeaders2,
      body: JSON.stringify({ confirmAgentsInUse: true }),
    });
    assert.equal(delConfirmed.status, 200);

    // 9. Reset agent-dev voice back to global defaults
    const resetDev = await fetch(`${srv2.baseUrl}/api/voice/agents/agent-dev`, {
      method: 'DELETE',
      headers: authHeaders2,
    });
    assert.equal(resetDev.status, 200);
  } finally {
    if (srv2) await srv2.stop(true);
    else await srv1.stop(true);
  }
});

test('VoiceService: automatic discovery finds piper_exe.exe in USERPROFILE/LOCALAPPDATA/custom bin, skips invalid/symlinks, deduplicates PATH, and keeps legacy fallback priority', async () => {
  // 1. Exact predictable Windows directories from USERPROFILE and LOCALAPPDATA (non-recursive, no relative paths)
  const winDirs = getKnownPiperInstallDirs('win32', {
    USERPROFILE: 'C:\\Users\\david',
    LOCALAPPDATA: 'C:\\Users\\david\\AppData\\Local',
  });
  assert.ok(winDirs.includes('C:\\Users\\david\\piper-1.9.3-install\\bin'));
  assert.ok(winDirs.includes('C:\\Users\\david\\piper\\bin'));
  assert.ok(winDirs.includes('C:\\Users\\david\\AppData\\Local\\Programs\\piper-1.9.3-install\\bin'));
  assert.ok(winDirs.includes('C:\\Users\\david\\AppData\\Local\\Programs\\piper1-gpl\\bin'));
  assert.ok(winDirs.includes('C:\\Users\\david\\AppData\\Local\\Programs\\libpiper\\bin'));
  assert.deepEqual(getKnownPiperInstallDirs('linux', { USERPROFILE: '/home/david' }), []);
  assert.deepEqual(getKnownPiperInstallDirs('win32', { USERPROFILE: 'relative/path', LOCALAPPDATA: './bad' }), []);

  const tmp = makeTempDir('jarvis-piper-discover-');
  const modelsDir = path.join(tmp, 'models');
  const cacheDir = path.join(tmp, 'cache');
  seedTugaoAndAlbaModels(modelsDir);

  const mgr = new VoiceModelManager({ modelsDir, externalSearchDirs: [] });

  try {
    // 2. Discovers valid piper_exe.exe inside %USERPROFILE%\piper-1.9.3-install\bin automatically (NOT on PATH, empty piperSearchDirs)
    const fakeUserProfile = path.join(tmp, 'userprofile');
    const fakeLocalAppData = path.join(tmp, 'localappdata');
    const userInstallBin = path.join(fakeUserProfile, 'piper-1.9.3-install', 'bin');
    const userPiperExe = writeCompletePiperDir(userInstallBin, 'piper_exe.exe', 'x64', {
      piperDll: true,
      onnxRuntime: true,
      providersSharedDll: true,
      espeakDll: false,
      espeakData: 'full',
    });

    // Also place a corrupt executable in %USERPROFILE%\piper\bin to ensure invalid binaries are ignored
    const corruptUserBin = path.join(fakeUserProfile, 'piper', 'bin');
    const corruptUserExe = writeCompletePiperDir(corruptUserBin, 'piper_exe.exe', 'invalid', {
      piperDll: true,
      onnxRuntime: true,
      espeakDll: false,
    });

    let helpCallsForUserExe = 0;
    const spawnedPaths: string[] = [];
    const envDiscoverSvc = new VoiceService({
      cacheDir,
      modelManager: mgr,
      platform: 'win32',
      targetArch: 'x64',
      env: { USERPROFILE: fakeUserProfile, LOCALAPPDATA: fakeLocalAppData },
      piperSearchDirs: [],
      execRunner: async (file, args) => {
        if (file === 'where') throw new Error('not on PATH');
        spawnedPaths.push(file);
        if (file === userPiperExe) {
          if (args.includes('--help')) {
            helpCallsForUserExe += 1;
            return { stdout: `OHF-Voice/piper1-gpl libpiper 1.9.3\n${PIPER_GPL_HELP}`, stderr: '' };
          }
          if (args.includes('--version')) return { stdout: 'piper_exe 1.9.3', stderr: '' };
        }
        throw new Error(`unexpected ${file}`);
      },
    });
    try {
      const probe = (await envDiscoverSvc.probeEngines({ forceRefresh: true })).find((p) => p.id === 'piper')!;
      assert.equal(probe.status, 'ready');
      assert.equal(probe.executablePath, userPiperExe);
      assert.equal(probe.variant, 'piper1-gpl');
      assert.equal(probe.version, '1.9.3');
      assert.equal(probe.dependencies?.ok, true);
      assert.equal(spawnedPaths.includes(corruptUserExe), false);
      assert.equal(helpCallsForUserExe, 1);
    } finally {
      await envDiscoverSvc.shutdown();
    }

    // 3. Discovers piper_exe.exe inside %LOCALAPPDATA%\Programs\piper-1.9.3-install\bin
    const localInstallBin = path.join(fakeLocalAppData, 'Programs', 'piper-1.9.3-install', 'bin');
    const localPiperExe = writeCompletePiperDir(localInstallBin, 'piper_exe.exe', 'x64', {
      piperDll: true,
      onnxRuntime: true,
      providersSharedDll: true,
      espeakDll: false,
    });
    const localOnlySvc = new VoiceService({
      cacheDir,
      modelManager: mgr,
      platform: 'win32',
      targetArch: 'x64',
      env: { USERPROFILE: path.join(tmp, 'empty-profile'), LOCALAPPDATA: fakeLocalAppData },
      piperSearchDirs: [],
      execRunner: async (file, args) => {
        if (file === 'where') throw new Error('not on PATH');
        if (file === localPiperExe) {
          if (args.includes('--help')) return { stdout: PIPER_GPL_HELP, stderr: '' };
          if (args.includes('--version')) return { stdout: 'piper_exe 1.9.3', stderr: '' };
        }
        throw new Error(`unexpected ${file}`);
      },
    });
    try {
      const probe = (await localOnlySvc.probeEngines({ forceRefresh: true })).find((p) => p.id === 'piper')!;
      assert.equal(probe.status, 'ready');
      assert.equal(probe.executablePath, localPiperExe);
      assert.equal(probe.variant, 'piper1-gpl');
    } finally {
      await localOnlySvc.shutdown();
    }

    // 4. Custom install root in piperSearchDirs finds bin/piper_exe.exe and deduplicates against PATH
    const customRoot = path.join(tmp, 'custom-root-install');
    const customExe = writeCompletePiperDir(customRoot, 'piper_exe.exe', 'x64', {
      cmakeLayout: true,
      piperDll: true,
      onnxRuntime: true,
      providersSharedDll: true,
      espeakDll: false,
    });
    // Also place a symlinked bin directory to verify directory symlinks are skipped
    const symRoot = path.join(tmp, 'sym-root');
    fs.mkdirSync(symRoot, { recursive: true });
    fs.symlinkSync(path.join(customRoot, 'bin'), path.join(symRoot, 'bin'));

    let dedupHelpCalls = 0;
    const customDedupSvc = new VoiceService({
      cacheDir,
      modelManager: mgr,
      platform: 'win32',
      targetArch: 'x64',
      env: { USERPROFILE: path.join(tmp, 'none-u'), LOCALAPPDATA: path.join(tmp, 'none-l') },
      piperSearchDirs: [customRoot, path.join(customRoot, 'bin'), symRoot],
      execRunner: async (file, args) => {
        if (file === 'where') {
          if (args[0] === 'piper_exe') {
            // Return same executable with mixed slashes / different casing as PATH entry
            return { stdout: `${customExe.replace(/\\/g, '/')}\r\n`, stderr: '' };
          }
          throw new Error('not found');
        }
        if (file === customExe || file === customExe.replace(/\\/g, '/')) {
          if (args.includes('--help')) {
            dedupHelpCalls += 1;
            return { stdout: PIPER_GPL_HELP, stderr: '' };
          }
          if (args.includes('--version')) return { stdout: 'piper_exe 1.9.3', stderr: '' };
        }
        throw new Error(`unexpected ${file}`);
      },
    });
    try {
      const probe = (await customDedupSvc.probeEngines({ forceRefresh: true })).find((p) => p.id === 'piper')!;
      assert.equal(probe.status, 'ready');
      assert.equal(probe.variant, 'piper1-gpl');
      assert.equal(probe.version, '1.9.3');
      // Probed strictly ONCE despite appearing in PATH + customRoot + customRoot/bin + symlinked bin
      assert.equal(dedupHelpCalls, 1);
    } finally {
      await customDedupSvc.shutdown();
    }
  } finally {
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function makeFloat32Wav(
  interleavedSamples: Float32Array,
  sampleRate = 22_050,
  channels = 1,
  options: { includeFactChunk?: boolean; extendedFmtSize?: boolean } = {}
): Buffer {
  const dataBytes = interleavedSamples.length * 4;
  const fmtSize = options.extendedFmtSize ? 18 : 16;
  const factSize = options.includeFactChunk ? 12 : 0; // 'fact' (4) + size (4) + dwSampleLength (4)
  const totalBytes = 12 + (8 + fmtSize) + factSize + (8 + dataBytes);
  const buf = Buffer.alloc(totalBytes);
  let pos = 0;

  buf.write('RIFF', pos, 'ascii'); pos += 4;
  buf.writeUInt32LE(totalBytes - 8, pos); pos += 4;
  buf.write('WAVE', pos, 'ascii'); pos += 4;

  buf.write('fmt ', pos, 'ascii'); pos += 4;
  buf.writeUInt32LE(fmtSize, pos); pos += 4;
  buf.writeUInt16LE(3, pos); pos += 2; // WAVE_FORMAT_IEEE_FLOAT
  buf.writeUInt16LE(channels, pos); pos += 2;
  buf.writeUInt32LE(sampleRate, pos); pos += 4;
  buf.writeUInt32LE(sampleRate * channels * 4, pos); pos += 4; // byteRate
  buf.writeUInt16LE(channels * 4, pos); pos += 2; // blockAlign
  buf.writeUInt16LE(32, pos); pos += 2; // bitsPerSample
  if (options.extendedFmtSize) {
    buf.writeUInt16LE(0, pos); pos += 2; // cbSize = 0
  }

  if (options.includeFactChunk) {
    buf.write('fact', pos, 'ascii'); pos += 4;
    buf.writeUInt32LE(4, pos); pos += 4;
    buf.writeUInt32LE(Math.floor(interleavedSamples.length / channels), pos); pos += 4;
  }

  buf.write('data', pos, 'ascii'); pos += 4;
  buf.writeUInt32LE(dataBytes, pos); pos += 4;

  for (let i = 0; i < interleavedSamples.length; i += 1) {
    buf.writeFloatLE(interleavedSamples[i], pos);
    pos += 4;
  }
  return buf;
}

test('WAV normalization: PCM16 passthrough, IEEE Float32 conversion (with fact/ext fmt), clipping, NaN/Inf, multi-channel, sample rates, and malformed rejection', () => {
  // 1. Valid PCM 16-bit WAV -> zero-copy passthrough (converted: false, identical reference)
  const pcm16Samples = new Float32Array(2205);
  for (let i = 0; i < pcm16Samples.length; i += 1) {
    pcm16Samples[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / 22_050);
  }
  const pcm16Wav = encodePcm16Wav(pcm16Samples, 22_050);
  const pcm16Res = normalizeWavToPcm16(pcm16Wav);
  assert.equal(pcm16Res.ok, true);
  if (pcm16Res.ok) {
    assert.equal(pcm16Res.converted, false);
    assert.equal(pcm16Res.wavBytes, pcm16Wav);
    assert.equal(pcm16Res.sourceFormat, 1);
    assert.equal(pcm16Res.sourceBitsPerSample, 16);
    assert.equal(pcm16Res.header.audioFormat, 1);
    assert.equal(pcm16Res.header.sampleRate, 22_050);
    assert.equal(pcm16Res.header.channels, 1);
    assert.ok(Math.abs(pcm16Res.header.durationSeconds - 0.1) < 1e-6);
  }

  // 2. IEEE Float32 WAV (with extended fmt size 18 and fact chunk) -> converted to PCM 16-bit
  const floatMono = new Float32Array([0.0, 0.5, -0.5, 1.0, -1.0, 0.25, -0.25, 0.0]);
  const floatWav = makeFloat32Wav(floatMono, 22_050, 1, { includeFactChunk: true, extendedFmtSize: true });
  // Ensure strict PCM/Whisper validators STILL reject Float32 (no silent weakening)
  assert.equal(parsePcmWavHeader(floatWav).ok, false);
  assert.equal(validateWhisperWavBuffer(floatWav).ok, false);

  const floatRes = normalizeWavToPcm16(floatWav);
  assert.equal(floatRes.ok, true);
  if (floatRes.ok) {
    assert.equal(floatRes.converted, true);
    assert.equal(floatRes.sourceFormat, 3);
    assert.equal(floatRes.sourceBitsPerSample, 32);
    assert.equal(floatRes.clippedSamples, 0);
    assert.equal(floatRes.sanitizedNonFiniteSamples, 0);
    const outHeader = parsePcmWavHeader(floatRes.wavBytes);
    assert.equal(outHeader.ok, true);
    if (outHeader.ok) {
      assert.equal(outHeader.header.audioFormat, 1);
      assert.equal(outHeader.header.bitsPerSample, 16);
      assert.equal(outHeader.header.channels, 1);
      assert.equal(outHeader.header.sampleRate, 22_050);
      assert.equal(outHeader.header.dataBytes, floatMono.length * 2);
      assert.ok(Math.abs(outHeader.header.durationSeconds - floatMono.length / 22_050) < 1e-9);
    }
    const outView = new DataView(floatRes.wavBytes.buffer, floatRes.wavBytes.byteOffset, floatRes.wavBytes.byteLength);
    assert.equal(outView.getInt16(44 + 0 * 2, true), 0);
    assert.equal(outView.getInt16(44 + 1 * 2, true), Math.round(0.5 * 32767));
    assert.equal(outView.getInt16(44 + 2 * 2, true), Math.round(-0.5 * 32768));
    assert.equal(outView.getInt16(44 + 3 * 2, true), 32767);
    assert.equal(outView.getInt16(44 + 4 * 2, true), -32768);
  }

  // 3. Float32 out-of-range clipping and NaN / ±Infinity sanitization
  assert.equal(convertFloat32ToInt16(1.75), 32767);
  assert.equal(convertFloat32ToInt16(-2.5), -32768);
  assert.equal(convertFloat32ToInt16(Number.NaN), 0);
  assert.equal(convertFloat32ToInt16(Number.POSITIVE_INFINITY), 0);
  assert.equal(convertFloat32ToInt16(Number.NEGATIVE_INFINITY), 0);

  const extremeSamples = new Float32Array([1.5, -1.5, 1.0001, -1.0001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.0]);
  const extremeRes = normalizeWavToPcm16(makeFloat32Wav(extremeSamples, 24_000, 1));
  assert.equal(extremeRes.ok, true);
  if (extremeRes.ok) {
    assert.equal(extremeRes.clippedSamples, 4);
    assert.equal(extremeRes.sanitizedNonFiniteSamples, 3);
    const v = new DataView(extremeRes.wavBytes.buffer, extremeRes.wavBytes.byteOffset, extremeRes.wavBytes.byteLength);
    assert.equal(v.getInt16(44 + 0 * 2, true), 32767);
    assert.equal(v.getInt16(44 + 1 * 2, true), -32768);
    assert.equal(v.getInt16(44 + 2 * 2, true), 32767);
    assert.equal(v.getInt16(44 + 3 * 2, true), -32768);
    assert.equal(v.getInt16(44 + 4 * 2, true), 0);
    assert.equal(v.getInt16(44 + 5 * 2, true), 0);
    assert.equal(v.getInt16(44 + 6 * 2, true), 0);
    assert.equal(v.getInt16(44 + 7 * 2, true), 0);
  }

  // 4. Multi-channel interleaved WAV (stereo 2ch & 4ch) preserves channels, order, and duration
  const stereo = new Float32Array([0.5, -0.5, 1.0, -1.0, -0.25, 0.25]);
  const stereoRes = normalizeWavToPcm16(makeFloat32Wav(stereo, 48_000, 2));
  assert.equal(stereoRes.ok, true);
  if (stereoRes.ok) {
    assert.equal(stereoRes.header.channels, 2);
    assert.equal(stereoRes.header.sampleRate, 48_000);
    assert.equal(stereoRes.header.blockAlign, 4);
    assert.equal(stereoRes.header.byteRate, 48_000 * 4);
    assert.equal(stereoRes.header.dataBytes, 12);
    assert.ok(Math.abs(stereoRes.header.durationSeconds - 3 / 48_000) < 1e-9);
    const v = new DataView(stereoRes.wavBytes.buffer, stereoRes.wavBytes.byteOffset, stereoRes.wavBytes.byteLength);
    assert.equal(v.getInt16(44, true), Math.round(0.5 * 32767)); // L0
    assert.equal(v.getInt16(46, true), Math.round(-0.5 * 32768)); // R0
    assert.equal(v.getInt16(48, true), 32767); // L1
    assert.equal(v.getInt16(50, true), -32768); // R1
  }

  const quad = new Float32Array([0.1, 0.2, 0.3, 0.4, -0.1, -0.2, -0.3, -0.4]);
  const quadRes = normalizeWavToPcm16(makeFloat32Wav(quad, 44_100, 4));
  assert.equal(quadRes.ok, true);
  if (quadRes.ok) {
    assert.equal(quadRes.header.channels, 4);
    assert.equal(quadRes.header.blockAlign, 8);
    assert.ok(Math.abs(quadRes.header.durationSeconds - 2 / 44_100) < 1e-9);
  }

  // 5. Different sample rates preserved accurately
  for (const rate of [16_000, 22_050, 24_000, 44_100, 48_000]) {
    const frames = Math.round(rate * 0.05);
    const samples = new Float32Array(frames).fill(0.25);
    const res = normalizeWavToPcm16(makeFloat32Wav(samples, rate, 1));
    assert.equal(res.ok, true, `sampleRate=${rate} should succeed`);
    if (res.ok) {
      assert.equal(res.header.sampleRate, rate);
      assert.ok(Math.abs(res.header.durationSeconds - frames / rate) < 1e-9);
    }
  }

  // 6. Malformed, truncated, misaligned, and unsupported WAVs rejected clearly
  assert.equal(normalizeWavToPcm16(new Uint8Array(0)).ok, false);
  assert.equal(normalizeWavToPcm16(new Uint8Array(20)).ok, false);
  assert.equal(normalizeWavToPcm16(Buffer.from('NOT_A_RIFF_FILE_AT_ALL_012345678901234567890123456')).ok, false);

  // Truncated data chunk (declares more bytes than present)
  const truncatedFloat = makeFloat32Wav(new Float32Array([0.1, 0.2, 0.3, 0.4]), 22_050, 1);
  truncatedFloat.writeUInt32LE(64, 40); // declare 64 bytes, only 16 bytes remain
  const truncRes = normalizeWavToPcm16(truncatedFloat);
  assert.equal(truncRes.ok, false);
  assert.equal(truncRes.errorCode, 'invalid_audio');
  assert.match(truncRes.error, /truncado/i);

  // Misaligned partial Float32 sample frame (6 bytes instead of multiple of 4)
  const misaligned = Buffer.alloc(44 + 6);
  misaligned.write('RIFF', 0, 'ascii');
  misaligned.writeUInt32LE(36 + 6, 4);
  misaligned.write('WAVEfmt ', 8, 'ascii');
  misaligned.writeUInt32LE(16, 16);
  misaligned.writeUInt16LE(3, 20);
  misaligned.writeUInt16LE(1, 22);
  misaligned.writeUInt32LE(22_050, 24);
  misaligned.writeUInt32LE(22_050 * 4, 28);
  misaligned.writeUInt16LE(4, 32);
  misaligned.writeUInt16LE(32, 34);
  misaligned.write('data', 36, 'ascii');
  misaligned.writeUInt32LE(6, 40);
  assert.equal(normalizeWavToPcm16(misaligned).ok, false);

  // Inconsistent blockAlign
  const badAlign = makeFloat32Wav(new Float32Array([0.1, 0.2]), 22_050, 1);
  badAlign.writeUInt16LE(2, 32); // claims 2 instead of 4
  assert.equal(normalizeWavToPcm16(badAlign).ok, false);

  // Unsupported audioFormat=6 (A-law) and unsupported Float64 / PCM24
  const alaw = makeFloat32Wav(new Float32Array([0.1, 0.2]), 22_050, 1);
  alaw.writeUInt16LE(6, 20);
  const alawRes = normalizeWavToPcm16(alaw);
  assert.equal(alawRes.ok, false);
  assert.equal(alawRes.errorCode, 'unsupported_format');

  const float64 = makeFloat32Wav(new Float32Array([0.1, 0.2, 0.3, 0.4]), 22_050, 1);
  float64.writeUInt16LE(64, 34);
  float64.writeUInt16LE(8, 32);
  const float64Res = normalizeWavToPcm16(float64);
  assert.equal(float64Res.ok, false);
  assert.equal(float64Res.errorCode, 'unsupported_format');

  const pcm24 = Buffer.alloc(44 + 6);
  pcm24.write('RIFF', 0, 'ascii');
  pcm24.writeUInt32LE(36 + 6, 4);
  pcm24.write('WAVEfmt ', 8, 'ascii');
  pcm24.writeUInt32LE(16, 16);
  pcm24.writeUInt16LE(1, 20);
  pcm24.writeUInt16LE(1, 22);
  pcm24.writeUInt32LE(22_050, 24);
  pcm24.writeUInt32LE(22_050 * 3, 28);
  pcm24.writeUInt16LE(3, 32);
  pcm24.writeUInt16LE(24, 34);
  pcm24.write('data', 36, 'ascii');
  pcm24.writeUInt32LE(6, 40);
  const pcm24Res = normalizeWavToPcm16(pcm24);
  assert.equal(pcm24Res.ok, false);
  assert.equal(pcm24Res.errorCode, 'unsupported_format');
});

test('VoiceService: Piper C++ 1.9.3 (Float32 WAV) and legacy Piper (PCM16 WAV) both output strict PCM 16-bit and reject malformed WAVs without silent fallback', async () => {
  const tmp = makeTempDir('jarvis-piper-wav-');
  const modelsDir = path.join(tmp, 'models');
  const cacheDir = path.join(tmp, 'cache');
  const tugaoDir = path.join(modelsDir, 'voice', 'tts', 'piper-pt-pt-tugao-medium');
  fs.mkdirSync(tugaoDir, { recursive: true });
  fs.writeFileSync(path.join(tugaoDir, 'pt_PT-tugao-medium.onnx'), Buffer.from('onnx-mock'));
  fs.writeFileSync(
    path.join(tugaoDir, 'pt_PT-tugao-medium.onnx.json'),
    JSON.stringify({ audio: { sample_rate: 22050 }, inference: { noise_scale: 0.667, length_scale: 1.0, noise_w: 0.8 } })
  );
  const albaDir = path.join(modelsDir, 'voice', 'tts', 'piper-en-gb-alba-medium');
  fs.mkdirSync(albaDir, { recursive: true });
  fs.writeFileSync(path.join(albaDir, 'en_GB-alba-medium.onnx'), Buffer.from('onnx-alba-mock'));
  fs.writeFileSync(
    path.join(albaDir, 'en_GB-alba-medium.onnx.json'),
    JSON.stringify({ audio: { sample_rate: 22050 }, inference: { noise_scale: 0.667, length_scale: 1.0, noise_w: 0.8 } })
  );

  const mgr = new VoiceModelManager({ modelsDir, diskSpaceCheck: () => 5 * 1024 ** 3 });
  const env = makeIsolatedVoiceEnv(tmp);
  let activeHelp = PIPER_GPL_HELP;
  let activeVersion = 'piper_exe 1.9.3';
  let outputMode: 'float32' | 'pcm16' | 'corrupt' = 'float32';

  const makeSine = (frames: number, rate: number) => {
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i += 1) {
      out[i] = 0.45 * Math.sin((2 * Math.PI * 330 * i) / rate);
    }
    return out;
  };

  const service = new VoiceService({
    cacheDir,
    modelManager: mgr,
    env,
    execRunner: async (file, args) => {
      if (file === 'which' || file === 'where') {
        if (args[0] === 'piper') return { stdout: '/usr/local/bin/piper\n', stderr: '' };
        throw new Error('not found');
      }
      if (file === '/usr/local/bin/piper') {
        if (args.includes('--help')) return { stdout: activeHelp, stderr: '' };
        if (args.includes('--version')) return { stdout: `${activeVersion}\n`, stderr: '' };
        const outIdx = args.indexOf('--output_file');
        if (outIdx !== -1 && args[outIdx + 1]) {
          const outPath = args[outIdx + 1];
          if (outputMode === 'float32') {
            fs.writeFileSync(outPath, makeFloat32Wav(makeSine(2205, 22_050), 22_050, 1, { includeFactChunk: true }));
          } else if (outputMode === 'pcm16') {
            fs.writeFileSync(outPath, Buffer.from(encodePcm16Wav(makeSine(2205, 22_050), 22_050)));
          } else {
            const bad = makeFloat32Wav(new Float32Array([0.1, 0.2]), 22_050, 1);
            bad.writeUInt32LE(512, 40); // truncated data chunk
            fs.writeFileSync(outPath, bad);
          }
          return { stdout: '', stderr: '' };
        }
      }
      throw new Error(`unexpected command: ${file}`);
    },
  });

  try {
    // 1. Piper C++ 1.9.3 emitting IEEE Float32 (audioFormat=3) -> returned as valid PCM16 (audioFormat=1)
    const gplRes = await service.synthesizeSpeech({
      requestId: 'wav-gpl-f32',
      text: 'Olá, eu sou o Jarvis.',
      language: 'pt-PT',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      rate: 1.15,
      pitch: 1.0,
    });
    assert.equal(gplRes.ok, true);
    if (gplRes.ok && gplRes.mode === 'audio') {
      assert.equal(gplRes.engineId, 'piper');
      assert.equal(gplRes.mimeType, 'audio/wav');
      assert.ok(gplRes.audioBuffer);
      const parsed = parsePcmWavHeader(gplRes.audioBuffer);
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        assert.equal(parsed.header.audioFormat, 1);
        assert.equal(parsed.header.bitsPerSample, 16);
        assert.equal(parsed.header.sampleRate, 22_050);
        assert.equal(parsed.header.channels, 1);
        assert.ok(Math.abs(parsed.header.durationSeconds - 0.1) < 1e-6);
      }
    }

    // 2. Piper C++ 1.9.3 Float32 + active DSP profile (warmth + pitch shift) works end-to-end
    const gplDspRes = await service.synthesizeSpeech({
      requestId: 'wav-gpl-dsp',
      text: 'Teste com perfil vocal.',
      language: 'pt-PT',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      rate: 1.1,
      pitch: 1.0,
      audioProcessing: {
        enabled: true,
        pitchSemitones: -1.5,
        roboticAmount: 0,
        lowGainDb: 2,
        highGainDb: 0,
        volume: 0.9,
        effectPreset: 'subtle_warm',
        normalizePeak: true,
      },
    });
    assert.equal(gplDspRes.ok, true);
    if (gplDspRes.ok && gplDspRes.mode === 'audio') {
      assert.equal(gplDspRes.dspApplied, true);
      assert.ok(gplDspRes.audioBuffer);
      const parsed = parsePcmWavHeader(gplDspRes.audioBuffer);
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        assert.equal(parsed.header.audioFormat, 1);
        assert.equal(parsed.header.bitsPerSample, 16);
        assert.equal(parsed.header.sampleRate, 22_050);
      }
    }

    // 3. Corrupt/truncated WAV from Piper C++ 1.9.3 -> rejected clearly, NO fallback to another engine
    outputMode = 'corrupt';
    const corruptRes = await service.synthesizeSpeech({
      requestId: 'wav-gpl-corrupt',
      text: 'Teste corrompido.',
      language: 'pt-PT',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      rate: 1.1,
      pitch: 1.0,
    });
    assert.equal(corruptRes.ok, false);
    if (!corruptRes.ok) {
      assert.equal(corruptRes.engineId, 'piper');
      assert.equal(corruptRes.errorCode, 'invalid_audio');
      assert.ok(corruptRes.error);
      assert.match(corruptRes.error, /truncado|inválido/i);
    }

    // 4. Legacy Piper (rhasspy-cpp 1.2.0) emitting PCM16 with compatible voice -> same strict PCM16 output contract
    activeHelp = PIPER_RHASSPY_HELP;
    activeVersion = 'piper 1.2.0';
    outputMode = 'pcm16';
    await service.probeEngines({ forceRefresh: true });
    const legacyRes = await service.synthesizeSpeech({
      requestId: 'wav-legacy-pcm16',
      text: 'Legacy Piper test.',
      language: 'en-GB',
      engineId: 'piper',
      modelId: 'piper-en-gb-alba-medium',
      rate: 1.15,
      pitch: 1.0,
    });
    assert.equal(legacyRes.ok, true);
    if (legacyRes.ok && legacyRes.mode === 'audio') {
      assert.equal(legacyRes.engineId, 'piper');
      assert.ok(legacyRes.audioBuffer);
      const parsed = parsePcmWavHeader(legacyRes.audioBuffer);
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        assert.equal(parsed.header.audioFormat, 1);
        assert.equal(parsed.header.bitsPerSample, 16);
        assert.equal(parsed.header.sampleRate, 22_050);
        assert.equal(parsed.header.channels, 1);
        assert.ok(Math.abs(parsed.header.durationSeconds - 0.1) < 1e-6);
      }
    }
  } finally {
    await service.shutdown();
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Voice Studio API: global voiceStudio persistence, profile rename/export/import, and legacy profile preservation across restarts', async () => {
  const dataDir = makeTempDir('jarvis-voice-studio-http-');
  const passphrase = 'JarvisVoiceStudioPass!2026';
  let srv1 = await startVoiceHttpTestServer(dataDir);
  let srv2: Awaited<ReturnType<typeof startVoiceHttpTestServer>> | null = null;
  try {
    const setupResp = await fetch(`${srv1.baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-jarvis-token-response': 'bearer' },
      body: JSON.stringify({ passphrase }),
    });
    assert.equal(setupResp.status, 201);
    const { sessionToken } = (await setupResp.json()) as { sessionToken: string };
    const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` };

    // 1. Create custom Voice Studio profile with engine/model/speaker binding
    const createResp = await fetch(`${srv1.baseUrl}/api/voice/profiles`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Locução Estúdio',
        description: 'Perfil de teste com EQ e formantes',
        ttsEngine: 'piper',
        modelId: 'piper-pt-pt-tugao-medium',
        speakerId: 0,
        rate: 1.05,
        volume: 1.15,
        noiseScale: 0.62,
        noiseWidth: 0.78,
        sentenceSilence: 0.2,
        audioProcessing: {
          enabled: true,
          effectPreset: 'studio',
          formantShiftSemitones: -1.5,
          bassGainDb: 3,
          highMidGainDb: 2.5,
          compressionEnabled: true,
          compressionAmount: 0.5,
          volume: 1.15,
        },
      }),
    });
    assert.equal(createResp.status, 201);
    const { profile: created } = (await createResp.json()) as {
      profile: { id: string; name: string; ttsEngine?: string; modelId?: string; speakerId?: number | null };
    };
    assert.equal(created.ttsEngine, 'piper');
    assert.equal(created.modelId, 'piper-pt-pt-tugao-medium');
    assert.equal(created.speakerId, 0);

    // 2. Rename & update custom profile
    const renameResp = await fetch(`${srv1.baseUrl}/api/voice/profiles/${created.id}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ name: 'Locução Estúdio Pro' }),
    });
    assert.equal(renameResp.status, 200);

    // 3. Export & re-import profile JSON
    const exportResp = await fetch(`${srv1.baseUrl}/api/voice/profiles/${created.id}/export`, { headers: authHeaders });
    assert.equal(exportResp.status, 200);
    const exportedJson = (await exportResp.json()) as { ok: boolean; payload: unknown };
    assert.equal(exportedJson.ok, true);

    const importResp = await fetch(`${srv1.baseUrl}/api/voice/profiles/import`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(exportedJson.payload),
    });
    assert.equal(importResp.status, 201);
    const importedData = (await importResp.json()) as { profile: { id: string; name: string; ttsEngine?: string } };
    assert.notEqual(importedData.profile.id, created.id);
    assert.equal(importedData.profile.name, 'Locução Estúdio Pro');
    assert.equal(importedData.profile.ttsEngine, 'piper');

    // 4. Persist global Voice Studio settings via PUT /api/settings/voice
    const patchResp = await fetch(`${srv1.baseUrl}/api/settings/voice`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        ttsEngine: 'piper',
        ttsModelId: 'piper-pt-pt-tugao-medium',
        piperSpeakerId: 1,
        activeVoiceProfileId: created.id,
        voiceStudio: {
          enabled: true,
          effectPreset: 'studio',
          pitchSemitones: -1,
          formantShiftSemitones: -2,
          bassGainDb: 4,
          highPassEnabled: true,
          highPassHz: 90,
          reverbEnabled: true,
          reverbMix: 0.2,
          roomSize: 0.5,
          volume: 1.2,
        },
      }),
    });
    assert.equal(patchResp.status, 200);

    // 5. Restart server and verify config + old/custom profiles survive cleanly
    await srv1.stop(false);
    srv2 = await startVoiceHttpTestServer(dataDir);
    const login2 = await fetch(`${srv2.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-jarvis-token-response': 'bearer' },
      body: JSON.stringify({ passphrase }),
    });
    assert.equal(login2.status, 200);
    const { sessionToken: tok2 } = (await login2.json()) as { sessionToken: string };
    const authHeaders2 = { 'Content-Type': 'application/json', Authorization: `Bearer ${tok2}` };

    const status2 = await fetch(`${srv2.baseUrl}/api/voice/status`, { headers: authHeaders2 });
    assert.equal(status2.status, 200);
    const statusJson = (await status2.json()) as {
      settings: {
        piperSpeakerId?: number | null;
        activeVoiceProfileId?: string | null;
        voiceStudio?: { enabled: boolean; formantShiftSemitones: number; reverbEnabled: boolean; volume: number };
      };
    };
    assert.equal(statusJson.settings.piperSpeakerId, 1);
    assert.equal(statusJson.settings.activeVoiceProfileId, created.id);
    assert.equal(statusJson.settings.voiceStudio?.enabled, true);
    assert.equal(statusJson.settings.voiceStudio?.formantShiftSemitones, -2);
    assert.equal(statusJson.settings.voiceStudio?.reverbEnabled, true);
    assert.equal(statusJson.settings.voiceStudio?.volume, 1.2);

    const profs2 = (await (await fetch(`${srv2.baseUrl}/api/voice/profiles`, { headers: authHeaders2 })).json()) as {
      profiles: Array<{ id: string; name: string }>;
    };
    assert.ok(profs2.profiles.some((p) => p.id === created.id && p.name === 'Locução Estúdio Pro'));
    assert.ok(profs2.profiles.some((p) => p.id === importedData.profile.id));

    // 6. Clearing activeVoiceProfileId & piperSpeakerId to null works cleanly
    const clearResp = await fetch(`${srv2.baseUrl}/api/settings/voice`, {
      method: 'PUT',
      headers: authHeaders2,
      body: JSON.stringify({
        piperSpeakerId: null,
        activeVoiceProfileId: null,
      }),
    });
    assert.equal(clearResp.status, 200);
    const cleared = (await clearResp.json()) as { piperSpeakerId?: number | null; activeVoiceProfileId?: string | null };
    assert.equal(cleared.piperSpeakerId, null);
    assert.equal(cleared.activeVoiceProfileId, null);
  } finally {
    if (srv2) await srv2.stop(true);
    else await srv1.stop(true);
  }
});

test('Voice Studio synthesis pipeline works with Piper 1.9.3 C++ (Original bypass vs Modified DSP) and cancellation', async () => {
  const tmp = makeTempDir('jarvis-voice-studio-synth-');
  const modelsDir = path.join(tmp, 'models');
  const cacheDir = path.join(tmp, 'cache');
  const tugaoDir = path.join(modelsDir, 'voice', 'tts', 'piper-pt-pt-tugao-medium');
  fs.mkdirSync(tugaoDir, { recursive: true });
  fs.writeFileSync(path.join(tugaoDir, 'pt_PT-tugao-medium.onnx'), Buffer.from('onnx-studio-mock'));
  fs.writeFileSync(
    path.join(tugaoDir, 'pt_PT-tugao-medium.onnx.json'),
    JSON.stringify({
      audio: { sample_rate: 22050, quality: 'medium' },
      phoneme_type: 'espeak',
      espeak: { voice: 'pt-pt' },
      num_speakers: 1,
      phoneme_id_map: { a: [1] },
      inference: { noise_scale: 0.667, length_scale: 1.0, noise_w: 0.8 },
    })
  );

  const mgr = new VoiceModelManager({ modelsDir, diskSpaceCheck: () => 5 * 1024 ** 3 });
  const env = makeIsolatedVoiceEnv(tmp);
  let slowDelayMode = false;

  const service = new VoiceService({
    cacheDir,
    modelManager: mgr,
    env,
    execRunner: async (file, args, options) => {
      if (file === 'which' || file === 'where') {
        if (args[0] === 'piper') return { stdout: '/usr/local/bin/piper\n', stderr: '' };
        throw new Error('not found');
      }
      if (file === '/usr/local/bin/piper') {
        if (args.includes('--help')) return { stdout: `OHF-Voice/piper1-gpl libpiper 1.9.3\n${PIPER_GPL_HELP}`, stderr: '' };
        if (args.includes('--version')) return { stdout: 'piper_exe 1.9.3\n', stderr: '' };
        const outIdx = args.indexOf('--output_file');
        const outPath = outIdx !== -1 ? args[outIdx + 1] : '';
        if (slowDelayMode) {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, 1500);
            options.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(t);
                reject(new Error('AbortError: cancelled'));
              },
              { once: true }
            );
          });
        }
        if (outPath) {
          const sampleCount = 4410;
          const samples = new Float32Array(sampleCount);
          for (let i = 0; i < sampleCount; i += 1) {
            samples[i] = Math.sin((2 * Math.PI * 190 * i) / 22050) * 0.45;
          }
          fs.writeFileSync(outPath, makeFloat32Wav(samples, 22_050, 1, { includeFactChunk: true }));
        }
        return { stdout: '', stderr: '' };
      }
      throw new Error(`unexpected command: ${file}`);
    },
  });

  try {
    // 1. Original bypass (dspApplied is absent/false)
    const origRes = await service.synthesizeSpeech({
      requestId: 'studio-orig-1',
      text: 'Teste original.',
      language: 'pt-PT',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      rate: 1.1,
      pitch: 1.0,
      audioProcessing: { ...DEFAULT_AUDIO_PROCESSING, enabled: false },
    });
    assert.equal(origRes.ok, true);
    assert.equal(origRes.ok && origRes.mode === 'audio' ? Boolean(origRes.dspApplied) : false, false);

    // 2. Modified with full Voice Studio chain (formants, 5-band EQ, stereo width, reverb, pauses)
    const modRes = await service.synthesizeSpeech({
      requestId: 'studio-mod-1',
      text: 'Teste modificado.',
      language: 'pt-PT',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      rate: 1.1,
      pitch: 1.0,
      audioProcessing: {
        enabled: true,
        pitchSemitones: -2,
        formantShiftSemitones: -1.5,
        bassGainDb: 3,
        highMidGainDb: 2,
        reverbEnabled: true,
        reverbMix: 0.25,
        roomSize: 0.6,
        stereoWidthEnabled: true,
        stereoWidth: 1.4,
        pauseBeforeMs: 100,
        pauseAfterMs: 100,
      },
    });
    assert.equal(modRes.ok, true);
    if (origRes.ok && origRes.mode === 'audio' && modRes.ok && modRes.mode === 'audio') {
      assert.equal(modRes.dspApplied, true);
      assert.ok(modRes.audioBuffer && origRes.audioBuffer);
      assert.notEqual(Buffer.compare(modRes.audioBuffer, origRes.audioBuffer), 0);
      const parsedMod = parsePcmWavHeader(modRes.audioBuffer);
      assert.equal(parsedMod.ok, true);
      if (parsedMod.ok) {
        assert.equal(parsedMod.header.audioFormat, 1);
        assert.equal(parsedMod.header.bitsPerSample, 16);
        assert.equal(parsedMod.header.channels, 2);
      }
    }

    // 3. Cancellation aborts active Voice Studio preview cleanly
    slowDelayMode = true;
    const pending = service.synthesizeSpeech({
      requestId: 'studio-cancel-1',
      text: 'Teste cancelado.',
      language: 'pt-PT',
      engineId: 'piper',
      modelId: 'piper-pt-pt-tugao-medium',
      rate: 1.1,
      pitch: 1.0,
    });
    setTimeout(() => {
      service.cancelTts('studio-cancel-1');
    }, 30);
    const cancelledRes = await pending;
    assert.equal(cancelledRes.ok, false);
    if (!cancelledRes.ok) {
      assert.equal(cancelledRes.errorCode, 'cancelled');
    }
  } finally {
    await service.shutdown();
    await mgr.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
