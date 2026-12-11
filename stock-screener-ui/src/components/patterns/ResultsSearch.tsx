import { createEffect, createSignal, onCleanup, untrack } from "solid-js";
import { TextInput } from "@/ui";
import { IconSearch } from "@/ui/icons";
import type { PatternFilters } from "@/types/chartPatterns";
import { usePatternsNarrow } from "./narrowLayout";

/**
 * `PatternFilters.q` is added by the symbols/q filter feature. Read it
 * defensively so this control also works against older filter payloads.
 */
type FiltersWithQuery = PatternFilters & { q?: string };

export interface ResultsSearchProps {
  filters: PatternFilters;
  setFilter: (key: string, value: any) => void;
}

/** Read the free-text results query from a filter payload. */
export function readResultsQuery(filters: PatternFilters): string {
  const q = (filters as FiltersWithQuery).q;
  return typeof q === "string" ? q : "";
}

/**
 * Compact client-side text filter over the currently loaded results. Commits a
 * debounced `filters.q` so typing does not spam the results endpoint.
 */
export function ResultsSearch(props: ResultsSearchProps) {
  const narrow = usePatternsNarrow();
  const external = () => readResultsQuery(props.filters);
  const [value, setValue] = createSignal(external());
  const [debounced, setDebounced] = createSignal(external());
  const [focused, setFocused] = createSignal(false);
  let debounceTimer: number | undefined;

  createEffect(() => {
    const v = value();
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => setDebounced(v), 300);
    onCleanup(() => window.clearTimeout(debounceTimer));
  });

  let lastCommitted: string | null = null;
  // Streaming/store churn re-emits the pre-commit q while typing; only a
  // *changed* external value is news, and it must not clobber in-progress text.
  let lastSeenExternal = external();
  let pendingExternal: string | null = null;
  createEffect(() => {
    const ext = external();
    const isFocused = focused();
    if (ext === lastSeenExternal) {
      if (!isFocused && pendingExternal === ext && untrack(value) === untrack(debounced)) {
        pendingExternal = null;
        setValue(ext);
      }
      return;
    }
    lastSeenExternal = ext;
    if (ext === lastCommitted) {
      pendingExternal = null;
      return;
    }
    if (isFocused || untrack(value) !== untrack(debounced)) {
      pendingExternal = ext;
      return;
    }
    pendingExternal = null;
    setValue(ext);
  });

  let committedOnce = false;
  createEffect(() => {
    const dv = debounced();
    if (!committedOnce) {
      committedOnce = true;
      return;
    }
    // No-op guard: never re-commit an unchanged query (avoids redundant reloads).
    if (dv === external()) return;
    lastCommitted = dv;
    pendingExternal = null;
    props.setFilter("q", dv);
  });

  return (
    <TextInput
      data-testid="patterns-results-search"
      aria-label="Search results…"
      placeholder="Search results…"
      size="xs"
      w={narrow() ? undefined : 190}
      leftSection={<IconSearch size={14} />}
      value={value()}
      onChange={setValue}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{ "flex-shrink": 0 }}
    />
  );
}
