import { describe, expect, test } from "vitest";
import {
  CURRENT_PATTERN_COMBO_ID,
  DEFAULT_PATTERN_EXIT_MODE,
  DEFAULT_PATTERN_RR_TARGET,
  DEFAULT_PATTERN_TIMEFRAME,
  DEFAULT_PATTERN_TRADE_PLAN,
  MAX_PATTERN_RR_TARGET,
  MIN_PATTERN_RR_TARGET,
  PATTERN_EXIT_MODE_OPTIONS,
  PATTERN_META,
  PATTERN_QUICK_PRESETS,
  PATTERN_RULE_STATUS_OPTIONS,
  PATTERN_TIMEFRAME_OPTIONS,
  clonePatternStrategy,
  defaultPatternRule,
  describePatternLibraryError,
  describePatternStrategy,
  formatPatternRr,
  newPatternStrategyDraft,
  normalizePatternExitMode,
  normalizePatternRrTarget,
  normalizePatternStrategiesPayload,
  normalizePatternStrategy,
  normalizePatternTimeframe,
  paramsToPatternStrategy,
  patternComboExpression,
  patternDirection,
  patternExitModeOf,
  patternRrTargetOf,
  patternSideAutoAmbiguous,
  patternSideLabel,
  patternStrategiesMatchContent,
  patternStrategyErrors,
  patternStrategyToParams,
  patternTimeframeOf,
} from "./patternStrategy";
import type { SavedPatternStrategy } from "../types/patternStrategy";

function combo(over: Partial<SavedPatternStrategy> = {}): SavedPatternStrategy {
  return {
    id: "s1",
    name: "Bear Flag Day Short",
    description: "",
    match_mode: "any",
    patterns: [
      { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
      { pattern_id: "head_shoulders", status: "any", min_confidence: 0 },
    ],
    trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN },
    ...over,
  };
}

describe("pattern strategy catalog helpers", () => {
  test("maps directions and family metadata for every catalog pattern", () => {
    expect(Object.keys(PATTERN_META)).toHaveLength(49);
    expect(patternDirection("bear_flag")).toBe("bearish");
    expect(patternDirection("bull_flag")).toBe("bullish");
    expect(patternDirection("abcd")).toBe("neutral");
    expect(PATTERN_META.bear_flag).toMatchObject({
      name: "Bear Flag",
      family: "continuation",
      familyLabel: "Continuation",
      direction: "bearish",
    });
  });

  test("builds OR/AND expression and side labels", () => {
    expect(patternComboExpression(combo())).toBe("Bear Flag OR Head & Shoulders");
    expect(patternComboExpression(combo({ match_mode: "all" }))).toBe(
      "Bear Flag AND Head & Shoulders",
    );
    expect(patternSideLabel(combo())).toBe("Short");
    expect(patternSideLabel(combo({ trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN, side: "long" } }))).toBe("Long");
    expect(
      patternSideLabel(
        combo({
          patterns: [
            { pattern_id: "bull_flag", status: "any", min_confidence: 0 },
            { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
          ],
        }),
      ),
    ).toContain("Mixed");
  });

  test("auto side is ambiguous for mixed or neutral pattern directions", () => {
    const mixed = combo({
      patterns: [
        { pattern_id: "bull_flag", status: "any", min_confidence: 0 },
        { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
      ],
    });
    expect(patternSideAutoAmbiguous(mixed)).toBe(true);
    expect(patternStrategyErrors(mixed)).toContain(
      "These patterns don't share one direction. Choose Long or Short.",
    );
    const explicit = clonePatternStrategy(mixed);
    explicit.trade_plan.side = "long";
    expect(patternSideAutoAmbiguous(explicit)).toBe(false);
    expect(patternStrategyErrors(explicit)).toEqual([]);
  });

  test("plain-English description names the combo, side, entry and exit", () => {
    const text = describePatternStrategy(combo());
    expect(text).toContain("Short when any of Bear Flag OR Head & Shoulders is active");
    expect(text).toContain("Enter next session open");
    expect(text).toContain("same-day close");
    const allText = describePatternStrategy(
      combo({ match_mode: "all", trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN, holding_bars: 3, stop_loss_pct: 2 } }),
    );
    expect(allText).toContain("all of");
    expect(allText).toContain("close of session 3");
    expect(allText).toContain("SL 2%");
  });

  test("validation requires a name, patterns, unique patterns and valid trade plan", () => {
    const draft = newPatternStrategyDraft();
    expect(patternStrategyErrors(draft)).toEqual(
      expect.arrayContaining(["Give this strategy a name.", "Add at least one pattern."]),
    );
    const dup = combo({
      name: "Dup",
      patterns: [
        { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
        { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
      ],
    });
    expect(patternStrategyErrors(dup).join(" ")).toContain("only appear once");
  });

  test("normalizes untrusted payloads, dropping unknown or duplicate patterns", () => {
    const cleaned = normalizePatternStrategy({
      id: "abc",
      name: "  Clean  ",
      match_mode: "all",
      patterns: [
        { pattern_id: "bear_flag", status: "confirmed", min_confidence: 120 },
        { pattern_id: "bear_flag", status: "any" },
        { pattern_id: "not_real", status: "any" },
      ],
      trade_plan: { side: "short", holding_bars: 0, stop_loss_pct: -2, take_profit_pct: 250, trade_size: 0 },
    });
    expect(cleaned).toMatchObject({
      id: "abc",
      name: "Clean",
      match_mode: "all",
      patterns: [{ pattern_id: "bear_flag", status: "confirmed", min_confidence: 100 }],
      trade_plan: { side: "short", holding_bars: 1, stop_loss_pct: 0, take_profit_pct: 100, trade_size: 1 },
    });
    expect(normalizePatternStrategy({ id: "x", patterns: [{ pattern_id: "nope" }] })).toBeNull();
    const payload = normalizePatternStrategiesPayload({
      v: 1,
      strategies: [combo(), combo({ id: "s1", name: "duplicate id" }), { id: "bad" }],
    });
    expect(payload).toHaveLength(1);
    expect(payload[0].id).toBe("s1");
  });

  test("params round-trip preserves combo, per-rule status/confidence and trade plan", () => {
    const original = combo({
      id: "preset-1",
      name: "My Combo",
      match_mode: "all",
      patterns: [
        { pattern_id: "bull_flag", status: "forming", min_confidence: 55 },
        { pattern_id: "ascending_triangle", status: "confirmed", min_confidence: 70 },
      ],
      trade_plan: {
        side: "long",
        holding_bars: 4,
        stop_loss_pct: 1.5,
        take_profit_pct: 3,
        trade_size: 250,
        timeframe: "5m",
        exit_mode: "bracket",
        rr_target: 3,
      },
    });
    const params = patternStrategyToParams(original);
    expect(params).toMatchObject({
      pattern_id: "bull_flag",
      match_mode: "all",
      side: "long",
      holding_bars: 4,
      stop_loss_pct: 1.5,
      take_profit_pct: 3,
      trade_size: 250,
      timeframe: "5m",
      exit_mode: "bracket",
      rr_target: 3,
      pattern_strategy_id: "preset-1",
      pattern_strategy_name: "My Combo",
    });
    const parsed = paramsToPatternStrategy(params);
    expect(parsed).toEqual(original);
  });

  test("new rules default to confirmed breakout and status labels explain pre-breakout", () => {
    expect(defaultPatternRule("bear_flag")).toEqual({
      pattern_id: "bear_flag",
      status: "confirmed",
      min_confidence: 0,
    });
    expect(PATTERN_RULE_STATUS_OPTIONS.map((option) => option.value)).toEqual([
      "confirmed",
      "forming",
      "any",
    ]);
    expect(PATTERN_RULE_STATUS_OPTIONS.map((option) => option.label)).toEqual([
      "Confirmed breakout",
      "Forming (pre-breakout)",
      "Any active (includes forming)",
    ]);
    // Missing status in legacy payloads defaults to confirmed, explicit any stays.
    expect(
      paramsToPatternStrategy({ pattern_id: "bear_flag", side: "auto" }).patterns[0].status,
    ).toBe("confirmed");
    expect(normalizePatternStrategy({
      id: "legacy",
      name: "Legacy",
      patterns: [{ pattern_id: "bear_flag" }, { pattern_id: "head_shoulders", status: "any" }],
    })?.patterns.map((rule) => rule.status)).toEqual(["confirmed", "any"]);
    expect(patternStrategyToParams(combo({ patterns: [] })).signal_status).toBe("confirmed");
  });

  test("plain-English summary reflects confirmed vs pre-breakout status", () => {
    const confirmed = describePatternStrategy(combo({
      patterns: [
        { pattern_id: "bear_flag", status: "confirmed", min_confidence: 0 },
        { pattern_id: "head_shoulders", status: "confirmed", min_confidence: 0 },
      ],
    }));
    expect(confirmed).toContain("confirms a breakout on a completed 1D bar");
    expect(confirmed).not.toContain("pre-breakout");
    const forming = describePatternStrategy(combo({
      patterns: [
        { pattern_id: "bear_flag", status: "forming", min_confidence: 0 },
        { pattern_id: "head_shoulders", status: "forming", min_confidence: 0 },
      ],
    }));
    expect(forming).toContain("forming (pre-breakout)");
    const anyStatus = describePatternStrategy(combo());
    expect(anyStatus).toContain("active (includes pre-breakout forming)");
  });

  test("every catalog pattern defaults to confirmed and round-trips rules", () => {
    for (const patternId of Object.keys(PATTERN_META)) {
      const rule = defaultPatternRule(patternId);
      expect(rule.status).toBe("confirmed");
      const strategy = combo({
        id: `all-${patternId}`,
        name: patternId,
        patterns: [rule],
        trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN, side: "short" },
      });
      const params = patternStrategyToParams(strategy);
      const parsed = paramsToPatternStrategy(params);
      expect(parsed.patterns).toEqual([rule]);
      expect(params.signal_status).toBe("confirmed");
    }
  });

  test("legacy single-pattern params still parse into a one-rule combo", () => {
    const parsed = paramsToPatternStrategy({
      pattern_id: "bear_flag",
      signal_status: "confirmed",
      side: "auto",
      holding_bars: 1,
      stop_loss_pct: 0,
      take_profit_pct: 0,
      trade_size: 100,
    });
    expect(parsed.patterns).toEqual([
      { pattern_id: "bear_flag", status: "confirmed", min_confidence: 0 },
    ]);
    expect(parsed.id).toBe(CURRENT_PATTERN_COMBO_ID);
    expect(parsed.trade_plan.side).toBe("auto");
    expect(
      paramsToPatternStrategy({ pattern_id: "bear_flag", pattern_strategy_id: "saved-9" }).id,
    ).toBe("saved-9");
  });

  test("content matching separates the running combo from a saved combo sharing its id", () => {
    const saved = combo();
    const sameContent = combo({
      // A legacy payload omits the newer trade-plan fields; normalization fills them.
      trade_plan: {
        side: "auto",
        holding_bars: 1,
        stop_loss_pct: 0,
        take_profit_pct: 0,
        trade_size: 100,
      },
    });
    expect(patternStrategiesMatchContent(saved, sameContent)).toBe(true);
    expect(patternStrategiesMatchContent(saved, combo({ name: "Another combo" }))).toBe(false);
    expect(patternStrategiesMatchContent(saved, combo({ match_mode: "all" }))).toBe(false);
    expect(
      patternStrategiesMatchContent(saved, combo({ patterns: [...saved.patterns].reverse() })),
    ).toBe(false);
    expect(
      patternStrategiesMatchContent(
        saved,
        combo({ trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN, side: "long" } }),
      ),
    ).toBe(false);
    expect(
      patternStrategiesMatchContent(
        saved,
        combo({ trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN, rr_target: 3 } }),
      ),
    ).toBe(false);
  });

  test("library errors get plain-English copy and retry only for transient failures", () => {
    const invalid = describePatternLibraryError("invalid_config");
    expect(invalid).not.toBeNull();
    expect(invalid!.title).toMatch(/can't be loaded/i);
    expect(invalid!.detail).toMatch(/invalid configuration/i);
    expect(invalid!.detail).not.toContain("invalid_config");
    expect(invalid!.retryable).toBe(false);

    const network = describePatternLibraryError("Network error");
    expect(network!.retryable).toBe(true);
    expect(network!.detail).toMatch(/connection/i);
    expect(describePatternLibraryError("503 Service Unavailable")!.retryable).toBe(true);

    expect(describePatternLibraryError("401 Unauthorized")!.retryable).toBe(false);
    expect(describePatternLibraryError("401 Unauthorized")!.detail).toMatch(/session/i);

    expect(describePatternLibraryError(null)).toBeNull();
    expect(describePatternLibraryError("   ")).toBeNull();
    expect(describePatternLibraryError("mystery failure")).toMatchObject({
      detail: "mystery failure",
      retryable: false,
    });
  });

  test("trade plan defaults carry 1D, hold and a 1:2 target into drafts and clones", () => {
    expect(DEFAULT_PATTERN_TRADE_PLAN).toMatchObject({
      timeframe: DEFAULT_PATTERN_TIMEFRAME,
      exit_mode: DEFAULT_PATTERN_EXIT_MODE,
      rr_target: DEFAULT_PATTERN_RR_TARGET,
    });
    expect(newPatternStrategyDraft().trade_plan).toEqual(DEFAULT_PATTERN_TRADE_PLAN);
    expect(PATTERN_TIMEFRAME_OPTIONS.map((option) => option.value)).toEqual([
      "1D",
      "60m",
      "30m",
      "15m",
      "5m",
    ]);
    expect(PATTERN_EXIT_MODE_OPTIONS.map((option) => option.value)).toEqual(["hold", "bracket"]);

    const legacy = combo({
      trade_plan: {
        side: "long",
        holding_bars: 2,
        stop_loss_pct: 1,
        take_profit_pct: 2,
        trade_size: 50,
      },
    });
    expect(clonePatternStrategy(legacy).trade_plan).toMatchObject({
      side: "long",
      timeframe: "1D",
      exit_mode: "hold",
      rr_target: 2,
    });
  });

  test("derived trade-plan defaults and bounds keep the backend's values", () => {
    // Pins the generated-schema derivation to the values the UI shipped with.
    expect(DEFAULT_PATTERN_TIMEFRAME).toBe("1D");
    expect(DEFAULT_PATTERN_EXIT_MODE).toBe("hold");
    expect(DEFAULT_PATTERN_RR_TARGET).toBe(2);
    expect(MIN_PATTERN_RR_TARGET).toBe(0.5);
    expect(MAX_PATTERN_RR_TARGET).toBe(5);
    expect(DEFAULT_PATTERN_TRADE_PLAN).toEqual({
      side: "auto",
      holding_bars: 1,
      stop_loss_pct: 0,
      take_profit_pct: 0,
      trade_size: 100,
      timeframe: "1D",
      exit_mode: "hold",
      rr_target: 2,
    });
    expect(patternStrategyErrors(combo({
      trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN, holding_bars: 61 },
    }))).toContain("Hold sessions must be 1–60.");
    expect(patternStrategyErrors(combo({
      trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN, trade_size: 5001 },
    }))).toContain("Trade size must be 1–5000.");
  });

  test("W/M quick presets map to the catalog ids and keep auto side ambiguous for the combo", () => {
    const byId = Object.fromEntries(PATTERN_QUICK_PRESETS.map((preset) => [preset.id, preset]));
    expect(byId.w?.patternIds).toEqual(["w_pattern"]);
    expect(byId.m?.patternIds).toEqual(["inverse_w"]);
    expect(byId.wm?.patternIds).toEqual(["w_pattern", "inverse_w"]);
    for (const preset of PATTERN_QUICK_PRESETS) {
      for (const patternId of preset.patternIds) {
        expect(PATTERN_META[patternId]).toBeDefined();
      }
    }
    const w = combo({ patterns: [defaultPatternRule("w_pattern")] });
    expect(patternSideLabel(w)).toBe("Long");
    const m = combo({ patterns: [defaultPatternRule("inverse_w")] });
    expect(patternSideLabel(m)).toBe("Short");
    const wm = combo({
      patterns: [defaultPatternRule("w_pattern"), defaultPatternRule("inverse_w")],
    });
    expect(patternSideAutoAmbiguous(wm)).toBe(true);
    expect(patternStrategyErrors(wm)).toContain(
      "These patterns don't share one direction. Choose Long or Short.",
    );
  });

  test("legacy saved strategies and params fill the new trade-plan defaults", () => {
    const legacy = normalizePatternStrategy({
      id: "legacy",
      name: "Legacy",
      patterns: [{ pattern_id: "bear_flag" }],
      trade_plan: { side: "short", holding_bars: 2 },
    });
    expect(legacy?.trade_plan).toMatchObject({
      timeframe: "1D",
      exit_mode: "hold",
      rr_target: 2,
    });
    expect(patternTimeframeOf(legacy!.trade_plan)).toBe("1D");
    expect(patternExitModeOf(legacy!.trade_plan)).toBe("hold");
    expect(patternRrTargetOf(legacy!.trade_plan)).toBe(2);
    expect(patternStrategyToParams(legacy!)).toMatchObject({
      timeframe: "1D",
      exit_mode: "hold",
      rr_target: 2,
    });

    const parsed = paramsToPatternStrategy({ pattern_id: "bear_flag" });
    expect(parsed.trade_plan).toMatchObject({
      timeframe: "1D",
      exit_mode: "hold",
      rr_target: 2,
    });
  });

  test("timeframe/exit values normalize and rr_target clamps to 0.5–5", () => {
    expect(normalizePatternTimeframe("1d")).toBe("1D");
    expect(normalizePatternTimeframe("1D")).toBe("1D");
    expect(normalizePatternTimeframe(60)).toBe("60m");
    expect(normalizePatternTimeframe("15m")).toBe("15m");
    expect(normalizePatternTimeframe("weekly")).toBe("1D");
    expect(normalizePatternExitMode("bracket")).toBe("bracket");
    expect(normalizePatternExitMode("nope")).toBe("hold");
    expect(normalizePatternRrTarget(0.1)).toBe(MIN_PATTERN_RR_TARGET);
    expect(normalizePatternRrTarget(99)).toBe(MAX_PATTERN_RR_TARGET);
    expect(normalizePatternRrTarget("bad")).toBe(DEFAULT_PATTERN_RR_TARGET);
    expect(normalizePatternRrTarget("")).toBe(DEFAULT_PATTERN_RR_TARGET);

    const parsed = paramsToPatternStrategy({
      pattern_id: "bear_flag",
      timeframe: "30m",
      exit_mode: "bracket",
      rr_target: 9,
    });
    expect(parsed.trade_plan).toMatchObject({
      timeframe: "30m",
      exit_mode: "bracket",
      rr_target: MAX_PATTERN_RR_TARGET,
    });
    const low = paramsToPatternStrategy({ pattern_id: "bear_flag", rr_target: -3 });
    expect(low.trade_plan.rr_target).toBe(MIN_PATTERN_RR_TARGET);
    const emitted = patternStrategyToParams(
      combo({ trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN, rr_target: 0.1 } }),
    );
    expect(emitted.rr_target).toBe(MIN_PATTERN_RR_TARGET);
  });

  test("plain-English description names timeframe and bracket target when non-default", () => {
    const bracketed = describePatternStrategy(
      combo({
        trade_plan: {
          ...DEFAULT_PATTERN_TRADE_PLAN,
          timeframe: "5m",
          exit_mode: "bracket",
          rr_target: 2,
        },
      }),
    );
    expect(bracketed).toContain("on a completed 5m bar");
    expect(bracketed).toContain("· 5m · bracket 1:2");
    expect(formatPatternRr(1.5)).toBe("1:1.5");
    const plain = describePatternStrategy(combo());
    expect(plain).toContain("on a completed 1D bar");
    expect(plain).not.toContain("bracket");
  });
});
