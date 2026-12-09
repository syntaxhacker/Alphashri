import { Match, Show, Switch, createEffect, on, onCleanup, untrack } from "solid-js";
import { Box as UiBox, Text as UiText, typeSize } from "@/ui";
import type { ChainRow } from "@/api/optionsDock";
import type { DockLeg } from "@/state/optionsDock";
import { loadAnalytics, optionsAnalyticsState, refreshAnalytics } from "@/state/optionsAnalytics";
import type { AnalyticsTab } from "./types";
import {
  AnalyticsTabStrip,
  type AnalyticsExpiryOption,
  type AnalyticsStripContext,
} from "./AnalyticsTabStrip";
import { ProbPanel } from "./ProbPanel";
import { SmilePanel } from "./SmilePanel";
import { SurfacePanel } from "./SurfacePanel";
import { TermPanel } from "./TermPanel";

export type AnalyticsContentTab = Exclude<AnalyticsTab, "payoff">;

function LoadingSkeleton() {
  return (
    <UiBox
      className="flex min-h-0 flex-1 flex-col items-stretch justify-center gap-2 px-2"
      data-testid="analytics-loading"
    >
      <UiBox
        aria-hidden="true"
        className="h-2 w-2/3"
        style={{ "border-radius": "2px", "background-color": "var(--color-fin-surface-alt)" }}
      />
      <UiBox
        aria-hidden="true"
        className="h-2 w-1/2"
        style={{ "border-radius": "2px", "background-color": "var(--color-fin-surface-alt)" }}
      />
      <UiText size="xs" c="dimmed" className="font-mono uppercase" style={{ "font-size": `${typeSize("micro")}px` }}>
        Loading analytics
      </UiText>
    </UiBox>
  );
}

/**
 * The lazy analytics body. Mounted only on a non-payoff tab, so opening or
 * polling the dock never fetches: the first activation fetches once per
 * (symbol, legs) request and the store's LRU serves every later open.
 *
 * SMILE and PROB are chain-only and paint while the request is still in flight;
 * TERM and SURFACE need the analytics payload. After a failed load the retained
 * frame is never handed to a panel or the strip: chain-only tabs keep their
 * chain-derived view under an explicit staleness caption instead. The strip owns
 * the shared shell (context, verdicts, expiry picker and help) for every tab.
 */
export function AnalyticsPanel(props: {
  tab: AnalyticsContentTab;
  symbol: string;
  rows: ChainRow[];
  spot: number;
  atmIv: number | null;
  legs: DockLeg[];
  selectedExpiry: string | null;
  dteYears: number;
  onHeadline?: (headline: string) => void;
  onTabChange?: (tab: AnalyticsTab) => void;
  headline?: string;
  onRefresh?: () => void;
  refreshing?: boolean;
  context?: AnalyticsStripContext;
  maxPain?: number | null;
  expiryOptions?: AnalyticsExpiryOption[];
  onSelectExpiry?: (date: string) => void;
  /** Opens the in-dock pillars view; forwarded to the strip. */
  onOpenPillars?: () => void;
  /** Host-owned help popover state, so a strip swap cannot silently close it. */
  helpOpen?: boolean;
  onHelpOpenChange?: (open: boolean) => void;
}) {
  // Leg edits renegotiate the zero-request budget: a new basket is a new
  // analytics key, but a ~300 ms debounce stops per-keystroke cold builds.
  // The previous frame stays painted while the new flight resolves (the
  // store keeps it under its refreshing affordance); a superseded flight is
  // aborted by the store, so a late payload can never paint the old basket.
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const symbol = props.symbol;
    const selectedExpiry = props.selectedExpiry;
    // Reading every leg field tracks basket edits (incl. premium ticks);
    // the store dedupes identical baskets back to a zero-request cache hit.
    const legs = props.legs.map((leg) => ({ ...leg }));
    // Basket-definition guard (the single guard, at this load layer): the
    // backend prices POP per expiry over that expiry's dated subset, while
    // the chart/scenarios/local snapshot price every leg. Sending a basket
    // whose dated legs belong to another expiry would paint a subset POP
    // over the all-legs curve. Send legs only when every dated leg is the
    // selected expiry (undated legs ride every backend subset, matching
    // the all-legs chart); otherwise load leg-free under the plain symbol
    // key so ProbPanel keeps its labelled local fallback.
    const sendable = legs.every((leg) => !leg.expiry || leg.expiry === selectedExpiry);
    untrack(() => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(
        () => void loadAnalytics(symbol, sendable ? legs : undefined),
        300,
      );
    });
  });
  onCleanup(() => {
    if (debounceTimer) clearTimeout(debounceTimer);
  });

  createEffect(
    on(
      () => optionsAnalyticsState.data,
      (data) => {
        if (data) props.onHeadline?.(`${data.symbol} · ${data.expiries.length} expiries`);
      },
    ),
  );

  const data = () => optionsAnalyticsState.data;
  const ready = () => optionsAnalyticsState.status === "ready" && data() != null;
  // A failed refresh keeps the last frame in the store; consumers here only get
  // it while it is actually ready, never as a live analytics read.
  const liveData = () => (ready() ? data() : null);

  return (
    <UiBox className="flex min-h-0 flex-1 flex-col" data-testid="analytics-panel">
      <AnalyticsTabStrip
        value={props.tab}
        onChange={(tab) => props.onTabChange?.(tab)}
        headline={props.headline}
        onRefresh={props.onRefresh}
        refreshing={props.refreshing}
        context={props.context}
        data={liveData()}
        maxPain={props.maxPain}
        expiryOptions={props.expiryOptions}
        selectedExpiry={props.selectedExpiry}
        onSelectExpiry={props.onSelectExpiry}
        symbol={props.symbol}
        onOpenPillars={props.onOpenPillars}
        helpOpen={props.helpOpen}
        onHelpOpenChange={props.onHelpOpenChange}
      />
      <Show when={optionsAnalyticsState.status === "error"}>
        <UiBox
          className="flex h-[26px] shrink-0 items-center gap-2 border-l-[3px] bg-fin-surface-alt px-2"
          style={{ "border-left-color": "var(--color-fin-negative)" }}
          data-testid="analytics-error"
        >
          <UiText
            size="xs"
            className="min-w-0 flex-1 truncate font-mono"
            style={{ "font-size": `${typeSize("micro")}px`, color: "var(--color-fin-negative)" }}
          >
            {optionsAnalyticsState.error?.message ?? "Could not load the options analytics"}
          </UiText>
          <UiBox
            component="button"
            type="button"
            aria-label="Retry analytics"
            data-testid="analytics-retry"
            onClick={() => void refreshAnalytics()}
            className="inline-flex h-[20px] shrink-0 cursor-pointer items-center border-0 bg-transparent p-0 font-mono text-ui-micro font-semibold hover:underline"
            style={{ color: "var(--color-fin-negative)" }}
          >
            Retry
          </UiBox>
        </UiBox>
      </Show>

      <Show
        when={
          optionsAnalyticsState.status === "error" &&
          (props.tab === "smile" || props.tab === "prob")
        }
      >
        <UiBox
          className="flex h-[18px] shrink-0 items-center border-b border-fin-border px-2"
          data-testid="analytics-stale-caption"
        >
          <UiText
            size="xs"
            c="dimmed"
            className="truncate font-mono uppercase"
            style={{ "font-size": `${typeSize("micro")}px` }}
          >
            Showing chain data — analytics unavailable
          </UiText>
        </UiBox>
      </Show>

      {/* Not-ready wins over the analytics-only tabs; chain-only tabs are the exception below. */}
      <Switch>
        <Match when={!ready() && props.tab !== "smile" && props.tab !== "prob"}>
          <LoadingSkeleton />
        </Match>
        <Match when={props.tab === "smile"}>
          <SmilePanel
            rows={props.rows}
            spot={props.spot}
            atmIv={props.atmIv}
            legs={props.legs}
            bf25={liveData()?.expiries.find((expiry) => expiry.date === props.selectedExpiry)?.bf25 ?? null}
            rr25={liveData()?.expiries.find((expiry) => expiry.date === props.selectedExpiry)?.rr25 ?? null}
            data={liveData()}
          />
        </Match>
        <Match when={props.tab === "prob"}>
          <ProbPanel
            legs={props.legs}
            spot={props.spot}
            iv={props.atmIv}
            dteYears={props.dteYears}
            expiry={props.selectedExpiry}
            data={liveData()}
          />
        </Match>
        <Match when={props.tab === "term"}>
          <TermPanel data={liveData()!} selectedExpiry={props.selectedExpiry} />
        </Match>
        <Match when={props.tab === "surface"}>
          <SurfacePanel data={liveData()!} selectedExpiry={props.selectedExpiry} />
        </Match>
      </Switch>
    </UiBox>
  );
}
