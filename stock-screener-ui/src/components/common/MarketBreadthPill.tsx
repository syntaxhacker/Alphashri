import { Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Box } from "@/ui";
import { TZ_IST } from "@/config/constants";
import type { MarketRow, MarketSnapshot } from "@/types/marketScreener";
import { computeMarketBreadth } from "../market/marketBreadth";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  type MarketSnapshotEntry,
} from "../window/panels/marketSnapshotHub";

export type BreadthPillBand = "positive" | "muted" | "negative";

export interface BreadthPillData {
  advances: number;
  declines: number;
  /** Advances + declines: flat and missing-change rows are in neither count. */
  denominator: number;
  /** Rounded advancing share of the denominator; bands key off this displayed value. */
  pct: number;
  band: BreadthPillBand;
}

/**
 * One denominator for both paths (`advances / (advances + declines)`, the
 * rotation breadth definition): unchanged/flat rows never dilute the share,
 * and the server and row-fallback paths cannot disagree on the same frame.
 * Bands apply to the rounded percent so the colour never contradicts the text.
 */
export function breadthPillFromCounts(
  advances: number,
  declines: number,
): BreadthPillData | null {
  if (!Number.isFinite(advances) || !Number.isFinite(declines)) return null;
  const adv = Math.max(0, Math.trunc(advances));
  const dec = Math.max(0, Math.trunc(declines));
  const denominator = adv + dec;
  if (denominator === 0) return null;
  const pct = Math.round((adv / denominator) * 100);
  return {
    advances: adv,
    declines: dec,
    denominator,
    pct,
    band: pct > 55 ? "positive" : pct < 45 ? "negative" : "muted",
  };
}

function countsFromRows(rows: readonly MarketRow[]): { advances: number; declines: number } {
  let advances = 0;
  let declines = 0;
  for (const row of rows) {
    // Mirror the server eligible set (`snapshot.py` `_breadth`): ETFs excluded.
    if (row.etf) continue;
    const change = row.change;
    if (typeof change !== "number" || !Number.isFinite(change)) continue;
    if (change > 0) advances += 1;
    else if (change < 0) declines += 1;
  }
  return { advances, declines };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Server aggregates (pre-gate, computed once) win whenever the payload carries
 * them — including their reliability gate: null counts stay hidden rather than
 * falling back to thin rows. The row fallback only covers payloads without
 * aggregates at all (legacy frames and the sessionStorage instant paint,
 * whose cached shape drops the aggregates block).
 */
export function breadthPillFromSnapshot(
  snapshot: MarketSnapshot | null | undefined,
): BreadthPillData | null {
  if (!snapshot) return null;
  const breadth = snapshot.aggregates?.breadth;
  if (isRecord(breadth)) {
    const parsed = computeMarketBreadth(breadth);
    return parsed.advances == null || parsed.declines == null
      ? null
      : breadthPillFromCounts(parsed.advances, parsed.declines);
  }
  const { advances, declines } = countsFromRows(snapshot.rows ?? []);
  return breadthPillFromCounts(advances, declines);
}

function updatedIst(asOf: string | null | undefined): string | null {
  if (!asOf) return null;
  const date = new Date(asOf);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      timeZone: TZ_IST,
    }).format(date);
  } catch {
    return null;
  }
}

export function formatBreadthPillTitle(
  data: BreadthPillData,
  asOf: string | null | undefined,
  stale = false,
): string {
  const base = `Market breadth: ${data.advances} advancing of ${data.denominator}`;
  const updated = updatedIst(asOf);
  const stamp = updated ? ` · updated ${updated}` : "";
  // The snapshot carries an authoritative stale verdict; a timestamp alone
  // reads as live, so an aged frame says so instead of hiding behind HH:MM:SS.
  return `${base}${stamp}${stale ? " · stale" : ""}`;
}

const BAND_CLASS: Record<BreadthPillBand, string> = {
  positive: "text-fin-positive",
  muted: "text-fin-text-muted",
  negative: "text-fin-negative",
};

export interface MarketBreadthPillProps {
  /** Defaults to `market-breadth-pill`; the mobile drawer passes its suffixed id. */
  testId?: string;
}

/**
 * Compact advancing-share pill for the app header, fed by the shared
 * `all_equity` snapshot hub (no fetch of its own). Renders nothing until a
 * usable snapshot exists, so first load and empty frames leave no placeholder.
 */
export function MarketBreadthPill(props: MarketBreadthPillProps) {
  const [entry, setEntry] = createSignal<MarketSnapshotEntry | null>(null);
  let acquired: MarketSnapshotEntry | null = null;
  onMount(() => {
    acquired = acquireMarketSnapshot("all_equity");
    setEntry(acquired);
  });
  onCleanup(() => {
    releaseMarketSnapshot(acquired);
    acquired = null;
  });

  const data = createMemo(() => {
    const current = entry();
    return current ? breadthPillFromSnapshot(current.hook.snapshot()) : null;
  });
  const asOf = createMemo(() => {
    const current = entry();
    return current ? (current.hook.asOf() ?? current.hook.snapshot()?.asOf ?? null) : null;
  });
  const stale = createMemo(() => entry()?.hook.stale() ?? false);

  return (
    <Show when={data()}>
      {(pill) => {
        const title = () => formatBreadthPillTitle(pill(), asOf(), stale());
        return (
          // aria-label is prohibited on a generic span (axe aria-prohibited-attr); sr-only text carries the summary instead.
          <Box
            component="span"
            data-testid={props.testId ?? "market-breadth-pill"}
            data-band={pill().band}
            title={title()}
            className={`inline-flex items-center self-start whitespace-nowrap rounded-full border border-fin-border bg-fin-surface px-2 py-1 font-mono text-ui-micro tabular-nums leading-none ${BAND_CLASS[pill().band]}`}
          >
            <span className="sr-only">{title()}</span>
            <span aria-hidden="true">{`${pill().pct >= 50 ? "▲" : "▼"} ${pill().pct}% advancing`}</span>
          </Box>
        );
      }}
    </Show>
  );
}
