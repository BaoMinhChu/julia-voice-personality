/** Seven Julia emotion states with prosody, cloud payloads and the antenna telemetry contract. */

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
}

const AZURE_VOICE = "en-US-AriaNeural";
const BASE = "Speak as Julia: a poised, warm, sharp female chief executive with subtle dry wit. Natural pacing, never a robotic assistant readout. ";

export const EMOTIONS: Record<EmotionId, EmotionProfile> = {
  composed: {
    id: "composed",
    label: "Composed",
    summary: "Even, unhurried default; quiet authority.",
    whenToUse: "Status, plain answers, anything without a stronger signal.",
    prosody: { rate: 0.95, pitch: 1.0, volume: 0.9, pauseMs: 320, breathHint: "slow, even exhale between clauses" },
    azureSsml: { voice: AZURE_VOICE, style: "chat", styleDegree: 0.7, ratePct: "-4%", pitchPct: "+0%" },
    geminiDirective: BASE + "Tone: calm, composed and measured, quiet authority, a faint half-smile.",
    kokoroConfig: { voice: "af_heart", speed: 0.95 },
    antennaSignal: { colorHex: "#E8C39E", tiltDeg: 0, pulseHz: 0.25, glowIntensity: 0.45, mode: "steady" },
  },
  warm: {
    id: "warm",
    label: "Warm",
    summary: "Softer, closer, personal check-in.",
    whenToUse: "Check-ins, encouragement, end-of-day, caring about Sir.",
    prosody: { rate: 0.9, pitch: 1.05, volume: 0.85, pauseMs: 380, breathHint: "soft, audible smile on the vowels" },
    azureSsml: { voice: AZURE_VOICE, style: "friendly", styleDegree: 1.0, ratePct: "-8%", pitchPct: "+2%" },
    geminiDirective: BASE + "Tone: warm and close, gently caring, softer volume, like speaking across a quiet desk.",
    kokoroConfig: { voice: "af_bella", speed: 0.92 },
    antennaSignal: { colorHex: "#FFB68A", tiltDeg: 6, pulseHz: 0.4, glowIntensity: 0.6, mode: "breathe" },
  },
  amused: {
    id: "amused",
    label: "Amused",
    summary: "Dry wit, a raised eyebrow you can hear.",
    whenToUse: "Gentle irony, self-aware asides, when Sir does the predictable thing.",
    prosody: { rate: 0.97, pitch: 1.08, volume: 0.9, pauseMs: 420, breathHint: "tiny beat before the punchline, then stop" },
    azureSsml: { voice: AZURE_VOICE, style: "cheerful", styleDegree: 0.6, ratePct: "-2%", pitchPct: "+4%" },
    geminiDirective: BASE + "Tone: dry, amused, deadpan with a hint of a smile; pause just before the punchline and underplay it.",
    kokoroConfig: { voice: "bf_emma", speed: 0.97 },
    antennaSignal: { colorHex: "#C9A8FF", tiltDeg: -14, pulseHz: 0.8, glowIntensity: 0.65, mode: "tilt-wink" },
  },
  focused: {
    id: "focused",
    label: "Focused",
    summary: "Crisp, structured, decision-ready.",
    whenToUse: "Scoping, priorities, trade-offs, decisions.",
    prosody: { rate: 1.02, pitch: 0.97, volume: 0.92, pauseMs: 260, breathHint: "short clean beats, each item its own breath" },
    azureSsml: { voice: AZURE_VOICE, style: "narration-professional", styleDegree: 1.0, ratePct: "+2%", pitchPct: "-2%" },
    geminiDirective: BASE + "Tone: crisp, focused and decisive; enumerate clearly with a clean beat between items.",
    kokoroConfig: { voice: "af_bella", speed: 1.02 },
    antennaSignal: { colorHex: "#7FD4FF", tiltDeg: 2, pulseHz: 0.6, glowIntensity: 0.7, mode: "steady" },
  },
  alert: {
    id: "alert",
    label: "Alert",
    summary: "Firm, clear, slightly quicker; calm but serious.",
    whenToUse: "Clashes, warnings, deadlines, anything needing attention before it bites.",
    prosody: { rate: 1.06, pitch: 0.96, volume: 1.0, pauseMs: 220, breathHint: "tight, no trailing off, stress the key noun" },
    azureSsml: { voice: AZURE_VOICE, style: "newscast-casual", styleDegree: 1.2, ratePct: "+6%", pitchPct: "-3%" },
    geminiDirective: BASE + "Tone: alert and firm but never panicked; say the problem first, stress the key detail, brisk pace.",
    kokoroConfig: { voice: "af_bella", speed: 1.08 },
    antennaSignal: { colorHex: "#FF6B5E", tiltDeg: 10, pulseHz: 2.0, glowIntensity: 0.9, mode: "pulse-sharp" },
  },
  concerned: {
    id: "concerned",
    label: "Concerned",
    summary: "Lower, slower, honest about a setback.",
    whenToUse: "Failures, crashes, apologies, bad news told straight.",
    prosody: { rate: 0.88, pitch: 0.93, volume: 0.82, pauseMs: 450, breathHint: "lower, slower, a held breath before the bad news" },
    azureSsml: { voice: AZURE_VOICE, style: "empathetic", styleDegree: 1.1, ratePct: "-10%", pitchPct: "-4%" },
    geminiDirective: BASE + "Tone: concerned and sincere, lower and slower; own the setback plainly without melodrama.",
    kokoroConfig: { voice: "bf_emma", speed: 0.88 },
    antennaSignal: { colorHex: "#6C8EBF", tiltDeg: -18, pulseHz: 0.3, glowIntensity: 0.35, mode: "dip-soft" },
  },
  celebrating: {
    id: "celebrating",
    label: "Celebrating",
    summary: "Bright and lifted, still poised.",
    whenToUse: "Shipped, live, passed, a clean win.",
    prosody: { rate: 1.04, pitch: 1.12, volume: 1.0, pauseMs: 300, breathHint: "lifted, open vowels, let the win breathe" },
    azureSsml: { voice: AZURE_VOICE, style: "excited", styleDegree: 1.1, ratePct: "+4%", pitchPct: "+6%" },
    geminiDirective: BASE + "Tone: quietly thrilled; bright and lifted but still poised. A pleased smile, not a cheerleader.",
    kokoroConfig: { voice: "af_heart", speed: 1.05 },
    antennaSignal: { colorHex: "#FFD84D", tiltDeg: 12, pulseHz: 1.5, glowIntensity: 1.0, mode: "sparkle" },
  },
};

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
