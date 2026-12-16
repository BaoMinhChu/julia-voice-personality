import { describe, expect, it } from "vitest";
import { nextToolbarIndex, resolveMotionState } from "../motionA11y";

describe("motion & accessibility preference resolver", () => {
  it("pauses rig animation and video autoplay when OS prefers-reduced-motion is active", () => {
    const s = resolveMotionState({ osReducedMotion: true, userPausedOverride: null });
    expect(s.isReducedOrPaused).toBe(true);
    expect(s.shouldAnimateRig).toBe(false);
    expect(s.shouldAutoPlayVideo).toBe(false);
    expect(s.statusText).toContain("OS preference");
  });

  it("enables live rig animation and video autoplay when OS allows motion and user has not paused", () => {
    const s = resolveMotionState({ osReducedMotion: false, userPausedOverride: null });
    expect(s.isReducedOrPaused).toBe(false);
    expect(s.shouldAnimateRig).toBe(true);
    expect(s.shouldAutoPlayVideo).toBe(true);
  });

  it("honors explicit user pause/resume override in both directions", () => {
    const paused = resolveMotionState({ osReducedMotion: false, userPausedOverride: true });
    expect(paused.isReducedOrPaused).toBe(true);
    expect(paused.shouldAutoPlayVideo).toBe(false);
    expect(paused.buttonLabel).toContain("Resume");

    const resumed = resolveMotionState({ osReducedMotion: true, userPausedOverride: false });
    expect(resumed.isReducedOrPaused).toBe(false);
    expect(resumed.shouldAnimateRig).toBe(true);
    expect(resumed.buttonLabel).toContain("Pause");
  });
});

describe("keyboard roving toolbar navigation", () => {
  it("wraps ArrowRight/ArrowDown and ArrowLeft/ArrowUp cleanly", () => {
    expect(nextToolbarIndex(0, "ArrowRight", 6)).toBe(1);
    expect(nextToolbarIndex(5, "ArrowRight", 6)).toBe(0);
    expect(nextToolbarIndex(0, "ArrowLeft", 6)).toBe(5);
    expect(nextToolbarIndex(2, "ArrowUp", 6)).toBe(1);
    expect(nextToolbarIndex(2, "ArrowDown", 6)).toBe(3);
  });

  it("jumps to first/last on Home/End and ignores unrelated keys", () => {
    expect(nextToolbarIndex(4, "Home", 6)).toBe(0);
    expect(nextToolbarIndex(1, "End", 6)).toBe(5);
    expect(nextToolbarIndex(2, "Enter", 6)).toBeNull();
    expect(nextToolbarIndex(0, "ArrowRight", 0)).toBeNull();
  });
});