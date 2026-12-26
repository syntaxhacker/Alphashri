import { Show, createMemo, type JSX } from "solid-js";
import { Box, Button, Text } from "@/ui";
import { AppliedFilters } from "@/components/patterns/AppliedFilters";
import { SCAN_PROGRESS_BANNER_HEIGHT_PX, ScanProgress } from "@/components/patterns/ScanProgress";
import { isLiveUniverse } from "@/state/chartPatterns";
import { PATTERNS_USA_GUIDANCE, type PatternsPageModel } from "./usePatternsPage";
import { PatternsErrorCopy, UPSTOX_CONNECT_HINT } from "@/components/patterns/PatternsErrorCopy";
import { DegradedNotice, degradedCodeCopy } from "@/components/common/DegradedNotice";
import { ResultsPlaceholder, type ResultsPlaceholderModel } from "./ResultsPlaceholder";
import { livePausedChip } from "./livePlaceholder";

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
    apiError?: PatternsPageModel["apiError"];
    matrixApiError?: PatternsPageModel["matrixApiError"];
    liveStatus?: PatternsPageModel["liveStatus"];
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
  // The placeholder that owns the results area while nothing is painted.
  const loadingPlaceholder = () =>
    (m.view() === "matrix" ? m.matrixLoading() : m.loading()) &&
    !m.hasRows() &&
    !m.matrixAllActive?.();
  // The banner needs both a scan and painted hits, and it must not stack on
  // the loading placeholder: that placeholder already renders the same scan
  // progress as a block, so a banner above it would announce the job twice.
  // Reserving its slot in any other state leaves a 34px dead band.
  const bannerCanRender = () =>
    m.scanActive() && m.filteredLatest().length > 0 && !loadingPlaceholder();
  // Only a recognised outage code earns the degraded notice: an unknown
  // failure keeps Patterns' fixed copy (never a raw upstream message).
  const degradedError = () => {
    const err = m.apiError?.() ?? null;
    return err && degradedCodeCopy(err.code) ? err : null;
  };
  const degradedMatrixError = () => {
    const err = m.matrixApiError?.() ?? null;
    return err && degradedCodeCopy(err.code) ? err : null;
  };
  const credentialMessage = (code: string | null | undefined) =>
    code === "upstox_credential_missing" ? UPSTOX_CONNECT_HINT : undefined;
  // Live-loop pause reason while rows are painted (the placeholder owns the
  // zero-row case). Kept here so it stays visible however the results slot
  // re-renders.
  const livePaused = createMemo(() => {
    if (!liveScope() || !m.hasRows()) return null;
    return livePausedChip(m.liveStatus?.());
  });
  return (
    <Box data-testid="patterns-results-surface" className="flex flex-1 min-h-0 h-0 min-w-0 flex-col gap-2 overflow-hidden bg-fin-bg">
      {!m.usaUnavailable?.() && m.activeChips().length > 0 ? (
        <AppliedFilters
          filters={m.filters()}
          patterns={m.patterns()}
          setFilter={m.setFilter}
          resetFilters={m.resetFilters}
        />
      ) : null}

      <Show when={livePaused()}>
        {(paused) => (
          <Box
            data-testid="patterns-live-paused"
            role="status"
            aria-live="polite"
            title={paused().detail}
            className="flex shrink-0 items-center gap-1.5 rounded-fin border border-fin-warning/40 bg-fin-warning/10 px-2 py-1 text-xs text-fin-warning"
          >
            <span aria-hidden="true" className="inline-block size-1.5 rounded-full bg-fin-warning" />
            <Text size="xs" fw={600} c="warning">
              {paused().headline}
            </Text>
            <Text size="xs" c="dimmed" data-testid="patterns-live-paused-reason">
              {`· ${paused().reason}`}
            </Text>
          </Box>
        )}
      </Show>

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
      ) : bannerCanRender() ? (
        // The slot and the banner mount together: a scan with no painted hits
        // shows its block progress in the placeholder, so an empty reserved
        // band would only push the placeholder down.
        <Box
          data-testid="patterns-scan-progress-slot"
          className="shrink-0"
          style={{ "min-height": `${SCAN_PROGRESS_BANNER_HEIGHT_PX}px` }}
        >
          <ScanProgress
            job={m.job()}
            scanning={m.scanning()}
            universe={m.universe()}
            timeframe={m.timeframe()}
            variant="banner"
          />
        </Box>
      ) : null}

      {m.error() && m.hasRows() ? (
        // Error banner over painted rows (list, grid, matrix or TF-columns):
        // Retry refetches the failed results load (same handler as the
        // no-rows error state) instead of leaving a full-width dead end.
        <Box data-testid="patterns-error-banner" className="flex items-center gap-2">
          {degradedError() ? (
            <DegradedNotice
              layout="band"
              class="flex-1"
              error={degradedError()}
              message={credentialMessage(degradedError()?.code)}
              onRetry={() => m.retryLoad?.()}
              data-testid="patterns-error"
              retryTestId="patterns-error-retry"
            />
          ) : (
            <>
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
            </>
          )}
        </Box>
      ) : null}

      {m.view() === "matrix" && !m.matrixAllActive?.() && m.matrixError() && m.hasRows() ? (
        // Stale rows stay painted under the failure; the retry re-requests the
        // matrix scope instead of leaving the banner as a dead end.
        <Box data-testid="patterns-matrix-error-banner" className="flex items-center gap-2">
          {degradedMatrixError() ? (
            <DegradedNotice
              layout="band"
              class="flex-1"
              error={degradedMatrixError()}
              message={credentialMessage(degradedMatrixError()?.code)}
              onRetry={() => m.retryMatrix?.()}
              data-testid="patterns-matrix-error"
              retryTestId="patterns-matrix-error-retry"
            />
          ) : (
            <>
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
            </>
          )}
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
          {degradedError() ? (
            <DegradedNotice
              class="w-full"
              error={degradedError()}
              message={credentialMessage(degradedError()?.code)}
              onRetry={() => m.retryLoad?.()}
              data-testid="patterns-error"
              retryTestId="patterns-error-retry"
            />
          ) : (
            <>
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
            </>
          )}
        </Box>
      ) : m.view() === "matrix" && !m.matrixAllActive?.() && m.matrixError() && !m.hasRows() ? (
        // Same ownership rule for the matrix endpoint: with no rows painted the
        // error owns the surface. Showing the zero-result placeholder under
        // this banner would claim the filters matched nothing.
        <Box
          data-testid="patterns-matrix-error-state"
          className="flex flex-col items-center justify-center gap-2"
        >
          {degradedMatrixError() ? (
            <DegradedNotice
              class="w-full"
              error={degradedMatrixError()}
              message={credentialMessage(degradedMatrixError()?.code)}
              onRetry={() => m.retryMatrix?.()}
              data-testid="patterns-matrix-error"
              retryTestId="patterns-matrix-error-retry"
            />
          ) : (
            <>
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
            </>
          )}
        </Box>
      ) : loadingPlaceholder() ? (
        <ResultsPlaceholder model={m as ResultsPlaceholderModel} loading />
      ) : !m.hasRows() && !m.matrixAllActive?.() ? (
        <ResultsPlaceholder model={m as ResultsPlaceholderModel} loading={false} />
      ) : (
        props.results
      )}
    </Box>
  );
}
