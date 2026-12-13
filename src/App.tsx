import { useEffect, useMemo, useRef, useState } from "react";
import {
  EMOTION_IDS,
  EMOTIONS,
  GEMINI_VOICES,
  LATENCY_PROFILES,
  LATENCY_PROFILE_IDS,
  DEFAULT_LATENCY_PROFILE,
  JULIA_PERSONA,
  JULIA_SAMPLE_LINES,
  JuliaSynthesizer,
  VOICE_ENGINE_BENCHMARK,
  buildSpeechPlan,
  checkGeminiProxyHealth,
  type AntennaSignal,
  type EmotionId,
  type GeminiVoiceName,
  type LatencyProfileId,
  type MouthSignal,
  type SpeakResult,
} from "./engine";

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
  Kore: "Kore — firm / poised",
  Sulafat: "Sulafat — warm",
  Aoede: "Aoede — breezy",
  Leda: "Leda — bright",
};

type ProxyState = "unknown" | "ready" | "no-key" | "offline";
const PROXY_PILL: Record<ProxyState, string> = {
  unknown: "Not checked",
  ready: "Ready (key set)",
  "no-key": "Reachable (key missing)",
  offline: "Offline",
};

const LATENCY_LABELS: Record<LatencyProfileId, string> = {
  fast: "Fast · 120–200ms",
  medium: "Medium · 350–500ms · Pre-dip (Default)",
  delayed: "Delayed · 800–1200ms · Still → Slow Wag",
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
  // Proxy settings live in React memory only. The token is never written to localStorage.
  const [proxyUrl, setProxyUrl] = useState("http://127.0.0.1:8787");
  const [proxyToken, setProxyToken] = useState("");
  const [geminiVoice, setGeminiVoice] = useState<GeminiVoiceName>("Kore");
  const [proxyState, setProxyState] = useState<ProxyState>("unknown");
  const [failSafe, setFailSafe] = useState<SpeakResult | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);

  useEffect(() => {
    if (!failSafe) return;
    const t = setInterval(() => setCooldownSec(synth.getFailSafeCooldownSec()), 1000);
    return () => clearInterval(t);
  }, [failSafe, synth]);

  const speakFailSafe = async (simulateFailure?: "quota_exceeded") => {
    setBusy(true);
    const r = await synth.speakWithFailSafe(plan, {
      proxyUrl,
      proxyToken: proxyToken || undefined,
      voiceName: geminiVoice,
      simulateFailure,
      onStatus: setStatus,
    });
    setFailSafe(r.fallbackTriggered ? r : null);
    setCooldownSec(synth.getFailSafeCooldownSec());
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
          {JULIA_PERSONA.blend.secretaryJuliaPct}% Secretary Julia · {JULIA_PERSONA.blend.rosePct}% Rose · Single Cohesive Voice (Modes Later)
        </p>
      </header>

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
              <button className="btn small resample" onClick={() => setResampleKey((k) => k + 1)}>Re-sample (±20%)</button>
            </div>
            <span className="pill rules">never 0ms · ease-in · interruptible · ±20%</span>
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
          <small className="hint">Antenna: {plan.antennaSignal.mode} · Mouth: {plan.mouthSignal.shape}</small>
          <small className="hint">Latency: {plan.latencySignal.sampledDelayMs}ms ({LATENCY_PROFILES[latencyProfile].behavior})</small>
          <pre className="badge">{telemetryJson}</pre>
        </aside>
      </section>

      <section className="card proxy">
        <h2>Gemini Voice (Server Proxy)</h2>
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
        <p className="security">Free tier: ServiceChat free tier, no billing linked → Google returns 429 on cap, so no hidden cost. Default model gemini-3.8-flash-tts; proxy guard 3 RPM / 40 RPD.</p>
        <p className="security">The Gemini key lives server-side only (Miu's cloud or a local proxy), never in GitHub Pages, the repo, or this browser.</p>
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
