/**
 * Accessibility & reduced-motion state resolver for Julia Person Rig and Vork MP4 loops.
 * Respects OS `prefers-reduced-motion: reduce` by default while allowing explicit user
 * Pause/Resume control via keyboard or pointer.
 */
export interface MotionPreferenceInput {
  osReducedMotion: boolean;
  /** null = follow OS preference; true = user forced pause; false = user forced play */
  userPausedOverride: boolean | null;
}

export interface MotionPreferenceState {
  isReducedOrPaused: boolean;
  shouldAnimateRig: boolean;
  shouldAutoPlayVideo: boolean;
  buttonLabel: string;
  statusText: string;
}

export function resolveMotionState(input: MotionPreferenceInput): MotionPreferenceState {
  const isReducedOrPaused = input.userPausedOverride !== null ? input.userPausedOverride : input.osReducedMotion;
  if (isReducedOrPaused) {
    return {
      isReducedOrPaused: true,
      shouldAnimateRig: false,
      shouldAutoPlayVideo: false,
      buttonLabel: "Resume Motion & Video Loops",
      statusText: input.osReducedMotion && input.userPausedOverride === null
        ? "Reduced motion active (OS preference) — rig frozen & MP4 loops paused"
        : "Motion paused by user — rig frozen & MP4 loops paused",
    };
  }
  return {
    isReducedOrPaused: false,
    shouldAnimateRig: true,
    shouldAutoPlayVideo: true,
    buttonLabel: "Pause Motion & Video Loops",
    statusText: "Live motion active — rig & Vork MP4 loops playing",
  };
}

/**
 * Roving toolbar keyboard navigation helper (ArrowLeft/Right/Up/Down, Home, End).
 * Returns the next focus index, or null if the key is not a toolbar navigation key.
 */
export function nextToolbarIndex(currentIndex: number, key: string, total: number): number | null {
  if (total <= 0) return null;
  const clamped = Math.max(0, Math.min(total - 1, currentIndex));
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (clamped + 1) % total;
    case "ArrowLeft":
    case "ArrowUp":
      return (clamped - 1 + total) % total;
    case "Home":
      return 0;
    case "End":
      return total - 1;
    default:
      return null;
  }
}