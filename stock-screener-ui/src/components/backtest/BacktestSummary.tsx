import { Show, createSignal, onCleanup, onMount } from "solid-js";
import { Text, Stack } from "@/ui";
import { panelScrollCueVisible } from "./CollapsiblePanel";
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
}) => (
  <Stack
    className="min-w-0 overflow-hidden px-1 py-1 gap-1 justify-center"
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
        overflow: "hidden",
        "text-overflow": "ellipsis",
        "white-space": "nowrap",
      }}
    >
      {props.label}
    </Text>
    <Text
      size="lg"
      fw={700}
      c={props.tone ?? "primary"}
      data-testid={props.testid}
      className="overflow-hidden text-ellipsis whitespace-nowrap"
      style={{
        "line-height": 1.15,
        "font-variant-numeric": "tabular-nums",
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
  // Layout fix (720p/1000p scrollport): the 16-cell grid (~324px) outgrew the
  // results panel body, collapsing the results table scrollport to 0px. The
  // summary now scrolls internally under a container-relative cap
  // (100cqh = CollapsiblePanel body height): reserves room for the table
  // scrollport at both gate heights, full 325px whenever the panel is tall.
  // A2 pattern: keyboard-focusable region only while actually overflowing.
  let scrollEl: HTMLDivElement | undefined;
  const [sumOverflowing, setSumOverflowing] = createSignal(false);
  const [sumAtBottom, setSumAtBottom] = createSignal(true);
  const measureSummary = () => {
    const el = scrollEl;
    if (!el) return;
    setSumOverflowing(el.scrollHeight - el.clientHeight > 2);
    setSumAtBottom(el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
  };
  onMount(() => {
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measureSummary) : null;
    if (scrollEl && ro) ro.observe(scrollEl);
    window.addEventListener("resize", measureSummary);
    measureSummary();
    onCleanup(() => {
      ro?.disconnect();
      window.removeEventListener("resize", measureSummary);
    });
  });
  const onSummaryScroll = () => {
    const el = scrollEl;
    if (el) setSumAtBottom(el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
  };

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
        const costDrag =
          grossPnl !== 0 ? `${((totalCosts / Math.abs(grossPnl)) * 100).toFixed(1)}% of gross` : undefined;
        return (
          <div className="relative min-w-0">
          <div
            ref={(el) => { scrollEl = el; measureSummary(); }}
            id="backtest-summary"
            className="backtest-summary border-b border-fin-border min-w-0 overflow-y-auto"
            data-testid="results-summary"
            role={sumOverflowing() ? "region" : undefined}
            tabIndex={sumOverflowing() ? 0 : undefined}
            aria-label={sumOverflowing() ? "Summary metrics — scroll for more" : undefined}
            onScroll={onSummaryScroll}
            style={{
              "max-height": "clamp(48px, calc(100cqh - 330px), 325px)",
            }}
          >
            <Show when={skipped.length > 0}>
              <div
                data-testid="summary-skipped"
                role="note"
                className="px-2 py-1 text-ui-micro"
                style={{ color: palette.WARNING, "overflow-wrap": "anywhere" }}
              >
                {`${skipped.length} skipped — `}
                {skipped.map((s, i) => `${i > 0 ? ", " : ""}${s.symbol}${s.error ? ` (${s.error})` : ""}`).join("")}
              </div>
            </Show>
            <div
              className="min-w-0"
              style={{
                display: "grid",
                "grid-template-columns": "repeat(3, minmax(0, 1fr))",
                width: "100%",
              }}
              data-testid="summary-grid"
            >
              <Metric
                label="Net PnL"
                value={formatPnlShared(netPnl)}
                tone={toneFor(netPnl)}
                testid="summary-net-pnl"
              />
              <Metric
                label="Expectancy"
                value={showExpectancy ? formatPnlShared(t.expectancy!) : "—"}
                tone={showExpectancy ? toneFor(t.expectancy) : undefined}
                title="Expectancy — average net P&L per trade"
                testid="summary-expectancy"
              />
              <Metric
                label="PF"
                value={formatPf(t.pf !== undefined ? t.pf : t.profit_factor)}
                title="Profit factor — gross profit ÷ |gross loss| (∞ when no losses)"
                testid="summary-pf"
              />
              <Metric
                label="MaxDD"
                value={showMaxDD ? formatInrK(maxDD!.abs_inr) : "—"}
                tone={showMaxDD ? "error" : undefined}
                subtext={
                  showMaxDD
                    ? maxDD!.pct != null
                      ? `${maxDD!.pct.toFixed(1)}% of peak`
                      : "— of peak"
                    : undefined
                }
                title="Max drawdown vs running peak cumulative profit — % is of peak profit, not of capital (no capital base)"
                testid="summary-maxdd"
              />
              <Metric
                label="Sharpe (per-trade)"
                value={t.sharpe_ratio != null ? t.sharpe_ratio.toFixed(2) : "—"}
                title="Sharpe (per-trade) — mean ÷ std of per-trade net P&L, unannualised; not comparable to annualised Sharpe"
                testid="summary-sharpe"
              />
              <Metric
                label="Trades"
                value={String(t.trades ?? 0)}
                subtext={t.stocks_tested != null ? `${t.stocks_tested} tested` : undefined}
                testid="summary-trades"
              />
              <Metric
                label="WR"
                value={`${winRate.toFixed(0)}%`}
                subtext="all symbols"
                title="Win rate (all symbols) — wins ÷ (wins + losses); breakeven trades excluded"
                testid="summary-wr"
              />
              <Metric
                label="W/L/BE"
                value={
                  t.wins != null || t.losses != null || t.breakeven != null
                    ? `${t.wins ?? 0}/${t.losses ?? 0}/${t.breakeven ?? 0}`
                    : "—"
                }
                title="Wins / losses / breakeven trade counts"
                testid="summary-wlbe"
              />
              <Metric
                label="Costs"
                value={`₹${(totalCosts / 1000).toFixed(1)}K`}
                tone="error"
                subtext={costDrag}
                title="Total trading costs paid"
                testid="summary-costs"
              />
              <Metric
                label="Gross"
                value={formatPnlShared(grossPnl)}
                tone={toneFor(grossPnl)}
                title="Gross P&L before trading costs"
                testid="summary-gross"
              />
              <Metric
                label="Gross Profit"
                value={showGrossProfit ? formatPnlShared(t.gross_profit!) : "—"}
                tone={showGrossProfit ? "success" : undefined}
                title="Sum of winning trades' net P&L"
                testid="summary-gross-profit"
              />
              <Metric
                label="Gross Loss"
                // Backend gross_loss is a positive magnitude — negate for signed display.
                value={showGrossLoss ? formatPnlShared(-Math.abs(t.gross_loss!)) : "—"}
                tone={showGrossLoss ? "error" : undefined}
                title="Sum of losing trades' net P&L (backend magnitude, shown negative)"
                testid="summary-gross-loss"
              />
              <Metric
                label="Avg Win"
                value={showAvgWin ? formatPnlShared(t.avg_win!) : "—"}
                tone={showAvgWin ? "success" : undefined}
                testid="summary-avg-win"
              />
              <Metric
                label="Avg Loss"
                value={showAvgLoss ? formatPnlShared(t.avg_loss!) : "—"}
                tone={showAvgLoss ? "error" : undefined}
                testid="summary-avg-loss"
              />
              <Metric
                label="Net ÷ traded"
                value={showNetPct ? `${toneFor(t.net_pnl_pct) === "success" ? "+" : ""}${t.net_pnl_pct!.toFixed(1)}%` : "—"}
                tone={showNetPct ? toneFor(t.net_pnl_pct) : undefined}
                title="Net P&L ÷ summed traded notional — not a return on capital"
                testid="summary-net-pct"
              />
              <Metric
                label="Payoff"
                value={payoff}
                title="Payoff ratio — avg win ÷ |avg loss|"
                testid="summary-payoff"
              />
            </div>
            <Show when={t.n_signals != null && t.n_unfilled_friday != null}>
              <div
                data-testid="summary-week42-caption"
                className="px-2 py-1 text-ui-micro"
                style={{ color: palette.TEXT_MUTED }}
              >
                {`Oct 5–9 window · ${t.n_signals} signals · ${t.n_unfilled_friday} unfilled (Fri)`}
              </div>
            </Show>
          </div>
          <Show when={panelScrollCueVisible(sumOverflowing(), sumAtBottom())}>
            <div
              aria-hidden="true"
              data-testid="summary-scroll-cue"
              className="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end justify-center pb-1"
              style={{ background: `linear-gradient(to top, ${palette.BG} 15%, transparent 100%)` }}
            >
              <Text size="xs" c="dimmed">Scroll ↓</Text>
            </div>
          </Show>
          </div>
        );
      }}
    </Show>
  );
}
