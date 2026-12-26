import { For, Match, Show, Switch, Suspense, lazy } from "solid-js";
import { Box, Button, Chip, Text } from "@/ui";
import { isLiveUniverse } from "@/state/chartPatterns";
import { ScanProgress } from "@/components/patterns/ScanProgress";
import { patternsEmptyHeadline } from "@/components/patterns/patternFormat";
import { PatternGridSkeleton } from "@/components/patterns/PatternSkeleton";
import { normalizeSearchQuery } from "@/state/chartPatterns";
import type { PatternsPageModel } from "./usePatternsPage";
import { livePlaceholderCopy } from "./livePlaceholder";

// Rare stored-hits fallback only: its entrance animation pulls Anime.js, so
// keep the feed (and the animation engine) out of the route chunk.
const LiveHitsFeed = lazy(() =>
  import("./LiveHitsFeed").then((m) => ({ default: m.LiveHitsFeed })),
);

export type ResultsPlaceholderModel = Pick<
  PatternsPageModel,
  | "scanActive"
  | "job"
  | "scanning"
  | "universe"
  | "timeframe"
  | "emptyCustom"
  | "activeChips"
  | "setFilter"
  | "resetFilters"
  | "scan"
  | "refresh"
> & {
  // Optional so existing model doubles/stories stay valid; the page model
  // always provides both, and the empty branch falls back to chip state.
  filters?: PatternsPageModel["filters"];
  restrictiveFilters?: PatternsPageModel["restrictiveFilters"];
  // The loading skeleton must promise the surface the user will get.
  view?: PatternsPageModel["view"];
  // Live-loop state + read-only stored-hits fallback (see livePlaceholder.ts).
  liveStatus?: PatternsPageModel["liveStatus"];
  liveFallbackHits?: PatternsPageModel["liveFallbackHits"];
  // Raw universe id: `universe` above is the display label, but the last job
  // carries the id it scanned, so the empty copy can match the two.
  scopeUniverse?: PatternsPageModel["universe"];
  // Scan-level facts for the active universe+timeframe; `scanned === 0`
  // distinguishes an unscanned scope from filters excluding existing hits.
  summary?: PatternsPageModel["summary"];
};

export interface ResultsPlaceholderProps {
  model: ResultsPlaceholderModel;
  loading: boolean;
}

const SKELETON_ROWS = Array.from({ length: 8 }, (_, index) => index);

function SkeletonBar(props: { width: string; height?: string; pill?: boolean }) {
  return (
    <div
      className={`animate-pulse bg-fin-surface-alt ${props.pill ? "rounded-full" : "rounded-fin"}`}
      style={{ width: props.width, height: props.height ?? "10px" }}
    />
  );
}

/** Row-shaped placeholder for the List surface (not a card grid). */
function PatternListSkeleton() {
  return (
    <div
      data-testid="patterns-skeleton-list"
      className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-fin-border px-2 py-1">
        <SkeletonBar width="22%" />
        <SkeletonBar width="14%" />
        <SkeletonBar width="10%" />
        <SkeletonBar width="12%" />
      </div>
      <For each={SKELETON_ROWS}>
        {(index) => (
          <div
            data-testid={`patterns-skeleton-list-row-${index}`}
            className="flex shrink-0 items-center gap-2 rounded-fin border border-fin-border bg-fin-surface px-2 py-1.5"
          >
            <SkeletonBar width="18%" height="12px" />
            <SkeletonBar width="10%" />
            <SkeletonBar width="8%" />
            <SkeletonBar width="14%" />
            <SkeletonBar width="24%" />
          </div>
        )}
      </For>
    </div>
  );
}

/** Symbol × timeframe placeholder for the Matrix surface (not a card grid). */
function PatternMatrixSkeleton() {
  return (
    <div
      data-testid="patterns-skeleton-matrix"
      className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-fin-border px-2 py-1">
        <SkeletonBar width="92px" height="12px" />
        <SkeletonBar width="48px" />
        <SkeletonBar width="48px" />
        <SkeletonBar width="48px" />
      </div>
      <For each={SKELETON_ROWS}>
        {(index) => (
          <div
            data-testid={`patterns-skeleton-matrix-row-${index}`}
            className="flex shrink-0 items-center gap-2 border-b border-fin-border/60 px-2 py-1"
          >
            <SkeletonBar width="84px" />
            <SkeletonBar width="44px" />
            <SkeletonBar width="44px" />
            <SkeletonBar width="44px" />
            <SkeletonBar width="60px" />
          </div>
        )}
      </For>
    </div>
  );
}

function ResultsSkeleton(props: { view?: PatternsPageModel["view"] }) {
  // A view switch can land while the load is still in flight: the skeleton
  // must promise the surface that will actually render, so branch reactively
  // instead of freezing the mount-time view.
  const matrix = () => props.view?.() === "matrix";
  const list = () => props.view?.() === "list";
  return (
    <Switch fallback={<PatternGridSkeleton announce={false} />}>
      <Match when={matrix()}>
        <PatternMatrixSkeleton />
      </Match>
      <Match when={list()}>
        <PatternListSkeleton />
      </Match>
    </Switch>
  );
}

/** Loading and zero-result states for the Scan panel. */
export function ResultsPlaceholder(props: ResultsPlaceholderProps) {
  // The surface model substitutes the display label for the universe id
  // (PatternsPage `displayUniverse`); `isLiveUniverse` covers every form.
  const liveScope = () => isLiveUniverse(props.model.universe());
  const searchText = () => normalizeSearchQuery(props.model.filters?.().q);
  // Name the actual cause in the headline: a first run has no scan yet, a
  // restrictive empty set is filter-caused, and the live scope updates by
  // itself. When the live loop is paused/disabled its own state outranks the
  // filter blame: with no incoming hits, filters are not why nothing arrives.
  const liveCopy = () =>
    liveScope() ? livePlaceholderCopy(props.model.liveStatus?.()) : null;
  const livePaused = () => liveCopy()?.reason != null;
  // A completed job means a scan already ran. It only describes this view
  // when its scope matches the one on screen; a job from another
  // universe/timeframe must not turn "No scan yet" into a false claim.
  const lastScan = () => {
    const job = props.model.job();
    if (!job || job.status !== "completed") return null;
    const scope = props.model.scopeUniverse?.();
    if (scope != null && job.universe !== scope) return null;
    if (job.timeframe && job.timeframe !== props.model.timeframe()) return null;
    return job;
  };
  // The scope summary is the proof that no scan has ever run for this
  // universe/timeframe. Without it, active filters cannot be blamed for an
  // empty result set — even when the URL carries restrictive filters.
  const noScanForScope = () => {
    if (liveScope() || props.model.emptyCustom() || lastScan() != null) return false;
    const summary = props.model.summary?.();
    if (!summary) return false;
    return summary.scanned === 0 || (summary.scanned == null && summary.last_scan_at == null);
  };
  // An empty set under a restrictive filter (search included) is caused by
  // the filter, not by a missing scan — claiming "run a scan" sends the user
  // to re-scan results that already exist. The chip-derived fallback keeps
  // model doubles without the memo honest (sort alone never restricts).
  const restrictiveEmpty = () =>
    !props.model.emptyCustom() &&
    !noScanForScope() &&
    (props.model.restrictiveFilters?.() ??
      props.model.activeChips().some((chip) => chip.group !== "Sort"));
  const headline = () =>
    livePaused()
      ? liveCopy()!.headline
      : patternsEmptyHeadline({
          restrictiveFilters: restrictiveEmpty(),
          filterCount: props.model.activeChips().length,
          live: liveScope(),
          emptyCustom: props.model.emptyCustom(),
          scanned: lastScan() != null,
        });
  const detail = () =>
    livePaused()
      ? liveCopy()!.detail
      : props.model.emptyCustom()
        ? "Custom scope is empty — paste or add symbols before scanning."
        : restrictiveEmpty()
          ? searchText()
            ? `No patterns match "${searchText()}" in the current results.`
            : "No patterns match the active filters in the current results."
          : liveScope()
            ? "Live Intraday updates automatically during market hours."
            : lastScan()
              ? `The last scan of ${props.model.universe()} · ${props.model.timeframe()} found no patterns.`
              : `No results yet for ${props.model.universe()} · ${props.model.timeframe()} — run a scan.`;
  const fallbackHits = () => props.model.liveFallbackHits?.() ?? [];

  return (
    <>
      {props.loading ? (
        <Box
          data-testid="patterns-loading"
          aria-busy="true"
          // One live region per loading state: a running scan announces
          // through ScanProgress's own polite summary, so this wrapper stays
          // silent there instead of double-announcing. Role lives on the Box
          // (a DOM element), not on Text (which has no `role` prop).
          role={props.model.scanActive() ? undefined : "status"}
          aria-live={props.model.scanActive() ? undefined : "polite"}
          aria-atomic={props.model.scanActive() ? undefined : "true"}
          className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden"
        >
          <Text
            size="xs"
            c="dimmed"
            fw={600}
            span
            className="flex shrink-0 items-center gap-1.5 px-2 py-1"
            data-testid="patterns-loading-label"
          >
            <span aria-hidden="true" className="inline-block size-2 animate-pulse rounded-full bg-fin-text-muted" />{" "}
            Loading patterns…
          </Text>
          {props.model.scanActive() ? (
            <ScanProgress
              job={props.model.job()}
              scanning={props.model.scanning()}
              universe={props.model.universe()}
              timeframe={props.model.timeframe()}
              variant="block"
            />
          ) : (
            <ResultsSkeleton view={props.model.view} />
          )}
        </Box>
      ) : props.model.scanActive() ? (
        <Box
          data-testid="patterns-empty"
          className="flex flex-col items-center"
        >
          <ScanProgress
            job={props.model.job()}
            scanning={props.model.scanning()}
            universe={props.model.universe()}
            timeframe={props.model.timeframe()}
            variant="block"
          />
        </Box>
      ) : (
        <Box
          data-testid="patterns-empty"
          className="flex flex-1 min-h-0 flex-col items-center justify-center gap-2 rounded-fin border border-dashed border-fin-border bg-fin-surface px-2 py-4 text-center"
        >
          <Text size="sm" c="dimmed">
            {headline()}
          </Text>
          <Text size="xs" c="dimmed" data-testid="patterns-empty-detail">
            {detail()}
          </Text>
          <Show when={livePaused() && fallbackHits().length > 0}>
            <Box
              data-testid="patterns-live-fallback"
              className="flex w-full max-w-xl flex-col gap-1 text-left"
            >
              <Text size="xs" c="dimmed" fw={600}>
                Recent stored hits · read-only
              </Text>
              <Suspense fallback={null}>
                <LiveHitsFeed hits={fallbackHits()} />
              </Suspense>
            </Box>
          </Show>
          {props.model.activeChips().length > 0 ? (
            <Box
              data-testid="patterns-empty-relax"
              className="flex flex-wrap items-center justify-center gap-1"
            >
              <Text size="xs" c="dimmed">
                Relax:
              </Text>
              <For each={props.model.activeChips().slice(0, 3)}>{(chip) => (
                <Chip
                  size="xs"
                  variant="light"
                  onClick={() => props.model.setFilter(chip.key, chip.nextValue)}
                  data-testid={`patterns-empty-relax-${chip.id}`}
                >
                  {`${chip.group}: ${chip.label}`}
                </Chip>
              )}</For>
              <Show when={!noScanForScope()}>
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={props.model.resetFilters}
                  data-testid="patterns-empty-reset"
                >
                  Clear all
                </Button>
              </Show>
            </Box>
          ) : null}
          <Box className="flex flex-wrap items-center justify-center gap-2">
            {restrictiveEmpty() ? (
              <>
                {searchText() ? (
                  <Button
                    size="xs"
                    variant="filled"
                    onClick={() => props.model.setFilter("q", "")}
                    data-testid="patterns-empty-clear-search"
                  >
                    Clear search
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="filled"
                    onClick={props.model.resetFilters}
                    data-testid="patterns-empty-clear-filters"
                  >
                    Clear filters
                  </Button>
                )}
                <Button size="xs" variant="outline" onClick={props.model.refresh}>
                  Refresh
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="xs"
                  // Live scope is persistently disabled: neutral form treatment
                  // instead of the orange fill at reduced opacity.
                  variant={liveScope() ? "default" : "filled"}
                  onClick={props.model.scan}
                  disabled={props.model.scanning() || props.model.emptyCustom() || liveScope()}
                  data-testid="patterns-empty-scan"
                >
                  Scan {props.model.timeframe()} now
                </Button>
                <Show when={noScanForScope() && props.model.activeChips().length > 0}>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={props.model.resetFilters}
                    data-testid="patterns-empty-reset-filters"
                  >
                    Reset filters
                  </Button>
                </Show>
                <Button size="xs" variant="outline" onClick={props.model.refresh}>
                  Refresh
                </Button>
              </>
            )}
          </Box>
        </Box>
      )}
    </>
  );
}
