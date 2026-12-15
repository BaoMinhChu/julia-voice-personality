// Deployment proof for the Julia voice proxy. Zero dependencies (Node 22+).
// Usage: VOICE_PROXY_URL=https://... VOICE_PROXY_TOKEN=... node server/verify-proxy.mjs --speak
// The token is only ever sent as a Bearer header; it is never printed or returned.
import { pathToFileURL } from "node:url";
import { readSecretEnv, redactSecret } from "./voice-proxy.mjs";

const ascii = (bytes, from, to) => String.fromCharCode(...bytes.slice(from, to));

export async function verifyProxy({
  proxyUrl,
  proxyToken = "",
  origin = "https://baominhchu.github.io",
  speak = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = String(proxyUrl ?? "").trim().replace(/\/+$/, "");
  const errors = [];
  const safe = (e) => redactSecret(e instanceof Error ? e.message : String(e), proxyToken);

  let health = null;
  let corsOk = false;
  let authGateOk = null;
  let speakProof = null;

  // b) /health
  try {
    const res = await fetchImpl(`${base}/health`, { headers: { Origin: origin } });
    const j = await res.json().catch(() => ({}));
    health = {
      status: res.status,
      ok: res.status === 200 && j?.ok === true,
      keyConfigured: j?.keyConfigured,
      authRequired: j?.authRequired,
      model: j?.model,
      fallbackModel: j?.fallbackModel,
      limits: j?.limits,
      uptimeSec: j?.uptimeSec,
    };
    if (!health.ok) errors.push(`health check failed (HTTP ${res.status})`);
  } catch (e) {
    health = { status: 0, ok: false };
    errors.push(`health request failed: ${safe(e)}`);
  }

  // c) CORS preflight
  try {
    const res = await fetchImpl(`${base}/api/speak`, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type, authorization",
      },
    });
    corsOk = res.status === 204 && res.headers.get("access-control-allow-origin") === origin;
    if (!corsOk) errors.push(`CORS preflight failed (HTTP ${res.status}) for origin ${origin}`);
  } catch (e) {
    errors.push(`CORS preflight request failed: ${safe(e)}`);
  }

  // d) auth gate: no Authorization header must be rejected
  if (health.authRequired === true) {
    try {
      const res = await fetchImpl(`${base}/api/speak`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ text: "ping" }),
      });
      authGateOk = res.status === 401;
      if (!authGateOk) errors.push(`auth gate expected HTTP 401 without a token, got ${res.status}`);
    } catch (e) {
      authGateOk = false;
      errors.push(`auth gate request failed: ${safe(e)}`);
    }
  }

  // e) real synthesis proof
  if (speak) {
    const t0 = Date.now();
    speakProof = {
      status: 0, ok: false, contentType: null, wavBytes: 0, validWavHeader: false,
      modelUsed: null, sampleRate: null, elapsedMs: 0, fallback: null, error: null,
    };
    try {
      const headers = { "Content-Type": "application/json", Origin: origin };
      if (proxyToken) headers.Authorization = `Bearer ${proxyToken}`;
      const res = await fetchImpl(`${base}/api/speak`, {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "Ready, Sir.", voiceName: "Kore", geminiDirective: "Warm, poised, crisp." }),
      });
      speakProof.status = res.status;
      speakProof.contentType = res.headers.get("content-type");
      speakProof.modelUsed = res.headers.get("x-voice-model");
      const rate = Number(res.headers.get("x-audio-sample-rate"));
      speakProof.sampleRate = Number.isFinite(rate) && rate > 0 ? rate : null;
      if (res.status === 200 && String(speakProof.contentType ?? "").includes("audio/wav")) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        speakProof.wavBytes = bytes.length;
        speakProof.validWavHeader = ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WAVE";
        speakProof.ok = speakProof.validWavHeader && bytes.length > 44;
        if (!speakProof.ok) speakProof.error = "Response is not a valid WAV with audio payload";
      } else {
        const j = await res.json().catch(() => ({}));
        speakProof.fallback = j?.fallback ?? null;
        speakProof.error = redactSecret(j?.error ?? `HTTP ${res.status}`, proxyToken);
      }
    } catch (e) {
      speakProof.error = safe(e);
    }
    speakProof.elapsedMs = Date.now() - t0;
    if (!speakProof.ok) errors.push(`speak proof failed: ${speakProof.error ?? "unknown error"}`);
  }

  const ok = Boolean(health.ok && corsOk && authGateOk !== false && (!speak || Boolean(speakProof?.ok)));
  return { ok, proxyUrl: base, health, corsOk, authGateOk, speakProof, errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await verifyProxy({
    proxyUrl: process.env.VOICE_PROXY_URL || "http://127.0.0.1:8787",
    proxyToken: readSecretEnv(process.env, "VOICE_PROXY_TOKEN"),
    origin: process.env.ORIGIN || "https://baominhchu.github.io",
    speak: process.argv.includes("--speak"),
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
