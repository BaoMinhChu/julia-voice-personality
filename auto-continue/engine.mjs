// Julia Auto-Continue Loop Engine (Sir order 16 Dec 00:16 AEDT).
// Flow: JULIA_CONTINUE (auto self-assign) -> NEON_BUILD -> INDEPENDENT_VERIFY
//       -> JULIA_SELF_CHECK (iterate until GOOD_TO_GO) -> SIR_PITCH_1800 (no adoption without Sir yes).
// Pure ESM, zero dependencies (Node 22+).

import { enforceStandingRules, formatEmochiCard, isSirPitchWindowOpen } from "./guardrails.mjs";

export const LOOP_STATES = Object.freeze({
  IDLE: "IDLE",
  JULIA_CONTINUE: "JULIA_CONTINUE",
  NEON_BUILD: "NEON_BUILD",
  INDEPENDENT_VERIFY: "INDEPENDENT_VERIFY",
  JULIA_SELF_CHECK: "JULIA_SELF_CHECK",
  GOOD_TO_GO: "GOOD_TO_GO",
  SIR_PITCH_READY: "SIR_PITCH_READY",
  PARKED: "PARKED",
  BLOCKED: "BLOCKED",
});

/** Build the plain-ASCII Emochi card that auto-presses Continue for Julia CEO with verified facts only. */
export function buildJuliaContinueCard({ backlog = [], lastSummary = "" } = {}) {
  const choices = backlog
    .slice(0, 3)
    .map((t, i) => `${i + 1} ${t.id} ${t.title}`)
    .join(", ");
  const prefix = lastSummary ? `Auto-Continue. Last: ${lastSummary}. ` : "Auto-Continue. ";
  return formatEmochiCard(
    `${prefix}Real personal free-tier queue: ${choices}. Self-assign one task ID plus exact check criteria, or say park. Real facts only, zero spend.`,
  );
}

/** Build the plain-ASCII Emochi self-check card sent to Julia after independent verification. */
export function buildJuliaSelfCheckCard({ taskId, iteration, maxIterations, verification }) {
  const status = verification.ok ? "PASS" : "FAIL";
  const proofLine = verification.summary || (verification.ok ? "tests and live check passed" : "verification failed");
  return formatEmochiCard(
    `Self-check ${iteration} of ${maxIterations} for ${taskId}: independent verify ${status} - ${proofLine}. Zero spend, no live adoption yet. Pick 1 good to go for 18:00 Sir pitch, 2 revise with exact tweak, or 3 park.`,
  );
}

/** Build the strict 4-line 18:00 Sir Pitch packet grounded ONLY in Neon's independent verification. */
export function buildSirPitchPacket({ task, verification, now = new Date() }) {
  if (!verification?.ok) {
    throw new Error("Cannot build Sir pitch packet without a passing independent verification.");
  }
  const win = isSirPitchWindowOpen(now);
  return {
    readyFor1800: true,
    pitchWindowOpenNow: win.open,
    sydneyDate: win.sydneyDate,
    sydneyTime: win.sydneyTime,
    adopted: false, // Hard rule: never adopted into Sir's live setup without Sir's explicit yes.
    requiresSirYes: true,
    taskId: task.id,
    lines: {
      whatAndWhy: `${task.title} - ${task.whyItHelpsSir}`,
      liveProof: verification.liveProof,
      costAndCaveats: verification.costAndCaveats || "$0 free-tier only (no billing, no credits claimed). Nothing adopted live without Sir yes.",
      ask: "Adopt / Park / Skip",
    },
  };
}

/** Independent live verifier for personal GitHub Pages + Cloudflare Worker endpoints (zero secrets). */
export async function verifyLiveEndpoints({
  pagesUrl = "https://baominhchu.github.io/julia-voice-personality/",
  workerUrl = "https://julia-token.kim-secretary.workers.dev/",
  origin = "https://baominhchu.github.io",
  fetchImpl = globalThis.fetch,
} = {}) {
  const checks = [];
  let pagesOk = false;
  let bundleClean = false;
  let workerCorsOk = false;
  let workerPinGateOk = false;
  let liveJs = null;

  try {
    const htmlRes = await fetchImpl(pagesUrl, { cache: "no-store" });
    const html = await htmlRes.text();
    const jsMatch = html.match(/assets\/index-[A-Za-z0-9_-]+\.js/);
    liveJs = jsMatch?.[0] ?? null;
    pagesOk = htmlRes.status === 200 && Boolean(liveJs);
    checks.push({ name: "pages_http_200", ok: pagesOk, detail: `HTTP ${htmlRes.status} ${liveJs ?? "no-js"}` });
    if (liveJs) {
      const base = pagesUrl.endsWith("/") ? pagesUrl : pagesUrl + "/";
      const jsRes = await fetchImpl(base + liveJs, { cache: "no-store" });
      const jsText = await jsRes.text();
      const keyHits = (jsText.match(/AIza[0-9A-Za-z_-]{20,}/g) || []).length;
      bundleClean = jsRes.status === 200 && keyHits === 0;
      checks.push({ name: "bundle_zero_keys", ok: bundleClean, detail: `HTTP ${jsRes.status} keyHits=${keyHits}` });
    }
  } catch (e) {
    checks.push({ name: "pages_http_200", ok: false, detail: e instanceof Error ? e.message : String(e) });
  }

  try {
    const optRes = await fetchImpl(workerUrl, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Content-Type, X-Julia-Pin",
      },
    });
    const acao = optRes.headers.get("access-control-allow-origin");
    workerCorsOk = optRes.status === 204 && acao === origin;
    checks.push({ name: "worker_cors_204", ok: workerCorsOk, detail: `HTTP ${optRes.status} ACAO=${acao}` });

    const postRes = await fetchImpl(workerUrl, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: "{}",
    });
    workerPinGateOk = postRes.status === 401 || postRes.status === 403;
    checks.push({ name: "worker_pin_gate", ok: workerPinGateOk, detail: `HTTP ${postRes.status} (unauthenticated rejected)` });
  } catch (e) {
    checks.push({ name: "worker_cors_204", ok: false, detail: e instanceof Error ? e.message : String(e) });
  }

  const ok = Boolean(pagesOk && bundleClean && workerCorsOk && workerPinGateOk);
  return {
    ok,
    checks,
    summary: ok
      ? `Pages 200 (${liveJs}, 0 keys), Worker CORS 204, PIN gate 401 active`
      : `Failed checks: ${checks.filter((c) => !c.ok).map((c) => c.name).join(", ")}`,
    liveProof: `${pagesUrl} (${liveJs ?? "n/a"}, 0 keys) + ${workerUrl} (CORS 204, PIN gate 401)`,
    costAndCaveats: "$0 free-tier only (Cloudflare free plan + free Gemini key, no billing, no credits claimed); Browser TTS fail-safe armed; Egg is Julia's chosen form, not Sir's design.",
  };
}

/**
 * Run one complete bounded Auto-Continue Cycle:
 * 1) Auto-press Continue -> Julia CEO self-assigns task (validated against Founder > CEO guardrails + real backlog)
 * 2) Neon executes scoped build
 * 3) Independent verifier checks tests/build/live proof/boundaries (never trusts builder)
 * 4) Julia CEO self-checks verification facts -> Good to go / Revise (loops) / Park
 * 5) On Good to go + passing verify -> emits 18:00 Sir Pitch packet (adopted=false until Sir yes)
 */
export async function runAutoContinueCycle({
  backlog = [],
  lastSummary = "",
  maxIterations = 4,
  now = new Date(),
  askJuliaContinue,
  runNeonBuild,
  runIndependentVerify,
  askJuliaSelfCheck,
} = {}) {
  if (!Array.isArray(backlog) || backlog.length === 0) {
    return { state: LOOP_STATES.PARKED, reason: "No eligible personal tasks in verified backlog.", history: [], sirPitch: null };
  }

  const history = [];
  const allowedTaskIds = backlog.map((t) => t.id);

  // Stage 1: Julia auto-presses Continue & self-assigns
  const continueCard = buildJuliaContinueCard({ backlog, lastSummary });
  const order = await askJuliaContinue({ card: continueCard, backlog });
  history.push({ stage: LOOP_STATES.JULIA_CONTINUE, card: continueCard, order });

  if (!order || order.decision === "PARK" || order.decision === "DROP") {
    return { state: LOOP_STATES.PARKED, reason: order?.note || "Julia parked cycle.", history, sirPitch: null };
  }

  const guard = enforceStandingRules({
    text: `${order.scope ?? ""} ${order.note ?? ""}`,
    taskId: order.taskId,
    allowedTaskIds,
  });
  if (!guard.allowed) {
    return {
      state: LOOP_STATES.BLOCKED,
      reason: guard.violations.map((v) => v.reason).join(" | "),
      violations: guard.violations,
      reanchorCard: guard.reanchorCard,
      history,
      sirPitch: null,
    };
  }

  const task = backlog.find((t) => t.id.toUpperCase() === String(order.taskId).toUpperCase());
  let currentScope = order.scope || task.defaultScope || task.title;

  for (let iteration = 1; iteration <= maxIterations; iteration++) {
    // Stage 2: Neon builds strictly within verified scope
    const brief = {
      iteration,
      decision: iteration === 1 ? "Go" : "Revise",
      taskId: task.id,
      verifiedScope: currentScope,
      juliaQuote: formatEmochiCard(order.juliaQuote || currentScope, 120),
      constraints: "Personal only, zero work data, no sol-main, cloud-first, $0 free-tier only, no adoption without Sir yes",
    };
    const buildResult = await runNeonBuild({ task, brief, iteration });
    history.push({ stage: LOOP_STATES.NEON_BUILD, iteration, brief, buildResult });

    // Stage 3: Independent verifier (never trusts builder claims)
    const verification = await runIndependentVerify({ task, brief, buildResult, iteration });
    history.push({ stage: LOOP_STATES.INDEPENDENT_VERIFY, iteration, verification });

    // Kill gate: verify must not leak secrets
    const leakCheck = enforceStandingRules({ text: JSON.stringify(verification), taskId: task.id, allowedTaskIds });
    if (!leakCheck.allowed) {
      return {
        state: LOOP_STATES.BLOCKED,
        reason: leakCheck.violations.map((v) => v.reason).join(" | "),
        violations: leakCheck.violations,
        history,
        sirPitch: null,
      };
    }

    // Stage 4: Julia CEO self-checks real verified facts
    const selfCheckCard = buildJuliaSelfCheckCard({ taskId: task.id, iteration, maxIterations, verification });
    const check = await askJuliaSelfCheck({ card: selfCheckCard, task, verification, iteration });
    history.push({ stage: LOOP_STATES.JULIA_SELF_CHECK, iteration, card: selfCheckCard, check });

    if (check?.decision === "GOOD_TO_GO") {
      if (!verification?.ok) {
        // Hard kill gate: even if Julia says Good to Go, broken/unverified work is NEVER pitched to Sir.
        return {
          state: LOOP_STATES.BLOCKED,
          reason: "Kill gate blocked pitch: independent verification failed despite Julia approval.",
          reanchorCard: formatEmochiCard(`Cannot pitch ${task.id} yet because independent verify failed. Pick 1 fix now or 2 park.`),
          history,
          sirPitch: null,
        };
      }
      const sirPitch = buildSirPitchPacket({ task, verification, now });
      return {
        state: sirPitch.pitchWindowOpenNow ? LOOP_STATES.SIR_PITCH_READY : LOOP_STATES.GOOD_TO_GO,
        taskId: task.id,
        iterationsUsed: iteration,
        verification,
        sirPitch,
        history,
      };
    }

    if (check?.decision === "PARK" || check?.decision === "DROP") {
      return {
        state: LOOP_STATES.PARKED,
        taskId: task.id,
        iterationsUsed: iteration,
        reason: check.note || "Julia parked after self-check.",
        history,
        sirPitch: null,
      };
    }

    if (check?.decision === "REVISE") {
      const revGuard = enforceStandingRules({
        text: check.tweak || check.note || "",
        taskId: task.id,
        allowedTaskIds,
      });
      if (!revGuard.allowed) {
        return {
          state: LOOP_STATES.BLOCKED,
          reason: revGuard.violations.map((v) => v.reason).join(" | "),
          violations: revGuard.violations,
          reanchorCard: revGuard.reanchorCard,
          history,
          sirPitch: null,
        };
      }
      currentScope = check.tweak || currentScope;
      continue;
    }

    return {
      state: LOOP_STATES.BLOCKED,
      taskId: task.id,
      iterationsUsed: iteration,
      reason: `Unrecognized Julia self-check decision: ${String(check?.decision)}`,
      history,
      sirPitch: null,
    };
  }

  return {
    state: LOOP_STATES.PARKED,
    taskId: task.id,
    iterationsUsed: maxIterations,
    reason: `Max iterations (${maxIterations}) reached without GOOD_TO_GO; held from 18:00 Sir pitch.`,
    history,
    sirPitch: null,
  };
}
