import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Box, Loader, Paper, Text } from "@/ui";
import { alpha, SURFACE } from "@/ui/palette";
import { IconChevronRight } from "@/components/common/Icons";
import { formatNumberIN, formatPercentage, formatTimeOnlyIst } from "@/utils/ui-helpers";
import {
  BREADTH_MIN_COVERAGE,
  computeMarketBreadth,
  type MarketBreadth,
} from "./marketBreadth";

const DASH = "—";
export const BREADTH_SCROLL_STEP_PX = 160;
/** The cue overlay is `w-8`; keep that much scroll content clear of it. */
export const BREADTH_CUE_RESERVE_PX = 32;

/** A cue is only honest while there is still content to the right. */
export function shouldShowBreadthScrollCue(
  scrollWidth: number,
  clientWidth: number,
  scrollLeft: number,
): boolean {
  if (clientWidth <= 0) return false;
  return scrollWidth > clientWidth + 1 && scrollLeft + clientWidth < scrollWidth - 1;
}

const countText = (value: number | null | undefined): string =>
  value == null || !Number.isFinite(value) ? DASH : formatNumberIN(value);

/** Low-coverage sentence shared by the strip warning and the cluster title. */
export function breadthCoverageNote(b: MarketBreadth): string | null {
  const thin: string[] = [];
  if (!b.changeCoverage.reliable) thin.push(`day change ${b.changeCoverage.covered}/${b.changeCoverage.total}`);
  if (!b.high52Coverage.reliable) thin.push(`52W highs ${b.high52Coverage.covered}/${b.high52Coverage.total}`);
  if (!b.low52Coverage.reliable) thin.push(`52W lows ${b.low52Coverage.covered}/${b.low52Coverage.total}`);
  if (!b.volumeCoverage.reliable) thin.push(`volume ${b.volumeCoverage.covered}/${b.volumeCoverage.total}`);
  return thin.length > 0
    ? `Low field coverage: ${thin.join("; ")} (need ≥${Math.round(BREADTH_MIN_COVERAGE * 100)}%) — affected stats show ${DASH}`
    : null;
}

const timeText = (asOf: string | null | undefined): string =>
  asOf ? formatTimeOnlyIst(asOf) : DASH;

/**
 * Command-bar cluster forms (UX plan §8.3): the full short form at wide
 * widths, the compact arrow form below it. Pure over the same
 * `computeMarketBreadth` output the strip renders — no second computation.
 */
export type BreadthClusterForm = "full" | "compact" | "counts";

export function formatBreadthCluster(
  b: MarketBreadth,
  asOf: string | null | undefined,
  form: BreadthClusterForm,
): string {
  const time = timeText(asOf);
  if (form === "counts") {
    return `${countText(b.advances)}▲ ${countText(b.declines)}▼`;
  }
  if (form === "compact") {
    return `${countText(b.advances)}▲ ${countText(b.declines)}▼ · NH ${countText(b.newHighs)} · NL ${countText(b.newLows)} · ${time}`;
  }
  return `Adv ${countText(b.advances)} · Dec ${countText(b.declines)} · NewH ${countText(b.newHighs)} · NewL ${countText(b.newLows)} · Med ${formatPercentage(b.medianChange)} · ${time}`;
}

/**
 * Status-bar breadth string (<1024px, where the command bar hides the
 * cluster). Measured at 390px the §8.3 rows-inclusive string truncates the
 * time, so the segment is the loaded-row count (the toolbar count pill
 * hides below 640px — this is where the count lives at phone width). The
 * count is labelled (`4 rows`): a bare `4 ·` reads as a stray fragment.
 */
export function formatBreadthStatus(b: MarketBreadth, asOf: string | null | undefined): string {
  const rows =
    b.loadedRows === 1 ? "1 row" : `${countText(b.loadedRows)} rows`;
  return `${countText(b.advances)}▲ ${countText(b.declines)}▼ · NH ${countText(b.newHighs)} · NL ${countText(b.newLows)} · ${rows} · ${timeText(asOf)}`;
}

/** The full sentence carried by cluster/status `title` attributes (UX §8.3 M15). */
export function breadthTitleSentence(
  b: MarketBreadth,
  asOf: string | null | undefined,
  filtered?: boolean,
): string {
  const note = breadthCoverageNote(b);
  return [
    `Advances ${countText(b.advances)}`,
    `Declines ${countText(b.declines)}`,
    `Unchanged ${countText(b.unchanged)}`,
    `New highs ${countText(b.newHighs)}`,
    `New lows ${countText(b.newLows)}`,
    `Avg ${formatPercentage(b.avgChange)}`,
    `Median ${formatPercentage(b.medianChange)}`,
    `Up volume ${countText(b.upVolumeCount)}`,
    `Down volume ${countText(b.downVolumeCount)}`,
    `Rows ${countText(b.loadedRows)}${b.etfsExcluded > 0 ? ` (${b.etfsExcluded} ETFs excluded)` : ""}`,
    `as of ${timeText(asOf)}`,
    ...(filtered ? ["Whole market"] : []),
    ...(note ? [note] : []),
  ].join(" · ");
}

function BreadthStat(props: {
  label: string;
  value: string;
  testId: string;
  tone?: "success" | "error" | "dimmed";
  hint?: string;
}) {
  return (
    <Box className="flex flex-col flex-shrink-0 gap-0.5" title={props.hint}>
      <Text size="xs" c="dimmed" className="leading-none">
        {props.label}
      </Text>
      <Text
        size="xs"
        fw={600}
        c={props.tone}
        className="font-mono tabular-nums leading-none"
        data-testid={props.testId}
      >
        {props.value}
      </Text>
    </Box>
  );
}

export interface MarketBreadthStripProps {
  /**
   * Backend aggregates breadth payload (`snapshot.aggregates.breadth`),
   * computed server-side over the full pre-filter snapshot. Absent renders
   * the honest empty state — rows are never recomputed client-side.
   */
  breadth?: unknown;
  /** Snapshot timestamp from `useMarketSnapshotSolid`. */
  asOf?: string | null;
  /** A cached snapshot stays visible while refreshing; only a bare load shows the skeleton. */
  isLoading?: boolean;
  /**
   * `strip` (default) is the standalone band; `cluster` is the inline
   * command-bar form (UX plan §8.3) — same data path, one-line text, full
   * detail in the `title`. The variant is static per mount.
   */
  variant?: "strip" | "cluster";
  /** Cluster short form; ignored by the strip variant. */
  form?: BreadthClusterForm;
  /**
   * Whole-market disclosure: the breadth payload is always computed over
   * the pre-filter snapshot, so when left-rail filters are active this
   * renders a muted "Whole market" suffix (and title segment). Absent or
   * false keeps rendering identical.
   */
  filtered?: boolean;
}

/**
 * One compact strip directly under the Market toolbar. The scroll container
 * keeps all nine stats on one line at 1600 and confines overflow to itself at
 * 390 — the panel's flex column must never become page-wide scrollable.
 */
export function MarketBreadthStrip(props: MarketBreadthStripProps) {
  const breadth = createMemo(() => computeMarketBreadth(props.breadth));
  const empty = () => breadth().loadedRows === 0;
  const loading = () => props.isLoading === true && empty();
  const asOfText = () => (props.asOf ? `as of ${formatTimeOnlyIst(props.asOf)}` : `as of ${DASH}`);

  let scroller: HTMLDivElement | undefined;
  let watched: HTMLDivElement | undefined;
  let contentObserver: MutationObserver | undefined;
  let sizeObserver: ResizeObserver | undefined;
  const captureScroller = (element: unknown) => {
    scroller = element as HTMLDivElement | undefined;
  };
  const [showCue, setShowCue] = createSignal(false);
  const measure = () =>
    setShowCue(
      shouldShowBreadthScrollCue(
        scroller?.scrollWidth ?? 0,
        scroller?.clientWidth ?? 0,
        scroller?.scrollLeft ?? 0,
      ),
    );

  // The scroller only exists after rows load, so observation must follow the
  // element instead of being installed once at mount.
  const watchScroller = () => {
    contentObserver?.disconnect();
    sizeObserver?.disconnect();
    contentObserver = undefined;
    sizeObserver = undefined;
    if (watched && watched !== scroller) watched.removeEventListener("scroll", measure);
    if (scroller && scroller !== watched) scroller.addEventListener("scroll", measure);
    watched = scroller;
    if (!scroller) return;
    if (typeof ResizeObserver !== "undefined") {
      sizeObserver = new ResizeObserver(measure);
      sizeObserver.observe(scroller);
    }
    if (typeof MutationObserver !== "undefined") {
      contentObserver = new MutationObserver(measure);
      contentObserver.observe(scroller, { childList: true, subtree: true });
    }
  };

  onMount(() => {
    measure();
    window.addEventListener("resize", measure);
    onCleanup(() => {
      window.removeEventListener("resize", measure);
      watched?.removeEventListener("scroll", measure);
      contentObserver?.disconnect();
      sizeObserver?.disconnect();
    });
  });

  createEffect(() => {
    // The memo tracks the aggregates payload: a load mounts a brand-new scroller
    // that the mount-time measurement could never see.
    void breadth();
    watchScroller();
    measure();
  });

  const scrollRight = () => {
    if (!scroller) return;
    scroller.scrollLeft = Math.min(
      scroller.scrollLeft + BREADTH_SCROLL_STEP_PX,
      scroller.scrollWidth,
    );
    measure();
  };

  const coverageNote = createMemo(() => breadthCoverageNote(breadth()));

  // Inline command-bar form: one line of short-form text, full sentence in
  // the title (UX plan §8.3). No scroller/cue — the text ellipsis-truncates
  // inside whichever band hosts it (command bar or the narrow band's
  // overflow-hidden Paper), never a second surface here.
  if (props.variant === "cluster") {
    const clusterText = () =>
      formatBreadthCluster(breadth(), props.asOf, props.form ?? "compact");
    return (
      <Box
        data-testid="market-breadth"
        role="region"
        aria-label="Market breadth from snapshot aggregates"
        title={breadthTitleSentence(breadth(), props.asOf, props.filtered)}
        className="flex items-center min-w-0 whitespace-nowrap"
      >
        <Show
          when={loading()}
          fallback={
            <Show
              when={!empty()}
              fallback={
                <Text size="xs" c="dimmed" data-testid="market-breadth-empty-text">
                  Breadth —
                </Text>
              }
            >
              <Text
                size="xs"
                className="min-w-0 truncate font-mono tabular-nums leading-none"
                data-testid="market-breadth-cluster-text"
              >
                {clusterText()}
              </Text>
            </Show>
          }
        >
          <Box data-testid="market-breadth-loading" className="flex items-center gap-2 min-w-0">
            <Loader size={12} />
            <Text size="xs" c="dimmed">
              Loading breadth…
            </Text>
          </Box>
        </Show>
        <Show when={props.filtered && !loading()}>
          <Text
            size="xs"
            c="dimmed"
            className="ml-2 flex-shrink-0 whitespace-nowrap leading-none"
            data-testid="market-breadth-whole-market"
          >
            Whole market
          </Text>
        </Show>
      </Box>
    );
  }

  return (
    <Paper
      elevation={0}
      data-testid="market-breadth"
      role="region"
      aria-label="Market breadth from snapshot aggregates"
      className="flex items-center gap-2 px-2 py-1 border border-fin-border rounded-sm bg-fin-surface flex-shrink-0 min-w-0 overflow-hidden"
    >
      <Show when={loading()} fallback={
        <Show when={!empty()} fallback={
          <Box data-testid="market-breadth-empty" className="flex items-center gap-2 min-w-0">
            <Text size="xs" c="dimmed">Breadth</Text>
            <Show when={props.filtered}>
              <Text size="xs" c="dimmed" className="flex-shrink-0 whitespace-nowrap" data-testid="market-breadth-whole-market">
                Whole market
              </Text>
            </Show>
            <Text size="xs" c="dimmed" data-testid="market-breadth-empty-text">
              No rows loaded — breadth unavailable
            </Text>
          </Box>
        }>
          <Box
            className="relative flex min-w-0 flex-1 items-center"
            style={showCue() ? { "padding-right": `${BREADTH_CUE_RESERVE_PX}px` } : undefined}
          >
            <Box
              ref={captureScroller}
              // The one keyboard stop for the scroll region: arrow keys scroll
              // the stats when it is focused (the cue button stays a pointer
              // accelerator, hence its tabIndex={-1} below).
              tabIndex={0}
              role="group"
              aria-label="Market breadth statistics"
              className="flex items-center gap-3 min-w-0 flex-1 overflow-x-auto whitespace-nowrap max-[899px]:gap-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
              style={showCue() ? { "padding-right": `${BREADTH_CUE_RESERVE_PX}px` } : undefined}
            >
            <Text size="xs" fw={700} tt="uppercase" c="dimmed" className="flex-shrink-0 leading-none">
              Breadth
            </Text>
            <Show when={props.filtered}>
              <Text size="xs" c="dimmed" className="flex-shrink-0 whitespace-nowrap leading-none" data-testid="market-breadth-whole-market">
                Whole market
              </Text>
            </Show>
            <BreadthStat
              label="Adv"
              testId="market-breadth-advances"
              value={countText(breadth().advances)}
              tone="success"
              hint="Loaded rows with a positive day change"
            />
            <BreadthStat
              label="Dec"
              testId="market-breadth-declines"
              value={countText(breadth().declines)}
              tone="error"
              hint="Loaded rows with a negative day change"
            />
            <BreadthStat
              label="Unch"
              testId="market-breadth-unchanged"
              value={countText(breadth().unchanged)}
              tone="dimmed"
              hint="Loaded rows with no signed move (including missing change)"
            />
            <BreadthStat
              label="New highs"
              testId="market-breadth-new-highs"
              value={countText(breadth().newHighs)}
              tone="success"
              hint="Session high reached 52W high (snapshot session)"
            />
            <BreadthStat
              label="New lows"
              testId="market-breadth-new-lows"
              value={countText(breadth().newLows)}
              tone="error"
              hint="Session low reached 52W low (snapshot session)"
            />
            <BreadthStat
              label="Avg"
              testId="market-breadth-avg"
              value={formatPercentage(breadth().avgChange)}
            />
            <BreadthStat
              label="Median"
              testId="market-breadth-median"
              value={formatPercentage(breadth().medianChange)}
            />
            <BreadthStat
              label="Up vol"
              testId="market-breadth-up-volume"
              value={countText(breadth().upVolumeCount)}
              tone="success"
              hint="Count of advancing names with volume ≥ average (not summed volume)"
            />
            <BreadthStat
              label="Down vol"
              testId="market-breadth-down-volume"
              value={countText(breadth().downVolumeCount)}
              tone="error"
              hint="Count of declining names with volume ≥ average (not summed volume)"
            />
            <Box className="flex flex-col flex-shrink-0 gap-0.5">
              <Text size="xs" c="dimmed" className="leading-none">Rows</Text>
              <Text
                size="xs"
                className="font-mono tabular-nums leading-none"
                data-testid="market-breadth-rows"
              >
                {countText(breadth().loadedRows)}
                <Show when={breadth().etfsExcluded > 0}>
                  {` (${breadth().etfsExcluded} ETF${breadth().etfsExcluded === 1 ? "" : "s"} excluded)`}
                </Show>
              </Text>
            </Box>
            <Text
              size="xs"
              c="dimmed"
              className="flex-shrink-0 whitespace-nowrap"
              data-testid="market-breadth-as-of"
            >
              {asOfText()}
            </Text>
            <Show when={coverageNote()}>
              {(note) => (
                <Text
                  size="xs"
                  c="warning"
                  className="flex-shrink-0 whitespace-nowrap"
                  data-testid="market-breadth-coverage"
                  title={note()}
                >
                  Coverage: {note()}
                </Text>
              )}
            </Show>
            </Box>
            <Show when={showCue()}>
              <div
                className="pointer-events-none absolute inset-y-0 right-0 flex w-8 items-center justify-end rounded-sm"
                style={{ background: `linear-gradient(to right, ${alpha(SURFACE, 0)}, ${SURFACE})` }}
              >
                <button
                  type="button"
                  aria-label="Scroll breadth stats"
                  data-testid="market-breadth-scroll"
                  // The focusable scroller above is the one tab stop; the cue must not add a second one.
                  tabIndex={-1}
                  className="pointer-events-auto flex size-6 items-center justify-center rounded-sm text-fin-text hover:text-fin-primary"
                  onClick={scrollRight}
                >
                  <IconChevronRight size={14} />
                </button>
              </div>
            </Show>
          </Box>
        </Show>}>
        <Box data-testid="market-breadth-loading" className="flex items-center gap-2 min-w-0">
          <Loader size={12} />
          <Text size="xs" c="dimmed">Loading breadth…</Text>
        </Box>
      </Show>
    </Paper>
  );
}
