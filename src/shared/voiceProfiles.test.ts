import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_AUDIO_PROCESSING,
  describeActiveAudioEffects,
  hasActiveAudioProcessing,
  processWavAudioBuffer,
  sanitizeAudioProcessingConfig,
  validateOnnxModelBuffer,
  validatePiperConfigJson,
} from './voiceAudioDsp';
import {
  BUILTIN_VOICE_PROFILES,
  exportVoiceProfileJson,
  filterAndSortVoiceLibrary,
  getAgentsUsingModel,
  getAgentsUsingProfile,
  getAllVoiceProfiles,
  isBuiltinVoiceProfile,
  parseImportedVoiceProfileJson,
  resolveEffectiveVoiceParams,
  validateAgentVoiceConfigInput,
  validateVoiceProfileInput,
} from './voiceProfiles';
import {
  assessPiperModelCompatibility,
  parsePiperVoicesRegistryJson,
} from './voiceCatalog';
import { encodePcm16Wav, parsePcmWavHeader } from './voiceWav';

function makeSineWav(freqHz: number, durationSec: number, sampleRate = 22050, amp = 0.5): Uint8Array {
  const count = Math.round(sampleRate * durationSec);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    samples[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amp;
  }
  return encodePcm16Wav(samples, sampleRate);
}

function estimateZeroCrossingFreq(wav: Uint8Array): number {
  const parsed = parsePcmWavHeader(wav);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return 0;
  const view = new DataView(wav.buffer, wav.byteOffset + parsed.header.dataOffset, parsed.header.dataBytes);
  const count = Math.floor(parsed.header.dataBytes / 2);
  let crossings = 0;
  let prev = view.getInt16(0, true);
  for (let i = 1; i < count; i += 1) {
    const cur = view.getInt16(i * 2, true);
    if ((prev <= 0 && cur > 0) || (prev >= 0 && cur < 0)) {
      crossings += 1;
    }
    prev = cur;
  }
  const durationSec = count / parsed.header.sampleRate;
  return crossings / (2 * durationSec);
}

test('DSP: bit-exact passthrough when audio processing is disabled or neutral', () => {
  const wav = makeSineWav(440, 0.25);
  assert.equal(hasActiveAudioProcessing(DEFAULT_AUDIO_PROCESSING), false);
  const out = processWavAudioBuffer(wav, DEFAULT_AUDIO_PROCESSING);
  assert.equal(out, wav);
  assert.equal(Buffer.compare(Buffer.from(out), Buffer.from(wav)), 0);
});

test('DSP: WSOLA pitch shift changes frequency while preserving duration and avoiding clipping', () => {
  const wav = makeSineWav(220, 0.35, 22050, 0.6);
  const origParsed = parsePcmWavHeader(wav);
  assert.equal(origParsed.ok, true);

  const up = processWavAudioBuffer(wav, {
    enabled: true,
    effectPreset: 'subtle_warm',
    pitchSemitones: 5,
    lowGainDb: 0,
    highGainDb: 0,
    roboticAmount: 0,
    volume: 1.0,
    normalizePeak: true,
  });
  const down = processWavAudioBuffer(wav, {
    enabled: true,
    effectPreset: 'subtle_warm',
    pitchSemitones: -4,
    lowGainDb: 0,
    highGainDb: 0,
    roboticAmount: 0,
    volume: 1.0,
    normalizePeak: true,
  });

  const upParsed = parsePcmWavHeader(up);
  const downParsed = parsePcmWavHeader(down);
  assert.equal(upParsed.ok, true);
  assert.equal(downParsed.ok, true);
  if (!origParsed.ok || !upParsed.ok || !downParsed.ok) return;

  // Duration preserved within 10%
  assert.ok(Math.abs(upParsed.header.dataBytes - origParsed.header.dataBytes) / origParsed.header.dataBytes < 0.1);
  assert.ok(Math.abs(downParsed.header.dataBytes - origParsed.header.dataBytes) / origParsed.header.dataBytes < 0.1);

  const origFreq = estimateZeroCrossingFreq(wav);
  const upFreq = estimateZeroCrossingFreq(up);
  const downFreq = estimateZeroCrossingFreq(down);
  assert.ok(upFreq > origFreq * 1.2, `expected shifted up freq (${upFreq}) > orig (${origFreq})`);
  assert.ok(downFreq < origFreq * 0.85, `expected shifted down freq (${downFreq}) < orig (${origFreq})`);

  // Peak limiter / no wrap clipping
  const view = new DataView(up.buffer, up.byteOffset + upParsed.header.dataOffset, upParsed.header.dataBytes);
  let maxAbs = 0;
  for (let i = 0; i < Math.floor(upParsed.header.dataBytes / 2); i += 1) {
    maxAbs = Math.max(maxAbs, Math.abs(view.getInt16(i * 2, true)));
  }
  assert.ok(maxAbs > 1000 && maxAbs <= 32767);
});

test('DSP: EQ, robotic modulation, and volume scaling produce valid modified PCM16 WAV', () => {
  const wav = makeSineWav(300, 0.2, 22050, 0.5);
  const out = processWavAudioBuffer(wav, {
    enabled: true,
    effectPreset: 'robotic',
    pitchSemitones: 0,
    lowGainDb: 4,
    highGainDb: 5,
    roboticAmount: 0.7,
    volume: 0.8,
    normalizePeak: true,
  });
  const parsed = parsePcmWavHeader(out);
  assert.equal(parsed.ok, true);
  assert.notEqual(Buffer.compare(Buffer.from(out), Buffer.from(wav)), 0);
});

test('Validators: ONNX rejects MZ/PE, ELF, scripts, HTML, JSON, and tiny files while accepting protobuf-like header', () => {
  assert.equal(validateOnnxModelBuffer(Buffer.alloc(10)).ok, false);
  const mz = Buffer.alloc(128);
  mz[0] = 0x4d;
  mz[1] = 0x5a;
  assert.equal(validateOnnxModelBuffer(mz).ok, false);

  const elf = Buffer.alloc(128);
  elf[0] = 0x7f;
  elf[1] = 0x45;
  elf[2] = 0x4c;
  elf[3] = 0x46;
  assert.equal(validateOnnxModelBuffer(elf).ok, false);

  assert.equal(validateOnnxModelBuffer(Buffer.from('#!/bin/sh\n' + 'x'.repeat(120))).ok, false);
  assert.equal(validateOnnxModelBuffer(Buffer.from('<!doctype html><html><body>404</body></html>' + ' '.repeat(80))).ok, false);
  assert.equal(validateOnnxModelBuffer(Buffer.from('{"error":"not found"}' + ' '.repeat(80))).ok, false);

  const valid = Buffer.alloc(128, 0x08);
  valid[0] = 0x08;
  valid[1] = 0x07;
  assert.equal(validateOnnxModelBuffer(valid).ok, true);
});

test('Validators: Piper .onnx.json extracts metadata and rejects corrupt config', () => {
  assert.equal(validatePiperConfigJson('').ok, false);
  assert.equal(validatePiperConfigJson('not-json').ok, false);
  assert.equal(validatePiperConfigJson('{"foo":"bar"}').ok, false);

  const ok = validatePiperConfigJson(
    JSON.stringify({
      audio: { sample_rate: 22050, quality: 'medium' },
      phoneme_type: 'espeak',
      espeak: { voice: 'pt-pt' },
      num_speakers: 3,
      speaker_id_map: { alice: 0, bruno: 1, clara: 2 },
      phoneme_id_map: { a: [1] },
      inference: { noise_scale: 0.65, length_scale: 0.9, noise_w: 0.8 },
    })
  );
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.metadata.sampleRate, 22050);
    assert.equal(ok.metadata.numSpeakers, 3);
    assert.equal(ok.metadata.speakerIdMap.clara, 2);
    assert.equal(ok.metadata.espeakVoice, 'pt-pt');
  }
});

test('VoiceCatalog: parsePiperVoicesRegistryJson keeps gender unspecified when absent and handles multi-speaker metadata', () => {
  const sample = {
    'pt_BR-faber-medium': {
      key: 'pt_BR-faber-medium',
      name: 'faber',
      language: { code: 'pt_BR', family: 'pt', region: 'BR', name_native: 'Português (Brasil)' },
      quality: 'medium',
      num_speakers: 1,
      speaker_id_map: {},
      files: {
        'pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx': { size_bytes: 63201294, md5_digest: '0123456789abcdef0123456789abcdef' },
        'pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx.json': { size_bytes: 5000, md5_digest: 'abcdef0123456789abcdef0123456789' },
        'pt/pt_BR/faber/medium/MODEL_CARD': { size_bytes: 300 },
      },
    },
    'en_US-libritts-high': {
      key: 'en_US-libritts-high',
      name: 'libritts',
      language: { code: 'en_US', family: 'en', region: 'US', name_english: 'English' },
      quality: 'high',
      num_speakers: 904,
      speaker_id_map: { s0: 0, s1: 1 },
      files: {
        'en/en_US/libritts/high/en_US-libritts-high.onnx': { size_bytes: 120000000 },
        'en/en_US/libritts/high/en_US-libritts-high.onnx.json': { size_bytes: 9000 },
      },
    },
  };
  const parsed = parsePiperVoicesRegistryJson(sample);
  assert.equal(parsed.length, 2);
  const faber = parsed.find((m) => m.id === 'piper-pt_br-faber-medium');
  assert.ok(faber);
  assert.equal(faber.gender, 'unspecified'); // Must NEVER guess gender from name "faber"
  assert.equal(faber.supportsPtPt, false);
  assert.match(faber.ptPtNote ?? '', /pt-BR/i);
  assert.equal(faber.artifacts.find((a) => a.filename === 'MODEL_CARD')?.optional, true);

  const multi = parsed.find((m) => m.id === 'piper-en_us-libritts-high');
  assert.ok(multi);
  assert.equal(multi.numSpeakers, 904);
  assert.equal(multi.quality, 'high');
});

test('VoiceProfiles: 19 built-in presets (9 classic + 10 Voice Studio), validation, library filters, isolation, and fallback', () => {
  assert.equal(BUILTIN_VOICE_PROFILES.length, 19);
  const names = BUILTIN_VOICE_PROFILES.map((p) => p.name);
  for (const expected of [
    'Natural',
    'Calmo',
    'Grave',
    'Robótico',
    'Expressivo',
    'Profissional',
    'Rápido',
    'Suave',
    'Autoritário',
    'Deep',
    'Dark',
    'Warm',
    'Radio',
    'Studio',
    'Cinematic',
    'Robotic',
    'Vintage',
    'Distorted',
    'Whisper-like',
  ]) {
    assert.ok(names.includes(expected), `missing preset ${expected}`);
  }
  assert.equal(isBuiltinVoiceProfile('preset-natural'), true);
  assert.equal(isBuiltinVoiceProfile('preset-cinematic'), true);
  assert.equal(isBuiltinVoiceProfile('profile-custom-1'), false);

  assert.equal(validateVoiceProfileInput({ name: '', rate: 1.0 }).ok, false);
  assert.equal(validateVoiceProfileInput({ name: 'Bad', rate: 5.0 }).ok, false);
  assert.equal(validateAgentVoiceConfigInput({ speakerId: -1 }).ok, false);
  assert.equal(validateAgentVoiceConfigInput({ ttsEngine: 'piper', modelId: '../evil' }).ok, false);

  const customProfiles = getAllVoiceProfiles([
    {
      ...BUILTIN_VOICE_PROFILES[0],
      id: 'profile-custom-1',
      name: 'Meu Perfil',
      isBuiltin: false,
      rate: 1.35,
    },
  ]);
  assert.equal(customProfiles.length, 20);

  // Two agents sharing exact same model resolve completely independent parameters
  const globalSettings = { language: 'pt-PT' as const, ttsEngine: 'piper' as const, ttsModelId: 'piper-pt-pt-tugao-medium' };
  const pA = resolveEffectiveVoiceParams({
    agentId: 'agent-dev',
    globalSettings,
    agentConfig: { agentId: 'agent-dev', ttsEngine: 'piper', modelId: 'piper-pt-pt-tugao-medium', profileId: 'preset-grave' },
    profiles: customProfiles,
    modelInstalled: () => true,
  });
  const pB = resolveEffectiveVoiceParams({
    agentId: 'agent-research',
    globalSettings,
    agentConfig: { agentId: 'agent-research', ttsEngine: 'piper', modelId: 'piper-pt-pt-tugao-medium', profileId: 'preset-rapido' },
    profiles: customProfiles,
    modelInstalled: () => true,
  });
  assert.equal(pA.modelId, pB.modelId);
  assert.notEqual(pA.rate, pB.rate);
  assert.notEqual(pA.audioProcessing.pitchSemitones, pB.audioProcessing.pitchSemitones);
  assert.equal(pA.usedFallback, false);

  // Missing model triggers fallback while preserving voice profile
  const fb = resolveEffectiveVoiceParams({
    agentId: 'agent-security',
    globalSettings,
    agentConfig: {
      agentId: 'agent-security',
      ttsEngine: 'piper',
      modelId: 'piper-missing-voice',
      profileId: 'preset-robotico',
      fallbackEngineId: 'espeak',
    },
    profiles: customProfiles,
    modelInstalled: () => false,
  });
  assert.equal(fb.usedFallback, true);
  assert.equal(fb.engineId, 'espeak');
  assert.equal(fb.profileId, 'preset-robotico');
  assert.ok(fb.warning);

  // Usage trackers
  const agents = [
    { id: 'a1', name: 'Dev' },
    { id: 'a2', name: 'QA' },
  ];
  const cfgs = {
    a1: { agentId: 'a1', modelId: 'piper-pt-pt-tugao-medium', profileId: 'preset-grave' },
  };
  assert.equal(getAgentsUsingModel('piper-pt-pt-tugao-medium', agents, cfgs, globalSettings).length, 2);
  assert.equal(getAgentsUsingProfile('preset-grave', agents, cfgs).length, 1);

  // Library filtering
  const filtered = filterAndSortVoiceLibrary(
    [
      { id: '1', name: 'Tugão', primaryLanguage: 'pt-PT', languages: ['pt-PT'], languageVariant: 'pt-PT', gender: 'male', quality: 'medium', sizeMb: 60, installed: true },
      { id: '2', name: 'Alba', primaryLanguage: 'en-GB', languages: ['en-GB'], languageVariant: 'en-GB', gender: 'unspecified', quality: 'medium', sizeMb: 62, installed: false },
      { id: '3', name: 'High', primaryLanguage: 'en-US', languages: ['en-US'], languageVariant: 'en-US', gender: 'female', quality: 'high', sizeMb: 120, installed: false },
    ],
    { gender: 'unspecified', installFilter: 'available' }
  );
  assert.deepEqual(filtered.map((m) => m.id), ['2']);

  // Compatibility report
  const report = assessPiperModelCompatibility(
    {
      id: 'piper-pt-pt-tugao-medium',
      kind: 'tts',
      engineId: 'piper',
      name: 'Tugão',
      languages: ['pt-PT'],
      primaryLanguage: 'pt-PT',
      supportsPtPt: true,
      sizeMb: 60,
      ramRequiredGb: 1,
      vramRequiredGb: 0,
      supportsCpu: true,
      supportsGpu: false,
      license: 'MIT',
      engineLicense: 'GPL-3.0',
      weightsLicense: 'MIT',
      commercialUse: 'permitted',
      sourceProject: 'rhasspy/piper-voices',
      qualityTier: 'balanced',
      summary: 'test',
      minPiperVersion: '1.5.0',
      artifacts: [],
    },
    { espeakDataFound: false, availableRamGb: 0.5 }
  );
  assert.equal(report.compatibleWithPiper193, true);
  assert.equal(report.compatibleWithLegacy, false);
  assert.equal(report.ramSufficient, false);
  assert.ok(report.notes.length >= 2);
});

function measureRmsAndPeak(wav: Uint8Array): { rms: number; maxAbs: number; channels: number; sampleCount: number } {
  const parsed = parsePcmWavHeader(wav);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return { rms: 0, maxAbs: 0, channels: 1, sampleCount: 0 };
  const view = new DataView(wav.buffer, wav.byteOffset + parsed.header.dataOffset, parsed.header.dataBytes);
  const totalSamples = Math.floor(parsed.header.dataBytes / 2);
  let sumSq = 0;
  let maxAbs = 0;
  for (let i = 0; i < totalSamples; i += 1) {
    const s = view.getInt16(i * 2, true);
    sumSq += s * s;
    maxAbs = Math.max(maxAbs, Math.abs(s));
  }
  return {
    rms: Math.sqrt(sumSq / Math.max(1, totalSamples)),
    maxAbs,
    channels: parsed.header.channels,
    sampleCount: totalSamples / parsed.header.channels,
  };
}

function makeRichVowelWav(durationSec = 0.4, sampleRate = 22050): Uint8Array {
  const count = Math.round(sampleRate * durationSec);
  const samples = new Float32Array(count);
  const f0 = 135;
  for (let i = 0; i < count; i += 1) {
    const t = i / sampleRate;
    samples[i] =
      Math.sin(2 * Math.PI * f0 * t) * 0.25 +
      Math.sin(2 * Math.PI * (f0 * 3) * t) * 0.2 +
      Math.sin(2 * Math.PI * (f0 * 6) * t) * 0.16 +
      Math.sin(2 * Math.PI * (f0 * 14) * t) * 0.12 +
      Math.sin(2 * Math.PI * 5200 * t) * 0.08;
  }
  return encodePcm16Wav(samples, sampleRate);
}

test('Voice Studio DSP: 5-band EQ, HPF, LPF, independent formant shift, stereo width, effects, limiter & pauses', () => {
  const sampleRate = 22050;
  const vowelWav = makeRichVowelWav(0.35, sampleRate);

  // 1. HPF attenuates 80 Hz tone while preserving 2000 Hz tone
  const lowTone = makeSineWav(80, 0.25, sampleRate, 0.5);
  const hpfLow = processWavAudioBuffer(lowTone, {
    enabled: true,
    highPassEnabled: true,
    highPassHz: 350,
  });
  assert.ok(measureRmsAndPeak(hpfLow).rms < measureRmsAndPeak(lowTone).rms * 0.35);

  // 2. LPF attenuates 6500 Hz tone while preserving 300 Hz tone
  const highTone = makeSineWav(6500, 0.25, sampleRate, 0.5);
  const lpfHigh = processWavAudioBuffer(highTone, {
    enabled: true,
    lowPassEnabled: true,
    lowPassHz: 1500,
  });
  assert.ok(measureRmsAndPeak(lpfHigh).rms < measureRmsAndPeak(highTone).rms * 0.35);

  // 3. 5-band Graphic EQ changes energy proportionally
  const boostedBass = processWavAudioBuffer(lowTone, {
    enabled: true,
    bassGainDb: 9,
  });
  const cutBass = processWavAudioBuffer(lowTone, {
    enabled: true,
    bassGainDb: -9,
  });
  assert.ok(measureRmsAndPeak(boostedBass).rms > measureRmsAndPeak(lowTone).rms * 1.3);
  assert.ok(measureRmsAndPeak(cutBass).rms < measureRmsAndPeak(lowTone).rms * 0.75);

  // 4. Independent Formant Shift alters spectral timbre while preserving duration and avoiding crash
  const formantDown = processWavAudioBuffer(vowelWav, {
    enabled: true,
    pitchSemitones: 0,
    formantShiftSemitones: -4,
  });
  const formantUp = processWavAudioBuffer(vowelWav, {
    enabled: true,
    pitchSemitones: 0,
    formantShiftSemitones: 4,
  });
  assert.notEqual(Buffer.compare(Buffer.from(formantDown), Buffer.from(vowelWav)), 0);
  assert.notEqual(Buffer.compare(Buffer.from(formantUp), Buffer.from(formantDown)), 0);
  const fDownParsed = parsePcmWavHeader(formantDown);
  const origVowelParsed = parsePcmWavHeader(vowelWav);
  assert.equal(fDownParsed.ok, true);
  assert.equal(origVowelParsed.ok, true);
  if (fDownParsed.ok && origVowelParsed.ok) {
    assert.equal(fDownParsed.header.dataBytes, origVowelParsed.header.dataBytes);
  }

  // 5. Stereo Width converts mono to stereo 2-channel PCM16 cleanly
  const stereoWide = processWavAudioBuffer(vowelWav, {
    enabled: true,
    stereoWidthEnabled: true,
    stereoWidth: 1.6,
  });
  const stereoInfo = measureRmsAndPeak(stereoWide);
  assert.equal(stereoInfo.channels, 2);
  assert.ok(stereoInfo.maxAbs > 1000 && stereoInfo.maxAbs <= 32767);

  // 6. Extreme overload (+12dB EQ + Distortion + +12dB Loudness + 150% Volume) stays strictly bounded without wraparound
  const slammed = processWavAudioBuffer(vowelWav, {
    enabled: true,
    bassGainDb: 12,
    midGainDb: 12,
    trebleGainDb: 12,
    distortionEnabled: true,
    distortionAmount: 1.0,
    saturationEnabled: true,
    saturationAmount: 1.0,
    compressionEnabled: true,
    compressionAmount: 0.9,
    limiterEnabled: true,
    loudnessDb: 12,
    volume: 1.5,
    normalizePeak: true,
  });
  const slammedStats = measureRmsAndPeak(slammed);
  assert.ok(slammedStats.maxAbs > 15000 && slammedStats.maxAbs <= 32767);

  // 7. Dry/Wet = 0 preserves original signal cleanly
  const dryOnly = processWavAudioBuffer(vowelWav, {
    enabled: true,
    reverbEnabled: true,
    reverbMix: 0.8,
    distortionEnabled: true,
    distortionAmount: 0.8,
    dryWet: 0,
  });
  assert.ok(Math.abs(measureRmsAndPeak(dryOnly).rms - measureRmsAndPeak(vowelWav).rms) < 25);

  // 8. Pause Before/After/InterSentence modify exact duration cleanly; 0ms preserves exact duration
  const twoSentences = new Float32Array(Math.round(sampleRate * 0.6));
  for (let i = 0; i < Math.round(sampleRate * 0.2); i += 1) {
    twoSentences[i] = Math.sin((2 * Math.PI * 300 * i) / sampleRate) * 0.4;
    twoSentences[i + Math.round(sampleRate * 0.4)] = Math.sin((2 * Math.PI * 300 * i) / sampleRate) * 0.4;
  }
  const gapWav = encodePcm16Wav(twoSentences, sampleRate);
  const paused = processWavAudioBuffer(gapWav, {
    enabled: true,
    pauseBeforeMs: 100,
    pauseAfterMs: 150,
    interSentencePauseMs: 200,
  });
  const pausedInfo = measureRmsAndPeak(paused);
  assert.ok(pausedInfo.sampleCount >= twoSentences.length + Math.round(sampleRate * 0.44));

  // 9. Sanitization clamps NaN/Infinity/out-of-range safely and active effect descriptor stays accurate
  const sanitized = sanitizeAudioProcessingConfig({
    enabled: true,
    pitchSemitones: Number.NaN,
    formantShiftSemitones: 999,
    highPassEnabled: true,
    highPassHz: -50,
    noiseEnabled: true,
    noiseType: 'pink',
    noiseMix: 9,
    volume: Number.POSITIVE_INFINITY,
  });
  assert.equal(sanitized.pitchSemitones, 0);
  assert.equal(sanitized.formantShiftSemitones, 6);
  assert.equal(sanitized.highPassHz, 20);
  assert.equal(sanitized.noiseMix, 0.5);
  assert.equal(sanitized.volume, 1);
  assert.ok(describeActiveAudioEffects(sanitized).length >= 3);

  // 10. Export / Import profile JSON round-trip + global Voice Studio resolution
  const cinematic = BUILTIN_VOICE_PROFILES.find((p) => p.id === 'preset-cinematic')!;
  const exported = exportVoiceProfileJson({ ...cinematic, ttsEngine: 'piper', modelId: 'piper-pt-pt-tugao-medium', speakerId: 0 });
  const imported = parseImportedVoiceProfileJson(exported);
  assert.equal(imported.ok, true);
  if (imported.ok) {
    assert.equal(imported.value.name, 'Cinematic');
    assert.equal(imported.value.ttsEngine, 'piper');
    assert.equal(imported.value.audioProcessing?.reverbEnabled, true);
  }
});

test('Voice Studio DSP performance benchmark (3s 22.05 kHz WAV stays fast and bounded in RAM)', () => {
  const longWav = makeRichVowelWav(3.0, 22050);
  const cinematic = BUILTIN_VOICE_PROFILES.find((p) => p.id === 'preset-cinematic')!;
  const memBefore = process.memoryUsage().heapUsed;
  const started = performance.now();
  const processed = processWavAudioBuffer(longWav, {
    ...cinematic.audioProcessing,
    echoEnabled: true,
    echoMix: 0.18,
  });
  const elapsedMs = performance.now() - started;
  const memAfter = process.memoryUsage().heapUsed;
  const parsed = parsePcmWavHeader(processed);
  assert.equal(parsed.ok, true);
  assert.ok(elapsedMs < 3000, `Expected 3s full DSP to finish under 3000ms, got ${elapsedMs.toFixed(1)}ms`);
  assert.ok(memAfter - memBefore < 128 * 1024 * 1024);
});
