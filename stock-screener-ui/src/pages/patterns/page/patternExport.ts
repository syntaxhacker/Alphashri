import type { PatternHitDTO, PatternMatrixHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import type { ViewMode } from "./types";

export interface PatternExportState {
  matrixAllActive: boolean;
  view: ViewMode;
  matrixAllSections: ReadonlyArray<{ rows: readonly PatternMatrixRow[] }>;
  filteredLatest: readonly PatternHitDTO[];
  filteredMatrixRows: readonly PatternMatrixRow[];
  /** Rows in the list table's rendered (post-sort) order, once mounted. */
  listOrder: readonly PatternHitDTO[] | null;
  /** Rows in the matrix table's visible (filtered+sorted) order, once mounted. */
  matrixOrder: readonly PatternMatrixRow[] | null;
  /** Hits in the card grid's displayed (locally filtered/sorted) order. */
  gridOrder: readonly PatternHitDTO[] | null;
}

/**
 * Pick the hit rows a CSV/symbol export should contain: the rows currently
 * rendered after page filters, view-local filters and header sorting.
 */
export function selectPatternExportHits(
  state: PatternExportState,
): Array<PatternHitDTO | PatternMatrixHitDTO> {
  if (state.matrixAllActive) {
    return state.matrixAllSections.flatMap((section) =>
      section.rows.flatMap((row) => row.hits),
    );
  }
  if (state.view === "matrix") {
    return (state.matrixOrder ?? state.filteredMatrixRows).flatMap((row) => row.hits);
  }
  if (state.view === "grid") {
    return [...(state.gridOrder ?? state.filteredLatest)];
  }
  return [...(state.listOrder ?? state.filteredLatest)];
}
