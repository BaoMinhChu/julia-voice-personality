import { describe, expect, it } from "vitest";
import { ANIME_LOOK_PRESETS, computeAnimeJuliaFrame } from "../animeJuliaController";

describe("3D Anime Julia live voice lip-sync & skeletal motion controller", () => {
  it("opens anime vowel blendshapes dynamically when Gemini voice is speaking", () => {
    const quiet = computeAnimeJuliaFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 1.0 });
    expect(quiet.expressions.aa + quiet.expressions.oh + quiet.expressions.ee).toBe(0);

    const loud = computeAnimeJuliaFrame({ emotion: "warm", phase: "speaking", voiceLevel: 0.78, timeSec: 1.25 });
    const vowelSum = loud.expressions.aa + loud.expressions.oh + loud.expressions.ee + loud.expressions.ih + loud.expressions.ou;
    expect(vowelSum).toBeGreaterThan(0.5);
    expect(loud.activePosture).toBe("present");
  });

  it("produces realistic periodic eye blinks", () => {
    const open = computeAnimeJuliaFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 1.0 });
    const closed = computeAnimeJuliaFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 3.63 });
    expect(open.expressions.blink).toBe(0);
    expect(closed.expressions.blink).toBeGreaterThan(0.8);
  });

  it("raises right arm and opens hand cleanly during wave gesture with radiant smile", () => {
    const idle = computeAnimeJuliaFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 0.5 });
    const wave = computeAnimeJuliaFrame({
      emotion: "warm",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 0.5,
      activeGesture: { gesture: "wave", ageSec: 0.5 },
    });
    expect(wave.activePosture).toBe("wave");
    expect(wave.expressions.happy).toBeGreaterThanOrEqual(0.65);
    expect(wave.bones.rightUpperArm[2]).toBeGreaterThan(idle.bones.rightUpperArm[2] + 0.5);
    expect(wave.bones.rightFingerCurl).toBeLessThan(idle.bones.rightFingerCurl);
  });

  it("provides both Astra 6.3 Sapphire and Neon Warm Ivory live look presets", () => {
    expect(ANIME_LOOK_PRESETS.sapphire.label).toContain("Astra 6.3");
    expect(ANIME_LOOK_PRESETS.ivory.label).toContain("Neon");
  });
});