import type {
  AgentProfile,
  AppearanceSettings,
  AutomationWorkflow,
  IntegrationItem,
  MediaState,
  MemoryItem,
  NetworkMode,
  PairedDevice,
  PermissionLevel,
  TaskItem,
  VoiceSettings,
} from '../../src/shared/types';
import { isPlainObject, sanitizePort, sanitizeUrl, validateBrowserSearchTemplate, type JarvisConfig } from '../config/config-schema';
import {
  APP_VOICE_LANGUAGES,
  STT_ENGINE_IDS,
  TTS_ENGINE_IDS,
  getCuratedVoiceModel,
  validateLocalLoopbackUrl,
  validateVoiceModelForEngine,
  validateVoiceModelId,
} from '../../src/shared/voiceCatalog';
import {
  sanitizeAudioProcessingConfig,
  type VoiceAudioProcessingConfig,
} from '../../src/shared/voiceAudioDsp';
import { validateVoiceProfileId } from '../../src/shared/voiceProfiles';

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function hasForbiddenKeys(obj: Record<string, unknown>, allowedKeys: ReadonlySet<string>): string | null {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      return `Disallowed property "${key}".`;
    }
    if (!allowedKeys.has(key)) {
      return `Unexpected or protected property "${key}".`;
    }
  }
  return null;
}

export function assertPlainObject(value: unknown, label = 'Request body'): ValidationResult<Record<string, unknown>> {
  if (!isPlainObject(value)) {
    return { ok: false, error: `${label} must be a JSON object.` };
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      return { ok: false, error: `Disallowed property "${key}".` };
    }
  }
  return { ok: true, value };
}

function asBoundedString(value: unknown, field: string, maxLen: number, minLen = 0): ValidationResult<string> {
  if (typeof value !== 'string') {
    return { ok: false, error: `${field} must be a string.` };
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    return { ok: false, error: `${field} length must be between ${minLen} and ${maxLen} characters.` };
  }
  return { ok: true, value: trimmed };
}

function asBoolean(value: unknown, field: string): ValidationResult<boolean> {
  if (typeof value !== 'boolean') {
    return { ok: false, error: `${field} must be a boolean.` };
  }
  return { ok: true, value };
}

function asNumberInRange(value: unknown, field: string, min: number, max: number): ValidationResult<number> {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return { ok: false, error: `${field} must be a number between ${min} and ${max}.` };
  }
  return { ok: true, value };
}

function asStringArray(value: unknown, field: string, maxItems: number, maxItemLen: number): ValidationResult<string[]> {
  if (!Array.isArray(value) || value.length > maxItems) {
    return { ok: false, error: `${field} must be an array of at most ${maxItems} strings.` };
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length > maxItemLen) {
      return { ok: false, error: `Each entry in ${field} must be a string up to ${maxItemLen} characters.` };
    }
    const clean = item.trim();
    if (clean) out.push(clean);
  }
  return { ok: true, value: out };
}

export function validateIdentifier(raw: unknown, label = 'id'): ValidationResult<string> {
  if (typeof raw !== 'string') return { ok: false, error: `${label} must be a string.` };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
    return { ok: false, error: `Invalid ${label} format.` };
  }
  return { ok: true, value: trimmed };
}

const CONFIG_TOP_ALLOWED = new Set([
  'profileName',
  'language',
  'region',
  'system',
  'ai',
  'voice',
  'network',
  'permissions',
  'integrations',
  'browser',
  'research',
]);

export function validateConfigPatch(rawBody: unknown): ValidationResult<{
  patch: Partial<JarvisConfig>;
  overrideKeys: string[];
}> {
  const rootRes = assertPlainObject(rawBody);
  if (!rootRes.ok) return rootRes;
  const root = rootRes.value;

  let patchSource: Record<string, unknown> = root;
  let overrideKeys: string[] = [];

  if ('patch' in root || 'overrideKeys' in root) {
    const wrapperErr = hasForbiddenKeys(root, new Set(['patch', 'overrideKeys']));
    if (wrapperErr) return { ok: false, error: wrapperErr };
    if ('patch' in root) {
      const pRes = assertPlainObject(root.patch, 'patch');
      if (!pRes.ok) return pRes;
      patchSource = pRes.value;
    } else {
      patchSource = {};
    }
    if ('overrideKeys' in root && root.overrideKeys !== undefined) {
      const oRes = asStringArray(root.overrideKeys, 'overrideKeys', 40, 80);
      if (!oRes.ok) return oRes;
      overrideKeys = oRes.value;
    }
  }

  const topErr = hasForbiddenKeys(patchSource, CONFIG_TOP_ALLOWED);
  if (topErr) return { ok: false, error: topErr };

  const patch: Partial<JarvisConfig> = {};

  if ('profileName' in patchSource) {
    const r = asBoundedString(patchSource.profileName, 'profileName', 80, 1);
    if (!r.ok) return r;
    patch.profileName = r.value;
  }
  if ('language' in patchSource) {
    const allowed = new Set(['pt-PT', 'en-GB', 'en-US', 'es-ES', 'fr-FR']);
    if (typeof patchSource.language !== 'string' || !allowed.has(patchSource.language)) {
      return { ok: false, error: 'Unsupported language code.' };
    }
    patch.language = patchSource.language as JarvisConfig['language'];
  }
  if ('region' in patchSource) {
    const obj = assertPlainObject(patchSource.region, 'region');
    if (!obj.ok) return obj;
    const err = hasForbiddenKeys(obj.value, new Set(['locale', 'timezone', 'measurementSystem', 'dateFormat']));
    if (err) return { ok: false, error: err };
    patch.region = obj.value as JarvisConfig['region'];
  }
  if ('system' in patchSource) {
    const obj = assertPlainObject(patchSource.system, 'system');
    if (!obj.ok) return obj;
    const err = hasForbiddenKeys(
      obj.value,
      new Set(['performanceProfile', 'backupRetentionCount', 'telemetryRetentionDays'])
    );
    if (err) return { ok: false, error: err };
    patch.system = obj.value as JarvisConfig['system'];
  }
  if ('ai' in patchSource) {
    const obj = assertPlainObject(patchSource.ai, 'ai');
    if (!obj.ok) return obj;
    const validatedAi = validateAiConfigPatchObject(obj.value, { allowFallbackPolicy: true });
    if (!validatedAi.ok) return validatedAi;
    patch.ai = validatedAi.value as JarvisConfig['ai'];
  }
  if ('voice' in patchSource) {
    const validatedVoice = validateVoiceSettingsPatch(patchSource.voice);
    if (!validatedVoice.ok) return { ok: false, error: validatedVoice.error };
    patch.voice = validatedVoice.value as JarvisConfig['voice'];
  }
  if ('network' in patchSource) {
    const obj = assertPlainObject(patchSource.network, 'network');
    if (!obj.ok) return obj;
    const err = hasForbiddenKeys(
      obj.value,
      new Set(['bindHost', 'port', 'allowLanCompanion', 'preferredNetworkMode'])
    );
    if (err) return { ok: false, error: err };
    if ('port' in obj.value) {
      const sanitized = sanitizePort(obj.value.port, -1);
      if (sanitized === -1) return { ok: false, error: 'network.port must be an integer between 1 and 65535.' };
    }
    patch.network = obj.value as JarvisConfig['network'];
  }
  if ('permissions' in patchSource) {
    const obj = assertPlainObject(patchSource.permissions, 'permissions');
    if (!obj.ok) return obj;
    const err = hasForbiddenKeys(
      obj.value,
      new Set([
        'defaultLevel',
        'requireConfirmForPrinterWrites',
        'lanDiscoveryAuthorized',
        'externalIntegrationsAuthorized',
      ])
    );
    if (err) return { ok: false, error: err };
    patch.permissions = obj.value as JarvisConfig['permissions'];
  }
  if ('integrations' in patchSource) {
    const obj = assertPlainObject(patchSource.integrations, 'integrations');
    if (!obj.ok) return obj;
    const err = hasForbiddenKeys(obj.value, new Set(['searxngUrl', 'telemetryEnabled']));
    if (err) return { ok: false, error: err };
    if ('searxngUrl' in obj.value && typeof obj.value.searxngUrl === 'string' && obj.value.searxngUrl.trim()) {
      const cleaned = sanitizeUrl(obj.value.searxngUrl, '');
      if (!cleaned) return { ok: false, error: 'integrations.searxngUrl must be a valid http:// or https:// URL.' };
    }
    patch.integrations = obj.value as JarvisConfig['integrations'];
  }
  if ('browser' in patchSource) {
    const obj = assertPlainObject(patchSource.browser, 'browser');
    if (!obj.ok) return obj;
    const err = hasForbiddenKeys(
      obj.value,
      new Set(['homeUrl', 'searchEngineUrl', 'persistSession', 'contextSharingDefault', 'maxContextChars', 'autoRefreshLocal'])
    );
    if (err) return { ok: false, error: err };
    if ('homeUrl' in obj.value) {
      const cleaned = sanitizeUrl(obj.value.homeUrl, '');
      if (!cleaned) return { ok: false, error: 'browser.homeUrl must be a valid http:// or https:// URL.' };
    }
    if ('searchEngineUrl' in obj.value) {
      const tplCheck = validateBrowserSearchTemplate(obj.value.searchEngineUrl);
      if (!tplCheck.ok) {
        return { ok: false, error: `browser.searchEngineUrl: ${tplCheck.error}` };
      }
      obj.value.searchEngineUrl = tplCheck.urlTemplate;
    }
    if ('persistSession' in obj.value && typeof obj.value.persistSession !== 'boolean') {
      return { ok: false, error: 'browser.persistSession must be a boolean.' };
    }
    if ('contextSharingDefault' in obj.value) {
      const v = obj.value.contextSharingDefault;
      if (v !== 'ask' && v !== 'off' && v !== 'session_local') {
        return { ok: false, error: 'browser.contextSharingDefault must be "ask", "off", or "session_local".' };
      }
    }
    if ('maxContextChars' in obj.value) {
      const numCheck = asNumberInRange(obj.value.maxContextChars, 'browser.maxContextChars', 1000, 48000);
      if (!numCheck.ok) return numCheck;
      obj.value.maxContextChars = Math.round(numCheck.value);
    }
    if ('autoRefreshLocal' in obj.value && typeof obj.value.autoRefreshLocal !== 'boolean') {
      return { ok: false, error: 'browser.autoRefreshLocal must be a boolean.' };
    }
    patch.browser = obj.value as JarvisConfig['browser'];
  }
  if ('research' in patchSource) {
    const obj = assertPlainObject(patchSource.research, 'research');
    if (!obj.ok) return obj;
    const err = hasForbiddenKeys(
      obj.value,
      new Set(['autoResearchEnabled', 'maxSources', 'fallbackEnabled', 'allowBrowserFallback'])
    );
    if (err) return { ok: false, error: err };
    if ('autoResearchEnabled' in obj.value && typeof obj.value.autoResearchEnabled !== 'boolean') {
      return { ok: false, error: 'research.autoResearchEnabled must be a boolean.' };
    }
    if ('fallbackEnabled' in obj.value && typeof obj.value.fallbackEnabled !== 'boolean') {
      return { ok: false, error: 'research.fallbackEnabled must be a boolean.' };
    }
    if ('allowBrowserFallback' in obj.value && typeof obj.value.allowBrowserFallback !== 'boolean') {
      return { ok: false, error: 'research.allowBrowserFallback must be a boolean.' };
    }
    if ('maxSources' in obj.value) {
      const n = Number(obj.value.maxSources);
      if (!Number.isInteger(n) || n < 1 || n > 8) {
        return { ok: false, error: 'research.maxSources must be an integer between 1 and 8.' };
      }
    }
    patch.research = obj.value as JarvisConfig['research'];
  }

  return { ok: true, value: { patch, overrideKeys } };
}

export function validateVoiceSettingsPatch(raw: unknown): ValidationResult<Partial<VoiceSettings>> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const allowed = new Set([
    'language',
    'wakeWord',
    'continuousListening',
    'pushToTalkKey',
    'voiceName',
    'rate',
    'pitch',
    'spokenConfirmations',
    'remoteMicEnabled',
    'micKilled',
    'sttEngine',
    'sttModelId',
    'sttLanguageMode',
    'sttQuality',
    'sttDeviceId',
    'ttsEngine',
    'ttsModelId',
    'ttsExpressiveness',
    'sttUseCpuFallback',
    'ttsUseCpuFallback',
    'chatterboxEndpoint',
    'voiceCloningConsent',
    'persistTranscripts',
    'ttsVolume',
    'piperNoiseScale',
    'piperNoiseWidth',
    'piperSentenceSilence',
    'piperSpeakerId',
    'activeVoiceProfileId',
    'voiceStudio',
  ]);
  const err = hasForbiddenKeys(res.value, allowed);
  if (err) return { ok: false, error: err };

  const out: Partial<VoiceSettings> = {};
  const obj = res.value;
  if ('language' in obj) {
    if (typeof obj.language !== 'string' || !(APP_VOICE_LANGUAGES as readonly string[]).includes(obj.language)) {
      return { ok: false, error: `voice.language must be one of: ${APP_VOICE_LANGUAGES.join(', ')}.` };
    }
    out.language = obj.language as VoiceSettings['language'];
  }
  if ('wakeWord' in obj) {
    const r = asBoundedString(obj.wakeWord, 'wakeWord', 60, 1);
    if (!r.ok) return r;
    out.wakeWord = r.value;
  }
  if ('pushToTalkKey' in obj) {
    const r = asBoundedString(obj.pushToTalkKey, 'pushToTalkKey', 40, 1);
    if (!r.ok) return r;
    out.pushToTalkKey = r.value;
  }
  if ('voiceName' in obj) {
    const r = asBoundedString(obj.voiceName, 'voiceName', 120, 0);
    if (!r.ok) return r;
    out.voiceName = r.value;
  }
  if ('rate' in obj) {
    const r = asNumberInRange(obj.rate, 'rate', 0.5, 2.0);
    if (!r.ok) return r;
    out.rate = r.value;
  }
  if ('pitch' in obj) {
    const r = asNumberInRange(obj.pitch, 'pitch', 0.5, 2.0);
    if (!r.ok) return r;
    out.pitch = r.value;
  }
  if ('sttEngine' in obj) {
    if (typeof obj.sttEngine !== 'string' || !(STT_ENGINE_IDS as readonly string[]).includes(obj.sttEngine)) {
      return { ok: false, error: 'Invalid sttEngine.' };
    }
    if (obj.sttEngine === 'sherpa-onnx') {
      return { ok: false, error: 'Sherpa-ONNX está temporariamente desativado (em preparação).' };
    }
    out.sttEngine = obj.sttEngine as VoiceSettings['sttEngine'];
  }
  if ('sttModelId' in obj) {
    const r = asBoundedString(obj.sttModelId, 'sttModelId', 64, 0);
    if (!r.ok) return r;
    if (r.value && r.value !== 'default') {
      const idCheck = validateVoiceModelId(r.value);
      if (!idCheck.ok) return { ok: false, error: idCheck.error };
      const entry = getCuratedVoiceModel(idCheck.modelId);
      if (!entry || entry.kind !== 'stt') {
        return { ok: false, error: `Modelo STT inválido ou desconhecido: ${idCheck.modelId}.` };
      }
      out.sttModelId = idCheck.modelId;
    } else {
      out.sttModelId = r.value;
    }
  }
  if ('sttLanguageMode' in obj) {
    if (obj.sttLanguageMode !== 'manual' && obj.sttLanguageMode !== 'auto') {
      return { ok: false, error: 'sttLanguageMode must be manual or auto.' };
    }
    out.sttLanguageMode = obj.sttLanguageMode;
  }
  if ('sttQuality' in obj) {
    if (obj.sttQuality !== 'fast' && obj.sttQuality !== 'balanced' && obj.sttQuality !== 'accurate') {
      return { ok: false, error: 'sttQuality must be fast, balanced, or accurate.' };
    }
    out.sttQuality = obj.sttQuality;
  }
  if ('sttDeviceId' in obj) {
    const r = asBoundedString(obj.sttDeviceId, 'sttDeviceId', 160, 0);
    if (!r.ok) return r;
    out.sttDeviceId = r.value;
  }
  if ('ttsEngine' in obj) {
    if (typeof obj.ttsEngine !== 'string' || !(TTS_ENGINE_IDS as readonly string[]).includes(obj.ttsEngine)) {
      return { ok: false, error: 'Invalid ttsEngine.' };
    }
    out.ttsEngine = obj.ttsEngine as VoiceSettings['ttsEngine'];
  }
  if ('ttsModelId' in obj) {
    const r = asBoundedString(obj.ttsModelId, 'ttsModelId', 64, 0);
    if (!r.ok) return r;
    if (r.value && r.value !== 'default') {
      const idCheck = validateVoiceModelId(r.value);
      if (!idCheck.ok) return { ok: false, error: idCheck.error };
      const entry = getCuratedVoiceModel(idCheck.modelId);
      if (!entry || entry.kind !== 'tts') {
        return { ok: false, error: `Modelo TTS inválido ou desconhecido: ${idCheck.modelId}.` };
      }
      out.ttsModelId = idCheck.modelId;
    } else {
      out.ttsModelId = r.value;
    }
  }
  if ('ttsExpressiveness' in obj) {
    const r = asNumberInRange(obj.ttsExpressiveness, 'ttsExpressiveness', 0.0, 1.0);
    if (!r.ok) return r;
    out.ttsExpressiveness = r.value;
  }
  if ('ttsVolume' in obj) {
    const r = asNumberInRange(obj.ttsVolume, 'ttsVolume', 0.0, 1.0);
    if (!r.ok) return r;
    out.ttsVolume = r.value;
  }
  if ('piperNoiseScale' in obj) {
    const r = asNumberInRange(obj.piperNoiseScale, 'piperNoiseScale', 0.1, 1.2);
    if (!r.ok) return r;
    out.piperNoiseScale = r.value;
  }
  if ('piperNoiseWidth' in obj) {
    const r = asNumberInRange(obj.piperNoiseWidth, 'piperNoiseWidth', 0.1, 1.5);
    if (!r.ok) return r;
    out.piperNoiseWidth = r.value;
  }
  if ('piperSentenceSilence' in obj) {
    const r = asNumberInRange(obj.piperSentenceSilence, 'piperSentenceSilence', 0.0, 1.5);
    if (!r.ok) return r;
    out.piperSentenceSilence = r.value;
  }
  if ('piperSpeakerId' in obj) {
    if (obj.piperSpeakerId === null || obj.piperSpeakerId === '') {
      out.piperSpeakerId = null;
    } else if (
      typeof obj.piperSpeakerId === 'number' &&
      Number.isInteger(obj.piperSpeakerId) &&
      obj.piperSpeakerId >= 0 &&
      obj.piperSpeakerId < 10_000
    ) {
      out.piperSpeakerId = obj.piperSpeakerId;
    } else {
      return { ok: false, error: 'piperSpeakerId must be an integer between 0 and 9999, or null.' };
    }
  }
  if ('activeVoiceProfileId' in obj) {
    if (obj.activeVoiceProfileId === null || obj.activeVoiceProfileId === '') {
      out.activeVoiceProfileId = null;
    } else {
      const pidCheck = validateVoiceProfileId(obj.activeVoiceProfileId);
      if (!pidCheck.ok) return { ok: false, error: pidCheck.error };
      out.activeVoiceProfileId = pidCheck.id;
    }
  }
  if ('voiceStudio' in obj) {
    const studioRes = assertPlainObject(obj.voiceStudio);
    if (!studioRes.ok) return { ok: false, error: 'voiceStudio must be an object.' };
    out.voiceStudio = sanitizeAudioProcessingConfig(
      studioRes.value as Partial<VoiceAudioProcessingConfig>
    );
  }
  if ('chatterboxEndpoint' in obj) {
    const cb = validateLocalLoopbackUrl(obj.chatterboxEndpoint, { allowEmpty: true });
    if (!cb.ok) return { ok: false, error: cb.error };
    out.chatterboxEndpoint = cb.endpoint;
  }
  for (const key of [
    'continuousListening',
    'spokenConfirmations',
    'remoteMicEnabled',
    'micKilled',
    'sttUseCpuFallback',
    'ttsUseCpuFallback',
    'voiceCloningConsent',
    'persistTranscripts',
  ] as const) {
    if (key in obj) {
      const r = asBoolean(obj[key], key);
      if (!r.ok) return r;
      out[key] = r.value;
    }
  }
  if (out.sttEngine && out.sttModelId) {
    const compat = validateVoiceModelForEngine(out.sttModelId, out.sttEngine, 'stt');
    if (!compat.ok) return { ok: false, error: compat.error };
  }
  if (out.ttsEngine && out.ttsModelId) {
    const compat = validateVoiceModelForEngine(out.ttsModelId, out.ttsEngine, 'tts');
    if (!compat.ok) return { ok: false, error: compat.error };
  }
  return { ok: true, value: out };
}

export function validateAppearancePatch(raw: unknown): ValidationResult<Partial<AppearanceSettings>> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const allowed = new Set([
    'mode',
    'reducedMotion',
    'showRoutingExplanation',
    'selectedAgentId',
    'colorScheme',
  ]);
  const err = hasForbiddenKeys(res.value, allowed);
  if (err) return { ok: false, error: err };

  const out: Partial<AppearanceSettings> = {};
  if ('mode' in res.value) {
    if (res.value.mode !== 'standard' && res.value.mode !== 'compact' && res.value.mode !== 'fullscreen') {
      return { ok: false, error: 'appearance.mode must be standard, compact, or fullscreen.' };
    }
    out.mode = res.value.mode;
  }
  if ('reducedMotion' in res.value) {
    const r = asBoolean(res.value.reducedMotion, 'reducedMotion');
    if (!r.ok) return r;
    out.reducedMotion = r.value;
  }
  if ('showRoutingExplanation' in res.value) {
    const r = asBoolean(res.value.showRoutingExplanation, 'showRoutingExplanation');
    if (!r.ok) return r;
    out.showRoutingExplanation = r.value;
  }
  if ('selectedAgentId' in res.value) {
    const r = asBoundedString(res.value.selectedAgentId, 'selectedAgentId', 80, 1);
    if (!r.ok) return r;
    if (!/^[a-zA-Z0-9_-]+$/.test(r.value)) {
      return { ok: false, error: 'selectedAgentId contains unsupported characters.' };
    }
    out.selectedAgentId = r.value;
  }
  if ('colorScheme' in res.value) {
    if (res.value.colorScheme !== 'dark' && res.value.colorScheme !== 'light') {
      return { ok: false, error: 'appearance.colorScheme must be dark or light.' };
    }
    out.colorScheme = res.value.colorScheme;
  }
  return { ok: true, value: out };
}

function validateAiConfigPatchObject(
  source: Record<string, unknown>,
  options: { allowFallbackPolicy: boolean }
): ValidationResult<Record<string, unknown>> {
  const allowed = new Set([
    'preferLocal',
    'hardwareAwareRouting',
    'cloudEnabled',
    'requireSensitiveConsent',
    'explainSelection',
    'ollamaUrl',
    'nvidiaBaseUrl',
    'activeLocalModelId',
    'activeCloudModelId',
    'selectionMode',
    'manualModelId',
    'manualProvider',
    'ollamaKeepAlive',
    'defaultContextWindow',
    'ollamaThinkMode',
    'ollamaInitialTimeoutMs',
    'ollamaStallTimeoutMs',
    'ollamaDiagnosticsTimeoutMs',
    ...(options.allowFallbackPolicy ? ['fallbackPolicy'] : []),
  ]);
  const err = hasForbiddenKeys(source, allowed);
  if (err) return { ok: false, error: err };

  const out: Record<string, unknown> = {};
  for (const key of [
    'preferLocal',
    'hardwareAwareRouting',
    'cloudEnabled',
    'requireSensitiveConsent',
    'explainSelection',
  ]) {
    if (key in source) {
      const r = asBoolean(source[key], key);
      if (!r.ok) return r;
      out[key] = r.value;
    }
  }
  if ('ollamaUrl' in source) {
    if (typeof source.ollamaUrl !== 'string') {
      return { ok: false, error: 'ollamaUrl must be a string.' };
    }
    const clean = sanitizeUrl(source.ollamaUrl, '');
    if (!clean) return { ok: false, error: 'ollamaUrl must be a valid http:// or https:// URL.' };
    out.ollamaUrl = clean;
  }
  if ('nvidiaBaseUrl' in source) {
    if (source.nvidiaBaseUrl === null || source.nvidiaBaseUrl === '') {
      out.nvidiaBaseUrl = '';
    } else if (typeof source.nvidiaBaseUrl === 'string') {
      const trimmed = source.nvidiaBaseUrl.trim();
      if (!trimmed) {
        out.nvidiaBaseUrl = '';
      } else {
        const clean = sanitizeUrl(trimmed, '');
        if (!clean) {
          return { ok: false, error: 'nvidiaBaseUrl must be a valid http:// or https:// URL.' };
        }
        out.nvidiaBaseUrl = clean;
      }
    } else {
      return { ok: false, error: 'nvidiaBaseUrl must be a valid URL string or empty.' };
    }
  }
  for (const key of ['activeLocalModelId', 'activeCloudModelId']) {
    if (key in source) {
      const r = asBoundedString(source[key], key, 120, 0);
      if (!r.ok) return r;
      out[key] = r.value;
    }
  }
  if ('selectionMode' in source) {
    if (source.selectionMode !== 'auto' && source.selectionMode !== 'manual') {
      return { ok: false, error: 'selectionMode must be "auto" or "manual".' };
    }
    out.selectionMode = source.selectionMode;
  }
  if ('manualModelId' in source) {
    if (source.manualModelId === null) {
      out.manualModelId = null;
    } else {
      const r = asBoundedString(source.manualModelId, 'manualModelId', 120, 0);
      if (!r.ok) return r;
      out.manualModelId = r.value || null;
    }
  }
  if ('manualProvider' in source) {
    const allowedManualProviders = new Set(['ollama', 'cloud', 'openrouter', 'nvidia', 'gemini']);
    if (
      source.manualProvider !== null &&
      (typeof source.manualProvider !== 'string' ||
        !allowedManualProviders.has(source.manualProvider))
    ) {
      return {
        ok: false,
        error: 'manualProvider must be "ollama", "cloud", "openrouter", "nvidia", "gemini", or null.',
      };
    }
    out.manualProvider = source.manualProvider as
      | 'ollama'
      | 'cloud'
      | 'openrouter'
      | 'nvidia'
      | 'gemini'
      | null;
  }
  if ('ollamaKeepAlive' in source) {
    const r = asBoundedString(source.ollamaKeepAlive, 'ollamaKeepAlive', 24, 1);
    if (!r.ok) return r;
    if (!/^(\d+(s|m|h)?|-1|0)$/i.test(r.value)) {
      return { ok: false, error: 'ollamaKeepAlive must be a duration such as "0", "5m", "15m", or "-1".' };
    }
    out.ollamaKeepAlive = r.value;
  }
  if ('defaultContextWindow' in source) {
    const n = Number(source.defaultContextWindow);
    if (!Number.isFinite(n) || n < 512 || n > 131072) {
      return { ok: false, error: 'defaultContextWindow must be a number between 512 and 131072.' };
    }
    out.defaultContextWindow = Math.trunc(n);
  }
  if ('ollamaThinkMode' in source) {
    if (source.ollamaThinkMode !== 'off' && source.ollamaThinkMode !== 'auto' && source.ollamaThinkMode !== 'on') {
      return { ok: false, error: 'ollamaThinkMode must be "off", "auto", or "on".' };
    }
    out.ollamaThinkMode = source.ollamaThinkMode;
  }
  for (const [key, min, max] of [
    ['ollamaInitialTimeoutMs', 10_000, 600_000],
    ['ollamaStallTimeoutMs', 5_000, 300_000],
    ['ollamaDiagnosticsTimeoutMs', 10_000, 600_000],
  ] as const) {
    if (key in source) {
      const n = Number(source[key]);
      if (!Number.isFinite(n) || n < min || n > max) {
        return { ok: false, error: `${key} must be a number between ${min} and ${max}.` };
      }
      out[key] = Math.trunc(n);
    }
  }
  if (options.allowFallbackPolicy && 'fallbackPolicy' in source) {
    if (
      source.fallbackPolicy !== 'local-only' &&
      source.fallbackPolicy !== 'local-then-cloud' &&
      source.fallbackPolicy !== 'cloud-only'
    ) {
      return {
        ok: false,
        error: 'fallbackPolicy must be "local-only", "local-then-cloud", or "cloud-only".',
      };
    }
    out.fallbackPolicy = source.fallbackPolicy;
  }
  return { ok: true, value: out };
}

export function validateRoutingConfigPatch(raw: unknown): ValidationResult<Record<string, unknown>> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  return validateAiConfigPatchObject(res.value, { allowFallbackPolicy: false });
}

export function validateAgentUpdate(raw: unknown): ValidationResult<Partial<AgentProfile>> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const allowed = new Set([
    'name',
    'role',
    'specialization',
    'description',
    'systemPrompt',
    'modelId',
    'sharedContextEnabled',
    'tools',
    'enabled',
    'timeoutMs',
    'maxIterations',
    'maxTokens',
    'contextWindow',
  ]);
  const err = hasForbiddenKeys(res.value, allowed);
  if (err) return { ok: false, error: err };

  const out: Partial<AgentProfile> = {};
  if ('name' in res.value) {
    const r = asBoundedString(res.value.name, 'name', 80, 1);
    if (!r.ok) return r;
    out.name = r.value;
  }
  if ('role' in res.value) {
    const r = asBoundedString(res.value.role, 'role', 100, 1);
    if (!r.ok) return r;
    out.role = r.value;
  }
  if ('specialization' in res.value) {
    const r = asBoundedString(res.value.specialization, 'specialization', 60, 1);
    if (!r.ok) return r;
    out.specialization = r.value;
  }
  if ('description' in res.value) {
    const r = asBoundedString(res.value.description, 'description', 500, 0);
    if (!r.ok) return r;
    out.description = r.value;
  }
  if ('systemPrompt' in res.value) {
    const r = asBoundedString(res.value.systemPrompt, 'systemPrompt', 2000, 0);
    if (!r.ok) return r;
    out.systemPrompt = r.value;
  }
  if ('modelId' in res.value) {
    const r = asBoundedString(res.value.modelId, 'modelId', 120, 1);
    if (!r.ok) return r;
    out.modelId = r.value;
  }
  if ('sharedContextEnabled' in res.value) {
    const r = asBoolean(res.value.sharedContextEnabled, 'sharedContextEnabled');
    if (!r.ok) return r;
    out.sharedContextEnabled = r.value;
  }
  if ('enabled' in res.value) {
    const r = asBoolean(res.value.enabled, 'enabled');
    if (!r.ok) return r;
    out.enabled = r.value;
  }
  if ('timeoutMs' in res.value) {
    const r = asNumberInRange(res.value.timeoutMs, 'timeoutMs', 1000, 120_000);
    if (!r.ok) return r;
    out.timeoutMs = Math.round(r.value);
  }
  if ('maxIterations' in res.value) {
    const r = asNumberInRange(res.value.maxIterations, 'maxIterations', 1, 12);
    if (!r.ok) return r;
    out.maxIterations = Math.trunc(r.value);
  }
  if ('maxTokens' in res.value) {
    const r = asNumberInRange(res.value.maxTokens, 'maxTokens', 128, 32_768);
    if (!r.ok) return r;
    out.maxTokens = Math.trunc(r.value);
  }
  if ('contextWindow' in res.value) {
    const r = asNumberInRange(res.value.contextWindow, 'contextWindow', 1024, 131_072);
    if (!r.ok) return r;
    out.contextWindow = Math.trunc(r.value);
  }
  if ('tools' in res.value) {
    const r = asStringArray(res.value.tools, 'tools', 25, 60);
    if (!r.ok) return r;
    out.tools = r.value;
  }
  return { ok: true, value: out };
}

export function validateMemoryUpdate(raw: unknown): ValidationResult<Partial<MemoryItem>> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const allowed = new Set(['title', 'content', 'category', 'tags', 'localOnly', 'retentionDays']);
  const err = hasForbiddenKeys(res.value, allowed);
  if (err) return { ok: false, error: err };

  const out: Partial<MemoryItem> = {};
  if ('title' in res.value) {
    const r = asBoundedString(res.value.title, 'title', 160, 1);
    if (!r.ok) return r;
    out.title = r.value;
  }
  if ('content' in res.value) {
    const r = asBoundedString(res.value.content, 'content', 10_000, 1);
    if (!r.ok) return r;
    out.content = r.value;
  }
  if ('category' in res.value) {
    const valid = new Set(['short-term', 'long-term', 'preference', 'project', 'important']);
    if (typeof res.value.category !== 'string' || !valid.has(res.value.category)) {
      return { ok: false, error: 'Invalid memory category.' };
    }
    out.category = res.value.category as MemoryItem['category'];
  }
  if ('tags' in res.value) {
    const r = asStringArray(res.value.tags, 'tags', 30, 50);
    if (!r.ok) return r;
    out.tags = r.value;
  }
  if ('localOnly' in res.value) {
    const r = asBoolean(res.value.localOnly, 'localOnly');
    if (!r.ok) return r;
    out.localOnly = r.value;
  }
  if ('retentionDays' in res.value) {
    const r = asNumberInRange(res.value.retentionDays, 'retentionDays', 1, 3650);
    if (!r.ok) return r;
    out.retentionDays = Math.trunc(r.value);
  }
  return { ok: true, value: out };
}

export function validateMemoryImportItem(raw: unknown): ValidationResult<{
  id?: string;
  title: string;
  content: string;
  category: MemoryItem['category'];
  tags: string[];
  localOnly: boolean;
  retentionDays: number;
  createdAt: string;
}> {
  const res = assertPlainObject(raw, 'Memory item');
  if (!res.ok) return res;
  const allowed = new Set(['id', 'title', 'content', 'category', 'tags', 'localOnly', 'retentionDays', 'createdAt', 'updatedAt']);
  const err = hasForbiddenKeys(res.value, allowed);
  if (err) return { ok: false, error: err };

  const title = asBoundedString(res.value.title, 'title', 160, 1);
  if (!title.ok) return title;
  const content = asBoundedString(res.value.content, 'content', 10_000, 1);
  if (!content.ok) return content;

  const validCats = new Set(['short-term', 'long-term', 'preference', 'project', 'important']);
  const cat =
    typeof res.value.category === 'string' && validCats.has(res.value.category)
      ? (res.value.category as MemoryItem['category'])
      : 'long-term';
  const tagsRes: ValidationResult<string[]> =
    res.value.tags === undefined
      ? { ok: true, value: [] }
      : asStringArray(res.value.tags, 'tags', 30, 50);
  if (!tagsRes.ok) return tagsRes;

  const localOnly = typeof res.value.localOnly === 'boolean' ? res.value.localOnly : true;
  const retentionDays =
    typeof res.value.retentionDays === 'number' && Number.isFinite(res.value.retentionDays)
      ? Math.max(1, Math.min(3650, Math.trunc(res.value.retentionDays)))
      : 365;
  let id: string | undefined;
  if (res.value.id !== undefined) {
    const idRes = validateIdentifier(res.value.id, 'memory id');
    if (!idRes.ok) return idRes;
    id = idRes.value;
  }
  const createdAt =
    typeof res.value.createdAt === 'string' && Number.isFinite(Date.parse(res.value.createdAt))
      ? res.value.createdAt
      : new Date().toISOString();

  return {
    ok: true,
    value: { id, title: title.value, content: content.value, category: cat, tags: tagsRes.value, localOnly, retentionDays, createdAt },
  };
}

export function validateAutomationUpdate(raw: unknown): ValidationResult<Partial<AutomationWorkflow>> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  // Explicitly disallow mutating id, runCount, lastRunAt, category, or nodes (which contain L2/L3 approval levels)
  const allowed = new Set(['name', 'description', 'trigger', 'voiceTrigger', 'enabled', 'paused', 'errorHandling']);
  const err = hasForbiddenKeys(res.value, allowed);
  if (err) return { ok: false, error: err };

  const out: Partial<AutomationWorkflow> = {};
  if ('name' in res.value) {
    const r = asBoundedString(res.value.name, 'name', 100, 1);
    if (!r.ok) return r;
    out.name = r.value;
  }
  if ('description' in res.value) {
    const r = asBoundedString(res.value.description, 'description', 500, 0);
    if (!r.ok) return r;
    out.description = r.value;
  }
  if ('trigger' in res.value) {
    const r = asBoundedString(res.value.trigger, 'trigger', 120, 1);
    if (!r.ok) return r;
    out.trigger = r.value;
  }
  if ('voiceTrigger' in res.value) {
    const r = asBoundedString(res.value.voiceTrigger, 'voiceTrigger', 80, 0);
    if (!r.ok) return r;
    out.voiceTrigger = r.value;
  }
  if ('enabled' in res.value) {
    const r = asBoolean(res.value.enabled, 'enabled');
    if (!r.ok) return r;
    out.enabled = r.value;
  }
  if ('paused' in res.value) {
    const r = asBoolean(res.value.paused, 'paused');
    if (!r.ok) return r;
    out.paused = r.value;
  }
  if ('errorHandling' in res.value) {
    const allowedErr = new Set(['halt', 'notify-and-continue', 'retry-once']);
    if (typeof res.value.errorHandling !== 'string' || !allowedErr.has(res.value.errorHandling)) {
      return { ok: false, error: 'Invalid errorHandling mode.' };
    }
    out.errorHandling = res.value.errorHandling as AutomationWorkflow['errorHandling'];
  }
  return { ok: true, value: out };
}

export function validateDeviceUpdate(raw: unknown): ValidationResult<{
  status?: PairedDevice['status'];
  networkMode?: NetworkMode;
  permissions?: Partial<PairedDevice['permissions']>;
}> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const err = hasForbiddenKeys(res.value, new Set(['status', 'networkMode', 'permissions']));
  if (err) return { ok: false, error: err };

  const out: {
    status?: PairedDevice['status'];
    networkMode?: NetworkMode;
    permissions?: Partial<PairedDevice['permissions']>;
  } = {};

  if ('status' in res.value) {
    const valid = new Set(['connected', 'disconnected', 'revoked']);
    if (typeof res.value.status !== 'string' || !valid.has(res.value.status)) {
      return { ok: false, error: 'Invalid device status.' };
    }
    out.status = res.value.status as PairedDevice['status'];
  }
  if ('networkMode' in res.value) {
    const valid = new Set(['local-wifi', 'wireguard-tailscale', 'usb-diagnostic']);
    if (typeof res.value.networkMode !== 'string' || !valid.has(res.value.networkMode)) {
      return { ok: false, error: 'Invalid networkMode.' };
    }
    out.networkMode = res.value.networkMode as NetworkMode;
  }
  if ('permissions' in res.value) {
    const pRes = assertPlainObject(res.value.permissions, 'permissions');
    if (!pRes.ok) return pRes;
    const pKeys = new Set([
      'remoteCommands',
      'approvals',
      'notifications',
      'fileTransfer',
      'remoteMic',
      'mediaControls',
      'locationOnRequest',
    ]);
    const pErr = hasForbiddenKeys(pRes.value, pKeys);
    if (pErr) return { ok: false, error: pErr };
    const perms: Partial<PairedDevice['permissions']> = {};
    for (const [k, v] of Object.entries(pRes.value)) {
      const bRes = asBoolean(v, `permissions.${k}`);
      if (!bRes.ok) return bRes;
      (perms as Record<string, boolean>)[k] = bRes.value;
    }
    out.permissions = perms;
  }
  return { ok: true, value: out };
}

export function validateIntegrationUpdate(raw: unknown): ValidationResult<{
  connected?: boolean;
}> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  // Disallow mutating id, name, category, description, endpoint, maxPermissionLevel, tools, lastCheck, healthStatus
  const err = hasForbiddenKeys(res.value, new Set(['connected']));
  if (err) return { ok: false, error: err };

  const out: { connected?: boolean } = {};
  if ('connected' in res.value) {
    const b = asBoolean(res.value.connected, 'connected');
    if (!b.ok) return b;
    out.connected = b.value;
  }
  return { ok: true, value: out };
}

export function validateTaskUpdate(raw: unknown): ValidationResult<Partial<TaskItem>> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const err = hasForbiddenKeys(res.value, new Set(['title', 'priority', 'completed', 'category', 'dueAt', 'syncedToAndroid']));
  if (err) return { ok: false, error: err };

  const out: Partial<TaskItem> = {};
  if ('title' in res.value) {
    const r = asBoundedString(res.value.title, 'title', 200, 1);
    if (!r.ok) return r;
    out.title = r.value;
  }
  if ('priority' in res.value) {
    if (res.value.priority !== 'high' && res.value.priority !== 'medium' && res.value.priority !== 'low') {
      return { ok: false, error: 'priority must be high, medium, or low.' };
    }
    out.priority = res.value.priority;
  }
  if ('completed' in res.value) {
    const r = asBoolean(res.value.completed, 'completed');
    if (!r.ok) return r;
    out.completed = r.value;
  }
  if ('syncedToAndroid' in res.value) {
    const r = asBoolean(res.value.syncedToAndroid, 'syncedToAndroid');
    if (!r.ok) return r;
    out.syncedToAndroid = r.value;
  }
  if ('category' in res.value) {
    const r = asBoundedString(res.value.category, 'category', 60, 1);
    if (!r.ok) return r;
    out.category = r.value;
  }
  if ('dueAt' in res.value) {
    if (res.value.dueAt === null || res.value.dueAt === '') {
      out.dueAt = undefined;
    } else {
      const r = asBoundedString(res.value.dueAt, 'dueAt', 64, 1);
      if (!r.ok) return r;
      out.dueAt = r.value;
    }
  }
  return { ok: true, value: out };
}

export function validateMediaUpdate(raw: unknown): ValidationResult<Partial<MediaState>> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const allowed = new Set(['source', 'title', 'artist', 'playing', 'masterVolume', 'appVolumes']);
  const err = hasForbiddenKeys(res.value, allowed);
  if (err) return { ok: false, error: err };

  const out: Partial<MediaState> = {};
  if ('source' in res.value) {
    if (res.value.source !== 'Spotify' && res.value.source !== 'YouTube' && res.value.source !== 'Local') {
      return { ok: false, error: 'media.source must be Spotify, YouTube, or Local.' };
    }
    out.source = res.value.source;
  }
  if ('title' in res.value) {
    const r = asBoundedString(res.value.title, 'title', 160, 0);
    if (!r.ok) return r;
    out.title = r.value;
  }
  if ('artist' in res.value) {
    const r = asBoundedString(res.value.artist, 'artist', 160, 0);
    if (!r.ok) return r;
    out.artist = r.value;
  }
  if ('playing' in res.value) {
    const r = asBoolean(res.value.playing, 'playing');
    if (!r.ok) return r;
    out.playing = r.value;
  }
  if ('masterVolume' in res.value) {
    const r = asNumberInRange(res.value.masterVolume, 'masterVolume', 0, 100);
    if (!r.ok) return r;
    out.masterVolume = Math.round(r.value);
  }
  if ('appVolumes' in res.value) {
    const av = assertPlainObject(res.value.appVolumes, 'appVolumes');
    if (!av.ok) return av;
    const volumes: Record<string, number> = {};
    const keys = Object.keys(av.value);
    if (keys.length > 30) return { ok: false, error: 'Too many entries in appVolumes.' };
    for (const k of keys) {
      if (k.length > 60) return { ok: false, error: 'Invalid app name in appVolumes.' };
      const r = asNumberInRange(av.value[k], `appVolumes.${k}`, 0, 100);
      if (!r.ok) return r;
      volumes[k] = Math.round(r.value);
    }
    out.appVolumes = volumes;
  }
  return { ok: true, value: out };
}

export function validatePermissionRuleUpdate(raw: unknown): ValidationResult<{
  level?: PermissionLevel;
  autoExecute?: boolean;
}> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const err = hasForbiddenKeys(res.value, new Set(['level', 'autoExecute']));
  if (err) return { ok: false, error: err };

  const out: { level?: PermissionLevel; autoExecute?: boolean } = {};
  if ('level' in res.value) {
    if (
      typeof res.value.level !== 'number' ||
      !Number.isInteger(res.value.level) ||
      res.value.level < 0 ||
      res.value.level > 3
    ) {
      return { ok: false, error: 'level must be an integer between 0 and 3.' };
    }
    out.level = res.value.level as PermissionLevel;
  }
  if ('autoExecute' in res.value) {
    const r = asBoolean(res.value.autoExecute, 'autoExecute');
    if (!r.ok) return r;
    out.autoExecute = r.value;
  }
  return { ok: true, value: out };
}

export function validateMemoryNodeUpdate(raw: unknown): ValidationResult<Record<string, unknown>> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  // Disallow spoofing id, sources, learnedAt, updatedAt, supersedesId, evidenceCount
  const allowed = new Set([
    'name',
    'canonicalKey',
    'aliases',
    'description',
    'entityType',
    'memoryKind',
    'projectKey',
    'properties',
    'status',
    'privacy',
    'confidence',
    'tags',
    'isCurrent',
    'validTo',
    'freshnessDays',
  ]);
  const err = hasForbiddenKeys(res.value, allowed);
  if (err) return { ok: false, error: err };

  const out: Record<string, unknown> = {};
  const obj = res.value;
  if ('name' in obj) {
    const r = asBoundedString(obj.name, 'name', 160, 1);
    if (!r.ok) return r;
    out.name = r.value;
  }
  if ('canonicalKey' in obj) {
    const r = asBoundedString(obj.canonicalKey, 'canonicalKey', 180, 1);
    if (!r.ok) return r;
    out.canonicalKey = r.value;
  }
  if ('description' in obj) {
    const r = asBoundedString(obj.description, 'description', 10_000, 0);
    if (!r.ok) return r;
    out.description = r.value;
  }
  if ('aliases' in obj) {
    const r = asStringArray(obj.aliases, 'aliases', 30, 100);
    if (!r.ok) return r;
    out.aliases = r.value;
  }
  if ('tags' in obj) {
    const r = asStringArray(obj.tags, 'tags', 40, 60);
    if (!r.ok) return r;
    out.tags = r.value;
  }
  if ('entityType' in obj) {
    const valid = new Set([
      'user', 'person', 'device', 'application', 'project', 'technology', 'agent', 'preference',
      'routine', 'procedure', 'event', 'task', 'document', 'concept', 'source', 'research_finding',
      'location', 'fact',
    ]);
    if (typeof obj.entityType !== 'string' || !valid.has(obj.entityType)) {
      return { ok: false, error: 'Invalid entityType.' };
    }
    out.entityType = obj.entityType;
  }
  if ('memoryKind' in obj) {
    const valid = new Set(['episodic', 'semantic', 'procedural', 'preference', 'project', 'working']);
    if (typeof obj.memoryKind !== 'string' || !valid.has(obj.memoryKind)) {
      return { ok: false, error: 'Invalid memoryKind.' };
    }
    out.memoryKind = obj.memoryKind;
  }
  if ('status' in obj) {
    const valid = new Set(['confirmed', 'inferred', 'temporary', 'uncertain', 'outdated', 'external_research']);
    if (typeof obj.status !== 'string' || !valid.has(obj.status)) {
      return { ok: false, error: 'Invalid node status.' };
    }
    out.status = obj.status;
  }
  if ('privacy' in obj) {
    const valid = new Set(['personal', 'project', 'external', 'sensitive']);
    if (typeof obj.privacy !== 'string' || !valid.has(obj.privacy)) {
      return { ok: false, error: 'Invalid node privacy class.' };
    }
    out.privacy = obj.privacy;
  }
  if ('projectKey' in obj) {
    if (obj.projectKey === null) {
      out.projectKey = null;
    } else {
      const r = asBoundedString(obj.projectKey, 'projectKey', 120, 0);
      if (!r.ok) return r;
      out.projectKey = r.value || null;
    }
  }
  if ('confidence' in obj) {
    const r = asNumberInRange(obj.confidence, 'confidence', 0, 1);
    if (!r.ok) return r;
    out.confidence = r.value;
  }
  if ('isCurrent' in obj) {
    const r = asBoolean(obj.isCurrent, 'isCurrent');
    if (!r.ok) return r;
    out.isCurrent = r.value;
  }
  if ('validTo' in obj) {
    if (obj.validTo === null) {
      out.validTo = null;
    } else if (typeof obj.validTo === 'string' && Number.isFinite(Date.parse(obj.validTo))) {
      out.validTo = obj.validTo;
    } else {
      return { ok: false, error: 'validTo must be null or a valid ISO timestamp.' };
    }
  }
  if ('freshnessDays' in obj) {
    if (obj.freshnessDays === null) {
      out.freshnessDays = null;
    } else {
      const r = asNumberInRange(obj.freshnessDays, 'freshnessDays', 1, 3650);
      if (!r.ok) return r;
      out.freshnessDays = Math.round(r.value);
    }
  }
  if ('properties' in obj) {
    const pRes = assertPlainObject(obj.properties, 'properties');
    if (!pRes.ok) return pRes;
    const entries = Object.entries(pRes.value);
    if (entries.length > 40) return { ok: false, error: 'Too many properties on memory node.' };
    const cleanProps: Record<string, string | number | boolean | null> = {};
    for (const [k, v] of entries) {
      if (k.length > 60) return { ok: false, error: 'Property key too long.' };
      if (v === null) {
        cleanProps[k] = null;
      } else if (typeof v === 'boolean') {
        cleanProps[k] = v;
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        cleanProps[k] = v;
      } else if (typeof v === 'string' && v.length <= 500) {
        cleanProps[k] = v;
      } else {
        return { ok: false, error: `Invalid property value for "${k}".` };
      }
    }
    out.properties = cleanProps;
  }
  return { ok: true, value: out };
}

export function validateOnboardingBody(raw: unknown): ValidationResult<{
  skipped?: boolean;
  language?: JarvisConfig['language'];
  measurementSystem?: 'metric' | 'imperial';
  ollamaUrl?: string;
  preferLocal?: boolean;
  cloudEnabled?: boolean;
  hardwareAwareRouting?: boolean;
  lanDiscoveryAuthorized?: boolean;
  externalIntegrationsAuthorized?: boolean;
}> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const allowed = new Set([
    'skipped',
    'language',
    'measurementSystem',
    'ollamaUrl',
    'preferLocal',
    'cloudEnabled',
    'hardwareAwareRouting',
    'lanDiscoveryAuthorized',
    'externalIntegrationsAuthorized',
  ]);
  const err = hasForbiddenKeys(res.value, allowed);
  if (err) return { ok: false, error: err };

  const out: {
    skipped?: boolean;
    language?: JarvisConfig['language'];
    measurementSystem?: 'metric' | 'imperial';
    ollamaUrl?: string;
    preferLocal?: boolean;
    cloudEnabled?: boolean;
    hardwareAwareRouting?: boolean;
    lanDiscoveryAuthorized?: boolean;
    externalIntegrationsAuthorized?: boolean;
  } = {};
  const obj = res.value;
  for (const key of [
    'skipped',
    'preferLocal',
    'cloudEnabled',
    'hardwareAwareRouting',
    'lanDiscoveryAuthorized',
    'externalIntegrationsAuthorized',
  ] as const) {
    if (key in obj) {
      const r = asBoolean(obj[key], key);
      if (!r.ok) return r;
      out[key] = r.value;
    }
  }
  if ('language' in obj) {
    const valid = new Set(['pt-PT', 'en-GB', 'en-US', 'es-ES', 'fr-FR']);
    if (typeof obj.language !== 'string' || !valid.has(obj.language)) {
      return { ok: false, error: 'Unsupported language code.' };
    }
    out.language = obj.language as JarvisConfig['language'];
  }
  if ('measurementSystem' in obj) {
    if (obj.measurementSystem !== 'metric' && obj.measurementSystem !== 'imperial') {
      return { ok: false, error: 'measurementSystem must be metric or imperial.' };
    }
    out.measurementSystem = obj.measurementSystem;
  }
  if ('ollamaUrl' in obj && obj.ollamaUrl !== '') {
    if (typeof obj.ollamaUrl !== 'string') {
      return { ok: false, error: 'ollamaUrl must be a string.' };
    }
    const clean = sanitizeUrl(obj.ollamaUrl, '');
    if (!clean) return { ok: false, error: 'ollamaUrl must be a valid http:// or https:// URL.' };
    out.ollamaUrl = clean;
  }
  return { ok: true, value: out };
}

export function validateOrchestratorRunBody(raw: unknown): ValidationResult<{
  prompt: string;
  source?: 'desktop' | 'android' | 'voice';
  preferredAgentId?: string;
  consentToken?: string;
  consentDenied?: boolean;
  projectKey?: string;
  useLlmPlanner?: boolean;
}> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const err = hasForbiddenKeys(
    res.value,
    new Set([
      'prompt',
      'source',
      'preferredAgentId',
      'consentToken',
      'consentDenied',
      'projectKey',
      'useLlmPlanner',
    ])
  );
  if (err) return { ok: false, error: err };

  const promptRes = asBoundedString(res.value.prompt, 'prompt', 8000, 1);
  if (!promptRes.ok) return promptRes;

  const out: {
    prompt: string;
    source?: 'desktop' | 'android' | 'voice';
    preferredAgentId?: string;
    consentToken?: string;
    consentDenied?: boolean;
    projectKey?: string;
    useLlmPlanner?: boolean;
  } = { prompt: promptRes.value };

  if ('source' in res.value) {
    if (res.value.source !== 'desktop' && res.value.source !== 'android' && res.value.source !== 'voice') {
      return { ok: false, error: 'source must be desktop, android, or voice.' };
    }
    out.source = res.value.source;
  }
  if ('preferredAgentId' in res.value && res.value.preferredAgentId !== undefined) {
    const idRes = validateIdentifier(res.value.preferredAgentId, 'preferredAgentId');
    if (!idRes.ok) return idRes;
    out.preferredAgentId = idRes.value;
  }
  if ('consentToken' in res.value && res.value.consentToken !== undefined) {
    const tokRes = asBoundedString(res.value.consentToken, 'consentToken', 256, 1);
    if (!tokRes.ok) return tokRes;
    out.consentToken = tokRes.value;
  }
  if ('consentDenied' in res.value) {
    const bRes = asBoolean(res.value.consentDenied, 'consentDenied');
    if (!bRes.ok) return bRes;
    out.consentDenied = bRes.value;
  }
  if ('useLlmPlanner' in res.value) {
    const bRes = asBoolean(res.value.useLlmPlanner, 'useLlmPlanner');
    if (!bRes.ok) return bRes;
    out.useLlmPlanner = bRes.value;
  }
  if ('projectKey' in res.value && res.value.projectKey !== undefined) {
    const pkRes = asBoundedString(res.value.projectKey, 'projectKey', 120, 1);
    if (!pkRes.ok) return pkRes;
    out.projectKey = pkRes.value;
  }
  return { ok: true, value: out };
}

export function validateUncertainResolutionBody(raw: unknown): ValidationResult<{
  resolution: 'confirmed-applied' | 'confirmed-not-applied' | 'dismissed';
  note?: string;
}> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const err = hasForbiddenKeys(res.value, new Set(['resolution', 'note']));
  if (err) return { ok: false, error: err };

  const resolution = res.value.resolution;
  if (
    resolution !== 'confirmed-applied' &&
    resolution !== 'confirmed-not-applied' &&
    resolution !== 'dismissed'
  ) {
    return {
      ok: false,
      error: 'resolution must be confirmed-applied, confirmed-not-applied, or dismissed.',
    };
  }

  let note: string | undefined;
  if (res.value.note !== undefined) {
    const nRes = asBoundedString(res.value.note, 'note', 500, 0);
    if (!nRes.ok) return nRes;
    note = nRes.value || undefined;
  }

  return { ok: true, value: { resolution, ...(note ? { note } : {}) } };
}

export function validateMcpServerCreateBody(raw: unknown): ValidationResult<{
  id?: string;
  name: string;
  transport: 'http' | 'stdio';
  endpoint?: string;
  command?: string;
  args?: string[];
  envKeys?: string[];
  bearerToken?: string;
  timeoutMs?: number;
  allowedToolNames?: string[];
}> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const err = hasForbiddenKeys(
    res.value,
    new Set([
      'id',
      'name',
      'transport',
      'endpoint',
      'command',
      'args',
      'envKeys',
      'bearerToken',
      'timeoutMs',
      'allowedToolNames',
    ])
  );
  if (err) return { ok: false, error: err };

  let id: string | undefined;
  if (res.value.id !== undefined) {
    const idRes = validateIdentifier(res.value.id, 'mcp server id');
    if (!idRes.ok) return idRes;
    if (!/^[a-z0-9][a-z0-9._-]{1,48}$/i.test(idRes.value)) {
      return { ok: false, error: 'MCP server id must be 2..49 alphanumeric/._- characters.' };
    }
    id = idRes.value.toLowerCase();
  }

  const nameRes = asBoundedString(res.value.name, 'name', 80, 1);
  if (!nameRes.ok) return nameRes;

  const transport = res.value.transport;
  if (transport !== 'http' && transport !== 'stdio') {
    return { ok: false, error: 'transport must be "http" or "stdio".' };
  }

  let endpoint: string | undefined;
  if (res.value.endpoint !== undefined) {
    const eRes = asBoundedString(res.value.endpoint, 'endpoint', 500, 1);
    if (!eRes.ok) return eRes;
    endpoint = eRes.value;
  }

  let command: string | undefined;
  if (res.value.command !== undefined) {
    const cRes = asBoundedString(res.value.command, 'command', 160, 1);
    if (!cRes.ok) return cRes;
    command = cRes.value;
  }

  let args: string[] | undefined;
  if (res.value.args !== undefined) {
    const aRes = asStringArray(res.value.args, 'args', 16, 200);
    if (!aRes.ok) return aRes;
    args = aRes.value;
  }

  let envKeys: string[] | undefined;
  if (res.value.envKeys !== undefined) {
    const evRes = asStringArray(res.value.envKeys, 'envKeys', 16, 80);
    if (!evRes.ok) return evRes;
    for (const k of evRes.value) {
      if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) {
        return { ok: false, error: `Invalid environment variable key "${k}".` };
      }
    }
    envKeys = evRes.value;
  }

  let bearerToken: string | undefined;
  if (res.value.bearerToken !== undefined) {
    const btRes = asBoundedString(res.value.bearerToken, 'bearerToken', 512, 1);
    if (!btRes.ok) return btRes;
    bearerToken = btRes.value;
  }

  let timeoutMs: number | undefined;
  if (res.value.timeoutMs !== undefined) {
    const tRes = asNumberInRange(res.value.timeoutMs, 'timeoutMs', 500, 30_000);
    if (!tRes.ok) return tRes;
    timeoutMs = Math.round(tRes.value);
  }

  let allowedToolNames: string[] | undefined;
  if (res.value.allowedToolNames !== undefined) {
    const atRes = asStringArray(res.value.allowedToolNames, 'allowedToolNames', 40, 80);
    if (!atRes.ok) return atRes;
    allowedToolNames = atRes.value;
  }

  if (transport === 'http' && !endpoint) {
    return { ok: false, error: 'HTTP MCP server requires an endpoint URL.' };
  }
  if (transport === 'stdio' && !command) {
    return { ok: false, error: 'stdio MCP server requires an allowlisted command.' };
  }

  return {
    ok: true,
    value: {
      ...(id ? { id } : {}),
      name: nameRes.value,
      transport,
      ...(endpoint ? { endpoint } : {}),
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      ...(envKeys ? { envKeys } : {}),
      ...(bearerToken ? { bearerToken } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(allowedToolNames ? { allowedToolNames } : {}),
    },
  };
}

export function validateMcpServerToggleBody(raw: unknown): ValidationResult<{
  enabled: boolean;
}> {
  const res = assertPlainObject(raw);
  if (!res.ok) return res;
  const err = hasForbiddenKeys(res.value, new Set(['enabled']));
  if (err) return { ok: false, error: err };
  const enabledRes = asBoolean(res.value.enabled, 'enabled');
  if (!enabledRes.ok) return enabledRes;
  return { ok: true, value: { enabled: enabledRes.value } };
}


