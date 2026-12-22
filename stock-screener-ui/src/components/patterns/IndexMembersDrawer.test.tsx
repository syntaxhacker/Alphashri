// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { IndexMembersDrawer } from "./IndexMembersDrawer";

const fetchIndexMembers = vi.fn();
vi.mock("@/api/chartPatterns", () => ({
  fetchIndexMembers: (...args: unknown[]) => fetchIndexMembers(...args),
}));

const MEMBERS = {
  index: "NIFTY",
  label: "NIFTY 50",
  count: 3,
  symbols: ["RELIANCE", "TCS", "INFY"],
};


describe("IndexMembersDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchIndexMembers.mockResolvedValue(MEMBERS);
  });
  afterEach(() => cleanup());

  test("renders the member table and links", async () => {
    render(() => <IndexMembersDrawer open indexId="NIFTY" onClose={vi.fn()} />);
    expect(await screen.findByTestId("index-member-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByText("NIFTY 50 · 3 stocks")).toBeInTheDocument();
    expect(screen.getByTestId("index-member-row-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("index-member-row-INFY")).toBeInTheDocument();
    expect(screen.getByTestId("index-member-tv-RELIANCE")).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NSE%3ARELIANCE",
    );
    expect(screen.getByTestId("index-member-chart-TCS")).toHaveAttribute("href", "/chart/TCS");
  });

  test("filters by symbol", async () => {
    render(() => <IndexMembersDrawer open indexId="NIFTY" onClose={vi.fn()} />);
    await screen.findByTestId("index-member-row-RELIANCE");
    fireEvent.input(screen.getByTestId("index-members-search"), { target: { value: "TCS" } });
    await waitFor(() =>
      expect(screen.queryByTestId("index-member-row-RELIANCE")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("index-member-row-TCS")).toBeInTheDocument();
  });

  test("filters lowercase symbols with an uppercase-normalised term", async () => {
    fetchIndexMembers.mockResolvedValue({
      ...MEMBERS,
      symbols: ["reliance", "tcs", "infy"],
    });
    render(() => <IndexMembersDrawer open indexId="NIFTY" onClose={vi.fn()} />);
    await screen.findByTestId("index-member-row-reliance");

    fireEvent.input(screen.getByTestId("index-members-search"), { target: { value: "tcs" } });
    await waitFor(() =>
      expect(screen.queryByTestId("index-member-row-reliance")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("index-member-row-tcs")).toBeInTheDocument();
  });

  test("Escape closes through onClose", async () => {
    const onClose = vi.fn();
    render(() => <IndexMembersDrawer open indexId="NIFTY" onClose={onClose} />);
    await screen.findByTestId("index-member-row-RELIANCE");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("focuses the filter on open and returns it to the trigger on close", async () => {
    function Harness() {
      const [open, setOpen] = createSignal(false);
      return (
        <div>
          <button data-testid="trigger" onClick={() => setOpen(true)}>
            Index members
          </button>
          <IndexMembersDrawer open={open()} indexId="NIFTY" onClose={() => setOpen(false)} />
        </div>
      );
    }

    render(() => <Harness />);
    const trigger = screen.getByTestId("trigger") as HTMLButtonElement;
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByTestId("index-members-search")).toHaveFocus();
    await screen.findByTestId("index-member-row-RELIANCE");

    fireEvent.keyDown(document, { key: "Escape" });
    await Promise.resolve();
    expect(screen.queryByTestId("index-members-drawer")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  test("scan members passes the filtered symbols and closes", async () => {
    const onScan = vi.fn();
    const onClose = vi.fn();
    render(() =>       <IndexMembersDrawer
        open
        indexId="NIFTY"
        onClose={onClose}
        onScanMembers={onScan}
      />);
    await screen.findByTestId("index-member-row-RELIANCE");
    fireEvent.click(screen.getByTestId("index-members-scan"));
    expect(onScan).toHaveBeenCalledWith(["RELIANCE", "TCS", "INFY"]);
    expect(onClose).toHaveBeenCalled();
  });

  test("hides the footer count until members data arrives", async () => {
    let release: (value: typeof MEMBERS) => void = () => {};
    fetchIndexMembers.mockReturnValue(
      new Promise<typeof MEMBERS>((resolve) => {
        release = resolve;
      }),
    );
    render(() => <IndexMembersDrawer open indexId="NIFTY" onClose={vi.fn()} />);

    expect(screen.queryByText("0 listed")).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+ listed/)).not.toBeInTheDocument();

    release(MEMBERS);
    await screen.findByTestId("index-member-row-RELIANCE");
    expect(screen.getByText("3 listed")).toBeInTheDocument();
  });

  test("shows an error when the index has no members", async () => {
    fetchIndexMembers.mockRejectedValue(new Error("Constituents are not available for 'NIFTYIT'"));
    render(() => <IndexMembersDrawer open indexId="NIFTYIT" onClose={vi.fn()} />);
    expect(await screen.findByTestId("index-members-error")).toHaveTextContent(
      "Constituents are not available",
    );
  });
});
