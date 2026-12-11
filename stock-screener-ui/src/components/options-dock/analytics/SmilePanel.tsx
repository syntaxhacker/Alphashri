import { createMemo, Show } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import type { ChainRow } from "@/api/optionsDock";
import type { AnalyticsIvPoint, OptionsAnalytics } from "@/api/optionsAnalytics";
import type { DockLeg } from "@/state/optionsDock";
import { maxPain } from "@/utils/optionsMath";
import {
  ivSignature,
  smilePoints,
  type OptionSide,
} from "@/utils/optionsAnalyticsMath";
import { AnalyticsChartCore } from "./AnalyticsChartCore";
import { AnalyticsFooter } from "./AnalyticsFooter";
import { useChartInk } from "./chartInk";
import {
  atmStrikeOf,
  buildSmileOption,
  findWing,
  formatVp,
  wingAnnotation,
  wingVerdict,
} from "./smileChart";
import type { AnalyticsMetricVM, AnalyticsTone } from "./types";

function ivPoints(rows: readonly ChainRow[], side: OptionSide): AnalyticsIvPoint[] {
  return rows.map((row) => {
    const leg = side === "CE" ? row.ce : row.pe;
    return {
      strike: row.strike,
      moneyness: null,
      iv: leg.iv,
      delta: leg.delta,
      oi: leg.oi,
      ltp: leg.ltp,
    };
  });
}

const INK_STYLE = {
  "font-size": `${typeSize("micro")}px`,
  color: "var(--color-fin-text-muted)",
} as const;

/**
 * IV smile from the *current* chain frame. No analytics request for the
 * points: OTM quotes come from the rows on screen, while the 25Δ RR,
 * butterfly and max pain are backend values (RR is delta-interpolated
 * server-side; a frontend nearest-leg estimate would disagree with it).
 */
export function SmilePanel(props: {
  rows: ChainRow[];
  spot: number;
  atmIv: number | null;
  legs: DockLeg[];
  /** Selected-expiry backend 25Δ risk reversal (`metrics.rr25`). */
  rr25?: number | null;
  /** Front-expiry 25Δ butterfly, when the analytics frame has arrived. */
  bf25?: number | null;
  /** Backend analytics payload — `levels.maxPain` is authoritative when present. */
  data?: OptionsAnalytics | null;
  /** Optional expiry caption, e.g. `23 NOV · 6d`. */
  expiryLabel?: string;
}) {
  const ink = useChartInk();
  const ceRows = createMemo(() => ivPoints(props.rows, "CE"));
  const peRows = createMemo(() => ivPoints(props.rows, "PE"));
  const ce = createMemo(() => smilePoints(ceRows(), props.spot, "CE"));
  const pe = createMemo(() => smilePoints(peRows(), props.spot, "PE"));
  const all = createMemo(() => [...ceRows(), ...peRows()]);
  // Backend single source: an explicit prop (selected expiry, like bf25) wins;
  // hosts that pass only the payload fall back to the front expiry's rr25.
  const rr = createMemo(() =>
    props.rr25 !== undefined ? props.rr25 : (props.data?.expiries?.[0]?.rr25 ?? null),
  );
  // ATM guide derives from the raw chain rows (ATM strike included), not the
  // OTM-only smile points — backend otm_points excludes ATM from the series.
  const atmStrike = createMemo(() => atmStrikeOf(all(), props.spot));
  const callWing = createMemo(() => findWing(ce(), "CE"));
  const putWing = createMemo(() => findWing(pe(), "PE"));
  const annotation = createMemo(() => wingAnnotation(callWing(), putWing(), rr()));
  // A present backend frame is authoritative: a null maxPain means no strike
  // qualified (zero/empty OI) and must stay a dash, never a recomputed fake.
  // The pure calc is only the legacy fallback for frames without backend levels.
  const pain = createMemo(() => {
    if (props.data) {
      const strike = props.data.levels?.maxPain;
      return strike != null && Number.isFinite(strike) ? strike : null;
    }
    return maxPain(props.rows.map((row) => ({ strike: row.strike, ceOi: row.ce.oi, peOi: row.pe.oi })));
  });
  const legStrikes = createMemo(() =>
    [...new Set(props.legs.map((leg) => leg.strike))].sort((a, b) => a - b),
  );
  const empty = createMemo(() => ce().length === 0 && pe().length === 0);
  const rrHint = createMemo(() => wingVerdict(rr()));

  const option = createMemo(() =>
    buildSmileOption({
      ce: ce(),
      pe: pe(),
      spot: props.spot,
      legStrikes: legStrikes(),
      pain: pain(),
      callWing: callWing(),
      putWing: putWing(),
      ink: ink(),
      atmStrike: atmStrike(),
    }),
  );

  const optionKey = createMemo(
    () =>
      `${ivSignature(all(), props.spot)}|${rr()}|${props.bf25 ?? "x"}|${pain() ?? "x"}|${legStrikes().join(",")}` +
      `|atm${atmStrike() ?? "x"}|c${callWing()?.strike ?? "x"}|p${putWing()?.strike ?? "x"}`,
  );

  /** Group a rupee strike for the footer; the axis keeps its compact form. */
  const groupStrike = (strike: number): string =>
    Number.isInteger(strike)
      ? strike.toLocaleString("en-IN")
      : strike.toLocaleString("en-IN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  // Canonical backend ATM IV (normalized chain `atmIv`, CE+PE average capped
  // at 100) only — never the nearest leg's IV, which is a different definition.
  const canonicalAtmIv = (): number | null =>
    props.atmIv != null && Number.isFinite(props.atmIv) && props.atmIv > 0 && props.atmIv <= 100
      ? props.atmIv
      : null;
  // Absent stats omit their segment (null/undefined/NaN alike): on an
  // all-null chain the strip empties out and AnalyticsFooter drops it,
  // instead of rendering a row of "—" cells. The canonical ATM IV guard
  // above decides availability, so out-of-band values omit the same way.
  const metrics = (): AnalyticsMetricVM[] => {
    const atmIv = canonicalAtmIv();
    const rrValue = rr();
    const painValue = pain();
    return [
      ...(atmIv != null
        ? [{ label: "ATM IV", value: `${atmIv.toFixed(1)}%`, testId: "smile-metric-atm" }]
        : []),
      ...(rrValue != null && Number.isFinite(rrValue)
        ? [
            {
              label: rrHint() ? `25Δ RR · ${rrHint()}` : "25Δ RR",
              value: formatVp(rrValue),
              testId: "smile-metric-rr",
              tone: (rrValue > 0 ? "positive" : "negative") as AnalyticsTone,
            },
          ]
        : []),
      ...(props.bf25 != null && Number.isFinite(props.bf25)
        ? [
            {
              label: "WINGS VS ATM",
              value: formatVp(props.bf25),
              testId: "smile-metric-wings",
            },
          ]
        : []),
      ...(painValue != null
        ? [
            {
              label: "MAX PAIN",
              value: `₹${groupStrike(painValue)}`,
              testId: "smile-metric-max-pain",
            },
          ]
        : []),
    ];
  };

  return (
    <Box className="flex h-full min-h-0 flex-1 flex-col" data-testid="analytics-smile">
      <Box
        className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-1.5 py-0.5"
        data-testid="smile-caption-row"
      >
        <Text
          size="xs"
          className="shrink-0 font-mono uppercase"
          style={{ ...INK_STYLE, "letter-spacing": "0.06em" }}
          data-testid="smile-caption"
        >
          IV by strike{props.expiryLabel ? ` · ${props.expiryLabel}` : ""}
        </Text>
        <Box
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
          data-testid="smile-legend"
        >
          <Text size="xs" className="shrink-0 font-mono" style={INK_STYLE}>
            <span style={{ color: palette.INFO }}>●</span> Calls
          </Text>
          <Text size="xs" className="shrink-0 font-mono" style={INK_STYLE}>
            <span style={{ color: palette.WARNING }}>●</span> Puts
          </Text>
          <Text size="xs" className="shrink-0 font-mono" style={INK_STYLE}>
            <span style={{ color: palette.PRIMARY }}>▲</span> Spot
          </Text>
          <Text size="xs" className="shrink-0 font-mono" style={INK_STYLE}>
            <span style={{ color: palette.WARNING }}>╎</span> Max pain
          </Text>
          <Text
            size="xs"
            className="min-w-0 truncate font-mono tabular-nums"
            style={INK_STYLE}
            data-testid="smile-sample"
          >
            n={ce().length + pe().length} OTM IV quotes · chain snapshot
          </Text>
        </Box>
      </Box>
      <Box className="flex min-h-[160px] min-w-0 flex-1 flex-col" data-testid="smile-chart-slot">
        <AnalyticsChartCore
          option={option()}
          optionKey={optionKey()}
          empty={empty()}
          emptyText="No IV quotes — No valid IV quotes for this expiry — try another expiry"
          ariaLabel="IV smile: call and put implied volatility in percent by strike, with 25-delta wing markers, spot, ATM and max-pain levels"
          testId="smile-chart"
        />
      </Box>
      <Show when={!empty()}>
        <Box
          className="flex min-h-[16px] shrink-0 flex-wrap items-center px-1.5 py-0.5"
          data-testid="smile-wings"
        >
          <Text size="xs" className="break-words font-mono tabular-nums" style={INK_STYLE}>
            {annotation()}
          </Text>
        </Box>
      </Show>
      <AnalyticsFooter metrics={metrics()} testId="smile-footer" />
    </Box>
  );
}
