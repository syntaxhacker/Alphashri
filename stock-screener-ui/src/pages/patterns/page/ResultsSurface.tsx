import type { JSX } from "solid-js";
import { Box, Button, Text } from "@/ui";
import { AppliedFilters } from "@/components/patterns/AppliedFilters";
import { SCAN_PROGRESS_BANNER_HEIGHT_PX, ScanProgress } from "@/components/patterns/ScanProgress";
import { isLiveUniverse } from "@/state/chartPatterns";
import { PATTERNS_USA_GUIDANCE, type PatternsPageModel } from "./usePatternsPage";
import { PatternsErrorCopy } from "@/components/patterns/PatternsErrorCopy";
import { ResultsPlaceholder, type ResultsPlaceholderModel } from "./ResultsPlaceholder";

export type ResultsSurfaceModel = ResultsPlaceholderModel &
  Pick<
    PatternsPageModel,
    | "patterns"
    | "error"
    | "matrixError"
    | "view"
    | "matrixLoading"
    | "loading"
    | "hasRows"
    | "filteredLatest"
    | "filters"
    | "setFilter"
    | "resetFilters"
  > & {
    matrixAllActive?: PatternsPageModel["matrixAllActive"];
    // Optional so existing model doubles/stories stay valid; the page model
    // always provides them.
    retryLoad?: PatternsPageModel["retryLoad"];
    retryMatrix?: PatternsPageModel["retryMatrix"];
    usaUnavailable?: PatternsPageModel["usaUnavailable"];
  };

export interface ResultsSurfaceProps {
  model: ResultsSurfaceModel;
  results: JSX.Element;
}

/** Banners + applied-filter row above the result grid or its placeholder. */
export function ResultsSurface(props: ResultsSurfaceProps) {
  const m = props.model;
  // Same display-label trap as ResultsPlaceholder: the surface model carries
  // the label `displayUniverse` produces for the universe id; `isLiveUniverse`
  // covers every form it can take.
  const liveScope = () => isLiveUniverse(m.universe());
  return (
    <Box data-testid="patterns-results-surface" className="flex flex-1 min-h-0 h-0 min-w-0 flex-col gap-2 overflow-hidden bg-fin-bg">
      {!m.usaUnavailable?.() ? (
        <AppliedFilters
          filters={m.filters()}
          patterns={m.patterns()}
          setFilter={m.setFilter}
          resetFilters={m.resetFilters}
        />
      ) : null}

      {m.usaUnavailable?.() ? (
        // USA guard owns the surface outright: no error banner, placeholder
        // scan CTA, or stale Indian rows may compete with the one guidance.
        <Box
          data-testid="patterns-usa-unavailable"
          className="flex flex-col items-center justify-center gap-2 rounded-fin border border-dashed border-fin-border bg-fin-surface px-2 py-4 text-center"
        >
          <Text size="sm" c="dimmed">
            {PATTERNS_USA_GUIDANCE}
          </Text>
        </Box>
      ) : m.scanActive() || !m.hasRows() ? (
        // Reserve the banner's exact height from mount (no rows yet) through
        // the scan: the banner itself only mounts once the first hits paint,
        // and mounting it — or this slot — in-flow pushes the results down.
        // The slot releases once rows are painted and the scan has ended.
        <Box
          data-testid="patterns-scan-progress-slot"
          className="shrink-0"
          style={{ "min-height": `${SCAN_PROGRESS_BANNER_HEIGHT_PX}px` }}
        >
          {m.scanActive() && m.filteredLatest().length > 0 ? (
            <ScanProgress
              job={m.job()}
              scanning={m.scanning()}
              universe={m.universe()}
              timeframe={m.timeframe()}
              variant="banner"
            />
          ) : null}
        </Box>
      ) : null}

      {m.error() && m.hasRows() ? (
        m.matrixAllActive?.() ? (
          // TF-columns banner over the live matrix: Retry refetches the
          // failed results load (same handler as the no-rows error state)
          // instead of leaving a full-width dead end above live columns.
          <Box data-testid="patterns-error-banner" className="flex items-center gap-2">
            <PatternsErrorCopy detail={m.error()} data-testid="patterns-error" />
            <Button
              size="xs"
              variant="outline"
              onClick={() => m.retryLoad?.()}
              disabled={m.scanning() || liveScope()}
              data-testid="patterns-error-retry"
            >
              Retry
            </Button>
          </Box>
        ) : (
          <PatternsErrorCopy detail={m.error()} data-testid="patterns-error" />
        )
      ) : null}

      {m.view() === "matrix" && !m.matrixAllActive?.() && m.matrixError() && m.hasRows() ? (
        // Stale rows stay painted under the failure; the retry re-requests the
        // matrix scope instead of leaving the banner as a dead end.
        <Box data-testid="patterns-matrix-error-banner" className="flex items-center gap-2">
          <PatternsErrorCopy detail={m.matrixError()} data-testid="patterns-matrix-error" />
          <Button
            size="xs"
            variant="outline"
            onClick={() => m.retryMatrix?.()}
            disabled={m.matrixLoading() || liveScope()}
            data-testid="patterns-matrix-error-retry"
          >
            Retry
          </Button>
        </Box>
      ) : null}

      {m.usaUnavailable?.() ? null : m.error() && !m.hasRows() ? (
        // A failed load has no rows to describe, so the generic zero-result
        // copy would claim the filters matched nothing. The failure owns the
        // surface; Retry refetches results (+ matrix scope), it does not start
        // a new scan — the empty state keeps the Scan CTA for that.
        <Box
          data-testid="patterns-error-state"
          className="flex flex-col items-center justify-center gap-2"
        >
          <PatternsErrorCopy detail={m.error()} data-testid="patterns-error" />
          <Button
            size="xs"
            // Live scope is persistently disabled: neutral form treatment
            // instead of the orange fill at reduced opacity.
            variant={liveScope() ? "default" : "filled"}
            onClick={() => m.retryLoad?.()}
            disabled={m.scanning() || liveScope()}
            data-testid="patterns-error-retry"
          >
            Retry
          </Button>
        </Box>
      ) : m.view() === "matrix" && !m.matrixAllActive?.() && m.matrixError() && !m.hasRows() ? (
        // Same ownership rule for the matrix endpoint: with no rows painted the
        // error owns the surface. Showing the zero-result placeholder under
        // this banner would claim the filters matched nothing.
        <Box
          data-testid="patterns-matrix-error-state"
          className="flex flex-col items-center justify-center gap-2"
        >
          <PatternsErrorCopy detail={m.matrixError()} data-testid="patterns-matrix-error" />
          <Button
            size="xs"
            variant={liveScope() ? "default" : "filled"}
            onClick={() => m.retryMatrix?.()}
            disabled={m.matrixLoading() || liveScope()}
            data-testid="patterns-matrix-error-retry"
          >
            Retry
          </Button>
        </Box>
      ) : (m.view() === "matrix" ? m.matrixLoading() : m.loading()) && !m.hasRows() && !m.matrixAllActive?.() ? (
        <ResultsPlaceholder model={m as ResultsPlaceholderModel} loading />
      ) : !m.hasRows() && !m.matrixAllActive?.() ? (
        <ResultsPlaceholder model={m as ResultsPlaceholderModel} loading={false} />
      ) : (
        props.results
      )}
    </Box>
  );
}
