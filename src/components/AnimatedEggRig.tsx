import { useEffect, useRef, useState } from "react";
import {
  computeEggRigFrame,
  type AntennaSignal,
  type EggRigFrame,
  type EggRigPhase,
  type EggThemeId,
  type EmotionId,
  type LatencyProfileId,
  type MouthSignal,
} from "../engine";

export type EggEngine = "none" | "gemini" | "fail-safe" | "instant";

export interface AnimatedEggRigProps {
  emotion: EmotionId;
  antenna: AntennaSignal;
  mouth: MouthSignal;
  latencyProfile: LatencyProfileId;
  phase: EggRigPhase;
  /** live 0..1 audio energy (speech output or mic) */
  voiceLevel: number;
  /** how long the current phase lasts, for progress easing (pre-dip / latency-hold / settling) */
  phaseDurationMs?: number;
  engine?: EggEngine;
  /** Type-Garden named theme swatch (default rose-noir). */
  theme?: EggThemeId;
  /** Type-Garden keystroke growth (+) / backspace wither (-) energy (-1..1). */
  inputBloom?: number;
}

const PHASE_LABEL: Record<EggRigPhase, string> = {
  idle: "Idle",
  listening: "Listening",
  "pre-dip": "Pre-dip",
  "latency-hold": "Waiting",
  speaking: "Speaking",
  settling: "Settling",
};

const ENGINE_LABEL: Record<EggEngine, string> = {
  none: "No voice yet",
  gemini: "Gemini Audio",
  "fail-safe": "Browser TTS Fail-Safe",
  instant: "Instant",
};

const DEFAULT_DURATION_MS: Record<EggRigPhase, number> = {
  idle: 1000,
  listening: 1000,
  "pre-dip": 450,
  "latency-hold": 450,
  speaking: 1000,
  settling: 500,
};

const ANTENNA_BASE = { x: 90, y: 66 };
const ANTENNA_LEN = 42;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

function browPaths(emotion: EmotionId): { left: string; right: string } | null {
  switch (emotion) {
    case "amused":
      return { left: "M63 111 Q70 105 77 108", right: "M103 116 L117 116" };
    case "alert":
      return { left: "M63 112 L77 118", right: "M103 118 L117 112" };
    case "concerned":
      return { left: "M63 118 L77 111", right: "M103 111 L117 118" };
    default:
      return null;
  }
}

function mouthShapes(frame: EggRigFrame) {
  const cx = 90;
  const y0 = 160;
  const half = 16 + Math.max(0, frame.mouthCurve) * 5;
  const leftY = y0 + Math.min(frame.mouthAsymmetry, 0) * 5;
  const rightY = y0 - Math.max(frame.mouthAsymmetry, 0) * 5;
  const ctrlY = y0 + frame.mouthCurve * 10;
  const lipY = ctrlY + frame.mouthOpenness * 24;
  const upper = `M${cx - half} ${leftY} Q${cx} ${ctrlY} ${cx + half} ${rightY}`;
  const cavity = `${upper} Q${cx} ${lipY} ${cx - half} ${leftY} Z`;
  return { upper, cavity, lipY, ctrlY, cx };
}

export function AnimatedEggRig({ emotion, antenna, mouth, latencyProfile, phase, voiceLevel, phaseDurationMs, engine = "none", theme = "rose-noir", inputBloom = 0 }: AnimatedEggRigProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const reduced = usePrefersReducedMotion();
  const propsRef = useRef({ emotion, antenna, mouth, latencyProfile, phase, voiceLevel, phaseDurationMs, theme, inputBloom });
  propsRef.current = { emotion, antenna, mouth, latencyProfile, phase, voiceLevel, phaseDurationMs, theme, inputBloom };
  const phaseStart = useRef<{ phase: EggRigPhase; at: number }>({ phase, at: 0 });

  const compute = (nowMs: number, staticFrame: boolean) => {
    const p = propsRef.current;
    const ps = phaseStart.current;
    if (p.phase !== ps.phase) {
      ps.phase = p.phase;
      ps.at = nowMs;
    }
    const dur = p.phaseDurationMs ?? DEFAULT_DURATION_MS[p.phase];
    const progress = staticFrame ? 1 : dur > 0 ? clamp01((nowMs - ps.at) / dur) : 1;
    return {
      t: staticFrame ? 0 : nowMs / 1000,
      frame: computeEggRigFrame({
        emotion: p.emotion,
        antenna: p.antenna,
        mouth: p.mouth,
        latencyProfile: p.latencyProfile,
        phase: p.phase,
        voiceLevel: p.voiceLevel,
        timeSec: staticFrame ? 0 : nowMs / 1000,
        phaseProgress: progress,
        theme: p.theme,
        inputBloom: p.inputBloom,
      }),
    };
  };

  const [view, setView] = useState(() => compute(0, true));

  // 60fps loop; skipped entirely under prefers-reduced-motion (a single static frame is recomputed on prop change).
  useEffect(() => {
    if (reduced) return;
    let raf = 0;
    const loop = (now: number) => {
      setView(compute(now, false));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // compute reads live props through propsRef
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);

  useEffect(() => {
    if (reduced) setView(compute(0, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced, emotion, phase, voiceLevel, antenna, mouth, latencyProfile, theme, inputBloom]);

  const { frame, t } = view;
  const pal = frame.palette;
  const rad = (frame.antennaAngleDeg * Math.PI) / 180;
  const tipX = ANTENNA_BASE.x + Math.sin(rad) * ANTENNA_LEN;
  const tipY = ANTENNA_BASE.y - Math.cos(rad) * ANTENNA_LEN;
  const ctrlX = ANTENNA_BASE.x + Math.sin(rad) * ANTENNA_LEN * 0.5 + frame.antennaBendPx;
  const ctrlY = ANTENNA_BASE.y - Math.cos(rad) * ANTENNA_LEN * 0.5;
  const stem = `M${ANTENNA_BASE.x} ${ANTENNA_BASE.y} Q${ctrlX.toFixed(2)} ${ctrlY.toFixed(2)} ${tipX.toFixed(2)} ${tipY.toFixed(2)}`;
  const sparkle = emotion === "celebrating" || emotion === "alert";
  const m = mouthShapes(frame);
  const brows = browPaths(emotion);
  const cheekOpacity = emotion === "warm" || emotion === "celebrating" ? 0.42 : 0.22;
  const pct = Math.round(frame.voiceLevel * 100);

  return (
    <div className="egg-rig" data-testid="egg-rig">
      <svg ref={svgRef} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 210" className="egg-rig-svg" role="img" aria-label={`Julia egg, ${PHASE_LABEL[phase]}, ${emotion}, antenna ${antenna.mode}, mouth ${mouth.shape}`}>
        <g transform={`translate(0 ${frame.eggBreathY.toFixed(2)}) rotate(${frame.eggTiltDeg.toFixed(2)} 90 200)`}>
          <ellipse cx="90" cy="206" rx="46" ry="3.5" fill="#000" opacity="0.35" />
          {/* antenna: flexible quadratic stem + layered glowing tip */}
          <path d={stem} fill="none" stroke="#6b625a" strokeWidth="3" strokeLinecap="round" data-testid="egg-antenna-stem" />
          <circle cx={tipX} cy={tipY} r={(12 + frame.bloomScale * 12) * frame.tipScale} fill="none" stroke={pal.rimHex} strokeWidth="1.2" opacity={0.18 + frame.bloomScale * 0.45} data-testid="egg-bloom-ring" />
          <circle cx={tipX} cy={tipY} r={16 * frame.tipScale} fill={pal.glowHex} opacity={0.1 + frame.antennaGlow * 0.18} />
          <circle cx={tipX} cy={tipY} r={10.5 * frame.tipScale} fill={pal.glowHex} opacity={0.2 + frame.antennaGlow * 0.3} />
          <circle
            cx={tipX}
            cy={tipY}
            r={6 * frame.tipScale}
            fill={antenna.colorHex}
            style={{ filter: `drop-shadow(0 0 ${3 + frame.antennaGlow * 9}px ${pal.glowHex})` }}
            data-testid="egg-antenna-tip"
          />
          {sparkle && (
            <circle
              cx={tipX}
              cy={tipY}
              r={14 * frame.tipScale}
              fill="none"
              stroke={pal.rimHex}
              strokeWidth="1.2"
              strokeDasharray="2 5"
              opacity={0.55}
              transform={`rotate(${((t * 45) % 360).toFixed(1)} ${tipX.toFixed(2)} ${tipY.toFixed(2)})`}
            />
          )}
          {/* egg body */}
          <path
            d="M90 62 C130 62 152 118 152 150 C152 182 128 204 90 204 C52 204 28 182 28 150 C28 118 50 62 90 62 Z"
            fill="#2a2420"
            stroke={pal.rimHex}
            strokeWidth="2.5"
            style={{ filter: `drop-shadow(0 0 ${5 + frame.antennaGlow * 9}px ${pal.glowHex})` }}
            data-testid="egg-body"
          />
          <ellipse cx="62" cy="108" rx="9" ry="19" transform="rotate(-16 62 108)" fill="#fff" opacity="0.1" />
          <circle cx="56" cy="152" r="9" fill={pal.cheekHex} opacity={cheekOpacity} />
          <circle cx="124" cy="152" r="9" fill={pal.cheekHex} opacity={cheekOpacity} />
          {/* eyes + brows */}
          <ellipse cx="70" cy="128" rx="4.4" ry={Math.max(0.5, 6.4 * frame.eyeScaleY)} fill="#ece4db" data-testid="egg-eye" />
          <ellipse cx="110" cy="128" rx="4.4" ry={Math.max(0.5, 6.4 * frame.eyeScaleY)} fill="#ece4db" />
          {brows && (
            <g fill="none" stroke="#cdbfae" strokeWidth="2.2" strokeLinecap="round">
              <path d={brows.left} />
              <path d={brows.right} />
            </g>
          )}
          {/* mouth: dark cavity + glowing lip */}
          <path d={m.cavity} fill="#0c0a09" data-testid="egg-mouth-cavity" />
          {frame.mouthOpenness > 0.4 && (
            <ellipse cx={m.cx} cy={m.ctrlY + frame.mouthOpenness * 17} rx={7 + frame.mouthOpenness * 3} ry={2.5 + frame.mouthOpenness * 2} fill={pal.cheekHex} opacity="0.7" />
          )}
          <path
            d={m.upper}
            fill="none"
            stroke={pal.mouthHex}
            strokeWidth="3"
            strokeLinecap="round"
            style={{ filter: `drop-shadow(0 0 ${2 + frame.voiceLevel * 6}px ${pal.mouthHex})` }}
            data-testid="egg-mouth-lip"
          />
        </g>
      </svg>

      <div className="egg-status" role="status" aria-live="polite">
        <div className="egg-status-top">
          <span className={`pill phase phase-${phase}`} data-testid="egg-phase">{PHASE_LABEL[phase]}</span>
          <span className={`pill engine engine-${engine}`} data-testid="egg-engine">{ENGINE_LABEL[engine]}</span>
        </div>
        <div className="voice-meter" role="meter" aria-label="Voice level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <i style={{ width: `${pct}%`, background: pal.glowHex }} />
        </div>
        <small className="hint" data-testid="egg-voice-level">Voice level {pct}%</small>
        <small className="hint">
          {emotion} · antenna {antenna.mode} · mouth {mouth.shape}
        </small>
        <button
          type="button"
          className="btn small"
          data-testid="export-egg-svg"
          onClick={() => {
            if (!svgRef.current) return;
            const xml = new XMLSerializer().serializeToString(svgRef.current);
            const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `julia-egg-${theme}-${emotion}.svg`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          Export Egg SVG
        </button>
      </div>
    </div>
  );
}
