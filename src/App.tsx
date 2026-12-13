import { useMemo, useRef, useState } from "react";
import {
  EMOTION_IDS,
  EMOTIONS,
  JULIA_SAMPLE_LINES,
  JuliaSynthesizer,
  VOICE_ENGINE_BENCHMARK,
  buildSpeechPlan,
  type EmotionId,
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

function Egg({ color, tilt, pulseHz, glow }: { color: string; tilt: number; pulseHz: number; glow: number }) {
  return (
    <svg viewBox="0 0 120 150" className="egg" role="img" aria-label="Julia egg with antenna">
      <g
        className="antenna"
        style={{ transform: `rotate(${tilt}deg)`, transformOrigin: "60px 40px", ["--pulse" as string]: `${1 / pulseHz}s` }}
      >
        <line x1="60" y1="40" x2="60" y2="14" stroke="#6b625a" strokeWidth="2" strokeLinecap="round" />
        <circle cx="60" cy="11" r="6" fill={color} className="tip" style={{ filter: `drop-shadow(0 0 ${4 + glow * 10}px ${color})` }} />
      </g>
      <path d="M60 36 C92 36 106 82 106 102 C106 128 86 146 60 146 C34 146 14 128 14 102 C14 82 28 36 60 36 Z" fill="#26221f" stroke="#3a3430" strokeWidth="2" />
      <ellipse cx="46" cy="76" rx="8" ry="14" fill="#fff" opacity="0.06" />
    </svg>
  );
}

type Tab = "azure" | "gemini" | "antenna";

export default function App() {
  const synth = useRef(new JuliaSynthesizer()).current;
  const [text, setText] = useState(JULIA_SAMPLE_LINES[0].text);
  const [override, setOverride] = useState<EmotionId | "auto">("auto");
  const [tab, setTab] = useState<Tab>("azure");
  const [status, setStatus] = useState("Ready. Instant mode needs no download.");
  const [kokoroReady, setKokoroReady] = useState(false);
  const [busy, setBusy] = useState(false);

  const plan = useMemo(() => buildSpeechPlan(text, override === "auto" ? undefined : override), [text, override]);
  const a = plan.antennaSignal;
  const antennaJson = JSON.stringify(a, null, 2);
  const payload = tab === "azure" ? plan.azureSsml : tab === "gemini" ? plan.geminiDirective : antennaJson;

  return (
    <main className="wrap">
      <header>
        <h1>Julia <span>Voice &amp; Personality</span></h1>
        <p>Poised, warm, sharp. Zero spend, cloud-first, never a generic assistant.</p>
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
          <Egg color={a.colorHex} tilt={a.tiltDeg} pulseHz={a.pulseHz} glow={a.glowIntensity} />
          <b>{plan.profile.label}</b>
          <small>{plan.profile.summary}</small>
          <pre className="badge">{antennaJson}</pre>
        </aside>
      </section>

      <section className="card">
        <h2>Multi-Backend Cloud Payload Inspector</h2>
        <div className="tabs" role="tablist">
          {([["azure", "Azure SSML"], ["gemini", "Gemini Directive"], ["antenna", "Antenna JSON"]] as const).map(([k, l]) => (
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
