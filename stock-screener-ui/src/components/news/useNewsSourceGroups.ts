import { createEffect, createMemo, createSignal } from "solid-js";
import type { NewsItem } from "./news-types";

type Accessor<T> = () => T;
/** Accepts either a plain array or a signal accessor. */
function asAccessor<T>(value: T | Accessor<T>): Accessor<T> {
  return typeof value === "function" ? (value as Accessor<T>) : () => value;
}

interface UseNewsSourceGroupsOptions {
  newsItems: NewsItem[] | Accessor<NewsItem[]>;
  autoExpandCount?: number;
}

interface UseNewsSourceGroupsReturn {
  groupedNewsItems: () => Record<string, NewsItem[]>;
  sourceNames: () => string[];
  expandedSources: () => Set<string>;
  toggleSourceExpanded: (source: string) => void;
  expandAll: () => void;
}

export function useNewsSourceGroups(options: UseNewsSourceGroupsOptions): UseNewsSourceGroupsReturn {
  const { autoExpandCount = 2 } = options;
  const newsItems = asAccessor(options.newsItems);

  const [expandedSources, setExpandedSources] = createSignal<Set<string>>(new Set());
  let hasInitialized = false;
  let lastItems: NewsItem[] = [];

  const groupedNewsItems = createMemo<Record<string, NewsItem[]>>((previous) => {
    const items = reconcileNewsItems(lastItems, newsItems());
    // Re-parsed but content-equal batch: keep the previous grouped object so
    // sourceNames and the keyed list do not even re-run.
    if (previous && items === lastItems) return previous;
    lastItems = items;
    return items.reduce<Record<string, NewsItem[]>>((acc, item) => {
      const source = item.source || "Unknown";
      if (!acc[source]) {
        acc[source] = [];
      }
      acc[source].push(item);
      return acc;
    }, {});
  });

  const sourceNames = createMemo(() => sortSourceNamesByLatest(groupedNewsItems()));

  // Only auto-expand on first load, not on every refresh
  createEffect(() => {
    const names = sourceNames();
    if (names.length > 0 && !hasInitialized) {
      hasInitialized = true;
      setExpandedSources(new Set(names.slice(0, autoExpandCount)));
    }
  });

  // Add any new sources to expanded set (don't remove existing ones)
  createEffect(() => {
    const names = sourceNames();
    if (names.length > 0 && hasInitialized) {
      setExpandedSources((prev) => {
        const newSources = names.filter((s) => !prev.has(s));
        if (newSources.length === 0) return prev;
        const next = new Set(prev);
        for (const s of newSources) {
          if (next.size < autoExpandCount) {
            next.add(s);
          }
        }
        return next;
      });
    }
  });

  const toggleSourceExpanded = (source: string) => {
    setExpandedSources((prev) => {
      const next = new Set(prev);
      if (next.has(source)) {
        next.delete(source);
      } else {
        next.add(source);
      }
      return next;
    });
  };

  const expandAll = () => {
    setExpandedSources(new Set(sourceNames()));
  };

  return {
    groupedNewsItems,
    sourceNames,
    expandedSources,
    toggleSourceExpanded,
    expandAll,
  };
}

/**
 * Plain-data structural equality: Object.is at the leaves (so NaN is stable),
 * key-wise for objects, element-wise for arrays. Missing keys equal undefined
 * so a JSON round-trip does not read as a change.
 */
function contentEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;
  if (aIsArray && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!contentEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (
      !contentEqual(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      )
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Keeps the previous instance of every item whose content is unchanged, so a
 * re-parsed batch (API refresh, WS snapshot) does not read as a whole new list
 * to the keyed rows. Returns `prev` itself when the sequence is unchanged.
 */
export function reconcileNewsItems(prev: NewsItem[], incoming: NewsItem[]): NewsItem[] {
  if (prev.length === 0) return incoming;
  const previousById = new Map(prev.map((item) => [item.id, item]));
  let unchanged = prev.length === incoming.length;
  const next = incoming.map((item, index) => {
    const previous = previousById.get(item.id);
    const kept = previous && contentEqual(previous, item) ? previous : item;
    if (kept !== prev[index]) unchanged = false;
    return kept;
  });
  return unchanged ? prev : next;
}

/**
 * Orders sources newest-first by their leading article. The timestamp parse is
 * hoisted out of the comparator: a comparator runs O(n log n) times and parsed
 * the same two dates repeatedly, so large feeds paid for it on every news tick.
 */
export function sortSourceNamesByLatest(
  grouped: Record<string, NewsItem[]>,
  toTime: (iso: string) => number = (iso) => new Date(iso).getTime(),
): string[] {
  const names = Object.keys(grouped);
  const latestBySource = new Map<string, number>();
  for (const source of names) {
    latestBySource.set(source, toTime(grouped[source]?.[0]?.publishedAt || ""));
  }
  // Stable sort preserves insertion order for equal or unparseable timestamps.
  return names.sort((a, b) => latestBySource.get(b)! - latestBySource.get(a)!);
}

export function getSourceOptions(
  sources: { id: string; name: string }[],
): { value: string; label: string }[] {
  return sources.length > 0
    ? [
        { value: "all", label: "All Sources" },
        ...sources.map((s) => ({ value: s.id, label: s.name })),
      ]
    : [{ value: "all", label: "All Sources" }];
}
