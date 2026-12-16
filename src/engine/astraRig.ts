/**
 * Julia Astra Visual Rig — pure deterministic 60fps physics & geometry engine.
 * Design spec: premium tech (NOT cute mascot), deep navy / charcoal / soft white matte glass,
 * smooth egg foundation, dual antennae emotion (tilt / twitch / flatten), subtle mouth line speech sync,
 * breathing idle, and damped-spring soft bounce commands. Zero DOM, zero randomness.
 */
import type { EmotionId } from "./emotions";
import type { EggRigPhase } from "./eggRig";

export type AstraCommandId = "tilt" | "twitch" | "flatten" | "soft-bounce";
export const ASTRA_COMMAND_IDS: readonly AstraCommandId[] = ["tilt", "twitch", "flatten", "soft-bounce"] as const;

export const ASTRA_COMMAND_LABELS: Record<AstraCommandId, string> = {
  tilt: "Antenna Tilt",
  twitch: "Antenna Twitch",
  flatten: "Antenna Flatten",
  "soft-bounce": "Soft Bounce",
};

/** Deep navy / charcoal / soft white matte glass material tokens (zero neon-mascot colors). */
export interface AstraMaterialPalette {
  stageBgTop: string;
  stageBgBottom: string;
  shellHighlight: string;
  shellMid: string;
  shellDeep: string;
  glassRim: string;
  accentGlow: string;
  mouthLine: string;
  antennaStroke: string;
  tipCore: string;
}

export const ASTRA_BASE_PALETTE: AstraMaterialPalette = {
  stageBgTop: "#0B1220",     // deep navy
  stageBgBottom: "#141B29",  // deep charcoal-navy
  shellHighlight: "#2A3446", // frosted matte glass highlight
  shellMid: "#1B2230",       // brushed charcoal core
  shellDeep: "#0F1624",      // deep navy base
  glassRim: "#EEF2F7",       // soft white matte glass edge
  accentGlow: "#CBD8EB",     // cool soft-white halo
  mouthLine: "#F2F5FA",      // crisp minimal vocal line
  antennaStroke: "#A7B4C7",  // satin titanium stem
  tipCore: "#F7FAFF",        // soft white micro-LED tip
};

/** Subtle accent tint shifts per emotion while staying strictly inside deep navy / charcoal / soft white. */
const EMOTION_ACCENT_TINTS: Record<EmotionId, { accentGlow: string; mouthLine: string }> = {
  composed: { accentGlow: "#CBD8EB", mouthLine: "#F2F5FA" },
  warm: { accentGlow: "#E5DDD4", mouthLine: "#F6F1EA" },
  amused: { accentGlow: "#D4CEEC", mouthLine: "#F3F0FA" },
  focused: { accentGlow: "#BFD8EE", mouthLine: "#ECF5FC" },
  alert: { accentGlow: "#E8C5C2", mouthLine: "#FAF0EF" },
  concerned: { accentGlow: "#B6C5DB", mouthLine: "#E6EDF7" },
  celebrating: { accentGlow: "#EAE3CE", mouthLine: "#FAF7EE" },
};

export interface AstraCommandPulse {
  command: AstraCommandId;
  /** Elapsed seconds since command trigger (0..durationSec). */
  ageSec: number;
}

export interface AstraRigInput {
  emotion: EmotionId;
  phase: EggRigPhase;
  /** Live speech energy 0..1 from Gemini Live AnalyserNode or Browser TTS envelope. */
  voiceLevel: number;
  /** Monotonic clock in seconds. */
  timeSec: number;
  /** Optional active one-shot gesture command (tilt / twitch / flatten / soft-bounce). */
  activeCommand?: AstraCommandPulse | null;
  /** Optional -1..+1 keystroke growth/wither energy (from Type-Garden reel upgrade). */
  inputBloom?: number;
}

export interface AstraAntennaPose {
  /** Angle in degrees from vertical (negative = lean left, positive = lean right). */
  angleDeg: number;
  /** Quadratic curve flex in px. */
  bendPx: number;
  /** Tip micro-LED luminance 0..1. */
  tipGlow: number;
  /** Tip radius scale. */
  tipScale: number;
}

export interface AstraMouthLinePose {
  /** Half-width of the minimal horizontal vocal line in SVG units. */
  halfWidth: number;
  /** Subtle vertical wave amplitude driven by speech sync (0 when idle). */
  waveAmp: number;
  /** Secondary harmonic phase (rad) for organic vocal modulation. */
  wavePhase: number;
  /** Subtle smile/tension curve (-1..+1), kept restrained for premium tech feel. */
  curve: number;
  /** Line opacity 0.28..1.0. */
  opacity: number;
  /** Line stroke width 1.5..2.8. */
  strokeWidth: number;
}

export interface AstraRigFrame {
  leftAntenna: AstraAntennaPose;
  rightAntenna: AstraAntennaPose;
  mouthLine: AstraMouthLinePose;
  /** Smooth vertical breathing + soft bounce offset in SVG px (negative = lift up). */
  eggOffsetY: number;
  /** Subtle horizontal tilt in degrees (never cartoonish). */
  eggTiltDeg: number;
  /** Subtle vertical squash/stretch scale during soft bounce (1.0 at rest). */
  eggScaleY: number;
  eggScaleX: number;
  /** Shadow scale inversely coupled to egg height. */
  shadowScale: number;
  /** Ambient glass rim breathing opacity 0.16..0.52. */
  rimOpacity: number;
  /** Current semantic posture tag for status/tests. */
  posture: "breathing" | "tilt" | "twitch" | "flatten" | "soft-bounce" | "speaking" | "listening";
  palette: AstraMaterialPalette;
  voiceLevel: number;
}

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const clamp01 = (v: number) => clamp(v, 0, 1);

/** Base symmetrical dual-antenna rest angles per emotion (left negative = outward left, right positive = outward right). */
const EMOTION_ANTENNA_TARGETS: Record<EmotionId, { left: number; right: number; flatten: number; mouthCurve: number }> = {
  composed: { left: -16, right: 16, flatten: 0, mouthCurve: 0.08 },
  warm: { left: -20, right: 20, flatten: 0, mouthCurve: 0.25 },
  amused: { left: -12, right: 28, flatten: 0, mouthCurve: 0.3 }, // subtle poised asymmetric tilt
  focused: { left: -11, right: 11, flatten: 0, mouthCurve: 0.0 },
  alert: { left: -8, right: 8, flatten: 0, mouthCurve: -0.15 },
  concerned: { left: -34, right: 34, flatten: 0.45, mouthCurve: -0.2 }, // slight sleek flatten
  celebrating: { left: -24, right: 24, flatten: 0, mouthCurve: 0.35 },
};

export const ASTRA_COMMAND_DURATION_SEC: Record<AstraCommandId, number> = {
  tilt: 1.35,
  twitch: 0.65,
  flatten: 1.4,
  "soft-bounce": 0.95,
};

/** Compute one deterministic 60fps frame for the Astra premium-tech dual-antenna matte-glass rig. */
export function computeAstraRigFrame(input: AstraRigInput): AstraRigFrame {
  const t = Number.isFinite(input.timeSec) ? input.timeSec : 0;
  const v = clamp01(input.voiceLevel);
  const bloom = clamp(input.inputBloom ?? 0, -1, 1);
  const em = EMOTION_ANTENNA_TARGETS[input.emotion];
  const tint = EMOTION_ACCENT_TINTS[input.emotion];

  // 1. Breathing idle (calm ~0.24 Hz vertical float + subtle glass rim breath)
  const breathCycle = Math.sin(t * TAU * 0.24);
  const breathY = breathCycle * 2.4;
  let eggOffsetY = breathY;
  let eggTiltDeg = Math.sin(t * TAU * 0.14 + 0.6) * 0.85;
  let eggScaleX = 1;
  let eggScaleY = 1;

  // Base dual-antenna angles with gentle phase-offset breathing sway (organic, never mechanical lockstep)
  let leftAngle = em.left + Math.sin(t * TAU * 0.24 - 0.35) * 1.8 - bloom * 3.0;
  let rightAngle = em.right - Math.sin(t * TAU * 0.24 + 0.25) * 1.8 + bloom * 3.0;
  let leftBend = -2.2 + Math.sin(t * TAU * 0.24) * 0.8;
  let rightBend = 2.2 - Math.sin(t * TAU * 0.24) * 0.8;
  let leftGlow = 0.42 + 0.12 * (0.5 + 0.5 * breathCycle);
  let rightGlow = 0.42 + 0.12 * (0.5 + 0.5 * breathCycle);
  let tipScale = 1.0 + Math.max(0, bloom) * 0.12;
  let posture: AstraRigFrame["posture"] = "breathing";

  // 2. Phase modulation (listening, pre-dip flatten, speaking speech-sync)
  if (input.phase === "listening") {
    posture = "listening";
    leftAngle += 5 + v * 4;
    rightAngle -= 5 + v * 4;
    leftGlow = clamp01(0.65 + v * 0.35);
    rightGlow = clamp01(0.65 + v * 0.35);
    eggTiltDeg += 1.4;
  } else if (input.phase === "pre-dip" || input.phase === "latency-hold") {
    posture = "flatten";
    leftAngle -= 14;
    rightAngle += 14;
    eggOffsetY += 1.5;
  } else if (input.phase === "speaking") {
    posture = "speaking";
    const swayL = Math.sin(t * TAU * 1.35) * (2.5 + v * 7.5);
    const swayR = Math.sin(t * TAU * 1.35 + 0.9) * (2.5 + v * 7.5);
    leftAngle += swayL;
    rightAngle += swayR;
    leftBend += swayL * 0.35;
    rightBend += swayR * 0.35;
    leftGlow = clamp01(0.55 + v * 0.45);
    rightGlow = clamp01(0.55 + v * 0.45);
    tipScale = 1.0 + v * 0.26;
    eggOffsetY -= v * 1.6;
  }

  // 3. Explicit Astra gesture commands: antenna tilt, twitch, flatten, soft bounce
  const cmd = input.activeCommand;
  if (cmd && cmd.ageSec >= 0) {
    const dur = ASTRA_COMMAND_DURATION_SEC[cmd.command];
    if (cmd.ageSec < dur) {
      const p = clamp01(cmd.ageSec / dur);
      const env = Math.sin(Math.PI * p); // smooth 0 -> 1 -> 0 envelope
      if (cmd.command === "tilt") {
        posture = "tilt";
        // Poised asymmetric tilt: both antennae lean right with slight offset + subtle shell tilt
        leftAngle += 18 * env;
        rightAngle += 24 * env;
        leftBend += 4.5 * env;
        rightBend += 5.5 * env;
        eggTiltDeg += 4.2 * env;
        rightGlow = clamp01(rightGlow + 0.35 * env);
      } else if (cmd.command === "twitch") {
        posture = "twitch";
        // Crisp high-frequency micro-twitch impulse damped cleanly to zero
        const damp = Math.exp(-5.2 * p);
        const osc = Math.sin(p * TAU * 4.5);
        leftAngle += osc * 11 * damp;
        rightAngle -= osc * 14 * damp;
        leftBend += osc * 6 * damp;
        rightBend -= osc * 7 * damp;
        leftGlow = clamp01(0.55 + 0.45 * damp);
        rightGlow = clamp01(0.55 + 0.45 * damp);
        tipScale += 0.22 * damp;
      } else if (cmd.command === "flatten") {
        posture = "flatten";
        // Sleek aerodynamic sweep-back / flatten along shell crown
        const holdEnv = p < 0.22 ? p / 0.22 : p > 0.78 ? (1 - p) / 0.22 : 1;
        leftAngle = -54 * holdEnv + leftAngle * (1 - holdEnv);
        rightAngle = 54 * holdEnv + rightAngle * (1 - holdEnv);
        leftBend = -7.5 * holdEnv;
        rightBend = 7.5 * holdEnv;
        eggOffsetY += 3.2 * holdEnv;
        leftGlow = clamp01(0.28 + 0.14 * (1 - holdEnv));
        rightGlow = clamp01(0.28 + 0.14 * (1 - holdEnv));
      } else if (cmd.command === "soft-bounce") {
        posture = "soft-bounce";
        // Damped spring vertical soft bounce + subtle squash-and-stretch + antenna follow-through
        const damp = Math.exp(-3.4 * p);
        const bounce = Math.sin(p * TAU * 1.65) * damp;
        eggOffsetY -= bounce * 10.5;
        eggScaleY = 1 + bounce * 0.045;
        eggScaleX = 1 - bounce * 0.032;
        leftAngle -= bounce * 9.5;
        rightAngle += bounce * 9.5;
        leftGlow = clamp01(0.55 + Math.abs(bounce) * 0.45);
        rightGlow = clamp01(0.55 + Math.abs(bounce) * 0.45);
      }
    }
  }

  // 4. Subtle mouth line synced to speech amplitude (minimal precision hairline when silent)
  const speakingActive = input.phase === "speaking" || v > 0.04;
  const mouthLine: AstraMouthLinePose = {
    halfWidth: speakingActive ? 15 + v * 11 : 13.5,
    waveAmp: speakingActive ? 1.2 + v * 8.2 : 0,
    wavePhase: t * TAU * (3.2 + v * 2.4),
    curve: em.mouthCurve * (speakingActive ? 0.55 : 0.75),
    opacity: speakingActive ? clamp01(0.55 + v * 0.45) : 0.34 + 0.08 * (0.5 + 0.5 * breathCycle),
    strokeWidth: speakingActive ? 1.7 + v * 1.0 : 1.5,
  };

  // Shadow subtly shrinks as egg floats higher
  const shadowScale = clamp(1 + eggOffsetY * 0.015, 0.82, 1.15);
  const rimOpacity = clamp(0.2 + 0.08 * (0.5 + 0.5 * breathCycle) + v * 0.22, 0.16, 0.52);

  return {
    leftAntenna: {
      angleDeg: clamp(leftAngle, -62, 48),
      bendPx: clamp(leftBend, -10, 10),
      tipGlow: clamp01(leftGlow),
      tipScale,
    },
    rightAntenna: {
      angleDeg: clamp(rightAngle, -48, 62),
      bendPx: clamp(rightBend, -10, 10),
      tipGlow: clamp01(rightGlow),
      tipScale,
    },
    mouthLine,
    eggOffsetY,
    eggTiltDeg: clamp(eggTiltDeg, -8, 8),
    eggScaleX,
    eggScaleY,
    shadowScale,
    rimOpacity,
    posture,
    palette: {
      ...ASTRA_BASE_PALETTE,
      accentGlow: tint.accentGlow,
      mouthLine: tint.mouthLine,
    },
    voiceLevel: v,
  };
}