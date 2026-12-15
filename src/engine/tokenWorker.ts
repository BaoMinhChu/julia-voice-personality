// Cloudflare Worker (julia-token) PIN-gated client + Gemini Live WebSocket audio synthesizer.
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

export const DEFAULT_TOKEN_WORKER_URL = "https://julia-token.kim-secretary.workers.dev";
export const DEFAULT_LIVE_MODEL = "models/gemini-4-live";
const DEFAULT_WS_HOST = "wss://generativelanguage.googleapis.com/ws";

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
      return { state: "offline", message: "Worker unreachable â€” Browser TTS fail-safe stays armed." };
    }
  }
  try {
    const out = await requestJuliaWorker({ workerUrl: base, pin, text: "Ready.", fetchImpl });
    return {
      state: "ready",
      message: out.kind === "token"
        ? `PIN accepted Â· Gemini Live token ready (${out.model.replace(/^models\//, "")}).`
        : "PIN accepted Â· Worker audio ready.",
      model: out.model,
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

/**
 * Connect directly to Gemini Live BidiGenerateContentConstrained with the ephemeral token,
 * request spoken audio for the given text + directive, collect PCM16 chunks, and return WAV bytes.
 */
export async function synthesizeViaLiveWebSocket(opts: {
  wsUrl: string;
  model: string;
  text: string;
  geminiDirective?: string;
  voiceName?: string;
  timeoutMs?: number;
  WebSocketImpl?: WebSocketCtor;
}): Promise<{ wav: Uint8Array; sampleRate: number; model: string }> {
  const WS = opts.WebSocketImpl ?? (globalThis.WebSocket as unknown as WebSocketCtor | undefined);
  if (!WS) throw new WorkerAudioError("ws_error", "WebSocket is not available in this browser.");

  const prompt = opts.geminiDirective?.trim()
    ? `${opts.geminiDirective.trim()}\n\nSay the following line aloud verbatim, with no extra words:\n${opts.text}`
    : `Say the following line aloud verbatim, with no extra words:\n${opts.text}`;

  return await new Promise((resolve, reject) => {
    const pcmChunks: Uint8Array[] = [];
    let sampleRate = 24000;
    let settled = false;
    let sentTurn = false;
    let msgQueue = Promise.resolve();

    const ws = new WS(opts.wsUrl);
    const done = (err?: WorkerAudioError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      if (err) {
        reject(err);
      } else if (pcmChunks.length === 0) {
        reject(new WorkerAudioError("ws_error", "Gemini Live returned no audio."));
      } else {
        resolve({ wav: pcm16BytesToWav(concatBytes(pcmChunks), sampleRate), sampleRate, model: opts.model });
      }
    };

    const timer = setTimeout(() => {
      done(new WorkerAudioError("timeout", "Gemini Live audio stream timed out."));
    }, opts.timeoutMs ?? 15_000);

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          setup: {
            model: normalizeModelName(opts.model),
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: opts.voiceName ?? "Kore" },
                },
              },
            },
          },
        }),
      );
    };

    const handleMessage = async (ev: { data: unknown }) => {
      if (settled) return;
      let rawText = "";
      try {
        if (typeof ev.data === "string") rawText = ev.data;
        else if (ev.data instanceof Blob) rawText = await ev.data.text();
        else if (ev.data instanceof ArrayBuffer) rawText = new TextDecoder().decode(ev.data);
        else return;
      } catch {
        return;
      }
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        return;
      }
      if ("setupComplete" in msg && !sentTurn) {
        sentTurn = true;
        ws.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: "user", parts: [{ text: prompt }] }],
              turnComplete: true,
            },
          }),
        );
        return;
      }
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
            if (Number.isFinite(r) && r > 0) sampleRate = r;
            pcmChunks.push(base64ToBytes(d));
          }
        }
      }
      if (sc?.turnComplete || sc?.generationComplete) {
        done();
      }
    };

    ws.onmessage = (ev) => {
      msgQueue = msgQueue.then(() => handleMessage(ev));
    };

    ws.onerror = () => {
      done(new WorkerAudioError("ws_error", "Gemini Live WebSocket connection failed."));
    };

    ws.onclose = (ev) => {
      void msgQueue.then(() => {
        if (settled) return;
        if (pcmChunks.length > 0) {
          done();
        } else {
          const reason = ev?.reason ? ` (${ev.reason})` : "";
          done(new WorkerAudioError("ws_error", `Gemini Live closed before audio${reason}.`));
        }
      });
    };
  });
}
