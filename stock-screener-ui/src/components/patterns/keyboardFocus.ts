/**
 * Focus is lost when the browser drops it to <body> (or a node that left the
 * DOM) because the focused row/card was removed or replaced by an update.
 */
export function focusWasLost(): boolean {
  const active = document.activeElement as HTMLElement | null;
  return !active || active === document.body || !active.isConnected;
}

/**
 * Focus a target that may mount in the wake of the same reactive update (a
 * re-created row, a virtualized row scrolled into view) — retry for a couple
 * of frames, never steal focus if the target never lands.
 */
export function focusWhenReady(
  target: () => HTMLElement | null | undefined,
  attempts = 2,
): void {
  let left = attempts;
  const attempt = () => {
    const el = target();
    if (el?.isConnected) {
      el.focus({ preventScroll: true });
      if (document.activeElement === el) return;
    }
    if (left <= 0) return;
    left -= 1;
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(attempt);
    else queueMicrotask(attempt);
  };
  queueMicrotask(attempt);
}
