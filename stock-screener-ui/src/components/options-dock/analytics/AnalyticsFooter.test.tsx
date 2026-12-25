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
  test("renders no strip at all when there are no metrics", () => {
    render(() => (
      <UIProvider>
        <AnalyticsFooter metrics={[]} testId="test-footer" />
      </UIProvider>
    ));
    expect(screen.queryByTestId("test-footer")).not.toBeInTheDocument();
  });

  test("renders every metric label and value", () => {
    const root = footer();
    expect(root.textContent).toContain("25Δ RR · PUTS RICH");
    expect(root.textContent).toContain("WINGS VS ATM");
    expect(root.textContent).toContain("MAX PAIN ₹");
    expect(screen.getByTestId("rr-value")).toHaveTextContent("-1.8 vp");
  });
});
