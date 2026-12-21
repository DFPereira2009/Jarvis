import { useCallback, useEffect, useState } from 'react';
import type {
  AudioFlow,
  NativeAudioActionResult,
  NativeAudioSnapshot,
} from '../shared/types';

function createBrowserUnavailableSnapshot(): NativeAudioSnapshot {
  return {
    supported: false,
    platform: typeof navigator !== 'undefined' ? navigator.platform || 'browser' : 'browser',
    backend: 'browser-unavailable',
    reason: 'System audio device and per-app session control requires the Jarvis Desktop app.',
    updatedAt: new Date().toISOString(),
    playbackDevices: [],
    recordingDevices: [],
    master: null,
    sessions: [],
    capabilities: {
      enumerateDevices: false,
      masterVolume: false,
      masterMute: false,
      setDefaultPlayback: false,
      setDefaultRecording: false,
      perAppSessions: false,
    },
  };
}

export function useDesktopAudio() {
  const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
  const isDesktop = Boolean(bridge?.isDesktop && typeof bridge.getAudioState === 'function');

  const [snapshot, setSnapshot] = useState<NativeAudioSnapshot>(() =>
    createBrowserUnavailableSnapshot()
  );
  const [loading, setLoading] = useState<boolean>(isDesktop);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!bridge || typeof bridge.getAudioState !== 'function') {
      setSnapshot(createBrowserUnavailableSnapshot());
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const next = await bridge.getAudioState();
      setSnapshot(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read system audio state.');
    } finally {
      setLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge || typeof bridge.getAudioState !== 'function') {
      setSnapshot(createBrowserUnavailableSnapshot());
      setLoading(false);
      return;
    }

    let cancelled = false;
    void bridge
      .getAudioState()
      .then((next) => {
        if (!cancelled) {
          setSnapshot(next);
          setError(null);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to read system audio state.');
          setLoading(false);
        }
      });

    const unsubscribe =
      typeof bridge.onAudioStateChange === 'function'
        ? bridge.onAudioStateChange((next) => {
            if (!cancelled && next) {
              setSnapshot(next);
              setError(null);
            }
          })
        : () => {};

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [bridge]);

  const applyActionResult = useCallback((result: NativeAudioActionResult | undefined) => {
    if (!result) return;
    if (result.snapshot) {
      setSnapshot(result.snapshot);
    }
    if (!result.ok && result.error) {
      setError(result.error);
    } else if (result.ok) {
      setError(null);
    }
  }, []);

  const setMasterVolume = useCallback(
    async (volumePct: number) => {
      if (!bridge?.setMasterVolume) return;
      const result = await bridge.setMasterVolume(volumePct);
      applyActionResult(result);
    },
    [applyActionResult, bridge]
  );

  const setMasterMute = useCallback(
    async (muted: boolean) => {
      if (!bridge?.setMasterMute) return;
      const result = await bridge.setMasterMute(muted);
      applyActionResult(result);
    },
    [applyActionResult, bridge]
  );

  const setDefaultDevice = useCallback(
    async (flow: AudioFlow, deviceId: string) => {
      if (!bridge?.setDefaultAudioDevice) return;
      const result = await bridge.setDefaultAudioDevice(flow, deviceId);
      applyActionResult(result);
    },
    [applyActionResult, bridge]
  );

  const setSessionVolume = useCallback(
    async (sessionId: string, volumePct: number) => {
      if (!bridge?.setAudioSessionVolume) return;
      const result = await bridge.setAudioSessionVolume(sessionId, volumePct);
      applyActionResult(result);
    },
    [applyActionResult, bridge]
  );

  const setSessionMute = useCallback(
    async (sessionId: string, muted: boolean) => {
      if (!bridge?.setAudioSessionMute) return;
      const result = await bridge.setAudioSessionMute(sessionId, muted);
      applyActionResult(result);
    },
    [applyActionResult, bridge]
  );

  return {
    isDesktop,
    snapshot,
    loading,
    error,
    refresh,
    setMasterVolume,
    setMasterMute,
    setDefaultDevice,
    setSessionVolume,
    setSessionMute,
  };
}
