// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { Universe } from "@/types/chartPatterns";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

import { ScanToolbar, type ScanToolbarProps } from "./ScanToolbar";

const UNIVERSES: Universe[] = [
  { id: "universe", label: "Universe scan", count: 9700 },
  { id: "nifty50", label: "Nifty 50", count: 50 },
];

function makeProps(overrides: Partial<ScanToolbarProps> = {}): ScanToolbarProps {
  return {
    universes: () => UNIVERSES,
    universe: () => "nifty50",
    setUniverse: vi.fn(),
    customUniverse: () => "custom",
    customSymbolCount: () => 0,
    selectSymbols: vi.fn(),
    scan: vi.fn(),
    scanning: () => false,
    job: () => null,
    queuePosition: () => null,
    error: () => null,
    forceRefresh: vi.fn(),
    showCacheChip: () => false,
    actions: <div data-testid="probe-actions" />,
    ...overrides,
  };
}

describe("ScanToolbar scanDisabled", () => {
  afterEach(() => cleanup());

  test("threads scanDisabled=true to a disabled Scan again button", () => {
    const props = makeProps({ scanDisabled: () => true });
    render(() => <ScanToolbar {...props} />);
    const button = screen.getByTestId("patterns-scan-again");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button);
    expect(props.scan).not.toHaveBeenCalled();
  });

  test("scanDisabled=false (and absent) leaves Scan again enabled", () => {
    const props = makeProps({ scanDisabled: () => false });
    render(() => <ScanToolbar {...props} />);
    const button = screen.getByTestId("patterns-scan-again");
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute("aria-disabled");
    fireEvent.click(button);
    expect(props.scan).toHaveBeenCalledTimes(1);
  });
});
