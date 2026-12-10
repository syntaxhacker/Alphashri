// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { createOptionsWorkspace, type OptionsWorkspaceStore } from "@/state/optionsWorkspace";
import { formatCurrencyCompact } from "@/utils/ui-helpers";
import type { PaperOrderRequest } from "@/components/options-paper/optionOrder.spec";
import type { OptionLeg } from "@/types/optionsWorkspace";
import { OrderTicket } from "./OrderTicket";
import * as palette from "@/ui/palette";

afterEach(cleanup);

function store(withLegs = true): OptionsWorkspaceStore {
  return createOptionsWorkspace({
    urlEncoded: null,
    persist: false,
    initialState: {
      strategy: {
        id: "ticket-test",
        name: "Bull call spread",
        underlying: "RELIANCE",
        legs: withLegs
          ? [
              {
                id: "leg-buy",
                symbol: "RELIANCE",
                expiry: "2026-11-26",
                strike: 1420,
                right: "C",
                side: "buy",
                qty: 1,
                entryPrice: 12.5,
                multiplier: 1,
              },
              {
                id: "leg-sell",
                symbol: "RELIANCE",
                expiry: "2026-11-26",
                strike: 1450,
                right: "C",
                side: "sell",
                qty: 1,
                entryPrice: 6.2,
                multiplier: 1,
              },
            ]
          : [],
      },
      view: "build",
      chart: "payoff",
      whatIf: { dteDays: 30, ivPct: 15, rangePct: 10 },
      selection: {},
    },
  });
}

function ticketLeg(patch: Pick<OptionLeg, "id" | "strike" | "right" | "side"> & Partial<OptionLeg>): OptionLeg {
  return { symbol: "RELIANCE", expiry: "2026-11-26", qty: 1, entryPrice: 10, multiplier: 1, ...patch };
}

function storeWithLegs(name: string, legs: OptionLeg[]): OptionsWorkspaceStore {
  return createOptionsWorkspace({
    urlEncoded: null,
    persist: false,
    initialState: {
      ...store().state(),
      strategy: { id: name, name, underlying: "RELIANCE", legs },
    },
  });
}

function renderTicket(props: { store?: OptionsWorkspaceStore; onSubmit?: (r: PaperOrderRequest) => void } = {}) {
  return renderWithProviders(() => (
    <OrderTicket store={props.store ?? store()} onSubmit={props.onSubmit} />
  ));
}

const BANNED = ["w-screen", "min-w-screen", "100vw", "overflow-x-scroll"];

describe("OrderTicket", () => {
  it("estimates net debit and costs with slippage from the store legs", () => {
    renderTicket();
    expect(screen.getByTestId("order-ticket-legs")).toBeInTheDocument();
    expect(screen.getByTestId("order-estimate")).toHaveTextContent("NET DEBIT");
    // 75 × (12.5 − 6.2) = 472.5; costs = 2 × 30 + 75 × 6.2 × 0.0015.
    expect(screen.getByTestId("order-estimate")).toHaveTextContent(
      formatCurrencyCompact(472.5),
    );
    expect(screen.getByTestId("order-costs")).toHaveTextContent(
      formatCurrencyCompact(60 + 465 * 0.0015),
    );
    // A short call bracketed by a lower long call is a defined-risk spread:
    // no naked-short margin warning may fire for it.
    expect(screen.queryByTestId("order-margin-warning")).not.toBeInTheDocument();

    fireEvent.input(screen.getByTestId("order-slippage-input"), { target: { value: "2" } });
    // Two ticks at 0.05: buys pay 12.6, sells receive 6.1 → 75 × 6.5 = 487.5.
    expect(screen.getByTestId("order-estimate")).toHaveTextContent(
      formatCurrencyCompact(487.5),
    );
  });

  it("uses adverse-side prices in bid-ask mode and the midpoint in mid mode", () => {
    const quotes = {
      "leg-buy": { bid: 12, ask: 14, ltp: 12.5 },
      "leg-sell": { bid: 5, ask: 7, ltp: 6.2 },
    };
    renderWithProviders(() => <OrderTicket store={store()} quotes={quotes} />);

    expect(screen.getByTestId("order-leg-price-leg-buy")).toHaveTextContent("12.50");
    const mode = () => within(screen.getByTestId("order-price-mode")).getByRole("combobox");
    fireEvent.input(mode(), { target: { value: "bid-ask" } });
    expect(screen.getByTestId("order-leg-price-leg-buy")).toHaveTextContent("14.00");
    expect(screen.getByTestId("order-leg-price-leg-sell")).toHaveTextContent("5.00");

    fireEvent.input(mode(), { target: { value: "mid" } });
    expect(screen.getByTestId("order-leg-price-leg-buy")).toHaveTextContent("13.00");
  });

  it("hands a validated request to onSubmit without recording a fill", () => {
    const onSubmit = vi.fn();
    renderTicket({ onSubmit });

    fireEvent.input(screen.getByTestId("order-lots-input"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("order-submit"));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      underlying: "RELIANCE",
      expiry: "2026-11-26",
      source: "live",
      slippageTicks: 0,
      legs: [
        { action: "BUY", opt: "CE", strike: 1420, premium: 12.5, lots: 2 },
        { action: "SELL", opt: "CE", strike: 1450, premium: 6.2, lots: 2 },
      ],
    });
  });

  it("shows one empty line and keeps submit disabled with no legs", () => {
    const onSubmit = vi.fn();
    renderTicket({ store: store(false), onSubmit });

    expect(screen.getByTestId("order-ticket-empty")).toHaveTextContent("No legs");
    expect(screen.getByTestId("order-submit")).toBeDisabled();
    fireEvent.click(screen.getByTestId("order-submit"));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps a blocked submit visually inert and described by the reason", () => {
    renderTicket({ store: store(false), onSubmit: vi.fn() });

    const submit = screen.getByTestId("order-submit");
    expect(submit).toBeDisabled();
    // A blocked primary must not keep the saturated filled treatment.
    expect(submit.className).toContain("bg-transparent");
    expect(submit).toHaveAttribute("aria-describedby", "order-ticket-empty-message");
    expect(document.getElementById("order-ticket-empty-message")).toHaveTextContent("No legs");
  });

  it("shows the naked-short margin warning only when a short has no long cover", () => {
    const naked = createOptionsWorkspace({
      urlEncoded: null,
      persist: false,
      initialState: {
        ...store().state(),
        strategy: {
          id: "naked",
          name: "Short call",
          underlying: "RELIANCE",
          legs: [
            {
              id: "leg-sell",
              symbol: "RELIANCE",
              expiry: "2026-11-26",
              strike: 1450,
              right: "C",
              side: "sell",
              qty: 1,
              entryPrice: 6.2,
              multiplier: 1,
            },
          ],
        },
      },
    });
    renderWithProviders(() => <OrderTicket store={naked} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("order-margin-warning")).toHaveTextContent("Margin required");
  });

  it("paints NET CREDIT in the profit token and NET DEBIT in the accent token (mirrors LegEditor net)", () => {
    // Credit spread: sold premium exceeds paid → negative debit → NET CREDIT.
    // Same sign→colour mapping as LegEditor's inline net (credit green).
    const credit = storeWithLegs("Bull put credit spread", [
      ticketLeg({ id: "leg-sell", strike: 1450, right: "P", side: "sell", entryPrice: 6.2 }),
      ticketLeg({ id: "leg-buy", strike: 1420, right: "P", side: "buy", entryPrice: 2.1 }),
    ]);
    renderWithProviders(() => <OrderTicket store={credit} onSubmit={vi.fn()} />);
    const creditEstimate = screen.getByTestId("order-estimate");
    expect(creditEstimate).toHaveTextContent("NET CREDIT");
    expect(creditEstimate.getAttribute("style") ?? "").toContain(palette.OPTIONS_PROFIT);
    cleanup();

    renderTicket({ onSubmit: vi.fn() });
    const debitEstimate = screen.getByTestId("order-estimate");
    expect(debitEstimate).toHaveTextContent("NET DEBIT");
    expect(debitEstimate.getAttribute("style") ?? "").toContain(palette.OPTIONS_ACCENT);
  });

  it("shows no margin warning for a bull-put credit spread", () => {
    const credit = storeWithLegs("Bull put credit spread", [
      ticketLeg({ id: "leg-sell", strike: 1450, right: "P", side: "sell", entryPrice: 6.2 }),
      ticketLeg({ id: "leg-buy", strike: 1420, right: "P", side: "buy", entryPrice: 2.1 }),
    ]);
    renderWithProviders(() => <OrderTicket store={credit} onSubmit={vi.fn()} />);
    expect(screen.queryByTestId("order-margin-warning")).not.toBeInTheDocument();
  });

  it("shows no margin warning for a bear-call credit spread", () => {
    const credit = storeWithLegs("Bear call credit spread", [
      ticketLeg({ id: "leg-sell", strike: 1420, right: "C", side: "sell", entryPrice: 6.2 }),
      ticketLeg({ id: "leg-buy", strike: 1450, right: "C", side: "buy", entryPrice: 2.1 }),
    ]);
    renderWithProviders(() => <OrderTicket store={credit} onSubmit={vi.fn()} />);
    expect(screen.queryByTestId("order-margin-warning")).not.toBeInTheDocument();
  });

  it("shows the margin warning for a long synthetic future", () => {
    const synthetic = storeWithLegs("Long synthetic future", [
      ticketLeg({ id: "leg-buy", strike: 1450, right: "C", side: "buy", entryPrice: 12.5 }),
      ticketLeg({ id: "leg-sell", strike: 1450, right: "P", side: "sell", entryPrice: 6.2 }),
    ]);
    renderWithProviders(() => <OrderTicket store={synthetic} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("order-margin-warning")).toHaveTextContent("Margin required");
    expect(screen.getByTestId("order-margin-warning")).toHaveTextContent("1 SELL leg is not defined-risk");
  });

  it("disables submit and names the missing expiry instead of leaving a stale error", () => {
    const noExpiry = createOptionsWorkspace({
      urlEncoded: null,
      persist: false,
      initialState: {
        ...store().state(),
        strategy: {
          id: "no-expiry",
          name: "Missing expiry",
          underlying: "RELIANCE",
          legs: [
            {
              id: "leg-buy",
              symbol: "RELIANCE",
              expiry: "",
              strike: 1420,
              right: "C",
              side: "buy",
              qty: 1,
              entryPrice: 12.5,
              multiplier: 1,
            },
          ],
        },
      },
    });
    renderWithProviders(() => <OrderTicket store={noExpiry} onSubmit={vi.fn()} />);
    expect(screen.getByTestId("order-submit")).toBeDisabled();
    expect(screen.getByTestId("order-blocked-hint")).toHaveTextContent(/expiry/i);
    expect(screen.queryByTestId("order-ticket-error")).not.toBeInTheDocument();
  });

  it("surfaces a rejected submission without disabling the ticket permanently", async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error("Order rejected"));
    renderTicket({ onSubmit });

    fireEvent.click(screen.getByTestId("order-submit"));
    const error = await screen.findByTestId("order-ticket-error");
    expect(error).toHaveTextContent("Order rejected");
    expect(screen.getByTestId("order-submit")).not.toBeDisabled();
  });

  it("retries a rejected submission from the error state's Retry action", async () => {
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error("Order rejected")).mockResolvedValueOnce(undefined);
    renderTicket({ onSubmit });

    fireEvent.click(screen.getByTestId("order-submit"));
    const error = await screen.findByTestId("order-ticket-error");
    expect(error).toHaveTextContent("Order rejected");

    const retry = within(error).getByTestId("workspace-state-action");
    expect(retry).toHaveTextContent("Retry");
    fireEvent.click(retry);

    await waitFor(() => expect(screen.queryByTestId("order-ticket-error")).not.toBeInTheDocument());
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("respects per-leg qty when estimating and submitting a ratio strategy", () => {
    const ratioStore = createOptionsWorkspace({
      urlEncoded: null,
      persist: false,
      initialState: {
        ...store().state(),
        strategy: {
          id: "ratio",
          name: "Backspread",
          underlying: "NIFTY",
          legs: [
            {
              id: "leg-1",
              symbol: "NIFTY",
              expiry: "2026-11-26",
              strike: 24000,
              right: "C",
              side: "buy",
              qty: 1,
              entryPrice: 120,
              multiplier: 1,
            },
            {
              id: "leg-2",
              symbol: "NIFTY",
              expiry: "2026-11-26",
              strike: 24400,
              right: "C",
              side: "sell",
              qty: 2,
              entryPrice: 40,
              multiplier: 1,
            },
          ],
        },
      },
    });
    const onSubmit = vi.fn();
    renderWithProviders(() => <OrderTicket store={ratioStore} onSubmit={onSubmit} />);

    // 75 × (120 − 2 × 40) = 3000 debit; the sold leg is two contracts.
    expect(screen.getByTestId("order-estimate")).toHaveTextContent(formatCurrencyCompact(3000));
    fireEvent.click(screen.getByTestId("order-submit"));
    expect(onSubmit.mock.calls[0][0].legs.map((leg: { lots: number }) => leg.lots)).toEqual([1, 2]);
  });

  it("keeps the rail rhythm: gap-2 sections, py-1 leg rows, pinned full-width md submit", () => {
    renderTicket({ onSubmit: vi.fn() });

    const controls = screen.getByTestId("order-ticket-controls");
    expect(controls.parentElement?.className.split(/\s+/)).toContain("gap-2");
    expect(controls.parentElement?.className.split(/\s+/)).toContain("h-full");
    // Legs scroll internally; NET + submit stay pinned in the footer block.
    expect(screen.getByTestId("order-ticket-legs-scroll").className.split(/\s+/)).toContain("overflow-y-auto");
    expect(screen.getByTestId("order-ticket-legs-scroll").className.split(/\s+/)).toContain("flex-1");

    const buyRow = screen.getByTestId("order-leg-leg-buy");
    expect(buyRow.className.split(/\s+/)).toContain("py-1");
    expect(buyRow.className.split(/\s+/)).not.toContain("py-2");
    expect(buyRow).toHaveTextContent("BUY");
    expect(screen.getByTestId("order-leg-leg-sell")).toHaveTextContent("SELL");

    expect(screen.getByTestId("order-estimate").className.split(/\s+/)).toContain("text-ui-title");

    const submit = screen.getByTestId("order-submit");
    expect(submit.className.split(/\s+/)).toContain("w-full");
    expect(submit.className.split(/\s+/)).toContain("h-[34px]");
    expect(submit.parentElement?.className.split(/\s+/)).toContain("shrink-0");
    expect(submit.parentElement?.className.split(/\s+/)).toContain("border-t");
  });

  it.each([1600, 390])("keeps a single no-overflow class contract at %ipx", (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const { container } = renderTicket();
    const root = screen.getByTestId("workspace-order-ticket");
    const controls = screen.getByTestId("order-ticket-controls");

    expect(root.className).toContain("min-h-0");
    expect(root.className).toContain("min-w-0");
    expect(controls.className).toContain("min-w-0");
    for (const node of Array.from(container.querySelectorAll("*"))) {
      const cls = node.getAttribute("class") ?? "";
      for (const banned of BANNED) expect(cls, `<${node.tagName} class="${cls}">`).not.toContain(banned);
    }
  });
});
