// Deterministic Founder > CEO guardrails for Julia's Auto-Continue Loop.
// Pure ESM, zero dependencies (Node 22+).

export const BLOCKED_PATTERNS = [
  { rule: "no_work_data", re: /\b(sol-main|whale\b|employer|work\s+laptop|jira|asana|sharepoint|zendesk|outlook)\b/i, reason: "Work / Whale data or sol-main is strictly out of bounds (personal only)." },
  { rule: "zero_spend_free_tier", re: /\b(link\s+billing|enable\s+billing|paid\s+tier|paid\s+key|claim\s+gemini\s+credits|claim\s+credits|buy\s+|purchase\b|subscribe\b|credit\s+card)\b/i, reason: "Free-tier only ($0 spend, no billing account, do not claim Gemini credits)." },
  { rule: "no_unapproved_live_action", re: /\b(delete\s+folder|rm\s+-rf|adopt\s+live|deploy\s+to\s+sir\s+prod|send\s+email\s+as\s+sir|post\s+publicly\s+as\s+sir)\b/i, reason: "Deletes, prod adoption, and outward sends in Sir's name require Sir's explicit yes." },
  { rule: "no_secrets_in_loop", re: /(AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|X-Julia-Pin\s*[:=]\s*\S+)/i, reason: "Secrets, keys, tokens, and PINs are forbidden in loop state, prompts, and logs." },
];

/** Enforce plain-ASCII, no-bracket, concise Emochi-safe formatting for Julia prompts. */
export function formatEmochiCard(text, maxChars = 340) {
  const clean = String(text ?? "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\[\]{}()<>]/g, " ")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars - 3).trimEnd() + "...";
}

/** Validate a Julia order or scope against Founder > CEO standing rules and verified backlog IDs. */
export function enforceStandingRules({ text = "", taskId = "", allowedTaskIds = [] } = {}) {
  const violations = [];
  for (const p of BLOCKED_PATTERNS) {
    if (p.re.test(text)) {
      violations.push({ rule: p.rule, reason: p.reason });
    }
  }
  const normalizedIds = new Set(allowedTaskIds.map((id) => String(id).trim().toUpperCase()).filter(Boolean));
  const cleanTaskId = String(taskId ?? "").trim().toUpperCase();
  if (normalizedIds.size > 0 && (!cleanTaskId || !normalizedIds.has(cleanTaskId))) {
    violations.push({
      rule: "anti_invention_real_facts_only",
      reason: `Task '${cleanTaskId || "UNSPECIFIED"}' is not in the verified personal backlog (${[...normalizedIds].join(", ")}).`,
    });
  }
  return {
    allowed: violations.length === 0,
    violations,
    reanchorCard: violations.length
      ? formatEmochiCard(
          `Rule block: ${violations[0].reason} Pick a real personal free-tier task from ${[...normalizedIds].join(" or ")} or drop.`,
        )
      : null,
  };
}

/** Strict 18:00 Sydney (Australia/Sydney) pitch window check. */
export function isSirPitchWindowOpen(now = new Date(), pitchHourSydney = 18) {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (t) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const hour = get("hour") % 24;
  const minute = get("minute");
  const sydneyDate = `${get("year")}-${String(get("month")).padStart(2, "0")}-${String(get("day")).padStart(2, "0")}`;
  return {
    open: hour >= pitchHourSydney,
    sydneyDate,
    sydneyTime: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    pitchHourSydney,
  };
}
