import { describe, expect, it } from "vitest";
import {
  auditMemoryLayer,
  buildSessionHandoff,
  containsSecretPattern,
  createLessonQueue,
} from "../../../memory-framework/handoff.mjs";

describe("Personal 4-layer memory framework & no-compact handoff toolkit", () => {
  it("flags always-loaded L1/L2 bloat over 100 lines or 1200 tokens while allowing on-demand L3 docs", () => {
    const lean = auditMemoryLayer({
      name: "CARRYOVER.md",
      layer: "L1",
      content: "# Standing Rules\n- Personal only\n- $0 free-tier\n",
    });
    expect(lean.ok).toBe(true);
    expect(lean.hasSecret).toBe(false);

    const bloatedL1 = auditMemoryLayer({
      name: "bloated.md",
      layer: "L1",
      content: Array.from({ length: 120 }, (_, i) => `- rule line ${i}`).join("\n"),
    });
    expect(bloatedL1.ok).toBe(false);
    expect(bloatedL1.issues.some((x) => x.startsWith("lines_exceed_budget"))).toBe(true);

    const largeL3 = auditMemoryLayer({
      name: "docs/reference.md",
      layer: "L3",
      content: Array.from({ length: 160 }, (_, i) => `- detail line ${i}`).join("\n"),
    });
    expect(largeL3.ok).toBe(true);
  });

  it("source-level secret gate blocks keys, tokens, and PINs from handoffs and lessons", () => {
    expect(containsSecretPattern("AIzaSyDummySecretKeyValue1234567890")).toBe(true);
    expect(containsSecretPattern("pin: 4829")).toBe(true);
    expect(containsSecretPattern("Clean verified status line with 137 tests.")).toBe(false);

    expect(() =>
      buildSessionHandoff({
        taskId: "T-BAD",
        title: "Leak test",
        verifiedFacts: ["AIzaSyDummySecretKeyValue1234567890"],
      }),
    ).toThrow(/secret pattern/i);
  });

  it("builds a crisp, bounded no-/compact Session-Per-Task handoff", () => {
    const { markdown, audit } = buildSessionHandoff({
      taskId: "TASK-C-VAD",
      title: "Local VAD Barge-In",
      commitSha: "abc1234",
      verifiedFacts: ["Zero cloud audio upload", "100% in-browser DSP"],
      liveProof: ["https://baominhchu.github.io/julia-voice-personality/"],
      pointers: ["README.md"],
    });
    expect(audit.ok).toBe(true);
    expect(audit.lines).toBeLessThanOrEqual(40);
    expect(markdown).toContain("No /compact");
    expect(markdown).toContain("TASK-C-VAD");
    expect(markdown).toContain("On-Demand L3/L4 Pointers");
  });

  it("manual lesson queue never auto-promotes without Sir's explicit yes", () => {
    const q = createLessonQueue();
    const added = q.enqueue({
      mistake: "Sampled CDP baseline before Turn 1 lazy AudioContext mount.",
      fix: "Warm up 1 turn before taking steady-state listener baseline.",
      evidence: "Run 49663522602 flat 215 listeners min 1..30.",
    });
    expect(added.status).toBe("queued");

    const blocked = q.promote(added.id);
    expect(blocked.ok).toBe(false);
    expect(q.list()[0].status).toBe("queued");

    const approved = q.promote(added.id, { sirApproved: true });
    expect(approved.ok).toBe(true);
    expect(q.list()[0].status).toBe("promoted");
    expect(q.toMarkdown()).toContain("No Auto-Promote");
  });
});