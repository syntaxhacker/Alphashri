/**
 * Ref-counted body scroll lock shared by every overlay.
 *
 * Overlays stack (a drawer over a modal, a modal over a drawer), so each one
 * must not save/restore `body.style.overflow` on its own: closing the lower
 * overlay while the upper is still open unlocked scrolling, and closing the
 * last one then restored "hidden" forever. One counter owns the lock; only the
 * final release restores the original value.
 */
let locks = 0;
let previousOverflow = "";

/** Locks body scrolling; call the returned release exactly once. */
export function lockBodyScroll(): () => void {
  if (typeof document === "undefined") return () => {};
  if (locks === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  locks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks -= 1;
    if (locks === 0) document.body.style.overflow = previousOverflow;
  };
}

/** Test-only: drops the counter and the saved original. */
export function resetBodyScrollLock(): void {
  locks = 0;
  previousOverflow = "";
}
