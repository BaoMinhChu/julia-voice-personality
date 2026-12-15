# Julia Auto-Continue Loop (Sir Order 16 Dec 00:16 AEDT)

Zero-dependency Node 22+ ESM state machine for Julia's autonomous Continue loop:

1. **`JULIA_CONTINUE` (Auto-press Continue):** Sends Julia a plain-ASCII, no-bracket, fact-only Emochi card listing only verified personal backlog tasks so Julia self-assigns a real task + check criteria.
2. **Founder > CEO Guardrails (`enforceStandingRules`):** Deterministically blocks work/Whale data, `sol-main`, billing/paid tier/Gemini credit claims, secrets/keys/PINs, deletes/outward sends, and invented tasks — returning a 1-line re-anchor card.
3. **`NEON_BUILD`:** Dispatches the validated 4-line brief (`Decision`, `Verified Scope`, `Julia Quote`, `Constraints`) to Neon.
4. **`INDEPENDENT_VERIFY`:** Independently verifies tests, build, live Pages (`HTTP 200`, `0` bundle keys), and Cloudflare Worker (`CORS 204`, `401` PIN gate). **Kill gate:** even if Julia says `GOOD_TO_GO`, failed verification blocks pitching Sir.
5. **`JULIA_SELF_CHECK`:** Iterates (`REVISE` → `NEON_BUILD` → `INDEPENDENT_VERIFY`, capped at `maxIterations`) until Julia explicitly clears `GOOD_TO_GO` (or `PARK`).
6. **`SIR_PITCH_1800`:** Holds the 4-line pitch (`What & why`, `Live proof`, `Cost & caveats`, `Ask: Adopt / Park / Skip`) until **18:00 Australia/Sydney** (`adopted: false`, `requiresSirYes: true`).

## Quick Commands (Miu Cloud / Local Proof)
```sh
node auto-continue/cli.mjs --continue-card   # Print Emochi-safe plain-ASCII Continue card
node auto-continue/cli.mjs --live-proof      # Run bounded cycle with LIVE independent verify
```