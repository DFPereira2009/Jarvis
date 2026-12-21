import type { JarvisState } from './types';

export type VoiceUiState = 'idle' | 'listening' | 'processing' | 'speaking';

export const DEFAULT_VOICE_IDLE_RETURN_MS = 5000;

export function deriveVoiceUiState(input: {
  voiceState: JarvisState;
  sending: boolean;
  emergencyStop?: boolean;
}): VoiceUiState {
  if (input.voiceState === 'SPEAKING') return 'speaking';
  if (input.sending || input.voiceState === 'PROCESSING' || input.voiceState === 'THINKING') {
    return 'processing';
  }
  if (input.voiceState === 'LISTENING') return 'listening';
  return 'idle';
}

export function formatVoiceStateLabel(state: VoiceUiState): string {
  switch (state) {
    case 'listening':
      return 'Listening';
    case 'processing':
      return 'Processing';
    case 'speaking':
      return 'Speaking';
    case 'idle':
    default:
      return 'Standby';
  }
}

export interface AdaptiveVoiceSnapshot {
  uiState: VoiceUiState;
  voiceEngaged: boolean;
  expanded: boolean;
  orbCompact: boolean;
  returningToIdle: boolean;
}

/**
 * Pure deterministic controller for adaptive voice conversation layout & 5s idle-return transitions.
 * - Never drops messages or interrupts ongoing speech/processing.
 * - Cancels pending idle countdown cleanly if voice activity resumes (no flicker).
 */
export class AdaptiveVoiceController {
  private readonly idleReturnDelayMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private voiceEngaged = false;
  private expanded = false;
  private returningToIdle = false;
  private uiState: VoiceUiState = 'idle';
  private listeners = new Set<(snap: AdaptiveVoiceSnapshot) => void>();

  constructor(idleReturnDelayMs = DEFAULT_VOICE_IDLE_RETURN_MS) {
    this.idleReturnDelayMs = Math.max(0, idleReturnDelayMs);
  }

  public getSnapshot(): AdaptiveVoiceSnapshot {
    return {
      uiState: this.uiState,
      voiceEngaged: this.voiceEngaged,
      expanded: this.expanded,
      orbCompact: this.expanded,
      returningToIdle: this.returningToIdle,
    };
  }

  public subscribe(fn: (snap: AdaptiveVoiceSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) {
      fn(snap);
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  public update(nextUiState: VoiceUiState, sourceHint: 'voice' | 'text' = 'voice'): AdaptiveVoiceSnapshot {
    const prevKey = `${this.uiState}:${this.voiceEngaged}:${this.expanded}:${this.returningToIdle}`;
    this.uiState = nextUiState;

    if (nextUiState === 'listening' || nextUiState === 'speaking') {
      // Genuine active voice interaction -> engage and expand immediately
      this.clearTimer();
      this.voiceEngaged = true;
      this.expanded = true;
      this.returningToIdle = false;
    } else if (nextUiState === 'processing') {
      if (this.voiceEngaged || sourceHint === 'voice') {
        this.clearTimer();
        this.voiceEngaged = true;
        this.expanded = true;
        this.returningToIdle = false;
      }
    } else {
      // nextUiState === 'idle'
      if (this.voiceEngaged && this.expanded && this.timer === null) {
        this.returningToIdle = true;
        this.timer = setTimeout(() => {
          this.timer = null;
          if (this.uiState === 'idle') {
            this.voiceEngaged = false;
            this.expanded = false;
            this.returningToIdle = false;
            this.emit();
          }
        }, this.idleReturnDelayMs);
      }
    }

    const nextKey = `${this.uiState}:${this.voiceEngaged}:${this.expanded}:${this.returningToIdle}`;
    if (nextKey !== prevKey) {
      this.emit();
    }
    return this.getSnapshot();
  }

  public collapseNow(): AdaptiveVoiceSnapshot {
    if (this.uiState !== 'idle') {
      return this.getSnapshot();
    }
    this.clearTimer();
    this.voiceEngaged = false;
    this.expanded = false;
    this.returningToIdle = false;
    this.emit();
    return this.getSnapshot();
  }

  public dispose(): void {
    this.clearTimer();
    this.listeners.clear();
  }
}
