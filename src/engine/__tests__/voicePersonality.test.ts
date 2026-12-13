import { describe, expect, it } from "vitest";
import {
  EMOTIONS,
  EMOTION_IDS,
  JULIA_SAMPLE_LINES,
  VOICE_ENGINE_BENCHMARK,
  auditVoiceText,
  buildAzureSsml,
  buildSpeechPlan,
  classifyEmotion,
  escapeXml,
  splitCadenceBeats,
} from "../index";

describe("emotion profiles", () => {
  it("has 7 emotions", () => expect(EMOTION_IDS).toHaveLength(7));

  for (const id of EMOTION_IDS) {
    it(`${id}: valid prosody, SSML, directive, kokoro, antenna`, () => {
      const p = EMOTIONS[id];
      expect(p.id).toBe(id);
      expect(p.prosody.rate).toBeGreaterThanOrEqual(0.5);
      expect(p.prosody.rate).toBeLessThanOrEqual(1.5);
      expect(p.prosody.pitch).toBeGreaterThanOrEqual(0.5);
      expect(p.prosody.pitch).toBeLessThanOrEqual(1.5);
      expect(p.prosody.volume).toBeGreaterThan(0);
      expect(p.prosody.volume).toBeLessThanOrEqual(1);
      expect(p.prosody.pauseMs).toBeGreaterThan(0);
      expect(p.azureSsml.styleDegree).toBeGreaterThanOrEqual(0.01);
      expect(p.azureSsml.styleDegree).toBeLessThanOrEqual(2);

      const ssml = buildAzureSsml("Tom & Jerry <3 \"q\"", id);
      expect(ssml.startsWith('<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="en-US">')).toBe(true);
      expect(ssml.endsWith("</speak>")).toBe(true);
      expect(ssml).toContain("Tom &amp; Jerry &lt;3 &quot;q&quot;");
      expect(ssml).toContain(`style="${p.azureSsml.style}"`);
      expect(ssml).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);

      expect(p.geminiDirective.length).toBeGreaterThan(20);
      expect(p.kokoroConfig.voice).toMatch(/^[ab]f_\w+$/);
      expect(p.kokoroConfig.speed).toBeGreaterThan(0.5);

      const a = p.antennaSignal;
      expect(a.colorHex).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(Math.abs(a.tiltDeg)).toBeLessThanOrEqual(45);
      expect(a.pulseHz).toBeGreaterThan(0);
      expect(a.glowIntensity).toBeGreaterThanOrEqual(0);
      expect(a.glowIntensity).toBeLessThanOrEqual(1);
      expect(["steady", "breathe", "tilt-wink", "pulse-sharp", "dip-soft", "sparkle"]).toContain(a.mode);
    });
  }

  it("escapeXml escapes all five entities", () => {
    expect(escapeXml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;");
  });
});

describe("auditVoiceText", () => {
  it("flags Siri/Alexa clichés as generic-assistant", () => {
    const r = auditVoiceText("Certainly! I'd be happy to assist you as an AI!");
    expect(r.verdict).toBe("generic-assistant");
    expect(r.score).toBeLessThan(35);
    expect(r.issues.length).toBeGreaterThanOrEqual(3);
    expect(r.suggestions.length).toBeGreaterThan(0);
  });
  it("flags curly-apostrophe clichés and exclamation spam", () => {
    const r = auditVoiceText("Great question!!! How can I assist you today?");
    expect(r.issues.join(" ")).toMatch(/Exclamation/);
    expect(r.score).toBeLessThan(80);
  });
  it("passes every authentic Julia sample as julia", () => {
    for (const s of JULIA_SAMPLE_LINES) {
      const r = auditVoiceText(s.text);
      expect(r.verdict, s.text).toBe("julia");
      expect(r.score).toBeGreaterThanOrEqual(80);
    }
  });
});

describe("classifyEmotion", () => {
  it("maps each sample to its emotion", () => {
    for (const s of JULIA_SAMPLE_LINES) expect(classifyEmotion(s.text).emotion, s.text).toBe(s.emotion);
  });
  it("alert / celebrating / concerned", () => {
    expect(classifyEmotion("Warning: two meetings clash at noon.").emotion).toBe("alert");
    expect(classifyEmotion("The build shipped and it is live.").emotion).toBe("celebrating");
    expect(classifyEmotion("Sorry, the deploy crashed.").emotion).toBe("concerned");
  });
  it("defaults to composed with no signals", () => {
    const c = classifyEmotion("The meeting is at three.");
    expect(c).toEqual({ emotion: "composed", confidence: 0.4, matchedSignals: [] });
  });
  it("reports matched signals", () => {
    expect(classifyEmotion("It clashes.").matchedSignals).toContain("clashes");
  });
});

describe("buildSpeechPlan", () => {
  const text = "Build 42 shipped at https://baominhchu.github.io/julia-voice-personality/ — 3.5 seconds faster... Cost: $0.00. Visa Hour is Fri-Sun 6pm.";
  const plan = buildSpeechPlan(text);

  it("keeps text verbatim and every number/URL in the beats", () => {
    expect(plan.text).toBe(text);
    const joined = plan.beats.join(" ");
    for (const token of ["42", "https://baominhchu.github.io/julia-voice-personality/", "3.5", "$0.00", "Fri-Sun", "6pm"]) {
      expect(joined).toContain(token);
    }
    expect(plan.azureSsml).toContain("https://baominhchu.github.io/julia-voice-personality/");
  });
  it("splits multi-clause text into beats", () => {
    expect(plan.beats.length).toBeGreaterThanOrEqual(4);
    expect(splitCadenceBeats("One — two… three. Four")).toEqual(["One —", "two…", "three.", "Four"]);
  });
  it("honours override and exposes every payload", () => {
    const o = buildSpeechPlan("Plain line.", "warm");
    expect(o.emotion).toBe("warm");
    expect(o.antennaSignal).toEqual(EMOTIONS.warm.antennaSignal);
    expect(o.geminiDirective).toBe(EMOTIONS.warm.geminiDirective);
    expect(o.kokoroConfig).toEqual(EMOTIONS.warm.kokoroConfig);
    expect(o.audit.verdict).toBe("julia");
  });
});

describe("benchmark", () => {
  it("lists 5 engines", () => expect(VOICE_ENGINE_BENCHMARK).toHaveLength(5));
});
