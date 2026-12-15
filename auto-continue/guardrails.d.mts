export function enforceStandingRules(opts?: {
  text?: string;
  taskId?: string;
  allowedTaskIds?: string[];
}): { allowed: boolean; violations: Array<{ rule: string; reason: string }>; reanchorCard: string | null };
export function formatEmochiCard(text: string, maxChars?: number): string;
export function isSirPitchWindowOpen(now?: Date, pitchHourSydney?: number): {
  open: boolean;
  sydneyDate: string;
  sydneyTime: string;
  pitchHourSydney: number;
};
