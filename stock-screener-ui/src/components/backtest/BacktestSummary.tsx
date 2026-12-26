import { For, Show, createSignal, createUniqueId } from "solid-js";
import { Text, Stack } from "@/ui";
import { FOCUS_RING_INSET } from "@/ui/selection";
import { IconChevronDown, IconChevronRight } from "@/components/common/Icons";
import * as palette from "@/ui/palette";
import type { BacktestTotals, BuyHoldBenchmark, SkippedStock } from "../../types/backtest";
import type { PortfolioDetailCarrier, PortfolioEquityPoint, PortfolioSymbolContribution } from "../../api/backtest";
import { formatCurrencyCompact, formatPnl as formatPnlShared, getPnLTextColor } from "../../utils/ui-helpers";

type TotalsWithPortfolio = BacktestTotals & { portfolio_detail?: PortfolioDetailCarrier | null };

interface BacktestSummaryProps {
  totals: BacktestTotals | null;
  /** Explicit skipped list; falls back to the normaliser-attached `totals.skipped_stocks`. */
  skippedStocks?: SkippedStock[];
  /** Additive benchmark; falls back to `totals.buy_hold` carried by the FE normaliser. */
  buyHold?: BuyHoldBenchmark | null;
  /** Portfolio-alpha detail; falls back to `totals.portfolio_detail`. */
  portfolioDetail?: PortfolioDetailCarrier | null;
}

/**
 * A missing/non-finite metric is missing, not zero: the `?? 0` fallbacks made
 * an omitted net P&L, cost or trade count render as a real zero.
 */
export function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function resolveTotals(totals: BacktestTotals | null): {
  netPnl: number | null;
  totalCosts: number | null;
  winRate: number | null;
  trades: number | null;
  pf?: number | null;
  expectancy?: number | null;
  maxDrawdown?: BacktestTotals["max_drawdown"];
  sharpeRatio?: number | null;
  grossPnl: number | null;
  grossProfit?: number;
  grossLoss?: number;
  avgWin?: number | null;
  avgLoss?: number | null;
  wins?: number;
  losses?: number;
  breakeven?: number;
  netPnlPct?: number | null;
} | null {
  if (!totals) return null;
  return {
    netPnl: finiteNumber(totals.net_pnl),
    totalCosts: finiteNumber(totals.total_costs),
    winRate: finiteNumber(totals.win_rate),
    trades: finiteNumber(totals.trades),
    // Null-preserving fallback: pf null (∞) must not fall through to the alias.
    pf: totals.pf !== undefined ? totals.pf : totals.profit_factor,
    expectancy: totals.expectancy ?? null,
    maxDrawdown: totals.max_drawdown ?? null,
    sharpeRatio: totals.sharpe_ratio ?? null,
    grossPnl: finiteNumber(totals.gross_pnl),
    grossProfit: totals.gross_profit,
    grossLoss: totals.gross_loss,
    avgWin: totals.avg_win ?? null,
    avgLoss: totals.avg_loss ?? null,
    wins: totals.wins,
    losses: totals.losses,
    breakeven: totals.breakeven,
    netPnlPct: totals.net_pnl_pct ?? null,
  };
}

/** Backend pf: `null` is infinite (no losing trades); `undefined` means not sent. */
export function formatPf(pf: number | null | undefined): string {
  if (pf === null) return "∞";
  if (pf === undefined || !Number.isFinite(pf)) return "—";
  return pf.toFixed(1);
}

/**
 * Signed compact P&L for display. A value that rounds to ₹0.0K at one decimal
 * loses its sign: "₹-0.0K" reads as a real loss and "+₹0.0K" as a real gain.
 * A non-finite value (NaN/Infinity from a bad payload) is a missing metric,
 * never "₹NaNK". Mirrors formatPercentage: a nonzero magnitude below display
 * precision shows a bound ("<₹0.1K") with the sign dropped rather than a fake
 * zero.
 */
export function formatPnlDisplay(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "₹0.0K";
  if (Math.abs(value) / 1000 < 0.05) return "<₹0.1K";
  return formatPnlShared(value);
}

export function formatCosts(totalCosts: number | null | undefined): string {
  if (totalCosts == null || !Number.isFinite(totalCosts)) return "—";
  if (totalCosts !== 0 && Math.abs(totalCosts) / 1000 < 0.05) return "<₹0.1K";
  return `₹${(totalCosts / 1000).toFixed(1)}K`;
}

/**
 * Magnitude in ₹K (drawdowns/costs) — no sign: the value itself is the size.
 * One unit for every magnitude, because the rest of the summary is in K: a
 * sub-1K drawdown is ₹0.5K, not a bare ₹500 beside ₹2.0K. A real but tiny
 * magnitude reads "<₹0.1K" so rounding can never turn it into exactly zero.
 */
export function formatInrK(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const thousands = abs / 1000;
  if (abs > 0 && thousands < 0.05) return "<₹0.1K";
  return `₹${thousands.toFixed(1)}K`;
}

/**
 * Win rate rounded once to an integer percent. The rounded value is what the
 * display and the colour both use, so "50%" can never be dimmed as 49.5 while
 * the text says 50. Non-finite input has no value (renders a dash).
 */
export function roundWinRate(winRate: number | null | undefined): number | null {
  if (winRate == null || !Number.isFinite(winRate)) return null;
  return Math.round(Math.min(100, Math.max(0, winRate)));
}

/**
 * Drawdown as a share of peak equity. The backend `pct` has an undocumented
 * denominator (439.9%-of-peak reads are not decodable); the amounts are.
 * Returns null when there is no positive peak, and never claims more than the
 * whole peak.
 */
export function formatDrawdownPct(
  maxDD: { abs_inr?: number | null; pct?: number | null; peak_inr?: number | null } | null | undefined,
): string | null {
  // An explicitly broken pct (NaN/Infinity) means the drawdown payload is not
  // trustworthy; a merely missing one can still be derived from the amounts.
  if (typeof maxDD?.pct === "number" && !Number.isFinite(maxDD.pct)) return null;
  const abs = finiteNumber(maxDD?.abs_inr);
  const peak = finiteNumber(maxDD?.peak_inr);
  if (abs == null || peak == null || peak <= 0) return null;
  const pct = (abs / peak) * 100;
  if (!Number.isFinite(pct)) return null;
  return pct > 100 ? ">100% of peak" : `${pct.toFixed(1)}% of peak`;
}

export function formatWinRate(winRate: number): string {
  if (!Number.isFinite(winRate)) return "—";
  const rounded = roundWinRate(winRate)!;
  // Never round across 0/100: 0.4% is "<1%", 99.6% is ">99%", not 0%/100%.
  if (rounded === 0 && winRate > 0) return "<1%";
  if (rounded === 100 && winRate < 100) return ">99%";
  return `${rounded}%`;
}

/**
 * Signed one-decimal percent shared by Net ÷ traded in the summary and the
 * per-symbol detail. A nonzero value that rounds to 0.0 keeps its magnitude
 * bound instead of inventing "+0.0%"/"-0.0%"; exact zero is a real zero.
 */
export function formatSignedPercent(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "0.0%";
  if (Math.abs(value) < 0.05) return "<0.1%";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

/**
 * Net ÷ traded notional. The backend sends 0.0 (never null) when there is no
 * notional, which is indistinguishable from a genuinely flat return, so 0.0 is
 * treated as missing rather than claiming a 0.0% return.
 */
export function formatNetPct(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct) || pct === 0) return "—";
  return formatSignedPercent(pct);
}

/**
 * Plain-language glossary for the summary's dense labels. Kept as real text in
 * an expandable region (not per-cell `title`s) so touch and keyboard users can
 * read it too. `title` stays on individual cells for pointer hover only.
 */
const METRIC_DEFINITIONS: Array<{ term: string; definition: string }> = [
  { term: "PF (profit factor)", definition: "gross profit ÷ gross loss (∞ when there are no losses)" },
  { term: "WR (win rate)", definition: "wins ÷ decided trades (wins + losses; breakeven excluded)" },
  { term: "MaxDD (max drawdown)", definition: "largest peak-to-trough fall in cumulative profit (% of peak)" },
  { term: "W/L/BE", definition: "wins / losses / breakeven trade counts" },
  { term: "Expectancy", definition: "average net P&L per trade" },
  { term: "Sharpe (per-trade)", definition: "mean ÷ std of per-trade net P&L, unannualised" },
  { term: "Net ÷ traded", definition: "net P&L ÷ summed traded notional (not a return on capital)" },
  { term: "Payoff", definition: "average win ÷ average loss magnitude" },
  { term: "Costs", definition: "total trading costs paid" },
  { term: "Gross", definition: "P&L before trading costs" },
  { term: "Win / loss P&L", definition: "summed net P&L of winning / losing trades" },
  { term: "Avg win / Avg loss", definition: "mean net P&L of winning / losing trades" },
  { term: "Capital", definition: "capital allocated to the run (₹)" },
  { term: "Pts / Ticks", definition: "index points and ticks (0.05 pts/tick by default), not share counts" },
];

function toneFor(value: number | null | undefined): string | undefined {
  // Exact 0 is neutral (getPnLTextColor maps 0 to success/green); a
  // non-finite value renders "—" and must not borrow the gain colour.
  if (value === null || value === undefined || value === 0 || !Number.isFinite(value)) return undefined;
  // Valid Text tones only (D04): "positive"/"negative"/"text-primary" are not
  // in TONE_CLASS and silently rendered white.
  return getPnLTextColor(value) === "success" ? "success" : "error";
}

const Metric = (props: {
  label: string;
  value: string;
  tone?: string;
  subtext?: string;
  title?: string;
  testid: string;
  /** Primary KPIs keep the large heading size; compact/expanded rows step down. */
  valueSize?: "sm" | "md" | "lg";
  /** Primary strip: two rows (label + value) with the scope hint kept for AT. */
  compact?: boolean;
}) => (
  <Stack
    className={props.compact ? "min-w-0 overflow-hidden px-1 py-0" : "min-w-0 overflow-hidden px-1 py-0.5 gap-0.5"}
    // The label row absorbs the cell's spare height, so a wrapped label
    // ("Sharpe (per-trade)" at the 320px rail) cannot push its own value below
    // the row: every value/subtext pair stays pinned to the shared baseline.
    // The compact variant drops the reserved subtext track to a 24px strip.
    style={
      props.compact
        ? { display: "grid", "grid-template-rows": "auto auto", "align-content": "center", "min-height": "24px" }
        : { display: "grid", "grid-template-rows": "minmax(0, 1fr) auto auto", "align-content": "stretch" }
    }
    title={props.title}
  >
    <Text
      size="xs"
      fw={600}
      c="dimmed"
      ta="center"
      style={{
        "line-height": props.compact ? 1 : 1.1,
        "letter-spacing": "0.6px",
        "text-wrap": "balance",
        "white-space": "normal",
        "overflow-wrap": "anywhere",
      }}
    >
      {props.label}
    </Text>
    <Text
      size={props.compact ? "xs" : (props.valueSize ?? "lg")}
      fw={700}
      c={props.tone ?? "primary"}
      data-testid={props.testid}
      ta="center"
      className="truncate font-mono tabular-nums"
      style={{ "line-height": props.compact ? 1 : 1.15 }}
    >
      {props.value}
    </Text>
    {/* Uniform cell rhythm: the subtext row is ALWAYS rendered with reserved
        height so label/value baselines align across cells in a grid row
        (cells with subtexts no longer stretch the row and stagger siblings). */}
    <Text
      size="xs"
      c="dimmed"
      ta="center"
      className={props.compact ? "sr-only" : "truncate"}
      style={props.compact ? undefined : { "line-height": 1.1, "min-height": "12px" }}
    >
      {props.subtext ?? "\u00A0"}
    </Text>
  </Stack>
);

export interface BuyHoldComparison {
  strategyNetPnl: number | null;
  holdNetPnl: number;
  holdPctReturn: number | null;
  delta: number | null;
  beatHold: boolean;
  capitalBasis: string;
}

/** Strategy net P&L minus the fixed-qty hold net P&L over the same window. */
export function resolveBuyHoldComparison(
  totals: BacktestTotals | null | undefined,
  buyHold: BuyHoldBenchmark | null | undefined,
): BuyHoldComparison | null {
  const holdNetPnl = finiteNumber(buyHold?.net_pnl);
  if (holdNetPnl == null) return null;
  const strategyNetPnl = finiteNumber(totals?.net_pnl);
  const delta = strategyNetPnl == null ? null : strategyNetPnl - holdNetPnl;
  return {
    strategyNetPnl,
    holdNetPnl,
    holdPctReturn: finiteNumber(buyHold?.pct_return),
    delta,
    beatHold: delta != null && delta > 0,
    capitalBasis: buyHold?.capital_basis ?? "",
  };
}

/** Normalized SVG polyline points for the portfolio equity curve. */
export function portfolioEquityPath(
  curve: ReadonlyArray<PortfolioEquityPoint>,
  width = 200,
  height = 28,
): string | null {
  const values = curve
    .map((point) => finiteNumber(point.equity ?? point.value))
    .filter((value): value is number => value !== null);
  if (values.length === 0) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  return values
    .map((value, index) => {
      const x = values.length === 1 ? width / 2 : (index / (values.length - 1)) * width;
      const y = span === 0 ? height / 2 : height - 1 - ((value - min) / span) * (height - 2);
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function portfolioContributionRows(
  detail: PortfolioDetailCarrier | null | undefined,
): PortfolioSymbolContribution[] {
  const rows = detail?.per_symbol ?? [];
  return [...rows]
    .sort(
      (a, b) =>
        (finiteNumber(b.net_pnl ?? b.pnl) ?? Number.NEGATIVE_INFINITY) -
        (finiteNumber(a.net_pnl ?? a.pnl) ?? Number.NEGATIVE_INFINITY),
    )
    .slice(0, 8);
}

function portfolioCashSwitches(detail: PortfolioDetailCarrier): number {
  return detail.portfolio_trades.filter(
    (trade) =>
      trade.exposure === 0 ||
      trade.exposure_after === 0 ||
      trade.cash === true ||
      /cash/i.test(String(trade.action ?? "")),
  ).length;
}

export function BacktestSummary(props: BacktestSummaryProps) {
  // Rail-UX redesign: the 16-cell grid (~324px) behind internal scroll hid
  // WR/Costs/Gross below the fold at 720p. Primary KPIs + a compact second
  // row are always fully visible; the remaining metrics stay in the DOM
  // behind a "More stats" disclosure (index-report hero precedent) so every
  // testid/sentinel semantic is preserved. No internal summary scroll: the
  // surrounding panel body owns scrolling, as before this summary existed.
  const [moreStatsOpen, setMoreStatsOpen] = createSignal(false);
  const moreStatsId = `summary-more-stats-${createUniqueId()}`;
  const [legendOpen, setLegendOpen] = createSignal(false);
  const legendId = `summary-metrics-legend-${createUniqueId()}`;

  return (
    <Show when={props.totals} keyed>
      {(t) => {
        const netPnl = finiteNumber(t.net_pnl);
        const totalCosts = finiteNumber(t.total_costs);
        const winRate = finiteNumber(t.win_rate);
        const grossPnl = finiteNumber(t.gross_pnl);
        const trades = finiteNumber(t.trades);
        const maxDD = t.max_drawdown ?? null;
        const skipped = props.skippedStocks ?? t.skipped_stocks ?? [];
        // Backend sends canonical 0.0 sentinels (never null): avg_win=0 with no
        // wins, avg_loss=0 with no losses, expectancy/net_pnl_pct=0 with no
        // trades. Gate on counts so sentinels render "—", not "+₹0.0K". A
        // missing count is unknown, not zero: only a known 0 suppresses.
        const tradesKnown = trades != null;
        const noTrades = tradesKnown && trades === 0;
        const showAvgWin =
          t.avg_win != null && t.avg_win !== 0 && (t.wins == null || t.wins > 0);
        const showAvgLoss =
          t.avg_loss != null && t.avg_loss !== 0 && (t.losses == null || t.losses > 0);
        const showExpectancy = t.expectancy != null && Number.isFinite(t.expectancy) && !noTrades;
        const netPctText = formatNetPct(t.net_pnl_pct);
        const showNetPct = netPctText !== "—";
        const netPctTone = showNetPct ? toneFor(t.net_pnl_pct) : undefined;
        const showGrossProfit = t.gross_profit != null && (t.wins == null || t.wins > 0);
        const showGrossLoss = t.gross_loss != null && (t.losses == null || t.losses > 0);
        const showMaxDD =
          maxDD != null &&
          Number.isFinite(maxDD.abs_inr) &&
          !noTrades &&
          !(maxDD.abs_inr === 0 && maxDD.peak_inr <= 0);
        const payoffRatio =
          showAvgWin && showAvgLoss && t.avg_loss != null && t.avg_win != null
            ? t.avg_win / Math.abs(t.avg_loss)
            : null;
        const payoff =
          payoffRatio != null && Number.isFinite(payoffRatio) ? payoffRatio.toFixed(2) : "—";
        // The denominator is gross P&L after losing trades, not gross profit:
        // label it so the ratio cannot be misread. Only meaningful against a
        // positive gross P&L (costs ÷ |≈0 or negative gross| was absurd).
        // A ratio against a ₹0.1K-rounded base is noise (5613.8% of gross).
        // Below one displayed K unit the denominator is not trustworthy.
        const costDrag =
          grossPnl != null && grossPnl >= 1000 && totalCosts != null
            ? `${((totalCosts / grossPnl) * 100).toFixed(1)}% of gross P&L`
            : undefined;
        const sharpeText =
          typeof t.sharpe_ratio === "number" && Number.isFinite(t.sharpe_ratio)
            ? t.sharpe_ratio.toFixed(2)
            : "—";
        const skippedText =
          skipped.length > 0
            ? `${skipped.length} skipped — ${skipped.map((s) => `${s.symbol}${s.error ? ` (${s.error})` : ""}`).join(", ")}`
            : null;
        // No hardcoded date range: the window is strategy/config data the
        // totals payload does not carry.
        const week42Caption =
          t.n_signals != null && t.n_unfilled_friday != null
            ? `${t.n_signals} signals · ${t.n_unfilled_friday} unfilled (Fri)`
            : null;
        const capital = finiteNumber(t.capital);
        const totalPoints = finiteNumber(t.total_points);
        const totalTicks = finiteNumber(t.total_ticks);
        const totalLots = finiteNumber(t.total_lots);
        const indexCaption =
          totalPoints != null || totalTicks != null || totalLots != null
            ? [
                totalPoints != null ? `${totalPoints > 0 ? "+" : ""}${totalPoints.toFixed(2)} pts` : null,
                totalTicks != null ? `${totalTicks} ticks` : null,
                totalLots != null ? `${totalLots} lots` : null,
              ].filter(Boolean).join(" · ")
            : null;
        const comparison = resolveBuyHoldComparison(t, props.buyHold ?? t.buy_hold);
        const detail = props.portfolioDetail ?? (t as TotalsWithPortfolio).portfolio_detail ?? null;
        const equityPath = detail ? portfolioEquityPath(detail.equity_curve) : null;
        const equityUp = detail
          ? (finiteNumber(detail.equity_curve.at(-1)?.equity ?? detail.equity_curve.at(-1)?.value) ?? 0) >=
            (finiteNumber(detail.equity_curve[0]?.equity ?? detail.equity_curve[0]?.value) ?? 0)
          : true;
        const contributionRows = portfolioContributionRows(detail);
        const cashSwitches = detail ? portfolioCashSwitches(detail) : 0;
        const portfolioSharpe = finiteNumber(detail?.stats?.sharpe)
          ?? finiteNumber(detail?.stats?.sharpe_ratio)
          ?? finiteNumber(t.sharpe_ratio);
        const portfolioMddPct = finiteNumber(detail?.stats?.max_drawdown_pct)
          ?? finiteNumber(t.max_drawdown?.pct);
        const wlbeCounts = [t.wins, t.losses, t.breakeven];
        const wlbe =
          wlbeCounts.every((n) => n == null)
            ? "—"
            : wlbeCounts
                .map((n) => (n != null && Number.isFinite(n) ? String(n) : "—"))
                .join("/");
        return (
          <div className="sticky top-0 z-20 min-w-0 w-full shrink-0 @container">
          <div
            id="backtest-summary"
            className="backtest-summary border-b border-fin-border bg-fin-surface min-w-0"
            data-testid="results-summary"
          >
            <Show when={skippedText}>
              <div
                data-testid="summary-skipped"
                role="note"
                title={skippedText ?? undefined}
                className="px-2 py-1 text-ui-micro truncate"
                style={{ color: palette.WARNING }}
              >
                {skippedText}
              </div>
            </Show>
            <Show when={capital != null || indexCaption}>
              <div
                data-testid="summary-capital-strip"
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-2 py-0.5 text-ui-micro"
                style={{ color: palette.TEXT_MUTED }}
              >
                <Show when={capital != null}>
                  <span data-testid="summary-capital" title={`Run capital: ${formatCurrencyCompact(capital)}`}>
                    Capital: <span class="font-mono tabular-nums" style={{ color: palette.TEXT }}>{formatCurrencyCompact(capital)}</span>
                  </span>
                </Show>
                <Show when={indexCaption}>
                  <span data-testid="summary-index-points" title="Index points / ticks / lots over the run">
                    {indexCaption}
                  </span>
                </Show>
              </div>
            </Show>
            <Show when={comparison} keyed>
              {(cmp) => (
                <div
                  data-testid="summary-buy-hold-strip"
                  data-beat-hold={String(cmp.beatHold)}
                  role="note"
                  title={`Strategy vs Buy & Hold — ${cmp.capitalBasis}`}
                  className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-fin-border bg-fin-surface px-2 py-0.5 text-ui-micro"
                >
                  <Text span size="xs" fw={600} c="dimmed">
                    Strategy vs Buy & Hold
                  </Text>
                  <Text span size="xs" fw={700} c={toneFor(cmp.delta) ?? "dimmed"}>
                    {cmp.delta == null
                      ? "Buy & Hold comparison"
                      : cmp.beatHold ? "Beat Buy & Hold" : "Trail Buy & Hold"}
                  </Text>
                  <span style={{ color: palette.TEXT_MUTED }}>
                    Strategy{" "}
                    <span
                      class="font-mono tabular-nums"
                      style={{ color: palette.TEXT }}
                      data-testid="summary-buy-hold-strategy"
                    >
                      {cmp.strategyNetPnl == null ? "—" : formatPnlDisplay(cmp.strategyNetPnl)}
                    </span>
                    {" · "}Hold{" "}
                    <span
                      class="font-mono tabular-nums"
                      style={{ color: palette.TEXT }}
                      data-testid="summary-buy-hold-net-pnl"
                    >
                      {formatPnlDisplay(cmp.holdNetPnl)}
                    </span>
                    <Show when={cmp.holdPctReturn != null}>
                      {" "}(<span
                        class="font-mono tabular-nums"
                        data-testid="summary-buy-hold-pct"
                      >{formatSignedPercent(cmp.holdPctReturn!)}</span>)
                    </Show>
                  </span>
                  <span style={{ color: palette.TEXT_MUTED }}>
                    Δ{" "}
                    <Text
                      span
                      size="xs"
                      fw={700}
                      c={toneFor(cmp.delta)}
                      className="font-mono tabular-nums"
                      data-testid="summary-buy-hold-delta"
                    >
                      {cmp.delta == null ? "—" : formatPnlDisplay(cmp.delta)}
                    </Text>
                  </span>
                  <Text
                    span
                    size="xs"
                    c="dimmed"
                    className="truncate"
                    title={cmp.capitalBasis}
                    data-testid="summary-buy-hold-basis"
                  >
                    {cmp.capitalBasis}
                  </Text>
                </div>
              )}
            </Show>
            <div
              className="grid min-w-0 w-full grid-cols-2 gap-1 border-b border-fin-border bg-fin-surface @sm:grid-cols-4"
              data-testid="summary-primary-grid"
            >
              <Metric
                label="Net PnL"
                value={netPnl == null ? "—" : formatPnlDisplay(netPnl)}
                tone={toneFor(netPnl)}
                testid="summary-net-pnl"
                compact
              />
              {/* A run with no trades has no measured PF/WR: 0.0 / 0% would
                  read as real performance, so dash them like the other
                  inapplicable metrics. An unknown trade count does not
                  suppress a metric that is present. */}
              <Metric
                label="PF"
                value={noTrades ? "—" : formatPf(t.pf !== undefined ? t.pf : t.profit_factor)}
                title="Profit factor — gross profit ÷ |gross loss| (∞ when no losses)"
                testid="summary-pf"
                compact
              />
              <Metric
                label="Trades"
                value={trades == null ? "—" : String(trades)}
                subtext={t.stocks_tested != null ? `${t.stocks_tested} tested` : undefined}
                testid="summary-trades"
                compact
              />
              <Metric
                label="WR"
                value={noTrades || winRate == null ? "—" : formatWinRate(winRate)}
                // Scope hint only when there is a rate to scope: on a
                // zero-trade run WR is "—" and "all symbols" says nothing.
                // BE is excluded from WR but counted in Trades, so say so.
                subtext={noTrades || winRate == null ? undefined : "all symbols · BE excluded"}
                title="Win rate (all symbols) — wins ÷ (wins + losses); breakeven trades excluded"
                testid="summary-wr"
                compact
              />
            </div>
            <Show when={detail}>
              {(portfolio) => (
                <div
                  className="min-w-0 border-b border-fin-border bg-fin-surface px-2 py-0.5"
                  data-testid="summary-portfolio-section"
                >
                  <div
                    className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-ui-micro"
                    style={{ color: palette.TEXT_MUTED }}
                  >
                    <Text span size="xs" fw={600} c="dimmed" className="truncate">
                      {portfolio().strategy.replace(/_/g, " ")}
                    </Text>
                    <Show when={portfolioSharpe != null}>
                      <span className="font-mono tabular-nums" data-testid="portfolio-sharpe">
                        Sharpe {portfolioSharpe!.toFixed(2)}
                      </span>
                    </Show>
                    <Show when={portfolioMddPct != null}>
                      <span className="font-mono tabular-nums" data-testid="portfolio-mdd">
                        MDD {portfolioMddPct!.toFixed(2)}%
                      </span>
                    </Show>
                  </div>
                  <div
                    data-testid="portfolio-exposure-switch"
                    className="text-ui-micro font-mono tabular-nums"
                    style={{ color: palette.TEXT_MUTED }}
                  >
                    Exposure: {cashSwitches} cash switch{cashSwitches === 1 ? "" : "es"} · {portfolio().equity_curve.length} sessions
                  </div>
                  <Show when={equityPath}>
                    <svg
                      data-testid="portfolio-equity-curve"
                      viewBox="0 0 200 28"
                      className="block w-full"
                      style={{ height: "28px" }}
                      role="img"
                      aria-label="Portfolio equity curve"
                    >
                      <polyline
                        data-testid="portfolio-equity-path"
                        points={equityPath ?? ""}
                        fill="none"
                        stroke={equityUp ? palette.VIZ_UP : palette.VIZ_DOWN}
                        stroke-width={1.5}
                      />
                    </svg>
                  </Show>
                  <Show when={contributionRows.length > 0}>
                    <table
                      data-testid="portfolio-contribution-table"
                      className="w-full border-collapse text-ui-micro"
                    >
                      <thead>
                        <tr style={{ color: palette.TEXT_MUTED }}>
                          <th className="py-0.5 text-left font-semibold">Symbol</th>
                          <th className="py-0.5 text-right font-semibold">Net P&amp;L</th>
                          <th className="py-0.5 text-right font-semibold">Contribution</th>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={contributionRows}>
                          {(row) => (
                            <tr data-testid={`portfolio-row-${row.symbol}`}>
                              <td className="py-0.5 text-left font-mono">{row.symbol}</td>
                              <td
                                className="py-0.5 text-right font-mono tabular-nums"
                                style={{ color: (finiteNumber(row.net_pnl ?? row.pnl) ?? 0) < 0 ? palette.NEGATIVE : palette.POSITIVE }}
                              >
                                {formatPnlDisplay(finiteNumber(row.net_pnl ?? row.pnl) ?? 0)}
                              </td>
                              <td className="py-0.5 text-right font-mono tabular-nums">
                                {finiteNumber(row.contribution_pct) != null
                                  ? formatSignedPercent(row.contribution_pct!)
                                  : "—"}
                              </td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </Show>
                </div>
              )}
            </Show>
            <div className="flex min-w-0 items-center">
              <button
                type="button"
                data-testid="summary-more-stats-toggle"
                aria-expanded={moreStatsOpen()}
                aria-controls={moreStatsId}
                onClick={() => { setMoreStatsOpen((open) => !open); setLegendOpen(false); }}
                className={`flex min-w-0 flex-1 items-center justify-between gap-2 px-2 py-0.5 text-ui-micro font-semibold hover:text-fin-text transition-colors ${FOCUS_RING_INSET}`}
                style={{ color: palette.TEXT_MUTED }}
              >
                <span>More stats</span>
                {moreStatsOpen() ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
              </button>
              <button
                type="button"
                data-testid="summary-metrics-legend-toggle"
                aria-expanded={legendOpen()}
                aria-controls={legendId}
                onClick={() => { setLegendOpen((open) => !open); setMoreStatsOpen(false); }}
                className={`flex min-w-0 flex-1 items-center justify-between gap-2 px-2 py-0.5 text-ui-micro font-semibold hover:text-fin-text transition-colors ${FOCUS_RING_INSET}`}
                style={{ color: palette.TEXT_MUTED }}
              >
                <span>Metric definitions</span>
                {legendOpen() ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
              </button>
            </div>
            <div
              id={moreStatsId}
              className="absolute left-0 right-0 z-30 min-w-0 w-full grid-cols-3 border-b border-fin-border bg-fin-surface shadow-lg"
              style={{
                display: moreStatsOpen() ? "grid" : "none",
              }}
              data-testid="summary-grid"
            >
            <div
              className="grid min-w-0 w-full grid-cols-3"
              style={{ "grid-column": "1 / -1" }}
              data-testid="summary-secondary-grid"
            >
              <Metric
                label="Expectancy"
                value={showExpectancy ? formatPnlDisplay(t.expectancy!) : "—"}
                tone={showExpectancy ? toneFor(t.expectancy) : undefined}
                title="Expectancy — average net P&L per trade"
                testid="summary-expectancy"
                valueSize="sm"
              />
              <Metric
                label="MaxDD"
                value={showMaxDD ? formatInrK(maxDD!.abs_inr) : "—"}
                tone={showMaxDD ? "error" : undefined}
                subtext={
                  showMaxDD ? formatDrawdownPct(maxDD) ?? "— of peak" : undefined
                }
                title="Max drawdown vs running peak cumulative profit — % is of peak profit, not of capital (no capital base)"
                testid="summary-maxdd"
                valueSize="sm"
              />
              <Metric
                label="Sharpe (per-trade)"
                value={sharpeText}
                title="Sharpe (per-trade) — mean ÷ std of per-trade net P&L, unannualised; not comparable to annualised Sharpe"
                testid="summary-sharpe"
                valueSize="sm"
              />
            </div>
              <Metric
                label="W/L/BE"
                value={wlbe}
                title="Wins / losses / breakeven trade counts"
                testid="summary-wlbe"
                valueSize="md"
              />
              <Metric
                label="Costs"
                value={formatCosts(totalCosts)}
                tone={totalCosts != null && totalCosts > 0 ? "error" : undefined}
                subtext={costDrag}
                title="Total trading costs paid"
                testid="summary-costs"
                valueSize="md"
              />
              <Metric
                label="Gross"
                value={grossPnl == null ? "—" : formatPnlDisplay(grossPnl)}
                tone={toneFor(grossPnl)}
                title="Gross P&L before trading costs"
                testid="summary-gross"
                valueSize="md"
              />
              <Metric
                label="Win P&L"
                value={showGrossProfit ? formatPnlDisplay(t.gross_profit!) : "—"}
                tone={showGrossProfit ? "success" : undefined}
                title="Sum of winning trades' net P&L (after costs)"
                testid="summary-gross-profit"
                valueSize="md"
              />
              <Metric
                label="Loss P&L"
                // Backend gross_loss is a positive magnitude — negate for signed display.
                value={showGrossLoss ? formatPnlDisplay(-Math.abs(t.gross_loss!)) : "—"}
                tone={showGrossLoss ? "error" : undefined}
                title="Sum of losing trades' net P&L (backend magnitude, shown negative)"
                testid="summary-gross-loss"
                valueSize="md"
              />
              <Metric
                label="Avg Win"
                value={showAvgWin ? formatPnlDisplay(t.avg_win!) : "—"}
                tone={showAvgWin ? "success" : undefined}
                testid="summary-avg-win"
                valueSize="md"
              />
              <Metric
                label="Avg Loss"
                value={showAvgLoss ? formatPnlDisplay(t.avg_loss!) : "—"}
                tone={showAvgLoss ? "error" : undefined}
                testid="summary-avg-loss"
                valueSize="md"
              />
              <Metric
                label="Net ÷ traded"
                value={netPctText}
                tone={netPctTone}
                title="Net P&L ÷ summed traded notional — not a return on capital; 0.0 is treated as no notional"
                testid="summary-net-pct"
                valueSize="md"
              />
              <Metric
                label="Payoff"
                value={payoff}
                title="Payoff ratio — avg win ÷ |avg loss|"
                testid="summary-payoff"
                valueSize="md"
              />
            </div>
            <div
              id={legendId}
              data-testid="summary-metrics-legend"
              className="absolute left-0 right-0 z-30 border-b border-fin-border bg-fin-surface px-2 pb-1 text-ui-micro shadow-lg"
              style={{
                display: legendOpen() ? "block" : "none",
                color: palette.TEXT_MUTED,
              }}
            >
              <ul className="m-0 grid list-none grid-cols-1 gap-x-3 gap-y-0.5 p-0 @sm:grid-cols-2">
                <For each={METRIC_DEFINITIONS}>
                  {(item) => (
                    <li className="min-w-0">
                      {item.term} = {item.definition}
                    </li>
                  )}
                </For>
              </ul>
            </div>
            <Show when={week42Caption}>
              <div
                data-testid="summary-week42-caption"
                title={week42Caption ?? undefined}
                className="px-2 py-1 text-ui-micro truncate"
                style={{ color: palette.TEXT_MUTED }}
              >
                {week42Caption}
              </div>
            </Show>
          </div>
          </div>
        );
      }}
    </Show>
  );
}
