import { createSignal, onCleanup, Show, For } from "solid-js";
import { Select, Button, Checkbox, ScrollArea, Text, Badge, Divider, Modal, Stack, Group, Tooltip, ActionIcon } from "@/ui";
import { IconDatabase, IconPlus } from "@/components/common/Icons";
import { fetchWithAuth } from "../../state/auth";
import type { Stock } from "../../types";

import { API_BASE } from "@/api/config";
import { DEFAULT_SCREENER_OPTIONS } from "@/config/constants";
import * as palette from "@/ui/palette";

// This picker's subset and order, derived from the canonical screener
// registry (ids/labels/legacy status live there). The two legacy entries
// keep the picker's historical long display labels.
const PICKER_SCREENER_ORDER = [
  "52w_high",
  "near_52w_breakout",
  "touched_52w_high",
  "trending",
  "high_momentum",
  "buyer_interest",
  "intraday_5m",
  "intraday_10m",
  "intraday_15m",
] as const;
const PICKER_LABEL_OVERRIDES: Partial<Record<string, string>> = {
  near_52w_breakout: "Near 52W Breakout (Legacy)",
  touched_52w_high: "Touched 52W High (Legacy)",
};
const SCREENER_OPTIONS = PICKER_SCREENER_ORDER.flatMap((id) => {
  const entry = DEFAULT_SCREENER_OPTIONS.find((option) => option.id === id);
  return entry ? [{ value: entry.id, label: PICKER_LABEL_OVERRIDES[entry.id] ?? entry.label }] : [];
});

function pctColor(pct: number): string {
  return pct >= 0 ? palette.POSITIVE : palette.NEGATIVE;
}

function formatPrice(p: number): string {
  return "₹" + p.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function formatTouchDate(stock: Stock): string {
  if (stock.last_touched) {
    const d = new Date(stock.last_touched);
    return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  }
  if (stock.days_ago !== null && stock.days_ago !== undefined) {
    if (stock.days_ago === 0) return "Today";
    if (stock.days_ago === 1) return "Yesterday";
    const d = new Date();
    d.setDate(d.getDate() - stock.days_ago);
    return d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  }
  return "-";
}

interface ScreenerSymbolPickerProps {
  symbols: string[];
  onAddSymbols: (newSymbols: string[]) => void;
}

const ROW_H = 30;
const OVERSCAN = 6;

export function ScreenerSymbolPicker(props: ScreenerSymbolPickerProps) {
  const [opened, setOpened] = createSignal(false);
  const [selectedScreener, setSelectedScreener] = createSignal<string>("52w_high");
  const [stocks, setStocks] = createSignal<Stock[]>([]);
  const [isLoading, setIsLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [hasLoaded, setHasLoaded] = createSignal(false);
  const [selectedSet, setSelectedSet] = createSignal<Set<string>>(new Set());
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportH, setViewportH] = createSignal(350);
  let listScrollEl: HTMLDivElement | undefined;
  let windowFrame = 0;

  // Scroll is a high-frequency stream: every tick reads clientHeight (a forced
  // layout) and re-slices the windowed list. Coalesce to one read/rebuild per
  // animation frame; the latest scroll position wins.
  const scheduleWindowMeasure = (el: HTMLDivElement) => {
    listScrollEl = el;
    if (windowFrame) return;
    windowFrame = requestAnimationFrame(() => {
      windowFrame = 0;
      const target = listScrollEl;
      if (!target) return;
      setScrollTop(target.scrollTop);
      setViewportH(target.clientHeight || 350);
    });
  };
  onCleanup(() => {
    if (windowFrame) cancelAnimationFrame(windowFrame);
    windowFrame = 0;
  });

  const windowed = () => {
    const total = stocks().length;
    const start = Math.max(0, Math.floor(scrollTop() / ROW_H) - OVERSCAN);
    const visibleCount = Math.ceil(viewportH() / ROW_H) + OVERSCAN * 2;
    const end = Math.min(total, start + visibleCount);
    return { start, end, total };
  };

  const handleLoad = async () => {
    setIsLoading(true);
    setError(null);
    setHasLoaded(false);
    setSelectedSet(new Set<string>());
    setScrollTop(0);
    if (listScrollEl) listScrollEl.scrollTop = 0;
    try {
      const res = await fetchWithAuth(
        `${API_BASE}/api/screener?provider=upstox&mode=intraday&screener=${selectedScreener()}`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const allStocks: Stock[] = [...(data.approaching || []), ...(data.touched || [])];
      setStocks(allStocks);
      setHasLoaded(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load screener");
    } finally {
      setIsLoading(false);
    }
  };

  const handleAdd = () => {
    const existing = new Set(props.symbols);
    const newSymbols = [...selectedSet()].filter((s) => !existing.has(s));
    if (newSymbols.length > 0) {
      props.onAddSymbols(newSymbols);
    }
    setOpened(false);
  };

  const toggleStock = (symbol: string) => {
    const next = new Set(selectedSet());
    if (next.has(symbol)) next.delete(symbol);
    else next.add(symbol);
    setSelectedSet(next);
  };

  const toggleAll = (checked: boolean) => {
    if (checked) {
      setSelectedSet(new Set(stocks().map((s) => s.symbol)));
    } else {
      setSelectedSet(new Set<string>());
    }
  };

  const toggleTouched = (checked: boolean) => {
    const touchedStocks = stocks().filter((s) => s.touched_52w);
    const next = new Set(selectedSet());
    if (checked) {
      touchedStocks.forEach((s) => next.add(s.symbol));
    } else {
      touchedStocks.forEach((s) => next.delete(s.symbol));
    }
    setSelectedSet(next);
  };

  const allSelected = () => stocks().length > 0 && selectedSet().size === stocks().length;
  const touchedCount = () => stocks().filter((s) => s.touched_52w).length;
  const touchedChecked = () =>
    stocks().length > 0 &&
    stocks().filter((s) => s.touched_52w).every((s) => selectedSet().has(s.symbol));

  return (
    <>
      <Tooltip label="Load symbols from a screener">
        <ActionIcon
          size="sm"
          variant="subtle"
          color="secondary"
          onClick={() => setOpened(true)}
          aria-label="Load symbols from a screener"
          data-testid="screener-picker-btn"
        >
          <IconDatabase size={16} />
        </ActionIcon>
      </Tooltip>

      <Modal
        opened={opened()}
        onClose={() => setOpened(false)}
        title="Load Symbols from Screener"
        size="md"
        data-testid="screener-picker-modal"
      >
        <Stack gap="sm">
          <Group gap="xs" wrap="nowrap" align="center">
            <Select
              size="sm"
              w={260}
              data={SCREENER_OPTIONS}
              value={selectedScreener()}
              onChange={(v) => v && setSelectedScreener(v)}
              data-testid="screener-select"
            />
            <Button
              size="sm"
              variant="light"
              onClick={handleLoad}
              loading={isLoading()}
              leftSection={<IconPlus size={14} />}
              data-testid="screener-load-btn"
            >
              Load
            </Button>
          </Group>

          <Show when={error()}>
            {(err) => (
              <Text size="sm" c="error" data-testid="screener-error">
                {err()}
              </Text>
            )}
          </Show>

          <Show when={isLoading()}>
            <Text size="sm" c="dimmed" ta="center" className="py-md">
              Loading stocks...
            </Text>
          </Show>

          <Show when={!isLoading() && hasLoaded() && stocks().length === 0}>
            <Text size="sm" c="dimmed" ta="center" className="py-md" data-testid="screener-empty">
              No stocks found for this screener.
            </Text>
          </Show>

          <Show when={!isLoading() && stocks().length > 0}>
            <>
              <Group gap="md" align="center">
                <Checkbox
                  size="xs"
                  checked={allSelected()}
                  onChange={(checked) => toggleAll(checked)}
                  label={`All (${stocks().length})`}
                  data-testid="screener-select-all"
                />
                <Show when={touchedCount() > 0}>
                  <Checkbox
                    size="xs"
                    checked={touchedChecked()}
                    indeterminate={!touchedChecked() && [...selectedSet()].some((s) => stocks().find((st) => st.symbol === s)?.touched_52w)}
                    onChange={(checked) => toggleTouched(checked)}
                    label={`Touched (${touchedCount()})`}
                    data-testid="screener-select-touched"
                  />
                </Show>
              </Group>

              <Divider />

              <ScrollArea
                h={350}
                data-testid="screener-stock-list"
                onScroll={(e) => scheduleWindowMeasure(e.currentTarget as HTMLDivElement)}
              >
                <div style={{ height: `${windowed().total * ROW_H}px`, position: "relative" }}>
                  <For each={stocks().slice(windowed().start, windowed().end)}>{(stock, localIdx) => {
                    const idx = () => windowed().start + localIdx();
                    const price = stock.upstox_price || stock.tv_price || 0;
                    const pct = stock.to_52w_high || 0;
                    return (
                      <Group
                        gap="xs"
                        wrap="nowrap"
                        align="center"
                        px="sm"
                        className="cursor-pointer hover:bg-fin-surface-alt"
                        style={{
                          position: "absolute",
                          top: `${idx() * ROW_H}px`,
                          left: "0",
                          right: "0",
                          height: `${ROW_H}px`,
                          "box-sizing": "border-box",
                        }}
                      >
                        <Checkbox
                          size="xs"
                          checked={selectedSet().has(stock.symbol)}
                          onChange={() => toggleStock(stock.symbol)}
                          data-testid={`stock-check-${stock.symbol}`}
                        />
                        <Text size="xs" fw={500} className="font-mono tabular-nums" style={{ width: "88px" }}>
                          {stock.symbol}
                        </Text>
                        <Text size="xs" ta="right" className="font-mono tabular-nums" style={{ width: "82px" }}>
                          {formatPrice(price)}
                        </Text>
                        <Text size="xs" ta="right" c={pctColor(pct)} className="font-mono tabular-nums" style={{ width: "65px" }}>
                          {pct >= 0 ? "+" : ""}{pct.toFixed(1)}%
                        </Text>
                        <Text
                          size="xs"
                          ta="center"
                          c={stock.touched_52w ? "primary" : "dimmed"}
                          className="font-mono tabular-nums"
                          style={{ width: "72px" }}
                        >
                          {stock.touched_52w ? formatTouchDate(stock) : "-"}
                        </Text>
                        <Badge size="sm" variant="light" style={{ width: "36px" }}>
                          {stock.score}
                        </Badge>
                      </Group>
                    );
                  }}</For>
                </div>
              </ScrollArea>
            </>
          </Show>

          <Show when={!isLoading() && stocks().length > 0}>
            <>
              <Divider />
              <Group justify="space-between" align="center">
                <Text size="sm" c="dimmed" className="font-mono tabular-nums">
                  {selectedSet().size} of {stocks().length} selected
                </Text>
                <Button
                  size="sm"
                  disabled={selectedSet().size === 0}
                  onClick={handleAdd}
                  leftSection={<IconPlus size={14} />}
                  data-testid="screener-add-btn"
                >
                  Add {selectedSet().size} &rarr; Symbols
                </Button>
              </Group>
            </>
          </Show>
        </Stack>
      </Modal>
    </>
  );
}
