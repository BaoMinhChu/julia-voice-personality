import { describe, expect, it, vi } from "vitest";
import { enforceStandingRules, formatEmochiCard, isSirPitchWindowOpen } from "../../../auto-continue/guardrails.mjs";
import { LOOP_STATES, buildJuliaContinueCard, runAutoContinueCycle } from "../../../auto-continue/engine.mjs";

const BACKLOG = [
  { id: "TASK-B", title: "Real Gemini audio via PIN gate", whyItHelpsSir: "Hands-free free-tier voice.", defaultScope: "Verify B" },
  { id: "TASK-C-VAD", title: "Silero VAD in-browser barge-in", whyItHelpsSir: "Local WASM voice detection.", defaultScope: "Build VAD" },
];

describe("Julia Auto-Continue Loop — Founder > CEO guardrails & Emochi formatting", () => {
  it("strips brackets and non-ASCII to produce Emochi-safe plain ASCII cards", () => {
    const card = formatEmochiCard("Hello [Julia] — pick (1) or {2} ✅");
    expect(card).not.toMatch(/[\[\]{}()<>]/);
    expect(card).toMatch(/^[\x20-\x7E]+$/);
  });

  it("blocks work/sol-main data, billing/credit claims, secrets, and invented tasks", () => {
    expect(enforceStandingRules({ text: "check sol-main repo", taskId: "TASK-B", allowedTaskIds: ["TASK-B"] }).allowed).toBe(false);
    expect(enforceStandingRules({ text: "claim Gemini credits and enable billing", taskId: "TASK-B", allowedTaskIds: ["TASK-B"] }).allowed).toBe(false);
    expect(enforceStandingRules({ text: "key AIzaSyFAKEKEYFORTESTING0123456789abcd", taskId: "TASK-B", allowedTaskIds: ["TASK-B"] }).allowed).toBe(false);
    expect(enforceStandingRules({ text: "book Milan trip with Tanaka", taskId: "MILAN-99", allowedTaskIds: ["TASK-B"] }).allowed).toBe(false);
    expect(enforceStandingRules({ text: "verify free-tier Browser TTS fail-safe", taskId: "TASK-B", allowedTaskIds: ["TASK-B"] }).allowed).toBe(true);
  });

  it("gates Sir 18:00 pitch strictly on Australia/Sydney clock", () => {
    // 2026-12-16 06:59 UTC = 17:59 AEDT (closed); 07:00 UTC = 18:00 AEDT (open)
    expect(isSirPitchWindowOpen(new Date("2026-12-16T06:59:00Z")).open).toBe(false);
    expect(isSirPitchWindowOpen(new Date("2026-12-16T07:00:00Z")).open).toBe(true);
  });
});

describe("Julia Auto-Continue Loop — End-to-end state machine", () => {
  it("iterates Julia order -> Neon build -> independent verify -> Revise -> Good to Go -> 18:00 Sir pitch (adopted=false)", async () => {
    const buildSpy = vi.fn(async ({ iteration }: { iteration: number }) => ({ ok: true, iter: iteration }));
    const verifySpy = vi.fn(async () => ({ ok: true, summary: "119 tests + Pages 200 + Worker 401", liveProof: "https://baominhchu.github.io/julia-voice-personality/" }));
    let checkCalls = 0;

    const res = await runAutoContinueCycle({
      backlog: BACKLOG,
      now: new Date("2026-12-16T07:05:00Z"), // 18:05 AEDT
      askJuliaContinue: async () => ({ decision: "GO", taskId: "TASK-B", scope: "Verify live PIN gate and fail-safe" }),
      runNeonBuild: buildSpy,
      runIndependentVerify: verifySpy,
      askJuliaSelfCheck: async () => {
        checkCalls += 1;
        return checkCalls === 1
          ? { decision: "REVISE", tweak: "Re-verify zero key leaks in dist bundle" }
          : { decision: "GOOD_TO_GO" };
      },
    });

    expect(res.state).toBe(LOOP_STATES.SIR_PITCH_READY);
    expect(res.iterationsUsed).toBe(2);
    expect(buildSpy).toHaveBeenCalledTimes(2);
    expect(verifySpy).toHaveBeenCalledTimes(2);
    const pitch = res.sirPitch as { readyFor1800: boolean; pitchWindowOpenNow: boolean; adopted: boolean; requiresSirYes: boolean; lines: { ask: string } };
    expect(pitch.readyFor1800).toBe(true);
    expect(pitch.pitchWindowOpenNow).toBe(true);
    expect(pitch.adopted).toBe(false);
    expect(pitch.requiresSirYes).toBe(true);
    expect(pitch.lines.ask).toBe("Adopt / Park / Skip");
  });

  it("holds pitch in GOOD_TO_GO before 18:00 AEDT", async () => {
    const res = await runAutoContinueCycle({
      backlog: BACKLOG,
      now: new Date("2026-12-16T02:00:00Z"), // 13:00 AEDT
      askJuliaContinue: async () => ({ decision: "GO", taskId: "TASK-C-VAD", scope: "Prototype Silero VAD" }),
      runNeonBuild: async () => ({ ok: true }),
      runIndependentVerify: async () => ({ ok: true, summary: "verified", liveProof: "https://example.test" }),
      askJuliaSelfCheck: async () => ({ decision: "GOOD_TO_GO" }),
    });
    expect(res.state).toBe(LOOP_STATES.GOOD_TO_GO);
    expect((res.sirPitch as { pitchWindowOpenNow: boolean }).pitchWindowOpenNow).toBe(false);
  });

  it("kill gate blocks pitch if independent verification failed even when Julia says GOOD_TO_GO", async () => {
    const res = await runAutoContinueCycle({
      backlog: BACKLOG,
      askJuliaContinue: async () => ({ decision: "GO", taskId: "TASK-B", scope: "Check B" }),
      runNeonBuild: async () => ({ ok: true }),
      runIndependentVerify: async () => ({ ok: false, summary: "live check failed" }),
      askJuliaSelfCheck: async () => ({ decision: "GOOD_TO_GO" }),
    });
    expect(res.state).toBe(LOOP_STATES.BLOCKED);
    expect(res.sirPitch).toBeNull();
  });

  it("auto-blocks rule clash on Julia self-assign or revision and returns re-anchor card", async () => {
    const res = await runAutoContinueCycle({
      backlog: BACKLOG,
      askJuliaContinue: async () => ({ decision: "GO", taskId: "TASK-B", scope: "Touch sol-main and claim Gemini credits" }),
      runNeonBuild: vi.fn(),
      runIndependentVerify: vi.fn(),
      askJuliaSelfCheck: vi.fn(),
    });
    expect(res.state).toBe(LOOP_STATES.BLOCKED);
    expect(typeof res.reanchorCard).toBe("string");
    expect(buildJuliaContinueCard({ backlog: BACKLOG })).toContain("Auto-Continue");
  });
});
