// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { OptionsPage } from "./OptionsPage";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";

vi.mock("./OptionChain/OptionChainPanel", () => ({
  OptionChainPanel: (props: any) => (
    <div
      data-testid="options-chain-panel"
      data-error={props.error ?? "none"}
      data-levels-call-wall-strike={props.levels?.call_wall?.strike ?? "none"}
      data-levels-put-wall-strike={props.levels?.put_wall?.strike ?? "none"}
    >
      Chain Panel
    </div>
  ),
}));

vi.mock("./OptionPositions/PositionsPanel", () => ({
  PositionsPanel: (props: any) => (
    <div data-testid="options-positions-panel" data-error={props.error ?? "none"}>
      Positions Panel
    </div>
  ),
}));

vi.mock("./PremiumTracker/PremiumTrackerPanel", () => ({
  PremiumTrackerPanel: () => <div data-testid="premium-tracker-panel">Premium Panel</div>,
}));

vi.mock("./Simulator/SimulatorPanel", () => ({
  SimulatorPanel: () => <div data-testid="simulator-panel">Simulator Panel</div>,
}));

beforeEach(() => setupBrowserMocks());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const defaultProps = {
  activeTab: "chain",
  setActiveTab: vi.fn(),
  selectedUnderlying: "NIFTY",
  selectedExpiry: "25MAY",
  loading: false,
  error: null,
  filters: { optionType: "BOTH" as const, moneyness: "ALL" as const },
  spotPrice: 24500,
  setUnderlying: vi.fn(),
  setExpiry: vi.fn(),
  setFilters: vi.fn(),
  refreshChain: vi.fn(),
  availableUnderlyings: ["NIFTY", "BANKNIFTY"],
  availableExpiries: ["25MAY", "01JUN"],
  strikeMatrix: [],
  positions: [],
  timestamp: "2025-05-09T10:30:00Z",
  summary: { pcr: 1.0, max_pain: 24500, expected_move: null, total_ce_oi: 0, total_pe_oi: 0 },
};

describe("OptionsPage", () => {
  it("shows chain panel by default", () => {
    render(() => <OptionsPage {...defaultProps} />);
    expect(screen.getByTestId("options-chain-panel")).toBeInTheDocument();
  });

  it("passes levels through to the chain panel", () => {
    render(() => (
      <OptionsPage
        {...defaultProps}
        levels={{
          spot: 24500,
          call_wall: { strike: 25000, side: "CE", strength: 0.9, oi: 123 },
          put_wall: { strike: 24000, side: "PE", strength: 0.8, oi: 456 },
          call_walls: [{ strike: 25000 }],
          put_walls: [{ strike: 24000 }],
          max_pain: { strike: 24500 },
        }}
      />
    ));
    const panel = screen.getByTestId("options-chain-panel");
    expect(panel).toHaveAttribute("data-levels-call-wall-strike", "25000");
    expect(panel).toHaveAttribute("data-levels-put-wall-strike", "24000");
  });

  it("omits levels to the chain panel when the page receives none", () => {
    render(() => <OptionsPage {...defaultProps} />);
    const panel = screen.getByTestId("options-chain-panel");
    expect(panel).toHaveAttribute("data-levels-call-wall-strike", "none");
    expect(panel).toHaveAttribute("data-levels-put-wall-strike", "none");
  });

  it("keeps the route shell fixed and delegates vertical scroll to the tab body", () => {
    render(() => <OptionsPage {...defaultProps} />);
    const shell = screen.getByTestId("options-view");
    expect(shell).toHaveClass("h-full", "min-h-0", "flex-col", "overflow-hidden");

    const scroller = screen.getByTestId("options-tab-scroll");
    expect(scroller).toHaveClass("h-full", "min-h-0", "w-full");
  });

  it("keeps the tab strip scrollable inside the fixed nav bar with every tab reachable", () => {
    render(() => <OptionsPage {...defaultProps} />);
    const bar = document.querySelector("#options-nav-bar")!;
    const list = screen.getByTestId("options-nav-list");
    expect(bar).toContainElement(list);
    expect(list).toHaveClass("overflow-x-auto");
    for (const id of [
      "nav-tab-chain",
      "nav-tab-positions",
      "nav-tab-premium",
      "nav-tab-simulator",
      "nav-tab-positioning",
    ]) {
      expect(within(list).getByTestId(id)).toBeInTheDocument();
    }
  });

  it("keeps the narrow-only overflow cue inside the fixed nav bar", () => {
    render(() => <OptionsPage {...defaultProps} />);
    const bar = document.querySelector("#options-nav-bar")!;
    const list = screen.getByTestId("options-nav-list");
    expect(screen.queryByTestId("options-nav-overflow-cue")).not.toBeInTheDocument();

    Object.defineProperty(list, "scrollWidth", { configurable: true, value: 640 });
    Object.defineProperty(list, "clientWidth", { configurable: true, value: 320 });
    window.dispatchEvent(new Event("resize"));

    const cue = screen.getByTestId("options-nav-overflow-cue");
    expect(bar).toContainElement(cue);
    expect(cue).toHaveTextContent("→");
    expect(cue).toHaveClass("lg:hidden", "pointer-events-none");
  });

  it("routes a positions auth failure to the positions tab, not the chain banner", () => {
    render(() => (
      <OptionsPage {...defaultProps} error="CHAIN-SENTINEL" positionsError="Reconnect Upstox in Settings" />
    ));
    expect(screen.getByTestId("options-chain-panel")).toHaveAttribute("data-error", "CHAIN-SENTINEL");
    cleanup();
    render(() => (
      <OptionsPage
        {...defaultProps}
        activeTab="positions"
        error="CHAIN-SENTINEL"
        positionsError="Reconnect Upstox in Settings"
      />
    ));
    expect(screen.getByTestId("options-positions-panel")).toHaveAttribute(
      "data-error",
      "Reconnect Upstox in Settings",
    );
  });

  it("shows positions panel when activeTab is positions", () => {
    render(() => <OptionsPage {...defaultProps} activeTab="positions" />);
    expect(screen.getByTestId("options-positions-panel")).toBeInTheDocument();
  });

  it("hides chain panel when positions tab is active", () => {
    render(() => <OptionsPage {...defaultProps} activeTab="positions" />);
    expect(screen.queryByTestId("options-chain-panel")).not.toBeInTheDocument();
  });

  it("shows premium panel when activeTab is premium", () => {
    render(() => <OptionsPage {...defaultProps} activeTab="premium" />);
    expect(screen.getByTestId("premium-tracker-panel")).toBeInTheDocument();
  });

  it("hides chain panel when premium tab is active", () => {
    render(() => <OptionsPage {...defaultProps} activeTab="premium" />);
    expect(screen.queryByTestId("options-chain-panel")).not.toBeInTheDocument();
  });

  it("renders simulator tab", () => {
    render(() => <OptionsPage {...defaultProps} />);
    expect(screen.getByText("Simulator")).toBeInTheDocument();
  });

  it("shows simulator panel when activeTab is simulator", () => {
    render(() => <OptionsPage {...defaultProps} activeTab="simulator" />);
    expect(screen.getByTestId("options-simulator-tab")).toBeInTheDocument();
    expect(screen.getByTestId("simulator-panel")).toBeInTheDocument();
  });

  it("hides chain panel when simulator tab is active", () => {
    render(() => <OptionsPage {...defaultProps} activeTab="simulator" />);
    expect(screen.queryByTestId("options-chain-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("simulator-panel")).toBeInTheDocument();
  });

  it("reacts to a signal-backed activeTab after mutation", () => {
    const [activeTab, setActiveTab] = createSignal("chain");
    const { container } = render(() => <OptionsPage {...defaultProps} activeTab={activeTab()} />);

    expect(screen.getByTestId("options-chain-panel")).toBeInTheDocument();
    expect(container.querySelector("#options-chain-controls-bar")).not.toBeNull();

    setActiveTab("positions");

    expect(screen.queryByTestId("options-chain-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("options-positions-panel")).toBeInTheDocument();

    setActiveTab("simulator");

    expect(screen.queryByTestId("options-positions-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("simulator-panel")).toBeInTheDocument();
    expect(container.querySelector("#options-chain-controls-bar")).toBeNull();

    setActiveTab("chain");

    expect(screen.getByTestId("options-chain-panel")).toBeInTheDocument();
    expect(container.querySelector("#options-chain-controls-bar")).not.toBeNull();
  });

  describe("context band", () => {
    const band = () => document.querySelector("#options-chain-controls-bar");

    it("holds the filters and the actions on one row", () => {
      render(() => <OptionsPage {...defaultProps} />);
      const bar = band()!;
      const testids = Array.from(bar.querySelectorAll("[data-testid]")).map((el) =>
        el.getAttribute("data-testid"),
      );
      for (const id of [
        "underlying-select",
        "expiry-select",
        "option-type-select",
        "moneyness-select",
        "strike-min-input",
        "strike-max-input",
        "open-guide-btn",
        "refresh-chain-btn",
      ]) {
        expect(testids).toContain(id);
      }
    });

    it("pushes the actions cluster right, not onto its own row", () => {
      render(() => <OptionsPage {...defaultProps} />);
      const bar = band()!;
      expect(bar).toHaveClass("flex-nowrap");
      expect(screen.getByTestId("options-chain-actions")).toHaveClass("ml-auto");
    });

    it("exposes the sideways-scrolling controls bar as a labelled, focusable region", () => {
      render(() => <OptionsPage {...defaultProps} />);
      const bar = screen.getByTestId("options-chain-controls-scroll");
      expect(bar).toHaveAttribute("role", "region");
      expect(bar).toHaveAttribute("aria-label", "Option chain controls");
      expect(bar.tabIndex).toBe(0);
      expect(bar.querySelector("#options-chain-controls-bar")).not.toBeNull();
    });

    it("calls refreshChain when the refresh action is clicked", () => {
      const refreshChain = vi.fn();
      render(() => <OptionsPage {...defaultProps} refreshChain={refreshChain} />);
      fireEvent.click(screen.getByTestId("refresh-chain-btn"));
      expect(refreshChain).toHaveBeenCalledTimes(1);
    });

    it("disables the refresh action while loading and enables it after", () => {
      render(() => <OptionsPage {...defaultProps} loading={true} />);
      expect(screen.getByTestId("refresh-chain-btn")).toBeDisabled();
      cleanup();
      render(() => <OptionsPage {...defaultProps} loading={false} />);
      expect(screen.getByTestId("refresh-chain-btn")).toBeEnabled();
    });

    it("opens the guide modal from the band", () => {
      render(() => <OptionsPage {...defaultProps} />);
      expect(screen.queryByTestId("options-chain-guide-modal")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("open-guide-btn"));
      expect(screen.getByTestId("options-chain-guide-modal")).toBeInTheDocument();
    });

    it("hides the actions on the positions tab", () => {
      render(() => <OptionsPage {...defaultProps} activeTab="positions" />);
      expect(screen.queryByTestId("options-chain-actions")).not.toBeInTheDocument();
    });
  });
});
