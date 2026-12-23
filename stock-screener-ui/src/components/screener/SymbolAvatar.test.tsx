// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { createSignal } from "solid-js";
import type { JSX } from "solid-js";

import { contrastRatio } from "@/utils/contrast";
import { SymbolAvatar } from "./SymbolAvatar";

const renderWithProvider = (ui: JSX.Element) => render(() => <UIProvider>{ui}</UIProvider>);

describe("SymbolAvatar", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders the logo image when a logo is provided", () => {
    renderWithProvider(<SymbolAvatar symbol="INDIAGLYCO" logo="https://example.com/logo.svg" />);
    const avatar = screen.getByTestId("symbol-avatar");
    expect(avatar).toHaveAttribute("data-symbol", "INDIAGLYCO");
    const img = avatar.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("alt", "INDIAGLYCO");
    expect(img).toHaveAttribute("src", "https://example.com/logo.svg");
  });

  it("falls back to initials when logo is null", () => {
    renderWithProvider(<SymbolAvatar symbol="RELIANCE" logo={null} />);
    const avatar = screen.getByTestId("symbol-avatar");
    expect(avatar).toHaveAttribute("data-fallback", "initials");
    expect(avatar).toHaveTextContent("RE");
    expect(avatar.querySelector("img")).toBeNull();
  });

  it("falls back to initials when the logo image errors", () => {
    renderWithProvider(<SymbolAvatar symbol="INFY" logo="https://example.com/broken.svg" />);
    const avatar = screen.getByTestId("symbol-avatar");
    const img = avatar.querySelector("img");
    expect(img).not.toBeNull();
    fireEvent.error(img as Element);
    expect(screen.getByTestId("symbol-avatar")).toHaveAttribute("data-fallback", "initials");
    expect(screen.getByTestId("symbol-avatar")).toHaveTextContent("IN");
    expect(screen.getByTestId("symbol-avatar").querySelector("img")).toBeNull();
  });

  it("initials text clears 4.5:1 on every avatar tint (axe color-contrast)", () => {
    // One symbol per tint bucket (hash % 6): TCS/ONGC/COALINDIA/RELIANCE/
    // INFY/HDFCBANK cover all six. RELIANCE (ORANGE5) was axe-flagged at
    // 3.12:1 with the old off-white initials ink.
    for (const symbol of ["TCS", "ONGC", "COALINDIA", "RELIANCE", "INFY", "HDFCBANK"]) {
      cleanup();
      renderWithProvider(<SymbolAvatar symbol={symbol} logo={null} />);
      const avatar = screen.getByTestId("symbol-avatar");
      const span = avatar.querySelector("span")!;
      expect(contrastRatio(span.style.color, avatar.style.backgroundColor), symbol).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the logo image node across a same-symbol re-render (no re-fetch)", () => {
    const [name, setName] = createSignal("Reliance");
    renderWithProvider(
      <SymbolAvatar symbol="RELIANCE" name={name()} logo="https://example.com/logo.svg" />,
    );
    const img = screen.getByTestId("symbol-avatar").querySelector("img")!;
    setName("Reliance Industries");
    // The src is unchanged, so the browser keeps the decoded logo: no new
    // <img> element and no second network request per row tick.
    expect(screen.getByTestId("symbol-avatar").querySelector("img")).toBe(img);
    expect(img).toHaveAttribute("src", "https://example.com/logo.svg");
  });

  it("respects the size prop", () => {
    renderWithProvider(<SymbolAvatar symbol="TCS" logo={null} size={32} />);
    const avatar = screen.getByTestId("symbol-avatar");
    expect(avatar.style.width).toBe("32px");
    expect(avatar.style.height).toBe("32px");
  });
});
