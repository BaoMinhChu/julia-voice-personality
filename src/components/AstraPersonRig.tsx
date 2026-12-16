import { useEffect, useRef, useState } from "react";
import {
  PERSON_GESTURE_IDS,
  PERSON_GESTURE_META,
  computeAstraPersonFrame,
  nextToolbarIndex,
  type ArmSkeletonPose,
  type EggRigPhase,
  type EmotionId,
  type PersonGestureId,
} from "../engine";
import type { EggEngine } from "./AnimatedEggRig";

export interface AstraPersonRigProps {
  emotion: EmotionId;
  phase: EggRigPhase;
  voiceLevel: number;
  engine?: EggEngine;
  motionPaused?: boolean;
}

const PHASE_LABEL: Record<EggRigPhase, string> = {
  idle: "Poised Idle",
  listening: "Listening",
  "pre-dip": "Composing",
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

function ArmSvg({
  arm,
  side,
  blazerColor,
  cuffColor,
  skinColor,
  skinShade,
}: {
  arm: ArmSkeletonPose;
  side: "left" | "right";
  blazerColor: string;
  cuffColor: string;
  skinColor: string;
  skinShade: string;
}) {
  return (
    <g data-testid={`person-arm-${side}`}>
      {/* Upper arm (tailored navy blazer sleeve) */}
      <line
        x1={arm.shoulder.x.toFixed(1)}
        y1={arm.shoulder.y.toFixed(1)}
        x2={arm.elbow.x.toFixed(1)}
        y2={arm.elbow.y.toFixed(1)}
        stroke={blazerColor}
        strokeWidth="15"
        strokeLinecap="round"
      />
      {/* Forearm (tailored navy sleeve tapering to slate cuff) */}
      <line
        x1={arm.elbow.x.toFixed(1)}
        y1={arm.elbow.y.toFixed(1)}
        x2={arm.wrist.x.toFixed(1)}
        y2={arm.wrist.y.toFixed(1)}
        stroke={blazerColor}
        strokeWidth="12.5"
        strokeLinecap="round"
      />
      {/* Slate business-casual cuff band */}
      <circle cx={arm.wrist.x.toFixed(1)} cy={arm.wrist.y.toFixed(1)} r="5.6" fill={cuffColor} />
      {/* Articulated palm + 5 individual fingers */}
      <g data-testid={`person-hand-${side}`}>
        <circle
          cx={arm.palmCenter.x.toFixed(1)}
          cy={arm.palmCenter.y.toFixed(1)}
          r="6.2"
          fill={skinColor}
          stroke={skinShade}
          strokeWidth="0.7"
        />
        {arm.fingers.map((f) => (
          <g key={f.name} data-testid={`person-finger-${side}-${f.name}`}>
            <path
              d={`M${f.base.x.toFixed(1)} ${f.base.y.toFixed(1)} L${f.knuckle.x.toFixed(1)} ${f.knuckle.y.toFixed(1)} L${f.tip.x.toFixed(1)} ${f.tip.y.toFixed(1)}`}
              fill="none"
              stroke={skinColor}
              strokeWidth={f.name === "thumb" ? "2.8" : f.name === "pinky" ? "2.0" : "2.35"}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        ))}
      </g>
    </g>
  );
}

export function AstraPersonRig({ emotion, phase, voiceLevel, engine = "none", motionPaused = false }: AstraPersonRigProps) {
  const osReduced = usePrefersReducedMotion();
  const reduced = osReduced || motionPaused;
  const gestureBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const propsRef = useRef({ emotion, phase, voiceLevel });
  propsRef.current = { emotion, phase, voiceLevel };

  const gestureRef = useRef<{ gesture: PersonGestureId; startedAtMs: number } | null>(null);
  const [lastGesture, setLastGesture] = useState<PersonGestureId>("idle");

  const compute = (nowMs: number, staticFrame: boolean) => {
    const p = propsRef.current;
    let activeGesture = null;
    if (gestureRef.current) {
      const dur = PERSON_GESTURE_META[gestureRef.current.gesture].durationSec;
      const ageSec = staticFrame ? dur * 0.45 : Math.max(0, (nowMs - gestureRef.current.startedAtMs) / 1000);
      if (ageSec < dur) {
        activeGesture = { gesture: gestureRef.current.gesture, ageSec };
      } else {
        gestureRef.current = null;
      }
    }
    return computeAstraPersonFrame({
      emotion: p.emotion,
      phase: p.phase,
      voiceLevel: p.voiceLevel,
      timeSec: staticFrame ? 0 : nowMs / 1000,
      activeGesture,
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
  }, [reduced, emotion, phase, voiceLevel, lastGesture]);

  const triggerGesture = (gesture: PersonGestureId) => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    gestureRef.current = gesture === "idle" ? null : { gesture, startedAtMs: now };
    setLastGesture(gesture);
    setFrame(compute(now + 260, reduced));
  };

  const pal = frame.palette;
  const { face, hair } = frame;
  const pct = Math.round(frame.voiceLevel * 100);

  // Face mouth geometry (poised lips synced to live speech)
  const mHalf = face.mouthWidth * 0.5;
  const mY = 92;
  const mLeftY = mY + Math.min(0, face.mouthAsymmetry) * 1.5;
  const mRightY = mY - Math.max(0, face.mouthAsymmetry) * 1.8;
  const mUpperCtrlY = mY + face.mouthCurve * 3.8;
  const mLowerCtrlY = mUpperCtrlY + face.mouthOpenness * 10.5;
  const mouthUpper = `M${(120 - mHalf).toFixed(2)} ${mLeftY.toFixed(2)} Q120 ${mUpperCtrlY.toFixed(2)} ${(120 + mHalf).toFixed(2)} ${mRightY.toFixed(2)}`;
  const mouthCavity = `${mouthUpper} Q120 ${mLowerCtrlY.toFixed(2)} ${(120 - mHalf).toFixed(2)} ${mLeftY.toFixed(2)} Z`;

  return (
    <div className="astra-rig" data-testid="astra-person-rig">
      <svg
        ref={svgRef}
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 240 280"
        className="egg-rig-svg astra-svg astra-person-svg"
        role="img"
        aria-label={`Julia Astra Executive Assistant person rig, ${PHASE_LABEL[phase]}, gesture ${frame.activePosture}, emotion ${emotion}`}
      >
        <defs>
          <linearGradient id="personStage" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={pal.stageTop} />
            <stop offset="100%" stopColor={pal.stageBottom} />
          </linearGradient>
          <radialGradient id="personHalo" cx="50%" cy="38%" r="52%">
            <stop offset="0%" stopColor={pal.glassRim} stopOpacity="0.14" />
            <stop offset="100%" stopColor={pal.stageTop} stopOpacity="0" />
          </radialGradient>
          <linearGradient id="blazerGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={pal.blazerNavy} />
            <stop offset="100%" stopColor={pal.blazerShade} />
          </linearGradient>
          <linearGradient id="blouseGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={pal.blouseCream} />
            <stop offset="100%" stopColor={pal.blouseShade} />
          </linearGradient>
          <linearGradient id="hairGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={pal.hairMid} />
            <stop offset="55%" stopColor={pal.hairDark} />
            <stop offset="100%" stopColor="#12151F" />
          </linearGradient>
        </defs>

        {/* Astra deep navy / charcoal matte-glass studio frame */}
        <rect x="0" y="0" width="240" height="280" rx="18" fill="url(#personStage)" />
        <ellipse cx="120" cy="112" rx="95" ry="92" fill="url(#personHalo)" />
        <rect x="6" y="6" width="228" height="268" rx="14" fill="none" stroke={pal.glassRim} strokeOpacity="0.12" strokeWidth="1" />

        {/* Root torso & skeletal group (breathing + idle sway) */}
        <g
          data-testid="person-body-root"
          transform={`translate(${frame.swayX.toFixed(2)} ${frame.breatheY.toFixed(2)}) rotate(${frame.torsoTiltDeg.toFixed(2)} 120 250)`}
        >
          {/* Back hair layer (spring-damped secondary physics behind shoulders) */}
          <g data-testid="person-hair-back">
            <path
              d={`M86 64 C76 92 ${(74 + hair.leftStrandSwayPx).toFixed(2)} ${(122 + hair.tailLiftPx).toFixed(2)} ${(81 + hair.leftStrandSwayPx * 1.15).toFixed(2)} ${(142 + hair.tailLiftPx).toFixed(2)} L159 ${(142 + hair.tailLiftPx).toFixed(2)} C${(166 + hair.rightStrandSwayPx * 1.15).toFixed(2)} ${(122 + hair.tailLiftPx).toFixed(2)} ${(164 + hair.rightStrandSwayPx).toFixed(2)} 92 154 64 Z`}
              fill="url(#hairGrad)"
            />
          </g>

          {/* Tailored navy executive blazer torso + cream silk blouse + slate lapels */}
          <g data-testid="person-torso">
            {/* Main structured navy blazer */}
            <path
              d="M78 124 C90 116 105 113 120 113 C135 113 150 116 162 124 L170 226 L154 274 L86 274 L70 226 Z"
              fill="url(#blazerGrad)"
              stroke={pal.slateAccent}
              strokeOpacity="0.22"
              strokeWidth="1.2"
            />
            {/* Warm cream business-casual blouse V-neck */}
            <path
              d="M101 115 L120 176 L139 115 C132 112 108 112 101 115 Z"
              fill="url(#blouseGrad)"
            />
            {/* Subtle blouse drape fold */}
            <path d="M114 128 Q120 148 120 172" fill="none" stroke={pal.blouseShade} strokeWidth="1.2" opacity="0.7" />
            {/* Structured slate lapels (left & right) */}
            <path d="M101 115 L88 134 L96 144 L91 151 L120 178 Z" fill={pal.lapelSlate} />
            <path d="M139 115 L152 134 L144 144 L149 151 L120 178 Z" fill={pal.lapelSlate} />
            {/* Minimal brushed slate blazer buttons */}
            <circle cx="120" cy="192" r="2.6" fill={pal.slateAccent} />
            <circle cx="120" cy="212" r="2.6" fill={pal.slateAccent} />
            {/* Subtle matte-glass lapel pin */}
            <circle cx="144" cy="136" r="2.1" fill={pal.glassRim} opacity="0.82" />
          </g>

          {/* Neck + articulated head + face rig + front hair physics */}
          <g
            data-testid="person-head-group"
            transform={`translate(0 ${frame.headNodY.toFixed(2)}) rotate(${frame.headTiltDeg.toFixed(2)} 120 114)`}
          >
            {/* Neck */}
            <rect x="110" y="99" width="20" height="22" rx="8" fill={pal.skinShade} />
            {/* Sculpted face oval */}
            <path
              d="M91 66 C91 45 104 36 120 36 C136 36 149 45 149 66 C149 88 136 105 120 106 C104 105 91 88 91 66 Z"
              fill={pal.skinBase}
              stroke={pal.skinShade}
              strokeWidth="1"
            />
            {/* Subtle jawline soft shadow */}
            <path d="M98 92 Q120 107 142 92" fill="none" stroke={pal.skinShade} strokeWidth="1.6" opacity="0.45" />

            {/* Articulated Face Rig: Eyes (blink + gaze), Independent Brows, Speech-Synced Mouth */}
            <g data-testid="person-face-rig">
              {/* Left & Right Eyebrows */}
              <path
                d={`M98 ${(63 - face.leftBrowLift).toFixed(2)} Q105 ${(59.5 - face.leftBrowLift).toFixed(2)} 113 ${(62 - face.leftBrowLift).toFixed(2)}`}
                fill="none"
                stroke={pal.hairDark}
                strokeWidth="2.1"
                strokeLinecap="round"
                transform={`rotate(${face.leftBrowTiltDeg.toFixed(1)} 105 ${(62 - face.leftBrowLift).toFixed(2)})`}
                data-testid="person-brow-left"
              />
              <path
                d={`M127 ${(62 - face.rightBrowLift).toFixed(2)} Q135 ${(59.5 - face.rightBrowLift).toFixed(2)} 142 ${(63 - face.rightBrowLift).toFixed(2)}`}
                fill="none"
                stroke={pal.hairDark}
                strokeWidth="2.1"
                strokeLinecap="round"
                transform={`rotate(${face.rightBrowTiltDeg.toFixed(1)} 135 ${(62 - face.rightBrowLift).toFixed(2)})`}
                data-testid="person-brow-right"
              />

              {/* Left Eye (blink scale + iris gaze + specular catchlight) */}
              <g transform={`translate(106 72) scale(1 ${face.blinkScaleY.toFixed(3)}) translate(-106 -72)`} data-testid="person-eye-left">
                <ellipse cx="106" cy="72" rx="6.2" ry="4.1" fill="#F8FAFC" />
                <circle cx={(106 + face.gazeX).toFixed(2)} cy={(72 + face.gazeY).toFixed(2)} r="3.0" fill={pal.irisNavy} />
                <circle cx={(106 + face.gazeX).toFixed(2)} cy={(72 + face.gazeY).toFixed(2)} r="1.4" fill="#0B1220" />
                <circle cx={(104.8 + face.gazeX * 0.5).toFixed(2)} cy={(70.6 + face.gazeY * 0.5).toFixed(2)} r="0.95" fill="#FFFFFF" />
                <path d="M99.5 71 Q106 67.2 112.5 71" fill="none" stroke={pal.hairDark} strokeWidth="1.5" strokeLinecap="round" />
              </g>

              {/* Right Eye */}
              <g transform={`translate(134 72) scale(1 ${face.blinkScaleY.toFixed(3)}) translate(-134 -72)`} data-testid="person-eye-right">
                <ellipse cx="134" cy="72" rx="6.2" ry="4.1" fill="#F8FAFC" />
                <circle cx={(134 + face.gazeX).toFixed(2)} cy={(72 + face.gazeY).toFixed(2)} r="3.0" fill={pal.irisNavy} />
                <circle cx={(134 + face.gazeX).toFixed(2)} cy={(72 + face.gazeY).toFixed(2)} r="1.4" fill="#0B1220" />
                <circle cx={(132.8 + face.gazeX * 0.5).toFixed(2)} cy={(70.6 + face.gazeY * 0.5).toFixed(2)} r="0.95" fill="#FFFFFF" />
                <path d="M127.5 71 Q134 67.2 140.5 71" fill="none" stroke={pal.hairDark} strokeWidth="1.5" strokeLinecap="round" />
              </g>

              {/* Minimal refined nose bridge */}
              <path d="M120 75 L118.8 83.2 Q120 84.5 121.6 83.4" fill="none" stroke={pal.skinShade} strokeWidth="1.3" strokeLinecap="round" />

              {/* Speech-synced mouth rig */}
              <path d={mouthCavity} fill="#46252B" opacity={face.mouthOpenness > 0.08 ? "0.88" : "0"} />
              <path
                d={mouthUpper}
                fill="none"
                stroke={pal.lipTone}
                strokeWidth="2.1"
                strokeLinecap="round"
                data-testid="person-mouth"
              />
            </g>

            {/* Front hair crown, sweeping side-part bangs, and dynamic side strands */}
            <g data-testid="person-hair-front">
              <path
                d={`M88 66 C88 38 102 27 121 27 C140 27 153 39 152 67 C148 54 140 46 128 45 C${(115 + hair.bangsShiftPx).toFixed(2)} 45 ${(101 + hair.bangsShiftPx).toFixed(2)} 52 88 66 Z`}
                fill="url(#hairGrad)"
              />
              {/* Left & right face-framing strands driven by hair physics */}
              <path
                d={`M90 56 C84 78 ${(83 + hair.leftStrandSwayPx * 0.7).toFixed(2)} 104 ${(88 + hair.leftStrandSwayPx).toFixed(2)} ${(122 + hair.tailLiftPx * 0.5).toFixed(2)}`}
                fill="none"
                stroke={pal.hairDark}
                strokeWidth="6.5"
                strokeLinecap="round"
              />
              <path
                d={`M150 56 C156 78 ${(157 + hair.rightStrandSwayPx * 0.7).toFixed(2)} 104 ${(152 + hair.rightStrandSwayPx).toFixed(2)} ${(122 + hair.tailLiftPx * 0.5).toFixed(2)}`}
                fill="none"
                stroke={pal.hairDark}
                strokeWidth="6.5"
                strokeLinecap="round"
              />
              {/* Matte studio hair sheen highlight */}
              <path
                d="M104 34 Q121 30 137 36"
                fill="none"
                stroke={pal.hairHighlight}
                strokeWidth="2"
                strokeLinecap="round"
                opacity="0.55"
              />
            </g>
          </g>

          {/* Skeletal Arms, Hands & 10 Articulated Fingers */}
          <ArmSvg
            arm={frame.leftArm}
            side="left"
            blazerColor={pal.blazerNavy}
            cuffColor={pal.lapelSlate}
            skinColor={pal.skinBase}
            skinShade={pal.skinShade}
          />
          <ArmSvg
            arm={frame.rightArm}
            side="right"
            blazerColor={pal.blazerNavy}
            cuffColor={pal.lapelSlate}
            skinColor={pal.skinBase}
            skinShade={pal.skinShade}
          />
        </g>
      </svg>

      <div className="egg-status" role="status" aria-live="polite">
        <div className="egg-status-top">
          <span className={`pill phase phase-${phase}`} data-testid="egg-phase">{PHASE_LABEL[phase]}</span>
          <span className={`pill engine engine-${engine}`} data-testid="egg-engine">{ENGINE_LABEL[engine]}</span>
          <span className="pill" data-testid="person-posture">{frame.activePosture}</span>
          <span className="pill" data-testid="rig-motion-badge">{reduced ? "Motion Paused" : "Motion Live"}</span>
        </div>
        <div className="voice-meter" role="meter" aria-label="Voice level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <i style={{ width: `${pct}%`, background: pal.slateAccent }} />
        </div>
        <small className="hint" data-testid="egg-voice-level">
          Julia Astra · {emotion} · voice {pct}% · 10-finger skeleton + hair physics
        </small>

        <div className="chips astra-cmds" role="toolbar" aria-label="Julia person rig gestures" data-testid="person-gestures">
          {PERSON_GESTURE_IDS.map((gid, gIdx) => (
            <button
              key={gid}
              ref={(el) => { gestureBtnRefs.current[gIdx] = el; }}
              type="button"
              className={`chip ${lastGesture === gid ? "on" : ""}`}
              aria-pressed={lastGesture === gid}
              aria-label={`${PERSON_GESTURE_META[gid].label} (${PERSON_GESTURE_META[gid].category} gesture)`}
              data-testid={`person-gesture-${gid}`}
              title={`${PERSON_GESTURE_META[gid].category} gesture`}
              onClick={() => triggerGesture(gid)}
              onKeyDown={(e) => {
                const next = nextToolbarIndex(gIdx, e.key, PERSON_GESTURE_IDS.length);
                if (next !== null) {
                  e.preventDefault();
                  gestureBtnRefs.current[next]?.focus();
                }
              }}
            >
              {PERSON_GESTURE_META[gid].label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="btn small"
          data-testid="export-person-svg"
          onClick={() => {
            if (!svgRef.current) return;
            const xml = new XMLSerializer().serializeToString(svgRef.current);
            const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `julia-astra-person-${emotion}-${frame.activePosture}.svg`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
        >
          Export Person SVG
        </button>
      </div>
    </div>
  );
}