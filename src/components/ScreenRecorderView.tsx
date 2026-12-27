import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Mic,
  MicOff,
  Monitor,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Shield,
  Square,
  Trash2,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { GlassSurface, SectionHeader } from './ui/GlassPrimitives';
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
  pickSupportedVideoMimeType,
  sanitizeDisplayFileName,
  type CaptureSourceItem,
  type RecordingQualityPresetId,
  type SavedRecordingItem,
  type ScreenRecorderState,
} from '../shared/screenRecorder';

interface ScreenRecorderViewProps {
  visible?: boolean;
  onRecordingActiveChange?: (active: boolean, status: 'idle' | 'recording' | 'paused' | 'saving') => void;
}

type SourceFilter = 'all' | 'screen' | 'window';
type RecorderStatus = 'idle' | 'recording' | 'paused' | 'saving';

interface BrowserSessionRecording {
  id: string;
  title: string;
  fileName: string;
  kind: 'video' | 'screenshot';
  mimeType: string;
  sizeBytes: number;
  durationMs: number;
  createdAt: string;
  blobUrl: string;
}

const MAX_INLINE_PREVIEW_BYTES = 150 * 1024 * 1024; // 150 MB

function stopMediaStream(stream: MediaStream | null) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore stop error
    }
  }
}

function waitForVideoFrame(videoEl: HTMLVideoElement, timeoutMs = 4000): Promise<void> {
  if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
    return new Promise((resolve, reject) => {
      const anyVideo = videoEl as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
        cancelVideoFrameCallback?: (id: number) => void;
      };
      let settled = false;
      let timer: number | null = null;
      let rafId: number | null = null;
      let vfcId: number | null = null;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (timer !== null) window.clearTimeout(timer);
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        if (vfcId !== null && typeof anyVideo.cancelVideoFrameCallback === 'function') {
          try {
            anyVideo.cancelVideoFrameCallback(vfcId);
          } catch {
            // ignore cancel error
          }
        }
        if (err) reject(err);
        else resolve();
      };

      timer = window.setTimeout(() => {
        if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) finish();
        else finish(new Error('Timed out waiting for a video frame from the capture source.'));
      }, Math.min(800, timeoutMs));

      if (typeof anyVideo.requestVideoFrameCallback === 'function') {
        vfcId = anyVideo.requestVideoFrameCallback(() => finish());
      } else {
        rafId = window.requestAnimationFrame(() => finish());
      }
    });
  }

  return new Promise((resolve, reject) => {
    const anyVideo = videoEl as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };
    let settled = false;
    let timer: number | null = null;
    let vfcId: number | null = null;
    let rafId: number | null = null;

    const cleanup = () => {
      videoEl.removeEventListener('loadeddata', onReady);
      videoEl.removeEventListener('canplay', onReady);
      videoEl.removeEventListener('error', onError);
      if (timer !== null) window.clearTimeout(timer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (vfcId !== null && typeof anyVideo.cancelVideoFrameCallback === 'function') {
        try {
          anyVideo.cancelVideoFrameCallback(vfcId);
        } catch {
          // ignore
        }
      }
    };

    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };

    const onError = () => done(new Error('Video element failed while preparing screenshot frame.'));

    const onReady = () => {
      if (videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) return;
      if (typeof anyVideo.requestVideoFrameCallback === 'function') {
        vfcId = anyVideo.requestVideoFrameCallback(() => done());
      } else {
        rafId = window.requestAnimationFrame(() => done());
      }
    };

    videoEl.addEventListener('loadeddata', onReady);
    videoEl.addEventListener('canplay', onReady);
    videoEl.addEventListener('error', onError);

    timer = window.setTimeout(() => {
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        done();
      } else {
        done(new Error('No video frame was received from the selected source before timeout.'));
      }
    }, timeoutMs);
  });
}

export function ScreenRecorderView({
  visible = true,
  onRecordingActiveChange,
}: ScreenRecorderViewProps) {
  const bridge = typeof window !== 'undefined' ? window.jarvisDesktop : undefined;
  const isDesktopRecorder = Boolean(
    bridge?.isDesktop &&
      typeof bridge.recorderGetState === 'function' &&
      typeof bridge.recorderListSources === 'function'
  );

  const [desktopState, setDesktopState] = useState<ScreenRecorderState | null>(null);
  const [sources, setSources] = useState<CaptureSourceItem[]>([]);
  const [sourcesLoaded, setSourcesLoaded] = useState(false);
  const [loadingSources, setLoadingSources] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);

  const [qualityPreset, setQualityPreset] = useState<RecordingQualityPresetId>('1080p30');
  const [includeMic, setIncludeMic] = useState(true);
  const [includeSystemAudio, setIncludeSystemAudio] = useState(false);
  const [customTitle, setCustomTitle] = useState('');

  const [previewActive, setPreviewActive] = useState(false);
  const [status, setStatus] = useState<RecorderStatus>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [bytesWritten, setBytesWritten] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Library management
  const [previewRecord, setPreviewRecord] = useState<SavedRecordingItem | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeletePartName, setConfirmDeletePartName] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const [busyRecoveryFile, setBusyRecoveryFile] = useState<string | null>(null);
  const [reindexing, setReindexing] = useState(false);
  const [browserRecordings, setBrowserRecordings] = useState<BrowserSessionRecording[]>([]);

  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewStreamRef = useRef<MediaStream | null>(null);
  const previewEndedCleanupRef = useRef<(() => void) | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const videoEndedCleanupRef = useRef<(() => void) | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  const bytesWrittenRef = useRef<number>(0);
  const chunkWriteChainRef = useRef<Promise<void>>(Promise.resolve());
  const browserChunksRef = useRef<Blob[]>([]);
  const timerStartRef = useRef<number | null>(null);
  const timerPausedAtRef = useRef<number | null>(null);
  const timerAccumPausedRef = useRef<number>(0);
  const abortRequestedRef = useRef<boolean>(false);
  const writeFailedRef = useRef<boolean>(false);
  const writeErrorRef = useRef<string | null>(null);
  const stopInProgressRef = useRef<boolean>(false);
  const stopFinalizedRef = useRef<boolean>(false);
  const stopResultRef = useRef<{ ok: boolean; error?: string; bytesWritten?: number } | null>(null);
  const stopCompletionRef = useRef<{ promise: Promise<void>; resolve: () => void } | null>(null);
  const unmountedRef = useRef<boolean>(false);
  const captureOpLockRef = useRef(createSyncActionLock());
  const previewGuardRef = useRef(createAsyncRequestGuard());
  const livePreviewGuardRef = useRef(createAsyncRequestGuard());
  const previewBlobUrlRef = useRef<string | null>(null);
  const browserRecordingsRef = useRef<BrowserSessionRecording[]>([]);

  useEffect(() => {
    browserRecordingsRef.current = browserRecordings;
  }, [browserRecordings]);

  useEffect(() => {
    if (visible && status !== 'idle' && previewVideoRef.current && recordingStreamRef.current) {
      previewVideoRef.current.srcObject = recordingStreamRef.current;
      void previewVideoRef.current.play().catch(() => {});
    }
  }, [visible, status]);

  const selectedSource = useMemo(
    () => sources.find((s) => s.id === selectedSourceId) ?? null,
    [sources, selectedSourceId]
  );

  const filteredSources = useMemo(() => {
    if (sourceFilter === 'all') return sources;
    return sources.filter((s) => s.type === sourceFilter);
  }, [sources, sourceFilter]);

  const activePreset = useMemo(() => getQualityPreset(qualityPreset), [qualityPreset]);

  // Notify shell about live recording state so indicator persists across tabs
  useEffect(() => {
    const active = status === 'recording' || status === 'paused' || status === 'saving';
    onRecordingActiveChange?.(active, status);
  }, [onRecordingActiveChange, status]);

  // Warn before page unload if recording is active
  useEffect(() => {
    if (status !== 'recording' && status !== 'paused') return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [status]);

  // Load persisted desktop recordings index (does NOT capture screens or thumbnails)
  useEffect(() => {
    if (!isDesktopRecorder || !bridge?.recorderGetState) return;
    let active = true;
    bridge
      .recorderGetState()
      .then((next) => {
        if (active && next) setDesktopState(next);
      })
      .catch(() => {
        if (active) setErrorMsg('Could not read local recordings state from desktop host.');
      });
    const unsubscribe =
      typeof bridge.onRecorderStateChange === 'function'
        ? bridge.onRecorderStateChange((next) => {
            if (active && next) setDesktopState(next);
          })
        : () => {};
    return () => {
      active = false;
      unsubscribe();
    };
  }, [bridge, isDesktopRecorder]);

  // Coordinate graceful application shutdown (window close, Tray Quit, app.quit)
  useEffect(() => {
    if (!isDesktopRecorder || typeof bridge?.onRecorderShutdownRequest !== 'function') return;
    const unsubscribe = bridge.onRecorderShutdownRequest((req) => {
      void (async () => {
        const ackSender = createSingleShotAckSender(
          bridge.recorderShutdownAck
            ? (payload) => bridge.recorderShutdownAck!(req.requestId, payload)
            : undefined
        );
        const rec = mediaRecorderRef.current;
        const sessionId = activeSessionIdRef.current;
        try {
          if (rec && rec.state !== 'inactive') {
            abortRequestedRef.current = false;
            setStatus('saving');
            if (!stopCompletionRef.current) {
              let resolveFn = () => {};
              const promise = new Promise<void>((res) => {
                resolveFn = res;
              });
              stopCompletionRef.current = { promise, resolve: resolveFn };
            }
            if (!stopInProgressRef.current) {
              stopInProgressRef.current = true;
              try {
                rec.stop();
              } catch {
                stopCompletionRef.current.resolve();
              }
            }
            await stopCompletionRef.current.promise;
            await ackSender.send(
              buildShutdownAckFromStopResult(stopResultRef.current, bytesWrittenRef.current)
            );
            return;
          }

          if (sessionId && bridge.recorderStopSession) {
            await chunkWriteChainRef.current;
            if (bytesWrittenRef.current > 0) {
              const res = await bridge.recorderStopSession(sessionId);
              if (res.state) setDesktopState(res.state);
              activeSessionIdRef.current = null;
              stopResultRef.current = {
                ok: res.ok,
                error: res.error,
                bytesWritten: bytesWrittenRef.current,
              };
              await ackSender.send(
                buildShutdownAckFromStopResult(stopResultRef.current, bytesWrittenRef.current)
              );
            } else if (bridge.recorderAbortSession) {
              const abortRes = await bridge.recorderAbortSession(
                sessionId,
                'Application shutting down before data was written.'
              );
              activeSessionIdRef.current = null;
              await ackSender.send({
                ok: abortRes.ok,
                status: abortRes.ok ? 'idle' : 'error',
                bytesWritten: 0,
                error: abortRes.error,
              });
            } else {
              await ackSender.send({ ok: true, status: 'idle', bytesWritten: 0 });
            }
            return;
          }

          await ackSender.send({ ok: true, status: 'idle', bytesWritten: 0 });
        } catch (err) {
          await ackSender.send({
            ok: false,
            status: 'error',
            bytesWritten: bytesWrittenRef.current,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
    });
    return () => {
      unsubscribe();
    };
  }, [bridge, isDesktopRecorder]);

  // Elapsed timer ticker
  useEffect(() => {
    if (status !== 'recording') return;
    const tick = () => {
      setElapsedMs(
        computeTimerElapsedMs({
          startedAtMs: timerStartRef.current,
          pausedAtMs: timerPausedAtRef.current,
          accumulatedPausedMs: timerAccumPausedRef.current,
          status: 'recording',
        })
      );
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [status]);

  const revokePreviewBlob = useCallback(() => {
    if (previewBlobUrlRef.current) {
      URL.revokeObjectURL(previewBlobUrlRef.current);
      previewBlobUrlRef.current = null;
    }
    setPreviewBlobUrl(null);
  }, []);

  const stopPreview = useCallback(() => {
    livePreviewGuardRef.current.invalidate();
    if (previewEndedCleanupRef.current) {
      previewEndedCleanupRef.current();
      previewEndedCleanupRef.current = null;
    }
    stopMediaStream(previewStreamRef.current);
    previewStreamRef.current = null;
    if (previewVideoRef.current && status === 'idle') {
      previewVideoRef.current.srcObject = null;
    }
    setPreviewActive(false);
  }, [status]);

  const cleanupCaptureResources = useCallback(() => {
    if (videoEndedCleanupRef.current) {
      videoEndedCleanupRef.current();
      videoEndedCleanupRef.current = null;
    }
    if (mediaRecorderRef.current) {
      mediaRecorderRef.current.ondataavailable = null;
      mediaRecorderRef.current.onstop = null;
      mediaRecorderRef.current.onerror = null;
      mediaRecorderRef.current = null;
    }
    stopMediaStream(recordingStreamRef.current);
    recordingStreamRef.current = null;
    stopMediaStream(micStreamRef.current);
    micStreamRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    timerStartRef.current = null;
    timerPausedAtRef.current = null;
    timerAccumPausedRef.current = 0;
    stopInProgressRef.current = false;
  }, []);

  // Unmount cleanup: preserve active footage instead of silently discarding it
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      previewGuardRef.current.invalidate();
      livePreviewGuardRef.current.invalidate();

      if (previewEndedCleanupRef.current) {
        previewEndedCleanupRef.current();
        previewEndedCleanupRef.current = null;
      }
      stopMediaStream(previewStreamRef.current);
      previewStreamRef.current = null;

      const rec = mediaRecorderRef.current;
      const sessionId = activeSessionIdRef.current;
      const hadBytes = bytesWrittenRef.current > 0;
      const userAlreadyCancelling = stopInProgressRef.current && abortRequestedRef.current;

      if (rec && rec.state !== 'inactive' && sessionId && bridge) {
        // Preserve explicit user cancel intent; otherwise stop gracefully and preserve partial footage
        if (!userAlreadyCancelling) {
          abortRequestedRef.current = false;
        }
        try {
          if (!stopInProgressRef.current) {
            stopInProgressRef.current = true;
            rec.stop();
          }
        } catch {
          cleanupCaptureResources();
          if (userAlreadyCancelling && bridge.recorderAbortSession) {
            void bridge.recorderAbortSession(sessionId, 'Cancelled by user.');
          } else if (hadBytes && bridge.recorderStopSession) {
            void bridge.recorderStopSession(sessionId);
          } else if (bridge.recorderAbortSession) {
            void bridge.recorderAbortSession(sessionId, 'View unmounted.');
          }
          activeSessionIdRef.current = null;
        }
      } else {
        cleanupCaptureResources();
        if (sessionId && bridge) {
          if (userAlreadyCancelling && bridge.recorderAbortSession) {
            void bridge.recorderAbortSession(sessionId, 'Cancelled by user.');
          } else if (hadBytes && bridge.recorderStopSession) {
            void chunkWriteChainRef.current.finally(() => {
              void bridge.recorderStopSession!(sessionId);
            });
          } else if (bridge.recorderAbortSession) {
            void bridge.recorderAbortSession(sessionId, 'View unmounted.');
          }
          activeSessionIdRef.current = null;
        }
      }

      if (previewBlobUrlRef.current) {
        URL.revokeObjectURL(previewBlobUrlRef.current);
        previewBlobUrlRef.current = null;
      }
      for (const item of browserRecordingsRef.current) {
        URL.revokeObjectURL(item.blobUrl);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRefreshSources = useCallback(async () => {
    if (!isDesktopRecorder || !bridge?.recorderListSources) return;
    setLoadingSources(true);
    setErrorMsg(null);
    try {
      // Always fetch both screens and windows so switching filter tabs never leaves an unexpectedly empty list
      const res = await bridge.recorderListSources({
        types: ['screen', 'window'],
        thumbnailWidth: 384,
        thumbnailHeight: 216,
      });
      if (unmountedRef.current) return;
      if (!res.ok) {
        setErrorMsg(res.error || 'Could not load capture sources.');
        return;
      }
      setSources(res.sources);
      setSourcesLoaded(true);
      setSelectedSourceId((prev) =>
        prev && res.sources.some((s) => s.id === prev)
          ? prev
          : res.sources[0]?.id ?? null
      );
    } catch (err) {
      if (!unmountedRef.current) setErrorMsg(classifyCaptureError(err));
    } finally {
      if (!unmountedRef.current) setLoadingSources(false);
    }
  }, [bridge, isDesktopRecorder]);

  const acquireDesktopVideoStream = useCallback(
    async (source: CaptureSourceItem, withSystemAudio: boolean): Promise<MediaStream> => {
      const preset = getQualityPreset(qualityPreset);
      const mandatoryVideo: Record<string, unknown> = {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: source.id,
        maxFrameRate: preset.fps,
      };
      if (preset.maxWidth) mandatoryVideo.maxWidth = preset.maxWidth;
      if (preset.maxHeight) mandatoryVideo.maxHeight = preset.maxHeight;

      const constraints: MediaStreamConstraints = {
        audio: withSystemAudio
          ? ({
              mandatory: {
                chromeMediaSource: 'desktop',
              },
            } as unknown as MediaTrackConstraints)
          : false,
        video: { mandatory: mandatoryVideo } as unknown as MediaTrackConstraints,
      };

      return navigator.mediaDevices.getUserMedia(constraints);
    },
    [qualityPreset]
  );

  const handleTogglePreview = useCallback(async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    if (previewActive) {
      stopPreview();
      return;
    }
    if (!isDesktopRecorder) {
      setNoticeMsg('Live source thumbnail preview is available in Jarvis Desktop. Use Start Capture below in browser mode.');
      return;
    }
    if (!selectedSource) {
      setErrorMsg('Select a screen or window first.');
      return;
    }
    const reqId = livePreviewGuardRef.current.next();
    try {
      const stream = await acquireDesktopVideoStream(selectedSource, false);
      if (unmountedRef.current || !livePreviewGuardRef.current.isCurrent(reqId)) {
        stopMediaStream(stream);
        return;
      }
      if (previewEndedCleanupRef.current) {
        previewEndedCleanupRef.current();
        previewEndedCleanupRef.current = null;
      }
      stopMediaStream(previewStreamRef.current);
      previewStreamRef.current = stream;
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
        await previewVideoRef.current.play().catch(() => {});
        if (unmountedRef.current || !livePreviewGuardRef.current.isCurrent(reqId)) {
          if (previewStreamRef.current === stream) {
            previewStreamRef.current = null;
          }
          if (previewVideoRef.current && previewVideoRef.current.srcObject === stream) {
            previewVideoRef.current.srcObject = null;
          }
          stopMediaStream(stream);
          return;
        }
      }
      setPreviewActive(true);
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        const onEnded = () => {
          if (livePreviewGuardRef.current.isCurrent(reqId)) {
            stopPreview();
          }
        };
        videoTrack.addEventListener('ended', onEnded);
        previewEndedCleanupRef.current = () => {
          videoTrack.removeEventListener('ended', onEnded);
        };
      }
    } catch (err) {
      if (!unmountedRef.current && livePreviewGuardRef.current.isCurrent(reqId)) {
        setErrorMsg(classifyCaptureError(err));
      }
    }
  }, [acquireDesktopVideoStream, isDesktopRecorder, previewActive, selectedSource, stopPreview]);

  // Cancel any pending live preview acquisition and stop active preview when switching selected source while idle
  useEffect(() => {
    if (status === 'idle') {
      livePreviewGuardRef.current.invalidate();
      if (previewActive || previewStreamRef.current) {
        stopPreview();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSourceId]);

  const captureFrameToPng = useCallback(async (videoEl: HTMLVideoElement): Promise<{
    dataUrl: string;
    width: number;
    height: number;
  }> => {
    const width = videoEl.videoWidth;
    const height = videoEl.videoHeight;
    if (!width || !height || width <= 0 || height <= 0) {
      throw new Error('Capture frame has invalid dimensions (0x0).');
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context is unavailable.');
    }
    ctx.drawImage(videoEl, 0, 0, width, height);
    return {
      dataUrl: canvas.toDataURL('image/png'),
      width,
      height,
    };
  }, []);

  const handleCaptureScreenshot = useCallback(async () => {
    if (status !== 'idle' || !captureOpLockRef.current.tryAcquire()) return;
    setCapturingScreenshot(true);
    setErrorMsg(null);
    setNoticeMsg(null);

    try {
      if (isDesktopRecorder && bridge?.recorderSaveScreenshot) {
        if (!selectedSource) {
          setErrorMsg('Select a screen or window first to take a screenshot.');
          return;
        }
        let tempStream: MediaStream | null = null;
        let tempVideo: HTMLVideoElement | null = null;
        try {
          let targetVideo = previewVideoRef.current;
          if (!previewActive || !targetVideo || !targetVideo.videoWidth) {
            tempStream = await acquireDesktopVideoStream(selectedSource, false);
            if (unmountedRef.current) return;
            tempVideo = document.createElement('video');
            tempVideo.muted = true;
            tempVideo.playsInline = true;
            tempVideo.srcObject = tempStream;
            await tempVideo.play();
            await waitForVideoFrame(tempVideo, 4000);
            targetVideo = tempVideo;
          } else {
            await waitForVideoFrame(targetVideo, 2000);
          }
          if (unmountedRef.current) return;
          const frame = await captureFrameToPng(targetVideo);
          const autoName = customTitle.trim()
            ? sanitizeDisplayFileName(customTitle.trim())
            : buildAutoRecordingFileName('screenshot');
          const res = await bridge.recorderSaveScreenshot({
            dataUrl: frame.dataUrl,
            fileName: autoName,
            sourceName: selectedSource.name,
            sourceType: selectedSource.type,
            width: frame.width,
            height: frame.height,
          });
          if (unmountedRef.current) return;
          if (!res.ok) {
            setErrorMsg(res.error || 'Could not save screenshot.');
            return;
          }
          setNoticeMsg(`Screenshot saved locally as ${res.recording?.fileName ?? 'PNG'}.`);
          if (res.state) setDesktopState(res.state);
        } catch (err) {
          if (!unmountedRef.current) setErrorMsg(classifyCaptureError(err));
        } finally {
          if (tempVideo) tempVideo.srcObject = null;
          stopMediaStream(tempStream);
        }
        return;
      }

      // Browser preview screenshot fallback
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setErrorMsg('Screen capture is not supported in this browser.');
        return;
      }
      let stream: MediaStream | null = null;
      let tempVideo: HTMLVideoElement | null = null;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        if (unmountedRef.current) return;
        tempVideo = document.createElement('video');
        tempVideo.muted = true;
        tempVideo.playsInline = true;
        tempVideo.srcObject = stream;
        await tempVideo.play();
        await waitForVideoFrame(tempVideo, 4000);
        if (unmountedRef.current) return;
        const frame = await captureFrameToPng(tempVideo);
        const blob = await (await fetch(frame.dataUrl)).blob();
        const blobUrl = URL.createObjectURL(blob);
        const fileName = `${buildAutoRecordingFileName('screenshot')}.png`;
        setBrowserRecordings((prev) => [
          {
            id: `web_img_${Date.now()}`,
            title: fileName.replace(/\.png$/, ''),
            fileName,
            kind: 'screenshot',
            mimeType: 'image/png',
            sizeBytes: blob.size,
            durationMs: 0,
            createdAt: new Date().toISOString(),
            blobUrl,
          },
          ...prev,
        ]);
        setNoticeMsg('Screenshot captured locally in this browser session.');
      } catch (err) {
        if (!unmountedRef.current) setErrorMsg(classifyCaptureError(err));
      } finally {
        if (tempVideo) tempVideo.srcObject = null;
        stopMediaStream(stream);
      }
    } finally {
      captureOpLockRef.current.release();
      if (!unmountedRef.current) setCapturingScreenshot(false);
    }
  }, [
    acquireDesktopVideoStream,
    bridge,
    captureFrameToPng,
    customTitle,
    isDesktopRecorder,
    previewActive,
    selectedSource,
    status,
  ]);

  const buildCombinedStream = useCallback(
    async (
      videoStream: MediaStream,
      wantMic: boolean,
      wantSystemAudio: boolean
    ): Promise<{ stream: MediaStream; micUsed: boolean; systemAudioUsed: boolean; warning: string | null }> => {
      const warnings: string[] = [];
      let systemAudioUsed = videoStream.getAudioTracks().length > 0;
      if (wantSystemAudio && !systemAudioUsed) {
        warnings.push('System audio track was unavailable for this source; recording continued without it.');
      }

      let micStream: MediaStream | null = null;
      let micUsed = false;
      if (wantMic) {
        try {
          if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error('NotFoundError: Microphone API unavailable');
          }
          micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          micStreamRef.current = micStream;
          micUsed = micStream.getAudioTracks().length > 0;
        } catch (err) {
          warnings.push(`Microphone unavailable (${classifyCaptureError(err)}). Continuing without microphone.`);
        }
      }

      const finalStream = new MediaStream();
      for (const vTrack of videoStream.getVideoTracks()) {
        finalStream.addTrack(vTrack);
      }

      if (micUsed && systemAudioUsed && typeof AudioContext !== 'undefined') {
        const ctx = new AudioContext();
        audioCtxRef.current = ctx;
        const dest = ctx.createMediaStreamDestination();
        const sysSource = ctx.createMediaStreamSource(new MediaStream(videoStream.getAudioTracks()));
        const micSource = ctx.createMediaStreamSource(micStream!);
        sysSource.connect(dest);
        micSource.connect(dest);
        for (const aTrack of dest.stream.getAudioTracks()) {
          finalStream.addTrack(aTrack);
        }
      } else if (micUsed && micStream) {
        for (const aTrack of micStream.getAudioTracks()) {
          finalStream.addTrack(aTrack);
        }
      } else if (systemAudioUsed) {
        for (const aTrack of videoStream.getAudioTracks()) {
          finalStream.addTrack(aTrack);
        }
      }

      return {
        stream: finalStream,
        micUsed,
        systemAudioUsed,
        warning: warnings.length > 0 ? warnings.join(' ') : null,
      };
    },
    []
  );

  const handleStartRecording = useCallback(async () => {
    if (status !== 'idle' || !captureOpLockRef.current.tryAcquire()) return;
    setStarting(true);
    setErrorMsg(null);
    setNoticeMsg(null);

    if (typeof MediaRecorder === 'undefined') {
      captureOpLockRef.current.release();
      setStarting(false);
      setErrorMsg('MediaRecorder is unavailable in this environment.');
      return;
    }

    abortRequestedRef.current = false;
    writeFailedRef.current = false;
    writeErrorRef.current = null;
    stopInProgressRef.current = false;
    stopFinalizedRef.current = false;
    stopResultRef.current = null;
    bytesWrittenRef.current = 0;
    setBytesWritten(0);
    setElapsedMs(0);

    let captureStream: MediaStream | null = null;
    let pendingCreatedSessionId: string | null = null;
    try {
      stopPreview();
      if (isDesktopRecorder && bridge?.recorderStartSession && bridge.recorderAppendChunk) {
        if (!selectedSource) {
          setErrorMsg('Select a screen or window to record.');
          return;
        }
        try {
          captureStream = await acquireDesktopVideoStream(selectedSource, includeSystemAudio);
        } catch (err) {
          if (includeSystemAudio) {
            captureStream = await acquireDesktopVideoStream(selectedSource, false);
            if (!unmountedRef.current) {
              setNoticeMsg('System audio loopback was rejected by the OS for this source. Recording video without system audio.');
            }
          } else {
            throw err;
          }
        }
      } else {
        if (!navigator.mediaDevices?.getDisplayMedia) {
          setErrorMsg('Screen recording is not supported in this browser.');
          return;
        }
        captureStream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: activePreset.fps,
            ...(activePreset.maxWidth ? { width: { max: activePreset.maxWidth } } : {}),
            ...(activePreset.maxHeight ? { height: { max: activePreset.maxHeight } } : {}),
          },
          audio: includeSystemAudio,
        });
      }

      if (unmountedRef.current) {
        stopMediaStream(captureStream);
        return;
      }

      const mixed = await buildCombinedStream(captureStream, includeMic, includeSystemAudio);
      if (unmountedRef.current) {
        stopMediaStream(captureStream);
        cleanupCaptureResources();
        return;
      }

      recordingStreamRef.current = captureStream;

      const mimeType = pickSupportedVideoMimeType();
      const videoTrack = captureStream.getVideoTracks()[0];
      const trackSettings = videoTrack?.getSettings?.() ?? {};

      if (mixed.warning) {
        setNoticeMsg(mixed.warning);
      }

      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = mixed.stream;
        await previewVideoRef.current.play().catch(() => {});
      }

      let sessionId: string | null = null;
      if (isDesktopRecorder && bridge?.recorderStartSession && selectedSource) {
        const autoName = customTitle.trim()
          ? sanitizeDisplayFileName(customTitle.trim())
          : buildAutoRecordingFileName('video');
        const sessionRes = await bridge.recorderStartSession({
          sourceId: selectedSource.id,
          sourceType: selectedSource.type,
          sourceName: selectedSource.name,
          fileName: autoName,
          mimeType,
          qualityPreset,
          width: typeof trackSettings.width === 'number' ? trackSettings.width : selectedSource.width ?? undefined,
          height: typeof trackSettings.height === 'number' ? trackSettings.height : selectedSource.height ?? undefined,
          fps: typeof trackSettings.frameRate === 'number' ? Math.round(trackSettings.frameRate) : activePreset.fps,
          includeMic: mixed.micUsed,
          includeSystemAudio: mixed.systemAudioUsed,
        });
        if (sessionRes.ok && sessionRes.session) {
          pendingCreatedSessionId = sessionRes.session.sessionId;
        }
        if (unmountedRef.current) {
          stopMediaStream(captureStream);
          cleanupCaptureResources();
          if (pendingCreatedSessionId && bridge.recorderAbortSession) {
            await bridge.recorderAbortSession(pendingCreatedSessionId, 'View unmounted before recording began.');
          }
          return;
        }
        if (!sessionRes.ok || !sessionRes.session) {
          stopMediaStream(captureStream);
          cleanupCaptureResources();
          setErrorMsg(sessionRes.error || 'Could not initialize recording file on disk.');
          return;
        }
        sessionId = sessionRes.session.sessionId;
        activeSessionIdRef.current = sessionId;
        if (sessionRes.state) setDesktopState(sessionRes.state);
      }

      browserChunksRef.current = [];
      chunkWriteChainRef.current = Promise.resolve();
      let resolveStopDone = () => {};
      const stopDonePromise = new Promise<void>((res) => {
        resolveStopDone = res;
      });
      stopCompletionRef.current = { promise: stopDonePromise, resolve: resolveStopDone };

      const recorder = new MediaRecorder(mixed.stream, {
        mimeType,
        videoBitsPerSecond: activePreset.videoBitsPerSecond,
      });
      mediaRecorderRef.current = recorder;

      const finalizeRecording = async () => {
        if (stopFinalizedRef.current) return;
        stopFinalizedRef.current = true;

        const currentSessionId = activeSessionIdRef.current;
        const wasAbort = abortRequestedRef.current;
        const hadWriteError = writeFailedRef.current;
        const finalWriteErr = writeErrorRef.current;
        const finalDuration = computeTimerElapsedMs({
          startedAtMs: timerStartRef.current,
          pausedAtMs: timerPausedAtRef.current,
          accumulatedPausedMs: timerAccumPausedRef.current,
          status: timerPausedAtRef.current ? 'paused' : 'recording',
        });

        try {
          await chunkWriteChainRef.current;

          if (currentSessionId && bridge) {
            if (wasAbort && !hadWriteError && bridge.recorderAbortSession) {
              const res = await bridge.recorderAbortSession(currentSessionId, 'Cancelled by user.');
              stopResultRef.current = { ok: res.ok, error: res.error, bytesWritten: 0 };
              if (!unmountedRef.current) {
                if (res.state) setDesktopState(res.state);
                setNoticeMsg('Recording cancelled. Temporary file discarded.');
              }
            } else if (bridge.recorderStopSession) {
              const res = await bridge.recorderStopSession(currentSessionId);
              stopResultRef.current = {
                ok: res.ok,
                error: res.error,
                bytesWritten: bytesWrittenRef.current,
              };
              if (!unmountedRef.current) {
                if (!res.ok) {
                  setErrorMsg(
                    hadWriteError
                      ? `Recording stopped due to recorder/write error (${finalWriteErr || 'disk error'}). ${res.error || ''}`.trim()
                      : res.error || 'Failed to finalize recording.'
                  );
                } else if (hadWriteError) {
                  setNoticeMsg(`Partial recording preserved locally as ${res.recording?.fileName ?? 'WebM'} after error.`);
                } else {
                  setNoticeMsg(`Recording saved locally as ${res.recording?.fileName ?? 'WebM'}.`);
                }
                if (res.state) setDesktopState(res.state);
              }
            } else {
              stopResultRef.current = { ok: false, error: 'Recording stop API unavailable.', bytesWritten: bytesWrittenRef.current };
            }
            activeSessionIdRef.current = null;
          } else if (!wasAbort && browserChunksRef.current.length > 0 && !unmountedRef.current) {
            const blob = new Blob(browserChunksRef.current, { type: mimeType });
            const blobUrl = URL.createObjectURL(blob);
            const fileName = `${buildAutoRecordingFileName('video')}.webm`;
            setBrowserRecordings((prev) => [
              {
                id: `web_vid_${Date.now()}`,
                title: fileName.replace(/\.webm$/, ''),
                fileName,
                kind: 'video',
                mimeType,
                sizeBytes: blob.size,
                durationMs: finalDuration,
                createdAt: new Date().toISOString(),
                blobUrl,
              },
              ...prev,
            ]);
            stopResultRef.current = { ok: true, bytesWritten: blob.size };
            setNoticeMsg('Recording completed in this browser session. Use Download to save it.');
          } else {
            stopResultRef.current = { ok: true, bytesWritten: 0 };
          }
        } catch (err) {
          stopResultRef.current = {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            bytesWritten: bytesWrittenRef.current,
          };
          if (!unmountedRef.current) {
            setErrorMsg(stopResultRef.current.error || 'Failed to finalize recording.');
          }
        } finally {
          browserChunksRef.current = [];
          cleanupCaptureResources();
          if (previewVideoRef.current) {
            previewVideoRef.current.srcObject = null;
          }
          if (!unmountedRef.current) {
            setStatus('idle');
          }
          stopCompletionRef.current?.resolve();
          stopCompletionRef.current = null;
        }
      };

      const triggerControlledErrorStop = (errorMessage: string) => {
        if (!writeErrorRef.current) {
          writeErrorRef.current = errorMessage;
        }
        writeFailedRef.current = true;
        abortRequestedRef.current = false; // Preserve already-written partial footage
        if (!unmountedRef.current) {
          setErrorMsg(`Recording stopped due to an error: ${errorMessage}`);
          setStatus('saving');
        }
        if (stopInProgressRef.current) return;
        stopInProgressRef.current = true;
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            void finalizeRecording();
          }
        } else {
          // Chromium already transitioned to inactive without firing onstop; finalize explicitly
          void finalizeRecording();
        }
      };

      recorder.ondataavailable = (event: BlobEvent) => {
        if (!event.data || event.data.size === 0 || abortRequestedRef.current) return;
        if (sessionId && bridge?.recorderAppendChunk) {
          if (writeFailedRef.current) return;
          const blob = event.data;
          chunkWriteChainRef.current = chunkWriteChainRef.current
            .then(async () => {
              if (abortRequestedRef.current || writeFailedRef.current || !activeSessionIdRef.current) return;
              const buffer = await blob.arrayBuffer();
              const writeRes = await bridge.recorderAppendChunk!(sessionId!, new Uint8Array(buffer));
              const outcome = evaluateChunkWriteOutcome(writeRes, writeFailedRef.current);
              if (outcome.failed) {
                if (outcome.shouldStopRecorder && outcome.errorMessage) {
                  triggerControlledErrorStop(outcome.errorMessage);
                } else {
                  writeFailedRef.current = true;
                }
                return;
              }
              if (typeof writeRes.bytesWritten === 'number') {
                bytesWrittenRef.current = writeRes.bytesWritten;
                if (!unmountedRef.current) setBytesWritten(writeRes.bytesWritten);
              }
            })
            .catch((err) => {
              const errMsg = err instanceof Error ? err.message : String(err || 'IPC write rejection');
              const outcome = evaluateChunkWriteOutcome({ ok: false, error: errMsg }, writeFailedRef.current);
              if (outcome.failed) {
                if (outcome.shouldStopRecorder && outcome.errorMessage) {
                  triggerControlledErrorStop(outcome.errorMessage);
                } else {
                  writeFailedRef.current = true;
                }
              }
            });
        } else {
          browserChunksRef.current.push(event.data);
          bytesWrittenRef.current += event.data.size;
          if (!unmountedRef.current) setBytesWritten((prev) => prev + event.data.size);
        }
      };

      recorder.onerror = (event) => {
        const recErr = (event as Event & { error?: { name?: string; message?: string } }).error;
        const msg = recErr?.message || recErr?.name || 'The media recorder encountered a fatal capture error.';
        triggerControlledErrorStop(msg);
      };

      recorder.onstop = () => {
        void finalizeRecording();
      };

      // Handle user stopping screen share via OS/browser floating bar (explicit cleanup stored in ref)
      if (videoTrack) {
        const onTrackEnded = () => {
          if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive' && !stopInProgressRef.current) {
            stopInProgressRef.current = true;
            if (!unmountedRef.current) setStatus('saving');
            try {
              mediaRecorderRef.current.stop();
            } catch {
              stopCompletionRef.current?.resolve();
            }
          }
        };
        videoTrack.addEventListener('ended', onTrackEnded);
        videoEndedCleanupRef.current = () => {
          videoTrack.removeEventListener('ended', onTrackEnded);
        };
      }

      timerStartRef.current = Date.now();
      timerPausedAtRef.current = null;
      timerAccumPausedRef.current = 0;
      setStatus('recording');
      recorder.start(1000);
    } catch (err) {
      stopMediaStream(captureStream);
      cleanupCaptureResources();
      const abortId = activeSessionIdRef.current || pendingCreatedSessionId;
      if (abortId && bridge?.recorderAbortSession) {
        await bridge.recorderAbortSession(abortId, 'Start failed.').catch(() => {});
        activeSessionIdRef.current = null;
      }
      if (!unmountedRef.current) {
        setStatus('idle');
        setErrorMsg(classifyCaptureError(err));
      }
    } finally {
      captureOpLockRef.current.release();
      if (!unmountedRef.current) setStarting(false);
    }
  }, [
    acquireDesktopVideoStream,
    activePreset,
    bridge,
    buildCombinedStream,
    cleanupCaptureResources,
    customTitle,
    includeMic,
    includeSystemAudio,
    isDesktopRecorder,
    qualityPreset,
    selectedSource,
    status,
    stopPreview,
  ]);

  const handlePauseResume = useCallback(async () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    setErrorMsg(null);
    if (status === 'recording' && rec.state === 'recording') {
      rec.pause();
      timerPausedAtRef.current = Date.now();
      setStatus('paused');
      if (activeSessionIdRef.current && bridge?.recorderPauseSession) {
        const res = await bridge.recorderPauseSession(activeSessionIdRef.current);
        if (res.state) setDesktopState(res.state);
      }
    } else if (status === 'paused' && rec.state === 'paused') {
      rec.resume();
      if (timerPausedAtRef.current) {
        timerAccumPausedRef.current += Math.max(0, Date.now() - timerPausedAtRef.current);
        timerPausedAtRef.current = null;
      }
      setStatus('recording');
      if (activeSessionIdRef.current && bridge?.recorderResumeSession) {
        const res = await bridge.recorderResumeSession(activeSessionIdRef.current);
        if (res.state) setDesktopState(res.state);
      }
    }
  }, [bridge, status]);

  const handleStopRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (!rec || rec.state === 'inactive' || stopInProgressRef.current) return;
    abortRequestedRef.current = false;
    stopInProgressRef.current = true;
    setStatus('saving');
    rec.stop();
  }, []);

  const handleAbortRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (!rec || rec.state === 'inactive' || stopInProgressRef.current) return;
    abortRequestedRef.current = true;
    stopInProgressRef.current = true;
    setStatus('saving');
    rec.stop();
  }, []);

  const handleOpenPreview = useCallback(
    async (item: SavedRecordingItem) => {
      if (!bridge?.recorderReadChunk) return;
      const reqId = previewGuardRef.current.next();
      revokePreviewBlob();
      setPreviewRecord(item);
      setPreviewError(null);
      if (!item.exists) {
        setPreviewError('This file is no longer present in the local recordings folder.');
        setPreviewLoading(false);
        return;
      }
      if (item.sizeBytes > MAX_INLINE_PREVIEW_BYTES) {
        setPreviewError('This file exceeds 150 MB. Open it in your system media player for smooth playback.');
        setPreviewLoading(false);
        return;
      }
      setPreviewLoading(true);
      try {
        const parts: ArrayBuffer[] = [];
        let offset = 0;
        let eof = false;
        while (!eof) {
          const chunk = await bridge.recorderReadChunk(item.id, offset, 2 * 1024 * 1024);
          if (!previewGuardRef.current.isCurrent(reqId) || unmountedRef.current) {
            return;
          }
          if (!chunk.ok) {
            throw new Error(chunk.error || 'Could not read recording data.');
          }
          if (chunk.bytes && chunk.bytes.byteLength > 0) {
            const copy = new Uint8Array(chunk.bytes.byteLength);
            copy.set(chunk.bytes);
            parts.push(copy.buffer);
          }
          offset = chunk.offset ?? offset;
          eof = Boolean(chunk.eof) || !chunk.bytes || chunk.bytes.byteLength === 0;
        }
        const blob = new Blob(parts, { type: item.mimeType });
        const url = URL.createObjectURL(blob);
        if (!previewGuardRef.current.isCurrent(reqId) || unmountedRef.current) {
          URL.revokeObjectURL(url);
          return;
        }
        if (previewBlobUrlRef.current) {
          URL.revokeObjectURL(previewBlobUrlRef.current);
        }
        previewBlobUrlRef.current = url;
        setPreviewBlobUrl(url);
      } catch (err) {
        if (previewGuardRef.current.isCurrent(reqId) && !unmountedRef.current) {
          setPreviewError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (previewGuardRef.current.isCurrent(reqId) && !unmountedRef.current) {
          setPreviewLoading(false);
        }
      }
    },
    [bridge, revokePreviewBlob]
  );

  const handleClosePreview = useCallback(() => {
    previewGuardRef.current.invalidate();
    revokePreviewBlob();
    setPreviewLoading(false);
    setPreviewRecord(null);
    setPreviewError(null);
  }, [revokePreviewBlob]);

  const handleRenameSubmit = useCallback(
    async (id: string) => {
      if (!bridge?.recorderRename || !editingName.trim()) return;
      const res = await bridge.recorderRename(id, editingName.trim());
      if (!res.ok) {
        setErrorMsg(res.error || 'Rename failed.');
        return;
      }
      if (res.state) setDesktopState(res.state);
      if (previewRecord?.id === id && res.recording) {
        setPreviewRecord(res.recording);
      }
      setEditingId(null);
      setEditingName('');
    },
    [bridge, editingName, previewRecord]
  );

  const handleExport = useCallback(
    async (id: string) => {
      if (!bridge?.recorderExport) return;
      setErrorMsg(null);
      const res = await bridge.recorderExport(id);
      if (res.cancelled) return;
      if (!res.ok) {
        setErrorMsg(res.error || 'Export failed.');
        return;
      }
      setNoticeMsg(`Exported copy to ${res.exportedPath}`);
    },
    [bridge]
  );

  const handleDeleteConfirm = useCallback(
    async (id: string) => {
      if (!bridge?.recorderDelete) return;
      const res = await bridge.recorderDelete(id, true);
      if (!res.ok) {
        setErrorMsg(res.error || 'Delete failed.');
        return;
      }
      if (previewRecord?.id === id) {
        handleClosePreview();
      }
      if (res.state) setDesktopState(res.state);
      setConfirmDeleteId(null);
      setNoticeMsg('Recording deleted from local storage.');
    },
    [bridge, handleClosePreview, previewRecord]
  );

  const handleRemoveBrowserRecording = useCallback((id: string) => {
    setBrowserRecordings((prev) => {
      const target = prev.find((r) => r.id === id);
      if (target) URL.revokeObjectURL(target.blobUrl);
      return prev.filter((r) => r.id !== id);
    });
  }, []);

  const handleRecoverPartial = useCallback(
    async (fileName: string) => {
      if (!bridge?.recorderRecoverPartial) return;
      setBusyRecoveryFile(fileName);
      setErrorMsg(null);
      setNoticeMsg(null);
      try {
        const res = await bridge.recorderRecoverPartial(fileName);
        if (res.state) setDesktopState(res.state);
        if (!res.ok) {
          setErrorMsg(res.error || 'Could not recover temporary file. It was preserved on disk.');
          return;
        }
        setNoticeMsg(
          `Recovered "${res.recording?.fileName ?? fileName}". ${res.warning || ''}`.trim()
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyRecoveryFile(null);
      }
    },
    [bridge]
  );

  const handleDeletePartialConfirm = useCallback(
    async (fileName: string) => {
      if (!bridge?.recorderDeletePartial) return;
      setBusyRecoveryFile(fileName);
      setErrorMsg(null);
      try {
        const res = await bridge.recorderDeletePartial(fileName, true);
        if (res.state) setDesktopState(res.state);
        if (!res.ok) {
          setErrorMsg(res.error || 'Could not delete temporary file.');
          return;
        }
        setConfirmDeletePartName(null);
        setNoticeMsg(`Deleted temporary file ${fileName}.`);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyRecoveryFile(null);
      }
    },
    [bridge]
  );

  const handleReindexOrphans = useCallback(async () => {
    if (!bridge?.recorderReindexOrphans) return;
    setReindexing(true);
    setErrorMsg(null);
    try {
      const res = await bridge.recorderReindexOrphans();
      if (res.state) setDesktopState(res.state);
      if (!res.ok) {
        setErrorMsg(res.error || 'Could not scan and reindex recordings folder.');
        return;
      }
      setNoticeMsg(
        res.reindexedCount
          ? `Reindexed ${res.reindexedCount} local file(s) without deleting anything.`
          : 'No unindexed capture files found.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setReindexing(false);
    }
  }, [bridge]);

  const isActive = status === 'recording' || status === 'paused' || status === 'saving';
  const savedRecordings = desktopState?.recordings ?? [];
  const indexWarning = desktopState?.indexWarning ?? null;
  const pendingRecoveries = desktopState?.pendingRecoveries ?? [];

  if (!visible) return null;

  return (
    <div className="space-y-6 pb-8" data-testid="screen-recorder-view">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Screen Capture &amp; Recording
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Native local screen recording and PNG screenshots with zero external dependencies.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <Shield className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Local only · No cloud uploads</span>
          </div>
          {isActive && (
            <div
              role="status"
              data-testid="recording-active-indicator"
              className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-700 dark:text-rose-300"
            >
              <span
                className={`h-2 w-2 rounded-full bg-rose-500 ${
                  status === 'recording' ? 'animate-pulse' : ''
                }`}
              />
              <span>
                {status === 'paused'
                  ? 'PAUSED'
                  : status === 'saving'
                    ? 'SAVING'
                    : 'RECORDING'}
              </span>
              <span className="font-mono tabular-nums">
                {formatRecordingDuration(elapsedMs)}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Inline errors / notices */}
      {errorMsg && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-800 dark:text-rose-200"
        >
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-rose-700 underline dark:text-rose-300"
          >
            Dismiss
          </button>
        </div>
      )}
      {noticeMsg && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-900 dark:text-sky-200"
        >
          <span>{noticeMsg}</span>
          <button
            type="button"
            onClick={() => setNoticeMsg(null)}
            className="text-sky-800 underline dark:text-sky-300"
          >
            Dismiss
          </button>
        </div>
      )}
      {isDesktopRecorder && indexWarning && (
        <div
          role="alert"
          data-testid="recorder-index-warning"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-950 dark:text-amber-100"
        >
          <div className="space-y-0.5 min-w-0 flex-1">
            <div className="font-semibold">Recordings index warning</div>
            <div>{indexWarning.message}</div>
          </div>
          {bridge?.recorderReindexOrphans && (
            <button
              type="button"
              disabled={reindexing}
              onClick={() => void handleReindexOrphans()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-600/40 bg-amber-500/20 px-3 py-1.5 font-medium hover:bg-amber-500/30 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${reindexing ? 'animate-spin' : ''}`} />
              {reindexing ? 'Scanning…' : 'Scan & Reindex Files'}
            </button>
          )}
        </div>
      )}

      {/* Browser preview fallback notice */}
      {!isDesktopRecorder && (
        <GlassSurface className="p-4">
          <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
            Running in web preview mode. You can capture screen/window streams directly using your browser picker, and download finished WebM/PNG files locally. For multi-monitor thumbnail selection, persistent local library storage, rename, and native save dialogs, use the Jarvis Desktop Windows app.
          </p>
        </GlassSurface>
      )}

      {/* Main grid: Source picker + Live Preview & Controls */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Source Picker (Desktop mode) */}
        {isDesktopRecorder && (
          <GlassSurface className="p-5 xl:col-span-5 space-y-4">
            <SectionHeader
              title="Capture Source"
              meta={sourcesLoaded ? `${filteredSources.length} found` : 'Not loaded'}
              action={
                <button
                  type="button"
                  onClick={() => void handleRefreshSources()}
                  disabled={loadingSources || isActive}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/80 bg-white/80 px-2.5 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingSources ? 'animate-spin' : ''}`} />
                  {sourcesLoaded ? 'Refresh Sources' : 'Load Sources'}
                </button>
              }
            />

            {/* Segmented filter */}
            <div className="inline-flex rounded-lg border border-slate-300/70 bg-slate-100/80 p-0.5 dark:border-sky-200/12 dark:bg-slate-900/60">
              {(['all', 'screen', 'window'] as SourceFilter[]).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setSourceFilter(tab)}
                  disabled={isActive}
                  className={`rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors ${
                    sourceFilter === tab
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-sky-500/20 dark:text-sky-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {tab === 'all' ? 'All' : tab === 'screen' ? 'Screens' : 'Windows'}
                </button>
              ))}
            </div>

            {!sourcesLoaded ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300/80 px-4 py-10 text-center dark:border-sky-200/15">
                <Monitor className="h-8 w-8 text-slate-400 dark:text-slate-500 mb-2" />
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  No capture preview loaded yet
                </p>
                <p className="mt-1 max-w-xs text-xs text-slate-500 dark:text-slate-400">
                  Jarvis never captures your screen automatically. Click Load Sources when you want to pick a monitor or window.
                </p>
              </div>
            ) : filteredSources.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300/80 px-4 py-8 text-center text-xs text-slate-500 dark:border-sky-200/15 dark:text-slate-400">
                No matching screens or windows found. Click Refresh Sources to scan again.
              </div>
            ) : (
              <div className="grid max-h-[380px] grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
                {filteredSources.map((src) => {
                  const selected = src.id === selectedSourceId;
                  return (
                    <button
                      key={src.id}
                      type="button"
                      disabled={isActive}
                      onClick={() => setSelectedSourceId(src.id)}
                      className={`group overflow-hidden rounded-xl border text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-60 ${
                        selected
                          ? 'border-sky-500 bg-sky-500/8 dark:border-sky-400 dark:bg-sky-500/12'
                          : 'border-slate-300/70 bg-white/60 hover:border-slate-400 dark:border-sky-200/10 dark:bg-slate-900/45 dark:hover:border-sky-300/30'
                      }`}
                    >
                      <div className="aspect-video w-full overflow-hidden bg-slate-950/90 flex items-center justify-center">
                        {src.thumbnailDataUrl ? (
                          <img
                            src={src.thumbnailDataUrl}
                            alt={src.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <Monitor className="h-6 w-6 text-slate-500" />
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 px-2.5 py-2">
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                            {src.name}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {src.type === 'screen'
                              ? src.width && src.height
                                ? `${src.width}×${src.height}${src.isPrimary ? ' · Primary' : ''}`
                                : src.isPrimary
                                  ? 'Primary display'
                                  : 'Display'
                              : 'Window'}
                          </div>
                        </div>
                        {selected && (
                          <Check className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </GlassSurface>
        )}

        {/* Live Preview & Recording Controls */}
        <GlassSurface className={`p-5 space-y-4 ${isDesktopRecorder ? 'xl:col-span-7' : 'xl:col-span-12'}`}>
          <SectionHeader
            title="Live Preview & Controls"
            meta={isActive ? `${formatBytesCompact(bytesWritten)} written` : activePreset.label}
            action={
              isDesktopRecorder && status === 'idle' ? (
                <button
                  type="button"
                  onClick={() => void handleTogglePreview()}
                  disabled={!selectedSource}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/80 bg-white/80 px-2.5 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {previewActive ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  {previewActive ? 'Stop Preview' : 'Preview Source'}
                </button>
              ) : undefined
            }
          />

          <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-slate-300/70 bg-slate-950 dark:border-sky-200/12">
            <video
              ref={previewVideoRef}
              muted
              playsInline
              className="h-full w-full object-contain"
            />
            {!previewActive && !isActive && (
              <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
                <Video className="h-9 w-9 text-slate-600 mb-2" />
                <p className="text-sm font-medium text-slate-300">
                  {isDesktopRecorder
                    ? selectedSource
                      ? `Ready to capture "${selectedSource.name}"`
                      : 'Select a screen or window to begin'
                    : 'Click Start Recording or Capture PNG to choose a source'}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Output format: WebM (VP9/VP8 + Opus) · Screenshots: PNG
                </p>
              </div>
            )}
          </div>

          {/* Options row */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                Quality &amp; Resolution
              </span>
              <select
                value={qualityPreset}
                disabled={isActive}
                onChange={(e) => setQualityPreset(e.target.value as RecordingQualityPresetId)}
                className="w-full rounded-lg border border-slate-300/80 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100"
              >
                {RECORDING_QUALITY_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} — {p.description}
                  </option>
                ))}
              </select>
              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                {activePreset.resourceNote}
              </span>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                File Name (Optional)
              </span>
              <input
                type="text"
                value={customTitle}
                disabled={isActive}
                maxLength={80}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder="Automatic timestamp if left blank"
                className="w-full rounded-lg border border-slate-300/80 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-60 dark:border-sky-200/15 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500"
              />
            </label>
          </div>

          {/* Audio toggles */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={isActive}
              onClick={() => setIncludeMic((prev) => !prev)}
              aria-pressed={includeMic}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
                includeMic
                  ? 'border-sky-500/50 bg-sky-500/12 text-sky-900 dark:border-sky-400/40 dark:text-sky-100'
                  : 'border-slate-300/80 bg-white/70 text-slate-600 dark:border-sky-200/12 dark:bg-slate-900/50 dark:text-slate-400'
              }`}
            >
              {includeMic ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
              Microphone {includeMic ? 'On' : 'Off'}
            </button>

            <button
              type="button"
              disabled={isActive}
              onClick={() => setIncludeSystemAudio((prev) => !prev)}
              aria-pressed={includeSystemAudio}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60 ${
                includeSystemAudio
                  ? 'border-sky-500/50 bg-sky-500/12 text-sky-900 dark:border-sky-400/40 dark:text-sky-100'
                  : 'border-slate-300/80 bg-white/70 text-slate-600 dark:border-sky-200/12 dark:bg-slate-900/50 dark:text-slate-400'
              }`}
            >
              {includeSystemAudio ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
              System Audio {includeSystemAudio ? 'On' : 'Off'}
            </button>

            {includeSystemAudio && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {desktopState?.capabilities.systemAudioLoopbackNote ??
                  'System audio support depends on your OS and selected source.'}
              </span>
            )}
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-300/60 pt-4 dark:border-sky-200/10">
            <div className="flex flex-wrap items-center gap-2.5">
              {status === 'idle' ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleStartRecording()}
                    disabled={starting || capturingScreenshot || (isDesktopRecorder && !selectedSource)}
                    className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-50"
                  >
                    <Video className="h-4 w-4" />
                    {starting ? 'Starting…' : 'Start Recording'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCaptureScreenshot()}
                    disabled={starting || capturingScreenshot || (isDesktopRecorder && !selectedSource)}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-300/80 bg-white px-4 py-2 text-xs font-medium text-slate-900 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-sky-200/18 dark:bg-slate-900/70 dark:text-slate-100 dark:hover:bg-slate-800"
                  >
                    <Camera className="h-4 w-4" />
                    {capturingScreenshot ? 'Capturing…' : 'Capture PNG'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void handlePauseResume()}
                    disabled={status === 'saving'}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-300/80 bg-white px-3.5 py-2 text-xs font-semibold text-slate-900 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-sky-200/20 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                  >
                    {status === 'paused' ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                    {status === 'paused' ? 'Resume' : 'Pause'}
                  </button>
                  <button
                    type="button"
                    onClick={handleStopRecording}
                    disabled={status === 'saving'}
                    className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    {status === 'saving' ? 'Saving…' : 'Stop & Save'}
                  </button>
                  <button
                    type="button"
                    onClick={handleAbortRecording}
                    disabled={status === 'saving'}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 px-3 py-2 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-300"
                  >
                    <X className="h-3.5 w-3.5" />
                    Cancel
                  </button>
                </>
              )}
            </div>

            {isActive && (
              <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {formatRecordingDuration(elapsedMs)}
              </span>
            )}
          </div>
        </GlassSurface>
      </div>

      {/* Preview Modal / Inline Viewer */}
      {previewRecord && (
        <GlassSurface className="p-5 space-y-3">
          <SectionHeader
            title={previewRecord.title}
            meta={`${previewRecord.fileName} · ${formatBytesCompact(previewRecord.sizeBytes)}`}
            action={
              <button
                type="button"
                onClick={handleClosePreview}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300/80 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-sky-200/15 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <X className="h-3.5 w-3.5" />
                Close
              </button>
            }
          />
          {previewLoading ? (
            <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
              Loading local preview…
            </div>
          ) : previewError ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
              <span>{previewError}</span>
              {bridge?.recorderOpen && previewRecord.exists && (
                <button
                  type="button"
                  onClick={() => void bridge.recorderOpen!(previewRecord.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/20 px-3 py-1 font-medium hover:bg-amber-500/30"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open in System Player
                </button>
              )}
            </div>
          ) : previewBlobUrl ? (
            previewRecord.kind === 'screenshot' ? (
              <div className="overflow-hidden rounded-xl border border-slate-300/70 bg-slate-950 dark:border-sky-200/12">
                <img
                  src={previewBlobUrl}
                  alt={previewRecord.title}
                  className="mx-auto max-h-[480px] w-auto object-contain"
                />
              </div>
            ) : (
              <video
                src={previewBlobUrl}
                controls
                className="max-h-[480px] w-full rounded-xl border border-slate-300/70 bg-slate-950 dark:border-sky-200/12"
              />
            )
          ) : null}
        </GlassSurface>
      )}

      {/* Pending orphan .part recoveries (never auto-deleted) */}
      {isDesktopRecorder && pendingRecoveries.length > 0 && (
        <GlassSurface className="p-5 space-y-3" data-testid="pending-recoveries-panel">
          <SectionHeader
            title="Pending Recovery Files (.part)"
            meta={`${pendingRecoveries.length} orphan file(s) preserved`}
          />
          <div className="divide-y divide-slate-300/50 dark:divide-sky-200/8">
            {pendingRecoveries.map((part) => {
              const isConfirming = confirmDeletePartName === part.fileName;
              const isBusy = busyRecoveryFile === part.fileName;
              return (
                <div
                  key={part.fileName}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {part.fileName}
                      </span>
                      <span
                        className={`text-[11px] font-medium ${
                          part.headerValid
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {part.headerValid ? 'EBML header detected' : 'Unreadable / incomplete'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      {part.reason}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                      {formatBytesCompact(part.sizeBytes)} · {new Date(part.modifiedAt).toLocaleString('pt-PT')}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {bridge?.recorderRecoverPartial && (
                      <button
                        type="button"
                        disabled={isBusy || !part.headerValid}
                        onClick={() => void handleRecoverPartial(part.fileName)}
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-45"
                      >
                        Recover / Finalize
                      </button>
                    )}
                    {isConfirming ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeletePartialConfirm(part.fileName)}
                          className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-45"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeletePartName(null)}
                          className="rounded-lg border border-slate-300/80 px-2 py-1.5 text-xs text-slate-700 dark:border-sky-200/15 dark:text-slate-300"
                        >
                          Keep
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmDeletePartName(part.fileName)}
                        aria-label={`Delete temporary file ${part.fileName}`}
                        className="rounded-lg border border-rose-500/30 p-1.5 text-rose-700 hover:bg-rose-500/10 disabled:opacity-45 dark:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </GlassSurface>
      )}

      {/* Recordings Library */}
      <GlassSurface className="p-5 space-y-4">
        <SectionHeader
          title="Local Captures Library"
          meta={
            isDesktopRecorder
              ? `${savedRecordings.length} saved · Never auto-deleted`
              : `${browserRecordings.length} in current session`
          }
          action={
            isDesktopRecorder && bridge?.recorderOpenFolder ? (
              <button
                type="button"
                onClick={() => void bridge.recorderOpenFolder!()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/80 bg-white/80 px-2.5 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 dark:border-sky-200/15 dark:bg-slate-900/60 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                Open Folder
              </button>
            ) : undefined
          }
        />
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          {WEBM_SEEK_LIMITATION_NOTE}
        </p>

        {isDesktopRecorder ? (
          savedRecordings.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Your local recordings and PNG screenshots will appear here. Nothing is ever uploaded or sent to AI models automatically.
            </p>
          ) : (
            <div className="divide-y divide-slate-300/50 dark:divide-sky-200/8">
              {savedRecordings.map((item) => {
                const isEditing = editingId === item.id;
                const isConfirmDelete = confirmDeleteId === item.id;
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      {isEditing ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={editingName}
                            maxLength={80}
                            onChange={(e) => setEditingName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleRenameSubmit(item.id);
                              if (e.key === 'Escape') {
                                setEditingId(null);
                                setEditingName('');
                              }
                            }}
                            className="w-60 rounded-lg border border-sky-400 bg-white px-2.5 py-1 text-xs text-slate-900 focus:outline-none dark:bg-slate-900 dark:text-slate-100"
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => void handleRenameSubmit(item.id)}
                            className="rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setEditingName('');
                            }}
                            className="rounded-lg border border-slate-300/80 px-2.5 py-1 text-xs text-slate-700 dark:border-sky-200/15 dark:text-slate-300"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          {item.kind === 'screenshot' ? (
                            <Camera className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
                          ) : (
                            <Video className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
                          )}
                          <span className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                            {item.title}
                          </span>
                          {item.interrupted && (
                            <span className="text-[11px] font-medium text-amber-600 dark:text-amber-300">
                              (Interrupted)
                            </span>
                          )}
                          {!item.exists && (
                            <span className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                              (Missing on disk)
                            </span>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        <span>{item.fileName}</span>
                        <span>{formatBytesCompact(item.sizeBytes)}</span>
                        {item.kind === 'video' && (
                          <span>{formatRecordingDuration(item.durationMs)}</span>
                        )}
                        {item.width && item.height && (
                          <span>{item.width}×{item.height}</span>
                        )}
                        <span>{new Date(item.createdAt).toLocaleString('pt-PT')}</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleOpenPreview(item)}
                        disabled={!item.exists}
                        title="Preview capture"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300/80 px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-40 dark:border-sky-200/15 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Play className="h-3.5 w-3.5" />
                        Preview
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(item.id);
                          setEditingName(item.title);
                        }}
                        title="Rename"
                        aria-label={`Rename ${item.title}`}
                        className="rounded-lg border border-slate-300/80 p-1.5 text-slate-700 hover:bg-slate-100 dark:border-sky-200/15 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExport(item.id)}
                        disabled={!item.exists}
                        title="Export copy to folder"
                        aria-label={`Export ${item.title}`}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300/80 px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-40 dark:border-sky-200/15 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Export
                      </button>
                      <button
                        type="button"
                        onClick={() => void bridge?.recorderReveal?.(item.id)}
                        disabled={!item.exists}
                        title="Show in folder"
                        aria-label={`Show ${item.title} in folder`}
                        className="rounded-lg border border-slate-300/80 p-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-sky-200/15 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </button>
                      {isConfirmDelete ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleDeleteConfirm(item.id)}
                            className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-lg border border-slate-300/80 px-2 py-1.5 text-xs text-slate-700 dark:border-sky-200/15 dark:text-slate-300"
                          >
                            Keep
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(item.id)}
                          title="Delete recording"
                          aria-label={`Delete ${item.title}`}
                          className="rounded-lg border border-rose-500/30 p-1.5 text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : browserRecordings.length === 0 ? (
          <p className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Session captures will appear here for immediate preview and download.
          </p>
        ) : (
          <div className="divide-y divide-slate-300/50 dark:divide-sky-200/8">
            {browserRecordings.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                    {item.title}
                  </div>
                  <div className="flex items-center gap-3 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>{item.fileName}</span>
                    <span>{formatBytesCompact(item.sizeBytes)}</span>
                    {item.kind === 'video' && (
                      <span>{formatRecordingDuration(item.durationMs)}</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={item.blobUrl}
                    download={item.fileName}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300/80 px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 dark:border-sky-200/15 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </a>
                  <button
                    type="button"
                    onClick={() => handleRemoveBrowserRecording(item.id)}
                    aria-label={`Remove ${item.title}`}
                    className="rounded-lg border border-rose-500/30 p-1.5 text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </GlassSurface>
    </div>
  );
}
