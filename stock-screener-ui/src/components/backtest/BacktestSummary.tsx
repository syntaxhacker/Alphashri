import { Show, createSignal, createUniqueId } from "solid-js";
import { Text, Stack } from "@/ui";
import { IconChevronDown, IconChevronRight } from "@/components/common/Icons";
import * as palette from "@/ui/palette";
import type { BacktestTotals, SkippedStock } from "../../types/backtest";
import { formatPnl as formatPnlShared, getPnLTextColor } from "../../utils/ui-helpers";

interface BacktestSummaryProps {
  totals: BacktestTotals | null;
  /** Explicit skipped list; falls back to the normaliser-attached `totals.skipped_stocks`. */
  skippedStocks?: SkippedStock[];
}

export function resolveTotals(totals: BacktestTotals | null): {
  netPnl: number;
  totalCosts: number;
  winRate: number;
  trades: number;
  pf?: number | null;
  expectancy?: number | null;
  maxDrawdown?: BacktestTotals["max_drawdown"];
  sharpeRatio?: number | null;
  grossPnl: number;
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
    netPnl: totals.net_pnl ?? 0,
    totalCosts: totals.total_costs ?? 0,
    winRate: totals.win_rate ?? 0,
    trades: totals.trades ?? 0,
    // Null-preserving fallback: pf null (∞) must not fall through to the alias.
    pf: totals.pf !== undefined ? totals.pf : totals.profit_factor,
    expectancy: totals.expectancy ?? null,
    maxDrawdown: totals.max_drawdown ?? null,
    sharpeRatio: totals.sharpe_ratio ?? null,
    grossPnl: totals.gross_pnl ?? 0,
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
  if (pf === undefined) return "—";
  return pf.toFixed(1);
}

/**
 * Signed compact P&L for display. A value that rounds to ₹0.0K at one decimal
 * loses its sign: "₹-0.0K" reads as a real loss and "+₹0.0K" as a real gain.
 */
export function formatPnlDisplay(value: number): string {
  if (Number((value / 1000).toFixed(1)) === 0) return "₹0.0K";
  return formatPnlShared(value);
}

export function formatCosts(totalCosts: number): string {
  return `₹${(totalCosts / 1000).toFixed(1)}K`;
}

/** Magnitude in ₹K (drawdowns/costs) — no sign: the value itself is the size. */
export function formatInrK(value: number): string {
  return Math.abs(value) >= 1000
    ? `₹${(value / 1000).toFixed(1)}K`
    : `₹${value.toFixed(0)}`;
}

export function formatWinRate(winRate: number): string {
  return `${winRate.toFixed(0)}%`;
}

function toneFor(value: number | null | undefined): string | undefined {
  // Exact 0 is neutral (getPnLTextColor maps 0 to success/green).
  if (value === null || value === undefined || value === 0) return undefined;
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
}) => (
  <Stack
    className="min-w-0 overflow-hidden px-1 py-1 gap-1"
    // The label row absorbs the cell's spare height, so a wrapped label
    // ("Sharpe (per-trade)" at the 320px rail) cannot push its own value below
    // the row: every value/subtext pair stays pinned to the shared baseline.
    style={{
      display: "grid",
      "grid-template-rows": "minmax(0, 1fr) auto auto",
      "align-content": "stretch",
    }}
    title={props.title ?? props.label}
  >
    <Text
      size="xs"
      fw={600}
      c="dimmed"
      style={{
        "line-height": 1.1,
        "letter-spacing": "0.6px",
        "text-align": "center",
        "text-wrap": "balance",
        overflow: "hidden",
        "text-overflow": "ellipsis",
        "white-space": "normal",
        "overflow-wrap": "anywhere",
      }}
    >
      {props.label}
    </Text>
    <Text
      size={props.valueSize ?? "lg"}
      fw={700}
      c={props.tone ?? "primary"}
      data-testid={props.testid}
      className="overflow-hidden text-ellipsis whitespace-nowrap"
      style={{
        "line-height": 1.15,
        "font-variant-numeric": "tabular-nums",
        "text-align": "center",
        overflow: "hidden",
        "text-overflow": "ellipsis",
        "white-space": "nowrap",
      }}
    >
      {props.value}
    </Text>
    {/* Uniform cell rhythm: the subtext row is ALWAYS rendered with reserved
        height so label/value baselines align across cells in a grid row
        (cells with subtexts no longer stretch the row and stagger siblings). */}
    <Text
      size="xs"
      c="dimmed"
      className="overflow-hidden text-ellipsis whitespace-nowrap"
      style={{
        "line-height": 1.1,
        "min-height": "14px",
        "text-align": "center",
        overflow: "hidden",
        "text-overflow": "ellipsis",
        "white-space": "nowrap",
      }}
    >
      {props.subtext ?? "\u00A0"}
    </Text>
  </Stack>
);

export function BacktestSummary(props: BacktestSummaryProps) {
  // Rail-UX redesign: the 16-cell grid (~324px) behind internal scroll hid
  // WR/Costs/Gross below the fold at 720p. Primary KPIs + a compact second
  // row are always fully visible; the remaining metrics stay in the DOM
  // behind a "More stats" disclosure (index-report hero precedent) so every
  // testid/sentinel semantic is preserved. No internal summary scroll: the
  // surrounding panel body owns scrolling, as before this summary existed.
  const [moreStatsOpen, setMoreStatsOpen] = createSignal(false);
  const moreStatsId = `summary-more-stats-${createUniqueId()}`;

  return (
    <Show when={props.totals} keyed>
      {(t) => {
        const netPnl = t.net_pnl ?? 0;
        const totalCosts = t.total_costs ?? 0;
        const winRate = t.win_rate ?? 0;
        const grossPnl = t.gross_pnl ?? 0;
        const maxDD = t.max_drawdown ?? null;
        const skipped = props.skippedStocks ?? t.skipped_stocks ?? [];
        // Backend sends canonical 0.0 sentinels (never null): avg_win=0 with no
        // wins, avg_loss=0 with no losses, expectancy/net_pnl_pct=0 with no
        // trades. Gate on counts so sentinels render "—", not "+₹0.0K".
        const hasTrades = (t.trades ?? 0) > 0;
        const showAvgWin =
          t.avg_win != null && t.avg_win !== 0 && (t.wins == null || t.wins > 0);
        const showAvgLoss =
          t.avg_loss != null && t.avg_loss !== 0 && (t.losses == null || t.losses > 0);
        const showExpectancy = t.expectancy != null && hasTrades;
        const showNetPct = t.net_pnl_pct != null && hasTrades;
        const showGrossProfit = t.gross_profit != null && (t.wins == null || t.wins > 0);
        const showGrossLoss = t.gross_loss != null && (t.losses == null || t.losses > 0);
        const showMaxDD =
          maxDD != null &&
          (t.trades == null || t.trades > 0) &&
          !(maxDD.abs_inr === 0 && maxDD.peak_inr <= 0);
        const payoff =
          showAvgWin && showAvgLoss && t.avg_loss != null && t.avg_win != null
            ? (t.avg_win / Math.abs(t.avg_loss)).toFixed(2)
            : "—";
        // A ratio "of gross" is only meaningful against positive gross P&L:
        // costs ÷ |≈0 or negative gross| produced absurd reads like 20184%.
        const costDrag =
          grossPnl > 0 ? `${((totalCosts / grossPnl) * 100).toFixed(1)}% of gross` : undefined;
        const skippedText =
          skipped.length > 0
            ? `${skipped.length} skipped — ${skipped.map((s, i) => `${i > 0 ? ", " : ""}${s.symbol}${s.error ? ` (${s.error})` : ""}`).join("")}`
            : null;
        const week42Caption =
          t.n_signals != null && t.n_unfilled_friday != null
            ? `Oct 5–9 window · ${t.n_signals} signals · ${t.n_unfilled_friday} unfilled (Fri)`
            : null;
        return (
          <div className="relative min-w-0 w-full @container">
          <div
            id="backtest-summary"
            className="backtest-summary border-b border-fin-border min-w-0"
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
            <div
              className="grid min-w-0 w-full grid-cols-2 @sm:grid-cols-4"
              data-testid="summary-primary-grid"
            >
              <Metric
                label="Net PnL"
                value={formatPnlDisplay(netPnl)}
                tone={toneFor(netPnl)}
                testid="summary-net-pnl"
              />
              {/* A run with no trades has no measured PF/WR: 0.0 / 0% would
                  read as real performance, so dash them like the other
                  inapplicable metrics. */}
              <Metric
                label="PF"
                value={hasTrades ? formatPf(t.pf !== undefined ? t.pf : t.profit_factor) : "—"}
                title="Profit factor — gross profit ÷ |gross loss| (∞ when no losses)"
                testid="summary-pf"
              />
              <Metric
                label="Trades"
                value={String(t.trades ?? 0)}
                subtext={t.stocks_tested != null ? `${t.stocks_tested} tested` : undefined}
                testid="summary-trades"
              />
              <Metric
                label="WR"
                value={hasTrades ? `${winRate.toFixed(0)}%` : "—"}
                subtext="all symbols"
                title="Win rate (all symbols) — wins ÷ (wins + losses); breakeven trades excluded"
                testid="summary-wr"
              />
            </div>
            <div
              className="grid min-w-0 w-full grid-cols-3"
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
                  showMaxDD
                    ? maxDD!.pct != null && (maxDD!.pct > 0 || maxDD!.abs_inr === 0)
                      ? `${maxDD!.pct.toFixed(1)}% of peak`
                      : "— of peak"
                    : undefined
                }
                title="Max drawdown vs running peak cumulative profit — % is of peak profit, not of capital (no capital base)"
                testid="summary-maxdd"
                valueSize="sm"
              />
              <Metric
                label="Sharpe (per-trade)"
                value={t.sharpe_ratio != null ? t.sharpe_ratio.toFixed(2) : "—"}
                title="Sharpe (per-trade) — mean ÷ std of per-trade net P&L, unannualised; not comparable to annualised Sharpe"
                testid="summary-sharpe"
                valueSize="sm"
              />
            </div>
            <button
              type="button"
              data-testid="summary-more-stats-toggle"
              aria-expanded={moreStatsOpen()}
              aria-controls={moreStatsId}
              onClick={() => setMoreStatsOpen((open) => !open)}
              className="flex w-full items-center justify-between gap-2 px-2 py-1 text-ui-micro font-semibold hover:text-fin-text transition-colors"
              style={{ color: palette.TEXT_MUTED }}
            >
              <span>More stats</span>
              {moreStatsOpen() ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
            </button>
            <div
              id={moreStatsId}
              className="min-w-0 w-full grid-cols-3"
              style={{
                display: moreStatsOpen() ? "grid" : "none",
              }}
              data-testid="summary-grid"
            >
              <Metric
                label="W/L/BE"
                value={
                  t.wins != null || t.losses != null || t.breakeven != null
                    ? `${t.wins ?? 0}/${t.losses ?? 0}/${t.breakeven ?? 0}`
                    : "—"
                }
                title="Wins / losses / breakeven trade counts"
                testid="summary-wlbe"
                valueSize="md"
              />
              <Metric
                label="Costs"
                value={`₹${(totalCosts / 1000).toFixed(1)}K`}
                tone="error"
                subtext={costDrag}
                title="Total trading costs paid"
                testid="summary-costs"
                valueSize="md"
              />
              <Metric
                label="Gross"
                value={formatPnlDisplay(grossPnl)}
                tone={toneFor(grossPnl)}
                title="Gross P&L before trading costs"
                testid="summary-gross"
                valueSize="md"
              />
              <Metric
                label="Gross Profit"
                value={showGrossProfit ? formatPnlDisplay(t.gross_profit!) : "—"}
                tone={showGrossProfit ? "success" : undefined}
                title="Sum of winning trades' net P&L"
                testid="summary-gross-profit"
                valueSize="md"
              />
              <Metric
                label="Gross Loss"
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
                value={showNetPct ? `${toneFor(t.net_pnl_pct) === "success" ? "+" : ""}${t.net_pnl_pct!.toFixed(1)}%` : "—"}
                tone={showNetPct ? toneFor(t.net_pnl_pct) : undefined}
                title="Net P&L ÷ summed traded notional — not a return on capital"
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
