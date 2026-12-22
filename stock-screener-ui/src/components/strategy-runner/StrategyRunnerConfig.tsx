import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import {
  Group,
  Box,
  Text,
  Button,
  MultiSelect,
  ActionIcon,
  Badge,
  useDebouncedValue,
} from "@/ui";
import { IconPlayerPlay, IconPlayerStop, IconRotate, IconX } from "../common/Icons";
import { searchSymbols } from "../../api/symbols";
import type { SymbolResult } from "../../api/symbols";
import { ScreenerSymbolPicker } from "../replay/ScreenerSymbolPicker";
import { TradingDatePicker } from "../common/TradingDatePicker";
import type { StrategyRunnerConfig, BotInfo } from "../../types/strategyRunner";

interface Props {
  config: StrategyRunnerConfig;
  bots: BotInfo[];
  isRunning: boolean;
  progress: { currentBot: number; totalBots: number; currentBotName: string };
  setConfig: (partial: Partial<StrategyRunnerConfig>) => void;
  loadBots: () => Promise<void>;
  startRunner: () => void;
  stopRunner: () => void;
  reset: () => void;
}

function getMaxDate(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Typing in the symbol picker is debounced before hitting the symbol API. */
export const RUNNER_SYMBOL_SEARCH_DEBOUNCE_MS = 300;

export function StrategyRunnerConfig(props: Props) {
  const maxDate = getMaxDate();

  const [symbolSearch, setSymbolSearch] = createSignal("");
  // 300ms between keystrokes and the symbol lookup; the shared hook owns the
  // timer and clears it on re-run/unmount.
  const [debouncedSymbolSearch] = useDebouncedValue(
    symbolSearch,
    RUNNER_SYMBOL_SEARCH_DEBOUNCE_MS,
  );
  const [symbolOptions, setSymbolOptions] = createSignal<{ value: string; label: string }[]>([]);

  onMount(() => {
    void props.loadBots();
  });

  createEffect(() => {
    const q = debouncedSymbolSearch();
    if (!q) {
      setSymbolOptions([]);
      return;
    }
    let cancelled = false;
    searchSymbols(q, 20).then((results: SymbolResult[]) => {
      if (!cancelled) {
        setSymbolOptions(results.map((r) => ({ value: r.symbol, label: `${r.symbol} - ${r.name}` })));
      }
    });
    onCleanup(() => { cancelled = true; });
  });

  const allWatchlistSymbols = createMemo(() =>
    Array.from(new Set(props.bots.flatMap((b) => b.watchlist))),
  );

  const handleAddAllSymbols = () => {
    props.setConfig({ symbols: allWatchlistSymbols() });
  };

  return (
    <Box data-testid="sr-config-bar">
      <Group gap="sm" wrap="wrap" align="flex-end">
        <Box data-testid="sr-bot-select">
          <MultiSelect
            size="sm"
            w={260}
            aria-label="Bots"
            data={props.bots.map((b) => ({ value: b.uuid, label: b.name }))}
            value={props.config.bot_uuids}
            onChange={(v) => props.setConfig({ bot_uuids: v })}
            searchable
            clearable
            placeholder="Select bots..."
            nothingFoundMessage="No bots found"
          />
        </Box>

        <Group gap="xs" align="flex-start">
          <Box>
            <TradingDatePicker
              w={140}
              maxDate={maxDate}
              value={props.config.date}
              onChange={(v) => props.setConfig({ date: v })}
              placeholder="From"
              data-testid="sr-date-from"
            />
          </Box>
          <Box>
            <TradingDatePicker
              w={140}
              maxDate={maxDate}
              value={props.config.end_date}
              onChange={(v) => props.setConfig({ end_date: v })}
              placeholder="To"
              data-testid="sr-date-to"
            />
          </Box>
        </Group>

        <Group gap={4} align="center">
          <ScreenerSymbolPicker
            symbols={props.config.symbols}
            onAddSymbols={(newSymbols) => props.setConfig({ symbols: [...props.config.symbols, ...newSymbols] })}
          />
          <MultiSelect
            size="sm"
            w={220}
            aria-label="Symbols"
            data-testid="sr-symbols-select"
            data={symbolOptions()}
            value={props.config.symbols}
            onChange={(v) => props.setConfig({ symbols: v })}
            searchable
            searchValue={symbolSearch()}
            onSearchChange={(v) => setSymbolSearch(v)}
            clearable
            hidePickedOptions
            placeholder="Search symbols..."
            nothingFoundMessage="No symbols found"
          />
          <Show when={allWatchlistSymbols().length > 0}>
            <Button
              size="sm"
              variant="subtle"
              color="secondary"
              data-testid="sr-add-all-symbols"
              onClick={handleAddAllSymbols}
            >
              All watchlist
            </Button>
          </Show>
        </Group>

        <Show
          when={props.isRunning}
          fallback={
            <Group gap="xs" align="center">
              <Button
                size="sm"
                leftSection={<IconPlayerPlay size={16} />}
                disabled={props.config.bot_uuids.length === 0 || !props.config.date}
                onClick={props.startRunner}
                data-testid="sr-run-btn"
              >
                Run
              </Button>
              <Show when={props.config.date}>
                <ActionIcon
                  size="sm"
                  variant="subtle"
                  color="secondary"
                  aria-label="Reset strategy runner config"
                  data-testid="sr-reset"
                  onClick={props.reset}
                >
                  <IconRotate size={16} />
                </ActionIcon>
              </Show>
            </Group>
          }
        >
          <Button
            size="sm"
            color="error"
            variant="filled"
            leftSection={<IconPlayerStop size={16} />}
            onClick={props.stopRunner}
            data-testid="sr-stop-btn"
          >
            Stop
          </Button>
        </Show>
      </Group>

      <Show when={props.config.symbols.length > 0}>
        <Box data-testid="sr-selected-symbols" mt={4}>
          <For each={props.config.symbols.slice(0, 10)}>
            {(sym) => (
              <Badge
                data-testid={`sr-selected-symbol-${sym.toUpperCase().replace(/[^A-Z0-9]+/g, "-")}`}
                variant="outline"
                size="sm"
                className="mr-1 mb-1"
                rightSection={
                  <ActionIcon
                    size="xs"
                    variant="transparent"
                    color="secondary"
                    className="cursor-pointer"
                    data-testid={`sr-remove-symbol-${sym.toUpperCase().replace(/[^A-Z0-9]+/g, "-")}`}
                    onClick={() => props.setConfig({ symbols: props.config.symbols.filter((s) => s !== sym) })}
                    aria-label={`Remove ${sym}`}
                  >
                    <IconX size={12} />
                  </ActionIcon>
                }
              >
                {sym}
              </Badge>
            )}
          </For>
          <Show when={props.config.symbols.length > 10}>
            <Text size="xs" c="dimmed" span>
              +{props.config.symbols.length - 10} more
            </Text>
          </Show>
        </Box>
      </Show>
    </Box>
  );
}
