import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import { fetchLiveStatus, type LiveLoopStatus } from "@/state/chartPatterns";

/** Poll cadence for the live-loop health snapshot shared by the live-scope badges. */
export const LIVE_STATUS_POLL_MS = 60_000;

/**
 * Live-loop health while `active()` is true. The snapshot is fetched once on
 * activation and then every {@link LIVE_STATUS_POLL_MS}; any failure (or a
 * null/non-ok response) clears it so callers hide their badge or fall back to
 * a plain stat. Inactive scope keeps it null and never fetches.
 */
export function useLiveStatus(active: Accessor<boolean>): Accessor<LiveLoopStatus | null> {
  const [status, setStatus] = createSignal<LiveLoopStatus | null>(null);
  createEffect(() => {
    if (!active()) {
      setStatus(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const next = await fetchLiveStatus();
        if (!cancelled) setStatus(next);
      } catch {
        if (!cancelled) setStatus(null);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), LIVE_STATUS_POLL_MS);
    onCleanup(() => {
      cancelled = true;
      window.clearInterval(timer);
    });
  });
  return status;
}
