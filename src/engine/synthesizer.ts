/** Browser-only $0 synthesis: Instant (Web Speech) and opt-in Kokoro-82M neural. */
import type { SpeechPlan } from "./classifier";
import {
  GeminiLiveSession,
  WorkerAudioError,
  pcm16BytesToFloat32,
  requestJuliaWorker,
  type AudioEnduranceSnapshot,
  type TokenMintResult,
  type VoiceLatencyMetrics,
  type WebSocketCtor,
} from "./tokenWorker";

export type SynthMode = "instant" | "kokoro" | "gemini-proxy";

/** Voices the server-side proxy allows. No API key ever lives in this client code. */
export const GEMINI_VOICES = ["Kore", "Sulafat", "Aoede", "Leda"] as const;
export type GeminiVoiceName = (typeof GEMINI_VOICES)[number];

export interface GeminiProxyHealth {
  ok: boolean;
  keyConfigured: boolean;
  authRequired: boolean;
  model: string;
  fallbackModel?: string | null;
  uptimeSec?: number;
  defaultVoice: string;
  voices: string[];
  limits?: { maxRpm: number; maxRpd: number; usedToday: number };
}

export type FailSafeCode = "quota_exceeded" | "network_error";

/** Outcome of speakWithFailSafe: which engine actually spoke, and why a fallback happened. */
export interface SpeakResult {
  engineUsed: "gemini" | "browser-fallback";
  fallbackTriggered: boolean;
  fallbackCode?: string;
  fallbackReason?: string;
  cooldownRemainingSec?: number;
  /** Gemini model that produced the audio (from the proxy's X-Voice-Model header or Live session). */
  modelUsed?: string;
  /** Measured end-to-end voice latency breakdown (Gemini Live worker path). */
  latency?: VoiceLatencyMetrics;
}

export interface FailSafeOptions {
  proxyUrl: string;
  proxyToken?: string;
  voiceName?: GeminiVoiceName;
  timeoutMs?: number;
  simulateFailure?: FailSafeCode;
  fetchImpl?: typeof fetch;
  onStatus?: StatusFn;
  onAudioLevel?: AudioLevelFn;
  onSpeakingChange?: SpeakingChangeFn;
}

const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_COOLDOWN_SEC = 60;

class ProxyFailure extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly httpStatus?: number,
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

export const DEFAULT_PROXY_URL = "http://127.0.0.1:8787";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * Validate a proxy base URL.
 * Allows HTTPS hosts (for Miu's cloud) or HTTP loopback (local dev only).
 * Rejects embedded credentials, query strings, hashes, and plain HTTP on non-loopback hosts.
 */
export function sanitizeProxyUrl(raw: string | null | undefined): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  const isHttps = u.protocol === "https:";
  const isLoopbackHttp = u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
  if (!isHttps && !isLoopbackHttp) return null;
  const cleanPath = u.pathname.replace(/\/+$/, "");
  return `${u.origin}${cleanPath}`;
}

/**
 * Resolve the initial voice proxy URL from ?proxy= (URL query) or VITE_VOICE_PROXY_URL.
 * Security: NEVER reads tokens, API keys, or secrets from URL query parameters.
 */
export function resolveInitialProxyUrl(
  search?: string,
  envUrl?: string,
): { proxyUrl: string; autoCheck: boolean } {
  if (search) {
    const params = new URLSearchParams(search);
    const fromQuery = sanitizeProxyUrl(params.get("proxy"));
    if (fromQuery) return { proxyUrl: fromQuery, autoCheck: true };
  }
  const fromEnv = sanitizeProxyUrl(envUrl);
  if (fromEnv) return { proxyUrl: fromEnv, autoCheck: true };
  return { proxyUrl: DEFAULT_PROXY_URL, autoCheck: false };
}

const proxyBase = (proxyUrl: string) => proxyUrl.trim().replace(/\/+$/, "");

export async function checkGeminiProxyHealth(proxyUrl: string): Promise<GeminiProxyHealth> {
  const res = await fetch(`${proxyBase(proxyUrl)}/health`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Proxy health check failed (HTTP ${res.status})`);
  return (await res.json()) as GeminiProxyHealth;
}
export type StatusFn = (message: string) => void;

/** Live speech energy, 0..1, called every animation frame while audio plays; always ends with 0. */
export type AudioLevelFn = (level: number) => void;
/** true when speech starts, false when it ends or is stopped. */
export type SpeakingChangeFn = (speaking: boolean) => void;

export interface ReactiveOptions {
  onAudioLevel?: AudioLevelFn;
  onSpeakingChange?: SpeakingChangeFn;
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Gentle time-based speech envelope (0..1), used when no real audio analyser is available. Pure. */
export function speechEnvelope(tSec: number): number {
  const syllable = 0.5 + 0.5 * Math.sin(tSec * Math.PI * 2 * 4.1);
  const phrase = 0.5 + 0.5 * Math.sin(tSec * Math.PI * 2 * 0.7 + 1.2);
  const flutter = 0.5 + 0.5 * Math.sin(tSec * Math.PI * 2 * 7.3 + 0.4);
  return clamp01(0.12 + 0.5 * syllable * (0.55 + 0.45 * phrase) + 0.18 * flutter * syllable);
}

function scheduleFrame(fn: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(fn);
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(fn, 33);
  return () => clearTimeout(id);
}

const hasReactive = (r?: ReactiveOptions): r is ReactiveOptions => !!r && (!!r.onAudioLevel || !!r.onSpeakingChange);

/**
 * Reports a 0..1 level for a playing <audio> element. Tries AudioContext + MediaElementSource + Analyser
 * (fftSize 256, normalised RMS); if that is unavailable (jsdom, fake audio) it falls back to speechEnvelope.
 * Returns an idempotent stop function that resets the level to 0 and speaking to false.
 */
function startAudioMeter(audio: unknown, r?: ReactiveOptions): () => void {
  if (!hasReactive(r)) return () => {};
  let ctx: AudioContext | null = null;
  let source: MediaElementAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;
  try {
    const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
    const Ctx = g.AudioContext ?? g.webkitAudioContext;
    if (Ctx) {
      ctx = new Ctx();
      source = ctx.createMediaElementSource(audio as HTMLMediaElement);
      try {
        analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        analyser.connect(ctx.destination);
      } catch {
        analyser = null;
        try {
          source.connect(ctx.destination); // keep the audio audible even without metering
        } catch {
          /* ignore */
        }
      }
      void ctx.resume?.().catch(() => {});
    }
  } catch {
    analyser = null;
    try {
      void ctx?.close?.().catch(() => {});
    } catch {
      /* ignore */
    }
    ctx = null;
  }
  const buf = analyser ? new Uint8Array(analyser.fftSize) : null;
  const t0 = Date.now();
  let smooth = 0;
  let stopped = false;
  let cancel: () => void = () => {};
  const tick = () => {
    if (stopped) return;
    let target: number;
    if (analyser && buf) {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        const x = (buf[i] - 128) / 128;
        sum += x * x;
      }
      target = clamp01(Math.sqrt(sum / buf.length) * 3.2);
    } else {
      target = speechEnvelope((Date.now() - t0) / 1000);
    }
    smooth += (target - smooth) * 0.55;
    r.onAudioLevel?.(clamp01(smooth));
    cancel = scheduleFrame(tick);
  };
  r.onSpeakingChange?.(true);
  tick();
  return () => {
    if (stopped) return;
    stopped = true;
    cancel();
    try {
      source?.disconnect();
      analyser?.disconnect();
      void ctx?.close?.().catch(() => {});
    } catch {
      /* ignore */
    }
    r.onAudioLevel?.(0);
    r.onSpeakingChange?.(false);
  };
}

interface SpeechMeter {
  bump(): void;
  setActive(active: boolean): void;
  stop(): void;
}

/** Procedural syllable envelope (~30fps) for Web Speech, which exposes no audio stream. Word boundaries bump it. */
function startSpeechMeter(r?: ReactiveOptions): SpeechMeter {
  if (!hasReactive(r)) return { bump() {}, setActive() {}, stop() {} };
  let active = false;
  let boost = 0;
  let smooth = 0;
  let stopped = false;
  const t0 = Date.now();
  const id = setInterval(() => {
    const t = (Date.now() - t0) / 1000;
    const syl = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 4.3) * (0.7 + 0.3 * Math.sin(t * Math.PI * 2 * 1.1));
    const target = active ? clamp01(0.16 + 0.42 * syl * (0.45 + 0.55 * boost) + 0.4 * boost) : 0;
    smooth += (target - smooth) * 0.5;
    boost *= 0.9;
    r.onAudioLevel?.(clamp01(smooth));
  }, 33);
  r.onSpeakingChange?.(true);
  return {
    bump() {
      boost = 1;
    },
    setActive(a) {
      active = a;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(id);
      r.onAudioLevel?.(0);
      r.onSpeakingChange?.(false);
    },
  };
}


const nowMs = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());

function getAudioContextCtor(): (typeof AudioContext) | null {
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

interface PersistentAudioGraph {
  ctx: AudioContext;
  gain: GainNode;
  analyser: AnalyserNode | null;
}

interface StreamEnduranceCallbacks {
  onAudioLevel?: AudioLevelFn;
  onSpeakingChange?: SpeakingChangeFn;
  onFirstAudioPlay?: () => void;
  onChunkScheduled?: (info: { underrun: boolean; oddByteCarried: boolean }) => void;
  onActiveSourcesChange?: (count: number) => void;
}

/**
 * Gapless low-latency Web Audio PCM16 streaming player.
 * Reuses a persistent O(1) GainNode -> AnalyserNode graph, preserves 16-bit sample alignment
 * across odd-byte chunk splits (preventing static/garble), and releases AudioBuffers immediately on end.
 */
class StreamingPcmPlayer {
  private readonly ctx: AudioContext;
  private readonly gain: GainNode;
  private readonly analyser: AnalyserNode | null;
  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private readonly reactive?: ReactiveOptions;
  private readonly onFirstAudioPlay?: () => void;
  private readonly onChunkScheduled?: StreamEnduranceCallbacks["onChunkScheduled"];
  private readonly onActiveSourcesChange?: StreamEnduranceCallbacks["onActiveSourcesChange"];
  private carryByte: number | null = null;
  private nextStartTime = 0;
  private started = false;
  private streamEnded = false;
  private stopped = false;
  private cancelRaf: () => void = () => {};
  private resolveDone: (() => void) | null = null;
  private readonly donePromise: Promise<void>;

  constructor(graph: PersistentAudioGraph, volume: number, opts?: StreamEnduranceCallbacks) {
    this.ctx = graph.ctx;
    this.gain = graph.gain;
    this.analyser = graph.analyser;
    this.gain.gain.value = clamp01(volume);
    this.reactive = opts && (opts.onAudioLevel || opts.onSpeakingChange) ? opts : undefined;
    this.onFirstAudioPlay = opts?.onFirstAudioPlay;
    this.onChunkScheduled = opts?.onChunkScheduled;
    this.onActiveSourcesChange = opts?.onActiveSourcesChange;
    this.donePromise = new Promise<void>((resolve) => {
      this.resolveDone = resolve;
    });
  }

  enqueuePcm16(pcm: Uint8Array, sampleRate: number): void {
    if (this.stopped || pcm.byteLength === 0) return;

    // Preserve 16-bit LE alignment across odd-byte WebSocket frame boundaries.
    let aligned = pcm;
    let oddByteCarried = false;
    if (this.carryByte !== null) {
      const merged = new Uint8Array(1 + pcm.byteLength);
      merged[0] = this.carryByte;
      merged.set(pcm, 1);
      this.carryByte = null;
      aligned = merged;
      oddByteCarried = true;
    }
    if ((aligned.byteLength & 1) === 1) {
      this.carryByte = aligned[aligned.byteLength - 1];
      aligned = aligned.subarray(0, aligned.byteLength - 1);
      oddByteCarried = true;
    }
    if (aligned.byteLength < 2) return;

    const samples = pcm16BytesToFloat32(aligned);
    if (samples.length === 0) return;
    const buffer = this.ctx.createBuffer(1, samples.length, sampleRate);
    if (typeof buffer.copyToChannel === "function") {
      buffer.copyToChannel(samples, 0);
    } else {
      buffer.getChannelData(0).set(samples);
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);

    const underrun = this.started && this.nextStartTime > 0 && this.ctx.currentTime > this.nextStartTime + 0.005;

    if (!this.started) {
      this.started = true;
      void this.ctx.resume?.().catch(() => {});
      this.startMeter();
      this.onFirstAudioPlay?.();
    }

    const startAt = Math.max(this.ctx.currentTime + 0.01, this.nextStartTime);
    this.nextStartTime = startAt + buffer.duration;
    this.activeSources.add(source);
    this.onActiveSourcesChange?.(this.activeSources.size);
    this.onChunkScheduled?.({ underrun, oddByteCarried });

    source.onended = () => {
      this.activeSources.delete(source);
      this.onActiveSourcesChange?.(this.activeSources.size);
      source.onended = null;
      try { source.disconnect(); } catch { /* ignore */ }
      try { source.buffer = null; } catch { /* ignore */ }
      this.maybeFinish();
    };
    source.start(startAt);
  }

  markStreamComplete(): void {
    this.streamEnded = true;
    this.carryByte = null;
    this.maybeFinish();
  }

  waitUntilDone(): Promise<void> {
    return this.donePromise;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.carryByte = null;
    this.cancelRaf();
    for (const s of this.activeSources) {
      try {
        s.onended = null;
        s.stop();
        s.disconnect();
        s.buffer = null;
      } catch {
        /* ignore */
      }
    }
    this.activeSources.clear();
    this.onActiveSourcesChange?.(0);
    if (this.started && hasReactive(this.reactive)) {
      this.reactive.onAudioLevel?.(0);
      this.reactive.onSpeakingChange?.(false);
    }
    const r = this.resolveDone;
    this.resolveDone = null;
    r?.();
  }

  private startMeter(): void {
    if (!hasReactive(this.reactive)) return;
    const analyser = this.analyser;
    const buf = analyser ? new Uint8Array(analyser.fftSize) : null;
    const t0 = Date.now();
    let smooth = 0;
    this.reactive.onSpeakingChange?.(true);
    const tick = () => {
      if (this.stopped) return;
      let target: number;
      if (analyser && buf) {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const x = (buf[i] - 128) / 128;
          sum += x * x;
        }
        target = clamp01(Math.sqrt(sum / buf.length) * 3.2);
      } else {
        target = speechEnvelope((Date.now() - t0) / 1000);
      }
      smooth += (target - smooth) * 0.55;
      this.reactive?.onAudioLevel?.(clamp01(smooth));
      this.cancelRaf = scheduleFrame(tick);
    };
    tick();
  }

  private maybeFinish(): void {
    if (this.stopped || !this.streamEnded || this.activeSources.size > 0) return;
    this.stop();
  }
}

const KOKORO_CDN = "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm";
const KOKORO_MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";

const VOICE_SCORES: Array<[RegExp, number]> = [
  [/natural/i, 50],
  [/online/i, 30],
  [/\b(aria|ava|jenny|natasha|libby|sonia)\b/i, 40],
  [/\b(samantha|karen|serena|moira)\b/i, 30],
  [/google (uk|us) english female|google uk english female/i, 25],
  [/female/i, 15],
  [/\b(david|mark|zira|james|fred|alex)\b/i, -30],
];

export function scoreVoice(v: { name: string; lang: string; localService?: boolean }): number {
  let s = /^en(-|_|$)/i.test(v.lang) ? 20 : -100;
  for (const [re, pts] of VOICE_SCORES) if (re.test(v.name)) s += pts;
  return s;
}

export function pickBestVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -Infinity;
  for (const v of voices) {
    const s = scoreVoice(v);
    if (s > bestScore) {
      best = v;
      bestScore = s;
    }
  }
  return best && bestScore > 0 ? best : voices[0] ?? null;
}

function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis;
  const now = synth.getVoices();
  if (now.length) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => resolve(synth.getVoices());
    synth.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
}

// Minimal shape of the kokoro-js API we use.
interface KokoroInstance {
  generate(text: string, opts: { voice: string; speed: number }): Promise<{ toBlob(): Blob }>;
}

export class JuliaSynthesizer {
  private token = 0;
  private audio: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private audioGraph: PersistentAudioGraph | null = null;
  private activePlayer: StreamingPcmPlayer | null = null;
  private turnsCompleted = 0;
  private chunksPlayed = 0;
  private underrunCount = 0;
  private oddByteCarries = 0;
  private activeAudioSources = 0;
  private sessionRotations = 0;
  private liveSession: GeminiLiveSession | null = null;
  private warmingSession: Promise<GeminiLiveSession | null> | null = null;
  private activeTurnAbort: AbortController | null = null;
  private kokoro: KokoroInstance | null = null;
  private loading: Promise<boolean> | null = null;
  private cooldownUntil = 0;
  private cooldownCode = "quota_exceeded";

  get kokoroReady(): boolean {
    return this.kokoro !== null;
  }

  /** Synchronously unlock/resume the shared AudioContext inside a click/submit gesture before any await. */
  unlockAudio(): AudioContext | null {
    const Ctx = getAudioContextCtor();
    if (!Ctx) return null;
    try {
      if (!this.audioCtx || this.audioCtx.state === "closed") {
        this.audioCtx = new Ctx();
        this.audioGraph = null;
      }
      if (this.audioCtx.state === "suspended") {
        void this.audioCtx.resume?.().catch(() => {});
      }
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  private getOrCreateAudioGraph(ctx: AudioContext): PersistentAudioGraph {
    if (this.audioGraph && this.audioGraph.ctx === ctx) return this.audioGraph;
    const gain = ctx.createGain();
    let analyser: AnalyserNode | null = null;
    try {
      if (typeof ctx.createAnalyser === "function") {
        analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        gain.connect(analyser);
        analyser.connect(ctx.destination);
      } else {
        gain.connect(ctx.destination);
      }
    } catch {
      analyser = null;
      try { gain.connect(ctx.destination); } catch { /* ignore */ }
    }
    this.audioGraph = { ctx, gain, analyser };
    return this.audioGraph;
  }

  /** Snapshot of cumulative memory/audio endurance counters for continuous multi-turn verification. */
  getHealthSnapshot(): AudioEnduranceSnapshot {
    return {
      turnsCompleted: this.turnsCompleted,
      chunksPlayed: this.chunksPlayed,
      underrunCount: this.underrunCount,
      oddByteCarries: this.oddByteCarries,
      activeAudioSources: this.activeAudioSources,
      sessionRotations: this.sessionRotations,
      audioGraphInitialized: this.audioGraph !== null,
      liveSessionWarm: this.isLiveSessionWarm(),
    };
  }

  /** True when a persistent Gemini Live WebSocket session is open, setupComplete, and ready for 0ms handshake turns. */
  isLiveSessionWarm(workerUrl?: string, voiceName?: GeminiVoiceName): boolean {
    if (!this.liveSession || !this.liveSession.isReady()) return false;
    if (workerUrl && voiceName) return this.liveSession.matches(workerUrl, voiceName);
    return true;
  }

  /** Close any cached/warm Gemini Live WebSocket session (call on PIN/voice/worker change or unmount). */
  closeLiveSession(): void {
    this.warmingSession = null;
    if (this.liveSession) {
      this.liveSession.close();
      this.liveSession = null;
    }
  }

  /**
   * Pre-warm a persistent Gemini Live WebSocket using a freshly minted ephemeral token
   * (e.g. from probeTokenWorker on PIN unlock) so Turn 1 has 0ms token mint + 0ms WS handshake.
   */
  async warmLiveSession(opts: {
    workerUrl: string;
    tokenResult: TokenMintResult;
    voiceName?: GeminiVoiceName;
    timeoutMs?: number;
    WebSocketImpl?: WebSocketCtor;
    onStatus?: StatusFn;
  }): Promise<boolean> {
    const targetVoice = (opts.tokenResult.voiceName as GeminiVoiceName | undefined) ?? opts.voiceName ?? "Kore";
    if (this.liveSession && this.liveSession.isReady() && this.liveSession.matches(opts.workerUrl, targetVoice)) {
      return true;
    }
    this.closeLiveSession();
    const session = new GeminiLiveSession({
      workerUrl: opts.workerUrl,
      wsUrl: opts.tokenResult.wsUrl,
      model: opts.tokenResult.model,
      voiceName: targetVoice,
      expireTime: opts.tokenResult.expireTime,
      WebSocketImpl: opts.WebSocketImpl,
    });
    const p = session
      .connect(opts.timeoutMs ?? 12_000)
      .then((ms) => {
        if (this.warmingSession === p) {
          this.liveSession = session;
          opts.onStatus?.(`Gemini Live WebSocket warm (${ms}ms setup · 0ms handshake ready).`);
          return session;
        }
        session.close();
        return null;
      })
      .catch(() => {
        session.close();
        return null;
      })
      .finally(() => {
        if (this.warmingSession === p) this.warmingSession = null;
      });
    this.warmingSession = p;
    const ready = await p;
    return ready !== null;
  }

  /** Ends the live level meter of whatever is currently speaking (idempotent). */
  private endReactive: (() => void) | null = null;

  stop(): void {
    this.token++;
    if (this.activeTurnAbort) {
      const a = this.activeTurnAbort;
      this.activeTurnAbort = null;
      a.abort();
    }
    if (this.activePlayer) {
      const p = this.activePlayer;
      this.activePlayer = null;
      p.stop();
    }
    const end = this.endReactive;
    this.endReactive = null;
    end?.();
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    if (this.audio) {
      this.audio.pause();
      this.audio = null;
    }
  }

  private wait(ms: number, my: number): Promise<void> {
    return new Promise((r) => setTimeout(r, my === this.token ? ms : 0));
  }

  async speakInstant(plan: SpeechPlan, onStatus: StatusFn = () => {}, reactive?: ReactiveOptions): Promise<void> {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      onStatus("Web Speech API is not available in this browser.");
      return;
    }
    this.stop();
    const my = this.token;
    const voices = await loadVoices();
    if (my !== this.token) return;
    const voice = pickBestVoice(voices);
    const p = plan.profile.prosody;
    onStatus(`Instant voice: ${voice?.name ?? "browser default"}`);
    const meter = startSpeechMeter(reactive);
    this.endReactive = meter.stop;
    try {
      for (let i = 0; i < plan.beats.length; i++) {
        if (my !== this.token) return;
        await new Promise<void>((resolve) => {
          const u = new SpeechSynthesisUtterance(plan.beats[i]);
          if (voice) u.voice = voice;
          u.lang = voice?.lang ?? "en-US";
          u.rate = p.rate;
          u.pitch = p.pitch;
          u.volume = p.volume;
          u.onboundary = () => meter.bump();
          u.onend = () => {
            meter.setActive(false);
            resolve();
          };
          u.onerror = () => {
            meter.setActive(false);
            resolve();
          };
          meter.setActive(true);
          window.speechSynthesis.speak(u);
        });
        if (i < plan.beats.length - 1) await this.wait(p.pauseMs, my);
      }
      if (my === this.token) onStatus("Done.");
    } finally {
      meter.stop();
    }
  }

  /** Opt-in only: call from an explicit user click. */
  loadKokoro(onStatus: StatusFn = () => {}): Promise<boolean> {
    if (this.kokoro) return Promise.resolve(true);
    this.loading ??= this.doLoadKokoro(onStatus).finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async doLoadKokoro(onStatus: StatusFn): Promise<boolean> {
    try {
      onStatus("Loading Kokoro-82M from CDN (one-time download, ~80 MB)â€¦");
      const mod = await import(/* @vite-ignore */ KOKORO_CDN);
      const webgpu = typeof navigator !== "undefined" && "gpu" in navigator;
      const opts = webgpu ? { dtype: "fp32", device: "webgpu" } : { dtype: "q8", device: "wasm" };
      try {
        this.kokoro = await mod.KokoroTTS.from_pretrained(KOKORO_MODEL, opts);
      } catch (e) {
        if (!webgpu) throw e;
        onStatus("WebGPU failed, retrying with WASM (q8)â€¦");
        this.kokoro = await mod.KokoroTTS.from_pretrained(KOKORO_MODEL, { dtype: "q8", device: "wasm" });
      }
      onStatus(`Kokoro-82M ready (${webgpu ? "WebGPU" : "WASM q8"}).`);
      return true;
    } catch (e) {
      this.kokoro = null;
      onStatus(`Kokoro unavailable (${e instanceof Error ? e.message : String(e)}). Instant mode still works.`);
      return false;
    }
  }

  async speakKokoro(plan: SpeechPlan, onStatus: StatusFn = () => {}, reactive?: ReactiveOptions): Promise<void> {
    if (!this.kokoro) {
      onStatus("Kokoro is not loaded yet. Click \"Load Kokoro-82M Neural (Free In-Browser)\" first.");
      return;
    }
    this.stop();
    const my = this.token;
    const { voice, speed } = plan.kokoroConfig;
    try {
      for (let i = 0; i < plan.beats.length; i++) {
        if (my !== this.token) return;
        onStatus(`Synthesizing beat ${i + 1}/${plan.beats.length}â€¦`);
        const audio = await this.kokoro.generate(plan.beats[i], { voice, speed });
        if (my !== this.token) return;
        const url = URL.createObjectURL(audio.toBlob());
        let stopMeter: () => void = () => {};
        try {
          await new Promise<void>((resolve) => {
            const a = new Audio(url);
            this.audio = a;
            a.volume = plan.profile.prosody.volume;
            a.onended = () => resolve();
            a.onerror = () => resolve();
            a.onpause = () => resolve(); // stop() pauses the element
            stopMeter = startAudioMeter(a, reactive);
            this.endReactive = stopMeter;
            a.play().catch(() => resolve());
          });
        } finally {
          stopMeter();
        }
        URL.revokeObjectURL(url);
        if (i < plan.beats.length - 1) await this.wait(plan.profile.prosody.pauseMs, my);
      }
      if (my === this.token) onStatus("Done.");
    } catch (e) {
      onStatus(`Kokoro synthesis failed (${e instanceof Error ? e.message : String(e)}).`);
    }
  }

  /** Seconds left in the fail-safe cooldown (0 when Gemini may be tried again). */
  getFailSafeCooldownSec(): number {
    return Math.max(0, Math.ceil((this.cooldownUntil - Date.now()) / 1000));
  }

  resetFailSafeCooldown(): void {
    this.cooldownUntil = 0;
  }

  private startCooldown(code: string, sec: number): void {
    this.cooldownCode = code;
    this.cooldownUntil = Date.now() + Math.max(1, sec) * 1000;
  }

  /**
   * Gemini first, browser TTS always. Any failure (quota, 5xx, auth, timeout, network, bad audio)
   * falls back to speakInstant so Julia never goes silent. HTTP 429 starts a cooldown during which
   * Gemini is not called at all.
   */
  async speakWithFailSafe(plan: SpeechPlan, opts: FailSafeOptions): Promise<SpeakResult> {
    const onStatus = opts.onStatus ?? (() => {});
    const fallback = async (code: string, reason: string, cooldownRemainingSec?: number): Promise<SpeakResult> => {
      onStatus(`Fail-safe: Gemini unavailable (${reason}). Using browser TTS.`);
      await this.speakInstant(plan, onStatus, { onAudioLevel: opts.onAudioLevel, onSpeakingChange: opts.onSpeakingChange });
      const r: SpeakResult = { engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: code, fallbackReason: reason };
      if (cooldownRemainingSec !== undefined) r.cooldownRemainingSec = cooldownRemainingSec;
      return r;
    };

    if (opts.simulateFailure) {
      const code = opts.simulateFailure;
      const reason = code === "quota_exceeded" ? "Simulated Gemini quota limit" : "Simulated network failure";
      if (code === "quota_exceeded") this.startCooldown(code, DEFAULT_COOLDOWN_SEC);
      return fallback(code, reason, code === "quota_exceeded" ? this.getFailSafeCooldownSec() : undefined);
    }

    const remaining = this.getFailSafeCooldownSec();
    if (remaining > 0) {
      return fallback(this.cooldownCode, `Cooling down after Gemini limit, ${remaining}s left`, remaining);
    }

    this.stop();
    const my = this.token;
    const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let url: string | null = null;
    try {
      onStatus("Asking Gemini proxyâ€¦");
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (opts.proxyToken) headers.Authorization = `Bearer ${opts.proxyToken}`;
      let res: Response;
      try {
        res = await doFetch(`${proxyBase(opts.proxyUrl)}/api/speak`, {
          method: "POST",
          headers,
          signal: ctrl.signal,
          body: JSON.stringify({
            text: plan.text,
            emotion: plan.emotion,
            geminiDirective: plan.geminiDirective,
            voiceName: opts.voiceName ?? "Kore",
          }),
        });
      } catch (e) {
        if (ctrl.signal.aborted) throw new ProxyFailure("Gemini proxy timed out", "timeout");
        throw new ProxyFailure(e instanceof Error ? e.message : String(e), "network_error");
      }
      if (!res.ok) {
        let code = `http_${res.status}`;
        let reason = `HTTP ${res.status}`;
        let retry: number | undefined;
        try {
          const j = (await res.json()) as { error?: string; code?: string; retryAfterSec?: number };
          code = j.code ?? code;
          reason = j.error ?? reason;
          retry = j.retryAfterSec;
        } catch {
          /* keep status-based code */
        }
        throw new ProxyFailure(reason, code, res.status, retry);
      }
      const modelUsed = res.headers.get("x-voice-model") ?? undefined;
      const geminiResult = (): SpeakResult => {
        const r: SpeakResult = { engineUsed: "gemini", fallbackTriggered: false };
        if (modelUsed) r.modelUsed = modelUsed;
        return r;
      };
      let blob: Blob;
      try {
        blob = await res.blob();
      } catch (e) {
        throw new ProxyFailure(e instanceof Error ? e.message : String(e), ctrl.signal.aborted ? "timeout" : "network_error");
      }
      if (my !== this.token) return geminiResult();
      url = URL.createObjectURL(blob);
      const objectUrl = url;
      onStatus(`Gemini voice (${modelUsed ?? "proxy"}, ${opts.voiceName ?? "Kore"}): speaking...`);
      let stopMeter: () => void = () => {};
      try {
        await new Promise<void>((resolve, reject) => {
          try {
            const a = new Audio(objectUrl);
            this.audio = a;
            a.volume = plan.profile.prosody.volume;
            a.onended = () => resolve();
            a.onerror = () => reject(new ProxyFailure("Audio could not be decoded or played", "playback_error"));
            a.onpause = () => resolve(); // stop() pauses the element
            stopMeter = startAudioMeter(a, { onAudioLevel: opts.onAudioLevel, onSpeakingChange: opts.onSpeakingChange });
            this.endReactive = stopMeter;
            a.play().catch((e: unknown) => reject(new ProxyFailure(e instanceof Error ? e.message : "Playback blocked", "playback_error")));
          } catch (e) {
            reject(new ProxyFailure(e instanceof Error ? e.message : String(e), "playback_error"));
          }
        });
      } finally {
        stopMeter();
      }
      if (my === this.token) onStatus("Done.");
      return geminiResult();
    } catch (e) {
      const f = e instanceof ProxyFailure ? e : new ProxyFailure(e instanceof Error ? e.message : String(e), "network_error");
      if (f.httpStatus === 429) this.startCooldown(f.code, f.retryAfterSec ?? DEFAULT_COOLDOWN_SEC);
      const left = f.httpStatus === 429 ? this.getFailSafeCooldownSec() : undefined;
      return fallback(f.code, f.message, left);
    } finally {
      clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    }
  }

  /** Speak via the server-side Gemini proxy. Call from an explicit user click. */
  async speakViaGeminiProxy(
    plan: SpeechPlan,
    opts: { proxyUrl: string; proxyToken?: string; voiceName?: GeminiVoiceName; onAudioLevel?: AudioLevelFn; onSpeakingChange?: SpeakingChangeFn },
    onStatus: StatusFn = () => {},
  ): Promise<void> {
    this.stop();
    const my = this.token;
    let url: string | null = null;
    try {
      onStatus("Asking Gemini proxyâ€¦");
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (opts.proxyToken) headers.Authorization = `Bearer ${opts.proxyToken}`;
      const res = await fetch(`${proxyBase(opts.proxyUrl)}/api/speak`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          text: plan.text,
          emotion: plan.emotion,
          geminiDirective: plan.geminiDirective,
          voiceName: opts.voiceName ?? "Kore",
        }),
      });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          detail = ((await res.json()) as { error?: string }).error ?? detail;
        } catch {
          /* keep status */
        }
        throw new Error(detail);
      }
      const blob = await res.blob();
      if (my !== this.token) return;
      url = URL.createObjectURL(blob);
      const objectUrl = url;
      onStatus(`Gemini voice (${opts.voiceName ?? "Kore"}) playingâ€¦`);
      let stopMeter: () => void = () => {};
      try {
        await new Promise<void>((resolve) => {
          const a = new Audio(objectUrl);
          this.audio = a;
          a.volume = plan.profile.prosody.volume;
          a.onended = () => resolve();
          a.onerror = () => resolve();
          a.onpause = () => resolve(); // stop() pauses the element
          stopMeter = startAudioMeter(a, { onAudioLevel: opts.onAudioLevel, onSpeakingChange: opts.onSpeakingChange });
          this.endReactive = stopMeter;
          a.play().catch(() => resolve());
        });
      } finally {
        stopMeter();
      }
      if (my === this.token) onStatus("Done.");
    } catch (e) {
      onStatus(`Gemini proxy failed (${e instanceof Error ? e.message : String(e)}).`);
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  /**
   * Speak via the PIN-gated Cloudflare token worker (julia-token) + persistent streaming Gemini Live WebSocket,
   * with immediate chunk-1 Web Audio playback, automatic Browser TTS fail-safe, and cooldown circuit breaker on 429.
   */
  async speakViaTokenWorkerWithFailSafe(
    plan: SpeechPlan,
    opts: {
      workerUrl: string;
      pin: string;
      voiceName?: GeminiVoiceName;
      timeoutMs?: number;
      inputStartedAtMs?: number;
      simulateFailure?: "quota_exceeded";
      fetchImpl?: typeof fetch;
      WebSocketImpl?: WebSocketCtor;
      onStatus?: StatusFn;
      onAudioLevel?: AudioLevelFn;
      onSpeakingChange?: SpeakingChangeFn;
      onFirstAudio?: (metrics: VoiceLatencyMetrics) => void;
      onFallbackStart?: (code: string, reason: string) => void;
    },
  ): Promise<SpeakResult> {
    const onStatus = opts.onStatus ?? (() => {});
    const voiceName = opts.voiceName ?? "Kore";
    const callStartMs = opts.inputStartedAtMs ?? nowMs();
    const ctx = this.unlockAudio();

    this.stop();
    const my = this.token;

    const fallbackToBrowser = async (code: string, reason: string, cooldownSec = 0): Promise<SpeakResult> => {
      if (cooldownSec > 0) this.cooldownUntil = Date.now() + cooldownSec * 1000;
      opts.onFallbackStart?.(code, reason);
      onStatus(`Fail-Safe Active → Browser TTS (${reason})`);
      const ttfaMs = Math.max(0, Math.round(nowMs() - callStartMs));
      await this.speakInstant(plan, onStatus, {
        onAudioLevel: opts.onAudioLevel,
        onSpeakingChange: opts.onSpeakingChange,
      });
      return {
        engineUsed: "browser-fallback",
        fallbackTriggered: true,
        fallbackCode: code,
        fallbackReason: reason,
        latency: {
          ttfaMs,
          tokenMintMs: 0,
          wsConnectMs: 0,
          promptToFirstAudioMs: 0,
          streamCompleteMs: ttfaMs,
          streamingSavedMs: 0,
          chunksReceived: 0,
          sessionReused: false,
          playbackMode: "browser-fallback",
        },
      };
    };

    if (opts.simulateFailure === "quota_exceeded") {
      return fallbackToBrowser("quota_exceeded", "Simulated free-tier limit", 60);
    }

    const rem = this.getFailSafeCooldownSec();
    if (rem > 0) {
      return fallbackToBrowser("cooldown_active", `Free-tier cooldown active (${rem}s left)`);
    }

    let objectUrl: string | null = null;
    try {
      // If a PIN-unlock pre-warm is currently completing, join it instead of minting a duplicate token.
      if (this.warmingSession) {
        await this.warmingSession;
        if (my !== this.token) return { engineUsed: "gemini", fallbackTriggered: false };
      }

      let tokenMintMs = 0;
      let wsConnectMs = 0;
      let sessionReused = false;
      let session: GeminiLiveSession | null = null;

      const openFreshSession = async (): Promise<
        { kind: "audio"; blob: Blob; model?: string } | { kind: "session"; session: GeminiLiveSession }
      > => {
        onStatus("Unlocking Gemini Live via PIN-gated worker…");
        const tMint = nowMs();
        const workerRes = await requestJuliaWorker({
          workerUrl: opts.workerUrl,
          pin: opts.pin,
          text: plan.text,
          voiceName,
          geminiDirective: plan.geminiDirective,
          timeoutMs: opts.timeoutMs ?? 12_000,
          fetchImpl: opts.fetchImpl,
        });
        tokenMintMs = Math.max(0, Math.round(nowMs() - tMint));
        if (workerRes.kind === "audio") {
          return { kind: "audio", blob: workerRes.blob, model: workerRes.model };
        }
        onStatus("Connecting Gemini Live audio stream…");
        this.closeLiveSession();
        const fresh = new GeminiLiveSession({
          workerUrl: opts.workerUrl,
          wsUrl: workerRes.wsUrl,
          model: workerRes.model,
          voiceName: (workerRes.voiceName as GeminiVoiceName | undefined) ?? voiceName,
          expireTime: workerRes.expireTime,
          WebSocketImpl: opts.WebSocketImpl,
        });
        wsConnectMs = await fresh.connect(opts.timeoutMs ?? 12_000);
        this.liveSession = fresh;
        this.sessionRotations += 1;
        return { kind: "session", session: fresh };
      };

      if (this.liveSession && this.liveSession.isReady() && this.liveSession.matches(opts.workerUrl, voiceName)) {
        session = this.liveSession;
        sessionReused = true;
        onStatus(`Streaming via warm Gemini Live WS (${voiceName})…`);
      } else {
        const opened = await openFreshSession();
        if (my !== this.token) return { engineUsed: "gemini", fallbackTriggered: false };
        if (opened.kind === "audio") {
          objectUrl = URL.createObjectURL(opened.blob);
          const playUrl = objectUrl;
          const ttfaMs = Math.max(0, Math.round(nowMs() - callStartMs));
          const directMetrics: VoiceLatencyMetrics = {
            ttfaMs,
            tokenMintMs,
            wsConnectMs: 0,
            promptToFirstAudioMs: 0,
            streamCompleteMs: ttfaMs,
            streamingSavedMs: 0,
            chunksReceived: 1,
            sessionReused: false,
            playbackMode: "wav-blob",
          };
          opts.onFirstAudio?.(directMetrics);
          onStatus(`Gemini audio (${voiceName}) playing…`);
          let stopMeter: () => void = () => {};
          try {
            await new Promise<void>((resolve, reject) => {
              const a = new Audio(playUrl);
              this.audio = a;
              a.volume = plan.profile.prosody.volume;
              a.onended = () => resolve();
              a.onerror = () => reject(new WorkerAudioError("upstream_error", "Audio playback failed."));
              a.onpause = () => resolve();
              stopMeter = startAudioMeter(a, {
                onAudioLevel: opts.onAudioLevel,
                onSpeakingChange: opts.onSpeakingChange,
              });
              this.endReactive = stopMeter;
              a.play().catch((err) => reject(err));
            });
          } finally {
            stopMeter();
          }
          if (my === this.token) onStatus("Done (real Gemini audio).");
          return { engineUsed: "gemini", fallbackTriggered: false, modelUsed: opened.model, latency: directMetrics };
        }
        session = opened.session;
      }

      // Run the Live turn (streaming chunk #1 immediately to Web Audio if AudioContext is available).
      // If a cached idle warm socket had been dropped by the server before emitting chunk #1, reconnect ONCE cleanly.
      const runTurnOnSession = async (activeSession: GeminiLiveSession): Promise<SpeakResult> => {
        const turnAbort = new AbortController();
        this.activeTurnAbort = turnAbort;
        let firstAudioAtMs: number | null = null;
        let receivedAnyChunk = false;

        let player: StreamingPcmPlayer | null = null;
        if (ctx) {
          player = new StreamingPcmPlayer(this.getOrCreateAudioGraph(ctx), plan.profile.prosody.volume, {
            onAudioLevel: opts.onAudioLevel,
            onSpeakingChange: opts.onSpeakingChange,
            onChunkScheduled: ({ underrun, oddByteCarried }) => {
              this.chunksPlayed += 1;
              if (underrun) this.underrunCount += 1;
              if (oddByteCarried) this.oddByteCarries += 1;
            },
            onActiveSourcesChange: (count) => {
              this.activeAudioSources = count;
            },
            onFirstAudioPlay: () => {
              if (my !== this.token) return;
              firstAudioAtMs = nowMs();
              const ttfaMs = Math.max(0, Math.round(firstAudioAtMs - callStartMs));
              onStatus(`Gemini Live streaming (${voiceName} · ${ttfaMs}ms TTFA)…`);
              opts.onFirstAudio?.({
                ttfaMs,
                tokenMintMs,
                wsConnectMs,
                promptToFirstAudioMs: Math.max(0, ttfaMs - tokenMintMs - wsConnectMs),
                streamCompleteMs: ttfaMs,
                streamingSavedMs: 0,
                chunksReceived: 1,
                sessionReused,
                playbackMode: "webaudio-stream",
              });
            },
          });
          this.activePlayer = player;
        }

        try {
          const turn = await activeSession.speakTurn({
            text: plan.text,
            geminiDirective: plan.geminiDirective,
            timeoutMs: opts.timeoutMs ?? 15_000,
            collectWav: !player,
            signal: turnAbort.signal,
            onAudioChunk: (pcm, rate) => {
              if (my !== this.token) return;
              receivedAnyChunk = true;
              player?.enqueuePcm16(pcm, rate);
            },
          });
          if (this.activeTurnAbort === turnAbort) this.activeTurnAbort = null;
          if (my !== this.token) {
            player?.stop();
            return { engineUsed: "gemini", fallbackTriggered: false };
          }

          if (player) {
            const streamCompleteMs = Math.max(0, Math.round(nowMs() - callStartMs));
            const ttfaMs = firstAudioAtMs !== null
              ? Math.max(0, Math.round(firstAudioAtMs - callStartMs))
              : streamCompleteMs;
            const metrics: VoiceLatencyMetrics = {
              ttfaMs,
              tokenMintMs,
              wsConnectMs,
              promptToFirstAudioMs: turn.promptToFirstAudioMs,
              streamCompleteMs,
              streamingSavedMs: Math.max(0, streamCompleteMs - ttfaMs),
              chunksReceived: turn.chunksReceived,
              sessionReused,
              playbackMode: "webaudio-stream",
            };
            player.markStreamComplete();
            await player.waitUntilDone();
            if (this.activePlayer === player) this.activePlayer = null;
            this.turnsCompleted += 1;
            if (my === this.token) {
              onStatus(`Done (Gemini Live · ${ttfaMs}ms TTFA${sessionReused ? " · warm WS" : ""}).`);
            }
            return { engineUsed: "gemini", fallbackTriggered: false, modelUsed: turn.model, latency: metrics };
          }

          // Fallback path when AudioContext is unavailable (e.g. jsdom unit tests): WAV Blob + HTMLAudioElement
          const wav = turn.wav ?? new Uint8Array(0);
          const audioBlob = new Blob([wav.buffer as ArrayBuffer], { type: "audio/wav" });
          objectUrl = URL.createObjectURL(audioBlob);
          const playUrl = objectUrl;
          const ttfaMs = Math.max(0, Math.round(nowMs() - callStartMs));
          const metrics: VoiceLatencyMetrics = {
            ttfaMs,
            tokenMintMs,
            wsConnectMs,
            promptToFirstAudioMs: turn.promptToFirstAudioMs,
            streamCompleteMs: ttfaMs,
            streamingSavedMs: 0,
            chunksReceived: turn.chunksReceived,
            sessionReused,
            playbackMode: "wav-blob",
          };
          opts.onFirstAudio?.(metrics);
          onStatus(`Gemini Live audio (${voiceName}) playing…`);
          let stopMeter: () => void = () => {};
          try {
            await new Promise<void>((resolve, reject) => {
              const a = new Audio(playUrl);
              this.audio = a;
              a.volume = plan.profile.prosody.volume;
              a.onended = () => resolve();
              a.onerror = () => reject(new WorkerAudioError("upstream_error", "Audio playback failed."));
              a.onpause = () => resolve();
              stopMeter = startAudioMeter(a, {
                onAudioLevel: opts.onAudioLevel,
                onSpeakingChange: opts.onSpeakingChange,
              });
              this.endReactive = stopMeter;
              a.play().catch((err) => reject(err));
            });
          } finally {
            stopMeter();
          }
          if (my === this.token) onStatus("Done (real Gemini audio).");
          return { engineUsed: "gemini", fallbackTriggered: false, modelUsed: turn.model, latency: metrics };
        } catch (err) {
          if (this.activeTurnAbort === turnAbort) this.activeTurnAbort = null;
          player?.stop();
          if (this.activePlayer === player) this.activePlayer = null;
          (err as { __receivedAnyChunk?: boolean }).__receivedAnyChunk = receivedAnyChunk;
          throw err;
        }
      };

      try {
        return await runTurnOnSession(session);
      } catch (err) {
        if (my !== this.token) return { engineUsed: "gemini", fallbackTriggered: false };
        const hadAudio = Boolean((err as { __receivedAnyChunk?: boolean })?.__receivedAnyChunk);
        if (sessionReused && !hadAudio && err instanceof WorkerAudioError && err.code === "ws_error") {
          // Idle cached WS closed server-side before returning any chunk: transparently open ONE fresh session.
          this.closeLiveSession();
          sessionReused = false;
          const reopened = await openFreshSession();
          if (my !== this.token) return { engineUsed: "gemini", fallbackTriggered: false };
          if (reopened.kind === "session") {
            return await runTurnOnSession(reopened.session);
          }
        }
        throw err;
      }
    } catch (e) {
      if (my !== this.token) return { engineUsed: "gemini", fallbackTriggered: false };
      if (e instanceof WorkerAudioError) {
        const cd = e.code === "quota_exceeded" ? (e.retryAfterSec ?? 60) : 0;
        return fallbackToBrowser(e.code, e.message, cd);
      }
      return fallbackToBrowser("upstream_error", e instanceof Error ? e.message : String(e));
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }
}
