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

function footer(list: typeof metrics = metrics) {
  render(() => (
    <UIProvider>
      <AnalyticsFooter metrics={list} testId="test-footer" />
    </UIProvider>
  ));
  return screen.getByTestId("test-footer");
}

describe("AnalyticsFooter", () => {
  test("wraps four metrics into two phone columns but stays one row from sm up", () => {
    const root = footer();
    expect(root.className).toContain("flex-wrap");
    expect(root.className.split(" ")).not.toContain("h-[24px]");
    // Min-height, not fixed: cell content (~28px) must never clip inside a
    // 24px box against an overflow-hidden ancestor.
    expect(root.className).toContain("sm:min-h-[24px]");
    expect(root.className.split(" ")).not.toContain("sm:h-[24px]");
    // 6px clearance below the glyphs inside the panel: the band used to sit
    // flush at the panel bottom edge and read as sliced (M1 round 2).
    expect(root.className).toContain("pb-1.5");
    expect(root.children).toHaveLength(4);
    for (const child of Array.from(root.children)) {
      expect(child.className).toContain("w-1/2");
      expect(child.className).toContain("sm:flex-1");
    }
  });

  test("spans the last cell full-width on phones for odd metric counts", () => {
    const root = footer(metrics.slice(0, 3));
    expect(root.children).toHaveLength(3);
    expect(root.children[0].className).toContain("w-1/2");
    expect(root.children[1].className).toContain("w-1/2");
    // A stranded half-width orphan reads as a broken strip; the odd cell
    // takes the full row instead and keeps flex-1 from sm up.
    expect(root.children[2].className).toContain("w-full");
    expect(root.children[2].className).not.toContain("w-1/2");
    expect(root.children[2].className).toContain("sm:flex-1");
  });

  test("renders no strip at all when there are no metrics", () => {
    render(() => (
      <UIProvider>
        <AnalyticsFooter metrics={[]} testId="test-footer" />
      </UIProvider>
    ));
    expect(screen.queryByTestId("test-footer")).not.toBeInTheDocument();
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
