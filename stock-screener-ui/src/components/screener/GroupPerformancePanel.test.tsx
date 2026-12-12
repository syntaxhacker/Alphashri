// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, within, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import type { JSX } from "solid-js";
import type { SectorGroupsPayload } from "../../types/sector";

const mockFetchSectorGroups = vi.fn();

vi.mock("../../api/sector", () => ({
  fetchSectorGroups: (...args: unknown[]) => mockFetchSectorGroups(...args),
}));

import { GroupPerformancePanel } from "./GroupPerformancePanel";

const renderWithProvider = (ui: JSX.Element) => render(() => <UIProvider>{ui}</UIProvider>);

function payload(groups: SectorGroupsPayload["groups"]): SectorGroupsPayload {
  return {
    classify: "sector",
    period: "1D",
    market: "india",
    last_updated: "2026-10-07T00:00:00Z",
    groups,
  };
}

const mockGroups = [
  { name: "Wires & Cables", change: 5.83, stock_count: 14, advances: 10, declines: 4 },
  { name: "IT", change: 2.0, stock_count: 20, advances: 12, declines: 8 },
  { name: "Banks", change: -4.0, stock_count: 10, advances: 2, declines: 8 },
];

describe("GroupPerformancePanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchSectorGroups.mockResolvedValue(payload(mockGroups));
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the panel and fetches with defaults", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    expect(screen.getByTestId("group-performance-panel")).toBeInTheDocument();
    await waitFor(() => {
      expect(mockFetchSectorGroups).toHaveBeenCalledWith(
        expect.objectContaining({ classify: "sector", period: "1D" }),
      );
    });
  });

  it("renders rows in the order given", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-Wires & Cables")).toBeInTheDocument();
    });
    const rows = screen.getAllByTestId(/^group-performance-row-/);
    expect(rows.map((r) => r.getAttribute("data-group"))).toEqual([
      "Wires & Cables",
      "IT",
      "Banks",
    ]);
  });

  it("settles to error when the groups fetch hangs instead of skeleton forever", async () => {
    vi.useFakeTimers();
    try {
      mockFetchSectorGroups.mockReturnValue(new Promise(() => {}));
      renderWithProvider(<GroupPerformancePanel />);
      expect(screen.getByTestId("group-performance-loading")).toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(screen.queryByTestId("group-performance-loading")).not.toBeInTheDocument();
      expect(screen.getByTestId("group-performance-error")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("scales bar width to the largest |change|", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-bar-Wires & Cables")).toBeInTheDocument();
    });
    // maxAbs = 5.83 → 100%; IT = 2.0/5.83; Banks = 4.0/5.83
    expect(screen.getByTestId("group-performance-bar-Wires & Cables").style.width).toBe("100%");
    expect(screen.getByTestId("group-performance-bar-IT").style.width).toBe(
      `${(2.0 / 5.83) * 100}%`,
    );
    expect(screen.getByTestId("group-performance-bar-Banks").style.width).toBe(
      `${(4.0 / 5.83) * 100}%`,
    );
  });

  it("colors positive bars success and negative bars error", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-bar-IT")).toBeInTheDocument();
    });
    expect(screen.getByTestId("group-performance-bar-Wires & Cables")).toHaveAttribute(
      "data-positive",
      "true",
    );
    expect(screen.getByTestId("group-performance-bar-Banks")).toHaveAttribute(
      "data-positive",
      "false",
    );
    expect(
      screen.getByTestId("group-performance-bar-Wires & Cables").style.backgroundColor,
    ).toBe("var(--color-fin-positive)");
    expect(screen.getByTestId("group-performance-bar-Banks").style.backgroundColor).toBe(
      "var(--color-fin-negative)",
    );
  });

  it("re-fetches when the period changes", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-IT")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("group-performance-period-1M"));
    await waitFor(() => {
      expect(mockFetchSectorGroups).toHaveBeenCalledWith(
        expect.objectContaining({ period: "1M" }),
      );
    });
  });

  it("re-fetches when classify changes", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-IT")).toBeInTheDocument();
    });
    fireEvent.input(within(screen.getByTestId("group-performance-classify")).getByRole("combobox"), { target: { value: "industry" } });
    await waitFor(() => {
      expect(mockFetchSectorGroups).toHaveBeenCalledWith(
        expect.objectContaining({ classify: "industry" }),
      );
    });
  });

  it("re-fetches when classify changes to theme", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-IT")).toBeInTheDocument();
    });
    fireEvent.input(within(screen.getByTestId("group-performance-classify")).getByRole("combobox"), { target: { value: "theme" } });
    await waitFor(() => {
      expect(mockFetchSectorGroups).toHaveBeenCalledWith(
        expect.objectContaining({ classify: "theme" }),
      );
    });
  });

  it("collapse toggle hides the list", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-list")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("group-performance-toggle"));
    expect(screen.queryByTestId("group-performance-list")).not.toBeInTheDocument();
    expect(screen.getByTestId("group-performance-panel")).toHaveAttribute(
      "data-collapsed",
      "true",
    );
    // expand again
    fireEvent.click(screen.getByTestId("group-performance-toggle"));
    expect(screen.getByTestId("group-performance-list")).toBeInTheDocument();
  });

  it("starts collapsed when defaultCollapsed is set", async () => {
    renderWithProvider(<GroupPerformancePanel defaultCollapsed />);
    expect(screen.queryByTestId("group-performance-list")).not.toBeInTheDocument();
    expect(screen.getByTestId("group-performance-panel")).toHaveAttribute(
      "data-collapsed",
      "true",
    );
  });

  it("calls onSelectGroup when a row is clicked", async () => {
    const onSelectGroup = vi.fn();
    renderWithProvider(<GroupPerformancePanel onSelectGroup={onSelectGroup} />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-IT")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("group-performance-row-IT"));
    expect(onSelectGroup).toHaveBeenCalledWith("IT");
  });

  it("hides groups below the min-stocks threshold by default, shows them for All", async () => {
    mockFetchSectorGroups.mockResolvedValue(
      payload([
        { name: "Solo", change: 30, stock_count: 1, advances: 1, declines: 0 },
        { name: "Big", change: 5, stock_count: 10, advances: 6, declines: 4 },
      ]),
    );
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-Big")).toBeInTheDocument();
    });
    // Default "3+" hides the single-stock group.
    expect(screen.queryByTestId("group-performance-row-Solo")).not.toBeInTheDocument();

    fireEvent.input(within(screen.getByTestId("group-performance-min-stocks")).getByRole("combobox"), { target: { value: "1" } });
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-Solo")).toBeInTheDocument();
    });
  });

  it("shows a loading state", () => {
    mockFetchSectorGroups.mockReturnValue(new Promise(() => {}));
    renderWithProvider(<GroupPerformancePanel />);
    expect(screen.getByTestId("group-performance-loading")).toBeInTheDocument();
  });

  it("shows an error state", async () => {
    mockFetchSectorGroups.mockRejectedValue(new Error("boom"));
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-error")).toBeInTheDocument();
    });
    expect(screen.getByTestId("group-performance-error")).toHaveTextContent("boom");
  });

  it("folds an empty rail to a compact toggle and exposes the empty state on expand", async () => {
    mockFetchSectorGroups.mockResolvedValue(payload([]));
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-panel")).toHaveAttribute("data-collapsed", "true");
    });
    fireEvent.click(screen.getByTestId("group-performance-toggle"));
    expect(screen.getByTestId("group-performance-empty")).toBeInTheDocument();
  });

  it("renders a dash and a zero-width bar for a non-finite change", async () => {
    mockFetchSectorGroups.mockResolvedValue(payload([
      { name: "Bad", change: Number.NaN, stock_count: 5, advances: 0, declines: 0 },
      { name: "Good", change: 2, stock_count: 5, advances: 5, declines: 0 },
    ]));
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-Bad")).toBeInTheDocument();
    });
    expect(screen.getByTestId("group-performance-value-Bad")).toHaveTextContent("—");
    expect(screen.getByTestId("group-performance-bar-Bad").style.width).toBe("0%");
    expect(screen.getByTestId("group-performance-value-Good").textContent).not.toMatch(/NaN/);
  });

  it("marks the selected period with aria-pressed, not fill colour alone", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-IT")).toBeInTheDocument();
    });
    expect(screen.getByTestId("group-performance-period-1D")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("group-performance-period-1W")).toHaveAttribute("aria-pressed", "false");
    // 8pt rhythm inside the rail: 4px gap, 24px rows — no 2px/18px slop.
    expect(screen.getByTestId("group-performance-period-1D").parentElement?.className).toContain("gap-1");
    expect(screen.getByTestId("group-performance-period-1D").parentElement?.className).not.toContain("gap-[2px]");
    expect(screen.getByTestId("group-performance-row-IT")).toHaveClass("h-6");
  });

  it("labels each magnitude bar with its group, value and count", async () => {
    renderWithProvider(<GroupPerformancePanel />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-bar-IT")).toBeInTheDocument();
    });
    const bar = screen.getByTestId("group-performance-bar-IT");
    expect(bar.parentElement).toHaveAttribute("role", "img");
    expect(bar.parentElement?.getAttribute("aria-label")).toContain("IT");
    expect(bar.parentElement?.getAttribute("aria-label")).toContain("+2.00%");
    expect(bar.parentElement?.getAttribute("aria-label")).toContain("20 stocks");
  });

  it("exposes clickable group rows to the keyboard", async () => {
    const onSelectGroup = vi.fn();
    renderWithProvider(<GroupPerformancePanel onSelectGroup={onSelectGroup} />);
    await waitFor(() => {
      expect(screen.getByTestId("group-performance-row-IT")).toBeInTheDocument();
    });
    const row = screen.getByTestId("group-performance-row-IT");
    expect(row).toHaveAttribute("role", "button");
    expect(row).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onSelectGroup).toHaveBeenCalledWith("IT");
  });
});
