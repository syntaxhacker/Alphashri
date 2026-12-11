import { Show, For, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { Stack, Box, Button, Checkbox, CopyButton, Paper, Text } from "@/ui";
import { IconCopy, IconCheck, IconX } from "./icons";
import { ScreenerEmpty } from "./ScreenerEmpty";
import { ScreenerLoading } from "./ScreenerLoading";
import { ScreenerErrorPanel } from "./ScreenerErrorPanel";
import { ScreenerSection } from "./ScreenerSection";
import { getColumnsForScreener } from "./columns";
import {
  subscribe,
  profileMetaById,
  selectedSymbols,
  subscribeToSelection,
  clearSelectedSymbols,
} from "../../state";
import { hasScreenerResults } from "../../hooks/useScreenerState";
import { useStoreSnapshot } from "../../hooks/useStoreSubscription";
import { useWatchlistStore } from "../../state/watchlistStore";
import type { Stock } from "../../types";

const WEEK52_PROFILE_IDS = new Set(["52w_high", "near_52w_breakout", "touched_52w_high"]);

function normalizeScreenerId(id: string): string {
  return id.startsWith("builtin:") ? id.slice("builtin:".length) : id;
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

interface SectionConfig {
  key: "approaching" | "touched";
  stocks: Stock[];
  label: string;
  description: string;
  columns: ReturnType<typeof getColumnsForScreener>;
  touchedSymbols: Set<string>;
  copyTestId: string;
}

interface Props {
  approachingStocks: Stock[];
  touchedStocks: Stock[];
  isLoading: boolean;
  error?: string | null;
  onRefresh: () => void;
  onSymbolClick: (symbol: string) => void;
  onSymbolHover: (symbol: string | null) => void;
  onReplayOptions?: (symbol: string) => void;
  activeScreener: string;
}

export function ScreenerContent(props: Props) {
  const store = useStoreSnapshot(subscribe, () => profileMetaById);
  const meta = () => store()[props.activeScreener];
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
  createEffect(() => {
    if (!bulkDialogOpen()) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeBulkDialog();
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));
    return undefined;
  });

  const sections = createMemo<SectionConfig[]>(() => {
    const m = meta();
    const sl = m?.section_labels;
    const sd = m?.section_descriptions;
    const result: SectionConfig[] = [];

    if (props.approachingStocks.length > 0) {
      // Backend approach_rank orders the section (fresh, unknown, retest);
      // a missing rank keeps the backend's own order (stable sort, all equal).
      const ordered = [...props.approachingStocks].sort(
        (a, b) => (a.approach_rank ?? 1) - (b.approach_rank ?? 1),
      );
      result.push({
        key: "approaching",
        stocks: ordered,
        label: `${(sl?.primary || "Primary")} (${props.approachingStocks.length})`,
        description: sd?.primary || "",
        columns: getColumnsForScreener(props.activeScreener, "approaching"),
        touchedSymbols: new Set<string>(),
        copyTestId: "copy-approaching-symbols",
      });
    }
    if (props.touchedStocks.length > 0) {
      result.push({
        key: "touched",
        stocks: props.touchedStocks,
        label: `${(sl?.secondary || "Secondary")} (${props.touchedStocks.length})`,
        description: sd?.secondary || "",
        columns: getColumnsForScreener(props.activeScreener, "touched"),
        touchedSymbols: new Set(props.touchedStocks.map((stock) => stock.symbol)),
        copyTestId: "copy-touched-symbols",
      });
    }
    return result;
  });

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
      <Show when={!showError()} fallback={<ScreenerErrorPanel error={props.error ?? ""} onRefresh={props.onRefresh} />}>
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
            <For each={sections()}>
              {(section) => (
                <ScreenerSection
                  title={section.label}
                  description={section.description}
                  testId={`screener-${section.key}-section`}
                  stocks={section.stocks}
                  columns={section.columns}
                  badgeLabel={undefined}
                  scoreFormula={scoreFormula()}
                  action={<CopySymbolsAction stocks={section.stocks} testId={section.copyTestId} />}
                  touchedSymbols={section.touchedSymbols}
                  onSymbolClick={props.onSymbolClick}
                  onSymbolHover={props.onSymbolHover}
                  onReplayOptions={props.onReplayOptions}
                  section={section.key}
                  tableId={`screener.${props.activeScreener}.${section.key}`}
                />
              )}
            </For>
            <Show when={bulkDialogOpen()}>
              <Box
                role="dialog"
                aria-modal="true"
                aria-label="Add selected rows to watchlist"
                data-testid="screener-52w-bulk-add-dialog"
                className="fixed inset-0 z-[1400] flex items-center justify-center"
                onClick={closeBulkDialog}
              >
                <Box className="absolute inset-0 bg-fin-bg/70" />
                <Paper
                  elevation={0}
                  className="relative w-[340px] max-w-[92vw] rounded-sm border border-fin-border bg-fin-surface p-3"
                  onClick={(event: MouseEvent) => event.stopPropagation()}
                >
                  <Box className="flex flex-col gap-2">
                    <Text size="sm" fw={700} data-testid="screener-52w-bulk-add-title">
                      Add {selectedStocks().length} to watchlist
                    </Text>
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
                </Paper>
              </Box>
            </Show>
          </Stack>
        </Show>
      </Show>
    </Show>
  );
}
