// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

import { PatternChartToolbar } from "./PatternChartToolbar";

function renderToolbar(onAsOfChange: (asOf: string | null, fromDate: string | null) => void) {
  return render(() => (
    <PatternChartToolbar
      title="RELIANCE"
      asOf="2026-09-26T10:00"
      fromDate="2026-09-01T09:15"
      onAsOfChange={onAsOfChange}
    />
  ));
}

describe("PatternChartToolbar replay-input debounce", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("rapid From edits coalesce into one trailing commit with the final value", () => {
    vi.useFakeTimers();
    const onAsOfChange = vi.fn();
    renderToolbar(onAsOfChange);
    const fromInput = screen.getByTestId("patterns-fullscreen-asof-from");

    fireEvent.input(fromInput, { target: { value: "2026-09-10T09:15" } });
    vi.advanceTimersByTime(200);
    fireEvent.input(fromInput, { target: { value: "2026-09-11T09:15" } });
    vi.advanceTimersByTime(200);
    fireEvent.input(fromInput, { target: { value: "2026-09-12T09:15" } });

    expect(onAsOfChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(299);
    expect(onAsOfChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onAsOfChange).toHaveBeenCalledTimes(1);
    expect(onAsOfChange).toHaveBeenCalledWith("2026-09-26T10:00", "2026-09-12T09:15");
  });

  test("Enter commits immediately and clears the pending timer", () => {
    vi.useFakeTimers();
    const onAsOfChange = vi.fn();
    renderToolbar(onAsOfChange);
    const fromInput = screen.getByTestId("patterns-fullscreen-asof-from");

    fireEvent.input(fromInput, { target: { value: "2026-09-10T09:15" } });
    fireEvent.keyDown(fromInput, { key: "Enter" });
    expect(onAsOfChange).toHaveBeenCalledTimes(1);
    expect(onAsOfChange).toHaveBeenCalledWith("2026-09-26T10:00", "2026-09-10T09:15");

    vi.advanceTimersByTime(300);
    expect(onAsOfChange).toHaveBeenCalledTimes(1);
  });

  test("unmount cancels the pending commit", () => {
    vi.useFakeTimers();
    const onAsOfChange = vi.fn();
    const { unmount } = renderToolbar(onAsOfChange);
    const fromInput = screen.getByTestId("patterns-fullscreen-asof-from");

    fireEvent.input(fromInput, { target: { value: "2026-09-10T09:15" } });
    unmount();
    vi.advanceTimersByTime(300);
    expect(onAsOfChange).not.toHaveBeenCalled();
  });

  test("a cleared value never schedules a commit", () => {
    vi.useFakeTimers();
    const onAsOfChange = vi.fn();
    renderToolbar(onAsOfChange);
    const fromInput = screen.getByTestId("patterns-fullscreen-asof-from");

    fireEvent.input(fromInput, { target: { value: "" } });
    vi.advanceTimersByTime(1000);
    expect(onAsOfChange).not.toHaveBeenCalled();
  });
});
