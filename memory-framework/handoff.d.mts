export declare const DEFAULT_L1_L2_MAX_LINES: number;
export declare const DEFAULT_L1_L2_MAX_TOKENS: number;

export interface LayerAuditResult {
  name: string;
  layer: "L1" | "L2" | "L3" | "L4";
  lines: number;
  chars: number;
  estimatedTokens: number;
  hasSecret: boolean;
  ok: boolean;
  issues: string[];
}

export interface LessonEntry {
  id: string;
  mistake: string;
  fix: string;
  evidence: string;
  source: string;
  createdAt: string;
  status: "queued" | "promoted";
  promotedAt: string | null;
}

export declare function containsSecretPattern(text: string): boolean;
export declare function estimateTokens(text: string): number;
export declare function auditMemoryLayer(opts: {
  name: string;
  layer: "L1" | "L2" | "L3" | "L4";
  content: string;
  maxLines?: number;
  maxTokens?: number;
}): LayerAuditResult;
export declare function buildSessionHandoff(opts: {
  taskId: string;
  title: string;
  dateIso?: string;
  commitSha?: string;
  verifiedFacts?: string[];
  liveProof?: string[];
  nextStep?: string;
  blockers?: string[];
  pointers?: string[];
}): { markdown: string; audit: LayerAuditResult };
export declare function createLessonQueue(initial?: LessonEntry[]): {
  list(): LessonEntry[];
  enqueue(entry: { id?: string; mistake: string; fix: string; evidence: string; source?: string; createdAt?: string }): LessonEntry;
  promote(
    lessonId: string,
    opts?: { sirApproved?: boolean; promotedAt?: string },
  ): { ok: true; lesson: LessonEntry } | { ok: false; reason: string; message: string };
  toMarkdown(): string;
};