/** Pure, deterministic animation math for the voice-reactive Rose-style egg. No DOM, no randomness. */
import type { AntennaSignal, EmotionId, LatencyProfileId, MouthSignal } from "./emotions";

export type EggRigPhase = "idle" | "listening" | "latency-hold" | "pre-dip" | "speaking" | "settling";

export interface EggMoodPalette {
  rimHex: string;
  glowHex: string;
  cheekHex: string;
  mouthHex: string;
  bgTint: string;
}

/** Tight flat-colour sets per emotion: rim + glow + cheek + mouth + a faint background tint. */
export const EGG_MOOD_PALETTES: Record<EmotionId, EggMoodPalette> = {
  composed: { rimHex: "#E8C39E", glowHex: "#E8C39E", cheekHex: "#7A5A48", mouthHex: "#E8C39E", bgTint: "#1C1714" },
  warm: { rimHex: "#FFB68A", glowHex: "#FFB68A", cheekHex: "#C46A56", mouthHex: "#FFC9A6", bgTint: "#231813" },
  amused: { rimHex: "#C9A8FF", glowHex: "#C9A8FF", cheekHex: "#8F6BC4", mouthHex: "#DCC4FF", bgTint: "#1D1724" },
  focused: { rimHex: "#7FD4FF", glowHex: "#7FD4FF", cheekHex: "#3E7C99", mouthHex: "#A6E2FF", bgTint: "#121A20" },
  alert: { rimHex: "#FF6B5E", glowHex: "#FF6B5E", cheekHex: "#A8403A", mouthHex: "#FF8F84", bgTint: "#241513" },
  concerned: { rimHex: "#6C8EBF", glowHex: "#6C8EBF", cheekHex: "#4A6288", mouthHex: "#8FAAD2", bgTint: "#141A24" },
  celebrating: { rimHex: "#FFD84D", glowHex: "#FFD84D", cheekHex: "#D98A3A", mouthHex: "#FFE585", bgTint: "#241E12" },
};


/** Curated flat high-contrast mood themes borrowed from Type Garden saved-reel analysis. */
export type EggThemeId = "rose-noir" | "midnight" | "moss" | "citrus";
export const EGG_THEME_IDS: readonly EggThemeId[] = ["rose-noir", "midnight", "moss", "citrus"] as const;

export interface EggThemeSwatch {
  id: EggThemeId;
  label: string;
  swatchHex: string;
  override?: Partial<EggMoodPalette>;
}

export const EGG_THEME_SWATCHES: Record<EggThemeId, EggThemeSwatch> = {
  "rose-noir": { id: "rose-noir", label: "Rose Noir", swatchHex: "#E8C39E" },
  midnight: {
    id: "midnight",
    label: "Midnight",
    swatchHex: "#7FD4FF",
    override: { rimHex: "#8CD8FF", glowHex: "#7FD4FF", cheekHex: "#3C6E9C", mouthHex: "#B5E6FF", bgTint: "#101724" },
  },
  moss: {
    id: "moss",
    label: "Moss",
    swatchHex: "#8CE0A8",
    override: { rimHex: "#9BE5B2", glowHex: "#7ED99C", cheekHex: "#4B7F5C", mouthHex: "#C2F2D1", bgTint: "#111D16" },
  },
  citrus: {
    id: "citrus",
    label: "Citrus",
    swatchHex: "#FFD166",
    override: { rimHex: "#FFD86E", glowHex: "#FFC44D", cheekHex: "#B87A35", mouthHex: "#FFE89E", bgTint: "#221A10" },
  },
};

/** Resolve final Egg palette by merging emotion palette with optional Type-Garden theme swatch. Pure. */
export function resolveEggPalette(emotion: EmotionId, theme: EggThemeId = "rose-noir"): EggMoodPalette {
  const base = EGG_MOOD_PALETTES[emotion];
  const ov = EGG_THEME_SWATCHES[theme]?.override;
  return ov ? { ...base, ...ov } : base;
}

/**
 * Type-Garden growth/wither reaction math: typing grows bloom (+0..+1),
 * Backspace plays a reversible wither (-0.5..0), clearing resets cleanly. Pure.
 */
export function computeInputBloom(prevLen: number, nextLen: number, currentBloom: number): number {
  const cur = Number.isFinite(currentBloom) ? currentBloom : 0;
  if (nextLen === 0) return prevLen > 0 ? -0.35 : 0;
  if (nextLen > prevLen) return Math.min(1, Math.max(0.18, cur + 0.14));
  if (nextLen < prevLen) return Math.max(-0.5, cur - 0.28);
  return cur;
}

export interface EggRigInput {
  emotion: EmotionId;
  antenna: AntennaSignal;
  mouth: MouthSignal;
  latencyProfile: LatencyProfileId;
  phase: EggRigPhase;
  /** 0..1, clamped */ voiceLevel: number;
  /** seconds, monotonic clock */ timeSec: number;
  /** 0..1 progress through the current phase, clamped */ phaseProgress: number;
  /** Optional Type-Garden named theme swatch (default rose-noir). */ theme?: EggThemeId;
  /** Optional -1..+1 keystroke growth (+) / backspace wither (-) energy. */ inputBloom?: number;
}

export interface EggRigFrame {
  antennaAngleDeg: number;
  antennaBendPx: number;
  antennaGlow: number;
  tipScale: number;
  eggTiltDeg: number;
  eggBreathY: number;
  mouthOpenness: number;
  mouthCurve: number;
  mouthAsymmetry: number;
  eyeScaleY: number;
  palette: EggMoodPalette;
  phase: EggRigPhase;
  voiceLevel: number;
  /** 0..1 organic bloom ring scale (Type-Garden keystroke growth / wither). */ bloomScale: number;
}

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const clamp01 = (v: number) => clamp(v, 0, 1);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeIn = (t: number) => t * t;
const easeOut = (t: number) => 1 - (1 - t) * (1 - t);

const BLINK_PERIOD_SEC = 4.2;
const BLINK_LEN_SEC = 0.16;
const PRE_DIP_DEG = 9;
const EGG_LAG_SEC = 0.16;

/** Antenna angle (deg) for a phase at a moment. Pure; called twice (now and lagged) to stagger the egg body. */
function antennaAngle(i: EggRigInput, t: number, p: number, v: number): number {
  const a = i.antenna;
  const target = a.tiltDeg;
  const hz = Math.max(0.1, a.pulseHz);
  switch (i.phase) {
    case "idle":
      return target * 0.6 + Math.sin(t * TAU * 0.18) * 2 + Math.sin(t * TAU * hz * 0.5) * 1.2;
    case "listening":
      // attentive forward lean (~4deg) with a sway that grows with the mic level
      return 4 + Math.sin(t * TAU * 0.9) * (1.5 + v * 8) + Math.sin(t * TAU * 2.3) * v * 2.5;
    case "latency-hold": {
      if (i.latencyProfile === "delayed") {
        if (p < 0.6) return 0; // holds completely still
        const q = (p - 0.6) / 0.4;
        return Math.sin(q * TAU * 1.5) * 7 * easeIn(q); // slow wag that builds
      }
      return -easeIn(p) * 3; // subtle anticipation
    }
    case "pre-dip": {
      const dir = target > 0 ? -1 : target < 0 ? 1 : -1; // dip to the opposite side of the target
      const dipEnd = 0.5;
      if (p < dipEnd) return dir * PRE_DIP_DEG * easeIn(p / dipEnd);
      const q = easeOut((p - dipEnd) / (1 - dipEnd));
      return lerp(dir * PRE_DIP_DEG, target, q);
    }
    case "speaking":
      return (
        target +
        Math.sin(t * TAU * hz) * (3 + v * 8) +
        Math.sin(t * TAU * (hz * 2.7 + 1.1)) * v * 3
      );
    case "settling": {
      const k = 1 - easeOut(p);
      return (target + Math.sin(t * TAU * hz) * 3) * k + (1 - k) * (target * 0.6);
    }
  }
}

function blink(t: number): number {
  const ph = ((t % BLINK_PERIOD_SEC) + BLINK_PERIOD_SEC) % BLINK_PERIOD_SEC;
  if (ph >= BLINK_LEN_SEC) return 1;
  return Math.min(1, 1 - 0.92 * Math.sin((Math.PI * ph) / BLINK_LEN_SEC));
}

export function computeEggRigFrame(input: EggRigInput): EggRigFrame {
  const v = clamp01(input.voiceLevel);
  const p = clamp01(input.phaseProgress);
  const t = Number.isFinite(input.timeSec) ? input.timeSec : 0;
  const i = input;
  const a = i.antenna;

  const bloomRaw = clamp(i.inputBloom ?? 0, -1, 1);
  const bloomOffsetDeg = bloomRaw < 0 ? bloomRaw * 7 : bloomRaw * 3.5;
  const angle = antennaAngle(i, t, p, v) + bloomOffsetDeg;
  // Egg body lags the antenna and moves only ~0.22x as far, so the two are never in mechanical lockstep.
  const lagAngle = antennaAngle(i, t - EGG_LAG_SEC, clamp01(p - 0.08), v);
  const breath = Math.sin(t * TAU * 0.22);
  const eggTiltDeg = lagAngle * 0.22 + Math.sin(t * TAU * 0.13 + 1.3) * 0.6;
  const eggBreathY = breath * 2.2 + (i.phase === "speaking" ? v * 1.5 : 0);
  const bend = clamp((angle - lagAngle) * 0.6 + angle * 0.12, -9, 9);

  let glow = a.glowIntensity * (0.8 + 0.2 * Math.sin(t * TAU * Math.max(0.1, a.pulseHz)));
  let tipScale = 1 + 0.04 * Math.sin(t * TAU * 0.5) + bloomRaw * 0.14;
  if (i.phase === "listening") glow = glow + 0.25 + v * 0.3;
  if (i.phase === "speaking") {
    glow = glow * 0.8 + v * 0.4;
    tipScale = 1 + v * 0.35 + 0.05 * Math.sin(t * TAU * Math.max(0.1, a.pulseHz));
  }
  if (i.phase === "settling") glow = lerp(glow + 0.2, glow, easeOut(p));

  let mouthOpenness: number;
  if (i.phase === "speaking") {
    mouthOpenness = Math.min(1, Math.max(0.06, i.mouth.openness * 0.45 + v * 0.78));
  } else if (i.phase === "listening") {
    mouthOpenness = clamp01(0.1 + v * 0.12);
  } else if (i.phase === "settling") {
    mouthOpenness = lerp(clamp01(i.mouth.openness * 0.45 + 0.15), i.mouth.openness, easeOut(p));
  } else {
    mouthOpenness = clamp01(i.mouth.openness);
  }

  return {
    antennaAngleDeg: angle,
    antennaBendPx: bend,
    antennaGlow: clamp01(glow),
    tipScale,
    eggTiltDeg,
    eggBreathY,
    mouthOpenness,
    mouthCurve: clamp(i.mouth.curve, -1, 1),
    mouthAsymmetry: clamp(i.mouth.asymmetry, -1, 1),
    eyeScaleY: blink(t),
    palette: resolveEggPalette(i.emotion, i.theme),
    phase: i.phase,
    voiceLevel: v,
    bloomScale: clamp01(0.15 + Math.max(0, bloomRaw) * 0.85 + v * 0.25 - Math.max(0, -bloomRaw) * 0.15),
  };
}
