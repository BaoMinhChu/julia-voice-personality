# Personal 4-Layer Memory & No-Compact Toolkit (`$0`, Zero Secrets)

Lean personal-only implementation of the adopted 16 Dec memory framework pillars:
- **L1/L2 (Always-loaded pointers):** kept strictly `< 100 lines` / `< 1,200 tokens` to avoid per-turn prompt bloat.
- **L3 (Project docs):** `README.md`, `auto-continue/README.md` loaded on demand.
- **L4 (Curated lessons):** manual `reflect-queue.md` — **never auto-promotes** without Sir's explicit `yes`.
- **Session-per-task + No `/compact`:** run `npm run memory:handoff` to emit a verified `< 60`-line `SESSION-HANDOFF.md`, then rotate to a fresh session.
- **Source-level secret gate:** refuses to write any handoff or lesson containing API keys, tokens, or PINs.