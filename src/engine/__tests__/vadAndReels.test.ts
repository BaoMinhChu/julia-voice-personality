import { describe, expect, it } from "vitest";
import {
  EGG_THEME_IDS,
  EGG_THEME_SWATCHES,
  EMOTIONS,
  SpeechActivityDetector,
  analyzeAudioFrame,
  computeEggRigFrame,
  computeInputBloom,
  resolveEggPalette,
} from "..";

function makeWaveFrame(len: number, amp: number, freqHz: number, sampleRate = 24000): Float32Array {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amp;
  }
  return out;
}

describe("TASK-C-VAD local in-browser speech detector & hands-free barge-in", () => {
  it("calibrates noise floor, rejects ambient hum & sharp clicks, and triggers barge-in on human speech", () => {
    const vad = new SpeechActivityDetector({ calibrationFrames: 4, minSpeechFrames: 3, hangoverFrames: 4 });
    const quiet = makeWaveFrame(512, 0.006, 120);
    // 1. Calibrate on room silence
    for (let i = 0; i < 4; i++) {
      const r = vad.processFrame(quiet, false);
      expect(r.state).toBe("calibrating");
      expect(r.bargeInTriggered).toBe(false);
    }

    // 2. Single sharp keyboard click (high ZCR / single frame) must NOT trigger barge-in
    const click = new Float32Array(512);
    for (let i = 0; i < 512; i++) click[i] = i % 2 === 0 ? 0.25 : -0.25; // ZCR = 1.0 (way above maxZcr 0.35)
    expect(vad.processFrame(click, true).bargeInTriggered).toBe(false);
    expect(vad.processFrame(click, true).bargeInTriggered).toBe(false);
    expect(vad.processFrame(click, true).bargeInTriggered).toBe(false);

    // 3. Human speech band (600Hz sine, ZCR ~0.05) while Julia is speaking -> triggers barge-in on frame 3!
    const speech = makeWaveFrame(512, 0.18, 600);
    const stats = analyzeAudioFrame(speech);
    expect(stats.rms).toBeGreaterThan(0.1);
    expect(stats.zcr).toBeGreaterThan(0.02);
    expect(stats.zcr).toBeLessThan(0.2);

    expect(vad.processFrame(speech, true).bargeInTriggered).toBe(false);
    expect(vad.processFrame(speech, true).bargeInTriggered).toBe(false);
    const hit = vad.processFrame(speech, true);
    expect(hit.bargeInTriggered).toBe(true);
    expect(hit.state).toBe("barge-in");
    expect(hit.bargeInCount).toBe(1);

    // 4. Hangover silence returns cleanly to silence
    let ended = false;
    for (let i = 0; i < 5; i++) {
      if (vad.processFrame(quiet, false).speechEnded) ended = true;
    }
    expect(ended).toBe(true);
    expect(vad.getState()).toBe("silence");
  });
});

describe("Saved-reel Type Garden upgrades on Julia Egg Rig", () => {
  it("provides 4 curated high-contrast flat themes and resolves merged palettes", () => {
    expect(EGG_THEME_IDS).toEqual(["rose-noir", "midnight", "moss", "citrus"]);
    for (const tid of EGG_THEME_IDS) {
      expect(EGG_THEME_SWATCHES[tid].label.length).toBeGreaterThan(0);
      const pal = resolveEggPalette("composed", tid);
      expect(pal.rimHex).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(pal.glowHex).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
    expect(resolveEggPalette("composed", "moss").rimHex).not.toBe(resolveEggPalette("composed", "rose-noir").rimHex);
  });

  it("grows bloom on typing and plays reversible wither on Backspace/Clear", () => {
    const b1 = computeInputBloom(0, 1, 0);
    const b2 = computeInputBloom(1, 2, b1);
    expect(b1).toBeGreaterThan(0);
    expect(b2).toBeGreaterThan(b1);

    const withered = computeInputBloom(5, 4, 0.1);
    expect(withered).toBeLessThan(0.1);

    const cleared = computeInputBloom(4, 0, 0.4);
    expect(cleared).toBeLessThan(0);

    const grownFrame = computeEggRigFrame({
      emotion: "composed",
      antenna: EMOTIONS.composed.antennaSignal,
      mouth: EMOTIONS.composed.mouthSignal,
      latencyProfile: "medium",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 1,
      phaseProgress: 0.5,
      theme: "moss",
      inputBloom: 0.8,
    });
    const witheredFrame = computeEggRigFrame({
      emotion: "composed",
      antenna: EMOTIONS.composed.antennaSignal,
      mouth: EMOTIONS.composed.mouthSignal,
      latencyProfile: "medium",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 1,
      phaseProgress: 0.5,
      theme: "moss",
      inputBloom: -0.4,
    });
    expect(grownFrame.bloomScale).toBeGreaterThan(witheredFrame.bloomScale);
    expect(grownFrame.palette.rimHex).toBe(EGG_THEME_SWATCHES.moss.override!.rimHex);
  });
});