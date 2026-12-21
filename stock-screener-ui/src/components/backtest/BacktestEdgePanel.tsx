// BacktestEdgePanel — edge right-rail panel for the selected symbol.
// Dense rule-based edge breakdown: time of day, weekday and hold duration as
// diverging bars, side counts as header chips, exit families as one stacked
// mix bar. Every row is 16px and every section caps at four rows so the whole
// panel fits a 520px rail body without scrolling.
import { For, Show, Switch, Match, createMemo, createSignal } from "solid-js";
import { Text, Box } from "@/ui";
import * as palette from "@/ui/palette";
import type { Trade } from "../../types/backtest";
import { filterTrades, type TradeFilters } from "./tradeFilters";
import {
  backendEdgeBuckets,
  bestBucket,
  bestWorstBySymbol,
  EDGE_ALIASES,
  exitMixShares,
  exitMixFromStats,
  exitReasonEdge,
  holdEdge,
  hourEdge,
  sameEdgeBuckets,
  sideEdge,
  weekdayEdge,
  winRate,
  worstBucket,
  type EdgeBucket,
  type ExitMixEntry,
} from "./edgeAnalytics";
import type { BacktestStats, PooledRawTrade } from "../../types/backtest";
import { formatPf } from "./BacktestSummary";

// The rail can be 320px wide; every fixed cell below must be able to shrink to
// its declared width instead of pushing the row past the panel (flex items
// default to min-width:auto = min-content, which a nowrap label would inflate).
const ELLIPSIS = {
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "white-space": "nowrap",
} as const;
const WRAP_ANYWHERE = { "overflow-wrap": "anywhere" } as const;
const TABULAR = { "font-variant-numeric": "tabular-nums" } as const;

/** One 16px bucket row: label 56 · bar flex · ₹ 56 · n 24 · WR 32. */
const ROW_HEIGHT = "16px";
const ROWS_PER_SECTION = 4;

/**
 * The 8px bar track is SURFACE_ALT on SURFACE (1.16:1), which is a tint, not a
 * boundary. A 1px inset BORDER_CONTROL edge is 3.19:1 on the track, so the bar
 * keeps a visible frame even when its fill is short or zero.
 */
const TRACK_EDGE = {
  "box-shadow": `inset 0 0 0 1px ${palette.BORDER_CONTROL}`,
} as const;

/**
 * Shallow slice identity: the parent may hand a fresh array of the same trades
 * on every store tick. Downstream memos must see one identity for that slice.
 */
const sameTradeSlice = (a: readonly Trade[], b: readonly Trade[]): boolean =>
  a === b || (a.length === b.length && a.every((t, i) => t === b[i]));

/**
 * Categorical exit-family inks, taken from the visualisation ramp so they stay
 * disjoint from the POSITIVE/NEGATIVE pair the mean-P&L bars use: a TP segment
 * must not read as "profit colour" or an SL segment as "loss colour".
 */
const MIX_COLORS: Record<string, string> = {
  TP: palette.VIZ_CATEGORICAL[0],
  SL: palette.VIZ_CATEGORICAL[1],
  EOD: palette.VIZ_CATEGORICAL[9],
  "Trailing stop": palette.VIZ_CATEGORICAL[6],
  "Max hold": palette.VIZ_CATEGORICAL[3],
};
const MIX_FALLBACK = palette.VIZ_CATEGORICAL[4];

/** Signed ₹ amount: `+₹10`, `₹-10`, and a neutral `₹0` (no fake plus sign). */
const fmtInr = (n: number): string => `${n > 0 ? "+" : ""}₹${n.toFixed(0)}`;

/** Short win-rate cell: `58%`, or a dash when the split is unknowable. */
const wrPct = (b: EdgeBucket): string => {
  const wr = winRate(b);
  return wr === null ? "—" : `${wr.toFixed(0)}%`;
};

/** Long win-rate text for titles and insight notes. */
const fmtWr = (b: EdgeBucket): string => `WR ${wrPct(b)}`;

function Row(props: { b: EdgeBucket; maxAbs: number }) {
  const positive = () => props.b.netPnl > 0;
  const negative = () => props.b.netPnl < 0;
  const tone = () => (positive() ? palette.POSITIVE : negative() ? palette.NEGATIVE : "dimmed");
  const width = () =>
    props.b.netPnl === 0 || props.maxAbs <= 0
      ? 0
      : Math.max(2, (Math.abs(props.b.netPnl) / props.maxAbs) * 50);
  const countText = () => (props.b.count !== undefined ? `${props.b.count} trades` : "trades unknown");
  const metaText = () =>
    [
      props.b.profitFactor !== undefined ? `PF ${formatPf(props.b.profitFactor)}` : null,
      props.b.expectancy !== undefined
        ? `Exp ${props.b.expectancy >= 0 ? "+" : ""}₹${props.b.expectancy.toFixed(0)}/trade`
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  const title = () =>
    `${props.b.label}: ${countText()} · ${fmtWr(props.b)} · ${fmtInr(props.b.netPnl)}${metaText() ? ` · ${metaText()}` : ""}`;
  return (
    <Box
      title={title()}
      data-testid={`edge-row-${props.b.key}`}
      role="group"
      aria-label={title()}
      tabIndex={0}
      className="focus-visible:outline-1 focus-visible:outline-offset-[-1px] focus-visible:outline-fin-primary"
      style={{ height: ROW_HEIGHT, "min-width": 0 }}
    >
      <Box className="flex items-center" style={{ height: ROW_HEIGHT, "min-width": 0, gap: "4px" }}>
        <Text
          size="xs"
          c="dimmed"
          style={{ flex: "0 0 56px", width: "56px", "min-width": 0, "line-height": ROW_HEIGHT, ...ELLIPSIS }}
        >
          {props.b.label}
        </Text>
        <div
          class="relative flex-1 overflow-hidden"
          style={{ height: "8px", "min-width": 0, "background-color": palette.SURFACE_ALT, "border-radius": "1px", ...TRACK_EDGE }}
        >
          {/* Zero baseline: neutral BORDER_CONTROL (3.19:1 on the track), not
              the old BROWN hairline (1.28:1) that read as "no data". */}
          <div
            style={{ position: "absolute", top: 0, bottom: 0, left: "50%", width: "1px", "background-color": palette.BORDER_CONTROL }}
          />
          <div
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              "border-radius": "1px",
              "background-color": tone() === "dimmed" ? palette.BROWN : tone(),
              ...(negative() ? { right: "50%", width: `${width()}%` } : { left: "50%", width: `${width()}%` }),
            }}
          />
        </div>
        <Text
          size="xs"
          c={tone()}
          style={{ flex: "0 0 56px", width: "56px", "min-width": 0, "text-align": "right", "line-height": ROW_HEIGHT, ...TABULAR, ...ELLIPSIS }}
        >
          {fmtInr(props.b.netPnl)}
        </Text>
        <Text
          size="xs"
          c="dimmed"
          style={{ flex: "0 0 24px", width: "24px", "min-width": 0, "text-align": "right", "line-height": ROW_HEIGHT, ...TABULAR, ...ELLIPSIS }}
        >
          {props.b.count !== undefined ? `${props.b.count}t` : "?"}
        </Text>
        <Text
          size="xs"
          c="dimmed"
          style={{ flex: "0 0 32px", width: "32px", "min-width": 0, "text-align": "right", "line-height": ROW_HEIGHT, ...TABULAR, ...ELLIPSIS }}
        >
          {wrPct(props.b)}
        </Text>
      </Box>
    </Box>
  );
}

function Section(props: { title: string; buckets: EdgeBucket[]; note?: string; best?: EdgeBucket | null; worst?: EdgeBucket | null }) {
  const [expanded, setExpanded] = createSignal(false);
  const slug = () => props.title.toLowerCase().replace(/\s+/g, "-");
  // Scale is printed once in the title, so rows can drop their own axis hints.
  // A memo keeps the O(buckets) scan from running once per rendered row.
  const maxAbs = createMemo(() => Math.max(0, ...props.buckets.map((b) => Math.abs(b.netPnl))));
  const shown = createMemo(() =>
    expanded() ? props.buckets : props.buckets.slice(0, ROWS_PER_SECTION),
  );
  const hidden = createMemo(() => Math.max(0, props.buckets.length - ROWS_PER_SECTION));
  return (
    <Show when={props.buckets.length > 0}>
      <Box
        style={{ "margin-bottom": "4px", "min-width": 0 }}
        data-testid={`edge-section-${slug()}`}
      >
        <Text
          size="xs"
          fw={600}
          c="dimmed"
          title={props.note}
          style={{
            display: "block",
            "margin-bottom": "2px",
            "line-height": "1.2",
            "text-transform": "none",
            "letter-spacing": "normal",
            ...ELLIPSIS,
          }}
        >
          {props.title}{" "}
          <Text
            span
            size="xs"
            c="dimmed"
            fw={400}
            title="Bar scale: the largest absolute bucket P&L"
            style={TABULAR}
          >{`scale ±₹${maxAbs().toFixed(0)}`}</Text>
          <Show when={props.best}>
            {(b) => (
              <Text span size="xs" c="dimmed" fw={400} data-testid="edge-insight-best" style={TABULAR}>
                {` · ▲${b().label}`}
              </Text>
            )}
          </Show>
          <Show when={props.worst}>
            {(b) => (
              <Text span size="xs" c="dimmed" fw={400} data-testid="edge-insight-worst" style={TABULAR}>
                {` · ▼${b().label}`}
              </Text>
            )}
          </Show>
        </Text>
        <For each={shown()}>{(b) => <Row b={b} maxAbs={maxAbs()} />}</For>
        <Show when={hidden() > 0}>
          <button
            type="button"
            onClick={() => setExpanded(!expanded())}
            data-testid={`edge-section-more-${slug()}`}
            class="text-ui-micro"
            style={{
              height: "24px",
              "min-height": "24px",
              display: "inline-flex",
              "align-items": "center",
              padding: "0",
              border: "none",
              background: "none",
              cursor: "pointer",
              "line-height": "12px",
              color: palette.TEXT_MUTED,
            }}
          >
            {expanded() ? "less" : `${hidden()} more`}
          </button>
        </Show>
      </Box>
    </Show>
  );
}

interface SideChip {
  label: string;
  count?: number;
  netPnl: number;
}

export function BacktestEdgePanel(props: {
  symbol?: string;
  trades: Trade[];
  filters?: TradeFilters;
  /** Backend canonical edge buckets (`stats.edge`); used only on the unfiltered payload. */
  stats?: BacktestStats | null;
  /**
   * Explicit provenance of `stats` when the caller knows it. Absent, the panel
   * only trusts `stats.trades` for scope notices and labels the source "stats".
   */
  statsScope?: "symbol" | "run";
  /** Pooled raw trades across symbols (best/worst by symbol, kept as a header tooltip). */
  pooledTrades?: readonly PooledRawTrade[];
}) {
  // The parent re-creates the trades array on unrelated store ticks; collapse
  // those to the previous slice so filtering and buckets stay cached.
  const tradeSlice = createMemo(() => props.trades ?? [], undefined, { equals: sameTradeSlice });
  const active = createMemo(() =>
    props.filters ? filterTrades(tradeSlice(), props.filters) : tradeSlice(),
  );
  const unfiltered = createMemo(() => {
    const f = props.filters;
    return !f || (f.side === "ALL" && f.result === "ALL" && f.reason === "ALL");
  });
  const backend = (aliases: readonly string[]) =>
    unfiltered() ? backendEdgeBuckets(props.stats ?? undefined, aliases) : null;
  // Content equality keeps `<For>` rows mounted when a recompute yields the
  // same buckets (backend stats identity churn, equal filter selections).
  const bucketMemo = (compute: () => EdgeBucket[]) =>
    createMemo(compute, undefined, { equals: sameEdgeBuckets });
  const hours = bucketMemo(() => backend(EDGE_ALIASES.hour) ?? hourEdge(active()));
  const sides = bucketMemo(() => backend(EDGE_ALIASES.side) ?? sideEdge(active()));
  const weekdays = bucketMemo(() => backend(EDGE_ALIASES.weekday) ?? weekdayEdge(active()));
  const holds = bucketMemo(() => backend(EDGE_ALIASES.hold) ?? holdEdge(active()));
  const reasons = bucketMemo(() => backend(EDGE_ALIASES.exitReason) ?? exitReasonEdge(active()));

  const statsCount = createMemo(() => {
    const s = props.stats as Record<string, unknown> | null | undefined;
    const n = Number(s?.trades ?? s?.total_trades);
    return Number.isFinite(n) ? n : undefined;
  });
  // U09 scope honesty: when the caller names the scope we print it; otherwise we
  // only claim a mismatch from the stats' own trade count (summing a dimension's
  // buckets is not provenance: hour buckets drop undated trades). Exact
  // per-symbol vs run provenance still has to come from BacktestPage.
  const scopeNotice = createMemo<"run" | "mismatch" | null>(() => {
    if (!unfiltered() || !props.stats) return null;
    if (props.statsScope === "run") return "run";
    if (props.statsScope === "symbol") return null;
    const n = statsCount();
    return n !== undefined && n > 0 && n !== active().length ? "mismatch" : null;
  });

  // A trade without a finite net is unknown, not zero: skip it instead of
  // letting Number(null) poison the header sum to ₹NaN.
  const total = createMemo(() =>
    active().reduce((s, t) => (Number.isFinite(t.net_pnl) ? s + t.net_pnl : s), 0),
  );
  // The bucket rows may use canonical (cost-inclusive or gross) net from the
  // backend, so the header prefers the same source when it demonstrably covers
  // this trade set; otherwise it prints the stored net of the listed trades.
  const statsNet = createMemo(() => {
    if (!unfiltered() || props.statsScope === "run") return null;
    const s = props.stats as Record<string, unknown> | null | undefined;
    if (!s || statsCount() !== active().length) return null;
    const net = Number(s.net_pnl);
    if (!Number.isFinite(net)) return null;
    return { net, costs: s.include_costs !== false };
  });
  const headerNet = createMemo(() => statsNet()?.net ?? total());
  const headerLabel = () => (statsNet() && !statsNet()!.costs ? "gross" : "net");
  const headerWr = createMemo<number | null>(() => {
    const s = statsNet();
    if (s) {
      const raw = (props.stats as Record<string, unknown>).win_rate;
      const n = Number(raw);
      if (raw != null && Number.isFinite(n)) return n;
    }
    let wins = 0;
    let losses = 0;
    let breakeven = 0;
    for (const t of active()) {
      const p = Number(t.net_pnl);
      if (!Number.isFinite(p)) continue;
      if (p > 0) wins += 1;
      else if (p < 0) losses += 1;
      else breakeven += 1;
    }
    return winRate({ key: "all", label: "All", count: active().length, wins, losses, breakeven, netPnl: total() });
  });
  const headerWrText = () => (headerWr() === null ? "WR —" : `WR ${headerWr()!.toFixed(0)}%`);

  // Side counts become two header chips; per-side net stays in their tooltip.
  const sideChips = createMemo<SideChip[]>(() => {
    const buckets = sides();
    const find = (re: RegExp) => buckets.find((b) => re.test(`${b.key} ${b.label}`));
    const mk = (label: string, b: EdgeBucket | undefined): SideChip | null =>
      b ? { label, count: b.count, netPnl: b.netPnl } : null;
    return [mk("Long", find(/long/i)), mk("Short", find(/short/i))].filter(
      (c): c is SideChip => c !== null,
    );
  });
  const sideChipsTitle = () =>
    sideChips()
      .map((c) => `${c.label} ${fmtInr(c.netPnl)} (${c.count ?? "?"} trades)`)
      .join(" · ");

  const best = createMemo(() => bestBucket(hours()));
  const worst = createMemo(() => worstBucket(hours()));
  const fmtBucket = (b: EdgeBucket | null) =>
    b ? `${b.label} (${fmtInr(b.netPnl)}, ${fmtWr(b)}, ${b.count ?? "?"} trades)` : "—";
  const hourNote = () => {
    const parts = [
      best() ? `Best ${fmtBucket(best())}` : null,
      worst() ? `Worst ${fmtBucket(worst())}` : null,
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : undefined;
  };

  // Best/worst symbol contributor is kept as the header tooltip (no extra line).
  const symbolBestWorst = createMemo(() => bestWorstBySymbol(props.pooledTrades ?? []));
  const headerTitle = () => {
    const { best: b, worst: w } = symbolBestWorst();
    const parts = [
      b ? `Best by symbol: ${b.symbol} (${fmtInr(b.netPnl)}, ${b.count} trades)` : null,
      w ? `Worst by symbol: ${w.symbol} (${fmtInr(w.netPnl)}, ${w.count} trades)` : null,
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : undefined;
  };

  // Exit reason is one stacked mix bar. Unfiltered it is the canonical stats mix;
  // under filters it falls back to the filtered buckets so the data stays visible.
  const exitsLabel = () =>
    props.statsScope === "run" ? "Exits (run)" : props.statsScope === "symbol" ? "Exits (symbol)" : "Exits";
  const exitMix = createMemo<ExitMixEntry[] | null>(() => {
    if (unfiltered()) {
      return exitMixFromStats((props.stats ?? undefined) as { exits?: unknown } | undefined);
    }
    const rows = reasons()
      .map((b) => ({ label: b.label, count: b.count ?? 0 }))
      .filter((r) => r.count > 0)
      .sort((a, b) => b.count - a.count);
    return rows.length ? rows : null;
  });
  const mixSegments = createMemo(() => exitMixShares(exitMix()));
  const mixCounts = () => (exitMix() ?? []).map((m) => `${m.label} ${m.count}`).join(" · ");
  const mixScope = () => (unfiltered() ? exitsLabel() : "Exits (filtered)");
  const mixText = () => `${mixScope()}: ${mixCounts()}`;
  const mixColor = (label: string) => MIX_COLORS[label] ?? MIX_FALLBACK;

  return (
    <Switch>
      <Match when={!props.trades || props.trades.length === 0}>
        <Box className="p-2 min-w-0" data-testid="edge-empty">
          <Text size="xs" c="dimmed" style={WRAP_ANYWHERE}>Select a symbol with trades to see its edge profile.</Text>
        </Box>
      </Match>
      <Match when={active().length === 0}>
        <Box className="p-2 min-w-0" data-testid="edge-filtered-empty">
          <Text size="xs" c="dimmed" style={WRAP_ANYWHERE}>No trades match the current filters.</Text>
        </Box>
      </Match>
      <Match when={true}>
        <Box
          className="p-2 min-w-0 w-full focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
          data-testid="edge-panel"
          role="region"
          aria-label="Edge profile"
          tabIndex={0}
        >
          {/* One 16px header line: symbol · trades · net · WR, then side chips. */}
          <Box
            className="flex items-center"
            style={{ height: "16px", "min-width": 0, gap: "4px" }}
            data-testid="edge-header"
            title={headerTitle()}
          >
            <Text
              size="xs"
              c="dimmed"
              style={{ flex: "1 1 auto", "min-width": 0, "line-height": ROW_HEIGHT, ...TABULAR, ...ELLIPSIS }}
            >
              {props.symbol ?? "—"} · {active().length} trades · {headerLabel()}{" "}
              <Text
                span
                size="xs"
                c={headerNet() > 0 ? palette.POSITIVE : headerNet() < 0 ? palette.NEGATIVE : "dimmed"}
                fw={700}
              >
                {fmtInr(headerNet())}
              </Text>
              {" · "}
              {headerWrText()}
            </Text>
            <Show when={sideChips().length > 0}>
              <Box
                style={{ "margin-left": "auto", display: "flex", "align-items": "center", gap: "2px", flex: "0 0 auto" }}
                data-testid="edge-side-chips"
                role="group"
                aria-label={`Side counts: ${sideChips().map((c) => `${c.label} ${c.count ?? "?"}`).join(", ")}`}
                title={sideChipsTitle()}
              >
                <For each={sideChips()}>
                  {(c, i) => (
                    <>
                      <Show when={i() > 0}>
                        <Text span size="xs" c="dimmed" style={{ "line-height": ROW_HEIGHT }}>·</Text>
                      </Show>
                      <span
                        title={`${c.label}: ${c.count ?? "?"} trades · ${fmtInr(c.netPnl)} net`}
                        style={{
                          display: "inline-flex",
                          "align-items": "center",
                          height: "14px",
                          padding: "0 3px",
                          "border-radius": "2px",
                          "background-color": palette.SURFACE_ALT,
                        }}
                      >
                        <Text span size="xs" c="dimmed" fw={700} style={{ "line-height": 1, ...TABULAR }}>
                          {`${c.label} ${c.count ?? "?"}`}
                        </Text>
                      </span>
                    </>
                  )}
                </For>
              </Box>
            </Show>
          </Box>
          <Show when={scopeNotice()}>
            <Text
              size="xs"
              c="dimmed"
              style={{ display: "block", "margin-top": "2px", ...WRAP_ANYWHERE }}
              data-testid="edge-scope-pooled"
            >
              {scopeNotice() === "run"
                ? `Pooled run stats: header counts ${props.symbol ?? "the selected symbol"} only.`
                : `Stats cover ${statsCount()} trades; header counts ${active().length}.`}
            </Text>
          </Show>

          <Box style={{ "margin-top": "4px", "min-width": 0 }}>
            {/* One compact column key for every bucket row: the right-hand
                numbers are net ₹ / trade count / win rate, 120px wide total to
                sit exactly over the row's three numeric cells (56+4+24+4+32). */}
            <Show when={hours().length > 0 || weekdays().length > 0 || holds().length > 0}>
              <Box
                className="flex items-center"
                style={{ height: "12px", "min-width": 0, gap: "4px" }}
                data-testid="edge-columns-header"
                title="Right columns: net ₹ · trades · win rate"
              >
                <div style={{ flex: "1 1 auto", "min-width": 0 }} />
                <Text
                  size="xs"
                  c="dimmed"
                  style={{ flex: "0 0 120px", width: "120px", "text-align": "right", "line-height": "12px", ...TABULAR }}
                >
                  net · n · win
                </Text>
              </Box>
            </Show>
            <Section title="Time of day" buckets={hours()} note={hourNote()} best={best()} worst={worst()} />
            <Section title="Weekday" buckets={weekdays()} />
            <Section title="Hold" buckets={holds()} />
          </Box>

          {/* Exit families: one 8px 100% stacked bar with counts inline. */}
          <Show when={mixSegments().length > 0}>
            <Box
              className="flex items-center"
              style={{ height: "12px", "min-width": 0, gap: "4px", "margin-top": "2px" }}
              data-testid="edge-exits-mix"
              title={mixText()}
            >
              <Box
                style={{
                  flex: "1 1 auto",
                  display: "flex",
                  height: "8px",
                  "min-width": "80px",
                  overflow: "hidden",
                  "border-radius": "1px",
                  "background-color": palette.SURFACE_ALT,
                  ...TRACK_EDGE,
                }}
                data-testid="edge-exits-bar"
              >
                <For each={mixSegments()}>
                  {(m) => (
                    <div
                      style={{ width: `${m.pct}%`, "background-color": mixColor(m.label) }}
                      title={`${m.label} ${m.count}`}
                    />
                  )}
                </For>
              </Box>
              <Text
                size="xs"
                c="dimmed"
                style={{ flex: "0 1 auto", "min-width": 0, "max-width": "55%", "line-height": "12px", ...TABULAR, ...ELLIPSIS }}
              >
                {mixText()}
              </Text>
            </Box>
          </Show>
        </Box>
      </Match>
    </Switch>
  );
}
