import type {
  JobDTO,
  PatternDef,
  PatternFilters,
  PatternHitDTO,
  PatternSummary,
  TFSpec,
  Universe,
} from "@/types/chartPatterns";
import type { IndexGroup } from "@/config/indexGroups";
import type { ApiError } from "@/api/apiError";
import type { ReplayScanArgs } from "@/components/patterns/ReplayScanControl";
import type { SortEntry } from "@/components/common/TanStackTable";
import type { PatternDockSelection } from "@/hooks/usePatternUrlSync";

export type ViewMode = "matrix" | "list" | "grid";

export interface PatternsPageProps {
  timeframes: TFSpec[];
  universes: Universe[];
  patterns: PatternDef[];
  timeframe: string;
  setTimeframe: (value: string) => void;
  selectedTimeframes?: string[];
  setSelectedTimeframes?: (value: string[]) => void;
  /** Matrix-only "All timeframes" selection; concrete TF state is untouched. */
  matrixAllTimeframes?: boolean;
  setMatrixAllTimeframes?: (value: boolean) => void;
  lookbackBars: number | null;
  setLookbackBars: (value: number | null) => void;
  universe: string;
  setUniverse: (value: string) => void;
  filters: PatternFilters;
  setFilter: (key: string, value: any) => void;
  resetFilters: () => void;
  applyFilters: (filters: Partial<PatternFilters>) => void;
  customUniverse: string;
  selectSymbols: (symbols: string[]) => void;
  job: JobDTO | null;
  scanning: boolean;
  queuePosition: number | null;
  summary: PatternSummary | null;
  results: PatternHitDTO[];
  total: number;
  streaming?: boolean;
  loading: boolean;
  error: string | null;
  /** Retry-After carried by a scan 429, so Scan stays disabled until it clears. */
  scanRetryAfterMs?: number | null;
  /** Typed failure detail (code + Retry-After) behind `error`; optional for model doubles. */
  apiError?: ApiError | null;
  scan: () => void;
  refresh: () => void;
  /** Clear cached candles for the scope + timeframe and re-scan fresh. */
  forceRefresh: () => void;
  scanReplay?: (args: ReplayScanArgs) => void;
  replayAsOf?: string | null;
  tab?: "scan" | "watch";
  setTab?: (tab: "scan" | "watch") => void;
  defaultView?: ViewMode;
  view?: ViewMode;
  setView?: (view: ViewMode) => void;
  indexGroup?: IndexGroup;
  setIndexGroup?: (group: IndexGroup) => void;
  members?: string | null;
  setMembers?: (indexId: string | null) => void;
  /**
   * Controlled table/header sort (URL-owned when hosted by PatternsContainer).
   * Omitted = the page's local `usePatternListSorting` state.
   */
  listSorting?: SortEntry[];
  setListSorting?: (next: SortEntry[]) => void;
  reseedListSorting?: (railSort?: string) => void;
  /**
   * URL/container-owned open chart-dock selection (`chart`/`ctf`/`asof`/
   * `cfrom`). Undefined = page-local dock only; null = no dock.
   */
  dockSelection?: PatternDockSelection | null;
  setDockSelection?: (next: PatternDockSelection | null) => void;
}
