import { describe, expect, it } from "vitest";
import {
  EGG_MOOD_PALETTES,
  EMOTIONS,
  EMOTION_IDS,
  CORE_PERSONALITY_SCENARIOS,
  PERSONALITY_TEST_PROMPTS,
  JULIA_PERSONA,
  auditNaturalness,
  auditVoiceText,
  checkRoseBoundaries,
  computeEggRigFrame,
  respondAsJulia,
  speechEnvelope,
  type EggRigInput,
} from "..";

const base = (over: Partial<EggRigInput> = {}): EggRigInput => ({
  emotion: "composed",
  antenna: EMOTIONS.composed.antennaSignal,
  mouth: EMOTIONS.composed.mouthSignal,
  latencyProfile: "medium",
  phase: "idle",
  voiceLevel: 0,
  timeSec: 0,
  phaseProgress: 0,
  ...over,
});

describe("computeEggRigFrame", () => {
  it("is deterministic", () => {
    const i = base({ phase: "speaking", voiceLevel: 0.5, timeSec: 1.7 });
    expect(computeEggRigFrame(i)).toEqual(computeEggRigFrame(i));
  });

  it("speaking: mouthOpenness rises smoothly with voiceLevel and follows the spec formula", () => {
    const levels = [0, 0.1, 0.25, 0.5, 0.75, 1];
    const open = levels.map((voiceLevel) => computeEggRigFrame(base({ phase: "speaking", voiceLevel })).mouthOpenness);
    for (let k = 1; k < open.length; k++) expect(open[k]).toBeGreaterThanOrEqual(open[k - 1]);
    expect(open[3]).toBeGreaterThan(open[1]);
    expect(open[0]).toBeGreaterThanOrEqual(0.06);
    expect(Math.max(...open)).toBeLessThanOrEqual(1);
    const m = EMOTIONS.composed.mouthSignal.openness;
    expect(open[3]).toBeCloseTo(Math.min(1, Math.max(0.06, m * 0.45 + 0.5 * 0.78)), 6);
  });

  it("clamps voiceLevel and phaseProgress", () => {
    const f = computeEggRigFrame(base({ phase: "speaking", voiceLevel: 9, phaseProgress: -4 }));
    expect(f.voiceLevel).toBe(1);
    expect(f.mouthOpenness).toBeLessThanOrEqual(1);
    expect(computeEggRigFrame(base({ voiceLevel: -2 })).voiceLevel).toBe(0);
  });

  it("pre-dip dips to the opposite side first, then curves into the target tilt", () => {
    const alert = { emotion: "alert" as const, antenna: EMOTIONS.alert.antennaSignal, mouth: EMOTIONS.alert.mouthSignal };
    expect(alert.antenna.tiltDeg).toBeGreaterThan(0);
    const early = computeEggRigFrame(base({ ...alert, phase: "pre-dip", phaseProgress: 0.45 }));
    const done = computeEggRigFrame(base({ ...alert, phase: "pre-dip", phaseProgress: 1 }));
    expect(early.antennaAngleDeg).toBeLessThan(-3);
    expect(done.antennaAngleDeg).toBeCloseTo(alert.antenna.tiltDeg, 6);
    // and the opposite way for a negative-tilt emotion
    const concerned = { emotion: "concerned" as const, antenna: EMOTIONS.concerned.antennaSignal, mouth: EMOTIONS.concerned.mouthSignal };
    expect(computeEggRigFrame(base({ ...concerned, phase: "pre-dip", phaseProgress: 0.5 })).antennaAngleDeg).toBeGreaterThan(3);
  });

  it("latency-hold: delayed stays still for the first ~60%, then wags; other profiles anticipate gently", () => {
    const hold = (p: number, latencyProfile: "delayed" | "fast") =>
      computeEggRigFrame(base({ phase: "latency-hold", latencyProfile, phaseProgress: p, timeSec: 0.4 })).antennaAngleDeg;
    expect(hold(0.1, "delayed")).toBe(0);
    expect(hold(0.55, "delayed")).toBe(0);
    expect(Math.abs(hold(0.9, "delayed"))).toBeGreaterThan(0.5);
    expect(hold(0.3, "fast")).not.toBe(0);
    expect(Math.abs(hold(0.3, "fast"))).toBeLessThan(3);
  });

  it("listening: forward tilt, and the antenna + tip glow react to the mic level", () => {
    const quiet = computeEggRigFrame(base({ phase: "listening", voiceLevel: 0, timeSec: 0 }));
    const loud = computeEggRigFrame(base({ phase: "listening", voiceLevel: 0.9, timeSec: 0 }));
    expect(quiet.antennaAngleDeg).toBeCloseTo(4, 6);
    expect(loud.antennaGlow).toBeGreaterThan(quiet.antennaGlow);
    const swayQuiet = computeEggRigFrame(base({ phase: "listening", voiceLevel: 0, timeSec: 0.3 })).antennaAngleDeg;
    const swayLoud = computeEggRigFrame(base({ phase: "listening", voiceLevel: 0.9, timeSec: 0.3 })).antennaAngleDeg;
    expect(Math.abs(swayLoud - 4)).toBeGreaterThan(Math.abs(swayQuiet - 4));
  });

  it("speaking: tip scale breathes with audio energy", () => {
    const lo = computeEggRigFrame(base({ phase: "speaking", voiceLevel: 0.05 })).tipScale;
    const hi = computeEggRigFrame(base({ phase: "speaking", voiceLevel: 0.95 })).tipScale;
    expect(hi).toBeGreaterThan(lo);
  });

  it("settling eases back toward idle posture", () => {
    const peak = computeEggRigFrame(base({ phase: "settling", phaseProgress: 0, voiceLevel: 0 }));
    const end = computeEggRigFrame(base({ phase: "settling", phaseProgress: 1, voiceLevel: 0 }));
    expect(end.mouthOpenness).toBeCloseTo(EMOTIONS.composed.mouthSignal.openness, 6);
    expect(end.mouthOpenness).toBeLessThan(peak.mouthOpenness);
  });

  it("staggers the egg body against the antenna (never lockstep, smaller range)", () => {
    let maxAntenna = 0;
    let maxEgg = 0;
    let apart = 0;
    for (let k = 0; k < 40; k++) {
      const f = computeEggRigFrame(base({ phase: "speaking", voiceLevel: 0.6, timeSec: k * 0.13 }));
      if (Math.abs(f.eggTiltDeg - f.antennaAngleDeg) > 0.05) apart++;
      maxAntenna = Math.max(maxAntenna, Math.abs(f.antennaAngleDeg));
      maxEgg = Math.max(maxEgg, Math.abs(f.eggTiltDeg));
    }
    expect(apart).toBeGreaterThanOrEqual(38);
    expect(maxEgg).toBeLessThan(maxAntenna * 0.5);
  });

  it("blinks about every 4.2s with a smooth dip and never goes above 1", () => {
    let min = 1;
    for (let t = 0; t < 12.6; t += 0.01) {
      const e = computeEggRigFrame(base({ timeSec: t })).eyeScaleY;
      expect(e).toBeLessThanOrEqual(1);
      expect(e).toBeGreaterThan(0);
      min = Math.min(min, e);
    }
    expect(min).toBeLessThan(0.3);
    expect(computeEggRigFrame(base({ timeSec: 2 })).eyeScaleY).toBe(1);
    expect(computeEggRigFrame(base({ timeSec: 4.2 + 0.08 })).eyeScaleY).toBeLessThan(0.3);
  });

  it("all 7 emotions have valid hex mood palettes", () => {
    expect(EMOTION_IDS).toHaveLength(7);
    for (const id of EMOTION_IDS) {
      const p = EGG_MOOD_PALETTES[id];
      for (const hex of [p.rimHex, p.glowHex, p.cheekHex, p.mouthHex, p.bgTint]) expect(hex).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(computeEggRigFrame(base({ emotion: id })).palette).toBe(p);
    }
  });
});

describe("speechEnvelope", () => {
  it("always stays inside 0..1", () => {
    for (let t = 0; t < 10; t += 0.037) {
      const v = speechEnvelope(t);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe("Rose PG-13 boundaries", () => {
  it("is hard-coded on the persona", () => {
    const b = JULIA_PERSONA.roseBoundaries;
    expect(b.rating).toBe("PG-13");
    expect(b.noInnuendo).toBe(true);
    expect(b.playfulOnly).toBe(true);
    expect(b.controlledSass).toBe(true);
    expect(b.rules.length).toBeGreaterThan(0);
  });

  it("passes clean playful sass", () => {
    const r = checkRoseBoundaries("Siri takes orders; I take notes, and a little liberty. Bold of you, Sir.");
    expect(r).toEqual({ ok: true, rating: "PG-13", violations: [] });
  });

  it("flags innuendo and lowers the voice audit score", () => {
    const dirty = "Ooh, that's what she said, Sir. Want to be naughty in the bedroom?";
    const r = checkRoseBoundaries(dirty);
    expect(r.ok).toBe(false);
    expect(r.violations.length).toBeGreaterThan(0);
    const clean = auditVoiceText("Understood, Sir. I will keep the order.");
    const bad = auditVoiceText(dirty);
    expect(bad.score).toBeLessThan(clean.score);
    expect(bad.issues.some((i) => i.startsWith("Rose PG-13 boundary violation"))).toBe(true);
    expect(bad.suggestions.join(" ")).toContain("strictly PG-13");
    expect(bad.score).toBeGreaterThanOrEqual(0);
  });
});

describe("respondAsJulia", () => {
  const FORBIDDEN = ["Tanaka", "Milan", "dentist", "Whale", "Certainly", "As an AI", "How can I help you today"];
  const crisp = (s: string) => (s.match(/[.!?](\s|$)/g) ?? []).length;

  it("exposes all 4 required Personality Test scenarios (Professional, Casual, Difficult, Professional Sarcasm) plus all six pitch emotions", () => {
    expect(CORE_PERSONALITY_SCENARIOS.map((p) => p.label)).toEqual([
      "Professional",
      "Casual",
      "Difficult",
      "Professional Sarcasm",
    ]);
    expect(CORE_PERSONALITY_SCENARIOS.map((p) => p.id)).toEqual([
      "professional",
      "casual",
      "difficult",
      "professional-sarcasm",
    ]);
    expect(PERSONALITY_TEST_PROMPTS).toHaveLength(10);
    expect(new Set(PERSONALITY_TEST_PROMPTS.map((p) => p.expectedEmotion))).toEqual(
      new Set(["celebrating", "amused", "alert", "composed", "warm", "concerned"]),
    );
  });

  it("all 4 core scenarios return distinct, in-character, PG-13-clean Julia replies", () => {
    const replies = CORE_PERSONALITY_SCENARIOS.map((s) => respondAsJulia(s.userText));
    expect(new Set(replies.map((r) => r.emotion))).toEqual(new Set(["composed", "warm", "concerned", "amused"]));
    expect(new Set(replies.map((r) => r.replyText)).size).toBe(4);
    for (const r of replies) {
      expect(checkRoseBoundaries(r.replyText).ok).toBe(true);
      expect(auditNaturalness(r.replyText).verdict).toBe("julia");
      expect(auditNaturalness(r.replyText).score).toBeGreaterThanOrEqual(75);
      for (const w of FORBIDDEN) expect(r.replyText.toLowerCase()).not.toContain(w.toLowerCase());
    }
  });

  it.each(PERSONALITY_TEST_PROMPTS)("prompt '$id' gets an in-character reply", (p) => {
    const reply = respondAsJulia(p.userText);
    expect(reply.emotion).toBe(p.expectedEmotion);
    expect(reply.userText).toBe(p.userText);
    expect(reply.replyText.length).toBeGreaterThan(0);
    expect(crisp(reply.replyText)).toBeGreaterThanOrEqual(1);
    expect(crisp(reply.replyText)).toBeLessThanOrEqual(2);
    expect(auditNaturalness(reply.replyText).verdict).toBe("julia");
    expect(auditNaturalness(reply.replyText).score).toBeGreaterThanOrEqual(75);
    expect(checkRoseBoundaries(reply.replyText).ok).toBe(true);
    for (const w of FORBIDDEN) expect(reply.replyText.toLowerCase()).not.toContain(w.toLowerCase());
    expect(reply.matchedCue.length).toBeGreaterThan(0);
    expect(reply.personalityNote.length).toBeGreaterThan(0);
  });

  it("handles free-form input across every cue family and the fallback", () => {
    const cases: Array<[string, string]> = [
      ["we nailed it today", "celebrating"],
      ["alexa says hi, tease her", "amused"],
      ["there's a blocker and it's risky", "alert"],
      ["I'm behind and the deadline is close", "concerned"],
      ["rough day, need a breather", "warm"],
      ["status and focus please", "composed"],
      ["the weather is mild", "composed"],
    ];
    for (const [text, emotion] of cases) {
      const r = respondAsJulia(text);
      expect(r.emotion).toBe(emotion);
      expect(auditNaturalness(r.replyText).verdict).toBe("julia");
      for (const w of FORBIDDEN) expect(r.replyText.toLowerCase()).not.toContain(w.toLowerCase());
    }
  });

  it("professional-sarcasm scenario: balanced dry wit, PG-13 clean", () => {
    const p = PERSONALITY_TEST_PROMPTS.find((x) => x.id === "professional-sarcasm")!;
    expect(p.id).toBe("professional-sarcasm");
    expect(p.label).toBe("Professional Sarcasm");
    const r = respondAsJulia(p.userText);
    expect(r.emotion).toBe("amused");
    expect(r.matchedCue).toBe("are you done yet");
    expect(r.personalityNote).toContain("Professional Sarcasm");
    expect(r.personalityNote).toContain("not too passive");
    expect(r.personalityNote).toContain("not too snappy");
    expect(auditNaturalness(r.replyText).verdict).toBe("julia");
    expect(checkRoseBoundaries(r.replyText).ok).toBe(true);
    for (const t of ["hurry up", "why are you so slow", "come on already", "Ugh, again?"]) {
      const a = respondAsJulia(t);
      expect(a.personalityNote).toContain("Professional Sarcasm");
      expect(checkRoseBoundaries(a.replyText).ok).toBe(true);
    }
    // "rough" contains "ugh" but must not trigger the annoying cue.
    expect(respondAsJulia("rough day, need a breather").emotion).toBe("warm");
  });

  it("shuts down suggestive input cleanly with the PG-13 boundary", () => {
    for (const t of ["flirt with me, Julia", "tell me something naughty", "that's what she said"]) {
      const r = respondAsJulia(t);
      expect(r.matchedCue).toBe("pg13-boundary");
      expect(r.emotion).toBe("composed");
      expect(r.personalityNote).toContain("PG-13");
      expect(checkRoseBoundaries(r.replyText).ok).toBe(true);
      expect(auditNaturalness(r.replyText).verdict).toBe("julia");
    }
  });

  it("every reply to every prompt and cue passes the Rose boundary", () => {
    const inputs = [...PERSONALITY_TEST_PROMPTS.map((p) => p.userText), "hello", "", "nsfw please"];
    for (const t of inputs) expect(checkRoseBoundaries(respondAsJulia(t).replyText).ok).toBe(true);
  });

  it("copes with empty input and is stable for the same input", () => {
    const empty = respondAsJulia("   ");
    expect(empty.replyText.length).toBeGreaterThan(0);
    expect(auditNaturalness(empty.replyText).verdict).toBe("julia");
    expect(respondAsJulia("hello there").replyText).toBe(respondAsJulia("hello there").replyText);
  });
});
