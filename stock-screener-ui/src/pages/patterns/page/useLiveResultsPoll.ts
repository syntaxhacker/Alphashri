import { createEffect, onCleanup } from "solid-js";

/** Cadence for the live-pane results poll (the server's own poll is ~60s). */
export const LIVE_RESULTS_POLL_MS = 3000;

/**
 * Poll the read-only live results while the live pane is on screen.
 *
 * The live pseudo-universe has no push stream of its own, so newly saved
 * live hits would otherwise only appear on reload. Polls only while the tab
 * is visible; an unchanged poll is free downstream because rows reconcile
 * by content.
 */
export function useLiveResultsPoll(
  isLive: () => boolean,
  load: () => void,
  intervalMs: number = LIVE_RESULTS_POLL_MS,
): void {
  createEffect(() => {
    if (!isLive()) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, intervalMs);
    onCleanup(() => clearInterval(id));
  });
}
