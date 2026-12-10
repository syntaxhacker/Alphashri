// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { DoiTapeRow } from "./doiHeatmap";
import { NiftyDoiHeatmap } from "./NiftyDoiHeatmap";
import { chainAt, isoAt, r } from "./reportTestFixtures";

afterEach(() => cleanup());

const STRIKES = [10_000, 10_100, 10_200];

describe("NiftyDoiHeatmap empty states", () => {
  test("rows with no chain render the no-data empty, not a crash", () => {
    const rows: DoiTapeRow[] = [
      { t: isoAt(0), spot: 10_100 },
      { t: isoAt(1), spot: 10_110, chain: null },
      { t: isoAt(2), spot: 10_120, chain: {} },
    ];
    r(() => <NiftyDoiHeatmap rows={rows} mode="d5" />);
    expect(screen.getByTestId("doi-heatmap-empty")).toBeInTheDocument();
    expect(screen.getByTestId("doi-heatmap-empty-state")).toHaveTextContent("no data");
    expect(screen.getByTestId("doi-heatmap-empty-title")).toHaveTextContent("No option-chain tape");
    expect(screen.getByTestId("doi-heatmap-empty-text")).toHaveTextContent("no tape chain");
    expect(screen.queryByTestId("doi-heatmap-canvas")).not.toBeInTheDocument();
  });

  test("market-closed kind shows its copy", () => {
    r(() => <NiftyDoiHeatmap rows={[]} mode="d5" emptyKind="market-closed" />);
    expect(screen.getByTestId("doi-heatmap-empty-state")).toHaveTextContent("market closed");
    expect(screen.getByTestId("doi-heatmap-empty-title")).toHaveTextContent("Market closed");
    expect(screen.getByTestId("doi-heatmap-empty-text")).toHaveTextContent(
      "Tape recording starts at the 09:15 IST open.",
    );
  });

  test("failed kind shows copy and the retry button fires onRetry", () => {
    const onRetry = vi.fn();
    r(() => <NiftyDoiHeatmap rows={[]} mode="since" emptyKind="failed" onRetry={onRetry} />);
    expect(screen.getByTestId("doi-heatmap-empty-title")).toHaveTextContent("Heatmap feed failed");
    expect(screen.getByTestId("doi-heatmap-empty-text")).toHaveTextContent(
      "The chain request returned nothing usable during a live session.",
    );
    fireEvent.click(screen.getByTestId("doi-heatmap-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("retry is absent without onRetry and when hideRetry is set", () => {
    const view = r(() => <NiftyDoiHeatmap rows={[]} mode="d5" emptyKind="failed" />);
    expect(screen.queryByTestId("doi-heatmap-retry")).not.toBeInTheDocument();
    view.unmount();

    r(() => (
      <NiftyDoiHeatmap rows={[]} mode="d5" emptyKind="failed" onRetry={() => {}} hideRetry />
    ));
    expect(screen.queryByTestId("doi-heatmap-retry")).not.toBeInTheDocument();
  });

  test("an explicit emptyKind forces the empty surface even with data", () => {
    const rows: DoiTapeRow[] = [
      { t: isoAt(0), spot: 10_100, chain: chainAt(STRIKES, 1_000, 1_000) },
      { t: isoAt(1), spot: 10_110, chain: chainAt(STRIKES, 2_000, 1_000) },
    ];
    r(() => <NiftyDoiHeatmap rows={rows} mode="d5" emptyKind="failed" />);
    expect(screen.getByTestId("doi-heatmap-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("doi-heatmap-canvas")).not.toBeInTheDocument();
  });
});

describe("NiftyDoiHeatmap single-frame edge", () => {
  test("one frame renders its 3 cells, the no-build fallback, and a clamped hover", () => {
    const rows: DoiTapeRow[] = [
      { t: isoAt(0), spot: 10_100, chain: chainAt(STRIKES, 1_000, 2_000) },
    ];
    r(() => <NiftyDoiHeatmap rows={rows} mode="d5" />);
    expect(screen.getByTestId("doi-heatmap-canvas")).toHaveAttribute("data-cells", "3");
    // Every extreme is 0 → sign-check hides both → fallback read.
    expect(screen.getByTestId("doi-heatmap-read")).toHaveTextContent("no ΔOI build yet");
    const plot = screen.getByTestId("doi-heatmap-plot");
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(screen.getByTestId("doi-heatmap-hover")).toHaveTextContent(
      "09:15 · 10,100 · ΔCE +0 · ΔPE +0 · net +0 · spot 10,100 · +15m +0",
    );
    // Frame is clamped at the only frame — no wrap, no throw.
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(screen.getByTestId("doi-heatmap-hover")).toHaveTextContent("09:15 · 10,100");
  });
});
