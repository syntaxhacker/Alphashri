import { hitChangePct, hitLastPrice } from "@/components/patterns/patternFormat";
import { matchSequence } from "@/components/patterns/sequenceMatch";
import { compareHitsNewest, selectLastN } from "@/components/patterns/selectLastN";
import type { PatternMatrixRow } from "@/components/patterns/symbolMatrix";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import type {
  PatternFilters,
  PatternHitDTO,
  PatternMatrixHitDTO,
  PatternMatrixResponse,
  PatternSummary,
} from "@/types/chartPatterns";

/** Enriched results hits and slim matrix payload hits feed the same merge. */
export type MatrixHitInput = PatternHitDTO | PatternMatrixHitDTO;

/**
 * Only the filter fields that can change which hits survive sequencing.
 * A memo over these fields (with `sameSequenceFilterArgs` as its equality)
 * stays referentially stable while unrelated filters such as `q` or `sort`
 * change, so the expensive derivations downstream do not rescan results.
 */
export interface SequenceFilterArgs {
  enabled: boolean;
  patternIds: string[];
  maxGapDays: number | null;
  maxBarsAgo: number | null;
  stepStatuses: string[];
}

export function sequenceFilterArgs(filters: PatternFilters): SequenceFilterArgs {
  return {
    enabled: !!filters.sequence && (filters.pattern_id?.length ?? 0) >= 2,
    patternIds: filters.pattern_id ?? [],
    maxGapDays: filters.sequence_gap_days ?? 20,
    maxBarsAgo: filters.sequence_max_bars ?? null,
    stepStatuses: filters.sequence_step_status ?? [],
  };
}

function sameOrdered(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function sameSequenceFilterArgs(a: SequenceFilterArgs, b: SequenceFilterArgs): boolean {
  if (
    a.enabled !== b.enabled ||
    a.maxGapDays !== b.maxGapDays ||
    a.maxBarsAgo !== b.maxBarsAgo
  ) {
    return false;
  }
  // Sequence steps are positional; statuses are consumed through a Set.
  const statusesA = new Set(a.stepStatuses);
  const statusesB = new Set(b.stepStatuses);
  return sameOrdered(a.patternIds, b.patternIds) &&
    statusesA.size === statusesB.size &&
    [...statusesA].every((status) => statusesB.has(status));
}

export function sequenceHits(hits: PatternHitDTO[], args: SequenceFilterArgs): PatternHitDTO[] {
  if (!args.enabled) return hits;
  const bySymbol = new Map<string, PatternHitDTO[]>();
  for (const hit of hits) {
    const key = `${hit.symbol}|${hit.timeframe}`;
    const group = bySymbol.get(key);
    if (group) group.push(hit);
    else bySymbol.set(key, [hit]);
  }
  const keep = new Set<number>();
  for (const group of bySymbol.values()) {
    for (const hit of matchSequence(group, args.patternIds, {
      maxGapDays: args.maxGapDays,
      maxBarsAgo: args.maxBarsAgo,
      stepStatuses: args.stepStatuses,
    })) {
      if (hit.id != null) keep.add(hit.id);
    }
  }
  return hits.filter((hit) => hit.id != null && keep.has(hit.id));
}

/**
 * Incremental newest-first ordering for a results feed that only grows.
 *
 * The streamed feed is append-only between query/filter changes, so after the
 * first full sort each flush only needs to order its new hits and merge them
 * into the previous order instead of re-sorting the whole accumulated list
 * (O(n log n) per tick → O(n + k log k)). `prevSorted` must be
 * `sortHitsNewest(prevSource)`; the source index is the final tie-break, so
 * the result is exactly one stable sort of `nextSource`. Returns null when
 * `nextSource` is not a pure extension of `prevSource` (a query change, a
 * filter, a GET fallback), and the caller falls back to a full sort.
 */
export function mergeNewestFirst(
  prevSource: readonly PatternHitDTO[],
  prevSorted: readonly PatternHitDTO[],
  nextSource: readonly PatternHitDTO[],
): PatternHitDTO[] | null {
  if (nextSource.length <= prevSource.length) return null;
  const prevSet = new Set(prevSource);
  let kept = 0;
  for (const hit of nextSource) if (prevSet.has(hit)) kept += 1;
  if (kept !== prevSource.length) return null;
  const sourceIndex = new Map<PatternHitDTO, number>();
  nextSource.forEach((hit, i) => {
    if (!sourceIndex.has(hit)) sourceIndex.set(hit, i);
  });
  const index = (hit: PatternHitDTO): number => sourceIndex.get(hit) ?? 0;
  const order = (a: PatternHitDTO, b: PatternHitDTO): number =>
    compareHitsNewest(a, b) || index(a) - index(b);
  const freshSorted = nextSource.filter((hit) => !prevSet.has(hit)).sort(order);
  const merged: PatternHitDTO[] = [];
  let i = 0;
  let j = 0;
  while (i < prevSorted.length && j < freshSorted.length) {
    merged.push(order(prevSorted[i], freshSorted[j]) <= 0 ? prevSorted[i++] : freshSorted[j++]);
  }
  while (i < prevSorted.length) merged.push(prevSorted[i++]);
  while (j < freshSorted.length) merged.push(freshSorted[j++]);
  // Duplicate references can make the merge shorter than the source; the
  // append assumption no longer holds, so fall back to a full sort.
  return merged.length === nextSource.length ? merged : null;
}

/** Same logical hit: id wins when both carry one, else the matrix identity fields. */
function sameMatrixHit(slim: PatternMatrixHitDTO, enriched: PatternMatrixHitDTO): boolean {
  if (slim.id != null && enriched.id != null) return slim.id === enriched.id;
  return (
    slim.symbol === enriched.symbol &&
    slim.pattern_id === enriched.pattern_id &&
    slim.timeframe === enriched.timeframe
  );
}

/**
 * Whether two matrix row wrappers paint the same thing. The wrapper is rebuilt
 * from the payload row on every feed tick; when its displayed fields and hit
 * references are unchanged the previous wrapper is reused, so
 * PatternSymbolMatrix's row cache (keyed on the row object) survives a poll
 * that only moved the feed's array identity.
 */
function sameMatrixRow(previous: PatternMatrixRow, next: PatternMatrixRow): boolean {
  if (previous === next) return true;
  if (
    previous.symbol !== next.symbol ||
    previous.name !== next.name ||
    previous.ltp !== next.ltp ||
    previous.day_change_pct !== next.day_change_pct ||
    previous.hit_count !== next.hit_count ||
    previous.best !== next.best ||
    previous.timeframes !== next.timeframes
  ) {
    return false;
  }
  const before = previous.hits ?? [];
  const after = next.hits ?? [];
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i += 1) {
    if (before[i] !== after[i]) return false;
  }
  return true;
}

/**
 * Quote merge and per-symbol hit grouping share one pass over the hits.
 * `previousRows` (optional) is the last output: a row whose painted content is
 * unchanged keeps its object identity instead of being rebuilt on every poll.
 */
export function buildMatrixRows(
  rows: PatternMatrixRow[],
  hits: MatrixHitInput[],
  history: number,
  allowedTimeframes?: string[],
  previousRows?: readonly PatternMatrixRow[],
): PatternMatrixRow[] {
  const previousBySymbol =
    previousRows && previousRows.length > 0
      ? new Map(previousRows.map((row) => [row.symbol, row]))
      : null;
  const bySymbol = new Map<string, MatrixHitInput[]>();
  const quotes = new Map<string, { ltp: number | null; change: number | null; explicit: boolean }>();
  for (const hit of hits) {
    const group = bySymbol.get(hit.symbol);
    if (group) group.push(hit);
    else bySymbol.set(hit.symbol, [hit]);

    const prev = quotes.get(hit.symbol);
    const ltp = hitLastPrice(hit);
    // Day change is `day_change_pct` only (`hitChangePct`): the start→end
    // pattern-window move is a different measurement and must never stand in
    // for it — card/list/narrow already show "—" for the same hit.
    const change = hitChangePct(hit);
    const explicit = change != null;
    quotes.set(hit.symbol, {
      ltp: prev?.ltp ?? ltp,
      change: change ?? (prev?.explicit ? prev.change : null),
      explicit: explicit || (prev?.explicit ?? false),
    });
  }
  return rows
    .filter(
      (row) =>
        bySymbol.has(row.symbol) ||
        // A payload row with a cell for an allowed TF is real even when its
        // hit is absent from `hits` (the slim list is capped/filtered): keep
        // it so the TF map can still render instead of the row vanishing.
        (allowedTimeframes != null &&
          allowedTimeframes.some((tf) => row.timeframes?.[tf] != null)),
    )
    .map((row) => {
      const quote = quotes.get(row.symbol);
      const slimBest = row.best;
      const hitsForSymbol = bySymbol.get(row.symbol) ?? [];
      // The matrix payload strips candles, but the results feed carries the
      // same logical hit enriched. Swap the payload only; the pick comes
      // from the slim row (backend best) in every mode.
      const best = slimBest
        ? hitsForSymbol.find((hit) => sameMatrixHit(slimBest, hit)) ?? slimBest
        : slimBest;
      const selectedHits = selectLastN(hitsForSymbol, history);
      // The feed carries only the primary TF, so in a multi-TF matrix the
      // backend's latest-per-TF slim hits for other TFs must ride along:
      // without them those cells stay glyph-only chips-less and the
      // component's best-of over feed hits diverges from the backend best
      // the stepper uses. Feed-TF payload hits are skipped (the enriched
      // feed hit is their replacement), which keeps single-TF rows — and
      // single-TF matrix-All sections — byte-identical to before.
      const feedTimeframes = new Set(hitsForSymbol.map((hit) => hit.timeframe));
      const allowed = allowedTimeframes ? new Set(allowedTimeframes) : null;
      const secondaryHits: PatternMatrixHitDTO[] = [];
      const seen: MatrixHitInput[] = [...selectedHits];
      for (const hit of [...(row.hits ?? []), ...(slimBest ? [slimBest] : [])]) {
        if (!hit.timeframe || feedTimeframes.has(hit.timeframe)) continue;
        if (allowed && !allowed.has(hit.timeframe)) continue;
        if (seen.some((kept) => sameMatrixHit(hit, kept))) continue;
        seen.push(hit);
        secondaryHits.push(hit);
      }
      // Cell-map coverage: every allowed TF the payload reports a cell for
      // keeps a hit even when the slim hit list dropped it. Resolve by the
      // cell's best_id first, then by the TF itself.
      if (allowed) {
        const candidates = [...(row.hits ?? []), ...(slimBest ? [slimBest] : [])];
        for (const tf of allowed) {
          const cell = row.timeframes?.[tf];
          if (!cell) continue;
          if (seen.some((hit) => hit.timeframe === tf)) continue;
          const resolved =
            (cell.best_id != null
              ? candidates.find((hit) => hit.id === cell.best_id) ??
                (slimBest?.id === cell.best_id ? slimBest : undefined)
              : undefined) ?? candidates.find((hit) => hit.timeframe === tf);
          if (!resolved || seen.some((kept) => sameMatrixHit(resolved, kept))) continue;
          seen.push(resolved);
          secondaryHits.push(resolved);
        }
      }
      const next: PatternMatrixRow = {
        ...row,
        ltp: quote?.ltp ?? row.ltp ?? slimBest?.end_price ?? null,
        day_change_pct: quote?.change ?? row.day_change_pct ?? null,
        hits: [...selectedHits, ...secondaryHits],
        hit_count: hitsForSymbol.length + secondaryHits.length,
        best,
      };
      const previous = previousBySymbol?.get(row.symbol);
      return previous && sameMatrixRow(previous, next) ? previous : next;
    });
}

export function summarizeDisplay(
  base: PatternSummary | null,
  latest: PatternHitDTO[],
  // Pagination context kept for the call-site contract; the counts below are
  // always recounted from the displayed items. When every result is loaded
  // the recount matches the server summary (modulo client-side narrowing such
  // as history/index-group), and when the feed is paginated it stays honest
  // instead of presenting server totals as in-view counts.
  _resultCount: number,
  _total: number,
): PatternSummary | null {
  if (!base) return base;
  const patternCounts: Record<string, number> = {};
  const familyCounts: Record<string, number> = {};
  let confirmed = 0;
  let bullish = 0;
  let bearish = 0;
  for (const hit of latest) {
    if (hit.status === "confirmed") confirmed += 1;
    if (hit.direction === "bullish") bullish += 1;
    if (hit.direction === "bearish") bearish += 1;
    patternCounts[hit.pattern_id] = (patternCounts[hit.pattern_id] ?? 0) + 1;
    familyCounts[hit.family] = (familyCounts[hit.family] ?? 0) + 1;
  }
  return {
    ...base,
    patterns: latest.length,
    in_view: latest.length,
    confirmed,
    bullish,
    bearish,
    pattern_counts: patternCounts,
    family_counts: familyCounts,
  };
}

/** Backend best rank (`_matrix_rank_key`): confidence desc, then bars_ago asc. */
function compareBestHit(a: MatrixHitInput, b: MatrixHitInput): number {
  const confA = a.confidence ?? Number.NEGATIVE_INFINITY;
  const confB = b.confidence ?? Number.NEGATIVE_INFINITY;
  if (confA !== confB) return confB - confA;
  return (a.bars_ago ?? Number.POSITIVE_INFINITY) - (b.bars_ago ?? Number.POSITIVE_INFINITY);
}

/**
 * All-timeframes summary derived from the visible TF-columns sections.
 * Hits are deduped across sections (by id when present, else the
 * symbol/timeframe/pattern/date identity). Header counts are union-SYMBOL
 * counts, not hit counts: Patterns and In view are the deduped symbol
 * union (a symbol hit on three TFs is one row of the matrix, so the header
 * reconciles with the TF-columns union and the per-TF header counts), and
 * Confirmed counts symbols with at least one raw-`confirmed` hit (never
 * `display_status`). Bull/Bear counts each symbol once, by its best hit's
 * direction: the section rows' backend `best` wins when that hit is itself
 * visible, ranked across sections by the backend rank; otherwise the
 * symbol's visible hits are ranked the same way. A best that is not among
 * the visible hits never leaks into the counts. `pattern_counts` /
 * `family_counts` stay deduped HIT counts (the filter-rail contract), and
 * scan-level facts come from `base` when present. Returns null when the
 * sections carry no visible hits, so callers keep the existing zero/empty
 * summary states unchanged.
 */
export function summarizeMatrixAllDisplay(
  base: PatternSummary | null,
  sections: Array<{
    rows: Array<{ symbol?: string; best?: MatrixHitInput | null; hits?: MatrixHitInput[] | null }>;
  }>,
  fallbackDataThrough?: string | null,
): PatternSummary | null {
  const seen = new Set<string>();
  const hits: MatrixHitInput[] = [];
  const hitsBySymbol = new Map<string, MatrixHitInput[]>();
  for (const section of sections) {
    for (const row of section.rows) {
      for (const hit of row.hits ?? []) {
        const key =
          hit.id != null
            ? `id:${hit.id}|${hit.symbol}|${hit.timeframe}`
            : `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date ?? ""}|${hit.end_date ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push(hit);
        const group = hitsBySymbol.get(hit.symbol);
        if (group) group.push(hit);
        else hitsBySymbol.set(hit.symbol, [hit]);
      }
    }
  }
  if (hits.length === 0) return null;
  const patternCounts: Record<string, number> = {};
  const familyCounts: Record<string, number> = {};
  for (const hit of hits) {
    patternCounts[hit.pattern_id] = (patternCounts[hit.pattern_id] ?? 0) + 1;
    familyCounts[hit.family] = (familyCounts[hit.family] ?? 0) + 1;
  }
  // Backend bests per symbol, restricted to hits that are actually visible
  // in the sections (the matched deduped hit, so ranking uses visible data).
  const backendBestsBySymbol = new Map<string, MatrixHitInput[]>();
  for (const section of sections) {
    for (const row of section.rows) {
      const best = row.best;
      if (!best) continue;
      const group = hitsBySymbol.get(best.symbol ?? row.symbol ?? "");
      const matched = group?.find((hit) => sameMatrixHit(best as PatternMatrixHitDTO, hit as PatternMatrixHitDTO));
      if (!matched) continue;
      const bests = backendBestsBySymbol.get(matched.symbol);
      if (bests) {
        if (!bests.includes(matched)) bests.push(matched);
      } else {
        backendBestsBySymbol.set(matched.symbol, [matched]);
      }
    }
  }
  let confirmed = 0;
  let bullish = 0;
  let bearish = 0;
  for (const [symbol, symbolHits] of hitsBySymbol) {
    if (symbolHits.some((hit) => hit.status === "confirmed")) confirmed += 1;
    const pool = backendBestsBySymbol.get(symbol) ?? symbolHits;
    let bestHit: MatrixHitInput | null = null;
    for (const hit of pool) {
      if (!bestHit || compareBestHit(hit, bestHit) < 0) bestHit = hit;
    }
    if (bestHit?.direction === "bullish") bullish += 1;
    else if (bestHit?.direction === "bearish") bearish += 1;
  }
  const unionSymbols = hitsBySymbol.size;
  return {
    scanned: base?.scanned ?? null,
    patterns: unionSymbols,
    in_view: unionSymbols,
    confirmed,
    forming: base?.forming ?? null,
    bullish,
    bearish,
    data_through: base?.data_through ?? fallbackDataThrough ?? null,
    last_scan_at: base?.last_scan_at ?? null,
    pattern_counts: patternCounts,
    family_counts: familyCounts,
  };
}

export function usedMatrixTimeframes(data: PatternMatrixResponse | null): string[] {
  const used = new Set<string>();
  for (const row of data?.rows ?? []) {
    for (const tf of Object.keys(row.timeframes)) used.add(tf);
  }
  return (data?.timeframes ?? []).filter((tf) => used.has(tf));
}

/** Index of the next docked hit; `-1` when there is nothing to step through. */
export function stepIndex(length: number, current: number, delta: number): number {
  if (length <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : length - 1;
  return (((current + delta) % length) + length) % length;
}

/**
 * Merge a preset patch onto the staged draft as a complete filter state:
 * keys the preset does not mention reset to defaults. The symbol scope is
 * exempt (a preset must not silently empty a custom universe), and so is
 * the results search `q` — it is not a rail control, so resetting it here
 * would wipe a query the user cannot see while the filter modal is open.
 * An explicit preset `q` (including "") still wins.
 */
export function mergePresetOntoFilters(
  prev: PatternFilters,
  patch: Partial<PatternFilters>,
): PatternFilters {
  const merged: PatternFilters = {
    ...DEFAULT_PATTERN_FILTERS,
    ...patch,
    symbols: prev.symbols,
    symbol: prev.symbol,
  };
  if (patch.q == null) merged.q = prev.q ?? "";
  return merged;
}

export function sameFilters(a: PatternFilters, b: PatternFilters): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof PatternFilters>;
  for (const key of keys) {
    const av = a[key];
    const bv = b[key];
    if (Array.isArray(av) || Array.isArray(bv)) {
      const as = [...((av ?? []) as unknown[])].map(String).sort().join("|");
      const bs = [...((bv ?? []) as unknown[])].map(String).sort().join("|");
      if (as !== bs) return false;
    } else if ((av ?? null) !== (bv ?? null)) {
      return false;
    }
  }
  return true;
}
