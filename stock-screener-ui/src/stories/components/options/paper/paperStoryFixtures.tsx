import type { JSX } from "solid-js";
import { Box, UIProvider } from "@/ui";
import type { OptionPaperLeg, OptionPaperPosition } from "@/types/optionsPaper";
import type { OrderLegInput } from "@/components/options-paper/optionOrder.spec";
import { resetOptionsPaper } from "@/state/optionsPaper";

/** Dark provider bound; the paper surfaces are dock-width or modal-width. */
export function PaperSpecimen(props: {
  width: number;
  height?: number;
  children: JSX.Element;
}): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        data-testid={`story-paper-canvas-${props.width}`}
        style={{
          width: `${props.width}px`,
          "max-width": "100%",
          "min-width": 0,
          ...(props.height != null ? { height: `${props.height}px` } : {}),
        }}
      >
        {props.children}
      </Box>
    </UIProvider>
  );
}

function leg(id: number, strike: number, action: "BUY" | "SELL", entryPremium: number, markPremium: number): OptionPaperLeg {
  return {
    id,
    positionId: 901,
    action,
    optType: "CE",
    strike,
    lots: 1,
    qty: 75,
    instrumentKey: `NSE_OPTIDX|2026-12-24|${strike}|CE`,
    entryPremium,
    markPremium,
    markTs: null,
    exitPremium: null,
  };
}

/** NIFTY bull call spread: buy 24,350 CE @142.5, sell 24,500 CE @68.2, one lot. */
export function paperPosition(overrides: Partial<OptionPaperPosition> = {}): OptionPaperPosition {
  return {
    id: 901,
    uuid: "story-pos-901",
    userId: 3,
    source: "live",
    status: "open",
    underlying: "NIFTY",
    expiry: "2026-12-24",
    name: "Bull call spread",
    entryTs: "2026-11-27T09:15:00+05:30",
    entrySpot: 24350,
    lots: 1,
    netDebit: 5572.5,
    costsEst: 90,
    maxProfit: 5652.5,
    maxLoss: 5572.5,
    breakevens: [24424.3],
    realizedPnl: 0,
    closeReason: null,
    closedAt: null,
    notes: "",
    comment: "",
    legs: [leg(9011, 24350, "BUY", 142.5, 158.2), leg(9012, 24500, "SELL", 68.2, 54.1)],
    unrealizedPnl: 1177.5,
    totalPnl: 1177.5,
    markSpot: 24380,
    markTs: "2026-11-27T09:45:00+05:30",
    dte: 27,
    createdAt: "2026-11-27T09:15:00+05:30",
    updatedAt: "2026-11-27T09:45:00+05:30",
    ...overrides,
  };
}

/** Four-leg structure: the add-leg ceiling (MAX_LEGS) is reached. */
export function fullPosition(): OptionPaperPosition {
  const base = paperPosition();
  return paperPosition({
    legs: [
      leg(9021, 24250, "BUY", 96.4, 91.9),
      leg(9022, 24350, "BUY", 142.5, 158.2),
      leg(9023, 24500, "SELL", 68.2, 54.1),
      leg(9024, 24600, "SELL", 36.8, 28.4),
    ],
    name: "Iron condor",
    netDebit: base.netDebit,
  });
}

export const STORY_ORDER_LEGS: OrderLegInput[] = [
  { side: "buy", type: "CE", strike: 24350, premium: 142.5, lots: 1, lotSize: 75 },
  { side: "sell", type: "CE", strike: 24500, premium: 68.2, lots: 1, lotSize: 75 },
];

/** Synthetic future at spot: buy 24,350 CE @142.5, sell 24,350 PE @121.3, one lot. */
export const STORY_SYNTHETIC_ORDER_LEGS: OrderLegInput[] = [
  { side: "buy", type: "CE", strike: 24350, premium: 142.5, lots: 1, lotSize: 75 },
  { side: "sell", type: "PE", strike: 24350, premium: 121.3, lots: 1, lotSize: 75 },
];

/**
 * Scope a `window.fetch` stub to the paper positions GET only, so a story
 * mounting `OptionPositionsPanel` (which fetches on mount with no injection
 * point) renders frozen rows instead of calling the API. Every other URL
 * delegates to the real fetch. The shared paper store is reset first so no
 * rows leak between stories.
 */
export function renderWithPaperPositions(
  payload: unknown,
  story: () => HTMLElement,
  status = 200,
): HTMLElement {
  resetOptionsPaper();
  const original = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/options-paper/positions")) {
      return new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }
    return original.call(window, input, init);
  }) as typeof fetch;
  const host = story();
  window.setTimeout(() => {
    window.fetch = original;
  }, 250);
  return host;
}
