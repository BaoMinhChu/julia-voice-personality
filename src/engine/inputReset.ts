/**
 * Bounded input remount key helper.
 *
 * In Chromium/Blink, clearing a controlled <input type="text"> in-place via
 * `value = ""` preserves a detached User-Agent Shadow DOM Text node inside
 * Blink's Editor UndoStack on every user edit (+1 CDP Node per turn).
 * Remounting the <input> via a React `key` upon submission allows Blink to
 * garbage-collect the old Shadow DOM UndoStack so `domNodes` plateaus flat.
 */
export function nextInputResetKey(currentKey: number, submittedText: string): number {
  return submittedText.trim().length > 0 ? currentKey + 1 : currentKey;
}