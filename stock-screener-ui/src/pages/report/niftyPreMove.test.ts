import { describe, expect, test } from "vitest";
import { scorePreMove, type PreMoveInput } from "./niftyPreMove";
import type { OiPoint } from "./niftyFlowRead";

function points(): OiPoint[] {
  const out: OiPoint[] = [];
  let ceOi = 100_000_000;
  let peOi = 100_000_000;
  let cePrem = 130;
  let pePrem = 95;
  for (let i = 0; i <= 36; i++) {
    const minute = 12 + Math.floor(i / 6);
    const sec = (i % 6) * 10;
    const t = `2026-10-26T13:${String(minute).padStart(2, "0")}:${String(sec).padStart(2, "0")}+05:30`;
    if (i < 24) {
      // 13:12–13:16 — put writing: put OI builds, put premium falls.
      peOi += 50_000;
      pePrem -= 0.15;
    } else {
      // 13:16–13:18 — call buying: call OI builds, call premium bid.
      ceOi += 50_000;
      cePrem += 1.5;
    }
    out.push({
      t,
      ce: ceOi,
      pe: peOi,
      spot: 22_613 + i * 0.5,
      cePrem,
      pePrem,
    });
  }
  return out;
}

function input(over: Partial<PreMoveInput> = {}): PreMoveInput {
  return {
    points: points(),
    rows: [
      { t: "13:13", net_gex: -30 },
      { t: "13:14", net_gex: -20 },
      { t: "13:15", net_gex: -10 },
      { t: "13:16", net_gex: 5 },
      { t: "13:17", net_gex: 12 },
      { t: "13:18", net_gex: 20 },
    ],
    pressure: { lastRatio: 1.6, last3Ratio: 1.9 },
    regime: { iv: 22.9, rv: 18.5 },
    ...over,
  };
}

/** CE-covering scenario: OI starts unwinding after minute 24; the call
 *  premium steps by `premStep` per minute (positive = bid, negative = falls). */
function scoreCallCover(premStep: number) {
  const pts = points().map((p, i) =>
    i < 24
      ? p
      : { ...p, ce: p.ce - (i - 23) * 100_000, cePrem: (p.cePrem ?? 0) + (i - 23) * premStep },
  );
  return scorePreMove({
    points: pts,
    rows: [],
    pressure: null,
    regime: { iv: 15, rv: 15 },
  });
}

describe("scorePreMove", () => {
  test("the 13:19 setup arms on the positioning sequence", () => {
    const s = scorePreMove(input());
    const keys = s.components.map((c) => c.key);
    expect(keys).toContain("put-writing");
    expect(keys).toContain("call-build");
    expect(keys).toContain("call-premium");
    expect(keys).toContain("gex");
    expect(keys).toContain("rvol");
    expect(keys).toContain("iv-rich");
    // positives 2+2+1+1+1 = 7; the iv-rich −2 badge is excluded → 7 → armed
    expect(s.score).toBe(7);
    expect(s.state).toBe("armed");
    expect(s.reasons).toContain("puts sold");
    expect(s.reasons).toContain("calls bought");
  });

  test("the IV-rich badge never changes the score or the state", () => {
    const rich = scorePreMove(input()); // IV/RV 22.9/18.5 = 1.24 > 1.2
    const cheap = scorePreMove(input({ regime: { iv: 17, rv: 18.5 } })); // 0.92
    expect(rich.components.some((c) => c.key === "iv-rich")).toBe(true);
    expect(cheap.components.some((c) => c.key === "iv-rich")).toBe(false);
    expect(cheap.score).toBe(rich.score);
    expect(cheap.state).toBe(rich.state);
  });

  test("positives 6 arms, positives 5 is only watch; the penalty never subtracts", () => {
    // put-writing(2) + call-build(2) + call-premium(1) + rvol(1) = 6, iv-rich present
    const six = scorePreMove(input({ rows: [], regime: { iv: 22.9, rv: 18.5 } }));
    expect(six.components.map((c) => c.key)).toContain("iv-rich");
    expect(six.score).toBe(6);
    expect(six.state).toBe("armed");

    // same minus volume → 5 positives, still carrying the −2 badge
    const five = scorePreMove(
      input({
        rows: [],
        pressure: { lastRatio: 0.8, last3Ratio: 0.8 },
        regime: { iv: 22.9, rv: 18.5 },
      }),
    );
    expect(five.components.map((c) => c.key)).toContain("iv-rich");
    expect(five.score).toBe(5);
    expect(five.state).toBe("watch");
  });

  test("a flat tape is quiet", () => {
    const flat = points().map((p) => ({
      ...p,
      ce: 100_000_000,
      pe: 100_000_000,
      cePrem: 130,
      pePrem: 95,
    }));
    const s = scorePreMove(input({ points: flat, rows: [], pressure: { lastRatio: 0.8, last3Ratio: 0.7 } }));
    expect(s.state).toBe("quiet");
    expect(s.score).toBe(0);
  });

  test("put writing plus volume alone is watch, not armed", () => {
    const s = scorePreMove(
      input({
        points: points().slice(0, 25),
        rows: [],
        pressure: { lastRatio: 1.9, last3Ratio: 1.9 },
        regime: null,
      }),
    );
    // put-writing (2) + rvol (1); the call phase has not started yet.
    expect(s.score).toBeGreaterThanOrEqual(3);
    expect(s.state).toBe("watch");
  });

  test("needs enough history to say anything", () => {
    expect(scorePreMove({ points: points().slice(0, 4) }).state).toBe("quiet");
  });
});

describe("scorePreMove — put unwind (bullish de-risking)", () => {
  test("adds 2 when PE OI falls while the put premium falls", () => {
    const pts = points().map((p, i) =>
      i < 24
        ? p
        : { ...p, pe: p.pe - (i - 23) * 100_000, pePrem: (p.pePrem ?? 0) - (i - 23) * 0.5 },
    );
    const s = scorePreMove({
      points: pts,
      rows: [],
      pressure: null,
      regime: { iv: 15, rv: 15 },
    });
    expect(s.components.some((c) => c.key === "put-unwind")).toBe(true);
    expect(s.reasons).toContain("puts unwound");
    expect(s.score).toBeGreaterThanOrEqual(2);
  });

  test("does not award put-unwind when the put premium rises", () => {
    const pts = points().map((p, i) =>
      i < 24
        ? p
        : { ...p, pe: p.pe - (i - 23) * 100_000, pePrem: (p.pePrem ?? 0) + (i - 23) * 0.5 },
    );
    const s = scorePreMove({
      points: pts,
      rows: [],
      pressure: null,
      regime: { iv: 15, rv: 15 },
    });
    expect(s.components.some((c) => c.key === "put-unwind")).toBe(false);
  });

  test("max is 11", () => {
    expect(scorePreMove(input()).max).toBe(11);
  });
});

describe("scorePreMove — call short-covering (2026-10-28 signature)", () => {
  test("arms when CE OI falls while the premium is bid", () => {
    const s = scoreCallCover(0.2);
    expect(s.components.some((c) => c.key === "call-cover")).toBe(true);
    expect(s.reasons).toContain("calls covered");
    expect(s.score).toBeGreaterThanOrEqual(4);
  });

  test("does not award covering when the premium also falls", () => {
    const s = scoreCallCover(-2.0);
    expect(s.components.some((c) => c.key === "call-cover")).toBe(false);
  });
});
