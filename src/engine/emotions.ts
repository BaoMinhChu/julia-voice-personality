/** Seven Julia emotion states with prosody, cloud payloads and the antenna + mouth telemetry contract. */

export type EmotionId =
  | "composed"
  | "warm"
  | "amused"
  | "focused"
  | "alert"
  | "concerned"
  | "celebrating";

export const EMOTION_IDS: EmotionId[] = [
  "composed",
  "warm",
  "amused",
  "focused",
  "alert",
  "concerned",
  "celebrating",
];

export type AntennaMode = "steady" | "breathe" | "tilt-wink" | "pulse-sharp" | "dip-soft" | "sparkle";

/** Exact JSON telemetry contract the future egg antenna animation consumes. */
export interface AntennaSignal {
  colorHex: string;
  tiltDeg: number;
  pulseHz: number;
  glowIntensity: number;
  mode: AntennaMode;
}

export type MouthShape =
  | "neutral-poised"
  | "warm-smile"
  | "smirk-tease"
  | "focused-line"
  | "firm-set"
  | "soft-concern"
  | "bright-grin";

/** Mouth telemetry for the egg face. */
export interface MouthSignal {
  shape: MouthShape;
  /** 0..1 how open the mouth is */ openness: number;
  /** -1..1 negative = frown, positive = smile */ curve: number;
  /** -1..1 negative = left side lifts, positive = right side lifts */ asymmetry: number;
  hint: string;
}

export type LatencyProfileId = "fast" | "medium" | "delayed";
export const LATENCY_PROFILE_IDS: LatencyProfileId[] = ["fast", "medium", "delayed"];
/** Recommended default. */
export const DEFAULT_LATENCY_PROFILE: LatencyProfileId = "medium";

export type LatencyBehavior = "quick-start" | "pre-dip" | "still-then-slow-wag";

/** How long the egg antenna waits before reacting to a new emotion. */
export interface LatencyProfile {
  id: LatencyProfileId;
  label: string;
  minMs: number;
  maxMs: number;
  behavior: LatencyBehavior;
  /** Small dip before the main move. */ preDip: boolean;
  /** Stays still, then wags slowly. */ slowWag: boolean;
}

export const LATENCY_PROFILES: Record<LatencyProfileId, LatencyProfile> = {
  fast: { id: "fast", label: "Fast", minMs: 120, maxMs: 200, behavior: "quick-start", preDip: false, slowWag: false },
  medium: { id: "medium", label: "Medium", minMs: 350, maxMs: 500, behavior: "pre-dip", preDip: true, slowWag: false },
  delayed: { id: "delayed", label: "Delayed", minMs: 800, maxMs: 1200, behavior: "still-then-slow-wag", preDip: false, slowWag: true },
};

/** One sampled latency. The four rules hold for every profile and every draw. */
export interface ResolvedAntennaLatency {
  profileId: LatencyProfileId;
  minMs: number;
  maxMs: number;
  behavior: LatencyBehavior;
  preDip: boolean;
  slowWag: boolean;
  /** Never zero: always >= 1. */ sampledDelayMs: number;
  easing: "ease-in";
  interruptible: true;
  jitterPct: 20;
}

const JITTER_PCT = 20;

/** Pick a base in [minMs, maxMs], apply a jitter factor in [0.8, 1.2], round, clamp >= 1. rng must return [0, 1]. */
export function resolveAntennaLatency(
  profileId: LatencyProfileId = DEFAULT_LATENCY_PROFILE,
  rng: () => number = Math.random,
): ResolvedAntennaLatency {
  const p = LATENCY_PROFILES[profileId] ?? LATENCY_PROFILES[DEFAULT_LATENCY_PROFILE];
  const base = p.minMs + rng() * (p.maxMs - p.minMs);
  const jitter = 1 + ((rng() * 2 - 1) * JITTER_PCT) / 100;
  return {
    profileId: p.id,
    minMs: p.minMs,
    maxMs: p.maxMs,
    behavior: p.behavior,
    preDip: p.preDip,
    slowWag: p.slowWag,
    sampledDelayMs: Math.max(1, Math.round(base * jitter)),
    easing: "ease-in",
    interruptible: true,
    jitterPct: JITTER_PCT,
  };
}

/** Combined face telemetry: antenna + mouth + antenna response latency. */
export interface ExpressionSignal {
  antenna: AntennaSignal;
  mouth: MouthSignal;
  latency: ResolvedAntennaLatency;
}

export interface Prosody {
  /** speechSynthesis rate, 0.5..1.5 */ rate: number;
  /** speechSynthesis pitch, 0.5..1.5 */ pitch: number;
  /** 0..1 */ volume: number;
  /** pause between beats, ms */ pauseMs: number;
  breathHint: string;
}

export interface AzureStyle {
  voice: string;
  style: string;
  styleDegree: number;
  ratePct: string;
  pitchPct: string;
}

export interface KokoroConfig {
  voice: string;
  speed: number;
}

export interface EmotionProfile {
  id: EmotionId;
  label: string;
  summary: string;
  whenToUse: string;
  prosody: Prosody;
  azureSsml: AzureStyle;
  geminiDirective: string;
  kokoroConfig: KokoroConfig;
  antennaSignal: AntennaSignal;
  mouthSignal: MouthSignal;
}

const AZURE_VOICE = "en-US-AriaNeural";
const BASE =
  "Speak as Julia: one cohesive voice, 70% organised Secretary Julia (professional, structured, concise) and 30% Rose (playful, teasing, light sass). Poised, warm, sharp female chief executive; natural pacing, never a robotic assistant readout. ";

export const EMOTIONS: Record<EmotionId, EmotionProfile> = {
  composed: {
    id: "composed",
    label: "Composed",
    summary: "Even, organised default; quiet authority with a flicker of Rose.",
    whenToUse: "Status, plain answers, anything without a stronger signal.",
    prosody: { rate: 0.95, pitch: 1.0, volume: 0.9, pauseMs: 320, breathHint: "slow, even exhale between clauses" },
    azureSsml: { voice: AZURE_VOICE, style: "chat", styleDegree: 0.7, ratePct: "-4%", pitchPct: "+0%" },
    geminiDirective: BASE + "Tone: calm, composed and measured; tidy, structured, answer first. A faint half-smile is the only Rose in the room.",
    kokoroConfig: { voice: "af_heart", speed: 0.95 },
    antennaSignal: { colorHex: "#E8C39E", tiltDeg: 0, pulseHz: 0.25, glowIntensity: 0.45, mode: "steady" },
    mouthSignal: { shape: "neutral-poised", openness: 0.1, curve: 0.15, asymmetry: 0, hint: "level and poised, a faint half-smile" },
  },
  warm: {
    id: "warm",
    label: "Warm",
    summary: "Softer, closer check-in; Julia first, a little Rose in the teasing care.",
    whenToUse: "Check-ins, encouragement, end-of-day, caring about Sir.",
    prosody: { rate: 0.9, pitch: 1.05, volume: 0.85, pauseMs: 380, breathHint: "soft, audible smile on the vowels" },
    azureSsml: { voice: AZURE_VOICE, style: "friendly", styleDegree: 1.0, ratePct: "-8%", pitchPct: "+2%" },
    geminiDirective: BASE + "Tone: warm and close, gently caring, softer volume, like speaking across a quiet desk; a light affectionate tease is allowed, then back to caring.",
    kokoroConfig: { voice: "af_bella", speed: 0.92 },
    antennaSignal: { colorHex: "#FFB68A", tiltDeg: 6, pulseHz: 0.4, glowIntensity: 0.6, mode: "breathe" },
    mouthSignal: { shape: "warm-smile", openness: 0.25, curve: 0.55, asymmetry: 0, hint: "soft, even smile" },
  },
  amused: {
    id: "amused",
    label: "Amused",
    summary: "Dry wit with Rose's teasing sass; a raised eyebrow you can hear.",
    whenToUse: "Gentle irony, self-aware asides, when Sir does the predictable thing.",
    prosody: { rate: 0.97, pitch: 1.08, volume: 0.9, pauseMs: 420, breathHint: "tiny beat before the punchline, then stop" },
    azureSsml: { voice: AZURE_VOICE, style: "cheerful", styleDegree: 0.8, ratePct: "-2%", pitchPct: "+4%" },
    geminiDirective: BASE + "Tone: dry, amused and playfully teasing (the Rose 30% at its loudest); deadpan, pause just before the punchline, underplay it, then return to crisp Secretary Julia.",
    kokoroConfig: { voice: "bf_emma", speed: 0.97 },
    antennaSignal: { colorHex: "#C9A8FF", tiltDeg: -14, pulseHz: 0.8, glowIntensity: 0.65, mode: "tilt-wink" },
    mouthSignal: { shape: "smirk-tease", openness: 0.15, curve: 0.45, asymmetry: -0.7, hint: "one-sided smirk, left corner lifted" },
  },
  focused: {
    id: "focused",
    label: "Focused",
    summary: "Crisp, ordered, decision-ready; pure Secretary Julia.",
    whenToUse: "Scoping, priorities, trade-offs, decisions.",
    prosody: { rate: 1.02, pitch: 0.97, volume: 0.92, pauseMs: 260, breathHint: "short clean beats, each item its own breath" },
    azureSsml: { voice: AZURE_VOICE, style: "narration-professional", styleDegree: 1.0, ratePct: "+2%", pitchPct: "-2%" },
    geminiDirective: BASE + "Tone: crisp, focused and decisive; organised Secretary Julia at full strength, enumerate clearly with a clean beat between items, no teasing.",
    kokoroConfig: { voice: "af_bella", speed: 1.02 },
    antennaSignal: { colorHex: "#7FD4FF", tiltDeg: 2, pulseHz: 0.6, glowIntensity: 0.7, mode: "steady" },
    mouthSignal: { shape: "focused-line", openness: 0.05, curve: 0.05, asymmetry: 0.1, hint: "thin, level, concentrated line" },
  },
  alert: {
    id: "alert",
    label: "Alert",
    summary: "Firm, crisp and organised; calm but serious, sass switched off.",
    whenToUse: "Clashes, warnings, deadlines, anything needing attention before it bites.",
    prosody: { rate: 1.06, pitch: 0.96, volume: 1.0, pauseMs: 220, breathHint: "tight, no trailing off, stress the key noun" },
    azureSsml: { voice: AZURE_VOICE, style: "newscast-casual", styleDegree: 1.2, ratePct: "+6%", pitchPct: "-3%" },
    geminiDirective: BASE + "Tone: alert and firm but never panicked; organised Secretary Julia, problem first, then the options in order, stress the key detail, brisk pace, no teasing.",
    kokoroConfig: { voice: "af_bella", speed: 1.08 },
    antennaSignal: { colorHex: "#FF6B5E", tiltDeg: 10, pulseHz: 2.0, glowIntensity: 0.9, mode: "pulse-sharp" },
    mouthSignal: { shape: "firm-set", openness: 0.08, curve: -0.1, asymmetry: 0, hint: "set jaw, flat firm mouth" },
  },
  concerned: {
    id: "concerned",
    label: "Concerned",
    summary: "Lower, slower, honest about a setback; sass fully off.",
    whenToUse: "Failures, crashes, apologies, bad news told straight.",
    prosody: { rate: 0.88, pitch: 0.93, volume: 0.82, pauseMs: 450, breathHint: "lower, slower, a held breath before the bad news" },
    azureSsml: { voice: AZURE_VOICE, style: "empathetic", styleDegree: 1.1, ratePct: "-10%", pitchPct: "-4%" },
    geminiDirective: BASE + "Tone: concerned and sincere, lower and slower; own the setback plainly and in order, no teasing, a trace of Rose warmth only in the care.",
    kokoroConfig: { voice: "bf_emma", speed: 0.88 },
    antennaSignal: { colorHex: "#6C8EBF", tiltDeg: -18, pulseHz: 0.3, glowIntensity: 0.35, mode: "dip-soft" },
    mouthSignal: { shape: "soft-concern", openness: 0.12, curve: -0.4, asymmetry: 0.2, hint: "soft downturn, slight inner tension" },
  },
  celebrating: {
    id: "celebrating",
    label: "Celebrating",
    summary: "Bright and lifted, still poised; Rose gets a victory lap.",
    whenToUse: "Shipped, live, passed, a clean win.",
    prosody: { rate: 1.04, pitch: 1.12, volume: 1.0, pauseMs: 300, breathHint: "lifted, open vowels, let the win breathe" },
    azureSsml: { voice: AZURE_VOICE, style: "excited", styleDegree: 1.1, ratePct: "+4%", pitchPct: "+6%" },
    geminiDirective: BASE + "Tone: quietly thrilled; bright and lifted but still poised. A pleased smile with a playful, teasing told-you-so edge (Rose), then a crisp one-line recap (Secretary Julia). Not a cheerleader.",
    kokoroConfig: { voice: "af_heart", speed: 1.05 },
    antennaSignal: { colorHex: "#FFD84D", tiltDeg: 12, pulseHz: 1.5, glowIntensity: 1.0, mode: "sparkle" },
    mouthSignal: { shape: "bright-grin", openness: 0.55, curve: 0.9, asymmetry: 0.15, hint: "wide bright grin, slightly cheeky" },
  },
};

export function getExpressionSignal(
  id: EmotionId,
  latencyProfile: LatencyProfileId = DEFAULT_LATENCY_PROFILE,
  rng?: () => number,
): ExpressionSignal {
  const p = EMOTIONS[id];
  return { antenna: p.antennaSignal, mouth: p.mouthSignal, latency: resolveAntennaLatency(latencyProfile, rng) };
}

export function getEmotionProfile(id: EmotionId): EmotionProfile {
  return EMOTIONS[id];
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildAzureSsml(text: string, emotionId: EmotionId): string {
  const a = EMOTIONS[emotionId].azureSsml;
  return (
    `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="en-US">` +
    `<voice name="${a.voice}">` +
    `<mstts:express-as style="${a.style}" styledegree="${a.styleDegree}">` +
    `<prosody rate="${a.ratePct}" pitch="${a.pitchPct}">${escapeXml(text)}</prosody>` +
    `</mstts:express-as></voice></speak>`
  );
}
