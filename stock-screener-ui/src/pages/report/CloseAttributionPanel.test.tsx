// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@solidjs/testing-library";
import { For, createSignal } from "solid-js";
import { CloseAttributionPanel } from "./CloseAttributionPanel";
import {
  fetchCloseAttribution,
  type CloseAttributionIndex,
  type CloseAttributionResponse,
} from "@/api/closeAttribution";
import {
  SymbolDockContext,
  type SymbolDockApi,
} from "@/components/common/symbolDockContext";

vi.mock("@/api/closeAttribution", () => ({
  fetchCloseAttribution: vi.fn(),
}));

vi.mock("@/components/common/TanStackTable", () => ({
  TanStackTable: (props: any) => (
    <table data-testid={props.dataTestId}>
      <thead>
        <tr>
          {props.columns.map((col: any) => (
            <th>{typeof col.header === "string" ? col.header : null}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        <For each={props.data}>
          {(row: any, i) => (
            <tr>
              {props.columns.map((col: any) => (
                <td>{col.cell ? col.cell({ row: { original: row, index: i() }, column: col }) : null}</td>
              ))}
            </tr>
          )}
        </For>
      </tbody>
    </table>
  ),
}));

const mockFetch = vi.mocked(fetchCloseAttribution);

const createMockResponse = (
  overrides: Partial<CloseAttributionResponse> = {},
): CloseAttributionResponse => ({
  index: "NIFTY",
  date: "2026-12-18",
  window: "cas",
  window_label: "CAS",
  from_time: "15:29",
  to_time: "15:39",
  as_of: "2026-12-18T15:39:05+05:30",
  status: "available",
  message: null,
  stale: false,
  source: "NSE close snapshot",
  weights_source: "NIFTY50_WEIGHTS (Tickertape 2026-10-15)",
  weights_available: true,
  index_ref: 24100,
  index_close: 24150.5,
  index_points: 50.5,
  index_change_pct: 0.21,
  attributed_points: 48.2,
  residual_points: 2.3,
  weight_coverage_pct: 100,
  coverage: { requested: 50, with_data: 50, missing: [] },
  rows: [
    {
      symbol: "HDFCBANK",
      ref_price: 1750,
      close_price: 1765,
      change_pct: 0.86,
      weight_pct: 8.5,
      contribution_points: 14.2,
    },
    {
      symbol: "TCS",
      ref_price: 3450,
      close_price: 3363,
      change_pct: -2.52,
      weight_pct: 4.1,
      contribution_points: -9.6,
    },
    {
      symbol: "INFY",
      ref_price: 1450,
      close_price: 1425,
      change_pct: -1.73,
      weight_pct: 3.2,
      contribution_points: -6.3,
    },
    {
      symbol: "RELIANCE",
      ref_price: 2900,
      close_price: 2932,
      change_pct: 1.1,
      weight_pct: 9.4,
      contribution_points: 5.4,
    },
    {
      symbol: "ICICIBANK",
      ref_price: 1200,
      close_price: 1210.8,
      change_pct: 0.9,
      weight_pct: 7.2,
      contribution_points: 3.1,
    },
    {
      symbol: "HCLTECH",
      ref_price: 1250,
      close_price: 1234,
      change_pct: -1.28,
      weight_pct: 2.1,
      contribution_points: -1.2,
    },
  ],
  ...overrides,
});

const dockApi = (open: (symbol: string) => void): SymbolDockApi => ({
  open,
  preview: vi.fn(),
  endPreview: vi.fn(),
  close: vi.fn(),
  pinned: false,
  setOutlet: vi.fn(),
});

const strip = () => screen.getByTestId("close-attribution-strip");

describe("CloseAttributionPanel", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("shows loading then the loaded strip with window, index points and top drags/offsets", async () => {
    let resolveFetch!: (value: CloseAttributionResponse) => void;
    const pending = new Promise<CloseAttributionResponse>((resolve) => {
      resolveFetch = resolve;
    });
    mockFetch.mockReturnValue(pending);

    render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-18" />);

    expect(strip()).toHaveAttribute("data-state", "loading");
    expect(strip()).toHaveTextContent("loading…");

    resolveFetch(createMockResponse());

    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));
    expect(strip()).toHaveAttribute("data-report-spacing", "8");
    expect(strip()).toHaveTextContent("CLOSE ATTRIBUTION · NIFTY 50");
    expect(strip()).toHaveTextContent("CAS");
    expect(strip()).toHaveTextContent("15:29→15:39");
    expect(strip()).toHaveTextContent("INDEX");
    expect(strip()).toHaveTextContent("+50.50 pts");
    expect(strip()).toHaveTextContent("TCS");
    expect(strip()).toHaveTextContent("HDFCBANK");
    expect(strip()).toHaveTextContent("-9.60");
    expect(strip()).toHaveTextContent("+14.20");
  });

  it("degrades gracefully when the payload omits its rows", async () => {
    mockFetch.mockResolvedValue(createMockResponse({ rows: undefined }));

    render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-18" />);

    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));
    expect(strip()).toHaveTextContent("CLOSE ATTRIBUTION · NIFTY 50");
    expect(strip()).toHaveTextContent("no attribution rows");

    fireEvent.click(screen.getByTestId("close-attribution-expand"));
    expect(await screen.findByTestId("close-attribution-empty")).toBeInTheDocument();
  });

  it("shows unavailable with a working Retry when the request fails", async () => {
    mockFetch
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(createMockResponse());

    render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-18" />);

    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "error"));
    expect(strip()).toHaveTextContent("unavailable");

    fireEvent.click(screen.getByTestId("close-attribution-retry"));

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));
  });

  it("maps the structured CLOSE_ATTRIBUTION_UNAVAILABLE error to unavailable", async () => {
    mockFetch.mockRejectedValue(new Error("CLOSE_ATTRIBUTION_UNAVAILABLE"));

    render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-18" />);

    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "error"));
    expect(strip()).toHaveTextContent("unavailable");
    expect(strip()).not.toHaveTextContent("CLOSE_ATTRIBUTION_UNAVAILABLE");
  });

  it("shows the pending message when attribution is not yet published", async () => {
    mockFetch.mockResolvedValue(
      createMockResponse({ status: "pending", message: null, rows: [] }),
    );

    render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-18" />);

    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "empty"));
    expect(strip()).toHaveTextContent(
      "Close attribution is available after the final close (15:39 IST).",
    );
    expect(screen.queryByTestId("close-attribution-retry")).not.toBeInTheDocument();
  });

  it("uses the server empty message and falls back to the standard empty copy", async () => {
    mockFetch.mockResolvedValueOnce(
      createMockResponse({ status: "empty", message: "Holiday — no session", rows: [] }),
    );

    const first = render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-17" />);
    await waitFor(() => expect(strip()).toHaveTextContent("Holiday — no session"));
    first.unmount();

    mockFetch.mockResolvedValueOnce(
      createMockResponse({ status: "empty", message: null, rows: [] }),
    );
    render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-16" />);
    await waitFor(() => expect(strip()).toHaveTextContent("No session data for this date."));
  });

  it("opens the modal with summary, default DRAGS, OFFSETS/ALL filters and a 15M refetch", async () => {
    mockFetch.mockResolvedValue(createMockResponse());

    render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-18" />);
    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));

    fireEvent.click(screen.getByTestId("close-attribution-expand"));

    await waitFor(() => expect(screen.getByTestId("panel-modal")).toBeInTheDocument());
    expect(screen.getByTestId("close-attribution-modal-index")).toHaveTextContent(
      "CLOSE ATTRIBUTION · NIFTY 50",
    );

    const body = screen.getByTestId("panel-modal-body");
    expect(body).toHaveTextContent(/INDEX\s*24,100\.00 → 24,150\.50/);
    expect(body).toHaveTextContent(/MOVE\s*\+50\.50 pts \(\+0\.21%\)/);
    expect(body).toHaveTextContent(/ATTRIBUTED\s*\+48\.20 pts/);
    expect(body).toHaveTextContent(/RESIDUAL\s*\+2\.30 pts/);
    expect(body).toHaveTextContent(/COVERAGE\s*50\/50/);

    const table = () => screen.getByTestId("close-attribution-table");
    expect(table()).toHaveTextContent("RANK");
    expect(table()).toHaveTextContent("SYMBOL");
    expect(table()).toHaveTextContent("REF");
    expect(table()).toHaveTextContent("CLOSE");
    expect(table()).toHaveTextContent("MOVE %");
    expect(table()).toHaveTextContent("WEIGHT %");
    expect(table()).toHaveTextContent("POINTS");
    expect(table()).toHaveTextContent("TCS");
    expect(table()).toHaveTextContent("-9.60");
    expect(table()).not.toHaveTextContent("HDFCBANK");

    fireEvent.click(screen.getByText("OFFSETS"));
    await waitFor(() => expect(table()).toHaveTextContent("HDFCBANK"));
    expect(table()).not.toHaveTextContent("TCS");
    expect(table()).toHaveTextContent("+14.20");

    fireEvent.click(screen.getByText("ALL"));
    await waitFor(() => expect(table()).toHaveTextContent("TCS"));
    expect(table()).toHaveTextContent("HDFCBANK");

    mockFetch.mockResolvedValueOnce(
      createMockResponse({
        window: "15m",
        window_label: "15M",
        from_time: "15:24",
        to_time: "15:39",
        rows: [
          {
            symbol: "SBIN",
            ref_price: 800,
            close_price: 812,
            change_pct: 1.5,
            weight_pct: 3.5,
            contribution_points: 4.2,
          },
        ],
      }),
    );

    fireEvent.click(screen.getByText("15M"));

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    expect(mockFetch.mock.calls[1][1]).toEqual({ date: "2026-12-18", window: "15m" });
    await waitFor(() => expect(strip()).toHaveTextContent("15M"));
    expect(strip()).toHaveTextContent("15:24→15:39");
  });

  it("shows an empty line when the selected filter has no rows", async () => {
    const response = createMockResponse();
    response.rows = response.rows.filter((row) => (row.contribution_points ?? 0) > 0);
    mockFetch.mockResolvedValue(response);

    render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-18" />);
    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));

    fireEvent.click(screen.getByTestId("close-attribution-expand"));
    await waitFor(() =>
      expect(screen.getByTestId("close-attribution-empty")).toHaveTextContent(
        "No drags in this window",
      ),
    );
    expect(screen.queryByTestId("close-attribution-table")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("OFFSETS"));
    await waitFor(() =>
      expect(screen.getByTestId("close-attribution-table")).toBeInTheDocument(),
    );
  });

  it("renders SENSEX without weights as move percentages and dashes, never NaN or undefined", async () => {
    mockFetch.mockResolvedValue(
      createMockResponse({
        index: "SENSEX",
        weights_available: false,
        weights_source: null,
        attributed_points: null,
        residual_points: null,
        weight_coverage_pct: null,
        coverage: { requested: 30, with_data: 29, missing: ["ABC"] },
        rows: [
          {
            symbol: "HDFCBANK",
            ref_price: 1750,
            close_price: 1765,
            change_pct: 0.86,
            weight_pct: null,
            contribution_points: null,
          },
          {
            symbol: "TCS",
            ref_price: 3450,
            close_price: 3363,
            change_pct: -2.52,
            weight_pct: null,
            contribution_points: null,
          },
        ],
      }),
    );

    render(() => <CloseAttributionPanel index="SENSEX" date="2026-12-18" />);

    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));
    expect(strip()).toHaveTextContent("CLOSE ATTRIBUTION · SENSEX 30");
    expect(strip()).toHaveTextContent("weights unavailable");
    expect(strip()).toHaveTextContent("-2.52%");

    fireEvent.click(screen.getByTestId("close-attribution-expand"));
    await waitFor(() =>
      expect(screen.getByText(/SENSEX weights are not available/)).toBeInTheDocument(),
    );

    const body = screen.getByTestId("panel-modal-body");
    expect(body.textContent).not.toContain("NaN");
    expect(body.textContent).not.toContain("undefined");
    expect(screen.getByTestId("close-attribution-table")).toHaveTextContent("—");
    expect(body).not.toHaveTextContent("ATTRIBUTED");
    expect(body).not.toHaveTextContent("RESIDUAL");
  });

  it("opens a symbol in the dock from the strip and the table, and the index from the modal title", async () => {
    const open = vi.fn();
    mockFetch.mockResolvedValue(createMockResponse());

    render(() => (
      <SymbolDockContext.Provider value={dockApi(open)}>
        <CloseAttributionPanel index="NIFTY" date="2026-12-18" />
      </SymbolDockContext.Provider>
    ));

    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));

    fireEvent.click(screen.getByTestId("close-attribution-symbol-TCS"));
    expect(open).toHaveBeenCalledWith("TCS");

    fireEvent.click(screen.getByTestId("close-attribution-expand"));
    await waitFor(() => expect(screen.getByTestId("close-attribution-table")).toBeInTheDocument());

    const table = screen.getByTestId("close-attribution-table");
    const symbolButtons = within(table).getAllByRole("button");
    fireEvent.click(symbolButtons[0]);
    expect(open).toHaveBeenCalledWith("TCS");
    expect(open).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId("close-attribution-modal-index"));
    expect(open).toHaveBeenCalledWith("NIFTY");
    expect(open).toHaveBeenCalledTimes(3);
  });

  it("ignores a late response from a previous index and aborts the last request on unmount", async () => {
    const [index, setIndex] = createSignal<CloseAttributionIndex>("NIFTY");
    let resolveFirst!: (value: CloseAttributionResponse) => void;
    const first = new Promise<CloseAttributionResponse>((resolve) => {
      resolveFirst = resolve;
    });
    const second = Promise.resolve(
      createMockResponse({
        index: "SENSEX",
        rows: [
          {
            symbol: "SBIN",
            ref_price: 800,
            close_price: 812,
            change_pct: 1.5,
            weight_pct: 3.5,
            contribution_points: 4.2,
          },
        ],
      }),
    );
    mockFetch.mockReturnValueOnce(first).mockReturnValueOnce(second);

    const view = render(() => (
      <CloseAttributionPanel index={index()} date="2026-12-18" />
    ));

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    const firstSignal = mockFetch.mock.calls[0][2] as AbortSignal;

    setIndex("SENSEX");
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    expect(firstSignal.aborted).toBe(true);

    resolveFirst(createMockResponse());
    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));
    expect(strip()).toHaveTextContent("SENSEX");
    expect(strip()).not.toHaveTextContent("NIFTY");

    const lastSignal = mockFetch.mock.calls[1][2] as AbortSignal;
    view.unmount();
    expect(lastSignal.aborted).toBe(true);
  });

  it("loads on the default date and leaves no poll interval behind on unmount", async () => {
    mockFetch.mockResolvedValue(createMockResponse());

    const view = render(() => <CloseAttributionPanel index="NIFTY" />);

    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));
    expect(mockFetch.mock.calls[0][1]).toEqual({ date: undefined, window: "cas" });

    expect(() => view.unmount()).not.toThrow();
  });

  it("never renders negative zero for tiny negative points or percentages", async () => {
    mockFetch.mockResolvedValue(
      createMockResponse({
        index_points: -0.001,
        index_change_pct: -0.001,
        attributed_points: -0.001,
        residual_points: -0.001,
        rows: [
          {
            symbol: "TCS",
            ref_price: 3450,
            close_price: 3449.9,
            change_pct: -0.001,
            weight_pct: 4.1,
            contribution_points: -0.001,
          },
          {
            symbol: "INFY",
            ref_price: 1450,
            close_price: 1450.1,
            change_pct: 0.001,
            weight_pct: 3.2,
            contribution_points: 0.001,
          },
        ],
      }),
    );

    render(() => <CloseAttributionPanel index="NIFTY" date="2026-12-18" />);
    await waitFor(() => expect(strip()).toHaveAttribute("data-state", "loaded"));
    expect(strip().textContent).not.toContain("-0.00");

    fireEvent.click(screen.getByTestId("close-attribution-expand"));
    await waitFor(() => expect(screen.getByTestId("close-attribution-table")).toBeInTheDocument());
    expect(screen.getByTestId("panel-modal-body").textContent).not.toContain("-0.00");
  });
});
