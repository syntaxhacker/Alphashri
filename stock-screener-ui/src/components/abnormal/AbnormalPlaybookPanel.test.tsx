// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { AbnormalPlaybookPanel } from "@/pages/abnormal/AbnormalPlaybookPanel";
import type { AbnormalPlaybook } from "@/api/abnormalRadar";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  setOption: vi.fn(),
}));

vi.mock("@/api/abnormalRadar", () => ({
  fetchAbnormalPlaybook: (...args: unknown[]) => mocks.fetch(...args),
}));

vi.mock("@/components/charts/EChartsHost", () => ({
  EChartsHost: (props: {
    option: () => unknown;
    label?: string;
    "data-testid"?: string;
  }) => {
    mocks.setOption(props.option());
    const el = document.createElement("div");
    el.setAttribute("data-testid", props["data-testid"] ?? "echarts-host");
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", props.label ?? "");
    return el;
  },
}));

const AS_OF = "2026-12-30T13:51:42.707+05:30";

/** CUPID 2026-12-30 lower-circuit shape from tests/api/fixtures/cupid_2026_12_30.json. */
function cupidPlaybook(): AbnormalPlaybook {
  const quote = {
    instrument_key: "NSE_EQ|INE509F01029",
    symbol: "CUPID",
    ltp: 273.0,
    prev_close: 379.3,
    vwap: 336.93,
    change_pct: -28.03,
    lower_circuit_limit: 273.0,
    upper_circuit_limit: 349.05,
    circuit_status: "lower",
    total_buy_quantity: 0.0,
    total_sell_quantity: 12582329.0,
    buy_levels: Array.from({ length: 5 }, () => ({ price: 0.0, quantity: 0, orders: 0 })),
    sell_levels: [
      { price: 273.0, quantity: 8543377, orders: 9657 },
      { price: 273.05, quantity: 1500000, orders: 412 },
      { price: 273.1, quantity: 1000000, orders: 288 },
      { price: 273.15, quantity: 800000, orders: 231 },
      { price: 273.2, quantity: 738952, orders: 205 },
    ],
    as_of: AS_OF,
    source: "upstox_v3_quotes",
    delayed: false,
  };
  const candleRows: Array<[string, number, number, number, number, number]> = [
    ["2026-12-30T09:15:00+05:30", 379.8, 381.85, 368.75, 371.65, 1109508],
    ["2026-12-30T09:58:00+05:30", 345.55, 345.75, 341.4, 341.4, 681523],
    ["2026-12-30T10:11:00+05:30", 322.4, 322.4, 322.4, 322.4, 344080],
    ["2026-12-30T10:33:00+05:30", 303.4, 303.4, 303.4, 303.4, 192672],
    ["2026-12-30T11:14:00+05:30", 292.0, 292.0, 292.0, 292.0, 704351],
    ["2026-12-30T12:00:00+05:30", 280.6, 280.6, 280.6, 280.6, 33965],
    ["2026-12-30T12:48:00+05:30", 280.6, 280.6, 273.0, 273.0, 40938],
    ["2026-12-30T12:49:00+05:30", 273.0, 273.0, 273.0, 273.0, 18522],
    ["2026-12-30T12:50:00+05:30", 273.0, 273.0, 273.0, 273.0, 12480],
  ];
  return {
    status: "ok",
    symbol: "CUPID",
    as_of: AS_OF,
    session_date: "2026-12-30",
    quote,
    timeline: [
      ...candleRows.map(([ts, open, high, low, close, volume]) => ({
        kind: "candle",
        ts,
        open,
        high,
        low,
        close,
        volume,
      })),
      {
        kind: "signal",
        ts: "2026-12-30T12:49:00+05:30",
        rule_id: "circuit_step_sequence",
        severity: "critical",
        title: "7 descending circuit-band price steps",
      },
    ],
    depth: {
      buy: quote.buy_levels,
      sell: quote.sell_levels,
      buy_share_ratio: 0,
      source: "upstox_v3_quotes",
      as_of: AS_OF,
      delayed: false,
    },
    derivatives: {
      futures: {
        symbol: "CUPID",
        ltp: 274.5,
        change_pct: -28.02,
        oi: 0,
        previous_oi: 0,
        volume: 7174800,
      },
      chain_rows: [
        {
          strike: 320.0,
          ce: { ltp: 12.65, oi: 2037600 },
          pe: { ltp: 88.7, oi: 1317600 },
        },
        {
          strike: 340.0,
          ce: { oi: 964800 },
          pe: { ltp: 95.4, oi: 1563600 },
        },
      ],
      chain_expiry: "2027-01-25",
      positioning: {
        verdict: "bearish",
        initiated_cr: -147.36,
        lean_pct: 100.0,
        biggest_move: { strike: 340.0, side: "PE" },
        expiry: "2027-01-25",
      },
      source: "upstox_v3_option_chain",
      as_of: AS_OF,
      delayed: false,
    },
    catalyst: [
      {
        headline: "CUPID sharp move draws exchange attention",
        published_at: "2026-12-30T13:30:00+05:30",
        source: "news_db",
        url: "https://example.com/cupid",
      },
    ],
    linked_names: [
      {
        symbol: "CUPID",
        linked_symbol: "PEER",
        relation: "sector_peer",
        detail: "Holding-company peer link",
      },
    ],
    levels: {
      spot: 273.0,
      high_52w: 475.0,
      low_52w: 67.42,
      levels: [
        { label: "SUPPORT", price: 273.0 },
        { label: "RESISTANCE", price: 349.05 },
      ],
      source: "stock_level_book",
      as_of: AS_OF,
      delayed: false,
    },
    assessment: {
      score: 100,
      severity: "critical",
      tags: ["circuit_lock", "queue_imbalance", "circuit_steps"],
      caveats: ["Circuit-band steps inferred from 1-minute price plateaus, not an exchange circuit feed."],
      candidates: [
        {
          rule_id: "circuit_step_sequence",
          evidence: {
            steps: [
              { price: 345.55, first_ts: "2026-12-30T09:58:00+05:30" },
              { price: 322.4, first_ts: "2026-12-30T10:11:00+05:30" },
              { price: 273.0, first_ts: "2026-12-30T12:49:00+05:30" },
            ],
          },
        },
      ],
    },
    unavailable_reasons: {
      benchmark: "benchmark_unavailable: Nifty 50 quote snapshot missing",
      news_archive: "news_archive_unavailable: articles older than 48h not queried",
    },
    source: "upstox_v3_quotes",
    delayed: false,
  } as AbnormalPlaybook;
}

function renderPanel(symbol = "CUPID", onClose = vi.fn()) {
  return render(() => <AbnormalPlaybookPanel symbol={symbol} onClose={onClose} />);
}

beforeEach(() => {
  mocks.fetch.mockReset();
  mocks.setOption.mockReset();
  mocks.fetch.mockResolvedValue(cupidPlaybook());
});

afterEach(() => {
  cleanup();
});

describe("AbnormalPlaybookPanel", () => {
  test("renders all CUPID-shaped sections, unavailable reasons, IST footer and chart annotations", async () => {
    const onClose = vi.fn();
    renderPanel("CUPID", onClose);

    expect(await screen.findByTestId("abnormal-playbook-panel")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("playbook-quote")).toBeInTheDocument());

    // Quote + assessment + descriptive-only footer
    expect(screen.getByTestId("playbook-quote")).toHaveTextContent("273.00");
    expect(screen.getByTestId("playbook-quote")).toHaveTextContent("-28.03%");
    expect(screen.getByTestId("playbook-header-row")).toHaveTextContent("CRITICAL");
    expect(screen.getByTestId("playbook-assessment")).toHaveTextContent("Score 100 · critical");
    expect(screen.getByTestId("playbook-assessment")).toHaveTextContent(
      "Circuit-band steps inferred from 1-minute price plateaus",
    );
    expect(screen.getByTestId("playbook-footer")).toHaveTextContent("upstox_v3_quotes");
    expect(screen.getByTestId("playbook-footer")).toHaveTextContent("Dec 30, 1:51 PM IST");
    expect(screen.getByTestId("playbook-footer")).toHaveTextContent("NOT DELAYED");
    expect(screen.queryByText(/BUY SIGNAL|SELL SIGNAL/)).not.toBeInTheDocument();

    // 1-min timeline: ECharts option with short IST labels, price + volume + circuit steps
    expect(screen.getByTestId("playbook-timeline-caption")).toHaveTextContent("How to read:");
    expect(screen.getByTestId("playbook-timeline-chart")).toBeInTheDocument();
    expect(screen.getByTestId("playbook-timeline-steps")).toHaveTextContent("Circuit steps (inferred)");
    const option = mocks.setOption.mock.calls[0]![0] as Record<string, any>;
    expect(option.xAxis.data[0]).toBe("Dec 30, 9:15 AM IST");
    expect(option.series[0].name).toBe("1m close (₹)");
    expect(option.series[1].name).toBe("1m volume");
    expect(option.series[0].markPoint.data.length).toBeGreaterThan(0);
    expect(option.series[0].markLine.data.length).toBeGreaterThan(0);

    // 5-level book ladder with resting sell queue caveat, no fabricated bid rows
    expect(screen.getByTestId("playbook-book-ladder")).toHaveTextContent(
      "Resting sell queue (not derivative shorts)",
    );
    expect(screen.getByTestId("book-ask-level-1")).toHaveTextContent("273.00");
    expect(screen.getByTestId("book-ask-level-5")).toHaveTextContent("273.20");
    expect(screen.getByTestId("book-no-bids")).toHaveTextContent("No resting bids in this snapshot");
    expect(screen.queryByTestId("book-bid-level-1")).not.toBeInTheDocument();

    // Derivatives (futures / chain / positioning), catalyst, linked names, levels
    expect(screen.getByTestId("derivatives-futures")).toHaveTextContent("274.50");
    expect(screen.getByTestId("derivatives-positioning")).toHaveTextContent("bearish");
    expect(screen.getByTestId("derivatives-chain")).toHaveTextContent("320.00");
    expect(screen.getByTestId("derivatives-chain")).toHaveTextContent("20.38 L");
    expect(screen.getByTestId("playbook-catalyst")).toHaveTextContent(
      "CUPID sharp move draws exchange attention",
    );
    expect(screen.getByTestId("linked-names-grid")).toHaveTextContent("PEER");
    expect(screen.getByTestId("levels-summary")).toHaveTextContent("52W HIGH ₹475.00");

    // Explicit unavailable reasons (never fake zeros)
    expect(screen.getByTestId("playbook-unavailable-reasons")).toHaveTextContent(
      "[benchmark] benchmark_unavailable: Nifty 50 quote snapshot missing",
    );
    expect(screen.getByTestId("playbook-unavailable-reasons")).toHaveTextContent(
      "[news_archive] news_archive_unavailable: articles older than 48h not queried",
    );

    screen.getByRole("button", { name: "Close playbook" }).click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("aborts the in-flight request and ignores stale results on symbol switch", async () => {
    let resolveFirst!: (value: AbnormalPlaybook) => void;
    let resolveSecond!: (value: AbnormalPlaybook) => void;
    const firstSignal = vi.fn();
    const secondSignal = vi.fn();
    mocks.fetch
      .mockImplementationOnce((symbol: string, signal?: AbortSignal) => {
        signal?.addEventListener("abort", firstSignal);
        return new Promise<AbnormalPlaybook>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockImplementationOnce((symbol: string, signal?: AbortSignal) => {
        signal?.addEventListener("abort", secondSignal);
        return new Promise<AbnormalPlaybook>((resolve) => {
          resolveSecond = resolve;
        });
      });

    const [symbol, setSymbol] = createSignal("CUPID");
    render(() => <AbnormalPlaybookPanel symbol={symbol()} onClose={vi.fn()} />);
    expect(mocks.fetch.mock.calls[0]![0]).toBe("CUPID");
    const firstAbortSignal = mocks.fetch.mock.calls[0]![1] as AbortSignal;

    setSymbol("RELIANCE");
    expect(firstAbortSignal.aborted).toBe(true);
    expect(firstSignal).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[1]![0]).toBe("RELIANCE");

    const stale = cupidPlaybook();
    stale.symbol = "CUPID";
    resolveFirst(stale);
    await Promise.resolve();
    expect(screen.queryByTestId("playbook-quote")).not.toBeInTheDocument();

    const fresh = cupidPlaybook();
    fresh.symbol = "RELIANCE";
    fresh.quote = { ...fresh.quote!, symbol: "RELIANCE" };
    resolveSecond(fresh);
    expect(await screen.findByTestId("playbook-quote")).toBeInTheDocument();
    expect(screen.getByTestId("playbook-header-row")).toHaveTextContent("RELIANCE");
    expect(secondSignal).not.toHaveBeenCalled();
  });

  test("aborts in-flight fetch on unmount", async () => {
    const abortListener = vi.fn();
    mocks.fetch.mockImplementationOnce((_symbol: string, signal?: AbortSignal) => {
      signal?.addEventListener("abort", abortListener);
      return new Promise<AbnormalPlaybook>(() => {});
    });
    const { unmount } = renderPanel("CUPID");
    const signal = mocks.fetch.mock.calls[0]![1] as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
    expect(abortListener).toHaveBeenCalledTimes(1);
  });

  test("shows a single loading state before the payload arrives", () => {
    mocks.fetch.mockImplementationOnce(() => new Promise<AbnormalPlaybook>(() => {}));
    renderPanel("CUPID");
    expect(screen.getByTestId("playbook-loading")).toHaveTextContent(
      "Loading abnormal playbook for CUPID",
    );
    expect(screen.queryByTestId("playbook-quote")).not.toBeInTheDocument();
  });

  test("shows an explicit error state on upstream failure", async () => {
    mocks.fetch.mockRejectedValueOnce(new Error("Abnormal radar upstream market data is unavailable."));
    renderPanel("CUPID");
    expect(await screen.findByTestId("playbook-error")).toHaveTextContent(
      "Abnormal radar upstream market data is unavailable.",
    );
    expect(screen.queryByTestId("playbook-quote")).not.toBeInTheDocument();
  });

  test("shows an honest empty state when status is not ok", async () => {
    const empty = { ...cupidPlaybook(), status: "empty", timeline: [], catalyst: [] };
    mocks.fetch.mockResolvedValueOnce(empty);
    renderPanel("CUPID");
    expect(await screen.findByTestId("playbook-empty")).toHaveTextContent(
      "No abnormal playbook available for CUPID (status: empty)",
    );
    expect(screen.queryByTestId("playbook-quote")).not.toBeInTheDocument();
  });
});
