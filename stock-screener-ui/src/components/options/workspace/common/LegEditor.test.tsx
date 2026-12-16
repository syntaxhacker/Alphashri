// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import type { OptionLeg } from "@/types/optionsWorkspace";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { OPTIONS_CALL, OPTIONS_PUT } from "@/ui/palette";
import { LegEditor, type LegEditorStore } from "./LegEditor";

afterEach(cleanup);

const EXPIRY = "2026-11-27";

function makeLeg(overrides: Partial<OptionLeg> = {}): OptionLeg {
  return {
    id: "leg-1",
    symbol: "NIFTY",
    expiry: EXPIRY,
    strike: 24800,
    right: "C",
    side: "buy",
    qty: 1,
    entryPrice: 150,
    multiplier: 75,
    ...overrides,
  };
}

function mockStore(): LegEditorStore {
  return {
    updateLeg: vi.fn(),
    removeLeg: vi.fn(),
    addLeg: vi.fn(),
  };
}

function editorProps(store: LegEditorStore, legs: OptionLeg[]) {
  return {
    store,
    legs,
    symbol: "NIFTY",
    expiry: EXPIRY,
    spot: 24850,
    strikes: [24700, 24800, 24900],
    expiries: [EXPIRY, "2026-12-04"],
    lotSize: 75,
    "data-testid": "editor",
  };
}

function renderEditor(store: LegEditorStore, legs: OptionLeg[]) {
  return renderWithProviders(() => <LegEditor {...editorProps(store, legs)} />);
}

function renderControlledEditor(
  store: LegEditorStore,
  legs: OptionLeg[],
  initialId: string | null,
  onSelectLeg: (id: string) => void,
) {
  let select: (id: string | null) => void = () => undefined;
  function Controlled() {
    const [selected, setSelected] = createSignal<string | null>(initialId);
    select = setSelected;
    return (
      <LegEditor
        {...editorProps(store, legs)}
        selectedLegId={selected()}
        onSelectLeg={onSelectLeg}
      />
    );
  }
  return { ...renderWithProviders(() => <Controlled />), select };
}

describe("LegEditor", () => {
  it("adds a default leg from the nearest listed strike", () => {
    const store = mockStore();
    renderEditor(store, []);

    expect(screen.getByTestId("leg-empty")).toHaveTextContent("No legs");
    // n5-legs: empty block is vertically centred in the card's flex-1 scroll
    // body (header/chips stay top) instead of sitting in a top void. Every
    // link of the chain pinned: root definite-height flex column → scroll
    // body flex-1 min-h-0 → wrapper flex-1 + my-auto + centred.
    const emptyWrap = screen.getByTestId("leg-empty").parentElement;
    expect(emptyWrap?.className.split(/\s+/)).toContain("flex-1");
    expect(emptyWrap?.className.split(/\s+/)).toContain("min-h-0");
    expect(emptyWrap?.className.split(/\s+/)).toContain("my-auto");
    expect(emptyWrap?.className.split(/\s+/)).toContain("items-center");
    expect(emptyWrap?.className.split(/\s+/)).toContain("justify-center");
    const scrollBody = emptyWrap?.parentElement;
    expect(scrollBody?.className.split(/\s+/)).toContain("flex-1");
    expect(scrollBody?.className.split(/\s+/)).toContain("min-h-0");
    expect(scrollBody?.className.split(/\s+/)).toContain("flex-col");
    const root = scrollBody?.parentElement;
    expect(root?.className.split(/\s+/)).toContain("h-full");
    expect(root?.className.split(/\s+/)).toContain("flex-1");
    expect(root?.className.split(/\s+/)).toContain("flex-col");
    fireEvent.click(screen.getByTestId("leg-add"));

    expect(store.addLeg).toHaveBeenCalledWith({
      symbol: "NIFTY",
      expiry: EXPIRY,
      strike: 24800,
      right: "C",
      side: "buy",
      qty: 1,
      multiplier: 75,
    });
  });

  it("offers Add leg in the empty state through the same handler as the toolbar Add", () => {
    const store = mockStore();
    renderEditor(store, []);

    const action = screen.getByTestId("workspace-state-action");
    expect(action).toHaveTextContent("Add leg");
    fireEvent.click(action);

    expect(store.addLeg).toHaveBeenCalledTimes(1);
    expect(store.addLeg).toHaveBeenCalledWith({
      symbol: "NIFTY",
      expiry: EXPIRY,
      strike: 24800,
      right: "C",
      side: "buy",
      qty: 1,
      multiplier: 75,
    });
  });

  it("disables Add when there is no strike source instead of adding a strike-0 leg", () => {
    const store = mockStore();
    renderWithProviders(() => (
      <LegEditor store={store} legs={[]} symbol="NIFTY" expiry={EXPIRY} strikes={[]} data-testid="editor" />
    ));

    expect(screen.getByTestId("leg-add")).toBeDisabled();
    fireEvent.click(screen.getByTestId("leg-add"));
    expect(store.addLeg).not.toHaveBeenCalled();
  });

  it("updates side, right, strike and expiry through the store", () => {
    const store = mockStore();
    renderEditor(store, [makeLeg()]);

    fireEvent.click(screen.getByTestId("leg-side-sell"));
    fireEvent.click(screen.getByTestId("leg-right-P"));

    expect(store.updateLeg).toHaveBeenCalledWith("leg-1", { side: "sell" });
    expect(store.updateLeg).toHaveBeenCalledWith("leg-1", { right: "P" });

    const strike = screen.getByTestId("leg-strike").querySelector("select")!;
    fireEvent.input(strike, { target: { value: "24900" } });
    expect(store.updateLeg).toHaveBeenCalledWith("leg-1", { strike: 24900 });

    const expiry = screen.getByTestId("leg-expiry").querySelector("select")!;
    fireEvent.input(expiry, { target: { value: "2026-12-04" } });
    expect(store.updateLeg).toHaveBeenCalledWith("leg-1", { expiry: "2026-12-04" });
  });

  it("steps quantity with a floor of one", () => {
    const store = mockStore();
    renderEditor(store, [makeLeg()]);

    fireEvent.click(screen.getByTestId("leg-qty-inc"));
    expect(store.updateLeg).toHaveBeenCalledWith("leg-1", { qty: 2 });

    fireEvent.click(screen.getByTestId("leg-qty-dec"));
    expect(store.updateLeg).toHaveBeenCalledWith("leg-1", { qty: 1 });
  });

  it("duplicates and removes the selected leg without nesting buttons", () => {
    const store = mockStore();
    renderEditor(store, [makeLeg()]);

    fireEvent.click(screen.getByTestId("leg-chip-leg-1"));
    fireEvent.click(screen.getByTestId("leg-duplicate"));
    expect(store.addLeg).toHaveBeenCalledWith({
      symbol: "NIFTY",
      expiry: EXPIRY,
      strike: 24800,
      right: "C",
      side: "buy",
      qty: 1,
      entryPrice: 150,
      multiplier: 75,
    });

    fireEvent.click(screen.getByTestId("leg-remove"));
    expect(store.removeLeg).toHaveBeenCalledWith("leg-1");
    expect(document.querySelectorAll("button button")).toHaveLength(0);
  });

  it("shows a net debit or credit from available entry prices", () => {
    const store = mockStore();
    renderEditor(store, [makeLeg()]);
    expect(screen.getByTestId("leg-net")).toHaveTextContent("Net debit ₹11,250");
    cleanup();

    renderEditor(mockStore(), [makeLeg(), makeLeg({ id: "leg-2", side: "sell", entryPrice: 200 })]);
    expect(screen.getByTestId("leg-net")).toHaveTextContent("Net credit ₹3,750");
    cleanup();

    renderEditor(mockStore(), [makeLeg({ entryPrice: undefined })]);
    expect(screen.getByTestId("leg-net")).toHaveTextContent("Net —");
  });

  it("exposes keyboard-operable controls with pressed state", () => {
    const store = mockStore();
    renderEditor(store, [makeLeg()]);

    // Icon-only steppers: symbol-only text leaves axe label-content-name-mismatch undeterminable.
    const dec = screen.getByRole("button", { name: "Decrease quantity" });
    const inc = screen.getByRole("button", { name: "Increase quantity" });
    expect(dec.tagName).toBe("BUTTON");
    expect(inc.tagName).toBe("BUTTON");
    expect(dec.querySelector("svg")).not.toBeNull();
    expect(inc.querySelector("svg")).not.toBeNull();
    expect(screen.getByTestId("leg-side-buy")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("leg-side-sell")).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByTestId("leg-side-sell"));
    expect(store.updateLeg).toHaveBeenCalledWith("leg-1", { side: "sell" });
  });

  it("controlled selectedLegId drives the chip and fields and follows prop changes without remounting", () => {
    const store = mockStore();
    const legs = [
      makeLeg(),
      makeLeg({
        id: "leg-2",
        strike: 24900,
        side: "sell",
        right: "P",
        qty: 3,
        expiry: "2026-12-04",
      }),
    ];
    const { select } = renderControlledEditor(store, legs, "leg-2", vi.fn());

    expect(screen.getByTestId("leg-chip-leg-2")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("leg-chip-leg-1")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("leg-strike").querySelector("select")).toHaveValue("24900");
    expect(screen.getByTestId("leg-qty-input-input")).toHaveValue(3);
    expect(screen.getByTestId("leg-expiry").querySelector("select")).toHaveValue("2026-12-04");
    expect(screen.getByTestId("leg-side-sell")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("leg-right-P")).toHaveAttribute("aria-pressed", "true");

    const mounted = screen.getByTestId("editor");
    select("leg-1");

    expect(screen.getByTestId("editor")).toBe(mounted);
    expect(screen.getByTestId("leg-chip-leg-1")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("leg-chip-leg-2")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("leg-strike").querySelector("select")).toHaveValue("24800");
    expect(screen.getByTestId("leg-qty-input-input")).toHaveValue(1);
    expect(screen.getByTestId("leg-expiry").querySelector("select")).toHaveValue(EXPIRY);
    expect(screen.getByTestId("leg-side-buy")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("leg-right-C")).toHaveAttribute("aria-pressed", "true");
  });

  it("chip click notifies the host and moves local fields when the controlled id is unknown", () => {
    const store = mockStore();
    const onSelectLeg = vi.fn();
    renderControlledEditor(
      store,
      [makeLeg(), makeLeg({ id: "leg-2", strike: 24900, qty: 2 })],
      "leg-missing",
      onSelectLeg,
    );

    expect(screen.getByTestId("leg-chip-leg-1")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("leg-chip-leg-2"));

    expect(onSelectLeg).toHaveBeenCalledWith("leg-2");
    expect(screen.getByTestId("leg-chip-leg-2")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("leg-strike").querySelector("select")).toHaveValue("24900");
    expect(screen.getByTestId("leg-qty-input-input")).toHaveValue(2);
  });

  it("keeps uncontrolled chip selection and routes edits to the clicked leg", () => {
    const store = mockStore();
    renderEditor(store, [
      makeLeg(),
      makeLeg({
        id: "leg-2",
        strike: 24900,
        qty: 4,
        side: "sell",
        right: "P",
        expiry: "2026-12-04",
      }),
    ]);

    fireEvent.click(screen.getByTestId("leg-chip-leg-2"));

    expect(screen.getByTestId("leg-chip-leg-2")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("leg-strike").querySelector("select")).toHaveValue("24900");
    expect(screen.getByTestId("leg-qty-input-input")).toHaveValue(4);

    fireEvent.click(screen.getByTestId("leg-side-buy"));
    expect(store.updateLeg).toHaveBeenCalledWith("leg-2", { side: "buy" });
  });

  it("keeps the rail polish: 34px toggles, sm explicit-width inputs, tight sections, per-side chip rail", () => {
    const store = mockStore();
    renderEditor(store, [makeLeg(), makeLeg({ id: "leg-2", side: "sell", strike: 24900 })]);

    const buyChip = screen.getByTestId("leg-chip-leg-1");
    const sellChip = screen.getByTestId("leg-chip-leg-2");
    expect(buyChip).toHaveAttribute("data-side", "buy");
    expect(sellChip).toHaveAttribute("data-side", "sell");
    // Selected-leg indication retained: first leg selected by default.
    expect(buyChip).toHaveAttribute("aria-pressed", "true");
    expect(sellChip).toHaveAttribute("aria-pressed", "false");
    // Buy/sell affordance is a graphic rail in the shared CALL/PUT tokens.
    expect(buyChip.getAttribute("style") ?? "").toContain(OPTIONS_CALL);
    expect(sellChip.getAttribute("style") ?? "").toContain(OPTIONS_PUT);
    // Tight section spacing; chips + controls scroll inside the panel body.
    expect(buyChip.parentElement?.className.split(/\s+/)).toContain("gap-1");
    expect(buyChip.parentElement?.className.split(/\s+/)).toContain("px-2");
    expect(buyChip.parentElement?.parentElement?.className.split(/\s+/)).toContain("overflow-y-auto");
    expect(buyChip.parentElement?.parentElement?.className.split(/\s+/)).toContain("flex-1");
    // Buy/Sell + C/P toggles are the thumb-friendly md step (34px).
    expect(screen.getByTestId("leg-side-buy").className.split(/\s+/)).toContain("h-[34px]");
    expect(screen.getByTestId("leg-right-C").className.split(/\s+/)).toContain("h-[34px]");
    // Net sits inline with the toggles at the label step.
    expect(screen.getByTestId("leg-net").className.split(/\s+/)).toContain("text-ui-label");

    // Inputs are the sm step (30px field box) with their explicit widths kept.
    expect((screen.getByTestId("leg-qty-input-input") as HTMLInputElement).style.height).toBe("30px");
    expect(screen.getByTestId("leg-strike").getAttribute("style") ?? "").toContain("92px");
    expect(screen.getByTestId("leg-expiry").getAttribute("style") ?? "").toContain("116px");
  });
});
