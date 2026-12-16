import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import { TextInput } from "@/ui";
import { IconSearch, IconX } from "@/ui/icons";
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
        lastCommitted = ext;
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
    lastCommitted = ext;
    setValue(ext);
  });

  let committedOnce = false;
  createEffect(() => {
    // Trim on commit (state trims again as the guard for other callers):
    // a spaces-only box commits "" (no query), never a whitespace query.
    const dv = debounced().trim();
    if (!committedOnce) {
      committedOnce = true;
      return;
    }
    // No-op guard: never re-commit an unchanged query (avoids redundant reloads).
    if (dv === external()) return;
    // This effect also re-runs when the external query changes. A debounced
    // value that is unchanged since our last commit — or already stale
    // against the box text — must not re-commit: that bounce is what made
    // Clear-all/reset silently restore the old query instead of clearing it.
    if (dv === lastCommitted) return;
    if (dv !== untrack(value).trim()) return;
    lastCommitted = dv;
    pendingExternal = null;
    props.setFilter("q", dv);
  });

  return (
    <TextInput
      data-testid="patterns-results-search"
      aria-label="Search results… (press / to focus)"
      placeholder="Search results…"
      size="xs"
      w={narrow() ? undefined : 190}
      leftSection={<IconSearch size={14} />}
      rightSection={
        <Show when={value().length > 0}>
          <button
            type="button"
            aria-label="Clear search"
            data-testid="patterns-results-search-clear"
            className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[4px] text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setValue("")}
          >
            <IconX size={12} />
          </button>
        </Show>
      }
      value={value()}
      onChange={setValue}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{ "flex-shrink": 0 }}
    />
  );
}
