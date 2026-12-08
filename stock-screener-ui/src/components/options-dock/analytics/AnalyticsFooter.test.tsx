// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { AnalyticsFooter } from "./AnalyticsFooter";

const metrics = [
  { label: "ATM IV", value: "18.6", testId: "atm" },
  { label: "25Δ RR · PUTS RICH", value: "-1.8 vp", testId: "rr", tone: "negative" as const },
  { label: "WINGS VS ATM", value: "+0.4 vp", testId: "wings" },
  { label: "MAX PAIN ₹", value: "24150", testId: "pain" },
];

afterEach(cleanup);

function footer() {
  render(() => (
    <UIProvider>
      <AnalyticsFooter metrics={metrics} testId="test-footer" />
    </UIProvider>
  ));
  return screen.getByTestId("test-footer");
}

describe("AnalyticsFooter", () => {
  test("wraps four metrics into two phone columns but stays one row from sm up", () => {
    const root = footer();
    expect(root.className).toContain("flex-wrap");
    expect(root.className.split(" ")).not.toContain("h-[24px]");
    // Two 12px lines (label 1.1 + value 1.2) need 28px; a fixed 24px band
    // clipped the value line at the panel bottom.
    expect(root.className).not.toContain("sm:h-[24px]");
    expect(root.className).toContain("sm:min-h-[28px]");
    expect(root.children).toHaveLength(4);
    for (const child of Array.from(root.children)) {
      expect(child.className).toContain("w-1/2");
      expect(child.className).toContain("sm:flex-1");
    }
  });

  test("phone row two carries a top divider so stacked stats do not run on", () => {
    const root = footer();
    const cells = Array.from(root.children);
    expect(cells[0]!.className).not.toContain("border-t");
    expect(cells[2]!.className).toContain("border-t");
    expect(cells[2]!.className).toContain("sm:border-t-0");
    expect(cells[3]!.className).toContain("border-t");
  });

  test("does not mask clipped labels with overflow-hidden", () => {
    const root = footer();
    expect(root.className).not.toContain("overflow-hidden");
    expect(root.textContent).toContain("25Δ RR · PUTS RICH");
    expect(root.textContent).toContain("WINGS VS ATM");
    expect(root.textContent).toContain("MAX PAIN ₹");
    expect(screen.getByTestId("rr-value")).toHaveTextContent("-1.8 vp");
  });
});
