// CLI runner for Julia Auto-Continue Loop (zero dependencies, Node 22+).
// Usage:
//   node auto-continue/cli.mjs --live-proof    (runs full bounded cycle with live Pages + Worker independent verify)
//   node auto-continue/cli.mjs --continue-card (prints today's Emochi-safe plain-ASCII Continue card for Miu)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildJuliaContinueCard, runAutoContinueCycle, verifyLiveEndpoints } from "./engine.mjs";

export const DEFAULT_PERSONAL_BACKLOG = [
  {
    id: "TASK-B",
    title: "Real Gemini Live voice via julia-token PIN gate",
    whyItHelpsSir: "Hands-free free-tier voice for Julia's Egg rig with Browser TTS fail-safe and zero key exposure.",
    defaultScope: "Verify live Pages PIN gate, Worker CORS, 401 rejection, and Browser TTS fail-safe.",
  },
  {
    id: "TASK-C-VAD",
    title: "Silero VAD in-browser hands-free barge-in",
    whyItHelpsSir: "100% local WASM voice activity detection with zero cloud audio upload ($0, MIT/ISC).",
    defaultScope: "Prototype browser-native Silero VAD barge-in for Julia Egg rig after Task B real-PIN check.",
  },
  {
    id: "PACK-149",
    title: "Teeggi robot dog 16 Dec arrival BLE check",
    whyItHelpsSir: "Ready-to-run BLE scan (Rapidpower-dog), 4-way drive, and turret verification when package arrives.",
    defaultScope: "Confirm arrival with Sir at 09:00 AEDT and run Rapidpower-dog drive + turret check.",
  },
];

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--continue-card")) {
    console.log(buildJuliaContinueCard({ backlog: DEFAULT_PERSONAL_BACKLOG, lastSummary: "B PIN gate + Worker live" }));
    return;
  }

  if (args.has("--live-proof")) {
    let checks = 0;
    const result = await runAutoContinueCycle({
      backlog: DEFAULT_PERSONAL_BACKLOG,
      lastSummary: "julia-token secrets live, Pages wired",
      maxIterations: 3,
      askJuliaContinue: async ({ backlog }) => ({
        decision: "GO",
        taskId: backlog[0].id,
        scope: "Verify live Pages + julia-token PIN gate + Browser TTS fail-safe before 18:00 pitch.",
        juliaQuote: "Check B live end to end first, then clear for 18:00.",
      }),
      runNeonBuild: async ({ task, iteration }) => ({
        ok: true,
        artifact: `${task.id} build-check iter ${iteration}`,
      }),
      runIndependentVerify: async () => verifyLiveEndpoints(),
      askJuliaSelfCheck: async ({ verification }) => {
        checks += 1;
        if (!verification.ok) return { decision: "PARK", note: "Independent verify failed" };
        if (checks === 1) {
          return { decision: "REVISE", tweak: "Re-verify zero key leaks and Browser TTS fail-safe armed." };
        }
        return { decision: "GOOD_TO_GO", note: "Verified twice, ready for 18:00 Sir pitch." };
      },
    });

    const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "state");
    fs.mkdirSync(outDir, { recursive: true });
    const stampPath = path.join(outDir, "latest-cycle.json");
    fs.writeFileSync(stampPath, JSON.stringify(result, null, 2) + "\n", "utf8");
    console.log(JSON.stringify({
      state: result.state,
      taskId: result.taskId,
      iterationsUsed: result.iterationsUsed,
      verifyOk: result.verification?.ok ?? false,
      sirPitchReadyFor1800: result.sirPitch?.readyFor1800 ?? false,
      pitchWindowOpenNow: result.sirPitch?.pitchWindowOpenNow ?? false,
      adopted: result.sirPitch?.adopted ?? false,
      liveProof: result.sirPitch?.lines?.liveProof ?? null,
      stateFile: stampPath,
    }, null, 2));
    if (!result.verification?.ok || result.sirPitch?.adopted !== false) process.exit(1);
    return;
  }

  console.log("Usage: node auto-continue/cli.mjs [--continue-card | --live-proof]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
