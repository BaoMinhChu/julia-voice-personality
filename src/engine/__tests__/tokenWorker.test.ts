import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TOKEN_WORKER_URL,
  JuliaSynthesizer,
  WorkerAudioError,
  buildConstrainedWsUrl,
  buildSpeechPlan,
  pcm16BytesToWav,
  probeTokenWorker,
  requestJuliaWorker,
  resolveInitialWorkerUrl,
  synthesizeViaLiveWebSocket,
  type WebSocketCtor,
  type WebSocketLike,
} from "..";

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to));

function makeMockWsCtor(chunks: Uint8Array[], opts?: { failOpen?: boolean; useBlob?: boolean }): {
  Ctor: WebSocketCtor;
  sent: unknown[];
  urls: string[];
} {
  const sent: unknown[] = [];
  const urls: string[] = [];
  class FakeWS implements WebSocketLike {
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

    constructor(url: string) {
      urls.push(url);
      queueMicrotask(() => {
        if (opts?.failOpen) {
          this.onerror?.({});
          return;
        }
        this.onopen?.();
      });
    }

    send(data: string) {
      const parsed = JSON.parse(data);
      sent.push(parsed);
      if (parsed.setup) {
        queueMicrotask(() => {
          this.onmessage?.({ data: JSON.stringify({ setupComplete: {} }) });
        });
      } else if (parsed.clientContent) {
        queueMicrotask(() => {
          for (const c of chunks) {
            const b64 = btoa(String.fromCharCode(...c));
            const payload = JSON.stringify({
              serverContent: {
                modelTurn: {
                  parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: b64 } }],
                },
              },
            });
            this.onmessage?.({ data: opts?.useBlob ? new Blob([payload]) : payload });
          }
          this.onmessage?.({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
        });
      }
    }

    close() {
      this.readyState = 3;
    }
  }
  return { Ctor: FakeWS as unknown as WebSocketCtor, sent, urls };
}

describe("julia-token Cloudflare Worker client & PIN gate", () => {
  it("defaults to https://julia-token.kim-secretary.workers.dev and ignores URL PINs", () => {
    expect(resolveInitialWorkerUrl("")).toBe(DEFAULT_TOKEN_WORKER_URL);
    expect(resolveInitialWorkerUrl("?worker=https://custom.workers.dev/&pin=1234")).toBe("https://custom.workers.dev");
    expect(resolveInitialWorkerUrl("?worker=http://insecure.example.com")).toBe(DEFAULT_TOKEN_WORKER_URL);
  });

  it("pcm16BytesToWav prepends a valid 44-byte RIFF/WAVE header", () => {
    const pcm = new Uint8Array([1, 0, 2, 0, 3, 0, 4, 0]);
    const wav = pcm16BytesToWav(pcm, 24000);
    expect(wav.byteLength).toBe(52);
    expect(ascii(wav, 0, 4)).toBe("RIFF");
    expect(ascii(wav, 8, 12)).toBe("WAVE");
    expect(new DataView(wav.buffer).getUint32(24, true)).toBe(24000);
  });

  it("sends X-Julia-Pin in header only and parses ephemeral token response", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: init?.headers as Record<string, string> });
      return new Response(
        JSON.stringify({ token: "auth_tokens/ephem123", model: "gemini-4-live" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const out = await requestJuliaWorker({
      workerUrl: DEFAULT_TOKEN_WORKER_URL,
      pin: "4829",
      voiceName: "Kore",
      fetchImpl,
    });
    expect(seen[0].url).toBe(`${DEFAULT_TOKEN_WORKER_URL}/`);
    expect(seen[0].url).not.toContain("4829");
    expect(seen[0].headers["X-Julia-Pin"]).toBe("4829");
    expect(out.kind).toBe("token");
    if (out.kind === "token") {
      expect(out.token).toBe("auth_tokens/ephem123");
      expect(out.model).toBe("models/gemini-4-live");
      expect(out.wsUrl).toBe(buildConstrainedWsUrl("auth_tokens/ephem123", "v1alpha"));
    }
  });

  it("maps 500 secrets-not-set, 401 unauthorized, 429 quota, and empty PIN cleanly", async () => {
    await expect(
      requestJuliaWorker({ workerUrl: DEFAULT_TOKEN_WORKER_URL, pin: "   " }),
    ).rejects.toMatchObject({ code: "pin_required" });

    const mk = (status: number, body: unknown) =>
      (async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;

    await expect(
      requestJuliaWorker({ workerUrl: DEFAULT_TOKEN_WORKER_URL, pin: "1111", fetchImpl: mk(500, { error: "secrets not set" }) }),
    ).rejects.toMatchObject({ code: "secrets_not_set" } satisfies Partial<WorkerAudioError>);

    await expect(
      requestJuliaWorker({ workerUrl: DEFAULT_TOKEN_WORKER_URL, pin: "0000", fetchImpl: mk(401, { error: "bad pin" }) }),
    ).rejects.toMatchObject({ code: "unauthorized" });

    await expect(
      requestJuliaWorker({ workerUrl: DEFAULT_TOKEN_WORKER_URL, pin: "1111", fetchImpl: mk(429, { error: "rate limit", retryAfterSec: 45 }) }),
    ).rejects.toMatchObject({ code: "quota_exceeded", retryAfterSec: 45 });
  });

  it("probeTokenWorker checks OPTIONS when PIN empty and classifies worker states", async () => {
    const optOk = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    const p0 = await probeTokenWorker(DEFAULT_TOKEN_WORKER_URL, "", optOk);
    expect(p0.state).toBe("pin-required");

    const secMissing = (async () =>
      new Response(JSON.stringify({ error: "secrets not set" }), { status: 500, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    const p1 = await probeTokenWorker(DEFAULT_TOKEN_WORKER_URL, "1234", secMissing);
    expect(p1.state).toBe("secrets-missing");

    const tokOk = (async () =>
      new Response(JSON.stringify({ name: "auth_tokens/abc", model: "models/gemini-4-live" }), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    const p2 = await probeTokenWorker(DEFAULT_TOKEN_WORKER_URL, "1234", tokOk);
    expect(p2.state).toBe("ready");
  });

  it("synthesizeViaLiveWebSocket completes setup -> clientContent -> multi-chunk Blob PCM -> valid WAV", async () => {
    const c1 = new Uint8Array([10, 0, 20, 0]);
    const c2 = new Uint8Array([30, 0, 40, 0]);
    const { Ctor, sent, urls } = makeMockWsCtor([c1, c2], { useBlob: true });
    const res = await synthesizeViaLiveWebSocket({
      wsUrl: buildConstrainedWsUrl("auth_tokens/live1"),
      model: "models/gemini-4-live",
      text: "Ready, Sir.",
      voiceName: "Kore",
      WebSocketImpl: Ctor,
    });
    expect(urls[0]).toContain("BidiGenerateContentConstrained?access_token=auth_tokens%2Flive1");
    expect((sent[0] as { setup?: { generationConfig?: { responseModalities?: string[] } } }).setup?.generationConfig?.responseModalities).toEqual(["AUDIO"]);
    expect(ascii(res.wav, 0, 4)).toBe("RIFF");
    expect(ascii(res.wav, 8, 12)).toBe("WAVE");
    expect(res.wav.byteLength).toBe(44 + 8);
    expect(res.sampleRate).toBe(24000);
  });
});

describe("JuliaSynthesizer.speakViaTokenWorkerWithFailSafe", () => {
  const plan = buildSpeechPlan("Ready, Sir.", "composed");

  function setup() {
    const synth = new JuliaSynthesizer();
    const instant = vi.spyOn(synth, "speakInstant").mockResolvedValue(undefined);
    return { synth, instant };
  }

  it("happy path: mints token -> Live WS audio -> plays WAV, browser TTS untouched", async () => {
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
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:live-wav");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const { Ctor } = makeMockWsCtor([new Uint8Array([1, 0, 2, 0])]);
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ token: "auth_tokens/ok", model: "models/gemini-4-live" }), { status: 200, headers: { "Content-Type": "application/json" } }),
    ) as unknown as typeof fetch;

    const r = await synth.speakViaTokenWorkerWithFailSafe(plan, {
      workerUrl: DEFAULT_TOKEN_WORKER_URL,
      pin: "1234",
      fetchImpl,
      WebSocketImpl: Ctor,
    });
    expect(r).toEqual({ engineUsed: "gemini", fallbackTriggered: false });
    expect(instant).not.toHaveBeenCalled();
    expect(createUrl).toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("500 secrets not set -> automatic Browser TTS fail-safe", async () => {
    const { synth, instant } = setup();
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: "secrets not set" }), { status: 500, headers: { "Content-Type": "application/json" } }),
    ) as unknown as typeof fetch;

    const r = await synth.speakViaTokenWorkerWithFailSafe(plan, {
      workerUrl: DEFAULT_TOKEN_WORKER_URL,
      pin: "1234",
      fetchImpl,
    });
    expect(r).toMatchObject({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: "secrets_not_set" });
    expect(instant).toHaveBeenCalledTimes(1);
    expect(synth.getFailSafeCooldownSec()).toBe(0);
  });

  it("401 wrong PIN -> automatic Browser TTS fail-safe", async () => {
    const { synth, instant } = setup();
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: "invalid pin" }), { status: 401, headers: { "Content-Type": "application/json" } }),
    ) as unknown as typeof fetch;

    const r = await synth.speakViaTokenWorkerWithFailSafe(plan, {
      workerUrl: DEFAULT_TOKEN_WORKER_URL,
      pin: "0000",
      fetchImpl,
    });
    expect(r).toMatchObject({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: "unauthorized" });
    expect(instant).toHaveBeenCalledTimes(1);
  });

  it("429 quota_exceeded -> automatic Browser TTS fail-safe + cooldown circuit breaker", async () => {
    const { synth, instant } = setup();
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: "free-tier quota reached", retryAfterSec: 90 }), { status: 429, headers: { "Content-Type": "application/json" } }),
    ) as unknown as typeof fetch;

    const r1 = await synth.speakViaTokenWorkerWithFailSafe(plan, {
      workerUrl: DEFAULT_TOKEN_WORKER_URL,
      pin: "1234",
      fetchImpl,
    });
    expect(r1).toMatchObject({ engineUsed: "browser-fallback", fallbackCode: "quota_exceeded" });
    expect(synth.getFailSafeCooldownSec()).toBeGreaterThan(0);

    // Second call during cooldown skips network entirely
    const r2 = await synth.speakViaTokenWorkerWithFailSafe(plan, {
      workerUrl: DEFAULT_TOKEN_WORKER_URL,
      pin: "1234",
      fetchImpl,
    });
    expect(r2).toMatchObject({ engineUsed: "browser-fallback", fallbackCode: "cooldown_active" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(instant).toHaveBeenCalledTimes(2);
  });

  it("simulateFailure: quota_exceeded -> Browser TTS fail-safe without network call", async () => {
    const { synth, instant } = setup();
    const fetchImpl = vi.fn();
    const r = await synth.speakViaTokenWorkerWithFailSafe(plan, {
      workerUrl: DEFAULT_TOKEN_WORKER_URL,
      pin: "",
      simulateFailure: "quota_exceeded",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(r).toMatchObject({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: "quota_exceeded" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(instant).toHaveBeenCalledTimes(1);
  });
});
