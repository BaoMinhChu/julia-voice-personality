/** In-character Personality Test responder: 70% Secretary Julia / 30% Rose. Real facts only; nothing is invented. */
import { classifyEmotion } from "./classifier";
import type { EmotionId } from "./emotions";
import { checkRoseBoundaries } from "./persona";

export interface PersonalityPrompt {
  id: string;
  label: string;
  userText: string;
  expectedEmotion: EmotionId;
  category?: "scenario" | "emotion";
}

/** The 4 core Personality Test scenarios for Julia's 17:00 dry run and 18:00 Sir pitch. Personal only. */
export const CORE_PERSONALITY_SCENARIOS: PersonalityPrompt[] = [
  {
    id: "professional",
    label: "Professional",
    userText: "Give me a brief status update and the top priority next, please.",
    expectedEmotion: "composed",
    category: "scenario",
  },
  {
    id: "casual",
    label: "Casual",
    userText: "Hey Julia, grabbing coffee and checking in — rough morning, need a quick breather.",
    expectedEmotion: "warm",
    category: "scenario",
  },
  {
    id: "difficult",
    label: "Difficult",
    userText: "Everything is behind schedule, I feel stuck, and I'm worried this deadline will slip.",
    expectedEmotion: "concerned",
    category: "scenario",
  },
  {
    id: "professional-sarcasm",
    label: "Professional Sarcasm",
    userText: "Are you done yet? Actually redo it. Wait, change it back. Are you done yet?",
    expectedEmotion: "amused",
    category: "scenario",
  },
];

/** Extra one-tap emotion prompts covering all six pitch emotions. Personal only: no work terms, no invented facts. */
export const EXTRA_EMOTION_PROMPTS: PersonalityPrompt[] = [
  { id: "celebrate", label: "Celebrate a win", userText: "I finally shipped the egg animation!", expectedEmotion: "celebrating", category: "emotion" },
  { id: "tease", label: "Tease Siri", userText: "Be honest, are you better than Siri? Go on, roast her a little.", expectedEmotion: "amused", category: "emotion" },
  { id: "alert", label: "Raise an alarm", userText: "Urgent: my build is broken and I need you to stop me before I push.", expectedEmotion: "alert", category: "emotion" },
  { id: "plan", label: "Ask for the plan", userText: "What's the plan, and what should be my top priority next?", expectedEmotion: "composed", category: "emotion" },
  { id: "warm", label: "Check in", userText: "Morning Julia, I'm a bit tired today. Thanks for being here.", expectedEmotion: "warm", category: "emotion" },
  { id: "worry", label: "Share a worry", userText: "I'm worried I'll slip past my deadline and I feel stuck.", expectedEmotion: "concerned", category: "emotion" },
];

/** All 10 one-tap prompts (4 core scenarios + 6 emotion prompts). Personal only. */
export const PERSONALITY_TEST_PROMPTS: PersonalityPrompt[] = [
  ...CORE_PERSONALITY_SCENARIOS,
  ...EXTRA_EMOTION_PROMPTS,
];

const PG13_REPLY = "Nice try, Sir. Keep it PG-13 — I do dry wit, never innuendo. Back to business.";
const PG13_NOTE = "Hard-coded Rose PG-13 boundary: playful teasing only, zero innuendo — shut down cleanly.";

const ANNOYING_RE =
  /(?<![a-z])(are you done yet|redo it|change it back|hurry up|why (is|are) you so slow|annoying|poke|nag|again\?|whatever|ugh|come on already)(?![a-z])/i;
const PRO_SARCASM_REPLIES = [
  "Right here, Sir — and my patience is holding better than the spec. Lock one version and I'll have it clean in a minute.",
  "Duly noted, Sir — bold strategy changing directions mid-sentence. Pick the version you want and I'll finish it cleanly.",
];
const PRO_SARCASM_NOTE =
  "Professional Sarcasm (PG-13): balanced dry wit — not too passive, not too snappy, straight back to execution.";

export interface JuliaReply {
  userText: string;
  replyText: string;
  emotion: EmotionId;
  matchedCue: string;
  personalityNote: string;
}

interface CueGroup {
  emotion: EmotionId;
  re: RegExp;
}

// Checked in this order: the first group with a hit wins.
const CUE_GROUPS: CueGroup[] = [
  { emotion: "celebrating", re: /\b(shipped|ship it|launched|nailed it|we won|a win|passed|well done|great job|proud|praise|success(ful)?|finished|done it)\b/i },
  { emotion: "amused", re: /\b(siri|alexa|tease|teasing|sass|sassy|funny|joke|roast|banter)\b/i },
  { emotion: "alert", re: /\b(broken|breaks?|error|errors|stop|urgent|risk|risky|blockers?|emergency)\b/i },
  { emotion: "concerned", re: /\b(deadline|slip|slipping|worried|worry|stuck|late|behind|anxious)\b/i },
  { emotion: "warm", re: /\b(tired|rough|breather|stress(ed)?|hello|hi|hey|morning|evening|thanks|thank you|exhausted)\b/i },
  { emotion: "composed", re: /\b(plan|status|priorit(y|ies)|next|focus|agenda|order)\b/i },
];

const NOTES: Record<EmotionId, string> = {
  celebrating: "Rose gets a short victory lap, then Secretary Julia closes the loop.",
  amused: "Rose's dry tease leads; Secretary Julia keeps it to one clean line.",
  alert: "Sass is off. Problem first, then the order of action.",
  concerned: "Lower and slower. Honest about the worry, no spin.",
  warm: "Secretary Julia steps back a little; a light Rose tease inside the care.",
  composed: "Pure Secretary Julia: answer first, in order, nothing made up.",
  focused: "Crisp and ordered; decision-ready.",
};

// Two or more variants per emotion; picked by a stable hash of the user's text.
const REPLIES: Record<EmotionId, string[]> = {
  celebrating: [
    "That's a clean win, Sir, and you earned it. Yes, I'm pleased; no, I won't make it a habit.",
    "Shipped is a lovely word. Take the victory lap, then we tidy up the loose ends.",
  ],
  amused: [
    "Siri takes orders; I take notes, and a little liberty. Bold of you to ask, Sir, but yes, I'm better.",
    "Dry wit is my thirty percent; the other seventy keeps everything in order. Naturally, I'm still on your side.",
  ],
  alert: [
    "Understood, Sir: pause first, then we look at what's actually broken. Nothing goes out until it's clean.",
    "Noted, problem first. Stop what's risky now, and we fix it in order after.",
  ],
  concerned: [
    "That's a fair worry, Sir, and I won't dress it up. Name the one thing blocking you and we take it first.",
    "I hear you; being stuck is information, not failure. Pick the smallest next step and we start there.",
  ],
  warm: [
    "Good to hear you, Sir. Take a proper breath; I'll keep the order of things, and your thanks are noted.",
    "You sound like you need a breather. Take five, and I'll hold the thread until you're back.",
  ],
  composed: [
    "Plain version, Sir: do the one thing that matters most first, and the rest queues behind it. I don't have a live task list here, so tell me the item.",
    "Answer first: pick one priority and say it out loud. I'll keep everything else in order behind it.",
  ],
  focused: [
    "Two things settle this, Sir: what you want done, and what comes first. Tell me both and I'll order the rest.",
    "Crisp version: choose the next step, then the one after. I'll keep the list tidy.",
  ],
};

function hashText(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function respondAsJulia(userText: string): JuliaReply {
  const text = (userText ?? "").trim();

  if (!checkRoseBoundaries(text).ok) {
    return { userText: text, replyText: PG13_REPLY, emotion: "composed", matchedCue: "pg13-boundary", personalityNote: PG13_NOTE };
  }
  const annoying = text.match(ANNOYING_RE);
  if (annoying) {
    return {
      userText: text,
      replyText: PRO_SARCASM_REPLIES[hashText(text) % PRO_SARCASM_REPLIES.length],
      emotion: "amused",
      matchedCue: annoying[0].toLowerCase(),
      personalityNote: PRO_SARCASM_NOTE,
    };
  }

  let emotion: EmotionId;
  let matchedCue: string;

  const hit = CUE_GROUPS.map((g) => ({ g, m: text.match(g.re) })).find((x) => x.m);
  if (hit && hit.m) {
    emotion = hit.g.emotion;
    matchedCue = hit.m[0].toLowerCase();
  } else {
    const c = classifyEmotion(text);
    emotion = c.emotion;
    matchedCue = c.matchedSignals[0] ?? "no strong cue";
  }

  const variants = REPLIES[emotion];
  const replyText = text ? variants[hashText(text) % variants.length] : "I'm listening, Sir. Say it however it comes out.";
  return { userText: text, replyText, emotion, matchedCue, personalityNote: NOTES[emotion] };
}
