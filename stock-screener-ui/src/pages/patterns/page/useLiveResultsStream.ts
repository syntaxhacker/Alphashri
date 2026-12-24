import { createEffect, onCleanup } from "solid-js";
import { startLiveResultsTail } from "@/state/chartPatterns";

/**
 * Keep the live results feed streaming while the live pane is on screen.
 *
 * One `/results/stream` stays open at a time: the store tail merges items by
 * identity (an unchanged re-send patches nothing), reconnects with bounded
 * backoff when the server closes the response, pauses on a hidden tab, and is
 * aborted on scope exit/unmount.
 */
export function useLiveResultsStream(isLive: () => boolean): void {
  createEffect(() => {
    if (!isLive()) return;
    const stop = startLiveResultsTail();
    onCleanup(stop);
  });
}
