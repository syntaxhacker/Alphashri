import { For, Show, createMemo } from "solid-js";
import { Box, Text, typeStyle } from "@/ui";
import {
  alpha,
  BG,
  ORDERFLOW_ASK,
  ORDERFLOW_BID,
  TEXT,
  VIZ_GRID,
} from "@/ui/palette";
import { pickTextColor } from "@/utils/contrast";

export interface PlaybookBookLevel {
  price: number;
  quantity: number;
  orders: number;
}

export interface PlaybookBookLadderProps {
  depth: Record<string, unknown>;
  unavailableReason?: string | null;
}

const BID_INK = pickTextColor(ORDERFLOW_BID, TEXT, BG);
const ASK_INK = pickTextColor(ORDERFLOW_ASK, TEXT, BG);
const GRID_COLS = "36px minmax(0, 1fr) 68px 72px 44px";

function finite(value: unknown): number | null {
  if (value == null || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function readLevels(value: unknown): PlaybookBookLevel[] {
  if (!Array.isArray(value)) return [];
  const out: PlaybookBookLevel[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const price = finite(row.price);
    const quantity = finite(row.quantity);
    if (price == null || price <= 0 || quantity == null || quantity <= 0) continue;
    const orders = finite(row.orders);
    out.push({ price, quantity, orders: orders == null ? 0 : orders });
  }
  return out.slice(0, 5);
}

function formatQty(value: number): string {
  if (value >= 1e7) return `${(value / 1e7).toFixed(2)} Cr`;
  if (value >= 1e5) return `${(value / 1e5).toFixed(2)} L`;
  return value.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

function formatPrice(value: number): string {
  return value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function buildBookLadderModel(depth: Record<string, unknown>) {
  const bids = readLevels(depth?.buy);
  const asks = readLevels(depth?.sell);
  const maxQty = Math.max(0, ...bids.map((l) => l.quantity), ...asks.map((l) => l.quantity));
  const bestBid = bids[0]?.price ?? null;
  const bestAsk = asks[0]?.price ?? null;
  const spread =
    bestBid != null && bestAsk != null && bestAsk >= bestBid ? bestAsk - bestBid : null;
  const spreadPct =
    spread != null && bestAsk != null && bestAsk > 0 ? (spread / bestAsk) * 100 : null;
  const buyShare = finite(depth?.buy_share_ratio);
  return {
    // Best ask is A1 and sits closest to the mid (bottom of the ask half).
    askRows: asks
      .map((level, index) => ({ ...level, level: index + 1, side: "ask" as const }))
      .reverse(),
    // Best bid sits closest to the mid (top of the bid half).
    bidRows: bids.map((level, index) => ({ ...level, level: index + 1, side: "bid" as const })),
    maxQty,
    bestBid,
    bestAsk,
    spread,
    spreadPct,
    buyShare,
    hasLevels: bids.length > 0 || asks.length > 0,
  };
}

export function PlaybookBookLadder(props: PlaybookBookLadderProps) {
  const model = createMemo(() => buildBookLadderModel(props.depth ?? {}));
  const reason = () =>
    props.unavailableReason ||
    (typeof props.depth?.unavailable_reason === "string" && props.depth.unavailable_reason) ||
    "depth_unavailable: no order-book depth in quote snapshot";

  const queueRow = (row: PlaybookBookLevel & { level: number; side: "bid" | "ask" }) => {
    const pct = model().maxQty > 0 ? Math.min(100, (row.quantity / model().maxQty) * 100) : 0;
    const color = row.side === "bid" ? ORDERFLOW_BID : ORDERFLOW_ASK;
    return (
      <Box
        data-testid={`book-${row.side}-level-${row.level}`}
        className="items-center"
        style={{
          display: "grid",
          "grid-template-columns": GRID_COLS,
          gap: "4px",
          "line-height": "12px",
        }}
      >
        <Text size="xs" c="dimmed" className="font-mono tabular-nums" lh="12px">
          {row.side === "bid" ? "B" : "A"}{row.level}
        </Text>
        <Box
          className="relative overflow-hidden"
          style={{
            position: "relative",
            height: "10px",
            overflow: "hidden",
            "background-color": alpha(VIZ_GRID, 0.45),
            "border-radius": "2px",
          }}
        >
          <Box
            style={{
              position: "absolute",
              top: "0px",
              bottom: "0px",
              left: row.side === "bid" ? "0px" : undefined,
              right: row.side === "ask" ? "0px" : undefined,
              width: `${pct}%`,
              "background-color": alpha(color, 0.28),
              "border-left": row.side === "bid" ? `2px solid ${color}` : "none",
              "border-right": row.side === "ask" ? `2px solid ${color}` : "none",
            }}
          />
        </Box>
        <Text size="xs" className="font-mono tabular-nums text-right" lh="12px">
          {formatPrice(row.price)}
        </Text>
        <Text size="xs" className="font-mono tabular-nums text-right" lh="12px">
          {formatQty(row.quantity)}
        </Text>
        <Text size="xs" c="dimmed" className="font-mono tabular-nums text-right" lh="12px">
          {row.orders.toLocaleString("en-IN")}
        </Text>
      </Box>
    );
  };

  return (
    <Box
      data-testid="playbook-book-ladder-detail"
      className="flex flex-col w-full"
      style={{ display: "flex", "flex-direction": "column", width: "100%", gap: "4px" }}
    >
      <Box className="flex items-center flex-wrap gap-2" style={{ display: "flex", "align-items": "center", "flex-wrap": "wrap", gap: "4px", "line-height": "14px" }}>
        <Text
          size="xs"
          fw={700}
          className="font-mono uppercase"
          style={{
            "background-color": ORDERFLOW_BID,
            color: BID_INK,
            padding: "2px 8px",
            "border-radius": "2px",
          }}
          data-testid="book-bid-chip"
        >
          RESTING BID
        </Text>
        <Text
          size="xs"
          fw={700}
          className="font-mono uppercase"
          style={{
            "background-color": ORDERFLOW_ASK,
            color: ASK_INK,
            padding: "2px 8px",
            "border-radius": "2px",
          }}
          data-testid="book-ask-chip"
        >
          RESTING ASK
        </Text>
        <Show when={model().buyShare != null}>
          <Text size="xs" c="dimmed" className="font-mono tabular-nums" lh="14px">
            Bid {(model().buyShare! * 100).toFixed(1)}%
          </Text>
        </Show>
        <Show when={model().spread != null}>
          <Text size="xs" c="dimmed" className="font-mono tabular-nums" lh="14px">
            Spread ₹{formatPrice(model().spread!)}
          </Text>
        </Show>
      </Box>
      <Text size="xs" c="dimmed" lh="12px" data-testid="book-sell-queue-caveat">
        Resting sell queue (not derivative shorts)
      </Text>

      <Show
        when={model().hasLevels}
        fallback={
          <Text size="xs" c="dimmed" className="py-2" data-testid="book-ladder-empty">
            {reason()}
          </Text>
        }
      >
        <Box
          className="items-center"
          style={{
            display: "grid",
            "grid-template-columns": GRID_COLS,
            gap: "4px",
            "border-bottom": "1px solid var(--color-fin-border)",
            "padding-bottom": "2px",
            "line-height": "12px",
          }}
        >
          <Text size="xs" c="dimmed" fw={700} className="uppercase" lh="12px">Lvl</Text>
          <Text size="xs" c="dimmed" fw={700} className="uppercase" lh="12px">Queue</Text>
          <Text size="xs" c="dimmed" fw={700} className="uppercase text-right" lh="12px">Price</Text>
          <Text size="xs" c="dimmed" fw={700} className="uppercase text-right" lh="12px">Qty</Text>
          <Text size="xs" c="dimmed" fw={700} className="uppercase text-right" lh="12px">Orders</Text>
        </Box>
        <For each={model().askRows}>{queueRow}</For>
        <Box
          className="font-mono uppercase"
          style={{
            "border-top": "1px solid var(--color-fin-border)",
            "border-bottom": "1px solid var(--color-fin-border)",
            padding: "2px 0px",
            color: "var(--color-fin-primary)",
            ...typeStyle("micro"),
          }}
        >
          BEST ASK {model().bestAsk != null ? `₹${formatPrice(model().bestAsk!)}` : "—"} · BEST BID{" "}
          {model().bestBid != null ? `₹${formatPrice(model().bestBid!)}` : "—"}
        </Box>
        <Show
          when={model().bidRows.length > 0}
          fallback={
            <Text size="xs" c="dimmed" data-testid="book-no-bids">
              No resting bids in this snapshot
            </Text>
          }
        >
          <For each={model().bidRows}>{queueRow}</For>
        </Show>
      </Show>
    </Box>
  );
}
