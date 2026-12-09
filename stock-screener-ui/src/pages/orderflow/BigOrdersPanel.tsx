import { Show, type JSX } from "solid-js";
import { Text } from "@/ui";
import { ORDERFLOW_INKS } from "./orderflowPalette";
import { formatPrice, formatQty, type BigOrdersModel } from "./footprintModel";

/**
 * The right-rail companion to the chart markers. It lists the largest resting
 * walls (with age) and the largest individual prints; nothing here claims an
 * order id, only aggregate size the feed published.
 */
export function BigOrdersPanel(props: { orders: BigOrdersModel }) {
  const walls = () => props.orders.walls.slice(0, 8);
  const prints = () => props.orders.prints.slice(0, 10);
  return (
    <div data-testid="orderflow-big-orders-panel" class="flex h-full min-h-0 w-full flex-col overflow-hidden rounded-fin border border-fin-border bg-fin-surface">
      <div class="shrink-0 border-b border-fin-border px-2 py-1">
        <Text size="xs" fw={600}>BIG ORDERS</Text>
        <Text size="xs" c="dimmed">walls + largest prints</Text>
      </div>
      <div data-testid="orderflow-big-orders-scroll" class="min-h-0 flex-1 overflow-auto p-2">
        <Section title="RESTING WALLS">
          <Show
            when={walls().length > 0}
            fallback={<Text size="xs" c="dimmed" data-testid="orderflow-big-orders-walls-empty">No level above the p95 wall yet.</Text>}
          >
            {walls().map((wall) => (
              <div data-testid={`orderflow-big-orders-wall-${wall.side < 0 ? "bid" : "ask"}-${wall.price}`} class="flex items-center justify-between gap-2 py-0.5 text-ui-micro">
                <span class="flex min-w-0 items-center gap-1">
                  <span
                    class="inline-block h-2 w-2 shrink-0 rounded-sm"
                    style={{ background: wall.side < 0 ? ORDERFLOW_INKS.heatBid : ORDERFLOW_INKS.heatAsk }}
                  />
                  <span class="text-fin-text-muted">{wall.side < 0 ? "BID" : "ASK"}</span>
                  <span class="font-mono text-fin-text">{formatPrice(wall.price)}</span>
                </span>
                <span class="shrink-0 font-mono text-fin-text-muted">
                  {formatQty(wall.qty)} · {Math.round(wall.ageMin)}m
                </span>
              </div>
            ))}
          </Show>
        </Section>

        <Section title="LARGEST PRINTS">
          <Show
            when={prints().length > 0}
            fallback={<Text size="xs" c="dimmed" data-testid="orderflow-big-orders-prints-empty">No print above the p95 size yet.</Text>}
          >
            {prints().map((print) => (
              <div data-testid={`orderflow-big-orders-print-${print.t}-${print.price}-${print.side >= 0 ? "buy" : "sell"}`} class="flex items-center justify-between gap-2 py-0.5 text-ui-micro">
                <span class="flex min-w-0 items-center gap-1">
                  <span
                    class="inline-block h-2 w-2 shrink-0 rounded-sm"
                    style={{ background: print.side >= 0 ? ORDERFLOW_INKS.printBuy : ORDERFLOW_INKS.printSell }}
                  />
                  <span class="font-mono text-fin-text-muted">
                    {new Date(print.t).toLocaleTimeString("en-GB", {
                      hour12: false,
                      timeZone: "Asia/Kolkata",
                    })}
                  </span>
                  <span class="font-mono text-fin-text">{formatPrice(print.price)}</span>
                </span>
                <span class="shrink-0 font-mono" style={{ color: print.side >= 0 ? ORDERFLOW_INKS.printBuy : ORDERFLOW_INKS.printSell }}>
                  {formatQty(print.qty)}
                </span>
              </div>
            ))}
          </Show>
        </Section>
      </div>
    </div>
  );
}

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <section class="mb-3 last:mb-0" data-testid={`orderflow-big-orders-section-${props.title.toLowerCase().replace(/\s+/g, "-")}`}>
      <div class="mb-1 text-ui-micro font-semibold tracking-[0.06em] text-fin-text-muted">
        {props.title}
      </div>
      {props.children}
    </section>
  );
}
