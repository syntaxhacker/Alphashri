// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { UniverseBarProps } from "./UniverseBar";

vi.mock("@/state/chartPatterns", () => ({
  LIVE_UNIVERSE: "live",
  fetchLiveStatus: vi.fn(),
  isLiveBellEnabled: vi.fn(() => false),
  setLiveBellEnabled: vi.fn(),
}));

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

import { UniverseBar, PASTE_PARSE_DEBOUNCE_MS } from "./UniverseBar";

function makeProps(overrides: Partial<UniverseBarProps> = {}): UniverseBarProps {
  return {
    universes: [{ id: "nifty50", label: "Nifty 50", count: 50 }],
    universe: "nifty50",
    setUniverse: vi.fn(),
    scan: vi.fn(),
    scanning: false,
    job: null,
    queuePosition: null,
    error: null,
    onPasteSymbols: vi.fn(),
    ...overrides,
  };
}

function openPaste() {
  fireEvent.click(screen.getByTestId("patterns-paste-symbols"));
  return screen.getByTestId("patterns-paste-symbols-input");
}

describe("UniverseBar paste parsing debounce", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("preview count settles after the debounce instead of parsing per keystroke", async () => {
    render(() => <UniverseBar {...makeProps()} />);
    const textarea = openPaste();
    const apply = screen.getByTestId("patterns-paste-symbols-apply");

    fireEvent.input(textarea, { target: { value: "AAA, BBB, AAA" } });
    expect(apply.textContent).not.toContain("2 symbols");

    await vi.advanceTimersByTimeAsync(PASTE_PARSE_DEBOUNCE_MS - 1);
    expect(apply.textContent).not.toContain("2 symbols");

    await vi.advanceTimersByTimeAsync(1);
    expect(apply.textContent).toContain("Use 2 symbols");
  });

  test("applying right after typing uses the live text, never the lagging preview", () => {
    const props = makeProps();
    render(() => <UniverseBar {...props} />);
    const textarea = openPaste();

    fireEvent.input(textarea, { target: { value: "AAA, BBB, AAA" } });
    // The preview has not settled yet…
    expect(screen.getByTestId("patterns-paste-symbols-apply").textContent).not.toContain(
      "2 symbols",
    );
    // …but the apply path parses the current text.
    fireEvent.click(screen.getByTestId("patterns-paste-symbols-apply"));

    expect(props.onPasteSymbols).toHaveBeenCalledTimes(1);
    expect(props.onPasteSymbols).toHaveBeenCalledWith(["AAA", "BBB"]);
  });

  test("the last paste wins when the text changes before the settle", async () => {
    render(() => <UniverseBar {...makeProps()} />);
    const textarea = openPaste();

    fireEvent.input(textarea, { target: { value: "AAA" } });
    await vi.advanceTimersByTimeAsync(100);
    fireEvent.input(textarea, { target: { value: "AAA, BBB, CCC" } });

    await vi.advanceTimersByTimeAsync(PASTE_PARSE_DEBOUNCE_MS - 1);
    expect(screen.getByTestId("patterns-paste-symbols-apply").textContent).not.toContain(
      "3 symbols",
    );

    await vi.advanceTimersByTimeAsync(1);
    expect(screen.getByTestId("patterns-paste-symbols-apply").textContent).toContain(
      "Use 3 symbols",
    );
  });

  test("Apply follows the live parse while the preview count stays debounced", async () => {
    render(() => <UniverseBar {...makeProps()} />);
    const textarea = openPaste();
    const apply = screen.getByTestId("patterns-paste-symbols-apply");

    fireEvent.input(textarea, { target: { value: "AAA" } });
    await vi.advanceTimersByTimeAsync(PASTE_PARSE_DEBOUNCE_MS);
    expect(apply).not.toBeDisabled();
    expect(apply.textContent).toContain("Use 1 symbol");

    // Text that yields no symbols disables Apply at once (live parse), while
    // the preview count still shows the previous, debounced reading.
    fireEvent.input(textarea, { target: { value: ",,," } });
    expect(apply).toBeDisabled();
    expect(apply.textContent).toContain("Use 1 symbol");

    await vi.advanceTimersByTimeAsync(PASTE_PARSE_DEBOUNCE_MS);
    expect(apply).toBeDisabled();
    expect(apply.textContent).not.toContain("1 symbol");
  });

  test("unmount clears the pending paste-parse timer", async () => {
    const { unmount } = render(() => <UniverseBar {...makeProps()} />);
    const textarea = openPaste();

    fireEvent.input(textarea, { target: { value: "AAA, BBB" } });
    unmount();

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(PASTE_PARSE_DEBOUNCE_MS);
  });
});
