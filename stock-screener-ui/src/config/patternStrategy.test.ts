import { describe, expect, test } from "vitest";
import {
  DEFAULT_PATTERN_TRADE_PLAN,
  PATTERN_META,
  PATTERN_RULE_STATUS_OPTIONS,
  clonePatternStrategy,
  defaultPatternRule,
  describePatternStrategy,
  newPatternStrategyDraft,
  normalizePatternStrategiesPayload,
  normalizePatternStrategy,
  paramsToPatternStrategy,
  patternComboExpression,
  patternDirection,
  patternSideAutoAmbiguous,
  patternSideLabel,
  patternStrategyErrors,
  patternStrategyToParams,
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
    expect(parsed.id).toBe("current-pattern-combo");
    expect(parsed.trade_plan.side).toBe("auto");
  });
});
