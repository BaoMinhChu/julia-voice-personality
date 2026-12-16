import { useEffect, useMemo, useRef, useState } from "react";
import {
  EMOTION_IDS,
  EGG_THEME_IDS,
  EGG_THEME_SWATCHES,
  EMOTIONS,
  GEMINI_VOICES,
  LATENCY_PROFILES,
  LATENCY_PROFILE_IDS,
  DEFAULT_LATENCY_PROFILE,
  JULIA_PERSONA,
  JULIA_SAMPLE_LINES,
  JuliaSynthesizer,
  SpeechActivityDetector,
  CORE_PERSONALITY_SCENARIOS,
  EXTRA_EMOTION_PROMPTS,
  VOICE_ENGINE_BENCHMARK,
  buildSpeechPlan,
  checkGeminiProxyHealth,
  computeInputBloom,
  probeTokenWorker,
  resolveInitialProxyUrl,
  resolveInitialWorkerUrl,
  respondAsJulia,
  type AntennaSignal,
  type EggRigPhase,
  type EggThemeId,
  type EmotionId,
  type GeminiVoiceName,
  type JuliaReply,
  type LatencyProfileId,
  type MouthSignal,
  type SpeakResult,
  type VadState,
  type VoiceLatencyMetrics,
} from "./engine";
import { AnimatedEggRig, type EggEngine } from "./components/AnimatedEggRig";
import { AstraVisualRig } from "./components/AstraVisualRig";

/** Minimal shape of the browser SpeechRecognition API (not in lib.dom). */
interface SpeechRecLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecCtor = new () => SpeechRecLike;
function getRecognitionCtor(): SpeechRecCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: SpeechRecCtor; webkitSpeechRecognition?: SpeechRecCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

type VoiceRoute = "gemini" | "instant";
const ENGINE_NOTE: Record<EggEngine, string> = {
  none: "waiting to speakâ€¦",
  gemini: "real Gemini audio",
  "fail-safe": "Browser TTS Fail-Safe (Gemini was unavailable)",
  instant: "Instant browser voice",
};
const DEMO_LATENCY_LABELS: Record<LatencyProfileId, string> = {
  fast: "Fast",
  medium: "Medium Pre-dip",
  delayed: "Delayed Slow Wag",
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn small"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      {done ? "Copied" : "Copy"}
    </button>
  );
}

/** Minimal SVG mouth driven by MouthSignal: curve (smile/frown), openness (lower lip), asymmetry (one corner lifts). */
function mouthPaths(m: MouthSignal) {
  const cx = 60, y0 = 108, half = 14 + Math.max(0, m.curve) * 4;
  const leftY = y0 + Math.min(m.asymmetry, 0) * 5;
  const rightY = y0 - Math.max(m.asymmetry, 0) * 5;
  const ctrlY = y0 + m.curve * 10;
  const lipY = ctrlY + m.openness * 18;
  const upper = `M${cx - half} ${leftY} Q${cx} ${ctrlY} ${cx + half} ${rightY}`;
  const lower = `${upper} Q${cx} ${lipY} ${cx - half} ${leftY} Z`;
  return { upper, lower };
}

function Egg({ antenna, mouth, delayMs, waitKey }: { antenna: AntennaSignal; mouth: MouthSignal; delayMs: number; waitKey: number }) {
  const { colorHex: color, tiltDeg: tilt, pulseHz, glowIntensity: glow } = antenna;
  const m = mouthPaths(mouth);
  return (
    <svg viewBox="0 0 120 150" className="egg" role="img" aria-label={`Julia egg, antenna ${antenna.mode}, mouth ${mouth.shape}`}>
      <g
        className="antenna"
        style={{ transform: `rotate(${tilt}deg)`, transitionTimingFunction: "ease-in", transformOrigin: "60px 40px", ["--pulse" as string]: `${1 / pulseHz}s` }}
      >
        <line x1="60" y1="40" x2="60" y2="14" stroke="#6b625a" strokeWidth="2" strokeLinecap="round" />
        <circle cx="60" cy="11" r="6" fill={color} className="tip" style={{ filter: `drop-shadow(0 0 ${4 + glow * 10}px ${color})` }} />
      </g>
      <rect key={waitKey} className="latency-bar" x="40" y="146" width="40" height="3" rx="1.5" style={{ ["--wait" as string]: `${delayMs}ms` }} />
      <path d="M60 36 C92 36 106 82 106 102 C106 128 86 146 60 146 C34 146 14 128 14 102 C14 82 28 36 60 36 Z" fill="#26221f" stroke="#3a3430" strokeWidth="2" />
      <ellipse cx="46" cy="76" rx="8" ry="14" fill="#fff" opacity="0.06" />
      <circle cx="46" cy="86" r="3" fill="#ece4db" />
      <circle cx="74" cy="86" r="3" fill="#ece4db" />
      <path className="mouth-open" d={m.lower} fill="#0c0a09" />
      <path className="mouth" d={m.upper} fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

const GEMINI_VOICE_LABELS: Record<GeminiVoiceName, string> = {
  Kore: "Kore â€” firm / poised",
  Sulafat: "Sulafat â€” warm",
  Aoede: "Aoede â€” breezy",
  Leda: "Leda â€” bright",
};

type VoiceBackend = "worker" | "proxy";
type WorkerState = "unknown" | "pin-required" | "ready" | "secrets-missing" | "bad-pin" | "quota" | "offline";
const WORKER_PILL: Record<WorkerState, string> = {
  unknown: "Not checked",
  "pin-required": "PIN required",
  ready: "Ready (PIN unlocked)",
  "secrets-missing": "Worker secrets not set",
  "bad-pin": "Invalid PIN",
  quota: "Quota limit (Fail-Safe)",
  offline: "Offline",
};
type ProxyState = "unknown" | "ready" | "no-key" | "offline";
const PROXY_PILL: Record<ProxyState, string> = {
  unknown: "Not checked",
  ready: "Ready (key set)",
  "no-key": "Reachable (key missing)",
  offline: "Offline",
};

const LATENCY_LABELS: Record<LatencyProfileId, string> = {
  fast: "Fast Â· 120â€“200ms",
  medium: "Medium Â· 350â€“500ms Â· Pre-dip (Default)",
  delayed: "Delayed Â· 800â€“1200ms Â· Still â†’ Slow Wag",
};

type Tab = "azure" | "gemini" | "telemetry";

export default function App() {
  const synth = useRef(new JuliaSynthesizer()).current;
  const [text, setText] = useState(JULIA_SAMPLE_LINES[0].text);
  const [override, setOverride] = useState<EmotionId | "auto">("auto");
  const [tab, setTab] = useState<Tab>("azure");
  const [status, setStatus] = useState("Ready. Instant mode needs no download.");
  const [kokoroReady, setKokoroReady] = useState(false);
  const [busy, setBusy] = useState(false);
  // Proxy settings live in React memory only. Tokens/keys are never read from URLs or written to localStorage.
  const initialProxy = useMemo(
    () =>
      resolveInitialProxyUrl(
        typeof window !== "undefined" ? window.location.search : "",
        (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_VOICE_PROXY_URL,
      ),
    [],
  );
  const [voiceBackend, setVoiceBackend] = useState<VoiceBackend>(initialProxy.autoCheck ? "proxy" : "worker");
  const [workerUrl, setWorkerUrl] = useState(() =>
    resolveInitialWorkerUrl(
      typeof window !== "undefined" ? window.location.search : "",
      (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_TOKEN_WORKER_URL,
    ),
  );
  // PIN lives strictly in React memory (never localStorage, never URL, never logs).
  const [juliaPin, setJuliaPin] = useState("");
  const [workerState, setWorkerState] = useState<WorkerState>("pin-required");
  const [proxyUrl, setProxyUrl] = useState(initialProxy.proxyUrl);
  const [proxyToken, setProxyToken] = useState("");
  const [geminiVoice, setGeminiVoice] = useState<GeminiVoiceName>("Kore");
  const [proxyState, setProxyState] = useState<ProxyState>("unknown");
  const [failSafe, setFailSafe] = useState<SpeakResult | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [wsWarm, setWsWarm] = useState(false);
  const [lastLatency, setLastLatency] = useState<VoiceLatencyMetrics | null>(null);

  // Auto-check cloud proxy health on load when ?proxy=https://... or VITE_VOICE_PROXY_URL is configured.
  useEffect(() => {
    if (!initialProxy.autoCheck) return;
    let cancelled = false;
    setStatus("Checking configured cloud proxyâ€¦");
    checkGeminiProxyHealth(initialProxy.proxyUrl)
      .then((h) => {
        if (cancelled) return;
        setProxyState(h.keyConfigured ? "ready" : "no-key");
        setStatus(
          h.keyConfigured
            ? "Cloud proxy ready (Gemini primary Â· Browser TTS fail-safe armed)."
            : "Cloud proxy reachable, but GEMINI_API_KEY is not set on the server (Browser TTS fail-safe armed).",
        );
      })
      .catch(() => {
        if (cancelled) return;
        setProxyState("offline");
        setStatus("Cloud proxy offline â€” Browser TTS fail-safe stays armed.");
      });
    return () => {
      cancelled = true;
    };
  }, [initialProxy]);

  useEffect(() => {
    if (!failSafe) return;
    const t = setInterval(() => setCooldownSec(synth.getFailSafeCooldownSec()), 1000);
    return () => clearInterval(t);
  }, [failSafe, synth]);

  const speakFailSafe = async (simulateFailure?: "quota_exceeded") => {
    const inputStartedAtMs = performance.now();
    synth.unlockAudio();
    setBusy(true);
    const r =
      voiceBackend === "worker"
        ? await synth.speakViaTokenWorkerWithFailSafe(plan, {
            workerUrl,
            pin: juliaPin,
            voiceName: geminiVoice,
            inputStartedAtMs,
            simulateFailure,
            onStatus: setStatus,
            onFirstAudio: (m) => setLastLatency(m),
            onFallbackStart: (code, reason) => {
              setFailSafe({ engineUsed: "browser-fallback", fallbackTriggered: true, fallbackCode: code, fallbackReason: reason });
              setCooldownSec(synth.getFailSafeCooldownSec());
            },
          })
        : await synth.speakWithFailSafe(plan, {
            proxyUrl,
            proxyToken: proxyToken || undefined,
            voiceName: geminiVoice,
            simulateFailure,
            onStatus: setStatus,
          });
    setFailSafe(r.fallbackTriggered ? r : null);
    setCooldownSec(synth.getFailSafeCooldownSec());
    if (r.latency) setLastLatency(r.latency);
    setWsWarm(synth.isLiveSessionWarm(workerUrl, geminiVoice));
    setBusy(false);
  };

  const [latencyProfile, setLatencyProfile] = useState<LatencyProfileId>(DEFAULT_LATENCY_PROFILE);
  const [resampleKey, setResampleKey] = useState(0);
  const plan = useMemo(
    () => buildSpeechPlan(text, override === "auto" ? undefined : override, { latencyProfile }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [text, override, latencyProfile, resampleKey],
  );

  // The antenna lags the emotion by the sampled delay; a new pick clears the pending timer (interruptible).
  const [antennaEmotion, setAntennaEmotion] = useState<EmotionId>(plan.emotion);
  const delayRef = useRef(plan.latencySignal.sampledDelayMs);
  delayRef.current = plan.latencySignal.sampledDelayMs;
  useEffect(() => {
    const t = setTimeout(() => setAntennaEmotion(plan.emotion), delayRef.current);
    return () => clearTimeout(t);
  }, [plan.emotion, latencyProfile, resampleKey]);

  // ---- Live Demo & Personality Test ----
  const [demoText, setDemoText] = useState("");
  const [demoEmotion, setDemoEmotion] = useState<EmotionId>("composed");
  const [demoPhase, setDemoPhase] = useState<EggRigPhase>("idle");
  const [demoPhaseMs, setDemoPhaseMs] = useState<number | undefined>(undefined);
  const [speechLevel, setSpeechLevel] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [demoReply, setDemoReply] = useState<{ reply: JuliaReply; engine: EggEngine } | null>(null);
  const [routeChoice, setRouteChoice] = useState<VoiceRoute | null>(null);
  const geminiReady = voiceBackend === "worker" ? workerState === "ready" : proxyState === "ready";
  const route: VoiceRoute = routeChoice ?? (geminiReady ? "gemini" : "instant");
  const [listening, setListening] = useState(false);
  const runRef = useRef(0);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const micCleanup = useRef<(() => void) | null>(null);
  const recRef = useRef<SpeechRecLike | null>(null);
  const micSupported = useMemo(() => getRecognitionCtor() !== null, []);
  const [rigStyle, setRigStyle] = useState<"astra" | "classic">("astra");
  const [eggTheme, setEggTheme] = useState<EggThemeId>("rose-noir");
  const [inputBloom, setInputBloom] = useState(0);
  const [vadEnabled, setVadEnabled] = useState(false);
  const [vadState, setVadState] = useState<VadState>("silence");
  const [bargeInCount, setBargeInCount] = useState(0);
  const vadCleanup = useRef<(() => void) | null>(null);
  const demoPhaseRef = useRef<EggRigPhase>(demoPhase);
  demoPhaseRef.current = demoPhase;

  const stopVad = () => {
    vadCleanup.current?.();
    vadCleanup.current = null;
    setVadEnabled(false);
    setVadState("silence");
  };

  // Smoothly relax keystroke bloom back toward 0 when user pauses typing
  useEffect(() => {
    if (Math.abs(inputBloom) < 0.02) return;
    const t = setTimeout(() => setInputBloom((b) => (Math.abs(b) < 0.06 ? 0 : b * 0.65)), 240);
    return () => clearTimeout(t);
  }, [inputBloom]);

  const endMic = () => {
    recRef.current?.abort();
    recRef.current = null;
    micCleanup.current?.();
    micCleanup.current = null;
    setMicLevel(0);
    setListening(false);
  };

  useEffect(
    () => () => {
      runRef.current++;
      synth.stop();
      synth.closeLiveSession();
      if (settleTimer.current) clearTimeout(settleTimer.current);
      recRef.current?.abort();
      micCleanup.current?.();
      vadCleanup.current?.();
    },
    [synth],
  );

  const runDemo = async (input: string) => {
    const clean = input.trim();
    if (!clean) return;
    const inputStartedAtMs = performance.now();
    synth.unlockAudio(); // unlock AudioContext synchronously inside submit/click gesture
    const run = ++runRef.current; // a newer line interrupts everything older
    const live = () => run === runRef.current;
    if (settleTimer.current) clearTimeout(settleTimer.current);
    endMic();
    synth.stop();

    const reply = respondAsJulia(clean);
    const speechPlan = buildSpeechPlan(reply.replyText, reply.emotion, { latencyProfile });
    const delay = speechPlan.latencySignal.sampledDelayMs;
    const chosen = route;
    let engine: EggEngine = chosen === "gemini" ? "gemini" : "instant";

    setDemoText("");
    setDemoEmotion(reply.emotion);
    setSpeechLevel(0);
    setDemoReply({ reply, engine: "none" });
    setDemoPhaseMs(delay);
    setDemoPhase(latencyProfile === "medium" ? "pre-dip" : "latency-hold");

    const reactive = {
      onAudioLevel: (l: number) => {
        if (live()) setSpeechLevel(l);
      },
      onSpeakingChange: (s: boolean) => {
        if (live() && !s) setSpeechLevel(0);
      },
    };

    if (chosen === "gemini") {
      // Overlap Egg pre-dip with Gemini Live network/streaming (0ms artificial serial sleep before send).
      const r =
        voiceBackend === "worker"
          ? await synth.speakViaTokenWorkerWithFailSafe(speechPlan, {
              workerUrl,
              pin: juliaPin,
              voiceName: geminiVoice,
              inputStartedAtMs,
              onStatus: setStatus,
              onFirstAudio: (m) => {
                if (!live()) return;
                setDemoPhaseMs(undefined);
                setDemoPhase("speaking");
                setDemoReply({ reply, engine: "gemini" });
                setLastLatency(m);
              },
              onFallbackStart: () => {
                if (!live()) return;
                setDemoPhaseMs(undefined);
                setDemoPhase("speaking");
                setDemoReply({ reply, engine: "fail-safe" });
              },
              ...reactive,
            })
          : await (async () => {
              const res = await synth.speakWithFailSafe(speechPlan, {
                proxyUrl,
                proxyToken: proxyToken || undefined,
                voiceName: geminiVoice,
                onStatus: setStatus,
                ...reactive,
              });
              if (live()) {
                setDemoPhaseMs(undefined);
                setDemoPhase("speaking");
              }
              return res;
            })();
      if (!live()) return;
      setFailSafe(r.fallbackTriggered ? r : null);
      setCooldownSec(synth.getFailSafeCooldownSec());
      if (r.latency) setLastLatency(r.latency);
      setWsWarm(synth.isLiveSessionWarm(workerUrl, geminiVoice));
      engine = r.engineUsed === "gemini" ? "gemini" : "fail-safe";
    } else {
      await sleep(delay);
      if (!live()) return;
      setDemoPhaseMs(undefined);
      setDemoPhase("speaking");
      setDemoReply({ reply, engine });
      await synth.speakInstant(speechPlan, setStatus, reactive);
    }
    if (!live()) return;

    setDemoReply({ reply, engine });
    setSpeechLevel(0);
    setDemoPhaseMs(500);
    setDemoPhase("settling");
    settleTimer.current = setTimeout(() => {
      if (live()) {
        setDemoPhaseMs(undefined);
        setDemoPhase("idle");
      }
    }, 500);
  };

  const stopDemo = () => {
    runRef.current++;
    if (settleTimer.current) clearTimeout(settleTimer.current);
    endMic();
    synth.stop();
    setSpeechLevel(0);
    setDemoPhaseMs(undefined);
    setDemoPhase("idle");
  };

  const toggleMic = async () => {
    const Rec = getRecognitionCtor();
    if (!Rec) {
      setStatus("Mic unavailable: this browser has no speech recognition. Type instead.");
      return;
    }
    if (listening) {
      endMic();
      setDemoPhase("idle");
      return;
    }
    runRef.current++;
    if (settleTimer.current) clearTimeout(settleTimer.current);
    synth.stop();
    setSpeechLevel(0);
    setDemoPhaseMs(undefined);
    setDemoPhase("listening");
    setListening(true);

    // Local-only level meter: the mic stream feeds an AnalyserNode and is never recorded or uploaded.
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      let smooth = 0;
      const tick = () => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const x = (buf[i] - 128) / 128;
          sum += x * x;
        }
        smooth += (Math.min(1, Math.sqrt(sum / buf.length) * 4) - smooth) * 0.5;
        setMicLevel(smooth);
        raf = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      setStatus("Mic level meter unavailable (permission or device); speech recognition may still work.");
    }
    micCleanup.current = () => {
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => {});
    };

    const rec = new Rec();
    recRef.current = rec;
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      const heard = e.results[0]?.[0]?.transcript?.trim();
      recRef.current = null;
      if (heard) void runDemo(heard);
      else {
        endMic();
        setDemoPhase("idle");
      }
    };
    const finish = () => {
      if (recRef.current === rec) {
        endMic();
        setDemoPhase("idle");
      }
    };
    rec.onerror = finish;
    rec.onend = finish;
    try {
      rec.start();
    } catch {
      finish();
    }
  };

  const toggleBargeIn = async () => {
    if (vadEnabled) {
      stopVad();
      setStatus("Hands-free local VAD barge-in off.");
      return;
    }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setStatus("Local VAD unavailable: browser does not expose microphone mediaDevices.");
      return;
    }
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) throw new Error("AudioContext unavailable");
      ctx = new Ctx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const detector = new SpeechActivityDetector();
      setVadEnabled(true);
      setVadState("calibrating");
      setStatus("Local VAD Barge-In ON (100% in-browser, zero cloud audio upload).");

      const tick = () => {
        analyser.getFloatTimeDomainData(buf);
        const res = detector.processFrame(buf, demoPhaseRef.current === "speaking");
        setVadState(res.state);
        if (res.bargeInTriggered) {
          setBargeInCount(res.bargeInCount);
          runRef.current++;
          if (settleTimer.current) clearTimeout(settleTimer.current);
          synth.stop();
          setSpeechLevel(0);
          setDemoPhaseMs(undefined);
          setDemoPhase("listening");
          setStatus(`Barge-in #${res.bargeInCount}: local VAD interrupted Julia immediately.`);
        }
        raf = requestAnimationFrame(tick);
      };
      tick();
      vadCleanup.current = () => {
        cancelAnimationFrame(raf);
        stream?.getTracks().forEach((t) => t.stop());
        void ctx?.close().catch(() => {});
      };
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => {});
      setVadEnabled(false);
      setStatus("Local VAD mic permission unavailable — barge-in stays off.");
    }
  };

  const eggVoiceLevel = demoPhase === "listening" ? micLevel : speechLevel;
  const demoEngine: EggEngine = demoReply?.engine ?? "none";

  const telemetryJson = JSON.stringify(
    { blend: plan.blend, antenna: plan.expressionSignal.antenna, mouth: plan.expressionSignal.mouth, latency: plan.expressionSignal.latency },
    null,
    2,
  );
  const payload = tab === "azure" ? plan.azureSsml : tab === "gemini" ? plan.geminiDirective : telemetryJson;

  return (
    <main className="wrap">
      <header>
        <h1>Julia <span>Voice &amp; Personality</span></h1>
        <p>Poised, warm, sharp. Zero spend, cloud-first, never a generic assistant.</p>
        <p className="persona-badge" title={JULIA_PERSONA.blend.summary}>
          {JULIA_PERSONA.blend.secretaryJuliaPct}% Secretary Julia Â· {JULIA_PERSONA.blend.rosePct}% Rose Â· Single Cohesive Voice (Modes Later)
        </p>
        <p className="persona-badge boundary-badge" title={JULIA_PERSONA.roseBoundaries.summary}>
          {JULIA_PERSONA.roseBoundaries.rating} Rose Boundary Â· Playful &amp; Controlled Sass Â· Zero Innuendo Â· Egg = Julia&apos;s Chosen Form (Not Sir&apos;s Design)
        </p>
      </header>

      <section className="card hero" aria-labelledby="demo-title">
        <div className="hero-left">
          <h2 id="demo-title">Live Demo &amp; Personality Test</h2>
          <form
            className="say-form"
            onSubmit={(e) => {
              e.preventDefault();
              void runDemo(demoText);
            }}
          >
            <input
              type="text"
              value={demoText}
              onChange={(e) => { const next = e.target.value; setInputBloom((b) => computeInputBloom(demoText.length, next.length, b)); setDemoText(next); }}
              placeholder="Say something to the egg"
              aria-label="Say something to the egg"
              autoComplete="off"
              spellCheck={false}
            />
            <button type="submit" className="btn primary" disabled={!demoText.trim()}>
              Talk to Julia
            </button>
            <button
              type="button"
              className={`btn mic ${listening ? "on" : ""} ${micSupported ? "" : "unsupported"}`}
              aria-pressed={listening}
              aria-disabled={!micSupported}
              title={micSupported ? "Speak instead of typing (browser speech recognition; this page uploads no audio)" : "Mic unavailable in this browser"}
              onClick={() => void toggleMic()}
            >
              {micSupported ? (listening ? "Listeningâ€¦ (stop)" : "Mic (Talk)") : "Mic unavailable"}
            </button>
            <button type="button" className="btn ghost" onClick={stopDemo}>
              Stop
            </button>
            <button
              type="button"
              className={`btn ${vadEnabled ? "primary" : ""}`}
              data-testid="barge-in-toggle"
              aria-pressed={vadEnabled}
              title="100% local in-browser VAD: speak over Julia to interrupt immediately (zero cloud upload)"
              onClick={() => void toggleBargeIn()}
            >
              {vadEnabled ? `VAD Barge-In: ${vadState}` : "Local VAD Barge-In"}
            </button>
          </form>

          <span className="latency-title">Personality Test: 4 Scenarios</span>
          <div className="chips" role="group" aria-label="Personality Test 4 Scenarios" data-testid="personality-scenarios">
            {CORE_PERSONALITY_SCENARIOS.map((p) => (
              <button
                key={p.id}
                type="button"
                className="chip prompt on"
                data-testid={`scenario-chip-${p.id}`}
                title={p.userText}
                onClick={() => void runDemo(p.userText)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <span className="latency-title">More emotion prompts</span>
          <div className="chips" role="group" aria-label="Personality Test prompts">
            {EXTRA_EMOTION_PROMPTS.map((p) => (
              <button key={p.id} type="button" className="chip prompt" title={p.userText} onClick={() => void runDemo(p.userText)}>
                {p.label}
              </button>
            ))}
          </div>

          <div className="demo-controls">
            <div role="group" aria-label="Voice route">
              <span className="latency-title">Voice route</span>
              <div className="chips">
                <button type="button" className={`chip ${route === "gemini" ? "on" : ""}`} aria-pressed={route === "gemini"} onClick={() => setRouteChoice("gemini")}>
                  Gemini Proxy + Auto Fail-Safe
                </button>
                <button type="button" className={`chip ${route === "instant" ? "on" : ""}`} aria-pressed={route === "instant"} onClick={() => setRouteChoice("instant")}>
                  Instant Browser Voice
                </button>
              </div>
            </div>
            <div role="group" aria-label="Latency profile">
              <span className="latency-title">Antenna latency</span>
              <div className="chips">
                {LATENCY_PROFILE_IDS.map((id) => (
                  <button key={id} type="button" className={`chip ${latencyProfile === id ? "on" : ""}`} aria-pressed={latencyProfile === id} onClick={() => setLatencyProfile(id)}>
                    {DEMO_LATENCY_LABELS[id]}
                  </button>
                ))}
              </div>
            </div>
            <div role="group" aria-label="Egg Mood Palette">
              <span className="latency-title">Egg palette (Type Garden)</span>
              <div className="chips" data-testid="egg-theme-swatches">
                {EGG_THEME_IDS.map((tid) => (
                  <button
                    key={tid}
                    type="button"
                    className={`chip ${eggTheme === tid ? "on" : ""}`}
                    data-testid={`theme-swatch-${tid}`}
                    aria-pressed={eggTheme === tid}
                    onClick={() => setEggTheme(tid)}
                  >
                    {EGG_THEME_SWATCHES[tid].label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {vadEnabled && (
            <p className="meta" data-testid="vad-status">
              Local VAD: <b>{vadState}</b> · barge-ins: {bargeInCount} · 100% in-browser (zero audio upload)
            </p>
          )}

          <div className="bubble" aria-live="polite" data-testid="julia-reply">
            {demoReply ? (
              <>
                <p className="you">You: {demoReply.reply.userText}</p>
                <p className="julia"><b>Julia:</b> {demoReply.reply.replyText}</p>
                <p className="meta">
                  Emotion: <b>{demoReply.reply.emotion}</b> Â· cue â€œ{demoReply.reply.matchedCue}â€ Â· {demoReply.reply.personalityNote}
                </p>
                <p className="meta">Voice: {ENGINE_NOTE[demoReply.engine]}</p>
                {lastLatency && (
                  <p className="meta" data-testid="latency-metrics">
                    Latency: <b>{lastLatency.ttfaMs}ms TTFA</b> ·{" "}
                    {lastLatency.sessionReused
                      ? "warm WS (0ms handshake)"
                      : `cold (${lastLatency.tokenMintMs}ms token + ${lastLatency.wsConnectMs}ms WS)`}{" "}
                    · {lastLatency.playbackMode}
                    {lastLatency.streamingSavedMs > 0 ? ` · saved ${lastLatency.streamingSavedMs}ms vs buffered` : ""}
                  </p>
                )}
              </>
            ) : (
              <p className="meta">Type a line or tap a Personality Test chip. Julia answers in her own voice, and the egg reacts live.</p>
            )}
          </div>
        </div>
        <div className="hero-right">
          <div className="chips rig-switch" role="group" aria-label="Visual Rig Prototype" data-testid="rig-switcher">
            <button
              type="button"
              className={`chip ${rigStyle === "astra" ? "on" : ""}`}
              data-testid="rig-tab-astra"
              aria-pressed={rigStyle === "astra"}
              onClick={() => setRigStyle("astra")}
            >
              Astra (Premium Tech)
            </button>
            <button
              type="button"
              className={`chip ${rigStyle === "classic" ? "on" : ""}`}
              data-testid="rig-tab-classic"
              aria-pressed={rigStyle === "classic"}
              onClick={() => setRigStyle("classic")}
            >
              Classic Egg
            </button>
          </div>
          {rigStyle === "astra" ? (
            <AstraVisualRig
              emotion={demoEmotion}
              phase={demoPhase}
              voiceLevel={eggVoiceLevel}
              engine={demoEngine}
              inputBloom={inputBloom}
            />
          ) : (
            <AnimatedEggRig
              emotion={demoEmotion}
              antenna={EMOTIONS[demoEmotion].antennaSignal}
              mouth={EMOTIONS[demoEmotion].mouthSignal}
              latencyProfile={latencyProfile}
              phase={demoPhase}
              voiceLevel={eggVoiceLevel}
              phaseDurationMs={demoPhaseMs}
              engine={demoEngine}
              theme={eggTheme}
              inputBloom={inputBloom}
            />
          )}
        </div>
      </section>

      <section className="card tester">
        <div className="col">
          <h2>Live Voice &amp; Personality Tester</h2>
          <div className="chips">
            {JULIA_SAMPLE_LINES.map((s) => (
              <button key={s.emotion} className={`chip ${text === s.text ? "on" : ""}`} onClick={() => setText(s.text)}>
                {s.emotion}
              </button>
            ))}
          </div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} aria-label="Utterance" />
          <label className="row">
            Emotion
            <select value={override} onChange={(e) => setOverride(e.target.value as EmotionId | "auto")}>
              <option value="auto">Auto-detect ({plan.emotion}{plan.matchedSignals.length ? `: ${plan.matchedSignals.join(", ")}` : ""})</option>
              {EMOTION_IDS.map((id) => (
                <option key={id} value={id}>{EMOTIONS[id].label}</option>
              ))}
            </select>
          </label>
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={async () => { setBusy(true); await synth.speakInstant(plan, setStatus); setBusy(false); }}>
              Speak (Instant)
            </button>
            <button
              className="btn"
              onClick={async () => {
                if (!synth.kokoroReady) setKokoroReady(await synth.loadKokoro(setStatus));
                else await synth.speakKokoro(plan, setStatus);
              }}
            >
              {kokoroReady ? "Speak (Kokoro)" : "Load Kokoro-82M Neural (Free In-Browser)"}
            </button>
            {kokoroReady && (
              <button className="btn" onClick={async () => { await synth.speakKokoro(plan, setStatus); }}>Speak again</button>
            )}
            <button className="btn ghost" onClick={() => { synth.stop(); setBusy(false); setStatus("Stopped."); }}>Stop</button>
          </div>
          <div className="latency" role="group" aria-label="Antenna Latency Profile">
            <span className="latency-title">Antenna Latency Profile</span>
            <div className="chips">
              {LATENCY_PROFILE_IDS.map((id) => (
                <button key={id} className={`chip ${latencyProfile === id ? "on" : ""}`} aria-pressed={latencyProfile === id} onClick={() => setLatencyProfile(id)}>
                  {LATENCY_LABELS[id]}
                </button>
              ))}
              <button className="btn small resample" onClick={() => setResampleKey((k) => k + 1)}>Re-sample (Â±20%)</button>
            </div>
            <span className="pill rules">never 0ms Â· ease-in Â· interruptible Â· Â±20%</span>
          </div>
          <p className="status" aria-live="polite">{status}</p>

          <div className="score">
            <div className="meter"><i style={{ width: `${plan.audit.score}%` }} className={plan.audit.verdict} /></div>
            <strong>Anti-Siri Naturalness: {plan.audit.score}/100</strong> <em>{plan.audit.verdict}</em>
          </div>
          {plan.audit.issues.length > 0 && <ul className="issues">{plan.audit.issues.map((i) => <li key={i}>{i}</li>)}</ul>}
          <div className="beats">
            {plan.beats.map((b, i) => <span key={i} className="beat">{b}</span>)}
          </div>
        </div>
        <aside className="egg-card">
          <Egg
            antenna={EMOTIONS[antennaEmotion].antennaSignal}
            mouth={plan.expressionSignal.mouth}
            delayMs={plan.latencySignal.sampledDelayMs}
            waitKey={resampleKey * 1000 + EMOTION_IDS.indexOf(plan.emotion) * 10 + LATENCY_PROFILE_IDS.indexOf(latencyProfile)}
          />
          <b>{plan.profile.label}</b>
          <small>{plan.profile.summary}</small>
          <small className="hint">Antenna: {plan.antennaSignal.mode} Â· Mouth: {plan.mouthSignal.shape}</small>
          <small className="hint">Latency: {plan.latencySignal.sampledDelayMs}ms ({LATENCY_PROFILES[latencyProfile].behavior})</small>
          <pre className="badge">{telemetryJson}</pre>
        </aside>
      </section>

      <section className="card proxy">
        <h2>Gemini Voice (PIN-Gated Cloudflare Worker · Free Plan)</h2>
        <div className="chips" role="group" aria-label="Gemini Voice Backend">
          <button
            type="button"
            className={`chip ${voiceBackend === "worker" ? "on" : ""}`}
            aria-pressed={voiceBackend === "worker"}
            onClick={() => setVoiceBackend("worker")}
          >
            Cloudflare Worker (julia-token · PIN Gate)
          </button>
          <button
            type="button"
            className={`chip ${voiceBackend === "proxy" ? "on" : ""}`}
            aria-pressed={voiceBackend === "proxy"}
            onClick={() => setVoiceBackend("proxy")}
          >
            Server Proxy (voice-proxy.mjs)
          </button>
        </div>

        {voiceBackend === "worker" ? (
          <>
            <div className="grid2">
              <label className="field">
                Token Worker URL
                <input
                  type="url"
                  value={workerUrl}
                  onChange={(e) => { setWorkerUrl(e.target.value); setWorkerState("unknown"); synth.closeLiveSession(); setWsWarm(false); }}
                  spellCheck={false}
                />
              </label>
              <label className="field">
                Julia PIN (memory only)
                <input
                  type="password"
                  inputMode="numeric"
                  value={juliaPin}
                  onChange={(e) => {
                    setJuliaPin(e.target.value);
                    setWorkerState(e.target.value.trim() ? "unknown" : "pin-required");
                    synth.closeLiveSession();
                    setWsWarm(false);
                  }}
                  placeholder="Enter PIN to unlock"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="field">
                Gemini Voice
                <select value={geminiVoice} onChange={(e) => { setGeminiVoice(e.target.value as GeminiVoiceName); synth.closeLiveSession(); setWsWarm(false); }}>
                  {GEMINI_VOICES.map((v) => <option key={v} value={v}>{GEMINI_VOICE_LABELS[v]}</option>)}
                </select>
              </label>
            </div>
            <div className="row">
              <button
                className="btn"
                onClick={async () => {
                  synth.unlockAudio();
                  setStatus(juliaPin.trim() ? "Checking PIN with julia-token worker…" : "Checking julia-token worker reachability…");
                  const res = await probeTokenWorker(workerUrl, juliaPin);
                  setWorkerState(res.state);
                  setStatus(res.message);
                  if (res.state === "ready" && res.tokenResult) {
                    const warmed = await synth.warmLiveSession({
                      workerUrl,
                      tokenResult: res.tokenResult,
                      voiceName: geminiVoice,
                      onStatus: setStatus,
                    });
                    setWsWarm(warmed);
                  } else {
                    synth.closeLiveSession();
                    setWsWarm(false);
                  }
                }}
              >
                {juliaPin.trim() ? "Unlock & Verify PIN" : "Check Worker"}
              </button>
              <span className={`pill ${workerState === "ready" ? "ready" : workerState === "offline" || workerState === "bad-pin" ? "offline" : "no-key"}`} aria-live="polite">
                {WORKER_PILL[workerState]}
              </span>
              {wsWarm && (
                <span className="pill ready" data-testid="ws-warm-pill">
                  Live WS Warm (0ms handshake)
                </span>
              )}
              <button className="btn primary" disabled={busy} onClick={() => void speakFailSafe()}>
                Speak (Gemini Worker + Auto Fail-Safe)
              </button>
              <button className="btn" disabled={busy} onClick={() => void speakFailSafe("quota_exceeded")}>
                Test Fail-Safe (Simulate Limit)
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="grid2">
              <label className="field">
                Proxy URL
                <input type="url" value={proxyUrl} onChange={(e) => { setProxyUrl(e.target.value); setProxyState("unknown"); }} spellCheck={false} />
              </label>
              <label className="field">
                Proxy Token (optional)
                <input type="password" value={proxyToken} onChange={(e) => setProxyToken(e.target.value)} autoComplete="off" spellCheck={false} />
              </label>
              <label className="field">
                Gemini Voice
                <select value={geminiVoice} onChange={(e) => setGeminiVoice(e.target.value as GeminiVoiceName)}>
                  {GEMINI_VOICES.map((v) => <option key={v} value={v}>{GEMINI_VOICE_LABELS[v]}</option>)}
                </select>
              </label>
            </div>
            <div className="row">
              <button
                className="btn"
                onClick={async () => {
                  setStatus("Checking proxy…");
                  try {
                    const h = await checkGeminiProxyHealth(proxyUrl);
                    setProxyState(h.keyConfigured ? "ready" : "no-key");
                    setStatus(h.keyConfigured ? "Proxy ready." : "Proxy reachable, but GEMINI_API_KEY is not set on the server.");
                  } catch {
                    setProxyState("offline");
                    setStatus("Proxy offline or blocked (check URL, CORS allowlist, and that the proxy is running).");
                  }
                }}
              >
                Check Proxy
              </button>
              <span className={`pill ${proxyState}`} aria-live="polite">{PROXY_PILL[proxyState]}</span>
              <button
                className="btn primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await synth.speakViaGeminiProxy(plan, { proxyUrl, proxyToken: proxyToken || undefined, voiceName: geminiVoice }, setStatus);
                  setBusy(false);
                }}
              >
                Speak (Gemini Proxy)
              </button>
              <button className="btn primary" disabled={busy} onClick={() => void speakFailSafe()}>
                Speak (Gemini + Auto Fail-Safe)
              </button>
              <button className="btn" disabled={busy} onClick={() => void speakFailSafe("quota_exceeded")}>
                Test Fail-Safe (Simulate Limit)
              </button>
            </div>
          </>
        )}

        <div className={`failsafe ${failSafe ? "tripped" : "armed"}`} role="status" aria-live="polite">
          {failSafe ? (
            <>
              <span>
                <b>Fail-Safe Active → Browser TTS</b> ({failSafe.fallbackReason ?? failSafe.fallbackCode}
                {cooldownSec > 0 ? ` · Gemini retry in ${cooldownSec}s` : ""})
              </span>
              <button
                className="btn small"
                onClick={() => { synth.resetFailSafeCooldown(); setCooldownSec(0); setFailSafe(null); setStatus("Fail-safe cooldown reset. Gemini will be tried again."); }}
              >
                Reset Cooldown
              </button>
            </>
          ) : (
            <span><b>Gemini Primary · Browser TTS Fail-Safe Armed</b></span>
          )}
        </div>
        <p className="security">Free tier only: existing ServiceChat free-tier key, no billing linked, no Gemini credits claimed. Cloudflare Workers free plan; Browser TTS fail-safe stays armed on any PIN, secret, quota, or network failure.</p>
        <p className="security">The Gemini key lives only in Cloudflare Worker secrets (never in GitHub Pages, the repo, URLs, or this browser). Your PIN stays in React memory only (sent via X-Julia-Pin header).</p>
      </section>

      <section className="card">
        <h2>Multi-Backend Cloud Payload Inspector</h2>
        <div className="tabs" role="tablist">
          {([["azure", "Azure SSML"], ["gemini", "Gemini Directive"], ["telemetry", "Telemetry JSON"]] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? "on" : ""}`} onClick={() => setTab(k)}>{l}</button>
          ))}
          <Copy text={payload} />
        </div>
        <pre className="payload">{payload}</pre>
      </section>

      <section className="card">
        <h2>Free / Cloud-First Emotional TTS Comparison</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Engine</th><th>$0 tier</th><th>Emotional expressiveness</th><th>Latency / infra</th><th>Role for Julia</th></tr>
            </thead>
            <tbody>
              {VOICE_ENGINE_BENCHMARK.map((e) => (
                <tr key={e.id}>
                  <td>{e.name}</td><td>{e.freeTier}</td><td>{e.expressiveness}</td><td>{e.infra}</td><td>{e.juliaRole}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
