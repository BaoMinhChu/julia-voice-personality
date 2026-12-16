import { describe, expect, it } from "vitest";
import {
  ASTRA_BASE_PALETTE,
  ASTRA_COMMAND_IDS,
  computeAstraRigFrame,
} from "..";

describe("Julia Astra Visual Rig (premium-tech matte glass, dual antennae, subtle speech mouth line)", () => {
  it("uses deep navy, charcoal, and soft white matte glass tokens", () => {
    expect(ASTRA_BASE_PALETTE.stageBgTop).toBe("#0B1220");
    expect(ASTRA_BASE_PALETTE.shellMid).toBe("#1B2230");
    expect(ASTRA_BASE_PALETTE.glassRim).toBe("#EEF2F7");
    expect(ASTRA_COMMAND_IDS).toEqual(["tilt", "twitch", "flatten", "soft-bounce"]);
  });

  it("breathing idle floats smoothly with dual-antenna micro-sway and flat minimal mouth line", () => {
    const f0 = computeAstraRigFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 0 });
    const f1 = computeAstraRigFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 1.04 });
    const f2 = computeAstraRigFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 3.12 });
    expect(f0.posture).toBe("breathing");
    expect(f1.eggOffsetY).toBeGreaterThan(1.5);
    expect(f2.eggOffsetY).toBeLessThan(-1.5);
    expect(f0.leftAntenna.angleDeg).toBeLessThan(0);
    expect(f0.rightAntenna.angleDeg).toBeGreaterThan(0);
    expect(f0.mouthLine.waveAmp).toBe(0);
  });

  it("syncs subtle horizontal mouth line smoothly to live speech voiceLevel", () => {
    const quiet = computeAstraRigFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 1 });
    const soft = computeAstraRigFrame({ emotion: "composed", phase: "speaking", voiceLevel: 0.2, timeSec: 1 });
    const loud = computeAstraRigFrame({ emotion: "composed", phase: "speaking", voiceLevel: 0.85, timeSec: 1 });
    expect(loud.posture).toBe("speaking");
    expect(loud.mouthLine.waveAmp).toBeGreaterThan(soft.mouthLine.waveAmp);
    expect(soft.mouthLine.waveAmp).toBeGreaterThan(quiet.mouthLine.waveAmp);
    expect(loud.mouthLine.halfWidth).toBeGreaterThan(quiet.mouthLine.halfWidth);
    expect(loud.mouthLine.opacity).toBeGreaterThan(quiet.mouthLine.opacity);
  });

  it("executes all 4 Astra gesture commands: tilt, twitch, flatten, soft-bounce", () => {
    const rest = computeAstraRigFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 0 });

    const tilt = computeAstraRigFrame({
      emotion: "composed",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 0,
      activeCommand: { command: "tilt", ageSec: 0.65 },
    });
    expect(tilt.posture).toBe("tilt");
    expect(tilt.eggTiltDeg).toBeGreaterThan(rest.eggTiltDeg + 2.5);
    expect(tilt.rightAntenna.angleDeg).toBeGreaterThan(rest.rightAntenna.angleDeg + 15);

    const twitch = computeAstraRigFrame({
      emotion: "composed",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 0,
      activeCommand: { command: "twitch", ageSec: 0.04 },
    });
    expect(twitch.posture).toBe("twitch");
    expect(twitch.leftAntenna.tipGlow).toBeGreaterThan(rest.leftAntenna.tipGlow);
    expect(Math.abs(twitch.rightAntenna.bendPx - rest.rightAntenna.bendPx)).toBeGreaterThan(1.5);

    const flatten = computeAstraRigFrame({
      emotion: "composed",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 0,
      activeCommand: { command: "flatten", ageSec: 0.7 },
    });
    expect(flatten.posture).toBe("flatten");
    expect(flatten.leftAntenna.angleDeg).toBeLessThanOrEqual(-48);
    expect(flatten.rightAntenna.angleDeg).toBeGreaterThanOrEqual(48);

    const bounce = computeAstraRigFrame({
      emotion: "composed",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 0,
      activeCommand: { command: "soft-bounce", ageSec: 0.14 },
    });
    expect(bounce.posture).toBe("soft-bounce");
    expect(bounce.eggOffsetY).toBeLessThan(rest.eggOffsetY - 4);
    expect(bounce.eggScaleY).toBeGreaterThan(1.01);
  });
});