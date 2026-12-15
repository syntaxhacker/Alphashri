import type { JSX } from "solid-js";
import { Box, Button } from "@/ui";
import { AppliedFilters } from "@/components/patterns/AppliedFilters";
import { ScanProgress } from "@/components/patterns/ScanProgress";
import { isLiveUniverse } from "@/state/chartPatterns";
import type { PatternsPageModel } from "./usePatternsPage";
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
  >;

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
      <AppliedFilters
        filters={m.filters()}
        patterns={m.patterns()}
        setFilter={m.setFilter}
        resetFilters={m.resetFilters}
      />

      {m.scanActive() && m.filteredLatest().length > 0 ? (
        <ScanProgress
          job={m.job()}
          scanning={m.scanning()}
          universe={m.universe()}
          timeframe={m.timeframe()}
          variant="banner"
        />
      ) : null}

      {m.error() && m.hasRows() ? <PatternsErrorCopy detail={m.error()} data-testid="patterns-error" /> : null}

      {m.view() === "matrix" && m.matrixError() ? (
        <PatternsErrorCopy detail={m.matrixError()} data-testid="patterns-matrix-error" />
      ) : null}

      {m.error() && !m.hasRows() ? (
        // A failed scan has no rows to describe, so the generic zero-result
        // copy would claim the filters matched nothing. The failure owns the
        // surface and offers the same scan action as its retry.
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
            onClick={m.scan}
            disabled={m.scanning() || liveScope()}
            data-testid="patterns-error-retry"
          >
            Retry
          </Button>
        </Box>
      ) : (m.view() === "matrix" ? m.matrixLoading() : m.loading()) && !m.hasRows() ? (
        <ResultsPlaceholder model={m as ResultsPlaceholderModel} loading />
      ) : !m.hasRows() ? (
        <ResultsPlaceholder model={m as ResultsPlaceholderModel} loading={false} />
      ) : (
        props.results
      )}
    </Box>
  );
}
