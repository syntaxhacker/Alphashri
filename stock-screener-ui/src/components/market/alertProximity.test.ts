import { describe, expect, it } from "vitest";
import {
  alertProximity,
  closestAlertProximity,
  isPastAlertProximity,
  type AlertProximityQuote,
  type AlertProximityRule,
} from "./alertProximity";

function rule(kind: string, params: AlertProximityRule["params"] = {}): AlertProximityRule {
  return { kind, params };
}

function quote(overrides: AlertProximityQuote = {}): AlertProximityQuote {
  return { close: 100, change: 0, change1m: 0, change5m: 0, sma20: 100, sma50: 100, sma200: 100, ...overrides };
}

describe("alertProximity price kinds", () => {
  it("price_above below threshold: positive signed distance, empty progress, far band", () => {
    const prox = alertProximity(rule("price_above", { threshold: 110 }), quote());
    expect(prox?.distancePct).toBeCloseTo(10);
    expect(prox?.progress).toBeCloseTo(0);
    expect(prox?.band).toBe("far");
    expect(prox?.absoluteDistance).toBeCloseTo(10);
    expect(prox?.displayPctPoints).toBeNull();
  });

  it("price_above within 1%: progress >= 0.9 and close band", () => {
    const prox = alertProximity(rule("price_above", { threshold: 100.8 }), quote());
    expect(prox?.distancePct).toBeCloseTo(0.8);
    expect(prox?.progress).toBeCloseTo(0.92);
    expect(prox?.band).toBe("close");
  });

  it("price_above already past threshold: negative distance, progress 1, close band", () => {
    const prox = alertProximity(rule("price_above", { threshold: 100 }), quote({ close: 110 }));
    expect(prox?.distancePct).toBeCloseTo(-9.0909, 3);
    expect(prox?.progress).toBe(1);
    expect(prox?.band).toBe("close");
  });

  it("price_below mirrors price_above with opposite sign", () => {
    const far = alertProximity(rule("price_below", { threshold: 90 }), quote());
    expect(far?.distancePct).toBeCloseTo(10);
    expect(far?.progress).toBeCloseTo(0);
    const near = alertProximity(rule("price_below", { threshold: 99.2 }), quote());
    expect(near?.distancePct).toBeCloseTo(0.8);
    expect(near?.band).toBe("close");
    const past = alertProximity(rule("price_below", { threshold: 100 }), quote({ close: 90 }));
    expect(past?.distancePct).toBeCloseTo(-11.1111, 3);
    expect(past?.progress).toBe(1);
  });

  it("price_crosses uses absolute distance for banding and progress", () => {
    const near = alertProximity(rule("price_crosses", { threshold: 102 }), quote());
    expect(near?.distancePct).toBeCloseTo(2);
    expect(near?.progress).toBeCloseTo(0.8);
    expect(near?.band).toBe("near");
    const below = alertProximity(rule("price_crosses", { threshold: 98 }), quote());
    expect(below?.distancePct).toBeCloseTo(2);
    const at = alertProximity(rule("price_crosses", { threshold: 100 }), quote());
    expect(at?.distancePct).toBeCloseTo(0);
    expect(at?.progress).toBe(1);
    expect(at?.band).toBe("close");
    const far = alertProximity(rule("price_crosses", { threshold: 115 }), quote());
    expect(far?.progress).toBe(0);
    expect(far?.band).toBe("far");
  });

  it("band edges: <1 close, 1 to <3 near, >=3 far", () => {
    expect(alertProximity(rule("price_above", { threshold: 100.99 }), quote())?.band).toBe("close");
    expect(alertProximity(rule("price_above", { threshold: 101 }), quote())?.band).toBe("near");
    expect(alertProximity(rule("price_above", { threshold: 102.99 }), quote())?.band).toBe("near");
    expect(alertProximity(rule("price_above", { threshold: 103 }), quote())?.band).toBe("far");
  });
});

describe("alertProximity pct_move kinds", () => {
  it("pct_move_1m any-direction uses catalog default 0.5 and reports remaining points", () => {
    const prox = alertProximity(rule("pct_move_1m", { direction: "any" }), quote({ change1m: 0.4 }));
    expect(prox?.distancePct).toBeCloseTo(20);
    expect(prox?.progress).toBeCloseTo(0.8);
    expect(prox?.displayPctPoints).toBeCloseTo(0.1);
    expect(prox?.absoluteDistance).toBeNull();
  });

  it("pct_move_1m accepts the wire spelling change_1m", () => {
    const prox = alertProximity(rule("pct_move_1m", {}), { close: 100, change_1m: 0.25 });
    expect(prox?.distancePct).toBeCloseTo(50);
    expect(prox?.progress).toBeCloseTo(0.5);
  });

  it("pct_move_5m explicit threshold with a down move in any-direction", () => {
    const prox = alertProximity(
      rule("pct_move_5m", { threshold_pct: 3, direction: "any" }),
      quote({ change5m: -2.7 }),
    );
    expect(prox?.distancePct).toBeCloseTo(10);
    expect(prox?.progress).toBeCloseTo(0.9);
    expect(prox?.displayPctPoints).toBeCloseTo(0.3);
  });

  it("pct_move_day up-direction uses the day change signed toward up", () => {
    const prox = alertProximity(
      rule("pct_move_day", { threshold_pct: 5, direction: "up" }),
      quote({ change: 4 }),
    );
    expect(prox?.distancePct).toBeCloseTo(20);
    expect(prox?.progress).toBeCloseTo(0.8);
    expect(prox?.displayPctPoints).toBeCloseTo(1);
  });

  it("pct_move_day down-direction needs a down move: an up day is further than remaining", () => {
    const prox = alertProximity(
      rule("pct_move_day", { threshold_pct: 5, direction: "down" }),
      quote({ change: 4 }),
    );
    expect(prox?.distancePct).toBeCloseTo(180);
    expect(prox?.progress).toBe(0);
    expect(prox?.displayPctPoints).toBeCloseTo(9);
    expect(prox?.band).toBe("far");
  });

  it("pct already past threshold: negative distance, progress 1, close band", () => {
    const prox = alertProximity(rule("pct_move_1m", { threshold_pct: 0.5 }), quote({ change1m: 0.6 }));
    expect(prox?.distancePct).toBeCloseTo(-20);
    expect(prox?.progress).toBe(1);
    expect(prox?.band).toBe("close");
    expect(prox?.displayPctPoints).toBeCloseTo(-0.1);
  });

  it("pct_move_5m falls back to catalog default 3 when threshold_pct is null", () => {
    const prox = alertProximity(
      rule("pct_move_5m", { threshold_pct: null, direction: "any" }),
      quote({ change5m: 1.5 }),
    );
    expect(prox?.distancePct).toBeCloseTo(50);
    expect(prox?.progress).toBeCloseTo(0.5);
  });
});

describe("alertProximity sma_cross", () => {
  it("sma20 distance uses the abs percent to the SMA for banding and progress", () => {
    const prox = alertProximity(
      rule("sma_cross", { period: 20, timeframe: "1D", direction: "above" }),
      quote({ sma20: 98 }),
    );
    expect(prox?.distancePct).toBeCloseTo(2.0408, 3);
    expect(prox?.progress).toBeCloseTo(0.7959, 3);
    expect(prox?.band).toBe("near");
    expect(prox?.absoluteDistance).toBeCloseTo(2);
  });

  it("sma50 at the average is close with full progress", () => {
    const prox = alertProximity(
      rule("sma_cross", { period: 50, timeframe: "1D", direction: "below" }),
      quote({ sma50: 100 }),
    );
    expect(prox?.distancePct).toBeCloseTo(0);
    expect(prox?.progress).toBe(1);
    expect(prox?.band).toBe("close");
  });

  it("sma200 far away has empty progress", () => {
    const prox = alertProximity(
      rule("sma_cross", { period: 200, timeframe: "1D", direction: "above" }),
      quote({ sma200: 150 }),
    );
    expect(prox?.distancePct).toBeCloseTo(33.3333, 3);
    expect(prox?.progress).toBe(0);
    expect(prox?.band).toBe("far");
  });

  it("non-snapshot periods and intraday timeframes have no hub field: null", () => {
    expect(
      alertProximity(rule("sma_cross", { period: 30, timeframe: "1D", direction: "above" }), quote()),
    ).toBeNull();
    expect(
      alertProximity(rule("sma_cross", { period: 20, timeframe: "5m", direction: "above" }), quote({ sma20: 98 })),
    ).toBeNull();
  });
});

describe("alertProximity missing inputs", () => {
  it("returns null without a quote or with a missing/invalid close", () => {
    const r = rule("price_above", { threshold: 110 });
    expect(alertProximity(r, null)).toBeNull();
    expect(alertProximity(r, undefined)).toBeNull();
    expect(alertProximity(r, quote({ close: null }))).toBeNull();
    expect(alertProximity(r, quote({ close: 0 }))).toBeNull();
    expect(alertProximity(r, { change: 1 })).toBeNull();
  });

  it("returns null for missing or invalid thresholds and unknown kinds", () => {
    expect(alertProximity(rule("price_above", {}), quote())).toBeNull();
    expect(alertProximity(rule("price_above", { threshold: 0 }), quote())).toBeNull();
    expect(alertProximity(rule("price_above", { threshold: Number.NaN }), quote())).toBeNull();
    expect(alertProximity(rule("pct_move_1m", { threshold_pct: 0 }), quote({ change1m: 0.4 }))).toBeNull();
    expect(alertProximity(rule("mystery_kind", { threshold: 110 }), quote())).toBeNull();
  });

  it("returns null when the move or SMA field the kind needs is missing", () => {
    expect(alertProximity(rule("pct_move_1m", {}), { close: 100, change1m: null })).toBeNull();
    expect(alertProximity(rule("pct_move_day", {}), { close: 100, change: null })).toBeNull();
    expect(
      alertProximity(rule("sma_cross", { period: 20, timeframe: "1D", direction: "above" }), { close: 100 }),
    ).toBeNull();
    expect(alertProximity(rule("price_above", null), quote())).toBeNull();
  });
});

describe("closestAlertProximity", () => {
  it("picks the rule with the smallest distancePct and keeps the first on a tie", () => {
    const far = rule("price_above", { threshold: 130 });
    const close = rule("price_above", { threshold: 101 });
    const picked = closestAlertProximity([far, close], quote());
    expect(picked?.rule).toBe(close);
    expect(picked?.proximity.distancePct).toBeCloseTo(1);
    const tieA = rule("price_crosses", { threshold: 102 });
    const tieB = rule("price_crosses", { threshold: 98 });
    expect(closestAlertProximity([tieA, tieB], quote())?.rule).toBe(tieA);
  });

  it("a near non-past rule beats a past-trigger rule (V1008)", () => {
    const past = rule("price_above", { threshold: 90 });
    const near = rule("price_below", { threshold: 99.5 });
    const picked = closestAlertProximity([near, past], quote());
    expect(picked?.rule).toBe(near);
    expect(picked?.proximity.distancePct).toBeCloseTo(0.5);
    expect(closestAlertProximity([past, near], quote())?.rule).toBe(near);
  });

  it("when all rules are past, the first past rule is primary (V1008)", () => {
    const firstPast = rule("price_above", { threshold: 90 });
    const deeperPast = rule("price_above", { threshold: 80 });
    const picked = closestAlertProximity([firstPast, deeperPast], quote());
    expect(picked?.rule).toBe(firstPast);
    expect(isPastAlertProximity(picked!.proximity)).toBe(true);
  });

  it("a past pct_move rule loses to a near price rule; all-past pct picks the first (V1008)", () => {
    const pctPast = rule("pct_move_1m", { threshold_pct: 0.5, direction: "any" });
    const near = rule("price_above", { threshold: 101 });
    const pickedQuote = quote({ change1m: 0.6 });
    expect(closestAlertProximity([pctPast, near], pickedQuote)?.rule).toBe(near);
    const pctPast2 = rule("pct_move_day", { threshold_pct: 5, direction: "any" });
    expect(
      closestAlertProximity([pctPast, pctPast2], quote({ change1m: 0.6, change: 6 }))?.rule,
    ).toBe(pctPast);
  });

  it("an at-trigger rule (progress >= 1) is past next to a near rule, first when all past (V1008)", () => {
    const atTrigger = rule("price_above", { threshold: 100 });
    const near = rule("price_below", { threshold: 99.5 });
    expect(isPastAlertProximity(alertProximity(atTrigger, quote())!)).toBe(true);
    expect(closestAlertProximity([atTrigger, near], quote())?.rule).toBe(near);
    expect(closestAlertProximity([atTrigger], quote())?.rule).toBe(atTrigger);
  });

  it("returns null with no rules, no quote, or no computable rule", () => {
    expect(closestAlertProximity([], quote())).toBeNull();
    expect(closestAlertProximity(null, quote())).toBeNull();
    expect(closestAlertProximity([rule("price_above", { threshold: 110 })], null)).toBeNull();
    expect(closestAlertProximity([rule("mystery_kind", {})], quote())).toBeNull();
  });
});
