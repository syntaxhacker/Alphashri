import { createMemo, createSignal, For, Show } from "solid-js";
import { Box, Button, NumberInput, Select, Text, ToolbarRow } from "@/ui";
import {
  OPTIONS_ACCENT,
  OPTIONS_BORDER,
  OPTIONS_CALL,
  OPTIONS_MUTED,
  OPTIONS_PROFIT,
  OPTIONS_PUT,
  OPTIONS_TEXT,
  OPTIONS_WARN,
} from "@/ui/palette";
import { optionsWorkspace, type OptionsWorkspaceStore } from "@/state/optionsWorkspace";
import type { OptionLeg } from "@/types/optionsWorkspace";
import {
  buildOrderRequest,
  validateOrderRequest,
  type OrderLegInput,
  type PaperOrderRequest,
} from "@/components/options-paper/optionOrder.spec";
import { formatCurrencyCompact } from "@/utils/ui-helpers";
import { uncoveredShortCount } from "@/utils/optionsRisk";
import { WorkspacePanel } from "../common/WorkspacePanel";
import { WorkspaceState } from "../common/WorkspaceState";

/** Brokerage per order and STT on sold premium: estimate only, not the booked cost. */
const BROKERAGE_PER_ORDER = 30;
const STT_SELL_RATE = 0.0015;
const DEFAULT_LOT_SIZE = 75;
const DEFAULT_TICK_SIZE = 0.05;

export type OrderPriceMode = "ltp" | "mid" | "bid-ask";

const PRICE_MODES = [
  { value: "ltp", label: "LTP" },
  { value: "mid", label: "MID" },
  { value: "bid-ask", label: "BID/ASK" },
] as const;

/** Chain quotes for a leg, keyed by the leg id in the workspace store. */
export interface OrderQuote {
  ltp?: number | null;
  bid?: number | null;
  ask?: number | null;
  lotSize?: number;
}

export interface OrderTicketProps {
  /** Defaults to the single app-wide workspace store. */
  store?: OptionsWorkspaceStore;
  quotes?: Readonly<Record<string, OrderQuote>>;
  tickSize?: number;
  onSubmit?: (request: PaperOrderRequest) => void | Promise<void>;
  "data-testid"?: string;
  className?: string;
}

function positive(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rightLabel(right: OptionLeg["right"]): "CE" | "PE" {
  return right === "P" ? "PE" : "CE";
}

/** Round before compacting so binary drift (6.5 → 6.4999…) cannot flip ₹. */
function inr(value: number): string {
  return formatCurrencyCompact(Math.round(Math.abs(value) * 100) / 100);
}

/**
 * Paper order ticket over the canonical strategy legs. It estimates from the
 * selected quote mode and hands a validated request to the host; it never posts
 * or records a fill itself.
 */
export function OrderTicket(props: OrderTicketProps) {
  const [mode, setMode] = createSignal<OrderPriceMode>("ltp");
  const [lots, setLots] = createSignal(1);
  const [slippage, setSlippage] = createSignal(0);
  const [submitting, setSubmitting] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const store = () => props.store ?? optionsWorkspace;
  const strategy = createMemo(() => store().state().strategy);
  const legs = createMemo(() => strategy().legs);
  const lotSize = (leg: { id: string }) => positive(props.quotes?.[leg.id]?.lotSize) ?? DEFAULT_LOT_SIZE;
  const tickSize = () => positive(props.tickSize) ?? DEFAULT_TICK_SIZE;

  /** Adverse-side premium for one leg; falls back to LTP/entry, never to a fabricated price. */
  const premium = (leg: OptionLeg): number => {
    const quote = props.quotes?.[leg.id];
    const ltp = positive(quote?.ltp) ?? positive(leg.entryPrice) ?? 0;
    const bid = positive(quote?.bid);
    const ask = positive(quote?.ask);
    let base = ltp;
    if (mode() === "mid" && bid !== null && ask !== null) base = (bid + ask) / 2;
    if (mode() === "bid-ask") {
      const sidePrice = leg.side === "sell" ? bid : ask;
      if (sidePrice !== null) base = sidePrice;
    }
    const slip = slippage() * tickSize() * (leg.side === "sell" ? -1 : 1);
    return Math.max(0, base + slip);
  };

  const quoteLabel = (leg: OptionLeg): string => {
    const quote = props.quotes?.[leg.id];
    if (mode() !== "bid-ask" || !quote) return premium(leg).toFixed(2);
    const bid = positive(quote.bid);
    const ask = positive(quote.ask);
    if (bid === null || ask === null) return premium(leg).toFixed(2);
    return `${bid.toFixed(2)} / ${ask.toFixed(2)} → ${premium(leg).toFixed(2)}`;
  };

  /**
   * Shared structural rule (see optionsRisk): a same-right long caps the tail
   * on either side of the short, so credit verticals whose long sits beyond
   * the short are covered exactly like debit verticals.
   */
  const uncoveredShorts = createMemo(() => uncoveredShortCount(legs()));

  /** Ticket lots scale every leg; a leg's own qty keeps ratio strategies honest. */
  const legLots = (leg: OptionLeg): number =>
    Math.max(1, Math.floor(lots())) * Math.max(1, Math.floor(leg.qty || 1));

  const estimate = createMemo(() => {
    let debit = 0;
    let soldPremium = 0;
    for (const leg of legs()) {
      const units = legLots(leg) * lotSize(leg);
      const value = units * premium(leg);
      if (leg.side === "sell") {
        debit -= value;
        soldPremium += value;
      } else {
        debit += value;
      }
    }
    return {
      debit,
      costs: legs().length * BROKERAGE_PER_ORDER + soldPremium * STT_SELL_RATE,
    };
  });

  const makeRequest = (): PaperOrderRequest => {
    const base = buildOrderRequest({
      symbol: strategy().underlying,
      expiry: legs()[0]?.expiry ?? "",
      legs: legs().map<OrderLegInput>((leg) => ({
        side: leg.side,
        type: rightLabel(leg.right),
        strike: leg.strike,
        premium: premium(leg),
        lots: 1,
        lotSize: lotSize(leg),
      })),
      source: "live",
      slippageTicks: Math.max(0, Math.floor(slippage())),
      name: strategy().name,
    });
    // buildOrderRequest broadcasts one global lots to every leg; restore each
    // leg's own qty so a ratio strategy submits the same structure it previews.
    return {
      ...base,
      legs: base.legs.map((leg, index) => ({ ...leg, lots: legLots(legs()[index]) })),
    };
  };

  /** Mirrors the submit guard so an invalid ticket cannot be fired at all. */
  const requestProblems = createMemo(() => validateOrderRequest(makeRequest()));
  const blocked = createMemo(() => submitting() || !props.onSubmit || requestProblems().length > 0);
  /** The reason a submit is inert, announced with the button itself. */
  const blockedHintId = createMemo(() =>
    legs().length === 0 ? "order-ticket-empty-message" : requestProblems().length > 0 ? "order-blocked-hint" : undefined,
  );

  const submit = async () => {
    if (submitting()) return;
    const request = makeRequest();
    const problems = validateOrderRequest(request);
    if (problems.length > 0) {
      setError(problems.join(" · "));
      return;
    }
    if (!props.onSubmit) {
      setError("Order routing is not connected.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await props.onSubmit(request);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <WorkspacePanel
      title="Order"
      kicker={strategy().name}
      data-testid={props["data-testid"] ?? "workspace-order-ticket"}
      className={`min-h-0 min-w-0 ${props.className ?? ""}`}
      actions={
        <Text component="span" size="xs" c={OPTIONS_MUTED} className="uppercase">
          Paper · no real funds
        </Text>
      }
    >
      <Box className="flex h-full min-h-0 min-w-0 flex-col gap-2">
        <ToolbarRow gap={8} data-testid="order-ticket-controls" className="min-w-0 shrink-0">
          <Box className="flex min-w-0 flex-[1.25] items-center gap-1">
            <Text component="span" size="xs" c={OPTIONS_MUTED} className="shrink-0">
              Price
            </Text>
            <Box className="min-w-0 flex-1">
              <Select
                size="sm"
                w="100%"
                data={PRICE_MODES.map((entry) => ({ value: entry.value, label: entry.label }))}
                value={mode()}
                onChange={(value) => setMode(value === "mid" || value === "bid-ask" ? value : "ltp")}
                disabled={submitting()}
                data-testid="order-price-mode"
                aria-label="Price mode"
              />
            </Box>
          </Box>
          <Box className="flex min-w-0 flex-1 items-center gap-1">
            <Text component="span" size="xs" c={OPTIONS_MUTED} className="shrink-0">
              Lots
            </Text>
            <Box className="min-w-0 flex-1">
              <NumberInput
                size="sm"
                w="100%"
                min={1}
                hideControls
                value={lots()}
                onChange={(value) => setLots(typeof value === "number" && value >= 1 ? Math.floor(value) : 1)}
                disabled={submitting()}
                data-testid="order-lots"
                aria-label="Lots"
              />
            </Box>
          </Box>
          <Box className="flex min-w-0 flex-1 items-center gap-1">
            <Text component="span" size="xs" c={OPTIONS_MUTED} className="shrink-0">
              Slip
            </Text>
            <Box className="min-w-0 flex-1">
              <NumberInput
                size="sm"
                w="100%"
                min={0}
                hideControls
                value={slippage()}
                onChange={(value) => setSlippage(typeof value === "number" && value >= 0 ? Math.floor(value) : 0)}
                disabled={submitting()}
                data-testid="order-slippage"
                aria-label="Slippage ticks"
              />
            </Box>
          </Box>
        </ToolbarRow>

        <Box data-testid="order-ticket-legs-scroll" className="min-h-0 flex-1 overflow-y-auto">
        <Show
          when={legs().length > 0}
          fallback={
            <WorkspaceState kind="empty" message="No legs — build a strategy first." id="order-ticket-empty-message" data-testid="order-ticket-empty" />
          }
        >
          <Box className="flex min-w-0 flex-col" data-testid="order-ticket-legs">
            <For each={legs()}>
              {(leg) => (
                <ToolbarRow
                  gap={8}
                  data-side={leg.side}
                  data-testid={`order-leg-${leg.id}`}
                  className="min-w-0 border-b py-1 last:border-b-0"
                  style={{ "border-color": OPTIONS_BORDER }}
                >
                  <Text
                    component="span"
                    size="xs"
                    fw={700}
                    c={leg.side === "sell" ? OPTIONS_PUT : OPTIONS_CALL}
                    className="shrink-0 font-mono"
                  >
                    {leg.side === "sell" ? "SELL" : "BUY"}
                  </Text>
                  <Text component="span" size="xs" c={OPTIONS_TEXT} className="shrink-0 font-mono tabular-nums">
                    {rightLabel(leg.right)} {leg.strike.toLocaleString("en-IN")}
                  </Text>
                  <Text
                    component="span"
                    size="md"
                    c={OPTIONS_TEXT}
                    className="min-w-0 flex-1 truncate text-right font-mono tabular-nums text-ui-label"
                    data-testid={`order-leg-price-${leg.id}`}
                  >
                    {quoteLabel(leg)} × {leg.qty}
                  </Text>
                </ToolbarRow>
              )}
            </For>
          </Box>
        </Show>
        </Box>

        <Box
          className="flex shrink-0 flex-col gap-1.5 border-t pt-2"
          style={{ "border-color": OPTIONS_BORDER }}
        >
        <ToolbarRow gap={8} data-testid="order-ticket-summary" className="min-w-0 wrap">
          <Text
            component="span"
            fw="semibold"
            size="md"
            c={estimate().debit < 0 ? OPTIONS_PROFIT : OPTIONS_ACCENT}
            className="font-mono tabular-nums text-ui-title"
            data-testid="order-estimate"
          >
            {estimate().debit >= 0 ? "NET DEBIT " : "NET CREDIT "}
            {inr(estimate().debit)}
          </Text>
          <Text component="span" size="md" c={OPTIONS_MUTED} className="font-mono tabular-nums text-ui-body" data-testid="order-costs">
            COSTS {inr(estimate().costs)}
          </Text>
        </ToolbarRow>

        <Show when={uncoveredShorts() > 0}>
          <Text component="span" size="xs" c={OPTIONS_WARN} data-testid="order-margin-warning" className="break-words">
            Margin required — {uncoveredShorts()} SELL {uncoveredShorts() === 1 ? "leg is" : "legs are"} not defined-risk.
          </Text>
        </Show>

        <Show when={error()}>
          {(message) => (
            <WorkspaceState kind="error" message={message()} actionLabel="Retry" onAction={() => void submit()} data-testid="order-ticket-error" className="break-words" />
          )}
        </Show>

        <Show when={requestProblems().length > 0 && legs().length > 0 && !error()}>
          <Text component="span" size="xs" c={OPTIONS_MUTED} id="order-blocked-hint" data-testid="order-blocked-hint" className="break-words">
            Not submittable — {requestProblems().join(" · ")}
          </Text>
        </Show>

        <Button
          size="md"
          variant={blocked() ? "outline" : "filled"}
          fullWidth
          loading={submitting()}
          disabled={blocked()}
          aria-describedby={blockedHintId()}
          onClick={() => void submit()}
          data-testid="order-submit"
        >
          Submit order
        </Button>
        </Box>
      </Box>
    </WorkspacePanel>
  );
}

export default OrderTicket;
