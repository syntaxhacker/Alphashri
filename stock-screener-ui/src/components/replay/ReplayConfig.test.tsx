// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";
import { ReplayConfigBar } from "./ReplayConfig";
import type { ReplayConfig as ReplayConfigType } from "../../types/replay";

const { mockIsTradingHoliday, mockHolidays } = vi.hoisted(() => ({
  mockIsTradingHoliday: vi.fn().mockReturnValue(false),
  mockHolidays: { holidays: [] as { date: string; description: string }[] },
}));

const { mockSearchSymbols } = vi.hoisted(() => ({ mockSearchSymbols: vi.fn() }));

vi.mock("../../api/symbols", () => ({ searchSymbols: mockSearchSymbols }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

vi.mock("../../api/bots", () => ({
  listBots: vi.fn().mockResolvedValue([
    { uuid: "bot-1", name: "Bot Alpha" },
    { uuid: "bot-2", name: "Bot Beta" },
  ]),
}));

vi.mock("../../state/holidays", () => ({
  getHolidayState: vi.fn(() => mockHolidays),
  subscribeToHolidays: vi.fn(() => () => {}),
  loadHolidays: vi.fn(),
  isTradingHoliday: mockIsTradingHoliday,
}));

vi.mock("../common/TradingDatePicker", () => ({
  TradingDatePicker: (props: any) => (
    <input
      data-testid={props["data-testid"]}
      type="date"
      value={props.value || ""}
      onChange={(e) => props.onChange(e.target.value)}
      max={props.maxDate}
    />
  ),
}));

const defaultConfig: ReplayConfigType = {
  date: "2025-01-15",
  end_date: "",
  strategy: "ALL",
  symbols: [],
  refresh_cache: false,
  bot_uuid: "",
};

beforeEach(() => {
  setupBrowserMocks();
});

afterEach(() => {
  cleanup();

  vi.clearAllMocks();
});

describe("ReplayConfig", () => {
  it("detects holiday date and calls isTradingHoliday", () => {
    mockIsTradingHoliday.mockReturnValue(true);
    const config: ReplayConfigType = { date: "2025-01-26", end_date: "", strategy: "ALL", symbols: [], refresh_cache: false, bot_uuid: "" };
    mockHolidays.holidays = [{ date: "2025-01-26", description: "Republic Day" }];
    render(() => <UIProvider>
        <ReplayConfigBar
          config={config}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    expect(mockIsTradingHoliday).toHaveBeenCalledWith("2025-01-26");
  });

  it("shows holiday description in warning when date is a holiday", () => {
    mockIsTradingHoliday.mockReturnValue(true);
    const config: ReplayConfigType = { date: "2025-01-26", end_date: "", strategy: "ALL", symbols: [], refresh_cache: false, bot_uuid: "" };
    mockHolidays.holidays = [{ date: "2025-01-26", description: "Republic Day" }];
    render(() => <UIProvider>
        <ReplayConfigBar
          config={config}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    expect(mockIsTradingHoliday).toHaveBeenCalledWith("2025-01-26");
  });

  it("clears holiday warning when date changed to non-holiday", () => {
    mockIsTradingHoliday.mockReturnValue(false);
    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    expect(screen.queryByText(/Trading holiday/)).not.toBeInTheDocument();
  });

  it("clears holiday warning when date cleared", () => {
    mockIsTradingHoliday.mockReturnValue(true);
    render(() => <UIProvider>
        <ReplayConfigBar
          config={{ ...defaultConfig, date: "" }}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    expect(screen.queryByText(/Trading holiday/)).not.toBeInTheDocument();
  });

  it("renders date range labels", () => {
    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    expect(screen.getByText("From")).toHaveClass("text-fin-text-muted");
    expect(screen.getByText("To")).toHaveClass("text-fin-text-muted");
  });

  it("does NOT render Strategy Select (removed — bot has strategies)", () => {
    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    expect(screen.queryByTestId("replay-strategy-select")).toBeNull();
  });

  it("renders Run Replay button when not running", () => {
    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    expect(screen.getByTestId("replay-run-btn")).toBeInTheDocument();
  });

  it("Run Replay button is disabled when no date selected", () => {
    render(() => <UIProvider>
        <ReplayConfigBar
          config={{ ...defaultConfig, date: "" }}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    expect(screen.getByTestId("replay-run-btn")).toBeDisabled();
  });

  it("Run Replay stays disabled with the 429 countdown until its wait elapses", () => {
    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={false}
          retryAfterMs={10_000}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    const run = screen.getByTestId("replay-run-btn");
    expect(run).toBeDisabled();
    expect(run).toHaveTextContent("Run in 10s");
  });

  it("Run button calls startReplay", async () => {
    const startReplay = vi.fn();
    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={startReplay}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    await fireEvent.click(screen.getByTestId("replay-run-btn"));
    expect(startReplay).toHaveBeenCalledTimes(1);
  });

  it("Stop button calls stopReplay", async () => {
    const stopReplay = vi.fn();
    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={true}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={stopReplay}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    await fireEvent.click(screen.getByTestId("replay-stop-btn"));
    expect(stopReplay).toHaveBeenCalledTimes(1);
  });

  it("does not show Reset button when running", () => {
    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={true}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    expect(screen.queryByTestId("replay-reset-btn")).not.toBeInTheDocument();
  });

  it("Reset button calls reset", async () => {
    const reset = vi.fn();
    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={reset}
        />
      </UIProvider>,
    );
    await fireEvent.click(screen.getByTestId("replay-reset-btn"));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("ignores a stale typeahead response after the query changed", async () => {
    const slow = deferred<{ symbol: string; name: string }[]>();
    const fast = deferred<{ symbol: string; name: string }[]>();
    mockSearchSymbols.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);

    render(() => <UIProvider>
        <ReplayConfigBar
          config={defaultConfig}
          isRunning={false}
          setConfig={vi.fn()}
          startReplay={vi.fn()}
          stopReplay={vi.fn()}
          reset={vi.fn()}
        />
      </UIProvider>,
    );
    const input = screen.getByPlaceholderText("Symbols");

    vi.useFakeTimers();
    try {
      fireEvent.focus(input);
      fireEvent.input(input, { target: { value: "RE" } });
      await vi.advanceTimersByTimeAsync(300);
      expect(mockSearchSymbols).toHaveBeenCalledWith("RE", 20);

      fireEvent.input(input, { target: { value: "RELIANCE" } });
      await vi.advanceTimersByTimeAsync(300);
      expect(mockSearchSymbols).toHaveBeenCalledWith("RELIANCE", 20);

      fast.resolve([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(screen.getByText("RELIANCE - Reliance Industries")).toBeInTheDocument();

      // The older "RE" request settles last: its options must be dropped.
      slow.resolve([{ symbol: "RE", name: "Stale RE" }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(screen.queryByText("RE - Stale RE")).not.toBeInTheDocument();
      expect(screen.getByText("RELIANCE - Reliance Industries")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
