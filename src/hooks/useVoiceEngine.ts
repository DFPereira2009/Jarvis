import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeWakeWord } from '../shared/core';
import type { JarvisState, VoiceSettings } from '../shared/types';
import {
  getDefaultSttModelForEngine,
  getDefaultTtsModelForLanguage,
  validateVoiceModelForEngine,
} from '../shared/voiceCatalog';
import { MAX_VOICE_AUDIO_DURATION_SECONDS } from '../shared/voiceWav';
import { convertAudioBlobToWhisperWav } from '../utils/audioToWav';
import { apiFetch } from '../utils/apiClient';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  }
}

export interface AudioInputDeviceOption {
  deviceId: string;
  label: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Falha ao ler áudio.'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export function useVoiceEngine(
  settings: VoiceSettings | undefined,
  onCommand: (commandText: string) => void
) {
  const [voiceState, setVoiceState] = useState<JarvisState>('IDLE');
  const [transcript, setTranscript] = useState('');
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [audioDevices, setAudioDevices] = useState<AudioInputDeviceOption[]>([]);
  const [audioLevel, setAudioLevel] = useState(0);

  const mountedRef = useRef(true);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordingTimerRef = useRef<number | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const activeSttRequestIdRef = useRef<string | null>(null);
  const activeTtsRequestIdRef = useRef<string | null>(null);
  const activeAudioElRef = useRef<HTMLAudioElement | null>(null);
  const activeAudioUrlRef = useRef<string | null>(null);
  const sttAbortRef = useRef<AbortController | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const startingRecordingRef = useRef(false);
  const recordingAttemptSeqRef = useRef(0);
  const onCommandRef = useRef(onCommand);
  const settingsRef = useRef(settings);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onCommandRef.current = onCommand;
  }, [onCommand]);

  useEffect(() => {
    settingsRef.current = settings;
    if (activeAudioElRef.current) {
      activeAudioElRef.current.volume = Math.max(0, Math.min(1, settings?.ttsVolume ?? 1.0));
    }
  }, [settings]);

  const supportedWebSpeechStt =
    typeof window !== 'undefined' &&
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const supportedOfflineCapture =
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia);
  const supportedStt = supportedWebSpeechStt || supportedOfflineCapture;
  const supportedTts = typeof window !== 'undefined' && 'speechSynthesis' in window;

  useEffect(() => {
    if (!supportedTts) return;
    const loadVoices = () => {
      if (!mountedRef.current) return;
      setAvailableVoices(window.speechSynthesis.getVoices());
    };
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, [supportedTts]);

  const refreshAudioDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [] as AudioInputDeviceOption[];
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const mics = all
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Microfone ${idx + 1}`,
        }));
      if (mountedRef.current) setAudioDevices(mics);
      return mics;
    } catch {
      return [] as AudioInputDeviceOption[];
    }
  }, []);

  const clearRecordingTimer = useCallback(() => {
    if (recordingTimerRef.current !== null) {
      window.clearTimeout(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
  }, []);

  const cleanupMediaStream = useCallback(() => {
    clearRecordingTimer();
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      mediaStreamRef.current = null;
    }
  }, [clearRecordingTimer]);

  const cleanupAudioElement = useCallback(() => {
    if (activeAudioElRef.current) {
      try {
        activeAudioElRef.current.pause();
        activeAudioElRef.current.onended = null;
        activeAudioElRef.current.onerror = null;
        activeAudioElRef.current.src = '';
      } catch {
        // ignore
      }
      activeAudioElRef.current = null;
    }
    if (activeAudioUrlRef.current) {
      try {
        URL.revokeObjectURL(activeAudioUrlRef.current);
      } catch {
        // ignore
      }
      activeAudioUrlRef.current = null;
    }
  }, []);

  const cancelTranscription = useCallback(() => {
    if (sttAbortRef.current) {
      sttAbortRef.current.abort();
      sttAbortRef.current = null;
    }
    const reqId = activeSttRequestIdRef.current;
    activeSttRequestIdRef.current = null;
    if (reqId) {
      void apiFetch('/api/voice/stt/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: reqId }),
      }).catch(() => {});
    }
    if (mountedRef.current) {
      setAudioLevel(0);
      setVoiceState((prev) => (prev === 'PROCESSING' ? 'IDLE' : prev));
    }
  }, []);

  const abortRecordingWithoutDispatch = useCallback(() => {
    recordingAttemptSeqRef.current += 1;
    startingRecordingRef.current = false;
    clearRecordingTimer();
    audioChunksRef.current = [];
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      // Detach handlers BEFORE stop() so unmount/cancel never triggers transcription or command execution.
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      mediaRecorderRef.current = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
    }
    cleanupMediaStream();
  }, [cleanupMediaStream, clearRecordingTimer]);

  const stopListening = useCallback(() => {
    recordingAttemptSeqRef.current += 1;
    startingRecordingRef.current = false;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      clearRecordingTimer();
      try {
        mediaRecorderRef.current.stop();
      } catch {
        abortRecordingWithoutDispatch();
      }
      return;
    }
    const rec = recognitionRef.current;
    if (rec) {
      rec.onend = null;
      rec.onresult = null;
      rec.onerror = null;
      recognitionRef.current = null;
      try {
        rec.stop();
      } catch {
        // Ignore stop race
      }
    }
    cleanupMediaStream();
    if (mountedRef.current) {
      setAudioLevel(0);
      setVoiceState((prev) => (prev === 'LISTENING' ? 'IDLE' : prev));
    }
  }, [abortRecordingWithoutDispatch, cleanupMediaStream, clearRecordingTimer]);

  const stopSpeaking = useCallback(() => {
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    const reqId = activeTtsRequestIdRef.current;
    activeTtsRequestIdRef.current = null;
    if (reqId) {
      void apiFetch('/api/voice/tts/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: reqId }),
      }).catch(() => {});
    }
    cleanupAudioElement();
    if (supportedTts) {
      window.speechSynthesis.cancel();
    }
    if (mountedRef.current) {
      setAudioLevel(0);
      setVoiceState((prev) => (prev === 'SPEAKING' ? 'IDLE' : prev));
    }
  }, [cleanupAudioElement, supportedTts]);

  const speakWithWebSpeech = useCallback(
    (text: string) => {
      const cfg = settingsRef.current;
      if (!supportedTts || !text.trim() || cfg?.micKilled) return;
      const targetLang = cfg?.language ?? 'pt-PT';
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = targetLang;
      utterance.rate = cfg?.rate ?? 1.15;
      utterance.pitch = cfg?.pitch ?? 0.96;
      utterance.volume = Math.max(0, Math.min(1, cfg?.ttsVolume ?? 1.0));

      const voices = window.speechSynthesis.getVoices();
      if (cfg?.voiceName && cfg.voiceName !== 'default') {
        const chosen = voices.find((v) => v.name === cfg.voiceName);
        if (chosen) utterance.voice = chosen;
      } else {
        const exact = voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase());
        const prefix = targetLang.split('-')[0].toLowerCase();
        const fallback = exact ?? voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
        if (fallback) utterance.voice = fallback;
      }

      utterance.onstart = () => {
        if (!mountedRef.current) return;
        setVoiceState('SPEAKING');
        setAudioLevel(0.65);
      };
      utterance.onend = () => {
        if (!mountedRef.current) return;
        setVoiceState('IDLE');
        setAudioLevel(0);
      };
      utterance.onerror = () => {
        if (!mountedRef.current) return;
        setVoiceState('IDLE');
        setAudioLevel(0);
      };
      window.speechSynthesis.speak(utterance);
    },
    [supportedTts]
  );

  const speak = useCallback(
    (text: string) => {
      const cfg = settingsRef.current;
      if (!text.trim() || cfg?.micKilled) return;
      const engine = cfg?.ttsEngine ?? 'web-speech';
      if (engine === 'web-speech') {
        speakWithWebSpeech(text);
        return;
      }

      stopSpeaking();
      const language = cfg?.language ?? 'pt-PT';
      const defaultModel =
        engine === 'piper'
          ? getDefaultTtsModelForLanguage(language)
          : engine === 'chatterbox-local'
            ? 'chatterbox-multilingual-local'
            : 'default';
      const chosenModel =
        cfg?.ttsModelId && validateVoiceModelForEngine(cfg.ttsModelId, engine, 'tts').ok
          ? cfg.ttsModelId
          : defaultModel;

      const controller = new AbortController();
      const requestId = `tts-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      ttsAbortRef.current = controller;
      activeTtsRequestIdRef.current = requestId;
      setVoiceState('SPEAKING');
      setAudioLevel(0.45);
      setVoiceNotice(null);

      void (async () => {
        try {
          const resp = await apiFetch('/api/voice/tts/synthesize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              requestId,
              text,
              engineId: engine,
              modelId: chosenModel,
              language,
              rate: cfg?.rate ?? 1.15,
              pitch: cfg?.pitch ?? 1.0,
              expressiveness: cfg?.ttsExpressiveness ?? 0.5,
              noiseScale: cfg?.piperNoiseScale,
              noiseWidth: cfg?.piperNoiseWidth,
              sentenceSilence: cfg?.piperSentenceSilence,
              speakerId: cfg?.piperSpeakerId ?? undefined,
              profileId: cfg?.activeVoiceProfileId ?? undefined,
              audioProcessing: cfg?.voiceStudio,
              useCpuFallback: cfg?.ttsUseCpuFallback,
            }),
            signal: controller.signal,
          });
          const data = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            mode?: 'audio' | 'renderer';
            mimeType?: string;
            audioBase64?: string;
            notice?: string;
            error?: string;
          };
          if (controller.signal.aborted || !mountedRef.current) return;
          if (!resp.ok || !data.ok) {
            setVoiceNotice(data.error || 'Falha na síntese offline. Nenhuma voz foi substituída automaticamente.');
            setVoiceState('IDLE');
            setAudioLevel(0);
            return;
          }
          if (data.notice) {
            setVoiceNotice(data.notice);
          }
          if (data.mode === 'renderer') {
            speakWithWebSpeech(text);
            return;
          }
          if (!data.audioBase64) {
            setVoiceNotice('O motor TTS não devolveu áudio.');
            setVoiceState('IDLE');
            setAudioLevel(0);
            return;
          }
          const blob = base64ToBlob(data.audioBase64, data.mimeType || 'audio/wav');
          const url = URL.createObjectURL(blob);
          const audio = new Audio(url);
          audio.volume = Math.max(0, Math.min(1, settingsRef.current?.ttsVolume ?? 1.0));
          activeAudioElRef.current = audio;
          activeAudioUrlRef.current = url;
          audio.onended = () => {
            cleanupAudioElement();
            if (!mountedRef.current) return;
            setVoiceState('IDLE');
            setAudioLevel(0);
          };
          audio.onerror = () => {
            cleanupAudioElement();
            if (!mountedRef.current) return;
            setVoiceNotice('Não foi possível reproduzir o áudio sintetizado.');
            setVoiceState('IDLE');
            setAudioLevel(0);
          };
          setAudioLevel(0.7);
          await audio.play();
        } catch (err) {
          if (controller.signal.aborted || !mountedRef.current) return;
          setVoiceNotice(err instanceof Error ? err.message : 'Erro ao reproduzir síntese offline.');
          setVoiceState('IDLE');
          setAudioLevel(0);
        } finally {
          if (ttsAbortRef.current === controller) {
            ttsAbortRef.current = null;
          }
          if (activeTtsRequestIdRef.current === requestId) {
            activeTtsRequestIdRef.current = null;
          }
        }
      })();
    },
    [cleanupAudioElement, speakWithWebSpeech, stopSpeaking]
  );

  const transcribeBlob = useCallback(
    async (
      blob: Blob,
      options: { source?: 'mic' | 'file'; dispatchCommand?: boolean } = {}
    ): Promise<{ ok: boolean; text: string; error?: string }> => {
      const cfg = settingsRef.current;
      const engine = cfg?.sttEngine ?? 'web-speech';

      if (engine === 'sherpa-onnx') {
        const msg = 'Sherpa-ONNX está temporariamente desativado (em preparação). Selecione Whisper.cpp ou Web Speech.';
        if (mountedRef.current) {
          setVoiceNotice(msg);
          setVoiceState('IDLE');
          setAudioLevel(0);
        }
        return { ok: false, text: '', error: msg };
      }

      if (engine === 'web-speech') {
        const msg =
          'A transcrição de ficheiros ou gravações requer o motor Whisper.cpp offline. Selecione "Whisper.cpp Offline" em Definições → Voz.';
        if (mountedRef.current) {
          setVoiceNotice(msg);
          setVoiceState('IDLE');
          setAudioLevel(0);
        }
        return { ok: false, text: '', error: msg };
      }

      const controller = new AbortController();
      const requestId = `stt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      sttAbortRef.current = controller;
      activeSttRequestIdRef.current = requestId;
      if (mountedRef.current) {
        setVoiceState('PROCESSING');
        setVoiceNotice(null);
      }

      try {
        // Convert locally in renderer (WebM/OGG/MP3/WAV -> 16 kHz mono PCM16 WAV) without FFmpeg.
        const converted = await convertAudioBlobToWhisperWav(blob, {
          maxDurationSeconds: MAX_VOICE_AUDIO_DURATION_SECONDS,
        });
        if (controller.signal.aborted || !mountedRef.current) {
          return { ok: false, text: '', error: 'Transcrição cancelada.' };
        }
        if (!converted.ok) {
          setVoiceNotice(converted.error);
          setVoiceState('IDLE');
          setAudioLevel(0);
          return { ok: false, text: '', error: converted.error };
        }

        const audioBase64 = await blobToBase64(converted.blob);
        if (controller.signal.aborted || !mountedRef.current) {
          return { ok: false, text: '', error: 'Transcrição cancelada.' };
        }

        const modelId =
          cfg?.sttModelId && validateVoiceModelForEngine(cfg.sttModelId, 'whisper-cpp', 'stt').ok
            ? cfg.sttModelId
            : getDefaultSttModelForEngine('whisper-cpp');

        const resp = await apiFetch('/api/voice/stt/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId,
            source: options.source ?? 'mic',
            audioBase64,
            mimeType: 'audio/wav',
            engineId: 'whisper-cpp',
            modelId,
            languageMode: cfg?.sttLanguageMode || 'manual',
            language: cfg?.language || 'pt-PT',
            quality: cfg?.sttQuality || 'balanced',
            useCpuFallback: Boolean(cfg?.sttUseCpuFallback),
          }),
          signal: controller.signal,
        });
        const data = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          text?: string;
          error?: string;
        };
        if (controller.signal.aborted || !mountedRef.current) {
          return { ok: false, text: '', error: 'Transcrição cancelada.' };
        }
        if (!resp.ok || !data.ok) {
          const errMsg = data.error || 'Falha na transcrição offline.';
          setVoiceNotice(errMsg);
          setVoiceState('IDLE');
          setAudioLevel(0);
          return { ok: false, text: '', error: errMsg };
        }
        const text = (data.text || '').trim();
        setTranscript(text);
        if (options.dispatchCommand && text) {
          const wakeWord = cfg?.wakeWord ?? 'Olá, Jarvis';
          const matched = normalizeWakeWord(text, wakeWord);
          const cleaned = matched.triggered && matched.command ? matched.command : text;
          onCommandRef.current(cleaned);
        } else {
          setVoiceState('IDLE');
        }
        setAudioLevel(0);
        return { ok: true, text };
      } catch (err) {
        if (controller.signal.aborted || !mountedRef.current) {
          return { ok: false, text: '', error: 'Transcrição cancelada.' };
        }
        const errMsg = err instanceof Error ? err.message : 'Erro ao comunicar com o motor STT.';
        setVoiceNotice(errMsg);
        setVoiceState('IDLE');
        setAudioLevel(0);
        return { ok: false, text: '', error: errMsg };
      } finally {
        if (sttAbortRef.current === controller) {
          sttAbortRef.current = null;
        }
        if (activeSttRequestIdRef.current === requestId) {
          activeSttRequestIdRef.current = null;
        }
      }
    },
    []
  );

  const transcribeAudioFile = useCallback(
    async (file: File) => {
      if (!file) return { ok: false, text: '', error: 'Nenhum ficheiro selecionado.' };
      return transcribeBlob(file, { source: 'file', dispatchCommand: false });
    },
    [transcribeBlob]
  );

  const startOfflineRecording = useCallback(async () => {
    if (startingRecordingRef.current) return;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') return;

    const cfg = settingsRef.current;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceNotice('Captura de microfone (MediaRecorder) não disponível neste ambiente.');
      return;
    }

    startingRecordingRef.current = true;
    const attemptSeq = ++recordingAttemptSeqRef.current;

    let stream: MediaStream;
    let fellBackToDefault = false;
    try {
      const requestedDevice = cfg?.sttDeviceId && cfg.sttDeviceId !== 'default' ? cfg.sttDeviceId : null;
      if (requestedDevice) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { deviceId: { exact: requestedDevice } },
          });
        } catch (deviceErr) {
          const errName = deviceErr instanceof Error ? deviceErr.name : '';
          if (errName === 'OverconstrainedError' || errName === 'NotFoundError') {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            fellBackToDefault = true;
          } else {
            throw deviceErr;
          }
        }
      } else {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
    } catch (err) {
      startingRecordingRef.current = false;
      cleanupMediaStream();
      if (!mountedRef.current || recordingAttemptSeqRef.current !== attemptSeq) return;
      setVoiceNotice(
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Permissão do microfone recusada. Autorize nas definições do Windows/browser.'
          : 'Não foi possível abrir o microfone selecionado.'
      );
      setVoiceState('IDLE');
      setAudioLevel(0);
      return;
    }

    startingRecordingRef.current = false;
    if (
      !mountedRef.current ||
      recordingAttemptSeqRef.current !== attemptSeq ||
      settingsRef.current?.micKilled ||
      settingsRef.current?.sttEngine !== 'whisper-cpp'
    ) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      return;
    }

    mediaStreamRef.current = stream;
    void refreshAudioDevices();

    const preferredMime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'].find((m) =>
      MediaRecorder.isTypeSupported?.(m)
    );
    const recorder = preferredMime
      ? new MediaRecorder(stream, { mimeType: preferredMime })
      : new MediaRecorder(stream);
    audioChunksRef.current = [];
    mediaRecorderRef.current = recorder;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        audioChunksRef.current.push(ev.data);
      }
    };
    recorder.onstop = () => {
      const chunks = audioChunksRef.current;
      audioChunksRef.current = [];
      mediaRecorderRef.current = null;
      cleanupMediaStream();
      if (!mountedRef.current) return;
      if (chunks.length === 0) {
        setVoiceState('IDLE');
        setAudioLevel(0);
        return;
      }
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      void transcribeBlob(blob, { source: 'mic', dispatchCommand: true });
    };
    recorder.onerror = () => {
      audioChunksRef.current = [];
      mediaRecorderRef.current = null;
      cleanupMediaStream();
      if (!mountedRef.current) return;
      setVoiceNotice('Erro ao gravar áudio do microfone.');
      setVoiceState('IDLE');
      setAudioLevel(0);
    };

    setVoiceNotice(
      fellBackToDefault
        ? 'O microfone guardado já não está ligado; a usar o microfone predefinido do sistema.'
        : null
    );
    setTranscript('');
    setVoiceState('LISTENING');
    setAudioLevel(0.6);
    recorder.start();

    clearRecordingTimer();
    recordingTimerRef.current = window.setTimeout(() => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        setVoiceNotice(`Limite máximo de gravação atingido (${MAX_VOICE_AUDIO_DURATION_SECONDS}s). A processar…`);
        try {
          mediaRecorderRef.current.stop();
        } catch {
          abortRecordingWithoutDispatch();
        }
      }
    }, MAX_VOICE_AUDIO_DURATION_SECONDS * 1000);
  }, [abortRecordingWithoutDispatch, cleanupMediaStream, clearRecordingTimer, refreshAudioDevices, transcribeBlob]);

  const startListening = useCallback(
    (mode: 'ptt' | 'continuous' = 'ptt') => {
      const cfg = settingsRef.current;
      if (cfg?.micKilled) {
        setVoiceNotice('Microfone desativado pelo interruptor de segurança.');
        return;
      }

      const engine = cfg?.sttEngine ?? 'web-speech';
      if (engine === 'sherpa-onnx') {
        setVoiceNotice('Sherpa-ONNX está temporariamente desativado (em preparação). Selecione Whisper.cpp ou Web Speech.');
        return;
      }
      if (engine === 'whisper-cpp') {
        stopSpeaking();
        void startOfflineRecording();
        return;
      }

      if (!supportedWebSpeechStt) {
        setVoiceNotice(
          'Web Speech API não disponível neste navegador. Configure Whisper.cpp offline em Definições → Voz.'
        );
        return;
      }

      stopSpeaking();
      const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Ctor) return;

      const prevRec = recognitionRef.current;
      if (prevRec) {
        prevRec.onend = null;
        prevRec.onresult = null;
        prevRec.onerror = null;
        try {
          prevRec.stop();
        } catch {
          // Ignore
        }
      }

      const rec = new Ctor();
      rec.lang = cfg?.language ?? 'pt-PT';
      rec.continuous = mode === 'continuous';
      rec.interimResults = true;
      recognitionRef.current = rec;
      setVoiceNotice(null);
      setTranscript('');
      setVoiceState('LISTENING');
      setAudioLevel(0.5);

      rec.onresult = (event) => {
        if (!mountedRef.current) return;
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const chunk = event.results[i][0].transcript;
          if (event.results[i].isFinal) finalText += chunk;
          else interim += chunk;
        }
        setTranscript((finalText || interim).trim());
        setAudioLevel(interim || finalText ? 0.85 : 0.45);

        if (finalText.trim()) {
          const wakeWord = cfg?.wakeWord ?? 'Olá, Jarvis';
          if (mode === 'continuous') {
            const matched = normalizeWakeWord(finalText, wakeWord);
            if (matched.triggered && matched.command) {
              setVoiceState('PROCESSING');
              onCommandRef.current(matched.command);
              setTranscript('');
            }
          } else {
            const matched = normalizeWakeWord(finalText, wakeWord);
            const cleaned = matched.triggered && matched.command ? matched.command : finalText.trim();
            setVoiceState('PROCESSING');
            onCommandRef.current(cleaned);
            rec.stop();
          }
        }
      };

      rec.onerror = (event) => {
        if (!mountedRef.current) return;
        if (event.error !== 'no-speech' && event.error !== 'aborted') {
          setVoiceNotice(`Voice engine notice: ${event.error}`);
        }
        setAudioLevel(0);
        setVoiceState('IDLE');
      };

      rec.onend = () => {
        if (!mountedRef.current || recognitionRef.current !== rec) return;
        setAudioLevel(0);
        if (mode === 'continuous' && settingsRef.current?.continuousListening && !settingsRef.current?.micKilled) {
          try {
            rec.start();
          } catch {
            setVoiceState('IDLE');
          }
        } else {
          setVoiceState((prev) => (prev === 'LISTENING' ? 'IDLE' : prev));
        }
      };

      try {
        rec.start();
      } catch {
        setVoiceNotice('Unable to open microphone stream. Check browser permissions.');
        setVoiceState('IDLE');
      }
    },
    [startOfflineRecording, stopSpeaking, supportedWebSpeechStt]
  );

  // Stop active voice sessions immediately when kill switch activates
  useEffect(() => {
    if (settings?.micKilled) {
      abortRecordingWithoutDispatch();
      stopListening();
      stopSpeaking();
      cancelTranscription();
    }
  }, [abortRecordingWithoutDispatch, cancelTranscription, settings?.micKilled, stopListening, stopSpeaking]);

  // Cancel in-flight requests cleanly when user switches STT/TTS engine mid-flight
  const prevSttEngineRef = useRef(settings?.sttEngine);
  useEffect(() => {
    if (prevSttEngineRef.current !== undefined && prevSttEngineRef.current !== settings?.sttEngine) {
      abortRecordingWithoutDispatch();
      cancelTranscription();
    }
    prevSttEngineRef.current = settings?.sttEngine;
  }, [abortRecordingWithoutDispatch, cancelTranscription, settings?.sttEngine]);

  const prevTtsEngineRef = useRef(settings?.ttsEngine);
  useEffect(() => {
    if (prevTtsEngineRef.current !== undefined && prevTtsEngineRef.current !== settings?.ttsEngine) {
      stopSpeaking();
    }
    prevTtsEngineRef.current = settings?.ttsEngine;
  }, [settings?.ttsEngine, stopSpeaking]);

  // Unmount cleanup: detach handlers so NO transcription, command dispatch, or restart occurs after unmount.
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      const rec = recognitionRef.current;
      if (rec) {
        rec.onend = null;
        rec.onresult = null;
        rec.onerror = null;
        recognitionRef.current = null;
        try {
          rec.stop();
        } catch {
          // Ignore
        }
      }
      abortRecordingWithoutDispatch();
      cleanupAudioElement();
      sttAbortRef.current?.abort();
      sttAbortRef.current = null;
      ttsAbortRef.current?.abort();
      ttsAbortRef.current = null;
      if (supportedTts) window.speechSynthesis.cancel();
    };
  }, [abortRecordingWithoutDispatch, cleanupAudioElement, supportedTts]);

  return {
    voiceState,
    transcript,
    voiceNotice,
    availableVoices,
    audioDevices,
    audioLevel,
    supportedStt,
    supportedTts,
    startListening,
    stopListening,
    cancelTranscription,
    speak,
    stopSpeaking,
    transcribeAudioFile,
    refreshAudioDevices,
  };
}
