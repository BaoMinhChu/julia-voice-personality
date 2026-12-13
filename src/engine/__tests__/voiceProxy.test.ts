import { afterEach, describe, expect, it } from "vitest";
import { createVoiceProxyServer, pcm16ToWav, redactSecret, type VoiceProxyOptions } from "../../../server/voice-proxy.mjs";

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
    expect(calls[0].url).toContain("/v1beta/models/gemini-2.5-flash-preview-tts:generateContent");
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
    expect((await post(base, { text: "Hi" })).status).toBe(429);

    const noKey = await start({ apiKey: "", fetchImpl: mockFetch({ body: okBody }) });
    const res = await post(noKey, { text: "Hi" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "GEMINI_API_KEY is not configured on the server proxy" });
  });
});
