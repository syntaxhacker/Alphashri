import type { JSX } from "solid-js";
import { showToast } from "solid-notifications";
import type { ScreenerData } from "../types";
import { recordSurge, type RecordSurgeResult } from "../api/notifications";
import { isMarketOpenNow } from "../state/holidays";
import { useSymbolDock } from "../components/common/symbolDockContext";

const SURGE_COOLDOWN_MS = 5 * 60 * 1000;
/** Last accepted/duplicate toast per `symbol:direction` — mirrors the backend 5m dedupe key. */
const notifiedSurges = new Map<string, number>();

/** An entry older than the cooldown can never suppress a toast again. */
function pruneNotifiedSurges(now: number): void {
  for (const [key, at] of notifiedSurges) {
    if (now - at >= SURGE_COOLDOWN_MS) notifiedSurges.delete(key);
  }
}

/** Test-only introspection (optionsDock `__frames` precedent). */
export function __notifiedSurgeCount(): number {
  return notifiedSurges.size;
}

/** Temporarily silenced screener feeds. Remove an id to re-enable its toasts. */
const MUTED_SCREENERS = new Set<string>(["52w_high"]);

type SurgeConfig = { field: string; label: string; threshold: number };

const SURGE_CONFIG: Record<string, SurgeConfig> = {
  intraday_5m: { field: "move_5m", label: "5-Min Move", threshold: 3 },
  intraday_10m: { field: "move_10m", label: "10-Min Move", threshold: 3 },
  intraday_15m: { field: "move_15m", label: "15-Min Move", threshold: 3 },
};

const DEFAULT_CONFIG: SurgeConfig = {
  field: "day_change",
  label: "Day Change",
  threshold: 5,
};

/**
 * A toast is a real control, not a decorated div: it is tabbable, named by its
 * visible text, and activates on mouse, Enter and Space through the same dock
 * contract the rest of the app uses. No document-level click delegation and
 * no `window.location` reload — the dock handles desktop/narrow routing.
 */
function SurgeToastAction(props: { symbol: string; children: JSX.Element }) {
  const dock = useSymbolDock();
  const activate = () => dock.open(props.symbol);
  return (
    <button
      type="button"
      data-surge-symbol={props.symbol}
      onClick={activate}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate();
        }
      }}
      className="cursor-pointer border-0 bg-transparent p-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fin-primary)]"
    >
      {props.children}
    </button>
  );
}

function isSurge(value: number | undefined, threshold: number): boolean {
  return value != null && Math.abs(value) >= threshold;
}

function surgeErrorStatus(error: unknown): number | null {
  if (error != null && typeof error === "object" && "status" in error) {
    const status = (error as { status: unknown }).status;
    return typeof status === "number" ? status : null;
  }
  return null;
}

export async function checkPriceSurges(
  data: ScreenerData,
  screenerId: string,
  screenLabel: string,
): Promise<void> {
  // Canonical IST window + holiday calendar. It excludes the 15:30 close
  // minute (minutes < 15:30) where the backend session check is inclusive
  // at close — a <=1min edge difference accepted in favour of the single
  // source; the POST below remains the backend authority on any race.
  if (!isMarketOpenNow()) return;
  if (MUTED_SCREENERS.has(screenerId)) return;
  pruneNotifiedSurges(Date.now());
  const config = SURGE_CONFIG[screenerId] ?? DEFAULT_CONFIG;
  const { field, label: moveLabel, threshold } = config;

  const allStocks = [
    ...(data.approaching || []),
    ...(data.touched || []),
  ];

  for (const stock of allStocks) {
    const moveValue = stock[field];
    if (!isSurge(moveValue, threshold)) continue;

    const direction = moveValue > 0 ? "up" : "down";
    const cooldownKey = `${stock.symbol}:${direction}`;
    const lastNotified = notifiedSurges.get(cooldownKey);
    if (lastNotified != null && Date.now() - lastNotified < SURGE_COOLDOWN_MS) continue;

    // Record FIRST: a toast must never claim a surge the backend rejected
    // (e.g. 400 market-closed/invalid), and a rejection must not burn the
    // cooldown — the next poll may retry.
    let result: RecordSurgeResult | undefined;
    try {
      result = await recordSurge({
        symbol: stock.symbol,
        move_pct: moveValue,
        direction,
        price: stock.upstox_price,
        screener_id: screenerId,
        screen_label: screenLabel,
      });
    } catch (error) {
      console.warn(
        `[surgeNotifications] recordSurge rejected for ${cooldownKey} (status ${surgeErrorStatus(error) ?? "unknown"}); toast skipped, retry on next poll`,
        error,
      );
      continue;
    }

    // duplicate:true means the backend already recorded this surge within
    // its 5m window, so the toast is still truthful.
    if (result?.accepted !== true && result?.duplicate !== true) {
      console.warn(
        `[surgeNotifications] recordSurge not accepted for ${cooldownKey} (accepted=${String(result?.accepted)}, duplicate=${String(result?.duplicate)}); toast skipped, retry on next poll`,
      );
      continue;
    }

    // Cooldown is set BEFORE the toast and stays burned on toast failure:
    // the backend already accepted/duplicate-recorded this surge, so a
    // re-toast on the next poll would be a duplicate toast for one surge.
    notifiedSurges.set(cooldownKey, Date.now());

    // A toast-render failure must not abort the rest of this poll nor reject
    // the (fire-and-forget) caller promise — warn and move to the next stock.
    try {
      const signed = moveValue > 0
        ? `+${moveValue.toFixed(1)}%`
        : `${moveValue.toFixed(1)}%`;
      const dir = moveValue > 0 ? "\u{1F680}" : "\u{1F4C9}";
      const priceStr = stock.upstox_price != null ? ` | \u20B9${stock.upstox_price}` : "";

      showToast(
        <SurgeToastAction symbol={stock.symbol}>
          <div>{`${dir} ${stock.symbol} ${signed}`}</div>
          <div>{`${screenLabel} | ${moveLabel}${priceStr}`}</div>
        </SurgeToastAction>,
        {
          type: moveValue > 0 ? "success" : "error",
          duration: 8000,
        },
      );
    } catch (error) {
      console.warn(
        `[surgeNotifications] toast failed for ${cooldownKey}; surge already recorded, cooldown kept, continuing with next stock`,
        error,
      );
      continue;
    }
  }
}

export function clearSurgeCache(): void {
  notifiedSurges.clear();
}
