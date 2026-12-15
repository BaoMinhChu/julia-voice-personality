import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PROXY_URL, JuliaSynthesizer, buildSpeechPlan, resolveInitialProxyUrl, sanitizeProxyUrl } from "..";
import { createVoiceProxyServer, pcm16ToWav, readSecretEnv, redactSecret, type VoiceProxyOptions } from "../../../server/voice-proxy.mjs";
import { verifyProxy } from "../../../server/verify-proxy.mjs";
import { inspectAvailableModels, preflightGeminiKey } from "../../../server/miu-connector-launch.mjs";

const KEY = "AIzaSyFAKEKEYFORTESTING0123456789abcd";
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to));

interface Call { url: string; init: { method: string; headers: Record<string, string>; body: string } }

function mockFetch(reply: { ok?: boolean; status?: number; body: unknown; raw?: string }, calls: Call[] = []) {
  const fetchImpl: NonNullable<VoiceProxyOptions["fetchImpl"]> = async (url, init) => {
    calls.push({ url, init });
    return { ok: reply.ok ?? true, status: reply.status ?? 200, text: async () => reply.raw ?? JSON.stringify(reply.body) };
  };
  return fetchImpl;
}

const pcm = new Uint8Array([1, 0, 2, 0, 3, 0, 4, 0]);
const okBody = {
  candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: btoa(String.fromCharCode(...pcm)) } }] } }],
};

const servers: Array<{ close(cb?: () => void): unknown }> = [];
async function start(opts: VoiceProxyOptions) {
  const server = createVoiceProxyServer({ maxRpm: 100, ...opts });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const port = (server.address() as { port: number }).port;
  return `http://127.0.0.1:${port}`;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

const post = (base: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/speak`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

describe("pcm16ToWav / redactSecret", () => {
  it("writes a valid 44-byte RIFF/WAVE mono 16-bit header + payload", () => {
    const wav = pcm16ToWav(pcm, 24000);
    const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(wav.length).toBe(44 + pcm.length);
    expect(ascii(wav, 0, 4)).toBe("RIFF");
    expect(dv.getUint32(4, true)).toBe(36 + pcm.length);
    expect(ascii(wav, 8, 16)).toBe("WAVEfmt ");
    expect(dv.getUint16(20, true)).toBe(1);
    expect(dv.getUint16(22, true)).toBe(1);
    expect(dv.getUint32(24, true)).toBe(24000);
    expect(dv.getUint32(28, true)).toBe(48000);
    expect(dv.getUint16(34, true)).toBe(16);
    expect(ascii(wav, 36, 40)).toBe("data");
    expect(dv.getUint32(40, true)).toBe(pcm.length);
    expect([...wav.slice(44)]).toEqual([...pcm]);
  });

  it("scrubs explicit keys and AIza patterns", () => {
    const out = redactSecret(`bad key my-secret-123 and ${KEY}`, "my-secret-123");
    expect(out).not.toContain("my-secret-123");
    expect(out).not.toContain("AIza");
    expect(out).toBe("bad key [REDACTED] and [REDACTED]");
  });
});

describe("voice proxy server", () => {
  it("/health reports keyConfigured and never exposes the key", async () => {
    const base = await start({ apiKey: KEY, fetchImpl: mockFetch({ body: okBody }) });
    const res = await fetch(`${base}/health`);
    const text = await res.text();
    const j = JSON.parse(text);
    expect(j).toMatchObject({ ok: true, keyConfigured: true, authRequired: false, defaultVoice: "Kore", voices: ["Kore", "Sulafat", "Aoede", "Leda"] });
    expect(text).not.toContain(KEY);
    const base2 = await start({ apiKey: "", fetchImpl: mockFetch({ body: okBody }) });
    expect((await (await fetch(`${base2}/health`)).json()).keyConfigured).toBe(false);
  });

  it("/api/speak sends the key only in x-goog-api-key and returns audio/wav", async () => {
    const calls: Call[] = [];
    const base = await start({ apiKey: KEY, fetchImpl: mockFetch({ body: okBody }, calls) });
    const res = await post(base, { text: "Hello Sir.", geminiDirective: "Tone: warm.", voiceName: "Leda" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/wav");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const wav = new Uint8Array(await res.arrayBuffer());
    expect(ascii(wav, 0, 4)).toBe("RIFF");
    expect(ascii(wav, 8, 12)).toBe("WAVE");
    expect(wav.length).toBe(44 + pcm.length);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).not.toContain("key=");
    expect(calls[0].url).not.toContain(KEY);
    expect(calls[0].url).toContain("/v1beta/models/gemini-3.8-flash-tts:generateContent");
    expect(calls[0].init.headers["x-goog-api-key"]).toBe(KEY);
    const sent = JSON.parse(calls[0].init.body);
    expect(sent.generationConfig.responseModalities).toEqual(["AUDIO"]);
    expect(sent.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Leda");
    expect(sent.contents[0].parts[0].text).toContain("Hello Sir.");
  });

  it("redacts the secret from upstream errors (502)", async () => {
    const base = await start({
      apiKey: KEY,
      fetchImpl: mockFetch({ ok: false, status: 400, body: null, raw: `{"error":"API key not valid: ${KEY} (also AIzaSyOTHERKEY0123456789abcdefgh)"}` }),
    });
    const res = await post(base, { text: "Hi" });
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("AIza");
    expect(text).toContain("[REDACTED]");
  });

  it("VOICE_PROXY_TOKEN enforces 401 vs 200", async () => {
    const base = await start({ apiKey: KEY, proxyToken: "s3cret-token", fetchImpl: mockFetch({ body: okBody }) });
    expect((await post(base, { text: "Hi" })).status).toBe(401);
    expect((await post(base, { text: "Hi" }, { Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await post(base, { text: "Hi" }, { Authorization: "Bearer s3cret-token" })).status).toBe(200);
    expect((await (await fetch(`${base}/health`)).json()).authRequired).toBe(true);
  });

  it("CORS allows the Pages origin and omits the header for unknown origins", async () => {
    const base = await start({ apiKey: KEY, fetchImpl: mockFetch({ body: okBody }) });
    const ok = await fetch(`${base}/health`, { headers: { Origin: "https://baominhchu.github.io" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://baominhchu.github.io");
    const bad = await fetch(`${base}/health`, { headers: { Origin: "https://evil.example" } });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
    expect(bad.status).toBe(403);
  });

  it("rejects empty/oversized text (400), bad voice (400), missing key (503), rate limit (429)", async () => {
    const base = await start({ apiKey: KEY, maxRpm: 2, fetchImpl: mockFetch({ body: okBody }) });
    expect((await post(base, { text: "   " })).status).toBe(400);
    expect((await post(base, {})).status).toBe(400);
    expect((await post(base, { text: "x".repeat(501) })).status).toBe(400);
    expect((await post(base, { text: "Hi", voiceName: "Nope" })).status).toBe(400);
    expect((await post(base, { text: "Hi", geminiDirective: "d".repeat(1001) })).status).toBe(400);
    expect((await post(base, { text: "x".repeat(9000) })).status).toBe(413);
    expect((await post(base, { text: "Hi" })).status).toBe(200);
    expect((await post(base, { text: "Hi" })).status).toBe(200);
    const limited = await post(base, { text: "Hi" });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: "proxy_rate_limited", fallback: "browser_tts", retryAfterSec: 60 });

    const noKey = await start({ apiKey: "", fetchImpl: mockFetch({ body: okBody }) });
    const res = await post(noKey, { text: "Hi" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "GEMINI_API_KEY is not configured on the server proxy", code: "key_not_configured", fallback: "browser_tts" });
  });
});

describe("fail-safe proxy errors", () => {
  it("defaults: model gemini-3.8-flash-tts, limits on /health, no secrets", async () => {
    const base = await start({ apiKey: KEY, maxRpm: undefined, fetchImpl: mockFetch({ body: okBody }) });
    const text = await (await fetch(`${base}/health`)).text();
    const j = JSON.parse(text);
    expect(j.model).toBe("gemini-3.8-flash-tts");
    expect(j.limits).toEqual({ maxRpm: 3, maxRpd: 40, usedToday: 0 });
    expect(text).not.toContain(KEY);
    await post(base, { text: "Hi" });
    expect((await (await fetch(`${base}/health`)).json()).limits.usedToday).toBe(1);
  });

  it("upstream 429 RESOURCE_EXHAUSTED -> 429 quota_exceeded + browser_tts, secret redacted", async () => {
    const base = await start({
      apiKey: KEY,
      fetchImpl: mockFetch({ ok: false, status: 429, body: null, raw: `{"error":{"status":"RESOURCE_EXHAUSTED","message":"quota hit for ${KEY}"}}` }),
    });
    const res = await post(base, { text: "Hi" });
    const text = await res.text();
    expect(res.status).toBe(429);
    expect(JSON.parse(text)).toMatchObject({ code: "quota_exceeded", fallback: "browser_tts", retryAfterSec: 60 });
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("AIza");
  });

  it("quota text on a non-429 upstream status is still quota_exceeded; Retry-After is honoured", async () => {
    const fetchImpl = async () => ({ ok: false, status: 403, headers: new Headers({ "retry-after": "17" }), text: async () => "Quota exceeded for metric" });
    const base = await start({ apiKey: KEY, fetchImpl });
    const res = await post(base, { text: "Hi" });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: "quota_exceeded", retryAfterSec: 17 });
  });

  it("other upstream/network errors -> 502 upstream_error, redacted", async () => {
    const base = await start({ apiKey: KEY, fetchImpl: mockFetch({ ok: false, status: 500, body: null, raw: `boom ${KEY}` }) });
    const res = await post(base, { text: "Hi" });
    const text = await res.text();
    expect(res.status).toBe(502);
    expect(JSON.parse(text)).toMatchObject({ code: "upstream_error", fallback: "browser_tts" });
    expect(text).not.toContain(KEY);
    const thrower = await start({ apiKey: KEY, fetchImpl: async () => { throw new Error(`connect failed ${KEY}`); } });
    const r2 = await post(thrower, { text: "Hi" });
    const t2 = await r2.text();
    expect(r2.status).toBe(502);
    expect(JSON.parse(t2).code).toBe("upstream_error");
    expect(t2).not.toContain(KEY);
  });

  it("daily cap maxRpd -> 429 daily_cap_reached", async () => {
    const base = await start({ apiKey: KEY, maxRpd: 2, fetchImpl: mockFetch({ body: okBody }) });
    expect((await post(base, { text: "Hi" })).status).toBe(200);
    expect((await post(base, { text: "Hi" })).status).toBe(200);
    const res = await post(base, { text: "Hi" });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: "daily_cap_reached", fallback: "browser_tts", retryAfterSec: 3600 });
  });
});

describe("voice proxy fallback model + audio headers", () => {
  const seq = (replies: Array<{ status: number; body?: unknown }>, calls: Call[]) => {
    let i = 0;
    const fetchImpl: NonNullable<VoiceProxyOptions["fetchImpl"]> = async (url, init) => {
      calls.push({ url, init });
      const r = replies[Math.min(i++, replies.length - 1)];
      return { ok: r.status < 400, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
    };
    return fetchImpl;
  };

  it("200 exposes X-Voice-Model, X-Audio-Sample-Rate and Access-Control-Expose-Headers", async () => {
    const base = await start({ apiKey: KEY, fetchImpl: mockFetch({ body: okBody }) });
    const res = await post(base, { text: "Hi" });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-voice-model")).toBe("gemini-3.8-flash-tts");
    expect(res.headers.get("x-audio-sample-rate")).toBe("24000");
    expect(res.headers.get("access-control-expose-headers")).toContain("X-Voice-Model");
  });

  it("404 on primary retries ONCE with the fallback, counted as one rate-limit hit", async () => {
    const calls: Call[] = [];
    const base = await start({ apiKey: KEY, maxRpm: 1, fetchImpl: seq([{ status: 404 }, { status: 200, body: okBody }], calls) });
    const res = await post(base, { text: "Hi" });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain("gemini-3.8-flash-tts:");
    expect(calls[1].url).toContain("gemini-3.8-flash-lite-tts:");
    expect(res.headers.get("x-voice-model")).toBe("gemini-3.8-flash-lite-tts");
  });

  it.each([429, 500, 503])("never retries on %i", async (status) => {
    const calls: Call[] = [];
    const base = await start({ apiKey: KEY, fetchImpl: seq([{ status }], calls) });
    const res = await post(base, { text: "Hi" });
    expect(res.status).toBe(status === 429 ? 429 : 502);
    expect(calls).toHaveLength(1);
  });

  it("fallbackModel \"\" disables the retry; a 404 from the fallback is not retried again", async () => {
    const c1: Call[] = [];
    const b1 = await start({ apiKey: KEY, fallbackModel: "", fetchImpl: seq([{ status: 404 }], c1) });
    expect((await post(b1, { text: "Hi" })).status).toBe(502);
    expect(c1).toHaveLength(1);
    const c2: Call[] = [];
    const b2 = await start({ apiKey: KEY, fetchImpl: seq([{ status: 404 }], c2) });
    expect((await post(b2, { text: "Hi" })).status).toBe(502);
    expect(c2).toHaveLength(2);
  });
});

describe("verifyProxy", () => {
  it("passes health + CORS without --speak, reports uptimeSec, skips auth gate when not required", async () => {
    const base = await start({ apiKey: KEY, fetchImpl: mockFetch({ body: okBody }) });
    const r = await verifyProxy({ proxyUrl: `${base}///` });
    expect(r.ok).toBe(true);
    expect(r.proxyUrl).toBe(base);
    expect(r.corsOk).toBe(true);
    expect(r.authGateOk).toBeNull();
    expect(r.speakProof).toBeNull();
    expect(r.health).toMatchObject({ status: 200, ok: true, keyConfigured: true, authRequired: false, model: "gemini-3.8-flash-tts" });
    expect(r.health.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(r.errors).toEqual([]);
  });

  it("checks the 401 auth gate and --speak returns a valid WAV proof without leaking secrets", async () => {
    const token = "s3cret-token";
    const base = await start({ apiKey: KEY, proxyToken: token, fetchImpl: mockFetch({ body: okBody }) });
    const r = await verifyProxy({ proxyUrl: base, proxyToken: token, speak: true });
    expect(r.ok).toBe(true);
    expect(r.authGateOk).toBe(true);
    expect(r.speakProof).toMatchObject({
      status: 200, ok: true, validWavHeader: true, wavBytes: 44 + pcm.length,
      modelUsed: "gemini-3.8-flash-tts", sampleRate: 24000,
    });
    expect(r.speakProof?.contentType).toContain("audio/wav");
    expect(r.speakProof?.elapsedMs).toBeGreaterThanOrEqual(0);
    const dump = JSON.stringify(r);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(KEY);
  });

  it("fails when the token is wrong or the origin is not allowed; error text is redacted", async () => {
    const token = "s3cret-token";
    const base = await start({ apiKey: KEY, proxyToken: token, fetchImpl: mockFetch({ body: okBody }) });
    const bad = await verifyProxy({ proxyUrl: base, proxyToken: "wrong", speak: true });
    expect(bad.ok).toBe(false);
    expect(bad.speakProof).toMatchObject({ ok: false, status: 401 });
    const origin = await verifyProxy({ proxyUrl: base, origin: "https://evil.example" });
    expect(origin.ok).toBe(false);
    expect(origin.corsOk).toBe(false);

    const leaky = vi.fn(async () => { throw new Error(`connect failed with ${token}`); });
    const r = await verifyProxy({ proxyUrl: "http://127.0.0.1:1", proxyToken: token, speak: true, fetchImpl: leaky as unknown as typeof fetch });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(token);
    expect(JSON.stringify(r)).toContain("[REDACTED]");
  });

  it("flags an auth gate that does not enforce 401", async () => {
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/health")) return Response.json({ ok: true, authRequired: true });
      if (init?.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": "https://baominhchu.github.io" } });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const r = await verifyProxy({ proxyUrl: "http://example.invalid", fetchImpl });
    expect(r.authGateOk).toBe(false);
    expect(r.ok).toBe(false);
  });
});

describe("SpeakResult.modelUsed", () => {
  it("is captured from the X-Voice-Model response header and shown in the status line", async () => {
    const synth = new JuliaSynthesizer();
    class FakeAudio {
      volume = 1;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onpause: (() => void) | null = null;
      play() { queueMicrotask(() => this.onended?.()); return Promise.resolve(); }
      pause() {}
    }
    vi.stubGlobal("Audio", FakeAudio);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fake");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "Content-Type": "audio/wav", "X-Voice-Model": "gemini-3.8-flash-lite-tts" },
    }));
    const statuses: string[] = [];
    const r = await synth.speakWithFailSafe(buildSpeechPlan("Good morning, Sir."), {
      proxyUrl: "http://127.0.0.1:8787", fetchImpl, onStatus: (m) => statuses.push(m),
    });
    expect(r).toEqual({ engineUsed: "gemini", fallbackTriggered: false, modelUsed: "gemini-3.8-flash-lite-tts" });
    expect(statuses.some((s) => s.includes("Gemini voice (gemini-3.8-flash-lite-tts, Kore): speaking..."))).toBe(true);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

describe("JuliaSynthesizer.speakWithFailSafe", () => {
  const plan = buildSpeechPlan("Good morning, Sir. Your day is clear.");
  const opts = { proxyUrl: "http://127.0.0.1:8787" };
  const json = (status: number, body: unknown) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

  function setup() {
    const synth = new JuliaSynthesizer();
    const instant = vi.spyOn(synth, "speakInstant").mockResolvedValue();
    return { synth, instant };
  }

  it("429 quota_exceeded -> browser TTS, and the cooldown skips fetch on the next call", async () => {
    const { synth, instant } = setup();
    const fetchImpl = json(429, { error: "quota", code: "quota_exceeded", fallback: "browser_tts", retryAfterSec: 30 });
    const r = await synth.speakWithFailSafe(plan, { ...opts, fetchImpl });
    expect(r).toMatchObject({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: "quota_exceeded" });
    expect(r.cooldownRemainingSec).toBeGreaterThan(0);
    expect(r.cooldownRemainingSec).toBeLessThanOrEqual(30);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(instant).toHaveBeenCalledTimes(1);

    const r2 = await synth.speakWithFailSafe(plan, { ...opts, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1); // no new network call
    expect(instant).toHaveBeenCalledTimes(2);
    expect(r2).toMatchObject({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: "quota_exceeded" });
    expect(r2.cooldownRemainingSec).toBeGreaterThan(0);

    synth.resetFailSafeCooldown();
    expect(synth.getFailSafeCooldownSec()).toBe(0);
  });

  it("503 key_not_configured -> browser TTS (no cooldown)", async () => {
    const { synth, instant } = setup();
    const r = await synth.speakWithFailSafe(plan, { ...opts, fetchImpl: json(503, { error: "no key", code: "key_not_configured", fallback: "browser_tts" }) });
    expect(r).toMatchObject({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: "key_not_configured" });
    expect(synth.getFailSafeCooldownSec()).toBe(0);
    expect(instant).toHaveBeenCalledTimes(1);
  });

  it("502 upstream_error -> browser TTS", async () => {
    const { synth, instant } = setup();
    const r = await synth.speakWithFailSafe(plan, { ...opts, fetchImpl: json(502, { error: "bad gateway", code: "upstream_error", fallback: "browser_tts" }) });
    expect(r).toMatchObject({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: "upstream_error", fallbackReason: "bad gateway" });
    expect(instant).toHaveBeenCalledTimes(1);
  });

  it("network rejection -> browser TTS", async () => {
    const { synth, instant } = setup();
    const r = await synth.speakWithFailSafe(plan, { ...opts, fetchImpl: vi.fn(async () => { throw new TypeError("Failed to fetch"); }) });
    expect(r).toMatchObject({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: "network_error" });
    expect(instant).toHaveBeenCalledTimes(1);
  });

  it("timeout -> browser TTS", async () => {
    const { synth, instant } = setup();
    const fetchImpl = ((_u: unknown, init?: RequestInit) =>
      new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;
    const r = await synth.speakWithFailSafe(plan, { ...opts, fetchImpl, timeoutMs: 20 });
    expect(r).toMatchObject({ engineUsed: "browser-fallback", fallbackCode: "timeout" });
    expect(instant).toHaveBeenCalledTimes(1);
  });

  it("simulateFailure: quota_exceeded -> browser TTS without fetch, sets cooldown", async () => {
    const { synth, instant } = setup();
    const fetchImpl = vi.fn();
    const r = await synth.speakWithFailSafe(plan, { ...opts, fetchImpl: fetchImpl as unknown as typeof fetch, simulateFailure: "quota_exceeded" });
    expect(r).toMatchObject({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: "quota_exceeded" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(instant).toHaveBeenCalledTimes(1);
    expect(synth.getFailSafeCooldownSec()).toBeGreaterThan(0);
  });

  it("happy path -> gemini, no fallback, browser TTS untouched", async () => {
    const { synth, instant } = setup();
    class FakeAudio {
      volume = 1;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onpause: (() => void) | null = null;
      play() { queueMicrotask(() => this.onended?.()); return Promise.resolve(); }
      pause() {}
    }
    vi.stubGlobal("Audio", FakeAudio);
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fake");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "Content-Type": "audio/wav" } }));
    const r = await synth.speakWithFailSafe(plan, { ...opts, fetchImpl });
    expect(r).toEqual({ engineUsed: "gemini", fallbackTriggered: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(instant).not.toHaveBeenCalled();
    expect(createUrl).toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});


describe("sanitizeProxyUrl & resolveInitialProxyUrl (cloud-first zero-secret URL wiring)", () => {
  it("accepts HTTPS cloud URLs and strips trailing slashes", () => {
    expect(sanitizeProxyUrl("https://voice.miu.example.com///")).toBe("https://voice.miu.example.com");
    expect(sanitizeProxyUrl("https://voice.miu.example.com/proxy/")).toBe("https://voice.miu.example.com/proxy");
  });

  it("allows loopback HTTP for local backup only and rejects plain public HTTP", () => {
    expect(sanitizeProxyUrl("http://127.0.0.1:8787/")).toBe("http://127.0.0.1:8787");
    expect(sanitizeProxyUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(sanitizeProxyUrl("http://voice.miu.example.com")).toBeNull();
    expect(sanitizeProxyUrl("javascript:alert(1)")).toBeNull();
  });

  it("rejects embedded credentials, query strings, or hashes in proxy URL", () => {
    expect(sanitizeProxyUrl("https://user:pass@voice.miu.example.com")).toBeNull();
    expect(sanitizeProxyUrl("https://voice.miu.example.com?key=AIzaFake")).toBeNull();
    expect(sanitizeProxyUrl("https://voice.miu.example.com#token=abc")).toBeNull();
  });

  it("resolves ?proxy= with autoCheck=true and ignores any token/key query params", () => {
    expect(resolveInitialProxyUrl("?proxy=https://voice.miu.example.com/&token=secret&key=AIzaFake")).toEqual({
      proxyUrl: "https://voice.miu.example.com",
      autoCheck: true,
    });
  });

  it("falls back to envUrl then DEFAULT_PROXY_URL with autoCheck=false", () => {
    expect(resolveInitialProxyUrl("", "https://voice.miu.example.com/")).toEqual({
      proxyUrl: "https://voice.miu.example.com",
      autoCheck: true,
    });
    expect(resolveInitialProxyUrl("?proxy=http://public-insecure.example.com", "")).toEqual({
      proxyUrl: DEFAULT_PROXY_URL,
      autoCheck: false,
    });
  });
});


describe("readSecretEnv (locked-file secret storage support)", () => {
  it("reads trimmed secret from *_FILE when env var is unset and never throws on missing file", () => {
    const fakeRead = (p: string) => {
      if (p === "/run/secrets/gemini_api_key") return `  ${KEY}\n`;
      throw new Error("ENOENT");
    };
    expect(readSecretEnv({ GEMINI_API_KEY_FILE: "/run/secrets/gemini_api_key" }, "GEMINI_API_KEY", fakeRead)).toBe(KEY);
    expect(readSecretEnv({ GEMINI_API_KEY: "direct-val", GEMINI_API_KEY_FILE: "/run/secrets/gemini_api_key" }, "GEMINI_API_KEY", fakeRead)).toBe("direct-val");
    expect(readSecretEnv({ GEMINI_API_KEY_FILE: "/run/secrets/missing" }, "GEMINI_API_KEY", fakeRead)).toBe("");
  });
});


describe("Miu connector launch path (basePath mounting & model preflight)", () => {
  it("mounts /health and /api/speak under basePath and passes verifyProxy --speak", async () => {
    const calls: Call[] = [];
    const base = await start({
      apiKey: KEY,
      proxyToken: "connector-tok",
      basePath: "/julia-voice/",
      fetchImpl: mockFetch({ body: okBody }, calls),
    });
    const res = await verifyProxy({
      proxyUrl: `${base}/julia-voice`,
      proxyToken: "connector-tok",
      speak: true,
    });
    expect(res.ok).toBe(true);
    expect(res.health?.keyConfigured).toBe(true);
    expect(res.corsOk).toBe(true);
    expect(res.authGateOk).toBe(true);
    expect(res.speakProof?.validWavHeader).toBe(true);
    expect(res.speakProof?.wavBytes).toBe(44 + pcm.length);
  });

  it("inspectAvailableModels selects preferred TTS model and lists Live models cleanly", () => {
    const picked = inspectAvailableModels({
      models: [
        { name: "models/gemini-4-live" },
        { name: "models/gemini-3.8-live" },
        { name: "models/gemini-3.8-flash-lite-tts" },
        { name: "models/gemini-3.8-flash-tts" },
      ],
    });
    expect(picked.totalModels).toBe(4);
    expect(picked.selectedTtsModel).toBe("gemini-3.8-flash-tts");
    expect(picked.fallbackTtsModel).toBe("gemini-3.8-flash-lite-tts");
    expect(picked.availableLiveModels).toEqual(["gemini-4-live", "gemini-3.8-live"]);
  });

  it("preflightGeminiKey sends key in header only and redacts errors", async () => {
    const seen: Array<{ url: string; headerKey?: string }> = [];
    const okRes = await preflightGeminiKey({
      apiKey: KEY,
      fetchImpl: (async (url: string, init?: RequestInit) => {
        const h = init?.headers as Record<string, string>;
        seen.push({ url, headerKey: h?.["x-goog-api-key"] });
        return new Response(JSON.stringify({ models: [{ name: "models/gemini-3.8-flash-tts" }, { name: "models/gemini-4-live" }] }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.selectedTtsModel).toBe("gemini-3.8-flash-tts");
    expect(seen[0].url).not.toContain(KEY);
    expect(seen[0].headerKey).toBe(KEY);

    const errRes = await preflightGeminiKey({
      apiKey: KEY,
      fetchImpl: (async () => new Response(`bad key ${KEY}`, { status: 403 })) as unknown as typeof fetch,
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.error).not.toContain(KEY);
    expect(errRes.error).toContain("[REDACTED]");
  });
});
