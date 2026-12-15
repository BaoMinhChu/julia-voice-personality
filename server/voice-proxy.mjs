// Server-side-only Gemini TTS proxy. Zero dependencies (Node 22+).
// The Google AI Studio key lives ONLY in this process's environment (GEMINI_API_KEY).
// It is sent to Google in the x-goog-api-key header, never in a URL, and is never logged or returned.
import fs from "node:fs";
import http from "node:http";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

export const ALLOWED_VOICES = ["Kore", "Sulafat", "Aoede", "Leda"];
export const DEFAULT_VOICE = "Kore";
// gemini-2.5-flash-preview-tts is scheduled for shutdown on 2026-12-18.
const DEFAULT_MODEL = "gemini-3.8-flash-tts";
const DEFAULT_FALLBACK_MODEL = "gemini-3.8-flash-lite-tts";
const DEFAULT_ORIGINS = [
  "https://baominhchu.github.io",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
];
const MAX_BODY = 8 * 1024;
const MAX_TEXT = 500;
const MAX_DIRECTIVE = 1000;
const WINDOW_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** Prepend a 44-byte RIFF/WAVE header (PCM, mono, 16-bit) to raw PCM16 little-endian data. */
export function pcm16ToWav(pcmBuffer, sampleRate = 24000) {
  const pcm = Buffer.from(pcmBuffer);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(16, 16); // fmt chunk size
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28); // byte rate
  h.writeUInt16LE(2, 32); // block align
  h.writeUInt16LE(16, 34); // bits per sample
  h.write("data", 36, "ascii");
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Replace the configured secret and anything shaped like a Google API key. */
/** Read a server-only secret from an env var or a locked *_FILE path (trimmed, never logged). */
export function readSecretEnv(env, name, readFile = fs.readFileSync) {
  const direct = String(env?.[name] ?? "").trim();
  if (direct) return direct;
  const filePath = String(env?.[`${name}_FILE`] ?? "").trim();
  if (!filePath) return "";
  try {
    return String(readFile(filePath, "utf8")).trim();
  } catch {
    return "";
  }
}

export function redactSecret(text, secret) {
  let out = String(text ?? "");
  if (secret) out = out.split(secret).join("[REDACTED]");
  return out.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]");
}

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

class HttpError extends Error {
  constructor(status, message, code = "error", retryAfterSec) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on("data", (c) => {
      if (failed) return;
      size += c.length;
      if (size > MAX_BODY) {
        failed = true;
        reject(new HttpError(413, "Request body exceeds 8 KB", "body_too_large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (failed) return;
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error();
        resolve(v);
      } catch {
        reject(new HttpError(400, "Body must be a JSON object", "bad_request"));
      }
    });
    req.on("error", () => !failed && reject(new HttpError(400, "Could not read request body", "bad_request")));
  });
}

export function createVoiceProxyHandler(options = {}) {
  const env = process.env;
  const apiKey = options.apiKey ?? readSecretEnv(env, "GEMINI_API_KEY");
  const proxyToken = options.proxyToken ?? readSecretEnv(env, "VOICE_PROXY_TOKEN");
  const model = options.model ?? env.GEMINI_TTS_MODEL ?? DEFAULT_MODEL;
  // Set to "" to disable the 404 fallback.
  const fallbackModel = String(options.fallbackModel ?? env.GEMINI_TTS_FALLBACK_MODEL ?? DEFAULT_FALLBACK_MODEL).trim();
  const basePath = String(options.basePath ?? env.VOICE_PROXY_BASE_PATH ?? "").trim().replace(/\/+$/, "");
  const extraOrigins = (options.allowedOrigins ?? (env.ALLOWED_ORIGINS ?? "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean);
  const allowedOrigins = new Set([...DEFAULT_ORIGINS, ...extraOrigins]);
  // Google AI Studio free-tier audio guard: 3 requests/minute, 40 requests/day (sliding windows).
  const maxRpm = Number(options.maxRpm ?? env.VOICE_PROXY_MAX_RPM ?? 3);
  const maxRpd = Number(options.maxRpd ?? env.VOICE_PROXY_MAX_RPD ?? 40);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const startedAt = Date.now();
  const hits = []; // timestamps within the last 24h (oldest first)

  function prune(now) {
    while (hits.length && now - hits[0] >= DAY_MS) hits.shift();
  }
  function usedToday() {
    prune(Date.now());
    return hits.length;
  }
  /** Returns null if allowed (and records the hit), else the structured HttpError to throw. */
  function checkLimits() {
    const now = Date.now();
    prune(now);
    if (hits.length >= maxRpd) {
      return new HttpError(429, "Daily request cap reached; try again later", "daily_cap_reached", 3600);
    }
    const lastMinute = hits.filter((t) => now - t < WINDOW_MS).length;
    if (lastMinute >= maxRpm) {
      return new HttpError(429, "Rate limit exceeded; try again in a minute", "proxy_rate_limited", 60);
    }
    hits.push(now);
    return null;
  }

  function send(res, status, body, headers = {}) {
    const isBuf = Buffer.isBuffer(body);
    const empty = body === "";
    res.writeHead(status, {
      "Cache-Control": "no-store",
      ...(isBuf || empty ? {} : { "Content-Type": "application/json; charset=utf-8" }),
      ...headers,
    });
    res.end(isBuf ? body : empty ? undefined : JSON.stringify(body));
  }

  async function speak(req, res, cors) {
    if (proxyToken) {
      const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? "");
      if (!m || !safeEqual(m[1], proxyToken)) throw new HttpError(401, "Unauthorized", "unauthorized");
    }
    const body = await readJson(req);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || text.length > MAX_TEXT) throw new HttpError(400, `text must be 1-${MAX_TEXT} characters`, "bad_request");
    const directive = body.geminiDirective;
    if (directive !== undefined && (typeof directive !== "string" || directive.length > MAX_DIRECTIVE)) {
      throw new HttpError(400, `geminiDirective must be a string up to ${MAX_DIRECTIVE} characters`, "bad_request");
    }
    const voiceName = body.voiceName ?? DEFAULT_VOICE;
    if (!ALLOWED_VOICES.includes(voiceName)) {
      throw new HttpError(400, `voiceName must be one of: ${ALLOWED_VOICES.join(", ")}`, "bad_request");
    }
    if (!apiKey) throw new HttpError(503, "GEMINI_API_KEY is not configured on the server proxy", "key_not_configured");
    const limited = checkLimits();
    if (limited) throw limited;

    const prompt = directive?.trim()
      ? `${directive.trim()}\n\nSay the following exactly as written, in that style:\n${text}`
      : text;
    const payload = JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
      },
    });
    const callModel = async (m) => {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`;
      try {
        return await fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: payload,
        });
      } catch (e) {
        throw new HttpError(502, `Upstream request failed: ${redactSecret(e?.message, apiKey)}`, "upstream_error");
      }
    };
    let usedModel = model;
    let upstream = await callModel(model);
    // Retry ONCE on 404 only (model not found); never on 429 or 5xx. Not counted as a second rate-limit hit.
    if (upstream.status === 404 && fallbackModel && fallbackModel !== model) {
      usedModel = fallbackModel;
      upstream = await callModel(fallbackModel);
    }
    const raw = await upstream.text();
    if (!upstream.ok) {
      const safe = redactSecret(raw, apiKey).slice(0, 500);
      if (upstream.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(raw)) {
        const ra = Number(upstream.headers?.get?.("retry-after"));
        const retryAfterSec = Number.isFinite(ra) && ra > 0 ? Math.ceil(ra) : 60;
        throw new HttpError(429, `Gemini quota exceeded: ${safe}`, "quota_exceeded", retryAfterSec);
      }
      throw new HttpError(502, `Gemini error ${upstream.status}: ${safe}`, "upstream_error");
    }
    let part;
    try {
      const parts = JSON.parse(raw)?.candidates?.[0]?.content?.parts ?? [];
      part = parts.find((p) => p?.inlineData?.data);
    } catch {
      /* handled below */
    }
    if (!part) throw new HttpError(502, "Gemini returned no audio", "upstream_error");
    const mime = String(part.inlineData.mimeType ?? "");
    const rate = Number(/rate=(\d+)/i.exec(mime)?.[1]) || 24000;
    const wav = pcm16ToWav(Buffer.from(part.inlineData.data, "base64"), rate);
    send(res, 200, wav, {
      ...cors,
      "Content-Type": "audio/wav",
      "Content-Length": wav.length,
      "X-Voice-Model": usedModel,
      "X-Audio-Sample-Rate": String(rate),
      "Access-Control-Expose-Headers": "X-Voice-Model, X-Audio-Sample-Rate",
    });
  }

  return async function voiceProxyHandler(req, res) {
    const origin = req.headers.origin;
    const cors = {};
    if (origin) {
      if (!allowedOrigins.has(origin)) {
        send(res, 403, { error: "Origin not allowed", code: "origin_not_allowed", fallback: "browser_tts" }, { Vary: "Origin" });
        return;
      }
      cors["Access-Control-Allow-Origin"] = origin;
      cors.Vary = "Origin";
    }
    try {
      let path = (req.url ?? "").split("?")[0];
      if (basePath && (path === basePath || path.startsWith(`${basePath}/`))) {
        path = path.slice(basePath.length) || "/";
      }
      if (req.method === "OPTIONS") {
        send(res, 204, "", {
          ...cors,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Max-Age": "600",
        });
      } else if (req.method === "GET" && path === "/health") {
        send(res, 200, {
          ok: true,
          keyConfigured: Boolean(apiKey),
          authRequired: Boolean(proxyToken),
          model,
          fallbackModel: fallbackModel || null,
          defaultVoice: DEFAULT_VOICE,
          voices: ALLOWED_VOICES,
          limits: { maxRpm, maxRpd, usedToday: usedToday() },
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        }, cors);
      } else if (req.method === "POST" && path === "/api/speak") {
        await speak(req, res, cors);
      } else {
        throw new HttpError(404, "Not found", "not_found");
      }
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      const message = e instanceof HttpError ? e.message : "Internal error";
      const code = e instanceof HttpError ? e.code : "upstream_error";
      const out = { error: redactSecret(message, apiKey), code, fallback: "browser_tts" };
      if (e instanceof HttpError && e.retryAfterSec) out.retryAfterSec = e.retryAfterSec;
      if (!res.headersSent) send(res, status, out, cors);
    }
  };
}

export function createVoiceProxyServer(options = {}) {
  return http.createServer(createVoiceProxyHandler(options));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? 8787);
  const server = createVoiceProxyServer();
  server.listen(port, host, () => {
    const model = process.env.GEMINI_TTS_MODEL ?? DEFAULT_MODEL;
    console.log(
      `voice-proxy listening host=${host} port=${port} model=${model} keyConfigured=${Boolean(readSecretEnv(process.env, "GEMINI_API_KEY"))} authRequired=${Boolean(readSecretEnv(process.env, "VOICE_PROXY_TOKEN"))}`,
    );
  });
  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, () => server.close(() => process.exit(0)));
  }
}
