import assert from 'node:assert/strict';
import test from 'node:test';
import {
  APP_VOICE_LANGUAGES,
  CURATED_VOICE_MODEL_CATALOG,
  PIPER_EXECUTABLE_NAMES,
  VOICE_ENGINE_CATALOG,
  assessVoiceModelForHardware,
  audioExtensionForMime,
  classifyEspeakHelpOutput,
  classifyPiperHelpOutput,
  classifyVoiceRuntimeError,
  deriveModelReadiness,
  detectPiperCapabilities,
  formatVoiceBytes,
  getCuratedVoiceModel,
  getDefaultSttModelForEngine,
  getDefaultTtsModelForLanguage,
  getModelChecksumStatus,
  isVoiceCloningAllowed,
  parsePiperVersionOutput,
  sanitizeAudioMimeType,
  validateLocalLoopbackUrl,
  validateVoiceDownloadUrl,
  validateVoiceModelForEngine,
  validateVoiceModelId,
  validateVoiceRequestId,
} from './voiceCatalog';
import { normalizePtPtForSpeech } from './ptPtVoiceNormalizer';
import {
  buildPendingConsentChallenge,
  resolveConsentResendArgs,
} from '../utils/chatConsentHelper';
import { submitVoiceSettingsPatch } from '../utils/voiceSettingsUpdate';
import {
  WHISPER_REQUIRED_SAMPLE_RATE,
  encodePcm16Wav,
  mixToMono,
  parsePcmWavHeader,
  resampleLinear,
  validateWhisperWavBuffer,
} from './voiceWav';

test('voiceCatalog: curated engines, separated licenses, sherpa-onnx disabled, and Alba vs Alan status', () => {
  assert.ok(VOICE_ENGINE_CATALOG.some((e) => e.id === 'whisper-cpp' && e.kind === 'stt' && e.supportsPtPt && e.selectable));
  assert.ok(VOICE_ENGINE_CATALOG.some((e) => e.id === 'piper' && e.kind === 'tts' && e.supportsPtPt && e.selectable));
  assert.ok(VOICE_ENGINE_CATALOG.some((e) => e.id === 'chatterbox-local' && e.kind === 'tts' && e.offlineCapable && e.selectable));
  assert.ok(VOICE_ENGINE_CATALOG.some((e) => e.id === 'web-speech' && e.kind === 'tts' && e.selectable));

  const sherpa = VOICE_ENGINE_CATALOG.find((e) => e.id === 'sherpa-onnx' && e.kind === 'stt');
  assert.ok(sherpa);
  assert.equal(sherpa.selectable, false);
  assert.equal(sherpa.availabilityStatus, 'planned');

  assert.deepEqual([...APP_VOICE_LANGUAGES], ['pt-PT', 'en-GB']);

  for (const model of CURATED_VOICE_MODEL_CATALOG) {
    assert.ok(model.license.trim().length > 0, `Missing license for ${model.id}`);
    assert.ok(model.engineLicense.trim().length > 0, `Missing engineLicense for ${model.id}`);
    assert.ok(model.weightsLicense.trim().length > 0, `Missing weightsLicense for ${model.id}`);
    assert.ok(model.commercialUse, `Missing commercialUse for ${model.id}`);
    assert.ok(model.sourceProject.trim().length > 0, `Missing sourceProject for ${model.id}`);
    if (!model.requiresExternalRuntime) {
      assert.ok(model.artifacts.length > 0, `Expected artifacts for ${model.id}`);
      for (const art of model.artifacts) {
        assert.equal(validateVoiceDownloadUrl(art.url).ok, true, `URL rejected for ${model.id}`);
        if (art.checksumStatus === 'verified') {
          assert.match(art.sha256 ?? '', /^[0-9a-f]{64}$/i, `Invalid SHA-256 for ${model.id}/${art.filename}`);
        } else {
          assert.equal(art.sha256, undefined, `Unverified artifact must not invent sha256: ${model.id}/${art.filename}`);
        }
      }
    }
  }

  // All 3 Whisper models have verified Hugging Face LFS SHA-256 digests
  for (const id of ['whisper-base-q5', 'whisper-small-q5', 'whisper-large-v3-turbo-q5']) {
    const entry = getCuratedVoiceModel(id)!;
    assert.equal(getModelChecksumStatus(entry), 'verified');
    assert.equal(entry.commercialUse, 'permitted');
  }

  // Tugão pt-PT has CC0 dataset, accented altFilename, and honest unverified checksum status
  const tugao = getCuratedVoiceModel('piper-pt-pt-tugao-medium')!;
  assert.equal(tugao.supportsPtPt, true);
  assert.match(tugao.datasetLicense ?? '', /CC0/i);
  assert.equal(tugao.commercialUse, 'permitted');
  assert.ok(tugao.artifacts[0].altFilenames?.includes('pt_PT-tugão-medium.onnx'));
  assert.equal(getModelChecksumStatus(tugao), 'unverified');

  // Alba en-GB (CC BY 4.0) replaces restricted Alan as default en-GB Piper voice
  const alba = getCuratedVoiceModel('piper-en-gb-alba-medium')!;
  assert.equal(alba.commercialUse, 'attribution_required');
  assert.match(alba.datasetLicense ?? '', /CC BY 4\.0/i);
  assert.equal(alba.downloadDisabled, undefined);
  assert.equal(getDefaultTtsModelForLanguage('en-GB'), 'piper-en-gb-alba-medium');
  assert.equal(getDefaultTtsModelForLanguage('pt-PT'), 'piper-pt-pt-tugao-medium');
  assert.equal(getDefaultSttModelForEngine('whisper-cpp'), 'whisper-small-q5');
  assert.equal(getDefaultSttModelForEngine('web-speech'), 'default');

  // Alan en-GB is preserved read-only with download disabled due to Mycroft All Rights Reserved license
  const alan = getCuratedVoiceModel('piper-en-gb-alan-medium')!;
  assert.equal(alan.deprecatedOrRestricted, true);
  assert.equal(alan.downloadDisabled, true);
  assert.equal(alan.commercialUse, 'restricted');
  assert.match(alan.datasetLicense ?? '', /All Rights Reserved/i);
});

test('voiceCatalog: strict validators block traversal, embedded credentials, non-HTTPS downloads, and non-loopback TTS bridges', () => {
  assert.equal(validateVoiceModelId('whisper-small-q5').ok, true);
  assert.equal(validateVoiceModelId('../evil').ok, false);
  assert.equal(validateVoiceModelId('foo/bar').ok, false);
  assert.equal(validateVoiceModelId('').ok, false);

  assert.equal(validateVoiceRequestId('stt-1234').ok, true);
  assert.equal(validateVoiceRequestId('../bad').ok, false);
  assert.equal(validateVoiceRequestId('a').ok, false);
  assert.equal(validateVoiceRequestId('bad id with spaces').ok, false);

  assert.equal(validateVoiceDownloadUrl('http://huggingface.co/file.bin').ok, false);
  assert.equal(validateVoiceDownloadUrl('https://evil.example.com/file.bin').ok, false);
  assert.equal(validateVoiceDownloadUrl('https://user:pass@huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin').ok, false);
  assert.equal(validateVoiceDownloadUrl('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin').ok, true);

  assert.equal(validateLocalLoopbackUrl('http://127.0.0.1:8123').ok, true);
  assert.equal(validateLocalLoopbackUrl('http://localhost:8123/').ok, true);
  assert.equal(validateLocalLoopbackUrl('http://[::1]:8123').ok, true);
  assert.equal(validateLocalLoopbackUrl('http://user:pass@127.0.0.1:8123').ok, false);
  assert.equal(validateLocalLoopbackUrl('http://token@localhost:8123').ok, false);
  assert.equal(validateLocalLoopbackUrl('https://api.external.example/tts').ok, false);
  assert.equal(validateLocalLoopbackUrl('http://192.168.1.50:8123').ok, false);
  assert.equal(validateLocalLoopbackUrl('', { allowEmpty: true }).ok, true);
  assert.equal(validateLocalLoopbackUrl('', { allowEmpty: false }).ok, false);

  assert.equal(validateVoiceModelForEngine('whisper-small-q5', 'whisper-cpp', 'stt').ok, true);
  assert.equal(validateVoiceModelForEngine('piper-pt-pt-tugao-medium', 'whisper-cpp', 'stt').ok, false);
  assert.equal(validateVoiceModelForEngine('whisper-small-q5', 'sherpa-onnx', 'stt').ok, false);
  assert.equal(validateVoiceModelForEngine('piper-en-gb-alba-medium', 'piper', 'tts').ok, true);
  assert.equal(validateVoiceModelForEngine('whisper-small-q5', 'piper', 'tts').ok, false);
  assert.equal(validateVoiceModelForEngine('default', 'web-speech', 'tts').ok, true);
  assert.equal(validateVoiceModelForEngine('piper-pt-pt-tugao-medium', 'web-speech', 'tts').ok, false);
});

test('voiceCatalog: readiness states and hardware assessor reflect all 6 operational states', () => {
  const turbo = getCuratedVoiceModel('whisper-large-v3-turbo-q5')!;
  const piperPt = getCuratedVoiceModel('piper-pt-pt-tugao-medium')!;
  const alan = getCuratedVoiceModel('piper-en-gb-alan-medium')!;
  const chatterbox = getCuratedVoiceModel('chatterbox-multilingual-local')!;

  const alba = getCuratedVoiceModel('piper-en-gb-alba-medium')!;
  assert.equal(piperPt.minPiperVersion, '1.5.0');
  assert.match(piperPt.baseModelLineage ?? '', /hifi_tts_92/i);

  assert.equal(deriveModelReadiness(piperPt, false, { executableFound: false, compatible: false, available: false }).state, 'model_missing');
  assert.equal(deriveModelReadiness(piperPt, true, { executableFound: false, compatible: false, available: false }).state, 'engine_missing');
  assert.equal(deriveModelReadiness(piperPt, true, { executableFound: true, compatible: false, available: false }).state, 'engine_incompatible');
  assert.equal(
    deriveModelReadiness(piperPt, true, {
      executableFound: true,
      compatible: true,
      available: true,
      version: '1.2.0',
      meetsMinPiperVersion: false,
    }).state,
    'engine_incompatible'
  );
  assert.equal(
    deriveModelReadiness(piperPt, true, {
      executableFound: true,
      compatible: true,
      available: true,
      version: null,
      meetsMinPiperVersion: null,
    }).state,
    'engine_incompatible'
  );
  assert.equal(
    deriveModelReadiness(piperPt, true, {
      executableFound: true,
      compatible: true,
      available: true,
      version: '1.5.0',
      meetsMinPiperVersion: true,
    }).state,
    'ready_offline'
  );
  assert.equal(
    deriveModelReadiness(alba, true, {
      executableFound: true,
      compatible: true,
      available: true,
      version: '1.2.0',
      meetsMinPiperVersion: false,
    }).state,
    'ready_offline'
  );
  assert.equal(deriveModelReadiness(chatterbox, false, { available: false }).state, 'external_service_required');
  assert.equal(deriveModelReadiness(chatterbox, false, { available: true }).state, 'ready_offline');
  assert.equal(deriveModelReadiness(alan, false, { available: true }).state, 'restricted');

  const rtx = assessVoiceModelForHardware(
    turbo,
    { totalRamGb: 32, vramGb: 12, hasGpu: true },
    {
      installed: true,
      externalDetected: false,
      installPath: '/models',
      activeJob: null,
      engineExecutableFound: true,
      engineCompatible: true,
      engineAvailable: true,
    }
  );
  assert.equal(rtx.compatibility, 'recommended');
  assert.equal(rtx.readinessState, 'ready_offline');
  assert.equal(rtx.checksumStatus, 'verified');

  const cpuOnly = assessVoiceModelForHardware(
    piperPt,
    { totalRamGb: 16, vramGb: 0, hasGpu: false },
    { installed: false, externalDetected: false, installPath: null, activeJob: null }
  );
  assert.equal(cpuOnly.compatibility, 'recommended');
  assert.equal(cpuOnly.readinessState, 'model_missing');

  const cbCpu = assessVoiceModelForHardware(
    chatterbox,
    { totalRamGb: 16, vramGb: 0, hasGpu: false },
    { installed: false, externalDetected: false, installPath: null, activeJob: null }
  );
  assert.equal(cbCpu.compatibility, 'tight');
  assert.equal(cbCpu.readinessState, 'external_service_required');

  const tinyRam = assessVoiceModelForHardware(
    chatterbox,
    { totalRamGb: 4, vramGb: 0, hasGpu: false },
    { installed: false, externalDetected: false, installPath: null, activeJob: null }
  );
  assert.equal(tinyRam.compatibility, 'exceeds_ram');
});

test('voiceWav: PCM16 encoding, mono mix, linear resample, metadata chunk parsing, and strict Whisper contract', () => {
  const left = new Float32Array([0.5, -0.5, 0.25, 0]);
  const right = new Float32Array([0.5, 0.5, -0.25, 0]);
  const mono = mixToMono([left, right]);
  assert.equal(mono.length, 4);
  assert.ok(Math.abs(mono[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(mono[1] - 0.0) < 1e-6);

  const src48k = new Float32Array(48_000);
  for (let i = 0; i < src48k.length; i += 1) src48k[i] = Math.sin((2 * Math.PI * 440 * i) / 48_000);
  const dst16k = resampleLinear(src48k, 48_000, WHISPER_REQUIRED_SAMPLE_RATE);
  assert.equal(dst16k.length, 16_000);

  const validWav = encodePcm16Wav(dst16k, WHISPER_REQUIRED_SAMPLE_RATE);
  const parsed = parsePcmWavHeader(validWav);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.header.sampleRate, 16_000);
    assert.equal(parsed.header.channels, 1);
    assert.equal(parsed.header.bitsPerSample, 16);
    assert.ok(Math.abs(parsed.header.durationSeconds - 1.0) < 0.01);
  }
  assert.equal(validateWhisperWavBuffer(validWav).ok, true);

  // WAV with extra LIST metadata chunk & streaming 0xFFFFFFFF data size must parse cleanly
  const extraChunk = Buffer.from('LIST\x04\x00\x00\x00INFO', 'ascii');
  const withExtra = Buffer.concat([
    Buffer.from(validWav.subarray(0, 36)),
    extraChunk,
    Buffer.from('data\xff\xff\xff\xff', 'ascii'),
    Buffer.from(validWav.subarray(44)),
  ]);
  const extraRes = validateWhisperWavBuffer(withExtra);
  assert.equal(extraRes.ok, true);
  if (extraRes.ok) {
    assert.ok(Math.abs(extraRes.header.durationSeconds - 1.0) < 0.01);
  }

  // Reject WebM / OGG / truncated / empty
  assert.equal(validateWhisperWavBuffer(new Uint8Array(0)).ok, false);
  assert.equal(validateWhisperWavBuffer(Buffer.from('RIFF1234')).ok, false);
  const webmRes = validateWhisperWavBuffer(Buffer.from('\x1a\x45\xdf\xa3fake-webm-payload-long-enough-to-exceed-44-bytes-check'));
  assert.equal(webmRes.ok, false);
  if (!webmRes.ok) assert.equal(webmRes.errorCode, 'unsupported_format');

  // Reject wrong sample rate (44.1 kHz)
  const wav44 = encodePcm16Wav(new Float32Array(1600), 44_100);
  const res44 = validateWhisperWavBuffer(wav44);
  assert.equal(res44.ok, false);
  if (!res44.ok) assert.equal(res44.errorCode, 'unsupported_format');

  // Reject stereo (2 channels)
  const stereo = Buffer.from(validWav);
  stereo.writeUInt16LE(2, 22);
  const resStereo = validateWhisperWavBuffer(stereo);
  assert.equal(resStereo.ok, false);
  if (!resStereo.ok) assert.equal(resStereo.errorCode, 'unsupported_format');

  // Reject 8-bit PCM
  const pcm8 = Buffer.from(validWav);
  pcm8.writeUInt16LE(8, 34);
  const res8 = validateWhisperWavBuffer(pcm8);
  assert.equal(res8.ok, false);
  if (!res8.ok) assert.equal(res8.errorCode, 'unsupported_format');

  // Reject over-duration
  const resTooLong = validateWhisperWavBuffer(validWav, { maxDurationSeconds: 0.5 });
  assert.equal(resTooLong.ok, false);
  if (!resTooLong.ok) assert.equal(resTooLong.errorCode, 'audio_too_large');
});

test('voiceCatalog: cloning consent, audio MIME sanitization, formatting, and error classification', () => {
  assert.equal(isVoiceCloningAllowed({ useReferenceAudio: false, voiceCloningConsent: false }), true);
  assert.equal(isVoiceCloningAllowed({ useReferenceAudio: true, voiceCloningConsent: false }), false);
  assert.equal(isVoiceCloningAllowed({ useReferenceAudio: true, voiceCloningConsent: true }), true);

  assert.equal(sanitizeAudioMimeType('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(sanitizeAudioMimeType('audio/wav'), 'audio/wav');
  assert.equal(sanitizeAudioMimeType('text/html'), null);
  assert.equal(audioExtensionForMime('audio/webm'), '.webm');
  assert.equal(audioExtensionForMime('audio/mpeg'), '.mp3');

  assert.equal(classifyVoiceRuntimeError('cudaMalloc failed: out of memory').code, 'oom');
  assert.equal(classifyVoiceRuntimeError('AbortError: cancelled').code, 'cancelled');
  assert.equal(classifyVoiceRuntimeError('NotAllowedError microphone permission').code, 'device_unavailable');
  assert.equal(classifyVoiceRuntimeError('Voice cloning consent required').code, 'consent_required');
  assert.equal(classifyVoiceRuntimeError('Formato inválido: esperado WAV PCM (RIFF/WAVE)').code, 'unsupported_format');

  assert.equal(formatVoiceBytes(0), '0 MB');
  assert.equal(formatVoiceBytes(63 * 1024 * 1024), '63.0 MB');
  assert.equal(formatVoiceBytes(2.1 * 1024 ** 3), '2.10 GB');
});

test('voiceCatalog: parsePiperVersionOutput and classifyEspeakHelpOutput handle valid and invalid binaries', () => {
  assert.deepEqual(parsePiperVersionOutput('1.5.0'), { version: '1.5.0', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('piper version 1.6.2\n'), { version: '1.6.2', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('piper v1.2.0'), { version: '1.2.0', meetsPiper15: false });
  assert.deepEqual(parsePiperVersionOutput('2023.11.14-2'), { version: '2023.11.14-2', meetsPiper15: false });
  assert.deepEqual(parsePiperVersionOutput(''), { version: null, meetsPiper15: null });

  const espeakHelp = 'eSpeak NG text-to-speech: 1.51\n-f <text file>\n-v <voice name>\n-s <integer>\n-p <integer>\n-w <wave file name>';
  assert.equal(classifyEspeakHelpOutput(espeakHelp).compatible, true);
  assert.equal(classifyEspeakHelpOutput(espeakHelp).variant, 'espeak-ng');
  assert.equal(classifyEspeakHelpOutput('not espeak tool --help').compatible, false);
});

test('submitVoiceSettingsPatch executes a single PUT /api/settings/voice request and propagates errors cleanly', async () => {
  const calls: Array<{ url: string; method: string; body: string }> = [];
  let refreshedState = 0;
  let refreshedConfig = 0;

  const okRes = await submitVoiceSettingsPatch(
    { sttEngine: 'whisper-cpp', persistTranscripts: true },
    {
      fetchFn: async (input, init) => {
        calls.push({ url: String(input), method: init?.method || 'GET', body: String(init?.body || '') });
        return new Response(JSON.stringify({ ok: true, sttEngine: 'whisper-cpp', persistTranscripts: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
      onRefresh: async () => {
        refreshedState += 1;
      },
      onRefreshConfig: async () => {
        refreshedConfig += 1;
      },
    }
  );
  assert.equal(okRes.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/settings/voice');
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls.some((c) => c.url === '/api/config'), false);
  assert.equal(refreshedState, 1);
  assert.equal(refreshedConfig, 1);

  const errRes = await submitVoiceSettingsPatch(
    { chatterboxEndpoint: 'https://evil.example.com' },
    {
      fetchFn: async () =>
        new Response(JSON.stringify({ error: 'Apenas endereços loopback permitidos.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      onRefresh: async () => {
        refreshedState += 1;
      },
      onRefreshConfig: async () => {
        refreshedConfig += 1;
      },
    }
  );
  assert.equal(errRes.ok, false);
  assert.match(errRes.error ?? '', /loopback/i);
  assert.equal(refreshedState, 1);
  assert.equal(refreshedConfig, 1);
});

test('voiceCatalog (B1): parsePiperVersionOutput prioritizes Piper version and ignores dependency versions', () => {
  assert.deepEqual(parsePiperVersionOutput('piper 1.5.0'), { version: '1.5.0', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('Piper 1.2.0 (onnx 1.16)'), { version: '1.2.0', meetsPiper15: false });
  assert.deepEqual(parsePiperVersionOutput('espeak-ng 1.51 / piper 1.2.0'), { version: '1.2.0', meetsPiper15: false });
  assert.deepEqual(parsePiperVersionOutput('Piper 2023.11.14-2 (onnx 1.16)'), {
    version: '2023.11.14-2',
    meetsPiper15: false,
  });
  assert.deepEqual(parsePiperVersionOutput('piper1-gpl v1.5.0-rc1'), { version: '1.5.0', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('onnxruntime 1.18.0\nespeak-ng 1.51'), {
    version: null,
    meetsPiper15: null,
  });
  assert.deepEqual(parsePiperVersionOutput('piper ready (onnx 1.16.0)'), {
    version: null,
    meetsPiper15: null,
  });
  assert.deepEqual(parsePiperVersionOutput('piper-onnx 1.16.0'), {
    version: null,
    meetsPiper15: null,
  });
});

test('chatConsentHelper (M2): preserves source="voice" and attachment metadata across cloud consent resend', () => {
  const voicePending = buildPendingConsentChallenge({
    text: 'Analisa a minha password secreta',
    token: 'consent-tok-voice-1',
    agentId: 'agent-main',
    source: 'voice',
    imageBase64: 'YWJj',
    imageMimeType: 'image/png',
    attachmentName: 'nota.png',
  });
  assert.equal(voicePending.source, 'voice');

  const voiceResend = resolveConsentResendArgs({
    pending: voicePending,
    text: 'Analisa a minha password secreta',
    activeAgentId: 'agent-main',
  });
  assert.equal(voiceResend.matchedPending, true);
  assert.equal(voiceResend.options.source, 'voice');
  assert.equal(voiceResend.options.consentToken, 'consent-tok-voice-1');
  assert.equal(voiceResend.options.agentId, 'agent-main');
  assert.equal(voiceResend.options.attachmentName, 'nota.png');
  assert.equal(voiceResend.options.imageBase64, 'YWJj');

  // Fallback challenge from handleVoiceCommand preserves source='voice' even when dispatchPrompt was not used
  const fallbackVoiceResend = resolveConsentResendArgs({
    pending: null,
    fallbackChallenge: {
      text: 'Comando de voz direto',
      consentToken: 'consent-tok-voice-2',
      source: 'voice',
      agentId: 'agent-jocasta',
    },
    text: 'Comando de voz direto',
    activeAgentId: 'agent-main',
  });
  assert.equal(fallbackVoiceResend.matchedPending, true);
  assert.equal(fallbackVoiceResend.options.source, 'voice');
  assert.equal(fallbackVoiceResend.options.consentToken, 'consent-tok-voice-2');
  assert.equal(fallbackVoiceResend.options.agentId, 'agent-jocasta');

  // Desktop prompts continue preserving source='desktop'
  const desktopPending = buildPendingConsentChallenge({
    text: 'Prompt desktop com nif',
    token: 'consent-tok-desk-1',
    agentId: 'agent-main',
    source: 'desktop',
  });
  const desktopResend = resolveConsentResendArgs({
    pending: desktopPending,
    text: 'Prompt desktop com nif',
    activeAgentId: 'agent-main',
  });
  assert.equal(desktopResend.options.source, 'desktop');
  assert.equal(desktopResend.options.consentToken, 'consent-tok-desk-1');
});

test('voiceCatalog: detectPiperCapabilities distinguishes piper1-gpl, rhasspy-cpp, and minimal binaries without inventing flags', () => {
  const gplHelp = `
usage: piper [options]
  --model FILE
  --output-file FILE
  --length-scale VALUE
  --noise-scale VALUE
  --noise-w-scale VALUE
  --sentence-silence SECONDS
  --volume FLOAT
`;
  const gplCaps = detectPiperCapabilities(gplHelp);
  assert.equal(gplCaps.outputFileFlag, '--output-file');
  assert.equal(gplCaps.lengthScaleFlag, '--length-scale');
  assert.equal(gplCaps.noiseScaleFlag, '--noise-scale');
  assert.equal(gplCaps.noiseWidthFlag, '--noise-w-scale');
  assert.equal(gplCaps.sentenceSilenceFlag, '--sentence-silence');
  assert.equal(gplCaps.volumeFlag, '--volume');

  const cppHelp = `
usage: piper [options]
  --model FILE
  --output_file FILE
  --length_scale VALUE
  --noise_scale VALUE
  --noise_w VALUE
  --sentence_silence SECONDS
`;
  const cppCaps = detectPiperCapabilities(cppHelp);
  assert.equal(cppCaps.outputFileFlag, '--output_file');
  assert.equal(cppCaps.lengthScaleFlag, '--length_scale');
  assert.equal(cppCaps.noiseScaleFlag, '--noise_scale');
  assert.equal(cppCaps.noiseWidthFlag, '--noise_w');
  assert.equal(cppCaps.sentenceSilenceFlag, '--sentence_silence');
  assert.equal(cppCaps.volumeFlag, null);

  const minimalCaps = detectPiperCapabilities('piper --model M --output_file O --length_scale 1');
  assert.equal(minimalCaps.noiseScaleFlag, null);
  assert.equal(minimalCaps.noiseWidthFlag, null);
  assert.equal(minimalCaps.sentenceSilenceFlag, null);
  assert.equal(minimalCaps.volumeFlag, null);
});

test('ptPtVoiceNormalizer: covers benchmark phrase, pt-PT numbers/dates, times/percentages, abbreviations, punctuation, tech terms, URLs, and length limits', () => {
  // 1. Main benchmark phrase
  const benchmark =
    'Bom dia. O Jarvis está operacional. Hoje são 29 de dezembro de 2026, são 09 horas e 30 minutos, e a temperatura é de 18,5 graus. A ligação à Internet está indisponível, mas continuo a funcionar localmente.';
  const normBenchmark = normalizePtPtForSpeech(benchmark);
  assert.equal(
    normBenchmark,
    'Bom dia. O Jarvis está operacional. Hoje são vinte e nove de dezembro de dois mil e vinte e seis, são nove horas e trinta minutos, e a temperatura é de dezoito vírgula cinco graus. A ligação à Internet está indisponível, mas continuo a funcionar localmente.'
  );

  // 2. European Portuguese numbers & dates (14/16/17/19 spelling, decimals, currency, temperatures)
  assert.match(normalizePtPtForSpeech('Tenho 14, 16, 17 e 19 itens.'), /catorze, dezasseis, dezassete e dezanove/);
  assert.equal(
    normalizePtPtForSpeech('Data 29/12/2026 e ISO 2026-12-29.'),
    'Data vinte e nove de dezembro de dois mil e vinte e seis e ISO vinte e nove de dezembro de dois mil e vinte e seis.'
  );
  assert.equal(normalizePtPtForSpeech('Está -5 °C lá fora e custa 12,50 €.'), 'Está menos cinco graus Celsius lá fora e custa doze euros e cinquenta cêntimos.');
  assert.equal(normalizePtPtForSpeech('Taxa: 18,05% em 12 GB.'), 'Taxa: dezoito vírgula zero cinco por cento em doze gigabytes.');

  // 3. Times & percentages
  assert.equal(
    normalizePtPtForSpeech('Reunião às 09:30, pausa às 12:00 e saída às 14h00 ou 00:00.'),
    'Reunião às nove horas e trinta minutos, pausa às meio-dia e saída às catorze horas ou meia-noite.'
  );
  assert.equal(normalizePtPtForSpeech('Bateria a 100%.'), 'Bateria a cem por cento.');

  // 4. Abbreviations
  const abbrevOut = normalizePtPtForSpeech('O Sr. Dr. Silva e a Eng.ª Costa, p.ex. no art.º 3 n.º 10, máx. 120 km/h, etc.');
  assert.match(abbrevOut, /Senhor Doutor Silva e a Engenheira Costa, por exemplo no artigo três número dez, máximo cento e vinte quilómetros por hora, et cetera\./);

  // 5. Punctuation, markdown & preservation of existing voice test phrase
  assert.equal(
    normalizePtPtForSpeech('Olá em Português de Portugal: ação, coração!'),
    'Olá em Português de Portugal: ação, coração!'
  );
  const listNorm = normalizePtPtForSpeech('## Estado\n- CPU normal\n- GPU pronta — ok... próximo');
  assert.equal(listNorm, 'Estado. CPU normal. GPU pronta, ok, próximo');

  // 6. Technical English terms, proper nouns & version/identifier preservation
  const techOut = normalizePtPtForSpeech('Jarvis 1.4.0 usa Ollama GPU VRAM API no i5-13400F com piper1-gpl em 127.0.0.1.');
  assert.match(techOut, /Jarvis 1\.4\.0/);
  assert.match(techOut, /Ollama GPU VRAM API/);
  assert.match(techOut, /i5-13400F/);
  assert.match(techOut, /piper1-gpl/);
  assert.match(techOut, /127\.0\.0\.1/);

  // 7. URLs, markdown links, email, and fenced code blocks
  const urlOut = normalizePtPtForSpeech('Veja https://docs.python.org/3/library?q=123 ou [guia](https://example.com/a) e contacto@jarvis.pt.');
  assert.match(urlOut, /ligação para docs\.python\.org/);
  assert.doesNotMatch(urlOut, /library\?q=123/);
  assert.match(urlOut, /ou guia e contacto arroba jarvis\.pt/);
  assert.equal(normalizePtPtForSpeech('Aqui:\n```ts\nconst x = 1;\n```\nFim.'), 'Aqui: Bloco de código omitido. Fim.');

  // 8. Short and longer realistic texts execute cleanly and stay non-empty
  assert.equal(normalizePtPtForSpeech('Sim.'), 'Sim.');
  const longText = Array.from({ length: 12 }, (_, idx) => `Passo ${idx + 1}: verificar 18,5% às 09:30.`).join(' ');
  const t0 = performance.now();
  const longNorm = normalizePtPtForSpeech(longText);
  const elapsedMs = performance.now() - t0;
  assert.ok(longNorm.length > longText.length);
  assert.ok(elapsedMs < 100, `Expected fast normalization, took ${elapsedMs}ms`);
});

test('voiceCatalog: Piper 1.9.3 C++ executable names, flexible version parsing, and CLI flag detection', () => {
  assert.deepEqual([...PIPER_EXECUTABLE_NAMES], ['piper', 'piper-tts', 'piper_exe']);

  // Valid version formats across rhasspy/piper, piper1-gpl, piper-tts, piper_exe, and libpiper
  assert.deepEqual(parsePiperVersionOutput('piper 1.9.3'), { version: '1.9.3', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('piper-tts 1.9.3'), { version: '1.9.3', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('piper_exe 1.9.3'), { version: '1.9.3', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('piper_exe.exe version 1.9.3'), { version: '1.9.3', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('libpiper version: 1.9.3'), { version: '1.9.3', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('OHF-Voice/piper1-gpl v1.9.3'), { version: '1.9.3', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('Piper version: 1.9.3 (onnxruntime 1.20.1, espeak-ng 1.52.0)'), {
    version: '1.9.3',
    meetsPiper15: true,
  });
  assert.deepEqual(parsePiperVersionOutput('espeak-ng 1.52.0 / libpiper 1.9.3'), {
    version: '1.9.3',
    meetsPiper15: true,
  });
  assert.deepEqual(parsePiperVersionOutput('version: 1.9.3'), { version: '1.9.3', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('piper 1.4.9'), { version: '1.4.9', meetsPiper15: false });
  assert.deepEqual(parsePiperVersionOutput('piper 2.0.0'), { version: '2.0.0', meetsPiper15: true });
  assert.deepEqual(parsePiperVersionOutput('piper unknown'), { version: null, meetsPiper15: null });

  // Dependency-only strings must stay rejected
  assert.deepEqual(parsePiperVersionOutput('onnxruntime 1.20.1'), { version: null, meetsPiper15: null });
  assert.deepEqual(parsePiperVersionOutput('espeak-ng 1.52.0'), { version: null, meetsPiper15: null });
  assert.deepEqual(parsePiperVersionOutput('piper-onnx 1.20.1'), { version: null, meetsPiper15: null });
  assert.deepEqual(parsePiperVersionOutput('piper ready (onnx 1.16.0)'), { version: null, meetsPiper15: null });

  // Real OHF-Voice/piper1-gpl 1.9.3 C++ (libpiper) help output (underscore flags, no --sentence-silence/--noise-w-scale)
  const realOhf193HelpNoBanner = `
usage: piper_exe [options]
  -m / --model FILE          path to ONNX voice model
  -c / --config FILE         path to JSON voice config
  -f / --output_file FILE    path to output WAV file
  -d / --output_dir DIR      path to output directory
  -s / --speaker ID          speaker id (multi-speaker models)
  --noise_scale FLOAT        generator noise
  --length_scale FLOAT       phoneme length scale
  --noise_w FLOAT            phoneme width noise
  --espeak_data DIR          path to espeak-ng-data directory
  --data_dir DIR             path to data directory
  --g2pw_dir DIR             path to g2pW directory
  --json-input               read JSON lines from stdin
`;
  const realOhf193WithBanner = `OHF-Voice/piper1-gpl libpiper 1.9.3\n${realOhf193HelpNoBanner}`;

  const realCaps = detectPiperCapabilities(realOhf193HelpNoBanner);
  assert.equal(realCaps.modelFlag, '--model');
  assert.equal(realCaps.configFlag, '--config');
  assert.equal(realCaps.outputFileFlag, '--output_file');
  assert.equal(realCaps.outputDirFlag, '--output_dir');
  assert.equal(realCaps.speakerFlag, '--speaker');
  assert.equal(realCaps.noiseScaleFlag, '--noise_scale');
  assert.equal(realCaps.lengthScaleFlag, '--length_scale');
  assert.equal(realCaps.noiseWidthFlag, '--noise_w');
  assert.equal(realCaps.espeakDataFlag, '--espeak_data');
  assert.equal(realCaps.dataDirFlag, '--data_dir');
  assert.equal(realCaps.g2pwDirFlag, '--g2pw_dir');
  assert.equal(realCaps.jsonInputFlag, '--json-input');
  assert.equal(realCaps.sentenceSilenceFlag, null);
  assert.equal(realCaps.volumeFlag, null);

  // Must classify as piper1-gpl BOTH with and without explicit banner (never misclassified as rhasspy-cpp)
  assert.equal(classifyPiperHelpOutput(realOhf193WithBanner).compatible, true);
  assert.equal(classifyPiperHelpOutput(realOhf193WithBanner).variant, 'piper1-gpl');
  assert.equal(classifyPiperHelpOutput(realOhf193HelpNoBanner).compatible, true);
  assert.equal(classifyPiperHelpOutput(realOhf193HelpNoBanner).variant, 'piper1-gpl');

  // Legacy hyphenated CLI compatibility still works
  const shortCaps = detectPiperCapabilities(`
usage: piper_exe [options]
  -m, --model FILE
  -c, --config FILE
  -f FILE
  --length-scale: FLOAT
  --noise-scale: FLOAT
  --noise_w_scale: FLOAT
  --sentence-silence: FLOAT
`);
  assert.equal(shortCaps.modelFlag, '--model');
  assert.equal(shortCaps.configFlag, '--config');
  assert.equal(shortCaps.outputFileFlag, '-f');
  assert.equal(shortCaps.lengthScaleFlag, '--length-scale');
  assert.equal(shortCaps.noiseScaleFlag, '--noise-scale');
  assert.equal(shortCaps.noiseWidthFlag, '--noise_w_scale');
  assert.equal(shortCaps.sentenceSilenceFlag, '--sentence-silence');

  const shortOnlyHelp = 'usage: piper_exe -m MODEL -c CONFIG -f OUT.wav --length-scale VAL --noise-scale VAL';
  const shortOnlyCaps = detectPiperCapabilities(shortOnlyHelp);
  assert.equal(shortOnlyCaps.modelFlag, '-m');
  assert.equal(shortOnlyCaps.configFlag, '-c');
  assert.equal(shortOnlyCaps.outputFileFlag, '-f');

  // Legacy rhasspy/piper C++ still classifies as rhasspy-cpp
  const rhasspyHelp = `
usage: piper [options]
  --model FILE
  --output_file FILE
  --length_scale FLOAT
  --noise_scale FLOAT
  --noise_w FLOAT
  --sentence_silence FLOAT
`;
  assert.equal(classifyPiperHelpOutput(rhasspyHelp).compatible, true);
  assert.equal(classifyPiperHelpOutput(rhasspyHelp).variant, 'rhasspy-cpp');

  // Slash-separated banner-only OHF help without --g2pw_dir/--data_dir
  const bannerSlashHelp = 'libpiper 1.9.3\n  -m/--model FILE\n  -f/--output_file FILE\n  --length_scale FLOAT\n';
  assert.equal(classifyPiperHelpOutput(bannerSlashHelp).variant, 'piper1-gpl');
  assert.equal(detectPiperCapabilities(bannerSlashHelp).outputFileFlag, '--output_file');

  assert.equal(classifyPiperHelpOutput('unrelated cli --help --version').compatible, false);
});
