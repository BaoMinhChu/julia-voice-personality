/**
 * Julia Astra Person Rig — pure deterministic 60fps skeletal, face, finger, and hair-physics engine.
 * Design spec: elite executive assistant in navy / slate / cream business casual (Astra premium-tech aesthetic,
 * person figure — NOT egg), full face rig (eyes, brows, speech-synced mouth), hierarchical skeletal arms/hands/
 * 5 articulated fingers per hand, lagged spring-damper hair physics, idle sway/blink/breathe, and
 * professional + casual gestures. Zero DOM, zero randomness.
 */
import type { EmotionId } from "./emotions";
import type { EggRigPhase } from "./eggRig";

export type PersonGestureId = "present" | "nod" | "hold" | "wave" | "dry-wit" | "idle";
export const PERSON_GESTURE_IDS: readonly PersonGestureId[] = [
  "present",
  "nod",
  "hold",
  "wave",
  "dry-wit",
  "idle",
] as const;

export const PERSON_GESTURE_META: Record<
  PersonGestureId,
  { label: string; category: "professional" | "casual"; durationSec: number }
> = {
  present: { label: "Present / Brief", category: "professional", durationSec: 1.8 },
  nod: { label: "Acknowledge Nod", category: "professional", durationSec: 1.1 },
  hold: { label: "Hold / Pause", category: "professional", durationSec: 1.6 },
  wave: { label: "Warm Wave", category: "casual", durationSec: 1.7 },
  "dry-wit": { label: "Dry Wit Tilt", category: "casual", durationSec: 1.6 },
  idle: { label: "Poised Idle", category: "casual", durationSec: 0.8 },
};

export interface AstraPersonPalette {
  stageTop: string;
  stageBottom: string;
  glassRim: string;
  blazerNavy: string;
  blazerShade: string;
  lapelSlate: string;
  slateAccent: string;
  blouseCream: string;
  blouseShade: string;
  skinBase: string;
  skinShade: string;
  hairDark: string;
  hairMid: string;
  hairHighlight: string;
  irisNavy: string;
  lipTone: string;
}

export const ASTRA_PERSON_PALETTE: AstraPersonPalette = {
  stageTop: "#0B1220",      // deep navy matte stage
  stageBottom: "#151F30",   // charcoal-navy stage base
  glassRim: "#EEF2F7",      // soft white matte-glass hairline
  blazerNavy: "#172742",    // tailored navy blazer
  blazerShade: "#0F1B30",   // blazer shadow depth
  lapelSlate: "#4B5F7C",    // slate tailored lapel & cuffs
  slateAccent: "#778CA8",   // subtle brushed slate trim
  blouseCream: "#F4EDE2",   // warm cream business-casual blouse
  blouseShade: "#E1D5C3",   // cream blouse fold shadow
  skinBase: "#F0D3BE",      // clean natural studio skin tone
  skinShade: "#D9B399",     // soft neck/jaw contour shadow
  hairDark: "#1A1E2B",      // sleek deep espresso-slate hair
  hairMid: "#2A3244",       // hair mid-layer
  hairHighlight: "#485670", // cool matte studio sheen
  irisNavy: "#293F5E",      // composed deep slate-navy eyes
  lipTone: "#B97370",       // understated executive lip tone
};

export interface Vec2 {
  x: number;
  y: number;
}

export interface FingerJoint {
  name: "thumb" | "index" | "middle" | "ring" | "pinky";
  base: Vec2;
  knuckle: Vec2;
  tip: Vec2;
}

export interface ArmSkeletonPose {
  shoulder: Vec2;
  elbow: Vec2;
  wrist: Vec2;
  palmCenter: Vec2;
  palmAngleDeg: number;
  fingers: FingerJoint[];
}

export interface FaceRigPose {
  blinkScaleY: number;
  gazeX: number;
  gazeY: number;
  leftBrowLift: number;
  rightBrowLift: number;
  leftBrowTiltDeg: number;
  rightBrowTiltDeg: number;
  mouthOpenness: number;
  mouthWidth: number;
  mouthCurve: number;
  mouthAsymmetry: number;
}

export interface HairPhysicsPose {
  leftStrandSwayPx: number;
  rightStrandSwayPx: number;
  bangsShiftPx: number;
  tailLiftPx: number;
}

export interface PersonGesturePulse {
  gesture: PersonGestureId;
  ageSec: number;
}

export interface AstraPersonRigInput {
  emotion: EmotionId;
  phase: EggRigPhase;
  voiceLevel: number;
  timeSec: number;
  activeGesture?: PersonGesturePulse | null;
}

export interface AstraPersonRigFrame {
  /** Root breathing & idle sway. */
  breatheY: number;
  swayX: number;
  torsoTiltDeg: number;
  headTiltDeg: number;
  headNodY: number;
  face: FaceRigPose;
  hair: HairPhysicsPose;
  leftArm: ArmSkeletonPose;
  rightArm: ArmSkeletonPose;
  activePosture: PersonGestureId | "speaking" | "listening";
  palette: AstraPersonPalette;
  voiceLevel: number;
}

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const clamp01 = (v: number) => clamp(v, 0, 1);

const BLINK_PERIOD = 3.9;
const BLINK_DUR = 0.15;

function computeBlink(t: number): number {
  const ph = ((t % BLINK_PERIOD) + BLINK_PERIOD) % BLINK_PERIOD;
  if (ph < BLINK_DUR) {
    return clamp(1 - 0.94 * Math.sin((Math.PI * ph) / BLINK_DUR), 0.06, 1);
  }
  return 1;
}

/**
 * Forward kinematics for one articulated arm + 5-finger hand (thumb, index, middle, ring, pinky).
 * upperDeg / forearmDeg measured clockwise from straight down (+Y).
 */
function solveArmFK(opts: {
  shoulder: Vec2;
  side: -1 | 1; // -1 = viewer-left (character right), +1 = viewer-right (character left)
  upperDeg: number;
  forearmDeg: number;
  wristAngleDeg: number;
  fingerCurls: [number, number, number, number, number]; // thumb..pinky, 0=open, 1=curled
  fingerSpread: number; // 0..1
}): ArmSkeletonPose {
  const L1 = 44;
  const L2 = 39;
  const uRad = opts.upperDeg * DEG;
  const fRad = (opts.upperDeg + opts.forearmDeg) * DEG;

  const elbow: Vec2 = {
    x: opts.shoulder.x + Math.sin(uRad) * L1,
    y: opts.shoulder.y + Math.cos(uRad) * L1,
  };
  const wrist: Vec2 = {
    x: elbow.x + Math.sin(fRad) * L2,
    y: elbow.y + Math.cos(fRad) * L2,
  };

  const palmAngleDeg = opts.upperDeg + opts.forearmDeg + opts.wristAngleDeg;
  const pRad = palmAngleDeg * DEG;
  const palmLen = 9.5;
  const palmCenter: Vec2 = {
    x: wrist.x + Math.sin(pRad) * (palmLen * 0.55),
    y: wrist.y + Math.cos(pRad) * (palmLen * 0.55),
  };

  // Perpendicular unit vector across palm width
  const perpX = Math.cos(pRad) * opts.side;
  const perpY = -Math.sin(pRad) * opts.side;
  const dirX = Math.sin(pRad);
  const dirY = Math.cos(pRad);

  const specs: Array<{ name: FingerJoint["name"]; lateral: number; baseFwd: number; len: number; spreadMul: number }> = [
    { name: "thumb", lateral: -5.2, baseFwd: 4.0, len: 9.2, spreadMul: -26 },
    { name: "index", lateral: -3.4, baseFwd: 9.2, len: 11.4, spreadMul: -11 },
    { name: "middle", lateral: -0.9, baseFwd: 9.8, len: 12.6, spreadMul: -2 },
    { name: "ring", lateral: 1.7, baseFwd: 9.4, len: 11.5, spreadMul: 7 },
    { name: "pinky", lateral: 4.1, baseFwd: 8.6, len: 9.4, spreadMul: 15 },
  ];

  const fingers: FingerJoint[] = specs.map((sp, i) => {
    const curl = clamp01(opts.fingerCurls[i]);
    const spreadRad = (sp.spreadMul * (0.45 + 0.85 * opts.fingerSpread) * opts.side) * DEG;
    const fDirX = dirX * Math.cos(spreadRad) + perpX * Math.sin(spreadRad);
    const fDirY = dirY * Math.cos(spreadRad) + perpY * Math.sin(spreadRad);

    const base: Vec2 = {
      x: wrist.x + dirX * sp.baseFwd + perpX * sp.lateral,
      y: wrist.y + dirY * sp.baseFwd + perpY * sp.lateral,
    };
    const seg1 = sp.len * 0.55 * (1 - curl * 0.22);
    const seg2 = sp.len * 0.48 * (1 - curl * 0.45);
    const curlRad = curl * 0.85 * opts.side;
    const tipDirX = fDirX * Math.cos(curlRad) - fDirY * Math.sin(curlRad);
    const tipDirY = fDirX * Math.sin(curlRad) + fDirY * Math.cos(curlRad);

    const knuckle: Vec2 = { x: base.x + fDirX * seg1, y: base.y + fDirY * seg1 };
    const tip: Vec2 = { x: knuckle.x + tipDirX * seg2, y: knuckle.y + tipDirY * seg2 };
    return { name: sp.name, base, knuckle, tip };
  });

  return { shoulder: opts.shoulder, elbow, wrist, palmCenter, palmAngleDeg, fingers };
}

/** Sample head tilt & sway at any time (called at t and lagged t-dt for hair physics). */
function sampleHeadMotion(
  t: number,
  emotion: EmotionId,
  phase: EggRigPhase,
  v: number,
  gesture?: PersonGesturePulse | null,
): { swayX: number; headTiltDeg: number; headNodY: number } {
  let swayX = Math.sin(t * TAU * 0.16) * 2.4;
  let headTiltDeg = Math.sin(t * TAU * 0.16 + 0.45) * 1.9;
  let headNodY = Math.sin(t * TAU * 0.22) * 0.9;

  if (emotion === "amused") headTiltDeg += 4.2;
  else if (emotion === "warm") headTiltDeg -= 2.6;
  else if (emotion === "concerned") { headTiltDeg -= 3.2; headNodY += 1.5; }
  else if (emotion === "alert") { headTiltDeg += 0.5; headNodY -= 0.8; }

  if (phase === "speaking") {
    headTiltDeg += Math.sin(t * TAU * 0.85) * (1.2 + v * 2.4);
    headNodY += Math.sin(t * TAU * 1.9) * v * 1.8;
  } else if (phase === "listening") {
    headTiltDeg += 3.2;
    headNodY += 1.0;
  }

  if (gesture && gesture.ageSec >= 0) {
    const dur = PERSON_GESTURE_META[gesture.gesture].durationSec;
    if (gesture.ageSec < dur) {
      const p = clamp01(gesture.ageSec / dur);
      const env = Math.sin(Math.PI * p);
      if (gesture.gesture === "nod") {
        headNodY += Math.sin(p * TAU * 1.5) * 5.2 * (1 - p * 0.35);
      } else if (gesture.gesture === "dry-wit") {
        headTiltDeg += 7.5 * env;
        swayX += 2.2 * env;
      } else if (gesture.gesture === "wave") {
        headTiltDeg -= 4.5 * env;
        swayX -= 1.8 * env;
      } else if (gesture.gesture === "present") {
        swayX += 2.5 * env;
        headTiltDeg += 2.0 * env;
      } else if (gesture.gesture === "hold") {
        headNodY -= 1.2 * env;
      }
    }
  }

  return { swayX, headTiltDeg: clamp(headTiltDeg, -14, 14), headNodY: clamp(headNodY, -6, 8) };
}

export function computeAstraPersonFrame(input: AstraPersonRigInput): AstraPersonRigFrame {
  const t = Number.isFinite(input.timeSec) ? input.timeSec : 0;
  const v = clamp01(input.voiceLevel);
  const breath = Math.sin(t * TAU * 0.22);
  const breatheY = breath * 2.2;

  const cur = sampleHeadMotion(t, input.emotion, input.phase, v, input.activeGesture);
  // Lagged sampling drives spring-damper hair secondary motion (organic inertia behind nods & tilts)
  const lagGesture =
    input.activeGesture && input.activeGesture.ageSec >= 0.14
      ? { gesture: input.activeGesture.gesture, ageSec: input.activeGesture.ageSec - 0.14 }
      : null;
  const lag1 = sampleHeadMotion(t - 0.14, input.emotion, input.phase, v, lagGesture);
  const lag2 = sampleHeadMotion(t - 0.24, input.emotion, input.phase, v, lagGesture);

  const hair: HairPhysicsPose = {
    leftStrandSwayPx: clamp((cur.headTiltDeg - lag1.headTiltDeg) * 0.85 - cur.swayX * 0.45 + Math.sin(t * TAU * 0.22 - 0.6) * 1.4, -9, 9),
    rightStrandSwayPx: clamp((cur.headTiltDeg - lag2.headTiltDeg) * 0.95 - cur.swayX * 0.45 + Math.sin(t * TAU * 0.22 - 0.9) * 1.4, -9, 9),
    bangsShiftPx: clamp((cur.headTiltDeg - lag1.headTiltDeg) * 0.35, -3.5, 3.5),
    tailLiftPx: clamp((lag1.headNodY - cur.headNodY) * 0.75 + Math.abs(cur.headTiltDeg - lag1.headTiltDeg) * 0.22, -4, 5),
  };

  // Determine active gesture envelope
  let activePosture: AstraPersonRigFrame["activePosture"] =
    input.phase === "speaking" ? "speaking" : input.phase === "listening" ? "listening" : "idle";
  let gId: PersonGestureId = "idle";
  let gEnv = 0;
  let gProg = 0;
  if (input.activeGesture && input.activeGesture.ageSec >= 0) {
    const dur = PERSON_GESTURE_META[input.activeGesture.gesture].durationSec;
    if (input.activeGesture.ageSec < dur) {
      gId = input.activeGesture.gesture;
      gProg = clamp01(input.activeGesture.ageSec / dur);
      gEnv = Math.sin(Math.PI * gProg);
      if (gId !== "idle") activePosture = gId;
    }
  }

  // Face Rig (eyes, independent brows, speech-synced mouth)
  const emotionBrows: Record<EmotionId, [number, number, number, number, number]> = {
    // [leftLift, rightLift, leftTilt, rightTilt, mouthCurve]
    composed: [0, 0, 0, 0, 0.22],
    warm: [1.4, 1.4, -3, 3, 0.55],
    amused: [-0.4, 3.2, 2, -6, 0.48], // poised Rose single-brow lift
    focused: [-1.0, -1.0, 5, -5, 0.05],
    alert: [1.8, 1.8, 7, -7, -0.18],
    concerned: [1.8, 1.8, -8, 8, -0.28],
    celebrating: [2.6, 2.6, -4, 4, 0.72],
  };
  let [lLift, rLift, lTilt, rTilt, mCurve] = emotionBrows[input.emotion];
  let gazeX = Math.sin(t * TAU * 0.19) * 1.1;
  let gazeY = Math.sin(t * TAU * 0.13 + 0.7) * 0.45;

  if (gId === "dry-wit") {
    rLift += 2.6 * gEnv;
    rTilt -= 5 * gEnv;
    mCurve += 0.25 * gEnv;
    gazeX += 1.4 * gEnv;
  } else if (gId === "wave") {
    lLift += 1.6 * gEnv;
    rLift += 1.6 * gEnv;
    mCurve += 0.35 * gEnv;
  } else if (gId === "hold") {
    lLift -= 1.0 * gEnv;
    rLift -= 1.0 * gEnv;
    lTilt += 5 * gEnv;
    rTilt -= 5 * gEnv;
  } else if (gId === "present") {
    lLift += 1.0 * gEnv;
    rLift += 1.0 * gEnv;
    gazeX += 0.8 * gEnv;
  }

  const speaking = input.phase === "speaking" || v > 0.05;
  const face: FaceRigPose = {
    blinkScaleY: computeBlink(t),
    gazeX: clamp(gazeX, -2.5, 2.5),
    gazeY: clamp(gazeY, -1.5, 1.5),
    leftBrowLift: lLift,
    rightBrowLift: rLift,
    leftBrowTiltDeg: lTilt,
    rightBrowTiltDeg: rTilt,
    mouthOpenness: speaking ? clamp01(0.12 + v * 0.82) : 0.04,
    mouthWidth: speaking ? 12.5 + v * 4.5 : 13.5,
    mouthCurve: clamp(mCurve, -0.6, 0.85),
    mouthAsymmetry: input.emotion === "amused" || gId === "dry-wit" ? 0.38 : 0,
  };

  // Skeletal Arms + Hands + 5 Fingers per hand
  // Shoulders move gently with breathing & idle sway
  const torsoTiltDeg = clamp(cur.swayX * 0.55, -3.5, 3.5);
  const leftShoulder: Vec2 = { x: 84 + cur.swayX * 0.5, y: 126 + breatheY * 0.8 };
  const rightShoulder: Vec2 = { x: 156 + cur.swayX * 0.5, y: 126 + breatheY * 0.8 };

  // Default poised executive idle arm angles (arms relaxed near waist, hands poised)
  let lUpper = -14 + breath * 1.4;
  let lFore = 34;
  let lWrist = 8;
  let lCurls: [number, number, number, number, number] = [0.25, 0.35, 0.42, 0.48, 0.52];
  let lSpread = 0.25;

  let rUpper = 14 - breath * 1.4;
  let rFore = -34;
  let rWrist = -8;
  let rCurls: [number, number, number, number, number] = [0.25, 0.35, 0.42, 0.48, 0.52];
  let rSpread = 0.25;

  // Subtle conversational hand emphasis while speaking
  if (speaking) {
    rUpper += 10 + v * 12;
    rFore -= 38 + v * 28 + Math.sin(t * TAU * 1.3) * v * 10;
    rWrist += 12;
    rCurls = [0.15, 0.14, 0.18, 0.25, 0.3];
    rSpread = 0.55;
  }

  // Gesture overrides (Professional & Casual)
  if (gId === "present") {
    // Open-palm poised executive briefing gesture (right forearm sweeps outward with open fingers)
    rUpper = 14 + 28 * gEnv;
    rFore = -34 + 62 * gEnv;
    rWrist = 16 * gEnv;
    rCurls = [0.08, 0.06, 0.08, 0.12, 0.16];
    rSpread = 0.72 * gEnv + 0.25 * (1 - gEnv);
    lUpper = -14 - 8 * gEnv;
    lFore = 34 + 28 * gEnv;
  } else if (gId === "hold") {
    // Calm authoritative raised palm ("pause before pushing")
    rUpper = 14 + 48 * gEnv;
    rFore = -34 + 114 * gEnv;
    rWrist = 8 * gEnv;
    rCurls = [0.05, 0.04, 0.04, 0.05, 0.08];
    rSpread = 0.85;
  } else if (gId === "wave") {
    // Friendly relaxed casual wave (raised right hand oscillating gently with open fingers)
    const waveOsc = Math.sin(gProg * TAU * 2.5) * 18 * gEnv;
    rUpper = 14 + 56 * gEnv;
    rFore = -34 + 124 * gEnv + waveOsc * 0.55;
    rWrist = waveOsc;
    rCurls = [0.06, 0.05, 0.05, 0.08, 0.12];
    rSpread = 0.82;
  } else if (gId === "dry-wit") {
    // Poised Rose 30% chin-rest / index finger touch gesture
    lUpper = -14 - 38 * gEnv;
    lFore = 34 - 122 * gEnv;
    lWrist = -14 * gEnv;
    lCurls = [0.3, 0.08, 0.65, 0.75, 0.8];
    lSpread = 0.35;
  } else if (gId === "nod") {
    // Subtle poised double-hand compose during executive nod
    lUpper = -14 - 4 * gEnv;
    lFore = 34 + 18 * gEnv;
    rUpper = 14 + 4 * gEnv;
    rFore = -34 - 18 * gEnv;
  }

  const leftArm = solveArmFK({
    shoulder: leftShoulder,
    side: -1,
    upperDeg: lUpper,
    forearmDeg: lFore,
    wristAngleDeg: lWrist,
    fingerCurls: lCurls,
    fingerSpread: lSpread,
  });

  const rightArm = solveArmFK({
    shoulder: rightShoulder,
    side: 1,
    upperDeg: rUpper,
    forearmDeg: rFore,
    wristAngleDeg: rWrist,
    fingerCurls: rCurls,
    fingerSpread: rSpread,
  });

  return {
    breatheY,
    swayX: cur.swayX,
    torsoTiltDeg,
    headTiltDeg: cur.headTiltDeg,
    headNodY: cur.headNodY,
    face,
    hair,
    leftArm,
    rightArm,
    activePosture,
    palette: ASTRA_PERSON_PALETTE,
    voiceLevel: v,
  };
}