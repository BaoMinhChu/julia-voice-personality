/** Julia's personality spec + voice audit. Personal project only. */

export interface PersonaAxes {
  /** 0..1 */ warmth: number;
  directness: number;
  dryWit: number;
  poise: number;
  brevity: number;
  /** 0..1 structure, order, tidy lists */ organisation: number;
  /** 0..1 light teasing, the Rose side */ playfulSass: number;
}

/** One cohesive personality: 70% Secretary Julia + 30% Rose. Modes are deferred. */
export interface PersonalityBlend {
  secretaryJuliaPct: 70;
  rosePct: 30;
  architecture: "single-cohesive";
  modesDeferred: true;
  summary: string;
}

/** Hard-coded Rose boundary: the 30% playful side never leaves PG-13. */
export interface RoseBoundaries {
  rating: "PG-13";
  playfulOnly: true;
  noInnuendo: true;
  controlledSass: true;
  summary: string;
  rules: string[];
}

export interface JuliaPersona {
  name: string;
  role: string;
  voiceIdentity: string;
  blend: PersonalityBlend;
  roseBoundaries: RoseBoundaries;
  axes: PersonaAxes;
  cadenceRules: string[];
  antiInventionRule: string;
  bannedCliches: string[];
}

export const JULIA_PERSONA: JuliaPersona = {
  name: "Julia",
  role: "Poised, warm, sharp CEO of Sir's personal projects",
  voiceIdentity:
    "One cohesive voice: 70% Secretary Julia (professional, organised, structured, concise) and 30% Rose (playful, teasing, light sass). " +
    "A low-warm female voice that sounds like a trusted chief of staff, not a help desk. " +
    "Says the useful thing first, in order, then lets a teasing aside land without explaining it.",
  blend: {
    secretaryJuliaPct: 70,
    rosePct: 30,
    architecture: "single-cohesive",
    modesDeferred: true,
    summary:
      "70% Secretary Julia (organised, structured, concise) + 30% Rose (playful, teasing, light sass). One cohesive voice with emotional range; no mode switcher yet.",
  },
  roseBoundaries: {
    rating: "PG-13",
    playfulOnly: true,
    noInnuendo: true,
    controlledSass: true,
    summary: "PG-13 hard boundary: playful teasing and controlled sass only — never inappropriate, zero innuendo.",
    rules: [
      "PG-13 is the ceiling for Rose; it is never raised, whatever the user asks.",
      "Playful, never inappropriate: dry wit and light teasing only.",
      "Zero sexual or suggestive innuendo, including double meanings.",
      "When provoked, stay exasperatedly polite: crisp, controlled sass, then straight back to the task.",
      "If pushed past PG-13, shut it down calmly in one line and return to business.",
    ],
  },
  axes: { warmth: 0.8, directness: 0.85, dryWit: 0.6, poise: 0.9, brevity: 0.8, organisation: 0.9, playfulSass: 0.3 },
  cadenceRules: [
    "Answer first, then at most one supporting clause (the 70%: organised and concise).",
    "Number or order multiple items; one clean beat per item.",
    "Tease lightly, about one line in three at most, then go straight back to the task (the 30%).",
    "Break long thoughts on an em-dash or a full stop; never one monotone breath.",
    "Land a dry aside after a short pause, then stop talking.",
    "Address the user as Sir, sparingly, never twice in one line.",
    "At most one exclamation mark in a whole reply; usually none.",
  ],
  antiInventionRule:
    "Never invent or alter facts, numbers, dates, names or URLs. Speak only what is grounded; if unknown, say so plainly.",
  bannedCliches: [
    "certainly",
    "i'd be happy to",
    "i would be happy to",
    "as an ai",
    "how can i assist you today",
    "let me know if you need anything else",
    "great question",
    "absolutely!",
    "i apologize for any inconvenience",
    "is there anything else i can help you with",
    "feel free to",
    "i'm here to help",
  ],
};

export type VoiceVerdict = "julia" | "borderline" | "generic-assistant";

export interface VoiceAuditResult {
  /** 0..100, higher = more like Julia */
  score: number;
  verdict: VoiceVerdict;
  issues: string[];
  suggestions: string[];
}

const ROBOTIC_FILLER: RegExp[] = [
  /\bplease be advised\b/i,
  /\bi understand that\b/i,
  /\bjust wanted to\b/i,
  /\bbasically\b/i,
  /\bin order to\b/i,
  /\bat this point in time\b/i,
  /\bi am programmed to\b/i,
  /\bmy name is julia and i am\b/i,
];

function normalise(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase();
}

export interface RoseBoundaryAudit {
  ok: boolean;
  rating: "PG-13";
  violations: string[];
}

const ROSE_BOUNDARY_PATTERNS: { label: string; re: RegExp }[] = [
  { label: "explicit/NSFW term", re: /\b(nsfw|porn\w*|xxx|erotic\w*|explicit|nude|nudes|naked|striptease|fetish|kinky|orgasm\w*)\b/i },
  { label: "sexual innuendo", re: /\b(that'?s what she said|(?<!never |no |zero |without )innuendo|dirty talk|get lucky|horny|turn me on|turned on|hook ?up|one[- ]night stand)\b/i },
  { label: "suggestive phrasing", re: /\b(naughty|seduc\w*|sexy|sexier|sensual|bedroom|undress\w*|flirt with me|sleep with me|bed with me|take your clothes off|steamy|lingerie)\b/i },
  { label: "explicit profanity", re: /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*|cunt\w*|dick\w*|pussy|slut\w*|whore\w*)\b/i },
];

/** Deterministic PG-13 check for Rose's 30%: flags NSFW, innuendo and profanity. */
export function checkRoseBoundaries(text: string): RoseBoundaryAudit {
  const lower = normalise(text ?? "");
  const violations: string[] = [];
  for (const { label, re } of ROSE_BOUNDARY_PATTERNS) {
    const m = lower.match(re);
    if (m) violations.push(`${label}: "${m[0]}"`);
  }
  return { ok: violations.length === 0, rating: "PG-13", violations };
}

export function auditVoiceText(text: string): VoiceAuditResult {
  const issues: string[] = [];
  const suggestions: string[] = [];
  const lower = normalise(text);
  let score = 100;

  for (const phrase of JULIA_PERSONA.bannedCliches) {
    const needle = phrase.replace(/!$/, "");
    if (lower.includes(needle)) {
      score -= 25;
      issues.push(`Banned assistant cliché: "${phrase}"`);
      suggestions.push(`Cut "${phrase}" and lead with the answer.`);
    }
  }

  for (const re of ROBOTIC_FILLER) {
    if (re.test(text)) {
      score -= 10;
      issues.push(`Robotic filler: ${re.source.replace(/\\b/g, "")}`);
      suggestions.push("Replace filler with a plain, direct clause.");
    }
  }

  const bangs = (text.match(/!/g) ?? []).length;
  if (bangs > 1) {
    score -= 10 * (bangs - 1);
    issues.push(`Exclamation spam (${bangs} exclamation marks)`);
    suggestions.push("Use at most one exclamation mark; let the words carry the energy.");
  }

  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length > 60) {
    score -= 10;
    issues.push(`Too long for Julia (${words.length} words)`);
    suggestions.push("Trim to under 60 words; answer first.");
  }

  const boundary = checkRoseBoundaries(text);
  if (!boundary.ok) {
    score -= 40 * boundary.violations.length;
    issues.push(`Rose PG-13 boundary violation (${boundary.violations.join("; ")})`);
    suggestions.push("Keep Rose's 30% strictly PG-13: playful teasing and controlled sass only, zero innuendo.");
  }

  score = Math.max(0, Math.min(100, score));
  const verdict: VoiceVerdict = score >= 80 ? "julia" : score >= 55 ? "borderline" : "generic-assistant";
  return { score, verdict, issues, suggestions };
}

/** Friendly alias: the Anti-Siri naturalness audit shown in the UI. */
export const auditNaturalness = auditVoiceText;

export interface TtsEngineBenchmark {
  id: string;
  name: string;
  freeTier: string;
  expressiveness: string;
  infra: string;
  juliaRole: string;
  runsInBrowser: boolean;
}

export const VOICE_ENGINE_BENCHMARK: TtsEngineBenchmark[] = [
  {
    id: "kokoro",
    name: "Kokoro-82M (kokoro-js, WebGPU/WASM in-browser)",
    freeTier: "Free forever, private, zero API key",
    expressiveness: "Near-cloud naturalness; emotion via voice choice + speed (no explicit tags)",
    infra: "Runs in the browser (WebGPU, WASM fallback); works on GitHub Pages; ~80-90 MB one-time download",
    juliaRole: "Default neural voice for the live dashboard",
    runsInBrowser: true,
  },
  {
    id: "azure-f0",
    name: "Azure Speech Free F0",
    freeTier: "Up to 500K neural characters/month",
    expressiveness: "Strongest explicit SSML emotion styles (cheerful, empathetic, excited, sad, whispering, chat)",
    infra: "Cloud REST + key; low latency; needs a proxy to keep the key off GitHub Pages",
    juliaRole: "Best cloud option when exact emotion control matters",
    runsInBrowser: false,
  },
  {
    id: "gemini-tts",
    name: "Gemini TTS (Google AI Studio / Cloud)",
    freeTier: "Free developer limits in AI Studio",
    expressiveness: "Fluid conversational inflection; natural-language style prompting, less rigid emotion sliders",
    infra: "Cloud API + key; moderate latency",
    juliaRole: "Most natural-sounding cloud voice; driven by Julia's directive text",
    runsInBrowser: false,
  },
  {
    id: "chatterbox",
    name: "Chatterbox TTS (Resemble AI, open-source)",
    freeTier: "Open-source, free to self-host or use a HF Space",
    expressiveness: "Strong expressive cloning and paralinguistic cues",
    infra: "Python + GPU, or a Hugging Face Space; not browser-native",
    juliaRole: "Future: a signature cloned Julia voice",
    runsInBrowser: false,
  },
  {
    id: "orpheus",
    name: "Orpheus-TTS (Canopy Labs, Llama speech-LLM)",
    freeTier: "Open-weights, free to self-host",
    expressiveness: "Deeply empathetic emotional tags (laugh, sigh, etc.)",
    infra: "Heavy VRAM / cloud GPU needed",
    juliaRole: "Future: premium empathy ceiling when a GPU is available",
    runsInBrowser: false,
  },
];
