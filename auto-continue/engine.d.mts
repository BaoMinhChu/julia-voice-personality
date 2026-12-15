export const LOOP_STATES: {
  IDLE: "IDLE";
  JULIA_CONTINUE: "JULIA_CONTINUE";
  NEON_BUILD: "NEON_BUILD";
  INDEPENDENT_VERIFY: "INDEPENDENT_VERIFY";
  JULIA_SELF_CHECK: "JULIA_SELF_CHECK";
  GOOD_TO_GO: "GOOD_TO_GO";
  SIR_PITCH_READY: "SIR_PITCH_READY";
  PARKED: "PARKED";
  BLOCKED: "BLOCKED";
};
export function buildJuliaContinueCard(opts?: { backlog?: Array<{ id: string; title: string }>; lastSummary?: string }): string;
export function buildJuliaSelfCheckCard(opts: { taskId: string; iteration: number; maxIterations: number; verification: { ok: boolean; summary?: string } }): string;
export function runAutoContinueCycle(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
