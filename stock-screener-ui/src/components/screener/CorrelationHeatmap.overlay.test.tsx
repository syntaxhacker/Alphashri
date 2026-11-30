// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { JSX } from "solid-js";
import { CorrelationHeatmap } from "../common/CorrelationHeatmap";

function overlayParent(message: string): HTMLElement | null {
  let node = screen.getByText(message).parentElement;
  while (node && window.getComputedStyle(node).position !== "absolute") {
    node = node.parentElement;
  }
  return node?.parentElement ?? null;
}

function renderHeatmap(jsx: JSX.Element) {
  return render(() => <UIProvider>{jsx}</UIProvider>);
}

describe("CorrelationHeatmap overlay containing block", () => {
  afterEach(() => cleanup());

  test("loading spinner is anchored inside the matrix panel", () => {
    renderHeatmap(<CorrelationHeatmap matrix={[]} symbols={[]} isLoading />);
    const panel = overlayParent("Loading correlation data...");
    expect(panel).not.toBeNull();
    expect(window.getComputedStyle(panel!).position).toBe("relative");
  });

  test("empty message is anchored inside the matrix panel", () => {
    renderHeatmap(<CorrelationHeatmap matrix={[]} symbols={[]} />);
    const panel = overlayParent("No correlation data available");
    expect(panel).not.toBeNull();
    expect(window.getComputedStyle(panel!).position).toBe("relative");
  });
});
