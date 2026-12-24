import { Show } from "solid-js";
import {
  Box,
  Button,
  Divider,
  Menu,
  MenuDropdown,
  MenuItem,
  MenuTarget,
  SegmentedControl,
  Select,
  Text,
  ToolbarRow,
  Tooltip,
  typeStyle,
} from "@/ui";
import { IconAdjustmentsHorizontal, IconDotsVertical } from "@/components/common/Icons";
import { PatternScrollRegion } from "@/components/patterns/PatternScrollRegion";
import { SymbolFilter } from "@/components/patterns/SymbolFilter";
import { TimeframeSelect } from "@/components/patterns/TimeframeSelect";
import { LookbackSelect } from "@/components/patterns/LookbackSelect";
import { usePatternsNarrow } from "@/components/patterns/narrowLayout";
import { ResultsSearch } from "@/components/patterns/ResultsSearch";
import { ReplayScanControl, type ReplayScanArgs } from "@/components/patterns/ReplayScanControl";
import { formatIstDateStamp } from "@/components/patterns/datetime";
import { isLiveUniverse, resultsPageLimit } from "@/state/chartPatterns";
import { formatNumberIN } from "@/utils/ui-helpers";
import type { IndexGroup } from "@/config/indexGroups";
import type { PatternFilters, TFSpec } from "@/types/chartPatterns";
import type { ViewMode } from "./types";

const TOOLBAR_CONTROL_H = "30px";

export interface ResultsToolbarProps {
  filters: () => PatternFilters;
  setFilter: (key: string, value: any) => void;
  selectSymbols: (symbols: string[]) => void;
  timeframes: () => TFSpec[];
  timeframe: () => string;
  tfSelection: () => string[];
  /** All-timeframes selection (TF-columns render in place in any view); absent on older test doubles (treated false). */
  matrixAllTimeframes?: () => boolean;
  setMatrixAllTimeframes?: (value: boolean) => void;
  setTimeframe: (value: string) => void;
  setSelectedTimeframes?: (value: string[]) => void;
  lookbackBars: () => number | null;
  setLookbackBars: (value: number | null) => void;
  scanReplay?: (args: ReplayScanArgs) => void;
  replayAsOf: () => string | null;
  view: () => ViewMode;
  changeView: (view: ViewMode) => void;
  universe: () => string;
  indexGroup: () => IndexGroup;
  changeIndexGroup: (group: IndexGroup) => void;
  activeFilterCount: () => number;
  activeFilterGroups: () => string[];
  openFilters: () => void;
  copyCsv: () => void;
  /** Optional: download the same CSV with a timestamped filename. */
  downloadCsv?: () => void;
  copySymbols: () => void;
  resultCount: () => number;
  rawResultCount: () => number;
  scanning: () => boolean;
  /** Externally disabled (e.g. the USA guard) — disables Force refresh; absent on older test doubles. */
  scanDisabled?: () => boolean;
  emptyCustom: () => boolean;
  forceRefresh: () => void;
  copyMsg: () => string | null;
  copyFailed: () => boolean;
  streaming: () => boolean;
  total: () => number;
  /**
   * Server offset of the loaded results window (rows already fetched). Absent
   * on older test doubles / before paging is wired: treated as 0.
   */
  resultsOffset?: () => number;
  /** Server-reported rows past the loaded window; absent = derived from total. */
  resultsHasMore?: () => boolean;
  /** Page size override for the page count; absent = the loader's own limit. */
  resultsPageSize?: () => number;
  /** Load the next results page. The control renders only when provided. */
  loadMore?: () => void;
}

/** Both rows of scan/result controls rendered below the UniverseBar band. */
export function ResultsToolbar(props: ResultsToolbarProps) {
  const narrow = usePatternsNarrow();
  // The live pseudo-universe is read-only (backend live loop): no scan
  // affordance in this toolbar may stay enabled for it.
  const liveScope = () => isLiveUniverse(props.universe());
  // Paging window: `resultsOffset` is the server cursor of the loaded window,
  // so the count stays honest across pages instead of reading results().length
  // (which a client-only filter or a mid-stream flush can skew).
  const resultsOffset = () => Math.max(0, props.resultsOffset?.() ?? 0);
  const pageSize = () =>
    Math.max(1, props.resultsPageSize?.() ?? resultsPageLimit(props.filters()));
  const windowEnd = () => {
    const total = props.total();
    const end = Math.max(resultsOffset(), props.rawResultCount());
    return total > 0 ? Math.min(end, total) : end;
  };
  const hasMore = () => props.resultsHasMore?.() ?? windowEnd() < props.total();
  const pageCount = () => Math.max(1, Math.ceil(Math.max(0, props.total()) / pageSize()));
  const page = () =>
    Math.min(pageCount(), Math.max(1, Math.ceil(resultsOffset() / pageSize())));

  const symbolFilter = () => (
    <SymbolFilter
      filters={props.filters()}
      setFilter={props.setFilter}
      onChange={props.selectSymbols}
      placeholder="Search symbol…"
      helperText=""
    />
  );

  // Live-loop bars lag the exchange feed by timeframe; say so inline instead
  // of letting a freshly-empty 5m view read as "no patterns".
  const liveDelayHint = () => {
    if (!liveScope()) return null;
    switch (props.timeframe()) {
      case "5m":
        return "~1–2 min delay";
      case "15m":
        return "~2–3 min delay";
      case "1h":
        return "hourly bars";
      case "1D":
        return "confirms at close";
      default:
        return null;
    }
  };

  const timeframeAndBars = () => (
    <>
      <TimeframeSelect
        timeframes={props.timeframes()}
        allowAll={!liveScope()}
        fallbackTimeframe={props.timeframe()}
        primaryTimeframe={props.timeframe()}
        value={
          props.matrixAllTimeframes?.()
            ? ["all"]
            : props.tfSelection()
        }
        onChange={(next) => {
          // Picking All flips only the flag: the TF-columns matrix renders in
          // place in the current view (view signal/URL untouched), and the
          // concrete scan/results selection keeps its primary underneath for
          // when a concrete pick exits All back to that view's normal surface.
          if (next.includes("all")) {
            props.setMatrixAllTimeframes?.(true);
            return;
          }
          props.setMatrixAllTimeframes?.(false);
          if (props.setSelectedTimeframes) props.setSelectedTimeframes(next);
          else props.setTimeframe(next[0] ?? props.timeframe());
        }}
      />
      <Show when={liveDelayHint()}>
        <Text
          size="xs"
          c="dimmed"
          title={liveDelayHint() ?? undefined}
          data-testid="patterns-live-delay-hint"
          className="shrink-0 whitespace-nowrap"
        >
          {liveDelayHint()}
        </Text>
      </Show>
      <LookbackSelect
        value={props.lookbackBars()}
        onChange={props.setLookbackBars}
        timeframe={props.timeframe()}
        timeframes={props.timeframes()}
      />
    </>
  );

  const replayControl = () => (
    <>
      <ReplayScanControl onReplayScan={props.scanReplay} disabled={liveScope()} />
      <Show when={props.replayAsOf()}>
        <Text size="xs" c="dimmed" data-testid="patterns-scan-asof">
          {`as of ${formatIstDateStamp(props.replayAsOf() ?? "")}`}
        </Text>
      </Show>
    </>
  );

  const resultsSearch = () => (
    <ResultsSearch filters={props.filters()} setFilter={props.setFilter} />
  );

  const viewToggle = () => (
    <SegmentedControl
      data={[
        // The matrix endpoint only accepts registry universes (`live` is a
        // client-side pseudo-universe), so Matrix is disabled in that scope.
        { value: "matrix", label: "Matrix", disabled: liveScope() },
        { value: "list", label: "List" },
        { value: "grid", label: "Grid" },
      ]}
      value={props.view()}
      onChange={(v) => {
        if (v === "matrix" || v === "list" || v === "grid") props.changeView(v);
      }}
      // xs items are 20px tall (@/ui SEG_BOX) — below the 24px touch floor
      // on phones; md items are exactly 24px. Desktop keeps the dense xs.
      size={narrow() ? "md" : "xs"}
      data-testid="patterns-view-toggle"
    />
  );

  // Concrete = non-sentinel, catalogued ids (deduped): a stale/unknown id in
  // the selection must not conjure the ambiguity hint on its own.
  const concreteTfCount = () => {
    const catalog = props.timeframes();
    const known = catalog.length > 0 ? new Set(catalog.map((tf) => tf.id)) : null;
    const concrete = props
      .tfSelection()
      .filter((id) => id !== "all" && (!known || known.has(id)));
    return new Set(concrete).size;
  };

  const multiTfHint = () => (
    <Show when={concreteTfCount() > 1 && !props.matrixAllTimeframes?.()}>
      <Text
        size="xs"
        fw={600}
        style={{ ...typeStyle("micro"), "white-space": "nowrap" }}
        data-testid="patterns-multi-tf-hint"
      >
        {`List/Grid: ${props.timeframe()} only`}
      </Text>
    </Show>
  );

  const indexGroupSelect = () => (
    <Show when={props.universe() === "indices"}>
      <Select
        data={[
          { value: "all", label: "All" },
          { value: "big", label: "Big" },
          { value: "others", label: "Other" },
        ]}
        aria-label="Index group"
        value={props.indexGroup()}
        onChange={(v) => {
          if (v === "all" || v === "big" || v === "others") props.changeIndexGroup(v);
        }}
        leftSection={
          <Text size="xs" c="dimmed" style={typeStyle("micro")}>
            IDX
          </Text>
        }
        w={106}
        size="sm"
        data-testid="patterns-index-group"
      />
    </Show>
  );

  const filtersButton = () => (
    <Tooltip
      label={
        props.activeFilterGroups().length > 0
          ? `${formatNumberIN(props.activeFilterCount())} active — ${props.activeFilterGroups().join(", ")}`
          : "No filters applied (press F)"
      }
    >
      <Box className="inline-flex">
        <Button
          size="xs"
          variant="outline"
          leftSection={<IconAdjustmentsHorizontal size={14} />}
          onClick={props.openFilters}
          data-testid="patterns-open-filters"
          style={{ height: TOOLBAR_CONTROL_H }}
        >
          {props.activeFilterCount() > 0 ? `Filters (${formatNumberIN(props.activeFilterCount())})` : "Filters"}
        </Button>
      </Box>
    </Tooltip>
  );

  const overflowMenu = () => (
    <Menu data-testid="patterns-overflow-menu">
      <MenuTarget data-testid="patterns-overflow-target">
        {/* Bare native button (ActionIcon outline/sm classes verbatim): a
            component child is what made MenuTarget fall back to a second
            wrapper button around it in the live DOM. */}
        <button
          type="button"
          aria-label="More actions"
          data-testid="patterns-overflow"
          style={{ width: TOOLBAR_CONTROL_H, height: TOOLBAR_CONTROL_H }}
          class="inline-flex shrink-0 items-center justify-center p-0 transition-[background-color,border-color,color,filter] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-fin-state-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-fin-bg disabled:cursor-not-allowed disabled:opacity-[0.45] rounded-[6px] border bg-transparent border-fin-border text-fin-text-muted enabled:hover:bg-fin-surface-alt enabled:hover:border-fin-border enabled:hover:text-fin-text enabled:active:bg-fin-surface w-[30px] h-[30px] text-sm"
        >
          <IconDotsVertical size={14} />
        </button>
      </MenuTarget>
      <MenuDropdown data-testid="patterns-overflow-dropdown">
        <MenuItem onClick={props.copyCsv} disabled={props.resultCount() === 0} data-testid="patterns-copy-csv">
          Copy CSV
        </MenuItem>
        <Show when={props.downloadCsv}>
          <MenuItem
            onClick={() => props.downloadCsv?.()}
            disabled={props.resultCount() === 0}
            data-testid="patterns-download-csv"
          >
            Download CSV
          </MenuItem>
        </Show>
        <MenuItem onClick={props.copySymbols} disabled={props.resultCount() === 0} data-testid="patterns-copy-symbols">
          Copy symbols
        </MenuItem>
        <MenuItem
          onClick={props.forceRefresh}
          disabled={props.scanning() || props.emptyCustom() || liveScope() || props.scanDisabled?.()}
          data-testid="patterns-force-refresh"
        >
          Force refresh
        </MenuItem>
      </MenuDropdown>
    </Menu>
  );

  const statusNotes = () => (
    <>
      <Show when={props.copyMsg()}>
        <Text size="xs" c={props.copyFailed() ? "error" : "success"} data-testid="patterns-copy-toast">
          {props.copyMsg()}
        </Text>
      </Show>
      <Show when={props.streaming() && props.rawResultCount() > 0}>
        <Text size="xs" c="dimmed" data-testid="patterns-streaming">
          {`loading more… ${formatNumberIN(props.rawResultCount())} of ${formatNumberIN(props.total())}`}
        </Text>
      </Show>
      {/* In All mode raw/total describe the primary feed, not the visible
          TF-columns union — the column headers and live region carry those
          counts, so a feed-based Showing line would contradict them. */}
      <Show
        when={
          !props.streaming() &&
          !props.matrixAllTimeframes?.() &&
          windowEnd() < props.total()
        }
      >
        <Text size="xs" c="dimmed" data-testid="patterns-showing-count">
          {`Showing ${formatNumberIN(windowEnd())} of ${formatNumberIN(props.total())}`}
        </Text>
      </Show>
      <Show when={props.loadMore && (hasMore() || pageCount() > 1)}>
        <Box
          className="flex shrink-0 items-center gap-2"
          data-testid="patterns-results-paging"
        >
          <Show when={pageCount() > 1}>
            <Text size="xs" c="dimmed" data-testid="patterns-page-count">
              {`Page ${formatNumberIN(page())} of ${formatNumberIN(pageCount())}`}
            </Text>
          </Show>
          <Show when={props.loadMore && hasMore()}>
            {/* `streaming` is the in-flight signal for the appended page (the
                store sets it on request and clears it on both completion and
                error), so it owns both the pending label and the re-trigger
                guard; a failed load returns the button to "Load more". */}
            <Button
              size="xs"
              variant="subtle"
              onClick={() => props.loadMore?.()}
              disabled={props.streaming()}
              aria-busy={props.streaming() ? "true" : undefined}
              data-testid="patterns-load-more"
            >
              {props.streaming() ? "Loading…" : "Load more"}
            </Button>
          </Show>
        </Box>
      </Show>
    </>
  );

  const wideControls = () => (
    <Box className="flex w-max min-w-full flex-row flex-nowrap items-center gap-2">
      <ToolbarRow
        justify="flex-start"
        gap={8}
        wrap={false}
        className="min-w-0"
        data-testid="patterns-results-toolbar"
      >
        <Box
          data-testid="patterns-scan-scope"
          role="group"
          aria-label="Scan setup"
          className="flex shrink-0 items-center gap-2"
        >
          <Box className="w-[210px] shrink-0">{symbolFilter()}</Box>
          {timeframeAndBars()}
        </Box>
        <Divider orientation="vertical" style={{ height: "18px", "align-self": "center" }} />
        <Box role="group" aria-label="Scan options" className="flex shrink-0 items-center gap-2">
          {replayControl()}
        </Box>
      </ToolbarRow>
      <ToolbarRow
        justify="flex-end"
        gap={8}
        wrap={false}
        className="ml-auto shrink-0"
        data-testid="patterns-results-view-toolbar"
      >
        {resultsSearch()}
        {viewToggle()}
        {multiTfHint()}
        {indexGroupSelect()}
        {filtersButton()}
        {overflowMenu()}
        {statusNotes()}
      </ToolbarRow>
    </Box>
  );

  // Phone grouping is deliberate: scope+actions, scan setup, then results
  // controls. Each row owns at least two controls, so a stray BARS/Filters
  // never ends up alone on a ragged line. The rows may only wrap when a
  // control's own minimum width cannot fit the line at all (320px: the scan
  // row's TF 120 + Bars 108 + Replay 104 minimums exceed the 304px line) —
  // wrapping there beats clipping Replay off-screen under overflow-hidden.
  const narrowControls = () => (
    <Box className="flex w-full min-w-0 flex-col gap-1">
      <Box
        className="flex w-full min-w-0 items-center gap-2"
        data-testid="patterns-toolbar-row-scope"
      >
        <Box className="min-w-0 flex-1">{symbolFilter()}</Box>
        {indexGroupSelect()}
        {overflowMenu()}
      </Box>
      <ToolbarRow
        justify="flex-start"
        gap={8}
        className="min-w-0 flex-wrap"
        data-testid="patterns-results-toolbar"
      >
        <Box
          data-testid="patterns-scan-scope"
          role="group"
          aria-label="Scan setup"
          className="flex min-w-0 items-center gap-2"
        >
          {timeframeAndBars()}
        </Box>
        <Box className="flex min-w-[104px] flex-1 items-center gap-2">{replayControl()}</Box>
      </ToolbarRow>
      <Box
        className="flex w-full min-w-0 flex-wrap items-center gap-2"
        data-testid="patterns-results-view-toolbar"
      >
        {/* min-w-24 floors the search at a typeable width: without it the
            flex-1 cell collapses to ~66px at 320px beside the view toggle
            and Filters, and can never force them onto the next line. */}
        <Box className="min-w-24 flex-1">{resultsSearch()}</Box>
        {viewToggle()}
        {filtersButton()}
      </Box>
      {multiTfHint()}
      {statusNotes()}
    </Box>
  );

  // Narrow widths use explicit rows instead of a sideways scrollport, so no
  // control is stranded off-screen and no scroll cue is needed. Desktop keeps
  // the single scroll line and the dense table below it.
  return (
    <Show
      when={narrow()}
      fallback={
        <PatternScrollRegion
          testId="patterns-results-toolbar-scroll-region"
          cueTestId="patterns-results-toolbar-scroll-cue"
          ariaLabel="Pattern filters and result controls, scroll sideways for more"
          className="w-full"
          cueClassName="px-1 pb-0.5"
          showCueOnDesktop
        >
          {wideControls()}
        </PatternScrollRegion>
      }
    >
      <Box className="w-full min-w-0 py-0.5">{narrowControls()}</Box>
    </Show>
  );
}
