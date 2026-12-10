import { createMemo, Show } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import {
  OPTIONS_BORDER,
  OPTIONS_LOSS,
  OPTIONS_MUTED,
  OPTIONS_PROFIT,
  OPTIONS_RAISED,
  OPTIONS_SELECT,
  OPTIONS_SURFACE,
  OPTIONS_WARN,
} from "@/ui/palette";
import type { OptionLeg, OptionsWorkspaceStore } from "@/types/optionsWorkspace";
import { buildPayoffModel, legsToExpiries, type LegGreeks } from "./payoffModel";

export interface RiskStripProps {
  store: OptionsWorkspaceStore;
  spot: number;
  /** Decimal annual vol (0.15 = 15 %); null when the feed quotes none. */
  iv?: number | null;
  asOf?: string;
  greeksByLeg?: (leg: OptionLeg) => LegGreeks | null | undefined;
  /**
   * `strip` (default) is the standalone bottom band. `grid` is the same values
   * as a hairline card footer: 2 columns below 640px so labels fit at 390px,
   * 4 columns at/above it; hairline dividers from per-cell borders.
   */
  variant?: "strip" | "grid";
  /**
   * Grid variant only: omit the POP / max profit / max loss cells when a host
   * hero strip already carries them (the PayoffPanel card footer). The strip
   * variant ignores this prop.
   */
  hideHeroStats?: boolean;
  "data-testid"?: string;
}

function grouped(value: number): string {
  return String(Math.round(Math.abs(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function money(value: number): string {
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}₹${grouped(value)}`;
}

function greek(value: number | null | undefined, decimals: number): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}${Math.abs(value).toFixed(decimals)}`;
}

function RiskCell(props: {
  label: string;
  value: string;
  testId: string;
  tone?: string;
  title?: string;
  /** Long values wrap inside the cell instead of being clipped. */
  wrap?: boolean;
  variant?: "strip" | "grid";
  /** Grid only: span the full last row (orphan cell — see spanOrphan below). Accessor so the inline style tracks span flips reactively. */
  span?: () => boolean;
}) {
  if (props.variant === "grid") {
    return (
      <Box
        data-testid={props.testId}
        title={props.title ?? props.value}
        role="group"
        aria-label={`${props.label} ${props.value}`}
        className={`min-w-0 border-b border-r px-3 py-2${props.span?.() ? " col-span-full" : ""}`}
        style={{
          // A spanned orphan paints the raised surface: on the panel surface
          // its left-aligned label reads as a quarter-width cell in pixels.
          "background-color": props.span?.() ? OPTIONS_RAISED : OPTIONS_SURFACE,
          "border-color": OPTIONS_BORDER,
          // Inline span is the guarantee; the col-span-full class alone kept
          // failing to reach pixels (utility generation/serving).
          ...(props.span?.() ? { "grid-column": "1 / -1" } : {}),
        }}
      >
        <Text
          component="span"
          size="xs"
          c={OPTIONS_MUTED}
          tt="uppercase"
          className="block break-words leading-tight text-ui-micro"
        >
          {props.label}
        </Text>
        <Text
          component="span"
          // Breakeven lists several strikes: label size so it wraps in the cell
          // instead of shrinking the other cells to fit it.
          size={props.wrap ? "sm" : "md"}
          fw="semibold"
          className={`block font-mono tabular-nums ${
            props.wrap ? "whitespace-normal break-words leading-tight text-ui-label" : "truncate text-ui-title"
          }`}
          style={{ color: props.tone }}
          data-testid={`${props.testId}-value`}
        >
          {props.value}
        </Text>
      </Box>
    );
  }
  return (
    <Box
      data-testid={props.testId}
      title={props.title ?? props.value}
      role="group"
      aria-label={`${props.label} ${props.value}`}
      className={`min-w-[104px] flex-1 border-l px-2 py-1 sm:min-w-[112px] lg:min-w-0 first:border-l-0 ${
        props.wrap ? "min-w-[140px] lg:min-w-[150px]" : ""
      }`}
      style={{ "border-color": OPTIONS_BORDER }}
    >
      <Text
        component="span"
        size="xs"
        c={OPTIONS_MUTED}
        tt="uppercase"
        className="block truncate"
        style={{ "font-size": `${typeSize("micro")}px` }}
      >
        {props.label}
      </Text>
      <Text
        component="span"
        size="xs"
        fw="semibold"
        className={`block font-mono tabular-nums ${
          props.wrap ? "whitespace-normal break-words leading-tight" : "truncate"
        }`}
        style={{ "font-size": `${typeSize("micro")}px`, color: props.tone }}
        data-testid={`${props.testId}-value`}
      >
        {props.value}
      </Text>
    </Box>
  );
}

/**
 * Bottom risk band of the workspace. All values come from the same adapter as
 * the payoff surface; an absent input omits its cell entirely — a dash cell
 * reads as a broken value, not as missing data. ∞ bounds are values, kept.
 */
export function RiskStrip(props: RiskStripProps) {
  const testId = () => props["data-testid"] ?? "risk-strip";
  const state = () => props.store.state();
  const whatIf = () => state().whatIf;
  const legs = () => state().strategy.legs;
  const spot = () => {
    const override = whatIf().spot;
    return typeof override === "number" && Number.isFinite(override) && override > 0
      ? override
      : props.spot;
  };
  const model = createMemo(() =>
    buildPayoffModel({
      legs: legs(),
      spot: spot(),
      iv: props.iv,
      dteYears: whatIf().dteDays / 365,
      widthPct: whatIf().rangePct / 100,
      rangePct: whatIf().rangePct / 100,
      expiries: legsToExpiries(legs()),
      asOf: props.asOf,
      greeksByLeg: props.greeksByLeg,
    }),
  );

  const pop = createMemo(() => {
    const value = model().probability.pop;
    return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : null;
  });
  const maxProfit = createMemo(() => {
    if (!model().hasLegs) return null;
    const value = model().curve.maxProfit;
    return value == null || !Number.isFinite(value) ? "+∞" : money(value);
  });
  const maxLoss = createMemo(() => {
    if (!model().hasLegs) return null;
    const value = model().curve.maxLoss;
    return value == null || !Number.isFinite(value) ? "−∞" : money(value);
  });
  const breakevens = createMemo(() => {
    if (!model().hasLegs || model().curve.breakevens.length === 0) return null;
    return model().curve.breakevens.map((be) => `₹${grouped(be)}`).join(" · ");
  });
  const greeks = createMemo(() => model().greeks);
  const delta = createMemo(() => greek(greeks().delta, 2));
  const gamma = createMemo(() => greek(greeks().gamma, 4));
  const theta = createMemo(() => greek(greeks().theta, 2));
  const vega = createMemo(() => greek(greeks().vega, 2));
  const isGrid = () => props.variant === "grid";
  const hideHeroStats = () => isGrid() && props.hideHeroStats === true;
  const heroPop = createMemo(() => (hideHeroStats() ? null : pop()));
  const heroMaxProfit = createMemo(() => (hideHeroStats() ? null : maxProfit()));
  const heroMaxLoss = createMemo(() => (hideHeroStats() ? null : maxLoss()));
  // Only rendered cells count: with hero stats hidden, a model whose sole
  // values were POP/max renders nothing here (the host hero strip shows them).
  const renderedStats = createMemo(() => [
    heroPop(),
    heroMaxProfit(),
    heroMaxLoss(),
    breakevens(),
    delta(),
    gamma(),
    theta(),
    vega(),
  ]);
  const hasAnyValue = createMemo(() => renderedStats().some((value) => value != null));
  // Grid orphan rule: a single cell alone on the last row (rendered count
  // % 4 === 1, counted post-hide via renderedStats) spans the full row. The
  // span is applied as inline grid-column (see RiskCell) and the cells remount
  // when the span state flips (keyed Show at the render site) so the inline
  // style object — built once per cell mount — is never stale.
  const spanOrphan = createMemo(() => {
    const count = renderedStats().filter((value) => value != null).length;
    return isGrid() && count > 0 && count % 4 === 1;
  });
  const lastStatIndex = createMemo(() => {
    const stats = renderedStats();
    for (let index = stats.length - 1; index >= 0; index--) {
      if (stats[index] != null) return index;
    }
    return -1;
  });
  const spansFullRow = (index: number) => spanOrphan() && lastStatIndex() === index;

  return (
    <Show when={hasAnyValue()}>
    <Box
      data-testid={testId()}
      role="group"
      aria-label="Strategy risk summary"
      aria-describedby="risk-disclosure"
      tabIndex={0}
      className={`flex min-h-0 min-w-0 flex-col focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary ${
        isGrid() ? "" : "border"
      }`}
      style={{ "border-color": OPTIONS_BORDER, "background-color": OPTIONS_SURFACE }}
    >
      {/* Grid hairlines are per-cell right/bottom borders on a surface track.
          Cells remount when the orphan-span key flips (keyed Show) so each
          cell's inline grid-column style is built with the current span. */}
      <div
        className={
          isGrid() ? "grid grid-cols-2 min-[640px]:grid-cols-4" : "flex min-w-0 flex-wrap items-stretch"
        }
        style={isGrid() ? { "background-color": OPTIONS_SURFACE } : undefined}
        data-testid="risk-cells"
      >
        <Show keyed when={`${spanOrphan()}:${lastStatIndex()}`}>
          {(_key) => (
            <>
        <Show when={heroPop()}>
          {(value) => (
            <RiskCell
              label="POP flat vol"
              value={value()}
              testId="risk-pop"
              span={() => spansFullRow(0)}
              tone={OPTIONS_PROFIT}
              title="Probability of expiry P&L > 0 under a flat-vol lognormal, r=0"
              variant={props.variant}
            />
          )}
        </Show>
        <Show when={heroMaxProfit()}>
          {(value) => (
            <RiskCell
              label="Max profit ₹"
              value={value()}
              testId="risk-max-profit"
              span={() => spansFullRow(1)}
              tone={OPTIONS_PROFIT}
              variant={props.variant}
            />
          )}
        </Show>
        <Show when={heroMaxLoss()}>
          {(value) => (
            <RiskCell
              label="Max loss ₹"
              value={value()}
              testId="risk-max-loss"
              span={() => spansFullRow(2)}
              tone={OPTIONS_LOSS}
              variant={props.variant}
            />
          )}
        </Show>
        <Show when={breakevens()}>
          {(value) => (
            <RiskCell
              label="Breakeven ₹"
              value={value()}
              testId="risk-breakevens"
              span={() => spansFullRow(3)}
              tone={OPTIONS_SELECT}
              wrap
              variant={props.variant}
            />
          )}
        </Show>
        <Show when={delta()}>
          {(value) => <RiskCell label="Δ units" value={value()} testId="risk-delta" span={() => spansFullRow(4)} variant={props.variant} />}
        </Show>
        <Show when={gamma()}>
          {(value) => <RiskCell label="Γ per ₹" value={value()} testId="risk-gamma" span={() => spansFullRow(5)} variant={props.variant} />}
        </Show>
        <Show when={theta()}>
          {(value) => <RiskCell label="θ ₹/day" value={value()} testId="risk-theta" span={() => spansFullRow(6)} variant={props.variant} />}
        </Show>
        <Show when={vega()}>
          {(value) => <RiskCell label="ν ₹/pt" value={value()} testId="risk-vega" span={() => spansFullRow(7)} variant={props.variant} />}
        </Show>
            </>
          )}
        </Show>
      </div>
      <Show when={model().missingEntryPrice}>
        <Text size="xs" c={OPTIONS_WARN} className="px-2 py-1 font-mono" data-testid="risk-entry-warning">
          entry price missing — bounds and breakevens are indicative
        </Text>
      </Show>
      <Text
        id="risk-disclosure"
        size="xs"
        c={OPTIONS_MUTED}
        className={`${isGrid() ? "" : "border-t"} px-2 py-1 font-mono`}
        style={{ "border-color": OPTIONS_BORDER }}
        data-testid="risk-disclosure"
      >
        flat vol · r=0 · expiry payoff · ₹ per qty×multiplier unit
      </Text>
    </Box>
    </Show>
  );
}
