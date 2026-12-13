import { auditVoiceText, type VoiceAuditResult } from "./persona";
import {
  EMOTIONS,
  buildAzureSsml,
  type AntennaSignal,
  type EmotionId,
  type EmotionProfile,
  type KokoroConfig,
} from "./emotions";

interface Rule {
  emotion: EmotionId;
  weight: number;
  re: RegExp;
}

const r = (emotion: EmotionId, weight: number, re: RegExp): Rule => ({ emotion, weight, re });

const RULES: Rule[] = [
  r("alert", 3, /\b(clash(es|ed|ing)?|conflicts?|overlaps?|double-booked|overbooked)\b/i),
  r("alert", 3, /\b(warning|heads up|urgent|careful|expires?|expiring)\b/i),
  r("alert", 2, /\bdeadline\b/i),
  r("celebrating", 3, /\b(shipped|launched|deployed|went live|all green|merged)\b/i),
  r("celebrating", 3, /\b(is|are|now|went) live\b/i),
  r("celebrating", 2, /\b(passed|nailed it|we won|a win)\b/i),
  r("concerned", 3, /\b(failed|failure|crash(ed|es)?|broke|broken|setback)\b/i),
  r("concerned", 3, /\b(sorry|unfortunately|regret)\b/i),
  r("concerned", 2, /\berrors?\b/i),
  r("amused", 2, /\b(naturally|of course you did|plot twist|as one does|apparently)\b/i),
  r("amused", 2, /\b(shocking|bold of you|ambitious|haha|dry)\b/i),
  r("warm", 2, /\b(how are you|how's it going|take a breath|proud of|eat something|good (morning|evening)|rest up)\b/i),
  r("warm", 2, /\byou've been at\b/i),
  r("focused", 2, /\b(priorit\w+|scope|scoping|decide|decision|trade-?offs?|next step)\b/i),
  r("focused", 1, /\b(first|second|third)\b/i),
];

const PRIORITY: EmotionId[] = ["alert", "celebrating", "concerned", "amused", "warm", "focused", "composed"];

export interface Classification {
  emotion: EmotionId;
  confidence: number;
  matchedSignals: string[];
}

export function classifyEmotion(text: string): Classification {
  const scores = new Map<EmotionId, number>();
  const signals: Record<string, string[]> = {};
  for (const rule of RULES) {
    const m = text.match(rule.re);
    if (m) {
      scores.set(rule.emotion, (scores.get(rule.emotion) ?? 0) + rule.weight);
      (signals[rule.emotion] ??= []).push(m[0].toLowerCase());
    }
  }
  let best: EmotionId = "composed";
  let bestScore = 0;
  for (const id of PRIORITY) {
    const s = scores.get(id) ?? 0;
    if (s > bestScore) {
      best = id;
      bestScore = s;
    }
  }
  if (bestScore === 0) return { emotion: "composed", confidence: 0.4, matchedSignals: [] };
  const total = [...scores.values()].reduce((a, b) => a + b, 0);
  const confidence = Math.round(Math.min(0.98, 0.45 + 0.1 * bestScore) * (bestScore / total) * 100) / 100;
  return { emotion: best, confidence, matchedSignals: signals[best] ?? [] };
}

/** Split on em-dashes, ellipses and sentence boundaries. Concatenating the beats never loses characters except whitespace. */
export function splitCadenceBeats(text: string): string[] {
  return text
    .split(/(?<=—)\s*|(?<=…)\s*|(?<=[.!?])\s+/)
    .map((b) => b.trim())
    .filter(Boolean);
}

export interface SpeechPlan {
  /** Strictly verbatim input. */
  text: string;
  emotion: EmotionId;
  confidence: number;
  matchedSignals: string[];
  profile: EmotionProfile;
  audit: VoiceAuditResult;
  beats: string[];
  azureSsml: string;
  geminiDirective: string;
  kokoroConfig: KokoroConfig;
  antennaSignal: AntennaSignal;
}

export function buildSpeechPlan(text: string, overrideEmotion?: EmotionId): SpeechPlan {
  const c = classifyEmotion(text);
  const emotion = overrideEmotion ?? c.emotion;
  const profile = EMOTIONS[emotion];
  return {
    text,
    emotion,
    confidence: overrideEmotion ? 1 : c.confidence,
    matchedSignals: overrideEmotion ? [] : c.matchedSignals,
    profile,
    audit: auditVoiceText(text),
    beats: splitCadenceBeats(text),
    azureSsml: buildAzureSsml(text, emotion),
    geminiDirective: profile.geminiDirective,
    kokoroConfig: profile.kokoroConfig,
    antennaSignal: profile.antennaSignal,
  };
}

export interface SampleLine {
  emotion: EmotionId;
  text: string;
}

export const JULIA_SAMPLE_LINES: SampleLine[] = [
  { emotion: "composed", text: "Morning, Sir. Three things on the board, none on fire. The Dots Engine preview is still where you left it." },
  { emotion: "warm", text: "Sir, you've been at this since breakfast. Eat something, and I'll keep the Dots Engine preview warm for you." },
  { emotion: "amused", text: "The zero-spend guardrail held again. Naturally, you tried to expense a coffee to the egg dashboard anyway." },
  { emotion: "focused", text: "Two priorities, Sir. First, the Rose-style egg dashboard layout; second, the voice module. Decide which one gets tonight." },
  { emotion: "alert", text: "Heads up: Visa Hour clashes with the Friday 6pm call. Fri to Sun at 6pm is blocked, so one of them has to move." },
  { emotion: "concerned", text: "Sorry, Sir. The Dots Engine preview build failed twice, and I'd rather tell you now than dress it up." },
  { emotion: "celebrating", text: "The Rose-style egg dashboard is live. Zero spend, all green, and the antenna is glowing exactly the way you asked." },
];
