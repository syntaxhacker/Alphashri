import { createMemo, createEffect, createSignal, onMount, For, Show, onCleanup, lazy, type JSX } from "solid-js";
import {
  Select,
  NumberInput,
  Chip,
  Button,
  ActionIcon,
  Text,
  Box,
  Menu,
  Popover,
  PopoverTarget,
  PopoverDropdown,
} from "@/ui";
import { IconPlayerPlay, IconChevronDown, IconRefresh } from "@/components/common/Icons";
import type { Strategy, StrategyVariation } from "../../types/backtest";
import {
  DEFAULT_DAYS,
  MAX_BACKTEST_DAYS,
  isLockedVariation,
  parseVariationParamsJson,
} from "../../state/backtest";
import { BACKEND_STRATEGY_PARAM_SCHEMA } from "../../config/backtestDefaults";
import { patternStrategyToParams } from "../../config/patternStrategy";
import type { SavedPatternStrategy } from "../../types/patternStrategy";
import { ParamInput } from "./ParamInput";
import {
  RiskRewardControl,
  normalizeRiskReward,
  riskRewardRatio,
  usesPresetRiskReward,
  type RiskRewardMode,
} from "./RiskRewardControl";
import { SymbolChips } from "./SymbolChips";
import { LazyBoundary } from "@/components/common/LazyBoundary";
import { resolveVariation, variationMatches } from "../../utils/backtestVariationId";
import { isPortfolioAlphaStrategy } from "../../api/backtest";

// Pattern-trade is not the default strategy, so the whole pattern strategy
// editor (panel + builder) stays out of the route chunk until that strategy is
// actually selected. The Show below already gates the render.
const PatternStrategyConfigPanel = lazy(() =>
  import("./PatternStrategyConfigPanel").then((m) => ({ default: m.PatternStrategyConfigPanel })),
);
interface BacktestConfigProps {
  strategies: Strategy[];
  variations: StrategyVariation[];
  selectedStrategy: string;
  selectedVariation: string | null;
  params: Record<string, any>;
  selectedSymbols: string[];
  days: number;
  includeCosts: boolean;
  isRunning: boolean;
  saveToHistory: boolean;
  onStrategyChange: (strategyId: string) => void;
  onVariationChange: (variationId: string | null) => void;
  onParamChange: (key: string, value: any) => void;
  onDaysChange: (days: number) => void;
  onIncludeCostsChange: (include: boolean) => void;
  onSaveToHistoryChange: (save: boolean) => void;
  onSymbolsChange: (symbols: string[]) => void;
  onReset: () => void;
  onRun: () => void;
  onRunAndSave: () => void;
  /** Atomic apply of a saved pattern combo (set strategy + combo params). */
  onApplyPatternStrategy?: (strategy: SavedPatternStrategy) => void;
  /**
   * Suppress the footer Run / run-menu / reset cluster when the page already
   * owns the primary action (Console+Stage). Days and Costs stay editable in
   * their sections.
   */
  hideRunActions?: boolean;
}

// The form keeps a 30-day floor (test-pinned); the URL decoder follows the
// API's wider 1..MAX bound. See useBacktestQueryParams.normalizeDays.
const MIN_CONFIG_DAYS = 30;
const DEFAULT_CAPITAL = 100000;
const MIN_CAPITAL = 1;
const CAPITAL_STEP = 1000;

export interface ParamsRowRect {
  /** Row top in the scrollport's content coordinate space. */
  top: number;
  height: number;
}

/**
 * At rest at the top of the params scrollport, return the scrollTop that puts
 * the viewport's bottom edge on a row boundary (no half-faded row), or null to
 * leave it alone.
 *
 * Only safe when the shift does not push a row's top edge out of view: the
 * caller passes rows in content coordinates, so `rows[0].top` is the whole
 * allowance before the first row would be clipped. Sliver rows (less than that
 * allowance visible) are left as-is: they read as "more below", not disabled.
 */
export function paramsRestScrollTop(input: {
  viewportHeight: number;
  scrollTop: number;
  rows: ParamsRowRect[];
  /** Bottom of the "Parameters" heading in content coords; 0 when absent. */
  headingBottom: number;
}): number | null {
  const { viewportHeight, scrollTop, rows, headingBottom } = input;
  const first = rows[0];
  if (!first || viewportHeight <= 0 || first.height <= 1) return null;
  const bottom = scrollTop + viewportHeight;
  const cut = rows.find((row) => row.top < bottom - 1 && row.top + row.height > bottom + 1);
  if (!cut) return null;
  const desired = scrollTop + (cut.top + cut.height - bottom);
  // Finishing the row is only worth it if the shift keeps row 1 whole.
  if (desired > first.top) return null;
  const target = Math.max(desired, headingBottom);
  if (target > first.top || target <= scrollTop + 1) return null;
  return target;
}

/** Dense row: 24px control band, 96px label column, control fills the rest. */
function Field(props: { label?: string; htmlFor?: string; className?: string; title?: string; inert?: boolean; rowId?: string; children?: JSX.Element }) {
  const labelNode = () =>
    props.label ? (
      props.htmlFor ? (
        <label htmlFor={props.htmlFor} className="block min-w-0">
          <Text size="xs" c="dimmed" fw={600} className="block truncate">
            {props.label}
          </Text>
        </label>
      ) : (
        <Text size="xs" c="dimmed" fw={600} className="block truncate">
          {props.label}
        </Text>
      )
    ) : undefined;
  return (
    <Box
      className={`flex h-7 min-w-0 items-center gap-2${props.inert ? " opacity-50" : ""}${props.className ? ` ${props.className}` : ""}`}
      title={props.title}
      inert={props.inert || undefined}
      aria-disabled={props.inert || undefined}
      data-param-row={props.rowId}
    >
      <Box className="w-[96px] shrink-0">{labelNode()}</Box>
      <Box className="flex min-w-0 flex-1 items-center gap-1">{props.children}</Box>
    </Box>
  );
}

/** Labelled form section; the four groups replace the old pinned top/middle split. */
function Section(props: { title: string; testId: string; children?: JSX.Element }) {
  return (
    <section className="flex min-w-0 flex-col gap-1" data-testid={props.testId}>
      <Text size="xs" c="dimmed" fw={700} className="uppercase tracking-[0.5px]">
        {props.title}
      </Text>
      {props.children}
    </section>
  );
}

/** Short chips for boolean params: one 20px wrap row instead of full rows. */
function shortBooleanLabel(label: string, key: string): string {
  const text = `${label} ${key}`.toLowerCase();
  if (/short/.test(text)) return "Shorts";
  if (/trailing/.test(text)) return "Trailing";
  if (/filter/.test(text)) return "Filters";
  return label.replace(/^enable\s+/i, "").replace(/\s*\?$/, "");
}

const ADVANCED_PARAM_KEY = /^(trade_size|cooldown_bars|cooldown_days|max_hold|max_holding_days)$/;

export function BacktestConfig(props: BacktestConfigProps) {
  const selectedVariationData = createMemo(() => resolveVariation(props.variations, props.selectedVariation));

  // Only variations whose strategy the backtest engine can actually run. The bot
  // strategies list is broader (e.g. adx_trend), and selecting an unsupported one
  // previously produced a 200 with a null payload.
  const supportedIds = createMemo(() => new Set(props.strategies.map((s) => s.id.toLowerCase())));
  const runnableVariations = createMemo(() =>
    props.variations.filter((v) => {
      const id = (v.strategy_type || "").toLowerCase();
      // Portfolio alphas run through their own endpoint and need not appear in
      // the single-stock /api/backtest/strategies list.
      return supportedIds().has(id) || isPortfolioAlphaStrategy(id);
    }),
  );

  // Every backtestable strategy must be selectable — including ones with no saved
  // variation (e.g. `smc`). Those get a synthetic "run with defaults" option.
  const coveredStrategyIds = createMemo(
    () => new Set(runnableVariations().map((v) => (v.strategy_type || "").toLowerCase())),
  );
  const strategyOptions = createMemo(() =>
    props.strategies
      .filter((s) => !coveredStrategyIds().has(s.id.toLowerCase()))
      .map((s) => ({ value: `strategy:${s.id}`, label: `${s.name} (defaults)` })),
  );

  // The toolbar falls back to selectedStrategy when no variation is selected;
  // mirror that here so the picker shows the active strategy instead of the
  // placeholder when a variation covers it (or strategies have not loaded).
  const activeStrategyOption = createMemo(() => {
    if (props.selectedVariation || !props.selectedStrategy) return undefined;
    if (strategyOptions().some((o) => o.value === `strategy:${props.selectedStrategy}`)) return undefined;
    const active = props.strategies.find((s) => s.id.toLowerCase() === props.selectedStrategy.toLowerCase());
    return {
      value: `strategy:${props.selectedStrategy}`,
      label: active ? `${active.name} (defaults)` : props.selectedStrategy,
    };
  });

  const selectData = createMemo(() => {
    const activeOption = activeStrategyOption();
    return [
      ...runnableVariations()
        .filter((v) => v.is_template)
        .map((v) => ({ value: v.id, label: `${v.name} (${v.strategy_type})` })),
      ...runnableVariations()
        .filter((v) => !v.is_template)
        .map((v) => ({ value: v.id, label: v.name })),
      ...strategyOptions(),
      ...(activeOption ? [activeOption] : []),
      // Keep a label (instead of a raw id/UUID) if a persisted selection is no longer runnable.
      ...(props.selectedVariation && !runnableVariations().some((v) => variationMatches(v, props.selectedVariation))
        ? [{
            value: props.selectedVariation,
            label: `${selectedVariationData()?.name ?? selectedVariationData()?.strategy_type ?? "Selection"} (unavailable)`,
          }]
        : []),
    ];
  });

  // Option values stay UUIDs for other consumers; normalize short ids and
  // legacy UUID selections onto the matching option before handing them to Select.
  const selectValue = createMemo(() => {
    if (!props.selectedVariation) {
      return props.selectedStrategy ? `strategy:${props.selectedStrategy}` : undefined;
    }
    const match = selectedVariationData();
    return match && selectData().some((option) => option.value === match.id)
      ? match.id
      : props.selectedVariation;
  });

  // The Select input clips its value at narrow rail widths (no text-overflow
  // of its own), so the field carries the full label as a hover title.
  const selectLabel = createMemo(() => {
    const value = selectValue();
    if (!value) return "";
    return selectData().find((option) => option.value === value)?.label
      ?? selectedVariationData()?.name
      ?? value;
  });

  let pendingParamsLoad = false;
  const handleVariationChange = (value: string | null) => {
    pendingParamsLoad = true;
    if (value && value.startsWith("strategy:")) {
      props.onStrategyChange(value.slice("strategy:".length));
      return;
    }
    props.onVariationChange(value);
  };

  const handleRunAndSave = () => {
    props.onSaveToHistoryChange(true);
    props.onRunAndSave();
  };

  // The Save-to-history chip makes the primary Run honour the choice; clear
  // the one-shot flag after the saving run so the next Run is a plain run.
  const handlePrimaryRun = () => {
    if (props.saveToHistory) {
      props.onRunAndSave();
      props.onSaveToHistoryChange(false);
      return;
    }
    props.onRun();
  };

  // A disabled Run with no explanation reads as a dead control; name the one
  // precondition the user can fix.
  const runBlockedReason = () =>
    props.selectedSymbols.length === 0 ? "Select at least one symbol to run" : undefined;

  // Visible counterpart of the disabled Run's title: a reason that only lives
  // in a tooltip is invisible to touch and keyboard users.
  const runHint = () =>
    props.isRunning ? "Backtest running - settings are locked" : runBlockedReason();

  // Boolean chips are one roving-tabindex group: the row costs one tab stop,
  // arrows move between its options. Chip does not forward tabIndex, so the
  // DOM buttons are synced after each render.
  let booleanRowEl: HTMLDivElement | undefined;
  const [booleanActive, setBooleanActive] = createSignal(0);
  const booleanButtons = () =>
    Array.from(booleanRowEl?.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]') ?? []);
  const syncBooleanTabStops = () => {
    const buttons = booleanButtons();
    buttons.forEach((button, index) => {
      button.tabIndex = index === Math.min(booleanActive(), buttons.length - 1) ? 0 : -1;
    });
  };
  createEffect(() => {
    void booleanParams();
    void props.params;
    queueMicrotask(syncBooleanTabStops);
  });
  const handleBooleanKeyDown = (e: KeyboardEvent) => {
    const buttons = booleanButtons();
    if (buttons.length === 0) return;
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const current = Math.max(buttons.indexOf(document.activeElement as HTMLButtonElement), 0);
    const direction = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
    const next = (current + direction + buttons.length) % buttons.length;
    setBooleanActive(next);
    syncBooleanTabStops();
    buttons[next].focus();
  };

  const isPatternTrade = createMemo(
    () => (props.selectedStrategy || "").toLowerCase() === "pattern_trade",
  );

  const isPortfolioAlpha = createMemo(() =>
    isPortfolioAlphaStrategy(selectedVariationData()?.strategy_type ?? props.selectedStrategy),
  );

  // Read the lock from the selected variation's params_json so `locked` never
  // has to travel in the run params. Portfolio alphas are always locked.
  const isLocked = createMemo(
    () => isPortfolioAlpha() || isLockedVariation(selectedVariationData(), props.params),
  );
  const lockedSummary = createMemo(() => {
    const seeded = parseVariationParamsJson(selectedVariationData()?.params_json);
    const params = { ...props.params, ...seeded };
    if (isPortfolioAlpha()) {
      if ((selectedVariationData()?.strategy_type ?? props.selectedStrategy).toLowerCase() === "momentum12_rotation") {
        return `12M momentum · skip ${params.skip_recent ?? 5}d · rebalance every ${params.rebalance_every ?? 5}d · top ${params.top_k ?? 10}`;
      }
      return `DD dip band · peak ${params.lookback_peak ?? 120}d · cash in [${params.dd_low_pct ?? 2}%-${params.dd_high_pct ?? 6}%] DD · ${params.rebalance ?? "month_start"} rebalance`;
    }
    const fast = params.ema_fast_period ?? 9;
    const slow = params.ema_slow_period ?? 21;
    const rr = params.risk_reward ?? "1:2";
    const dayReturn = params.min_day_return_pct ?? 1.0;
    const arm = params.trail_arm_pct ?? 0.2;
    const giveback = params.trail_giveback_pct ?? 0.1;
    const direction = params.enable_shorts === true ? "long + short" : "long-only";
    return `EMA ${fast}/${slow} · RR ${rr} · ${direction} · day-return ≥${dayReturn}% · trailing ${arm}/${giveback}`;
  });

  const handleApplyPatternStrategy = (strategy: SavedPatternStrategy) => {
    if (props.onApplyPatternStrategy) {
      props.onApplyPatternStrategy(strategy);
      return;
    }
    // Standalone/test callers without the atomic action still work.
    props.onStrategyChange("pattern_trade");
    for (const [key, value] of Object.entries(patternStrategyToParams(strategy))) {
      props.onParamChange(key, value);
    }
  };

  // Param widgets render from the generated backend schema for the selected
  // strategy (not the runtime fetchStrategies payload, which still drives
  // the strategy list above); a strategy absent from the schema — or with
  // an empty schema entry (week42) — renders no inputs.
  // The backend also overwrites params.include_costs unconditionally from
  // the top-level include_costs request field, so a per-param control
  // (ema_cross declares include_costs in get_params) would be a second,
  // misleading control. The top-level checkbox below is the sole control.
  // `risk_reward` is stripped only when the Risk section owns it via
  // RiskRewardControl (string-mode presets or undeclared legacy RR). A numeric
  // backend declaration (smc 1.5) stays here as a ParamInput so the preset
  // string "1:2" is never sent to float() in smc.py.
  // include_costs is owned by the top-level costs chip.
  const usesPresetRR = createMemo(() =>
    usesPresetRiskReward(BACKEND_STRATEGY_PARAM_SCHEMA[props.selectedStrategy] ?? []),
  );
  const visibleParams = createMemo(() =>
    (BACKEND_STRATEGY_PARAM_SCHEMA[props.selectedStrategy] ?? []).filter(
      (param) =>
        !["include_costs", "capital"].includes(param.key) &&
        (param.key !== "risk_reward" || !usesPresetRR()),
    ),
  );

  const hasParams = () => visibleParams().length > 0;

  // Density grouping: booleans share one 20px chip row, SL/TP share one row,
  // and the rarely edited sizing/holding params live behind one Advanced
  // popover instead of each costing a row.
  const booleanParams = createMemo(() => visibleParams().filter((p) => p.type === "boolean"));
  const nonBooleanParams = createMemo(() => visibleParams().filter((p) => p.type !== "boolean"));
  const advancedParams = createMemo(() => nonBooleanParams().filter((p) => ADVANCED_PARAM_KEY.test(p.key)));
  const coreParams = createMemo(() => nonBooleanParams().filter((p) => !ADVANCED_PARAM_KEY.test(p.key)));
  const slParam = createMemo(() => coreParams().find((p) => /^(stop_loss_pct|sl_pct)$/.test(p.key)));
  const tpParam = createMemo(() => coreParams().find((p) => /^(take_profit_pct|tp_pct)$/.test(p.key)));
  const hasSlTp = () => Boolean(slParam() && tpParam());
  const riskRewardMode = createMemo<RiskRewardMode>(() =>
    normalizeRiskReward(props.params.risk_reward),
  );
  const isCustomRiskReward = () => usesPresetRR() && riskRewardMode() === "custom";
  const isOneToOneRiskReward = () => riskRewardMode() === "1:1";
  const derivedTp = createMemo(() => {
    const sl = slParam();
    const ratio = riskRewardRatio(riskRewardMode());
    if (!sl || ratio == null) return null;
    const slValue = Number(props.params[sl.key] ?? sl.default);
    if (!Number.isFinite(slValue) || slValue <= 0) return null;
    return Math.round(slValue * ratio * 100) / 100;
  });
  const customTpDefault = (slValue: number) => Math.round(slValue * 2 * 100) / 100;
  const handleRiskRewardChange = (mode: RiskRewardMode) => {
    const sl = slParam();
    const tp = tpParam();
    const slValue = sl ? Number(props.params[sl.key] ?? sl.default) : NaN;
    const ratio = riskRewardRatio(mode);
    // Keep TP consistent with the chosen ratio even when a later backend path
    // reads tp_pct directly; the engine still derives TP from SL × ratio.
    if (sl && tp && Number.isFinite(slValue) && slValue > 0) {
      if (ratio != null) {
        props.onParamChange(tp.key, Math.round(slValue * ratio * 100) / 100);
      } else {
        // Custom rejects SL >= TP, so never inherit an equal/lower TP from a
        // preset (notably 1:1); a valid explicit TP is left untouched.
        const tpValue = Number(props.params[tp.key]);
        if (!Number.isFinite(tpValue) || tpValue <= slValue) {
          props.onParamChange(tp.key, customTpDefault(slValue));
        }
      }
    }
    props.onParamChange("risk_reward", mode);
  };
  // The backend rejects SL >= TP ("Stop Loss must be less than Take Profit"):
  // only Custom owns both inputs, so surface the check there.
  const slTpError = createMemo(() => {
    const sl = slParam();
    const tp = tpParam();
    if (!isCustomRiskReward() || !sl || !tp) return null;
    const slValue = Number(props.params[sl.key]);
    const tpValue = Number(props.params[tp.key]);
    if (!Number.isFinite(slValue) || !Number.isFinite(tpValue)) return null;
    return slValue >= tpValue ? "Stop Loss must be less than Take Profit" : null;
  });
  // Variation/strategy switches replace params in one patch. When Custom is
  // active and a loaded template has SL >= TP (e.g. variation 7, sl=1/tp=1),
  // lift TP to SL × 2 while keeping the user's SL. Gating on the load key
  // leaves manual SL/TP edits (and their inline slTpError) untouched.
  let lastSelectionKey = `${props.selectedStrategy}|${props.selectedVariation ?? ""}`;
  createEffect(() => {
    const selectionKey = `${props.selectedStrategy}|${props.selectedVariation ?? ""}`;
    void props.params;
    const loaded = pendingParamsLoad || selectionKey !== lastSelectionKey;
    lastSelectionKey = selectionKey;
    pendingParamsLoad = false;
    if (!loaded || !isCustomRiskReward()) return;
    const sl = slParam();
    const tp = tpParam();
    if (!sl || !tp) return;
    const slValue = Number(props.params[sl.key] ?? sl.default);
    if (!Number.isFinite(slValue) || slValue <= 0) return;
    const tpValue = Number(props.params[tp.key] ?? tp.default);
    if (!Number.isFinite(tpValue) || tpValue <= slValue) {
      props.onParamChange(tp.key, customTpDefault(slValue));
    }
  });
  const tradeSizeDefault = createMemo(() =>
    (BACKEND_STRATEGY_PARAM_SCHEMA[props.selectedStrategy] ?? []).find((p) => p.key === "trade_size")?.default,
  );
  const tradeSizeDisplay = () => props.params.trade_size ?? tradeSizeDefault() ?? 100;
  const gridParams = createMemo(() =>
    coreParams().filter((p) => p !== slParam() && p !== tpParam()),
  );

  // Distinguish "nothing selected yet" from "selected, but this strategy
  // declares no params" (empty schema, e.g. week42) in the fallback below.
  const emptyParamsText = createMemo(() =>
    props.selectedStrategy ? "No parameters for this strategy" : "Select a strategy to configure parameters",
  );

  // Out-of-range day counts stay visible while typed (no silent rewrite) and
  // are explained inline; only a valid whole number is committed to the store.
  const [daysDraft, setDaysDraft] = createSignal<string | null>(null);
  createEffect(() => {
    // An external change (URL hydration, reset, stepper) supersedes a draft.
    void props.days;
    setDaysDraft(null);
  });
  const daysError = createMemo(() => {
    const raw = daysDraft();
    if (raw == null) return undefined;
    const numeric = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(numeric)) return "Enter a number of days.";
    if (!Number.isInteger(numeric)) return "Use whole days.";
    if (numeric < MIN_CONFIG_DAYS) return `Minimum is ${MIN_CONFIG_DAYS} days.`;
    if (numeric > MAX_BACKTEST_DAYS) return `Maximum is ${MAX_BACKTEST_DAYS} days.`;
    return undefined;
  });
  const handleDaysChange = (value: number | string) => {
    const raw = String(value ?? "");
    // Empty keeps the documented default fallback (test-pinned).
    if (raw.trim() === "") {
      setDaysDraft(null);
      props.onDaysChange(DEFAULT_DAYS);
      return;
    }
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || !Number.isInteger(numeric) || numeric < MIN_CONFIG_DAYS || numeric > MAX_BACKTEST_DAYS) {
      setDaysDraft(raw);
      return;
    }
    setDaysDraft(null);
    props.onDaysChange(numeric);
  };

  // Out-of-range capital stays visible while typed and is explained inline;
  // only a positive finite amount is committed to params.capital.
  const [capitalDraft, setCapitalDraft] = createSignal<string | null>(null);
  createEffect(() => {
    void props.params.capital;
    setCapitalDraft(null);
  });
  const capitalError = createMemo(() => {
    const raw = capitalDraft();
    if (raw == null) return undefined;
    const numeric = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(numeric) || numeric <= 0) {
      return "Capital must be greater than 0.";
    }
    return undefined;
  });
  const handleCapitalChange = (value: number | string) => {
    const raw = String(value ?? "");
    const numeric = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(numeric) || numeric <= 0) {
      setCapitalDraft(raw);
      return;
    }
    setCapitalDraft(null);
    props.onParamChange("capital", numeric);
  };

  // The params middle is the only scrolling region now (CollapsiblePanel's
  // body gets a full-height, non-overflowing child), so it carries the
  // scroll-region attrs — conditionally, mirroring CollapsiblePanel: a
  // keyboard-focusable labelled region only while it actually overflows.
  let paramsEl: HTMLDivElement | undefined;
  let paramsObserver: ResizeObserver | null = null;
  let paramsMutationObserver: MutationObserver | null = null;
  const [paramsOverflowing, setParamsOverflowing] = createSignal(false);

  // Row geometry in content coordinates, read from the live DOM. Null when no
  // rows are rendered; zero heights (happy-dom) are filtered by callers.
  const readParamsRows = (): ParamsRowRect[] | null => {
    const el = paramsEl;
    if (!el) return null;
    const rows = Array.from(el.querySelectorAll<HTMLElement>("[data-param-row]"));
    if (rows.length === 0) return null;
    const base = el.getBoundingClientRect().top - el.scrollTop;
    return rows.map((row) => {
      const rect = row.getBoundingClientRect();
      return { top: rect.top - base, height: rect.height };
    });
  };
  // Rest at the top of the list: shift by at most one row so the bottom edge
  // lands on a row boundary. Done only near the top, never after the user
  // scrolled away.
  const alignParamsAtRest = () => {
    const el = paramsEl;
    if (!el || el.scrollTop > 10) return;
    const rows = readParamsRows();
    if (!rows) return;
    const target = paramsRestScrollTop({
      viewportHeight: el.clientHeight,
      scrollTop: el.scrollTop,
      rows,
      headingBottom: 0,
    });
    if (target != null) el.scrollTop = target;
  };
  const measureParams = () => {
    const el = paramsEl;
    setParamsOverflowing(
      !!el && (el.scrollHeight - el.clientHeight > 2 || el.scrollWidth - el.clientWidth > 2),
    );
    alignParamsAtRest();
  };
  // Measuring reads every param row's rect (forced layout) and may write
  // scrollTop. Resize/Mutation observers and the window resize listener all
  // fire for the same layout change, so latch them into one measurement per
  // frame instead of one per callback.
  let paramsMeasureFrame = 0;
  const scheduleParamsMeasure = () => {
    if (paramsMeasureFrame !== 0) return;
    if (typeof requestAnimationFrame !== "function") {
      measureParams();
      return;
    }
    paramsMeasureFrame = requestAnimationFrame(() => {
      paramsMeasureFrame = 0;
      measureParams();
    });
  };
  const observeParams = (el: HTMLDivElement | undefined) => {
    paramsObserver?.disconnect();
    paramsObserver = null;
    paramsMutationObserver?.disconnect();
    paramsMutationObserver = null;
    paramsEl = el;
    if (el && typeof ResizeObserver !== "undefined") {
      paramsObserver = new ResizeObserver(scheduleParamsMeasure);
      paramsObserver.observe(el);
      if (el.firstElementChild) paramsObserver.observe(el.firstElementChild);
    }
    // The scrollport's box survives a strategy switch, so a ResizeObserver
    // alone would leave the fade/region state stale after the params change
    // (same reason CollapsiblePanel watches its body for mutations).
    if (el && typeof MutationObserver !== "undefined") {
      paramsMutationObserver = new MutationObserver(scheduleParamsMeasure);
      paramsMutationObserver.observe(el, { childList: true, subtree: true, characterData: true });
    }
    measureParams();
  };
  onMount(() => {
    const onResize = () => scheduleParamsMeasure();
    window.addEventListener("resize", onResize);
    onCleanup(() => {
      window.removeEventListener("resize", onResize);
      if (paramsMeasureFrame !== 0 && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(paramsMeasureFrame);
      }
      paramsMeasureFrame = 0;
      paramsObserver?.disconnect();
      paramsMutationObserver?.disconnect();
    });
  });

  // One scrolling body holds all four sections; only the action bar (when the
  // page has not suppressed it) is pinned to the bottom.
  return (
    <Box
      id="config-form"
      data-testid="strategy-config"
      className="flex h-full min-h-0 flex-col"
    >
      {/* One scrolling body, grouped into four 28px-row sections. Only the
          action bar (when present) is pinned below. */}
      <div
        ref={observeParams}
        data-testid="config-params-scroll"
        className="@container flex min-h-0 flex-1 flex-col gap-2 overflow-auto px-2 py-2"
        role={paramsOverflowing() ? "region" : undefined}
        tabIndex={paramsOverflowing() ? 0 : undefined}
        aria-label={paramsOverflowing() ? "Backtest parameters — scroll for more" : undefined}
      >
        <Section title="Universe" testId="config-section-universe">
          <Field label="Strategy" htmlFor="variation-select" title={selectLabel() || undefined}>
            <Select
              id="variation-select"
              className="config-variation-select [&_input]:text-ellipsis"
              data-testid="variation-select"
              placeholder="Select strategy or template"
              value={selectValue()}
              onChange={(v) => handleVariationChange(v)}
              data={selectData()}
              size="xs"
              // The 12-stop Config tab budget leaves no room for a clear
              // adornment once Risk:Reward and Capital are editable rows.
              clearable={false}
              searchable
              disabled={props.isRunning}
              w="100%"
            />
          </Field>

          <Field label="Symbols" htmlFor="symbol-multiselect" inert={props.isRunning}>
            <SymbolChips selectedSymbols={props.selectedSymbols} onSymbolsChange={props.onSymbolsChange} />
          </Field>
        </Section>

        <Section title="Window" testId="config-section-window">
          <Field label="Days" htmlFor="backtest-days-input">
            <NumberInput
              id="backtest-days-input"
              data-testid="days-input"
              value={daysDraft() ?? props.days}
              onChange={handleDaysChange}
              error={daysError()}
              min={MIN_CONFIG_DAYS}
              max={MAX_BACKTEST_DAYS}
              step={30}
              suffix="d"
              hideControls
              size="xs"
              disabled={props.isRunning}
              // 64px left too little room after the suffix inset ("120" read
              // as "12"); 80px fits four digits and keeps the unit cue.
              w={80}
            />
          </Field>
        </Section>

        <Section title="Parameters" testId="config-section-parameters">
      <Show
        when={!isLocked()}
        fallback={
          <Box
            data-testid="locked-strategy-summary"
            className="flex min-h-7 flex-col justify-center gap-1"
          >
            <Text size="xs" fw={600} className="truncate" title={lockedSummary()}>
              {lockedSummary()}
            </Text>
            <Text size="xs" c="dimmed" data-testid="locked-strategy-note">
              Locked strategy — select and run
            </Text>
          </Box>
        }
      >
      <Show
        when={!isPatternTrade()}
        fallback={
          <Box
            inert={props.isRunning || undefined}
            aria-disabled={props.isRunning || undefined}
            className={props.isRunning ? "opacity-50" : undefined}
          >
            <LazyBoundary label="pattern strategy editor">
              <PatternStrategyConfigPanel
                params={props.params}
                onApplyPatternStrategy={handleApplyPatternStrategy}
                onRun={props.onRun}
              />
            </LazyBoundary>
          </Box>
        }
      >
        <Show
          when={hasParams()}
          fallback={
            <Text size="xs" c="dimmed" className="block py-1">
              {emptyParamsText()}
            </Text>
          }
        >
          {/* Booleans are one 20px wrap row, never full label+control rows. */}
          <Show when={booleanParams().length > 0}>
            <Box
              ref={(el: HTMLDivElement | undefined) => (booleanRowEl = el)}
              className="flex min-h-7 flex-wrap items-center gap-1"
              inert={props.isRunning || undefined}
              aria-disabled={props.isRunning || undefined}
              onKeyDown={handleBooleanKeyDown}
              data-testid="boolean-params-row"
            >
              <For each={booleanParams()}>{(param) => (
                <span data-param-row={param.key}>
                  <ParamInput
                    param={{ ...param, label: shortBooleanLabel(param.label, param.key) }}
                    value={props.params[param.key]}
                    onChange={(value) => props.onParamChange(param.key, value)}
                  />
                </span>
              )}</For>
            </Box>
          </Show>

          <Box
            className={`flex flex-col gap-1${props.isRunning ? " opacity-50" : ""}`}
            inert={props.isRunning || undefined}
            aria-disabled={props.isRunning || undefined}
          >
            {/* One column below a 400px rail, two above it. */}
            <Box className="grid grid-cols-1 gap-1 @min-[400px]:grid-cols-2">
              <For each={gridParams()}>{(param) => (
                <Field label={param.label} rowId={param.key}>
                  <ParamInput
                    param={param}
                    value={props.params[param.key]}
                    onChange={(value) => props.onParamChange(param.key, value)}
                  />
                </Field>
              )}</For>
            </Box>

            <Show when={advancedParams().length > 0}>
              <Box className="flex h-7 items-center">
                <Popover position="top-start" width={280}>
                  {/* PopoverTarget's own button is the trigger: nesting a Button
                      inside it produced two consecutive "Advanced" tab stops. */}
                  <PopoverTarget
                    data-testid="advanced-params-btn"
                    className="h-7 rounded-[6px] px-2 text-xs font-semibold text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-text"
                  >
                    <span className="inline-flex items-center gap-1">
                      Advanced
                      <IconChevronDown size={12} />
                    </span>
                  </PopoverTarget>
                  <PopoverDropdown p={2}>
                    <Box className="flex flex-col gap-1">
                      <For each={advancedParams()}>{(param) => (
                        <Field label={param.label}>
                          <ParamInput
                            param={param}
                            value={props.params[param.key]}
                            onChange={(value) => props.onParamChange(param.key, value)}
                          />
                        </Field>
                      )}</For>
                    </Box>
                  </PopoverDropdown>
                </Popover>
              </Box>
            </Show>
          </Box>
        </Show>
      </Show>
      </Show>
        </Section>

        <Section title="Risk" testId="config-section-risk">
          <Box
            className={`flex flex-col gap-1${props.isRunning ? " opacity-50" : ""}`}
            inert={props.isRunning || undefined}
            aria-disabled={props.isRunning || undefined}
          >
            <Show when={!isLocked()}>
            {/* Risk:reward presets replace manual TP entry unless Custom is chosen. */}
            <Show when={!isPatternTrade() && hasSlTp() && usesPresetRR()}>
              <Box className="flex h-7 min-w-0 items-center gap-2" data-param-row="risk_reward">
                <Text size="xs" c="dimmed" fw={600} className="w-[96px] shrink-0 truncate">
                  Risk : Reward
                </Text>
                <RiskRewardControl
                  value={riskRewardMode()}
                  onChange={handleRiskRewardChange}
                  disabled={props.isRunning}
                />
              </Box>
            </Show>

            {/* A paired SL/TP row reads as one decision and saves a row. */}
            <Show when={!isPatternTrade() && hasSlTp() && usesPresetRR()}>
              <Box className="flex h-7 min-w-0 items-center gap-2">
                <Text size="xs" c="dimmed" fw={600} className="w-[96px] shrink-0 truncate">
                  SL / TP
                </Text>
                <span data-param-row={slParam()!.key}>
                  <ParamInput
                    param={slParam()!}
                    value={props.params[slParam()!.key]}
                    onChange={(value) => props.onParamChange(slParam()!.key, value)}
                    width={64}
                  />
                </span>
                <span
                  data-param-row={tpParam()!.key}
                  hidden={!isCustomRiskReward() || undefined}
                  inert={!isCustomRiskReward() || undefined}
                  aria-hidden={!isCustomRiskReward() || undefined}
                >
                  <ParamInput
                    param={tpParam()!}
                    value={props.params[tpParam()!.key]}
                    onChange={(value) => props.onParamChange(tpParam()!.key, value)}
                    width={64}
                  />
                </span>
                <Show when={!isCustomRiskReward()}>
                  <Text
                    size="xs"
                    c="dimmed"
                    className="min-w-0 truncate"
                    data-testid="derived-tp-hint"
                    title={
                      isOneToOneRiskReward()
                        ? "Take profit equals stop loss: breakeven target before costs"
                        : "Take profit derived from Stop Loss × risk:reward ratio by the backtest engine"
                    }
                  >
                    {isOneToOneRiskReward()
                      ? "1:1 — equal SL/TP (breakeven target)"
                      : derivedTp() != null
                        ? `TP ${derivedTp()}%`
                        : `TP = SL × ${riskRewardRatio(riskRewardMode())}`}
                  </Text>
                </Show>
                <Show when={slTpError()}>
                  {(message) => (
                    <Text
                      size="xs"
                      className="min-w-0 truncate text-fin-negative"
                      title={message()}
                      data-testid="sl-tp-error"
                    >
                      SL must be &lt; TP
                    </Text>
                  )}
                </Show>
              </Box>
            </Show>

            <Field label="Capital" htmlFor="capital-input" rowId="capital" className="min-w-0">
              <NumberInput
                id="capital-input"
                data-testid="capital-input"
                aria-label="Capital"
                value={capitalDraft() ?? (props.params.capital ?? DEFAULT_CAPITAL)}
                onChange={handleCapitalChange}
                error={capitalError()}
                min={MIN_CAPITAL}
                step={CAPITAL_STEP}
                hideControls
                size="xs"
                disabled={props.isRunning}
                w={112}
              />
              <Text size="xs" c="dimmed" className="ml-2 min-w-0 truncate" data-testid="trade-size-display">
                Qty {tradeSizeDisplay()} shares
              </Text>
            </Field>
            </Show>
            <Box className="flex h-7 items-center">
              <Chip
                data-testid="include-costs-checkbox"
                checked={props.includeCosts}
                onChange={(checked) => props.onIncludeCostsChange(checked)}
                disabled={props.isRunning}
                size="xs"
              >
                Costs
              </Chip>
            </Box>
          </Box>
        </Section>
      </div>

      <Show when={!props.hideRunActions}>
      <Box
        data-testid="config-pinned-footer"
        className="shrink-0 border-t border-fin-border bg-fin-surface px-2 py-1"
      >
        <Box className="flex min-w-0 max-w-full items-center gap-1">
          <Box className="ml-auto flex min-w-0 items-center gap-1">
            <Show when={runHint()}>
              <Text
                size="xs"
                c="dimmed"
                className="max-w-[120px] truncate"
                data-testid="config-run-hint"
              >
                {runHint()}
              </Text>
            </Show>
            <Box className="inline-flex items-center">
              <Button
                variant="filled"
                size="xs"
                style={{ height: "28px" }}
                onClick={handlePrimaryRun}
                disabled={props.isRunning || props.selectedSymbols.length === 0}
                loading={props.isRunning}
                title={props.isRunning ? undefined : runBlockedReason()}
                aria-label="Run backtest"
                aria-keyshortcuts="Control+Enter Meta+Enter"
                data-testid="run-backtest-btn"
                leftSection={props.isRunning ? undefined : <IconPlayerPlay size={12} />}
              >
                {props.isRunning ? "Running…" : "Run"}
              </Button>
              {/* Opens upward: the trigger lives in the pinned bottom band, so
                  a downward menu would spill over the panel below. */}
              <Menu position="top-end">
                <Menu.Target>
                  {/* Menu.Target enriches a focusable descendant; the span
                      keeps it from adding a second, unnamed <button>. */}
                  <span className="inline-flex">
                    <ActionIcon
                      variant="light"
                      size="xs"
                      style={{ height: "28px", width: "28px" }}
                      disabled={props.isRunning || props.selectedSymbols.length === 0}
                      aria-label="Run options"
                      title={props.isRunning ? undefined : runBlockedReason() ?? "Run options"}
                      data-testid="run-menu-btn"
                    >
                      <IconChevronDown size={14} stroke={2.5} />
                    </ActionIcon>
                  </span>
                </Menu.Target>
                <Menu.Dropdown>
                  <Box className="px-2 py-1">
                    <Chip
                      size="xs"
                      checked={props.saveToHistory}
                      onChange={props.onSaveToHistoryChange}
                      data-testid="save-history-chip"
                    >
                      Save to history
                    </Chip>
                  </Box>
                  <Menu.Divider />
                  <Menu.Item
                    onClick={handleRunAndSave}
                    disabled={props.isRunning || props.selectedSymbols.length === 0}
                    leftSection={<IconPlayerPlay size={14} />}
                    aria-keyshortcuts="Control+Enter Meta+Enter"
                    data-testid="menu-run-save"
                  >
                    Run & save
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </Box>
            <ActionIcon
              variant="subtle"
              color="secondary"
              size="xs"
              onClick={props.onReset}
              disabled={props.isRunning}
              aria-label="Clear configuration"
              title="Clear configuration"
              data-testid="reset-btn"
            >
              <IconRefresh size={14} />
            </ActionIcon>
          </Box>
        </Box>
      </Box>
      </Show>
    </Box>
  );
}
