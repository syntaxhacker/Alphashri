import { Show, createMemo, createSignal } from "solid-js";
import { Stack, Box, Button, Checkbox, CopyButton, Text, Modal } from "@/ui";
import { IconCopy, IconCheck, IconX } from "./icons";
import { ScreenerEmpty } from "./ScreenerEmpty";
import { ScreenerLoading } from "./ScreenerLoading";
import { ScreenerErrorPanel } from "./ScreenerErrorPanel";
import { ScreenerSection } from "./ScreenerSection";
import { getColumnsForScreener } from "./columns";
import {
  profileMetaById,
  selectedSymbols,
  subscribeToSelection,
  clearSelectedSymbols,
} from "../../state";
import { hasScreenerResults } from "../../hooks/useScreenerState";
import { normalizeScreenerId } from "../../api/screenerQuery";
import { useStoreSnapshot } from "../../hooks/useStoreSubscription";
import { useWatchlistStore } from "../../state/watchlistStore";
import type { Stock } from "../../types";
import type { ApiError } from "../../api/apiError";

const WEEK52_PROFILE_IDS = new Set(["52w_high", "near_52w_breakout", "touched_52w_high"]);

/**
 * Structural equality for re-parsed DTOs. A poll replaces the payload with
 * fresh objects (and fresh nested objects/arrays), so value equality must
 * recurse through plain containers; `Object.is` keeps NaN equal to itself
 * instead of marking a row changed forever. Only plain objects and arrays are
 * compared structurally: a Date/Map/class instance compares by identity, so an
 * enriched row is treated as changed rather than falsely reused.
 */
function contentEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (!Array.isArray(a)) {
    const proto = Object.getPrototypeOf(a);
    if ((proto !== Object.prototype && proto !== null) || Object.getPrototypeOf(b) !== proto) return false;
  }
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!contentEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
  }
  return true;
}

/**
 * Identity-preserving reconcile for a stock list across ticks. The table keys
 * row slots by object identity, so handing it fresh instances rebuilt every
 * mounted row (all its cells) even when no field changed. A row keeps its
 * previous instance while content-equal; the previous array is returned when
 * the whole sequence is reused, so downstream memos do not even re-run. One
 * row's real update still arrives as a new object and renders.
 */
function createStableStocks() {
  const cache = new Map<string, Stock>();
  let last: Stock[] = [];
  return (rows: Stock[]): Stock[] => {
    const seen = new Set<string>();
    const next = rows.map((row, index) => {
      // Same key scheme as the table's row slots: symbol, then symbol#index
      // for a duplicate symbol.
      const base = row.symbol;
      const key = seen.has(base) ? `${base}#${index}` : base;
      seen.add(key);
      const previous = cache.get(key);
      const kept = previous && previous !== row && contentEqual(previous, row) ? previous : row;
      cache.set(key, kept);
      return kept;
    });
    // Rows that left the result set must not pin their payload forever.
    if (cache.size > seen.size) {
      for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key);
    }
    if (last.length === next.length && next.every((row, i) => row === last[i])) return last;
    last = next;
    return next;
  };
}

function CopySymbolsAction(props: { stocks: Stock[]; testId: string }) {
  const value = () => props.stocks.map((s) => s.symbol).join(",");
  return (
    <CopyButton value={value()}>
      {({ copied, copy }) => (
        <Button
          size="xs"
          variant="subtle"
          color={copied ? "success" : "secondary"}
          onClick={copy}
          data-testid={props.testId}
        >
          {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
          {copied ? "Copied" : "TV symbols"}
        </Button>
      )}
    </CopyButton>
  );
}

interface Props {
  approachingStocks: Stock[];
  touchedStocks: Stock[];
  isLoading: boolean;
  error?: string | null;
  /** Typed detail behind `error` (code + Retry-After) for the degraded notice. */
  apiError?: ApiError | null;
  onRefresh: () => void;
  onSymbolClick: (symbol: string) => void;
  onSymbolHover: (symbol: string | null) => void;
  onReplayOptions?: (symbol: string) => void;
  activeScreener: string;
}

export function ScreenerContent(props: Props) {
  const meta = () => profileMetaById[props.activeScreener];
  const scoreFormula = () => meta()?.score_formula || "";

  const watchlist = useWatchlistStore();
  const selection = useStoreSnapshot(subscribeToSelection, () => selectedSymbols);
  const isWeek52 = () => WEEK52_PROFILE_IDS.has(normalizeScreenerId(props.activeScreener));
  const selectedStocks = createMemo<Stock[]>(() => {
    if (!isWeek52()) return [];
    const selected = new Set(selection());
    if (selected.size === 0) return [];
    const bySymbol = new Map<string, Stock>();
    for (const stock of [...props.approachingStocks, ...props.touchedStocks]) {
      if (selected.has(stock.symbol) && !bySymbol.has(stock.symbol)) {
        bySymbol.set(stock.symbol, stock);
      }
    }
    return [...bySymbol.values()];
  });
  const [bulkDialogOpen, setBulkDialogOpen] = createSignal(false);
  const [bulkUse52wAlert, setBulkUse52wAlert] = createSignal(true);
  const [bulkBusy, setBulkBusy] = createSignal(false);
  const [bulkMessage, setBulkMessage] = createSignal<string | null>(null);
  const [bulkError, setBulkError] = createSignal<string | null>(null);
  const closeBulkDialog = () => {
    if (!bulkBusy()) {
      setBulkDialogOpen(false);
      setBulkError(null);
    }
  };
  const confirmBulkAdd = async () => {
    if (bulkBusy()) return;
    const stocks = selectedStocks();
    if (stocks.length === 0) return;
    setBulkBusy(true);
    setBulkError(null);
    try {
      const result = await watchlist.bulkAdd(
        stocks.map((stock) => {
          const ref = stock.high_52w;
          const useAlert = bulkUse52wAlert() && Number.isFinite(ref) && ref > 0;
          return {
            symbol: stock.symbol,
            market: "india" as const,
            ...(useAlert
              ? { alerts: [{ kind: "price_above" as const, params: { threshold: ref } }] }
              : {}),
          };
        }),
      );
      if (!result.saved) {
        setBulkError(result.error ?? watchlist.store.error ?? "Could not add to watchlist");
        return;
      }
      setBulkMessage(
        `Added ${result.added} to watchlist${result.skipped > 0 ? ` (${result.skipped} already present)` : ""}`,
      );
      clearSelectedSymbols();
      setBulkDialogOpen(false);
    } finally {
      setBulkBusy(false);
    }
  };

  // Columns and the rank-ordered copy depend on the profile and section, not on
  // the snapshot. Rebuilding them per tick handed ScreenerTable a new columns
  // array (every cell definition re-created) and, through the section list, a
  // new section object that remounted the whole table.
  const approachingColumns = createMemo(() =>
    getColumnsForScreener(props.activeScreener, "approaching"),
  );
  const touchedColumns = createMemo(() =>
    getColumnsForScreener(props.activeScreener, "touched"),
  );
  // The section orders by the backend-stamped approach_rank (fresh, unknown,
  // retest); a missing rank keeps the backend's own order (stable sort, all
  // equal). The backend sorts approaching by has_live_data/to_52w_high, not by
  // rank, so this ordering lives here.
  const keepApproachingStocks = createStableStocks();
  const keepTouchedStocks = createStableStocks();
  const orderedApproaching = createMemo(() =>
    keepApproachingStocks(
      [...props.approachingStocks].sort((a, b) => (a.approach_rank ?? 1) - (b.approach_rank ?? 1)),
    ),
  );
  const stableTouched = createMemo(() => keepTouchedStocks(props.touchedStocks));
  const touchedSymbols = createMemo(
    () => new Set(stableTouched().map((stock) => stock.symbol)),
  );
  const noTouchedSymbols = new Set<string>();

  // Sections exist iff their stock array is non-empty, so this is the same
  // boolean the hook's hasResults getter derives — one predicate, one place.
  const hasResults = () => hasScreenerResults(props.approachingStocks, props.touchedStocks);
  const showLoading = () => props.isLoading && !hasResults();
  const showError = () => !!props.error && !showLoading();
  const showEmpty = () => !showLoading() && !showError() && !hasResults();

  // Loading / error / empty are mutually-exclusive content states: each replaces
  // the table region rather than sitting above it. Unlike the inline-filter band,
  // none is an additive 0↔N row that pushes a visible table down, so no height
  // reservation is needed here — they are transient by design.
  return (
    <Show when={!showLoading()} fallback={<ScreenerLoading />}>
      <Show when={!showError()} fallback={<ScreenerErrorPanel error={props.error ?? ""} apiError={props.apiError} onRefresh={props.onRefresh} />}>
        <Show
          when={!showEmpty()}
          fallback={<ScreenerEmpty />}
        >
          <Stack
            gap={8}
            w="100%"
            p={0}
            data-testid="screener-sections"
            className="flex min-h-0 flex-1 flex-col items-stretch overflow-hidden"
          >
            <Show when={selectedStocks().length > 0}>
              <Box
                data-testid="screener-52w-bulk-bar"
                className="flex flex-shrink-0 items-center gap-2 rounded-sm border border-fin-border bg-fin-surface px-2 py-1"
              >
                <Text size="xs">{selectedStocks().length} selected</Text>
                <Button
                  size="xs"
                  variant="light"
                  aria-label="Add selected rows to watchlist"
                  data-testid="screener-52w-bulk-add-watchlist"
                  onClick={() => {
                    setBulkError(null);
                    setBulkDialogOpen(true);
                  }}
                >
                  Add to watchlist ({selectedStocks().length})
                </Button>
              </Box>
            </Show>
            <Show when={bulkMessage()}>
              <Box
                role="status"
                data-testid="screener-52w-bulk-add-result"
                className="flex flex-shrink-0 items-center gap-2 rounded-sm border border-fin-border bg-fin-surface px-2 py-1"
              >
                <Text size="xs">{bulkMessage()}</Text>
                <Button
                  size="xs"
                  variant="subtle"
                  aria-label="Dismiss watchlist message"
                  data-testid="screener-52w-bulk-add-result-dismiss"
                  onClick={() => setBulkMessage(null)}
                >
                  <IconX size={12} />
                </Button>
              </Box>
            </Show>
            <Show when={props.approachingStocks.length > 0}>
              <ScreenerSection
                title={`${meta()?.section_labels?.primary || "Primary"} (${props.approachingStocks.length})`}
                description={meta()?.section_descriptions?.primary || ""}
                testId="screener-approaching-section"
                stocks={orderedApproaching()}
                columns={approachingColumns()}
                badgeLabel={undefined}
                scoreFormula={scoreFormula()}
                action={<CopySymbolsAction stocks={orderedApproaching()} testId="copy-approaching-symbols" />}
                touchedSymbols={noTouchedSymbols}
                onSymbolClick={props.onSymbolClick}
                onSymbolHover={props.onSymbolHover}
                onReplayOptions={props.onReplayOptions}
                section="approaching"
                tableId={`screener.${props.activeScreener}.approaching`}
              />
            </Show>
            <Show when={props.touchedStocks.length > 0}>
              <ScreenerSection
                title={`${meta()?.section_labels?.secondary || "Secondary"} (${props.touchedStocks.length})`}
                description={meta()?.section_descriptions?.secondary || ""}
                testId="screener-touched-section"
                stocks={stableTouched()}
                columns={touchedColumns()}
                badgeLabel={undefined}
                scoreFormula={scoreFormula()}
                action={<CopySymbolsAction stocks={stableTouched()} testId="copy-touched-symbols" />}
                touchedSymbols={touchedSymbols()}
                onSymbolClick={props.onSymbolClick}
                onSymbolHover={props.onSymbolHover}
                onReplayOptions={props.onReplayOptions}
                section="touched"
                tableId={`screener.${props.activeScreener}.touched`}
              />
            </Show>
            <Modal
              opened={bulkDialogOpen()}
              onClose={closeBulkDialog}
              title={
                <Text size="sm" fw={700} data-testid="screener-52w-bulk-add-title">
                  Add {selectedStocks().length} to watchlist
                </Text>
              }
              size="xs"
              padding="sm"
              withCloseButton={false}
              data-testid="screener-52w-bulk-add-dialog"
            >
              <Box className="flex flex-col gap-2">
                <Checkbox
                  size="sm"
                  label="Alert me above 52W high"
                  aria-label="Alert me above 52W high"
                  data-testid="screener-52w-bulk-add-alert"
                  checked={bulkUse52wAlert()}
                  onChange={(checked) => setBulkUse52wAlert(checked)}
                />
                <Show when={bulkUse52wAlert()}>
                  <Text size="xs" c="dimmed">
                    Adds a price-above alert at each stock's 52W high.
                  </Text>
                </Show>
                <Show when={bulkError()}>
                  <Text size="xs" c="error" data-testid="screener-52w-bulk-add-error">
                    {bulkError()}
                  </Text>
                </Show>
                <Box className="flex items-center justify-end gap-2">
                  <Button
                    size="xs"
                    variant="subtle"
                    data-testid="screener-52w-bulk-add-cancel"
                    disabled={bulkBusy()}
                    onClick={closeBulkDialog}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="xs"
                    variant="light"
                    data-testid="screener-52w-bulk-add-confirm"
                    disabled={bulkBusy() || selectedStocks().length === 0}
                    onClick={() => void confirmBulkAdd()}
                  >
                    Add to watchlist
                  </Button>
                </Box>
              </Box>
            </Modal>
          </Stack>
        </Show>
      </Show>
    </Show>
  );
}
