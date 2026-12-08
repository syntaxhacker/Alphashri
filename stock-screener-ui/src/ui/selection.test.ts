// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  FOCUS_RING,
  FOCUS_RING_INSET,
  selectedEdge,
  selectedPaint,
  selectedState,
  selectionTone,
  type SelectionTone,
} from "./selection";

const TONES: SelectionTone[] = ["primary", "positive", "negative", "warning", "info", "muted"];

describe("selection language", () => {
  it("maps colour aliases to six semantic tones and defaults to primary", () => {
    expect(selectionTone("success")).toBe("positive");
    expect(selectionTone("error")).toBe("negative");
    expect(selectionTone("danger")).toBe("negative");
    expect(selectionTone("warning")).toBe("warning");
    expect(selectionTone("info")).toBe("info");
    expect(selectionTone("secondary")).toBe("muted");
    expect(selectionTone("primary")).toBe("primary");
    expect(selectionTone(undefined)).toBe("primary");
    expect(selectionTone("unmapped")).toBe("primary");
  });

  it("paints every tone with the same wash + ink shape", () => {
    for (const tone of TONES) {
      const paint = selectedPaint(tone);
      expect(paint, tone).toMatch(/\bbg-fin-[a-z-]+\/12\b/);
      expect(paint, tone).toMatch(/\btext-fin-[a-z-]+\b/);
      expect(paint, tone).not.toMatch(/border-|ring-|focus-visible|#[0-9a-f]{3,8}/i);
    }
  });

  it("gives every tone the same subtle edge, with a strong variant for structural rules", () => {
    for (const tone of TONES) {
      expect(selectedEdge(tone), tone).toMatch(/\bborder-fin-[a-z-]+\/40\b/);
      expect(selectedEdge(tone, "strong"), tone).toMatch(/\bborder-fin-[a-z-]+\b/);
      expect(selectedEdge(tone, "strong"), tone).not.toContain("/40");
    }
  });

  it("keeps hover and press in the selected hue, never the focus ring", () => {
    const state = selectedState();
    expect(state).toContain("bg-fin-primary/12");
    expect(state).toContain("border-fin-primary/40");
    expect(state).toContain("enabled:hover:bg-fin-primary/20");
    expect(state).toContain("enabled:active:bg-fin-primary/25");
    expect(state).not.toMatch(/ring-|focus-visible/);
  });

  it("has one offset focus ring built from STATE_FOCUS", () => {
    expect(FOCUS_RING).toContain("focus-visible:outline-none");
    expect(FOCUS_RING).toContain("focus-visible:ring-2");
    expect(FOCUS_RING).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(FOCUS_RING).toContain("focus-visible:ring-offset-2");
    expect(FOCUS_RING).toContain("focus-visible:ring-offset-fin-bg");
    expect(FOCUS_RING).not.toMatch(/\bbg-fin-|\btext-fin-|\bborder-fin-/);
  });

  it("keeps the inset variant the same ring, only moved inside a clipping box", () => {
    expect(FOCUS_RING_INSET).toContain("focus-visible:outline-none");
    expect(FOCUS_RING_INSET).toContain("focus-visible:ring-2");
    expect(FOCUS_RING_INSET).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(FOCUS_RING_INSET).toContain("focus-visible:ring-inset");
    expect(FOCUS_RING_INSET).not.toMatch(/\bbg-fin-|\btext-fin-|\bborder-fin-/);
  });

  it("never lets selected and focus share a visual", () => {
    expect(selectedState()).not.toBe(FOCUS_RING);
    expect(selectedState()).not.toContain("ring");
    expect(FOCUS_RING).not.toContain("bg-fin-primary");
  });
});
