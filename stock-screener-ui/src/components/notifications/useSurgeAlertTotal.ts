import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { fetchSurges } from "../../api/notifications";
import { unreadSurgeCount } from "../../state/store/notificationsSlice";
import { resolveTodayCount } from "./surgeAlertCount";

/**
 * Unread surge alerts for the current IST session. `refreshKey` may be a value
 * or an accessor — the refetch re-arms whenever it changes. The all-time row
 * count is never used here: it grows without bound and made the bell announce
 * thousands of "surge alerts".
 */
export function useSurgeAlertTotal(refreshKey: number | (() => number) = 0): () => number {
  const [todayCount, setTodayCount] = createSignal(0);

  createEffect(() => {
    const key = typeof refreshKey === "function" ? refreshKey() : refreshKey;
    void key;
    let active = true;
    fetchSurges(1, 0)
      .then((data) => {
        if (active) setTodayCount(resolveTodayCount(data));
      })
      .catch(() => {
        if (active) setTodayCount(0);
      });
    onCleanup(() => {
      active = false;
    });
  });

  return createMemo(() => unreadSurgeCount(todayCount()));
}
