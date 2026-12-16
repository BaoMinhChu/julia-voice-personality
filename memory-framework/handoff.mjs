// Personal 4-Layer Memory & No-Compact Session-Per-Task Handoff Toolkit (zero dependencies, Node 22+ ESM).
// Adopted pillars from 16 Dec memory framework mining:
//   1) Session per task (fresh context per scoped task)
//   2) No /compact (write a verified, bounded handoff file instead of lossy compaction)
//   3) Lean <100-line / <1200-token L1/L2 pointers (move detail behind L3/L4 file pointers)
//   4) Manual sandbox lesson queue (never auto-promotes into global rules without Sir's explicit yes)

export const DEFAULT_L1_L2_MAX_LINES = 100;
export const DEFAULT_L1_L2_MAX_TOKENS = 1200;

const SECRET_PATTERNS = [
  /AIza[0-9A-Za-z_-]{20,}/,
  /\bsk-[0-9A-Za-z_-]{20,}\b/,
  /\bgh[pousr]_[0-9A-Za-z]{20,}\b/,
  /\bBearer\s+[0-9A-Za-z._-]{20,}\b/i,
  /\b(?:api[_-]?key|password|secret|pin)\s*[:=]\s*["']?[0-9A-Za-z._-]{4,}/i,
];

/** Source-level secret check: rejects secrets before writing any memory or handoff file. */
export function containsSecretPattern(text) {
  const s = String(text ?? "");
  return SECRET_PATTERNS.some((re) => re.test(s));
}

/** Conservative token estimate (~4 chars/token for English/Markdown/code). */
export function estimateTokens(text) {
  const s = String(text ?? "");
  return Math.ceil(s.length / 4);
}

/** Audit an always-loaded L1/L2 memory file against lean line + token budgets and secret discipline. */
export function auditMemoryLayer({
  name,
  layer,
  content,
  maxLines = DEFAULT_L1_L2_MAX_LINES,
  maxTokens = DEFAULT_L1_L2_MAX_TOKENS,
}) {
  const s = String(content ?? "");
  const lines = s.length === 0 ? 0 : s.replace(/\r\n/g, "\n").split("\n").length;
  const tokens = estimateTokens(s);
  const hasSecret = containsSecretPattern(s);
  const issues = [];

  if (hasSecret) issues.push("secret_pattern_detected");
  if ((layer === "L1" || layer === "L2") && lines > maxLines) {
    issues.push(`lines_exceed_budget (${lines} > ${maxLines})`);
  }
  if ((layer === "L1" || layer === "L2") && tokens > maxTokens) {
    issues.push(`tokens_exceed_budget (~${tokens} > ${maxTokens})`);
  }

  return {
    name,
    layer,
    lines,
    chars: s.length,
    estimatedTokens: tokens,
    hasSecret,
    ok: issues.length === 0,
    issues,
  };
}

/**
 * Build a crisp, bounded, no-/compact Session-Per-Task handoff document.
 * Throws if any secret pattern is detected so secrets never enter handoff files.
 */
export function buildSessionHandoff({
  taskId,
  title,
  dateIso = new Date().toISOString(),
  commitSha = "uncommitted",
  verifiedFacts = [],
  liveProof = [],
  nextStep = "Await Sir's explicit yes before live adoption.",
  blockers = [],
  pointers = [],
}) {
  const lines = [
    `# Session Handoff — ${taskId}: ${title}`,
    `- Updated: ${dateIso}`,
    `- Commit: \`${commitSha}\``,
    `- Policy: Personal only · $0 free-tier · No /compact (rotate fresh) · Nothing adopted live without Sir yes`,
    "",
    "## Verified Facts",
    ...(verifiedFacts.length ? verifiedFacts.map((f) => `- ${f}`) : ["- None recorded yet."]),
    "",
    "## Live Proof",
    ...(liveProof.length ? liveProof.map((p) => `- ${p}`) : ["- Pending verification."]),
    "",
    "## Next Step & Blockers",
    `- Next: ${nextStep}`,
    ...(blockers.length ? blockers.map((b) => `- Blocker: ${b}`) : ["- Blockers: none"]),
  ];

  if (pointers.length > 0) {
    lines.push("", "## On-Demand L3/L4 Pointers");
    for (const ptr of pointers) lines.push(`- ${ptr}`);
  }

  const markdown = lines.join("\n") + "\n";
  if (containsSecretPattern(markdown)) {
    throw new Error("Refused to write session handoff: secret pattern detected.");
  }
  const audit = auditMemoryLayer({
    name: `${taskId}-handoff.md`,
    layer: "L2",
    content: markdown,
    maxLines: 60,
    maxTokens: 900,
  });
  return { markdown, audit };
}

/**
 * Manual sandbox lesson queue (in-memory / JSON-serializable).
 * Lessons stay strictly in "queued" state until promoted with explicit { sirApproved: true }.
 */
export function createLessonQueue(initial = []) {
  const items = initial.map((x) => ({ ...x }));

  return {
    list() {
      return items.map((x) => ({ ...x }));
    },
    enqueue({ id, mistake, fix, evidence, source = "manual", createdAt = new Date().toISOString() }) {
      const text = `${mistake} ${fix} ${evidence}`;
      if (containsSecretPattern(text)) {
        throw new Error("Refused to queue lesson: secret pattern detected.");
      }
      const entry = {
        id: id || `L-${String(items.length + 1).padStart(3, "0")}`,
        mistake: String(mistake).trim(),
        fix: String(fix).trim(),
        evidence: String(evidence).trim(),
        source,
        createdAt,
        status: "queued",
        promotedAt: null,
      };
      items.push(entry);
      return { ...entry };
    },
    promote(lessonId, { sirApproved = false, promotedAt = new Date().toISOString() } = {}) {
      if (sirApproved !== true) {
        return {
          ok: false,
          reason: "blocked_requires_sir_yes",
          message: "Standing rule: lessons cannot auto-promote into global rules without Sir's explicit yes.",
        };
      }
      const found = items.find((x) => x.id === lessonId);
      if (!found) {
        return { ok: false, reason: "not_found", message: `Lesson ${lessonId} not found.` };
      }
      found.status = "promoted";
      found.promotedAt = promotedAt;
      return { ok: true, lesson: { ...found } };
    },
    toMarkdown() {
      const header = [
        "# Personal Reflect Queue (Manual Review Only — No Auto-Promote)",
        "",
        "| ID | Status | Mistake | Fix | Evidence |",
        "|---|---|---|---|---|",
      ];
      const rows = items.map(
        (x) =>
          `| ${x.id} | ${x.status} | ${x.mistake.replace(/\|/g, "/")} | ${x.fix.replace(/\|/g, "/")} | ${x.evidence.replace(/\|/g, "/")} |`,
      );
      return [...header, ...rows].join("\n") + "\n";
    },
  };
}