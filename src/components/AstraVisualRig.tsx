import { useEffect, useRef, useState } from "react";
import {
  ASTRA_COMMAND_DURATION_SEC,
  ASTRA_COMMAND_IDS,
  ASTRA_COMMAND_LABELS,
  computeAstraRigFrame,
  type AstraCommandId,
  type AstraMouthLinePose,
  type EggRigPhase,
  type EmotionId,
} from "../engine";
import type { EggEngine } from "./AnimatedEggRig";

export interface AstraVisualRigProps {
  emotion: EmotionId;
  phase: EggRigPhase;
  voiceLevel: number;
  engine?: EggEngine;
  inputBloom?: number;
}

const PHASE_LABEL: Record<EggRigPhase, string> = {
  idle: "Breathing Idle",
  listening: "Listening",
  "pre-dip": "Anticipating",
  "latency-hold": "Processing",
  speaking: "Speaking",
  settling: "Settling",
};

const ENGINE_LABEL: Record<EggEngine, string> = {
  none: "Standby",
  gemini: "Gemini Live",
  "fail-safe": "Browser Fail-Safe",
  instant: "Instant",
};

const LEFT_BASE = { x: 76, y: 69 };
const RIGHT_BASE = { x: 124, y: 69 };
const ANTENNA_LEN = 46;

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

function antennaGeometry(base: { x: number; y: number }, angleDeg: number, bendPx: number) {
  const rad = (angleDeg * Math.PI) / 180;
  const tipX = base.x + Math.sin(rad) * ANTENNA_LEN;
  const tipY = base.y - Math.cos(rad) * ANTENNA_LEN;
  const ctrlX = base.x + Math.sin(rad) * ANTENNA_LEN * 0.52 + bendPx;
  const ctrlY = base.y - Math.cos(rad) * ANTENNA_LEN * 0.52;
  const d = `M${base.x.toFixed(1)} ${base.y.toFixed(1)} Q${ctrlX.toFixed(2)} ${ctrlY.toFixed(2)} ${tipX.toFixed(2)} ${tipY.toFixed(2)}`;
  return { d, tipX, tipY };
}

/** Build a precision minimal horizontal vocal wave path synced to live speech energy. */
function buildMouthWavePath(m: AstraMouthLinePose): string {
  const cx = 100;
  const cy = 152;
  const x0 = cx - m.halfWidth;
  const x4 = cx + m.halfWidth;
  if (m.waveAmp <= 0.05) {
    const midY = cy + m.curve * 4.5;
    return `M${x0.toFixed(2)} ${cy.toFixed(2)} Q${cx} ${midY.toFixed(2)} ${x4.toFixed(2)} ${cy.toFixed(2)}`;
  }
  const steps = 12;
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps; // 0..1
    const x = x0 + u * (m.halfWidth * 2);
    const windowEnv = Math.sin(Math.PI * u); // tapered ends stay anchored smoothly
    const harmonic =
      Math.sin(u * Math.PI * 3 + m.wavePhase) * 0.72 +
      Math.sin(u * Math.PI * 5 - m.wavePhase * 1.4) * 0.28;
    const y = cy + m.curve * 3.0 * windowEnv + harmonic * m.waveAmp * windowEnv;
    pts.push(`${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return pts.join(" ");
}

export function AstraVisualRig({
  emotion,
  phase,
  voiceLevel,
  engine = "none",
  inputBloom = 0,
}: AstraVisualRigProps) {
  const reduced = usePrefersReducedMotion();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const propsRef = useRef({ emotion, phase, voiceLevel, inputBloom });
  propsRef.current = { emotion, phase, voiceLevel, inputBloom };

  // Active one-shot gesture command (tilt / twitch / flatten / soft-bounce)
  const cmdRef = useRef<{ command: AstraCommandId; startedAtMs: number } | null>(null);
  const [lastCmd, setLastCmd] = useState<AstraCommandId | null>(null);

  const compute = (nowMs: number, staticFrame: boolean) => {
    const p = propsRef.current;
    let activeCommand = null;
    if (cmdRef.current) {
      const ageSec = staticFrame ? 0.35 : Math.max(0, (nowMs - cmdRef.current.startedAtMs) / 1000);
      if (ageSec < ASTRA_COMMAND_DURATION_SEC[cmdRef.current.command]) {
        activeCommand = { command: cmdRef.current.command, ageSec };
      } else {
        cmdRef.current = null;
      }
    }
    return computeAstraRigFrame({
      emotion: p.emotion,
      phase: p.phase,
      voiceLevel: p.voiceLevel,
      timeSec: staticFrame ? 0 : nowMs / 1000,
      activeCommand,
      inputBloom: p.inputBloom,
    });
  };

  const [frame, setFrame] = useState(() => compute(0, true));

  useEffect(() => {
    if (reduced) return;
    let raf = 0;
    const loop = (now: number) => {
      setFrame(compute(now, false));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);

  useEffect(() => {
    if (reduced) setFrame(compute(0, true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced, emotion, phase, voiceLevel, inputBloom, lastCmd]);

  const triggerCommand = (command: AstraCommandId) => {
    cmdRef.current = { command, startedAtMs: typeof performance !== "undefined" ? performance.now() : Date.now() };
    setLastCmd(command);
    setFrame(compute(cmdRef.current.startedAtMs + 180, reduced));
  };

  const pal = frame.palette;
  const leftAnt = antennaGeometry(LEFT_BASE, frame.leftAntenna.angleDeg, frame.leftAntenna.bendPx);
  const rightAnt = antennaGeometry(RIGHT_BASE, frame.rightAntenna.angleDeg, frame.rightAntenna.bendPx);
  const mouthPath = buildMouthWavePath(frame.mouthLine);
  const pct = Math.round(frame.voiceLevel * 100);

  return (
    <div className="astra-rig" data-testid="astra-rig">
      <svg
        ref={svgRef}
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 200 228"
        className="egg-rig-svg astra-svg"
        role="img"
        aria-label={`Julia Astra rig, ${PHASE_LABEL[phase]}, posture ${frame.posture}, emotion ${emotion}`}
      >
        <defs>
          <linearGradient id="astraStage" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={pal.stageBgTop} />
            <stop offset="100%" stopColor={pal.stageBgBottom} />
          </linearGradient>
          <radialGradient id="astraShell" cx="38%" cy="28%" r="72%">
            <stop offset="0%" stopColor={pal.shellHighlight} />
            <stop offset="52%" stopColor={pal.shellMid} />
            <stop offset="100%" stopColor={pal.shellDeep} />
          </radialGradient>
          <linearGradient id="astraGlassSheen" x1="15%" y1="5%" x2="85%" y2="95%">
            <stop offset="0%" stopColor={pal.glassRim} stopOpacity="0.22" />
            <stop offset="38%" stopColor={pal.glassRim} stopOpacity="0.04" />
            <stop offset="100%" stopColor={pal.glassRim} stopOpacity="0.10" />
          </linearGradient>
          <radialGradient id="astraAmbient" cx="50%" cy="48%" r="50%">
            <stop offset="0%" stopColor={pal.accentGlow} stopOpacity="0.16" />
            <stop offset="100%" stopColor={pal.stageBgTop} stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Deep navy / charcoal ambient matte backdrop */}
        <rect x="0" y="0" width="200" height="228" rx="18" fill="url(#astraStage)" />
        <ellipse cx="100" cy="134" rx="76" ry="74" fill="url(#astraAmbient)" />

        {/* Ground contact shadow coupled to breathing & soft bounce */}
        <ellipse
          cx="100"
          cy="210"
          rx={(44 * frame.shadowScale).toFixed(2)}
          ry={(4.5 * frame.shadowScale).toFixed(2)}
          fill="#050811"
          opacity="0.65"
        />

        {/* Smooth egg foundation + dual antennae transform group */}
        <g
          data-testid="astra-body-group"
          transform={`translate(100 ${(136 + frame.eggOffsetY).toFixed(2)}) rotate(${frame.eggTiltDeg.toFixed(2)}) scale(${frame.eggScaleX.toFixed(4)} ${frame.eggScaleY.toFixed(4)}) translate(-100 -136)`}
        >
          {/* Dual Antennae (Left & Right precision stems + soft-white micro-LED tips) */}
          <path
            d={leftAnt.d}
            fill="none"
            stroke={pal.antennaStroke}
            strokeWidth="2.4"
            strokeLinecap="round"
            data-testid="astra-antenna-left"
          />
          <circle
            cx={leftAnt.tipX}
            cy={leftAnt.tipY}
            r={(8.5 * frame.leftAntenna.tipScale).toFixed(2)}
            fill={pal.accentGlow}
            opacity={(0.12 + frame.leftAntenna.tipGlow * 0.24).toFixed(3)}
          />
          <circle
            cx={leftAnt.tipX}
            cy={leftAnt.tipY}
            r={(3.4 * frame.leftAntenna.tipScale).toFixed(2)}
            fill={pal.tipCore}
            style={{ filter: `drop-shadow(0 0 ${(2 + frame.leftAntenna.tipGlow * 7).toFixed(1)}px ${pal.accentGlow})` }}
            data-testid="astra-tip-left"
          />

          <path
            d={rightAnt.d}
            fill="none"
            stroke={pal.antennaStroke}
            strokeWidth="2.4"
            strokeLinecap="round"
            data-testid="astra-antenna-right"
          />
          <circle
            cx={rightAnt.tipX}
            cy={rightAnt.tipY}
            r={(8.5 * frame.rightAntenna.tipScale).toFixed(2)}
            fill={pal.accentGlow}
            opacity={(0.12 + frame.rightAntenna.tipGlow * 0.24).toFixed(3)}
          />
          <circle
            cx={rightAnt.tipX}
            cy={rightAnt.tipY}
            r={(3.4 * frame.rightAntenna.tipScale).toFixed(2)}
            fill={pal.tipCore}
            style={{ filter: `drop-shadow(0 0 ${(2 + frame.rightAntenna.tipGlow * 7).toFixed(1)}px ${pal.accentGlow})` }}
            data-testid="astra-tip-right"
          />

          {/* Smooth matte-glass egg foundation (no mascot eyes or cartoon blush) */}
          <path
            d="M100 58 C139 58 160 112 160 144 C160 179 135 202 100 202 C65 202 40 179 40 144 C40 112 61 58 100 58 Z"
            fill="url(#astraShell)"
            stroke={pal.glassRim}
            strokeOpacity={frame.rimOpacity.toFixed(3)}
            strokeWidth="1.6"
          />
          {/* Frosted matte-glass inner overlay */}
          <path
            d="M100 61 C136 61 157 113 157 144 C157 176 133 199 100 199 C67 199 43 176 43 144 C43 113 64 61 100 61 Z"
            fill="url(#astraGlassSheen)"
          />
          {/* Precision frosted glass specular arc (top-left) */}
          <path
            d="M72 82 C61 98 55 120 55 140"
            fill="none"
            stroke={pal.glassRim}
            strokeOpacity="0.16"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          {/* Subtle recessed matte-glass visor hairline */}
          <line
            x1="76"
            y1="118"
            x2="124"
            y2="118"
            stroke={pal.glassRim}
            strokeOpacity="0.12"
            strokeWidth="1"
            strokeLinecap="round"
          />

          {/* Subtle minimal mouth line synced to live speech energy */}
          <path
            d={mouthPath}
            fill="none"
            stroke={pal.mouthLine}
            strokeOpacity={frame.mouthLine.opacity.toFixed(3)}
            strokeWidth={frame.mouthLine.strokeWidth.toFixed(2)}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ filter: `drop-shadow(0 0 ${(2 + frame.voiceLevel * 7).toFixed(1)}px ${pal.accentGlow})` }}
            data-testid="astra-mouth-line"
          />
        </g>
      </svg>

      <div className="egg-status" role="status" aria-live="polite">
        <div className="egg-status-top">
          <span className={`pill phase phase-${phase}`} data-testid="egg-phase">{PHASE_LABEL[phase]}</span>
          <span className={`pill engine engine-${engine}`} data-testid="egg-engine">{ENGINE_LABEL[engine]}</span>
          <span className="pill" data-testid="astra-posture">{frame.posture}</span>
        </div>
        <div className="voice-meter" role="meter" aria-label="Voice level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <i style={{ width: `${pct}%`, background: pal.glassRim }} />
        </div>
        <small className="hint" data-testid="egg-voice-level">Astra · {emotion} · voice {pct}%</small>

        <div className="chips astra-cmds" role="group" aria-label="Astra Gesture Commands" data-testid="astra-commands">
          {ASTRA_COMMAND_IDS.map((cid) => (
            <button
              key={cid}
              type="button"
              className={`chip ${lastCmd === cid ? "on" : ""}`}
              data-testid={`astra-cmd-${cid}`}
              onClick={() => triggerCommand(cid)}
            >
              {ASTRA_COMMAND_LABELS[cid]}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn small"
          data-testid="export-astra-svg"
          onClick={() => {
            if (!svgRef.current) return;
            const xml = new XMLSerializer().serializeToString(svgRef.current);
            const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `julia-astra-${emotion}-${frame.posture}.svg`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          Export Astra SVG
        </button>
      </div>
    </div>
  );
}