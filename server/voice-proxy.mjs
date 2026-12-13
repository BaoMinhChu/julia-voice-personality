// Server-side-only Gemini TTS proxy. Zero dependencies (Node 22+).
// The Google AI Studio key lives ONLY in this process's environment (GEMINI_API_KEY).
// It is sent to Google in the x-goog-api-key header, never in a URL, and is never logged or returned.
import http from "node:http";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

export const ALLOWED_VOICES = ["Kore", "Sulafat", "Aoede", "Leda"];
export const DEFAULT_VOICE = "Kore";
const DEFAULT_MODEL = "gemini-2.5-flash-preview-tts";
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
  constructor(status, message) {
    super(message);
    this.status = status;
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
        reject(new HttpError(413, "Request body exceeds 8 KB"));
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
        reject(new HttpError(400, "Body must be a JSON object"));
      }
    });
    req.on("error", () => !failed && reject(new HttpError(400, "Could not read request body")));
  });
}

export function createVoiceProxyServer(options = {}) {
  const env = process.env;
  const apiKey = options.apiKey ?? env.GEMINI_API_KEY ?? "";
  const proxyToken = options.proxyToken ?? env.VOICE_PROXY_TOKEN ?? "";
  const model = options.model ?? env.GEMINI_TTS_MODEL ?? DEFAULT_MODEL;
  const extraOrigins = (options.allowedOrigins ?? (env.ALLOWED_ORIGINS ?? "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean);
  const allowedOrigins = new Set([...DEFAULT_ORIGINS, ...extraOrigins]);
  const maxRpm = Number(options.maxRpm ?? env.VOICE_PROXY_MAX_RPM ?? 12);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const hits = [];

  function rateLimited() {
    const now = Date.now();
    while (hits.length && now - hits[0] >= WINDOW_MS) hits.shift();
    if (hits.length >= maxRpm) return true;
    hits.push(now);
    return false;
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
      if (!m || !safeEqual(m[1], proxyToken)) throw new HttpError(401, "Unauthorized");
    }
    const body = await readJson(req);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || text.length > MAX_TEXT) throw new HttpError(400, `text must be 1-${MAX_TEXT} characters`);
    const directive = body.geminiDirective;
    if (directive !== undefined && (typeof directive !== "string" || directive.length > MAX_DIRECTIVE)) {
      throw new HttpError(400, `geminiDirective must be a string up to ${MAX_DIRECTIVE} characters`);
    }
    const voiceName = body.voiceName ?? DEFAULT_VOICE;
    if (!ALLOWED_VOICES.includes(voiceName)) {
      throw new HttpError(400, `voiceName must be one of: ${ALLOWED_VOICES.join(", ")}`);
    }
    if (rateLimited()) throw new HttpError(429, "Rate limit exceeded; try again in a minute");
    if (!apiKey) throw new HttpError(503, "GEMINI_API_KEY is not configured on the server proxy");

    const prompt = directive?.trim()
      ? `${directive.trim()}\n\nSay the following exactly as written, in that style:\n${text}`
      : text;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    let upstream;
    try {
      upstream = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
          },
        }),
      });
    } catch (e) {
      throw new HttpError(502, `Upstream request failed: ${redactSecret(e?.message, apiKey)}`);
    }
    const raw = await upstream.text();
    if (!upstream.ok) {
      throw new HttpError(502, `Gemini error ${upstream.status}: ${redactSecret(raw, apiKey).slice(0, 500)}`);
    }
    let part;
    try {
      const parts = JSON.parse(raw)?.candidates?.[0]?.content?.parts ?? [];
      part = parts.find((p) => p?.inlineData?.data);
    } catch {
      /* handled below */
    }
    if (!part) throw new HttpError(502, "Gemini returned no audio");
    const mime = String(part.inlineData.mimeType ?? "");
    const rate = Number(/rate=(\d+)/i.exec(mime)?.[1]) || 24000;
    const wav = pcm16ToWav(Buffer.from(part.inlineData.data, "base64"), rate);
    send(res, 200, wav, { ...cors, "Content-Type": "audio/wav", "Content-Length": wav.length });
  }

  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const cors = {};
    if (origin) {
      if (!allowedOrigins.has(origin)) {
        send(res, 403, { error: "Origin not allowed" }, { Vary: "Origin" });
        return;
      }
      cors["Access-Control-Allow-Origin"] = origin;
      cors.Vary = "Origin";
    }
    try {
      const path = (req.url ?? "").split("?")[0];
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
          defaultVoice: DEFAULT_VOICE,
          voices: ALLOWED_VOICES,
        }, cors);
      } else if (req.method === "POST" && path === "/api/speak") {
        await speak(req, res, cors);
      } else {
        throw new HttpError(404, "Not found");
      }
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      const message = e instanceof HttpError ? e.message : "Internal error";
      if (!res.headersSent) send(res, status, { error: redactSecret(message, apiKey) }, cors);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? 8787);
  const server = createVoiceProxyServer();
  server.listen(port, host, () => {
    const model = process.env.GEMINI_TTS_MODEL ?? DEFAULT_MODEL;
    console.log(
      `voice-proxy listening host=${host} port=${port} model=${model} keyConfigured=${Boolean(process.env.GEMINI_API_KEY)} authRequired=${Boolean(process.env.VOICE_PROXY_TOKEN)}`,
    );
  });
}
