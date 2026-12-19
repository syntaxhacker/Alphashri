import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { Alert, Box, Button, NumberInput, Select, Text, Textarea } from "@/ui";
import * as palette from "@/ui/palette";
import { alpha } from "@/ui/alpha";
import { IconPlayerPlay } from "@/components/common/Icons";
import type { Strategy } from "../../types/backtest";
import type {
  WalkForwardRequest,
  WalkForwardResponse,
  WalkForwardWindowMode,
} from "../../types/walkforward";
import { runWalkForward } from "../../api/walkforward";
import { DEFAULT_DAYS } from "../../state/backtest";
import { getStrategyDefaults } from "../../config/backtestDefaults";
import { formatPnl } from "../../utils/ui-helpers";
import { TanStackTable } from "../common/TanStackTable";
import {
  buildWalkForwardColumns,
  WFO_WINDOWS_TABLE_MIN_WIDTH,
  type WalkForwardWindowRow,
} from "./WalkForwardPanel.columns";

// Option B (backtest/walkforward_api.py WEEK42_STRATEGY_IDS): week42 ids
// ignore `days` and run over the full cached daily history, mirroring their
// run() semantics, so v1 excludes them from the walk-forward selector only.
// The normal backtest strategy select is unchanged and still lists them.
// Keep in lockstep with `backtest/adapters/__init__.py` WEEK42_STRATEGY_IDS
// (and `backtest/strategies/__init__.py` STRATEGIES, which is what makes
// these ids appear in GET /api/backtest/strategies in the first place).
export const WFO_EXCLUDED_IDS: ReadonlySet<string> = new Set([
  "accum_breakout",
  "accum_adx_gated",
  "gap_and_go",
  "high52w_vol",
  "failed_breakdown",
  "ema_stack",
  "ema_stack_nogate",
  "adx_breakout",
  "adx_breakout_nogate",
  "rsi_thrust",
  "base_20d",
  "base_52w",
]);

// Backend example values: day triplet from the day-mode success case in
// tests/test_walkforward_api.py (`train_days: 10, test_days: 5, step_days: 5`);
// bar triplet from that file's shared `_body()` example (100/50/50).
const DEFAULT_DAY_WINDOW = { train_days: 10, test_days: 5, step_days: 5 };
const DEFAULT_BAR_WINDOW = { train_bars: 100, test_bars: 50, step_bars: 50 };

interface WalkForwardPanelProps {
  strategies: Strategy[];
  initialSymbols?: string[];
}

function parseSymbols(text: string): string[] {
  const seen = new Set<string>();
  const symbols: string[] = [];
  for (const raw of text.split(/[\s,]+/)) {
    const symbol = raw.trim().toUpperCase();
    if (symbol && !seen.has(symbol)) {
      seen.add(symbol);
      symbols.push(symbol);
    }
  }
  return symbols;
}

export function WalkForwardPanel(props: WalkForwardPanelProps) {
  const [strategyId, setStrategyId] = createSignal("orb");
  const [symbolsText, setSymbolsText] = createSignal(
    props.initialSymbols?.length ? props.initialSymbols.join(", ") : "NETWEB, SBILIFE",
  );
  const [windowMode, setWindowMode] = createSignal<WalkForwardWindowMode>("days");
  const [trainDays, setTrainDays] = createSignal(DEFAULT_DAY_WINDOW.train_days);
  const [testDays, setTestDays] = createSignal(DEFAULT_DAY_WINDOW.test_days);
  const [stepDays, setStepDays] = createSignal(DEFAULT_DAY_WINDOW.step_days);
  const [trainBars, setTrainBars] = createSignal(DEFAULT_BAR_WINDOW.train_bars);
  const [testBars, setTestBars] = createSignal(DEFAULT_BAR_WINDOW.test_bars);
  const [stepBars, setStepBars] = createSignal(DEFAULT_BAR_WINDOW.step_bars);
  const [isRunning, setIsRunning] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [result, setResult] = createSignal<WalkForwardResponse | null>(null);
  const symbolsId = createUniqueId();

  const strategyOptions = createMemo(() =>
    props.strategies
      .filter((s) => !WFO_EXCLUDED_IDS.has(s.id.toLowerCase()))
      .map((s) => ({ value: s.id, label: s.name })),
  );

  const effectiveStrategyId = createMemo(() => {
    const wanted = strategyId().toLowerCase();
    return (
      strategyOptions().find((o) => o.value.toLowerCase() === wanted)?.value ??
      strategyOptions()[0]?.value ??
      ""
    );
  });

  const parsedSymbols = createMemo(() => parseSymbols(symbolsText()));

  const windowRows = createMemo<WalkForwardWindowRow[]>(() => {
    const perSymbol = result()?.per_symbol;
    if (!perSymbol) return [];
    return Object.entries(perSymbol).flatMap(([symbol, per]) =>
      (per.windows ?? []).map((w) => ({
        ...w,
        symbol,
        rowKey: `${symbol}-${w.window_idx}`,
      })),
    );
  });

  const windowColumns = buildWalkForwardColumns();

  const handleRun = async () => {
    const strategy = effectiveStrategyId();
    const symbols = parsedSymbols();
    if (!strategy) {
      setError("Select a strategy to run walk-forward.");
      return;
    }
    if (symbols.length === 0) {
      setError("Enter at least one symbol.");
      return;
    }
    const triplet =
      windowMode() === "days"
        ? { train_days: trainDays(), test_days: testDays(), step_days: stepDays() }
        : { train_bars: trainBars(), test_bars: testBars(), step_bars: stepBars() };
    if (Object.values(triplet).some((v) => !Number.isInteger(v))) {
      setError("Train, test and step must be whole numbers (no decimals).");
      return;
    }
    if (Object.values(triplet).some((v) => !Number.isFinite(v) || v < 1)) {
      setError("Train, test and step must all be at least 1.");
      return;
    }

    const request: WalkForwardRequest = {
      strategy_id: strategy,
      symbols,
      params: getStrategyDefaults(strategy),
      days: DEFAULT_DAYS,
      include_costs: true,
      ...triplet,
    };

    setError(null);
    setResult(null);
    setIsRunning(true);
    try {
      setResult(await runWalkForward(request));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Walk-forward request failed");
    } finally {
      setIsRunning(false);
    }
  };

  const unit = () => (windowMode() === "days" ? "days" : "bars");
  const trainValue = () => (windowMode() === "days" ? trainDays() : trainBars());
  const testValue = () => (windowMode() === "days" ? testDays() : testBars());
  const stepValue = () => (windowMode() === "days" ? stepDays() : stepBars());
  const setTrainValue = (v: number) => {
    setError(null);
    if (windowMode() === "days") setTrainDays(v);
    else setTrainBars(v);
  };
  const setTestValue = (v: number) => {
    setError(null);
    if (windowMode() === "days") setTestDays(v);
    else setTestBars(v);
  };
  const setStepValue = (v: number) => {
    setError(null);
    if (windowMode() === "days") setStepDays(v);
    else setStepBars(v);
  };

  return (
    <Box className="@container flex flex-col gap-2 p-2" data-testid="walkforward-panel">
      <Text size="xs" c="dimmed" className="leading-snug">
        Rolling walk-forward: parameters are picked on each train window only
        and applied to the following test window. Week-42 strategies are
        excluded in v1 (Option B).
      </Text>

      <Box className="flex flex-col gap-1 min-w-0">
        <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "0.5px", "text-transform": "uppercase", "line-height": 1.2 }}>
          Strategy
        </Text>
        <Select
          data-testid="wfo-strategy-select"
          aria-label="Strategy"
          placeholder="Select strategy"
          value={effectiveStrategyId() || null}
          onChange={(v) => v && setStrategyId(v)}
          data={strategyOptions()}
          size="sm"
          searchable
          w="100%"
        />
      </Box>

      <Box className="flex flex-col gap-1 min-w-0">
        <label for={symbolsId}>
          <Text span size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "0.5px", "text-transform": "uppercase", "line-height": 1.2 }}>
            Symbols (comma list)
          </Text>
        </label>
        <Textarea
          id={symbolsId}
          data-testid="wfo-symbols-input"
          value={symbolsText()}
          onChange={(v) => setSymbolsText(v)}
          placeholder="NETWEB, SBILIFE"
          size="sm"
          minRows={2}
          w="100%"
        />
      </Box>

      <Box className="grid grid-cols-2 gap-2 items-start @2xl:grid-cols-4">
        <Box className="flex flex-col gap-1 min-w-0">
          <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "0.5px", "text-transform": "uppercase", "line-height": 1.2 }}>
            Window mode
          </Text>
          <Select
            data-testid="wfo-window-mode-select"
            aria-label="Window mode"
            value={windowMode()}
            onChange={(v) => v && setWindowMode(v as WalkForwardWindowMode)}
            data={[
              { value: "days", label: "Day windows" },
              { value: "bars", label: "Bar windows" },
            ]}
            size="sm"
            w="100%"
          />
        </Box>
        <Box className="flex flex-col gap-1 min-w-0">
          <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "0.5px", "text-transform": "uppercase", "line-height": 1.2 }}>
            Train {unit()}
          </Text>
          <NumberInput
            data-testid="wfo-train-input"
            aria-label={`Train ${unit()}`}
            value={trainValue()}
            onChange={(v) => setTrainValue(Number(v) || 0)}
            min={1}
            step={1}
            size="sm"
            w="100%"
          />
        </Box>
        <Box className="flex flex-col gap-1 min-w-0">
          <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "0.5px", "text-transform": "uppercase", "line-height": 1.2 }}>
            Test {unit()}
          </Text>
          <NumberInput
            data-testid="wfo-test-input"
            aria-label={`Test ${unit()}`}
            value={testValue()}
            onChange={(v) => setTestValue(Number(v) || 0)}
            min={1}
            step={1}
            size="sm"
            w="100%"
          />
        </Box>
        <Box className="flex flex-col gap-1 min-w-0">
          <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "0.5px", "text-transform": "uppercase", "line-height": 1.2 }}>
            Step {unit()}
          </Text>
          <NumberInput
            data-testid="wfo-step-input"
            aria-label={`Step ${unit()}`}
            value={stepValue()}
            onChange={(v) => setStepValue(Number(v) || 0)}
            min={1}
            step={1}
            size="sm"
            w="100%"
          />
        </Box>
      </Box>

      <Box className="flex items-center justify-end gap-2">
        <Button
          variant="filled"
          size="sm"
          onClick={() => void handleRun()}
          disabled={isRunning() || parsedSymbols().length === 0 || strategyOptions().length === 0}
          loading={isRunning()}
          data-testid="wfo-run-btn"
          className="w-full justify-center @sm:w-auto"
          leftSection={isRunning() ? undefined : <IconPlayerPlay size={12} />}
        >
          {isRunning() ? "Running…" : "Run walk-forward"}
        </Button>
      </Box>

      <Show when={isRunning()}>
        <div role="status" aria-live="polite">
          <Text size="xs" c="dimmed" data-testid="wfo-loading">
            Running walk-forward…
          </Text>
        </div>
      </Show>

      <Show when={error()}>
        {(message) => (
          <Alert color="error" variant="filled" data-testid="wfo-error">
            {message()}
          </Alert>
        )}
      </Show>

      <Show when={result()}>
        {(data) => {
          const totals = () => data().totals;
          const netPnl = () => totals().oos_net_pnl ?? null;
          const netTone = () => {
            const value = netPnl();
            return value == null ? palette.TEXT_MUTED : value > 0 ? palette.POSITIVE : value < 0 ? palette.NEGATIVE : palette.TEXT;
          };
          const symbolsTone = () =>
            totals().symbols_succeeded < totals().symbols_tested ? palette.WARNING : palette.POSITIVE;
          return (
          <Box className="flex flex-col gap-2" data-testid="wfo-results">
            <Box
              className="flex flex-col gap-2 rounded-fin border border-fin-border p-2"
              data-testid="wfo-totals"
              style={{ "background-color": palette.SURFACE }}
            >
              <Box className="flex items-center justify-between gap-2">
                <Box className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    style={{ width: "6px", height: "6px", "border-radius": "50%", "flex-shrink": 0, "background-color": palette.INFO }}
                  />
                  <Text size="xs" fw={700} style={{ color: palette.TEXT, "letter-spacing": "0.5px", "text-transform": "uppercase" }}>
                    Out-of-sample
                  </Text>
                </Box>
                <Show when={data().from_cache}>
                  <span
                    data-testid="wfo-cache-badge"
                    className="rounded-fin px-1.5 py-0.5 text-ui-micro"
                    style={{
                      color: palette.INFO,
                      "background-color": alpha(palette.INFO, 0.14),
                      border: `1px solid ${alpha(palette.INFO, 0.32)}`,
                    }}
                  >
                    cached
                  </span>
                </Show>
              </Box>
              <Box className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
                <Box
                  className="flex min-w-0 flex-col gap-0.5 rounded-fin border px-2 py-1.5"
                  style={{
                    "border-color": netPnl() != null && netPnl() !== 0
                      ? alpha(netPnl()! > 0 ? palette.POSITIVE : palette.NEGATIVE, 0.35)
                      : palette.BORDER,
                    "background-color": netPnl() != null && netPnl() !== 0
                      ? alpha(netPnl()! > 0 ? palette.POSITIVE : palette.NEGATIVE, 0.09)
                      : palette.SURFACE_ALT,
                  }}
                >
                  <Text size="xs" c="dimmed" style={{ "letter-spacing": "0.4px", "text-transform": "uppercase" }}>Net P&amp;L</Text>
                  <Text
                    size="sm"
                    fw={700}
                    data-testid="wfo-net-pnl"
                    style={{ color: netTone(), "font-variant-numeric": "tabular-nums" }}
                  >
                    {netPnl() != null ? formatPnl(netPnl()!) : "—"}
                    <span class="sr-only"> net</span>
                  </Text>
                </Box>
                <Box
                  className="flex min-w-0 flex-col gap-0.5 rounded-fin border border-fin-border px-2 py-1.5"
                  style={{ "background-color": palette.SURFACE_ALT }}
                >
                  <Text size="xs" c="dimmed" style={{ "letter-spacing": "0.4px", "text-transform": "uppercase" }}>Windows</Text>
                  <Text size="sm" fw={700} style={{ color: palette.TEXT, "font-variant-numeric": "tabular-nums" }}>
                    {totals().windows} <span style={{ color: palette.TEXT_MUTED, "font-weight": 500 }}>windows</span>
                  </Text>
                </Box>
                <Box
                  className="flex min-w-0 flex-col gap-0.5 rounded-fin border border-fin-border px-2 py-1.5"
                  style={{ "background-color": palette.SURFACE_ALT }}
                >
                  <Text size="xs" c="dimmed" style={{ "letter-spacing": "0.4px", "text-transform": "uppercase" }}>Trades</Text>
                  <Text size="sm" fw={700} style={{ color: palette.TEXT, "font-variant-numeric": "tabular-nums" }}>
                    {totals().oos_trades} OOS trades
                  </Text>
                </Box>
                <Box
                  className="flex min-w-0 flex-col gap-0.5 rounded-fin border border-fin-border px-2 py-1.5"
                  style={{ "background-color": palette.SURFACE_ALT }}
                >
                  <Text size="xs" c="dimmed" style={{ "letter-spacing": "0.4px", "text-transform": "uppercase" }}>Symbols</Text>
                  <Text size="sm" fw={700} style={{ color: symbolsTone(), "font-variant-numeric": "tabular-nums" }}>
                    {totals().symbols_succeeded}/{totals().symbols_tested}{" "}
                    <span style={{ color: palette.TEXT_MUTED, "font-weight": 500 }}>symbols</span>
                  </Text>
                </Box>
              </Box>
            </Box>

            <Show when={data().skipped_symbols.length > 0}>
              <Box
                className="rounded-fin border px-2 py-1.5"
                data-testid="wfo-skipped"
                style={{
                  "border-color": alpha(palette.NEGATIVE, 0.32),
                  "background-color": alpha(palette.NEGATIVE, 0.07),
                }}
              >
                <Text size="xs" fw={700} c="error">
                  Skipped symbols
                </Text>
                <ul className="m-0 p-0 list-none flex flex-col gap-1">
                  <For each={data().skipped_symbols}>
                    {(skipped) => (
                      <li>
                        <Text size="xs" c="dimmed">
                          {skipped.symbol}: {skipped.error}
                        </Text>
                      </li>
                    )}
                  </For>
                </ul>
              </Box>
            </Show>

            <Show
              when={windowRows().length > 0}
              fallback={
                <Text size="xs" c="dimmed" data-testid="wfo-windows-empty">
                  No windows returned.
                </Text>
              }
            >
              {/* bare: the rail panel is content-fit (bodyMaxHeight), so a fixed table viewport would
                  either reserve 200px of blank space for a two-window result or add a second vertical
                  scrollport inside the panel's own. With no inner height cap the panel's single scroll
                  region governs, while the table keeps its horizontal scrollport + sticky header shadow.
                  The wrapper restores the Paper chrome that `bare` skips. */}
              <Box className="min-w-0 overflow-hidden rounded-[2px] border border-fin-border" data-testid="wfo-windows-table-frame">
                <TanStackTable<WalkForwardWindowRow>
                  bare
                  metricsPreset="paper"
                  data={windowRows()}
                  columns={windowColumns}
                  dataTestId="wfo-windows-table"
                  ariaLabel="Walk-forward windows"
                  minTableWidth={WFO_WINDOWS_TABLE_MIN_WIDTH}
                  stickyHeader
                  getRowKey={(row) => row.rowKey}
                  getRowTestId={(row) => `wfo-window-row-${row.rowKey}`}
                  getRowStyle={(row) => {
                    const pnl = row.test_net_pnl;
                    if (pnl == null || pnl === 0) return undefined;
                    return { backgroundColor: alpha(pnl > 0 ? palette.POSITIVE : palette.NEGATIVE, pnl > 0 ? 0.04 : 0.07) };
                  }}
                />
              </Box>
            </Show>
          </Box>
          );
        }}
      </Show>
    </Box>
  );
}
