import { createMemo, Show } from "solid-js";
import { Box, Flex, Text, typeSize } from "@/ui";
import {
  OPTIONS_BORDER,
  OPTIONS_LOSS,
  OPTIONS_MUTED,
  OPTIONS_PROFIT,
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
  "data-testid"?: string;
}

function grouped(value: number): string {
  return String(Math.round(Math.abs(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function money(value: number): string {
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}₹${grouped(value)}`;
}

function greek(value: number | null | undefined, decimals: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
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
}) {
  return (
    <Box
      data-testid={props.testId}
      title={props.title}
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
 * the payoff surface; an absent input renders "—", never a fake zero.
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
    return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "—";
  });
  const maxProfit = createMemo(() => {
    if (!model().hasLegs) return "—";
    const value = model().curve.maxProfit;
    return value == null || !Number.isFinite(value) ? "+∞" : money(value);
  });
  const maxLoss = createMemo(() => {
    if (!model().hasLegs) return "—";
    const value = model().curve.maxLoss;
    return value == null || !Number.isFinite(value) ? "−∞" : money(value);
  });
  const breakevens = createMemo(() => {
    if (!model().hasLegs || model().curve.breakevens.length === 0) return "—";
    return model().curve.breakevens.map((be) => `₹${grouped(be)}`).join(" · ");
  });
  const greeks = createMemo(() => model().greeks);

  return (
    <Box
      data-testid={testId()}
      role="group"
      aria-label="Strategy risk summary"
      aria-describedby="risk-disclosure"
      tabIndex={0}
      className="flex min-h-0 min-w-0 flex-col border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
      style={{ "border-color": OPTIONS_BORDER, "background-color": OPTIONS_SURFACE }}
    >
      <Flex className="min-w-0 flex-wrap items-stretch" data-testid="risk-cells">
        <RiskCell
          label="POP flat vol"
          value={pop()}
          testId="risk-pop"
          tone={pop() === "—" ? OPTIONS_MUTED : OPTIONS_PROFIT}
          title="Probability of expiry P&L > 0 under a flat-vol lognormal, r=0"
        />
        <RiskCell
          label="Max profit ₹"
          value={maxProfit()}
          testId="risk-max-profit"
          tone={maxProfit() === "—" ? OPTIONS_MUTED : OPTIONS_PROFIT}
        />
        <RiskCell
          label="Max loss ₹"
          value={maxLoss()}
          testId="risk-max-loss"
          tone={maxLoss() === "—" ? OPTIONS_MUTED : OPTIONS_LOSS}
        />
        <RiskCell
          label="Breakeven ₹"
          value={breakevens()}
          testId="risk-breakevens"
          tone={breakevens() === "—" ? OPTIONS_MUTED : OPTIONS_SELECT}
          wrap
        />
        <RiskCell label="Δ units" value={greek(greeks().delta, 2)} testId="risk-delta" />
        <RiskCell label="Γ per ₹" value={greek(greeks().gamma, 4)} testId="risk-gamma" />
        <RiskCell label="θ ₹/day" value={greek(greeks().theta, 2)} testId="risk-theta" />
        <RiskCell label="ν ₹/pt" value={greek(greeks().vega, 2)} testId="risk-vega" />
      </Flex>
      <Show when={model().missingEntryPrice}>
        <Text size="xs" c={OPTIONS_WARN} className="px-2 py-1 font-mono" data-testid="risk-entry-warning">
          entry price missing — bounds and breakevens are indicative
        </Text>
      </Show>
      <Text
        id="risk-disclosure"
        size="xs"
        c={OPTIONS_MUTED}
        className="border-t px-2 py-1 font-mono"
        style={{ "border-color": OPTIONS_BORDER }}
        data-testid="risk-disclosure"
      >
        flat vol · r=0 · expiry payoff · ₹ per qty×multiplier unit
      </Text>
    </Box>
  );
}
