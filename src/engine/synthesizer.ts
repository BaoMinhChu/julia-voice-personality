/** Browser-only $0 synthesis: Instant (Web Speech) and opt-in Kokoro-82M neural. */
import type { SpeechPlan } from "./classifier";
import { WorkerAudioError, requestJuliaWorker, synthesizeViaLiveWebSocket, type WebSocketCtor } from "./tokenWorker";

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
  /** Gemini model that produced the audio (from the proxy's X-Voice-Model header). */
  modelUsed?: string;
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
  private kokoro: KokoroInstance | null = null;
  private loading: Promise<boolean> | null = null;
  private cooldownUntil = 0;
  private cooldownCode = "quota_exceeded";

  get kokoroReady(): boolean {
    return this.kokoro !== null;
  }

  /** Ends the live level meter of whatever is currently speaking (idempotent). */
  private endReactive: (() => void) | null = null;

  stop(): void {
    this.token++;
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
   * Speak via the PIN-gated Cloudflare token worker (julia-token) + Gemini Live WebSocket,
   * with automatic Browser TTS fail-safe and cooldown circuit breaker on quota/429.
   */
  async speakViaTokenWorkerWithFailSafe(
    plan: SpeechPlan,
    opts: {
      workerUrl: string;
      pin: string;
      voiceName?: GeminiVoiceName;
      timeoutMs?: number;
      simulateFailure?: "quota_exceeded";
      fetchImpl?: typeof fetch;
      WebSocketImpl?: WebSocketCtor;
      onStatus?: StatusFn;
      onAudioLevel?: AudioLevelFn;
      onSpeakingChange?: SpeakingChangeFn;
    },
  ): Promise<SpeakResult> {
    const onStatus = opts.onStatus ?? (() => {});
    this.stop();
    const my = this.token;

    const fallbackToBrowser = async (code: string, reason: string, cooldownSec = 0): Promise<SpeakResult> => {
      if (cooldownSec > 0) this.cooldownUntil = Date.now() + cooldownSec * 1000;
      onStatus(`Fail-Safe Active â†’ Browser TTS (${reason})`);
      await this.speakInstant(plan, onStatus, {
        onAudioLevel: opts.onAudioLevel,
        onSpeakingChange: opts.onSpeakingChange,
      });
      return { engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: code, fallbackReason: reason };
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
      onStatus("Unlocking Gemini Live via PIN-gated workerâ€¦");
      const workerRes = await requestJuliaWorker({
        workerUrl: opts.workerUrl,
        pin: opts.pin,
        text: plan.text,
        voiceName: opts.voiceName ?? "Kore",
        geminiDirective: plan.geminiDirective,
        timeoutMs: opts.timeoutMs ?? 12_000,
        fetchImpl: opts.fetchImpl,
      });
      if (my !== this.token) return { engineUsed: "gemini", fallbackTriggered: false };

      let audioBlob: Blob;
      if (workerRes.kind === "audio") {
        audioBlob = workerRes.blob;
      } else {
        onStatus("Connecting Gemini Live audio streamâ€¦");
        const live = await synthesizeViaLiveWebSocket({
          wsUrl: workerRes.wsUrl,
          model: workerRes.model,
          text: plan.text,
          geminiDirective: plan.geminiDirective,
          voiceName: (workerRes.voiceName as GeminiVoiceName | undefined) ?? opts.voiceName ?? "Kore",
          timeoutMs: opts.timeoutMs ?? 15_000,
          WebSocketImpl: opts.WebSocketImpl,
        });
        if (my !== this.token) return { engineUsed: "gemini", fallbackTriggered: false };
        audioBlob = new Blob([live.wav.buffer as ArrayBuffer], { type: "audio/wav" });
      }

      objectUrl = URL.createObjectURL(audioBlob);
      const playUrl = objectUrl;
      onStatus(`Gemini Live audio (${opts.voiceName ?? "Kore"}) playingâ€¦`);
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
      return { engineUsed: "gemini", fallbackTriggered: false };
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
