// CLI for Personal 4-Layer Memory & No-Compact Session-Per-Task Handoff Toolkit.
// Usage:
//   node memory-framework/cli.mjs --audit
//   node memory-framework/cli.mjs --handoff
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditMemoryLayer, buildSessionHandoff, createLessonQueue } from "./handoff.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));

if (args.has("--audit")) {
  const targets = [
    { rel: "README.md", layer: "L3" },
    { rel: "auto-continue/README.md", layer: "L3" },
    { rel: "memory-framework/README.md", layer: "L2" },
  ];
  const results = targets
    .filter((t) => fs.existsSync(path.join(rootDir, t.rel)))
    .map((t) =>
      auditMemoryLayer({
        name: t.rel,
        layer: t.layer,
        content: fs.readFileSync(path.join(rootDir, t.rel), "utf8"),
      }),
    );
  console.log(JSON.stringify({ ok: results.every((r) => r.ok), layers: results }, null, 2));
  if (!results.every((r) => r.ok)) process.exit(1);
} else if (args.has("--handoff")) {
  const { markdown, audit } = buildSessionHandoff({
    taskId: "JULIA-PERSONAL",
    title: "Voice Latency + Endurance + 4 Scenarios + VAD Barge-In",
    verifiedFacts: [
      "Warm Gemini Live TTFA cut from 2,556ms to 292ms app / 349ms click (Sir real PIN ear-check passed 476ms).",
      "30-min cloud Chromium CDP stress run 49663522602 completed: 360/360 turns OK, 0 errors, 0.0% RMS drift, flat 5.11 MB heap, flat 215 listeners min 1-30.",
      "All 4 Personality Test chips live: Professional, Casual, Difficult, Professional Sarcasm.",
    ],
    liveProof: [
      "https://baominhchu.github.io/julia-voice-personality/",
      "https://github.com/BaoMinhChu/julia-voice-personality/actions/runs/49663522602",
    ],
    nextStep: "17:00 Julia dry run -> 18:00 Sir pitch (adopted: false until Sir's yes).",
    pointers: ["README.md", "auto-continue/state/latest-cycle.json", "memory-framework/README.md"],
  });
  const q = createLessonQueue();
  q.enqueue({
    id: "L-001",
    mistake: "Stress script sampled listener baseline at t=0 before Turn 1 lazy AudioContext mount (202 -> 215).",
    fix: "Measure listener leak delta from post-warmup Turn 1 to Turn 360 instead of pre-mount t=0.",
    evidence: "Run 49663522602 artifact 16939777386: flat 215 listeners across all 28 samples min 1..30.",
  });
  const outDir = path.join(rootDir, "memory-framework", "state");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "SESSION-HANDOFF.md"), markdown, "utf8");
  fs.writeFileSync(path.join(outDir, "reflect-queue.md"), q.toMarkdown(), "utf8");
  console.log(JSON.stringify({ ok: audit.ok, handoffAudit: audit, queuedLessons: q.list().length }, null, 2));
} else {
  console.log("Usage: node memory-framework/cli.mjs [--audit | --handoff]");
}