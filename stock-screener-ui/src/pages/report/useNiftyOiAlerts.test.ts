// @vitest-environment happy-dom
import { describe, expect, test, vi, afterEach } from "vitest";
import { renderHook, cleanup } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { NiftyStrike, NiftyTapeRow } from "@/types/niftyReport";
import type { MarketAlert } from "@/components/notifications/MarketAlertCard";
import { detectOiBursts, burstToAlert } from "./niftyOiBursts";
import type { OiBurst, OiSignal } from "./niftyOiBursts";
import { useNiftyOiAlerts } from "./useNiftyOiAlerts";
import { hm } from "./reportTestFixtures";

vi.mock("./alertSound", () => ({
  playAlertSound: vi.fn(),
  flashAlertTitle: vi.fn(),
  unlockAlertAudio: vi.fn(),
  alertsMuted: vi.fn(() => false),
  setAlertsMuted: vi.fn(),
}));
import { flashAlertTitle, playAlertSound } from "./alertSound";

function tapeRow(t: string, callDoi: number, putDoi = 0): NiftyTapeRow {
  return {
    t,
    spot: 22_722,
    call_doi: callDoi,
    put_doi: putDoi,
    net: putDoi - callDoi,
    net_pct: 0,
    call_tick: 1_000,
    put_tick: 1_000,
    pcr_vol: 1,
    pcr_oi: 1,
    pcr_doi: 0,
    spot_flip: 0,
    max_pain: 22_700,
    flip: 22_650,
    walls: { call: 22_750, put: 22_700 },
  };
}

function tape(
  n: number,
  spikes: Array<{ i: number; inc: number; put?: boolean }> = [],
): NiftyTapeRow[] {
  const at = new Map<number, { inc: number; put: boolean }>();
  for (const s of spikes) at.set(s.i, { inc: s.inc, put: Boolean(s.put) });
  let cCum = 0;
  let pCum = 0;
  const rows: NiftyTapeRow[] = [tapeRow(hm(0), 0, 0)];
  for (let i = 1; i <= n; i++) {
    cCum += 1_000;
    pCum += 1_000;
    const s = at.get(i);
    if (s) {
      if (s.put) pCum += s.inc;
      else cCum += s.inc;
    }
    rows.push(tapeRow(hm(i), cCum, pCum));
  }
  return rows;
}

function detected(rows: NiftyTapeRow[]): OiBurst[] {
  return detectOiBursts(rows);
}

function side(ltp: number) {
  return { ltp, close: ltp, oi: 1_000, prevOi: 1_000, oiChange: 0, priceChange: 0, sentiment: "LB", volume: 1_000 };
}

const CHAIN: NiftyStrike[] = [
  { strike: 22_650, ce: side(70), pe: side(12) },
  { strike: 22_700, ce: side(22), pe: side(28) },
  { strike: 22_750, ce: side(8), pe: side(60) },
];
const SPOT = 22_722;

const HISTORY = detected(tape(12, [{ i: 5, inc: 50_000 }]));
const HISTORY_PLUS = detected(tape(13, [{ i: 5, inc: 50_000 }, { i: 13, inc: 60_000 }]));

const FRESH = HISTORY_PLUS.find((b) => !HISTORY.some((h) => h.id === b.id))!;

interface AlertHarness {
  bursts?: OiBurst[];
  ready?: boolean;
  enabled?: boolean;
  sessionKey?: string;
  seedTrail?: boolean;
  chain?: NiftyStrike[];
  spot?: number;
}

function useAlerts(harness: AlertHarness = {}) {
  const [bursts, setBursts] = createSignal<OiBurst[]>(harness.bursts ?? []);
  const [ready, setReady] = createSignal(harness.ready ?? true);
  const [enabled, setEnabled] = createSignal(harness.enabled ?? true);
  const [sessionKey, setSessionKey] = createSignal(harness.sessionKey ?? "live:nearest");
  const { result } = renderHook(() =>
    useNiftyOiAlerts(
      bursts,
      () => harness.chain ?? CHAIN,
      () => harness.spot ?? SPOT,
      ready,
      enabled,
      sessionKey,
      harness.seedTrail,
    ),
  );
  return { result, setters: { setBursts, setReady, setEnabled, setSessionKey } };
}

function renderEmptyAlerts() {
  return useAlerts({ bursts: [] });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
});

/** Storage key the hook persists its trail under for one session. */
const oiStorageKey = (sessionKey: string) => `nifty.oiTrail.${sessionKey}`;

/** Trade-plan metrics (ENTRY/SL/TGT/QTY) a directional burst must never carry. */
const hasPlanMetric = (a: MarketAlert) =>
  a.metrics?.some((m) => ["ENTRY", "SL", "TGT", "QTY"].includes(m.label)) ?? false;

describe("useNiftyOiAlerts", () => {
  test("opening mid-session never toasts history — but the trail is seeded", () => {
    const { result } = useAlerts({ bursts: HISTORY });
    expect(result.toasts()).toEqual([]);
    expect(result.trail()).toHaveLength(HISTORY.length);
  });

  test("seeding never resurrects a critical older than the banner TTL", () => {
    const old = HISTORY.find((b) => b.severity === "critical")!;
    const stale = { ...old, t: new Date(Date.now() - 30 * 60_000).toISOString() };
    const { result } = useAlerts({ bursts: [stale] });
    expect(result.trail()).toHaveLength(1);
    expect(result.banners()).toEqual([]);
  });

  test("seedTrail=false keeps a session empty (opt-out)", () => {
    const { result } = useAlerts({ bursts: HISTORY_PLUS, enabled: false, sessionKey: "eod:x", seedTrail: false });
    expect(result.trail()).toEqual([]);
  });

  test("stays unarmed until the session feed reports ready", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY, ready: false  });
    expect(result.toasts()).toEqual([]);

    setters.setBursts(HISTORY); setters.setReady(true);
    expect(result.toasts()).toEqual([]);

    setters.setBursts(HISTORY_PLUS); setters.setReady(true);
    expect(result.toasts()).toHaveLength(1);
  });

  test("arms on an empty ready payload — the session's first burst is NOT swallowed", () => {
    const { result, setters } = renderEmptyAlerts();
    expect(result.toasts()).toEqual([]);

    setters.setBursts(HISTORY);
    expect(result.toasts()).toHaveLength(1);
  });

  test("a new burst minute fires once and is informational — no BUY plan", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    expect(result.toasts()).toEqual([]);

    setters.setBursts(HISTORY_PLUS);

    expect(result.toasts()).toHaveLength(1);
    const a = result.trail()[0];
    expect(a.severity).toBe("critical");
    expect(a.title).toBe("Call OI burst +61.0K in 1 min");
    expect(a.title).not.toContain("BUY");
    expect(hasPlanMetric(a)).toBe(false);
    expect(a.actionable).toBe(false);
    expect(a.detail).toContain("no trade");
    expect(a.detail).toContain("× a normal minute");

    setters.setBursts(HISTORY_PLUS);
    expect(result.toasts()).toHaveLength(1);
  });

  test("put-side burst is informational, not a CE plan", () => {
    const putHistory = detected(tape(12, [{ i: 5, inc: 50_000, put: true }]));
    const { result, setters } = useAlerts({  bursts: putHistory  });
    const putNext = detected(
      tape(13, [{ i: 5, inc: 50_000, put: true }, { i: 13, inc: 90_000, put: true }]),
    );
    setters.setBursts(putNext);
    const a = result.trail()[0];
    expect(a.title).toBe("Put OI burst +91.0K in 1 min");
    expect(a.title).not.toContain("BUY");
    expect(hasPlanMetric(a)).toBe(false);
    expect(a.actionable).toBe(false);
  });

  test("disabled (EOD) never toasts", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY, enabled: false  });
    setters.setBursts(HISTORY_PLUS); setters.setEnabled(false);
    expect(result.toasts()).toEqual([]);
  });

  test("switching session resets the trail and re-primes", () => {
    const { result, setters } = useAlerts({ bursts: HISTORY_PLUS, sessionKey: "live:nearest" });
    expect(result.trail()).toHaveLength(HISTORY_PLUS.length);

    setters.setSessionKey("live:2026-10-20");
    expect(result.trail()).toHaveLength(HISTORY_PLUS.length);
    expect(result.toasts()).toEqual([]);
  });

  test("dismissToast removes only that toast; clearTrail empties the trail", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    setters.setBursts(HISTORY_PLUS);
    expect(result.toasts()).toHaveLength(1);
    const id = result.toasts()[0].id;

    result.dismissToast(id);
    expect(result.toasts()).toEqual([]);
    expect(result.trail().length).toBeGreaterThan(HISTORY.length);

    result.clearTrail();
    expect(result.trail()).toEqual([]);
  });

  test("toasts auto-expire after the TTL, the trail persists", () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: trail assertions must stay on one IST session date.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    const nonCrit = HISTORY_PLUS.map((b) =>
      b.id === FRESH.id ? { ...b, severity: "watch" as const } : b,
    );
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    setters.setBursts(nonCrit);
    expect(result.toasts()).toHaveLength(1);

    {
      vi.advanceTimersByTime(46_000);
    }
    expect(result.toasts()).toEqual([]);
    expect(result.trail().length).toBeGreaterThan(0);
  });

  test("a missing chain still alerts, just without the plan", () => {
    const { result, setters } = useAlerts({ bursts: HISTORY, chain: [], spot: 0 });
    setters.setBursts(HISTORY_PLUS);
    expect(result.toasts()).toHaveLength(1);
    expect(result.trail()[0].title).toContain("Call OI burst");
    expect(result.trail()[0].metrics?.some((m) => m.label === "ENTRY")).toBe(false);
  });

  test("a critical directional burst gets no critical chirp, flash or banner", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    vi.mocked(playAlertSound).mockClear();
    vi.mocked(flashAlertTitle).mockClear();
    setters.setBursts([
      ...HISTORY,
      {
        ...FRESH,
        id: "2026-10-23T12:45:00+05:30-call",
        t: "2026-10-23T12:45:00+05:30",
        severity: "critical",
        actionable: true,
      },
    ]);
    expect(playAlertSound).not.toHaveBeenCalledWith("critical");
    expect(flashAlertTitle).not.toHaveBeenCalled();
    expect(result.banners()).toEqual([]);
    expect(result.trail()[0].actionable).toBe(false);
  });

  test("a watch burst uses the soft cue, never the critical chirp", () => {
    const { result, setters } = useAlerts({ bursts: HISTORY });
    void result;
    vi.mocked(playAlertSound).mockClear();
    vi.mocked(flashAlertTitle).mockClear();
    setters.setBursts([
      ...HISTORY,
      {
        ...FRESH,
        id: "2026-10-23T12:46:00+05:30-call",
        t: "2026-10-23T12:46:00+05:30",
        severity: "watch",
      },
    ]);
    expect(playAlertSound).toHaveBeenCalledWith("watch");
    expect(flashAlertTitle).not.toHaveBeenCalled();
  });

  test("the same setup inside ten minutes is announced once", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    const first: OiBurst = {
      ...FRESH, id: "cool-1", t: "2026-10-23T09:40:00+05:30",
      severity: "critical", strike: 22_700, side: "call", flow: "writers",
    };
    setters.setBursts([...HISTORY, first]);
    const trail = result.trail().length;
    const repeat: OiBurst = { ...first, id: "cool-2", t: "2026-10-23T09:42:00+05:30" };
    setters.setBursts([...HISTORY, first, repeat]);
    expect(result.trail().length).toBe(trail);
  });

  test("a wall test and a same-strike rejection are two events, not a repeat", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    const tested: OiBurst = {
      id: "wall-test-1154",
      type: "wall_test",
      side: "call",
      t: "2026-11-03T11:54:00+05:30",
      strike: 23_700,
      spot: 23_690,
      delta: 0,
      baseline: 0,
      score: 0,
      severity: "watch",
      cumDoi: 0,
      tickVol: 0,
    };
    const rejected: OiBurst = {
      ...tested,
      id: "wall-reject-1200",
      type: "rejection",
      t: "2026-11-03T12:00:00+05:30",
      target: 23_650,
      spot: 23_647.7,
    };
    const retest: OiBurst = {
      ...tested,
      id: "wall-test-1202",
      t: "2026-11-03T12:02:00+05:30",
    };
    setters.setBursts([...HISTORY, tested, rejected, retest]);
    const titles = result.trail().map((a) => a.title);
    expect(titles[0]).toContain("✕ CW 23,700 → 23,650");
    expect(titles.filter((t) => t.includes("TESTED"))).toHaveLength(1);
    expect(titles.filter((t) => t.includes("REJECTED") || t.includes("✕"))).toHaveLength(1);
  });

  test("pushToast raises a toast manually and never stacks duplicates", () => {
    const { result } = useAlerts({ bursts: HISTORY });
    const alert = burstToAlert(HISTORY[0]);
    result.pushToast(alert);
    expect(result.toasts()).toHaveLength(1);
    result.pushToast(alert);
    expect(result.toasts()).toHaveLength(1);
  });

  test("a burst's pre-computed backend signal is ignored — no plan is shown", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY  });

    // Even a supplied signal consistent with the flow read must not surface:
    // directional bursts are informational only in the UI now.
    const supplied: OiSignal = {
      leg: "PE",
      strike: 22_700,
      entry: 999.99,
      sl: 750,
      target: 1_500,
      qty: 375,
      lots: 5,
      basis: "backend plan — supplied verbatim",
    };
    setters.setBursts([...HISTORY, { ...FRESH, signal: supplied }]);

    const a = result.trail()[0];
    expect(a.metrics?.find((m) => m.label === "ENTRY")).toBeUndefined();
    expect(hasPlanMetric(a)).toBe(false);
    expect(a.title).toBe("Call OI burst +61.0K in 1 min");
    expect(a.title).not.toContain("BUY");
    expect(a.detail).not.toContain("buy PE");
    expect(a.detail).not.toContain("999");
    expect(a.actionable).toBe(false);
  });

  test("a backend plan that contradicts the flow verdict is dropped, flow wording kept", () => {
    // 2026-10-23 11:19 live alert: call unwind −2.55M, premChg −4.45,
    // flow=liquidation, bearish=true (longs sold out → PE) while the legacy
    // backend plan said CE. The banner read "LONGS LIQUIDATING → BUY CE".
    // Directional bursts carry no plan now, so neither the backend's CE nor
    // a re-derived PE is shown — only the factual flow wording remains.
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    const contradictory: OiBurst = {
      ...FRESH,
      id: "2026-10-23T11:19:48+05:30-call",
      side: "call",
      delta: -2_551_640,
      flow: "liquidation",
      bearish: true,
      premChg: -4.45,
      type: "burst",
      signal: {
        leg: "CE",
        strike: 22_450,
        entry: 176.45,
        sl: 132.34,
        target: 264.67,
        qty: 65,
        lots: 1,
        basis: "backend legacy plan (OI-only)",
      },
    };
    setters.setBursts([...HISTORY, contradictory]);

    const a = result.trail()[0];
    expect(a.title).toBe("Call OI burst -2.55M in 1 min");
    expect(a.title).not.toContain("BUY CE");
    expect(a.title).not.toContain("BUY PE");
    expect(hasPlanMetric(a)).toBe(false);
    expect(a.actionable).toBe(false);
    expect(a.detail).toContain("longs exiting");
    expect(a.detail).not.toContain("backend legacy plan");
  });

  test("critical directional burst with flow and a backend signal is informational only", () => {
    vi.mocked(playAlertSound).mockClear();
    vi.mocked(flashAlertTitle).mockClear();
    const { result, setters } = renderEmptyAlerts();
    const supplied: OiSignal = {
      leg: "CE",
      strike: 22_700,
      entry: 185,
      sl: 138.75,
      target: 277.5,
      qty: 65,
      lots: 1,
      basis: "backend plan — must not be shown",
    };
    setters.setBursts([
      {
        ...FRESH,
        id: "info-critical-1",
        side: "call",
        flow: "writers",
        delta: 1_480_000,
        score: 14.8,
        severity: "critical",
        strike: 22_700,
        signal: supplied,
      },
    ]);

    expect(result.trail()).toHaveLength(1);
    const a = result.trail()[0];
    expect(a.severity).toBe("critical");
    expect(a.actionable).toBe(false);
    expect(a.title).not.toContain("BUY");
    expect(a.title).not.toContain("SELL");
    expect(a.title).toContain("Call OI burst");
    expect(hasPlanMetric(a)).toBe(false);
    expect(a.metrics?.find((m) => m.label === "ΔOI")?.value).toBe("+1.48M");
    expect(a.detail).toContain("writers adding");
    expect(a.detail).toContain("22,700");
    expect(a.detail).toContain("14.8× a normal minute");
    expect(a.detail).not.toContain("backend plan");
    expect(result.banners()).toEqual([]);
    expect(playAlertSound).not.toHaveBeenCalledWith("critical");
    expect(flashAlertTitle).not.toHaveBeenCalled();
  });
});

describe("useNiftyOiAlerts critical prominence", () => {
  // Directional bursts are informational now and never banner, so these
  // banner-machinery tests drive the remaining through-hook critical path:
  // a `data_stale` system burst (non-trade type, mapped directly).
  function crit(id: string, t: string): OiBurst {
    const n = Number(id.replace(/\D/g, "")) || 0;
    return {
      ...FRESH,
      id,
      t,
      type: "data_stale",
      severity: "critical" as const,
      strike: 22_500 + n * 50,
    };
  }

  test("critical toasts survive the normal 45s timer and last 90s", () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: trail assertions must stay on one IST session date.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    setters.setBursts(HISTORY_PLUS);
    expect(result.toasts()).toHaveLength(1);
    expect(result.toasts()[0].severity).toBe("critical");

    {
      vi.advanceTimersByTime(46_000);
    }
    expect(result.toasts()).toHaveLength(1);

    {
      vi.advanceTimersByTime(45_000);
    }
    expect(result.toasts()).toEqual([]);
    expect(result.trail().length).toBeGreaterThan(0);
  });

  test("directional bursts never banner; a critical system burst still does", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    // Seeded directional criticals are informational: no banner.
    expect(result.banners()).toHaveLength(0);

    const watch = HISTORY_PLUS.map((b) =>
      b.id === FRESH.id ? { ...b, severity: "watch" as const } : b,
    );
    setters.setBursts(watch);
    expect(result.toasts()).toHaveLength(1);
    expect(result.banners()).toHaveLength(0);

    setters.setBursts([...watch, crit("crit-2", "09:31")]);
    expect(result.banners()).toHaveLength(1);
    expect(result.banners()[0].id).toBe("crit-2");
    expect(result.banners().every((b) => b.severity === "critical")).toBe(true);
  });

  test("banners cap at two, newest first", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    const three = [
      ...HISTORY,
      crit("crit-1", "09:30"),
      crit("crit-2", "09:31"),
      crit("crit-3", "09:32"),
    ];
    setters.setBursts(three);
    expect(result.banners()).toHaveLength(2);
    expect(result.banners().map((b) => b.id)).toEqual([
      "crit-3",
      "crit-2",
    ]);
  });

  test("banners auto-dismiss after five minutes with fake timers", () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: trail assertions must stay on one IST session date.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    const { result, setters } = useAlerts({  bursts: HISTORY  });
    setters.setBursts([...HISTORY, crit("crit-1", "09:30"), crit("crit-2", "09:31")]);
    expect(result.banners()).toHaveLength(2);

    {
      vi.advanceTimersByTime(5 * 60_000 + 1_000);
    }
    expect(result.banners()).toEqual([]);
    expect(result.trail().length).toBeGreaterThan(0);
  });

  test("dismissBanner removes only that banner", () => {
    const { result, setters } = useAlerts({  bursts: HISTORY  });
setters.setBursts([...HISTORY, crit("crit-1", "09:30"), crit("crit-2", "09:31")]);
    expect(result.banners().map((b) => b.id)).toEqual([
      "crit-2",
      "crit-1",
    ]);

    result.dismissBanner("crit-2");
    expect(result.banners().map((b) => b.id)).toEqual(["crit-1"]);
  });

  test("clearTrail and session switch clear banners too", () => {
    const { result, setters } = useAlerts({ bursts: HISTORY_PLUS, sessionKey: "live:nearest" });
    // Seeded directional criticals never banner; raise one via a critical push.
    expect(result.banners()).toHaveLength(0);
    result.pushToast(burstToAlert(crit("crit-x", "09:40")));
    expect(result.banners()).toHaveLength(1);

    result.clearTrail();
    expect(result.banners()).toEqual([]);

    setters.setSessionKey("live:other");
    // Re-seeding the (informational) directional bursts raises no banner.
    expect(result.banners()).toEqual([]);
    expect(result.trail()).toHaveLength(HISTORY_PLUS.length);
  });

  test("pushToast of a critical also raises a banner; non-critical does not", () => {
    const { result } = useAlerts({ bursts: HISTORY });
    const seeded = result.banners().map((b) => b.id);
    const watchAlert = { ...burstToAlert(HISTORY[0]), severity: "watch" as const };
    result.pushToast(watchAlert);
    expect(result.banners().map((b) => b.id)).toEqual(seeded);

    const critAlert = burstToAlert(crit("crit-x", "09:40"));
    result.pushToast(critAlert);
    expect(result.banners()[0].id).toBe("crit-x");
    expect(result.banners()).toHaveLength(1);
  });
});

describe("useNiftyOiAlerts flow-aware direction", () => {
  function flowBurst(overrides: Partial<OiBurst> = {}): OiBurst {
    return {
      id: "flow-1",
      side: "put",
      t: "15:04",
      delta: -1_480_000,
      baseline: 100_000,
      score: 14.8,
      severity: "critical",
      cumDoi: 0,
      spot: 22_701,
      tickVol: 5_000,
      ...overrides,
    };
  }

  test("put unwind + covering stays informational with the flow wording", () => {
    const { result, setters } = renderEmptyAlerts();
setters.setBursts([
      flowBurst({ flow: "covering", bearish: false, trend: "up", trend5m: "up" }),
    ]);
    expect(result.toasts()).toHaveLength(1);
    const a = result.trail()[0];
    expect(a.title).toBe("Put OI burst -1.48M in 1 min");
    expect(a.title).not.toContain("BUY");
    expect(hasPlanMetric(a)).toBe(false);
    expect(a.actionable).toBe(false);
    expect(a.detail).toContain("shorts covering");
    expect(result.banners()).toHaveLength(0);
  });

  test("trend5m covering burst carries no plan either when the session trend lags", () => {
    const { result, setters } = renderEmptyAlerts();
setters.setBursts([
      flowBurst({
        id: "flow-2",
        flow: "covering",
        bearish: false,
        trend: "down",
        trend5m: "up",
      }),
    ]);
    const a = result.trail()[0];
    expect(a.title).toBe("Put OI burst -1.48M in 1 min");
    expect(a.title).not.toContain("BUY");
    expect(hasPlanMetric(a)).toBe(false);
    expect(a.detail).toContain("shorts covering");
  });

  test("liquidation + downtrend stays informational with the flow wording", () => {
    const { result, setters } = renderEmptyAlerts();
setters.setBursts([
      flowBurst({
        id: "flow-3",
        flow: "liquidation",
        bearish: true,
        trend: "down",
        trend5m: "down",
      }),
    ]);
    const a = result.trail()[0];
    expect(a.title).toBe("Put OI burst -1.48M in 1 min");
    expect(a.title).not.toContain("BUY");
    expect(hasPlanMetric(a)).toBe(false);
    expect(a.actionable).toBe(false);
    expect(a.detail).toContain("longs exiting");
  });
});

describe("useNiftyOiAlerts reactive dependencies", () => {
  test("spot and chain churn do not re-run the burst derivation", async () => {
    vi.useFakeTimers();
    const [bursts, setBursts] = createSignal<OiBurst[]>(HISTORY);
    const [chain, setChain] = createSignal<NiftyStrike[]>(CHAIN);
    const [spot, setSpot] = createSignal<number>(SPOT);
    const [ready] = createSignal(true);
    const [enabled] = createSignal(true);
    const [sessionKey] = createSignal("live:deps");

    let burstsReads = 0;
    const countedBursts = () => {
      burstsReads += 1;
      return bursts();
    };

    renderHook(() =>
      useNiftyOiAlerts(countedBursts, chain, spot, ready, enabled, sessionKey),
    );
    await vi.advanceTimersByTimeAsync(0);
    const primedReads = burstsReads;

    setSpot(SPOT + 5);
    setChain([...CHAIN]);
    await vi.advanceTimersByTimeAsync(0);
    expect(burstsReads).toBe(primedReads);

    setBursts(HISTORY_PLUS);
    await vi.advanceTimersByTimeAsync(0);
    expect(burstsReads).toBeGreaterThan(primedReads);
  });
});

describe("useNiftyOiAlerts withheld plans", () => {
  /** The harness chain + spot WOULD price a plan — a derived BUY is observable. */
  const withheld = (over: Partial<OiBurst> = {}): OiBurst => ({
    ...FRESH,
    id: "withheld-1",
    side: "call",
    delta: -1_480_000,
    severity: "critical",
    ...over,
  });
  const planMetric = (a: MarketAlert) =>
    a.metrics?.some((m) => ["ENTRY", "SL", "TGT", "QTY"].includes(m.label)) ?? false;

  test("flow: 'unconfirmed' shows no derived plan even with a priceable chain", () => {
    const { result, setters } = renderEmptyAlerts();
    setters.setBursts([withheld({ flow: "unconfirmed" })]);

    expect(result.trail()).toHaveLength(1);
    const a = result.trail()[0];
    expect(a.title).toContain("OI SHIFT · unconfirmed");
    expect(a.title).not.toContain("BUY");
    expect(planMetric(a)).toBe(false);
    expect(a.actionable).toBe(false);
  });

  test("plan_suppressed drops a backend plan instead of re-deriving one", () => {
    const { result, setters } = renderEmptyAlerts();
    const supplied: OiSignal = {
      leg: "CE", strike: 22_700, entry: 185, sl: 138.75, target: 277.5,
      qty: 65, lots: 1, basis: "backend plan — must be withheld",
    };
    setters.setBursts([withheld({ plan_suppressed: true, signal: supplied })]);

    const a = result.trail()[0];
    expect(a.title).toContain("OI SHIFT · unconfirmed");
    expect(a.title).not.toContain("BUY CE");
    expect(planMetric(a)).toBe(false);
    expect(a.detail).not.toContain("backend plan");
    expect(a.actionable).toBe(false);
    expect(result.banners()).toHaveLength(0);
  });

  test("an unlabelled legacy burst carries no plan either now", () => {
    const { result, setters } = renderEmptyAlerts();
    setters.setBursts([withheld()]);

    const a = result.trail()[0];
    expect(a.title).toBe("Call OI burst -1.48M in 1 min");
    expect(a.title).not.toContain("BUY");
    expect(a.title).not.toContain("unconfirmed");
    expect(a.metrics?.find((m) => m.label === "ENTRY")).toBeUndefined();
    expect(hasPlanMetric(a)).toBe(false);
    expect(a.actionable).toBe(false);
  });

  test("withheld criticals never chirp or flash the tab title", () => {
    vi.mocked(playAlertSound).mockClear();
    vi.mocked(flashAlertTitle).mockClear();
    const { result, setters } = renderEmptyAlerts();
    setters.setBursts([withheld({ flow: "unconfirmed", severity: "critical" })]);

    expect(playAlertSound).not.toHaveBeenCalledWith("critical");
    expect(flashAlertTitle).not.toHaveBeenCalled();
    expect(result.banners()).toHaveLength(0);
  });
});

/**
 * 2026-11-27 — wall relocations (`from`/`to`, no delta) and coils (`delta: 0`)
 * are heads-ups, not directional bursts. The hook must not derive a plan or
 * smuggle an "OI SHIFT · unconfirmed" label onto either row.
 */
describe("useNiftyOiAlerts non-trade wall and coil rows", () => {
  type WallRow = OiBurst & { from?: number; to?: number; flip?: boolean };
  const supplied: OiSignal = {
    leg: "CE", strike: 26_000, entry: 185, sl: 138.75, target: 277.5,
    qty: 65, lots: 1, basis: "backend plan — must not be shown",
  };
  const hasPlan = (a: MarketAlert) =>
    a.metrics?.some((m) => ["ENTRY", "SL", "TGT", "QTY"].includes(m.label)) ?? false;

  test("a relocated wall announces from → to with no plan or fake ΔOI", () => {
    const { result, setters } = renderEmptyAlerts();
    const row: WallRow = {
      ...FRESH,
      id: "wall-move-hook",
      type: "wall",
      side: "call",
      from: 25_800,
      to: 26_000,
      strike: 26_000,
      delta: 0,
      baseline: 0,
      cumDoi: 1_234_000,
      tickVol: 10_000,
      severity: "watch",
      flow: "unconfirmed",
      signal: supplied,
    };
    setters.setBursts([row]);
    expect(result.trail()).toHaveLength(1);
    const a = result.trail()[0];
    expect(a.title).toContain("CALL WALL 25,800 → 26,000");
    expect(a.title).not.toContain("OI SHIFT");
    expect(hasPlan(a)).toBe(false);
    expect(a.detail).not.toContain("backend plan");
    expect(a.metrics?.find((m) => m.label === "ΔOI")).toBeUndefined();
  });

  test("a coil with a priceable chain stays a heads-up, not a zero-delta burst", () => {
    const { result, setters } = renderEmptyAlerts();
    setters.setBursts([{
      ...FRESH,
      id: "coil-hook",
      type: "coil",
      side: "call",
      delta: 0,
      cumDoi: 900_000,
      tickVol: 0,
      wall: 25_800,
      range_pct: 0.12,
      dist_pct: 0.03,
      severity: "watch",
      flow: "unconfirmed",
      signal: supplied,
    }]);
    expect(result.trail()).toHaveLength(1);
    const a = result.trail()[0];
    expect(a.title).toContain("COILING @ 25,800");
    expect(a.title).not.toContain("OI SHIFT");
    expect(hasPlan(a)).toBe(false);
    for (const label of ["ΔOI", "CUM", "TICK"]) {
      expect(a.metrics?.find((m) => m.label === label)).toBeUndefined();
    }
  });

  test("a genuine unconfirmed directional burst keeps its real ΔOI and no plan", () => {
    const { result, setters } = renderEmptyAlerts();
    setters.setBursts([{
      ...FRESH,
      id: "flow-unconfirmed-real",
      flow: "unconfirmed",
      delta: -1_480_000,
      signal: supplied,
    }]);
    const a = result.trail()[0];
    expect(a.title).toBe("OI SHIFT · unconfirmed");
    expect(a.metrics?.find((m) => m.label === "ΔOI")?.value).toBe("-1.48M");
    expect(hasPlan(a)).toBe(false);
    expect(a.actionable).toBe(false);
  });
});

describe("useNiftyOiAlerts trail persistence", () => {
  test("trail persists across remount with the same sessionKey", () => {
    const first = useAlerts({ bursts: HISTORY, sessionKey: "live:persist-remount" });
    const ids = first.result.trail().map((a) => a.id);
    expect(ids.length).toBeGreaterThan(0);
    cleanup();

    const second = useAlerts({ bursts: [], sessionKey: "live:persist-remount" });
    expect(second.result.trail().map((a) => a.id)).toEqual(ids);
    // Toasts/banners are ephemeral: only the trail is restored.
    expect(second.result.toasts()).toEqual([]);
    expect(second.result.banners()).toEqual([]);
  });

  test("corrupt stored trail JSON is ignored and seeding still works", () => {
    window.localStorage.setItem(oiStorageKey("live:corrupt"), "{not-json");
    const { result } = useAlerts({ bursts: HISTORY, sessionKey: "live:corrupt" });
    expect(result.trail()).toHaveLength(HISTORY.length);
    cleanup();

    // Valid JSON that is not an array is ignored too.
    window.localStorage.setItem(oiStorageKey("live:corrupt-arr"), JSON.stringify({ nope: true }));
    const second = useAlerts({ bursts: [], sessionKey: "live:corrupt-arr" });
    expect(second.result.trail()).toEqual([]);
  });

  test("clearTrail removes the persisted trail", () => {
    const key = oiStorageKey("live:persist-clear");
    const { result } = useAlerts({ bursts: HISTORY, sessionKey: "live:persist-clear" });
    expect(result.trail().length).toBeGreaterThan(0);
    expect(window.localStorage.getItem(key)).not.toBeNull();

    result.clearTrail();
    expect(result.trail()).toEqual([]);
    expect(window.localStorage.getItem(key)).toBeNull();
    cleanup();

    const remounted = useAlerts({ bursts: [], sessionKey: "live:persist-clear" });
    expect(remounted.result.trail()).toEqual([]);
  });

  test("different sessionKeys restore their own trails", () => {
    const a = useAlerts({ bursts: HISTORY, sessionKey: "live:persist-a" });
    const aIds = a.result.trail().map((x) => x.id);
    expect(aIds.length).toBeGreaterThan(0);
    cleanup();

    const b = useAlerts({ bursts: [], sessionKey: "live:persist-b" });
    expect(b.result.trail()).toEqual([]);
    cleanup();

    const a2 = useAlerts({ bursts: [], sessionKey: "live:persist-a" });
    expect(a2.result.trail().map((x) => x.id)).toEqual(aIds);
  });
});

describe("useNiftyOiAlerts dated session keys", () => {
  test("a dated live sessionKey restores only that IST date's stored rows and seeds only that date's bursts", () => {
    const datedKey = "NIFTY:live:2026-11-18:nearest";
    window.localStorage.setItem(
      oiStorageKey(datedKey),
      JSON.stringify([
        { id: "stored-prev", ts: Date.parse("2026-11-17T10:00:00+05:30"), title: "prev day", severity: "watch" },
        { id: "stored-today", ts: Date.parse("2026-11-18T10:00:00+05:30"), title: "today", severity: "watch" },
      ]),
    );
    const prevBurst: OiBurst = {
      ...FRESH,
      id: "seed-prev",
      t: "2026-11-17T09:40:00+05:30",
      strike: 22_600,
    };
    const todayBurst: OiBurst = {
      ...FRESH,
      id: "seed-today",
      t: "2026-11-18T09:50:00+05:30",
      strike: 22_700,
    };

    const { result } = useAlerts({ bursts: [prevBurst, todayBurst], sessionKey: datedKey });

    const ids = result.trail().map((a) => a.id);
    expect(ids).toContain("stored-today");
    expect(ids).toContain("seed-today");
    expect(ids).not.toContain("stored-prev");
    expect(ids).not.toContain("seed-prev");
  });
});
