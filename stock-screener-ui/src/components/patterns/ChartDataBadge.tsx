import { Show } from "solid-js";
import { Badge } from "@/ui";
import { typeSize } from "@/ui/typography";
import { IconAlertTriangle, IconChartBar, IconRefresh } from "@/ui/icons";

export type ChartDataState = "unavailable" | "error";

export interface ChartDataBadgeProps {
  /**
   * `unavailable` is the routine empty payload (the hit simply carries no
   * candles); only `error` is a real chart request failure and may be styled
   * as one.
   */
  state?: ChartDataState;
  symbol: string;
  /** Cause shown as the native tooltip; defaults per state. */
  reason?: string | null;
  /** Retry affordance. Rendered only for `error`, never for a routine miss. */
  onRetry?: () => void;
  "data-testid"?: string;
}

const DEFAULT_REASON: Record<ChartDataState, string> = {
  unavailable: "No candle data in this result. Pattern levels and trendlines are still shown.",
  error: "The chart request failed. Pattern levels are still shown.",
};

/** The 12px type floor: icons never drop below the micro step. */
const MICRO_ICON = typeSize("micro");

/**
 * The one chart-availability marker used by the Patterns card, list, matrix
 * and phone rows. A missing candle payload is routine, so it stays neutral;
 * error tone and retry exist only when the caller knows the fetch failed.
 */
export function ChartDataBadge(props: ChartDataBadgeProps) {
  const state = () => props.state ?? "unavailable";
  const isError = () => state() === "error";
  const label = () => (isError() ? "Chart error" : "No candles");
  const reason = () => props.reason ?? DEFAULT_REASON[state()];
  const description = () => `${label()} for ${props.symbol}: ${reason()}`;

  return (
    <span class="inline-flex min-w-0 items-center gap-1">
      <Badge
        color={isError() ? "error" : "default"}
        size="xs"
        variant="light"
        data-testid={props["data-testid"]}
        title={description()}
        leftSection={isError() ? <IconAlertTriangle size={MICRO_ICON} /> : <IconChartBar size={MICRO_ICON} />}
        style={{ border: "0", "text-transform": "none", "letter-spacing": "normal" }}
        className="min-w-0"
      >
        <span class="truncate">{label()}</span>
      </Badge>
      <Show when={isError() && props.onRetry}>
        <button
          type="button"
          aria-label={`Retry chart for ${props.symbol}`}
          title={`Retry chart for ${props.symbol}`}
          data-testid={props["data-testid"] ? `${props["data-testid"]}-retry` : undefined}
          onClick={(event) => {
            // The marker sits inside clickable rows/cards; retry must not also
            // select the row behind it.
            event.stopPropagation();
            props.onRetry?.();
          }}
          class="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded border border-fin-border bg-transparent p-0 text-fin-text-muted hover:text-fin-text"
        >
          <IconRefresh size={MICRO_ICON} />
        </button>
      </Show>
    </span>
  );
}
