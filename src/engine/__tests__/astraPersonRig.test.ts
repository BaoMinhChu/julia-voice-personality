import { describe, expect, it } from "vitest";
import {
  ASTRA_PERSON_PALETTE,
  PERSON_GESTURE_IDS,
  PERSON_GESTURE_META,
  computeAstraPersonFrame,
} from "..";

describe("Julia Astra Person Rig (elite executive assistant: navy/slate/cream, face, 10 fingers, hair physics, gestures)", () => {
  it("defines navy/slate/cream business-casual Astra palette and professional + casual gestures", () => {
    expect(ASTRA_PERSON_PALETTE.blazerNavy).toBe("#172742");
    expect(ASTRA_PERSON_PALETTE.lapelSlate).toBe("#4B5F7C");
    expect(ASTRA_PERSON_PALETTE.blouseCream).toBe("#F4EDE2");
    expect(PERSON_GESTURE_IDS).toEqual(["present", "nod", "hold", "wave", "dry-wit", "idle"]);
    expect(PERSON_GESTURE_META.present.category).toBe("professional");
    expect(PERSON_GESTURE_META.hold.category).toBe("professional");
    expect(PERSON_GESTURE_META.wave.category).toBe("casual");
    expect(PERSON_GESTURE_META["dry-wit"].category).toBe("casual");
  });

  it("animates idle sway, breathing, and natural blink cycle", () => {
    const t0 = computeAstraPersonFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 0.075 });
    const t1 = computeAstraPersonFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 1.13 });
    const t2 = computeAstraPersonFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 3.4 });

    expect(t0.face.blinkScaleY).toBeLessThan(0.2); // mid-blink
    expect(t1.face.blinkScaleY).toBe(1); // eyes open
    expect(Math.abs(t1.breatheY - t2.breatheY)).toBeGreaterThan(2.0);
    expect(Math.abs(t1.swayX - t2.swayX)).toBeGreaterThan(1.5);
  });

  it("articulates full skeletal arms + hands + 5 individual fingers per hand (10 fingers total)", () => {
    const f = computeAstraPersonFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 1.0 });
    expect(f.leftArm.fingers.map((x) => x.name)).toEqual(["thumb", "index", "middle", "ring", "pinky"]);
    expect(f.rightArm.fingers.map((x) => x.name)).toEqual(["thumb", "index", "middle", "ring", "pinky"]);
    for (const finger of [...f.leftArm.fingers, ...f.rightArm.fingers]) {
      const dx = finger.tip.x - finger.base.x;
      const dy = finger.tip.y - finger.base.y;
      expect(Math.hypot(dx, dy)).toBeGreaterThan(4);
    }
  });

  it("drives face rig (independent brows, speech-synced mouth) and lagged hair physics", () => {
    const silent = computeAstraPersonFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 1.0 });
    const speaking = computeAstraPersonFrame({ emotion: "amused", phase: "speaking", voiceLevel: 0.8, timeSec: 1.0 });

    expect(speaking.face.mouthOpenness).toBeGreaterThan(silent.face.mouthOpenness + 0.5);
    expect(speaking.face.rightBrowLift).toBeGreaterThan(speaking.face.leftBrowLift + 2); // amused single-brow lift

    const nodMid = computeAstraPersonFrame({
      emotion: "composed",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 2.0,
      activeGesture: { gesture: "nod", ageSec: 0.35 },
    });
    expect(nodMid.activePosture).toBe("nod");
    expect(Math.abs(nodMid.hair.tailLiftPx)).toBeGreaterThan(0.2);
  });

  it("executes distinct professional (present, hold) and casual (wave, dry-wit) gestures", () => {
    const idle = computeAstraPersonFrame({ emotion: "composed", phase: "idle", voiceLevel: 0, timeSec: 1.0 });
    const present = computeAstraPersonFrame({
      emotion: "composed",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 1.0,
      activeGesture: { gesture: "present", ageSec: 0.9 },
    });
    const hold = computeAstraPersonFrame({
      emotion: "alert",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 1.0,
      activeGesture: { gesture: "hold", ageSec: 0.8 },
    });
    const wave = computeAstraPersonFrame({
      emotion: "warm",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 1.0,
      activeGesture: { gesture: "wave", ageSec: 0.85 },
    });
    const dryWit = computeAstraPersonFrame({
      emotion: "amused",
      phase: "idle",
      voiceLevel: 0,
      timeSec: 1.0,
      activeGesture: { gesture: "dry-wit", ageSec: 0.8 },
    });

    expect(present.activePosture).toBe("present");
    expect(present.rightArm.wrist.x).toBeGreaterThan(idle.rightArm.wrist.x + 15);
    expect(hold.activePosture).toBe("hold");
    expect(hold.rightArm.wrist.y).toBeLessThan(idle.rightArm.wrist.y - 20);
    expect(wave.activePosture).toBe("wave");
    expect(wave.rightArm.wrist.y).toBeLessThan(idle.rightArm.wrist.y - 25);
    expect(dryWit.activePosture).toBe("dry-wit");
    expect(dryWit.leftArm.wrist.y).toBeLessThan(idle.leftArm.wrist.y - 20);
    expect(dryWit.headTiltDeg).toBeGreaterThan(idle.headTiltDeg + 5);
  });
});