// Cloudflare Worker (julia-token) PIN-gated client + low-latency streaming Gemini Live WebSocket engine.
// Zero secrets in repo, bundle, URLs, or localStorage. PIN lives strictly in React memory.

const WORKER_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
function sanitizeWorkerUrl(raw: string | null | undefined): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  let u: URL;
  try { u = new URL(trimmed); } catch { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  const ok = u.protocol === "https:" || (u.protocol === "http:" && WORKER_LOOPBACK_HOSTS.has(u.hostname.toLowerCase()));
  return ok ? `${u.origin}${u.pathname.replace(/\/+$/, "")}` : null;
}

const nowMs = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());

export const DEFAULT_TOKEN_WORKER_URL = "https://julia-token.kim-secretary.workers.dev";
export const DEFAULT_LIVE_MODEL = "models/gemini-4-live";
const DEFAULT_WS_HOST = "wss://generativelanguage.googleapis.com/ws";
const DEFAULT_TOKEN_TTL_MS = 25 * 60_000;
const EXPIRY_SAFETY_MARGIN_MS = 15_000;

export type WorkerErrorCode =
  | "pin_required"
  | "unauthorized"
  | "secrets_not_set"
  | "quota_exceeded"
  | "upstream_error"
  | "timeout"
  | "network_error"
  | "ws_error";

export class WorkerAudioError extends Error {
  readonly code: WorkerErrorCode;
  readonly status?: number;
  readonly retryAfterSec?: number;

  constructor(code: WorkerErrorCode, message: string, status?: number, retryAfterSec?: number) {
    super(message);
    this.name = "WorkerAudioError";
    this.code = code;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface TokenMintResult {
  kind: "token";
  token: string;
  model: string;
  wsUrl: string;
  voiceName?: string;
  expireTime?: string;
}

export interface DirectAudioResult {
  kind: "audio";
  blob: Blob;
  model?: string;
}

export type WorkerResponse = TokenMintResult | DirectAudioResult;

export interface WorkerProbeResult {
  state: "pin-required" | "ready" | "secrets-missing" | "bad-pin" | "quota" | "offline";
  message: string;
  model?: string;
  /** Freshly minted ephemeral token returned on successful PIN check so the client can pre-warm the Live WS. */
  tokenResult?: TokenMintResult;
}

/** Measured end-to-end latency breakdown from text submit to Gemini Live audio playback. */
export interface VoiceLatencyMetrics {
  /** Text submit / speak call -> first audio chunk scheduled or playing (ms). */
  ttfaMs: number;
  /** Time spent minting an ephemeral token from the Cloudflare Worker (0ms on warm session reuse). */
  tokenMintMs: number;
  /** Time spent opening WSS + receiving setupComplete (0ms on warm session reuse). */
  wsConnectMs: number;
  /** Time from sending clientContent -> first PCM audio chunk received from Gemini Live (ms). */
  promptToFirstAudioMs: number;
  /** Time from speak call -> final PCM audio chunk received (ms). */
  streamCompleteMs: number;
  /** Milliseconds saved by streaming chunk #1 immediately instead of buffering until turnComplete. */
  streamingSavedMs: number;
  /** Number of PCM audio chunks streamed for this utterance. */
  chunksReceived: number;
  /** Whether an already-open Gemini Live WebSocket session was reused (0ms handshake). */
  sessionReused: boolean;
  /** Playback pipeline used. */
  playbackMode: "webaudio-stream" | "wav-blob" | "browser-fallback";
}

/** Cumulative endurance counters for continuous multi-turn memory & audio-health verification. */
export interface AudioEnduranceSnapshot {
  turnsCompleted: number;
  chunksPlayed: number;
  underrunCount: number;
  oddByteCarries: number;
  activeAudioSources: number;
  sessionRotations: number;
  audioGraphInitialized: boolean;
  liveSessionWarm: boolean;
}

/** Resolve initial worker URL from ?worker= or VITE_TOKEN_WORKER_URL (never reads PIN/key from URL). */
export function resolveInitialWorkerUrl(search?: string, envUrl?: string): string {
  if (search) {
    const params = new URLSearchParams(search);
    const fromQuery = sanitizeWorkerUrl(params.get("worker"));
    if (fromQuery) return fromQuery;
  }
  const fromEnv = sanitizeWorkerUrl(envUrl);
  if (fromEnv) return fromEnv;
  return DEFAULT_TOKEN_WORKER_URL;
}

/** Build the Gemini Live constrained WebSocket URL for an ephemeral token. */
export function buildConstrainedWsUrl(token: string, apiVersion: "v1alpha" | "v1beta" = "v1alpha", customWsUrl?: string): string {
  const base = customWsUrl?.trim()
    ? customWsUrl.trim()
    : `${DEFAULT_WS_HOST}/google.ai.generativelanguage.${apiVersion}.GenerativeService.BidiGenerateContentConstrained`;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}access_token=${encodeURIComponent(token)}`;
}

/** Prepend a 44-byte RIFF/WAVE header (PCM mono 16-bit LE) in pure browser Uint8Array/DataView. */
export function pcm16BytesToWav(pcm: Uint8Array, sampleRate = 24000): Uint8Array {
  const out = new Uint8Array(44 + pcm.byteLength);
  const v = new DataView(out.buffer);
  const writeAscii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };
  writeAscii(0, "RIFF");
  v.setUint32(4, 36 + pcm.byteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeAscii(36, "data");
  v.setUint32(40, pcm.byteLength, true);
  out.set(pcm, 44);
  return out;
}

/** Convert signed 16-bit little-endian PCM bytes to normalized Float32 samples (-1..1) for Web Audio streaming. */
export function pcm16BytesToFloat32(pcm: Uint8Array): Float32Array<ArrayBuffer> {
  const samples = Math.floor(pcm.byteLength / 2);
  const out = new Float32Array(new ArrayBuffer(samples * 4));
  const view = new DataView(pcm.buffer, pcm.byteOffset, samples * 2);
  for (let i = 0; i < samples; i++) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

/** Compact per-turn prompt to minimize input tokenization latency on Gemini Live. */
export function buildLiveSpeechPrompt(text: string, geminiDirective?: string): string {
  const dir = geminiDirective?.trim();
  return dir
    ? `${dir}\n\nSay aloud verbatim, no extra words:\n${text}`
    : `Say aloud verbatim, no extra words:\n${text}`;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function normalizeModelName(model: string | undefined): string {
  const m = String(model ?? "").trim();
  if (!m) return DEFAULT_LIVE_MODEL;
  return m.startsWith("models/") ? m : `models/${m}`;
}

function parseExpireAtMs(expireTime?: string): number {
  if (expireTime) {
    const parsed = Date.parse(expireTime);
    if (Number.isFinite(parsed) && parsed > Date.now()) return parsed;
  }
  return Date.now() + DEFAULT_TOKEN_TTL_MS;
}

async function decodeWsPayload(data: unknown): Promise<Record<string, unknown> | null> {
  let rawText = "";
  try {
    if (typeof data === "string") rawText = data;
    else if (typeof Blob !== "undefined" && data instanceof Blob) rawText = await data.text();
    else if (data instanceof ArrayBuffer) rawText = new TextDecoder().decode(data);
    else if (ArrayBuffer.isView(data)) rawText = new TextDecoder().decode(data);
    else return null;
  } catch {
    return null;
  }
  try {
    return JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Call the PIN-gated julia-token Cloudflare Worker.
 * PIN is sent strictly in the X-Julia-Pin header (never in URL, query, or storage).
 */
export async function requestJuliaWorker(opts: {
  workerUrl: string;
  pin: string;
  text?: string;
  voiceName?: string;
  geminiDirective?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<WorkerResponse> {
  const pin = opts.pin.trim();
  if (!pin) {
    throw new WorkerAudioError("pin_required", "Enter the Julia PIN to unlock real Gemini audio.");
  }
  const base = opts.workerUrl.trim().replace(/\/+$/, "");
  const doFetch = opts.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 12_000);

  let res: Response;
  try {
    res = await doFetch(`${base}/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Julia-Pin": pin,
      },
      signal: ctrl.signal,
      body: JSON.stringify({
        text: opts.text,
        voiceName: opts.voiceName ?? "Kore",
        geminiDirective: opts.geminiDirective,
      }),
    });
  } catch (e) {
    clearTimeout(timer);
    if (e instanceof Error && e.name === "AbortError") {
      throw new WorkerAudioError("timeout", "Julia token worker timed out.");
    }
    throw new WorkerAudioError("network_error", "Could not reach Julia token worker.");
  }
  clearTimeout(timer);

  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!res.ok) {
    let errText = `HTTP ${res.status}`;
    let retryAfterSec: number | undefined;
    try {
      const j = (await res.json()) as { error?: string; message?: string; retryAfterSec?: number };
      errText = j.error ?? j.message ?? errText;
      if (typeof j.retryAfterSec === "number") retryAfterSec = j.retryAfterSec;
    } catch {
      /* keep HTTP status */
    }
    if (res.status === 401 || res.status === 403) {
      throw new WorkerAudioError("unauthorized", `PIN rejected (${errText})`, res.status);
    }
    if (res.status === 429) {
      throw new WorkerAudioError("quota_exceeded", errText, 429, retryAfterSec ?? 60);
    }
    if (/secrets?\s+not\s+set/i.test(errText)) {
      throw new WorkerAudioError("secrets_not_set", "Worker live, but Cloudflare secrets are not set yet.", res.status);
    }
    throw new WorkerAudioError("upstream_error", errText, res.status);
  }

  if (ct.startsWith("audio/")) {
    const blob = await res.blob();
    return { kind: "audio", blob, model: res.headers.get("x-voice-model") ?? undefined };
  }

  let data: Record<string, unknown>;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new WorkerAudioError("upstream_error", "Worker returned non-JSON response.");
  }

  // Optional direct base64 audio payload
  const b64Audio = typeof data.audioBase64 === "string" ? data.audioBase64 : undefined;
  if (b64Audio) {
    const rawBytes = base64ToBytes(b64Audio);
    const mime = typeof data.mimeType === "string" ? data.mimeType : "audio/L16;rate=24000";
    const isWav = mime.includes("wav") || (rawBytes.length >= 4 && rawBytes[0] === 0x52 && rawBytes[1] === 0x49);
    const rate = Number(/rate=(\d+)/i.exec(mime)?.[1]) || 24000;
    const wavBytes = isWav ? rawBytes : pcm16BytesToWav(rawBytes, rate);
    return { kind: "audio", blob: new Blob([wavBytes.buffer as ArrayBuffer], { type: "audio/wav" }), model: typeof data.model === "string" ? data.model : undefined };
  }

  const token = [data.token, data.name, data.ephemeralToken, data.accessToken].find(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );
  if (!token) {
    throw new WorkerAudioError("upstream_error", "Worker response did not include an ephemeral token.");
  }

  const apiVersion = data.apiVersion === "v1beta" ? "v1beta" : "v1alpha";
  const customWs = typeof data.wsUrl === "string" ? data.wsUrl : undefined;
  return {
    kind: "token",
    token: token.trim(),
    model: normalizeModelName(typeof data.model === "string" ? data.model : undefined),
    wsUrl: buildConstrainedWsUrl(token.trim(), apiVersion, customWs),
    voiceName: typeof data.voiceName === "string" ? data.voiceName : undefined,
    expireTime: typeof data.expireTime === "string" ? data.expireTime : undefined,
  };
}

/** Check worker reachability + PIN/secret status (never logs or stores the PIN). */
export async function probeTokenWorker(
  workerUrl: string,
  pin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<WorkerProbeResult> {
  const base = workerUrl.trim().replace(/\/+$/, "");
  if (!pin.trim()) {
    try {
      const res = await fetchImpl(`${base}/`, { method: "OPTIONS" });
      if (res.status === 204 || res.status === 200) {
        return { state: "pin-required", message: "Worker online (CORS OK). Enter PIN to unlock Gemini audio." };
      }
      return { state: "offline", message: `Worker returned HTTP ${res.status} on preflight.` };
    } catch {
      return { state: "offline", message: "Worker unreachable — Browser TTS fail-safe stays armed." };
    }
  }
  try {
    const out = await requestJuliaWorker({ workerUrl: base, pin, text: "Ready.", fetchImpl });
    return {
      state: "ready",
      message: out.kind === "token"
        ? `PIN accepted · Gemini Live token ready (${out.model.replace(/^models\//, "")}).`
        : "PIN accepted · Worker audio ready.",
      model: out.model,
      tokenResult: out.kind === "token" ? out : undefined,
    };
  } catch (e) {
    if (e instanceof WorkerAudioError) {
      if (e.code === "secrets_not_set") return { state: "secrets-missing", message: e.message };
      if (e.code === "unauthorized") return { state: "bad-pin", message: e.message };
      if (e.code === "quota_exceeded") return { state: "quota", message: e.message };
    }
    return { state: "offline", message: e instanceof Error ? e.message : "Worker check failed." };
  }
}

export interface WebSocketLike {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(): void;
}
export type WebSocketCtor = new (url: string) => WebSocketLike;

export interface LiveTurnOptions {
  text: string;
  geminiDirective?: string;
  timeoutMs?: number;
  collectWav?: boolean;
  onFirstAudio?: (info: { sampleRate: number; promptToFirstAudioMs: number }) => void;
  onAudioChunk?: (pcm: Uint8Array, sampleRate: number) => void;
  signal?: AbortSignal;
}

export interface LiveTurnResult {
  wav?: Uint8Array;
  sampleRate: number;
  model: string;
  promptToFirstAudioMs: number;
  streamCompleteMs: number;
  chunksReceived: number;
}

interface ActiveTurnHandlers {
  collectWav: boolean;
  pcmChunks: Uint8Array[];
  sampleRate: number;
  chunksReceived: number;
  sentAt: number;
  firstAudioAt: number | null;
  timer: ReturnType<typeof setTimeout>;
  onFirstAudio?: LiveTurnOptions["onFirstAudio"];
  onAudioChunk?: LiveTurnOptions["onAudioChunk"];
  resolve: (res: LiveTurnResult) => void;
  reject: (err: WorkerAudioError) => void;
  cleanupAbort: () => void;
}

/**
 * Persistent Gemini Live WebSocket session that keeps the WSS connection + setupComplete warm
 * across consecutive text turns (eliminating per-turn token mint + WS handshake overhead)
 * and streams raw PCM16 chunks immediately as they arrive.
 */
export class GeminiLiveSession {
  readonly workerUrl: string;
  readonly model: string;
  readonly voiceName: string;
  readonly expireAtMs: number;

  private readonly wsUrl: string;
  private readonly WS: WebSocketCtor;
  private ws: WebSocketLike | null = null;
  private setupDone = false;
  private closed = false;
  private msgQueue = Promise.resolve();
  private setupResolve: ((wsConnectMs: number) => void) | null = null;
  private setupReject: ((err: WorkerAudioError) => void) | null = null;
  private setupTimer: ReturnType<typeof setTimeout> | null = null;
  private connectStartMs = 0;
  private activeTurn: ActiveTurnHandlers | null = null;

  constructor(opts: {
    workerUrl: string;
    wsUrl: string;
    model: string;
    voiceName?: string;
    expireTime?: string;
    WebSocketImpl?: WebSocketCtor;
  }) {
    const WS = opts.WebSocketImpl ?? (globalThis.WebSocket as unknown as WebSocketCtor | undefined);
    if (!WS) throw new WorkerAudioError("ws_error", "WebSocket is not available in this browser.");
    this.workerUrl = opts.workerUrl.trim().replace(/\/+$/, "");
    this.wsUrl = opts.wsUrl;
    this.model = normalizeModelName(opts.model);
    this.voiceName = opts.voiceName ?? "Kore";
    this.expireAtMs = parseExpireAtMs(opts.expireTime);
    this.WS = WS;
  }

  /** True when the WebSocket is open, setupComplete succeeded, no turn is in flight, and token is unexpired. */
  isReady(): boolean {
    return (
      !this.closed &&
      this.setupDone &&
      this.activeTurn === null &&
      this.ws !== null &&
      this.ws.readyState === 1 &&
      Date.now() < this.expireAtMs - EXPIRY_SAFETY_MARGIN_MS
    );
  }

  /** Matches a target worker URL and Gemini voice name. */
  matches(workerUrl: string, voiceName: string): boolean {
    return this.workerUrl === workerUrl.trim().replace(/\/+$/, "") && this.voiceName === voiceName;
  }

  /** Open the constrained WebSocket, send setup, and wait for setupComplete. Returns handshake duration (ms). */
  connect(timeoutMs = 12_000): Promise<number> {
    if (this.setupDone && !this.closed && this.ws?.readyState === 1) {
      return Promise.resolve(0);
    }
    if (this.closed) {
      return Promise.reject(new WorkerAudioError("ws_error", "Gemini Live session is closed."));
    }
    this.connectStartMs = nowMs();

    return new Promise<number>((resolve, reject) => {
      this.setupResolve = resolve;
      this.setupReject = reject;
      this.setupTimer = setTimeout(() => {
        this.failAll(new WorkerAudioError("timeout", "Gemini Live setup timed out."));
      }, timeoutMs);

      const ws = new this.WS(this.wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.closed) return;
        ws.send(
          JSON.stringify({
            setup: {
              model: this.model,
              generationConfig: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: this.voiceName },
                  },
                },
              },
            },
          }),
        );
      };

      ws.onmessage = (ev) => {
        this.msgQueue = this.msgQueue.then(() => this.handleMessage(ev)).catch(() => {});
      };

      ws.onerror = () => {
        this.failAll(new WorkerAudioError("ws_error", "Gemini Live WebSocket connection failed."));
      };

      ws.onclose = (ev) => {
        void this.msgQueue.then(() => {
          this.closed = true;
          this.setupDone = false;
          this.detachSocket(ws);
          if (this.ws === ws) this.ws = null;
          if (this.setupReject) {
            const reason = ev?.reason ? ` (${ev.reason})` : "";
            this.failSetup(new WorkerAudioError("ws_error", `Gemini Live closed during setup${reason}.`));
          }
          if (this.activeTurn) {
            if (this.activeTurn.chunksReceived > 0) {
              this.finishTurn();
            } else {
              const reason = ev?.reason ? ` (${ev.reason})` : "";
              this.failTurn(new WorkerAudioError("ws_error", `Gemini Live closed before audio${reason}.`));
            }
          }
        });
      };
    });
  }

  /** Send one text turn over the open WebSocket and stream PCM16 audio chunks as they arrive. */
  speakTurn(opts: LiveTurnOptions): Promise<LiveTurnResult> {
    if (!this.isReady() || !this.ws) {
      return Promise.reject(new WorkerAudioError("ws_error", "Gemini Live session is not ready."));
    }
    if (opts.signal?.aborted) {
      return Promise.reject(new WorkerAudioError("ws_error", "Turn aborted before send."));
    }

    const prompt = buildLiveSpeechPrompt(opts.text, opts.geminiDirective);
    return new Promise<LiveTurnResult>((resolve, reject) => {
      const sentAt = nowMs();
      const onAbort = () => {
        // Close socket on mid-turn interruption so zero stale chunks can ever bleed into a future turn.
        this.close();
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        this.failTurn(new WorkerAudioError("timeout", "Gemini Live audio stream timed out."));
        this.close();
      }, opts.timeoutMs ?? 15_000);

      this.activeTurn = {
        collectWav: opts.collectWav ?? false,
        pcmChunks: [],
        sampleRate: 24000,
        chunksReceived: 0,
        sentAt,
        firstAudioAt: null,
        timer,
        onFirstAudio: opts.onFirstAudio,
        onAudioChunk: opts.onAudioChunk,
        resolve,
        reject,
        cleanupAbort: () => opts.signal?.removeEventListener("abort", onAbort),
      };

      try {
        this.ws!.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: "user", parts: [{ text: prompt }] }],
              turnComplete: true,
            },
          }),
        );
      } catch {
        this.failTurn(new WorkerAudioError("ws_error", "Failed to send prompt over Gemini Live WebSocket."));
        this.close();
      }
    });
  }

  /** Close the underlying WebSocket and clean up any pending handlers. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.setupDone = false;
    if (this.setupReject) {
      this.failSetup(new WorkerAudioError("ws_error", "Gemini Live session closed."));
    }
    if (this.activeTurn) {
      this.failTurn(new WorkerAudioError("ws_error", "Gemini Live turn interrupted."));
    }
    this.detachSocket(this.ws);
    this.ws = null;
  }

  private detachSocket(ws: WebSocketLike | null): void {
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  }

  private async handleMessage(ev: { data: unknown }): Promise<void> {
    if (this.closed) return;
    const msg = await decodeWsPayload(ev.data);
    if (!msg) return;

    if ("setupComplete" in msg && !this.setupDone) {
      this.setupDone = true;
      if (this.setupTimer) {
        clearTimeout(this.setupTimer);
        this.setupTimer = null;
      }
      const res = this.setupResolve;
      this.setupResolve = null;
      this.setupReject = null;
      res?.(Math.max(0, Math.round(nowMs() - this.connectStartMs)));
      return;
    }

    const turn = this.activeTurn;
    if (!turn) return;

    const sc = msg.serverContent as {
      modelTurn?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> };
      turnComplete?: boolean;
      generationComplete?: boolean;
    } | undefined;

    if (sc?.modelTurn?.parts) {
      for (const p of sc.modelTurn.parts) {
        const d = p?.inlineData?.data;
        if (typeof d === "string" && d.length > 0) {
          const m = String(p.inlineData?.mimeType ?? "");
          const r = Number(/rate=(\d+)/i.exec(m)?.[1]);
          if (Number.isFinite(r) && r > 0) turn.sampleRate = r;
          const bytes = base64ToBytes(d);
          turn.chunksReceived += 1;
          if (turn.collectWav) turn.pcmChunks.push(bytes);
          if (turn.firstAudioAt === null) {
            turn.firstAudioAt = nowMs();
            turn.onFirstAudio?.({
              sampleRate: turn.sampleRate,
              promptToFirstAudioMs: Math.max(0, Math.round(turn.firstAudioAt - turn.sentAt)),
            });
          }
          turn.onAudioChunk?.(bytes, turn.sampleRate);
        }
      }
    }

    if (sc?.turnComplete || sc?.generationComplete) {
      this.finishTurn();
    }
  }

  private finishTurn(): void {
    const turn = this.activeTurn;
    if (!turn) return;
    this.activeTurn = null;
    clearTimeout(turn.timer);
    turn.cleanupAbort();
    if (turn.chunksReceived === 0) {
      turn.reject(new WorkerAudioError("ws_error", "Gemini Live returned no audio."));
      return;
    }
    const endAt = nowMs();
    const promptToFirstAudioMs = Math.max(0, Math.round((turn.firstAudioAt ?? endAt) - turn.sentAt));
    const streamCompleteMs = Math.max(promptToFirstAudioMs, Math.round(endAt - turn.sentAt));
    const wav = turn.collectWav ? pcm16BytesToWav(concatBytes(turn.pcmChunks), turn.sampleRate) : undefined;
    turn.pcmChunks.length = 0;
    turn.resolve({
      wav,
      sampleRate: turn.sampleRate,
      model: this.model,
      promptToFirstAudioMs,
      streamCompleteMs,
      chunksReceived: turn.chunksReceived,
    });
  }

  private failSetup(err: WorkerAudioError): void {
    if (this.setupTimer) {
      clearTimeout(this.setupTimer);
      this.setupTimer = null;
    }
    const rej = this.setupReject;
    this.setupResolve = null;
    this.setupReject = null;
    rej?.(err);
  }

  private failTurn(err: WorkerAudioError): void {
    const turn = this.activeTurn;
    if (!turn) return;
    this.activeTurn = null;
    clearTimeout(turn.timer);
    turn.cleanupAbort();
    turn.pcmChunks.length = 0;
    turn.reject(err);
  }

  private failAll(err: WorkerAudioError): void {
    this.closed = true;
    this.setupDone = false;
    this.failSetup(err);
    this.failTurn(err);
    this.detachSocket(this.ws);
    this.ws = null;
  }
}

/**
 * One-shot helper: connect directly to Gemini Live BidiGenerateContentConstrained with the ephemeral token,
 * stream PCM16 chunks (with optional real-time callbacks), and return WAV bytes + latency timings.
 */
export async function synthesizeViaLiveWebSocket(opts: {
  wsUrl: string;
  model: string;
  text: string;
  geminiDirective?: string;
  voiceName?: string;
  timeoutMs?: number;
  collectWav?: boolean;
  onFirstAudio?: LiveTurnOptions["onFirstAudio"];
  onAudioChunk?: LiveTurnOptions["onAudioChunk"];
  signal?: AbortSignal;
  WebSocketImpl?: WebSocketCtor;
}): Promise<{
  wav: Uint8Array;
  sampleRate: number;
  model: string;
  wsConnectMs: number;
  promptToFirstAudioMs: number;
  streamCompleteMs: number;
  chunksReceived: number;
}> {
  const session = new GeminiLiveSession({
    workerUrl: "one-shot",
    wsUrl: opts.wsUrl,
    model: opts.model,
    voiceName: opts.voiceName,
    WebSocketImpl: opts.WebSocketImpl,
  });
  try {
    const wsConnectMs = await session.connect(opts.timeoutMs ?? 15_000);
    const turn = await session.speakTurn({
      text: opts.text,
      geminiDirective: opts.geminiDirective,
      timeoutMs: opts.timeoutMs ?? 15_000,
      collectWav: opts.collectWav ?? true,
      onFirstAudio: opts.onFirstAudio,
      onAudioChunk: opts.onAudioChunk,
      signal: opts.signal,
    });
    return {
      wav: turn.wav ?? new Uint8Array(0),
      sampleRate: turn.sampleRate,
      model: turn.model,
      wsConnectMs,
      promptToFirstAudioMs: turn.promptToFirstAudioMs,
      streamCompleteMs: turn.streamCompleteMs,
      chunksReceived: turn.chunksReceived,
    };
  } finally {
    session.close();
  }
}