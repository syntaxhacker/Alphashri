import { createEffect, createMemo, createSignal, createUniqueId, Show } from "solid-js";
import { ActionIcon, Alert, Box, Button, NumberInput, Select, Text, Textarea } from "@/ui";
import * as palette from "@/ui/palette";
import { alpha } from "@/ui/alpha";
import { IconPlayerPlay, IconRotate } from "@/components/common/Icons";
import type { Strategy } from "../../types/backtest";
import type {
  WalkForwardConfig,
  WalkForwardRequest,
  WalkForwardResponse,
  WalkForwardWindowMode,
} from "../../types/walkforward";
import { runWalkForward } from "../../api/walkforward";
import { DEFAULT_DAYS } from "../../state/backtest";
import { getStrategyDefaults, strategyParamKeys } from "../../config/backtestDefaults";
import { formatPnl } from "../../utils/ui-helpers";
import { TanStackTable } from "../common/TanStackTable";
import {
  buildWalkForwardColumns,
  walkForwardRowTitle,
  WFO_WINDOWS_TABLE_MIN_WIDTH,
  type WalkForwardWindowRow,
} from "./WalkForwardPanel.columns";
import { classifyRunError } from "./runErrorClass";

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
/** The compact table shows one page before the "N more" footer. */
const MAX_WINDOW_ROWS = 8;
/**
 * Backend walk-forward cap (`WalkForwardRequest.days` le=365,
 * `backtest/walkforward_api.py:_parse_body` 1..365). Intraday fetch expands
 * the window by 30d, staying inside the 400d `MAX_SPAN_DAYS` Upstox chunk cap.
 */
export const MAX_WFO_DAYS = 365;
const clampWfoDays = (value: number) => Math.min(value, MAX_WFO_DAYS);

interface WalkForwardPanelProps {
  strategies: Strategy[];
  initialSymbols?: string[];
  /** Backtest Config seed. Optional so the panel stays usable standalone. */
  selectedStrategy?: string;
  selectedVariation?: string | null;
  params?: Record<string, number | string | boolean>;
  days?: number;
  includeCosts?: boolean;
}

function formatRunWindowSpec(cfg: WalkForwardConfig): string {
  const fields =
    cfg.window_mode === "bars"
      ? ["train_bars", "test_bars", "step_bars"]
      : ["train_days", "test_days", "step_days"];
  const values = fields.map((field) => cfg[field]);
  if (values.every((value) => value == null)) return "";
  const unit = cfg.window_mode === "bars" ? "bars" : "days";
  return `${values.map((value) => String(value ?? "?")).join("/")} ${unit}`;
}

function describeRunConfig(cfg: WalkForwardConfig, variationId: string | null): string {
  const gridSize = cfg.param_grid?.length ?? 1;
  const parts = [
    cfg.strategy,
    variationId ? `variation ${variationId}` : null,
    cfg.symbols?.length
      ? `${cfg.symbols.length} symbol${cfg.symbols.length === 1 ? "" : "s"}`
      : null,
    cfg.days_semantics === "ignored_week42_full_cached_history"
      ? "full cached history"
      : `${cfg.days}-day lookback`,
    formatRunWindowSpec(cfg),
    `${gridSize} param set${gridSize === 1 ? "" : "s"}`,
    cfg.include_costs ? "costs on" : "costs off",
    cfg.start && cfg.end ? `${cfg.start} → ${cfg.end}` : null,
  ];
  return parts.filter((part): part is string => Boolean(part)).join(" · ");
}

interface WalkForwardErrorInfo {
  title: string;
  text: string;
  hint?: string;
  retryable: boolean;
}

/**
 * Same shape as describeBacktestError in BacktestPage, kept local so this
 * panel does not import the page that lazily imports it; both read the shared
 * runErrorClass taxonomy. Network failures get a readable sentence instead of
 * the raw "Failed to fetch".
 */
function describeWalkForwardError(message: string): WalkForwardErrorInfo {
  switch (classifyRunError(message)) {
    case "network":
      return {
        title: "Could not reach the backtest API",
        text: "Check your connection and try again.",
        hint: "The walk-forward request never reached the server.",
        retryable: true,
      };
    case "server":
      return {
        title: "Walk-forward failed",
        text: message,
        hint: "The server hit an error; retrying usually works.",
        retryable: true,
      };
    case "validation":
      return {
        title: "Invalid walk-forward settings",
        text: message,
        hint: "Adjust the settings and run again.",
        retryable: false,
      };
    case "candles":
      return {
        title: "Walk-forward failed",
        text: message,
        hint: "Pick another timeframe or symbol.",
        retryable: false,
      };
    default:
      return { title: "Walk-forward failed", text: message, retryable: false };
  }
}

/**
 * Only strategy-declared keys may reach params/param_grid. The Config store
 * also carries run-level fields (days, include_costs, symbols, …); history
 * restores them into `params`, and the backend rejects them as unknown
 * strategy parameters.
 */
function sanitizeStrategyParams(
  strategyId: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const declared =
    strategyParamKeys[strategyId] ?? strategyParamKeys[strategyId.toLowerCase()] ?? [];
  const allowed = new Set(declared);
  return Object.fromEntries(
    Object.entries(params).filter(([key]) => allowed.has(key)),
  );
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

/**
 * Order-insensitive symbol comparison for the stale check. The echoed config
 * comes back in request order, while the textarea may be reordered/retyped;
 * only a different SET of symbols means the displayed run no longer matches.
 */
function sameSymbolSet(echoed: readonly string[] | undefined, current: readonly string[]): boolean {
  const left = new Set(
    (echoed ?? []).map((symbol) => String(symbol).trim().toUpperCase()).filter(Boolean),
  );
  const right = new Set(current);
  if (left.size !== right.size) return false;
  for (const symbol of right) if (!left.has(symbol)) return false;
  return true;
}

export function WalkForwardPanel(props: WalkForwardPanelProps) {
  const seedStrategy = props.selectedStrategy ?? "orb";
  const [strategyId, setStrategyId] = createSignal(seedStrategy);
  const [variationId, setVariationId] = createSignal<string | null>(
    props.selectedVariation ?? null,
  );
  const [params, setParams] = createSignal<Record<string, unknown>>(
    props.params ? { ...props.params } : getStrategyDefaults(seedStrategy),
  );
  const [days, setDays] = createSignal(clampWfoDays(props.days ?? DEFAULT_DAYS));
  const [includeCosts, setIncludeCosts] = createSignal(props.includeCosts ?? true);
  const [symbolsText, setSymbolsText] = createSignal(
    props.initialSymbols?.length ? props.initialSymbols.join(", ") : "NETWEB, SBILIFE",
  );
  const [symbolsEdited, setSymbolsEdited] = createSignal(false);
  const [configEdited, setConfigEdited] = createSignal(false);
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
  const [showAllWindows, setShowAllWindows] = createSignal(false);
  const symbolsId = createUniqueId();

  // The page store is live while the panel is open: follow it until the user
  // edits a control, then leave their edits alone until "from Config" resets.
  createEffect(() => {
    const symbols = props.initialSymbols;
    if (symbolsEdited()) return;
    setSymbolsText(symbols?.length ? symbols.join(", ") : "NETWEB, SBILIFE");
  });

  createEffect(() => {
    const nextStrategy = props.selectedStrategy;
    const nextVariation = props.selectedVariation;
    const nextParams = props.params;
    const nextDays = props.days;
    const nextCosts = props.includeCosts;
    if (configEdited()) return;
    if (nextStrategy !== undefined) setStrategyId(nextStrategy);
    setVariationId(nextVariation ?? null);
    if (nextParams) setParams({ ...nextParams });
    if (nextDays !== undefined) setDays(clampWfoDays(nextDays));
    if (nextCosts !== undefined) setIncludeCosts(nextCosts);
  });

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

  const strategyMatchesConfig = () =>
    strategyId().toLowerCase() === effectiveStrategyId().toLowerCase();

  // Params/variation belong to the Config strategy. If WFO falls back to a
  // different strategy (week42 ids are excluded here), use that one's defaults
  // instead of sending another strategy's parameter keys.
  const requestParams = () =>
    strategyMatchesConfig()
      ? sanitizeStrategyParams(effectiveStrategyId(), params())
      : getStrategyDefaults(effectiveStrategyId());
  const requestVariationId = () => (strategyMatchesConfig() ? variationId() : null);

  const parsedSymbols = createMemo(() => parseSymbols(symbolsText()));

  const currentTriplet = () =>
    windowMode() === "days"
      ? { train_days: trainDays(), test_days: testDays(), step_days: stepDays() }
      : { train_bars: trainBars(), test_bars: testBars(), step_bars: stepBars() };

  const daysCapped = createMemo(() => (props.days ?? DEFAULT_DAYS) > MAX_WFO_DAYS);

  const configSeedSummary = createMemo(() => {
    const label =
      strategyOptions().find(
        (o) => o.value.toLowerCase() === effectiveStrategyId().toLowerCase(),
      )?.label ?? (effectiveStrategyId() || "no walk-forward strategy");
    const parts = [label, `${days()}-day lookback`, includeCosts() ? "costs on" : "costs off"];
    if (requestVariationId()) parts.push(`variation ${requestVariationId()}`);
    const paramCount = Object.keys(requestParams()).length;
    parts.push(`${paramCount} param${paramCount === 1 ? "" : "s"}`);
    if (daysCapped()) parts.push(`Walk-forward window capped at ${MAX_WFO_DAYS}d`);
    return parts.join(" · ");
  });

  const resultIsStale = createMemo(() => {
    const data = result();
    if (!data?.config) return false;
    const cfg = data.config;
    if (cfg.strategy !== effectiveStrategyId()) return true;
    if (cfg.days !== days()) return true;
    if (cfg.include_costs !== includeCosts()) return true;
    if (!sameSymbolSet(cfg.symbols, parsedSymbols())) return true;
    if (cfg.window_mode !== windowMode()) return true;
    if ((data.variation_id ?? null) !== requestVariationId()) return true;
    for (const [key, value] of Object.entries(currentTriplet())) {
      const echoed = cfg[key];
      if (echoed !== undefined && echoed !== value) return true;
    }
    const echoedParams = cfg.params ?? {};
    for (const [key, value] of Object.entries(requestParams())) {
      if (key in echoedParams && String(echoedParams[key]) !== String(value)) return true;
    }
    return false;
  });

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

  const hiddenWindowCount = createMemo(() =>
    Math.max(0, windowRows().length - MAX_WINDOW_ROWS),
  );
  const visibleWindowRows = createMemo(() =>
    showAllWindows() ? windowRows() : windowRows().slice(0, MAX_WINDOW_ROWS),
  );

  const windowColumns = buildWalkForwardColumns();

  // Any control change invalidates the displayed run: the table is never
  // allowed to look like it belongs to the current form after an edit.
  const invalidate = () => {
    setResult(null);
    setError(null);
    setShowAllWindows(false);
  };

  const selectStrategy = (value: string) => {
    setStrategyId(value);
    setVariationId(null);
    setParams(getStrategyDefaults(value));
    setConfigEdited(true);
    invalidate();
  };

  const resetFromConfig = () => {
    const nextStrategy = props.selectedStrategy ?? "orb";
    setConfigEdited(false);
    setSymbolsEdited(false);
    setStrategyId(nextStrategy);
    setVariationId(props.selectedVariation ?? null);
    setParams(props.params ? { ...props.params } : getStrategyDefaults(nextStrategy));
    setDays(clampWfoDays(props.days ?? DEFAULT_DAYS));
    setIncludeCosts(props.includeCosts ?? true);
    setSymbolsText(
      props.initialSymbols?.length ? props.initialSymbols.join(", ") : "NETWEB, SBILIFE",
    );
    invalidate();
  };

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
    const triplet = currentTriplet();
    const entries = Object.entries(triplet) as Array<[string, number]>;
    const fieldLabel = (key: string) =>
      key.replace(/_(days|bars)$/, "").replace(/^./, (char) => char.toUpperCase());
    const fractional = entries.find(([, value]) => !Number.isInteger(value));
    if (fractional) {
      setError(
        `Train, test and step must be whole numbers (no decimals). ${fieldLabel(fractional[0])} is ${fractional[1]}.`,
      );
      return;
    }
    const tooSmall = entries.find(([, value]) => !Number.isFinite(value) || value < 1);
    if (tooSmall) {
      setError(
        `Train, test and step must all be at least 1. ${fieldLabel(tooSmall[0])} is ${tooSmall[1]}.`,
      );
      return;
    }

    const request: WalkForwardRequest = {
      strategy_id: strategy,
      symbols,
      params: requestParams(),
      days: days(),
      include_costs: includeCosts(),
      ...triplet,
    };
    const variation = requestVariationId();
    if (variation) request.variation_id = variation;

    setError(null);
    setResult(null);
    setShowAllWindows(false);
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
    invalidate();
    if (windowMode() === "days") setTrainDays(v);
    else setTrainBars(v);
  };
  const setTestValue = (v: number) => {
    invalidate();
    if (windowMode() === "days") setTestDays(v);
    else setTestBars(v);
  };
  const setStepValue = (v: number) => {
    invalidate();
    if (windowMode() === "days") setStepDays(v);
    else setStepBars(v);
  };

  return (
    <Box className="@container flex flex-col gap-1 p-2" data-testid="walkforward-panel">
      <Box className="flex h-6 min-w-0 items-center gap-1">
        <span
          className="min-w-0 flex-[1.6]"
          title="Strategy from Config; week42 strategies are excluded from walk-forward."
        >
          <Select
            data-testid="wfo-strategy-select"
            aria-label="Strategy"
            placeholder="Select strategy"
            value={effectiveStrategyId() || null}
            onChange={(v) => v && selectStrategy(v)}
            data={strategyOptions()}
            size="xs"
            searchable
            w="100%"
          />
        </span>
        <label for={symbolsId} className="sr-only">
          Symbols (comma list)
        </label>
        <span
          className="min-w-0 flex-1"
          title="Comma, space or newline separated tickers; duplicates are removed."
        >
          <Textarea
            id={symbolsId}
            data-testid="wfo-symbols-input"
            aria-label="Symbols"
            value={symbolsText()}
            onChange={(v) => {
              setSymbolsText(v);
              setSymbolsEdited(true);
              invalidate();
            }}
            placeholder="NETWEB, SBILIFE"
            size="xs"
            minRows={1}
            h={24}
            resize="none"
          />
        </span>
      </Box>

      <Box className="flex min-w-0 items-end gap-1">
        <span
          className="flex shrink-0 flex-col gap-0.5"
          title="Day windows use IST sessions; bar windows use bar counts."
        >
          <label
            for={`${symbolsId}-mode`}
            className="text-ui-micro leading-none text-fin-text-muted"
          >
            Mode
          </label>
          <Select
            id={`${symbolsId}-mode`}
            data-testid="wfo-window-mode-select"
            aria-label="Window mode"
            value={windowMode()}
            onChange={(v) => {
              if (!v) return;
              setWindowMode(v as WalkForwardWindowMode);
              invalidate();
            }}
            data={[
              { value: "days", label: "Days" },
              { value: "bars", label: "Bars" },
            ]}
            size="xs"
            w={80}
          />
        </span>
        <span
          className="flex shrink-0 flex-col gap-0.5"
          title={`Train ${unit()}: history used to score the fixed parameter set (in-sample).`}
        >
          <label
            for={`${symbolsId}-train`}
            className="text-ui-micro leading-none text-fin-text-muted"
          >
            Train
          </label>
          <NumberInput
            id={`${symbolsId}-train`}
            data-testid="wfo-train-input"
            aria-label={`Train ${unit()}`}
            value={trainValue()}
            onChange={(v) => setTrainValue(Number(v) || 0)}
            min={1}
            step={1}
            size="xs"
            w={56}
            hideControls
          />
        </span>
        <span
          className="flex shrink-0 flex-col gap-0.5"
          title={`Test ${unit()}: out-of-sample window.`}
        >
          <label
            for={`${symbolsId}-test`}
            className="text-ui-micro leading-none text-fin-text-muted"
          >
            Test
          </label>
          <NumberInput
            id={`${symbolsId}-test`}
            data-testid="wfo-test-input"
            aria-label={`Test ${unit()}`}
            value={testValue()}
            onChange={(v) => setTestValue(Number(v) || 0)}
            min={1}
            step={1}
            size="xs"
            w={56}
            hideControls
          />
        </span>
        <span
          className="flex shrink-0 flex-col gap-0.5"
          title={`Step ${unit()}: shift per window; windows may overlap.`}
        >
          <label
            for={`${symbolsId}-step`}
            className="text-ui-micro leading-none text-fin-text-muted"
          >
            Step
          </label>
          <NumberInput
            id={`${symbolsId}-step`}
            data-testid="wfo-step-input"
            aria-label={`Step ${unit()}`}
            value={stepValue()}
            onChange={(v) => setStepValue(Number(v) || 0)}
            min={1}
            step={1}
            size="xs"
            w={56}
            hideControls
          />
        </span>
        <ActionIcon
          variant="subtle"
          size={20}
          onClick={resetFromConfig}
          data-testid="wfo-from-config-btn"
          aria-label="Re-seed from Config"
          title={`from Config · ${configSeedSummary()}`}
        >
          <IconRotate size={12} />
        </ActionIcon>
      </Box>

      <Show when={daysCapped()}>
        <Text
          size="xs"
          c="dimmed"
          className="text-ui-micro leading-none"
          data-testid="wfo-days-cap-label"
          title={`Config lookback is ${props.days ?? DEFAULT_DAYS}d; walk-forward is capped at ${MAX_WFO_DAYS}d by the backend.`}
        >
          Walk-forward window capped at {MAX_WFO_DAYS}d
        </Text>
      </Show>

      <details
        className="min-w-0 text-ui-micro leading-none text-fin-text-muted"
        data-testid="wfo-advanced"
      >
        <summary className="cursor-pointer select-none">Advanced</summary>
        <Text size="xs" c="dimmed" className="mt-1 leading-snug" data-testid="wfo-window-help">
          Train = history used to score the fixed parameter set (in-sample) · test =
          out-of-sample · step = shift per window; windows may overlap. History lookback is{" "}
          {days()} days from Config; the backend may fetch extra history and tests every
          fetched session (not clipped to {days()} days).
        </Text>
      </details>

      {/* The run button already shows the spinner and "Running…"; keep the
          live region for screen readers without a second visible loader. */}
      <Show when={isRunning()}>
        <div role="status" aria-live="polite" class="sr-only">
          <Text size="xs" data-testid="wfo-loading">
            Running walk-forward…
          </Text>
        </div>
      </Show>

      <Show when={error()}>
        {(message) => {
          const info = () => describeWalkForwardError(message());
          return (
            <Alert
              color="error"
              variant="light"
              radius="xs"
              title={info().title}
              data-testid="wfo-error"
              className="p-2"
            >
              <Box className="flex items-center justify-between gap-2">
                <Text size="xs" className="min-w-0">
                  {info().text}
                </Text>
                <Show when={info().retryable}>
                  <Button
                    size="xs"
                    variant="subtle"
                    onClick={() => void handleRun()}
                    disabled={isRunning()}
                    data-testid="wfo-error-retry"
                  >
                    Retry
                  </Button>
                </Show>
              </Box>
              <Show when={info().hint}>
                <Text size="xs" c="dimmed" className="mt-0.5">
                  {info().hint}
                </Text>
              </Show>
            </Alert>
          );
        }}
      </Show>

      <Show when={result()}>
        {(data) => {
          const totals = () => data().totals;
          const netPnl = () => totals().oos_net_pnl ?? null;
          const netTone = (): "dimmed" | "success" | "error" | "default" => {
            const value = netPnl();
            return value == null ? "dimmed" : value > 0 ? "success" : value < 0 ? "error" : "default";
          };
          const netText = () => {
            const value = netPnl();
            return value == null ? "—" : value === 0 ? "₹0" : formatPnl(value);
          };
          const symbolsTone = (): "warning" | "success" =>
            totals().symbols_succeeded < totals().symbols_tested ? "warning" : "success";
          return (
          <Box className="flex flex-col gap-1" data-testid="wfo-results">
            <Box
              className="flex h-[18px] min-w-0 items-center gap-1 overflow-hidden"
              data-testid="wfo-totals"
            >
              <Text
                size="xs"
                fw={700}
                c={netTone()}
                data-testid="wfo-net-pnl"
                className="whitespace-nowrap"
              >
                Net {netText()}
              </Text>
              <Text size="xs" c="dimmed" className="whitespace-nowrap">
                · {totals().windows} windows
              </Text>
              <Text size="xs" c="dimmed" className="whitespace-nowrap">
                · {totals().oos_trades} OOS
              </Text>
              <Text
                size="xs"
                c={symbolsTone()}
                className="whitespace-nowrap"
                title={`${totals().symbols_succeeded} of ${totals().symbols_tested} symbols produced windows`}
              >
                · {totals().symbols_succeeded}/{totals().symbols_tested} symbols
              </Text>
              <Show when={data().from_cache}>
                <Text
                  size="xs"
                  c="dimmed"
                  data-testid="wfo-cache-badge"
                  title="Served from the run cache"
                  className="whitespace-nowrap"
                >
                  · cached
                </Text>
              </Show>
            </Box>

            <Text
              size="xs"
              c="dimmed"
              data-testid="wfo-run-config-line"
              className="min-w-0 truncate text-ui-micro"
              title={data().config.symbols?.join(", ")}
            >
              <Show when={resultIsStale()}>
                <span data-testid="wfo-stale-badge" class="text-fin-warning">
                  stale ·{" "}
                </span>
              </Show>
              {describeRunConfig(data().config, data().variation_id)}
            </Text>

            <Show when={data().skipped_symbols.length > 0}>
              <Text
                size="xs"
                c="warning"
                data-testid="wfo-skipped"
                className="min-w-0 truncate"
                title={data()
                  .skipped_symbols.map((skipped) => `${skipped.symbol}: ${skipped.error}`)
                  .join(" · ")}
              >
                Skipped symbols:{" "}
                {data()
                  .skipped_symbols.map((skipped) => `${skipped.symbol}: ${skipped.error}`)
                  .join(" · ")}
              </Text>
            </Show>

            <Show
              when={windowRows().length > 0}
              fallback={
                <Text size="xs" c="dimmed" data-testid="wfo-windows-empty">
                  No windows.
                </Text>
              }
            >
              {/* One border for the whole result area: the frame is the only
                  chrome around the bare table. In-sample score and chosen
                  params live on each row's title, not in extra columns. */}
              <Box
                className="min-w-0 overflow-hidden rounded-[2px] border border-fin-border"
                data-testid="wfo-windows-table-frame"
              >
                <TanStackTable<WalkForwardWindowRow>
                  bare
                  dense
                  data={visibleWindowRows()}
                  columns={windowColumns}
                  dataTestId="wfo-windows-table"
                  ariaLabel="Walk-forward windows"
                  minTableWidth={WFO_WINDOWS_TABLE_MIN_WIDTH}
                  stickyHeader
                  getRowKey={(row) => row.rowKey}
                  getRowTestId={(row) => `wfo-window-row-${row.rowKey}`}
                  getRowAttributes={(row) => ({ title: walkForwardRowTitle(row) })}
                  getRowStyle={(row) => {
                    const pnl = row.test_net_pnl;
                    if (pnl == null || pnl === 0) return undefined;
                    return { backgroundColor: alpha(pnl > 0 ? palette.POSITIVE : palette.NEGATIVE, pnl > 0 ? 0.04 : 0.07) };
                  }}
                />
              </Box>
              <Show when={hiddenWindowCount() > 0}>
                <button
                  type="button"
                  className="flex h-5 w-full items-center justify-center border-0 bg-transparent text-ui-micro text-fin-text-muted hover:text-fin-text"
                  data-testid="wfo-windows-more"
                  onClick={() => setShowAllWindows((shown) => !shown)}
                >
                  {showAllWindows() ? "Show less" : `${hiddenWindowCount()} more`}
                </button>
              </Show>
            </Show>
          </Box>
          );
        }}
      </Show>

      {/* No header action slot is available from this file, so Run is a
          sticky 32px bottom bar: always reachable without scrolling. */}
      <Box
        className="sticky bottom-0 z-10 -mx-2 -mb-2 mt-1 flex h-8 items-center gap-2 border-t border-fin-border bg-fin-surface px-2"
        data-testid="wfo-run-bar"
      >
        <Button
          variant="filled"
          size="xs"
          onClick={() => void handleRun()}
          disabled={isRunning() || parsedSymbols().length === 0 || strategyOptions().length === 0}
          loading={isRunning()}
          data-testid="wfo-run-btn"
          className="w-full justify-center @sm:w-auto"
          title={
            strategyOptions().length === 0
              ? "No walk-forward-capable strategies are available."
              : parsedSymbols().length === 0
                ? "Enter at least one symbol to run."
                : undefined
          }
          leftSection={isRunning() ? undefined : <IconPlayerPlay size={12} />}
        >
          {isRunning() ? "Running…" : "Run walk-forward"}
        </Button>
      </Box>
    </Box>
  );
}
