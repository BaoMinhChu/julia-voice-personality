// Miu cloud connector launcher & model preflight for Julia Gemini TTS proxy. Zero dependencies (Node 22+).
// Secrets come ONLY from env vars or locked *_FILE paths (never printed, logged, or stored in git).
import { pathToFileURL } from "node:url";
import { createVoiceProxyServer, readSecretEnv, redactSecret } from "./voice-proxy.mjs";

export const PREFERRED_TTS_MODELS = [
  "gemini-3.8-flash-tts",
  "gemini-3.8-flash-lite-tts",
  "gemini-3.1-flash-tts-preview",
  "gemini-2.5-flash-preview-tts",
];

/** Pick the best available TTS model from a /v1beta/models list, plus report available Live models. */
export function inspectAvailableModels(modelsJson) {
  const names = (modelsJson?.models ?? [])
    .map((m) => String(m?.name ?? "").replace(/^models\//, ""))
    .filter(Boolean);
  const nameSet = new Set(names);
  const availableTtsModels = names.filter((n) => /tts/i.test(n));
  const availableLiveModels = names.filter((n) => /live/i.test(n));
  const selectedTtsModel =
    PREFERRED_TTS_MODELS.find((id) => nameSet.has(id)) ??
    availableTtsModels[0] ??
    null;
  const fallbackTtsModel =
    PREFERRED_TTS_MODELS.find((id) => id !== selectedTtsModel && nameSet.has(id)) ??
    availableTtsModels.find((id) => id !== selectedTtsModel) ??
    null;
  return {
    totalModels: names.length,
    selectedTtsModel,
    fallbackTtsModel,
    availableTtsModels,
    availableLiveModels,
  };
}

/** Run 1 free read-only GET /v1beta/models preflight (uses 0 audio quota, never prints the key). */
export async function preflightGeminiKey({ apiKey, fetchImpl = globalThis.fetch } = {}) {
  if (!apiKey) return { ok: false, status: 0, error: "GEMINI_API_KEY / GEMINI_API_KEY_FILE not set" };
  try {
    const res = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", {
      headers: { "x-goog-api-key": apiKey },
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      return { ok: false, status: res.status, error: redactSecret(raw, apiKey).slice(0, 200) || `HTTP ${res.status}` };
    }
    const json = await res.json();
    return { ok: true, status: res.status, ...inspectAvailableModels(json) };
  } catch (e) {
    return { ok: false, status: 0, error: redactSecret(e instanceof Error ? e.message : String(e), apiKey) };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apiKey = readSecretEnv(process.env, "GEMINI_API_KEY");
  const proxyToken = readSecretEnv(process.env, "VOICE_PROXY_TOKEN");
  const preflightOnly = process.argv.includes("--preflight-only");
  const pre = await preflightGeminiKey({ apiKey });

  if (!pre.ok) {
    console.error(JSON.stringify({ ok: false, stage: "preflight", status: pre.status, error: pre.error }));
    process.exit(1);
  }

  const chosenModel = process.env.GEMINI_TTS_MODEL || pre.selectedTtsModel || "gemini-3.8-flash-tts";
  const chosenFallback = process.env.GEMINI_TTS_FALLBACK_MODEL ?? pre.fallbackTtsModel ?? "gemini-3.8-flash-lite-tts";

  if (preflightOnly) {
    console.log(JSON.stringify({
      ok: true,
      stage: "preflight",
      totalModels: pre.totalModels,
      selectedTtsModel: chosenModel,
      fallbackTtsModel: chosenFallback,
      availableTtsModels: pre.availableTtsModels,
      availableLiveModels: pre.availableLiveModels,
      ttsModelReady: Boolean(pre.selectedTtsModel),
      keyConfigured: Boolean(apiKey),
      authRequired: Boolean(proxyToken),
    }, null, 2));
    process.exit(0);
  }

  const host = process.env.HOST ?? "0.0.0.0";
  const port = Number(process.env.PORT ?? 8787);
  const basePath = process.env.VOICE_PROXY_BASE_PATH ?? "";
  const server = createVoiceProxyServer({
    apiKey,
    proxyToken,
    model: chosenModel,
    fallbackModel: chosenFallback,
    basePath,
  });

  server.listen(port, host, () => {
    console.log(JSON.stringify({
      ready: true,
      host,
      port,
      basePath: basePath || "/",
      totalModels: pre.totalModels,
      selectedTtsModel: chosenModel,
      fallbackTtsModel: chosenFallback,
      availableTtsModels: pre.availableTtsModels,
      availableLiveModels: pre.availableLiveModels,
      keyConfigured: Boolean(apiKey),
      authRequired: Boolean(proxyToken),
      freeTierGuard: { maxRpm: Number(process.env.VOICE_PROXY_MAX_RPM ?? 3), maxRpd: Number(process.env.VOICE_PROXY_MAX_RPD ?? 40) },
    }));
  });

  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, () => server.close(() => process.exit(0)));
  }
}
