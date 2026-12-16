import { onCleanup } from "solid-js";
import { usePolling } from "@/hooks/usePolling";
import { addNotification } from "@/state/store/notificationsSlice";
import { fetchWithAuth } from "@/state/auth";
import { API_BASE } from "@/api/config";
import { friendlyTokenMessage, isTokenError } from "@/pages/orderflow/brokerHealth";

const ORDERFLOW_STATUS_URL = `${API_BASE}/api/orderflow/status`;
const POLL_MS = 60_000;

/**
 * Global order-flow feed health.
 *
 * Polls `/api/orderflow/status` every 60s while mounted so a socket/feed
 * failure is surfaced even when the user is not on `/orderflow`.
 *
 * - Notifies once per distinct `last_error`; the dedupe marker is cleared
 *   when the feed stops or the error clears, so a later distinct failure
 *   notifies again.
 * - Token/auth errors surface a friendly reconnect hint; everything else is
 *   `Order Flow feed failed: <last_error>`.
 * - A failed poll is silent: no toast, no unhandled rejection. In-flight
 *   requests are aborted on unmount and on the next poll.
 */
export function useOrderFlowFeedHealth(): void {
  const seenError: { current: string | null } = { current: null };
  let controller: AbortController | null = null;

  const poll = async () => {
    const next = new AbortController();
    const previous = controller;
    controller = next;
    previous?.abort();

    let response: Response;
    try {
      response = await fetchWithAuth(ORDERFLOW_STATUS_URL, { signal: next.signal });
    } catch {
      // A failed (or aborted) poll is silent.
      return;
    }

    let status: { running?: boolean | null; last_error?: string | null };
    try {
      status = (await response.json()) as {
        running?: boolean | null;
        last_error?: string | null;
      };
    } catch {
      return;
    }

    if (!status.running || !status.last_error) {
      // Stopped or healthy: forget the seen error so a future failure
      // notifies again.
      seenError.current = null;
      return;
    }

    if (seenError.current === status.last_error) return;

    const message = isTokenError(status.last_error)
      ? friendlyTokenMessage("fyers")
      : `Order Flow feed failed: ${status.last_error}`;
    addNotification({ type: "error", message, duration: 15000 });
    seenError.current = status.last_error;
  };

  usePolling(poll, POLL_MS, { immediate: true, pauseWhenHidden: true });

  onCleanup(() => {
    controller?.abort();
    controller = null;
    seenError.current = null;
  });
}
