/**
 * TASK-C-VAD: 100% Local In-Browser Voice Activity Detection & Hands-Free Barge-In.
 * Zero cloud audio upload, $0 spend, zero external WASM weight on initial load.
 * Uses adaptive noise floor + RMS energy + speech-band zero-crossing rate (ZCR) to distinguish
 * human speech from ambient fan noise or sharp keyboard clicks, interrupting Julia mid-speech.
 */

export type VadState = "calibrating" | "silence" | "speech" | "barge-in";

export interface VadFrameStats {
  rms: number;
  zcr: number;
  peak: number;
}

export interface VadConfig {
  /** Minimum RMS threshold even in dead-quiet rooms (default 0.03). */
  minRms?: number;
  /** Multiplier above adaptive noise floor to classify speech (default 2.6). */
  snrMultiplier?: number;
  /** Valid zero-crossing rate band for human speech (filters DC hum & sharp clicks). */
  minZcr?: number;
  maxZcr?: number;
  /** Frames used to calibrate initial ambient noise floor (default 6). */
  calibrationFrames?: number;
  /** Consecutive speech-positive frames required before triggering speech/barge-in (default 3). */
  minSpeechFrames?: number;
  /** Consecutive silent frames before ending speech (hangover, default 10). */
  hangoverFrames?: number;
}

export interface VadUpdateResult {
  state: VadState;
  speaking: boolean;
  bargeInTriggered: boolean;
  speechStarted: boolean;
  speechEnded: boolean;
  rms: number;
  zcr: number;
  noiseFloor: number;
  bargeInCount: number;
}

/** Compute normalized RMS, peak, and zero-crossing rate for a time-domain float frame (-1..1). Pure. */
export function analyzeAudioFrame(samples: Float32Array | number[]): VadFrameStats {
  const n = samples.length;
  if (n === 0) return { rms: 0, zcr: 0, peak: 0 };
  let sq = 0;
  let peak = 0;
  let crossings = 0;
  let prev = samples[0] ?? 0;
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(samples[i]) ? samples[i] : 0;
    const av = Math.abs(v);
    if (av > peak) peak = av;
    sq += v * v;
    if (i > 0 && ((prev >= 0 && v < 0) || (prev < 0 && v >= 0))) {
      crossings += 1;
    }
    prev = v;
  }
  return {
    rms: Math.sqrt(sq / n),
    zcr: n > 1 ? crossings / (n - 1) : 0,
    peak,
  };
}

/**
 * Stateful local VAD + Barge-In detector.
 * Feed AnalyserNode float time-domain frames (~30Hz); fires barge-in immediately when the user
 * speaks over Julia so playback cancels cleanly with zero cloud upload.
 */
export class SpeechActivityDetector {
  private readonly minRms: number;
  private readonly snrMultiplier: number;
  private readonly minZcr: number;
  private readonly maxZcr: number;
  private readonly calibrationFrames: number;
  private readonly minSpeechFrames: number;
  private readonly hangoverFrames: number;

  private framesSeen = 0;
  private noiseFloor = 0.012;
  private speechStreak = 0;
  private silenceStreak = 0;
  private speaking = false;
  private bargeInCount = 0;
  private state: VadState = "calibrating";

  constructor(cfg: VadConfig = {}) {
    this.minRms = cfg.minRms ?? 0.03;
    this.snrMultiplier = cfg.snrMultiplier ?? 2.6;
    this.minZcr = cfg.minZcr ?? 0.015;
    this.maxZcr = cfg.maxZcr ?? 0.35;
    this.calibrationFrames = cfg.calibrationFrames ?? 6;
    this.minSpeechFrames = cfg.minSpeechFrames ?? 3;
    this.hangoverFrames = cfg.hangoverFrames ?? 10;
  }

  reset(): void {
    this.framesSeen = 0;
    this.noiseFloor = 0.012;
    this.speechStreak = 0;
    this.silenceStreak = 0;
    this.speaking = false;
    this.state = "calibrating";
  }

  getState(): VadState {
    return this.state;
  }

  getBargeInCount(): number {
    return this.bargeInCount;
  }

  /** Process one local audio frame. Pass juliaSpeaking=true when Julia's audio is currently playing. */
  processFrame(samples: Float32Array | number[], juliaSpeaking = false): VadUpdateResult {
    const { rms, zcr } = analyzeAudioFrame(samples);
    this.framesSeen += 1;

    if (this.framesSeen <= this.calibrationFrames) {
      // Exponentially estimate initial room noise floor during brief calibration window
      this.noiseFloor = this.framesSeen === 1 ? Math.max(0.004, rms) : this.noiseFloor * 0.7 + rms * 0.3;
      this.state = "calibrating";
      return {
        state: this.state,
        speaking: false,
        bargeInTriggered: false,
        speechStarted: false,
        speechEnded: false,
        rms,
        zcr,
        noiseFloor: this.noiseFloor,
        bargeInCount: this.bargeInCount,
      };
    }

    // Slightly higher threshold while Julia speaks to avoid speaker echo false-triggering
    const echoGuard = juliaSpeaking ? 1.35 : 1.0;
    const threshold = Math.max(this.minRms * echoGuard, this.noiseFloor * this.snrMultiplier * echoGuard);
    const inSpeechBand = zcr >= this.minZcr && zcr <= this.maxZcr;
    const isVoiceLike = rms >= threshold && inSpeechBand;

    let speechStarted = false;
    let speechEnded = false;
    let bargeInTriggered = false;

    if (isVoiceLike) {
      this.speechStreak += 1;
      this.silenceStreak = 0;
      if (!this.speaking && this.speechStreak >= this.minSpeechFrames) {
        this.speaking = true;
        speechStarted = true;
        if (juliaSpeaking) {
          bargeInTriggered = true;
          this.bargeInCount += 1;
          this.state = "barge-in";
        } else {
          this.state = "speech";
        }
      } else if (this.speaking) {
        this.state = juliaSpeaking ? "barge-in" : "speech";
      }
    } else {
      this.speechStreak = 0;
      // Slowly adapt ambient noise floor during silence
      if (!this.speaking) {
        // Cap impulse spikes so loud keyboard clicks never poison the ambient noise floor
        const capped = Math.min(rms, Math.max(this.minRms, this.noiseFloor * 2.0));
        this.noiseFloor = Math.max(0.004, Math.min(0.05, this.noiseFloor * 0.94 + capped * 0.06));
      }
      if (this.speaking) {
        this.silenceStreak += 1;
        if (this.silenceStreak >= this.hangoverFrames) {
          this.speaking = false;
          speechEnded = true;
          this.state = "silence";
        }
      } else {
        this.state = "silence";
      }
    }

    return {
      state: this.state,
      speaking: this.speaking,
      bargeInTriggered,
      speechStarted,
      speechEnded,
      rms,
      zcr,
      noiseFloor: this.noiseFloor,
      bargeInCount: this.bargeInCount,
    };
  }
}