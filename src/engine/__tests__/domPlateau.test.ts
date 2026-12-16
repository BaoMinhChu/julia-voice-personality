import { describe, expect, it } from "vitest";
import { nextInputResetKey } from "../inputReset";

describe("DOM node plateau guard (Blink input UndoStack reset)", () => {
  it("increments input remount key on non-empty submission", () => {
    expect(nextInputResetKey(0, "Morning Julia")).toBe(1);
    expect(nextInputResetKey(41, "  status check  ")).toBe(42);
  });

  it("does not increment key on blank or whitespace submissions", () => {
    expect(nextInputResetKey(5, "")).toBe(5);
    expect(nextInputResetKey(5, "   \t\n ")).toBe(5);
  });

  it("advances monotonically across 360 continuous stress turns without wrapping", () => {
    let key = 0;
    for (let i = 1; i <= 360; i++) {
      key = nextInputResetKey(key, `Turn #${i}`);
    }
    expect(key).toBe(360);
  });
});