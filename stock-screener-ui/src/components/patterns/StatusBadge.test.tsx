// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { StatusBadge } from "./StatusBadge";


describe("StatusBadge", () => {
  afterEach(() => cleanup());

  test.each([
    ["confirmed", "Confirmed"],
    ["forming", "Forming"],
    ["failed", "Failed"],
    ["marginal", "Marginal"],
  ] as Array<[string, string]>)("renders status %s with label %s", (status, label) => {
    render(() => <StatusBadge status={status} />);
    expect(screen.getByTestId(`patterns-status-${status}`)).toHaveTextContent(label);
  });

  test("matches status case-insensitively", () => {
    render(() => <StatusBadge status="CONFIRMED" />);
    expect(screen.getByTestId("patterns-status-confirmed")).toHaveTextContent("Confirmed");
  });

  test("falls back to a capitalized label for unknown statuses", () => {
    render(() => <StatusBadge status="weird" />);
    expect(screen.getByTestId("patterns-status-weird")).toHaveTextContent("Weird");
  });

  test.each([
    [null, "patterns-status-unknown"],
    [undefined, "patterns-status-unknown"],
    ["", "patterns-status-unknown"],
  ] as Array<[null | undefined | string, string]>)(
    "falls back to Unknown for missing status %s",
    (status, testId) => {
      render(() => <StatusBadge status={status} />);
      expect(screen.getByTestId(testId)).toHaveTextContent("Unknown");
    },
  );

  test("supports a custom data-testid override", () => {
    render(() => <StatusBadge status="failed" data-testid="custom-status" />);
    expect(screen.getByTestId("custom-status")).toHaveTextContent("Failed");
  });

  test("uses the derived display label when provided", () => {
    render(() => <StatusBadge status="failed" display={{ label: "ARMED", tone: "info", tooltip: "t" }} />);
    expect(screen.getByTestId("patterns-status-failed")).toHaveTextContent("Armed");
  });

  test("falls back to the raw status when display is null", () => {
    render(() => <StatusBadge status="failed" display={null} />);
    expect(screen.getByTestId("patterns-status-failed")).toHaveTextContent("Failed");
  });

  test("uppercase keeps the derived display label verbatim", () => {
    render(() => (
      <StatusBadge status="forming" display={{ label: "ARMED", tone: "info", tooltip: "t" }} uppercase />
    ));
    expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("ARMED");
  });

  test("data-tone and title pass through to the badge element", () => {
    render(() => (
      <StatusBadge
        status="confirmed"
        display={{ label: "CONFIRMED", tone: "neutral", tooltip: "raw tip" }}
        uppercase
        data-tone="neutral"
        title="raw tip"
        data-testid="custom-narrow-status"
      />
    ));
    const el = screen.getByTestId("custom-narrow-status");
    expect(el).toHaveTextContent("CONFIRMED");
    expect(el.getAttribute("data-tone")).toBe("neutral");
    expect(el.getAttribute("title")).toBe("raw tip");
  });

  test("tooltip wraps the badge and shows its label on hover", () => {
    render(() => (
      <StatusBadge
        status="forming"
        display={{ label: "ARMED", tone: "info", tooltip: "Inside the base" }}
        uppercase
        tooltip="Inside the base"
      />
    ));
    fireEvent.mouseOver(screen.getByTestId("patterns-status-forming"));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Inside the base");
  });
});
