import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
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

/**
 * Stat counts read as dashes on the empty breadth: `computeMarketBreadth`
 * reports advances/declines/unchanged as 0 there, and a fabricated zero
 * must never render (the loaded-row count itself stays a truthful 0).
 */
const statText = (b: MarketBreadth, value: number | null | undefined): string =>
  b.loadedRows <= 0 ? DASH : countText(value);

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
    return `${statText(b, b.advances)}▲ ${statText(b, b.declines)}▼`;
  }
  if (form === "compact") {
    return `${statText(b, b.advances)}▲ ${statText(b, b.declines)}▼ · NH ${statText(b, b.newHighs)} · NL ${statText(b, b.newLows)} · ${time}`;
  }
  return `Adv ${statText(b, b.advances)} · Dec ${statText(b, b.declines)} · NewH ${statText(b, b.newHighs)} · NewL ${statText(b, b.newLows)} · Med ${formatPercentage(b.medianChange)} · ${time}`;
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
  return `${statText(b, b.advances)}▲ ${statText(b, b.declines)}▼ · NH ${statText(b, b.newHighs)} · NL ${statText(b, b.newLows)} · ${rows} · ${timeText(asOf)}`;
}

/** The full sentence carried by cluster/status `title` attributes (UX §8.3 M15). */
export function breadthTitleSentence(
  b: MarketBreadth,
  asOf: string | null | undefined,
  filtered?: boolean,
): string {
  const note = breadthCoverageNote(b);
  return [
    `Advances ${statText(b, b.advances)}`,
    `Declines ${statText(b, b.declines)}`,
    `Unchanged ${statText(b, b.unchanged)}`,
    `New highs ${statText(b, b.newHighs)}`,
    `New lows ${statText(b, b.newLows)}`,
    `Avg ${formatPercentage(b.avgChange)}`,
    `Median ${formatPercentage(b.medianChange)}`,
    `Up volume ${statText(b, b.upVolumeCount)}`,
    `Down volume ${statText(b, b.downVolumeCount)}`,
    `Rows ${countText(b.loadedRows)}${b.etfsExcluded > 0 ? ` (${b.etfsExcluded} ETFs excluded)` : ""}`,
    `as of ${timeText(asOf)}`,
    ...(filtered ? ["Whole market"] : []),
    ...(note ? [note] : []),
  ].join(" · ");
}

/**
 * Clickable breadth stats. `medianSort` is emitted by the Median stat /
 * cluster Med segment and handled by the panel as a day-change sort toggle;
 * the other kinds map to panel filters (day-change bounds for
 * advancers/decliners/unchanged, session-local predicates for the rest).
 */
export type BreadthFilterKind =
  | "advancers"
  | "decliners"
  | "unchanged"
  | "newHighs"
  | "newLows"
  | "upVolume"
  | "downVolume"
  | "medianSort";

/** The breadth value a filter kind toggles on, or `null` when it has none. */
export function breadthFilterStatValue(b: MarketBreadth, kind: BreadthFilterKind): number | null {
  switch (kind) {
    case "advancers":
      return b.advances;
    case "decliners":
      return b.declines;
    case "unchanged":
      return b.unchanged;
    case "newHighs":
      return b.newHighs;
    case "newLows":
      return b.newLows;
    case "upVolume":
      return b.upVolumeCount;
    case "downVolume":
      return b.downVolumeCount;
    case "medianSort":
      return b.medianChange;
  }
}

/**
 * A stat with no usable value (null/non-finite, or the empty breadth) must
 * not be clickable into a filter the dash never explained. A genuine zero
 * stays enabled. An already-active kind stays enabled so it can be toggled
 * off even if its count later turns null.
 */
export function isBreadthFilterDisabled(
  b: MarketBreadth,
  kind: BreadthFilterKind,
  active = false,
): boolean {
  if (active) return false;
  const value = breadthFilterStatValue(b, kind);
  return b.loadedRows <= 0 || value == null || !Number.isFinite(value);
}

/**
 * Day-change bounds ride the advancers/decliners/unchanged kinds. Backend
 * bounds are inclusive, so advancers (`change > 0`) use the smallest
 * positive tick at the rail's 2-decimal display precision instead of 0
 * (which would admit flats); mirror for decliners.
 */
export const BREADTH_ADVANCER_DAY_MIN = 0.01;
export const BREADTH_DECLINER_DAY_MAX = -0.01;

export interface BreadthDayBounds {
  dayChangeMin: number | null;
  dayChangeMax: number | null;
}

export type BreadthDayBoundKind = "advancers" | "decliners" | "unchanged";

/** Session-local (touch) breadth kinds: client-side predicates, never persisted. */
export type BreadthTouchKind = "newHighs" | "newLows" | "upVolume" | "downVolume";

/**
 * Per-dimension pressed state. Day bounds, the session touch and the median
 * sort are independent filters that combine (Adv + NewH narrows rows by
 * both), so each dimension reports its own active kind — a single-valued
 * active prop made screen readers hear the losing dimension as unpressed
 * while its predicate was narrowing the rows (click-all QA DEFECT A).
 */
export interface BreadthActiveKinds {
  activeDayKind?: BreadthDayBoundKind | null;
  activeTouchKind?: BreadthTouchKind | null;
  /** Median segment is pressed only while the day-desc sort is active. */
  activeMedianSort?: boolean;
}

export function breadthKindActive(active: BreadthActiveKinds, kind: BreadthFilterKind): boolean {
  if (kind === "medianSort") return active.activeMedianSort === true;
  if (kind === "advancers" || kind === "decliners" || kind === "unchanged") {
    return active.activeDayKind === kind;
  }
  return active.activeTouchKind === kind;
}

/**
 * Toggle one day-bound kind. Switching kinds replaces BOTH bounds outright
 * (never patches one side), so Adv -> Dec / Adv -> Unch can never strand a
 * min > max pair; re-clicking the active kind clears both.
 */
export function nextBreadthDayBounds(
  current: BreadthDayBounds,
  kind: BreadthDayBoundKind,
): BreadthDayBounds {
  const active: Record<BreadthDayBoundKind, boolean> = {
    advancers: current.dayChangeMin === BREADTH_ADVANCER_DAY_MIN && current.dayChangeMax === null,
    decliners: current.dayChangeMin === null && current.dayChangeMax === BREADTH_DECLINER_DAY_MAX,
    unchanged: current.dayChangeMin === 0 && current.dayChangeMax === 0,
  };
  if (active[kind]) return { dayChangeMin: null, dayChangeMax: null };
  switch (kind) {
    case "advancers":
      return { dayChangeMin: BREADTH_ADVANCER_DAY_MIN, dayChangeMax: null };
    case "decliners":
      return { dayChangeMin: null, dayChangeMax: BREADTH_DECLINER_DAY_MAX };
    case "unchanged":
      return { dayChangeMin: 0, dayChangeMax: 0 };
  }
}

function BreadthStat(props: {
  label: string;
  value: string;
  testId: string;
  tone?: "success" | "error" | "dimmed";
  hint?: string;
  filterKind?: BreadthFilterKind;
  filterActive?: boolean;
  filterDisabled?: boolean;
  onFilter?: (kind: BreadthFilterKind) => void;
}) {
  const content = () => (
    <>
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
    </>
  );
  // Clickable only when the host wires a filter handler — an unwired stat
  // (stories, display-only hosts) stays a plain display box, never a dead button.
  if (props.filterKind && props.onFilter) {
    const kind = props.filterKind;
    const onFilter = props.onFilter;
    return (
      <button
        type="button"
        title={props.hint}
        data-testid={`market-breadth-filter-${kind}`}
        disabled={props.filterDisabled ?? false}
        aria-pressed={props.filterActive ?? false}
        onClick={() => {
          if (props.filterDisabled) return;
          onFilter(kind);
        }}
        classList={{
          underline: props.filterActive ?? false,
          "font-semibold": props.filterActive ?? false,
          "decoration-2": props.filterActive ?? false,
          "underline-offset-2": props.filterActive ?? false,
        }}
        className="flex flex-col flex-shrink-0 gap-0.5 cursor-pointer rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary disabled:cursor-not-allowed disabled:opacity-60 disabled:no-underline"
      >
        {content()}
      </button>
    );
  }
  return (
    <Box className="flex flex-col flex-shrink-0 gap-0.5" title={props.hint}>
      {content()}
    </Box>
  );
}

/** One cluster segment: a filter button when wired, plain text otherwise. */
function BreadthClusterSegment(props: {
  text: string;
  kind?: BreadthFilterKind;
  active?: boolean;
  disabled?: boolean;
  onFilter?: (kind: BreadthFilterKind) => void;
}) {
  if (props.kind && props.onFilter) {
    const kind = props.kind;
    const onFilter = props.onFilter;
    return (
      <button
        type="button"
        data-testid={`market-breadth-filter-${kind}`}
        disabled={props.disabled ?? false}
        aria-pressed={props.active ?? false}
        onClick={() => {
          if (props.disabled) return;
          onFilter(kind);
        }}
        classList={{
          underline: props.active ?? false,
          "text-fin-primary": props.active ?? false,
          "font-semibold": props.active ?? false,
          "decoration-2": props.active ?? false,
          "underline-offset-2": props.active ?? false,
        }}
        className="cursor-pointer rounded-sm hover:underline hover:text-fin-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary disabled:cursor-not-allowed disabled:opacity-60 disabled:no-underline"
      >
        {props.text}
      </button>
    );
  }
  return <span>{props.text}</span>;
}

/**
 * Cluster segments split out of the single `formatBreadthCluster` text node
 * so each stat can be a button. The concatenated text (segments joined by
 * the same " · " / " " separators) is byte-identical to the pure formatter's
 * output; the time segment always stays plain text.
 *
 * The form branch is a `Switch`/`Match`, not a plain `if`: the panel derives
 * `form` from live viewport media queries (full ≥1700px), and a component
 * body runs once, so reading `props.form` in an `if` pinned the mount-time
 * form across resizes (click-all QA DEFECT B).
 */
function BreadthClusterSegments(
  props: {
    breadth: MarketBreadth;
    asOf?: string | null;
    form: BreadthClusterForm;
    onFilter?: (kind: BreadthFilterKind) => void;
  } & BreadthActiveKinds,
) {
  const isActive = (kind: BreadthFilterKind) => breadthKindActive(props, kind);
  const disabledFor = (kind: BreadthFilterKind) =>
    isBreadthFilterDisabled(props.breadth, kind, isActive(kind));
  return (
    <Switch>
      <Match when={props.form === "counts"}>
        <BreadthClusterSegment
          kind="advancers"
          text={`${countText(props.breadth.advances)}▲`}
          active={isActive("advancers")}
          disabled={disabledFor("advancers")}
          onFilter={props.onFilter}
        />
        {" "}
        <BreadthClusterSegment
          kind="decliners"
          text={`${countText(props.breadth.declines)}▼`}
          active={isActive("decliners")}
          disabled={disabledFor("decliners")}
          onFilter={props.onFilter}
        />
      </Match>
      <Match when={props.form === "compact"}>
        <BreadthClusterSegment
          kind="advancers"
          text={`${countText(props.breadth.advances)}▲`}
          active={isActive("advancers")}
          disabled={disabledFor("advancers")}
          onFilter={props.onFilter}
        />
        {" "}
        <BreadthClusterSegment
          kind="decliners"
          text={`${countText(props.breadth.declines)}▼`}
          active={isActive("decliners")}
          disabled={disabledFor("decliners")}
          onFilter={props.onFilter}
        />
        {" · "}
        <BreadthClusterSegment
          kind="newHighs"
          text={`NH ${countText(props.breadth.newHighs)}`}
          active={isActive("newHighs")}
          disabled={disabledFor("newHighs")}
          onFilter={props.onFilter}
        />
        {" · "}
        <BreadthClusterSegment
          kind="newLows"
          text={`NL ${countText(props.breadth.newLows)}`}
          active={isActive("newLows")}
          disabled={disabledFor("newLows")}
          onFilter={props.onFilter}
        />
        {" · "}
        <span>{timeText(props.asOf)}</span>
      </Match>
      <Match when={props.form === "full"}>
        <BreadthClusterSegment
          kind="advancers"
          text={`Adv ${countText(props.breadth.advances)}`}
          active={isActive("advancers")}
          disabled={disabledFor("advancers")}
          onFilter={props.onFilter}
        />
        {" · "}
        <BreadthClusterSegment
          kind="decliners"
          text={`Dec ${countText(props.breadth.declines)}`}
          active={isActive("decliners")}
          disabled={disabledFor("decliners")}
          onFilter={props.onFilter}
        />
        {" · "}
        <BreadthClusterSegment
          kind="newHighs"
          text={`NewH ${countText(props.breadth.newHighs)}`}
          active={isActive("newHighs")}
          disabled={disabledFor("newHighs")}
          onFilter={props.onFilter}
        />
        {" · "}
        <BreadthClusterSegment
          kind="newLows"
          text={`NewL ${countText(props.breadth.newLows)}`}
          active={isActive("newLows")}
          disabled={disabledFor("newLows")}
          onFilter={props.onFilter}
        />
        {" · "}
        <BreadthClusterSegment
          kind="medianSort"
          text={`Med ${formatPercentage(props.breadth.medianChange)}`}
          active={isActive("medianSort")}
          disabled={disabledFor("medianSort")}
          onFilter={props.onFilter}
        />
        {" · "}
        <span>{timeText(props.asOf)}</span>
      </Match>
    </Switch>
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
  /**
   * Cluster short form; ignored by the strip variant. Live prop: the panel
   * derives it from viewport media queries, so it changes across resizes.
   */
  form?: BreadthClusterForm;
  /**
   * Whole-market disclosure: the breadth payload is always computed over
   * the pre-filter snapshot, so when left-rail filters are active this
   * renders a muted "Whole market" suffix (and title segment). Absent or
   * false keeps rendering identical.
   */
  filtered?: boolean;
  /**
   * Breadth-filter click handler. When absent the stats stay display-only;
   * when present Adv/Dec/Unch/NewH/NewL/UpVol/DownVol/Median (strip) and the
   * cluster segments become toggle buttons emitting their kind.
   */
  onBreadthFilter?: (kind: BreadthFilterKind) => void;
  /**
   * Per-dimension active kinds (drive `aria-pressed`). Day, touch and median
   * sort combine independently, so each reports its own state instead of one
   * winner taking the pressed styling for all (click-all QA DEFECT A).
   */
  activeDayKind?: BreadthDayBoundKind | null;
  activeTouchKind?: BreadthTouchKind | null;
  activeMedianSort?: boolean;
}

/**
 * One compact strip directly under the Market toolbar. The scroll container
 * keeps all nine stats on one line at 1600 and confines overflow to itself at
 * 390 — the panel's flex column must never become page-wide scrollable.
 */
export function MarketBreadthStrip(props: MarketBreadthStripProps) {
  const isKindActive = (kind: BreadthFilterKind) => breadthKindActive(props, kind);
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
  // Scroll, resize and the observers all fire repeatedly and each measurement
  // reads layout (scrollWidth/clientWidth/scrollLeft), so coalesce event-driven
  // measurements to one read per animation frame. Direct calls (mount, the
  // breadth effect, the cue's own scroll action) stay synchronous.
  let measureFrame = 0;
  const scheduleMeasure = () => {
    if (measureFrame) return;
    if (typeof requestAnimationFrame !== "function") {
      measure();
      return;
    }
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      measure();
    });
  };

  // The scroller only exists after rows load, so observation must follow the
  // element instead of being installed once at mount.
  const watchScroller = () => {
    contentObserver?.disconnect();
    sizeObserver?.disconnect();
    contentObserver = undefined;
    sizeObserver = undefined;
    if (watched && watched !== scroller) watched.removeEventListener("scroll", scheduleMeasure);
    if (scroller && scroller !== watched) scroller.addEventListener("scroll", scheduleMeasure);
    watched = scroller;
    if (!scroller) return;
    if (typeof ResizeObserver !== "undefined") {
      sizeObserver = new ResizeObserver(scheduleMeasure);
      sizeObserver.observe(scroller);
    }
    if (typeof MutationObserver !== "undefined") {
      contentObserver = new MutationObserver(scheduleMeasure);
      contentObserver.observe(scroller, { childList: true, subtree: true });
    }
  };

  onMount(() => {
    measure();
    window.addEventListener("resize", scheduleMeasure);
    onCleanup(() => {
      window.removeEventListener("resize", scheduleMeasure);
      watched?.removeEventListener("scroll", scheduleMeasure);
      contentObserver?.disconnect();
      sizeObserver?.disconnect();
      if (measureFrame) cancelAnimationFrame(measureFrame);
      measureFrame = 0;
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
                <BreadthClusterSegments
                  breadth={breadth()}
                  asOf={props.asOf}
                  form={props.form ?? "compact"}
                  onFilter={props.onBreadthFilter}
                  activeDayKind={props.activeDayKind}
                  activeTouchKind={props.activeTouchKind}
                  activeMedianSort={props.activeMedianSort}
                />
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
              filterKind="advancers"
              filterActive={isKindActive("advancers")}
              filterDisabled={isBreadthFilterDisabled(breadth(), "advancers", isKindActive("advancers"))}
              onFilter={props.onBreadthFilter}
            />
            <BreadthStat
              label="Dec"
              testId="market-breadth-declines"
              value={countText(breadth().declines)}
              tone="error"
              hint="Loaded rows with a negative day change"
              filterKind="decliners"
              filterActive={isKindActive("decliners")}
              filterDisabled={isBreadthFilterDisabled(breadth(), "decliners", isKindActive("decliners"))}
              onFilter={props.onBreadthFilter}
            />
            <BreadthStat
              label="Unch"
              testId="market-breadth-unchanged"
              value={countText(breadth().unchanged)}
              tone="dimmed"
              hint="Loaded rows with no signed move (including missing change)"
              filterKind="unchanged"
              filterActive={isKindActive("unchanged")}
              filterDisabled={isBreadthFilterDisabled(breadth(), "unchanged", isKindActive("unchanged"))}
              onFilter={props.onBreadthFilter}
            />
            <BreadthStat
              label="New highs"
              testId="market-breadth-new-highs"
              value={countText(breadth().newHighs)}
              tone="success"
              hint="Close at or above the 52W high (backend breadth definition)"
              filterKind="newHighs"
              filterActive={isKindActive("newHighs")}
              filterDisabled={isBreadthFilterDisabled(breadth(), "newHighs", isKindActive("newHighs"))}
              onFilter={props.onBreadthFilter}
            />
            <BreadthStat
              label="New lows"
              testId="market-breadth-new-lows"
              value={countText(breadth().newLows)}
              tone="error"
              hint="Close at or below the 52W low (backend breadth definition)"
              filterKind="newLows"
              filterActive={isKindActive("newLows")}
              filterDisabled={isBreadthFilterDisabled(breadth(), "newLows", isKindActive("newLows"))}
              onFilter={props.onBreadthFilter}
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
              hint="Sort by day change (descending, then ascending, then default)"
              filterKind="medianSort"
              filterActive={isKindActive("medianSort")}
              filterDisabled={isBreadthFilterDisabled(breadth(), "medianSort", isKindActive("medianSort"))}
              onFilter={props.onBreadthFilter}
            />
            <BreadthStat
              label="Up vol"
              testId="market-breadth-up-volume"
              value={countText(breadth().upVolumeCount)}
              tone="success"
              hint="Count of advancing names with volume ≥ average (not summed volume)"
              filterKind="upVolume"
              filterActive={isKindActive("upVolume")}
              filterDisabled={isBreadthFilterDisabled(breadth(), "upVolume", isKindActive("upVolume"))}
              onFilter={props.onBreadthFilter}
            />
            <BreadthStat
              label="Down vol"
              testId="market-breadth-down-volume"
              value={countText(breadth().downVolumeCount)}
              tone="error"
              hint="Count of declining names with volume ≥ average (not summed volume)"
              filterKind="downVolume"
              filterActive={isKindActive("downVolume")}
              filterDisabled={isBreadthFilterDisabled(breadth(), "downVolume", isKindActive("downVolume"))}
              onFilter={props.onBreadthFilter}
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
