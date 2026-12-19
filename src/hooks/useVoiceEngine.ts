import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeWakeWord } from '../shared/core';
import type { JarvisState, VoiceSettings } from '../shared/types';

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

export function useVoiceEngine(
  settings: VoiceSettings | undefined,
  onCommand: (commandText: string) => void
) {
  const [voiceState, setVoiceState] = useState<JarvisState>('IDLE');
  const [transcript, setTranscript] = useState('');
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [audioLevel, setAudioLevel] = useState(0);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onCommandRef = useRef(onCommand);
  const settingsRef = useRef(settings);

  useEffect(() => {
    onCommandRef.current = onCommand;
  }, [onCommand]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const supportedStt =
    typeof window !== 'undefined' &&
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const supportedTts = typeof window !== 'undefined' && 'speechSynthesis' in window;

  useEffect(() => {
    if (!supportedTts) return;
    const loadVoices = () => {
      const voices = window.speechSynthesis.getVoices();
      setAvailableVoices(voices);
    };
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, [supportedTts]);

  const stopListening = useCallback(() => {
    try {
      recognitionRef.current?.stop();
    } catch {
      // Ignore stop race
    }
    recognitionRef.current = null;
    setAudioLevel(0);
    setVoiceState((prev) => (prev === 'LISTENING' ? 'IDLE' : prev));
  }, []);

  const stopSpeaking = useCallback(() => {
    if (supportedTts) {
      window.speechSynthesis.cancel();
    }
    setAudioLevel(0);
    setVoiceState((prev) => (prev === 'SPEAKING' ? 'IDLE' : prev));
  }, [supportedTts]);

  const speak = useCallback(
    (text: string) => {
      const cfg = settingsRef.current;
      if (!supportedTts || !text.trim() || cfg?.micKilled) return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = cfg?.language ?? 'pt-PT';
      utterance.rate = cfg?.rate ?? 1.02;
      utterance.pitch = cfg?.pitch ?? 0.96;

      const voices = window.speechSynthesis.getVoices();
      if (cfg?.voiceName && cfg.voiceName !== 'default') {
        const chosen = voices.find((v) => v.name === cfg.voiceName);
        if (chosen) utterance.voice = chosen;
      } else {
        const ptPt = voices.find((v) => v.lang.toLowerCase() === 'pt-pt') ??
          voices.find((v) => v.lang.toLowerCase().startsWith('pt'));
        if (ptPt) utterance.voice = ptPt;
      }

      utterance.onstart = () => {
        setVoiceState('SPEAKING');
        setAudioLevel(0.65);
      };
      utterance.onend = () => {
        setVoiceState('IDLE');
        setAudioLevel(0);
      };
      utterance.onerror = () => {
        setVoiceState('IDLE');
        setAudioLevel(0);
      };
      window.speechSynthesis.speak(utterance);
    },
    [supportedTts]
  );

  const startListening = useCallback(
    (mode: 'ptt' | 'continuous' = 'ptt') => {
      const cfg = settingsRef.current;
      if (cfg?.micKilled) {
        setVoiceNotice('Microfone desativado pelo interruptor de segurança.');
        return;
      }
      if (!supportedStt) {
        setVoiceNotice(
          'Reconhecimento de voz não disponível neste navegador. Utilize o campo de comando ou a versão desktop com Faster-Whisper.'
        );
        return;
      }

      stopSpeaking();
      const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Ctor) return;

      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore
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
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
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
        if (event.error !== 'no-speech' && event.error !== 'aborted') {
          setVoiceNotice(`Voice engine notice: ${event.error}`);
        }
        setAudioLevel(0);
        setVoiceState('IDLE');
      };

      rec.onend = () => {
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
    [stopSpeaking, supportedStt]
  );

  useEffect(() => {
    if (settings?.micKilled) {
      stopListening();
      stopSpeaking();
    }
  }, [settings?.micKilled, stopListening, stopSpeaking]);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
      } catch {
        // Ignore
      }
      if (supportedTts) window.speechSynthesis.cancel();
    };
  }, [supportedTts]);

  return {
    voiceState,
    transcript,
    voiceNotice,
    availableVoices,
    audioLevel,
    supportedStt,
    supportedTts,
    startListening,
    stopListening,
    speak,
    stopSpeaking,
  };
}
