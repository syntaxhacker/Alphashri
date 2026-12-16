import { For } from "solid-js";
import { Box, Button, Chip, Text } from "@/ui";
import { isLiveUniverse } from "@/state/chartPatterns";
import { ScanProgress } from "@/components/patterns/ScanProgress";
import { PATTERNS_EMPTY_COPY } from "@/components/patterns/patternFormat";
import { PatternGridSkeleton } from "@/components/patterns/PatternSkeleton";
import { normalizeSearchQuery } from "@/state/chartPatterns";
import type { PatternsPageModel } from "./usePatternsPage";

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
};

export interface ResultsPlaceholderProps {
  model: ResultsPlaceholderModel;
  loading: boolean;
}

/** Loading and zero-result states for the Scan panel. */
export function ResultsPlaceholder(props: ResultsPlaceholderProps) {
  // The surface model substitutes the display label for the universe id
  // (PatternsPage `displayUniverse`); `isLiveUniverse` covers every form.
  const liveScope = () => isLiveUniverse(props.model.universe());
  const searchText = () => normalizeSearchQuery(props.model.filters?.().q);
  // An empty set under a restrictive filter (search included) is caused by
  // the filter, not by a missing scan — claiming "run a scan" sends the user
  // to re-scan results that already exist. The chip-derived fallback keeps
  // model doubles without the memo honest (sort alone never restricts).
  const restrictiveEmpty = () =>
    !props.model.emptyCustom() &&
    (props.model.restrictiveFilters?.() ??
      props.model.activeChips().some((chip) => chip.group !== "Sort"));

  return (
    <>
      {props.loading ? (
        <Box
          data-testid="patterns-loading"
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
            <PatternGridSkeleton />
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
          className="flex flex-col items-center justify-center gap-2 rounded-fin border border-dashed border-fin-border bg-fin-surface px-2 py-4 text-center"
        >
          <Text size="sm" c="dimmed">
            {PATTERNS_EMPTY_COPY}
          </Text>
          <Text size="xs" c="dimmed" data-testid="patterns-empty-detail">
            {props.model.emptyCustom()
              ? "Custom scope is empty — paste or add symbols before scanning."
              : restrictiveEmpty()
                ? searchText()
                  ? `No patterns match "${searchText()}" in the current results.`
                  : "No patterns match the active filters in the current results."
                : liveScope()
                  ? "Live Intraday updates automatically during market hours."
                  : `No results yet for ${props.model.universe()} · ${props.model.timeframe()} — run a scan.`}
          </Text>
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
              <Button
                size="xs"
                variant="subtle"
                onClick={props.model.resetFilters}
                data-testid="patterns-empty-reset"
              >
                Clear all
              </Button>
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
